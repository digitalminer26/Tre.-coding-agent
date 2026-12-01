/**
 * G1 step 4 — `disposition.ts`: `audit-finding-update` intake legality
 * (g1-implementation-mapping step 4: NDR-b / NDR-p / NDR-s, plus the
 * NDR-t(3) closed-record route rule).
 *
 * Canonical rule sources (docs/11 §14.10.0 register — the register
 * governs; this module ENFORCES, it restates nothing new):
 *  - NDR-b  accepted-fix evidence rule; the minor owner exception is
 *           the ONLY null-`reproRunRef` route; `repro.kind:"none"`
 *           reaches accepted-fix only via the exception; chain-member
 *           discharge lives in `fold.ts#chainMemberDischarge` (step 3)
 *           and is NOT re-implemented here.
 *  - NDR-p  reopening edges: exactly two, jointly exhaustive; every
 *           other transition over ANY closed state is invalid.
 *  - NDR-s  refutation evidence: closed three-value result semantics;
 *           `not-reproduced` on the PRE-FIX BASELINE with
 *           `executedArtifactDigest == baseline`; a run on the fixed
 *           tree is REFUTATION-INVALID; the narrow no-cross-lineage
 *           clause (a refuted run's evidence never discharges a
 *           DUPLICATE OF A CORRECTED CLAIM — v27 R5-C19-3; NOT a
 *           blanket ban on all cross-lineage discharge).
 *  - NDR-t(3) closed vocabularies applied to updates: a closed record
 *           is untouchable except via NDR-p's two named edges; the
 *           supersedes-target validity rule (strictly-backward,
 *           existing-finding, `supersede-bad-target`).
 *
 * Scope boundary (deliberate, so no rule is over-claimed here):
 *  - CURRENT CLOSURE is fold-derived (log order, S5 single-writer);
 *    callers hand this module the prefix view — this module never
 *    re-scans a log and never MUTATES state.
 *  - The accepted-fix candidate-artifact tie (r4: `executedArtifactDigest`
 *    equals the accepted candidate's sha or a proven ancestor) needs the
 *    git ancestry witness owned by NDR-u/step 8; it is an INPUT fact
 *    here via `PrefixView.acceptedCandidateArtifactBound`, never
 *    re-derived (ground rule: external observation inputs declare
 *    their durable witness). FAIL-CLOSED: an unresolvable/absent
 *    witness is `false` (`accepted-fix-artifact-unbound`), never a
 *    silent pass.
 *  - The NDR-p edge (2) strand citations are likewise INPUT facts via
 *    `PrefixView.strandProofOf` (the caller resolves the two strand
 *    citations from durable records — NDR-q inventory: both citations
 *    live in the update's authority chain); `null` = no live strand,
 *    fail closed (`edge2-no-strand-proof`). The RE-DERIVATION here is
 *    identity-bound (cycle-1 terra F1/F2/F3): the edge is carried
 *    ONLY by an owner finding-disposition ACT resolving from the
 *    update's authority whose payload names this finding+transition;
 *    BOTH strands bind the cited survivor to the MEMBER: it must be
 *    the member's own effective survivor per the visit-once walk of
 *    `ownEffectiveSurvivor` (NDR-n step 2, cycle-2 terra F1/F2);
 *    strand (a)'s withdrawal disposition must bind (via its fault) to
 *    the SURVIVOR's own damaged filing act; strand (b)'s cited run
 *    must back the survivor's CURRENT `rejected-refuted` closure. No
 *    new wire fields are invented for these bindings — every hop is
 *    resolved from records this module already knows (§14.10.3 record
 *    shapes) through fail-closed `PrefixView` lookups.
 *  - Refusal codes returned here are DISPOSITION-SIDE diagnostics
 *    (declarative strings like `supersede-bad-target` per the v35
 *    cycle-4 closed-set precedent: NO TS wire enum, the nine-code
 *    `FILING_REFUSAL_CODE_CLOSED_SET` governs owner-filing intake only).
 */
import type {
  AuditFinding,
  AuditFindingUpdate,
  OwnerAct,
  ReproRun,
  UpdateTo,
} from "./records.js";
import { isUpdateShapeValid } from "./records.js";
import { reproDigestOf } from "./fold.js";

/* ================= prefix view (caller-resolved facts) ============== */

/**
 * The read-only prefix view a disposition adjudication consumes. Every
 * member is a pure lookup over the durable prefix (the caller folds it;
 * NDR-f replay) — no member mutates, no member touches the filesystem.
 * An unresolvable id returns null: fail-closed at the call site, never
 * a guessed resolution. All methods describe the SAME immutable prefix:
 * lookup records have the requested identity and were admitted in that
 * prefix; closureOf and closureUpdateOf agree on the actual latest update
 * and its findingId, not merely its `to`. Indexes are complete and contain
 * no duplicate or foreign records. Witnesses describe that prefix and the
 * exact arguments supplied; placement does not imply authorship. Append
 * order and retirement are evaluated at that prefix, not a later boundary.
 * findOwnerDispositionAct resolves exactly update.authority through
 * findOwnerAct, returning it only for finding-disposition (never a different
 * latest act). Durable act validation including digest/channel is upstream.
 */
