/**
 * C36 — tre.json: durable extra roots.
 *
 * Unit coverage for the config module (parse/load/find — mirrors the
 * D19 models.json test shape) plus the CLI integration: the tre.json
 * baseline + the --extra-root flag append, and the fail-closed startup
 * refusals (malformed file, sensitive / outside-home entries).
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  expandTilde,
  findTreConfig,
  loadTreConfig,
  parseTreConfig,
} from "../src/config/tre-config.js";
import { main } from "../src/cli/main.js";
import { fakeStream } from "./fake-stream.js";
import type { ModelConfig } from "../src/types.js";

const MODEL: ModelConfig = {
  id: "fake-model",
  provider: "fake",
  baseUrl: "http://fake.invalid/v1",
  api: "openai-completions",
  contextWindow: 32000,
  maxTokens: 4096,
};

async function workspace(t: test.TestContext): Promise<{ dir: string; models: string }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tre-cfg-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const models = path.join(dir, "models.json");
  fs.writeFileSync(models, JSON.stringify({ default: MODEL.id, models: [MODEL] }));
  return { dir, models };
}

function mkSinks() {
  let out = "";
  let err = "";
  return {
    sinks: {
      out: { write: (s: string, cb?: () => void) => { out += s; cb?.(); return true; } },
      err: { write: (s: string, cb?: () => void) => { err += s; cb?.(); return true; } },
    },
    out: () => out,
    err: () => err,
  };
}

/** Escape a path for use as a literal in a RegExp (function form — no $&). */
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, (c) => "\\" + c);

// ─────────────────────────────── parse ───────────────────────────────

test("parseTreConfig: no extraRoots → empty list; no budget keys → undefined", () => {
  assert.deepEqual(parseTreConfig("{}"), { extraRoots: [], fleet: { scope: "live", staleAfterS: 300 }, mcpServers: {}, maxTurns: undefined, maxContinuations: undefined });
  assert.deepEqual(parseTreConfig('{"extraRoots": []}'), { extraRoots: [], fleet: { scope: "live", staleAfterS: 300 }, mcpServers: {}, maxTurns: undefined, maxContinuations: undefined });
});

test("parseTreConfig: fleet defaults (docs/23 §3.2) — absent → live/300s; present → validated", () => {
  assert.deepEqual(parseTreConfig("{}").fleet, { scope: "live", staleAfterS: 300 });
  assert.deepEqual(parseTreConfig('{"fleet": {"scope": "all", "staleAfterS": 60}}').fleet, { scope: "all", staleAfterS: 60 });
  // Partial objects fall back per-field to the built-in defaults.
  assert.deepEqual(parseTreConfig('{"fleet": {"scope": "all"}}').fleet, { scope: "all", staleAfterS: 300 });
  assert.deepEqual(parseTreConfig('{"fleet": {"staleAfterS": 120}}').fleet, { scope: "live", staleAfterS: 120 });
  assert.deepEqual(parseTreConfig('{"fleet": {}}').fleet, { scope: "live", staleAfterS: 300 });
});

test("parseTreConfig: malformed fleet values → descriptive throw (fail-closed, disclosed)", () => {
  assert.throws(() => parseTreConfig('{"fleet": "all"}'), /'fleet' must be an object/);
  assert.throws(() => parseTreConfig('{"fleet": []}'), /'fleet' must be an object/);
  assert.throws(() => parseTreConfig('{"fleet": null}'), /'fleet' must be an object/);
  assert.throws(() => parseTreConfig('{"fleet": {"scope": "everything"}}'), /fleet\.scope.*live.*all/);
  assert.throws(() => parseTreConfig('{"fleet": {"scope": 3}}'), /fleet\.scope/);
  assert.throws(() => parseTreConfig('{"fleet": {"staleAfterS": 0}}'), /fleet\.staleAfterS.*positive integer/);
  assert.throws(() => parseTreConfig('{"fleet": {"staleAfterS": -10}}'), /fleet\.staleAfterS.*positive integer/);
  assert.throws(() => parseTreConfig('{"fleet": {"staleAfterS": 1.5}}'), /fleet\.staleAfterS.*positive integer/);
  assert.throws(() => parseTreConfig('{"fleet": {"staleAfterS": "300"}}'), /fleet\.staleAfterS.*positive integer/);
});

