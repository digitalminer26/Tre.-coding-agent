/**
 * G1 step 2 — finding intake (`intake.ts`), per
 * docs/audits/g1-implementation-mapping.md row `intake.ts`:
 * entry-mode validation (NDR-a), id mint (fresh conforming ULID,
 * collision-refused, R7), claimDigest / findingRef artifact, scopeRefs
 * carry (opaque — G5 path validation DEFERRED; G1 validates
 * `string[]` shape only), the CONFIRMED-BYTES SPOOL admission
 * producer/consumer (§14.10.3: intake NEVER reads the live draft path
 * — it reads `drafts/sha256-<draftSha256>`, re-hashes, and a missing
 * or divergent spool is `owner-filing-draft-drift`, TERMINAL for the
 * act with an empty effect set, cleared only by a
 * `filing-drift-resolution` owner-act op), claim equality (NDR-c:
 * NFC-normalized decoded JSON string-value equality), closed-
 * vocabulary enforcement (NDR-t(1): an unknown enum value makes the
 * record invalid — the line is REFUSED and surfaced, never silently
 * dropped — and NDR-t(2): `surface:"spec"` × `route:"code-fix"` is
 * invalid), and the G2-gate stub refusal path with its journal
 * (MAJOR-7 fold: the stub is an injected interface
 * `normGate(record) => pass | fail(code)`; a `code-fix` record
 * failing the gate is refused at intake, the refusal-code is
 * JOURNALED as an S5 decision-log record naming the refused line's
 * content hash, the line NEVER becomes an `audit-finding`, and a
 * corrected resubmission is a NEW record next cycle; fail-closed — a
 * gate that ERRORS is a refusal with the error journaled).
 *
 * Refusal-record construction follows §14.10.3 (NDR-d/e): every
 * permanent refusal binds the intake-validation prefix
 * (`intakePrefixEndId` / `intakePrefixSha256` — the id + running
 * digest of the LAST record of the prefix intake read, the refusal
 * record's own predecessor), carries the NDR-f check class, and
 * embeds `adjudicatedDraftBytes` (≤16 KiB, re-digesting to the act's
 * `draftSha256`) for the draft-derivative and MIXED classes.
 *
 * HEADER↔PAYLOAD COMPARISONS ARE EXACTLY TWO (v28 R5-C20-4):
 * `claim` (byte-equal after NFC, NDR-c) and `cureActRef` (null=null
 * or identical id). `cycle` has NO header source (act payload only)
 * and is never compared (v9 R4-C3-1).
 *
 * PAYLOAD-SHAPE FAILURE IS NOT A REFUSAL (g1s2-c1 MAJOR-1, NDR-f):
 * `checkClassOfRefusalCode("malformed-input")` is `draft-derivative`,
 * so a `malformed-input` record with null `adjudicatedDraftBytes` is
 * SELF-CONTRADICTORY (NDR-g: such a record is itself malformed). A
 * malformed `audit-filing` ACT PAYLOAD fails the act's op-schema
 * precondition BEFORE adjudication exists to produce bytes: it throws
 * the typed `MalformedOwnerActError` (the act must never have been
 * appended; act-append-side payload validation is the `faults.ts`
 * (step 5) surface) and NOTHING is recorded.
 *
 * I/O FAULTS ARE NOT DRIFT (g1s2-c1 MAJOR-3, §14.10.3: transient
 * failures are retried, never terminalized): `readSpool` reports
 * `absent` ONLY on ENOENT; every other read error (EPERM, ENOTDIR,
 * EIO…) throws `SpoolIoError` — a permission fault must never be
 * terminalized into an irrevocable drift refusal of the act.
 *
 * BYTES-PRESERVING TRANSPORT (g1s2-c1 MAJOR-2): `adjudicatedDraftBytes`
 * is a UTF-8 string wire field, so the PRODUCER refuses a non-UTF-8
 * draft AT INPUT (spoolDraft) and the CONSUMER embeds only after a
 * lossless round-trip check; a digest-valid spool whose bytes are not
 * losslessly embeddable is storage INTEGRITY territory
 * (`IntegrityFaultError`, thrown loudly — never a refusal carrying
 * lossy bytes).
 *
 * DURABILITY (g1s2-c1 MAJOR-9, `spool-a-write-fsync-order`): every
 * newly created durable object (spool entry, findingRef artifact,
 * gate-refusal journal) is fsynced AND its DIRECTORY ENTRY is
 * established through the containing directory before the dependent
 * ack — file fsync alone proves content survives, not the NAME.
 *
 * RUNNING-DIGEST ALGORITHM (implementation pin, v35 wire fold +
 * g1s2-c1 MAJOR-8): the schema pins the binding's SEMANTICS (id +
 * running digest of the last record of the prefix; no record ever
 * contains its own digest, NDR-i/R5-C10-1) but not the byte recipe;
 * this module defines it once and every consumer (adjudicate.ts,
 * recovery.ts) imports it from here so a single definition governs.
 * The digest folds the log's WRITER-CANONICAL LINE BYTES exactly as
 * the s5log writer emits them (`JSON.stringify(record)` per line,
 * s5log.ts:137) — supplied by the CALLER as `prefixLines`, NEVER a
 * re-serialization of parsed records (a reparsed object's property
 * order is not guaranteed to equal the durable line; the binding is
 * the digest of the prefix AS READ):
 *   D(-1) = sha256("tre-prefix-chain/1\n")
 *   D(i)  = sha256( D(i-1) bytes || "\n" || line_i )   per durable line.
 */
import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  fstatSync,
  ftruncateSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeSync,
} from "node:fs";
import path from "node:path";
import { mintUlid } from "./ulid.js";
export { mintUlid };
import {
  isFindingReproSatisfied,
  isRouteSurfaceValid,
  isSha256Hex,
  isUlid,
  entryModeOf,
  ROUTE_CLOSED_SET,
  SURFACE_CLOSED_SET,
  SEVERITY_CLOSED_SET,
  VERDICT_BASIS_CLOSED_SET,
  REPRO_KIND_CLOSED_SET,
  checkClassOfRefusalCode,
  type AuditFinding,
  type AuditFilingIntakeRefusal,
  type AuditFilingPayload,
  type FilingRefusalCode,
  type FindingEntryMode,
  isOwnerActOp,
  validateOriginRefShape,
  type OwnerAct,
  type RefusalCheckClass,
  type Repro,
  type Route,
  type Severity,
  type Surface,
  type VerdictBasis,
  type Origin,
  type OriginRef,
  type AffectedNorm,
  deferralRefusalClassOf,
  derivedFindingIdFor,
  type AuditFilingDeferralRefusal,
  type DeferredFilingPayload,
} from "./records.js";
import { validateScopeRefs } from "../partition/scope.js";
import { validateActiveTailCitation, resolveChain, type DeferralChainEntry } from "../partition/deferral.js";

/* ================= constants ================= */

/** Draft header magic, line 1 (§14.10.3 v7 R4-C1-4). */
export const DRAFT_MAGIC = "tre://audit-filing-draft/1";

/** 16 KiB cap on the confirmed/spooled artifact (§14.10.3: the CLI
 * refuses an over-cap draft AT INPUT — nothing is written). */
export const DRAFT_CAP_BYTES = 16 * 1024;

/** `claim` bound (§14.10.1): ≤2000 chars, single line. */
export const CLAIM_MAX_CHARS = 2000;

/* ================= NDR-c — claim equality ================= */

/**
 * NDR-c: claim equality is NFC-normalized DECODED JSON string-value
 * equality (v10 R5-C4-3) — the SAME normalization stage the
 * canonicalizer applies, run on BOTH operands before comparison.
 * Byte equality (the superseded v9 reading) is DEAD: byte-different,
 * NFC-equal pairs are EQUAL here (regression-pinned by `ndr-c-nfc-equality`).
 */
export function claimEqual(a: string, b: string): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false;
  return a.normalize("NFC") === b.normalize("NFC");
}

/* ================= prefix running digest (NDR-d/e/i binding) ======== */

/** Running digest of the EMPTY prefix (the chain origin). */
export function prefixDigestInitial(): string {
  return createHash("sha256").update("tre-prefix-chain/1\n", "utf8").digest("hex");
}

/** Fold one canonical JSONL line into the running digest. */
export function prefixDigestStep(prev: string, canonicalLine: string): string {
  const h = createHash("sha256");
  h.update(Buffer.from(prev, "hex"));
  h.update("\n", "utf8");
  h.update(canonicalLine, "utf8");
  return h.digest("hex");
}

/** The `{intakePrefixEndId, intakePrefixSha256}` binding pair over a
 * record-terminated prefix (the records intake READ — the refusal's
 * own predecessors). An EMPTY prefix binds `endId:""` and the chain
 * origin digest; both are stable and replay-re-checkable.
 *
 * g1s2-c1 MAJOR-8: the digest folds the WRITER-CANONICAL LINE BYTES
 * (s5log emits one `JSON.stringify(record)` per line), supplied here
 * as `prefixLines` — NEVER re-serialized from parsed records inside
 * this function. A reparsed object's property enumeration order is
 * not guaranteed to reproduce the durable line (a decoder may
 * reorder keys; an upstream writer may have written non-canonical
 * whitespace), so re-folding parsed objects can produce a digest the
 * log itself will never reproduce. `endId` comes from the LAST LINE:
 * it is parsed ONLY for the id field; a malformed final line yields
 * `endId:""` (the digest still folds the raw bytes as read). */
export function prefixBinding(prefixLines: readonly string[]): {
  intakePrefixEndId: string;
  intakePrefixSha256: string;
} {
  let d = prefixDigestInitial();
  for (const line of prefixLines) d = prefixDigestStep(d, line);
  let endId = "";
  const lastLine = prefixLines[prefixLines.length - 1];
  if (lastLine !== undefined) {
    try {
      const rec: unknown = JSON.parse(lastLine);
      if (rec !== null && typeof rec === "object" &&
          typeof (rec as { id?: unknown }).id === "string") {
        endId = (rec as { id: string }).id;
      }
    } catch {
      /* malformed tail line: endId stays "" — digest folded raw bytes */
    }
  }
  return { intakePrefixEndId: endId, intakePrefixSha256: d };
}

/* ================= NDR-a — id mint & entry mode ==================== */

/**
 * NDR-a / R7 id mint: a FRESH conforming ULID, COLLISION-REFUSED
 * against the ids already standing in the log. A collision throws —
 * it is never silently re-minted by the primitive; the caller retries
 * with a genuinely fresh instance. `taken` is the existing id set.
 */
export function mintFindingId(taken: ReadonlySet<string>, mint: () => string = mintUlid): string {
  const id = mint();
  if (!isUlid(id)) {
    throw new Error(`mintUlid produced a non-conforming id (${id}) — implementation fault`);
  }
  if (taken.has(id)) {
    throw new Error(`id collision refused: ${id} already stands in the log (R7)`);
  }
  return id;
}

/** The actor classing intake (NDR-a: supervisor-derived mode is a
 * SUPERVISOR privilege; an auditor caller can never mint one, and an
 * auditor never originates the owner line). */
export type IntakeActor = "supervisor" | "auditor-endpoint" | "owner-cli";

/**
 * NDR-a entry-mode validation at the intake boundary: the nullability
 * triple must map to exactly one mode via `entryModeOf` AND the actor
 * must be allowed to produce it — supervisor-derived REQUIRES the
 * supervisor actor; only the supervisor appends anything, so the two
 * endpoint-facing actors may produce ONLY their own mode (auditor-
 * intake for an auditor endpoint; owner-act input arrives through a
 * confirmed owner act, never as a claimed mode).
 * Returns the mode, or null (refused).
 */
export function validateEntryMode(
  actor: IntakeActor,
  f: Pick<AuditFinding, "origin" | "originRef" | "ownerActRef">,
): FindingEntryMode | null {
  const mode = entryModeOf(f);
  if (mode === null) return null;
  if (mode === "supervisor-derived" && actor !== "supervisor") return null;
  if (actor === "auditor-endpoint" && mode !== "auditor-intake") return null;
  // g1s2-c1 MINOR-1: the owner-cli actor may produce ONLY owner-act
  // mode (an owner CLI cannot present an auditor-intake or
  // supervisor-derived triple).
  if (actor === "owner-cli" && mode !== "owner-act") return null;
  return mode;
}

/* ================= NDR-t — closed vocabulary ======================= */

/** A vocabulary failure: the offending field + the offending value
 * (surfaced verbatim — NDR-t(1): refuse AND surface, never drop). */
export interface VocabFailure {
  field: string;
  value: unknown;
  closedSet: readonly string[];
}

function inSet<T extends string>(set: readonly T[], v: unknown): v is T {
  return typeof v === "string" && (set as readonly string[]).includes(v);
}

/**
 * NDR-t(1)/(2) closed-vocabulary enforcement over the draft header's
 * classified fields: an unknown enum value makes the record INVALID —
 * the caller refuses the line and surfaces the failure (it is NEVER
 * silently dropped, never coerced). Also carries the NDR-t(2)
 * route×surface rule: `surface:"spec"` with `route:"code-fix"` is
 * invalid (`isRouteSurfaceValid`, records.ts).
 * Returns the failure list (empty = every value in its closed set).
 */
export function vocabValidate(h: Record<string, unknown>): VocabFailure[] {
  const fails: VocabFailure[] = [];
  const check = (field: string, set: readonly string[], required = true) => {
    const v = h[field];
    if (v === undefined && !required) return;
    if (!inSet(set, v)) fails.push({ field, value: v, closedSet: set });
  };
  check("route", ROUTE_CLOSED_SET);
  check("surface", SURFACE_CLOSED_SET);
  check("severity", SEVERITY_CLOSED_SET);
  check("verdictBasis", VERDICT_BASIS_CLOSED_SET);
  const repro = h["repro"];
  if (repro === null || typeof repro !== "object") {
    fails.push({ field: "repro", value: repro, closedSet: ["<object>"] });
  } else {
    const kind = (repro as Record<string, unknown>)["kind"];
    if (!inSet(REPRO_KIND_CLOSED_SET, kind)) {
      fails.push({ field: "repro.kind", value: kind, closedSet: REPRO_KIND_CLOSED_SET });
    }
  }
  // NDR-t(2): route×surface pairing (only fires when both enums are valid).
  if (inSet(ROUTE_CLOSED_SET, h["route"]) && inSet(SURFACE_CLOSED_SET, h["surface"])) {
    if (!isRouteSurfaceValid(h["route"] as Route, h["surface"] as Surface)) {
      fails.push({
        field: "route×surface",
        value: `${h["surface"]}×${h["route"]}`,
        closedSet: ["surface:'spec' requires route != 'code-fix'"],
      });
    }
  }
  return fails;
}

/* ================= spool admission (producer + consumer) =========== */

/** Content-addressed spool path for a draft digest (§14.10.3:
 * `drafts/sha256-<draftSha256>` under the episode dir). */
export function spoolPath(episodeDir: string, draftSha256: string): string {
  if (!isSha256Hex(draftSha256)) {
    throw new IntakeInputError(`draftSha256 is not 64-char lowercase hex: ${String(draftSha256)}`);
  }
  return path.join(episodeDir, "drafts", `sha256-${draftSha256}`);
}

/** Input-class refusal (over-cap draft, malformed digest arg): the
 * CLI refuses BEFORE writing anything. */
export class IntakeInputError extends Error {}

/** A malformed `audit-filing` ACT PAYLOAD (g1s2-c1 MAJOR-1, NDR-f):
 * `malformed-input` is a DRAFT-DERIVATIVE code — its refusal record
 * must embed bytes re-digesting to the act's `draftSha256` — but a
 * payload-shape failure precedes any byte reading, so NO conforming
 * refusal is constructible. The act must never have been appended:
 * the typed error propagates (act-append-side payload validation is
 * the `faults.ts` step-5 surface); NOTHING is recorded. */
export class MalformedOwnerActError extends Error {}

/** An `audit-filing` act whose envelope `episodeId` differs from the
 * episode adjudicating it (g1s3-c5): the act belongs to a foreign
 * episode's log and must never be adjudicated (or have its refusal
 * appended) here. Thrown BEFORE any effect — the act must never have
 * been routed to this episode (the caller's routing/queue is the
 * surface that mis-routed it; nothing is recorded). */
export class ForeignActEpisodeError extends Error {}

/** A spool READ failure that is NOT absence (g1s2-c1 MAJOR-3,
 * §14.10.3: transient/permission I/O failures are RETRIED, never
 * terminalized into an irrevocable drift refusal). */
export class SpoolIoError extends Error {}

/** Digest-valid spool bytes that CANNOT be losslessly transported as
 * the `adjudicatedDraftBytes` UTF-8 wire string (g1s2-c1 MAJOR-2):
 * storage integrity territory — thrown loudly, never a refusal
 * carrying lossy bytes. */
export class IntegrityFaultError extends Error {}

/** CLOSED-OP contract violation at the FILING-INTAKE boundary
 * (closed-set fold c17 — the intake residual named by audit cycles
 * c15/c16): an `owner-act` record inside a prefix CLAIMED validated
 * upstream carries an `op` outside `OWNER_ACT_OPS_CLOSED_SET`
 * (exact match — a non-string op, case or whitespace variant is
 * OUTSIDE). Same posture as `RecoveryPrefixContractError` at the
 * restart boundary: the prefix-contract claim was false, which is
 * an IMPLEMENTATION fault — thrown loudly, NEVER laundered into an
 * ordinary filing refusal (the draft under adjudication may be
 * perfectly valid; the corruption is in the caller's history view)
 * and never into `invalid-evidence` at the re-derivation sites. */
export class IntakePrefixContractError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IntakePrefixContractError";
  }
}

/** closed-set fold c17: THE filing-intake choke point for the owner-act
 * op vocabulary — the intake-side sibling of
 * `cure.ts#validateCurePrefixOpVocabulary` (c15) and
 * `recovery.ts#scanCureGatePrefix` (c15). An `owner-act` in a prefix
 * CLAIMED validated upstream whose `op` falls outside
 * `OWNER_ACT_OPS_CLOSED_SET` (exact match — non-string, case or
 * whitespace variants are OUTSIDE, never coerced) makes the WHOLE
 * prefix malformed: throw, never skip the record (an unnameable op
 * may still resolve cure identity or collide with an act id), never
 * launder into a filing refusal. Called at the TOP of
 * `filingStageLadder` — the single source every filing-consumer
 * passes through (live intake, recovery pinned/gate re-derivations) —
 * so the check outranks every stage, including the byte cap and the
 * transient parse channel. Exported for direct use by any other
 * consumer that answers FROM a claimed-validated prefix. */
export function showOperand(v: unknown): string {
  // c17-c (audit F2 LOW): message construction is TOTAL — a junk op
  // that JSON.stringify cannot serialize (bigint, or an object with a
  // throwing/null-prototype toString) must still produce the typed
  // IntakePrefixContractError, never a TypeError from the formatter.
  // fold c22 (audit c22-prep): exported — the cure-boundary gate
  // shares the one total formatter (cure.ts:373 used raw
  // JSON.stringify/String and swapped the typed refusal for a
  // TypeError on a bigint operand).
  try {
    const s = JSON.stringify(v);
    return s !== undefined ? s : String(v);
  } catch {
    return `<unprintable:${typeof v}>`;
  }
}

