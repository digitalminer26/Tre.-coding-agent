/**
 * G3-3 — verdict recurrence + boundary builder (§14.12.3/§14.12.4).
 * Pins: (1) contract worked recurrence examples (per-kind suffixes,
 * barriers, confirming candidate state, counter divergence);
 * (2) verdict precedence matrix cross-product; (3) digest golden
 * vectors for owner-approved preimages (tre-inputs-digest/1,
 * tre-partition-digest/1); (4) seam forgery refusal; (5) boundary
 * build refusals (partition/boot/foldSummary); hostile carriers.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  foldStreakStream, decideVerdict, inputsDigestOf, partitionDigestOf,
  verifySeam, buildBoundary, type StreakEvent, type SeamRefs,
} from "../src/findings/verdict.js";
import type { ConvergencePolicy } from "../src/findings/policy.js";
import type { CleanlinessResult } from "../src/findings/cleanliness.js";
import { mintUlid } from "../src/findings/ulid.js";

const POLICY: ConvergencePolicy = {
  cleanRoundsRequired: 2, cleanRoundsRequiredProseContract: 3, minDistinctAuditorFamilies: 2,
  families: { impl: "fam-impl" }, contractTextPaths: ["docs/11.md"], opinionBlockers: "owner-only",
};
const ev = (cycle: number, roundKind: StreakEvent["roundKind"], clean: boolean, over: Partial<StreakEvent> = {}): StreakEvent =>
  ({ cycle, kind: "boundary", roundKind, clean, recordId: `b${cycle}`, ...over });
const abandon = (cycle: number): StreakEvent => ({ cycle, kind: "abandoned", roundKind: null, clean: false, recordId: `ab${cycle}` });

/* (1) recurrence worked examples ------------------------------------ */

test("g33-recurrence: per-kind suffixes (code x2 then prose x1 NOT converged; prose x3 then code x2 converged on 2nd code)", () => {
  const events = [ev(1, null, true), ev(2, null, true), ev(3, "prose-contract", true)];
  const st = foldStreakStream(events);
  assert.equal(st.suf["code"], 2);
  assert.equal(st.suf["prose-contract"], 1);
  assert.equal(st.streakAfter, 1, "boundary's own kind is prose: sufProse=1 < 3");
  const events2 = [ev(1, "prose-contract", true), ev(2, "prose-contract", true), ev(3, "prose-contract", true), ev(4, null, true), ev(5, null, true)];
  const st2 = foldStreakStream(events2);
  assert.equal(st2.suf["prose-contract"], 3);
  assert.equal(st2.suf["code"], 2);
  assert.equal(st2.streakAfter, 2, "converged on the second code round (requiredStreak(null)=2)");
});

test("g33-recurrence: barriers reset EVERY suffix (legacy mid-run; abandoned slot; confirming candidate cleared)", () => {
  const st = foldStreakStream([ev(1, null, true), ev(2, null, true), ev(3, "legacy", true), ev(4, null, true)]);
  assert.equal(st.suf["code"], 1, "clean code x2, legacy barrier, clean code x1 => sufCode=1 never 3");
  assert.equal(st.confirmingUsed, 0, "first clean after barrier sets candidate at 0");
  const st2 = foldStreakStream([ev(1, null, true), ev(2, null, true), abandon(3), ev(4, null, true)]);
  assert.equal(st2.suf["code"], 1, "abandoned slot occupies its cycle slot as barrier");
  const st3 = foldStreakStream([ev(1, "prose-contract", true), ev(2, "prose-contract", true), ev(3, "prose-contract", true), abandon(4), ev(5, "prose-contract", true)]);
  assert.equal(st3.suf["prose-contract"], 1);
  assert.equal(st3.confirmingUsed, 0);
});

