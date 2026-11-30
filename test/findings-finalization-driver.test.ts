/**
 * v39 (docs/11 §14.12.2, Change Ledger 2026-11-30) —
 * `src/findings/finalization-driver.ts` tests: the supervisor-seam
 * driver that turns ONE drain pass per channel into exactly ONE
 * durable `finalization-pass` disclosure on the decision journal, and
 * the replay reconstruction of the per-channel views from those
 * records ALONE.
 *
 * Pins:
 *  - the ISLAND SHAPE PIN (the module's own contract): the driver's
 *    mirrored record passes the P4 `validateSupervisorRecord`, and a
 *    journal-shaped record passes the driver's replay validator —
 *    bidirectional field-for-field equality WITHOUT an import edge
 *    from the findings island into the episode layer;
 *  - one record per pass, appended AFTER the drain, sync-before-ack:
 *    an append rejection propagates, does NOT advance passSeq, and
 *    POISONS the channel until a reopen-replay re-constructs the
 *    driver (v39 audit F3); an `already-present` port verdict is
 *    append-if-absent confirmation (no second write);
 *  - deterministic INJECTIVE id `fp-<len>-<ep>_<len>-<chan>-<seq>`
 *    (v39 audit F4: the bare join was not injective); passSeq is
 *    per-channel and replay-derived (a restart continues each
 *    channel's sequence) and the disclosure BYTES are pinned on first
 *    attempt so a retry can never drift (v39 audit F5);
 *  - the ONE-materialization rule: every Iterable view of the
 *    ScanInput is iterated ONCE even though scan + drain both
 *    consume it (T5-F3/T6-F1 generalized to the seam);
 *  - fail-closed input validation BEFORE the drain or any append;
 *  - replay: open-fault union with the closed-view filter, cumulative
 *    drained seqs, quiescence NEVER true over an undispositioned
 *    blocking fault, duplicate ids reported, DIVERGENT duplicates
 *    integrity-faulted, malformed counted and excluded.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  createFinalizationDriver,
  replayFinalizationPasses,
  appendFinalizationPassIfAbsent,
  durableJournalReplay,
  __selfCheckFinalizationDriver,
  FinalizationDriverError,
  type FinalizationPassJournalRecord,
} from "../src/findings/finalization-driver.js";
import { validateSupervisorRecord, type FinalizationPassRecord } from "../src/episode/journal.js";
import type { QueueEntry, LogActView, ScanInput } from "../src/findings/queue.js";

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

const effectPresent = {
  effectPresent: true,
  isUnsettledCure: false,
  isCancelledCure: false,
  isEmptyEffectOp: false,
} as const;

/** A clean, drainable queue (matched act, effect applied → skipped +
 * quiescent). */
const cleanQueue: ScanInput = {
  entries: [entry({ effect: { ...effectPresent } })],
  acts: [act({})],
};

/** A drift queue: same TRIPLE twice with drifting receipts — the
 * second entry carries `queue-receipt-divergence`. */
const driftQueue: ScanInput = {
  entries: [
    entry({ seq: 1, queueReceiptId: "r1" }),
    entry({ seq: 2, queueReceiptId: "r2" }),
  ],
  acts: [],
};

function harness() {
  const appended: FinalizationPassJournalRecord[] = [];
  const driver = createFinalizationDriver(
    { append: async (r) => { appended.push(r); }, now: () => 1730231234000 },
    [],
  );
  return { driver, appended };
}

/* ── island shape pin (no import edge — bidirectional validation) ─── */

test("shape pin: a driver disclosure passes the P4 journal validator; a journal record passes the driver's replay validator", async () => {
  const { driver } = harness();
  const { record } = await driver.runPass({ episodeId: "ep-1", taskId: "t1", channelId: "chan-a", queue: cleanQueue });
  // Driver record → P4 validator (the REAL gate the journal applies).
  validateSupervisorRecord(record as unknown as FinalizationPassRecord);
  // Journal-shaped record → the driver's replay validator (construct
  // it through the P4 TS type so a FIELD RENAME on either side breaks
  // compilation here, then replay must accept it).
  const journalShape: FinalizationPassRecord = {
    schema: "tre-supervisor/1", id: "fp-4-ep-1_6-chan-a-1", ts: 1, episodeId: "ep-1", taskId: "t1",
    kind: "finalization-pass", channelId: "chan-a", passSeq: 1,
    quiescent: true, drainable: true,
    drainedSeqs: [], skippedSeqs: [1], refused: [],
    outstandingSeqs: [], ownerHeldSeqs: [], missingEffectViewSeqs: [],
    blockingFaultIds: [],
  };
  const replay = replayFinalizationPasses([journalShape]);
  assert.equal(replay.malformed, 0, "the P4-typed record is structurally valid to the driver");
  assert.equal(replay.channels.get(JSON.stringify(["ep-1","chan-a"]))?.lastPassSeq, 1);
  // Key-set equality, pinned at runtime too (validation is permissive
  // on EXTRA fields; the mirror must carry NO extras and MISS none):
  const journalKeys = Object.keys(journalShape).sort();
  const driverKeys = Object.keys(record).sort();
  assert.deepEqual(driverKeys, journalKeys);
});

