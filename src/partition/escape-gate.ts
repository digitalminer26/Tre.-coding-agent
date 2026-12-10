/**
 * G5 step 6 — GR-e/f: the MANDATORY pre-integration escape gate
 * (docs/11 §14.14.4; mapping rows e/f in
 * docs/audits/g5-implementation-mapping.md).
 *
 * `gateTaskDelta` binds ONE task's base→tip delta to ITS governing
 * dispatch-authorization (the gate's base is never the merge
 * result — checking against head is the c2 concealment shape:
 * another task's landing can hide this task's escape).
 * `checkMergeResultScope` is the SEPARATE post-merge predicate
 * (cycle-1 finding 2): merge-result changes vs current head are
 * confined to the UNION of the integrated tasks' authorized
 * scopes. Neither replaces the other; G5 performs no merge
 * (§14.14.7) — the P12 caller invokes both.
 *
 * `verifyGatedCommitIdentity` is the integration-time
 * re-verification (GR-f): the presented commit must BE the gated
 * commit (object id, tree, recorded parents). A NEW commit whose
 * parent is the gated tip is refused (`candidate-substitution`) —
 * merge-tree consumes the gated tip T itself; the RESULTING
 * CANDIDATE SHA is a distinct binding (gate result, acceptance,
 * and CAS bind to it — schema:10967), never confused with T.
 *
 * Posture (contract island, sibling precedent): pure exported
 * functions over adapter-classified deltas; guarded one-touch
 * carrier reads (typed refusals, never raw); fail-closed on
 * ambiguous/unreadable classification (ambiguous renames are
 * OUT-of-scope by policy, never guessed in-scope). The git
 * adapter (diff classification) is injected via `TaskDeltaIfc` —
 * this module performs no I/O.
 */
import { pathAuthorized, verifyScopeDigest } from "./authorize.js";
import { isCanonicalNumber, isCanonicalString } from "./screen.js";
import type { DispatchAuthorizationRecord } from "../findings/records.js";

/* ============================ delta vocabulary ============================ */

/** One classified delta entry (the adapter's output per path).
 * `rename` carries BOTH endpoints — both must be authorized.
 * `gitlink` is a classified member like any other (in-scope
 * passes; out-of-scope is a scope-escape — the archival refusal
 * site is retention.ts/GR-g, not this gate). */
export type TaskDeltaEntry =
  | { readonly kind: "add" | "modify" | "delete" | "mode" | "type"; readonly path: string }
  | { readonly kind: "rename"; readonly from: string; readonly to: string }
  | { readonly kind: "gitlink"; readonly path: string }
  | { readonly kind: "ambiguous"; readonly paths: readonly string[] };

/** The adapter seam: classify one task's base→tip delta. A real
 * adapter runs `git diff --find-renames <taskBase> <taskTip>` and
 * classifies entries; unresolvable/ambiguous renames MUST classify
 * `ambiguous` (conservative). Throwing = unreadable tree =
 * fail-closed refusal at the gate. */
export interface TaskDeltaIfc {
  classify(taskBase: string, taskTip: string): readonly TaskDeltaEntry[];
}

/** The gated tip's full identity payload (log-durable in the gate
 * record — §14.14.4 v8/v9). */
export interface GatedTipIdentity {
  readonly taskId: string;
  readonly taskTip: string;
  readonly taskTipTree: string;
  readonly taskTipParents: readonly string[];
  readonly taskBase: string;
  readonly scopeDigest: string;
}

export type GateVerdict =
  | { readonly verdict: "pass"; readonly identity: GatedTipIdentity }
  | { readonly verdict: "refuse"; readonly reason: "scope-escape" | "base-mismatch" | "unreadable-delta" | "bad-authorization"; readonly paths: readonly string[]; readonly evidenceRef: string };

export type EscapeGateErrorCode = "bad-args";

export class EscapeGateError extends Error {
  readonly code: EscapeGateErrorCode;
  constructor(code: EscapeGateErrorCode, message: string) {
    super(`escape-gate: ${message}`);
    this.name = "EscapeGateError";
    this.code = code;
  }
}

