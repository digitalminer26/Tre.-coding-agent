/**
 * Step-7 (`recovery.ts`) tests — the (c1-M) cure-gate restart
 * classification port (V-g8…V-g13 semantic rows), the TA-5 D1=A
 * complete-the-pair sweep against FAKES of the step-1 seam
 * `CureGateProtocolIfc` (seam c3 m2 — the fake-vs-real differential
 * lands with step 8's `cure.ts`), and the withdrawn-only guard.
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import {
  scanCureGatePrefix,
  classifyCureGateAct,
  establishingSyncDemanded,
  cureGateRecoveryPass,
  RecoverySemanticViolationError,
  RecoveryPrefixContractError,
  completeOwedCureGates,
  dispositionOutcomeExpressible,
  TA5_ENFORCEMENT_SITE,
  type OriginFsyncOutcome,
  type OwedAppendOutcome,
} from "../src/findings/recovery.js";
import type { CureGate, CureGateProtocolIfc } from "../src/findings/records.js";

/* line builders (durable-log shape for the classifier's scan) */
const act = (id: string) => JSON.stringify({ kind: "owner-act", id, op: "residual-cure", payload: { cureActId: id } });
const gate = (id: string, cureActId: string) => JSON.stringify({ kind: "cure-gate", id, cureActId, nonce: "a".repeat(64) });
const cancel = (id: string, cureActId: string) => JSON.stringify({ kind: "owner-act", id, op: "residual-cure-cancel", payload: { cureActId } });
const settlement = (id: string, cureActId: string) => JSON.stringify({ kind: "residual-cure-settlement", id, cureActId, route: "accepted-fix" });
const gatedRun = (id: string, cureGateId: string | null) => JSON.stringify({ kind: "repro-run", id, cureGateId });

const allKnown = (_recordId: string): OriginFsyncOutcome => "known-successful";
const allUnknown = (_recordId: string): OriginFsyncOutcome => "unknown";
const noneAppended: OwedAppendOutcome = "not-attempted";

test("(c1a) O1: a gate not following its act refuses the prefix", () => {
  assert.throws(() => scanCureGatePrefix([gate("g1", "A"), act("A")]), RecoverySemanticViolationError);
  // well-formed: act then gate
  const facts = scanCureGatePrefix([act("A"), gate("g1", "A")]);
  assert.equal(facts.gates.get("A")?.id, "g1");
});

test("(c1a) one-gate-per-act + unknown-act gate + terminal-combination refuse (V-g11/R5-C20F-4)", () => {
  assert.throws(() => scanCureGatePrefix([act("A"), gate("g1", "A"), gate("g2", "A")]), RecoverySemanticViolationError);
  assert.throws(() => scanCureGatePrefix([gate("g1", "Z")]), RecoverySemanticViolationError);
  assert.throws(
    () => scanCureGatePrefix([act("A"), cancel("c1", "A"), settlement("cure-settlement-A", "A")]),
    RecoverySemanticViolationError,
  );
});

test("(c1a) O3 (V-g10): a gate after its act's terminal record refuses", () => {
  assert.throws(
    () => scanCureGatePrefix([act("A"), cancel("c1", "A"), gate("g1", "A")]),
    RecoverySemanticViolationError,
  );
  // terminal AFTER the gate is legal history (the gate is then inert)
  scanCureGatePrefix([act("A"), gate("g1", "A"), cancel("c1", "A")]);
});

test("(c1a) O2: a gated repro-run must follow its gate (unused gate is valid)", () => {
  assert.throws(() => scanCureGatePrefix([act("A"), gatedRun("r1", "g1"), gate("g1", "A")]), RecoverySemanticViolationError);
  assert.throws(() => scanCureGatePrefix([act("A"), gate("g1", "A"), gatedRun("r1", "g9")]), RecoverySemanticViolationError);
  // unused gate: valid history (v29 R5-C21-9)
  scanCureGatePrefix([act("A"), gate("g1", "A")]);
  scanCureGatePrefix([act("A"), gate("g1", "A"), gatedRun("r1", "g1")]);
});

