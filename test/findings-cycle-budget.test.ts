/**
 * G4 — cycle budget + call ledger + usage fold + projections
 * (§14.13.1–§14.13.4a). Contract vectors: admission rules (unknown
 * consumes all headroom), mint-rule truth table + session join,
 * fold vectors (v) CAND, (vi) violation, (vii) cumulative
 * correction, (viii) coverage refusal, (viii-b) absorption,
 * (ix) baseline anchoring, (xx-ctl) two baselines no-contribution,
 * projection worked examples (split allocation, B2 quarantine
 * floor, partial-is-wholly).
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  admitNextCycle, estimateNextCycleUsdMicro, mintAdmitRecord, mintClosedRecord,
  validateCycleBudgetPolicy, type CycleBudgetPolicy,
} from "../src/findings/cycle-budget.js";
import {
  establishAttemptSession, legacyRecoveryClass, mintCallStarted, mintRecoveryClass,
  rootProvenNotIssued, type CallStartedFacts,
} from "../src/findings/call-ledger.js";
import { foldStream, type RawStatement } from "../src/findings/usage-fold.js";
import { exposureLedger, projectDispatch, usageComplete, type DispatchUsageFacts } from "../src/findings/cycle-projection.js";
import type { DispatchIntentRecord, IntentPhaseRecord } from "../src/findings/records.js";

const U = (usd: number) => Math.round(usd * 1_000_000);
const POL: CycleBudgetPolicy = { maxCycles: 5, maxConfirmingCycles: 3, maxWallclockS: 14400, maxUsdMicro: U(20), maxUsdScope: "audit+implement-only" };

test("g4-policy: validate closed shape + scope statement required", () => {
  assert.equal(validateCycleBudgetPolicy(POL).ok, true);
  assert.equal(validateCycleBudgetPolicy({ ...POL, maxUsdScope: "everything" }).ok, false);
  assert.equal(validateCycleBudgetPolicy({ ...POL, extra: 1 }).ok, false);
  const { maxCycles: _x, ...missing } = POL as unknown as Record<string, unknown>;
  assert.equal(validateCycleBudgetPolicy(missing).ok, false);
  const hostile = { ...POL } as unknown as Record<string, unknown>;
  Object.defineProperty(hostile, "maxCycles", { enumerable: true, get: () => { throw new Error("boom"); } });
  assert.equal(validateCycleBudgetPolicy(hostile).ok, false);
});

test("g4-admission: estimate rules, unknown consumes all headroom, cap/wallclock refusals", () => {
  assert.equal(estimateNextCycleUsdMicro(POL, []), Math.floor(U(20) / 5));
  assert.equal(estimateNextCycleUsdMicro(POL, [U(2), U(4)]), U(3));
  const base = { policy: POL, nextCycle: 3, spentUsdMicro: U(5), elapsedS: 100, priorCycleSpendsUsdMicro: [U(2), U(3)], unknownSpend: false, unknownElapsed: false, quarantineStanding: false, confirmingUsed: 0 };
  assert.equal(admitNextCycle(base).admitted, true);
  assert.equal(admitNextCycle({ ...base, unknownSpend: true }).admitted, false);
  const unk = admitNextCycle({ ...base, unknownSpend: true });
  assert.equal(unk.admitted, false); if (!unk.admitted) assert.equal(unk.reason, "spend-unknown");
  assert.equal(admitNextCycle({ ...base, quarantineStanding: true }).admitted, false);
  assert.equal(admitNextCycle({ ...base, spentUsdMicro: U(19.9) }).admitted, false, "spent+estimate(2.5) > 20 cap");
  assert.equal(admitNextCycle({ ...base, nextCycle: 6 }).admitted, false, "beyond maxCycles");
  assert.equal(admitNextCycle({ ...base, elapsedS: 14400 }).admitted, false, "wallclock exhausted");
  assert.equal(admitNextCycle({ ...base, confirmingUsed: 4 }).admitted, false, "confirming cap");
  // one admit per cycle number
  const stands = new Set([2]);
  assert.equal(mintAdmitRecord({ ts: 1, episodeId: "ep", cycle: 2, decision: { admitted: true, estimateUsdMicro: 1 }, spentUsdMicro: 0, elapsedS: 0, confirming: false, monoMsAtAdmit: 5, standingAdmits: stands }), null);
  const ok = mintAdmitRecord({ ts: 1, episodeId: "ep", cycle: 3, decision: { admitted: true, estimateUsdMicro: 42 }, spentUsdMicro: 0, elapsedS: 0, confirming: false, monoMsAtAdmit: 5, standingAdmits: stands });
  assert.ok(ok !== null && ok.phase === "admit" && ok.kind === "cycle");
});

/* mint rule ---------------------------------------------------------- */

