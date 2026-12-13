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
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { writeLiveMarker } from "../src/fleet/tail.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GRAPH_SCHEMA_ID, STATE_SCHEMA_ID } from "../src/episode/journal.js";
import {
  defaultProbe,
  fleetStatusText,
  renderFleet,
  scanFleet,
  type FleetScanResult,
} from "../src/tui/fleet-status.js";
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
  assert.equal(marker.pseudo, true);
  assert.equal(ep.tasksTruncated, true);
  assert.equal(ep.taskCount, 65);
});

// ── cycle-1 audit regressions (docs/23 §3–4 audit findings) ───────────

test("defaultProbe: invalid pids are UNOBSERVED (undefined), never confirmed-gone", () => {
  // kill(2**32, 0) throws ERR_INVALID_ARG_TYPE — a probe FAILURE must
  // never read as ESRCH (confirmed death, §14.8 I3).
  assert.equal(defaultProbe(2 ** 32), undefined);
  assert.equal(defaultProbe(-1), undefined);
  assert.equal(defaultProbe(1.5), undefined);
  assert.equal(defaultProbe(0), undefined);
  assert.equal(defaultProbe(Number.NaN), undefined);
  // A real, certainly-dead pid (above any live pid_max in practice is NOT
  // guaranteed gone — only ESRCH proves it) — assert only that the probe
  // never claims an invalid pid is dead; a live pid probes alive.
  assert.equal(defaultProbe(process.pid), true);
});

test("scanFleet: absolute session hint OUTSIDE the episode dir is refused (no escape)", async () => {
  const root = await freshDir();
  const outside = join(root, "planted.jsonl");
  const planted =
    msgEntry("m1", "assistant", {
      role: "assistant",
      content: [{ type: "toolCall", id: "c1", name: "bash", arguments: {} }],
      usage: { input: 999, output: 888 },
    }, T0 - 1000) + "\n";
  await writeFile(outside, planted);
  await makeEpisode(root, "ep-hint", {
    state: { tasks: { w1: { status: "running", pid: 4242, session: outside } } },
  });
  const r = scanFleet(root, { scope: "ep-hint", probe: () => true, now: () => T0 });
  const row = r.episodes[0]!.tasks[0]!;
  assert.deepEqual(row.tokens, { input: -1, output: -1 }); // planted evidence NOT folded
  assert.notEqual(row.state, "tool");
  assert.equal(row.note, "session hint outside episode dir (refused)"); // exact note pinned: refusal ONLY on a real escape
});

test("scanFleet: absolute session hint INSIDE the episode dir still resolves (confined)", async () => {
  const root = await freshDir();
  const dir = join(root, "ep-in");
  await makeEpisode(root, "ep-in", {
    state: { tasks: { w1: { status: "running", pid: 4242, session: join(dir, "sessions", "w1.jsonl") } } },
    sessions: {
      w1: msgEntry("m1", "assistant", {
        role: "assistant",
        content: [{ type: "toolCall", id: "c1", name: "bash", arguments: {} }],
        usage: { input: 10, output: 5 },
      }, T0 - 1000) + "\n",
    },
  });
  const r = scanFleet(root, { scope: "ep-in", probe: () => true, now: () => T0 });
  const row = r.episodes[0]!.tasks[0]!;
  assert.equal(row.state, "tool");
  assert.deepEqual(row.tokens, { input: 10, output: 5 });
});

// ── cycle-2 audit regressions (relative/default confinement + taskId) ──

/** Planted out-of-episode evidence: a toolCall with distinctive tokens. */
function plantedToolEntry(input: number, output: number): string {
  return msgEntry("m1", "assistant", {
    role: "assistant",
    content: [{ type: "toolCall", id: "c1", name: "bash", arguments: {} }],
    usage: { input, output },
  }, T0 - 1000) + "\n";
}

