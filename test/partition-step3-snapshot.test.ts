/**
 * G5 step 3 (second half) — GR-j vectors for `src/partition/snapshot.ts`
 * (docs/11-orchestrator-schema.md §14.14.5; vector names verbatim from
 * docs/audits/g5-implementation-mapping.md row j). Every fixture names
 * the clause it establishes (mapping cycle-1 finding 9).
 *
 * Coverage of row j: membership-is-filing-not-receipt; late filings
 * join the next wave via the positional fence; the c3 two-cycle-budget
 * counterexample; recompute over computedOverRecordId-only; the
 * C1-F1/C2-F2 append-atomicity vector (the naive read-then-append
 * contrast is shown to DIVERGE — a before/after-only assertion would
 * be vacuous and is not this vector); closures never re-partition an
 * admitted wave; log-then-act dispatch refusal; safety precedence
 * (deferral moves work, never obligations).
 */
import test from "node:test";
import assert from "node:assert/strict";
import type { PartitionRecord } from "../src/findings/records.js";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { S5Log, S5LockBusyError } from "../src/findings/s5log.js";
import { digestOf } from "../src/partition/canon.js";
import {
  buildPartitionRecord,
  partitionDigestOf,
  computeMembership,
  prefixUpTo,
  appendWaveStart,
  recomputeForReplay,
  findDuplicateRecordId,
  closedWireShapeErrors,
  validatePartitionRecord,
  checkDispatchSnapshotBinding,
  isClosedUpdateTo,
  WaveStartAnchorError,
  WaveStartArgsError,
  type PrefixRecord,
  type ReplayCheck,
} from "../src/partition/snapshot.js";

/* ============================ fixtures ============================= */

/** Minimal audit-finding view (only the fields membership reads). */
const filed = (id: string, route: "code-fix" | "human-review" = "code-fix", scopeRefs: string[] = ["src/a.ts"], affectedNorm: { doc: string; anchor: string } | null = null): PrefixRecord => ({
  kind: "audit-finding",
  id,
  ts: 0,
  episodeId: "ep-1",
  route,
  scopeRefs,
  affectedNorm,
});

const closedUpd = (id: string, findingId: string, to = "accepted-fix"): PrefixRecord => ({
  kind: "audit-finding-update",
  id,
  ts: 0,
  episodeId: "ep-1",
  findingId,
  to,
});

const waveArgs = (over: Partial<{ id: string; cycle: number; baseCommit: string; computedOver: string; ts: number }> = {}) => ({
  episodeId: "ep-1",
  cycle: over.cycle ?? 1,
  baseCommit: over.baseCommit ?? "abc123",
  id: over.id ?? "part-1",
  ts: over.ts ?? 1_700_000_000_000,
});

/* =================== membership: filing, not receipt ================ */

// §14.14.5 v6 c4-M13 (mapping gr-j-membership-is-filing-not-receipt):
// the open set is built from FILED audit-finding records; receipt
// kinds are never inputs — the membership builder has no
// receipt-shaped input at all, so a receipted-but-unfiled submission
// is absent BY CONSTRUCTION.
test("gr-j-membership-is-filing-not-receipt: deferral/receipt records never grant membership; filed findings do", () => {
  const log: PrefixRecord[] = [
    { kind: "submission-receipt", id: "rcpt-1", ts: 0, episodeId: "ep-1" },
    { kind: "submission-deferral", id: "defer-1", ts: 0, episodeId: "ep-1" },
    filed("f1"),
  ];
  const m = computeMembership(log);
  assert.deepEqual(m.memberIds, ["f1"], "only the FILED finding is a member; the receipt/deferral kinds contributed nothing");
  assert.deepEqual(m.excluded, []);
});

// §14.14.5: "Open" = route code-fix and not closed. human-review
// filings are data (excluded, routine), never an error.
test("gr-j-open-set: human-review excluded, all five closures excluded, malformed excluded fail-closed", () => {
  for (const to of ["accepted-fix", "rejected-refuted", "rejected-duplicate", "closed-residual", "superseded"]) {
    assert.ok(isClosedUpdateTo(to), `${to} is a closure`);
  }
  assert.ok(!isClosedUpdateTo("acknowledged"), "a non-closure update-to does not close");

  const log: PrefixRecord[] = [
    filed("f-hr", "human-review"),
    filed("f-closed"),
    closedUpd("u1", "f-closed", "superseded"),
    filed("f-open"),
    { kind: "audit-finding", id: "f-bad-scope", ts: 0, episodeId: "ep-1", route: "code-fix", scopeRefs: undefined as unknown as string[] },
    { kind: "audit-finding", id: "f-bad-norm", ts: 0, episodeId: "ep-1", route: "code-fix", scopeRefs: ["x"], affectedNorm: { doc: "d" } as unknown as null },
  ];
  const m = computeMembership(log);
  assert.deepEqual(m.memberIds, ["f-open"]);
  assert.deepEqual(
    m.excluded.map((e) => [e.id, e.reason]),
    [
      ["f-hr", "route-not-code-fix"],
      ["f-closed", "closed"],
    ],
  );
  // F5 (audit cycle-1): malformed open code-fix filings are NOT
  // silent exclusions — they land on `malformed` and refuse the
  // snapshot (see the gr-j-malformed-integrity test below).
  assert.deepEqual(
    m.malformed.map((e) => [e.id, e.reason]),
    [
      ["f-bad-scope", "invalid-scope-refs"],
      ["f-bad-norm", "invalid-affected-norm"],
    ],
  );
  assert.throws(
    () => buildPartitionRecord(waveArgs({ id: "p-mal" }), log, "f-bad-norm"),
    WaveStartArgsError,
    "a malformed open filing refuses the whole wave-start — obligations are never silently dropped",
  );
});

// §14.10.1 transport posture: duplicate filings of one id collapse to
// the FIRST filing position (redelivered lines never re-order intake).
test("gr-j-duplicate-filing-collapses-first-position", () => {
  const log: PrefixRecord[] = [filed("f1"), filed("f2"), filed("f1", "code-fix", ["src/z.ts"])];
  assert.deepEqual(computeMembership(log).memberIds, ["f1", "f2"]);
});

/* ================= the positional fence (v5 c3-B3) ================= */

// §14.14.5 v5: the fence is the append position — membership is over
// exactly the prefix through `computedOverRecordId` (mapping
// gr-j-recompute-over-computedOverRecordId-only: records after the
// anchor are invisible to this snapshot).
test("gr-j-recompute-over-computedOverRecordId-only: records after the anchor are invisible", () => {
  const log: PrefixRecord[] = [filed("f1"), filed("f2"), filed("f3")];
  const { record, membership } = buildPartitionRecord(waveArgs({ id: "p-anchored" }), log, "f2");
  assert.equal(record.computedOverRecordId, "f2");
  assert.deepEqual(membership.memberIds, ["f1", "f2"], "f3 filed after the anchor is not a member");
  assert.deepEqual(record.groups[0]!.members, ["f1", "f2"]);

  // gr-j-late-filing-next-wave: f3 joins the NEXT wave — wave 2's
  // anchor is its own append position (the log tail), after f3.
  const w2 = buildPartitionRecord(waveArgs({ id: "p-2", cycle: 2 }), log, "f3");
  assert.deepEqual(w2.membership.memberIds, ["f1", "f2", "f3"]);
});

// The c3 counterexample (mapping gr-j-two-cycle-budget-dispatches-
// filed): auditor filings land AFTER wave-1's snapshot line; wave-2's
// append position is after every filing, so both are members — the
// two-cycle budget cannot strand a filed finding.
test("gr-j-two-cycle-budget-dispatches-filed: filings after wave 1 all join wave 2", () => {
  const log: PrefixRecord[] = [filed("gate-0")];
  const w1 = buildPartitionRecord(waveArgs({ id: "p-1" }), log, "gate-0");
  // wave 1 dispatches… auditors file two more findings meanwhile:
  log.push(filed("a-1"), filed("a-2"));
  const w2 = buildPartitionRecord(waveArgs({ id: "p-2", cycle: 2 }), log, "a-2");
  assert.deepEqual(w1.membership.memberIds, ["gate-0"]);
  assert.deepEqual(w2.membership.memberIds, ["gate-0", "a-1", "a-2"]);
});

test("fence: a missing anchor is refused (nothing can be built over an unknown line)", () => {
  const log: PrefixRecord[] = [filed("f1")];
  assert.throws(() => buildPartitionRecord(waveArgs(), log, "ghost"), WaveStartAnchorError);
  assert.equal(prefixUpTo(log, "f1").ok, true);
});

test("args: bad envelope args are refused before any work", () => {
  const log: PrefixRecord[] = [filed("f1")];
  assert.throws(() => buildPartitionRecord({ ...waveArgs(), cycle: -1 }, log, "f1"), WaveStartArgsError);
  assert.throws(() => buildPartitionRecord({ ...waveArgs(), baseCommit: "" }, log, "f1"), WaveStartArgsError);
  assert.throws(() => buildPartitionRecord({ ...waveArgs(), id: "" }, log, "f1"), WaveStartArgsError);
});

/* ============ closures never re-partition an admitted wave ========== */

// §14.14.5: later closures never re-partition an admitted wave —
// the snapshot is NEVER rewritten: recompute over its own anchor
// re-derives the ORIGINAL groups even after closure lines land, and
// the next wave simply omits the closed finding.
test("gr-j-closures-dont-repartition: recompute over the anchor survives later closures", () => {
  const log: PrefixRecord[] = [filed("f1"), filed("f2")];
  const { record } = buildPartitionRecord(waveArgs(), log, "f2");
  log.push(record); // F2: the snapshot stands in the log right after its anchor
  // wave admitted; f1 gets closed afterwards:
  log.push(closedUpd("u1", "f1"));
  const replay = recomputeForReplay(record, log);
  assert.equal(replay.ok, true, "the recorded snapshot re-derives EXACTLY over its anchor despite the later closure");
  assert.deepEqual(replay.derivedGroups![0]!.members, ["f1", "f2"]);

  const w2 = buildPartitionRecord(waveArgs({ id: "p-2", cycle: 2 }), log, "u1");
  assert.deepEqual(w2.membership.memberIds, ["f2"], "the NEXT wave omits the closed finding");
});

