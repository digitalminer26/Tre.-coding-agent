/**
 * G1 step 3 — `src/findings/queue.ts` tests (§14.12.2 step 5 state
 * machine; NDR-v caller sites).
 *
 * Pins the traps (mapping row v + the schema's counterexamples):
 *   - ndr-v-one-prefix-one-class: P3, the drain excuse and the stall
 *     candidate re-derive the SAME classification as `fold.ts#
 *     effectException` against ONE prefix (a caller differing from
 *     the fold is the v26 BLOCKER);
 *   - the v15 pre-drain-scan bypass counterexample (two same-act
 *     entries, drifting receipts, first drained then crash — the scan
 *     visits both);
 *   - the TRIPLE identity (C11-M7): a colliding channel-open never
 *     fuses two streams' acts; its entries are refused, cited by the
 *     duplicate channel-open record id;
 *   - voided entries excluded from P1–P3 and from the duplicate
 *     scan's pair formation (C12-M5 / v20 c13 finding 5);
 *   - the cancelled cure is terminally cleared for quiescence
 *     (R5-C20P-3) and is never a stall candidate;
 *   - the replayable stall anchor (deterministic in
 *     (anchorTs, nowMs, quiesceWaitMaxMs)).
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  p1TransportMatch,
  p1MatchCount as p1MatchCountLocal,
  p2Integrity,
  p3EffectCompletion,
  evaluateEntry,
  preDrainScan,
  drain,
  stallVerdict,
  isStallCandidate,
  validateRetire,
  sameIdentity,
  type QueueEntry,
  type LogActView,
  type ScanInput,
} from "../src/findings/queue.js";
import { effectException } from "../src/findings/fold.js";

const entry = (over: Partial<QueueEntry>): QueueEntry => ({
  channelOpenRecordId: "cor-1",
  channelId: "ch-1",
  actId: "A",
  seq: 1,
  queueReceiptId: "r1",
  payload: "{}",
  drained: false,
  voided: false,
  ...over,
});

const act = (over: Partial<LogActView>): LogActView => ({
  channelOpenRecordId: "cor-1",
  channelId: "ch-1",
  actId: "A",
  queueReceiptId: "r1",
  payload: "{}",
  ...over,
});

/* ── P1–P3 basics ───────────────────────────────────────────────────── */

test("P1 matches by the TRIPLE only; receipt equality is NOT a matching condition", () => {
  const e = entry({ queueReceiptId: "r-entry" });
  const a = act({ queueReceiptId: "r-act" }); // receipt drift does NOT block P1
  assert.equal(sameIdentity(e, a), true);
  assert.notEqual(p1TransportMatch(e, [a]), null, "P1 is act identity alone");
  // C11-M7: same (channelId, actId) under a DIFFERENT channel-open
  // is a distinct identity (never fused):
  const other = act({ channelOpenRecordId: "cor-2" });
  assert.equal(p1TransportMatch(e, [other]), null);
});

test("P2 requires receipt equality AND byte-identical canonical payload", () => {
  const a = act({});
  assert.equal(p2Integrity(entry({}), a), true);
  assert.equal(p2Integrity(entry({ queueReceiptId: "drift" }), a), false);
  assert.equal(p2Integrity(entry({ payload: '{"a":1}' }), a), false);
});

test("P3: a landed act without its effect is class B owed — never 'unmatched'", () => {
  const e = entry({ effect: { effectPresent: false, isUnsettledCure: false, isCancelledCure: false, isEmptyEffectOp: false, exceptionClass: "other" } });
  const r = p3EffectCompletion(e, act({}));
  assert.equal(r.matched, true, "transport-matched while owed (v15's both-matched-and-not contradiction is gone)");
  assert.equal(r.settled, false);
  assert.equal(r.why, "owed");
  assert.equal(evaluateEntry(e, act({})).fails, true, "an owed effect fails the emptiness test");
});

/* ── ndr-v-one-prefix-one-class: the caller sweep over ONE prefix ──── */

test("ndr-v-one-prefix-one-class: P3, the drain excuse and the stall site re-derive the fold's classification", () => {
  // ONE prefix: a confirmed, unsettled residual-cure act whose
  // derived settlement id is absent. The fold's shared predicate
  // (class derived-settlement, expected-vs-produced equality) is
  // the single source; each queue site must agree.
  const cure = entry({
    actId: "cure-1",
    effect: {
      effectPresent: false,
      isUnsettledCure: true,
      isCancelledCure: false,
      isEmptyEffectOp: false,
      exceptionClass: "derived-settlement",
      effectDigest: null,
      expectedEffectDigest: null,
    },
  });
  const matched = act({ actId: "cure-1" });
  // The fold classification (the authority): the NDR-v named
  // exception covers an unsettled cure whose settlement simply does
  // not exist yet — the schema excuse class (ii). The queue site
  // routes it as excluded and MUST agree with isStallCandidate.
  const p3 = p3EffectCompletion(cure, matched);
  assert.equal(p3.settled, true, "the cure contributes no owed effect");
  assert.equal(p3.excluded, true);
  const report = evaluateEntry(cure, matched);
  assert.equal(isStallCandidate(report), false, "never a quiesce-stall candidate (route vacated per NDR-v)");
  // And the shared predicate agrees on the digest-equality rule
  // (the equality a settled-but-mismatched derived act would need):
  assert.equal(
    effectException({ effectKind: "residual-cure", class: "derived-settlement", effectDigest: "x", expectedEffectDigest: "y" }),
    false,
  );
  // Terra C2 (v38 round 2, T2-F2): UNMATCHED the act itself is owed
  // (P1 fails) — the drain schedules it and the exclusion keeps it
  // OUT of `outstanding`-as-B-work only in the matched view below.
  const res = drain({ entries: [cure], acts: [] }, []);
  assert.deepEqual(res.drainedSeqs, [1], "unmatched cure drains");
  assert.deepEqual(res.outstanding, [1], "unmatched: the act is owed (P1), the NDR-v exclusion never claims otherwise");
  // Matched variant: the act already consumed the triple — the drain
  // skips (v38 round 2, T2-F2: matched ⇒ skip, receipt view cannot
  // override) and the NDR-v exclusion means the entry owes nothing:
  // the emptiness test passes with the exclusion.
  const resM = drain({ entries: [cure], acts: [matched] }, []);
  assert.deepEqual(resM.outstanding, [], "matched + excluded: the emptiness test passes with the exclusion");
  assert.deepEqual(resM.skippedSeqs, [1], "the consumed triple is never re-appended");
});

test("R5-C20P-3: a cure exited by residual-cure-cancel passes P1–P3 with the cancellation as clearing evidence", () => {
  const cancelled = entry({
    actId: "cure-2",
    drained: true,
    effect: { effectPresent: false, isUnsettledCure: true, isCancelledCure: true, isEmptyEffectOp: false },
  });
  const r = p3EffectCompletion(cancelled, act({ actId: "cure-2" }));
  assert.equal(r.settled, true);
  assert.equal(r.why, "excluded-cancelled", "the vacated settlement id is never an owed effect");
  // Digest MISMATCH on a candidate settlement value fails closed —
  // owed (the shared predicate refuses it; the excuse never excuses
  // a bad digest):
  const mismatch = entry({
    seq: 9,
    actId: "cure-3",
    effect: {
      effectPresent: false, isUnsettledCure: true, isCancelledCure: false, isEmptyEffectOp: false,
      exceptionClass: "derived-settlement", effectDigest: "x", expectedEffectDigest: "y",
    },
  });
  const rm = p3EffectCompletion(mismatch, act({ actId: "cure-3" }));
  assert.equal(rm.settled, false);
  assert.equal(rm.why, "owed");
});

test("the EMPTY-effect ops (lineage-edge-retire / residual-cure-cancel) drain effect-less without an excuse", () => {
  const retire = entry({
    actId: "retire-1",
    effect: { effectPresent: false, isUnsettledCure: false, isCancelledCure: false, isEmptyEffectOp: true },
  });
  const r = p3EffectCompletion(retire, act({ actId: "retire-1" }));
  assert.equal(r.settled, true);
  assert.equal(r.why, "excluded-empty-ops");
});

/* ── pre-drain full scan ────────────────────────────────────────────── */

test("v15 counterexample: same act, same payload, drifting receipts, first drained then crash — the scan visits BOTH", () => {
  const e1 = entry({ seq: 1, queueReceiptId: "r1", drained: true });
  const e2 = entry({ seq: 2, queueReceiptId: "r2" });
  const scan = preDrainScan({ entries: [e1, e2], acts: [act({})] });
  assert.equal(scan.drainable, false);
  assert.equal(scan.faults.length, 1);
  assert.equal(scan.faults[0]!.kind, "queue-receipt-divergence");
  assert.equal(scan.faults[0]!.seq, 2);
});

test("drift reference is the matched act's receipt when the act exists (§14.12.3 single drift algorithm)", () => {
  // Act cites r2: the FIRST entry drifts, not the second.
  const e1 = entry({ seq: 1, queueReceiptId: "r1" });
  const e2 = entry({ seq: 2, queueReceiptId: "r2" });
  const scan = preDrainScan({ entries: [e1, e2], acts: [act({ queueReceiptId: "r2" })] });
  assert.deepEqual(scan.faults.map((f) => f.seq), [1]);
  // No act at all: reduces to the no-act special case (second drifts).
  const noAct = preDrainScan({ entries: [e1, e2], acts: [] });
  assert.deepEqual(noAct.faults.map((f) => f.seq), [2]);
});

test("differing payloads under one act identity: append-conflict decided by the two entries ALONE (v18 finding 3)", () => {
  const e1 = entry({ seq: 1, queueReceiptId: "r1", payload: '{"a":1}' });
  const e2 = entry({ seq: 2, queueReceiptId: "r2", payload: '{"a":2}' });
  const scan = preDrainScan({ entries: [e1, e2], acts: [] }); // no act exists to consult
  // v38 round 2 (T3-F1): the fault kinds are INDEPENDENT. e2 differs
  // from the anchor in the PAYLOAD (append-conflict) AND in the
  // RECEIPT (queue-receipt-divergence, reference = anchor r1) — both
  // stand. The §14.12.3 three-row example separates them only where
  // one dimension matches the anchor.
  assert.equal(scan.faults.length, 2);
  assert.deepEqual(
    scan.faults.map((f) => f.kind).sort(),
    ["append-conflict", "queue-receipt-divergence"],
  );
});

test("channel-id collision: duplicate channel's entries are refused per entry and CITED; first channel drains untouched (C11-M7)", () => {
  const c1 = entry({ seq: 1, channelOpenRecordId: "cor-first", actId: "A" });
  const c2 = entry({ seq: 2, channelOpenRecordId: "cor-dup", channelId: "ch-1", actId: "A" });
  const input: ScanInput = {
    entries: [c1, c2],
    // Terra C2 (v38 round 2, T2-F2): NO act for c1's triple — an act
    // carrying it would mean the act is ALREADY consumed (the drain
    // would skip c1, not drain it).
    acts: [],
    duplicateChannelOpenRecordIds: ["cor-dup"],
  };
  const scan = preDrainScan(input);
  assert.equal(scan.faults.length, 1);
  const f = scan.faults[0]!;
  assert.equal(f.kind, "duplicate-channel-refusal");
  assert.ok(f.kind === "duplicate-channel-refusal" && f.channelOpenRecordId === "cor-dup", "the refusal cites the duplicate channel-open record id");
  const res = drain(input, []);
  assert.deepEqual(res.drainedSeqs, [1], "first-channel entries drain normally");
  assert.deepEqual(res.refused, [{ seq: 2, reason: "duplicate-channel-refusal" }]);
});

/* ── void-on-retire ─────────────────────────────────────────────────── */

test("voided entries are excluded from P1–P3, from the scan's pair formation, and from the drain (C12-M5)", () => {
  const dead1 = entry({ seq: 1, queueReceiptId: "r1", voided: true });
  const dead2 = entry({ seq: 2, queueReceiptId: "r2", voided: true });
  assert.equal(p1TransportMatch(dead1, [act({})]), null, "voided never matches");
  const scan = preDrainScan({ entries: [dead1, dead2], acts: [] });
  assert.equal(scan.drainable, true, "voided entries form no duplicate pair");
  const live = entry({ seq: 3 });
  // v38 round 2 (T2-F2): no act view — an act carrying `live`'s
  // triple would consume it (skip), and this test pins the voided
  // exclusion, not the dedup.
  const res = drain({ entries: [dead1, live], acts: [] }, []);
  assert.deepEqual(res.refused, [{ seq: 1, reason: "voided" }]);
  assert.deepEqual(res.drainedSeqs, [3]);
});