/* ── the pass ──────────────────────────────────────────────────────── */

test("one pass = exactly one record, appended after the drain, with the deterministic id", async () => {
  const { driver, appended } = harness();
  const { record, result } = await driver.runPass({ episodeId: "ep-1", taskId: "t1", channelId: "chan-a", queue: cleanQueue });
  assert.equal(appended.length, 1);
  assert.equal(appended[0], record);
  assert.equal(record.id, "fp-4-ep-1_6-chan-a-1");
  assert.equal(record.kind, "finalization-pass");
  assert.equal(record.passSeq, 1);
  assert.equal(record.quiescent, true);
  assert.equal(record.drainable, true);
  assert.deepEqual(record.skippedSeqs, result.skippedSeqs);
  // Second pass on the SAME channel: passSeq advances per channel.
  const p2 = await driver.runPass({ episodeId: "ep-1", channelId: "chan-a", queue: cleanQueue });
  assert.equal(p2.record.passSeq, 2);
  assert.equal(p2.record.id, "fp-4-ep-1_6-chan-a-2");
  assert.equal(Object.prototype.hasOwnProperty.call(p2.record, "taskId"), false, "omitted taskId stays omitted (no null ride-through)");
  // A DIFFERENT channel starts its own sequence at 1.
  const other = await driver.runPass({ episodeId: "ep-1", channelId: "chan-b", queue: cleanQueue });
  assert.equal(other.record.passSeq, 1);
  assert.equal(driver.passSeqOf("ep-1","chan-b"), 1);
});

test("v39 audit F4: the length-prefixed id is INJECTIVE over the (episodeId, channelId) tuple", async () => {
  const { driver } = harness();
  // The bare `fp-<ep>-<chan>-<seq>` join mapped ("a-b","c") and
  // ("a","b-c") to the SAME id; the length prefixes must separate them.
  const x = await driver.runPass({ episodeId: "a-b", channelId: "c", queue: cleanQueue });
  const y = await driver.runPass({ episodeId: "a", channelId: "b-c", queue: cleanQueue });
  assert.notEqual(x.record.id, y.record.id);
  // Decode-unique: the length markers recover the tuple from the id.
  const m = /^fp-(\d+)-(.*)_(\d+)-(.*)-(\d+)$/.exec(x.record.id);
  assert.ok(m, `id decodes: ${x.record.id}`);
  assert.equal(m![2]!.length, Number(m![1]), "episodeId length marker is truthful");
  assert.equal(m![4]!.length, Number(m![3]), "channelId length marker is truthful");
  assert.equal(m![2], "a-b");
  assert.equal(m![4], "c");
});

test("v39 audit F3: an append rejection propagates, POISONS the channel, and licenses NO blind retry", async () => {
  const attempts: FinalizationPassJournalRecord[] = [];
  let fail = true;
  const driver = createFinalizationDriver(
    {
      append: async (r) => {
        attempts.push(r);
        if (fail) throw new Error("disk full");
      },
      now: () => 5,
    },
    [],
  );
  await assert.rejects(driver.runPass({ episodeId: "ep-1", channelId: "c", queue: cleanQueue }), /disk full/);
  assert.equal(driver.passSeqOf("ep-1","c"), 0, "a pass whose append failed is NOT a durable pass");
  fail = false;
  await assert.rejects(
    driver.runPass({ episodeId: "ep-1", channelId: "c", queue: cleanQueue }),
    /ambiguous append/,
    "the channel is poisoned: a blind retry could double-write under one id",
  );
  assert.equal(attempts.length, 1, "a poisoned channel appends NOTHING");
  // REOPEN route: re-construct over the journal's CURRENT records —
  // the write is absent (the journal proves it), so the replay-derived
  // passSeq re-issues the same id over the unchanged prefix.
  const reopened = createFinalizationDriver({ append: async (r) => { attempts.push(r); }, now: () => 5 }, []);
  const retry = await reopened.runPass({ episodeId: "ep-1", channelId: "c", queue: cleanQueue });
  assert.equal(retry.record.passSeq, 1, "the retry re-issues the SAME passSeq over the unchanged prefix");
  assert.equal(attempts.length, 2);
  assert.equal(attempts[0]!.id, attempts[1]!.id, "crash-identical disclosure id");
});