/** CA-13: git object ids are exactly 40 (sha1) or 64 (sha256) hex;
 * case-insensitive screen, normalized lowercase at the gate edge so
 * minted identities compare equal to presented lowercase forms. */
function normalizeObjectId(v: unknown): string | null {
  if (typeof v !== "string") return null;
  if ((v.length !== 40 && v.length !== 64) || !/^[0-9a-f]+$/i.test(v)) return null;
  return v.toLowerCase();
}
function isObjectId(v: unknown): boolean {
  return normalizeObjectId(v) !== null;
}

/** CA-4: guarded display formatting — never String() a carrier value
 * bare (a hostile [Symbol.toPrimitive] must not raw-throw). */
function safeShow(v: unknown): string {
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean" || v === null || v === undefined) return String(v);
  return "<unprintable>";
}

/** One-touch guarded read of a carrier field (typed refusal on a
 * throwing/unreadable carrier — never a raw escape). */
function readField(carrier: unknown, key: string, what: string): unknown {
  if (carrier === null || typeof carrier !== "object") {
    throw new EscapeGateError("bad-args", `${what} carrier is required`);
  }
  try {
    return (carrier as Record<string, unknown>)[key];
  } catch {
    throw new EscapeGateError("bad-args", `${what}.${key} is unreadable (throwing getter) — the gate refuses on a carrier it cannot read`);
  }
}

/** The closed delta vocabulary (SA-3): an entry kind outside this
 * set is malformed adapter output, never interpolated as a modify. */
const DELTA_KINDS = new Set(["add", "modify", "delete", "mode", "type", "rename", "gitlink", "ambiguous"]);

/** One-touch guarded entry snapshot (SA-4): kind + path fields read
 * EXACTLY ONCE into locals; any throwing getter refuses typed
 * (EscapeGateError) at the merge predicate and unreadable-delta at
 * the gate (callers convert). Returns null on any fault. */
interface EntrySnap { readonly kind: string; readonly paths: readonly unknown[] }
function snapshotEntry(raw: unknown): EntrySnap | null {
  if (raw === null || typeof raw !== "object") return null;
  try {
    const kind = (raw as Record<string, unknown>)["kind"];
    if (typeof kind !== "string" || !DELTA_KINDS.has(kind)) return null;
    if (kind === "rename") {
      const from = (raw as Record<string, unknown>)["from"];
      const to = (raw as Record<string, unknown>)["to"];
      return { kind, paths: [from, to] };
    }
    if (kind === "ambiguous") {
      const paths = (raw as Record<string, unknown>)["paths"];
      if (!Array.isArray(paths)) return null;
      return { kind, paths: [...paths] };
    }
    const path = (raw as Record<string, unknown>)["path"];
    return { kind, paths: [path] };
  } catch {
    return null;
  }
}

/**
 * CA-8 path semantics (one semantics for both GR-e doors): delta
 * paths are GIT paths, never URL/fragment carriers — a `#` or a
 * non-NFC path is malformed classification, screened here so the
 * gate and the merge predicate can never diverge (previously the
 * gate NFC-normalized+stripped `#` via pathAuthorized while the
 * merge predicate compared literally).
 */
function isLiteralDeltaPath(p: unknown): p is string {
  if (typeof p !== "string" || p === "" || !isCanonicalString(p)) return false;
  if (p.includes("#") || p !== p.normalize("NFC")) return false;
  // DA-2: `.`/`..` SEGMENTS refuse (scope.ts vocabulary — a literal
  // prefix claim must mean the same path the authorization means;
  // "src/../secret" is not inside scope "src").
  for (const seg of p.split("/")) {
    if (seg === "." || seg === "..") return false;
  }
  return true;
}

/** Literal-scope membership over an already-materialized scope list
 * (the ONE semantics both doors use on snapshot values). */
