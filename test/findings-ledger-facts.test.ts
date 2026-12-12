/**
 * Step 2 — ledger-facts derivation: DispatchUsageFacts/CoverageFacts
 * derived from durable prefix records (no caller assertions);
 * settlement gate refuses issued without listing membership.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { deriveDispatchFacts, settleIssuedGate, type LedgerPrefix } from "../src/findings/ledger-facts.js";
import type { DispatchIntentRecord, IntentPhaseRecord, UsageStatementRecord } from "../src/findings/records.js";

const U = (u: number) => Math.round(u * 1e6);
let seq = 0;
const intent = (dispatchId: string, over: Partial<DispatchIntentRecord> = {}): DispatchIntentRecord => ({
  schema: "tre-supervisor/1", id: "di-" + dispatchId, ts: 1, episodeId: "ep", kind: "dispatch-intent",
  cycle: 1, dispatchId, taskId: "t1", taskAttemptNumber: 1, sessionId: "sess-1", model: "m1", ...over,
});
const ph = (callId: string, phase: string, over: Partial<IntentPhaseRecord> = {}): IntentPhaseRecord => ({
  schema: "tre-supervisor/1", id: "ph" + (++seq), ts: seq, episodeId: "ep", kind: "intent-phase",
  cycle: 1, dispatchId: "d1", providerAccountId: "pa", callId, attemptNumber: 1,
  phase: phase as never, outcome: null, idempotencyKey: "k1", requestDigest: "rd",
  recoveryClass: phase === "call-started" ? "initial" : null, evidenceRef: "ev", retryOfCallId: null, ...over,
} as IntentPhaseRecord);
const stmt = (over: Partial<UsageStatementRecord> = {}): UsageStatementRecord => ({
  schema: "tre-supervisor/1", id: "st" + (++seq), ts: seq, episodeId: "ep", kind: "usage-late-arrived",
  providerAccountId: "pa", dispatchId: "d1", providerRequestRef: "c1", providerStatementId: "S1",
  statementSeq: 1, correctionOf: null, mode: "cumulative", amountUsdMicro: U(4), ...over,
});
const prefix = (over: Partial<LedgerPrefix> = {}): LedgerPrefix => ({
  intents: [intent("d1")],
  phases: [ph("c1", "call-started"), ph("c1", "call-settled", { outcome: "issued" as never })],
  statements: [stmt()],
  zeroCallClosures: [], reconciliations: [], disputedCallIds: new Set<string>(),
  ...over,
});

test("ledger-facts: derived usage+coverage from prefix (observed joins by request ref; unledgered derived)", () => {
  const d = deriveDispatchFacts(prefix(), "d1", ["k1"]);
  assert.ok(d !== null);
  assert.equal(d.usage.observedByCall["c1"], U(4));
  assert.equal(d.usage.ledgeredCallIds.has("c1"), true);
  assert.equal(d.usage.unledgeredCallIds.size, 0);
  assert.equal(d.usage.hasZeroCallClosure, false);
  assert.equal(d.usage.disputed, false);
  assert.equal(d.coverage.sessionId, "sess-1");
});

test("ledger-facts: started-but-unledgered call lands in the unledgered set (condition c)", () => {
  const p = prefix({ statements: [] });
  const d = deriveDispatchFacts(p, "d1", []);
  assert.ok(d !== null);
  assert.equal(d.usage.unledgeredCallIds.has("c1"), true);
  assert.equal(d.usage.observedByCall["c1"], undefined);
});

test("ledger-facts: reconciliation chain tip; disputed derivation; zero-call closure derivation", () => {
  const p = prefix({
    reconciliations: [
      { targetId: "d1", component: "spend", acceptedUsdMicro: U(5), classSplit: null },
      { targetId: "d1", component: "spend", acceptedUsdMicro: U(10), classSplit: { initialUsdMicro: U(6), recoveryUsdMicro: U(4) } },
    ],
    disputedCallIds: new Set(["c1"]),
  });
  const d = deriveDispatchFacts(p, "d1", ["k1"]);
  assert.ok(d !== null);
  assert.equal(d.usage.reconciliation?.acceptedUsdMicro, U(10), "chain tip wins");
  assert.equal(d.usage.disputed, true);
  const zp = prefix({ phases: [], statements: [], zeroCallClosures: [{ schema: "tre-supervisor/1", id: "zc1", ts: 1, episodeId: "ep", kind: "zero-call-closure", cycle: 1, dispatchId: "d1", evidenceRef: "ev" }] });
  const z = deriveDispatchFacts(zp, "d1", { requestIds: [], complete: true });
  assert.ok(z !== null && z.usage.hasZeroCallClosure === true);
  assert.equal(z.coverage.zeroCallProof?.complete, true, "complete-empty listing evidence + closure = complete proof input");
  // Review R2 (sol): a NONEMPTY complete listing proves calls exist —
  // it can never prove zero-call. Complete must mean complete AND empty.
  const zNonempty = deriveDispatchFacts(zp, "d1", { requestIds: ["req-real"], complete: true });
  assert.ok(zNonempty !== null);
  assert.equal(zNonempty.coverage.zeroCallProof, null, "nonempty complete listing is not zero-call proof");
  // Review R2: a bare empty array is NOT completeness evidence.
  const zBare = deriveDispatchFacts(zp, "d1", []);
  assert.ok(zBare !== null);
  assert.equal(zBare.coverage.zeroCallProof, null, "bare [] proves nothing (completeness is evidence, never inferred)");
});

test("settle-gate: issued requires listing membership; hostile listing refuses typed", () => {
  assert.equal(settleIssuedGate("c1", ["c1"]).ok, true);
  assert.equal(settleIssuedGate("c1", ["other"]).ok, false);
  assert.equal(settleIssuedGate("c1", "nope" as never).ok, false);
  assert.equal(settleIssuedGate("", ["c1"]).ok, false);
});

test("ledger-audit: divergent intent tuples refuse derivation; hostile phase carrier refuses (never silently dropped)", () => {
  const divergent = deriveDispatchFacts(prefix({
    intents: [intent("d1"), intent("d1", { id: "di-other", sessionId: "sess-2" })],
  }), "d1", ["k1"]);
  assert.equal(divergent, null, "ownership-tuple conflict refuses");
  const phases: unknown[] = [ph("c1", "call-started")];
  Object.defineProperty(phases, "0", { enumerable: true, get: () => { throw new Error("phase boom"); } });
  const hostile = deriveDispatchFacts({ ...prefix(), phases: phases as never }, "d1", ["k1"]);
  assert.equal(hostile, null, "hostile phases carrier refuses derivation");
});
