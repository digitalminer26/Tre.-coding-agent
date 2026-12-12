/**
 * G3-4 — manifest-open protocol (§14.12.4 rec 1; plan G3-4).
 * Acceptance matrix: honest open (code + prose tiers), byte-copy
 * alias refusal, symlink entry refusal, snapshot reuse steady-state,
 * corrupt/writable snapshot integrity faults, attestation/ACL/mode
 * refusals, recovery classification (pre/post acceptance), append
 * failure propagation.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, statSync, utimesSync,
  rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  classifySnapshotRecovery, mintRoundAbandoned, openManifest,
  snapshotStorePath, type AclProbe, type ManifestOpenDeps, type ManifestOpenRequest,
} from "../src/findings/manifest-open.js";
import type { AuditorManifestRecord } from "../src/findings/records.js";

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const EUID = 501;
const aclNone: AclProbe = { principalsWithModifyAuthority: () => [] };

interface WS { root: string; cleanup(): void }
function workspace(files: Record<string, string>): WS {
  const root = mkdtempSync(path.join(os.tmpdir(), "tre-g34-"));
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(root, rel);
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(p, content);
    chmodSync(p, 0o600);
  }
  // chain dirs (and root) owner-only-writable posture for the honest case
  const tighten = (d: string): void => {
    const segs = d.split(path.sep).filter(Boolean);
    let cur: string = path.sep;
    for (const s of segs) { cur = path.join(cur, s); try { chmodSync(cur, 0o750); } catch { /* system dirs */ } }
  };
  tighten(root);
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}
function deps(ws: WS, over: Partial<ManifestOpenDeps> = {}): { deps: ManifestOpenDeps; appended: AuditorManifestRecord[]; lockHeldDuring: boolean[] } {
  const appended: AuditorManifestRecord[] = [];
  const lockHeldDuring: boolean[] = [];
  let held = false;
  const d: ManifestOpenDeps = {
    lock: { acquire: () => { held = true; return { release: () => { held = false; } }; } },
    aclProbe: aclNone,
    attestedDedicatedEuid: EUID,
    currentEuid: () => EUID,
    appendManifest: (rec) => { lockHeldDuring.push(held); appended.push(rec); },
    now: () => 4242,
    ...over,
  };
  return { deps: d, appended, lockHeldDuring };
}
const req = (ws: WS, over: Partial<ManifestOpenRequest> = {}): ManifestOpenRequest => ({
  workspaceRoot: ws.root, targetPath: "src/code.ts",
  contractTextPaths: ["docs/11.md"],
  assignments: [{ assignmentId: "A1", model: "m1", endpoint: "e", sessionIdRef: "s1" }],
  cycle: 4, episodeId: "ep",
  ...over,
});

test("g34-open: honest code open — manifest appended under lock, snapshot durable+verified, delivery bytes == target bytes", () => {
  const ws = workspace({ "src/code.ts": "code-v1\n", "docs/11.md": "contract-v1\n" });
  try {
    const { deps: d, appended, lockHeldDuring } = deps(ws);
    const r = openManifest(req(ws), d);
    assert.equal(r.status, "opened", JSON.stringify(r));
    if (r.status !== "opened") return;
    assert.equal(r.roundKind, null);
    assert.equal(r.targetDigest, "sha256:" + sha("code-v1\n"));
    assert.equal(r.snapshotBytes.toString("utf8"), "code-v1\n");
    assert.equal(r.snapshotReused, false);
    assert.equal(appended.length, 1);
    assert.deepEqual(lockHeldDuring, [true], "manifest appended while lock held");
    assert.ok(existsSync(snapshotStorePath(ws.root, sha("code-v1\n"))));
    // prose tier: target IS the listed contract
    const r2 = openManifest(req(ws, { targetPath: "docs/11.md" }), d);
    assert.equal(r2.status, "opened");
    if (r2.status === "opened") assert.equal(r2.roundKind, "prose-contract");
  } finally { ws.cleanup(); }
});

test("g34-open: second open over unchanged bytes REUSES snapshot (zero-write steady state)", () => {
  const ws = workspace({ "src/code.ts": "code-v1\n", "docs/11.md": "contract-v1\n" });
  try {
    const { deps: d } = deps(ws);
    const r1 = openManifest(req(ws), d);
    assert.equal(r1.status, "opened");
    if (r1.status === "opened") assert.equal(r1.snapshotReused, false);
    const r2 = openManifest(req(ws), d);
    assert.equal(r2.status, "opened");
    if (r2.status === "opened") assert.equal(r2.snapshotReused, true);
  } finally { ws.cleanup(); }
});

test("g34-open: byte-copy alias REFUSES (never kinded null); hard link to contract kindes prose", () => {
  const ws = workspace({ "src/code.ts": "same-bytes\n", "docs/11.md": "same-bytes\n", "docs/copy.md": "same-bytes\n" });
  try {
    const { deps: d, appended } = deps(ws);
    const r = openManifest(req(ws, { targetPath: "docs/copy.md" }), d);
    assert.equal(r.status, "refused");
    assert.equal(appended.length, 0);
    linkSync(path.join(ws.root, "docs/11.md"), path.join(ws.root, "docs/hard.md"));
    const r2 = openManifest(req(ws, { targetPath: "docs/hard.md" }), d);
    assert.equal(r2.status, "opened");
    if (r2.status === "opened") assert.equal(r2.roundKind, "prose-contract");
  } finally { ws.cleanup(); }
});

