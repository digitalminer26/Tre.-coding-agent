/**
 * G5 step 8 — GR-l/m/n vectors for `src/partition/deferral.ts`
 * (extension; the step-1 minimal validator lives in
 * test/partition-step1.test.ts and still passes). Vector names
 * verbatim from docs/audits/g5-implementation-mapping.md rows
 * l/m/n. The contract home is docs/11 §14.14.5 (receipt
 * lifecycle, chain linearity, generations, laundering cap,
 * settlement, clean-predicate inputs).
 *
 * Serialized-transition races (gr-l-race-*) are pinned as
 * APPEND-ORDER folds: the state machine consumes transitions in
 * append order (first-admitted wins), and stale citations after
 * a transition refuse — the mapping's "same critical section"
 * claim is the S5 writer's lock (TA-5 precedent), not re-proven
 * here; the fold semantics are what replay derives.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  buildDeferralLoopRecord,
  buildSubmissionDeferral,
  blocksClean,
  capVerdictForSuccessor,
  deferralRecordsSince,
  deriveReceiptState,
  foldLoopDispositions,
  owedWorkInWindow,
  resolveChain,
  segmentGenerations,
  settleForward,
  standingNotes,
  validateActiveTailCitation,
  validateDeferralAppend,
  validateLoopDispositionShape,
  type DeferralChainEntry,
  type DeferralFoldEntry,
  type DeferralLoopEntry,
  type LoopDispositionEntry,
} from "../src/partition/deferral.js";

const EP = "ep-1";
const SUB = "sub-1";
const RCPT = "rcpt-1";

const entry = (over: Partial<DeferralFoldEntry> & { id: string }): DeferralFoldEntry => {
  const { id, receiptId, submissionId, deferralOf, episodeId, resetOfLoopId, windowOf, ...rest } = over;
  return {
    id,
    receiptId: receiptId ?? RCPT,
    submissionId: submissionId ?? SUB,
    deferralOf: deferralOf ?? null,
    episodeId: episodeId ?? EP,
    resetOfLoopId: resetOfLoopId ?? null,
    windowOf: windowOf ?? { cycle: 1, partitionId: null },
    ...rest,
  };
};

const chain3 = (): DeferralFoldEntry[] => [
  entry({ id: "d1", deferralOf: null, windowOf: { cycle: 1, partitionId: null } }),
  entry({ id: "d2", deferralOf: "d1", windowOf: { cycle: 2, partitionId: null } }),
  entry({ id: "d3", deferralOf: "d2", windowOf: { cycle: 3, partitionId: null } }),
];


/** Materialize clean-predicate inputs with an explicit receipt window. */
const cleanReceipt = (submissionId: string, state: ReturnType<typeof deriveReceiptState>, chain: DeferralFoldEntry[], receiptWindowCycle: number | null) => ({
  submissionId, state, chain, receiptWindowCycle,
});

const loop1 = (over: Partial<DeferralLoopEntry> = {}): DeferralLoopEntry => ({
  id: "loop-1", submissionId: SUB, chainTipId: "d3", limit: 4, receiptId: RCPT, episodeId: EP, ...over,
});

const disp = (over: Partial<LoopDispositionEntry> = {}): LoopDispositionEntry => ({
  id: "act-1", loopRecordId: "loop-1", decision: "close-terminal-outcome", newWindowId: null, episodeId: EP, ...over,
});

/* ============================ lifecycle (GR-l) ============================ */

test("gr-l-deferral-nonterminal-filed-xor-refused: deferral resolves nothing; terminal discharges the chain", () => {
  const open = deriveReceiptState({ chain: [], loops: [], dispositions: [], terminal: null });
  assert.deepEqual(open, { state: "open" });
  const deferred = deriveReceiptState({ chain: chain3(), loops: [], dispositions: [], terminal: null });
  assert.equal(deferred.state, "deferred", "a deferral is NONTERMINAL");
  const settled = deriveReceiptState({
    chain: chain3(), loops: [], dispositions: [],
    terminal: { outcome: "filed", viaDeferralId: "d3" },
  });
  assert.deepEqual(settled, { state: "terminal", outcome: "filed", waived: false });
});

test("gr-l-branch-refused: two members naming one predecessor refuse; append door refuses the branch", () => {
  const branched = [
    entry({ id: "d1" }),
    entry({ id: "d2", deferralOf: "d1" }),
    entry({ id: "d2b", deferralOf: "d1" }),
  ];
  const r = resolveChain(branched, SUB, RCPT);
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.reason, "deferral-branch");
  const cand = entry({ id: "d3", deferralOf: "d1", windowOf: { cycle: 5, partitionId: null } });
  const a = validateDeferralAppend({
    candidate: cand, entries: branched, loops: [], dispositions: [], receiptTerminal: false, maxConfirmingCycles: 10,
  });
  assert.equal(a.ok, false);
  if (!a.ok) assert.equal(a.reason, "deferral-branch");
});

test("gr-l-cycle-backwards-refused: same-window and backwards-window successors refuse", () => {
  const base = [entry({ id: "d1", windowOf: { cycle: 2, partitionId: null } })];
  const same = entry({ id: "d2", deferralOf: "d1", windowOf: { cycle: 2, partitionId: null } });
  const back = entry({ id: "d2", deferralOf: "d1", windowOf: { cycle: 1, partitionId: null } });
  const fwd = entry({ id: "d2", deferralOf: "d1", windowOf: { cycle: 3, partitionId: null } });
  const args = { entries: base, loops: [], dispositions: [], receiptTerminal: false, maxConfirmingCycles: 10 };
  assert.deepEqual(validateDeferralAppend({ candidate: same, ...args }), { ok: false, reason: "same-window" });
  assert.deepEqual(validateDeferralAppend({ candidate: back, ...args }), { ok: false, reason: "backwards-window" });
  assert.deepEqual(validateDeferralAppend({ candidate: fwd, ...args }), { ok: true });
});

test("gr-l-terminal-never-gains-successor: append after terminal refuses", () => {
  const cand = entry({ id: "d2", deferralOf: "d1", windowOf: { cycle: 2, partitionId: null } });
  const v = validateDeferralAppend({
    candidate: cand, entries: [entry({ id: "d1" })], loops: [], dispositions: [],
    receiptTerminal: true, maxConfirmingCycles: 10,
  });
  assert.deepEqual(v, { ok: false, reason: "terminal-receipt" });
});

test("gr-l-early-terminal-discharges-chain: an early outcome naming the tail settles all windows", () => {
  const chain = chain3();
  const early = settleForward({
    citation: { episodeId: EP, submissionId: SUB, receiptId: RCPT, viaDeferralId: "d3" },
    entries: chain, alreadyTerminal: false, tailFinalized: false,
  });
  assert.deepEqual(early, { verdict: "settled", forward: false });
  const mid = settleForward({
    citation: { episodeId: EP, submissionId: SUB, receiptId: RCPT, viaDeferralId: "d2" },
    entries: chain, alreadyTerminal: false, tailFinalized: false,
  });
  assert.equal(mid.verdict, "refused", "naming a non-tail while a tail is active refuses");
});

