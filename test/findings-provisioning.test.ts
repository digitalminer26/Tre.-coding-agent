/**
 * Attestation provisioning (platform wiring #2): provision ->
 * verify round-trip; tamper/stale/mismatch/symlink refusals;
 * integration: verifyAttestation feeding openManifest's
 * attestedDedicatedEuid conjunct refuses when absent.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ATTESTATION_MAX_AGE_MS, ensureProvisioningSecret, provisionAttestation, verifyAttestation,
} from "../src/findings/provisioning.js";
import { openManifest } from "../src/findings/manifest-open.js";
import { makeNamespaceLockDoor } from "../src/findings/namespace-lock.js";

function ws() {
  const root = mkdtempSync(path.join(os.tmpdir(), "tre-prov-"));
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test("prov: provision -> verify round-trip; secret reuse stable; tamper/stale/mismatch refuse", () => {
  const { root, cleanup } = ws();
  try {
    const now = 1_700_000_000_000;
    const m = provisionAttestation(root, { attestedDedicatedEuid: 501, contractVersion: "v38", now });
    assert.match(m.signature, /^[0-9a-f]{64}$/);
    const v = verifyAttestation(root, 501, now + 1000);
    assert.equal(v.ok, true);
    if (v.ok) assert.equal(v.attestedDedicatedEuid, 501);
    // wrong euid
    assert.equal(verifyAttestation(root, 502, now + 1000).ok, false);
    // stale
    assert.equal(verifyAttestation(root, 501, now + ATTESTATION_MAX_AGE_MS + 1).ok, false);
    // secret is stable across calls (no regeneration over existing)
    const s1 = ensureProvisioningSecret(root);
    const s2 = ensureProvisioningSecret(root);
    assert.ok(s1.equals(s2));
    // tamper manifest bytes
    const mp = path.join(root, ".tre", "deployment-attestation.json");
    const orig = readFileSync(mp, "utf8");
    writeFileSync(mp, orig.replace('"attestedDedicatedEuid":501', '"attestedDedicatedEuid":0'));
    assert.equal(verifyAttestation(root, 0, now + 1000).ok, false, "tampered euid breaks signature");
    writeFileSync(mp, orig);
    assert.equal(verifyAttestation(root, 501, now + 1000).ok, true, "restored manifest verifies again");
  } finally { cleanup(); }
});

test("prov: missing secret/manifest refuse; symlinked manifest/secret refuse (never followed)", () => {
  const { root, cleanup } = ws();
  try {
    assert.equal(verifyAttestation(root, 501).ok, false, "nothing provisioned refuses");
    mkdirSync(path.join(root, ".tre"), { recursive: true });
    const ext = path.join(root, "elsewhere.json");
    writeFileSync(ext, "{}");
    symlinkSync(ext, path.join(root, ".tre", "deployment-attestation.json"));
    assert.equal(verifyAttestation(root, 501).ok, false);
    assert.throws(() => provisionAttestation(root, { attestedDedicatedEuid: 501, contractVersion: "v38" }), /symlink|integrity/);
  } finally { cleanup(); }
});

test("prov-integration: openManifest refuses without attestation; opens with verified attestation wired", () => {
  const { root, cleanup } = ws();
  try {
    for (const [rel, c] of Object.entries({ "src/code.ts": "code\n", "docs/11.md": "contract\n" })) {
      const p = path.join(root, rel);
      mkdirSync(path.dirname(p), { recursive: true });
      writeFileSync(p, c); chmodSync(p, 0o600);
    }
    const segs = root.split(path.sep).filter(Boolean); let cur: string = path.sep;
    for (const s of segs) { cur = path.join(cur, s); try { chmodSync(cur, 0o750); } catch { /* sys */ } }
    const euid = typeof process.geteuid === "function" ? process.geteuid() : 501;
    const baseDeps = {
      lock: makeNamespaceLockDoor({ waitMs: 2000 }),
      aclProbe: { principalsWithModifyAuthority: () => [] as readonly string[] },
      appendManifest: () => {},
      now: () => 4242,
    };
    const req = {
      workspaceRoot: root, targetPath: "src/code.ts", contractTextPaths: ["docs/11.md"],
      assignments: [{ assignmentId: "A1", model: "m1", endpoint: "e", sessionIdRef: "s1" }],
      cycle: 1, episodeId: "ep",
    };
    // no attestation provisioned -> the conjunct value cannot be mezereod from nothing:
    // caller wires attestedDedicatedEuid from verifyAttestation; absent => null => refuse
    const v0 = verifyAttestation(root, euid);
    assert.equal(v0.ok, false);
    const r0 = openManifest(req, { ...baseDeps, attestedDedicatedEuid: null, currentEuid: () => euid });
    assert.equal(r0.status, "refused");
    // provision + verify -> wire the verified euid -> open succeeds (ACL probe
    // returns [] here, real probe on this host enumerates per object)
    provisionAttestation(root, { attestedDedicatedEuid: euid, contractVersion: "v38" });
    const v1 = verifyAttestation(root, euid);
    assert.equal(v1.ok, true);
    if (!v1.ok) return;
    const r1 = openManifest(req, { ...baseDeps, attestedDedicatedEuid: v1.attestedDedicatedEuid, currentEuid: () => euid });
    assert.equal(r1.status === "refused" ? `refused:${r1.reason}:${r1.detail}` : r1.status, "opened");
  } finally { cleanup(); }
});
void symlinkSync;

test("prov-audit: extra-field manifest refuses (closed shape — unsigned fields are smuggles)", () => {
  const { root, cleanup } = ws();
  try {
    const now = 1_700_000_000_000;
    provisionAttestation(root, { attestedDedicatedEuid: 501, contractVersion: "v38", now });
    const mp = path.join(root, ".tre", "deployment-attestation.json");
    const parsed = JSON.parse(readFileSync(mp, "utf8")) as Record<string, unknown>;
    parsed.extra = "smuggled";
    writeFileSync(mp, JSON.stringify(parsed));
    assert.equal(verifyAttestation(root, 501, now + 1000).ok, false);
  } finally { cleanup(); }
});
