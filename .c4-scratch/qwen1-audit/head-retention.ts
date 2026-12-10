/**
 * G5 step 7 — GR-g/h: the RETENTION LANE (docs/11 §14.14.4;
 * mapping rows g/h in docs/audits/g5-implementation-mapping.md).
 *
 * Object retention from gate until integration/abandon, through
 * the replay horizon. The ONE accepted archive form is a
 * prerequisite-free v3 git bundle. Closure checks (1)–(5):
 *  (1) header/tip agreement (bundle prerequisites empty, tip refs
 *      the recorded tip),
 *  (2) recorded-identity presence (the tip object IS in the store),
 *  (3) parent-list resolution (every recorded parent present;
 *      root vacuous only when `parents: []` was DECLARED),
 *  (4) FULL RECURSIVE REACHABILITY in a store built from the
 *      bundle ALONE (no alternates — padding tolerated, missing
 *      never; the c9-M12 heart: a bundle missing a nested blob
 *      must refuse even though tip/tree/parents all resolve),
 *  (5) resource bounds (`maxArchiveBytes` / `maxArchiveObjects` /
 *      `maxArchiveWalkBytes`, re-run at replay — an over-bounds
 *      blob never sits loadable).
 * A gitlink edge (mode `160000`) is classified BEFORE presence
 * checks and is an archival REFUSAL naming the tree path (D3-a):
 * the ref is KEPT (gate stays ref-backed); the archive simply
 * never replaces it.
 *
 * Publication-before-prune (§14.12.3): write-temp → fsync →
 * rename-excl → fsync, THEN the `task-tip-archived` record is
 * appended (single-writer through the same S5 append API), and
 * prune (ref deletion) only after durability + sha256 re-verify.
 * Replay: ref present ⇒ use the ref's objects; absent ⇒ load the
 * named bundle and re-run (1)–(5); ANY failure ⇒ `task-tip-lost`,
 * fail-closed.
 *
 * Posture (sibling precedent): pure exported functions over
 * injected adapters (`BundleIfc`, `RefStoreIfc`, `S5LogLike`);
 * guarded one-touch carrier reads with captured lengths (typed
 * refusals, never raw); the module performs no I/O itself.
 */
import { isCanonicalNumber, isCanonicalString } from "./screen.js";
import { ENVELOPE_SCHEMA, isSha256Hex } from "../findings/records.js";
import { mintUlid } from "../findings/intake.js";
import type { TaskTipArchivedRecord } from "../findings/records.js";
import type { S5LogLike } from "./snapshot.js";

/* ============================ adapter seams ============================ */

/** Object kinds the closure walk distinguishes. */
export type BundleObjectKind = "commit" | "tree" | "blob" | "tag";

/** One object in a store, as the adapter reports it. `parents` is
 * meaningful for commits; `entries` for trees (child oid + mode —
 * mode `160000` is a gitlink). */
export interface BundleObject {
  readonly oid: string;
  readonly kind: string;
  /** Byte size of the object as stored (the walk-bounds input);
   *  absent ⇒ the closure walk fails closed at that object. */
  readonly sizeBytes?: number;
  /** For commits: the tree this commit points at (the
   *  commit→tree edge); absent on a commit ⇒ check (2) fails. */
  readonly treeId?: string;
  readonly parents?: readonly string[];
  readonly entries?: readonly { readonly mode: string; readonly oid: string; readonly name: string }[];
}

/** The bundle/store seam. A real adapter wraps `git bundle` +
 * an isolated object store (no alternates); tests script fakes. */
export interface BundleIfc {
  /** Create a prerequisite-free v3 bundle containing `tipSha`
   * (and its closure) at `path`; returns the bundle bytes' sha256
   * and size. Throws on failure. */
  createBundle(tipSha: string, path: string): { readonly sha256: string; readonly bytes: number };
  /** Read a bundle's header: prerequisites (MUST be empty for the
   * accepted form) and ref tips. Throws on malformed bundles. */
  readBundleHeader(path: string): { readonly prerequisites: readonly string[]; readonly refs: Readonly<Record<string, string>> };
  /** Load a bundle into an isolated store (NO alternates) and
   * return its object reader. Throws on failure. */
  loadIsolated(path: string): BundleStoreIfc;
  /** Publish `tempPath` to `finalPath` durably:
   * write-temp→fsync→rename-excl→fsync. Returns the stored bytes'
   * sha256 for re-verification. Throws on failure. */
  publish(tempPath: string, finalPath: string): { readonly sha256: string; readonly bytes: number };
  /** sha256 of the bytes currently at `path` (re-verify before prune). */
  sha256Of(path: string): string;
  /** Byte size of the bundle at `path` (bounds check (5a) input). */
  sizeOf(path: string): number;
}