/* ===================== safety precedence (v6) ======================= */

// §14.14.5 v6: deferral moves WORK, never obligations —
// submission-deferral records are not consulted by membership; a
// durably filed finding is a member regardless of any deferral of its
// submission (mapping gr-j-safety-precedence-deferral-keeps-holder).
test("gr-j-safety-precedence-deferral-keeps-holder: deferring the submission does not defer the obligation", () => {
  const log: PrefixRecord[] = [
    filed("f-held-obligation"),
    { kind: "submission-deferral", id: "defer-1", ts: 0, episodeId: "ep-1" },
  ];
  const { membership } = buildPartitionRecord(waveArgs(), log, "defer-1");
  assert.deepEqual(membership.memberIds, ["f-held-obligation"]);
});

/* =============== atomic compute-and-append (C1-F1/C2-F2) ============ */

async function freshLogPath(name: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), `snapshot-${name}-`));
  return path.join(dir, "s5.jsonl");
}

const S5Rec = { id: "", kind: "" }; // type anchor only
void S5Rec;

// Mapping gr-j-membership-append-atomic (C1-F1, hardened C2-F2): the
// vector injects a filing BETWEEN an unlocked read and the append
// (the prohibited pattern) and shows the NAIVE read-then-append
// admits a snapshot whose membership excludes a filing the log
// already ordered before its line — the test FAILS for
// read-then-append (divergence demonstrated), PASSES for appendUnit
// (the rival is refused INSIDE the locked section; everything the
// log ordered before the snapshot's line is a member). A
// before/after-only assertion is vacuous and is NOT this vector.
test("gr-j-membership-append-atomic: naive read-then-append diverges; appendUnit cannot", async () => {
  /* ---- the prohibited pattern, run for real to show its crime ---- */
  const naiveLog = new S5Log<PrefixRecord>({ path: await freshLogPath("naive") });
  naiveLog.append(filed("f1"));
  const staleRead = naiveLog.replay().records; // read… lock RELEASED
  // …rival filing lands…
  naiveLog.append(filed("f2"));
  // …append computed over the STALE read:
  const naive = buildPartitionRecord(waveArgs({ id: "p-naive" }), staleRead, "f1");
  naiveLog.append(naive.record as unknown as PrefixRecord);
  const after = naiveLog.replay().records;
  const iF2 = after.findIndex((r) => r.id === "f2");
  const iSnap = after.findIndex((r) => r.id === "p-naive");
  assert.ok(iF2 !== -1 && iSnap !== -1 && iF2 < iSnap, "the log ordered f2 BEFORE the snapshot's own line");
  assert.ok(
    !naive.record.groups.flatMap((g) => g.members).includes("f2"),
    "THE BUG the contract forbids: membership excludes a filing the log already ordered before the snapshot line",
  );

  /* ---- the shipped pattern: ONE appendUnit over the LOCKED prefix ---- */
  const p = await freshLogPath("atomic");
  const log = new S5Log<PrefixRecord>({ path: p });
  log.append(filed("f1"));
  // A filing the log orders before the snapshot EXISTS and must be a
  // member (the lock tail covers it):
  log.append(filed("f2"));
  const rival = new S5Log<PrefixRecord>({ path: p, lockWaitMs: 1 });
  let busySeen = false;
  const seam = {
    appendUnit: (make: (prefix: { readonly records: readonly PrefixRecord[] }) => readonly PrefixRecord[]) =>
      log.appendUnit((locked) => {
        // INSIDE the locked section, at the exact moment between the
        // compute's read and the append, attempt the rival filing:
        try {
          rival.append(filed("f-slip-in"));
        } catch (e) {
          if (e instanceof S5LockBusyError) busySeen = true;
          else throw e;
        }
        return make(locked);
      }),
  };
  const res = appendWaveStart(seam, waveArgs({ id: "p-atomic" }));
  assert.equal(busySeen, true, "a filing cannot slip between the compute and the append — the rival met the lock");
  assert.equal(res.unit.status, "acked");
  assert.ok(res.record.groups.flatMap((g) => g.members).includes("f2"), "everything ordered before the line is a member");
  assert.ok(!res.record.groups.flatMap((g) => g.members).includes("f-slip-in"), "the refused rival filing is not in the log");
  assert.deepEqual(res.record.computedOverRecordId, "f2", "the fence is the lock tail");
  assert.equal(recomputeForReplay(res.record, log.replay().records).ok, true);
});

test("wave-start on an empty log: no anchor, nothing appended", async () => {
  const log = new S5Log<PrefixRecord>({ path: await freshLogPath("empty") });
  assert.throws(() => appendWaveStart(log, waveArgs()), WaveStartAnchorError);
  assert.deepEqual(log.replay().records, [], "the refused wave-start left the log untouched");
});

// F1 fix (audit cycle-1): the digest is computed INSIDE the locked
// make() BEFORE the record is handed to append. A value that passes
// every arg screen but is unrepresentable in tre-canonical-json/1
// (ts: 1e-7 stringifies with an exponent) used to be DURABLY APPENDED
// and only then blow up the digest — caller saw an exception after
// the partition stood in the log, and a same-id retry hit
// S5ReplayIntegrityError. Now: refusal, nothing written.
test("f1-digest-before-append: an unrepresentable ts never leaves a durable half-record", async () => {
  const log = new S5Log<PrefixRecord>({ path: await freshLogPath("f1") });
  log.append(filed("f1"));
  assert.throws(
    () => appendWaveStart(log, waveArgs({ id: "p-exp", ts: 1e-7 })),
    WaveStartArgsError,
    "ts 1e-7 is screened before any append",
  );
  assert.equal(log.replay().records.filter((r) => r.kind === "partition").length, 0, "NOTHING durable after the refused wave-start");
  assert.throws(() => appendWaveStart(log, waveArgs({ id: "p-big", ts: 1e21 })), WaveStartArgsError);
  assert.throws(() => appendWaveStart(log, waveArgs({ id: "p-frac7", ts: 0.1234567 })), WaveStartArgsError);
  // A screened ts digests fine and appends (no false refusal):
  const ok = appendWaveStart(log, waveArgs({ id: "p-ok" }));
  assert.equal(ok.unit.status, "acked");
  assert.equal(log.replay().records.filter((r) => r.kind === "partition").length, 1);
  // The pre-append digest equals the post-append recomputation (the
  // returned digest is what stands in the log):
  const reread = log.replay().records.find((r) => r.kind === "partition");
  assert.equal(ok.digest, partitionDigestOf(reread as never));
});

test("f6-validator-never-throws: malformed group shapes return {ok:false, errors}, never a TypeError", () => {
  const { record } = buildPartitionRecord(waveArgs(), [filed("f1")], "f1");
  const cases: unknown[] = [
    { ...record, groups: [{ members: 4, scope: ["src/"] }] }, // was: "4 is not iterable"
    { ...record, groups: [null] },                              // was: TypeError on null
    { ...record, groups: [{ members: ["f1"], scope: null }] },
    { ...record, groups: "nope" },
    { ...record, groups: [undefined] },
    { ...record, groups: [{ members: ["f1", 7], scope: ["*"] }] },
  ];
  for (const c of cases) {
    let v: { ok: boolean; errors: string[] };
    assert.doesNotThrow(() => { v = validatePartitionRecord(c as never); }, `must not throw on ${JSON.stringify(c)}`);
    assert.equal(v!.ok, false, `must refuse ${JSON.stringify(c)}`);
    assert.ok(v!.errors.length > 0);
  }
});

test("replay redelivery: the byte-identical snapshot re-files (nothing written); a divergent copy is integrity-refused", async () => {
  const log = new S5Log<PrefixRecord>({ path: await freshLogPath("refiled") });
  log.append(filed("f1"));
  const first = appendWaveStart(log, waveArgs({ id: "p-1" }));
  assert.equal(first.unit.status, "acked");
  // transport redelivery of the SAME bytes (crash-retry of the acked
  // unit): NDR-r case (b) — refiled, nothing written.
  const again = log.appendUnit(() => [first.record as unknown as PrefixRecord]);
  assert.equal(again.status, "refiled-only", "byte-identical snapshot: transport redelivery, one copy stands");
  assert.equal(log.replay().records.filter((r) => r.kind === "partition").length, 1);
});

/* ===================== replay determinism (GR-j.5) ================== */

test("gr-j.5 recomputeForReplay: groups re-derive exactly; a tampered record is detected", () => {
  const log: PrefixRecord[] = [
    filed("f1", "code-fix", ["src/"]),
    filed("f2", "code-fix", ["src/x.ts"]),
    filed("f3", "code-fix", ["docs/"]),
  ];
  const { record } = buildPartitionRecord(waveArgs(), log, "f3");
  assert.equal(record.groups.length, 2, "src/ + src/x.ts join; docs/ separate");
  assert.deepEqual(
    recomputeForReplay(record, log, { requirePredecessor: false }).derivedGroups,
    record.groups,
    "detached re-derivation over the anchor",
  );

  const tampered = { ...record, groups: [{ members: ["f1", "f2", "f3"], scope: ["*"] }] };
  const bad = recomputeForReplay(tampered, log, { requirePredecessor: false });
  assert.equal(bad.ok, false);
  assert.equal(bad.digestMatches, false);
});

