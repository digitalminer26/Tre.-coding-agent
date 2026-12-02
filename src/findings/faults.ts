/**
 * findings/faults.ts — g1-implementation-mapping STEP 5.
 *
 * The concrete fault classifier behind the `FaultsIfc` seam declared in
 * `records.ts` (MINOR-1): `fold.ts` NEVER imports this module — the
 * implementation is injected at the seam, and ledger/fold can never
 * diverge from faults on a condition code because BOTH consume the ONE
 * canonical condition list (NDR-q) registered in `records.ts`
 * (`registerCondition` / `conditions()` / `conditionByCode`).
 *
 * Scope (docs/11 §14.12.2 finalization classes, §14.10.3 fault kinds,
 * NDR-h / NDR-l / NDR-m / NDR-o / NDR-q / NDR-v):
 *  1. `classOf(code)` — finalization class of ANY canonical condition
 *     code (A met-or-disposed / B drain-progressing / O owner-only).
 *     This is a LOOKUP of the registered entry — the class is carried
 *     as data on the entry precisely so the answer can never drift
 *     from what the ledger registered (NDR-q's stated point). An
 *     unregistered code answers `null` (fail-closed: no class, not a
 *     guessed class).
 *  2. `blocksEdge(code, edge)` — the step-4 (NDR-n) edge-blocking
 *     table keyed on the fault KIND behind a code (below), replacing
 *     the default the fold seam declares.
 *  3. Cycle-conditions and the `lineage-edge-retire` clearing rule
 *     (NDR-n step 4 / §14.10.3 v35): the retirement op's CLOSING
 *     condition is a pure predicate over the fold's post-retire
 *     re-derivation; the op VALIDATION (order, checks 0–4, cycle
 *     provenance) stays canonical in docs §14.10.3 and is enforced at
 *     the act site, not here — this module answers only "does the
 *     condition clear", which is `remainingCycleCount === 0`.
 *
 * The class-B EXCLUSION rules (the acts that are class-B by
 * disposition and must not be reclassified O by a fault lookup) are
 * carried as data where they are consumed (NDR-v: one prefix one
 * classification; every caller site cites NDR-v itself) — this module
 * exposes the exclusion sets as DATA + predicates and never mutates a
 * classification made elsewhere:
 *  - terminal-by-damage (NDR-h/NDR-l): the integrity-fault kinds
 *    classified by `checkClassOfRefusalCode`-adjacent logic in
 *    `records.ts` — the DAMAGE kinds (`DAMAGE_FAILING_CHECKS`) are
 *    disposition-independent (record EXISTENCE keys the exclusion,
 *    v15 R5-C8-1).
 *  - terminal-by-refusal (NDR-d/NDR-l): a permanent intake refusal IS
 *    the effect (terminal-by-refusal); its unresolved condition is the
 *    class-O item, not a class-B effect-owed item.
 *  - terminal-by-cancellation (NDR-l via NDR-u): a cancelled
 *    residual-cure act is terminal by cancellation.
 *  - the NDR-v effect-binding exceptions (`EFFECT_BINDING_EXCEPTION_
 *    CLOSED_SET`) are disjoint from all of the above.
 */

import {
  type FaultClass,
  type FaultsIfc,
  type FailingCheck,
  type UpdateTo,
  type EffectBindingException,
  type CanonicalCondition,
  type AuditFilingIntakeRefusal,
  type RefusalCheckClass,
  type FilingDriftResolutionPayload,
  FAILING_CHECK_CLOSED_SET,
  DAMAGE_FAILING_CHECKS,
  WITHDRAWN_ONLY_FAILING_CHECKS,
  EFFECT_BINDING_EXCEPTION_CLOSED_SET,
  isFaultRecordNullabilityValid,
  conditionByCode,
  conditions,
} from "./records.js";
import { claimEqual } from "./intake.js";

/* ================= the concrete seam implementation ================ */

/**
 * The concrete `FaultsIfc`. Stateless: every answer is a lookup of
 * registered data (NDR-q) or of the closed tables below — no mutable
 * internal state, so one instance can serve every fold/replay pass.
 */
export class Faults implements FaultsIfc {
  /**
   * Finalization class (§14.12.2) of a canonical condition code, read
   * from the registered entry (NDR-q). Returns `null` for an
   * unregistered code — callers treat `null` as fail-closed (an
   * unregistered condition is NOT silently class A).
   */
  classOf(code: string): FaultClass | null {
    return conditionByCode(code)?.faultClass ?? null;
  }

