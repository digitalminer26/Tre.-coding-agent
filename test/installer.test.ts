/**
 * Installer hardening (installer-hardening episode, D1-D5): the offline
 * bundle's user entry path — scripts/install-tre.sh + the shared node
 * gate + the generated one-command installer from release-publish.py.
 * Sandboxed HOME only (mkdtemp in os.tmpdir()); the real $HOME is
 * never touched. Mirrors test/partition-dependency-check.test.ts:
 * spawnSync("sh", [script], { cwd, env, encoding }) against fixtures.
 *
 * A NOTE ON THE FAKE NODE: the fake is a tiny sh script that answers
 * --version / -p 'process.versions...' with a chosen version so the
 * version gate can be driven without a real second Node install. It
 * must NOT handle the smoke test's `tre. --help` — that runs the fake
 * BUNDLE entrypoint instead (a sh script printing usage). This split
 * keeps the two version surfaces independent, exactly like production
 * (node runtime vs. the tre. entrypoint it executes).
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const root = process.cwd();
const installSh = path.join(root, "scripts/install-tre.sh");
const gateSh = path.join(root, "scripts/installer-node-gate.sh");
const GATE_BEGIN = "# >>> installer-node-gate v1 >>>";
const GATE_END = "# <<< installer-node-gate v1 <<<";

/** System dirs that must stay on PATH for coreutils (sh, mkdir, ...). */
const BASE_PATH = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":");

interface Fixture {
  dir: string;
  home: string;
  bundle: string;
  fakeBin: string;
}

function writeExe(p: string, content: string): void {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
  fs.chmodSync(p, 0o755);
}

/**
 * Build a sandbox: fake HOME, a fake bundle tree (dist + package.json
 * + copies of the real install scripts), and an empty fake-bin dir.
 * The real install-tre.sh and installer-node-gate.sh are COPIED in so
 * the script sources the gate from its own directory exactly as it
 * does in the shipped tarball.
 */
function makeFixture(): Fixture {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tre-installer-"));
  const home = path.join(dir, "home");
  const bundle = path.join(dir, "bundle");
  const fakeBin = path.join(dir, "fakebin");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(fakeBin, { recursive: true });
  // Minimal bundle: entrypoint that prints usage (smoke test target).
  writeExe(path.join(bundle, "dist/src/cli/main.js"),
    '#!/bin/sh\necho "usage: tre. [--help]"\nexit 0\n');
  fs.writeFileSync(path.join(bundle, "package.json"),
    JSON.stringify({ name: "tre-coding-agent", version: "0.0.0-test" }) + "\n");
  fs.copyFileSync(installSh, path.join(bundle, "install-tre.sh"));
  fs.chmodSync(path.join(bundle, "install-tre.sh"), 0o755);
  fs.copyFileSync(gateSh, path.join(bundle, "installer-node-gate.sh"));
  return { dir, home, bundle, fakeBin };
}

function cleanup(fx: Fixture): void {
  fs.rmSync(fx.dir, { recursive: true, force: true });
}

/**
 * Fake node: --version echoes the chosen version; the -p probe the
 * installer uses evaluates process.versions.node.split(".")[0], so
 * answer with the major number. Unknown args exit 0 silently.
 */
function fakeNode(fx: Fixture, version: string): void {
  const major = version.replace(/^v/, "").split(".")[0];
  writeExe(path.join(fx.fakeBin, "node"), `#!/bin/sh
case "$1" in
  --version) echo "${version}" ;;
  -p) echo "${major}" ;;
  *) echo "${version}" ;;
esac
`);
}

/** Env for spawning install-tre.sh: sandboxed HOME, fakebin first. */
function installEnv(fx: Fixture, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    HOME: fx.home,
    PATH: `${fx.fakeBin}:${BASE_PATH}`,
    SHELL: "/bin/sh",
    ...extra,
  };
}

function runInstall(fx: Fixture, args: string[], env: NodeJS.ProcessEnv):
    { status: number | null; out: string } {
  const r = spawnSync("sh", [path.join(fx.bundle, "install-tre.sh"), ...args],
    { cwd: fx.bundle, env, encoding: "utf8", timeout: 60000 });
  return { status: r.status, out: `${r.stdout ?? ""}\n${r.stderr ?? ""}` };
}

