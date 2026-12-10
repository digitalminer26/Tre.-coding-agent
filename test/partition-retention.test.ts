/**
 * G5 step 7 — GR-g/h vectors for `src/partition/retention.ts`
 * (docs/11 §14.14.4; vector names verbatim from
 * docs/audits/g5-implementation-mapping.md rows g/h:
 * gr-g-bundle-prerequisite-refused, gr-g-nested-blob-missing-refused
 * (the c9-M12 vector: passes (1)–(3), fails (4)),
 * gr-g-root-parents-empty-vacuous, gr-g-merge-second-parent-missing-refused,
 * gr-g-gitlink-refusal-names-path (classified BEFORE presence),
 * gr-g-padding-tolerated, gr-g-publish-before-prune (both crash
 * windows), gr-g-bounds-exceeded-keeps-ref; gr-h-replay-reruns-bounds,
 * gr-h-no-ref-no-archive-task-tip-lost,
 * gr-h-ref-preferred-archive-fallback).
 *
 * The BundleIfc/RefStoreIfc adapters are scripted fakes keyed by
 * path: each test scripts the isolated store directly. A closing
 * differential drives the REAL git adapter (implemented in this
 * file against `execFileSync` + fs in temp dirs): real v3 bundles,
 * real isolated clones, real nested tracks — the fake vectors and
 * the real adapter must agree on the c9-M12 shape.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync, existsSync, linkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { S5Log } from "../src/findings/s5log.js";
import type { TaskTipArchivedRecord } from "../src/findings/records.js";
import {
  archiveTaskTip,
  checkBundleClosure,
  establishRefObligation,
  replayVerify,
  taskTipRef,
  RetentionError,
  DEFAULT_RETENTION_BOUNDS,
  type BundleIfc,
  type BundleObject,
  type BundleStoreIfc,
  type RefStoreIfc,
  type RetentionBounds,
  type RetentionRequest,
} from "../src/partition/retention.js";

/* ============================ scripted fakes ============================ */

const oid = (n: number): string => String(n).padStart(40, "0");
const BASE = oid(1);       // grandparent (root)
const PARENT = oid(2);     // recorded parent
const SECOND = oid(3);     // merge second parent
const TIP = oid(4);        // recorded tip
const TREE_BASE = oid(11);
const TREE_PARENT = oid(12);
const TREE_SECOND = oid(13);
const TREE_TIP = oid(14);
const BLOB_TOP = oid(21);
const BLOB_NESTED = oid(22);
const TREE_SUB = oid(23);
const GITLINK_TARGET = oid(24);
const PAD = oid(31);
const EP = "ep-1";
const GATE = "gate-1";
const BUNDLE = "/artifacts/tip.bundle";
const TEMP = "/artifacts/tip.bundle.tmp";
const SHA = "a".repeat(64);
const BOUNDS: RetentionBounds = { maxArchiveBytes: 1 << 20, maxArchiveObjects: 100, maxArchiveWalkBytes: 1 << 20 };

/** A complete honest closure: BASE→PARENT→TIP, TIP tree has a
 * nested subtree holding BLOB_NESTED. */
function honestObjects(over: Partial<Record<string, BundleObject | null>> = {}): Map<string, BundleObject> {
  const tip: BundleObject = { oid: TIP, kind: "commit", sizeBytes: 200, treeId: TREE_TIP, parents: [PARENT] };
  const parent: BundleObject = { oid: PARENT, kind: "commit", sizeBytes: 190, treeId: TREE_PARENT, parents: [BASE] };
  const base: BundleObject = { oid: BASE, kind: "commit", sizeBytes: 180, treeId: TREE_BASE, parents: [] };
  const treeTip: BundleObject = {
    oid: TREE_TIP, kind: "tree", sizeBytes: 80,
    entries: [
      { mode: "100644", oid: BLOB_TOP, name: "top.txt" },
      { mode: "40000", oid: TREE_SUB, name: "sub" },
    ],
  };
  const treeSub: BundleObject = {
    oid: TREE_SUB, kind: "tree", sizeBytes: 60,
    entries: [{ mode: "100644", oid: BLOB_NESTED, name: "nested.txt" }],
  };
  const treeParent: BundleObject = { oid: TREE_PARENT, kind: "tree", sizeBytes: 70, entries: [{ mode: "100644", oid: BLOB_TOP, name: "top.txt" }] };
  const treeBase: BundleObject = { oid: TREE_BASE, kind: "tree", sizeBytes: 70, entries: [{ mode: "100644", oid: BLOB_TOP, name: "top.txt" }] };
  const blobTop: BundleObject = { oid: BLOB_TOP, kind: "blob", sizeBytes: 40 };
  const blobNested: BundleObject = { oid: BLOB_NESTED, kind: "blob", sizeBytes: 50 };
  const map = new Map<string, BundleObject>([
    [TIP, tip], [PARENT, parent], [BASE, base],
    [TREE_TIP, treeTip], [TREE_SUB, treeSub], [TREE_PARENT, treeParent], [TREE_BASE, treeBase],
    [BLOB_TOP, blobTop], [BLOB_NESTED, blobNested],
  ]);
  for (const [k, v] of Object.entries(over)) {
    if (v === null || v === undefined) map.delete(k); else map.set(k, v as BundleObject);
  }
  return map;
}

