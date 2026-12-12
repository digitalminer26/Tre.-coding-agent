/**
 * WS6 — CLI integration tests (in-process, fakeStream — no network).
 *
 * Exit criteria exercised (PLAN.md §WS6):
 *   - one-shot `run`: prompt → loop → streamed events → exit code
 *   - real tool round-trip through the CLI (bash tool, scripted LLM)
 *   - session persistence around a run (user msg BEFORE the run, run's new
 *     messages after) and resume (second run seeded with replayed context)
 *   - error-as-data: provider error → exit 1, no throw (I3)
 *   - arg parsing failures → exit 2
 *   - WS7: bash/write/edit/read go through the safety hooks — the
 *     classification + mode matrix (read-only/reversible run without a
 *     prompt; sensitive + destructive confirm in every mode; --no-approve
 *     allows only read-only non-sensitive bash), denial → isError result,
 *     path sandbox (absolute & ../ escapes, --cwd root)
 * Live vertical slice: test/cli-live.test.ts (RUN_LIVE=1).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, mkdir, readdir, symlink } from "node:fs/promises";
import { Readable } from "node:stream";
import { tmpdir } from "node:os";
import { join, dirname, basename } from "node:path";
import { fakeStream } from "./fake-stream.js";
import {
  behaviorSettingsLines,
  compactNow,
  defaultSkillDirs,
  exitCodeFor,
  main,
  parseArgs,
  printEvent,
  resolveTools,
  runTurn,
  type PrintSinks,
} from "../src/cli/main.js";
import { estimateTokens } from "../src/context/compact.js";
import { Session, loadSession, replaySession } from "../src/session/session.js";
import { readWorkerStatuses } from "../src/cli/workers.js";
import { subtaskDir, subtaskKey, canonicalSessionPath } from "../src/tools/subtask.js";
import { deriveMaxTurns } from "../src/loop/agent-loop.js";
import { guardEvidenceNote } from "../src/types.js";
import type {
  AgentEvent,
  AgentMessage,
  AssistantMessage,
  LlmContext,
  ModelConfig,
  SteerEntry,
  StreamFn,
  Tool,
  UserMessage,
} from "../src/types.js";

const MODEL: ModelConfig = {
  id: "fake-model",
  provider: "fake",
  baseUrl: "http://fake.invalid/v1",
  api: "openai-completions",
  contextWindow: 32000,
  maxTokens: 4096,
  // The trigger's reserve equals maxTokens here so the trigger math is
  // unchanged by the maxTokens→compactionReserve separation.
  compactionReserve: 4096,
};

async function fakeHome(t: test.TestContext): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), "om-home-"));
  t.after(() => import("node:fs/promises").then((fs) => fs.rm(home, { recursive: true, force: true })));
  await mkdir(join(home, ".tre"), { recursive: true });
  return home;
}

async function makeModelsFile(dir: string): Promise<string> {
  const p = join(dir, "models.json");
  await writeFile(p, JSON.stringify({ default: MODEL.id, models: [MODEL] }));
  return p;
}

const userMsg = (text: string): UserMessage => ({
  role: "user",
  content: text,
  timestamp: 1,
});

/** Temp dir + models file, cleaned up in t.after. */
async function workspace(t: test.TestContext): Promise<{ dir: string; models: string }> {
  const dir = await mkdtemp(join(tmpdir(), "om-cli-"));
  t.after(() => import("node:fs/promises").then((fs) => fs.rm(dir, { recursive: true, force: true })));
  const models = await makeModelsFile(dir);
  return { dir, models };
}

/** String-buffer sinks for main() (Node 26's process.stdout is getter-only — no global swap). */
function mkSinks() {
  let out = "";
  let err = "";
  return {
    sinks: {
      out: {
        write: (s: string, cb?: () => void) => {
          out += s;
          cb?.();
          return true;
        },
      },
      err: {
        write: (s: string, cb?: () => void) => {
          err += s;
          cb?.();
          return true;
        },
      },
    } as PrintSinks,
    out: () => out,
    err: () => err,
  };
}

// ─────────────────────────────── parsing ───────────────────────────────

test("parseArgs: one-shot prompt + flags", () => {
  const a = parseArgs(["run", "create", "hello.txt", "--tools", "bash", "--model", "m1", "--max-turns", "8"]);
  assert.deepEqual(a.errors, []);
  assert.equal(a.oneShot, true);
  assert.equal(a.prompt, "create hello.txt");
  assert.equal(a.tools, "bash");
  assert.equal(a.modelId, "m1");
  assert.equal(a.maxTurns, 8);
});

test("parseArgs: C24 — maxTurns defaults to undefined (derive from model); --max-turns overrides", () => {
  // No --max-turns → undefined, so runLoop derives the cap from the model's
  // contextWindow/maxTokens (the runaway guard is still on, just resized).
  assert.equal(parseArgs(["run", "x"]).maxTurns, undefined);
  assert.equal(parseArgs([]).maxTurns, undefined);
  // An explicit --max-turns N (smaller or larger) is preserved.
  assert.equal(parseArgs(["run", "x", "--max-turns", "5"]).maxTurns, 5);
  assert.equal(parseArgs(["run", "x", "--max-turns", "999"]).maxTurns, 999);
});

test("parseArgs: REPL mode has no prompt requirement", () => {
  const a = parseArgs([]);
  assert.deepEqual(a.errors, []);
  assert.equal(a.oneShot, false);
});

test("parseArgs: approval flags parse; default is ask (no flag set)", () => {
  assert.equal(parseArgs(["--ask"]).ask, true);
  assert.equal(parseArgs(["--yes"]).yes, true);
  assert.equal(parseArgs(["--no-approve"]).noApprove, true);
  assert.equal(parseArgs([]).ask, false);
  assert.equal(parseArgs([]).yes, false);
  assert.equal(parseArgs([]).noApprove, false);
  // --local no longer exists.
  assert.notDeepEqual(parseArgs(["--local"]).errors, []);
});

test("parseArgs: approval flags are mutually exclusive", () => {
  assert.match(parseArgs(["--yes", "--no-approve"]).errors.join(" "), /mutually exclusive/);
  assert.match(parseArgs(["--ask", "--no-approve"]).errors.join(" "), /mutually exclusive/);
  assert.match(parseArgs(["--ask", "--yes"]).errors.join(" "), /mutually exclusive/);
  // A single flag (or none) is fine.
  assert.deepEqual(parseArgs(["--ask"]).errors, []);
  assert.deepEqual(parseArgs(["--no-approve"]).errors, []);
});

test("parseArgs: errors", () => {
  assert.notDeepEqual(parseArgs(["run"]).errors, []);
  assert.notDeepEqual(parseArgs(["--bogus"]).errors, []);
  assert.notDeepEqual(parseArgs(["--model"]).errors, []);
  assert.notDeepEqual(parseArgs(["run", "x", "--session", "a", "--resume", "b"]).errors, []);
  assert.notDeepEqual(parseArgs(["run", "x", "--max-turns", "0"]).errors, []);
  assert.notDeepEqual(parseArgs(["tui", "a prompt"]).errors, []); // tui takes no prompt
});

test("parseArgs: --session-auto (D20) parses, defaults false, conflicts with --session/--resume", () => {
  assert.equal(parseArgs(["--session-auto"]).sessionAuto, true);
  assert.equal(parseArgs([]).sessionAuto, false);
  const a = parseArgs(["run", "x", "--session-auto"]);
  assert.deepEqual(a.errors, []);
  assert.match(
    parseArgs(["run", "x", "--session-auto", "--session", "s.jsonl"]).errors.join(" "),
    /conflict/,
  );
  assert.match(parseArgs(["--session-auto", "--resume", "r.jsonl"]).errors.join(" "), /conflict/);
});

test("parseArgs: tui subcommand", () => {
  const a = parseArgs(["tui", "--tools", "none"]);
  assert.deepEqual(a.errors, []);
  assert.equal(a.ui, "tui");
  assert.equal(a.oneShot, false);
  assert.equal(parseArgs(["run", "x"]).ui, "auto");
});

test("parseArgs: WS12 — --mcp <file|none> parses; defaults undefined", () => {
  // No --mcp → undefined (the tre.json mcpServers default).
  assert.equal(parseArgs([]).mcp, undefined);
  assert.equal(parseArgs(["run", "x"]).mcp, undefined);
  // --mcp <file> → the explicit config path (tests).
  const a = parseArgs(["run", "x", "--mcp", "/tmp/mcp.json"]);
  assert.deepEqual(a.errors, []);
  assert.equal(a.mcp, "/tmp/mcp.json");
  // --mcp none → the disable-all-servers sentinel (kept verbatim, not a path).
  const b = parseArgs(["run", "x", "--mcp", "none"]);
  assert.deepEqual(b.errors, []);
  assert.equal(b.mcp, "none");
  // --mcp needs a value.
  assert.notDeepEqual(parseArgs(["run", "x", "--mcp"]).errors, []);
});

test("parseArgs: bare launch defaults to ui auto (TTY→TUI, piped→REPL resolved in main)", () => {
  assert.deepEqual(parseArgs([]).errors, []);
  assert.equal(parseArgs([]).ui, "auto");
  assert.equal(parseArgs([]).oneShot, false);
});

test("parseArgs: --plain forces the plain REPL (even on a TTY)", () => {
  const a = parseArgs(["--plain"]);
  assert.deepEqual(a.errors, []);
  assert.equal(a.ui, "plain");
  assert.equal(a.oneShot, false);
  // --plain composes with the other interactive flags.
  const b = parseArgs(["--plain", "--yes", "--session-auto"]);
  assert.deepEqual(b.errors, []);
  assert.equal(b.ui, "plain");
  assert.equal(b.yes, true);
  assert.equal(b.sessionAuto, true);
});

test("parseArgs: tui and --plain are mutually exclusive (either order)", () => {
  assert.match(parseArgs(["tui", "--plain"]).errors.join(" "), /conflict/);
  assert.match(parseArgs(["--plain", "tui"]).errors.join(" "), /conflict/);
});

test("resolveTools: all / none / filter / unknown", () => {
  assert.equal(resolveTools("all").tools.length, 5);
  assert.equal(resolveTools("none").tools.length, 0);
  const f = resolveTools("bash,read");
  assert.deepEqual(f.tools.map((t) => t.name).sort(), ["bash", "read"]);
  // `subtask` is a first-class tool: it resolves by name and is in "all".
  assert.deepEqual(resolveTools("subtask").tools.map((t) => t.name), ["subtask"]);
  assert.match(resolveTools("bash,nope")!.error ?? "", /unknown tool/);
});

test("defaultSkillDirs: project .tre/skills first, then user ~/.tre/agent/skills", () => {
  const dirs = defaultSkillDirs("/some/cwd");
  assert.equal(dirs.length, 2);
  assert.equal(dirs[0]!, "/some/cwd/.tre/skills");
  assert.match(dirs[1]!, /^.*\/\.tre\/agent\/skills$/);
});

test("exitCodeFor: stop 0, budget/loop/stall/progress 3, error/length/toolUse 1, aborted 130", () => {
  assert.equal(exitCodeFor("stop"), 0);
  assert.equal(exitCodeFor("budget"), 3);
  assert.equal(exitCodeFor("loop"), 3);
  assert.equal(exitCodeFor("stall"), 3);
  // F1 (docs/08 §9): resumable like loop/stall — a new prompt breaks the pattern.
  assert.equal(exitCodeFor("progress"), 3);
  assert.equal(exitCodeFor("aborted"), 130);
  assert.equal(exitCodeFor("error"), 1);
  assert.equal(exitCodeFor("length"), 1);
  assert.equal(exitCodeFor("toolUse"), 1);
});

test("main: tui without a TTY fails cleanly (exit 2, I3 — no Ink raw-mode dump)", async (t) => {
  // node --test runs with non-TTY stdin; under a real TTY this path can't
  // be reached, so skip there.
  if (process.stdin.isTTY) {
    t.skip("stdin is a TTY");
    return;
  }
  const { dir, models } = await workspace(t);
  const S = mkSinks();
  const code = await main(["tui", "--tools", "none", "--models", models, "--cwd", dir], {
    streamFn: fakeStream([{ type: "text", text: "unreachable" }]),
    sinks: S.sinks,
  });
  assert.equal(code, 2);
  assert.match(S.err(), /interactive terminal/);
  assert.doesNotMatch(S.out(), /unreachable/); // the fake stream was never used
});

// ── Audit fix (2026-10-19): the non-TTY TUI refusal closes the session ─────
// Regression coverage for the session-FileHandle leak: the refusal's
// `return 2` runs BEFORE the plain CLI's try/finally, so without an explicit
// close the FileHandle is only released by the GC (Node >= 26 turns that into
// a hard error). Closure is asserted DETERMINISTICALLY on the session handle
// itself (via the deps.sessionHook seam): an append after main() returns must
// reject with "session is closed". No process-wide fd counting (unrelated
// lazy fds skew it), no GC timing. Case 2 drives the MCP-teardown-REJECTION
// path in a SUBPROCESS: an unconfirmed teardown intentionally KEEPS the
// process-level backstop listeners (exit/SIGINT/SIGTERM/SIGHUP) — running it
// in-process would leak those listeners (and the mock) into every later test
// of the suite. The child also asserts the refusal (exit 2, I3), the
// killAll escalation, and the unconfirmed-cleanup warning on stderr.
test("main: non-TTY TUI refusal CLOSES the session (handle-based — no GC/fd timing)", async (t) => {
  if (process.stdin.isTTY) {
    t.skip("stdin is a TTY");
    return;
  }
  const { dir, models } = await workspace(t);
  const S = mkSinks();
  const sessionFile = join(dir, "refusal.jsonl");
  let captured: Session | undefined;
  const code = await main(
    ["tui", "--tools", "none", "--models", models, "--cwd", dir, "--session", sessionFile],
    {
      streamFn: fakeStream([{ type: "text", text: "unreachable" }]),
      sinks: S.sinks,
      sessionHook: (s) => {
        captured = s;
      },
    },
  );
  assert.equal(code, 2);
  assert.ok(captured, "the sessionHook captured the created Session");
  // The refusal must have CLOSED the handle: appends after main() returns
  // throw "session is closed" (Session.write checks the handle). A leaked
  // FileHandle would make this append SUCCEED — the deterministic signal.
  await assert.rejects(
    () => captured!.appendMessage({ role: "user", content: "after the refusal", timestamp: 1 }),
    /session is closed/,
  );
  // The file exists (created before the refusal) with its flushed header.
  const raw = await readFile(sessionFile, "utf8");
  assert.match(raw, /"type":"header"/);
});

test("main: non-TTY TUI refusal with a REJECTED MCP teardown — session closed, exit 2, unconfirmed cleanup reported (I3; subprocess)", async (t) => {
  // Subprocess (audit finding 2): the unconfirmed teardown intentionally
  // keeps the process backstop listeners installed — in-process that leaks
  // into every later test. The child's stdin is "ignore" (never a TTY), so
  // this runs identically from an interactive terminal — no skip needed.
  // The temp dir is created HERE (not in the child): workspace(t)'s
  // t.after() removes it even if the child fails or times out. The child
  // does NOT call process.exit — natural process exit is itself the
  // assertion that the rejected teardown left nothing holding the loop.
  const { spawnSync } = await import("node:child_process");
  const { dir, models } = await workspace(t);
  await writeFile(
    join(dir, "tre.json"),
    JSON.stringify({ mcpServers: { fake: { command: "fake-server", args: [] } } }),
  );
  // Absolute module URLs (this file compiles to dist/test/).
  const mainModule = new URL("../src/cli/main.js", import.meta.url).href;
  const mockModule = new URL("./mock-transport.js", import.meta.url).href;
  const clientModule = new URL("../src/mcp/client.js", import.meta.url).href;
  const code = `
import { main } from ${JSON.stringify(mainModule)};
import { MockMcpServer } from ${JSON.stringify(mockModule)};
import { MCP_CLIENT_VERSION } from ${JSON.stringify(clientModule)};

const fail = (msg) => { console.error("CHILD-FAIL: " + msg); process.exit(1); };

// dir + models.json + tre.json were created by the PARENT (its t.after()
// cleans them up); the child only writes into them.
const dir = ${JSON.stringify(dir)};
const models = ${JSON.stringify(models)};

// In-process fake spawn: a ready server whose close() chain PERMANENTLY
// rejects — models a group that survived the SIGKILL bound.
const mock = new MockMcpServer();
mock.onInbound((l) => {
  const id = l.obj.id;
  if (l.obj.method === "server/discover") {
    mock.respondResult(id, { resultType: "discovery", supportedVersions: [MCP_CLIENT_VERSION] });
  } else if (l.obj.method === "tools/list") {
    mock.respondResult(id, { tools: [] });
  }
});
const state = { closeCalls: 0, killCalls: 0 };
let closeChain = null;
const mcpSpawnFn = async () => ({
  child: { pid: undefined },
  stdin: mock.stdin, stdout: mock.stdout, stderr: mock.stderr,
  close: () => {
    state.closeCalls++;
    if (!closeChain) closeChain = Promise.reject(new Error("group survived the SIGKILL bound (simulated)"));
    return closeChain;
  },
  kill: () => { state.killCalls++; },
  dispose: () => Promise.resolve(),
});

let captured = null;
let errBuf = "";
const sinks = {
  out: { write: () => true },
  err: { write: (s) => { errBuf += s; return true; } },
};
const sessionFile = ${JSON.stringify(join(dir, "refusal-mcp.jsonl"))};
const res = await main(
  ["tui", "--tools", "none", "--models", models, "--cwd", dir, "--session", sessionFile],
  {
    streamFn: () => (async function* () {})(),
    sinks,
    treConfigPath: ${JSON.stringify(join(dir, "tre.json"))},
    mcpSpawnFn,
    sessionHook: (s) => { captured = s; },
  },
);
// The refusal is a clean exit 2 — the rejected teardown is absorbed by
// main()'s outer finally (killAll + warn), never a throw (I3).
if (res !== 2) fail("exit code " + res + " !== 2; stderr=" + errBuf);
if (!/interactive terminal/.test(errBuf)) fail("missing refusal on stderr: " + errBuf);
if (!/cleanup did not confirm/.test(errBuf)) fail("missing unconfirmed-cleanup warning: " + errBuf);
if (state.closeCalls < 1) fail("the refusal never attempted the graceful teardown");
if (state.killCalls < 1) fail("the unconfirmed teardown never escalated to killAll");
if (!captured) fail("the sessionHook never fired");
// The session must be CLOSED despite the teardown rejection (finally-guard).
let appendRejected = false;
try {
  await captured.appendMessage({ role: "user", content: "after the refusal", timestamp: 1 });
} catch (e) {
  appendRejected = /session is closed/.test(String(e));
}
if (!appendRejected) fail("append after the refusal did NOT reject — the session handle leaked");
// NO process.exit — the child must exit on its own. If the rejected
// teardown (or the backstop it deliberately keeps installed) held the
// event loop open, this run would hang until the spawn timeout and FAIL.
console.log("CHILD-OK");
`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    timeout: 60_000,
  });
  assert.equal(r.status, 0, `child failed:\nstderr:\n${r.stderr}\nstdout:\n${r.stdout}`);
  assert.match(r.stdout, /CHILD-OK/);
});