  /**
   * Whether an integrity fault of this kind blocks the given
   * lifecycle edge (step-4 NDR-n semantics — the seam keeps this
   * signature; `fold.ts` never re-implements the table).
   *
   * Resolution: `code` is either a canonical condition code of the
   * form `integrity-fault-open` (any kind — treated as blocking on
   * every kind-vague call, see below) or a fault-kind code carrying a
   * failingCheck kind name; an unregistered/unknown code answers
   * `false` (NOT a fault at all ⇒ nothing to block — fail-open is
   * correct here because `false` merely declines to add a block; the
   * fault machinery elsewhere refuses an unknown kind at append time).
   *
   * The blocking table (per-kind, over `UPDATE_TO_CLOSED_SET`):
   *  - DAMAGE kinds (effect-record, findingRef-artifact,
   *    act-payload, readjudication-group — `DAMAGE_FAILING_CHECKS`):
   *    block EVERY lifecycle edge. A damaged record establishes
   *    nothing (v15 R5-C8-1: disposition-independent; v15 R5-C8-5 /
   *    v17 R5-C11-3: the two act-payload/readjudication-group kinds
   *    are additionally withdrawn-ONLY, so no refile can precede the
   *    disposition either) — the fault must be dispositioned before
   *    ANY transition rides on the affected record.
   *  - `intake-refusal`: blocks `accepted-fix` only. A permanent
   *    intake refusal means the filing never took effect — declaring
   *    the finding fixed on a claim that was never admitted is the
   *    exact soundness hole the block closes. The other edges remain
   *    admissible: the finding can be closed rejected/superseded/
   *    residual WITHOUT the refused claim ever being honored (its
   *    owner exits are `filing-drift-resolution` (NDR-o) and
   *    re-adjudication (NDR-i), which close the CONDITION, and the
   *    lifecycle edges that do not assert the claim was accepted).
   *
   * The generic `integrity-fault-open` condition code (kind-vague —
   * it covers any NDR-h failingCheck kind) blocks `accepted-fix` and
   * every edge; a caller that knows the kind passes the kind-specific
   * code below.
   */
  blocksEdge(code: string, edge: UpdateTo): boolean {
    const kind = failingCheckOfCode(code);
    if (kind === null) return false; // not a fault code: no block
    if (kind === "intake-refusal") return edge === "accepted-fix";
    // DAMAGE kinds: block every lifecycle edge (see table above).
    return true;
  }
}

/**
 * The default singleton consumers inject at the seam. Kept as a value
 * (not just the class) so injection sites stay one-liners.
 */
export const FAULTS: FaultsIfc = new Faults();

/* ================= kind ↔ code mapping (NDR-h kinds) =============== */

/**
 * Extract the failingCheck KIND behind a condition/fault code.
 * Recognized forms:
 *  - a bare kind name that is in `FAILING_CHECK_CLOSED_SET`
 *    (e.g. "effect-record");
 *  - a namespaced fault code `"integrity-fault:" + kind`
 *    (e.g. "integrity-fault:act-payload") — the kind-specific form
 *    `blocksEdge` prefers when the kind is known;
 *  - the kind-vague condition code `"integrity-fault-open"` (any NDR-h
 *    kind): treated as DAMAGE (the most restrictive reading — a
 *    kind-vague fault may be any kind, and three of the five kinds
 *    are damage, so the conservative answer is to block).
 * Returns `null` for anything else (including the
 * `refused:<code>` refusal-condition codes — a refusal is an
 * `audit-filing-intake-refusal` record, NOT an NDR-h integrity fault,
 * and must never resolve to a fault kind).
 */
export function failingCheckOfCode(code: string): FailingCheck | null {
  if (code === INTEGRITY_FAULT_OPEN_CODE) return "effect-record"; // kind-vague ⇒ damage reading
  if (code.startsWith(INTEGRITY_FAULT_CODE_PREFIX)) {
    const kind = code.slice(INTEGRITY_FAULT_CODE_PREFIX.length);
    return (FAILING_CHECK_CLOSED_SET as readonly string[]).includes(kind)
      ? (kind as FailingCheck)
      : null;
  }
  if ((FAILING_CHECK_CLOSED_SET as readonly string[]).includes(code)) {
    return code as FailingCheck;
  }
  return null;
}

/** The kind-vague integrity-fault condition code (registered in
 * records.ts, class O). */
export const INTEGRITY_FAULT_OPEN_CODE = "integrity-fault-open";

/** Namespaced per-kind integrity fault codes. `blocksEdge` accepts
 * these for kind-specific calls. */
export const INTEGRITY_FAULT_CODE_PREFIX = "integrity-fault:";

/** Canonical code for an integrity fault of a known kind. */
export function integrityFaultCode(kind: FailingCheck): string {
  return INTEGRITY_FAULT_CODE_PREFIX + kind;
}