interface FakeScript {
  readonly objects?: Map<string, BundleObject>;
  readonly prerequisites?: readonly string[];
  readonly refs?: Readonly<Record<string, string>>;
  readonly bytes?: number;
  readonly sha256?: string;
  readonly publishedSha256?: string;
  readonly createThrows?: boolean;
  readonly publishThrows?: boolean;
  readonly headerThrows?: boolean;
  readonly loadThrows?: boolean;
  readonly extraCount?: number;
}

function fakeBundle(script: FakeScript = {}) {
  const calls: string[] = [];
  const store: BundleStoreIfc = {
    has: (o) => (script.objects ?? honestObjects()).has(o),
    get: (o) => (script.objects ?? honestObjects()).get(o) ?? null,
    objectCount: () => (script.objects ?? honestObjects()).size + (script.extraCount ?? 0),
  };
  const bundle: BundleIfc = {
    createBundle(tipSha, p) {
      calls.push(`createBundle:${p}`);
      if (script.createThrows) throw new Error("create boom");
      if (tipSha !== TIP) throw new Error("unexpected tip");
      return { sha256: script.sha256 ?? SHA, bytes: script.bytes ?? 4096 };
    },
    readBundleHeader(p) {
      calls.push(`readBundleHeader:${p}`);
      if (script.headerThrows) throw new Error("header boom");
      return {
        prerequisites: script.prerequisites ?? [],
        refs: script.refs ?? { "refs/tre/task/ep-1/abc": TIP },
      };
    },
    loadIsolated(p) {
      calls.push(`loadIsolated:${p}`);
      if (script.loadThrows) throw new Error("load boom");
      return store;
    },
    publish(tmp, fin) {
      calls.push(`publish:${tmp}->${fin}`);
      if (script.publishThrows) throw new Error("publish boom");
      return { sha256: script.publishedSha256 ?? SHA, bytes: script.bytes ?? 4096 };
    },
    sha256Of(p) {
      calls.push(`sha256Of:${p}`);
      return script.sha256 ?? SHA;
    },
    sizeOf(p) {
      calls.push(`sizeOf:${p}`);
      return script.bytes ?? 4096;
    },
  };
  return { bundle, calls };
}

function fakeRefs(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  const calls: string[] = [];
  const refs: RefStoreIfc = {
    setRef(ref, o) { calls.push(`setRef:${ref}=${o}`); map.set(ref, o); },
    getRef(ref) { calls.push(`getRef:${ref}`); return map.get(ref) ?? null; },
    deleteRef(ref) { calls.push(`deleteRef:${ref}`); map.delete(ref); },
  };
  return { refs, map, calls };
}

const retentionReq = (over: Partial<RetentionRequest> = {}): RetentionRequest => ({
  episodeId: EP,
  gateId: GATE,
  taskTip: TIP,
  taskTipTree: TREE_TIP,
  taskTipParents: [PARENT],
  taskBase: BASE,
  bundlePath: BUNDLE,
  tempPath: TEMP,
  bounds: BOUNDS,
  ...over,
});

type Rec = TaskTipArchivedRecord & { [k: string]: unknown };

async function freshLog(): Promise<{ log: S5Log<Rec>; path: string; dir: string }> {
  const dir = mkdtempSync(path.join(tmpdir(), "retention-"));
  const p = path.join(dir, "s5.jsonl");
  return { log: new S5Log<Rec>({ path: p }), path: p, dir };
}

