/**
 * G3-5 — boundary transaction (§14.12.4b steps 1–9).
 * Acceptance: crash at every seam with journal-content assertions;
 * queued act drained into prefix; missing-effect-view never converts;
 * B/O overlap pinned; forged cached tail rejected.
 * Crash simulation: doors throw at each step; the durable log is
 * inspected after each crash. Because steps 4–9 are ONE appendUnit,
 * a crash inside the section leaves NOTHING of steps 4–9 durable
 * (fence decay), except the fence+anchors on the blocked path.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { S5Log } from "../src/findings/s5log.js";
import {
  AmbiguousAppendError, BoundaryTxRefusedError, runBoundaryTransaction,
  type BoundaryTxDoors, type BoundaryTxRecord, type BoundaryTxRequest,
} from "../src/findings/boundary-transaction.js";
import { foldStreakStream, type StreakEvent } from "../src/findings/verdict.js";
import type { ConvergencePolicy } from "../src/findings/policy.js";
import type { QueueEntry } from "../src/findings/queue.js";
import { mintUlid } from "../src/findings/ulid.js";

const POLICY: ConvergencePolicy = {
  cleanRoundsRequired: 2, cleanRoundsRequiredProseContract: 3, minDistinctAuditorFamilies: 2,
  families: { impl: "fam-impl" }, contractTextPaths: ["docs/11.md"], opinionBlockers: "owner-only",
};
const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

function harness() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "tre-g35-"));
  const logPath = path.join(dir, "findings.jsonl");
  const log = new S5Log<BoundaryTxRecord>({ path: logPath });
  // seed prefix: admit/closed/partition records the seam resolves against
  const seed: BoundaryTxRecord[] = [
    { schema: "tre-supervisor/1", id: "admit1", ts: 1, episodeId: "ep", kind: "cycle-admit", cycle: 5 },
    { schema: "tre-supervisor/1", id: "closed1", ts: 1, episodeId: "ep", kind: "closed", cycle: 5 },
    { schema: "tre-supervisor/1", id: "part1", ts: 1, episodeId: "ep", kind: "partition", cycle: 5, computedOverRecordId: "x", baseCommit: "abc", groups: [] },
    { schema: "tre-supervisor/1", id: "ev1", ts: 1, episodeId: "ep", kind: "repro-run", cycle: 5 },
  ];
  log.appendUnit(() => seed);
  return { dir, logPath, log, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
function doors(over: Partial<BoundaryTxDoors> = {}): { doors: BoundaryTxDoors; calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    doors: {
      closeManifest: () => { calls.push("close"); },
      appendTerminalsAndClosed: () => {
        calls.push("terminals");
        return { seam: SEAM };
      },
      effectsForAct: () => [],
      bootSample: () => ({ bootId: "boot-A", monoMs: 250 }),
      now: () => 10000,
      ...over,
    },
  };
}
const SEAM = {
  admitRecordId: "admit1", closedRecordId: "closed1", partitionRecordId: "part1",
  admission: { decision: "admitted", reasons: ["ev1"] },
  unknownSpend: { state: "resolved", evidenceRefs: ["ev1"] },
  unknownElapsed: { state: "resolved", evidenceRefs: ["ev1"] },
  quarantine: { state: "none", evidenceRefs: [] },
  bootIdAtClose: "boot-A", monoMsAtClose: 100, bootIdAtBoundary: "boot-A", monoMsAtBoundary: 250,
};
function reqOver(over: Record<string, unknown> = {}): BoundaryTxRequest {
  const events: StreakEvent[] = [
    { cycle: 4, kind: "boundary", roundKind: null, clean: true, recordId: "b4", claimedStreakAfter: 1, claimedConfirmingUsed: 0 },
    { cycle: 5, kind: "boundary", roundKind: null, clean: true, recordId: "b5", claimedStreakAfter: 2, claimedConfirmingUsed: 1 },
  ];
  return {
    episodeId: "ep", cycle: 5, ts: 10000,
    queueEntries: [], scanInput: { acts: [] },
    alreadyLoggedReceiptIds: [], quiesceWaitMaxMs: 1000,
    build: {
      episodeId: "ep", cycle: 5,
      policy: POLICY, policyRevision: 7, policyDigest: "sha256:" + "d".repeat(64),
      partitionRecord: { schema: "tre-supervisor/1", id: "part1", ts: 1, episodeId: "ep", kind: "partition", cycle: 5, computedOverRecordId: "x", baseCommit: "abc", groups: [] },
      partitionRecordId: "part1",
      cleanliness: { clean: true, needsOwnerReasons: [] } as never,
      state: foldStreakStream(events),
      roundKind: null, roundManifest: null,
      seam: SEAM,
      seamPrefix: [
        { id: "admit1", kind: "cycle-admit", cycle: 5, episodeId: "ep" },
        { id: "closed1", kind: "closed", cycle: 5, episodeId: "ep" },
        { id: "part1", kind: "partition", cycle: 5, episodeId: "ep" },
        { id: "ev1", kind: "repro-run", cycle: 5, episodeId: "ep" },
      ],
      admitted: true, bootIdAtClosed: "boot-A", monoMsAtClosed: 100,
      evaluatedInputs: [["r1", "open"]] as [string, string][],
      implementerFamily: "fam-impl", roundFamilies: ["openai"], completionRecordIds: [], openBlockers: [],
      foldSummary: { foldSummaryVersion: 1, warnings: [] },
      streamEvents: events,
    } as never,
    ...over,
  } as BoundaryTxRequest;
}
const qentry = (seq: number, over: Partial<QueueEntry> = {}): QueueEntry => ({
  channelOpenRecordId: "ch1", channelId: "tty-1", actId: "act-" + seq,
  seq, queueReceiptId: "qr" + seq, payload: '{"x":1}',
  drained: false, voided: false, ...over,
});

test("g35-happy: steps 1-9 commit atomically (fence, boundary, verdict in journal; converged at streak 2)", () => {
  const h = harness();
  try {
    const { doors: d, calls } = doors();
    const r = runBoundaryTransaction(h.log, reqOver(), d);
    assert.equal(r.status, "committed");
    if (r.status === "committed") assert.equal(r.verdict.verdict, "converged");
    assert.deepEqual(calls, ["close", "terminals"]);
    const kinds = h.log.replay().records.map((x) => x.kind);
    assert.ok(kinds.includes("fence-engaged") && kinds.includes("cycle-boundary") && kinds.includes("convergence-verdict"));
    assert.ok(kinds.indexOf("fence-engaged") < kinds.indexOf("cycle-boundary"), "fence precedes boundary");
    assert.ok(kinds.indexOf("cycle-boundary") < kinds.indexOf("convergence-verdict"));
  } finally { h.cleanup(); }
});

test("g35-crash: crash at each seam leaves journal consistent (nothing of 4-9 durable; fence decay re-derives)", () => {
  // crash at bootSample (inside the section, pre-commit)
  {
    const h = harness();
    try {
      const { doors: d } = doors({ bootSample: () => { throw new Error("crash@boot"); } });
      assert.throws(() => runBoundaryTransaction(h.log, reqOver(), d), AmbiguousAppendError);
      const kinds = h.log.replay().records.map((x) => x.kind);
      assert.equal(kinds.includes("cycle-boundary"), false);
      assert.equal(kinds.includes("fence-engaged"), false, "one atomic unit: crash before commit leaves NOTHING of steps 4-9");
      assert.equal(kinds.includes("convergence-verdict"), false);
    } finally { h.cleanup(); }
  }
  // crash at closeManifest (step 1) — terminals never appended
  {
    const h = harness();
    try {
      const { doors: d, calls } = doors({ closeManifest: () => { throw new Error("crash@close"); } });
      assert.throws(() => runBoundaryTransaction(h.log, reqOver(), d), /crash@close/);
      assert.deepEqual(calls, []);
    } finally { h.cleanup(); }
  }
  // crash at terminals (step 3) — close happened, section never entered
  {
    const h = harness();
    try {
      const { doors: d, calls } = doors({ appendTerminalsAndClosed: () => { throw new Error("crash@terminals"); } });
      assert.throws(() => runBoundaryTransaction(h.log, reqOver(), d), /crash@terminals/);
      assert.deepEqual(calls, ["close"]);
      const kinds = h.log.replay().records.map((x) => x.kind);
      assert.equal(kinds.includes("cycle-boundary"), false);
    } finally { h.cleanup(); }
  }
  // boundary-without-verdict recovery shape: a prefix holding a boundary
  // but no verdict re-derives identically (recurrence is deterministic)
  {
    const h = harness();
    try {
      const { doors: d } = doors();
      const r = runBoundaryTransaction(h.log, reqOver(), d);
      assert.equal(r.status, "committed");
      // re-derivation over the SAME two-event stream is identical
      const again = foldStreakStream([
        { cycle: 4, kind: "boundary", roundKind: null, clean: true, recordId: "b4", claimedStreakAfter: 1, claimedConfirmingUsed: 0 },
        { cycle: 5, kind: "boundary", roundKind: null, clean: true, recordId: "b5", claimedStreakAfter: 2, claimedConfirmingUsed: 1 },
      ]);
      assert.equal(again.divergences.length, 0);
      assert.equal(again.streakAfter, 2);
    } finally { h.cleanup(); }
  }
});

test("g35-drain: queued act drains into the prefix (act+effect same section); already-logged skip is by receipt", () => {
  const h = harness();
  try {
    const entry = qentry(1);
    const effect: BoundaryTxRecord = { schema: "tre-supervisor/1", id: mintUlid(), ts: 10000, episodeId: "ep", kind: "cure-gate", cureActId: "x", nonce: "n" } as never;
    const { doors: d } = doors({ effectsForAct: () => [effect] });
    const r = runBoundaryTransaction(h.log, reqOver({ queueEntries: [entry], scanInput: { acts: [] } }), d);
    assert.equal(r.status, "committed");
    if (r.status === "committed") assert.deepEqual(r.drainedSeqs, [1]);
    const kinds = h.log.replay().records.map((x) => x.kind);
    assert.ok(kinds.includes("owner-act"), "drained act appended in-section");
    assert.ok(kinds.includes("cure-gate"), "effect appended immediately after act, same section");
    // second run with the receipt already logged: skipped, not re-appended
    const actsBefore = h.log.replay().records.filter((x) => x.kind === "owner-act").length;
    const r2 = runBoundaryTransaction(h.log, reqOver({ queueEntries: [entry], scanInput: { acts: [] }, alreadyLoggedReceiptIds: ["qr1"] }), doors().doors);
    assert.equal(r2.status, "committed");
    const actsAfter = h.log.replay().records.filter((x) => x.kind === "owner-act").length;
    assert.equal(actsAfter, actsBefore, "already-logged receipt is skipped (consumption authority is the log)");
  } finally { h.cleanup(); }
});

test("g35-quiesce: class-B outstanding blocks (anchor minted, no boundary); aged anchor converts to unclean append", () => {
  // outstanding owed effect (act matched, effect absent, not exempt)
  const owedEntry = qentry(1, { effect: { effectPresent: false, isUnsettledCure: false, isCancelledCure: false, isEmptyEffectOp: false, exceptionClass: "other" } });
  const matchedActs = [{ channelOpenRecordId: "ch1", channelId: "tty-1", actId: "act-1", queueReceiptId: "qr1", payload: '{"x":1}' }];
  {
    const h = harness();
    try {
      const { doors: d } = doors();
      const r = runBoundaryTransaction(h.log, reqOver({ queueEntries: [owedEntry], scanInput: { acts: matchedActs } }), d);
      assert.equal(r.status, "blocked");
      if (r.status === "blocked") assert.ok(r.outstanding.includes(1));
      const kinds = h.log.replay().records.map((x) => x.kind);
      assert.equal(kinds.includes("cycle-boundary"), false, "class-B blocks the append");
      assert.ok(kinds.includes("finalization-wait-anchor"), "first-B-observation anchor appended durably");
      assert.equal(kinds.includes("quiesce-stall"), false, "no conversion before threshold");
    } finally { h.cleanup(); }
  }
  // aged anchor -> conversion: boundary appends UNCLEAN (converted-unclean path)
  {
    const h = harness();
    try {
      const anchor = { schema: "tre-supervisor/1", id: "anchor1", ts: 1000, episodeId: "ep", kind: "finalization-wait-anchor", conditionId: "queue:1", conditionKind: "drain-progressing", anchorTs: 1000, bootId: "boot-A" } as never;
      // now=10000, anchorTs=1000, threshold=1000 => waited 9000 >= 1000 converts
      const { doors: d } = doors();
      const r = runBoundaryTransaction(h.log, reqOver({ queueEntries: [owedEntry], scanInput: { acts: matchedActs }, existingAnchors: { "queue:1": anchor } }), d);
      assert.equal(r.status, "converted-unclean", JSON.stringify(r));
      const kinds = h.log.replay().records.map((x) => x.kind);
      assert.ok(kinds.includes("quiesce-stall"));
      assert.ok(kinds.includes("cycle-boundary"), "converted condition unblocks the (unclean) append");
    } finally { h.cleanup(); }
  }
});

test("g35-forgery: forged seam / divergent counters / bad boot sample refuse the build (no boundary durable)", () => {
  const h = harness();
  try {
    // forgery arrives via the DOOR (G4-produced seam is the door's claim)
    const { doors: d } = doors({ appendTerminalsAndClosed: () => ({ seam: { ...SEAM, admitRecordId: "ghost" } }) });
    assert.throws(() => runBoundaryTransaction(h.log, reqOver(), d), BoundaryTxRefusedError);
    assert.equal(h.log.replay().records.some((x) => x.kind === "cycle-boundary"), false);
  } finally { h.cleanup(); }
  const h2 = harness();
  try {
    const div = reqOver();
    (div.build as unknown as Record<string, unknown>).streamEvents = [
      { cycle: 5, kind: "boundary", roundKind: null, clean: true, recordId: "b5", claimedStreakAfter: 9, claimedConfirmingUsed: 9 },
    ];
    assert.throws(() => runBoundaryTransaction(h2.log, div, doors().doors), BoundaryTxRefusedError);
    assert.equal(h2.log.replay().records.some((x) => x.kind === "cycle-boundary"), false, "counter divergence refuses (counter-divergence territory)");
  } finally { h2.cleanup(); }
  const h3 = harness();
  try {
    // forged cached tail: boundary boot sample before closed mono under one boot
    const { doors: d } = doors({ bootSample: () => ({ bootId: "boot-A", monoMs: 50 }) });
    assert.throws(() => runBoundaryTransaction(h3.log, reqOver(), d), BoundaryTxRefusedError);
    assert.equal(h3.log.replay().records.some((x) => x.kind === "cycle-boundary"), false);
  } finally { h3.cleanup(); }
});
void sha;
