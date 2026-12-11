/**
 * G3-0 — supervisor submission-receipt lifecycle (§14.12.4 rec 1b).
 *
 * The receipt is the durable accounting anchor for every auditor
 * submission: raw bytes captured BEFORE parsing, blob published
 * content-addressed, receipt appended BEFORE any acknowledgement —
 * an ack with no durable receipt is a contract violation. Framed
 * submissions (source-assigned submissionId) dedup on
 * (assignmentId, submissionId) BEFORE a new receipt allocates;
 * conflicting bytes under one identity refuse `submission-conflict`
 * (needs-owner, original receipt+outcome preserved, never overwritten,
 * never silently preferred). Transport-class inputs (oversize /
 * non-UTF8 / read error) have NO submissionId, never dedup, and their
 * refusal rides the receipt itself (`transportError`) with no derived
 * filing. Exactly one outcome per receipt (filed XOR refused) is the
 * ledger invariant the G3-2 evaluator consumes.
 *
 * This module owns the PRODUCER side only (capture + blob + receipt +
 * dedup + conflict refusal + frozen-prefix ledger projection). The
 * intake adjudication doors (admitAuditorFinding etc.) CONSUME
 * receiptIds; outcome resolution (filed finding citing the receipt /
 * refusal citing it) is recorded by those doors, and the ledger
 * projection here joins receipts to outcomes by originRef.
 */
import { constants, fstatSync, lstatSync, readSync } from "node:fs";
import { createHash } from "node:crypto";
import { closeSync, fsyncSync, linkSync, mkdirSync, openSync, unlinkSync, writeSync } from "node:fs";
import path from "node:path";
import { mintUlid } from "./ulid.js";
import { isSha256Hex, type SubmissionReceiptRecord } from "./records.js";

/** Bounded raw capture for one submission (§14.12.4: 256 KiB). */
export const RECEIPT_CAPTURE_CAP_BYTES = 256 * 1024;

export type ReceiptClass = "framed" | "transport-oversize" | "transport-nonutf8" | "transport-read-error";

export interface CapturedSubmission {
  /** Exact received bytes (bounded capture for oversize). */
  readonly captured: Buffer;
  /** Total received byte count when known (streaming producers). */
  readonly receivedBytes: number;
  /** sha256 of the FULL received stream; null only on read error. */
  readonly fullBytesDigest: string | null;
  readonly klass: ReceiptClass;
}

/** Classify + bound a fully-buffered submission. Oversize keeps the
 *  first 256 KiB (truncated capture) + full-stream digest; invalid
 *  UTF-8 classifies transport-nonutf8 (no parse attempted downstream);
 *  read errors are constructed by captureSubmissionStream. */
export function captureSubmission(bytes: Buffer): CapturedSubmission {
  const fullDigest = createHash("sha256").update(bytes).digest("hex");
  if (bytes.length > RECEIPT_CAPTURE_CAP_BYTES) {
    return {
      captured: Buffer.from(bytes.subarray(0, RECEIPT_CAPTURE_CAP_BYTES)),
      receivedBytes: bytes.length,
      fullBytesDigest: fullDigest,
      klass: "transport-oversize",
    };
  }
  let utf8Ok = true;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    utf8Ok = false;
  }
  return {
    captured: Buffer.from(bytes),
    receivedBytes: bytes.length,
    fullBytesDigest: fullDigest,
    klass: utf8Ok ? "framed" : "transport-nonutf8",
  };
}

/** Stream capture with a hard bound: reads at most cap+1 bytes of
 *  payload (the +1 proves oversize), digests the FULL stream when it
 *  completes, and classifies read errors transport-read-error with
 *  whatever capture exists. Never buffers unbounded input. */
