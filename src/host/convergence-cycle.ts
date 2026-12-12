/**
 * G3-6 (skeleton) — production wiring of the convergence cycle into
 * the host (§14.12.4b ordering: cycle admit → partition snapshot →
 * fix dispatches → MANIFEST OPEN → completions → terminals+closed
 * → boundary protocol → verdict).
 *
 * HONEST SCOPE (plan anti-goal): cycle admit and dispatch-terminals
 * + cycle `closed` are G4-PRODUCED (§14.13/§14.13.4a) — G4 has not
 * landed, so those two doors here are FIXTURE producers, explicitly
 * (G4d: real producers landed — admit/closed are minted by
 *  cycle-budget.ts from the folded exposure; no fixture remains
 *  on this path). Everything else (partition via
 * appendWaveStart, manifest open via G3-4, receipts via G3-0,
 * boundary transaction via G3-5, policy from DURABLE revisions via
 * G3-1 store) is the real production path.
 *
 * Convergence policy comes from durable `policy-revision` records
 * ONLY (resolvePolicyAt over the S5 prefix + blob store) — the
 * graph's desired convergence block is bootstrap input to the
 * first publication, never replay authority.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { S5Log } from "../findings/s5log.js";
import { appendWaveStartViaDoor, WaveStartDoorRefusal } from "../findings/wave-start-door.js";
import type { PrefixRecord } from "../findings/wave-start-door.js";
import { openManifest, classifySnapshotRecovery, type ManifestOpenDeps } from "../findings/manifest-open.js";
import {
  captureSubmission, produceReceipt, buildReceiptLedger,
  type ReceiptOutcome,
} from "../findings/receipts.js";
import {
  publishPolicyRevision, resolvePolicyAt, validateConvergencePolicy,
  type ConvergencePolicy,
} from "../findings/policy.js";
import { evaluateRoundCleanliness } from "../findings/cleanliness.js";
import { foldStreakStream, type StreakEvent } from "../findings/verdict.js";
import { runBoundaryTransaction, BoundaryTxRefusedError, type BoundaryTxRecord } from "../findings/boundary-transaction.js";
import { admitNextCycle, mintAdmitRecord, mintClosedRecord, UNPROVEN_BOOT_ID, validateCycleBudgetPolicy, type CycleBudgetPolicy } from "../findings/cycle-budget.js";
import { exposureLedger, type DispatchUsageFacts } from "../findings/cycle-projection.js";
import { evaluateCoverage, type CoverageFacts, type ProviderSessionQuery } from "../findings/coverage.js";
import { dispatchAuditors, type AuditorDispatchDeps } from "../findings/auditor-dispatch.js";
import { deriveElapsed, deriveNormRatification, derivePendingQueue, deriveRefusalFiling } from "../findings/seam-derivations.js";
import { foldEscapesViaDoor } from "../findings/escape-door.js";
import { derivedFindingIdFor } from "../findings/records.js";
import { canonicalValue } from "../findings/canon-door.js";
import { deriveDispatchFacts, settleIssuedGate, type LedgerPrefix } from "../findings/ledger-facts.js";
import { mintUlid } from "../findings/ulid.js";
import type {
  AuditorManifestRecord, AuditorRoundCompletionRecord, AuditorRoundRetryRecord,
  AuditFinding, AuditFindingUpdate, FindingHoldRecord, FindingHoldLiftRecord,
  CycleRecord, OwnerAct, PartitionRecord, PolicyRevisionRecord, ReproRun, ResidualCureSettlement,
} from "../findings/records.js";

/** @deprecated G4d removed the fixture seam; kept as a tombstone so
 *  stale imports fail loudly at compile time rather than silently. */
export const FIXTURE_LABEL = undefined as unknown as "fixture:g3-6-skeleton";

/** G4-real admit/closed inputs (G4d): the durable budget policy +
 *  this cycle's dispatch usage facts (produced by the dispatch lane
 *  from the call ledger — G4c folds them). The producers below mint
 *  real `cycle` records (admit/closed phases). */
export interface AdmitClosedDeps {
  readonly budgetPolicy: CycleBudgetPolicy;
  readonly dispatchFacts: readonly DispatchUsageFacts[];
  readonly cycleLevelUsdMicro: number;
  /** §14.13.4a coverage evidence per dispatch (optional): when
   *  supplied, uncovered dispatches force the unknown-spend arm —
   *  coverage is EVIDENCE, never an assertion. Absent door = the
   *  dispatchFacts' own completeness claims stand (test wiring). */
  readonly coverage?: readonly { readonly facts: CoverageFacts; readonly provider: ProviderSessionQuery }[];
  /** Step 2: derive facts from the durable prefix (call ledger +
   *  statements) instead of asserting them. When supplied, derived
   *  facts REPLACE dispatchFacts for every dispatch in the prefix;
   *  `settlements` gate on provider-listing membership. */
  readonly ledgerPrefix?: LedgerPrefix;
  readonly providerListing?: readonly string[];
}

export interface ConvergenceCycleDeps {
  /** Step 4 (optional): when supplied, auditors are DISPATCHED
   *  against the snapshot bytes and completions/retries settle from
   *  real sessions — caller-supplied completions/submissions in the
   *  request are then ignored. Absent = asserted-inputs wiring. */
  readonly auditorDispatch?: Omit<AuditorDispatchDeps, "appendReceipt" | "existingFramed" | "takenIds" | "appendCompletion" | "appendRetry" | "episodeRoot">;
  readonly log: S5Log<BoundaryTxRecord>;
  /** episode root (policy blob store lives under it: policies/) */
  readonly episodeRoot: string;
  readonly episodeId: string;
  /** G3-4 open doors (namespace lock + ACL probe + attestation) */
  readonly manifestOpen: Omit<ManifestOpenDeps, "appendManifest">;
  /** G4-real inputs (budget policy + dispatch facts) */
  readonly admitClosed: AdmitClosedDeps;
  readonly bootSample: () => { readonly bootId: string; readonly monoMs: number };
  readonly now?: () => number;
}

export interface ConvergenceCycleRequest {
  readonly cycle: number;
  readonly taskId: string;
  readonly baseCommit: string;
  readonly targetPath: string;
  /** desired-state convergence policy (bootstrap input ONLY —
   *  published durably if no revision stands yet) */
  readonly desiredPolicy: ConvergencePolicy;
  readonly authority: string;
  readonly assignments: AuditorManifestRecord["assignments"];
  readonly implementerModel: string;
  readonly implementerFamily: string | null;
  /** Source-assigned stable ids (G3-0 dedup key). Transport-class
   *  captures (oversize/non-utf8/read-error) must carry null. */
  readonly auditorSubmissions: readonly { readonly assignmentId: string; readonly submissionId: string | null; readonly bytes: Buffer }[];
  readonly completions: readonly AuditorRoundCompletionRecord[];
  readonly retries?: readonly AuditorRoundRetryRecord[];
  readonly partitionPrefix?: readonly PrefixRecord[];
  readonly computedOverRecordId: string;
  readonly quiesceWaitMaxMs?: number;
  readonly admitted?: boolean;
  /** Step 3 fold views: pending-act queue entries (fold-derived
   *  drained/voided flags), norm states (norms fold), unanswered
   *  P13 blocker ids. Absent => fail-closed OPEN posture per row. */
  readonly queueEntries?: readonly { readonly seq: number; readonly drained: boolean; readonly voided: boolean }[];
  readonly normStates?: Readonly<Record<string, string>>;
  readonly openP13Blockers?: readonly string[];
  /** (audit-fix 5) Production queue posture: when the production
   *  driver cannot establish a fresh durable queue view it passes
   *  queueUnproven:true — the cycle then refuses to build clean
   *  evidence (pending queue reads UNKNOWN/OPEN, never empty).
   *  Absent = queue view established (empty or supplied). */
  readonly queueUnproven?: boolean;
  /** Full durable queue entries for the boundary drain (host-supplied
   *  fold view: identity + canonical payload + drained/voided flags).
   *  Absent = empty queue (pre-G3 posture for asserted-inputs wiring). */
  readonly queueFullEntries?: import("../findings/queue.js").QueueEntry[];
  /** Restart-reconciled assignment ids (assigned->incomplete at
   *  restart, S3). Absent = none reconciled this activation. */
  readonly restartReconciled?: readonly string[];
}