// F2 fix (audit cycle-1): the positional fence is verified on replay.
// A stale anchor that skips filings physically preceding the snapshot
// fails even when the groups re-derive over the named prefix.
test("f2-positional-fence: replay refuses a partition whose predecessor is not its anchor", () => {
  // [f1, f2, partition(anchor=f1, members=[f1])] — f2 was filed
  // before the partition line but the anchor skipped it.
  const stale = buildPartitionRecord(waveArgs({ id: "p-stale" }), [filed("f1"), filed("f2")], "f1").record;
  const log: PrefixRecord[] = [filed("f1"), filed("f2"), stale];
  const r = recomputeForReplay(stale, log);
  assert.equal(r.ok, false, "the stale-anchor partition is refused");
  assert.match(r.errors.join(" "), /positional fence/);
  // …while the same record re-derives fine in detached mode:
  assert.equal(recomputeForReplay(stale, log, { requirePredecessor: false }).ok, true);

  // The fence is position, not membership: a partition IMMEDIATELY
  // after its anchor passes even when later lines exist.
  const okLog: PrefixRecord[] = [filed("f1"), filed("f2")];
  const good = buildPartitionRecord(waveArgs({ id: "p-good" }), okLog, "f2").record;
  okLog.push(good, filed("f3"));
  assert.equal(recomputeForReplay(good, okLog).ok, true);
});

test("f2-positional-fence: a partition absent from the log is refused (positional mode)", () => {
  const { record } = buildPartitionRecord(waveArgs(), [filed("f1")], "f1");
  const r = recomputeForReplay(record, []);
  assert.equal(r.ok, false);
  assert.equal(r.derivedGroups, null);
  assert.match(r.errors.join(" "), /does not stand in the replayed log/);
});

/* ===================== digest: the record, not a field ============== */

test("partitionDigest is the digest OF the record (canon.ts digestOf), not a field of it", () => {
  const { record } = buildPartitionRecord(waveArgs(), [filed("f1")], "f1");
  assert.ok(!("partitionDigest" in record), "no partitionDigest field on the snapshot itself (mapping: two records, two fields)");
  const d = partitionDigestOf(record);
  assert.match(d, /^[0-9a-f]{64}$/);
  assert.equal(d, digestOf(record));
  // determinism: an equal record built fresh digests identically
  const again = buildPartitionRecord(waveArgs(), [filed("f1")], "f1").record;
  assert.equal(partitionDigestOf(again), d);
  // a different fence digests differently
  const other = buildPartitionRecord(waveArgs(), [filed("f1"), filed("f2")], "f2").record;
  assert.notEqual(partitionDigestOf(other), d);
});

/* ============ log-then-act: dispatch binding (§14.14.5) ============= */

test("gr-j-no-snapshot-dispatch-refused: log-then-act — no log record, no dispatch; a drifted cache digest is not the snapshot", () => {
  const log: PrefixRecord[] = [filed("f1")];
  const { record } = buildPartitionRecord(waveArgs(), log, "f1");
  const full: PrefixRecord[] = [...log, record as unknown as PrefixRecord];

  const missing = checkDispatchSnapshotBinding(full, "p-1-nope", undefined);
  assert.equal(missing.ok, false);
  assert.equal((missing as { reason: string }).reason, "no-snapshot");

  const good = checkDispatchSnapshotBinding(full, "part-1", partitionDigestOf(record));
  assert.equal(good.ok, true);

  const stale = checkDispatchSnapshotBinding(full, "part-1", "0".repeat(64));
  assert.equal(stale.ok, false);
  assert.equal((stale as { reason: string }).reason, "digest-mismatch");
});

// G5P-R2-1 fix (audit round-3 F1): the digest argument is required —
// omitting it used to return {ok:true} for ANY record found by id, so
// a tampered, non-canonical record cleared the §14.14.5 door with no
// digest recomputed. Now an absent expectation is a refusal and the
// digest is always recomputed FROM THE LOG.
test("G5P-R2-1: checkDispatchSnapshotBinding with no expected digest refuses — a tampered log record never binds", () => {
  const log: PrefixRecord[] = [filed("f1")];
  const { record } = buildPartitionRecord(waveArgs(), log, "f1");
  // a tampered, non-canonical record standing in the log under the id
  const tampered = { ...(record as object), groups: [{ members: ["f1"], scope: ["/etc/passwd"] }] } as unknown as typeof record;
  const tamperedLog: PrefixRecord[] = [...log, tampered as unknown as PrefixRecord];

  const noDigest = checkDispatchSnapshotBinding(tamperedLog, "part-1", undefined);
  assert.equal(noDigest.ok, false, "an omitted expectation is a refusal, never a binding");
  assert.equal((noDigest as { reason: string }).reason, "digest-mismatch");

  // even the honest record's digest does not bind the tampered bytes
  const againstTampered = checkDispatchSnapshotBinding(tamperedLog, "part-1", partitionDigestOf(record));
  assert.equal(againstTampered.ok, false);
  assert.equal((againstTampered as { reason: string }).reason, "digest-mismatch");

  // the honest pairing still binds
  const honest = checkDispatchSnapshotBinding([...log, record as unknown as PrefixRecord], "part-1", partitionDigestOf(record));
  assert.equal(honest.ok, true);
});

// G5P-R4-1 fix (audit round-5 F1): the dispatch door applies the same
// three hard screens replay applies to the same log — (a) a
// canonicalization failure is {ok:false}, never an exception;
// (b) duplicate ids refuse instead of resolving to the first copy;
// (c) a standing record failing validatePartitionRecord never binds.
test("G5P-R4-1: checkDispatchSnapshotBinding screens canonicalization failure, duplicate ids, and invalid standing records", () => {
  const log: PrefixRecord[] = [filed("f1")];
  const { record } = buildPartitionRecord(waveArgs(), log, "f1");

  // (a) externally-written `ts:1e21` — finite, JSON-parseable, refused
  // by the canonicalizer's number grammar: must refuse, not throw.
  const expTs = { ...(record as object), ts: 1e21 } as unknown as typeof record;
  let bound: ReturnType<typeof checkDispatchSnapshotBinding> = { ok: false, reason: "no-snapshot" };
  assert.doesNotThrow(() => {
    bound = checkDispatchSnapshotBinding(
      [...log, expTs as unknown as PrefixRecord],
      "part-1",
      partitionDigestOf(record),
    );
  }, "a canonicalization failure must never throw out of the binding call");
  assert.equal(bound!.ok, false, "a non-canonicalizable standing record never binds");
  // G5P-R9-4 fix (audit round-9 F4): distinct reason — "the log is
  // malformed (needs-owner on the log)" must be distinguishable from
  // "the dispatch claim is wrong" (digest-mismatch). This is a
  // strengthening of the old digest-mismatch pin, not a loosening.
  assert.equal((bound as { reason: string }).reason, "un-canonicalizable");

  // (b) two divergent same-id partition records: integrity fault, not
  // a first-copy lookup — the honest digest must NOT bind the log.
  const divergent = { ...(record as object), cycle: 99 } as unknown as PrefixRecord;
  const dupLog: PrefixRecord[] = [...log, record as unknown as PrefixRecord, divergent];
  const dup = checkDispatchSnapshotBinding(dupLog, "part-1", partitionDigestOf(record));
  assert.equal(dup.ok, false, "a duplicated id in the log refuses the binding");
  assert.equal((dup as { reason: string }).reason, "digest-mismatch");

  // (c) a record failing validatePartitionRecord whose digest the
  // caller supplies: defense-in-depth — the door binds only VALID
  // snapshots even over a matching digest.
  const invalid = { ...(record as object), cycle: -1 } as unknown as typeof record;
  const invalidLog: PrefixRecord[] = [...log, invalid as unknown as PrefixRecord];
  assert.equal(validatePartitionRecord(invalid).ok, false, "fixture: the record fails the standing screen");
  const inv = checkDispatchSnapshotBinding(invalidLog, "part-1", partitionDigestOf(invalid));
  assert.equal(inv.ok, false, "an invalid standing record never binds even with a matching digest");
  assert.equal((inv as { reason: string }).reason, "digest-mismatch");
});

// G5P-R5-1 fix (audit round-6 F1): a matching digest alone never binds
// — the standing record must also pass positional recomputeForReplay
// (closed wire shape, standing validation, fence, membership).
test("G5P-R5-1: checkDispatchSnapshotBinding refuses a record positional replay refuses, despite a matching digest", () => {
  const log: PrefixRecord[] = [filed("f1"), filed("f2")];
  // stale anchor: the snapshot skipped f2, which physically precedes it
  const stale = buildPartitionRecord(waveArgs({ id: "p-stale" }), log, "f1").record;
  const staleLog: PrefixRecord[] = [...log, stale as unknown as PrefixRecord];
  assert.equal(recomputeForReplay(stale, staleLog).ok, false, "fixture: replay refuses the stale snapshot");
  const bound = checkDispatchSnapshotBinding(staleLog, "p-stale", partitionDigestOf(stale));
  assert.equal(bound.ok, false, "the stale-anchor snapshot must not bind on its own digest");
  assert.equal((bound as { reason: string }).reason, "digest-mismatch");

  // unknown top-level field: replay refuses, so the binding must too
  const smuggled = { ...(stale as object), extraField: "x" } as unknown as typeof stale;
  const smuggledLog: PrefixRecord[] = [filed("f1"), smuggled as unknown as PrefixRecord];
  assert.equal(recomputeForReplay(smuggled, smuggledLog).ok, false, "fixture: replay refuses the unknown field");
  const sm = checkDispatchSnapshotBinding(smuggledLog, "p-stale", partitionDigestOf(smuggled));
  assert.equal(sm.ok, false, "a record with an unknown top-level field never binds");
  assert.equal((sm as { reason: string }).reason, "digest-mismatch");

  // the honest pairing (partition immediately after its anchor) still binds
  const good = buildPartitionRecord(waveArgs({ id: "p-good" }), log, "f2").record;
  const goodLog: PrefixRecord[] = [...log, good as unknown as PrefixRecord];
  assert.equal(recomputeForReplay(good, goodLog).ok, true, "fixture: the honest snapshot replays");
  const g = checkDispatchSnapshotBinding(goodLog, "p-good", partitionDigestOf(good));
  assert.equal(g.ok, true, "a replay-clean snapshot still binds");
});