test("E-1/E-2 (V-g11(i)/V-g10(i)): known-successful terminal extinguishes; gate inert, no demand", () => {
  const noGate = scanCureGatePrefix([act("A"), settlement("s", "A")]);
  assert.deepEqual(classifyCureGateAct(noGate, "A", allKnown, "none", noneAppended), { row: "E-1", act: "A", cls: "extinguished", owed: false, gate: "none" });
  const withGate = scanCureGatePrefix([act("A"), gate("g1", "A"), settlement("s", "A")]);
  assert.deepEqual(classifyCureGateAct(withGate, "A", allKnown, "none", noneAppended), { row: "E-2", act: "A", cls: "extinguished", owed: false, gate: "inert" });
  // C18-1: an inert gate + established terminal demands NO sync
  assert.equal(establishingSyncDemanded(withGate, allKnown), false);
});

test("E-3/E-4 (V-g12(i)/(iii)): UNKNOWN terminal + succeeded pass sync extinguishes; demanded flag true", () => {
  const withGate = scanCureGatePrefix([act("A"), gate("g1", "A"), cancel("c1", "A")]);
  assert.equal(establishingSyncDemanded(withGate, allUnknown), true);
  assert.deepEqual(classifyCureGateAct(withGate, "A", allUnknown, "succeeded", noneAppended), { row: "E-4", act: "A", cls: "extinguished", owed: false, gate: "inert" });
  const noGate = scanCureGatePrefix([act("A"), cancel("c1", "A")]);
  assert.deepEqual(classifyCureGateAct(noGate, "A", allUnknown, "succeeded", noneAppended), { row: "E-3", act: "A", cls: "extinguished", owed: false, gate: "none" });
});

test("E-5/E-6 (V-g12(ii)/V-g12b): failed sync neither extinguished nor owed; no-result unclassified", () => {
  const withGate = scanCureGatePrefix([act("A"), gate("g1", "A"), cancel("c1", "A")]);
  assert.deepEqual(classifyCureGateAct(withGate, "A", allUnknown, "failed", noneAppended), { row: "E-5", act: "A", cls: "neither", owed: false });
  assert.deepEqual(classifyCureGateAct(withGate, "A", allUnknown, "none", noneAppended), { row: "E-6", act: "A", cls: "unclassified" });
});

test("E-7/E-8/E-9 (V-g3/V-g6/V-g13): live-act gate branches; establishment provenances equivalent", () => {
  const live = scanCureGatePrefix([act("A"), gate("g1", "A")]);
  // own known-successful append ⇒ established, no sync demanded
  assert.equal(establishingSyncDemanded(live, allKnown), false);
  assert.deepEqual(classifyCureGateAct(live, "A", allKnown, "none", noneAppended), { row: "E-7", act: "A", cls: "cleared", owed: false });
  // unknown origin + ANOTHER act's demanding sync that succeeded ⇒ E-7
  // too (per-FILE, outcome-equivalent provenances — V-g13)
  assert.deepEqual(classifyCureGateAct(live, "A", allUnknown, "succeeded", noneAppended), { row: "E-7", act: "A", cls: "cleared", owed: false });
  // unknown origin + failed sync ⇒ under the barrier
  assert.equal(establishingSyncDemanded(live, allUnknown), true);
  assert.deepEqual(classifyCureGateAct(live, "A", allUnknown, "failed", noneAppended), { row: "E-8", act: "A", cls: "under-barrier", owed: false });
  // unknown origin, no sync result ⇒ explanatory E-9
  assert.deepEqual(classifyCureGateAct(live, "A", allUnknown, "none", noneAppended), { row: "E-9", act: "A", cls: "unclassified" });
});

test("E-10 resolves to E-7/E-11; E-12 owes unattempted (C28-1/C1-2)", () => {
  const live = scanCureGatePrefix([act("A")]);
  assert.deepEqual(classifyCureGateAct(live, "A", allKnown, "none", "succeeded"), { row: "E-7", act: "A", cls: "cleared", owed: false });
  assert.deepEqual(classifyCureGateAct(live, "A", allKnown, "none", "failed"), { row: "E-11", act: "A", cls: "owed-next-process", owed: true });
  assert.deepEqual(classifyCureGateAct(live, "A", allKnown, "none", "not-attempted"), { row: "E-12", act: "A", cls: "owed-unattempted", owed: true });
});