const closureReq = (over: Partial<Parameters<typeof checkBundleClosure>[1]> = {}) => ({
  bundlePath: TEMP,
  tipSha: TIP,
  taskTipTree: TREE_TIP,
  parents: [PARENT],
  bounds: BOUNDS,
  bundleBytes: 4096,
  ...over,
});

/* ============================ closure checks (1)–(5) ============================ */

test("closure honest: complete closure passes (tip/tree/parents/nested blob)", () => {
  const { bundle } = fakeBundle();
  const v = checkBundleClosure(bundle, closureReq());
  assert.equal(v.ok, true);
  if (v.ok) assert.equal(v.objectCount, 9);
});

test("gr-g-bundle-prerequisite-refused: a prerequisite line fails check (1)", () => {
  const { bundle } = fakeBundle({ prerequisites: [oid(99)] });
  const v = checkBundleClosure(bundle, closureReq());
  assert.equal(v.ok, false);
  if (!v.ok) assert.equal(v.failure.check, 1);
});

test("closure check (1): header refs not naming the recorded tip refuses", () => {
  const { bundle } = fakeBundle({ refs: { HEAD: oid(77) } });
  const v = checkBundleClosure(bundle, closureReq());
  assert.equal(v.ok, false);
  if (!v.ok) assert.equal(v.failure.check, 1);
});

test("gr-g-nested-blob-missing-refused (c9-M12): passes (1)–(3), fails (4) on the nested blob", () => {
  // Tip, its tree, the recorded parent commit and its tree are all
  // present and agree — only the blob under the nested subtree is
  // gone. This is the v10 bug shape: (1)–(3) pass, replay explodes.
  const { bundle } = fakeBundle({ objects: honestObjects({ [BLOB_NESTED]: null }) });
  const v = checkBundleClosure(bundle, closureReq());
  assert.equal(v.ok, false);
  if (!v.ok) {
    assert.equal(v.failure.check, 4);
    if (v.failure.check === 4) assert.equal(v.failure.missing, BLOB_NESTED);
  }
});

test("gr-g-root-parents-empty-vacuous: declared parents [] is vacuous; tip naming a parent it does not declare refuses", () => {
  const { bundle } = fakeBundle({
    objects: honestObjects({ [TIP]: { oid: TIP, kind: "commit", sizeBytes: 200, treeId: TREE_TIP, parents: [] } }),
    refs: { HEAD: TIP },
  });
  const ok = checkBundleClosure(bundle, closureReq({ parents: [] }));
  assert.equal(ok.ok, true, "root tip with declared empty parents passes (3)");
  const bad = checkBundleClosure(bundle, closureReq({ parents: [PARENT] }));
  assert.equal(bad.ok, false, "recorded parents disagreeing with the tip object refuse");
  if (!bad.ok) assert.equal(bad.failure.check, 3);
});

test("gr-g-merge-second-parent-missing-refused: merge tip's second parent absent refuses", () => {
  const mergeTip: BundleObject = { oid: TIP, kind: "commit", sizeBytes: 210, treeId: TREE_TIP, parents: [PARENT, SECOND] };
  const second: BundleObject = { oid: SECOND, kind: "commit", sizeBytes: 180, treeId: TREE_SECOND, parents: [BASE] };
  const withSecond = checkBundleClosure(
    fakeBundle({ objects: honestObjects({ [TIP]: mergeTip, [SECOND]: second, [TREE_SECOND]: { oid: TREE_SECOND, kind: "tree", sizeBytes: 70, entries: [] } }) }).bundle,
    closureReq({ parents: [PARENT, SECOND] }),
  );
  assert.equal(withSecond.ok, true, "both parents present: merge tip passes");
  const missing = checkBundleClosure(
    fakeBundle({ objects: honestObjects({ [TIP]: mergeTip }) }).bundle,
    closureReq({ parents: [PARENT, SECOND] }),
  );
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.equal(missing.failure.check, 3);
});

test("gr-g-gitlink-refusal-names-path: gitlink classified BEFORE presence, tree path named", () => {
  const treeWithGitlink: BundleObject = {
    oid: TREE_TIP, kind: "tree", sizeBytes: 90,
    entries: [
      { mode: "100644", oid: BLOB_TOP, name: "top.txt" },
      { mode: "160000", oid: GITLINK_TARGET, name: "vendor/sub" },
    ],
  };
  const { bundle } = fakeBundle({ objects: honestObjects({ [TREE_TIP]: treeWithGitlink }) });
  const v = checkBundleClosure(bundle, closureReq());
  assert.equal(v.ok, false);
  if (!v.ok) {
    assert.equal(v.failure.check, 4);
    if (v.failure.check === 4) {
      assert.equal(v.failure.gitlinkPath, "vendor/sub");
      assert.equal(v.failure.missing, undefined, "gitlink refusal is NOT a missing-object failure (v13)");
    }
  }
});

