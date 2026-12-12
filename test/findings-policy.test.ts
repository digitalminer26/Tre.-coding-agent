/**
 * G3-1 — policy store + wire kinds + round-kind derivation
 * (src/findings/policy.ts + records.ts G3 kinds; .tre/delegation/g3/plan.md G3-1).
 * Pins: publication crash windows (blob durable before append; append
 * failure propagates leaving orphan), duplicate/regressed revision
 * refusal BEFORE writes, missing/corrupt/non-canonical blob fail-closed
 * (distinct forms), effective-at-position selection, boundary digest
 * echo, derivation matrix incl byte-copy alias + hard-link, hostile
 * carriers (getters/proxies/prototypes), historical graph blindness
 * (resolve reads only store+log prefix), faultKind closed set.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  canonicalPolicyBytes, deriveRoundKind, normalizeContractPath, policyBlobPath,
  publishPolicyRevision, requiredStreak, resolveBoundaryPolicy, resolvePolicyAt,
  validateConvergencePolicy, type ConvergencePolicy, type PathIdentityEvidence,
} from "../src/findings/policy.js";
import { HISTORY_FAULT_KIND_CLOSED_SET, isHistoryFaultKind, RECORD_KIND_CLOSED_SET, isRecordKind, ENVELOPE_SCHEMA } from "../src/findings/records.js";
import { mintUlid } from "../src/findings/ulid.js";
import type { PolicyRevisionRecord } from "../src/findings/records.js";

const POLICY: ConvergencePolicy = {
  cleanRoundsRequired: 2,
  cleanRoundsRequiredProseContract: 3,
  minDistinctAuditorFamilies: 2,
  families: { "gpt-6.1-terra": "openai-gpt", "muse-x": "meta" },
  contractTextPaths: ["docs/11-orchestrator-schema.md"],
  opinionBlockers: "owner-only",
};
const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

function harness() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "tre-g31-"));
  const records: PolicyRevisionRecord[] = [];
  const deps = {
    appendRevision: (r: PolicyRevisionRecord) => { records.push(r); },
    existingRevisions: () => records.slice(),
  };
  return { dir, records, deps, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
const pub = (h: ReturnType<typeof harness>, revision: number, policy: ConvergencePolicy = POLICY) =>
  publishPolicyRevision(h.deps, h.dir, policy, { id: mintUlid(), ts: 1000 + revision, episodeId: "ep-1", authority: "tty:/dev/ttys000", revision });

test("g31-policy: publish -> blob durable before append; resolve round-trips", () => {
  const h = harness();
  try {
    const order: string[] = [];
    const deps = {
      appendRevision: (r: PolicyRevisionRecord) => {
        // blob MUST already exist when the revision appends (publication order)
        assert.ok(existsSync(policyBlobPath(h.dir, r.digest.slice(7))), "blob durable before append");
        order.push("append"); h.records.push(r);
      },
      existingRevisions: () => h.records.slice(),
    };
    const r = publishPolicyRevision(deps, h.dir, POLICY, { id: mintUlid(), ts: 1, episodeId: "ep-1", authority: "tty:/dev/ttys000", revision: 7 });
    assert.equal(r.status, "published");
    if (r.status !== "published") return;
    assert.equal(r.record.digest.startsWith("sha256:"), true);
    assert.equal(r.record.policyRef, `policies/${r.record.digest.slice(7)}.json`);
    assert.equal(r.record.canonicalizer, "tre-canonical-json/1");
    assert.deepEqual(order, ["append"]);
    const blob = readFileSync(policyBlobPath(h.dir, r.record.digest.slice(7)), "utf8");
    assert.equal(sha(blob), r.record.digest.slice(7));
    const res = resolvePolicyAt(h.dir, h.records);
    assert.equal(res.status, "resolved");
    if (res.status === "resolved") { assert.equal(res.revision, 7); assert.deepEqual(res.policy, POLICY); }
  } finally { h.cleanup(); }
});

test("g31-policy: duplicate/regressed revision refuse BEFORE any write", () => {
  const h = harness();
  try {
    assert.equal(pub(h, 7).status, "published");
    const other: ConvergencePolicy = { ...POLICY, minDistinctAuditorFamilies: 3 };
    const dup = pub(h, 7, other);
    assert.equal(dup.status, "refused");
    if (dup.status === "refused") assert.equal(dup.code, "duplicate-revision");
    const reg = pub(h, 3, other);
    assert.equal(reg.status, "refused");
    if (reg.status === "refused") assert.equal(reg.code, "regressed-revision");
    // refused publishes wrote no blob for the other policy
    const { digestHex } = canonicalPolicyBytes(validateConvergencePolicy(other).ok ? (validateConvergencePolicy(other) as { policy: ConvergencePolicy }).policy : POLICY);
    assert.equal(existsSync(policyBlobPath(h.dir, digestHex)), false, "no orphan from refused publication");
    assert.equal(pub(h, 8).status, "published");
  } finally { h.cleanup(); }
});

test("g31-policy: append failure PROPAGATES, blob left orphan, no published lie", () => {
  const h = harness();
  try {
    const deps = {
      appendRevision: () => { throw new Error("log boom"); },
      existingRevisions: () => [] as PolicyRevisionRecord[],
    };
    assert.throws(() => publishPolicyRevision(deps, h.dir, POLICY, { id: mintUlid(), ts: 1, episodeId: "ep-1", authority: "tty:x", revision: 1 }), /log boom/);
    const { digestHex } = canonicalPolicyBytes(POLICY);
    assert.ok(existsSync(policyBlobPath(h.dir, digestHex)), "orphan blob durable (GC-eligible only unreferenced)");
    // idempotent reuse: same content, higher revision now succeeds
    h.deps.appendRevision; // harness records empty
    assert.equal(pub(h, 1).status, "published");
  } finally { h.cleanup(); }
});

test("g31-policy: divergent pre-existing blob refuses (never overwritten)", () => {
  const h = harness();
  try {
    const { digestHex, bytes } = canonicalPolicyBytes(POLICY);
    mkdirSync(path.join(h.dir, "policies"), { recursive: true });
    writeFileSync(policyBlobPath(h.dir, digestHex), Buffer.from('{"tampered":true}'));
    assert.throws(() => pub(h, 1), /divergent|corruption/);
    assert.equal(readFileSync(policyBlobPath(h.dir, digestHex), "utf8"), '{"tampered":true}', "blob untouched");
    void bytes;
  } finally { h.cleanup(); }
});

test("g31-policy: resolve fail-closed forms (missing-revision/-blob, digest, canonicalizer, non-canonical)", () => {
  const h = harness();
  try {
    assert.equal(pub(h, 1).status, "published");
    const rec = h.records[0]!;
    // missing revision (explicit + prefix)
    assert.equal(resolvePolicyAt(h.dir, h.records, { revision: 99 }).status, "missing-revision");
    assert.equal(resolvePolicyAt(h.dir, h.records, { atIndex: 0 }).status, "none");
    // missing blob
    const { digestHex } = canonicalPolicyBytes(POLICY);
    const blobPath = policyBlobPath(h.dir, digestHex);
    const good = readFileSync(blobPath, "utf8");
    rmSync(blobPath);
    assert.equal(resolvePolicyAt(h.dir, h.records).status, "missing-blob");
    // corrupt blob (digest mismatch)
    writeFileSync(blobPath, good + " ");
    assert.equal(resolvePolicyAt(h.dir, h.records).status, "digest-mismatch");
    // non-canonical but digest-matching is impossible (digest binds bytes);
    // instead: restore canonical, then forge a record naming non-canonical bytes' digest
    writeFileSync(blobPath, good);
    assert.equal(resolvePolicyAt(h.dir, h.records).status, "resolved");
    const pretty = JSON.stringify(JSON.parse(good), null, 2);
    const prettyHex = sha(pretty);
    const forged: PolicyRevisionRecord = { ...rec, revision: 2, digest: `sha256:${prettyHex}`, policyRef: `policies/${prettyHex}.json` };
    writeFileSync(policyBlobPath(h.dir, prettyHex), pretty);
    assert.equal(resolvePolicyAt(h.dir, [forged]).status, "digest-mismatch", "non-canonical blob refused");
    // canonicalizer mismatch
    const badCanon = { ...rec, canonicalizer: "tre-policy-json/1" };
    assert.equal(resolvePolicyAt(h.dir, [badCanon]).status, "canonicalizer-mismatch");
    // policyRef forgery
    const badRef = { ...rec, policyRef: "policies/evil.json" };
    assert.equal(resolvePolicyAt(h.dir, [badRef]).status, "digest-mismatch");
  } finally { h.cleanup(); }
});

test("g31-policy: effective-at-position + boundary digest echo", () => {
  const h = harness();
  try {
    assert.equal(pub(h, 1).status, "published");
    const p2: ConvergencePolicy = { ...POLICY, minDistinctAuditorFamilies: 3 };
    // prose tier must stay >= code floor? p2 keeps 3>=2 ok
    assert.equal(pub(h, 2, p2).status, "published");
    const at1 = resolvePolicyAt(h.dir, h.records, { atIndex: 1 });
    assert.equal(at1.status, "resolved");
    if (at1.status === "resolved") assert.equal(at1.policy.minDistinctAuditorFamilies, 2, "prefix sees rev1 policy");
    const latest = resolvePolicyAt(h.dir, h.records);
    if (latest.status === "resolved") assert.equal(latest.policy.minDistinctAuditorFamilies, 3);
    const d1 = h.records[0]!.digest; const d2 = h.records[1]!.digest;
    assert.equal(resolveBoundaryPolicy(h.dir, h.records, { revision: 1, digest: d1 }).status, "resolved");
    assert.equal(resolveBoundaryPolicy(h.dir, h.records, { revision: 1, digest: d2 }).status, "digest-mismatch", "wrong echo refused");
    assert.equal(resolveBoundaryPolicy(h.dir, h.records, { revision: 9, digest: d1 }).status, "missing-revision");
    // prefix-scoped: rev2 not visible at index 1
    assert.equal(resolveBoundaryPolicy(h.dir, h.records, { revision: 2, digest: d2 }, { atIndex: 1 }).status, "missing-revision");
  } finally { h.cleanup(); }
});

test("g31-policy: validate rejects bad shapes, prose tier below floor, bad paths, hostile carriers", () => {
  assert.equal(validateConvergencePolicy(null).ok, false);
  assert.equal(validateConvergencePolicy({ ...POLICY, cleanRoundsRequired: 0 }).ok, false);
  assert.equal(validateConvergencePolicy({ ...POLICY, cleanRoundsRequiredProseContract: 1 }).ok, false, "prose 1 < floor 2 refused");
  assert.equal(validateConvergencePolicy({ ...POLICY, contractTextPaths: [] }).ok, false);
  assert.equal(validateConvergencePolicy({ ...POLICY, contractTextPaths: ["../evil.md"] }).ok, false);
  assert.equal(validateConvergencePolicy({ ...POLICY, contractTextPaths: ["./docs/x.md"] }).ok, false);
  assert.equal(validateConvergencePolicy({ ...POLICY, contractTextPaths: ["docs//x.md"] }).ok, false);
  assert.equal(validateConvergencePolicy({ ...POLICY, opinionBlockers: "anyone" }).ok, false);
  assert.equal(validateConvergencePolicy({ ...POLICY, families: { "": "x" } }).ok, false);
  // getter carrier: must refuse, never invoke the getter
  let invoked = false;
  const hostile = { ...POLICY };
  Object.defineProperty(hostile, "cleanRoundsRequired", { enumerable: true, get: () => { invoked = true; return 2; } });
  assert.equal(validateConvergencePolicy(hostile).ok, false);
  assert.equal(invoked, false, "getter never invoked");
  // revoked proxy fails closed
  const rev = Proxy.revocable({ ...POLICY }, {});
  rev.revoke();
  assert.equal(validateConvergencePolicy(rev.proxy).ok, false);
  // inherited smuggle: prototype supplies policy, own object empty
  const child = Object.create({ ...POLICY });
  assert.equal(validateConvergencePolicy(child).ok, false);
});

test("g31-policy: publish refuses non-tty authority + bad envelope before writes", () => {
  const h = harness();
  try {
    const bad = publishPolicyRevision(h.deps, h.dir, POLICY, { id: mintUlid(), ts: 1, episodeId: "ep-1", authority: "model-said-so", revision: 1 });
    assert.equal(bad.status, "refused");
    const bad2 = publishPolicyRevision(h.deps, h.dir, POLICY, { id: "", ts: 1, episodeId: "ep-1", authority: "tty:x", revision: 1 });
    assert.equal(bad2.status, "refused");
    assert.equal(h.records.length, 0);
    const { digestHex } = canonicalPolicyBytes(POLICY);
    assert.equal(existsSync(policyBlobPath(h.dir, digestHex)), false);
  } finally { h.cleanup(); }
});

test("g31-policy: hostile revision records fail closed in resolve", () => {
  const h = harness();
  try {
    assert.equal(pub(h, 1).status, "published");
    const getterRec = { ...h.records[0]! };
    Object.defineProperty(getterRec, "digest", { enumerable: true, get: () => h.records[0]!.digest });
    assert.equal(resolvePolicyAt(h.dir, [getterRec]).status, "digest-mismatch");
    const rev = Proxy.revocable(h.records[0]!, {}); rev.revoke();
    const r = resolvePolicyAt(h.dir, [rev.proxy as unknown as PolicyRevisionRecord]);
    assert.notEqual(r.status, "resolved");
  } finally { h.cleanup(); }
});

/* ---------------- derivation ---------------- */