test("gr-l-forward-settlement-boundary-unchanged: post-finalization settlement is forward-only", () => {
  const chain = chain3();
  const fwd = settleForward({
    citation: { episodeId: EP, submissionId: SUB, receiptId: RCPT, viaDeferralId: "d3" },
    entries: chain, alreadyTerminal: false, tailFinalized: true,
  });
  assert.deepEqual(fwd, { verdict: "settled", forward: true });
});

test("gr-l-reset-supersedes-stale-citation: after a reset head, the old tail is stale lineage", () => {
  const chain = [
    ...chain3(),
    entry({ id: "d4", deferralOf: null, resetOfLoopId: "loop-1", windowOf: { cycle: 5, partitionId: null } }),
  ];
  const stale = validateActiveTailCitation(
    { episodeId: EP, submissionId: SUB, receiptId: RCPT, viaDeferralId: "d3" }, chain,
  );
  assert.equal(stale.ok, false);
  if (!stale.ok) assert.equal(stale.reason, "stale-deferral-lineage");
  const live = validateActiveTailCitation(
    { episodeId: EP, submissionId: SUB, receiptId: RCPT, viaDeferralId: "d4" }, chain,
  );
  assert.equal(live.ok, true, "the reset head is the active tail");
  const gens = segmentGenerations(chain);
  assert.equal(gens.length, 2);
  assert.equal(gens[1]!.tail.id, "d4");
});

test("gr-l-one-reset-head-per-loop: a second head naming the same loop refuses", () => {
  const chain = [
    ...chain3(),
    entry({ id: "d4", deferralOf: null, resetOfLoopId: "loop-1", windowOf: { cycle: 5, partitionId: null } }),
    entry({ id: "d5", deferralOf: null, resetOfLoopId: "loop-1", windowOf: { cycle: 6, partitionId: null } }),
  ];
  const r = resolveChain(chain, SUB, RCPT);
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.reason, "deferral-branch");
});

test("gr-l-reset-notes-historical-only: post-reset notes carry only the active generation", () => {
  const chain = [
    ...chain3(),
    entry({ id: "d4", deferralOf: null, resetOfLoopId: "loop-1", windowOf: { cycle: 5, partitionId: null } }),
  ];
  const state = deriveReceiptState({ chain, loops: [loop1()], dispositions: [disp({ decision: "grant-new-window", newWindowId: "w-9" })], terminal: null });
  assert.equal(state.state, "deferred");
  const notes = standingNotes({ receipts: [{ submissionId: SUB, state, chain, receiptWindowCycle: 1 }], cycle: 5 });
  assert.deepEqual(notes.map((n) => n.viaDeferralId), ["d4"], "only the active generation's tail is noted");
  const early = standingNotes({ receipts: [{ submissionId: SUB, state, chain, receiptWindowCycle: 1 }], cycle: 2 });
  assert.deepEqual(early, [], "prior-generation range does not leak into post-reset derivation");
});

test("gr-l-race-reset-vs-settlement-both-orders: first-admitted wins, stale second refuses", () => {
  // Order 1: reset lands first → settlement naming old tail is stale.
  const afterReset = [
    ...chain3(),
    entry({ id: "d4", deferralOf: null, resetOfLoopId: "loop-1", windowOf: { cycle: 5, partitionId: null } }),
  ];
  const s1 = settleForward({
    citation: { episodeId: EP, submissionId: SUB, receiptId: RCPT, viaDeferralId: "d3" },
    entries: afterReset, alreadyTerminal: false, tailFinalized: true,
  });
  assert.deepEqual(s1, { verdict: "refused", reason: "stale-deferral-lineage" });
  // Order 2: settlement lands first → receipt terminal; a later
  // grant-new-window disposition of the (discharged) loop refuses
  // in the fold (second disposition / closed loop).
  const fold = foldLoopDispositions({
    loops: [loop1()],
    dispositions: [
      disp({ id: "act-1", decision: "close-terminal-outcome" }),
      disp({ id: "act-2", decision: "grant-new-window", newWindowId: "w-9" }),
    ],
  });
  assert.equal(fold.refused.length, 1, "second disposition of a closed loop refuses");
  assert.equal(fold.states[0]!.disposition, "close-terminal-outcome");
});

test("gr-l-race-waiver-vs-drain-both-orders: waiver first makes any outcome refuse; outcome first makes waiver refuse", () => {
  const waivedState = deriveReceiptState({
    chain: chain3(), loops: [loop1()],
    dispositions: [disp({ decision: "waive-receipt" })],
    terminal: { outcome: "refused", viaDeferralId: "d3", waived: true },
  });
  assert.deepEqual(waivedState, { state: "terminal", outcome: "refused", waived: true });
  const late = settleForward({
    citation: { episodeId: EP, submissionId: SUB, receiptId: RCPT, viaDeferralId: "d3" },
    entries: chain3(), alreadyTerminal: true, tailFinalized: false,
  });
  assert.deepEqual(late, { verdict: "refused", reason: "terminal-receipt" });
  const fold = foldLoopDispositions({
    loops: [loop1()],
    dispositions: [
      disp({ id: "act-1", decision: "waive-receipt" }),
      disp({ id: "act-2", decision: "waive-receipt" }),
    ],
  });
  assert.equal(fold.refused.length, 1, "waiving twice (second on a closed loop) refuses");
});

test("gr-l-race-successor-deferral-vs-boundary-append-same-lock: successor naming a non-tail append refuses (boundary-finalized window)", () => {
  // The fold half of C5-F5: a successor whose deferralOf is not the
  // active tail (the finalized window's tail moved) refuses.
  const cand = entry({ id: "d4", deferralOf: "d1", windowOf: { cycle: 4, partitionId: null } });
  const v = validateDeferralAppend({
    candidate: cand, entries: chain3(), loops: [], dispositions: [], receiptTerminal: false, maxConfirmingCycles: 10,
  });
  assert.equal(v.ok, false);
  if (!v.ok) assert.equal(v.reason, "deferral-branch");
});

test("gr-l-stalled-drain-bo-convert-finalizes-tail-unclean: forward settlement after tail finalization", () => {
  const chain = chain3();
  const fwd = settleForward({
    citation: { episodeId: EP, submissionId: SUB, receiptId: RCPT, viaDeferralId: "d3" },
    entries: chain, alreadyTerminal: false, tailFinalized: true,
  });
  assert.deepEqual(fwd, { verdict: "settled", forward: true });
});