// G5P-R5-2 fix (audit round-6 F2): the envelope's `taskId?: string |
// null` is screened at construction AND in record validation — a
// non-string/non-null taskId used to be acked, appended, and replayed.
test("G5P-R5-2: a non-string/non-null taskId is refused at construction and by validatePartitionRecord", () => {
  const badArgs = { ...waveArgs(), taskId: 123 } as unknown as Parameters<typeof buildPartitionRecord>[0];
  assert.throws(() => buildPartitionRecord(badArgs, [filed("f1")], "f1"), WaveStartArgsError, "checkArgs refuses taskId:123");
  assert.throws(() => buildPartitionRecord({ ...badArgs, taskId: {} } as typeof badArgs, [filed("f1")], "f1"), WaveStartArgsError);

  const good = buildPartitionRecord(waveArgs(), [filed("f1")], "f1").record;
  const numeric = { ...(good as object), taskId: 123 } as unknown as typeof good;
  const v = validatePartitionRecord(numeric);
  assert.equal(v.ok, false, "validatePartitionRecord rejects taskId:123");
  assert.match(v.errors.join(" "), /taskId/);
  // null and string taskIds remain legal
  assert.equal(validatePartitionRecord({ ...(good as object), taskId: null } as unknown as typeof good).ok, true);
  assert.equal(validatePartitionRecord({ ...(good as object), taskId: "t-1" } as unknown as typeof good).ok, true);
  // and positional replay refuses the durable malformed record too
  const log: PrefixRecord[] = [filed("f1"), numeric as unknown as PrefixRecord];
  assert.equal(recomputeForReplay(numeric, log).ok, false, "replay refuses a standing taskId:123 record");
});

/* ===================== wire validation ============================== */

test("validatePartitionRecord: the built record validates; structural violations are named", () => {
  const { record } = buildPartitionRecord(waveArgs(), [filed("f1", "code-fix", [])], "f1");
  assert.deepEqual(record.groups[0]!.scope, ["*"], "the unscoped group records [\"*\"] (§14.14.3 v3)");
  assert.deepEqual(validatePartitionRecord(record), { ok: true, errors: [] });

  const bad = {
    ...record,
    kind: "finding" as unknown as "partition",
    groups: [
      { members: ["f1", "f2"], scope: ["src/"] },
      { members: ["f1"], scope: [] },
    ],
  };
  const v = validatePartitionRecord(bad);
  assert.equal(v.ok, false);
  assert.ok(v.errors.some((e) => e.includes("kind")));
  assert.ok(v.errors.some((e) => e.includes("empty scope")));
  assert.ok(v.errors.some((e) => e.includes("appears in groups")));
});

test("envelope: the built record carries the exact wire shape (no extra fields — a stray field is a digest fork)", () => {
  const { record } = buildPartitionRecord(waveArgs({ id: "p-e" }), [filed("f1")], "f1");
  assert.deepEqual(
    Object.keys(record).sort(),
    ["baseCommit", "computedOverRecordId", "cycle", "episodeId", "groups", "id", "kind", "schema", "ts"],
  );
  assert.equal(record.schema, "tre-supervisor/1");
  assert.equal(record.kind, "partition");
});

/* ============ audit round-2: F1/F2/F3 integrity vectors ============ */

// G5P-R1-1 fix: positional replay must verify the record that STANDS
// IN THE LOG — a same-ID substitute with forged envelope fields is
// refused, not digested.
test("G5P-R1-1: replay refuses a same-ID substitute with forged contents", () => {
  const p = buildPartitionRecord(waveArgs({ id: "p-1" }), [filed("f1")], "f1").record;
  const log: PrefixRecord[] = [filed("f1"), p];
  const forged = { ...p, baseCommit: "forged" };
  const r = recomputeForReplay(forged as typeof p, log);
  assert.equal(r.ok, false, "a same-ID substitute must not pass the positional fence");
  assert.equal(r.digestMatches, false);
  assert.match(r.errors.join(" "), /different canonical content/);
  // …and the honest record still passes:
  assert.equal(recomputeForReplay(p, log).ok, true);
});

// G5P-R1-1 fix: closed wire shape — unknown fields are refused before
// any derivation (positional and detached).
test("G5P-R1-1: closed wire shape rejects unknown fields on replay", () => {
  const p = buildPartitionRecord(waveArgs({ id: "p-1" }), [filed("f1")], "f1").record;
  const log: PrefixRecord[] = [filed("f1"), p];
  const extra = { ...p, sneaky: true } as typeof p;
  const r = recomputeForReplay(extra, log, { requirePredecessor: false });
  assert.equal(r.ok, false);
  assert.match(r.errors.join(" "), /unknown top-level field "sneaky"/);
  assert.deepEqual(closedWireShapeErrors(p), [], "the built record is closed-shape clean");
});

// G5P-R1-2 fix: duplicate ids are an integrity fault in replay and
// construction — the F2 probe ([f, other, duplicate-f, p] with p
// naming the first f) must NOT pass the positional fence.
test("G5P-R1-2: replay refuses a log with duplicate record ids (fence-split probe)", () => {
  const p = buildPartitionRecord(waveArgs({ id: "p-1" }), [filed("f")], "f").record;
  const log: PrefixRecord[] = [filed("f"), filed("other"), filed("f"), p];
  const r = recomputeForReplay(p, log);
  assert.equal(r.ok, false, "the duplicate-anchor log must be refused, not fence-passed");
  assert.match(r.errors.join(" "), /duplicate record id/);
  assert.equal(findDuplicateRecordId([filed("a"), filed("b")]), null);
  assert.equal(findDuplicateRecordId([filed("a"), filed("b"), filed("a")]), "a");
  // construction refuses the same way:
  assert.throws(
    () => buildPartitionRecord(waveArgs({ id: "p-x" }), [filed("f"), filed("f")], "f"),
    WaveStartArgsError,
  );
});

// G5P-R1-3 fix: membership (first-accept-wins) and the grouping index
// (first-wins, explicit) now agree: with duplicate ids screened out of
// construction (F2), grouping reads the SAME first accepted filing — a
// divergent duplicate can never grant membership from one copy and
// scope data from another.
test("G5P-R1-3: grouping uses the first filing's scope; the divergent-duplicate split is impossible", () => {
  const fFirst = filed("f", "code-fix", ["src/a"]);
  const fDup = filed("f", "code-fix", ["src/b"]);
  // G5P-R3-F3: the closure now targets a FILED finding ("tail-1") —
  // an update over a ghost id is a malformed integrity fault, not a
  // routine no-op (see the G5P-R3-F3 tests below).
  const tail = filed("tail-1");
  // membership: the first-accepted copy is "f"…
  assert.deepEqual(computeMembership([fFirst, tail, closedUpd("u1", "tail-1"), fDup]).memberIds, ["f"]);
  // …construction REFUSES the divergent duplicate outright (F2 screen),
  // so no grouping can ever be built from a mixed pairing:
  assert.throws(
    () => buildPartitionRecord(waveArgs({ id: "p-g" }), [fFirst, tail, closedUpd("u1", "tail-1"), fDup], "u1"),
    WaveStartArgsError,
  );
  // the honest single-copy build derives the first filing's scope:
  const p = buildPartitionRecord(waveArgs({ id: "p-g" }), [fFirst, tail, closedUpd("u1", "tail-1")], "u1").record;
  assert.deepEqual(p.groups[0]!.scope, ["src/a"]);
});

// G5P-R1-4 fix (audit round-1 F4): array-of-strings was the whole
// malformed screen, so wire-valid but PATH-invalid scopeRefs — the
// whole-repository wildcard `"*"` (the §14.14.3 unscoped-group marker,
// never a filing scope), `..` escapes, absolute paths — sailed into
// grouping and widened the partition's authorization. Every open
// filing is now screened with the intake-equivalent validateScopeRefs.
test("G5P-R1-4: wildcard/dotdot/absolute scopeRefs are malformed integrity errors, never grouping input", () => {
  for (const refs of [["*"], ["../x"], ["/abs"], ["src/a.ts", "*"], ["a/../b"], ["C:\\evil"]]) {
    const bad = filed("f-bad", "code-fix", refs);
    const m = computeMembership([bad]);
    assert.deepEqual(m.memberIds, [], `"${refs.join(",")}" never grants membership`);
    assert.deepEqual(
      m.malformed.map((e) => [e.id, e.reason]),
      [["f-bad", "invalid-scope-refs"]],
      `"${refs.join(",")}" is a malformed integrity error, not an exclusion`,
    );
    assert.throws(
      () => buildPartitionRecord(waveArgs({ id: "p-bad" }), [bad], "f-bad"),
      WaveStartArgsError,
      `a partition over "${refs.join(",")}" refuses — the wildcard can never become scope:["*"]`,
    );
  }
  // legal paths (and the legal empty = unscoped array) are untouched:
  const m2 = computeMembership([filed("f-ok", "code-fix", ["src/a.ts", "docs/guide.md#h1"]), filed("f-u", "code-fix", [])]);
  assert.deepEqual(m2.memberIds, ["f-ok", "f-u"]);
  assert.deepEqual(m2.malformed, []);
});