function literalInScope(scope: readonly string[], p: string): boolean {
  for (const entryPath of scope) {
    if (entryPath === "*") return true;
    if (p === entryPath || p.startsWith(entryPath + "/")) return true;
  }
  return false;
}

/** Guarded array materialization (CA-5 completion): a trap proxy
 * throws at `Array.isArray` itself — catch and answer null. */
function tryArray(v: unknown): unknown[] | null {
  try {
    return Array.isArray(v) ? (v as unknown[]) : null;
  } catch {
    return null;
  }
}

/** Guarded length capture (EA-1): a throwing length getter or a
 * revoked proxy raw-throws at bare `.length` reads — capture under
 * guard, null on any fault (callers refuse typed/unreadable). */
function guardedLength(v: unknown): number | null {
  try {
    if (!Array.isArray(v)) return null;
    const n = v.length;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 0) return null;
    // IA-1 completion: a LYING length (0 while entries exist) is a
    // well-formed number the guard above accepts — cross-check
    // against the own-keys index count (a real array's length
    // equals its dense index count; sparse arrays were already
    // refused by the dense screens at their doors).
    let idxCount = 0;
    for (const k of Object.keys(v)) {
      if (/^(0|[1-9][0-9]*)$/.test(k)) idxCount++;
    }
    return idxCount === n ? n : null;
  } catch {
    return null;
  }
}

/** Every path an entry touches (rename = both endpoints). */
function entryPaths(entry: TaskDeltaEntry): readonly string[] {
  switch (entry.kind) {
    case "rename": return [entry.from, entry.to];
    case "ambiguous": return entry.paths;
    default: return [entry.path];
  }
}

/* ============================ the gate (GR-e) ============================ */

/**
 * Gate ONE task's base→tip delta against its governing
 * authorization. Fail-closed: base mismatch, unreadable delta
 * (adapter throw / malformed entries), any unauthorized path
 * (including either rename endpoint and any ambiguous entry) all
 * refuse. A pass carries the full tip identity for integration.
 */