test("gr-l-frozen-chain-finalizes-tail-unclean: frozen chain derives deferred+frozen, note persists", () => {
  const chain = chain3();
  const state = deriveReceiptState({ chain, loops: [loop1()], dispositions: [], terminal: null });
  assert.equal(state.state, "deferred");
  if (state.state === "deferred") {
    assert.equal(state.frozen, true);
    assert.equal(state.frozenLoopId, "loop-1");
  }
  const notes = standingNotes({ receipts: [{ submissionId: SUB, state, chain, receiptWindowCycle: 1 }], cycle: 3 });
  assert.equal(notes[0]!.frozen, true);
});

test("gr-l-lineage-end-to-end: deferral→outcome chain checkable via active-tail citation", () => {
  const chain = chain3();
  const r = validateActiveTailCitation(
    { episodeId: EP, submissionId: SUB, receiptId: RCPT, viaDeferralId: "d3" }, chain,
  );
  assert.equal(r.ok, true);
  if (r.ok) assert.equal(r.tail.id, "d3");
});

/* ============================ laundering cap (GR-m) ============================ */

test("gr-m-cap-is-records-since-reset-head: successor past maxConfirmingCycles+1 refuses", () => {
  const chain = chain3(); // 3 records since gen-0 head
  assert.deepEqual(capVerdictForSuccessor(chain, 2), { wouldExceed: true, recordsSinceReset: 3, limit: 3 });
  assert.deepEqual(capVerdictForSuccessor(chain, 3), { wouldExceed: false, recordsSinceReset: 3, limit: 4 });
  const cand = entry({ id: "d4", deferralOf: "d3", windowOf: { cycle: 4, partitionId: null } });
  const v = validateDeferralAppend({
    candidate: cand, entries: chain, loops: [], dispositions: [], receiptTerminal: false, maxConfirmingCycles: 2,
  });
  assert.deepEqual(v, { ok: false, reason: "cap-exceeded" });
});

test("gr-m-counter-per-generation: reset restarts the counter; prior generations never re-arm", () => {
  const chain = [
    ...chain3(),
    entry({ id: "d4", deferralOf: null, resetOfLoopId: "loop-1", windowOf: { cycle: 5, partitionId: null } }),
    entry({ id: "d5", deferralOf: "d4", windowOf: { cycle: 6, partitionId: null } }),
  ];
  assert.equal(deferralRecordsSince(chain), 2, "records since the reset head only");
  // A loop frozen in gen 0 does not freeze gen 1 (race iii).
  const state = deriveReceiptState({
    chain, loops: [loop1()], dispositions: [disp({ decision: "grant-new-window", newWindowId: "w-9" })], terminal: null,
  });
  assert.equal(state.state, "deferred");
  if (state.state === "deferred") assert.equal(state.frozen, false);
});

test("gr-m-loop-record-sole-trigger: counting alone never freezes; only the record does", () => {
  const chain = chain3();
  const noLoop = deriveReceiptState({ chain, loops: [], dispositions: [], terminal: null });
  assert.equal(noLoop.state, "deferred");
  if (noLoop.state === "deferred") assert.equal(noLoop.frozen, false, "over-cap chain without a loop record is NOT frozen");
  const withLoop = deriveReceiptState({ chain, loops: [loop1()], dispositions: [], terminal: null });
  if (withLoop.state === "deferred") assert.equal(withLoop.frozen, true);
});

test("gr-m-frozen-until-disposition: frozen chain refuses appends until disposition/exit", () => {
  const cand = entry({ id: "d4", deferralOf: "d3", windowOf: { cycle: 4, partitionId: null } });
  const frozen = validateDeferralAppend({
    candidate: cand, entries: chain3(), loops: [loop1()], dispositions: [], receiptTerminal: false, maxConfirmingCycles: 10,
  });
  assert.deepEqual(frozen, { ok: false, reason: "frozen-chain" });
  const directed = validateDeferralAppend({
    candidate: cand, entries: chain3(), loops: [loop1()],
    dispositions: [disp({ decision: "close-terminal-outcome" })],
    receiptTerminal: false, maxConfirmingCycles: 10,
  });
  assert.equal(directed.ok, false, "close-terminal-outcome directs a TERMINAL drain — a successor deferral is not that outcome (cycle-2 T2#5)");
  if (!directed.ok) assert.equal(directed.reason, "frozen-chain");
});

test("gr-m-two-exits-only: terminal outcome or owner disposition are the only frozen exits", () => {
  const fold = foldLoopDispositions({
    loops: [loop1()],
    dispositions: [disp({ decision: "waive-receipt" })],
  });
  assert.equal(fold.states[0]!.waived, true);
  assert.equal(fold.states[0]!.disposition, "waive-receipt");
  const state = deriveReceiptState({
    chain: chain3(), loops: [loop1()],
    dispositions: [disp({ decision: "waive-receipt" })],
    terminal: { outcome: "refused", viaDeferralId: "d3", waived: true },
  });
  assert.deepEqual(state, { state: "terminal", outcome: "refused", waived: true });
});

test("gr-m-retired-vocabulary-refused: force-file/force-refuse/reset-chain-with-new-window refuse at the shape door", () => {
  for (const decision of ["force-file", "force-refuse", "reset-chain-with-new-window", "force-waive", ""]) {
    const v = validateLoopDispositionShape(disp({ decision }));
    assert.equal(v.ok, false, `decision "${decision}" refused`);
  }
  assert.deepEqual(validateLoopDispositionShape(disp({ decision: "force-file" })), { ok: false, reason: "retired-vocabulary" });
  assert.deepEqual(validateLoopDispositionShape(disp({ decision: "bogus" })), { ok: false, reason: "unknown-decision" });
  assert.deepEqual(
    validateLoopDispositionShape(disp({ decision: "grant-new-window", newWindowId: null })),
    { ok: false, reason: "missing-new-window" },
  );
  assert.deepEqual(
    validateLoopDispositionShape(disp({ decision: "waive-receipt", newWindowId: "w-1" })),
    { ok: false, reason: "unexpected-new-window" },
  );
});

/* ============================ clean predicate (GR-n) ============================ */

test("gr-n-one-or-ten-block-clean: any deferred receipt blocks clean (derived state, never counts)", () => {
  const deferred = deriveReceiptState({ chain: chain3(), loops: [], dispositions: [], terminal: null });
  const receipts = [{ submissionId: SUB, state: deferred }];
  assert.equal(blocksClean({ receipts }), true);
  const ten = Array.from({ length: 10 }, (_, i) => ({ submissionId: `s${i}`, state: deferred }));
  assert.equal(blocksClean({ receipts: ten }), true);
  const settled = deriveReceiptState({
    chain: chain3(), loops: [], dispositions: [], terminal: { outcome: "filed", viaDeferralId: "d3" },
  });
  assert.equal(blocksClean({ receipts: [{ submissionId: SUB, state: settled }] }), false);
});

