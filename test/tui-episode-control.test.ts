/**
 * Step D — episode control core (src/tui/episode-control.ts):
 * launch spec, parse, lifecycle (launch/double-refuse/stop-marker/
 * reap escalation), bounded follow ring. Fake child — no real
 * supervisor spawned.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, existsSync } from "node:fs";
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
