/**
 * Phase B (docs/23 §5) — host FleetObserver wiring smoke tests.
 *
 * Proves the persisted fleet stream end-to-end through the real host:
 *  - spawn → watch → refresh grows events/fleet.jsonl with classified
 *    tre-fleet/1 session envelopes (the piggybacked ingest points);
 *  - supervisor decisions interleave via emitDecision at the
 *    journal-append seam (source kind "decision", verbatim event);
 *  - the durable sources are never written by the fleet feature;
 *  - `fleet: false` opts out: no observer, no file, episode unaffected;
 *  - a throwing observer never fails the episode (disclosure-only).
 *
 * Deterministic + network-free: scripted workers like host-supervise.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEpisodeLayout, type EpisodeGraph } from "../src/episode/journal.js";
import { liveMarkerDirFor, liveMarkerEnvFor, runHostEpisode, runScheduledHostEpisode, type FleetObserverLike } from "../src/host/supervise.js";
import type { SupervisorConfig, ComposePorts } from "../src/supervisor/compose.js";

async function freshEpisode(t: { after?: (fn: () => void | Promise<void>) => void }, graphOver: Partial<EpisodeGraph> = {}): Promise<{ root: string; graph: EpisodeGraph }> {
  const root = await mkdtemp(join(tmpdir(), "tre-host-fleet-"));
  t.after?.(() => rm(root, { recursive: true, force: true }));
  const graph: EpisodeGraph = {
    schema: "tre-graph/1",
    episodeId: "ep-fleet",
    goal: "fleet phase B smoke",
    tasks: [{
      id: "t1",
      persona: "worker",
      promptRef: "prompts/t1.md",
      dependsOn: [],
      acceptance: { criteria: ["policy-gate"], requiredChecks: [], artifacts: [] },
    }],
    ...graphOver,
  };
  await createEpisodeLayout(root, graph.episodeId, graph);
  return { root, graph };
}

/** A scripted worker: appends two session records (an unanswered toolCall,
 *  then its toolResult) into $SESSION, then exits 0. The session path
 *  arrives as the worker's own --session argv (single-task path). */
async function scriptedWorker(root: string): Promise<string> {
  const p = join(root, "worker.sh");
  await writeFile(p, `#!/bin/sh
S=""
prev=""
for a in "$@"; do
  if [ "$prev" = "--session" ] || [ "$prev" = "--resume" ]; then S="$a"; fi
  prev="$a"
done
printf '%s\\n' '{"type":"session","id":"h1","timestamp":1}' >> "$S"
printf '%s\\n' '{"type":"message","id":"m1","timestamp":2,"message":{"role":"assistant","model":"m","content":[{"type":"toolCall","id":"tc1","name":"bash","arguments":{"command":"true"}}],"stopReason":"toolUse"}}' >> "$S"
printf '%s\\n' '{"type":"message","id":"tr1","timestamp":3,"message":{"role":"toolResult","toolCallId":"tc1","toolName":"bash","content":[{"type":"text","text":"ok"}],"details":{},"isError":false}}' >> "$S"
exit 0
`);
  await chmod(p, 0o755);
  return p;
}

/** Real git worktree + its HEAD sha (R3-F2: acceptance needs an
 *  observable tree whose identity matches policy.baseCommit — a fake
 *  "abc123" base refuses comparison and the verdict stays uncertain). */
async function gitWorktree(root: string): Promise<{ wt: string; sha: string }> {
  const wt = join(root, "wt");
  await mkdir(wt, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: wt });
  await writeFile(join(wt, "f.txt"), "base\n");
  execFileSync("git", ["add", "f.txt"], { cwd: wt });
  execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "base"], { cwd: wt });
  const sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: wt, encoding: "utf8" }).trim();
  return { wt, sha };
}

/** freshEpisode variant with the REAL base sha in policy from the start
 *  (createEpisodeLayout refuses a later graph mutation — P18-A3). */
