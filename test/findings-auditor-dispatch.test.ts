/**
 * Step 4 — auditor dispatch + collection: sessions run against
 * snapshot bytes (digest-bound), submissions receipt framed,
 * attempt-1 incomplete => exactly one retry, second incomplete
 * terminal; transport-only sessions never complete.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { dispatchAuditors, type AuditorSpawner } from "../src/findings/auditor-dispatch.js";
import { S5Log } from "../src/findings/s5log.js";
import type { AuditorManifestRecord, AuditorRoundCompletionRecord, AuditorRoundRetryRecord, SubmissionReceiptRecord } from "../src/findings/records.js";

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const SNAP = Buffer.from("code-v1\n");
const manifest = (): AuditorManifestRecord => ({
  schema: "tre-supervisor/1", id: "mani-1", ts: 1, episodeId: "ep", kind: "auditor-manifest",
  cycle: 4, targetDigest: "sha256:" + sha(SNAP.toString()), targetPath: "src/code.ts", roundKind: null,
  assignments: [
    { assignmentId: "A1", model: "m1", endpoint: "e1", sessionIdRef: "s1" },
    { assignmentId: "A2", model: "m2", endpoint: "e2", sessionIdRef: "s2" },
  ],
  closed: true,
} as AuditorManifestRecord);

function harness(spawner: AuditorSpawner) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "tre-ad-"));
  const log = new S5Log<SubmissionReceiptRecord | AuditorRoundCompletionRecord | AuditorRoundRetryRecord>({ path: path.join(dir, "findings.jsonl") });
  return {
    dir, log,
    deps: {
      spawner,
      appendReceipt: (r: SubmissionReceiptRecord) => { log.append(r as never); },
      existingFramed: () => (log.replay().records.filter((r) => r.kind === "submission-receipt") as never),
      takenIds: () => new Set((log.replay().records.filter((r) => r.kind === "submission-receipt").map((r) => r.id))),
      appendCompletion: (r: AuditorRoundCompletionRecord) => { log.append(r); },
      appendRetry: (r: AuditorRoundRetryRecord) => { log.append(r); },
      episodeRoot: dir,
      now: () => 4242,
    },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

test("dispatch: both auditors framed-complete on attempt 1 (receipts durable, completions completed)", () => {
  const seen: string[] = [];
  const h = harness({
    runAuditor: (a) => {
      seen.push(`${a.assignmentId}:${a.snapshotBytes.toString().trim()}:${a.targetDigest.slice(0, 12)}`);
      return [Buffer.from(JSON.stringify({ assignmentId: a.assignmentId, claim: "checked" }) + "\n")];
    },
  });
  try {
    const r = dispatchAuditors(manifest(), SNAP, h.deps);
    assert.ok(!("refused" in r), JSON.stringify(r));
    if ("refused" in r) return;
    assert.equal(r.completions.length, 2);
    assert.ok(r.completions.every((c) => c.state === "completed" && c.attempt === 1));
    assert.equal(r.retries.length, 0);
    assert.deepEqual(seen, [`A1:code-v1:sha256:${sha("code-v1\n").slice(0, 5)}`, `A2:code-v1:sha256:${sha("code-v1\n").slice(0, 5)}`]);
    const receipts = h.log.replay().records.filter((x) => x.kind === "submission-receipt");
    assert.equal(receipts.length, 2);
  } finally { h.cleanup(); }
});

test("dispatch: attempt-1 session failure retries once in-cycle; second failure is terminal incomplete", () => {
  let calls = 0;
  const h = harness({
    runAuditor: (a) => {
      calls++;
      if (a.assignmentId === "A2") throw new Error("auditor down");
      if (a.attempt === 1) return []; // A1 attempt1: no submissions => incomplete
      return [Buffer.from('{"ok":true}\n')];
    },
  });
  try {
    const r = dispatchAuditors(manifest(), SNAP, h.deps);
    assert.ok(!("refused" in r));
    if ("refused" in r) return;
    const a1 = r.completions.filter((c) => c.assignmentId === "A1");
    assert.equal(a1.length, 2);
    assert.equal(a1[0]!.state, "incomplete");
    assert.equal(a1[1]!.state, "completed");
    assert.equal(a1[1]!.attempt, 2);
    const a2 = r.completions.filter((c) => c.assignmentId === "A2");
    assert.equal(a2.length, 2);
    assert.ok(a2.every((c) => c.state === "incomplete"));
    assert.equal(r.retries.length, 2, "one retry per failed assignment, never more");
  } finally { h.cleanup(); }
});

test("dispatch: snapshot mismatch refuses before any spawn; transport-only submissions never complete", () => {
  let spawned = 0;
  const h = harness({ runAuditor: () => { spawned++; return [Buffer.from("x")]; } });
  try {
    const r = dispatchAuditors(manifest(), Buffer.from("tampered\n"), h.deps);
    assert.ok("refused" in r);
    assert.equal(spawned, 0, "no auditor runs against mismatched bytes");
  } finally { h.cleanup(); }
  const h2 = harness({ runAuditor: () => [Buffer.alloc(300 * 1024, 0x61)] }); // oversize => transport
  try {
    const r2 = dispatchAuditors(manifest(), SNAP, h2.deps);
    assert.ok(!("refused" in r2));
    if ("refused" in r2) return;
    assert.ok(r2.completions.every((c) => c.state === "incomplete"), "transport-only receipts never complete an attempt");
  } finally { h2.cleanup(); }
});

test("dispatch-audit: duplicate assignmentIds refuse (never two attempt-1 completions for one assignment)", () => {
  const h = harness({ runAuditor: () => [Buffer.from('{"ok":1}\n')] });
  try {
    const m = manifest();
    (m as unknown as Record<string, unknown>).assignments = [m.assignments[0], m.assignments[0]];
    const r = dispatchAuditors(m, SNAP, h.deps);
    assert.ok("refused" in r);
    if ("refused" in r) assert.match(r.refused, /duplicate assignmentId/);
  } finally { h.cleanup(); }
});