test("validateRetire: EXACTLY the undrained collision entries; drained entries are never voided (v21 c14 f3)", () => {
  const undrained = entry({ seq: 1, queueReceiptId: "r1", channelOpenRecordId: "cor-dup" });
  const drained = entry({ seq: 2, queueReceiptId: "r2", channelOpenRecordId: "cor-dup", drained: true });
  const foreign = entry({ seq: 3, queueReceiptId: "r3", channelOpenRecordId: "cor-first" });
  const input: ScanInput = {
    entries: [undrained, drained, foreign],
    acts: [],
    retireChannelOpenRecordId: "cor-dup",
    retireCollisionFaultOpen: true, // C3-F4: collision validity is an INPUT
  };
  assert.equal(validateRetire([1], input).ok, true, "the exact undrained set");
  assert.equal(validateRetire([1, 2], input).reason, "voids-drained-entry");
  assert.equal(validateRetire([], input).reason, "missing-undrained-entry");
  assert.equal(validateRetire([1, 3], input).reason, "voids-foreign-entry");
  assert.equal(
    validateRetire([3], { ...input, entries: [foreign], retireChannelOpenRecordId: "cor-none", retireCollisionFaultOpen: false }).reason,
    "not-a-collision-decision",
    "no open collision fault over the named channel-open",
  );
  // Audit fix F4 (prior cycle): a LISTED id resolving to NO entry at
  // all is a malformed retire — never silently ignored, checked FIRST:
  assert.equal(validateRetire([1, 9], input).reason, "unknown-retire-id");
  assert.equal(
    validateRetire([9], { ...input, entries: [foreign], retireChannelOpenRecordId: "cor-none" }).reason,
    "unknown-retire-id",
    "unknown id outranks the collision-decision check",
  );
  // Terra C1 cycle C3-F4: the schema PERMITS an empty void list when
  // the collision has no undrained entries — legal, not "not-a-
  // collision-decision":
  const allDrained: ScanInput = {
    entries: [drained],
    acts: [],
    retireChannelOpenRecordId: "cor-dup",
    retireCollisionFaultOpen: true,
  };
  assert.equal(validateRetire([], allDrained).ok, true, "empty void list, collision open, nothing undrained");
  // The wire value is the SORTED list: duplicates / unsorted refused,
  // never silently folded by a Set:
  assert.equal(validateRetire([1, 1], input).reason, "unsorted-or-duplicate-list");
  assert.equal(validateRetire([1, 3].slice().sort((a, b) => (a < b ? 1 : -1)), input).reason, "unsorted-or-duplicate-list");
});

test("C4-F3: a listed entry ALREADY voided is a malformed retire — never a silent extra id", () => {
  // `expected` excludes voided entries (consumed fact), so without
  // this check ["r1"] and [] were BOTH "exactly the set to void" —
  // two different wire lists, same ok:true.
  const alreadyVoided = entry({ seq: 1, queueReceiptId: "r1", channelOpenRecordId: "cor-dup", voided: true });
  const input: ScanInput = {
    entries: [alreadyVoided],
    acts: [],
    retireChannelOpenRecordId: "cor-dup",
    retireCollisionFaultOpen: true,
  };
  assert.equal(validateRetire([], input).ok, true, "collision with nothing undrained: the empty list is the legal retire");
  assert.equal(validateRetire([1], input).reason, "voids-voided-entry", "listing an already-voided id is refused, not silently ignored");
  // Mixed: a legal undrained id PLUS an already-voided one is refused too.
  const undrained = entry({ seq: 2, queueReceiptId: "r0", channelOpenRecordId: "cor-dup" });
  assert.equal(
    validateRetire([1, 2], { ...input, entries: [alreadyVoided, undrained] }).reason,
    "voids-voided-entry",
  );
});

/* ── stall anchor ───────────────────────────────────────────────────── */

test("stall anchor is replayable: deterministic in (anchorTs, nowMs, quiesceWaitMaxMs), cleared needs no record", () => {
  const anchor = { id: "w1", anchorTs: 1000, conditionKey: "effect-owed", cleared: false };
  assert.deepEqual(stallVerdict(anchor, 1050, 100), { state: "waiting", waitedMs: 50 });
  assert.deepEqual(stallVerdict(anchor, 1100, 100), { state: "convert-to-needs-owner", waitedMs: 100 });
  assert.deepEqual(stallVerdict(anchor, 5000, 100), { state: "convert-to-needs-owner", waitedMs: 4000 });
  assert.deepEqual(stallVerdict({ ...anchor, cleared: true }, 9_999_999, 100), { state: "cleared" });
  // Every replay at the same (anchor, instant) agrees — no hidden
  // wall-clock state (crash-window determinism):
  for (let i = 0; i < 3; i++) {
    assert.deepEqual(stallVerdict(anchor, 1200, 100), { state: "convert-to-needs-owner", waitedMs: 200 });
  }
});

test("owed class-B work IS a stall candidate; exclusions and passes are not", () => {
  const owed = evaluateEntry(
    entry({ effect: { effectPresent: false, isUnsettledCure: false, isCancelledCure: false, isEmptyEffectOp: false } }),
    act({}),
  );
  assert.equal(isStallCandidate(owed), true);
  // C4 audit (terra cycle-2 test note): the old "settled" case was
  // `entry({})` — NO effect view, which after the C3-F1 polarity is
  // OWED-missing-view, not settled. A GENUINELY settled entry (a
  // present effect) passes the predicates and is not a candidate:
  const settled = evaluateEntry(
    entry({ effect: { effectPresent: true, isUnsettledCure: false, isCancelledCure: false, isEmptyEffectOp: false } }),
    act({}),
  );
  assert.equal(settled.fails, false, "a present, settled effect passes: nothing owed");
  assert.equal(isStallCandidate(settled), false);
  // And the missing-view wiring bug is a NON-candidate too (route:
  // wiring disposition, never transferable needs-owner work):
  const wiringBug = evaluateEntry(entry({}), act({}));
  assert.equal(wiringBug.fails, true, "but it is NOT settled — C3-F1 fail-closed polarity");
  assert.equal(isStallCandidate(wiringBug), false);
});

/* ── drain: redelivery dedup + partial-drain replay ─────────────────── */

test("drain skips an act whose queue-receipt id already appears as an owner-act (redelivery dedup), and partial drain replays idempotently", () => {
  const e1 = entry({ seq: 1, queueReceiptId: "r1", drained: true });
  const e2 = entry({ seq: 2, actId: "B", queueReceiptId: "r2" });
  // Terra C2 (v38 round 2, T2-F2): e2's triple appears as an
  // owner-act — the SKIP rides the triple (and the matching receipt
  // id in the claim list, agreeing); v1 required BOTH a match and a
  // claim-list hit and appended the consumed act (the title of this
  // test pinned the behavior the code did NOT have).
  const res = drain({ entries: [e1, e2], acts: [act({}), act({ actId: "B", queueReceiptId: "r2" })] }, ["r1", "r2"]);
  assert.deepEqual(res.skippedSeqs, [1, 2], "drained flag and triple-match both skip");
  assert.deepEqual(res.drainedSeqs, [], "no consumed act is ever appended twice");
  // Unmatched entries with a claimed receipt skip too (fail-closed
  // cross-check: a stale act view must not enable a double append).
  const res2 = drain({ entries: [e2], acts: [] }, ["r2"]);
  assert.deepEqual(res2.skippedSeqs, [2], "the claim list alone skips");
});

/* ── audit-cycle fixes: faulted-outstanding drain + missing-effect-view ── */

test("audit F1 (+C4-F2): a faulted or duplicate-channel entry is OWNER-HELD — refused ≠ settled, but not class-B work", () => {
  // v1 view skipped faulted/dup-channel entries entirely: a queue of
  // ONLY faulted entries reported quiescent:true with empty
  // outstanding — the boundary committed over an append-conflict.
  // C4-F2: the FAULT itself is a CLASS-O owner-only hold (the schema
  // permits an UNCLEAN needs-owner boundary over it), NOT
  // drain-progressing work routed through the fault — it lives in
  // `ownerHeld`. C5-F1 (§14.12.2, an O never waives a co-occurring
  // B): the faulted entry's OWN predicates still run — a co-occurring
  // class-B condition appears in BOTH views.
  const drift1 = entry({ seq: 1, queueReceiptId: "r1" });
  const drift2 = entry({ seq: 2, queueReceiptId: "r2" }); // same act, drifting receipt → scan fault
  const res = drain({ entries: [drift1, drift2], acts: [act({})] }, []);
  assert.equal(res.quiescent, false, "a standing fault is unresolved work, not quiescence");
  assert.deepEqual(res.outstanding, [1, 2], "C5-F1: BOTH are class-B owed (no effect view) — the fault on seq 2 is an additional class-O hold (ownerHeld), it does not waive seq 2's co-occurring B condition (§14.12.2)");
  assert.deepEqual(res.ownerHeld, [2], "the drifting entry is ALSO an owner-only fault hold, distinct from class-B drain work");
  // Duplicate-channel refusals: owner-only holds that NEVER join
  // drain-progressing `outstanding` (C4-F2's named defect: a dup
  // entry would hold drain progress open forever).
  const dup = entry({ seq: 3, queueReceiptId: "r3", channelOpenRecordId: "cor-dup" });
  const res2 = drain(
    { entries: [dup], acts: [], duplicateChannelOpenRecordIds: ["cor-dup"] },
    [],
  );
  assert.equal(res2.quiescent, false, "the boundary may settle UNCLEAN+needs-owner over it, never CLEAN");
  assert.deepEqual(res2.outstanding, [], "an owner-only hold is NOT class-B drain-progressing work");
  assert.deepEqual(res2.ownerHeld, [3]);
  // Voided stays excluded: a voided entry is consumed fact.
  const res3 = drain({ entries: [entry({ seq: 4, queueReceiptId: "r4", voided: true })], acts: [] }, []);
  assert.equal(res3.quiescent, true, "voided entries never hold quiescence open");
  assert.deepEqual(res3.outstanding, []);
  assert.deepEqual(res3.ownerHeld, []);
});

test("C5-F1: an owner hold NEVER waives a co-occurring class-B condition (§14.12.2)", () => {
  // A receipt-divergence fault is class O, but the matched act's
  // independently OWED effect is class B — the C4-F2 early
  // `continue` classified the whole entry owner-only, dropping it
  // from `outstanding` (a wait anchor built from `outstanding`
  // could then append over a live B condition).
  const faulty = entry({ seq: 1, queueReceiptId: "r1", drained: true, effect: { effectPresent: false, isUnsettledCure: false, isCancelledCure: false, isEmptyEffectOp: false } });
  const driftedAct = act({ queueReceiptId: "r2" }); // same identity, drifting receipt → scan fault
  const res = drain({ entries: [faulty], acts: [driftedAct] }, []);
  assert.deepEqual(res.ownerHeld, [1], "the fault holds the boundary UNCLEAN (class O)");
  assert.deepEqual(res.outstanding, [1], "AND the owed effect stays class-B visible — an O never waives a B");
  assert.equal(res.quiescent, false);
  // The missing-effect-view route through a faulted entry too:
  const noView = entry({ seq: 2, queueReceiptId: "s1", drained: true });
  const res2 = drain({ entries: [noView], acts: [act({ queueReceiptId: "s2" })] }, []);
  assert.deepEqual(res2.missingEffectViewSeqs, [2], "the wiring-bug route survives the fault classification");
  assert.deepEqual(res2.outstanding, [2], "the fail-closed hold keeps quiescence open via the B view");
  // COUNTER-PIN (C4-F2 stays fixed): an UNMATCHED faulted/dup entry
  // is dispositioned by its own fault — never stall-converted
  // class-B work:
  const dup = entry({ seq: 3, queueReceiptId: "t1", channelOpenRecordId: "cor-dup" });
  const res3 = drain({ entries: [dup], acts: [], duplicateChannelOpenRecordIds: ["cor-dup"] }, []);
  assert.deepEqual(res3.ownerHeld, [3]);
  assert.deepEqual(res3.outstanding, [], "unmatched dup entry: owner-only, no B condition to co-exist");
});

test("audit F2 (+C3-F1 polarity): a matched entry with NO effect view is OWED — fail closed, and a stall candidate", () => {
  const noView = entry({}); // effect deliberately absent
  const r = p3EffectCompletion(noView, act({}));
  assert.equal(r.matched, true, "P1 matched — the missing view is a caller wiring failure, not a match failure");
  assert.equal(r.settled, false, "C3-F1: settled:true blessed the missing view — the only fail-closed reading is owed");
  assert.equal(r.excluded, false);
  assert.equal(r.why, "missing-effect-view", "reported separately, never as 'present'");
  // The wiring bug holds quiescence open via `fails` (never a silent
  // commit) but is NOT class-B stall work: it routes to wiring
  // disposition through the `why`, never masquerades as transferable
  // needs-owner work (C3-F1 replacement, second sentence).
  const rep = evaluateEntry(noView, act({}));
  assert.equal(rep.fails, true, "the boundary never commits over a missing effect view");
  assert.equal(isStallCandidate(rep), false, "a wiring bug is not class-B owed work in needs-owner");
  // C3-F1 explicit route: drain() surfaces the wiring-bug seq
  // distinctly (recovery path = rebuild the effect view):
  const dres = drain({ entries: [noView], acts: [act({})] }, []);
  assert.deepEqual(dres.missingEffectViewSeqs, [1], "the explicit route, never folded into generic owed work");
  assert.deepEqual(dres.outstanding, [1], "and it holds quiescence open via the predicate failure");
  assert.equal(dres.quiescent, false);
  // Unmatched entries keep the ordinary 'unmatched' route (the
  // matched view is null — p1TransportMatch found no act):
  const un = p3EffectCompletion(entry({}), null);
  assert.equal(un.why, "unmatched");
});