async function acceptedEpisode(t: { after?: (fn: () => void | Promise<void>) => void }): Promise<{ root: string; graph: EpisodeGraph; wt: string }> {
  const root = await mkdtemp(join(tmpdir(), "tre-host-fleet-"));
  t.after?.(() => rm(root, { recursive: true, force: true }));
  const { wt, sha } = await gitWorktree(root);
  const graph: EpisodeGraph = {
    schema: "tre-graph/1",
    episodeId: "ep-fleet",
    goal: "fleet phase B smoke",
    tasks: [{
      id: "t1",
      persona: "worker",
      promptRef: "prompts/t1.md",
      dependsOn: [],
      acceptance: { criteria: ["policy-gate"], requiredChecks: [], artifacts: [] },
    }],
    policy: { baseCommit: sha, gate: { cmd: "true" } },
  };
  await createEpisodeLayout(root, graph.episodeId, graph);
  return { root, graph, wt };
}

async function readFleet(epDir: string): Promise<Record<string, unknown>[]> {
  const text = await readFile(join(epDir, "events", "fleet.jsonl"), "utf-8").catch(() => "");
  return text.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l) as Record<string, unknown>);
}

test("host fleet: spawn → watch → refresh grows fleet.jsonl with classified session envelopes + interleaved decisions", async (t) => {
  const { root, graph, wt } = await acceptedEpisode(t);
  const worker = await scriptedWorker(root);
  const logs: string[] = [];
  const res = await runHostEpisode({
    episodesRoot: root, graph, taskId: "t1", grantedBy: "test-harness",
    workerCommand: worker, worktreePath: wt, maxIterations: 3,
    log: (l) => logs.push(l),
  });
  assert.equal(res.result.stopped, "accepted-finish", logs.join("\n"));
  const epDir = res.episodePath;
  const fleet = await readFleet(epDir);
  assert.ok(fleet.length > 0, "fleet.jsonl accumulated envelopes");

  // Session envelopes classified per §14.8: the toolCall record classifies
  // `tool` (pending call at that point of the stream).
  const sessionEnvs = fleet.filter((e) => (e.source as { kind?: string })?.kind === "session");
  assert.ok(sessionEnvs.length >= 2, `session envelopes present (got ${sessionEnvs.length})`);
  for (const e of sessionEnvs) {
    assert.equal(e.schema, "tre-fleet/1");
    assert.equal(e.workerId, "t1");
    assert.equal(e.taskId, "t1");
    assert.equal(typeof e.seq, "number");
    assert.equal(typeof e.workerState, "string");
  }
  const toolEnv = sessionEnvs.find((e) => (e.source as { entryId?: string }).entryId === "m1");
  assert.ok(toolEnv, "the toolCall entry produced an envelope");
  assert.equal(toolEnv!.workerState, "tool", "unanswered toolCall classifies tool (§14.8)");
  assert.equal(toolEnv!.workerStateDetail, "bash");

  // Decisions interleave at the journal seam: every fleet decision envelope
  // carries a verbatim journal record keyed by its journal id.
  const decisionEnvs = fleet.filter((e) => (e.source as { kind?: string })?.kind === "decision");
  assert.ok(decisionEnvs.length >= 1, "decision envelopes interleaved");
  for (const e of decisionEnvs) {
    assert.equal(e.workerId, "supervisor");
    assert.equal(typeof (e.source as { id?: unknown }).id, "string");
    const event = e.event as Record<string, unknown>;
    assert.equal(event["id"], (e.source as { id: string }).id, "verbatim journal record");
  }
  // Seq is strictly increasing across the whole interleave.
  const seqs = fleet.map((e) => e.seq as number);
  for (let i = 1; i < seqs.length; i++) assert.ok(seqs[i]! > seqs[i - 1]!, `seq monotonic (${seqs.join(",")})`);

  // The durable sources were never written by the fleet feature: the
  // session still holds exactly the worker's three records.
  const session = await readFile(join(epDir, "sessions", "t1.jsonl"), "utf-8");
  assert.equal(session.split("\n").filter(Boolean).length, 3);
  const decisions = await readFile(join(epDir, "events", "decisions.jsonl"), "utf-8");
  assert.ok(decisions.length > 0, "journal intact");
});

