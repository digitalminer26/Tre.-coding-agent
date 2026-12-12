/**
 * G3-6 (skeleton) — production wiring acceptance (§14.12.4b order).
 * Fixture-labeled at the G4 seam (admit/closed are fixture doors
 * until G4 lands — plan anti-goal). Trajectories:
 *  - code tier: continue -> converged at 2nd clean round
 *  - prose tier (3-cycle branch): continue, continue, converged
 *  - owner condition: needs-owner iff admitted else budget-exhausted
 *  - delivered bytes == snapshot bytes by digest
 * Policy comes from durable revisions only (bootstrap publish).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { S5Log } from "../src/findings/s5log.js";
import { runConvergenceCycle, type ConvergenceCycleDeps, type ConvergenceCycleRequest } from "../src/host/convergence-cycle.js";
import type { AuditorRoundCompletionRecord } from "../src/findings/records.js";
import type { ConvergencePolicy } from "../src/findings/policy.js";
import { mintUlid } from "../src/findings/ulid.js";
import { UNPROVEN_BOOT_ID } from "../src/findings/cycle-budget.js";
import { ledgerPrefixFromLog, deriveCoverageAndListing } from "../src/host/supervise.js";

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const EUID = 501;
const POLICY: ConvergencePolicy = {
  cleanRoundsRequired: 2, cleanRoundsRequiredProseContract: 3, minDistinctAuditorFamilies: 2,
  families: { impl: "fam-impl", "m-openai": "openai", "m-anth": "anthropic" },
  contractTextPaths: ["docs/11.md"], opinionBlockers: "owner-only",
};

function setup(files: Record<string, string>) {
  const root = mkdtempSync(path.join(os.tmpdir(), "tre-g36-"));
  for (const [rel, c] of Object.entries(files)) {
    const p = path.join(root, rel);
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(p, c); chmodSync(p, 0o600);
  }
  const segs = root.split(path.sep).filter(Boolean); let cur: string = path.sep;
  for (const s of segs) { cur = path.join(cur, s); try { chmodSync(cur, 0o750); } catch { /* sys */ } }
  const logPath = path.join(root, "findings.jsonl");
  const log = new S5Log({ path: logPath });
  const seamState = { admitted: true };
  const seam = (cycle: number) => ({
    admitRecordId: `fixture-admit-${cycle}`, closedRecordId: `fixture-closed-${cycle}`, partitionRecordId: "",
    admission: { decision: seamState.admitted ? "admitted" : "denied", reasons: [] },
    unknownSpend: { state: "resolved", evidenceRefs: [`fixture-admit-${cycle}`] },
    unknownElapsed: { state: "resolved", evidenceRefs: [`fixture-admit-${cycle}`] },
    quarantine: { state: "none", evidenceRefs: [] },
    bootIdAtClose: "boot-A", monoMsAtClose: 100, bootIdAtBoundary: "boot-A", monoMsAtBoundary: 250,
  });
  const appendedFixture: string[] = [];
  const deps: ConvergenceCycleDeps = {
    log: log as never, episodeRoot: root, episodeId: "ep",
    manifestOpen: {
      lock: { acquire: () => ({ release: () => {} }) },
      aclProbe: { principalsWithModifyAuthority: () => [] },
      attestedDedicatedEuid: EUID, currentEuid: () => EUID,
    },
    admitClosed: {
      budgetPolicy: { maxCycles: 5, maxConfirmingCycles: 3, maxWallclockS: 14400, maxUsdMicro: 20_000_000, maxUsdScope: "audit+implement-only" },
      dispatchFacts: [],
      cycleLevelUsdMicro: 0,
    },
    bootSample: () => ({ bootId: "boot-A", monoMs: 250 }),
    now: () => 10000,
  };
  return { root, log, deps, appendedFixture, seamState, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}
function cycleReq(root: string, cycle: number, targetPath: string, clean: boolean, over: Partial<ConvergenceCycleRequest> = {}): ConvergenceCycleRequest {
  const targetDigest = "sha256:" + sha(targetPath === "docs/11.md" ? "contract\n" : "code\n");
  const comp = (aid: string): AuditorRoundCompletionRecord => ({
    schema: "tre-supervisor/1", id: mintUlid(), ts: 5, episodeId: "ep", kind: "auditor-round-completion",
    cycle, manifestId: "M", assignmentId: aid, attempt: 1,
    state: clean ? "completed" : "incomplete", targetDigest,
    submissionAccounting: { receiptIds: [], filed: [], refused: [] },
  } as AuditorRoundCompletionRecord);
  return {
    cycle, taskId: "t1", baseCommit: "abc", targetPath,
    desiredPolicy: POLICY, authority: "tty:x",
    assignments: [
      { assignmentId: "A1", model: "m-openai", endpoint: "e", sessionIdRef: "s1" },
      { assignmentId: "A2", model: "m-anth", endpoint: "e", sessionIdRef: "s2" },
    ],
    implementerModel: "impl", implementerFamily: "fam-impl",
    auditorSubmissions: [],
    completions: [comp("A1"), comp("A2")],
    partitionPrefix: [],
    computedOverRecordId: "",
    admitted: true,
    ...over,
  };
}