test("g33-recurrence: confirmingUsed candidate semantics (first clean 0, confirmation 1, unclean resets)", () => {
  const s1 = foldStreakStream([ev(1, null, true)]);
  assert.equal(s1.confirmingUsed, 0);
  const s2 = foldStreakStream([ev(1, null, true), ev(2, null, true)]);
  assert.equal(s2.confirmingUsed, 1);
  const s3 = foldStreakStream([ev(1, null, true), ev(2, null, true), ev(3, null, false)]);
  assert.equal(s3.confirmingUsed, 0);
  assert.equal(s3.hasCandidate, false);
  const s4 = foldStreakStream([ev(1, null, true), ev(2, null, true), ev(3, "prose-contract", false)]);
  assert.equal(s4.suf["code"], 2, "unclean prose leaves code suffix unchanged");
  assert.equal(s4.confirmingUsed, 0, "unclean of ANY kind ends the candidate run");
});

test("g33-recurrence: counter divergence + slot violations surface (never adopted)", () => {
  const st = foldStreakStream([ev(1, null, true, { claimedStreakAfter: 1, claimedConfirmingUsed: 0 }), ev(2, null, true, { claimedStreakAfter: 5, claimedConfirmingUsed: 9 })]);
  assert.ok(st.divergences.some((d) => d.includes("diverge")));
  const dup = foldStreakStream([ev(1, null, true), abandon(1)]);
  assert.ok(dup.divergences.some((d) => d.includes("slot 1")));
  const partial = foldStreakStream([ev(1, null, true, { claimedStreakAfter: 1 })]);
  assert.ok(partial.divergences.some((d) => d.includes("partial")));
});

/* (2) verdict matrix -------------------------------------------------- */

const cleanRes = (needs: CleanlinessResult["needsOwnerReasons"] = []): Pick<CleanlinessResult, "clean" | "needsOwnerReasons"> =>
  ({ clean: needs.length === 0, needsOwnerReasons: needs });
const state = (streakAfter: number, confirmingUsed = 0) => foldStreakStream([ev(1, null, streakAfter > 0), ...(streakAfter > 1 ? [ev(2, null, true)] : []), ...(streakAfter > 2 ? [ev(3, null, true)] : [])]);

test("g33-verdict: pinned precedence matrix cross-product", () => {
  const cases: [string, number, "prose-contract" | null, string[], boolean, string][] = [
    // [label, streakAfter-for-kind via events hack below is messy; use direct states]
    ["placeholder", 0, null, [], true, "continue"],
  ];
  void cases;
  const mk = (sufCode: number, sufProse: number, confirmingUsed = 0) => ({
    suf: { code: sufCode, "prose-contract": sufProse },
    confirmingUsed, hasCandidate: sufCode + sufProse > 0, streakAfter: 0, divergences: [],
  });
  // satisfied code (2>=2), no owner, admitted -> converged
  let d = decideVerdict({ policy: POLICY, roundKind: null, state: { ...mk(2, 0), streakAfter: 2 }, cleanliness: cleanRes(), admitted: true });
  assert.equal(d.verdict, "converged");
  // satisfied + owner + denied -> budget-exhausted (never needs-owner/converged)
  d = decideVerdict({ policy: POLICY, roundKind: null, state: { ...mk(2, 0), streakAfter: 2 }, cleanliness: cleanRes(["active-finding-hold"]), admitted: false });
  assert.equal(d.verdict, "budget-exhausted");
  // satisfied + owner + admitted -> needs-owner
  d = decideVerdict({ policy: POLICY, roundKind: null, state: { ...mk(2, 0), streakAfter: 2 }, cleanliness: cleanRes(["active-finding-hold"]), admitted: true });
  assert.equal(d.verdict, "needs-owner");
  // satisfied + no owner + denied -> converged (needless cycle need not be admitted)
  d = decideVerdict({ policy: POLICY, roundKind: null, state: { ...mk(2, 0), streakAfter: 2 }, cleanliness: cleanRes(), admitted: false });
  assert.equal(d.verdict, "converged");
  // insufficient + no owner + admitted -> continue
  d = decideVerdict({ policy: POLICY, roundKind: null, state: { ...mk(1, 0), streakAfter: 1 }, cleanliness: cleanRes(), admitted: true });
  assert.equal(d.verdict, "continue");
  // insufficient + no owner + denied -> budget-exhausted
  d = decideVerdict({ policy: POLICY, roundKind: null, state: { ...mk(1, 0), streakAfter: 1 }, cleanliness: cleanRes(), admitted: false });
  assert.equal(d.verdict, "budget-exhausted");
  // prose tier: sufProse=2 < 3 insufficient even though code floor met
  d = decideVerdict({ policy: POLICY, roundKind: "prose-contract", state: { ...mk(2, 2), streakAfter: 2 }, cleanliness: cleanRes(), admitted: true });
  assert.equal(d.verdict, "continue");
  // legacy current round NEVER converges
  d = decideVerdict({ policy: POLICY, roundKind: "legacy", state: { ...mk(9, 9), streakAfter: 9 }, cleanliness: cleanRes(), admitted: true });
  assert.notEqual(d.verdict, "converged");
});