export interface BundleStoreIfc {
  has(oid: string): boolean;
  get(oid: string): BundleObject | null;
  objectCount(): number;
}

/** Ref-store seam (the live refs the obligation maintains). */
export interface RefStoreIfc {
  /** Create/update `ref` → `oid` (force-with-lease handled by adapter). */
  setRef(ref: string, oid: string): void;
  /** Current target of `ref`, or null when absent. */
  getRef(ref: string): string | null;
  /** Delete `ref` (prune — only ever called post-publication). */
  deleteRef(ref: string): void;
}

/* ============================ errors & bounds ============================ */

export type RetentionErrorCode = "bad-args";

export class RetentionError extends Error {
  readonly code: RetentionErrorCode;
  constructor(code: RetentionErrorCode, message: string) {
    super(`retention: ${message}`);
    this.name = "RetentionError";
    this.code = code;
  }
}

/** Resource bounds for archive + replay verification. */
export interface RetentionBounds {
  readonly maxArchiveBytes: number;
  readonly maxArchiveObjects: number;
  readonly maxArchiveWalkBytes: number;
}

export const DEFAULT_RETENTION_BOUNDS: RetentionBounds = {
  maxArchiveBytes: 512 * 1024 * 1024,
  maxArchiveObjects: 2_000_000,
  maxArchiveWalkBytes: 2 * 1024 * 1024 * 1024,
};

/** The per-episode task-tip ref the obligation maintains. */
export function taskTipRef(episodeId: string, taskTip: string): string {
  return `refs/tre/task/${episodeId}/${taskTip}`;
}

function readField(carrier: unknown, key: string, what: string): unknown {
  if (carrier === null || typeof carrier !== "object") {
    throw new RetentionError("bad-args", `${what} carrier is required`);
  }
  try {
    return (carrier as Record<string, unknown>)[key];
  } catch {
    throw new RetentionError("bad-args", `${what}.${key} is unreadable (throwing getter)`);
  }
}

/** Object ids: exactly 40 (sha1) or 64 (sha256) hex, normalized
 * lowercase at the door edge (escape-gate CA-13 semantics: minted
 * identities compare equal to presented forms). */
function normalizeObjectId(v: unknown): string | null {
  if (typeof v !== "string") return null;
  if ((v.length !== 40 && v.length !== 64) || !/^[0-9a-f]+$/i.test(v)) return null;
  return v.toLowerCase();
}
function isObjectId(v: unknown): v is string {
  return normalizeObjectId(v) !== null;
}

/** Materialize the recorded parent list ONCE (guarded length,
 * guarded indexed reads — the escape-gate snapshot discipline):
 * returns the normalized list, or null on any carrier fault. */
function materializeParents(v: unknown): string[] | null {
  let arr: readonly unknown[];
  try {
    if (!Array.isArray(v)) return null;
    arr = v as readonly unknown[];
  } catch {
    return null;
  }
  let len: number;
  try { len = arr.length; } catch { return null; }
  if (typeof len !== "number" || !Number.isInteger(len) || len < 0) return null;
  // Length cross-check against own indices (escape-gate IA-1): a
  // lying length must not hide parents from this screen.
  let idxCount = 0;
  try {
    for (const k of Object.keys(arr)) {
      if (/^(0|[1-9][0-9]*)$/.test(k)) idxCount++;
    }
  } catch { return null; }
  if (idxCount !== len) return null;
  const out: string[] = [];
  for (let i = 0; i < len; i++) {
    let el: unknown;
    try { el = arr[i]; } catch { return null; }
    const n = normalizeObjectId(el);
    if (n === null) return null;
    out.push(n);
  }
  return out;
}

/* ============================ closure checks ============================ */

export type ClosureFailure =
  | { readonly check: 1; readonly reason: string }
  | { readonly check: 2; readonly reason: string }
  | { readonly check: 3; readonly reason: string }
  | { readonly check: 4; readonly reason: string; readonly missing?: string; readonly gitlinkPath?: string }
  | { readonly check: 5; readonly reason: string };