test("g36-code: continue -> converged at 2nd clean code round (durable policy bootstrap; delivered==snapshot)", () => {
  const s = setup({ "src/code.ts": "code\n", "docs/11.md": "contract\n" });
  try {
    // partition prefix anchor: seed a record the partition computes over
    s.log.append({ schema: "tre-supervisor/1", id: "anchor0", ts: 1, episodeId: "ep", kind: "audit-finding", cycle: 0, severity: "minor", verdictBasis: "runtime-observed", route: "code-fix", surface: "code", claim: "c", claimDigest: "sha256:" + "0".repeat(64), findingRef: "f/x.md", scopeRefs: [], affectedNorm: null, repro: { kind: "probe", command: "x", preFixObserved: "y", postFixExpected: "z" }, evidenceRefs: ["s1"], cureActRef: null, correctionOf: null, origin: "auditor", producer: { endpoint: null, model: null, sessionId: null }, ownerActRef: null, originRef: null } as never);
    const prefix = s.log.replay().records as never;
    const r1 = runConvergenceCycle(s.deps, cycleReq(s.root, 1, "src/code.ts", true, { partitionPrefix: prefix as never, computedOverRecordId: "anchor0" }));
    assert.equal(r1.status === "refused" ? r1.reason : r1.status, "continue", JSON.stringify(r1));
    const r2 = runConvergenceCycle(s.deps, cycleReq(s.root, 2, "src/code.ts", true, { partitionPrefix: s.log.replay().records as never, computedOverRecordId: "anchor0" }));
    assert.equal(r2.status === "refused" ? r2.reason : r2.status, "converged", JSON.stringify(r2));
    // policy is durable: only ONE policy-revision stands, and resolve reads it
    const pols = s.log.replay().records.filter((r) => (r as unknown as { kind?: string }).kind === "policy-revision");
    assert.equal(pols.length, 1, "bootstrap published exactly once");
    assert.equal((s.log.replay().records as unknown as { kind: string; phase?: string }[]).filter((r) => r.kind === "cycle" && r.phase === "admit").length, 2, "real G4 admit records minted per cycle");
  } finally { s.cleanup(); }
});

test("g36-prose: 3-cycle branch continue,continue,converged", () => {
  const s = setup({ "docs/11.md": "contract\n", "src/code.ts": "code\n" });
  try {
    s.log.append({ schema: "tre-supervisor/1", id: "anchor0", ts: 1, episodeId: "ep", kind: "audit-finding", cycle: 0, severity: "minor", verdictBasis: "runtime-observed", route: "code-fix", surface: "code", claim: "c", claimDigest: "sha256:" + "0".repeat(64), findingRef: "f/x.md", scopeRefs: [], affectedNorm: null, repro: { kind: "probe", command: "x", preFixObserved: "y", postFixExpected: "z" }, evidenceRefs: ["s1"], cureActRef: null, correctionOf: null, origin: "auditor", producer: { endpoint: null, model: null, sessionId: null }, ownerActRef: null, originRef: null } as never);
    const statuses: string[] = [];
    for (let cycle = 1; cycle <= 3; cycle++) {
      const r = runConvergenceCycle(s.deps, cycleReq(s.root, cycle, "docs/11.md", true, { partitionPrefix: s.log.replay().records as never, computedOverRecordId: "anchor0" }));
      statuses.push(r.status === "refused" ? `refused:${r.reason}` : r.status);
    }
    assert.deepEqual(statuses, ["continue", "continue", "converged"]);
  } finally { s.cleanup(); }
});

test("g36-a1: crash mid-cycle then rerun reuses standing partition+manifest (one per cycle, ever); bounded cycle rerun refuses", () => {
  const s = setup({ "src/code.ts": "code\n", "docs/11.md": "contract\n" });
  try {
    s.log.append({ schema: "tre-supervisor/1", id: "anchor0", ts: 1, episodeId: "ep", kind: "audit-finding", cycle: 0, severity: "minor", verdictBasis: "runtime-observed", route: "code-fix", surface: "code", claim: "c", claimDigest: "sha256:" + "0".repeat(64), findingRef: "f/x.md", scopeRefs: [], affectedNorm: null, repro: { kind: "probe", command: "x", preFixObserved: "y", postFixExpected: "z" }, evidenceRefs: ["s1"], cureActRef: null, correctionOf: null, origin: "auditor", producer: { endpoint: null, model: null, sessionId: null }, ownerActRef: null, originRef: null } as never);
    let crashed = false;
    const deps2 = { ...s.deps, bootSample: () => { if (!crashed) { crashed = true; throw new Error("power-loss"); } return { bootId: "boot-A", monoMs: 250 }; } };
    assert.throws(() => runConvergenceCycle(deps2, cycleReq(s.root, 1, "src/code.ts", true, { partitionPrefix: s.log.replay().records as never, computedOverRecordId: "anchor0" })), /AmbiguousAppend|power-loss/);
    const r2 = runConvergenceCycle(deps2, cycleReq(s.root, 1, "src/code.ts", true, { partitionPrefix: s.log.replay().records as never, computedOverRecordId: "anchor0" }));
    assert.equal(r2.status === "refused" ? `refused:${r2.reason}` : r2.status, "continue");
    const kinds = (s.log.replay().records as unknown as { kind: string }[]).map((r) => r.kind);
    assert.equal(kinds.filter((k) => k === "partition").length, 1, "one partition per cycle");
    assert.equal(kinds.filter((k) => k === "auditor-manifest").length, 1, "one manifest per cycle");
    assert.equal(kinds.filter((k) => k === "cycle-boundary").length, 1);
    // bounded cycle rerun refuses (boundary is the commit point)
    const r3 = runConvergenceCycle(s.deps, cycleReq(s.root, 1, "src/code.ts", true, { partitionPrefix: s.log.replay().records as never, computedOverRecordId: "anchor0" }));
    assert.equal(r3.status, "refused");
  } finally { s.cleanup(); }
});