test("C6-F1: a missing-effect-view entry NEVER stall-converts, even co-reporting a P2 fault", () => {
  // The C5-F1 overlap routes a missing-view entry into `outstanding`
  // AND `ownerHeld` AND `missingEffectViewSeqs` — but the C3-F1
  // contract stands: a wiring bug is not transferable class-B work.
  // The co-reporting P2 integrity fault (drift) must not flip
  // isStallCandidate to true: converting the wiring bug would let
  // the consumer append an UNCLEAN boundary while the owed-effect
  // question is still unclassified.
  const drift = entry({ seq: 1, queueReceiptId: "bad" });
  const goodAct = act({ queueReceiptId: "good" }); // same identity, drifting receipt
  const res = drain({ entries: [drift], acts: [goodAct] }, []);
  assert.deepEqual(res.outstanding, [1], "co-reported class-B visibility (C5-F1)");
  assert.deepEqual(res.ownerHeld, [1], "the O hold co-exists");
  assert.deepEqual(res.missingEffectViewSeqs, [1], "the wiring route survives");
  const report = evaluateEntry(drift, goodAct);
  assert.equal(report.p3.why, "missing-effect-view");
  assert.equal(report.p2, false, "the P2 fault co-occurs");
  assert.equal(isStallCandidate(report), false, "C6-F1: the wiring clause OUTRANKS the p2 clause — never converts");
});

test("Terra C6-F3: validateRetire refuses a retire that names NO target channel", () => {
  // `retireChannelOpenRecordId` undefined + an empty void list +
  // the collision flag set answered ok:true: the expected-filter
  // coerced `?? ""`, nothing matched, and NOTHING was checked — a
  // retire designating no channel passed the gate. Fail CLOSED.
  const undrained: QueueEntry = {
    channelOpenRecordId: "cor-2", channelId: "ch-2", actId: "A",
    seq: 1, queueReceiptId: "r1", payload: "{}", drained: false, voided: false,
  };
  const base: ScanInput = { entries: [undrained], acts: [], retireCollisionFaultOpen: true };
  assert.equal(
    validateRetire([], base).reason,
    "not-a-collision-decision",
    "no named target: refused even with the collision flag set",
  );
  assert.equal(
    validateRetire([], { ...base, retireChannelOpenRecordId: "" }).reason,
    "not-a-collision-decision",
    "an empty-string target is the same defect",
  );
  // Naming the target keeps the legal empty-list retire working:
  assert.equal(
    validateRetire([], { ...base, retireChannelOpenRecordId: "cor-none" }).ok,
    true,
    "collision open over a target with no undrained entries: legal empty list",
  );
  assert.equal(
    validateRetire([], { ...base, retireChannelOpenRecordId: "cor-2" }).reason,
    "missing-undrained-entry",
    "a live undrained entry of the named channel must be listed",
  );
});

test("C10-F1/F2: a TRIPLE carried by two log acts is ambiguous — SCAN-faulted, refused, never drained or settled against an arbitrary twin", () => {
  // The entry matches BOTH acts; only the SECOND twin's receipt
  // drifts. `p1TransportMatch` returns the first (agreeing) twin,
  // so P2 passes and the entry would settle QUIESCENT against it —
  // the twin divergence below the queue is never seen (fail-open).
  // Flash audit findings #1/#2: the disposition is a SCAN FAULT
  // (`ambiguous-log-match`) — the drain refuses the entry (v1 only
  // classified it AFTER the drain pass had already queued it, so the
  // result said BOTH "drain it" AND "owner-held") and the
  // classification pass shows its co-occurring class-B/missing-view
  // routes (v1 `continue`d past them).
  const e = entry({ seq: 1 });
  const twin1 = act({ queueReceiptId: "r1", payload: "{}" });
  const twin2 = act({ queueReceiptId: "r9", payload: "{\"x\":1}" });
  assert.equal(p1MatchCountLocal(e, [twin1, twin2]), 2, "the count exposes the violation");
  const scan = preDrainScan({ entries: [e], acts: [twin1, twin2] });
  assert.equal(scan.drainable, false, "the ambiguity blocks the drain in the SCAN");
  const amb = scan.faults.find((f) => f.kind === "ambiguous-log-match");
  assert.ok(amb !== undefined && amb.seq === 1 && amb.matchCount === 2, "named fault with the count");
  const res = drain({ entries: [e], acts: [twin1, twin2] }, []);
  assert.deepEqual(res.drainedSeqs, [], "never drained against an arbitrary twin");
  assert.deepEqual(
    res.refused.find((r) => r.seq === 1)?.reason,
    "ambiguous-log-match",
    "refused with the fault kind",
  );
  assert.deepEqual(res.ownerHeld, [1], "ambiguous match is an owner-only hold (repair the log)");
  // The entry carries NO effect view here, so its co-occurring P3
  // route is `missing-effect-view` — visible per §14.12.2 (an O
  // never waives a co-occurring B); v1 suppressed it entirely.
  assert.deepEqual(res.outstanding, [1], "the co-occurring class-B route stays visible");
  assert.deepEqual(res.missingEffectViewSeqs, [1], "and routes to the caller's wiring recovery, not needs-owner");
  assert.equal(res.quiescent, false, "the ambiguity blocks a CLEAN commit");
  // Voided entries are excluded from the count (consumed fact):
  assert.equal(p1MatchCountLocal({ ...e, voided: true }, [twin1, twin2]), 0);
  // Counter-pin: ONE act per triple still flows to the predicate view.
  const ok = drain({ entries: [entry({ seq: 2, effect: { effectPresent: true, isUnsettledCure: false, isCancelledCure: false, isEmptyEffectOp: false } })], acts: [twin1] }, []);
  assert.deepEqual(ok.ownerHeld, [], "single twin: normal predicate evaluation, no ambiguity hold");
  // Counter-pin 2: twins with the entry's effect PRESENT — the O
  // hold stands (log repair) and no class-B co-occurrence is added.
  const ok2 = drain(
    { entries: [entry({ seq: 3, effect: { effectPresent: true, isUnsettledCure: false, isCancelledCure: false, isEmptyEffectOp: false } })], acts: [twin1, twin2] },
    [],
  );
  assert.deepEqual(ok2.ownerHeld, [3], "effect present does not dissolve the append-protocol fault");
  assert.deepEqual(ok2.outstanding, [], "no co-occurring B condition");
  assert.deepEqual(ok2.refused.find((r) => r.seq === 3)?.reason, "ambiguous-log-match");
});

test("Flash c1 MEDIUM: a twin-carrying act log faults in the SCAN and blocks the drain", () => {
  // The C10-F2 hardening pin: MORE THAN ONE log act carries the
  // entry's TRIPLE (an append-protocol violation below the queue).
  // v1 of the fix caught the ambiguity only in the classification
  // pass — AFTER the drain had queued the entry for append, so the
  // result said BOTH "drain it" AND "owner-held". Pinned here:
  //  1. the scan emits `ambiguous-log-match` with the match count,
  //  2. the drain REFUSES the entry (a fault that does not block
  //     the drain is not a fault),
  //  3. the entry holds as class-O (never drained, never skipped),
  //  4. a CO-OCCURRING class-B owed effect still surfaces in
  //     `outstanding` (§14.12.2: an O never waives a B), and
  //  5. a single-act control is untouched.
  const twin = [act({}), act({})]; // same TRIPLE twice
  const scanRes = preDrainScan({ entries: [entry({ seq: 9 })], acts: twin });
  const f = scanRes.faults.find((x) => x.kind === "ambiguous-log-match");
  assert.ok(f !== undefined, "the scan faults the twin-carrying entry");
  if (f?.kind === "ambiguous-log-match") {
    assert.equal(f.seq, 9);
    assert.equal(f.matchCount, 2, "the count names the twin multiplicity");
  }
  const d = drain({ entries: [entry({ seq: 9 })], acts: twin }, []);
  assert.deepEqual(d.drainedSeqs, [], "the ambiguous entry NEVER drains");
  assert.deepEqual(d.refused.map((r) => r.reason), ["ambiguous-log-match"]);
  assert.deepEqual(d.ownerHeld, [9], "class-O hold");
  assert.equal(d.quiescent, false, "the fault stands — the queue is NOT quiescent");
  // Co-occurring owed effect: the class-B view survives the O hold.
  const owedE = entry({
    seq: 9,
    effect: { effectPresent: false, isUnsettledCure: false, isCancelledCure: false, isEmptyEffectOp: false, exceptionClass: "other" },
  });
  const d2 = drain({ entries: [owedE], acts: twin }, []);
  assert.deepEqual(d2.refused.map((r) => r.reason), ["ambiguous-log-match"], "still refused");
  assert.deepEqual(d2.outstanding, [9], "C5-F1: the co-reported B condition survives in outstanding");
  assert.deepEqual(d2.ownerHeld, [9], "and the O hold co-exists");
  // Control: ONE act, no fault. v38 round 2 (T2-F2): the control is
  // UNMATCHED — an act carrying the entry's triple consumes it (the
  // drain skips, never re-appends); the fault-free drain path needs
  // an unconsumed triple.
  const d3 = drain({ entries: [entry({ seq: 9 })], acts: [] }, []);
  assert.deepEqual(d3.drainedSeqs, [9], "unmatched control drains");
});

/* ── Terra audit cycle (F3 / F4) ────────────────────────────────────── */

test("Terra-F3: an entry whose payload diverges from its MATCHED act is a pre-drain fault — never appended to fail P2 after the fact", () => {
  // Same TRIPLE, same receipt — the solo drift check compared only
  // the receipt, so a byte-different payload passed the scan and was
  // APPENDED, failing P2 only at evaluation (post-append surprise).
  // Post-fix: `queue-payload-divergence` in the scan, drain blocked.
  const e = entry({ payload: "PAYLOAD-ENTRY" });
  const a = act({ payload: "PAYLOAD-ACT-DIFFERENT" });
  const scan = preDrainScan({ entries: [e], acts: [a] });
  assert.ok(scan.faults.some((f) => f.kind === "queue-payload-divergence" && f.seq === 1), "the scan names the divergence");
  assert.equal(scan.drainable, false, "a byte-integrity violation blocks the drain");
  const res = drain({ entries: [e], acts: [a] }, []);
  assert.deepEqual(res.drainedSeqs, [], "nothing is appended");
  assert.deepEqual(res.refused, [{ seq: 1, reason: "queue-payload-divergence" }], "the entry is refused");
  // Control: identical payloads stay clean.
  const clean = preDrainScan({ entries: [entry({})], acts: [act({})] });
  assert.equal(clean.drainable, true, "byte-identical control drains");
});

test("Terra-F3: byte-identical PAYLOAD groups are checked against the matched act too (P2 faults every member)", () => {
  // Two queue entries, same triple, byte-identical payloads — the
  // group rule keeps them both (no append-conflict), but BOTH
  // diverge from the matched act's bytes: every member faults.
  const e1 = entry({ seq: 1, payload: "X" });
  const e2 = entry({ seq: 2, payload: "X" });
  const scan = preDrainScan({ entries: [e1, e2], acts: [act({ payload: "Y" })] });
  const diverged = scan.faults.filter((f) => f.kind === "queue-payload-divergence").map((f) => f.seq);
  assert.deepEqual(diverged.sort((a, b) => a - b), [1, 2], "disposition is per entry, like receipt drift");
});

test("Terra-F4: a pass-blocking fault at seq 1 freezes the whole drain pass — a clean later entry NEVER overtakes an unresolved fault", () => {
  // seq 1's triple matches TWO acts (ambiguous-log-match); seq 2 is
  // clean. v1 refused the faulted entry and CONTINUED: drainedSeqs
  // came back [2] — replay determinism gone (the scan docstring:
  // "first failure wins"). Post-fix the pass STOPS at the fault.
  const e1 = entry({ seq: 1, queueReceiptId: "r1" });
  const e2 = entry({ seq: 2, queueReceiptId: "r2", actId: "B" });
  const scan = preDrainScan({
    entries: [e1, e2],
    acts: [act({ queueReceiptId: "r1" }), act({ queueReceiptId: "r1-2" })],
  });
  assert.equal(scan.drainable, false, "an ambiguous match blocks the pass");
  const res = drain(
    { entries: [e1, e2], acts: [act({ queueReceiptId: "r1" }), act({ queueReceiptId: "r1-2" })] },
    [],
  );
  assert.deepEqual(res.drainedSeqs, [], "the clean seq-2 entry does NOT drain");
  assert.deepEqual(res.refused, [{ seq: 1, reason: "ambiguous-log-match" }], "only the fault is named; seq 2 waits unreached");
});

