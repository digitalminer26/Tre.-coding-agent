/**
 * G3-2 — round cleanliness evaluator + needs-owner projection
 * (§14.12.2 rules 1–5, determination table, §14.12.3; plan
 * .tre/delegation/g3/plan.md G3-2). PURE over a frozen prefix:
 * no fs, no clock, no I/O. Every input is snapshotted own-data
 * (hostile carriers refuse fail-closed — the G3-1 discipline:
 * snapshot-once, validation == use).
 *
 * Inputs (frozen-prefix adapter outputs are CALLER-supplied facts
 * over the same prefix — this module re-derives the verdict from
 * them and never trusts a boolean it cannot re-derive from records):
 * - manifest (AuditorManifestRecord-shaped) + completions/retries
 *   in append order; late events (at/after boundaryPosition) are
 *   malformed.
 * - findings + updates (the episode fold) + repro-runs + owner acts
 *   for the four opinion channels (via disposition predicates).
 * - holds/lifts, settlements + cure acts (residual re-resolution).
 * - receipt ledger (from receipts.ts buildReceiptLedger).
 * - policy (resolved ConvergencePolicy) + implementer family.
 * - prefix-boundary facts: escapesPending (from partition
 *   escapes.ts fold — boolean + ids), faultsOpen (history faults
 *   undispositioned), seam facts for spend/elapsed/quarantine/
 *   remote-terminal/queue/refusal-filing (G4 seam — typed here,
 *   produced by G3-3/G4; absent seam object = unresolved, never
 *   silently absent).
 *
 * Output: { clean, reasons[] (typed, stable order), needsOwnerReasons[],
 *   nextCycleRequired inputs (streakSatisfied NOT decided here —
 *   recurrence is G3-3), openBlockers, residualInherited, discharged,
 *   malformedChains, diversity {...} }.
 * The verdict precedence matrix itself is G3-3; this module emits
 * conditions + reasons only.
 */
import type {
  AuditFinding,
  AuditFindingUpdate,
  AuditorManifestRecord,
  AuditorRoundCompletionRecord,
  AuditorRoundRetryRecord,
  FindingHoldLiftRecord,
  FindingHoldRecord,
  OwnerAct,
  ReproRun,
  ResidualCureSettlement,
  Severity,
} from "./records.js";
import { isUpdateShapeValid, isMinorOwnerExceptionAccept } from "./records.js";
import { ownEffectiveSurvivor, acceptedFixOk, refutationOk, type PrefixView } from "./disposition.js";
import { reproDigestOf, chainMemberDischarge } from "./fold.js";
import type { ConvergencePolicy } from "./policy.js";
import type { ReceiptLedger } from "./receipts.js";

/* ============================ snapshot discipline ============================ */

function snapObj(v: unknown): Record<string, unknown> | null {
  if (v === null || v === undefined || typeof v !== "object") return null;
  try {
    const out: Record<string, unknown> = {};
    for (const k of Reflect.ownKeys(v as object)) {
      if (typeof k !== "string") return null;
      const d = Object.getOwnPropertyDescriptor(v as object, k);
      if (d === undefined || !d.enumerable || !("value" in d)) return null;
      out[k] = d.value;
    }
    return out;
  } catch { return null; }
}
function snapArr(v: unknown): unknown[] | null {
  try {
    if (!Array.isArray(v)) return null;
    const out: unknown[] = [];
    for (let i = 0; i < v.length; i++) {
      const d = Object.getOwnPropertyDescriptor(v, String(i));
      if (d === undefined || !d.enumerable || !("value" in d)) return null;
      out.push(d.value);
    }
    return out;
  } catch { return null; }
}
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const SEV_RANK: Record<string, number> = { minor: 0, major: 1, blocker: 2 };
const sevRank = (v: unknown): number => (typeof v === "string" && v in SEV_RANK ? SEV_RANK[v]! : -1);

/* ============================ input shape ============================ */

export interface CleanlinessInputs {
  /** the cycle manifest (may be null — absent manifest is unclean) */
  readonly manifest: AuditorManifestRecord | null;
  /** completions + retries in APPEND ORDER (position = index) */
  readonly completions: readonly AuditorRoundCompletionRecord[];
  readonly retries: readonly AuditorRoundRetryRecord[];
  /** episode findings (all cycles) in append order */
  readonly findings: readonly AuditFinding[];
  readonly updates: readonly AuditFindingUpdate[];
  readonly reproRuns: readonly ReproRun[];
  readonly ownerActs: readonly OwnerAct[];
  readonly holds: readonly FindingHoldRecord[];
  readonly lifts: readonly FindingHoldLiftRecord[];
  readonly settlements: readonly ResidualCureSettlement[];
  /** receipt ledger projection (receipts.ts) */
  readonly ledger: ReceiptLedger;
  /** resolved convergence policy (durable revision — G3-1 store) */
  readonly policy: ConvergencePolicy;
  /** implementer model string + its policy family (null = unknown) */
  readonly implementerModel: string;
  readonly implementerFamily: string | null;
  /** index of the cycle-boundary line in the frozen prefix stream:
   *  completions/retries with position >= boundaryPosition are LATE.
   *  Pass Number.MAX_SAFE_INTEGER when no boundary exists yet. */
  readonly boundaryPosition: number;
  /** restart-reconciled incompletes: assignmentIds the supervisor
   *  reconciled assigned->incomplete at restart (S3). */
  readonly restartReconciled: readonly string[];
  /** scope-escape obligation (partition fold): open escape ids. */
  readonly escapesOpen: readonly string[];
  /** history-integrity faults still undispositioned (record ids). */
  readonly faultsOpen: readonly string[];
  /** opinion-channel candidate-artifact tie resolver (trusted,
   *  prefix-derived; disposition.ts PrefixView fact). FAIL-CLOSED:
   *  throwing/false = unbound. */
  readonly artifactTie?: (finding: AuditFinding, run: ReproRun) => boolean;
  /** G4 seam evidence (typed; absent object = every seam condition
   *  unresolved — never silently absent). Produced/verified by the
   *  boundary builder (G3-3); here consumed as evidenceRefs only. */
  readonly seam?: SeamEvidence;
}