export type ClosureVerdict =
  | { readonly ok: true; readonly objectCount: number; readonly walkBytes: number }
  | { readonly ok: false; readonly failure: ClosureFailure };

interface ClosureRequest {
  readonly bundlePath: string;
  readonly tipSha: string;
  /** The SINGLE recorded tree id of the tip (§14.14.4 v8/v9). */
  readonly taskTipTree: string;
  readonly parents: readonly string[];
  readonly bounds: RetentionBounds;
  readonly bundleBytes: number;
}

/**
 * Run closure checks (1)–(5) for `tipSha` against a bundle loaded
 * into an isolated store. Pure over the adapter seam. Any adapter
 * throw is a check failure at the stage it occurred (never raw).
 */
export function checkBundleClosure(bundle: BundleIfc, req: ClosureRequest): ClosureVerdict {
  const fail = (failure: ClosureFailure): ClosureVerdict => ({ ok: false, failure });
  const tipSha = req.tipSha;
  const parents = req.parents;
  const bounds = req.bounds;

  // Bound sanity (caller contract).
  if (!Number.isInteger(bounds.maxArchiveBytes) || bounds.maxArchiveBytes < 1
    || !Number.isInteger(bounds.maxArchiveObjects) || bounds.maxArchiveObjects < 1
    || !Number.isInteger(bounds.maxArchiveWalkBytes) || bounds.maxArchiveWalkBytes < 1) {
    throw new RetentionError("bad-args", "retention bounds must be positive integers");
  }

  // (5a) archive byte bound — checked before any load work.
  if (req.bundleBytes > bounds.maxArchiveBytes) {
    return fail({ check: 5, reason: `bundle bytes ${req.bundleBytes} exceed maxArchiveBytes ${bounds.maxArchiveBytes}` });
  }

  // (1) header/tip agreement + prerequisite-free form.
  let header: ReturnType<BundleIfc["readBundleHeader"]>;
  try {
    header = bundle.readBundleHeader(req.bundlePath);
  } catch {
    return fail({ check: 1, reason: "bundle header unreadable" });
  }
  if (headerPrerequisitesNonEmpty(header)) {
    return fail({ check: 1, reason: "bundle is not prerequisite-free (prerequisites present — the accepted form is prerequisite-free v3)" });
  }
  const refValues = Object.values(header.refs);
  if (!refValues.includes(tipSha)) {
    return fail({ check: 1, reason: "bundle header refs do not include the recorded tip" });
  }

  // Load isolated store (no alternates — the walk below sees ONLY
  // what the bundle carries; that is what makes (4) meaningful).
  let store: BundleStoreIfc;
  try {
    store = bundle.loadIsolated(req.bundlePath);
  } catch {
    return fail({ check: 2, reason: "bundle does not load into an isolated store" });
  }

  // (5b) object-count bound.
  let count = 0;
  try { count = store.objectCount(); } catch {
    return fail({ check: 5, reason: "store object count unreadable" });
  }
  if (!Number.isInteger(count) || count < 0) {
    return fail({ check: 5, reason: "store object count is malformed" });
  }
  if (count > bounds.maxArchiveObjects) {
    return fail({ check: 5, reason: `object count ${count} exceeds maxArchiveObjects ${bounds.maxArchiveObjects}` });
  }

  // (2) recorded-identity presence.
  let tipObj: BundleObject | null;
  try { tipObj = store.has(tipSha) ? store.get(tipSha) : null; } catch {
    return fail({ check: 2, reason: "tip presence probe failed (store unreadable)" });
  }
  if (tipObj === null || tipObj.kind !== "commit") {
    return fail({ check: 2, reason: "recorded tip object is absent from the isolated store (or is not a commit)" });
  }

  // (2b) recorded-tree presence: the tip's own tree must be
  // present AND the tip object must name the recorded tree.
  const tipTreeId = tipObj.treeId;
  if (tipTreeId === undefined || normalizeObjectId(tipTreeId) !== normalizeObjectId(req.taskTipTree)) {
    return fail({ check: 2, reason: "tip object's tree differs from the recorded taskTipTree" });
  }
  let tipTreePresent = false;
  try { tipTreePresent = store.has(tipTreeId as string); } catch {
    return fail({ check: 2, reason: "recorded tree presence probe failed (store unreadable)" });
  }
  if (!tipTreePresent) {
    return fail({ check: 2, reason: "recorded tip tree is absent from the isolated store" });
  }

  // (3) parent-list resolution: every DECLARED parent present;
  // a root tip (declared parents []) is vacuous — and only that.
  for (const p of parents) {
    let present = false;
    try { present = store.has(p); } catch {
      return fail({ check: 3, reason: `parent presence probe failed for ${p}` });
    }
    if (!present) {
      return fail({ check: 3, reason: `declared parent ${p} is missing from the isolated store` });
    }
  }
  // The tip object itself must agree with the declared parents
  // (a bundle whose tip names other parents is not this tip).
  const tipParents = tipObj.parents ?? [];
  if (tipParents.length !== parents.length || tipParents.some((p, i) => p !== parents[i])) {
    return fail({ check: 3, reason: "tip object's parents differ from the recorded parent list" });
  }

  // (2c) recorded parent trees: every recorded parent commit's
  // tree must be present in the isolated store (§14.14.4 (2)).
  for (const p of parents) {
    let pObj: BundleObject | null;
    try { pObj = store.get(p); } catch {
      return fail({ check: 3, reason: `parent object read failed for ${p}` });
    }
    if (pObj === null || pObj.kind !== "commit" || pObj.treeId === undefined) {
      return fail({ check: 3, reason: `recorded parent ${p} is absent or names no tree` });
    }
    let pTreePresent = false;
    try { pTreePresent = store.has(pObj.treeId); } catch {
      return fail({ check: 3, reason: `parent tree presence probe failed for ${p}` });
    }
    if (!pTreePresent) {
      return fail({ check: 3, reason: `recorded parent ${p}'s tree is absent from the isolated store` });
    }
  }

  // (4) FULL RECURSIVE REACHABILITY — walk every object reachable
  // from the tip; each referenced oid must exist; gitlink edges
  // (tree entry mode 160000) refuse HERE, naming the tree path,
  // before any presence question about the gitlink target.
  const seen = new Set<string>();
  // Stack entries carry the tree-path prefix so a gitlink refusal
  // names the FULL tree path (entry names in a tree object are
  // bare; §14.14.4 names the gitlink's tree path).
  const stack: Array<{ oid: string; prefix: string }> = [{ oid: tipSha, prefix: "" }];
  let walkBytes = 0;
  while (stack.length > 0) {
    const { oid, prefix } = stack.pop() as { oid: string; prefix: string };
    if (seen.has(oid)) continue;
    seen.add(oid);
    let obj: BundleObject | null;
    try { obj = store.get(oid); } catch {
      return fail({ check: 4, reason: `reachability walk failed reading ${oid}` });
    }
    if (obj === null) {
      return fail({ check: 4, reason: `reachable object ${oid} is missing from the isolated store`, missing: oid });
    }
    // Walk bytes are the sum of the adapter's stored object
    // sizes — an object reporting no size is unaccountable and
    // the walk fails closed at it (bounds are byte accounting,
    // never estimates).
    if (typeof obj.sizeBytes !== "number" || !Number.isInteger(obj.sizeBytes) || obj.sizeBytes < 0) {
      return fail({ check: 4, reason: `object ${oid} reports no usable size — unaccountable walk refused fail-closed` });
    }
    walkBytes += obj.sizeBytes;
    if (obj.kind === "commit") {
      if (obj.treeId !== undefined) stack.push({ oid: obj.treeId, prefix: "" });
      for (const par of obj.parents ?? []) stack.push({ oid: par, prefix: "" });
    } else if (obj.kind === "tree") {
      for (const e of obj.entries ?? []) {
        const fullPath = prefix === "" ? e.name : `${prefix}/${e.name}`;
        if (e.mode === "160000") {
          // Classify BEFORE any presence question about the
          // gitlink target (§14.14.4 v13): name the tree path.
          return fail({ check: 4, reason: `gitlink edge at tree path "${fullPath}" (mode 160000) — archival refusal naming the path (D3-a); the ref is kept`, gitlinkPath: fullPath });
        }
        // Only a subtree entry extends the path prefix (mode
        // 040000 is a tree in git's ls-tree spelling; adapters
        // reporting 40000 spell the same).
        const isSubtree = e.mode === "40000" || e.mode === "040000";
        stack.push({ oid: e.oid, prefix: isSubtree ? fullPath : prefix });
      }
    } else if (obj.kind === "tag") {
      // Annotated tag target: the object the tag points at.
      for (const e of obj.entries ?? []) stack.push({ oid: e.oid, prefix: "" });
    }
    if (walkBytes > bounds.maxArchiveWalkBytes) {
      return fail({ check: 5, reason: `reachability walk bytes ${walkBytes} exceed maxArchiveWalkBytes ${bounds.maxArchiveWalkBytes}` });
    }
    if (seen.size > bounds.maxArchiveObjects) {
      return fail({ check: 5, reason: `reachable objects exceed maxArchiveObjects ${bounds.maxArchiveObjects}` });
    }
  }
  return { ok: true, objectCount: count, walkBytes };
}