export interface PrefixView {
  /** the `audit-finding` record for an id, null if absent */
  findFinding(id: string): AuditFinding | null;
  /** the finding's CURRENT closure from log order (null = open) */
  closureOf(id: string): UpdateTo | null;
  /** the `repro-run` record for an id, null if absent */
  findRun(id: string): ReproRun | null;
  /** the owner-act record for an id, null if absent (any op) */
  findOwnerAct(id: string): OwnerAct | null;
  /** the `filing-integrity-disposition` fact for
   * NDR-p edge (2) strand (a): retired-by-withdrawal evidence, null
   * if absent. The FULL identity triple (§14.10.3 record shape —
   * G1 step-4 cycle-1 terra F1: the outcome string alone let an
   * UNRELATED withdrawn disposition carry the edge) is re-derived
   * against the survivor here: `faultId` → the fault record, whose
   * damaged `actId` must be the filing act that produced the
   * survivor. */
  findIntegrityDisposition(
    id: string,
  ): { outcome: "refiled" | "withdrawn"; faultId: string; actId: string } | null;
  /** the `owner-filing-integrity-fault` record for an id, null if
   * absent — the strand-(a) binding hop disposition→fault (cycle-1
   * terra F1); only the damaged `actId` is consumed here */
  findIntegrityFault(id: string): { actId: string } | null;
  /** the filing ACT id that produced a finding. CONTRACT (cycle-2
   * terra F4 — pinned to the §14.10.1 entry-mode table, the single
   * normative statement): owner-act mode ⇒ its `ownerActRef`;
   * auditor-intake and supervisor-derived findings have NO owner
   * filing act ⇒ MUST return null (`filingActIdFromFinding` is the
   * record-derived reference implementation — an implementation may
   * only AGREE with it, never manufacture an association the
   * records do not carry, e.g. answering for an intake-origin
   * finding). NULL elsewhere = unresolvable — strand (a) FAILS
   * CLOSED (cycle-1 terra F1: the disposition's fault must name the
   * survivor's OWN damaged filing act, not any withdrawn
   * disposition's). */
  filingActIdOf(finding: AuditFinding): string | null;
  /** the update record that CURRENTLY closed a finding. CONTRACT
   * (cycle-2 terra F5 — the open-vs-unresolvable conformance this
   * module DEPENDS on and CHECKS): the record when the finding is
   * CLOSED; `null` EXACTLY when the finding is OPEN. A null for a
   * finding whose `closureOf` says closed (or a record whose `to`
   * contradicts `closureOf`) is an inconsistent view —
   * `ownEffectiveSurvivor` treats it as an UNRESOLVABLE REQUIRED
   * closer and fails closed (`null`), never as open — AND the
   * CONVERSE (a record on a finding `closureOf` says open) fails the
   * walk closed too (terra F5 cycle 3: the gate compares record and
   * declaration at every hop, in both directions). Cycle-1 terra
   * F2: the edge-(2) survivor must be the target's OWN effective
   * link (via `ownEffectiveSurvivor`), the member's OWN link must be
   * owner-authorized for strand (b) (cycle-2 terra F2 — NDR-n step
   * 2: intermediate hops are judged by THEIR OWN links, never
   * aggregated), and strand (b)'s cited run must be the run backing
   * the survivor's CURRENT `rejected-refuted` closure. */
  closureUpdateOf(findingId: string): AuditFindingUpdate | null;
  /** the findings whose `correctionOf` names `targetId` (the
   * correction-SUCCESSOR lookup the NDR-n total fold needs —
   * cycle-2 terra F1: a live corrector of a refuted member IS the
   * effective survivor). Linearity (step 1) admits AT MOST ONE live
   * correction per target; an implementation returns every successor
   * it holds (two ⇒ the fold sees the `correction-ambiguity` case
   * and fails closed). Retired edges (v35 `lineage-edge-retire`)
   * MUST still be returned — the fold consults
   * `isCorrectionEdgeRetired` per successor, so retirement stays a
   * fold-level exclusion, not a lookup omission. Empty array = none. */
  correctorsOf(targetId: string): readonly AuditFinding[];
  /** true iff the finding's OWN `correctionOf` edge is retired by a
   * durable `lineage-edge-retire` act (v35 D2(i): forward-only
   * exclusion of the retired edge from fold-level traversal — walks
   * included; §14.10.3). False = edge live (default). */
  isCorrectionEdgeRetired(correctorId: string): boolean;
  /** The latest owner-authored disposition act canonicalized for the
   * update's finding prefix (undefined when none) — the anchor the
   * owner-route walks and the per-member own-link verdicts resolve
   * against (F2: each member is judged by its OWN link, never an
   * aggregate across the walk). */
  findOwnerDispositionAct(update: AuditFindingUpdate): OwnerAct<"finding-disposition"> | undefined;
  /** the refutation PRE-FIX BASELINE for a finding: the round
   * manifest's `targetDigest` for the finding's cycle where one
   * exists, else the episode policy `baseCommit` (NDR-s / §14.10.2).
   * Null = unresolvable → refutation fails closed. */
  baselineOf(finding: AuditFinding): string | null;
  /** true iff record `beforeId` (an `audit-finding`) appears STRICTLY
   * BEFORE record `afterId` in append order (supersedes-target
   * validity, §14.10.2 v35 cycle-10 fold) */
  precedesStrict(beforeId: string, afterId: string): boolean;
  /** caller-computed §14.12.2 r4 chain-closure evaluation for the
   * finding: true iff it CURRENTLY fires UNCLEAN + needs-owner (the
   * NDR-p edge (2) precondition — this module consumes the verdict,
   * it does not re-evaluate the chain) */
  r4ChainUncleanNeedsOwner(findingId: string): boolean;
  /** Caller-resolved r4 candidate-artifact tie for an accepted-fix's
   * repro run (the git ancestry walk is NDR-u/step 8's): TRUE iff the
   * run's artifact is the accepted candidate's sha or a proven
   * ancestor of it. FALSE = unbound/unverifiable — the tie FAILS
   * CLOSED (`accepted-fix-artifact-unbound`), never silently passes
   * (input fact, never re-derived here). */
  acceptedCandidateArtifactBound(finding: AuditFinding, run: ReproRun): boolean;
  /** Caller-resolved NDR-p edge (2) strand proof: the caller resolves
   * the two strand citations from DURABLE records (NDR-q inventory —
   * both citations live in the update's authority chain) and hands
   * the proof here for re-derivation. `null` = no live strand of
   * either kind — edge (2) FAILS CLOSED (`edge2-no-strand-proof`). */
  strandProofOf(update: AuditFindingUpdate, finding: AuditFinding): Edge2StrandProof | null;
  /** Terra F5 (round 2, cycle 3): authority-chain PLACEMENT of a
   * strand proof. The proof object handed to this module is only
   * valid evidence if the view can place it — the cited disposition
   * record / refutation run must live in the update's authority chain
   * (a trusted caller attests placement; no proof authorship is required;
   * this module never re-walks the chain). FALSE = unplaced: the
   * proof never reaches the strand obligations
   * (`edge2-strand-proof-unplaced`). */
  strandProofPlacementOk(update: AuditFindingUpdate, proof: Edge2StrandProof): boolean;
}

/* ================= refusal codes (disposition-side) ================= */

export type DispositionRefusal =
  | "already-closed" // general intake rule: no named edge covers this
  | "target-not-found" // update names no `audit-finding` in the prefix (no-op rejection — NOT a closure claim)
  | "edge1-bad-closure" // minor exception target not rejected-duplicate/superseded
  | "edge1-not-minor"
  | "edge1-not-owner"
  | "edge1-act-unresolved" // authority names no owner-act (not act-bound)
  | "edge1-act-payload-mismatch"
  | "edge1-reason-missing" // echoed reason REQUIRED non-empty
  | "edge1-reason-mismatch" // == disposition-reason-mismatch (§14.10.2)
  | "edge2-not-owner" // closed-residual over a closed target, by the orchestrator
  | "edge2-bad-closure" // strand cure over a closure other than rejected-duplicate/superseded
  | "edge2-no-strand-proof" // no live strand of either kind (fail closed)
  | "edge2-strand-proof-unplaced" // terra F5: view's placement witness false — the proof is not carried by the update's authority chain (NDR-q: "both citations in the update's authority")
  | "disposition-act-unresolved" // open-target owner route: authority names no owner finding-disposition act (round-3 F6)
  | "disposition-act-payload-mismatch" // act names a different finding, transition, or repro run
  | "disposition-reason-mismatch" // update.reason != act payload.reason (§14.10.3 canonical code; every owner route but edge (1), which pins its own codes)
  | "disposition-from-status-mismatch" // act payload.fromStatus != the finding's current state (§14.10.3 closed payload; round-3 F6)
  | "edge2-chain-not-unclean" // r4 evaluation does not currently fire UNCLEAN+needs-owner
  | "edge2-strand-a-unresolved" // withdrawal disposition record absent / wrong outcome / not bound to the survivor's own damaged filing act / survivor not the member's own effective survivor (terra F1/F1c)
  | "edge2-strand-b-bad-survivor" // survivor not rejected-refuted-closed / not the member's own effective survivor / chain not owner-authorized (terra F2)
  | "edge2-strand-b-refutation-invalid" // survivor's refutation fails NDR-s re-derivation
  | "edge2-strandb-run-closure-mismatch" // cited run is not the run backing the survivor's CURRENT rejected-refuted closure (terra F2)
  | "edge2-act-unresolved" // closed-residual authority names no owner finding-disposition act (cycle-1 terra F3)
  | "edge2-act-payload-mismatch" // act resolves but payload names another finding/transition (terra F3)
  | "edge2-strand-b-minor-takes-edge1" // non-minor required (minor case keeps edge 1)
  | "accepted-fix-shape" // severity ≠ minor with null reproRunRef
  | "accepted-fix-none-needs-exception" // kind:none accepted-fix outside the exception
  | "accepted-fix-run-unresolved"
  | "accepted-fix-run-wrong-finding"
  | "accepted-fix-run-digest-mismatch" // reproDigest(run) != reproDigest(F)
  | "accepted-fix-run-not-green" // accepted-fix NEVER consumes red/not-reproduced
  | "accepted-fix-artifact-unbound" // caller-supplied candidate tie false
  | "refuted-shape" // rejected-refuted with null reproRunRef (shape floor)
  | "refuted-run-unresolved"
  | "refuted-run-wrong-finding"
  | "refuted-run-not-not-reproduced" // NEVER consumes green/red
  | "refuted-run-baseline-mismatch" // REFUTATION-INVALID: run not on the pre-fix baseline
  | "refuted-run-digest-mismatch"
  | "refuted-baseline-unresolvable"
  | "residual-authority-missing" // closed-residual with no authority (§14.10.2)
  | "supersede-bad-target"; // declarative diagnostic (§14.10.2)