export function gateTaskDelta(args: {
  readonly authorization: DispatchAuthorizationRecord;
  readonly taskId: string;
  readonly taskBase: string;
  readonly cycleBase: string;
  readonly taskTip: string;
  readonly taskTipTree: string;
  readonly taskTipParents: readonly string[];
  readonly delta: TaskDeltaIfc;
}): GateVerdict {
  const authorization = readField(args, "authorization", "gate args");
  const taskId = readField(args, "taskId", "gate args");
  const taskBase = readField(args, "taskBase", "gate args");
  const cycleBase = readField(args, "cycleBase", "gate args");
  const taskTip = readField(args, "taskTip", "gate args");
  const taskTipTree = readField(args, "taskTipTree", "gate args");
  const taskTipParents = readField(args, "taskTipParents", "gate args");

  if (typeof taskId !== "string" || taskId === "" || !isCanonicalString(taskId)) {
    throw new EscapeGateError("bad-args", "taskId must be a non-empty canonical string");
  }
  // CA-13: object ids pinned to {40,64} hex, normalized lowercase
  // at the gate edge (minted identities compare to presented forms).
  const taskBaseN = normalizeObjectId(taskBase);
  const cycleBaseN = normalizeObjectId(cycleBase);
  const taskTipN = normalizeObjectId(taskTip);
  const taskTipTreeN = normalizeObjectId(taskTipTree);
  if (taskBaseN === null || cycleBaseN === null) {
    throw new EscapeGateError("bad-args", "taskBase/cycleBase must be object ids");
  }
  if (taskTipN === null || taskTipTreeN === null) {
    throw new EscapeGateError("bad-args", "taskTip/taskTipTree must be object ids");
  }
  // SA-2: materialize parents ONCE under a guard — validated and
  // minted values are the same reads (no stateful-element fork).
  const parentsArr = tryArray(taskTipParents);
  if (parentsArr === null) {
    throw new EscapeGateError("bad-args", "taskTipParents must be an array of object ids (complete ordered list)");
  }
  const parentsSnap: string[] = [];
  const parentsLen = guardedLength(parentsArr);
  if (parentsLen === null) {
    throw new EscapeGateError("bad-args", "taskTipParents length is unreadable (throwing getter)");
  }
  for (let i = 0; i < parentsLen; i++) {
    let el: unknown;
    try { el = parentsArr[i]; } catch {
      throw new EscapeGateError("bad-args", "taskTipParents element is unreadable (throwing getter)");
    }
    if (!isObjectId(el)) {
      throw new EscapeGateError("bad-args", "taskTipParents must be an array of object ids (complete ordered list)");
    }
    parentsSnap.push(normalizeObjectId(el) as string);
  }

  // CA-1 (snapshot-first): materialize ONE plain snapshot of the
  // authorization FIRST (every field read once under guard), verify
  // THE SNAPSHOT, and consume only snapshot values thereafter. The
  // live carrier is never read again — a stateful getter answering
  // legitimately during verification and wildly at snapshot time
  // (the CA-1 fork) has no second read to fork with; the snapshot
  // IS the verified record because verify runs on the snapshot.
  let authIdSnap = ""; let authScopeDigest = ""; let authTaskId: unknown; let authScopeSnap: readonly string[] = [];
  try {
    if (authorization === null || typeof authorization !== "object") {
      return { verdict: "refuse", reason: "bad-authorization", paths: [], evidenceRef: "authorization carrier is required" };
    }
    authIdSnap = readField(authorization, "id", "authorization") as string;
    authScopeDigest = readField(authorization, "scopeDigest", "authorization") as string;
    authTaskId = readField(authorization, "taskId", "authorization");
    const scopeRaw = readField(authorization, "effectiveScope", "authorization");
    const scopeArr = tryArray(scopeRaw);
    if (scopeArr === null) {
      return { verdict: "refuse", reason: "bad-authorization", paths: [], evidenceRef: "authorization effectiveScope is not an array" };
    }
    const scopeLen = guardedLength(scopeArr);
    if (scopeLen === null) {
      return { verdict: "refuse", reason: "bad-authorization", paths: [], evidenceRef: "authorization effectiveScope length is unreadable" };
    }
    const scopeCopy: string[] = [];
    for (let i = 0; i < scopeLen; i++) {
      let el: unknown;
      try { el = scopeArr[i]; } catch {
        return { verdict: "refuse", reason: "bad-authorization", paths: [], evidenceRef: "authorization effectiveScope entry is unreadable (throwing getter)" };
      }
      if (typeof el !== "string") {
        return { verdict: "refuse", reason: "bad-authorization", paths: [], evidenceRef: "authorization effectiveScope has a non-string entry" };
      }
      scopeCopy.push(el);
    }
    authScopeSnap = scopeCopy;
  } catch {
    // IA-4: unconditional conversion — never examine the caught
    // value to decide its fate (provenance by construction; the
    // only thrower inside is readField's own typed refusal, whose
    // constant message is safe to surface via a fresh error).
    return { verdict: "refuse", reason: "bad-authorization", paths: [], evidenceRef: "authorization carrier is unreadable (throwing getter)" };
  }
  // GA-2 (audit-fa): the remaining core reads join the guarded
  // snapshot try — a throwing getter here refuses as a
  // bad-authorization VERDICT (like every sibling unreadable-carrier
  // cell), never as a thrown EscapeGateError escaping the door.
  let authSnapCore: DispatchAuthorizationRecord;
  try {
    authSnapCore = {
      kind: "dispatch-authorization" as const,
      schema: readField(authorization, "schema", "authorization") as string,
      id: authIdSnap,
      ts: readField(authorization, "ts", "authorization") as number,
      episodeId: readField(authorization, "episodeId", "authorization") as string,
      snapshotId: readField(authorization, "snapshotId", "authorization") as string,
      groupIndex: readField(authorization, "groupIndex", "authorization") as number,
      retainedFindings: readField(authorization, "retainedFindings", "authorization") as string[],
      effectiveScope: [...authScopeSnap],
      scopeDigest: authScopeDigest,
      // DA-5: taskId is part of the digested record when present —
      // omitting it made every legitimately taskId-bearing
      // authorization fail verification (fail-closed, but builder/
      // gate disagreement). Include the snapshot value verbatim.
      ...(authTaskId !== undefined ? { taskId: authTaskId } : {}),
    } as unknown as DispatchAuthorizationRecord;
  } catch {
    // IA-4: unconditional conversion — never examine the caught
    // value to decide its fate (provenance by construction; the
    // only thrower inside is readField's own typed refusal, whose
    // constant message is safe to surface via a fresh error).
    return { verdict: "refuse", reason: "bad-authorization", paths: [], evidenceRef: "authorization carrier is unreadable (throwing getter)" };
  }
  // IA-2/JA-1: kind read+compare INSIDE the guarded snapshot try
  // below (a throwing kind getter refuses as bad-authorization
  // verdict like every sibling cell — never a thrown door error).
  let liveKind: unknown;
  try {
    liveKind = readField(authorization, "kind", "authorization");
  } catch {
    // KA-1: unconditional conversion — never examine the caught
    // value (the IA-4 discipline; constant evidence, no e.message).
    return { verdict: "refuse", reason: "bad-authorization", paths: [], evidenceRef: "escape-gate: authorization.kind is unreadable (throwing getter)" };
  }
  if (liveKind !== "dispatch-authorization") {
    return { verdict: "refuse", reason: "bad-authorization", paths: [], evidenceRef: `authorization kind ${safeShow(liveKind)} is not "dispatch-authorization"` };
  }
  // LA-1 (audit-ka): ts must pass the SAME number screen the
  // validator applies — canonicalValue accepts in-domain bigint
  // (digest verifies) while canonicalNumberToken refuses it; the
  // gate previously passed records its own validator refuses.
  if (!isCanonicalNumber(authSnapCore.ts)) {
    return { verdict: "refuse", reason: "bad-authorization", paths: [], evidenceRef: "authorization ts is not a finite number in the canonical domain" };
  }
  if (!verifyScopeDigest(authSnapCore)) {
    return { verdict: "refuse", reason: "bad-authorization", paths: [], evidenceRef: "authorization scopeDigest does not verify" };
  }
  const authSnap: DispatchAuthorizationRecord = authSnapCore;
  // SA-7/CA-2: taskId binding on the SNAPSHOT value — a present
  // taskId must be exactly this task (non-string present taskId
  // is malformed, mirroring the validator, never silently skipped).
  if (authTaskId !== undefined && authTaskId !== null && authTaskId !== taskId) {
    return { verdict: "refuse", reason: "bad-authorization", paths: [], evidenceRef: `authorization taskId ${safeShow(authTaskId)} != gate taskId ${safeShow(taskId)}` };
  }
  void authSnap;

  // Base-equality: the gate's base MUST equal the cycle's declared
  // base — verified, not assumed (a wrong base hides escapes
  // exactly like the merge-result base does).
  if (taskBaseN !== cycleBaseN) {
    return { verdict: "refuse", reason: "base-mismatch", paths: [], evidenceRef: `taskBase ${taskBaseN} != cycleBase ${cycleBaseN}` };
  }

  const deltaIfc = readField(args, "delta", "gate args") as TaskDeltaIfc;
  let entriesRaw: unknown;
  try {
    entriesRaw = deltaIfc.classify(taskBaseN, taskTipN);
  } catch {
    // CA-10: constant evidence — never format a producer-thrown
    // value (its `name` getter may itself be hostile).
    return { verdict: "refuse", reason: "unreadable-delta", paths: [], evidenceRef: "delta classification failed — unreadable tree refuses fail-closed" };
  }
  const entriesArr = tryArray(entriesRaw);
  if (entriesArr === null) {
    return { verdict: "refuse", reason: "unreadable-delta", paths: [], evidenceRef: "delta classification did not return an entry array" };
  }
  // CA-5: materialize the entries container ONCE (captured length,
  // guarded indexed reads) — a truncation/throwing index getter
  // refuses unreadable-delta instead of hiding entries or raw-throwing.
  const entries: unknown[] = [];
  {
    // IA-1: captured via guardedLength — a lying length (Proxy
    // reporting shorter) must not hide entries from the scan.
    const len = guardedLength(entriesArr);
    if (len === null) {
      return { verdict: "refuse", reason: "unreadable-delta", paths: [], evidenceRef: "delta entry array length is unreadable" };
    }
    for (let i = 0; i < len; i++) {
      let el: unknown;
      try { el = entriesArr[i]; } catch {
        return { verdict: "refuse", reason: "unreadable-delta", paths: [], evidenceRef: "delta entry is unreadable (throwing index getter)" };
      }
      entries.push(el);
    }
  }

  const offending: string[] = [];
  for (const raw of entries) {
    const snap = snapshotEntry(raw);
    if (snap === null) {
      return { verdict: "refuse", reason: "unreadable-delta", paths: [], evidenceRef: "delta entry is malformed or outside the closed vocabulary (unreadable classification refuses fail-closed)" };
    }
    if (snap.kind === "ambiguous") {
      // Conservative by policy: ambiguous classification is
      // OUT-of-scope regardless of authorization coverage.
      // CA-9: an empty-paths ambiguous entry still refuses (marker).
      if (snap.paths.length === 0) offending.push("<ambiguous>");
      for (const p of snap.paths) offending.push(typeof p === "string" ? p : safeShow(p));
      continue;
    }
    for (const p of snap.paths) {
      if (!isLiteralDeltaPath(p) || !literalInScope(authScopeSnap, p)) {
        offending.push(typeof p === "string" ? p : safeShow(p));
      }
    }
  }
  if (offending.length > 0) {
    return {
      verdict: "refuse",
      reason: "scope-escape",
      paths: [...offending],
      evidenceRef: `delta paths outside the governing authorization (auth ${safeShow(authIdSnap)}): ${offending.join(", ")}`,
    };
  }
  return {
    verdict: "pass",
    identity: {
      taskId: taskId as string,
      taskTip: taskTipN,
      taskTipTree: taskTipTreeN,
      taskTipParents: parentsSnap,
      taskBase: taskBaseN,
      scopeDigest: authScopeDigest,
    },
  };
}