const EV = (identity: string | null, digest: string | null): PathIdentityEvidence => ({ identity, contentDigest: digest });
const D_CONTRACT = sha("contract bytes"), D_CODE = sha("code bytes");

test("g31-derive: inode membership decides; hard-link kinded prose; code null", () => {
  const evMap: Record<string, PathIdentityEvidence> = {
    "docs/11-orchestrator-schema.md": EV("dev1:ino1", D_CONTRACT),
    "docs/hardlink.md": EV("dev1:ino1", D_CONTRACT), // same inode, different path -> prose
    "src/code.ts": EV("dev1:ino9", D_CODE),
  };
  const ev = (p: string) => evMap[p] ?? EV(null, null);
  const list = ["docs/11-orchestrator-schema.md"];
  assert.deepEqual(deriveRoundKind("docs/11-orchestrator-schema.md", list, ev), { status: "derived", roundKind: "prose-contract" });
  assert.deepEqual(deriveRoundKind("docs/hardlink.md", list, ev), { status: "derived", roundKind: "prose-contract" });
  assert.deepEqual(deriveRoundKind("src/code.ts", list, ev), { status: "derived", roundKind: null });
});

test("g31-derive: byte-copy alias REFUSES even though identity matches none; alias-first precedence", () => {
  const evMap: Record<string, PathIdentityEvidence> = {
    "docs/11-orchestrator-schema.md": EV("dev1:ino1", D_CONTRACT),
    "docs/copy.md": EV("dev1:ino77", D_CONTRACT), // byte copy, different inode
  };
  const r = deriveRoundKind("docs/copy.md", ["docs/11-orchestrator-schema.md"], (p) => evMap[p] ?? EV(null, null));
  assert.equal(r.status, "refused");
  if (r.status === "refused") assert.equal(r.reason, "alias-suspected");
});