export type UpdateVerdict =
  | { ok: true; reopened: false }
  | { ok: true; reopened: true; edge: 1 | 2 }
  | { ok: false; refusal: DispositionRefusal };

/* ================= NDR-b — accepted-fix evidence ==================== */

/**
 * Ordinary green-run validation for an accepted-fix's NON-NULL
 * `reproRunRef` (NDR-b: "a non-null reference must pass ordinary
 * green-run validation regardless of owner reason"): the run resolves
 * in-log, names THIS finding, re-digests to `reproDigest(F)` (one
 * operation, every site — `fold.ts#reproDigestOf`), and its result is
 * `green` (accepted-fix NEVER consumes `red`/`not-reproduced`,
 * NDR-s). `candidateArtifactBound` is the r4 candidate-artifact tie
 * as a caller-resolved witness fact (the git walk is step 8's): when
 * the optional explicit arg is supplied it IS the witness (true
 * passes, false refuses); when undefined the tie is consulted from
 * the view (`PrefixView.acceptedCandidateArtifactBound`) — a false or
 * unresolvable witness refuses `accepted-fix-artifact-unbound`
 * (FAIL CLOSED; the tie is never silently assumed, never silently
 * skipped).
 */
export function greenRunOk(
  view: PrefixView,
  finding: AuditFinding,
  runRef: string,
  candidateArtifactBound?: boolean,
): { ok: true } | { ok: false; refusal: DispositionRefusal } {
  const run = view.findRun(runRef);
  if (run === null) return { ok: false, refusal: "accepted-fix-run-unresolved" };
  if (run.findingId !== finding.id) return { ok: false, refusal: "accepted-fix-run-wrong-finding" };
  if (run.reproDigest !== reproDigestOf(finding.repro)) {
    return { ok: false, refusal: "accepted-fix-run-digest-mismatch" };
  }
  if (run.result !== "green") return { ok: false, refusal: "accepted-fix-run-not-green" };
  // C1-F1: fail CLOSED on the artifact tie — an absent explicit arg
  // consults the view (the caller-resolved input fact); any
  // resolved-false (unbound/unverifiable) refuses.
  const artifactBound =
    candidateArtifactBound === undefined
      ? view.acceptedCandidateArtifactBound(finding, run)
      : candidateArtifactBound;
  if (artifactBound === false) {
    return { ok: false, refusal: "accepted-fix-artifact-unbound" };
  }
  return { ok: true };
}

/** The owner finding-disposition ACT behind an owner update (act-bound
 * authority): resolves, op `finding-disposition`, payload names this
 * finding, transition and repro run. The refusal codes are supplied per
 * route (edge (1) and edge (2) name their own codes). */
function ownerDispositionActOk(
  view: PrefixView,
  update: AuditFindingUpdate,
  findingId: string,
  toStatus: UpdateTo,
  refusals: { unresolved: DispositionRefusal; mismatch: DispositionRefusal },
): { ok: true; act: OwnerAct } | { ok: false; refusal: DispositionRefusal } {
  if (update.authority === null) return { ok: false, refusal: refusals.unresolved };
  const act = view.findOwnerAct(update.authority);
  if (act === null || act.op !== "finding-disposition") {
    return { ok: false, refusal: refusals.unresolved };
  }
  const p = act.payload as { findingId?: string; toStatus?: string; reproRunRef?: string | null };
  // The owner authorizes the referenced run as well as the transition:
  // a different update reference cannot be substituted after confirmation.
  if (p.findingId !== findingId || p.toStatus !== toStatus || p.reproRunRef !== update.reproRunRef) {
    return { ok: false, refusal: refusals.mismatch };
  }
  return { ok: true, act };
}

/**
 * `PrefixView.filingActIdOf`'s §14.10.1 entry-mode contract made
 * executable (cycle-2 terra F4): owner-act mode findings carry their
 * `ownerActRef`; auditor-intake and supervisor-derived findings have
 * NO owner filing act. Implementations may only AGREE with this
 * reference (never manufacture an association the records do not
 * carry) — a view that answers for an intake-origin finding fails
 * the pinned conformance test.
 */
export function filingActIdFromFinding(finding: AuditFinding): string | null {
  return finding.origin === "owner" && finding.originRef === null
    ? finding.ownerActRef
    : null;
}

/**
 * The member's OWN effective survivor (NDR-n step 2 closure): walk
 * the `supersedes` chain from `findingId`, visiting each id at most
 * once (a revisited id = a cycle → fail closed, `null`), following
 * the CURRENT closer (`closureUpdateOf`) of each link. ROUND-3 F1
 * fold (NDR-n step 2 link effectivization over BOTH edge kinds): at
 * every node the walk reaches, a LIVE correction successor replaces
 * that node; traversal continues to a fixed point across both edge kinds
 * (raw intermediate links are REPLACED, not composed):
 *  - a node closed `rejected-refuted` with live correctors:
 *    linearity (step 1) admits AT MOST ONE live correction per
 *    target — zero ⇒ the walk continues along the closer's
 *    `supersedes`; exactly one (its `correctionOf` edge unretired,
 *    including a refuted intermediate) ⇒ traverse it toward the live
 *    tip or tip-most refuted member; two-or-more unretired successors ⇒ the
 *    `correction-ambiguity` case — no effective survivor, fail
 *    closed (`null`). Retired edges (v35 `lineage-edge-retire`) are
 *    excluded from the live set (D2(i): forward-only exclusion from
 *    fold-level traversal — walks included) but still COUNT toward
 *    ambiguity detection only while unretired.
 *  - correction edges into any other closure are step-(1) intake-
 *    invalid (`correction-bad-target`); the walk does not re-adjudicate
 *    them, it simply never follows one.
 * `null` when the chain dead-ends (no closer on a CLOSED node or a
 * record contradicting the declaration) or cycles.
 * `ownLinkOwnerAuthorized` (ROUND-3 F2 fold): a verdict on the START
 * member's OWN link ONLY — the record that currently closed the
 * start finding, false when its `dispositionBy !== "owner"` or the
 * start is open. Intermediate hops are judged by THEIR OWN links
 * (NDR-n step 2), NEVER aggregated into the member's verdict
 * (cycle-2 terra F2's all-hops aggregation was the divergence the
 * round-3 audit named against NDR-n step 2 lines 2051–2055 and
 * NDR-p's "the member's own link is owner-authorized").
 */