const intent = (over: Partial<DispatchIntentRecord> = {}): DispatchIntentRecord => ({
  schema: "tre-supervisor/1", id: "di1", ts: 1, episodeId: "ep", kind: "dispatch-intent",
  cycle: 1, dispatchId: "d1", taskId: "t1", taskAttemptNumber: 1, sessionId: "sess-1", model: "m1", ...over,
});
const call = (over: Partial<CallStartedFacts> = {}): CallStartedFacts =>
  ({ callId: "c1", dispatchId: "d1", attemptNumber: 1, retryOfCallId: null, ...over });
const obs = (taskId = "t1", n = 1, s: string | null = "sess-1") => [{ taskId, attemptNumber: n, sessionId: s }];

test("g4-mint: initial at attempt1 head; recovery at attempt>=2; proven-not-issued root flips attempt1 to recovery", () => {
  const v1 = mintRecoveryClass({ intents: [intent()], observations: obs(), starts: [call()], settlements: [], call: call() });
  assert.deepEqual(v1, { recoveryClass: "initial" });
  const v2 = mintRecoveryClass({ intents: [intent({ taskAttemptNumber: 2, sessionId: "sess-2" })], observations: obs("t1", 2, "sess-2"), starts: [call({ retryOfCallId: "c0" }), call({ callId: "c0" })], settlements: [], call: call({ retryOfCallId: "c0" }) });
  assert.deepEqual(v2, { recoveryClass: "recovery" });
  // root proven-not-issued at attempt 1 => recovery
  const root = call({ callId: "c0" });
  const retryCall = call({ callId: "c1", retryOfCallId: "c0" });
  const v3 = mintRecoveryClass({
    intents: [intent()], observations: obs(), starts: [root, retryCall],
    settlements: [{ callId: "c0", dispatchId: "d1", attemptNumber: 1, outcome: "proven-not-issued" }],
    call: retryCall,
  });
  assert.deepEqual(v3, { recoveryClass: "recovery" });
});

test("g4-mint-refusals: session join spoof, cross-attempt session collision, missing intent, forged settlement, cycle lineage, divergent settlements", () => {
  // spoofed: intent claims attempt 2 session but established session for (t1,2) is sess-2, intent says sess-1
  const spoof = mintRecoveryClass({ intents: [intent({ taskAttemptNumber: 2, sessionId: "sess-1" })], observations: [...obs("t1", 1, "sess-1"), ...obs("t1", 2, "sess-2")], starts: [call()], settlements: [], call: call() });
  assert.ok("refused" in spoof);
  // cross-attempt collision: another task's attempt carries sess-1
  const coll = establishAttemptSession([...obs("t1", 1, "sess-1"), ...obs("t2", 1, "sess-1")], "t1", 1);
  assert.ok("refused" in coll);
  // conflicting session observations for same identity
  const conf = establishAttemptSession([...obs("t1", 1, "sess-1"), ...obs("t1", 1, "sess-9")], "t1", 1);
  assert.ok("refused" in conf);
  // missing intent
  assert.ok("refused" in mintRecoveryClass({ intents: [], observations: obs(), starts: [call()], settlements: [], call: call() }));
  // forged root settlement (foreign dispatchId)
  const root = call({ callId: "c0" }); const rc = call({ callId: "c1", retryOfCallId: "c0" });
  const forged = rootProvenNotIssued([root, rc], [{ callId: "c0", dispatchId: "OTHER", attemptNumber: 1, outcome: "proven-not-issued" }], rc);
  assert.ok("refused" in forged);
  // cycle lineage refuses
  const cyc = rootProvenNotIssued(
    [call({ callId: "a", retryOfCallId: "b" }), call({ callId: "b", retryOfCallId: "a" })], [],
    call({ callId: "a", retryOfCallId: "b" }),
  );
  assert.ok("refused" in cyc);
  // divergent double settlement refuses
  const dbl = rootProvenNotIssued([root, rc], [
    { callId: "c0", dispatchId: "d1", attemptNumber: 1, outcome: "issued" },
    { callId: "c0", dispatchId: "d1", attemptNumber: 1, outcome: "proven-not-issued" },
  ], rc);
  assert.ok("refused" in dbl);
  // legacy: attempt>=2 => recovery without lineage; head => initial
  assert.equal(legacyRecoveryClass({ intents: [intent({ taskAttemptNumber: 2 })], starts: [rc], settlements: [], call: rc }), "recovery");
  assert.equal(legacyRecoveryClass({ intents: [intent()], starts: [call()], settlements: [], call: call() }), "initial");
  // mintCallStarted refuses (null) on join failure, succeeds with class
  assert.equal(mintCallStarted({ ts: 1, episodeId: "ep", cycle: 1, dispatchId: "d1", providerAccountId: "pa", callId: "c1", attemptNumber: 1, requestDigest: "rd", idempotencyKey: null, evidenceRef: "ev", retryOfCallId: null, intents: [], observations: obs(), starts: [], settlements: [] }), null);
  const ok = mintCallStarted({ ts: 1, episodeId: "ep", cycle: 1, dispatchId: "d1", providerAccountId: "pa", callId: "c1", attemptNumber: 1, requestDigest: "rd", idempotencyKey: "k1", evidenceRef: "ev", retryOfCallId: null, intents: [intent()], observations: obs(), starts: [call()], settlements: [] });
  assert.ok(ok !== null && ok.recoveryClass === "initial" && ok.kind === "intent-phase");
});