test("host fleet: scheduled mode watches each task and unwatches on drain", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "tre-host-fleet-sched-"));
  t.after?.(() => rm(root, { recursive: true, force: true }));
  const graph: EpisodeGraph = {
    schema: "tre-graph/1", episodeId: "ep-fleet-sched", goal: "sched smoke",
    tasks: ["a", "b"].map((id) => ({ id, persona: "implementer", promptRef: "p", dependsOn: [] })),
  };
  const accepted = async (cfg: SupervisorConfig, ports: ComposePorts): Promise<void> => {
    await ports.journal.append({ kind: "acceptance", schema: "tre-supervisor/1", id: `d-${cfg.taskId}-acc`,
      episodeId: cfg.episodeId, taskId: cfg.taskId, ts: Date.now(), taskRevision: 1, verdict: "complete", criteria: [] } as never);
  };
  const res = await runScheduledHostEpisode({
    graph, episodesRoot: root, grantedBy: "test", log: () => {},
    loop: async (cfg, ports) => {
      // Each scripted loop ingests its own session through the gate port —
      // the real piggyback point — then journals its acceptance.
      const session = join(root, "ep-fleet-sched", "sessions", `${cfg.taskId}.jsonl`);
      await writeFile(session,
        '{"type":"message","id":"m1","timestamp":1,"message":{"role":"assistant","model":"m","content":[{"type":"toolCall","id":"tc1","name":"bash"}],"stopReason":"toolUse"}}\n',
        "utf8").catch(async () => {
          const { mkdir } = await import("node:fs/promises");
          await mkdir(join(root, "ep-fleet-sched", "sessions"), { recursive: true });
          await writeFile(session,
            '{"type":"message","id":"m1","timestamp":1,"message":{"role":"assistant","model":"m","content":[{"type":"toolCall","id":"tc1","name":"bash"}],"stopReason":"toolUse"}}\n',
            "utf8");
        });
      await ports.gate?.ingestSession?.(session, { episodeId: cfg.episodeId, taskId: cfg.taskId });
      await accepted(cfg, ports);
      return { stopped: "accepted-finish", iterations: [], investigationCount: 0 };
    },
  });
  assert.equal(res.admissions, 2);
  const fleet = await readFleet(res.episodePath);
  const byWorker = new Set(fleet.filter((e) => (e.source as { kind?: string })?.kind === "session").map((e) => e.workerId));
  assert.deepEqual([...byWorker].sort(), ["a", "b"], "both tasks watched and harvested");
  const decisionEnvs = fleet.filter((e) => (e.source as { kind?: string })?.kind === "decision");
  assert.ok(decisionEnvs.length >= 2, "acceptance decisions interleaved");
});

test("host fleet: fleet:false opts out — no observer, no fleet.jsonl, episode unaffected", async (t) => {
  const { root, graph, wt } = await acceptedEpisode(t);
  const worker = await scriptedWorker(root);
  const res = await runHostEpisode({
    episodesRoot: root, graph, taskId: "t1", grantedBy: "test-harness",
    workerCommand: worker, worktreePath: wt, maxIterations: 3, fleet: false,
    log: () => {},
  });
  assert.equal(res.result.stopped, "accepted-finish");
  await assert.rejects(stat(join(res.episodePath, "events", "fleet.jsonl")), { code: "ENOENT" }, "no fleet stream when opted out");
  await assert.rejects(stat(join(res.episodePath, "events", "fleet.seq.json")), { code: "ENOENT" }, "no seq sidecar when opted out");
});

test("host fleet: a throwing observer never fails the episode (disclosure-only)", async (t) => {
  const { root, graph, wt } = await acceptedEpisode(t);
  const worker = await scriptedWorker(root);
  const logs: string[] = [];
  const throwing: FleetObserverLike = {
    watchWorker() { throw new Error("watch-boom"); },
    async refresh() { throw new Error("refresh-boom"); },
    async emitDecision() { throw new Error("emit-boom"); },
    unwatchWorker() { throw new Error("unwatch-boom"); },
    watchedWorkers() { return []; },
  };
  const res = await runHostEpisode({
    episodesRoot: root, graph, taskId: "t1", grantedBy: "test-harness",
    workerCommand: worker, worktreePath: wt, maxIterations: 3,
    fleet: { fleetObserverFactory: () => throwing },
    log: (l) => logs.push(l),
  });
  assert.equal(res.result.stopped, "accepted-finish", `episode completes despite a hostile observer: ${logs.join("\n")}`);
  // The failure is disclosed, never silent.
  assert.ok(logs.some((l) => l.includes("fleet:")), "fleet failure disclosed on the host log");
  await assert.rejects(stat(join(res.episodePath, "events", "fleet.jsonl")), { code: "ENOENT" }, "the throwing double wrote nothing");
});

