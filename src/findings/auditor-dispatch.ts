/**
 * Step 4 — auditor dispatch + collection (§14.12.4 recs 1b/2/3):
 * spawn each manifest assignment's auditor session against the
 * SNAPSHOT bytes (delivery-exclusive — never the live path),
 * capture framed submissions through the receipt producer
 * (durable-before-ack), settle attempt-1 completions; on
 * incomplete, ONE retry (same cycle) then terminal.
 *
 * The spawner is injected (WorkerSpawner-equivalent structural
 * door): production wires AttemptRunner; tests wire fakes. The
 * auditor session receives ONLY the snapshot bytes (digest-bound);
 * a session returning bytes whose capture doesn't receipt framed
 * (transport class) leaves the attempt incomplete — absence of
 * findings is not evidence of cleanliness (§14.12.2 rule 1).
 *
 * Snapshot discipline: every carrier snapshotted own-data once;
 * hostile carriers refuse typed (never throw into the cycle).
 */
import { createHash } from "node:crypto";
import { mintUlid } from "./ulid.js";
import {
  captureSubmission, produceReceipt, type CapturedSubmission, type ReceiptOutcome,
} from "./receipts.js";
import type {
  AuditorManifestRecord, AuditorRoundCompletionRecord, AuditorRoundRetryRecord,
} from "./records.js";

function snapObj(v: unknown): Record<string, unknown> | null {
  if (v === null || v === undefined || typeof v !== "object") return null;
  try {
    const out: Record<string, unknown> = {};
    for (const k of Reflect.ownKeys(v as object)) {
      if (typeof k !== "string") return null;
      const d = Object.getOwnPropertyDescriptor(v as object, k);
      if (d === undefined || !d.enumerable || !("value" in d)) return null;
      out[k] = d.value;
    }
    return out;
  } catch { return null; }
}
function snapArr(v: unknown): unknown[] | null {
  try {
    if (!Array.isArray(v)) return null;
    const out: unknown[] = [];
    for (let i = 0; i < v.length; i++) {
      const d = Object.getOwnPropertyDescriptor(v, String(i));
      if (d === undefined || !d.enumerable || !("value" in d)) return null;
      out.push(d.value);
    }
    return out;
  } catch { return null; }
}
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

/** Injected auditor spawner: run one auditor session against the
 *  snapshot bytes; returns its raw submission bytes (framed JSONL
 *  lines are the caller's intake adjudication — here we only
 *  receipt them). Throwing = session failure (incomplete). */
export interface AuditorSpawner {
  runAuditor(args: {
    readonly assignmentId: string;
    readonly model: string;
    readonly endpoint: string;
    readonly snapshotBytes: Buffer;
    readonly targetDigest: string;
    readonly attempt: number;
  }): readonly Buffer[];
}

export interface AuditorDispatchDeps {
  readonly spawner: AuditorSpawner;
  /** receipt append door (S5) */
  readonly appendReceipt: (rec: import("./records.js").SubmissionReceiptRecord) => void;
  readonly existingFramed: () => readonly import("./records.js").SubmissionReceiptRecord[];
  readonly takenIds: () => ReadonlySet<string>;
  /** completion/retry append doors */
  readonly appendCompletion: (rec: AuditorRoundCompletionRecord) => void;
  readonly appendRetry: (rec: AuditorRoundRetryRecord) => void;
  readonly episodeRoot: string;
  readonly now?: () => number;
}

export interface AuditorDispatchResult {
  readonly completions: readonly AuditorRoundCompletionRecord[];
  readonly retries: readonly AuditorRoundRetryRecord[];
  readonly outcomes: readonly ReceiptOutcome[];
  /** submissionIds minted per assignment (source-assigned, stable) */
  readonly mintedSubmissionIds: Readonly<Record<string, readonly string[]>>;
}

function shaHex(b: Buffer): string { return createHash("sha256").update(b).digest("hex"); }

/** Submission id per (assignment, seq): source-assigned, stable
 *  across redelivery (deterministic — the same auditor session
 *  re-derives the same ids; dedup then fires in the producer). */
export function sourceSubmissionId(assignmentId: string, seq: number): string {
  return shaHex(Buffer.from(`submission:${assignmentId}:${seq}`, "utf8")).slice(0, 32);
}

/**
 * Dispatch every assignment of the manifest against the snapshot
 * bytes, receipting each submission, settling completions.
 * Attempt 1 incomplete (session throw / no framed submissions /
 * transport-only) => ONE retry in the same cycle; a second
 * incomplete is terminal (round unclean by rule 1 downstream).
 */