/* usage fold ---------------------------------------------------------- */

const st = (seq: number | null, mode: "cumulative" | "delta", usd: number, over: Partial<RawStatement> = {}): RawStatement => ({
  providerAccountId: "pa", dispatchId: "d1", providerRequestRef: "r" + seq,
  providerStatementId: "S" + seq, statementSeq: seq, correctionOf: null,
  mode, amountUsdMicro: U(usd), ...over,
});
const known = (r: ReturnType<typeof foldStream>) => (r.state === "known" ? r.valueUsdMicro : null);

test("g4-fold: CAND monotonicity + correction placement vectors (v)(vi)(vii)(viii)(viii-b)", () => {
  // (v) cum10, delta2, cum12 => 12 (delta inside cum never double-counted)
  assert.equal(known(foldStream([st(1, "cumulative", 10), st(2, "delta", 2), st(3, "cumulative", 12)])), U(12));
  // (vi) CAND decrease => unknown
  assert.equal(foldStream([st(1, "cumulative", 10), st(2, "delta", 2), st(3, "cumulative", 11)]).state, "unknown");
  // (vii) correction of cumulative enters at correction's seq => 13
  assert.equal(known(foldStream([st(1, "cumulative", 10), st(2, "delta", 2), st(3, "cumulative", 12), st(4, "cumulative", 13, { correctionOf: "S3" })])), U(13));
  // (viii) correction of covered delta REFUSED => unknown
  assert.equal(foldStream([st(1, "cumulative", 10), st(2, "delta", 2), st(3, "cumulative", 12), st(4, "delta", 5, { correctionOf: "S2" })]).state, "unknown");
  // (viii-b) restated cover agrees => 15
  assert.equal(known(foldStream([st(1, "cumulative", 10), st(2, "delta", 2), st(3, "cumulative", 12), st(4, "delta", 5, { correctionOf: "S2" }), st(5, "cumulative", 15, { correctionOf: "S3" })])), U(15));
});

test("g4-fold: baseline anchoring, gaps, collisions, null-seq precedence", () => {
  // (ix) baseline@0 + deltas => 5
  assert.equal(known(foldStream([st(0, "cumulative", 0, { baseline: true }), st(1, "delta", 2), st(2, "delta", 3)])), U(5));
  // (xx-ctl) two baselines, no contribution between => 4 + warning
  const r = foldStream([st(1, "cumulative", 0, { baseline: true }), st(2, "cumulative", 0, { baseline: true, providerStatementId: "B2" }), st(3, "delta", 4)]);
  assert.equal(known(r), U(4));
  assert.equal(r.warnings.length, 1);
  // gap => unknown
  assert.equal(foldStream([st(1, "cumulative", 10), st(3, "cumulative", 12)]).state, "unknown");
  // collision: two identities at seq 2 => unknown
  assert.equal(foldStream([st(1, "cumulative", 10), st(2, "delta", 2), st(2, "delta", 3, { providerStatementId: "SX", providerRequestRef: "rx" })]).state, "unknown");
  // late null-seq without evidence => unknown; with independence => additive
  const late = [st(7, "cumulative", 10), st(null, "delta", 5, { providerStatementId: "LN", providerRequestRef: "rl" })];
  assert.equal(foldStream(late).state, "unknown");
  assert.equal(known(foldStream(late, { nullSeqEvidence: "independence" })), U(15));
  assert.equal(known(foldStream(late, { nullSeqEvidence: "inclusion" })), U(10));
  // same-identity redelivery dedups; same identity different amount => unknown
  assert.equal(known(foldStream([st(1, "cumulative", 10), st(1, "cumulative", 10)])), U(10));
  assert.equal(foldStream([st(1, "cumulative", 10), st(1, "cumulative", 11)]).state, "unknown");
});