export async function captureSubmissionStream(
  chunks: AsyncIterable<Uint8Array>,
): Promise<CapturedSubmission> {
  const parts: Buffer[] = [];
  let capturedLen = 0;
  let received = 0;
  const hash = createHash("sha256");
  let readError = false;
  try {
    for await (const chunk of chunks) {
      // Chunk-type discipline (audit S5): only real Uint8Array views
      // (incl. Buffer) carry bytes; anything else (DataView, string,
      // plain object) is a stream fault — classifying it transport-
      // read-error beats silently capturing empty/garbage bytes.
      if (!(chunk instanceof Uint8Array)) { readError = true; break; }
      const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk.buffer as ArrayBuffer, chunk.byteOffset, chunk.byteLength);
      received += b.length;
      hash.update(b);
      if (capturedLen < RECEIPT_CAPTURE_CAP_BYTES) {
        const take = Math.min(b.length, RECEIPT_CAPTURE_CAP_BYTES - capturedLen);
        parts.push(Buffer.from(b.subarray(0, take)));
        capturedLen += take;
      }
    }
  } catch {
    readError = true;
  }
  const captured = Buffer.concat(parts, capturedLen);
  if (readError) {
    return { captured, receivedBytes: received, fullBytesDigest: null, klass: "transport-read-error" };
  }
  const fullBytesDigest = hash.digest("hex");
  if (received > RECEIPT_CAPTURE_CAP_BYTES) {
    return { captured, receivedBytes: received, fullBytesDigest, klass: "transport-oversize" };
  }
  let utf8Ok = true;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(captured);
  } catch {
    utf8Ok = false;
  }
  return {
    captured, receivedBytes: received, fullBytesDigest,
    klass: utf8Ok ? "framed" : "transport-nonutf8",
  };
}

export function submissionBlobPath(episodeDir: string, digestHex: string): string {
  if (!isSha256Hex(digestHex)) throw new Error(`submission blob digest is not 64-char lowercase hex: ${digestHex}`);
  return path.join(episodeDir, "submissions", `${digestHex}.json`);
}

// Durable append helpers (mirror intake spool discipline: temp+fsync+link, dir fsync).
let tmpSeq = 0;
// U1 audit fix (G3-1 U1 / receipts): content-addressed entries are read
// ONLY as O_NOFOLLOW regular files — a symlink (final or raced) is
// corruption/integrity-fault territory, never followed (contract
// snapshot-store rule generalized: non-regular entry is never
// followed, never overwritten). Hard links to identical bytes remain
// regular files and are accepted (inode content is what verifies).
function readRegularNoFollow(p: string): Buffer | null {
  let fd: number;
  try { fd = openSync(p, constants.O_RDONLY | constants.O_NOFOLLOW); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; }
  try {
    const info = fstatSync(fd);
    if (!info.isFile()) throw new Error(`content-addressed entry is not a regular file: ${p}`);
    const chunks: Buffer[] = []; const buf = Buffer.alloc(64 * 1024);
    for (;;) { const n = readSync(fd, buf, 0, buf.length, null); if (n <= 0) break; chunks.push(Buffer.from(buf.subarray(0, n))); }
    return Buffer.concat(chunks);
  } finally { closeSync(fd); }
}
// F3 store-dir guard (mirrors policy.ts ensureStoreDir).
function ensureStoreDir(episodeDir: string, sub: string): string {
  const dir = path.join(episodeDir, sub);
  let st: ReturnType<typeof lstatSync> | null = null;
  try { st = lstatSync(dir); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
  if (st !== null) {
    if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`store subdirectory ${sub} is ${st.isSymbolicLink() ? "a symlink" : "not a directory"} — integrity fault, never followed`);
    return dir;
  }
  mkdirSync(dir, { recursive: true });
  const st2 = lstatSync(dir);
  if (st2.isSymbolicLink() || !st2.isDirectory()) throw new Error(`store subdirectory ${sub} raced to a non-directory — integrity fault`);
  return dir;
}
function publishBlob(episodeDir: string, digestHex: string, bytes: Buffer): void {
  const dir = ensureStoreDir(episodeDir, "submissions");
  const finalPath = submissionBlobPath(episodeDir, digestHex);
  const existing = readRegularNoFollow(finalPath); // U1: symlink/non-regular THROWS (never followed)
  if (existing !== null) {
    if (!existing.equals(bytes)) {
      throw new Error(`submission blob ${digestHex} exists with divergent bytes — corruption, never overwritten`);
    }
    return; // idempotent reuse
  }
  const tmpPath = path.join(dir, `.tmp-${process.pid}-${++tmpSeq}-${digestHex.slice(0, 12)}`);
  const fd = openSync(tmpPath, "wx");
  try {
    let off = 0;
    while (off < bytes.length) {
      const n = writeSync(fd, bytes, off, bytes.length - off);
      if (n <= 0) throw new Error("submission blob write made zero progress");
      off += n;
    }
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    linkSync(tmpPath, finalPath);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    const raced = readRegularNoFollow(finalPath);
    if (raced === null) throw new Error(`submission blob ${digestHex} vanished mid-publish (concurrent removal)`);
    if (!raced.equals(bytes)) throw new Error(`submission blob ${digestHex} raced with divergent bytes`);
  }
  try { unlinkSync(tmpPath); } catch { /* best-effort */ }
  const dfd = openSync(dir, "r");
  try { fsyncSync(dfd); } finally { closeSync(dfd); }
}