test("main: bare launch on piped stdin → plain REPL (ui auto), exits 0 on EOF", async (t) => {
  // node --test runs with non-TTY stdin; under a real TTY the auto resolver
  // would pick the TUI, so skip there.
  if (process.stdin.isTTY) {
    t.skip("stdin is a TTY");
    return;
  }
  const { dir, models } = await workspace(t);
  const S = mkSinks();
  // Feed one prompt + EOF into the REPL's input — the same burst the e2e
  // harness sends to a piped `tre.` (WS10 s8). An injectable stream (not
  // process.stdin) so multiple REPL tests can run in one process.
  const code = await main(["--tools", "none", "--models", models, "--cwd", dir], {
    streamFn: fakeStream([{ type: "text", text: "hi there" }]),
    sinks: S.sinks,
    stdin: pipedStdin(["say hi\n"]),
  });
  assert.equal(code, 0);
  assert.match(S.err(), /REPL/); // the plain REPL banner, not the Ink TUI
  assert.match(S.out(), /hi there/); // the scripted turn's text was streamed
});

test("stepC-episode-flags: --episode refused outside interactive surfaces (parse)", () => {
  // interactive contexts: accepted
  assert.deepEqual(parseArgs(["--episode", "ep-1"]).errors, []);
  assert.deepEqual(parseArgs(["tui", "--episode", "ep-1"]).errors, []);
  // one-shot prompt context: refused loudly (never silently ignored)
  const oneShot = parseArgs(["run", "say hi", "--episode", "ep-1"]);
  assert.ok(oneShot.errors.some((e) => /--episode\/--episodes-root apply only/.test(e)), JSON.stringify(oneShot.errors));
  // auth subcommand context: refused loudly
  const auth = parseArgs(["auth", "status", "--episode", "ep-1"]);
  assert.ok(auth.errors.some((e) => /--episode\/--episodes-root apply only/.test(e)), JSON.stringify(auth.errors));
  // disc6 m4: --episodes-root alone gets the same guard
  assert.ok(parseArgs(["run", "say hi", "--episodes-root", "/tmp/eps"]).errors.some((e) => /apply only/.test(e)));
  assert.deepEqual(parseArgs(["--episodes-root", "/tmp/eps", "--episode", "ep-1"]).errors, [], "both flags accepted interactively");
});

test("stepC-disc7-m1: delivery-bound one-shot refuses --episode at runtime (both contracts)", async (t) => {
  const { dir, models } = await workspace(t);
  const { createHash } = await import("node:crypto");
  const promptText = "worker task\n";
  const digest = createHash("sha256").update(promptText, "utf8").digest("hex");
  const promptPath = join(dir, "prompts-t1.md");
  await writeFile(promptPath, promptText, "utf8");
  const wkeys = ["TRE_WORKER_PROMPT_PATH", "TRE_WORKER_PROMPT_DIGEST"] as const;
  const prior = new Map(wkeys.map((k) => [k, process.env[k]]));
  try {
    process.env["TRE_WORKER_PROMPT_PATH"] = promptPath;
    process.env["TRE_WORKER_PROMPT_DIGEST"] = digest;
    let streamed = false;
    const S = mkSinks();
    const code = await main(["run", "--tools", "none", "--models", models, "--session", join(dir, "w.jsonl"), "--model", "fake-model", "--episode", "ep-9"], {
      streamFn: (m: unknown, c: unknown, o: unknown) => { streamed = true; return fakeStream([{ type: "text", text: "must not run" }])(m as never, c as never, o as never); },
      sinks: S.sinks,
      workerDir: join(dir, "workers-disc7"),
    });
    assert.equal(code, 2, S.err());
    assert.match(S.err(), /--episode\/--episodes-root apply only/);
    assert.equal(streamed, false, "no model call on refused delivery+episode");
  } finally {
    for (const k of wkeys) { const v = prior.get(k); if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

test("stepC-episode-repl: /episode in the plain REPL renders bound state / honest unbound", async (t) => {
  if (process.stdin.isTTY) {
    t.skip("stdin is a TTY");
    return;
  }
  const { dir, models } = await workspace(t);
  const { mkdirSync, writeFileSync } = await import("node:fs");
  const root = join(dir, "eps");
  mkdirSync(join(root, "ep-9"), { recursive: true });
  writeFileSync(join(root, "ep-9", "state.json"), JSON.stringify({
    schema: "tre-episode-state/1", episodeId: "ep-9", supervisorPid: 7,
    tasks: { t1: { status: "running", attemptId: "t1-a1" } },
  }));
  // bound: full status, then per-task selection
  const S = mkSinks();
  const code = await main(["--tools", "none", "--models", models, "--cwd", dir, "--episode", "ep-9", "--episodes-root", root], {
    streamFn: fakeStream([{ type: "text", text: "unreachable" }]),
    sinks: S.sinks,
    stdin: pipedStdin(["/episode\n", "/episode t1\n", "/episode nope\n", "/episode a\u0001b\n"]),
  });
  assert.equal(code, 0, S.err());
  assert.match(S.err(), /episode ep-9 \(supervisor pid 7\)/);
  assert.match(S.err(), /\n  t1: running attempt t1-a1\n/);
  assert.match(S.err(), /unknown task 'nope'/);
  assert.match(S.err(), /unknown task 'a␦b'/, "REPL arg echo sanitized (disc7 m2)");
  assert.doesNotMatch(S.err(), /unknown task 'a\u0001b'/);
  // unbound: honest line, no crash
  // disc5 B coupling (REPL twin): truncated listing + beyond-cap arg
  const many: Record<string, { status: string }> = {};
  for (let i = 1; i <= 205; i++) many[`t${String(i).padStart(3, "0")}`] = { status: "running" };
  const { writeFileSync: wf2 } = await import("node:fs");
  wf2(join(root, "ep-9", "state.json"), JSON.stringify({ schema: "tre-episode-state/1", episodeId: "ep-9", supervisorPid: 7, tasks: many }));
  const S3 = mkSinks();
  const code3 = await main(["--tools", "none", "--models", models, "--cwd", dir, "--episode", "ep-9", "--episodes-root", root], {
    streamFn: fakeStream([{ type: "text", text: "unreachable" }]),
    sinks: S3.sinks,
    stdin: pipedStdin(["/episode t205\n", "/episode t001\n", "/episode a\u0001b\n"]),
  });
  assert.equal(code3, 0, S3.err());
  assert.match(S3.err(), /beyond the shown cap/, "REPL trailer detection couples to renderer: " + S3.err());
  assert.match(S3.err(), /task 'a␦b' is beyond the shown cap/, "REPL beyond-cap echo sanitized (disc8 R2)");
  assert.doesNotMatch(S3.err(), /task 'a\u0001b'/);
  assert.match(S3.err(), /t001: running/);
  const S2 = mkSinks();
  const code2 = await main(["--tools", "none", "--models", models, "--cwd", dir], {
    streamFn: fakeStream([{ type: "text", text: "unreachable" }]),
    sinks: S2.sinks,
    stdin: pipedStdin(["/episode\n"]),
  });
  assert.equal(code2, 0, S2.err());
  assert.match(S2.err(), /no episode bound/);
});

test("REPL: a line typed while a run is in flight STEERS the loop (not queued as the next prompt)", async (t) => {
  // node --test runs with non-TTY stdin; under a real TTY the auto resolver
  // would pick the TUI, so skip there.
  if (process.stdin.isTTY) {
    t.skip("stdin is a TTY");
    return;
  }
  const { dir, models } = await workspace(t);
  const S = mkSinks();
  // turn 1 (only the seed prompt in context): emit a partial delta, then HANG
  // so the run stays active while the steer line is pushed. turn 2 (the steer
  // is now in context): the steer's reply.
  let signalRunStarted: () => void = () => {};
  const runStarted = new Promise<void>((r) => (signalRunStarted = r));
  let releaseTurn1: () => void = () => {};
  const streamFn: StreamFn = (model, ctx, opts) => {
    if (ctx.messages.length <= 1) {
      // turn 1 — the run is now in flight.
      signalRunStarted();
      const base: AssistantMessage = {
        role: "assistant", content: [], model: model.id, provider: model.provider,
        stopReason: "stop", timestamp: Date.now(),
      };
      return (async function* () {
        yield { type: "start", partial: base };
        yield { type: "text_delta", delta: "working", partial: { ...base, content: [{ type: "text", text: "working" }] } };
        await new Promise<void>((r) => (releaseTurn1 = r)); // hold the turn open
        yield { type: "done", message: { ...base, content: [{ type: "text", text: "working" }], stopReason: "stop" } };
      })();
    }
    // turn 2 — the steer was appended to the context by the loop's drain.
    return fakeStream([{ type: "text", text: "done" }])(model, ctx, opts);
  };
  // stdin: push the prompt, wait until turn 1 has started (the run is now
  // active), THEN push the steer line + release turn 1 + EOF. A plain
  // pipedStdin would push both lines before the run starts, so the steer
  // would be mis-queued as the next prompt.
  const stdin = new Readable({ read: () => {} });
  stdin.push("start work\n");
  void runStarted.then(() => {
    stdin.push("steer me\n"); // processed while active → steered (echoed)
    // Hold turn 1 open long enough that the steer line is DEFINITELY processed
    // (as a steer, not the next prompt) before the run ends — releasing in the
    // same microtask would race the line event against the generator's done.
    setTimeout(() => {
      releaseTurn1(); // end turn 1's hang → the run proceeds to turn 2
      stdin.push(null); // EOF
    }, 50);
  });
  const code = await main(["--tools", "none", "--models", models, "--cwd", dir], {
    streamFn,
    sinks: S.sinks,
    stdin,
  });
  assert.equal(code, 0);
  assert.match(S.err(), /steered into the running turn: steer me/); // the steer was echoed
  assert.match(S.out(), /done/); // the steer's reply was streamed (turn 2 ran)
});

/** A fresh piped REPL stdin (per test) — the shared process.stdin can only
 *  be pushed-to ONCE (EOF), so each REPL test owns its own stream. */
function pipedStdin(lines: string[]): NodeJS.ReadableStream {
  const r = new Readable({ read: () => {} });
  for (const l of lines) r.push(l);
  r.push(null);
  return r;
}

test("A6: REPL /compact forces a compaction (summarizer call + session entry + ✂ line)", async (t) => {
  const { dir, models } = await workspace(t);
  const session = join(dir, "s.jsonl");
  // A LARGE seed prompt: the folded prefix (the seed prompt — the only
  // foldable unit) must be substantial enough that the summary is a strict
  // reduction of it (the marker + summary can't be smaller than a tiny
  // prompt).
  await writeFile(models, JSON.stringify({ default: SMALL_WINDOW.id, models: [SMALL_WINDOW] }));
  await main(["run", "old task " + "y".repeat(3000), "--tools", "none", "--models", models, "--session", session], {
    streamFn: fakeStream([{ type: "text", text: "old answer" }]),
    systemPrompt: PINNED_PROMPT,
  });

  const S = mkSinks();
  // turn 1 (a normal run), then /compact (the silent summarizer call), EOF.
  const code = await main(
    ["--resume", session, "--tools", "none", "--models", models, "--cwd", dir],
    {
      streamFn: fakeStream([
        { type: "text", text: "ok" }, // turn 1
        { type: "text", text: "SUMMARY." }, // the /compact summarizer call
      ]),
      sinks: S.sinks,
      stdin: pipedStdin(["go\n", "/compact\n"]),
      systemPrompt: PINNED_PROMPT,
    },
  );
  assert.equal(code, 0);
  assert.match(S.err(), /✂ context compacted/, "the ✂ line prints like the auto path");
  const replayed = await replaySession(session);
  // [summary, u2, a2] — the folded prefix (u1, a1) became the summary. The
  // headroom (window − maxTokens − slack − overhead − summaryBudget) is
  // NEGATIVE for this tiny window + the real prompt overhead, so the keep
  // plan targets the headroom (not the old 512 floor) and keeps only the
  // minimal atomic suffix — the most recent [user, assistant] unit.
  assert.equal(replayed.context.length, 3);
  const head = replayed.context[0]!;
  assert.equal(head.role, "user");
  if (head.role === "user") {
    assert.match(head.content, /Compaction summary of earlier context/);
    assert.match(head.content, /SUMMARY\./);
  }
  const compact = replayed.entries.find((e) => e.type === "compaction");
  assert.ok(compact, "a compaction entry was appended");
});

test("A6: REPL /compact with --no-compact → disabled note, no summarizer call", async (t) => {
  const { dir, models } = await workspace(t);
  const S = mkSinks();
  let calls = 0;
  const code = await main(
    ["--tools", "none", "--models", models, "--cwd", dir, "--no-compact"],
    {
      streamFn: (m, ctx, o) => {
        calls += 1;
        return fakeStream([{ type: "text", text: "x" }])(m, ctx, o);
      },
      sinks: S.sinks,
      stdin: pipedStdin(["/compact\n"]),
    },
  );
  assert.equal(code, 0);
  assert.match(S.err(), /compaction disabled/);
  assert.equal(calls, 0, "no LLM call");
});

test("A6: REPL /compact with nothing to fold → 'nothing to compact'", async (t) => {
  const { dir, models } = await workspace(t);
  const S = mkSinks();
  let calls = 0;
  const code = await main(["--tools", "none", "--models", models, "--cwd", dir], {
    streamFn: (m, ctx, o) => {
      calls += 1;
      return fakeStream([{ type: "text", text: "x" }])(m, ctx, o);
    },
    sinks: S.sinks,
    stdin: pipedStdin(["/compact\n"]),
  });
  assert.equal(code, 0);
  assert.match(S.err(), /nothing to compact/);
  assert.equal(calls, 0, "no LLM call (the plan check precedes it)");
});

// ─────────────────────────────── printer ───────────────────────────────

test("printEvent: text deltas, tool lines, end diagnostics", () => {
  let out = "";
  let err = "";
  const sinks: PrintSinks = {
    out: { write: (s) => (out += s) },
    err: { write: (s) => (err += s) },
  };
  const evs: AgentEvent[] = [
    { type: "text_delta", delta: "Hel", partial: {} as never },
    { type: "text_delta", delta: "lo", partial: {} as never },
    {
      type: "done",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "Hello" }],
        model: "m",
        provider: "p",
        stopReason: "stop",
        timestamp: 1,
      },
    },
    {
      type: "tool_execution_start",
      toolCall: { type: "toolCall", id: "c1", name: "bash", arguments: { command: "ls -la" } },
    },
    {
      type: "tool_execution_end",
      toolCallId: "c1",
      result: {
        role: "toolResult",
        toolCallId: "c1",
        toolName: "bash",
        content: [{ type: "text", text: "a b c" }],
        timestamp: 2,
      },
    },
    {
      type: "agent_end",
      stopReason: "error",
      messages: [
        {
          role: "assistant",
          content: [],
          model: "m",
          provider: "p",
          stopReason: "error",
          errorMessage: "boom",
          timestamp: 3,
        },
      ],
    },
  ];
  for (const ev of evs) printEvent(ev, sinks);
  assert.equal(out, "Hello\n\n→ bash {\"command\":\"ls -la\"}\n  ✓ a b c\n");
  assert.match(err, /error: boom/);
});

test("printEvent: done with thinking + text → seam marker; pure turns unchanged", () => {
  let out = "";
  const sinks: PrintSinks = {
    out: { write: (s) => (out += s) },
    err: { write: () => {} },
  };
  // Mixed turn: thinking block + text block → one seam line, not a bare newline.
  printEvent(
    {
      type: "done",
      message: {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "hmm, check" },
          { type: "text", text: "ok" },
        ],
        model: "m",
        provider: "p",
        stopReason: "stop",
        timestamp: 1,
      },
    },
    sinks,
  );
  assert.equal(out, "\n· split here (server-assigned channels)\n");
  // Text-only turn: exactly the old behavior (bare newline).
  out = "";
  printEvent(
    {
      type: "done",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "Hello" }],
        model: "m",
        provider: "p",
        stopReason: "stop",
        timestamp: 1,
      },
    },
    sinks,
  );
  assert.equal(out, "\n");
  // Thinking-only turn: nothing printed (no text block → no newline, no seam).
  out = "";
  printEvent(
    {
      type: "done",
      message: {
        role: "assistant",
        content: [{ type: "thinking", thinking: "hmm" }],
        model: "m",
        provider: "p",
        stopReason: "stop",
        timestamp: 1,
      },
    },
    sinks,
  );
  assert.equal(out, "");
  // Empty thinking block + text: no seam (the marker fires only when the
  // thinking block is non-empty — same condition as the TUI).
  out = "";
  printEvent(
    {
      type: "done",
      message: {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "" },
          { type: "text", text: "ok" },
        ],
        model: "m",
        provider: "p",
        stopReason: "stop",
        timestamp: 1,
      },
    },
    sinks,
  );
  assert.equal(out, "\n");
  // Round-3 auditor cycle 1, finding 2: the CLI seam condition must match
  // the TUI exactly — thinking + EMPTY text is not a mixed turn (the TUI
  // renders no seam there), so the CLI prints the plain newline.
  out = "";
  printEvent(
    {
      type: "done",
      message: {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "hmm" },
          { type: "text", text: "" },
        ],
        model: "m",
        provider: "p",
        stopReason: "stop",
        timestamp: 1,
      },
    },
    sinks,
  );
  assert.equal(out, "\n");
});

test("printEvent: budget agent_end → stderr note (resume hint only with a session file)", () => {
  let err = "";
  const sinks: PrintSinks = {
    out: { write: () => {} },
    err: { write: (s) => (err += s) },
  };
  printEvent({ type: "agent_end", stopReason: "budget", maxTurns: 4, messages: [] }, sinks);
  assert.match(err, /budget: max 4 turns reached/);
  assert.doesNotMatch(err, /resume/);

  err = "";
  printEvent(
    { type: "agent_end", stopReason: "budget", maxTurns: 4, messages: [] },
    sinks,
    "/tmp/s.jsonl",
  );
  assert.match(err, /budget: max 4 turns reached \(resume: --resume \/tmp\/s\.jsonl\)/);

  err = "";
  // No maxTurns on the event (defensive) — the note still names the outcome.
  printEvent({ type: "agent_end", stopReason: "budget", messages: [] }, sinks);
  assert.match(err, /budget: turn cap reached/);
});

