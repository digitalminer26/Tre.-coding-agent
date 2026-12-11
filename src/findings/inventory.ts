/**
 * Orchestrator Condition Totality Inventory (NDR-q) — the G1 closing
 * artifact (mapping step 8-9; plan G1 v3 c5 MAJOR fix 1 + c6 MAJOR fix).
 *
 * WHY THIS MODULE EXISTS. Every orchestrator condition must be
 * mechanically traceable to (a) the CLOSED registry it is registered in
 * (§11.17-style `registerCondition` — owned by `records.ts`, the SINGLE
 * SHARED SOURCE; c6 MAJOR fix: `inventory.ts` IMPORTS the canonical list
 * from records.ts and owns the step-9 data table, never a second list)
 * and (b) the modules that open/read it. That mapping was prose: the
 * audit loop kept finding conditions whose class/boundary pairing was
 * asserted NOWHERE testably (c5 MAJOR 1: "the class-O fold-holds have
 * no inventory row; NDR-q is unenforceable until every condition has a
 * row"). This module IS the inventory: a closed data table keyed by the
 * canonical codes, with a row for every entry and nothing else. The
 * totality test (test/findings-inventory.test.ts) fails on:
 *   - a canonical code with no row, or a row with no canonical code
 *     (set equality BOTH directions — the c4 MAJOR-1 fix: enumerating
 *     from fold.ts alone would miss the queue/stall/hold conditions);
 *   - a row whose declared class contradicts the canonical registry;
 *   - an `emitted` row whose emitter module does not import
 *     `registerCondition` (the emitter must register AGAINST the shared
 *     source — same seam pattern as faultsIfc);
 *   - a row whose `closerKind` does not resolve in
 *     `RECORD_KIND_CLOSED_SET` (the closer must be expressible over the
 *     G1 vocabulary even when its transition ships later — `closer: G3`
 *     rows stay pinned at the KIND, c5 MAJOR fix).
 *
 * CLASS↔BOUNDARY correspondence (NDR-q's invariant, §14.12.2):
 *   class A — repairable child damage; the child cannot seal/attest
 *     while open; repair + reverify + `condition-discharge` closes it.
 *     (No canonical G1 condition is class A: the A-kind faults are the
 *     §14.12.2 fault-check kinds carried by fault records, not
 *     canonical conditions — the registry rows below are O and B.)
 *   class B — drain-progressing: the session waits on its own owed
 *     effect/outcome work; the boundary MUST NOT append until it
 *     drains. Boundary: the drain itself.
 *   class O — owner-only: needs a TTY owner act (or the durable
 *     clearing fact) to close; UNCLEAN + needs-owner boundary while
 *     open. Boundary: the owner disposition path (for the stall/hold
 *     rows: the finalization quiescence window).
 */

import { conditionByCode, conditions, type CanonicalCondition, type FaultClass } from "./records.js";

/* ────────────────────────────────────────────────────────────────────────
 * Row type (the inventory contract).
 * ──────────────────────────────────────────────────────────────────────── */

/** How the condition enters the canonical registry:
 *  - `static` : registered at module load by records.ts (every seed).
 *  - `emitted`: owned by an emitter module that ALSO registers it
 *     against the shared source register-if-absent (fold.ts / queue.ts
 *     seams; the emitter constant lives beside the seam). */
export type ConditionEmitter = "static" | "emitted";

/** One inventory row: the machine-readable contract of one canonical
 * condition. */
export interface ConditionInventoryRow {
  /** Canonical condition code — MUST match a `conditions()` entry
   * exactly (the test enforces set equality both directions). */
  readonly code: string;
  /** Fault class — MUST equal the canonical `faultClass` (test). */
  readonly faultClass: FaultClass;
  /** Registration mechanism (see `ConditionEmitter`). */
  readonly emitter: ConditionEmitter;
  /** Module (relative to src/findings/) that owns the condition's
   * OPENING site; for `emitted` rows it is also the module that
   * registers against the shared source (test: imports
   * `registerCondition`). */
  readonly emitterModule: string;
  /** Boundary statement (class-boundary correspondence). */
  readonly boundary: string;
  /** §11.19-style check detecting live instances, or null. NDR-q does
   * NOT demand a check per condition — it demands the mapping be
   * explicit, so "no check" is a recorded null, not an absent row. */
  readonly detectingCheck: string | null;
  /** Modules that read the open-state / class of this condition. */
  readonly consumers: readonly string[];
  /** Record kind whose append closes a live instance, or null when
   * the exit is a drain/derived fact (no record). */
  readonly closerKind: string | null;
  /** Phase the closer TRANSITION ships in when later than G1 (the
   * `closer: G3` row data, c5 MAJOR fix); null when G1 ships it or
   * there is no record closer. */
  readonly closerPhase: string | null;
  /** NDRs pinning this row's contract (prose trace). */
  readonly ndrs: readonly string[];
}