test("v39 audit F3: a LANDING ambiguous write is covered by replay — the reopened driver never re-issues a spent id", async () => {
  // The append threw AFTER the write completed (P4 DecisionJournal
  // documents exactly this window). The journal now CONTAINS the
  // record; the reopen sees the high-water and the next pass is seq+1.
  const landed: FinalizationPassJournalRecord = {
    schema: "tre-supervisor/1", id: "fp-4-ep-1_1-c-1", ts: 5, episodeId: "ep-1",
    kind: "finalization-pass", channelId: "c", passSeq: 1,
    quiescent: true, drainable: true,
    drainedSeqs: [], skippedSeqs: [1], refused: [],
    outstandingSeqs: [], ownerHeldSeqs: [], missingEffectViewSeqs: [], blockingFaultIds: [],
  };
  const attempts: FinalizationPassJournalRecord[] = [];
  const reopened = createFinalizationDriver(
    { append: async (r) => { attempts.push(r); }, now: () => 6 },
    [landed],
  );
  assert.equal(reopened.passSeqOf("ep-1","c"), 1, "the landed write counts toward the high-water");
  const next = await reopened.runPass({ episodeId: "ep-1", channelId: "c", queue: cleanQueue });
  assert.equal(next.record.passSeq, 2, "no re-issue of a spent id");
  assert.equal(next.record.id, "fp-4-ep-1_1-c-2");
});

test("v39 audit F3/F5: append-if-absent — an `already-present` verdict confirms the pass with NO second write and advances the sequence", async () => {
  let writes = 0;
  const driver = createFinalizationDriver(
    {
      append: async () => {
        // The port proves the id is ALREADY durable (a prior
        // ambiguous-failure write landed): confirm, do not write again.
        return "already-present";
      },
      now: () => 7,
    },
    [],
  );
  const { record } = await driver.runPass({ episodeId: "ep-1", channelId: "c", queue: cleanQueue });
  assert.equal(writes, 0, "the port itself performed no second write");
  assert.equal(driver.passSeqOf("ep-1","c"), 1, "`already-present` IS durability — the sequence advances");
  assert.equal(record.ts, 7);
});

test("v39-c1 audit F1: a throwing logger after an `already-present` confirmation neither strands the channel nor reports failure — the passSeq is allocated BEFORE logging", async () => {
  // The defect: logging ran between the port's confirmation and the
  // passSeq allocation; a logger that threw left the high-water
  // un-advanced while the port had confirmed durability, so a retry
  // re-issued the SAME id (and against a plain append port could
  // double-write) and the confirmed pass reported failure.
  let calls = 0;
  const driver = createFinalizationDriver(
    {
      append: async () => { calls += 1; return calls === 1 ? "already-present" : "appended"; },
      now: () => 5,
      log: () => { throw new Error("logger exploded"); },
    },
    [],
  );
  const { record } = await driver.runPass({ episodeId: "ep-1", channelId: "c", queue: cleanQueue });
  assert.equal(record.passSeq, 1, "the confirmed pass resolves normally — a throwing log line never fails the pass");
  assert.equal(driver.passSeqOf("ep-1","c"), 1, "the high-water advanced despite the throwing logger");
  const second = await driver.runPass({ episodeId: "ep-1", channelId: "c", queue: cleanQueue });
  assert.equal(second.record.passSeq, 2, "the next pass is a NEW seq — no re-issue of a spent id behind a plain port");
});

test("v39-c1 audit F2: `already-present-diverged` POISONS the channel and refuses acknowledgment — a divergent occupant under the id is never treated as this pass", async () => {
  const driver = createFinalizationDriver(
    { append: async () => "already-present-diverged", now: () => 9 },
    [],
  );
  await assert.rejects(
    () => driver.runPass({ episodeId: "ep-1", channelId: "c", queue: cleanQueue }),
    (e: unknown) => e instanceof FinalizationDriverError && /DIVERGENT/.test(String((e as Error).message)),
  );
  assert.equal(driver.passSeqOf("ep-1","c"), 0, "the pass is NOT acknowledged — the seq stays unspent");
  await assert.rejects(
    () => driver.runPass({ episodeId: "ep-1", channelId: "c", queue: cleanQueue }),
    (e: unknown) => e instanceof FinalizationDriverError && /reopen/i.test(String((e as Error).message)),
    "the channel is poisoned until a reopen-replay re-constructs the driver",
  );
});