export type ConvergenceCycleResult =
  | { readonly status: "converged" | "continue" | "needs-owner" | "budget-exhausted"; readonly verdictId: string; readonly boundaryId: string }
  | { readonly status: "refused"; readonly reason: string };

/** Durable preparation boundary for asynchronous auditor collection.
 * `prepareConvergenceCycle` performs policy/admission/partition/manifest
 * work and stops before dispatch; `completePreparedConvergenceCycle`
 * resumes from the standing admitted manifest. This ordering is the
 * production safeguard: no auditor process can be spawned before the
 * admitted cycle and its durable manifest exist. */
export type PreparedConvergenceCycle =
  | {
      readonly status: "prepared";
      readonly cycle: number;
      readonly manifest: AuditorManifestRecord;
      readonly targetDigest: string;
      readonly snapshotBytes: Buffer;
      readonly manifestRecordId: string;
    }
  | { readonly status: "budget-exhausted"; readonly verdictId: string; readonly boundaryId: string }
  | { readonly status: "refused"; readonly reason: string };

function shaHex(b: Buffer): string { return createHash("sha256").update(b).digest("hex"); }
const num0 = (v: unknown): number => (typeof v === "number" && Number.isSafeInteger(v) ? v : 0);
/** Resolve the durable convergence policy (bootstrap-publish if the
 *  log has no revision yet — desired input only, published BEFORE
 *  any manifest consumes it: "no governed boundary may append
 *  under implicit policy"). */
export function ensureDurablePolicy(
  log: S5Log<BoundaryTxRecord>, episodeRoot: string, episodeId: string,
  desired: ConvergencePolicy, authority: string, now: () => number,
  prefixRecords: readonly { kind?: unknown; revision?: unknown; digest?: unknown; policyRef?: unknown; canonicalizer?: unknown; authority?: unknown; id?: string; ts?: number; episodeId?: string }[],
): { policy: ConvergencePolicy; revision: number; digest: string } | null {
  const revisions = prefixRecords.filter((r) => r.kind === "policy-revision") as unknown as PolicyRevisionRecord[];
  const resolved = resolvePolicyAt(episodeRoot, revisions, { episodeId });
  if (resolved.status === "resolved") {
    return { policy: resolved.policy, revision: resolved.revision, digest: `sha256:${resolved.revisionDigestHex}` };
  }
  if (revisions.length > 0) return null; // standing revisions exist but none resolve — fail closed, never re-bootstrap over them
  const checked = validateConvergencePolicy(desired);
  if (!checked.ok) return null;
  const pub = publishPolicyRevision({
    appendRevision: (rec) => { log.append(rec as unknown as BoundaryTxRecord); },
    existingRevisions: () => revisions,
  }, episodeRoot, checked.policy, {
    id: mintUlid(), ts: now(), episodeId, authority, revision: 1,
  });
  return pub.status === "published"
    ? { policy: checked.policy, revision: 1, digest: String((pub.record as { digest?: unknown }).digest ?? "") }
    : null;
}

/**
 * One convergence cycle. Order (G4d: real producers):
 * admit(G4) → partition(wave-start) → manifest open (G3-4,
 * snapshot-bound delivery asserted) → receipts (G3-0) → completions
 * settle → terminals+closed(G4) → boundary transaction (G3-5)
 * → verdict. Returns the verdict kind or a typed refusal.
 */
function snapCarrier(v: unknown): Record<string, unknown> | null {
  if (v === null || v === undefined || typeof v !== "object") return null;
  try {
    const out: Record<string, unknown> = {};
    for (const k of Reflect.ownKeys(v as object)) {
      if (typeof k !== "string") return null;
      const d = Object.getOwnPropertyDescriptor(v as object, k);
      if (d === undefined) return null;
      out[k] = "value" in d ? d.value : undefined;
    }
    return out;
  } catch { return null; }
}

export function prepareConvergenceCycle(
  depsInRaw: ConvergenceCycleDeps, reqInRaw: ConvergenceCycleRequest,
): PreparedConvergenceCycle {
  const result = runConvergenceCycleInternal(depsInRaw, reqInRaw, true);
  if (result.status === "prepared" || result.status === "refused") return result;
  if (result.status === "budget-exhausted") {
    return { status: "budget-exhausted", verdictId: result.verdictId, boundaryId: result.boundaryId };
  }
  return { status: "refused", reason: "internal: preparation did not stop before dispatch" };
}

export function completePreparedConvergenceCycle(
  depsInRaw: ConvergenceCycleDeps, reqInRaw: ConvergenceCycleRequest,
): ConvergenceCycleResult {
  const result = runConvergenceCycleInternal(depsInRaw, reqInRaw, false);
  if (result.status === "prepared") return { status: "refused", reason: "internal: completion unexpectedly prepared" };
  return result;
}

export function runConvergenceCycle(
  depsInRaw: ConvergenceCycleDeps, reqInRaw: ConvergenceCycleRequest,
): ConvergenceCycleResult {
  const result = runConvergenceCycleInternal(depsInRaw, reqInRaw, false);
  if (result.status === "prepared") return { status: "refused", reason: "internal: cycle unexpectedly prepared" };
  return result;
}

