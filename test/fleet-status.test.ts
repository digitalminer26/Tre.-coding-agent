/**
 * Phase A (docs/23 §4) — the read-only /fleet scan + render module.
 *
 * Covers:
 *  - fleetArgOf: the single shared `/fleet [all|<id>]` parse.
 *  - scanFleet: missing root (honest rootError), empty root, live vs all vs
 *    single-episode scope, include (bound episode rides the live scope),
 *    invalid ids as honest error rows, identity-checked state.json (a
 *    foreign doc must never render as this episode), probe-driven
 *    processRunning (undefined never coerces to false — I3), §14.8
 *    classification through the ENGINE (tool / stopped / dead / unknown),
 *    staleness on a fixed clock, dedup disclosure, task-cap row.
 *  - renderFleet: header + rollup, ≤79-char rows (the TUI wraps at 80).
 *  - fleetStatusText: never throws — a hostile root becomes text.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GRAPH_SCHEMA_ID, STATE_SCHEMA_ID } from "../src/episode/journal.js";
import {
  fleetStatusText,
  renderFleet,
  scanFleet,
  type FleetScanResult,
} from "../src/fleet/fleet-status.js";
import { fleetArgOf } from "../src/tui/state.js";

async function freshDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), "fleet-status-"));
}

/** Fixed clock for deterministic age/staleness. */
const T0 = 1_700_000_000_000;

interface EpFiles {
  graph?: Record<string, unknown>;
  lease?: Record<string, unknown>;
  state?: Record<string, unknown> | string; // string = raw (malformed JSON)
  sessions?: Record<string, string>;
}

async function makeEpisode(root: string, id: string, files: EpFiles): Promise<string> {
  const dir = join(root, id);
  await mkdir(join(dir, "sessions"), { recursive: true });
  if (files.graph !== undefined) {
    await writeFile(join(dir, "graph.json"), JSON.stringify({ schema: GRAPH_SCHEMA_ID, episodeId: id, goal: "g", ...files.graph }));
  }
  if (files.lease !== undefined) await writeFile(join(dir, "host.lease"), JSON.stringify(files.lease));
  if (files.state !== undefined) {
    const raw = typeof files.state === "string" ? files.state : JSON.stringify({ schema: STATE_SCHEMA_ID, episodeId: id, ...files.state });
    await writeFile(join(dir, "state.json"), raw);
  }
  for (const [name, text] of Object.entries(files.sessions ?? {})) {
    await writeFile(join(dir, "sessions", `${name}.jsonl`), text);
  }
  return dir;
}

function msgEntry(id: string, role: string, message: Record<string, unknown>, timestamp?: number): string {
  return JSON.stringify({ type: "message", id, ...(timestamp !== undefined ? { timestamp } : {}), message });
}

// ── fleetArgOf ─────────────────────────────────────────────────────────

test("fleetArgOf: only /fleet lines parse; scope word or ''", () => {
  assert.equal(fleetArgOf("/fleet"), "");
  assert.equal(fleetArgOf("  /fleet  "), "");
  assert.equal(fleetArgOf("/fleet all"), "all");
  assert.equal(fleetArgOf("/fleet ep-1"), "ep-1");
  assert.equal(fleetArgOf("/fleet ep-1 "), "ep-1"); // trailing ws tolerated
  assert.equal(fleetArgOf("/fleet all extra"), null); // two words is not /fleet
  assert.equal(fleetArgOf("/fleetx"), null);
  assert.equal(fleetArgOf("/fl"), null);
  assert.equal(fleetArgOf("do the /fleet thing"), null);
});

// ── scanFleet: roots and scopes ────────────────────────────────────────

test("scanFleet: missing root is an honest empty scan, disclosed", async () => {
  const root = join(await freshDir(), "nope");
  const r = scanFleet(root, { now: () => T0 });
  assert.deepEqual(r.episodes, []);
  assert.equal(r.rootError, "no episodes directory");
  assert.equal(r.rollup.episodes, 0);
});

test("scanFleet: empty root, no error, no episodes", async () => {
  const root = await freshDir();
  const r = scanFleet(root, { now: () => T0 });
  assert.deepEqual(r.episodes, []);
  assert.equal(r.rootError, undefined);
});

test("scanFleet: live scope skips terminal episodes; all shows them; include forces the bound one", async () => {
  const root = await freshDir();
  await makeEpisode(root, "ep-live", {
    state: { tasks: { t1: { status: "running", pid: 4242 } } },
    sessions: { t1: msgEntry("a", "assistant", { role: "assistant", content: [] }, T0 - 1000) + "\n" },
  });
  await makeEpisode(root, "ep-done", {
    state: { tasks: { t9: { status: "done" } } },
    sessions: {
      t9:
        msgEntry("a", "assistant", { role: "assistant", content: [] }, T0 - 1000) + "\n" +
        JSON.stringify({ type: "runEnd", id: "r", timestamp: T0 - 500, runId: "run", reason: "complete" }) + "\n",
    },
  });

  const live = scanFleet(root, { now: () => T0 });
  assert.deepEqual(live.episodes.map((e) => e.episodeId), ["ep-live"]);

  const all = scanFleet(root, { scope: "all", now: () => T0 });
  assert.deepEqual(all.episodes.map((e) => e.episodeId), ["ep-done", "ep-live"]);

  const withBound = scanFleet(root, { include: ["ep-done"], now: () => T0 });
  assert.deepEqual(withBound.episodes.map((e) => e.episodeId), ["ep-done", "ep-live"]);

  // included-but-absent id still renders honestly (unstarted bound episode)
  const ghost = scanFleet(root, { include: ["ep-ghost"], now: () => T0 });
  const g = ghost.episodes.find((e) => e.episodeId === "ep-ghost");
  assert.ok(g !== undefined);
  assert.equal(g.stateNote, "no state.json");
});