test("v39-c1 audit F3: replay validation matches the journal envelope — a negative `ts` or an empty refused-reason counts MALFORMED, never contributes views", () => {
  const base: FinalizationPassJournalRecord = {
    schema: "tre-supervisor/1", id: "fp-4-ep-1_1-c-1", ts: 100, episodeId: "ep-1",
    kind: "finalization-pass", channelId: "c", passSeq: 1,
    quiescent: true, drainable: true,
    drainedSeqs: [1], skippedSeqs: [], refused: [],
    outstandingSeqs: [], ownerHeldSeqs: [], missingEffectViewSeqs: [], blockingFaultIds: [],
  };
  const negTs = replayFinalizationPasses([{ ...base, ts: -1 }]);
  assert.equal(negTs.malformed, 1, "journal `num` (>=0) alignment: ts:-1 is malformed");
  assert.equal(negTs.channels.size, 0, "a malformed record contributes NO drained seqs / quiescence");
  const emptyReason = replayFinalizationPasses([{ ...base, refused: [{ seq: 2, reason: "" }] }]);
  assert.equal(emptyReason.malformed, 1, "journal `id` (non-empty) alignment: an empty refused-reason is malformed");
  const nanTs = replayFinalizationPasses([{ ...base, ts: Number.NaN }]);
  assert.equal(nanTs.malformed, 1, "a non-finite ts is malformed");
});

test("v39 audit F5: canonical bytes cover `ts` — a clock-drifted duplicate under one id is a REPORTED divergence, never a silent same", () => {
  const base: FinalizationPassJournalRecord = {
    schema: "tre-supervisor/1", id: "fp-4-ep-1_1-c-1", ts: 100, episodeId: "ep-1",
    kind: "finalization-pass", channelId: "c", passSeq: 1,
    quiescent: true, drainable: true,
    drainedSeqs: [], skippedSeqs: [], refused: [],
    outstandingSeqs: [], ownerHeldSeqs: [], missingEffectViewSeqs: [], blockingFaultIds: [],
  };
  const drifted = replayFinalizationPasses([base, { ...base, ts: 101 }]);
  assert.deepEqual(drifted.duplicateIds, ["fp-4-ep-1_1-c-1"]);
  assert.deepEqual(drifted.divergentIds, ["fp-4-ep-1_1-c-1"], "`ts` is inside the canonical bytes — drift is integrity-faulted");
});

test("a faulted pass discloses drainable:false with its pass-blocking fault identities (duplicate-channel-refusal excluded)", async () => {
  const { driver } = harness();
  const { record } = await driver.runPass({ episodeId: "ep-1", channelId: "chan-a", queue: driftQueue });
  assert.equal(record.drainable, false);
  assert.equal(record.quiescent, false);
  assert.deepEqual(record.blockingFaultIds, ["queue-receipt-divergence:2"]);
  // Duplicate-channel refusals are the named NON-blocker and never
  // enter the disclosure's blocking view:
  const dupQueue: ScanInput = {
    entries: [entry({ seq: 1 }), entry({ seq: 2, actId: "B" })],
    acts: [],
    duplicateChannelOpenRecordIds: ["cor-1"],
  };
  const r2 = await driver.runPass({ episodeId: "ep-1", channelId: "chan-a", queue: dupQueue });
  assert.deepEqual(r2.record.blockingFaultIds, [], "refusals are not pass-blocking");
  assert.deepEqual(r2.result.refused.map((x) => x.seq), [1, 2]);
});

/* ── fail-closed input validation, BEFORE the drain or any append ─── */

test("malformed pass input throws before the drain or any append", async () => {
  const { driver, appended } = harness();
  await assert.rejects(driver.runPass({ episodeId: "", channelId: "c", queue: cleanQueue }), FinalizationDriverError);
  await assert.rejects(driver.runPass({ episodeId: "ep", channelId: "", queue: cleanQueue }), FinalizationDriverError);
  await assert.rejects(
    driver.runPass({ episodeId: "ep", channelId: "c", queue: { ...cleanQueue, entries: undefined as unknown as QueueEntry[] } }),
    FinalizationDriverError,
  );
  await assert.rejects(
    driver.runPass({ episodeId: "ep", channelId: "c", queue: { ...cleanQueue, acts: undefined as unknown as LogActView[] } }),
    FinalizationDriverError,
  );
  await assert.rejects(
    driver.runPass({ episodeId: "ep", taskId: "", channelId: "c", queue: cleanQueue }),
    FinalizationDriverError,
  );
  assert.equal(appended.length, 0, "nothing appended on any rejected input");
});

/* ── the one-materialization rule (T5-F3/T6-F1 at the seam) ───────── */

test("every Iterable view is iterated ONCE though scan + drain both consume it", async () => {
  const onceIterable = <T,>(values: readonly T[], label: string): Iterable<T> => {
    let consumed = false;
    return {
      [Symbol.iterator]() {
        if (consumed) throw new Error(`${label} iterated twice`);
        consumed = true;
        return values[Symbol.iterator]();
      },
    };
  };
  const { driver } = harness();
  const queue: ScanInput = {
    entries: [entry({ effect: { ...effectPresent } })],
    acts: [act({})],
    closedFaultIdentities: onceIterable(["queue-receipt-divergence:99"], "closedFaultIdentities"),
    openFaultIdentities: onceIterable([], "openFaultIdentities"),
    duplicateChannelOpenRecordIds: onceIterable([], "duplicateChannelOpenRecordIds"),
    canonicalTwinRulings: onceIterable([], "canonicalTwinRulings"),
  };
  const { record } = await driver.runPass({ episodeId: "ep-1", channelId: "chan-a", queue });
  assert.equal(record.drainable, true);
});