test("pass outcomes: P-COMPLETE / P-SYNCFAIL (E-2 rows kept) / P-APPENDFAIL precedence", () => {
  const prefix = [act("A"), gate("gA", "A"), act("B"), cancel("cB", "B"), settlement("cure-settlement-B", "B")];
  void prefix;
  // clean: A cleared by own append-success provenance, B extinguished
  const ok = cureGateRecoveryPass({
    lines: [act("A"), gate("gA", "A"), act("B"), cancel("cB", "B")],
    origin: allKnown, passSync: "none", appendOutcome: () => "not-attempted" as const,
  });
  assert.equal(ok.outcome, "P-COMPLETE");
  // failed sync ⇒ P-SYNCFAIL, but E-2 (independently ESTABLISHED
  // terminal) KEEPS its row (v33 C19-1)
  const sf = cureGateRecoveryPass({
    lines: [act("A"), gate("gA", "A"), act("B"), gate("gB", "B"), cancel("cB", "B")],
    origin: (rid) => (rid === "cB" ? "known-successful" : "unknown"),
    passSync: "failed", appendOutcome: () => "not-attempted" as const,
  });
  assert.equal(sf.outcome, "P-SYNCFAIL");
  if (sf.outcome === "P-SYNCFAIL") {
    const rows = new Map(sf.rows.map((r) => [r.act, r.row]));
    assert.equal(rows.get("A"), "E-8");
    assert.equal(rows.get("B"), "E-2");
  }
  // append failure ⇒ P-APPENDFAIL. S7-F6: V-g9 fail-stop means B is
  // NEVER attempted after A's failure — B stays E-12 owed-unattempted
  // (the OLD test's "A failed, B succeeded" sequence is IMPOSSIBLE
  // and is now rejected as a contract violation, see below).
  const af = cureGateRecoveryPass({
    lines: [act("A"), act("B")],
    origin: allKnown, passSync: "none",
    appendOutcome: (id: string): OwedAppendOutcome => (id === "A" ? "failed" : "not-attempted"),
  });
  assert.equal(af.outcome, "P-APPENDFAIL");
  if (af.outcome === "P-APPENDFAIL") {
    const rows = new Map(af.rows.map((r) => [r.act, r.row]));
    assert.equal(rows.get("A"), "E-11");
    assert.equal(rows.get("B"), "E-12", "the halt leaves B owed-unattempted (C1-2)");
  }
  // S7-F6: an append success AFTER an earlier append failure violates
  // V-g9 fail-stop — rejected, never classified as P-APPENDFAIL.
  assert.throws(
    () => cureGateRecoveryPass({
      lines: [act("A"), act("B")],
      origin: allKnown, passSync: "none",
      appendOutcome: (id: string): OwedAppendOutcome => (id === "A" ? "failed" : "succeeded"),
    }),
    RecoveryPrefixContractError,
  );
  // audit c2-F1: EVERY attempted outcome after the first failure is
  // the same impossible attempt — a second FAILURE was previously
  // misclassified as two E-11 rows instead of thrown.
  assert.throws(
    () => cureGateRecoveryPass({
      lines: [act("A"), act("B")],
      origin: allKnown, passSync: "none",
      appendOutcome: (id: string): OwedAppendOutcome => (id === "A" ? "failed" : "failed"),
    }),
    RecoveryPrefixContractError,
  );
  // refused prefix ⇒ P-REFUSE, matrix never consulted
  const rf = cureGateRecoveryPass({
    lines: [gate("g1", "A"), act("A")],
    origin: allKnown, passSync: "none", appendOutcome: () => "not-attempted" as const,
  });
  assert.equal(rf.outcome, "P-REFUSE");
  // E-12 with no failure anywhere is a driver-contract violation
  assert.throws(
    () => cureGateRecoveryPass({ lines: [act("A")], origin: allKnown, passSync: "none", appendOutcome: () => noneAppended }),
    RecoveryPrefixContractError,
  );
  // audit c3-F1: an ATTEMPTED append for a GATED act (the gate is
  // already in the prefix — a second gate is the forbidden double-
  // append; the gate branch would silently swallow the claim into
  // P-COMPLETE/E-7) is a contract fault, thrown.
  assert.throws(
    () => cureGateRecoveryPass({
      lines: [act("A"), gate("gA", "A")],
      origin: allKnown, passSync: "none", appendOutcome: () => "failed" as const,
    }),
    RecoveryPrefixContractError,
  );
  // ...and NO append is attempted after the establishing sync failed
  // (§0/P-SYNCFAIL precedes the (a) loop, C10-1) — a claimed append
  // under passSync "failed" must never classify (was: E-7 inside
  // P-SYNCFAIL). B is gate-absent and unterminated: only the failed
  // sync forbids the append the driver reports.
  assert.throws(
    () => cureGateRecoveryPass({
      lines: [act("A"), gate("gA", "A"), act("B")],
      origin: allUnknown, passSync: "failed",
      appendOutcome: (id: string): OwedAppendOutcome => (id === "B" ? "succeeded" : "not-attempted"),
    }),
    RecoveryPrefixContractError,
  );
  // audit c3-F2: a DEMANDED establishing sync the driver omitted
  // (prefix demands it — unknown live-gate — yet passSync "none")
  // is a caller-contract fault, NEVER a laundered P-REFUSE: the
  // prefix is valid, no (c1a) violation exists to refuse it for.
  assert.throws(
    () => cureGateRecoveryPass({
      lines: [act("A"), gate("gA", "A")],
      origin: allUnknown, passSync: "none", appendOutcome: () => "not-attempted" as const,
    }),
    RecoveryPrefixContractError,
  );
  // ...and the E-6 face (unknown terminal, sync omitted) likewise.
  assert.throws(
    () => cureGateRecoveryPass({
      lines: [act("A"), cancel("cA", "A"), act("B"), gate("gB", "B")],
      origin: (rid: string) => (rid === "cA" ? "known-successful" : "unknown"),
      passSync: "none", appendOutcome: () => "not-attempted" as const,
    }),
    RecoveryPrefixContractError,
  );
  // audit c4-F1: a SKIPPED owed act before any failure is illegal —
  // the (a)-loop runs in log order, so A unattempted while B's
  // append FAILED classifies A E-12 and launders the skipped owed
  // append into a "normal" P-APPENDFAIL. A LATER failure cannot
  // justify skipping an EARLIER act. Thrown.
  assert.throws(
    () => cureGateRecoveryPass({
      lines: [act("A"), act("B")],
      origin: allKnown, passSync: "none",
      appendOutcome: (id: string): OwedAppendOutcome => (id === "A" ? "not-attempted" : "failed"),
    }),
    RecoveryPrefixContractError,
  );
  // (the legal mirror stays: failure FIRST, then unattempted —
  //  that is the halt, E-11 + E-12, asserted above)
  // audit c4-F2: an UNDEMANDED establishing sync cannot report an
  // outcome — §0 issues no sync when every terminal is established
  // and every live-gate is established. The old classifier inferred
  // failure solely from E-5/E-8 rows and ACCEPTED the impossible
  // "failed" as P-COMPLETE (all rows established → no E-5/E-8).
  assert.throws(
    () => cureGateRecoveryPass({
      lines: [act("A"), gate("gA", "A")],
      origin: allKnown, passSync: "failed", appendOutcome: () => "not-attempted" as const,
    }),
    RecoveryPrefixContractError,
  );
  // ...and the "succeeded" face of the same impossible report.
  assert.throws(
    () => cureGateRecoveryPass({
      lines: [act("A"), gate("gA", "A")],
      origin: allKnown, passSync: "succeeded", appendOutcome: () => "not-attempted" as const,
    }),
    RecoveryPrefixContractError,
  );
  // audit c5-F1: provenance answers must be STABLE across the pass —
  // an origin callback answering "unknown" at demand-validation then
  // "known-successful" at row-building laundered a failed demanded
  // sync into P-COMPLETE (E-7 rows instead of E-5/E-8). The pass now
  // snapshots provenance and rejects a conflicting second answer.
  assert.throws(
    () => {
      let seen = 0;
      return cureGateRecoveryPass({
        lines: [act("A"), gate("gA", "A")],
        origin: () => (++seen <= 1 ? "unknown" : "known-successful") as OriginFsyncOutcome,
        passSync: "failed", appendOutcome: () => "not-attempted" as const,
      });
    },
    RecoveryPrefixContractError,
    "unstable provenance answers must throw, never disagree between demand and rows",
  );
  // legal counterpart: a DEMANDED sync that SUCCEEDED classifies
  // normally (unsynced live-gate resolved by the pass's own sync,
  // V-g13 → E-7, no throw). NOTE the (a)-loop is likewise dead once
  // the sync succeeded (§0: every owed gate is durably established
  // by the same fsync — appending again is the double-append), so
  // every appendOutcome is "not-attempted" and an attempted report
  // under passSync "succeeded" throws like every other mis-scope.
  const demandedOk = cureGateRecoveryPass({
    lines: [act("A"), gate("gA", "A")],
    origin: allUnknown, passSync: "succeeded", appendOutcome: () => "not-attempted" as const,
  });
  assert.equal(demandedOk.outcome, "P-COMPLETE");
  // ...and after a SUCCEEDED demanded sync the (a)-loop IS live: a
  // gate-absent surviving act's owed append legitimately attempts
  // (E-7 via own-append provenance — must NOT throw).
  const postSyncAppend = cureGateRecoveryPass({
    lines: [act("A"), gate("gA", "A"), act("B")],
    origin: (rid: string) => (rid === "gA" ? "unknown" : "known-successful"),
    passSync: "succeeded",
    appendOutcome: (id: string): OwedAppendOutcome => (id === "B" ? "succeeded" : "not-attempted"),
  });
  assert.equal(postSyncAppend.outcome, "P-COMPLETE");
  if (postSyncAppend.outcome === "P-COMPLETE") {
    const rows = new Map(postSyncAppend.rows.map((r) => [r.act, r.row]));
    assert.equal(rows.get("A"), "E-7", "unsynced live-gate resolved by the pass's own sync (V-g13)");
    assert.equal(rows.get("B"), "E-7", "owed gate appended after the succeeded sync (own-append provenance)");
  }
});