test("scanFleet: single-episode scope drills down; unsafe id is an error row, never a throw", async () => {
  const root = await freshDir();
  await makeEpisode(root, "ep-1", { graph: { goal: "the goal" }, state: { tasks: {} } });
  const one = scanFleet(root, { scope: "ep-1", now: () => T0 });
  assert.deepEqual(one.episodes.map((e) => e.episodeId), ["ep-1"]);
  assert.equal(one.episodes[0]!.goal, "the goal");

  const evil = scanFleet(root, { scope: "../etc", now: () => T0 });
  assert.equal(evil.episodes.length, 1);
  assert.equal(evil.episodes[0]!.stateBound, false);
  assert.ok(evil.episodes[0]!.error?.includes("invalid episode id"));
});

// ── scanFleet: evidence, classification, probes ────────────────────────

test("scanFleet: toolCall with no result → tool; probe false overrides to dead (I3: undefined never coerces)", async () => {
  const root = await freshDir();
  const toolLine = msgEntry("m1", "assistant", {
    role: "assistant",
    content: [{ type: "toolCall", id: "call-1", name: "bash", arguments: {} }],
    usage: { input: 120, output: 34 },
  }, T0 - 2000);
  await makeEpisode(root, "ep-t", {
    state: { supervisorPid: 4242, tasks: { w1: { status: "running", pid: 4242 } } },
    sessions: { w1: toolLine + "\n" },
  });

  const alive = scanFleet(root, { scope: "ep-t", probe: () => true, now: () => T0 });
  const row = alive.episodes[0]!.tasks[0]!;
  assert.equal(row.state, "tool");
  assert.equal(row.detail, "bash");
  assert.equal(row.processRunning, true);
  assert.deepEqual(row.tokens, { input: 120, output: 34 });
  assert.equal(row.ageMs, 2000);
  assert.equal(row.stale, false);

  // Same evidence, process confirmed gone → engine says dead (process beats
  // pending tool calls in the §14.8 precedence — the view forwards the probe
  // result exactly, it does not re-derive).
  const gone = scanFleet(root, { scope: "ep-t", probe: () => false, now: () => T0 });
  assert.equal(gone.episodes[0]!.tasks[0]!.state, "dead");

  // Unprobeable pid → processRunning stays undefined in the row
  const unp = scanFleet(root, { scope: "ep-t", probe: () => undefined, now: () => T0 });
  assert.equal(unp.episodes[0]!.tasks[0]!.processRunning, undefined);
});

test("scanFleet: guardStop at the log tail → stopped with the guard reason", async () => {
  const root = await freshDir();
  await makeEpisode(root, "ep-s", {
    state: { tasks: { w1: { status: "paused" } } },
    sessions: {
      w1:
        msgEntry("m1", "assistant", { role: "assistant", content: [] }, T0 - 5000) + "\n" +
        JSON.stringify({ type: "guardStop", id: "g1", timestamp: T0 - 1000, reason: "loop-guard:repeat" }) + "\n",
    },
  });
  const r = scanFleet(root, { scope: "ep-s", now: () => T0 });
  const row = r.episodes[0]!.tasks[0]!;
  assert.equal(row.state, "stopped");
  assert.equal(row.detail, "loop-guard:repeat");
});

test("scanFleet: staleness on the fixed clock — old evidence flags stale", async () => {
  const root = await freshDir();
  await makeEpisode(root, "ep-old", {
    state: { tasks: { w1: { status: "running" } } },
    sessions: { w1: msgEntry("m1", "assistant", { role: "assistant", content: [] }, T0 - 400_000) + "\n" },
  });
  const r = scanFleet(root, { scope: "ep-old", now: () => T0 });
  const row = r.episodes[0]!.tasks[0]!;
  assert.equal(row.ageMs, 400_000);
  assert.equal(row.stale, true); // > DEFAULT_STALE_AFTER_MS (300s)
});

test("scanFleet: identity-checked state.json — a foreign doc never renders as this episode", async () => {
  const root = await freshDir();
  await makeEpisode(root, "ep-mine", {
    state: { schema: "someone-elses-cache", episodeId: "not-mine", tasks: { w1: { status: "running" } } },
  });
  const r = scanFleet(root, { scope: "ep-mine", now: () => T0 });
  const ep = r.episodes[0]!;
  assert.equal(ep.stateBound, false);
  assert.deepEqual(ep.tasks, []);
  assert.ok(ep.stateNote?.includes("foreign/corrupt"));

  await makeEpisode(root, "ep-bad", { state: "{ this is not json" });
  const r2 = scanFleet(root, { scope: "ep-bad", now: () => T0 });
  assert.ok(r2.episodes[0]!.stateNote?.includes("malformed"));
});