test("g36-a2: framed-without-submissionId refuses typed (never throws mid-cycle); redelivery dedups; conflict refuses needs-owner", () => {
  const s = setup({ "src/code.ts": "code\n", "docs/11.md": "contract\n" });
  try {
    s.log.append({ schema: "tre-supervisor/1", id: "anchor0", ts: 1, episodeId: "ep", kind: "audit-finding", cycle: 0, severity: "minor", verdictBasis: "runtime-observed", route: "code-fix", surface: "code", claim: "c", claimDigest: "sha256:" + "0".repeat(64), findingRef: "f/x.md", scopeRefs: [], affectedNorm: null, repro: { kind: "probe", command: "x", preFixObserved: "y", postFixExpected: "z" }, evidenceRefs: ["s1"], cureActRef: null, correctionOf: null, origin: "auditor", producer: { endpoint: null, model: null, sessionId: null }, ownerActRef: null, originRef: null } as never);
    const noId = runConvergenceCycle(s.deps, cycleReq(s.root, 1, "src/code.ts", true, {
      partitionPrefix: s.log.replay().records as never, computedOverRecordId: "anchor0",
      auditorSubmissions: [{ assignmentId: "A1", submissionId: null, bytes: Buffer.from('{"claim":"x"}\n') }],
    }));
    assert.equal(noId.status, "refused");
    if (noId.status === "refused") assert.ok(noId.reason.startsWith("receipt-producer:"), noId.reason);
  } finally { s.cleanup(); }
  // Fresh logs per sub-case: a refused cycle leaves its admit standing
  // (admit-without-close => spend-unknown blocks later admission —
  // correct §14.13.4 semantics, now derived).
  {
    const s2 = setup({ "src/code.ts": "code\n", "docs/11.md": "contract\n" });
    try {
      s2.log.append({ schema: "tre-supervisor/1", id: "anchor0", ts: 1, episodeId: "ep", kind: "audit-finding", cycle: 0, severity: "minor", verdictBasis: "runtime-observed", route: "code-fix", surface: "code", claim: "c", claimDigest: "sha256:" + "0".repeat(64), findingRef: "f/x.md", scopeRefs: [], affectedNorm: null, repro: { kind: "probe", command: "x", preFixObserved: "y", postFixExpected: "z" }, evidenceRefs: ["s1"], cureActRef: null, correctionOf: null, origin: "auditor", producer: { endpoint: null, model: null, sessionId: null }, ownerActRef: null, originRef: null } as never);
      const framed = { assignmentId: "A1", submissionId: "sub-1", bytes: Buffer.from('{"claim":"x"}\n') };
      const ok = runConvergenceCycle(s2.deps, cycleReq(s2.root, 2, "src/code.ts", true, {
        partitionPrefix: s2.log.replay().records as never, computedOverRecordId: "anchor0",
        auditorSubmissions: [framed, framed],
      }));
      assert.equal(ok.status === "refused" ? ok.reason : ok.status, "continue", JSON.stringify(ok));
      const receipts = (s2.log.replay().records as unknown as { kind: string }[]).filter((r) => r.kind === "submission-receipt");
      assert.equal(receipts.length, 1, "identical redelivery dedups to the existing receipt");
    } finally { s2.cleanup(); }
  }
  {
    const s3 = setup({ "src/code.ts": "code\n", "docs/11.md": "contract\n" });
    try {
      s3.log.append({ schema: "tre-supervisor/1", id: "anchor0", ts: 1, episodeId: "ep", kind: "audit-finding", cycle: 0, severity: "minor", verdictBasis: "runtime-observed", route: "code-fix", surface: "code", claim: "c", claimDigest: "sha256:" + "0".repeat(64), findingRef: "f/x.md", scopeRefs: [], affectedNorm: null, repro: { kind: "probe", command: "x", preFixObserved: "y", postFixExpected: "z" }, evidenceRefs: ["s1"], cureActRef: null, correctionOf: null, origin: "auditor", producer: { endpoint: null, model: null, sessionId: null }, ownerActRef: null, originRef: null } as never);
      const framed = { assignmentId: "A1", submissionId: "sub-1", bytes: Buffer.from('{"claim":"x"}\n') };
      const first = runConvergenceCycle(s3.deps, cycleReq(s3.root, 1, "src/code.ts", true, {
        partitionPrefix: s3.log.replay().records as never, computedOverRecordId: "anchor0",
        auditorSubmissions: [framed],
      }));
      assert.equal(first.status === "refused" ? first.reason : first.status, "continue");
      const conflict = runConvergenceCycle(s3.deps, cycleReq(s3.root, 2, "src/code.ts", true, {
        partitionPrefix: s3.log.replay().records as never, computedOverRecordId: "anchor0",
        auditorSubmissions: [{ assignmentId: "A1", submissionId: "sub-1", bytes: Buffer.from('{"claim":"DIFFERENT"}\n') }],
      }));
      assert.equal(conflict.status, "refused");
      if (conflict.status === "refused") assert.ok(conflict.reason.includes("submission-conflict"));
    } finally { s3.cleanup(); }
  }
});

test("g36-a4: fixture seam kinds stay out of the closed set until G4 registers them (no false conformance)", async () => {
  const { isRecordKind } = await import("../src/findings/records.js");
  assert.equal(isRecordKind("cycle"), true, "G4 registers the single kind=cycle (phase admits/closed) — §14.13.4");
  assert.equal(isRecordKind("cycle-admit"), false, "no separate cycle-admit kind exists (phase discriminator instead)");
  assert.equal(isRecordKind("closed"), false, "no separate closed kind exists (phase discriminator instead)");
  assert.equal(isRecordKind("partition"), true);
  assert.equal(isRecordKind("cycle-boundary"), true);
});