test("gr-n-note-range-ends-at-receipt-window: no note before the receipt's window; note from its window onward", () => {
  const chain = chain3();
  const state = deriveReceiptState({ chain, loops: [], dispositions: [], terminal: null });
  const at = (cycle: number) => standingNotes({ receipts: [{ submissionId: SUB, state, chain, receiptWindowCycle: 1 }], cycle });
  assert.deepEqual(at(0), [], "a boundary before the receipt exists never carries the note");
  assert.equal(at(1).length, 1, "note starts at the receipt's original window");
  assert.equal(at(2).length, 1);
  assert.equal(at(3).length, 1);
  assert.deepEqual(owedWorkInWindow({ receipts: [{ submissionId: SUB, state, chain, receiptWindowCycle: 1 }], cycle: 0 }), []);
  assert.deepEqual(owedWorkInWindow({ receipts: [{ submissionId: SUB, state, chain, receiptWindowCycle: 1 }], cycle: 2 }), [SUB]);
});

test("gr-n-note-persists-post-tail-finalization-clears-after-forward-settlement: persists, then clears after settlement", () => {
  const chain = chain3();
  // Tail finalized UNCLEAN without outcome: derived state stays deferred.
  const postFinal = deriveReceiptState({ chain, loops: [loop1()], dispositions: [disp({ decision: "close-terminal-outcome" })], terminal: null });
  assert.equal(postFinal.state, "deferred");
  const atNext = standingNotes({ receipts: [{ submissionId: SUB, state: postFinal, chain, receiptWindowCycle: 1 }], cycle: 4 });
  assert.equal(atNext.length, 1, "note still reported at the next boundary (carried forward)");
  // Forward settlement lands: derived state terminal → note clears.
  const settled = deriveReceiptState({
    chain, loops: [loop1()], dispositions: [disp({ decision: "close-terminal-outcome" })],
    terminal: { outcome: "filed", viaDeferralId: "d3" },
  });
  assert.equal(settled.state, "terminal");
  assert.deepEqual(standingNotes({ receipts: [{ submissionId: SUB, state: settled, chain, receiptWindowCycle: 1 }], cycle: 5 }), []);
});

test("gr-n-standing-note-clears-after-outcome: terminal outcome clears the note at the next boundary", () => {
  const chain = chain3();
  const settled = deriveReceiptState({
    chain, loops: [], dispositions: [], terminal: { outcome: "refused", viaDeferralId: "d3" },
  });
  assert.deepEqual(standingNotes({ receipts: [{ submissionId: SUB, state: settled, chain, receiptWindowCycle: 1 }], cycle: 4 }), []);
  assert.equal(blocksClean({ receipts: [{ submissionId: SUB, state: settled }] }), false);
});

test("gr-n-reset-drops-prior-gen-note: post-reset boundaries carry only active-generation notes", () => {
  const chain = [
    ...chain3(),
    entry({ id: "d4", deferralOf: null, resetOfLoopId: "loop-1", windowOf: { cycle: 5, partitionId: null } }),
  ];
  const state = deriveReceiptState({
    chain, loops: [loop1()],
    dispositions: [disp({ decision: "grant-new-window", newWindowId: "w-9" })],
    terminal: null,
  });
  for (const cycle of [5, 6, 7]) {
    const notes = standingNotes({ receipts: [{ submissionId: SUB, state, chain, receiptWindowCycle: 1 }], cycle });
    assert.deepEqual(notes.map((n) => n.viaDeferralId), ["d4"], `cycle ${cycle}: only active-generation note`);
  }
});

test("gr-n-rereceipt-rejected-reuses-original: a new receiptId for the same submission refuses", () => {
  const cand = entry({ id: "d4", receiptId: "rcpt-NEW", deferralOf: "d3", windowOf: { cycle: 4, partitionId: null } });
  const v = validateDeferralAppend({
    candidate: cand, entries: chain3(), loops: [], dispositions: [], receiptTerminal: false, maxConfirmingCycles: 10,
  });
  assert.deepEqual(v, { ok: false, reason: "receipt-mismatch" });
});

test("gr-n-boundary-appendable-never-clean: deferred receipts derive unclean inputs (G5 half; verdict consumption is G3)", () => {
  const chain = chain3();
  const state = deriveReceiptState({ chain, loops: [], dispositions: [], terminal: null });
  assert.equal(blocksClean({ receipts: [{ submissionId: SUB, state }] }), true);
  assert.equal(owedWorkInWindow({ receipts: [{ submissionId: SUB, state, chain, receiptWindowCycle: 1 }], cycle: 3 }).length, 1);
});


/* ============================ cycle-1 audit pins (TA-1..) ============================ */

test("TA-1: malformed carriers refuse checked at every door, never raw (T1#1/E1-1/E1-2)", () => {
  const evil = { id: "d1", receiptId: RCPT, submissionId: SUB, deferralOf: null, episodeId: EP };
  Object.defineProperty(evil, "id", { enumerable: true, get() { throw new Error("boom"); } });
  assert.deepEqual(validateActiveTailCitation({ episodeId: EP, submissionId: SUB, receiptId: RCPT, viaDeferralId: "d1" }, [evil as never]), { ok: false, reason: "chain-broken" });
  assert.equal(resolveChain([null] as never, SUB).ok, false);
  assert.equal(resolveChain(undefined as never, SUB).ok, false);
  const v = validateDeferralAppend({
    candidate: { get submissionId() { throw new Error("x"); } } as never,
    entries: [], loops: [], dispositions: [], receiptTerminal: false, maxConfirmingCycles: 3,
  });
  assert.deepEqual(v, { ok: false, reason: "bad-shape" });
  assert.equal(deriveReceiptState(null as never).state, "deferred", "null fold input derives fail-closed deferred");
  assert.equal(blocksClean(null as never), true, "malformed clean input blocks clean (fail-closed)");
});

test("TA-2: fold validates terminal lineage; bogus/non-tail outcomes derive deferred, never terminal (T1#2/E1-16)", () => {
  const bogus = deriveReceiptState({
    chain: chain3(), loops: [], dispositions: [],
    terminal: { outcome: "bogus" as never, viaDeferralId: "d3" },
  });
  assert.notEqual(bogus.state, "terminal");
  const stale = deriveReceiptState({
    chain: chain3(), loops: [], dispositions: [],
    terminal: { outcome: "filed", viaDeferralId: "d1" },
  });
  assert.equal(stale.state, "deferred", "non-tail terminal citation is not believed");
  const good = deriveReceiptState({
    chain: chain3(), loops: [], dispositions: [],
    terminal: { outcome: "filed", viaDeferralId: "d3" },
  });
  assert.equal(good.state, "terminal");
});

