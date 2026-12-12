/**
 * Step 1 (dispatch-lane emission): AttemptRunner mints
 * dispatch-intent + intent-open + call-started (mint-rule) into
 * the findings S5 log after the spawn observation, settles on
 * exit; sessionId minted once at spawn and recorded on the
 * ok-resolve. Door faults disclose, never block the spawn.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AttemptRunner } from "../src/runner/attempt.js";
import { S5Log } from "../src/findings/s5log.js";
import { makeCallEmissionDoor } from "../src/findings/call-emission.js";
import { createEpisodeLayout, episodeDir, type EpisodeGraph } from "../src/episode/journal.js";

async function setup(t: { after?: (fn: () => void | Promise<void>) => void }) {
  const root = await mkdtemp(join(tmpdir(), "tre-emit-"));
  t.after?.(() => rm(root, { recursive: true, force: true }));
  const graph: EpisodeGraph = {
    schema: "tre-graph/1", episodeId: "ep-emit", goal: "emission",
    tasks: [{ id: "t1", persona: "worker", promptRef: "prompts/t1.md", dependsOn: [], acceptance: { criteria: [], requiredChecks: [], artifacts: [] } }],
  } as EpisodeGraph;
  await createEpisodeLayout(root, graph.episodeId, graph);
  const epDir = episodeDir(root, graph.episodeId);
  const worker = join(root, "worker.sh");
  await writeFile(worker, "#!/bin/sh\nexit 0\n");
  await chmod(worker, 0o755);
  const findingsLog = new S5Log({ path: join(epDir, "findings.jsonl") });
  const faults: string[] = [];
  const door = makeCallEmissionDoor(findingsLog as never, [], () => 4242);
  const runner = await AttemptRunner.open({
    root, episodeId: graph.episodeId,
    spawner: { kind: `tre:${worker}`, spawn: () => ({ command: worker, args: [], env: { ...process.env } as Record<string, string> }) },
    callLedger: door,
    onEmissionFault: (d) => faults.push(d),
  });
  return { root, graph, epDir, runner, findingsLog, faults };
}

test("emit-spawn: dispatch-intent + intent-open + call-started minted after spawn; settlement on exit; sessionId recorded", async (t) => {
  const s = await setup(t);
  try {
    const handle = await s.runner.run({
      episodeId: "ep-emit", taskId: "t1", session: join(s.epDir, "sessions", "t1.jsonl"),
    });
    assert.equal(handle.attemptId, "t1-a1");
    const exit = await handle.exited;
    assert.equal(exit.code, 0);
    // give the settlement microtask a tick
    await new Promise((r) => setTimeout(r, 50));
    const recs = s.findingsLog.replay().records as unknown as Record<string, unknown>[];
    const kinds = recs.map((r) => `${r.kind}${r.phase ? ":" + String(r.phase) : ""}`);
    assert.ok(kinds.includes("dispatch-intent"), kinds.join(","));
    assert.ok(kinds.includes("intent-phase:intent-open"), kinds.join(","));
    assert.ok(kinds.includes("intent-phase:call-started"), kinds.join(","));
    assert.ok(kinds.includes("intent-phase:call-settled"), kinds.join(","));
    const started = recs.find((r) => r.kind === "intent-phase" && r.phase === "call-started")!;
    assert.equal(started.recoveryClass, "initial");
    const intent = recs.find((r) => r.kind === "dispatch-intent")!;
    assert.equal(intent.taskAttemptNumber, 1);
    assert.equal(typeof intent.sessionId, "string");
    // attempt record carries the same sessionId (mint join input)
    const journalText = readFileSync(join(s.epDir, "events", "decisions.jsonl"), "utf8");
    assert.ok(journalText.includes(String(intent.sessionId)), "ok-resolve carries sessionId");
    assert.deepEqual(s.faults, []);
  } finally { s.runner.close(true); }
});

test("emit-resume: resume does NOT re-emit (one dispatch-intent per dispatch, ever); door is idempotent on rerun", async (t) => {
  const s = await setup(t);
  try {
    const task = { episodeId: "ep-emit", taskId: "t1", session: join(s.epDir, "sessions", "t1.jsonl") };
    const h1 = await s.runner.run(task);
    await h1.exited;
    await new Promise((r) => setTimeout(r, 30));
    await s.runner.resume(task, "t1-a1").catch(() => undefined);
    await new Promise((r) => setTimeout(r, 30));
    const recs = s.findingsLog.replay().records as unknown as Record<string, unknown>[];
    assert.equal(recs.filter((r) => r.kind === "dispatch-intent").length, 1, "resume must not mint a second intent");
    assert.equal(recs.filter((r) => r.phase === "call-started").length, 1);
  } finally { s.runner.close(true); }
});

test("emit-fault: door failure discloses but never blocks the spawn", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "tre-emitf-"));
  t.after?.(() => rm(root, { recursive: true, force: true }));
  const graph: EpisodeGraph = {
    schema: "tre-graph/1", episodeId: "ep-emitf", goal: "emission faults",
    tasks: [{ id: "t1", persona: "worker", promptRef: "prompts/t1.md", dependsOn: [], acceptance: { criteria: [], requiredChecks: [], artifacts: [] } }],
  } as EpisodeGraph;
  await createEpisodeLayout(root, graph.episodeId, graph);
  const epDir = episodeDir(root, graph.episodeId);
  const worker = join(root, "worker.sh");
  await writeFile(worker, "#!/bin/sh\nexit 0\n");
  await chmod(worker, 0o755);
  const faults: string[] = [];
  const runner = await AttemptRunner.open({
    root, episodeId: graph.episodeId,
    spawner: { kind: `tre:${worker}`, spawn: () => ({ command: worker, args: [], env: { ...process.env } as Record<string, string> }) },
    callLedger: {
      appendIntentAndPhases: () => { throw new Error("door boom"); },
      settleCall: () => ({ ok: false, detail: "nope" }),
    },
    onEmissionFault: (d) => faults.push(d),
  });
  try {
    const handle = await runner.run({ episodeId: "ep-emitf", taskId: "t1", session: join(epDir, "sessions", "t1.jsonl") });
    const exit = await handle.exited;
    assert.equal(exit.code, 0, "spawn proceeds despite door failure");
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(faults.length >= 1, "fault disclosed");
    assert.match(faults[0]!, /call-ledger/);
  } finally { runner.close(true); }
});