/* ================= damage / withdrawn-only classification =========== */

/** True for the DAMAGE kinds (record existence keys the exclusion;
 * disposition-independent, v15 R5-C8-1). */
export function isDamageKind(kind: FailingCheck): boolean {
  return (DAMAGE_FAILING_CHECKS as readonly string[]).includes(kind);
}

/** True for the withdrawn-ONLY kinds (a `refiled` disposition outcome
 * is inexpressible: act-payload establishes no claim/severity/route,
 * readjudication-group establishes no result to replace —
 * v15 R5-C8-5 / v17 R5-C11-3). */
export function isWithdrawnOnlyKind(kind: FailingCheck): boolean {
  return (WITHDRAWN_ONLY_FAILING_CHECKS as readonly string[]).includes(kind);
}

/* ================= cycle conditions (NDR-n step 4 / §14.10.3) ====== */

/** The canonical code of the fold-cycle condition (registered in
 * records.ts, class O). */
export const CYCLE_CONDITION_CODE = "correction-lineage-cycle";

/**
 * `lineage-edge-retire` clearing rule (v35): after the act applies,
 * the condition clears IFF the fold re-derives the lineage over
 * boundaries AFTER the act with NO remaining cycle (one retire per
 * surviving cycle — a retire that leaves any cycle alive keeps the
 * condition live). Pure predicate over the fold's re-derivation
 * count; the fold owns the re-derivation, this module owns the
 * clearing predicate so the rule is stated exactly once.
 */
export function cycleConditionClearsAfterRetire(
  remainingCycleCount: number,
): boolean {
  return remainingCycleCount === 0;
}

/**
 * Exit-admissibility predicate for a detected cycle (v35 cycle-3/10/
 * 14/15/17 folds, NDR-n CYCLE PROVENANCE + MIXED-KIND UNREACHABILITY):
 * the `lineage-edge-retire` exit exists ONLY for a PURE
 * `correctionOf` cycle; a mixed-kind cycle or a pure
 * duplicate/superseded cycle (graph-reachable ONLY on an
 * intake-FAILED prefix — every edge of either kind points strictly
 * backward on an intake-valid prefix) has NO exit by design — the
 * needs-owner hold is terminal. The op's `cycleProof` walk is
 * `correctionOf`-only, so a pure duplicate/superseded cycle can never
 * even supply a derivable proof and is refused at check 2 — its
 * classification here is the declarative counterpart of that refusal.
 */
export function cycleRetireExitAdmissible(cycleKind: CycleKind): boolean {
  return cycleKind === "pure-correctionOf";
}

/** The three cycle classes of §14.10.3 (v35). */
export type CycleKind =
  | "pure-correctionOf"
  | "pure-duplicate-superseded"
  | "mixed-kind";

/**
 * Classify a closed walk from its edge kinds (all edges of one walk
 * in log order). `correctionOf`/`duplicate`/`superseded` are the
 * lineage edge kinds of §14.10.2.
 */
export function classifyCycle(
  edgeKinds: readonly ("correctionOf" | "duplicate" | "superseded")[],
): CycleKind {
  const hasCorrection = edgeKinds.includes("correctionOf");
  const hasOther = edgeKinds.some(
    (k) => k === "duplicate" || k === "superseded",
  );
  if (hasCorrection && hasOther) return "mixed-kind";
  if (hasCorrection) return "pure-correctionOf";
  return "pure-duplicate-superseded";
}

/* ================= NDR-v effect-binding exceptions (as data) ======= */

/** True for a member of the NDR-v closed exception set (an act legally
 * holding `effectApplied:false` without being class B). The set check
 * is exposed here (step 5 row q: faults.ts owns class logic) but the
 * EXCEPTION itself is classified at each caller site per NDR-v ("one
 * prefix one classification"). */
export function isEffectBindingException(
  exc: EffectBindingException,
): boolean {
  return (EFFECT_BINDING_EXCEPTION_CLOSED_SET as readonly string[]).includes(
    exc,
  );
}

/* ================= totality helper (step 9) ========================= */

/**
 * Totality check: every registered canonical condition carries a
 * valid finalization class (§14.12.2 — "A" | "B" | "O"; NDR-q: the
 * classes are exhaustive and there are NO advisory conditions).
 * Returns the offending codes (empty ⇒ total). Used by the test
 * suite's audit.
 */
export function unclassifiedConditions(): string[] {
  const out: string[] = [];
  for (const c of conditions()) {
    if (c.faultClass !== "A" && c.faultClass !== "B" && c.faultClass !== "O") {
      out.push(c.code);
    }
  }
  return out;
}

/** Re-export for consumers that want the entries without importing
 * records directly (the seam's documented shape). */