function headerPrerequisitesNonEmpty(h: { prerequisites: readonly string[] }): boolean {
  return h.prerequisites.length > 0;
}

/* ============================ the retention lane ============================ */

export interface RetentionRequest {
  readonly episodeId: string;
  readonly gateId: string;
  readonly taskTip: string;
  readonly taskTipTree: string;
  readonly taskTipParents: readonly string[];
  readonly taskBase: string;
  readonly bundlePath: string;
  readonly tempPath: string;
  /** §14.14.4 publication path; temp→fsync→rename-excl→fsync. */
  readonly bounds?: RetentionBounds;
}

/**
 * Establish the ref obligation for a gated tip: the per-episode
 * ref pins the tip from gate until integration/abandon (and
 * through the replay horizon). Idempotent: an existing ref at the
 * same target is a no-op success.
 */
export function establishRefObligation(refs: RefStoreIfc, episodeId: string, taskTip: string): string {
  if (!isCanonicalString(episodeId) || episodeId === "") {
    throw new RetentionError("bad-args", "episodeId must be a non-empty canonical string");
  }
  if (!isObjectId(taskTip)) {
    throw new RetentionError("bad-args", "taskTip must be an object id");
  }
  const ref = taskTipRef(episodeId, normalizeObjectId(taskTip) as string);
  refs.setRef(ref, normalizeObjectId(taskTip) as string);
  return ref;
}

