/**
 * G3-6 production conformance (real loop): runHostEpisode with the
 * convergenceCycle opt-in — real namespace lock, real ACL probe,
 * real attestation (provisioned in-fixture), real G4 producers.
 * Trajectories: code tier continue->converged at 2nd clean round;
 * owner condition needs-owner iff admitted else budget-exhausted;
 * delivered bytes == snapshot bytes by digest in the durable log.
 * The worker is a real exit-0 script; the compose loop runs for real.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEpisodeLayout, episodeDir, type EpisodeGraph } from "../src/episode/journal.js";
import { runHostEpisode } from "../src/host/supervise.js";
import { provisionAttestation } from "../src/findings/provisioning.js";
import { installDeploymentEntry } from "../src/findings/deployment-ledger.js";
import { mintUlid } from "../src/findings/ulid.js";
import type { ConvergencePolicy } from "../src/findings/policy.js";
import type { AuditorRoundCompletionRecord } from "../src/findings/records.js";

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const POLICY: ConvergencePolicy = {
  cleanRoundsRequired: 2, cleanRoundsRequiredProseContract: 3, minDistinctAuditorFamilies: 2,
  families: { impl: "fam-impl", "m-openai": "openai", "m-anth": "anthropic" },
  contractTextPaths: ["docs/11.md"], opinionBlockers: "owner-only",
};

async function setup(t: { after?: (fn: () => void | Promise<void>) => void }, graphOver: Record<string, unknown> = {}) {
  const root = await mkdtemp(join(tmpdir(), "tre-hostcc-"));
  t.after?.(() => rm(root, { recursive: true, force: true }));
  const graph: EpisodeGraph = {
    schema: "tre-graph/1", episodeId: "ep-hostcc", goal: "convergence conformance",
    tasks: [{ id: "t1", persona: "worker", promptRef: "prompts/t1.md", dependsOn: [], acceptance: { criteria: [], requiredChecks: [], artifacts: [] } }],
    policy: { baseCommit: "abc123", gate: { cmd: "true" }, ...(graphOver.policy as object | undefined) },
  } as EpisodeGraph;
  await createEpisodeLayout(root, graph.episodeId, graph);
  const epDir = episodeDir(root, graph.episodeId);
  // workspace target + contract files inside the WORKTREE-equivalent (episode dir is the workspace root for the open protocol)
  mkdirSync(join(epDir, "src"), { recursive: true });
  mkdirSync(join(epDir, "docs"), { recursive: true });
  writeFileSync(join(epDir, "src/code.ts"), "code\n");
  writeFileSync(join(epDir, "docs/11.md"), "contract\n");
  chmodSync(join(epDir, "src/code.ts"), 0o600);
  chmodSync(join(epDir, "docs/11.md"), 0o600);
  const segs = epDir.split(pathSep()).filter(Boolean); let cur: string = pathSep();
  for (const s of segs) { cur = join(cur, s); try { chmodSync(cur, 0o750); } catch { /* sys */ } }
  // provision attestation for THIS process euid + deployment fence at log tip 0
  const euid = typeof process.geteuid === "function" ? process.geteuid() : 501;
  provisionAttestation(epDir, { attestedDedicatedEuid: euid, contractVersion: "v38" });
  installDeploymentEntry(epDir, 0, { contractVersion: "v38", writerBuild: "test" });
  const worker = join(root, "worker.sh");
  await writeFile(worker, "#!/bin/sh\nexit 0\n");
  await chmod(worker, 0o755);
  return { root, graph, epDir, worker };
}
function pathSep(): string { return process.platform === "win32" ? "\\" : "/"; }

function cycleRequest(cycle: number, targetPath: string, content: string, admitted: boolean, anchorId: string) {
  const td = "sha256:" + sha(content);
  const comp = (aid: string): AuditorRoundCompletionRecord => ({
    schema: "tre-supervisor/1", id: mintUlid(), ts: 5, episodeId: "ep-hostcc", kind: "auditor-round-completion",
    cycle, manifestId: "M", assignmentId: aid, attempt: 1, state: "completed", targetDigest: td,
    submissionAccounting: { receiptIds: [], filed: [], refused: [] },
  } as AuditorRoundCompletionRecord);
  return {
    cycle, taskId: "t1", baseCommit: "abc123", targetPath,
    desiredPolicy: POLICY, authority: "tty:x",
    assignments: [
      { assignmentId: "A1", model: "m-openai", endpoint: "e", sessionIdRef: "s1" },
      { assignmentId: "A2", model: "m-anth", endpoint: "e", sessionIdRef: "s2" },
    ],
    implementerModel: "impl", implementerFamily: "fam-impl",
    auditorSubmissions: [], completions: [comp("A1"), comp("A2")],
    partitionPrefix: [], computedOverRecordId: anchorId, admitted,
  };
}