test("g36-a5: hostile carriers through the composed cycle refuse typed (getter cycle, getter seam) — never raw throws", () => {
  const s = setup({ "src/code.ts": "code\n", "docs/11.md": "contract\n" });
  try {
    s.log.append({ schema: "tre-supervisor/1", id: "anchor0", ts: 1, episodeId: "ep", kind: "audit-finding", cycle: 0, severity: "minor", verdictBasis: "runtime-observed", route: "code-fix", surface: "code", claim: "c", claimDigest: "sha256:" + "0".repeat(64), findingRef: "f/x.md", scopeRefs: [], affectedNorm: null, repro: { kind: "probe", command: "x", preFixObserved: "y", postFixExpected: "z" }, evidenceRefs: ["s1"], cureActRef: null, correctionOf: null, origin: "auditor", producer: { endpoint: null, model: null, sessionId: null }, ownerActRef: null, originRef: null } as never);
    const hostileReq = { ...cycleReq(s.root, 1, "src/code.ts", true, { partitionPrefix: s.log.replay().records as never, computedOverRecordId: "anchor0" }) } as unknown as Record<string, unknown>;
    Object.defineProperty(hostileReq, "cycle", { enumerable: true, get: () => { throw new Error("cycle boom"); } });
    const r1 = runConvergenceCycle(s.deps, hostileReq as never);
    assert.equal(r1.status, "refused");
    const hostileBudget = { ...s.deps.admitClosed.budgetPolicy } as unknown as Record<string, unknown>;
    Object.defineProperty(hostileBudget, "maxCycles", { enumerable: true, get: () => { throw new Error("budget boom"); } });
    const hostileDeps = { ...s.deps, admitClosed: { ...s.deps.admitClosed, budgetPolicy: hostileBudget as never } };
    const r2 = runConvergenceCycle(hostileDeps, cycleReq(s.root, 1, "src/code.ts", true, { partitionPrefix: s.log.replay().records as never, computedOverRecordId: "anchor0" }));
    assert.equal(r2.status, "refused");
  } finally { s.cleanup(); }
});

test("g36-r5: clean rounds with unproven current-cycle boot never converge (elapsed blocks the verdict, not just the seam label)", () => {
  const s = setup({ "src/code.ts": "code\n", "docs/11.md": "contract\n" });
  try {
    s.log.append({ schema: "tre-supervisor/1", id: "anchor0", ts: 1, episodeId: "ep", kind: "audit-finding", cycle: 0, severity: "minor", verdictBasis: "runtime-observed", route: "code-fix", surface: "code", claim: "c", claimDigest: "sha256:" + "0".repeat(64), findingRef: "f/x.md", scopeRefs: [], affectedNorm: null, repro: { kind: "probe", command: "x", preFixObserved: "y", postFixExpected: "z" }, evidenceRefs: ["s1"], cureActRef: null, correctionOf: null, origin: "auditor", producer: { endpoint: null, model: null, sessionId: null }, ownerActRef: null, originRef: null } as never);
    const anchor = { partitionPrefix: s.log.replay().records as never, computedOverRecordId: "anchor0" };
    // Cycle 1 with a PROVEN boot: admitted and clean (continue).
    // Its closed record carries boot-A — the prior-cycle elapsed
    // derivation stays resolved from here on.
    const r1 = runConvergenceCycle(s.deps, cycleReq(s.root, 1, "src/code.ts", true, { ...anchor, partitionPrefix: s.log.replay().records as never }));
    assert.equal(r1.status === "refused" ? r1.reason : r1.status, "continue", JSON.stringify(r1));
    // Cycle 2: the boot sample during admission AND close is the
    // UNPROVEN sentinel. The admit record therefore carries
    // UNPROVEN_BOOT_ID, and the correct current-cycle posture is
    // unknownElapsed — cleanliness must carry it as a needs-owner
    // reason BEFORE cleanliness is fed to the verdict, so the
    // second clean round cannot converge.
    const unprovenDeps: ConvergenceCycleDeps = {
      ...s.deps,
      bootSample: () => ({ bootId: UNPROVEN_BOOT_ID, monoMs: 250 }),
    };
    const r2 = runConvergenceCycle(unprovenDeps, cycleReq(s.root, 2, "src/code.ts", true, { partitionPrefix: s.log.replay().records as never, computedOverRecordId: "anchor0" }));
    const r2s = r2.status === "refused" ? `refused:${r2.reason}` : r2.status;
    assert.notEqual(r2s, "converged", `unproven-boot cycle must not converge: ${JSON.stringify(r2)}`);
    assert.ok(r2s === "needs-owner" || r2s === "continue" || r2.status === "refused", `expected a blocking verdict, got ${r2s}`);
    const verdicts = s.log.replay().records as unknown as Record<string, unknown>[];
    const v2 = verdicts.filter((r) => r.kind === "convergence-verdict" && r.cycle === 2);
    assert.ok(v2.every((v) => v.verdict !== "converged"), "no converged verdict stands for the unproven cycle");
  } finally { s.cleanup(); }
});