// G5P-R1-5 fix (audit round-1 F5): crash-retry idempotence against a
// REAL S5 log. Before the fix the retry rebuilt the same id over the
// now-later tail — different bytes ⇒ S5ReplayIntegrityError at the
// transport, and the caller could never learn its own acked snapshot.
test("G5P-R1-5: retrying appendWaveStart with the same args re-files the durable partition (never S5ReplayIntegrityError)", async () => {
  const log = new S5Log<PrefixRecord>({ path: await freshLogPath("retry") });
  log.append(filed("f1"));
  const first = appendWaveStart(log, waveArgs({ id: "p-r" }));
  assert.equal(first.unit.status, "acked");

  const retry = appendWaveStart(log, waveArgs({ id: "p-r" }));
  assert.equal(retry.unit.status, "refiled-only", "the retry writes nothing");
  assert.deepEqual(retry.record, first.record, "the retry returns the DURABLE record");
  assert.equal(retry.digest, first.digest);
  assert.equal(log.replay().records.filter((r) => r.kind === "partition").length, 1);

  // later filings never rebuild the standing id: the durable snapshot
  // (fenced over its own anchor) stands and re-files.
  log.append(filed("f2"));
  const late = appendWaveStart(log, waveArgs({ id: "p-r" }));
  assert.equal(late.unit.status, "refiled-only");
  assert.deepEqual(late.record, first.record, "the standing bytes are returned verbatim, not recomputed over f2");
  assert.equal(log.replay().records.filter((r) => r.kind === "partition").length, 1);

  // id reuse with a DIFFERENT envelope is an integrity refusal — never
  // a silent new snapshot, and nothing is appended by the refusal.
  assert.throws(() => appendWaveStart(log, waveArgs({ id: "p-r", cycle: 2 })), WaveStartArgsError);
  assert.throws(() => appendWaveStart(log, { ...waveArgs({ id: "p-r" }), baseCommit: "deadbeef" }), WaveStartArgsError);
  assert.equal(log.replay().records.filter((r) => r.kind === "partition").length, 1, "the refusals appended nothing");
  const after = log.replay().records.filter((r) => r.kind === "partition");
  assert.equal(after.length, 1);
  assert.deepEqual(after[0], first.record);
});

// G5P-R2-2 fix (audit round-3 F2): the "an id is never reused" refusal
// covered only cycle/baseCommit arms (inside G5P-R1-5); the episodeId,
// ts, and taskId mismatch arms are now vectorized too — each refuses
// with WaveStartArgsError and appends nothing.
test("G5P-R2-2: appendWaveStart retry with a mismatched episodeId/ts/taskId envelope refuses — an id is never reused", async () => {
  const log = new S5Log<PrefixRecord>({ path: await freshLogPath("env-mismatch") });
  log.append(filed("f1"));
  const first = appendWaveStart(log, { ...waveArgs({ id: "p-m" }), taskId: "t-1" });
  assert.equal(first.unit.status, "acked");

  const arms: Array<[string, Record<string, unknown>]> = [
    ["episodeId", { ...waveArgs({ id: "p-m" }), taskId: "t-1", episodeId: "ep-2" }],
    ["ts", { ...waveArgs({ id: "p-m" }), taskId: "t-1", ts: 1_700_000_000_001 }],
    ["taskId", { ...waveArgs({ id: "p-m" }), taskId: "t-2" }],
    ["taskId-dropped", { ...waveArgs({ id: "p-m" }) }],
  ];
  for (const [name, args] of arms) {
    assert.throws(
      () => appendWaveStart(log, args as unknown as Parameters<typeof appendWaveStart>[1]),
      (e: unknown) => e instanceof WaveStartArgsError && /an id is never reused/.test((e as Error).message),
      `${name} mismatch must refuse with the never-reused integrity error`,
    );
  }
  assert.equal(log.replay().records.filter((r) => r.kind === "partition").length, 1, "no refusal appended anything");

  // the fully identical envelope still re-files (the R1-5 path is untouched)
  const again = appendWaveStart(log, { ...waveArgs({ id: "p-m" }), taskId: "t-1" });
  assert.equal(again.unit.status, "refiled-only");
});

// G5P-R2-5 fix (audit round-3 F5): validatePartitionRecord now re-runs
// validateScopeRef on group scopes (cheaply, standalone) — a wire-valid
// but §14.14.1-malformed scope ("/absolute", "a/../b", a "*" misplaced
// among path refs) no longer passes standalone validation. The exact
// single-entry unscoped marker ["*"] (§14.14.3) remains the one legal
// wildcard.
test("G5P-R2-5: validatePartitionRecord refuses malformed scope forms, accepts the exact [\"*\"] marker", () => {
  const { record } = buildPartitionRecord(waveArgs(), [filed("f1")], "f1");
  const withScope = (scope: string[]) => ({ ...record, groups: [{ members: ["f1"], scope }] }) as typeof record;

  for (const badScope of [["/absolute"], ["a/../b"], ["src/a.ts", "*"], ["*"], ["*"].concat(["src/a.ts"])].filter((s) => s.length > 1 || s[0] === "/absolute" || s[0] === "a/../b")) {
    const v = validatePartitionRecord(withScope(badScope));
    assert.equal(v.ok, false, `"${badScope.join(",")}" must not pass standalone validation`);
    assert.ok(v.errors.some((e) => e.includes("14.14.1")), `the §14.14.1 violation must be named for "${badScope.join(",")}"`);
  }

  // legal forms untouched: the exact unscoped marker and repo-relative refs
  assert.deepEqual(validatePartitionRecord(withScope(["*"])), { ok: true, errors: [] });
  assert.deepEqual(validatePartitionRecord(withScope(["src/a.ts", "docs/guide.md#h1"])), { ok: true, errors: [] });
});

// G5P-R3-1 fix (audit round-4 F1): replay validates the COMPLETE
// standing partition before deriving anything — an envelope-invalid
// standing record (schema:"bogus", cycle:-1, baseCommit:"") whose
// groups re-derive used to replay ok:true. Replay reproduces a VALID
// snapshot, not merely a group match; the validation errors come back
// as replay integrity failures in BOTH modes.
test("G5P-R3-1: replay refuses an envelope-invalid standing partition even when its groups re-derive", () => {
  const p = buildPartitionRecord(waveArgs({ id: "p-inv" }), [filed("f1")], "f1").record;
  const log: PrefixRecord[] = [filed("f1"), p];
  const bogus = { ...p, schema: "bogus", cycle: -1, baseCommit: "" } as unknown as typeof p;

  const detached = recomputeForReplay(bogus, log, { requirePredecessor: false });
  assert.equal(detached.ok, false, "groups re-deriving is NOT replay passing");
  assert.equal(detached.digestMatches, false);
  assert.match(detached.errors.join(" "), /integrity:.*schema is "bogus"/);
  assert.match(detached.errors.join(" "), /cycle must be a non-negative integer/);
  assert.match(detached.errors.join(" "), /baseCommit must be a non-empty string/);

  const positional = recomputeForReplay(bogus, log);
  assert.equal(positional.ok, false);
  assert.match(positional.errors.join(" "), /not a valid snapshot/);

  // the honest record still replays ok in both modes
  assert.equal(recomputeForReplay(p, log).ok, true);
  assert.equal(recomputeForReplay(p, log, { requirePredecessor: false }).ok, true);
});

// G5P-R3-2 fix (audit round-4 F2): a record that passes envelope
// validation but cannot be CANONICALIZED (ts:1e-7 — finite, but the
// canonical number grammar refuses exponent notation) used to throw
// CanonError out of the replay digest comparison. Every digest path
// in recomputeForReplay (positional fence and detached rebuild) now
// routes canonicalization failures into {ok:false, errors:[integrity…]}
// so the record reaches history-integrity handling, not the caller's
// stack.
test("G5P-R3-2: a non-canonicalizable standing record returns an integrity failure — replay never throws", () => {
  const p = buildPartitionRecord(waveArgs({ id: "p-exp" }), [filed("f1")], "f1").record;
  const log: PrefixRecord[] = [filed("f1"), p];
  const expTs = { ...p, ts: 1e-7 } as typeof p;
  // Round-15c audit C-1 (2026-12-09): the validator now applies the
  // construction screen (canonical domain) — it REFUSES 1e-7 here
  // instead of letting it through to fail at the digest funnel. The
  // disagreement this pin formerly encoded (validator wider than
  // builder) was C-1's defect; replay still never throws, below.
  assert.equal(validatePartitionRecord(expTs).ok, false, "1e-7 is outside the canonical domain — the validator refuses it at the door (C-1)");
  assert.ok(validatePartitionRecord(expTs).errors.some((e) => /canonical domain/.test(e)));

  let positional: ReplayCheck | undefined;
  assert.doesNotThrow(() => {
    positional = recomputeForReplay(expTs, log);
  }, "positional fence digest must not throw");
  assert.equal(positional!.ok, false);
  assert.equal(positional!.digestMatches, false);
  // C-1: replay now refuses at the VALIDATOR (canonical-domain) —
  // the digest funnel is never reached for this record.
  assert.match(positional!.errors.join(" "), /not a valid snapshot: ts must be finite and in the canonical domain/);

  let detached: ReplayCheck | undefined;
  assert.doesNotThrow(() => {
    detached = recomputeForReplay(expTs, log, { requirePredecessor: false });
  }, "detached rebuild digest must not throw");
  assert.equal(detached!.ok, false);
  assert.match(detached!.errors.join(" "), /not a valid snapshot: ts must be finite and in the canonical domain/);
});

/* =================== G5P-R3 round-3 fixes =========================== */