test("parseTreConfig: a list of dirs is kept in order", () => {
  const c = parseTreConfig('{"extraRoots": ["/a/b", "~/scratch", "rel/dir"]}');
  assert.deepEqual(c.extraRoots, ["/a/b", "~/scratch", "rel/dir"]);
  assert.deepEqual(c.mcpServers, {});
  assert.equal(c.maxTurns, undefined);
  assert.equal(c.maxContinuations, undefined);
});

test("parseTreConfig: maxTurns / maxContinuations parse as the durable turn budget", () => {
  const c = parseTreConfig('{"maxTurns": 2000, "maxContinuations": 9}');
  assert.equal(c.maxTurns, 2000);
  assert.equal(c.maxContinuations, 9);
  // 0 continuations is valid (the C26 legacy hard-stop); maxTurns 0 is not.
  const zero = parseTreConfig('{"maxContinuations": 0}');
  assert.equal(zero.maxContinuations, 0);
  assert.equal(zero.maxTurns, undefined);
});

test("parseTreConfig: malformed budget keys → descriptive throw (fail-closed)", () => {
  assert.throws(() => parseTreConfig('{"maxTurns": 0}'), /maxTurns.*positive integer/);
  assert.throws(() => parseTreConfig('{"maxTurns": -5}'), /maxTurns.*positive integer/);
  assert.throws(() => parseTreConfig('{"maxTurns": 2.5}'), /maxTurns.*positive integer/);
  assert.throws(() => parseTreConfig('{"maxTurns": "2000"}'), /maxTurns.*positive integer/);
  assert.throws(() => parseTreConfig('{"maxTurns": null}'), /maxTurns.*positive integer/);
  assert.throws(() => parseTreConfig('{"maxContinuations": -1}'), /maxContinuations.*non-negative integer/);
  assert.throws(() => parseTreConfig('{"maxContinuations": 1.5}'), /maxContinuations.*non-negative integer/);
  assert.throws(() => parseTreConfig('{"maxContinuations": true}'), /maxContinuations.*non-negative integer/);
});

test("parseTreConfig: malformed extraRoots → descriptive throw", () => {
  assert.throws(() => parseTreConfig('{"extraRoots": "nope"}'), /'extraRoots' must be an array/);
  assert.throws(() => parseTreConfig('{"extraRoots": [1]}'), /extraRoots\[0\] must be a non-empty/);
  assert.throws(() => parseTreConfig('{"extraRoots": ["  "]}'), /extraRoots\[0\] must be a non-empty/);
  assert.throws(() => parseTreConfig("{ not json"), /JSON/);
});

// ─────────────────────────────── mcpServers (WS12) ───────────────────────────────

test("parseTreConfig: no mcpServers → empty map (MCP is opt-in)", () => {
  assert.deepEqual(parseTreConfig("{}").mcpServers, {});
  assert.deepEqual(parseTreConfig('{"mcpServers": {}}').mcpServers, {});
});

test("parseTreConfig: a full mcpServers entry is normalized with defaults", () => {
  const c = parseTreConfig(
    JSON.stringify({
      mcpServers: {
        fs: {
          command: "npx",
          args: ["-y", "@modelcontextprotocol/server-filesystem", "/path"],
          env: { FOO: "bar" },
          cwd: "/path",
          tools: ["read_file"],
          trust: true,
          sandbox: true,
        },
      },
    }),
  );
  assert.deepEqual(c.mcpServers.fs!, {
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-filesystem", "/path"],
    env: { FOO: "bar" },
    cwd: "/path",
    tools: ["read_file"],
    disabled: false,
    trust: true,
    sandbox: true,
    inheritEnv: false,
  });
});