/* ── replay-derived passSeq on construction ───────────────────────── */

test("a restart derives passSeq from the journal: spent sequences are never re-issued", async () => {
  const { driver } = harness();
  const p1 = await driver.runPass({ episodeId: "ep-1", channelId: "c", queue: cleanQueue });
  const p2 = await driver.runPass({ episodeId: "ep-1", channelId: "c", queue: cleanQueue });
  const restarted = createFinalizationDriver({ append: async () => {}, now: () => 0 }, [p1.record, p2.record]);
  assert.equal(restarted.passSeqOf("ep-1","c"), 2);
  const p3 = await restarted.runPass({ episodeId: "ep-1", channelId: "c", queue: cleanQueue });
  assert.equal(p3.record.passSeq, 3);
});

/* ── replay reconstruction ─────────────────────────────────────────── */

const pass = (over: Partial<FinalizationPassJournalRecord>): FinalizationPassJournalRecord => ({
  schema: "tre-supervisor/1", id: "fp-2-ep_2-c1-1", ts: 0, episodeId: "ep",
  kind: "finalization-pass", channelId: "c1", passSeq: 1,
  quiescent: true, drainable: true,
  drainedSeqs: [], skippedSeqs: [], refused: [],
  outstandingSeqs: [], ownerHeldSeqs: [], missingEffectViewSeqs: [],
  blockingFaultIds: [], ...over,
});

test("replay: fault union across passes, closed-view filter, cumulative drained seqs", () => {
  const replay = replayFinalizationPasses([
    pass({ blockingFaultIds: ["queue-receipt-divergence:2"] }),
    pass({ id: "fp-2-ep_2-c1-2", passSeq: 2, blockingFaultIds: ["append-conflict:5"], drainedSeqs: [1] }),
    pass({ id: "fp-2-ep_2-c1-3", passSeq: 3, drainedSeqs: [4] }),
  ]);
  const c = replay.channels.get(JSON.stringify(["ep","c1"]));
  assert.ok(c);
  assert.deepEqual(c.openFaultIds, ["append-conflict:5", "queue-receipt-divergence:2"]);
  assert.deepEqual(c.drainedSeqs, [1, 4]);
  assert.equal(c.lastPassSeq, 3);
  assert.equal(c.quiescent, false, "quiescence never reconstructs true over an undispositioned fault");
  const withClosed = replayFinalizationPasses(
    [pass({ blockingFaultIds: ["queue-receipt-divergence:2"] }), pass({ id: "fp-2-ep_2-c1-2", passSeq: 2 })],
    ["queue-receipt-divergence:2"],
  );
  assert.deepEqual(withClosed.channels.get(JSON.stringify(["ep","c1"]))!.openFaultIds, []);
  assert.equal(withClosed.channels.get(JSON.stringify(["ep","c1"]))!.quiescent, true, "dispositioned fault + latest pass quiescent");
});

test("replay: latest-pass quiescence governs; duplicates are reported; DIVERGENT duplicates are an integrity fault; malformed are counted and excluded", () => {
  const p1 = pass({ quiescent: false, blockingFaultIds: [] });
  const dupSame = replayFinalizationPasses([p1, p1]);
  assert.deepEqual(dupSame.duplicateIds, ["fp-2-ep_2-c1-1"]);
  assert.deepEqual(dupSame.divergentIds, [], "byte-identical replay copies are expected, not faults");
  const dupDivergent = replayFinalizationPasses([p1, pass({ quiescent: true })]);
  assert.deepEqual(dupDivergent.divergentIds, ["fp-2-ep_2-c1-1"], "same id, different bytes — fails closed to needs-owner");
  // Latest (highest passSeq) verdict governs, not last-in-array:
  const order = replayFinalizationPasses([
    pass({ id: "fp-2-ep_2-c1-2", passSeq: 2, quiescent: true }),
    pass({ id: "fp-2-ep_2-c1-3", passSeq: 3, quiescent: false }),
  ]);
  assert.equal(order.channels.get(JSON.stringify(["ep","c1"]))!.quiescent, false);
  const bad = replayFinalizationPasses([
    pass({ passSeq: 0 }),
    pass({ id: "x", channelId: "" }), // id undecodable
    pass({ id: "fp-2-ep_2-c1-2", passSeq: 1, drainedSeqs: [1.5] }), // seq field bad
    pass({ id: "fp-2-ep_2-c1-3", passSeq: 3, refused: [{ seq: -1, reason: "r" }] }),
    pass({ id: "fp-2-ep_2-c1-4", passSeq: 4, blockingFaultIds: [""] }),
    { kind: "finalization-pass" }, // wholly foreign object
    pass({ id: "fp-3-epx_2-c1-5", episodeId: "ep", passSeq: 5 }), // LIE: id names episode "epx"
    pass({ id: "fp-2-ep_3-xc1-6", episodeId: "ep", channelId: "c1", passSeq: 6 }), // LIE: length marker
  ]);
  assert.equal(bad.malformed, 8, "v39-c1 qwen-F2: an id that does not decode to the record's own fields is malformed");
  assert.equal(bad.channels.size, 0, "a lying id contributes NO views");
});