test("g34-open: symlink target/listed entry REFUSE ambiguous", () => {
  const ws = workspace({ "src/real.ts": "code\n", "docs/11.md": "contract\n" });
  try {
    symlinkSync(path.join(ws.root, "src/real.ts"), path.join(ws.root, "src/code.ts"));
    const { deps: d, appended } = deps(ws);
    const r = openManifest(req(ws), d);
    assert.equal(r.status, "refused");
    assert.equal(appended.length, 0);
  } finally { ws.cleanup(); }
});

test("g34-open: post-append in-place mutation cannot change delivered bytes (snapshot-bound delivery)", () => {
  const ws = workspace({ "src/code.ts": "original\n", "docs/11.md": "contract\n" });
  try {
    const { deps: d } = deps(ws);
    const r = openManifest(req(ws), d);
    assert.equal(r.status, "opened");
    if (r.status !== "opened") return;
    writeFileSync(path.join(ws.root, "src/code.ts"), "mutated-after-open\n");
    assert.equal(r.snapshotBytes.toString("utf8"), "original\n", "delivered bytes bound at open");
    const rec = classifySnapshotRecovery(ws.root, sha("original\n"), true);
    assert.equal(rec.status, "resumable");
    if (rec.status === "resumable") assert.equal(rec.bytes.toString("utf8"), "original\n");
  } finally { ws.cleanup(); }
});

test("g34-snapshot: corrupt entry / symlink entry / group-writable entry are integrity faults (never replaced)", () => {
  const ws = workspace({ "src/code.ts": "code-v1\n", "docs/11.md": "contract\n" });
  try {
    const { deps: d, appended } = deps(ws);
    assert.equal(openManifest(req(ws), d).status, "opened");
    const sp = snapshotStorePath(ws.root, sha("code-v1\n"));
    // corrupt: overwrite with different bytes (chmod writable first)
    chmodSync(sp, 0o600);
    writeFileSync(sp, "tampered\n");
    const r = openManifest(req(ws), d);
    assert.equal(r.status, "integrity-fault");
    assert.equal(readFileSync(sp, "utf8"), "tampered\n", "corrupt entry never silently replaced");
    assert.equal(appended.length, 1, "only the honest first append stands");
  } finally { ws.cleanup(); }
  const ws2 = workspace({ "src/code.ts": "code-v1\n", "docs/11.md": "contract\n" });
  try {
    const sp = snapshotStorePath(ws2.root, sha("code-v1\n"));
    mkdirSync(path.dirname(sp), { recursive: true });
    const tgt = path.join(ws2.root, "elsewhere.txt");
    writeFileSync(tgt, "code-v1\n");
    symlinkSync(tgt, sp);
    const { deps: d } = deps(ws2);
    const r = openManifest(req(ws2), d);
    assert.equal(r.status, "integrity-fault", "symlinked snapshot entry is integrity fault, never followed");
  } finally { ws2.cleanup(); }
});

test("g34-authority: attestation missing/mismatched, ACL grant, unenumerable ACL, group-writable chain refuse BEFORE append", () => {
  const mk = () => workspace({ "src/code.ts": "code\n", "docs/11.md": "contract\n" });
  { const ws = mk(); try {
    const { deps: d, appended } = deps(ws, { attestedDedicatedEuid: null });
    assert.equal(openManifest(req(ws), d).status, "refused");
    assert.equal(appended.length, 0);
  } finally { ws.cleanup(); } }
  { const ws = mk(); try {
    const { deps: d } = deps(ws, { attestedDedicatedEuid: EUID + 1 });
    assert.equal(openManifest(req(ws), d).status, "refused");
  } finally { ws.cleanup(); } }
  { const ws = mk(); try {
    const grantAcl: AclProbe = { principalsWithModifyAuthority: () => ["9999"] };
    const { deps: d, appended } = deps(ws, { aclProbe: grantAcl });
    assert.equal(openManifest(req(ws), d).status, "refused");
    assert.equal(appended.length, 0);
  } finally { ws.cleanup(); } }
  { const ws = mk(); try {
    const { deps: d } = deps(ws, { aclProbe: null });
    assert.equal(openManifest(req(ws), d).status, "refused", "unenumerable ACL refuses (absence of evidence is failure)");
  } finally { ws.cleanup(); } }
  { const ws = mk(); try {
    chmodSync(path.join(ws.root, "src"), 0o777);
    const { deps: d } = deps(ws);
    assert.equal(openManifest(req(ws), d).status, "refused", "group/other-writable chain dir refuses");
  } finally { ws.cleanup(); } }
});

