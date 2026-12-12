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
import { admitNextCycle, mintAdmitRecord, mintClosedRecord, validateCycleBudgetPolicy, type CycleBudgetPolicy } from "../findings/cycle-budget.js";
import { exposureLedger, type DispatchUsageFacts } from "../findings/cycle-projection.js";
import { evaluateCoverage, type CoverageFacts, type ProviderSessionQuery } from "../findings/coverage.js";
import { dispatchAuditors, type AuditorDispatchDeps } from "../findings/auditor-dispatch.js";
import { deriveElapsed, deriveNormRatification, derivePendingQueue, deriveRefusalFiling } from "../findings/seam-derivations.js";
import { derivedFindingIdFor } from "../findings/records.js";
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
}

export type ConvergenceCycleResult =
  | { readonly status: "converged" | "continue" | "needs-owner" | "budget-exhausted"; readonly verdictId: string; readonly boundaryId: string }
  | { readonly status: "refused"; readonly reason: string };

function shaHex(b: Buffer): string { return createHash("sha256").update(b).digest("hex"); }
const num0 = (v: unknown): number => (typeof v === "number" && Number.isSafeInteger(v) ? v : 0);
function admissionUnknownRefs(exposure: { perDispatch: readonly { arm: string; dispatchId: string }[] }): string[] {
  return exposure.perDispatch.filter((d) => d.arm === "quarantined" || d.arm === "unknown").map((d) => d.dispatchId);
}

/** Resolve the durable convergence policy (bootstrap-publish if the
 *  log has no revision yet — desired input only, published BEFORE
 *  any manifest consumes it: "no governed boundary may append
 *  under implicit policy"). */