test("g31-derive: unavailable/malformed evidence refuses; missing policy refuses (never null default)", () => {
  const list = ["docs/11-orchestrator-schema.md"];
  assert.equal(deriveRoundKind("src/code.ts", list, () => EV(null, D_CODE)).status, "refused");
  assert.equal(deriveRoundKind("src/code.ts", list, () => EV("i", null)).status, "refused");
  assert.equal(deriveRoundKind("src/code.ts", list, () => ({ identity: 42 } as unknown as PathIdentityEvidence)).status, "refused");
  assert.equal(deriveRoundKind("src/code.ts", list, () => null as unknown as PathIdentityEvidence).status, "refused");
  // listed entry unavailable also refuses
  const ev = (p: string) => p === "src/code.ts" ? EV("i9", D_CODE) : EV(null, null);
  assert.equal(deriveRoundKind("src/code.ts", list, ev).status, "refused");
  const m1 = deriveRoundKind("src/code.ts", null, ev);
  assert.equal(m1.status, "refused"); if (m1.status === "refused") assert.equal(m1.reason, "policy-missing");
  const m2 = deriveRoundKind("src/code.ts", [], ev);
  assert.equal(m2.status, "refused");
});

test("g31-derive: normalization failures refuse (target + listed); normalization never classifies", () => {
  const ev = () => EV("i1", D_CONTRACT);
  for (const bad of ["../evil", "./docs/x.md", "/abs/x.md", "docs//x.md", "docs/x.md/", "docs/./x.md", "docs\\x.md", "", "docs/x.md\\u0000y"]) {
    assert.equal(deriveRoundKind(bad, ["docs/a.md"], ev).status, "refused", `target ${JSON.stringify(bad)}`);
  }
  const r = deriveRoundKind("docs/a.md", ["../evil.md"], ev);
  assert.equal(r.status, "refused"); if (r.status === "refused") assert.equal(r.reason, "normalization-refused");
  assert.equal(normalizeContractPath("docs/../x.md"), null);
  assert.equal(normalizeContractPath("docs/x.md"), "docs/x.md");
  // NFC: decomposed spelling normalizes (validation), membership still by identity in ev
  const decomp = "docs/café.md"; const precomp = "docs/café.md";
  assert.equal(normalizeContractPath(decomp), precomp);
});