// t1: pins the D1 regression — missing Node used to exit 1 with a bare
// one-liner and no install path; now exit 2 + per-OS hints (brew /
// nodejs.org mentioned) so the user can act without searching.
test("installer: missing node exits 2 with actionable hints", () => {
  const fx = makeFixture();
  try {
    const r = runInstall(fx, ["install"], installEnv(fx));
    assert.equal(r.status, 2, r.out);
    assert.match(r.out, /brew install node@22|brew\.sh/);
    assert.match(r.out, /nodejs\.org/);
    assert.match(r.out, /--with-node|TRE_WITH_NODE/);
  } finally { cleanup(fx); }
});

// t2: pins the upgrade-path regression — a too-old Node must say
// "upgrade" with concrete commands, not just fail.
test("installer: old node (v18) exits 2 with upgrade wording", () => {
  const fx = makeFixture();
  try {
    fakeNode(fx, "v18.19.0");
    const r = runInstall(fx, ["install"], installEnv(fx));
    assert.equal(r.status, 2, r.out);
    assert.match(r.out, /v18\.19\.0/);
    assert.match(r.out, /brew install node@22|nvm install 22|fnm install 22|nodejs\.org/);
  } finally { cleanup(fx); }
});

// t3: happy path — good Node deploys: symlink resolves to the
// entrypoint, is executable, and the smoke test through it passes.
test("installer: good node deploys, symlink resolves, smoke passes", () => {
  const fx = makeFixture();
  try {
    fakeNode(fx, "v22.14.0");
    const r = runInstall(fx, ["install"], installEnv(fx));
    assert.equal(r.status, 0, r.out);
    const link = path.join(fx.home, ".local/bin/tre.");
    assert.ok(fs.existsSync(link), "symlink must exist");
    assert.ok(fs.statSync(link).isFile(), "symlink must resolve to a file");
    assert.ok((fs.statSync(link).mode & 0o111) !== 0, "entrypoint must be executable");
    const help = spawnSync(link, ["--help"], { encoding: "utf8" });
    assert.equal(help.status, 0, `${help.stdout}${help.stderr}`);
    assert.match(`${help.stdout}`, /usage: tre\./);
  } finally { cleanup(fx); }
});

// t4: pins the D4 ln-into-directory misinstall — a pre-existing
// DIRECTORY at ~/.local/bin/tre. must be refused (not rm -rf'd, not
// silently shadowed by a nested link), with the removal command named.
test("installer: pre-existing directory at BINDIR/tre. is refused intact", () => {
  const fx = makeFixture();
  try {
    fakeNode(fx, "v22.14.0");
    const dirLink = path.join(fx.home, ".local/bin/tre.");
    fs.mkdirSync(dirLink, { recursive: true });
    fs.writeFileSync(path.join(dirLink, "keep.txt"), "precious\n");
    const r = runInstall(fx, ["install"], installEnv(fx));
    assert.notEqual(r.status, 0, r.out);
    assert.match(r.out, /ERROR.*directory|refusing/);
    assert.match(r.out, /rm -rf \S*\/tre\./);
    assert.ok(fs.statSync(dirLink).isDirectory(), "directory must survive");
    assert.equal(fs.readFileSync(path.join(dirLink, "keep.txt"), "utf8"), "precious\n");
    // The silent-misinstall shape must NOT appear either.
    assert.ok(!fs.existsSync(path.join(dirLink, "main.js")),
      "ln must not have created a nested link inside the directory");
  } finally { cleanup(fx); }
});

function assertRcContains(fx: Fixture, rcName: string): void {
  const rc = path.join(fx.home, rcName);
  assert.ok(fs.existsSync(rc), `${rcName} must be written`);
  assert.match(fs.readFileSync(rc, "utf8"), /\.local\/bin/);
}
function assertRcAbsent(fx: Fixture, rcName: string): void {
  const rc = path.join(fx.home, rcName);
  assert.ok(!fs.existsSync(rc) || !fs.readFileSync(rc, "utf8").includes(".local/bin"),
    `${rcName} must not gain a PATH line`);
}