export function validateIntakePrefixOpVocabulary(prefix: readonly unknown[]): void {
  prefix.forEach((rec, position) => {
    // fold c22-c (audit c22 F1 class, shared posture): a primitive
    // element is skipped as before (non-object entries are another
    // consumer's schema problem), and for an OBJECT element the
    // kind/op READ is part of the decision — an in-memory record
    // whose read throws is as unnameable as an out-of-set op and
    // fails closed with the typed contract error (JSON-parsed views
    // cannot carry accessor properties; this totals the direct
    // object-array callers).
    if (rec === null || typeof rec !== "object") return;
    const r = rec as { kind?: unknown; id?: unknown; op?: unknown };
    // fold c22-c (audit c22 F1 class; corrected by audit c23): the
    // kind/op READ is part of the decision — a record whose read
    // throws fails closed with the typed contract error. `id` is NOT
    // part of the decision: a valid-op record passes even when its
    // id read throws; id renders ONLY on the refusal path, defended.
    let kind: unknown;
    let op: unknown;
    try {
      kind = r.kind;
      op = r.op;
    } catch {
      throw new IntakePrefixContractError(
        `prefix record at position ${position} throws on kind/op field access — unnameable, the prefix is malformed for filing intake (closed-set fold c22)`,
      );
    }
    if (kind === "owner-act" && !isOwnerActOp(op)) {
      let idPrinted: string;
      try {
        idPrinted = showOperand(r.id);
      } catch {
        idPrinted = "<unprintable:read-throws>";
      }
      throw new IntakePrefixContractError(
        `owner-act at prefix position ${position} (id ${idPrinted}) carries op ${showOperand(op)} outside OWNER_ACT_OPS_CLOSED_SET — the prefix is malformed for filing intake (closed-set fold c17)`,
      );
    }
  });
}

/**
 * g1s2-c1 MAJOR-9 (`spool-a-write-fsync-order`): establish
 * DIRECTORY-ENTRY durability for a freshly created object — fsync
 * the containing directory so the NAME survives a crash (a file
 * fsync alone proves content survived, not that the directory entry
 * is durable). Best-effort per platform: directories cannot be
 * opened for fsync on some systems (e.g. Windows) — the failure is
 * swallowed ONLY there; on POSIX the fsync is real.
 */
export function syncDirEntry(dirPath: string): void {
  let dirFd: number;
  try {
    dirFd = openSync(dirPath, "r");
  } catch (e) {
    // A PLATFORM refusal to open a directory for fsync (Windows, some
    // network mounts) is the documented best-effort floor; a real I/O
    // fault on a directory that opened fine moments ago (EIO, ENOSPC)
    // is durability territory and rides the SAME retryable channel as
    // every other spool/journal I/O error (SpoolIoError). Swallowing
    // both alike let a genuine disk error silently pass the MAJOR-9
    // durability claim (g1s5-c1 audit finding 3).
    if (isDirFsyncPlatformRefusal(e)) return;
    throw new SpoolIoError(`syncDirEntry: cannot open "${dirPath}" for directory fsync: ${describeIoError(e)}`);
  }
  // g6-F2 (audit cycle 1) / g7-F3 (terra cycle 1): a close fault is
  // tracked SEPARATELY from the fsync outcome. The g6 shape let a
  // PLATFORM-REFUSED fsync (primary swallowed as "best effort") plus a
  // THROWING close fall into closeChecked, whose returned compound was
  // then re-classified as the platform refusal — the close fault
  // escaped nowheres and the durability step died silently. A close
  // fault is NEVER a platform refusal: even when the fsync itself was
  // legitimately refused, a fault releasing the descriptor is a real
  // I/O condition and must throw.
  let primary: unknown = null;
  let hadErr = false;
  let closeFault: unknown = null;
  let hadCloseFault = false; // MINOR-6: boolean sentinel — a seam close
  // throwing the literal `null` (or `undefined`) is STILL a fault; the
  // old `closeFault !== null` test returned SUCCESS for it (empirically
  // reproduced, g1s6-c2 audit).
  try {
    seamFsync(dirFd);
  } catch (e) {
    primary = e;
    hadErr = true;
  } finally {
    try {
      seamClose(dirFd);
    } catch (ce) {
      closeFault = ce;
      hadCloseFault = true;
    }
  }
  if (hadCloseFault) {
    // The close fault is the primary here: it is the error the caller
    // MUST see. The (possibly refused) fsync error rides along as the
    // cause chain when one exists.
    if (hadErr) {
      const wrapped = spoolIoWrapping(
        primary,
        `syncDirEntry: directory fsync of "${dirPath}" was refused AND the descriptor close faulted: ${describeIoError(closeFault)}; primary: `,
      );
      throw wrapped;
    }
    throw new SpoolIoError(`syncDirEntry: descriptor close fault while syncing "${dirPath}": ${describeIoError(closeFault)}`);
  }
  if (!hadErr) return;
  if (isDirFsyncPlatformRefusal(primary)) return;
  // g7-F4 (terra cycle 1): the wrapped SpoolIoError must RETAIN the
  // primary fsync error on its `cause` chain (spoolIoWrapping), not
  // flatten it into the message alone.
  throw spoolIoWrapping(
    primary,
    `syncDirEntry: directory fsync of "${dirPath}" failed: `,
  );
}

/** g7-F2 (terra cycle 1): create `dirPath` recursively AND establish
 * durability of EVERY name component on the path — up to and
 * including the filesystem root. The g6 shape (mkdir recursive + the
 * target + exactly ONE parent) left grandparent-and-above names
 * undurable when one recursive call created 2+ levels: an ack could
 * lose the episode dir's own name in ITS parent. The g6-F1 doctrine
 * ("an existing directory is visible, not durable") forbids trusting
 * any pre-existing ancestor either — so the sync walk climbs to the
 * root, where the chain terminates by definition (the root has no
 * name to lose). g7-F6 (terra cycle 1): the raw mkdirSync fault is
 * wrapped onto the retryable SpoolIoError channel — a broken-path or
 * disk fault here is an I/O condition, never a raw errno escape. */
function syncPathChain(dirPath: string): void {
  let d = path.resolve(dirPath);
  for (;;) {
    syncDirEntry(d);
    const parent = path.dirname(d);
    if (parent === d) break; // reached the filesystem root
    d = parent;
  }
}

/** g7-F6 (terra cycle 1): create `dirPath` recursively with the raw
 * mkdir fault wrapped onto the retryable SpoolIoError channel — a
 * broken-path or disk fault is an I/O condition, never a raw errno
 * escape. NAME durability is established by the caller's
 * `syncPathChain` BEFORE the ack (every write site walks the full
 * chain after the bytes land): a pre-write chain sync would be
 * redundant — the crash-atomicity question is answered at the ack
 * point, and every ack now walks the chain. */
function mkdirEnsured(dirPath: string): void {
  try {
    mkdirSync(dirPath, { recursive: true });
  } catch (e) {
    throw spoolIoWrapping(
      e,
      `mkdirEnsured: recursive mkdir of "${dirPath}" failed: `,
    );
  }
}

/** g6-F2 (audit cycle 1) / g7-F5 (terra cycle 1): close a descriptor
 * WITHOUT letting a close fault escape raw or clobber the primary
 * in-flight error (see `closeChecked` below).
 */
/** g7-F5: attach `secondary` as the cause of the DEEPEST error in
 * `primary`'s cause chain (never overwriting an existing link —
 * MINOR-4: a non-Error or cyclic tail slot ALREADY holds a value, and
 * assigning there would DESTROY forensic evidence, so an occupied
 * slot refuses: return false and let the caller's compound path
 * retain BOTH errors). Returns true on a clean attach, false if ANY
 * link in the chain refused the write (a frozen cause / occupied slot). */
function attachDeepestCause(primary: object, secondary: unknown): boolean {
  let node: { cause?: unknown } = primary as { cause?: unknown };
  // Walk to the deepest error that has no cause yet. Depth is bounded
  // by a cycle guard: a hand-built cyclic chain must not spin forever.
  const seen = new Set<unknown>([node]);
  for (;;) {
    if (node.cause === undefined || node.cause === null) {
      break; // this node is the deepest — attach here
    }
    const next: unknown = node.cause;
    if (!(next instanceof Error) || seen.has(next)) {
      // non-Error tail or cycle: the slot is OCCUPIED — attaching here
      // would overwrite it (MINOR-4: evidence destruction, not a
      // silent attach point). Refuse; the compound path keeps both.
      return false;
    }
    seen.add(next);
    node = next as { cause?: unknown };
  }
  try {
    const d = Object.getOwnPropertyDescriptor(node, "cause");
    if (d && (d.get || !d.writable || !d.configurable)) return false;
    node.cause = secondary;
    // VERIFY the attach stuck: a Proxy or exotic object can accept the
    // assignment silently yet not retain it.
    return node.cause === secondary;
  } catch {
    return false;
  }
}

/** g6-F2 / g7-F5 (terra cycle 1): close a descriptor WITHOUT letting a
 * close fault escape raw or clobber the primary in-flight error:
 *  - primary in flight + throwing close -> close fault appended to the
 *    DEEPEST cause of the chain (g6 blind `cause =` CLOBBERED an
 *    existing cause); a frozen chain -> a compound SpoolIoError
 *    retaining BOTH errors is thrown — nothing is dropped;
 *  - clean path + throwing close -> wrapped in SpoolIoError;
 *  - a silent close is UNACCEPTABLE for durability fds.
 */
function closeChecked(fd: number, primary: unknown, hadPrimaryError: boolean): unknown {
  try {
    seamClose(fd);
    return primary;
  } catch (ce) {
    if (hadPrimaryError) {
      // g7-F5: append to the deepest cause — a fresh primary gets the
      // close fault as its cause; a primary that already carries a
      // cause chain gets it appended at the END of the chain.
      if (primary !== null && typeof primary === "object" && attachDeepestCause(primary, ce)) {
        return primary;
      }
      // Frozen (or non-object) primary: the close fault cannot ride
      // its chain — throw a compound that retains BOTH errors. The
      // compound's cause is the primary; the close fault is in the
      // message AND is this error's own `closeCause` own-property so
      // programmatic access survives.
      const compound = new SpoolIoError(
        `descriptor close fault AFTER primary durability failure (compound — primary retained as cause): ${describeIoError(ce)} | primary: ${describeIoError(primary)}`,
      );
      try {
        (compound as { cause?: unknown }).cause = primary;
      } catch {
        /* a frozen compound — the primary is retained in the message */
      }
      // MINOR-4: the close fault is a FIRST-CLASS own property (not
      // just message text) so programmatic access survives even when
      // the primary could not attach anywhere on the chain.
      try {
        Object.defineProperty(compound, "closeCause", {
          value: ce,
          enumerable: false,
          writable: false,
          configurable: false,
        });
      } catch {
        /* a frozen compound object — the close fault survives in the message */
      }
      throw compound;
    }
    throw new SpoolIoError(`descriptor close fault after completed write path: ${describeIoError(ce)}`);
  }
}

/** g6-F2 (audit cycle 1): the outer wrap sites (write/fsync failure →
 * retryable SpoolIoError) must not DROP the primary fault — the wrapped
 * error carries it as `cause` so the full fault chain survives to the
 * retry/replay layer. */
function spoolIoWrapping(primary: unknown, prefix: string): SpoolIoError {
  const e = new SpoolIoError(`${prefix}${describeIoError(primary)}`);
  try {
    (e as { cause?: unknown }).cause = primary;
  } catch {
    /* frozen error object — nothing else can retain the primary */
  }
  return e;
}

/** Durability syscall seam (g6-F6, audit cycle 1): tests observe the
 * REAL fs calls this module makes (proving a durability step ran) and
 * inject faults at call sites a portable real fault cannot produce
 * (short write of a healthy fd, fsync of an openable file, close of a
 * healthy fd). Returns the restore function. Production code calls
 * with NO argument and the seam is a pass-through no-op. */
type FsSyscallPatch = {
  writeSync?: typeof writeSync;
  fsyncSync?: typeof fsyncSync;
  closeSync?: typeof closeSync;
};
let seamWrite: typeof writeSync = writeSync;
let seamFsync: typeof fsyncSync = fsyncSync;
let seamClose: typeof closeSync = closeSync;
export function __setFsSeam(patch: Partial<FsSyscallPatch>): () => void {
  const prev = { w: seamWrite, f: seamFsync, c: seamClose };
  seamWrite = patch.writeSync ?? writeSync;
  seamFsync = patch.fsyncSync ?? fsyncSync;
  seamClose = patch.closeSync ?? closeSync;
  return () => {
    seamWrite = prev.w;
    seamFsync = prev.f;
    seamClose = prev.c;
  };
}

/** g6-F3 (audit cycle 1): `writeSync` may return SHORT (a synchronous
 * write is allowed to write fewer bytes than requested without
 * throwing); a single call + fsync would then make only a PREFIX
 * durable under a success return. Loop until every byte is written —
 * the only correct durable-write primitive on this stack. */
function writeFully(fd: number, data: Buffer | string): void {
  const buf = typeof data === "string" ? Buffer.from(data, "utf8") : data;
  let offset = 0;
  while (offset < buf.length) {
    const written = seamWrite(fd, buf, offset);
    if (written <= 0) {
      throw new SpoolIoError(`writeSync made no progress at offset ${offset} of ${buf.length} bytes — never acked`);
    }
    offset += written;
  }
}

/** errno set of PLATFORM "this filesystem/OS cannot fsync a directory"
 * refusals — ONLY these are swallowed by syncDirEntry. (EACCES/EBADF
 * would be an implementation bug, EIO/ENOSPC a real fault — both
 * rethrown.) g1s5-c1: an error WITHOUT an errno code is no longer
 * swallowed — Node fs errors always carry `code`, so a codeless error
 * is an unknown fault, and the durability path fails closed toward
 * rethrow (same doctrine as MAJOR-3's "absent ONLY on ENOENT").
 * EPERM stays in the set: it is what Windows returns for opening a
 * directory (the documented cross-platform floor). */
function isDirFsyncPlatformRefusal(e: unknown): boolean {
  const code = (e as NodeJS.ErrnoException | null)?.code;
  // g1s5-c4 (C4-F1): ENOTDIR LEFT the set — from openSync(path,"r") it
  // means a path component is a regular file (the directory ISN'T
  // THERE), a broken-path fault, never "this platform cannot fsync a
  // directory". Swallowing it let syncDirEntry pass MAJOR-9 silently
  // on a corrupt layout. EISDIR stays: it is what a platform may
  // return from fsync() itself on a directory handle.
  return code === "EINVAL" || code === "ENOTSUP" || code === "ENOSYS" || code === "EPERM" || code === "EISDIR";
}

function describeIoError(e: unknown): string {
  const code = (e as NodeJS.ErrnoException | null)?.code;
  const msg = e instanceof Error ? e.message : String(e);
  return code ? `${code}: ${msg}` : msg;
}

/** g7-F6 (terra cycle 1): a readback fault on a JUST-WRITTEN durable
 * object is an operational I/O fault — it rides the retryable
 * SpoolIoError channel, never a raw errno escaping the intake (the
 * digest equality check itself stays a plain comparison at the call
 * site; only the READ is wrapped). */
function readbackBytes(filePath: string, what: string): Buffer {
  try {
    return readFileSync(filePath);
  } catch (e) {
    throw spoolIoWrapping(e, `${what}: readback of "${filePath}" failed: `);
  }
}

/** Recursive JSON-value equality (g1s6 audit F2): objects compare by
 * key SET and per-key value (insertion order irrelevant — JSON.parse
 * preserves line order but a reparsed record must agree regardless),
 * arrays by length and element order, scalars by ===, NaN never
 * equal, undefined key === missing key is NOT assumed: a key present
 * on one side with undefined is only equal if the other side lacks
 * it AND parses to undefined — JSON never emits undefined values, so
 * this stays inside the JSON domain. */
function deepEqualJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((x, i) => deepEqualJson(x, b[i]));
  }
  if (a !== null && b !== null && typeof a === "object") {
    const ao = a as Record<string, unknown>;
    const bo = b as Record<string, unknown>;
    const ak = Object.keys(ao);
    const bk = Object.keys(bo);
    if (ak.length !== bk.length || !ak.every((k) => Object.prototype.hasOwnProperty.call(bo, k))) return false;
    return ak.every((k) => deepEqualJson(ao[k], bo[k]));
  }
  return false;
}

/**
 * PRODUCER (CLI side, §14.10.3): write the confirmed bytes to the
 * content-addressed spool and FSYNC BEFORE the act append (step (i)
 * of the two-step commit; a crash before (ii) leaves an inert orphan
 * spool object — no act exists to refuse, resolve, or owe). An
 * over-cap draft is refused AT INPUT (nothing written). An existing
 * entry must be byte-identical (content-addressing: an entry either
 * IS this byte-string or is corrupt — never silently replaced).
 *
 * BYTES-PRESERVING TRANSPORT (g1s2-c1 MAJOR-2): `adjudicatedDraftBytes`
 * is a UTF-8 STRING wire field, so a draft that is not valid UTF-8
 * can never produce a conforming draft-derivative refusal — the
 * PRODUCER refuses it AT INPUT like the over-cap case (nothing
 * written; no act may reference non-transportable bytes).
 */