export interface SeamEvidence {
  readonly unknownSpend: boolean;
  readonly unknownElapsed: boolean;
  readonly quarantineStanding: boolean;
  readonly remoteTerminalUnproven: boolean;
  readonly pendingQueueNonempty: boolean;
  readonly refusalFilingMissing: boolean;
  readonly normRatificationOpen: boolean;
}

/* ============================ output ============================ */

export type UncleanReason =
  | "manifest-missing"
  | "manifest-not-closed"
  | "assignment-incomplete"
  | "completion-duplicate"
  | "completion-target-mismatch"
  | "retry-invalid"
  | "late-event"
  | "restart-reconciled"
  | "receipts-unaccounted"
  | "diversity-insufficient"
  | "diversity-undecidable"
  | "open-blocker-major"
  | "opinion-open"
  | "residual-inherited"
  | "held-minor"
  | "human-review-awaiting"
  | "malformed-chain"
  | "needs-owner-condition";

export type NeedsOwnerCondition =
  | "norm-ratification-open"
  | "human-review-awaiting"
  | "opinion-blocker-major-awaiting"
  | "active-finding-hold"
  | "intake-refusal-filing-missing"
  | "unknown-spend-current-cycle"
  | "unknown-elapsed-current-cycle"
  | "spend-quarantine-current-cycle"
  | "scope-escape-unresolved"
  | "remote-terminal-without-disposition"
  | "pending-act-queue-nonempty"
  | "history-integrity-fault-open"
  | "undecidable-diversity"
  | "residual-inherited-open";

export interface CleanlinessResult {
  readonly clean: boolean;
  readonly reasons: readonly UncleanReason[];
  readonly detail: Readonly<Record<string, string>>;
  readonly needsOwnerReasons: readonly NeedsOwnerCondition[];
  /** open blocker/major finding ids at effective severity (rule 3) */
  readonly openBlockers: readonly string[];
  /** residual-inherited member ids (ANY severity — rule: independently unclean) */
  readonly residualInherited: readonly string[];
  /** discharged chain member ids */
  readonly discharged: readonly string[];
  /** malformed chain ids (cycles / dangling / severity-route violations) */
  readonly malformedChains: readonly string[];
  readonly diversity: { readonly distinctFamilies: readonly string[]; readonly required: number; readonly undecidable: boolean; readonly satisfied: boolean };
  /** per-assignment effective outcome (highest valid attempt) */
  readonly assignmentOutcomes: Readonly<Record<string, "completed" | "incomplete" | "missing">>;
}

/* ============================ internal snapshots ============================ */

interface FRec { id: string; cycle: number | null; severity: string; verdictBasis: string; route: string; reproKind: string; correctionOf: string | null; origin: string }
interface URec { id: string; findingId: string; to: string; dispositionBy: string; authority: string | null; reproRunRef: string | null; supersedes: string | null; reason: string | null }

function snapshotFindings(v: unknown): FRec[] | null {
  const arr = snapArr(v); if (arr === null) return null;
  const out: FRec[] = [];
  for (const e of arr) {
    const o = snapObj(e); if (o === null) return null;
    const id = str(o.id); if (id === null) return null;
    const repro = snapObj(o.repro);
    out.push({
      id,
      cycle: typeof o.cycle === "number" && Number.isSafeInteger(o.cycle) ? o.cycle : null,
      severity: typeof o.severity === "string" ? o.severity : "",
      verdictBasis: typeof o.verdictBasis === "string" ? o.verdictBasis : "",
      route: typeof o.route === "string" ? o.route : "",
      reproKind: repro !== null && typeof repro.kind === "string" ? repro.kind : "",
      correctionOf: typeof o.correctionOf === "string" ? o.correctionOf : null,
      origin: typeof o.origin === "string" ? o.origin : "",
    });
  }
  return out;
}
function snapshotUpdates(v: unknown): URec[] | null {
  const arr = snapArr(v); if (arr === null) return null;
  const out: URec[] = [];
  for (const e of arr) {
    const o = snapObj(e); if (o === null) return null;
    const id = str(o.id); const fid = str(o.findingId);
    if (id === null || fid === null) return null;
    out.push({
      id, findingId: fid,
      to: typeof o.to === "string" ? o.to : "",
      dispositionBy: typeof o.dispositionBy === "string" ? o.dispositionBy : "",
      authority: typeof o.authority === "string" ? o.authority : null,
      reproRunRef: typeof o.reproRunRef === "string" ? o.reproRunRef : null,
      supersedes: typeof o.supersedes === "string" ? o.supersedes : null,
      reason: typeof o.reason === "string" ? o.reason : null,
    });
  }
  return out;
}

/** Build a disposition.ts PrefixView over the snapshotted findings/
 *  updates/runs/acts — the ONLY view the channel predicates consume.
 *  Records handed to disposition predicates are the CALLER's typed
 *  records re-shaped through snapshots: findFinding returns a fresh
 *  AuditFinding-shaped object built from snapshot fields + the
 *  caller's original repro object digest-checked by reproDigestOf
 *  at the predicate site (the predicate re-digests `finding.repro`
 *  itself — we supply the original record's repro via lookup map
 *  keyed by id, snapshot-validated for kind). */