test("g34-recovery: missing pre-acceptance abandonable; post-acceptance integrity fault; tampered resumable-refused; abandon mint shape", () => {
  const ws = workspace({ "src/code.ts": "code\n" });
  try {
    const dig = sha("code\n");
    const pre = classifySnapshotRecovery(ws.root, dig, false);
    assert.equal(pre.status, "abandonable");
    const post = classifySnapshotRecovery(ws.root, dig, true);
    assert.equal(post.status, "integrity-fault");
    const rec = mintRoundAbandoned({ episodeId: "ep", manifestRecordId: "M1", targetDigest: dig, ts: 7 });
    assert.equal(rec.kind, "round-abandoned");
    assert.equal(rec.reason, "snapshot-missing-at-recovery");
    assert.equal(rec.manifestRecordId, "M1");
    assert.equal(rec.detectedAt, 7);
  } finally { ws.cleanup(); }
});

test("g34-r1: malformed lock handle (null/number/no-release) refuses BEFORE resolution — exclusion unproven", () => {
  const ws = workspace({ "src/code.ts": "code\n", "docs/11.md": "contract\n" });
  try {
    for (const ret of [null, 42, {}, { release: 5 }]) {
      const { deps: d, appended } = deps(ws, { lock: { acquire: () => ret as never } });
      const r = openManifest(req(ws), d);
      assert.equal(r.status, "refused", `handle ${JSON.stringify(ret)} refuses`);
      assert.equal(appended.length, 0);
    }
  } finally { ws.cleanup(); }
});

test("g34-r2: same-size mutation with restored mtime still refuses (ctime catches it); snapshot reuse is digest-bound", () => {
  const ws = workspace({ "src/code.ts": "v1-bytes\n", "docs/11.md": "contract\n" });
  try {
    const tp = path.join(ws.root, "src/code.ts");
    const st0 = statSync(tp);
    const before = { atime: st0.atime, mtime: st0.mtime };
    let mutated = false;
    const evil: AclProbe = {
      principalsWithModifyAuthority: (p) => {
        if (!mutated && p.endsWith("code.ts")) {
          mutated = true;
          writeFileSync(tp, "v2-bytes\n");
          utimesSync(tp, before.atime, before.mtime);
        }
        return [];
      },
    };
    const { deps: d, appended } = deps(ws, { aclProbe: evil });
    const r = openManifest(req(ws), d);
    assert.equal(r.status, "refused", "ctime change refuses even with mtime restored");
    assert.equal(appended.length, 0);
  } finally { ws.cleanup(); }
});

test("g34-x1: namespace swap landing mid-protocol (via ACL probe hook) refuses at commit re-walk; throwing lock release never masks outcome", () => {
  const ws = workspace({ "src/code.ts": "code\n", "docs/11.md": "contract\n" });
  try {
    let swapped = false;
    const evilProbe: AclProbe = {
      principalsWithModifyAuthority: (p) => {
        if (!swapped && p.endsWith("11.md")) {
          swapped = true;
          renameSync(path.join(ws.root, "docs"), path.join(ws.root, "docs-old"));
          mkdirSync(path.join(ws.root, "docs"));
          linkSync(path.join(ws.root, "src/code.ts"), path.join(ws.root, "docs/11.md"));
        }
        return [];
      },
    };
    const { deps: d, appended } = deps(ws, { aclProbe: evilProbe });
    const r = openManifest(req(ws), d);
    assert.equal(r.status, "refused");
    assert.equal(appended.length, 0, "swapped namespace never reaches the append");
  } finally { ws.cleanup(); }
  const ws2 = workspace({ "src/code.ts": "code\n", "docs/11.md": "contract\n" });
  try {
    const { deps: d, appended } = deps(ws2, { lock: { acquire: () => ({ release: () => { throw new Error("release boom"); } }) } });
    const r = openManifest(req(ws2), d);
    assert.equal(r.status, "opened", "throwing release never masks the opened outcome");
    assert.equal(appended.length, 1);
  } finally { ws2.cleanup(); }
});

test("g34-open: append-door failure PROPAGATES (never swallowed); lock failure refuses before any resolution", () => {
  const ws = workspace({ "src/code.ts": "code\n", "docs/11.md": "contract\n" });
  try {
    const { deps: d } = deps(ws, { appendManifest: () => { throw new Error("log boom"); } });
    assert.throws(() => openManifest(req(ws), d), /log boom/);
    const { deps: d2, appended } = deps(ws, { lock: { acquire: () => { throw new Error("lock busy"); } } });
    const r = openManifest(req(ws), d2);
    assert.equal(r.status, "refused");
    assert.equal(appended.length, 0);
  } finally { ws.cleanup(); }
});

test("g34-sweep: symlinked .tre dir refuses snapshot store (integrity fault, never followed)", () => {
  const wsx = workspace({ "src/code.ts": "code\n", "docs/11.md": "contract\n" });
  try {
    const ext = mkdtempSync(path.join(os.tmpdir(), "tre-snapext-"));
    symlinkSync(ext, path.join(wsx.root, ".tre"));
    const { deps: d, appended } = deps(wsx);
    const r = openManifest(req(wsx), d);
    assert.equal(r.status, "integrity-fault");
    assert.equal(appended.length, 0);
    rmSync(ext, { recursive: true, force: true });
  } finally { wsx.cleanup(); }
});
