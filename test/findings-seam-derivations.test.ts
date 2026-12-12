/**
 * Step 3 — seam derivations (§14.13.4a elapsed, §14.12.2 queue,
 * §14.12.3 refusal-filing + norm-ratification rows).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { deriveElapsed, derivePendingQueue, deriveRefusalFiling, deriveNormRatification } from "../src/findings/seam-derivations.js";
import { derivedFindingIdFor } from "../src/findings/records.js";
import type { CycleRecord } from "../src/findings/records.js";

const cyc = (id: string, cycle: number, phase: "admit" | "closed", over: Record<string, unknown> = {}): CycleRecord => ({
  schema: "tre-supervisor/1", id, ts: 1000, episodeId: "ep", kind: "cycle", cycle, phase,
  admitted: true, reason: "within-budget", estimateUsd: 0, spentUsd: 0, unknownSpendUsd: 0,
  elapsedS: 0, confirming: false, ...over,
} as CycleRecord);

test("seam-elapsed: closed spans sum; open admit unknown; mono regression unknown; close-without-admit unknown", () => {
  const ok = deriveElapsed([cyc("a1", 1, "admit", { ts: 0 }), cyc("c1", 1, "closed", { ts: 7200_000 })]);
  assert.equal(ok.unknownElapsed, false);
  assert.equal(ok.elapsedS, 7200);
  const open = deriveElapsed([cyc("a1", 1, "admit", { ts: 0 })]);
  assert.equal(open.unknownElapsed, true);
  const regress = deriveElapsed([
    cyc("a1", 1, "admit", { ts: 0, bootId: "b", monoMsAtAdmit: 500 }),
    cyc("c1", 1, "closed", { ts: 1000, bootId: "b", monoMsAtClose: 100 }),
  ]);
  assert.equal(regress.unknownElapsed, true);
  assert.equal(deriveElapsed([cyc("c1", 1, "closed")]).unknownElapsed, true);
  const hostile = deriveElapsed(null as never);
  assert.equal(hostile.unknownElapsed, true);
});

test("seam-queue+refusal+norm: drained/voided settle; refusal needs derived filing; drafted-norm human-review opens", () => {
  assert.equal(derivePendingQueue([{ seq: 1, drained: true, voided: false } as never]).nonempty, false);
  assert.equal(derivePendingQueue([{ seq: 1, drained: false, voided: false } as never]).nonempty, true);
  assert.equal(derivePendingQueue(null as never).nonempty, true, "hostile carrier fails closed");
  const refusal = { kind: "audit-filing-intake-refusal", id: "ref1" };
  assert.equal(deriveRefusalFiling([refusal as never], derivedFindingIdFor).refusalFilingMissing, true);
  const filed = [refusal, { kind: "audit-finding", id: derivedFindingIdFor("ref1") }];
  assert.equal(deriveRefusalFiling(filed as never, derivedFindingIdFor).refusalFilingMissing, false);
  const hr = [{ id: "F1", route: "human-review", affectedNorm: { normId: "N1", doc: "d", anchor: "a" } }] as never;
  assert.equal(deriveNormRatification(hr, { N1: "drafted" }, []).normRatificationOpen, true);
  assert.equal(deriveNormRatification(hr, { N1: "ratified" }, []).normRatificationOpen, false);
  assert.equal(deriveNormRatification([], {}, ["blk1"]).normRatificationOpen, true, "unanswered P13 blocker opens");
  assert.equal(deriveNormRatification(null as never, {}, []).normRatificationOpen, true, "hostile fails closed open");
});

test("seam-audit: duplicate admit/closed fault closed; hostile queue entry fails closed nonempty", () => {
  const dupAdmit = deriveElapsed([cyc("a1", 1, "admit", { ts: 0 }), cyc("a2", 1, "admit", { ts: 999999 }), cyc("c1", 1, "closed", { ts: 3600_000 })]);
  assert.equal(dupAdmit.unknownElapsed, true);
  assert.equal(derivePendingQueue([{ seq: "x", drained: false, voided: false } as never]).nonempty, true, "malformed entry never settles the queue");
  assert.equal(derivePendingQueue([{ seq: 1, drained: "yes", voided: false } as never]).nonempty, true, "non-boolean drained fails closed");
});
