/**
 * Phase C-lite (docs/23 §6) — the WORKER-side live-marker publisher:
 *  - env-gated: absent ⇒ disabled no-op (interactive processes never
 *    write markers); unsafe workerId ⇒ disabled, never a throw.
 *  - throttle: phase changes land immediately; same-phase repeats are
 *    spaced ≥1 s (heartbeat file, not a log).
 *  - loop hook: thinking at turn_start / after a tool batch, tool during
 *    dispatch — with ZERO behavior change when disabled.
 *  - privacy: the doc carries identity + phase + pid + heartbeat ONLY.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  LIVE_MARKER_MIN_INTERVAL_MS,
  LIVE_MARKER_WORKER_ID_ENV,
  makeLiveMarkerPublisher,
  runLoop,
  type LiveMarkerDoc,
} from "../src/loop/agent-loop.js";
import { fakeStream } from "./fake-stream.js";
import { readLiveMarker } from "../src/fleet/tail.js";
import type { AgentEvent, ModelConfig, Tool } from "../src/types.js";

const MODEL: ModelConfig = {
  id: "fake-model",
  provider: "fake",
  baseUrl: "http://fake.invalid/v1",
  api: "openai-completions",
  contextWindow: 32000,
  maxTokens: 4096,
};

async function freshDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), "live-marker-"));
}

const echoTool: Tool = {
  name: "echo",
  description: "echo",
  parameters: { type: "object", properties: { text: { type: "string" } } },
  async execute() {
    return { content: [{ type: "text" as const, text: "echoed" }] };
  },
};

async function drain(gen: AsyncGenerator<AgentEvent, void, unknown>): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  for await (const e of gen) events.push(e);
  return events;
}

// ── publisher unit behavior ─────────────────────────────────────────────

test("publisher: env absent ⇒ disabled, publish is a no-op (interactive guarantee)", async () => {
  const savedDir = process.env["TRE_LIVE_MARKER_DIR"];
  const savedId = process.env[LIVE_MARKER_WORKER_ID_ENV];
  delete process.env["TRE_LIVE_MARKER_DIR"];
  delete process.env[LIVE_MARKER_WORKER_ID_ENV];
  try {
    const p = makeLiveMarkerPublisher({});
    assert.equal(p.enabled, false, "no env ⇒ disabled (zero behavior change for interactive runs)");
    p.publish("thinking");
    await p.flush(); // must resolve, never throw
  } finally {
    if (savedDir !== undefined) process.env["TRE_LIVE_MARKER_DIR"] = savedDir;
    if (savedId !== undefined) process.env[LIVE_MARKER_WORKER_ID_ENV] = savedId;
  }
});

test("publisher: unsafe workerId ⇒ disabled (never throws, never escapes the dir)", async () => {
  const dir = await freshDir();
  for (const bad of ["../evil", "a/b", "", ".hidden", "with space"]) {
    const p = makeLiveMarkerPublisher({ dir, workerId: bad });
    assert.equal(p.enabled, false, `${JSON.stringify(bad)} must disable publishing`);
    p.publish("thinking");
  }
  await assert.rejects(stat(join(dir, "..", "evil.live.json")), "no marker escaped the dir");
});

test("publisher: throttle — phase changes immediate, same-phase repeats spaced", async () => {
  const writes: { path: string; doc: LiveMarkerDoc }[] = [];
  let t = 1_000_000;
  const p = makeLiveMarkerPublisher({
    dir: "/virtual/live",
    workerId: "w1",
    episodeId: "ep-1",
    now: () => t,
    writeDoc: async (path, doc) => {
      writes.push({ path, doc });
    },
  });
  assert.equal(p.enabled, true);

  p.publish("thinking");
  p.publish("thinking"); // same phase, 0 ms later ⇒ throttled
  await p.flush();
  assert.equal(writes.length, 1, "same-phase repeat inside the interval is suppressed");

  t += LIVE_MARKER_MIN_INTERVAL_MS + 1;
  p.publish("thinking"); // interval elapsed ⇒ heartbeat lands
  await p.flush();
  assert.equal(writes.length, 2, "heartbeat spacing elapsed ⇒ write lands");

  p.publish("tool", "bash"); // phase change ⇒ immediate, even inside the interval
  await p.flush();
  assert.equal(writes.length, 3, "phase change is never throttled");
  assert.equal(writes[2]!.doc.phase, "tool");
  assert.equal(writes[2]!.doc.toolName, "bash");

  p.publish("tool", "bash"); // same phase+tool inside interval ⇒ suppressed
  await p.flush();
  assert.equal(writes.length, 3);

  p.publish("thinking"); // back to thinking ⇒ immediate
  await p.flush();
  assert.equal(writes.length, 4);
  assert.equal(writes[3]!.doc.phase, "thinking");
  assert.equal(writes[3]!.doc.toolName, undefined);
  assert.equal(writes[0]!.path, "/virtual/live/w1.live.json");
});

test("publisher: doc carries identity+phase ONLY (privacy — no prompt/content keys)", async () => {
  const writes: LiveMarkerDoc[] = [];
  const p = makeLiveMarkerPublisher({
    dir: "/virtual/live",
    workerId: "w1",
    episodeId: "ep-1",
    pid: 4242,
    now: () => 5_000,
    writeDoc: async (_path, doc) => {
      writes.push(doc);
    },
  });
  p.publish("tool", "bash");
  await p.flush();
  assert.equal(writes.length, 1);
  assert.deepEqual(
    Object.keys(writes[0]!).sort(),
    ["commandFingerprint", "episodeId", "heartbeatTs", "phase", "pid", "schema", "startedAt", "toolName", "workerId"],
    "marker doc = identity + phase + pid + heartbeat; nothing else can leak",
  );
  assert.equal(writes[0]!.schema, "tre.live.v1");
  assert.equal(writes[0]!.pid, 4242);
});

// ── loop integration ────────────────────────────────────────────────────

test("loop: publishes thinking→tool→thinking across a tool turn (real fs, fleet-readable)", async () => {
  const dir = await freshDir();
  const phases: LiveMarkerDoc[] = [];
  const rec = makeLiveMarkerPublisher({
    dir,
    workerId: "task-1",
    episodeId: "ep-1",
    // Zero-interval recorder publisher (records every publish call).
    minIntervalMs: 0,
    writeDoc: async (_path, doc) => {
      phases.push(doc);
    },
  });

  const events = await drain(
    runLoop({
      model: MODEL,
      systemPrompt: "sys",
      initialMessages: [{ role: "user", content: "hi", timestamp: 0 }],
      tools: [echoTool],
      streamFn: fakeStream(
        [
          { type: "toolcall", calls: [{ id: "c1", name: "echo", args: { text: "x" } }] },
          { type: "text", text: "done" },
        ],
        { model: MODEL },
      ),
      signal: new AbortController().signal,
      liveMarkerPublisher: rec,
    }),
  );
  await rec.flush();
  assert.equal(events[events.length - 1]!.type, "agent_end");

  const seq = phases.map((d) => d.phase);
  assert.ok(seq.includes("thinking"), "a thinking heartbeat exists (turn start)");
  assert.ok(seq.includes("tool"), "a tool heartbeat exists (dispatch)");
  assert.equal(seq[seq.length - 1], "thinking", "after the batch the worker is thinking again (next LLM call)");
  assert.equal(phases.find((d) => d.phase === "tool")!.toolName, "echo");
  assert.ok(phases.every((d) => d.workerId === "task-1" && d.episodeId === "ep-1"));
});

test("loop: env absent ⇒ no marker file is written (interactive processes never publish)", async () => {
  const dir = await freshDir();
  const savedDir = process.env["TRE_LIVE_MARKER_DIR"];
  const savedId = process.env[LIVE_MARKER_WORKER_ID_ENV];
  delete process.env["TRE_LIVE_MARKER_DIR"];
  delete process.env[LIVE_MARKER_WORKER_ID_ENV];
  try {
    const events = await drain(
      runLoop({
        model: MODEL,
        systemPrompt: "sys",
        initialMessages: [{ role: "user", content: "hi", timestamp: 0 }],
        tools: [echoTool],
        streamFn: fakeStream([{ type: "text", text: "done" }], { model: MODEL }),
        signal: new AbortController().signal,
        // No liveMarkerPublisher ⇒ env-derived (absent env ⇒ disabled).
      }),
    );
    assert.equal(events[events.length - 1]!.type, "agent_end");
    await assert.rejects(stat(join(dir, "task-1.live.json")), "nothing written without the env opt-in");
    void dir;
  } finally {
    if (savedDir !== undefined) process.env["TRE_LIVE_MARKER_DIR"] = savedDir;
    if (savedId !== undefined) process.env[LIVE_MARKER_WORKER_ID_ENV] = savedId;
  }
});

test("loop+publisher: a real marker file round-trips through the fleet reader (fresh ⇒ phase)", async () => {
  const dir = await freshDir();
  const p = makeLiveMarkerPublisher({ dir, workerId: "task-1", episodeId: "ep-1" });
  assert.equal(p.enabled, true);
  p.publish("thinking");
  await p.flush();

  const raw = JSON.parse(await readFile(join(dir, "task-1.live.json"), "utf-8")) as Record<string, unknown>;
  assert.equal(raw["schema"], "tre.live.v1");
  assert.equal(raw["phase"], "thinking");
  assert.equal(typeof raw["pid"], "number");
  assert.equal(raw["workerId"], "task-1");

  const rec = await readLiveMarker(dir, "task-1");
  assert.ok(rec, "the fleet reader accepts the loop's writer doc");
  assert.equal(rec!.fresh, true);
  assert.equal(rec!.phase, "thinking");
});