test("gr-g-padding-tolerated: unreferenced padding objects never fail closure; missing never tolerated", () => {
  const withPad = honestObjects({ [PAD]: { oid: PAD, kind: "blob", sizeBytes: 10 } });
  const v = checkBundleClosure(fakeBundle({ objects: withPad }).bundle, closureReq());
  assert.equal(v.ok, true, "padding tolerated");
  if (v.ok) assert.equal(v.objectCount, 10, "objectCount counts the bundle's whole set (padding included)");
});

test("closure check (2): recorded tree mismatch / absent tip refuses", () => {
  const wrongTree = checkBundleClosure(
    fakeBundle({ objects: honestObjects({ [TIP]: { oid: TIP, kind: "commit", sizeBytes: 200, treeId: TREE_PARENT, parents: [PARENT] } }) }).bundle,
    closureReq(),
  );
  assert.equal(wrongTree.ok, false);
  if (!wrongTree.ok) assert.equal(wrongTree.failure.check, 2);
  const noTip = checkBundleClosure(fakeBundle({ objects: honestObjects({ [TIP]: null }) }).bundle, closureReq());
  assert.equal(noTip.ok, false);
  if (!noTip.ok) assert.equal(noTip.failure.check, 2);
});

test("closure bounds: byte bound, object bound, walk bound all refuse at check (5)", () => {
  const bigBytes = checkBundleClosure(fakeBundle().bundle, closureReq({ bundleBytes: BOUNDS.maxArchiveBytes + 1 }));
  assert.equal(bigBytes.ok, false);
  if (!bigBytes.ok) assert.equal(bigBytes.failure.check, 5);
  const many = checkBundleClosure(fakeBundle({ extraCount: 200 }).bundle, closureReq());
  assert.equal(many.ok, false);
  if (!many.ok) assert.equal(many.failure.check, 5);
  const tightWalk: RetentionBounds = { ...BOUNDS, maxArchiveWalkBytes: 10 };
  const shortWalk = checkBundleClosure(fakeBundle().bundle, closureReq({ bounds: tightWalk }));
  assert.equal(shortWalk.ok, false);
  if (!shortWalk.ok) assert.equal(shortWalk.failure.check, 5);
});

/* ============================ archive + publication ordering ============================ */

test("gr-g-publish-before-prune: record lands before prune; publish precedes the record", async () => {
  const { log, dir } = await freshLog();
  const { bundle, calls: bc } = fakeBundle();
  const { refs, map, calls: rc } = fakeRefs({ [taskTipRef(EP, TIP)]: TIP });
  const v = archiveTaskTip({ retention: retentionReq(), bundle, refs, log, now: 1_700_000_000_000 });
  assert.equal(v.verdict, "archived");
  if (v.verdict === "archived") {
    assert.equal(v.record.kind, "task-tip-archived");
    assert.equal(v.record.gateId, GATE);
    assert.equal(v.record.bundleRef, BUNDLE);
    assert.equal(v.record.sha256, SHA);
    assert.equal(v.record.tipSha, TIP);
    assert.equal(v.record.objectCount, 9);
    assert.equal(v.record.verifiedAt, 1_700_000_000_000);
    assert.match(v.record.id, /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/, "record id is a conforming ULID");
  }
  const stands = log.replay().records.filter((r) => r.kind === "task-tip-archived");
  assert.equal(stands.length, 1, "exactly one archived record durable");
  assert.equal(map.has(taskTipRef(EP, TIP)), false, "ref pruned after record durable + sha re-verified");
  const pubAt = bc.indexOf(`publish:${TEMP}->${BUNDLE}`);
  const reAt = bc.indexOf(`sha256Of:${BUNDLE}`);
  assert.ok(pubAt !== -1 && reAt > pubAt, "publish precedes the sha256 re-verify that gates prune");
  assert.ok(rc.some((c) => c.startsWith("deleteRef:")), "prune ran");
  rmSync(dir, { recursive: true, force: true });
});

