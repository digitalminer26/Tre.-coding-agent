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
import { isCanonicalNumber, isCanonicalSized, isCanonicalString } from "./screen.js";
import { ENVELOPE_SCHEMA, isSha256Hex, isUlid } from "../findings/records.js";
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
  /** Read a bundle's header: format version (MUST be 3 — the ONE
   * accepted form), prerequisites (MUST be empty), and ref tips.
   * Throws on malformed bundles. */
  readBundleHeader(path: string): { readonly version: number; readonly prerequisites: readonly string[]; readonly refs: Readonly<Record<string, string>> };
  /** Load a bundle into an isolated store (NO alternates) and
   * return its object reader. CONTRACT: the returned store is an
   * IMMUTABLE snapshot for the duration of one closure call —
   * objects do not appear, vanish, or change between reads (a
   * real adapter materializes an isolated clone; a store that
   * mutates mid-closure is adapter fiction the lane cannot
   * detect). Throws on failure. */
  loadIsolated(path: string): BundleStoreIfc;
  /** Publish `tempPath` to `finalPath` durably:
   * write-temp→fsync→rename-excl→fsync. Returns the stored bytes'
   * sha256 for re-verification. Throws on failure. */
  publish(tempPath: string, finalPath: string): { readonly sha256: string; readonly bytes: number };
  /** sha256 of the bytes currently at `path` (re-verify before prune). */
  sha256Of(path: string): string;
  /** Byte size of the bundle at `path` (bounds check (5a) input). */
  sizeOf(path: string): number;
  /** Whether anything stands at `path` (crash-retry publication
   * convergence: a published-but-unrecorded bundle is verified
   * and reused, never blindly re-published over). */
  exists(path: string): boolean;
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
  // docs/11 §14.14.4 policy defaults: bundle ≤ 2 GiB,
  // object count ≤ 10^6. The walk-bytes bound has no contract
  // default (bounded walk, same order) — 2 GiB.
  maxArchiveBytes: 2 * 1024 * 1024 * 1024,
  maxArchiveObjects: 1_000_000,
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

/* ---- guarded adapter-object snapshots (cycle-1 audit: nothing an
 * adapter returns is read outside a guard; every field is read
 * exactly once into a plain snapshot, and any trap or malformed
 * field fails the check closed — never a raw foreign throw). ---- */

interface ObjectSnap {
  readonly oid: string;
  readonly kind: string;
  readonly sizeBytes: number;
  /** commits only (null = absent field) */
  readonly treeId: string | null;
  /** commits only (null = absent field) */
  readonly parents: readonly string[] | null;
  /** trees/tags only (null = absent field) */
  readonly entries: readonly { readonly mode: string; readonly oid: string; readonly name: string }[] | null;
}

function tryArrayOf(v: unknown): readonly unknown[] | null {
  try {
    if (!Array.isArray(v)) return null;
    return v as readonly unknown[];
  } catch { return null; }
}

/** Length + exact dense own-index proof (audit T6): the claimed
 * length must equal the count of OWN canonical indices 0..n-1 —
 * a length lie, a hole (even one an inherited value would fill),
 * or an excess own index all refuse. Returns the dense length or
 * null on any fault. */
function denseLength(arr: readonly unknown[]): number | null {
  let len: number;
  try { len = arr.length; } catch { return null; }
  if (typeof len !== "number" || !Number.isInteger(len) || len < 0) return null;
  let keys: string[];
  try { keys = Object.keys(arr); } catch { return null; }
  let idxCount = 0;
  for (const k of keys) {
    if (/^(0|[1-9][0-9]*)$/.test(k)) idxCount++;
  }
  if (idxCount !== len) return null;
  for (let i = 0; i < len; i++) {
    let own: boolean;
    try { own = Object.prototype.hasOwnProperty.call(arr, i); } catch { return null; }
    if (!own) return null;
  }
  return len;
}

/** Snapshot ONE adapter object (oid agreement is the caller's
 * check against the requested id): kind + sizeBytes must be
 * present and well-typed; edge lists (parents/entries) snapshot
 * to null when the field is ABSENT — absence is data the caller
 * judges by kind, never a silently-empty edge list. */
function snapshotObject(raw: unknown): ObjectSnap | null {
  if (raw === null || typeof raw !== "object") return null;
  let oidV: unknown, kindV: unknown, sizeV: unknown, treeV: unknown, parentsV: unknown, entriesV: unknown;
  try {
    const r = raw as Record<string, unknown>;
    oidV = r["oid"]; kindV = r["kind"]; sizeV = r["sizeBytes"];
    treeV = r["treeId"]; parentsV = r["parents"]; entriesV = r["entries"];
  } catch { return null; }
  if (typeof oidV !== "string" || (oidV.length !== 40 && oidV.length !== 64) || !/^[0-9a-f]+$/i.test(oidV)) return null;
  if (typeof kindV !== "string" || kindV === "") return null;
  if (typeof sizeV !== "number" || !Number.isFinite(sizeV) || !Number.isInteger(sizeV) || sizeV < 0) return null;
  let treeId: string | null = null;
  if (treeV !== undefined) {
    const n = normalizeObjectId(treeV);
    if (n === null) return null;
    treeId = n;
  }
  let parents: readonly string[] | null = null;
  if (parentsV !== undefined) {
    const arr = tryArrayOf(parentsV);
    if (arr === null) return null;
    const len = denseLength(arr);
    if (len === null) return null;
    const out: string[] = [];
    for (let i = 0; i < len; i++) {
      let el: unknown;
      try { el = arr[i]; } catch { return null; }
      const n = normalizeObjectId(el);
      if (n === null) return null;
      out.push(n);
    }
    parents = out;
  }
  let entries: ObjectSnap["entries"] = null;
  if (entriesV !== undefined) {
    const arr = tryArrayOf(entriesV);
    if (arr === null) return null;
    const len = denseLength(arr);
    if (len === null) return null;
    const out: { mode: string; oid: string; name: string }[] = [];
    for (let i = 0; i < len; i++) {
      let el: unknown;
      try { el = arr[i]; } catch { return null; }
      if (el === null || typeof el !== "object") return null;
      let modeV: unknown, eoidV: unknown, nameV: unknown;
      try {
        const er = el as Record<string, unknown>;
        modeV = er["mode"]; eoidV = er["oid"]; nameV = er["name"];
      } catch { return null; }
      const eo = normalizeObjectId(eoidV);
      if (eo === null) return null;
      if (typeof nameV !== "string" || nameV === "" || nameV === "." || nameV === ".." || nameV.includes("/") || nameV.includes("\0")) return null;
      // Mode is read as DATA, never coerced (cycle-2 T2#8/E4/E12):
      // a non-string mode (throwing toString included) refuses at
      // snapshot — no foreign coercion ever runs.
      if (typeof modeV !== "string") return null;
      out.push({ mode: modeV, oid: eo, name: nameV });
    }
    if (new Set(out.map((e) => e.name)).size !== out.length) return null;
    entries = out;
  }
  return { oid: oidV.toLowerCase(), kind: kindV, sizeBytes: sizeV, treeId, parents, entries };
}