test("Terra-F4: duplicate-channel-refusal is the NAMED non-blocker — later first-channel entries drain untouched regardless of position", () => {
  // C11-M7 pinned: the refusal is PER ENTRY (the collision streams
  // are kept apart by the TRIPLE), so a refusal at seq 1 must NOT
  // freeze the pass — unlike every P2/append-protocol fault.
  const dup = entry({ seq: 1, channelOpenRecordId: "cor-dup", queueReceiptId: "rd" });
  const clean = entry({ seq: 2, channelOpenRecordId: "cor-1", queueReceiptId: "r2", actId: "B" });
  // v38 round 2 (T2-F2): empty act view — the clean entry's triple
  // must be UNCONSUMED for it to drain; the refusal-vs-block
  // behavior this test pins is independent of the act view.
  const scan = preDrainScan({
    entries: [dup, clean],
    acts: [],
    duplicateChannelOpenRecordIds: ["cor-dup"],
  });
  assert.equal(scan.drainable, true, "the named non-blocker never clears drainable");
  const res = drain(
    {
      entries: [dup, clean],
      acts: [],
      duplicateChannelOpenRecordIds: ["cor-dup"],
    },
    [],
  );
  assert.deepEqual(res.drainedSeqs, [2], "the clean entry drains despite the earlier refusal");
  assert.deepEqual(res.refused, [{ seq: 1, reason: "duplicate-channel-refusal" }]);
});

test("Terra audit C1r2-F1: the append-conflict path's KEPT-FIRST entry is P2-checked for receipt drift too — never appended over a drifted receipt", () => {
  // Same triple, differing payloads => append-conflict keeps seq 1.
  // v1 of the F3 fix compared only the PAYLOAD of the kept entry,
  // so a kept entry whose RECEIPT drifted from its matched act's
  // was still appended (fault@seq2-only, drainedSeqs:[1] over a P2
  // receipt violation — the solo path's rule was never mirrored).
  const e1 = entry({ seq: 1, queueReceiptId: "bad", payload: "X" });
  const e2 = entry({ seq: 2, queueReceiptId: "r2", payload: "Y" });
  const a = act({ queueReceiptId: "good", payload: "X" });
  const scan = preDrainScan({ entries: [e1, e2], acts: [a] });
  assert.ok(
    scan.faults.some((f) => f.kind === "queue-receipt-divergence" && f.seq === 1),
    "the kept entry's receipt drift is faulted in the scan",
  );
  assert.equal(scan.drainable, false);
  const res = drain({ entries: [e1, e2], acts: [a] }, []);
  assert.deepEqual(res.drainedSeqs, [], "seq 1 is NEVER appended over a drifted receipt");
  assert.equal(res.refused[0]?.seq, 1, "the pass stops at the kept entry's drift");
  // Control: kept entry agreeing on receipt AND payload with the act
  // (only the later twin conflicts). v38 round 2 (T2-F2): the control
  // drops the act view entirely — an act carrying the kept entry's
  // triple means the act is already consumed (matched ⇒ skipped);
  // the pinned point is that only the later row conflicts and the
  // kept head still drains.
  const okScan = preDrainScan({ entries: [e1, e2], acts: [] });
  assert.equal(okScan.faults.some((f) => f.seq === 1), false, "agreeing kept entry stays unfaulted");
  const okRes = drain({ entries: [e1, e2], acts: [] }, []);
  assert.deepEqual(okRes.drainedSeqs, [1], "control unchanged");
});

test("Terra audit C3T-1: an identical duplicate row (same triple, payload AND receipt) faults the scan — never drained twice, never invisible on replay", () => {
  const e = {
    seq: 1, channelOpenRecordId: "O", channelId: "C", actId: "A",
    queueReceiptId: "r", payload: "{}", drained: false, voided: false,
  };
  const scan = preDrainScan({ entries: [e, { ...e, seq: 2 }], acts: [] });
  const dup = scan.faults.filter((f) => f.kind === "duplicate-identical-row");
  assert.equal(dup.length, 1, "the exact repeat faults in the scan");
  assert.equal(dup[0]!.seq, 2, "the REPEAT is named, the first row stays drainable");
  assert.equal(scan.drainable, false, "a pass-blocking fault stands");
  const d = drain({ entries: [e, { ...e, seq: 2 }], acts: [] }, []);
  assert.deepEqual(d.drainedSeqs, [1], "exactly once: only the first row drains");
  assert.equal(d.refused.some((x) => x.seq === 2 && x.reason === "duplicate-identical-row"), true);
  // Replay: first row already drained, the act logged with receipt r.
  const act = { channelId: "C", actId: "A", queueReceiptId: "r", payload: "{}", effectSettled: true } as never;
  const replay = drain({ entries: [{ ...e, drained: true }, { ...e, seq: 2 }], acts: [act] }, ["r"]);
  assert.equal(replay.quiescent, false, "the duplicate never disappears into clean quiescence");
  assert.equal(replay.ownerHeld.includes(2), true, "the duplicate row is an owner hold");
  // Control: two entries same triple, DIFFERENT receipts — the
  // drift algorithm handles them (no duplicate-identical-row fault).
  const scan2 = preDrainScan({ entries: [e, { ...e, seq: 2, queueReceiptId: "r2" }], acts: [] });
  assert.equal(scan2.faults.filter((f) => f.kind === "duplicate-identical-row").length, 0);
});

test("Terra follow-up: retirement identifies entries by seq, so a duplicate-receipt pair can void its undrained copy", () => {
  // Two rows share receipt "r"; the first is drained, the second is
  // the undrained duplicate. Receipt-keyed retirement could not name
  // the undrained row (the drained twin shares its id). By seq it is
  // exact and the drained row is never voided.
  const drainedOriginal = entry({ seq: 1, queueReceiptId: "r", channelOpenRecordId: "cor-dup", drained: true });
  const undrainedDup = entry({ seq: 2, queueReceiptId: "r", channelOpenRecordId: "cor-dup" });
  const input: ScanInput = {
    entries: [drainedOriginal, undrainedDup],
    acts: [],
    retireChannelOpenRecordId: "cor-dup",
    retireCollisionFaultOpen: true,
  };
  assert.equal(validateRetire([2], input).ok, true, "void exactly the undrained duplicate");
  assert.equal(validateRetire([1, 2], input).reason, "voids-drained-entry", "the drained original is never voided");
  assert.equal(validateRetire([], input).reason, "missing-undrained-entry");
});

test("queue audit follow-up (finding 3): a repeat of an EARLIER (payload, receipt) is a duplicate even in a mixed group", () => {
  // seq1 (a,r), seq2 (b,r), seq3 (a,r): seq3 repeats seq1's pair; the
  // payload conflict must NOT hide it.
  const base = { channelOpenRecordId: "O", channelId: "C", actId: "A", drained: false, voided: false };
  const mixed = preDrainScan({
    entries: [
      { ...base, seq: 1, queueReceiptId: "r", payload: "a" },
      { ...base, seq: 2, queueReceiptId: "r", payload: "b" },
      { ...base, seq: 3, queueReceiptId: "r", payload: "a" },
    ],
    acts: [],
  });
  const dups = mixed.faults.filter((f) => f.kind === "duplicate-identical-row");
  assert.deepEqual(dups.map((f) => [f.seq, f.firstSeq]), [[3, 1]], "seq3 is the repeat of seq1");
  // Receipt drift mixed with a repeat: r, r2, r2 — seq3 repeats seq2's pair.
  const drift = preDrainScan({
    entries: [
      { ...base, seq: 1, queueReceiptId: "r", payload: "a" },
      { ...base, seq: 2, queueReceiptId: "r2", payload: "a" },
      { ...base, seq: 3, queueReceiptId: "r2", payload: "a" },
    ],
    acts: [],
  });
  assert.deepEqual(
    drift.faults.filter((f) => f.kind === "duplicate-identical-row").map((f) => [f.seq, f.firstSeq]),
    [[3, 2]],
    "seq3 is the repeat of seq2 even though receipt drift also faults",
  );
  // Control: all-distinct pairs produce no duplicate fault.
  const clean = preDrainScan({
    entries: [
      { ...base, seq: 1, queueReceiptId: "r", payload: "a" },
      { ...base, seq: 2, queueReceiptId: "r2", payload: "b" },
    ],
    acts: [],
  });
  assert.equal(clean.faults.filter((f) => f.kind === "duplicate-identical-row").length, 0);
});

test("queue audit follow-up (finding 1): retirement validation accepts a repeat voided by queueId (= seq)", () => {
  // validateRetire's side of class (a): the retirement names the
  // undrained repeat by queueId. Fault CLOSURE itself is applied by
  // the §14.10.3 procedure (tested end-to-end in the replay test
  // below), not by validateRetire.
  const first = entry({ seq: 1, queueReceiptId: "r", channelOpenRecordId: "cor-dup", drained: true });
  const repeat = entry({ seq: 2, queueReceiptId: "r", channelOpenRecordId: "cor-dup" });
  const input: ScanInput = {
    entries: [first, repeat],
    acts: [],
    retireChannelOpenRecordId: "cor-dup",
    retireCollisionFaultOpen: true,
  };
  assert.equal(validateRetire([2], input).ok, true, "the undrained repeat is voided by queueId");
  const scan = preDrainScan({ entries: [first, repeat], acts: [] });
  assert.equal(scan.faults.filter((f) => f.kind === "duplicate-identical-row").length, 1);
});

test("audit C4-2: a queueId naming TWO entries is refused fail-closed (one ID, one entry)", () => {
  const base = entry({ seq: 1, queueReceiptId: "r", channelOpenRecordId: "cor-dup" });
  const v = validateRetire([1], {
    entries: [base, { ...base }], // a writer bug: two entries, one seq
    acts: [],
    retireChannelOpenRecordId: "cor-dup",
    retireCollisionFaultOpen: true,
  });
  assert.equal(v.reason, "duplicate-entry-seq", "one listed id could void BOTH entries — malformed input, refused");
});

test("audit C4-1: identical rows on a REFUSED (duplicate) channel still fault duplicate-identical-row", () => {
  // The refusal excludes the rows from draining; it does NOT suppress
  // the duplicate fault the §14.10.3 detection barrier requires.
  const dup = entry({ seq: 1, channelOpenRecordId: "cor-dup", queueReceiptId: "r" });
  const repeat = entry({ seq: 2, channelOpenRecordId: "cor-dup", queueReceiptId: "r" });
  const scan = preDrainScan({
    entries: [dup, repeat],
    acts: [],
    duplicateChannelOpenRecordIds: ["cor-dup"],
  });
  assert.equal(scan.faults.filter((f) => f.kind === "duplicate-channel-refusal").length, 2, "both rows refused");
  const dups = scan.faults.filter((f) => f.kind === "duplicate-identical-row");
  assert.deepEqual(dups.map((f) => [f.seq, f.firstSeq]), [[2, 1]], "the repeat is still detected on the refused channel");
});

test("terra T1-F1: a REFUSED group with receipts r1,r2,r2 faults the repeat BOTH ways — duplicate AND drift (v37 independence)", () => {
  // The v37 text pins the two relations as independent: "receipts R1,
  // R2, R2 against reference R1 faults the third entry as duplicate
  // (of the second) AND drifting (vs R1)". v1 of the refused-channel
  // path ran only the duplicate pass, so the barrier never recorded
  // the drift side and class-(a) closure was incomplete.
  const e = {
    seq: 1, channelOpenRecordId: "cor-dup", channelId: "C", actId: "A",
    queueReceiptId: "r1", payload: "{}", drained: false, voided: false,
  };
  const rows = [e, { ...e, seq: 2, queueReceiptId: "r2" }, { ...e, seq: 3, queueReceiptId: "r2" }];
  const scan = preDrainScan({ entries: rows, acts: [], duplicateChannelOpenRecordIds: ["cor-dup"] });
  const dups = scan.faults.filter((f) => f.kind === "duplicate-identical-row");
  assert.deepEqual(dups.map((f) => [f.seq, f.firstSeq]), [[3, 2]], "the repeat is a duplicate of the second row");
  const drifts = scan.faults.filter((f) => f.kind === "queue-receipt-divergence");
  assert.deepEqual(drifts.map((f) => [f.seq, f.referenceReceiptId]), [[2, "r1"], [3, "r1"]],
    "r2 rows drift against the reference — BOTH kinds are recorded, each with its own disposition");
});