// G5P-R3-F1 fix (audit round-3 F1): the old ts screen was a finite
// check + a closed-FORM regex over String(ts) — integers >= 2^53
// stringify with literal digits (2**53 -> "9007199254740992"), passed
// both screens, and escaped appendWaveStart as a RAW CanonError
// number-range at the digest (atomicity held via the s5log
// pre-mutation check, but the module's named-error contract was
// broken). The ts is now screened with the canonizer itself
// (canonicalValueToken): form, precision, non-finite, AND the exact
// scaled +/- (2^53-1) domain — every refusal arrives as the
// contractual WaveStartArgsError before any append.
test("G5P-R3-F1: ts is screened with the canonizer — 2^53 arrives as WaveStartArgsError, never a raw CanonError", async () => {
  const log = new S5Log<PrefixRecord>({ path: await freshLogPath("r3f1") });
  log.append(filed("f1"));
  for (const ts of [2 ** 53, -(2 ** 53), 10 ** 16, 9007199254.740992]) {
    assert.throws(
      () => appendWaveStart(log, waveArgs({ id: "p-r3f1", ts })),
      WaveStartArgsError,
      `ts ${ts} (outside the canonical domain) is a named args refusal`,
    );
    assert.equal(
      log.replay().records.filter((r) => r.kind === "partition").length,
      0,
      `nothing durable after the refused ts ${ts}`,
    );
  }
  // the closed bound itself is INCLUSIVE (vector 6): MAX_SAFE_INTEGER
  // appends clean — no false refusal at the boundary.
  const ok = appendWaveStart(log, waveArgs({ id: "p-r3f1-ok", ts: Number.MAX_SAFE_INTEGER }));
  assert.equal(ok.unit.status, "acked");
  // buildPartitionRecord (the pure builder) refuses the same way:
  assert.throws(
    () => buildPartitionRecord(waveArgs({ id: "p-r3f1-b", ts: 2 ** 53 }), [filed("f1")], "f1"),
    WaveStartArgsError,
  );
});

// G5P-R3-F3 fix (audit round-3 F3): a wire-fault audit-finding-update
// (unknown `to`, or a closure naming a finding never filed in the
// prefix) used to be a SILENT no-op in computeMembership — the old
// comment read "an update for an unknown id is the disposition
// validator's problem, inert here" — asymmetric with the F5
// malformed-filing policy. Both halves of the pair are now integrity
// faults on Membership.malformed, refusing every consumer that
// consults it (construction, retry, replay).
test("G5P-R3-F3: wire-fault updates are malformed integrity faults, never silent no-ops", () => {
  // (a) unknown `to`: not one of the five named closures.
  const badTo: PrefixRecord = { kind: "audit-finding-update", id: "u-bad", ts: 0, episodeId: "ep-1", findingId: "f-open", to: "acknowledged" };
  const m1 = computeMembership([filed("f-open"), badTo]);
  assert.deepEqual(m1.memberIds, ["f-open"], "an unknown to never closes (the OLD inert behavior on the closure side stands)…");
  assert.deepEqual(
    m1.malformed.map((e) => [e.id, e.reason]),
    [["u-bad", "unknown-update-to"]],
    "…but the wire fault itself is marked, not dropped",
  );
  // (b) ghost findingId: a well-formed closure over a never-filed id.
  const ghost = closedUpd("u-ghost", "f-never-filed");
  const m2 = computeMembership([filed("f-open"), ghost]);
  assert.deepEqual(m2.memberIds, ["f-open"]);
  assert.deepEqual(
    m2.malformed.map((e) => [e.id, e.reason]),
    [["u-ghost", "ghost-finding-id"]],
  );
  // (c) a missing findingId is the ghost case too.
  const noTarget: PrefixRecord = { kind: "audit-finding-update", id: "u-null", ts: 0, episodeId: "ep-1", to: "accepted-fix" };
  assert.deepEqual(
    computeMembership([filed("f-open"), noTarget]).malformed.map((e) => [e.id, e.reason]),
    [["u-null", "ghost-finding-id"]],
  );
  // (d) per-RECORD reporting (round-15c audit C-4, 2026-12-09 —
  // supersedes the first-occurrence pin): two malformed updates
  // sharing one id each report their own fault. "Reported never
  // silent" is per-record; the duplicate id itself refuses
  // separately via findDuplicateRecordId in build/replay.
  const m4 = computeMembership([filed("f-open"), ghost, ghost]);
  assert.equal(m4.malformed.length, 2, "one fault per record — no id-dedup suppression (C-4)");
  // (e) routine closures over FILED findings are untouched.
  const m5 = computeMembership([filed("f-a"), filed("f-b"), closedUpd("u-ok", "f-a")]);
  assert.deepEqual(m5.memberIds, ["f-b"]);
  assert.deepEqual(m5.malformed, [], "a lawful closure is data, never an integrity fault");
});

test("G5P-R3-F3: consumers refuse snapshots over prefixes with wire-fault updates", () => {
  // construction refuses…
  assert.throws(
    () => buildPartitionRecord(waveArgs({ id: "p-r3a" }), [filed("f1"), closedUpd("u-ghost", "nope")], "u-ghost"),
    WaveStartArgsError,
    "a ghost-target closure inside the anchored prefix refuses the wave-start",
  );
  assert.throws(
    () => buildPartitionRecord(waveArgs({ id: "p-r3b" }), [filed("f1"), closedUpd("u-badto", "f1", "acknowledged")], "u-badto"),
    WaveStartArgsError,
    "an unknown-to closure inside the anchored prefix refuses the wave-start",
  );
  // …and replay of a STANDING partition refuses when a wire-fault
  // update lands inside its recorded anchor (the F3 symmetry: the
  // wave was planned before the fault existed; replay re-reads the
  // same prefix the construction read).
  const log: PrefixRecord[] = [filed("f1")];
  const { record } = buildPartitionRecord(waveArgs(), log, "f1");
  log.push(record);
  log.push(closedUpd("u1", "f1")); // lawful closure AFTER the anchor — replay stands
  assert.equal(recomputeForReplay(record, log).ok, true, "a later lawful closure never re-partitions");
  // The ghost sits INSIDE the anchor (before it) so the positional
  // fence stays intact and the malformed screen is what refuses. Such
  // a prefix can only arrive via an external write — construction
  // over it refuses (shown above) — so the standing record is built
  // over the clean shape and replayed against the faulted bytes.
  const clean: PrefixRecord[] = [filed("f1"), filed("f2")];
  const p2 = buildPartitionRecord(waveArgs({ id: "p-r3c" }), clean, "f2").record;
  const faulted: PrefixRecord[] = [filed("f1"), closedUpd("u-ghost", "nope"), filed("f2"), p2];
  const replay = recomputeForReplay(p2, faulted);
  assert.equal(replay.ok, false, "replay refuses the ghost-target prefix its own anchor covers");
  assert.match(replay.errors.join(" "), /ghost-finding-id/);
});

// G5P-R3-F2 fix (audit round-3 F2): a partition id colliding with an
// existing NON-partition id used to build cleanly (the dup check only
// saw the id once) and then poison every later screen that runs
// findDuplicateRecordId — the episode's wave path bricked forever.
test("G5P-R3-F2: a partition id colliding with a finding id is refused at construction", async () => {
  const log = new S5Log<PrefixRecord>({ path: await freshLogPath("idcollide") });
  log.append(filed("f1"));
  assert.throws(
    () => appendWaveStart(log, waveArgs({ id: "f1" })),
    WaveStartArgsError,
    "the collision refuses BEFORE any derivation",
  );
  assert.equal(log.replay().records.filter((r) => r.kind === "partition").length, 0, "nothing appended on the refused collision");
  // Honest ids still work alongside the finding:
  const ok = appendWaveStart(log, waveArgs({ id: "part-9" }));
  assert.equal(ok.unit.status, "acked");
});

// G5P-R7-1 fix (audit round-4 F1): an update PRECEDING its target
// filing is a wire-order fault (an update must reference an EXISTING
// finding, docs/11:2815), never a closure over a future filing.
test("G5P-R7-1: an update before its filing is malformed, not a silent closure", () => {
  const log: PrefixRecord[] = [closedUpd("u1", "f1"), filed("f1")];
  const m = computeMembership(log);
  assert.deepEqual(m.memberIds, ["f1"], "the obligation is NEVER dropped — the filing stays a member");
  assert.deepEqual(m.excluded, [], "the filing is NOT excluded 'closed' by a pre-filing update");
  assert.deepEqual(m.malformed, [{ id: "u1", reason: "ghost-finding-id" }]);
  assert.throws(() => buildPartitionRecord(waveArgs(), log, "u1"), WaveStartArgsError);
  // The lawful order (filing first) still closes:
  const okLog: PrefixRecord[] = [filed("f1"), closedUpd("u1", "f1")];
  const m2 = computeMembership(okLog);
  assert.deepEqual(m2.memberIds, []);
  assert.deepEqual(m2.excluded, [{ id: "f1", reason: "closed" }]);
  assert.deepEqual(m2.malformed, []);
});

// G5P-R8-1 fix (audit round-5 terra F1): a route OUTSIDE the closed
// wire set (code-fix | human-review) is a malformed durable filing,
// never a silent `route-not-code-fix` exclusion.
test("G5P-R8-1: an invalid route is malformed, a closed-set non-code-fix route stays a routine exclusion", () => {
  const typoRoute = (id: string, route: string): PrefixRecord => ({ ...filed(id), route } as unknown as PrefixRecord);
  const m = computeMembership([typoRoute("f-bad", "codef-ix")]);
  assert.deepEqual(m.excluded, [], "the typo'd route is NOT a routine exclusion");
  assert.deepEqual(m.malformed, [{ id: "f-bad", reason: "invalid-route" }]);
  assert.throws(() => buildPartitionRecord(waveArgs(), [typoRoute("f-bad", "codef-ix")], "f-bad"), WaveStartArgsError);
  // human-review stays a ROUTINE exclusion (closed set, not code-fix):
  const m2 = computeMembership([typoRoute("f-hr", "human-review")]);
  assert.deepEqual(m2.excluded, [{ id: "f-hr", reason: "route-not-code-fix" }]);
  assert.deepEqual(m2.malformed, []);
});