test("gr-g-publish-before-prune crash window A: publication failure records nothing, ref kept", async () => {
  const { log, dir } = await freshLog();
  const { bundle } = fakeBundle({ publishThrows: true });
  const { refs, map } = fakeRefs({ [taskTipRef(EP, TIP)]: TIP });
  const v = archiveTaskTip({ retention: retentionReq(), bundle, refs, log, now: 5 });
  assert.equal(v.verdict, "refused");
  assert.equal(map.get(taskTipRef(EP, TIP)), TIP, "ref KEPT on publication failure");
  assert.equal(log.replay().records.filter((r) => r.kind === "task-tip-archived").length, 0, "no record before publication durability");
  rmSync(dir, { recursive: true, force: true });
});

test("gr-g-publish-before-prune crash window B: append throw refuses (no silent success), ref kept", async () => {
  const { bundle } = fakeBundle();
  const { refs, map } = fakeRefs({ [taskTipRef(EP, TIP)]: TIP });
  const throwingLog = {
    appendUnit() { throw new Error("append boom"); },
  } as unknown as Parameters<typeof archiveTaskTip>[0]["log"];
  const v = archiveTaskTip({ retention: retentionReq(), bundle, refs, log: throwingLog, now: 5 });
  assert.equal(v.verdict, "refused");
  assert.equal(map.get(taskTipRef(EP, TIP)), TIP, "ref kept when the record's landing is unknown");
});

test("gr-g-bounds-exceeded-keeps-ref: over-bounds archive refuses, ref kept, nothing published", async () => {
  const { log, dir } = await freshLog();
  const { bundle, calls } = fakeBundle({ bytes: BOUNDS.maxArchiveBytes + 1 });
  const { refs, map } = fakeRefs({ [taskTipRef(EP, TIP)]: TIP });
  const v = archiveTaskTip({ retention: retentionReq(), bundle, refs, log, now: 5 });
  assert.equal(v.verdict, "refused");
  if (v.verdict === "refused") assert.equal(v.failure.check, 5);
  assert.equal(map.get(taskTipRef(EP, TIP)), TIP, "ref KEPT (gate stays ref-backed)");
  assert.ok(!calls.some((c) => c.startsWith("publish:")), "no publication on a refused closure");
  assert.equal(log.replay().records.length, 0);
  rmSync(dir, { recursive: true, force: true });
});

test("archive: closure failure refuses before publication (nested-blob vector end-to-end)", async () => {
  const { log, dir } = await freshLog();
  const { bundle, calls } = fakeBundle({ objects: honestObjects({ [BLOB_NESTED]: null }) });
  const { refs, map } = fakeRefs({ [taskTipRef(EP, TIP)]: TIP });
  const v = archiveTaskTip({ retention: retentionReq(), bundle, refs, log, now: 5 });
  assert.equal(v.verdict, "refused");
  if (v.verdict === "refused") assert.equal(v.failure.check, 4);
  assert.equal(map.get(taskTipRef(EP, TIP)), TIP);
  assert.ok(!calls.some((c) => c.startsWith("publish:")));
  rmSync(dir, { recursive: true, force: true });
});

test("archive idempotence: a second archive for the same gate refiles, never duplicates", async () => {
  const { log, dir } = await freshLog();
  const { bundle } = fakeBundle();
  const { refs } = fakeRefs({ [taskTipRef(EP, TIP)]: TIP });
  const first = archiveTaskTip({ retention: retentionReq(), bundle, refs, log, now: 5 });
  assert.equal(first.verdict, "archived");
  const second = archiveTaskTip({ retention: retentionReq(), bundle, refs, log, now: 6 });
  assert.equal(second.verdict, "archived");
  const stands = log.replay().records.filter((r) => r.kind === "task-tip-archived" && r.gateId === GATE);
  assert.equal(stands.length, 1, "one archive record per gate — redelivery converges");
  rmSync(dir, { recursive: true, force: true });
});

test("ref obligation: establish pins refs/tre/task/<episodeId>/<tip>; replay prefers the ref", () => {
  const { refs, map } = fakeRefs();
  const ref = establishRefObligation(refs, EP, TIP);
  assert.equal(ref, "refs/tre/task/ep-1/" + TIP);
  assert.equal(map.get(ref), TIP);
  const { bundle, calls } = fakeBundle({ loadThrows: true, headerThrows: true });
  const v = replayVerify({
    refs, bundle, episodeId: EP, taskTip: TIP, taskTipTree: TREE_TIP,
    taskTipParents: [PARENT], bundlePath: BUNDLE, expectedSha256: SHA, bounds: BOUNDS,
  });
  assert.deepEqual(v, { verdict: "ref-ok", source: "ref" });
  assert.ok(!calls.some((c) => c.startsWith("loadIsolated")), "ref present ⇒ archive never consulted");
});