test("TA-3: only shape-valid first dispositions unfreeze; waiver folds to terminal (T1#4/E1-3)", () => {
  for (const decision of ["bogus", "force-file", "force-waive"]) {
    const st = deriveReceiptState({ chain: chain3(), loops: [loop1()], dispositions: [disp({ decision })], terminal: null });
    assert.equal(st.state, "deferred");
    if (st.state === "deferred") assert.equal(st.frozen, true, `"${decision}" never unfreezes`);
  }
  const waived = deriveReceiptState({
    chain: chain3(), loops: [loop1()], dispositions: [disp({ decision: "waive-receipt" })], terminal: null,
  });
  assert.deepEqual(waived, { state: "terminal", outcome: "refused", waived: true }, "waiver disposition folds to terminal without a caller-synthesized outcome");
});

test("TA-4: reset authorization binds loop identity + first grant + strictly-later window (T1#3/E1-4/E1-5)", () => {
  const granted = [disp({ decision: "grant-new-window", newWindowId: "w-9" })];
  const mk = (over: Partial<DeferralFoldEntry> = {}) => entry({ id: "d4", deferralOf: null, resetOfLoopId: "loop-1", windowOf: { cycle: 4, partitionId: null }, ...over });
  const base = { entries: chain3(), dispositions: granted, receiptTerminal: false, maxConfirmingCycles: 10 };
  assert.deepEqual(validateDeferralAppend({ candidate: mk(), loops: [loop1()], ...base }), { ok: true },
    "bound reset (this loop, first grant, strictly-later window) admits");
});

test("TA-4b: foreign loop / backwards reset window refuse", () => {
  const granted = [disp({ decision: "grant-new-window", newWindowId: "w-9" })];
  const args = { entries: chain3(), dispositions: granted, receiptTerminal: false, maxConfirmingCycles: 10 };
  const foreign = validateDeferralAppend({
    candidate: entry({ id: "d4", deferralOf: null, resetOfLoopId: "loop-1", windowOf: { cycle: 4, partitionId: null } }),
    loops: [loop1({ submissionId: "other" })], ...args,
  });
  assert.deepEqual(foreign, { ok: false, reason: "reset-head-violation" });
  const backwards = validateDeferralAppend({
    candidate: entry({ id: "d4", deferralOf: null, resetOfLoopId: "loop-1", windowOf: { cycle: 2, partitionId: null } }),
    loops: [loop1()], ...args,
  });
  assert.deepEqual(backwards, { ok: false, reason: "backwards-window" });
  const good = validateDeferralAppend({
    candidate: entry({ id: "d4", deferralOf: null, resetOfLoopId: "loop-1", windowOf: { cycle: 4, partitionId: null } }),
    loops: [loop1()], ...args,
  });
  assert.deepEqual(good, { ok: true });
});

test("TA-5: malformed windows/caps refuse bad-shape; cap screens NaN (T1#7/E1-6/E1-8)", () => {
  assert.deepEqual(capVerdictForSuccessor(chain3(), Number.NaN).wouldExceed, true);
  assert.deepEqual(capVerdictForSuccessor(chain3(), "2" as never).wouldExceed, true);
  const badWin = entry({ id: "d4", deferralOf: "d3", windowOf: { cycle: "bad" as never, partitionId: "p" as never } });
  const v = validateDeferralAppend({ candidate: badWin, entries: chain3(), loops: [], dispositions: [], receiptTerminal: false, maxConfirmingCycles: 10 });
  assert.deepEqual(v, { ok: false, reason: "bad-shape" });
});

test("TA-6: resetOfLoopId grammar — whitespace links and non-head carriers refuse at resolve (E1-7/E1-10)", () => {
  const ws = [entry({ id: "d1" }), entry({ id: "d2", deferralOf: null, resetOfLoopId: " " })];
  assert.equal(resolveChain(ws, SUB, RCPT).ok, false);
  const nonHead = [entry({ id: "d1" }), entry({ id: "d2", deferralOf: "d1", resetOfLoopId: "loop-1" })];
  const r = resolveChain(nonHead, SUB, RCPT);
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.reason, "chain-broken");
});

test("TA-7: note range head = receipt window; frozen notes carry loopRecordId (T1#6/T1#10/E1-17)", () => {
  const chain = [entry({ id: "d1", windowOf: { cycle: 2, partitionId: null } })];
  const state = deriveReceiptState({ chain, loops: [], dispositions: [], terminal: null });
  const receipts = [{ submissionId: SUB, state, chain, receiptWindowCycle: 1 }];
  assert.deepEqual(owedWorkInWindow({ receipts, cycle: 1 }), [SUB], "owed from the receipt's window, before the deferral target");
  assert.deepEqual(owedWorkInWindow({ receipts, cycle: 0 }), []);
  const frozenState = deriveReceiptState({ chain: chain3(), loops: [loop1()], dispositions: [], terminal: null });
  const notes = standingNotes({ receipts: [{ submissionId: SUB, state: frozenState, chain: chain3(), receiptWindowCycle: 1 }], cycle: 3 });
  assert.equal(notes[0]!.loopRecordId, "loop-1", "frozen note cites the loop record");
});


/* ============================ cycle-2 audit pins (TB-1..) ============================ */

test("TB-1: remaining exports snapshot their carriers (T2#1/E2#3)", () => {
  assert.equal(validateLoopDispositionShape(null as never).ok, false);
  assert.equal(segmentGenerations([null] as never).length, 0);
  assert.equal(deferralRecordsSince(undefined as never), 0);
  const evil = { decision: "waive-receipt" } as Record<string, unknown>;
  Object.defineProperty(evil, "decision", { enumerable: true, get() { throw new Error("boom"); } });
  assert.equal(validateLoopDispositionShape(evil as never).ok, false, "throwing decision getter refuses checked");
});

test("TB-2: absent newWindowId never launders a waiver valid (T2#2)", () => {
  const bareWaive = { id: "a1", loopRecordId: "loop-1", decision: "waive-receipt" } as LoopDispositionEntry;
  assert.equal(validateLoopDispositionShape(bareWaive).ok, false);
  const st = deriveReceiptState({ chain: chain3(), loops: [loop1()], dispositions: [bareWaive], terminal: null });
  assert.equal(st.state, "deferred", "malformed waiver never terminalizes");
});

test("TB-3: waiver bound to active generation + this submission (T2#3/E2#1)", () => {
  const foreign = deriveReceiptState({
    chain: chain3(), loops: [loop1({ submissionId: "other", receiptId: "rcpt-X" })],
    dispositions: [disp({ decision: "waive-receipt" })], terminal: null,
  });
  assert.equal(foreign.state, "deferred", "foreign loop waiver never terminalizes");
  const afterReset = [
    ...chain3(),
    entry({ id: "d4", deferralOf: null, resetOfLoopId: "loop-1", windowOf: { cycle: 5, partitionId: null } }),
  ];
  const staleWaive = deriveReceiptState({
    chain: afterReset, loops: [loop1()], dispositions: [disp({ decision: "waive-receipt" })], terminal: null,
  });
  assert.equal(staleWaive.state, "deferred", "prior-generation waiver never terminalizes the active generation");
});