// t5: pins the rc-selection matrix (D3 non-fish branch) — $SHELL is
// inherited even under `sh`, so zsh/bash must win over the
// ZSH_VERSION/BASH_VERSION fallbacks; neither means ~/.profile; and
// BINDIR already on PATH means no rc is touched at all.
test("installer: rc selection zsh/bash/profile + PATH-present no-op", () => {
  // zsh -> .zshrc
  {
    const fx = makeFixture();
    try {
      fakeNode(fx, "v22.14.0");
      const env = installEnv(fx, { SHELL: "/bin/zsh" });
      delete env.ZSH_VERSION; delete env.BASH_VERSION;
      const r = runInstall(fx, ["install"], env);
      assert.equal(r.status, 0, r.out);
      assertRcContains(fx, ".zshrc");
      assertRcAbsent(fx, ".profile");
    } finally { cleanup(fx); }
  }
  // bash -> .bashrc
  {
    const fx = makeFixture();
    try {
      fakeNode(fx, "v22.14.0");
      const env = installEnv(fx, { SHELL: "/bin/bash" });
      delete env.ZSH_VERSION; delete env.BASH_VERSION;
      const r = runInstall(fx, ["install"], env);
      assert.equal(r.status, 0, r.out);
      assertRcContains(fx, ".bashrc");
    } finally { cleanup(fx); }
  }
  // neither + no version vars -> .profile
  {
    const fx = makeFixture();
    try {
      fakeNode(fx, "v22.14.0");
      const env = installEnv(fx, { SHELL: "/bin/sh" });
      delete env.ZSH_VERSION; delete env.BASH_VERSION;
      const r = runInstall(fx, ["install"], env);
      assert.equal(r.status, 0, r.out);
      assertRcContains(fx, ".profile");
    } finally { cleanup(fx); }
  }
  // PATH already contains BINDIR -> no rc written
  {
    const fx = makeFixture();
    try {
      fakeNode(fx, "v22.14.0");
      const bindir = path.join(fx.home, ".local/bin");
      const env = installEnv(fx, {
        SHELL: "/bin/zsh",
        PATH: `${fx.fakeBin}:${bindir}:${BASE_PATH}`,
      });
      const r = runInstall(fx, ["install"], env);
      assert.equal(r.status, 0, r.out);
      assertRcAbsent(fx, ".zshrc");
      assertRcAbsent(fx, ".profile");
    } finally { cleanup(fx); }
  }
});

// t6: pins the D3 fish regression — fish ignores the POSIX rcs, so
// PATH must be set through the universal fish_user_paths variable via
// fish_config, and NO rc file may be edited for fish users.
test("installer: fish present uses fish_config fish_user_paths, no rc edit", () => {
  const fx = makeFixture();
  try {
    fakeNode(fx, "v22.14.0");
    const log = path.join(fx.dir, "fish-argv.log");
    // Fake fish: records argv; the `echo $fish_user_paths` probe
    // returns empty (BINDIR not yet present) so the set must fire.
    // A real fish would expand $fish_user_paths itself; the shim
    // receives it literally, which is exactly what we assert on.
    writeExe(path.join(fx.fakeBin, "fish"), `#!/bin/sh
printf '%s\\n' "$@" >> "${log}"
case "$*" in
  *"echo $fish_user_paths"*) echo "" ;;
  *) : ;;
esac
exit 0
`);
    const env = installEnv(fx, { SHELL: "/usr/local/bin/fish" });
    const r = runInstall(fx, ["install"], env);
    assert.equal(r.status, 0, r.out);
    const argv = fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "";
    assert.match(argv, /fish_config/);
    assert.match(argv, /fish_user_paths/);
    assert.match(argv, /\.local\/bin/);
    assertRcAbsent(fx, ".profile");
    assertRcAbsent(fx, ".zshrc");
    assertRcAbsent(fx, ".bashrc");
  } finally { cleanup(fx); }
});