/* ==================== identity re-verification (GR-f) ==================== */

export type IdentityVerdict =
  | { readonly verdict: "match" }
  | { readonly verdict: "candidate-substitution"; readonly reason: string };

/**
 * Re-verify a presented commit against the gated identity at
 * integration time. Merge-tree consumes the gated tip T ITSELF —
 * a NEW commit whose parent is T is an unchecked object and is
 * refused (`candidate-substitution`), as is any object-id/tree/
 * parents mismatch (rebased/amended/re-created tip).
 */
export function verifyGatedCommitIdentity(
  gatedIn: GatedTipIdentity,
  presented: { readonly objectId: string; readonly tree: string; readonly parents: readonly string[] },
): IdentityVerdict {
  // SA-5: BOTH carriers fenced — gated fields read once via
  // readField; presented parents materialized once (element
  // getters read exactly once, snapshot compared).
  const gatedTip = readField(gatedIn, "taskTip", "gated identity");
  const gatedTree = readField(gatedIn, "taskTipTree", "gated identity");
  const gatedParentsRaw = readField(gatedIn, "taskTipParents", "gated identity");
  const gatedArr = tryArray(gatedParentsRaw);
  if (gatedArr === null) {
    throw new EscapeGateError("bad-args", "gated taskTipParents must be an array");
  }
  const gatedParents: unknown[] = [];
  const gatedLen = guardedLength(gatedArr);
  if (gatedLen === null) {
    throw new EscapeGateError("bad-args", "gated taskTipParents length is unreadable (throwing getter)");
  }
  for (let i = 0; i < gatedLen; i++) {
    try { gatedParents.push(gatedArr[i]); }
    catch { throw new EscapeGateError("bad-args", "gated taskTipParents element is unreadable (throwing getter)"); }
  }
  const objectId = readField(presented, "objectId", "presented commit");
  const tree = readField(presented, "tree", "presented commit");
  const parents = readField(presented, "parents", "presented commit");
  const parentsArrV = tryArray(parents);
  if (parentsArrV === null) {
    throw new EscapeGateError("bad-args", "presented parents must be an array");
  }
  const parentsSnap: unknown[] = [];
  const parentsLen = guardedLength(parentsArrV);
  if (parentsLen === null) {
    throw new EscapeGateError("bad-args", "presented parents length is unreadable (throwing getter)");
  }
  for (let i = 0; i < parentsLen; i++) {
    try { parentsSnap.push(parentsArrV[i]); }
    catch { throw new EscapeGateError("bad-args", "presented parents element is unreadable (throwing getter)"); }
  }
  // CA-7: compared values must be object ids in their own right —
  // equality of garbage (42===42, undefined===undefined) is not
  // identity. Non-conforming carriers refuse as substitution.
  const oidN = normalizeObjectId(objectId);
  const tipN = normalizeObjectId(gatedTip);
  const treeN = normalizeObjectId(tree);
  const gatedTreeN = normalizeObjectId(gatedTree);
  if (oidN === null || tipN === null || treeN === null || gatedTreeN === null) {
    return { verdict: "candidate-substitution", reason: "presented or gated commit fields are not object ids" };
  }
  if (oidN !== tipN) {
    return { verdict: "candidate-substitution", reason: `presented object ${safeShow(oidN)} != gated tip ${safeShow(tipN)} (a new commit on top of T is not the gated commit)` };
  }
  if (treeN !== gatedTreeN) {
    return { verdict: "candidate-substitution", reason: `presented tree ${safeShow(treeN)} != gated tree ${safeShow(gatedTreeN)}` };
  }
  const normList = (xs: readonly unknown[]): string[] | null => {
    const out: string[] = [];
    for (const x of xs) { const n = normalizeObjectId(x); if (n === null) return null; out.push(n); }
    return out;
  };
  const presN = normList(parentsSnap);
  const gatedN = normList(gatedParents);
  if (presN === null || gatedN === null) {
    return { verdict: "candidate-substitution", reason: "presented or gated parents are not object ids" };
  }
  if (presN.length !== gatedN.length || presN.some((p, i) => p !== gatedN[i])) {
    return { verdict: "candidate-substitution", reason: "presented parents differ from the gated parents (recorded parents unchanged is the contract)" };
  }
  return { verdict: "match" };
}

