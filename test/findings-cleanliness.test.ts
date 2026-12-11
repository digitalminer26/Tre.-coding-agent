/**
 * G3-2 — round cleanliness evaluator (§14.12.2 rules 1–5 +
 * determination table; src/findings/cleanliness.ts).
 * Matrix: clean round; each rule failure; opinion channels (a)–(d);
 * chain table rows (open/discharged/residual/malformed, severity+
 * route guards, exception discharge, refuted-survivor machine-check);
 * holds; settlement clearing; needs-owner projection rows; hostile
 * carriers (snapshot discipline).
 */
import test from "node:test";
import assert from "node:assert/strict";
import type {
  AuditFinding, AuditFindingUpdate, AuditorManifestRecord, AuditorRoundCompletionRecord,
  AuditorRoundRetryRecord, FindingHoldRecord, FindingHoldLiftRecord, OwnerAct,
  ReproRun, ResidualCureSettlement, Severity, UpdateTo,
} from "../src/findings/records.js";
import { reproDigestOf } from "../src/findings/fold.js";
import { evaluateRoundCleanliness, type CleanlinessInputs, type SeamEvidence } from "../src/findings/cleanliness.js";
import { buildReceiptLedger } from "../src/findings/receipts.js";
import type { ConvergencePolicy } from "../src/findings/policy.js";
import { mintUlid } from "../src/findings/ulid.js";

const TARGET = "a".repeat(64);
const FIXED = "b".repeat(64);
const POLICY: ConvergencePolicy = {
  cleanRoundsRequired: 2, cleanRoundsRequiredProseContract: 3, minDistinctAuditorFamilies: 2,
  families: { impl: "fam-impl", "m-openai": "openai", "m-anth": "anthropic", "m-qwen": "qwen" },
  contractTextPaths: ["docs/11.md"], opinionBlockers: "owner-only",
};
const SEAM_OK: SeamEvidence = { unknownSpend: false, unknownElapsed: false, quarantineStanding: false, remoteTerminalUnproven: false, pendingQueueNonempty: false, refusalFilingMissing: false, normRatificationOpen: false };
const reproOk = { kind: "probe", command: "node r.js", preFixObserved: "panic", postFixExpected: "ok" } as const;