test("scanFleet: scaffolded episode (no state.json) still shows lease + goal", async () => {
  const root = await freshDir();
  await makeEpisode(root, "ep-new", { graph: { goal: "fresh" }, lease: { pid: 4242 } });
  const r = scanFleet(root, { scope: "ep-new", probe: () => true, now: () => T0 });
  const ep = r.episodes[0]!;
  assert.equal(ep.goal, "fresh");
  assert.equal(ep.leasePid, 4242);
  assert.equal(ep.leaseAlive, true);
  assert.equal(ep.stateNote, "no state.json");
});

test("scanFleet: duplicate entry ids fold once and disclose the dedup", async () => {
  const root = await freshDir();
  const dup = msgEntry("same-id", "assistant", { role: "assistant", content: [] }, T0 - 100);
  await makeEpisode(root, "ep-d", {
    state: { tasks: { w1: { status: "running" } } },
    sessions: { w1: dup + "\n" + dup + "\n" },
  });
  const r = scanFleet(root, { scope: "ep-d", now: () => T0 });
  const row = r.episodes[0]!.tasks[0]!;
  assert.equal(row.note, "deduped 1 duplicate entry");
});

test("scanFleet: empty session file → unknown with an honest note", async () => {
  const root = await freshDir();
  await makeEpisode(root, "ep-e", {
    state: { tasks: { w1: { status: "running" } } },
    sessions: { w1: "" },
  });
  const r = scanFleet(root, { scope: "ep-e", now: () => T0 });
  const row = r.episodes[0]!.tasks[0]!;
  assert.equal(row.state, "unknown");
  assert.equal(row.note, "no evidence (empty session)");
});

test("scanFleet: task list beyond the cap renders an honest truncation row", async () => {
  const root = await freshDir();
  const tasks: Record<string, unknown> = {};
  for (let i = 0; i < 65; i++) tasks[`t${String(i).padStart(3, "0")}`] = { status: "queued" };
  await makeEpisode(root, "ep-many", { state: { tasks } });
  const r = scanFleet(root, { scope: "ep-many", now: () => T0 });
  const ep = r.episodes[0]!;
  assert.equal(ep.tasks.length, 65); // 64 + the marker row
  const marker = ep.tasks[64]!;
  assert.equal(marker.taskId, "(truncated)");
  assert.equal(marker.truncated, true);
});

// ── renderFleet / fleetStatusText ──────────────────────────────────────

test("renderFleet: header, per-task rows, rollup footer; every row ≤79 chars", async () => {
  const root = await freshDir();
  await makeEpisode(root, "ep-r", {
    graph: { goal: "x".repeat(300) },
    state: { supervisorPid: 4242, tasks: { w1: { status: "running", pid: 4242 } } },
    sessions: { w1: msgEntry("m1", "assistant", { role: "assistant", content: [] }, T0 - 5000) + "\n" },
  });
  const r = scanFleet(root, { now: () => T0, probe: () => true });
  const lines = renderFleet(r);
  for (const l of lines) assert.ok(l.length <= 79, `row too long (${l.length}): ${l}`);
  assert.ok(lines[0]!.startsWith("fleet · ")); // (long tmp roots clip — header must never exceed 79)
  assert.ok(lines.some((l) => l.includes("w1") && l.includes("unknown")));
  assert.ok(lines.some((l) => l.includes("1 episodes · 1 tasks · 1 unknown · 0 stale")));

  // A short root keeps the scope annotation visible on the header.
  const short = renderFleet({ ...r, root: "/e" });
  assert.ok(short[0]!.includes("scope=live"));
});

test("renderFleet: empty live scope points at /fleet all", async () => {
  const root = await freshDir();
  const lines = renderFleet(scanFleet(root, { now: () => T0 }));
  assert.ok(lines.some((l) => l.includes("no live episodes") && l.includes("/fleet all")));
  assert.ok(lines.some((l) => l.includes("0 episodes · 0 tasks")));
});

test("renderFleet: root error is disclosed under the header", async () => {
  const missing = join(await freshDir(), "gone");
  const lines = renderFleet(scanFleet(missing, { now: () => T0 }));
  assert.ok(lines.some((l) => l.includes("no episodes directory")));
});

test("fleetStatusText: never throws — hostile roots come back as text", () => {
  const hostile = "\u0000not a path";
  const text = fleetStatusText(hostile, { now: () => T0 });
  assert.ok(typeof text === "string" && text.length > 0);
  // scanFleet itself never throws on a normal missing root either
  const missing = fleetStatusText(join(tmpdir(), "fleet-status-definitely-missing-xyz"), { now: () => T0 });
  assert.ok(missing.includes("no episodes directory"));
});