/* ==================== TA-5 D1=A sweep (seam c3 m2) ================== */

function fakeProtocol(opts: {
  owed: Set<string>;
  cancelledOrSettled?: Set<string>;
  appendFail?: Set<string>;
}): CureGateProtocolIfc & { appended: string[] } {
  const appended: string[] = [];
  return {
    appended,
    owesGate(cureActId: string): boolean {
      if (opts.cancelledOrSettled?.has(cureActId)) throw new Error(`${cureActId} is cancelled/settled — gate never expressible`);
      return opts.owed.has(cureActId);
    },
    completePair(cureActId: string): CureGate {
      if (opts.appendFail?.has(cureActId)) throw new Error("storage failure");
      if (!opts.owed.has(cureActId)) throw new Error(`${cureActId} owes nothing`);
      opts.owed.delete(cureActId);
      appended.push(cureActId);
      return { id: `gate-${cureActId}`, kind: "cure-gate", cureActId, nonce: "b".repeat(64), schema: "tre-supervisor/1", ts: 0, episodeId: "e" };
    },
  } as unknown as CureGateProtocolIfc & { appended: string[] };
}

test("TA-5 D1=A sweep: owed pairs complete once; not-owed untouched; refusals never force a pair", () => {
  const owed = new Set(["A", "B"]);
  const p = fakeProtocol({ owed, cancelledOrSettled: new Set(["C"]), appendFail: new Set(["B"]) });
  const r = completeOwedCureGates(p, ["A", "B", "C", "D"]);
  assert.deepEqual(p.appended, ["A"], "one gate per act, after the act, once");
  // S7-F1: the append-face failure on B HALTS the sweep — C and D
  // come AFTER B so they are never queried: each stays OWED for the
  // next process (matrix E-12, C1-2).
  assert.deepEqual(r.notOwed, []);
  assert.deepEqual(r.refused, [{ cureActId: "B", face: "append", error: "storage failure" }]);
  assert.equal(r.halted, true);
  assert.deepEqual(r.unattempted, ["C", "D"]);
  // a second sweep over the already-complete act owes nothing (idempotent)
  const r2 = completeOwedCureGates(p, ["A"]);
  assert.deepEqual(r2.notOwed, ["A"]);
  assert.equal(r2.completed.length, 0);
  assert.equal(r2.halted, false);
});