// t7: pins the D2 drift regression — the generated installer's
// embedded node-gate block must be byte-identical to the canonical
// block in scripts/installer-node-gate.sh (which install-tre.sh
// sources). Generation goes through release-publish.py's
// build_installer_text() so the test exercises the real code path.
test("installer: drift pin — generated installer gate block is byte-identical", () => {
  const gateText = fs.readFileSync(gateSh, "utf8");
  const b = gateText.indexOf(GATE_BEGIN);
  const e = gateText.indexOf(GATE_END);
  assert.ok(b >= 0 && e > b, "gate file must carry the v1 markers");
  const canonical = gateText.slice(b, e + GATE_END.length);
  const py = [
    "import importlib.util,sys",
    "spec=importlib.util.spec_from_file_location('rp', sys.argv[1])",
    "m=importlib.util.module_from_spec(spec); spec.loader.exec_module(m)",
    "sys.stdout.write(m.build_installer_text('octo/tre','v0.0.0','x.tgz'))",
  ].join("\n");
  const gen = spawnSync("python3", ["-c", py, path.join(root, "scripts/release-publish.py")],
    { cwd: root, encoding: "utf8", timeout: 60000 });
  assert.equal(gen.status, 0, `${gen.stdout}\n${gen.stderr}`);
  const text = gen.stdout;
  const b2 = text.indexOf(GATE_BEGIN);
  const e2 = text.indexOf(GATE_END);
  assert.ok(b2 >= 0 && e2 > b2, "generated installer must carry the v1 markers");
  assert.equal(text.slice(b2, e2 + GATE_END.length), canonical,
    "embedded gate block must be byte-identical to scripts/installer-node-gate.sh");
});

// t8: pins the D1 opt-in regression — TRE_WITH_NODE=1 with NO node
// must bootstrap from the official tarball WITHOUT the real network,
// verify sha256, wire the new bin/ onto PATH, and NEVER run sudo or
// touch system paths. curl/tar/shasum are fakes that fabricate a
// fake node tree; every fake invocation is logged for assertions.
test("installer: TRE_WITH_NODE=1 bootstraps offline-stubbed, no sudo, PATH wired", () => {
  const fx = makeFixture();
  try {
    // No fake node at all: the bootstrap must supply one.
    const log = path.join(fx.dir, "tool-argv.log");
    const tarballHome = path.join(fx.dir, "fake-node-dist");
    fs.mkdirSync(tarballHome, { recursive: true });
    // Build a REAL tarball of a fake node tree so the real tar
    // extraction path in node_bootstrap is exercised end to end.
    const treeRoot = path.join(fx.dir, "treebuild", "node-v22.14.0-darwin-arm64");
    writeExe(path.join(treeRoot, "bin/node"), `#!/bin/sh
case "$1" in
  --version) echo "v22.14.0" ;;
  -p) echo "22" ;;
  *) echo "v22.14.0" ;;
esac
`);
    fs.mkdirSync(path.join(treeRoot, "lib"), { recursive: true });
    const plat = `${process.platform === "darwin" ? "darwin" : "linux"}-${process.arch === "arm64" ? "arm64" : "x64"}`;
    const tarballName = `node-v22.14.0-${plat}.tar.gz`;
    const mk = spawnSync("tar", ["czf", path.join(tarballHome, tarballName),
      "-C", path.join(fx.dir, "treebuild"), `node-v22.14.0-${plat}`],
      { encoding: "utf8" });
    assert.equal(mk.status, 0, `${mk.stdout}${mk.stderr}`);
    const digest = crypto.createHash("sha256")
      .update(fs.readFileSync(path.join(tarballHome, tarballName))).digest("hex");
    fs.writeFileSync(path.join(tarballHome, "SHASUMS256.txt"),
      `${digest}  ${tarballName}\n`);

    // Fake curl: copies the fabricated dist files to the -o target.
    writeExe(path.join(fx.fakeBin, "curl"), `#!/bin/sh
printf 'curl %s\\n' "$*" >> "${log}"
out=""; url=""
while [ $# -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift 2 ;;
    http*) url="$1"; shift ;;
    *) shift ;;
  esac
done
base=$(basename "$url")
cp "${tarballHome}/$base" "$out"
`);
    // Fake shasum: real digest of the file, same output shape.
    writeExe(path.join(fx.fakeBin, "shasum"), `#!/bin/sh
printf 'shasum %s\\n' "$*" >> "${log}"
file=""
for a in "$@"; do case "$a" in -*) ;; *) file="$a" ;; esac; done
# -a 256 consumed above; delegate to the real tool by absolute path.
exec /usr/bin/shasum -a 256 "$file"
`);
    // Fake sudo: records any attempt (bootstrap must never call it).
    writeExe(path.join(fx.fakeBin, "sudo"), `#!/bin/sh
printf 'SUDO-INVOKED %s\\n' "$*" >> "${log}"
echo "sudo stub: refusing" >&2
exit 1
`);

    const env = installEnv(fx, { TRE_WITH_NODE: "1", SHELL: "/bin/zsh" });
    const r = runInstall(fx, ["install"], env);
    assert.equal(r.status, 0, r.out);
    const bootNode = path.join(fx.home, ".tre/node/bin/node");
    assert.ok(fs.existsSync(bootNode), "bootstrap must install $HOME/.tre/node/bin/node");
    const argv = fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "";
    assert.match(argv, /curl/);
    assert.match(argv, /nodejs\.org|SHASUMS256/);
    assert.ok(!argv.includes("SUDO-INVOKED"), "bootstrap must never run sudo");
    // PATH was wired for this process: the installer's own version
    // output names the bootstrapped v22.14.0.
    assert.match(r.out, /v22\.14\.0/);
    // And the deploy completed: symlink resolves.
    assert.ok(fs.existsSync(path.join(fx.home, ".local/bin/tre.")),
      "deploy must complete after bootstrap");
  } finally { cleanup(fx); }
});

