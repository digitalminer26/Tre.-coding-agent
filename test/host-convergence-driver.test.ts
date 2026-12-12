/**
 * Production-wiring regression pins for the host convergence
 * composition (convergence-driver.ts):
 *  - fail-closed provider transport never reads complete;
 *  - ledger derivation from the durable prefix (reconciliations,
 *    disputed calls, coverage listing);
 *  - session-submission collection (assistant text blocks only);
 *  - settlement gate resolves the call's session and refuses on
 *    incomplete listings;
 *  - resolved ratification application (CAS-valid note applies,
 *    prose never parses);
 *  - graph driver repeats derived cycles to a verdict using
 *    asserted completions (test wiring) with derived inputs.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { S5Log } from "../src/findings/s5log.js";
import {
  failClosedSessionTransport, makeProviderSessionQuery, deriveReconciliations,
  deriveDisputedCallIds, ledgerPrefixFromLog, deriveCoverageAndListing,
  collectSessionSubmissions, makeSettlementGate, applyResolvedRatifications,
  driveGraphConvergence, readOwnerQueueEntries, type GraphCycleInputs,
} from "../src/host/supervise.js";
import { fetchCompleteSessionListing } from "../src/findings/provider-session.js";
import { mintUlid } from "../src/findings/ulid.js";
import { provisionAttestation } from "../src/findings/provisioning.js";
import { installDeploymentEntry } from "../src/findings/deployment-ledger.js";
import type { EpisodeGraph } from "../src/episode/journal.js";
import type { ConvergencePolicy } from "../src/findings/policy.js";
import type { AuditorRoundCompletionRecord } from "../src/findings/records.js";

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const POLICY: ConvergencePolicy = {
  cleanRoundsRequired: 2, cleanRoundsRequiredProseContract: 3, minDistinctAuditorFamilies: 2,
  families: { impl: "fam-impl", "m-openai": "openai", "m-anth": "anthropic" },
  contractTextPaths: ["docs/11.md"], opinionBlockers: "owner-only",
};

function tmpRoot(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "tre-drv-"));
  const segs = root.split(path.sep).filter(Boolean); let cur: string = path.sep;
  for (const s of segs) { cur = path.join(cur, s); try { chmodSync(cur, 0o750); } catch { /* sys */ } }
  return root;
}

test("driver-provider: fail-closed transport proves nothing; injected complete listing reads complete", () => {
  const ev = fetchCompleteSessionListing(failClosedSessionTransport, "sess-1", { sinceMs: 0, acquiredAtMs: 100 });
  assert.equal(ev.complete, false);
  const q = makeProviderSessionQuery({
    fetchPage: () => ({ requestIds: ["r1"], declaredTotal: 1, isLastPage: true }),
  }, () => ({ sinceMs: 0, acquiredAtMs: 100 }));
  assert.deepEqual(q.querySession("sess-1"), { complete: true, requestIds: ["r1"] });
  const qBad = makeProviderSessionQuery({
    fetchPage: () => ({ requestIds: ["r1"], declaredTotal: 2, isLastPage: true }),
  }, () => ({ sinceMs: 0, acquiredAtMs: 100 }));
  assert.equal(qBad.querySession("sess-1")!.complete, false, "truncated listing never reads complete");
});