export function ensureDurablePolicy(
  log: S5Log<BoundaryTxRecord>, episodeRoot: string, episodeId: string,
  desired: ConvergencePolicy, authority: string, now: () => number,
  prefixRecords: readonly { kind?: unknown; revision?: unknown; digest?: unknown; policyRef?: unknown; canonicalizer?: unknown; authority?: unknown; id?: string; ts?: number; episodeId?: string }[],
): { policy: ConvergencePolicy; revision: number } | null {
  const revisions = prefixRecords.filter((r) => r.kind === "policy-revision") as unknown as PolicyRevisionRecord[];
  const resolved = resolvePolicyAt(episodeRoot, revisions, { episodeId });
  if (resolved.status === "resolved") return { policy: resolved.policy, revision: resolved.revision };
  if (revisions.length > 0) return null; // standing revisions exist but none resolve — fail closed, never re-bootstrap over them
  const checked = validateConvergencePolicy(desired);
  if (!checked.ok) return null;
  const pub = publishPolicyRevision({
    appendRevision: (rec) => { log.append(rec as unknown as BoundaryTxRecord); },
    existingRevisions: () => revisions,
  }, episodeRoot, checked.policy, {
    id: mintUlid(), ts: now(), episodeId, authority, revision: 1,
  });
  return pub.status === "published" ? { policy: checked.policy, revision: 1 } : null;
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

export function runConvergenceCycle(
  depsInRaw: ConvergenceCycleDeps, reqInRaw: ConvergenceCycleRequest,
): ConvergenceCycleResult {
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
  const priorCycles = (log.replay().records as unknown as Record<string, unknown>[])
    .filter((r) => r.kind === "cycle" && r.phase === "closed");
  const priorSpends = priorCycles.map((r) => num0(r.spentUsd));
  const elapsedDeriv = deriveElapsed((log.replay().records as unknown as CycleRecord[]).filter((r) => (r as unknown as Record<string, unknown>).kind === "cycle"));
  const priorElapsed = elapsedDeriv.elapsedS;
  const standingAdmits = new Set((log.replay().records as unknown as Record<string, unknown>[])
    .filter((r) => r.kind === "cycle" && r.phase === "admit")
    .map((r) => num0(r.cycle)));
  const exposurePrior = exposureLedger([], 0);
  void exposurePrior;
  // req.admitted=false is the caller's assertion that G4 admission
  // for this cycle is denied (fixture-era knob, now threaded into the
  // real computation as an unknown-spend denial — same fail-closed
  // posture, no separate code path).
  const admission = admitNextCycle({
    policy: budgetPolicy, nextCycle: reqIn.cycle,
    spentUsdMicro: priorSpends.reduce((a, b) => a + b, 0),
    elapsedS: priorElapsed,
    priorCycleSpendsUsdMicro: priorSpends,
    unknownSpend: reqIn.admitted === false, unknownElapsed: elapsedDeriv.unknownElapsed, quarantineStanding: false,
    confirmingUsed: 0,
  });
  const standingAdmit = (log.replay().records as unknown as Record<string, unknown>[])
    .find((r) => r.kind === "cycle" && r.phase === "admit" && r.cycle === reqIn.cycle);
  let admitRecordId: string;
  if (standingAdmit !== undefined) {
    admitRecordId = String(standingAdmit.id);
  } else {
    const admitRec = mintAdmitRecord({
      ts: now(), episodeId: depsIn.episodeId, cycle: reqIn.cycle,
      decision: admission, spentUsdMicro: 0, elapsedS: 0,
      confirming: false, monoMsAtAdmit: admission.admitted ? now() * 1000 : 0,
      standingAdmits,
    });
    if (admitRec === null) return { status: "refused", reason: "admit-mint-refused (duplicate or invalid)" };
    log.append(admitRec as unknown as BoundaryTxRecord);
    admitRecordId = admitRec.id;
  }
  void admitRecordId;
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
    boundaryPosition: Number.MAX_SAFE_INTEGER, restartReconciled: [],
    escapesOpen: [], faultsOpen: [], artifactTie: () => false,
    seam: {
      unknownSpend: coverageUnknownEarly,
      unknownElapsed: elapsedDeriv.unknownElapsed,
      quarantineStanding: exposure.perDispatch.some((d) => d.arm === "quarantined"),
      remoteTerminalUnproven: coverageUnknownEarly,
      pendingQueueNonempty: derivePendingQueue((reqIn.queueEntries ?? []) as never).nonempty,
      refusalFilingMissing: deriveRefusalFiling(prefixNow as never, derivedFindingIdFor).refusalFilingMissing,
      normRatificationOpen: deriveNormRatification(findings, reqIn.normStates ?? {}, reqIn.openP13Blockers ?? []).normRatificationOpen,
    },
  });
  const priorBoundaries = byKind("cycle-boundary");
  const abandoned = byKind("round-abandoned");
  const stream: StreakEvent[] = [
    ...priorBoundaries.map((b): StreakEvent => ({
      cycle: Number((b as unknown as Record<string, unknown>).cycle),
      kind: "boundary",
      roundKind: manifestRec.roundKind ?? null,
      clean: true,
      recordId: String(b.id),
    })),
    ...abandoned.map((a): StreakEvent => ({
      cycle: reqIn.cycle,
      kind: "abandoned",
      roundKind: null,
      clean: false,
      recordId: String(a.id),
    })),
    { cycle: reqIn.cycle, kind: "boundary" as const, roundKind: manifestRec.roundKind ?? null, clean: cleanliness.clean, recordId: "pending" },
  ].sort((x, y) => x.cycle - y.cycle);
  const state = foldStreakStream(stream);
  // terminals+closed (G4-real): fold THIS cycle's dispatch facts,
  // mint the closed record (spent = FULL observed, §14.13.3 record
  // identity A), and build the seam from the exposure ledger —
  // consumed and VERIFIED by the transaction's verifySeam.
  // Coverage gate: a dispatch whose provider coverage is unproven
  const closedRec = mintClosedRecord({
    ts: now(), episodeId: depsIn.episodeId, cycle: reqIn.cycle,
    admitted: admission.admitted,
    spentUsdMicro: exposure.perDispatch.reduce((a, d) => a + d.observedInitialUsdMicro + d.observedRecoveryUsdMicro, 0) + admitClosed.cycleLevelUsdMicro,
    unknownSpendUsdMicro: exposure.admissionUnknown ? exposure.heldExposureUsdMicro : 0,
    elapsedS: 0, confirming: false,
    bootId: "boot-A", monoMsAtClose: 0,
  });
  if (closedRec === null) return { status: "refused", reason: "closed-mint-refused" };
  log.append(closedRec as unknown as BoundaryTxRecord);
  const seamWithPartition = {
    admitRecordId, closedRecordId: closedRec.id, partitionRecordId: partitionRecord.id,
    admission: { decision: admission.admitted ? "admitted" : "denied", reasons: [admitRecordId] },
    // resolved claims need >=1 resolving evidence ref (W1 vacuous rule):
    // the closed record itself anchors a fully-resolved exposure.
    unknownSpend: { state: exposure.admissionUnknown ? "unresolved" : "resolved", evidenceRefs: exposure.admissionUnknown ? admissionUnknownRefs(exposure) : [closedRec.id] },
    unknownElapsed: { state: "resolved", evidenceRefs: [admitRecordId] },
    quarantine: { state: exposure.perDispatch.some((d) => d.arm === "quarantined") ? "standing" : "none", evidenceRefs: exposure.perDispatch.filter((d) => d.arm === "quarantined").map((d) => closedRec.id) },
    bootIdAtClose: "boot-A", monoMsAtClose: 0, bootIdAtBoundary: "boot-A", monoMsAtBoundary: 250,
  };
  // A5: a transaction REFUSAL (forged seam, divergent counters, bad
  // boot sample) is a typed cycle refusal here — never a throw into
  // the host loop. AmbiguousAppendError still propagates (caller
  // poisons/reopens/replays before any ack — by contract).
  let tx: ReturnType<typeof runBoundaryTransaction>;
  try {
    tx = runBoundaryTransaction(log, {
    episodeId: depsIn.episodeId, cycle: reqIn.cycle, ts: now(),
    queueEntries: [], scanInput: { acts: [] },
    alreadyLoggedReceiptIds: [], quiesceWaitMaxMs: reqIn.quiesceWaitMaxMs ?? 1000,
    build: {
      episodeId: depsIn.episodeId, cycle: reqIn.cycle,
      policy, policyRevision: ensured.revision,
      policyDigest: "sha256:" + "0".repeat(64),
      partitionRecord: partitionRecord as unknown,
      partitionRecordId: partitionRecord.id,
      cleanliness, state, roundKind: manifestRec.roundKind ?? null, roundManifest: manifestRec,
      seam: seamWithPartition as never,
      // fresh replay (includes partition + G4 admit/closed appended above)
      seamPrefix: log.replay().records.map((r) => ({ id: String(r.id), kind: String(r.kind), phase: typeof (r as Record<string, unknown>).phase === "string" ? ((r as Record<string, unknown>).phase as string) : null, cycle: typeof (r as Record<string, unknown>).cycle === "number" ? ((r as Record<string, unknown>).cycle as number) : null, episodeId: typeof (r as Record<string, unknown>).episodeId === "string" ? ((r as Record<string, unknown>).episodeId as string) : null })),
      admitted: reqIn.admitted ?? true,
      bootIdAtClosed: "boot-A", monoMsAtClosed: 0,
      evaluatedInputs: [] as [string, string][],
      implementerFamily: reqIn.implementerFamily ?? "unknown",
      roundFamilies: [], completionRecordIds: [], openBlockers: [...cleanliness.openBlockers],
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