export type ArchiveVerdict =
  | { readonly verdict: "archived"; readonly record: TaskTipArchivedRecord }
  | { readonly verdict: "refused"; readonly failure: ClosureFailure | { readonly check: 0; readonly reason: string } };

/**
 * Archive a gated tip: create the prerequisite-free bundle,
 * run closure (1)–(5) in isolation, publish durably, append the
 * `task-tip-archived` record through the S5 append API, and only
 * then prune the ref — after sha256 re-verification of the
 * published bytes. Any closure failure refuses BEFORE publication
 * (the ref is kept; the gate stays ref-backed).
 */
export function archiveTaskTip(args: {
  readonly retention: RetentionRequest;
  readonly bundle: BundleIfc;
  readonly refs: RefStoreIfc;
  readonly log: S5LogLike;
  readonly now: number;
}): ArchiveVerdict {
  const req = args.retention;
  const bounds = req.bounds ?? DEFAULT_RETENTION_BOUNDS;
  const bases = args as { retention?: unknown };
  let retentionCarrier: unknown;
  try { retentionCarrier = bases.retention; } catch {
    throw new RetentionError("bad-args", "retention carrier is unreadable (throwing getter)");
  }
  if (retentionCarrier === null || typeof retentionCarrier !== "object") {
    throw new RetentionError("bad-args", "retention carrier is required");
  }
  // The carrier IS read here (its fields are the snapshot source);
  // req below aliases the same carrier for field reads — assign
  // once, then never re-read the args object.
  void req;
  const reqC = retentionCarrier as RetentionRequest;
  const episodeId = readField(reqC, "episodeId", "retention request");
  const gateId = readField(reqC, "gateId", "retention request");
  const taskTip = readField(reqC, "taskTip", "retention request");
  const taskTipTree = readField(reqC, "taskTipTree", "retention request");
  const taskTipParentsRaw = readField(reqC, "taskTipParents", "retention request");
  const bundlePath = readField(reqC, "bundlePath", "retention request");
  const tempPath = readField(reqC, "tempPath", "retention request");
  const now = readField(args, "now", "archive args");
  if (!isCanonicalString(episodeId) || (episodeId as string) === "") {
    throw new RetentionError("bad-args", "episodeId must be a non-empty canonical string");
  }
  if (!isCanonicalString(gateId) || (gateId as string) === "") {
    throw new RetentionError("bad-args", "gateId must be a non-empty canonical string");
  }
  if (!isObjectId(taskTip)) {
    throw new RetentionError("bad-args", "taskTip must be an object id");
  }
  const taskTipN = normalizeObjectId(taskTip) as string;
  const taskTipTreeN = normalizeObjectId(taskTipTree);
  if (taskTipTreeN === null) {
    throw new RetentionError("bad-args", "taskTipTree must be an object id");
  }
  const parentsSnap = materializeParents(taskTipParentsRaw);
  if (parentsSnap === null) {
    throw new RetentionError("bad-args", "taskTipParents must be an array of object ids (complete ordered list)");
  }
  if (!isCanonicalString(bundlePath) || !isCanonicalString(tempPath)) {
    throw new RetentionError("bad-args", "bundlePath/tempPath must be canonical strings");
  }
  if (!isCanonicalNumber(now)) {
    throw new RetentionError("bad-args", "now must be a finite number in the canonical domain");
  }

  // Create the bundle at the temp path (prerequisite-free form is
  // the adapter's contract; closure (1) verifies it).
  let created: { sha256: string; bytes: number };
  try {
    created = args.bundle.createBundle(taskTipN, tempPath as string);
  } catch {
    return { verdict: "refused", failure: { check: 0, reason: "bundle creation failed" } };
  }
  const closure = checkBundleClosure(args.bundle, {
    bundlePath: tempPath as string,
    tipSha: taskTipN,
    taskTipTree: taskTipTreeN,
    parents: parentsSnap,
    bounds,
    bundleBytes: created.bytes,
  });
  if (!closure.ok) {
    return { verdict: "refused", failure: closure.failure };
  }

  // Publish durably BEFORE the record exists (crash window: an
  // unpublished temp bundle is GC-eligible garbage; a published
  // bundle without a record is simply unreferenced bytes).
  let published: { sha256: string; bytes: number };
  try {
    published = args.bundle.publish(tempPath as string, bundlePath as string);
  } catch {
    return { verdict: "refused", failure: { check: 0, reason: "bundle publication failed (nothing recorded, ref kept)" } };
  }
  if (published.sha256 !== created.sha256) {
    return { verdict: "refused", failure: { check: 0, reason: "published bundle sha256 differs from the verified bundle — refusing to record" } };
  }

  // Append the archived record through the S5 API (single-writer
  // lane; identical redelivery refiles without duplicating).
  const record: TaskTipArchivedRecord = {
    kind: "task-tip-archived",
    schema: ENVELOPE_SCHEMA,
    id: mintUlid(),
    ts: now as number,
    episodeId: episodeId as string,
    gateId: gateId as string,
    bundleRef: bundlePath as string,
    sha256: published.sha256,
    tipSha: taskTipN,
    objectCount: closure.objectCount,
    verifiedAt: now as number,
  };
  let unit: ReturnType<S5LogLike["appendUnit"]>;
  try {
    unit = args.log.appendUnit((prefix) => {
      const existing = (prefix.records as readonly TaskTipArchivedRecord[]).find((r) => r.kind === "task-tip-archived" && r.gateId === record.gateId);
      return existing !== undefined ? [...prefix.records] : [...prefix.records, record as never];
    });
  } catch {
    // The append threw after publication: the outcome is unknown
    // (the unit may or may not have landed — the S5 durable-but-
    // refused-ack class). Refused verdict, ref kept; a retry of
    // the same archive redelivers and converges via the prefix
    // check above. Never claim "nothing appended".
    return { verdict: "refused", failure: { check: 0, reason: "archive record append threw after publication (outcome unknown — re-read the log before retrying; ref kept)" } };
  }
  void unit;

  // Prune only after durability + sha256 re-verify.
  let recheck = "";
  try { recheck = args.bundle.sha256Of(bundlePath as string); } catch { recheck = ""; }
  if (recheck === published.sha256) {
    try {
      args.refs.deleteRef(taskTipRef(episodeId as string, taskTipN));
    } catch {
      // The record stands and the bundle is verified; a failed
      // prune leaves the ref in place — replay prefers the ref
      // and the archive is redundant-but-harmless (§14.14.4
      // crash-window rule). Reported, never silent.
      return { verdict: "refused", failure: { check: 0, reason: "archive recorded but ref prune failed — ref kept (replay prefers the ref; harmless redundancy)" } };
    }
  }
  return { verdict: "archived", record };
}