test("parseTreConfig: a minimal mcpServers entry (command only) gets all defaults", () => {
  const c = parseTreConfig('{"mcpServers": {"fs": {"command": "node"}}}');
  assert.deepEqual(c.mcpServers.fs!, {
    command: "node",
    args: [],
    env: {},
    cwd: "",
    tools: [],
    disabled: false,
    trust: false,
    sandbox: false,
    inheritEnv: false,
  });
});

test("parseTreConfig: mcpServers type errors fail closed with the server name", () => {
  assert.throws(() => parseTreConfig('{"mcpServers": "nope"}'), /'mcpServers' must be an object/);
  assert.throws(() => parseTreConfig('{"mcpServers": []}'), /'mcpServers' must be an object/);
  assert.throws(() => parseTreConfig('{"mcpServers": {"fs": "nope"}}'), /mcpServers\["fs"\] must be an object/);
  assert.throws(() => parseTreConfig('{"mcpServers": {"fs": {}}}') , /mcpServers\["fs"\]\.command must be a non-empty string/);
  assert.throws(() => parseTreConfig('{"mcpServers": {"fs": {"command": 1}}}'), /command must be a non-empty string/);
  assert.throws(() => parseTreConfig('{"mcpServers": {"fs": {"command": "npx", "args": "nope"}}}'), /\.args must be an array/);
  assert.throws(() => parseTreConfig('{"mcpServers": {"fs": {"command": "npx", "args": [1]}}}'), /\.args\[0\] must be a non-empty string/);
  assert.throws(() => parseTreConfig('{"mcpServers": {"fs": {"command": "npx", "env": {"A": 1}}}}'), /\.env\["A"\] must be a string/);
  assert.throws(() => parseTreConfig('{"mcpServers": {"fs": {"command": "npx", "env": []}}}'), /\.env must be an object/);
  assert.throws(() => parseTreConfig('{"mcpServers": {"fs": {"command": "npx", "cwd": 1}}}'), /\.cwd must be a non-empty string/);
  assert.throws(() => parseTreConfig('{"mcpServers": {"fs": {"command": "npx", "tools": "nope"}}}'), /\.tools must be an array/);
  assert.throws(() => parseTreConfig('{"mcpServers": {"fs": {"command": "npx", "disabled": "nope"}}}'), /\.disabled must be a boolean/);
  assert.throws(() => parseTreConfig('{"mcpServers": {"fs": {"command": "npx", "trust": 1}}}'), /\.trust must be a boolean/);
  assert.throws(() => parseTreConfig('{"mcpServers": {"fs": {"command": "npx", "sandbox": "nope"}}}'), /\.sandbox must be a boolean/);
  assert.throws(() => parseTreConfig('{"mcpServers": {"fs": {"command": "npx", "inheritEnv": "nope"}}}'), /\.inheritEnv must be a boolean/);
});

test("parseTreConfig: empty-string env values are allowed (a string is a string)", () => {
  const c = parseTreConfig('{"mcpServers": {"fs": {"command": "npx", "env": {"A": ""}}}}');
  assert.deepEqual(c.mcpServers.fs!.env, { A: "" });
});

// ─────────────────────────────── load + find ───────────────────────────────

test("loadTreConfig: reads and parses a file", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tre-cfg-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const p = path.join(dir, "tre.json");
  fs.writeFileSync(p, '{"extraRoots": ["/x"]}');
  assert.deepEqual(loadTreConfig(p), { extraRoots: ["/x"], fleet: { scope: "live", staleAfterS: 300 }, mcpServers: {}, maxTurns: undefined, maxContinuations: undefined });
});

test("findTreConfig: explicit path wins even if it does not exist", () => {
  assert.equal(findTreConfig("/nonexistent/nope.json", "/tmp", "/nonhome"), "/nonexistent/nope.json");
});

test("findTreConfig: walks up from the launch directory", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tre-cfg-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const nested = path.join(dir, "a", "b");
  fs.mkdirSync(nested, { recursive: true });
  const found = path.join(dir, "tre.json");
  fs.writeFileSync(found, "{}");
  assert.equal(findTreConfig(undefined, nested, "/nonhome"), found);
});