// Audit follow-up (post-C3): the refused path's conflict rule —
// §14.12.2 pins the duplicate-triple rule ONCE for EVERY same-triple
// group (differing payloads -> append-conflict needs-owner, decided by
// the entries alone); the drift algorithm is the byte-identical branch
// only. Refusal is drain exclusion, not fault-kind relabeling.
test("post-C3 follow-up: refused group with DIFFERING payloads faults append-conflict, never the drift pass", () => {
  const e = {
    seq: 1, channelOpenRecordId: "cor-dup", channelId: "C", actId: "A",
    queueReceiptId: "r1", payload: "one", drained: false, voided: false,
  };
  const rows = [e, { ...e, seq: 2, queueReceiptId: "r2", payload: "two" }];
  const scan = preDrainScan({ entries: rows, acts: [], duplicateChannelOpenRecordIds: ["cor-dup"] });
  const kindsAt2 = scan.faults.filter((f) => f.seq === 2).map((f) => f.kind).sort();
  assert.deepEqual(kindsAt2, ["append-conflict", "duplicate-channel-refusal", "queue-receipt-divergence"],
    "differing payloads -> append-conflict + anchor-relative receipt drift (r2 != anchor r1, v38 T3-F1) + the per-entry channel refusal");
  // v38 round 2 (T3-F1): the drift pass runs ANCHOR-RELATIVE over a
  // conflicted refused group too (no act -> reference = the anchor
  // row's receipt). v1's "never the drift pass" meant the drift side
  // of a conflict never reached the retirement barrier.
  assert.equal(scan.drainable, false, "append-conflict is pass-blocking");
});

test("terra T1-F2: scan/drain consistency over a refused group — drainable:false NEVER coexists with an append above the blocking fault", () => {
  // The refusal itself stays a per-entry non-blocker (C11-M7); but a
  // duplicate fault RECORDED AT a refused row's seq is a pass blocker
  // at that position. v1 kept walking past the refused rows and
  // appended the later first-channel entry — drainedSeqs [4] against
  // drainable:false. First-channel progress resumes once the barrier
  // fault is dispositioned (modeled here by voiding the repeat, which
  // the retirement's class-(a) closure does).
  const e = {
    seq: 1, channelOpenRecordId: "cor-dup", channelId: "C", actId: "A",
    queueReceiptId: "r1", payload: "{}", drained: false, voided: false,
  };
  const rows = [e, { ...e, seq: 2, queueReceiptId: "r2" }, { ...e, seq: 3, queueReceiptId: "r2" },
    { ...e, seq: 4, channelOpenRecordId: "cor-first", actId: "B", queueReceiptId: "rb" }];
  const scan = preDrainScan({ entries: rows, acts: [], duplicateChannelOpenRecordIds: ["cor-dup"] });
  assert.equal(scan.drainable, false);
  const res = drain({ entries: rows, acts: [], duplicateChannelOpenRecordIds: ["cor-dup"] }, []);
  assert.deepEqual(res.drainedSeqs, [], "no append over the unresolved duplicate fault, first channel included");
  assert.equal(res.refused.some((x) => x.seq === 2 && x.reason === "duplicate-channel-refusal"), true,
    "the pass stops AT the first refused row carrying a blocking fault (first failure wins); seq 3+ wait unreached");
  assert.equal(res.refused.some((x) => x.seq === 3), false, "unreached entries are never refused — they await disposition");
  // Post-disposition: the retirement voids EVERY undrained entry of
  // the retired channel (class-(a) closure — seq 2 and 3 both), so no
  // drift/duplicate stands in the group any more.
  const post = rows.map((x) => (x.channelOpenRecordId === "cor-dup" ? { ...x, voided: true } : x));
  const scan2 = preDrainScan({ entries: post, acts: [], duplicateChannelOpenRecordIds: ["cor-dup"] });
  const blockers = scan2.faults.filter((f) => f.kind !== "duplicate-channel-refusal" && f.kind !== "queue-receipt-divergence");
  assert.equal(blockers.length, 0, "no non-class-(a) blocker survives the void");
  const res2 = drain({ entries: post, acts: [{ channelId: "C", actId: "B", queueReceiptId: "rb", payload: "{}", effectSettled: true } as never, { channelId: "C", actId: "A", queueReceiptId: "r1", payload: "{}", effectSettled: true } as never] }, []);
  assert.equal(res2.drainedSeqs.includes(4), true, "first-channel entry drains once the barrier fault is closed");
});

test("terra T2-F1: a malformed queueId (negative / fractional / NaN) fails closed — never drained, never retired", () => {
  // §14.12.2 v37: the numeric seq IS the durable queueId — positive
  // integer, dense from 1, unique. v1 scheduled malformed rows for
  // append and validated vacuous retires (probe: drainedSeqs [-1],
  // validateRetire([NaN]) ok:true). A malformed view is a wiring bug:
  // the scan THROWS (fail closed, like missing-effect-view), and the
  // pure retire validator answers named refusals.
  for (const bad of [-1, 0, 1.5, NaN, Infinity]) {
    const row = {
      seq: bad, channelOpenRecordId: "cor-dup", channelId: "C", actId: "A",
      queueReceiptId: "r", payload: "{}", drained: false, voided: false,
    };
    const input: ScanInput = {
      entries: [row], acts: [],
      retireChannelOpenRecordId: "cor-dup", retireCollisionFaultOpen: true,
    };
    assert.throws(() => preDrainScan(input), /malformed queueId/, `scan must reject seq=${bad}`);
    assert.throws(() => drain(input, []), /malformed queueId/, `drain must reject seq=${bad}`);
    const v = validateRetire([bad], input);
    assert.equal(v.ok, false, `retire must refuse malformed id ${bad}`);
    assert.equal(v.reason, "malformed-queue-id");
  }
  // Control: the healthy domain is untouched (dense from 1).
  const ok = entry({ seq: 1 });
  assert.doesNotThrow(() => preDrainScan({ entries: [ok], acts: [] }));
  // A scan-replayed TAIL view (dense-but-shifted) stays legal.
  assert.doesNotThrow(() => preDrainScan({ entries: [entry({ seq: 8 }), entry({ seq: 9, actId: "B" })], acts: [] }));
});

test("terra T2-F1: two entries on one seq fail the scan closed too (the queueId names EXACTLY ONE entry)", () => {
  const base = entry({ seq: 3, queueReceiptId: "r", channelOpenRecordId: "cor-dup" });
  assert.throws(() => preDrainScan({ entries: [base, { ...base }], acts: [] }), /duplicate queueId/);
});

test("terra T3-F1: a ONE-SHOT generator for duplicateChannelOpenRecordIds drains identically to an array (no scan-stop bypass)", () => {
  // Iterable inputs are exhausted by first consumption: v1 let the
  // scan eat the generator, then built drain's OWN set from the same
  // (now-empty) iterable — the refused group silently became
  // first-channel rows and a later entry appended PAST a blocking
  // duplicate-identical-row fault (probe: drainedSeqs [3] from a
  // generator vs [] from the identical array). drain() now
  // materializes the set ONCE and hands the same Set to both.
  const rows = [
    entry({ seq: 1, channelOpenRecordId: "cor-dup", queueReceiptId: "r", payload: "{}" }),
    entry({ seq: 2, channelOpenRecordId: "cor-dup", queueReceiptId: "r", payload: "{}" }), // byte-identical repeat -> blocking fault at 2
    entry({ seq: 3, channelOpenRecordId: "cor-first", queueReceiptId: "r3", payload: "{}", actId: "A3" }),
  ];
  const gen = function* (): Generator<string> { yield "cor-dup"; };
  const arrayResult = drain({ entries: rows, acts: [], duplicateChannelOpenRecordIds: ["cor-dup"] }, new Set(["gone"]));
  const genResult = drain({ entries: rows, acts: [], duplicateChannelOpenRecordIds: gen() }, new Set(["gone"]));
  assert.deepEqual(genResult.drainedSeqs, arrayResult.drainedSeqs, "generator input must match array input");
  assert.deepEqual(genResult.drainedSeqs, [], "blocking fault at seq 2 stops the pass — seq 3 never appends");
  assert.deepEqual(arrayResult.drainedSeqs, []);
  // The refused rows refuse identically under both input shapes.
  assert.deepEqual(genResult.refused.map((r) => r.seq), arrayResult.refused.map((r) => r.seq));
});

test("audit C4-3: end-to-end class-(a) closure — detection barrier, retirement void, replay leaves no class-(a) fault", () => {
  // Models the §14.10.3 serialized sequence over the queue view:
  // (1) detection barrier: the prefix scan records the faults;
  // (2) validate + apply the retirement (void exactly the undrained
  // collision entries); (3) replay the scan post-void. Class-(a)
  // duplicate/divergence faults of the retired channel produce NO
  // re-detection (voided entries are consumed fact); a foreign-
  // channel drift fault (class (b)) STAYS OUTSTANDING.
  const first = entry({ seq: 1, channelOpenRecordId: "cor-dup", queueReceiptId: "r", drained: true });
  const repeat = entry({ seq: 2, channelOpenRecordId: "cor-dup", queueReceiptId: "r" });
  const foreign = entry({ seq: 3, channelOpenRecordId: "cor-other", channelId: "ch-x", queueReceiptId: "x2" });
  const foreignAct = act({ channelOpenRecordId: "cor-other", channelId: "ch-x", queueReceiptId: "x1" });
  const input: ScanInput = {
    entries: [first, repeat, foreign],
    acts: [foreignAct],
    retireChannelOpenRecordId: "cor-dup",
    retireCollisionFaultOpen: true,
  };
  // (1) detection barrier: the duplicate of the retired channel is recorded.
  const pre = preDrainScan({ entries: [first, repeat, foreign], acts: [foreignAct] });
  assert.ok(pre.faults.some((f) => f.kind === "duplicate-identical-row" && f.seq === 2), "barrier records the duplicate");
  // (2) the retirement validates and voids exactly seq 2.
  assert.equal(validateRetire([2], input).ok, true);
  const post = input.entries.map((e) => (e.seq === 2 ? { ...e, voided: true } : e));
  // (3) replay: no fault re-detects over the retired triple...
  const rescan = preDrainScan({ entries: post, acts: [foreignAct] });
  const ofDupChannel = (f: (typeof rescan.faults)[number]): boolean => {
    if ("identity" in f) return f.identity.channelOpenRecordId === "cor-dup";
    if (f.kind === "duplicate-channel-refusal") return f.channelOpenRecordId === "cor-dup";
    return false;
  };
  assert.equal(rescan.faults.filter(ofDupChannel).length, 0, "no class-(a) fault survives the retirement replay");
  // ...while the class-(b) foreign drift fault stays outstanding.
  assert.ok(rescan.faults.some((f) => f.kind === "queue-receipt-divergence" && f.seq === 3),
    "a foreign-channel drift fault is never closed by this retirement (class (b) is individual)");
});

test("postqueue terra C1 T1-F2: a REFUSED singleton with payload divergence vs its matched act faults queue-payload-divergence", () => {
  // §14.10.3's full scan visits EVERY durable entry: P2 integrity is
  // not channel-refusal-exempt. v1 of the refused path checked only
  // intra-group duplicate/drift and never compared the payload to a
  // matched act, so the equivalent non-refused entry faulted while
  // the refused one stayed silent — the retirement barrier could
  // close a collision episode over an undetected byte divergence.
  const e = {
    seq: 1, channelOpenRecordId: "cor-dup", channelId: "C", actId: "A",
    queueReceiptId: "r1", payload: "AAA", drained: false, voided: false,
  };
  const acts = [{ channelOpenRecordId: "cor-dup", channelId: "C", actId: "A", queueReceiptId: "r1", payload: "BBB", effectSettled: true } as never];
  const scan = preDrainScan({ entries: [e], acts, duplicateChannelOpenRecordIds: ["cor-dup"] });
  assert.equal(scan.faults.some((f) => f.seq === 1 && f.kind === "queue-payload-divergence"), true,
    "refusal is drain exclusion, not fault suppression: the P2 payload half fires on refused rows too");
  assert.equal(scan.drainable, false);
  // Receipt drift on a refused singleton vs its matched act, likewise.
  const drift = { ...e, queueReceiptId: "rX" };
  const scan2 = preDrainScan({ entries: [drift], acts: [{ channelOpenRecordId: "cor-dup", channelId: "C", actId: "A", queueReceiptId: "r1", payload: "AAA", effectSettled: true } as never], duplicateChannelOpenRecordIds: ["cor-dup"] });
  assert.equal(scan2.faults.some((f) => f.seq === 1 && f.kind === "queue-receipt-divergence"), true,
    "the P2 receipt half on a refused singleton matches the live-path solo rule");
});

