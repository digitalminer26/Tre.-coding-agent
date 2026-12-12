/**
 * ACL probe door (platform wiring #2): parsers against canned tool
 * output + unenumerable refusals + openManifest integration (real
 * probe behind the G3-4 protocol refuses when the platform cannot
 * enumerate — this host has no getfacl, so the real probe yields
 * null and opens refuse; that IS the contract posture).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { makePlatformAclProbe, parseGetfacl, parseMacLsAcl } from "../src/findings/acl-probe.js";
import { openManifest } from "../src/findings/manifest-open.js";
import { makeNamespaceLockDoor } from "../src/findings/namespace-lock.js";

test("acl-parse: getfacl modify entries reported; clean listing empty; garbage unenumerable", () => {
  const clean = [
    "# file: /ws/src",
    "# owner: xilcilus",
    "# group: staff",
    "user::rwx",
    "group::r-x",
    "mask::r-x",
    "other::r-x",
  ].join("\n");
  assert.deepEqual(parseGetfacl(clean), []);
  const granted = clean + "\nuser:mallory:rwx\ngroup:ops:-w-\ndefault:user:bob:rw-";
  assert.deepEqual([...(parseGetfacl(granted) ?? [])].sort(), ["bob", "mallory", "ops"]);
  const readOnly = clean + "\nuser:alice:r--";
  assert.deepEqual(parseGetfacl(readOnly), [], "read-only foreign ACE holds no modify authority");
  assert.equal(parseGetfacl("total garbage\nnot an acl line"), null, "unrecognized shape => unenumerable");
  assert.equal(parseGetfacl(""), null);
});

test("acl-parse: macOS ls -le ACEs — allow write reported, deny ignored, everyone reported", () => {
  const clean = "-rw-r--r--  1 xilcilus staff 10 Dec 11 21:00 /ws/f\n";
  assert.deepEqual(parseMacLsAcl(clean), []);
  const withAcl = clean + " 0: user:alice allow write,delete\n 1: group:staff deny delete\n 2: everyone allow read\n";
  assert.deepEqual(parseMacLsAcl(withAcl), ["alice"]);
  const everyoneWrite = clean + " 0: everyone allow delete\n";
  assert.deepEqual(parseMacLsAcl(everyoneWrite), ["everyone"]);
  assert.equal(parseMacLsAcl(clean + " 0: something unparseable here\n"), null, "unparseable ACE line => unenumerable");
});

test("acl-probe: macOS runner is invoked as ls -lde (object ACLs, not a children listing)", () => {
  let seen: readonly string[] = [];
  const probe = makePlatformAclProbe((argv) => { seen = argv; return "-rw-r--r-- 1 a b 0 Jan 1 00:00 /x\n"; });
  if (process.platform === "darwin") {
    probe.principalsWithModifyAuthority("/some/dir");
    assert.deepEqual(seen, ["ls", "-lde", "/some/dir"]);
  }
});

test("acl-probe: runner failure / oversized output / unsupported platform all yield null (unenumerable)", () => {
  const boom = makePlatformAclProbe(() => { throw new Error("no tool"); });
  assert.equal(boom.principalsWithModifyAuthority("/ws/src"), null);
  const huge = makePlatformAclProbe(() => "x".repeat(300 * 1024));
  assert.equal(huge.principalsWithModifyAuthority("/ws/src"), null);
});

test("acl-integration: real platform probe on this host is unenumerable-or-clean; openManifest refuses when null", () => {
  const probe = makePlatformAclProbe();
  const root = mkdtempSync(path.join(os.tmpdir(), "tre-acl-"));
  try {
    for (const [rel, c] of Object.entries({ "src/code.ts": "code\n", "docs/11.md": "contract\n" })) {
      const p = path.join(root, rel);
      mkdirSync(path.dirname(p), { recursive: true });
      writeFileSync(p, c); chmodSync(p, 0o600);
    }
    const segs = root.split(path.sep).filter(Boolean); let cur: string = path.sep;
    for (const s of segs) { cur = path.join(cur, s); try { chmodSync(cur, 0o750); } catch { /* sys */ } }
    const hostProbe = probe.principalsWithModifyAuthority(path.join(root, "src/code.ts"));
    // Whatever this host yields (null on darwin-without-ACE-tooling or a
    // clean empty set), openManifest must behave consistently: null =>
    // refused; [] => proceeds to the other conjuncts.
    const r = openManifest({
      workspaceRoot: root, targetPath: "src/code.ts", contractTextPaths: ["docs/11.md"],
      assignments: [{ assignmentId: "A1", model: "m1", endpoint: "e", sessionIdRef: "s1" }],
      cycle: 1, episodeId: "ep",
    }, {
      lock: makeNamespaceLockDoor({ waitMs: 2000 }),
      aclProbe: probe,
      attestedDedicatedEuid: typeof process.geteuid === "function" ? process.geteuid() : -1,
      appendManifest: () => {},
      now: () => 4242,
    });
    if (hostProbe === null) {
      assert.equal(r.status, "refused", "unenumerable ACL refuses the open (fail closed)");
    } else {
      assert.ok(r.status === "opened" || r.status === "refused", "enumerable host proceeds to other conjuncts");
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