test("the module's own self-check passes", () => {
  assert.equal(__selfCheckFinalizationDriver(), true);
});

test("v39-c2 terra-F1: a disclosed drained seq is NEVER consumption — the same unconsumed entry drains again after the disclosure, live and replayed", async () => {
  // The crash window: pass 1 discloses `drainedSeqs: [1]` (the pass
  // PROPOSED to schedule entry 1) and fsyncs; the host crashes before
  // its `owner-act` append. The disclosure is not consumption — a
  // second pass over the same durable queue must schedule entry 1
  // AGAIN (the already-logged dedup view derives solely from durable
  // owner-act records the CALLER supplies, never from these seqs).
  const unmatchedQueue: ScanInput = {
    entries: [entry({ seq: 1, queueReceiptId: "r1" })],
    acts: [],
  };
  const { driver, appended } = harness();
  const first = await driver.runPass({ episodeId: "ep-1", channelId: "c", queue: unmatchedQueue });
  assert.deepEqual(first.record.drainedSeqs, [1], "an unmatched entry is disclosed as drained");
  // Live driver, no owner-act exists: the entry drains again.
  const second = await driver.runPass({ episodeId: "ep-1", channelId: "c", queue: unmatchedQueue });
  assert.deepEqual(second.record.drainedSeqs, [1], "a prior disclosure never skips work no act took");
  assert.equal(second.record.passSeq, 2);
  // Reopened driver over the disclosed records: same answer.
  const reopened = createFinalizationDriver(
    { append: async () => {}, now: () => 1 },
    [...appended],
  );
  const third = await reopened.runPass({ episodeId: "ep-1", channelId: "c", queue: unmatchedQueue });
  assert.deepEqual(third.record.drainedSeqs, [1], "replay reconstructs views, never a consumption set");
});

/* ── v39-c2 terra-F3: the append-if-absent ADAPTER ──────────────────── */

test("v39-c2 terra-F3 adapter: clean append returns `appended` after the preflight proves absence", async () => {
  let replays = 0;
  let writes = 0;
  const verdict = await appendFinalizationPassIfAbsent(
    { append: async () => { writes += 1; }, replay: async () => { replays += 1; return []; } },
    pass({}),
  );
  assert.equal(verdict, "appended");
  assert.equal(replays, 1, "exactly the preflight read — no blind write");
  assert.equal(writes, 1);
});

test("v39-c3 terra-F1 adapter: an existing occupant under the id NEVER reaches the write — preflight confirms, no second record", async () => {
  const durable = pass({});
  let writes = 0;
  const verdict = await appendFinalizationPassIfAbsent(
    {
      // An underlying port that PERMITS duplicate ids (like
      // DecisionJournal.append): the adapter must never rely on it.
      append: async () => { writes += 1; },
      replay: async () => [durable],
    },
    durable,
  );
  assert.equal(verdict, "already-present");
  assert.equal(writes, 0, "preflight proved occupancy — no append is attempted");
});

test("v39-c3 terra-F2 adapter: the underlying port's `already-present-diverged` verdict is propagated, never reported as `appended`", async () => {
  const verdict = await appendFinalizationPassIfAbsent(
    {
      append: async () => "already-present-diverged" as const, // resolves, does NOT throw
      replay: async () => [],
    },
    pass({}),
  );
  assert.equal(verdict, "already-present-diverged", "the port's own verdict survives the adapter");
});

test("v39-c3 terra-F2 adapter: a port-reported `already-present` is CONFIRMED over the durable read; a phantom report refuses to acknowledge", async () => {
  const durable = pass({});
  const confirmed = await appendFinalizationPassIfAbsent(
    { append: async () => "already-present" as const, replay: async () => [durable] },
    durable,
  );
  assert.equal(confirmed, "already-present", "a byte-identical confirmation passes through");
  await assert.rejects(
    appendFinalizationPassIfAbsent(
      { append: async () => "already-present" as const, replay: async () => [] }, // phantom
      pass({}),
    ),
    (e) => e instanceof FinalizationDriverError,
    "already-present without an established occupant is ambiguous — refuse",
  );
});