export interface ReceiptProducerDeps {
  /** Durable receipt append (S5 append door). THROWING fails the
   *  receipt — no ack may follow a failed append. */
  appendReceipt(rec: SubmissionReceiptRecord): void;
  /** Existing framed receipts for dedup ((assignmentId, submissionId)). */
  existingFramed(): readonly SubmissionReceiptRecord[];
  /** Existing receipt ids (collision refusal for minted ids). */
  takenIds(): ReadonlySet<string>;
}

export type ReceiptOutcome =
  | { status: "receipted"; receipt: SubmissionReceiptRecord; deduped: boolean }
  | { status: "submission-conflict"; existing: SubmissionReceiptRecord }
  | { status: "transport-refused"; receipt: SubmissionReceiptRecord };

/**
 * The receipt producer (§14.12.4 rec 1b): blob durable FIRST, receipt
 * durable SECOND, ack (return) LAST — callers must not ack before
 * this returns. Framed submissions dedup before allocation;
 * conflicting redelivery refuses submission-conflict and preserves
 * the original receipt untouched. Transport class never dedups and
 * never carries a submissionId.
 */
export function produceReceipt(
  deps: ReceiptProducerDeps,
  episodeDir: string,
  args: {
    episodeId: string;
    assignmentId: string;
    submissionId: string | null;
    capture: CapturedSubmission;
    now: number;
  },
): ReceiptOutcome {
  const { capture } = args;
  // Re-derive transport classification from verifiable facts (audit
  // S3): a lying "framed" label on over-cap bytes or a null full
  // digest cannot receipt as framed — size/null-digest win.
  const declaredTransport = capture.klass !== "framed";
  const oversizeLie = capture.captured.length > RECEIPT_CAPTURE_CAP_BYTES;
  const nullDigestLie = capture.fullBytesDigest === null;
  const isTransport = declaredTransport || oversizeLie || (nullDigestLie && !declaredTransport);
  const effectiveKlass = isTransport
    ? (oversizeLie ? "transport-oversize" : declaredTransport ? capture.klass : "transport-read-error")
    : "framed";
  // Framed dedup/conflict check BEFORE any write.
  if (!isTransport) {
    if (args.submissionId === null || args.submissionId.trim() === "") {
      throw new Error("framed submission requires a non-empty submissionId");
    }
    for (const prior of deps.existingFramed()) {
      if (prior.assignmentId === args.assignmentId && prior.submissionId === args.submissionId) {
        // Identical bytes (same full digest) => existing receipt, deduped.
        // Divergent bytes => submission-conflict, needs-owner (never overwrite).
        if (prior.fullBytesDigest !== null && capture.fullBytesDigest === prior.fullBytesDigest) {
          return { status: "receipted", receipt: prior, deduped: true };
        }
        return { status: "submission-conflict", existing: prior };
      }
    }
  }
  // Durable blob first (captured bytes; oversize stores the truncated
  // capture under ITS digest — sourceBytesRef names the stored blob).
  const blobDigest = createHash("sha256").update(capture.captured).digest("hex");
  publishBlob(episodeDir, blobDigest, capture.captured);
  const taken = new Set<string>([...deps.takenIds(), ...deps.existingFramed().map((r) => r.id)]);
  let id = "";
  do { id = mintUlid(); } while (taken.has(id));
  const receipt: SubmissionReceiptRecord = {
    schema: "tre-supervisor/1",
    id,
    ts: args.now,
    episodeId: args.episodeId,
    kind: "submission-receipt",
    assignmentId: args.assignmentId,
    submissionId: isTransport ? null : args.submissionId,
    sourceBytesRef: `submissions/${blobDigest}.json`,
    transportError: isTransport
      ? effectiveKlass === "transport-oversize" ? "oversize"
        : effectiveKlass === "transport-nonutf8" ? "non-utf8" : "read-error"
      : null,
    capturedBytes: capture.captured.length,
    fullBytesDigest: capture.fullBytesDigest,
  };
  deps.appendReceipt(receipt);
  return isTransport
    ? { status: "transport-refused", receipt }
    : { status: "receipted", receipt, deduped: false };
}

/* ============================ frozen-prefix ledger ============================ */

export interface ReceiptLedgerEntry {
  readonly receiptId: string;
  readonly assignmentId: string;
  readonly submissionId: string | null;
  readonly transportError: string | null;
  /** filed finding id citing this receipt via originRef, if any. */
  readonly filedFindingId: string | null;
  /** refusal record id citing this receipt, if any. */
  readonly refusedBy: string | null;
}