/* projections ---------------------------------------------------------- */

const phase = (over: Partial<IntentPhaseRecord> & { callId: string }): IntentPhaseRecord => ({
  schema: "tre-supervisor/1", id: "ph-" + over.callId, ts: 1, episodeId: "ep", kind: "intent-phase",
  cycle: 1, dispatchId: "d1", providerAccountId: "pa", attemptNumber: 1, phase: "call-started",
  outcome: null, idempotencyKey: null, requestDigest: "rd", recoveryClass: "initial",
  evidenceRef: "ev", retryOfCallId: null, ...over,
} as IntentPhaseRecord);
const settled = (callId: string, outcome: string): IntentPhaseRecord =>
  ({ ...phase({ callId }), phase: "call-settled", outcome, recoveryClass: null } as IntentPhaseRecord);
function facts(over: Partial<DispatchUsageFacts> = {}): DispatchUsageFacts {
  return {
    dispatchId: "d1",
    phases: [phase({ callId: "c1" }), settled("c1", "issued")],
    observedByCall: { c1: U(4) },
    ledgeredCallIds: new Set(["c1"]), unledgeredCallIds: new Set(),
    hasZeroCallClosure: false, reconciliation: null, disputed: false,
    ...over,
  };
}

test("g4-projection: worked allocation (split 6/4, observed recovery 5 => 5/5 total 10 never 11); B2 quarantine floor; partial-is-wholly; completeness", () => {
  const splitFacts = facts({
    phases: [phase({ callId: "c1", recoveryClass: "recovery" }), settled("c1", "issued")],
    observedByCall: { c1: U(5) },
    reconciliation: { acceptedUsdMicro: U(10), classSplit: { initialUsdMicro: U(6), recoveryUsdMicro: U(4) } },
  });
  const p1 = projectDispatch(splitFacts);
  assert.ok(p1 !== null && p1.arm === "reconciled" && p1.initialProjUsdMicro === U(5) && p1.recoveryProjUsdMicro === U(5), JSON.stringify(p1));
  // B2 quarantine: reconciled, null split, observed recovery > 0
  const q = projectDispatch(facts({
    phases: [phase({ callId: "c1", recoveryClass: "recovery" }), settled("c1", "issued")],
    observedByCall: { c1: U(5) },
    reconciliation: { acceptedUsdMicro: U(10), classSplit: null },
  }));
  assert.ok(q !== null && q.arm === "quarantined" && q.heldFloorUsdMicro === U(10) && q.initialProjUsdMicro === 0);
  // consistent null-split (no observed recovery): whole amount initial
  const whole = projectDispatch(facts({ reconciliation: { acceptedUsdMicro: U(10), classSplit: null } }));
  assert.ok(whole !== null && whole.arm === "reconciled" && whole.initialProjUsdMicro === U(10));
  // partial is wholly: one issued call unledgered => unknown arm
  const partial = facts({
    phases: [phase({ callId: "c1" }), settled("c1", "issued"), phase({ callId: "c2" }), settled("c2", "issued")],
    observedByCall: { c1: U(4) },
    ledgeredCallIds: new Set(["c1"]),
  });
  assert.equal(usageComplete(partial), false);
  const pp = projectDispatch(partial);
  assert.ok(pp !== null && pp.arm === "unknown");
  // zero-call dispatch without closure => incomplete; with closure => complete-at-zero
  const zeroNo = facts({ phases: [], observedByCall: {}, ledgeredCallIds: new Set(), hasZeroCallClosure: false });
  assert.equal(usageComplete(zeroNo), false);
  const zeroYes = facts({ phases: [], observedByCall: {}, ledgeredCallIds: new Set(), hasZeroCallClosure: true });
  assert.equal(usageComplete(zeroYes), true);
  // exposure ledger composition: quarantined floor + normal projection disjoint
  const led = exposureLedger([splitFacts, facts({
    dispatchId: "d2",
    phases: [phase({ callId: "c9", dispatchId: "d2", recoveryClass: "recovery" }), settled("c9", "issued")],
    observedByCall: { c9: U(3) },
    reconciliation: { acceptedUsdMicro: U(7), classSplit: null },
  })], 0);
  assert.ok(led !== null && led.admissionUnknown === true && led.heldExposureUsdMicro === U(7) && led.cycleProjectionUsdMicro === U(5));
});

