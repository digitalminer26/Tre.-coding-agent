/**
 * Namespace lock door (platform wiring #1): sole occupancy under
 * contention, dead-claim sweep, symlinked-registry refusal,
 * release-only-own-claim, openManifest integration (real door
 * behind the G3-4 protocol).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeNamespaceLockDoor, NamespaceLockBusyError } from "../src/findings/namespace-lock.js";
import { openManifest } from "../src/findings/manifest-open.js";
import type { AuditorManifestRecord } from "../src/findings/records.js";

function ws() {
  const root = mkdtempSync(path.join(os.tmpdir(), "tre-nslock-"));
  mkdirSync(path.join(root, ".tre"), { recursive: true });
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test("nslock: acquire/release cycle; second acquire while held waits then refuses (never lockless)", () => {
  const { root, cleanup } = ws();
  try {
    const door = makeNamespaceLockDoor({ waitMs: 300, staleMs: 1000 });
    const h1 = door.acquire(root);
    assert.throws(() => door.acquire(root), NamespaceLockBusyError);
    h1.release();
    const h2 = door.acquire(root);
    h2.release();
    // double release is harmless
    h2.release();
  } finally { cleanup(); }
});

test("nslock: dead-pid stale claim is swept; live foreign claim blocks", () => {
  const { root, cleanup } = ws();
  try {
    const reg = path.join(root, ".tre", "workspace.namespace.lock");
    mkdirSync(reg, { recursive: true });
    // dead pid claim (pid 4194303 almost certainly dead; stale window tiny)
    writeFileSync(path.join(reg, `claim-4194303-${Date.now() - 60_000}-deadbeefcafe0001`), "4194303 x\n");
    const door = makeNamespaceLockDoor({ waitMs: 2000, staleMs: 1000 });
    const h = door.acquire(root);
    assert.ok(h !== null);
    h.release();
    // live foreign claim: our own pid, fresh claim name we do not own the handle for
    mkdirSync(reg, { recursive: true });
    const liveName = `claim-${process.pid}-${Date.now()}-0123456789abcdef`;
    writeFileSync(path.join(reg, liveName), `${process.pid} y\n`);
    assert.throws(() => door.acquire(root), NamespaceLockBusyError);
    rmSync(path.join(reg, liveName), { force: true });
  } finally { cleanup(); }
});

test("nslock: symlinked registry refuses (never followed); foreign files in registry are never removed", () => {
  const { root, cleanup } = ws();
  try {
    const ext = mkdtempSync(path.join(os.tmpdir(), "tre-nslockext-"));
    symlinkSync(ext, path.join(root, ".tre", "workspace.namespace.lock"));
    const door = makeNamespaceLockDoor({ waitMs: 100 });
    assert.throws(() => door.acquire(root), /symlink|refusing/);
    rmSync(ext, { recursive: true, force: true });
  } finally { cleanup(); }
  const w2 = ws();
  try {
    const reg = path.join(w2.root, ".tre", "workspace.namespace.lock");
    mkdirSync(reg, { recursive: true });
    writeFileSync(path.join(reg, "operator-note.txt"), "do not delete");
    const door = makeNamespaceLockDoor({ waitMs: 2000, staleMs: 1 });
    const h = door.acquire(w2.root);
    h.release();
    assert.ok(existsSync(path.join(reg, "operator-note.txt")), "foreign entry untouched");
    assert.ok(readdirSync(reg).includes("operator-note.txt"));
  } finally { w2.cleanup(); }
});

test("nslock-integration: openManifest under the real door; contended door refuses ambiguous before resolution", () => {
  const { root, cleanup } = ws();
  try {
    for (const [rel, c] of Object.entries({ "src/code.ts": "code\n", "docs/11.md": "contract\n" })) {
      const p = path.join(root, rel);
      mkdirSync(path.dirname(p), { recursive: true });
      writeFileSync(p, c);
      chmodSync(p, 0o600);
    }
    const segs = root.split(path.sep).filter(Boolean); let cur: string = path.sep;
    for (const s of segs) { cur = path.join(cur, s); try { chmodSync(cur, 0o750); } catch { /* sys */ } }
    const appended: AuditorManifestRecord[] = [];
    const deps = {
      lock: makeNamespaceLockDoor({ waitMs: 2000 }),
      aclProbe: { principalsWithModifyAuthority: () => [] as readonly string[] },
      attestedDedicatedEuid: typeof process.geteuid === "function" ? process.geteuid() : -1,
      appendManifest: (r: AuditorManifestRecord) => { appended.push(r); },
      now: () => 4242,
    };
    const r = openManifest({
      workspaceRoot: root, targetPath: "src/code.ts", contractTextPaths: ["docs/11.md"],
      assignments: [{ assignmentId: "A1", model: "m1", endpoint: "e", sessionIdRef: "s1" }],
      cycle: 1, episodeId: "ep",
    }, deps);
    assert.equal(r.status, "opened", JSON.stringify(r));
    assert.equal(appended.length, 1);
    // contended: hold the lock externally, open must refuse ambiguous
    const door = makeNamespaceLockDoor({ waitMs: 200 });
    const held = door.acquire(root);
    const r2 = openManifest({
      workspaceRoot: root, targetPath: "src/code.ts", contractTextPaths: ["docs/11.md"],
      assignments: [{ assignmentId: "A1", model: "m1", endpoint: "e", sessionIdRef: "s1" }],
      cycle: 2, episodeId: "ep",
    }, { ...deps, lock: door });
    assert.equal(r2.status, "refused");
    held.release();
  } finally { cleanup(); }
});