test("g31-derive: requiredStreak tiers", () => {
  assert.equal(requiredStreak(POLICY, null), 2);
  assert.equal(requiredStreak(POLICY, "prose-contract"), 3);
});

test("g31-kinds: closed set 38, fault kinds closed, disposition+fault registered", () => {
  assert.equal(RECORD_KIND_CLOSED_SET.length, 45);
  for (const k of ["auditor-manifest", "auditor-round-completion", "auditor-round-retry", "cycle-boundary", "convergence-verdict", "fence-engaged", "policy-revision", "round-abandoned", "finalization-wait-anchor", "channel-open", "quiesce-stall", "history-integrity-fault", "history-integrity-disposition"]) {
    assert.equal(isRecordKind(k), true, k);
  }
  assert.equal(isRecordKind("auditor-manifest "), false);
  assert.equal(HISTORY_FAULT_KIND_CLOSED_SET.length, 16);
  assert.equal(isHistoryFaultKind("policy-digest-mismatch"), true);
  assert.equal(isHistoryFaultKind("invented-kind"), false);
  assert.equal(isHistoryFaultKind(""), false);
  void ENVELOPE_SCHEMA;
});

test("g31-u1: symlink final (identical bytes) THROWS on publish — never followed; hardlink identical still publishes", () => {
  const h = harness();
  try {
    const { digestHex, bytes } = canonicalPolicyBytes(POLICY);
    mkdirSync(path.join(h.dir, "policies"), { recursive: true });
    const tgt = path.join(h.dir, "tgt.json"); writeFileSync(tgt, bytes);
    symlinkSync(tgt, path.join(h.dir, "policies", `${digestHex}.json`));
    assert.throws(() => pub(h, 1), /ELOOP|not a regular file|O_NOFOLLOW|symlink/i);
    assert.equal(h.records.length, 0, "no revision appended for symlinked store entry");
  } finally { h.cleanup(); }
  const h2 = harness();
  try {
    const { digestHex, bytes } = canonicalPolicyBytes(POLICY);
    mkdirSync(path.join(h2.dir, "policies"), { recursive: true });
    const real = path.join(h2.dir, "policies", "real.json"); writeFileSync(real, bytes);
    linkSync(real, path.join(h2.dir, "policies", `${digestHex}.json`));
    assert.equal(pub(h2, 1).status, "published", "hardlink to identical regular bytes is a regular file — content verifies");
  } finally { h2.cleanup(); }
});