test("scanFleet: relative session hint escaping via symlink is refused (no escape)", async () => {
  const root = await freshDir();
  const outside = join(root, "planted-rel.jsonl");
  await writeFile(outside, plantedToolEntry(999, 888));
  await makeEpisode(root, "ep-rel", {
    state: { tasks: { w1: { status: "running", pid: 4242, session: "sessions/link.jsonl" } } },
  });
  await symlink(outside, join(root, "ep-rel", "sessions", "link.jsonl"));
  const r = scanFleet(root, { scope: "ep-rel", probe: () => true, now: () => T0 });
  const row = r.episodes[0]!.tasks[0]!;
  assert.deepEqual(row.tokens, { input: -1, output: -1 }); // planted evidence NOT folded
  assert.notEqual(row.state, "tool");
  assert.equal(row.note, "session hint outside episode dir (refused)"); // exact note pinned: refusal ONLY on a real escape
});

test("scanFleet: safe-id session hint escaping via symlink is refused (no escape)", async () => {
  const root = await freshDir();
  const outside = join(root, "planted-safe.jsonl");
  await writeFile(outside, plantedToolEntry(999, 888));
  await makeEpisode(root, "ep-safeid", {
    state: { tasks: { w1: { status: "running", pid: 4242, session: "link" } } },
  });
  await symlink(outside, join(root, "ep-safeid", "sessions", "link.jsonl"));
  const r = scanFleet(root, { scope: "ep-safeid", probe: () => true, now: () => T0 });
  const row = r.episodes[0]!.tasks[0]!;
  assert.deepEqual(row.tokens, { input: -1, output: -1 });
  assert.notEqual(row.state, "tool");
  assert.equal(row.note, "session hint outside episode dir (refused)"); // exact note pinned: refusal ONLY on a real escape
});

test("scanFleet: default session path escaping via file symlink is refused (no escape)", async () => {
  const root = await freshDir();
  const outside = join(root, "planted-def.jsonl");
  await writeFile(outside, plantedToolEntry(999, 888));
  await makeEpisode(root, "ep-def", {
    state: { tasks: { w1: { status: "running", pid: 4242 } } }, // no hint
  });
  await symlink(outside, join(root, "ep-def", "sessions", "w1.jsonl"));
  const r = scanFleet(root, { scope: "ep-def", probe: () => true, now: () => T0 });
  const row = r.episodes[0]!.tasks[0]!;
  assert.deepEqual(row.tokens, { input: -1, output: -1 });
  assert.notEqual(row.state, "tool");
  assert.equal(row.note, "session hint outside episode dir (refused)"); // exact note pinned: refusal ONLY on a real escape
});

test("scanFleet: default session path escaping via sessions/ dir symlink is refused (no escape)", async () => {
  const root = await freshDir();
  const outsideDir = join(root, "outside-dir");
  await mkdir(outsideDir, { recursive: true });
  await writeFile(join(outsideDir, "w1.jsonl"), plantedToolEntry(321, 888));
  const dir = join(root, "ep-dirlink");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "state.json"), JSON.stringify({
    schema: STATE_SCHEMA_ID, episodeId: "ep-dirlink",
    tasks: { w1: { status: "running", pid: 4242 } },
  }));
  await symlink(outsideDir, join(dir, "sessions"));
  const r = scanFleet(root, { scope: "ep-dirlink", probe: () => true, now: () => T0 });
  const row = r.episodes[0]!.tasks[0]!;
  assert.deepEqual(row.tokens, { input: -1, output: -1 });
  assert.notEqual(row.state, "tool");
  assert.equal(row.note, "session hint outside episode dir (refused)"); // exact note pinned: refusal ONLY on a real escape
});

test("scanFleet: inside-symlink session still reads (confinement is not a ban)", async () => {
  const root = await freshDir();
  await makeEpisode(root, "ep-inside", {
    state: { tasks: { w1: { status: "running", pid: 4242 } } },
    sessions: { "real-w1": plantedToolEntry(10, 5) },
  });
  await symlink(join(root, "ep-inside", "sessions", "real-w1.jsonl"), join(root, "ep-inside", "sessions", "w1.jsonl"));
  const r = scanFleet(root, { scope: "ep-inside", probe: () => true, now: () => T0 });
  const row = r.episodes[0]!.tasks[0]!;
  assert.equal(row.state, "tool");
  assert.deepEqual(row.tokens, { input: 10, output: 5 });
});