export function spoolDraft(episodeDir: string, bytes: Buffer): string {
  if (bytes.length > DRAFT_CAP_BYTES) {
    throw new IntakeInputError(
      `draft is ${bytes.length} bytes > the ${DRAFT_CAP_BYTES}-byte cap — refused at input`,
    );
  }
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new IntakeInputError(
      "draft bytes are not valid UTF-8 — the adjudicated-bytes wire transport is lossless-UTF-8 only; refused at input (nothing written)",
    );
  }
  const sha = createHash("sha256").update(bytes).digest("hex");
  const p = spoolPath(episodeDir, sha);
  const dirPath = path.dirname(p);
  // g6-F1 (audit cycle 1): the `dirWasNew` existsSync VISIBILITY test
  // is GONE — "the directory already exists" proves nothing about its
  // name being DURABLE in the parent (a concurrent writer, or an
  // earlier crashed call, may have created it unsynced; existsSync
  // sees visible-but-undurable entries). The parent sync is now
  // UNCONDITIONAL on every ack path — an extra fsync of an
  // already-durable directory is harmless; the visibility assumption
  // was not.
  // g7-F2 (terra cycle 1): the g6 shape (mkdir recursive + target +
  // exactly ONE parent) left grandparent-and-above names undurable
  // when one recursive mkdir created 2+ levels (the episode dir's own
  // name in ITS parent could be lost after an ack). mkdirEnsured
  // creates the path (wrapped fault); the FULL chain is synced at the
  // ack point below (g7-F2) — before any ack, no ack, no claim.
  mkdirEnsured(dirPath);
  // g1s5-c2 (C2-F2): no existsSync-then-wx TOCTOU — "wx" IS the race
  // primitive (O_EXCL fails iff a concurrent writer won).
  // ATOMIC-PUBLISH fix (2026-11 flake, race probe g1s6-c2 MAJOR-2): the
  // old shape created the FINAL path with wx and wrote into it, so a
  // losing racer's EEXIST re-read could observe the winner's entry
  // PARTIALLY written — the byte compare then honestly reported
  // "DIVERGENT bytes" for an entry that was simply mid-write (a false
  // integrity fault under parallel load). New shape: write+fsync a
  // unique temp entry, then link(2) it onto the final path — link is
  // atomic and the final path NEVER exists with partial content (it
  // appears only after the bytes are fully written AND fsynced).
  // EEXIST on link means a COMPLETE entry stands: re-read and compare
  // (byte-identical → dedup reuse; divergent → genuine integrity
  // fault, content addressing says two shas cannot share bytes).
  const tmpName = `.tmp-${process.pid}-${(spoolDraftSeq += 1)}-${sha.slice(0, 12)}`;
  const tmpPath = path.join(dirPath, tmpName);
  let fd: number;
  try {
    fd = openSync(tmpPath, "wx");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") {
      // Pathological temp collision (recycled pid + counter rollover):
      // an input-level I/O condition, never a silent overwrite.
      throw spoolIoWrapping(e, `spoolDraft: temp entry ${tmpName} already exists: `);
    }
    throw e;
  }
  let wPrimary: unknown = null;
  let wHadErr = false;
  try {
    writeFully(fd, bytes); // g6-F3: short writes looped, never acked short
    seamFsync(fd); // durable BEFORE the act append (and before publish)
  } catch (e) {
    wPrimary = e;
    wHadErr = true;
  } finally {
    wPrimary = closeChecked(fd, wPrimary, wHadErr); // g6-F2
  }
  if (wHadErr) {
    try { unlinkSync(tmpPath); } catch { /* best effort: the temp is ours */ }
    if (wPrimary instanceof SpoolIoError) throw wPrimary;
    throw spoolIoWrapping(
      wPrimary,
      `spoolDraft: write/fsync of the new entry failed — never acked undurable: `,
    );
  }
  // Atomic publish. EEXIST → a complete entry already stands (only a
  // link of a fully-written inode can have created it): drop our temp
  // and take the dedup-reuse path below.
  try {
    linkSync(tmpPath, p);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") {
      try { unlinkSync(tmpPath); } catch { /* best effort */ }
      throw spoolIoWrapping(e, `spoolDraft: atomic publish of ${path.basename(p)} failed: `);
    }
    try { unlinkSync(tmpPath); } catch { /* best effort */ }
    // g1s6 (audit F1): every reuse-path I/O rides the retryable
    // SpoolIoError channel (MAJOR-3 doctrine) — a fault here is an
    // I/O condition, never a raw fs error escaping the intake.
    let prior: Buffer;
    try {
      prior = readFileSync(p);
    } catch (e2) {
      throw spoolIoWrapping(
        e2,
        `spoolDraft: existing entry ${path.basename(p)} could not be read for dedup comparison: `,
      );
    }
    if (!prior.equals(bytes)) {
      throw new IntakeInputError(
        `spool entry ${path.basename(p)} already stands with DIVERGENT bytes — integrity fault, never replaced`,
      );
    }
    // g1s6 (audit F1): byte-equality is NOT durability. The prior
    // write may be CRASH-PENDING (created but never fsynced) — acking
    // it here would let the act append proceed while the entry may
    // not survive. Establish durability for the reused entry too:
    // re-open and fsync the FILE, then the directory entry, before
    // returning. (Concurrent duplicate acks are idempotent — two
    // fsyncs of the same completed bytes are harmless.)
    let rfd: number;
    try {
      rfd = openSync(p, "r");
    } catch (e2) {
      throw spoolIoWrapping(
        e2,
        `spoolDraft: reused entry ${path.basename(p)} vanished/faulted before durability could be established: `,
      );
    }
    let rPrimary: unknown = null;
    let rHadErr = false;
    try {
      seamFsync(rfd);
    } catch (e2) {
      rPrimary = e2;
      rHadErr = true;
    } finally {
      // g6-F2 (audit cycle 1): the close rides the checked path — a
      // throwing close never escapes raw and never MASKS the fsync
      // fault (it is attached to it as `cause` instead).
      rPrimary = closeChecked(rfd, rPrimary, rHadErr);
    }
    if (rHadErr) {
      if (rPrimary instanceof SpoolIoError) throw rPrimary;
      throw spoolIoWrapping(
        rPrimary,
        `spoolDraft: reused entry ${path.basename(p)} could not be fsynced — never acked undurable: `,
      );
    }
    // g7-F2 (terra cycle 1): reuse re-establishes durability of the
    // file (above) AND the full name chain — the pre-existing dirs
    // are VISIBLE, not durable (g6-F1 doctrine), so the walk climbs
    // to the root rather than stopping at one parent.
    syncPathChain(dirPath);
    return sha; // verified existing entry reused (content-addressing dedup)
  }
  // MAJOR-9: the NAME must survive too — directory-entry durability
  // before ack. g7-F2: the FULL chain (not just dir + one parent) —
  // every name component up to the root is synced before this ack
  // returns, so no acknowledged name can die in the crash window.
  syncPathChain(dirPath);
  try {
    unlinkSync(tmpPath); // published: our temp name is retired (inode lives on as p)
  } catch { /* best effort: a leaked .tmp-* entry is inert (hidden, content-named) */ }
  return sha;
}

/** Monotonic per-process counter keeping temp entry names unique
 *  across concurrent spoolDraft calls in one process (pid covers
 *  across processes). */
let spoolDraftSeq = 0;

/** Spool read outcome (consumer side). `absent` and `mismatch` both
 * route to the drift refusal; the consumer NEVER reads the live
 * draft path (the live path is untrusted mutable state). */
export type SpoolRead =
  | { state: "ok"; bytes: Buffer }
  | { state: "absent" }
  | { state: "mismatch"; observedSha256: string };

/** CONSUMER (intake side): read the spool at the content-addressed
 * path and RE-HASH it against the act's `draftSha256`.
 *
 * g1s2-c1 MAJOR-3 (§14.10.3 "transient failures are retried, never
 * terminalized"): `absent` is reported ONLY on ENOENT — the path
 * genuinely not existing. EVERY other read failure (EPERM, ENOTDIR,
 * EIO, EISDIR…) throws `SpoolIoError`: a permission fault or a
 * transient I/O error must never be terminalized into an irrevocable
 * drift refusal of the act. */
export function readSpool(episodeDir: string, draftSha256: string): SpoolRead {
  // g1s5-c3 (C3-F1): validate OUTSIDE the io-catch — spoolPath's
  // IntakeInputError (bad digest) must escape on the INPUT channel,
  // never be laundered into a retryable SpoolIoError.
  const p = spoolPath(episodeDir, draftSha256);
  let raw: Buffer;
  try {
    raw = readFileSync(p);
  } catch (e) {
    if ((e as { code?: string }).code === "ENOENT") return { state: "absent" };
    throw new SpoolIoError(
      `spool read failed with a non-absence error (${(e as Error).message}) — retryable, never a drift refusal`,
    );
  }
  const observed = createHash("sha256").update(raw).digest("hex");
  if (observed !== draftSha256) return { state: "mismatch", observedSha256: observed };
  return { state: "ok", bytes: raw };
}

/* ================= draft parsing =================================== */

/** Parsed draft artifact (§14.10.3 v7 R4-C1-4: line 1 = magic;
 * line 2 = ONE single-line JSON header object; free prose below). */
export interface ParsedDraft {
  header: Record<string, unknown>;
  prose: string;
}