test("g31-u1: resolve refuses symlinked blob as digest-mismatch (integrity), not missing-blob", () => {
  const h = harness();
  try {
    assert.equal(pub(h, 1).status, "published");
    const { digestHex, bytes } = canonicalPolicyBytes(POLICY);
    const blobPath = policyBlobPath(h.dir, digestHex);
    rmSync(blobPath);
    const tgt = path.join(h.dir, "elsewhere.json"); writeFileSync(tgt, bytes);
    symlinkSync(tgt, blobPath);
    const r = resolvePolicyAt(h.dir, h.records);
    assert.equal(r.status, "digest-mismatch", "symlink blob is integrity fault form, never silently resolved");
  } finally { h.cleanup(); }
});

test("g31-u2: non-integer/NaN atIndex + duplicate/regressed prefixes refuse (malformed history)", () => {
  const h = harness();
  try {
    assert.equal(pub(h, 2).status, "published");
    assert.equal(pub(h, 5).status, "published");
    assert.notEqual(resolvePolicyAt(h.dir, h.records, { atIndex: 1.5 }).status, "resolved");
    assert.notEqual(resolvePolicyAt(h.dir, h.records, { atIndex: NaN }).status, "resolved");
    assert.notEqual(resolvePolicyAt(h.dir, h.records, { atIndex: -1 }).status, "resolved");
    assert.equal(resolvePolicyAt(h.dir, h.records, { revision: 2.5 }).status, "missing-revision");
    const dup = [h.records[0]!, { ...h.records[1]!, revision: 2 }];
    assert.equal(resolvePolicyAt(h.dir, dup, { revision: 2 }).status, "digest-mismatch", "duplicate revision in prefix is malformed");
    const swapped = [h.records[1]!, h.records[0]!];
    assert.equal(resolvePolicyAt(h.dir, swapped).status, "digest-mismatch", "regressed sequence is malformed");
    // healthy prefixes still resolve
    assert.equal(resolvePolicyAt(h.dir, h.records).status, "resolved");
    assert.equal(resolvePolicyAt(h.dir, h.records, { atIndex: 1 }).status, "resolved");
  } finally { h.cleanup(); }
});