export function dispatchAuditors(
  manifestIn: AuditorManifestRecord,
  snapshotBytesIn: Buffer,
  depsIn: AuditorDispatchDeps,
): AuditorDispatchResult | { readonly refused: string } {
  const manifest = snapObj(manifestIn);
  const deps = snapObj(depsIn);
  if (manifest === null || deps === null) return { refused: "hostile-carrier: manifest/deps unreadable" };
  if (!Buffer.isBuffer(snapshotBytesIn)) return { refused: "snapshot bytes malformed" };
  const snapshotBytes = Buffer.from(snapshotBytesIn);
  const targetDigest = str(manifest.targetDigest);
  const manifestId = str(manifest.id);
  const episodeId = str(manifest.episodeId);
  const cycle = typeof manifest.cycle === "number" && Number.isSafeInteger(manifest.cycle) ? manifest.cycle : null;
  if (targetDigest === null || manifestId === null || episodeId === null || cycle === null) {
    return { refused: "manifest malformed (id/episodeId/cycle/targetDigest)" };
  }
  if (`sha256:${shaHex(snapshotBytes)}` !== targetDigest) {
    return { refused: "snapshot bytes do not hash to manifest targetDigest (delivery would differ)" };
  }
  const assignments = snapArr(manifest.assignments);
  if (assignments === null) return { refused: "assignments unreadable (hostile)" };
  const spawner = depsIn.spawner as AuditorSpawner;
  if (spawner === null || typeof spawner !== "object" || typeof spawner.runAuditor !== "function") {
    return { refused: "spawner door malformed" };
  }
  const now = typeof depsIn.now === "function" ? depsIn.now : () => Date.now();
  const completions: AuditorRoundCompletionRecord[] = [];
  const retries: AuditorRoundRetryRecord[] = [];
  const outcomes: ReceiptOutcome[] = [];
  const minted: Record<string, string[]> = {};

  const runAttempt = (assignment: Record<string, unknown>, attempt: number): { state: "completed" | "incomplete"; receiptIds: string[] } => {
    const assignmentId = String(assignment.assignmentId);
    let submissions: readonly Buffer[];
    try {
      submissions = spawner.runAuditor({
        assignmentId, model: String(assignment.model ?? ""), endpoint: String(assignment.endpoint ?? ""),
        snapshotBytes, targetDigest, attempt,
      });
    } catch {
      return { state: "incomplete", receiptIds: [] };
    }
    const subsArr = snapArr(submissions);
    if (subsArr === null) return { state: "incomplete", receiptIds: [] };
    const receiptIds: string[] = [];
    let framed = 0;
    for (let i = 0; i < subsArr.length; i++) {
      const bytes = subsArr[i];
      if (!Buffer.isBuffer(bytes)) continue;
      const sid = sourceSubmissionId(assignmentId, i);
      (minted[assignmentId] ??= []).push(sid);
      let capture: CapturedSubmission;
      try { capture = captureSubmission(bytes); } catch { continue; }
      let outcome: ReceiptOutcome;
      try {
        outcome = produceReceipt({
          appendReceipt: depsIn.appendReceipt,
          existingFramed: depsIn.existingFramed,
          takenIds: depsIn.takenIds,
        }, depsIn.episodeRoot, {
          episodeId, assignmentId, submissionId: capture.klass === "framed" ? sid : null,
          capture, now: now(),
        });
      } catch {
        return { state: "incomplete", receiptIds };
      }
      outcomes.push(outcome);
      if (outcome.status === "submission-conflict") return { state: "incomplete", receiptIds };
      receiptIds.push(outcome.receipt.id);
      if (outcome.status === "receipted") framed++;
    }
    // completed iff at least one framed submission receipted
    return { state: framed > 0 ? "completed" : "incomplete", receiptIds };
  };

  // Duplicate pre-check BEFORE any spawn (Audit 6): a duplicate
  // assignmentId refuses the whole dispatch with zero spawns —
  // the in-loop check below stays as belt-and-braces.
  {
    const preSeen = new Set<string>();
    for (const a0 of assignments) {
      const a = snapObj(a0);
      if (a === null || typeof a.assignmentId !== "string" || a.assignmentId === "") {
        return { refused: "assignment entry malformed" };
      }
      if (preSeen.has(a.assignmentId)) {
        return { refused: `duplicate assignmentId ${a.assignmentId} in manifest` };
      }
      preSeen.add(a.assignmentId);
    }
  }
  const seenAssignments = new Set<string>();
  for (const a0 of assignments) {
    const a = snapObj(a0);
    if (a === null || typeof a.assignmentId !== "string" || a.assignmentId === "") {
      return { refused: "assignment entry malformed" };
    }
    const assignmentId = a.assignmentId;
    // One dispatch per assignmentId, ever: a duplicate would mint a
    // second attempt-1 completion (rule-1 malformed downstream).
    if (seenAssignments.has(assignmentId)) {
      return { refused: `duplicate assignmentId ${assignmentId} in manifest` };
    }
    seenAssignments.add(assignmentId);
    const first = runAttempt(a, 1);
    if (first.state === "completed") {
      const rec: AuditorRoundCompletionRecord = {
        schema: "tre-supervisor/1", id: mintUlid(), ts: now(), episodeId,
        kind: "auditor-round-completion", cycle, manifestId, assignmentId, attempt: 1,
        state: "completed", targetDigest,
        submissionAccounting: { receiptIds: first.receiptIds, filed: [], refused: [] },
      };
      depsIn.appendCompletion(rec);
      completions.push(rec);
      continue;
    }
    // attempt 1 incomplete (recorded): ONE retry in the same cycle
    const rec1: AuditorRoundCompletionRecord = {
      schema: "tre-supervisor/1", id: mintUlid(), ts: now(), episodeId,
      kind: "auditor-round-completion", cycle, manifestId, assignmentId, attempt: 1,
      state: "incomplete", targetDigest,
      submissionAccounting: { receiptIds: first.receiptIds, filed: [], refused: [] },
    };
    depsIn.appendCompletion(rec1);
    completions.push(rec1);
    const retry: AuditorRoundRetryRecord = {
      schema: "tre-supervisor/1", id: mintUlid(), ts: now(), episodeId,
      kind: "auditor-round-retry", cycle, manifestId, assignmentId,
    };
    depsIn.appendRetry(retry);
    retries.push(retry);
    const second = runAttempt(a, 2);
    const rec2: AuditorRoundCompletionRecord = {
      schema: "tre-supervisor/1", id: mintUlid(), ts: now(), episodeId,
      kind: "auditor-round-completion", cycle, manifestId, assignmentId, attempt: 2,
      state: second.state, targetDigest,
      submissionAccounting: { receiptIds: second.receiptIds, filed: [], refused: [] },
    };
    depsIn.appendCompletion(rec2);
    completions.push(rec2);
  }
  return { completions, retries, outcomes, mintedSubmissionIds: minted };
}