/** Shared boundary text for the nine permanent-refusal conditions
 * (one rule, one boundary — §14.12.2 O row: ANY permanent intake
 * refusal of an `audit-filing`). */
const REFUSAL_BOUNDARY =
  "the filing's own intake path: terminal-by-refusal, the refusal condition closes only via owner filing-drift-resolution (NDR-l taxonomy / NDR-o); never drain-progressing";

const REFUSAL_NDRS = ["NDR-l", "NDR-n", "NDR-o", "NDR-q", "NDR-r"] as const;

function refusalRow(code: string): ConditionInventoryRow {
  return {
    code: `refused:${code}`,
    faultClass: "O",
    emitter: "static",
    emitterModule: "records.ts",
    boundary: REFUSAL_BOUNDARY,
    detectingCheck: null,
    consumers: ["intake.ts", "faults.ts"],
    closerKind: "owner-act",
    closerPhase: null,
    ndrs: REFUSAL_NDRS,
  };
}

/* ────────────────────────────────────────────────────────────────────────
 * The table. Row order follows the canonical registration order of
 * records.ts. The class column is CROSS-CHECKED against the registry
 * by the test — a row that lies about its class is a gate failure,
 * not doc drift.
 * ──────────────────────────────────────────────────────────────────────── */

export const CONDITION_INVENTORY: readonly ConditionInventoryRow[] = [
  // The nine permanent filing-refusal conditions (seed loop over
  // FILING_REFUSAL_CODE_CLOSED_SET in records.ts).
  refusalRow("owner-filing-draft-drift"),
  refusalRow("owner-filing-mapping"),
  refusalRow("correction-bad-target"),
  refusalRow("correction-ambiguity"),
  refusalRow("correction-severity-decrease"),
  refusalRow("correction-route-mismatch"),
  refusalRow("finding-intake-invalid"),
  refusalRow("cure-unknown-act"),
  refusalRow("malformed-input"),
  {
    code: "integrity-fault-open",
    faultClass: "O",
    emitter: "static",
    emitterModule: "faults.ts",
    boundary:
      "owner-filing integrity: the OPEN condition is the owed-owner item (NDR-m), kind-vague across all NDR-h failingCheck kinds; cleared by `filing-integrity-disposition` only",
    detectingCheck: null,
    consumers: ["faults.ts", "intake.ts"],
    closerKind: "filing-integrity-disposition",
    closerPhase: null,
    ndrs: ["NDR-h", "NDR-m", "NDR-q"],
  },
  {
    code: "chain-unclean-retired",
    faultClass: "O",
    emitter: "static",
    emitterModule: "disposition.ts",
    boundary:
      "the r4 chain closure: survivor owner-retired-by-withdrawal; each member takes its OWN disposition route (NDR-p edge (2) strand (a); §14.12.2 withdrawn-survivor row)",
    detectingCheck: null,
    consumers: ["disposition.ts"],
    closerKind: "owner-act",
    closerPhase: null,
    ndrs: ["NDR-n", "NDR-p", "NDR-q"],
  },
  {
    code: "chain-unclean-link-uncheckable",
    faultClass: "O",
    emitter: "static",
    emitterModule: "disposition.ts",
    boundary:
      "the r4 chain closure: owner-authorized member link fails machine-check (vector (d)); minor: owner minor-exception accepted-fix, non-minor: closed-residual (NDR-p edge (2)(b))",
    detectingCheck: null,
    consumers: ["disposition.ts"],
    closerKind: "owner-act",
    closerPhase: null,
    ndrs: ["NDR-p", "NDR-q"],
  },
  {
    code: "residual-inherited",
    faultClass: "O",
    emitter: "static",
    emitterModule: "cure.ts",
    boundary:
      "the residual-cure round: unclean until the NDR-u two-phase cure settles (forward-only, append-only `residual-cure-settlement` clearing evidence — the settlement record named by closerKind IS the clearing evidence)",
    detectingCheck: null,
    consumers: ["cure.ts"],
    closerKind: "residual-cure-settlement",
    closerPhase: null,
    ndrs: ["NDR-q", "NDR-u"],
  },
  {
    code: "cure-locked-pair",
    faultClass: "O",
    emitter: "static",
    emitterModule: "cure.ts",
    boundary:
      "the residual-cure pair identity: a confirmed cure whose commitment can never be satisfied locks the pair; owner `residual-cure-cancel` re-eligibilizes it (NDR-u (4)); regression pin for the c19 F5 class",
    detectingCheck: null,
    consumers: ["cure.ts"],
    // The audit of commit 6323b06 found THIS ROW's closer ref missing:
    // the closer existed (the `residual-cure-cancel` owner act — the op
    // NDR-q requires to release the pair and cure.ts's resubmit path
    // refuses until), but the row declared no closer, and the closer-ref
    // resolution test SKIPPED null-closerKind rows, so nothing caught it
    // for four commits. The closer is the owner-act KIND carrying the
    // `residual-cure-cancel` op (that op is in OWNER_ACT_OPS_CLOSED_SET,
    // not a record kind of its own); the closerPhase is the op's entry
    // date into the ledger's NDR log (2026-11-22, the day after the row
    // was filed — the owner-cancel rule that supplies the closer post-
    // dates the row by design, exactly like the hold row's G3 tag).
    closerKind: "owner-act",
    closerPhase: "2026-11-22",
    ndrs: ["NDR-q", "NDR-u"],
  },
  {
    code: "quiesce-stall",
    faultClass: "O",
    emitter: "emitted",
    emitterModule: "queue.ts",
    boundary:
      "the finalization quiescence window: a drain making no progress for `quiesceWaitMaxMs` CONVERTS the class-B condition to O via the durable, replayed `finalization-wait-anchor` (the anchor timestamp is the fact; the timer re-derives on every replay — never wall-clock-only); the condition closes when the stalled condition drains (no act — the §14.12.2 B-row conversion rule)",
    detectingCheck: null,
    consumers: ["queue.ts", "finalization-driver.ts"],
    closerKind: null,
    closerPhase: null,
    ndrs: ["NDR-m", "NDR-q", "NDR-v"],
  },
  {
    code: "finding-hold",
    faultClass: "O",
    emitter: "emitted",
    emitterModule: "fold.ts",
    boundary:
      "the held finding's own lifecycle: a conforming `finding-hold` owner record keeps the finding OPEN and counts it as a sign-off holder (§14.12.2 rule 3) until the owner `finding-hold-lift` record — the G1 EMITTER seam is real (fold.ts registers/returns the condition against the shared source); the sign-off-counting semantics and the lift CLOSER TRANSITION land with G3",
    detectingCheck: null,
    consumers: ["fold.ts"],
    closerKind: "finding-hold-lift",
    closerPhase: "G3",
    ndrs: ["NDR-q"],
  },
  {
    code: "correction-lineage-cycle",
    faultClass: "O",
    emitter: "static",
    emitterModule: "faults.ts",
    boundary:
      "the correction/duplicate lineage fold: a repeat visit ⇒ NO effective tip ⇒ chain UNCLEAN + needs-owner naming the lineage (NDR-n step 4 / visit-once); the exit is owner `lineage-edge-retire` against an edge in the DETECTED cycle (forward-only); a MIXED-kind or PURE duplicate/superseded cycle on an intake-FAILED prefix has NO exit by design (v35 cycle-15 V15-1)",
    detectingCheck: null,
    consumers: ["faults.ts"],
    closerKind: "owner-act",
    closerPhase: null,
    ndrs: ["NDR-n", "NDR-q"],
  },
  {
    code: "norm-unpinned",
    faultClass: "O",
    emitter: "static",
    emitterModule: "records.ts",
    boundary:
      "G2 intake gate (§14.11.4, O-G2-6): a code-fix finding citing a norm with no matching dispatch pin is refused at intake (journaled decision, never an audit-filing-intake-refusal); identity is never resolved against head state. Clears when the finding is re-filed under a dispatch carrying the pin — the closer is the norm-transition act that ratifies the pinned norm (no record owed by the refused finding itself)",
    detectingCheck: null,
    consumers: ["norms.ts", "intake.ts"],
    closerKind: "norm-transition",
    closerPhase: null,
    ndrs: ["NDR-q"],
  },
  {
    code: "norm-ambiguous",
    faultClass: "O",
    emitter: "static",
    emitterModule: "records.ts",
    boundary:
      "G2 intake gate (§14.11.2 current-norm selection): more than one non-superseded pinned norm matches the cited locant — refused at intake, identity never guessed. Clears when all but one matching norm leave the pinned set non-superseded via their norm-transition records",
    detectingCheck: null,
    consumers: ["norms.ts", "intake.ts"],
    closerKind: "norm-transition",
    closerPhase: null,
    ndrs: ["NDR-q"],
  },
  {
    code: "norm-not-ratified",
    faultClass: "O",
    emitter: "static",
    emitterModule: "records.ts",
    boundary:
      "G2 intake gate (§14.11.4): the pinned norm is not ratified in the pin snapshot — refused at intake and the supervisor files its own human-review carrying the original findingRef. Clears when the norm's norm-transition to ratified lands (a NEW dispatch then pins the ratified revision)",
    detectingCheck: null,
    consumers: ["norms.ts", "intake.ts"],
    closerKind: "norm-transition",
    closerPhase: null,
    ndrs: ["NDR-q"],
  },
  {
    code: "readjudication-owed",
    faultClass: "B",
    emitter: "static",
    emitterModule: "faults.ts",
    boundary:
      "the withdrawal→re-adjudication serialization: an intake-refusal fault withdrawn with no re-adjudication outcome record yet — drain-progressing (the boundary holds) until the outcome record lands (NDR-i serialized unit; §14.12.2 B row v13 R5-C7-1 exception)",
    detectingCheck: null,
    consumers: ["faults.ts"],
    closerKind: "audit-filing-readjudication-outcome",
    closerPhase: null,
    ndrs: ["NDR-i", "NDR-k", "NDR-l", "NDR-q"],
  },
  {
    code: "effect-owed",
    faultClass: "B",
    emitter: "static",
    emitterModule: "queue.ts",
    boundary:
      "the drain's effect completion (P3): a drained owner-act with an outstanding effect (effectRecordIds not all present in the log, c8-B1) — drain-progressing until every effect record exists, EXCLUDING the NDR-v/NDR-l exclusion set (terminal-by-refusal / damage / cancellation, unsettled residual-cure); the closer is the owed effect records themselves (no act — the §14.12.2 effect-owed carve-out: the effect record's arrival is the closer, not an owner record, so no single record kind names it)",
    detectingCheck: null,
    consumers: ["queue.ts"],
    // Step-9 audit F1 fold: the no-act-closer test demands a null-
    // closer row DOCUMENT its closer-less closing in the boundary (the
    // schema's effect-owed carve-out sentence, added above).
    closerKind: null,
    closerPhase: null,
    ndrs: ["NDR-l", "NDR-q", "NDR-v"],
  },
] as const;

/* ────────────────────────────────────────────────────────────────────────
 * Accessors (inventory is data, not a side effect; nothing here
 * registers — emitters own their registration seams).
 * ──────────────────────────────────────────────────────────────────────── */

/** All inventory rows, in canonical registration order. */
export function allConditionInventoryRows(): readonly ConditionInventoryRow[] {
  return CONDITION_INVENTORY;
}

/** Row lookup by canonical code (null when off-list — the inventory
 * is closed and an off-list code is a caller bug). */
export function conditionInventoryRow(
  code: string,
): ConditionInventoryRow | null {
  for (const row of CONDITION_INVENTORY) {
    if (row.code === code) return row;
  }
  return null;
}

/** The inventory's codes, in row order (kept in sync with
 * `conditions()` by the totality test — NOT derived from it, so the
 * two-direction check has teeth). */
export function conditionInventoryCodes(): readonly string[] {
  return CONDITION_INVENTORY.map((row) => row.code);
}

/** The canonical registry entries (the SINGLE SHARED SOURCE from
 * records.ts), re-exported so the mapping's "inventory IMPORTS the
 * list" clause is checkable at this module's import edge. */
export function canonicalConditions(): readonly CanonicalCondition[] {
  return conditions();
}