test("findTreConfig: home fallback when nothing above the launch dir", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tre-cfg-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, "home");
  fs.mkdirSync(path.join(home, ".tre"), { recursive: true });
  const homeFile = path.join(home, ".tre", "tre.json");
  fs.writeFileSync(homeFile, "{}");
  assert.equal(findTreConfig(undefined, dir, home), homeFile);
});

test("findTreConfig: null when neither walk nor home has one", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tre-cfg-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(findTreConfig(undefined, dir, path.join(dir, "nohome")), null);
});

// ─────────────────────────────── tilde expansion ───────────────────────────────

test("expandTilde: ~ and ~/ expand against the home dir", () => {
  assert.equal(expandTilde("~", "/home/u"), "/home/u");
  assert.equal(expandTilde("~/kubeconfigs", "/home/u"), "/home/u/kubeconfigs");
  assert.equal(expandTilde("~/a/b", "/home/u"), "/home/u/a/b");
});

test("expandTilde: non-~ entries are unchanged (absolute or relative)", () => {
  assert.equal(expandTilde("/abs/dir", "/home/u"), "/abs/dir");
  assert.equal(expandTilde("rel/dir", "/home/u"), "rel/dir");
  assert.equal(expandTilde("~name/x", "/home/u"), "~name/x"); // no user-lookup
});

// ─────────────────────────── CLI integration ───────────────────────────

test(
  "main: tre.json extraRoots + --extra-root flag → both validated, flag appends",
  {
    // A valid extra root must be an EXISTING dir under home (the C35 guard).
    // The repo root qualifies (it is under ~ and non-sensitive); a sub-dir of
    // it is the flag's root. Skip when the repo is not under home (CI).
    skip:
      !process.env.HOME || !process.cwd().startsWith(process.env.HOME + "/")
        ? "repo is not under $HOME — no valid in-home extra root to point at"
        : false,
  },
  async (t) => {
    const { dir, models } = await workspace(t);
    const extra1 = process.cwd(); // the repo root (durable, from tre.json)
    const extra2 = path.join(process.cwd(), "test"); // a sub-dir (from the flag)
    const cfg = path.join(dir, "tre.json");
    fs.writeFileSync(cfg, JSON.stringify({ extraRoots: [extra1] }));
    const S = mkSinks();
    const code = await main(
      ["run", "x", "--tools", "none", "--models", models, "--extra-root", extra2, "--cwd", dir],
      {
        streamFn: fakeStream([{ type: "text", text: "ok" }]),
        sinks: S.sinks,
        treConfigPath: cfg,
      },
    );
    assert.equal(code, 0, `startup should succeed (stderr: ${S.err()})`);
    // The durable root (tre.json) and the one-shot flag root are BOTH in the
    // boundary summary, on SEPARATE labeled lines (tre.json durable, flag
    // this-launch-only).
    assert.match(S.err(), new RegExp(`extra roots \\(durable, from tre\\.json\\): ${esc(extra1)}  \\(read\\+write`));
    assert.match(S.err(), new RegExp(`extra roots \\(THIS LAUNCH ONLY, --extra-root\\): ${esc(extra2)}  \\(read\\+write`));
  },
);

test(
  "main: tre.json with a ~/ entry → expanded against home, accepted",
  {
    // The repo root is under home — spell it as ~/… (the portable form) and
    // assert it is expanded to the absolute path in the boundary summary.
    skip:
      !process.env.HOME || !process.cwd().startsWith(process.env.HOME + "/")
        ? "repo is not under $HOME — cannot spell the root as ~/…"
        : false,
  },
  async (t) => {
    const { dir, models } = await workspace(t);
    const tildeRoot = "~" + process.cwd().slice(process.env.HOME!.length);
    assert.ok(tildeRoot.startsWith("~/"), `expected a ~/… form, got ${tildeRoot}`);
    const cfg = path.join(dir, "tre.json");
    fs.writeFileSync(cfg, JSON.stringify({ extraRoots: [tildeRoot] }));
    const S = mkSinks();
    const code = await main(
      ["run", "x", "--tools", "none", "--models", models, "--cwd", dir],
      { streamFn: fakeStream([{ type: "text", text: "ok" }]), sinks: S.sinks, treConfigPath: cfg },
    );
    assert.equal(code, 0, `startup should succeed (stderr: ${S.err()})`);
    // The summary (durable line) shows the EXPANDED absolute path, not the
    // ~/… spelling.
    assert.match(S.err(), new RegExp(`extra roots \\(durable, from tre\\.json\\): ${esc(process.cwd())}  \\(read\\+write`));
    assert.doesNotMatch(S.err(), new RegExp(esc(tildeRoot)));
  },
);