export function ownEffectiveSurvivor(
  view: PrefixView,
  findingId: string,
): { survivorId: string; ownLinkOwnerAuthorized: boolean } | null {
  const visited = new Set<string>([findingId]);
  let current = findingId;
  let ownLinkOwner = false;
  let firstHop = true;
  for (;;) {
    const closer = view.closureUpdateOf(current);
    // terra F5 (cycle 3): the documented `closureUpdateOf`
    // conformance gate — the record exists EXACTLY when the finding
    // is closed and its `to` must equal the declared closure. A
    // closed-declared finding with no record (or a record
    // contradicting `closureOf`, or a record on an open finding) is
    // an inconsistent view: UNRESOLVABLE required closer → fail
    // closed, NEVER treated as open.
    const declared = view.closureOf(current);
    if (closer === null ? declared !== null : closer.to !== declared) {
      return null;
    }
    // The member's OWN-link verdict (F2): the record that closed the
    // START finding, judged alone.
    if (firstHop) {
      ownLinkOwner = closer !== null && closer.dispositionBy === "owner";
      firstHop = false;
    }
    // NDR-n step 2: replace a refuted node with its live corrector,
    // then continue the visit-once walk through the corrector's own link.
    if (declared === "rejected-refuted") {
      const live = view
        .correctorsOf(current)
        .filter((c) => !view.isCorrectionEdgeRetired(c.id));
      if (live.length > 1) return null; // `correction-ambiguity` → fail closed
      if (live.length === 1) {
        const corrector: AuditFinding | undefined = live[0];
        // Refuted intermediate correctors remain lineage members: their
        // successors may be live, and otherwise the last refuted member
        // is the tip-most survivor of the no-live-tip branch.
        if (corrector !== undefined) {
          if (visited.has(corrector.id)) return null;
          visited.add(corrector.id);
          current = corrector.id;
          continue;
        }
      }
    }
    // Open, or a closer with no backward link: the walk ends HERE —
    // `current` is the effective survivor.
    if (closer === null || closer.supersedes === null) {
      return { survivorId: current, ownLinkOwnerAuthorized: ownLinkOwner };
    }
    // ROUND-3 F1 (second half): `supersedes` is a DUPLICATION link —
    // only a `rejected-duplicate`/`superseded` closer legitimately
    // carries it. A closer of another kind naming a backward link is
    // an illegitimate chain hop (the record contradicts its own
    // closure kind): fail closed, never follow it.
    if (declared !== "rejected-duplicate" && declared !== "superseded") {
      return null;
    }
    if (visited.has(closer.supersedes)) return null; // CYCLE → fail closed
    visited.add(closer.supersedes);
    current = closer.supersedes;
  }
}

/**
 * NDR-b accepted-fix predicate (open-target route). Returns:
 *  - `{ exception: true }` when the transition IS the minor owner
 *    exception (severity minor + owner act + echoed non-empty reason +
 *    `reproRunRef == null`) — run absence excused, nothing else is;
 *  - `{ exception: false }` for a regular accepted-fix whose run
 *    passed ordinary green validation;
 *  - a refusal otherwise. A `kind:"none"` finding reaches accepted-fix
 *    ONLY via the exception (NDR-b; the intake floor in `records.ts`
 *    already refused non-minor none filings).
 */
export function acceptedFixOk(
  view: PrefixView,
  finding: AuditFinding,
  update: AuditFindingUpdate,
  candidateArtifactBound?: boolean,
): { ok: true; exception: boolean } | { ok: false; refusal: DispositionRefusal } {
  if (update.to !== "accepted-fix") return { ok: false, refusal: "accepted-fix-shape" };

  // The exception route: all four IN-RECORD + ACT conditions.
  const exceptionCandidate =
    finding.severity === "minor" &&
    update.dispositionBy === "owner" &&
    update.reproRunRef === null;
  if (exceptionCandidate) {
    const actRes = ownerDispositionActOk(view, update, finding.id, "accepted-fix", {
      unresolved: "edge1-act-unresolved",
      mismatch: "edge1-act-payload-mismatch",
    });
    if (!actRes.ok) return { ok: false, refusal: actRes.refusal };
    const reason = (actRes.act.payload as { reason: string | null }).reason;
    if (reason === null || reason === "") return { ok: false, refusal: "edge1-reason-missing" };
    if (update.reason !== reason) return { ok: false, refusal: "edge1-reason-mismatch" };
    return { ok: true, exception: true };
  }

  // Past the exception route, a null `reproRunRef` has no admissible
  // shape: the exception is the ONLY null-ref route to accepted-fix,
  // so a null ref outside it refuses at the shape floor. (For a
  // non-null ref, the run must pass ORDINARY green validation — the
  // exception excuses the ABSENCE of a run, never a bad one,
  // regardless of owner reason.)
  if (update.reproRunRef === null) {
    return { ok: false, refusal: "accepted-fix-shape" };
  }
  if (finding.repro.kind === "none") {
    // kind:none reaches accepted-fix ONLY via the exception (which
    // requires the null ref) — with a non-null ref there is no green
    // definition to bind, and inventing one is forbidden.
    return { ok: false, refusal: "accepted-fix-none-needs-exception" };
  }
  const runRes = greenRunOk(view, finding, update.reproRunRef, candidateArtifactBound);
  if (!runRes.ok) return { ok: false, refusal: runRes.refusal };
  return { ok: true, exception: false };
}

/* ================= NDR-s — refutation evidence ====================== */

export type RefutationInvalid =
  | "run-unresolved"
  | "run-wrong-finding"
  | "run-not-not-reproduced" // NEVER consumes green/red
  | "run-baseline-mismatch" // ran on a tree that is not the pre-fix baseline
  | "run-digest-mismatch"
  | "baseline-unresolvable";

/**
 * NDR-s: what counts as a REFUTING run. The run's `result` must be
 * `not-reproduced`, its `executedArtifactDigest` must EQUAL the
 * finding's pre-fix baseline (round manifest `targetDigest` for the
 * finding's cycle, else episode policy `baseCommit`), it must name
 * this finding and re-digest to `reproDigest(F)`. A run on a tree
 * already containing the fix tests the fix, NOT the claim:
 * REFUTATION-INVALID. A run that did not complete is NO RECORD (the
 * unresolved case below stands in for "absent = no evidence").
 * Owner-grade bar: this predicate does NOT inspect `run.runner` — the
 * owner-grade qualification is INHERITED from the intake-closed
 * runner vocabulary (§14.12.4: `REPRO_RUNNER_CLOSED_SET` — every
 * wire-valid `repro-run` is supervisor-authored, owner-grade), so no
 * wire-valid non-owner-grade run exists for this predicate to
 * screen. Re-checking `runner` here would invent a constraint the
 * register does not state (supervisor adjudication, G1 step-4 cycle
 * 1 F6).
 */