export type { CanonicalCondition };

/* ================= NDR-g — intake-refusal ONLY-list ================ */

/**
 * NDR-g (canonical entry, docs/11 §14.10.0): the CLOSED reason list
 * from which an `intake-refusal` fault may arise. NECESSARY, NOT
 * SUFFICIENT — a listed cause still has to satisfy the eligibility /
 * identity / replay context (`intakeRefusalFaultMintable` below); the
 * ONLY-list is NOT an unconditional-mint rule.
 */
export const INTAKE_REFUSAL_FAULT_CAUSE_CLOSED_SET = Object.freeze([
  "rederivation-log-failed", // failed LOG-DERIVATIVE re-derivation over the bound prefix
  "rederivation-draft-failed", // failed DRAFT-DERIVATIVE re-derivation over embedded bytes
  "rederivation-mixed-failed", // failed MIXED joint re-derivation
  "bytes-absent", // embedded bytes ABSENT on a draft-derivative/MIXED refusal
  "bytes-malformed", // embedded bytes MALFORMED on a draft-derivative/MIXED refusal
  "bytes-digest-mismatch", // embedded bytes DIGEST-MISMATCHED on a draft-derivative/MIXED refusal
  "binding-pair-missing-or-malformed", // missing/malformed binding pair (any class)
  "self-contradictory-field", // a self-contradictory field (any class)
] as const);
export type IntakeRefusalFaultCause =
  (typeof INTAKE_REFUSAL_FAULT_CAUSE_CLOSED_SET)[number];

/** ONLY-list membership (the necessary condition). */
export function intakeRefusalOnly(cause: string): cause is IntakeRefusalFaultCause {
  return (INTAKE_REFUSAL_FAULT_CAUSE_CLOSED_SET as readonly string[]).includes(cause);
}

/**
 * The class coupling of each listed cause (R5-C10-5's extension names
 * the bytes conditions "ON a draft-derivative or MIXED refusal" —
 * the cause only makes sense for those classes; the re-derivation
 * causes are class-specific by construction; the binding-pair and
 * self-contradiction causes apply to ANY refusal class). A cause
 * raised against an incompatible `checkClass` is a NEAR-MISS: not a
 * listed cause FOR THAT REFUSAL, so it raises nothing.
 */
export function causeAppliesToCheckClass(
  cause: IntakeRefusalFaultCause,
  checkClass: RefusalCheckClass,
): boolean {
  switch (cause) {
    case "rederivation-log-failed":
      return checkClass === "log-derivative";
    case "rederivation-draft-failed":
      return checkClass === "draft-derivative";
    case "rederivation-mixed-failed":
      return checkClass === "mixed";
    case "bytes-absent":
    case "bytes-malformed":
    case "bytes-digest-mismatch":
      // "on a draft-derivative or MIXED refusal" (R5-C10-5) — the
      // other classes never carry adjudicatedDraftBytes, so a bytes
      // condition against them is not a listed cause.
      return checkClass === "draft-derivative" || checkClass === "mixed";
    case "binding-pair-missing-or-malformed":
    case "self-contradictory-field":
      return true; // named class-agnostically in the register entry
  }
}

/** The validation context `intakeRefusalFaultMintable` consumes: the
 * refusal record the fault would name, plus the identity/evidence
 * facts a minter must establish. */
export interface IntakeRefusalMintContext {
  readonly cause: string;
  /** the refusal record named by the fault (resolved in-log by the
   * caller; `null` ⇒ it does not resolve ⇒ nothing to fault) */
  readonly refusal: AuditFilingIntakeRefusal | null;
  /** the faulted act id (fault.actId) */
  readonly actId: string;
  readonly evidenceRefs: readonly string[];
  /** identity context: does an UNDISPOSITIONED fault with this exact
   * eventful identity already exist? (re-mint refused) */
  readonly undispositionedIdentityExists: boolean;
}

/**
 * Mint gate for an `intake-refusal` fault (NDR-g necessary + NDR-h
 * sufficiency context). Returns the refusal reason or `null` (= the
 * fault IS mintable):
 *  - cause not on the closed ONLY-list ⇒ `cause-not-listed`;
 *  - cause incompatible with the refusal's checkClass ⇒
 *    `cause-class-mismatch` (a near-miss raises nothing);
 *  - no resolvable refusal record ⇒ `no-live-refusal` (a listed cause
 *    in isolation mints nothing);
 *  - the refusal is not of `actId` ⇒ `refusal-act-mismatch`
 *    (NDR-h: must resolve with refusedActId == actId);
 *  - the refusal id absent from evidenceRefs ⇒ `refusal-not-evidenced`
 *    (NDR-h's evidence clause — any clause failed ⇒ malformed, never
 *    minted);
 *  - an undispositioned fault with the same EVENTFUL identity already
 *    stands ⇒ `identity-alive` (one undispositioned record per
 *    identity). NOTE the eventful identity: a DISPOSED
 *    intake-refusal fault never suppresses a later DISTINCT
 *    forged-refusal attempt (different refusalRecordId ⇒ fresh
 *    identity, mintable).
 */