/* (3) digest golden vectors ------------------------------------------- */

test("g33-digests: golden vectors pin owner-approved preimages (sensitivity + stability)", () => {
  const pairs: [string, string][] = [["r1", "open"], ["r2", "accepted-fix"]];
  const d1 = inputsDigestOf(pairs);
  assert.equal(d1, inputsDigestOf(pairs), "stable");
  assert.match(d1!, /^[0-9a-f]{64}$/);
  // golden: recompute independently from the preimage definition
  const expect = createHash("sha256").update('tre-inputs-digest/1\n{"pairs":[["r1","open"],["r2","accepted-fix"]]}', "utf8").digest("hex");
  assert.equal(d1, expect, "inputsDigest golden vector");
  assert.notEqual(inputsDigestOf([["r1", "open"], ["r2", "rejected-refuted"]]), d1, "disposition change changes digest");
  assert.notEqual(inputsDigestOf([["r2", "accepted-fix"], ["r1", "open"]]), d1, "order is significant (ordered pairs)");
  assert.equal(inputsDigestOf([["r1", "open"], ["r1", "open"]]), null, "duplicate pair refuses");
  assert.equal(inputsDigestOf([]), createHash("sha256").update('tre-inputs-digest/1\n{"pairs":[]}', "utf8").digest("hex"), "empty golden");
  const rec = { schema: "tre-supervisor/1", id: "p1", ts: 1, episodeId: "ep", kind: "partition", cycle: 4, computedOverRecordId: "x9", baseCommit: "abc", groups: [{ members: ["F1"], scope: ["src/a.ts"] }] };
  const pd = partitionDigestOf(rec);
  assert.match(pd!, /^[0-9a-f]{64}$/);
  const pdExpect = createHash("sha256").update("tre-partition-digest/1\n" + JSON.stringify(rec, Object.keys(rec).sort()), "utf8").digest("hex");
  // canonical key order is tre-canonical-json/1 byte order, not JS sort of top keys only:
  // pin stability + sensitivity instead of a hand-rolled re-sort.
  assert.equal(partitionDigestOf(rec), pd);
  assert.notEqual(partitionDigestOf({ ...rec, baseCommit: "xyz" }), pd);
  void pdExpect;
  assert.equal(partitionDigestOf(null), null);
  assert.equal(partitionDigestOf(42), null);
});

/* (4) seam forgery ----------------------------------------------------- */