// Cycle-3 audit: confinement is TRI-STATE — plain ABSENCE (the common
// not-yet-started case) is not a hostile escape and must never render
// the "(refused)" note; only a REAL candidate resolving outside the
// episode dir does. These pin the absent-default note (no test asserted
// either note string before) alongside the exact-equality refused pins.

test("scanFleet: absent default session file is the honest absent note, NOT a refusal", async () => {
  const root = await freshDir();
  await makeEpisode(root, "ep-abs", {
    state: { tasks: { w1: { status: "queued" } } }, // sessions/w1.jsonl simply absent
  });
  const r = scanFleet(root, { scope: "ep-abs", probe: () => false, now: () => T0 });
  const row = r.episodes[0]!.tasks[0]!;
  assert.equal(row.note, "no session file (unreadable or absent)");
  assert.ok(!row.note.includes("outside episode dir"), `must not signal a hostile hint: ${row.note}`);
  assert.equal(row.state, "unknown");
  assert.deepEqual(row.tokens, { input: -1, output: -1 });
});

test("scanFleet: relative hint to a missing file is absent, not an escape refusal", async () => {
  const root = await freshDir();
  await makeEpisode(root, "ep-absrel", {
    state: { tasks: { w1: { status: "running", pid: 4242, session: "sessions/never-started.jsonl" } } },
  });
  const r = scanFleet(root, { scope: "ep-absrel", probe: () => true, now: () => T0 });
  const row = r.episodes[0]!.tasks[0]!;
  assert.equal(row.note, "no session file (unreadable or absent)");
});

test("scanFleet: absolute hint to a missing inside-episode file is absent, not refused", async () => {
  const root = await freshDir();
  await makeEpisode(root, "ep-absabs", {
    state: { tasks: { w1: { status: "running", pid: 4242, session: join(root, "ep-absabs", "sessions", "gone.jsonl") } } },
  });
  const r = scanFleet(root, { scope: "ep-absabs", probe: () => true, now: () => T0 });
  const row = r.episodes[0]!.tasks[0]!;
  assert.equal(row.note, "no session file (unreadable or absent)");
});

test("scanFleet: absolute hint to a missing outside file is absent too (nothing escaped)", async () => {
  const root = await freshDir();
  await makeEpisode(root, "ep-absout", {
    state: { tasks: { w1: { status: "running", pid: 4242, session: join(root, "never-existed.jsonl") } } },
  });
  const r = scanFleet(root, { scope: "ep-absout", probe: () => true, now: () => T0 });
  const row = r.episodes[0]!.tasks[0]!;
  // An absent candidate resolves to NOTHING outside the episode dir —
  // honesty keeps the absent note; "(refused)" is reserved for a real
  // path that resolved outside (see the symlink-refusal tests).
  assert.equal(row.note, "no session file (unreadable or absent)");
  assert.deepEqual(row.tokens, { input: -1, output: -1 });
});

test("scanFleet: traversing hostile taskId keys never open a path outside (no escape)", async () => {
  const root = await freshDir();
  // The old join(epDir,"sessions","../plantedT.jsonl") landed at
  // <epDir>/plantedT.jsonl — mirror the auditor's exact probe spots.
  await writeFile(join(root, "plantedT.jsonl"), plantedToolEntry(777, 888));
  await mkdir(join(root, "ep-evil"), { recursive: true });
  await writeFile(join(root, "ep-evil", "plantedT.jsonl"), plantedToolEntry(777, 888));
  // ../../plantedT2 relative to sessions/ = <root>/plantedT2.jsonl;
  // relative to the episode dir (the old join) it is outside too.
  await writeFile(join(root, "plantedT2.jsonl"), plantedToolEntry(778, 888));
  await makeEpisode(root, "ep-evil", {
    state: { tasks: { "../plantedT": { status: "running", pid: 4242 }, "../../plantedT2": { status: "running", pid: 4242 } } },
  });
  const r = scanFleet(root, { scope: "ep-evil", probe: () => true, now: () => T0 });
  const rows = r.episodes[0]!.tasks;
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.deepEqual(row.tokens, { input: -1, output: -1 }); // sibling evidence NOT folded as this task's
    assert.notEqual(row.state, "tool");
    assert.equal(row.note, "session hint outside episode dir (refused)"); // exact note pinned: refusal ONLY on a real escape
  }
});