function runConvergenceCycleInternal(
  depsInRaw: ConvergenceCycleDeps, reqInRaw: ConvergenceCycleRequest, prepareOnly: boolean,
): PreparedConvergenceCycle | ConvergenceCycleResult {
  // A5: carriers snapshotted ONCE (own-data; a throwing getter refuses
  // typed here, never escapes raw mid-cycle).
  const depsSnap = snapCarrier(depsInRaw);
  const reqSnap = snapCarrier(reqInRaw);
  if (depsSnap === null || reqSnap === null) return { status: "refused", reason: "hostile-carrier:request/deps unreadable" };
  const depsIn = depsSnap as unknown as ConvergenceCycleDeps;
  const reqIn = reqSnap as unknown as ConvergenceCycleRequest;
  const now = typeof depsIn.now === "function" ? depsIn.now : (() => Date.now());
  const log = depsIn.log;
  const fixture = undefined; // (G4d: fixture door removed — see void below)
  // Sweep: door shapes validated at entry (a log/fixture door missing
  // its methods refuses here, never throws mid-cycle).
  if (log === null || log === undefined || typeof log !== "object" ||
      typeof (log as unknown as Record<string, unknown>).append !== "function" ||
      typeof (log as unknown as Record<string, unknown>).appendUnit !== "function" ||
      typeof (log as unknown as Record<string, unknown>).replay !== "function") {
    return { status: "refused", reason: "hostile-carrier:log door malformed" };
  }
  const admitClosed = depsIn.admitClosed;
  if (admitClosed === null || admitClosed === undefined || typeof admitClosed !== "object" ||
      validateCycleBudgetPolicy(admitClosed.budgetPolicy).ok === false ||
      !Array.isArray(admitClosed.dispatchFacts)) {
    return { status: "refused", reason: "hostile-carrier:admitClosed door malformed" };
  }
  void fixture;
  // (policy) durable before anything consumes it
  const prefix0 = log.replay().records as unknown as { kind?: unknown }[];
  const ensured = ensureDurablePolicy(log, depsIn.episodeRoot, depsIn.episodeId, reqIn.desiredPolicy, reqIn.authority, now,
    prefix0 as never);
  if (ensured === null) return { status: "refused", reason: "durable-policy-unresolvable" };
  const policy = ensured.policy;
  // (admit — FIXTURE, G4 pending). A1 idempotency: a cycle that
  // already admitted (crash rerun) reuses its standing records —
  // one partition/manifest per cycle, ever.
  const already = log.replay().records.filter((r) => {
    const c = (r as unknown as Record<string, unknown>).cycle;
    return c === reqIn.cycle;
  });
  const standingPartition = already.find((r) => r.kind === "partition") as unknown as PartitionRecord | undefined;
  const standingManifest = already.find((r) => r.kind === "auditor-manifest") as unknown as AuditorManifestRecord | undefined;
  if (standingManifest !== undefined && already.some((r) => r.kind === "cycle-boundary")) {
    return { status: "refused", reason: `cycle ${reqIn.cycle} already bounded (rerun refused — boundary is the commit point)` };
  }
  // (admit — G4-real: computed over the folded exposure of PRIOR
  // cycles; one admit per cycle number (§14.13.4); crash rerun reuses
  // the standing admit instead of minting a second.)
  const budgetPolicy = admitClosed.budgetPolicy;
  const prefixAtAdmit = log.replay().records as unknown as Record<string, unknown>[];
  const cycleRecordsAtAdmit = prefixAtAdmit.filter((r) => r.kind === "cycle") as unknown as CycleRecord[];
  const priorCycles = cycleRecordsAtAdmit.filter((r) => r.phase === "closed" && r.cycle !== reqIn.cycle);
  const priorSpends = priorCycles.map((r) => num0(r.spentUsd));
  // Per-cycle INCREMENTAL spends for the next-cycle estimate:
  // closed spentUsd values are cumulative prefix snapshots, so
  // their mean overstates a typical cycle (0.10/0.20/0.30 → mean
  // 0.20 for constant $0.10 cycles). Latest total per cycle in
  // ascending cycle order, successive clamped deltas — the same
  // telescoping the admission floor uses. The estimate is
  // advisory (fail-safe direction), but it must estimate a cycle,
  // not a prefix (post-ember audit; pin g36-r7-estimate-incremental).
  const priorIncrementalSpends: number[] = (() => {
    const byCycle = new Map<number, number>();
    for (const r of priorCycles) byCycle.set(num0(r.cycle), num0(r.spentUsd));
    const out: number[] = [];
    let prev = 0;
    for (const cyc of [...byCycle.keys()].sort((a, b) => a - b)) {
      const total = byCycle.get(cyc)!;
      out.push(Math.max(0, total - prev));
      prev = total;
    }
    return out;
  })();
  const standingAdmitForCycle = cycleRecordsAtAdmit.find((r) => r.phase === "admit" && r.cycle === reqIn.cycle);
  const recordsForElapsed = cycleRecordsAtAdmit.filter((r) => r.cycle !== reqIn.cycle);
  const elapsedDeriv = deriveElapsed(recordsForElapsed);
  const priorElapsed = elapsedDeriv.elapsedS;
  const standingAdmits = new Set(cycleRecordsAtAdmit
    .filter((r) => r.phase === "admit")
    .map((r) => num0(r.cycle)));
  // Derived admission inputs (no placeholders): confirmingUsed from
  // the durable streak fold over prior boundaries + abandonments;
  // quarantine from this prefix's derived usage facts when the
  // ledger-derivation door is wired (else no quarantine evidence in
  // prefix ⇒ none stands — the exposure fold below re-derives it
  // for THIS cycle's seam).
  const claimedCleanOf = (b: Record<string, unknown>): boolean =>
    typeof b.streakAfter === "number" && b.streakAfter > 0;
  const priorStream: StreakEvent[] = [
    ...prefixAtAdmit.filter((r) => r.kind === "cycle-boundary").map((b): StreakEvent => ({
      cycle: num0(b.cycle), kind: "boundary",
      roundKind: ((): StreakEvent["roundKind"] => {
        const m = prefixAtAdmit.find((r) => r.kind === "auditor-manifest" && num0(r.cycle) === num0(b.cycle));
        if (m === undefined) return "legacy";
        return (m.roundKind as StreakEvent["roundKind"]) ?? null;
      })(),
      // (audit-fix 4) Reconstructed clean from the boundary's own
      // claimed counters (streakAfter>0 ⇒ clean for its kind); the
      // fold below compares every claim against recompute and
      // diverges on forgery — the admission path refuses on it.
      clean: claimedCleanOf(b as Record<string, unknown>), recordId: String(b.id),
      claimedStreakAfter: typeof b.streakAfter === "number" ? b.streakAfter : undefined,
      claimedConfirmingUsed: typeof b.confirmingUsed === "number" ? b.confirmingUsed : undefined,
    })),
    ...prefixAtAdmit.filter((r) => r.kind === "round-abandoned").map((a): StreakEvent => ({
      cycle: num0((prefixAtAdmit.find((r) => r.id === String((a as Record<string, unknown>).manifestRecordId)) as Record<string, unknown> | undefined)?.cycle),
      kind: "abandoned", roundKind: null, clean: false, recordId: String(a.id),
    })),
  ].sort((x, y) => x.cycle - y.cycle);
  // (audit-fix 4) Prior cleanliness is RECONSTRUCTED from each
  // prior boundary's own claimed counters — the durable verdict
  // the boundary itself recorded — never by assuming clean. A
  // boundary whose claimed streakAfter>0 was clean for its kind;
  // claimed 0/0 was unclean (or a barrier). The fold then compares
  // claims against recompute; ANY divergence refuses BEFORE
  // admission (never laundered, never an admission input).
  // (audit-fix 4) The reconstructed events ARE the prior stream —
  // no provisional-clean suffix trick. Claimed counters are
  // compared by the fold; divergence refuses before admission.
  const priorState = foldStreakStream(priorStream);
  if (priorState.divergences.length > 0) {
    return { status: "refused", reason: `prior-streak-divergent:${priorState.divergences[0]!.slice(0, 120)}` };
  }
  // Derive the CURRENT exposure before minting a new admission. The
  // durable prefix may contain late usage or reconciliations that closed
  // records' observed spentUsd does not represent. Unresolved exposure
  // and incomplete coverage deny admission; caller injection is only an
  // additional denial input, never evidence that a cycle is admitted.
  let admissionExposure: ReturnType<typeof exposureLedger> = null;
  let admissionCoverageUnknown = false;
  let admissionExposureUsable = true;
  const derivedAdmissionFacts: DispatchUsageFacts[] = [];
  if (admitClosed.ledgerPrefix !== undefined && admitClosed.providerListing !== undefined) {
    const seenD = new Set<string>();
    for (const intent of admitClosed.ledgerPrefix.intents) {
      const did = String((intent as unknown as Record<string, unknown>).dispatchId ?? "");
      if (did === "" || seenD.has(did)) continue;
      seenD.add(did);
      const d = deriveDispatchFacts(admitClosed.ledgerPrefix, did, admitClosed.providerListing);
      if (d === null) {
        admissionExposureUsable = false;
      } else {
        derivedAdmissionFacts.push(d.usage);
      }
    }
  }
  if (admitClosed.coverage !== undefined && admitClosed.coverage !== null) {
    if (!Array.isArray(admitClosed.coverage)) {
      admissionExposureUsable = false;
    } else {
      for (const c of admitClosed.coverage) {
        if (!evaluateCoverage(c.facts, c.provider).covered) admissionCoverageUnknown = true;
      }
    }
  }
  // Ledger door wired but coverage evidence absent for dispatched work:
  // an empty coverage array cannot prove zero spend. When the durable
  // prefix contains dispatch intents, every one of them needs a covered
  // coverage entry; missing entries are unknown, never vacuous-complete.
  if (admitClosed.ledgerPrefix !== undefined && admitClosed.providerListing !== undefined &&
      admitClosed.ledgerPrefix.intents.length > 0) {
    const coveredIds = new Set<string>();
    if (Array.isArray(admitClosed.coverage)) {
      for (const c of admitClosed.coverage) {
        const did = String((c.facts as unknown as Record<string, unknown>).dispatchId ?? "");
        if (did !== "" && evaluateCoverage(c.facts, c.provider).covered) coveredIds.add(did);
      }
    }
    const allCovered = admitClosed.ledgerPrefix.intents.every((i) => {
      const did = String((i as unknown as Record<string, unknown>).dispatchId ?? "");
      return did === "" || coveredIds.has(did);
    });
    if (!allCovered) admissionCoverageUnknown = true;
  }
  const admissionFacts = derivedAdmissionFacts.length > 0 ? derivedAdmissionFacts : admitClosed.dispatchFacts;
  admissionExposure = admissionExposureUsable ? exposureLedger(admissionFacts, admitClosed.cycleLevelUsdMicro) : null;
  if (admissionExposure === null) admissionExposureUsable = false;
  // Review R7: when no ledger-derived facts represent prior cycles (the
  // asserted-inputs door, or history without dispatch emission), the
  // projection alone would charge zero for real historical spend. Charge
  // the closed records' observed totals as the floor in that case only —
  // when ledger facts ARE derived, the projection is authoritative and
  // closed totals must not double-count against it.
  const closedSpendFloorUsdMicro = priorSpends.reduce((a, b) => a + b, 0);
  // (sol + astra reviews, pass 3) Closed records are CUMULATIVE
  // prefix snapshots (§14.13.3 identity A: spentUsd = Σ observed over
  // ALL dispatches in the prefix + cycle-level — cycle-replay pins
  // exactly this). Summing them double-counts the overlap. The
  // honest per-cycle increment is the DELTA between successive
  // closed totals (cycle-level at mint is the caller's constant
  // input; with a constant cycleLevel the deltas telescope to the
  // latest total). Floor composition (ledger branch):
  //   spent = (no closed cycle ? cycleLevel : 0)
  //         + unattributedProj
  //         + Σ_cyc max(delta_cyc, Σ projections of dispatches
  //                     attributed to cyc)
  // where delta_cyc is closedTotal_cyc − closedTotal_prev clamped
  // at 0. The cycleLevel term appears ONLY before the first
  // close: afterwards delta_0 embeds it (see the single-entry
  // note at the floor). A cycle
  // whose projections exceed its closed delta charges the larger
  // (late-arrived/reconciled spend the closed record understates);
  // an unrepresented cycle charges its delta. Unattributed dispatches
  // (no intent cycle) charge outside the per-cycle max ONLY when
  // their cycle is not closed — if their spend is already inside a
  // closed total, the delta covers it and charging again would
  // double-count. Without the ledger door there is no cycle
  // attribution, so the floor falls back to max(projection,
  // clamped-delta sum of the cumulative closed totals) — the
  // projection already carries cycleLevel, so the fallback
  // charges it exactly once on every history shape.
  const projectionUsdMicro = admissionExposure?.cycleProjectionUsdMicro ?? 0;
  let currentCycleCapUsdMicro: number;
  if (admitClosed.ledgerPrefix !== undefined && admitClosed.providerListing !== undefined && admissionExposure !== null) {
    const cycleOfDispatch = new Map<string, number>();
    for (const intent of admitClosed.ledgerPrefix.intents) {
      const o = intent as unknown as Record<string, unknown>;
      const did = String(o.dispatchId ?? "");
      const cyc = typeof o.cycle === "number" && Number.isSafeInteger(o.cycle) ? o.cycle : null;
      if (did !== "" && cyc !== null && !cycleOfDispatch.has(did)) cycleOfDispatch.set(did, cyc);
    }
    const closedCycles = [...new Set(priorCycles.map((r) => num0(r.cycle)))].sort((a, b) => a - b);
    const closedSet = new Set(closedCycles);
    const projByCycle = new Map<number, number>();
    let unattributedProj = 0;
    for (const p of admissionExposure.perDispatch) {
      const charge = p.arm === "quarantined" || p.arm === "unknown" ? p.heldFloorUsdMicro : p.initialProjUsdMicro;
      const cyc = cycleOfDispatch.get(p.dispatchId);
      if (cyc === undefined) {
        // No intent attribution: charge only when the dispatch
        // belongs to no closed cycle — otherwise its spend already
        // sits inside some closed total's delta.
        unattributedProj += charge;
      } else if (closedSet.has(cyc)) {
        projByCycle.set(cyc, (projByCycle.get(cyc) ?? 0) + charge);
      } else {
        unattributedProj += charge;
      }
    }
    // Cumulative-delta per closed cycle (latest record per cycle;
    // duplicate closes for one cycle: the LAST in append order is
    // the mint-rule winner — priorCycles preserves append order).
    const closedTotalOf = (cyc: number): number => {
      let total = 0;
      for (const r of priorCycles) if (num0(r.cycle) === cyc) total = num0(r.spentUsd);
      return total;
    };
    // cycleLevel single-entry, per-cycle max-aware (ember
    // review6): identity A embeds cycleLevel in EVERY closed
    // total (constant, so deltas after the first cancel it), and
    // per-dispatch projections NEVER carry it. The plain per-cycle
    // charge max(delta, proj) therefore drops cycleLevel whenever
    // proj_0 evicts delta_0 (late-arrived spend the closed record
    // understates) — and a shrunk first total (total_0 < cycleLevel,
    // forged history) carries less than cycleLevel inside delta_0.
    // Honest cycle-0 charge separates the embedded constant first:
    //   charge_0 = cycleLevel + max(max(0, delta_0 - cycleLevel), proj_0)
    // which is delta_0 when delta wins honestly, proj_0+cycleLevel
    // when proj evicts, and cycleLevel+proj_0 when the first total
    // shrank below cycleLevel. Before ANY close there is no
    // delta_0, so the same constant enters from the caller's input
    // (the `closedCycles.length === 0` term). Later cycles: deltas
    // cancel the constant — plain max. Latent in production while
    // the caller passes 0 (supervise.ts). Pins:
    // g36-r7-cyclelevel (embedded), g36-r7-cyclelevel-first (no
    // close yet), g36-r7-cyclelevel-evict (proj evicts delta_0).
    const cycleLevel = admitClosed.cycleLevelUsdMicro;
    let perCycleFloor = unattributedProj + (closedCycles.length === 0 ? cycleLevel : 0);
    let prevClosedTotal = 0;
    for (const cyc of closedCycles) {
      const total = closedTotalOf(cyc);
      const delta = Math.max(0, total - prevClosedTotal);
      const proj = projByCycle.get(cyc) ?? 0;
      if (cyc === closedCycles[0]) {
        perCycleFloor += cycleLevel + Math.max(Math.max(0, delta - cycleLevel), proj);
      } else {
        perCycleFloor += Math.max(delta, proj);
      }
      prevClosedTotal = total;
    }
    // Unattributed projections for dispatches already inside closed
    // totals would double-count; they are charged above ONLY via
    // unattributedProj for cycles that are NOT closed. A dispatch
    // with NO intent at all cannot be attributed — fail closed by
    // charging it (overcharge denies admission; undercharge would
    // launder spend).
    currentCycleCapUsdMicro = perCycleFloor;
  } else {
    // Asserted fallback (ember review): charge the clamped-delta sum
    // Σ max(0, total_cyc − total_prev) of the cumulative closed
    // totals — never weaker than the latest total, and honest for
    // non-monotonic/forged histories (a shrunk total contributes 0,
    // it cannot refund earlier charge).
    let deltaSum = 0;
    let prevTotal = 0;
    for (const cyc of [...new Set(priorCycles.map((r) => num0(r.cycle)))].sort((a, b) => a - b)) {
      let total = 0;
      for (const r of priorCycles) if (num0(r.cycle) === cyc) total = num0(r.spentUsd);
      deltaSum += Math.max(0, total - prevTotal);
      prevTotal = total;
    }
    const latestClosedTotal = priorCycles.length > 0 ? deltaSum : closedSpendFloorUsdMicro;
    currentCycleCapUsdMicro = Math.max(projectionUsdMicro, latestClosedTotal);
  }
  const admissionUnknownSpend =
    reqIn.admitted === false ||
    !admissionExposureUsable ||
    admissionCoverageUnknown ||
    admissionExposure?.admissionUnknown === true;
  const quarantineAtAdmit = admissionExposure?.perDispatch.some((p) => p.arm === "quarantined") ?? false;

  let admission: ReturnType<typeof admitNextCycle>;
  let admitRecordId: string;
  if (standingAdmitForCycle !== undefined) {
    // A prepared/restarted cycle already has its admission decision. Do
    // not recompute it against its own open interval, and do not accept a
    // standing denial as authority to continue partition/manifest work.
    if (standingAdmitForCycle.admitted !== true) {
      return { status: "budget-exhausted", verdictId: String(standingAdmitForCycle.id), boundaryId: String(standingAdmitForCycle.id) };
    }
    admission = { admitted: true, estimateUsdMicro: num0(standingAdmitForCycle.estimateUsd) };
    admitRecordId = String(standingAdmitForCycle.id);
  } else {
    const bootAtAdmit = depsIn.bootSample();
    admission = admitNextCycle({
      policy: budgetPolicy, nextCycle: reqIn.cycle,
      spentUsdMicro: currentCycleCapUsdMicro,
      elapsedS: priorElapsed,
      priorCycleSpendsUsdMicro: priorIncrementalSpends,
      unknownSpend: admissionUnknownSpend, unknownElapsed: elapsedDeriv.unknownElapsed, quarantineStanding: quarantineAtAdmit,
      confirmingUsed: priorState.confirmingUsed,
    });
    const admitRec = mintAdmitRecord({
      ts: now(), episodeId: depsIn.episodeId, cycle: reqIn.cycle,
      decision: admission, spentUsdMicro: 0, elapsedS: 0,
      confirming: priorState.hasCandidate,
      monoMsAtAdmit: admission.admitted ? bootAtAdmit.monoMs : 0,
      bootIdAtAdmit: admission.admitted ? bootAtAdmit.bootId : UNPROVEN_BOOT_ID,
      standingAdmits,
    });
    if (admitRec === null) return { status: "refused", reason: "admit-mint-refused (duplicate or invalid)" };
    log.append(admitRec as unknown as BoundaryTxRecord);
    admitRecordId = admitRec.id;
    // (audit-fix 1) ADMISSION GATE: a denied cycle mints the admit
    // record (budget-exhausted evidence) and STOPS — no partition,
    // no manifest, no auditor spawn, no dispatch work. The verdict
    // needs-owner/budget-exhausted path runs through the boundary
    // transaction only for ADMITTED cycles; denied returns here.
    if (!admission.admitted) {
      return { status: "budget-exhausted", verdictId: admitRecordId, boundaryId: admitRecordId };
    }
  }
  // (partition — wave-start via the findings door (PTA-1 boundary);
  // the host never imports src/partition/* directly)
  let partitionRecord: PartitionRecord;
  if (standingPartition !== undefined) {
    partitionRecord = standingPartition;
  } else {
    try {
      const wave = appendWaveStartViaDoor(log as never, {
        id: mintUlid(), ts: now(), episodeId: depsIn.episodeId, cycle: reqIn.cycle,
        baseCommit: reqIn.baseCommit, taskId: reqIn.taskId,
        computedOverRecordId: reqIn.computedOverRecordId,
      }, (reqIn.partitionPrefix ?? []) as never);
      partitionRecord = wave.record;
    } catch (e) {
      if (e instanceof WaveStartDoorRefusal) {
        return { status: "refused", reason: `partition-build:refused:${e.code}:${e.message.slice(0, 80)}` };
      }
      return { status: "refused", reason: `partition-build:refused:${e instanceof Error ? e.message.slice(0, 80) : "error"}` };
    }
  }
  // (manifest open — G3-4; snapshot-bound delivery asserted by digest.
  //  A standing manifest for this cycle (crash rerun) is REUSED —
  //  re-opening would mint a second manifest for one cycle.)
  type OpenedOk = Extract<ReturnType<typeof openManifest>, { status: "opened" }>;
  let opened: OpenedOk;
  if (standingManifest !== undefined) {
    // delivery bytes come from the verified snapshot store, never the live path
    // (classifySnapshotRecovery imported at module top)
    const rec = classifySnapshotRecovery(depsIn.episodeRoot, standingManifest.targetDigest.replace(/^sha256:/, ""), false);
    if (rec.status !== "resumable") return { status: "refused", reason: `manifest-open:${rec.status}` };
    opened = {
      status: "opened", manifest: standingManifest, roundKind: standingManifest.roundKind ?? null,
      targetDigest: standingManifest.targetDigest, snapshotBytes: rec.bytes, snapshotReused: true,
    };
  } else {
    const o = openManifest({
      workspaceRoot: depsIn.episodeRoot, targetPath: reqIn.targetPath,
      contractTextPaths: [...policy.contractTextPaths],
      assignments: reqIn.assignments, cycle: reqIn.cycle, episodeId: depsIn.episodeId,
    }, {
      ...depsIn.manifestOpen,
      appendManifest: (rec) => { log.append(rec as unknown as BoundaryTxRecord); },
    });
    if (o.status !== "opened") {
      return { status: "refused", reason: `manifest-open:${o.status}:${o.reason}` };
    }
    opened = o;
  }
  if (shaHex(opened.snapshotBytes) !== opened.targetDigest.slice(7)) {
    return { status: "refused", reason: "snapshot-delivery-mismatch" };
  }
  if (prepareOnly) {
    return {
      status: "prepared",
      cycle: reqIn.cycle,
      manifest: opened.manifest,
      targetDigest: opened.targetDigest,
      snapshotBytes: Buffer.from(opened.snapshotBytes),
      manifestRecordId: opened.manifest.id,
    };
  }
  // (auditor dispatch — step 4: real sessions when wired; the
  //  dispatched completions/retries REPLACE asserted inputs below)
  let dispatchedCompletions: AuditorRoundCompletionRecord[] | null = null;
  let dispatchedRetries: AuditorRoundRetryRecord[] = [];
  if (depsIn.auditorDispatch !== undefined) {
    const dispatched = dispatchAuditors(opened.manifest, opened.snapshotBytes, {
      ...depsIn.auditorDispatch,
      appendReceipt: (rec) => { log.append(rec as unknown as BoundaryTxRecord); },
      existingFramed: () => (log.replay().records.filter((r) => r.kind === "submission-receipt") as never),
      takenIds: () => new Set((log.replay().records.filter((r) => r.kind === "submission-receipt").map((r) => r.id))),
      appendCompletion: (rec) => { log.append(rec as unknown as BoundaryTxRecord); },
      appendRetry: (rec) => { log.append(rec as unknown as BoundaryTxRecord); },
      episodeRoot: depsIn.episodeRoot,
    });
    if ("refused" in dispatched) return { status: "refused", reason: `auditor-dispatch:${dispatched.refused}` };
    dispatchedCompletions = [...dispatched.completions];
    dispatchedRetries = [...dispatched.retries];
  }
  // (receipts — G3-0 producer over auditor submissions; skipped when
  //  dispatch already receipted every submission)
  const receiptOutcomes: ReceiptOutcome[] = dispatchedCompletions !== null ? [] : [];
  for (const sub of dispatchedCompletions !== null ? [] : reqIn.auditorSubmissions) {
    try {
      receiptOutcomes.push(produceReceipt({
        appendReceipt: (rec) => { log.append(rec as unknown as BoundaryTxRecord); },
        existingFramed: () => (log.replay().records.filter((r) => r.kind === "submission-receipt") as never),
        takenIds: () => new Set((log.replay().records.filter((r) => r.kind === "submission-receipt").map((r) => r.id))),
      }, depsIn.episodeRoot, {
        episodeId: depsIn.episodeId, assignmentId: sub.assignmentId, submissionId: sub.submissionId ?? null,
        capture: captureSubmission(sub.bytes), now: now(),
      }));
    } catch (e) {
      // A producer throw (e.g. framed-without-id from a mis-wired
      // caller) is a typed refusal, never an uncaught mid-cycle crash
      // after the manifest already stands.
      return { status: "refused", reason: `receipt-producer:${e instanceof Error ? e.message.slice(0, 80) : "error"}` };
    }
  }
  if (receiptOutcomes.some((o) => o.status === "submission-conflict")) {
    return { status: "refused", reason: "submission-conflict:needs-owner" };
  }
  // (evaluate + boundary transaction — G3-5; terminals+closed FIXTURE door)
  const prefixNow = log.replay().records as unknown as BoundaryTxRecord[];
  const byKind = (k: string) => prefixNow.filter((r) => r.kind === k);
  const findings = byKind("audit-finding") as unknown as AuditFinding[];
  const updates = byKind("audit-finding-update") as unknown as AuditFindingUpdate[];
  const manifestRec = opened.manifest;
  const ledger = buildReceiptLedger(prefixNow as never);
  // Coverage evaluated BEFORE cleanliness so unproven dispatches
  // surface as unknown-spend in the needs-owner projection too.
  let coverageUnknownEarly = false;
  if (admitClosed.coverage !== undefined && admitClosed.coverage !== null && Array.isArray(admitClosed.coverage)) {
    for (const c of admitClosed.coverage) {
      if (!evaluateCoverage(c.facts, c.provider).covered) coverageUnknownEarly = true;
    }
  }
  // Step 2 derivation + exposure fold (before cleanliness: the seam
  // consumes quarantine/unknown from it).
  if (admitClosed.coverage !== undefined && admitClosed.coverage !== null && !Array.isArray(admitClosed.coverage)) {
    return { status: "refused", reason: "coverage-facts-malformed" };
  }
  const coverageUnknown = coverageUnknownEarly;
  let effectiveFacts = admitClosed.dispatchFacts;
  if (admitClosed.ledgerPrefix !== undefined && admitClosed.providerListing !== undefined) {
    const derived: DispatchUsageFacts[] = [];
    const seenDispatch = new Set<string>();
    for (const intent of admitClosed.ledgerPrefix.intents) {
      const did = String((intent as unknown as Record<string, unknown>).dispatchId ?? "");
      if (did === "" || seenDispatch.has(did)) continue;
      seenDispatch.add(did);
      const d = deriveDispatchFacts(admitClosed.ledgerPrefix, did, admitClosed.providerListing);
      if (d !== null) derived.push(d.usage);
    }
    if (derived.length > 0) effectiveFacts = derived;
  }
  const exposure0 = exposureLedger(effectiveFacts, admitClosed.cycleLevelUsdMicro);
  if (exposure0 === null) return { status: "refused", reason: "exposure-fold-refused (hostile/overflow)" };
  const exposure = coverageUnknown
    ? { ...exposure0, admissionUnknown: true, heldExposureUsdMicro: exposure0.heldExposureUsdMicro }
    : exposure0;
  // Derived cleanliness inputs (no placeholders):
  //  - escapesOpen: partition escape fold over this prefix (door).
  //  - faultsOpen: history-integrity-fault records minus those with a
  //    durable history-integrity-disposition in the prefix.
  //  - artifactTie: candidate-artifact binding — a run ties to the
  //    candidate iff its executedArtifactDigest equals the manifest
  //    targetDigest hex (bare sha), the NDR-s baseline the view uses.
  //  - pendingQueue: full queue entries when supplied, else the
  //    light fold view (req.queueEntries).
  const escapeFold = foldEscapesViaDoor(prefixNow as never[], depsIn.episodeId);
  const dispositionedFaultIds = new Set(
    (byKind("history-integrity-disposition") as unknown as { faultId?: unknown }[])
      .map((d) => (typeof d.faultId === "string" ? d.faultId : null))
      .filter((x): x is string => x !== null),
  );
  const faultsOpen = (byKind("history-integrity-fault") as unknown as { id?: unknown }[])
    .map((f) => (typeof f.id === "string" ? f.id : null))
    .filter((x): x is string => x !== null && !dispositionedFaultIds.has(x));
  const manifestTargetHex = typeof manifestRec.targetDigest === "string"
    ? manifestRec.targetDigest.replace(/^sha256:/, "")
    : null;
  const queueEntriesForPending = reqIn.queueFullEntries ?? reqIn.queueEntries ?? [];
  // Review R5: current-cycle elapsed posture, computed BEFORE cleanliness
  // so an unproven current span (missing/unproven boot, mono regression,
  // unreadable span) blocks cleanliness and the verdict — not merely the
  // seam label after the fact.
  const admitRecForElapsedEarly = (log.replay().records.find((r) => r.kind === "cycle" && (r as unknown as Record<string, unknown>).phase === "admit" && (r as unknown as Record<string, unknown>).cycle === reqIn.cycle) ?? null) as unknown as Record<string, unknown> | null;
  // (astra pass 3) ONE closing posture, sampled before cleanliness
  // and REUSED at close below — a close-only regression must use
  // the same evidence cleanliness and the seam both consume.
  const closeSampleEarly = depsIn.bootSample();
  const closingTsEarly = now();
  const admitBootIdEarly = typeof admitRecForElapsedEarly?.bootId === "string" ? admitRecForElapsedEarly.bootId : null;
  const admitMonoEarly = typeof admitRecForElapsedEarly?.monoMsAtAdmit === "number" ? admitRecForElapsedEarly.monoMsAtAdmit : null;
  const currentCycleElapsedUnknown =
    admitRecForElapsedEarly === null ||
    typeof admitRecForElapsedEarly.ts !== "number" ||
    closingTsEarly < (admitRecForElapsedEarly.ts as number) ||
    admitBootIdEarly === null || admitBootIdEarly === "" || admitBootIdEarly === UNPROVEN_BOOT_ID ||
    closeSampleEarly.bootId === "" || closeSampleEarly.bootId === UNPROVEN_BOOT_ID ||
    (admitMonoEarly !== null && admitBootIdEarly === closeSampleEarly.bootId && closeSampleEarly.monoMs < admitMonoEarly);
  const reloadFacts = admitClosed.ledgerPrefix !== undefined && admitClosed.providerListing !== undefined;
  const cleanliness = evaluateRoundCleanliness({
    manifest: manifestRec,
    completions: dispatchedCompletions ?? reqIn.completions, retries: dispatchedCompletions !== null ? dispatchedRetries : (reqIn.retries ?? []),
    findings, updates,
    reproRuns: byKind("repro-run") as unknown as ReproRun[],
    ownerActs: byKind("owner-act") as unknown as OwnerAct[],
    holds: byKind("finding-hold") as unknown as FindingHoldRecord[],
    lifts: byKind("finding-hold-lift") as unknown as FindingHoldLiftRecord[],
    settlements: byKind("residual-cure-settlement") as unknown as ResidualCureSettlement[],
    ledger, policy,
    implementerModel: reqIn.implementerModel, implementerFamily: reqIn.implementerFamily,
    boundaryPosition: Number.MAX_SAFE_INTEGER, restartReconciled: [...(reqIn.restartReconciled ?? [])],
    // (audit-fix 3) Escape-fold integrity faults BLOCK (any entry —
    // the fold's own contract): open escapes + integrity faults are
    // both blocking evidence, never just the open set.
    escapesOpen: [...escapeFold.openEscapeIds, ...escapeFold.integrityFaultRecordIds],
    faultsOpen,
    artifactTie: manifestTargetHex === null
      ? undefined
      : (_f: AuditFinding, r: ReproRun) => typeof r.executedArtifactDigest === "string" && r.executedArtifactDigest === manifestTargetHex,
    seam: {
      unknownSpend: coverageUnknownEarly,
      // Review R5: re-derive elapsed INCLUDING this cycle's span once the
      // closed sample exists (computed below at seam build); the
      // pre-admission derivation excludes this cycle by construction.
      unknownElapsed: elapsedDeriv.unknownElapsed || currentCycleElapsedUnknown,
      quarantineStanding: exposure.perDispatch.some((d) => d.arm === "quarantined"),
      remoteTerminalUnproven: coverageUnknownEarly,
      // (audit-fix 5) Unproven queue view reads OPEN, never empty.
      pendingQueueNonempty: reqIn.queueUnproven === true ? true : derivePendingQueue(queueEntriesForPending as never).nonempty,
      refusalFilingMissing: deriveRefusalFiling(prefixNow as never, derivedFindingIdFor).refusalFilingMissing,
      normRatificationOpen: deriveNormRatification(findings, reqIn.normStates ?? {}, reqIn.openP13Blockers ?? []).normRatificationOpen,
    },
  });
  void reloadFacts;
  // Durable streak stream (derived, never asserted): prior boundaries
  // carry their OWN manifest roundKinds + claimed counters (divergence
  // refuses downstream); abandonments resolve to their manifest cycle.
  const manifestByCycle = new Map<number, Record<string, unknown>>();
  for (const r of prefixNow as unknown as Record<string, unknown>[]) {
    if (r.kind === "auditor-manifest" && typeof r.cycle === "number") manifestByCycle.set(r.cycle, r);
  }
  const roundKindOfManifest = (cycle: number): StreakEvent["roundKind"] => {
    const m = manifestByCycle.get(cycle);
    if (m === undefined) return "legacy";
    return Object.prototype.hasOwnProperty.call(m, "roundKind")
      ? (m.roundKind as StreakEvent["roundKind"])
      : "legacy";
  };
  const priorBoundaries = byKind("cycle-boundary") as unknown as Record<string, unknown>[];
  const abandoned = byKind("round-abandoned") as unknown as Record<string, unknown>[];
  const currentRoundKind: StreakEvent["roundKind"] = Object.prototype.hasOwnProperty.call(manifestRec, "roundKind")
    ? ((manifestRec.roundKind ?? null) as StreakEvent["roundKind"])
    : "legacy";
  // Prior-round cleanliness is derived by FOLDING the prior stream
  // itself (with claimed counters compared along the way): a forged
  // boundary claiming streakAfter=5 recomputes to its honest value
  // and diverges — refusing this build — instead of laundering
  // through a `streakAfter > 0` shortcut that skips the compare.
  // Legacy rounds (no manifest) are barriers in the fold, so their
  // claimed counters compare against the post-barrier recompute.
  const priorEvents: StreakEvent[] = [
    ...priorBoundaries.map((b): StreakEvent => {
      const cyc = num0(b.cycle);
      return {
        cycle: cyc, kind: "boundary", roundKind: roundKindOfManifest(cyc),
        clean: claimedCleanOf(b), recordId: String(b.id),
        claimedStreakAfter: typeof b.streakAfter === "number" ? b.streakAfter : undefined,
        claimedConfirmingUsed: typeof b.confirmingUsed === "number" ? b.confirmingUsed : undefined,
      };
    }),
    ...abandoned.map((a): StreakEvent => {
      const m = (prefixNow as unknown as Record<string, unknown>[]).find((r) => r.id === String(a.manifestRecordId));
      return {
        cycle: m !== undefined && typeof m.cycle === "number" ? m.cycle : reqIn.cycle,
        kind: "abandoned", roundKind: null, clean: false, recordId: String(a.id),
      };
    }),
  ].sort((x, y) => x.cycle - y.cycle);
  // (audit-fix 4) PriorEvents already carry reconstructed cleanliness
  // (claimed streakAfter>0); the fold compares every claim against
  // recompute — a forged claim diverges and the build refuses.
  const stream: StreakEvent[] = [
    ...priorEvents,
    { cycle: reqIn.cycle, kind: "boundary" as const, roundKind: currentRoundKind, clean: cleanliness.clean, recordId: "pending" },
  ].sort((x, y) => x.cycle - y.cycle);
  const state = foldStreakStream(stream);
  if (state.divergences.length > 0) {
    return { status: "refused", reason: `streak-divergent:${state.divergences[0]!.slice(0, 120)}` };
  }
  // terminals+closed (G4-real): fold THIS cycle's dispatch facts,
  // mint the closed record (spent = FULL observed, §14.13.3 record
  // identity A), and build the seam from the exposure ledger —
  // consumed and VERIFIED by the transaction's verifySeam.
  // Elapsed/boot are SAMPLED evidence (never constants): the closed
  // sample comes from the injected bootSample door at close; elapsed
  // is the wall span admit.ts→closed.ts (§14.13.4a) when the admit
  // record is readable, else 0 with unknownElapsed standing.
  const admitRecForElapsed = admitRecForElapsedEarly;
  const closedTs = closingTsEarly;
  // (audit-fix 3b) Unreadable span ⇒ elapsed UNKNOWN (seam resolves
  // as unknownElapsed from elapsedDeriv, re-derived INCLUDING this
  // cycle's closed record below), never a fabricated 0-resolved.
  const admitBootId = typeof admitRecForElapsed?.bootId === "string" ? admitRecForElapsed.bootId : null;
  const admitMonoAtClose = typeof admitRecForElapsed?.monoMsAtAdmit === "number" ? admitRecForElapsed.monoMsAtAdmit : null;
  const spanReadable = admitRecForElapsed !== null && typeof admitRecForElapsed.ts === "number" && closedTs >= admitRecForElapsed.ts;
  const elapsedThisCycleS = spanReadable ? Math.floor((closedTs - (admitRecForElapsed!.ts as number)) / 1000) : 0;
  // (astra pass 3) Reuse the pre-cleanliness close sample: cleanliness,
  // the streak fold, and the seam all consume ONE closing posture.
  const closeSample = closeSampleEarly;
  // (astra review) The seam's resolved-elapsed claim must also hold
  // under the ACTUAL close sample: same-boot mono regression at
  // close leaves elapsed unresolved (cleanliness already used the
  // early sample; the seam must not upgrade it to resolved).
  const closeMonoRegressed =
    admitMonoAtClose !== null && admitBootId !== null && admitBootId !== UNPROVEN_BOOT_ID &&
    closeSample.bootId === admitBootId && closeSample.monoMs < admitMonoAtClose;
  const closedRec = mintClosedRecord({
    ts: closedTs, episodeId: depsIn.episodeId, cycle: reqIn.cycle,
    admitted: admission.admitted,
    spentUsdMicro: exposure.perDispatch.reduce((a, d) => a + d.observedInitialUsdMicro + d.observedRecoveryUsdMicro, 0) + admitClosed.cycleLevelUsdMicro,
    unknownSpendUsdMicro: exposure.admissionUnknown ? exposure.heldExposureUsdMicro : 0,
    elapsedS: elapsedThisCycleS, confirming: priorState.hasCandidate,
    bootId: closeSample.bootId, monoMsAtClose: closeSample.monoMs,
  });
  if (closedRec === null) return { status: "refused", reason: "closed-mint-refused" };
  log.append(closedRec as unknown as BoundaryTxRecord);
  const boundarySample = depsIn.bootSample();
  const seamWithPartition = {
    admitRecordId, closedRecordId: closedRec.id, partitionRecordId: partitionRecord.id,
    admission: { decision: admission.admitted ? "admitted" : "denied", reasons: [admitRecordId, closedRec.id] },
    // resolved claims need >=1 resolving evidence ref (W1 vacuous rule):
    // the closed record itself anchors a fully-resolved exposure.
    // Unresolved claims anchor on the closed record too — seam
    // evidence refs must resolve to PREFIX RECORDS (verifySeam);
    // dispatchIds are not record ids and refused every unknown-spend
    // boundary (the R1 pin caught this: refreshed unknown spend
    // could never land a needs-owner boundary).
    unknownSpend: { state: exposure.admissionUnknown ? "unresolved" : "resolved", evidenceRefs: [closedRec.id] },
    // (audit-fix 3b) An unreadable span leaves elapsed unresolved —
    // never "resolved" on the admit id alone. A missing/unproven admit
    // boot id or an unproven close boot id likewise leaves it unresolved.
    unknownElapsed: spanReadable && !closeMonoRegressed && admitBootId !== null && admitBootId !== UNPROVEN_BOOT_ID &&
      closeSample.bootId !== UNPROVEN_BOOT_ID && closeSample.bootId !== ""
      ? { state: "resolved", evidenceRefs: [admitRecordId] }
      : { state: "unresolved", evidenceRefs: [] },
    quarantine: { state: exposure.perDispatch.some((d) => d.arm === "quarantined") ? "standing" : "none", evidenceRefs: exposure.perDispatch.filter((d) => d.arm === "quarantined").map((d) => closedRec.id) },
    bootIdAtClose: closeSample.bootId, monoMsAtClose: closeSample.monoMs,
    bootIdAtBoundary: boundarySample.bootId, monoMsAtBoundary: boundarySample.monoMs,
  };
  // Boundary inputs derived from the durable prefix (no constants):
  // queue drain views from standing owner-acts + supplied full
  // entries; evaluated inputs are the cleanliness-relevant durable
  // records with their dispositions; families from the policy table
  // over completed assignments; completions are this cycle's
  // effective completion record ids.
  const prefixAtBoundary = log.replay().records as unknown as Record<string, unknown>[];
  const ownerActsAtBoundary = prefixAtBoundary.filter((r) => r.kind === "owner-act");
  const logActViews = ownerActsAtBoundary.map((a) => ({
    channelOpenRecordId: String(a.channelOpenRecordId ?? ""),
    channelId: String(a.channelId ?? ""),
    actId: String(a.actId ?? ""),
    queueReceiptId: String(a.queueReceiptId ?? ""),
    payload: typeof a.payload === "string" ? a.payload : canonicalValue((a.payload ?? {}) as Record<string, unknown>),
  }));
  const alreadyLoggedReceiptIds = ownerActsAtBoundary
    .map((a) => (typeof a.queueReceiptId === "string" ? a.queueReceiptId : null))
    .filter((x): x is string => x !== null);
  // Channel collisions + closed fault identities from the prefix fold.
  const channelOpens = prefixAtBoundary.filter((r) => r.kind === "channel-open");
  const seenChannelIds = new Map<string, string[]>();
  for (const co of channelOpens) {
    const cid = String(co.channelId ?? "");
    const list = seenChannelIds.get(cid) ?? [];
    list.push(String(co.id ?? ""));
    seenChannelIds.set(cid, list);
  }
  const duplicateChannelOpenRecordIds = [...seenChannelIds.values()]
    .filter((l) => l.length > 1).flat().sort();
  const closedFaultIdentities = (prefixAtBoundary.filter((r) => r.kind === "history-integrity-disposition") as Record<string, unknown>[])
    .map((d) => {
      const fault = prefixAtBoundary.find((r) => r.id === String(d.faultId));
      if (fault === undefined) return null;
      const affected = typeof fault.affectedRecordId === "string" ? fault.affectedRecordId : null;
      return affected === null ? null : `${String(fault.faultKind ?? "")}:${affected}`;
    })
    .filter((x): x is string => x !== null);
  const queueFull = reqIn.queueFullEntries ?? [];
  const effectiveCompletions = dispatchedCompletions ?? reqIn.completions;
  const effectiveRetries = dispatchedCompletions !== null ? dispatchedRetries : (reqIn.retries ?? []);
  const completionRecordIds = effectiveCompletions.map((c) => String(c.id));
  const familiesTable = (policy.families ?? {}) as Record<string, string>;
  const roundFamilies = [...new Set(
    (manifestRec.assignments ?? [])
      .filter((a) => cleanliness.assignmentOutcomes[a.assignmentId] === "completed")
      .map((a) => familiesTable[a.model])
      .filter((f): f is string => typeof f === "string" && f !== ""),
  )].sort();
  const evaluatedInputs: [string, string][] = [];
  for (const r of prefixAtBoundary) {
    const id = String(r.id ?? "");
    if (id === "") continue;
    if (r.kind === "audit-finding") evaluatedInputs.push([id, `finding:${String(r.route ?? "")}:${String(r.severity ?? "")}`]);
    else if (r.kind === "audit-finding-update") evaluatedInputs.push([id, `update:${String(r.to ?? "")}`]);
    else if (r.kind === "repro-run") evaluatedInputs.push([id, `repro:${String(r.result ?? "")}`]);
    else if (r.kind === "owner-act") evaluatedInputs.push([id, `act:${String(r.op ?? "")}`]);
  }
  // A5: a transaction REFUSAL (forged seam, divergent counters, bad
  // boot sample) is a typed cycle refusal here — never a throw into
  // the host loop. AmbiguousAppendError still propagates (caller
  // poisons/reopens/replays before any ack — by contract).
  let tx: ReturnType<typeof runBoundaryTransaction>;
  try {
    tx = runBoundaryTransaction(log, {
    episodeId: depsIn.episodeId, cycle: reqIn.cycle, ts: now(),
    queueEntries: queueFull, scanInput: {
      acts: logActViews,
      duplicateChannelOpenRecordIds,
      closedFaultIdentities,
    },
    alreadyLoggedReceiptIds, quiesceWaitMaxMs: reqIn.quiesceWaitMaxMs ?? 1000,
    build: {
      episodeId: depsIn.episodeId, cycle: reqIn.cycle,
      policy, policyRevision: ensured.revision,
      policyDigest: ensured.digest,
      partitionRecord: partitionRecord as unknown,
      partitionRecordId: partitionRecord.id,
      cleanliness, state, roundKind: (currentRoundKind === "legacy" ? null : currentRoundKind) ?? null, roundManifest: manifestRec,
      seam: seamWithPartition as never,
      // fresh replay (includes partition + G4 admit/closed appended above)
      seamPrefix: log.replay().records.map((r) => ({ id: String(r.id), kind: String(r.kind), phase: typeof (r as Record<string, unknown>).phase === "string" ? ((r as Record<string, unknown>).phase as string) : null, cycle: typeof (r as Record<string, unknown>).cycle === "number" ? ((r as Record<string, unknown>).cycle as number) : null, episodeId: typeof (r as Record<string, unknown>).episodeId === "string" ? ((r as Record<string, unknown>).episodeId as string) : null })),
      admitted: admission.admitted,
      bootIdAtClosed: closeSample.bootId, monoMsAtClosed: closeSample.monoMs,
      evaluatedInputs,
      implementerFamily: reqIn.implementerFamily ?? "unknown",
      roundFamilies, completionRecordIds, openBlockers: [...cleanliness.openBlockers],
      foldSummary: { foldSummaryVersion: 1, warnings: [] },
      streamEvents: stream,
    } as never,
  }, {
    closeManifest: () => { /* manifest already closed at open (closed:true) */ },
    appendTerminalsAndClosed: () => ({ seam: seamWithPartition }),
    effectsForAct: () => [],
    bootSample: depsIn.bootSample,
    now,
    });
  } catch (e) {
    if (e instanceof BoundaryTxRefusedError) return { status: "refused", reason: `boundary-refused:${e.fails.join(";").slice(0, 120)}` };
    throw e;
  }
  void seamWithPartition;
  if (tx.status === "blocked") return { status: "refused", reason: `boundary-blocked:class-B:${tx.outstanding.join(",")}` };
  return { status: tx.verdict.verdict, verdictId: tx.verdict.id, boundaryId: tx.boundary.id };
}

export function fixtureDirGuard(episodeRoot: string): void {
  mkdirSync(path.join(episodeRoot, "policies"), { recursive: true });
  void readFileSync; void existsSync;
}