export function refutationOk(
  view: PrefixView,
  finding: AuditFinding,
  runRef: string | null,
): { ok: true; run: ReproRun } | { ok: false; reason: RefutationInvalid } {
  if (runRef === null) return { ok: false, reason: "run-unresolved" };
  const run = view.findRun(runRef);
  if (run === null) return { ok: false, reason: "run-unresolved" };
  if (run.findingId !== finding.id) return { ok: false, reason: "run-wrong-finding" };
  if (run.result !== "not-reproduced") return { ok: false, reason: "run-not-not-reproduced" };
  const baseline = view.baselineOf(finding);
  if (baseline === null) return { ok: false, reason: "baseline-unresolvable" };
  if (run.executedArtifactDigest !== baseline) {
    return { ok: false, reason: "run-baseline-mismatch" };
  }
  if (run.reproDigest !== reproDigestOf(finding.repro)) {
    return { ok: false, reason: "run-digest-mismatch" };
  }
  return { ok: true, run };
}

/**
 * NDR-s no-cross-lineage clause (OWNED HERE, v27 R5-C19-3 — the
 * register's clause is NARROW: a REFUTED RUN's evidence never
 * discharges a DUPLICATE OF A CORRECTED CLAIM; it is NOT a blanket ban
 * on all cross-lineage discharge). Returns FALSE only when the
 * discharge would ride a refuted run's evidence against a duplicate
 * whose claim is a CORRECTED claim (the lineage has a live corrected
 * member: the refuted member was corrected, the corrected claim is
 * live). A cross-lineage discharge the register does NOT name (e.g.
 * the NDR-n no-live-tip digest-match against the tip-most member) is
 * asserted NOT refused — the pin against over-implementation.
 *
 * CONSUMER OBLIGATION (G1 step-4 cycle-1 F3 adjudication — the
 * minimal honest fold; NO wire fields are invented): this predicate
 * is the ONLY enforcement site — it is enforced at EVERY discharge
 * door that assembles its three operands (cycle-2 terra F5 wording
 * fold: `reopenEdgesOk` does NOT call it — a strand-(b) reopening
 * appends a residual, it never discharges refuted evidence, so the
 * reopening door is outside this clause's scope by construction).
 * The fold's `resolveNoLiveTip` site is the other place its three
 * operands would be assembled (see the matching note at
 * `fold.ts#resolveNoLiveTip`). That site CANNOT
 * supply `duplicateOfCorrectedClaim` truthfully today — a lineage
 * with a live corrector never reaches the refuted-survivor gate (the
 * walk continues to the corrector: `refutedSurvivor: false`), and a
 * survivor reached through `corrects` is by definition NOT tip-most
 * (`correctionViewMissing`/cycle flags). So at the admissible gate
 * the corrected-claim operand is false-by-proof, and wiring the
 * predicate there would consume a constant. The pin test
 * `C1-F11` asserts exactly this structural fact; step 8/9 consumers
 * that DO observe the live-correction view must call this predicate
 * before riding a refuted survivor's evidence.
 */
export function refutedEvidenceDischargeOk(in_: {
  /** the survivor the duplicate resolves to (per NDR-n) */
  survivorClosedRejectedRefuted: boolean;
  /** the survivor's refutation is the discharge evidence */
  dischargeRidesSurvivorRefutation: boolean;
  /** the named member has a live CORRECTED successor (correctionOf
   * chain member still open / non-refuted-closed) and the duplicate
   * is a duplicate OF THAT corrected claim */
  duplicateOfCorrectedClaim: boolean;
}): boolean {
  if (
    in_.survivorClosedRejectedRefuted &&
    in_.dischargeRidesSurvivorRefutation &&
    in_.duplicateOfCorrectedClaim
  ) {
    return false;
  }
  return true;
}

/* ================= NDR-p — the two reopening edges ================== */

/** ROUND-3 F5 fold: the round-2 author-role check was an INVENTED
 * constraint (no NDR text speaks of the proof's author — NDR-q
 * 2209–2229 speaks only of placement "in the update's authority"),
 * so `provenance` is STRUCTURAL sugar only: the field may ride on a
 * proof but carries no obligation. Owner identity is enforced one
 * level up at the act gate (only an owner finding-disposition act
 * resolving from the update's authority carries edge (2)). */
export interface OwnerProvenance {
  readonly role: "owner" | "auditor" | "machine";
  readonly principal?: string;
}

/** The edge-(2) strand proof — WHICH strand's obligations the cure
 * discharges (§14.10.2/§14.12.2). Absent with an unclean closure ⇒
 * `edge2-strand-proof-missing` (fail closed). NDR-q's placement
 * witness (`strandProofPlacementOk`) is checked BEFORE either
 * strand's obligations are walked — an unplaced proof never reaches
 * them. (`provenance` is optional decoration; see above.) */
export type Edge2StrandProof =
  | { strand: "a"; survivorFindingId: string; withdrawalDispositionRecordId: string; provenance?: OwnerProvenance }
  | { strand: "b"; survivorFindingId: string; survivorReproRunRef: string; provenance?: OwnerProvenance };

export interface ReopenEdgeInput {
  view: PrefixView;
  /** the closed target finding */
  finding: AuditFinding;
  /** its current closure (REQUIRED non-null — this predicate governs
   * transitions over CLOSED findings only; open targets go through
   * the ordinary per-to evidence rules) */
  currentClosure: UpdateTo;
  update: AuditFindingUpdate;
  /** the caller's r4 evaluation fires UNCLEAN+needs-owner for this
   * member (edge (2) precondition; fail-closed default false) */
  r4UncleanNeedsOwner?: boolean;
  /** edge (2) only: the survivor-side strand proof the owner record
   * cites */
  strandProof?: Edge2StrandProof | null;
}

/**
 * NDR-p: over a CLOSED finding exactly two transitions are legal —
 *  (1) the minor owner exception `accepted-fix` over
 *      `rejected-duplicate` OR `superseded` (all exception conditions
 *      re-derived here: minor, owner, act-bound, echoed non-empty
 *      reason, null reproRunRef);
 *  (2) owner `closed-residual` over `rejected-duplicate` OR
 *      `superseded` IFF the r4 chain-closure evaluation CURRENTLY
 *      fires UNCLEAN+needs-owner via one of exactly two strands:
 *      (a) survivor owner-retired-by-withdrawal — proof cites the
 *          withdrawal disposition record AND the survivor's finding
 *          id; (b) survivor `rejected-refuted` with a VALID refutation
 *          (re-derived via NDR-s here) while the member's own link is
 *          owner-authorized — the minor case keeps edge (1), so the
 *          strand requires a non-minor member. Validation fails closed
 *          per strand.
 * EVERY other transition over ANY closed state is refused
 * (`already-closed`) — jointly exhaustive, no third edge. Both edges
 * are FORWARD-ONLY (verdicts frozen; only LATER boundaries re-evaluate).
 */