test("scanFleet: episode listing order is deterministic (sorted, not opendir order)", async () => {
  const root = await freshDir();
  // Create in non-alphabetical order; opendir order on most filesystems
  // tracks creation order, so an unsorted listing would leak it.
  for (const id of ["ep-bbb", "ep-aaa", "ep-ccc"]) {
    await makeEpisode(root, id, { state: { tasks: { t1: { status: "done" } } } });
  }
  const r = scanFleet(root, { scope: "all", now: () => T0 });
  assert.deepEqual(r.episodes.map((e) => e.episodeId), ["ep-aaa", "ep-bbb", "ep-ccc"]);
});

test("scanFleet: symlinked episode dir is listed in scope=all and bound by scanEpisode gates", async () => {
  const root = await freshDir();
  await makeEpisode(root, "ep-real", {
    state: { tasks: { w1: { status: "running", pid: 4242 } } },
    sessions: { w1: plantedToolEntry(10, 5) },
  });
  await symlink(join(root, "ep-real"), join(root, "ep-linkdir"));
  const r = scanFleet(root, { scope: "all", probe: () => true, now: () => T0 });
  const ids = r.episodes.map((e) => e.episodeId);
  assert.ok(ids.includes("ep-linkdir"), `ids: ${ids.join(",")}`);
  // scanEpisode's identity gate judges the target: state.json under
  // ep-linkdir names ep-real, so the row is honestly unbound (foreign),
  // never silently dropped and never misattributed.
  const link = r.episodes.find((e) => e.episodeId === "ep-linkdir")!;
  assert.equal(link.stateBound, false);
  assert.ok(link.stateNote?.includes("foreign"), `stateNote: ${link.stateNote}`);
});

test("scanFleet: files under the root are NOT episodes (dirs only)", async () => {
  const root = await freshDir();
  await writeFile(join(root, "stray.ts"), "export const x = 1;\n");
  await writeFile(join(root, "notes.md"), "# hi\n");
  await makeEpisode(root, "ep-real", { state: { tasks: {} } });
  const r = scanFleet(root, { scope: "all", now: () => T0 });
  assert.deepEqual(r.episodes.map((e) => e.episodeId), ["ep-real"]);
  assert.equal(r.rollup.episodes, 1);
});

test("scanFleet: episode listing cap discloses in the EMPTY live path too", async () => {
  const root = await freshDir();
  // 65 terminal episodes (dirs) — live set is empty but the scan is capped.
  for (let i = 0; i < 65; i++) {
    await makeEpisode(root, `ep${String(i).padStart(3, "0")}`, { state: { tasks: { t1: { status: "done" } } } });
  }
  const r = scanFleet(root, { now: () => T0 });
  assert.equal(r.capped, true);
  assert.deepEqual(r.episodes, []);
  const lines = renderFleet(r);
  assert.ok(lines.some((l) => l.includes("capped") || l.includes("truncated")), lines.join("\n"));
  assert.ok(lines.some((l) => l.includes("no live episodes") && l.includes("truncated")), lines.join("\n"));
});

test("scanFleet: task cap changes neither live membership nor rollup totals", async () => {
  const root = await freshDir();
  const tasks: Record<string, unknown> = {};
  for (let i = 0; i < 64; i++) tasks[`t${String(i).padStart(3, "0")}`] = { status: "done" };
  tasks["t064"] = { status: "running" }; // sorts AFTER the cap slice
  await makeEpisode(root, "ep-cap", { state: { tasks } });
  const live = scanFleet(root, { now: () => T0 });
  assert.deepEqual(live.episodes.map((e) => e.episodeId), ["ep-cap"]); // live via t064
  const ep = live.episodes[0]!;
  assert.equal(ep.hasLiveTask, true);
  assert.equal(ep.tasksTruncated, true);
  // The pseudo marker is never counted as a task (or an unknown).
  assert.equal(live.rollup.tasks, 64);
  assert.equal(live.rollup.unknown, 64); // the 64 rendered done rows, not +1 marker
});