export function parseDraft(bytes: Buffer): ParsedDraft {
  // g1s2-c1 MAJOR-2: fatal UTF-8 decoding INSIDE the input-error
  // boundary — non-UTF-8 bytes are malformed INPUT (IntakeInputError),
  // never a raw TypeError escaping the adjudication's handled path
  // (the producer refuses such drafts at spoolDraft; reaching here
  // with them is still an input fault, never a crash class).
  let text: string;
  try {
    // g1s5-c1 C1-F2: `ignoreBOM: true` keeps a leading U+FEFF in the
    // decoded text (the WHATWG default silently STRIPS it), so a
    // BOM-prefixed draft fails the magic check below — the draft
    // contract is byte-exact from line 1, and a silently-stripped BOM
    // would accept bytes the sha256 re-hash already covered under a
    // text the parser never actually validated.
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch (e) {
    throw new IntakeInputError(`draft bytes are not valid UTF-8: ${(e as Error).message}`);
  }
  const firstBreak = text.indexOf("\n");
  const magic = firstBreak === -1 ? text : text.slice(0, firstBreak);
  if (magic !== DRAFT_MAGIC) {
    throw new IntakeInputError(`draft line 1 is not the magic '${DRAFT_MAGIC}'`);
  }
  const rest = firstBreak === -1 ? "" : text.slice(firstBreak + 1);
  const secondBreak = rest.indexOf("\n");
  const headerLine = secondBreak === -1 ? rest : rest.slice(0, secondBreak);
  if (headerLine.trim() === "") {
    throw new IntakeInputError("draft header (line 2) is missing or empty");
  }
  let header: unknown;
  try {
    header = JSON.parse(headerLine);
  } catch (e) {
    throw new IntakeInputError(`draft header is not valid JSON: ${(e as Error).message}`);
  }
  if (header === null || typeof header !== "object" || Array.isArray(header)) {
    throw new IntakeInputError("draft header is not a single JSON object");
  }
  return { header: header as Record<string, unknown>, prose: secondBreak === -1 ? "" : rest.slice(secondBreak + 1) };
}

/* ================= filing adjudication (owner-act path) ============ */

/** Prefix record shape needed for lineage resolution. */
export interface PrefixFindingRecord {
  kind: "audit-finding";
  id: string;
  severity: Severity;
  route: Route;
  correctionOf: string | null;
  claim: string;
}
export type PrefixRecord =
  | PrefixFindingRecord
  | { kind: "owner-act"; id: string; op: string }
  | { kind: "audit-finding-update"; id: string; findingId: string; to: string }
  | { kind: string; id: string };

function isPrefixFinding(r: PrefixRecord): r is PrefixFindingRecord {
  return r.kind === "audit-finding" && "severity" in r && "route" in r;
}

export interface FilingAdjudicationInput {
  episodeDir: string;
  episodeId: string;
  /** the log prefix intake READS (everything before the refusal it
   * may append) — the lineage authority */
  prefix: readonly PrefixRecord[];
  /** the SAME prefix as WRITER-CANONICAL LINES (the durable bytes as
   * read, one per record, in order) — the binding source per MAJOR-8;
   * the digest folds these raw lines, never a re-serialization */
  prefixLines: readonly string[];
  /** the audit-filing owner act being adjudicated (already durable) */
  act: OwnerAct<"audit-filing">;
  /** producer trio recorded on the CLI channel (§14.10.3 envelope
   * sources: the session on the confirming channel) */
  producer: AuditFinding["producer"];
  /** ids already standing (NDR-a collision refusal) */
  existingIds: ReadonlySet<string>;
  /** advisory timestamp */
  now: number;
  /** the injected G2 intake gate (MAJOR-7): REQUIRED on this path —
   * a code-fix record failing the gate is refused AND journaled as an
   * S5 decision record, never an `audit-filing-intake-refusal`. */
  normGate: NormGate;
  /** journal path for gate refusals (S5 decision log) */
  gateJournalPath: string;
}

export type FilingAdjudication =
  | { status: "applied"; finding: AuditFinding; artifactPath: string }
  | { status: "refused"; refusal: AuditFilingIntakeRefusal }
  /** MAJOR-7: the finding-shape-complete record failed the injected
   * G2 intake gate — an S5 DECISION refusal (journal entry), NEVER
   * an `audit-filing-intake-refusal` and never an admitted finding. */
  | { status: "refused-gate"; journal: NormGateRefusalJournalEntry };

/* ================= G2-gate stub (MAJOR-7 fold) ===================== */

/** The injected gate interface (no G2 implementation is scheduled —
 * §14.15 order honored). `pass` admits; `fail(code)` refuses with the
 * gate's own code; THROWING is fail-closed: a refusal with the error
 * journaled. */
export type NormGateResult =
  | { pass: true; finding?: AuditFinding }
  | { pass: false; code: string };
export type NormGate = (record: AuditFinding) => NormGateResult;

/** S5 decision-log record for a gate refusal (§14.10.1 M9 fold: G2
 * is an intake gate; refusals are S5 DECISION records, never
 * `audit-filing-intake-refusal`s — the nine-code filing set governs
 * owner-FILING intake only). Names the refused line's content hash
 * (the finding record's canonical line digest) so the refused line
 * is durable evidence without re-admitting it. */
export interface NormGateRefusalJournalEntry {
  kind: "norm-gate-refusal";
  id: string;
  ts: number;
  episodeId: string;
  taskId: string | null;
  /** G2 §14.11.4 crash-atomic protocol (increment 3): the COMPLETE
   * validated source payload inline — every field the derived
   * human-review filing needs. A hash alone could not reconstruct
   * it after a crash between refusal and filing (v3 defect, c2).
   * Policy-class only: gate refusals are always policy-class (the
   * record passed every schema floor before the gate). */
  sourcePayload: DeferredFilingPayload;
  /** truncateToUlid(sha256(id || "#filing")) — the ONE identity
   * formula (schema:6729); the derived filing's deterministic id. */
  derivedFindingId: string;
  /** sha256 over canonStable(sourcePayload) — the payload self-binding
   * (audit D1-F1; group-plan precedent): derivation verifies it, so a
   * tampered payload derives needs-owner, never a forged filing. */
  sourcePayloadSha256: string;
  /** the pinned intake schema version the payload validates against
   * (replay re-validates against the PINNED version, never current;
   * unknown-newer => fail closed). */
  intakeSchemaVersion: string;
  /** the gate's refusal code (its own vocabulary — NOT one of the
   * nine filing codes) */
  refusalCode: string;
  /** sha256 of the refused record's canonical JSONL line CONTENT
   * (`JSON.stringify(record)`, sans the trailing terminator — the
   * same line convention the prefix running digest folds); the
   * refused record is NEVER written anywhere, so this digest is the
   * reconstruction handle for a consumer holding the record (g1s4-c4
   * re-examined: a newline-inclusive digest would pin nothing) */
  lineSha256: string;
  /** non-null exactly when the gate ERRORED (fail-closed) — the
   * error message, journaled */
  gateError: string | null;
}

/**
 * g6-F1 (audit cycle 1, Terra): open a journal for a durable append
 * AND establish that the appended record will be INDEPENDENTLY
 * READABLE. `writeFully` can die after writing a PREFIX of the JSON
 * line (or after zero progress), leaving a torn tail; opening `"a"`
 * naively would append the retry's complete record DIRECTLY after the
 * partial bytes — one invalid line, both decisions unreadable.
 * (A torn tail is only possible if a PREVIOUS append failed: every
 * SUCCESSFUL append ends with a newline — the record is written as
 * `JSON + "\n"` and the ack requires the full loop.)
 *  - a trailing newline (or empty journal) -> a clean `"a"` open
 *    (the common path);
 *  - NO trailing newline -> ONLY THE TORN SUFFIX is quarantined
 *    (MAJOR-1 fix, g1s6-c2 audit): the bytes AFTER the last newline
 *    are COPIED (read + durable "wx" create) to a `.torn.*` sibling,
 *    THEN the LIVE journal is `ftruncateSync`-cut at the last newline
 *    so previously acked records STAY on the live path. (A hard link
 *    was tried first and is WRONG: the sibling shares the inode, so
 *    the truncation AND every later append mutate the "forensic"
 *    copy too — proven by probe.) The old shape renamed the WHOLE
 *    file aside, which silently hid every acked record BEFORE the
 *    torn tail from every reader (no reader merges `.torn.*`
 *    siblings).
 *    Durability ORDER is the recovery contract: the suffix copy AND
 *    its NAME (dir-sync, g1s7-F2) are durable BEFORE the truncation
 *    destroys those bytes. Any crash in between leaves either the
 *    live journal unmodified (next open recovers again) or a redundant
 *    forensic sibling — never a lost byte. (Cutting before the name
 *    sync left a window where the suffix was gone from the journal
 *    AND its name was not durable — a crash there loses the forensic
 *    bytes with the un-synced directory entry.) If any step faults,
 *    the append is REFUSED with the live journal unmodified (fail
 *    closed — nothing is ever appended behind a torn tail).
 */
function openJournalAppended(journalPath: string): { jfd: number; fence: JournalFenceToken } {
  // g1s7-F1 (audit of g1s6-c2): the FENCE is acquired HERE, before the
  // tail check, and travels back with the fd — every caller gets a
  // fenced journal and the release path can never be forgotten
  // (MAJOR-2's contract lives in the primitive that reads the tail).
  const fence = acquireJournalLock(journalPath);
  let jfd: number;
  try {
    // g7: "a+" (not "a") — the torn-tail check must READ the last
    // byte; append semantics are unchanged (every write goes to the
    // end regardless of the file offset).
    jfd = openSync(journalPath, "a+");
  } catch (e) {
    throw spoolIoWrapping(e, `norm-gate journal: could not open "${journalPath}" for append: `);
  }
  let endsWithNewline = true;
  let prior: import("node:fs").Stats | null = null;
  let priorFault: unknown = null;
  try {
    prior = fstatSync(jfd);
  } catch (e) {
    priorFault = e;
  }
  if (prior === null) {
    // fstat faulted on the freshly opened fd — close (checked) and
    // refuse the append (torn-record detection failed).
    closeChecked(jfd, priorFault, true);
    throw spoolIoWrapping(priorFault, `norm-gate journal: fstat of "${journalPath}" failed — torn-record detection failed, append refused: `);
  }
  if (prior.size > 0) {
    const last = Buffer.alloc(1);
    let got: number;
    try {
      got = readSync(jfd, last, 0, 1, prior.size - 1);
    } catch (e) {
      closeChecked(jfd, e, true);
      throw spoolIoWrapping(e, `norm-gate journal: could not read the tail of "${journalPath}" — torn-record detection failed, append refused: `);
    }
    if (got !== 1) {
      closeChecked(jfd, null, false);
      throw new SpoolIoError(`norm-gate journal: short read of the last byte of "${journalPath}" (got ${got}) — torn-record detection failed, append refused`);
    }
    endsWithNewline = last[0] === 0x0a;
  }
  if (endsWithNewline) return { jfd, fence };
  // ---- MAJOR-1 fix (g1s6-c2): torn tail — quarantine the SUFFIX
  // ONLY. Byte boundary: one past the LAST newline of the file (0 if
  // the whole file is one torn record). Read in bounded windows from
  // the tail; a short/failed window read REFUSES the append (the
  // boundary cannot be established).
  let prefixSize = 0;
  {
    const CHUNK = 65536;
    const buf = Buffer.alloc(CHUNK);
    let found = false;
    for (let end = prior.size; end > 0 && !found; end -= CHUNK) {
      const start = Math.max(0, end - CHUNK);
      let got = 0;
      try {
        got = readSync(jfd, buf, 0, end - start, start);
      } catch (e) {
        closeChecked(jfd, e, true);
        throw spoolIoWrapping(e, `norm-gate journal: could not scan the torn tail of "${journalPath}" for the last newline — append refused: `);
      }
      if (got !== end - start) {
        closeChecked(jfd, null, false);
        throw new SpoolIoError(`norm-gate journal: short window read scanning "${journalPath}" (got ${got} of ${end - start}) — last newline not established, append refused`);
      }
      const idx = buf.lastIndexOf(0x0a, got - 1);
      if (idx >= 0) {
        prefixSize = start + idx + 1;
        found = true;
      }
    }
  }
  // Forensic copy of the TORN SUFFIX (bytes [prefixSize, size)) to a
  // `.torn.*` sibling — durable BEFORE the live journal is cut, so
  // those bytes exist somewhere at every instant.
  const suffixLen = prior.size - prefixSize;
  const quarantine = `${journalPath}.torn.${process.pid}.${Date.now()}`;
  let qfd: number;
  try {
    qfd = openSync(quarantine, "wx");
  } catch (e) {
    closeChecked(jfd, e, true);
    throw spoolIoWrapping(e, `norm-gate journal: creating the torn-suffix quarantine "${quarantine}" failed — append refused (nothing is written behind a torn tail): `);
  }
  let qPrimary: unknown = null;
  let qHadErr = false;
  try {
    const CHUNK = 65536;
    const buf = Buffer.alloc(suffixLen);
    let off = 0;
    while (off < suffixLen) {
      const want = Math.min(CHUNK, suffixLen - off);
      const got = readSync(jfd, buf, off, want, prefixSize + off);
      if (got !== want) {
        throw new SpoolIoError(`norm-gate journal: short read copying the torn suffix of "${journalPath}" (got ${got} of ${want}) — append refused`);
      }
      off += got;
    }
    writeFully(qfd, buf); // g6-F3 loop
    seamFsync(qfd); // the forensic bytes are durable BEFORE the cut
  } catch (e) {
    qPrimary = e;
    qHadErr = true;
  } finally {
    qPrimary = closeChecked(qfd, qPrimary, qHadErr); // g6-F2
  }
  if (qHadErr) {
    // Live journal untouched (torn tail still in place): nothing was
    // destroyed, the next open recovers again.
    closeChecked(jfd, qPrimary, true);
    throw spoolIoWrapping(qPrimary, `norm-gate journal: durable quarantine of the torn suffix of "${journalPath}" failed — append refused: `);
  }
  // g1s7-F2 (audit of g1s6-c2): the quarantine NAME is made durable
  // BEFORE the truncation destroys the prefix bytes. The old order
  // (truncate → fsync truncate → sync the name) left a crash window
  // where the torn suffix was gone from the live journal AND its
  // quarantine name was not yet in the directory — the forensic bytes
  // existed only in the (unlinked-but-open-cap-free) sibling inode the
  // crash took with it. A filesystem that recovers by silently
  // re-creating a missing name is NOT a durability guarantee; the
  // ordering below makes the name's survival a prerequisite of the
  // cut. If the name sync faults, the append is REFUSED with the live
  // journal untouched (the quarantine sibling stays or is cleaned
  // below — never orphaned by a partial cut).
  // g1s7-F1: the quarantine fsync is a completed durable phase —
  // re-age before the next one (name sync) on a long recovery.
  journalHeartbeat(fence);
  try {
    syncPathChain(path.dirname(journalPath));
  } catch (e) {
    // Fail closed BEFORE the cut: the live journal still carries the
    // torn tail (the next open recovers it again), so the quarantine
    // sibling we just wrote is redundant, not required — remove it so
    // a failed recovery leaves no stray forensic duplicate, then
    // refuse. Cleanup is best-effort: its failure never masks the
    // refusal.
    try {
      unlinkSync(quarantine);
    } catch {
      /* best-effort: a surviving sibling is FORENSIC-REDUNDANT
         (the torn tail is still in the live journal — the next open
         re-quarantines under a fresh name and the duplicate suffix
         content is identical) — the refusal reason stands. */
    }
    closeChecked(jfd, e, true);
    if (e instanceof SpoolIoError) throw e;
    throw spoolIoWrapping(e, `norm-gate journal: durability of the quarantined torn suffix's name failed: `);
  }
  try {
    ftruncateSync(jfd, prefixSize);
  } catch (e) {
    closeChecked(jfd, e, true);
    throw spoolIoWrapping(e, `norm-gate journal: cutting "${journalPath}" at the last newline failed — append refused: `);
  }
  try {
    seamFsync(jfd); // the TRUNCATION is durable before any append
  } catch (e) {
    closeChecked(jfd, e, true);
    throw spoolIoWrapping(e, `norm-gate journal: fsync of the cut journal "${journalPath}" failed: `);
  }
  // The recovery below can be LONG (multi-MB torn tails); re-age the
  // fence before its next durable phase so a patient reader never
  // mistakes this holder for crashed (g1s7-F1 heartbeat).
  journalHeartbeat(fence);
  return { jfd, fence };
}

/* ================= MAJOR-2: cross-process single-writer fence ======= */

/** Lock file suffix (part of the journal's contract: ANY writer of a
 * journal path — in-process or a separate process over the same
 * directory — must hold `<journalPath>.lock` across the ENTIRE
 * tail-check + append, so a concurrent live append is never
 * classified as crash damage by another writer's torn-tail check
 * (MAJOR-2, g1s6-c2 audit). */
const JOURNAL_LOCK_SUFFIX = ".lock";
/** How long a writer waits for the fence before REFUSING (fail closed:
 * a contended journal append is never silently stacked behind
 * another writer's in-flight record). */
const JOURNAL_LOCK_TIMEOUT_MS = 2000;
const JOURNAL_LOCK_RETRY_MS = 10;
/** A lock whose mtime is older than this is STALE — its holder
 * crashed between create and release. Bounded-risk takeover: a
 * holder that survives its own append longer than this window could
 * be double-admitted, so the append+release window must stay far
 * inside it (journal appends are single-record, sub-second I/O). */
const JOURNAL_LOCK_STALE_MS = 30000;

/** Synchronous sleep for the lock retry loop (no event loop in the
 * intake path to yield to — Atomics.wait is the portable blocking
 * timer). */
function sleepMs(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Acquire the journal's single-writer fence: O_EXCL create is the
 * cross-process atomic test-and-set (the ONLY primitive here that two
 * processes cannot both win). Holder identity (pid) is recorded for
 * forensics; mutual exclusion comes from the exclusive create itself.
 * A live holder's lock is waited on up to JOURNAL_LOCK_TIMEOUT_MS,
 * then the append is REFUSED. A stale lock (crashed holder) is
 * unlinked and contested again — the unlink race between two takers
 * still ends in exactly one O_EXCL winner. */
/** The fence TOKEN handed back with the journal fd (g1s7-F1): the
 * path plus the holder identity WRITTEN INTO the fence at create.
 * Release and heartbeat are verified against this token — the old
 * shape released/aged the PATH whatever it now held, so a takeover
 * (stale window misjudged, clock rewind) let writer B hold the fence
 * while writer A's blind release removed it and admitted a third
 * writer onto a journal B was still appending to. */
interface JournalFenceToken {
  lockPath: string;
  /** `<pid>-<random hex>` — unique across processes AND across
   * re-acquires in one process (pid alone cannot tell two generations
   * of the same holder apart). */
  holderId: string;
  /** mtime of the last DURABLE phase (append fsync / quarantine
   * fsync / name sync) — the heartbeat clock. */
  lastDurableMs: number;
}

/** Heartbeat cadence: a fence is re-aged whenever it has been more
 * than this long since the last durable phase (so normal sub-second
 * appends issue ZERO heartbeats and the STALE window stays exactly a
 * crashed-holder bound). A holder that goes quiet for STALE_MS is
 * presumptively crashed; one that is merely SLOW between durable
 * phases keeps its fence — every long phase is itself fsync'd, and
 * heartbeat touch precedes the next fsync inside the still-held
 * window, so the durable state always survives the toucher. */
const JOURNAL_LOCK_HEARTBEAT_MS = 5000;

/** Age the fence (g1s7-F1) between durable phases of a long append.
 * ENOENT is NOT tolerated: the name being gone mid-append means a
 * staleness-taker already admitted another writer — the contract is
 * broken and the caller MUST NOT ack. The record may well be
 * journaled (append-only, at-least-once semantics) — which is why
 * the fault THROWS instead of releasing silently. */
function journalHeartbeat(token: JournalFenceToken): void {
  const now = Date.now();
  if (now - token.lastDurableMs < JOURNAL_LOCK_HEARTBEAT_MS) return;
  token.lastDurableMs = now;
  try {
    const t = new Date(now);
    utimesSync(token.lockPath, t, t);
  } catch (e) {
    if ((e as NodeJS.ErrnoException | null)?.code === "ENOENT") {
      throw new SpoolIoError(
        `norm-gate journal: the single-writer fence "${token.lockPath}" was TAKEN OVER mid-append (its name is gone) — the append is REFUSED for ack (journal-then-ack: the record may be journaled; a retry may duplicate it — never a silent ack behind a second writer)`,
      );
    }
    throw spoolIoWrapping(e, `norm-gate journal: heartbeat touch of the fence "${token.lockPath}" failed — append refused: `);
  }
}

function acquireJournalLock(journalPath: string): JournalFenceToken {
  const lockPath = journalPath + JOURNAL_LOCK_SUFFIX;
  const deadline = Date.now() + JOURNAL_LOCK_TIMEOUT_MS;
  const holderId = `${process.pid}-${randomBytes(8).toString("hex")}`;
  for (;;) {
    try {
      const lfd = openSync(lockPath, "wx");
      let lPrimary: unknown = null;
      let lHadErr = false;
      try {
        writeFully(lfd, `${process.pid} ${holderId}\n`); // holder identity (forensic + token-verified)
        seamFsync(lfd); // the FENCE is durable before the append
      } catch (e) {
        lPrimary = e;
        lHadErr = true;
      } finally {
        lPrimary = closeChecked(lfd, lPrimary, lHadErr);
      }
      if (lHadErr) throw lPrimary;
      return { lockPath, holderId, lastDurableMs: Date.now() };
    } catch (e) {
      if ((e as NodeJS.ErrnoException | null)?.code !== "EEXIST") {
        throw spoolIoWrapping(e, `norm-gate journal: could not create the single-writer fence "${lockPath}": `);
      }
      // EEXIST — holder alive or crashed?
      let mtimeMs: number;
      try {
        mtimeMs = statSync(lockPath).mtimeMs;
      } catch (se) {
        if ((se as NodeJS.ErrnoException | null)?.code === "ENOENT") continue; // released mid-race — contest again
        throw spoolIoWrapping(se, `norm-gate journal: could not stat the fence "${lockPath}": `);
      }
      if (Date.now() - mtimeMs > JOURNAL_LOCK_STALE_MS) {
        // g1s7-F1: the takeover contest is a RENAME, not an unlink.
        // rename moves the NAME: exactly one taker wins it, and the
        // loser's later verified release can never remove the NEW
        // fence (it reads content by path and finds another holder's
        // token). The old unlink+O_EXCL sequence let two takers both
        // win an O_EXCL round (taker 1 unlinks, taker 2 unlinks +
        // creates, taker 1 creates → EEXIST loop, then both cycle)
        // and — worse — freed the name for a non-contender while a
        // contest was still in flight. An ENOENT rename lost to a
        // racer (or a release) simply re-contests.
        const take = `${lockPath}.stale.${process.pid}.${randomBytes(6).toString("hex")}`;
        try {
          renameSync(lockPath, take);
          try {
            unlinkSync(take); // the ex-fence has no owner — remove it (best-effort)
          } catch (ue) {
            if ((ue as NodeJS.ErrnoException | null)?.code !== "ENOENT") {
              throw spoolIoWrapping(ue, `norm-gate journal: could not remove the contested stale fence "${take}": `);
            }
          }
        } catch (ue) {
          if ((ue as NodeJS.ErrnoException | null)?.code === "ENOENT") continue; // lost the rename — contest again
          throw spoolIoWrapping(ue, `norm-gate journal: could not contest the stale fence "${lockPath}": `);
        }
        continue; // name freed with single-winner semantics — O_EXCL below admits exactly one writer
      }
      if (Date.now() >= deadline) {
        throw new SpoolIoError(
          `norm-gate journal: single-writer fence "${lockPath}" held by another writer for over ${JOURNAL_LOCK_TIMEOUT_MS}ms — append REFUSED (MAJOR-2: no append runs unguarded; retry later)`,
        );
      }
      sleepMs(JOURNAL_LOCK_RETRY_MS);
    }
  }
}

/** Release the fence BY TOKEN (g1s7-F1). The old blind unlink took
 * the PATH whatever it now held: after a takeover it removed the
 * NEW holder's fence and admitted a third writer onto a journal the
 * second holder still appended to. The verified release reads the
 * fence content first — OUR holderId or NO unlink. ENOENT (a
 * staleness-taker already removed it) is the contract surviving;
 * foreign content is a TAKEOVER: throw (never silently release —
 * the append's ack is refused by the thrower, journal-then-ack). */
function releaseJournalLock(token: JournalFenceToken): void {
  let content: string;
  try {
    content = readFileSync(token.lockPath, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException | null)?.code === "ENOENT") return; // already taken — fence contract survives
    throw spoolIoWrapping(e, `norm-gate journal: could not read the fence "${token.lockPath}" before releasing: `);
  }
  if (!content.trim().split(/\s+/).some((f) => f === token.holderId)) {
    throw new SpoolIoError(
      `norm-gate journal: the single-writer fence "${token.lockPath}" was TAKEN OVER during the append (its content is not this holder's token) — refusing to release another writer's fence (journal-then-ack: the record is journaled, the ack is refused by this fault)`,
    );
  }
  try {
    unlinkSync(token.lockPath);
  } catch (e) {
    if ((e as NodeJS.ErrnoException | null)?.code === "ENOENT") return;
    throw spoolIoWrapping(e, `norm-gate journal: releasing the single-writer fence "${token.lockPath}" failed: `);
  }
}

/** @internal probe seam (g1s7-F1 tests): acquire a fence exactly as
 * the intake path does and drive heartbeat/release with the REAL
 * token logic. Not part of the intake contract. */
export function __journalFenceProbe(journalPath: string): { heartbeat: () => void; release: () => void } {
  const token = acquireJournalLock(journalPath);
  return { heartbeat: () => journalHeartbeat(token), release: () => releaseJournalLock(token) };
}

/**
 * Stamp discipline (G2 §14.11.4 O-G2-5): the gate may stamp ONLY
 * affectedNorm.sha256 (pin digest overwriting any worker digest);
 * doc/anchor must equal the input's, and EVERY other wire field must
 * be deep-equal to the input. `normId` is stamped by the pin
 * resolution, not carried on the finding wire shape in increment 1 —
 * the stamp surface is exactly {sha256}. Any other delta is a gate
 * contract breach (audit A4-F2: a route-flipping gate must never be
 * admitted stamped).
 */
function assertGateStampDiscipline(input: AuditFinding, stamped: AuditFinding): void {
  const strip = (f: AuditFinding): unknown => {
    const c = { ...(f as unknown as Record<string, unknown>) };
    const an = c["affectedNorm"] as { doc: unknown; anchor: unknown } | null;
    c["affectedNorm"] = an === null ? null : { doc: an.doc, anchor: an.anchor };
    return c;
  };
  if (JSON.stringify(strip(input)) !== JSON.stringify(strip(stamped))) {
    throw new Error("norm gate mutated fields beyond affectedNorm.sha256 — gate contract breach (stamp discipline, §14.11.4)");
  }
  const ia = input.affectedNorm; const sa = stamped.affectedNorm;
  if ((ia === null) !== (sa === null)) {
    throw new Error("norm gate changed affectedNorm nullity — gate contract breach");
  }
}

/** Run the gate over a candidate record and journal a refusal
 * (shared by BOTH admission paths — owner-filing and auditor —
 * MAJOR-7: the gate sits on every applicable code-fix admission).
 * Returns { finding } on PASS — the gate's stamped record when it
 * supplies one (G2 pin stamping, O-G2-5), else the input verbatim —
 * or { journal } on refusal. Journal write is durable BEFORE the ack
 * returns (journal-then-ack) with directory-entry durability
 * (MAJOR-9). */
function gateOrJournal(
  finding: AuditFinding,
  normGate: NormGate,
  journalPath: string,
  ids: { takenIds: ReadonlySet<string>; extraTaken?: string[] },
  meta: { ts: number; episodeId: string; taskId: string | null },
): { finding: AuditFinding } | { journal: NormGateRefusalJournalEntry } {
  let gateResult: NormGateResult;
  let gateError: string | null = null;
  try {
    gateResult = normGate(finding);
  } catch (e) {
    // g1s5-c4 (C4-F2): a thrown non-Error (string/undefined) has no
    // `.message` — `(e as Error).message` was undefined and
    // JSON.stringify DROPPED the gateError key entirely, so the
    // journal recorded no gate error while claiming to. describeIoError
    // (Error-or-String extraction) is the same channel every I/O
    // description uses.
    gateError = describeIoError(e);
    gateResult = { pass: false, code: "gate-error" }; // fail-closed
  }
  if (gateResult.pass) return { finding: gateResult.finding ?? finding };
  const line = JSON.stringify(finding);
  const taken = new Set(ids.takenIds);
  for (const x of ids.extraTaken ?? []) taken.add(x);
  // g1s4-c4 RE-EXAMINED: the refused finding is NEVER written to any
  // log, so there is no "line as written" to pin — the field's
  // contract is the digest of the refused record's CANONICAL LINE
  // CONTENT (the exact bytes s5log would emit as one line, sans the
  // terminator — the same line-content convention the prefix running
  // digest folds), reconstructed by any consumer that holds the
  // record. A newline-inclusive digest would pin nothing.
  const lineSha256 = createHash("sha256").update(line, "utf8").digest("hex");
  const journalId = mintFindingId(taken);
  const sourcePayload: DeferredFilingPayload = {
    findingRef: finding.findingRef,
    claim: finding.claim,
    severity: finding.severity,
    route: finding.route,
    surface: finding.surface,
    scopeRefs: [...finding.scopeRefs],
    affectedNorm: finding.affectedNorm === null ? null : { ...finding.affectedNorm },
    evidenceRefs: [...finding.evidenceRefs],
    verdictBasis: finding.verdictBasis,
    repro: { ...finding.repro },
    origin: finding.origin,
  };
  const journal: NormGateRefusalJournalEntry = {
    kind: "norm-gate-refusal",
    id: journalId,
    ts: meta.ts,
    episodeId: meta.episodeId,
    taskId: meta.taskId,
    sourcePayload,
    derivedFindingId: derivedFindingIdFor(journalId),
    sourcePayloadSha256: createHash("sha256").update(canonStable(sourcePayload), "utf8").digest("hex"),
    intakeSchemaVersion: "tre-finding/1",
    refusalCode: gateResult.code,
    lineSha256,
    gateError,
  };
  const dirPath = path.dirname(journalPath);
  // g6-F1 (audit cycle 1): unconditional parent sync — visibility of
  // the journal dir proved nothing about the durability of ITS name.
  mkdirEnsured(dirPath); // g7-F2: full-chain durable creation + wrapped mkdir fault
  // MAJOR-2 (g1s6-c2 audit): the ENTIRE tail-check + append sequence
  // runs under the cross-process single-writer fence. Unlocked, a
  // second process appending to the same journalPath mid-write got
  // its partial record classified as crash damage by this writer's
  // torn-tail check and renamed away while its own writer still
  // fsync'd and returned success against the renamed inode — the
  // active path lost a record the reader side claims acked.
  // g1s7-F1 (audit of g1s6-c2): the FENCE, the fd, and the release
  // live INSIDE openJournalAppended — the caller receives
  // {jfd, lockPath} already fenced and releases by TOKEN. The old
  // shape (caller acquired, caller released around a helper it also
  // called) let a second acquire on the same path take over the
  // first holder's stale-looking fence and release the takeover
  // onto a journal the first writer still held.
  let jPrimary: unknown = null;
  let jHadErr = false;
  const { jfd, fence } = openJournalAppended(journalPath); // g6-F1: torn-tail-safe append, FENCED (g1s7-F1)
  try {
    try {
      writeFully(jfd, JSON.stringify(journal) + "\n"); // g6-F3
      seamFsync(jfd);
    } catch (e) {
      jPrimary = e;
      jHadErr = true;
    }
    try {
      jPrimary = closeChecked(jfd, jPrimary, jHadErr); // g6-F2
    } catch (ce) {
      // Close fault on an otherwise-clean path (or a compound): the
      // append is NOT acked — record the fault for the wrap site.
      if (!jHadErr) {
        jHadErr = true;
        jPrimary = ce;
      }
      // A primary fault already owns jPrimary; closeChecked returned
      // it with the close fault attached to its chain.
    }
  } finally {
    // g1s7-F1: every exit path releases the fence BY TOKEN (verified
    // against the holder written at create — never the blind unlink
    // of whatever path the fence happens to hold). A release FAULT
    // (takeover detected) must never mask a primary journal fault:
    // the journal outcome owns the error, the leaked fence self-heals
    // after JOURNAL_LOCK_STALE_MS. With a clean append the takeover
    // fault DOES propagate — the ack is refused (journal-then-ack).
    try {
      releaseJournalLock(fence);
    } catch (re) {
      if (jHadErr) {
        // Journal fault owns the outcome; release fault is secondary
        // (fence self-heals via the staleness window).
      } else {
        jHadErr = true;
        jPrimary = re;
      }
    }
  }
  if (jHadErr) {
    if (jPrimary instanceof SpoolIoError) throw jPrimary;
    throw spoolIoWrapping(
      jPrimary,
      `norm-gate journal append failed — refusal NOT journaled, never acked: `,
    );
  }
  syncPathChain(dirPath); // MAJOR-9 + g7-F2: full chain, not dir + one parent
  return { journal };
}

/**
 * g1s2-c1 MAJOR-4: the COMPLETE `Repro` wire shape (§14.10.1;
 * `records.ts` `Repro`) — kind in the closed set AND all three
 * operand strings present; a NON-"none" kind requires all three
 * non-empty (falsifiability: an empty observed/expected pair is not
 * re-runnable next cycle). `kind:"none"` carries empty operands.
 * The NDR-b severity floor is a SEPARATE check (below this shape
 * check); this is the finding-schema floor every admission shares.
 */
export function reproWireShapeOk(repro: unknown): boolean {
  if (repro === null || typeof repro !== "object" || Array.isArray(repro)) return false;
  const r = repro as Record<string, unknown>;
  if (!inSet(REPRO_KIND_CLOSED_SET, r["kind"])) return false;
  const fields = ["command", "preFixObserved", "postFixExpected"];
  for (const f of fields) if (typeof r[f] !== "string") return false;
  if (r["kind"] !== "none") {
    for (const f of fields) if ((r[f] as string) === "") return false;
  }
  return true;
}

/**
 * g1s2-c1 MAJOR-5: the SHARED finding-schema floor every admission
 * path enforces (owner filing AND auditor intake): non-empty
 * single-line bounded `claim`, ≥1 non-empty `evidenceRefs` string,
 * complete `repro` wire shape. Returns the failure list (empty ⇒
 * conforms).
 */
export function findingSchemaFloorFails(h: {
  claim: unknown;
  evidenceRefs: unknown;
  repro: unknown;
}): string[] {
  const fails: string[] = [];
  const c = h.claim;
  if (typeof c !== "string" || c === "" || c.length > CLAIM_MAX_CHARS ||
      c.includes("\n") || c.includes("\r")) {
    fails.push("claim");
  }
  const e = h.evidenceRefs;
  if (!Array.isArray(e) || e.length < 1 ||
      e.some((x) => typeof x !== "string" || x === "") ||
      !e.every((x, i, arr) => arr.indexOf(x) === i)) {
    // g1s4-c3: DISTINCT evidence refs (§14.10.1 "distinct artifact
    // refs"); records.ts `isFindingClaimSatisfied` refuses duplicates,
    // so intake must never admit a record the terminal floor would
    // refuse.
    fails.push("evidenceRefs");
  }
  if (!reproWireShapeOk(h.repro)) fails.push("repro");
  return fails;
}

const SEVERITY_RANK: Record<Severity, number> = { blocker: 2, major: 1, minor: 0 };

/** The effective CURRENT closure of a finding over the prefix
 * (log-order updates only; the terminal taxonomy full state machine is
 * fold.ts's step 3 — this is the correction-target check's floor:
 * "closed by `rejected-refuted`" per `correction-bad-target`). */
function closedRejectedRefuted(prefix: readonly PrefixRecord[], findingId: string): boolean {
  let lastTo: string | null = null;
  for (const r of prefix) {
    if (r.kind === "audit-finding-update" && (r as { findingId: string }).findingId === findingId) {
      lastTo = (r as { to: string }).to;
    }
  }
  return lastTo === "rejected-refuted";
}

/** NDR-f shared MIXED stage. Caller supplies a validated prefix and a
 * digest-verified, parsed header that passed the earlier vocabulary, shape,
 * and payload equality stages. This function does not establish those facts. */
export function mixedIntakeDiagnostic(
  prefix: readonly PrefixRecord[], h: Record<string, unknown>,
): "cure-unknown-act" | "correction-bad-target" | "correction-ambiguity" | "correction-severity-decrease" | "correction-route-mismatch" | null {
  const cure = h["cureActRef"] as string | null;
  if (cure !== null && !prefix.some((r) => r.kind === "owner-act" && r.id === cure && (r as { op?: string }).op === "residual-cure")) return "cure-unknown-act";
  const correctionOf = h["correctionOf"] as string | null;
  if (correctionOf === null) return null;
  const target = prefix.find((r): r is PrefixFindingRecord => isPrefixFinding(r) && r.id === correctionOf);
  if (target === undefined || !closedRejectedRefuted(prefix, correctionOf)) return "correction-bad-target";
  if (prefix.some((r) => r.kind === "audit-finding" && (r as { correctionOf: string | null }).correctionOf === correctionOf)) return "correction-ambiguity";
  if (SEVERITY_RANK[h["severity"] as Severity] < SEVERITY_RANK[target.severity]) return "correction-severity-decrease";
  if (h["route"] !== target.route) return "correction-route-mismatch";
  return null;
}

/**
 * THE filing stage ladder — the SINGLE SOURCE of the pure filing-stage
 * sequence (byte cap -> parse -> vocab -> mapping-shape -> must-equal
 * (exactly two comparisons) -> shared MIXED -> repro floors). Every
 * consumer that re-runs the filing eligibility judgment goes through
 * this function: the live intake (`adjudicateFiling` stages (3)–(10)),
 * the recovery re-derivation (`rederivePinnedFilingVerdict`), the
 * gate-legality proof and the pinned-refusal revalidation. A copy of
 * this sequence anywhere else is the drift the S7-F4 finding named —
 * the recovery copy omitted `CLAIM_MAX_CHARS` and the
 * `affectedNorm.sha256` type check and could produce a later
 * diagnostic (or eligibility) where intake produces
 * `owner-filing-mapping`.
 *
 * The MIXED stage runs at the CALLER-SUPPLIED prefix view: the live
 * intake passes its read-prefix; the pinned re-derivations pass P(W);
 * the gate collision proof passes the refusal's append-time prefix.
 * `transient` reports a parse fault on the RETRYABLE channel
 * (SpoolIoError); the caller decides (live intake rethrows, recovery
 * maps to retry).
 */
export type FilingStageLadderResult =
  | { outcome: "refused"; code: FilingRefusalCode }
  | { outcome: "transient"; reason: string }
  | { outcome: "eligible"; header: Record<string, unknown> };

export function filingStageLadder(
  prefix: readonly PrefixRecord[], bytes: Buffer, payload: AuditFilingPayload,
): FilingStageLadderResult {
  // (0) closed-set fold c17: the prefix-contract gate OUTRANKS every
  // stage — a junk-op prefix is an implementation fault, never a
  // refusal (not even `malformed-input` for an oversize byte cap) and
  // never a transient retry. Runs before any consumption of the
  // prefix (MIXED, cure identity, correction lineage).
  validateIntakePrefixOpVocabulary(prefix);
  if (bytes.length > DRAFT_CAP_BYTES) return { outcome: "refused", code: "malformed-input" };
  let h: Record<string, unknown>;
  try {
    h = parseDraft(bytes).header;
  } catch (e) {
    if (e instanceof SpoolIoError) return { outcome: "transient", reason: (e as Error).message };
    if (e instanceof IntakeInputError) return { outcome: "refused", code: "malformed-input" };
    throw e;
  }
  // (4) NDR-t closed vocab + route×surface.
  if (vocabValidate(h).length > 0) return { outcome: "refused", code: "malformed-input" };
  // (5) header completeness + scalar shape (owner-filing-mapping).
  // `cureActRef` REQUIRED-PRESENT (explicit null allowed, v28
  // R5-C20P-2); evidenceRefs non-empty distinct strings (g1s4-c3);
  // claim bounded by CLAIM_MAX_CHARS and single-line; affectedNorm
  // sha256 (when present) must be a string — the FULL intake shape,
  // the S7-F4 single-source guarantee.
  if (!("cureActRef" in h) || (h["cureActRef"] !== null && typeof h["cureActRef"] !== "string")) {
    return { outcome: "refused", code: "owner-filing-mapping" };
  }
  if (!("correctionOf" in h) || (h["correctionOf"] !== null && typeof h["correctionOf"] !== "string")) {
    return { outcome: "refused", code: "owner-filing-mapping" };
  }
  if (!("evidenceRefs" in h) || !Array.isArray(h["evidenceRefs"]) || h["evidenceRefs"].length < 1 ||
      (h["evidenceRefs"] as unknown[]).some((x) => typeof x !== "string" || x === "") ||
      !(h["evidenceRefs"] as unknown[]).every((x, i, arr) => (arr as unknown[]).indexOf(x) === i)) {
    return { outcome: "refused", code: "owner-filing-mapping" };
  }
  // GR-a (§14.14.1, G5 step 1 — the mapping intake-seam flip): the
  // OPAQUE string[] carry is CLOSED. scopeRefs entries validate
  // against the closed shape (repo-relative path, optional
  // `#anchor`; NO absolute paths, NO `..` segments, NO glob chars);
  // the empty array stays legal-but-conservative (§14.14.3). This
  // path's refusal semantics are PRESERVED: any violation maps onto
  // the owner-filing-mapping code, exactly like the shape failure
  // it replaces.
  if (!("scopeRefs" in h) || validateScopeRefs(h["scopeRefs"]).ok === false) {
    return { outcome: "refused", code: "owner-filing-mapping" };
  }
  const hClaim = h["claim"];
  if (typeof hClaim !== "string" || hClaim === "" || hClaim.length > CLAIM_MAX_CHARS ||
      hClaim.includes("\n") || hClaim.includes("\r")) {
    return { outcome: "refused", code: "owner-filing-mapping" };
  }
  const affectedNormPresent = h["affectedNorm"] === null || (
    typeof h["affectedNorm"] === "object" && h["affectedNorm"] !== null &&
    typeof (h["affectedNorm"] as AffectedNorm).doc === "string" &&
    typeof (h["affectedNorm"] as AffectedNorm).anchor === "string" &&
    ((h["affectedNorm"] as { sha256?: unknown }).sha256 === undefined ||
      (h["affectedNorm"] as { sha256?: unknown }).sha256 === null ||
      typeof (h["affectedNorm"] as { sha256?: string }).sha256 === "string")
  );
  if (!("affectedNorm" in h) || !affectedNormPresent) {
    return { outcome: "refused", code: "owner-filing-mapping" };
  }
  // (6) header↔payload must-equal — EXACTLY TWO comparisons (v28 R5-C20-4).
  if (!claimEqual(hClaim as string, payload.claim)) return { outcome: "refused", code: "owner-filing-mapping" };
  if (h["cureActRef"] !== payload.cureActRef) return { outcome: "refused", code: "owner-filing-mapping" };
  // (7–8) shared pure MIXED stage, after all earlier header/payload checks.
  const mixed = mixedIntakeDiagnostic(prefix, h);
  if (mixed !== null) return { outcome: "refused", code: mixed };
  // (9–10) NDR-b repro floor + g1s2-c1 MAJOR-4 repro wire-shape floor.
  // (claim/evidenceRefs floors are already enforced by stage (5) in
  // this exact order — the schema floor's remaining content is the
  // repro wire shape.)
  if (!reproWireShapeOk(h["repro"])) return { outcome: "refused", code: "finding-intake-invalid" };
  if (!isFindingReproSatisfied({ severity: h["severity"] as AuditFinding["severity"], repro: h["repro"] as AuditFinding["repro"] })) {
    return { outcome: "refused", code: "finding-intake-invalid" };
  }
  return { outcome: "eligible", header: h };
}

/**
 * Adjudicate ONE `audit-filing` owner act against the prefix and the
 * spool. Order of checks (§14.10.3 staging; first failure supplies the
 * diagnostic; every stage failure routes to a named closed outcome —
 * none to a silent drop):
 *   (1) payload closed-shape          → malformed-input
 *   (2) spool read + re-hash          → owner-filing-draft-drift (TERMINAL)
 *   (3) header parse                  → malformed-input
 *   (4) NDR-t vocab + route×surface   → malformed-input
 *   (5) header completeness (cureActRef REQUIRED-PRESENT, v28
 *       R5-C20P-2) + claim/scalar shape → owner-filing-mapping
 *   (6) header↔payload must-equal (claim NFC [NDR-c], cureActRef)
 *       → owner-filing-mapping
 *   (7) cureActRef IDENTITY resolution (v28 R5-C20P-5 intake split:
 *       resolves in-log to a `residual-cure` ACT; confirmed/unsettled
 *       is a SETTLEMENT-time check, NOT here) → cure-unknown-act
 *   (8) correction-lineage MIXED checks (`correction-bad-target`,
 *       `correction-ambiguity`, `correction-severity-decrease`,
 *       `correction-route-mismatch`)
 *   (9) NDR-b intake repro floor (non-minor + kind:"none")
 *       → finding-intake-invalid
 *  (10) NDR-b intake repro floor + MAJOR-4 repro wire-shape floor
 *       → finding-intake-invalid
 *  (11) MAJOR-7 G2 intake gate (code-fix records): gate failure ⇒
 *       S5 DECISION journal refusal (`refused-gate`), never a
 *       filing-code refusal
 */
export function adjudicateFiling(input: FilingAdjudicationInput): FilingAdjudication {
  const { episodeDir, episodeId, prefix, act, producer, existingIds, now } = input;
  // g1s5-c4 (C4-F3): EQUAL LENGTH IS NOT AGREEMENT. The two views must
  // describe the SAME RECORDS — not just the same identities. An early
  // content check compared only `id`/`kind` (g1s6 audit F2: an
  // `owner-act` line could carry op:"audit-filing" while prefix[i]
  // claims op:"residual-cure" — cure resolution reads the CLAIMED
  // view while the refusal binding digests the FOREIGN bytes). The
  // check now pins the full record: line i must parse to a value
  // recursively identical to prefix[i] (key order irrelevant, arrays
  // ordered).
  if (input.prefixLines.length !== prefix.length) {
    throw new Error(`prefixLines (${input.prefixLines.length}) and prefix (${prefix.length}) diverge — implementation fault`);
  }
  for (let i = 0; i < prefix.length; i++) {
    const line = input.prefixLines[i] as string; // length guard above
    const claimed = prefix[i] as PrefixRecord; // length guard above
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      throw new Error(`prefixLines[${i}] is not JSON while prefix[${i}] claims record ${claimed.id} — divergent views, implementation fault`);
    }
    if (!deepEqualJson(parsed, claimed)) {
      throw new Error(`prefixLines[${i}] does not carry record ${claimed.kind}/${claimed.id} — divergent views, implementation fault`);
    }
  }
  const binding = prefixBinding(input.prefixLines);
  // (0) act-episode binding (g1s3-c5, auditor-path symmetry): the
  // auditor envelope check refuses a candidate naming a foreign
  // episode; the owner path must not be weaker — an act whose
  // ENVELOPE episodeId differs from the episode adjudicating it was
  // routed wrong and must never have reached this episode's log.
  // Like the stage-(1) payload failure this PRECEDES any effect:
  // typed throw, nothing recorded.
  if (act.episodeId !== episodeId) {
    throw new ForeignActEpisodeError(
      `act ${act.id} carries episodeId ${JSON.stringify(act.episodeId)} but is adjudicated in ${JSON.stringify(episodeId)} — foreign-episode act, never adjudicated`,
    );
  }
  const payload = act.payload as unknown as AuditFilingPayload;

  const refusal = (
    code: FilingRefusalCode,
    opts: {
      adjudicatedDraftBytes?: string | null;
      spoolObserved?: "absent" | "mismatch" | null;
      observedSha256?: string | null;
    } = {},
  ): { status: "refused"; refusal: AuditFilingIntakeRefusal } => {
    // Every member of the closed nine-code set classifies non-null
    // (records.ts); the fallback is unreachable for well-typed codes.
    const checkClass: RefusalCheckClass =
      checkClassOfRefusalCode(code) ?? "draft-derivative";
    const rec: AuditFilingIntakeRefusal = {
      schema: "tre-supervisor/1",
      id: mintFindingId(existingIds),
      ts: now,
      episodeId,
      kind: "audit-filing-intake-refusal",
      refusedActId: act.id,
      diagnosticCode: code,
      checkClass,
      intakePrefixEndId: binding.intakePrefixEndId,
      intakePrefixSha256: binding.intakePrefixSha256,
      spoolObserved: opts.spoolObserved ?? null,
      observedSha256: opts.observedSha256 ?? null,
      adjudicatedDraftBytes: opts.adjudicatedDraftBytes ?? null,
    };
    return { status: "refused", refusal: rec };
  };

  // (1) act payload closed shape (five required members, v14 R5-C8-7 /
  // v28 R5-C20P-2 — absence is not a third state). A failure here is
  // NOT a refusal (g1s2-c1 MAJOR-1): `malformed-input` is
  // draft-derivative — its record must embed bytes re-digesting to
  // `draftSha256` — yet a payload-shape failure precedes any byte
  // reading, so no conforming refusal is constructible. The act must
  // never have been appended; the typed error propagates.
  const okPayload =
    payload !== null && typeof payload === "object" &&
    typeof payload.findingDraftRef === "string" &&
    isSha256Hex(payload.draftSha256) &&
    typeof payload.claim === "string" &&
    typeof payload.cycle === "number" &&
    Number.isInteger(payload.cycle) && payload.cycle >= 0 &&
    (payload.taskId === null || typeof payload.taskId === "string") &&
    (payload.cureActRef === null || typeof payload.cureActRef === "string");
  if (!okPayload) throw new MalformedOwnerActError("audit-filing payload fails the closed 5+1-field shape");

  // (1.5) closed-set op-vocabulary gate — c17-c (audit F1 HIGH): this
  // fires BEFORE the spool-admission drift refusals below, so a junk-op
  // prefix can NEVER mint even a prefix-bound drift refusal: the
  // typed contract error is the only exit. The ladder keeps the same
  // check (belt-and-suspenders) for direct callers.
  validateIntakePrefixOpVocabulary(prefix);

  // (2) spool admission — read the content-addressed spool ONLY.
  const spool = readSpool(episodeDir, payload.draftSha256);
  if (spool.state === "absent") {
    return refusal("owner-filing-draft-drift", { spoolObserved: "absent", observedSha256: null });
  }
  if (spool.state === "mismatch") {
    return refusal("owner-filing-draft-drift", {
      spoolObserved: "mismatch",
      observedSha256: spool.observedSha256,
    });
  }
  const draftBytes = spool.bytes;
  // MAJOR-2: `adjudicatedDraftBytes` preserves the EXACT adjudicated
  // bytes over a UTF-8 wire string — embeddable only after a
  // lossless round-trip check. The producer refuses non-UTF-8 drafts
  // at input, so reaching a non-round-tripping spool means storage
  // integrity has already failed: throw loudly, never embed lossy
  // bytes (a digest-valid-but-lossy refusal is unreplayable).
  const embed = (): string => {
    const s = draftBytes.toString("utf8");
    if (Buffer.from(s, "utf8").equals(draftBytes)) return s;
    throw new IntegrityFaultError(
      `spool bytes digest to draftSha256 ${payload.draftSha256} but are not losslessly embeddable as the adjudicated-bytes UTF-8 wire string — integrity fault, never a lossy refusal`,
    );
  };

  // (3)–(10) the PURE FILING STAGE LADDER (S7-F4 single source):
  // parse -> vocab -> mapping-shape -> must-equal -> MIXED -> repro
  // floors, in the one order and with the one set of codes every
  // recovery re-derivation replays. `transient` cannot fire here
  // (parseDraft throws only IntakeInputError), but the channel is
  // honored: a transient fault is rethrown on the retryable channel,
  // never laundered into a refusal.
  const ladder = filingStageLadder(prefix, draftBytes, payload);
  if (ladder.outcome === "transient") throw new SpoolIoError(`draft parse hit a transient fault: ${ladder.reason}`);
  if (ladder.outcome === "refused") return refusal(ladder.code, { adjudicatedDraftBytes: embed() });
  const h = ladder.header;
  const correctionOf = h["correctionOf"] as string | null;
  const hClaim = h["claim"] as string;
  const severity = h["severity"] as Severity;
  const repro = h["repro"] as Repro;

  // (10) applied: NDR-a mint, immutable artifact copy, claimDigest.
  const id = mintFindingId(existingIds);
  const findingRefRel = path.join("findings", id);
  const artifactPath = path.join(episodeDir, findingRefRel);
  {
    const artDir = path.dirname(artifactPath);
    // g7-F2/F6 (terra cycle 1): full-chain durable creation (wrapped
    // mkdir fault on the retryable channel); the artifact open rides
    // the same channel (a raw EACCES/EMFILE must reach the retry layer
    // as SpoolIoError, never raw errno).
    mkdirEnsured(artDir);
    let fd: number;
    try {
      fd = openSync(artifactPath, "wx");
    } catch (e) {
      throw spoolIoWrapping(
        e,
        `finding artifact: could not open "${artifactPath}" for exclusive write: `,
      );
    }
    let aPrimary: unknown = null;
    let aHadErr = false;
    try {
      writeFully(fd, draftBytes); // g6-F3
      seamFsync(fd);
    } catch (e) {
      aPrimary = e;
      aHadErr = true;
    } finally {
      aPrimary = closeChecked(fd, aPrimary, aHadErr); // g6-F2
    }
    if (aHadErr) {
      if (aPrimary instanceof SpoolIoError) throw aPrimary;
      throw spoolIoWrapping(
        aPrimary,
        `finding artifact write failed — admission NEVER acked: `,
      );
    }
    syncPathChain(artDir); // MAJOR-9 + g7-F2: full chain before ack
  }
  // self-check: stored bytes ARE the adjudicated bytes (confirmed /
  // spool / stored / attested digest — ONE byte-string).
  const storedDigest = createHash("sha256").update(readbackBytes(artifactPath, "owner finding artifact")).digest("hex");
  if (storedDigest !== payload.draftSha256) {
    // post-write identity failure is an integrity fault territory,
    // never a silent accept:
    throw new Error(`findingRef artifact digest ${storedDigest} diverges from draftSha256 ${payload.draftSha256} immediately after write — integrity fault`);
  }

  const finding: AuditFinding = {
    schema: "tre-supervisor/1",
    id,
    ts: now,
    episodeId,
    taskId: payload.taskId,
    kind: "audit-finding",
    cycle: payload.cycle, // act payload is the SOLE source (v9 R4-C3-1)
    origin: "owner",
    producer,
    ownerActRef: act.id,
    originRef: null,
    correctionOf,
    route: h["route"] as Route,
    surface: h["surface"] as Surface,
    severity,
    verdictBasis: h["verdictBasis"] as VerdictBasis,
    claim: hClaim,
    claimDigest: storedDigest, // plain sha256 over the artifact bytes
    findingRef: findingRefRel,
    scopeRefs: h["scopeRefs"] as string[],
    repro,
    evidenceRefs: h["evidenceRefs"] as string[],
    cureActRef: payload.cureActRef,
    affectedNorm: h["affectedNorm"] as AffectedNorm | null,
  };
  // entry-mode self-check (defense in depth — the record we just
  // built MUST map to owner-act through the table):
  if (validateEntryMode("supervisor", finding) !== "owner-act") {
    throw new Error("internal: built finding fails its own entry-mode check");
  }
  // (11) G2 intake gate on the OWNER-filing path too (g1s2-c1
  // MAJOR-7): a code-fix record failing the gate is refused and
  // JOURNALED as an S5 decision record — never an
  // `audit-filing-intake-refusal`, never an admitted finding (the
  // artifact written above stays UNREFERENCED; a corrected resubmis-
  // sion is a NEW act next cycle).
  if (finding.route === "code-fix") {
    const gated = gateOrJournal(finding, input.normGate, input.gateJournalPath,
      { takenIds: existingIds, extraTaken: [id] },
      { ts: now, episodeId, taskId: payload.taskId });
    if ("journal" in gated) return { status: "refused-gate", journal: gated.journal };
    // G2 pin stamping (O-G2-5): the admitted record is the gate's
    // stamped finding — the sole path by which a digest reaches the
    // durable record; a gate returning a DIFFERENT id/kind is a
    // contract breach, refused loud (never silently admitted).
    if (gated.finding.id !== finding.id || gated.finding.kind !== finding.kind) {
      throw new Error("norm gate returned a finding with a different identity — gate contract breach");
    }
    assertGateStampDiscipline(finding, gated.finding);
    return { status: "applied", finding: gated.finding, artifactPath };
  }
  return { status: "applied", finding, artifactPath };
}