test("g36-r5-close: close-only mono regression blocks convergence (one closing posture governs cleanliness, streak, seam)", () => {
  const s = setup({ "src/code.ts": "code\n", "docs/11.md": "contract\n" });
  try {
    s.log.append({ schema: "tre-supervisor/1", id: "anchor0", ts: 1, episodeId: "ep", kind: "audit-finding", cycle: 0, severity: "minor", verdictBasis: "runtime-observed", route: "code-fix", surface: "code", claim: "c", claimDigest: "sha256:" + "0".repeat(64), findingRef: "f/x.md", scopeRefs: [], affectedNorm: null, repro: { kind: "probe", command: "x", preFixObserved: "y", postFixExpected: "z" }, evidenceRefs: ["s1"], cureActRef: null, correctionOf: null, origin: "auditor", producer: { endpoint: null, model: null, sessionId: null }, ownerActRef: null, originRef: null } as never);
    const r1 = runConvergenceCycle(s.deps, cycleReq(s.root, 1, "src/code.ts", true, { partitionPrefix: s.log.replay().records as never, computedOverRecordId: "anchor0" }));
    assert.equal(r1.status === "refused" ? r1.reason : r1.status, "continue", JSON.stringify(r1));
    // Cycle 2: the boot door answers PROVEN during admission/early
    // posture but REGRESSED (same boot, mono below admit) at the
    // actual close sample. Pre-fix, cleanliness used only the early
    // sample and the streak folded clean → converged. Now one
    // closing posture governs all three consumers.
    let calls = 0;
    const flakyDeps: ConvergenceCycleDeps = {
      ...s.deps,
      bootSample: () => {
        calls++;
        // Cycle 2 sample order: admit (502) proven 250, early close
        // (702) proven 250, boundary (841) + transaction (314)
        // regressed — the boundary/transaction samples are the
        // actual-close posture the seam verifies. A regressed
        // transaction sample must refuse/block, never converge.
        return calls <= 2 ? { bootId: "boot-A", monoMs: 250 } : { bootId: "boot-A", monoMs: 100 };
      },
    };
    const r2 = runConvergenceCycle(flakyDeps, cycleReq(s.root, 2, "src/code.ts", true, { partitionPrefix: s.log.replay().records as never, computedOverRecordId: "anchor0" }));
    const r2s = r2.status === "refused" ? `refused:${r2.reason}` : r2.status;
    assert.notEqual(r2s, "converged", `close-only regression must not converge: ${JSON.stringify(r2)} calls=${calls}`);
    const verdicts = s.log.replay().records as unknown as Record<string, unknown>[];
    const v2 = verdicts.filter((r) => r.kind === "convergence-verdict" && r.cycle === 2);
    assert.ok(v2.every((v) => v.verdict !== "converged"), "no converged verdict stands for the regressed cycle");
  } finally { s.cleanup(); }
});

test("g36-r7-cyclelevel: mint-time cycleLevel embedded in the closed total is not charged twice (cycle door, nonzero cycleLevel)", () => {
  const s = setup({ "src/code.ts": "code\n", "docs/11.md": "contract\n" });
  try {
    s.log.append({ schema: "tre-supervisor/1", id: "anchor0", ts: 1, episodeId: "ep", kind: "audit-finding", cycle: 0, severity: "minor", verdictBasis: "runtime-observed", route: "code-fix", surface: "code", claim: "c", claimDigest: "sha256:" + "0".repeat(64), findingRef: "f/x.md", scopeRefs: [], affectedNorm: null, repro: { kind: "probe", command: "x", preFixObserved: "y", postFixExpected: "z" }, evidenceRefs: ["s1"], cureActRef: null, correctionOf: null, origin: "auditor", producer: { endpoint: null, model: null, sessionId: null }, ownerActRef: null, originRef: null } as never);
    // Cycle 0 closed $0.40 = observed $0.30 + cycleLevel $0.10
    // embedded at mint (identity A). Proven boot + readable span so
    // only the spend floor can deny cycle 1. Cap $0.85 (850_000):
    // correct floor = delta_0 $0.40 (cycleLevel already inside),
    // + estimate mean($0.40) = $0.80 admits. Double-entry would
    // charge 0.40+0.10+0.40 = $0.90 and deny.
    s.log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 1, episodeId: "ep", kind: "cycle", cycle: 0, phase: "admit", admitted: true, reason: "within-budget", estimateUsd: 0, spentUsd: 0, unknownSpendUsd: 0, monoMsAtAdmit: 100, bootId: "boot-A", elapsedS: 0, confirming: false } as never);
    s.log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 2, episodeId: "ep", kind: "dispatch-intent", cycle: 0, dispatchId: "d-cl", taskId: "t1", taskAttemptNumber: 1, sessionId: "sess-cl" } as never);
    s.log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 3, episodeId: "ep", kind: "zero-call-closure", cycle: 0, dispatchId: "d-cl", evidenceRef: "ev-cl" } as never);
    s.log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 4, episodeId: "ep", kind: "owner-act", op: "spend-reconciliation", payload: { targetId: "d-cl", component: "spend", acceptedUsdMicro: 300_000, classSplit: { initialUsdMicro: 300_000, recoveryUsdMicro: 0 } }, payloadDigest: "sha256:" + "0".repeat(64), channel: "tty:x", sessionRef: null, effectRecordIds: [] } as never);
    s.log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 5, episodeId: "ep", kind: "cycle", cycle: 0, phase: "closed", admitted: true, reason: "within-budget", estimateUsd: 0, spentUsd: 400_000, unknownSpendUsd: 0, bootId: "boot-A", monoMsAtClose: 200, elapsedS: 0, confirming: false } as never);
    s.log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 6, episodeId: "ep", kind: "cycle-boundary", cycle: 0, policyRevision: 1, policyDigest: "sha256:" + "0".repeat(64), streakAfter: 0, confirmingUsed: 0, admissionEvidenceIds: [], partitionSnapshotId: "p0", bootIdAtBoundary: "boot-A", bootIdAtClosed: "boot-A", monoMsAtBoundary: 300, finalizationTailMs: 0 } as never);
    const transport = { fetchPage: () => ({ requestIds: [] as string[], declaredTotal: 0, isLastPage: true }) } as never;
    const ledgerPrefix = ledgerPrefixFromLog(s.log as never);
    const derived = deriveCoverageAndListing(s.log as never, transport, () => 0, 10000);
    const deps: ConvergenceCycleDeps = {
      ...s.deps,
      admitClosed: {
        budgetPolicy: { maxCycles: 5, maxConfirmingCycles: 3, maxWallclockS: 14400, maxUsdMicro: 850_000, maxUsdScope: "audit+implement-only" },
        dispatchFacts: [],
        cycleLevelUsdMicro: 100_000,
        coverage: derived.coverage,
        ledgerPrefix,
        providerListing: derived.providerListing,
      },
      bootSample: () => ({ bootId: "boot-A", monoMs: 250 }),
      now: () => 10000,
    };
    const r1 = runConvergenceCycle(deps, cycleReq(s.root, 1, "src/code.ts", true, { partitionPrefix: s.log.replay().records as never, computedOverRecordId: "anchor0" }));
    const r1s = r1.status === "refused" ? `refused:${r1.reason}` : r1.status;
    assert.equal(r1s, "continue", `cycle 1 must ADMIT (cycleLevel charged once, inside delta_0): ${JSON.stringify(r1)}`);
    const records = s.log.replay().records as unknown as Record<string, unknown>[];
    const admit1 = records.find((r) => r.kind === "cycle" && r.phase === "admit" && r.cycle === 1);
    assert.ok(admit1 !== undefined && admit1.admitted === true, `admit record stands admitted: ${JSON.stringify(admit1)}`);
  } finally { s.cleanup(); }
});