test("g31-u5: group-plan fault mint carries detectionAnchorId (§14.12.3 required field)", async () => {
  const { mintGroupPlanMismatchFault } = await import("../src/findings/intake.js");
  const f = mintGroupPlanMismatchFault({ id: mintUlid(), ts: 1, episodeId: "ep-1", planRecordId: "plan-1", recomputedDigest: "aa", reportedDigest: "aa" });
  assert.equal(f.detectionAnchorId, "plan-1");
  const f2 = mintGroupPlanMismatchFault({ id: mintUlid(), ts: 1, episodeId: "ep-1", planRecordId: "plan-1", recomputedDigest: null, reportedDigest: null, detectionAnchorId: "earlier-anchor" });
  assert.equal(f2.detectionAnchorId, "earlier-anchor");
});

test("g31-u4: closed policy shape — extra/circular keys refuse; hostile paths array refuses", () => {
  assert.equal(validateConvergencePolicy({ ...POLICY, evilExtra: 1 }).ok, false);
  const circ: Record<string, unknown> = { ...POLICY }; circ.self = circ;
  assert.equal(validateConvergencePolicy(circ).ok, false, "circular self-key is an extra key — refused, never silently dropped");
  const getterPaths = { ...POLICY, contractTextPaths: ["docs/a.md"] };
  const arr: unknown[] = ["docs/a.md"];
  Object.defineProperty(arr, "0", { enumerable: true, get: () => "docs/a.md" });
  assert.equal(validateConvergencePolicy({ ...getterPaths, contractTextPaths: arr }).ok, false, "accessor element refuses");
  assert.equal(validateConvergencePolicy(POLICY).ok, true, "healthy policy still validates");
});

test("g31-u6: hostile standing-revision door refuses as door-fault (never raw throw, never silent-empty)", () => {
  const h = harness();
  try {
    const throwing = { appendRevision: (r: PolicyRevisionRecord) => { h.records.push(r); }, existingRevisions: (): PolicyRevisionRecord[] => { throw new Error("log gone"); } };
    const r1 = publishPolicyRevision(throwing, h.dir, POLICY, { id: mintUlid(), ts: 1, episodeId: "ep-1", authority: "tty:x", revision: 1 });
    assert.equal(r1.status, "refused"); if (r1.status === "refused") assert.equal(r1.code, "door-fault");
    const nonArray = { appendRevision: (r: PolicyRevisionRecord) => { h.records.push(r); }, existingRevisions: () => 42 as unknown as PolicyRevisionRecord[] };
    const r2 = publishPolicyRevision(nonArray, h.dir, POLICY, { id: mintUlid(), ts: 1, episodeId: "ep-1", authority: "tty:x", revision: 1 });
    assert.equal(r2.status, "refused"); if (r2.status === "refused") assert.equal(r2.code, "door-fault");
    const nullElem = { appendRevision: (r: PolicyRevisionRecord) => { h.records.push(r); }, existingRevisions: () => [null] as unknown as PolicyRevisionRecord[] };
    const r3 = publishPolicyRevision(nullElem, h.dir, POLICY, { id: mintUlid(), ts: 1, episodeId: "ep-1", authority: "tty:x", revision: 1 });
    assert.equal(r3.status, "refused"); if (r3.status === "refused") assert.equal(r3.code, "door-fault");
    assert.equal(h.records.length, 0, "door-fault publishes nothing");
  } finally { h.cleanup(); }
});