export function reopenEdgesOk(in_: ReopenEdgeInput): UpdateVerdict {
  const { view, finding, currentClosure: closure, update } = in_;

  // C1-F3 (input consistency, A2): the caller's closure/carry-over
  // operands must agree with the durable view before ANY edge is
  // adjudicated. A stale `currentClosure` (or a finding that is not
  // the update's target) would have an edge re-derived against a
  // closure the log does not carry — the closed-state governance
  // refuses the same way the general rule does.
  if (view.closureOf(update.findingId) !== closure) {
    return { ok: false, refusal: "already-closed" };
  }
  if (finding.id !== update.findingId) {
    return { ok: false, refusal: "already-closed" };
  }

  // Edge (1): minor owner exception accepted-fix.
  if (update.to === "accepted-fix") {
    if (closure !== "rejected-duplicate" && closure !== "superseded") {
      // Not a cured closure: the exception names both closures only
      // (§14.10.2 FIRST named exception validation: "the target's
      // current state IS `rejected-duplicate` or `superseded`").
      return { ok: false, refusal: "edge1-bad-closure" };
    }
    // Identity vs condition: the exception is BY DEFINITION the no-run
    // acceptance ("exception = null-ref"). An accepted-fix that CITES a
    // run is not a failing edge-1 candidate — it is no edge-1 candidate
    // at all, a third transition over a closed state, and takes the
    // general refusal (`already-closed`), not an operand diagnostic.
    if (update.reproRunRef !== null) return { ok: false, refusal: "already-closed" };
    if (update.dispositionBy !== "owner") return { ok: false, refusal: "edge1-not-owner" };
    if (finding.severity !== "minor") return { ok: false, refusal: "edge1-not-minor" };
    const actRes = ownerDispositionActOk(view, update, finding.id, "accepted-fix", {
      unresolved: "edge1-act-unresolved",
      mismatch: "edge1-act-payload-mismatch",
    });
    if (!actRes.ok) return { ok: false, refusal: actRes.refusal };
    const reason = (actRes.act.payload as { reason: string | null }).reason;
    if (reason === null || reason === "") return { ok: false, refusal: "edge1-reason-missing" };
    if (update.reason !== reason) return { ok: false, refusal: "edge1-reason-mismatch" };
    // ROUND-3 F6: the shared act-binding echo also covers `fromStatus`
    // (§14.10.3 closed payload: `{ findingId, fromStatus, toStatus,
    // basisRef, reproRunRef, reason }`) — the act names the state the
    // transition LEAVES, which over a closed finding is exactly the
    // closure being cured. An act stamped from a different state is
    // stale for this target and cannot carry the edge.
    if ((actRes.act.payload as { fromStatus: string }).fromStatus !== closure) {
      return { ok: false, refusal: "disposition-from-status-mismatch" };
    }
    return { ok: true, reopened: true, edge: 1 };
  }

  // Edge (2): strand cure closed-residual.
  if (update.to === "closed-residual") {
    if (closure !== "rejected-duplicate" && closure !== "superseded") {
      // §14.10.2 SECOND named edge: "over a finding closed as
      // `rejected-duplicate` OR `superseded`" — any other closure
      // (incl. rejected-refuted: v35 cycle-3 fold — it admits
      // neither named edge) takes the general refusal below.
      return { ok: false, refusal: "edge2-bad-closure" };
    }
    if (update.dispositionBy !== "owner") return { ok: false, refusal: "edge2-not-owner" };
    if (update.authority === null) return { ok: false, refusal: "residual-authority-missing" };
    // cycle-1 terra F3: "owner authority" is NOT a bare non-null
    // string — the edge is carried only by an owner finding-disposition
    // ACT resolving from the authority whose payload names THIS
    // finding and THIS transition (same adjudication as edge (1),
    // edge-2 refusal codes).
    const actRes = ownerDispositionActOk(view, update, finding.id, "closed-residual", {
      unresolved: "edge2-act-unresolved",
      mismatch: "edge2-act-payload-mismatch",
    });
    if (!actRes.ok) return { ok: false, refusal: actRes.refusal };
    // ROUND-3 F3/F6 fold (§14.10.3 :3638–3651, the closed
    // `finding-disposition` payload): EVERY owner finding-disposition
    // intake — not just edge (1) — must transcribe the act it cites:
    // the update record's `reason` EQUALS the act payload's `reason`
    // (advisory string or explicit null on this non-accepted-fix
    // route; mismatch ⇒ `disposition-reason-mismatch`) and the act's
    // `fromStatus` names the state the transition leaves — here the
    // closure being cured (stale act ⇒ `disposition-from-status-mismatch`).
    if (update.reason !== (actRes.act.payload as { reason: string | null }).reason) {
      return { ok: false, refusal: "disposition-reason-mismatch" };
    }
    if ((actRes.act.payload as { fromStatus: string }).fromStatus !== closure) {
      return { ok: false, refusal: "disposition-from-status-mismatch" };
    }
    if (in_.r4UncleanNeedsOwner !== true) {
      return { ok: false, refusal: "edge2-chain-not-unclean" };
    }
    const proof = in_.strandProof ?? null;
    if (proof === null) return { ok: false, refusal: "edge2-no-strand-proof" };
    // C1-F10 (exhaustive dispatch) — ROUND-3 F7 fold: the fail-closed
    // unknown-discriminant return is hoisted to the dispatch head, so an
    // unknown proof keeps its structural refusal before any strand
    // obligation (or the view's placement witness) is consulted.
    if (proof.strand !== "a" && proof.strand !== "b") {
      return { ok: false, refusal: "edge2-no-strand-proof" };
    }
    // Terra F5 (round 2, cycle 3; ROUND-3 F5 fold): the view's placement
    // witness is a door obligation walked BEFORE either strand's
    // obligations (NDR-q: both citations live in the update's authority
    // chain — a proof placed outside it never reaches the strand checks).
    // The round-2 PROVENANCE check (role === "owner" on
    // `proof.provenance`) is REMOVED: NDR-q's edge-2 text speaks only of
    // placement, never of the proof's author, and the proof is a view
    // construction from the update's own authority chain — checking its
    // author invented a constraint the register does not state. The
    // owner's identity is enforced one level up, at the ACT gate above
    // (only an owner finding-disposition act resolving from the
    // authority carries this edge).
    if (!view.strandProofPlacementOk(update, proof)) {
      return { ok: false, refusal: "edge2-strand-proof-unplaced" };
    }

    // cycle-1/2 terra F1/F2 (BLOCKER): BOTH strands bind the cited
    // survivor to the MEMBER — it must be the member's OWN effective
    // survivor per the visit-once walk of `ownEffectiveSurvivor`
    // (NDR-n step 2). An unrelated finding with a self-consistent
    // withdrawal/refutation chain carries NOTHING; an unresolvable
    // or cyclic own-chain fails closed.
    const own = ownEffectiveSurvivor(view, finding.id);

    if (proof.strand === "a") {
      if (own === null || own.survivorId !== proof.survivorFindingId) {
        return { ok: false, refusal: "edge2-strand-a-unresolved" };
      }
      const d = view.findIntegrityDisposition(proof.withdrawalDispositionRecordId);
      if (d === null || d.outcome !== "withdrawn") {
        return { ok: false, refusal: "edge2-strand-a-unresolved" };
      }
      const survivor = view.findFinding(proof.survivorFindingId);
      if (survivor === null) {
        return { ok: false, refusal: "edge2-strand-a-unresolved" };
      }
      // cycle-1 terra F1: the withdrawal disposition is bound to the
      // SURVIVOR via its fault — the fault's damaged act must be the
      // survivor's own filing act (§14.10.3 record shapes, resolved
      // through fail-closed view lookups; no invented wire fields).
      const fault = view.findIntegrityFault(d.faultId);
      if (fault === null || fault.actId === "") {
        return { ok: false, refusal: "edge2-strand-a-unresolved" };
      }
      const survivorFilingAct = view.filingActIdOf(survivor);
      if (survivorFilingAct === null || survivorFilingAct !== fault.actId) {
        return { ok: false, refusal: "edge2-strand-a-unresolved" };
      }
      return { ok: true, reopened: true, edge: 2 };
    } else if (proof.strand === "b") {
      const survivor = view.findFinding(proof.survivorFindingId);
      if (survivor === null) return { ok: false, refusal: "edge2-strand-b-bad-survivor" };
      if (view.closureOf(survivor.id) !== "rejected-refuted") {
        return { ok: false, refusal: "edge2-strand-b-bad-survivor" };
      }
      // ROUND-3 F2 fold (NDR-n step 2 / NDR-p strand (b)): the
      // MEMBER's own link must be owner-authorized — intermediate
      // hops are judged by THEIR OWN links, never aggregated into
      // the member's verdict (the cycle-2 all-hops aggregation
      // refused a register-admitted transshipment chain; the v
      // "machine-made intermediate hop strips the strand" reading
      // contradicted NDR-n step 2 lines 2051–2055).
      if (own === null || !own.ownLinkOwnerAuthorized || own.survivorId !== survivor.id) {
        return { ok: false, refusal: "edge2-strand-b-bad-survivor" };
      }
      if (finding.severity === "minor") {
        // the minor case keeps edge (1); strand (b) is the non-minor route
        return { ok: false, refusal: "edge2-strand-b-minor-takes-edge1" };
      }
      const ref = refutationOk(view, survivor, proof.survivorReproRunRef);
      if (!ref.ok) return { ok: false, refusal: "edge2-strand-b-refutation-invalid" };
      // cycle-1 terra F2: the cited run must be the run backing the
      // survivor's CURRENT `rejected-refuted` closure — a valid
      // refutation the current closure does not cite is stale/unused
      // and cannot carry the edge.
      const survivorClosure = view.closureUpdateOf(survivor.id);
      if (
        survivorClosure === null ||
        survivorClosure.to !== "rejected-refuted" ||
        survivorClosure.reproRunRef !== proof.survivorReproRunRef
      ) {
        return { ok: false, refusal: "edge2-strandb-run-closure-mismatch" };
      }
      return { ok: true, reopened: true, edge: 2 };
    }
    // C1-F10 (exhaustive dispatch): anything that is neither strand
    // discriminant is no live strand — the two strands are jointly
    // exhaustive, an unknown discriminant fails CLOSED (never falls
    // through into strand (b)'s checks).
    return { ok: false, refusal: "edge2-no-strand-proof" };
  }

  // Any other transition over a closed state: the general rule.
  return { ok: false, refusal: "already-closed" };
}