export function intakeRefusalFaultMintable(
  ctx: IntakeRefusalMintContext,
): string | null {
  if (!intakeRefusalOnly(ctx.cause)) return "cause-not-listed";
  if (ctx.refusal === null) return "no-live-refusal";
  if (!causeAppliesToCheckClass(ctx.cause, ctx.refusal.checkClass)) {
    return "cause-class-mismatch";
  }
  if (ctx.refusal.refusedActId !== ctx.actId) return "refusal-act-mismatch";
  if (!ctx.evidenceRefs.includes(ctx.refusal.id)) return "refusal-not-evidenced";
  if (ctx.undispositionedIdentityExists) return "identity-alive";
  return null;
}

/* ================= NDR-h — identity, mint gate, exclusion ========== */

/**
 * The NDR-h identity key of a fault record: DAMAGE kinds
 * `(actId, failingCheck)` FOR ALL TIME; `intake-refusal` is EVENTFUL
 * `(actId, failingCheck, refusalRecordId)`. One UNDISPOSITIONED
 * record per identity; never re-minted by post-disposition
 * re-observation (damage kinds — for all time; intake-refusal — the
 * identity includes the refusal event, so a disposed fault never
 * suppresses a later DISTINCT forged-refusal attempt).
 */
export function faultIdentity(f: {
  actId: string;
  failingCheck: FailingCheck;
  refusalRecordId: string | null;
}): string {
  // JSON tuple encoding preserves boundaries even when IDs contain delimiters.
  return JSON.stringify(f.failingCheck === "intake-refusal"
    ? [f.actId, f.failingCheck, f.refusalRecordId]
    : [f.actId, f.failingCheck]);
}

/** Whether an identity key matches any existing fault record (the
 * dedup check a minter runs BEFORE appending). */
export function faultIdentityExists(
  existing: readonly {
    actId: string;
    failingCheck: FailingCheck;
    refusalRecordId: string | null;
  }[],
  candidate: {
    actId: string;
    failingCheck: FailingCheck;
    refusalRecordId: string | null;
  },
): boolean {
  const key = faultIdentity(candidate);
  return existing.some((f) => faultIdentity(f) === key);
}

/** The sufficiency context for a DAMAGE-kind fault mint (the
 * intake-refusal kind has its own gate above). */
export interface DamageFaultMintContext {
  readonly failingCheck: FailingCheck;
  readonly refusalRecordId: string | null;
  readonly actId: string;
  /** identity check input (see `faultIdentityExists`) */
  readonly identityExists: boolean;
}

/**
 * NDR-h shape + identity validation for a fault record BEFORE append
 * (the shape rules canonical in `records.ts` — this composes them
 * with the identity dedup so a minter has ONE call):
 *  - `failingCheck` outside the closed set ⇒ `bad-failing-check`;
 *  - nullability rule violated (`records.ts#isFaultRecordNullability
 *    Valid`) ⇒ `nullability-invalid` (an intake-refusal without a
 *    refusalRecordId, or a DAMAGE kind carrying one — non-null on a
 *    damage kind is malformed);
 *  - identity already standing ⇒ `identity-exists` (re-mint refused,
 *    including post-disposition re-observation on damage kinds).
 * Returns the refusal reason or `null` (= mintable).
 */
export function damageFaultMintable(ctx: DamageFaultMintContext): string | null {
  if (!(FAILING_CHECK_CLOSED_SET as readonly string[]).includes(ctx.failingCheck)) {
    return "bad-failing-check";
  }
  if (ctx.failingCheck === "intake-refusal") return "use-intake-refusal-gate";
  if (!isFaultRecordNullabilityValid(ctx)) return "nullability-invalid";
  if (ctx.identityExists) return "identity-exists";
  return null;
}

/**
 * The NDR-h class-B exclusion predicate: does this fault exclude its
 * act from class B?
 *  - DAMAGE kinds (incl. `readjudication-group`): TRUE on the
 *    record's EXISTENCE, open OR disposed (v15 R5-C8-1 / v19
 *    R5-C13-1/2 — the exclusion is UNCONDITIONAL, like every damage
 *    kind);
 *  - `intake-refusal`: TRUE ONLY while UNDISPOSITIONED (v14
 *    R5-C8-1: a disposed intake-refusal fault contributes NOTHING
 *    to O and its exclusion lifts — the disposition outcome then
 *    classifies the act per NDR-l).
 */