test("renderFleet: rows sort stalest-first (id tie-break) and show classifiedFrom", async () => {
  const root = await freshDir();
  await makeEpisode(root, "ep-sort", {
    state: { tasks: { fresh: { status: "running" }, stale1: { status: "running" }, stale2: { status: "running" } } },
    sessions: {
      fresh: msgEntry("m1", "assistant", { role: "assistant", content: [] }, T0 - 1000) + "\n",
      stale1: msgEntry("m1", "assistant", { role: "assistant", content: [] }, T0 - 500_000) + "\n",
      stale2: msgEntry("m1", "assistant", { role: "assistant", content: [] }, T0 - 900_000) + "\n",
    },
  });
  const r = scanFleet(root, { scope: "ep-sort", now: () => T0 });
  const lines = renderFleet(r);
  const taskLines = lines.filter((l) => /^\s+(fresh|stale1|stale2)\b/.test(l));
  assert.ok(taskLines.length >= 3, lines.join("\n"));
  assert.ok(taskLines[0]!.includes("stale2"), lines.join("\n")); // stalest first
  assert.ok(taskLines[1]!.includes("stale1"), lines.join("\n"));
  assert.ok(taskLines[2]!.includes("fresh"), lines.join("\n"));
  // The WHY (§3.5 classifiedFrom) is displayed, sanitized.
  assert.ok(lines.some((l) => l.includes("from=") && l.includes("no distinguishing evidence")), lines.join("\n"));
});

test("fleetStatusText: hostile clock error is single-line sanitized (no raw newline/ANSI)", () => {
  const text = fleetStatusText("x", {
    now() {
      throw new Error("a\nb\u001b[31mRED");
    },
  });
  assert.ok(!text.includes("\n"), JSON.stringify(text)); // fallback is ONE line
  assert.ok(!text.includes("\u001b"), JSON.stringify(text));
  assert.ok(text.includes("cannot read root"));
  // Non-Error throws are handled safely too.
  const text2 = fleetStatusText("y", {
    now() {
      throw "plain string\nwith newline";
    },
  });
  assert.ok(!text2.includes("\n"), JSON.stringify(text2));
});