test("postqueue terra C1 T1-F2: ambiguous log matches are detected on REFUSED-channel entries too", () => {
  // The ambiguity is a property of the LOG below the refusal (a
  // TRIPLE carried by two owner-acts), not of the channel that cited
  // it — retirement's ALL-entries predicate must see it before the
  // collision episode closes.
  const e = {
    seq: 1, channelOpenRecordId: "cor-dup", channelId: "C", actId: "A",
    queueReceiptId: "r1", payload: "{}", drained: false, voided: false,
  };
  const acts = [
    { channelOpenRecordId: "cor-dup", channelId: "C", actId: "A", queueReceiptId: "r1", payload: "{}", effectSettled: true } as never,
    { channelOpenRecordId: "cor-dup", channelId: "C", actId: "A", queueReceiptId: "r1", payload: "{}", effectSettled: true } as never,
  ];
  const scan = preDrainScan({ entries: [e], acts, duplicateChannelOpenRecordIds: ["cor-dup"] });
  const amb = scan.faults.find((f) => f.kind === "ambiguous-log-match");
  assert.ok(amb !== undefined, "a refused entry whose triple is carried by 2 acts faults ambiguous-log-match in the SCAN");
  assert.equal(amb && amb.seq, 1);
  assert.equal(scan.drainable, false, "ambiguity blocks the pass even on a refused row");
});

test("v38 round2 C1 T1-F1: mixed group faults append-conflict ONLY against a differing earlier row; P2 runs on EVERY row", () => {
  // (1,A,R1) (2,B,R2) (3,A,R3), matched act (A,R1): seq 3 byte-equals
  // earlier seq 1 — NO append-conflict for seq 3 (its receipt drift is
  // queue-receipt-divergence vs the act); seq 2 conflicts with seq 1.
  const e = { channelOpenRecordId: "cor-1", channelId: "ch-1", actId: "A", drained: false, voided: false };
  const rows = [
    { ...e, seq: 1, payload: "A", queueReceiptId: "R1" },
    { ...e, seq: 2, payload: "B", queueReceiptId: "R2" },
    { ...e, seq: 3, payload: "A", queueReceiptId: "R3" },
  ];
  const acts = [{ channelOpenRecordId: "cor-1", channelId: "ch-1", actId: "A", queueReceiptId: "R1", payload: "A", effectSettled: true } as never];
  const scan = preDrainScan({ entries: rows, acts, duplicateChannelOpenRecordIds: [] });
  const conflicts = scan.faults.filter((f) => f.kind === "append-conflict");
  assert.deepEqual(conflicts.map((f) => f.seq), [2], "seq 3 agrees byte-wise with earlier seq 1: no payload conflict");
  assert.equal((conflicts[0] as { conflictWithSeq: number }).conflictWithSeq, 1, "the evidence pair is named");
  const drift = scan.faults.filter((f) => f.kind === "queue-receipt-divergence").map((f) => f.seq).sort();
  assert.deepEqual(drift, [2, 3], "every row's receipt drift vs the matched act is recorded, conflicted group included");
  assert.equal(scan.faults.some((f) => f.kind === "queue-payload-divergence" && f.seq === 2), true,
    "seq 2's payload differs from the matched act: P2 payload half fires per row");
});

test("v38 round2 C1 T1-F2: a dispositioned fault identity is never re-emitted — an unchanged queue resumes draining", () => {
  const e = { channelOpenRecordId: "cor-1", channelId: "ch-1", actId: "A", payload: "{}", drained: false, voided: false };
  const rows = [{ ...e, seq: 1, queueReceiptId: "r1" }, { ...e, seq: 2, queueReceiptId: "r1" }];
  const pre = preDrainScan({ entries: rows, acts: [], duplicateChannelOpenRecordIds: [] });
  assert.equal(pre.drainable, false, "the duplicate row blocks before disposition");
  // The owner's history-integrity-disposition closes duplicate-identical-row:2 durably.
  const post = preDrainScan({ entries: rows, acts: [], duplicateChannelOpenRecordIds: [], closedFaultIdentities: ["duplicate-identical-row:2"] });
  assert.deepEqual(post.faults, [], "a closed fault is never reopened by re-detection");
  assert.equal(post.drainable, true, "blocking is a property of OPEN faults only");
  // v38 round 2 (T2-F2 pin): NO act view — an act carrying the
  // rows' triple would mean it is already consumed (both rows skip;
  // post-disposition progress is scheduling the head row for an
  // unconsumed triple).
  const res = drain({ entries: rows, acts: [], duplicateChannelOpenRecordIds: [], closedFaultIdentities: ["duplicate-identical-row:2"] }, []);
  // Terra C2 (v38 round 2, T2-F1): the barrier lift lets the PASS
  // proceed, but closing the FAULT never authorizes consuming the
  // repeat — seq 2 shares seq 1's triple, so the pass-level dedup
  // skips it. Exactly-once per triple survives disposition.
  assert.deepEqual(res.drainedSeqs, [1], "the first row drains once the barrier fault is dispositioned");
  assert.deepEqual(res.skippedSeqs, [2], "the repeat row is skipped: its triple was consumed earlier in the pass");
});

test("v38 round2 C1 T1-F3: receipt AND payload halves are INDEPENDENT — co-occurring divergence emits BOTH durable faults", () => {
  // P2 is a conjunction; each failing conjunct is its own fault
  // (schema §14.12.3, v38 round2 pinning).
  const e = { seq: 1, channelOpenRecordId: "cor-1", channelId: "ch-1", actId: "A", queueReceiptId: "R1", payload: "A", drained: false, voided: false };
  const acts = [{ channelOpenRecordId: "cor-1", channelId: "ch-1", actId: "A", queueReceiptId: "R2", payload: "B", effectSettled: true } as never];
  const scan = preDrainScan({ entries: [e], acts, duplicateChannelOpenRecordIds: [] });
  const kinds = scan.faults.filter((f) => f.seq === 1).map((f) => f.kind).sort();
  assert.deepEqual(kinds, ["queue-payload-divergence", "queue-receipt-divergence"],
    "both halves diverge: both durable faults are required, neither substitutes for the other");
});

test("v38 round2 C3 T3-F1: mixed group without an act — anchor-relative drift survives the conflict branch (three-row example)", () => {
  // §14.12.3 (A,R1)(B,R1)(A,R2), no matched act: seq 2 append-conflict
  // (payload != anchor), seq 3 queue-receipt-divergence (byte-equal
  // to the anchor, receipt R2 != reference R1). v1 of the mixed
  // branch skipped the drift pass entirely, so the retirement
  // barrier never saw the drift side of the conflict.
  const base = { channelOpenRecordId: "cor-1", channelId: "ch-1", actId: "A", drained: false, voided: false };
  const rows = [
    { ...base, seq: 1, queueReceiptId: "R1", payload: "A" },
    { ...base, seq: 2, queueReceiptId: "R1", payload: "B" },
    { ...base, seq: 3, queueReceiptId: "R2", payload: "A" },
  ];
  const scan = preDrainScan({ entries: rows, acts: [] });
  const at2 = scan.faults.filter((f) => f.seq === 2).map((f) => f.kind);
  const at3 = scan.faults.filter((f) => f.seq === 3).map((f) => f.kind);
  assert.deepEqual(at2, ["append-conflict"], "payload differs from the anchor -> conflict, receipt agrees -> no drift");
  assert.deepEqual(at3, ["queue-receipt-divergence"], "byte-equal to the anchor -> never a relabeled conflict; its drift is the receipt fault");
});

test("v38 round2 C3 T3-F2: ambiguous act sets emit a permutation-INVARIANT fault set (no arbitrary twin for P2)", () => {
  // One entry, receipt R1/payload A; TWO matching acts (R1,A) and
  // (R2,B). Either order: only `ambiguous-log-match` — P2 never runs
  // against an arbitrary twin, so no order-dependent receipt/payload
  // divergence rides along (v1's .find() picked the first act).
  const e = { seq: 1, channelOpenRecordId: "cor-1", channelId: "ch-1", actId: "A", queueReceiptId: "R1", payload: "A", drained: false, voided: false };
  const a1 = { channelOpenRecordId: "cor-1", channelId: "ch-1", actId: "A", queueReceiptId: "R1", payload: "A", effectSettled: true } as never;
  const a2 = { channelOpenRecordId: "cor-1", channelId: "ch-1", actId: "A", queueReceiptId: "R2", payload: "B", effectSettled: true } as never;
  const s1 = preDrainScan({ entries: [e], acts: [a1, a2] });
  const s2 = preDrainScan({ entries: [e], acts: [a2, a1] });
  const k1 = s1.faults.map((f) => f.kind).sort();
  const k2 = s2.faults.map((f) => f.kind).sort();
  assert.deepEqual(k1, ["ambiguous-log-match"], "the ambiguity alone is the fault; P2 stays unrun against twins");
  assert.deepEqual(k2, k1, "fault identities are permutation-invariant — same dispositions required in any act order");
});

test("v38 round2 C3 T3-F3: a durable OPEN fault keeps blocking after its detection input disappears; disposition lifts it", () => {
  // Pass 1: entry seq 2 drifts (reference = seq 1's receipt R1).
  const base = { channelOpenRecordId: "cor-1", channelId: "ch-1", actId: "A", drained: false, voided: false };
  const rows = [
    { ...base, seq: 1, queueReceiptId: "R1", payload: "P" },
    { ...base, seq: 2, queueReceiptId: "R2", payload: "P" },
  ];
  const first = drain({ entries: rows, acts: [] }, []);
  assert.ok(first.refused.some((r) => r.seq === 2), "pass 1: seq 2 faults queue-receipt-divergence");
  // Reference shift: a unique matching act carries receipt R2, so the
  // CURRENT inputs no longer detect the drift for seq 2 (and seq 1
  // now drifts instead — a NEW fault identity). The durable open
  // fault (queue-receipt-divergence:2) MUST keep blocking.
  const actR2 = { channelOpenRecordId: "cor-1", channelId: "ch-1", actId: "A", queueReceiptId: "R2", payload: "P", effectSettled: true } as never;
  const after = drain({ entries: rows, acts: [actR2], openFaultIdentities: ["queue-receipt-divergence:2"] }, []);
  assert.ok(!after.drainedSeqs.includes(1), "the durable open fault at seq 2 stops the pass before seq 1 appends");
  assert.deepEqual(after.drainedSeqs, [], "nothing overtakes the still-open fault (F4 first-failure-wins)");
  // Disposition closes it: with the closed view supplied, the durable
  // identity stops blocking. The two duplicate rows are skipped (the
  // act consumed their triple), but the PASS now reaches PAST seq 2:
  // a distinct-triple row seq 3 drains — v1 (no open view) would
  // still stop at seq 2 and leave seq 3 unreached.
  const rows3 = [...rows, { ...base, seq: 3, actId: "B", queueReceiptId: "R1", payload: "P2" }];
  const cleared = drain(
    { entries: rows3, acts: [actR2], openFaultIdentities: ["queue-receipt-divergence:2"], closedFaultIdentities: ["queue-receipt-divergence:2", "queue-receipt-divergence:1"] },
    [],
  );
  assert.deepEqual(cleared.drainedSeqs, [3], "after disposition the pass proceeds past seq 2: the distinct row drains");
  assert.deepEqual(cleared.skippedSeqs, [1, 2], "the duplicate rows skip: their triple was consumed by the act");
});

test("v38 round2 C4 T4-F1: pass-level dedup key is INJECTIVE — NUL-bearing ids never collide across distinct triples", () => {
  // ("a\0b","c","d") vs ("a","b\0c","d"): a raw \0 join makes these
  // two DISTINCT triples produce the same key, so seq 2 was skipped
  // as "already consumed" (probe: drainedSeqs [1], skippedSeqs [2]).
  const a = { seq: 1, channelOpenRecordId: "a\u0000b", channelId: "c", actId: "d", queueReceiptId: "r1", payload: "P", drained: false, voided: false };
  const b = { seq: 2, channelOpenRecordId: "a", channelId: "b\u0000c", actId: "d", queueReceiptId: "r2", payload: "P", drained: false, voided: false };
  const res = drain({ entries: [a, b], acts: [] }, []);
  assert.deepEqual(res.drainedSeqs, [1, 2], "distinct triples BOTH schedule — a delimiter-bearing id may not merge them");
  assert.deepEqual(res.skippedSeqs, []);
});

test("v38 round2 C4 T4-F2 pin: (A,B,A)/(R1,R2,R3) with no act — every drift the anchor sees is faulted", () => {
  // Stronger receipts than the T3-F1 example (every row drifts):
  // seq 2 append-conflict + queue-receipt-divergence; seq 3
  // queue-receipt-divergence only (byte-equal to the anchor).
  const base = { channelOpenRecordId: "cor-1", channelId: "ch-1", actId: "A", drained: false, voided: false };
  const rows = [
    { ...base, seq: 1, queueReceiptId: "R1", payload: "A" },
    { ...base, seq: 2, queueReceiptId: "R2", payload: "B" },
    { ...base, seq: 3, queueReceiptId: "R3", payload: "A" },
  ];
  const scan = preDrainScan({ entries: rows, acts: [] });
  assert.deepEqual(scan.faults.filter((f) => f.seq === 2).map((f) => f.kind).sort(),
    ["append-conflict", "queue-receipt-divergence"], "payload AND receipt both differ from the anchor: both independent faults");
  assert.deepEqual(scan.faults.filter((f) => f.seq === 3).map((f) => f.kind),
    ["queue-receipt-divergence"], "byte-equal to the anchor: drift only, never a relabeled conflict");
});

