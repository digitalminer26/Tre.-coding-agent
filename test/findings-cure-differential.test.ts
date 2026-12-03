/**
 * X-4 · the step-7/8 DIFFERENTIAL (mandated by the step-7 seam note
 * c3 m2): `recovery.ts#completeOwedCureGates` driven over the REAL
 * `cure.ts` CureProtocol and over the step-7 fakes on identical
 * prefix scenarios — SAME owed / not-owed / refusal classification.
 * The fake may model failure injection only, never policy.
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { completeOwedCureGates } from "../src/findings/recovery.js";
import {
  CureProtocol,
  CureRefusalError,
  CureAppendIndeterminateError,
  type CurePrefixRecord,
} from "../src/findings/cure.js";
import { cureSettlementId } from "../src/findings/records.js";
import type { CureGate, CureGateProtocolIfc } from "../src/findings/records.js";

/* ================= scenario table (prefix shapes) =================== */

const A = (id: string): CurePrefixRecord => ({
  id, kind: "owner-act", op: "residual-cure", ts: 1, episodeId: "ep1",
  payload: { findingId: `F-${id}`, survivorId: `S-${id}`, route: "accepted-fix", commitment: { digest: "0".repeat(64), preimage: "{}" } },
});
const G = (id: string, cureActId: string): CurePrefixRecord => ({ id, kind: "cure-gate", ts: 2, episodeId: "ep1", cureActId, nonce: "a".repeat(64) });
const X = (id: string, cureActId: string): CurePrefixRecord => ({ id, kind: "owner-act", op: "residual-cure-cancel", ts: 3, episodeId: "ep1", payload: { cureActId } });
const S = (id: string, cureActId: string): CurePrefixRecord => ({ id, kind: "residual-cure-settlement", ts: 4, episodeId: "ep1", cureActId, route: "accepted-fix", evidenceRef: "R1", ancestryWitness: null });
const RUN = (id: string): CurePrefixRecord => ({ id, kind: "repro-run", ts: 5, episodeId: "ep1" });

interface Scenario {
  name: string;
  prefix: CurePrefixRecord[];
  ids: string[];
  /** expected owed classification per id (the step-7 matrix face) */
  owed: Record<string, boolean | "throw-unknown">;
}

const SCENARIOS: Scenario[] = [
  { name: "crash window: act only", prefix: [A("A")], ids: ["A"], owed: { A: true } },
  { name: "pair complete", prefix: [A("A"), G("g1", "A")], ids: ["A"], owed: { A: false } },
  { name: "cancelled after gate", prefix: [A("A"), G("g1", "A"), X("x1", "A")], ids: ["A"], owed: { A: false } }, // A5: a cancel only validates post-gate (cure-gate-owed before)
  { name: "settled with gate", prefix: [A("A"), G("g1", "A"), S(cureSettlementId("A"), "A")], ids: ["A"], owed: { A: false } },
  { name: "unknown act", prefix: [A("A")], ids: ["Z"], owed: { Z: "throw-unknown" } },
  { name: "mixed batch incl. noise records", prefix: [A("A"), RUN("R1"), A("B"), G("gB", "B")], ids: ["A", "Z", "B"], owed: { A: true, Z: "throw-unknown", B: false } },
  { name: "malformed double gate", prefix: [A("A"), G("g1", "A"), G("g2", "A")], ids: ["A"], owed: { A: "throw-unknown" } }, // real impl THROWS gate-exists (owe-check face); the fake models it as refusal too
];