/* ============================ replay verification ============================ */

export type ReplayVerdict =
  | { readonly verdict: "ref-ok"; readonly source: "ref" }
  | { readonly verdict: "archive-ok"; readonly source: "bundle" }
  | { readonly verdict: "task-tip-lost"; readonly reason: string };

/**
 * Replay verification (GR-h): the ref-EXISTENCE probe runs at
 * replay — ref present ⇒ replay uses the ref's objects (the
 * archive is not consulted); ref absent ⇒ load the named bundle
 * and re-run closure (1)–(5) including bounds (an over-bounds
 * blob never sits loadable). ANY failure ⇒ `task-tip-lost`.
 */
export function replayVerify(args: {
  readonly refs: RefStoreIfc;
  readonly bundle: BundleIfc;
  readonly episodeId: string;
  readonly taskTip: string;
  readonly taskTipTree: string;
  readonly taskTipParents: readonly string[];
  readonly bundlePath: string | null;
  readonly expectedSha256?: string;
  readonly bounds?: RetentionBounds;
}): ReplayVerdict {
  const episodeId = readField(args, "episodeId", "replay args");
  const taskTip = readField(args, "taskTip", "replay args");
  if (!isCanonicalString(episodeId) || (episodeId as string) === "") {
    throw new RetentionError("bad-args", "episodeId must be a non-empty canonical string");
  }
  if (!isObjectId(taskTip)) {
    throw new RetentionError("bad-args", "taskTip must be an object id");
  }
  const ref = taskTipRef(episodeId as string, taskTip as string);
  let present: string | null;
  try { present = args.refs.getRef(ref); } catch {
    return { verdict: "task-tip-lost", reason: "ref probe failed (store unreadable)" };
  }
  if (present !== null) {
    return present === taskTip
      ? { verdict: "ref-ok", source: "ref" }
      : { verdict: "task-tip-lost", reason: `ref ${ref} points at ${present}, not the recorded tip ${taskTip as string}` };
  }
  const bundlePath = args.bundlePath;
  if (bundlePath === null || bundlePath === undefined || !isCanonicalString(bundlePath)) {
    return { verdict: "task-tip-lost", reason: "no ref and no archive bundle named" };
  }
  const bounds = args.bounds ?? DEFAULT_RETENTION_BOUNDS;
  // Re-verify the stored bytes first (digest gate before load).
  if (args.expectedSha256 !== undefined) {
    let actual = "";
    try { actual = args.bundle.sha256Of(bundlePath); } catch { actual = ""; }
    if (!isSha256Hex(args.expectedSha256) || actual !== args.expectedSha256) {
      return { verdict: "task-tip-lost", reason: "bundle sha256 does not match the archived record" };
    }
  }
  let bytes = 0;
  try { bytes = args.bundle.sizeOf(bundlePath); } catch {
    return { verdict: "task-tip-lost", reason: "bundle size unreadable" };
  }
  const taskTipTreeRaw = readField(args, "taskTipTree", "replay args");
  const taskTipTreeN = normalizeObjectId(taskTipTreeRaw);
  if (taskTipTreeN === null) {
    throw new RetentionError("bad-args", "taskTipTree must be an object id");
  }
  const parentsSnap = materializeParents(readField(args, "taskTipParents", "replay args"));
  if (parentsSnap === null) {
    return { verdict: "task-tip-lost", reason: "recorded parent list is malformed (unreadable — replay cannot re-verify)" };
  }
  const closure = checkBundleClosure(args.bundle, {
    bundlePath,
    tipSha: taskTip as string,
    taskTipTree: taskTipTreeN,
    parents: parentsSnap,
    bounds,
    bundleBytes: bytes,
  });
  if (!closure.ok) {
    const f = closure.failure;
    return { verdict: "task-tip-lost", reason: `archive closure check (${f.check}) failed: ${f.reason}` };
  }
  return { verdict: "archive-ok", source: "bundle" };
}