test("v38 round2 C5 T5-F1: LIVE mixed/identical groups never use an arbitrary twin — permutation-invariant like refused groups", () => {
  // Two same-triple entries (A,R1),(A,R2); two matching acts (A,R1),
  // (B,R2). v1's live branches used acts.find(): swapping the act
  // order changed which receipt/payload divergence faults rode along
  // (probe from the auditor). Now: uniqueMatch -> null on ambiguity,
  // anchor reference — identical fault set in BOTH orders.
  const base = { channelOpenRecordId: "x", channelId: "c", actId: "a", drained: false, voided: false };
  const rows = [
    { ...base, seq: 1, queueReceiptId: "R1", payload: "A" },
    { ...base, seq: 2, queueReceiptId: "R2", payload: "A" },
  ];
  const actA1 = { channelOpenRecordId: "x", channelId: "c", actId: "a", queueReceiptId: "R1", payload: "A", effectSettled: true } as never;
  const actB2 = { channelOpenRecordId: "x", channelId: "c", actId: "a", queueReceiptId: "R2", payload: "B", effectSettled: true } as never;
  const k1 = preDrainScan({ entries: rows, acts: [actA1, actB2] }).faults.map((f) => `${f.kind}:${f.seq}`).sort();
  const k2 = preDrainScan({ entries: rows, acts: [actB2, actA1] }).faults.map((f) => `${f.kind}:${f.seq}`).sort();
  assert.deepEqual(k2, k1, "act permutation cannot add or remove fault identities in a LIVE group");
  assert.ok(k1.includes("ambiguous-log-match:1") && k1.includes("ambiguous-log-match:2"), "the ambiguity itself is faulted on both entries");
});

test("v38 round2 C5 T5-F2: a durable-only open fault at a REFUSED row stops the pass; the scan's drainable reflects the open view", () => {
  const base = { channelId: "ch-1", actId: "A", drained: false, voided: false, payload: "P" };
  const rows = [
    { ...base, seq: 1, channelOpenRecordId: "cor-dup", queueReceiptId: "R2" },
    { ...base, seq: 2, channelOpenRecordId: "cor-1", queueReceiptId: "R1" },
  ];
  const inp = { entries: rows, acts: [], duplicateChannelOpenRecordIds: ["cor-dup"], openFaultIdentities: ["queue-receipt-divergence:1"] };
  const res = drain(inp, []);
  assert.deepEqual(res.drainedSeqs, [], "the durable fault at refused seq 1 stops the pass before seq 2 (probe: v1 drained [2])");
  const scan = preDrainScan(inp);
  assert.equal(scan.drainable, false, "drainable is a property of the OPEN fault set — the durable view included (T5-F2 half)");
  // With the fault dispositioned closed, the pass proceeds again.
  const cleared = drain({ ...inp, closedFaultIdentities: ["queue-receipt-divergence:1"] }, []);
  assert.deepEqual(cleared.drainedSeqs, [2], "closed in both views: seq 2 drains (seq 1 stays refused per entry)");
});

test("v38 round2 C5 T5-F3: generator and array views are EQUIVALENT (one-shot iterables materialized once)", () => {
  const base = { channelOpenRecordId: "cor-1", channelId: "ch-1", actId: "A", drained: false, voided: false, payload: "P" };
  const rows = [
    { ...base, seq: 1, queueReceiptId: "R1" },
    { ...base, seq: 2, queueReceiptId: "R2" },
  ];
  // seq 2 drifts vs anchor R1; the SAME identity is then supplied
  // closed (disposed) and open (stale record). Array input: closed
  // wins, queue drains seq 1. v1 with a GENERATOR: the scan consumed
  // the closed set, the drain's second new Set() came back EMPTY,
  // the disposed fault resurrected, and the queue blocked forever.
  const genClosed = () => ["queue-receipt-divergence:2"][Symbol.iterator]();
  const genOpen = () => ["queue-receipt-divergence:2"][Symbol.iterator]();
  const arr = drain({ entries: rows, acts: [], closedFaultIdentities: ["queue-receipt-divergence:2"], openFaultIdentities: ["queue-receipt-divergence:2"] }, []);
  const gen = drain({ entries: rows, acts: [], closedFaultIdentities: genClosed(), openFaultIdentities: genOpen() }, []);
  assert.deepEqual(gen.drainedSeqs, arr.drainedSeqs, "a one-shot iterable may not resurrect a dispositioned fault");
  assert.deepEqual(gen.skippedSeqs, arr.skippedSeqs);
});

test("v38 round2 C6 T6-F1: one-shot OPEN-fault view may not be consumed twice — array vs generator EQUIVALENT (open, not closed)", () => {
  // Durable-only still-OPEN fault (no closed view supplied): seq 1's
  // receipt drift was recorded earlier; the current act now MATCHES
  // seq 1, so nothing is re-detected — only the durable open view
  // keeps blocking. v1: the scan's new Set() exhausted the generator
  // and the drain's merge saw nothing -> seq 2 appended past the
  // undispositioned fault (probe: drainedSeqs [2], ownerHeld []).
  const effect = { effectSettled: true } as never;
  const mk = (seq: number, cor: string, qr: string, payload: string) =>
    ({ channelOpenRecordId: cor, channelId: "ch-1", actId: "A", drained: false, voided: false, seq, queueReceiptId: qr, payload });
  const rows = [mk(1, "cor-1", "R1", "P"), mk(2, "cor-2", "R2", "P")];
  const acts = [{ channelOpenRecordId: "cor-1", channelId: "ch-1", actId: "A", queueReceiptId: "R1", payload: "P", effectSettled: true } as never];
  const openArr = ["queue-receipt-divergence:1"];
  const arr = drain({ entries: rows, acts, openFaultIdentities: openArr }, []);
  const gen = drain({ entries: rows, acts, openFaultIdentities: openArr[Symbol.iterator]() }, []);
  assert.deepEqual(gen.drainedSeqs, arr.drainedSeqs, "generator open view must behave like the array view");
  assert.deepEqual(gen.ownerHeld, arr.ownerHeld);
  assert.deepEqual(arr.drainedSeqs, [], "and BOTH stop at the durable open fault (no append past it)");

  // Same trap at a duplicate-channel REFUSED row (T5-F2 shape).
  const dupRows = [mk(1, "cor-dup", "R2", "P"), mk(2, "cor-1", "R1", "P")];
  const dArr = drain({ entries: dupRows, acts: [], duplicateChannelOpenRecordIds: ["cor-dup"], openFaultIdentities: ["queue-receipt-divergence:1"] }, []);
  const dGen = drain({ entries: dupRows, acts: [], duplicateChannelOpenRecordIds: ["cor-dup"], openFaultIdentities: ["queue-receipt-divergence:1"][Symbol.iterator]() }, []);
  assert.deepEqual(dGen.drainedSeqs, dArr.drainedSeqs, "refused-row durable blocking: generator == array");
  assert.deepEqual(dArr.drainedSeqs, []);
});

test("post-audit (2026-11-29): a disposition-CLOSED ambiguity with residual twins FAILS CLOSED — quiescence may not depend on act order", () => {
  // Reproduction of the audited defect: one entry, the triple
  // carried by TWO acts (one agreeing, one diverging), and the
  // `ambiguous-log-match:1` identity dispositioned CLOSED (so the
  // scan filters it and the entry leaves the faulted path). v1's
  // view loop called p1TransportMatch -> FIRST act -> evaluateEntry
  // saw an arbitrary twin: order [match, diverge] reported
  // quiescent:true, order [diverge, match] reported false. Now:
  // count>1 = ambiguity REMAINS regardless of disposition -> class-O
  // hold in both orders, never quiescent, no predicate over a twin.
  const e = entry({ effect: { effectPresent: true, isUnsettledCure: false, isCancelledCure: false, isEmptyEffectOp: false, exceptionClass: "other" } });
  const agree = act({});
  const diverge = act({ queueReceiptId: "r-x", payload: '{"z":1}' });
  const twinClosed = ["ambiguous-log-match:1"];
  for (const acts of [[agree, diverge], [diverge, agree]]) {
    const res = drain({ entries: [e], acts, closedFaultIdentities: twinClosed }, []);
    assert.deepEqual(res.drainedSeqs, [], "no append while twins remain");
    assert.deepEqual(res.ownerHeld, [1], "class-O hold on the residual ambiguity in BOTH act orders");
    assert.equal(res.quiescent, false, "the audited order-dependence is gone: never quiescent over an unresolved ambiguity");
  }
  // Log REPAIRED (the disposition's documented route): count is 1,
  // the ordinary path decides — the closed fault stays closed and
  // the entry settles clean.
  const repaired = drain({ entries: [e], acts: [agree], closedFaultIdentities: twinClosed }, []);
  assert.deepEqual(repaired.ownerHeld, [], "a repaired log (unique act) settles with the fault disposed");
  assert.equal(repaired.quiescent, true);
});

test("post-audit (2026-11-29): coverage gap CLOSED — MIXED-payload live groups are permutation-invariant too (the T5-F1 branch its name claimed)", () => {
  // Two same-triple entries with DIFFERING payloads (mixed branch:
  // append-conflict + anchor-relative P2, not the identical-payload
  // drift pass) and two matching acts (R1,A),(R2,B). v1's mixed
  // branch used acts.find(): order [a1,a2] emitted the act-P2 row
  // set against a1 (receipt+payload divergence on seq 2), order
  // [a2,a1] against a2 (the mirror on seq 1) — different fault
  // identities, different retirement dispositions. Now:
  // uniqueMatch -> null on twins, anchor-relative fallback —
  // identical fault sets in both orders.
  const base = { channelOpenRecordId: "x", channelId: "c", actId: "a", drained: false, voided: false };
  const rows = [
    { ...base, seq: 1, queueReceiptId: "R1", payload: "A" },
    { ...base, seq: 2, queueReceiptId: "R1", payload: "B" },
  ];
  const a1 = { channelOpenRecordId: "x", channelId: "c", actId: "a", queueReceiptId: "R1", payload: "A", effectSettled: true } as never;
  const a2 = { channelOpenRecordId: "x", channelId: "c", actId: "a", queueReceiptId: "R2", payload: "B", effectSettled: true } as never;
  const k1 = preDrainScan({ entries: rows, acts: [a1, a2] }).faults.map((f) => `${f.kind}:${f.seq}`).sort();
  const k2 = preDrainScan({ entries: rows, acts: [a2, a1] }).faults.map((f) => `${f.kind}:${f.seq}`).sort();
  assert.deepEqual(k2, k1, "mixed group: act permutation cannot add or remove fault identities");
  assert.ok(k1.includes("append-conflict:2"), "the mixed branch really ran (seq 2 differs from the anchor payload)");
  assert.ok(k1.includes("ambiguous-log-match:1") && k1.includes("ambiguous-log-match:2"), "twins faulted on both entries in both orders");
});

test("confirm-audit T0-F1 (2026-11-29, BLOCKER): the residual-twins hold never waives a co-occurring class-B condition", () => {
  // §14.12.2 C5-F1 governs the FAIL-CLOSED residual branch too: an
  // O hold on the count co-exists with an independently OWED effect
  // (`outstanding`) and with the missing-view wiring route
  // (`missingEffectViewSeqs`). v1 of the residual branch `continue`d
  // after ownerHeld.push, suppressing both — the P1-only present-
  // effect test above could not see it. P3 stays twin-immune (act
  // EXISTENCE + the entry's own view), so the marker is the first
  // transport match; still no P1/P2 predicate over a twin.
  const closed = ["ambiguous-log-match:1"];
  const twinA = act({ queueReceiptId: "ra", payload: "{\"a\":1}" });
  const twinB = act({ queueReceiptId: "rb", payload: "{\"b\":2}" });
  const owedEffect = { effectPresent: false, isUnsettledCure: false, isCancelledCure: false, isEmptyEffectOp: false, exceptionClass: "other" } as const;
  for (const acts of [[twinA, twinB], [twinB, twinA]]) {
    const owed = drain({ entries: [entry({ effect: owedEffect })], acts, closedFaultIdentities: closed }, []);
    assert.deepEqual(owed.ownerHeld, [1], "class-O hold on the residual count");
    assert.deepEqual(owed.outstanding, [1], "the co-occurring owed effect SURVIVES the hold in both orders");
    assert.deepEqual(owed.missingEffectViewSeqs, [], "an owed effect is not the wiring route");
    assert.equal(owed.quiescent, false);
    const noView = drain({ entries: [entry({ effect: undefined })], acts, closedFaultIdentities: closed }, []);
    assert.deepEqual(noView.ownerHeld, [1], "hold stands with no effect view either");
    assert.deepEqual(noView.missingEffectViewSeqs, [1], "the missing view routes to the caller in both orders");
    assert.deepEqual(noView.outstanding, [1], "and remains class-B work");
  }
  // Counter-pin: a PRESENT effect under residual twins is B-satisfied —
  // the hold stands alone and nothing joins the class-B views.
  const present = drain({ entries: [entry({ effect: { effectPresent: true, isUnsettledCure: false, isCancelledCure: false, isEmptyEffectOp: false, exceptionClass: "other" } })], acts: [twinA, twinB], closedFaultIdentities: closed }, []);
  assert.deepEqual(present.outstanding, [], "present effect: no co-occurring B condition");
  assert.deepEqual(present.ownerHeld, [1], "the O hold stands on its own");
});