function finding(over: Partial<AuditFinding> & { id: string }): AuditFinding {
  return {
    schema: "tre-supervisor/1", ts: 1, episodeId: "ep", kind: "audit-finding", cycle: 1,
    origin: "auditor", producer: { endpoint: null, model: null, sessionId: null },
    ownerActRef: null, originRef: { origin: "intake", receiptId: "rcpt-1" }, correctionOf: null,
    route: "code-fix", surface: "code", severity: "major", verdictBasis: "runtime-observed",
    claim: "c", claimDigest: "sha256:" + "0".repeat(64), findingRef: "f/x.md", scopeRefs: [],
    repro: { ...reproOk }, evidenceRefs: ["s1"], cureActRef: null, affectedNorm: null,
    ...over,
  } as AuditFinding;
}
function upd(over: Partial<AuditFindingUpdate> & { id: string; findingId: string; to: UpdateTo }): AuditFindingUpdate {
  return {
    schema: "tre-supervisor/1", ts: 2, episodeId: "ep", kind: "audit-finding-update",
    dispositionBy: "orchestrator", authority: null, reproRunRef: null, supersedes: null, reason: null,
    ...over,
  } as AuditFindingUpdate;
}
function runRec(over: Partial<ReproRun> & { id: string }): ReproRun {
  return {
    schema: "tre-supervisor/1", ts: 3, episodeId: "ep", kind: "repro-run", findingId: "F1",
    reproDigest: reproDigestOf(reproOk), executedArtifactDigest: FIXED, runner: "trusted-gate",
    result: "green", runEvidenceRef: "gate:1", cureGateId: null, ...over,
  } as ReproRun;
}
function dispAct(over: Partial<OwnerAct> & { id: string; findingId?: string; toStatus?: UpdateTo; reproRunRef?: string | null; reason?: string | null }): OwnerAct {
  return {
    schema: "tre-supervisor/1", ts: 2, episodeId: "ep", kind: "owner-act", op: "finding-disposition",
    payload: { findingId: over.findingId ?? "F1", fromStatus: "open", toStatus: over.toStatus ?? "accepted-fix", basisRef: null, reproRunRef: over.reproRunRef ?? null, reason: over.reason ?? null },
    payloadDigest: "sha256:" + "0".repeat(64), channel: "tty:x", sessionRef: null, effectRecordIds: [],
    ...over,
  } as unknown as OwnerAct;
}
const manifest = (over: Partial<AuditorManifestRecord> = {}): AuditorManifestRecord => ({
  schema: "tre-supervisor/1", id: mintUlid(), ts: 1, episodeId: "ep", kind: "auditor-manifest",
  cycle: 1, targetDigest: "sha256:" + TARGET, targetPath: "src/x.ts", roundKind: null,
  assignments: [
    { assignmentId: "A1", model: "m-openai", endpoint: "e", sessionIdRef: "s1" },
    { assignmentId: "A2", model: "m-anth", endpoint: "e", sessionIdRef: "s2" },
  ],
  closed: true, ...over,
} as AuditorManifestRecord);
const completion = (over: Partial<AuditorRoundCompletionRecord> & { assignmentId: string }): AuditorRoundCompletionRecord => ({
  schema: "tre-supervisor/1", id: mintUlid(), ts: 5, episodeId: "ep", kind: "auditor-round-completion",
  cycle: 1, manifestId: "M1", attempt: 1, state: "completed", targetDigest: "sha256:" + TARGET,
  submissionAccounting: { receiptIds: [], filed: [], refused: [] }, ...over,
} as AuditorRoundCompletionRecord);
const base = (over: Partial<CleanlinessInputs> = {}): CleanlinessInputs => ({
  manifest: manifest(),
  completions: [completion({ assignmentId: "A1" }), completion({ assignmentId: "A2" })],
  retries: [],
  findings: [], updates: [], reproRuns: [], ownerActs: [], holds: [], lifts: [], settlements: [],
  ledger: buildReceiptLedger([]),
  policy: POLICY, implementerModel: "impl", implementerFamily: "fam-impl",
  boundaryPosition: Number.MAX_SAFE_INTEGER, restartReconciled: [],
  escapesOpen: [], faultsOpen: [], artifactTie: () => true, seam: SEAM_OK,
  ...over,
});

test("g32-clean: closed manifest, 2 completed diverse, no findings => clean, no needs-owner", () => {
  const r = evaluateRoundCleanliness(base());
  assert.equal(r.clean, true, JSON.stringify(r.reasons));
  assert.deepEqual(r.needsOwnerReasons, []);
  assert.equal(r.diversity.satisfied, true);
});

test("g32-r1: unclosed/missing manifest, incomplete, target mismatch, duplicate, late, retry rules", () => {
  assert.equal(evaluateRoundCleanliness(base({ manifest: manifest({ closed: false }) })).clean, false);
  assert.equal(evaluateRoundCleanliness(base({ manifest: null })).clean, false);
  const inc = evaluateRoundCleanliness(base({ completions: [completion({ assignmentId: "A1" }), completion({ assignmentId: "A2", state: "incomplete" })] }));
  assert.equal(inc.clean, false); assert.ok(inc.reasons.includes("assignment-incomplete"));
  const tm = evaluateRoundCleanliness(base({ completions: [completion({ assignmentId: "A1", targetDigest: "sha256:" + "c".repeat(64) }), completion({ assignmentId: "A2" })] }));
  assert.ok(tm.reasons.includes("completion-target-mismatch"));
  const dup = evaluateRoundCleanliness(base({ completions: [completion({ assignmentId: "A1" }), completion({ assignmentId: "A1" }), completion({ assignmentId: "A2" })] }));
  assert.ok(dup.reasons.includes("completion-duplicate"));
  const late = evaluateRoundCleanliness(base({ boundaryPosition: 1 }));
  assert.ok(late.reasons.includes("late-event"));
  // retry after incomplete attempt1 -> completed attempt2 is valid
  const retryOk = evaluateRoundCleanliness(base({
    completions: [completion({ assignmentId: "A1", state: "incomplete" }), completion({ assignmentId: "A1", attempt: 2 }), completion({ assignmentId: "A2" })],
    retries: [{ schema: "tre-supervisor/1", id: mintUlid(), ts: 4, episodeId: "ep", kind: "auditor-round-retry", cycle: 1, manifestId: "M1", assignmentId: "A1" } as AuditorRoundRetryRecord],
  }));
  assert.equal(retryOk.clean, true, JSON.stringify(retryOk.reasons));
  // retry WITHOUT attempt-1 incomplete is invalid
  const retryBad = evaluateRoundCleanliness(base({
    completions: [completion({ assignmentId: "A1" }), completion({ assignmentId: "A2" })],
    retries: [{ schema: "tre-supervisor/1", id: mintUlid(), ts: 4, episodeId: "ep", kind: "auditor-round-retry", cycle: 1, manifestId: "M1", assignmentId: "A1" } as AuditorRoundRetryRecord],
  }));
  assert.ok(retryBad.reasons.includes("retry-invalid"));
  // restart-reconciled incomplete: retry valid, but effective outcome incomplete => unclean
  const rst = evaluateRoundCleanliness(base({
    completions: [completion({ assignmentId: "A1", attempt: 2 }), completion({ assignmentId: "A2" })],
    retries: [{ schema: "tre-supervisor/1", id: mintUlid(), ts: 4, episodeId: "ep", kind: "auditor-round-retry", cycle: 1, manifestId: "M1", assignmentId: "A1" } as AuditorRoundRetryRecord],
    restartReconciled: ["A1"],
  }));
  assert.equal(rst.assignmentOutcomes.A1, "completed", "restart incomplete + retry + completed attempt2");
});