/** Wrapper-free top-level entry (g1s2-c1 MAJOR-1): the
 * malformed-payload case NO LONGER produces a refusal — the typed
 * `MalformedOwnerActError` propagates (see stage (1)). `intakeFiling`
 * is kept as the public entry name: every act intake runs through
 * it, so callers are insulated from stage reshuffles. */
export function intakeFiling(input: FilingAdjudicationInput): FilingAdjudication {
  return adjudicateFiling(input);
}

/* ================= G2-gate stub (MAJOR-7 fold) =====================
 * `NormGate` + `NormGateRefusalJournalEntry` are declared ABOVE (next
 * to `adjudicateFiling`, since both admission paths share them). */

export interface AuditorAdmission {
  episodeId: string;
  taskId: string | null;
  /** the receipt id the submission arrived on (originRef operand) */
  receiptId: string;
  /** the finding candidate as parsed from the submission (no id /
   * claimDigest / findingRef yet — the supervisor mints those) */
  candidate: Omit<AuditFinding, "id" | "claimDigest" | "findingRef"> &
    Partial<Pick<AuditFinding, "id">>;
  now: number;
}

export type AuditorAdmissionResult =
  | { status: "admitted"; finding: AuditFinding; artifactPath: string }
  | { status: "refused-gate"; journal: NormGateRefusalJournalEntry };