test(
  "main: tre.json with a SENSITIVE extra root → refuses startup (exit 2)",
  {
    // A sensitive dir must be UNDER home to reach the sensitive check (the
    // home check runs first). The repo root is under home; create a temp
    // sensitive-named dir there and remove it after.
    skip:
      !process.env.HOME || !process.cwd().startsWith(process.env.HOME + "/")
        ? "repo is not under $HOME — no in-home sensitive dir to point at"
        : false,
  },
  async (t) => {
    const { dir, models } = await workspace(t);
    // A dir named exactly `.ssh` (the canonical secret surface) under the
    // repo (which is under home, so it reaches the sensitive check). Lives
    // under test/ so a leftover (interrupted test) is a nested dir, not a
    // top-level repo .ssh.
    const ssh = path.join(process.cwd(), "test", ".ssh");
    fs.rmSync(ssh, { recursive: true, force: true });
    fs.mkdirSync(ssh, { recursive: true });
    t.after(() => fs.rmSync(ssh, { recursive: true, force: true }));
    const cfg = path.join(dir, "tre.json");
    fs.writeFileSync(cfg, JSON.stringify({ extraRoots: [ssh] }));
    const S = mkSinks();
    const code = await main(
      ["run", "x", "--tools", "none", "--models", models, "--cwd", dir],
      { streamFn: fakeStream([{ type: "text", text: "ok" }]), sinks: S.sinks, treConfigPath: cfg },
    );
    assert.equal(code, 2);
    assert.match(S.err(), /extraRoots\[0\]/);
    assert.match(S.err(), /sensitive path/);
  },
);

test("main: tre.json with an OUTSIDE-HOME extra root → refuses startup (exit 2)", async (t) => {
  const { dir, models } = await workspace(t);
  const outside = path.join(os.tmpdir(), "tre-cfg-outside-never");
  fs.mkdirSync(outside, { recursive: true });
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  const cfg = path.join(dir, "tre.json");
  fs.writeFileSync(cfg, JSON.stringify({ extraRoots: [outside] }));
  const S = mkSinks();
  const code = await main(
    ["run", "x", "--tools", "none", "--models", models, "--cwd", dir],
    { streamFn: fakeStream([{ type: "text", text: "ok" }]), sinks: S.sinks, treConfigPath: cfg },
  );
  assert.equal(code, 2);
  assert.match(S.err(), /outside your home directory/);
});

test("main: tre.json with a MISSING extra root → refuses startup (exit 2)", async (t) => {
  const { dir, models } = await workspace(t);
  const cfg = path.join(dir, "tre.json");
  fs.writeFileSync(cfg, JSON.stringify({ extraRoots: [path.join(dir, "nope")] }));
  const S = mkSinks();
  const code = await main(
    ["run", "x", "--tools", "none", "--models", models, "--cwd", dir],
    { streamFn: fakeStream([{ type: "text", text: "ok" }]), sinks: S.sinks, treConfigPath: cfg },
  );
  assert.equal(code, 2);
  assert.match(S.err(), /does not exist/);
});

test("main: malformed tre.json → refuses startup (exit 2), never a silent ignore", async (t) => {
  const { dir, models } = await workspace(t);
  const cfg = path.join(dir, "tre.json");
  fs.writeFileSync(cfg, '{"extraRoots": "nope"}');
  const S = mkSinks();
  const code = await main(
    ["run", "x", "--tools", "none", "--models", models, "--cwd", dir],
    { streamFn: fakeStream([{ type: "text", text: "ok" }]), sinks: S.sinks, treConfigPath: cfg },
  );
  assert.equal(code, 2);
  assert.match(S.err(), /'extraRoots' must be an array/);
});