// t9: pins the offline-first half of D1 — without the flag/env, a
// missing node must NOT trigger any download attempt at all (no curl
// invocation is logged; the installer exits 2 with hints only).
test("installer: missing node without opt-in never attempts a download", () => {
  const fx = makeFixture();
  try {
    const log = path.join(fx.dir, "curl-argv.log");
    writeExe(path.join(fx.fakeBin, "curl"), `#!/bin/sh
printf 'curl %s\\n' "$*" >> "${log}"
exit 1
`);
    const r = runInstall(fx, ["install"], installEnv(fx));
    assert.equal(r.status, 2, r.out);
    assert.ok(!fs.existsSync(log), "no network tool may run without --with-node");
  } finally { cleanup(fx); }
});

// t10: pins A1 — Node 20 <= v < 22 proceeds (exit 0) with a ">= 22
// recommended" note, rather than a hard failure. Would catch a gate
// that treats any non-22 node as fatal.
test("installer: A1 node v20 proceeds with a >=22 note", () => {
  const fx = makeFixture();
  try {
    fakeNode(fx, "v20.18.0");
    const r = runInstall(fx, ["install"], installEnv(fx));
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, />= 22 recommended|Node 20 works/);
    assert.ok(fs.existsSync(path.join(fx.home, ".local/bin/tre.")));
  } finally { cleanup(fx); }
});

// Count actual PATH-export lines (not the "already mentions" note line)
function countPathExportLines(fx: Fixture, rcName: string): number {
  const rc = path.join(fx.home, rcName);
  if (!fs.existsSync(rc)) return 0;
  return fs.readFileSync(rc, "utf8").split("\n").filter((l) =>
    /^export PATH=.*\.local\/bin/.test(l)).length;
}

// t11: pins A4 — duplicate PATH entry guard. Running install twice
// (zsh) must leave exactly one export PATH line for BINDIR in .zshrc.
// Would catch a guard that re-appends on every run.
// t11: pins A4 — duplicate PATH entry guard. Running install twice
// (zsh) must leave exactly one export PATH line for BINDIR in .zshrc.
// Would catch a guard that re-appends on every run.
// NOTE: DEST is set to the bundle dir itself so HERE==DEST and the
// tree is NOT moved away between runs (the install moves the tree
// when DEST differs from HERE).
test("installer: A4 install-twice writes exactly one PATH entry", () => {
  const fx = makeFixture();
  try {
    fakeNode(fx, "v22.14.0");
    const env = installEnv(fx, { SHELL: "/bin/zsh" });
    delete env.ZSH_VERSION; delete env.BASH_VERSION;
    const r1 = runInstall(fx, ["install", fx.bundle], env);
    assert.equal(r1.status, 0, r1.out);
    const r2 = runInstall(fx, ["install", fx.bundle], env);
    assert.equal(r2.status, 0, r2.out);
    assert.equal(countPathExportLines(fx, ".zshrc"), 1,
      "expected exactly one PATH export line, got: " +
      fs.readFileSync(path.join(fx.home, ".zshrc"), "utf8"));
  } finally { cleanup(fx); }
});