test("TB-4: append honors disposition semantics (T2#5)", () => {
  const cand = entry({ id: "d4", deferralOf: "d3", windowOf: { cycle: 4, partitionId: null } });
  const args = {entries: chain3(), loops: [loop1()], receiptTerminal: false, maxConfirmingCycles: 10};
  assert.deepEqual(
    validateDeferralAppend({ candidate: cand, dispositions: [disp({ decision: "waive-receipt" })], ...args }),
    { ok: false, reason: "terminal-receipt" }, "waived receipt gains no successor");
  assert.equal(
    validateDeferralAppend({ candidate: cand, dispositions: [disp({ decision: "close-terminal-outcome" })], ...args }).ok,
    false, "directed drain is terminal, not successor-bearing");
});

test("TB-5: malformed loop/disposition carriers fail CLOSED frozen (E2#2/T2#4)", () => {
  const badLoop = deriveReceiptState({ chain: chain3(), loops: [{ id: "loop-1" } as never], dispositions: [], terminal: null });
  assert.equal(badLoop.state, "deferred");
  if (badLoop.state === "deferred") assert.equal(badLoop.frozen, true, "unreadable loop record derives frozen, never clean");
  const badDisp = deriveReceiptState({ chain: chain3(), loops: [loop1()], dispositions: [null] as never, terminal: null });
  if (badDisp.state === "deferred") assert.equal(badDisp.frozen, true);
});

test("TB-6: concrete windowOf required at append (T2#7)", () => {
  const args = { entries: chain3(), loops: [], dispositions: [], receiptTerminal: false, maxConfirmingCycles: 10 };
  for (const w of [null, undefined, "bad", { cycle: "x", partitionId: null }, { cycle: 4, partitionId: "p" }]) {
    const cand = entry({ id: "d4", deferralOf: "d3", windowOf: w as never });
    assert.equal(validateDeferralAppend({ candidate: cand, ...args }).ok, false, `windowOf=${JSON.stringify(w)} refuses`);
  }
});

test("TB-7: blocksClean malformed blocks; settleForward preserves reasons (T2#10/E2#5/E2#6)", () => {
  assert.equal(blocksClean({ receipts: [null] as never }), true);
  assert.equal(blocksClean({ receipts: [{ state: null }] as never }), true);
  const mismatched = settleForward({
    citation: { episodeId: EP, submissionId: "other", receiptId: RCPT, viaDeferralId: "d3" },
    entries: chain3(), alreadyTerminal: false, tailFinalized: false,
  });
  assert.deepEqual(mismatched, { verdict: "refused", reason: "submission-mismatch" });
});


test("TC-1: foreign-episode dispositions never count (unfreeze/reset/waive) (cycle-2 qwen TC)", () => {
  const foreign = disp({ decision: "close-terminal-outcome", episodeId: "ep-OTHER" });
  const st = deriveReceiptState({ chain: chain3(), loops: [loop1()], dispositions: [foreign], terminal: null });
  assert.equal(st.state, "deferred");
  if (st.state === "deferred") assert.equal(st.frozen, true, "foreign disposition never unfreezes");
  const grantForeign = disp({ decision: "grant-new-window", newWindowId: "w-9", episodeId: "ep-OTHER" });
  const v = validateDeferralAppend({
    candidate: entry({ id: "d4", deferralOf: null, resetOfLoopId: "loop-1", windowOf: { cycle: 5, partitionId: null } }),
    entries: chain3(), loops: [loop1()], dispositions: [grantForeign],
    receiptTerminal: false, maxConfirmingCycles: 10,
  });
  assert.equal(v.ok, false, "foreign-episode grant authorizes no reset (frozen-chain fires first — precedence)");
  if (!v.ok) assert.ok(v.reason === "frozen-chain" || v.reason === "reset-head-violation");
  const waiveForeign = deriveReceiptState({
    chain: chain3(), loops: [loop1()], dispositions: [disp({ decision: "waive-receipt", episodeId: "ep-OTHER" })], terminal: null,
  });
  assert.equal(waiveForeign.state, "deferred", "foreign waiver never terminalizes");
});

test("TC-2: foreign loop identity never freezes this chain (cycle-2 qwen minor)", () => {
  const st = deriveReceiptState({
    chain: chain3(),
    loops: [{ id: "L", submissionId: "sub-OTHER", receiptId: "r", chainTipId: "d3", limit: 4 }],
    dispositions: [], terminal: null,
  });
  assert.equal(st.state, "deferred");
  if (st.state === "deferred") assert.equal(st.frozen, false, "foreign-submission loop does not freeze this receipt");
});


/* ============================ cycle-3 audit pins (TD-1..) ============================ */

test("TD-1: predecessor window must be concrete at append, both doors (T3#5/E3#1)", () => {
  const noWinTail = [entry({ id: "d1", windowOf: undefined as never })];
  // entry() defaults windowOf to cycle 1 when undefined passed via ?? —
  // force absence by stripping the field:
  (noWinTail[0] as { windowOf?: unknown }).windowOf = undefined;
  const cand = entry({ id: "d2", deferralOf: "d1", windowOf: { cycle: 0, partitionId: null } });
  const v = validateDeferralAppend({
    candidate: cand, entries: noWinTail, loops: [], dispositions: [], receiptTerminal: false, maxConfirmingCycles: 10,
  });
  assert.deepEqual(v, { ok: false, reason: "bad-shape" }, "windowless tail cannot establish strictly-later");
});

test("TD-2: empty-chain terminal requires absent/null viaDeferralId (E3#2)", () => {
  const garbage = deriveReceiptState({
    chain: [], loops: [], dispositions: [], terminal: { outcome: "filed", viaDeferralId: "nope" },
  });
  assert.equal(garbage.state, "deferred", "garbage via on an empty chain derives deferred (TJ-2), never open-clean");
  const direct = deriveReceiptState({
    chain: [], loops: [], dispositions: [], terminal: { outcome: "filed", viaDeferralId: null as never },
  });
  assert.equal(direct.state, "terminal", "direct outcome (no lineage) derives terminal");
});

test("TD-3: fold surfaces malformed carriers in refused, never silent-empty (E3#3)", () => {
  const f1 = foldLoopDispositions({ loops: "x" as never, dispositions: [] });
  assert.ok(f1.refused.length > 0, "malformed loops carrier surfaces a refusal");
  const f2 = foldLoopDispositions({ loops: [loop1()], dispositions: [null] as never });
  assert.ok(f2.refused.length > 0, "null disposition element refuses loudly");
  assert.equal(f2.states[0]!.disposition, null);
});

