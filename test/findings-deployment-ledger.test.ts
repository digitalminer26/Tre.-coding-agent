/**
 * Deployment ledger (platform wiring #3): append durability,
 * symlink refusal, verdicts (legacy-eligible / bootstrap-violation
 * / indeterminate on missing, unparseable, non-monotonic,
 * workspace-unbound).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  appendDeploymentEntry, deploymentLedgerPath, installDeploymentEntry, readDeploymentLedger, versionAtLeast,
} from "../src/findings/deployment-ledger.js";

function ws() {
  const root = mkdtempSync(path.join(os.tmpdir(), "tre-dep-"));
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test("dep-ledger: pre-mint-rule deployments only => legacy-eligible; mint-rule deployed with later tip => bootstrap-violation", () => {
  const { root, cleanup } = ws();
  try {
    assert.equal(readDeploymentLedger(root, 10).status, "indeterminate", "missing ledger never defaults to legacy");
    appendDeploymentEntry(root, { deployedAt: 100, contractVersion: "v30", writerBuild: "b1", logSeqAtDeploy: 0 });
    appendDeploymentEntry(root, { deployedAt: 200, contractVersion: "v34", writerBuild: "b2", logSeqAtDeploy: 5 });
    assert.equal(readDeploymentLedger(root, 10).status, "legacy-eligible");
    appendDeploymentEntry(root, { deployedAt: 300, contractVersion: "v36", writerBuild: "b3", logSeqAtDeploy: 7 });
    assert.equal(readDeploymentLedger(root, 7).status, "legacy-eligible", "tip at the fence: writer produced nothing yet");
    const v = readDeploymentLedger(root, 8);
    assert.equal(v.status, "bootstrap-violation");
    if (v.status === "bootstrap-violation") assert.equal(v.fence, 7);
  } finally { cleanup(); }
});

test("dep-ledger: non-monotonic fence / unparseable / workspace-mismatch all indeterminate (fail closed)", () => {
  const { root, cleanup } = ws();
  try {
    appendDeploymentEntry(root, { deployedAt: 100, contractVersion: "v30", writerBuild: "b1", logSeqAtDeploy: 10 });
    appendDeploymentEntry(root, { deployedAt: 200, contractVersion: "v34", writerBuild: "b2", logSeqAtDeploy: 3 });
    assert.equal(readDeploymentLedger(root, 10).status, "indeterminate", "fence regression");
  } finally { cleanup(); }
  const w2 = ws();
  try {
    const p = deploymentLedgerPath(w2.root);
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(p, "not json\n");
    assert.equal(readDeploymentLedger(w2.root, 1).status, "indeterminate", "unparseable");
    // workspace-bound to another root
    const other = ws();
    try {
      appendDeploymentEntry(other.root, { deployedAt: 1, contractVersion: "v30", writerBuild: "x", logSeqAtDeploy: 0 });
      const foreign = readFileSync(deploymentLedgerPath(other.root), "utf8");
      writeFileSync(p, foreign);
      assert.equal(readDeploymentLedger(w2.root, 1).status, "indeterminate", "workspace binding unverifiable");
    } finally { other.cleanup(); }
  } finally { w2.cleanup(); }
});

test("dep-installer: fence read at install time; invalid fence refuses; written entry reads back eligible", () => {
  const { root, cleanup } = ws();
  try {
    const e = installDeploymentEntry(root, 42, { contractVersion: "v36", writerBuild: "b9", now: 777 });
    assert.equal(e.logSeqAtDeploy, 42);
    assert.equal(readDeploymentLedger(root, 42).status, "legacy-eligible", "tip at fence: writer produced nothing yet");
    assert.equal(readDeploymentLedger(root, 43).status, "bootstrap-violation", "tip past fence with no A_class");
    assert.throws(() => installDeploymentEntry(root, -1, { contractVersion: "v36", writerBuild: "b" }), /fence/);
    assert.throws(() => installDeploymentEntry(root, 1.5, { contractVersion: "v36", writerBuild: "b" }), /fence/);
  } finally { cleanup(); }
});

test("dep-ledger: symlinked ledger refuses append; version compare", () => {
  const { root, cleanup } = ws();
  try {
    mkdirSync(path.join(root, ".tre"), { recursive: true });
    const ext = path.join(root, "elsewhere.jsonl");
    writeFileSync(ext, "");
    symlinkSync(ext, deploymentLedgerPath(root));
    assert.throws(() => appendDeploymentEntry(root, { deployedAt: 1, contractVersion: "v36", writerBuild: "b", logSeqAtDeploy: 0 }), /symlink|integrity/);
  } finally { cleanup(); }
  assert.equal(versionAtLeast("v36", "v36"), true);
  assert.equal(versionAtLeast("v35", "v36"), false);
  assert.equal(versionAtLeast("v100", "v36"), true);
  assert.equal(versionAtLeast("banana", "v36"), false);
});

test("dep-sweep: symlinked .tre dir refuses append (integrity fault, never followed)", () => {
  const { root, cleanup } = ws();
  try {
    const ext = mkdtempSync(path.join(os.tmpdir(), "tre-depext-"));
    symlinkSync(ext, path.join(root, ".tre"));
    assert.throws(
      () => appendDeploymentEntry(root, { deployedAt: 1, contractVersion: "v36", writerBuild: "b", logSeqAtDeploy: 0 }),
      /symlink|integrity/,
    );
    rmSync(ext, { recursive: true, force: true });
  } finally { cleanup(); }
});