test("X-4 differential: real protocol and step-7 fake agree owed/not-owed/refuse on every scenario", () => {
  for (const sc of SCENARIOS) {
    // real protocol over the scenario prefix
    const realPrefix = [...sc.prefix];
    const real = new CureProtocol({
      prefix: () => realPrefix,
      append: { append(rec) { realPrefix.push(rec as unknown as CurePrefixRecord); } },
      mintNonce: () => "f".repeat(64),
    });
    // the step-7 fake: classification-only oracle (policy mirrored
    // from the scenario table — the fake owes NO independent policy)
    const fakeOwes = (id: string): boolean => {
      const v: boolean | "throw-unknown" | undefined = sc.owed[id];
      if (v === undefined || v === "throw-unknown") throw new Error(`cure-unknown-act '${id}'`);
      return v;
    };
    const fake: CureGateProtocolIfc = {
      owesGate: fakeOwes,
      completePair: (id) => {
        if (!fakeOwes(id)) throw new Error("not owed");
        return gateShim(id);
      },
    };

    const realResult = completeOwedCureGates(real, sc.ids);
    const fakeResult = completeOwedCureGates(fake, sc.ids);

    assert.deepEqual(
      {
        completed: realResult.completed.map((g) => g.cureActId).sort(),
        notOwed: [...realResult.notOwed].sort(),
        refused: realResult.refused.map((r) => `${r.cureActId}:${r.face}`).sort(),
        halted: realResult.halted,
        unattempted: [...realResult.unattempted].sort(),
      },
      {
        completed: fakeResult.completed.map((g) => g.cureActId).sort(),
        notOwed: [...fakeResult.notOwed].sort(),
        refused: fakeResult.refused.map((r) => `${r.cureActId}:${r.face}`).sort(),
        halted: fakeResult.halted,
        unattempted: [...fakeResult.unattempted].sort(),
      },
      `scenario '${sc.name}': sweep faces diverge`,
    );
    // every owed act got exactly one gate appended, after the act
    for (const g of realResult.completed) {
      const pos = realPrefix.findIndex((r) => r.kind === "cure-gate" && r.cureActId === g.cureActId);
      const actPos = realPrefix.findIndex((r) => r.id === g.cureActId);
      assert.ok(pos > actPos, `gate appended after the act (O1) in '${sc.name}'`);
    }
  }
});

const gateShim = (cureActId: string): CureGate => ({
  schema: "tre-supervisor/1", id: `gate-${cureActId}`, ts: 1, episodeId: "ep1",
  kind: "cure-gate", cureActId, nonce: "f".repeat(64),
});

/* ============ V-g9 halt with the REAL append failure faces =========== */

test("V-g9 / P-APPENDFAIL with the real appender: indeterminate append halts the sweep, remainder stays owed", () => {
  const prefix: CurePrefixRecord[] = [A("A"), A("B"), A("C")];
  let appends = 0;
  const real = new CureProtocol({
    prefix: () => prefix,
    append: {
      append(rec) {
        appends++;
        if (appends === 2) throw new CureAppendIndeterminateError("fsync outcome unknown");
        prefix.push(rec as unknown as CurePrefixRecord);
      },
    },
    mintNonce: () => "f".repeat(64),
  });
  const res = completeOwedCureGates(real, ["A", "B", "C"]);
  assert.equal(res.completed.length, 1, "A gated");
  assert.equal(res.halted, true, "indeterminate failure = append face");
  assert.deepEqual(res.refused.map((r) => `${r.cureActId}:${r.face}`), ["B:append"]);
  assert.deepEqual(res.unattempted, ["C"], "C stays owed for the next process (E-12)");
  assert.equal(appends, 2, "nothing appended after the failure (V-g9)");
});

test("definite append failure (pre-mutation class) takes the SAME halt face (sweep cannot distinguish, cures honest typing only)", () => {
  const prefix: CurePrefixRecord[] = [A("A"), A("B")];
  const real = new CureProtocol({
    prefix: () => prefix,
    append: { append() { throw new Error("log refused before any mutation"); } },
    mintNonce: () => "f".repeat(64),
  });
  const res = completeOwedCureGates(real, ["A", "B"]);
  assert.equal(res.halted, true);
  assert.deepEqual(res.unattempted, ["B"]);
});