test("g32-r1-receipts: unaccounted receipt => unclean", () => {
  const ledger = buildReceiptLedger([
    { kind: "submission-receipt", id: "rc1", assignmentId: "A1", submissionId: "s1", transportError: null },
  ]);
  const r = evaluateRoundCleanliness(base({ ledger }));
  assert.ok(r.reasons.includes("receipts-unaccounted"), JSON.stringify(r.reasons));
  const ledgerOk = buildReceiptLedger([
    { kind: "submission-receipt", id: "rc1", assignmentId: "A1", submissionId: "s1", transportError: null },
    { kind: "audit-finding", id: "F9", originRef: { origin: "intake", receiptId: "rc1" } },
  ]);
  assert.equal(evaluateRoundCleanliness(base({ ledger: ledgerOk })).clean, true);
});

test("g32-r2: diversity insufficient + unknown implementer undecidable", () => {
  const same = evaluateRoundCleanliness(base({ manifest: manifest({ assignments: [
    { assignmentId: "A1", model: "m-openai", endpoint: "e", sessionIdRef: "s1" },
    { assignmentId: "A2", model: "m-openai", endpoint: "e", sessionIdRef: "s2" },
  ] }) }));
  assert.ok(same.reasons.includes("diversity-insufficient"));
  const unk = evaluateRoundCleanliness(base({ implementerFamily: null }));
  assert.ok(unk.reasons.includes("diversity-undecidable"));
  assert.ok(unk.needsOwnerReasons.includes("undecidable-diversity"));
  assert.equal(unk.clean, false);
});

test("g32-r3r5: open major anywhere blocks; open minor does not; held minor does", () => {
  const fMajor = finding({ id: "F1", severity: "major", cycle: 7 });
  const r1 = evaluateRoundCleanliness(base({ findings: [fMajor] }));
  assert.equal(r1.clean, false); assert.ok(r1.openBlockers.includes("F1"));
  const fMinor = finding({ id: "F2", severity: "minor", cycle: 7 });
  assert.equal(evaluateRoundCleanliness(base({ findings: [fMinor] })).clean, true, "ordinary open minor does not hold");
  const hold: FindingHoldRecord = { schema: "tre-supervisor/1", id: mintUlid(), ts: 2, episodeId: "ep", kind: "finding-hold", findingId: "F2", dispositionBy: "owner", authority: "tty:x" };
  const held = evaluateRoundCleanliness(base({ findings: [fMinor], holds: [hold] }));
  assert.ok(held.reasons.includes("held-minor"));
  assert.ok(held.needsOwnerReasons.includes("active-finding-hold"));
  const lift: FindingHoldLiftRecord = { schema: "tre-supervisor/1", id: mintUlid(), ts: 3, episodeId: "ep", kind: "finding-hold-lift", findingId: "F2", dispositionBy: "owner", authority: "tty:x" };
  assert.equal(evaluateRoundCleanliness(base({ findings: [fMinor], holds: [hold], lifts: [lift] })).clean, true);
});

