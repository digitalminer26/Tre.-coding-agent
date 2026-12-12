/**
 * Step D — episode control core (src/tui/episode-control.ts):
 * launch spec, parse, lifecycle (launch/double-refuse/stop-marker/
 * reap escalation), bounded follow ring. Fake child — no real
 * supervisor spawned.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import {
  EpisodeController, episodeLaunchSpec, episodeLaunchRefusal, parseEpisodeControl,
  type EpisodeChildHandle, type EpisodeLaunchSpec,
} from "../src/tui/episode-control.js";
import { episodeDir } from "../src/episode/journal.js";

class FakeChild extends EventEmitter {
  readonly pid = 4242;
  stderr = new EventEmitter();
  kills: string[] = [];
  exitOnTerm = false;
  kill(signal: string): void {
    this.kills.push(signal);
    if (signal === "SIGKILL" || (signal === "SIGTERM" && this.exitOnTerm)) {
      queueMicrotask(() => this.emit("exit", 0, null));
    }
  }
  emitExit(code: number | null = 0, signal: string | null = null): void { this.emit("exit", code, signal); }
  say(text: string): void { this.stderr.emit("data", Buffer.from(text, "utf8")); }
}

const spec = (): EpisodeLaunchSpec => ({ command: "node", args: ["/x/activate.js", "--graph", "g.json", "--task", "t1"], detached: false });

test("stepD-spec+parse: launch spec argv (no shell), parse shapes", () => {
  const s = episodeLaunchSpec("/usr/bin/node", "/repo/dist/src/host/activate.js", "/w/graph.json", "t1", "/eps");
  assert.equal(s.command, "/usr/bin/node");
  assert.deepEqual(s.args, ["/repo/dist/src/host/activate.js", "--graph", "/w/graph.json", "--task", "t1", "--episodes-root", "/eps"]);
  const noRoot = episodeLaunchSpec("/usr/bin/node", "/a.js", "g", "t", undefined);
  assert.deepEqual(noRoot.args, ["/a.js", "--graph", "g", "--task", "t"]);
  assert.deepEqual(parseEpisodeControl("/episode launch g.json t1"), { kind: "launch", graphPath: "g.json", taskId: "t1" });
  assert.deepEqual(parseEpisodeControl("  /episode stop  "), { kind: "stop" });
  assert.equal(parseEpisodeControl("/episode"), null, "bare /episode is status, not control");
  assert.equal(parseEpisodeControl("/episode launch only-one"), null);
  assert.equal(parseEpisodeControl("/episode launch a b c"), null);
  assert.equal(parseEpisodeControl("/quit"), null);
  // disc1 M3: detached is pinned false in the spec (mutant-killer)
  assert.equal(s.detached, false);
  assert.equal(episodeLaunchSpec("n", "/a.js", "g", "t", undefined).detached, false);
  // disc1 m4: malformed launch attempts get refusal feedback
  assert.match(episodeLaunchRefusal("/episode launch only-one") ?? "", /launch refused/);
  assert.match(episodeLaunchRefusal("/episode launch a b c") ?? "", /launch refused/);
  assert.equal(episodeLaunchRefusal("/episode launch a b"), null, "well-formed launch is not a refusal");
  assert.equal(episodeLaunchRefusal("/episode"), null);
  assert.equal(episodeLaunchRefusal("/episode stop"), null);
});

test("stepD-lifecycle: launch, double-launch refused, exit observed, relaunch after exit", async () => {
  const child = new FakeChild();
  const states: string[] = [];
  const c = new EpisodeController({
    spawnChild: () => child as unknown as EpisodeChildHandle,
    onState: (s) => states.push(s.kind),
  });
  assert.equal(c.snapshot.kind, "idle");
  assert.deepEqual(c.launch(spec()), { ok: true });
  assert.deepEqual(c.snapshot, { kind: "running", pid: 4242 });
  const again = c.launch(spec());
  assert.equal(again.ok, false);
  assert.match(again.ok === false ? again.reason : "", /already running/);
  child.emitExit(3, null);
  assert.deepEqual(c.snapshot, { kind: "exited", code: 3, signal: null });
  // relaunch after exit is allowed
  assert.deepEqual(c.launch(spec()), { ok: true });
  child.emitExit(0, null);
  await c.reap();
});

test("stepD-disc1-guards: spawn-throw refused typed; launch-while-stopping refused; reap-false on never-exits", async () => {
  const boom = new EpisodeController({
    spawnChild: () => { throw new Error("spawn boom"); },
  });
  const refused = boom.launch(spec());
  assert.equal(refused.ok, false);
  assert.match(refused.ok === false ? refused.reason : "", /failed to spawn/);
  assert.equal(boom.snapshot.kind, "idle", "failed spawn leaves controller idle");
  // launch while stopping refused
  const child = new FakeChild();
  const c = new EpisodeController({ spawnChild: () => child as unknown as EpisodeChildHandle });
  c.launch(spec());
  const root = mkdtempSync(join(tmpdir(), "tre-stepd-g-"));
  try {
    mkdirSync(episodeDir(root, "ep-1"), { recursive: true });
    assert.equal(c.requestStop(root, "ep-1"), true);
    const during = c.launch(spec());
    assert.equal(during.ok, false);
    assert.match(during.ok === false ? during.reason : "", /stopping/);
    child.emitExit(0, null);
  } finally { rmSync(root, { recursive: true, force: true }); }
  // reap-false: child that NEVER exits even on SIGKILL
  class Stubborn extends FakeChild { override kill(_s: string): void { this.kills.push(_s); } }
  const stubborn = new Stubborn();
  const c2 = new EpisodeController({ spawnChild: () => stubborn as unknown as EpisodeChildHandle, graceMs: 20 });
  c2.launch(spec());
  assert.equal(await c2.reap(), false, "unproven reap returns false (never resolves early-true)");
  assert.deepEqual(stubborn.kills, ["SIGTERM", "SIGKILL"]);
});

test("stepD-disc2: real spawn follow (stderr piped — production wiring), graceful reap window, stale clear", async () => {
  // Real default spawn: node writes to stderr; follow must receive
  // it (disc2 M1 mutant was stdio stderr=ignore with fake-only pins).
  const lines: string[] = [];
  const c = new EpisodeController({ onLogLine: (l) => lines.push(l), graceMs: 2000, stopGraceMs: 2000 });
  const res = c.launch({
    command: process.execPath,
    args: ["-e", "process.stderr.write('hello-follow\\n'); setTimeout(() => process.exit(0), 4000);"],
    detached: false,
  });
  assert.deepEqual(res, { ok: true });
  const started = Date.now();
  while (lines.length === 0 && Date.now() - started < 3000) {
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.deepEqual(lines, ["hello-follow"], "real stderr reached the follow ring");
  assert.equal(await c.reap(), true, "reap terminates the real child");
});

test("stepD-disc2-grace: stopping child that exits itself within the window gets NO signal", async () => {
  const root = mkdtempSync(join(tmpdir(), "tre-stepd-grace-"));
  try {
    mkdirSync(episodeDir(root, "ep-1"), { recursive: true });
    const child = new FakeChild();
    const c = new EpisodeController({ spawnChild: () => child as unknown as EpisodeChildHandle, graceMs: 30, stopGraceMs: 2000 });
    c.launch(spec());
    assert.equal(c.requestStop(root, "ep-1"), true);
    // supervisor shuts itself down gracefully after 100ms
    setTimeout(() => child.emitExit(0, null), 100);
    assert.equal(await c.reap(), true);
    assert.deepEqual(child.kills, [], "graceful window: no SIGTERM sent to a self-stopping supervisor");
    // stale surfaces cleared on next launch preparation
    assert.equal(c.clearStaleStopMarker(root, "ep-1"), true);
    assert.equal(existsSync(join(episodeDir(root, "ep-1"), "shutdown")), false);
    assert.equal(readFileSync(join(episodeDir(root, "ep-1"), "steer.jsonl"), "utf8"), "", "stale steer stop line truncated (disc2 M4)");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("stepD-disc4-helpers: readGraphEpisodeId bounded+typed; prepareLaunch ordering", async () => {
  const { readGraphEpisodeId, prepareLaunch } = await import("../src/tui/episode-control.js");
  const root = mkdtempSync(join(tmpdir(), "tre-stepd-rg-"));
  try {
    writeFileSync(join(root, "g.json"), JSON.stringify({ episodeId: "ep-7" }));
    assert.equal(readGraphEpisodeId(join(root, "g.json")), "ep-7");
    writeFileSync(join(root, "bad.json"), JSON.stringify({ episodeId: 42 }));
    assert.equal(readGraphEpisodeId(join(root, "bad.json")), null);
    assert.equal(readGraphEpisodeId(join(root, "missing.json")), null);
    // special file refuses promptly (never hangs)
    const { symlinkSync } = await import("node:fs");
    symlinkSync("/dev/zero", join(root, "zero.json"));
    const t0 = Date.now();
    assert.equal(readGraphEpisodeId(join(root, "zero.json")), null);
    assert.ok(Date.now() - t0 < 3000, "special-file read is prompt");
    // disc5 m3: FIFO class (O_NONBLOCK guard) + malformed body catch
    const { execFileSync } = await import("node:child_process");
    try {
      execFileSync("mkfifo", [join(root, "fifo.json")]);
      const tf = Date.now();
      assert.equal(readGraphEpisodeId(join(root, "fifo.json")), null);
      assert.ok(Date.now() - tf < 3000, "FIFO read is prompt (nonblock open + fstat refuse)");
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code !== "ENOENT") throw e;
    }
    writeFileSync(join(root, "malformed.json"), "{ not json");
    assert.equal(readGraphEpisodeId(join(root, "malformed.json")), null, "malformed body -> null via parse catch");
    // disc5 m2: ENOENT clear = success (nothing stale exists)
    const { EpisodeController: EC } = await import("../src/tui/episode-control.js");
    const probe = new EC({});
    assert.equal(probe.clearStaleStopMarker(root, "ep-never-scaffolded"), true, "missing episode dir clears as success (no false warning)");
    // ordering: refuse before clear (clear fn must not run)
    let cleared = false;
    const refused = prepareLaunch("running", () => { cleared = true; return true; });
    assert.equal(refused.kind, "refuse");
    assert.equal(cleared, false, "refused launch never clears");
    // disc5 m1: stopping equally refuses before clearing
    const refusedStopping = prepareLaunch("stopping", () => { cleared = true; return true; });
    assert.equal(refusedStopping.kind, "refuse");
    assert.equal(cleared, false, "stopping launch never clears");
    const proceed = prepareLaunch("idle", () => { cleared = true; return false; });
    assert.deepEqual(proceed, { kind: "proceed", clearWarning: true });
    assert.equal(cleared, true);
    const clean = prepareLaunch("exited", () => true);
    assert.deepEqual(clean, { kind: "proceed", clearWarning: false });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("stepD-stop: marker written to episode dir; idle stop is a no-op false", () => {
  const root = mkdtempSync(join(tmpdir(), "tre-stepd-"));
  try {
    mkdirSync(episodeDir(root, "ep-1"), { recursive: true });
    const child = new FakeChild();
    const c = new EpisodeController({ spawnChild: () => child as unknown as EpisodeChildHandle });
    assert.equal(c.requestStop(root, "ep-1"), false, "idle: nothing to stop");
    assert.equal(existsSync(join(episodeDir(root, "ep-1"), "shutdown")), false);
    c.launch(spec());
    assert.equal(c.requestStop(root, "ep-1"), true);
    assert.equal(existsSync(join(episodeDir(root, "ep-1"), "shutdown")), true, "shutdown marker written (supervisor polled surface)");
    // disc1 M2: single-task surface too — steer.jsonl shutdown line
    const steer = readFileSync(join(episodeDir(root, "ep-1"), "steer.jsonl"), "utf8");
    const entry = JSON.parse(steer.trim()) as { text?: unknown };
    assert.equal(entry.text, "shutdown", "steer line carries the shutdown text (single-task poll surface)");
    assert.equal(c.snapshot.kind, "stopping");
    child.emitExit(0, null);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("stepD-reap: TERM suffices when child exits; KILL escalates after grace; never resolves early", async () => {
  // TERM-responsive child
  const child1 = new FakeChild(); child1.exitOnTerm = true;
  const c1 = new EpisodeController({ spawnChild: () => child1 as unknown as EpisodeChildHandle, graceMs: 50 });
  c1.launch(spec());
  assert.equal(await c1.reap(), true);
  assert.deepEqual(child1.kills, ["SIGTERM"]);
  // stubborn child: TERM ignored -> KILL after grace
  const child2 = new FakeChild();
  const c2 = new EpisodeController({ spawnChild: () => child2 as unknown as EpisodeChildHandle, graceMs: 30 });
  c2.launch(spec());
  assert.equal(await c2.reap(), true);
  assert.deepEqual(child2.kills, ["SIGTERM", "SIGKILL"]);
  // idle: trivially reaped
  const c3 = new EpisodeController({ graceMs: 10 });
  assert.equal(await c3.reap(), true);
});

test("stepB2-parse: bind/start/steer shapes + malformed refusals (disc1 m4 extended)", () => {
  assert.deepEqual(parseEpisodeControl("/episode bind ep-9"), { kind: "bind", episodeId: "ep-9" });
  assert.deepEqual(parseEpisodeControl("  /episode start t1 fix the thing  "), { kind: "start", taskId: "t1", prompt: "fix the thing" });
  assert.deepEqual(parseEpisodeControl("/episode steer use pnpm please"), { kind: "steer", text: "use pnpm please" });
  assert.equal(parseEpisodeControl("/episode bind"), null);
  assert.equal(parseEpisodeControl("/episode start t1"), null, "start without a prompt is malformed");
  assert.equal(parseEpisodeControl("/episode steer"), null, "steer without text is malformed");
  assert.match(episodeLaunchRefusal("/episode start t1") ?? "", /start refused/);
  assert.match(episodeLaunchRefusal("/episode bind") ?? "", /bind refused/);
  assert.match(episodeLaunchRefusal("/episode steer") ?? "", /steer refused/);
  assert.equal(episodeLaunchRefusal("/episode start t1 do it"), null, "well-formed start is not a refusal");
  assert.equal(episodeLaunchRefusal("/episode bind ep-9"), null);
  assert.equal(episodeLaunchRefusal("/episode steer hi"), null);
  assert.equal(episodeLaunchRefusal("/episode launch g t1"), null, "launch refusal stays null on a well-formed launch");
});

test("stepB2-spec: ONLINE worker + steer args thread through episodeLaunchSpec; legacy shape byte-identical when unset", () => {
  const legacy = episodeLaunchSpec("/usr/bin/node", "/r/activate.js", "g.json", "t1", "/eps");
  assert.deepEqual(legacy.args, ["/r/activate.js", "--graph", "g.json", "--task", "t1", "--episodes-root", "/eps"], "no trailing args when opts unset (byte-identical legacy)");
  const full = episodeLaunchSpec("/usr/bin/node", "/r/activate.js", "g.json", "t1", "/eps", {
    worktreePath: "/wt", workerNode: "/usr/bin/node", workerEntry: "/r/main.js",
    grantedBy: "tui", worktreeSteerPath: "/eps/ep-1/worker-steer.jsonl",
  });
  assert.deepEqual(full.args.slice(7), [
    "--worktree", "/wt", "--worker", "/usr/bin/node", "--worker-arg", "/r/main.js",
    "--granted-by", "tui", "--worker-steer-file", "/eps/ep-1/worker-steer.jsonl",
  ]);
  assert.equal(full.detached, false, "supervisor stays in the TUI process group (disc1 M3 pin survives Step B)");
  // workerNode without entry (or entry without node) emits NOTHING — a
  // half-specified worker must never half-thread.
  const half = episodeLaunchSpec("n", "/a.js", "g", "t", undefined, { workerNode: "n" });
  assert.ok(!half.args.includes("--worker"), "node alone never emits --worker");
  const half2 = episodeLaunchSpec("n", "/a.js", "g", "t", undefined, { workerEntry: "/x.js" });
  assert.ok(!half2.args.includes("--worker-arg"), "entry alone never emits --worker-arg");
});

test("stepB2-mint+steerline+safeid: mint uniqueness, §3 line shape, grammar", async () => {
  const { mintEpisodeId, episodeSteerLine, EPISODE_SAFE_ID } = await import("../src/tui/episode-control.js");
  const a = mintEpisodeId(1700000000000, 4242, 0);
  const b = mintEpisodeId(1700000000000, 4242, 1);
  assert.notEqual(a, b, "seq distinguishes same-ms mints");
  assert.match(a, /^tui-[0-9a-z]+-[0-9a-z]+-[0-9a-z]+$/, "minted id is a safe path component");
  assert.ok(EPISODE_SAFE_ID.test(a));
  assert.ok(!EPISODE_SAFE_ID.test(".."));
  assert.ok(!EPISODE_SAFE_ID.test(".hidden"));
  assert.ok(!EPISODE_SAFE_ID.test("a/b"), "no path separators");
  assert.ok(!EPISODE_SAFE_ID.test("a b"), "no spaces");
  assert.ok(EPISODE_SAFE_ID.test("ep-9_x.y"));
  const line = episodeSteerLine("tui-steer-1-0", "use pnpm");
  const parsed = JSON.parse(line) as { id?: unknown; text?: unknown; source?: unknown };
  assert.equal(parsed.id, "tui-steer-1-0");
  assert.equal(parsed.text, "use pnpm");
  assert.equal(parsed.source, "tui");
  assert.ok(line.endsWith("\n"), "JSONL line terminated");
  // control chars in text survive as JSON escapes (one physical line)
  const nasty = episodeSteerLine("x", "a\nb\u0007c");
  assert.equal(nasty.split("\n").filter((l) => l !== "").length, 1, "embedded newlines never split the JSONL line");
});

test("stepB2-oneShot: graph authority mirrors the live TUI posture; refs resolve under the episode dir", async () => {
  const { oneShotGraphAndPrompt } = await import("../src/tui/episode-control.js");
  const { graph, promptRef, promptText } = oneShotGraphAndPrompt({
    episodeId: "ep-1", taskId: "t-fix", goal: "g", prompt: "do the thing",
    model: "meta/muse-ember-1.1:free", worktreePath: "/repo", baseCommit: "a".repeat(40),
  });
  assert.equal(graph.schema, "tre-graph/1");
  assert.equal(graph.episodeId, "ep-1");
  assert.equal(graph.tasks.length, 1);
  const task = graph.tasks[0]!;
  assert.equal(task.id, "t-fix");
  assert.equal(task.model, "meta/muse-ember-1.1:free", "worker names the TUI's CURRENT model (supervisor spawns with --model)");
  assert.equal(promptRef, "prompts/t-fix.md");
  assert.equal(task.promptRef, promptRef);
  assert.equal(promptText, "do the thing");
  assert.deepEqual(task.dependsOn, []);
  assert.deepEqual(graph.policy.authority.paths, ["/repo"], "authority paths = the working tree itself");
  assert.deepEqual(graph.policy.authority.models, ["meta/muse-ember-1.1:free"], "only the current model is approved");
  assert.equal(graph.policy.baseCommit, "a".repeat(40), "measured HEAD carried as the honesty marker");
});

test("stepD-follow: stderr lines ring-bounded + sanitized; partial line carried; exit flushes", async () => {
  const child = new FakeChild();
  const lines: string[] = [];
  const c = new EpisodeController({
    spawnChild: () => child as unknown as EpisodeChildHandle,
    onLogLine: (l) => lines.push(l),
  });
  c.launch(spec());
  child.say("first line\nsec");
  child.say("ond\u0007bell\n");
  for (let i = 0; i < 200; i++) child.say(`line-${i}\n`);
  assert.equal(lines.length, 202);
  assert.equal(lines[1], "second␦bell", "control chars sanitized in follow lines");
  assert.ok(c.logTail.length <= 60, "ring bounded at 60");
  assert.equal(c.logTail.at(-1), "line-199");
  child.say("tail-no-newline");
  child.emitExit(0, null);
  assert.equal(lines.at(-1), "tail-no-newline", "partial flushed on exit");
});