/* ==================== post-merge union predicate (GR-e) ==================== */

/**
 * Post-merge scope predicate (the SEPARATE §14.14.4 check): the
 * merge-result changes vs current head must be confined to the
 * UNION of the integrated tasks' authorized scopes. An
 * integration writing outside every participant's scope is its
 * own `scope-escape`. Pure predicate over an adapter-classified
 * merge-result delta; the P12 caller invokes it (G5 performs no
 * merge). Returns the offending paths (empty = confined).
 */
export function checkMergeResultScope(
  mergeDelta: readonly TaskDeltaEntry[],
  integratedAuthorizations: readonly DispatchAuthorizationRecord[],
): { readonly confined: boolean; readonly offendingPaths: readonly string[] } {
  if (tryArray(mergeDelta) === null) {
    throw new EscapeGateError("bad-args", "mergeDelta must be an entry array");
  }
  if (tryArray(integratedAuthorizations) === null) {
    throw new EscapeGateError("bad-args", "integratedAuthorizations must be an array");
  }
  // Every participant authorization must verify AND be snapshot
  // (SA-6 TOCTOU mirror): materialize each verified scope once so
  // a path-getter mid-scan cannot widen a participant's scope.
  const verifiedScopes: (readonly string[])[] = [];
  // DA-6: materialize the participants container once (captured
  // length, guarded reads) — iterator/length traps refuse typed.
  const partsArr = tryArray(integratedAuthorizations);
  if (partsArr === null) {
    throw new EscapeGateError("bad-args", "integratedAuthorizations is not an array");
  }
  const partsLen = guardedLength(partsArr);
  if (partsLen === null) {
    throw new EscapeGateError("bad-args", "integratedAuthorizations length is unreadable (throwing getter)");
  }
  for (let pi = 0; pi < partsLen; pi++) {
    let a: unknown;
    try { a = partsArr[pi]; } catch { continue; }
    if (a === null || typeof a !== "object") continue;
    // DA-1: snapshot FIRST (every digest-relevant field read once),
    // verify THE SNAPSHOT, consume only snapshot scope values.
    try {
      const scopeRaw = readField(a, "effectiveScope", "authorization");
      const scopeArr = tryArray(scopeRaw);
      if (scopeArr === null) continue;
      const copy: string[] = [];
      const scopeLen = guardedLength(scopeArr);
      if (scopeLen === null) continue; // unreadable length grants nothing
      let bad = false;
      for (let i = 0; i < scopeLen; i++) {
        let el: unknown;
        try { el = scopeArr[i]; } catch { bad = true; break; }
        if (typeof el !== "string") { bad = true; break; }
        copy.push(el);
      }
      if (bad) continue;
      const taskIdLocal = (a as { taskId?: unknown }).taskId;
      const snapCore = {
        kind: "dispatch-authorization" as const,
        schema: readField(a, "schema", "authorization") as string,
        id: readField(a, "id", "authorization") as string,
        ts: readField(a, "ts", "authorization") as number,
        episodeId: readField(a, "episodeId", "authorization") as string,
        snapshotId: readField(a, "snapshotId", "authorization") as string,
        groupIndex: readField(a, "groupIndex", "authorization") as number,
        retainedFindings: readField(a, "retainedFindings", "authorization") as string[],
        effectiveScope: copy,
        scopeDigest: readField(a, "scopeDigest", "authorization") as string,
        ...(taskIdLocal !== undefined ? { taskId: taskIdLocal } : {}),
      } as unknown as DispatchAuthorizationRecord;
      if (readField(a, "kind", "authorization") !== "dispatch-authorization") continue;
      if (!verifyScopeDigest(snapCore)) continue;
      verifiedScopes.push(copy);
    } catch {
      continue; // unreadable carrier grants nothing
    }
  }
  const inUnion = (p: string): boolean => verifiedScopes.some((scope) => {
    for (const entryPath of scope) {
      if (entryPath === "*") return true;
      if (p === entryPath || p.startsWith(entryPath + "/")) return true;
    }
    return false;
  });
  const offending: string[] = [];
  // CA-5/CA-6: materialize the merge-delta container once (captured
  // length, guarded indexed reads) — truncation cannot hide entries.
  const mergeArr = tryArray(mergeDelta) as unknown[];
  const mergeLen = guardedLength(mergeArr);
  if (mergeLen === null) {
    throw new EscapeGateError("bad-args", "mergeDelta length is unreadable (throwing getter)");
  }
  const mergeEntries: unknown[] = [];
  for (let i = 0; i < mergeLen; i++) {
    try { mergeEntries.push(mergeArr[i]); }
    catch { throw new EscapeGateError("bad-args", "merge delta entry is unreadable (throwing index getter)"); }
  }
  for (const raw of mergeEntries) {
    const snap = snapshotEntry(raw);
    if (snap === null) {
      throw new EscapeGateError("bad-args", "merge delta entry is malformed or outside the closed vocabulary");
    }
    if (snap.kind === "ambiguous") {
      if (snap.paths.length === 0) offending.push("<ambiguous>");
      for (const p of snap.paths) offending.push(typeof p === "string" ? p : safeShow(p));
      continue;
    }
    for (const p of snap.paths) {
      const ok = isLiteralDeltaPath(p) && inUnion(p);
      if (!ok) offending.push(typeof p === "string" ? p : safeShow(p));
    }
  }
  return { confined: offending.length === 0, offendingPaths: [...offending] };
}