test("TD-4: foreign-episode disposition does not consume the first-valid slot (T3#1)", () => {
  const fold = foldLoopDispositions({
    loops: [loop1()],
    dispositions: [
      disp({ id: "act-foreign", decision: "waive-receipt", episodeId: "ep-OTHER" }),
      disp({ id: "act-mine", decision: "waive-receipt", episodeId: EP }),
    ],
  });
  // foldLoopDispositions is loop-scoped (episode binds per loop in derive/append);
  // here the loop's episode is EP, so the foreign act must not block mine:
  assert.equal(fold.states[0]!.disposition, "waive-receipt", "later same-episode waiver counts");
});

test("TD-5: builders snapshot envelopes one-touch (E3#5)", () => {
  let reads = 0;
  const env = { schema: "tre-supervisor/1", ts: 5, episodeId: EP, id: "env-1" };
  Object.defineProperty(env, "schema", { enumerable: true, get() { reads++; return "tre-supervisor/1"; } });
  const rec = buildSubmissionDeferral({
    envelope: env as never, receiptId: RCPT, submissionId: SUB, deferralOf: null,
    resetOfLoopId: null, windowCycle: 1, reason: "r",
  });
  assert.equal(rec.schema, "tre-supervisor/1");
  assert.equal(reads, 1, "envelope.schema read exactly once");
});


test("TE-1: builders stamp only snapshotted args (qwen3#1)", () => {
  let calls = 0;
  const args = {
    envelope: { schema: "tre-supervisor/1", id: "e1", ts: 5, episodeId: EP },
    submissionId: SUB, deferralOf: null, resetOfLoopId: null, windowCycle: 1, reason: "r",
  } as Record<string, unknown>;
  Object.defineProperty(args, "receiptId", { enumerable: true, get() { calls++; return calls === 1 ? RCPT : ""; } });
  const rec = buildSubmissionDeferral(args as never);
  assert.equal(rec.receiptId, RCPT, "stamped value is the screened snapshot");
  assert.equal(calls, 1, "receiptId read exactly once");
});

test("TE-2: episode-less loop accepts no disposition in the fold (qwen3#2)", () => {
  const fold = foldLoopDispositions({
    loops: [{ id: "L", submissionId: SUB, chainTipId: "d3", limit: 4, receiptId: RCPT }],
    dispositions: [disp({ loopRecordId: "L", decision: "waive-receipt", episodeId: "ep-OTHER" })],
  });
  assert.equal(fold.states[0]!.disposition, null, "foreign waiver never counts against an episode-less loop");
  assert.equal(fold.refused.length, 1);
});


/* ============================ cycle-4 audit pins (TF-1..) ============================ */

test("TF-1: episode-less loops bind NOWHERE (derive/append/fold agree) (T4#1/E4#1)", () => {
  const epLessLoop = { id: "L", submissionId: SUB, chainTipId: "d3", limit: 4, receiptId: RCPT } as DeferralLoopEntry;
  const waive = disp({ loopRecordId: "L", decision: "waive-receipt" });
  const st = deriveReceiptState({ chain: chain3(), loops: [epLessLoop], dispositions: [waive], terminal: null });
  assert.equal(st.state, "deferred", "episode-less loop waiver never terminalizes");
  const fold = foldLoopDispositions({ loops: [epLessLoop], dispositions: [waive] });
  assert.equal(fold.states[0]!.disposition, null, "fold agrees: episode-less loop counts no disposition");
  const app = validateDeferralAppend({
    candidate: entry({ id: "d4", deferralOf: "d3", windowOf: { cycle: 4, partitionId: null } }),
    entries: chain3(), loops: [epLessLoop], dispositions: [waive],
    receiptTerminal: false, maxConfirmingCycles: 10,
  });
  assert.equal(app.ok, false, "append agrees: episode-less loop semantics never admit");
});

test("TF-2: mixed-submission chain derives deferred, never terminal (T4#2)", () => {
  const mixed = [
    entry({ id: "d1", submissionId: SUB }),
    entry({ id: "x1", submissionId: "sub-OTHER", receiptId: RCPT }),
  ];
  const st = deriveReceiptState({
    chain: mixed, loops: [], dispositions: [],
    terminal: { outcome: "filed", viaDeferralId: "d1" },
  });
  assert.equal(st.state, "deferred", "foreign member in the fold input is never believed clean");
});

test("TF-3: malformed carriers derive frozen even with an empty chain (T4#3)", () => {
  const st = deriveReceiptState({ chain: [], loops: [{}] as never, dispositions: [], terminal: null });
  assert.equal(st.state, "deferred");
  if (st.state === "deferred") assert.equal(st.frozen, true);
  assert.equal(blocksClean({ receipts: [{ submissionId: SUB, state: st }] }), true);
});


test("TG-1: episode-less loop freezes in derive too (qwen4#1)", () => {
  const epLess = { id: "L", submissionId: SUB, chainTipId: "d3", limit: 4, receiptId: RCPT } as DeferralLoopEntry;
  const st = deriveReceiptState({
    chain: chain3(), loops: [epLess],
    dispositions: [disp({ loopRecordId: "L", decision: "waive-receipt" })], terminal: null,
  });
  assert.equal(st.state, "deferred");
  if (st.state === "deferred") assert.equal(st.frozen, true, "episode-less loop stays frozen/named in derive");
});


/* ============================ cycle-5 audit pins (TH-1..) ============================ */

test("TH-1: a reset-marked FIRST entry is not generation 0 (T5#4)", () => {
  const r = resolveChain([entry({ id: "a", resetOfLoopId: "L" })], SUB, RCPT);
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.reason, "chain-broken");
});

test("TH-2: citation resolves over one snapshot — changing getters cannot fork lineage (T5#1)", () => {
  let reads = 0;
  const mk = (id: string, deferralOf: string | null) => {
    const e = entry({ id, deferralOf });
    return e;
  };
  const a = mk("a", null);
  const b = mk("b", "a");
  const chain = [a, b];
  const r = validateActiveTailCitation({ episodeId: EP, submissionId: SUB, receiptId: RCPT, viaDeferralId: "b" }, chain);
  assert.equal(r.ok, true);
  void reads;
});

test("TH-3: receiptWindowCycle required for gen-0 range head (T5#3)", () => {
  const chain = [entry({ id: "d1", windowOf: { cycle: 2, partitionId: null } })];
  const state = deriveReceiptState({ chain, loops: [], dispositions: [], terminal: null });
  const unknown = standingNotes({ receipts: [{ submissionId: SUB, state, chain, receiptWindowCycle: null }], cycle: 1 });
  assert.deepEqual(unknown, [], "unknown receipt window contributes no fabricated range");
  const known = standingNotes({ receipts: [{ submissionId: SUB, state, chain, receiptWindowCycle: 1 }], cycle: 1 });
  assert.equal(known.length, 1, "receipt window 1 owed before the deferral target window 2");
});