test("main: tre.json maxTurns/maxContinuations are the durable baseline; the flags override", async (t) => {
  const { dir, models } = await workspace(t);
  const cfg = path.join(dir, "tre.json");
  fs.writeFileSync(cfg, JSON.stringify({ maxTurns: 777, maxContinuations: 5 }));
  const S = mkSinks();
  const code = await main(
    ["run", "x", "--tools", "none", "--models", models, "--cwd", dir],
    { streamFn: fakeStream([{ type: "text", text: "ok" }]), sinks: S.sinks, treConfigPath: cfg },
  );
  assert.equal(code, 0, `startup should succeed (stderr: ${S.err()})`);
  // The behavior summary shows the EFFECTIVE budget (tre.json's values).
  assert.match(S.err(), /turn budget: 777 turns\/cycle × 6 cycles \(max-continuations 5\)/);

  // The CLI flag WINS over tre.json (per-launch override).
  const S2 = mkSinks();
  const code2 = await main(
    ["run", "x", "--tools", "none", "--models", models, "--cwd", dir, "--max-turns", "42", "--max-continuations", "1"],
    { streamFn: fakeStream([{ type: "text", text: "ok" }]), sinks: S2.sinks, treConfigPath: cfg },
  );
  assert.equal(code2, 0, `startup should succeed (stderr: ${S2.err()})`);
  assert.match(S2.err(), /turn budget: 42 turns\/cycle × 2 cycles \(max-continuations 1\)/);
});

test("main: tre.json malformed budget keys → refuses startup (exit 2), fail-closed", async (t) => {
  const { dir, models } = await workspace(t);
  const cfg = path.join(dir, "tre.json");
  fs.writeFileSync(cfg, JSON.stringify({ maxTurns: "lots" }));
  const S = mkSinks();
  const code = await main(
    ["run", "x", "--tools", "none", "--models", models, "--cwd", dir],
    { streamFn: fakeStream([{ type: "text", text: "ok" }]), sinks: S.sinks, treConfigPath: cfg },
  );
  assert.equal(code, 2);
  assert.match(S.err(), /'maxTurns' must be a positive integer/);
});

test("main: no budget keys anywhere → no turn-budget line in the summary (derived default)", async (t) => {
  const { dir, models } = await workspace(t);
  const cfg = path.join(dir, "tre.json");
  fs.writeFileSync(cfg, "{}");
  const S = mkSinks();
  const code = await main(
    ["run", "x", "--tools", "none", "--models", models, "--cwd", dir],
    { streamFn: fakeStream([{ type: "text", text: "ok" }]), sinks: S.sinks, treConfigPath: cfg },
  );
  assert.equal(code, 0, `startup should succeed (stderr: ${S.err()})`);
  assert.doesNotMatch(S.err(), /turn budget:/);
});

test(
  "main: no tre.json → flag-only C35 behavior unchanged (no extra roots)",
  {
    // Hermetic only when the NORMAL lookup (nearest tre.json above the launch
    // dir, then ~/.tre/tre.json) finds nothing — otherwise the user's real
    // config would leak into this test.
    skip: findTreConfig(undefined, process.cwd(), process.env.HOME ?? "") !== null
      ? "a tre.json exists in the normal lookup path — cannot assert 'no config'"
      : false,
  },
  async (t) => {
    const { dir, models } = await workspace(t);
    const S = mkSinks();
    const code = await main(
      ["run", "x", "--tools", "none", "--models", models, "--cwd", dir],
      { streamFn: fakeStream([{ type: "text", text: "ok" }]), sinks: S.sinks },
    );
    assert.equal(code, 0, `startup should succeed (stderr: ${S.err()})`);
    // No extra roots → the summary line is absent.
    assert.doesNotMatch(S.err(), /extra roots:/);
  },
);