export interface ReceiptLedger {
  readonly byAssignment: ReadonlyMap<string, readonly ReceiptLedgerEntry[]>;
  /** Receipts with NO outcome yet (filed XOR refused both absent) —
   *  the boundary's unaccounted set (completeness rule 1). */
  readonly unaccounted: readonly string[];
  /** Framed receipts whose submissionId appears more than once
   *  (ledger corruption — dedup invariant violated). */
  readonly duplicateSubmissionIds: readonly string[];
}

/**
 * Project the receipt ledger at a cutoff (records before the boundary
 * position). Outcomes join by originRef: filed findings cite
 * {origin:"intake", receiptId}; refusals cite the receipt via their
 * record fields (refusedActId lineage is the intake door's; here a
 * refusal record naming the receiptId in `receiptId`/`sourceBytesRef`
 * position counts — the projection is deliberately structural:
 * any record carrying `receiptId` equal to a receipt id resolves it,
 * first outcome wins, conflicts surface as duplicate outcomes in
 * `unaccounted` divergence reporting by the caller).
 */
export function buildReceiptLedger(
  records: readonly { kind?: unknown; id?: unknown; assignmentId?: unknown; submissionId?: unknown; transportError?: unknown; originRef?: unknown; receiptId?: unknown }[],
): ReceiptLedger {
  const byAssignment = new Map<string, ReceiptLedgerEntry[]>();
  const entries = new Map<string, { entry: ReceiptLedgerEntry; outcome: string | null }>();
  const subSeen = new Map<string, number>();
  for (const r0 of records) {
    let r: typeof r0;
    try { r = r0; if (r === null || typeof r !== "object") continue; void r.kind; } catch { continue; }
    if (r.kind === "submission-receipt" && typeof r.id === "string") {
      const assignmentId = typeof r.assignmentId === "string" ? r.assignmentId : "";
      const submissionId = typeof r.submissionId === "string" ? r.submissionId : null;
      if (submissionId !== null) {
        const key = `${assignmentId}\u0000${submissionId}`;
        subSeen.set(key, (subSeen.get(key) ?? 0) + 1);
      }
      const entry: ReceiptLedgerEntry = {
        receiptId: r.id,
        assignmentId,
        submissionId,
        transportError: typeof r.transportError === "string" ? r.transportError : null,
        filedFindingId: null,
        refusedBy: null,
      };
      const slot = { entry, outcome: null as string | null };
      entries.set(r.id, slot);
      const list = byAssignment.get(assignmentId) ?? [];
      list.push(entry);
      byAssignment.set(assignmentId, list);
    }
  }
  for (const r0 of records) {
    let r: typeof r0;
    try { r = r0; if (r === null || typeof r !== "object") continue; void r.kind; void r.originRef; void r.receiptId; } catch { continue; }
    const oref = r.originRef as { origin?: unknown; receiptId?: unknown } | null | undefined;
    const receiptId = typeof oref?.receiptId === "string" ? oref.receiptId
      : typeof r.receiptId === "string" ? r.receiptId : null;
    if (receiptId === null) continue;
    const slot = entries.get(receiptId);
    if (slot === undefined || slot.outcome !== null) continue;
    if (typeof oref?.origin === "string" && oref.origin === "intake" && r.kind === "audit-finding" && typeof r.id === "string") {
      slot.entry = { ...slot.entry, filedFindingId: r.id };
      slot.outcome = "filed";
    } else if (r.kind === "audit-filing-intake-refusal" || r.kind === "audit-filing-deferral-refusal") {
      slot.entry = { ...slot.entry, refusedBy: typeof r.id === "string" ? r.id : receiptId };
      slot.outcome = "refused";
    }
  }
  for (const [assignmentId, list] of byAssignment) {
    byAssignment.set(assignmentId, list.map((e) => entries.get(e.receiptId)?.entry ?? e));
  }
  const unaccounted: string[] = [];
  for (const [rid, slot] of entries) {
    // Transport receipts resolve ON the receipt itself (refused).
    if (slot.entry.transportError !== null) continue;
    if (slot.outcome === null) unaccounted.push(rid);
  }
  const duplicateSubmissionIds = [...subSeen.entries()].filter(([, n]) => n > 1).map(([k]) => k.split("\u0000")[1] as string);
  return { byAssignment, unaccounted, duplicateSubmissionIds };
}