/** The CLOSED wire-field set of an `audit-finding` record (the
 * envelope + body field list of §14.10.1 — nothing else may appear;
 * an unknown top-level field is smuggling territory). */
export const AUDIT_FINDING_WIRE_FIELDS = [
  "schema", "id", "ts", "episodeId", "taskId", "kind", "cycle", "origin", "producer",
  "ownerActRef", "originRef", "correctionOf", "route", "surface", "severity",
  "verdictBasis", "claim", "claimDigest", "findingRef", "scopeRefs", "repro",
  "evidenceRefs", "cureActRef", "affectedNorm",
] as const;

/**
 * g1s3-c1 (auditor-path wire strictness): the CLOSED-shape envelope
 * check an untrusted auditor submission must pass BEFORE any other
 * adjudication. The typed interface is compile-time-only; the wire is
 * JSON from an endpoint outside the trust boundary, so EVERY field the
 * record will carry is shape-checked here (the owner-filing path gets
 * the equivalents from the confirmed act + payload + draft-header
 * stages — the auditor path had NO equivalent and admitted a
 * `schema:"tre-supervisor/99"`, `kind:"owner-act"`, negative/NaN
 * `cycle`, foreign `episodeId`, non-array `scopeRefs`, a string
 * `affectedNorm`, malformed ULID operands, and arbitrary unknown
 * fields into durable records). Returns the failure list (empty ⇒
 * conforms). `route`/`surface`/`severity`/`verdictBasis`/`repro`/
 * `claim`/`evidenceRefs` are owned by the vocab + finding-schema
 * floors (not duplicated here); `origin`/`originRef`/`ownerActRef`
 * by the entry-mode + receipt-binding checks.
 */
export function auditorEnvelopeFails(
  candidate: Record<string, unknown>,
  arrival: { episodeId: string; taskId: string | null },
): string[] {
  const fails: string[] = [];
  // Closed envelope: unknown top-level fields refused (the durable
  // record is built by explicit projection, but a smuggling attempt
  // is refused LOUDLY, never silently dropped). `claimDigest` /
  // `findingRef` are supervisor-minted — a candidate carrying them is
  // the same class of attempt.
  for (const k of Object.keys(candidate)) {
    if (!(AUDIT_FINDING_WIRE_FIELDS as readonly string[]).includes(k) ||
        k === "claimDigest" || k === "findingRef") {
      fails.push(`unknown-field:${k}`);
    }
  }
  if (candidate["schema"] !== "tre-supervisor/1") fails.push("schema");
  if (candidate["kind"] !== "audit-finding") fails.push("kind");
  const ts = candidate["ts"];
  if (typeof ts !== "number" || !Number.isFinite(ts) || !Number.isInteger(ts) || ts < 0) {
    fails.push("ts");
  }
  // Arrival binding: the submission is admitted FOR the episode/task
  // it arrived on — a candidate naming a foreign episode is refused
  // (receipt-to-outcome accounting must not be smuggled cross-episode,
  // same doctrine as the receiptId binding below).
  if (typeof candidate["episodeId"] !== "string" || candidate["episodeId"] === "" ||
      candidate["episodeId"] !== arrival.episodeId) {
    fails.push("episodeId");
  }
  if (!(candidate["taskId"] === null ||
        (typeof candidate["taskId"] === "string" && candidate["taskId"] !== "")) ||
      candidate["taskId"] !== arrival.taskId) {
    fails.push("taskId");
  }
  // `cycle` parity with the owner payload check (>=0 integer, v9
  // R4-C3-1): the act payload is the sole source there; the auditor
  // candidate is that path's sole source here.
  const cycle = candidate["cycle"];
  if (typeof cycle !== "number" || !Number.isInteger(cycle) || cycle < 0) {
    fails.push("cycle");
  }
  // Producer: closed 3-field shape, each null-or-string (records.ts
  // `Producer`); extra producer keys are the same smuggling class.
  const p = candidate["producer"];
  if (p === null || typeof p !== "object" || Array.isArray(p) ||
      Object.keys(p).length !== 3 ||
      ["endpoint", "model", "sessionId"].some(
        (k) => (p as Record<string, unknown>)[k] !== null &&
               typeof (p as Record<string, unknown>)[k] !== "string",
      )) {
    fails.push("producer");
  }
  // Lineage operands: null or ULID-shaped id (§14.10.1 — the wire
  // operand for a record id is a ULID; the owner path resolves the
  // operand against the prefix, the auditor path has none, so the
  // shape pin is all intake can decide here).
  for (const f of ["correctionOf", "cureActRef"] as const) {
    const v = candidate[f];
    if (!(v === null || (typeof v === "string" && isUlid(v)))) fails.push(f);
  }
  // scopeRefs validate against the §14.14.1 closed shape (GR-a, G5
  // step 1 — parity flip with the owner header path, mapping
  // intake-seam finding 3: BOTH paths flip or one keeps accepting
  // absolute paths, `..`, and globs). This path's refusal semantics
  // are PRESERVED: the variant's `fails.push("scopeRefs")`
  // aggregation.
  const sr = candidate["scopeRefs"];
  if (validateScopeRefs(sr).ok === false) fails.push("scopeRefs");
  // originRef: closed per-variant shape with EXACT keys (the `producer`
  // trio carries the same excess-key pin, g1s3-c1). G5 widening
  // (intake-seam C2-F1/C7-F2): the intake member is now the closed
  // alternative — the DIRECT 2-key form XOR the 3-key DEFERRED form
  // with viaDeferralId REQUIRED non-null (schema:11184 tail rule; the
  // ACTIVE-TAIL value binding runs after this shape pin, below).
  // Anything else (extra keys, missing receiptId, wrong origin) is
  // the same smuggling class. The value binding to the arrival
  // receipt is checked in `admitAuditorFinding` (MAJOR-6); this is
  // the SHAPE pin.
  const or = candidate["originRef"];
  if (!validateOriginRefShape(or)) {
    fails.push("originRef");
  }
  // affectedNorm: null or {doc,anchor strings; sha256 absent|null|
  // string} — parity with the owner header check.
  const an = candidate["affectedNorm"];
  if (!(an === null || (
    typeof an === "object" && an !== null && !Array.isArray(an) &&
    typeof (an as AffectedNorm).doc === "string" &&
    typeof (an as AffectedNorm).anchor === "string" &&
    ((an as { sha256?: unknown }).sha256 === undefined ||
      (an as { sha256?: unknown }).sha256 === null ||
      typeof (an as { sha256?: string }).sha256 === "string")
  ))) {
    fails.push("affectedNorm");
  }
  // `id`: the interface tolerates a caller-supplied one (wire
  // tolerance for submissions that echo the envelope); the supervisor
  // ALWAYS mints its own — a present id must at least be ULID-shaped,
  // it is never used.
  if ("id" in candidate && !(typeof candidate["id"] === "string" && isUlid(candidate["id"]))) {
    fails.push("id");
  }
  return fails;
}

/**
 * Auditor-intake admission with the G2-gate stub on the SAME path:
 * g1s3-c1 CLOSED-envelope shape FIRST (untrusted wire), then vocab
 * validation (NDR-t), entry-mode validation (NDR-a — an auditor
 * endpoint may only produce auditor-intake mode) + the receipt
 * binding, the finding-schema floor, the NDR-b severity floor, the
 * artifact bounds (g1s3-c2), claimDigest + artifact over the
 * finding's cited bytes, then the gate — ONLY for `route:"code-fix"`
 * records (G2 gates intake, never re-routes, so only code-fix records
 * can fail it; the gate MAY stamp norm identity/digest onto the admitted
 * record — §14.11.4 O-G2-5 — and never changes route or identity). A refused
 * line: journaled, never an `audit-finding`; a corrected resubmission
 * is a NEW record next cycle.
 */
export function admitAuditorFinding(
  episodeDir: string,
  input: AuditorAdmission,
  opts: {
    takenIds: ReadonlySet<string>;
    /** the finding's full-prose artifact bytes (evidence content the
     * submission carries; claimDigest binds them) */
    artifactBytes: Buffer;
    normGate: NormGate;
    journalPath: string;
  },
): AuditorAdmissionResult {
  const { candidate } = input;
  // g1s3-c1: CLOSED-shape envelope check FIRST — an untrusted wire
  // submission is shape-checked before any vocabulary/floor/gate work
  // (see `auditorEnvelopeFails`).
  const env = auditorEnvelopeFails(
    candidate as unknown as Record<string, unknown>,
    { episodeId: input.episodeId, taskId: input.taskId },
  );
  if (env.length > 0) {
    throw new IntakeInputError(
      `auditor submission fails the closed envelope shape: ${env.join(", ")}`,
    );
  }
  // NDR-t on the candidate's classified fields:
  const vf = vocabValidate({
    route: candidate.route,
    surface: candidate.surface,
    severity: candidate.severity,
    verdictBasis: candidate.verdictBasis,
    repro: candidate.repro,
  });
  if (vf.length > 0) {
    throw new IntakeInputError(
      `auditor submission fails the closed vocabulary: ${vf.map((f) => `${f.field}=${JSON.stringify(f.value)}`).join(", ")}`,
    );
  }
  // NDR-a: the candidate must map to auditor-intake for an auditor
  // endpoint (origin/originRef/ownerActRef triple + actor).
  const mode = validateEntryMode("auditor-endpoint", candidate);
  if (mode !== "auditor-intake") {
    throw new IntakeInputError(
      "an auditor endpoint may only produce auditor-intake mode records (NDR-a)",
    );
  }
  // g1s2-c1 MAJOR-6 (NDR-a): the PROOF of auditor intake is the
  // submission's RECEIPT — the candidate's `originRef.receiptId` is
  // BOUND to the receipt the intake says the submission arrived on.
  // A candidate naming another receipt is refused: receipt-to-
  // outcome accounting must not be smuggled through the payload.
  if (candidate.originRef === null || candidate.originRef.origin !== "intake" ||
      candidate.originRef.receiptId !== input.receiptId) {
    throw new IntakeInputError(
      `candidate originRef.receiptId (${
        candidate.originRef !== null && candidate.originRef.origin === "intake"
          ? candidate.originRef.receiptId
          : "<not-an-intake-ref>"
      }) does not name the arrival receipt (${input.receiptId}) — NDR-a receipt binding`,
    );
  }
  // g1s2-c1 MAJOR-5 (NDR-b/§14.10.1): the SHARED finding-schema
  // floor — claim bound/shape, ≥1 evidenceRefs, complete repro wire
  // shape — applies to auditor intake exactly as to owner filing.
  const floor = findingSchemaFloorFails({
    claim: candidate.claim,
    evidenceRefs: candidate.evidenceRefs,
    repro: candidate.repro,
  });
  if (floor.length > 0) {
    throw new IntakeInputError(
      `auditor submission fails the finding-schema floor: ${floor.join(", ")}`,
    );
  }
  // NDR-b severity floor (route-free, every producer):
  if (!isFindingReproSatisfied({ severity: candidate.severity, repro: candidate.repro })) {
    throw new IntakeInputError(
      "a non-minor auditor finding with repro.kind:\"none\" is refused at intake (NDR-b)",
    );
  }
  // g1s3-c2 (durability & read-boundary): the artifact is the finding's
  // REQUIRED full-prose artifact (§14.10.1 R5-A) written into the
  // episode dir from UNTRUSTED endpoint bytes — it is capped to the
  // SAME 16 KiB draft cap the owner path enforces (uncapped bytes were
  // a disk-exhaustion vector: a 16 MiB submission admitted while an
  // owner draft of the same content could not exist) and refused EMPTY
  // (a zero-byte artifact is no prose; its digest would bind nothing).
  if (opts.artifactBytes.length === 0) {
    throw new IntakeInputError("artifactBytes is empty — the findingRef artifact is a REQUIRED full-prose artifact (§14.10.1 R5-A); refused at input, nothing written");
  }
  if (opts.artifactBytes.length > DRAFT_CAP_BYTES) {
    throw new IntakeInputError(
      `artifactBytes is ${opts.artifactBytes.length} bytes > the ${DRAFT_CAP_BYTES}-byte draft cap — the same input cap the owner path enforces; refused at input, nothing written`,
    );
  }
  const id = mintFindingId(opts.takenIds);
  const findingRefRel = path.join("findings", id);
  const artifactPath = path.join(episodeDir, findingRefRel);
  {
    const artDir = path.dirname(artifactPath);
    // g7-F2/F6 (terra cycle 1): full-chain durable creation; open
    // rides the retryable channel (see the owner-path note).
    mkdirEnsured(artDir);
    let fd: number;
    try {
      fd = openSync(artifactPath, "wx");
    } catch (e) {
      throw spoolIoWrapping(
        e,
        `auditor artifact: could not open "${artifactPath}" for exclusive write: `,
      );
    }
    let aPrimary: unknown = null;
    let aHadErr = false;
    try {
      writeFully(fd, opts.artifactBytes); // g6-F3
      seamFsync(fd);
    } catch (e) {
      aPrimary = e;
      aHadErr = true;
    } finally {
      aPrimary = closeChecked(fd, aPrimary, aHadErr); // g6-F2
    }
    if (aHadErr) {
      if (aPrimary instanceof SpoolIoError) throw aPrimary;
      throw spoolIoWrapping(
        aPrimary,
        `auditor artifact write failed — admission NEVER acked: `,
      );
    }
    syncPathChain(artDir); // MAJOR-9 + g7-F2: full chain before ack
  }
  const finding: AuditFinding = {
    ...candidate,
    id,
    // g1s4-c5 (envelope-field sources, §14.10.1 v9): `id`/`ts`/
    // `episodeId`/`findingRef`/`claimDigest` are SUPERVISOR-MINTED at
    // intake — an untrusted endpoint must not stamp its own admission
    // timestamp (a skewed clock reorders durable history). The
    // arrival-supplied `now` is the authority; the candidate's `ts`
    // passed the closed-shape check but never reaches the record.
    ts: input.now,
    claimDigest: createHash("sha256").update(readbackBytes(artifactPath, "auditor finding artifact")).digest("hex"),
    findingRef: findingRefRel,
  };

  if (finding.route === "code-fix") {
    const gated = gateOrJournal(finding, opts.normGate, opts.journalPath,
      { takenIds: opts.takenIds, extraTaken: [id] },
      { ts: input.now, episodeId: input.episodeId, taskId: input.taskId });
    if (!("journal" in gated)) {
      if (gated.finding.id !== finding.id || gated.finding.kind !== finding.kind) {
        throw new Error("norm gate returned a finding with a different identity — gate contract breach");
      }
      assertGateStampDiscipline(finding, gated.finding);
      return { status: "admitted", finding: gated.finding, artifactPath };
    }
    const journal = gated.journal;
    if (true) {
      // The refused record NEVER becomes an `audit-finding`: the
      // artifact written above is UNREFERENCED by any record and the
      // caller receives NO finding — only the journal entry.
      return { status: "refused-gate", journal };
    }
  }
  return { status: "admitted", finding, artifactPath };
}