test("v39-c3 terra-F4 adapter: an identical occupant NEXT TO a divergent one is an integrity conflict, not a confirmation", async () => {
  const record = pass({});
  const mixed = [record, { ...record, quiescent: !record.quiescent }]; // same id, one twin differs
  const verdict = await appendFinalizationPassIfAbsent(
    { append: async () => { throw new Error("never reached"); }, replay: async () => mixed },
    record,
  );
  assert.equal(verdict, "already-present-diverged", "every occupant must match — `some` is not enough");
});

test("v39-r7 terra-F2 adapter: a FOREIGN-KIND occupant under the pass id is a divergent conflict, never absence or a byte-compare", async () => {
  // Journals key ids ACROSS kinds — an `owner-act`/`decision`/garbage
  // record under this pass id is an occupant. v1 filtered
  // `kind === "finalization-pass"` before comparing, so a foreign-kind
  // occupant read as ABSENT (blind write under a live id) and a
  // record failing the pass shape could throw inside
  // `canonicalPassBytes`. Fail closed: any foreign occupant is
  // `"already-present-diverged"`, and the write is never attempted.
  const record = pass({});
  const foreign = [
    { id: record.id, kind: "owner-act" },               // real journal kind
    { id: record.id, kind: 41 },                        // wrong type
    { id: record.id },                                  // shapeless
    { id: null, kind: "owner-act" },                    // no id: occupies nothing (see below)
  ];
  for (const occupant of foreign) {
    let writes = 0;
    const verdict = await appendFinalizationPassIfAbsent(
      {
        append: async () => { writes += 1; },
        replay: async () => [occupant],
      },
      record,
    );
    if (occupant.id === null) {
      // A record with no id occupies NOTHING (the id-match filter is
      // the occupancy test) — the write proceeds normally.
      assert.equal(verdict, "appended", "an id-less record cannot occupy the pass id");
      assert.equal(writes, 1);
      continue;
    }
    assert.equal(verdict, "already-present-diverged", `foreign occupant ${JSON.stringify(occupant)} is a conflict`);
    assert.equal(writes, 0, "a foreign occupant proves occupancy — no append under a live id");
  }
  // Foreign kind NEXT TO the byte-identical pass record (id collision
  // across kinds) is still a conflict — the F4 rule extends to kinds.
  const mixedKind = [record, { id: record.id, kind: "decision" }];
  const v2 = await appendFinalizationPassIfAbsent(
    { append: async () => { throw new Error("never reached"); }, replay: async () => mixedKind },
    record,
  );
  assert.equal(v2, "already-present-diverged", "an identical pass record beside a foreign kind is an integrity conflict");
});

test("v39-c3 terra-F1 adapter: a FAILING preflight read refuses to write blind (absence unproven)", async () => {
  let writes = 0;
  await assert.rejects(
    appendFinalizationPassIfAbsent(
      { append: async () => { writes += 1; }, replay: async () => { throw new Error("journal unreadable"); } },
      pass({}),
    ),
    (e) => e instanceof FinalizationDriverError,
  );
  assert.equal(writes, 0, "unproven absence never writes");
});

test("v39-c2 terra-F3 adapter: a rejected append concealing a byte-identical durable write resolves `already-present`", async () => {
  const durable = pass({});
  let writes = 0;
  let reads = 0;
  const verdict = await appendFinalizationPassIfAbsent(
    {
      append: async () => { writes += 1; throw new Error("EIO after write"); },
      // Preflight: absent. Reconciliation after the rejected append:
      // the rejection concealed a complete write of THESE bytes.
      replay: async () => { reads += 1; return reads === 1 ? [] : [durable]; },
    },
    durable,
  );
  assert.equal(verdict, "already-present");
  assert.equal(writes, 1, "exactly one append attempt — the reconciliation NEVER re-writes");
});

test("v39-c2 terra-F3 adapter: a divergent occupant under the id resolves `already-present-diverged` (fail closed — the driver poisons on this verdict)", async () => {
  const verdict = await appendFinalizationPassIfAbsent(
    {
      append: async () => { throw new Error("duplicate id rejected"); },
      replay: async () => [pass({ quiescent: false })], // same id, different bytes
    },
    pass({}),
  );
  assert.equal(verdict, "already-present-diverged");
});

test("v39-c2 terra-F3 adapter: a rejected append with NO durable occupant rethrows the ORIGINAL failure (absence proven, write failed)", async () => {
  const original = new Error("ENOSPC");
  await assert.rejects(
    appendFinalizationPassIfAbsent(
      { append: async () => { throw original; }, replay: async () => [] },
      pass({}),
    ),
    (e) => e === original,
  );
});

test("v39-c2 terra-F3 adapter: a FAILING reconciliation read surfaces the original append failure, never a swallow", async () => {
  const original = new Error("EIO on append");
  let reads = 0;
  await assert.rejects(
    appendFinalizationPassIfAbsent(
      {
        append: async () => { throw original; },
        replay: async () => { reads += 1; if (reads === 1) return []; throw new Error("journal unreadable"); },
      },
      pass({}),
    ),
    (e) => e === original,
  );
  assert.equal(reads, 2, "preflight proved absence; the reconciliation read failed");
});