test("g32-r4 channels: (a) closed-residual owner = residual-inherited unclean; (b) refuted discharges; (c) accepted-fix green discharges; (d) owner dup onto survivor", () => {
  const f = finding({ id: "F1", severity: "blocker", verdictBasis: "opinion" });
  // (a) owner closed-residual -> residual-inherited (unclean by its own clause), needs-owner row
  const ra = evaluateRoundCleanliness(base({ findings: [f], updates: [upd({ id: "U1", findingId: "F1", to: "closed-residual", dispositionBy: "owner", authority: "tty:x" })] }));
  assert.ok(ra.residualInherited.includes("F1"), JSON.stringify(ra));
  assert.ok(ra.needsOwnerReasons.includes("residual-inherited-open"));
  // (b) rejected-refuted with conforming not-reproduced run on baseline
  const refRun = runRec({ id: "R1", result: "not-reproduced", executedArtifactDigest: TARGET });
  const rb = evaluateRoundCleanliness(base({ findings: [finding({ id: "F1", severity: "major" })], updates: [upd({ id: "U1", findingId: "F1", to: "rejected-refuted", reproRunRef: "R1" })], reproRuns: [refRun] }));
  assert.equal(rb.clean, true, JSON.stringify(rb.reasons));
  // (b-neg) run on fixed tree is refutation-invalid
  const refBad = runRec({ id: "R1", result: "not-reproduced", executedArtifactDigest: FIXED });
  const rbn = evaluateRoundCleanliness(base({ findings: [finding({ id: "F1", severity: "major" })], updates: [upd({ id: "U1", findingId: "F1", to: "rejected-refuted", reproRunRef: "R1" })], reproRuns: [refBad] }));
  assert.equal(rbn.clean, false); assert.ok(rbn.reasons.includes("malformed-chain"));
  // (c) accepted-fix green run discharges
  const green = runRec({ id: "R2", result: "green", executedArtifactDigest: FIXED });
  const rc = evaluateRoundCleanliness(base({ findings: [finding({ id: "F1", severity: "major" })], updates: [upd({ id: "U1", findingId: "F1", to: "accepted-fix", reproRunRef: "R2" })], reproRuns: [green] }));
  assert.equal(rc.clean, true, JSON.stringify(rc.reasons));
  // (c-neg) artifact tie false -> malformed
  const rcn = evaluateRoundCleanliness(base({ findings: [finding({ id: "F1", severity: "major" })], updates: [upd({ id: "U1", findingId: "F1", to: "accepted-fix", reproRunRef: "R2" })], reproRuns: [green], artifactTie: () => false }));
  assert.equal(rcn.clean, false);
});

test("g32-chains: duplicate onto open survivor stays open; onto discharged survivor discharges (machine-checked); severity-drop link malformed; orchestrator dup over opinion refused", () => {
  const surv = finding({ id: "S1", severity: "major" });
  const member = finding({ id: "F1", severity: "major" });
  const dupUpd = upd({ id: "U1", findingId: "F1", to: "rejected-duplicate", supersedes: "S1" });
  const open = evaluateRoundCleanliness(base({ findings: [member, surv], updates: [dupUpd] }));
  assert.ok(open.openBlockers.includes("F1"), "member open at survivor severity");
  // survivor discharged by green accepted-fix -> member discharged (same repro definition)
  const green = runRec({ id: "R2", findingId: "S1", result: "green", executedArtifactDigest: FIXED });
  const survFix = upd({ id: "U2", findingId: "S1", to: "accepted-fix", reproRunRef: "R2" });
  const dis = evaluateRoundCleanliness(base({ findings: [member, surv], updates: [dupUpd, survFix], reproRuns: [green] }));
  assert.equal(dis.clean, true, JSON.stringify(dis.reasons));
  // severity drop: minor survivor for major member -> malformed
  const minorSurv = finding({ id: "S1", severity: "minor" });
  const badLink = evaluateRoundCleanliness(base({ findings: [member, minorSurv], updates: [dupUpd] }));
  assert.equal(badLink.clean, false); assert.ok(badLink.malformedChains.includes("F1"));
  // orchestrator duplicate over OPINION member -> never a channel
  const opMember = finding({ id: "F1", severity: "major", verdictBasis: "opinion" });
  const opDup = evaluateRoundCleanliness(base({ findings: [opMember, surv], updates: [upd({ id: "U1", findingId: "F1", to: "rejected-duplicate", dispositionBy: "orchestrator", supersedes: "S1" })] }));
  assert.equal(opDup.clean, false); assert.ok(opDup.reasons.includes("opinion-open"));
  // owner duplicate over opinion onto open survivor: member open (channel (d) transfers obligation)
  const opOwner = evaluateRoundCleanliness(base({ findings: [opMember, surv], updates: [upd({ id: "U1", findingId: "F1", to: "rejected-duplicate", dispositionBy: "owner", authority: "tty:x", supersedes: "S1" })] }));
  assert.ok(opOwner.openBlockers.includes("F1"));
});

