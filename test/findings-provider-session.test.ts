/**
 * Provider session evidence (§14.13.4a): completeness accounting —
 * exhaustive listing proves set-equality input; truncated/partial/
 * duplicate/overflowing listings prove NOTHING (complete:false);
 * freshness window enforced; transport failures refuse typed.
 * Integration: listing feeds coverage.ts set-equality.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  fetchCompleteSessionListing, sessionQueryFromListing, type SessionPage,
} from "../src/findings/provider-session.js";
import { evaluateCoverage } from "../src/findings/coverage.js";
import type { IntentPhaseRecord } from "../src/findings/records.js";

const W = { sinceMs: 1000, acquiredAtMs: 2000 };
const transport = (pages: SessionPage[]) => ({
  fetchPage: ({ cursor }: { cursor: string | null }) => {
    const i = cursor === null ? 0 : Number(cursor.slice(5));
    const p = pages[i];
    if (p === undefined) throw new Error("no such page");
    return p;
  },
});

test("prov-session: exhaustive multi-page listing completes; truncated/declared-mismatch/duplicate refuse", () => {
  const ok = fetchCompleteSessionListing(transport([
    { requestIds: ["k1", "k2"], declaredTotal: 4, isLastPage: false },
    { requestIds: ["k3", "k4"], declaredTotal: 4, isLastPage: true },
  ]), "sess-1", W);
  assert.equal(ok.complete, true);
  assert.deepEqual(ok.requestIds, ["k1", "k2", "k3", "k4"]);
  const trunc = fetchCompleteSessionListing(transport([
    { requestIds: ["k1"], declaredTotal: 4, isLastPage: true },
  ]), "sess-1", W);
  assert.equal(trunc.complete, false, "final page with 1/4 requests is truncated");
  const mismatch = fetchCompleteSessionListing(transport([
    { requestIds: ["k1"], declaredTotal: 2, isLastPage: false },
    { requestIds: ["k2"], declaredTotal: 3, isLastPage: true },
  ]), "sess-1", W);
  assert.equal(mismatch.complete, false, "declared total changed mid-listing");
  const dup = fetchCompleteSessionListing(transport([
    { requestIds: ["k1", "k1"], declaredTotal: 2, isLastPage: true },
  ]), "sess-1", W);
  assert.equal(dup.complete, false, "duplicate id is a provider anomaly");
  const empty = fetchCompleteSessionListing(transport([
    { requestIds: [], declaredTotal: 0, isLastPage: true },
  ]), "sess-1", W);
  assert.equal(empty.complete, true);
  assert.deepEqual(empty.requestIds, []);
});

test("prov-session: transport throw, malformed page, stale window all refuse (never complete)", () => {
  const boom = fetchCompleteSessionListing({ fetchPage: () => { throw new Error("net down"); } }, "sess-1", W);
  assert.equal(boom.complete, false);
  const malformed = fetchCompleteSessionListing({ fetchPage: () => ({ requestIds: "nope", declaredTotal: 1, isLastPage: true }) as never }, "sess-1", W);
  assert.equal(malformed.complete, false);
  const stale = fetchCompleteSessionListing(transport([{ requestIds: [], declaredTotal: 0, isLastPage: true }]), "sess-1", { sinceMs: 5000, acquiredAtMs: 1000 });
  assert.equal(stale.complete, false, "acquired before window start is stale");
  const over = fetchCompleteSessionListing(transport([
    { requestIds: ["a", "b", "c"], declaredTotal: 2, isLastPage: true },
  ]), "sess-1", W);
  assert.equal(over.complete, false, "more ids than declared total");
});

test("prov-session-audit: hostile page getters refuse incomplete (never throw); never-final listings terminate refused", () => {
  const evil: Record<string, unknown> = {};
  Object.defineProperty(evil, "requestIds", { enumerable: true, get: () => { throw new Error("page boom"); } });
  const r = fetchCompleteSessionListing({ fetchPage: () => evil as never }, "sess-1", W);
  assert.equal(r.complete, false);
  let n = 0;
  const never = fetchCompleteSessionListing({
    fetchPage: () => ({ requestIds: ["k" + (++n)], declaredTotal: 999999, isLastPage: false }),
  }, "sess-1", W);
  assert.equal(never.complete, false);
  assert.match(never.detail, /did not terminate/);
});

test("fresh-audit F5 (cycle 3): zero-width window refuses — a listing at the dispatch instant proves no calls", () => {
  // Window [T, T] contains no instant after the intent: a call
  // issued at T (same millisecond) is outside any listing the
  // provider could return for it. acquiredAtMs must be STRICTLY
  // after sinceMs for completeness to mean anything.
  const zw = fetchCompleteSessionListing(transport([
    { requestIds: [], declaredTotal: 0, isLastPage: true },
  ]), "sess-1", { sinceMs: 1000, acquiredAtMs: 1000 });
  assert.equal(zw.complete, false, "zero-width window must refuse, never prove zero-call");
  const ok = fetchCompleteSessionListing(transport([
    { requestIds: [], declaredTotal: 0, isLastPage: true },
  ]), "sess-1", { sinceMs: 1000, acquiredAtMs: 1001 });
  assert.equal(ok.complete, true, "positive-width window still completes");
});

test("fresh-audit F7 (cycle 3): hostile window carrier refuses complete:false (never throws)", () => {
  // The door promises complete:false on ANY doubt. A window whose
  // sinceMs getter throws must refuse typed, not propagate.
  const evilWin: Record<string, unknown> = { acquiredAtMs: 2000 };
  Object.defineProperty(evilWin, "sinceMs", { enumerable: true, get: () => { throw new Error("window boom"); } });
  let r: ReturnType<typeof fetchCompleteSessionListing> | undefined;
  assert.doesNotThrow(() => {
    r = fetchCompleteSessionListing(transport([{ requestIds: [], declaredTotal: 0, isLastPage: true }]), "sess-1", evilWin as never);
  });
  assert.equal(r!.complete, false);
  // Null / non-object window carriers likewise.
  for (const badWin of [null, undefined, 42, "x"]) {
    const rr = fetchCompleteSessionListing(transport([{ requestIds: [], declaredTotal: 0, isLastPage: true }]), "sess-1", badWin as never);
    assert.equal(rr.complete, false, `window ${JSON.stringify(badWin)} refuses`);
  }
});

test("fresh-audit F8 (cycle 3): hostile transport/page carriers refuse complete:false (never throw)", () => {
  const cases: Array<[string, unknown]> = [
    ["null transport", null],
    ["throwing fetchPage getter", new Proxy({}, { get: () => { throw new Error("trap"); } })],
    ["proxy page", { fetchPage: () => new Proxy({}, { get: () => { throw new Error("trap"); } }) }],
    ["requestIds throwing length", { fetchPage: () => ({ requestIds: new Proxy([], { get: (t, k) => k === "length" ? (() => { throw new Error("len"); })() : Reflect.get(t, k) }) as never, declaredTotal: 0, isLastPage: true }) }],
    ["page is array", { fetchPage: () => [] }],
    ["page is string", { fetchPage: () => "nope" }],
  ];
  for (const [name, tr] of cases) {
    let r: ReturnType<typeof fetchCompleteSessionListing> | undefined;
    assert.doesNotThrow(() => {
      r = fetchCompleteSessionListing(tr as never, "sess-1", W);
    }, `${name} must not throw`);
    assert.equal(r!.complete, false, `${name} refuses incomplete`);
  }
  // Getter-flipping requestIds: first read says ["k1"], snapshot
  // must be descriptor-based — a flipping getter refuses typed.
  const flip: Record<string, unknown> = { declaredTotal: 1, isLastPage: true };
  let reads = 0;
  Object.defineProperty(flip, "requestIds", { enumerable: true, get: () => (reads++ === 0 ? ["k1"] : ["k2"]) });
  const rf = fetchCompleteSessionListing({ fetchPage: () => flip as never }, "sess-1", W);
  assert.equal(rf.complete, false, "accessor requestIds carrier refuses (own-data snapshot discipline)");
});

test("prov-session-integration: listing feeds coverage set-equality (extra observed request refuses coverage)", () => {
  let seq = 0;
  const ph = (callId: string, phase: string, over: Partial<IntentPhaseRecord> = {}): IntentPhaseRecord => ({
    schema: "tre-supervisor/1", id: "ph" + (++seq), ts: seq, episodeId: "ep", kind: "intent-phase",
    cycle: 1, dispatchId: "d1", providerAccountId: "pa", callId, attemptNumber: 1,
    phase: phase as never, outcome: null, idempotencyKey: "k1", requestDigest: "rd",
    recoveryClass: phase === "call-started" ? "initial" : null, evidenceRef: "ev", retryOfCallId: null, ...over,
  } as IntentPhaseRecord);
  const facts = {
    dispatchId: "d1", sessionId: "sess-1",
    phases: [ph("c1", "call-started"), ph("c1", "call-settled", { outcome: "issued" as never })],
    ledgeredCallIds: new Set(["c1"]), independentNegative: new Set<string>(),
    zeroCallClosures: [], zeroCallProof: null,
  };
  const q = sessionQueryFromListing((sid) => fetchCompleteSessionListing(transport([
    { requestIds: ["k1", "surprise"], declaredTotal: 2, isLastPage: true },
  ]), sid, W));
  assert.equal(evaluateCoverage(facts, q).covered, false, "observed-but-unledgered request defeats coverage");
  const q2 = sessionQueryFromListing((sid) => fetchCompleteSessionListing(transport([
    { requestIds: ["k1"], declaredTotal: 1, isLastPage: true },
  ]), sid, W));
  assert.equal(evaluateCoverage(facts, q2).covered, true);
});