test("S7-F1 (V-g9): an indeterminate append failure HALTS the sweep — no further append of any kind", () => {
  const owed = new Set(["A", "B", "C"]);
  const p = fakeProtocol({ owed, appendFail: new Set(["B"]) });
  const r = completeOwedCureGates(p, ["A", "B", "C"]);
  // A completed before the failure; B's append failed (definite OR
  // indeterminate — the seam cannot tell, so treat as indeterminate);
  // C is NEVER attempted even though it owes and could succeed.
  assert.deepEqual(p.appended, ["A"]);
  assert.equal(r.halted, true);
  assert.deepEqual(r.completed.map((g) => g.cureActId), ["A"]);
  assert.deepEqual(r.refused, [{ cureActId: "B", face: "append", error: "storage failure" }]);
  assert.deepEqual(r.unattempted, ["C"]);
  // C remains owed for the next process
  assert.equal(owed.has("C"), true);
});

test("S7-F1: owe-check refusals do NOT halt the sweep (nothing was attempted)", () => {
  const owed = new Set(["A", "B"]);
  const p = fakeProtocol({ owed, cancelledOrSettled: new Set(["A"]) });
  const r = completeOwedCureGates(p, ["A", "B"]);
  assert.equal(r.halted, false);
  assert.deepEqual(r.refused.map((x) => `${x.cureActId}/${x.face}`), ["A/owe-check"]);
  assert.deepEqual(p.appended, ["B"], "the sweep continues past an owe-check refusal");
  assert.deepEqual(r.unattempted, []);
});