export function excludedFromClassB(
  failingCheck: FailingCheck,
  disposed: boolean,
): boolean {
  return isDamageKind(failingCheck) ? true : !disposed;
}

/* =============== NDR-l — terminal taxonomy & class membership ====== */

/** The COMPLETE terminal effect states (NDR-l — exactly five), plus
 * the two named durable replay states (`readjudication-owed` is
 * non-terminal class B; claim-retirement is carried as a FLAG on
 * `terminal-by-damage`, not a sixth state). */
export const ACT_EFFECT_STATES = [
  "applied",
  "terminal-by-refusal",
  "terminal-by-damage",
  "terminal-by-disposition",
  "terminal-by-cancellation",
  "readjudication-owed",
  "open",
] as const;
export type ActEffectState = (typeof ACT_EFFECT_STATES)[number];

/** The five states that are terminal (readjudication-owed is the
 * named NON-terminal durable state; open is not terminal). */
export const TERMINAL_EFFECT_STATES: readonly ActEffectState[] = [
  "applied",
  "terminal-by-refusal",
  "terminal-by-damage",
  "terminal-by-disposition",
  "terminal-by-cancellation",
];

export function isTerminalEffectState(s: ActEffectState): boolean {
  return (TERMINAL_EFFECT_STATES as readonly ActEffectState[]).includes(s);
}

/** One fault as the terminal-state fold consumes it. */
export interface ActFaultView {
  /** Faulted act; callers scope this view to the act being folded. */
  actId: string;
  /** NDR-h mint nullability: non-null iff intake-refusal, null otherwise. */
  refusalRecordId: string | null;
  failingCheck: FailingCheck;
  /** disposed by a `filing-integrity-disposition` record */
  disposed: boolean;
  /** REQUIRED null while `disposed` is false */
  dispositionOutcome: "refiled" | "withdrawn" | null;
}

/** The re-adjudication outcome of a withdrawn `intake-refusal` fault
 * (NDR-l: applied ⇒ applied; new bound refusal ⇒ terminal-by-refusal;
 * absent ⇒ the durable `readjudication-owed` state). */
export type ReadjudicationOutcome = "applied" | "refused" | null;

/** Inputs of one act's terminal-state classification (NDR-l). */
export interface TerminalStateInput {
  /** the act's effect fold says effectApplied === true */
  applied: boolean;
  /** a LIVE (valid, unresolved, not fault-INVALID) permanent filing
   * refusal governs the act (terminal-by-refusal, NDR-d/NDR-l) */
  permanentRefusalLive: boolean;
  /** the act is a confirmed residual-cure exited by
   * `residual-cure-cancel` (reachable by THAT op class only) */
  cancelledCure: boolean;
  /** the act's fault records (any number; NDR-h identities distinct) */
  faults: readonly ActFaultView[];
  /** re-adjudication outcome record landed for a withdrawn
   * intake-refusal fault (null ⇒ none yet) */
  readjudicationOutcome: ReadjudicationOutcome;
}

/** Classification and independent surviving fault conditions. NDR-l: "An
 * `intake-refusal` fault: open ⇒ class O"; NDR-m counts the
 * UNDISPOSITIONED fault CONDITION. Per-kind effect results do not erase
 * other faults. Conditions carry NDR-h faultIdentity identities; multiplicity
 * is retained in array order. Consumers MUST NOT deduplicate: doing so is
 * a consumer defect for eventful kinds. Inputs assume mint-validated records,
 * including NDR-h nullability and per-act scoping; no new validation is done. */
export interface TerminalStateResult {
  state: ActEffectState;
  claimRetired: boolean;
  openConditions: readonly string[];
}

