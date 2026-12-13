/**
 * TUI telegram bridge (src/tui/telegram.ts) — the 2026-10-03 "bare
 * `Command failed:` with no detail" fix.
 *
 * Two regressions are pinned:
 *   1. A helper failure must surface the helper's STDERR (its die()
 *      messages, urllib tracebacks) in the thrown error — previously the
 *      bridge only destructured `{ stdout }`, so the driver logged
 *      `telegram poll error: Error: Command failed: python3 … poll` with
 *      zero diagnostics.
 *   2. The hard cap per helper call is a BACKSTOP above the helper's own
 *      worst case (60s HTTP read + a 429 `retry_after` sleep), not the
 *      15s poll cadence — a cap below that killed the helper on every slow
 *      response / rate limit. A timeout-kill must name itself in the error.
 *
 * The helper is a FAKE (a real `python3` script) placed in the PROJECT skill
 * root (`<cwd>/.tre/skills/telegram/telegram.py`) — the resolver probes
 * project before user, so the real `~/.tre/agent/skills` is never touched.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  makeTelegramBridge,
  TELEGRAM_TIMEOUT_MS,
  TELEGRAM_POLL_MS,
} from "../src/tui/telegram.js";
import { steerTelegramBatch, steerTelegramBusy, episodeStatusText } from "../src/tui/run.js";
import { mkdirSync, writeFileSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawn, spawnSync } from "node:child_process";
import { join } from "node:path";
import { makeInitialState } from "../src/tui/state.js";
import type { TuiState } from "../src/tui/state.js";
import type { SteerEntry } from "../src/types.js";
import type { SteeringQueue } from "../src/loop/agent-loop.js";

function setup(): { cwd: string; home: string; cleanup: () => void } {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "tre-tg-tui-"));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "tre-tg-tui-home-"));
  // Config (enables the bridge) is MACHINE-LEVEL (~/.tre/telegram.json) —
  // written to the fake home, not the workspace. The fake helper lives in
  // the PROJECT skill root.
  fs.mkdirSync(path.join(cwd, ".tre", "skills", "telegram"), { recursive: true });
  fs.mkdirSync(path.join(home, ".tre"), { recursive: true });
  fs.writeFileSync(
    path.join(home, ".tre", "telegram.json"),
    JSON.stringify({ token: "test-token", chatId: "0" }),
  );
  const helper = path.join(cwd, ".tre", "skills", "telegram", "telegram.py");
  const cleanup = (): void => {
    fs.rmSync(cwd, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  };
  return { cwd, home, cleanup };
}

test("default cap clears the helper's worst case (60s HTTP + 60s 429 sleep)", () => {
  // The helper's HTTP read timeout is 60s and a 429 makes it sleep the full
  // retry_after (up to 60s) before retrying once — the cap must exceed that,
  // or every slow response / rate limit kills the helper mid-flight.
  assert.ok(
    TELEGRAM_TIMEOUT_MS >= 135_000,
    `TELEGRAM_TIMEOUT_MS is ${TELEGRAM_TIMEOUT_MS} — must clear 60+60s + margin`,
  );
  // The cap is a backstop, not the pacing: the cadence stays 15s.
  assert.equal(TELEGRAM_POLL_MS, 15_000);
});

test("helper failure surfaces its stderr in the error (no bare Command failed)", async () => {
  const { cwd, home, cleanup } = setup();
  try {
    // A helper that fails the way the real one does: die() → stderr + exit 1.
    fs.writeFileSync(
      path.join(cwd, ".tre", "skills", "telegram", "telegram.py"),
      "#!/usr/bin/env python3\nimport sys\n" +
        "print('telegram: HTTP Error 429: Too Many Requests', file=sys.stderr)\n" +
        "sys.exit(1)\n",
    );
    const bridge = makeTelegramBridge(cwd, home);
    assert.equal(bridge.enabled, true);
    let err: unknown;
    try {
      await bridge.poll();
    } catch (e) {
      err = e;
    }
    assert.ok(err instanceof Error, "poll() must throw on helper failure");
    const msg = (err as Error).message;
    assert.match(msg, /Command failed/, "keeps the execFile base message");
    assert.match(msg, /HTTP Error 429/, "helper stderr is included");
  } finally {
    cleanup();
  }
});

test("a timeout-kill is named in the error (cap + likely cause)", async () => {
  const { cwd, home, cleanup } = setup();
  try {
    // A helper that outlives the (injected, short) cap.
    fs.writeFileSync(
      path.join(cwd, ".tre", "skills", "telegram", "telegram.py"),
      "#!/usr/bin/env python3\nimport time\ntime.sleep(30)\n",
    );
    const bridge = makeTelegramBridge(cwd, home, 500); // 0.5s cap for the test
    let err: unknown;
    try {
      await bridge.poll();
    } catch (e) {
      err = e;
    }
    assert.ok(err instanceof Error, "poll() must throw on timeout-kill");
    const msg = (err as Error).message;
    assert.match(msg, /killed at the 1s cap/, "the kill + cap value are named");
    assert.match(msg, /429 retry_after|slow Telegram/, "the likely cause is named");
  } finally {
    cleanup();
  }
});

test("a clean poll still returns null (no regression on the happy path)", async () => {
  const { cwd, home, cleanup } = setup();
  try {
    fs.writeFileSync(
      path.join(cwd, ".tre", "skills", "telegram", "telegram.py"),
      "#!/usr/bin/env python3\nprint('telegram: no new messages')\n",
    );
    const bridge = makeTelegramBridge(cwd, home);
    assert.equal(await bridge.poll(), null);
  } finally {
    cleanup();
  }
});

// D25 (deferred item) — the TUI poller no longer early-returns while a run is
// in flight; the busy branch steers the polled batch into the active run's
// SteeringQueue. The steer decision is the pure `steerTelegramBatch` helper
// (extracted from the telegramTick closure so it is unit-testable without a
// full TUI render). These pin its contract: it builds the `[telegram from
// <sender>] <text>` prompts, pushes each to the queue, and returns them (the
// caller appends them to the visible items + the info line).
test("steerTelegramBatch: builds [telegram from <sender>] <text> prompts, pushes each, returns them", () => {
  const pushed: SteerEntry[] = [];
  const msgs: [string, string, string][] = [
    ["chat1", "Alice", "hello"],
    ["chat2", "Bob", "second message"],
  ];
  const returned = steerTelegramBatch(msgs, (p) => pushed.push(p));
  // P3a (§14.2): queue items are envelopes — the prompt text with telegram
  // provenance (the returned prompts stay plain strings for display).
  assert.deepEqual(pushed.map((p) => p.text), [
    "[telegram from Alice] hello",
    "[telegram from Bob] second message",
  ]);
  assert.deepEqual(pushed.map((p) => p.source), ["telegram", "telegram"]);
  assert.deepEqual(returned, pushed.map((p) => p.text));
});

test("steerTelegramBatch: an empty batch pushes nothing and returns [] (no spurious steer/info)", () => {
  const pushed: SteerEntry[] = [];
  const returned = steerTelegramBatch([], (p) => pushed.push(p));
  assert.deepEqual(pushed, []);
  assert.deepEqual(returned, []);
});

test("steerTelegramBatch: is pure (no I/O, no state mutation) — the queue callback is the only side channel", () => {
  // The helper takes the push callback as a parameter (it never touches a
  // shared queue) and returns a fresh array each call — two calls with the
  // same input are independent.
  const a: SteerEntry[] = [];
  const b: SteerEntry[] = [];
  const msgs: [string, string, string][] = [["c", "S", "t"]];
  const r1 = steerTelegramBatch(msgs, (p) => a.push(p));
  const r2 = steerTelegramBatch(msgs, (p) => b.push(p));
  assert.deepEqual(a.map((p) => p.text), ["[telegram from S] t"]);
  assert.deepEqual(b.map((p) => p.text), ["[telegram from S] t"]);
  assert.deepEqual(r1, r2);
  // The input array is not mutated.
  assert.deepEqual(msgs, [["c", "S", "t"]]);
});

// D25 — the BUSY-branch wiring (the part the earlier tests did NOT cover):
// a message polled while a run is in flight must be steered into the ACTIVE
// SteeringQueue AND surfaced as visible items + an info line, in one atomic
// state update. `steerTelegramBusy` is the pure decision extracted from the
// `telegramTick` closure, so it can be driven directly without a full TUI render.
function fakeQueue(): SteeringQueue & { pushed: string[] } {
  // P3a: queue pushes may be envelopes — `pushed` records the TEXT either
  // way so the assertions stay text-based.
  const pushed: string[] = [];
  return {
    pushed,
    push: (p) => pushed.push(typeof p === "string" ? p : p.text),
    drain: () => [],
  };
}
function busyState(): TuiState {
  return { ...makeInitialState("m"), busy: true, items: [{ kind: "user", text: "original prompt" }] };
}

test("steerTelegramBusy: steers the batch into the active queue AND appends items + info line", () => {
  const queue = fakeQueue();
  const state = busyState();
  const msgs: [string, string, string][] = [
    ["chat1", "Alice", "hello"],
    ["chat2", "Bob", "second"],
  ];
  const next = steerTelegramBusy(state, msgs, queue);
  assert.ok(next, "a non-empty batch returns a new state");
  // The messages were pushed to the ACTIVE steering queue (drained before the
  // next LLM call) in the [telegram from <sender>] <text> form.
  assert.deepEqual(queue.pushed, ["[telegram from Alice] hello", "[telegram from Bob] second"]);
  // The returned state appends the prompts as visible user items + the info
  // line, preserving the existing items and keeping busy true.
  assert.equal(next!.items.length, state.items.length + 3, "2 user items + 1 info line appended");
  assert.deepEqual(next!.items[state.items.length], { kind: "user", text: "[telegram from Alice] hello" });
  assert.deepEqual(next!.items[state.items.length + 1], { kind: "user", text: "[telegram from Bob] second" });
  assert.deepEqual(next!.items[state.items.length + 2], {
    kind: "info",
    text: "telegram: 2 message(s) steered into the running turn",
  });
  assert.equal(next!.busy, true, "the run is still busy after steering");
  // The original items are preserved (not replaced).
  assert.deepEqual(next!.items[0], { kind: "user", text: "original prompt" });
});

test("steerTelegramBusy: an empty batch is a no-op (null — no steer, no items, no info line)", () => {
  const queue = fakeQueue();
  const state = busyState();
  const next = steerTelegramBusy(state, [], queue);
  assert.equal(next, null, "empty batch → null (the caller returns without updating state)");
  assert.deepEqual(queue.pushed, [], "nothing is pushed to the queue");
  // The state is untouched (no spurious `0 message(s) steered` info line).
  assert.equal(state.items.length, 1);
});

test("steerTelegramBusy: is pure w.r.t. the state (returns a NEW state; the input is not mutated)", () => {
  const queue = fakeQueue();
  const state = busyState();
  const before = state.items.length;
  const msgs: [string, string, string][] = [["c", "S", "t"]];
  const next = steerTelegramBusy(state, msgs, queue);
  assert.notEqual(next, state, "returns a distinct state object");
  assert.equal(state.items.length, before, "the input state's items are not mutated");
  assert.equal(next!.items.length, before + 2, "the new state has the appended items");
});

test("stepC-episode-reader: episodeStatusText renders state.json honestly (absent/malformed/valid/invalid-id)", async () => {
  const root = join(tmpdir(), `tre-stepc-${process.pid}`);
  try {
    // unbound
    assert.equal(episodeStatusText(root, undefined), undefined);
    assert.equal(episodeStatusText(root, "  "), undefined);
    // invalid id (path component rule)
    assert.match(episodeStatusText(root, "../escape") ?? "", /invalid episode id/);
    // absent episode
    assert.match(episodeStatusText(root, "ep-absent") ?? "", /no state yet/);
    // valid state
    const dir = join(root, "ep-1");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "state.json"), JSON.stringify({
      schema: "tre-episode-state/1", episodeId: "ep-1", supervisorPid: 42,
      tasks: {
        t2: { status: "done" },
        t1: { status: "running", attemptId: "t1-a1", pid: 100, modelsTried: ["m1", "m2"] },
      },
    }));
    const text = episodeStatusText(root, "ep-1") ?? "";
    assert.match(text, /^episode ep-1 \(supervisor pid 42\)/);
    assert.match(text, /\n  t1: running attempt t1-a1 pid 100 models: m1, m2\n/);
    assert.match(text, /\n  t2: done$/);
    // malformed state (not JSON / wrong shape) — honest line, never throws
    writeFileSync(join(dir, "state.json"), "{ not json");
    assert.match(episodeStatusText(root, "ep-1") ?? "", /state malformed/);
    writeFileSync(join(dir, "state.json"), JSON.stringify({ schema: "x", tasks: [] }));
    assert.match(episodeStatusText(root, "ep-1") ?? "", /state malformed/);
    // empty tasks
    writeFileSync(join(dir, "state.json"), JSON.stringify({ schema: "tre-episode-state/1", episodeId: "ep-1", tasks: {} }));
    assert.match(episodeStatusText(root, "ep-1") ?? "", /\(no tasks recorded\)/);
    // disc1 M1: null/non-object task entries render "unknown", never throw
    writeFileSync(join(dir, "state.json"), JSON.stringify({
      schema: "tre-episode-state/1", episodeId: "ep-1",
      tasks: { t1: null, t2: 42, t3: { status: 7, pid: "x", modelsTried: [1, null] } },
    }));
    const hostile = episodeStatusText(root, "ep-1") ?? "";
    assert.match(hostile, /\n  t1: unknown$/m);
    assert.match(hostile, /\n  t2: unknown$/m);
    assert.match(hostile, /\n  t3: unknown$/m);
    assert.doesNotMatch(hostile, /models: /, "all-non-string modelsTried renders no bare label (disc1 m2)");
    // disc4 B coupling: real >200-task render -> handler truncated
    // honesty (renderer trailer and handler detection are one contract)
    unlinkSync(join(dir, "state.json"));
    const many: Record<string, { status: string }> = {};
    for (let i = 1; i <= 205; i++) many[`t${String(i).padStart(3, "0")}`] = { status: "running" };
    writeFileSync(join(dir, "state.json"), JSON.stringify({ schema: "tre-episode-state/1", episodeId: "ep-1", tasks: many }));
    const rendered = episodeStatusText(root, "ep-1") ?? "";
    assert.match(rendered, /… \(5 more tasks not shown\)/);
    // disc1 m1: oversize state refuses before read
    writeFileSync(join(dir, "state.json"), " ".repeat(5 * 1024 * 1024));
    assert.match(episodeStatusText(root, "ep-1") ?? "", /state oversize/);
    // disc2 M1: symlink to /dev/zero (stat size 0) refuses as
    // non-regular — must return promptly, never hang the read.
    unlinkSync(join(dir, "state.json"));
    symlinkSync("/dev/zero", join(dir, "state.json"));
    assert.match(episodeStatusText(root, "ep-1") ?? "", /not a regular file/);
    // disc2 m2: foreign schema/id binding refuses — each conjunct
    // independently (disc3 m4: schema-only-wrong and id-only-wrong)
    unlinkSync(join(dir, "state.json"));
    writeFileSync(join(dir, "state.json"), JSON.stringify({ schema: "bogus/9", episodeId: "OTHER", tasks: {} }));
    assert.match(episodeStatusText(root, "ep-1") ?? "", /does not belong to this episode/);
    writeFileSync(join(dir, "state.json"), JSON.stringify({ schema: "bogus/9", episodeId: "ep-1", tasks: {} }));
    assert.match(episodeStatusText(root, "ep-1") ?? "", /does not belong to this episode/, "wrong schema alone refuses");
    writeFileSync(join(dir, "state.json"), JSON.stringify({ schema: "tre-episode-state/1", episodeId: "OTHER", tasks: {} }));
    assert.match(episodeStatusText(root, "ep-1") ?? "", /does not belong to this episode/, "wrong id alone refuses");
    // disc3 M1: FIFO state refuses promptly (O_NONBLOCK open + fstat)
    const { execFileSync } = await import("node:child_process");
    unlinkSync(join(dir, "state.json"));
    try {
      execFileSync("mkfifo", [join(dir, "state.json")]);
      const started = Date.now();
      assert.match(episodeStatusText(root, "ep-1") ?? "", /not a regular file/);
      assert.ok(Date.now() - started < 5000, "FIFO refusal is prompt, never a hang");
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code !== "ENOENT") throw e;
      // mkfifo unavailable on this platform — /dev/zero arm above
      // already pins the non-regular refusal class.
    }
    unlinkSync(join(dir, "state.json"));
    // disc2 M2: newline/colon/ANSI forging is sanitized; colon in id
    // is escaped so selection stays injective
    writeFileSync(join(dir, "state.json"), JSON.stringify({
      schema: "tre-episode-state/1", episodeId: "ep-1", supervisorPid: 1e999,
      tasks: {
        "evil\n  fake: done": { status: "running\n  t2: done FAKE", attemptId: "a[31mRED[0m" },
        "a:b": { status: "running", pid: 3.7 },
        t2: { status: "done" },
      },
    }));
    const forged = episodeStatusText(root, "ep-1") ?? "";
    assert.equal(forged.split("\n").length, 4, "header + 3 sanitized task lines, no forged lines: " + forged);
    assert.doesNotMatch(forged, /FAKE\n/, "status newline cannot forge a line");
    assert.doesNotMatch(forged, /\u001b/, "no ANSI reaches the terminal render");
    assert.match(forged, /a␚␦b: running pid 3/);
    assert.match(forged, /pid unknown|supervisor pid unknown/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ── telegram-contention (cycle 0): poll lease + exclusive TUI send ──────────
// Deterministic; no network is exercised (refusals/firewalls are proven at
// the flock layer, never via a live API call). The fake helper is a real python3 script in
// the project skill root (resolver probes project before user), sharing ONE
// fake home = ONE machine-level state dir, exactly like two live sessions.

const writeFake = (cwd: string, lines: string[]): void =>
  fs.writeFileSync(
    path.join(cwd, ".tre", "skills", "telegram", "telegram.py"),
    ["#!/usr/bin/env python3", ...lines].join("\n") + "\n",
  );

test("contention: second poller fails fast while the first holds the poll lease", async () => {
  const { cwd, home, cleanup } = setup();
  try {
    // Fake helper implementing the REAL lease semantics (exclusive flock on
    // <home>/.tre/telegram/poll.lock held for the whole poll, die on busy),
    // then sleeping so the first poll provably holds the lease.
    const homePy = JSON.stringify(path.join(home, ".tre", "telegram"));
    writeFake(cwd, [
      "import fcntl, os, sys, time",
      "state = " + homePy,
      "os.makedirs(state, exist_ok=True)",
      "fh = open(os.path.join(state, 'poll.lock'), 'a+')",
      "try:",
      "    fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)",
      "except OSError:",
      "    print('telegram: another session owns this bot (poll lease held) — stop it or start this session with --no-telegram', file=sys.stderr)",
      "    sys.exit(1)",
      "time.sleep(2.5)",
      "print('telegram: no new messages')",
    ]);
    const a = makeTelegramBridge(cwd, home);
    const b = makeTelegramBridge(cwd, home);
    const first = a.poll(); // holds the lease for ~2.5s
    // Cycle-2 F3: WAIT-PROBE instead of a fixed 700ms sleep — on a loaded
    // host python3 startup could exceed the sleep and B's poll would race
    // BEFORE A's lease was held (flaky). Poll the flock itself until it is
    // provably held (same bounded pattern as the hermetic test below).
    const lockPath = path.join(home, ".tre", "telegram", "poll.lock");
    const t0wait = Date.now();
    for (;;) {
      const probe = spawnSync("python3", ["-c",
        "import fcntl,sys; fh=open(sys.argv[1],'a+');\n" +
        "try:\n fcntl.flock(fh.fileno(), fcntl.LOCK_EX|fcntl.LOCK_NB); print('free')\nexcept OSError:\n print('held')",
        lockPath],
        { env: { ...process.env, HOME: home }, encoding: "utf8" });
      // "held" => A owns the lease; anything else (dir not yet created,
      // "free" => not yet acquired) keeps waiting, bounded.
      if (probe.stdout.trim() === "held") break;
      assert.ok(Date.now() - t0wait < 8000, "bridge A's helper takes the poll lease within 8s");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
    let err: unknown;
    const t0 = Date.now();
    try { await b.poll(); } catch (e) { err = e; }
    const elapsed = Date.now() - t0;
    assert.ok(err instanceof Error, "second poller must fail while the lease is held");
    assert.match((err as Error).message, /another session owns this bot/, "lease refusal surfaces the helper stderr");
    assert.ok(elapsed < 2000, `second poller fails FAST (${elapsed}ms), it must not wait out the first poll`);
    assert.equal(await first, null, "first poller completes normally once it releases");
    // After release, a fresh poll succeeds (lease is not sticky).
    assert.equal(await b.poll(), null);
  } finally { cleanup(); }
});

test("contention: concurrent TUI sends use exclusive files (no crossed bodies)", async () => {
  const { cwd, home, cleanup } = setup();
  try {
    const record = path.join(home, "sent-bodies.jsonl");
    // Fake helper: record argv file basename + body, sleep so both sends
    // overlap in flight. With the old shared out.txt the second write
    // overwrote the first before either read — bodies would cross.
    writeFake(cwd, [
      "import json, sys, time",
      "time.sleep(0.6)",
      "body = open(sys.argv[2]).read()",
      "import os",
      "with open(" + JSON.stringify(record) + ", 'a') as f:",
      "    f.write(json.dumps({'file': os.path.basename(sys.argv[2]), 'body': body}) + '\\n')",
      "print('telegram: sent 1 message(s) to chat 0')",
    ]);
    const bridge = makeTelegramBridge(cwd, home);
    await Promise.all([bridge.send("BODY-A"), bridge.send("BODY-B")]);
    const rows = fs.readFileSync(record, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(rows.length, 2, "both sends reached the helper");
    assert.deepEqual(rows.map((r: { body: string }) => r.body).sort(), ["BODY-A", "BODY-B"],
      "each helper invocation read its OWN body (no overwrite race)");
    assert.notEqual(rows[0].file, rows[1].file, "distinct exclusive filenames per send");
    assert.ok(rows.every((r: { file: string }) => r.file !== "out.txt"), "shared out.txt is gone");
    const stateFiles = fs.readdirSync(path.join(home, ".tre", "telegram"));
    assert.deepEqual(stateFiles.filter((f) => f.startsWith("out.")), [], "exclusive files removed in finally");
  } finally { cleanup(); }
});

test("contention: real helper poll/chatids refuse under a held flock (hermetic, stubbed HOME)", () => {
  // The REAL installed helper, run hermetically: HOME -> temp dir with a
  // fake config, and a stub subprocess holding LOCK_EX on poll.lock. The
  // refusal happens BEFORE any api() call, so no network is touched.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "tre-tg-py-home-"));
  const realHelper = path.join(process.cwd(), ".tre", "skills", "telegram", "telegram.py");
  try {
    assert.ok(fs.existsSync(realHelper), "shadow helper present for the hermetic run");
    fs.mkdirSync(path.join(home, ".tre", "telegram"), { recursive: true });
    fs.writeFileSync(path.join(home, ".tre", "telegram.json"),
      JSON.stringify({ token: "fake-token", chatId: "0" }));
    const holdScript = path.join(home, "hold.py");
    fs.writeFileSync(holdScript, [
      "import fcntl, os, sys, time",
      "p = os.path.join(sys.argv[1], 'poll.lock')",
      "fh = open(p, 'a+')",
      "fcntl.flock(fh.fileno(), fcntl.LOCK_EX)",
      "print('locked', flush=True)",
      "time.sleep(30)",
    ].join("\n"));
    const holder = spawn("python3", [holdScript, path.join(home, ".tre", "telegram")],
      { env: { ...process.env, HOME: home } });
    try {
      // Wait for the holder to actually own the lock (deterministic, no sleeps guessed).
      const t0 = Date.now();
      while (Date.now() - t0 < 8000) {
        const probe = spawnSync("python3", ["-c",
          "import fcntl,sys; fh=open(sys.argv[1],'a+');\n" +
          "try:\n fcntl.flock(fh.fileno(), fcntl.LOCK_EX|fcntl.LOCK_NB); print('free')\nexcept OSError:\n print('held')",
          path.join(home, ".tre", "telegram", "poll.lock")],
          { env: { ...process.env, HOME: home }, encoding: "utf8" });
        if (probe.stdout.trim() === "held") break;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
      }
      for (const argv of [["poll"], ["chatids"]]) {
        const r = spawnSync("python3", [realHelper, ...argv],
          { env: { ...process.env, HOME: home }, encoding: "utf8", timeout: 15000 });
        assert.equal(r.status, 1, `${argv[0]} exits non-zero under a held lease (stderr: ${r.stderr})`);
        assert.match(r.stderr, argv[0] === "poll" ? /another session owns this bot/ : /live session is polling/,
          `${argv[0]} refusal message`);
      }
    } finally {
      holder.kill("SIGKILL");
    }
    // After release, the lease is demonstrably FREE: a flock probe acquires
    // LOCK_EX|NB on the fake-home poll.lock (cycle-1 F5 — no network tail).
    const probe = spawnSync("python3", ["-c",
      "import fcntl,sys; fh=open(sys.argv[1],'a+');\n" +
      "try:\n fcntl.flock(fh.fileno(), fcntl.LOCK_EX|fcntl.LOCK_NB); print('free')\nexcept OSError:\n print('held')",
      path.join(home, ".tre", "telegram", "poll.lock")],
      { env: { ...process.env, HOME: home }, encoding: "utf8", timeout: 15000 });
    assert.equal(probe.stdout.trim(), "free", "after release the poll lock is free (EX probe acquires)");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// ── cycle 2 (telegram-contention r2): hermetic probes of the REAL helper ────
// F1: method-aware 409 wording; F2: chatids' SH lease held ACROSS api().
// Both stub at the urlopen/api seam INSIDE a python probe with a fake HOME —
// zero network, deterministic (no sleeps, no timing guesses).

function hermeticHome(): { home: string; helper: string; cleanup: () => void } {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "tre-tg-r2-home-"));
  const helper = path.join(process.cwd(), ".tre", "skills", "telegram", "telegram.py");
  fs.mkdirSync(path.join(home, ".tre", "telegram"), { recursive: true });
  fs.writeFileSync(path.join(home, ".tre", "telegram.json"),
    JSON.stringify({ token: "fake-token", chatId: "0" }));
  return { home, helper, cleanup: () => fs.rmSync(home, { recursive: true, force: true }) };
}

test("helper 409 wording is method-aware: getUpdates names the consumer-terminate advice, sendMessage stays generic (hermetic, urlopen stubbed)", () => {
  const { home, helper, cleanup } = hermeticHome();
  try {
    // Probe: stub urllib.request.urlopen to raise HTTPError 409 (with a
    // Telegram-shaped body), then runpy the REAL helper as __main__ with
    // the given argv. die() prints to stderr and sys.exit(1) — captured
    // straight from the subprocess.
    const probe = path.join(home, "probe409.py");
    fs.writeFileSync(probe, [
      "import io, runpy, sys, urllib.error, urllib.request",
      "class _Resp(io.BytesIO): pass",
      "def _raise409(req, *a, **kw):",
      "    url = req.full_url",
      "    if url.endswith('/getUpdates'):",
      "        body = b'{\"ok\": false, \"description\": \"Conflict: terminated by other getUpdates request\"}'",
      "    else:",
      "        body = b'{\"ok\": false, \"description\": \"Conflict: another connection is busy\"}'",
      "    raise urllib.error.HTTPError(req.full_url, 409, 'Conflict', {}, _Resp(body))",
      "urllib.request.urlopen = _raise409",
      "target = sys.argv[1]",
      "sys.argv = [target] + sys.argv[2:]",  // the helper sees telegram.py <cmd> ...
      "runpy.run_path(target, run_name='__main__')",
    ].join("\n"));
    const bodyFile = path.join(home, "body.txt");
    fs.writeFileSync(bodyFile, "409-wording probe body\n");

    const runPoll = spawnSync("python3", [probe, helper, "poll"],
      { env: { ...process.env, HOME: home }, encoding: "utf8", timeout: 15000 });
    assert.equal(runPoll.status, 1, `getUpdates-409 exits 1 (stderr: ${runPoll.stderr})`);
    assert.match(runPoll.stderr, /another getUpdates consumer owns this bot/,
      "getUpdates 409 carries the one-consumer diagnosis");
    assert.match(runPoll.stderr, /terminate the other consumer/,
      "getUpdates 409 keeps the terminate-the-consumer advice");

    const runSend = spawnSync("python3", [probe, helper, "send", bodyFile],
      { env: { ...process.env, HOME: home, TELEGRAM_SEND_COOLDOWN: "0" }, encoding: "utf8", timeout: 15000 });
    assert.equal(runSend.status, 1, `sendMessage-409 exits 1 (stderr: ${runSend.stderr})`);
    assert.match(runSend.stderr, /409 conflict/, "sendMessage 409 gives the generic conflict line");
    assert.doesNotMatch(runSend.stderr, /terminate/,
      "sendMessage must NOT advise terminating a consumer (sendMessage is not the queue consumer)");
    assert.doesNotMatch(runSend.stderr, /another getUpdates consumer owns this bot/,
      "sendMessage must not claim the getUpdates-consumer diagnosis");
  } finally { cleanup(); }
});

test("helper chatids holds a SHARED lease across api(): a poller starting mid-chatids is refused, lock free after (hermetic, api stubbed)", () => {
  const { home, helper, cleanup } = hermeticHome();
  try {
    // Probe: import the REAL helper as a module, replace its api() with a
    // stub that — DURING chatids' call — attempts LOCK_EX|NB on the same
    // poll.lock. Correct behaviour: the SH held by probe_poll_lease makes
    // the EX attempt REFUSE. Then it returns [] so chatids completes;
    // finally the probe asserts the lock is free again. Deterministic:
    // the contention check runs inside the stub, no sleeps.
    const probe = path.join(home, "probe_sh.py");
    fs.writeFileSync(probe, [
      "import fcntl, importlib.util, os, sys",
      "spec = importlib.util.spec_from_file_location('tg', sys.argv[1])",
      "tg = importlib.util.module_from_spec(spec)",
      "spec.loader.exec_module(tg)",
      "def fake_api(token, method, payload=None, timeout=60, _retry=1):",
      "    fh = open(tg.LOCK_FILE, 'a+')",
      "    try:",
      "        fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)",
      "        print('PROBE BAD: EX acquired during chatids (SH not held across api)')",
      "        fcntl.flock(fh.fileno(), fcntl.LOCK_UN)",
      "    except OSError:",
      "        print('PROBE OK: EX refused during chatids (SH held across api)')",
      "    fh.close()",
      "    return []",
      "tg.api = fake_api",
      "sys.argv = ['telegram.py', 'chatids']",
      "tg.main()",
      "print('PROBE: chatids completed', flush=True)",
      "fh = open(tg.LOCK_FILE, 'a+')",
      "try:",
      "    fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB); print('PROBE OK: lock free after chatids')",
      "except OSError:",
      "    print('PROBE BAD: lock still held after chatids')",
      "finally:",
      "    fh.close()",
    ].join("\n"));
    const r = spawnSync("python3", [probe, helper],
      { env: { ...process.env, HOME: home }, encoding: "utf8", timeout: 15000 });
    assert.equal(r.status, 0, `probe exits 0 (stderr: ${r.stderr})`);
    assert.match(r.stdout, /PROBE OK: EX refused during chatids \(SH held across api\)/,
      "a poller starting mid-chatids conflicts with the SH lease");
    assert.match(r.stdout, /no recent updates/, "chatids completed through the stubbed api ([] result)");
    assert.match(r.stdout, /PROBE OK: lock free after chatids/, "the SH lease is released when chatids returns");
    assert.doesNotMatch(r.stdout, /PROBE BAD/, "no lease-contract violation");
  } finally { cleanup(); }
});

// F-C3-8 — the degraded-refusal reply must BYPASS the helper's 600s
// duplicate guard (identical DEGRADED_REFUSAL texts would otherwise be
// suppressed after the first within the cooldown). Pin at the bridge
// seam with a fake helper that appends one line per invocation to a
// counter file (its argv), so the test asserts exactly what each send
// passed: forced sends carry --force (both identical sends reach the
// helper); normal sends carry none (the helper's own guard is the only
// suppressor — bridges must never add --force themselves).
test("F-C3-8 force-send: identical forced sends both reach the helper with --force; identical normal sends reach it without --force", async () => {
  const { cwd, home, cleanup } = setup();
  try {
    const counter = path.join(cwd, "send-calls.log");
    const counterLit = counter.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
    fs.writeFileSync(
      path.join(cwd, ".tre", "skills", "telegram", "telegram.py"),
      "#!/usr/bin/env python3\nimport sys\n" +
        "if sys.argv[1] == 'send':\n" +
        "    open('" + counterLit + "', 'a').write(' '.join(sys.argv[1:]) + chr(10))\n" +
        "    print('telegram: sent 1 message(s) to chat 0')\n" +
        "    sys.exit(0)\n" +
        "print('telegram: no new messages')\n",
    );
    const bridge = makeTelegramBridge(cwd, home);
    assert.equal(bridge.enabled, true);
    const REFUSAL = "degraded refusal text (identical every time)";
    await bridge.send(REFUSAL, { force: true });
    await bridge.send(REFUSAL, { force: true });
    const forced = fs.readFileSync(counter, "utf8").trim().split("\n");
    assert.equal(forced.length, 2, "both identical forced sends reached the helper");
    assert.ok(forced.every((l) => l.includes("--force")), `forced sends carry --force: ${JSON.stringify(forced)}`);
    fs.rmSync(counter);
    await bridge.send(REFUSAL);
    await bridge.send(REFUSAL);
    const normal = fs.readFileSync(counter, "utf8").trim().split("\n");
    assert.equal(normal.length, 2, "helper invoked twice (its internal duplicate guard suppresses the 2nd without --force)");
    assert.ok(normal.every((l) => !l.includes("--force")), `normal sends carry no --force: ${JSON.stringify(normal)}`);
  } finally {
    cleanup();
  }
});