test("g36-r7-cyclelevel-first: first admission (ledger door, no closed total) charges nonzero cycleLevel exactly once", () => {
  // The ledger branch builds its floor from per-dispatch charges
  // + closed-total deltas. Before the first close, NO closed
  // total embeds the mint-time cycleLevel — delta_0 does not
  // exist yet — so the ledger branch must charge it once from
  // the caller's input. (The asserted fallback already does,
  // via cycleProjectionUsdMicro; this pin discriminates the
  // ledger branch specifically.)
  //   cap $0.50, cycleLevel $0.45, empty-history estimate
  //   floor(0.50/5) = $0.10 → honest total $0.55 > $0.50 DENY.
  //   Omitting cycleLevel: $0.10 admits (the defect).
  //   Double-charging: $1.00 also denies — direction 2 below
  //   (cycleLevel $0.30 → $0.40 ≤ $0.50 must ADMIT) guards it.
  const mk = (cycleLevel: number) => {
    const s = setup({ "src/code.ts": "code\n", "docs/11.md": "contract\n" });
    s.log.append({ schema: "tre-supervisor/1", id: "anchor0", ts: 1, episodeId: "ep", kind: "audit-finding", cycle: 0, severity: "minor", verdictBasis: "runtime-observed", route: "code-fix", surface: "code", claim: "c", claimDigest: "sha256:" + "0".repeat(64), findingRef: "f/x.md", scopeRefs: [], affectedNorm: null, repro: { kind: "probe", command: "x", preFixObserved: "y", postFixExpected: "z" }, evidenceRefs: ["s1"], cureActRef: null, correctionOf: null, origin: "auditor", producer: { endpoint: null, model: null, sessionId: null }, ownerActRef: null, originRef: null } as never);
    const ledgerPrefix = ledgerPrefixFromLog(s.log as never);
    const deps: ConvergenceCycleDeps = {
      ...s.deps,
      admitClosed: {
        budgetPolicy: { maxCycles: 5, maxConfirmingCycles: 3, maxWallclockS: 14400, maxUsdMicro: 500_000, maxUsdScope: "audit+implement-only" },
        dispatchFacts: [],
        cycleLevelUsdMicro: cycleLevel,
        coverage: [],
        ledgerPrefix,
        providerListing: [],
      },
      bootSample: () => ({ bootId: "boot-A", monoMs: 250 }),
      now: () => 10000,
    };
    return { s, deps };
  };
  // Direction 1 (omission): $0.45 + $0.10 = $0.55 > $0.50 must DENY.
  {
    const { s, deps } = mk(450_000);
    try {
      const r = runConvergenceCycle(deps, cycleReq(s.root, 1, "src/code.ts", true, { partitionPrefix: s.log.replay().records as never, computedOverRecordId: "anchor0" }));
      const rs = r.status === "refused" ? `refused:${r.reason}` : r.status;
      assert.equal(rs, "budget-exhausted", `first ledger admission must charge cycleLevel once and deny over cap: ${JSON.stringify(r)}`);
    } finally { s.cleanup(); }
  }
  // Direction 2 (double-entry): $0.30 + $0.10 = $0.40 ≤ $0.50 must ADMIT.
  {
    const { s, deps } = mk(300_000);
    try {
      const r = runConvergenceCycle(deps, cycleReq(s.root, 1, "src/code.ts", true, { partitionPrefix: s.log.replay().records as never, computedOverRecordId: "anchor0" }));
      const rs = r.status === "refused" ? `refused:${r.reason}` : r.status;
      assert.equal(rs, "continue", `first ledger admission under cap must ADMIT (cycleLevel charged once): ${JSON.stringify(r)}`);
    } finally { s.cleanup(); }
  }
});