test("driver-ledger: reconciliations + disputed derive from the durable prefix; coverage listing requires completeness", () => {
  const root = tmpRoot();
  try {
    const log = new S5Log<never>({ path: path.join(root, "findings.jsonl") });
    const app = (r: unknown) => log.append(r as never);
    app({ schema: "tre-supervisor/1", id: mintUlid(), ts: 1, episodeId: "ep", kind: "owner-act", op: "spend-reconciliation",
      payload: { targetId: "d1", component: "spend", acceptedUsdMicro: 5000, classSplit: { initialUsdMicro: 3000, recoveryUsdMicro: 2000 } },
      payloadDigest: "sha256:" + "0".repeat(64), channel: "tty:x", sessionRef: null, effectRecordIds: [] });
    app({ schema: "tre-supervisor/1", id: "fault-1", ts: 2, episodeId: "ep", kind: "history-integrity-fault", faultKind: "spend-class-relayer",
      affectedRecordId: "call-9", boundaryId: null, recomputedDigest: null, reportedDigest: null, evidenceRefs: ["call-9"], detectionAnchorId: "fault-1" });
    const prefix = log.replay().records as unknown as Record<string, unknown>[];
    const recons = deriveReconciliations(prefix);
    assert.equal(recons.length, 1);
    assert.equal(recons[0]!.acceptedUsdMicro, 5000);
    assert.deepEqual(recons[0]!.classSplit, { initialUsdMicro: 3000, recoveryUsdMicro: 2000 });
    assert.ok(deriveDisputedCallIds(prefix).has("call-9"));
    const lp = ledgerPrefixFromLog(log as never);
    assert.equal(lp.reconciliations.length, 1);
    // coverage with the fail-closed transport: listing empty (unprovable)
    const { providerListing } = deriveCoverageAndListing(log as never, failClosedSessionTransport, () => 0, 1000);
    assert.equal(providerListing.length, 0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("driver-submissions: only assistant text blocks collect, in order", () => {
  const root = tmpRoot();
  try {
    const p = path.join(root, "audit.jsonl");
    writeFileSync(p, [
      JSON.stringify({ type: "header", version: 1, id: "s", createdAt: 1 }),
      JSON.stringify({ type: "message", id: "m1", message: { role: "user", content: "audit this", timestamp: 1 } }),
      JSON.stringify({ type: "message", id: "m2", message: { role: "assistant", content: [{ type: "text", text: '{"finding":1}\n' }, { type: "thinking", thinking: "x" }], model: "m", provider: "p", stopReason: "stop", timestamp: 2 } }),
      "torn-line{",
      JSON.stringify({ type: "message", id: "m3", message: { role: "assistant", content: [{ type: "text", text: '{"finding":2}\n' }], model: "m", provider: "p", stopReason: "stop", timestamp: 3 } }),
    ].join("\n") + "\n");
    const bufs = collectSessionSubmissions(p);
    assert.equal(bufs.length, 2);
    assert.equal(bufs[0]!.toString(), '{"finding":1}\n');
    assert.equal(bufs[1]!.toString(), '{"finding":2}\n');
    assert.deepEqual(collectSessionSubmissions(path.join(root, "missing.jsonl")), []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("driver-gate: settlement gate resolves the call session; incomplete listing refuses issued", () => {
  const complete = makeSettlementGate({
    fetchPage: () => ({ requestIds: ["call-1"], declaredTotal: 1, isLastPage: true }),
  }, () => 0, () => 100, (callId) => callId === "call-1" ? "sess-1" : null);
  assert.ok(complete !== null);
  assert.equal(complete!("call-1").ok, true);
  assert.equal(complete!("call-9").ok, false, "unknown call session refuses");
  const truncated = makeSettlementGate({
    fetchPage: () => ({ requestIds: [], declaredTotal: 1, isLastPage: true }),
  }, () => 0, () => 100, () => "sess-1");
  assert.equal(truncated!("call-1").ok, false, "incomplete listing never settles issued");
  assert.equal(makeSettlementGate(null, () => 0, () => 100, () => "s"), null, "absent transport = open gate (pre-Step-2 posture)");
});

test("driver-ratification: CAS-valid resolution note applies; prose note appends nothing", async () => {
  const root = tmpRoot();
  try {
    const log = new S5Log<never>({ path: path.join(root, "findings.jsonl") });
    const app = (r: unknown) => log.append(r as never);
    app({ schema: "tre-supervisor/1", id: mintUlid(), ts: 1, episodeId: "ep", kind: "norm-created", normId: "N-1", doc: "docs/11.md", anchor: "§14.11.4", supersedes: null });
    // channel log: raise (norm-ratification, typed request evidence) + resolution (exact JSON answer in note)
    const blockerId = "esc-0123456789abcdef";
    const requestLine = `norm-ratification-request:${JSON.stringify({ blockerId, normId: "N-1", expectedRevision: 1, options: ["ratify", "reject", "revise"] })}`;
    const answer = JSON.stringify({ blockerId, choice: "reject", normId: "N-1", expectedRevision: 1 });
    const channelLines = [
      { schema: "tre-escalation/1", kind: "escalation", id: `${blockerId}#0`, escalationId: blockerId, ts: 1, episodeId: "ep", taskId: "t1", blocker: "norm-ratification", decisionNeeded: "ratify, reject, or revise the norm", evidence: [requestLine], attempts: [], reNotice: 0, deliveredCount: 0 },
      { schema: "tre-escalation/1", kind: "resolution", id: "res-1", ref: blockerId, decision: "deny", by: "owner-tty", note: answer, ts: 2 },
    ];
    const applied = await applyResolvedRatifications({
      log: log as never, episodeRoot: root, episodeId: "ep",
      readChannelLog: async () => channelLines, now: () => 1000,
    });
    assert.equal(applied, 1);
    const after = log.replay().records as unknown as Record<string, unknown>[];
    assert.ok(after.some((r) => r.kind === "norm-transition" && r.to === "rejected"), "reject transition appended durably");
    // prose note: nothing applies on a fresh log
    const log2 = new S5Log<never>({ path: path.join(root, "findings2.jsonl") });
    log2.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 1, episodeId: "ep", kind: "norm-created", normId: "N-1", doc: "docs/11.md", anchor: "§14.11.4", supersedes: null } as never);
    const applied2 = await applyResolvedRatifications({
      log: log2 as never, episodeRoot: root, episodeId: "ep",
      readChannelLog: async () => [channelLines[0], { ...channelLines[1], note: "looks fine to me" }],
      now: () => 1000,
    });
    assert.equal(applied2, 0, "prose never parses — nothing appended");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("driver-graph: repeated driver derives cycles to converged with derived inputs (asserted completions wiring)", async () => {
  const root = tmpRoot();
  try {
    mkdirSync(path.join(root, "src"), { recursive: true });
    mkdirSync(path.join(root, "docs"), { recursive: true });
    writeFileSync(path.join(root, "src/code.ts"), "code\n");
    writeFileSync(path.join(root, "docs/11.md"), "contract\n");
    chmodSync(path.join(root, "src/code.ts"), 0o600);
    chmodSync(path.join(root, "docs/11.md"), 0o600);
    const euid = typeof process.geteuid === "function" ? process.geteuid() : 501;
    provisionAttestation(root, { attestedDedicatedEuid: euid, contractVersion: "v38" });
    installDeploymentEntry(root, 0, { contractVersion: "v38", writerBuild: "test" });
    const log = new S5Log<never>({ path: path.join(root, "findings.jsonl") });
    log.append({ schema: "tre-supervisor/1", id: "anchor0", ts: 1, episodeId: "ep-drv", kind: "audit-finding", cycle: 0, severity: "minor", verdictBasis: "runtime-observed", route: "code-fix", surface: "code", claim: "c", claimDigest: "sha256:" + "0".repeat(64), findingRef: "f/x.md", scopeRefs: [], affectedNorm: null, repro: { kind: "probe", command: "x", preFixObserved: "y", postFixExpected: "z" }, evidenceRefs: ["s1"], cureActRef: null, correctionOf: null, origin: "auditor", producer: { endpoint: null, model: null, sessionId: null }, ownerActRef: null, originRef: null } as never);
    const graph: EpisodeGraph = {
      schema: "tre-graph/1", episodeId: "ep-drv", goal: "driver conformance",
      tasks: [{ id: "t1", persona: "worker", promptRef: "prompts/t1.md", dependsOn: [], model: "impl", acceptance: { criteria: [], requiredChecks: [], artifacts: [] } }],
      policy: {
        baseCommit: "abc123",
        cycleBudget: { maxCycles: 5, maxConfirmingCycles: 3, maxWallclockS: 14400, maxUsd: 20, maxUsdScope: "audit+implement-only" },
        convergence: POLICY,
      },
    } as unknown as EpisodeGraph;
    const inputs: GraphCycleInputs = {
      taskId: "t1", implementerModel: "impl", implementerFamily: "fam-impl",
      targetPath: "src/code.ts",
      assignments: [
        { assignmentId: "A1", model: "m-openai", endpoint: "e", sessionIdRef: "s1" },
        { assignmentId: "A2", model: "m-anth", endpoint: "e", sessionIdRef: "s2" },
      ],
    };
    const lines: string[] = [];
    const td = "sha256:" + sha("code\n");
    const completionsFor = (cycle: number): AuditorRoundCompletionRecord[] => (["A1", "A2"] as const).map((aid) => ({
      schema: "tre-supervisor/1", id: mintUlid(), ts: 5, episodeId: "ep-drv", kind: "auditor-round-completion",
      cycle, manifestId: "M", assignmentId: aid, attempt: 1, state: "completed", targetDigest: td,
      submissionAccounting: { receiptIds: [], filed: [], refused: [] },
    } as AuditorRoundCompletionRecord));
    // Asserted completions are cycle-keyed in the cycle itself; the
    // driver derives cycle numbers, so supply completions per call
    // via a getter-shaped array subclass is not possible — instead
    // drive with completions minted for cycle 1, then (continue)
    // the driver derives cycle 2 whose completions must match.
    // Mint both cycles' completions by pre-seeding via asserted
    // array covering cycles 1..2 with cycle tags.
    const asserted = [...completionsFor(1), ...completionsFor(2)];
    const last = await driveGraphConvergence({
      log: log as never, episodeRoot: root, episodeId: "ep-drv", graph, inputs,
      authority: "tty:x", grantedBy: "test", runner: null,
      sessionsDir: path.join(root, "sessions"),
      assertedCompletions: asserted,
      // Established empty owner-queue view (audit-fix 5): without a
      // queue door the pending queue reads unproven, never empty.
      readQueueEntries: async () => [],
      channel: { pendingStatus: async () => ({ open: [], complete: true }) } as never,
      logLine: (l) => { lines.push(l); },
    });
    assert.ok(last !== null, JSON.stringify(lines));
    assert.equal(last!.status, "converged", JSON.stringify(lines));
    const boundaryLines = (readFileSync(path.join(root, "findings.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>))
      .filter((r) => r.kind === "cycle-boundary");
    assert.deepEqual(boundaryLines.map((b) => b.streakAfter), [1, 2], "derived streaks across repeated cycles");
    const verdicts = (readFileSync(path.join(root, "findings.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>))
      .filter((r) => r.kind === "convergence-verdict");
    assert.equal(verdicts[verdicts.length - 1]!.verdict, "converged");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("driver-queue: standard owner-queue log replays dense entries; malformed rows refuse", async () => {
  const root = tmpRoot();
  try {
    const qpath = path.join(root, "owner-queue.jsonl");
    const qlog = new S5Log<never>({ path: qpath });
    qlog.append({
      schema: "tre-supervisor/1", id: mintUlid(), ts: 1, episodeId: "ep", kind: "queue-entry",
      channelOpenRecordId: "cor-1", channelId: "tty-1", actId: "A1", seq: 1,
      queueReceiptId: "r1", payload: '{"op":"finding-disposition"}',
    } as never);
    const entries = await readOwnerQueueEntries(qpath);
    assert.equal(entries.length, 1);
    assert.equal(entries[0]!.seq, 1);
    assert.equal(entries[0]!.drained, false);
    assert.equal(entries[0]!.voided, false);
    await assert.rejects(readOwnerQueueEntries(path.join(root, "missing.jsonl")), /owner queue unavailable/, "absent queue log is unproven, never empty");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("driver-prepare: denied admission spawns no auditor and mints no manifest", async () => {
  const root = tmpRoot();
  try {
    mkdirSync(path.join(root, "src"), { recursive: true });
    mkdirSync(path.join(root, "docs"), { recursive: true });
    writeFileSync(path.join(root, "src/code.ts"), "code\n");
    writeFileSync(path.join(root, "docs/11.md"), "contract\n");
    chmodSync(path.join(root, "src/code.ts"), 0o600);
    chmodSync(path.join(root, "docs/11.md"), 0o600);
    const euid = typeof process.geteuid === "function" ? process.geteuid() : 501;
    provisionAttestation(root, { attestedDedicatedEuid: euid, contractVersion: "v38" });
    installDeploymentEntry(root, 0, { contractVersion: "v38", writerBuild: "test" });
    const log = new S5Log<never>({ path: path.join(root, "findings.jsonl") });
    log.append({ schema: "tre-supervisor/1", id: "anchor0", ts: 1, episodeId: "ep-drv", kind: "audit-finding", cycle: 0, severity: "minor", verdictBasis: "runtime-observed", route: "code-fix", surface: "code", claim: "c", claimDigest: "sha256:" + "0".repeat(64), findingRef: "f/x.md", scopeRefs: [], affectedNorm: null, repro: { kind: "probe", command: "x", preFixObserved: "y", postFixExpected: "z" }, evidenceRefs: ["s1"], cureActRef: null, correctionOf: null, origin: "auditor", producer: { endpoint: null, model: null, sessionId: null }, ownerActRef: null, originRef: null } as never);
    // Seed a closed prior cycle that exhausts the $1 cap (1,000,000 µUSD),
    // so admission of the next cycle is denied on spend regardless of estimate.
    log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 2, episodeId: "ep-drv", kind: "cycle", cycle: 0, phase: "closed", admitted: true, reason: "within-budget", estimateUsd: 0, spentUsd: 1_000_000, unknownSpendUsd: 0, elapsedS: 0, confirming: false } as never);
    const graph: EpisodeGraph = {
      schema: "tre-graph/1", episodeId: "ep-drv", goal: "denied admission",
      tasks: [{ id: "t1", persona: "worker", promptRef: "prompts/t1.md", dependsOn: [], model: "impl", acceptance: { criteria: [], requiredChecks: [], artifacts: [] } }],
      policy: {
        baseCommit: "abc123",
        cycleBudget: { maxCycles: 5, maxConfirmingCycles: 3, maxWallclockS: 14400, maxUsd: 1, maxUsdScope: "audit+implement-only" },
        convergence: POLICY,
      },
    } as unknown as EpisodeGraph;
    const inputs: GraphCycleInputs = {
      taskId: "t1", implementerModel: "impl", implementerFamily: "fam-impl",
      targetPath: "src/code.ts",
      assignments: [{ assignmentId: "A1", model: "m-openai", endpoint: "e", sessionIdRef: "s1" }],
    };
    let spawns = 0;
    const fakeRunner = {
      run: async () => { spawns++; throw new Error("must not spawn"); },
      stop: async () => { throw new Error("must not stop"); },
    } as never;
    const lines: string[] = [];
    const last = await driveGraphConvergence({
      log: log as never, episodeRoot: root, episodeId: "ep-drv", graph, inputs,
      authority: "tty:x", grantedBy: "test", runner: fakeRunner,
      sessionsDir: path.join(root, "sessions"),
      readQueueEntries: async () => [],
      channel: { pendingStatus: async () => ({ open: [], complete: true }) } as never,
      logLine: (l) => { lines.push(l); },
    });
    assert.equal(last?.status, "budget-exhausted", JSON.stringify(lines));
    assert.equal(spawns, 0, "denied admission must not spawn auditors");
    const records = log.replay().records as unknown as Record<string, unknown>[];
    assert.equal(records.some((r) => r.kind === "auditor-manifest"), false, "denied admission mints no manifest");
    assert.equal(records.some((r) => r.kind === "cycle" && r.phase === "admit" && r.admitted === false), true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("driver-prepare-complete: prepared cycle completes without self-denial (standing admit reused)", async () => {
  const root = tmpRoot();
  try {
    mkdirSync(path.join(root, "src"), { recursive: true });
    mkdirSync(path.join(root, "docs"), { recursive: true });
    writeFileSync(path.join(root, "src/code.ts"), "code\n");
    writeFileSync(path.join(root, "docs/11.md"), "contract\n");
    chmodSync(path.join(root, "src/code.ts"), 0o600);
    chmodSync(path.join(root, "docs/11.md"), 0o600);
    const euid = typeof process.geteuid === "function" ? process.geteuid() : 501;
    provisionAttestation(root, { attestedDedicatedEuid: euid, contractVersion: "v38" });
    installDeploymentEntry(root, 0, { contractVersion: "v38", writerBuild: "test" });
    const log = new S5Log<never>({ path: path.join(root, "findings.jsonl") });
    log.append({ schema: "tre-supervisor/1", id: "anchor0", ts: 1, episodeId: "ep-drv", kind: "audit-finding", cycle: 0, severity: "minor", verdictBasis: "runtime-observed", route: "code-fix", surface: "code", claim: "c", claimDigest: "sha256:" + "0".repeat(64), findingRef: "f/x.md", scopeRefs: [], affectedNorm: null, repro: { kind: "probe", command: "x", preFixObserved: "y", postFixExpected: "z" }, evidenceRefs: ["s1"], cureActRef: null, correctionOf: null, origin: "auditor", producer: { endpoint: null, model: null, sessionId: null }, ownerActRef: null, originRef: null } as never);
    const graph: EpisodeGraph = {
      schema: "tre-graph/1", episodeId: "ep-drv", goal: "prepared completes",
      tasks: [{ id: "t1", persona: "worker", promptRef: "prompts/t1.md", dependsOn: [], model: "impl", acceptance: { criteria: [], requiredChecks: [], artifacts: [] } }],
      policy: {
        baseCommit: "abc123",
        cycleBudget: { maxCycles: 5, maxConfirmingCycles: 3, maxWallclockS: 14400, maxUsd: 20, maxUsdScope: "audit+implement-only" },
        convergence: POLICY,
      },
    } as unknown as EpisodeGraph;
    const inputs: GraphCycleInputs = {
      taskId: "t1", implementerModel: "impl", implementerFamily: "fam-impl",
      targetPath: "src/code.ts",
      assignments: [{ assignmentId: "A1", model: "m-openai", endpoint: "e", sessionIdRef: "s1" }],
    };
    const td = "sha256:" + sha("code\n");
    const framed = JSON.stringify({ claim: "x" }) + "\n";
    let spawns = 0;
    const fakeRunner = {
      run: async (task: { session: string }) => {
        spawns++;
        const { writeFileSync: wf } = await import("node:fs");
        wf(task.session, JSON.stringify({ type: "header", version: 1, id: "s", createdAt: 1 }) + "\n" +
          JSON.stringify({ type: "message", id: "m1", message: { role: "assistant", content: [{ type: "text", text: framed }], model: "m-openai", provider: "p", stopReason: "stop", timestamp: 2 } }) + "\n");
        return { attemptId: "att-1", exited: Promise.resolve({ code: 0, signal: null }) };
      },
      stop: async () => ({ stopped: true, groupStatus: "gone" }),
    } as never;
    const lines: string[] = [];
    const last = await driveGraphConvergence({
      log: log as never, episodeRoot: root, episodeId: "ep-drv", graph, inputs,
      authority: "tty:x", grantedBy: "test", runner: fakeRunner,
      sessionsDir: path.join(root, "sessions"),
      readQueueEntries: async () => [],
      channel: { pendingStatus: async () => ({ open: [], complete: true }) } as never,
      logLine: (l) => { lines.push(l); },
    });
    assert.ok(last !== null, JSON.stringify(lines));
    assert.notEqual(last!.status, "refused", JSON.stringify(lines));
    assert.ok(spawns >= 1, "auditor spawned after durable prepare");
    const records = log.replay().records as unknown as Record<string, unknown>[];
    const admits = records.filter((r) => r.kind === "cycle" && r.phase === "admit").map((r) => r.cycle);
    assert.equal(new Set(admits).size, admits.length, "exactly one admit per cycle (no self-denial duplicates)");
    assert.equal(records.some((r) => r.kind === "cycle-boundary"), true, "prepared cycle completed to a boundary");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("driver-r1: dispatch intent emitted during collection reads unknown at completion (evidence refreshed, never stale-clean)", async () => {
  const root = tmpRoot();
  try {
    mkdirSync(path.join(root, "src"), { recursive: true });
    mkdirSync(path.join(root, "docs"), { recursive: true });
    writeFileSync(path.join(root, "src/code.ts"), "code\n");
    writeFileSync(path.join(root, "docs/11.md"), "contract\n");
    chmodSync(path.join(root, "src/code.ts"), 0o600);
    chmodSync(path.join(root, "docs/11.md"), 0o600);
    const euid = typeof process.geteuid === "function" ? process.geteuid() : 501;
    provisionAttestation(root, { attestedDedicatedEuid: euid, contractVersion: "v38" });
    installDeploymentEntry(root, 0, { contractVersion: "v38", writerBuild: "test" });
    const log = new S5Log<never>({ path: path.join(root, "findings.jsonl") });
    log.append({ schema: "tre-supervisor/1", id: "anchor0", ts: 1, episodeId: "ep-drv", kind: "audit-finding", cycle: 0, severity: "minor", verdictBasis: "runtime-observed", route: "code-fix", surface: "code", claim: "c", claimDigest: "sha256:" + "0".repeat(64), findingRef: "f/x.md", scopeRefs: [], affectedNorm: null, repro: { kind: "probe", command: "x", preFixObserved: "y", postFixExpected: "z" }, evidenceRefs: ["s1"], cureActRef: null, correctionOf: null, origin: "auditor", producer: { endpoint: null, model: null, sessionId: null }, ownerActRef: null, originRef: null } as never);
    const graph: EpisodeGraph = {
      schema: "tre-graph/1", episodeId: "ep-drv", goal: "r1 refresh",
      tasks: [{ id: "t1", persona: "worker", promptRef: "prompts/t1.md", dependsOn: [], model: "impl", acceptance: { criteria: [], requiredChecks: [], artifacts: [] } }],
      policy: {
        baseCommit: "abc123",
        cycleBudget: { maxCycles: 5, maxConfirmingCycles: 3, maxWallclockS: 14400, maxUsd: 20, maxUsdScope: "audit+implement-only" },
        convergence: POLICY,
      },
    } as unknown as EpisodeGraph;
    const inputs: GraphCycleInputs = {
      taskId: "t1", implementerModel: "impl", implementerFamily: "fam-impl",
      targetPath: "src/code.ts",
      assignments: [
        { assignmentId: "A1", model: "m-openai", endpoint: "e", sessionIdRef: "s1" },
        { assignmentId: "A2", model: "m-anth", endpoint: "e", sessionIdRef: "s2" },
      ],
    };
    const framed = JSON.stringify({ claim: "x" }) + "\n";
    let spawns = 0;
    // The runner emits a durable dispatch DURING collection (its own
    // call-ledger door): intent + intent-open + an UNSETTLED
    // call-started (the worker is mid-call when collection returns).
    // No transport is wired, so the new dispatch can never be
    // coverage-proven: completion must read unknown spend for it,
    // never the stale empty pre-collection view.
    const fakeRunner = {
      run: async (task: { session: string }) => {
        spawns++;
        if (spawns === 1) {
          log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 2, episodeId: "ep-drv", kind: "dispatch-intent", cycle: 1, dispatchId: "d-r1", taskId: "t1", taskAttemptNumber: 1, sessionId: "sess-r1" } as never);
          log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 3, episodeId: "ep-drv", kind: "intent-phase", cycle: 1, dispatchId: "d-r1", providerAccountId: "local-supervisor", callId: "call-r1", attemptNumber: 1, phase: "intent-open", outcome: null, idempotencyKey: null, requestDigest: "d-r1-digest", recoveryClass: null, evidenceRef: "spawn:r1", retryOfCallId: null } as never);
          log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 4, episodeId: "ep-drv", kind: "intent-phase", cycle: 1, dispatchId: "d-r1", providerAccountId: "local-supervisor", callId: "call-r1", attemptNumber: 1, phase: "call-started", outcome: null, idempotencyKey: null, requestDigest: "d-r1-digest", recoveryClass: "initial", evidenceRef: "spawn:r1", retryOfCallId: null } as never);
        }
        const { writeFileSync: wf } = await import("node:fs");
        wf(task.session, JSON.stringify({ type: "header", version: 1, id: "s", createdAt: 1 }) + "\n" +
          JSON.stringify({ type: "message", id: "m1", message: { role: "assistant", content: [{ type: "text", text: framed }], model: "m-openai", provider: "p", stopReason: "stop", timestamp: 2 } }) + "\n");
        return { attemptId: "att-1", exited: Promise.resolve({ code: 0, signal: null }) };
      },
      stop: async () => ({ stopped: true, groupStatus: "gone" }),
    } as never;
    const lines: string[] = [];
    const last = await driveGraphConvergence({
      log: log as never, episodeRoot: root, episodeId: "ep-drv", graph, inputs,
      authority: "tty:x", grantedBy: "test", runner: fakeRunner,
      sessionsDir: path.join(root, "sessions"),
      readQueueEntries: async () => [],
      channel: { pendingStatus: async () => ({ open: [], complete: true }) } as never,
      logLine: (l) => { lines.push(l); },
    });
    assert.ok(last !== null, JSON.stringify(lines));
    assert.ok(spawns >= 1, "auditors spawned through the prepared door");
    const records = readFileSync(path.join(root, "findings.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
    assert.ok(records.some((r) => r.kind === "dispatch-intent" && r.dispatchId === "d-r1"), "intent landed during collection");
    // Refreshed completion reads the new intent as uncovered unknown
    // spend: the seam is unresolved and the verdict is needs-owner —
    // never a clean continue/converged on the stale empty view.
    // (The closed record's unknownSpendUsd stays 0 here by design:
    // an unknown arm's held floor is its OBSERVED spend, which is
    // zero for an unsettled call — the seam/verdict carry the truth.)
    const closed = records.filter((r) => r.kind === "cycle" && r.phase === "closed");
    assert.ok(closed.length >= 1, "cycle closed");
    assert.ok(records.some((r) => r.kind === "cycle-boundary"), `cycle completed to a boundary: result=${JSON.stringify(last)} verdicts=${JSON.stringify(records.filter((r) => r.kind === "convergence-verdict"))}`);
    const verdicts = records.filter((r) => r.kind === "convergence-verdict");
    assert.ok(verdicts.every((v) => v.verdict !== "converged"), "no converged verdict on stale evidence");
    assert.equal(last!.status, "needs-owner",
      `refreshed evidence must surface unknown spend at completion, lines=${JSON.stringify(lines)} result=${JSON.stringify(last)}`);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("driver-r7: closed-cycle spend floors admission when no ledger facts represent history (asserted door, no double-count when derived)", async () => {
  const root = tmpRoot();
  try {
    mkdirSync(path.join(root, "src"), { recursive: true });
    mkdirSync(path.join(root, "docs"), { recursive: true });
    writeFileSync(path.join(root, "src/code.ts"), "code\n");
    writeFileSync(path.join(root, "docs/11.md"), "contract\n");
    chmodSync(path.join(root, "src/code.ts"), 0o600);
    chmodSync(path.join(root, "docs/11.md"), 0o600);
    const euid = typeof process.geteuid === "function" ? process.geteuid() : 501;
    provisionAttestation(root, { attestedDedicatedEuid: euid, contractVersion: "v38" });
    installDeploymentEntry(root, 0, { contractVersion: "v38", writerBuild: "test" });
    const log = new S5Log<never>({ path: path.join(root, "findings.jsonl") });
    log.append({ schema: "tre-supervisor/1", id: "anchor0", ts: 1, episodeId: "ep-drv", kind: "audit-finding", cycle: 0, severity: "minor", verdictBasis: "runtime-observed", route: "code-fix", surface: "code", claim: "c", claimDigest: "sha256:" + "0".repeat(64), findingRef: "f/x.md", scopeRefs: [], affectedNorm: null, repro: { kind: "probe", command: "x", preFixObserved: "y", postFixExpected: "z" }, evidenceRefs: ["s1"], cureActRef: null, correctionOf: null, origin: "auditor", producer: { endpoint: null, model: null, sessionId: null }, ownerActRef: null, originRef: null } as never);
    // Closed prior cycle observed $0.60 with NO dispatch ledger behind
    // it (asserted-inputs history). Cap is $1: spent floor $0.60 +
    // estimate (mean prior = $0.60) = $1.20 > cap ⇒ next admission
    // MUST deny. Pre-R7 the projection alone charged 0 and admitted.
    // The pair carries a proven boot + readable span so deriveElapsed
    // stays RESOLVED — only the spend floor can deny (sol review:
    // a closed-without-admit fixture was vacuous, elapsed-denied).
    log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 1, episodeId: "ep-drv", kind: "cycle", cycle: 0, phase: "admit", admitted: true, reason: "within-budget", estimateUsd: 0, spentUsd: 0, unknownSpendUsd: 0, monoMsAtAdmit: 100, bootId: "boot-A", elapsedS: 0, confirming: false } as never);
    log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 2, episodeId: "ep-drv", kind: "cycle", cycle: 0, phase: "closed", admitted: true, reason: "within-budget", estimateUsd: 0, spentUsd: 600_000, unknownSpendUsd: 0, bootId: "boot-A", monoMsAtClose: 200, elapsedS: 0, confirming: false } as never);
    // A boundary closes cycle 0 in the driver's restart selection
    // (admit-without-boundary = open cycle to complete, which would
    // spawn). streakAfter 0 + confirmingUsed 0 is the honest unclean
    // claim the streak fold recomputes for a non-clean legacy round.
    log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 3, episodeId: "ep-drv", kind: "cycle-boundary", cycle: 0, policyRevision: 1, policyDigest: "sha256:" + "0".repeat(64), streakAfter: 0, confirmingUsed: 0, admissionEvidenceIds: [], partitionSnapshotId: "p0", bootIdAtBoundary: "boot-A", bootIdAtClosed: "boot-A", monoMsAtBoundary: 300, finalizationTailMs: 0 } as never);
    const graph: EpisodeGraph = {
      schema: "tre-graph/1", episodeId: "ep-drv", goal: "r7 floor",
      tasks: [{ id: "t1", persona: "worker", promptRef: "prompts/t1.md", dependsOn: [], model: "impl", acceptance: { criteria: [], requiredChecks: [], artifacts: [] } }],
      policy: {
        baseCommit: "abc123",
        cycleBudget: { maxCycles: 5, maxConfirmingCycles: 3, maxWallclockS: 14400, maxUsd: 1, maxUsdScope: "audit+implement-only" },
        convergence: POLICY,
      },
    } as unknown as EpisodeGraph;
    const inputs: GraphCycleInputs = {
      taskId: "t1", implementerModel: "impl", implementerFamily: "fam-impl",
      targetPath: "src/code.ts",
      assignments: [{ assignmentId: "A1", model: "m-openai", endpoint: "e", sessionIdRef: "s1" }],
    };
    let spawns = 0;
    const fakeRunner = {
      run: async () => { spawns++; throw new Error("must not spawn"); },
      stop: async () => { throw new Error("must not stop"); },
    } as never;
    const lines: string[] = [];
    const last = await driveGraphConvergence({
      log: log as never, episodeRoot: root, episodeId: "ep-drv", graph, inputs,
      authority: "tty:x", grantedBy: "test", runner: fakeRunner,
      sessionsDir: path.join(root, "sessions"),
      readQueueEntries: async () => [],
      channel: { pendingStatus: async () => ({ open: [], complete: true }) } as never,
      logLine: (l) => { lines.push(l); },
    });
    assert.equal(last?.status, "budget-exhausted", JSON.stringify(lines));
    assert.equal(spawns, 0, "floored admission denies before any spawn");
    const records = log.replay().records as unknown as Record<string, unknown>[];
    assert.equal(records.some((r) => r.kind === "auditor-manifest"), false, "denied admission mints no manifest");
    assert.equal(records.some((r) => r.kind === "cycle" && r.phase === "admit" && r.admitted === false), true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("driver-r7-mixed: disjoint histories SUM per cycle (unledgered closed $0.30 + ledgered projected $0.40 charged once each)", async () => {
  const root = tmpRoot();
  try {
    mkdirSync(path.join(root, "src"), { recursive: true });
    mkdirSync(path.join(root, "docs"), { recursive: true });
    writeFileSync(path.join(root, "src/code.ts"), "code\n");
    writeFileSync(path.join(root, "docs/11.md"), "contract\n");
    chmodSync(path.join(root, "src/code.ts"), 0o600);
    chmodSync(path.join(root, "docs/11.md"), 0o600);
    const euid = typeof process.geteuid === "function" ? process.geteuid() : 501;
    provisionAttestation(root, { attestedDedicatedEuid: euid, contractVersion: "v38" });
    installDeploymentEntry(root, 0, { contractVersion: "v38", writerBuild: "test" });
    const log = new S5Log<never>({ path: path.join(root, "findings.jsonl") });
    log.append({ schema: "tre-supervisor/1", id: "anchor0", ts: 1, episodeId: "ep-drv", kind: "audit-finding", cycle: 0, severity: "minor", verdictBasis: "runtime-observed", route: "code-fix", surface: "code", claim: "c", claimDigest: "sha256:" + "0".repeat(64), findingRef: "f/x.md", scopeRefs: [], affectedNorm: null, repro: { kind: "probe", command: "x", preFixObserved: "y", postFixExpected: "z" }, evidenceRefs: ["s1"], cureActRef: null, correctionOf: null, origin: "auditor", producer: { endpoint: null, model: null, sessionId: null }, ownerActRef: null, originRef: null } as never);
    // Cycle 0: closed $0.30 with NO dispatch ledger (unrepresented).
    log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 1, episodeId: "ep-drv", kind: "cycle", cycle: 0, phase: "admit", admitted: true, reason: "within-budget", estimateUsd: 0, spentUsd: 0, unknownSpendUsd: 0, monoMsAtAdmit: 100, bootId: "boot-A", elapsedS: 0, confirming: false } as never);
    log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 2, episodeId: "ep-drv", kind: "cycle", cycle: 0, phase: "closed", admitted: true, reason: "within-budget", estimateUsd: 0, spentUsd: 300_000, unknownSpendUsd: 0, bootId: "boot-A", monoMsAtClose: 200, elapsedS: 0, confirming: false } as never);
    log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 3, episodeId: "ep-drv", kind: "cycle-boundary", cycle: 0, policyRevision: 1, policyDigest: "sha256:" + "0".repeat(64), streakAfter: 0, confirmingUsed: 0, admissionEvidenceIds: [], partitionSnapshotId: "p0", bootIdAtBoundary: "boot-A", bootIdAtClosed: "boot-A", monoMsAtBoundary: 300, finalizationTailMs: 0 } as never);
    // Cycle 1: ledger-backed dispatch d-mix (zero-call closure +
    // owner spend-reconciliation $0.40 initial) projecting $0.40,
    // closed $0.40 with a boundary (represented — charged once).
    log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 4, episodeId: "ep-drv", kind: "cycle", cycle: 1, phase: "admit", admitted: true, reason: "within-budget", estimateUsd: 0, spentUsd: 0, unknownSpendUsd: 0, monoMsAtAdmit: 400, bootId: "boot-A", elapsedS: 0, confirming: false } as never);
    log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 5, episodeId: "ep-drv", kind: "dispatch-intent", cycle: 1, dispatchId: "d-mix", taskId: "t1", taskAttemptNumber: 1, sessionId: "sess-mix" } as never);
    log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 6, episodeId: "ep-drv", kind: "zero-call-closure", cycle: 1, dispatchId: "d-mix", evidenceRef: "ev-mix" } as never);
    log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 7, episodeId: "ep-drv", kind: "owner-act", op: "spend-reconciliation", targetId: "d-mix", payload: { targetId: "d-mix", component: "spend", acceptedUsdMicro: 400_000, classSplit: { initialUsdMicro: 400_000, recoveryUsdMicro: 0 } }, payloadDigest: "sha256:" + "0".repeat(64), channel: "tty:x", sessionRef: null, effectRecordIds: [] } as never);
    log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 8, episodeId: "ep-drv", kind: "cycle", cycle: 1, phase: "closed", admitted: true, reason: "within-budget", estimateUsd: 0, spentUsd: 400_000, unknownSpendUsd: 0, bootId: "boot-A", monoMsAtClose: 500, elapsedS: 0, confirming: false } as never);
    log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 9, episodeId: "ep-drv", kind: "cycle-boundary", cycle: 1, policyRevision: 1, policyDigest: "sha256:" + "0".repeat(64), streakAfter: 0, confirmingUsed: 0, admissionEvidenceIds: [], partitionSnapshotId: "p1", bootIdAtBoundary: "boot-A", bootIdAtClosed: "boot-A", monoMsAtBoundary: 600, finalizationTailMs: 0 } as never);
    // A complete EMPTY provider listing covers d-mix's zero-call
    // dispatch (its closure + complete-empty proof); cycleLevel 0.
    const transport = { fetchPage: () => ({ requestIds: [] as string[], declaredTotal: 0, isLastPage: true }) };
    const graph: EpisodeGraph = {
      schema: "tre-graph/1", episodeId: "ep-drv", goal: "r7 mixed",
      tasks: [{ id: "t1", persona: "worker", promptRef: "prompts/t1.md", dependsOn: [], model: "impl", acceptance: { criteria: [], requiredChecks: [], artifacts: [] } }],
      policy: {
        baseCommit: "abc123",
        cycleBudget: { maxCycles: 5, maxConfirmingCycles: 3, maxWallclockS: 14400, maxUsd: 0.85, maxUsdScope: "audit+implement-only" },
        convergence: POLICY,
      },
    } as unknown as EpisodeGraph;
    const inputs: GraphCycleInputs = {
      taskId: "t1", implementerModel: "impl", implementerFamily: "fam-impl",
      targetPath: "src/code.ts",
      assignments: [{ assignmentId: "A1", model: "m-openai", endpoint: "e", sessionIdRef: "s1" }],
    };
    let spawns = 0;
    const fakeRunner = {
      run: async () => { spawns++; throw new Error("must not spawn"); },
      stop: async () => { throw new Error("must not stop"); },
    } as never;
    const lines: string[] = [];
    const last = await driveGraphConvergence({
      log: log as never, episodeRoot: root, episodeId: "ep-drv", graph, inputs,
      authority: "tty:x", grantedBy: "test", runner: fakeRunner,
      sessionsDir: path.join(root, "sessions"), transport,
      readQueueEntries: async () => [],
      channel: { pendingStatus: async () => ({ open: [], complete: true }) } as never,
      logLine: (l) => { lines.push(l); },
    });
    // Per-cycle floor: cycle0 delta $0.30; cycle1 clamped delta
    // max(0, 0.40-0.30) = $0.10 maxed against its $0.40 projection
    // -> $0.40; disjoint histories SUM per cycle: $0.70. Estimate
    // = mean of per-cycle INCREMENTS [0.30, 0.10] = $0.20.
    // Cap $0.85: correct total 0.70 + 0.20 = $0.90 > $0.85 DENIES.
    // Discrimination (review6): a floor that does NOT sum disjoint
    // histories — global max(projection $0.40, deltaSum $0.40) =
    // $0.40 — totals 0.40 + 0.20 = $0.60 <= $0.85 and would
    // ADMIT with spawns > 0; the cumulative-mean estimate ($0.35)
    // denies on the estimate alone. Both failure modes are
    // excluded by asserting deny + spawns === 0 + no manifest +
    // a denied admit record carrying estimateUsd $0.20.
    // (An earlier revision asserted continue under a $1 cap,
    // which admitted under every floor shape — review6 minor.)
    assert.equal(last?.status, "budget-exhausted", JSON.stringify(lines));
    assert.equal(spawns, 0, "summed per-cycle floor denies before any spawn");
    const records = log.replay().records as unknown as Record<string, unknown>[];
    assert.equal(records.some((r) => r.kind === "auditor-manifest"), false, "denied admission mints no manifest");
    const denied = records.find((r) => r.kind === "cycle" && r.phase === "admit" && r.admitted === false);
    assert.ok(denied !== undefined, "a denied admit record stands");
    assert.equal(denied.estimateUsd, 200_000, `denied admit carries the increment-mean estimate $0.20: ${JSON.stringify(denied)}`);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("driver-r7-nodouble: represented cycle charges max(closed, projection) once — recovery-split headroom admits", async () => {
  const root = tmpRoot();
  try {
    mkdirSync(path.join(root, "src"), { recursive: true });
    mkdirSync(path.join(root, "docs"), { recursive: true });
    writeFileSync(path.join(root, "src/code.ts"), "code\n");
    writeFileSync(path.join(root, "docs/11.md"), "contract\n");
    chmodSync(path.join(root, "src/code.ts"), 0o600);
    chmodSync(path.join(root, "docs/11.md"), 0o600);
    const euid = typeof process.geteuid === "function" ? process.geteuid() : 501;
    provisionAttestation(root, { attestedDedicatedEuid: euid, contractVersion: "v38" });
    installDeploymentEntry(root, 0, { contractVersion: "v38", writerBuild: "test" });
    const log = new S5Log<never>({ path: path.join(root, "findings.jsonl") });
    log.append({ schema: "tre-supervisor/1", id: "anchor0", ts: 1, episodeId: "ep-drv", kind: "audit-finding", cycle: 0, severity: "minor", verdictBasis: "runtime-observed", route: "code-fix", surface: "code", claim: "c", claimDigest: "sha256:" + "0".repeat(64), findingRef: "f/x.md", scopeRefs: [], affectedNorm: null, repro: { kind: "probe", command: "x", preFixObserved: "y", postFixExpected: "z" }, evidenceRefs: ["s1"], cureActRef: null, correctionOf: null, origin: "auditor", producer: { endpoint: null, model: null, sessionId: null }, ownerActRef: null, originRef: null } as never);
    // Cycle 0 closed $0.40, one dispatch reconciled $0.40 with split
    // initial $0.10 / recovery $0.30: initial projection is $0.10
    // (recovery is ring-fenced, outside the cycle cap), closed total
    // is $0.40. Correct per-cycle charge: max(0.40, 0.10) = $0.40.
    log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 1, episodeId: "ep-drv", kind: "cycle", cycle: 0, phase: "admit", admitted: true, reason: "within-budget", estimateUsd: 0, spentUsd: 0, unknownSpendUsd: 0, monoMsAtAdmit: 100, bootId: "boot-A", elapsedS: 0, confirming: false } as never);
    log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 2, episodeId: "ep-drv", kind: "dispatch-intent", cycle: 0, dispatchId: "d-split", taskId: "t1", taskAttemptNumber: 1, sessionId: "sess-split" } as never);
    log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 3, episodeId: "ep-drv", kind: "zero-call-closure", cycle: 0, dispatchId: "d-split", evidenceRef: "ev-split" } as never);
    log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 4, episodeId: "ep-drv", kind: "owner-act", op: "spend-reconciliation", targetId: "d-split", payload: { targetId: "d-split", component: "spend", acceptedUsdMicro: 400_000, classSplit: { initialUsdMicro: 100_000, recoveryUsdMicro: 300_000 } }, payloadDigest: "sha256:" + "0".repeat(64), channel: "tty:x", sessionRef: null, effectRecordIds: [] } as never);
    log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 5, episodeId: "ep-drv", kind: "cycle", cycle: 0, phase: "closed", admitted: true, reason: "within-budget", estimateUsd: 0, spentUsd: 400_000, unknownSpendUsd: 0, bootId: "boot-A", monoMsAtClose: 200, elapsedS: 0, confirming: false } as never);
    log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 6, episodeId: "ep-drv", kind: "cycle-boundary", cycle: 0, policyRevision: 1, policyDigest: "sha256:" + "0".repeat(64), streakAfter: 0, confirmingUsed: 0, admissionEvidenceIds: [], partitionSnapshotId: "p0", bootIdAtBoundary: "boot-A", bootIdAtClosed: "boot-A", monoMsAtBoundary: 300, finalizationTailMs: 0 } as never);
    const transport = { fetchPage: () => ({ requestIds: [] as string[], declaredTotal: 0, isLastPage: true }) };
    const graph: EpisodeGraph = {
      schema: "tre-graph/1", episodeId: "ep-drv", goal: "r7 nodouble",
      tasks: [{ id: "t1", persona: "worker", promptRef: "prompts/t1.md", dependsOn: [], model: "impl", acceptance: { criteria: [], requiredChecks: [], artifacts: [] } }],
      policy: {
        baseCommit: "abc123",
        // Cap $0.85: correct floor $0.40 + estimate $0.40 = $0.80
        // admits. A closed+projection sum (0.40+0.10) + estimate =
        // $0.90 would DENY — this pin discriminates. (Convergence of
        // the admitted cycle itself is not asserted: admission is
        // the behavior under test, downstream may still refuse.)
        cycleBudget: { maxCycles: 5, maxConfirmingCycles: 3, maxWallclockS: 14400, maxUsd: 0.85, maxUsdScope: "audit+implement-only" },
        convergence: POLICY,
      },
    } as unknown as EpisodeGraph;
    const inputs: GraphCycleInputs = {
      taskId: "t1", implementerModel: "impl", implementerFamily: "fam-impl",
      targetPath: "src/code.ts",
      assignments: [{ assignmentId: "A1", model: "m-openai", endpoint: "e", sessionIdRef: "s1" }],
    };
    const td = "sha256:" + sha("code\n");
    const framed = JSON.stringify({ claim: "x" }) + "\n";
    const fakeRunner = {
      run: async (task: { session: string }) => {
        const { writeFileSync: wf } = await import("node:fs");
        wf(task.session, JSON.stringify({ type: "header", version: 1, id: "s", createdAt: 1 }) + "\n" +
          JSON.stringify({ type: "message", id: "m1", message: { role: "assistant", content: [{ type: "text", text: framed }], model: "m-openai", provider: "p", stopReason: "stop", timestamp: 2 } }) + "\n");
        return { attemptId: "att-1", exited: Promise.resolve({ code: 0, signal: null }) };
      },
      stop: async () => ({ stopped: true, groupStatus: "gone" }),
    } as never;
    const lines: string[] = [];
    const last = await driveGraphConvergence({
      log: log as never, episodeRoot: root, episodeId: "ep-drv", graph, inputs,
      authority: "tty:x", grantedBy: "test", runner: fakeRunner,
      sessionsDir: path.join(root, "sessions"), transport,
      readQueueEntries: async () => [],
      channel: { pendingStatus: async () => ({ open: [], complete: true }) } as never,
      logLine: (l) => { lines.push(l); },
    });
    const records = log.replay().records as unknown as Record<string, unknown>[];
    const admit1 = records.find((r) => r.kind === "cycle" && r.phase === "admit" && r.cycle === 1);
    assert.ok(admit1 !== undefined && admit1.admitted === true,
      `cycle 1 must ADMIT under the max-once floor (closed+proj sum would deny): admit=${JSON.stringify(admit1)} lines=${JSON.stringify(lines)} last=${JSON.stringify(last)}`);
    void td;
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("driver-r7-cumulative: successive closed totals are cumulative snapshots — deltas telescope, overlap not double-charged", async () => {
  const root = tmpRoot();
  try {
    mkdirSync(path.join(root, "src"), { recursive: true });
    mkdirSync(path.join(root, "docs"), { recursive: true });
    writeFileSync(path.join(root, "src/code.ts"), "code\n");
    writeFileSync(path.join(root, "docs/11.md"), "contract\n");
    chmodSync(path.join(root, "src/code.ts"), 0o600);
    chmodSync(path.join(root, "docs/11.md"), 0o600);
    const euid = typeof process.geteuid === "function" ? process.geteuid() : 501;
    provisionAttestation(root, { attestedDedicatedEuid: euid, contractVersion: "v38" });
    installDeploymentEntry(root, 0, { contractVersion: "v38", writerBuild: "test" });
    const log = new S5Log<never>({ path: path.join(root, "findings.jsonl") });
    log.append({ schema: "tre-supervisor/1", id: "anchor0", ts: 1, episodeId: "ep-drv", kind: "audit-finding", cycle: 0, severity: "minor", verdictBasis: "runtime-observed", route: "code-fix", surface: "code", claim: "c", claimDigest: "sha256:" + "0".repeat(64), findingRef: "f/x.md", scopeRefs: [], affectedNorm: null, repro: { kind: "probe", command: "x", preFixObserved: "y", postFixExpected: "z" }, evidenceRefs: ["s1"], cureActRef: null, correctionOf: null, origin: "auditor", producer: { endpoint: null, model: null, sessionId: null }, ownerActRef: null, originRef: null } as never);
    // REAL cumulative mint semantics (§14.13.3 identity A): cycle 0
    // closes at $0.30 (its dispatch d-old observed $0.30). Cycle 1
    // closes at $0.70 = $0.30 (prior prefix) + $0.40 (its dispatch).
    // Summing closed totals charges $1.00 — the $0.30 twice. Delta
    // telescoping charges 0.30 + max(0.40, proj 0.40) = $0.70.
    log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 1, episodeId: "ep-drv", kind: "cycle", cycle: 0, phase: "admit", admitted: true, reason: "within-budget", estimateUsd: 0, spentUsd: 0, unknownSpendUsd: 0, monoMsAtAdmit: 100, bootId: "boot-A", elapsedS: 0, confirming: false } as never);
    log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 2, episodeId: "ep-drv", kind: "dispatch-intent", cycle: 0, dispatchId: "d-old", taskId: "t1", taskAttemptNumber: 1, sessionId: "sess-old" } as never);
    log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 3, episodeId: "ep-drv", kind: "zero-call-closure", cycle: 0, dispatchId: "d-old", evidenceRef: "ev-old" } as never);
    log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 4, episodeId: "ep-drv", kind: "owner-act", op: "spend-reconciliation", targetId: "d-old", payload: { targetId: "d-old", component: "spend", acceptedUsdMicro: 300_000, classSplit: { initialUsdMicro: 300_000, recoveryUsdMicro: 0 } }, payloadDigest: "sha256:" + "0".repeat(64), channel: "tty:x", sessionRef: null, effectRecordIds: [] } as never);
    log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 5, episodeId: "ep-drv", kind: "cycle", cycle: 0, phase: "closed", admitted: true, reason: "within-budget", estimateUsd: 0, spentUsd: 300_000, unknownSpendUsd: 0, bootId: "boot-A", monoMsAtClose: 200, elapsedS: 0, confirming: false } as never);
    log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 6, episodeId: "ep-drv", kind: "cycle-boundary", cycle: 0, policyRevision: 1, policyDigest: "sha256:" + "0".repeat(64), streakAfter: 0, confirmingUsed: 0, admissionEvidenceIds: [], partitionSnapshotId: "p0", bootIdAtBoundary: "boot-A", bootIdAtClosed: "boot-A", monoMsAtBoundary: 300, finalizationTailMs: 0 } as never);
    log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 7, episodeId: "ep-drv", kind: "cycle", cycle: 1, phase: "admit", admitted: true, reason: "within-budget", estimateUsd: 0, spentUsd: 0, unknownSpendUsd: 0, monoMsAtAdmit: 400, bootId: "boot-A", elapsedS: 0, confirming: false } as never);
    log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 8, episodeId: "ep-drv", kind: "dispatch-intent", cycle: 1, dispatchId: "d-new", taskId: "t1", taskAttemptNumber: 1, sessionId: "sess-new" } as never);
    log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 9, episodeId: "ep-drv", kind: "zero-call-closure", cycle: 1, dispatchId: "d-new", evidenceRef: "ev-new" } as never);
    log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 10, episodeId: "ep-drv", kind: "owner-act", op: "spend-reconciliation", targetId: "d-new", payload: { targetId: "d-new", component: "spend", acceptedUsdMicro: 400_000, classSplit: { initialUsdMicro: 400_000, recoveryUsdMicro: 0 } }, payloadDigest: "sha256:" + "0".repeat(64), channel: "tty:x", sessionRef: null, effectRecordIds: [] } as never);
    log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 11, episodeId: "ep-drv", kind: "cycle", cycle: 1, phase: "closed", admitted: true, reason: "within-budget", estimateUsd: 0, spentUsd: 700_000, unknownSpendUsd: 0, bootId: "boot-A", monoMsAtClose: 500, elapsedS: 0, confirming: false } as never);
    log.append({ schema: "tre-supervisor/1", id: mintUlid(), ts: 12, episodeId: "ep-drv", kind: "cycle-boundary", cycle: 1, policyRevision: 1, policyDigest: "sha256:" + "0".repeat(64), streakAfter: 0, confirmingUsed: 0, admissionEvidenceIds: [], partitionSnapshotId: "p1", bootIdAtBoundary: "boot-A", bootIdAtClosed: "boot-A", monoMsAtBoundary: 600, finalizationTailMs: 0 } as never);
    const transport = { fetchPage: () => ({ requestIds: [] as string[], declaredTotal: 0, isLastPage: true }) };
    const graph: EpisodeGraph = {
      schema: "tre-graph/1", episodeId: "ep-drv", goal: "r7 cumulative",
      tasks: [{ id: "t1", persona: "worker", promptRef: "prompts/t1.md", dependsOn: [], model: "impl", acceptance: { criteria: [], requiredChecks: [], artifacts: [] } }],
      policy: {
        baseCommit: "abc123",
        // Cap $1.40: delta floor $0.70 + estimate mean(0.30,0.70)=$0.50
        // = $1.20 admits. Summed-closed floor $1.00 + $0.50 = $1.50
        // would DENY — this pin discriminates cumulative semantics.
        cycleBudget: { maxCycles: 5, maxConfirmingCycles: 3, maxWallclockS: 14400, maxUsd: 1.4, maxUsdScope: "audit+implement-only" },
        convergence: POLICY,
      },
    } as unknown as EpisodeGraph;
    const inputs: GraphCycleInputs = {
      taskId: "t1", implementerModel: "impl", implementerFamily: "fam-impl",
      targetPath: "src/code.ts",
      assignments: [{ assignmentId: "A1", model: "m-openai", endpoint: "e", sessionIdRef: "s1" }],
    };
    const framed = JSON.stringify({ claim: "x" }) + "\n";
    const fakeRunner = {
      run: async (task: { session: string }) => {
        const { writeFileSync: wf } = await import("node:fs");
        wf(task.session, JSON.stringify({ type: "header", version: 1, id: "s", createdAt: 1 }) + "\n" +
          JSON.stringify({ type: "message", id: "m1", message: { role: "assistant", content: [{ type: "text", text: framed }], model: "m-openai", provider: "p", stopReason: "stop", timestamp: 2 } }) + "\n");
        return { attemptId: "att-1", exited: Promise.resolve({ code: 0, signal: null }) };
      },
      stop: async () => ({ stopped: true, groupStatus: "gone" }),
    } as never;
    const lines: string[] = [];
    const last = await driveGraphConvergence({
      log: log as never, episodeRoot: root, episodeId: "ep-drv", graph, inputs,
      authority: "tty:x", grantedBy: "test", runner: fakeRunner,
      sessionsDir: path.join(root, "sessions"), transport,
      readQueueEntries: async () => [],
      channel: { pendingStatus: async () => ({ open: [], complete: true }) } as never,
      logLine: (l) => { lines.push(l); },
    });
    const records = log.replay().records as unknown as Record<string, unknown>[];
    const admit2 = records.find((r) => r.kind === "cycle" && r.phase === "admit" && r.cycle === 2);
    assert.ok(admit2 !== undefined && admit2.admitted === true,
      `cycle 2 must ADMIT under delta telescoping (summed closed totals would deny): admit=${JSON.stringify(admit2)} lines=${JSON.stringify(lines)} last=${JSON.stringify(last)}`);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("driver-timeout: unproven stop is fatal — attempt 2 never spawns", async () => {
  const root = tmpRoot();
  try {
    const { precollectAuditorSubmissions, AuditorTerminationUnprovenError } = await import("../src/host/supervise.js");
    const calls: number[] = [];
    await assert.rejects(
      precollectAuditorSubmissions({
        spawner: { runAuditorAsync: async (a: { attempt: number }) => { calls.push(a.attempt); throw new AuditorTerminationUnprovenError("stop unproven after timeout"); } },
        assignments: [{ assignmentId: "A1", model: "m", endpoint: "e" }],
        snapshotBytes: Buffer.from("x"), targetDigest: "sha256:" + "0".repeat(64),
      }),
      (e: unknown) => e instanceof AuditorTerminationUnprovenError,
    );
    assert.deepEqual(calls, [1], "no attempt-2 while prior worker may live");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("driver-spawner: default treWorkerSpawner binds run + task session + assigned model for auditors only", async () => {
  const { treWorkerSpawner } = await import("../src/runner/attempt.js");
  const spawner = treWorkerSpawner("tre.");
  const auditorTask = {
    episodeId: "ep", taskId: "auditor-A1", session: "/tmp/auditor-A1-a1.jsonl", model: "m-openai",
    worktreePath: "/tmp/wt",
    env: { TRE_AUDITOR_SNAPSHOT_PATH: "/tmp/a.snapshot", TRE_AUDITOR_META_PATH: "/tmp/a.meta.json", TRE_AUDITOR_TARGET_DIGEST: "sha256:" + "0".repeat(64) },
  } as never;
  const spec = spawner.spawn(auditorTask, "att-1", { resume: false });
  assert.deepEqual(spec.args, ["run", "--session", "/tmp/auditor-A1-a1.jsonl", "--model", "m-openai"]);
  const plainTask = { episodeId: "ep", taskId: "t1", session: "/tmp/t1.jsonl", model: "impl", worktreePath: "/tmp/wt" } as never;
  const spec2 = spawner.spawn(plainTask, "att-2", { resume: false });
  assert.deepEqual(spec2.args, ["--session", "/tmp/t1.jsonl"], "ordinary workers keep REPL mode");
});