/* ─── v39 owner ruling: canonical-twin adjudication (§14.12.2) ─────────── */

test("v39 ruling: closed ambiguity + canonical ruling releases the entry in BOTH twin orders", () => {
  // The documented in-band repair: closure carried a canonical-identity
  // adjudication naming twin A (receipt "ra", the one matching the
  // entry). The predicates evaluate against the RULED act alone, so
  // the release is deterministic — the residual hold's whole point.
  const closed = ["ambiguous-log-match:1"];
  const twinA = act({ queueReceiptId: "ra", payload: "{}" }); // matches entry
  const twinB = act({ queueReceiptId: "rb", payload: "{\"b\":2}" });
  const withEffect = entry({ queueReceiptId: "ra", payload: "{}", effect: { effectPresent: true, isUnsettledCure: false, isCancelledCure: false, isEmptyEffectOp: false, exceptionClass: "other" } });
  const ruling = { faultIdentity: "ambiguous-log-match:1", canonicalQueueReceiptId: "ra" };
  for (const acts of [[twinA, twinB], [twinB, twinA]]) {
    const held = drain({ entries: [withEffect], acts, closedFaultIdentities: closed }, []);
    assert.deepEqual(held.ownerHeld, [1], "status quo: closed without ruling keeps the residual hold");
    const released = drain({ entries: [withEffect], acts, closedFaultIdentities: closed, canonicalTwinRulings: [ruling] }, []);
    assert.equal(released.quiescent, true, "adjudicated closure repairs the ambiguity in both orders");
    assert.deepEqual(released.ownerHeld, [], "the hold is genuinely lifted");
    assert.deepEqual(released.outstanding, [], "and the ruled act settles clean");
  }
});

test("v39 ruling: a ruling naming the DIVERGENT twin yields honest drift, never a blessed pass (r7-F1: as a durable fault)", () => {
  // The ruling selects the DRIFT REFERENCE and predicate TARGET, not
  // the outcome: naming the non-matching twin makes the entry drift
  // against the ruled act. Round-7 terra-F1: that drift is now a
  // DURABLE scan fault (`queue-receipt-divergence` vs the ruled act)
  // — the entry is refused into the class-O disposition view rather
  // than released into an evaluation-time class-B surprise with no
  // fault record (v38 rule: P2 coverage spans EVERY durable entry
  // and the reference is the matched owner-act). Never the class-O
  // RESIDUAL hold, never quiescent, twin-order-independent — and the
  // same drift is visible to the scan AND the drain alike.
  const closed = ["ambiguous-log-match:1"];
  const twinA = act({ queueReceiptId: "ra", payload: "{}" });
  const twinB = act({ queueReceiptId: "rb", payload: "{\"b\":2}" });
  const withEffect = entry({ queueReceiptId: "ra", payload: "{}", effect: { effectPresent: true, isUnsettledCure: false, isCancelledCure: false, isEmptyEffectOp: false, exceptionClass: "other" } });
  const ruling = { faultIdentity: "ambiguous-log-match:1", canonicalQueueReceiptId: "rb" };
  for (const acts of [[twinA, twinB], [twinB, twinA]]) {
    const res = drain({ entries: [withEffect], acts, closedFaultIdentities: closed, canonicalTwinRulings: [ruling] }, []);
    assert.equal(res.quiescent, false, "the divergent ruled act fails P2 in both orders");
    assert.deepEqual(res.outstanding, [], "drift is a durable fault, not class-B drain work (r7-F1)");
    assert.deepEqual(res.refused, [{ seq: 1, reason: "queue-receipt-divergence" }], "the ruled act's receipt is the reference (r7-F1)");
    assert.deepEqual(res.ownerHeld, [1], "the drift fault disposition stands in its place (r7-F1)");
    const scan = preDrainScan({ entries: [withEffect], acts, closedFaultIdentities: closed, canonicalTwinRulings: [ruling] });
    assert.ok(scan.faults.some((f) => f.kind === "queue-receipt-divergence" && f.seq === 1 && f.referenceReceiptId === "rb"), "the scan records entry-vs-CANONICAL drift durably (r7-F1)");
  }
});

test("v39 ruling: fail-closed resolutions — dangling, poisoned, byte-identical twins, missing effect view", () => {
  const closed = ["ambiguous-log-match:1"];
  const twinA = act({ queueReceiptId: "ra", payload: "{}" });
  const twinB = act({ queueReceiptId: "rb", payload: "{\"b\":2}" });
  const withEffect = entry({ queueReceiptId: "ra", payload: "{}", effect: { effectPresent: true, isUnsettledCure: false, isCancelledCure: false, isEmptyEffectOp: false, exceptionClass: "other" } });
  // (a) dangling: names a receipt no act of the triple carries.
  const dangling = drain({ entries: [withEffect], acts: [twinA, twinB], closedFaultIdentities: closed, canonicalTwinRulings: [{ faultIdentity: "ambiguous-log-match:1", canonicalQueueReceiptId: "rGONE" }] }, []);
  assert.deepEqual(dangling.ownerHeld, [1], "a dangling ruling repairs nothing — hold stands");
  assert.equal(dangling.quiescent, false);
  // (b) poisoned: two rulings for ONE fault identity naming different
  // receipts contradict — the id adjudicates nothing.
  const poisoned = drain({ entries: [withEffect], acts: [twinA, twinB], closedFaultIdentities: closed, canonicalTwinRulings: [
    { faultIdentity: "ambiguous-log-match:1", canonicalQueueReceiptId: "ra" },
    { faultIdentity: "ambiguous-log-match:1", canonicalQueueReceiptId: "rb" },
  ] }, []);
  assert.deepEqual(poisoned.ownerHeld, [1], "conflicting rulings poison the id — hold stands");
  // identical duplicate rulings (same receipt twice) are NOT a conflict.
  const dupRuling = { faultIdentity: "ambiguous-log-match:1", canonicalQueueReceiptId: "ra" };
  const dupOk = drain({ entries: [withEffect], acts: [twinA, twinB], closedFaultIdentities: closed, canonicalTwinRulings: [dupRuling, dupRuling] }, []);
  assert.equal(dupOk.quiescent, true, "duplicate identical rulings agree — release stands");
  // (c) byte-identical twin ACTS (same triple AND receipt twice): the
  // receipt discriminates nothing; >1 act on the canonical receipt is
  // the degenerate case and fails closed.
  const byteTwins = [act({ queueReceiptId: "ra", payload: "{}" }), act({ queueReceiptId: "ra", payload: "{}" })];
  const byteHeld = drain({ entries: [withEffect], acts: byteTwins, closedFaultIdentities: closed, canonicalTwinRulings: [{ faultIdentity: "ambiguous-log-match:1", canonicalQueueReceiptId: "ra" }] }, []);
  assert.deepEqual(byteHeld.ownerHeld, [1], "receipt cannot discriminate byte-identical acts — hold stands");
  // (d) the missing-effect-view wiring route survives the release.
  const noView = drain({ entries: [entry({ queueReceiptId: "ra", payload: "{}", effect: undefined })], acts: [twinA, twinB], closedFaultIdentities: closed, canonicalTwinRulings: [{ faultIdentity: "ambiguous-log-match:1", canonicalQueueReceiptId: "ra" }] }, []);
  assert.deepEqual(noView.missingEffectViewSeqs, [1], "released entry keeps the wiring route");
  assert.deepEqual(noView.outstanding, [1], "and stays class-B work (fail closed)");
});

test("v39 ruling: an OPEN ambiguity fault blocks regardless of any ruling (adjudication is not closure)", () => {
  const twinA = act({ queueReceiptId: "ra", payload: "{}" });
  const twinB = act({ queueReceiptId: "rb", payload: "{\"b\":2}" });
  const withEffect = entry({ queueReceiptId: "ra", payload: "{}", effect: { effectPresent: true, isUnsettledCure: false, isCancelledCure: false, isEmptyEffectOp: false, exceptionClass: "other" } });
  const res = drain({ entries: [withEffect], acts: [twinA, twinB], canonicalTwinRulings: [{ faultIdentity: "ambiguous-log-match:1", canonicalQueueReceiptId: "ra" }] }, []);
  assert.deepEqual(res.refused.map((r) => `${r.seq}:${r.reason}`), ["1:ambiguous-log-match"], "the open fault refuses through the normal path");
  assert.equal(res.quiescent, false, "a ruling without disposition never unblocks");
});

test("v39 ruling: one-shot Iterable view is materialized once (T6-F1 trap pin)", () => {
  const closed = ["ambiguous-log-match:1"];
  const twinA = act({ queueReceiptId: "ra", payload: "{}" });
  const twinB = act({ queueReceiptId: "rb", payload: "{\"b\":2}" });
  const withEffect = entry({ queueReceiptId: "ra", payload: "{}", effect: { effectPresent: true, isUnsettledCure: false, isCancelledCure: false, isEmptyEffectOp: false, exceptionClass: "other" } });
  function* rulingsGen(): Generator<{ faultIdentity: string; canonicalQueueReceiptId: string }> {
    yield { faultIdentity: "ambiguous-log-match:1", canonicalQueueReceiptId: "ra" };
  }
  const gen = drain({ entries: [withEffect], acts: [twinA, twinB], closedFaultIdentities: closed, canonicalTwinRulings: rulingsGen() }, []);
  const arr = drain({ entries: [withEffect], acts: [twinA, twinB], closedFaultIdentities: closed, canonicalTwinRulings: [{ faultIdentity: "ambiguous-log-match:1", canonicalQueueReceiptId: "ra" }] }, []);
  assert.deepEqual({ q: gen.quiescent, o: gen.outstanding, h: gen.ownerHeld }, { q: arr.quiescent, o: arr.outstanding, h: arr.ownerHeld }, "generator view behaves exactly like the array view");
});

test("v39 ruling: a ruling on a UNIQUE-match entry is a no-op (the ordinary path is untouched)", () => {
  const single = act({ queueReceiptId: "ra", payload: "{}" });
  const withEffect = entry({ queueReceiptId: "ra", payload: "{}", effect: { effectPresent: true, isUnsettledCure: false, isCancelledCure: false, isEmptyEffectOp: false, exceptionClass: "other" } });
  const res = drain({ entries: [withEffect], acts: [single], canonicalTwinRulings: [{ faultIdentity: "ambiguous-log-match:1", canonicalQueueReceiptId: "ra" }] }, []);
  assert.equal(res.quiescent, true, "count-1 triple never enters the residual branch");
  assert.deepEqual(res.ownerHeld, []);
});

test("r8c1-F1 group rulings use each entry's own canonical act", () => {
  const acts = [act({queueReceiptId: "r1"}), act({queueReceiptId: "r2", payload: "other"})];
  const closed = ["ambiguous-log-match:1", "ambiguous-log-match:2"];
  for (const refused of [false, true]) for (const mixed of [false, true]) {
    const entries = [entry({seq: 1}), entry({seq: 2, queueReceiptId: "r3", payload: mixed ? "different" : "{}"})];
    for (const ruled of [1, 2]) {
      const scan = preDrainScan({ entries, acts, closedFaultIdentities: closed,
        duplicateChannelOpenRecordIds: refused ? ["cor-1"] : [],
        canonicalTwinRulings: [{faultIdentity: `ambiguous-log-match:${ruled}`, canonicalQueueReceiptId: "r2"}] });
      const drift = scan.faults.filter(f => f.kind === "queue-receipt-divergence");
      assert.deepEqual(drift.map(f => [f.seq, f.referenceReceiptId]), ruled === 1 ? [[1, "r2"], [2, "r1"]] : [[2, "r2"]]);
      const payload = scan.faults.filter(f => f.kind === "queue-payload-divergence");
      assert.deepEqual(payload.map(f => f.seq), [ruled]);
    }
  }
});