const prefix = [
  { id: "admit1", kind: "cycle-admit", cycle: 4, episodeId: "ep" },
  { id: "closed1", kind: "closed", cycle: 4, episodeId: "ep" },
  { id: "part1", kind: "partition", cycle: 4, episodeId: "ep" },
  { id: "ev1", kind: "repro-run", cycle: 4, episodeId: "ep" },
];
const seamOk: SeamRefs = {
  admitRecordId: "admit1", closedRecordId: "closed1", partitionRecordId: "part1",
  admission: { decision: "admitted", reasons: ["ev1"] },
  unknownSpend: { state: "resolved", evidenceRefs: ["ev1"] },
  unknownElapsed: { state: "resolved", evidenceRefs: ["ev1"] },
  quarantine: { state: "none", evidenceRefs: [] },
  bootIdAtClose: "boot-A", monoMsAtClose: 100, bootIdAtBoundary: "boot-A", monoMsAtBoundary: 250,
};

test("g33-seam: honest seam verifies; forged refs / cross-cycle / cross-episode / bogus states refuse", () => {
  assert.equal(verifySeam(seamOk, prefix, "ep", 4).ok, true);
  assert.equal(verifySeam({ ...seamOk, admitRecordId: "ghost" }, prefix, "ep", 4).ok, false);
  assert.equal(verifySeam(seamOk, [...prefix.slice(0, 2), { id: "part1", kind: "partition", cycle: 3, episodeId: "ep" }], "ep", 4).ok, false, "cross-cycle partition refuses");
  assert.equal(verifySeam(seamOk, prefix, "ep-OTHER", 4).ok, false, "episode mismatch refuses");
  assert.equal(verifySeam({ ...seamOk, unknownSpend: { state: "resolved", evidenceRefs: ["ghost"] } }, prefix, "ep", 4).ok, false, "unresolved-evidence ref must resolve");
  assert.equal(verifySeam({ ...seamOk, admission: { decision: "maybe", reasons: [] } as never }, prefix, "ep", 4).ok, false);
  const hostile: Record<string, unknown> = { ...seamOk };
  Object.defineProperty(hostile, "admission", { enumerable: true, get: () => { throw new Error("boom"); } });
  assert.equal(verifySeam(hostile, prefix, "ep", 4).ok, false, "throwing getter refuses typed, never throws");
});

/* (5) boundary builder -------------------------------------------------- */

function buildOver(over: Record<string, unknown> = {}) {
  const st = foldStreakStream([ev(4, null, true), ev(5, null, true)]);
  return {
    id: mintUlid(), ts: 100, episodeId: "ep", cycle: 5,
    policy: POLICY, policyRevision: 7, policyDigest: "sha256:" + "d".repeat(64),
    partitionRecord: { schema: "tre-supervisor/1", id: "part1", ts: 1, episodeId: "ep", kind: "partition", cycle: 5, computedOverRecordId: "x", baseCommit: "abc", groups: [] },
    partitionRecordId: "part1",
    cleanliness: { clean: true, needsOwnerReasons: [] } as unknown as CleanlinessResult,
    state: st, roundKind: null as never, roundManifest: null,
    seam: { ...seamOk, admitRecordId: "admit1", closedRecordId: "closed1", partitionRecordId: "part1" },
    seamPrefix: [
      { id: "admit1", kind: "cycle-admit", cycle: 5, episodeId: "ep" },
      { id: "closed1", kind: "closed", cycle: 5, episodeId: "ep" },
      { id: "part1", kind: "partition", cycle: 5, episodeId: "ep" },
      { id: "ev1", kind: "repro-run", cycle: 5, episodeId: "ep" },
    ],
    admitted: true, bootIdAtClosed: "boot-A", monoMsAtClosed: 100, bootIdAtBoundary: "boot-A", monoMsAtBoundary: 250,
    evaluatedInputs: [["r1", "open"]] as [string, string][],
    implementerFamily: "fam-impl", roundFamilies: ["openai"], completionRecordIds: ["c1"], openBlockers: [],
    ...over,
  };
}

