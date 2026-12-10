import * as D from "../../dist/src/partition/deferral.js";

const E = { schema: "s", id: "e1", ts: 1, episodeId: "ep1" };

// 1. TJ-1: builder stamps ENVELOPE_SCHEMA constant, ignores caller schema
const rec = D.buildSubmissionDeferral({ envelope: { schema: "ATTACKER", id: "d1", ts: 0, episodeId: "ep" }, receiptId: "r", submissionId: "s", deferralOf: null, resetOfLoopId: null, windowCycle: 0, reason: "" });
console.log("TJ-1 schema stamped:", JSON.stringify(rec.schema), "ENVELOPE_SCHEMA=", JSON.stringify((await import("../../dist/src/findings/records.js")).ENVELOPE_SCHEMA));
const loop = D.buildDeferralLoopRecord({ envelope: { schema: "X", id: "l1", ts: 0, episodeId: "ep" }, submissionId: "s", chainTipId: "t", limit: 1, receiptId: "r" });
console.log("TJ-1 loop schema:", JSON.stringify(loop.schema));

// 2. TJ-2: empty chain + garbage terminal
const t2 = D.deriveReceiptState({ chain: [], loops: [], dispositions: [], terminal: { outcome: "filed", viaDeferralId: "garbage" } });
console.log("TJ-2:", t2.state, "frozen:", t2.frozen ?? "-");

// 2b. ADJACENT: empty chain + garbage terminal + MALFORMED loop carrier (TF-3 class)
const t2b = D.deriveReceiptState({ chain: [], loops: [null], dispositions: [], terminal: { outcome: "filed", viaDeferralId: "garbage" } });
console.log("TJ-2x (garbageTerminal + malformed loops):", JSON.stringify(t2b));
const t2c = D.deriveReceiptState({ chain: [], loops: [null], dispositions: [], terminal: null });
console.log("TF-3 (no terminal + malformed loops):", JSON.stringify(t2c));

// 3. TJ-3 conflict / agreement
const chain = [
  { id: "c1", receiptId: "r", submissionId: "s", deferralOf: null, episodeId: "ep", windowOf: { cycle: 1, partitionId: null } },
];
const lp = { id: "L1", submissionId: "s", chainTipId: "c1", limit: 2, receiptId: "r", episodeId: "ep" };
const waive = { id: "D1", loopRecordId: "L1", decision: "waive-receipt", newWindowId: null, episodeId: "ep" };
const conflict = D.deriveReceiptState({ chain, loops: [lp], dispositions: [waive], terminal: { outcome: "filed", viaDeferralId: "c1" } });
console.log("TJ-3 conflict:", JSON.stringify(conflict));
const agree = D.deriveReceiptState({ chain, loops: [lp], dispositions: [waive], terminal: { outcome: "refused", viaDeferralId: "c1" } });
console.log("TJ-3 agree:", JSON.stringify(agree));

// 3b. ADJACENT: conflict with RESETS in chain -> recordsSinceReset uses chain.length?
const chain2 = [
  { id: "c1", receiptId: "r", submissionId: "s", deferralOf: null, episodeId: "ep", windowOf: { cycle: 1, partitionId: null } },
  { id: "c2", receiptId: "r", submissionId: "s", deferralOf: null, resetOfLoopId: "L0", episodeId: "ep", windowOf: { cycle: 2, partitionId: null } },
  { id: "c3", receiptId: "r", submissionId: "s", deferralOf: "c2", episodeId: "ep", windowOf: { cycle: 3, partitionId: null } },
];
const lp2 = { id: "L1", submissionId: "s", chainTipId: "c3", limit: 2, receiptId: "r", episodeId: "ep" };
const waive2 = { id: "D1", loopRecordId: "L1", decision: "waive-receipt", newWindowId: null, episodeId: "ep" };
const conflict2 = D.deriveReceiptState({ chain: chain2, loops: [lp2], dispositions: [waive2], terminal: { outcome: "filed", viaDeferralId: "c3" } });
console.log("TJ-3 conflict w/ reset (recordsSinceReset should be 2, chain.length=3):", JSON.stringify(conflict2));