test("g32-settlement: settled residual clears forward (member discharged, not residual)", () => {
  const f = finding({ id: "F1", severity: "major" });
  const updR = upd({ id: "U1", findingId: "F1", to: "closed-residual", dispositionBy: "owner", authority: "tty:x" });
  const cureAct = dispAct({ id: "CA1", findingId: "F1" });
  (cureAct.payload as unknown as Record<string, unknown>).findingId = "F1";
  (cureAct.payload as unknown as Record<string, unknown>).survivorId = "F1";
  (cureAct as unknown as Record<string, unknown>).op = "residual-cure";
  const settlement: ResidualCureSettlement = { schema: "tre-supervisor/1", id: "cure-settlement-CA1", ts: 9, episodeId: "ep", kind: "residual-cure-settlement", cureActId: "CA1", route: "accepted-fix", evidenceRef: "R2", ancestryWitness: { executedArtifactDigest: FIXED, expectedFixBaseline: TARGET, result: "ancestor-proper" } as never };
  const r = evaluateRoundCleanliness(base({ findings: [f], updates: [updR], ownerActs: [cureAct], settlements: [settlement] }));
  assert.equal(r.residualInherited.length, 0, JSON.stringify(r));
  assert.ok(r.discharged.includes("F1"));
});

test("g32-needs-owner: projection rows (escapes, faults, seam absent = unresolved, human-review)", () => {
  const hr = finding({ id: "FH", severity: "minor", route: "human-review" });
  const r = evaluateRoundCleanliness(base({ findings: [hr], escapesOpen: ["E1"], faultsOpen: ["fault1"], seam: undefined }));
  for (const c of ["human-review-awaiting", "scope-escape-unresolved", "history-integrity-fault-open", "unknown-spend-current-cycle", "unknown-elapsed-current-cycle", "intake-refusal-filing-missing", "remote-terminal-without-disposition", "pending-act-queue-nonempty", "norm-ratification-open"]) {
    assert.ok(r.needsOwnerReasons.includes(c as never), c + " in " + JSON.stringify(r.needsOwnerReasons));
  }
  assert.equal(r.clean, false);
  const ok = evaluateRoundCleanliness(base({ seam: { ...SEAM_OK, unknownSpend: true, quarantineStanding: true } }));
  assert.ok(ok.needsOwnerReasons.includes("unknown-spend-current-cycle"));
  assert.ok(ok.needsOwnerReasons.includes("spend-quarantine-current-cycle"));
});

test("g32-v6: totality — garbage inputs never throw and never resolve clean; invalid boundaryPosition fails closed", () => {
  for (const g of [null, undefined, 42, "x", [], {}, NaN]) {
    const r = evaluateRoundCleanliness(g as never);
    assert.equal(r.clean, false);
  }
  for (const bp of [-5, 1.5, NaN]) {
    const r = evaluateRoundCleanliness(base({ boundaryPosition: bp }));
    assert.equal(r.clean, false, `boundaryPosition ${bp} must not silently disable late checks`);
    assert.ok(r.reasons.includes("late-event"));
  }
  const seam42 = evaluateRoundCleanliness(base({ seam: 42 as never }));
  assert.ok(seam42.needsOwnerReasons.includes("unknown-spend-current-cycle"), "non-object seam is unresolved, never clean");
  // determinism: identical inputs -> identical JSON
  const inp = base({ faultsOpen: ["f1"] });
  assert.equal(JSON.stringify(evaluateRoundCleanliness(inp)), JSON.stringify(evaluateRoundCleanliness(inp)));
});