test("printEvent: D19 — read/write/edit silent on success, denial shown, bash unchanged", () => {
  let out = "";
  const sinks: PrintSinks = {
    out: { write: (s) => (out += s) },
    err: { write: () => {} },
  };
  const tc = (id: string, name: string, args: Record<string, unknown>) =>
    ({ type: "tool_execution_start", toolCall: { type: "toolCall", id, name, arguments: args } }) as AgentEvent;
  const te = (id: string, name: string, text: string, isError?: boolean) =>
    ({
      type: "tool_execution_end",
      toolCallId: id,
      result: { role: "toolResult", toolCallId: id, toolName: name, content: [{ type: "text", text }], isError, timestamp: 1 },
    }) as AgentEvent;
  // Succeeded read/write: no line at all
  for (const ev of [tc("r1", "read", { path: "a.txt" }), te("r1", "read", "file body"), tc("w1", "write", { path: "b.txt" }), te("w1", "write", "ok")]) {
    printEvent(ev, sinks);
  }
  assert.equal(out, "");
  // Denied read: only the ✗ result line (the start line stays suppressed)
  for (const ev of [tc("r2", "read", { path: "/etc/passwd" }), te("r2", "read", "denied: outside the workspace", true)]) {
    printEvent(ev, sinks);
  }
  assert.equal(out, "  ✗ denied: outside the workspace\n");
  // bash is not quiet: start line + success line as before
  for (const ev of [tc("b1", "bash", { command: "ls" }), te("b1", "bash", "a b")]) {
    printEvent(ev, sinks);
  }
  assert.equal(out, "  ✗ denied: outside the workspace\n\n→ bash {\"command\":\"ls\"}\n  ✓ a b\n");
});

test("printEvent: compaction_skipped → reason to stderr", () => {
  // The TUI renders compaction_skipped as a note item (covered in
  // test/tui-state.test.ts); the CLI prints it via printEvent. This pins
  // the printer case: the reason text lands on stderr, not stdout.
  let out = "";
  let err = "";
  const sinks: PrintSinks = {
    out: { write: (s) => (out += s) },
    err: { write: (s) => (err += s) },
  };
  printEvent(
    {
      type: "compaction_skipped",
      reason: "compaction failed and no safe shrink is possible — the next call may exceed the window",
    },
    sinks,
  );
  assert.match(err, /compaction failed and no safe shrink is possible/);
  assert.equal(out, "", "nothing goes to stdout");
});

// ─────────────────────────── one-shot + session ───────────────────────────

test("main one-shot: prompt → streamed text → exit 0, session persisted, final worker status retained", async (t) => {
  const { dir, models } = await workspace(t);
  const workerRegistry = join(dir, "workers");
  const session = join(dir, "s.jsonl");
  const S = mkSinks();
  const code = await main(["run", "say hello", "--tools", "none", "--models", models, "--session", session], {
    streamFn: fakeStream([{ type: "text", text: "Hello there" }]),
    sinks: S.sinks,
    workerDir: workerRegistry,
  });
  assert.equal(code, 0);
  assert.match(S.out(), /Hello there/);
  const workerFiles = (await readdir(workerRegistry)).filter((name) => name.endsWith(".json"));
  assert.equal(workerFiles.length, 1, "one-shot leaves its final worker status in the isolated registry");
  const workers = readWorkerStatuses(workerRegistry);
  assert.equal(workers.length, 1);
  assert.equal(workers[0]?.status, "done");
  assert.equal(workers[0]?.turn, 1);
  assert.equal(workers[0]?.activity, "done");

  const replayed = await replaySession(session);
  assert.equal(replayed.context.length, 2);
  assert.equal(replayed.context[0]!.role, "user");
  if (replayed.context[0]!.role === "user") {
    assert.equal(replayed.context[0]!.content, "say hello");
  }
  assert.equal(replayed.context[1]!.role, "assistant");
  assert.deepEqual(replayed.model, { id: MODEL.id, provider: "fake" });
});