test("S7-F5: an unparseable line in the claimed-validated prefix is a CONTRACT fault, never a laundered P-REFUSE", () => {
  // (c0) validation + §13.1 repair run BEFORE (c1a): corrupt input
  // reaching the scan means the caller violated its precondition —
  // a distinct error class, propagating through the pass.
  assert.throws(
    () => scanCureGatePrefix(["{"]),
    RecoveryPrefixContractError,
  );
  assert.throws(
    () => cureGateRecoveryPass({
      lines: ["{"], origin: allUnknown, passSync: "none",
      appendOutcome: () => "not-attempted" as const,
    }),
    RecoveryPrefixContractError,
  );
  // and it is NOT a RecoverySemanticViolationError (the classes stay
  // distinguishable: load failure vs semantic refusal)
  assert.throws(
    () => scanCureGatePrefix(["not json"]),
    (e: unknown) => !(e instanceof RecoverySemanticViolationError) && e instanceof RecoveryPrefixContractError,
  );
  // audit c7-F1 (throw-type hygiene, normative): a DRIVER-TRACE
  // contract fault on a VALID prefix — impossible append outcomes —
  // is the caller's fault, NOT a log-content refusal: it must be a
  // RecoveryPrefixContractError (driver-repair path) and never a
  // RecoverySemanticViolationError (which the pass's own catch turns
  // into a laundered P-REFUSE of a perfectly valid log).
  assert.throws(
    () => cureGateRecoveryPass({
      lines: [act("A"), act("B")],
      origin: allKnown, passSync: "none",
      appendOutcome: (id: string): OwedAppendOutcome => (id === "A" ? "failed" : "succeeded"),
    }),
    (e: unknown) => !(e instanceof RecoverySemanticViolationError) && e instanceof RecoveryPrefixContractError,
  );
  // ...and the inverse: a genuine log-content violation STAYS the
  // semantic class and is refused (never a contract error).
  assert.throws(
    () => scanCureGatePrefix([act("A"), gate("g1", "A"), gate("g2", "A")]),
    (e: unknown) => e instanceof RecoverySemanticViolationError && !(e instanceof RecoveryPrefixContractError),
  );
});