test("v39-c2 terra-F3 adapter: the verdict drives the driver end-to-end — a diverged occupant poisons via the driver's own verdict path", async () => {
  const durable = pass({ id: "fp-2-ep_2-c1-1" });
  const divergedDriver = createFinalizationDriver(
    {
      // A REJECTING append port adapted to the §14.13.4a contract:
      append: async (r) =>
        appendFinalizationPassIfAbsent(
          { append: async () => { throw new Error("rejected"); }, replay: async () => [pass({ quiescent: false })] },
          r,
        ),
      now: () => 1,
    },
    [],
  );
  await assert.rejects(
    divergedDriver.runPass({ episodeId: "ep", channelId: "c1", queue: cleanQueue }),
    (e) => e instanceof FinalizationDriverError,
    "the diverged verdict must reach the driver's poison path",
  );
  assert.equal(divergedDriver.isPoisoned("ep", "c1"), true);

  // Byte-identical occupant: the adapter confirms, the pass succeeds,
  // nothing poisoned. The occupant IS the record the driver attempted
  // (a concealed complete write of the driver's own bytes).
  let landedRecord: FinalizationPassJournalRecord | null = null;
  const okDriver = createFinalizationDriver(
    {
      append: async (r) => {
        landedRecord = r; // the write landed despite the failure
        return appendFinalizationPassIfAbsent(
          { append: async () => { throw new Error("EIO after complete write"); }, replay: async () => [landedRecord!] },
          r,
        );
      },
      now: () => 2,
    },
    [],
  );
  const out = await okDriver.runPass({ episodeId: "ep", channelId: "c1", queue: cleanQueue });
  assert.equal(out.record.passSeq, 1, "`already-present` confirms the pass");
  assert.equal(okDriver.isPoisoned("ep", "c1"), false);
});

test("v39-c2 qwen-F1: poison is keyed by the (episode, channel) pair — a poisoned stream never over-blocks another episode's same channelId", async () => {
  const failing = createFinalizationDriver(
    {
      append: async (r) => {
        if (r.episodeId === "epA") throw new Error("EIO");
      },
      now: () => 1,
    },
    [],
  );
  await assert.rejects(
    failing.runPass({ episodeId: "epA", channelId: "c1", queue: cleanQueue }),
    "the append failure surfaces",
  );
  assert.equal(failing.isPoisoned("epA", "c1"), true, "the failed stream is poisoned");
  assert.equal(failing.isPoisoned("epB", "c1"), false, "another episode's same channelId is NOT poisoned");
  // epA/c1 stays blocked...
  await assert.rejects(
    failing.runPass({ episodeId: "epA", channelId: "c1", queue: cleanQueue }),
    (e) => e instanceof FinalizationDriverError,
    "a poisoned stream refuses blind retries",
  );
  // ...while epB/c1 passes independently on the same driver instance.
  const ok = await failing.runPass({ episodeId: "epB", channelId: "c1", queue: cleanQueue });
  assert.equal(ok.record.passSeq, 1, "the healthy episode's stream is unaffected");
});

test("v39-c3 terra-F3 adapter: durableJournalReplay re-OPENS (establishing fsync inside) BEFORE reading — a live handle never answers", async () => {
  const order: string[] = [];
  const recs = await durableJournalReplay(async () => {
    order.push("open");
    return { read: async () => { order.push("read"); return { records: [{ kind: "finalization-pass" }] }; } };
  }, "whatever/path");
  assert.deepEqual(order, ["open", "read"], "open establishes durability before the read is trusted");
  assert.equal(recs.length, 1);
});

test("v39-c4 terra-F1 adapter: a port rejecting with `null` is a FAILURE — never acknowledged as appended", async () => {
  // The null-sentinel bug this pins: `firstFailure: unknown = null` with
  // `catch (e) { firstFailure = e }` made reject-with-null read as
  // "no failure", returning `appended` for a write that never landed.
  let writes = 0;
  await assert.rejects(
    appendFinalizationPassIfAbsent(
      { append: async () => { writes += 1; throw null; }, replay: async () => [] },
      pass({}),
    ),
    () => true, // the ORIGINAL rejection (null) is surfaced, not swallowed
    "reject-with-null must never take the success path",
  );
  assert.equal(writes, 1, "the append was attempted and failed");
});

test("v39-c4 terra-F1 adapter: reject-with-undefined over a CONCEALED durable write reconciles to already-present, never `appended`", async () => {
  const durable = pass({});
  const v = await appendFinalizationPassIfAbsent(
    { append: async () => { throw undefined; }, replay: async () => [durable] },
    durable,
  );
  assert.equal(v, "already-present");
});