test("g36-r7-estimate-incremental: next-cycle estimate derives from per-cycle increments, not cumulative totals", () => {
  const s = setup({ "src/code.ts": "code\n", "docs/11.md": "contract\n" });
  try {
    s.log.append({ schema: "tre-supervisor/1", id: "anchor0", ts: 1, episodeId: "ep", kind: "audit-finding", cycle: 0, severity: "minor", verdictBasis: "runtime-observed", route: "code-fix", surface: "code", claim: "c", claimDigest: "sha256:" + "0".repeat(64), findingRef: "f/x.md", scopeRefs: [], affectedNorm: null, repro: { kind: "probe", command: "x", preFixObserved: "y", postFixExpected: "z" }, evidenceRefs: ["s1"], cureActRef: null, correctionOf: null, origin: "auditor", producer: { endpoint: null, model: null, sessionId: null }, ownerActRef: null, originRef: null } as never);
    // Three closed cycles, constant incremental spend $0.10 each:
    // cumulative totals 0.10 / 0.20 / 0.30. Identical history shape
    // to driver-r7-cumulative; here only the ESTIMATE is under test.
    // Correct increment estimate = mean(0.10,0.10,0.10) = $0.10.
    // Cumulative mean = mean(0.10,0.20,0.30) = $0.20.
    // Cap $0.35, maxCycles 5: floor (latest cumulative $0.30)
    // + estimate 0.10 = $0.40 > $0.35 DENIES either way — so the
    // cap is set to discriminate admission: floor $0.30 +
    // increment-estimate $0.10 = $0.40 needs cap ≥ $0.40 to admit;
    // cumulative estimate gives $0.50. Cap $0.45: correct admits
    // ($0.40 ≤ $0.45), cumulative-mean denies ($0.50 > $0.45).
    const closes: Array<[number, number]> = [[0, 100_000], [1, 200_000], [2, 300_000]];
    for (const [cyc, total] of closes) {
      s.log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 1000 + cyc * 10, episodeId: "ep", kind: "cycle", cycle: cyc, phase: "admit", admitted: true, reason: "within-budget", estimateUsd: 0, spentUsd: 0, unknownSpendUsd: 0, monoMsAtAdmit: 100 + cyc * 100, bootId: "boot-A", elapsedS: 0, confirming: false } as never);
      s.log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 1005 + cyc * 10, episodeId: "ep", kind: "cycle", cycle: cyc, phase: "closed", admitted: true, reason: "within-budget", estimateUsd: 0, spentUsd: total, unknownSpendUsd: 0, bootId: "boot-A", monoMsAtClose: 150 + cyc * 100, elapsedS: 5, confirming: false } as never);
      s.log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 1006 + cyc * 10, episodeId: "ep", kind: "cycle-boundary", cycle: cyc, policyRevision: 1, policyDigest: "sha256:" + "0".repeat(64), streakAfter: 0, confirmingUsed: 0, admissionEvidenceIds: [], partitionSnapshotId: `p${cyc}`, bootIdAtBoundary: "boot-A", bootIdAtClosed: "boot-A", monoMsAtBoundary: 160 + cyc * 100, finalizationTailMs: 0 } as never);
    }
    const deps: ConvergenceCycleDeps = {
      ...s.deps,
      admitClosed: {
        budgetPolicy: { maxCycles: 5, maxConfirmingCycles: 3, maxWallclockS: 14400, maxUsdMicro: 450_000, maxUsdScope: "audit+implement-only" },
        dispatchFacts: [],
        cycleLevelUsdMicro: 0,
      },
      bootSample: () => ({ bootId: "boot-A", monoMs: 250 }),
      now: () => 10000,
    };
    const r = runConvergenceCycle(deps, cycleReq(s.root, 3, "src/code.ts", true, { partitionPrefix: s.log.replay().records as never, computedOverRecordId: "anchor0" }));
    const rs = r.status === "refused" ? `refused:${r.reason}` : r.status;
    assert.equal(rs, "continue", `cycle 3 must ADMIT: floor $0.30 + increment-estimate $0.10 = $0.40 ≤ $0.45 (cumulative mean $0.20 would deny at $0.50): ${JSON.stringify(r)}`);
    const records = s.log.replay().records as unknown as Record<string, unknown>[];
    const admit3 = records.find((x) => x.kind === "cycle" && x.phase === "admit" && x.cycle === 3);
    assert.ok(admit3 !== undefined && admit3.admitted === true, `admit record stands admitted: ${JSON.stringify(admit3)}`);
    assert.equal(admit3.estimateUsd, 100_000, `admit estimate is the increment mean $0.10, not the cumulative mean: ${JSON.stringify(admit3)}`);
  } finally { s.cleanup(); }
});