/* ================= NDR-r — re-filing identity ====================== */

/**
 * NDR-r case (2): a NEW confirmed act over identical draft bytes is a
 * NEW filing ATTEMPT with a NEW effect id — NEVER refused as
 * duplicate INTENT (duplicate intent is not a validation concept) —
 * but FULLY subject to every ordinary intake rule on its own content.
 * This is a delegation pin, not a parallel path: the attempt runs the
 * SAME `intakeFiling` adjudication (success ⇒ a SEPARATE
 * `audit-finding`; e.g. a resubmitted correction draft is refused
 * `correction-ambiguity` by lineage linearity per NDR-n). Case (1)
 * (same act id redelivered) is idempotent at the S5 transport layer
 * (s5log.ts), and case (3) (same act id, DIVERGENT bytes) is refused
 * there as replay-integrity — the act's bytes are pinned by its
 * `draftSha256` and re-digest-checked on every redelivery (NDR-r
 * owns this outright per v24 R5-C17-2; NDR-i governs withdrawal
 * only). Spool dedup is STORAGE dedup with no disposition meaning:
 * two successful filings of identical bytes are DISTINCT findings
 * (`rejected-duplicate` linking is the normal disposition path).
 */
export function refileAttempt(input: FilingAdjudicationInput): FilingAdjudication {
  return intakeFiling(input);
}

/* ================= drift resolution operand helpers ================ */

/**
 * A drift refusal is TERMINAL FOR THE ACT (empty effect set —
 * "empty-by-refusal": the act never becomes owed work and never
 * resolves by re-confirmation) and is cleared ONLY by a
 * `filing-drift-resolution` owner-act op naming (refusedActId,
 * refusalRecordId) — the dedup key (v15 R5-C9-3), `refiled` binding a
 * LATER APPLIED audit-filing act whose claim is NDR-c-equal, or
 * `withdrawn` (always admissible). This helper validates that the
 * resolution operands name a REAL drift refusal of the named act;
 * full op adjudication (liveness, one-per-drift) lands with
 * `faults.ts` (step 5).
 */
export function driftResolutionOperandsValid(
  refusal: AuditFilingIntakeRefusal,
  operands: { refusedActId: string; refusalRecordId: string },
): boolean {
  return (
    refusal.diagnosticCode === "owner-filing-draft-drift" &&
    operands.refusedActId === refusal.refusedActId &&
    operands.refusalRecordId === refusal.id
  );
}

/* ================= G5 step 1 — the deferral drain producer ==========
 * (mapping C4-F1/C4-F3: the refusal WIRE, its PRODUCER, and its
 * admission vectors are step-1 work — the seam is not claimed closed
 * on the filing shape alone.)
 *
 * The drain of a DEFERRED submission that resolves to a refusal
 * constructs the ninth G5 wire kind (`audit-filing-deferral-refusal`)
 * with the CHAIN TAIL it drained (the producer passes the deferral
 * chain view; `validateActiveTailCitation` pins the citation before
 * the record is built — the refusal's `viaDeferralId` IS the tail,
 * so an admitted record can never cite stale lineage). Per C6-F1 the
 * three-class receipt/outcome/filing table (docs/11:8432–8436)
 * applies UNCHANGED through a deferral:
 *   transport        ⇒ refused on the RECEIPT itself — this producer
 *                      REFUSES to build the record (no derived
 *                      filing, no ninth-kind record);
 *   parse-or-schema  ⇒ this record (diagnosticCode "malformed-input")
 *                      + the derived human-review filing;
 *   policy           ⇒ this record (policy code, COMPLETE validated
 *                      payload inline + pinned schema version) + the
 *                      deterministic derived filing;
 *   valid            ⇒ filed — not this producer's job.
 * The derived filing itself is the supervisor-derived record (the
 * shipped `originRef {origin:"supervisor-derived", fromRefusalId}`
 * union member — NO widening needed, C7-F1); `buildDerivedFilingSeed`
 * below emits the (id, originRef) pair the filing append binds, so
 * the deferral→outcome chain is checkable end to end across refusal
 * + derived filing. */

/** The intake schema versions THIS reader knows (C9-F1: a refusal
 * pinning a version newer than the reader knows ⇒ FAIL CLOSED —
 * unknown-newer is never silently accepted; §14.11.4 "the PINNED
 * schema version, not the then-current one"). */
export const KNOWN_INTAKE_SCHEMA_VERSIONS: readonly string[] = Object.freeze([
  "tre-finding/1",
] as const);

export function knowsIntakeSchemaVersion(v: string): boolean {
  return (KNOWN_INTAKE_SCHEMA_VERSIONS as readonly string[]).includes(v);
}

/** SHAPE validation of a deferral-refusal's class-specific
 * evidence (the wire check the gate/drain runs BEFORE admitting the
 * record; the exclusive class partition itself is
 * `deferralRefusalClassOf` in records.ts — a record failing it is
 * malformed, fail closed). Returns the failure list (empty ⇒
 * conforms). */
/** The closed field set of `DeferredFilingPayload` (records.ts) —
 * the binding loop's domain (C2-5 fix, audit cycle 2). */
const DEFERRED_PAYLOAD_FIELDS = [
  "findingRef",
  "claim",
  "severity",
  "route",
  "surface",
  "scopeRefs",
  "affectedNorm",
  "evidenceRefs",
  "verdictBasis",
  "repro",
  "origin",
] as const;

/** Deterministic deep serialization for the payload↔line binding
 * (key-sorted so object key ORDER on the wire is irrelevant;
 * `undefined` and missing converge to one sentinel).
 * C3-2 fix (audit cycle 3): TOTAL function — never throws and
 * never collides on non-JSON values: cycles get a sentinel (a
 * parsed line can never contain one ⇒ the pair can only match if
 * the payload side is equally cyclic, which still fails the shape
 * screens), BigInt/function/symbol get sentinels (never equal a
 * JSON value), and non-finite numbers (NaN/Infinity — NOT valid
 * JSON, and `JSON.stringify(NaN)` collides with null) get their
 * own sentinel so they can never bind a `null` line value.
 * C4-1 fix (audit cycle 4, F1): the three non-finite numbers get
 * DISTINCT sentinels — `JSON.parse("1e400")` yields Infinity, and
 * one shared sentinel let an in-memory NaN bind a parsed Infinity
 * line value (defense in depth: `jsonWireSafe` already rejects
 * every non-finite PAYLOAD value before binding runs).
 * C4-2 fix (audit cycle 4, M1): objects are walked through
 * PROPERTY DESCRIPTORS — an enumerable own GETTER is never
 * invoked (sentinel), so a throwing accessor fails closed instead
 * of propagating; symbol own keys and non-enumerable own props get
 * a sentinel no JSON-parsed tree can ever equal. */
function canonStable(v: unknown, seen?: Set<object>): string {
  if (v === undefined) return "\u0000undef";
  const t = typeof v;
  if (t === "bigint") return "\u0000bigint:" + (v as bigint).toString();
  if (t === "function" || t === "symbol") return "\u0000callable";
  if (t === "number") {
    if (Number.isFinite(v)) return JSON.stringify(v) as string;
    return v === Number.NaN ? "\u0000num:NaN" : (v as number) > 0 ? "\u0000num:Infinity" : "\u0000num:-Infinity";
  }
  if (t !== "object" || v === null) return JSON.stringify(v) as string;
  const o = v as object;
  const s = seen ?? new Set<object>();
  if (s.has(o)) return "\u0000cycle";
  s.add(o);
  try {
    if (Array.isArray(o)) {
      // JSON arrays: index data props only; extra own props or
      // holes (sparse) get the nondata sentinel via length check
      // (handled BEFORE the descriptor-exactness walk — a plain
      // array's own `length` is non-enumerable by design).
      if (Object.keys(o).length !== (o as unknown[]).length) return "\u0000nondata";
      return "[" + (o as unknown[]).map((x) => canonStable(x, s)).join(",") + "]";
    }
    const keys = Reflect.ownKeys(o);
    if (keys.some((k) => typeof k !== "string")) return "\u0000symbols";
    const names = (keys as string[]).sort();
    const descs = Object.getOwnPropertyDescriptors(o);
    if (names.some((k) => { const d = descs[k]; return d === undefined || !d.enumerable || !("value" in d); })) {
      return "\u0000nondata";
    }
    return "{" + names.map((k) => JSON.stringify(k) + ":" + canonStable(descs[k]!.value, s)).join(",") + "}";
  } finally {
    s.delete(o);
  }
}

/** C4-1 fix (audit cycle 4): a policy payload must be
 * JSON-WIRE-SAFE — every value must survive the JSON round trip
 * the derived filing's persistence performs, unchanged. Rejects
 * non-finite numbers (NaN/±Infinity persist as `null` — a record
 * whose persisted bytes disagree with the value it was accepted
 * on), bigint/function/symbol, cycles, symbol keys, accessors, and
 * non-enumerable own props (the same exact-data discipline as
 * validateOriginRefShape). Walked via DESCRIPTORS: getters are
 * refused, never invoked (C4-2).
 * C5 fixes (audit cycle 5, the confirming re-audit):
 * - F1: only PLAIN shapes — every object's prototype must be
 *   Object.prototype/null and every array's EXACTLY
 *   Array.prototype. An inherited `toJSON` (or any inherited
 *   getter) therefore REFUSES the payload — and every read the
 *   shape/binding code performs afterward can only answer from
 *   own data (no prototype interception, no serialization
 *   divergence).
 * - F2: arrays own EXACTLY their indices + `length`, each index an
 *   enumerable data descriptor — non-enumerable/symbol/extra own
 *   props refuse (serialization drops them; holes refuse).
 * - F3: the screen runs BEFORE any field read of the payload (see
 *   the policy arm); with plain prototypes + own-data verified
 *   recursively, no later read can invoke a getter or throw.
 * - F4: an own value of `undefined` refuses — JSON serialization
 *   DROPS the property (accepted shape ≠ durable bytes).
 * - C6-F2 (audit cycle 6): the built-in intrinsics Object.prototype
 *   and Array.prototype are checked for a `toJSON` own prop — a
 *   polluted intrinsic makes stringify diverge for ANY plain object
 *   while the identity check still passes; while pollution is
 *   present the screen refuses everything (fail closed). */
function jsonWireSafe(v: unknown, seen: Set<object>): boolean {
  const t = typeof v;
  if (t === "bigint" || t === "function" || t === "symbol") return false;
  if (t === "number") return Number.isFinite(v as number);
  if (t === "undefined") return false; // C5-F4
  if (t !== "object" || v === null) return true; // string, boolean, null
  if (seen.has(v as object)) return false; // cycle
  seen.add(v as object);
  try {
    const o = v as object;
    const proto = Object.getPrototypeOf(o);
    // C6-F2 (audit cycle 6): a MUTATED built-in prototype (e.g.
    // Object.prototype.toJSON = ..., the Firefox-era
    // Array.prototype.toJSON attack) makes JSON.stringify produce
    // bytes the own-key walk never predicted — while the prototype
    // IDENTITY check below still passes (proto === the same, now
    // polluted, intrinsic). Refuse while the intrinsic carries a
    // `toJSON` of ANY kind (data or accessor): this is the exact
    // serialization-divergence class the screen exists to close.
    if (Object.getOwnPropertyDescriptor(Object.prototype, "toJSON") !== undefined) return false;
    if (Array.isArray(o)) {
      if (proto !== Array.prototype) return false; // C5-F1
      if (Object.getOwnPropertyDescriptor(Array.prototype, "toJSON") !== undefined) return false; // C6-F2
      // C5-F2: own keys are EXACTLY indices + length.
      const keys = Reflect.ownKeys(o);
      if (keys.some((k) => typeof k !== "string")) return false;
      const names = keys as string[];
      if (names.length !== (o as unknown[]).length + 1) return false;
      const descs = Object.getOwnPropertyDescriptors(o);
      if (!names.includes("length")) return false;
      for (let i = 0; i < (o as unknown[]).length; i++) {
        const d = descs[String(i)];
        if (d === undefined || !d.enumerable || !("value" in d)) return false;
        if (!jsonWireSafe(d.value, seen)) return false;
      }
      return true;
    }
    if (proto !== Object.prototype && proto !== null) return false; // C5-F1
    const keys = Reflect.ownKeys(o);
    if (keys.some((k) => typeof k !== "string")) return false;
    const descs = Object.getOwnPropertyDescriptors(o);
    for (const k of keys as string[]) {
      const d = descs[k];
      if (d === undefined || !d.enumerable || !("value" in d)) return false;
      if (d.value === undefined) return false; // C5-F4
      // C6-1 (cycle-6 self-audit fold of C5-F1's remaining class):
      // an OWN enumerable `toJSON` (legal on null-proto / plain-
      // proto objects) is invoked by JSON.stringify — the accepted
      // value would persist bytes produced by attacker code, so it
      // is refused like an accessor.
      if (k === "toJSON") return false;
      if (!jsonWireSafe(d.value, seen)) return false;
    }
    return true;
  } finally {
    seen.delete(v as object);
  }
}

/** C6-F3 (audit cycle 6): the screen's ENTRY point — one try/catch
 * around the recursive walk, so a Proxy whose getPrototypeOf /
 * getOwnPropertyDescriptor(s) / ownKeys trap THROWS refuses the
 * value instead of propagating (proxies never survive JSON.parse;
 * this is belt discipline for in-memory callers). */
function jsonWireSafeTop(v: unknown): boolean {
  try {
    return jsonWireSafe(v, new Set());
  } catch {
    return false;
  }
}

/** C6-F3 (audit cycle 6): exported entry wrapper — a hostile
 * IN-MEMORY record (throwing getter on one of the record's own
 * fields, an exotic Proxy whose trap throws) never propagates out
 * of the check: any exception escaping the body IS a wire failure
 * (`record-hostile`). A ledger record arrives from our own
 * producer (plain own fields) or JSON.parse of the ledger (which
 * cannot carry accessors or proxies), so this is the exported
 * boundary's documented fail-closed guarantee — the audit-cycle-3
 * "never throws on an in-memory input" contract now holds for the
 * RECORD itself, not just the payload. */
export function deferralRefusalWireFails(
  r: Pick<
    AuditFilingDeferralRefusal,
    | "id" | "submissionId" | "originRef" | "diagnosticCode"
    | "derivedFindingId" | "rawBlobRef" | "intakeError"
    | "sourcePayload" | "intakeSchemaVersion"
  >,
  rawLineBytes: Buffer,
): string[] {
  try {
    return deferralRefusalWireFailsInner(r, rawLineBytes);
  } catch {
    return ["record-hostile"];
  }
}