// ---------------------------------------------------------------------------
// Phase C-lite (docs/23 §6): managed spawns carry the live-marker env;
// `fleet: false` clears it; the marker is confined to <epDir>/live.
// ---------------------------------------------------------------------------

/** A scripted worker that records its marker env into a capture file
 *  beside the session (the env it was SPAWNED with — hard evidence). */
async function envCapturingWorker(root: string, capture: string): Promise<string> {
  const p = join(root, "envworker.sh");
  await writeFile(p, `#!/bin/sh
printf 'DIR=%s\\nID=%s\\nEP=%s\\n' "$TRE_LIVE_MARKER_DIR" "$TRE_LIVE_MARKER_WORKER_ID" "$TRE_EPISODE_ID" > ${capture}
S=""
prev=""
for a in "$@"; do
  if [ "$prev" = "--session" ] || [ "$prev" = "--resume" ]; then S="$a"; fi
  prev="$a"
done
printf '%s\\n' '{"type":"session","id":"h1","timestamp":1}' >> "$S"
exit 0
`);
  await chmod(p, 0o755);
  return p;
}

test("host Phase C-lite: managed spawns receive TRE_LIVE_MARKER_DIR/WORKER_ID (confined <epDir>/live)", async (t) => {
  const { root, graph, wt } = await acceptedEpisode(t);
  const capture = join(root, "captured.env");
  const worker = await envCapturingWorker(root, capture);
  const logs: string[] = [];
  const res = await runHostEpisode({
    episodesRoot: root, graph, taskId: "t1", grantedBy: "test-harness",
    workerCommand: worker, worktreePath: wt, maxIterations: 3,
    log: (l) => logs.push(l),
  });
  assert.equal(res.result.stopped, "accepted-finish", logs.join("\n"));
  const captured = await readFile(capture, "utf-8");
  const env = Object.fromEntries(captured.trim().split("\n").map((l) => { const i = l.indexOf("="); return [l.slice(0, i), l.slice(i + 1)]; }));
  assert.equal(env["DIR"], join(res.episodePath, "live"), "marker dir is confined inside the episode dir");
  assert.equal(env["ID"], "t1");
  assert.equal(env["EP"], "ep-fleet", "episode identity still rides TRE_EPISODE_ID (the loop reads it from there)");
});

test("liveMarkerEnvFor: confined dir + worker id; suppressed when opted out or unsafe", () => {
  assert.equal(liveMarkerDirFor("/ep/x"), "/ep/x/live");
  assert.deepEqual(liveMarkerEnvFor("/ep/x", "t1", true), {
    TRE_LIVE_MARKER_DIR: "/ep/x/live",
    TRE_LIVE_MARKER_WORKER_ID: "t1",
  });
  assert.equal(liveMarkerEnvFor("/ep/x", "t1", false), undefined, "fleet:false ⇒ nothing injected");
  assert.equal(liveMarkerEnvFor("/ep/x", "../evil", true), undefined, "unsafe taskId ⇒ nothing injected (never a path escape)");
  assert.equal(liveMarkerEnvFor("/ep/x", "", true), undefined);
});

test("host Phase C-lite: fleet:false suppresses marker env injection (same opt-out as the observer)", async (t) => {
  const { root, graph, wt } = await acceptedEpisode(t);
  const capture = join(root, "captured.env");
  const worker = await envCapturingWorker(root, capture);
  const logs: string[] = [];
  const res = await runHostEpisode({
    episodesRoot: root, graph, taskId: "t1", grantedBy: "test-harness",
    workerCommand: worker, worktreePath: wt, maxIterations: 3,
    fleet: false,
    log: (l) => logs.push(l),
  });
  assert.equal(res.result.stopped, "accepted-finish", logs.join("\n"));
  const captured = await readFile(capture, "utf-8");
  const env = Object.fromEntries(captured.trim().split("\n").map((l) => { const i = l.indexOf("="); return [l.slice(0, i), l.slice(i + 1)]; }));
  assert.equal(env["DIR"] ?? "", "", "opted out ⇒ marker dir cleared (empty — the loop treats it as disabled)");
  assert.equal(env["ID"] ?? "", "", "opted out ⇒ worker id cleared");
  assert.equal(env["EP"], "ep-fleet", "episode identity unaffected by the fleet opt-out");
});