function buildView(
  findingsSnap: FRec[],
  updatesSnap: URec[],
  runsById: ReadonlyMap<string, ReproRun>,
  actsById: ReadonlyMap<string, OwnerAct>,
  findingsById: ReadonlyMap<string, AuditFinding>,
  manifestTargetDigest: string | null,
  artifactTie: ((f: AuditFinding, r: ReproRun) => boolean) | undefined,
): PrefixView {
  const closures = new Map<string, URec | null>();
  for (const f of findingsSnap) closures.set(f.id, null);
  for (const u of updatesSnap) {
    if (closures.has(u.findingId)) closures.set(u.findingId, u);
  }
  return {
    findFinding: (id) => findingsById.get(id) ?? null,
    closureOf: (id) => {
      const u = closures.get(id);
      return u ? (u.to as AuditFindingUpdate["to"]) : null;
    },
    findRun: (id) => runsById.get(id) ?? null,
    findOwnerAct: (id) => actsById.get(id) ?? null,
    findIntegrityDisposition: () => null,
    findIntegrityFault: () => null,
    filingActIdOf: () => null,
    closureUpdateOf: (id) => {
      const u = closures.get(id);
      if (!u) return null;
      return {
        kind: "audit-finding-update", schema: "tre-supervisor/1", id: u.id, ts: 0, episodeId: "",
        findingId: u.findingId, to: u.to as AuditFindingUpdate["to"], dispositionBy: u.dispositionBy as AuditFindingUpdate["dispositionBy"],
        authority: u.authority, reproRunRef: u.reproRunRef, supersedes: u.supersedes, reason: u.reason,
      } as AuditFindingUpdate;
    },
    correctorsOf: (targetId) =>
      findingsSnap.filter((f) => f.correctionOf === targetId).map((f) => findingsById.get(f.id)!).filter((f): f is AuditFinding => f !== undefined),
    isCorrectionEdgeRetired: () => false,
    findOwnerDispositionAct: (update) => {
      if (update.authority === null) return undefined;
      const act = actsById.get(update.authority);
      return act !== undefined && act.op === "finding-disposition" ? (act as OwnerAct<"finding-disposition">) : undefined;
    },
    // NDR-s baseline = the manifest targetDigest RAW hex (runs carry
    // the bare executedArtifactDigest sha; manifest records prefix
    // "sha256:") — strip the prefix, null when unresolvable.
    baselineOf: () => {
      if (manifestTargetDigest === null) return null;
      const hex = manifestTargetDigest.startsWith("sha256:") ? manifestTargetDigest.slice(7) : manifestTargetDigest;
      return /^[0-9a-f]{64}$/.test(hex) ? hex : manifestTargetDigest;
    },
    precedesStrict: (beforeId, afterId) => {
      const bi = findingsSnap.findIndex((f) => f.id === beforeId);
      const ai = findingsSnap.findIndex((f) => f.id === afterId);
      return bi >= 0 && ai >= 0 && bi < ai;
    },
    r4ChainUncleanNeedsOwner: () => false,
    acceptedCandidateArtifactBound: (f, r) => {
      if (artifactTie === undefined) return false;
      try { return artifactTie(f, r) === true; } catch { return false; }
    },
    strandProofOf: () => null,
    strandProofPlacementOk: () => false,
  };
}

/* ============================ evaluator ============================ */