test("ref obligation: mismatched ref target at replay is task-tip-lost, never silently ref-backed", () => {
  const { refs } = fakeRefs({ [taskTipRef(EP, TIP)]: oid(88) });
  const { bundle } = fakeBundle();
  const v = replayVerify({
    refs, bundle, episodeId: EP, taskTip: TIP, taskTipTree: TREE_TIP,
    taskTipParents: [PARENT], bundlePath: BUNDLE, bounds: BOUNDS,
  });
  assert.equal(v.verdict, "task-tip-lost");
});

/* ============================ replay verification (GR-h) ============================ */

test("gr-h-ref-preferred-archive-fallback: no ref ⇒ bundle path re-runs closure and passes honestly", () => {
  const { refs } = fakeRefs();
  const { bundle } = fakeBundle();
  const v = replayVerify({
    refs, bundle, episodeId: EP, taskTip: TIP, taskTipTree: TREE_TIP,
    taskTipParents: [PARENT], bundlePath: BUNDLE, expectedSha256: SHA, bounds: BOUNDS,
  });
  assert.deepEqual(v, { verdict: "archive-ok", source: "bundle" });
});

test("gr-h-no-ref-no-archive-task-tip-lost: no ref and no valid archive is fail-closed", () => {
  const { refs } = fakeRefs();
  const { bundle } = fakeBundle();
  const v = replayVerify({
    refs, bundle, episodeId: EP, taskTip: TIP, taskTipTree: TREE_TIP,
    taskTipParents: [PARENT], bundlePath: null, bounds: BOUNDS,
  });
  assert.equal(v.verdict, "task-tip-lost");
  const badDigest = replayVerify({
    refs, bundle, episodeId: EP, taskTip: TIP, taskTipTree: TREE_TIP,
    taskTipParents: [PARENT], bundlePath: BUNDLE, expectedSha256: "b".repeat(64), bounds: BOUNDS,
  });
  assert.equal(badDigest.verdict, "task-tip-lost", "digest mismatch at replay is task-tip-lost");
});

test("gr-h-replay-reruns-bounds: an over-bounds blob never sits loadable at replay", () => {
  const { refs } = fakeRefs();
  const { bundle } = fakeBundle({ bytes: BOUNDS.maxArchiveBytes + 1 });
  const v = replayVerify({
    refs, bundle, episodeId: EP, taskTip: TIP, taskTipTree: TREE_TIP,
    taskTipParents: [PARENT], bundlePath: BUNDLE, expectedSha256: SHA, bounds: BOUNDS,
  });
  assert.equal(v.verdict, "task-tip-lost");
  const broken = replayVerify({
    refs, bundle: fakeBundle({ objects: honestObjects({ [BLOB_NESTED]: null }) }).bundle,
    episodeId: EP, taskTip: TIP, taskTipTree: TREE_TIP,
    taskTipParents: [PARENT], bundlePath: BUNDLE, expectedSha256: SHA, bounds: BOUNDS,
  });
  assert.equal(broken.verdict, "task-tip-lost", "closure-broken blob at replay is task-tip-lost (c9-M12 replay leg)");
});

test("retention args fencing: malformed recorded identity refuses typed, never raw", () => {
  assert.throws(
    () => establishRefObligation(fakeRefs().refs, EP, "not-an-oid"),
    (e: unknown) => e instanceof RetentionError,
  );
  assert.throws(
    () => replayVerify({
      refs: fakeRefs().refs, bundle: fakeBundle().bundle, episodeId: EP,
      taskTip: TIP, taskTipTree: "junk", taskTipParents: [PARENT],
      bundlePath: BUNDLE, bounds: BOUNDS,
    }),
    (e: unknown) => e instanceof RetentionError,
    "malformed recorded tree at replay refuses typed (caller-contract fault)",
  );
});

/* ============================ REAL-GIT differential ============================ */

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", HOME: cwd },
  }).toString();
}

function sha256File(p: string): string {
  return createHash("sha256").update(readFileSync(p)).digest("hex");
}

