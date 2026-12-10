import * as D from "../../dist/src/partition/deferral.js";

// A. Chain-internal loop records bypass loopSnaps submission/receipt/episode binding (derive)
const chain = [
  { id: "c1", receiptId: "r", submissionId: "s", deferralOf: null, episodeId: "ep", windowOf: { cycle: 1, partitionId: null } },
  { id: "c2", receiptId: "OTHER-R", submissionId: "OTHER-S", deferralOf: "c1", episodeId: "ep2", windowOf: { cycle: 2, partitionId: null },
    // loop records embedded via chain? No — loops come from loops[]. But loopSnaps binding uses chain[0]; test loop with foreign ep:
  },
];
// loop naming active tip but with mismatched submission
const loopsBad = [
  { id: "L1", submissionId: "zzz", chainTipId: "c1", limit: 2, receiptId: "r", episodeId: "ep" },
  { id: "L2", submissionId: "s", chainTipId: "c1", limit: 2, receiptId: "OTHER", episodeId: "ep" },
  { id: "L3", submissionId: "s", chainTipId: "c1", limit: 2, receiptId: "r", episodeId: "OTHER-EP" },
];
const st = D.deriveReceiptState({ chain: [chain[0]], loops: loopsBad, dispositions: [], terminal: null });
console.log("A loops-mismatch:", JSON.stringify(st));

// B. grant-new-window disposition vs loop episode: does disposition episode binding require matching loop ep in derive's waivedLoop?
//    validDispositions binds to chain episode; loop ep checked separately in waivedLoop; d.episodeId vs loop.episodeId NOT compared in derive waivedLoop?
const chainB = [{ id: "c1", receiptId: "r", submissionId: "s", deferralOf: null, episodeId: "ep", windowOf: { cycle: 1, partitionId: null } }];
const loopB = { id: "L1", submissionId: "s", chainTipId: "c1", limit: 2, receiptId: "r", episodeId: "ep" };
const dispB = { id: "D1", loopRecordId: "L1", decision: "waive-receipt", newWindowId: null, episodeId: "ep" };
console.log("B waive ok:", JSON.stringify(D.deriveReceiptState({ chain: chainB, loops: [loopB], dispositions: [dispB], terminal: null })));
// waiver with disposition episode == chain ep but loop episode DIFFERENT (both non-null):
const loopB2 = { ...loopB, episodeId: "epX" };
console.log("B2 waiver epX loop, chain ep, disp ep:", JSON.stringify(D.deriveReceiptState({ chain: chainB, loops: [loopB2], dispositions: [dispB], terminal: null })));
// and loop ep "ep", disposition ep "epX" (chain ep "ep"):
const dispB2 = { ...dispB, episodeId: "epX" };
console.log("B3 disp epX:", JSON.stringify(D.deriveReceiptState({ chain: chainB, loops: [loopB], dispositions: [dispB2], terminal: null })));

// C. reset head with windowCycle null candidate -> append bad-shape? cand.windowCycle===null check happens before reset branch: yes returns bad-shape.
//    What about reset head whose LOOP's episode is null?
const chainC = [{ id: "c1", receiptId: "r", submissionId: "s", deferralOf: null, episodeId: "ep", windowOf: { cycle: 1, partitionId: null } }];
const loopC = { id: "L0", submissionId: "s", chainTipId: "c1", limit: 1, receiptId: "r", episodeId: undefined };
const grantC = { id: "D0", loopRecordId: "L0", decision: "grant-new-window", newWindowId: "w2", episodeId: "ep" };
const candC = { id: "c2", receiptId: "r", submissionId: "s", deferralOf: null, resetOfLoopId: "L0", episodeId: "ep", windowOf: { cycle: 2, partitionId: null } };
console.log("C reset vs episode-less loop:", JSON.stringify(D.validateDeferralAppend({ candidate: candC, entries: chainC, loops: [loopC], dispositions: [grantC], receiptTerminal: false, maxConfirmingCycles: 1 })));

// D. foldLoopDispositions: second disposition refused — dischargedByTerminal loop + disposition
const st2 = D.foldLoopDispositions({ loops: [{ id: "L1", submissionId: "s", chainTipId: "c1", limit: 1, receiptId: "r", episodeId: "ep" }],
  dispositions: [{ id: "D1", loopRecordId: "L1", decision: "grant-new-window", newWindowId: "w", episodeId: "ep" }],
  dischargedLoopIds: ["L1"] });
console.log("D terminal-discharge:", JSON.stringify(st2.states.map(x=>({d:x.disposition,dt:x.dischargedByTerminal}))), "refused:", st2.refused.length);

// E. settleForward: forward=true whenever tailFinalized regardless of superseded segments? Citation of tail with reset existing -> validateActiveTailCitation uses resolveChain tail (last member) so cites tail; forward set by tailFinalized only — post-reset forward settlement?
