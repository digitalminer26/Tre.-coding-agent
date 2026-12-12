/**
 * §14.13.4a coverage fold vectors: crash/retry (i), two charges (ii),
 * missing lineage settlement (iii), winner model + negative
 * antecedents (cycle-43), local-attestation scoping (v14), zero-call
 * non-vacuity (v11), provider set-equality + completeness.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { evaluateCoverage, type CoverageFacts, type ProviderSessionQuery } from "../src/findings/coverage.js";
import type { IntentPhaseRecord } from "../src/findings/records.js";

let seq = 0;
const ph = (callId: string, phase: string, over: Partial<IntentPhaseRecord> = {}): IntentPhaseRecord => ({
  schema: "tre-supervisor/1", id: "ph" + (++seq), ts: seq, episodeId: "ep", kind: "intent-phase",
  cycle: 1, dispatchId: "d1", providerAccountId: "pa", callId, attemptNumber: 1,
  phase: phase as never, outcome: null, idempotencyKey: "k1", requestDigest: "rd1",
  recoveryClass: phase === "call-started" ? "initial" : null, evidenceRef: "ev", retryOfCallId: null,
  ...over,
} as IntentPhaseRecord);
const started = (callId: string, over: Partial<IntentPhaseRecord> = {}) => ph(callId, "call-started", over);
const settledP = (callId: string, outcome: string, over: Partial<IntentPhaseRecord> = {}) =>
  ph(callId, "call-settled", { outcome: outcome as never, ...over });
const provider = (ids: string[], complete = true): ProviderSessionQuery => ({ querySession: () => ({ complete, requestIds: ids }) });
const facts = (over: Partial<CoverageFacts> = {}): CoverageFacts => ({
  dispatchId: "d1", sessionId: "sess-1", phases: [],
  ledgeredCallIds: new Set(), independentNegative: new Set(),
  zeroCallClosures: [], zeroCallProof: null, ...over,
});

test("cov-(i): crash/retry lineage — winner issued+ledgered, loser superseded => covered", () => {
  const f = facts({
    phases: [
      started("cA"), settledP("cA", "superseded-attempt"),
      started("cB", { retryOfCallId: "cA" }), settledP("cB", "issued"),
    ],
    ledgeredCallIds: new Set(["cB"]),
  });
  const r = evaluateCoverage(f, provider(["k1"]));
  assert.equal(r.covered, true, r.detail);
});

test("cov-(ii): two independently ledgered charges on one lineage => not covered", () => {
  const f = facts({
    phases: [
      started("cA"), settledP("cA", "issued"),
      started("cB", { retryOfCallId: "cA" }), settledP("cB", "issued"),
    ],
    ledgeredCallIds: new Set(["cA", "cB"]),
  });
  const r = evaluateCoverage(f, provider(["k1"]));
  assert.equal(r.covered, false);
});

test("cov-(iii): superseded attempt with missing lineage settlement => not covered", () => {
  const f = facts({
    phases: [started("cA"), settledP("cA", "superseded-attempt")],
    ledgeredCallIds: new Set(),
  });
  assert.equal(evaluateCoverage(f, provider([])).covered, false);
});

test("cov-winner: pni antecedent + issued winner covers (cycle-43 lifecycle); local attestation after call-started refuses", () => {
  const f = facts({
    phases: [
      started("c1"), settledP("c1", "proven-not-issued"),
      started("c2", { retryOfCallId: "c1", recoveryClass: "recovery" }), settledP("c2", "issued"),
    ],
    ledgeredCallIds: new Set(["c2"]),
  });
  assert.equal(evaluateCoverage(f, provider(["k1"])).covered, true);
  // local no-call after call-started, no independent evidence => refuse
  const local = facts({
    phases: [started("c1"), settledP("c1", "no-call")],
  });
  assert.equal(evaluateCoverage(local, provider([])).covered, false);
  // with independent evidence => covered
  const indep = facts({
    phases: [started("c1"), settledP("c1", "no-call")],
    independentNegative: new Set(["c1"]),
  });
  assert.equal(evaluateCoverage(indep, provider([])).covered, true);
  // intent-open only (never started), local no-call => this is the c8-B3
  // fence case: absence of own records is NOT evidence; without an
  // independent fence/provider attestation it stays uncovered
  const intentOnly = facts({
    phases: [ph("c1", "intent-open"), settledP("c1", "no-call")],
  });
  assert.equal(evaluateCoverage(intentOnly, provider([])).covered, false, "no-call without independent evidence is not derivable");
});

test("cov-zero: empty universe without closure => false; with closure+complete proof => true; incomplete listing => false", () => {
  const bare = facts({});
  assert.equal(evaluateCoverage(bare, provider([])).covered, false);
  const closed = facts({
    zeroCallClosures: [{ schema: "tre-supervisor/1", id: "zc1", ts: 1, episodeId: "ep", kind: "zero-call-closure", cycle: 1, dispatchId: "d1", evidenceRef: "ev1" } as never],
    zeroCallProof: { kind: "provider-listing", complete: true },
  });
  assert.equal(evaluateCoverage(closed, provider([])).covered, true);
  // (astra review) The proof CLAIM alone never suffices: a null
  // door, an incomplete query, or a NONEMPTY listing contradicts it.
  assert.equal(evaluateCoverage(closed, null).covered, false, "provider-listing proof without a provider door is unprovable");
  assert.equal(evaluateCoverage(closed, provider(["req-real"])).covered, false, "nonempty listing contradicts zero-call proof");
  assert.equal(evaluateCoverage(closed, provider([], false)).covered, false, "incomplete query proves nothing");
  const fence = facts({
    zeroCallClosures: closed.zeroCallClosures,
    zeroCallProof: { kind: "fence-window", complete: true },
  });
  assert.equal(evaluateCoverage(fence, null).covered, true, "fence-window claims keep the claim-only path (no listing to corroborate)");
  const incomplete = facts({
    zeroCallClosures: closed.zeroCallClosures,
    zeroCallProof: { kind: "provider-listing", complete: false },
  });
  assert.equal(evaluateCoverage(incomplete, provider([])).covered, false);
});

test("cov-setequality: observed request not in issuedSet refuses; incomplete query proves nothing", () => {
  const f = facts({
    phases: [started("c1"), settledP("c1", "issued")],
    ledgeredCallIds: new Set(["c1"]),
  });
  assert.equal(evaluateCoverage(f, provider(["k1", "extra-req"])).covered, false, "extra observed request breaks set-equality");
  assert.equal(evaluateCoverage(f, provider(["k1"], false)).covered, false, "incomplete query proves nothing");
  assert.equal(evaluateCoverage(f, null).covered, false, "no provider door: unprovable");
  assert.equal(evaluateCoverage(f, provider(["k1"])).covered, true);
});

test("cov-audit: two genuine no-call closing attestations refuse (ambiguous); branch/cycle/digest-divergence refuse; ledgered-loser refuses", () => {
  const twoNoCall = facts({
    phases: [started("c1"), settledP("c1", "no-call"), started("c2", { retryOfCallId: "c1" }), settledP("c2", "no-call")],
    independentNegative: new Set(["c1", "c2"]),
  });
  assert.equal(evaluateCoverage(twoNoCall, provider([])).covered, false, "two closing attestations are ambiguous");
  const branch = facts({
    phases: [
      started("c0"), settledP("c0", "superseded-attempt"),
      started("c1", { retryOfCallId: "c0" }), settledP("c1", "issued"),
      started("c2", { retryOfCallId: "c0" }), settledP("c2", "issued"),
    ],
    ledgeredCallIds: new Set(["c1", "c2"]),
  });
  assert.equal(evaluateCoverage(branch, provider(["k1"])).covered, false, "branched lineage is malformed");
  const digestDiverge = facts({
    phases: [
      started("c1"), settledP("c1", "proven-not-issued"),
      started("c2", { retryOfCallId: "c1", requestDigest: "OTHER" }), settledP("c2", "issued"),
    ],
    ledgeredCallIds: new Set(["c2"]), independentNegative: new Set(["c1"]),
  });
  assert.equal(evaluateCoverage(digestDiverge, provider(["k1"])).covered, false, "lineage digest divergence refuses");
  const ledgeredLoser = facts({
    phases: [
      started("c1"), settledP("c1", "superseded-attempt"),
      started("c2", { retryOfCallId: "c1" }), settledP("c2", "issued"),
    ],
    ledgeredCallIds: new Set(["c1"]),
  });
  assert.equal(evaluateCoverage(ledgeredLoser, provider(["k1"])).covered, false, "winner issued without its own ledgered request refuses");
});