/**
 * NDR-l classification (per-state membership; precedence applied in
 * this order):
 *  1. `residual-cure-cancel` ⇒ terminal-by-cancellation (v27
 *     R5-C19-5; reachable by THAT op class only).
 *  2. ANY DAMAGE-kind fault (record existence keys damage standing;
 *     while UNDISPOSITIONED the act's class item is the open fault
 *     condition — class O, non-terminal — and the state becomes
 *     terminal-by-damage once DISPOSED):
 *       - undisposed ⇒ "open" with class O (via `faultClassO` — the
 *         UNDISPOSITIONED fault CONDITION is the owed-owner item,
 *         NDR-m); reported here as state "open" + openConditions;
 *       - disposed `refiled` ⇒ terminal-by-damage (fresh finding is
 *         live evidence, no O/B item remains);
 *       - disposed `withdrawn` ⇒ terminal-by-damage + claim-retired
 *         (needs-owner was cleared BY the disposition).
 *  3. `intake-refusal` effect-state branch (when no damage kind stands;
 *     its open condition is retained independently in every state):
 *       - undisposed ⇒ "open", class O (NDR-l: open ⇒ class O);
 *       - disposed `refiled` ⇒ terminal-by-disposition (claim stands
 *         via the accepted fresh filing, NOTHING owed, ever);
 *       - disposed `withdrawn`, no outcome record ⇒
 *         `readjudication-owed` (class B, drain-progressing);
 *       - disposed `withdrawn`, outcome applied ⇒ applied; outcome
 *         refused ⇒ terminal-by-refusal.
 *  4. live permanent refusal ⇒ terminal-by-refusal (the unresolved
 *     refusal CONDITION is its class-O item; never simultaneously
 *     terminal AND owed);
 *  5. applied ⇒ applied; else "open".
 */
export function terminalStateOf(in_: TerminalStateInput): TerminalStateResult {
  const openConditions = in_.faults.filter((f) => !f.disposed).map((f) => faultIdentity(f));
  if (in_.cancelledCure) return { state: "terminal-by-cancellation", claimRetired: false, openConditions };

  const damage = in_.faults.filter((f) => isDamageKind(f.failingCheck));
  const intakeRefusals = in_.faults.filter(
    (f) => f.failingCheck === "intake-refusal",
  );

  if (damage.length > 0) {
    const openDamage = damage.some((f) => !f.disposed);
    if (openDamage) return { state: "open", claimRetired: false, openConditions }; // class O via the open fault condition
    // Every damage fault disposed: terminal-by-damage; a `withdrawn`
    // disposition retires the claim (the group kind's withdrawn
    // behaves EXACTLY like damage-kind withdrawn — v19 R5-C13-1/2),
    // WITHDRAWN-DOMINANT: any withdrawn in the set retires the claim
    // (fail-closed — retirement prevents re-asserting obligation on
    // a retired claim; `refiled` alone leaves the claim live via the
    // fresh finding).
    const anyWithdrew = damage.some((f) => f.dispositionOutcome === "withdrawn");
    return {
      state: "terminal-by-damage",
      claimRetired: anyWithdrew,
      openConditions,
    };
  }

  if (intakeRefusals.length > 0) {
    const openRefusal = intakeRefusals.find((f) => !f.disposed);
    if (openRefusal !== undefined) return { state: "open", claimRetired: false, openConditions }; // class O
    // All intake-refusal faults disposed. `refiled` ⇒ terminal-by-
    // disposition; `withdrawn` ⇒ the readjudication chain decides.
    const withdrawn = intakeRefusals.find(
      (f) => f.dispositionOutcome === "withdrawn",
    );
    if (withdrawn !== undefined) {
      switch (in_.readjudicationOutcome) {
        case "applied":
          return { state: "applied", claimRetired: false, openConditions };
        case "refused":
          return { state: "terminal-by-refusal", claimRetired: false, openConditions };
        default:
          return { state: "readjudication-owed", claimRetired: false, openConditions };
      }
    }
    return { state: "terminal-by-disposition", claimRetired: false, openConditions };
  }

  if (in_.permanentRefusalLive)
    return { state: "terminal-by-refusal", claimRetired: false, openConditions };
  if (in_.applied) return { state: "applied", claimRetired: false, openConditions };
  return { state: "open", claimRetired: false, openConditions };
}

/** Class membership of a classified state (NDR-l class-B / class-O
 * membership per state): terminal states owe NOTHING (the
 * claim-retired / cancellation / disposition record or the effect
 * itself is the clearing evidence); `terminal-by-refusal`'s
 * UNRESOLVED refusal condition is the act's class-O item (never
 * simultaneously terminal and class-B); `readjudication-owed` is
 * class B (drain-progressing); `open` is classified by the caller's
 * ordinary predicates (or by an open fault condition ⇒ class O). Any
 * surviving openConditions dominates these state and option axes. */
export function stateClassMembership(
  r: TerminalStateResult,
  opts: { openUndisposedFault?: boolean; permanentRefusalConditionOpen?: boolean } = {},
): "none" | "B" | "O" {
  if (r.openConditions.length > 0) return "O";
  switch (r.state) {
    case "terminal-by-cancellation":
    case "terminal-by-damage":
    case "terminal-by-disposition":
    case "applied":
      return "none";
    case "terminal-by-refusal":
      // The act is terminal; its unresolved refusal CONDITION is the
      // class-O item (NDR-m: the condition, not the never-created
      // finding, is the owed-owner item).
      return opts.permanentRefusalConditionOpen === false ? "none" : "O";
    case "readjudication-owed":
      return "B";
    case "open":
      return opts.openUndisposedFault === true ? "O" : "none";
  }
}