/* ================= NDR-t(3) — supersede route ======================== */

/**
 * NDR-t(3) / §14.10.2 supersedes-target validity for
 * `rejected-duplicate` and `superseded` updates (open-target route —
 * closed targets are governed by `reopenEdgesOk`): the target MUST
 * resolve to an existing `audit-finding` in the bound prefix AND
 * appear STRICTLY BEFORE the source finding's own record (self-
 * reference refused) — else `supersede-bad-target`, a no-op rejection
 * that appends NOTHING and creates NO obligation (the finding's
 * current disposition stands).
 * SCOPE (G1 step-4 cycle-1 ledger NOTE): the register's clause that
 * a supersedes target "must be OPEN" (§14.10.2 / mapping row t)
 * governs the findingRef APPEND-ONLY edit route (a NEW finding
 * supersedes an old one — the old record must still be open), NOT
 * this update-to-supersedEd TARGET route enforced here; this
 * predicate deliberately scopes to existing + strictly-backward +
 * non-self (supervisor-adjudicated, not a violation of this module).
 */
export function supersedeTargetOk(
  view: PrefixView,
  source: AuditFinding,
  supersedes: string | null,
): { ok: true } | { ok: false; refusal: DispositionRefusal } {
  if (supersedes === null) return { ok: false, refusal: "supersede-bad-target" };
  if (supersedes === source.id) return { ok: false, refusal: "supersede-bad-target" };
  if (view.findFinding(supersedes) === null) {
    return { ok: false, refusal: "supersede-bad-target" };
  }
  if (!view.precedesStrict(supersedes, source.id)) {
    return { ok: false, refusal: "supersede-bad-target" };
  }
  return { ok: true };
}

/* ================= update intake (composing rule) =================== */

/**
 * The §14.10.2 update-intake adjudication: shape floor
 * (`isUpdateShapeValid`, records.ts), then closed-state governance
 * (NDR-p — `reopenEdgesOk` is the ONLY door over a closed target),
 * then per-transition evidence rules on an OPEN target:
 *  - accepted-fix      → NDR-b (`acceptedFixOk`),
 *  - rejected-refuted  → NDR-s (`refutationOk`; the ONLY disposition
 *                        closing a finding without acceptance or fix —
 *                        highest evidence bar),
 *  - closed-residual   → authority REQUIRED (§14.10.2; an unbacked
 *                        residual transition is invalid —
 *                        `residual-authority-missing`),
 *  - rejected-duplicate / superseded → supersedes-target validity.
 * Returns the reopen edge (forward-only marker) when a named edge
 * carried a transition over a closed finding. An update naming no
 * `audit-finding` in the prefix refuses `target-not-found` (a no-op
 * rejection — the target is ABSENT, not closed).
 * Diagnostic precedence is implementation order, not a register-mandated
 * priority: target, shape, closed/open dispatch; edge 1 checks closure,
 * run absence, owner, severity, act resolution/op, payload, reason, status;
 * edge 2 checks closure, owner, authority, act resolution/op, payload,
 * reason, status, chain, proof/placement, then strand obligations. Open
 * owner routes check act resolution, payload, reason, status before evidence.
 */
export function updateIntakeVerdict(
  view: PrefixView,
  update: AuditFindingUpdate,
): UpdateVerdict {
  const finding = view.findFinding(update.findingId);
  if (finding === null) {
    // C1-F9: an unknown target is NOT a closure claim — the update
    // names no `audit-finding` in the prefix (no-op rejection).
    return { ok: false, refusal: "target-not-found" };
  }
  if (!isUpdateShapeValid(update, finding.severity)) {
    switch (update.to) {
      case "accepted-fix":
        return { ok: false, refusal: "accepted-fix-shape" };
      case "rejected-refuted":
        return { ok: false, refusal: "refuted-shape" };
      case "closed-residual":
        return { ok: false, refusal: "residual-authority-missing" };
      default:
        return { ok: false, refusal: "supersede-bad-target" };
    }
  }

  const closure = view.closureOf(update.findingId);
  if (closure !== null) {
    // Closed state: the two named edges are jointly exhaustive.
    // C1-F2: edge (2)'s strand proof is a caller-resolved input
    // fact (NDR-q inventory — both citations live in the update's
    // authority chain); the view resolves it (null = no live strand,
    // fail closed inside reopenEdgesOk). C1-F3: `currentClosure` and
    // the carried finding are the view's own resolutions — reopen-
    // EdgesOk re-checks them as a defense against divergent callers.
    return reopenEdgesOk({
      view,
      finding,
      currentClosure: closure,
      update,
      r4UncleanNeedsOwner: view.r4ChainUncleanNeedsOwner(update.findingId),
      strandProof: view.strandProofOf(update, finding),
    });
  }

  switch (update.to) {
    case "accepted-fix": {
      // ROUND-3 F6 fold (operand checks, owner-exception routes): every
      // owner-exception route but edge (1) — which pins its own reason
      // codes — must echo the resolved act's canonical disposition
      // payload (§14.10.3): `reason` is the canonical disposition reason
      // the act carries, and `fromStatus` is the state the transition
      // leaves. A mismatch means the update does not transcribe the act
      // it cites (or the act is stale for the finding's current state);
      // fail closed at the door.
      const actCheck = ownerActPayloadOk(view, update);
      if (!actCheck.ok) return { ok: false, refusal: actCheck.refusal };
      const r = acceptedFixOk(view, finding, update);
      return r.ok ? { ok: true, reopened: false } : { ok: false, refusal: r.refusal };
    }
    case "rejected-refuted": {
      const actCheck = ownerActPayloadOk(view, update);
      if (!actCheck.ok) return { ok: false, refusal: actCheck.refusal };
      const r = refutationOk(view, finding, update.reproRunRef);
      if (!r.ok) {
        const map: Record<RefutationInvalid, DispositionRefusal> = {
          "run-unresolved": "refuted-run-unresolved",
          "run-wrong-finding": "refuted-run-wrong-finding",
          "run-not-not-reproduced": "refuted-run-not-not-reproduced",
          "run-baseline-mismatch": "refuted-run-baseline-mismatch",
          "run-digest-mismatch": "refuted-run-digest-mismatch",
          "baseline-unresolvable": "refuted-baseline-unresolvable",
        };
        return { ok: false, refusal: map[r.reason] };
      }
      return { ok: true, reopened: false };
    }
    case "closed-residual": {
      if (update.authority === null) {
        return { ok: false, refusal: "residual-authority-missing" };
      }
      const actCheck = ownerActPayloadOk(view, update);
      if (!actCheck.ok) return { ok: false, refusal: actCheck.refusal };
      return { ok: true, reopened: false };
    }
    case "rejected-duplicate":
    case "superseded": {
      const actCheck = ownerActPayloadOk(view, update);
      if (!actCheck.ok) return { ok: false, refusal: actCheck.refusal };
      const r = supersedeTargetOk(view, finding, update.supersedes);
      return r.ok ? { ok: true, reopened: false } : { ok: false, refusal: r.refusal };
    }
  }
}