test("S7-F6 omitted matrix cells: E-2 no-demand, E-5 faces, E-7+E-12 cross-product under P-SYNCFAIL", () => {
  // (i) known-successful terminal + present UNSYNCED gate + no pass
  // sync: E-2, and NOTHING demands a sync (C18-1 — the inert gate
  // demands none, the established terminal demands none). audit c2-F2:
  // the gate's origin is UNKNOWN (gA unsynced) while the terminal
  // (cA) is known-successful — allKnown never exercised the unsynced
  // gate the matrix cell is about.
  const established = scanCureGatePrefix([act("A"), gate("gA", "A"), cancel("cA", "A")]);
  const gateUnsynced: (rid: string) => OriginFsyncOutcome = (rid) => (rid === "gA" ? "unknown" : "known-successful");
  assert.deepEqual(
    classifyCureGateAct(established, "A", gateUnsynced, "none", noneAppended),
    { row: "E-2", act: "A", cls: "extinguished", owed: false, gate: "inert" },
  );
  assert.equal(establishingSyncDemanded(established, gateUnsynced), false);
  // (ii) unknown terminal + gate ABSENT + failed establishing sync: E-5.
  const tNoGate = scanCureGatePrefix([act("A"), cancel("cA", "A")]);
  assert.deepEqual(
    classifyCureGateAct(tNoGate, "A", allUnknown, "failed", noneAppended),
    { row: "E-5", act: "A", cls: "neither", owed: false },
  );
  // (iii) unknown terminal + present ESTABLISHED gate + failed sync:
  // still E-5 (the gate being established does not rescue an
  // unestablished TERMINAL — the terminal is what must be durable).
  const tGateOk = scanCureGatePrefix([act("A"), gate("gA", "A"), cancel("cA", "A")]);
  assert.deepEqual(
    classifyCureGateAct(tGateOk, "A", (rid) => (rid === "gA" ? "known-successful" : "unknown"), "failed", noneAppended),
    { row: "E-5", act: "A", cls: "neither", owed: false },
  );
  // (iv)+(v) cross-product under P-SYNCFAIL: a live act with an
  // ESTABLISHED gate keeps E-7 while ANOTHER act's unestablished
  // terminal fails the demanded sync (E-5), and a live gate-absent
  // act skipped (unattempted) stays E-12 in the same P-SYNCFAIL pass.
  const p = cureGateRecoveryPass({
    lines: [act("A"), gate("gA", "A"), act("B"), act("C"), cancel("cC", "C")],
    origin: (rid) => (rid === "gA" ? "known-successful" : "unknown"),
    passSync: "failed", appendOutcome: () => "not-attempted" as const,
  });
  assert.equal(p.outcome, "P-SYNCFAIL");
  if (p.outcome === "P-SYNCFAIL") {
    const rows = new Map(p.rows.map((r) => [r.act, r.row]));
    assert.equal(rows.get("A"), "E-7", "established gate survives another act's sync failure (V-g13 per-file establishment)");
    assert.equal(rows.get("B"), "E-12");
    assert.equal(rows.get("C"), "E-5", "unknown terminal under a FAILED demanded sync is neither (V-g12(ii))");
  }
});

test("withdrawn-only guard: readjudication-group expresses withdrawn ONLY", () => {
  assert.deepEqual(dispositionOutcomeExpressible("readjudication-group"), ["withdrawn"]);
  const other = dispositionOutcomeExpressible("findingRef-artifact");
  assert.ok(other.includes("refiled") && other.includes("withdrawn"));
  assert.equal(TA5_ENFORCEMENT_SITE, "recovery.ts:completeOwedCureGates");
});