test("scanFleet: warned state surfaces via the engine (same_error_warn)", async () => {
  const root = await freshDir();
  await makeEpisode(root, "ep-warn", {
    state: { tasks: { w1: { status: "running" } } },
    sessions: {
      w1:
        JSON.stringify({ type: "message", id: "m1", timestamp: T0 - 2000, message: { role: "toolResult", toolCallId: "c1", toolName: "bash", isError: true, content: [], details: { sameErrorWarn: true } } }) + "\n",
    },
  });
  const r = scanFleet(root, { scope: "ep-warn", now: () => T0 });
  const row = r.episodes[0]!.tasks[0]!;
  assert.equal(row.state, "warned");
  assert.ok(row.detail.includes("same_error_warn"), row.detail);
  assert.ok(row.classifiedFrom.includes("warn"), row.classifiedFrom);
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

// ---------------------------------------------------------------------------
// Phase C-lite (docs/23 §6): live-marker ephemeral flags in the /fleet reader
// ---------------------------------------------------------------------------

/** Post-toolResult residue session text (assistant toolCall + its result):
 *  persisted evidence alone classifies `unknown`. */
const POST_TOOL_RESULT_SESSION =
  msgEntry("a1", "toolResult", {
    role: "assistant",
    model: "m",
    content: [{ type: "toolCall", id: "c1", name: "bash", arguments: {} }],
    stopReason: "toolUse",
  }) +
  "\n" +
  msgEntry("r1", "toolResult", {
    role: "toolResult",
    toolCallId: "c1",
    toolName: "bash",
    content: [{ type: "text", text: "output" }],
    isError: false,
  }) +
  "\n";

function stateRow(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: STATE_SCHEMA_ID,
    episodeId: "ep-m",
    tasks: { "task-1": { status: "running", pid: 424242, session: "task-1", modelsTried: ["m"], ...extra } },
  };
}

test("Phase C-lite /fleet: post-toolResult + fresh thinking marker ⇒ thinking (fromLiveMarker)", async () => {
  const root = await freshDir();
  const dir = await makeEpisode(root, "ep-m", { state: stateRow(), sessions: { "task-1": POST_TOOL_RESULT_SESSION } });
  await mkdir(join(dir, "live"), { recursive: true });
  await writeLiveMarker(join(dir, "live"), { workerId: "task-1", pid: 424242, commandFingerprint: "", startedAt: T0 - 1000, phase: "thinking" }, T0 - 1000);

  // Probe says the pid is unobservable (undefined) — the marker supplies liveness.
  const res = scanFleet(root, { scope: "ep-m", now: () => T0, probe: () => undefined });
  const row = res.episodes[0]!.tasks[0]!;
  assert.equal(row.state, "thinking", "the fresh marker lifts the residue");
  assert.equal(row.classifiedFrom, "ephemeral open LLM stream");
  assert.equal(row.fromLiveMarker, true);
  assert.equal(row.processRunning, true, "a fresh marker is positive liveness evidence");

  const text = fleetStatusText(root, { scope: "ep-m", now: () => T0, probe: () => undefined });
  assert.ok(text.includes("thinking"), "the row renders thinking");
});

test("Phase C-lite /fleet: same residue + stale or absent marker ⇒ unknown (I3 preserved)", async () => {
  const root = await freshDir();
  const dir = await makeEpisode(root, "ep-m", { state: stateRow(), sessions: { "task-1": POST_TOOL_RESULT_SESSION } });
  await mkdir(join(dir, "live"), { recursive: true });
  // Heartbeat 2 min before the scan clock: stale ⇒ contributes nothing.
  await writeLiveMarker(join(dir, "live"), { workerId: "task-1", pid: 424242, commandFingerprint: "", startedAt: T0 - 121_000, phase: "thinking" }, T0 - 120_000);

  const stale = scanFleet(root, { scope: "ep-m", now: () => T0, probe: () => undefined });
  const srow = stale.episodes[0]!.tasks[0]!;
  assert.equal(srow.state, "unknown", "stale marker ⇒ honest unknown");
  assert.equal(srow.fromLiveMarker, undefined);
  assert.equal(srow.processRunning, undefined, "a stale marker asserts no liveness");

  // Absent marker: identical to pre-Phase-C behavior.
  const root2 = await freshDir();
  await makeEpisode(root2, "ep-m", { state: stateRow(), sessions: { "task-1": POST_TOOL_RESULT_SESSION } });
  const absent = scanFleet(root2, { scope: "ep-m", now: () => T0, probe: () => undefined });
  const arow = absent.episodes[0]!.tasks[0]!;
  assert.equal(arow.state, "unknown");
  assert.equal(arow.fromLiveMarker, undefined);
});

test("Phase C-lite /fleet: fresh tool/await-approval markers lift to tool/await-approval", async () => {
  const root = await freshDir();
  const dir = await makeEpisode(root, "ep-m", { state: stateRow(), sessions: { "task-1": POST_TOOL_RESULT_SESSION } });
  await mkdir(join(dir, "live"), { recursive: true });
  await writeLiveMarker(join(dir, "live"), { workerId: "task-1", pid: 424242, commandFingerprint: "", startedAt: T0 - 1000, phase: "tool", toolName: "bash" }, T0 - 1000);
  const tool = scanFleet(root, { scope: "ep-m", now: () => T0, probe: () => true });
  assert.equal(tool.episodes[0]!.tasks[0]!.state, "tool");
  assert.equal(tool.episodes[0]!.tasks[0]!.detail, "bash");

  await writeLiveMarker(join(dir, "live"), { workerId: "task-1", pid: 424242, commandFingerprint: "", startedAt: T0 - 1000, phase: "await-approval", toolName: "bash" }, T0 - 1000);
  const appr = scanFleet(root, { scope: "ep-m", now: () => T0, probe: () => true });
  assert.equal(appr.episodes[0]!.tasks[0]!.state, "await-approval");
});

test("Phase C-lite /fleet: the probe outranks the marker (confirmed-gone pid still dead)", async () => {
  const root = await freshDir();
  const dir = await makeEpisode(root, "ep-m", { state: stateRow(), sessions: { "task-1": POST_TOOL_RESULT_SESSION } });
  await mkdir(join(dir, "live"), { recursive: true });
  await writeLiveMarker(join(dir, "live"), { workerId: "task-1", pid: 424242, commandFingerprint: "", startedAt: T0 - 1000, phase: "thinking" }, T0 - 1000);
  const res = scanFleet(root, { scope: "ep-m", now: () => T0, probe: () => false });
  const row = res.episodes[0]!.tasks[0]!;
  assert.equal(row.state, "dead", "positive ESRCH outranks a self-report (dead needs confirmation; a marker cannot resurrect)");
  assert.equal(row.processRunning, false);
});

test("Phase C-lite /fleet: corrupt/foreign markers degrade to absence, never a row error", async () => {
  const root = await freshDir();
  const dir = await makeEpisode(root, "ep-m", { state: stateRow(), sessions: { "task-1": POST_TOOL_RESULT_SESSION } });
  await mkdir(join(dir, "live"), { recursive: true });

  // Foreign schema.
  await writeFile(join(dir, "live", "task-1.live.json"), JSON.stringify({ schema: "evil/v9", workerId: "task-1", pid: 1, heartbeatTs: T0, phase: "thinking" }));
  const foreign = scanFleet(root, { scope: "ep-m", now: () => T0, probe: () => undefined });
  assert.equal(foreign.episodes[0]!.tasks[0]!.state, "unknown");

  // Identity mismatch (another worker's marker).
  await writeFile(join(dir, "live", "task-1.live.json"), JSON.stringify({ schema: "tre.live.v1", workerId: "other", pid: 1, heartbeatTs: T0, phase: "thinking" }));
  const mismatched = scanFleet(root, { scope: "ep-m", now: () => T0, probe: () => undefined });
  assert.equal(mismatched.episodes[0]!.tasks[0]!.state, "unknown", "a foreign worker's marker never classifies this task");

  // Garbage bytes.
  await writeFile(join(dir, "live", "task-1.live.json"), "{not json");
  const garbage = scanFleet(root, { scope: "ep-m", now: () => T0, probe: () => undefined });
  assert.equal(garbage.episodes[0]!.tasks[0]!.state, "unknown");

  // A symlink escaping the episode dir is confined out (reads as absent).
  const outside = join(await freshDir(), "outside.json");
  await writeFile(outside, JSON.stringify({ schema: "tre.live.v1", workerId: "task-1", pid: 1, heartbeatTs: T0, phase: "thinking" }));
  await rm(join(dir, "live", "task-1.live.json"));
  await symlink(outside, join(dir, "live", "task-1.live.json"));
  const escaped = scanFleet(root, { scope: "ep-m", now: () => T0, probe: () => undefined });
  assert.equal(escaped.episodes[0]!.tasks[0]!.state, "unknown", "an escaping live/ symlink is refused (confinement)");
});

test("Phase C-lite /fleet: legacy phaseless fresh marker asserts liveness only (no phase lift)", async () => {
  const root = await freshDir();
  const dir = await makeEpisode(root, "ep-m", { state: stateRow(), sessions: { "task-1": POST_TOOL_RESULT_SESSION } });
  await mkdir(join(dir, "live"), { recursive: true });
  await writeLiveMarker(join(dir, "live"), { workerId: "task-1", pid: 424242, commandFingerprint: "", startedAt: T0 - 1000 }, T0 - 1000);
  const res = scanFleet(root, { scope: "ep-m", now: () => T0, probe: () => undefined });
  const row = res.episodes[0]!.tasks[0]!;
  assert.equal(row.state, "unknown", "liveness alone invents no phase (I3)");
  assert.equal(row.processRunning, true, "but the fresh heartbeat is positive liveness");
  assert.equal(row.fromLiveMarker, undefined);
});

test("fleetStatusText: never throws — hostile roots come back as text", () => {
  const hostile = "\u0000not a path";
  const text = fleetStatusText(hostile, { now: () => T0 });
  assert.ok(typeof text === "string" && text.length > 0);
  // scanFleet itself never throws on a normal missing root either
  const missing = fleetStatusText(join(tmpdir(), "fleet-status-definitely-missing-xyz"), { now: () => T0 });
  assert.ok(missing.includes("no episodes directory"));
});