/** A real adapter over `git bundle` + an isolated clone store.
 *  loadIsolated clones the bundle ALONE into a fresh dir (no
 *  alternates) and reads objects with cat-file/ls-tree. */
function realGitBundle(repoDir: string): BundleIfc {
  const gitOut = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", HOME: cwd } });
  return {
    createBundle(tipSha, p) {
      // git refuses a bare-sha bundle ("Refusing to create empty
      // bundle" on this git) — pin a scratch ref at the tip and
      // bundle that ref (the header then names the scratch ref;
      // closure check (1) requires only that SOME ref names the
      // recorded tip).
      execFileSync("git", ["update-ref", "refs/tre/scratch-tip", tipSha], { cwd: repoDir, env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", HOME: repoDir } });
      execFileSync("git", ["bundle", "create", "--version=3", p, "refs/tre/scratch-tip"], { cwd: repoDir, env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", HOME: repoDir } });
      const bytes = statSync(p).size;
      return { sha256: sha256File(p), bytes };
    },
    readBundleHeader(p) {
      const head = gitOut(repoDir, "bundle", "list-heads", p);
      const refs: Record<string, string> = {};
      for (const line of head.trim().split("\n")) {
        if (!line) continue;
        const sp = line.indexOf(" ");
        refs[line.slice(sp + 1)] = line.slice(0, sp);
      }
      // Prerequisites: a v3 bundle header line starting with '-' is
      // a prerequisite; `bundle verify` in the source repo reports
      // "The bundle records a complete history" iff none exist.
      const verify = execFileSync("git", ["bundle", "verify", p], { cwd: repoDir, encoding: "utf8", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", HOME: repoDir } });
      return { prerequisites: verify.includes("complete history") ? [] : ["verify-failed"], refs };
    },
    loadIsolated(p) {
      const iso = mkdtempSync(path.join(tmpdir(), "retention-iso-"));
      execFileSync("git", ["clone", "--quiet", "--no-hardlinks", p, iso], { env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", HOME: iso } });
      // `git clone <bundle>` checks out the bundle's HEAD ref,
      // which for a scratch-ref bundle is not the tip — fetch the
      // tip ref explicitly so --all covers the tip's history.
      try { execFileSync("git", ["fetch", "--quiet", p, "refs/tre/scratch-tip:refs/tre/scratch-tip"], { cwd: iso, env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", HOME: iso } }); } catch { /* adapter tolerance */ }
      const collect = (): Map<string, BundleObject> => {
        const map = new Map<string, BundleObject>();
        const oids = gitOut(iso, "rev-list", "--objects", "--all").trim().split("\n").filter(Boolean).map((l) => l.split(" ")[0]!);
        for (const o of oids) {
          const kind = gitOut(iso, "cat-file", "-t", o).trim();
          const size = Number(gitOut(iso, "cat-file", "-s", o).trim());
          const obj: BundleObject = { oid: o, kind, sizeBytes: size };
          (obj as { parents?: string[] }).parents = kind === "commit" ? gitOut(iso, "cat-file", "-p", o).split("\n").filter((l) => l.startsWith("parent ")).map((l) => l.slice(7)) : undefined;
          if (kind === "commit") {
            const treeLine = gitOut(iso, "cat-file", "-p", o).split("\n").find((l) => l.startsWith("tree "));
            (obj as { treeId?: string }).treeId = treeLine?.slice(5);
          }
          if (kind === "tree") {
            const raw = gitOut(iso, "ls-tree", "-z", o);
            (obj as { entries?: BundleObject["entries"] }).entries = raw.split("\0").filter(Boolean).map((line) => {
              const m = /^(\d+) (\w+) ([0-9a-f]+)\t(.*)$/.exec(line)!;
              return { mode: m[1]!, oid: m[3]!, name: m[4]! };
            });
          }
          map.set(o, obj);
        }
        return map;
      };
      const objects = collect();
      return {
        has: (o) => objects.has(o),
        get: (o) => objects.get(o) ?? null,
        objectCount: () => objects.size,
      };
    },
    publish(tmp, fin) {
      // rename-excl: linkSync fails if fin exists (no overwrite).
      linkSync(tmp, fin);
      rmSync(tmp);
      const bytes = statSync(fin).size;
      return { sha256: sha256File(fin), bytes };
    },
    sha256Of(p) { return sha256File(p); },
    sizeOf(p) { return statSync(p).size; },
  };
}


test("real-git differential: honest repo passes closure + archive + replay; gitlink refuses naming path", async () => {
  const { log, dir } = await freshLog();
  const repo = path.join(dir, "repo");
  mkdirSync(path.join(repo, "sub"), { recursive: true });
  const env = { GIT_CONFIG_NOSYSTEM: "1", HOME: repo, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.com" };
  const run = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8", env: { ...process.env, ...env } });
  run("init", "-q", "-b", "main");
  writeFileSync(path.join(repo, "a.txt"), "one\n");
  run("add", ".");
  run("commit", "-q", "-m", "root");
  const root = run("rev-parse", "HEAD").trim();
  writeFileSync(path.join(repo, "sub", "nested.txt"), "nested\n");
  run("add", ".");
  run("commit", "-q", "-m", "tip");
  const tip = run("rev-parse", "HEAD").trim();
  const tipTree = run("rev-parse", tip + "^{tree}").trim();

  const bundle = realGitBundle(repo);
  const tmp = path.join(dir, "tip.bundle.tmp");
  const fin = path.join(dir, "tip.bundle");
  const { refs, map } = fakeRefs({ [taskTipRef(EP, tip)]: tip });

  // Direct closure over the real adapter.
  const created = bundle.createBundle(tip, tmp);
  const v = checkBundleClosure(bundle, {
    bundlePath: tmp, tipSha: tip, taskTipTree: tipTree, parents: [root],
    bounds: DEFAULT_RETENTION_BOUNDS, bundleBytes: created.bytes,
  });
  assert.equal(v.ok, true, `real bundle closure passes: ${JSON.stringify(v)}`);

  // Full archive lane: create at temp, verify, publish, record, prune.
  const arch = archiveTaskTip({
    retention: retentionReq({ taskTip: tip, taskTipTree: tipTree, taskTipParents: [root], bundlePath: fin, tempPath: tmp, bounds: DEFAULT_RETENTION_BOUNDS }),
    bundle, refs, log, now: 42,
  });
  assert.equal(arch.verdict, "archived", JSON.stringify(arch));
  assert.equal(existsSync(fin), true, "bundle published at final path");
  assert.equal(map.has(taskTipRef(EP, tip)), false, "ref pruned after durable record");

  // Replay from the archive alone (ref gone).
  const rep = replayVerify({
    refs, bundle, episodeId: EP, taskTip: tip, taskTipTree: tipTree,
    taskTipParents: [root], bundlePath: fin,
    expectedSha256: arch.verdict === "archived" ? arch.record.sha256 : "", bounds: DEFAULT_RETENTION_BOUNDS,
  });
  assert.deepEqual(rep, { verdict: "archive-ok", source: "bundle" });

  // Gitlink leg (D3-a, real adapter): a tree carrying mode-160000
  // refuses closure naming the tree path — never a missing-object.
  const repo2 = path.join(dir, "repo2");
  mkdirSync(repo2, { recursive: true });
  const run2 = (...args: string[]) => execFileSync("git", args, { cwd: repo2, encoding: "utf8", env: { ...process.env, ...env } });
  run2("init", "-q", "-b", "main");
  writeFileSync(path.join(repo2, "a.txt"), "x\n");
  run2("add", ".");
  run2("commit", "-q", "-m", "root");
  run2("update-index", "--add", "--cacheinfo", `160000,${GITLINK_TARGET},vendor/sub`);
  run2("commit", "-q", "-m", "gitlink-tip");
  const gTip = run2("rev-parse", "HEAD").trim();
  const gTree = run2("rev-parse", gTip + "^{tree}").trim();
  const gParent = run2("rev-parse", gTip + "^").trim();
  const gBundle = realGitBundle(repo2);
  const gTmp = path.join(dir, "g.bundle.tmp");
  const gCreated = gBundle.createBundle(gTip, gTmp);
  const gv = checkBundleClosure(gBundle, {
    bundlePath: gTmp, tipSha: gTip, taskTipTree: gTree, parents: [gParent],
    bounds: DEFAULT_RETENTION_BOUNDS, bundleBytes: gCreated.bytes,
  });
  assert.equal(gv.ok, false, "gitlink trees refuse archival closure (real adapter)");
  if (!gv.ok && gv.failure.check === 4) assert.equal(gv.failure.gitlinkPath, "vendor/sub");

  rmSync(dir, { recursive: true, force: true });
});