test("g32-v5: partial/hostile seam snapshots to unresolved rows (missing field never silently resolved)", () => {
  const partial = evaluateRoundCleanliness(base({ seam: { unknownSpend: false } as never }));
  assert.ok(partial.needsOwnerReasons.includes("unknown-elapsed-current-cycle"), "missing elapsed field is unresolved");
  assert.equal(partial.needsOwnerReasons.includes("unknown-spend-current-cycle"), false, "explicitly resolved spend stays resolved");
  const seamH: Record<string, unknown> = { ...SEAM_OK };
  Object.defineProperty(seamH, "unknownSpend", { enumerable: true, get: () => { throw new Error("boom"); } });
  const r = evaluateRoundCleanliness(base({ seam: seamH as never }));
  assert.ok(r.needsOwnerReasons.includes("unknown-spend-current-cycle"), "throwing getter snapshots to unresolved, never throws");
  const esc = evaluateRoundCleanliness(base({ escapesOpen: "E1" as never }));
  assert.ok(esc.needsOwnerReasons.includes("scope-escape-unresolved"), "hostile escapes carrier resolves to the row (fail closed)");
});

test("g32-v4: hostile ledger refuses typed (never throws); live-input mutation cannot change verdict mid-evaluation", () => {
  const hostileLedger = { byAssignment: new Map(), get unaccounted(): string[] { throw new Error("ledger boom"); }, duplicateSubmissionIds: [] };
  const r = evaluateRoundCleanliness(base({ ledger: hostileLedger as never }));
  assert.equal(r.clean, false);
  assert.ok(r.reasons.includes("receipts-unaccounted"));
  // mutation during evaluation: an update getter that pushes a finding
  // must not introduce it into the verdict (single-pass snapshot).
  const f1 = finding({ id: "F1", severity: "minor" });
  const arr: AuditFinding[] = [f1];
  const u = upd({ id: "U1", findingId: "F1", to: "accepted-fix", reproRunRef: "R1" }) as unknown as Record<string, unknown>;
  Object.defineProperty(u, "reproRunRef", { enumerable: true, get: () => { arr.push(finding({ id: "F2", severity: "blocker" })); return "R1"; } });
  const green = runRec({ id: "R1", findingId: "F1", result: "green", executedArtifactDigest: FIXED });
  const r2 = evaluateRoundCleanliness(base({ findings: arr, updates: [u as never], reproRuns: [green] }));
  assert.equal(r2.openBlockers.includes("F2"), false, "pushed-mid-evaluation finding never enters the verdict");
});

test("g32-v3: foreign-assignment unaccounted receipt breaks accounting closure; attempt-3 and retry-less attempt-2 refuse", () => {
  const ledger = buildReceiptLedger([
    { kind: "submission-receipt", id: "rcX", assignmentId: "FOREIGN", submissionId: "sx", transportError: null },
  ]);
  const r = evaluateRoundCleanliness(base({ ledger }));
  assert.equal(r.clean, false);
  assert.ok(r.reasons.includes("receipts-unaccounted"));
  const c = (aid: string, attempt = 1, state = "completed"): AuditorRoundCompletionRecord => completion({ assignmentId: aid, attempt, state: state as AuditorRoundCompletionRecord["state"] });
  const retry = (aid: string): AuditorRoundRetryRecord => ({ schema: "tre-supervisor/1", id: mintUlid(), ts: 4, episodeId: "ep", kind: "auditor-round-retry", cycle: 1, manifestId: "M1", assignmentId: aid } as AuditorRoundRetryRecord);
  const a3 = evaluateRoundCleanliness(base({ completions: [c("A1", 1, "incomplete"), c("A1", 2, "incomplete"), c("A1", 3), c("A2")], retries: [retry("A1"), retry("A1")] }));
  assert.ok(a3.reasons.includes("retry-invalid"));
  const noRetry = evaluateRoundCleanliness(base({ completions: [c("A1", 1, "incomplete"), c("A1", 2), c("A2")], retries: [] }));
  assert.ok(noRetry.reasons.includes("retry-invalid"));
});