// t12: pins A5 — replace-then-reinstall: a second install over the
// installer's own symlink at ~/.local/bin/tre. must succeed (ln -sf
// replaces a symlink), leaving a working symlink. Would catch a guard
// that refuses any existing ~/.local/bin/tre. entry.
// NOTE: lstatSync (not statSync) — stat follows the symlink to its
// target file and would report isSymbolicLink() === false.
test("installer: A5 reinstall over own symlink succeeds", () => {
  const fx = makeFixture();
  try {
    fakeNode(fx, "v22.14.0");
    const env = installEnv(fx, { SHELL: "/bin/zsh" });
    delete env.ZSH_VERSION; delete env.BASH_VERSION;
    const r1 = runInstall(fx, ["install", fx.bundle], env);
    assert.equal(r1.status, 0, r1.out);
    const link = path.join(fx.home, ".local/bin/tre.");
    assert.ok(fs.lstatSync(link).isSymbolicLink(), "first install: symlink");
    const r2 = runInstall(fx, ["install", fx.bundle], env);
    assert.equal(r2.status, 0, r2.out);
    assert.ok(fs.lstatSync(link).isSymbolicLink(), "second install: still a symlink");
    const help = spawnSync(link, ["--help"], { encoding: "utf8" });
    assert.equal(help.status, 0, `${help.stdout}${help.stderr}`);
  } finally { cleanup(fx); }
});

/** Generate the one-command installer text via release-publish.py's real code path. */
function generateInstallerText(): string {
  const py = [
    "import importlib.util,sys",
    "spec=importlib.util.spec_from_file_location('rp', sys.argv[1])",
    "m=importlib.util.module_from_spec(spec); spec.loader.exec_module(m)",
    "sys.stdout.write(m.build_installer_text('octo/tre','v0.0.0','x.tgz'))",
  ].join("\n");
  const gen = spawnSync("python3", ["-c", py, path.join(root, "scripts/release-publish.py")],
    { cwd: root, encoding: "utf8", timeout: 60000 });
  assert.equal(gen.status, 0, `${gen.stdout}\n${gen.stderr}`);
  return gen.stdout;
}

// t13: pins A2 — the GENERATED installer must never bootstrap without
// opt-in. Missing node + no TRE_WITH_NODE -> exit 2 + hints, and
// crucially no download is attempted (exit happens before curl).
test("installer: A2 generated installer never bootstraps without opt-in", () => {
  const fx = makeFixture();
  try {
    const installerPath = path.join(fx.dir, "generated-installer.sh");
    fs.writeFileSync(installerPath, generateInstallerText());
    fs.chmodSync(installerPath, 0o755);
    const log = path.join(fx.dir, "curl-argv.log");
    writeExe(path.join(fx.fakeBin, "curl"), `#!/bin/sh
printf 'curl %s\\n' "$*" >> "${log}"
exit 1
`);
    const r = spawnSync("sh", [installerPath],
      { cwd: fx.dir, env: installEnv(fx), encoding: "utf8", timeout: 60000 });
    assert.equal(r.status, 2, `${r.stdout}${r.stderr}`);
    assert.ok(!fs.existsSync(log), "generated installer must not curl without opt-in");
    assert.match(`${r.stdout}${r.stderr}`, /nodejs\.org|--with-node|TRE_WITH_NODE/);
  } finally { cleanup(fx); }
});

// t14: pins A3 — release-publish.py must die at generation when the
// gate snippet lacks the v1 markers (no silent fallback to a drifted
// block). Would catch load_node_gate_block silently proceeding.
test("installer: A3 missing-snippet death at generation", () => {
  const fx = makeFixture();
  try {
    const brokenGate = path.join(fx.dir, "installer-node-gate.sh");
    fs.writeFileSync(brokenGate, "# some gate logic with no markers\n");
    const py = [
      "import importlib.util,sys",
      "spec=importlib.util.spec_from_file_location('rp', sys.argv[1])",
      "m=importlib.util.module_from_spec(spec); spec.loader.exec_module(m)",
      "m.load_node_gate_block(sys.argv[2])",
      "print('SHOULD NOT REACH')",
    ].join("\n");
    const gen = spawnSync("python3", ["-c", py, path.join(root, "scripts/release-publish.py"), brokenGate],
      { cwd: root, encoding: "utf8", timeout: 60000 });
    assert.notEqual(gen.status, 0, "generation must die when the gate lacks markers");
    assert.match(gen.stderr, /markers|refusing|required/);
  } finally { cleanup(fx); }
});