// G5P-R10-2 fix (flash audit round-10 F2): the two doors advertised
// "a malformed record returns {ok:false, errors}, never throws" (the
// F6 fix), but the top-level screens dereferenced the record itself:
// validatePartitionRecord(null) threw on `.kind` and recomputeForReplay
// threw from Object.keys inside closedWireShapeErrors. A non-object
// (null/undefined/number/string/array) is a wire fault: reported,
// never an exception.
test("G5P-R10-2: validatePartitionRecord/recomputeForReplay return wire faults on a non-object record, never throw", () => {
  for (const bad of [null, undefined, 4, "rec", [], true]) {
    const v = validatePartitionRecord(bad as unknown as PartitionRecord);
    assert.equal(v.ok, false, `validatePartitionRecord(${String(bad)}) must refuse`);
    assert.ok(v.errors.length > 0, "a wire fault is reported");
    const r = recomputeForReplay(bad as unknown as PartitionRecord, []);
    assert.equal(r.ok, false, `recomputeForReplay(${String(bad)}) must refuse`);
    assert.equal(r.derivedGroups, null);
    assert.equal(r.digestMatches, false);
    assert.ok(r.errors.some((e) => /not a plain object/.test(e)), `wire fault named for ${String(bad)}`);
  }
  // checkDispatchSnapshotBinding reads records OUT of a log (typed),
  // but a hand-built hostile log must not throw there either.
  const hostile = [{ kind: "partition", id: "p0" }] as unknown as PrefixRecord[];
  let b: { ok: boolean } | undefined = { ok: true };
  assert.doesNotThrow(() => {
    b = checkDispatchSnapshotBinding(hostile, "p0", "0".repeat(64));
  });
  assert.equal(b.ok, false, "a field-starved standing record never binds");
});

// G5P-R11-2 fix (terra audit round-6 F2): computeMembership SKIPPED a
// filing whose id was missing/empty/non-string — a purported open
// obligation evaporated from the wave AND from the closure ledger with
// zero malformed signal (probe: [no-id filing, {id:"tail"}] yielded
// malformed:[] and a clean empty-group partition). A durable filing
// without a usable id is a wire fault: malformed, refused by every
// consumer that refuses on malformed.
test("G5P-R11-2: a filing with a missing/empty/non-string id is malformed, never silently skipped", () => {
  const tail = { kind: "audit-finding", id: "tail", ts: 0, episodeId: "e", route: "code-fix", scopeRefs: ["b"] } as unknown as PrefixRecord;
  const cases: [unknown, string][] = [
    [undefined, "undefined"], [42, "42"], [true, "true"], ["", ""],
  ];
  for (const [badId, printed] of cases) {
    const bad = { ...(tail as object), id: badId } as unknown as PrefixRecord;
    const m = computeMembership([bad, tail]);
    assert.deepEqual(m.memberIds, ["tail"], "the well-formed filing still joins the wave");
    assert.deepEqual(m.malformed, [{ id: printed, reason: "invalid-finding-id" }], `id=${String(badId)} is malformed`);
    // Construction refuses the whole snapshot (F5 policy), never waves
    // over a log the intake gate would not admit.
    const args = { schema: "tre-supervisor/1", id: "p-r62", ts: 1, episodeId: "e", cycle: 1, baseCommit: "abc" };
    assert.throws(() => buildPartitionRecord(args, [bad, tail], "tail"), WaveStartArgsError, `build refuses id=${String(badId)}`);
  }
  // An empty-id filing is also UNTARGETABLE: an update closing it is
  // ghost-finding-id malformed, never a silent closure.
  const emptyFiling = { ...(tail as object), id: "" } as unknown as PrefixRecord;
  const upd = { kind: "audit-finding-update", id: "u-r62", ts: 1, episodeId: "e", findingId: "", to: "fixed-verified" } as unknown as PrefixRecord;
  const m2 = computeMembership([emptyFiling, upd]);
  assert.ok(m2.malformed.some((x) => x.reason === "invalid-finding-id"), "the empty-id filing is malformed");
  assert.ok(m2.malformed.some((x) => x.reason === "ghost-finding-id"), "an update targeting the empty id is ghost-malformed, never a closure");
});

// G5P-R12-T1 (terra audit round-7, tests-missing): disposition updates
// carry an `episodeId`, but membership derives over THE EPISODE LOG's
// prefix (S5 is per-episode; docs/11 §14.14.5 "this episode prefix")
// — the field is envelope data, never a membership gate. Pinned: an
// update whose episodeId differs from its target's still closes the
// target (a second-episode auditor/owner closure in the same log is
// the same fold), and an episodeId-mismatched update whose target was
// never filed stays ghost-malformed exactly like an episode-matched
// one — the episode field NEVER changes the closure law.
test("G5P-R12-T1: disposition updates are episode-agnostic over the log prefix (envelope field, not a gate)", () => {
  const crossEp = (id: string, findingId: string, ep: string): PrefixRecord => ({
    kind: "audit-finding-update", id, ts: 1, episodeId: ep, findingId, to: "accepted-fix",
  });
  // filed in ep-1, closed by an update stamped ep-2: the closure applies.
  const m1 = computeMembership([filed("f-x"), crossEp("u-x", "f-x", "ep-2")]);
  assert.deepEqual(m1.memberIds, [], "the episodeId mismatch never resurrects a closed finding");
  assert.deepEqual(m1.excluded, [{ id: "f-x", reason: "closed" }]);
  assert.deepEqual(m1.malformed, []);
  // ghost-ness is episode-agnostic too: no filed target in the prefix,
  // whichever episode the update claims.
  const m2 = computeMembership([crossEp("u-ghost", "never-filed", "ep-2")]);
  assert.deepEqual(m2.malformed, [{ id: "u-ghost", reason: "ghost-finding-id" }]);
  // and a pre-filing update stays ghost regardless of episode (R7-1 law).
  const m3 = computeMembership([crossEp("u-pre", "f-late", "ep-9"), filed("f-late")]);
  assert.deepEqual(m3.memberIds, ["f-late"], "a pre-filing update never closes");
  assert.deepEqual(m3.malformed, [{ id: "u-pre", reason: "ghost-finding-id" }]);
});

// ── Symlink-audit companion (2026-12): affectedNorm single-capture pin ──
// The carrier-TOCTOU CLASS fix: readNormOnce used to validate through
// isValidAffectedNorm (one read of doc/anchor) and then RE-READ the
// live carrier to build the copy; the invalid path stored the RAW
// carrier so Pass 2's isValidAffectedNorm re-tested it (more getter
// touches). Now every field is captured at most ONCE and the
// decision travels with the capture. Mechanically: at most ONE Get
// per field, only when the field can still change the verdict
// (audit F2 short-circuit: invalid doc never reads anchor), on EVERY
// path (member, invalid-refusal, trap) — a passing check may never
// swap the value that reaches memberInputs, and a refused carrier is
// never re-touched.
test("symlink-audit N1: affectedNorm doc/anchor are each Get-exactly-once on the member path (capture feeds validation AND grouping)", () => {
  let docReads = 0, anchorReads = 0;
  const norm = {
    get doc() { docReads++; return "docs/g.md"; },
    get anchor() { anchorReads++; return "h1"; },
  };
  const m = computeMembership([filed("f-n1", "code-fix", ["src/a.ts"], norm as never)]);
  assert.deepEqual(m.memberIds, ["f-n1"], "a well-shaped norm is still a member");
  assert.deepEqual(m.memberInputs[0]!.affectedNorm, { doc: "docs/g.md", anchor: "h1" }, "the CAPTURED value groups");
  assert.equal(docReads, 1, "N1: doc was read AT MOST ONCE (= 1 on the member path) across the whole membership pass (validate and copy share the capture)");
  assert.equal(anchorReads, 1, "N1: anchor likewise");
});

test("symlink-audit N2: a stateful norm getter cannot pass the shape check and swap the grouped value (validate-narrow/pass-wide is dead)", () => {
  let docReads = 0, anchorReads = 0;
  const norm = {
    // first read satisfies the screen; a later read would differ —
    // the old copy step would have taken the swapped value.
    get doc() { docReads++; return docReads === 1 ? "docs/real.md" : "docs/NOT-CAPTURED.md"; },
    get anchor() { anchorReads++; return anchorReads === 1 ? "a1" : "ANCHOR-NOT-CAPTURED"; },
  };
  const m = computeMembership([filed("f-n2", "code-fix", ["src/a.ts"], norm as never)]);
  assert.deepEqual(m.memberIds, ["f-n2"]);
  assert.deepEqual(m.memberInputs[0]!.affectedNorm, { doc: "docs/real.md", anchor: "a1" },
    "the grouped norm is the FIRST capture — a flipping getter contributes nothing after its one read");
  assert.equal(docReads, 1, "N2: the flip is unreachable — the getter ran once, so there IS no second answer");
  assert.equal(anchorReads, 1, "N2: anchor is counted on the SAME path as doc (audit 2026-12: the flip must be dead for BOTH fields, not just the one the test happened to count)");
});