test("g31-u3: hostile evidence (throwing getter/evidenceOf, padded/control identity) refuses, never throws", () => {
  const list = ["docs/c.md"];
  const good = (p: string): PathIdentityEvidence => p === "docs/c.md" ? EV("i1", D_CONTRACT) : EV("i9", D_CODE);
  assert.equal(deriveRoundKind("src/x.ts", list, good).status, "derived");
  const throwing = () => { throw new Error("fs boom"); };
  assert.equal(deriveRoundKind("src/x.ts", list, throwing as never).status, "refused");
  const getterEv = (p: string) => {
    const o: Record<string, unknown> = {};
    Object.defineProperty(o, "identity", { enumerable: true, get: () => { throw new Error("getter boom"); } });
    Object.defineProperty(o, "contentDigest", { value: p === "docs/c.md" ? D_CONTRACT : D_CODE });
    return o as unknown as PathIdentityEvidence;
  };
  assert.equal(deriveRoundKind("src/x.ts", list, getterEv).status, "refused");
  const padded = (p: string) => p === "docs/c.md" ? EV("i1", D_CONTRACT) : EV(" i9 ", D_CODE);
  assert.equal(deriveRoundKind("src/x.ts", list, padded).status, "refused", "padded identity refuses (no silent string miss)");
  const nulId = "i9" + String.fromCharCode(0) + "x";
  const nul = (p: string) => p === "docs/c.md" ? EV("i1", D_CONTRACT) : EV(nulId, D_CODE);
  assert.equal(deriveRoundKind("src/x.ts", list, nul).status, "refused");
});

test("g31-u7: episode binding (publish door + resolve) and 1MiB blob cap", () => {
  const h = harness();
  try {
    assert.equal(pub(h, 1).status, "published");
    const depsMixed = {
      appendRevision: (r: PolicyRevisionRecord) => { h.records.push(r); },
      existingRevisions: () => [{ ...h.records[0]!, revision: 1, episodeId: "ep-OTHER" }] as unknown as PolicyRevisionRecord[],
    };
    const rMixed = publishPolicyRevision(depsMixed, h.dir, POLICY, { id: mintUlid(), ts: 2, episodeId: "ep-1", authority: "tty:x", revision: 2 });
    assert.equal(rMixed.status, "refused"); if (rMixed.status === "refused") assert.equal(rMixed.code, "door-fault");
    const mixedList = [h.records[0]!, { ...h.records[0]!, id: mintUlid(), revision: 2, episodeId: "ep-OTHER" }];
    assert.equal(resolvePolicyAt(h.dir, mixedList, { episodeId: "ep-1" }).status, "digest-mismatch");
    assert.equal(resolvePolicyAt(h.dir, h.records, { episodeId: "ep-1" }).status, "resolved");
    assert.equal(resolvePolicyAt(h.dir, h.records, { episodeId: "ep-WRONG" }).status, "digest-mismatch");
    const big = Buffer.alloc(2 * 1024 * 1024, 0x61);
    const bigHex = createHash("sha256").update(big).digest("hex");
    writeFileSync(policyBlobPath(h.dir, bigHex), big);
    const bigRec: PolicyRevisionRecord = { schema: "tre-supervisor/1", id: mintUlid(), ts: 1, episodeId: "ep-1", kind: "policy-revision", revision: 9, digest: `sha256:${bigHex}`, policyRef: `policies/${bigHex}.json`, canonicalizer: "tre-canonical-json/1", authority: "tty:x" };
    assert.equal(resolvePolicyAt(h.dir, [bigRec]).status, "digest-mismatch", "over-cap blob refused");
  } finally { h.cleanup(); }
});

test("g31-sweep: boundary digest echo derives from resolved snapshot; getter-revision records refuse typed", () => {
  const h = harness();
  try {
    assert.equal(pub(h, 1).status, "published");
    const good = h.records[0]!;
    assert.equal(resolveBoundaryPolicy(h.dir, h.records, { revision: 1, digest: good.digest }).status, "resolved");
    assert.equal(resolveBoundaryPolicy(h.dir, h.records, { revision: 1, digest: "sha256:" + "0".repeat(64) }).status, "digest-mismatch");
    // record whose revision is an accessor: selection must refuse typed, getter never invoked
    let invoked = false;
    const hostileRec: Record<string, unknown> = { ...good };
    Object.defineProperty(hostileRec, "revision", { enumerable: true, get: () => { invoked = true; return 1; } });
    const r = resolvePolicyAt(h.dir, [hostileRec as unknown as PolicyRevisionRecord]);
    assert.notEqual(r.status, "resolved");
    assert.equal(invoked, false, "revision getter never invoked");
  } finally { h.cleanup(); }
});