/**
 * ROUND-3 F6: the owner-exception operand checks on an OPEN target.
 * When an owner-signed update carries any open-target transition and its
 * authority resolves to an owner finding-disposition act (§14.10.3),
 * the update must transcribe the act's canonical payload: its
 * `reason` equals the act's `reason`, and the act's `fromStatus`
 * equals the finding's current state. An authority that resolves to
 * no owner act refuses `disposition-act-unresolved`; an act for
 * another finding/transition refuses
 * `disposition-act-payload-mismatch`.
 */
function ownerActPayloadOk(
  view: PrefixView,
  update: AuditFindingUpdate,
): { ok: true } | { ok: false; refusal: DispositionRefusal } {
  if (update.dispositionBy !== "owner") return { ok: true };
  const act = view.findOwnerDispositionAct(update);
  if (act === undefined) return { ok: false, refusal: "disposition-act-unresolved" };
  if (
    act.payload.findingId !== update.findingId ||
    act.payload.toStatus !== update.to ||
    act.payload.reproRunRef !== update.reproRunRef
  ) {
    return { ok: false, refusal: "disposition-act-payload-mismatch" };
  }
  if (update.reason !== act.payload.reason) {
    return { ok: false, refusal: "disposition-reason-mismatch" };
  }
  const current = view.closureOf(update.findingId);
  if (act.payload.fromStatus !== (current === null ? "open" : current)) {
    return { ok: false, refusal: "disposition-from-status-mismatch" };
  }
  return { ok: true };
}

/* ─────────────────────────────────────────────────────────────────────
 * Self-check: the compile-time union and literal list are independent.
 * `satisfies` checks list ⊆ union; the conditional type below checks
 * union ⊆ list. The runtime table and exported map both derive from
 * that same list: their equality is not an independent enumeration.
 * The test also checks for duplicate runtime entries.
 * ─────────────────────────────────────────────────────────────────── */
const __DISPOSITION_REFUSAL_LIST = [
  "already-closed",
  "target-not-found",
  "edge1-bad-closure",
  "edge1-not-minor",
  "edge1-not-owner",
  "edge1-act-unresolved",
  "edge1-act-payload-mismatch",
  "edge1-reason-missing",
  "edge1-reason-mismatch",
  "edge2-not-owner",
  "edge2-bad-closure",
  "edge2-no-strand-proof",
  "edge2-strand-proof-unplaced",
  "edge2-chain-not-unclean",
  "edge2-act-unresolved",
  "edge2-act-payload-mismatch",
  "disposition-act-unresolved",
  "disposition-act-payload-mismatch",
  "disposition-reason-mismatch",
  "disposition-from-status-mismatch",
  "edge2-strand-a-unresolved",
  "edge2-strand-b-bad-survivor",
  "edge2-strand-b-refutation-invalid",
  "edge2-strandb-run-closure-mismatch",
  "edge2-strand-b-minor-takes-edge1",
  "accepted-fix-shape",
  "accepted-fix-none-needs-exception",
  "accepted-fix-run-unresolved",
  "accepted-fix-run-wrong-finding",
  "accepted-fix-run-digest-mismatch",
  "accepted-fix-run-not-green",
  "accepted-fix-artifact-unbound",
  "refuted-shape",
  "refuted-run-unresolved",
  "refuted-run-wrong-finding",
  "refuted-run-not-not-reproduced",
  "refuted-run-baseline-mismatch",
  "refuted-run-digest-mismatch",
  "refuted-baseline-unresolvable",
  "residual-authority-missing",
  "supersede-bad-target",
] as const satisfies readonly DispositionRefusal[];
// (subset direction: `satisfies` fails compilation if an entry is
// outside the union; totality direction is the check below)

const __DISPOSITION_REFUSALS: readonly DispositionRefusal[] =
  Object.freeze(__DISPOSITION_REFUSAL_LIST);

// Compile-time TOTALITY proof (C1-F7): resolves to `true` ONLY when
// the literal list covers EVERY `DispositionRefusal` member — a
// member missing from the list makes the type `never` and the pinned
// assignment FAILS compilation.
type __RefusalTotalityComplete =
  DispositionRefusal extends (typeof __DISPOSITION_REFUSAL_LIST)[number] ? true : never;
const __refusalTotality: __RefusalTotalityComplete = true;
void __refusalTotality;

/** Exported for the test suite's closed-set self-check: its key set
 * MUST equal `dispositionRefusalCodes()` (runtime agreement of the
 * same-source representations). Key COMPLETENESS over the union is the
 * compile-time proof above (`__RefusalTotalityComplete`) — the cast
 * here is safe precisely because that check fails compilation when
 * the literal list omits (or duplicates away) a member. */
export const __REFUSAL_TOTALITY: Record<DispositionRefusal, true> = Object.fromEntries(
  __DISPOSITION_REFUSAL_LIST.map((c) => [c, true] as const),
) as Record<DispositionRefusal, true>;

/** Total-count guard used by the test suite (a code added to the union
 * without joining this table breaks `dispositionRefusalCodes()` — the
 * two lengths must stay equal). */
export function dispositionRefusalCodes(): readonly string[] {
  return __DISPOSITION_REFUSALS;
}

/** NDR-s result-semantics pin (module self-check): the three-value
 * result mapping this module enforces — exported so the suite asserts
 * the table instead of paraphrasing the prose. */
export const RESULT_SUPPORT_TABLE: Readonly<
  Record<"accepted-fix" | "rejected-refuted", readonly string[]>
> = Object.freeze({
  "accepted-fix": ["green"],
  "rejected-refuted": ["not-reproduced"],
});