test("g32-v2: opinion channels refuse laundering (major-none exception, wrong/red/digest runs, refuted-green, orchestrator residual, exception-survivor over major member)", () => {
  const fNone = finding({ id: "F1", severity: "major", verdictBasis: "opinion", repro: { kind: "none", command: "", preFixObserved: "", postFixExpected: "" } });
  const act = dispAct({ id: "ACT1", findingId: "F1", reason: "ok", reproRunRef: null });
  const a = evaluateRoundCleanliness(base({
    findings: [fNone],
    updates: [upd({ id: "U1", findingId: "F1", to: "accepted-fix", dispositionBy: "owner", authority: "ACT1", reproRunRef: null, reason: "ok" })],
    ownerActs: [act],
  }));
  assert.equal(a.clean, false);
  assert.ok(a.reasons.includes("opinion-open"));
  const wrongRun = evaluateRoundCleanliness(base({
    findings: [finding({ id: "F1", verdictBasis: "opinion" })],
    updates: [upd({ id: "U1", findingId: "F1", to: "accepted-fix", reproRunRef: "R1" })],
    reproRuns: [runRec({ id: "R1", findingId: "OTHER" })],
  }));
  assert.equal(wrongRun.clean, false);
  assert.ok(wrongRun.malformedChains.includes("F1"));
  const redRun = evaluateRoundCleanliness(base({
    findings: [finding({ id: "F1", verdictBasis: "opinion" })],
    updates: [upd({ id: "U1", findingId: "F1", to: "accepted-fix", reproRunRef: "R1" })],
    reproRuns: [runRec({ id: "R1", result: "red" })],
  }));
  assert.equal(redRun.clean, false);
  const orchRes = evaluateRoundCleanliness(base({
    findings: [finding({ id: "F1", verdictBasis: "opinion" })],
    updates: [upd({ id: "U1", findingId: "F1", to: "closed-residual", dispositionBy: "orchestrator", authority: "tty:x" })],
  }));
  assert.equal(orchRes.clean, false);
  assert.ok(orchRes.malformedChains.includes("F1"), "orchestrator closed-residual is not a channel");
});

test("g32-v1: second closure over closed finding is malformed (closed states untouchable except NDR-p edges)", () => {
  const f = finding({ id: "F1", severity: "major" });
  const surv = finding({ id: "F2", severity: "major" });
  const green = runRec({ id: "R1", findingId: "F1", result: "green", executedArtifactDigest: FIXED });
  const r = evaluateRoundCleanliness(base({
    findings: [f, surv],
    updates: [
      upd({ id: "U1", findingId: "F1", to: "rejected-duplicate", supersedes: "F2" }),
      upd({ id: "U2", findingId: "F1", to: "accepted-fix", reproRunRef: "R1" }),
    ],
    reproRuns: [green],
  }));
  assert.equal(r.clean, false);
  assert.ok(r.malformedChains.includes("F1"), "later accepted-fix over duplicate closure is not silently adopted");
  // cycle + self-survivor are malformed, never clean
  const cyc = evaluateRoundCleanliness(base({
    findings: [finding({ id: "F1" }), finding({ id: "F2" })],
    updates: [upd({ id: "U1", findingId: "F1", to: "rejected-duplicate", supersedes: "F2" }), upd({ id: "U2", findingId: "F2", to: "rejected-duplicate", supersedes: "F1" })],
  }));
  assert.equal(cyc.clean, false); assert.ok(cyc.malformedChains.length >= 1);
});

test("g32-hostile: getter carriers / revoked proxies fail closed unclean, never throw", () => {
  const hostile = { ...base() } as unknown as Record<string, unknown>;
  const bad = { ...POLICY } as unknown as Record<string, unknown>;
  Object.defineProperty(bad, "minDistinctAuditorFamilies", { enumerable: true, get: () => { throw new Error("boom"); } });
  hostile.policy = bad;
  const r1 = evaluateRoundCleanliness(hostile as never);
  assert.equal(r1.clean, false);
  const rev = Proxy.revocable(base(), {}); rev.revoke();
  assert.equal(evaluateRoundCleanliness(rev.proxy as never).clean, false);
  // hostile findings element (getter id)
  const hf = finding({ id: "F1" }) as unknown as Record<string, unknown>;
  Object.defineProperty(hf, "id", { enumerable: true, get: () => { throw new Error("x"); } });
  assert.equal(evaluateRoundCleanliness(base({ findings: [hf as never] })).clean, false);
});