/* ================= NDR-o — drift-resolution op ===================== */

/** The op payload as validated here (structural copy of
 * `FilingDriftResolutionPayload` for testability). */
export type DriftResolutionOperands = Pick<
  FilingDriftResolutionPayload,
  "refusedActId" | "refusalRecordId" | "outcome" | "newActId"
>;

/** The resolution target's status, verified by the caller against the
 * replayed prefix. Required newAct facts make kind and lateness
 * unverifiable-by-omission: missing fields fail the type. */
export interface ResolutionTargetView {
  /** the refusal record named by `refusalRecordId` (null ⇒ no record
   * with that id resolves at all) */
  readonly refusal: AuditFilingIntakeRefusal | null;
  /** Replay-verified: the named refusal is the act's current standing
   * terminal-by-refusal target, not merely a valid unresolved record. */
  readonly currentLiveTarget: boolean;
  /** the refusal was adjudicated fault-INVALID (fault-superseded —
   * e.g. the group withdrawal permanently superseded R1): NEVER a
   * resolution target, regardless of anything else */
  readonly faultInvalid: boolean;
  /** a conforming earlier resolution already cleared THIS refusal
   * (dedup key (refusedActId, refusalRecordId)) */
  readonly alreadyResolved: boolean;
  /** the refused act's payload `claim` (durable evidence; refiled
   * equality is checked against it per NDR-c) */
  readonly refusedActClaim: string | null;
  /** the `newActId` candidate: the later audit-filing act named by a
   * `refiled` resolution (null ⇒ it does not resolve) */
  readonly newAct: {
    readonly isAuditFiling: boolean;
    readonly laterThanRefusedAct: boolean;
    readonly effectApplied: boolean;
    readonly claim: string | null;
  } | null;
}

/**
 * NDR-o validation of a `filing-drift-resolution` op (binds the
 * REFUSAL, not just the act). Returns the refusal reason or `null`
 * (= admissible). Codes are declarative (JSDoc-only like the
 * `cure-*` precedent; §14.10.3 op entry + NDR-o):
 *  - `resolution-target-unknown` — refusalRecordId resolves to no
 *    refusal record of `refusedActId`;
 *  - `resolution-target-not-live` — caller has not verified current live target;
 *  - `resolution-target-fault-invalid` — names a fault-superseded
 *    INVALID refusal (excluded from the target set by definition;
 *    replay needs no case split);
 *  - `resolution-already-resolved` — a second resolution naming the
 *    SAME live refusal (dedup key (refusedActId, refusalRecordId));
 *    a post-R2 resolution naming R2 stays admissible (R1's
 *    resolution never binds R2 — liveness is deterministic, the live
 *    terminal-by-refusal refusal of an act is UNIQUE at every
 *    prefix);
 *  - `drift-resolution-mismatch` — `refiled` without newActId, or
 *    newActId does not resolve to a later audit-filing, its verified facts
 *    are absent or false, or its act is not replay-derived `effectApplied === true`,
 *    or its filed claim is not NDR-c-equal to the refused act's
 *    payload claim;
 *  - `withdrawn-carries-new-act` — `withdrawn` names newActId:null
 *    always (withdrawal closes the need with no filing).
 */
export function driftResolution(t: DriftResolutionOperands, view: ResolutionTargetView): string | null {
  if (view.refusal === null) return "resolution-target-unknown";
  if (view.refusal.refusedActId !== t.refusedActId) return "resolution-target-unknown";
  if (view.refusal.id !== t.refusalRecordId) return "resolution-target-unknown";
  if (view.currentLiveTarget !== true) return "resolution-target-not-live";
  if (view.faultInvalid) return "resolution-target-fault-invalid";
  if (view.alreadyResolved) return "resolution-already-resolved";
  if (t.outcome === "withdrawn") {
    return t.newActId === null ? null : "withdrawn-carries-new-act";
  }
  // refiled
  if (t.newActId === null) return "drift-resolution-mismatch";
  if (view.newAct === null) return "drift-resolution-mismatch";
  if (view.newAct.isAuditFiling !== true) return "drift-resolution-mismatch";
  if (view.newAct.laterThanRefusedAct !== true) return "drift-resolution-mismatch";
  if (view.newAct.effectApplied !== true) return "drift-resolution-mismatch";
  if (view.refusedActClaim === null || view.newAct.claim === null) {
    return "drift-resolution-mismatch";
  }
  if (!claimEqual(view.refusedActClaim, view.newAct.claim)) {
    return "drift-resolution-mismatch";
  }
  return null;
}