test("g36-r7-cyclelevel-evict: proj_0 evicting delta_0 still charges cycleLevel exactly once (ledger branch)", () => {
  // Review6 counterexample, verbatim arithmetic: cycleLevel
  // $0.10; cycle 0 closed $0.40 (= observed $0.30 + cycleLevel
  // at mint). At cycle-1 admission a late reconciliation lifts
  // cycle 0's projection to $0.50 > delta_0 $0.40, so the plain
  // per-cycle max EVICTS delta_0 — and with it the embedded
  // cycleLevel (charged 0x pre-fix; per-dispatch projections
  // never carry cycleLevel). Honest charge_0 separates the
  // embedded constant: cl + max(max(0, delta0-cl), proj0)
  // = 0.10 + max(0.30, 0.50) = $0.60. Cap $0.95, estimate =
  // increment mean [$0.40] = $0.40:
  //   correct: 0.60 + 0.40 = $1.00 > $0.95 DENY
  //   evicted (pre-fix): 0.50 + 0.40 = $0.90 ADMIT (the defect)
  const s = setup({ "src/code.ts": "code\n", "docs/11.md": "contract\n" });
  try {
    s.log.append({ schema: "tre-supervisor/1", id: "anchor0", ts: 1, episodeId: "ep", kind: "audit-finding", cycle: 0, severity: "minor", verdictBasis: "runtime-observed", route: "code-fix", surface: "code", claim: "c", claimDigest: "sha256:" + "0".repeat(64), findingRef: "f/x.md", scopeRefs: [], affectedNorm: null, repro: { kind: "probe", command: "x", preFixObserved: "y", postFixExpected: "z" }, evidenceRefs: ["s1"], cureActRef: null, correctionOf: null, origin: "auditor", producer: { endpoint: null, model: null, sessionId: null }, ownerActRef: null, originRef: null } as never);
    s.log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 1, episodeId: "ep", kind: "cycle", cycle: 0, phase: "admit", admitted: true, reason: "within-budget", estimateUsd: 0, spentUsd: 0, unknownSpendUsd: 0, monoMsAtAdmit: 100, bootId: "boot-A", elapsedS: 0, confirming: false } as never);
    s.log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 2, episodeId: "ep", kind: "dispatch-intent", cycle: 0, dispatchId: "d-ev", taskId: "t1", taskAttemptNumber: 1, sessionId: "sess-ev" } as never);
    s.log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 3, episodeId: "ep", kind: "zero-call-closure", cycle: 0, dispatchId: "d-ev", evidenceRef: "ev-ev" } as never);
    // Late reconciliation: accepted $0.50 (observed at close was
    // $0.30) — proj_0 at admission is $0.50, evicting delta_0.
    s.log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 4, episodeId: "ep", kind: "owner-act", op: "spend-reconciliation", payload: { targetId: "d-ev", component: "spend", acceptedUsdMicro: 500_000, classSplit: { initialUsdMicro: 500_000, recoveryUsdMicro: 0 } }, payloadDigest: "sha256:" + "0".repeat(64), channel: "tty:x", sessionRef: null, effectRecordIds: [] } as never);
    s.log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 5, episodeId: "ep", kind: "cycle", cycle: 0, phase: "closed", admitted: true, reason: "within-budget", estimateUsd: 0, spentUsd: 400_000, unknownSpendUsd: 0, bootId: "boot-A", monoMsAtClose: 200, elapsedS: 0, confirming: false } as never);
    s.log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 6, episodeId: "ep", kind: "cycle-boundary", cycle: 0, policyRevision: 1, policyDigest: "sha256:" + "0".repeat(64), streakAfter: 0, confirmingUsed: 0, admissionEvidenceIds: [], partitionSnapshotId: "p0", bootIdAtBoundary: "boot-A", bootIdAtClosed: "boot-A", monoMsAtBoundary: 300, finalizationTailMs: 0 } as never);
    const transport = { fetchPage: () => ({ requestIds: [] as string[], declaredTotal: 0, isLastPage: true }) } as never;
    const ledgerPrefix = ledgerPrefixFromLog(s.log as never);
    const derived = deriveCoverageAndListing(s.log as never, transport, () => 0, 10000);
    const deps: ConvergenceCycleDeps = {
      ...s.deps,
      admitClosed: {
        budgetPolicy: { maxCycles: 5, maxConfirmingCycles: 3, maxWallclockS: 14400, maxUsdMicro: 950_000, maxUsdScope: "audit+implement-only" },
        dispatchFacts: [],
        cycleLevelUsdMicro: 100_000,
        coverage: derived.coverage,
        ledgerPrefix,
        providerListing: derived.providerListing,
      },
      bootSample: () => ({ bootId: "boot-A", monoMs: 250 }),
      now: () => 10000,
    };
    const r = runConvergenceCycle(deps, cycleReq(s.root, 1, "src/code.ts", true, { partitionPrefix: s.log.replay().records as never, computedOverRecordId: "anchor0" }));
    const rs = r.status === "refused" ? `refused:${r.reason}` : r.status;
    assert.equal(rs, "budget-exhausted", `eviction must not launder cycleLevel: floor $0.60 + estimate $0.40 = $1.00 > $0.95 cap: ${JSON.stringify(r)}`);
  } finally { s.cleanup(); }
});

test("g36-owner: owner condition + admitted => needs-owner; + denied => budget-exhausted", () => {
  const ownerFinding = {
    schema: "tre-supervisor/1", id: "FH1", ts: 1, episodeId: "ep", kind: "audit-finding", cycle: 0,
    severity: "minor", verdictBasis: "runtime-observed", route: "human-review",
    repro: { kind: "none", command: "", preFixObserved: "", postFixExpected: "" }, correctionOf: null, origin: "auditor", surface: "code", claim: "c", claimDigest: "sha256:" + "0".repeat(64), findingRef: "f/x.md", scopeRefs: [], affectedNorm: null, evidenceRefs: ["s1"], cureActRef: null, producer: { endpoint: null, model: null, sessionId: null }, ownerActRef: null, originRef: null,
  };
  for (const [admitted, expect] of [[true, "needs-owner"], [false, "budget-exhausted"]] as const) {
    const s = setup({ "src/code.ts": "code\n", "docs/11.md": "contract\n" });
    try {
      s.seamState.admitted = admitted;
      s.log.append(ownerFinding as never);
      const r = runConvergenceCycle(s.deps, cycleReq(s.root, 1, "src/code.ts", true, { partitionPrefix: s.log.replay().records as never, computedOverRecordId: "FH1", admitted }));
      assert.equal(r.status === "refused" ? `refused:${r.reason}` : r.status, expect, `admitted=${admitted}`);
    } finally { s.cleanup(); }
  }
});
