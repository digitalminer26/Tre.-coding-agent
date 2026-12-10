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
import { isCanonicalString } from "./screen.js";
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

const OBJECT_ID_RE = /^[0-9a-f]{40,64}$/i;

function isObjectId(v: unknown): v is string {
  return typeof v === "string" && OBJECT_ID_RE.test(v);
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
  const authorization = args?.authorization;
  const taskId = readField(args, "taskId", "gate args");
  const taskBase = readField(args, "taskBase", "gate args");
  const cycleBase = readField(args, "cycleBase", "gate args");
  const taskTip = readField(args, "taskTip", "gate args");
  const taskTipTree = readField(args, "taskTipTree", "gate args");
  const taskTipParents = readField(args, "taskTipParents", "gate args");

  if (typeof taskId !== "string" || taskId === "" || !isCanonicalString(taskId)) {
    throw new EscapeGateError("bad-args", "taskId must be a non-empty canonical string");
  }
  if (!isObjectId(taskBase) || !isObjectId(cycleBase)) {
    throw new EscapeGateError("bad-args", "taskBase/cycleBase must be object ids");
  }
  if (!isObjectId(taskTip) || !isObjectId(taskTipTree)) {
    throw new EscapeGateError("bad-args", "taskTip/taskTipTree must be object ids");
  }
  if (!Array.isArray(taskTipParents) || !taskTipParents.every((p) => isObjectId(p))) {
    throw new EscapeGateError("bad-args", "taskTipParents must be an array of object ids (complete ordered list)");
  }
  const parentsSnap = [...taskTipParents];

  // The authorization must itself be internally consistent —
  // a digest-forged authorization grants nothing.
  if (authorization === null || typeof authorization !== "object" || !verifyScopeDigest(authorization)) {
    return { verdict: "refuse", reason: "bad-authorization", paths: [], evidenceRef: "authorization scopeDigest does not verify" };
  }

  // Base-equality: the gate's base MUST equal the cycle's declared
  // base — verified, not assumed (a wrong base hides escapes
  // exactly like the merge-result base does).
  if (taskBase !== cycleBase) {
    return { verdict: "refuse", reason: "base-mismatch", paths: [], evidenceRef: `taskBase ${taskBase} != cycleBase ${cycleBase}` };
  }

  let entries: readonly TaskDeltaEntry[];
  try {
    entries = args.delta.classify(taskBase, taskTip);
  } catch (e) {
    return { verdict: "refuse", reason: "unreadable-delta", paths: [], evidenceRef: `delta classification failed (${e instanceof Error ? e.name : "unknown"}) — unreadable tree refuses fail-closed` };
  }
  if (!Array.isArray(entries)) {
    return { verdict: "refuse", reason: "unreadable-delta", paths: [], evidenceRef: "delta classification did not return an entry array" };
  }

  const offending: string[] = [];
  for (const raw of entries) {
    const entry = raw as TaskDeltaEntry;
    if (entry === null || typeof entry !== "object" || typeof entry.kind !== "string") {
      return { verdict: "refuse", reason: "unreadable-delta", paths: [], evidenceRef: "delta entry is malformed (not a classified entry)" };
    }
    if (entry.kind === "ambiguous") {
      // Conservative by policy: ambiguous classification is
      // OUT-of-scope regardless of authorization coverage.
      for (const p of entryPaths(entry)) offending.push(typeof p === "string" ? p : String(p));
      continue;
    }
    for (const p of entryPaths(entry)) {
      if (typeof p !== "string" || p === "" || !isCanonicalString(p) || !pathAuthorized(authorization, p)) {
        offending.push(typeof p === "string" ? p : String(p));
      }
    }
  }
  if (offending.length > 0) {
    return {
      verdict: "refuse",
      reason: "scope-escape",
      paths: [...offending],
      evidenceRef: `delta paths outside the governing authorization (auth ${authorization.id}): ${offending.join(", ")}`,
    };
  }
  return {
    verdict: "pass",
    identity: {
      taskId: taskId as string,
      taskTip: taskTip as string,
      taskTipTree: taskTipTree as string,
      taskTipParents: parentsSnap,
      taskBase: taskBase as string,
      scopeDigest: authorization.scopeDigest,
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
  gated: GatedTipIdentity,
  presented: { readonly objectId: string; readonly tree: string; readonly parents: readonly string[] },
): IdentityVerdict {
  const objectId = readField(presented, "objectId", "presented commit");
  const tree = readField(presented, "tree", "presented commit");
  const parents = readField(presented, "parents", "presented commit");
  if (!Array.isArray(parents)) {
    throw new EscapeGateError("bad-args", "presented parents must be an array");
  }
  if (objectId !== gated.taskTip) {
    return { verdict: "candidate-substitution", reason: `presented object ${String(objectId)} != gated tip ${gated.taskTip} (a new commit on top of T is not the gated commit)` };
  }
  if (tree !== gated.taskTipTree) {
    return { verdict: "candidate-substitution", reason: `presented tree ${String(tree)} != gated tree ${gated.taskTipTree}` };
  }
  if (parents.length !== gated.taskTipParents.length || parents.some((p, i) => p !== gated.taskTipParents[i])) {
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
  if (!Array.isArray(mergeDelta)) {
    throw new EscapeGateError("bad-args", "mergeDelta must be an entry array");
  }
  if (!Array.isArray(integratedAuthorizations)) {
    throw new EscapeGateError("bad-args", "integratedAuthorizations must be an array");
  }
  // Every participant authorization must verify — a forged one
  // grants nothing (fail-closed: its scope contributes empty).
  const verified = integratedAuthorizations.filter((a) => a !== null && typeof a === "object" && verifyScopeDigest(a));
  const offending: string[] = [];
  for (const raw of mergeDelta) {
    const entry = raw as TaskDeltaEntry;
    if (entry === null || typeof entry !== "object" || typeof entry.kind !== "string") {
      throw new EscapeGateError("bad-args", "merge delta entry is malformed");
    }
    if (entry.kind === "ambiguous") {
      for (const p of entryPaths(entry)) offending.push(typeof p === "string" ? p : String(p));
      continue;
    }
    for (const p of entryPaths(entry)) {
      const ok = typeof p === "string" && p !== "" && isCanonicalString(p)
        && verified.some((a) => pathAuthorized(a, p));
      if (!ok) offending.push(typeof p === "string" ? p : String(p));
    }
  }
  return { confined: offending.length === 0, offendingPaths: [...offending] };
}