test("g4-fold-conformance: extended contract vectors (xiii)(xv)(xvi)(xix)(xx)(xxi)(xxiii)(xxiv)(xvii)(xviii) exact", () => {
  const S = (seq: number, mode: "cumulative" | "delta", usd: number, over: Partial<RawStatement> = {}): RawStatement =>
    ({ providerAccountId: "pa", dispatchId: "d1", providerRequestRef: "r" + seq, providerStatementId: "S" + seq, statementSeq: seq, correctionOf: null, mode, amountUsdMicro: U(usd), ...over });
  const val = (r: ReturnType<typeof foldStream>) => (r.state === "known" ? r.valueUsdMicro : null);
  assert.equal(val(foldStream([S(1, "cumulative", 10), S(2, "delta", 2), S(3, "cumulative", 12), S(4, "delta", 5, { correctionOf: "S2" }), S(5, "delta", 6, { correctionOf: "S4" }), S(6, "cumulative", 16, { correctionOf: "S3" })])), U(16), "(xiii)");
  assert.equal(val(foldStream([S(1, "cumulative", 10), S(2, "delta", 2), S(3, "cumulative", 12), S(4, "delta", 3), S(5, "cumulative", 15), S(6, "delta", 5, { correctionOf: "S4" }), S(7, "cumulative", 17, { correctionOf: "S5" })])), U(17), "(xv)");
  assert.equal(foldStream([S(1, "cumulative", 10), S(2, "delta", 2), S(3, "cumulative", 12), S(4, "delta", 3), S(5, "cumulative", 15), S(6, "delta", 5, { correctionOf: "S4" }), S(7, "cumulative", 14, { providerStatementId: "S6b", providerRequestRef: "r6b" }), S(8, "cumulative", 17, { correctionOf: "S5" })]).state, "unknown", "(xvi)");
  assert.equal(val(foldStream([S(0, "cumulative", 0, { baseline: true }), S(1, "delta", 2), S(2, "delta", 3), S(3, "cumulative", 5), S(4, "delta", 4, { correctionOf: "S1" }), S(5, "cumulative", 7, { correctionOf: "S3" })])), U(7), "(xix-agree)");
  assert.equal(foldStream([S(0, "cumulative", 0, { baseline: true }), S(1, "delta", 2), S(2, "delta", 3), S(3, "cumulative", 5), S(4, "delta", 4, { correctionOf: "S1" }), S(5, "cumulative", 6, { correctionOf: "S3" })]).state, "unknown", "(xix-disagree)");
  assert.equal(val(foldStream([S(1, "cumulative", 10), S(2, "delta", 2), S(3, "delta", 5, { correctionOf: "S2" }), S(4, "delta", 6, { correctionOf: "S3" }), S(5, "cumulative", 16)])), U(16), "(xvii)");
  assert.equal(val(foldStream([S(1, "cumulative", 10), S(2, "delta", 2), S(3, "delta", 3), S(4, "cumulative", 15), S(5, "delta", 5, { correctionOf: "S2" }), S(6, "delta", 4, { correctionOf: "S3" }), S(7, "cumulative", 19, { correctionOf: "S4" })])), U(19), "(xviii)");
  assert.equal(foldStream([S(1, "cumulative", 0, { baseline: true, providerStatementId: "B1" }), S(2, "delta", 2, { providerStatementId: "D" }), S(3, "cumulative", 0, { baseline: true, providerStatementId: "B3" }), S(4, "delta", 4)]).state, "unknown", "(xx)");
  assert.equal(foldStream([S(0, "cumulative", 0, { baseline: true, providerStatementId: "B0" }), S(1, "delta", 2, { providerStatementId: "D" }), S(2, "cumulative", 0, { baseline: true, providerStatementId: "B2" }), S(3, "delta", 4, { correctionOf: "D" })]).state, "unknown", "(xxi)");
  assert.equal(foldStream([S(1, "delta", 2, { providerStatementId: "A", correctionOf: "B" }), S(2, "delta", 2, { providerStatementId: "B", correctionOf: "A" })]).state, "unknown", "(xxiv)");
});