/** Mode classification (cycle-1 E10, cycle-2 SB-5): modes are
 * DATA — canonical string spellings only (160000/0160000 gitlink,
 * 40000/040000 tree, the four blob modes); non-string modes refuse
 * at snapshot (never coerced), everything else is unknown-mode. */
function modeClass(mode: string): "gitlink" | "tree" | "blob" | "other" {
  if (mode === "160000" || mode === "0160000") return "gitlink";
  if (mode === "40000" || mode === "040000") return "tree";
  if (mode === "100644" || mode === "100664" || mode === "100755" || mode === "120000") return "blob";
  return "other";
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
  // req carrier snapshot (cycle-4 E4#5): the exported door reads
  // every req field exactly once under guard; parents are
  // normalized through the same materializer the doors use, and
  // a malformed list is a check-(3) verdict, never a raw throw.
  const tipShaRaw = readField(req, "tipSha", "closure request");
  const recordedTreeRaw = readField(req, "taskTipTree", "closure request");
  const parentsRaw = readField(req, "parents", "closure request");
  const bundleBytesRaw = readField(req, "bundleBytes", "closure request");
  const bundlePathRaw = readField(req, "bundlePath", "closure request");
  const bundleCarrier = readField(bundle, "loadIsolated", "bundle adapter");
  void bundleCarrier;
  const tipSha = normalizeObjectId(tipShaRaw);
  const recordedTree = normalizeObjectId(recordedTreeRaw);
  const parents = materializeParents(parentsRaw);
  const bounds = readField(req, "bounds", "closure request") as RetentionBounds;
  if (tipSha === null || recordedTree === null) {
    throw new RetentionError("bad-args", "tipSha/taskTipTree must be object ids");
  }

  // Bound sanity (caller contract) — every bound and the byte
  // input are screened BEFORE any comparison (audit T7/E5: a NaN
  // comparison is false and would wave the bundle through). The
  // bounds carrier is snapshotted under guard (audit Q5b): a
  // throwing field getter refuses typed, never raw.
  const boundsSnap = snapshotBounds(bounds);
  if (boundsSnap === null) {
    throw new RetentionError("bad-args", "retention bounds must be positive integers (or omitted for the contract defaults)");
  }
  if (typeof bundleBytesRaw !== "number" || !Number.isInteger(bundleBytesRaw) || bundleBytesRaw < 0) {
    return fail({ check: 5, reason: "bundle byte size is not a finite nonnegative integer (unaccountable — refused before any load)" });
  }

  if (parents === null) {
    return fail({ check: 3, reason: "recorded parent list is malformed (not a dense list of object ids) — check (3) cannot be satisfied" });
  }
  // (5a) archive byte bound — checked before any load work.
  if (bundleBytesRaw > boundsSnap.maxArchiveBytes) {
    return fail({ check: 5, reason: `bundle bytes ${bundleBytesRaw} exceed maxArchiveBytes ${boundsSnap.maxArchiveBytes}` });
  }

  // (1) header/tip agreement + prerequisite-free v3 form. The
  // header is snapshotted under guard (audit T5/E3): a throwing
  // field or a malformed shape fails check (1), never raw.
  let headerSnap: { version: number; prerequisites: readonly string[]; refValues: readonly string[] } | null = null;
  try {
    const h = bundle.readBundleHeader(bundlePathRaw as string) as unknown;
    if (h !== null && typeof h === "object") {
      const hr = h as Record<string, unknown>;
      const version = hr["version"];
      const prereq = tryArrayOf(hr["prerequisites"]);
      const refsRaw = hr["refs"];
      const refObj = refsRaw !== null && typeof refsRaw === "object" && !Array.isArray(refsRaw) ? (refsRaw as Record<string, unknown>) : null;
      if (typeof version === "number" && prereq !== null && refObj !== null) {
        const refValues: string[] = [];
        let okRefs = true;
        for (const k of Object.keys(refObj)) {
          const v = refObj[k];
          const n = normalizeObjectId(v);
          if (n === null) { okRefs = false; break; }
          refValues.push(n);
        }
        if (okRefs) {
          const prereqs: string[] = [];
          let okPrereq = true;
          const plen = denseLength(prereq);
          if (plen === null) okPrereq = false;
          else {
            for (let i = 0; i < plen; i++) {
              const el = prereq[i];
              if (typeof el !== "string") { okPrereq = false; break; }
              prereqs.push(el);
            }
          }
          if (okPrereq) headerSnap = { version, prerequisites: prereqs, refValues };
        }
      }
    }
  } catch {
    headerSnap = null;
  }
  if (headerSnap === null) {
    return fail({ check: 1, reason: "bundle header unreadable or malformed (version/prerequisites/refs not snapshottable)" });
  }
  if (headerSnap.version !== 3) {
    return fail({ check: 1, reason: `bundle header version ${headerSnap.version} is not 3 — the ONE accepted archive form is a prerequisite-free v3 bundle` });
  }
  if (headerSnap.prerequisites.length > 0) {
    return fail({ check: 1, reason: "bundle is not prerequisite-free (prerequisites present — the accepted form is prerequisite-free v3)" });
  }
  // Tip-set equality (cycle-3 T3#3): §14.14.4 (1) requires the
  // header tip(s) to EQUAL the recorded tip — a bundle also
  // advertising other tips is a different archive than the one
  // being verified (a consumer selecting the other ref gets a
  // different history than the gate recorded).
  if (headerSnap.refValues.length === 0 || headerSnap.refValues.some((v) => v !== tipSha)) {
    return fail({ check: 1, reason: "bundle header refs do not equal the recorded tip set" });
  }

  // Load isolated store (no alternates — the walk below sees ONLY
  // what the bundle carries; that is what makes (4) meaningful).
  let storeRaw: unknown;
  try {
    storeRaw = bundle.loadIsolated(bundlePathRaw as string);
  } catch {
    return fail({ check: 2, reason: "bundle does not load into an isolated store" });
  }
  if (storeRaw === null || typeof storeRaw !== "object") {
    return fail({ check: 2, reason: "isolated store is not an object (adapter fault — refused fail-closed)" });
  }
  const store = storeRaw as BundleStoreIfc;
  // Memoized snapshots (cycle-2 audit E6): each oid is read from
  // the adapter exactly once per closure call — checks (2)/(2c)
  // and the walk share the snapshot, so a stateful get() cannot
  // pass check (3) and shed edges on the walk's re-read.
  const snapCache = new Map<string, ObjectSnap | null>();
  const getSnap = (oid: string): ObjectSnap | null => {
    const hit = snapCache.get(oid);
    if (hit !== undefined) return hit;
    let raw: unknown;
    try { raw = store.get(oid); } catch { snapCache.set(oid, null); return null; }
    const snap = snapshotObject(raw);
    snapCache.set(oid, snap);
    return snap;
  };

  // (5b) object-count bound.
  let count = 0;
  try { count = store.objectCount(); } catch {
    return fail({ check: 5, reason: "store object count unreadable" });
  }
  if (!Number.isInteger(count) || count < 0 || !isCanonicalNumber(count)) {
    return fail({ check: 5, reason: "store object count is malformed (outside the canonical integer domain the record must encode)" });
  }
  if (count > boundsSnap.maxArchiveObjects) {
    return fail({ check: 5, reason: `object count ${count} exceeds maxArchiveObjects ${boundsSnap.maxArchiveObjects}` });
  }

  // (2) recorded-identity presence: tip commit present, IS a
  // commit, names the recorded tree, and that tree is present.
  const tipObj = getSnap(tipSha);
  if (tipObj === null || tipObj.oid !== tipSha || tipObj.kind !== "commit") {
    return fail({ check: 2, reason: "recorded tip object is absent from the isolated store (or is not a commit naming itself)" });
  }
  if (tipObj.treeId === null || tipObj.treeId !== recordedTree) {
    return fail({ check: 2, reason: "tip object's tree differs from the recorded taskTipTree" });
  }
  // Tree presence via the memoized snapshot channel (cycle-4
  // E4#4): has() and get() are two channels into one live store;
  // presence is judged by the same snapshot the walk consumes.
  if (getSnap(recordedTree) === null) {
    return fail({ check: 2, reason: "recorded tip tree is absent from the isolated store (or unreadable)" });
  }

  // (3) parent-list resolution: every DECLARED parent present;
  // a root tip (declared parents []) is vacuous — and only that.
  // The tip object must AGREE with the declared list (a commit
  // naming no parents field has no declared parents to agree
  // with — absent field refuses unless the list is empty).
  if (tipObj.parents === null && parents.length > 0) {
    return fail({ check: 3, reason: "tip object names no parent list (field absent) while recorded parents are declared" });
  }
  const tipParents = tipObj.parents ?? [];
  if (tipParents.length !== parents.length || tipParents.some((pp, i) => pp !== parents[i])) {
    return fail({ check: 3, reason: "tip object's parents differ from the recorded parent list" });
  }

  // (2c) recorded parent trees: every recorded parent commit's
  // tree must be present in the isolated store (§14.14.4 (2)).
  for (const pp of parents) {
    const pObj = getSnap(pp);
    if (pObj === null || pObj.oid !== pp || pObj.kind !== "commit" || pObj.treeId === null) {
      return fail({ check: 3, reason: `recorded parent ${pp} is absent or names no tree` });
    }
    if (getSnap(pObj.treeId) === null) {
      return fail({ check: 3, reason: `recorded parent ${pp}'s tree is absent from the isolated store` });
    }
  }

  // (4) FULL RECURSIVE REACHABILITY — walk every object reachable
  // from the tip in the isolated store. Edges are KIND-CHECKED
  // (cycle-1 T2): a commit edge must resolve to a commit/tree as
  // claimed, a tree entry to the kind its mode claims, a tag must
  // name its target — missing edge lists fail closed by kind.
  // Accounting is per DISTINCT physical object (cycle-2 T2#3/E2):
  // git legitimately shares subtrees, so a tree reached under two
  // prefixes is walked for edges under both (gitlink paths need
  // every prefix) but its bytes/count are charged once. Seen
  // keys are (expect,oid,prefix-for-trees): a blob visited first
  // never skips a later commit edge (cycle-2 T2#1/E7).
  // Gitlink candidates are collected and refused AFTER the walk
  // with the longest full path found (cycle-2 E3) — first-visit
  // order must not choose the named path.
  const seenKeys = new Set<string>();
  const chargedOids = new Set<string>();
  const gitlinkPaths: string[] = [];
  // First non-gitlink walk fault, deferred (cycle-3 T3#5/E3#5):
  // a missing/malformed co-fault must not mask a gitlink refusal
  // the D3-a rule requires to name the path — the walk continues
  // (faulted subtrees are not expanded) and the gitlink verdict
  // wins post-walk. Bounds faults (check 5) stay immediate: they
  // are the termination valve.
  let deferredFault: ClosureFailure | null = null;
  const defer = (f: ClosureFailure): void => { if (deferredFault === null) deferredFault = f; };
  type Frame = { oid: string; prefix: string; expect: "commit" | "tree" | "blob" | "any" };
  const stack: Frame[] = [{ oid: tipSha, prefix: "", expect: "commit" }];
  let walkBytes = 0;
  let reachableCount = 0;
  // Visits bound (cycle-3 T3#1/E3#1): tree expansions are keyed by
  // (oid,prefix), so cyclic/exponential sharing generates unbounded
  // distinct keys while distinct-object accounting stands still.
  // EVERY expansion counts against maxArchiveObjects — the walk
  // is bounded in time as well as in objects.
  let visits = 0;
  while (stack.length > 0) {
    const frame = stack.pop() as Frame;
    const oid = frame.oid;
    const seenKey = frame.expect === "tree" ? `tree:${oid}@${frame.prefix}` : `${frame.expect}:${oid}`;
    if (seenKeys.has(seenKey)) continue;
    seenKeys.add(seenKey);
    visits++;
    // Termination valve (cycle-4 T4#2): expansions per distinct
    // object are bounded work, not policy objects — the valve is
    // a generous multiple of the object bound so honest sharing
    // at the bound passes, while cyclic/exponential graphs still
    // terminate checked. Distinct-object policy enforcement is
    // reachableCount below.
    if (visits > boundsSnap.maxArchiveObjects * 16 + 1024) {
      if (gitlinkPaths.length > 0) break;
      return fail({ check: 5, reason: `reachability walk visits ${visits} exceed the bounded-walk valve (cyclic/exponential tree sharing refused)` });
    }
    const obj = getSnap(oid);
    if (obj === null) {
      defer({ check: 4, reason: `reachable object ${oid} is missing or malformed in the isolated store`, missing: oid });
      continue;
    }
    if (obj.oid !== oid) {
      defer({ check: 4, reason: `object at ${oid} names itself ${obj.oid} — store identity mismatch refused fail-closed` });
      continue;
    }
    if (frame.expect !== "any" && obj.kind !== frame.expect) {
      defer({ check: 4, reason: `reachable object ${oid} is a ${obj.kind}, but the claiming edge expects a ${frame.expect} (kind-checked edges, cycle-1 T2)` });
      continue;
    }
    // Charge bytes/count once per physical object.
    if (!chargedOids.has(oid)) {
      chargedOids.add(oid);
      reachableCount++;
      walkBytes += obj.sizeBytes;
    }
    if (obj.kind === "commit") {
      if (obj.treeId === null) {
        defer({ check: 4, reason: `commit ${oid} names no tree — its tree edge cannot be verified (fail-closed)` });
      } else {
        stack.push({ oid: obj.treeId, prefix: "", expect: "tree" });
      }
      if (oid !== tipSha && obj.parents === null) {
        defer({ check: 4, reason: `ancestor commit ${oid} names no parent list — its ancestry cannot be verified (fail-closed; absent field is NOT a root claim)` });
      }
      for (const par of obj.parents ?? []) stack.push({ oid: par, prefix: "", expect: "commit" });
    } else if (obj.kind === "tree") {
      if (obj.entries === null) {
        defer({ check: 4, reason: `tree ${oid} reports no entries — its descendants cannot be verified (fail-closed)` });
        // Bounds checks below still apply; skip entry expansion.
        // A collected gitlink still wins the naming (ember5#2).
        if (walkBytes > boundsSnap.maxArchiveWalkBytes) {
          if (gitlinkPaths.length > 0) break;
          return fail({ check: 5, reason: `reachability walk bytes ${walkBytes} exceed maxArchiveWalkBytes ${boundsSnap.maxArchiveWalkBytes}` });
        }
        continue;
      }
      for (const e of obj.entries) {
        const fullPath = frame.prefix === "" ? e.name : `${frame.prefix}/${e.name}`;
        const cls = modeClass(e.mode);
        if (cls === "gitlink") {
          gitlinkPaths.push(fullPath);
          continue;
        }
        if (cls === "other") {
          defer({ check: 4, reason: `tree entry "${fullPath}" carries unknown mode "${e.mode}" — unclassifiable edge refused fail-closed` });
          continue;
        }
        stack.push({ oid: e.oid, prefix: cls === "tree" ? fullPath : frame.prefix, expect: cls });
      }
    } else if (obj.kind === "tag") {
      if (obj.entries === null || obj.entries.length === 0) {
        defer({ check: 4, reason: `tag ${oid} names no target — its edge cannot be verified (fail-closed)` });
      } else
      for (const e of obj.entries) {
        // Tag targets are mode-classified like every edge
        // (cycle-3 E8): a gitlink-mode entry refuses as D3-a,
        // never presence-walked; unknown modes refuse.
        const cls = modeClass(e.mode);
        if (cls === "gitlink") { gitlinkPaths.push(e.name); continue; }
        if (cls === "other") { defer({ check: 4, reason: `tag entry "${e.name}" carries unknown mode "${e.mode}" — unclassifiable edge refused fail-closed` }); continue; }
        stack.push({ oid: e.oid, prefix: "", expect: "any" });
      }
    } else if (obj.kind === "blob") {
      // Leaf: no edges to verify.
    } else {
      defer({ check: 4, reason: `object ${oid} has unknown kind "${obj.kind}" — unclassifiable object refused fail-closed` });
    }
    if (walkBytes > boundsSnap.maxArchiveWalkBytes) {
      if (gitlinkPaths.length > 0) break;
      return fail({ check: 5, reason: `reachability walk bytes ${walkBytes} exceed maxArchiveWalkBytes ${boundsSnap.maxArchiveWalkBytes}` });
    }
    if (reachableCount > boundsSnap.maxArchiveObjects) {
      if (gitlinkPaths.length > 0) break;
      return fail({ check: 5, reason: `reachable objects exceed maxArchiveObjects ${boundsSnap.maxArchiveObjects}` });
    }
  }
  if (gitlinkPaths.length > 0) {
    // Longest full path (ties: lexicographic) — deterministic and
    // independent of visit order.
    gitlinkPaths.sort((a, b) => b.length - a.length || (a < b ? -1 : a > b ? 1 : 0));
    const gp = gitlinkPaths[0] as string;
    return fail({ check: 4, reason: `gitlink edge at tree path "${gp}" (mode 160000) — archival refusal naming the path (D3-a); the ref is kept`, gitlinkPath: gp });
  }
  if (deferredFault !== null) {
    return fail(deferredFault);
  }
  // The enumerated reachable set must fit inside the bundle's
  // object set (cycle-1 T10): objectCount from the adapter is a
  // claim; the walk just enumerated `reachableCount` distinct
  // objects the bundle provably holds — a count below that is a
  // lying adapter and the recorded count would be fiction.
  if (count < reachableCount) {
    return fail({ check: 5, reason: `store object count ${count} is below the ${reachableCount} objects the reachability walk enumerated — adapter count refused as fiction` });
  }
  // §14.14.4: objectCount is FROM enumeration step (4) — the
  // distinct reachable set (padding is in the store count, not
  // in the record).
  return { ok: true, objectCount: reachableCount, walkBytes };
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

/** Snapshot the four door carriers + now ONCE (audit T4/E4): the
 * args object, retention request, bundle/refs/log adapters and
 * now are each read exactly once under guard; a throwing getter
 * or a swapped adapter mid-operation cannot fork the operation.
 * Bounds snapshot: absent ⇒ contract defaults; present ⇒ each
 * field screened (positive integers) or the caller refuses. */
interface DoorSnap {
  readonly bundle: BundleIfc;
  readonly refs: RefStoreIfc;
  readonly log: S5LogLike;
  readonly episodeId: string;
  readonly gateId: string;
  readonly taskTipN: string;
  readonly taskTipTreeN: string;
  readonly parentsSnap: string[];
  readonly bundlePath: string;
  readonly tempPath: string;
  readonly bounds: RetentionBounds;
  readonly now: number;
}

function snapshotBounds(raw: unknown): RetentionBounds | null {
  if (raw === undefined) return DEFAULT_RETENTION_BOUNDS;
  if (raw === null || typeof raw !== "object") return null;
  let a: unknown, b: unknown, c: unknown;
  try {
    const r = raw as Record<string, unknown>;
    a = r["maxArchiveBytes"]; b = r["maxArchiveObjects"]; c = r["maxArchiveWalkBytes"];
  } catch { return null; }
  if (typeof a !== "number" || !Number.isInteger(a) || a < 1) return null;
  if (typeof b !== "number" || !Number.isInteger(b) || b < 1) return null;
  if (typeof c !== "number" || !Number.isInteger(c) || c < 1) return null;
  return { maxArchiveBytes: a, maxArchiveObjects: b, maxArchiveWalkBytes: c };
}

function snapshotDoor(args: unknown, what: string): DoorSnap {
  const bad = (m: string): never => { throw new RetentionError("bad-args", m); };
  let carrier: unknown;
  try { carrier = readField(args, "retention", what); } catch { return bad(`${what} carrier is unreadable (throwing getter)`); }
  if (carrier === null || typeof carrier !== "object") return bad(`${what} carrier is required`);
  const reqC = carrier as Record<string, unknown>;
  const episodeId = readField(reqC, "episodeId", `${what} retention request`);
  const gateId = readField(reqC, "gateId", `${what} retention request`);
  const taskTip = readField(reqC, "taskTip", `${what} retention request`);
  const taskTipTree = readField(reqC, "taskTipTree", `${what} retention request`);
  const parentsRaw = readField(reqC, "taskTipParents", `${what} retention request`);
  const taskBase = readField(reqC, "taskBase", `${what} retention request`);
  const bundlePath = readField(reqC, "bundlePath", `${what} retention request`);
  const tempPath = readField(reqC, "tempPath", `${what} retention request`);
  const boundsRaw = readField(reqC, "bounds", `${what} retention request`);
  const now = readField(args, "now", `${what} args`);
  const bundle = readField(args, "bundle", `${what} args`) as BundleIfc;
  const refs = readField(args, "refs", `${what} args`) as RefStoreIfc;
  const log = readField(args, "log", `${what} args`) as S5LogLike;
  if (typeof episodeId !== "string" || episodeId === "" || !isCanonicalString(episodeId)) return bad("episodeId must be a non-empty canonical string");
  if (typeof gateId !== "string" || gateId === "" || !isCanonicalString(gateId)) return bad("gateId must be a non-empty canonical string");
  const taskTipN = normalizeObjectId(taskTip);
  if (taskTipN === null) return bad("taskTip must be an object id");
  const taskTipTreeN = normalizeObjectId(taskTipTree);
  if (taskTipTreeN === null) return bad("taskTipTree must be an object id");
  const parentsSnap = materializeParents(parentsRaw);
  if (parentsSnap === null) return bad("taskTipParents must be an array of object ids (complete ordered list)");
  // taskBase is part of the gate identity payload (§14.14.4) —
  // screened as an object id even though closure does not consume
  // it, so a miswired base refuses loudly (cycle-2 E11).
  if (normalizeObjectId(taskBase) === null && taskBase !== undefined) return bad("taskBase must be an object id");
  if (typeof bundlePath !== "string" || bundlePath === "" || !isCanonicalString(bundlePath)) return bad("bundlePath must be a non-empty canonical string");
  if (typeof tempPath !== "string" || tempPath === "" || !isCanonicalString(tempPath)) return bad("tempPath must be a non-empty canonical string");
  if (bundlePath === tempPath) return bad("tempPath must differ from bundlePath (write-temp→rename-excl publication is vacuous otherwise)");
  const bounds = snapshotBounds(boundsRaw);
  if (bounds === null) return bad("bounds must be positive integers (or omitted for the contract defaults)");
  // ts/verifiedAt domains (audit T9/E8): the record validator
  // requires nonnegative integer ts in the canonical domain.
  if (typeof now !== "number" || !Number.isInteger(now) || now < 0 || !isCanonicalNumber(now)) {
    return bad("now must be a nonnegative integer in the canonical domain (ts/verifiedAt domain)");
  }
  return { bundle, refs, log, episodeId: episodeId as string, gateId: gateId as string, taskTipN, taskTipTreeN, parentsSnap, bundlePath: bundlePath as string, tempPath: tempPath as string, bounds, now: now as number };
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
  const taskTipN = normalizeObjectId(taskTip);
  if (taskTipN === null) {
    throw new RetentionError("bad-args", "taskTip must be an object id");
  }
  const ref = taskTipRef(episodeId, taskTipN);
  try {
    refs.setRef(ref, taskTipN as string);
  } catch {
    throw new RetentionError("bad-args", "ref obligation setRef failed (store unreadable) — the gate must not proceed unpinned");
  }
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
  const door = snapshotDoor(args, "archive");
  const { bundle, refs, log } = door;

  // Standing-artifact convergence FIRST (cycle-4 T4#6): a prior
  // attempt may have published bundle A (different pack bytes
  // than a regeneration B would produce — pack order is not
  // canonical). If bytes stand at the final path AND close over
  // the recorded identity, adopt them: skip create+publish. The
  // durable-record agreement below then binds the record to A.
  {
    let standing = false;
    try { standing = bundle.exists(door.bundlePath) === true; } catch { standing = false; }
    if (standing) {
      let sBytes = -1;
      try { sBytes = bundle.sizeOf(door.bundlePath); } catch { sBytes = -1; }
      if (Number.isInteger(sBytes) && sBytes >= 0) {
        const sClosure = checkBundleClosure(bundle, {
          bundlePath: door.bundlePath,
          tipSha: door.taskTipN,
          taskTipTree: door.taskTipTreeN,
          parents: door.parentsSnap,
          bounds: door.bounds,
          bundleBytes: sBytes,
        });
        if (sClosure.ok) {
          let sSha = "";
          try { sSha = bundle.sha256Of(door.bundlePath); } catch { sSha = ""; }
          if (isSha256Hex(sSha)) {
            const record2: TaskTipArchivedRecord = {
              kind: "task-tip-archived",
              schema: ENVELOPE_SCHEMA,
              id: mintUlid(),
              ts: door.now,
              episodeId: door.episodeId,
              gateId: door.gateId,
              bundleRef: door.bundlePath,
              sha256: sSha,
              tipSha: door.taskTipN,
              objectCount: sClosure.objectCount,
              verifiedAt: door.now,
            };
            if (!isCanonicalSized(record2)) {
              return { verdict: "refused", failure: { check: 0, reason: "minted task-tip-archived record exceeds the canonical-size cap — refusing before append (standing bundle unrecorded; ref kept)" } };
            }
            return finishArchive(door, bundle, refs, log, record2);
          }
        }
      }
    }
  }

  // Create the bundle at the temp path (prerequisite-free form is
  // the adapter's contract; closure (1) verifies it). The
  // adapter's reported digest/bytes are screened before use
  // (audit T10/E8): a malformed digest is never recorded.
  // The creation result is snapshotted under guard, read once
  // (cycle-2 T2#2-class): a throwing/changing getter refuses
  // typed instead of raw-throwing or forking checked vs used
  // values. The recorded digest is then bound to the TEMP BYTES
  // THEMSELVES (cycle-2 E9): sha256Of(temp) must equal the claim,
  // or the claim is adapter fiction and nothing is recorded.
  let created: { sha256: string; bytes: number };
  try {
    const raw = bundle.createBundle(door.taskTipN, door.tempPath) as unknown;
    const sha = readField(raw, "sha256", "bundle creation result");
    const bytes = readField(raw, "bytes", "bundle creation result");
    if (typeof sha !== "string" || typeof bytes !== "number") throw new Error("shape");
    created = { sha256: sha, bytes };
  } catch {
    return { verdict: "refused", failure: { check: 0, reason: "bundle creation failed or reported an unreadable result — refusing typed" } };
  }
  if (!isSha256Hex(created.sha256) || !Number.isInteger(created.bytes) || created.bytes < 0) {
    return { verdict: "refused", failure: { check: 0, reason: "bundle creation reported a malformed digest/size — refusing to record adapter fiction" } };
  }
  let tempSha = "";
  try { tempSha = bundle.sha256Of(door.tempPath); } catch { tempSha = ""; }
  if (tempSha !== created.sha256) {
    return { verdict: "refused", failure: { check: 0, reason: "creation digest does not match the temp bytes the closure verified — adapter fiction refused" } };
  }
  // Claimed size cross-checked against the actual temp bytes
  // (cycle-3 T3#2): an understated creation size must not wave an
  // over-bounds bundle past check (5a) only for replay to lose it.
  let tempBytes = -1;
  try { tempBytes = bundle.sizeOf(door.tempPath); } catch { tempBytes = -1; }
  if (tempBytes !== created.bytes) {
    return { verdict: "refused", failure: { check: 0, reason: "creation size does not match the actual temp bytes — adapter fiction refused" } };
  }
  const closure = checkBundleClosure(bundle, {
    bundlePath: door.tempPath,
    tipSha: door.taskTipN,
    taskTipTree: door.taskTipTreeN,
    parents: door.parentsSnap,
    bounds: door.bounds,
    bundleBytes: created.bytes,
  });
  if (!closure.ok) {
    return { verdict: "refused", failure: closure.failure };
  }

  // Publish durably BEFORE the record exists — or CONVERGE on a
  // prior crash's publication (audit T13): if bytes already stand
  // at the final path and digest-match the just-verified bundle,
  // reuse them (the exclusive publish would EEXIST forever
  // otherwise); divergent standing bytes refuse (corruption —
  // never overwritten, never recorded against).
  // Seam contract (cycle-2 T2#6 adjudication): `exists` MUST
  // report only durably published paths (fsync(temp)+rename-excl
  // +fsync(dir) completed by the adapter's publish) — provenance
  // is the adapter's to guarantee, the digest re-verify here is
  // the lane's. A publish throw re-probes exists() (T2#7): a
  // raced identical winner converges instead of refusing forever.
  const standingSha = (): string => {
    try { return bundle.sha256Of(door.bundlePath); } catch { return ""; }
  };
  let publishedSha = created.sha256;
  let alreadyThere = false;
  try { alreadyThere = bundle.exists(door.bundlePath) === true; } catch { alreadyThere = false; }
  if (alreadyThere) {
    if (standingSha() !== created.sha256) {
      return { verdict: "refused", failure: { check: 0, reason: "standing bytes at the bundle path digest-differs from the verified bundle — corruption refused (never overwritten)" } };
    }
  } else {
    let publishedSnap: { sha256: string; bytes: number } | null = null;
    try {
      const raw = bundle.publish(door.tempPath, door.bundlePath) as unknown;
      const psha = readField(raw, "sha256", "bundle publication result");
      const pbytes = readField(raw, "bytes", "bundle publication result");
      if (typeof psha === "string" && typeof pbytes === "number") publishedSnap = { sha256: psha, bytes: pbytes };
    } catch {
      publishedSnap = null;
    }
    if (publishedSnap === null) {
      // Raced winner? (cycle-2 T2#7) — verify and converge.
      let raced = false;
      try { raced = bundle.exists(door.bundlePath) === true; } catch { raced = false; }
      if (raced && standingSha() === created.sha256) {
        publishedSha = created.sha256;
      } else {
        return { verdict: "refused", failure: { check: 0, reason: "bundle publication failed (nothing recorded, ref kept)" } };
      }
    } else if (!isSha256Hex(publishedSnap.sha256) || publishedSnap.sha256 !== created.sha256) {
      return { verdict: "refused", failure: { check: 0, reason: "published bundle sha256 differs from the verified bundle — refusing to record" } };
    } else {
      publishedSha = publishedSnap.sha256;
    }
  }

  const record: TaskTipArchivedRecord = {
    kind: "task-tip-archived",
    schema: ENVELOPE_SCHEMA,
    id: mintUlid(),
    ts: door.now,
    episodeId: door.episodeId,
    gateId: door.gateId,
    bundleRef: door.bundlePath,
    sha256: publishedSha,
    tipSha: door.taskTipN,
    objectCount: closure.objectCount,
    verifiedAt: door.now,
  };
  // Whole-record canonical-size screen (cycle-3 T3#7/E3#9):
  // individually-canonical fields can sum past the 1 MiB
  // canonical cap — an uncanonicalizable record must never be
  // published-then-appended (sibling-door isCanonicalSized rule).
  if (!isCanonicalSized(record)) {
    return { verdict: "refused", failure: { check: 0, reason: "minted task-tip-archived record exceeds the canonical-size cap — refusing before append (bundle published, unrecorded; ref kept)" } };
  }
  return finishArchive(door, bundle, refs, log, record);
}

/**
 * The append+prune tail shared by the publish path and the
 * standing-artifact path (cycle-4 T4#6): append INSIDE the lock
 * against the DURABLE prefix, agreement-screen every same-gate
 * record, then prune only against the durable record's own
 * bundle after sha256 re-verification.
 */
function finishArchive(
  door: DoorSnap,
  bundle: BundleIfc,
  refs: RefStoreIfc,
  log: S5LogLike,
  record: TaskTipArchivedRecord,
): ArchiveVerdict {
  // Append INSIDE the lock against the DURABLE prefix (audit
  // T1/E1, the cycle-1 blocker): an existing task-tip-archived
  // record for this gate is honored ONLY when it agrees on
  // (episodeId, gateId, bundleRef, sha256, tipSha) — the prune
  // below then targets the DURABLE record's bundle, never a
  // same-gate lookalike with different bytes. A divergent
  // same-gate record refuses (replay-integrity class).
  let durableRecord: TaskTipArchivedRecord = record;
  try {
    log.appendUnit((prefix) => {
      // EVERY same-gate record must agree on the full computed
      // tuple AND pass the record-domain screen (cycle-2
      // T2#4/#5/E5): a `find()` first-match reopens the cycle-1
      // lookalike prune, and an agreeing-but-malformed durable
      // record (missing counts, bogus envelope) must never be
      // adopted as authoritative.
      const sameGate = (prefix.records as readonly TaskTipArchivedRecord[]).filter(
        (r) => r.kind === "task-tip-archived" && r.gateId === record.gateId,
      );
      for (const e of sameGate) {
        const agrees =
          e.episodeId === record.episodeId &&
          e.bundleRef === record.bundleRef &&
          e.sha256 === record.sha256 &&
          e.tipSha === record.tipSha &&
          e.objectCount === record.objectCount;
        const WIRE_FIELDS = new Set(["kind", "schema", "id", "ts", "episodeId", "taskId", "gateId", "bundleRef", "sha256", "tipSha", "objectCount", "verifiedAt"]);
        const closedKeys = Object.keys(e as unknown as Record<string, unknown>).every((k) => WIRE_FIELDS.has(k));
        const taskIdOk = e.taskId === undefined || e.taskId === null || (typeof e.taskId === "string" && isCanonicalString(e.taskId));
        const wellFormed =
          closedKeys && taskIdOk && isCanonicalSized(e) &&
          e.schema === ENVELOPE_SCHEMA &&
          isUlid(e.id) &&
          Number.isInteger(e.ts) && (e.ts as number) >= 0 && isCanonicalNumber(e.ts) &&
          isSha256Hex(e.sha256) &&
          Number.isInteger(e.objectCount) && (e.objectCount as number) >= 0 && isCanonicalNumber(e.objectCount) &&
          Number.isInteger(e.verifiedAt) && (e.verifiedAt as number) >= 0 && isCanonicalNumber(e.verifiedAt);
        if (!agrees || !wellFormed) {
          throw new RetentionError("bad-args", "a divergent or malformed task-tip-archived record already stands for this gate (replay-integrity refusal — refusing to prune against a lookalike)");
        }
      }
      if (sameGate.length > 0) {
        durableRecord = sameGate[0] as TaskTipArchivedRecord;
        return [...prefix.records];
      }
      return [...prefix.records, record as never];
    });
  } catch (e) {
    if (e instanceof RetentionError) {
      return { verdict: "refused", failure: { check: 0, reason: e.message } };
    }
    // The append threw after publication: the outcome is unknown
    // (the unit may or may not have landed — the S5 durable-but-
    // refused-ack class). Refused verdict, ref kept; a retry of
    // the same archive converges (publication reuse + prefix
    // agreement above). Never claim "nothing appended".
    return { verdict: "refused", failure: { check: 0, reason: "archive record append threw after publication (outcome unknown — re-read the log before retrying; ref kept)" } };
  }

  // Prune only after the DURABLE record + sha256 re-verify of the
  // durable record's OWN bundle (audit T1/T12): a re-verify
  // failure is a REFUSAL naming the unusable archive, never a
  // silent archived verdict.
  let recheck = "";
  try { recheck = bundle.sha256Of(durableRecord.bundleRef); } catch { recheck = ""; }
  if (recheck !== durableRecord.sha256) {
    return { verdict: "refused", failure: { check: 0, reason: "archive recorded but its bundle fails sha256 re-verification — REFUSED (ref kept; the named archive is unusable)" } };
  }
  try {
    refs.deleteRef(taskTipRef(door.episodeId, door.taskTipN));
  } catch {
    return { verdict: "refused", failure: { check: 0, reason: "archive recorded but ref prune failed — ref kept (replay prefers the ref; harmless redundancy)" } };
  }
  return { verdict: "archived", record: durableRecord };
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
  // Snapshot every carrier field exactly once (audit T4/E4):
  // nothing below re-reads args.
  const episodeId = readField(args, "episodeId", "replay args");
  const taskTipRaw = readField(args, "taskTip", "replay args");
  const taskTipTreeRaw = readField(args, "taskTipTree", "replay args");
  const parentsRaw = readField(args, "taskTipParents", "replay args");
  const bundlePath = readField(args, "bundlePath", "replay args");
  const expectedSha256 = readField(args, "expectedSha256", "replay args");
  const boundsRaw = readField(args, "bounds", "replay args");
  const refs = readField(args, "refs", "replay args") as RefStoreIfc;
  const bundle = readField(args, "bundle", "replay args") as BundleIfc;
  if (typeof episodeId !== "string" || episodeId === "" || !isCanonicalString(episodeId)) {
    throw new RetentionError("bad-args", "episodeId must be a non-empty canonical string");
  }
  // Normalize the recorded tip (audit T11/E7): establishment and
  // archival normalize; replay must agree or a live gated tip
  // reports lost on a case difference alone.
  const taskTipN = normalizeObjectId(taskTipRaw);
  if (taskTipN === null) {
    throw new RetentionError("bad-args", "taskTip must be an object id");
  }
  const taskTipTreeN = normalizeObjectId(taskTipTreeRaw);
  if (taskTipTreeN === null) {
    throw new RetentionError("bad-args", "taskTipTree must be an object id");
  }
  const parentsSnap = materializeParents(parentsRaw);
  const bounds = snapshotBounds(boundsRaw);
  if (bounds === null) {
    throw new RetentionError("bad-args", "bounds must be positive integers (or omitted for the contract defaults)");
  }
  const ref = taskTipRef(episodeId as string, taskTipN);
  let present: string | null;
  try { present = refs.getRef(ref); } catch {
    return { verdict: "task-tip-lost", reason: "ref probe failed (store unreadable)" };
  }
  if (present !== null) {
    const presentN = normalizeObjectId(present);
    if (presentN !== null && presentN === taskTipN) return { verdict: "ref-ok", source: "ref" };
    let presentShown = "<unprintable>";
    try { presentShown = String(present); } catch { presentShown = "<unprintable>"; }
    return { verdict: "task-tip-lost", reason: `ref ${ref} points at ${presentShown}, not the recorded tip ${taskTipN}` };
  }
  // No ref: the named archive is MANDATORY and digest-bound
  // (audit T3/E6): replay without the durable record's digest is
  // reopening the v10 hole — any closure-valid replacement would
  // load. A missing/malformed/absent digest is task-tip-lost.
  if (bundlePath === null || bundlePath === undefined || typeof bundlePath !== "string" || bundlePath === "" || !isCanonicalString(bundlePath)) {
    return { verdict: "task-tip-lost", reason: "no ref and no archive bundle named" };
  }
  if (expectedSha256 === undefined || typeof expectedSha256 !== "string" || !isSha256Hex(expectedSha256)) {
    return { verdict: "task-tip-lost", reason: "no archived digest bound to this replay (mandatory digest re-verification — an unbound bundle never loads)" };
  }
  let actual = "";
  try { actual = bundle.sha256Of(bundlePath as string); } catch { actual = ""; }
  if (actual !== expectedSha256) {
    return { verdict: "task-tip-lost", reason: "bundle sha256 does not match the archived record" };
  }
  if (parentsSnap === null) {
    return { verdict: "task-tip-lost", reason: "recorded parent list is malformed (unreadable — replay cannot re-verify)" };
  }
  let bytes = 0;
  try { bytes = bundle.sizeOf(bundlePath as string); } catch {
    return { verdict: "task-tip-lost", reason: "bundle size unreadable" };
  }
  const closure = checkBundleClosure(bundle, {
    bundlePath,
    tipSha: taskTipN,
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