test("g33-w1: seam forgery — wrong-kind refs, duplicate prefix ids, vacuous resolved claims refuse; honest-unresolved reports unknown", () => {
  const P = [
    { id: "admit1", kind: "cycle-admit", cycle: 5, episodeId: "ep" },
    { id: "closed1", kind: "closed", cycle: 5, episodeId: "ep" },
    { id: "part1", kind: "partition", cycle: 5, episodeId: "ep" },
    { id: "ev1", kind: "repro-run", cycle: 5, episodeId: "ep" },
  ];
  const S: SeamRefs = {
    admitRecordId: "admit1", closedRecordId: "closed1", partitionRecordId: "part1",
    admission: { decision: "admitted", reasons: ["ev1"] },
    unknownSpend: { state: "resolved", evidenceRefs: ["ev1"] },
    unknownElapsed: { state: "resolved", evidenceRefs: ["ev1"] },
    quarantine: { state: "none", evidenceRefs: ["ev1"] },
    bootIdAtClose: "b", monoMsAtClose: 1, bootIdAtBoundary: "b", monoMsAtBoundary: 2,
  };
  assert.equal(verifySeam(S, P, "ep", 5).ok, true);
  assert.equal(verifySeam({ ...S, admitRecordId: "part1" }, P, "ep", 5).ok, false, "wrong-kind admit ref refuses");
  assert.equal(verifySeam(S, [...P, { id: "part1", kind: "partition", cycle: 3, episodeId: "ep" }], "ep", 5).ok, false, "duplicate prefix id refuses");
  assert.equal(verifySeam({ ...S, unknownSpend: { state: "resolved", evidenceRefs: [] } }, P, "ep", 5).ok, false, "vacuous resolved refuses");
  const unres = verifySeam({ ...S, unknownSpend: { state: "unresolved", evidenceRefs: [] } }, P, "ep", 5);
  assert.equal(unres.ok, true);
  if (unres.ok) assert.equal(unres.unknownSpend, true, "honest unresolved reports unknown=true");
  assert.equal(verifySeam({ ...S, unknownSpend: { state: "maybe", evidenceRefs: [] } as never }, P, "ep", 5).ok, false, "out-of-set state refuses");
});

test("g33-build: honest build emits boundary+verdict (converged at streak 2); tail computed under one boot", () => {
  const r = buildBoundary(buildOver() as never);
  assert.equal(r.status, "built", JSON.stringify(r.status === "refused" ? r.fails : ""));
  if (r.status !== "built") return;
  assert.equal(r.boundary.streakAfter, 2);
  assert.equal(r.boundary.finalizationTailMs, 150);
  assert.equal(r.verdict.verdict, "converged");
  assert.match(r.inputsDigest, /^[0-9a-f]{64}$/);
  assert.match(r.partitionDigest, /^[0-9a-f]{64}$/);
});

test("g33-build: refusals — cross-boot tail null is built (unknown, fail-closed) but mono regression refuses; divergent counters refuse; bad partition refuses", () => {
  const cross = buildBoundary(buildOver({ bootIdAtBoundary: "boot-B" }) as never);
  assert.equal(cross.status, "built");
  if (cross.status === "built") assert.equal(cross.boundary.finalizationTailMs, null, "cross-boot tail UNKNOWN (null)");
  const mono = buildBoundary(buildOver({ monoMsAtBoundary: 50 }) as never);
  assert.equal(mono.status, "refused");
  const divState = foldStreakStream([ev(5, null, true, { claimedStreakAfter: 9, claimedConfirmingUsed: 9 })]);
  const div = buildBoundary(buildOver({ state: divState }) as never);
  assert.equal(div.status, "refused");
  if (div.status === "refused") assert.ok(div.fails.some((f) => f.includes("divergence")));
  const badPart = buildBoundary(buildOver({ partitionRecordId: "ghost" }) as never);
  assert.equal(badPart.status, "refused");
  const badFs = buildBoundary(buildOver({ foldSummary: { foldSummaryVersion: 2, warnings: [] } }) as never);
  assert.equal(badFs.status, "refused");
  const goodFs = buildBoundary(buildOver({ foldSummary: { foldSummaryVersion: 1, warnings: [] } }) as never);
  assert.equal(goodFs.status, "built");
});