test("symlink-audit N3: a malformed norm carrier is refused from the CAPTURED decision and never re-touched by Pass 2", () => {
  let docTouches = 0, anchorTouches = 0;
  const bad = {
    get doc() { docTouches++; return 42; }, // non-string: shape refusal
    get anchor() { anchorTouches++; return "a"; },
  };
  const m = computeMembership([filed("f-n3", "code-fix", ["src/a.ts"], bad as never)]);
  assert.deepEqual(m.memberIds, [], "malformed norm never joins");
  assert.deepEqual(m.malformed, [{ id: "f-n3", reason: "invalid-affected-norm" }]);
  assert.equal(docTouches, 1, "N3: doc got ONE Get — the capture decides the refusal alone");
  assert.equal(anchorTouches, 0, "N3 (audit F2): an invalid doc refuses WITHOUT reading anchor — a check must not touch a field that cannot change the verdict");
});

test("symlink-audit N4: a throwing doc getter keeps the trap contract (unreadable-carrier, no members) with the getter as its LAST touch", () => {
  let reads = 0;
  const norm = {
    get doc(): never { reads++; throw new Error("once"); },
    anchor: "a",
  };
  const m = computeMembership([filed("f-n4", "code-fix", ["src/a.ts"], norm as never)]);
  assert.ok(m.malformed.some((x) => x.reason === "unreadable-carrier"), "the trap is reported fail-closed");
  assert.deepEqual(m.memberIds, [], "a trapped scan yields no members");
  assert.equal(reads, 1, "N4: the throwing read is terminal — the carrier is never re-entered");
});

test("audit F2: a refused carrier with a HOSTILE anchor stays a per-record refusal — it must never poison the whole scan", () => {
  // The eager two-read regression this pins: doc already failed the
  // shape check, then reading anchor (a hostile getter) threw and the
  // WHOLE prefix became unreadable-carrier with no members — a
  // per-record malformed finding escalated to a scan-wide DoS. The
  // short-circuit refuses from the doc capture alone; anchor is never
  // touched, the refusal stays `invalid-affected-norm` on THAT record,
  // and every other finding keeps its membership.
  let anchorTouches = 0;
  const hostile = {
    doc: 42, // non-string: shape refusal at capture
    get anchor(): never { anchorTouches++; throw new Error("hostile"); },
  };
  const m = computeMembership([
    filed("f-f2-bad", "code-fix", ["src/a.ts"], hostile as never),
    filed("f-f2-good", "code-fix", ["src/b.ts"], { doc: "d", anchor: "a" }),
  ]);
  assert.deepEqual(m.malformed, [{ id: "f-f2-bad", reason: "invalid-affected-norm" }],
    "F2: the refusal is per-record and keeps its TRUE reason — never escalated to unreadable-carrier");
  assert.deepEqual(m.memberIds, ["f-f2-good"],
    "F2: a hostile getter on a REFUSED field cannot cancel other findings' membership");
  assert.equal(anchorTouches, 0, "F2: the anchor getter was never reached — the verdict was decided without it");
});

/* ============== round-15c audit findings C-1 / C-4 ==============
 * C-1: validatePartitionRecord must agree with construction (the
 * canonical-domain screen checkArgs applies) — ts=1e21 / cycle=2^53 /
 * lone-surrogate episodeId previously validated ok while the digest
 * funnel refused them. C-4: wire-fault audit-finding-updates report
 * per RECORD — two malformed updates sharing one id each report. */

test("round-15c C-1: validatePartitionRecord refuses uncanonicalizable ts/cycle/episodeId", () => {
  const good = buildPartitionRecord(waveArgs({ id: "p-c1" }), [filed("f1")], "f1").record;
  assert.equal(validatePartitionRecord(good).ok, true, "non-vacuity: the clean record validates");
  for (const bad of [
    { ...good, ts: 1e21 },
    { ...good, ts: 2 ** 53 },
    { ...good, cycle: 2 ** 53 },
    { ...good, episodeId: "bad\ud800id" },
  ]) {
    const v = validatePartitionRecord(bad as never);
    assert.equal(v.ok, false, `must refuse: ${JSON.stringify(bad).slice(0, 80)} — ${v.errors.join("|")}`);
  }
});

test("round-15c C-4: two malformed updates sharing one id report two faults (per-record)", () => {
  const m = computeMembership([
    closedUpd("u1", "ghost-1", "closed"),
    closedUpd("u1", "ghost-2", "closed"),
  ]);
  assert.equal(m.malformed.filter((f) => f.id === "u1").length, 2,
    `each wire-fault update reports its own fault: ${JSON.stringify(m.malformed)}`);
});

/* ============== round-15d solo-audit pins (string-domain screens) ==============
 * The C-1 class extended: checkArgs screens episodeId/id/baseCommit
 * (builder refused nothing there — it MINTED undigestible records),
 * and the validator screens id/baseCommit/computedOverRecordId/
 * taskId + group members/scope entries. */

const SURR15D = "bad\ud800id";

test("round-15d: builder refuses lone-surrogate episodeId/id/baseCommit (was: minted undigestible records)", () => {
  // waveArgs ignores episodeId overrides (fixed "ep-1") — spread the
  // surrogate OVER its result for the episodeId arm.
  for (const args of [
    { ...waveArgs({ id: "p-15d" }), episodeId: SURR15D },
    { ...waveArgs({ id: SURR15D }) },
    { ...waveArgs({ id: "p-15d", baseCommit: SURR15D }) },
  ]) {
    assert.throws(
      () => buildPartitionRecord(args, [filed("f1")], "f1"),
      WaveStartArgsError,
      "surrogate arg refuses",
    );
  }
});

test("round-15d: validator refuses surrogate id/baseCommit/computedOver and group entries", () => {
  const good = buildPartitionRecord(waveArgs({ id: "p-15d2" }), [filed("f1")], "f1").record;
  assert.equal(validatePartitionRecord(good).ok, true, "non-vacuity: clean record validates");
  for (const bad of [
    { ...good, id: SURR15D },
    { ...good, baseCommit: SURR15D },
    { ...good, computedOverRecordId: SURR15D },
    { ...good, groups: [{ members: [SURR15D], scope: ["src/a.ts"] }] },
    { ...good, groups: [{ members: ["f1"], scope: [SURR15D] }] },
  ]) {
    assert.equal(validatePartitionRecord(bad as never).ok, false, `surrogate refuses: ${JSON.stringify(bad).slice(0, 90)}`);
  }
});

/* ============== round-15e solo-audit pins (dense vectors + builder agreement) ============== */

test("round-15e: sparse group/scope/member holes refuse (forEach/some skipped them; JSON spelled them refused)", () => {
  const good = buildPartitionRecord(waveArgs({ id: "p-15e" }), [filed("f1"), filed("f2")], "f2").record;
  assert.equal(validatePartitionRecord(good).ok, true, "non-vacuity: clean record validates");
  const g0 = good.groups[0]!;
  assert.equal(validatePartitionRecord({ ...good, groups: [g0, , g0] as never }).ok, false, "sparse group hole refuses");
  assert.equal(validatePartitionRecord({ ...good, groups: [{ ...g0, scope: ["src/a.ts", , "src/b.ts"] }] } as never).ok, false, "sparse scope hole refuses");
  assert.equal(validatePartitionRecord({ ...good, groups: [{ ...g0, members: ["f1", , "f2"] }] } as never).ok, false, "sparse member hole refuses");
});

test("round-15e: builder refuses surrogate taskId (builder/validator agreement)", () => {
  assert.throws(
    () => buildPartitionRecord({ ...waveArgs({ id: "p-15e2" }), taskId: SURR15D }, [filed("f1")], "f1"),
    WaveStartArgsError,
    "surrogate taskId refuses at construction (was: minted, then refused by its own validator)",
  );
});

/* ============== finite-confirmation pins (FE-1/FE-2) ============== */

test("finite FE-1: checkArgs screens cycle in the canonical domain (2^53/1e21 refuse; 2^53-1 mints+validates)", () => {
  for (const bad of [2 ** 53, 1e21]) {
    assert.throws(
      () => buildPartitionRecord(waveArgs({ id: "p-fe1", cycle: bad }), [filed("f1")], "f1"),
      WaveStartArgsError,
      `cycle=${bad} refuses at construction`,
    );
  }
  const ok = buildPartitionRecord(waveArgs({ id: "p-fe1ok", cycle: 2 ** 53 - 1 }), [filed("f1")], "f1").record;
  assert.equal(validatePartitionRecord(ok).ok, true, "2^53-1 mints and validates (builder/validator agreement)");
});

test("finite FE-2: snapshot total-size screen at builder and validator (undigestible totals refuse)", () => {
  const big40 = Array.from({ length: 40 }, (_, i) => `src/f${i}-` + "x".repeat(32 * 1024) + ".ts");
  const bigFiled = (id: string) => ({ kind: "audit-finding", id, ts: 0, episodeId: "ep-1", route: "code-fix", scopeRefs: big40, affectedNorm: null }) as never;
  assert.throws(
    () => buildPartitionRecord(waveArgs({ id: "p-fe2" }), [bigFiled("big1")], "big1"),
    WaveStartArgsError,
    "oversize-total partition refuses at construction",
  );
  const good = buildPartitionRecord(waveArgs({ id: "p-fe2ok" }), [filed("f1")], "f1").record;
  assert.equal(validatePartitionRecord(good).ok, true, "non-vacuity: clean record validates");
  const oversize = { ...good, episodeId: "e".repeat(700 * 1024), baseCommit: "b".repeat(700 * 1024) };
  assert.equal(validatePartitionRecord(oversize as never).ok, false, "oversize-total hand record refuses at the validator");
});

test("finite HE: validator refuses present-but-undefined taskId (digest funnel agreement)", () => {
  const good = buildPartitionRecord(waveArgs({ id: "p-he" }), [filed("f1")], "f1").record;
  assert.equal(validatePartitionRecord(good).ok, true, "non-vacuity: absent taskId validates");
  assert.equal(validatePartitionRecord({ ...good, taskId: undefined } as never).ok, false,
    "present-undefined taskId refuses (was: ok=true while digestOf threw)");
});