export function evaluateRoundCleanliness(inp: CleanlinessInputs): CleanlinessResult {
  const reasons = new Set<UncleanReason>();
  const detail: Record<string, string> = {};
  const addReason = (r: UncleanReason, d?: string) => { reasons.add(r); if (d !== undefined && detail[r] === undefined) detail[r] = d; };

  // ---- snapshot every carrier ONCE (hostile => fail closed unclean) ----
  const inSnap = snapObj(inp);
  if (inSnap === null) {
    return failClosed("hostile-inputs");
  }
  const updatesSnapRaw: unknown[] = (() => { try { return Array.isArray(inp.updates) ? [...inp.updates] : []; } catch { return []; } })();
  const findingsArrSnap = (() => { try { return Array.isArray(inp.findings) ? [...inp.findings] : []; } catch { return []; } })();
  const findingsSnap = snapshotFindings(inp.findings);
  const updatesSnap = snapshotUpdates(inp.updates);
  const completionsSnap = snapArr(inp.completions);
  const retriesSnap = snapArr(inp.retries);
  const runsSnap = snapArr(inp.reproRuns);
  const actsSnap = snapArr(inp.ownerActs);
  const holdsSnap = snapArr(inp.holds);
  const liftsSnap = snapArr(inp.lifts);
  const settlementsSnap = snapArr(inp.settlements);
  if (findingsSnap === null || updatesSnap === null || completionsSnap === null || retriesSnap === null ||
      runsSnap === null || actsSnap === null || holdsSnap === null || liftsSnap === null || settlementsSnap === null) {
    return failClosed("hostile-collections");
  }
  const policySnap = snapObj(inp.policy);
  const manifestSnap = inp.manifest === null ? null : snapObj(inp.manifest);
  if (policySnap === null) return failClosed("hostile-policy");
  const familiesRaw = snapObj(policySnap.families);
  const families = new Map<string, string>();
  if (familiesRaw !== null) for (const [k, v] of Object.entries(familiesRaw)) if (typeof v === "string" && v !== "") families.set(k, v);
  const minFam = typeof policySnap.minDistinctAuditorFamilies === "number" && Number.isSafeInteger(policySnap.minDistinctAuditorFamilies) && policySnap.minDistinctAuditorFamilies >= 1
    ? policySnap.minDistinctAuditorFamilies : -1;
  // V6: an invalid boundaryPosition is a caller bug — fail CLOSED
  // (every completion/retry counts late) rather than silently
  // disabling the late-event check with MAX_SAFE_INTEGER. Callers
  // with no boundary yet pass Number.MAX_SAFE_INTEGER explicitly.
  const boundaryPosValid = typeof inp.boundaryPosition === "number" && Number.isSafeInteger(inp.boundaryPosition) && inp.boundaryPosition >= 0;
  const boundaryPos = boundaryPosValid ? (inp.boundaryPosition as number) : -1;
  if (!boundaryPosValid) addReason("late-event", `boundaryPosition invalid (${String(inp.boundaryPosition)}) — treated as at-boundary (fail closed)`);
  const implementerFamily = typeof inp.implementerFamily === "string" && inp.implementerFamily !== "" ? inp.implementerFamily : null;
  void inSnap;

  // ---- typed-record lookups for disposition predicates ----
  // V4: typed lookups built from the SAME snapshot pass (snapArr
  // results + snapObj validation) — inp.* collections are never
  // iterated a second time live.
  const findingsById = new Map<string, AuditFinding>();
  for (const f0 of findingsArrSnap) { const o = snapObj(f0); if (o !== null && typeof o.id === "string") findingsById.set(o.id, f0 as unknown as AuditFinding); }
  const runsById = new Map<string, ReproRun>();
  for (const r0 of runsSnap) { const o = snapObj(r0); if (o !== null && typeof o.id === "string") runsById.set(o.id, r0 as unknown as ReproRun); }
  const actsById = new Map<string, OwnerAct>();
  for (const a0 of actsSnap) { const o = snapObj(a0); if (o !== null && typeof o.id === "string") actsById.set(o.id, a0 as unknown as OwnerAct); }
  // Updates must be shape-valid to count as closures (isUpdateShapeValid);
  // a shape-invalid update is a malformed-chain fact, never a closure.
  const findingSev = new Map(findingsSnap.map((f) => [f.id, f.severity]));
  const validUpdates: URec[] = [];
  for (const u of updatesSnap) {
    const sev = findingSev.get(u.findingId);
    // severity for shape check: unknown finding => treat as non-minor (stricter)
    const shapeOk = (() => {
      try {
        return isUpdateShapeValid(
          { to: u.to, reproRunRef: u.reproRunRef, authority: u.authority, supersedes: u.supersedes } as AuditFindingUpdate,
          (sev === "minor" ? "minor" : sev === "blocker" || sev === "major" ? sev : "major") as Severity,
        );
      } catch { return false; }
    })();
    if (shapeOk) validUpdates.push(u);
    else addReason("malformed-chain", `update ${u.id} shape-invalid`);
  }
  // V4: ONE typed update lookup built from the snapshot-validated
  // originals — chain resolution never re-reads inp.updates live
  // (mutation mid-evaluation / O(n^2) find-per-hop).
  const updatesById = new Map<string, AuditFindingUpdate>();
  for (const u0 of updatesSnapRaw) {
    const o = snapObj(u0);
    if (o !== null && typeof o.id === "string") updatesById.set(o.id, u0 as unknown as AuditFindingUpdate);
  }
  const updFullOf = (id: string): AuditFindingUpdate | undefined => updatesById.get(id);
  const view = buildView(findingsSnap, validUpdates, runsById, actsById, findingsById, manifestSnap !== null && typeof manifestSnap.targetDigest === "string" ? manifestSnap.targetDigest : null, inp.artifactTie);

  // ---- Rule 1: completeness ----
  const assignmentOutcomes: Record<string, "completed" | "incomplete" | "missing"> = {};
  let manifestAssignments: { assignmentId: string; model: string }[] = [];
  let manifestTargetDigest: string | null = null;
  if (inp.manifest === null || manifestSnap === null) {
    addReason("manifest-missing");
  } else {
    manifestTargetDigest = typeof manifestSnap.targetDigest === "string" ? manifestSnap.targetDigest : null;
    if (manifestSnap.closed !== true) addReason("manifest-not-closed");
    const asg = snapArr(manifestSnap.assignments);
    if (asg === null) { addReason("manifest-missing", "assignments unreadable"); }
    else {
      for (const a of asg) {
        const o = snapObj(a);
        if (o !== null && typeof o.assignmentId === "string" && typeof o.model === "string") {
          manifestAssignments.push({ assignmentId: o.assignmentId, model: o.model });
        } else { addReason("manifest-missing", "assignment entry malformed"); }
      }
    }
  }
  // Per-assignment state machine. Completions and retries arrive as
  // separate append-ordered streams; cross-stream interleaving is
  // NOT observable from the two arrays alone, so validity is the
  // checkable count chain (contract §14.12.2 rule 1): one completion
  // per (assignment, attempt); attempt N>1 requires attempt N-1
  // terminal-incomplete (recorded or restart-reconciled) and exactly
  // N-1 retries; at most one retry ever (attempts <= 2 in practice —
  // a second retry is retry-invalid even though the count chain
  // would otherwise admit attempt 3); late events (position at/after
  // the boundary, counted within each stream) are malformed.
  interface AsgState { attempts: Map<number, { state: string; targetDigest: string | null }>; retryCount: number }
  const asgState = new Map<string, AsgState>();
  const stateOf = (aid: string): AsgState => {
    let st = asgState.get(aid);
    if (!st) { st = { attempts: new Map(), retryCount: 0 }; asgState.set(aid, st); }
    return st;
  };
  const restartSet = new Set<string>(inp.restartReconciled ?? []);
  // retries first (count chain input): valid iff attempt-1 terminal
  // incomplete is recorded among completions OR restart-reconciled,
  // and this is the FIRST retry for the assignment.
  const attempt1Incomplete = new Set<string>();
  for (const c0 of completionsSnap) {
    const o = snapObj(c0);
    if (o !== null && o.attempt === 1 && o.state === "incomplete" && typeof o.assignmentId === "string") attempt1Incomplete.add(o.assignmentId);
  }
  retriesSnap.forEach((r0, pos) => {
    const o = snapObj(r0); if (o === null) { addReason("retry-invalid", "retry unreadable"); return; }
    const aid = typeof o.assignmentId === "string" ? o.assignmentId : null;
    if (aid === null) { addReason("retry-invalid", "retry malformed"); return; }
    if (pos >= boundaryPos) { addReason("late-event", `retry for ${aid} at/after boundary`); return; }
    const st = stateOf(aid);
    if (st.retryCount >= 1) { addReason("retry-invalid", `${aid} second retry (one retry ever)`); return; }
    if (!attempt1Incomplete.has(aid) && !restartSet.has(aid)) {
      addReason("retry-invalid", `${aid} retry without attempt-1 terminal incomplete`);
      return;
    }
    st.retryCount++;
  });
  completionsSnap.forEach((c0, pos) => {
    const o = snapObj(c0); if (o === null) { addReason("completion-duplicate", "completion unreadable at pos " + pos); return; }
    const aid = typeof o.assignmentId === "string" ? o.assignmentId : null;
    const attempt = typeof o.attempt === "number" && Number.isSafeInteger(o.attempt) && o.attempt >= 1 ? o.attempt : null;
    const state = typeof o.state === "string" ? o.state : "";
    const td = typeof o.targetDigest === "string" ? o.targetDigest : null;
    if (aid === null || attempt === null || (state !== "completed" && state !== "incomplete")) {
      addReason("completion-duplicate", `completion malformed at pos ${pos}`); return;
    }
    if (pos >= boundaryPos) { addReason("late-event", `completion for ${aid} at/after boundary`); return; }
    const st = stateOf(aid);
    if (st.attempts.has(attempt)) { addReason("completion-duplicate", `${aid} attempt ${attempt} duplicated`); return; }
    if (attempt > 1) {
      const prev = st.attempts.get(attempt - 1);
      const prevIncomplete = (prev !== undefined && prev.state === "incomplete") || (attempt === 2 && restartSet.has(aid) && attempt1Incomplete.has(aid) === false && prev === undefined);
      if (st.retryCount < attempt - 1 || (!prevIncomplete && !(attempt === 2 && restartSet.has(aid)))) {
        addReason("retry-invalid", `${aid} attempt ${attempt} without valid retry chain`);
      }
      if (attempt > 2) addReason("retry-invalid", `${aid} attempt ${attempt} beyond the one-retry budget`);
    }
    st.attempts.set(attempt, { state, targetDigest: td });
  });
  // restart-reconciled assignment with NO retry and NO attempt-1
  // completion: effective outcome is the reconciled incomplete.
  for (const aid of restartSet) {
    const st = stateOf(aid);
    if (!st.attempts.has(1) && st.retryCount === 0 && manifestAssignments.some((a) => a.assignmentId === aid)) {
      st.attempts.set(1, { state: "incomplete", targetDigest: null });
      addReason("restart-reconciled", `${aid} reconciled incomplete at restart (no retry)`);
    }
  }
  // V4: ledger is a caller object — snapshot its three fields once
  // in a try; a hostile ledger (throwing getter) fails closed
  // (null ledger => every receipt unaccounted, duplicate check on).
  const ledger: ReceiptLedger | null = (() => {
    try {
      const L = inp.ledger as unknown as ReceiptLedger | null | undefined;
      if (L === null || L === undefined || typeof L !== "object") return null;
      const byA = L.byAssignment; const unacc = L.unaccounted; const dups = L.duplicateSubmissionIds;
      if (!(byA instanceof Map) || !Array.isArray(unacc) || !Array.isArray(dups)) return null;
      return { byAssignment: byA, unaccounted: unacc, duplicateSubmissionIds: dups };
    } catch { return null; }
  })();
  const unaccountedSet = new Set<string>(ledger?.unaccounted ?? []);
  for (const a of manifestAssignments) {
    const st = asgState.get(a.assignmentId);
    if (st === undefined || st.attempts.size === 0) { assignmentOutcomes[a.assignmentId] = "missing"; addReason("assignment-incomplete", `${a.assignmentId} no completion`); continue; }
    const maxAttempt = Math.max(...st.attempts.keys());
    const eff = st.attempts.get(maxAttempt)!;
    const restartOnly = (inp.restartReconciled ?? []).includes(a.assignmentId) && !completionsSnap.some((c) => { const o = snapObj(c); return o?.assignmentId === a.assignmentId; });
    if (restartOnly && eff.state === "incomplete") { assignmentOutcomes[a.assignmentId] = "incomplete"; addReason("restart-reconciled", `${a.assignmentId} reconciled incomplete at restart`); continue; }
    if (eff.state !== "completed") { assignmentOutcomes[a.assignmentId] = "incomplete"; addReason("assignment-incomplete", `${a.assignmentId} effective attempt ${maxAttempt} incomplete`); continue; }
    if (manifestTargetDigest !== null && eff.targetDigest !== manifestTargetDigest) {
      assignmentOutcomes[a.assignmentId] = "incomplete";
      addReason("completion-target-mismatch", `${a.assignmentId} targetDigest mismatch`);
      continue;
    }
    assignmentOutcomes[a.assignmentId] = "completed";
    // intake accounting closed: every ledger receipt for this assignment accounted
    const entries = ledger?.byAssignment?.get(a.assignmentId) ?? [];
    for (const e of entries) {
      if (e.transportError !== null) continue; // resolved on receipt itself
      if (unaccountedSet.has(e.receiptId)) { addReason("receipts-unaccounted", `receipt ${e.receiptId} unaccounted`); break; }
    }
    if (ledger === null) addReason("receipts-unaccounted", "receipt ledger unavailable (hostile/absent) — accounting cannot close");
    else if (ledger.duplicateSubmissionIds.length > 0) addReason("receipts-unaccounted", "duplicate submission ids in ledger");
  }
  const manifestSet = new Set(manifestAssignments.map((a) => a.assignmentId));
  // V3: accounting closure is over the WHOLE frozen prefix ledger —
  // an unaccounted receipt from a session outside this manifest is
  // still an unaccounted receipt (rule 1: "an unaccounted receipt
  // makes the round unclean"), never invisible because its
  // assignmentId is foreign to this cycle.
  for (const rid of unaccountedSet) {
    let owner: string | null = null;
    for (const [aid, list] of ledger?.byAssignment ?? []) {
      if (list.some((e) => e.receiptId === rid)) { owner = aid; break; }
    }
    if (owner === null || !manifestSet.has(owner)) {
      addReason("receipts-unaccounted", `receipt ${rid} unaccounted (foreign assignment ${owner ?? "unknown"})`);
      break;
    }
  }
  // completions naming assignments NOT in the manifest are malformed
  for (const aid of asgState.keys()) {
    if (manifestAssignments.length > 0 && !manifestSet.has(aid)) addReason("assignment-incomplete", `completion for unassigned ${aid}`);
  }

  // ---- Rule 2: diversity ----
  const undecidable = implementerFamily === null || minFam < 1;
  const completedModels = manifestAssignments.filter((a) => assignmentOutcomes[a.assignmentId] === "completed").map((a) => a.model);
  const distinctFams = new Set<string>();
  for (const m of completedModels) {
    const fam = families.get(m);
    if (fam !== undefined && fam !== "unknown" && fam !== implementerFamily) distinctFams.add(fam);
  }
  const diversitySatisfied = !undecidable && distinctFams.size >= minFam;
  if (undecidable) addReason("diversity-undecidable", implementerFamily === null ? "implementer family unknown" : "minDistinctAuditorFamilies invalid in policy");
  else if (!diversitySatisfied) addReason("diversity-insufficient", `${distinctFams.size} < ${minFam}`);

  // ---- finding fold: closures, chains, holds ----
  const closureById = new Map<string, URec | null>();
  for (const f of findingsSnap) closureById.set(f.id, null);
  // V1: a SECOND closure over a closed finding is legal ONLY via the
  // two NDR-p reopening edges (§14.10.2: closed states untouchable
  // otherwise; disposition.ts updateIntakeVerdict refuses
  // already-closed). The evaluator re-derives the fold, so an
  // over-closed transition is a malformed-chain fact — NEVER adopted
  // silently (last-wins would let a later bogus update launder the
  // first closure). The FIRST closure stands; later ones are flagged.
  // (NDR-p edge validation itself runs at disposition intake; a
  // prefix containing a LEGAL edge-1/edge-2 reopening carries the
  // reopening update as the current closure — edge-shaped second
  // updates (accepted-fix minor-null-ref over duplicate/superseded,
  // closed-residual owner over duplicate/superseded) are adopted:
  // they are exactly the two named edges' shapes.)
  const overClosed = new Set<string>();
  for (const u of validUpdates) {
    if (!closureById.has(u.findingId)) continue; // unknown finding: counted below via findings walk (no closure to take)
    const prior = closureById.get(u.findingId);
    if (prior === null || prior === undefined) { closureById.set(u.findingId, u); continue; }
    const isEdgeShape =
      (prior.to === "rejected-duplicate" || prior.to === "superseded") &&
      ((u.to === "accepted-fix" && u.dispositionBy === "owner" && u.reproRunRef === null) ||
       (u.to === "closed-residual" && u.dispositionBy === "owner" && u.authority !== null));
    if (isEdgeShape) { closureById.set(u.findingId, u); continue; }
    overClosed.add(u.findingId);
    addReason("malformed-chain", `${u.findingId} second closure ${u.id} over ${prior.to} (closed states untouchable except NDR-p edges)`);
  }
  // (malformedChains ids are recorded at the rollup below via overClosed)
  // (NDR-n own-link walk is owned by resolveMember below via the
  // supersedes edges directly; ownEffectiveSurvivor stays available
  // to disposition-side consumers — G3-2 does not re-derive it.)
  void ownEffectiveSurvivor;
  // settlements clearing residuals: cure-act payload (findingId, survivorId) + settlement record exists
  const actsByIdLocal = actsById;
  const settledPairs = new Set<string>();
  for (const s0 of settlementsSnap) {
    const o = snapObj(s0); if (o === null || typeof o.cureActId !== "string") continue;
    const act = actsByIdLocal.get(o.cureActId);
    const p = act !== undefined ? snapObj((act as unknown as Record<string, unknown>).payload) : null;
    if (p !== null && typeof p.findingId === "string" && typeof p.survivorId === "string") {
      settledPairs.add(`${p.findingId}\u0000${p.survivorId}`);
    }
  }
  const settledPairSet = settledPairs;

  type MemberState = "open" | "discharged" | "residual-inherited" | "malformed";
  const memberState = new Map<string, MemberState>();
  const openBlockers: string[] = [];
  const residualInherited: string[] = [];
  const discharged: string[] = [];
  const malformedChains: string[] = [...overClosed];

  const acceptedFixDischarges = (findingId: string, survId: string): boolean => {
    const surv = findingsById.get(survId); const survUpd = closureById.get(survId);
    if (surv === undefined || survUpd === null || survUpd === undefined || survUpd.to !== "accepted-fix") return false;
    const survSnap = findingsSnap.find((f) => f.id === survId)!;
    const updFull = updFullOf(survUpd.id);
    if (updFull === undefined) return false;
    try {
      const res = acceptedFixOk(view, surv, updFull, undefined);
      return res.ok === true; // exception or green-run both discharge the SURVIVOR itself
    } catch { return false; }
    void survSnap;
  };
  void acceptedFixDischarges;

  // Resolve each finding's chain state. Process in append order;
  // duplicates/superseded delegate to effective survivor (transitive).
  const resolveMember = (f: FRec, depth: number, seen: Set<string>): MemberState => {
    if (depth > findingsSnap.length + 2 || seen.has(f.id)) { malformedChains.push(f.id); return "malformed"; }
    seen.add(f.id);
    const upd = closureById.get(f.id) ?? null;
    const effSev = sevRank(f.severity);
    if (upd === null) {
      // open (or held — rule 5 handled separately)
      if (effSev >= 1) openBlockers.push(f.id);
      return "open";
    }
    if (upd.to === "accepted-fix") {
      const full = findingsById.get(f.id); const updFull = updFullOf(upd.id);
      let ok = false;
      if (full !== undefined && updFull !== undefined) {
        try { ok = acceptedFixOk(view, full, updFull, undefined).ok === true; } catch { ok = false; }
      }
      if (!ok) { addReason("malformed-chain", `${f.id} accepted-fix evidence invalid`); malformedChains.push(f.id); return "malformed"; }
      discharged.push(f.id);
      return "discharged";
    }
    if (upd.to === "rejected-refuted") {
      const full = findingsById.get(f.id);
      let ok = false;
      if (full !== undefined) {
        try { ok = refutationOk(view, full, upd.reproRunRef).ok === true; } catch { ok = false; }
      }
      if (!ok) { addReason("malformed-chain", `${f.id} refutation invalid`); malformedChains.push(f.id); return "malformed"; }
      discharged.push(f.id);
      return "discharged";
    }
    if (upd.to === "closed-residual") {
      if (upd.dispositionBy !== "owner" || upd.authority === null) {
        addReason("malformed-chain", `${f.id} closed-residual without owner authority`);
        malformedChains.push(f.id); return "malformed";
      }
      residualInherited.push(f.id);
      return "residual-inherited";
    }
    if (upd.to === "rejected-duplicate" || upd.to === "superseded") {
      const survId = upd.supersedes;
      const survSnapF = survId !== null ? findingsSnap.find((x) => x.id === survId) : undefined;
      if (survId === null || survSnapF === undefined) {
        addReason("malformed-chain", `${f.id} duplicate/superseded target unresolvable`);
        malformedChains.push(f.id); return "malformed";
      }
      // severity/route validity of the link itself
      if (sevRank(survSnapF.severity) < effSev || effSev < 0 || sevRank(survSnapF.severity) < 0 || survSnapF.route !== f.route) {
        addReason("malformed-chain", `${f.id} link severity/route invalid`);
        malformedChains.push(f.id); return "malformed";
      }
      // opinion basis: orchestrator duplicate/superseded is NEVER a channel
      const memberOpinion = f.verdictBasis === "opinion" && effSev >= 1;
      if (memberOpinion && upd.dispositionBy !== "owner") {
        addReason("opinion-open", `${f.id} orchestrator duplicate/superseded over opinion finding`);
        malformedChains.push(f.id); return "malformed";
      }
      const survState = resolveMember(survSnapF, depth + 1, seen);
      if (survState === "malformed") { malformedChains.push(f.id); return "malformed"; }
      if (survState === "open") {
        // member stays open at survivor's severity (rule 3 counts it there)
        if (sevRank(survSnapF.severity) >= 1) openBlockers.push(f.id);
        return "open";
      }
      if (survState === "residual-inherited") {
        if (settledPairSet.has(`${f.id}\u0000${survId}`) || settledPairSet.has(`${survId}\u0000${survId}`)) {
          discharged.push(f.id); return "discharged";
        }
        residualInherited.push(f.id);
        return "residual-inherited";
      }
      // survivor discharged: member discharge depends on HOW it discharged.
      const survUpd2 = closureById.get(survId) ?? null;
      if (survUpd2?.to === "accepted-fix") {
        const fullSurv = findingsById.get(survId); const updFullSurv = updFullOf(survUpd2.id);
        let exc = false; let green = false;
        if (fullSurv !== undefined && updFullSurv !== undefined) {
          try { const r = acceptedFixOk(view, fullSurv, updFullSurv, undefined); exc = r.ok === true && r.exception === true; green = r.ok === true && r.exception === false; } catch { /* both false */ }
        }
        if (green) { discharged.push(f.id); return "discharged"; }
        if (exc) {
          // DISCHARGED ONLY where member is minor AND machine-checked link (NDR-b)
          const mDigest = (() => { const mf = findingsById.get(f.id); return mf !== undefined && mf.repro.kind !== "none" ? reproDigestSafe(mf) : null; })();
          const sDigest = (() => { const sf = findingsById.get(survId); return sf !== undefined && sf.repro.kind !== "none" ? reproDigestSafe(sf) : null; })();
          const outcome = chainMemberDischarge({
            exceptionClosed: true,
            memberSeverity: f.severity,
            effectiveLinkMachineChecked: mDigest !== null && findingsById.get(f.id)?.repro.kind !== "none",
            digestsEqual: mDigest !== null && sDigest !== null && mDigest === sDigest,
            memberAlreadyClosed: closureById.get(f.id) !== null && closureById.get(f.id)!.to === upd.to,
            ndrPEdgeOneLanded: false,
          });
          if (outcome === "discharged") { discharged.push(f.id); return "discharged"; }
          addReason("malformed-chain", `${f.id} exception-closed survivor does not discharge member`);
          malformedChains.push(f.id); return "malformed";
        }
        addReason("malformed-chain", `${f.id} survivor accepted-fix invalid`);
        malformedChains.push(f.id); return "malformed";
      }
      if (survUpd2?.to === "rejected-refuted") {
        const mDigest = (() => { const mf = findingsById.get(f.id); return mf !== undefined && mf.repro.kind !== "none" ? reproDigestSafe(mf) : null; })();
        const sDigest = (() => { const sf = findingsById.get(survId); return sf !== undefined && sf.repro.kind !== "none" ? reproDigestSafe(sf) : null; })();
        if (mDigest !== null && sDigest !== null && mDigest === sDigest) { discharged.push(f.id); return "discharged"; }
        addReason("malformed-chain", `${f.id} refuted survivor discharge requires machine-checked link`);
        malformedChains.push(f.id); return "malformed";
      }
      // survivor itself duplicate/superseded (already recursed) — state handled above
      return survState;
    }
    addReason("malformed-chain", `${f.id} unknown closure ${upd.to}`);
    malformedChains.push(f.id);
    return "malformed";
  };
  for (const f of findingsSnap) {
    if (memberState.has(f.id)) continue;
    const st = resolveMember(f, 0, new Set<string>());
    memberState.set(f.id, st);
  }

  // Settlement clearing for direct residual members (own closed-residual):
  // a settled (findingId, survivorId) pair clears FORWARD — here the
  // member is the survivor itself; settlement names (member, survivor).
  // Direct closed-residual members settle via pair (ownId, ownId-shape):
  // the cure payload findingId is the MEMBER, survivorId its survivor —
  // for a directly-residual finding, findingId == itself.
  const stillResidual: string[] = [];
  for (const id of residualInherited) {
    const snapF = findingsSnap.find((x) => x.id === id);
    const upd = closureById.get(id) ?? null;
    const survId = upd?.supersedes ?? id;
    if (settledPairSet.has(`${id}\u0000${survId}`)) { discharged.push(id); }
    else stillResidual.push(id);
    void snapF;
  }
  // rebuild residualInherited = stillResidual (settled moved to discharged)
  residualInherited.length = 0; residualInherited.push(...stillResidual);

  if (openBlockers.length > 0) addReason("open-blocker-major", openBlockers.join(","));
  // opinion open: any open (effective) blocker/major with verdictBasis opinion
  for (const id of openBlockers) {
    const f = findingsSnap.find((x) => x.id === id);
    if (f !== undefined && f.verdictBasis === "opinion") { addReason("opinion-open", id); break; }
  }
  if (residualInherited.length > 0) addReason("residual-inherited", residualInherited.join(","));

  // ---- Rule 5: held minors ----
  const held = new Set<string>();
  for (const h0 of holdsSnap) {
    const o = snapObj(h0);
    if (o !== null && typeof o.findingId === "string" && o.dispositionBy === "owner" && typeof o.authority === "string" && o.authority !== "") held.add(o.findingId);
  }
  for (const l0 of liftsSnap) {
    const o = snapObj(l0);
    if (o !== null && typeof o.findingId === "string") held.delete(o.findingId);
  }
  // lifts only count when they appear AFTER the hold in append order —
  // holdsSnap/liftsSnap are separate streams; order across kinds is the
  // caller's append order merged by position in the full prefix. Without
  // cross-stream positions, a lift for a never-held finding is a no-op
  // (delete of absent), and a lift BEFORE its hold would wrongly clear.
  // Conservative: only clear holds that have a lift AND the hold is not
  // the LAST lifecycle event — caller supplies merged order via prefix
  // positions in G3-3; here: any lift clears (documented seam).
  let heldMinor = false;
  for (const id of held) {
    const f = findingsSnap.find((x) => x.id === id);
    if (f === undefined) continue;
    const st = memberState.get(id);
    if (st === "open") { heldMinor = true; addReason("held-minor", id); }
  }
  void heldMinor;

  // ---- human-review awaiting (needs-owner row; also unclean) ----
  let humanAwaiting = false;
  for (const f of findingsSnap) {
    if (f.route === "human-review" && memberState.get(f.id) === "open") { humanAwaiting = true; break; }
  }
  if (humanAwaiting) addReason("human-review-awaiting");

  // ---- malformed chains rollup ----
  if (malformedChains.length > 0) addReason("malformed-chain", malformedChains.join(","));

  // ---- needs-owner projection (plan table) ----
  // V5: seam + escape/fault lists are snapshotted ONCE (own-data);
  // a MISSING seam field is UNRESOLVED (never silently resolved) —
  // absent evidence is failure of evidence, per condition row.
  const needs: NeedsOwnerCondition[] = [];
  // V6: a non-object seam (42, "x", hostile) snapshots to null =>
  // every seam row unresolved — never silently resolved-clean.
  const seamSnap = inp.seam === undefined ? null : snapObj(inp.seam);
  const seamField = (k: string): boolean | undefined => {
    if (seamSnap === null) return undefined;
    const v = seamSnap[k];
    return typeof v === "boolean" ? v : undefined;
  };
  const seamOpen = (k: string): boolean => seamField(k) !== false; // missing/hostile => open (unresolved)
  if (seamOpen("normRatificationOpen")) needs.push("norm-ratification-open");
  if (seamOpen("unknownSpend")) needs.push("unknown-spend-current-cycle");
  if (seamOpen("unknownElapsed")) needs.push("unknown-elapsed-current-cycle");
  if (seamOpen("quarantineStanding") && seamField("quarantineStanding") === true) needs.push("spend-quarantine-current-cycle");
  if (humanAwaiting) needs.push("human-review-awaiting");
  if ([...reasons].includes("opinion-open")) needs.push("opinion-blocker-major-awaiting");
  if (held.size > 0 && [...held].some((id) => memberState.get(id) === "open")) needs.push("active-finding-hold");
  if (seamOpen("refusalFilingMissing")) needs.push("intake-refusal-filing-missing");
  const escapesSnap = snapArr(inp.escapesOpen);
  if (escapesSnap === null || escapesSnap.length > 0) needs.push("scope-escape-unresolved");
  if (seamOpen("remoteTerminalUnproven")) needs.push("remote-terminal-without-disposition");
  if (seamOpen("pendingQueueNonempty")) needs.push("pending-act-queue-nonempty");
  const faultsSnap = snapArr(inp.faultsOpen);
  if (faultsSnap === null || faultsSnap.length > 0) needs.push("history-integrity-fault-open");
  if (undecidable) needs.push("undecidable-diversity");
  if (residualInherited.length > 0) needs.push("residual-inherited-open");

  const clean = reasons.size === 0;
  return {
    clean,
    reasons: [...reasons].sort(),
    detail,
    needsOwnerReasons: needs,
    openBlockers: [...new Set(openBlockers)],
    residualInherited: [...new Set(residualInherited)],
    discharged: [...new Set(discharged)],
    malformedChains: [...new Set(malformedChains)],
    diversity: { distinctFamilies: [...distinctFams].sort(), required: minFam, undecidable, satisfied: diversitySatisfied },
    assignmentOutcomes,
  };
}
function seamUnknownSpend(s: SeamEvidence): boolean { return s.unknownSpend === true; }
function seamUnknownElapsed(s: SeamEvidence): boolean { return s.unknownElapsed === true; }
function reproDigestSafe(f: AuditFinding): string | null {
  try { return reproDigestOf(f.repro); } catch { return null; }
}
function failClosed(tag: string): CleanlinessResult {
  return {
    clean: false,
    reasons: ["malformed-chain"],
    detail: { "malformed-chain": tag },
    needsOwnerReasons: ["history-integrity-fault-open"],
    openBlockers: [], residualInherited: [], discharged: [], malformedChains: [],
    diversity: { distinctFamilies: [], required: -1, undecidable: true, satisfied: false },
    assignmentOutcomes: {},
  };
}