test("g31-f3: store-dir symlink refuses on publish+resolve; hostile revisions array refuses typed", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "tre-g31f3-"));
  const ext = mkdtempSync(path.join(os.tmpdir(), "tre-g31f3ext-"));
  try {
    symlinkSync(ext, path.join(dir, "policies"));
    const recs: PolicyRevisionRecord[] = [];
    const deps = { appendRevision: (r: PolicyRevisionRecord) => { recs.push(r); }, existingRevisions: () => recs.slice() };
    assert.throws(() => publishPolicyRevision(deps, dir, POLICY, { id: mintUlid(), ts: 1, episodeId: "ep-1", authority: "tty:x", revision: 1 }), /symlink|integrity/);
    assert.equal(existsSync(path.join(ext, `${canonicalPolicyBytes(POLICY).digestHex}.json`)), false, "blob never escapes through symlinked store dir");
    assert.equal(recs.length, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); rmSync(ext, { recursive: true, force: true }); }
  const h = harness();
  try {
    assert.equal(pub(h, 1).status, "published");
    const hostile: unknown[] = [h.records[0]];
    Object.defineProperty(hostile, "0", { enumerable: true, get: () => h.records[0] });
    const r = resolvePolicyAt(h.dir, hostile as never);
    assert.notEqual(r.status, "resolved", "accessor element refuses typed (never raw throw)");
    assert.equal(resolvePolicyAt(h.dir, h.records).status, "resolved", "healthy array still resolves");
  } finally { h.cleanup(); }
});

test("g31-f2: carrier snapshot — changing getters cannot split validation from use", () => {
  const h = harness();
  try {
    let revReads = 0;
    const input: Record<string, unknown> = {};
    Object.defineProperty(input, "id", { value: mintUlid(), enumerable: true });
    Object.defineProperty(input, "ts", { value: 1, enumerable: true });
    Object.defineProperty(input, "episodeId", { value: "ep-1", enumerable: true });
    Object.defineProperty(input, "authority", { value: "tty:x", enumerable: true });
    Object.defineProperty(input, "revision", { enumerable: true, get: () => { revReads++; return revReads === 1 ? 1 : 99; } });
    const r = publishPolicyRevision(h.deps, h.dir, POLICY, input as never);
    // snapshot reads the accessor as non-data (undefined) -> invalid-policy refusal, getter never invoked by our read
    assert.equal(r.status, "refused");
    assert.equal(h.records.length, 0);
    // healthy plain input still publishes
    assert.equal(pub(h, 1).status, "published");
    // opts getter: atIndex accessor -> snapshot undefined -> latest (never a widened stale read); plain opts still prefix-scoped
    const opts: Record<string, unknown> = {};
    let oReads = 0;
    Object.defineProperty(opts, "atIndex", { enumerable: true, get: () => { oReads++; return oReads === 1 ? 0 : 1; } });
    const res = resolvePolicyAt(h.dir, h.records, opts as never);
    assert.equal(res.status, "resolved", "accessor opts snapshots to undefined (unbounded latest) — never throws");
    assert.equal(resolvePolicyAt(h.dir, h.records, { atIndex: 0 }).status, "none");
  } finally { h.cleanup(); }
});

test("g31-f1: each distinct path read once (time-varying evidence cannot mix observations)", () => {
  let calls = 0;
  const ev = (p: string): PathIdentityEvidence => {
    calls++;
    if (p === "docs/c.md") return calls === 1 ? EV("i1", D_CONTRACT) : EV("i1", D_CODE);
    return EV("iT", D_CODE);
  };
  const r = deriveRoundKind("docs/c.md", ["docs/c.md", "docs/c.md"], ev);
  assert.equal(calls, 1, "target+listed same path dedups to a single read");
  assert.deepEqual(r, { status: "derived", roundKind: "prose-contract" });
});