test("(c15) scanCureGatePrefix refuses an owner-act op outside OWNER_ACT_OPS_CLOSED_SET (closed-set fold c15)", () => {
  // The restart-classification half of the fold: an unnameable op is
  // malformed on its face and refuses the prefix (same P-REFUSE class
  // as the other semantic violations) — never skipped, because the
  // record may still carry cure effect (payload.cureActId) or collide
  // with an act id.
  const junk = (op: unknown) => JSON.stringify({ kind: "owner-act", id: "X1", op, payload: {} });
  for (const op of ["RESIDUAL-CURE", " residual-cure", null, 123, "audit-filing-2"]) {
    assert.throws(
      () => scanCureGatePrefix([act("A"), gate("g1", "A"), junk(op)]),
      RecoverySemanticViolationError,
      `op ${JSON.stringify(op)} must refuse the prefix at restart scan`,
    );
  }
  // Well-formed ops (including non-cure owner-acts) still scan clean.
  const facts = scanCureGatePrefix([
    JSON.stringify({ kind: "owner-act", id: "D1", op: "finding-disposition", payload: {} }),
    act("A"), gate("g1", "A"),
  ]);
  assert.equal(facts.gates.get("A")?.id, "g1", "in-set ops fold normally");
});

test("(c26) scanCureGatePrefix: the vocabulary refusal OUTRANKS an earlier semantic violation (precedence uniformity — fold c26)", () => {
  // c26 LOW: the scan used to interleave the vocabulary check with
  // the per-line semantic checks, so an EARLIER malformed
  // cancellation masked a LATER out-of-set op — the opposite order
  // from the cure index and the intake gate (both scan-then-
  // consume). The fold makes the scan two-pass: full parse +
  // vocabulary check before ANY line is consumed.
  const malformedCancel = JSON.stringify({ kind: "owner-act", id: "cX", op: "residual-cure-cancel", payload: {} });
  const junkOp = JSON.stringify({ kind: "owner-act", id: "X9", op: "bad", payload: {} });
  // Pre-fold behavior: cancellation-malformed at line 0 masked the
  // junk op at line 1. Post-fold: the vocabulary violation is the
  // reported one, regardless of position.
  assert.throws(
    () => scanCureGatePrefix([malformedCancel, junkOp]),
    (e: unknown) => e instanceof RecoverySemanticViolationError
      && /outside OWNER_ACT_OPS_CLOSED_SET/.test((e as Error).message)
      && /line 1/.test((e).message),
    "the vocabulary violation outranks the earlier semantic one",
  );
  // No over-closing: the pre-fold refusal reasons are all still
  // reachable when they are the only violation.
  assert.throws(() => scanCureGatePrefix([malformedCancel]),
    (e: unknown) => /no cureActId/.test((e as Error).message), "malformed cancel still refuses alone");
  const ok = scanCureGatePrefix([act("A"), gate("g1", "A")]);
  assert.equal(ok.gates.get("A")?.id, "g1", "valid prefix still scans clean");
});

test("(c27) scanCureGatePrefix stays linear in repeated same-kind terminals (O(n^2) fold — pushTerminal)", () => {
  // c27 LOW: pushTerminal rebuilt a kind-set from the whole prior
  // list per terminal — 10k repeat cancels cost ~310ms (quadratic);
  // the O(1) list[0]-kind compare costs ~6ms. The bound is set so a
  // quadratic regression trips it deterministically (quadratic would
  // be ~25s at this size) while the linear path clears it by orders
  // of magnitude — no timing flake in either direction.
  const actRec = JSON.stringify({ kind: "owner-act", id: "A", op: "residual-cure", payload: {} });
  const lines = [actRec];
  for (let i = 0; i < 50_000; i++) {
    lines.push(JSON.stringify({ kind: "owner-act", id: `c${i}`, op: "residual-cure-cancel", payload: { cureActId: "A" } }));
  }
  const t0 = Date.now();
  const facts = scanCureGatePrefix(lines);
  const dt = Date.now() - t0;
  assert.equal(facts.terminals.get("A")?.length, 50_000, "all facts collected");
  assert.ok(dt < 3000, `50k repeat terminals scanned in ${dt}ms — bound 3000ms (quadratic class ~25s)`);
});