async function runOnce(t: unknown, s: Awaited<ReturnType<typeof setup>>, cycle: number, opts: { admitted?: boolean; seedOwnerFinding?: boolean } = {}) {
  const epDir = s.epDir;
  const logs: string[] = [];
  if (opts.seedOwnerFinding) {
    const { appendFile } = await import("node:fs/promises");
    await appendFile(join(epDir, "findings.jsonl"), JSON.stringify({
      schema: "tre-supervisor/1", id: "FH1", ts: 1, episodeId: "ep-hostcc", kind: "audit-finding", cycle: 0,
      severity: "minor", verdictBasis: "runtime-observed", route: "human-review", surface: "code",
      claim: "c", claimDigest: "sha256:" + "0".repeat(64), findingRef: "f/x.md", scopeRefs: [], affectedNorm: null,
      repro: { kind: "none", command: "", preFixObserved: "", postFixExpected: "" }, evidenceRefs: ["s1"],
      cureActRef: null, correctionOf: null, origin: "auditor",
      producer: { endpoint: null, model: null, sessionId: null }, ownerActRef: null, originRef: null,
    }) + "\n", "utf8");
  }
  const anchorId = opts.seedOwnerFinding ? "FH1" : "anchor0";
  if (!opts.seedOwnerFinding && cycle === 1) {
    const { appendFile } = await import("node:fs/promises");
    await appendFile(join(epDir, "findings.jsonl"), JSON.stringify({
      schema: "tre-supervisor/1", id: "anchor0", ts: 1, episodeId: "ep-hostcc", kind: "audit-finding", cycle: 0,
      severity: "minor", verdictBasis: "runtime-observed", route: "code-fix", surface: "code",
      claim: "c", claimDigest: "sha256:" + "0".repeat(64), findingRef: "f/x.md", scopeRefs: [], affectedNorm: null,
      repro: { kind: "probe", command: "x", preFixObserved: "y", postFixExpected: "z" }, evidenceRefs: ["s1"],
      cureActRef: null, correctionOf: null, origin: "auditor",
      producer: { endpoint: null, model: null, sessionId: null }, ownerActRef: null, originRef: null,
    }) + "\n", "utf8");
  }
  const prefix = readFileSync(join(epDir, "findings.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const req = cycleRequest(cycle, "src/code.ts", "code\n", opts.admitted ?? true, anchorId);
  (req as unknown as Record<string, unknown>).partitionPrefix = prefix;
  const res = await runHostEpisode({
    episodesRoot: s.root, graph: s.graph, taskId: "t1", grantedBy: "test",
    workerCommand: s.worker, maxIterations: 1,
    log: (l) => logs.push(l),
    convergenceCycle: {
      deps: {
        manifestOpen: {
          // attestedDedicatedEuid omitted -> host verifies from disk by default
        },
        admitClosed: {
          budgetPolicy: { maxCycles: 5, maxConfirmingCycles: 3, maxWallclockS: 14400, maxUsdMicro: 20_000_000, maxUsdScope: "audit+implement-only" },
          dispatchFacts: [], cycleLevelUsdMicro: 0,
        },
        bootSample: () => ({ bootId: "boot-A", monoMs: 250 }),
      },
      request: req as never,
      cycle,
    },
  });
  void res;
  const ccLine = logs.find((l) => l.startsWith("convergence-cycle:"));
  return ccLine ?? "convergence-cycle:<missing>";
}

test("hostcc-code: real loop + real doors: continue -> converged at 2nd clean code round; durable log carries full sequence", async (t) => {
  const s = await setup(t);
  const l1 = await runOnce(t, s, 1);
  assert.match(l1, /convergence-cycle:continue/, l1);
  const l2 = await runOnce(t, s, 2);
  assert.match(l2, /convergence-cycle:converged/, l2);
  const kinds = readFileSync(join(s.epDir, "findings.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).kind);
  for (const k of ["policy-revision", "partition", "auditor-manifest", "cycle", "fence-engaged", "cycle-boundary", "convergence-verdict"]) {
    assert.ok(kinds.includes(k), `log carries ${k}`);
  }
  const bounds = readFileSync(join(s.epDir, "findings.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((r: { kind: string }) => r.kind === "cycle-boundary");
  assert.deepEqual(bounds.map((b: { streakAfter: number }) => b.streakAfter), [1, 2]);
});

test("hostcc-owner: human-review finding + admitted => needs-owner; denied => budget-exhausted (real loop)", async (t) => {
  for (const [admitted, want] of [[true, "needs-owner"], [false, "budget-exhausted"]] as const) {
    const s = await setup(t);
    const l = await runOnce(t, s, 1, { admitted, seedOwnerFinding: true });
    assert.match(l, new RegExp(`convergence-cycle:${want}`), `admitted=${admitted}: ${l}`);
  }
});

test("hostcc-enable: graph-declared cycleBudget+convergence enables the cycle with NO caller opt-in; absent blocks = no cycle", async (t) => {
  const s = await setup(t, { policy: {
    cycleBudget: { maxCycles: 5, maxConfirmingCycles: 3, maxWallclockS: 14400, maxUsd: 20, maxUsdScope: "audit+implement-only" },
    convergence: POLICY,
  } });
  const graphEnabled = s.graph as never;
  // seed the workspace files the cycle opens (episode dir is the workspace root)
  const { execFileSync } = await import("node:child_process");
  execFileSync("true");
  const logs: string[] = [];
  const res = await runHostEpisode({
    episodesRoot: s.root, graph: graphEnabled, taskId: "t1", grantedBy: "test",
    workerCommand: s.worker, maxIterations: 1, log: (l) => logs.push(l),
  });
  void res;
  const cc = logs.find((l) => l.startsWith("convergence-cycle:"));
  assert.ok(cc !== undefined, "graph enablement runs one cycle: " + logs.join(" | "));
  // absent blocks on a fresh episode => no convergence-cycle line
  const s2 = await setup(t);
  const logs2: string[] = [];
  await runHostEpisode({
    episodesRoot: s2.root, graph: s2.graph, taskId: "t1", grantedBy: "test",
    workerCommand: s2.worker, maxIterations: 1, log: (l) => logs2.push(l),
  });
  assert.equal(logs2.some((l) => l.startsWith("convergence-cycle:")), false, "absent blocks = pre-G3 behavior");
});

test("stepB-graphinputs-e2e: graph-declared inputs drive the cycle to admission with NO caller opt-in (manifest awaits coverage transport)", async (t) => {
  const s = await setup(t, { policy: {
    cycleBudget: { maxCycles: 5, maxConfirmingCycles: 3, maxWallclockS: 14400, maxUsd: 20, maxUsdScope: "audit+implement-only" },
    convergence: {
      ...POLICY,
      targetPath: "src/code.ts",
      assignments: [
        { assignmentId: "A1", model: "m-openai", endpoint: "e", sessionIdRef: "s1" },
        { assignmentId: "A2", model: "m-anth", endpoint: "e", sessionIdRef: "s2" },
      ],
    },
  } });
  // seed the durable anchor the cycle's partition computes over
  // (same discipline as runOnce cycle 1)
  const { appendFile } = await import("node:fs/promises");
  await appendFile(join(s.epDir, "findings.jsonl"), JSON.stringify({
    schema: "tre-supervisor/1", id: "anchor0", ts: 1, episodeId: "ep-hostcc", kind: "audit-finding", cycle: 0,
    severity: "minor", verdictBasis: "runtime-observed", route: "code-fix", surface: "code",
    claim: "c", claimDigest: "sha256:" + "0".repeat(64), findingRef: "f/x.md", scopeRefs: [], affectedNorm: null,
    repro: { kind: "probe", command: "x", preFixObserved: "y", postFixExpected: "z" }, evidenceRefs: ["s1"],
    cureActRef: null, correctionOf: null, origin: "auditor",
    producer: { endpoint: null, model: null, sessionId: null }, ownerActRef: null, originRef: null,
  }) + "\n", "utf8");
  const logs: string[] = [];
  const hostRes = await runHostEpisode({
    episodesRoot: s.root, graph: s.graph as never, taskId: "t1", grantedBy: "test",
    workerCommand: s.worker, maxIterations: 1, log: (l) => logs.push(l),
  });
  // audit3 MAJOR threading: outcome reaches the caller (CLI exit).
  assert.equal(hostRes.convergence?.status, "budget-exhausted", "single-task result carries the convergence outcome: " + logs.join(" | "));
  const recs = readFileSync(join(s.epDir, "findings.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  // The cycle bootstrap (durable policy) and admission now run
  // through the CLI path with graph-declared inputs: admission
  // denies (no coverage transport wired — fail-closed) BEFORE the
  // manifest, so the proof is reaching admission at all, not a
  // manifest. Pre-Step-B this line read
  // refused:durable-policy-unresolvable (bare grantedBy authority).
  const cc = logs.find((l) => l.startsWith("convergence-cycle:"));
  assert.match(cc ?? "", /convergence-cycle:budget-exhausted/, logs.join(" | "));
  const admit = recs.find((r: { kind: string; phase?: string }) => r.kind === "cycle" && r.phase === "admit");
  assert.ok(admit !== undefined, "admit record landed (cycle reached admission with declared inputs)");
  assert.ok(recs.some((r: { kind: string }) => r.kind === "policy-revision"), "durable policy bootstrapped");
});

test("stepB-audit1-major: scheduled mode never names tasks[0]'s family as the implementer's (diversity stays undecidable)", async (t) => {
  // tasks[0] is an openai-family NON-implementer; the actual
  // implementer is anthropic. Pre-fix, scheduled derivation named
  // tasks[0]'s family (openai) as implementerFamily, letting
  // anthropic auditors satisfy diversity against the real
  // implementer — a false clean. Post-fix family stays null and
  // the cycle refuses fail-closed (admission/budget-exhausted
  // here, diversity-undecidable downstream), never a manifest.
  const s = await setup(t, { policy: {
    cycleBudget: { maxCycles: 5, maxConfirmingCycles: 3, maxWallclockS: 14400, maxUsd: 20, maxUsdScope: "audit+implement-only" },
    convergence: {
      ...POLICY,
      targetPath: "src/code.ts",
      assignments: [
        { assignmentId: "A1", model: "m-anth", endpoint: "e", sessionIdRef: "s1" },
        { assignmentId: "A2", model: "m-anth", endpoint: "e", sessionIdRef: "s2" },
      ],
    },
  } });
  (s.graph as { tasks: { model?: string }[] }).tasks = [
    { id: "t1", persona: "worker", promptRef: "prompts/t1.md", dependsOn: [], model: "m-openai", acceptance: { criteria: [], requiredChecks: [], artifacts: [] } } as never,
    { id: "t2", persona: "worker", promptRef: "prompts/t2.md", dependsOn: [], model: "m-anth", acceptance: { criteria: [], requiredChecks: [], artifacts: [] } } as never,
  ];
  // keep the on-disk desired state identical to the passed graph (P18-A3)
  writeFileSync(join(s.epDir, "graph.json"), JSON.stringify(s.graph));
  const { appendFile } = await import("node:fs/promises");
  await appendFile(join(s.epDir, "findings.jsonl"), JSON.stringify({
    schema: "tre-supervisor/1", id: "anchor0", ts: 1, episodeId: "ep-hostcc", kind: "audit-finding", cycle: 0,
    severity: "minor", verdictBasis: "runtime-observed", route: "code-fix", surface: "code",
    claim: "c", claimDigest: "sha256:" + "0".repeat(64), findingRef: "f/x.md", scopeRefs: [], affectedNorm: null,
    repro: { kind: "probe", command: "x", preFixObserved: "y", postFixExpected: "z" }, evidenceRefs: ["s1"],
    cureActRef: null, correctionOf: null, origin: "auditor",
    producer: { endpoint: null, model: null, sessionId: null }, ownerActRef: null, originRef: null,
  }) + "\n", "utf8");
  const { runScheduledHostEpisode } = await import("../src/host/supervise.js");
  const logs: string[] = [];
  const schedRes = await runScheduledHostEpisode({
    episodesRoot: s.root, graph: s.graph as never, grantedBy: "test",
    log: (l: string) => logs.push(l),
    loop: async (cfg: { taskId: string; episodeId: string }, ports: { journal: { append(r: unknown): Promise<unknown> } }) => {
      await ports.journal.append({ kind: "acceptance", schema: "tre-supervisor/1", id: `d-${cfg.taskId}-acc`,
        episodeId: cfg.episodeId, taskId: cfg.taskId, ts: Date.now(), taskRevision: 1, verdict: "complete", criteria: [] });
      return { stopped: "accepted-finish", iterations: [], investigationCount: 0 };
    },
  });
  // audit3 MAJOR threading: the outcome reaches the caller (and
  // thereby the CLI exit mapping), never discarded.
  assert.ok(schedRes.convergence != null, "scheduled result carries the convergence outcome");
  assert.notEqual(schedRes.convergence?.status, "converged", "undecidable family never converges");
  const cc = logs.find((l) => l.includes("convergence-cycle:"));
  assert.ok(cc !== undefined, logs.join(" | "));
  assert.match(cc, /convergence-cycle:(budget-exhausted|needs-owner|refused)/, "scheduled cycle refuses fail-closed, never converges: " + cc);
  const recs = readFileSync(join(s.epDir, "findings.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  // Manifest may open (diversity is judged at completion), but no
  // converged verdict may ever land while the implementer family
  // is undecidable — the pre-fix bug's false-clean path.
  assert.equal(recs.some((r: { kind: string; verdict?: string }) => r.kind === "convergence-verdict" && r.verdict === "converged"), false, "never a false converged verdict");
});

test("stepB-disc1-m1: enabled-but-no-cycle outcome is a refusal (never absent) and degrades exit 0", async () => {
  const { enabledButNoCycleOutcome } = await import("../src/host/supervise.js");
  const { exitCodeForOutcome } = await import("../src/host/activate.js");
  const out = enabledButNoCycleOutcome();
  assert.equal(out.status, "refused");
  assert.match(out.status === "refused" ? out.reason : "", /no cycle ran/);
  assert.equal(exitCodeForOutcome("accepted-finish", out), 5, "enabled-but-exhausted must not read as success");
});

test("stepB-disc1-m1b: prior log at maxCycles — driver null synthesizes refused outcome at the call site", async (t) => {
  // Seed cycle records through cycle 5 (= maxCycles) with
  // boundaries, so the driver breaks before cycle 1 of THIS run
  // (nextCycle 6 > maxCycles 5) and returns null. The call site
  // must synthesize the refusal — never absent (exit must not
  // read as success). Mutant-verified: removing the synthesis
  // fails this pin.
  const s = await setup(t, { policy: {
    cycleBudget: { maxCycles: 5, maxConfirmingCycles: 3, maxWallclockS: 14400, maxUsd: 20, maxUsdScope: "audit+implement-only" },
    convergence: {
      ...POLICY,
      targetPath: "src/code.ts",
      assignments: [
        { assignmentId: "A1", model: "m-openai", endpoint: "e", sessionIdRef: "s1" },
        { assignmentId: "A2", model: "m-anth", endpoint: "e", sessionIdRef: "s2" },
      ],
    },
  } });
  const { appendFile } = await import("node:fs/promises");
  const lines: string[] = [];
  for (let c = 1; c <= 5; c++) {
    lines.push(JSON.stringify({
      schema: "tre-supervisor/1", id: `cyc-${c}`, ts: c, episodeId: "ep-hostcc", kind: "cycle", cycle: c, phase: "admit",
    }));
    lines.push(JSON.stringify({
      schema: "tre-supervisor/1", id: `bnd-${c}`, ts: c, episodeId: "ep-hostcc", kind: "cycle-boundary", cycle: c,
    }));
  }
  await appendFile(join(s.epDir, "findings.jsonl"), lines.join("\n") + "\n", "utf8");
  const logs: string[] = [];
  const res = await runHostEpisode({
    episodesRoot: s.root, graph: s.graph as never, taskId: "t1", grantedBy: "test",
    workerCommand: s.worker, maxIterations: 1, log: (l) => logs.push(l),
  });
  assert.equal(res.convergence?.status, "refused", "zero-cycle enabled run synthesizes refusal: " + logs.join(" | "));
  assert.match(res.convergence?.status === "refused" ? res.convergence.reason : "", /no cycle ran/);
});

test("stepB-disc3-n2: scheduled twin — prior log at maxCycles synthesizes refused outcome (scheduled pin)", async (t) => {
  const s = await setup(t, { policy: {
    cycleBudget: { maxCycles: 5, maxConfirmingCycles: 3, maxWallclockS: 14400, maxUsd: 20, maxUsdScope: "audit+implement-only" },
    convergence: {
      ...POLICY,
      targetPath: "src/code.ts",
      assignments: [
        { assignmentId: "A1", model: "m-openai", endpoint: "e", sessionIdRef: "s1" },
        { assignmentId: "A2", model: "m-anth", endpoint: "e", sessionIdRef: "s2" },
      ],
    },
  } });
  const { appendFile } = await import("node:fs/promises");
  const lines: string[] = [];
  for (let c = 1; c <= 5; c++) {
    lines.push(JSON.stringify({ schema: "tre-supervisor/1", id: `cyc-${c}`, ts: c, episodeId: "ep-hostcc", kind: "cycle", cycle: c, phase: "admit" }));
    lines.push(JSON.stringify({ schema: "tre-supervisor/1", id: `bnd-${c}`, ts: c, episodeId: "ep-hostcc", kind: "cycle-boundary", cycle: c }));
  }
  await appendFile(join(s.epDir, "findings.jsonl"), lines.join("\n") + "\n", "utf8");
  const { runScheduledHostEpisode } = await import("../src/host/supervise.js");
  const res = await runScheduledHostEpisode({
    episodesRoot: s.root, graph: s.graph as never, grantedBy: "test",
    log: () => {},
    loop: async (cfg: { taskId: string; episodeId: string }, ports: { journal: { append(r: unknown): Promise<unknown> } }) => {
      await ports.journal.append({ kind: "acceptance", schema: "tre-supervisor/1", id: `d-${cfg.taskId}-acc`,
        episodeId: cfg.episodeId, taskId: cfg.taskId, ts: Date.now(), taskRevision: 1, verdict: "complete", criteria: [] });
      return { stopped: "accepted-finish", iterations: [], investigationCount: 0 };
    },
  });
  assert.equal(res.convergence?.status, "refused", "scheduled zero-cycle run synthesizes refusal");
  assert.match(res.convergence?.status === "refused" ? res.convergence.reason : "", /no cycle ran/);
});

test("stepB-disc5-m1: runEnabledConvergence — throw refuses, null synthesizes, value passes through", async () => {
  const { runEnabledConvergence } = await import("../src/host/supervise.js");
  // throwing driver: refused, never propagates (disc4 m1 closure)
  const threw = await runEnabledConvergence(async () => { throw new Error("driver boom"); });
  assert.equal(threw.status, "refused");
  assert.match(threw.status === "refused" ? threw.reason : "", /driver threw/);
  // null (zero cycles): synthesized refusal (disc1 M1)
  const nulled = await runEnabledConvergence(async () => null);
  assert.equal(nulled.status, "refused");
  assert.match(nulled.status === "refused" ? nulled.reason : "", /no cycle ran/);
  // real outcome passes through untouched
  const ok = await runEnabledConvergence(async () => ({ status: "converged" as const, verdictId: "v1", boundaryId: "b1" }));
  assert.deepEqual(ok, { status: "converged", verdictId: "v1", boundaryId: "b1" });
  const cont = await runEnabledConvergence(async () => ({ status: "continue" as const, verdictId: "v2", boundaryId: "b2" }));
  assert.equal(cont.status, "continue");
  // disc5 minor: throw disclosure reaches the log callback
  const disclosed: string[] = [];
  const withLog = await runEnabledConvergence(async () => { throw new Error("outer boom"); }, (m) => disclosed.push(m));
  assert.equal(withLog.status, "refused");
  assert.deepEqual(disclosed, ["convergence-cycle:threw:outer boom"]);
  // a throwing log callback never propagates either
  const logBoom = await runEnabledConvergence(async () => { throw new Error("x"); }, () => { throw new Error("log boom"); });
  assert.equal(logBoom.status, "refused");
});

test("stepB-disc4-m2: scheduled convergenceCycle opt-in refuses disclosed (never silently dropped)", async (t) => {
  const s = await setup(t);
  const { runScheduledHostEpisode } = await import("../src/host/supervise.js");
  const logs: string[] = [];
  const res = await runScheduledHostEpisode({
    episodesRoot: s.root, graph: s.graph as never, grantedBy: "test",
    log: (l: string) => logs.push(l),
    convergenceCycle: { deps: {}, request: {}, cycle: 1 } as never,
    loop: async (cfg: { taskId: string; episodeId: string }, ports: { journal: { append(r: unknown): Promise<unknown> } }) => {
      await ports.journal.append({ kind: "acceptance", schema: "tre-supervisor/1", id: `d-${cfg.taskId}-acc`,
        episodeId: cfg.episodeId, taskId: cfg.taskId, ts: Date.now(), taskRevision: 1, verdict: "complete", criteria: [] });
      return { stopped: "accepted-finish", iterations: [], investigationCount: 0 };
    },
  });
  assert.equal(res.convergence?.status, "refused", "scheduled opt-in refuses: " + logs.join(" | "));
  assert.match(res.convergence?.status === "refused" ? res.convergence.reason : "", /not honored in scheduled mode/);
  assert.ok(logs.some((l) => l.includes("not honored in scheduled mode")), "refusal disclosed on host log");
});

test("stepB-disc1-m4: declared-but-malformed inputs disclose on the host log (reachable pin)", async (t) => {
  // JSON-loaded graph (plain data): targetPath declared, assignments
  // absent ⇒ derivation declines ⇒ disclosure line must appear.
  const s = await setup(t, { policy: {
    cycleBudget: { maxCycles: 5, maxConfirmingCycles: 3, maxWallclockS: 14400, maxUsd: 20, maxUsdScope: "audit+implement-only" },
    convergence: { ...POLICY, targetPath: "src/code.ts" },
  } });
  const logs: string[] = [];
  await runHostEpisode({
    episodesRoot: s.root, graph: s.graph as never, taskId: "t1", grantedBy: "test",
    workerCommand: s.worker, maxIterations: 1, log: (l) => logs.push(l),
  });
  assert.ok(logs.some((l) => l.includes("declared inputs declined as malformed")), "disclosure logged: " + logs.join(" | "));
});

test("stepB-audit3-pins: declaresCycleInputs + scheduledImplementerFamily direct pins (mutation-sensitive)", async () => {
  const { declaresCycleInputs, scheduledImplementerFamily } = await import("../src/host/convergence-enable.js");
  // scheduled family: undecidable by construction (audit1 MAJOR).
  // Direct pin — mutating this to any family string fails here.
  assert.equal(scheduledImplementerFamily(), null);
  // disclosure predicate (audit2 minor): descriptor-snapshot only.
  assert.equal(declaresCycleInputs({ targetPath: "src/x.ts" }), true);
  assert.equal(declaresCycleInputs({ assignments: [] }), true, "declared-but-empty still counts as declared");
  assert.equal(declaresCycleInputs({}), false);
  assert.equal(declaresCycleInputs(undefined), false);
  assert.equal(declaresCycleInputs(null), false);
  assert.equal(declaresCycleInputs({ targetPath: undefined }), false);
  const hostile: Record<string, unknown> = {};
  Object.defineProperty(hostile, "targetPath", { enumerable: true, get: () => { throw new Error("boom"); } });
  assert.equal(declaresCycleInputs(hostile), false, "throwing getter reads as not-declared-data, never throws");
  // inherited (prototype) targetPath is NOT declared data — a live
  // read would see it; the descriptor snapshot must not (this is
  // the discriminating case vs the pre-fix live-read shape).
  const proto = { targetPath: "src/inherited.ts" };
  const inherited = Object.create(proto) as Record<string, unknown>;
  assert.equal(declaresCycleInputs(inherited), false, "inherited targetPath is not declared (own-data only)");
});

test("stepB-graphinputs: derivation — valid block derives, absent/malformed/duplicate declines (never throws)", async () => {
  const { graphCycleInputsFromConvergence } = await import("../src/host/convergence-enable.js");
  const good = {
    targetPath: "src/code.ts",
    assignments: [
      { assignmentId: "A1", model: "m-openai", endpoint: "e1", sessionIdRef: "s1" },
      { assignmentId: "A2", model: "m-anth", endpoint: "e2", sessionIdRef: "s2" },
    ],
  };
  assert.deepEqual(graphCycleInputsFromConvergence(good), good);
  assert.equal(graphCycleInputsFromConvergence(undefined), null, "absent block declines");
  assert.equal(graphCycleInputsFromConvergence(null), null);
  assert.equal(graphCycleInputsFromConvergence({ assignments: good.assignments }), null, "no target declines");
  assert.equal(graphCycleInputsFromConvergence({ targetPath: "src/code.ts" }), null, "no assignments declines");
  assert.equal(graphCycleInputsFromConvergence({ targetPath: "src/code.ts", assignments: [] }), null, "empty assignments decline");
  assert.equal(graphCycleInputsFromConvergence({ targetPath: "", assignments: good.assignments }), null, "empty target declines");
  assert.equal(graphCycleInputsFromConvergence({ targetPath: "  ", assignments: good.assignments }), null, "whitespace-only target declines (audit1 minor)");
  assert.equal(graphCycleInputsFromConvergence({ targetPath: "src/code.ts", assignments: [{ assignmentId: "A1", model: " ", endpoint: "e", sessionIdRef: "s" }] }), null, "whitespace-only model declines (audit1 minor)");
  assert.equal(graphCycleInputsFromConvergence({ targetPath: "src/code.ts", assignments: [good.assignments[0], good.assignments[0]] }), null, "duplicate assignmentId declines");
  assert.equal(graphCycleInputsFromConvergence({ targetPath: "src/code.ts", assignments: [{ assignmentId: "A1", model: "m" }] }), null, "partial assignment declines");
  const hostile: Record<string, unknown> = {};
  Object.defineProperty(hostile, "targetPath", { enumerable: true, get: () => { throw new Error("boom"); } });
  assert.equal(graphCycleInputsFromConvergence(hostile), null, "hostile getter declines, never throws");
  const hostileArr: unknown[] = [];
  Object.defineProperty(hostileArr, "0", { enumerable: true, get: () => { throw new Error("boom"); } });
  assert.equal(graphCycleInputsFromConvergence({ targetPath: "src/code.ts", assignments: hostileArr }), null, "hostile array element declines");
});

test("stepB-audit2-minor: hostile-getter convergence block refuses at the boundary — raw getter error never propagates (disclosure snapshot-only)", async (t) => {
  const s = await setup(t, { policy: {
    cycleBudget: { maxCycles: 5, maxConfirmingCycles: 3, maxWallclockS: 14400, maxUsd: 20, maxUsdScope: "audit+implement-only" },
    convergence: POLICY,
  } });
  // hostile carrier: targetPath getter throws. The decline-
  // disclosure read is descriptor-snapshot-only (never a live read),
  // and derivation/enablement refuse typed. At the host boundary a
  // getter-carrying graph cannot even canonicalize at layout —
  // the refusal must be typed, never a raw getter boom, and no
  // cycle may run.
  const cv: Record<string, unknown> = { ...(POLICY as unknown as Record<string, unknown>) };
  Object.defineProperty(cv, "targetPath", { enumerable: true, get: () => { throw new Error("getter boom"); } });
  (s.graph.policy as Record<string, unknown>).convergence = cv;
  const logs: string[] = [];
  let thrown: unknown;
  try {
    await runHostEpisode({
      episodesRoot: s.root, graph: s.graph as never, taskId: "t1", grantedBy: "test",
      workerCommand: s.worker, maxIterations: 1, log: (l) => logs.push(l),
    });
  } catch (e) { thrown = e; }
  assert.ok(thrown !== undefined, "hostile graph refuses (typed) instead of running: " + logs.join(" | "));
  assert.doesNotMatch(String((thrown as Error)?.message ?? thrown), /^Error: getter boom$/, "raw getter error must not propagate verbatim");
  assert.equal(logs.some((l) => l.startsWith("convergence-cycle:")), false, "no cycle ran under a hostile carrier");
  // derivation/enablement themselves never throw on the same carrier:
  // derivation declines (throwing targetPath getter); enablement is
  // unaffected (it reads only its six durable keys — the hostile
  // extra key is inert, per audit1's clean smuggle verdict).
  const { convergenceFromGraph, graphCycleInputsFromConvergence } = await import("../src/host/convergence-enable.js");
  assert.equal(graphCycleInputsFromConvergence(cv), null);
  assert.ok(convergenceFromGraph({ policy: { cycleBudget: { maxCycles: 5, maxConfirmingCycles: 3, maxWallclockS: 14400, maxUsd: 20, maxUsdScope: "audit+implement-only" }, convergence: cv } }) !== null, "enablement reads only its six keys; hostile extra key is inert");
});

test("hostcc-enable-audit: hostile graph carrier refuses enablement (never throws); partial blocks never enable", async () => {
  const { convergenceFromGraph } = await import("../src/host/convergence-enable.js");
  const hostile: Record<string, unknown> = {};
  Object.defineProperty(hostile, "policy", { enumerable: true, get: () => { throw new Error("graph boom"); } });
  assert.equal(convergenceFromGraph(hostile), null);
  assert.equal(convergenceFromGraph({ policy: { cycleBudget: { maxCycles: 5, maxConfirmingCycles: 3, maxWallclockS: 14400, maxUsd: 20, maxUsdScope: "audit+implement-only" } } }), null, "only one block declared => disabled");
  assert.equal(convergenceFromGraph(null), null);
});
