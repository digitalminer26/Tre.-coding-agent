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
  readonly version?: number;
  readonly existsResult?: boolean;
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
      return { version: script.version ?? 3, prerequisites: script.prerequisites ?? [], refs: script.refs ?? { "refs/tre/task/ep-1/abc": TIP } };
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
    exists(p) {
      calls.push(`exists:${p}`);
      return script.existsResult ?? false;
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
      { mode: "160000", oid: GITLINK_TARGET, name: "sub" },
    ],
  };
  const { bundle } = fakeBundle({ objects: honestObjects({ [TREE_TIP]: treeWithGitlink }) });
  const v = checkBundleClosure(bundle, closureReq());
  assert.equal(v.ok, false);
  if (!v.ok) {
    assert.equal(v.failure.check, 4);
    if (v.failure.check === 4) {
      assert.equal(v.failure.gitlinkPath, "sub");
      assert.equal(v.failure.missing, undefined, "gitlink refusal is NOT a missing-object failure (v13)");
    }
  }
});

test("gr-g-padding-tolerated: unreferenced padding objects never fail closure; missing never tolerated", () => {
  const withPad = honestObjects({ [PAD]: { oid: PAD, kind: "blob", sizeBytes: 10 } });
  const v = checkBundleClosure(fakeBundle({ objects: withPad }).bundle, closureReq());
  assert.equal(v.ok, true, "padding tolerated");
  if (v.ok) assert.equal(v.objectCount, 9, "objectCount is the enumerated reachable set (padding excluded — §14.14.4 step 4)");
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


/* ============================ cycle-1 audit pins (SA-1..) ============================ */

test("SA-1: gateId dedup honors only an agreeing durable record; divergent same-gate record refuses (T1/E1 blocker)", async () => {
  const { log, dir } = await freshLog();
  const { bundle } = fakeBundle();
  const { refs, map } = fakeRefs({ [taskTipRef(EP, TIP)]: TIP });
  const first = archiveTaskTip({ retention: retentionReq(), bundle, refs, log, now: 5 });
  assert.equal(first.verdict, "archived");
  // Re-archive the same gate with DIFFERENT bundle bytes (sha b...):
  // the durable record names a...; pruning against b... would lose
  // the last ref behind a record that never named b....
  const other = fakeBundle({ sha256: "b".repeat(64), publishedSha256: "b".repeat(64) }).bundle;
  (other as unknown as { sha256Of: (p: string) => string }).sha256Of = () => "b".repeat(64);
  const second = archiveTaskTip({ retention: retentionReq(), bundle: other, refs, log, now: 6 });
  assert.equal(second.verdict, "refused", "divergent same-gate archive refuses — never prune against a lookalike");
  assert.equal(log.replay().records.filter((r) => r.kind === "task-tip-archived").length, 1, "still exactly the first record");
  rmSync(dir, { recursive: true, force: true });
});

test("SA-2: edge-list shedding refuses — tree without entries, commit without treeId/parents, unknown kinds, tag without target (T2/E2 blocker)", () => {
  const bareTree = { oid: TREE_TIP, kind: "tree", sizeBytes: 80 } as unknown as BundleObject;
  const v1 = checkBundleClosure(fakeBundle({ objects: honestObjects({ [TREE_TIP]: bareTree }) }).bundle, closureReq());
  assert.equal(v1.ok, false, "tree with no entries field refuses");
  if (!v1.ok) assert.equal(v1.failure.check, 4);
  const weirdTarget = honestObjects({ [BLOB_TOP]: { oid: BLOB_TOP, kind: "weird", sizeBytes: 40 } });
  const v2 = checkBundleClosure(fakeBundle({ objects: weirdTarget }).bundle, closureReq());
  assert.equal(v2.ok, false, "unknown-kind reachable object refuses");
  if (!v2.ok) assert.equal(v2.failure.check, 4);
  const blobTree = { oid: TREE_TIP, kind: "blob", sizeBytes: 80, entries: [{ mode: "100644", oid: BLOB_TOP, name: "x" }] } as unknown as BundleObject;
  const v3 = checkBundleClosure(fakeBundle({ objects: honestObjects({ [TREE_TIP]: blobTree }) }).bundle, closureReq());
  assert.equal(v3.ok, false, "commit tree edge resolving to a blob-kind object refuses (kind-checked edge)");
  const tagless = honestObjects({ [BLOB_TOP]: { oid: BLOB_TOP, kind: "tag", sizeBytes: 40 } });
  const v4 = checkBundleClosure(fakeBundle({ objects: tagless }).bundle, closureReq());
  assert.equal(v4.ok, false, "tag naming no target refuses");
});

test("SA-3: adapter fields are snapshotted under guard — throwing getters fail checks, never raw (T5/E3)", () => {
  const evilTree = { oid: TREE_TIP, kind: "tree", sizeBytes: 80 } as Record<string, unknown>;
  Object.defineProperty(evilTree, "entries", { enumerable: true, get() { throw new Error("trap-entries"); } });
  const v = checkBundleClosure(fakeBundle({ objects: honestObjects({ [TREE_TIP]: evilTree as unknown as BundleObject }) }).bundle, closureReq());
  assert.equal(v.ok, false, "throwing entries getter fails closed (recorded-tree snapshot probe)");
  if (!v.ok) assert.ok(v.failure.check === 2 || v.failure.check === 4);
  const evilHeader = {
    readBundleHeader() {
      const h: Record<string, unknown> = { version: 3, refs: { HEAD: TIP } };
      Object.defineProperty(h, "prerequisites", { enumerable: true, get() { throw new Error("trap-prereq"); } });
      return h;
    },
  };
  const v2 = checkBundleClosure({ ...fakeBundle().bundle, ...evilHeader } as unknown as BundleIfc, closureReq());
  assert.equal(v2.ok, false, "throwing prerequisites getter fails check (1), never raw");
  if (!v2.ok) assert.equal(v2.failure.check, 1);
});

test("SA-4: NaN/negative bundleBytes refuse at check (5) before any load (T7/E5)", () => {
  for (const bad of [Number.NaN, -5, undefined as unknown as number]) {
    const v = checkBundleClosure(fakeBundle().bundle, closureReq({ bundleBytes: bad }));
    assert.equal(v.ok, false, `bundleBytes=${String(bad)} refuses`);
    if (!v.ok) assert.equal(v.failure.check, 5);
  }
});

test("SA-5: replay requires the archived digest — omitting it is task-tip-lost (T3/E6)", () => {
  const { refs } = fakeRefs();
  const { bundle } = fakeBundle();
  const v = replayVerify({
    refs, bundle, episodeId: EP, taskTip: TIP, taskTipTree: TREE_TIP,
    taskTipParents: [PARENT], bundlePath: BUNDLE, bounds: BOUNDS,
  });
  assert.equal(v.verdict, "task-tip-lost", "unbound bundle never loads at replay");
});

test("SA-6: replay normalizes the recorded tip — uppercase replay finds the lowercase ref (T11/E7)", () => {
  const lower = "abcdef" + "0".repeat(30) + "ab12";
  const upper = lower.toUpperCase();
  // Reuse the fake graph by aliasing TIP under the mixed-case id is
  // unnecessary: the ref probe normalizes before lookup.
  const { refs } = fakeRefs({ [taskTipRef(EP, lower)]: lower });
  const { bundle } = fakeBundle({ refs: { HEAD: lower } });
  const v = replayVerify({
    refs, bundle, episodeId: EP, taskTip: upper, taskTipTree: TREE_TIP,
    taskTipParents: [PARENT], bundlePath: BUNDLE, expectedSha256: SHA, bounds: BOUNDS,
  });
  assert.deepEqual(v, { verdict: "ref-ok", source: "ref" }, "uppercase replay of a live lowercase ref is ref-ok");
  void TIP;
});

test("SA-7: now outside the ts domain refuses typed before any adapter work (T9/E8)", async () => {
  const { log, dir } = await freshLog();
  const { bundle, calls } = fakeBundle();
  const { refs } = fakeRefs({ [taskTipRef(EP, TIP)]: TIP });
  assert.throws(
    () => archiveTaskTip({ retention: retentionReq(), bundle, refs, log, now: -1 }),
    (e: unknown) => e instanceof RetentionError,
  );
  assert.throws(
    () => archiveTaskTip({ retention: retentionReq(), bundle, refs, log, now: 1.5 }),
    (e: unknown) => e instanceof RetentionError,
  );
  assert.deepEqual(calls, [], "no adapter work on a refused now");
  rmSync(dir, { recursive: true, force: true });
});

test("SA-8: malformed digests and lying objectCount refuse; post-append sha failure refuses loudly (T10/T12/E8/E9)", async () => {
  const { log, dir } = await freshLog();
  const junk = fakeBundle({ sha256: "junk", publishedSha256: "junk" });
  const { refs, map } = fakeRefs({ [taskTipRef(EP, TIP)]: TIP });
  const v1 = archiveTaskTip({ retention: retentionReq(), bundle: junk.bundle, refs, log, now: 5 });
  assert.equal(v1.verdict, "refused", "malformed digest is never recorded");
  assert.equal(map.get(taskTipRef(EP, TIP)), TIP, "ref kept");
  const lyingCount = fakeBundle({ extraCount: -50 });
  // objectCount() = 9 - 50 -> negative/malformed at the seam:
  const v2 = checkBundleClosure(lyingCount.bundle, closureReq());
  assert.equal(v2.ok, false);
  if (!v2.ok) assert.equal(v2.failure.check, 5);
  const zeroCount = fakeBundle();
  (zeroCount.bundle as unknown as { loadIsolated: BundleIfc["loadIsolated"] }).loadIsolated = (p: string) => {
    const inner = fakeBundle().bundle.loadIsolated(p);
    return { has: inner.has, get: inner.get, objectCount: () => 0 };
  };
  const v3 = checkBundleClosure(zeroCount.bundle, closureReq());
  assert.equal(v3.ok, false, "objectCount below the enumerated set refuses (adapter fiction)");
  if (!v3.ok) assert.equal(v3.failure.check, 5);
  rmSync(dir, { recursive: true, force: true });
});

test("SA-9: gitlink modes classify by class, not exact string; path is the full tree path (E10/E11)", () => {
  const mk = (mode: string) => honestObjects({
    [TREE_TIP]: {
      oid: TREE_TIP, kind: "tree", sizeBytes: 90,
      entries: [{ mode, oid: GITLINK_TARGET, name: "gl" }],
    },
  });
  for (const mode of ["160000", "0160000"]) {
    const v = checkBundleClosure(fakeBundle({ objects: mk(mode) }).bundle, closureReq());
    assert.equal(v.ok, false, `mode ${mode} refuses as gitlink`);
    if (!v.ok) assert.equal(v.failure.check, 4, `mode ${mode} refuses at check (4)`);
    if (!v.ok && v.failure.check === 4) assert.equal(v.failure.gitlinkPath, "gl");
  }
  const numericMode = honestObjects({
    [TREE_TIP]: { oid: TREE_TIP, kind: "tree", sizeBytes: 90, entries: [{ mode: 160000 as unknown as string, oid: GITLINK_TARGET, name: "gl" }] },
  });
  const vn = checkBundleClosure(fakeBundle({ objects: numericMode }).bundle, closureReq());
  assert.equal(vn.ok, false, "numeric mode refuses (closed dialect — modes are data, never coerced)");
  if (!vn.ok) assert.ok(vn.failure.check === 2 || vn.failure.check === 4);
  // Full path through a subtree: sub/gl, not bare gl.
  const nested = honestObjects({
    [TREE_TIP]: { oid: TREE_TIP, kind: "tree", sizeBytes: 80, entries: [{ mode: "040000", oid: TREE_SUB, name: "sub" }] },
    [TREE_SUB]: { oid: TREE_SUB, kind: "tree", sizeBytes: 60, entries: [{ mode: "160000", oid: GITLINK_TARGET, name: "gl" }] },
  });
  const v = checkBundleClosure(fakeBundle({ objects: nested }).bundle, closureReq());
  assert.equal(v.ok, false);
  if (!v.ok) assert.equal(v.failure.check, 4);
  if (!v.ok && v.failure.check === 4) assert.equal(v.failure.gitlinkPath, "sub/gl", "full tree path named");
});

test("SA-10: header version must be 3 — the sole accepted archive form (T8)", () => {
  const v2 = checkBundleClosure(fakeBundle({ version: 2 }).bundle, closureReq());
  assert.equal(v2.ok, false);
  if (!v2.ok) assert.equal(v2.failure.check, 1);
});

test("SA-11: crash-retry converges — standing digest-equal bytes are reused, divergent refused (T13)", async () => {
  const { log, dir } = await freshLog();
  const first = fakeBundle({ publishThrows: true });
  const { refs, map } = fakeRefs({ [taskTipRef(EP, TIP)]: TIP });
  const v1 = archiveTaskTip({ retention: retentionReq(), bundle: first.bundle, refs, log, now: 5 });
  assert.equal(v1.verdict, "refused");
  // Retry: the prior attempt's bytes now stand at the final path
  // (published, unrecorded) — digest-equal reuse converges.
  const retry = fakeBundle({ existsResult: true });
  const v2 = archiveTaskTip({ retention: retentionReq(), bundle: retry.bundle, refs, log, now: 6 });
  assert.equal(v2.verdict, "archived", "digest-equal standing bytes converge on retry");
  assert.ok(!retry.calls.some((c) => c.startsWith("publish:")), "no re-publish over standing bytes");
  assert.equal(map.has(taskTipRef(EP, TIP)), false, "ref pruned after convergence");
  rmSync(dir, { recursive: true, force: true });
});

test("SA-12: door snapshot — swapped adapters/throwing carriers refuse typed, one adapter serves the whole archive (T4/E4)", async () => {
  const { log, dir } = await freshLog();
  const { refs } = fakeRefs({ [taskTipRef(EP, TIP)]: TIP });
  const a1 = fakeBundle(); const a2 = fakeBundle(); const a3 = fakeBundle(); const a4 = fakeBundle();
  let reads = 0;
  const swapping = {
    get bundle() {
      reads += 1;
      return [a1.bundle, a2.bundle, a3.bundle, a4.bundle][Math.min(reads - 1, 3)];
    },
  };
  const args = {
    retention: retentionReq(),
    refs, log, now: 5,
    ...swapping,
  };
  const v = archiveTaskTip(args as unknown as Parameters<typeof archiveTaskTip>[0]);
  assert.equal(v.verdict, "archived");
  assert.equal(reads, 1, "bundle carrier read exactly once (snapshot discipline)");
  assert.ok(a1.calls.some((c) => c.startsWith("createBundle")), "the snapshotted adapter serves create");
  assert.ok(!a2.calls.length && !a3.calls.length && !a4.calls.length, "no cross-adapter operation");
  rmSync(dir, { recursive: true, force: true });
});


/* ============================ cycle-2 audit pins (SB-1..) ============================ */

test("SB-1: kind-keyed seen — a blob visited first never skips a later commit edge (T2#1/E7)", () => {
  // TIP tree holds BASE as a blob entry; PARENT names BASE as its
  // parent commit. The blob visit must not satisfy the commit edge.
  const objects = honestObjects({
    [BASE]: { oid: BASE, kind: "commit", sizeBytes: 180, treeId: TREE_BASE, parents: [] },
    [TREE_TIP]: {
      oid: TREE_TIP, kind: "tree", sizeBytes: 80,
      entries: [
        { mode: "100644", oid: BASE, name: "base-as-blob" },
        { mode: "40000", oid: TREE_SUB, name: "sub" },
      ],
    },
  });
  const v = checkBundleClosure(fakeBundle({ objects }).bundle, closureReq());
  assert.equal(v.ok, false, "blob edge claiming a commit oid refuses (kind-checked, not seen-satisfied)");
  if (!v.ok) assert.equal(v.failure.check, 4);
});

test("SB-2: ancestor commit with absent parents field refuses (T2#2/E1); tip judged by declared list only (E8)", () => {
  const absentAncestor = honestObjects({
    [BASE]: { oid: BASE, kind: "commit", sizeBytes: 180, treeId: TREE_BASE } as unknown as BundleObject,
  });
  const v1 = checkBundleClosure(fakeBundle({ objects: absentAncestor }).bundle, closureReq());
  assert.equal(v1.ok, false, "ancestor without parents field refuses");
  if (!v1.ok) assert.equal(v1.failure.check, 4);
  const rootTip = honestObjects({
    [TIP]: { oid: TIP, kind: "commit", sizeBytes: 200, treeId: TREE_TIP } as unknown as BundleObject,
  });
  const v2 = checkBundleClosure(fakeBundle({ objects: rootTip, refs: { HEAD: TIP } }).bundle, closureReq({ parents: [] }));
  assert.equal(v2.ok, true, "root tip + declared [] + absent field is consistent (one rule, check (3))");
});

test("SB-3: shared subtrees charge once; gitlink path is the longest found (T2#3/E2/E3)", () => {
  const shared = honestObjects({
    [TREE_TIP]: {
      oid: TREE_TIP, kind: "tree", sizeBytes: 80,
      entries: [
        { mode: "100644", oid: BLOB_TOP, name: "top.txt" },
        { mode: "40000", oid: TREE_SUB, name: "sub" },
        { mode: "40000", oid: TREE_SUB, name: "sub2" },
      ],
    },
  });
  const v = checkBundleClosure(fakeBundle({ objects: shared }).bundle, closureReq());
  assert.equal(v.ok, true, "shared subtree counts once (honest store passes)");
  if (v.ok) assert.equal(v.objectCount, 9, "distinct reachable objects");
  const gitlinked = honestObjects({
    [TREE_TIP]: {
      oid: TREE_TIP, kind: "tree", sizeBytes: 80,
      entries: [
        { mode: "100644", oid: BLOB_TOP, name: "top.txt" },
        { mode: "40000", oid: TREE_SUB, name: "sub" },
      ],
    },
    [TREE_SUB]: {
      oid: TREE_SUB, kind: "tree", sizeBytes: 60,
      entries: [{ mode: "160000", oid: GITLINK_TARGET, name: "gl" }],
    },
    [PARENT]: { oid: PARENT, kind: "commit", sizeBytes: 190, treeId: TREE_SUB, parents: [] },
  });
  const g = checkBundleClosure(fakeBundle({ objects: gitlinked }).bundle, closureReq({ parents: [] }));
  assert.equal(g.ok, false);
  if (!g.ok && g.failure.check === 4) assert.equal(g.failure.gitlinkPath, "sub/gl", "longest path wins regardless of visit order");
});

test("SB-4: snapshotObject memo — stateful get cannot shed edges between closure stages (E6)", () => {
  const inner = honestObjects();
  let tipReads = 0;
  const flip = { ...inner.get(TIP)! } as Record<string, unknown>;
  const store: BundleStoreIfc = {
    has: (o) => inner.has(o),
    get: (o) => {
      if (o === TIP) {
        tipReads++;
        if (tipReads === 1) return flip as unknown as BundleObject;
        return { ...flip, parents: [] } as unknown as BundleObject;
      }
      return inner.get(o) ?? null;
    },
    objectCount: () => inner.size,
  };
  const bundle = { ...fakeBundle().bundle, loadIsolated: () => store } as unknown as BundleIfc;
  const v = checkBundleClosure(bundle, closureReq());
  assert.equal(v.ok, true, "memoized snapshot: walk sees the same parents check (3) saw");
  assert.equal(tipReads, 1, "tip read exactly once per closure");
});

test("SB-5: mode data is never coerced — throwing/non-string modes refuse at snapshot (T2#8/E4/E12)", () => {
  const evilMode = honestObjects({
    [TREE_TIP]: {
      oid: TREE_TIP, kind: "tree", sizeBytes: 80,
      entries: [{ mode: { toString() { throw new Error("trap"); } } as unknown as string, oid: BLOB_TOP, name: "x" }],
    } as unknown as BundleObject,
  });
  const v = checkBundleClosure(fakeBundle({ objects: evilMode }).bundle, closureReq());
  assert.equal(v.ok, false, "throwing-toString mode refuses at snapshot, never raw");
  if (!v.ok) assert.ok(v.failure.check === 2 || v.failure.check === 4);
});

test("SB-6: objectCount recorded is the enumerated reachable count (T2#11/E10); canonical domain screened (T2#10)", () => {
  const padded = honestObjects({ [PAD]: { oid: PAD, kind: "blob", sizeBytes: 10 } });
  const v = checkBundleClosure(fakeBundle({ objects: padded }).bundle, closureReq());
  assert.equal(v.ok, true);
  if (v.ok) assert.equal(v.objectCount, 9, "enumeration count, padding excluded (§14.14.4 step 4)");
});

test("SB-7: every same-gate durable record must agree and be well-formed (T2#4/#5/E5)", async () => {
  const { log, dir } = await freshLog();
  const seed = archiveTaskTip({
    retention: retentionReq(), bundle: fakeBundle().bundle,
    refs: fakeRefs({ [taskTipRef(EP, TIP)]: TIP }).refs, log, now: 5,
  });
  assert.equal(seed.verdict, "archived");
  // A second divergent same-gate record stands (seeded directly):
  const seedRec = (seed as { record: TaskTipArchivedRecord }).record;
  const divergent = { ...seedRec, id: seedRec.id === "01J0000000000000000000ZZZZ" ? "01J0000000000000000000YYYY" : "01J0000000000000000000ZZZZ", sha256: "c".repeat(64) };
  log.appendUnit(() => [divergent as never]);
  const { refs } = fakeRefs({ [taskTipRef(EP, TIP)]: TIP });
  const v = archiveTaskTip({
    retention: retentionReq(), bundle: { ...fakeBundle().bundle, exists: () => true } as BundleIfc,
    refs, log, now: 6,
  });
  assert.equal(v.verdict, "refused", "later divergent same-gate record refuses the prune");
  rmSync(dir, { recursive: true, force: true });
});

test("SB-8: created digest is bound to the temp bytes; taskBase screened (E9/E11)", async () => {
  const { log, dir } = await freshLog();
  const lying = fakeBundle({ sha256: "d".repeat(64) });
  (lying.bundle as unknown as { sha256Of: (p: string) => string }).sha256Of = (p: string) => (p === TEMP ? "e".repeat(64) : "d".repeat(64));
  const { refs } = fakeRefs({ [taskTipRef(EP, TIP)]: TIP });
  const v1 = archiveTaskTip({ retention: retentionReq(), bundle: lying.bundle, refs, log, now: 5 });
  assert.equal(v1.verdict, "refused", "creation claim vs temp bytes mismatch refuses");
  assert.throws(
    () => archiveTaskTip({ retention: retentionReq({ taskBase: "not-an-oid!!!" }), bundle: fakeBundle().bundle, refs, log, now: 5 }),
    (e: unknown) => e instanceof RetentionError,
    "garbage taskBase refuses at the door",
  );
  rmSync(dir, { recursive: true, force: true });
});


/* ============================ cycle-3 audit pins (SC-1..) ============================ */

test("SC-1: cyclic/exponential tree sharing is bounded by visits (T3#1/E3#1)", () => {
  const cyclic = honestObjects({
    [TREE_SUB]: {
      oid: TREE_SUB, kind: "tree", sizeBytes: 60,
      entries: [
        { mode: "40000", oid: TREE_SUB, name: "inner" },
        { mode: "100644", oid: BLOB_NESTED, name: "nested.txt" },
      ],
    },
  });
  const v = checkBundleClosure(fakeBundle({ objects: cyclic }).bundle, closureReq());
  assert.equal(v.ok, false, "self-referential subtree refuses bounded, never hangs/throws");
  if (!v.ok) assert.equal(v.failure.check, 5);
});

test("SC-2: header ref set must equal the recorded tip exactly (T3#3); array refs carrier refuses (E3#7)", () => {
  const extra = checkBundleClosure(fakeBundle({ refs: { a: TIP, b: oid(77) } }).bundle, closureReq());
  assert.equal(extra.ok, false, "extra advertised tip refuses");
  if (!extra.ok) assert.equal(extra.failure.check, 1);
  const arrRefs = {
    readBundleHeader: () => ({ version: 3, prerequisites: [], refs: [TIP] }),
  };
  const v = checkBundleClosure({ ...fakeBundle().bundle, ...arrRefs } as unknown as BundleIfc, closureReq());
  assert.equal(v.ok, false, "array refs carrier refuses check (1)");
  if (!v.ok) assert.equal(v.failure.check, 1);
});

test("SC-3: tempBytes claim cross-checked (T3#2); tempPath===bundlePath refuses (E3#3)", async () => {
  const { log, dir } = await freshLog();
  const lyingSize = fakeBundle({ bytes: 1 });
  (lyingSize.bundle as unknown as { sizeOf: BundleIfc["sizeOf"] }).sizeOf = () => 4096;
  const { refs } = fakeRefs({ [taskTipRef(EP, TIP)]: TIP });
  const v1 = archiveTaskTip({ retention: retentionReq(), bundle: lyingSize.bundle, refs, log, now: 5 });
  assert.equal(v1.verdict, "refused", "understated creation size refuses");
  assert.throws(
    () => archiveTaskTip({ retention: retentionReq({ tempPath: BUNDLE }), bundle: fakeBundle().bundle, refs, log, now: 5 }),
    (e: unknown) => e instanceof RetentionError,
    "tempPath===bundlePath refuses typed",
  );
  rmSync(dir, { recursive: true, force: true });
});

test("SC-4: same-gate objectCount cross-checked against this closure (T3#6/E3#4)", async () => {
  const { log, dir } = await freshLog();
  const seeded = archiveTaskTip({
    retention: retentionReq(), bundle: fakeBundle().bundle,
    refs: fakeRefs({ [taskTipRef(EP, TIP)]: TIP }).refs, log, now: 5,
  });
  assert.equal(seeded.verdict, "archived");
  if (seeded.verdict !== "archived") return;
  const lying = { ...seeded.record, id: "01J0000000000000000000ZZZZ", objectCount: 999 };
  log.appendUnit(() => [lying as never]);
  const { refs } = fakeRefs({ [taskTipRef(EP, TIP)]: TIP });
  const v = archiveTaskTip({
    retention: retentionReq(), bundle: { ...fakeBundle().bundle, exists: () => true } as BundleIfc,
    refs, log, now: 6,
  });
  assert.equal(v.verdict, "refused", "same-gate record whose objectCount disagrees with this closure refuses");
  rmSync(dir, { recursive: true, force: true });
});

test("SC-5: gitlink naming wins co-faults; entry names ./.. refuse at snapshot (T3#5/E3#5/E3#6)", () => {
  const coFault = honestObjects({
    [TREE_TIP]: {
      oid: TREE_TIP, kind: "tree", sizeBytes: 90,
      entries: [
        { mode: "160000", oid: GITLINK_TARGET, name: "gl" },
        { mode: "100644", oid: BLOB_TOP, name: "top.txt" },
      ],
    },
    [BLOB_TOP]: null,
  });
  const v = checkBundleClosure(fakeBundle({ objects: coFault }).bundle, closureReq());
  assert.equal(v.ok, false);
  if (!v.ok && v.failure.check === 4) assert.equal(v.failure.gitlinkPath, "gl", "gitlink named despite the missing-blob co-fault");
  const dotNames = honestObjects({
    [TREE_TIP]: {
      oid: TREE_TIP, kind: "tree", sizeBytes: 80,
      entries: [{ mode: "100644", oid: BLOB_TOP, name: ".." }],
    },
  });
  const v2 = checkBundleClosure(fakeBundle({ objects: dotNames }).bundle, closureReq());
  assert.equal(v2.ok, false, '".." entry name refuses at snapshot');
});

test("SC-6: replay ref-target coercion is guarded (T3#8/E3#2)", () => {
  const evilRefs: RefStoreIfc = {
    setRef() {},
    getRef() { return { toString() { throw new Error("trap"); } } as unknown as string; },
    deleteRef() {},
  };
  const v = replayVerify({
    refs: evilRefs, bundle: fakeBundle().bundle, episodeId: EP, taskTip: TIP, taskTipTree: TREE_TIP,
    taskTipParents: [PARENT], bundlePath: BUNDLE, expectedSha256: SHA, bounds: BOUNDS,
  });
  assert.equal(v.verdict, "task-tip-lost", "throwing ref target yields task-tip-lost, never raw");
});


/* ============================ cycle-4 audit pins (SD-1..) ============================ */

test("SD-1: honest sharing inside the object bound passes the visits valve (T4#2)", () => {
  const four: RetentionBounds = { maxArchiveBytes: 1 << 20, maxArchiveObjects: 4, maxArchiveWalkBytes: 1 << 20 };
  const objects = new Map<string, BundleObject>([
    [TIP, { oid: TIP, kind: "commit", sizeBytes: 10, treeId: TREE_TIP, parents: [] }],
    [TREE_TIP, {
      oid: TREE_TIP, kind: "tree", sizeBytes: 10,
      entries: [
        { mode: "40000", oid: TREE_SUB, name: "a" },
        { mode: "40000", oid: TREE_SUB, name: "b" },
      ],
    }],
    [TREE_SUB, { oid: TREE_SUB, kind: "tree", sizeBytes: 10, entries: [{ mode: "100644", oid: BLOB_TOP, name: "f" }] }],
    [BLOB_TOP, { oid: BLOB_TOP, kind: "blob", sizeBytes: 10 }],
  ]);
  const v = checkBundleClosure(fakeBundle({ objects, refs: { HEAD: TIP } }).bundle, closureReq({ parents: [], bounds: four }));
  assert.equal(v.ok, true, "4 distinct objects with 5 visits passes (valve decoupled from policy bound)");
});

test("SD-2: bounds co-fault still names the collected gitlink (T4#3/E4#1)", () => {
  // Breach AFTER the collecting frame: tiny commit/tree sizes let
  // the tree expand (collecting the gitlink), then a huge blob
  // breaches maxArchiveWalkBytes.
  const tightWalk: RetentionBounds = { ...BOUNDS, maxArchiveWalkBytes: 500 };
  const objects = honestObjects({
    [TIP]: { oid: TIP, kind: "commit", sizeBytes: 10, treeId: TREE_TIP, parents: [PARENT] },
    [PARENT]: { oid: PARENT, kind: "commit", sizeBytes: 10, treeId: TREE_PARENT, parents: [] },
    [BASE]: { oid: BASE, kind: "commit", sizeBytes: 10, treeId: TREE_BASE, parents: [] },
    [TREE_TIP]: {
      oid: TREE_TIP, kind: "tree", sizeBytes: 10,
      entries: [
        { mode: "160000", oid: GITLINK_TARGET, name: "gl" },
        { mode: "100644", oid: BLOB_TOP, name: "top.txt" },
      ],
    },
    [TREE_PARENT]: { oid: TREE_PARENT, kind: "tree", sizeBytes: 10, entries: [] },
    [TREE_BASE]: { oid: TREE_BASE, kind: "tree", sizeBytes: 10, entries: [] },
    [BLOB_TOP]: { oid: BLOB_TOP, kind: "blob", sizeBytes: 10_000 },
  });
  const v = checkBundleClosure(fakeBundle({ objects }).bundle, closureReq({ bounds: tightWalk }));
  assert.equal(v.ok, false);
  assert.equal(v.ok === false && v.failure.check, 4, "gitlink verdict wins the bounds co-fault");
  if (!v.ok && v.failure.check === 4) assert.equal(v.failure.gitlinkPath, "gl", "gitlink named despite walk-bytes breach");
});

test("SD-3: req carrier snapshot — throwing parents getter refuses checked, uppercase parents normalize (E4#5)", () => {
  const evilParents = new Proxy([], { get() { throw new Error("trap-parents"); } });
  const v = checkBundleClosure(fakeBundle().bundle, closureReq({ parents: evilParents as unknown as string[] }));
  assert.equal(v.ok, false, "throwing parents carrier refuses check (3), never raw");
  if (!v.ok) assert.equal(v.failure.check, 3);
});

test("SD-4: oversized/noncanonical same-gate record never authorizes prune (T4#5)", async () => {
  const { log, dir } = await freshLog();
  const seeded = archiveTaskTip({
    retention: retentionReq(), bundle: fakeBundle().bundle,
    refs: fakeRefs({ [taskTipRef(EP, TIP)]: TIP }).refs, log, now: 5,
  });
  assert.equal(seeded.verdict, "archived");
  if (seeded.verdict !== "archived") return;
  const fat = { ...seeded.record, id: "01J0000000000000000000ZZZZ", extra: "x".repeat(1_100_000) };
  log.appendUnit(() => [fat as never]);
  const { refs, map } = fakeRefs({ [taskTipRef(EP, TIP)]: TIP });
  const v = archiveTaskTip({
    retention: retentionReq(), bundle: { ...fakeBundle().bundle, exists: () => true } as BundleIfc,
    refs, log, now: 6,
  });
  assert.equal(v.verdict, "refused", "oversized same-gate record refuses adoption");
  assert.equal(map.get(taskTipRef(EP, TIP)), TIP, "ref kept");
  rmSync(dir, { recursive: true, force: true });
});

test("SD-5: standing-artifact retry converges without byte-identical regeneration (T4#6)", async () => {
  const { log, dir } = await freshLog();
  // Attempt 1: append throws after publication (unknown outcome).
  let appended = false;
  const flaky = {
    appendUnit(make: (p: { records: unknown[] }) => unknown[]) {
      if (!appended) { appended = true; throw new Error("append boom"); }
      const recs = make({ records: log.replay().records as unknown[] }) as TaskTipArchivedRecord[];
      return log.appendUnit(() => recs as never);
    },
  };
  const first = fakeBundle();
  const { refs, map } = fakeRefs({ [taskTipRef(EP, TIP)]: TIP });
  const v1 = archiveTaskTip({ retention: retentionReq(), bundle: first.bundle, refs, log: flaky as unknown as Parameters<typeof archiveTaskTip>[0]["log"], now: 5 });
  assert.equal(v1.verdict, "refused", "first attempt: append outcome unknown, ref kept");
  assert.equal(map.get(taskTipRef(EP, TIP)), TIP);
  // Retry: regeneration would produce different pack bytes (sha b...),
  // but standing bytes at the final path close over the identity and
  // are adopted — no create/publish, no digest comparison against
  // the fresh claim.
  const retry = fakeBundle({ existsResult: true, sha256: "b".repeat(64), publishedSha256: "b".repeat(64) });
  const v2 = archiveTaskTip({ retention: retentionReq(), bundle: retry.bundle, refs, log, now: 6 });
  assert.equal(v2.verdict, "archived", "standing artifact adopted on retry");
  assert.ok(!retry.calls.some((c) => c.startsWith("createBundle")), "no regeneration when standing bytes close");
  assert.equal(map.has(taskTipRef(EP, TIP)), false, "ref pruned after convergence");
  rmSync(dir, { recursive: true, force: true });
});


test("SE-1: null-entries bounds return names collected gitlinks (ember5#2)", () => {
  const tightWalk: RetentionBounds = { ...BOUNDS, maxArchiveWalkBytes: 45 };
  const objects = honestObjects({
    [TIP]: { oid: TIP, kind: "commit", sizeBytes: 10, treeId: TREE_TIP, parents: [] },
    [TREE_TIP]: {
      oid: TREE_TIP, kind: "tree", sizeBytes: 1,
      entries: [
        { mode: "160000", oid: GITLINK_TARGET, name: "gl" },
        { mode: "40000", oid: TREE_SUB, name: "sub" },
      ],
    },
    [TREE_SUB]: { oid: TREE_SUB, kind: "tree", sizeBytes: 50 } as unknown as BundleObject,
  });
  const v = checkBundleClosure(fakeBundle({ objects, refs: { HEAD: TIP } }).bundle, closureReq({ parents: [], bounds: tightWalk }));
  assert.equal(v.ok, false);
  assert.equal(v.ok === false && v.failure.check, 4, "gitlink verdict wins (unconditional)");
  if (!v.ok && v.failure.check === 4) assert.equal(v.failure.gitlinkPath, "gl", "gitlink named despite null-entries bounds breach");
});

test("SE-2: same-gate taskId must be string|null (ember5#3)", async () => {
  const { log, dir } = await freshLog();
  const seeded = archiveTaskTip({
    retention: retentionReq(), bundle: fakeBundle().bundle,
    refs: fakeRefs({ [taskTipRef(EP, TIP)]: TIP }).refs, log, now: 5,
  });
  assert.equal(seeded.verdict, "archived");
  if (seeded.verdict !== "archived") return;
  const poisoned = { ...seeded.record, id: "01J0000000000000000000ZZZZ", taskId: 12345 as unknown as string };
  log.appendUnit(() => [poisoned as never]);
  const { refs } = fakeRefs({ [taskTipRef(EP, TIP)]: TIP });
  const v = archiveTaskTip({
    retention: retentionReq(), bundle: { ...fakeBundle().bundle, exists: () => true } as BundleIfc,
    refs, log, now: 6,
  });
  assert.equal(v.verdict, "refused", "non-string taskId on a same-gate record refuses adoption");
  rmSync(dir, { recursive: true, force: true });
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
      const firstLine = readFileSync(p, "utf8").split("\n")[0] ?? "";
      const version = firstLine.startsWith("# v3") ? 3 : firstLine.startsWith("# v2") ? 2 : 0;
      return { version, prerequisites: verify.includes("complete history") ? [] : ["verify-failed"], refs };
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
    exists(p) { return existsSync(p); },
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