function deferralRefusalWireFailsInner(
  r: Pick<
    AuditFilingDeferralRefusal,
    | "id"
    | "submissionId"
    | "originRef"
    | "diagnosticCode"
    | "derivedFindingId"
    | "rawBlobRef"
    | "intakeError"
    | "sourcePayload"
    | "intakeSchemaVersion"
  >,
  rawLineBytes: Buffer,
): string[] {
  const fails: string[] = [];
  if (typeof r.submissionId !== "string" || r.submissionId === "") fails.push("submissionId");
  // 3-key lineage form ONLY on this kind (the DIRECT 2-key form
  // never appears; C7-F2 requires viaDeferralId non-null ULID).
  if (
    !(
      validateOriginRefShape(r.originRef) &&
      r.originRef.origin === "intake" &&
      Object.hasOwn(r.originRef, "viaDeferralId")
    )
  ) {
    fails.push("originRef");
  }
  if (typeof r.diagnosticCode !== "string" || r.diagnosticCode === "") fails.push("diagnosticCode");
  // C2-4 fix (audit cycle 2): the ONE identity formula is BINDING —
  // schema:6729 "any record claiming a follow-up id not equal to the
  // formula output is malformed". Shape alone let a forged
  // derivedFindingId through.
  if (
    typeof r.derivedFindingId !== "string" ||
    r.derivedFindingId !== derivedFindingIdFor(r.id)
  ) {
    fails.push("derivedFindingId-formula");
  }
  // rawBlobRef: content-addressed path over the RAW LINE BYTES
  // (hash domain = the exact received line, §14.11.4 "what bytes").
  const m = /^submissions\/([0-9a-f]{64})\.json$/.exec(r.rawBlobRef);
  if (m === null) {
    fails.push("rawBlobRef");
  } else if (m[1] !== createHash("sha256").update(rawLineBytes).digest("hex")) {
    fails.push("rawBlobRef-digest");
  }
  // Class partition (C6-F1/C9-F2), checked GRANULARLY so a
  // violation names the field: "malformed-input" ⇒ intakeError
  // required, payload+pinned version null; any other code ⇒ payload
  // + pinned version required, intakeError null. (The exclusive
  // `deferralRefusalClassOf` discriminator is exactly this
  // partition; failing it here is failing the shape.)
  if (r.diagnosticCode === "malformed-input") {
    // C5-F3 same-class guard (audit cycle 5) + C6-F1 (audit cycle
    // 6): the error object gets the SAME wire-safety screen as the
    // policy payload — a custom prototype (inherited toJSON), a
    // non-enumerable own extra, or an accessor would persist bytes
    // that differ from the accepted value (the pre-fold descriptor
    // walk checked message/code but smuggled exactly those). After
    // the screen, every own key is an enumerable data descriptor
    // and the prototype is plain, so the reads below answer from
    // own data only.
    const e = r.intakeError;
    if (
      e === null || typeof e !== "object" || Array.isArray(e) ||
      !jsonWireSafeTop(e) ||
      Object.keys(e).length !== 2
    ) {
      fails.push("intakeError");
    } else {
      const eDescs = Object.getOwnPropertyDescriptors(e);
      const eField = (k: "message" | "code"): unknown => {
        const d = eDescs[k];
        return d !== undefined && d.enumerable && "value" in d ? d.value : undefined;
      };
      const eMsg = eField("message");
      const eCode = eField("code");
      if (
        typeof eMsg !== "string" || eMsg === "" ||
        typeof eCode !== "string" || eCode === ""
      ) {
        fails.push("intakeError");
      }
    }
    if (r.sourcePayload !== null) fails.push("sourcePayload");
    if (r.intakeSchemaVersion !== null) fails.push("intakeSchemaVersion");
  } else {
    if (r.intakeError !== null) fails.push("intakeError");
    const p = r.sourcePayload;
    // C2-3 (audit cycle 2): `== null` catches BOTH null and
    // undefined — a key MISSING on a JSON-parsed record must fail
    // closed, not dereference (mirrors deferralRefusalClassOf's M9
    // strict-null contract on the required side).
    if (p == null) {
      fails.push("sourcePayload");
    } else if (!jsonWireSafeTop(p)) {
      // C4-1 (audit cycle 4) / C5-F3 (audit cycle 5): the wire-safe
      // screen runs BEFORE any field read of the payload — with
      // plain prototypes + own-data descriptors verified
      // recursively, every read below answers from own data only
      // (no accessor can throw, no inherited toJSON can rewrite
      // what persists). A payload failing the screen is malformed
      // whole; its fields are not inspected.
      fails.push("sourcePayload-wire-safe");
    } else {
      // The COMPLETE validated payload: every field the derived
      // filing needs (C8-F2), shape-checked against the finding
      // floors the drain already applied (claim + ≥1 evidenceRefs +
      // repro wire shape are payload-independent here; the drain
      // re-validates the FULL record against the PINNED version).
      if (typeof p.findingRef !== "string" || p.findingRef === "") fails.push("sourcePayload.findingRef");
      if (typeof p.claim !== "string" || p.claim === "") fails.push("sourcePayload.claim");
      if (!Array.isArray(p.scopeRefs) || validateScopeRefs(p.scopeRefs).ok === false) fails.push("sourcePayload.scopeRefs");
      if (!Array.isArray(p.evidenceRefs) || p.evidenceRefs.length === 0 ||
          p.evidenceRefs.some((x) => typeof x !== "string")) fails.push("sourcePayload.evidenceRefs");
      if (!(p.affectedNorm === null || (
        typeof p.affectedNorm === "object" && p.affectedNorm !== null && !Array.isArray(p.affectedNorm) &&
        typeof p.affectedNorm.doc === "string" && typeof p.affectedNorm.anchor === "string"
      ))) fails.push("sourcePayload.affectedNorm");
      // C3-1 fix (audit cycle 3, F1): MEMBERSHIP is checked
      // EXPLICITLY — isRouteSurfaceValid alone passes a MISSING
      // route/surface (`!(undefined===... )` is true), and the
      // binding loop compares undefined-with-undefined (equal on
      // both sides), so a record missing BOTH vocab fields on the
      // payload AND the line used to sail through. Absent is not a
      // member of a closed set.
      if (
        !(typeof p.route === "string" && (ROUTE_CLOSED_SET as readonly string[]).includes(p.route)) ||
        !(typeof p.surface === "string" && (SURFACE_CLOSED_SET as readonly string[]).includes(p.surface)) ||
        !isRouteSurfaceValid(p.route, p.surface)
      ) {
        fails.push("sourcePayload.vocab");
      }
      if (!(typeof p.severity === "string" && (SEVERITY_CLOSED_SET as readonly string[]).includes(p.severity))) {
        fails.push("sourcePayload.vocab");
      }
      // C2-5 fix (audit cycle 2, F5): the payload is BOUND to the
      // source line — every declared payload field must deep-equal
      // the same value in the parsed raw line (at its root, or under
      // its `payload` member for enveloped wires). Pre-fix, an
      // unrelated shape-valid payload rode a line that never
      // carried it (policy replay would reconstruct a filing from
      // bytes that never said it). The wire-safe screen ALREADY ran
      // above (C5-F3), so `p` reads are plain-own-data by here.
      let lineRoot: Record<string, unknown> | null = null;
      try {
        const parsed: unknown = JSON.parse(rawLineBytes.toString("utf8"));
        if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
          const inner = (parsed as { payload?: unknown }).payload;
          lineRoot =
            inner !== null && typeof inner === "object" && !Array.isArray(inner)
              ? (inner as Record<string, unknown>)
              : (parsed as Record<string, unknown>);
        }
      } catch {
        /* unparseable line ⇒ lineRoot stays null ⇒ binding fails */
      }
      if (lineRoot === null) {
        fails.push("sourcePayload-binding");
      } else {
        for (const k of DEFERRED_PAYLOAD_FIELDS) {
          if (canonStable(lineRoot[k]) !== canonStable((p as unknown as Record<string, unknown>)[k])) {
            fails.push(`sourcePayload-binding.${k}`);
          }
        }
      }
    }
    if (typeof r.intakeSchemaVersion !== "string" || !knowsIntakeSchemaVersion(r.intakeSchemaVersion)) {
      // C9-F1 fail-closed: unknown/newer pinned versions refuse.
      fails.push("intakeSchemaVersion");
    }
  }
  return fails;
}

/** Input to the drain producer: everything the drain holds when it
 * resolves a deferred submission to a refusal. `tail` is the ACTIVE
 * chain tail the drain read (the chain view is passed for the
 * tail-binding check — the producer does NOT trust the caller's
 * claim; it re-derives via `validateActiveTailCitation`). */
export interface DeferralRefusalDrainInput {
  episodeId: string;
  submissionId: string;
  /** the ORIGINAL receipt of the deferred submission (the chain's
   * receiptId — resets retain it, schema v11 c9-M13) */
  receiptId: string;
  /** diagnosticCode: "malformed-input" ⇒ parse-or-schema; any other
   * code ⇒ policy (transport NEVER reaches this producer) */
  diagnosticCode: string;
  /** the EXACT received line (raw-blob hash domain) */
  rawLineBytes: Buffer;
  /** parse-or-schema ONLY: the structured intake error verbatim */
  intakeError?: { message: string; code: string } | null;
  /** policy ONLY: the complete validated payload */
  sourcePayload?: DeferredFilingPayload | null;
  /** policy ONLY: the PINNED intake schema version (recorded at
   * receipt — the reader fails closed on a version it does not know) */
  intakeSchemaVersion?: string | null;
  now: number;
  /** the submission-deferral chain view (append order) for the
   * active-tail binding */
  chain: readonly DeferralChainEntry[];
}

export type DeferralRefusalDrainResult =
  | { status: "refused-transport" }
  | { status: "tail-invalid"; reason: string }
  | {
      status: "wire-invalid";
      fails: string[];
      /** the would-be record (for diagnostics only — NEVER append) */
      partial: Omit<AuditFilingDeferralRefusal, "id">;
    }
  | { status: "produced"; refusal: AuditFilingDeferralRefusal };

/**
 * The drain producer (mapping step 1: `intake.ts`/drain constructs
 * `audit-filing-deferral-refusal` with the chain tail it drained).
 * Order of operations (each failure refuses, nothing durable):
 *  1. transport guard (C6-F1): "transport" diagnosticCode never
 *     produces this record — refused on the receipt itself;
 *  2. ACTIVE-TAIL binding: `validateActiveTailCitation` over the
 *     chain view — a non-tail/stale/broken/branched chain refuses
 *     the drain outcome (the caller surfaces needs-owner; no
 *     record is built on stale lineage);
 *  3. class-specific evidence + raw-bytes digest wire check;
 *  4. record construction with `derivedFindingId` = the schema:6729
 *     formula over the minted refusal id (the derived filing's
 *     identity is DETERMINISTIC from here — `buildDerivedFilingSeed`
 *     re-derives it after the refusal's append is durable, the
 *     crash-atomic protocol's commit point).
 */
export function produceDeferralRefusal(
  input: DeferralRefusalDrainInput,
  opts: { takenIds: ReadonlySet<string> },
): DeferralRefusalDrainResult {
  // (1) transport never drains to this kind.
  if (input.diagnosticCode === "transport" || input.diagnosticCode === "transportError") {
    return { status: "refused-transport" };
  }
  // (2) active-tail binding — the DRAIN resolves the chain and
  // cites the tail it derived (validateActiveTailCitation re-checks
  // the whole view: a broken/branched chain or a receipt mismatch
  // refuses the drain outcome; no record on stale lineage).
  const resolved = resolveChain(input.chain, input.submissionId);
  if (resolved.ok === false) {
    return { status: "tail-invalid", reason: resolved.reason };
  }
  const tailCheck = validateActiveTailCitation(
    {
      // F1 (audit of daee2af): the drained episode is part of the
      // citation — a chain view spliced from another episode (or a
      // view whose episode differs from the episode being drained)
      // refuses here, not by producer convention.
      episodeId: input.episodeId,
      submissionId: input.submissionId,
      receiptId: input.receiptId,
      viaDeferralId: resolved.tail.id,
    },
    input.chain,
  );
  if (tailCheck.ok === false) {
    return { status: "tail-invalid", reason: tailCheck.reason };
  }
  const id = mintFindingId(opts.takenIds);
  const rec: AuditFilingDeferralRefusal = {
    schema: "tre-supervisor/1",
    id,
    ts: input.now,
    episodeId: input.episodeId,
    kind: "audit-filing-deferral-refusal",
    submissionId: input.submissionId,
    originRef: {
      origin: "intake",
      receiptId: input.receiptId,
      viaDeferralId: tailCheck.tail.id,
    },
    diagnosticCode: input.diagnosticCode,
    derivedFindingId: derivedFindingIdFor(id),
    rawBlobRef: `submissions/${createHash("sha256").update(input.rawLineBytes).digest("hex")}.json`,
    intakeError: input.intakeError ?? null,
    sourcePayload: input.sourcePayload ?? null,
    intakeSchemaVersion: input.intakeSchemaVersion ?? null,
  };
  // (3) wire check on the constructed record (self-consistency:
  // a producer bug fails LOUDLY before anything is durable).
  const fails = deferralRefusalWireFails(rec, input.rawLineBytes);
  if (fails.length > 0) {
    const { id: _omit, ...partial } = rec;
    return { status: "wire-invalid", fails, partial };
  }
  return { status: "produced", refusal: rec };
}

/** The crash-atomic protocol's second leg (schema:6722–6737): the
 * derived human-review filing's identity is DETERMINISTIC from the
 * refusal record id — a restart between the refusal's append and the
 * filing re-derives the same seed from the durable refusal alone
 * (append-if-absent by the derived id, at most once). */
export function buildDerivedFilingSeed(refusal: AuditFilingDeferralRefusal): {
  id: string;
  originRef: { origin: "supervisor-derived"; fromRefusalId: string };
} {
  return {
    id: derivedFindingIdFor(refusal.id),
    originRef: { origin: "supervisor-derived", fromRefusalId: refusal.id },
  };
}

/* ================= G2 gate-refusal derived filing (increment 3) ================= */

/**
 * Validate a gate-refusal journal entry's crash-atomic payload binding
 * (§14.11.4): schema version known to this reader, derivedFindingId
 * re-derives from the entry id by the ONE formula, sourcePayload is
 * wire-safe, and the payload's line digest binds (sha256 over the
 * canonical line of the payload-reconstructed finding equals
 * lineSha256 — the journal's own record of the refused line).
 * Returns the failure list (empty => conforms). Fail-closed: any
 * doubt refuses re-derivation (needs-owner).
 */
export function gateRefusalJournalFails(
  j: NormGateRefusalJournalEntry,
): string[] {
  const fails: string[] = [];
  if (!knowsIntakeSchemaVersion(j.intakeSchemaVersion)) fails.push("intakeSchemaVersion-unknown");
  if (j.derivedFindingId !== derivedFindingIdFor(j.id)) fails.push("derivedFindingId-formula");
  if (typeof j.sourcePayloadSha256 !== "string" ||
      j.sourcePayloadSha256 !== createHash("sha256").update(canonStable(j.sourcePayload as unknown), "utf8").digest("hex")) {
    fails.push("sourcePayloadSha256-binding");
  }
  if (!jsonWireSafeTop(j.sourcePayload)) {
    fails.push("sourcePayload-wire-safe");
    return fails;
  }
  const p = j.sourcePayload;
  if (typeof p.findingRef !== "string" || p.findingRef === "") fails.push("sourcePayload.findingRef");
  if (typeof p.claim !== "string" || p.claim === "") fails.push("sourcePayload.claim");
  if (!Array.isArray(p.scopeRefs) || validateScopeRefs(p.scopeRefs).ok === false) fails.push("sourcePayload.scopeRefs");
  if (!Array.isArray(p.evidenceRefs) || p.evidenceRefs.length === 0 ||
      p.evidenceRefs.some((x: unknown) => typeof x !== "string")) fails.push("sourcePayload.evidenceRefs");
  if (!(p.affectedNorm === null || (
    typeof p.affectedNorm === "object" && p.affectedNorm !== null && !Array.isArray(p.affectedNorm) &&
    typeof p.affectedNorm.doc === "string" && typeof p.affectedNorm.anchor === "string"
  ))) fails.push("sourcePayload.affectedNorm");
  if (
    !(typeof p.route === "string" && (ROUTE_CLOSED_SET as readonly string[]).includes(p.route)) ||
    !(typeof p.surface === "string" && (SURFACE_CLOSED_SET as readonly string[]).includes(p.surface)) ||
    !isRouteSurfaceValid(p.route, p.surface)
  ) fails.push("sourcePayload.vocab");
  if (!(typeof p.severity === "string" && (SEVERITY_CLOSED_SET as readonly string[]).includes(p.severity))) {
    fails.push("sourcePayload.vocab");
  }
  if (!(typeof p.verdictBasis === "string" && (VERDICT_BASIS_CLOSED_SET as readonly string[]).includes(p.verdictBasis))) {
    fails.push("sourcePayload.verdictBasis");
  }
  if (!reproWireShapeOk(p.repro)) fails.push("sourcePayload.repro");
  return fails;
}

/**
 * Re-derive the supervisor's human-review FILING SEED from a durable
 * gate-refusal journal entry (§14.11.4 crash-atomic protocol, second
 * leg): pure function of the refusal record — a restart between the
 * refusal's append and the filing re-derives the same filing.
 * Appending the filing itself is the supervisor's append door
 * (append-if-absent by derivedFindingId, at most once — the S5
 * transport's own dedup). Corrupt/missing payload => fail closed
 * ({status:"needs-owner"}) — never a silently dropped owner ask.
 * The filing carries route human-review + the original findingRef
 * (§14.11.4: the supervisor files its own human-review record
 * carrying the original findingRef); severity/claim/evidence ride
 * the payload verbatim.
 */
export function deriveGateRefusalFiling(
  j: NormGateRefusalJournalEntry,
  cycle: number,
): { status: "derived"; filing: Omit<AuditFinding, "id"> & { id: string } } | { status: "needs-owner"; fails: string[] } {
  if (typeof cycle !== "number" || !Number.isSafeInteger(cycle) || cycle < 0) {
    return { status: "needs-owner", fails: ["cycle-invalid"] };
  }
  const fails = gateRefusalJournalFails(j);
  if (fails.length > 0) return { status: "needs-owner", fails };
  const p = j.sourcePayload;
  const filing: Omit<AuditFinding, "id"> & { id: string } = {
    schema: "tre-supervisor/1",
    id: j.derivedFindingId,
    ts: j.ts,
    episodeId: j.episodeId,
    taskId: j.taskId,
    kind: "audit-finding",
    cycle, // live cycle stamped by the supervisor filing door (append-if-absent owns assignment)
    origin: p.origin ?? "auditor",
    producer: { endpoint: null, model: null, sessionId: null },
    ownerActRef: null,
    originRef: { origin: "supervisor-derived", fromRefusalId: j.id },
    correctionOf: null,
    route: "human-review",
    surface: p.surface,
    severity: p.severity,
    verdictBasis: p.verdictBasis as VerdictBasis,
    claim: p.claim,
    claimDigest: j.lineSha256,
    findingRef: p.findingRef,
    scopeRefs: [...p.scopeRefs],
    repro: p.repro as Repro,
    evidenceRefs: [...p.evidenceRefs],
    cureActRef: null,
    affectedNorm: p.affectedNorm === null ? null : { ...p.affectedNorm },
  };
  return { status: "derived", filing };
}

/* ================= G2 derived-filing append door (increment 6) ================= */

/**
 * Append the derived human-review filing for a gate refusal,
 * append-if-absent by its deterministic derivedFindingId (§14.11.4:
 * redelivery appends it at most once). The door is injected (the
 * supervisor composition supplies S5-backed has/append); derivation
 * itself stays pure (deriveGateRefusalFiling). Corrupt refusals fail
 * closed needs-owner and append NOTHING.
 */
export function appendDerivedGateFiling(
  deps: {
    has(id: string): boolean;
    append(rec: Record<string, unknown>): void;
  },
  journal: NormGateRefusalJournalEntry,
  cycle: number,
): { status: "appended"; filingId: string } | { status: "already-present"; filingId: string } | { status: "needs-owner"; fails: string[] } {
  const derived = deriveGateRefusalFiling(journal, cycle);
  if (derived.status === "needs-owner") return derived;
  if (deps.has(derived.filing.id)) return { status: "already-present", filingId: derived.filing.id };
  deps.append(derived.filing as unknown as Record<string, unknown>);
  return { status: "appended", filingId: derived.filing.id };
}

/**
 * Mint the history-integrity-fault RECORD SHAPE for a group-plan
 * mismatch (§14.12.3: faultKind group-plan-mismatch, identity tuple
 * (faultKind, affectedRecordId = group-plan record id), boundaryId
 * null; recomputed/reported digests per detection mode — equal
 * digests is the noncanonical-encoding signature). Minting ≠
 * appending: the supervisor door appends (exactly one per instance).
 */
export function mintGroupPlanMismatchFault(args: {
  id: string;
  ts: number;
  episodeId: string;
  planRecordId: string;
  recomputedDigest: string | null;
  reportedDigest: string | null;
  /** U5 fix: §14.12.3 requires detectionAnchorId (first-detection
   *  position, permanent). Defaults to planRecordId — the record whose
   *  verification triggered detection — when the detector does not
   *  name an earlier anchor; callers with a distinct anchor pass it. */
  detectionAnchorId?: string;
}): Record<string, unknown> {
  return {
    schema: "tre-supervisor/1",
    id: args.id,
    ts: args.ts,
    episodeId: args.episodeId,
    kind: "history-integrity-fault",
    faultKind: "group-plan-mismatch",
    affectedRecordId: args.planRecordId,
    boundaryId: null,
    recomputedDigest: args.recomputedDigest,
    reportedDigest: args.reportedDigest,
    evidenceRefs: [args.planRecordId],
    detectionAnchorId: args.detectionAnchorId ?? args.planRecordId,
  };
}