test("stepC-disc8-r1: auditor-delivery one-shot refuses --episode at runtime (twin pin)", async (t) => {
  const { dir, models } = await workspace(t);
  const snapshot = "snapshot-bytes-for-audit\n";
  const { createHash } = await import("node:crypto");
  const digest = `sha256:${createHash("sha256").update(snapshot, "utf8").digest("hex")}`;
  const snapshotPath = join(dir, "a.snapshot");
  const metaPath = join(dir, "a.meta.json");
  await writeFile(snapshotPath, snapshot, "utf8");
  await writeFile(metaPath, JSON.stringify({
    assignmentId: "A1", endpoint: "http://fake.invalid/v1", model: "fake-model", targetDigest: digest, snapshotPath,
  }), "utf8");
  const keys = [
    "TRE_AUDITOR_SNAPSHOT_PATH", "TRE_AUDITOR_META_PATH", "TRE_AUDITOR_TARGET_DIGEST",
    "TRE_AUDITOR_ENDPOINT", "TRE_AUDITOR_ASSIGNMENT_ID",
  ] as const;
  const prior = new Map(keys.map((k) => [k, process.env[k]]));
  try {
    process.env["TRE_AUDITOR_SNAPSHOT_PATH"] = snapshotPath;
    process.env["TRE_AUDITOR_META_PATH"] = metaPath;
    process.env["TRE_AUDITOR_TARGET_DIGEST"] = digest;
    process.env["TRE_AUDITOR_ENDPOINT"] = "http://fake.invalid/v1";
    process.env["TRE_AUDITOR_ASSIGNMENT_ID"] = "A1";
    let streamed = false;
    const S = mkSinks();
    const code = await main(["run", "--tools", "none", "--models", models, "--session", join(dir, "aud-ep.jsonl"), "--model", "fake-model", "--episode", "ep-9"], {
      streamFn: (m: unknown, c: unknown, o: unknown) => { streamed = true; return fakeStream([{ type: "text", text: "must not run" }])(m as never, c as never, o as never); },
      sinks: S.sinks,
      workerDir: join(dir, "workers-disc8"),
    });
    assert.equal(code, 2, S.err());
    assert.match(S.err(), /--episode\/--episodes-root apply only/);
    assert.equal(streamed, false, "no model call on refused auditor delivery+episode");
  } finally {
    for (const k of keys) { const v = prior.get(k); if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

test("main one-shot: auditor env delivery binds the exact snapshot as prompt; mismatch refuses", async (t) => {
  const { dir, models } = await workspace(t);
  const session = join(dir, "auditor.jsonl");
  const snapshot = "snapshot-bytes-for-audit\n";
  const { createHash } = await import("node:crypto");
  const digest = `sha256:${createHash("sha256").update(snapshot, "utf8").digest("hex")}`;
  const snapshotPath = join(dir, "a.snapshot");
  const metaPath = join(dir, "a.meta.json");
  await writeFile(snapshotPath, snapshot, "utf8");
  await writeFile(metaPath, JSON.stringify({
    assignmentId: "A1", endpoint: "http://fake.invalid/v1", model: "fake-model", targetDigest: digest, snapshotPath,
  }), "utf8");
  const keys = [
    "TRE_AUDITOR_SNAPSHOT_PATH", "TRE_AUDITOR_META_PATH", "TRE_AUDITOR_TARGET_DIGEST",
    "TRE_AUDITOR_ENDPOINT", "TRE_AUDITOR_ASSIGNMENT_ID",
  ] as const;
  const prior = new Map(keys.map((k) => [k, process.env[k]]));
  const S = mkSinks();
  try {
    process.env["TRE_AUDITOR_SNAPSHOT_PATH"] = snapshotPath;
    process.env["TRE_AUDITOR_META_PATH"] = metaPath;
    process.env["TRE_AUDITOR_TARGET_DIGEST"] = digest;
    process.env["TRE_AUDITOR_ENDPOINT"] = "http://fake.invalid/v1";
    process.env["TRE_AUDITOR_ASSIGNMENT_ID"] = "A1";
    const code = await main(["run", "--tools", "none", "--models", models, "--session", session, "--model", "fake-model"], {
      streamFn: fakeStream([{ type: "text", text: "reviewed" }]),
      sinks: S.sinks,
      workerDir: join(dir, "workers"),
    });
    assert.equal(code, 0, S.err());
    const replayed = await replaySession(session);
    assert.equal(replayed.context[0]?.role, "user");
    if (replayed.context[0]?.role === "user") assert.equal(replayed.context[0].content, snapshot);

    // Tampered bytes no longer bind to the declared digest: fail closed.
    await writeFile(snapshotPath, "tampered\n", "utf8");
    const S2 = mkSinks();
    const bad = await main(["run", "--tools", "none", "--models", models, "--session", join(dir, "bad.jsonl"), "--model", "fake-model"], {
      streamFn: fakeStream([{ type: "text", text: "must not run" }]),
      sinks: S2.sinks,
      workerDir: join(dir, "workers2"),
    });
    assert.equal(bad, 2);
    assert.match(S2.err(), /auditor snapshot delivery/);
    assert.equal(S2.out(), "", "mismatched delivery must not reach the model");
  } finally {
    for (const k of keys) {
      const v = prior.get(k);
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
});

test("stepA-worker-delivery: worker prompt env binds the exact prompt-file bytes as the one-shot prompt; tamper/resume refuse", async (t) => {
  // Step A: ordinary managed workers receive their task prompt via
  // TRE_WORKER_PROMPT_PATH + TRE_WORKER_PROMPT_DIGEST (the host
  // resolves graph promptRef the same way auditors get snapshots).
  // The CLI must use exactly those bytes as the turn prompt — this
  // is what was missing (REPL spawn with an empty session).
  const { dir, models } = await workspace(t);
  const session = join(dir, "worker.jsonl");
  const promptText = "worker task: prune audit files\n";
  const { createHash } = await import("node:crypto");
  const digest = createHash("sha256").update(promptText, "utf8").digest("hex");
  const promptPath = join(dir, "prompts-t1.md");
  await writeFile(promptPath, promptText, "utf8");
  const keys = ["TRE_WORKER_PROMPT_PATH", "TRE_WORKER_PROMPT_DIGEST"] as const;
  const prior = new Map(keys.map((k) => [k, process.env[k]]));
  try {
    process.env["TRE_WORKER_PROMPT_PATH"] = promptPath;
    process.env["TRE_WORKER_PROMPT_DIGEST"] = digest;
    const S = mkSinks();
    const code = await main(["run", "--tools", "none", "--models", models, "--session", session, "--model", "fake-model"], {
      streamFn: fakeStream([{ type: "text", text: "done" }]),
      sinks: S.sinks,
      workerDir: join(dir, "workers"),
    });
    assert.equal(code, 0, S.err());
    const replayed = await replaySession(session);
    assert.equal(replayed.context[0]?.role, "user");
    if (replayed.context[0]?.role === "user") assert.equal(replayed.context[0].content, promptText);

    // Tampered bytes no longer bind to the declared digest: fail closed.
    // (Re-arm: the happy-path run scrubbed the delivery env — F4.)
    process.env["TRE_WORKER_PROMPT_PATH"] = promptPath;
    process.env["TRE_WORKER_PROMPT_DIGEST"] = digest;
    await writeFile(promptPath, "tampered\n", "utf8");
    const S2 = mkSinks();
    let streamed2 = false;
    const bad = await main(["run", "--tools", "none", "--models", models, "--session", join(dir, "bad.jsonl"), "--model", "fake-model"], {
      streamFn: (model, ctx, opts) => { streamed2 = true; return fakeStream([{ type: "text", text: "must not run" }])(model, ctx, opts); },
      sinks: S2.sinks,
      workerDir: join(dir, "workers2"),
    });
    assert.equal(bad, 2);
    assert.match(S2.err(), /worker prompt delivery/);
    assert.equal(S2.out(), "", "mismatched worker delivery must not reach the model");
    assert.equal(streamed2, false, "no provider call on worker-prompt mismatch");

    // Resume with delivery env refuses: the prompt binds once, at
    // first spawn; a resumed session replays its transcript.
    await writeFile(promptPath, promptText, "utf8");
    const S3 = mkSinks();
    const badResume = await main(["run", "--tools", "none", "--models", models, "--resume", session, "--model", "fake-model"], {
      streamFn: fakeStream([{ type: "text", text: "must not run" }]),
      sinks: S3.sinks,
      workerDir: join(dir, "workers3"),
    });
    assert.equal(badResume, 2);
    assert.match(S3.err(), /worker prompt delivery.*resume|resume.*worker prompt delivery/);
    // Partial env (path only) refuses: incomplete delivery.
    delete process.env["TRE_WORKER_PROMPT_DIGEST"];
    const S4 = mkSinks();
    const partial = await main(["run", "--tools", "none", "--models", models, "--session", join(dir, "partial.jsonl"), "--model", "fake-model"], {
      streamFn: fakeStream([{ type: "text", text: "must not run" }]),
      sinks: S4.sinks,
      workerDir: join(dir, "workers4"),
    });
    assert.equal(partial, 2);
    assert.match(S4.err(), /worker prompt delivery/);
    process.env["TRE_WORKER_PROMPT_DIGEST"] = digest;
    // Both contracts present refuses (ambiguous delivery authority):
    // a COMPLETE auditor env, so the refusal is the both-check itself,
    // not the auditor-incomplete arm that runs first.
    const audSnapshot = "auditor-snapshot\n";
    const audDigest = `sha256:${createHash("sha256").update(audSnapshot, "utf8").digest("hex")}`;
    const audSnapPath = join(dir, "both.snapshot");
    await writeFile(audSnapPath, audSnapshot, "utf8");
    await writeFile(join(dir, "both.meta.json"), JSON.stringify({
      assignmentId: "A1", endpoint: "http://fake.invalid/v1", model: "fake-model", targetDigest: audDigest, snapshotPath: audSnapPath,
    }), "utf8");
    process.env["TRE_AUDITOR_SNAPSHOT_PATH"] = audSnapPath;
    process.env["TRE_AUDITOR_META_PATH"] = join(dir, "both.meta.json");
    process.env["TRE_AUDITOR_TARGET_DIGEST"] = audDigest;
    process.env["TRE_AUDITOR_ENDPOINT"] = "http://fake.invalid/v1";
    process.env["TRE_AUDITOR_ASSIGNMENT_ID"] = "A1";
    const S5 = mkSinks();
    const both = await main(["run", "--tools", "none", "--models", models, "--session", join(dir, "both.jsonl"), "--model", "fake-model"], {
      streamFn: fakeStream([{ type: "text", text: "must not run" }]),
      sinks: S5.sinks,
      workerDir: join(dir, "workers5"),
    });
    assert.equal(both, 2);
    assert.match(S5.err(), /worker prompt delivery conflicts with auditor/);

    delete process.env["TRE_AUDITOR_SNAPSHOT_PATH"];
    delete process.env["TRE_AUDITOR_META_PATH"];
    delete process.env["TRE_AUDITOR_TARGET_DIGEST"];
    delete process.env["TRE_AUDITOR_ENDPOINT"];
    delete process.env["TRE_AUDITOR_ASSIGNMENT_ID"];
    // Pressure cycle 2 minor: auth subcommands are exempt from
    // delivery validation — stray TRE_WORKER_* env must not brick
    // `auth status` (which dispatches before model loading).
    const S8 = mkSinks();
    const authCode = await main(["auth", "status"], { sinks: S8.sinks, workerDir: join(dir, "workers8") });
    assert.equal(authCode, 0, S8.err());
    // Re-arm delivery env (the happy-path run above scrubbed it).
    process.env["TRE_WORKER_PROMPT_PATH"] = promptPath;
    process.env["TRE_WORKER_PROMPT_DIGEST"] = digest;
    // Pressure MAJOR-2: delivery against an already-bound session
    // (retry re-delivery onto a replayed transcript) refuses.
    const S6 = mkSinks();
    const redeliver = await main(["run", "--tools", "none", "--models", models, "--session", session, "--model", "fake-model"], {
      streamFn: fakeStream([{ type: "text", text: "must not run" }]),
      sinks: S6.sinks,
      workerDir: join(dir, "workers6"),
    });
    assert.equal(redeliver, 2);
    assert.match(S6.err(), /already bound a prompt/);
    // Empty prompt file refuses (no vacuous first turn).
    // (Re-arm again: the torn-create run above scrubbed on success.)
    process.env["TRE_WORKER_PROMPT_PATH"] = promptPath;
    await writeFile(promptPath, "", "utf8");
    const emptyDigest = createHash("sha256").update("", "utf8").digest("hex");
    process.env["TRE_WORKER_PROMPT_DIGEST"] = emptyDigest;
    const S7 = mkSinks();
    const emptyRun = await main(["run", "--tools", "none", "--models", models, "--session", join(dir, "empty.jsonl"), "--model", "fake-model"], {
      streamFn: fakeStream([{ type: "text", text: "must not run" }]),
      sinks: S7.sinks,
      workerDir: join(dir, "workers7"),
    });
    assert.equal(emptyRun, 2);
    assert.match(S7.err(), /worker prompt delivery is empty/);
    process.env["TRE_WORKER_PROMPT_DIGEST"] = digest;
    // Pressure F1: torn-create session file (0-byte) under delivery
    // is quarantined and bound fresh — not bricked forever.
    // (Restore prompt bytes + re-arm env: empty arm above emptied it,
    // and its refusal did not scrub.)
    await writeFile(promptPath, promptText, "utf8");
    process.env["TRE_WORKER_PROMPT_PATH"] = promptPath;
    process.env["TRE_WORKER_PROMPT_DIGEST"] = digest;
    const tornSession = join(dir, "torn.jsonl");
    await writeFile(tornSession, "", "utf8");
    const S9 = mkSinks();
    const tornRun = await main(["run", "--tools", "none", "--models", models, "--session", tornSession, "--model", "fake-model"], {
      streamFn: fakeStream([{ type: "text", text: "recovered" }]),
      sinks: S9.sinks,
      workerDir: join(dir, "workers9"),
    });
    assert.equal(tornRun, 0, S9.err());
    const tornReplay = await replaySession(tornSession);
    assert.equal(tornReplay.context[0]?.role, "user");
    if (tornReplay.context[0]?.role === "user") assert.equal(tornReplay.context[0].content, promptText);
    // Pressure F4: delivery env is scrubbed from process.env after
    // binding, so nested tre. launches do not inherit the contract.
    assert.equal(process.env["TRE_WORKER_PROMPT_PATH"], undefined, "worker prompt env scrubbed after binding");
    assert.equal(process.env["TRE_WORKER_PROMPT_DIGEST"], undefined, "worker prompt digest scrubbed after binding");
    // Re-arm for the F3 arm below (scrubbed by the torn run).
    process.env["TRE_WORKER_PROMPT_PATH"] = promptPath;
    process.env["TRE_WORKER_PROMPT_DIGEST"] = digest;
    // Pressure F3: delivery + tui refuses (prompt would be discarded).
    const S10 = mkSinks();
    const tuiRun = await main(["run", "tui", "--tools", "none", "--models", models, "--session", join(dir, "tui.jsonl"), "--model", "fake-model"], {
      streamFn: fakeStream([{ type: "text", text: "must not run" }]),
      sinks: S10.sinks,
      workerDir: join(dir, "workers10"),
    });
    assert.equal(tuiRun, 2);
    assert.match(S10.err(), /worker prompt delivery with the TUI refused/);
    // Pressure F3 residual (cycle-5 pin): ui=auto on a TTY resolves to
    // the TUI later, so delivery refuses there too — not just the
    // explicit `tui` form. Stub isTTY for this arm only.
    process.env["TRE_WORKER_PROMPT_PATH"] = promptPath;
    process.env["TRE_WORKER_PROMPT_DIGEST"] = digest;
    const priorIsTTY = process.stdin.isTTY;
    try {
      (process.stdin as { isTTY?: boolean }).isTTY = true;
      const S11 = mkSinks();
      const autoTuiRun = await main(["run", "--tools", "none", "--models", models, "--session", join(dir, "autotui.jsonl"), "--model", "fake-model"], {
        streamFn: fakeStream([{ type: "text", text: "must not run" }]),
        sinks: S11.sinks,
        workerDir: join(dir, "workers11"),
      });
      assert.equal(autoTuiRun, 2);
      assert.match(S11.err(), /worker prompt delivery with the TUI refused/);
    } finally {
      if (priorIsTTY === undefined) delete (process.stdin as { isTTY?: boolean }).isTTY;
      else (process.stdin as { isTTY?: boolean }).isTTY = priorIsTTY;
    }
  } finally {
    for (const k of keys) {
      const v = prior.get(k);
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
});

test("main one-shot: auditor assignment endpoint != resolved model endpoint refuses (R4 provenance)", async (t) => {
  const { dir, models } = await workspace(t);
  const snapshot = "snapshot-bytes-for-audit\n";
  const { createHash } = await import("node:crypto");
  const digest = `sha256:${createHash("sha256").update(snapshot, "utf8").digest("hex")}`;
  const snapshotPath = join(dir, "a.snapshot");
  const metaPath = join(dir, "a.meta.json");
  await writeFile(snapshotPath, snapshot, "utf8");
  // Env and meta AGREE with each other (E1) but the catalog model
  // fake-model actually calls E2 (MODEL.baseUrl). Provenance must
  // bind the assignment to the resolved endpoint, not to itself.
  const declaredEndpoint = "http://declared.invalid/v1";
  await writeFile(metaPath, JSON.stringify({
    assignmentId: "A1", endpoint: declaredEndpoint, model: "fake-model", targetDigest: digest, snapshotPath,
  }), "utf8");
  const keys = [
    "TRE_AUDITOR_SNAPSHOT_PATH", "TRE_AUDITOR_META_PATH", "TRE_AUDITOR_TARGET_DIGEST",
    "TRE_AUDITOR_ENDPOINT", "TRE_AUDITOR_ASSIGNMENT_ID",
  ] as const;
  const prior = new Map(keys.map((k) => [k, process.env[k]]));
  const S = mkSinks();
  try {
    process.env["TRE_AUDITOR_SNAPSHOT_PATH"] = snapshotPath;
    process.env["TRE_AUDITOR_META_PATH"] = metaPath;
    process.env["TRE_AUDITOR_TARGET_DIGEST"] = digest;
    process.env["TRE_AUDITOR_ENDPOINT"] = declaredEndpoint;
    process.env["TRE_AUDITOR_ASSIGNMENT_ID"] = "A1";
    let streamed = false;
    const inner = fakeStream([{ type: "text", text: "must not run" }]);
    const code = await main(["run", "--tools", "none", "--models", models, "--session", join(dir, "auditor.jsonl"), "--model", "fake-model"], {
      streamFn: (model, ctx, opts) => { streamed = true; return inner(model, ctx, opts); },
      sinks: S.sinks,
      workerDir: join(dir, "workers"),
    });
    assert.equal(code, 2, S.err());
    assert.match(S.err(), /auditor endpoint binding refused/);
    assert.match(S.err(), /declared\.invalid/);
    assert.equal(S.out(), "", "endpoint-mismatched delivery must not reach the model");
    assert.equal(streamed, false, "no provider call on endpoint mismatch");
  } finally {
    for (const k of keys) {
      const v = prior.get(k);
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
});

test("main one-shot: a HUNG background pricing fetch is aborted on exit (can't hold the process open)", async (t) => {
  const { dir, models } = await workspace(t);
  const home = await fakeHome(t); // isolated home → no pre-existing price cache → the fetch is attempted
  const S = mkSinks();
  // A fetch that hangs until its signal aborts (a hung connection). A real
  // fetch REJECTS on abort, so the mock must too (otherwise the promise
  // would stay pending and keep the test process alive).
  let aborted = false;
  const hang: typeof fetch = (_input, init) =>
    new Promise<Response>((_resolve, reject) => {
      const s = init?.signal;
      if (!s) return; // no signal → hang forever (the bug this test guards against)
      // The abort is observed either at start (signal already aborted) or
      // mid-flight (listener fires) — both mean main() aborted the fetch.
      const onAbort = (): void => { aborted = true; reject(new Error("aborted")); };
      if (s.aborted) { onAbort(); return; }
      s.addEventListener("abort", onAbort, { once: true });
    });
  const code = await main(["run", "hi", "--tools", "none", "--models", models], {
    streamFn: fakeStream([{ type: "text", text: "ok" }]),
    sinks: S.sinks,
    home,
    workerDir: join(dir, "workers"),
    pricesFetch: hang,
  });
  assert.equal(code, 0);
  // The pricing fetch is fire-and-forget (an un-awaited import().then), so it
  // may not have started by the time main() returns. The abort already fired in
  // main()'s finally, so the fetch starts (or would start) with an aborted
  // signal — poll a few event-loop ticks for that outcome to surface.
  for (let i = 0; i < 100 && !aborted; i++) {
    await new Promise((r) => setImmediate(r));
  }
  assert.equal(aborted, true, "main() aborts the background pricing fetch on exit");
});

test("--session-auto + --session → exit 2 conflict, no session file created (D20)", async (t) => {
  const { dir, models } = await workspace(t);
  const S = mkSinks();
  const code = await main(
    ["run", "hi", "--tools", "none", "--models", models, "--session-auto", "--session", join(dir, "s.jsonl")],
    { sinks: S.sinks },
  );
  assert.equal(code, 2);
  assert.match(S.err(), /conflict/);
  // The parse conflict is rejected BEFORE any session file exists.
  const { existsSync } = await import("node:fs");
  assert.ok(!existsSync(join(dir, "s.jsonl")));
});

test("main one-shot: real bash tool round-trip, 4-message session", async (t) => {
  const { dir, models } = await workspace(t);
  const session = join(dir, "s.jsonl");
  const streamFn = fakeStream([
    { type: "toolcall", calls: [{ name: "bash", args: { command: "echo roundtrip-ok" } }] },
    { type: "text", text: "done" },
  ]);
  const S = mkSinks();
  const code = await main(["run", "list files", "--tools", "bash", "--yes", "--models", models, "--session", session], {
    streamFn,
    sinks: S.sinks,
  });
  assert.equal(code, 0);
  assert.match(S.out(), /→ bash/);
  assert.match(S.out(), /roundtrip-ok/);

  const replayed = await replaySession(session);
  const roles = replayed.context.map((m) => m.role);
  assert.deepEqual(roles, ["user", "assistant", "toolResult", "assistant"]);
  const tr = replayed.context[2]!;
  assert.equal(tr.role, "toolResult");
  if (tr.role === "toolResult") {
    assert.equal(tr.toolName, "bash");
    assert.match(tr.content.map((c) => c.text).join(" "), /roundtrip-ok/);
  }
});

test("main --resume: second run is seeded with the replayed context", async (t) => {
  const { dir, models } = await workspace(t);
  const session = join(dir, "s.jsonl");
  await main(["run", "first", "--tools", "none", "--models", models, "--session", session], {
    streamFn: fakeStream([{ type: "text", text: "one" }]),
  });
  const seen: number[] = [];
  const resumable = fakeStream([{ type: "text", text: "two" }]);
  const streamFn: typeof resumable = (model, ctx, opts) => {
    seen.push(ctx.messages.length);
    return resumable(model, ctx, opts);
  };
  const S = mkSinks();
  const code = await main(["run", "second", "--resume", session, "--models", models], {
    streamFn,
    sinks: S.sinks,
  });
  assert.equal(code, 0);
  assert.match(S.err(), /resumed .*: 2 context message/);
  // The first LLM call of the resumed run sees [u1, a1, u2] = 3 messages.
  assert.equal(seen[0], 3);
  const replayed = await replaySession(session);
  assert.equal(replayed.context.length, 4);
  assert.deepEqual(
    replayed.context.map((m) => (m.role === "user" ? m.content : m.role)),
    ["first", "assistant", "second", "assistant"],
  );
});

test("main --resume on a missing file: exit 2, no crash", async (t) => {
  const { dir, models } = await workspace(t);
  const S = mkSinks();
  const code = await main(["run", "x", "--resume", join(dir, "nope.jsonl"), "--models", models], {
    streamFn: fakeStream([{ type: "text", text: "no" }]),
    sinks: S.sinks,
  });
  assert.equal(code, 2);
  assert.match(S.err(), /session/);
});

test("main: --resume via a symlink keys the subtask list to the TARGET path", async (t) => {
  // The audit finding: path.resolve alone would key the symlink spelling to
  // a different subtask list than the target. The driver canonicalizes
  // (realpath), so a run resumed THROUGH the symlink writes its list under
  // the target's key.
  const home = await fakeHome(t);
  const { dir, models } = await workspace(t);
  const real = join(dir, "real.jsonl");
  const link = join(dir, "link.jsonl");
  // First run creates the session at the real path (a valid session file).
  await main(["run", "first", "--tools", "none", "--models", models, "--session", real], {
    streamFn: fakeStream([{ type: "text", text: "one" }]),
    sinks: mkSinks().sinks,
    home,
  });
  await symlink(real, link);
  // Second run resumes THROUGH the symlink and records a subtask.
  const streamFn = fakeStream([
    { type: "toolcall", calls: [{ name: "subtask", args: { action: "create", items: ["a"] } }] },
    { type: "text", text: "done" },
  ]);
  const S = mkSinks();
  const code = await main(["run", "second", "--tools", "subtask", "--yes", "--models", models, "--resume", link], {
    streamFn,
    sinks: S.sinks,
    home,
  });
  assert.equal(code, 0);
  const subDir = subtaskDir(home);
  const entries = await readdir(subDir);
  // The list must be keyed by the canonical (target) path — NOT the symlink
  // spelling. (On macOS the tmp dir itself is a symlink, so the canonical
  // form of `real` differs from the input spelling — canonicalize both
  // sides.)
  const targetKey = subtaskKey(canonicalSessionPath(real));
  assert.ok(
    entries.includes(`${targetKey}.json`),
    `list file is keyed by the canonical TARGET path (got: ${entries.join(", ")})`,
  );
  assert.notEqual(targetKey, subtaskKey(link), "the symlink spelling would key differently");
  assert.ok(!entries.includes(`${subtaskKey(link)}.json`), "no list file under the symlink spelling");
});

test("main: provider error is data — exit 1, error printed, failed worker status retained", async (t) => {
  const { dir, models } = await workspace(t);
  const workerRegistry = join(dir, "workers");
  const S = mkSinks();
  const code = await main(["run", "x", "--tools", "none", "--models", models], {
    streamFn: fakeStream([{ type: "error", message: "boom" }]),
    sinks: S.sinks,
    workerDir: workerRegistry,
  });
  assert.equal(code, 1);
  assert.match(S.err(), /error: boom/);
  const workers = readWorkerStatuses(workerRegistry);
  assert.equal(workers.length, 1);
  assert.equal(workers[0]?.status, "failed");
  assert.equal(workers[0]?.activity, "error");
});

test("main: turn cap hit → budget note on stderr, exit 3", async (t) => {
  const { dir, models } = await workspace(t);
  const session = join(dir, "s.jsonl");
  const S = mkSinks();
  const code = await main(
    ["run", "x", "--tools", "none", "--max-turns", "1", "--max-continuations", "0",
     "--models", models, "--session", session],
    {
      streamFn: fakeStream([
        // The model wants another round; the cap breaks the loop first.
        // --max-continuations 0 pins the pre-C26 hard-stop (C26's default
        // would auto-continue — and this identical-batch model would trip
        // loop detection on the 3rd repeat instead).
        { type: "toolcall", calls: [{ name: "ghost", args: {} }] },
        { type: "text", text: "never reached" },
      ]),
      sinks: S.sinks,
    },
  );
  assert.equal(code, 3);
  assert.match(S.err(), /budget: max 1 turns reached/);
  assert.match(S.err(), /\(resume: --resume .+s\.jsonl\)/);
});

test("main: C26 — default auto-continue: budget note on stderr, run continues", async (t) => {
  const { dir, models } = await workspace(t);
  // Isolate from the machine's tre.json: the assertion is on the DEFAULT
  // continuation count (4 cycles), so the CWD walk-up must not leak a
  // personal maxContinuations (or extraRoots) into main().
  const treConfig = join(dir, "tre.json");
  await writeFile(treConfig, JSON.stringify({ extraRoots: [] }));
  const S = mkSinks();
  const code = await main(
    ["run", "x", "--tools", "none", "--max-turns", "1", "--models", models],
    {
      streamFn: fakeStream([
        { type: "toolcall", calls: [{ name: "ghost", args: { n: 1 } }] },
        { type: "toolcall", calls: [{ name: "ghost", args: { n: 2 } }] },
        { type: "text", text: "done after the continuation" },
      ]),
      sinks: S.sinks,
      treConfigPath: treConfig,
    },
  );
  assert.equal(code, 0, "the run completes past the first budget hit");
  assert.match(S.err(), /turn budget \(1\) reached — continuing \(cycle 1\/4\)/);
  assert.doesNotMatch(S.err(), /budget: max 1 turns reached/);
});

test("main: C26 — every continuation spent → budget note names cycles, exit 3", async (t) => {
  const { dir, models } = await workspace(t);
  const S = mkSinks();
  const code = await main(
    ["run", "x", "--tools", "none", "--max-turns", "1", "--max-continuations", "1", "--models", models],
    {
      streamFn: fakeStream(
        Array.from({ length: 5 }, (_, i) => ({
          type: "toolcall",
          calls: [{ name: "ghost", args: { n: i } }],
        })),
      ),
      sinks: S.sinks,
    },
  );
  assert.equal(code, 3);
  assert.match(S.err(), /turn budget \(1\) reached — continuing \(cycle 1\/2\)/);
  assert.match(S.err(), /budget: max 1 turns × 2 cycles reached/);
});

test("main: C24 — no --max-turns → cap DERIVED from the model (guard stays on)", async (t) => {
  // A model whose derived cap is the floor (64): 1000-window / 16000-output
  // → 1000/16000 × 10 = 0.625 → floored to 64. The model loops forever (a
  // tool call every turn), so the run must STOP at the DERIVED 64 with
  // stopReason "budget" and exit 3 — proving the guard is on even though the
  // user passed no --max-turns.
  const { dir } = await workspace(t);
  const smallModel: ModelConfig = { ...MODEL, id: "small-model", contextWindow: 1000, maxTokens: 16000 };
  const models = join(dir, "models.json");
  await writeFile(models, JSON.stringify({ default: smallModel.id, models: [smallModel] }));
  const derived = deriveMaxTurns(smallModel.contextWindow, smallModel.maxTokens);
  assert.equal(derived, 64, "sanity: this model's derived cap is the floor");

  const S = mkSinks();
  const code = await main(
    ["run", "x", "--tools", "none", "--max-continuations", "0", "--models", models], // NO --max-turns
    {
      // Distinct args per turn so C26 loop detection (identical batch 3×)
      // never fires; --max-continuations 0 pins the pre-C26 hard stop so
      // the test isolates the DERIVED CAP, not the auto-continue.
      streamFn: fakeStream(
        Array.from({ length: 70 }, (_, i) => ({
          type: "toolcall",
          calls: [{ name: "ghost", args: { n: i } }],
        })),
      ),
      sinks: S.sinks,
    },
  );
  assert.equal(code, 3, "the derived cap is an explicit budget outcome (exit 3)");
  assert.match(S.err(), new RegExp(`budget: max ${derived} turns reached`));
});

test("main: bad model id / missing models file → exit 2", async (t) => {
  const { dir, models } = await workspace(t);
  const code1 = await main(["run", "x", "--model", "nope", "--models", models], {
    streamFn: fakeStream([{ type: "text", text: "x" }]),
    sinks: mkSinks().sinks,
  });
  assert.equal(code1, 2);
  const code2 = await main(["run", "x", "--models", join(dir, "missing.json")], {
    streamFn: fakeStream([{ type: "text", text: "x" }]),
    sinks: mkSinks().sinks,
  });
  assert.equal(code2, 2);
});

// ─────────────────────── startup config guide (deployability) ───────────────────────

test("main: no models.json → step-by-step config guide (REQUIRED/NEEDED), exit 2", async (t) => {
  const { dir } = await workspace(t);
  const S = mkSinks();
  const code = await main(["run", "x", "--models", join(dir, "missing.json")], {
    streamFn: fakeStream([{ type: "text", text: "x" }]),
    sinks: S.sinks,
  });
  assert.equal(code, 2);
  const err = S.err();
  assert.match(err, /none is configured yet/);
  assert.match(err, /REQUIRED/);
  assert.match(err, /baseUrl — NEEDED/);
  assert.match(err, /OPTIONAL/);
  assert.match(err, /apiKey — \(unset\)/);
});

test("main: models.json with blank baseUrl → adaptive guide (populated shown, baseUrl NEEDED), exit 2", async (t) => {
  const { dir } = await workspace(t);
  const models = join(dir, "models.json");
  await writeFile(
    models,
    JSON.stringify({
      default: "m1",
      models: [{ id: "m1", provider: "vks", contextWindow: 131072, maxTokens: 32768, temperature: 0.6 }],
    }),
  );
  const S = mkSinks();
  const code = await main(["run", "x", "--models", models], {
    streamFn: fakeStream([{ type: "text", text: "x" }]),
    sinks: S.sinks,
  });
  assert.equal(code, 2);
  const err = S.err();
  // Populated fields are shown with their values…
  assert.match(err, /id — populated: "m1"/);
  assert.match(err, /provider — populated: "vks"/);
  assert.match(err, /contextWindow — populated: 131072/);
  assert.match(err, /temperature — populated: 0.6/);
  // …and the missing endpoint field is NEEDED.
  assert.match(err, /baseUrl — NEEDED/);
});

test("main: models.json WITH a baseUrl → no guide (proceeds to run)", async (t) => {
  const { dir, models } = await workspace(t);
  const S = mkSinks();
  const code = await main(["run", "say hi", "--tools", "none", "--models", models], {
    streamFn: fakeStream([{ type: "text", text: "hi" }]),
    sinks: S.sinks,
  });
  assert.equal(code, 0);
  // A configured endpoint never triggers the setup guide.
  assert.doesNotMatch(S.err(), /none is configured yet/);
});

// ─────────────────────── mid-run kill keeps the prompt ───────────────────────

/** A stream that emits a partial, then hangs until the signal aborts (kill). */
function hangingStream(): StreamFn {
  return (model, _ctx, opts) =>
    (async function* () {
      const base: AssistantMessage = {
        role: "assistant",
        content: [],
        model: model.id,
        provider: model.provider,
        stopReason: "stop",
        timestamp: Date.now(),
      };
      yield { type: "start", partial: base };
      const partial: AssistantMessage = {
        ...base,
        content: [{ type: "text", text: "par" }],
      };
      yield { type: "text_delta", delta: "par", partial };
      await new Promise<void>((r) =>
        opts.signal.addEventListener("abort", () => r(), { once: true }),
      );
      yield { type: "done", message: { ...partial, stopReason: "aborted" } };
    })();
}

test("kill mid-run: prompt persisted before the run, partial kept on abort", async (t) => {
  const { dir } = await workspace(t);
  const sessionPath = join(dir, "s.jsonl");
  const session = await Session.create(sessionPath, {
    cwd: dir,
    model: { id: MODEL.id, provider: "fake" },
  });
  t.after(() => session.close());
  const silent: PrintSinks = { out: { write: () => true }, err: { write: () => true } };

  const controller = new AbortController();
  const pending = runTurn({
    model: MODEL,
    systemPrompt: "sys",
    tools: [],
    streamFn: hangingStream(),
    controller,
    context: [],
    session,
    prompt: "prompt that outlives the kill",
    sinks: silent,
    maxTurns: 8,
  });
  // Let the run start (user message appended, stream hung), then kill it.
  await new Promise((r) => setTimeout(r, 50));
  controller.abort();
  const { outcome } = await pending;
  assert.equal(outcome.stopReason, "aborted");

  const replayed = await replaySession(sessionPath);
  // user (persisted pre-run) + aborted partial (the loop keeps it, WS2).
  assert.equal(replayed.context.length, 2);
  assert.equal(replayed.context[0]!.role, "user");
  if (replayed.context[0]!.role === "user") {
    assert.equal(replayed.context[0]!.content, "prompt that outlives the kill");
  }
  assert.equal(replayed.context[1]!.role, "assistant");
  const asst = replayed.context[1]!;
  if (asst.role === "assistant") assert.equal(asst.stopReason, "aborted");
});

test("steering: a steer typed during a run is answered (keep-alive) and persisted to the session", async (t) => {
  const { dir } = await workspace(t);
  const sessionPath = join(dir, "s.jsonl");
  const session = await Session.create(sessionPath, {
    cwd: dir,
    model: { id: MODEL.id, provider: "fake" },
  });
  t.after(() => session.close());
  const silent: PrintSinks = { out: { write: () => true }, err: { write: () => true } };

  const q: { list: string[] } = { list: [] };
  const steeringQueue = {
    push: (text: string) => q.list.push(text),
    drain: () => {
      const out = q.list;
      q.list = [];
      return out;
    },
  };

  // Turn 1: the stream starts, the user's steer arrives MID-turn (after the
  // per-turn drain), then the model finishes text-only — the pending steer
  // must keep the run alive for a turn-2 answer.
  let turn = 0;
  const streamFn: StreamFn = (model, _ctx, _opts) =>
    (async function* () {
      turn++;
      const base: AssistantMessage = {
        role: "assistant",
        content: [],
        model: model.id,
        provider: model.provider,
        stopReason: "stop",
        timestamp: Date.now(),
      };
      yield { type: "start", partial: base };
      if (turn === 1) steeringQueue.push("steer me left");
      const text = turn === 1 ? "turn one" : "steering received";
      const partial: AssistantMessage = {
        ...base,
        content: [{ type: "text", text }],
      };
      yield { type: "text_delta", delta: text, partial };
      yield { type: "done", message: partial };
    })();

  const { outcome, context } = await runTurn({
    model: MODEL,
    systemPrompt: "sys",
    tools: [],
    streamFn,
    controller: new AbortController(),
    context: [],
    session,
    prompt: "start the run",
    sinks: silent,
    maxTurns: 8,
    steeringQueue,
  });
  assert.equal(outcome.stopReason, "stop");

  // Context: prompt, assistant 1, steer (delivered mid-run), assistant 2.
  const users = context.filter((m) => m.role === "user");
  assert.equal(users.length, 2);
  if (users[1]!.role === "user") assert.equal(users[1]!.content, "steer me left");
  const assistants = context.filter((m) => m.role === "assistant");
  assert.equal(assistants.length, 2, "the pending steer kept the run alive");

  // Session persistence: the steer's user message must be in the file, so a
  // resumed run keeps the guidance the user gave mid-run.
  const replayed = await replaySession(sessionPath);
  const replayUsers = replayed.context.filter((m) => m.role === "user");
  assert.equal(replayUsers.length, 2, "prompt + steer are both persisted");
  if (replayUsers[1]!.role === "user") assert.equal(replayUsers[1]!.content, "steer me left");
});

test("steering P3a (§14.2): an envelope steer persists steering:{requestId,source} on the session entry (model-invisible)", async (t) => {
  const { dir } = await workspace(t);
  const sessionPath = join(dir, "s.jsonl");
  const session = await Session.create(sessionPath, {
    cwd: dir,
    model: { id: MODEL.id, provider: "fake" },
  });
  t.after(() => session.close());
  const silent: PrintSinks = { out: { write: () => true }, err: { write: () => true } };

  // The loop's contract: drain may yield plain strings OR envelopes.
  const list: (string | SteerEntry)[] = [];
  const steeringQueue = {
    push: (item: string | SteerEntry) => list.push(item),
    drain: () => { const out = [...list]; list.length = 0; return out; },
  };

  let turn = 0;
  const streamFn: StreamFn = (model, _ctx, _opts) =>
    (async function* () {
      turn++;
      const base: AssistantMessage = {
        role: "assistant", content: [], model: model.id, provider: model.provider,
        stopReason: "stop", timestamp: Date.now(),
      };
      yield { type: "start", partial: base };
      if (turn === 1) steeringQueue.push({ text: "supervisor steer", requestId: "req-11", source: "telegram" });
      const text = turn === 1 ? "turn one" : "steering received";
      const partial: AssistantMessage = { ...base, content: [{ type: "text", text }] };
      yield { type: "text_delta", delta: text, partial };
      yield { type: "done", message: partial };
    })();

  const { outcome } = await runTurn({
    model: MODEL, systemPrompt: "sys", tools: [], streamFn,
    controller: new AbortController(), context: [], session,
    prompt: "start", sinks: silent, maxTurns: 8, steeringQueue,
  });
  assert.equal(outcome.stopReason, "stop");

  // The entry on disk carries the envelope; the replayed message does NOT
  // (replay constructs a plain user message — §14.2 model-invisibility).
  const loaded = await loadSession(sessionPath);
  const steered = loaded.entries.filter((e) => e.type === "message").find((e) => e.type === "message" && e.message.role === "user" && e.message.content === "supervisor steer");
  assert.ok(steered && steered.type === "message", "the steer message entry is persisted");
  if (steered && steered.type === "message") {
    assert.deepEqual(steered.steering, { requestId: "req-11", source: "telegram" });
  }
  const replayed = await replaySession(sessionPath);
  const users = replayed.context.filter((m) => m.role === "user");
  assert.equal(users.length, 2);
  assert.equal("steering" in users[1]!, false, "the replayed message is a plain user message");
});

// ─────────────────────────────── WS7: safety ────────────────────────────────

test("parseArgs: --yes / --no-approve flags (mutually exclusive)", () => {
  const a = parseArgs(["run", "x", "--yes"]);
  assert.deepEqual(a.errors, []);
  assert.equal(a.yes, true);
  const b = parseArgs(["run", "x", "--no-approve"]);
  assert.deepEqual(b.errors, []);
  assert.equal(b.noApprove, true);
  assert.notDeepEqual(parseArgs(["run", "x", "--yes", "--no-approve"]).errors, []);
});

test("WS7: mutating bash denied (--ask) → run completes, model gets an isError result", async (t) => {
  const { dir, models } = await workspace(t);
  const session = join(dir, "s.jsonl");
  const streamFn = fakeStream([
    { type: "toolcall", calls: [{ name: "bash", args: { command: "curl -s https://example.com" } }] },
    { type: "text", text: "the command was denied" },
  ]);
  const S = mkSinks();
  const asked: string[] = [];
  // The default mode is "ask" (prompt only sensitive + destructive); --ask
  // is explicit here to be unambiguous that we are exercising the
  // prompt-per-call path for a MUTATING command.
  const code = await main(
    ["run", "run it", "--tools", "bash", "--models", models, "--session", session, "--ask"],
    {
      streamFn,
      sinks: S.sinks,
      askApproval: async (q) => {
        asked.push(q);
        return false;
      },
    },
  );
  assert.equal(code, 0, "a denial is data — the run continues");
  assert.equal(asked.length, 1, "the mutating call was prompted");
  assert.match(asked[0]!, /bash/);
  assert.match(S.out(), /✗/, "blocked call prints an error line");
  assert.match(S.out(), /denied/);

  const replayed = await replaySession(session);
  const tr = replayed.context.find((m) => m.role === "toolResult");
  assert.ok(tr && tr.role === "toolResult", "the tool result is in the session");
  assert.equal(tr.isError, true, "the denial is an isError tool result (D7/I3)");
  assert.match(tr.content.map((c) => c.text).join(" "), /denied/);
});

test("WS7: read-only bash runs WITHOUT a prompt in default (ask) mode", async (t) => {
  const { dir, models } = await workspace(t);
  const streamFn = fakeStream([
    { type: "toolcall", calls: [{ name: "bash", args: { command: "ls -la" } }] },
    { type: "text", text: "ok" },
  ]);
  const S = mkSinks();
  let asked = 0;
  const code = await main(["run", "list files", "--tools", "bash", "--models", models], {
    streamFn,
    sinks: S.sinks,
    askApproval: async () => {
      asked++;
      return true;
    },
  });
  assert.equal(code, 0);
  assert.equal(asked, 0, "read-only bash must not prompt in ask mode");
  assert.match(S.out(), /total/, "the ls output is in the transcript");
});

test("WS7: --yes auto-approves read-only bash; sys destructive + sys sensitive are blocked (isError)", async (t) => {
  const { dir, models } = await workspace(t);
  const session = join(dir, "s.jsonl");
  const streamFn = fakeStream([
    // A read-only command is auto-approved under --yes (the default) and runs.
    { type: "toolcall", calls: [{ name: "bash", args: { command: "ls -la" } }] },
    // A system-level destructive (dd to a raw device) is BLOCKED in every mode.
    { type: "toolcall", calls: [{ name: "bash", args: { command: "dd if=x of=/dev/sda" } }] },
    // A system-level sensitive read (outside the workspace) is BLOCKED.
    { type: "toolcall", calls: [{ name: "read", args: { path: "~/.ssh/id_rsa" } }] },
    { type: "text", text: "done" },
  ]);
  const S = mkSinks();
  const asked: string[] = [];
  const code = await main(
    ["run", "go", "--tools", "bash,read", "--yes", "--models", models, "--session", session],
    {
      streamFn,
      sinks: S.sinks,
      askApproval: async (q) => {
        asked.push(q);
        return false;
      },
    },
  );
  assert.equal(code, 0);
  assert.equal(asked.length, 0, "read-only auto-approved; sys destructive + sys sensitive blocked (no prompt)");
  const replayed = await replaySession(session);
  const trs = replayed.context.filter((m) => m.role === "toolResult");
  assert.equal(trs.length, 3, "all three tool results are in the session");
  assert.equal(trs[0]?.isError, undefined, "read-only bash (ls) ran under --yes");
  assert.equal(trs[1]?.isError, true, "sys destructive (dd) is blocked");
  assert.match(trs[1]!.content.map((c) => c.text).join(" "), /systemic destructive/);
  assert.equal(trs[2]?.isError, true, "sys sensitive read is blocked");
  assert.match(trs[2]!.content.map((c) => c.text).join(" "), /system-level sensitive/);
});

test("WS7: sys sensitive read is blocked even under --yes (isError)", async (t) => {
  const { dir, models } = await workspace(t);
  const session = join(dir, "s.jsonl");
  const streamFn = fakeStream([
    { type: "toolcall", calls: [{ name: "read", args: { path: "~/.ssh/id_rsa" } }] },
    { type: "text", text: "denied" },
  ]);
  const S = mkSinks();
  const asked: string[] = [];
  const code = await main(
    ["run", "read the key", "--tools", "read", "--yes", "--models", models, "--session", session],
    {
      streamFn,
      sinks: S.sinks,
      askApproval: async (q) => {
        asked.push(q);
        return false;
      },
    },
  );
  assert.equal(code, 0);
  assert.equal(asked.length, 0, "sys sensitive reads are blocked, never prompted");
  const replayed = await replaySession(session);
  const tr = replayed.context.find((m) => m.role === "toolResult");
  assert.ok(tr && tr.role === "toolResult");
  assert.equal(tr.isError, true);
  assert.match(tr.content.map((c) => c.text).join(" "), /system-level sensitive/);
});

test("WS7: --no-approve allows read-only bash but blocks mutating (no prompts)", async (t) => {
  const { dir, models } = await workspace(t);
  const streamFn = fakeStream([
    { type: "toolcall", calls: [{ name: "bash", args: { command: "pwd" } }] },
    { type: "toolcall", calls: [{ name: "bash", args: { command: "mv a b" } }] },
    { type: "text", text: "done" },
  ]);
  const S = mkSinks();
  let asked = 0;
  const code = await main([
    "run", "run it", "--tools", "bash", "--no-approve", "--models", models,
    "--cwd", dir, "--session", join(dir, "s.jsonl"),
  ], {
    streamFn,
    sinks: S.sinks,
    askApproval: async () => {
      asked++;
      return true;
    },
  });
  assert.equal(code, 0);
  assert.equal(asked, 0, "--no-approve must never prompt");
  assert.match(S.out(), /✗.*no-approve/, "the mutating call is blocked");
  assert.match(S.out(), new RegExp(dir), "the read-only call ran (pwd printed the root)");
});

test("C38: implicit ~/.tre root is writable; a sibling is still refused", async (t) => {
  const { dir, models } = await workspace(t);
  const home = await fakeHome(t);
  const treConfig = join(dir, "tre.json");
  await writeFile(treConfig, JSON.stringify({ extraRoots: [] }));
  const session = join(dir, "s.jsonl");
  const inside = join(home, ".tre", "probe.txt");
  const outside = join(dirname(home), `c37-out-${basename(home)}.txt`);
  const streamFn = fakeStream([
    { type: "toolcall", calls: [{ name: "write", args: { path: inside, content: "ok" } }] },
    { type: "toolcall", calls: [{ name: "write", args: { path: outside, content: "x" } }] },
    { type: "text", text: "done" },
  ]);
  const S = mkSinks();
  const code = await main(
    ["run", "write", "--tools", "write", "--yes", "--models", models, "--cwd", dir, "--session", session],
    { streamFn, sinks: S.sinks, treConfigPath: treConfig, home },
  );
  assert.equal(code, 0);
  assert.equal(await readFile(inside, "utf8"), "ok", "the implicit ~/.tre root is writable");
  await assert.rejects(readFile(outside, "utf8"), "a sibling of the fake home must NOT be created");
});

test("C38: behaviorSettingsLines renders the implicit root", () => {
  const lines = behaviorSettingsLines("yes", true, [], [], [], "/home/u/.tre");
  assert.ok(lines.some((l) => l.includes("implicit root: /home/u/.tre")), "implicit root line present");
});

test("WS7: sandbox — absolute path outside root is refused even with --yes", async (t) => {
  const { dir, models } = await workspace(t);
  // Hermetic: pin an EMPTY tre.json (no durable extra roots) so the refusal
  // message is the no-extra-roots form, regardless of the repo's own
  // (gitignored) tre.json that findTreConfig would otherwise walk up to.
  const treConfig = join(dir, "tre.json");
  await writeFile(treConfig, JSON.stringify({ extraRoots: [] }));
  // A SIBLING of the root — outside the sandbox (unique name per run).
  const target = join(dirname(dir), `ws7-evil-${basename(dir)}.txt`);
  const streamFn = fakeStream([
    { type: "toolcall", calls: [{ name: "write", args: { path: target, content: "x" } }] },
    { type: "text", text: "nope" },
  ]);
  const S = mkSinks();
  const session = join(dir, "s.jsonl");
  const code = await main(
    ["run", "write it", "--tools", "write", "--yes", "--models", models, "--cwd", dir, "--session", session],
    { streamFn, sinks: S.sinks, treConfigPath: treConfig },
  );
  assert.equal(code, 0);
  assert.match(S.out(), /✗/, "the blocked call prints an error line");
  // The printed line is truncated at 200 chars — the full reason lives in
  // the session's tool result (which the model reads).
  const replayed = await replaySession(session);
  const tr = replayed.context.find((m) => m.role === "toolResult");
  assert.ok(tr && tr.role === "toolResult");
  assert.match(tr.content.map((c) => c.text).join(" "), /outside the working directory/);
  await assert.rejects(readFile(target, "utf8"), "the file must not be created");
});

test("WS7: sandbox — ../ escape is refused even with --yes", async (t) => {
  const { dir, models } = await workspace(t);
  // Hermetic: pin an EMPTY tre.json (no durable extra roots) so the refusal
  // message is the no-extra-roots form, regardless of the repo's own
  // (gitignored) tre.json that findTreConfig would otherwise walk up to.
  const treConfig = join(dir, "tre.json");
  await writeFile(treConfig, JSON.stringify({ extraRoots: [] }));
  // Root = dir/sub, so "../escape.txt" lands in dir (outside the root).
  const sub = join(dir, "sub");
  await mkdir(sub);
  const streamFn = fakeStream([
    { type: "toolcall", calls: [{ name: "write", args: { path: "../escape.txt", content: "x" } }] },
    { type: "text", text: "no" },
  ]);
  const S = mkSinks();
  const session = join(sub, "s.jsonl");
  const code = await main(
    ["run", "write it", "--tools", "write", "--yes", "--models", models, "--cwd", sub, "--session", session],
    { streamFn, sinks: S.sinks, treConfigPath: treConfig },
  );
  assert.equal(code, 0);
  assert.match(S.out(), /✗/);
  const replayed = await replaySession(session);
  const tr = replayed.context.find((m) => m.role === "toolResult");
  assert.ok(tr && tr.role === "toolResult");
  assert.match(tr.content.map((c) => c.text).join(" "), /outside the working directory/);
  await assert.rejects(readFile(join(dir, "escape.txt"), "utf8"));
});

test("WS7: sandbox + --cwd — relative write lands under the project root", async (t) => {
  const { dir, models } = await workspace(t);
  const streamFn = fakeStream([
    { type: "toolcall", calls: [{ name: "write", args: { path: "a/b.txt", content: "rooted" } }] },
    { type: "text", text: "ok" },
  ]);
  const S = mkSinks();
  const code = await main(
    ["run", "write it", "--tools", "write", "--yes", "--models", models, "--cwd", dir],
    { streamFn, sinks: S.sinks },
  );
  assert.equal(code, 0);
  const onDisk = await readFile(join(dir, "a", "b.txt"), "utf8");
  assert.equal(onDisk, "rooted");
});

test("WS7: bash runs in the project root (--cwd)", async (t) => {
  const { dir, models } = await workspace(t);
  const streamFn = fakeStream([
    { type: "toolcall", calls: [{ name: "bash", args: { command: "pwd" } }] },
    { type: "text", text: "ok" },
  ]);
  const S = mkSinks();
  const code = await main(
    ["run", "where am i", "--tools", "bash", "--yes", "--models", models, "--cwd", dir],
    { streamFn, sinks: S.sinks },
  );
  assert.equal(code, 0);
  assert.match(S.out(), new RegExp(dir));
});

test("WS7: bad --cwd (nonexistent) → exit 2", async (t) => {
  const { dir, models } = await workspace(t);
  const S = mkSinks();
  const code = await main(["run", "x", "--models", models, "--cwd", join(dir, "nope")], {
    streamFn: fakeStream([{ type: "text", text: "x" }]),
    sinks: S.sinks,
  });
  assert.equal(code, 2);
  assert.match(S.err(), /not an existing directory/);
});

// ──────────────────────────────── C35: extra roots ────────────────────────────────

test("C35 parseArgs: --extra-root is repeatable and collected in order", () => {
  const a = parseArgs(["run", "x", "--extra-root", "/a/b", "--extra-root", "/c/d"]);
  assert.deepEqual(a.extraRoots, ["/a/b", "/c/d"]);
  assert.deepEqual(parseArgs(["run", "x"]).extraRoots, []);
  // a bare --extra-root with no value is an error (like other value flags).
  assert.notDeepEqual(parseArgs(["run", "x", "--extra-root"]).errors, []);
});

test("C35 behaviorSettingsLines: extra roots render; empty → no extra line", () => {
  const none = behaviorSettingsLines("yes", true);
  assert.ok(none.some((l) => l.includes("sandbox:  on (bash confined to the workspace)")));
  assert.ok(!none.some((l) => l.includes("extra roots")));
  // durable (tre.json) and one-shot (--extra-root) roots render SEPARATELY,
  // each labeled; a one-shot root also earns the "not written to tre.json" note.
  const withRoots = behaviorSettingsLines("yes", true, ["/home/u/d"], ["/home/u/o"]);
  assert.ok(
    withRoots.some((l) => l.includes("sandbox:  on (bash confined to the workspace + extra roots)")),
  );
  assert.ok(
    withRoots.some((l) =>
      l.includes("extra roots (durable, from tre.json): /home/u/d  (read+write, in addition to the workspace)"),
    ),
  );
  assert.ok(
    withRoots.some((l) =>
      l.includes("extra roots (THIS LAUNCH ONLY, --extra-root): /home/u/o  (read+write, in addition to the workspace)"),
    ),
  );
  assert.ok(withRoots.some((l) => l.includes("is one-shot (this launch only) and is NOT written to tre.json")));
  // durable-only → no one-shot line, no note; one-shot-only → no durable line.
  const durableOnly = behaviorSettingsLines("yes", true, ["/home/u/d"]);
  assert.ok(durableOnly.some((l) => l.includes("extra roots (durable, from tre.json): /home/u/d")));
  assert.ok(!durableOnly.some((l) => l.includes("THIS LAUNCH ONLY")));
  const oneShotOnly = behaviorSettingsLines("yes", true, [], ["/home/u/o"]);
  assert.ok(oneShotOnly.some((l) => l.includes("extra roots (THIS LAUNCH ONLY, --extra-root): /home/u/o")));
  assert.ok(!oneShotOnly.some((l) => l.includes("durable, from tre.json")));
  // sandbox off still reports off (extra roots don't change that line's state).
  const off = behaviorSettingsLines("yes", false, ["/home/u/d"], ["/home/u/o"]);
  assert.ok(off.some((l) => l.includes("sandbox:  off (--no-sandbox)")));
  // non-darwin: the kernel sandbox is unavailable — the banner must say the
  // truth (UNSANDBOXED), not "on" (the flag state) and not "--no-sandbox".
  const unsupported = behaviorSettingsLines("yes", "unsupported");
  assert.ok(
    unsupported.some((l) =>
      l.includes(
        "sandbox:  off (no kernel sandbox on this platform — bash runs UNSANDBOXED; the approval gate is the only boundary)",
      ),
    ),
  );
  // skills: empty/undefined → NO skills lines (block unchanged).
  assert.ok(!behaviorSettingsLines("yes", true, [], [], []).some((l) => l.includes("skills:")));
  // non-empty → count line + one line per skill, description truncated to 60 chars.
  const longDesc =
    "A very long description that definitely goes well beyond the sixty character limit for truncation";
  const withSkills = behaviorSettingsLines("yes", true, [], [], [
    { name: "my-skill", description: longDesc },
  ]);
  assert.ok(withSkills.some((l) => l.includes("skills:   1 available")));
  assert.ok(withSkills.some((l) => l.includes("· my-skill —")));
  assert.ok(!withSkills.some((l) => l.includes(longDesc)));
});

test("C35 main: --extra-root pointing at a nonexistent dir → exit 2 + refusal", async (t) => {
  const { dir, models } = await workspace(t);
  const S = mkSinks();
  const code = await main(
    [
      "run", "x", "--models", models, "--cwd", dir,
      "--extra-root", join(dir, "does-not-exist"),
    ],
    { streamFn: fakeStream([{ type: "text", text: "x" }]), sinks: S.sinks },
  );
  assert.equal(code, 2);
  assert.match(S.err(), /--extra-root .*does not exist/);
});

test(
  "C35 main: repeated --extra-root — the error names the offending dir",
  {
    // The valid first value is the repo root (exists, under home, non-sensitive)
    // — same convention as the valid --extra-root test below. Skip when the repo
    // is not under home (e.g. a CI checkout elsewhere).
    skip:
      !process.env.HOME ||
      !process.cwd().startsWith(process.env.HOME + "/")
        ? "repo is not under $HOME — no valid in-home extra root to point at"
        : false,
  },
  async (t) => {
    const { dir, models } = await workspace(t);
    const S = mkSinks();
    const good = process.cwd(); // valid: exists, under home, non-sensitive
    const bad = join(dir, "does-not-exist"); // invalid: ENOENT
    const code = await main(
      [
        "run", "x", "--models", models, "--cwd", dir,
        "--extra-root", good,
        "--extra-root", bad,
      ],
      { streamFn: fakeStream([{ type: "text", text: "x" }]), sinks: S.sinks },
    );
    assert.equal(code, 2);
    // With MULTIPLE --extra-root values the diagnostic must identify WHICH
    // one failed: it names the offending (second) dir, not the valid first.
    const errLine = S.err().split("\n").find((l) => l.includes("--extra-root"));
    assert.ok(errLine, "an --extra-root error line is printed");
    assert.ok(errLine.includes(bad), "the error names the offending directory");
    assert.ok(!errLine.includes(good), "the valid first value is not blamed");
  },
);

test(
  "C35 main: --extra-root (valid dir under home) → exit 0, summary lists it",
  {
    // The valid e2e needs an EXISTING dir under home to point at. The repo
    // root qualifies (it is under ~ and non-sensitive); home is readable even
    // under an inherited kernel sandbox, so no write is required. Skip when
    // the repo is not under home (e.g. a CI checkout elsewhere).
    skip:
      !process.env.HOME ||
      !process.cwd().startsWith(process.env.HOME + "/")
        ? "repo is not under $HOME — no valid in-home extra root to point at"
        : false,
  },
  async (t) => {
    const { dir, models } = await workspace(t);
    const S = mkSinks();
    const code = await main(
      [
        "run", "x", "--models", models, "--cwd", dir,
        "--extra-root", process.cwd(),
      ],
      { streamFn: fakeStream([{ type: "text", text: "x" }]), sinks: S.sinks },
    );
    assert.equal(code, 0);
    // The --extra-root value is a ONE-SHOT root: it renders on the labeled
    // "THIS LAUNCH ONLY" line (not the durable tre.json line).
    assert.match(S.err(), /extra roots \(THIS LAUNCH ONLY, --extra-root\): .*\(read\+write, in addition to the workspace\)/);
  },
);

// ──────────────────────────────── WS9: compaction ────────────────────────────────

const SMALL_WINDOW: ModelConfig = {
  ...MODEL,
  contextWindow: 2000,
  maxTokens: 100,
  // Override the reserve to match the (reduced) maxTokens so the tiny-window
  // trigger math is unchanged by the maxTokens→compactionReserve separation.
  compactionReserve: 100,
};

/** A pinned, LARGE system prompt (deps.systemPrompt seam): with ~2000 est.
 *  tokens of overhead, `foldableRoom` (window − overhead − maxTokens − slack)
 *  is NEGATIVE on every host, so the estimate-based auto-compact trigger is
 *  gated off and only the manual /compact (force) acts. Without the pin the
 *  trigger depends on machine-level prompt mass (~/.tre skills on a dev box,
 *  none on a clean CI runner) — the seed run then auto-compacts and consumes
 *  the scripted fake-stream turns out of order (passed on macOS, failed on
 *  ubuntu-latest). */
const PINNED_PROMPT = "p".repeat(8000);

/** Seed a session with one old [user, assistant] exchange, small-window model.
 *  The old PROMPT is deliberately LARGE: it is the OLDEST unit, so it is what
 *  the compaction folds — and the folded prefix needs real mass for the
 *  summary to be a strict reduction of it. */
async function seedHistory(dir: string, models: string, session: string) {
  await writeFile(models, JSON.stringify({ default: SMALL_WINDOW.id, models: [SMALL_WINDOW] }));
  await main(["run", "old task " + "y".repeat(3000), "--tools", "none", "--models", models, "--session", session], {
    streamFn: fakeStream([{ type: "text", text: "old answer" }]),
  });
}

test("WS9: parseArgs --no-compact / --compact-keep", () => {
  const a = parseArgs(["run", "x", "--no-compact", "--compact-keep", "1234"]);
  assert.deepEqual(a.errors, []);
  assert.equal(a.noCompact, true);
  assert.equal(a.compactKeepTokens, 1234);
  assert.notDeepEqual(parseArgs(["run", "x", "--compact-keep", "0"]).errors, []);
});

test("WS9: context over budget mid-run → silent summary call, compacted context, compaction entry persists", async (t) => {
  const { dir, models } = await workspace(t);
  const session = join(dir, "s.jsonl");
  await seedHistory(dir, models, session);

  const seen: { roles: string[]; tools: number; first: string }[] = [];
  const base = fakeStream([
    // turn 1: a tool call whose usage trips the trigger (1900+100+1024 > 2000)
    { type: "toolcall", calls: [{ name: "bash", args: { command: "echo fresh" } }], usage: { input: 1890, output: 10, totalTokens: 1900 } },
    // the SILENT summarizer call (no tools) — consumed between turns
    { type: "text", text: "SUMMARY: old task was answered earlier." },
    // turn 2: the model answers in the compacted context
    { type: "text", text: "final" },
  ]);
  const streamFn: StreamFn = (model, ctx, o) => {
    const first = ctx.messages[0]!;
    seen.push({
      roles: ctx.messages.map((m) => m.role),
      tools: ctx.tools.length,
      first: first.role === "user" ? first.content : String(first.role),
    });
    return base(model, ctx, o);
  };

  const S = mkSinks();
  const code = await main(["run", "new task", "--resume", session, "--tools", "bash", "--yes", "--models", models], {
    streamFn,
    sinks: S.sinks,
  });
  assert.equal(code, 0);
  assert.match(S.err(), /✂ context compacted/, "the compaction is reported to the user");

  assert.equal(seen.length, 3, "turn 1 + silent summary + turn 2");
  assert.deepEqual(seen[0]!.roles, ["user", "assistant", "user"], "turn 1 sees the resumed context");
  assert.equal(seen[1]!.tools, 0, "the summary call has no tools");
  assert.match(seen[1]!.first, /summarize/i, "the summary call carries the summarizer system prompt");
  assert.deepEqual(seen[2]!.roles, ["user", "user", "assistant", "toolResult"], "turn 2 sees [summary, u2, a1', tr]");
  assert.match(seen[2]!.first, /Compaction summary of earlier context/);
  assert.match(seen[2]!.first, /SUMMARY: old task was answered earlier\./);

  // The session file replayed must reproduce the compacted context
  // ([summary, u2, a1', tr] + turn 2's final answer = 5). The headroom is
  // negative for this tiny window + real prompt overhead, so the keep plan
  // targets the headroom (not the old 512 floor) and keeps only the minimal
  // atomic suffix — the most recent [user, assistant, toolResult] unit.
  const replayed = await replaySession(session);
  assert.equal(replayed.context.length, 5);
  const head = replayed.context[0]!;
  assert.equal(head.role, "user");
  if (head.role === "user") {
    assert.match(head.content, /Compaction summary of earlier context/);
    assert.match(head.content, /SUMMARY: old task was answered earlier\./);
  }
  assert.equal(replayed.context[3]!.role, "toolResult");
  // The compaction entry itself is in the log with a resolvable firstKeptEntryId.
  const compact = replayed.entries.find((e) => e.type === "compaction");
  assert.ok(compact, "a compaction entry was appended");
  if (compact.type === "compaction") {
    assert.equal(compact.tokensBefore, 1900);
    assert.ok(replayed.contextEntryIds.includes(compact.firstKeptEntryId), "firstKeptEntryId resolves");
  }
});

test("WS9: --no-compact keeps the context unsummarized (no summary call)", async (t) => {
  const { dir, models } = await workspace(t);
  const session = join(dir, "s.jsonl");
  await seedHistory(dir, models, session);

  const seen: string[][] = [];
  const base = fakeStream([
    { type: "toolcall", calls: [{ name: "bash", args: { command: "echo fresh" } }], usage: { input: 1890, output: 10, totalTokens: 1900 } },
    { type: "text", text: "final" }, // NO scripted summarizer turn — the script must last exactly
  ]);
  const streamFn: StreamFn = (model, ctx, o) => {
    seen.push(ctx.messages.map((m) => m.role));
    return base(model, ctx, o);
  };

  const S = mkSinks();
  const code = await main(["run", "new task", "--resume", session, "--tools", "bash", "--yes", "--no-compact", "--models", models], {
    streamFn,
    sinks: S.sinks,
  });
  assert.equal(code, 0);
  assert.doesNotMatch(S.err(), /context compacted/);
  assert.equal(seen.length, 2, "no silent summary call happened");
  assert.deepEqual(seen[1]!, ["user", "assistant", "user", "assistant", "toolResult"], "turn 2 sees the FULL history");
  const replayed = await replaySession(session);
  assert.equal(replayed.context.length, 6, "full history + turn 2's final answer");
  assert.equal(replayed.entries.some((e) => e.type === "compaction"), false);
});

test("WS9: sessionless run still compacts (context management, not persistence)", async (t) => {
  const { dir, models } = await workspace(t);
  await writeFile(models, JSON.stringify({ default: SMALL_WINDOW.id, models: [SMALL_WINDOW] }));

  const seen: { roles: string[]; first: string }[] = [];
  const base = fakeStream([
    // turns 1-2: big tool results — build a multi-unit context with real
    // mass (planCompaction needs ≥ 3 units, and the folded prefix must be
    // large enough that the summary is a strict reduction of it)
    { type: "toolcall", calls: [{ name: "bash", args: { command: "yes x | head -c 4000" } }] },
    { type: "toolcall", calls: [{ name: "bash", args: { command: "yes x | head -c 4000" } }] },
    // turn 3: usage trips the trigger (1900+100+1024 > 2000)
    { type: "toolcall", calls: [{ name: "bash", args: { command: "echo three" } }], usage: { input: 1890, output: 10, totalTokens: 1900 } },
    // the SILENT summarizer call (no tools) — consumed between turns
    { type: "text", text: "SUMMARY: the earlier turns were answered." },
    // turn 4: the model answers in the compacted context
    { type: "text", text: "final" },
  ]);
  const streamFn: StreamFn = (model, ctx, o) => {
    const first = ctx.messages[0]!;
    seen.push({
      roles: ctx.messages.map((m) => m.role),
      first: first.role === "user" ? first.content : String(first.role),
    });
    return base(model, ctx, o);
  };

  const S = mkSinks();
  // NO --session / --resume: a fresh sessionless one-shot run.
  const code = await main(["run", "do the thing", "--tools", "bash", "--yes", "--models", models], {
    streamFn,
    sinks: S.sinks,
  });
  assert.equal(code, 0);
  assert.match(S.err(), /✂ context compacted/, "compaction is reported even without a session");
  assert.equal(seen.length, 5, "turns 1-3 + silent summary + turn 4");
  assert.deepEqual(seen[3]!.roles, ["user"], "the summary call carries only the summarizer prompt");
  assert.match(seen[3]!.first, /summarize/i);
  // The headroom (window − maxTokens − slack − overhead − summaryBudget) is
  // negative for this tiny window + the real prompt overhead, so the keep
  // plan targets the headroom (not the old 512 floor) and keeps only the
  // minimal atomic suffix — the most recent [a3, tr3] unit — folding the
  // older [user, a1, tr1, a2, tr2]. The big tr1/tr2 (4000 chars each) give
  // the folded prefix the mass the summary must strictly reduce.
  assert.deepEqual(seen[4]!.roles, ["user", "assistant", "toolResult"], "turn 4 sees [summary, a3, tr3]");
  assert.match(seen[4]!.first, /Compaction summary of earlier context/);
  assert.match(seen[4]!.first, /SUMMARY: the earlier turns were answered\./);
});

test("WS9: failed summaries with a non-shrinking notice skip fallback safely", async (t) => {
  const { dir, models } = await workspace(t);
  const session = join(dir, "s.jsonl");
  // Deliberately SMALL history (unlike seedHistory): the folded prefix must
  // be too small for the rule-based notice to shrink it — that is the
  // refusal this test exercises.
  await writeFile(models, JSON.stringify({ default: SMALL_WINDOW.id, models: [SMALL_WINDOW] }));
  await main(["run", "old task", "--tools", "none", "--models", models, "--session", session], {
    streamFn: fakeStream([{ type: "text", text: "old answer" }]),
  });

  const base = fakeStream([
    { type: "toolcall", calls: [{ name: "bash", args: { command: "echo fresh" } }], usage: { input: 1890, output: 10, totalTokens: 1900 } },
    { type: "error", message: "summarizer down" }, // the silent call fails
    { type: "error", message: "summarizer still down" }, // the retry fails too
    { type: "text", text: "final" },
  ]);
  const S = mkSinks();
  const code = await main(["run", "new task", "--resume", session, "--tools", "bash", "--yes", "--models", models], {
    streamFn: base,
    sinks: S.sinks,
  });
  assert.equal(code, 0, "a failed summary call never fails the run");
  assert.match(S.err(), /retrying with a smaller transcript/, "the retry is announced");
  assert.match(S.err(), /no safe shrink is possible/, "a non-shrinking fallback is refused");
  assert.doesNotMatch(S.err(), /✂ context compacted.*degraded/);
  const replayed = await replaySession(session);
  assert.equal(replayed.context.length, 6, "the original history remains intact");
  assert.equal(replayed.entries.some((e) => e.type === "compaction"), false, "no unsafe compaction boundary is persisted");
});

// ─────────────────────────────── D: compactNow (failure escalation) ───────────────────────────────

/** A context that trips the trigger on SMALL_WINDOW (2000/100): the last
 *  assistant usage (1900) + maxTokens (100) + slack (1024) > 2000. */
function overBudgetContext(): AgentMessage[] {
  return [
    { role: "user", content: "q1".repeat(200), timestamp: 1 },
    {
      role: "assistant",
      content: [{ type: "toolCall", id: "call_1", name: "read", arguments: { path: "src/a.ts" } }],
      model: "fake-model",
      provider: "fake",
      stopReason: "toolUse",
      timestamp: 2,
      usage: { input: 1890, output: 10, totalTokens: 1900 },
    },
    // Big folded tool result: the retry's shrunken clips (750/12000 vs
    // 1500/24000) actually make the retry prompt smaller.
    { role: "toolResult", toolCallId: "call_1", toolName: "read", content: [{ type: "text", text: "r".repeat(10000) }], timestamp: 3 },
    // The kept tail must reach keepTokens (windowCap 876) so the folded
    // prefix includes the toolCall unit (its file op lands in the notice).
    { role: "user", content: "q2".repeat(2000), timestamp: 4 },
    {
      role: "assistant",
      content: [{ type: "text", text: "a2".repeat(2000) }],
      model: "fake-model",
      provider: "fake",
      stopReason: "stop",
      timestamp: 5,
      usage: { input: 1890, output: 10, totalTokens: 1900 },
    },
  ];
}

function compactNowDeps(streamFn: StreamFn, extra?: Record<string, unknown>) {
  const events: AgentEvent[] = [];
  const S = mkSinks();
  return {
    deps: {
      streamFn,
      model: SMALL_WINDOW,
      signal: new AbortController().signal,
      context: overBudgetContext(),
      session: null,
      ids: new Map<AgentMessage, string>(),
      systemPrompt: "sys",
      sinks: S.sinks,
      onEvent: async (ev: AgentEvent) => {
        events.push(ev);
      },
      ...extra,
    },
    events,
    err: S.err,
  };
}

test("D26: estimate-only trigger invokes summarizer even when last usage is below trigger", async () => {
  let calls = 0;
  const fn: StreamFn = (model, ctx, opts) => {
    calls += 1;
    return fakeStream([{ type: "text", text: "SUMMARY." }])(model, ctx, opts);
  };
  const { deps, events } = compactNowDeps(fn, {
    context: [
      { role: "user", content: "q".repeat(12000), timestamp: 1 },
      { role: "assistant", content: [{ type: "text", text: "old" }], model: "fake", provider: "fake", stopReason: "stop", timestamp: 2, usage: { input: 100, output: 10, totalTokens: 110 } },
      { role: "user", content: "current".repeat(600), timestamp: 3 },
      { role: "assistant", content: [{ type: "text", text: "tail".repeat(600) }], model: "fake", provider: "fake", stopReason: "stop", timestamp: 4, usage: { input: 100, output: 10, totalTokens: 110 } },
    ],
  });
  const r = await compactNow(deps);
  assert.ok(r);
  assert.equal(calls, 1, "estimate-triggered compaction invokes the summarizer despite low historical usage");
  assert.equal(events[0]?.type, "context_compacted");
  if (events[0]?.type === "context_compacted") assert.equal(events[0].degraded, undefined);
  assert.ok(estimateTokens(r!) < estimateTokens(deps.context), "estimate-triggered compaction reduces the context");
});

test("D26: abort during retry does not apply fallback or emit compaction", async () => {
  const controller = new AbortController();
  let calls = 0;
  const fn: StreamFn = (model, ctx, opts) => {
    calls += 1;
    if (calls === 1) return fakeStream([{ type: "error", message: "down" }])(model, ctx, opts);
    controller.abort();
    return fakeStream([{ type: "aborted" }])(model, ctx, opts);
  };
  const { deps, events } = compactNowDeps(fn, { force: true, signal: controller.signal });
  const r = await compactNow(deps);
  assert.equal(r, undefined);
  assert.equal(events.length, 0);
  assert.equal(calls, 2);
});

test("D26 strict fit: applies a fitting deeper fold instead of the first over-budget candidate (repro 1)", async () => {
  // A huge atomic tool unit sits behind the live prompt: the shallow plan's
  // candidate is over budget (its upper bound exceeds it), but folding the
  // huge unit away — never crossing the live prompt — fits. The strict ladder
  // picks the deeper preserving rung BEFORE the call: one summarizer call,
  // the applied candidate fits, no `overBudget` event.
  const strictCtx: AgentMessage[] = [
    { role: "user", content: "old chat", timestamp: 1 },
    { role: "assistant", content: [{ type: "toolCall", id: "c1", name: "bash", arguments: { command: "ls" } }], model: "fake", provider: "fake", stopReason: "toolUse", timestamp: 2 },
    { role: "toolResult", toolCallId: "c1", toolName: "bash", content: [{ type: "text", text: "R".repeat(40000) }], timestamp: 3 }, // ~10k tok
    { role: "assistant", content: [{ type: "text", text: "done with result" }], model: "fake", provider: "fake", stopReason: "stop", timestamp: 4 },
    { role: "user", content: "next task", timestamp: 5 },
    { role: "assistant", content: [{ type: "text", text: "ok" }], model: "fake", provider: "fake", stopReason: "stop", timestamp: 6 },
  ];
  const model5k: ModelConfig = { ...SMALL_WINDOW, contextWindow: 5000, maxTokens: 500 }; // budget 3476 < the tool unit
  const { deps, events, err } = compactNowDeps(fakeStream([{ type: "text", text: "S".repeat(400) }]), {
    model: model5k,
    context: strictCtx,
    strictFit: true,
    force: true,
  });
  const r = await compactNow(deps);
  assert.ok(r, "compaction applied");
  assert.equal(events.length, 1);
  if (events[0]!.type === "context_compacted") {
    assert.equal(events[0]!.overBudget, undefined, "the applied candidate FITS (repro 1: the deeper fold fits where the first candidate did not)");
    assert.equal(events[0]!.degraded, undefined, "the applied LLM summary is not degraded");
  }
  assert.ok(!r!.some((m) => m.role === "toolResult"), "the huge atomic unit was folded out of the applied context");
  assert.ok(r!.some((m) => m.role === "user" && typeof m.content === "string" && m.content === "next task"), "the live prompt survived verbatim");
  assert.doesNotMatch(err(), /over the window/, "no over-budget warning for a fitting candidate");
});

test("D26 strict fit: a fitting rule-based notice beats an over-budget LLM candidate (repro 3)", async () => {
  // The strict-descended preserving suffix (2974 tok) fits the budget with
  // the ≤512-char notice but NOT with the 1911-token LLM summary (cap 500
  // alone busts it once added to the near-budget suffix — the LLM candidates
  // come back over budget; the notice, being far smaller than the summary,
  // still fits). Strict mode must prefer the notice: fitting beats
  // informative. The live prompt survives verbatim.
  const current = "live task";
  const ctx: AgentMessage[] = [
    ...Array.from({ length: 300 }, (_, i) => ({ role: "user" as const, content: `u${i}` + "x".repeat(38), timestamp: 1 })),
    { role: "user", content: current, timestamp: 2 },
    { role: "assistant", content: [{ type: "text", text: "tail" }], model: "fake", provider: "fake", stopReason: "stop", timestamp: 3 },
  ];
  const model5k: ModelConfig = { ...SMALL_WINDOW, contextWindow: 5000, maxTokens: 500 };
  let calls = 0;
  const fn: StreamFn = (model, c, o) => {
    calls += 1;
    // ~1911-token summary: over budget on both LLM rungs, so both are
    // rejected in favor of the fitting notice.
    return fakeStream([{ type: "text", text: "S".repeat(7600) }])(model, c, o);
  };
  const { deps, events } = compactNowDeps(fn, { model: model5k, context: ctx, strictFit: true, force: true });
  const r = await compactNow(deps);
  assert.ok(r, "compaction applied");
  assert.equal(calls, 2, "both LLM rungs ran (their kept tails allow a fit) and both came back over budget");
  assert.equal(events.length, 1, "exactly one compaction (the applied notice) was emitted");
  assert.equal(events[0]!.type, "context_compacted");
  if (events[0]!.type === "context_compacted") {
    assert.equal(events[0]!.degraded, true, "the applied candidate is the degraded notice");
    assert.equal(events[0]!.overBudget, undefined, "the applied notice FITS the budget");
  }
  const applied = r!.find((m) => m.role === "user" && typeof m.content === "string" && m.content.startsWith("[Compaction summary"));
  assert.ok(applied, "a compaction boundary was applied");
  if (applied && applied.role === "user") assert.match(applied.content, /discarded without an LLM summary/, "the applied boundary is the rule-based notice, not the LLM summary");
  assert.ok(r!.some((m) => m.role === "user" && m.content === current), "the live prompt survived verbatim on the notice rung");
});

test("D26 strict fit: an irreducible kept tail skips the transcript retry and applies the best candidate flagged overBudget", async () => {
  // The kept floor (last user message + the huge irreducible tail assistant)
  // alone busts the budget: no summary — not even an empty one — can fit, so
  // the transcript retry must NOT be spent. The single candidate is applied
  // best-effort, honestly flagged `overBudget`.
  const ctx: AgentMessage[] = [
    ...Array.from({ length: 300 }, (_, i) => ({ role: "user" as const, content: `u${i}` + "x".repeat(38), timestamp: 1 })),
    { role: "assistant", content: [{ type: "text", text: "T".repeat(24000) }], model: "fake", provider: "fake", stopReason: "stop", timestamp: 2 }, // ~6000 tok, irreducible
  ];
  const model5k: ModelConfig = { ...SMALL_WINDOW, contextWindow: 5000, maxTokens: 500 };
  let calls = 0;
  const fn: StreamFn = (model, c, o) => {
    calls += 1;
    return fakeStream([{ type: "text", text: "S".repeat(7600) }])(model, c, o);
  };
  const { deps, events, err } = compactNowDeps(fn, { model: model5k, context: ctx, strictFit: true, force: true });
  const r = await compactNow(deps);
  assert.ok(r, "compaction still applied a strict reduction");
  assert.equal(calls, 1, "the retry was skipped: the kept tail alone makes any fit impossible (no second call wasted)");
  assert.match(err(), /makes any fit impossible/);
  assert.equal(events.length, 1);
  if (events[0]!.type === "context_compacted") {
    assert.equal(events[0]!.overBudget, true, "the applied over-budget candidate is flagged honestly");
    assert.equal(events[0]!.degraded, undefined, "still the informative LLM summary, not the degraded notice");
  }
});

// ── Audit findings 2/3 (2026-10-25 review): the application boundary ───────

test("compactNow: a prompt fold that busts the estimate is never applied — the live prompt survives (finding 2 boundary)", async () => {
  // The audit's exact repro driven through the REAL compactNow. Budget =
  // 4900 − 500 − 1024 = 3376. Tail: a 11800-char live prompt (~2951) + a
  // 1620-char tail assistant (~405) — the preserving floor fits, but the
  // scripted summaries bust. The fold attempt RESPECTS the provider cap (its
  // maxTokens is the headroom over the fold's kept tail) while its chars/cpt
  // estimate still busts (unit drift: 6 chars per token here). Before the
  // fix that fold replaced the preserving candidate and was applied flagged
  // overBudget — the live prompt lost verbatim with the next request STILL
  // over budget. Now such a fold buys nothing: the live prompt survives in
  // whatever is applied.
  const live = "u".repeat(11800);
  const ctx: AgentMessage[] = [
    { role: "user", content: "old", timestamp: 1 },
    { role: "assistant", content: [{ type: "text", text: "x".repeat(40000) }], model: "fake", provider: "fake", stopReason: "stop", timestamp: 2 },
    { role: "user", content: live, timestamp: 3 },
    { role: "assistant", content: [{ type: "text", text: "w".repeat(1620) }], model: "fake", provider: "fake", stopReason: "stop", timestamp: 4 },
  ];
  const fn = fakeStream([
    { type: "text", text: "s".repeat(2000) }, // preserving attempt: busts → fold-after-demo
    { type: "text", text: "f".repeat(13000) }, // fold attempt: within the provider cap, chars/cpt estimate busts (drift)
    { type: "text", text: "t".repeat(13000) }, // transcript retry: same shape
    { type: "text", text: "t2".repeat(6500) }, // final retry candidate
  ]);
  const { deps, events } = compactNowDeps(fn, {
    model: { ...SMALL_WINDOW, contextWindow: 4900, maxTokens: 500 },
    context: ctx,
    strictFit: true,
    force: true,
  });
  const r = await compactNow(deps);
  // The guard must be judged on a REAL application: before the fix this
  // same geometry applied an over-budget, live-prompt-LOSING fold. An
  // `if (r)`-only check would also pass if the ladder applied nothing at
  // all — pin the application itself, then its shape.
  assert.ok(r, "the ladder applied a candidate (not a silent skip)");
  assert.ok(
    r.some((m) => m.role === "user" && m.content === live),
    "the live prompt survives — a fold that fails to buy the fit is never applied",
  );
  assert.equal(events.length, 1, "exactly one compaction event");
  assert.equal(events[0]!.type, "context_compacted");
  if (events[0]!.type === "context_compacted") {
    assert.equal(events[0]!.degraded, undefined, "a real LLM summary (the preserving candidate), not the rule-based notice");
    assert.equal(events[0]!.overBudget, true, "honestly flagged over budget — the fit could not be bought here, and the preserving candidate beats a prompt-losing over-budget fold");
  }
});

test("compactNow: a stream-reported abort (caller signal unset) stops the ladder — no retry, no degraded notice (finding 3 boundary)", async () => {
  // The stream's done event says stopReason "aborted" while deps.signal was
  // never aborted. compactNow's `deps.signal.aborted` checks cannot see it —
  // only the COMPACT_ABORTED sentinel can. The whole ladder (transcript retry
  // AND the rule-based notice) must halt: a user cancel is not a transient
  // summarizer failure.
  let calls = 0;
  const fn: StreamFn = (model, c, o) => {
    calls += 1;
    return fakeStream([{ type: "aborted" }])(model, c, o);
  };
  // A recording session stub: the audit asked the abort coverage to prove
  // NOTHING is persisted (a compaction entry would rewrite the session's
  // replay chain), not only that no event/context came back.
  const compactions: { summary: string; firstId: string }[] = [];
  const stubSession = {
    appendCompaction: async (rawSummary: string, firstId: string) => {
      compactions.push({ summary: rawSummary, firstId });
      return "entry-should-never-be-used";
    },
  } as unknown as Session;
  const { deps, events } = compactNowDeps(fn, { force: true, strictFit: true, session: stubSession });
  // The kept messages need entry ids for the emit path to reach appendCompaction
  // (this is exactly the branch where a silent fallback would rewrite history).
  for (const m of deps.context) deps.ids.set(m, "id-" + (deps.ids.size + 1));
  const r = await compactNow(deps);
  assert.equal(r, undefined, "no context applied");
  assert.equal(calls, 1, "the ladder stopped — no retry after the user-cancelled stream");
  assert.equal(events.length, 0, "no compaction applied, no degraded notice, no skip event");
  assert.equal(compactions.length, 0, "NOTHING was appended to the session — the abort cannot rewrite history");
});

test("compactNow: a stream abort with a REAL session leaves the replay chain untouched (finding 4)", async (t) => {
  // The stub above proves appendCompaction was not called; this proves it
  // against the on-disk session: the pre-compaction replay (context + compaction
  // entries) is byte-identical after an aborted compaction attempt.
  const { dir } = await workspace(t);
  const sessionPath = join(dir, "abort-replay.jsonl");
  const session = await Session.create(sessionPath, { cwd: dir, model: { id: MODEL.id, provider: "fake" } });
  t.after(() => session.close());
  // Seed a REAL conversation (the shape a compaction would rewrite): two
  // exchanges persisted through the session API, then rebuild the context
  // with the REAL entry ids — an append by the ladder would be visible in
  // both the file bytes and the replayed chain.
  const seeded: AgentMessage[] = [
    { role: "user", content: "old task " + "y".repeat(500), timestamp: 1 },
    { role: "assistant", content: [{ type: "text", text: "old answer" }], model: "fake-model", provider: "fake", stopReason: "stop", timestamp: 2, usage: { input: 100, output: 10, totalTokens: 110 } },
    { role: "user", content: "current task", timestamp: 3 },
    { role: "assistant", content: [{ type: "text", text: "working" }], model: "fake-model", provider: "fake", stopReason: "stop", timestamp: 4, usage: { input: 200, output: 20, totalTokens: 220 } },
  ];
  const realIds = new Map<AgentMessage, string>();
  for (const m of seeded) realIds.set(m, await session.appendMessage(m));
  const replayBefore = await replaySession(sessionPath);
  const before = await readFile(sessionPath, "utf8");

  let calls = 0;
  const base = fakeStream([{ type: "aborted" }]);
  const fn: StreamFn = (model, c, o) => {
    calls += 1;
    return base(model, c, o);
  };
  const { deps, events } = compactNowDeps(fn, {
    force: true,
    strictFit: true,
    session,
    context: seeded,
    model: { ...SMALL_WINDOW, contextWindow: 700, maxTokens: 50, compactionReserve: 50 },
    compactKeepTokens: 5,
  });
  deps.ids.clear();
  for (const [m, id] of realIds) deps.ids.set(m, id);
  const r = await compactNow(deps);
  assert.equal(calls, 1, "the summarizer WAS called and aborted (the sentinel path ran, not a no-plan skip)");
  assert.equal(r, undefined, "no context applied");
  assert.equal(events.length, 0);
  const after = await readFile(sessionPath, "utf8");
  assert.equal(after, before, "the session file is byte-identical — an aborted compaction persists nothing");
  const replayed = await replaySession(sessionPath);
  assert.deepEqual(replayed.context, replayBefore.context, "the replayed conversation chain is unchanged");
  assert.equal(replayed.context.length, 4, "the seeded chain still replays intact");
  assert.equal(replayed.context.filter((m) => m.role === "user" && typeof m.content === "string" && m.content.startsWith("Compaction summary")).length, 0, "no compaction summary in replay");
});

// ── Audit finding 5: the unchanged policies, protected explicitly ───────────

test("compactNow manual policy: /compact keeps a huge live prompt verbatim (never folds it) (finding 5)", async () => {
  // The fold would be CHEAPER (the live prompt is the biggest unit) — but
  // the manual path (strictFit:false) never folds the user's live prompt:
  // the kept tail stays verbatim and an over-budget result is applied with
  // the honest overBudget event flag. Geometry: budget 3376; the live
  // prompt alone is ~2951 tokens behind a 405-token tail — the preserving
  // candidate busts, yet it is what the manual policy applies.
  const live = "u".repeat(11800);
  const ctx: AgentMessage[] = [
    { role: "user", content: "old", timestamp: 1 },
    { role: "assistant", content: [{ type: "text", text: "x".repeat(40000) }], model: "fake", provider: "fake", stopReason: "stop", timestamp: 2 },
    { role: "user", content: live, timestamp: 3 },
    { role: "assistant", content: [{ type: "text", text: "w".repeat(1620) }], model: "fake", provider: "fake", stopReason: "stop", timestamp: 4 },
  ];
  const { deps, events } = compactNowDeps(fakeStream([{ type: "text", text: "S.".repeat(50) }]), {
    model: { ...SMALL_WINDOW, contextWindow: 4900, maxTokens: 500 },
    context: ctx,
    strictFit: false,
    force: true,
  });
  const r = await compactNow(deps);
  assert.ok(r, "the manual path applies its best-effort candidate");
  assert.ok(
    r!.some((m) => m.role === "user" && m.content === live),
    "the live prompt is kept VERBATIM — manual /compact never folds it",
  );
  assert.equal(events.length, 1);
  assert.equal(events[0]!.type, "context_compacted", "a real compaction was applied (not a skip)");
  if (events[0]!.type === "context_compacted") {
    assert.equal(events[0]!.degraded, undefined, "a real LLM summary, not the rule-based notice");
    assert.equal(events[0]!.overBudget, true, "the candidate is over budget and HONESTLY flagged (manual best-effort)");
  }
});

test("compactNow auto policy: a normal small overflow applies a fitting preserving candidate (finding 5)", async () => {
  // The everyday case the D26 ladder must NOT disturb: a MODEST overflow —
  // budget 3376, the context ~3550 est tokens (~5% over, no force: the
  // estimate-based auto trigger fires) — the oldest unit folds away, and
  // the FIRST LLM candidate fits with the live prompt kept verbatim: one
  // summarizer call, no retry, no notice, no flags.
  const live = "current task";
  const ctx: AgentMessage[] = [
    { role: "user", content: "a".repeat(6000), timestamp: 1 },
    { role: "assistant", content: [{ type: "text", text: "b".repeat(6000) }], model: "fake", provider: "fake", stopReason: "stop", timestamp: 2, usage: { input: 3400, output: 100, totalTokens: 3500 } },
    { role: "user", content: live, timestamp: 3 },
    { role: "assistant", content: [{ type: "text", text: "c".repeat(2000) }], model: "fake", provider: "fake", stopReason: "stop", timestamp: 4, usage: { input: 3500, output: 100, totalTokens: 3600 } },
  ];
  assert.ok(
    estimateTokens(ctx) > 3376,
    "the fixture is a MODEST overflow: just over the 3376-token budget, not multiples of it",
  );
  let calls = 0;
  const base = fakeStream([{ type: "text", text: "GOAL: the task continues." }]);
  const fn: StreamFn = (m, c, o) => {
    calls += 1;
    return base(m, c, o);
  };
  const { deps, events } = compactNowDeps(fn, {
    model: { ...SMALL_WINDOW, contextWindow: 4900, maxTokens: 500 },
    context: ctx,
    strictFit: true,
    // NO force: the auto trigger (estimate-based) must fire on this overflow.
  });
  const r = await compactNow(deps);
  assert.ok(r, "the overflow compacted");
  assert.equal(calls, 1, "the first candidate fit — no transcript retry, no fold attempt");
  assert.ok(
    r!.some((m) => m.role === "user" && m.content === live),
    "the live prompt survived verbatim",
  );
  assert.equal(events.length, 1);
  assert.equal(events[0]!.type, "context_compacted", "a real compaction was applied (not a skip)");
  if (events[0]!.type === "context_compacted") {
    assert.equal(events[0]!.degraded, undefined, "a real LLM summary, not the rule-based notice");
    assert.equal(events[0]!.overBudget, undefined, "the applied candidate fits the budget");
  }
});

test("D: compactNow — first call fails, retry succeeds (no degraded flag)", async () => {
  const { deps, events, err } = compactNowDeps(
    fakeStream([{ type: "error", message: "down" }, { type: "text", text: "SUMMARY." }]),
  );
  const r = await compactNow(deps);
  assert.ok(r, "the retry produced a new context");
  assert.equal(r![0]!.role, "user");
  if (r![0]!.role === "user") assert.match(r![0]!.content, /SUMMARY\./);
  assert.match(err(), /retrying with a smaller transcript/);
  assert.doesNotMatch(err(), /rule-based shrink/);
  assert.equal(events.length, 1);
  assert.equal(events[0]!.type, "context_compacted");
  if (events[0]!.type === "context_compacted") assert.equal(events[0]!.degraded, undefined);
});

test("D: compactNow — both calls fail → rule-based fallback, degraded: true", async () => {
  const { deps, events, err } = compactNowDeps(
    fakeStream([{ type: "error", message: "down" }, { type: "error", message: "still down" }]),
  );
  const r = await compactNow(deps);
  assert.ok(r, "the fallback produced a new context");
  assert.equal(r![0]!.role, "user");
  if (r![0]!.role === "user") {
    assert.match(r![0]!.content, /Compaction summary of earlier context/);
    assert.match(r![0]!.content, /discarded without an LLM summary/);
    // C3: the folded prefix's file ops survive in the notice.
    assert.match(r![0]!.content, /src\/a\.ts/);
  }
  assert.match(err(), /summary failed twice — fell back to rule-based shrink/);
  assert.equal(events.length, 1);
  if (events[0]!.type === "context_compacted") assert.equal(events[0]!.degraded, true);
  // The context strictly shrank.
  assert.ok(r!.length < deps.context.length);
});

test("D: compactNow — retry prompt is smaller than the first", async () => {
  const ctxs: LlmContext[] = [];
  const base = fakeStream([{ type: "error", message: "down" }, { type: "text", text: "S." }]);
  const fn: StreamFn = (m, ctx, o) => {
    ctxs.push({ ...ctx, messages: [...ctx.messages] });
    return base(m, ctx, o);
  };
  const { deps } = compactNowDeps(fn);
  const r = await compactNow(deps);
  assert.ok(r);
  assert.equal(ctxs.length, 2);
  const first = ctxs[0]!.messages[0]!;
  const second = ctxs[1]!.messages[0]!;
  assert.equal(first.role, "user");
  assert.equal(second.role, "user");
  assert.ok(second.content.length < first.content.length, "the retry prompt is smaller");
});

test("D: compactNow — trigger not met → undefined, no LLM call", async () => {
  let calls = 0;
  const fn: StreamFn = () => {
    calls += 1;
    return (async function* () {})();
  };
  const { deps, events } = compactNowDeps(fn, {
    context: [
      { role: "user", content: "q1", timestamp: 1 },
      {
        role: "assistant",
        content: [{ type: "text", text: "a1" }],
        model: "fake-model",
        provider: "fake",
        stopReason: "stop",
        timestamp: 2,
        usage: { input: 100, output: 10, totalTokens: 110 },
      },
    ],
  });
  const r = await compactNow(deps);
  assert.equal(r, undefined);
  assert.equal(calls, 0, "no summarizer call when the trigger is not met");
  assert.equal(events.length, 0);
});

test("D: compactNow — force: true compacts even when the trigger is not met", async () => {
  const { deps, events } = compactNowDeps(
    fakeStream([{ type: "text", text: "SUMMARY." }]),
    {
      force: true,
      // Sized so a plan exists (the tail reaches keepTokens 876 and the
      // first unit is foldable).
      context: [
        { role: "user", content: "q1".repeat(1000), timestamp: 1 },
        {
          role: "assistant",
          content: [{ type: "text", text: "a1".repeat(1000) }],
          model: "fake-model",
          provider: "fake",
          stopReason: "stop",
          timestamp: 2,
          usage: { input: 100, output: 10, totalTokens: 110 },
        },
        { role: "user", content: "q2".repeat(1000), timestamp: 3 },
        {
          role: "assistant",
          content: [{ type: "text", text: "a2".repeat(1000) }],
          model: "fake-model",
          provider: "fake",
          stopReason: "stop",
          timestamp: 4,
          usage: { input: 100, output: 10, totalTokens: 110 },
        },
      ],
    },
  );
  const r = await compactNow(deps);
  assert.ok(r, "force compacts without the trigger");
  if (events[0]!.type === "context_compacted") assert.equal(events[0]!.degraded, undefined);
});

test("D: compactNow — force with a too-short context → undefined (no plan)", async () => {
  const { deps, events } = compactNowDeps(
    fakeStream([{ type: "text", text: "S." }]),
    { force: true, context: [{ role: "user", content: "q1", timestamp: 1 }] },
  );
  const r = await compactNow(deps);
  assert.equal(r, undefined);
  // The skip is surfaced as an EVENT (not a direct stderr write) so the TUI,
  // whose sinks are nulled, still sees it; the CLI prints it via printEvent.
  assert.equal(events.length, 1);
  assert.equal(events[0]!.type, "compaction_skipped");
  if (events[0]!.type === "compaction_skipped")
    assert.match(events[0]!.reason, /no safe shrink is possible/);
});

// ─────────────── D33: guard-stop evidence in the CLI stop lines (docs/08 §10) ───────────────

test("printEvent: loop agent_end WITH evidence → the trigger line joins the stop note", () => {
  let err = "";
  const sinks: PrintSinks = { out: { write: () => {} }, err: { write: (s) => (err += s) } };
  printEvent(
    {
      type: "agent_end",
      stopReason: "loop",
      messages: [],
      evidence: {
        guard: "identical-batch",
        signature: 'bash:{"command":"ls"}\u0000read:{"path":"a"}',
        repeats: 3,
        stable: true,
        guardRetries: 0,
      },
    },
    sinks,
    "/tmp/s.jsonl",
  );
  assert.match(err, /loop: the model repeated the same tool call\(s\) 3 times in a row/);
  assert.match(err, /trigger: bash:\{"command":"ls"\} \(×3 identical, same results\)/);
  assert.doesNotMatch(err, /auto-retr/, "0 retries spent — no retry clause");
  assert.match(err, /resume: --resume \/tmp\/s\.jsonl/, "the resume hint follows the trigger line");
});

test("printEvent: stall agent_end WITH evidence → tool + count + excerpt; without → the static string", () => {
  let err = "";
  const sinks: PrintSinks = { out: { write: () => {} }, err: { write: (s) => (err += s) } };
  printEvent(
    {
      type: "agent_end",
      stopReason: "stall",
      messages: [],
      evidence: {
        guard: "permission-stall",
        tool: "read",
        denials: 3,
        window: 8,
        errorExcerpt: "read /etc/shadow: Operation not permitted",
      },
    },
    sinks,
  );
  assert.match(err, /trigger: read failed 3\/8 calls — read \/etc\/shadow: Operation not permitted/);

  err = "";
  printEvent({ type: "agent_end", stopReason: "stall", messages: [] }, sinks);
  assert.match(err, /stall: the same tool failed 3 times with a permission denial/);
  assert.doesNotMatch(err, /trigger:/, "no evidence → the old static line, unchanged");
});

test("D33: guardEvidenceNote clamps every part to one terminal-friendly line", () => {
  const long = guardEvidenceNote({
    guard: "identical-batch",
    signature: `write:{"content":"${"x".repeat(500)}"}`,
    repeats: 3,
    stable: true,
    guardRetries: 2,
  });
  assert.ok(long.includes("…"), "the clipped signature segment ends with an ellipsis");
  assert.ok(long.length <= 180, `the note stays one line (${long.length} chars)`);
  assert.ok(!long.includes("\n"));
  const plural = guardEvidenceNote({
    guard: "identical-batch",
    signature: "read:{}",
    repeats: 3,
    stable: true,
    guardRetries: 2,
  });
  assert.match(plural, /after 2 auto-retries/);
});

// ─────────── D33: runTurn persists the guardStop entry (docs/08 §10) ───────────

test("D33: a loop stop with a session writes a guardStop entry after the run's messages", async (t) => {
  const { dir } = await workspace(t);
  const sessionPath = join(dir, "s.jsonl");
  const session = await Session.create(sessionPath, {
    cwd: dir,
    model: { id: MODEL.id, provider: "fake" },
  });
  t.after(() => session.close());
  const silent: PrintSinks = { out: { write: () => true }, err: { write: () => true } };

  const echoTool: Tool = {
    name: "echo",
    description: "echo",
    parameters: { type: "object" },
    async execute() {
      return { content: [{ type: "text", text: "ok" }] };
    },
  };
  const sameCall = { name: "echo", args: { a: 1 } };
  const streamFn = fakeStream([
    { type: "toolcall", calls: [sameCall] },
    { type: "toolcall", calls: [sameCall] },
    { type: "toolcall", calls: [sameCall] }, // guard fires → auto-retry
    { type: "toolcall", calls: [sameCall] },
    { type: "toolcall", calls: [sameCall] },
    { type: "toolcall", calls: [sameCall] }, // re-fires, retry spent → stop
  ]);

  const { outcome } = await runTurn({
    model: MODEL,
    systemPrompt: "sys",
    tools: [echoTool],
    streamFn,
    controller: new AbortController(),
    context: [],
    session,
    prompt: "loop for me",
    sinks: silent,
    maxTurns: 50,
  });
  assert.equal(outcome.stopReason, "loop");

  const replayed = await replaySession(sessionPath);
  const guard = replayed.entries.find((e) => e.type === "guardStop");
  assert.ok(guard && guard.type === "guardStop", "the guardStop entry is persisted");
  if (guard && guard.type === "guardStop") {
    assert.equal(guard.evidence.guard, "identical-batch");
    assert.equal(guard.evidence.repeats, 3);
    assert.equal(
      guard.evidence.guard === "identical-batch" ? guard.evidence.stable : undefined,
      true,
    );
    assert.match(guard.evidence.signature, /echo:/);
  }
  // The entry lands AFTER the run's messages; the runEnd terminal record is
  // the very last thing (P2), the guard evidence just before it.
  const tail = replayed.entries.slice(-2);
  assert.equal(tail[0], guard);
  assert.ok(tail[1] && tail[1].type === "runEnd", "the terminal runEnd record closes the run");
  if (tail[1] && tail[1].type === "runEnd") assert.equal(tail[1].reason, "loop");
  // Replay: the entry carries no LLM context.
  const messages = replayed.entries.filter((e) => e.type === "message");
  assert.equal(replayed.context.length, messages.length);
});

// ─────── P1: runTurn persists progressNudge entries (docs/11 §14.6) ───────

test("P1: a no-progress fire with a session writes a progressNudge entry (watch mode)", async (t) => {
  const { dir } = await workspace(t);
  const sessionPath = join(dir, "s.jsonl");
  const session = await Session.create(sessionPath, {
    cwd: dir,
    model: { id: MODEL.id, provider: "fake" },
  });
  t.after(() => session.close());
  const silent: PrintSinks = { out: { write: () => true }, err: { write: () => true } };

  const bad: Tool = {
    name: "failer",
    description: "always fails",
    parameters: { type: "object" },
    execute: async () => ({
      content: [{ type: "text", text: "boom" }],
      isError: true,
    }),
  };
  // 3 fully-failed turns (varying args so the identical-call guard stays
  // out of it) → the no-success condition fires (watch = default);
  // then the model stops on its own.
  const streamFn = fakeStream([
    { type: "toolcall", calls: [{ name: "failer", args: { n: 1 } }] },
    { type: "toolcall", calls: [{ name: "failer", args: { n: 2 } }] },
    { type: "toolcall", calls: [{ name: "failer", args: { n: 3 } }] },
    { type: "text", text: "giving up" },
  ]);

  const { outcome } = await runTurn({
    model: MODEL,
    systemPrompt: "sys",
    tools: [bad],
    streamFn,
    controller: new AbortController(),
    context: [],
    session,
    prompt: "fail for me",
    sinks: silent,
    maxTurns: 50,
  });
  assert.equal(outcome.stopReason, "stop");

  const replayed = await replaySession(sessionPath);
  const nudges = replayed.entries.filter((e) => e.type === "progressNudge");
  assert.equal(nudges.length, 1, "the fire is persisted (one episode, one entry)");
  const n = nudges[0];
  assert.ok(n && n.type === "progressNudge");
  assert.equal(n.kind, "no-success");
  assert.equal(n.mode, "watch");
  assert.equal(n.turn, 3);
  assert.equal(n.count, 3);
  // Replay: the entry carries no LLM context.
  const messages = replayed.entries.filter((e) => e.type === "message");
  assert.equal(replayed.context.length, messages.length);

  // P2: the run closes with its terminal record (same session, one run).
  const tail = replayed.entries[replayed.entries.length - 1];
  assert.ok(tail && tail.type === "runEnd", "the run ends with a runEnd terminal record");
  if (tail && tail.type === "runEnd") {
    assert.equal(tail.reason, "stop");
    assert.match(tail.runId, /^[0-9a-f-]{36}$/, "runId is the §14.1 UUID");
  }
});

test("P2: two runTurns on one session write two runEnd records (run identity per invocation)", async (t) => {
  const { dir } = await workspace(t);
  const sessionPath = join(dir, "s.jsonl");
  const session = await Session.create(sessionPath, {
    cwd: dir,
    model: { id: MODEL.id, provider: "fake" },
  });
  t.after(() => session.close());
  const silent: PrintSinks = { out: { write: () => true }, err: { write: () => true } };
  const base = {
    model: MODEL,
    systemPrompt: "sys",
    tools: [],
    controller: new AbortController(),
    session,
    sinks: silent,
    maxTurns: 5,
  };
  const r1 = await runTurn({ ...base, context: [], prompt: "one", streamFn: fakeStream([{ type: "text", text: "first" }]) });
  const r2 = await runTurn({ ...base, context: r1.context, prompt: "two", streamFn: fakeStream([{ type: "text", text: "second" }]) });
  assert.equal(r1.outcome.stopReason, "stop");
  assert.equal(r2.outcome.stopReason, "stop");

  const replayed = await replaySession(sessionPath);
  const ends = replayed.entries.filter((e) => e.type === "runEnd");
  assert.equal(ends.length, 2, "one terminal record per run");
  const ids = new Set(ends.map((e) => e.type === "runEnd" ? e.runId : ""));
  assert.equal(ids.size, 2, "each run has its own runId (§14.1)");
  // The file ends with the SECOND run's record — the classifier's answer to
  // "is this session's last run over?" is a tail lookup.
  const last = replayed.entries[replayed.entries.length - 1];
  assert.ok(last && last.type === "runEnd");
  assert.equal(replayed.entries.filter((e) => e.type === "message" && e.message.role === "user").length, 2);
});