// t15: pins A7 — end-to-end: build a REAL tarball, extract into a
// sandbox HOME, run its install-tre.sh with node on PATH, assert the
// tre. symlink resolves and the smoke test passes. This is the end-to-
// end test the implementer skipped ("full tarball build not re-run").
// NOTE: a fake node answering --version/-p as v22 drives the gate, but
// must exec the REAL node (process.execPath) when asked to run a
// script, else the real dist entrypoint (main.js) cannot execute.
test("installer: A7 end-to-end tarball build, extract, install, smoke", () => {
  const fx = makeFixture();
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "tre-a7-out-"));
  const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
  const tarball = path.join(outDir, `tre-coding-agent-${version}-offline.tgz`);
  try {
    // Build the real tarball (unconditional build, offline cache).
    const build = spawnSync("sh", [path.join(root, "scripts/build-offline-tarball.sh"),
      root, outDir],
      { cwd: root, env: { ...process.env, PATH: `/Users/xilcilus/.nvm/versions/node/v20.20.2/bin:${process.env.PATH}` },
        encoding: "utf8", timeout: 100000 });
    assert.equal(build.status, 0, `tarball build failed:\n${build.stdout}\n${build.stderr}`);
    assert.ok(fs.existsSync(tarball), "tarball artifact must exist");

    // Extract into a staging tree mirroring the shipped package layout.
    const stage = path.join(fx.dir, "stage");
    fs.mkdirSync(stage, { recursive: true });
    spawnSync("tar", ["xzf", tarball, "-C", stage, "--strip-components=1"],
      { encoding: "utf8" });
    // The tarball strips to package/ root; contents land directly in stage/.
    const bundleRoot = path.join(fx.dir, "bundle2");
    fs.mkdirSync(bundleRoot, { recursive: true });
    // copy package contents to bundle root
    for (const entry of fs.readdirSync(stage)) {
      fs.cpSync(path.join(stage, entry), path.join(bundleRoot, entry), { recursive: true });
    }

    const home = path.join(fx.dir, "home2");
    fs.mkdirSync(home, { recursive: true });
    const bindir = path.join(home, ".local/bin");
    fs.mkdirSync(bindir, { recursive: true });

    // Fake node: gate sees v22, but script execution delegates to real node.
    const realNode = process.execPath;
    writeExe(path.join(fx.fakeBin, "node"), `#!/bin/sh
REAL_NODE=${realNode}
case "$1" in
  --version) echo "v22.14.0" ;;
  -p) echo "22" ;;
  *) exec "$REAL_NODE" "$@" ;;
esac
`);

    const env = installEnv(fx, { HOME: home, SHELL: "/bin/zsh" });
    delete env.ZSH_VERSION; delete env.BASH_VERSION;
    const r = spawnSync("sh", [path.join(bundleRoot, "install-tre.sh"), "install"],
      { cwd: bundleRoot, env, encoding: "utf8", timeout: 60000 });
    assert.equal(r.status, 0, `install failed:\n${r.stdout}\n${r.stderr}`);

    const link = path.join(bindir, "tre.");
    assert.ok(fs.existsSync(link), "tre. symlink must exist");
    assert.ok(fs.lstatSync(link).isSymbolicLink(), "tre. must be a symlink");
    assert.ok((fs.lstatSync(link).mode & 0o111) !== 0, "tre. symlink target must be executable");
    const help = spawnSync(link, ["--help"], { encoding: "utf8" });
    assert.equal(help.status, 0, `smoke test failed:\n${help.stdout}\n${help.stderr}`);
    assert.match(`${help.stdout}`, /Tre Coding Agent/);
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
    cleanup(fx);
  }
});