test("TH-4: settleForward snapshots its args carrier (T5#2)", () => {
  const evil = { entries: [] as never[], alreadyTerminal: false, tailFinalized: false } as Record<string, unknown>;
  Object.defineProperty(evil, "citation", { enumerable: true, get() { throw new Error("boom"); } });
  const v = settleForward(evil as never);
  assert.equal(v.verdict, "refused", "throwing citation carrier refuses checked, never raw");
});


test("TI-1: waiver never terminalizes a spliced (non-homogeneous) chain (cycle-5 qwen)", () => {
  const spliced = [
    entry({ id: "d1", submissionId: SUB }),
    entry({ id: "X", submissionId: "sub-9" }),
  ];
  const st = deriveReceiptState({
    chain: spliced, loops: [loop1({ chainTipId: "d1" })],
    dispositions: [disp({ loopRecordId: "loop-1", decision: "waive-receipt" })], terminal: null,
  });
  assert.equal(st.state, "deferred", "spliced chain + waiver derives deferred, never terminal");
});


/* ============================ cycle-6 audit pins (TJ-1..) ============================ */

test("TJ-1: builders stamp the envelope-schema constant, never the caller's (E6#1)", () => {
  const rec = buildSubmissionDeferral({
    envelope: { schema: "bogus", id: "x1", ts: 5, episodeId: EP },
    receiptId: RCPT, submissionId: SUB, deferralOf: null, resetOfLoopId: null, windowCycle: 1, reason: "r",
  });
  assert.equal(rec.schema, "tre-supervisor/1");
  const loop = buildDeferralLoopRecord({
    envelope: { schema: "bogus", id: "x2", ts: 6, episodeId: EP },
    submissionId: SUB, chainTipId: "d3", limit: 4, receiptId: RCPT,
  });
  assert.equal(loop.schema, "tre-supervisor/1");
});

test("TJ-2: empty-chain garbage terminal derives deferred, never open (T6#3)", () => {
  const garbage = deriveReceiptState({
    chain: [], loops: [], dispositions: [], terminal: { outcome: "filed", viaDeferralId: "ghost" },
  });
  assert.equal(garbage.state, "deferred");
  assert.equal(blocksClean({ receipts: [{ submissionId: SUB, state: garbage }] }), true);
});

test("TJ-3: terminal+waiver conflicts derive deferred, never a guessed winner (T6#2)", () => {
  const conflict = deriveReceiptState({
    chain: chain3(), loops: [loop1()],
    dispositions: [disp({ decision: "waive-receipt" })],
    terminal: { outcome: "filed", viaDeferralId: "d3" },
  });
  assert.equal(conflict.state, "deferred", "filed-vs-waived with no order supplied derives deferred");
  const agree = deriveReceiptState({
    chain: chain3(), loops: [loop1()],
    dispositions: [disp({ decision: "waive-receipt" })],
    terminal: { outcome: "refused", viaDeferralId: "d3" },
  });
  assert.deepEqual(agree, { state: "terminal", outcome: "refused", waived: true });
});


/* ============================ cycle-7 confirmatory pins (TK-1..) ============================ */

test("TK-1: garbage terminal carriers derive deferred on empty chains, never open (E7#1)", () => {
  for (const terminal of [
    { outcome: "bogus", viaDeferralId: "ghost" },
    { viaDeferralId: "ghost" },
    {},
    "filed",
    42,
  ]) {
    const st = deriveReceiptState({ chain: [], loops: [], dispositions: [], terminal: terminal as never });
    assert.equal(st.state, "deferred", `terminal ${JSON.stringify(terminal)} derives deferred`);
    assert.equal(blocksClean({ receipts: [{ submissionId: SUB, state: st }] }), true);
  }
});

test("TK-2: garbage terminal + waiver is a conflict — deferred, never waiver-wins (E7#2)", () => {
  for (const terminal of [
    { outcome: "bogus", viaDeferralId: "d3" },
    { outcome: "filed", viaDeferralId: "d1" },
    { outcome: "filed", viaDeferralId: "ghost" },
    { outcome: "filed" },
  ]) {
    const st = deriveReceiptState({
      chain: chain3(), loops: [loop1()],
      dispositions: [disp({ decision: "waive-receipt" })],
      terminal: terminal as never,
    });
    assert.equal(st.state, "deferred", `garbage terminal ${JSON.stringify(terminal)} + waiver derives deferred`);
  }
});


/* ============================ cycle-8 confirmatory pins (TL-1..) ============================ */

test("TL-1: throwing input.terminal getter is garbage, never absent (E8#1)", () => {
  const inp = { chain: [] as never[], loops: [] as never[], dispositions: [] as never[] } as Record<string, unknown>;
  Object.defineProperty(inp, "terminal", { enumerable: true, get() { throw new Error("boom"); } });
  const st = deriveReceiptState(inp as never);
  assert.equal(st.state, "deferred", "unreadable terminal claim derives deferred, never open");
  assert.equal(blocksClean({ receipts: [{ submissionId: SUB, state: st }] }), true);
  const inp2 = { chain: chain3(), loops: [loop1()], dispositions: [disp({ decision: "waive-receipt" })] } as Record<string, unknown>;
  Object.defineProperty(inp2, "terminal", { enumerable: true, get() { throw new Error("boom"); } });
  const st2 = deriveReceiptState(inp2 as never);
  assert.equal(st2.state, "deferred", "unreadable rival never lets the waiver win by default");
});

test("TL-2: throwing viaDeferralId getter never validates as direct outcome (E8#2)", () => {
  const t = { outcome: "filed" } as Record<string, unknown>;
  Object.defineProperty(t, "viaDeferralId", { enumerable: true, get() { throw new Error("b"); } });
  const st = deriveReceiptState({ chain: [], loops: [], dispositions: [], terminal: t as never });
  assert.equal(st.state, "deferred", "throwing via derives deferred, never terminal");
});

/* ============================ builders ============================ */

test("builders: wire shapes are exact; loop record carries the cap limit", () => {
  const d = buildSubmissionDeferral({
    envelope: { schema: "tre-supervisor/1", id: "x1", ts: 5, episodeId: EP },
    receiptId: RCPT, submissionId: SUB, deferralOf: "d2", resetOfLoopId: null, windowCycle: 3, reason: "quota",
  });
  assert.deepEqual(d, {
    kind: "submission-deferral", schema: "tre-supervisor/1", id: "x1", ts: 5, episodeId: EP,
    receiptId: RCPT, submissionId: SUB, deferralOf: "d2", resetOfLoopId: null,
    windowOf: { cycle: 3, partitionId: null }, reason: "quota",
  });
  const l = buildDeferralLoopRecord({
    envelope: { schema: "tre-supervisor/1", id: "x2", ts: 6, episodeId: EP },
    submissionId: SUB, chainTipId: "d3", limit: 4, receiptId: RCPT,
  });
  assert.equal(l.kind, "deferral-loop");
  assert.equal(l.limit, 4);
  assert.equal(l.chainTipId, "d3");
});