test("g4-fold-xi: pre-baseline delta is unanchored (unknown); later cover resolves same raw set to value", () => {
  const base = { providerAccountId: "pa", dispatchId: "d1" };
  const mk = (seq: number, mode: "cumulative" | "delta", usd: number, over: Partial<RawStatement> = {}): RawStatement =>
    ({ ...base, providerRequestRef: "r" + seq, providerStatementId: "S" + seq, statementSeq: seq, correctionOf: null, mode, amountUsdMicro: U(usd), ...over });
  const pre = [mk(1, "delta", 2), mk(2, "cumulative", 0, { baseline: true, providerStatementId: "B2" })];
  assert.equal(foldStream(pre).state, "unknown", "(xi) pre-baseline delta unanchored");
  const covered = [...pre, mk(3, "cumulative", 12)];
  const r = foldStream(covered);
  assert.equal(r.state, "known");
  if (r.state === "known") assert.equal(r.valueUsdMicro, U(12), "(xi) later cover replays the same raw set to 12");
  // (x) baseline collision both orders => unknown
  const bFirst = [mk(2, "cumulative", 0, { baseline: true, providerStatementId: "B2" }), mk(2, "cumulative", 9, { providerStatementId: "S1" })];
  assert.equal(foldStream(bFirst).state, "unknown", "(x) baseline-first collision");
  assert.equal(foldStream([...bFirst].reverse()).state, "unknown", "(x) statement-first identical");
  // (xii) restated cover disagreeing (COMP=15 != 14) stays unknown
  const xii = [mk(1, "cumulative", 10), mk(2, "delta", 2), mk(3, "cumulative", 12), mk(4, "delta", 5, { correctionOf: "S2" }), mk(5, "cumulative", 14, { correctionOf: "S3" })];
  assert.equal(foldStream(xii).state, "unknown", "(xii)");
  // (xxii) same-value corrections keep their node (chain not deduplicated)
  const xxii = [mk(0, "cumulative", 0, { baseline: true, providerStatementId: "B0" }), mk(1, "delta", 2, { providerStatementId: "D" }), mk(2, "delta", 2, { correctionOf: "D", providerStatementId: "C" }), mk(3, "delta", 5, { correctionOf: "C", providerStatementId: "E" })];
  const rx = foldStream(xxii);
  assert.equal(rx.state, "known");
  if (rx.state === "known") assert.equal(rx.valueUsdMicro, U(5), "(xxii)");
});

test("g4-replay: identity A/B + lifecycle verification over standing cycle records", async () => {
  const { verifyCycleReplay } = await import("../src/findings/cycle-replay.js");
  const cyc = (id: string, cycle: number, phase: "admit" | "closed", over: Record<string, unknown> = {}) => ({
    schema: "tre-supervisor/1", id, ts: 1, episodeId: "ep", kind: "cycle", cycle, phase,
    admitted: true, reason: "within-budget", estimateUsd: 0, spentUsd: 0, unknownSpendUsd: 0,
    elapsedS: 0, confirming: false, ...over,
  }) as never;
  const factsArr = [facts({})];
  // honest closed: spent == observed (4.0)
  const ok = verifyCycleReplay([cyc("a1", 1, "admit"), cyc("c1", 1, "closed", { spentUsd: U(4) })], factsArr);
  assert.equal(ok.faults.length, 0, JSON.stringify(ok.faults));
  // forged closed understating observed spend => identity A fault
  const forged = verifyCycleReplay([cyc("a1", 1, "admit"), cyc("c1", 1, "closed", { spentUsd: U(1) })], factsArr);
  assert.ok(forged.faults.some((f) => f.fault === "record-identity-A"));
  // duplicate admit => fault
  const dup = verifyCycleReplay([cyc("a1", 1, "admit"), cyc("a2", 1, "admit"), cyc("c1", 1, "closed", { spentUsd: U(4) })], factsArr);
  assert.ok(dup.faults.some((f) => f.fault === "duplicate-admit"));
  // admit without close => spend-unknown, admission blocked
  const open = verifyCycleReplay([cyc("a1", 1, "admit")], factsArr);
  assert.deepEqual(open.spendUnknownCycles, [1]);
  assert.ok(open.faults.some((f) => f.fault === "admit-without-close-spend-unknown"));
  // closed without admit => malformed
  const orphan = verifyCycleReplay([cyc("c1", 1, "closed", { spentUsd: 0 })], factsArr);
  assert.ok(orphan.faults.some((f) => f.fault === "closed-without-admit"));
});
