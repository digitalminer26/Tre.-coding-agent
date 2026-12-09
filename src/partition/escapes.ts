/**
 * `src/partition/escapes.ts` — G5 step 5 (GR-i): the `scope-escape`
 * durable-event state machine, the shape-specific resolution/waiver
 * validators, the episode-global obligation predicate, and the
 * disproven-authority recompute hook
 * (docs/11-orchestrator-schema.md §14.14.4; mapping row `i`,
 * docs/audits/g5-implementation-mapping.md:321 + :460).
 *
 * BELT NOTICE (docs/22 PTA-1, owner decision 2026-11-30, cycle-22
 * round-6): the hostile-carrier handling in this module (trap-carrying
 * prefix containers, throwing field getters, revoked proxies, the
 * EscapeArgsError conversions) is BELT — defense-in-depth, NOT binding
 * posture. Under PTA-1 the island receives parsed-plain carriers only.
 * Inline citations reading "docs/11 §14.12.3 posture" are corrected
 * hereby: §14.12.3 governs the canonical value domain and fail-closed
 * verdict doctrine for record SHAPES/history integrity — no
 * hostile-input mandate. Binding carrier trust: docs/22 + PTA-1. Do
 * not extend the belt without an owner decision; malformed-data
 * refusals are contract behavior and stay.
 *
 * Clause map (each pinned by a vector named in mapping row i):
 *
 * 1. THE ESCAPE EVENT (§14.14.4 v5 c3; docs/11:11001). Every escape
 *    appends `{kind:"scope-escape", id, ts, episodeId, cycle, taskId,
 *    authId, paths[], evidenceRef}`. The verdict table reads THIS
 *    record — {@link validateEscapeRecord} is the shape door,
 *    {@link buildEscapeEvent} the mint-time builder.
 *
 * 2. EPISODE-GLOBAL OBLIGATION (v6 c4-B3; docs/11:11004): every
 *    boundary AFTER an escape's line, in every later cycle, is
 *    `needs-owner` until a valid matching `scope-escape-resolution`
 *    appears — a later clean cycle cannot outlive an unresolved
 *    escape (the v5 wording "of this cycle" let cycle 1's escape
 *    vanish by cycle 3; the v5 counterexample is
 *    `gr-i-global-until-resolved`). {@link boundaryNeedsOwner} is the
 *    verdict-table predicate; {@link foldEscapeStates} derives the
 *    three obligation states replay-only.
 *
 * 3. RESOLUTION MATCHING (docs/11:11017): `escapeId` names an
 *    existing UNRESOLVED escape, `taskId`/`authId` EQUAL the escape
 *    record's, `authority` is the episode owner's (a `tty:` owner
 *    authority, §14.7), `decision` is the closed enum — mismatches
 *    are refused at intake ({@link validateResolution}). Resolution
 *    affects LATER boundaries only; the escape's own round stays
 *    unclean forever — reported, never rewritten
 *    ({@link roundUncleanForever}, `gr-i-own-round-forever-unclean`).
 *
 * 4. WAIVER ≠ RESOLUTION (v7 c5-M3; docs/11:11030): a waiver act
 *    record has NO `taskId`/`authId` fields (cycle-0 self-audit
 *    finding 5: validating a waiver against taskId/authId would make
 *    every valid waiver malformed; a taskId-bearing waiver IS
 *    malformed — `gr-i-waiver-validates-without-taskid`). The escape
 *    stays FACTUALLY unresolved; the waiver lifts only the blocking
 *    effect on FUTURE boundaries, the own round stays unclean under
 *    BOTH (`gr-i-waiver-distinct-from-resolution`, the C20-F1
 *    vector pair). Waiver matching: escapeId-exists-and-unresolved +
 *    owner authority ONLY ({@link validateWaiver}).
 *
 * 5. THREE STATES, REPLAY-DERIVED: `open` (appended, no valid
 *    consumption), `resolved` (valid matching resolution paired with
 *    its consuming §14.10.3 act), `waived` (same for the waiver).
 *    A state advances ONLY out of `open` (one forward consumption
 *    per escape — a second resolution/waiver attempt on a
 *    consumed-or-unknown escape is refused).
 *
 * 6. CONSUMPTION ONE-FOR-ONE (§14.10.3; docs/11:11021): the
 *    resolution OWNER ACT payload is `{escapeId, taskId, decision,
 *    authId, noteDigest|null}` (schema:3719 — field-for-field with
 *    the record; `noteDigest` binds the note's BYTES as the
 *    canonical sha256 `digestOf(note)`; the explicit-null member is
 *    consumable ONLY against an empty-string note — "no bytes to
 *    bind" — any other pairing is a mismatch); the waiver ACT
 *    payload is `{escapeId}` exactly. The act↔record binding is the
 *    effect binding (exactly one id, `effectRecordIds:[recordId]`,
 *    records.ts:757). {@link validateEscapeActConsumption} reports
 *    records with no consuming act, acts with no record, acts
 *    reused for two records, payload/record field mismatches,
 *    noteDigest mismatches, and acts whose `payloadDigest` does not
 *    re-derive (`gr-i-act-consumption-one-for-one`). The fold applies
 *    a state transition ONLY for a record paired with its act — an
 *    unpaired record never consumes (fail-closed: one act, one
 *    record; a waiver never leaves an unconsumed authorization
 *    dangling).
 *
 * 7. DISPROVEN AUTHORITY (v7 c5-M12; docs/11:11043): if a
 *    resolution/waiver's owner act is LATER shown forged or
 *    digest-mismatched, the escape's state RECOMPUTES to `open` for
 *    every boundary evaluated AFTER the invalid record's line —
 *    prefix replay skips invalid privileged records; boundaries
 *    already durable are NEVER rewritten (this module is pure over
 *    the prefix: it reports, the caller's boundaries stand); the
 *    episode enters `history-integrity-fault` under the SHARED
 *    §14.12.3 definition (v8/c6-M5) — the faultKind here is
 *    `disproven-authority` and the handoff is a REPORT ONLY
 *    (`gr-i-forged-act-recomputes-open`, fault machinery DEFERRED
 *    to G3). {@link authorityRecompute}; {@link ownerActDigestValid}
 *    is the self-serve digest re-derivation a caller uses to turn a
 *    tampered act into a proven-invalid id.
 *
 * 8. BLOCKS CLEAN CLOSURE, NOT BOUNDARY EXISTENCE (v7 c5-M3;
 *    docs/11:11034): a boundary with an open escape appends normally
 *    with verdict `needs-owner` — an unresolved escape must never
 *    deadlock the log ({@link boundaryVerdict} always reports
 *    `appendable: true`, `gr-i-boundary-still-appendable`).
 *
 * Contract-island posture (snapshot.ts/authorize.ts precedent): pure
 * over plain record views — no fs, no git, no clock, no tty probe.
 * The §14.7 fact "authority is the EPISODE OWNER's" decomposes into
 * the shape door (a non-empty `tty:`-prefixed authority string — the
 * only owner-confirmation channel §14.10.3 defines; a
 * non-`tty:`-shaped authority never matches) plus the channel
 * classification (`ttyCharacterDevice`, records.ts:579) which is
 * filesystem truth and lives at the append door / G3, never in the
 * pure fold. Ids and timestamps arrive in args (supervisor-minted).
 */
import { digestOf, CanonError, canonicalValue, canonicalValueToken, sha256Hex, safeIsInstance, safeIsArray } from "./canon.js";
import { ownerActPayloadDigest, OWNER_ACT_DIGEST_VERSION } from "./authorize.js";
import type { AuthorizePrefixRecord } from "./authorize.js";
import { ENVELOPE_SCHEMA, ESCAPE_DECISION_CLOSED_SET, isUlid, isSha256Hex } from "../findings/records.js";

/* ===================== the plain record view ======================== */

/**
 * The minimal record view the escape fold reads — extends the
 * authorize module's {@link AuthorizePrefixRecord} (which itself
 * extends snapshot's PrefixRecord) with the fields the three escape
 * kinds and the two owner-act ops carry. Structurally satisfied by
 * the wire records (records.ts `ScopeEscapeRecord`,
 * `ScopeEscapeResolutionRecord`, `ScopeEscapeWaiverRecord`,
 * `OwnerAct`); unknown kinds stay `{kind}` pass-throughs. Array
 * ORDER is S5 append order — the log's truth (latest = last).
 */
export interface EscapePrefixRecord extends AuthorizePrefixRecord {
  /* scope-escape fields */
  cycle?: number;
  taskId?: string;
  authId?: string;
  paths?: readonly string[];
  evidenceRef?: string;
  /* scope-escape-resolution / scope-escape-waiver fields */
  escapeId?: string;
  decision?: string;
  authority?: string;
  note?: string;
  /* owner-act effect-binding + digest fields */
  effectRecordIds?: readonly string[];
  payloadDigest?: string;
  /** "tty:<dev>" — WHERE the confirmation was collected */
  channel?: string;
  sessionRef?: string | null;
}

/* ===================== owner identity (audit-4c F1b) ================ */

/**
 * Owner-identity truth gathered AT INTAKE (§14.14.4, docs/11:11016:
 * "the authority is the episode owner's (§14.7)"; §14.10.3 R6: a tty
 * path that is not a character device makes the act invalid —
 * `ttyCharacterDevice`, records.ts:579, is FILESYSTEM truth and can
 * only be supplied by the caller — the pure fold never probes it).
 * The fold enforces: the consuming record's `authority` EQUALS
 * `ownerIdentity.authority`, the consuming act's `channel` EQUALS
 * it, and `channelIsCharacterDevice` is true; any violation refuses
 * consumption (fail closed, reported).
 */
export interface OwnerIdentity {
  readonly authority: string;
  readonly channelIsCharacterDevice: boolean;
}

/* ============================ errors ================================ */

export type EscapeArgsErrorCode =
  | "bad-envelope"
  | "duplicate-record-id"
  | "escape-unknown"
  | "escape-consumed"
  | "escape-malformed"
  | "bad-field"
  | "prefix-unscannable";

/** Caller/args faults, thrown from the builders BEFORE any result
 * (the `AuthorizationArgsError`/`WaveStartArgsError` precedent): a
 * throw means no record, ever. Prefix-level refusals are NOT errors
 * — they are `ok:false` outcomes of the validators. */
export class EscapeArgsError extends Error {
  readonly code: EscapeArgsErrorCode;
  constructor(code: EscapeArgsErrorCode, message: string) {
    super(`escapes: ${message}`);
    this.name = "EscapeArgsError";
    this.code = code;
  }
}

/* ===================== shared vocabulary doors ====================== */

/** True iff `v` is a well-formed OWNER AUTHORITY string: the
 * `tty:`-prefixed channel (§14.14.4: the resolution record must
 * carry `authority:"tty:…"`; the waiver record's authority is
 * REQUIRED, records.ts:1902). This is the SHAPE door only — the
 * episode-owner identity (which tty, and `ttyCharacterDevice`,
 * records.ts:579) is filesystem truth outside the pure fold. */
export function isOwnerAuthorityShape(v: unknown): v is string {
  // Round-15e solo audit: the canonical-string arm is part of the
  // shape — a surrogate-bearing "tty:…" passed this door at the act
  // mints while the record doors (which added canonicalString
  // separately) refused it. One shape, everywhere.
  return (
    typeof v === "string" &&
    v.startsWith("tty:") &&
    v.length > 4 &&
    !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(v)
  );
}

/** True iff `v` is a member of the closed decision enum
 * (`ESCAPE_DECISION_CLOSED_SET`, records.ts:1873). */
export function isEscapeDecision(v: unknown): v is string {
  return typeof v === "string" && (ESCAPE_DECISION_CLOSED_SET as readonly string[]).includes(v);
}

/* ===================== escape event (shape door) ==================== */

/** The closed top-level wire field set of `scope-escape`
 * (§14.10.1 unknown-value rule; shape from records.ts
 * `ScopeEscapeRecord`). */
const ESCAPE_WIRE_FIELDS: readonly string[] = Object.freeze([
  "schema",
  "id",
  "ts",
  "episodeId",
  "kind",
  "cycle",
  "taskId",
  "authId",
  "paths",
  "evidenceRef",
]);

/**
 * Dense non-empty-strings check for the `paths` evidence array
 * (round-15c audit E-1): `Array.prototype.every` SKIPS sparse holes,
 * so `[,,]` passed both `paths` doors as valid in memory — while the
 * SAME record over the PTA-1 JSON transport (holes become `null`) was
 * correctly refused, and `buildEscapeEvent` minted a record that only
 * became malformed after serialization. The indexed `in` test is the
 * only way a hole reaches the check (the checkerFaults sparse-slot
 * precedent, audit-5c4 R2): a hole is not a string.
 */
function denseNonEmptyStrings(v: readonly unknown[]): boolean {
  return materializeDenseStrings(v) !== null;
}

/**
 * Materializing form (round-15d solo audit): reads each element
 * EXACTLY ONCE into a fresh array — the mint door stores THESE
 * values, so a stateful element getter cannot pass the check with
 * one value and mint another (the cycle-21 one-touch guarantee,
 * extended from fields to array elements; previously the minted
 * record aliased the caller's live array).
 */
function materializeDenseStrings(v: readonly unknown[]): string[] | null {
  const out: string[] = [];
  for (let i = 0; i < v.length; i++) {
    if (!(i in v)) return null;
    const p = v[i];
    if (typeof p !== "string" || p === "" || !canonicalString(p)) return null;
    out.push(p);
  }
  return out;
}

/**
 * Canonical-domain screen for envelope numbers (round-15c audit
 * E-6/C-1 class): a finite ts/cycle can still be outside the
 * `tre-canonical-json/1` closed form (1e21, 2^53, 1e-7) — the doors
 * admitted such records while the digest funnel refused them, so
 * the shape door was WIDER than the ledger encoding. Screened with
 * the canonizer itself (the snapshot.ts G5P-R3 precedent): a value
 * the canonicalizer refuses is a shape failure, reported — never a
 * thrown CanonError out of a never-throws door.
 */
function canonicalNumber(v: unknown): boolean {
  if (typeof v !== "number" || !Number.isFinite(v)) return false;
  try {
    canonicalValueToken(v);
    return true;
  } catch {
    return false;
  }
}

/**
 * Canonical-string-domain screen (round-15d solo audit — the E-6/C-1
 * class extended to strings): a lone-surrogate string passes every
 * type screen yet the canonicalizer refuses it (lone-surrogate), so
 * a record carrying one in taskId/paths/evidenceRef validated here
 * but could never be digested for the ledger. Same shape as
 * canonicalNumber: the canonizer itself is the oracle, a refusal is
 * a reported shape failure, never a throw out of a door.
 */
/**
 * Total canonical-size screen (convergence audit LE-2): fields are
 * screened individually, but a record whose TOTAL canonical size
 * exceeds the 1 MiB cap passed mint + validator while digestOf
 * threw — minted records that cannot be digested for the ledger
 * (the round-15d defect definition, per-record arm). The screen is
 * the canonicalizer itself over the whole record (bounded: the
 * 1 MiB cap refuses before any oversize allocation completes).
 */
function canonicalSizedRecord(rec: unknown): boolean {
  try {
    canonicalValue(rec);
    return true;
  } catch {
    return false;
  }
}

function canonicalString(v: unknown): boolean {
  if (typeof v !== "string") return false;
  try {
    canonicalValue(v);
    return true;
  } catch {
    return false;
  }
}

/**
 * Shape validation for the durable `scope-escape` event — the
 * never-throws door (the `validateDispatchAuthorizationRecord`
 * precedent). `paths` are OBSERVED out-of-scope paths (evidence,
 * not granted scope), so the door requires a non-empty array of
 * non-empty strings; scope-entry canonicality is NOT imposed on
 * evidence.
 */
export function validateEscapeRecord(rec: unknown): { ok: boolean; errors: string[] } {
  // cycle-2 T4 (CONFIRMED DEFECT): the doc promised a never-throws
  // door but a hostile RECORD defeated it — `{ get kind(){ throw } }`
  // (or any field getter that throws) propagated out of the shape
  // read. The ENTIRE body now runs under one guard: an access
  // failure IS a shape failure (an unreadable record is not a
  // conforming record), refused fail closed and reported — the door
  // never throws (docs/11 §14.12.3 posture).
  try {
    return validateEscapeRecordInner(rec);
  } catch {
    return { ok: false, errors: ["wire shape: the supplied scope-escape record has an UNREADABLE record field (a field getter threw) — refused fail closed, reported (cycle-2 T4; the door never throws — docs/11 §14.12.3 posture)"] };
  }
}

function validateEscapeRecordInner(rec: unknown): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (rec === null || typeof rec !== "object" || Array.isArray(rec)) {
    return { ok: false, errors: ["wire shape: the supplied scope-escape record is not a plain object"] };
  }
  const r = rec as Record<string, unknown>;
  for (const key of Object.keys(r)) {
    if (!ESCAPE_WIRE_FIELDS.includes(key)) {
      errors.push(`wire shape: unknown top-level field "${key}" on scope-escape "${String(r.id)}"`);
    }
  }
  if (r.kind !== "scope-escape") errors.push(`kind must be "scope-escape", got ${String(r.kind)}`);
  if (r.schema !== ENVELOPE_SCHEMA) errors.push(`schema must be "${ENVELOPE_SCHEMA}"`);
  if (typeof r.id !== "string" || !isUlid(r.id)) errors.push(`id "${String(r.id)}" is not a conforming ULID`);
  if (!canonicalNumber(r.ts)) errors.push("ts must be a finite number in the canonical domain (round-15c E-6)");
  if (!canonicalString(r.episodeId) || r.episodeId === "") errors.push("episodeId is required (non-empty, canonical string domain)");
  if (typeof r.cycle !== "number" || !Number.isInteger(r.cycle) || r.cycle < 0 || !canonicalNumber(r.cycle)) {
    errors.push("cycle must be a non-negative integer in the canonical domain (round-15c E-6)");
  }
  if (!canonicalString(r.taskId) || r.taskId === "") errors.push("taskId is required (the escape names the task that escaped; canonical string domain)");
  if (!canonicalString(r.authId) || r.authId === "") errors.push("authId is required (the governing dispatch-authorization id; canonical string domain)");
  if (!Array.isArray(r.paths) || r.paths.length === 0) {
    errors.push("paths must be a non-empty array (an escape with no observed path is not an escape)");
  } else if (!denseNonEmptyStrings(r.paths)) {
    errors.push("paths entries must be non-empty strings in the canonical domain");
  }
  if (!canonicalString(r.evidenceRef) || r.evidenceRef === "") errors.push("evidenceRef is required (canonical string domain)");
  if (errors.length === 0 && !canonicalSizedRecord({
    kind: r.kind, schema: r.schema, id: r.id, ts: r.ts, episodeId: r.episodeId,
    cycle: r.cycle, taskId: r.taskId, authId: r.authId, paths: r.paths, evidenceRef: r.evidenceRef,
  })) errors.push("record exceeds the canonical 1 MiB total-size cap (convergence LE-2 — fields individually canonical, total undigestible)");
  return { ok: errors.length === 0, errors };
}

/* ===================== resolution (shape + matching) ================ */

/** The closed top-level wire field set of `scope-escape-resolution`
 * (docs/11:11017; records.ts `ScopeEscapeResolutionRecord`). */
const RESOLUTION_WIRE_FIELDS: readonly string[] = Object.freeze([
  "schema",
  "id",
  "ts",
  "episodeId",
  "kind",
  "escapeId",
  "taskId",
  "decision",
  "authId",
  "authority",
  "note",
]);

/**
 * Matching validation for a `scope-escape-resolution` RECORD
 * (§14.14.4, docs/11:11020 — "matching validation: `escapeId` names
 * an existing unresolved escape, `taskId`/`authId` EQUAL the escape
 * record's, and the authority is the episode owner's (§14.7);
 * mismatches are refused at intake"). Shape door first (closed wire
 * fields, envelope, closed decision enum, `tty:` owner authority),
 * then the prefix matching, evaluated at the record's OWN position:
 * the escape must exist BEFORE this line and still be `open` there.
 * Never throws; every failure is a named error.
 */
/** The shape door of `scope-escape-resolution` (closed wire fields,
 * envelope, closed decision enum, `tty:` owner authority shape) —
 * factored out so the fold can classify a shape-door failure as a
 * BLOCKING integrity fault (audit-4c F4) separately from a matching
 * refusal (which is ordinary and non-blocking). */
function resolutionShapeErrors(rec: object): string[] {
  const r = rec as Record<string, unknown>;
  const errors: string[] = [];
  for (const key of Object.keys(r)) {
    if (!RESOLUTION_WIRE_FIELDS.includes(key)) {
      errors.push(`wire shape: unknown top-level field "${key}" on scope-escape-resolution "${String(r.id)}"`);
    }
  }
  if (r.kind !== "scope-escape-resolution") errors.push(`kind must be "scope-escape-resolution", got ${String(r.kind)}`);
  if (r.schema !== ENVELOPE_SCHEMA) errors.push(`schema must be "${ENVELOPE_SCHEMA}"`);
  if (typeof r.id !== "string" || !isUlid(r.id)) errors.push(`id "${String(r.id)}" is not a conforming ULID`);
  if (!canonicalNumber(r.ts)) errors.push("ts must be a finite number in the canonical domain (round-15c E-6)");
  if (!canonicalString(r.episodeId) || r.episodeId === "") errors.push("episodeId is required (non-empty, canonical string domain)");
  if (!canonicalString(r.escapeId) || r.escapeId === "") errors.push("escapeId is required (canonical string domain)");
  if (!canonicalString(r.taskId) || r.taskId === "") errors.push("taskId is required (field-for-field with the escape record; canonical string domain)");
  if (!isEscapeDecision(r.decision)) {
    errors.push(`decision "${String(r.decision)}" is not in {${ESCAPE_DECISION_CLOSED_SET.join("|")}}`);
  }
  if (!canonicalString(r.authId) || r.authId === "") errors.push("authId is required (the escape's governing authorization id; canonical string domain)");
  if (!isOwnerAuthorityShape(r.authority) || !canonicalString(r.authority)) {
    errors.push(`authority "${String(r.authority)}" is not a tty: owner authority in the canonical string domain (§14.7; docs/11:11022 requires authority:"tty:…")`);
  }
  if (!canonicalString(r.note)) errors.push("note must be a string in the canonical domain (advisory text, bytes bound by the act's noteDigest)");
  if (errors.length === 0 && !canonicalSizedRecord({
    kind: r.kind, schema: r.schema, id: r.id, ts: r.ts, episodeId: r.episodeId,
    escapeId: r.escapeId, taskId: r.taskId, decision: r.decision, authId: r.authId,
    authority: r.authority, note: r.note,
  })) errors.push("record exceeds the canonical 1 MiB total-size cap (convergence LE-2)");
  return errors;
}

export function validateResolution(
  rec: unknown,
  prefix: readonly EscapePrefixRecord[],
  opts: EscapeFoldOptions = {},
): { ok: boolean; errors: string[] } {
  // cycle-6 AUDIT-B1 (independent audit of 1a558bc..3ef77cb, probe
  // probe-audit-door-cascade.mjs): the door is a gate too. A
  // fresh-wrapper getter cascade (each level a NEW opts — the
  // WeakSet reentry guard cannot see it) recursed UNBOUNDED through
  // this door (600 frames measured) and answered ok:true with zero
  // errors — the outer permission was granted on an option
  // evaluation truncated by over-depth refusals the getters
  // discarded, the exact laundering shape cycle-3 B2(b)/cycle-4
  // B1-fix closed on every OTHER exported entry point. Fix: the
  // SAME bound — enterGate() caps the cascade at MAX_GATE_DEPTH
  // (an over-depth door call is a cited refusal), and the
  // laundering rule (GATE_REFUSALS snapshotted BEFORE the body,
  // consulted after) voids an ok:true whose window contained any
  // refusal: an ok:true IS a permission, and the door never grants
  // one on a truncated subtree's behalf (docs/11 §14.12.3).
  // cycle-2 T4 (never-throw door) still wraps the body below.
  const refusalsAtEntry = GATE_REFUSALS;
  if (!enterGate()) return blockingDoorVerdict("resolution");
  try {
    const result = validateResolutionInner(rec, prefix, opts);
    if (GATE_REFUSALS > refusalsAtEntry && result.ok) {
      return {
        ok: false,
        errors: [...result.errors, `resolution intake door refused: depth-bound evidence from this call's own option evaluation — ${depthFault().reason} (cycle-6 audit-B1 laundering rule; an ok:true here would license intake on a subtree whose evaluation was refused)`],
      };
    }
    return result;
  } catch {
    return { ok: false, errors: ["wire shape: the supplied scope-escape-resolution record (or its prefix path) has an UNREADABLE record field (a field getter threw) — refused fail closed, reported (cycle-2 T4; the door never throws — docs/11 §14.12.3 posture)"] };
  } finally {
    GATE_DEPTH--;
  }
}

function validateResolutionInner(
  rec: unknown,
  prefix: readonly EscapePrefixRecord[],
  opts: EscapeFoldOptions = {},
): { ok: boolean; errors: string[] } {
  if (rec === null || typeof rec !== "object" || Array.isArray(rec)) {
    return { ok: false, errors: ["wire shape: the supplied scope-escape-resolution record is not a plain object"] };
  }
  const r = rec as Record<string, unknown>;
  const errors: string[] = resolutionShapeErrors(r);
  if (errors.length > 0) return { ok: false, errors };

  // cycle-4 B2-fix (terra-v4-A BLOCKER 2): the door sanitizes the
  // caller's options ONCE at entry (verdictFoldOptions — the SAME
  // guard the fold/verdict run) and enforces its result BEFORE
  // reading identity or pairing: a carrier IN FLIGHT (reentry),
  // marked REENTRY_SEEN (durable refusal), or carrying ANY option
  // fault is REFUSED with the fault cited and ZERO further Gets on
  // the raw carrier (the hostile getter is never granted a second
  // look through the door). The door used to read raw
  // opts.ownerIdentity BEFORE the reentry guard and then hand the
  // blocked snapshot to pairing unenforced — a durably refused
  // reentrant carrier answered ok:true at this door while the
  // verdict gate blocked the same handoff (fail-open intake;
  // docs/11 §14.12.3 + :11016).
  const sanitizedOpts = verdictFoldOptions(opts);
  // The door enforces the faults that REFUSE THE CARRIER ITSELF
  // (reentrancy: in-flight or durable REENTRY_SEEN — the carrier
  // attacked the gate and gets zero further Gets). An unreadable-
  // option fault on a NON-identity key (cycle-2 X2) keeps the
  // documented door semantics (the fault belongs to the fold/verdict
  // blocking channel; the door reports matching facts) — pinned by
  // the X2 test; a malformed/unreadable identity is refused below
  // via the stored IDENTITY_FAILURE fact.
  const doorOptionFaults = (safeIsArray(sanitizedOpts.optionFaults) ? sanitizedOpts.optionFaults : [])
    .filter((f) => /cycle-3 B2 reentrancy/.test(f.reason) || f.reason.includes('"ownerIdentity"'));
  if (doorOptionFaults.length > 0) {
    return {
      ok: false,
      errors: doorOptionFaults.map((f) => `supplied options carrier is REFUSED — the resolution intake door takes no pairing assertion from a carrier the gate itself refuses: ${f.reason} (cycle-4 B2-fix; docs/11 §14.12.3 posture, :11016 positive assurance)`),
    };
  }
  // audit-5c5 doors-R3 (cycle-2 CONFIRMED DEFECT): a SUPPLIED-BUT-
  // MALFORMED opts.ownerIdentity (null, {}, 42, an array) used to
  // pass this door with ok:true — the pairing's R3 refusal refuses
  // individual PAIRS, but an unconsumed escape still matches, so the
  // door asserted an owner-matched pairing against an identity that
  // verifies nothing, while the same handoff makes the fold/verdict
  // gate BLOCK with a BLOCKING integrity fault (audit-5c4 R3). The
  // door is the intake point: it must refuse what the verdict gate
  // will block (docs/11:11016 "the authority is the episode owner's
  // (§14.7)" is positive assurance; a malformed carrier holds none).
  // The assurance check now consults the ONCE-STORED identity outcome
  // (cycle-3 G1 channel): verdictFoldOptionsInner already ran
  // ownerIdentityAssuranceCheck ONCE — on failure it deleted the raw
  // carrier from the snapshot and stored the failure under
  // IDENTITY_FAILURE. The door reads that stored fact (zero raw
  // re-reads; a durably failed carrier, cycle-4 B1, and a carrier
  // REMOVED by a failed check both land here): any stored identity
  // fault is refused, cited, ok:false. ABSENT (undefined) identity
  // keeps the door's documented pairing-free semantics (the F-V1
  // verdict gate owns that assurance gap).
  {
    const doorIdentityFault = (sanitizedOpts as Record<symbol, { fault: { recordId: string; reason: string } | null } | undefined>)[IDENTITY_FAILURE]?.fault ?? null;
    if (doorIdentityFault !== null) {
      return {
        ok: false,
        errors: [
          `supplied opts.ownerIdentity is malformed — the resolution intake door CANNOT assert an owner-matched pairing (§14.7) against an identity that carries NO assurance: refused fail closed, reported (audit-5c5 doors-R3; docs/11:11016; the fold refuses the same handoff with a BLOCKING integrity fault — audit-5c4 R3) [${doorIdentityFault.reason}]`,
        ],
      };
    }
  }

  // Prefix matching at the record's own position (records strictly
  // before it; an out-of-band record validates against the whole
  // supplied prefix). OPENNESS IS PAIRING-BASED (audit-4c F2): an
  // escape is consumed at a line only by a RECORD whose §14.10.3
  // act/effect pair is complete (docs/11:11033 "consumed one-for-one
  // per §14.10.3") — a bare earlier ACT never consumes, so the
  // valid act-before-record ordering folds and validates alike.
  // audit-5c4 F-V2: verdictFoldOptions — the pairing under an
  // intake door NEVER trusts digests, whatever the caller's opts
  // object carries at runtime. cycle-4 B2-fix: the pairing uses the
  // SAME single sanitized snapshot the identity check consumed (no
  // second pass, no raw re-read).
  // cycle-8 terra audit finding 3: ONE touch of the carrier per
  // pass — the scan is taken HERE and handed to the pairing (which
  // returns it on `pairing.scan`), not re-run inside it. The scan
  // outcome is RETURNED, never read from module state — no global
  // flag to reset, no cross-scan leak.
  // cycle-9 terra audit finding 4 (why NO cross-call memo is sound
  // here): an intake door's contract is FRESHNESS — the caller may
  // mutate the prefix array between calls (`readonly` is a
  // compile-time fiction), so every call re-derives the scan AND
  // the pairing: O(n) per call is the price of the contract, and
  // any memo across calls could answer from a view the caller has
  // since rewritten (the exact class of bug findings 1-2 removed).
  // The pairing/index objects are module-private and the scan's
  // `records` array is freshly built per call, so no internal
  // mutable state is reachable from outside this module. The
  // quadratic path this cycle fixed is the FOLD (one scan+pairing
  // per fold, O(log n) per record thereafter), not this door.
  const scan = readablePrefix(prefix); // audit-4c4: never dereference a non-record entry
  const pairing = pairEscapeActs(prefix, sanitizedOpts, scan);
  // audit-4c4 container-trap (terra F4 repro): the door answers
  // NOTHING about a prefix it cannot scan — ok:false, cited, fail
  // closed (a matching assertion derived from a partial scan would
  // license intake on untrusted evidence; the enclosing wrapper's
  // laundering rule also refuses this call's window).
  if (scan.faulted || pairing.scan.faulted) {
    return { ok: false, errors: [`matching REFUSED — ${containerFault().reason} (audit-4c4 container-trap; the resolution intake door asserts nothing on an unscannable prefix)`] };
  }
  const readable = scan.records;
  const idx = readable.findIndex((p) => p.kind === "scope-escape-resolution" && p.id === r.id);
  const upto = idx === -1 ? readable : readable.slice(0, idx);
  const res = r as unknown as EscapePrefixRecord & { id: string; episodeId: string };
  const match = matchOpenEscape(upto, res, pairing);
  if (match === null) {
    const raw = readable.find((p) => p.kind === "scope-escape" && p.id === res.escapeId);
    if (raw === undefined) {
      errors.push(`escapeId "${String(res.escapeId)}" names no scope-escape record in the prefix before this line (docs/11:11020)`);
    } else {
      errors.push(`escapeId "${String(res.escapeId)}" is not open at this line (a consumed escape cannot be consumed twice — one act, one record, §14.10.3)`);
    }
    return { ok: false, errors };
  }
  if (raw_episode_of(match) !== res.episodeId) {
    errors.push(`episodeId "${res.episodeId}" does not match the escape's episode "${raw_episode_of(match)}" (episode-global means WITHIN the episode's log)`);
    return { ok: false, errors };
  }
  if (res.taskId !== match.taskId) {
    errors.push(`taskId "${String(res.taskId)}" != the escape record's taskId "${String(match.taskId)}" (matching validation, docs/11:11021)`);
  }
  if (res.authId !== match.authId) {
    errors.push(`authId "${String(res.authId)}" != the escape record's authId "${String(match.authId)}" (matching validation, docs/11:11021)`);
  }
  return { ok: errors.length === 0, errors };
}

/* ===================== waiver (shape + matching) ==================== */

/** The closed top-level wire field set of the `scope-escape-waiver`
 * ACT RECORD (docs/11:11030: `{kind, id, ts, episodeId, escapeId,
 * authority}` — NO taskId/authId fields). */
const WAIVER_WIRE_FIELDS: readonly string[] = Object.freeze([
  "schema",
  "id",
  "ts",
  "episodeId",
  "kind",
  "escapeId",
  "authority",
]);

/**
 * Matching validation for a `scope-escape-waiver` act RECORD
 * (§14.14.4 v7 c5-M3): escapeId-exists-and-unresolved + owner
 * authority ONLY (mapping row i, cycle-0 self-audit finding 5 —
 * validating a waiver against taskId/authId would make every valid
 * waiver malformed). A taskId- or authId-bearing waiver IS
 * malformed: the waiver shape has NO such field, so the field's
 * PRESENCE (any value, even explicit null) fails the closed-field
 * door — `gr-i-waiver-validates-without-taskid`.
 */
/** The shape door of the `scope-escape-waiver` record (closed wire
 * fields + envelope + `tty:` authority REQUIRED, records.ts:1902) —
 * factored so the fold can mark a shape-door failure a BLOCKING
 * integrity fault (audit-4c F4). */
function waiverShapeErrors(rec: object): string[] {
  const r = rec as Record<string, unknown>;
  const errors: string[] = [];
  for (const key of Object.keys(r)) {
    if (!WAIVER_WIRE_FIELDS.includes(key)) {
      errors.push(`wire shape: unknown top-level field "${key}" on scope-escape-waiver "${String(r.id)}" (the waiver has no taskId/authId fields — finding 5)`);
    }
  }
  if (r.kind !== "scope-escape-waiver") errors.push(`kind must be "scope-escape-waiver", got ${String(r.kind)}`);
  if (r.schema !== ENVELOPE_SCHEMA) errors.push(`schema must be "${ENVELOPE_SCHEMA}"`);
  if (typeof r.id !== "string" || !isUlid(r.id)) errors.push(`id "${String(r.id)}" is not a conforming ULID`);
  if (!canonicalNumber(r.ts)) errors.push("ts must be a finite number in the canonical domain (round-15c E-6)");
  if (!canonicalString(r.episodeId) || r.episodeId === "") errors.push("episodeId is required (non-empty, canonical string domain)");
  if (!canonicalString(r.escapeId) || r.escapeId === "") errors.push("escapeId is required (canonical string domain)");
  if (!isOwnerAuthorityShape(r.authority) || !canonicalString(r.authority)) {
    errors.push(`authority "${String(r.authority)}" is not a tty: owner authority in the canonical string domain (REQUIRED on the waiver, records.ts:1902)`);
  }
  if (errors.length === 0 && !canonicalSizedRecord({
    kind: r.kind, schema: r.schema, id: r.id, ts: r.ts, episodeId: r.episodeId,
    escapeId: r.escapeId, authority: r.authority,
  })) errors.push("record exceeds the canonical 1 MiB total-size cap (convergence LE-2)");
  return errors;
}

export function validateWaiver(
  rec: unknown,
  prefix: readonly EscapePrefixRecord[],
  opts: EscapeFoldOptions = {},
): { ok: boolean; errors: string[] } {
  // cycle-6 AUDIT-B1: the SAME depth bound + laundering rule as
  // validateResolution — the waiver is the MORE privileged act
  // (owner authority ONLY), so its door is bound identically: an
  // over-depth call is a cited refusal and any refusal inside the
  // call's own window voids an ok:true. cycle-2 T4 (never-throw)
  // still wraps the body below.
  const refusalsAtEntry = GATE_REFUSALS;
  if (!enterGate()) return blockingDoorVerdict("waiver");
  try {
    const result = validateWaiverInner(rec, prefix, opts);
    if (GATE_REFUSALS > refusalsAtEntry && result.ok) {
      return {
        ok: false,
        errors: [...result.errors, `waiver intake door refused: depth-bound evidence from this call's own option evaluation — ${depthFault().reason} (cycle-6 audit-B1 laundering rule; an ok:true here would license intake on a subtree whose evaluation was refused)`],
      };
    }
    return result;
  } catch {
    return { ok: false, errors: ["wire shape: the supplied scope-escape-waiver record (or its prefix path) has an UNREADABLE record field (a field getter threw) — refused fail closed, reported (cycle-2 T4; the door never throws — docs/11 §14.12.3 posture)"] };
  } finally {
    GATE_DEPTH--;
  }
}

function validateWaiverInner(
  rec: unknown,
  prefix: readonly EscapePrefixRecord[],
  opts: EscapeFoldOptions = {},
): { ok: boolean; errors: string[] } {
  if (rec === null || typeof rec !== "object" || Array.isArray(rec)) {
    return { ok: false, errors: ["wire shape: the supplied scope-escape-waiver record is not a plain object"] };
  }
  const r = rec as Record<string, unknown>;
  const errors: string[] = waiverShapeErrors(r);
  if (errors.length > 0) return { ok: false, errors };

  // cycle-4 B2-fix (terra-v4-A BLOCKER 2): the SAME single-pass
  // sanitized-options enforcement as the resolution door — sanitize
  // ONCE at entry, refuse on ANY option fault (in-flight reentry,
  // durable REENTRY_SEEN, throwing getter, unreadable descriptor)
  // with the fault cited and zero further raw Gets, then run the
  // assurance check on the SNAPSHOT value. The waiver is the MORE
  // privileged act (owner authority ONLY), so a carrier the gate
  // itself refuses voids the whole matching question — this door
  // must refuse exactly what the verdict gate blocks (docs/11
  // §14.12.3 + :11016).
  const sanitizedOpts = verdictFoldOptions(opts);
  const doorOptionFaults = (safeIsArray(sanitizedOpts.optionFaults) ? sanitizedOpts.optionFaults : [])
    .filter((f) => /cycle-3 B2 reentrancy/.test(f.reason) || f.reason.includes('"ownerIdentity"'));
  if (doorOptionFaults.length > 0) {
    return {
      ok: false,
      errors: doorOptionFaults.map((f) => `supplied options carrier is REFUSED — the waiver intake door takes no pairing assertion from a carrier the gate itself refuses: ${f.reason} (cycle-4 B2-fix; docs/11 §14.12.3 posture, :11016 positive assurance)`),
    };
  }
  // audit-5c5 doors-R3 — the SAME malformed-identity refusal as the
  // resolution door above (cycle-2 CONFIRMED DEFECT: this door used
  // to answer ok:true for opts.ownerIdentity null/{}/42 while the
  // verdict gate blocks the same handoff; the waiver is the MORE
  // privileged act — its matching is owner authority ONLY, so an
  // identity carrier that verifies nothing voids the whole matching
  // question — docs/11:11016 + §14.10.3 R6). Like the resolution
  // door, it consults the ONCE-STORED identity outcome
  // (IDENTITY_FAILURE, cycle-3 G1 channel — cycle-4 B2-fix): zero
  // raw re-reads, a durably failed carrier (cycle-4 B1) refused
  // here too.
  {
    const doorIdentityFault = (sanitizedOpts as Record<symbol, { fault: { recordId: string; reason: string } | null } | undefined>)[IDENTITY_FAILURE]?.fault ?? null;
    if (doorIdentityFault !== null) {
      return {
        ok: false,
        errors: [
          `supplied opts.ownerIdentity is malformed — the waiver intake door CANNOT assert an owner-matched pairing (§14.7) against an identity that carries NO assurance: refused fail closed, reported (audit-5c5 doors-R3; docs/11:11016; the fold refuses the same handoff with a BLOCKING integrity fault — audit-5c4 R3) [${doorIdentityFault.reason}]`,
        ],
      };
    }
  }

  // OPENNESS IS PAIRING-BASED (audit-4c F2, docs/11:11033): the
  // escape is consumed at a line only by a complete §14.10.3
  // act/effect pair — a bare earlier act never consumes.
  // audit-5c4 F-V2: verdictFoldOptions — the pairing under an
  // intake door NEVER trusts digests, whatever the caller's opts
  // object carries at runtime. cycle-4 B2-fix: the SAME single
  // sanitized snapshot serves pairing (no second pass).
  // cycle-8 terra audit finding 3: ONE touch per pass (see the
  // resolution door) — scan taken here, handed to the pairing; the
  // returned scan outcome survives on `pairing.scan`. cycle-9
  // finding 4 applies identically: no cross-call memo is sound under
  // this door's freshness contract (see the resolution door).
  const scan = readablePrefix(prefix); // audit-4c4: never dereference a non-record entry
  const pairing = pairEscapeActs(prefix, sanitizedOpts, scan);
  // audit-4c4 container-trap (terra F4 repro): identical rule to the
  // resolution door — the MORE privileged act's door asserts nothing
  // on a prefix it cannot scan: ok:false, cited, fail closed.
  if (scan.faulted || pairing.scan.faulted) {
    return { ok: false, errors: [`matching REFUSED — ${containerFault().reason} (audit-4c4 container-trap; the waiver intake door asserts nothing on an unscannable prefix)`] };
  }
  const readable = scan.records;
  const idx = readable.findIndex((p) => p.kind === "scope-escape-waiver" && p.id === r.id);
  const upto = idx === -1 ? readable : readable.slice(0, idx);
  const wv = r as unknown as EscapePrefixRecord & { id: string; episodeId: string };
  const match = matchOpenEscape(upto, wv, pairing);
  if (match === null) {
    const raw = readable.find((p) => p.kind === "scope-escape" && p.id === wv.escapeId);
    if (raw === undefined) {
      errors.push(`escapeId "${String(wv.escapeId)}" names no scope-escape record in the prefix before this line (waiver matching: exists-and-unresolved)`);
    } else {
      errors.push(`escapeId "${String(wv.escapeId)}" is not open at this line (a consumed escape cannot be consumed twice — one act, one record, §14.10.3)`);
    }
    return { ok: false, errors };
  }
  if (raw_episode_of(match) !== wv.episodeId) {
    errors.push(`episodeId "${wv.episodeId}" does not match the escape's episode "${raw_episode_of(match)}"`);
  }
  return { ok: errors.length === 0, errors };
}

/* ===================== the three-state fold ========================== */

/** The three obligation states, exactly (v7 c5-M3: "an escape's
 * obligation has exactly three states"). `waived` is DISTINCT from
 * `resolved`: the escape stays FACTUALLY unresolved — only the
 * blocking effect on FUTURE boundaries ends. */
export type EscapeObligationState = "open" | "resolved" | "waived";

/** One escape's replay-derived entry. `resolvedBy`/`waivedBy` name
 * the record line that consumed the escape (never the act — the act
 * is provenance, the record is the durable fact). */
export interface EscapeStateEntry {
  readonly escapeId: string;
  readonly episodeId: string;
  readonly cycle: number;
  readonly taskId: string;
  readonly authId: string;
  readonly state: EscapeObligationState;
  readonly resolvedBy: string | null;
  readonly waivedBy: string | null;
  /** 0-based index into the fold's `escapes` array (round-15c audit
   * E-7: NOT the absolute ledger line — foreign-episode and
   * malformed records before it deflate it; `escapes[e.line] === e`
   * is the only guaranteed reading) */
  readonly line: number;
}

export interface EscapeFold {
  /** every escape event of the episode, append order */
  readonly escapes: readonly EscapeStateEntry[];
  /** the blocking set: state === "open" (v6 c4-B3 — resolved AND
   * waived escapes are excluded; treating `waived` as blocking is
   * the pre-fold reading that fails C20-F1) */
  readonly open: readonly EscapeStateEntry[];
  /** fold-level integrity reports (duplicate escape ids, refused
   * second consumptions, unpaired records) — reported, never
   * thrown */
  readonly errors: readonly string[];
  /**
   * THE BLOCKING-FAULT SET (audit-4c F4; §14.12.3 history-integrity
   * posture — an integrity fault is NEVER permission to close
   * clean; the §14.12.3 verdict table, docs/11:7818/7929, lists
   * `history-integrity-fault` and "escape-obligation open without
   * waiver" among the needs-owner/unclosable-clean conditions).
   * EXACT BLOCKING RULE (stated per the audit-4c F4 directive): a
   * fault is recorded iff the prefix holds
   *  (a) a MALFORMED `scope-escape` record (shape-door failure —
   *      the escape never enters the fold, yet an unreadable escape
   *      fact may never open clean closure),
   *  (b) a MALFORMED `scope-escape-resolution`/`scope-escape-waiver`
   *      record (shape-door failure at the record's own line), or
   *  (c) an ACT PAIRING CONFLICT on a privileged record — the
   *      sticky F3 conflict (>=2 acts claiming one record, or any
   *      claim arriving after a claim on that record was reported
   *      rejected: ALL claims are rejected forever), or
   *  (d) an {@link EscapeFoldOptions.invalidIds} entry that
   *      actually removed a record of THIS episode from the fold
   *      (audit-4c3 P7: the disproven-authority skip is itself a
   *      history-integrity-fault path — docs/11:11040–11044 "the
   *      episode ENTERS history-integrity-fault" — so a skipped
   *      record is REPORTED, never silently; marking a
   *      NON-privileged record (e.g. a scope-escape event, which
   *      docs/11:11048 licenses skipping NOT at all) must never
   *      clear an obligation quietly).
   * NOT faults (plain `errors`): a second consumption attempt on an
   * already-consumed escape, a dangling act naming no record, a
   * payload/record field mismatch, a digest- or owner-identity-
   * refused act, and an escapeId naming no escape — these refuse
   * consumption and leave the escape OPEN (and an open escape
   * blocks by itself, so they need no fault to block).
   * Boundary predicates treat ANY integrityFaults entry as
   * blocking: needsOwner true, cleanCloseAllowed false, citing the
   * fault.
   */
  readonly integrityFaults: readonly { readonly recordId: string; readonly reason: string }[];
  /**
   * True iff the fold VERIFIED every consumption against a supplied
   * {@link OwnerIdentity} (F1b). False when no ownerIdentity was
   * supplied — consumers that require owner-identity assurance MUST
   * refuse to trust a fold with `ownerIdentityVerified === false`
   * even though every consumption it made re-derived its act
   * digest (the pure half of §14.14.4's identity clause).
   */
  readonly ownerIdentityVerified: boolean;
}

export interface EscapeFoldOptions {
  /** Ids of privileged records PROVEN invalid (forged or
   * digest-disproven — the proof arrives from the caller; see
   * {@link authorityRecompute}). Replay skips these records entirely
   * (docs/11:11048 "prefix replay skips invalid privileged
   * records"), so their state effects vanish and the escapes they
   * had consumed recompute to `open`. */
  readonly invalidIds?: ReadonlySet<string>;
  /** Owner-identity truth gathered at intake (F1b; docs/11:11016 +
   * §14.10.3 R6/records.ts:579). When supplied, a consuming record
   * whose `authority` !== this authority, whose consuming act's
   * `channel` !== this authority, or whose
   * `channelIsCharacterDevice` is false NEVER consumes (reported,
   * fail closed). When absent the fold still refuses any act whose
   * `payloadDigest` fails re-derivation (F1a) and reports
   * `ownerIdentityVerified: false` — and since audit-5c4 F-V1 the
   * VERDICT gate treats a consumption under an unverified identity
   * as blocking (docs/11:11016 "the authority is the episode
   * owner's (§14.7)" is positive assurance, not a shape check). */
  readonly ownerIdentity?: OwnerIdentity;
  /** CHECKER-UNAVAILABLE HANDOFF (audit-5c4 F-V3; §14.12.3: a
   * checker that fails must not suppress the report and must not
   * license a clean claim). Entries name privileged records whose
   * invalidity check THREW — validity is unknown, which is neither
   * proof of validity nor of forgery. The fold turns every entry
   * into a BLOCKING {@link EscapeFold.integrityFaults} entry
   * (unknown validity is never permission to close clean); the
   * verdict APIs accept this channel so the handoff survives to a
   * later boundary (the F-V3 defect: `authorityRecompute`'s
   * checker-faults had no path into a fresh `boundaryVerdict`).
   * Malformed entries fail closed too (a non-object entry or a
   * missing/empty `recordId` becomes a fault citing the malformed
   * entry, never a silent drop). An EMPTY array means "the checker
   * reported no unavailable records" — same as absent (the
   * `invalidIds` posture: a handoff that names nothing removes no
   * assurance). Entries must NOT be forged — use
   * {@link authorityRecompute} and `invalidIds` for PROVEN
   * invalidity (docs/11:11043). */
  readonly checkerFaults?: readonly { readonly recordId: string; readonly reason: string }[];
}

/**
 * INTERNAL fold options (audit-5c4 F-V2). `trustActDigests` is
 * DELIBERATELY absent from the public {@link EscapeFoldOptions}:
 * a public carrier made every verdict API swallow a
 * digest-mismatched (self-disproven, §14.10.3, records.ts:750)
 * act — the F-V2 bypass. The ONLY legal setting is
 * {@link authorityRecompute}'s "before" fold (the state as it
 * stood when the boundaries were evaluated), which passes this
 * shape through the internal call; the verdict APIs
 * ({@link boundaryVerdict}, {@link boundaryNeedsOwner},
 * {@link escapeObligationPending}) force the flag OFF on their
 * internal fold call, so a hostile caller who stuffs the property
 * back in at runtime still cannot trust digests through them.
 */
export interface InternalEscapeFoldOptions extends EscapeFoldOptions {
  /** INTERNAL ONLY — see the F-V2 note on this interface. */
  readonly trustActDigests?: boolean;
  /** INTERNAL ONLY (cycle-2 X2): unreadable-option faults produced by
   * {@link readFoldOptions} when a caller-supplied option is a getter
   * that THROWS. They ride to the fold body here and land in
   * {@link EscapeFold.integrityFaults} (BLOCKING, reported — a host
   * that makes an option unreadable proves nothing and must not crash
   * the gate nor let the option be silently treated as absent,
   * docs/11 §14.12.3 posture). */
  readonly optionFaults?: readonly { readonly recordId: string; readonly reason: string }[];
}

/** Coerce the supplied {@link EscapeFoldOptions.invalidIds} handoff
 * (cycle-2 X1; the audit-5c4 R2 doctrine applied to the LAST option
 * channel that still crashed): CONFIRMED DEFECT — foldEscapeStates/
 * boundaryVerdict/boundaryNeedsOwner/escapeObligationPending threw
 * `TypeError: invalid.has is not a function` for any non-Set supply
 * (an array of ids, a string, a number, even an explicit null —
 * HEAD read `opts.invalidIds ?? new Set()` and called `.has`).
 * Fail closed, reported, NEVER thrown: absent means ONLY
 * `undefined`; a real Set (or Set-like: has-function + size-number,
 * so cross-realm Sets survive) is honored; every other supply is a
 * malformed proven-invalid handoff that removes nothing on its own
 * and becomes a BLOCKING integrity fault (a proven-invalid list the
 * fold cannot read is exactly as untrustworthy as the malformed
 * checkerFaults handoff of R2 — docs/11 §14.12.3: a handoff that
 * fails must not suppress the report and must not license a clean
 * claim). The skip itself does NOT happen under a malformed handoff
 * — inventing invalidations from an unreadable list would be
 * fail-OPEN; blocking is the sound half. */
function normalizeInvalidIds(supplied: unknown): { ids: ReadonlySet<string>; fault: { recordId: string; reason: string } | null } {
  if (supplied === undefined) return { ids: new Set<string>(), fault: null };
  // cycle-22 fence: `instanceof Set` / `Array.isArray` on the
  // SUPPLIED carrier run getPrototypeOf/IsArray on it — a revoked
  // Proxy throws there, crashing the fold (whose documented posture
  // is: malformed handoff = reported BLOCKING fault, never a crash).
  if (safeIsInstance(supplied, Set)) return { ids: supplied as ReadonlySet<string>, fault: null };
  let duck = false;
  try {
    duck = supplied !== null && typeof supplied === "object" &&
      typeof (supplied as { has?: unknown }).has === "function" &&
      typeof (supplied as { size?: unknown }).size === "number";
  } catch {
    duck = false; // hostile getter on has/size — unreadable, fail closed below
  }
  if (duck) return { ids: supplied as ReadonlySet<string>, fault: null };
  // A revoked proxy passes the typeof-duck prelude untouched (every
  // probe threw) — the kind description goes through fenced helpers
  // and even those can fail when the value IS the revoked proxy
  // (cycle-22): answer with a fault, never an escaping TypeError.
  let kind: string;
  try {
    kind =
      supplied === null
        ? "null"
        : safeIsArray(supplied)
          ? "an array"
          : `a ${typeof supplied}`;
  } catch {
    kind = "an unreadable value (a revoked proxy or a trap that throws)";
  }
  return {
    ids: new Set<string>(),
    fault: {
      recordId: "",
      reason: `invalidIds is ${kind}, not a Set — a malformed proven-invalid handoff removes nothing on its own and is a BLOCKING fault, never silently treated as absent and never a crash (cycle-2 X1; docs/11 §14.12.3 posture, the audit-5c4 R2 doctrine)`,
    },
  };
}

/** Coerce supplied checker-fault entries into blocking integrity
 * faults (audit-5c4 F-V3; hardened by audit-5c4 R2 per docs/11
 * §14.12.3 posture — an unreadable unknown-validity handoff is a
 * blocking fault, never a silent drop). ABSENT means ONLY
 * `undefined` or an actual Array of length 0 ("the checker reported
 * no unavailable records" — the invalidIds posture: a handoff that
 * names nothing removes no assurance). Fail closed on every other
 * malformation:
 *  - any SUPPLIED NON-ARRAY value (null, an object, a string, …) ⇒
 *    ONE blocking fault (recordId "") citing the malformed handoff;
 *  - each SPARSE SLOT (i in range but `!(i in supplied)` — holes
 *    forEach/for-of skip) ⇒ a blocking fault naming the slot index;
 *  - a non-object entry or a missing/empty recordId ⇒ the existing
 *    per-entry fault citing the entry. */
function foldCheckerFaults(
  supplied: unknown,
): { faults: { recordId: string; reason: string }[]; note: string | null } {
  if (supplied === undefined) return { faults: [], note: null };
  // cycle-22 fence: IsArray on a revoked-Proxy carrier THROWS — an
  // undecidable array test is conservatively NOT-an-array (the
  // malformed-handoff blocking fault, never a crash escaping the
  // documented never-throws fold).
  if (!safeIsArray(supplied)) {
    return {
      faults: [{
        recordId: "",
        reason: `checkerFaults is a ${supplied === null ? "null" : typeof supplied}, not an array — a malformed unknown-validity handoff is a BLOCKING fault, never silently treated as absent (audit-5c4 R2; docs/11 §14.12.3 posture)`,
      }],
      note: "checkerFaults supplied non-array — refused fail closed (audit-5c4 R2)",
    };
  }
  if (supplied.length === 0) return { faults: [], note: null };
  const faults: { recordId: string; reason: string }[] = [];
  let note: string | null = null;
  for (let i = 0; i < supplied.length; i++) {
    if (!(i in supplied)) {
      // sparse hole: forEach AND for-of both skip it — the indexed
      // `in` test is the only way a hole reaches a fault (R2).
      faults.push({
        recordId: "",
        reason: `checkerFaults slot #${i} is a sparse hole (in range, never assigned) — a missing handoff entry is a BLOCKING fault, never a silent drop (audit-5c4 R2; docs/11 §14.12.3 posture)`,
      });
      note = `checkerFaults slot #${i} is a sparse hole — reported fail closed (audit-5c4 R2)`;
      continue;
    }
    const entry: unknown = supplied[i];
    if (entry === null || typeof entry !== "object" || typeof (entry as { recordId?: unknown }).recordId !== "string" || (entry as { recordId: string }).recordId === "") {
      faults.push({ recordId: "", reason: `checkerFaults entry #${i} is malformed (audit-5c4 F-V3 — an unreadable unknown-validity handoff is a blocking fault, never a silent drop)` });
      note = `checkerFaults entry #${i} malformed — reported fail closed (audit-5c4 F-V3)`;
      continue;
    }
    const e = entry as { recordId: string; reason?: unknown };
    faults.push({
      recordId: e.recordId,
      reason: `${typeof e.reason === "string" && e.reason !== "" ? e.reason : "authority invalidity checker failed; validity is unknown (§14.12.3)"} (checker-unavailable handoff, audit-5c4 F-V3 — unknown validity is never permission to close clean)`,
    });
  }
  return { faults, note };
}

/**
 * audit-5c4 R3 (docs/11:11016 + §14.10.3 R6; fail-closed, reported,
 * NEVER thrown — the module posture): a SUPPLIED ownerIdentity is
 * usable assurance only when well-formed: a non-null non-array
 * OBJECT with a string `authority` and `channelIsCharacterDevice`
 * STRICTLY true. Anything else (null, a primitive, an array, `{}`,
 * a non-string authority, channelIsCharacterDevice not true) is
 * SUPPLIED-BUT-MALFORMED: it can verify nothing, so it yields a
 * BLOCKING integrity fault naming the malformed option AND
 * `ownerIdentityVerified: false` — never a crash (HEAD's pairing
 * dereferenced `opts.ownerIdentity.authority` and threw
 * TypeError on a null identity, R3).
 */
/** The SANITIZED identity snapshot a valid check produces (cycle-2
 * T3): a plain null-prototype object holding the two verified field
 * VALUES — consumers (the pairing, the doors) use the snapshot and
 * never re-read the caller's carrier, so a stateful or hostile
 * getter cannot throw a second time inside the check's consumers. */
export interface OwnerIdentitySnapshot {
  readonly authority: string;
  readonly channelIsCharacterDevice: true;
}

/**
 * audit-5c4 R3 (docs/11:11016 + §14.10.3 R6; fail-closed, reported,
 * NEVER thrown — the module posture): a SUPPLIED ownerIdentity is
 * usable assurance only when well-formed: a non-null non-array
 * OBJECT with a string `authority` and `channelIsCharacterDevice`
 * STRICTLY true. Anything else (null, a primitive, an array, `{}`,
 * a non-string authority, channelIsCharacterDevice not true) is
 * SUPPLIED-BUT-MALFORMED: it can verify nothing, so it yields a
 * BLOCKING integrity fault naming the malformed option AND
 * `ownerIdentityVerified: false` — never a crash (HEAD's pairing
 * dereferenced `opts.ownerIdentity.authority` and threw
 * TypeError on a null identity, R3).
 * cycle-2 T3 (CONFIRMED DEFECT): the field reads THEMSELVES were
 * unguarded — `{ get authority(){ throw } }` (or the same on
 * `channelIsCharacterDevice`) threw out of the CHECK itself at both
 * intake doors and in pairing, bypassing every R3 guard. Both nested
 * reads now run under {@link getField}; ANY read failure is
 * malformed-with-fault ("nested read failed", citing the R3/doors-R3
 * lineage — an identity whose fields cannot be read carries no more
 * assurance than `{}`). On success the check returns a SANITIZED
 * snapshot ({@link OwnerIdentitySnapshot}) and every consumer (the
 * fold's pairing, the doors) uses the snapshot values, never a
 * second Get on the caller's object.
 */
export function ownerIdentityAssuranceCheck(v: unknown): {
  valid: boolean;
  fault: { recordId: string; reason: string } | null;
  identity: OwnerIdentitySnapshot | null;
} {
  if (v === undefined) return { valid: false, fault: null, identity: null }; // absent: no assurance, no fault (the F-V1 unassured-consumption gate owns that case)
  // cycle-3 B1 (BLOCKER, terra-v3-B audit on 1a12264): the CARRIER is
  // the assurance subject — a carrier (object/function) whose
  // assurance read or screening EVER failed is durably unassuried.
  // The FIRST operation after the undefined early-return consults the
  // module-level FAILED_IDENTITY_CARRIERS WeakSet and returns the
  // blocking IDENTITY_DURABLE_FAULT WITHOUT TOUCHING THE CARRIER
  // AGAIN — zero field reads, so a poisoned getter is never granted a
  // second look (and never a second chance to erase its own evidence
  // by succeeding later; docs/11:11016, §14.12.3 fail-closed +
  // reported-never-silent).
  if (v !== null && (typeof v === "object" || typeof v === "function") && FAILED_IDENTITY_CARRIERS.has(v)) {
    return { valid: false, fault: IDENTITY_DURABLE_FAULT, identity: null };
  }
  // cycle-3 G2 (BLOCKER): the shape screening itself must never throw.
  // A REVOKED Proxy answers `typeof` with "object" but throws on
  // almost every other operation — `Array.isArray(v)` propagated
  // `TypeError: Cannot perform 'IsArray' on a proxy that has been
  // revoked` out of the check (and out of boundaryVerdict, which
  // calls it during option sanitization). Any exception during the
  // screening is an unreadable carrier: malformed-with-fault, never
  // a crash (docs/11 §14.12.3; the cycle-2 T3 lineage). Later field
  // reads go through getField, whose guard covers a revoked proxy's
  // throwing plain-property reads too.
  let isArrayLike = false;
  try {
    isArrayLike = Array.isArray(v);
  } catch {
    // cycle-3 B1: a carrier that rejects the shape screening itself
    // (a revoked Proxy) is a failed SCREENING — marked durably
    // (WeakSet.add/has never trap, so marking is safe even here).
    // (Array.isArray only ever throws on an object, but the guard is
    // kept total for type-safety.)
    if (v !== null && typeof v === "object") FAILED_IDENTITY_CARRIERS.add(v);
    return { valid: false, fault: IDENTITY_UNREADABLE_FAULT, identity: null };
  }
  if (v === null || typeof v !== "object" || isArrayLike) {
    return { valid: false, fault: IDENTITY_MALFORMED_FAULT, identity: null };
  }
  // cycle-2 T3: BOTH nested field reads are guarded. A throwing
  // getter is a malformed identity (unreadable fields carry no
  // assurance), reported fail closed — never a crash at the check,
  // at either door, or in pairing.
  const authority = getField(v, "authority");
  const channel = getField(v, "channelIsCharacterDevice");
  if (authority === UNREADABLE_FIELD || channel === UNREADABLE_FIELD) {
    // cycle-3 B1: a FAILED READ is evidence about the carrier — mark
    // it durably unassuried before returning (the check's last touch
    // on the object; see FAILED_IDENTITY_CARRIERS).
    FAILED_IDENTITY_CARRIERS.add(v);
    return { valid: false, fault: IDENTITY_NESTED_READ_FAULT, identity: null };
  }
  if (typeof authority !== "string" || channel !== true) {
    return { valid: false, fault: IDENTITY_MALFORMED_FAULT, identity: null };
  }
  // Sanitized snapshot (null prototype, verified values copied) —
  // consumers never touch the caller's carrier again.
  const identity: OwnerIdentitySnapshot = Object.assign(Object.create(null), {
    authority,
    channelIsCharacterDevice: true as const,
  });
  return { valid: true, fault: null, identity };
}

const IDENTITY_MALFORMED_FAULT: { recordId: string; reason: string } = Object.freeze({
  recordId: "",
  reason: `supplied ownerIdentity is malformed (a well-formed OwnerIdentity is a non-null object with a string authority and channelIsCharacterDevice === true) — it can carry NO assurance and must not crash the pairing: BLOCKING fault, fail closed, reported (audit-5c4 R3; docs/11:11016; §14.12.3 posture)`,
});

const IDENTITY_NESTED_READ_FAULT: { recordId: string; reason: string } = Object.freeze({
  recordId: "",
  reason: `supplied ownerIdentity is malformed — a nested field read FAILED (authority or channelIsCharacterDevice is a getter that threw: "nested read failed") — an identity whose fields cannot be read carries NO assurance and must not crash the check, either intake door, or the pairing: BLOCKING fault, fail closed, reported (cycle-2 T3; the audit-5c4 R3 / audit-5c5 doors-R3 lineage; docs/11:11016; §14.12.3 posture)`,
});

// cycle-3 G2 (BLOCKER, terra audit on 1a12264): a revoked Proxy — or
// any carrier that rejects the SHAPE screening itself — used to throw
// out of ownerIdentityAssuranceCheck (`Array.isArray` on a revoked
// proxy) and crash every exported verdict API. The screening is now
// guarded; the failure is reported as this BLOCKING fault, never a
// crash, never silent.
const IDENTITY_UNREADABLE_FAULT: { recordId: string; reason: string } = Object.freeze({
  recordId: "",
  reason: `supplied ownerIdentity is unreadable (the carrier itself rejects inspection — e.g. a revoked Proxy throws on the shape check) — an identity whose very existence cannot be screened carries NO assurance and must not crash the check, either intake door, or the pairing: BLOCKING fault, fail closed, reported (cycle-3 G2; the cycle-2 T3 lineage; docs/11:11016; §14.12.3 posture)`,
});

/**
 * cycle-3 B1 (BLOCKER, terra-v3-B audit on 1a12264): the DURABLE
 * failed-carrier registry. A carrier (object or function) whose
 * assurance read or shape screening EVER failed inside {@link
 * ownerIdentityAssuranceCheck} is added here — a WeakSet, so marking
 * holds no strong reference and a garbage carrier costs nothing. The
 * check's choke point consults it BEFORE any inspection: a marked
 * carrier is unassuried in EVERY pass, not just the pass where the
 * failure happened (the cycle-3 G1 per-pass storage ends with the
 * pass; the CARRIER outlives it, and terra's ruling is that a failed
 * read is evidence about the carrier, not about the pass —
 * otherwise a hostile getter erases its own failure by being queried
 * again in a fresh pass). MARKING RULE (deliberately narrow): only
 * READ/screening failures mark (the IDENTITY_NESTED_READ_FAULT and
 * IDENTITY_UNREADABLE_FAULT branches). A malformed-but-fully-readable
 * carrier is a VALUE defect, not evidence about the carrier — a
 * plain `{}` the caller later completes must still be able to
 * verify. Lifetime: the marking is permanent for the carrier object
 * (no recovery path exists by design: an object that lied once
 * cannot be un-lied; the caller's only route to assurance is a
 * FRESH carrier, which is trivially available and distinguishable).
 * Marking/consulting NEVER touches the carrier (WeakSet operations
 * are trap-free), so a poisoned getter records zero extra Gets.
 */
const FAILED_IDENTITY_CARRIERS = new WeakSet<object>();

/** cycle-3 B1: the BLOCKING fault a durably-failed carrier answers
 * with on every later pass — replaces (never joins) the per-pass
 * read fault, so the carrier's failure still reaches each verdict
 * exactly ONCE per pass. */
const IDENTITY_DURABLE_FAULT: { recordId: string; reason: string } = Object.freeze({
  recordId: "",
  reason: `supplied ownerIdentity carrier is DURABLY UNASSURED — this very object previously FAILED its assurance read (a field getter threw or the carrier rejected screening), and a carrier whose inspection ever failed carries NO assurance in any later pass: the check refuses it BEFORE touching it again (zero further Gets): BLOCKING fault, fail closed, reported (cycle-3 B1; docs/11:11016 owner-identity assurance; §14.12.3 fail-closed + reported-never-silent)`,
});

/** The record kinds whose invalidity the disproven-authority rule
 * names (docs/11:11043: "a resolution/waiver's owner-act"). */
export const PRIVILEGED_ESCAPE_KINDS: readonly string[] = Object.freeze([
  "scope-escape-resolution",
  "scope-escape-waiver",
]);

// O(1) membership companion (cycle-7): the array stays the exported
// contract; hot loops query this Set instead of `Array.includes`.
const PRIVILEGED_ESCAPE_KIND_SET: ReadonlySet<string> = new Set(PRIVILEGED_ESCAPE_KINDS);

/** cycle-7 F5: the kind→verdict mapping DERIVED from
 * PRIVILEGED_ESCAPE_KINDS (index 0 = resolution consumes via
 * "resolve", index 1 = waiver via "waive") — the per-record fast
 * doors never hardcode which kind is which. */
const PRIVILEGED_KIND_VERDICT: readonly ["resolve", "waive"] = (() => {
  if (PRIVILEGED_ESCAPE_KINDS[0] !== "scope-escape-resolution" || PRIVILEGED_ESCAPE_KINDS[1] !== "scope-escape-waiver") {
    throw new Error("cycle-7 F5 derivation: PRIVILEGED_ESCAPE_KINDS must be [resolution, waiver]");
  }
  return ["resolve", "waive"];
})();

function isPrivilegedConsumptionAct(r: EscapePrefixRecord): boolean {
  return r.kind === "owner-act" && (r.op === "scope-escape-resolution" || r.op === "scope-escape-waiver");
}

/**
 * Pair every escape-consumption ACT with the record it authorizes,
 * over the (already-skipped) prefix. The binding is the effect
 * binding (§14.10.3, records.ts:757: exactly one id) PLUS
 * field-for-field payload/record equality (schema:3719):
 *  - resolution act payload `{escapeId, taskId, decision, authId,
 *    noteDigest|null}` vs the resolution record's fields;
 *    `noteDigest` is `digestOf(record.note)` (the canonical sha256
 *    binding the note's bytes); the explicit-null member pairs ONLY
 *    with an empty-string note (null = "no bytes to bind"; a
 *    non-empty note against a null digest is a mismatch — refusing
 *    the null member outright would reproduce the c7-B1 defect of
 *    refusing every conforming act).
 *  - waiver act payload `{escapeId}` exactly vs the waiver record.
 * audit-4c enforcement added to the pairing itself:
 *  - F1a (docs/11:11021–11023 "one act, one record"; §14.10.3 the
 *    payloadDigest re-derivation standard, records.ts:750): an act
 *    whose `payloadDigest` does NOT re-derive via
 *    `ownerActPayloadDigest` NEVER pairs (fail closed, reported).
 *    `opts.trustActDigests` is the one documented exemption — the
 *    "as it stood before the discovery" fold of
 *    {@link authorityRecompute} only.
 *  - F1b (docs/11:11016 "the authority is the episode owner's
 *    (§14.7)"; §14.10.3 R6/records.ts:579): when `opts.ownerIdentity`
 *    is supplied, a consuming record whose `authority` !== the owner
 *    authority, a consuming act whose `channel` !== the owner
 *    authority, or `channelIsCharacterDevice === false` refuses the
 *    pair (reported, fail closed).
 *  - F3: conflicts are STICKY — once >=2 well-formed claims hit one
 *    record, EVERY claim on that record (present and future) is
 *    rejected forever; duplicate ACT ids are rejected (one record,
 *    one id) and a second act under an already-paired act id never
 *    pairs. An act reused across two records is reported and pairs
 *    with NEITHER (double-spend, fail-closed).
 */
interface ActPairing {
  /** record id → act id (the consuming pair) */
  readonly byRecord: ReadonlyMap<string, string>;
  /** act id → record id */
  readonly byAct: ReadonlyMap<string, string>;
  readonly errors: readonly string[];
  /** sticky F3 conflicts (record id + why) — BLOCKING integrity
   * faults (audit-4c F4 rule (c)) */
  readonly conflicts: readonly { readonly recordId: string; readonly reason: string }[];
  /** cycle-8 terra audit finding 3: the carrier-scan outcome is
   * carried on the RETURNED pairing (never module state) — a
   * caller holding the pairing can tell a complete pairing from
   * one built on a partial/empty scan. `records` is the safe view
   * the pairing actually walked. */
  readonly scan: ContainerScan;
}

/**
 * cycle-9 terra audit FIX (finding 1 BLOCKER): the pairing is a pure
 * function of the RECORD FIELDS pairEscapeActs reads — and a
 * caller-owned record can mutate those fields in place between calls
 * (audit doctrine: the carrier AND ITS ELEMENTS may be stateful;
 * only the raw CONTAINER gets the one-touch contract, never the
 * pairing answer). A WeakMap memo keyed on the container revalidated
 * element REFERENCES, which an in-place field mutation cannot be
 * detected by: REPRO (transcripted twice) — mutate one act's
 * `effectRecordIds` in place and a second door call on the SAME
 * array returned the stale ok:true pairing where a fresh-array call
 * returned ok:false. Container identity is NOT a sound cache key for
 * a field-derived pairing, so the memo is REMOVED: the pairing is
 * recomputed per door call exactly as HEAD did. The fold's
 * quadratic-fold fix keeps the linear win WITHOUT a memo: the
 * hoisted {@link buildFoldDoorContext} pairs ONCE over the fold's
 * own fresh `live` array, and no per-record door call consults any
 * module-state cache.
 *
 * cycle-8 terra audit finding 3 (unchanged): the caller may hand in
 * its scan so the hostile carrier is touched at most once per pass;
 * the outcome rides the RETURNED pairing (`scan`), never module
 * state.
 */
function pairEscapeActs(prefixIn: readonly EscapePrefixRecord[], opts: InternalEscapeFoldOptions = {}, scanIn?: ContainerScan): ActPairing {
  const scan = scanIn ?? readablePrefix(prefixIn); // audit-4c4: never dereference a non-record entry
  return pairEscapeActsInner(prefixIn, opts, scan);
}
function pairEscapeActsInner(prefixIn: readonly EscapePrefixRecord[], opts: InternalEscapeFoldOptions, scan: ContainerScan): ActPairing {
  const prefix = scan.records;
  const errors: string[] = [];
  const conflicts: { recordId: string; reason: string }[] = [];
  const byRecord = new Map<string, string>();
  const byAct = new Map<string, string>();
  const conflicted = new Set<string>(); // sticky (F3)
  const idCounts = new Map<string, number>();
  for (const r of prefix) idCounts.set(r.id, (idCounts.get(r.id) ?? 0) + 1);
  const records = new Map<string, EscapePrefixRecord>();
  // O(1) collision probe: ids held by NON-privileged records (was an
  // O(n) `prefix.some` per privileged record — quadratic, cycle-7).
  const nonPrivilegedIds = new Set<string>();
  for (const r of prefix) {
    if (!PRIVILEGED_ESCAPE_KIND_SET.has(r.kind) && typeof r.id === "string") nonPrivilegedIds.add(r.id);
  }
  for (const r of prefix) {
    if (PRIVILEGED_ESCAPE_KIND_SET.has(r.kind) && typeof r.id === "string") {
      const previous = records.get(r.id);
      if (previous === undefined && nonPrivilegedIds.has(r.id)) {
        conflicted.add(r.id);
        errors.push(`privileged record id "${r.id}" collides with another record`);
        conflicts.push({ recordId: r.id, reason: "privileged record id collides with another record" });
      }
      if (previous !== undefined) {
        // §14.10.3: identical privileged-record redelivery is idempotent.
        const previousDigest = digestOfCaller(previous);
        const identical = previousDigest !== null && previousDigest === digestOfCaller(r);
        if (!identical) {
          errors.push(`privileged record id "${r.id}" appears twice with different contents`);
          conflicted.add(r.id);
          conflicts.push({ recordId: r.id, reason: "divergent privileged records share an id" });
        }
        continue;
      }
      records.set(r.id, r);
    }
  }
  for (const act of prefix) {
    if (!isPrivilegedConsumptionAct(act)) continue;
    const actId = act.id;
    if ((idCounts.get(actId) ?? 0) > 1) {
      errors.push(`owner-act id "${actId}" appears twice (one record, one id) — neither copy pairs`);
      conflicts.push({ recordId: actId, reason: "duplicate owner-act id in the prefix" });
      continue;
    }
    // F1a (fail closed): a digest that fails re-derivation disproves
    // the permission — the act pairs with NOTHING.
    if (opts.trustActDigests !== true && !ownerActDigestValidOrThrow(act)) {
      errors.push(`act "${actId}": payloadDigest does not re-derive from {op,payload} (digest-mismatched — §14.10.3, records.ts:750) — never pairs, consumption refused (audit-4c F1a)`);
      continue;
    }
    const eff = act.effectRecordIds;
    if (!safeIsArray(eff) || eff.length !== 1 || typeof eff[0] !== "string") {
      errors.push(`act "${actId}": effectRecordIds must be exactly one record id (the record the act authorizes, §14.10.3 effect binding)`);
      continue;
    }
    const rec = records.get(eff[0]);
    if (rec === undefined) {
      errors.push(`act "${actId}": effectRecordIds names "${eff[0]}" — no scope-escape-resolution/waiver record with that id exists (one act, one record)`);
      continue;
    }
    const expectedKind = act.op === "scope-escape-resolution" ? "scope-escape-resolution" : "scope-escape-waiver";
    if (rec.kind !== expectedKind) {
      errors.push(`act "${actId}" (op ${String(act.op)}): effect record "${rec.id}" has kind "${String(rec.kind)}" (expected "${expectedKind}")`);
      continue;
    }
    const p = (act.payload ?? {}) as Record<string, unknown>;
    let mismatch: string | null = null;
    if (act.op === "scope-escape-resolution") {
      const closedOk =
        Object.keys(p).every((k) => ["escapeId", "taskId", "decision", "authId", "noteDigest"].includes(k)) &&
        Object.keys(p).length === 5;
      if (!closedOk) {
        mismatch = `payload fields ${JSON.stringify(Object.keys(p))} != the closed {escapeId,taskId,decision,authId,noteDigest} (schema:3719)`;
      } else if (p.escapeId !== rec.escapeId || p.taskId !== rec.taskId || p.decision !== rec.decision || p.authId !== rec.authId) {
        mismatch = `payload ${JSON.stringify(p)} does not equal the record's {escapeId,taskId,decision,authId} (field-for-field, schema:3719)`;
      } else if (p.noteDigest === null) {
        if (rec.note !== "") mismatch = `noteDigest is null but the record's note is non-empty (null binds only an empty note)`;
      } else if (typeof p.noteDigest === "string" && isSha256Hex(p.noteDigest)) {
        // audit-4c2 F6 (same posture as audit-4c F5): the pairing is
        // documented REPORTED, NEVER THROWN — a record whose `note`
        // is absent/non-string (the record fails its own shape door)
        // or whose bytes the canonicalizer refuses is the extreme
        // mismatch: refuse the PAIR (the fold's shape door then
        // reports the record as a blocking integrity fault, rule
        // (b)), never let a CanonError escape pairEscapeActs.
        const noteValue = guardDerivationRead(() => rec.note);
        const derived: string | null = typeof noteValue === "string" ? canonOrUnknown(() => digestOf(noteValue), null) : null;
        if (derived === null) mismatch = `record "${rec.id}" carries no canonical string note to bind (noteDigest "${String(p.noteDigest)}" binds bytes the record does not have — schema:3721; the record's shape-door failure is reported by the fold)`;
        else if (p.noteDigest !== derived) mismatch = `noteDigest does not re-derive as digestOf(record.note) — the note's bytes are not bound (schema:3721)`;
      } else {
        mismatch = `noteDigest "${String(p.noteDigest)}" is neither null nor 64-char sha256 hex`;
      }
    } else {
      const closedOk =
        Object.keys(p).every((k) => k === "escapeId") && Object.keys(p).length === 1;
      if (!closedOk) {
        mismatch = `payload fields ${JSON.stringify(Object.keys(p))} != the closed {escapeId} (schema:3727)`;
      } else if (p.escapeId !== rec.escapeId) {
        mismatch = `payload.escapeId "${String(p.escapeId)}" != the record's escapeId "${String(rec.escapeId)}"`;
      }
    }
    if (mismatch !== null) {
      errors.push(`act "${actId}": ${mismatch}`);
      continue;
    }
    // F1b: owner identity (intake-gathered truth, docs/11:11016 +
    // §14.10.3 R6). Supplied ⇒ enforced on BOTH sides of the pair;
    // any violation refuses the pair (reported). These refusals are
    // NOT sticky conflicts: a later act from the real owner may
    // still form the pair (the refusal refuses only ITS pair).
    // audit-5c4 R3: a SUPPLIED-BUT-MALFORMED identity (null, {}, 42,
    // a non-string authority, channelIsCharacterDevice !== true)
    // can verify nothing — refuse the pair (fail closed, reported),
    // NEVER dereference it (HEAD threw TypeError on null). The fold
    // adds the blocking malformed-identity fault (R3(a)).
    // cycle-3 G1 (BLOCKER): an identity whose assurance read FAILED
    // once is a durable fact stored on the sanitized options — the
    // raw carrier was deleted from the snapshot, so the pairing must
    // refuse every claimed pair off the STORED failure (it never
    // re-reads, and could not re-verify, the carrier).
    const pairingIdentityFailure = (opts as Record<symbol, { fault: { recordId: string; reason: string } | null } | undefined>)[IDENTITY_FAILURE];
    if (pairingIdentityFailure !== undefined) {
      errors.push(`act "${actId}" / record "${rec.id}": the supplied ownerIdentity failed its assurance read (see the BLOCKING identity fault) — no assurance to pair against, consumption refused fail closed (cycle-3 G1; docs/11:11016)`);
      continue;
    }
    if (opts.ownerIdentity !== undefined) {
      // cycle-2 T3: the pairing consumes the SANITIZED snapshot the
      // check returns — it never re-reads opts.ownerIdentity's
      // fields, so a stateful/hostile getter cannot throw a second
      // time inside the pairing.
      const identityCheck = ownerIdentityAssuranceCheck(opts.ownerIdentity);
      if (!identityCheck.valid || identityCheck.identity === null) {
        errors.push(`act "${actId}" / record "${rec.id}": the supplied ownerIdentity is malformed — no assurance to pair against, consumption refused fail closed (audit-5c4 R3; docs/11:11016); the fold reports the malformed identity as a BLOCKING integrity fault`);
        continue;
      }
      const oi = identityCheck.identity;
      if (rec.authority !== oi.authority) {
        errors.push(`act "${actId}" / record "${rec.id}": record authority "${String(rec.authority)}" !== the episode owner authority "${oi.authority}" (§14.14.4, docs/11:11016 — the authority is the episode owner's) — consumption refused (audit-4c F1b)`);
        continue;
      }
      if (act.channel !== oi.authority) {
        errors.push(`act "${actId}": channel "${String(act.channel)}" !== the episode owner authority "${oi.authority}" (docs/11:11016 — the confirming channel is the owner's) — consumption refused (audit-4c F1b)`);
        continue;
      }
      if (oi.channelIsCharacterDevice !== true) {
        errors.push(`act "${actId}": the owner channel is NOT a character device (§14.10.3 R6: a tty path that is not a character device makes the act invalid — records.ts:579) — consumption refused (audit-4c F1b)`);
        continue;
      }
    }
    // F3: sticky conflict. Every well-formed claim is counted; the
    // second claim poisons the record forever.
    if (conflicted.has(rec.id)) {
      const why = `record "${rec.id}": claim by act "${actId}" rejected — this record's consumption is in PERMANENT conflict (every claim is rejected forever, audit-4c F3)`;
      errors.push(why);
      conflicts.push({ recordId: rec.id, reason: `claim by act "${actId}" rejected after a prior conflict (sticky, audit-4c F3)` });
      continue;
    }
    const prior = byRecord.get(rec.id);
    if (prior !== undefined) {
      errors.push(`record "${rec.id}" is claimed by acts "${prior}" and "${actId}" (consumption is one-for-one — an act/record pair is consumed once)`);
      byRecord.delete(rec.id); // fail closed: neither act counts
      const dropped = byAct.get(prior);
      if (dropped !== undefined && dropped === rec.id) byAct.delete(prior);
      conflicted.add(rec.id); // STICKY (audit-4c F3): all future claims die
      conflicts.push({ recordId: rec.id, reason: `claimed by >=2 acts ("${prior}" and "${actId}") — all claims rejected forever (audit-4c F3)` });
      continue;
    }
    byRecord.set(rec.id, actId);
    byAct.set(actId, rec.id);
  }
  return { byRecord, byAct, errors, conflicts, scan };
}

/** Find the escape an escapeId names, OPEN at the current replay
 * point (delegates to {@link openEscapeAt}). `null` ⇒ not found or
 * already consumed. */
function matchOpenEscape(
  upto: readonly EscapePrefixRecord[],
  consumer: EscapePrefixRecord,
  pairing: ActPairing,
): EscapePrefixRecord | null {
  return openEscapeAt(upto, consumer.escapeId, pairing);
}

/** The `scope-escape` record named `escapeId`, considering only
 * consumptions strictly inside `upto` (append order): returns the
 * escape record iff the escape exists in `upto` and has no valid
 * consumption before this line; null otherwise.
 * audit-4c F2 (docs/11:11033 "Waiver/resolution acts are consumed
 * one-for-one per §14.10.3 (one act, one record)"): consumption is
 * counted ONLY by a COMPLETE act/effect-record PAIR — both the act
 * and its effect record inside `upto` — exactly as the fold's
 * pairing map computes it. The HEAD reading counted a BARE earlier
 * act carrying the escapeId, so the valid ordering
 * [escape, act, record] was rejected (the act poisoned its own
 * record's matching). An UNPAIRED record (or bare act) still never
 * consumes — the fail-closed half is unchanged. */
/**
 * Audit #5 (openness index): `openEscapeAt`'s scan over `upto` ran
 * once per intake-door call inside the fold loop — O(|upto|) per
 * record, quadratic per fold. The consumption OPENNESS a pairing
 * implies is a function of the pairing's own walked records, so
 * derive it ONCE per pairing (O(n)) and answer each query in
 * O(log k): for every escapeId, the positions of its `scope-escape`
 * records and the earliest line at which a complete §14.10.3 pair
 * consumes it (both members in `upto`, the effect record FIRST
 * occurrence — the same first-occurrence rule the legacy loop's
 * lazily built `effById` map applied). Keyed on the pairing object
 * itself (WeakMap); `upto` is position-aligned with the pairing's
 * scan whenever the slice prefix spot-check passes, else the legacy
 * loop below answers (fail toward the original scan, never toward
 * a different answer). */
interface OpennessIndex {
  records: readonly EscapePrefixRecord[];
  /** escapeId → ascending positions of its scope-escape records */
  escPos: Map<string, number[]>;
  /** escapeId → earliest line (prefix length) at which a complete pair consumes it */
  consumedFrom: Map<string, number>;
}
// cycle-9 terra audit FIX: the openness index is built ONCE per
// pairing by its owner (the fold's hoisted door context) — no
// module-state WeakMap: the pairing object is rebuilt per door call
// (finding 1 removed the pairing memo), so a memo keyed on it could
// only ever serve a view the caller may have mutated in place.
function buildOpennessIndex(pairing: ActPairing): OpennessIndex {
  const records = pairing.scan.records;
  const escPos = new Map<string, number[]>();
  const privPos = new Map<string, number>();
  const privRec = new Map<string, EscapePrefixRecord>();
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    if (r === undefined) continue;
    if (r.kind === "scope-escape" && typeof r.id === "string") {
      let a = escPos.get(r.id);
      if (a === undefined) { a = []; escPos.set(r.id, a); }
      a.push(i);
    } else if (PRIVILEGED_ESCAPE_KIND_SET.has(r.kind) && typeof r.id === "string" && !privPos.has(r.id)) {
      privPos.set(r.id, i);
      privRec.set(r.id, r);
    }
  }
  const consumedFrom = new Map<string, number>();
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    if (r === undefined || !isPrivilegedConsumptionAct(r)) continue;
    const recId = pairing.byAct.get(r.id);
    if (recId === undefined) continue;
    const ePos = privPos.get(recId);
    if (ePos === undefined) continue;
    const eff = privRec.get(recId);
    // A failed read cannot be treated as an absent consumption: that
    // would incorrectly reopen an escape. Propagate it to the door's
    // refusal boundary (or the fold's blocking refusal).
    const eid = eff === undefined ? undefined : getField(eff, "escapeId");
    if (eid === UNREADABLE_FIELD) throw new Error("unreadable paired escapeId");
    if (typeof eid !== "string" || eid === "") continue;
    const from = Math.max(i, ePos) + 1;
    const prior = consumedFrom.get(eid);
    if (prior === undefined || from < prior) consumedFrom.set(eid, from);
  }
  return { records, escPos, consumedFrom };
}

function openEscapeAt(upto: readonly EscapePrefixRecord[], escapeId: string | undefined, pairing: ActPairing): EscapePrefixRecord | null {
  if (typeof escapeId !== "string" || escapeId === "") return null;
  const L = upto.length;
  // cycle-9 terra audit FIX: built per call (no WeakMap) — the
  // pairing is recomputed per door call, so an index cached on it
  // would only ever serve a caller-mutable view (finding 1).
  const index = buildOpennessIndex(pairing);
  // Position-alignment spot check: `upto` is a slice of the same
  // screened container the pairing walked, so shared first/last
  // elements prove the slice is position-aligned. Any mismatch
  // falls through to the legacy loop — never trusted.
  if (L <= index.records.length && (L === 0 || (upto[0] === index.records[0] && upto[L - 1] === index.records[L - 1]))) {
    const positions = index.escPos.get(escapeId);
    if (positions === undefined || positions.length === 0) return null;
    // last escape position strictly inside `upto` (binary search)
    let lo = 0;
    let hi = positions.length - 1;
    let pos = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const p = positions[mid];
      if (p !== undefined && p < L) { pos = p; lo = mid + 1; } else { hi = mid - 1; }
    }
    if (pos === -1) return null;
    const cf = index.consumedFrom.get(escapeId);
    if (cf !== undefined && L >= cf) return null;
    // Round-15c audit E-2: the FIRST occurrence inside `upto` is the
    // copy the fold's state entry carries (duplicates change nothing);
    // the last-position pick let a resolution matching the SECOND
    // (divergent) copy consume the escape while the entry reported
    // the first copy's identity — two sources of truth, fail-open.
    // The first position below `pos` is the earliest recorded one.
    const firstPos = positions.find((p) => p < L);
    if (firstPos === undefined) return null;
    return index.records[firstPos] ?? null;
  }
  let esc: EscapePrefixRecord | null = null;
  let consumed = false;
  // O(1) effect-record lookup: privileged id -> FIRST occurrence
  // inside `upto`, built ONCE per call (lazily — only when a paired
  // act exists). This replaces the inner `upto.find(...)` that ran
  // per paired act: O(|upto|) per act, quadratic per call (cycle-7).
  let effById: Map<string, EscapePrefixRecord> | null = null;
  for (const r of upto) {
    if (r.kind === "scope-escape" && r.id === escapeId) {
      // Round-15c audit E-2: FIRST copy wins — the copy the fold's
      // state entry carries; later copies change nothing (and a
      // divergent later copy is a blocking integrity fault below).
      if (esc === null) esc = r;
    } else if (isPrivilegedConsumptionAct(r)) {
      // the pair consumes only when BOTH members are inside `upto`
      // AND the effect record targets THIS escapeId (a pair for a
      // different escape consumes nothing here)
      const recId = pairing.byAct.get(r.id);
      if (recId !== undefined) {
        if (effById === null) {
          effById = new Map();
          for (const x of upto) {
            if (typeof x.id === "string" && PRIVILEGED_ESCAPE_KIND_SET.has(x.kind) && !effById.has(x.id)) effById.set(x.id, x);
          }
        }
        const effRec = effById.get(recId);
        if (effRec !== undefined && effRec.escapeId === escapeId) consumed = true;
      }
    }
  }
  return esc !== null && !consumed ? esc : null;
}

/* ============ cycle-9 terra audit: hoisted fold door context ======== */

/**
 * The loop-invariant inputs of the two intake doors, computed ONCE
 * per fold (cycle-9 terra audit, quadratic-fold fix): inside the
 * state loop the per-record door call re-sanitized the options,
 * re-scanned `live`, re-found the record's own position, and
 * re-sliced `upto` — O(n) work per record, O(n²) per fold. The door
 * verdict is a function of (the record's kind+id+fields, the
 * sanitized options carrier state, and the pairing/openness view of
 * `live`) — all loop-invariant — so the hoisted context answers
 * each door query against the shared {@link OpennessIndex} in
 * O(log n) with BYTE-IDENTICAL verdict semantics: every refusal
 * message is reproduced from the door's own template (carrier
 * refusal before identity refusal before matching; the resolution
 * and waiver variants differ exactly as the doors' do), and the
 * openness query replays the index fast path the legacy door calls
 * always took (the fresh scan of the plain `live` array is
 * element-for-element identical to the pairing's scan, so the
 * alignment spot check in {@link openEscapeAt} could only pass).
 *
 * cycle-9 FIX (finding 3 MAJOR): `live` is a fresh plain ARRAY, but
 * its ELEMENTS are caller-owned and may hold stateful getters that
 * pass the scan's early reads and throw on a LATER one (the exact
 * trap the legacy doors catch — cycle-2 T4: the door never throws).
 * A build failure reaches the enclosing fold's blocking refusal;
 * per-record matching has its own door-style refusal boundary.
 *
 * cycle-9 FIX (finding 1 BLOCKER): the hoisted context is sound
 * because it is built ONCE, immediately, over the fold's own fresh
 * array — no module-state cache, no reuse across calls, nothing for
 * an in-place caller mutation to serve stale.
 */
interface FoldDoorContext {
  readonly readable: readonly EscapePrefixRecord[];
  readonly pairing: ActPairing;
  readonly index: OpennessIndex;
  /** id -> FIRST index of a `scope-escape-resolution` record in the
   * readable scan — the door's `findIndex` position semantics. */
  readonly resFirstIdx: Map<string, number>;
  /** id -> FIRST index of a `scope-escape-waiver` record. */
  readonly waivFirstIdx: Map<string, number>;
  /** The carrier-refusal faults (the doors' reentrancy/"ownerIdentity"
   * filter over the sanitized optionFaults) or null — a non-null
   * value refuses EVERY record with the door's carrier message. */
  readonly carrierFaults: readonly { readonly recordId: string; readonly reason: string }[] | null;
  /** The stored IDENTITY_FAILURE fault of the sanitized options or
   * null — non-null refuses EVERY record with the door's identity
   * message (the same stored fact the legacy per-record door read). */
  readonly identityFault: { recordId: string; reason: string } | null;
}

/** Build the hoisted door context over `live` (cycle-9). Returns
 * `undefined` (the caller keeps the legacy per-record path) when
 * ANY hoisting precondition fails — a faulted scan of `live`, a
 * faulted pairing scan. A throwing getter mid-build propagates to
 * the shared fold refusal boundary: retrying a stateful getter could
 * conceal the failure and grant permission on an untrusted view. */
function buildFoldDoorContext(
  live: readonly EscapePrefixRecord[],
  opts: InternalEscapeFoldOptions,
): FoldDoorContext | undefined {
  // A transient getter failure cannot safely be retried: a later
  // read might succeed and hide the earlier failure. The enclosing
  // fold boundary discards the replay and reports a blocking fault.
  return buildFoldDoorContextInner(live, opts);
}

function buildFoldDoorContextInner(
  live: readonly EscapePrefixRecord[],
  opts: InternalEscapeFoldOptions,
): FoldDoorContext | undefined {
  const scan = readablePrefix(live); // `live` is a fresh plain array (filter output) — never hostile
  if (scan.faulted) return undefined;
  const sanitizedOpts = verdictFoldOptions(opts); // the fold's opts are an already-sanitized snapshot: guard returns it untouched
  const doorOptionFaults = (safeIsArray(sanitizedOpts.optionFaults) ? sanitizedOpts.optionFaults : [])
    .filter((f) => /cycle-3 B2 reentrancy/.test(f.reason) || f.reason.includes('"ownerIdentity"'));
  const identityFault = (sanitizedOpts as Record<symbol, { fault: { recordId: string; reason: string } | null } | undefined>)[IDENTITY_FAILURE]?.fault ?? null;
  const pairing = pairEscapeActs(live, sanitizedOpts, scan);
  if (pairing.scan.faulted) return undefined;
  const index = buildOpennessIndex(pairing);
  const resFirstIdx = new Map<string, number>();
  const waivFirstIdx = new Map<string, number>();
  for (let i = 0; i < scan.records.length; i++) {
    const p = scan.records[i];
    if (p === undefined || typeof p.id !== "string") continue;
    // A record whose shape passed reaches its door with a conforming
    // ULID id, so string-keyed first-occurrence capture reproduces
    // the door's `findIndex((p) => p.kind === K && p.id === r.id)`.
    if (p.kind === "scope-escape-resolution") {
      if (!resFirstIdx.has(p.id)) resFirstIdx.set(p.id, i);
    } else if (p.kind === "scope-escape-waiver") {
      if (!waivFirstIdx.has(p.id)) waivFirstIdx.set(p.id, i);
    }
  }
  return {
    readable: scan.records,
    pairing,
    index,
    resFirstIdx,
    waivFirstIdx,
    carrierFaults: doorOptionFaults.length > 0 ? doorOptionFaults : null,
    identityFault,
  };
}

/** cycle-9 FIX (finding 3): a stateful getter may throw on a LATER
 * read of a record that passed the scan and the earlier reads — the
 * legacy doors catch exactly that (cycle-2 T4 "the door never
 * throws"). The hoisted path reproduces the SAME catch: the door's
 * own UNREADABLE-field refusal message, never an exception out of
 * the fold. */
function foldDoorMatch(ctx: FoldDoorContext, r: EscapePrefixRecord): { ok: boolean; errors: string[] } {
  try {
    return foldDoorMatchInner(ctx, r);
  } catch {
    // The matching result is unknowable, not an ordinary mismatch.
    // Let the enclosing fold discard its partial replay.
    throw new Error("unreadable field during fold door matching");
  }
}

/** Guarded kind probe: `r.kind` itself may be the throwing getter. */
function isResolutionKindView(r: EscapePrefixRecord): boolean {
  return getField(r, "kind") === "scope-escape-resolution";
}

function foldDoorMatchInner(ctx: FoldDoorContext, r: EscapePrefixRecord): { ok: boolean; errors: string[] } {
  const isRes = r.kind === "scope-escape-resolution";
  if (ctx.carrierFaults !== null) {
    return {
      ok: false,
      errors: ctx.carrierFaults.map((f) => `supplied options carrier is REFUSED — the ${isRes ? "resolution" : "waiver"} intake door takes no pairing assertion from a carrier the gate itself refuses: ${f.reason} (cycle-4 B2-fix; docs/11 §14.12.3 posture, :11016 positive assurance)`),
    };
  }
  if (ctx.identityFault !== null) {
    return {
      ok: false,
      errors: [
        `supplied opts.ownerIdentity is malformed — the ${isRes ? "resolution" : "waiver"} intake door CANNOT assert an owner-matched pairing (§14.7) against an identity that carries NO assurance: refused fail closed, reported (audit-5c5 doors-R3; docs/11:11016; the fold refuses the same handoff with a BLOCKING integrity fault — audit-5c4 R3) [${ctx.identityFault.reason}]`,
      ],
    };
  }
  // Matching (the doors' `upto` = everything strictly before the
  // record's own first occurrence in the readable scan).
  const found = typeof r.id === "string" ? (isRes ? ctx.resFirstIdx.get(r.id) : ctx.waivFirstIdx.get(r.id)) : undefined;
  const L = found === undefined ? ctx.readable.length : found;
  const escapeId = r.escapeId;
  let match: EscapePrefixRecord | null = null;
  if (typeof escapeId === "string" && escapeId !== "") {
    const positions = ctx.index.escPos.get(escapeId);
    if (positions !== undefined && positions.length > 0) {
      let lo = 0;
      let hi = positions.length - 1;
      let pos = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const p = positions[mid];
        if (p !== undefined && p < L) { pos = p; lo = mid + 1; } else { hi = mid - 1; }
      }
      if (pos !== -1) {
        const cf = ctx.index.consumedFrom.get(escapeId);
        if (cf === undefined || L < cf) {
          // Round-15c audit E-2: the FIRST escape copy before this
          // line is the match (the copy the fold's state entry
          // carries) — the last-position pick is the fail-open above.
          const firstPos = positions.find((p) => p < L);
          match = firstPos === undefined ? null : (ctx.index.records[firstPos] ?? null);
        }
      }
    }
  }
  if (match === null) {
    const errors: string[] = [];
    const rawPositions = typeof escapeId === "string" ? ctx.index.escPos.get(escapeId) : undefined;
    if (rawPositions === undefined || rawPositions.length === 0) {
      errors.push(isRes
        ? `escapeId "${String(escapeId)}" names no scope-escape record in the prefix before this line (docs/11:11020)`
        : `escapeId "${String(escapeId)}" names no scope-escape record in the prefix before this line (waiver matching: exists-and-unresolved)`);
    } else {
      errors.push(`escapeId "${String(escapeId)}" is not open at this line (a consumed escape cannot be consumed twice — one act, one record, §14.10.3)`);
    }
    return { ok: false, errors };
  }
  const errors: string[] = [];
  if (raw_episode_of(match) !== r.episodeId) {
    errors.push(isRes
      ? `episodeId "${r.episodeId}" does not match the escape's episode "${raw_episode_of(match)}" (episode-global means WITHIN the episode's log)`
      : `episodeId "${r.episodeId}" does not match the escape's episode "${raw_episode_of(match)}"`);
    return { ok: errors.length === 0, errors };
  }
  if (isRes) {
    if (r.taskId !== match.taskId) {
      errors.push(`taskId "${String(r.taskId)}" != the escape record's taskId "${String(match.taskId)}" (matching validation, docs/11:11021)`);
    }
    if (r.authId !== match.authId) {
      errors.push(`authId "${String(r.authId)}" != the escape record's authId "${String(match.authId)}" (matching validation, docs/11:11021)`);
    }
  }
  return { ok: errors.length === 0, errors };
}

function raw_episode_of(r: EscapePrefixRecord): string {
  // cycle-2 T4: guarded read — a throwing `episodeId` getter never
  // propagates out of a traversal (reads as "" = no episode match).
  const v = getField(r, "episodeId");
  return typeof v === "string" ? v : "";
}

/**
 * audit-4c4 (never-throw posture, same doctrine as audit-4c F5:
 * "the fold REPORTS, it never crashes on hostile input"): a
 * caller-supplied prefix array may hold entries that are NOT record
 * views at all — `null`, `undefined` (the shape-door validators
 * already refuse a non-object RECORD via `validateEscapeRecord`/
 * `validateResolution`/`validateWaiver`, but the fold's path
 * helpers — `raw_episode_of`, the pairing id counter, the
 * `findIndex`/`some`/`find` predicates, and every builder's
 * freshness scan — dereferenced them and threw `TypeError`). A
 * non-object entry is not a record of any kind: it carries no id,
 * no kind, no obligation, so it is DROPPED (never dereferenced)
 * before any path reads it, and reported (never silently) where
 * the surface has an errors channel. Boundary-blocking semantics
 * are unchanged: a dropped entry is not a record the log holds as
 * an escape fact, so it is reported, not faulted — the obligation
 * and fault rules fire on records, exactly as before.
 */
function isRecordView(r: unknown): r is EscapePrefixRecord {
  return r !== null && typeof r === "object" && !safeIsArray(r);
}

/** Drop non-record entries (null/undefined/primitive/array holes)
 * so no path helper ever dereferences hostile input (audit-4c4).
 *
 * cycle-7 terra F4: the CONTAINER itself may be hostile — a Proxy
 * whose `filter` (or `length`, or element read) throws. Reproduced
 * pre-fix across foldEscapeStates / boundaryVerdict /
 * escapeObligationPending / boundaryNeedsOwner / authorityRecompute:
 * the ONE `prefix.filter(isRecordView)` call escalated into an
 * exception out of every exported surface. A method on a
 * caller-supplied container is NEVER called any more: the scan is a
 * guarded index walk. A container that cannot be walked yields []
 * AND counts as a gate refusal (GATE_REFUSALS++), so every gated
 * call's laundering rule turns the unreadable prefix into a
 * BLOCKING result — an unscannable prefix is never evidence of a
 * clean one. The scan outcome ({@link ContainerScan}) is RETURNED,
 * never stored in module state: surfaces with their own fault
 * channel (round-forever report, the consumption validator, the
 * build doors) consume the returned value. */
export interface ContainerScan {
  /** SAFE view: entries confirmed record-shaped up to the fault
   * (empty for a fully unreadable carrier — EMPTY IS NEVER CLAIMED
   * COMPLETE while `faulted` is true). */
  readonly records: EscapePrefixRecord[];
  /** TRUE iff the carrier could not be fully scanned: a non-array,
   * a throwing length/filter/indexed-read getter, OR a length that
   * is not a valid array length (cycle-8 terra audit finding 1: an
   * array proxy may return NaN/-1/undefined/"0" from `length`
   * WITHOUT throwing — trusting it scanned zero entries and read
   * the prefix as clean). */
  readonly faulted: boolean;
  /** RAW entry count a successful stage observed (-1: never —
   * untrusted or absent). Callers needing the original count read
   * THIS instead of re-touching the hostile carrier: a stateful
   * length getter may throw on a SECOND read, and the doctrine is
   * that a carrier which failed once is never re-touched for a
   * decision. */
  readonly rawLength: number;
}
function readablePrefix(prefix: readonly EscapePrefixRecord[]): ContainerScan {
  const out: EscapePrefixRecord[] = [];
  try {
    if (!Array.isArray(prefix)) {
      // not even an array (a Proxy, a Set-shaped decoy, a getter
      // trap) — unscannable, fail closed like the depth refusal.
      GATE_REFUSALS++;
      return { records: out, faulted: true, rawLength: -1 };
    }
    const n = prefix.length; // ONE guarded read; a throw lands below
    // cycle-8 terra audit finding 1: a Proxy `get` trap may RETURN
    // a non-number length without throwing. ANY length outside the
    // integer range [0, 2^32-1] (NaN, -1, 1.5, undefined, "0",
    // Infinity, ...) means the observed count cannot be trusted —
    // a zero-iteration loop over an untrusted count is indistingui-
    // shable from a clean scan, so the scan is refused, not trusted.
    if (!Number.isInteger(n) || n < 0 || n > 4294967295) {
      GATE_REFUSALS++; // laundering-rule evidence for enclosing calls
      return { records: out, faulted: true, rawLength: -1 };
    }
    // cycle-8 audit follow-up (MEDIUM fix): a valid-range length is
    // still a HOSTILE COUNT — an array Proxy may report 2^32-1 over
    // an empty target and pay out a throwing (or simply enormous)
    // read at any index, so the integer check alone turns the scan
    // into a synchronous multi-billion-iteration walk that hangs
    // the process fail-open-by-exhaustion. The walk is CAPPED: a
    // prefix larger than MAX_SCANNABLE_LENGTH is never fully
    // scanned through a hostile carrier — the scan is refused as
    // over-cap (fail closed, cited), never attempted. A real
    // prefix of that size cannot exist in this system (a ledger
    // window is bounded far below it); the cap only bites carriers
    // whose length is a lie.
    if (n > MAX_SCANNABLE_LENGTH) {
      GATE_REFUSALS++;
      return { records: out, faulted: true, rawLength: -1 };
    }
    for (let i = 0; i < n; i++) {
      const r = prefix[i];
      if (isRecordView(r)) out.push(r);
    }
    return { records: out, faulted: false, rawLength: n };
  } catch {
    GATE_REFUSALS++; // laundering-rule evidence for every enclosing call
    return { records: out, faulted: true, rawLength: -1 };
  }
}

/** The scan cap (cycle-8 audit follow-up): the largest raw entry
 * count {@link readablePrefix} will walk. Generously above any real
 * ledger window, far below anything a hostile Proxy can claim to
 * hang a caller (2^32-1). Over-cap is a REFUSAL (faulted scan),
 * never a partial walk presented as complete. */
const MAX_SCANNABLE_LENGTH = 1 << 20; // 1,048,576

/** The BLOCKING fault an unscannable prefix CONTAINER produces
 * (audit-4c4 container-trap, terra F4 repro): distinct from the
 * depth fault and the membership fault, cited by every surface that
 * refuses on it. */
const CONTAINER_FAULT: { recordId: string; reason: string } = Object.freeze({
  recordId: "",
  reason: `the prefix CONTAINER itself is unscannable (a hostile length/filter/indexed-read/Symbol.iterator trap threw when the module read the caller's prefix) — an unscannable prefix is NEVER evidence of a clean one: every pairing decision of the pass is discarded (all discovered escapes retained OPEN, nothing consumed), reported fail closed, never a crash (audit-4c4 container-trap; the cycle-2 T1/X1 membership-fault doctrine; docs/11 §14.12.3 posture)`,
});
function containerFault(): { recordId: string; reason: string } {
  return CONTAINER_FAULT;
}
/** TRUE iff a fault set already cites the container trap (the dedupe
 * anchor, mirroring {@link citesDepthFault}). */
function citesContainerFault(faults: readonly { reason: string }[]): boolean {
  return faults.some((f) => /audit-4c4 container-trap/.test(f.reason));
}

/* ============ guarded FIELD reads (cycle-2 T3/T4) ================== */

/** Sentinel returned by {@link getField} when the read itself threw
 * (a hostile getter on a record/identity field — the cycle-2 T4
 * class). A record may legitimately hold `undefined`/`null` values;
 * only a THROWN read maps to this sentinel, so guards never invent
 * values nor swallow them silently. */
const UNREADABLE_FIELD: unique symbol = Symbol("escapes:unreadable-field");
// Monotonic evidence: a guarded read failure must remain visible to
// an enclosing fold even if a subsequent read of the getter succeeds.
let unreadableFieldReads = 0;
/** Thrown when a digest/field derivation fails for a reason other than
 * a canonicalizer refusal: the failure is a hostile getter, not
 * evidence the bytes differ. Propagates to the fold boundary, which
 * records an incomplete replay (unknown validity, never a proof). */
class UnknownDerivation extends Error {}

/** The canonicalizer performs the single authoritative traversal. Guard
 * each operation on caller-owned data so even a thrown CanonError from a
 * getter is unknown, never confused with a canonicalizer refusal. */
function guardDerivationRead<T>(read: () => T): T {
  try { return read(); }
  catch { throw new UnknownDerivation("unreadable value during canonical derivation"); }
}
function canonOrUnknown<T>(fn: () => T, fallback: T): T {
  try { return fn(); }
  catch (e) {
    // cycle-22 fence: instanceof on a caller-thrown value is itself
    // trappable (a revoked Proxy answers getPrototypeOf by throwing)
    // — the class test is answered only behind the fence.
    if (safeIsInstance(e, CanonError)) return fallback;
    throw new UnknownDerivation("unreadable value during canonical derivation");
  }
}
function digestOfCaller(v: unknown): string | null {
  return canonOrUnknown(() => sha256Hex(canonicalValue(v, guardDerivationRead)), null);
}
function ownerActDigestOfCaller(op: string, payload: unknown): string | null {
  return canonOrUnknown(() => sha256Hex(`${OWNER_ACT_DIGEST_VERSION}\n${op}\n${canonicalValue(payload, guardDerivationRead)}`), null);
}

/** Read ONE property of a hostile object under guard (cycle-2 T4;
 * the {@link readablePrefix} posture extended from ENTRIES to
 * FIELD reads): a throwing getter yields the {@link UNREADABLE_FIELD}
 * sentinel instead of propagating — callers then fail closed
 * (refuse/drop+report), never crash. Reading a field ONCE is the
 * contract; stateful getters that throw on a LATER read are handled
 * by the per-record try/catch wrappers around the traversals. */
function getField(obj: unknown, key: string | symbol): unknown {
  try {
    return (obj as Record<string, unknown>)[key as string];
  } catch {
    unreadableFieldReads++;
    return UNREADABLE_FIELD;
  }
}

/* ===== cycle-21 terra audit (MAJOR): guarded builder carriers ======
 * The five mint-door builders documented `EscapeArgsError` as their
 * ONLY throw, but read the caller carriers `env`/`fields` (and some
 * prefix FIELDS — `r.id` in find(), `eff.kind`, `r.effectRecordIds`,
 * `isPrivilegedConsumptionAct`) DIRECTLY: a throwing getter escaped
 * as a raw arbitrary value (`buildEscapeEvent({get id(){throw
 * Symbol("hostile")}}, {}, [])` threw the Symbol itself), and a
 * stateful getter could pass a check on read #1 and differ on read
 * #2 (the check and the minted record saw different values). Fix:
 *  (1) snapshotCarrier — EVERY carrier field read EXACTLY ONCE under
 *      getField, so a check and the minted result see the SAME
 *      value, and a trap yields the sentinel instead of escaping;
 *  (2) demand — unreadable ⇒ EscapeArgsError refusal (fail closed;
 *      an unreadable required field is a refusal, never a mint);
 *  (3) refuseRawTrap — the backstop: any non-EscapeArgsError value
 *      escaping ANY line of a builder (a trap the snapshot could not
 *      pre-empt: a later element of `paths`, a digestOf walking a
 *      hostile note object) is converted to the documented refusal.
 *      The hostile value is NEVER interpolated (its String() may
 *      itself throw or weigh megabytes — cycles 17/18 doctrine). */
type CarrierSnap = Record<string, unknown>;

/** Read each named field of a caller carrier exactly once. */
function snapshotCarrier(obj: unknown, keys: readonly string[]): CarrierSnap {
  const src = (obj === null || obj === undefined ? {} : obj) as object;
  const snap: CarrierSnap = {};
  for (const k of keys) snap[k] = getField(src, k);
  return snap;
}

/** Read a snapped carrier field as the required string/number it is;
 * unreadable ⇒ the documented builder refusal. Callers narrow or
 * cast the returned value to the field's declared type. */
function demand(snap: CarrierSnap, key: string, zone: string, code: EscapeArgsErrorCode): unknown {
  const v = snap[key];
  if (v === UNREADABLE_FIELD) {
    throw new EscapeArgsError(code, `${zone}.${key} is unreadable (throwing getter) — the builder refuses to mint on a carrier field it cannot read (cycle-21 audit, docs/11 §14.12.3 posture)`);
  }
  return v;
}

/* The caller-carrier class-test fence (cycle-22 MAJOR) is exported
 * from canon.ts (single doctrine source): `safeIsInstance` /
 * `safeIsArray` answer `v instanceof X` / `Array.isArray(v)` behind
 * a try/catch — a revoked Proxy (or a value thrown BY a
 * caller-controlled getter, caught and then class-tested INSIDE the
 * enclosing catch) makes the class test itself throw, escaping the
 * very guard meant to contain it. An unanswerable test is FALSE. */

/** Backstop for every exported builder body: EscapeArgsError passes
 * through; ANY other thrown value (a raw getter trap) becomes the
 * documented refusal. */
function mintDoorGuard<T>(builder: string, body: () => T): T {
  try {
    return body();
  } catch (e) {
    if (safeIsInstance(e, EscapeArgsError)) throw e;
    throw new EscapeArgsError("prefix-unscannable", `${builder}: a caller-controlled carrier (envelope/fields/prefix) threw a raw non-refusal value (throwing getter / hostile member) — the builder refuses to mint and reports instead (cycle-21 audit, docs/11 §14.12.3 posture)`);
  }
}

/** Guarded `r.id === id` for builder prefix scans (cycle-21): an
 * unreadable id on a prefix record makes the match UNKNOWABLE — the
 * builder refuses rather than silently skipping the candidate
 * (fail closed, same doctrine as duplicateIdSeen's unreadable-id). */
function idEqGuarded(r: unknown, id: string, builder: string): boolean {
  const v = getField(r, "id");
  if (v === UNREADABLE_FIELD) throw new EscapeArgsError("prefix-unscannable", `${builder}: a prefix record's id is unreadable (throwing getter) — the scan's verdict is unknowable and the builder refuses (cycle-21 audit)`);
  return v === id;
}

/** Guarded kind read for builder predicates (cycle-21). */
function kindEqGuarded(r: unknown, kind: string, builder: string): boolean {
  const v = getField(r, "kind");
  if (v === UNREADABLE_FIELD) throw new EscapeArgsError("prefix-unscannable", `${builder}: a prefix record's kind is unreadable (throwing getter) — the scan's verdict is unknowable and the builder refuses (cycle-21 audit)`);
  return v === kind;
}

/** Guarded privileged-consumption probe for builder calls (cycle-21):
 * unreadable kind/op/effectRecordIds ⇒ unknowable ⇒ refuse. Unlike
 * the fold's isPrivilegedConsumptionAct (which runs under the fold's
 * own refusal wrapper), the builder must fail CLOSED: a skipped
 * consumed-check is the double-spend the door exists to catch. */
function privConsumptionActGuarded(r: unknown, builder: string): boolean {
  if (!kindEqGuarded(r, "owner-act", builder)) return false;
  const op = getField(r, "op");
  if (op === UNREADABLE_FIELD) throw new EscapeArgsError("prefix-unscannable", `${builder}: a prefix record's op is unreadable (throwing getter) — the scan's verdict is unknowable and the builder refuses (cycle-21 audit)`);
  if (op !== "scope-escape-resolution" && op !== "scope-escape-waiver") return false;
  const effIds = getField(r, "effectRecordIds");
  if (effIds === UNREADABLE_FIELD) throw new EscapeArgsError("prefix-unscannable", `${builder}: a consuming act's effectRecordIds are unreadable (throwing getter) — the scan's verdict is unknowable and the builder refuses (cycle-21 audit)`);
  return safeIsArray(effIds);
}

/** Guarded `id` read (cycle-2 T4): a non-string/unreadable id
 * degrades to "" (never a throw, never a fabricated id). */
function safeId(r: unknown): string {
  const v = getField(r, "id");
  return typeof v === "string" ? v : "";
}

/** Guarded `kind` read (cycle-2 T4): unreadable/non-string ⇒ "". */
function safeKind(r: unknown): string {
  const v = getField(r, "kind");
  return typeof v === "string" ? v : "";
}

/** Every field name the fold/pairing traversal may touch on a
 * record (cycle-2 T4 screening list). */
const TRAVERSED_FIELDS: readonly string[] = Object.freeze([
  "schema", "id", "ts", "episodeId", "kind", "cycle", "taskId", "authId",
  "paths", "evidenceRef", "escapeId", "decision", "authority", "note",
  "effectRecordIds", "payload", "payloadDigest", "channel", "sessionRef", "op",
]);

/** True iff EVERY traversed field of `r` reads without throwing
 * (cycle-2 T4). A record with an unreadable field is EXCLUDED from
 * the fold like a non-record entry — but, unlike an entry that was
 * never a record, it is a record the log HOLDS and the fold cannot
 * read: that is an integrity fault (audit-4c F4 rule-(a) posture),
 * reported, never silent. */
function recordFieldsReadable(r: object): boolean {
  for (const k of TRAVERSED_FIELDS) {
    if (getField(r, k) === UNREADABLE_FIELD) return false;
  }
  return true;
}

/**
 * THE PUBLIC FOLD (audit-5c4 R1): signature is the PUBLIC
 * {@link EscapeFoldOptions} — the .d.ts exposes NO digest-trust
 * parameter (only {@link authorityRecompute}'s internal before-fold
 * may trust digests, and it calls the NON-exported
 * foldEscapeStatesInternal directly). The flag is stripped
 * UNCONDITIONALLY at this runtime boundary via
 * {@link verdictFoldOptions}, so a caller who stuffs
 * `{trustActDigests:true}` in at runtime (JS does not enforce
 * types) still gets the fail-closed re-derivation pairing: a
 * digest-mismatched (self-disproven, §14.10.3, records.ts:750) act
 * NEVER consumes through ANY exported surface. R3(c): a null/
 * undefined primitive opts is normalized to {} (no-throw posture).
 */
export function foldEscapeStates(
  prefix: readonly EscapePrefixRecord[],
  episodeId: string,
  opts: EscapeFoldOptions = {},
  // cycle-8 terra audit finding 2 (audit-cycle follow-up, HIGH fix):
  // the public fold takes NO scan handoff. A caller-supplied
  // ContainerScan was forgeable at runtime (JS does not enforce
  // types): `{records:[],faulted:false,rawLength:0}` turned an
  // unscannable carrier into a "clean" fold and hid the fail-closed
  // container fault — the same stuffed-flag class verdictFoldOptions
  // exists to strip. The scan-injection seam lives ONLY on the
  // non-exported {@link foldEscapeStatesInternal}; an enclosing pass
  // (authorityRecompute) hands its scan there directly. The public
  // fold ALWAYS scans the carrier itself.
): EscapeFold {
  // cycle-3 B2(b): recursion-depth bound. A fresh-wrapper option
  // getter that calls the verdict API per level cannot be caught by
  // a same-carrier guard — the duty is BOUNDED: at worst
  // MAX_GATE_DEPTH nested gate entries, then this call returns a
  // blocking fold WITHOUT doing the work, so the JS stack limit is
  // never reached inside the module (no RangeError ever escapes an
  // exported API; the probe's adversarial 600-level getter stops
  // here). enterGate balances its own counter on refusal; the
  // finally balances it on every completion path. LAUNDERING RULE
  // (cycle-3 B2(b)): a refusal inside this call's own window (a
  // fresh-wrapper getter cascade whose blocking results were
  // discarded) decorates THIS fold BLOCKING, cited exactly once —
  // the snapshot is taken BEFORE the option evaluation (the
  // cascade runs inside verdictFoldOptions, below this line).
  const refusalsAtEntry = GATE_REFUSALS;
  if (!enterGate()) return blockingFold();
  try {
    // cycle-8 follow-up (HIGH fix): NO scan handoff here — the
    // public fold always derives its own scan (a forged
    // ContainerScan is impossible because none is accepted).
    const fold = foldEscapeStatesInternal(prefix, episodeId, verdictFoldOptions(opts));
    // audit-4c4 container-trap: a fold whose own scan already cited
    // the container fault is fully blocking on its own — the depth
    // decoration would misattribute the refusal (the container trap,
    // not the depth bound, produced it), so the laundering append
    // skips when EITHER fault is already cited (the shared rule,
    // cycle-8 audit follow-up — authorityRecompute's after-fold now
    // applies the IDENTICAL decoration).
    return decorateFoldLaundering(fold, refusalsAtEntry);
  } finally {
    GATE_DEPTH--;
  }
}

/**
 * THE THREE-STATE FOLD (replay-derived, §14.14.4 v7): NON-EXPORTED
 * (audit-5c4 R1) — the implementation body; ONLY
 * {@link foldEscapeStates} (flag stripped) and
 * {@link authorityRecompute}'s "before" fold (the sole legal
 * trusted caller) reach it. Scan the
 * episode's records in append order; `scope-escape` opens an entry,
 * a `scope-escape-resolution`/`scope-escape-waiver` record consumes
 * an OPEN entry ONLY when it passes the shape+matching door AND is
 * paired with its consuming act (unpaired records never consume —
 * fail-closed, docs/11:11021 "one act, one record"). A record that
 * fails matching is REPORTED and skipped (it changes nothing).
 * audit-4c F4: the fold also collects {@link EscapeFold.integrityFaults}
 * (malformed escape/privileged records + sticky pairing conflicts)
 * — reported, never thrown; the blocking rule is stated on the
 * field. audit-5c4 F-V2/R1: the signature takes the INTERNAL
 * options shape — {@link EscapeFoldOptions} no longer carries
 * `trustActDigests`, every PUBLIC entry forces the flag off, and
 * ONLY authorityRecompute's before-fold reaches this body with the
 * flag. audit-5c4 R3: a SUPPLIED-BUT-MALFORMED ownerIdentity is a
 * BLOCKING integrity fault and verified=false (never a crash).
 * audit-5c4 F-V3: {@link
 * EscapeFoldOptions.checkerFaults} entries are turned into
 * BLOCKING integrity faults (unknown validity is never permission
 * to close clean). Deterministic, pure, no clock — the same prefix
 * always folds to the same states.
 */
// Private identity marker: callers cannot forge a successful fold into a
// traversal refusal, and recompute can propagate the refusal without
// depending on diagnostic text or re-reading hostile records.
const traversalRefusals = new WeakSet<EscapeFold>();
const TRAVERSAL_REFUSAL_ID = "fold-traversal-refusal";

function foldEscapeStatesInternal(
  prefix: readonly EscapePrefixRecord[],
  episodeId: string,
  opts: InternalEscapeFoldOptions = {},
  scanIn?: ContainerScan,
): EscapeFold {
  const unreadableAtEntry = unreadableFieldReads;
  try {
    const fold = foldEscapeStatesUnchecked(prefix, episodeId, opts, scanIn);
    if (unreadableFieldReads !== unreadableAtEntry) {
      const reason = "fold observed an unreadable field; replay is incomplete and authority validity is unknown";
      const sentinel: EscapeStateEntry = { escapeId: "unreadable-fold-record", episodeId,
        cycle: 0, taskId: "", authId: "", state: "open", resolvedBy: null, waivedBy: null, line: 0 };
      const refused: EscapeFold = { ...fold, escapes: [sentinel], open: [sentinel], errors: [...fold.errors, reason],
        integrityFaults: [...fold.integrityFaults, { recordId: "", reason }], ownerIdentityVerified: false };
      traversalRefusals.add(refused);
      return refused;
    }
    return fold;
  } catch (e) {
    void e; // any throw (UnknownDerivation or a getter) is an incomplete replay
    // A field may pass screening and throw on a later read. Discard
    // *all* partial state: no consumed escape may survive an aborted
    // replay. Do not re-read the hostile carrier on the refusal path.
    const sentinel: EscapeStateEntry = {
      escapeId: "unreadable-fold-record", episodeId, cycle: 0, taskId: "", authId: "",
      state: "open", resolvedBy: null, waivedBy: null, line: 0,
    };
    const reason = "fold traversal failed on an unreadable field or operation — replay refused, all partial state discarded (fail closed)";
    const refused: EscapeFold = { escapes: [sentinel], open: [sentinel], errors: [reason],
      integrityFaults: [{ recordId: "", reason }], ownerIdentityVerified: false };
    traversalRefusals.add(refused);
    return refused;
  }
}

function foldEscapeStatesUnchecked(
  prefix: readonly EscapePrefixRecord[],
  episodeId: string,
  opts: InternalEscapeFoldOptions = {},
  // cycle-8 terra audit finding 2: the SCAN OUTCOME TRAVELS WITH
  // THE CALLER — an enclosing pass (authorityRecompute) scans the
  // carrier ONCE and hands the scan to every helper that needs it.
  // A helper never re-touches a carrier an earlier scan of the same
  // pass already read (a stateful trap may pass the second read),
  // and no scan outcome is stored in module state.
  scanIn?: ContainerScan,
): EscapeFold {
  // cycle-2 X1: `invalidIds` arrives at the public surface through
  // plain JS objects (types unenforced) — a non-Set supply used to
  // crash the fold (`invalid.has is not a function`). Normalize fail
  // closed: a malformed handoff skips nothing and BLOCKS as a
  // reported fault (the R2 doctrine, docs/11 §14.12.3).
  const invalidHandoff = normalizeInvalidIds(opts.invalidIds);
  const invalid = invalidHandoff.ids;
  // cycle-2 T4: FIELD screening (the readablePrefix posture extended
  // to record FIELDS) — a record holding a throwing getter is
  // EXCLUDED from the fold like a non-record entry, and REPORTED as
  // an integrity fault (a record the log holds and the fold cannot
  // read is the audit-4c F4 rule-(a) definition, never silent). Every
  // downstream traversal (pairing, shape doors, state loop, the
  // P7 report) then reads only screened records.
  // cycle-8 terra audit findings 2+3: the scan outcome is RETURNED
  // (no module flag to snapshot/reset) and TRAVELS WITH THE PASS —
  // an enclosing pass may hand in its own scan so the hostile
  // carrier is touched at most once per pass. While `faulted`
  // stands the raw carrier is NEVER re-touched by this pass:
  // `readable` is the partial safe scan (or empty) and `rawLength`
  // holds the raw entry count a successful stage observed (-1:
  // never — the carrier itself or its length refused).
  const scan = scanIn ?? readablePrefix(prefix); // audit-4c4: never dereference a non-record entry
  const readable = scan.records;
  const containerFaulted = scan.faulted;
  const containerRawLength = scan.rawLength;
  const screened: EscapePrefixRecord[] = [];
  const fieldFaults: { recordId: string; reason: string }[] = [];
  for (const r of readable) {
    if (recordFieldsReadable(r)) {
      screened.push(r);
    } else {
      fieldFaults.push({
        recordId: safeId(r),
        reason: `record has an unreadable field (a field getter threw) — excluded from the fold like a non-record entry and BLOCKING: a record the log holds that the fold cannot read is never permission to close clean (cycle-2 T4; audit-4c F4 rule-(a) posture; docs/11 §14.12.3)`,
      });
    }
  }
  // cycle-2 T1 (BLOCKER fix): materialize ONE guarded membership
  // decision per readable record BEFORE filtering — a SINGLE scan,
  // the per-id boolean snapshotted. The HEAD double-scan (filter
  // pass + P7 report pass each calling has()) dropped records the
  // report pass never saw: with a has() that threw on its 2nd call,
  // the filter had already removed the record, the report pass then
  // threw on its OWN has() call after the one-time fault check, and
  // the verdict came back CLEAN with the escape silently gone. A
  // stateful size getter escaped the same way. Now: the size read and
  // every has() call are guarded; if ANY guard fails ALL decisions
  // are DISCARDED and ALL records RETAINED (the skip does not
  // happen) with ONE blocking X1 membership fault; the P7 skip
  // report is generated from the SAME immutable snapshot — never a
  // second has().
  let membershipFault: { recordId: string; reason: string } | null = null;
  const membership = new Map<EscapePrefixRecord, boolean>();
  if (invalidHandoff.fault === null) {
    // The size read is guarded too (a STATEFUL size getter — returns
    // once, throws the next time — escaped HEAD's unguarded
    // `invalid.size === 0` test outside the try). The preliminary
    // read is one Get; each per-record read runs inside that
    // record's own guard, so a mid-scan size explosion discards the
    // partial snapshot exactly like a has() explosion.
    try {
      void (invalid as { size?: unknown }).size;
    } catch {
      membershipFault = { recordId: "", reason: "invalidIds handoff's size getter threw — the proven-invalid skip is aborted (all records retained, nothing skipped) and the unreadable handoff is a BLOCKING fault, never a crash (cycle-2 T1/X1; docs/11 §14.12.3 posture)" };
    }
    if (membershipFault === null) {
      for (const r of screened) {
        try {
          const sz = Number((invalid as { size?: unknown }).size) || 0;
          if (sz === 0) {
            membership.set(r, false);
            continue;
          }
          const id = safeId(r); // guarded id read (T4) fed to the guarded has()
          const decision = invalid.has(id);
          // cycle-3 F2: the membership contract is `has(id) ->
          // BOOLEAN`. A NON-BOOLEAN return (1, "yes", {} — any
          // non-boolean, truthy OR falsy) is exactly as uncertifiable
          // as a throwing has(): HEAD's truthiness read made it a
          // SILENT no-op (the record was neither skipped nor was
          // anything reported — a fail-closed outcome that violates
          // the reported-never-silent posture). Treat it EXACTLY like
          // the throw path: discard ALL decisions, retain ALL
          // records, ONE blocking fault citing F2 (docs/11 §14.12.3).
          if (typeof decision !== "boolean") {
            membership.clear(); // DISCARD ALL decisions — skip does not happen
            membershipFault = { recordId: "", reason: `invalidIds handoff's has() returned a NON-BOOLEAN decision (${typeof decision}) — a truthy non-boolean neither skips the record nor reports anything: the membership contract (has() returns a boolean) is not enforceable by truthiness, so an uncertifiable membership handoff skips nothing — all decisions discarded, all records retained (the skip does not happen), ONE blocking fault, reported and never a silent coercion, never a crash (cycle-3 F2; the cycle-2 T1/X1 lineage; docs/11 §14.12.3 fail-closed posture)` };
            break;
          }
          if (decision) {
            // STABILITY GUARD (cycle-2 T1, extended by cycle-3 F2):
            // the DECISION is the first read (the report is generated
            // from the snapshot, NEVER from this re-read); this
            // second read only proves the handoff is STABLE at the
            // decision point — a stateful Set-like that throws (or
            // flips) on the confirming read can certify no removal,
            // so the WHOLE snapshot is discarded and nothing is
            // skipped. F2 extends the guard: the confirming read must
            // ALSO be a boolean — a non-boolean confirming read is
            // the same uncertifiable handoff as a flip or a throw.
            const confirm = invalid.has(id);
            if (typeof confirm !== "boolean") {
              membership.clear(); // DISCARD ALL decisions — skip does not happen
              membershipFault = { recordId: "", reason: `invalidIds handoff's has() returned a NON-BOOLEAN decision (${typeof confirm}) on the CONFIRMING re-read — a membership handoff that stops certifying booleans mid-decision proves nothing (the cycle-2 T1 stability contract, cycle-3 F2): all decisions discarded, all records retained (the skip does not happen), ONE blocking fault, never silent, never a crash (cycle-3 F2; docs/11 §14.12.3 fail-closed posture)` };
              break;
            }
            if (confirm !== decision) {
              membership.clear();
              membershipFault = { recordId: "", reason: "invalidIds handoff's has() returned DIFFERENT answers for one id on consecutive reads — a stateful membership handoff certifies nothing: all decisions discarded, all records retained (the skip does not happen), ONE BLOCKING fault, never a crash (cycle-2 T1/X1; docs/11 §14.12.3 posture)" };
              break;
            }
          }
          membership.set(r, decision);
        } catch {
          membership.clear(); // DISCARD ALL decisions — skip does not happen
          membershipFault = { recordId: "", reason: "invalidIds handoff's size/has() read threw mid-scan — the proven-invalid skip is aborted (all records retained, nothing skipped) and the unreadable handoff is a BLOCKING fault, never a crash; the drop-then-report double scan that let a record vanish silently is closed by this single-scan snapshot (cycle-2 T1/X1; docs/11 §14.12.3 posture)" };
          break;
        }
      }
    }
  }
  const live = screened.filter((r) => membership.get(r) !== true && raw_episode_of(r) === episodeId);
  const pairing = pairEscapeActs(live, opts);
  // cycle-9 terra audit (quadratic-fold fix): hoist the loop-invariant
  // door inputs ONCE (see {@link buildFoldDoorContext}); `undefined`
  // keeps the legacy per-record door call below. The build reuses the
  // SAME sanitized-option semantics the doors apply (trustActDigests
  // stripped, stored IDENTITY_FAILURE consulted, container-trap
  // refusal), so the hoisted verdict and the door verdict agree
  // byte-for-byte whenever the context exists.
  const doorCtx = buildFoldDoorContext(live, opts);
  const errors: string[] = [...pairing.errors];
  // audit-4c4 container-trap: the lost-entry count NEVER re-reads
  // the raw carrier (a stateful length getter may throw on a
  // SECOND read): the count comes from the snapshot the successful
  // stage of the scan froze. -1 (never observed) means the scan
  // could not even count — the container fault below reports it.
  if (containerRawLength >= 0 && readable.length < containerRawLength) {
    errors.push(`prefix holds ${containerRawLength - readable.length} non-record entr${containerRawLength - readable.length === 1 ? "y" : "ies"} (null/undefined/primitive) — dropped, never dereferenced, REPORTED not silently (audit-4c4 never-throw posture)`);
  }
  // audit-4c F4 rule (c): sticky act-pairing conflicts are BLOCKING
  // integrity faults.
  const integrityFaults: { recordId: string; reason: string }[] = [...pairing.conflicts];
  // audit-4c4 container-trap (terra F4 repro): the CONTAINER read
  // itself (length / filter / indexed read / Symbol.iterator) threw
  // — the prefix is UNSCANNABLE, so NO pairing decision of this
  // pass is trustworthy. Same discipline as the membership-fault
  // rule (cycle-2 T1/X1): decisions are discarded (no consumption
  // below — see the retention clause), every discovered escape
  // stays OPEN, and the fault is BLOCKING, reported, never a crash
  // and never a clean fold.
  if (containerFaulted) {
    integrityFaults.push(containerFault());
    errors.push("the prefix CONTAINER itself is unscannable (a hostile length/filter/indexed-read/iterator trap threw) — all pairing decisions discarded, discovered escapes retained OPEN, nothing consumed, reported fail closed (audit-4c4 container-trap; cycle-2 T1/X1 membership-fault doctrine; docs/11 §14.12.3 posture)");
  }
  // cycle-2 X1: the malformed invalidIds handoff is itself a BLOCKING
  // fault (a proven-invalid list the fold cannot read is never
  // permission to close clean).
  if (invalidHandoff.fault !== null) {
    integrityFaults.push(invalidHandoff.fault);
    errors.push("invalidIds handoff is malformed — BLOCKING fault, fail closed, the skip does not happen (cycle-2 X1)");
  }
  // cycle-2 X2: unreadable option getters (faults produced by
  // verdictFoldOptions' guarded key reads) land HERE — BLOCKING
  // integrity faults, reported, never dropped, never rethrown.
  if (safeIsArray(opts.optionFaults) && opts.optionFaults.length > 0) {
    integrityFaults.push(...opts.optionFaults);
    errors.push(`${opts.optionFaults.length} fold option(s) unreadable (throwing getters) — BLOCKING faults, fail closed (cycle-2 X2)`);
  }
  // audit-5c4 F-V3: the checker-unavailable handoff arrives as
  // opts.checkerFaults and becomes BLOCKING integrity faults —
  // unknown validity is never permission to close clean (§14.12.3:
  // a checker that fails must not suppress the report and must not
  // license a clean claim), while staying distinct from a
  // proven-forgery `disproven-authority` claim (docs/11:11043).
  const checkerHandoff = foldCheckerFaults(opts.checkerFaults);
  integrityFaults.push(...checkerHandoff.faults);
  if (checkerHandoff.note !== null) errors.push(checkerHandoff.note);
  // audit-5c4 R3(a): a SUPPLIED-BUT-MALFORMED ownerIdentity carries
  // NO assurance — block with a reported integrity fault (never a
  // crash: HEAD's pairing dereferenced it and threw on null), and
  // force verified=false below. Absent (undefined) is NOT a fault —
  // the F-V1 unassured-consumption gate owns that case.
  // cycle-3 G1 (BLOCKER): the assurance result was computed ONCE per
  // sanitization pass; if it failed, the stored failure is consumed
  // HERE (the single integrityFaults origin — the fault is pushed
  // exactly once per pass, deduped by the stored result's identity)
  // and the raw carrier is NEVER re-inspected (the HEAD behavior let
  // a later consumer's fresh check flip a throws-then-valid getter to
  // verified=true with zero faults).
  const foldIdentityFailure = (opts as Record<symbol, { fault: { recordId: string; reason: string } | null } | undefined>)[IDENTITY_FAILURE];
  const identityAssurance = foldIdentityFailure !== undefined
    ? { valid: false as const, fault: foldIdentityFailure.fault, identity: null as OwnerIdentitySnapshot | null }
    : ownerIdentityAssuranceCheck(opts.ownerIdentity);
  if (identityAssurance.fault !== null) {
    integrityFaults.push(identityAssurance.fault);
    errors.push("supplied ownerIdentity is malformed — BLOCKING fault, fail closed (audit-5c4 R3)");
  }
  // audit-4c3 P7 rule (d) (fail-closed; docs/11:11043–11049 + the
  // §14.12.3 posture): every invalidIds entry that ACTUALLY removed
  // a record of this episode from the fold is an integrity fault,
  // never a silent deletion. The clause licenses skipping proven-
  // invalid resolution/waiver records and their owner acts, and
  // even that path enters `history-integrity-fault` (docs/11:11040)
  // — so a skip that drops a record the log holds (including a
  // NON-privileged one such as a scope-escape event, which the
  // clause does NOT license skipping at all) must block clean
  // closure with a cited reason (the F4 rule-(a) posture: a record
  // the log holds and the fold drops is an integrity fault). The
  // state recompute itself proceeds (the skip stays effective —
  // consumed escapes reopen); only SILENT removal is refused. An
  // id that removed nothing (not in this episode's prefix) is not
  // a fault: nothing vanished.
  // cycle-2 T1: an aborted membership scan (size/has() threw) is ONE
  // blocking fault — the snapshot was discarded, nothing skipped.
  if (membershipFault !== null) {
    integrityFaults.push(membershipFault);
    errors.push("invalidIds membership read failed — skip aborted, all records retained, BLOCKING fault, fail closed (cycle-2 T1/X1)");
  }
  // cycle-2 T4: unreadable-field records are blocking faults (their
  // exclusion is reported, never silent).
  if (fieldFaults.length > 0) {
    integrityFaults.push(...fieldFaults);
    errors.push(`${fieldFaults.length} record(s) hold unreadable fields (throwing getters) — excluded from the fold like non-record entries, BLOCKING faults, fail closed (cycle-2 T4)`);
  }
  // T1: the P7 skip report is generated from the SAME immutable
  // membership snapshot (`membership`), never a second has() call —
  // the double-scan this replaces dropped records the report pass
  // never saw.
  if (membershipFault === null && membership.size > 0) {
    const reportedSkip = new Set<string>();
    for (const r of screened) {
      if (membership.get(r) !== true || raw_episode_of(r) !== episodeId || reportedSkip.has(r.id)) continue;
      reportedSkip.add(r.id);
      integrityFaults.push({
        recordId: String(r.id),
        reason: `record "${String(r.id)}" (${String(r.kind)}) skipped as proven invalid (invalidIds) — a disproven record removed from the fold is never permission to close clean (docs/11:11043–11049 disproven-authority ⇒ history-integrity-fault, §14.12.3; audit-4c3 P7)`,
      });
      errors.push(`invalidIds skipped record "${String(r.id)}" (${String(r.kind)}) — REPORTED, never silently (audit-4c3 P7)`);
    }
  }
  const entries: EscapeStateEntry[] = [];
  const byEscape = new Map<string, EscapeStateEntry>();
  const setState = (
    e: EscapeStateEntry,
    next: { state: EscapeObligationState; resolvedBy?: string; waivedBy?: string },
  ): EscapeStateEntry => {
    const updated: EscapeStateEntry = {
      ...e,
      state: next.state,
      resolvedBy: next.resolvedBy !== undefined ? next.resolvedBy : e.resolvedBy,
      waivedBy: next.waivedBy !== undefined ? next.waivedBy : e.waivedBy,
    };
    // O(1): every entry records its own line at creation, and exactly
    // one entry exists per escapeId, so `e.line` IS the slot to update
    // (was an O(n) findIndex per consumption — quadratic fold, cycle-7).
    entries[e.line] = updated;
    byEscape.set(e.escapeId, updated);
    return updated;
  };
  const seenPrivileged = new Map<string, EscapePrefixRecord>();
  // Round-15c audit E-2: the FIRST durable copy of each escape id (the
  // copy the state entry carries) — a later copy with DIFFERENT
  // contents is divergent (blocking, below); an identical redelivery
  // is a no-op (§14.10.3, the privileged precedent).
  const firstEscapeCopy = new Map<string, EscapePrefixRecord>();
  for (const r of live) {
    if (PRIVILEGED_ESCAPE_KIND_SET.has(r.kind)) {
      const previous = seenPrivileged.get(r.id);
      if (previous !== undefined) {
        // §14.10.3: identical redelivery is a no-op by record id,
        // including the fold's diagnostics, not a second consumption.
        const previousDigest = digestOfCaller(previous);
        if (previousDigest !== null && previousDigest === digestOfCaller(r)) continue;
      } else {
        seenPrivileged.set(r.id, r);
      }
    }
    if (r.kind === "scope-escape") {
      if (byEscape.has(r.id)) {
        errors.push(`scope-escape id "${r.id}" appears twice in the episode log (one record, one id) — the second copy changes nothing`);
        // Round-15c audit E-2: a DIVERGENT second copy is NOT a mere
        // error report — the two copies name different task/auth
        // identities, and a matching door resolving against the
        // second copy would close the episode on an identity the
        // state entry never carried (fail-open). Divergent duplicate
        // escapes join the privileged rule (F4 rule (c) scope): a
        // BLOCKING integrity fault; the escape stays open and the
        // verdict blocks. An identical redelivery stays a no-op
        // error (§14.10.3 — the entry above, the cycle-2 pin).
        const first = firstEscapeCopy.get(r.id);
        if (first !== undefined) {
          const firstDigest = digestOfCaller(first);
          if (firstDigest === null || firstDigest !== digestOfCaller(r)) {
            integrityFaults.push({ recordId: String(r.id), reason: `scope-escape id "${r.id}" appears twice with different contents (divergent duplicate — the matching door resolves against the first copy; a resolution matching only the second copy never consumes) — BLOCKING integrity fault (round-15c audit E-2)` });
          }
        }
        continue;
      }
      const shape = validateEscapeRecord(r);
      if (!shape.ok) {
        // audit-4c F4 rule (a): a malformed escape NEVER vanishes
        // from the obligation predicate — the first fold reported
        // the failure and SKIPPED it, so a prefix whose only escape
        // was malformed closed CLEAN. A record the log holds but
        // cannot read is the definition of an integrity fault.
        errors.push(`scope-escape "${r.id}" fails its shape door (${shape.errors.join("; ")}) — not opened, BLOCKING integrity fault (audit-4c F4)`);
        integrityFaults.push({ recordId: String(r.id ?? ""), reason: `malformed scope-escape record (shape door: ${shape.errors.join("; ")})` });
        continue;
      }
      const entry: EscapeStateEntry = {
        escapeId: r.id,
        episodeId,
        cycle: typeof r.cycle === "number" ? r.cycle : 0,
        taskId: typeof r.taskId === "string" ? r.taskId : "",
        authId: typeof r.authId === "string" ? r.authId : "",
        state: "open",
        resolvedBy: null,
        waivedBy: null,
        line: entries.length,
      };
      entries.push(entry);
      firstEscapeCopy.set(r.id, r);
      byEscape.set(r.id, entry);
      continue;
    }
    if (r.kind === "scope-escape-resolution" || r.kind === "scope-escape-waiver") {
      // audit-4c F4 rule (b): a MALFORMED privileged record is a
      // blocking integrity fault (checked before any matching
      // question so a broken record is never quietly "not there").
      const shapeErrors = r.kind === "scope-escape-resolution" ? resolutionShapeErrors(r) : waiverShapeErrors(r);
      if (shapeErrors.length > 0) {
        errors.push(`${r.kind} "${r.id}" fails its shape door (${shapeErrors.join("; ")}) — refused, BLOCKING integrity fault (audit-4c F4)`);
        integrityFaults.push({ recordId: String(r.id ?? ""), reason: `malformed ${r.kind} record (shape door: ${shapeErrors.join("; ")})` });
        continue;
      }
      // cycle-9 terra audit F3: the STATE LOOP's own escapeId reads are
      // guarded too — HEAD read `r.escapeId` raw here (three times), so
      // a throwing getter escalated OUT of the fold as an uncaught
      // exception instead of a reported refusal. This particular loop
      // lookup reads the field once; other traversal reads can still
      // fail and are caught by the enclosing fold boundary. A record
      // whose escapeId THROWS is unreadable: refused fail-closed, and —
      // like a malformed shape — a BLOCKING integrity fault (an
      // unreadable privileged record is exactly what the audit-4c F4
      // predicate exists to catch; a record the log cannot read must
      // never vanish from the obligation predicate).
      let escapeIdField: unknown;
      try {
        escapeIdField = (r as { escapeId?: unknown }).escapeId;
      } catch {
        // Do not continue replay after a transiently unreadable field:
        // the enclosing boundary records a durable incomplete replay.
        throw new Error("unreadable escapeId during fold");
      }
      const target = escapeIdField !== undefined ? byEscape.get(escapeIdField as string) : undefined;
      if (target === undefined) {
        errors.push(`${r.kind} "${r.id}": escapeId "${String(escapeIdField)}" names no open escape of this episode at this line — refused, no state change (docs/11:11021)`);
        continue;
      }
      if (target.state !== "open") {
        errors.push(`${r.kind} "${r.id}": escape "${String(escapeIdField)}" is already "${target.state}" — refused (a consumed escape cannot be consumed twice)`);
        continue;
      }
      if (!pairing.byRecord.has(r.id)) {
        errors.push(`${r.kind} "${r.id}": no consuming §14.10.3 owner act (consumption is one-for-one — an unpaired record never consumes, docs/11:11021)`);
        continue;
      }
      // cycle-9 terra audit (quadratic-fold fix): the loop-invariant
      // door inputs (sanitized opts, scan/pairing, the openness
      // index) are hoisted ONCE per fold — see
      // {@link buildFoldDoorContext}. `doorCtx === undefined` IS the
      // legacy per-record path; the hoisted context answers each
      // door in O(log n) against the shared index with byte-identical
      // verdict semantics (the container-trap/identity/reentry
      // refusals below ride on the SAME scan/pairing the doors
      // consult, so the audit-4c4 gate can never disagree).
      const door = doorCtx !== undefined
        ? foldDoorMatch(doorCtx, r)
        : (r.kind === "scope-escape-resolution" ? validateResolution(r, live, opts) : validateWaiver(r, live, opts));
      if (!door.ok) {
        errors.push(`${r.kind} "${r.id}": refused at matching (${door.errors.join("; ")}) — no state change (mismatches are refused at intake)`);
        continue;
      }
      // audit-4c4 container-trap: an UNSCANNABLE prefix means the
      // pairing that would license this consumption is untrusted —
      // no state change (the escape is RETAINED OPEN, reported by
      // the container fault above; cycle-2 T1/X1 discard-all doctrine).
      if (containerFaulted) {
        errors.push(`${r.kind} "${r.id}": consumption REFUSED — the prefix container is unscannable this pass, so the pairing licensing it proves nothing; escape retained OPEN (audit-4c4 container-trap)`);
        continue;
      }
      setState(target, r.kind === "scope-escape-resolution" ? { state: "resolved", resolvedBy: r.id } : { state: "waived", waivedBy: r.id });
    }
  }
  // cycle-3 B2(a): a pass whose carrier re-entered the gate against
  // it carries NO assurance — verified is forced false regardless of
  // what the (sanitized) identity snapshot says; the REENTRY_FAULT
  // already reached integrityFaults through the optionFaults channel
  // (cycle-2 X2 injection), so nothing here double-pushes the fault.
  const optsReentry = (opts as Record<symbol, unknown>)[OPTS_REENTRY] === true;
  const result: EscapeFold = {
    escapes: entries,
    open: entries.filter((e) => e.state === "open"),
    errors,
    integrityFaults,
    // An unreadable record or unscannable container cannot support
    // positive assurance, even if the identity itself was valid.
    ownerIdentityVerified: identityAssurance.valid && !optsReentry && !containerFaulted && fieldFaults.length === 0,
  };
  // A screened-out record makes replay incomplete just like a late
  // traversal exception. Preserve that fact for internal recompute;
  // an accessor may work on the next read and must not launder it.
  if (fieldFaults.length > 0) traversalRefusals.add(result);
  return result;
}

/* ===================== obligation predicates ========================= */

/** The option keys the fold consumes (cycle-2 T2(c)): these — and
 * ONLY these — are read even when supplied NON-enumerable. A
 * handoff a caller defined non-enumerable (e.g.
 * `Object.defineProperty(o,"checkerFaults",{value:[...],enumerable:false})`)
 * IS a supplied handoff: the HEAD spread ignored it SILENTLY
 * (spread copies own-ENUMERABLE only) — an unreadable/ignored
 * checkerFaults or identity handoff must not license a clean claim
 * (docs/11 §14.12.3, the R2 doctrine), so the snapshot build reads
 * recognized keys from the FULL own-key set (enumerable or not). */
const RECOGNIZED_OPTION_KEYS: readonly string[] = Object.freeze([
  "invalidIds",
  "ownerIdentity",
  "checkerFaults",
]);

/** WeakSet tagging OUR sanitized snapshots (cycle-2 T2): verdict APIs
 * may pass an already-sanitized snapshot through
 * {@link verdictFoldOptions} a second time (boundaryVerdict →
 * foldEscapeStates applies it twice); re-sanitizing would discard the
 * LOCALLY generated optionFaults the first pass injected. A tagged
 * snapshot is returned untouched (the tag is unforgeable —
 * WeakSet membership cannot be faked from the caller's side, so the
 * T2(d) stuffed-optionFaults discard stays unconditional for raw
 * caller objects). */
const sanitizedOptionSnapshots = new WeakSet<object>();

/** cycle-3 G1 (BLOCKER, terra audit on 1a12264): the symbol-keyed
 * slot on the sanitized options snapshot holding the COMPLETE
 * ownerIdentity assurance result when it was INVALID. The first
 * failed read is a DURABLE fact: an identity whose read ever failed
 * carries NO assurance, so the raw carrier is DELETED from the
 * snapshot (never retained, never re-inspected — a getter that threw
 * ONCE then returns valid would verify on a second look) and every
 * consumer in the pass routes off this stored result. The fault
 * reaches integrityFaults exactly ONCE per pass (the fold body is
 * the single origin — the stored fault object is the dedupe anchor). */
const IDENTITY_FAILURE: unique symbol = Symbol("escapes:identity-failure");

/** cycle-3 B2(a): tag on a sanitized snapshot whose RAW carrier was
 * observed re-entering the gate mid-sanitization (see REENTRY_SEEN).
 * The fold consumes it to force `ownerIdentityVerified === false` —
 * a carrier that summons the gate against itself while being
 * inspected carries no assurance, whatever its fields say (the
 * REENTRY_FAULT itself travels the optionFaults channel so the
 * fault reaches integrityFaults exactly once per pass). */
const OPTS_REENTRY: unique symbol = Symbol("escapes:opts-reentry");

/* ===================== cycle-3 B2: reentry + depth bounds ============
 * AUDIT FINDING B2 (terra-v3-B BLOCKER, reproduced against dist at
 * 1a12264): an options carrier whose OWN getter re-enters the gate
 * with the SAME opts mid-sanitization produced a nested pass hostile
 * code discards, while the OUTER verdict closed CLEAN and VERIFIED
 * with zero faults; and fresh-wrapper recursion (a NEW opts per
 * level) survived only because the module swallowed a RangeError at
 * ~1467 levels. Two bounds, both required:
 *  (a) SAME-CARRIER reentrancy: IN_FLIGHT_OPTS holds the raw caller
 *      opts for the duration of its sanitization (try/finally — a
 *      throw-out never leaks the marker). A pass that finds its raw
 *      opts already in flight IS a reentrant pass: it is marked in
 *      REENTRY_SEEN and gets its OWN blocking sanitization result
 *      (the nested caller may discard it — that is its business);
 *      when the OUTER sanitization finishes it finds the mark and
 *      carries the blocking fault ITSELF (one fault, cited cycle-3
 *      B2) and forces the pass unverified/un-clean. REENTRY_SEEN is
 *      consumed (WeakSet delete) at the check, so a legitimate
 *      LATER non-reentrant pass on the same object is unaffected.
 *  (b) RECURSION DEPTH: a WeakSet cannot bound fresh-wrapper
 *      recursion (every level is a new object), so every exported
 *      verdict/fold/obligation/door entry increments a module-level
 *      counter and decrements it in try/finally. Past the cap the
 *      call returns a fully-formed BLOCKING verdict object WITHOUT
 *      doing the work — adversarial unbounded nesting is bounded,
 *      REPORTED, and never reaches the stack limit (no RangeError is
 *      ever generated inside the module; §14.12.3 reported-not-
 *      crashed). Internal helpers take the already-sanitized
 *      snapshot (foldEscapeStatesInternal) and never double-count.
 */
const IN_FLIGHT_OPTS = new WeakSet<object>();
const REENTRY_SEEN = new WeakSet<object>();
let GATE_DEPTH = 0;
const MAX_GATE_DEPTH = 64;

/** The blocking fault a reentrant same-carrier pass returns, and the
 * (identically cited) fault the OUTER pass carries. */
const REENTRY_FAULT: { recordId: string; reason: string } = Object.freeze({
  recordId: "",
  reason: `fold options carrier re-entered the gate during its own sanitization (a getter on the options object called the verdict API with the SAME opts carrier mid-pass) — an options object that summons the gate against itself while being inspected is ADVERSARIAL: the pass carries NO assurance, clean closure is BLOCKED: fail closed, reported (cycle-3 B2 reentrancy; docs/11 §14.12.3 posture)`,
});

/** Count of gate refusals EVER produced by the depth bound. An
 * exported call snapshots it on entry and compares on exit: a
 * refusal that happened DURING this call's own option evaluation
 * (somewhere in its subtree, through a getter that nested the
 * verdict API in fresh wrappers and discarded the blocking results)
 * is evidence THIS call was spawned by an adversarial cascade — the
 * call it belongs to carries the depth fault too (B2 laundering
 * rule: a parent that outsourced its option evaluation past the
 * bound never reports clean on the truncated subtree's behalf). */
let GATE_REFUSALS = 0;

// cycle-7 terra F1: the refusal scan (openScanEntries) runs on the
// ENTRY-refusal path where the depth counter has ALREADY been
// released — a hostile getter reached during the scan could re-enter
// the exported APIs at the same depth and be admitted again (the
// bound caps the STACK, not the WORK: 500 getter reads × full scans
// measured at a nominal bound of 64). While a refusal scan is
// ACTIVE, every gate entry is refused O(1) (and counted for the
// laundering rule): the scan does ZERO further work on re-entry, so
// a getter cannot make the module do unbounded work at the bound.
// Nested refusal scans return the unscannable sentinel (never an
// empty open list — an empty list downstream reads as "nothing
// open", which is fail-OPEN).
let REFUSAL_SCAN_ACTIVE = false;

/** The blocking fault an over-depth call returns (cycle-3 B2(b)). */
const DEPTH_FAULT: { recordId: string; reason: string } = Object.freeze({
  recordId: "", reason: `verdict API recursion depth exceeded the bound (MAX_GATE_DEPTH=${MAX_GATE_DEPTH}) — unbounded nesting through option getters is adversarial and is BOUNDED fail closed: this call returns a BLOCKING verdict WITHOUT doing the work, reported, and the stack limit is never reached (no RangeError is generated inside the module) (cycle-3 B2 depth; docs/11 §14.12.3 posture)` });
function depthFault(): { recordId: string; reason: string } {
  return DEPTH_FAULT;
}

/** TRUE iff a fault set already cites the depth bound (the dedupe
 * anchor: the depth evidence reaches any result EXACTLY ONCE —
 * nested gate frames inside this call's own window already carry
 * their fault through the fold's fault list, so only the FIRST
 * citing frame appends). */
function citesDepthFault(faults: readonly { reason: string }[]): boolean {
  return faults.some((f) => /cycle-3 B2 depth/.test(f.reason));
}

/** Enter an exported gate: TRUE when the call may proceed (the
 * counter is already incremented and MUST be released with
 * `GATE_DEPTH--` in a finally block); FALSE when the depth bound is
 * exceeded (the counter was incremented and released here — the
 * caller returns the blocking verdict untouched by the work). */
function enterGate(): boolean {
  if (REFUSAL_SCAN_ACTIVE) {
    // cycle-7 terra F1: during a refusal scan the gate is CLOSED —
    // re-entrant work would be refused anyway (stack bound), so it
    // is refused here at O(1) WITHOUT touching the counter, and the
    // evidence still counts for every enclosing call's laundering
    // rule. This caps the WORK at the bound, not just the stack.
    GATE_REFUSALS++;
    return false;
  }
  GATE_DEPTH++;
  if (GATE_DEPTH > MAX_GATE_DEPTH) {
    GATE_DEPTH--;
    GATE_REFUSALS++; // evidence for every enclosing call (laundering rule)
    return false;
  }
  return true;
}

/** Fully-formed BLOCKING verdict object for an over-depth
 * boundaryVerdict (cycle-3 B2(b) — every channel fail closed). */
function blockingVerdict(): ReturnType<typeof boundaryVerdict> {
  const f = depthFault();
  return {
    needsOwner: true,
    cleanCloseAllowed: false,
    appendable: true,
    openEscapeIds: [],
    blockingReasons: [`verdict API recursion depth bound exceeded: ${f.reason} (audit-4c F4 — an integrity fault is never permission to close clean)`],
    integrityFaults: [f],
    ownerIdentityVerified: false,
  };
}

/** Fully-formed BLOCKING fold for an over-depth foldEscapeStates. */
function blockingFold(): EscapeFold {
  const f = depthFault();
  return {
    escapes: [],
    open: [],
    errors: [`verdict API recursion depth bound exceeded — fold refused (cycle-3 B2 depth; docs/11 §14.12.3 posture)`],
    integrityFaults: [f],
    ownerIdentityVerified: false,
  };
}

/** The fold laundering rule (cycle-3 B2(b)), SHARED by
 * {@link foldEscapeStates} and authorityRecompute's after-fold
 * (cycle-8 audit follow-up: routing the after-fold through the
 * internal implementation must keep the SAME decoration, or a
 * refusal inside its window escapes unreported and the truncated
 * fold reads as complete). A refusal inside the fold's own window
 * (snapshot BEFORE the call) decorates the fold BLOCKING, cited
 * exactly once — skipped when EITHER fault is already cited (the
 * container trap owns its own attribution, audit-4c4). */
function decorateFoldLaundering(fold: EscapeFold, refusalsAtEntry: number): EscapeFold {
  if (GATE_REFUSALS > refusalsAtEntry && !citesDepthFault(fold.integrityFaults) && !citesContainerFault(fold.integrityFaults)) {
    return {
      ...fold,
      errors: Object.freeze([...fold.errors, "fold refused: depth-bound evidence from this fold's own option evaluation — nested gate frames past the bound were refused and their blocking results discarded (cycle-3 B2 laundering rule; audit-4c F4)"]),
      integrityFaults: Object.freeze([...fold.integrityFaults, depthFault()]),
      ownerIdentityVerified: false,
    };
  }
  return fold;
}

/** Fully-formed BLOCKING door result for an over-depth intake door
 * (cycle-6 audit-B1: the doors join the bound — an over-depth door
 * call is a cited refusal, never a permission). */
function blockingDoorVerdict(which: "resolution" | "waiver"): { ok: boolean; errors: string[] } {
  const f = depthFault();
  return {
    ok: false,
    errors: [`verdict API recursion depth bound exceeded — the ${which} intake door refused without doing the work: ${f.reason} (cycle-6 audit-B1; docs/11 §14.12.3 posture)`],
  };
}

/**
 * Build the SANITIZED internal-options snapshot from a caller's
 * opts (cycle-2 T2 rewrite of the cycle-2 X2 guard; audit-5c4
 * F-V2/R1 strip preserved). Rules, in order:
 *  - the carrier is enumerated via a GUARDED
 *    `Reflect.ownKeys` — the full OWN key set, strings AND SYMBOLS,
 *    enumerable or not. `Object.keys` was the X2 defect's second
 *    half: it hides symbol keys, so `{ [Symbol("x")]: <throwing
 *    getter> }` escaped the per-key guard entirely (R2 doctrine: an
 *    options object with a key the gate cannot read is an unreadable
 *    option — BLOCKING, never silently absent);
 *  - every own key (recognized or not; string or symbol) is read
 *    under guard via its own descriptor (`get` for accessors,
 *    `value` for data properties): a THROWING GETTER ON ANY OWN KEY
 *    yields a blocking optionFaults entry;
 *  - non-enumerable OWN RECOGNIZED keys are read too (above) so a
 *    supplied handoff is never silently ignored; unrecognized
 *    non-enumerable keys with readable values are IGNORED (matching
 *    spread semantics for unknown keys), but a throwing getter on
 *    ANY of them still faults;
 *  - inherited keys are NEVER READ: `Reflect.ownKeys` is own-only,
 *    so a getter defined on `Object.prototype.ownerIdentity` is not
 *    the caller's option — it counts as ABSENT (no value, no fault;
 *    reading another object's accessor would invent an option the
 *    caller never supplied). Without an identity the F-V1 verdict
 *    gate keeps blocking any consumption, so nothing fails open;
 *  - `trustActDigests` is STRIPPED UNCONDITIONALLY (F-V2/R1 — the
 *    flag never reaches the fold through this path; a throwing
 *    trustActDigests getter still produces its fault);
 *  - a caller-stuffed `optionFaults` is DISCARDED UNCONDITIONALLY
 *    (cycle-2 T2(d)/MINOR: the channel is INTERNAL — stuffing fake
 *    blocking faults was a forgery vector; only LOCALLY generated
 *    faults are injected, and locally generated ones are never lost:
 *    the stuffed value is dropped BEFORE any key is read/copyied,
 *    the snapshot's own channel is built fresh below);
 *  - the result is a NULL-PROTOTYPE object (`Object.create(null)`)
 *    holding ONLY guarded copies — from here on the fold, pairing,
 *    and every verdict helper consume the snapshot and NEVER
 *    re-dereference the raw caller object.
 */
function verdictFoldOptions(opts: EscapeFoldOptions | undefined | null): InternalEscapeFoldOptions {
  // Double-application guard: a snapshot we sanitized already is
  // returned untouched (its locally generated optionFaults must
  // survive a second pass — boundaryVerdict/escapeObligationPending
  // pass their sanitized opts through foldEscapeStates which applies
  // this function again).
  if (typeof opts === "object" && opts !== null && sanitizedOptionSnapshots.has(opts)) {
    return opts as InternalEscapeFoldOptions;
  }
  // cycle-3 B2(a): SAME-CARRIER reentrancy guard. If the RAW caller
  // opts is already being sanitized by an OUTER pass, this pass IS
  // the reentrant one: mark it (the outer checks after its own
  // sanitization) and return a BLOCKING sanitization result WITHOUT
  // re-reading the carrier (a re-read would run the hostile getter
  // again). The nested caller may discard this result — the MARK is
  // what the outer carries.
  if (typeof opts === "object" && opts !== null) {
    // cycle-3 B2(a) durable refusal: a carrier IN FLIGHT right now
    // (this pass IS the reentrant one) or marked REENTRY_SEEN by an
    // earlier attack (B1 doctrine: an object that lied once cannot
    // be un-lied — every later pass is refused too). In both cases
    // the gate short-circuits WITHOUT touching the carrier (zero
    // Gets — the hostile getter is never granted another look).
    if (IN_FLIGHT_OPTS.has(opts) || REENTRY_SEEN.has(opts)) {
      REENTRY_SEEN.add(opts);
      const blocked: InternalEscapeFoldOptions = Object.assign(Object.create(null), {
        optionFaults: Object.freeze([REENTRY_FAULT]),
      }) as InternalEscapeFoldOptions;
      sanitizedOptionSnapshots.add(blocked);
      return blocked;
    }
    IN_FLIGHT_OPTS.add(opts); // held for the duration; released in the finally below
  }
  try {
    const snapshot = verdictFoldOptionsInner(opts);
    // cycle-3 B2(a) CARRY: the nested reentrant pass was refused and
    // its blocking result may have been discarded by the hostile
    // getter — the OUTER pass is the one the caller sees, so AFTER
    // its own sanitization the outer consults the reentry mark, and
    // if the carrier re-entered the gate against it: (1) the carrier
    // is marked REENTRY_SEEN FOREVER (every future pass takes the
    // durable-refusal branch above) and joins
    // FAILED_IDENTITY_CARRIERS (a carrier that attacked the gate is
    // durably unassuried — cycle-3 B1 doctrine), (2) THIS pass
    // carries the REENTRY_FAULT on its optionFaults channel (→ one
    // blocking integrity fault via the cycle-2 X2 fold injection,
    // never lost to a discarded nested result), and (3) the pass is
    // tagged OPTS_REENTRY so the fold forces ownerIdentityVerified
    // === false. Fail closed, reported.
    if (typeof opts === "object" && opts !== null && REENTRY_SEEN.delete(opts)) {
      FAILED_IDENTITY_CARRIERS.add(opts);
      REENTRY_SEEN.add(opts);
      (snapshot as { optionFaults?: readonly { recordId: string; reason: string }[] }).optionFaults =
        Object.freeze([
          ...(safeIsArray(snapshot.optionFaults) ? snapshot.optionFaults : []),
          REENTRY_FAULT,
        ]);
      (snapshot as Record<symbol, unknown>)[OPTS_REENTRY] = true;
    }
    return snapshot;
  } finally {
    if (typeof opts === "object" && opts !== null) IN_FLIGHT_OPTS.delete(opts);
  }
}

function verdictFoldOptionsInner(opts: EscapeFoldOptions | undefined | null): InternalEscapeFoldOptions {
  // audit-5c4 R3(c): an explicit null/undefined/primitive opts (a JS
  // caller ignoring types) normalizes to {} — never a throw (the
  // module's reported-not-thrown posture).
  let raw: Record<string | symbol, unknown>;
  try {
    raw = opts !== null && typeof opts === "object" ? opts as Record<string | symbol, unknown> : {};
  } catch {
    raw = {};
  }
  const o: Record<string | symbol, unknown> = Object.create(null); // sanitized snapshot (null prototype)
  const optionFaults: { recordId: string; reason: string }[] = [];
  let keys: (string | symbol)[];
  try {
    // cycle-2 T2(a): own keys INCLUDING symbols (Object.keys hid
    // symbol-keyed throwing getters from the X2 guard).
    keys = Reflect.ownKeys(raw);
  } catch {
    keys = [];
    optionFaults.push({ recordId: "", reason: "fold options object is unreadable (its own key enumeration threw) — no option can be read, BLOCKING fault, fail closed (cycle-2 T2/X2; docs/11 §14.12.3 posture)" });
  }
  for (const key of keys) {
    // T2(d): the internal optionFaults channel is NEVER copied from
    // the caller — a stuffed value is discarded before anything else
    // (no fake blocking fault enters; locals are appended below).
    if (key === "optionFaults") continue;
    // Read through the DESCRIPTOR (cycle-2 T2): a data property is
    // taken as-is (no Get performed); an accessor's get() runs under
    // guard. The descriptor read itself is guarded too.
    let desc: PropertyDescriptor | undefined;
    try {
      desc = Object.getOwnPropertyDescriptor(raw, key);
    } catch {
      desc = undefined;
    }
    if (desc === undefined) {
      // cycle-3 G3 (BLOCKER, terra audit on 1a12264): HEAD faulted
      // ONLY recognized keys here — an enumerated key whose
      // descriptor read THREW under an unknown name (e.g. 'extra')
      // vanished silently and the verdict closed CLEAN. The T2
      // doctrine ("an options object whose key you cannot read is
      // unreadable") does not care whether the name is recognized:
      // a key that ENUMERATED but whose descriptor cannot be read is
      // an unreadable option whatever its name — ONE blocking fault
      // per such key (string OR symbol). Recognized keys keep the
      // exact cycle-2 T2 sentence (the F3b vector pins it). The
      // unrecognized-IGNORED rule is untouched for keys whose
      // descriptor read SUCCEEDED (non-enumerable + unknown stay
      // ignored; readable-but-irrelevant unknown options stay
      // harmless).
      optionFaults.push({ recordId: "", reason: typeof key === "string" && RECOGNIZED_OPTION_KEYS.includes(key)
        ? `fold option "${String(key)}" is unreadable (its descriptor read threw) — an option the gate cannot read carries NO assurance and is a BLOCKING fault, never a crash and never silently treated as absent (cycle-2 T2; docs/11 §14.12.3 posture, the audit-5c4 R2 rule applied to option reads)`
        : `fold option "${String(key)}" is unreadable (its descriptor read threw on an enumerated key) — a key that enumerated but cannot be inspected is an unreadable option whatever its name: BLOCKING fault, never a crash and never silently treated as absent (cycle-3 G3; the cycle-2 T2 doctrine; docs/11 §14.12.3 posture)` });
      continue;
    }
    let value: unknown;
    let readable: boolean;
    if ("get" in desc || "set" in desc) {
      // ONE guarded Get through the descriptor (never a second Get:
      // a stateful getter that throws on a LATER read must not turn
      // a successful first read into a lost value).
      readable = false;
      try {
        value = desc.get ? desc.get.call(raw) : undefined;
        readable = true;
      } catch {
        value = undefined;
      }
    } else {
      value = desc.value;
      readable = true;
    }
    const recognized = typeof key === "string" && RECOGNIZED_OPTION_KEYS.includes(key);
    if (!readable) {
      // T2(a) doctrine: a throwing getter on ANY own key — recognized
      // or not, enumerable or not, string or symbol — is an unreadable
      // option: BLOCKING fault (an options object whose key you
      // cannot read is unreadable; R2 posture, never silent).
      optionFaults.push({ recordId: "", reason: `fold option "${String(key)}" is unreadable (its getter threw) — an option the gate cannot read carries NO assurance and is a BLOCKING fault, never a crash and never silently treated as absent (cycle-2 T2/X2; docs/11 §14.12.3 posture, the audit-5c4 R2 rule applied to option reads)` });
      continue;
    }
    // F-V2/R1 strip is UNCONDITIONAL: the flag never reaches the
    // fold through this path.
    if (key === "trustActDigests") continue;
    // Unrecognized keys: only ENUMERABLE readable ones ride along
    // (matching the old spread's behavior for unknown keys — the
    // fold ignores them; non-enumerable unknown keys keep being
    // ignored now that every OWN key still passed its guard).
    // Recognized keys (enumerable or NOT — T2(c)) are copied so a
    // supplied handoff can never be silently ignored.
    if (recognized || desc.enumerable === true) {
      o[key] = value;
    }
  }
  // cycle-3 F1 (orchestrator audit on ea1b06a): a VALID identity
  // check's sanitized snapshot REPLACES the raw carrier in the
  // internal options — consumers never hold, let alone re-read, the
  // caller's object. HEAD returned the sanitized snapshot from
  // {@link ownerIdentityAssuranceCheck} but left the RAW carrier
  // sitting on the internal options object: every consumer that ran
  // its own `ownerIdentityAssuranceCheck(opts.ownerIdentity)` (the
  // pairing per candidate pair, the fold body) re-entered the
  // caller's object — the single-read property was a coincidence of
  // the traversal, not a guarantee, and a future consumer touching
  // opts.ownerIdentity again could observe a DIFFERENT value from a
  // stateful getter. The replacement is done HERE (once per
  // sanitization pass, the check itself still single-Get): after it,
  // opts.ownerIdentity IS the null-prototype snapshot of verified
  // field VALUES, so every downstream check/consumer reads ONLY
  // snapshot data properties — zero further Gets on the caller's
  // object. cycle-3 G1 (BLOCKER, terra audit on 1a12264) extends
  // this to the INVALID branch: the check runs ONCE per pass and its
  // COMPLETE result (valid OR invalid) is stored — the first failed
  // read is a durable fact, so the raw carrier is DELETED (never
  // retained, never re-inspected: a getter that threw ONCE then
  // returns valid must NEVER verify on a second look — the HEAD
  // behavior kept the raw carrier and a later consumer's fresh check
  // turned throws-then-valid into verified=true with ZERO faults) —
  // and the failure is recorded under IDENTITY_FAILURE for every
  // consumer in the pass. The fault reaches integrityFaults exactly
  // ONCE per pass: the fold body is the single origin (the stored
  // fault object is the dedupe anchor).
  if (o.ownerIdentity !== undefined) {
    const identityResult = ownerIdentityAssuranceCheck(o.ownerIdentity);
    if (identityResult.valid && identityResult.identity !== null) {
      o.ownerIdentity = identityResult.identity; // snapshot REPLACES the carrier (cycle-3 F1)
    } else {
      delete o.ownerIdentity; // the raw carrier leaves the consumer path FOREVER (cycle-3 G1)
      o[IDENTITY_FAILURE] = Object.freeze({ fault: identityResult.fault });
    }
  }
  // T2(d): ONLY locally generated faults are injected (a stuffed
  // caller channel was discarded above; local faults are appended
  // here so none is lost).
  if (optionFaults.length > 0) o.optionFaults = Object.freeze(optionFaults);
  sanitizedOptionSnapshots.add(o); // double-application guard (see above)
  return o as InternalEscapeFoldOptions;
}

/**
 * audit-5c4 F-V1 (owner-identity assurance, docs/11:11016 "the
 * authority is the episode owner's (§14.7)"): TRUE iff a
 * consumption HAPPENED (some escape reached `resolved`/`waived`)
 * while no {@link OwnerIdentity} was supplied — the identity clause
 * is POSITIVE assurance, and pairing under a merely tty-shaped
 * authority without intake-gathered identity proves nothing. The
 * consuming privilege MUST require that assurance: an episode with
 * open escapes or faults already blocks; this predicate closes the
 * remaining fail-open (a resolved/waived-only episode closing
 * clean on UNVERIFIED identity). When `opts.ownerIdentity` IS
 * supplied the pairing enforces identity on every pair (audit-4c
 * F1b), so the gate never fires.
 */
function consumptionIdentityUnassured(fold: EscapeFold, opts: EscapeFoldOptions): boolean {
  // audit-5c4 R3(c): primitive/null opts (a JS caller ignoring types)
  // normalize to {} — no identity object exists, so a consumption is
  // unassured (fail closed), and nothing dereferences a primitive.
  // cycle-2 X2: the Get itself can throw (a hostile getter on
  // `ownerIdentity`) — an option the gate cannot read is treated as
  // NOT supplied (fail closed: no assurance exists for a consumption
  // under an unreadable identity option; the fold already carries the
  // unreadable-option BLOCKING fault via optionFaults).
  const o: EscapeFoldOptions = opts && typeof opts === "object" ? opts : {};
  let identitySupplied: boolean;
  try {
    identitySupplied = o.ownerIdentity !== undefined;
  } catch {
    identitySupplied = false;
  }
  return (
    identitySupplied === false &&
    fold.escapes.some((e) => e.state === "resolved" || e.state === "waived")
  );
}

/**
 * THE BLOCKING PREDICATE (audit-4c F4; v6 c4-B3, docs/11:11004 +
 * the §14.12.3 verdict table, docs/11:7818/7929): TRUE iff the
 * episode has at least one escape in state `open` at the end of the
 * prefix OR at least one {@link EscapeFold.integrityFaults} entry
 * (incl. the audit-5c4 F-V3 checker-unavailable handoff) OR —
 * audit-5c4 F-V1 — a consumption happened with no owner-identity
 * assurance (docs/11:11016). "every boundary AFTER an escape's
 * line, in every later cycle, is `needs-owner` until a valid
 * matching resolution"; a waiver lifts the blocking (state `waived`
 * is NOT open), the own-round rule is separate. An integrity fault
 * is NEVER permission to close clean (a faulted episode is class O:
 * needs-owner, unclosable-clean). This gate constrains CLEAN
 * closure only — a `needs-owner` boundary is always appendable
 * (docs/11:11034, no deadlock). SINGLE GATE: {@link
 * boundaryNeedsOwner} and {@link boundaryVerdict} are defined off
 * this function (the c4-b probe: the three verdict APIs must never
 * disagree), so F-V1/F-V2/F-V3 apply identically to all three.
 */
export function escapeObligationPending(
  prefix: readonly EscapePrefixRecord[],
  episodeId: string,
  opts: EscapeFoldOptions = {},
): boolean {
  // cycle-4 B1-fix (terra-v4-A BLOCKER 1): LAUNDERING RULE, mirrored
  // from boundaryVerdict — the refusal counter is snapshotted BEFORE
  // this call's option evaluation. A fresh-wrapper getter cascade
  // under the bound discards the inner over-depth refusals (each
  // inner TRUE is thrown away by the getter), and this call used to
  // sanitize FIRST and snapshot NEVER: the refusals inside its own
  // window were laundered into pending=false. Fail closed: a refusal
  // inside this call's window means THIS call stays PENDING.
  const refusalsAtEntry = GATE_REFUSALS;
  // cycle-3 B2(b): depth-bound refusal — an over-depth obligation
  // call is TRUE (fail closed: an unread obligation stays pending).
  if (!enterGate()) return true;
  try {
  // cycle-3 F1: the SANITIZED snapshot options serve BOTH the fold
  // and the gate — the helper never re-reads the caller's raw opts
  // carrier either (single sanitization, snapshot-only consumers).
  const sanitized = verdictFoldOptions(opts);
  const fold = foldEscapeStates(prefix, episodeId, sanitized);
  return (
    fold.open.length > 0 ||
    fold.integrityFaults.length > 0 ||
    consumptionIdentityUnassured(fold, sanitized) ||
    // cycle-4 B1-fix: a depth refusal inside this call's own window
    // (nested results the getters discarded) keeps the obligation
    // PENDING — an unverifiable subtree is never evidence of no
    // obligation (docs/11 §14.12.3 posture).
    GATE_REFUSALS > refusalsAtEntry
  );
  } finally {
    GATE_DEPTH--;
  }
}

/**
 * The verdict-table predicate (v6 c4-B3, docs/11:11004; audit-4c
 * F4: an open escape OR any integrity fault fires it — the HEAD
 * reading let a malformed escape vanish from the predicate;
 * audit-5c4 F-V1: an unassured consumption fires it too). Delegates
 * to {@link escapeObligationPending} — one gate, no disagreement.
 */
export function boundaryNeedsOwner(
  prefix: readonly EscapePrefixRecord[],
  episodeId: string,
  opts: EscapeFoldOptions = {},
): boolean {
  return escapeObligationPending(prefix, episodeId, opts);
}

/**
 * The full boundary verdict input for §14.14.4 (mapping row i:
 * "blocks CLEAN closure, not boundary existence"):
 *  - `needsOwner` — the episode-global gate above (open escape or
 *    ANY integrity fault — audit-4c F4 — or an unassured
 *    consumption, audit-5c4 F-V1);
 *  - `cleanCloseAllowed` — false exactly when needsOwner (the
 *    external-obligation gate's "appended only when met or waived");
 *  - `blockingReasons` — the cited reasons (open escapes / faults /
 *    the identity gap) a refusal names (audit-4c F4: the verdict
 *    must CITE the fault);
 *  - `ownerIdentityVerified` — the assurance fact (audit-5c4
 *    F-V1): true iff the fold VERIFIED every consumption against a
 *    supplied {@link OwnerIdentity}; false means no intake identity
 *    was gathered and (when any consumption happened) clean closure
 *    is BLOCKED;
 *  - `appendable` — ALWAYS true: an unresolved escape never blocks
 *    the boundary record itself (`gr-i-boundary-still-appendable`).
 * audit-5c4 F-V2: the internal fold runs with `trustActDigests`
 * FORCED OFF — a caller cannot make a self-disproven act consume by
 * stuffing the flag into these options.
 */
export function boundaryVerdict(
  prefix: readonly EscapePrefixRecord[],
  episodeId: string,
  opts: EscapeFoldOptions = {},
): { needsOwner: boolean; cleanCloseAllowed: boolean; appendable: true; openEscapeIds: readonly string[]; blockingReasons: readonly string[]; integrityFaults: readonly { recordId: string; reason: string }[]; ownerIdentityVerified: boolean } {
  // cycle-3 B2(b): recursion-depth bound (see foldEscapeStates) —
  // an over-depth verdict call returns a fully-formed BLOCKING
  // verdict without doing the work; the stack limit is never
  // reached inside the module. LAUNDERING RULE: this call also
  // snapshots the global refusal counter — if any gate refusal
  // happened inside this call's window (a getter nested the verdict
  // API in fresh wrappers and DISCARDED the blocking results), the
  // evidence belongs to this call too: the verdict is decorated
  // BLOCKING (a parent that outsourced option evaluation past the
  // bound never reports clean on the truncated subtree's behalf;
  // citesDepthFault keeps the citation EXACTLY ONCE per result).
  const refusalsAtEntry = GATE_REFUSALS;
  if (!enterGate()) return blockingVerdict();
  try {
  // cycle-3 F1: ONE sanitized snapshot feeds the fold AND the gate —
  // consumptionIdentityUnassured reads the snapshot, never the
  // caller's raw opts carrier (the single-read guarantee, cycle-3 F1).
  const sanitized = verdictFoldOptions(opts);
  const fold = foldEscapeStates(prefix, episodeId, sanitized);
  // audit-4c F4: ANY integrity fault blocks — an integrity fault is
  // NEVER permission to close clean (§14.12.3 posture). The verdict
  // CITES every blocking reason (open escapes first, then faults).
  // audit-5c4 F-V1: a consumption on unverified identity blocks too.
  const identityUnassured = consumptionIdentityUnassured(fold, sanitized);
  const needsOwner =
    fold.open.length > 0 || fold.integrityFaults.length > 0 || identityUnassured;
  const blockingReasons: string[] = [
    ...fold.open.map((e) => `escape "${e.escapeId}" is open (episode-global obligation, docs/11:11004)`),
    ...fold.integrityFaults.map((f) => `integrity fault on record "${f.recordId}": ${f.reason} (audit-4c F4 — an integrity fault is never permission to close clean)`),
  ];
  if (identityUnassured) {
    const consumed = fold.escapes
      .filter((e) => e.state === "resolved" || e.state === "waived")
      .map((e) => `"${e.escapeId}" (${e.state})`)
      .join(", ");
    blockingReasons.push(
      `owner identity unverified — consumption not assurable: escape(s) ${consumed} were consumed with no OwnerIdentity supplied (docs/11:11016 "the authority is the episode owner's (§14.7)" is positive assurance; pairing without intake identity proves nothing — audit-5c4 F-V1, fail closed)`,
    );
  }
  // cycle-3 B2(b) laundering rule: a depth refusal inside this
  // call's window (nested fresh-wrapper gates whose BLOCKING
  // results the getters discarded) belongs to THIS call too: the
  // verdict is decorated BLOCKING with the depth fault cited EXACTLY
  // ONCE (citesDepthFault dedupes — the innermost completing frame
  // is the one that appends; every frame above it just sees the
  // fault riding along and does not double-cite).
  // audit-4c4 container-trap: a fold that already cites the
  // container fault blocks on its own (fault + reasons below), and
  // the depth decoration would misattribute the refusal — skip the
  // append when EITHER fault is already cited.
  if (GATE_REFUSALS > refusalsAtEntry && !citesDepthFault(fold.integrityFaults) && !citesContainerFault(fold.integrityFaults)) {
    blockingReasons.push(`depth-bound evidence from this call's own option evaluation: ${depthFault().reason} (audit-4c F4 — an integrity fault is never permission to close clean)`);
    return {
      needsOwner: true,
      cleanCloseAllowed: false,
      appendable: true,
      openEscapeIds: fold.open.map((e) => e.escapeId),
      blockingReasons,
      integrityFaults: Object.freeze([...fold.integrityFaults, depthFault()]),
      ownerIdentityVerified: false,
    };
  }
  return {
    needsOwner,
    cleanCloseAllowed: !needsOwner,
    appendable: true,
    openEscapeIds: fold.open.map((e) => e.escapeId),
    blockingReasons,
    integrityFaults: fold.integrityFaults,
    ownerIdentityVerified: fold.ownerIdentityVerified,
  };
  } finally {
    GATE_DEPTH--;
  }
}

/**
 * The own-round rule (docs/11:11023: "Resolution affects LATER
 * boundaries only — the round it escaped stays unclean forever (the
 * escape's own-round rule is separate and permanent)"; under a
 * waiver the own round stays unclean TOO, docs/11:11033): TRUE iff
 * the episode's prefix holds ANY `scope-escape` event for `cycle`,
 * regardless of the escape's state. This module REPORTS the fact —
 * the caller's recorded verdict stands forever; nothing is rewritten
 * (`gr-i-own-round-forever-unclean`).
 */
export function roundUncleanForever(
  prefix: readonly EscapePrefixRecord[],
  episodeId: string,
  cycle: number,
): boolean {
  // audit-4c4: readablePrefix — a non-record entry is not an escape
  // event (reported, never dereferenced, never thrown).
  const scan = readablePrefix(prefix);
  // audit-4c4 container-trap: an UNSCANNABLE prefix is never
  // evidence of a clean own-round — a partial/empty scan cannot
  // prove the absence of the escape event, so the fact reported is
  // the conservative TRUE (fail closed, mirroring the obligation
  // gate's refusal path; docs/11 §14.12.3 posture).
  if (scan.faulted) return true;
  // cycle-10 terra audit (MAJOR): the old predicate dereferenced
  // `r.kind`/`r.cycle` directly — a hostile getter on EITHER field
  // escaped the API as a thrown value (never-throw violation) while
  // an unreadable `episodeId` silently degraded to a NON-match
  // (fail-open: absence of the escape event was "proven" by an
  // unreadable field). Every field read is now guarded, and an
  // UNREADABLE field on a candidate is never evidence of absence:
  // the reported fact is the conservative TRUE (this round stays
  // unclean) — docs/11 §14.12.3 fail-closed + reported-never-silent.
  return scan.records.some((r) => {
    const kind = getField(r, "kind");
    if (kind === UNREADABLE_FIELD) return true; // cannot disprove an escape event
    if (kind !== "scope-escape") return false;
    const ep = getField(r, "episodeId");
    if (ep === UNREADABLE_FIELD) return true;
    if (ep !== episodeId) return false;
    const cy = getField(r, "cycle");
    if (cy === UNREADABLE_FIELD) return true;
    return cy === cycle;
  });
}

/* ===================== consumption one-for-one ====================== */

/**
 * Self-serve digest re-derivation for escape-consumption owner acts:
 * `ownerActPayloadDigest(act.op, act.payload)` recomputed and
 * compared (the `payloadDigest` re-derivation standard,
 * §14.10.3 / records.ts:750). False on ANY mismatch — a caller that
 * discovers a mismatch has PROVEN the act invalid and feeds its id
 * to {@link authorityRecompute} (forgeability itself is external
 * evidence; the digest is the self-disprovable half).
 */
export function ownerActDigestValid(act: EscapePrefixRecord): boolean {
  try {
    return ownerActDigestValidOrThrow(act);
  } catch {
    return false; // exported contract: false on ANY failure (documented above)
  }
}

/** Internal tri-state path: a canonicalizer refusal or malformed
 * digest is a mismatch (false); an unreadable getter THROWS
 * {@link UnknownDerivation} so the fold boundary records an
 * incomplete replay instead of a proven digest mismatch. */
function ownerActDigestValidOrThrow(act: EscapePrefixRecord): boolean {
  // cycle-2 T4 (audit v2-b finding 4): the FIELD READS THEMSELVES are
  // inside the guard — a hostile `act` with a throwing `kind`/`op`/
  // `payloadDigest` getter must return false (the extreme mismatch),
  // never throw out of the documented false-on-mismatch contract.
  {
    const kind = getField(act, "kind");
    if (kind === UNREADABLE_FIELD) throw new UnknownDerivation("unreadable kind");
    if (kind !== "owner-act") return false;
    const op = getField(act, "op");
    if (op === UNREADABLE_FIELD) throw new UnknownDerivation("unreadable op");
    if (typeof op !== "string") return false;
    const digest = getField(act, "payloadDigest");
    if (digest === UNREADABLE_FIELD) throw new UnknownDerivation("unreadable payloadDigest");
    if (typeof digest !== "string" || !isSha256Hex(digest)) return false;
    const payload = getField(act, "payload");
    if (payload === UNREADABLE_FIELD) throw new UnknownDerivation("unreadable payload");
    // audit-4c F5: the contract above promises FALSE ON ANY MISMATCH —
    // a payload the canonicalizer REFUSES (undefined, a bare NaN, a
    // lone surrogate, depth beyond the cap — `tre-canonical-json/1`
    // throws CanonError) is the extreme mismatch and must return
    // false, not throw. HEAD called the canonicalizer bare and threw.
    return ownerActDigestOfCaller(op, payload) === digest;
  }
}

/**
 * Consumption one-for-one over the prefix (§14.10.3,
 * docs/11:11021–11023; mapping C1-F3): reports —
 *  - a resolution/waiver RECORD with no consuming owner act, or an
 *    ACT with no (matching) record — one act, one record, both
 *    directions;
 *  - an act reused for two records (double-spend);
 *  - payload/record field mismatches incl. noteDigest (pairing is
 *    field-for-field, schema:3719–3727);
 *  - acts whose `payloadDigest` does not re-derive (the pairing
 *    stands as a REPORTED fact; the digest fault is listed —
 *    disproven authority proper goes to {@link authorityRecompute}).
 * `ok` means every escape-consumption record and act in the
 * episode's prefix pairs exactly once.
 */
export function validateEscapeActConsumption(
  prefix: readonly EscapePrefixRecord[],
  episodeId: string,
): { ok: boolean; errors: string[] } {
  // Never throws (documented reported-not-thrown contract): an
  // unreadable field during pairing is UNKNOWN, reported as ok:false.
  const unreadableAtEntry = unreadableFieldReads;
  try {
    const result = validateEscapeActConsumptionInner(prefix, episodeId);
    if (unreadableFieldReads === unreadableAtEntry) return result;
  } catch {
    // Any exception from caller-controlled data leaves the scan incomplete.
  }
  return { ok: false, errors: ["consumption check REFUSED — a record or operation was unreadable; validity is unknown and no consumption is asserted (fail closed)"] };
}

function validateEscapeActConsumptionInner(
  prefix: readonly EscapePrefixRecord[],
  episodeId: string,
): { ok: boolean; errors: string[] } {
  const scan = readablePrefix(prefix); // audit-4c4
  // audit-4c4 container-trap: an unscannable prefix answers NOTHING
  // about one-for-one consumption: ok:false, cited, fail closed (a
  // pairing derived from a partial scan is not evidence of a
  // complete one).
  if (scan.faulted) {
    return { ok: false, errors: [`consumption check REFUSED — ${containerFault().reason} (audit-4c4 container-trap; validateEscapeActConsumption asserts nothing on an unscannable prefix)`] };
  }
  const live = scan.records.filter((r) => raw_episode_of(r) === episodeId);
  const pairing = pairEscapeActs(live);
  const errors: string[] = [...pairing.errors];
  const consumedRecords = new Set(pairing.byRecord.keys());
  for (const r of live) {
    if (PRIVILEGED_ESCAPE_KIND_SET.has(r.kind)) {
      if (!consumedRecords.has(r.id)) {
        errors.push(`${r.kind} record "${r.id}" has NO consuming §14.10.3 owner act (one act, one record — docs/11:11021)`);
      }
    }
  }
  const seenActs = new Set<string>();
  for (const act of live) {
    if (!isPrivilegedConsumptionAct(act)) continue;
    if (seenActs.has(act.id)) errors.push(`owner-act id "${act.id}" appears twice (one record, one id)`);
    seenActs.add(act.id);
    if (!pairing.byAct.has(act.id)) {
      // already reported by the pairing (dangling/unclosed/mismatch)
      // unless it is a plain unconsumed act:
      if (!errors.some((e) => e.startsWith(`act "${act.id}"`))) {
        errors.push(`owner-act "${act.id}" (op ${String(act.op)}) consumes no record in the prefix (an act with no record leaves an unconsumed authorization dangling, docs/11:11023)`);
      }
    }
    if (!ownerActDigestValidOrThrow(act)) {
      errors.push(`owner-act "${act.id}": payloadDigest does not re-derive from {op,payload} (digest-mismatched — §14.10.3) → proven invalid; run authorityRecompute`);
    }
  }
  return { ok: errors.length === 0, errors };
}

/* ===================== disproven authority =========================== */

export interface DisprovenAuthorityFaultReport {
  /** the SHARED §14.12.3 faultKind (v8/c6-M5) — the entry record,
   * gates, per-fault disposition lifecycle, and exit rule live
   * there; THIS module hands off the report only (G3 owns the
   * machinery, mapping row i "fault handoff DEFERRED to G3") */
  readonly faultKind: "disproven-authority";
  readonly episodeId: string;
  readonly invalidRecordIds: readonly string[];
  readonly reopenedEscapeIds: readonly string[];
}

/**
 * THE CHECKER-UNAVAILABLE HANDOFF (audit-5c4 F-V3; §14.12.3
 * posture: a checker that fails must not suppress the report and
 * must not license claiming forgery). A DISTINCT signal from
 * {@link DisprovenAuthorityFaultReport}: an `isInvalid` predicate
 * that THREW names records whose validity is UNKNOWN — neither
 * proof of validity (so a later verdict fed this report BLOCKS
 * clean closure via {@link EscapeFoldOptions.checkerFaults}) nor
 * proof of forgery (so `faultReport`/`disprovenAuthority` stay
 * strictly the proven `disproven-authority` claim, docs/11:11043).
 */
export interface CheckerUnavailableReport {
  /** a faultKind-style discriminator DISTINCT from
   * "disproven-authority" — no forgery is claimed here */
  readonly faultKind: "checker-unavailable";
  readonly episodeId: string;
  /** the privileged records whose invalidity check THREW (name
   * them onward: feed this list to a later boundaryVerdict via
   * {@link EscapeFoldOptions.checkerFaults}) */
  readonly checkedRecordIds: readonly string[];
}

export interface RecomputeArgs {
  /** Caller-supplied proof of invalidity (docs/11:11043: "shown
   * forged or digest-mismatched"). Acts on every prefix record; a
   * typical caller marks acts where
   * `!ownerActDigestValid(act)` plus externally-forged ids. */
  readonly isInvalid: (rec: EscapePrefixRecord) => boolean;
}

export interface RecomputeResult {
  /** the state fold as it stood BEFORE the discovery (all records
   * trusted) — the durable boundaries were evaluated against THIS */
  readonly before: EscapeFold;
  /** the state fold with invalid privileged records skipped
   * (prefix replay, docs/11:11048) AND the checker-unavailable
   * entries carried as BLOCKING integrity faults (audit-5c4 F-V3) */
  readonly after: EscapeFold;
  readonly invalidRecordIds: readonly string[];
  /** escapes `resolved`/`waived` before but `open` after — the
   * states that recompute (docs/11:11045: "the escape's state
   * RECOMPUTES to `open` for every boundary evaluated AFTER the
   * invalid record's line") */
  readonly reopened: readonly string[];
  readonly disprovenAuthority: boolean;
  /** the handoff report for the shared §14.12.3 machinery — null
   * when nothing was disproven. STRICTLY the PROVEN
   * `disproven-authority` claim (docs/11:11043) — a throwing
   * checker NEVER lands here (audit-5c4 F-V3): unknown validity
   * goes to {@link RecomputeResult.unknownValidity}. Boundaries
   * already durable are NEVER rewritten (append-only): this is a
   * report, not a mutation; the episode's G3 consumer opens
   * `history-integrity-fault` under the SHARED definition. */
  readonly faultReport: DisprovenAuthorityFaultReport | null;
  /** THE UNKNOWN-VALIDITY HANDOFF (audit-5c4 F-V3): non-null iff
   * any privileged record's invalidity check THREW. The consumer
   * MUST feed it onward — a later {@link boundaryVerdict} carrying
   * {@link EscapeFoldOptions.checkerFaults} (the checkedRecordIds,
   * as {recordId, reason} entries) BLOCKS clean closure while the
   * validity of those records is unresolved (§14.12.3: a checker
   * that fails must not suppress the report and must not license
   * claiming forgery). */
  readonly unknownValidity: CheckerUnavailableReport | null;
}

/**
 * The disproven-authority recompute hook (v7 c5-M12, docs/11:11043;
 * `gr-i-forged-act-recomputes-open`): fold the prefix twice — once
 * trusting everything (the state boundaries were evaluated under),
 * once skipping the proven-invalid privileged records — and report
 * the reopened escapes plus the fault report. PURE: neither fold
 * mutates the input; already-durable boundaries stand (the report
 * names what would evaluate differently downstream).
 */
export function authorityRecompute(
  prefix: readonly EscapePrefixRecord[],
  episodeId: string,
  args: RecomputeArgs,
): RecomputeResult {
  // cycle-6 AUDIT-B1 (completeness): the recompute door invokes a
  // CALLER-SUPPLIED predicate (isInvalid) and folds twice — the
  // same unbound-callback surface as the intake doors. Bound +
  // laundering rule identical: over-depth is a conservative refusal
  // (an empty after-fold keeps every escape OPEN, so downstream
  // verdicts block), and any refusal inside this call's window
  // (isInvalid nested the API past the bound and discarded the
  // blocking results) rides the audit-5c4 F-V3 unknownValidity
  // channel — unverified validity is never evidence of validity.
  const refusalsAtEntry = GATE_REFUSALS;
  if (!enterGate()) return blockedRecompute(episodeId, prefix);
  try {
  // cycle-8 terra audit finding 2: the recompute is ONE pass over
  // the carrier — the carrier is scanned EXACTLY ONCE here and the
  // outcome travels into both folds, the privilege scan, and the
  // conservative rebuild below. No module-level flag is consulted:
  // a stateful trap that passes a first read and throws on a
  // second can no longer flip one leg of this comparison, and a
  // faulted scan is carried (not re-probed) by every consumer.
  const scan = readablePrefix(prefix); // audit-4c4: never dereference a non-record entry
  // audit-5c4 R1: the ONLY legal trusted-digest fold — the state as
  // it stood when the boundaries were evaluated. Calls the
  // NON-exported implementation directly; every exported surface
  // strips the flag.
  const before = foldEscapeStatesInternal(prefix, episodeId, { trustActDigests: true }, scan);
  const invalidIds: string[] = [];
  const checkerFaults: { recordId: string; reason: string }[] = [];
  const beforeTraversalRefused = traversalRefusals.has(before);
  if (beforeTraversalRefused) {
    checkerFaults.push({ recordId: TRAVERSAL_REFUSAL_ID, reason: "before-fold traversal refused; authority validity and replay state are unknown" });
  }
  // audit-4c4 container-trap: a carrier that died MID-SCAN leaves
  // privileged records UNCHECKED — never silently absent. The gap
  // rides the F-V3 unknown-validity channel (an unscanned record is
  // neither proven valid nor proven forged); the after-fold's own
  // container fault additionally triggers the conservative rebuild
  // below, so no fold-derived claim rides on the partial scan.
  if (scan.faulted) {
    checkerFaults.push({ recordId: "", reason: "the prefix CONTAINER was unscannable during the recompute scan — privileged records the scan never reached are unverified (audit-4c4 container-trap; validity unknown, §14.12.3 posture)" });
  }
  for (const r of scan.records) {
    // Snapshot each classification field once; a failed classification
    // is unknown, not proof that the record is outside the episode or
    // non-privileged. Never retry a transiently unreadable getter.
    const episode = getField(r, "episodeId");
    if (episode === UNREADABLE_FIELD) {
      checkerFaults.push({ recordId: safeId(r), reason: "unreadable episodeId during authority classification; validity unknown" });
      continue;
    }
    if (episode !== episodeId) continue;
    const kind = getField(r, "kind");
    if (kind === UNREADABLE_FIELD) {
      checkerFaults.push({ recordId: safeId(r), reason: "unreadable kind during authority classification; validity unknown" });
      continue;
    }
    let privileged = typeof kind === "string" && PRIVILEGED_ESCAPE_KIND_SET.has(kind);
    if (kind === "owner-act") {
      const op = getField(r, "op");
      if (op === UNREADABLE_FIELD) {
        checkerFaults.push({ recordId: safeId(r), reason: "unreadable owner-act op during authority classification; validity unknown" });
        continue;
      }
      privileged = op === "scope-escape-resolution" || op === "scope-escape-waiver";
    }
    if (!privileged) continue;
    // cycle-7 terra F3 (tainted verdict): snapshot the refusal counter
    // around EACH predicate call. A `true` returned from a window
    // that itself contained discarded depth refusals is a completed
    // CALL but not a completed PROOF — faultReport is reserved for
    // proven invalidity (docs/11:11043), so a tainted true is
    // downgraded to unknown validity on the F-V3 channel (the same
    // channel a throwing check rides). A clean-window true stays
    // proven. (A tainted FALSE taints nothing: it grants no
    // permission, and the enclosing window's own sentinel still
    // blocks close.)
    const refusalsBeforeCheck = GATE_REFUSALS;
    let invalid = false;
    try {
      invalid = args.isInvalid(r);
    } catch {
      // An unavailable check proves neither validity nor forgery. Keep
      // scanning so an earlier or later proven fault is still reported;
      // block clean closure instead of treating the unknown as valid.
      checkerFaults.push({ recordId: safeId(r), reason: "authority invalidity checker failed; validity is unknown (§14.12.3)" });
      continue;
    }
    if (GATE_REFUSALS > refusalsBeforeCheck) {
      if (invalid) {
        checkerFaults.push({ recordId: safeId(r), reason: "authority invalidity checker returned INVALID from a window containing discarded depth refusals — the verdict is a completed call, not a completed proof; validity is unknown (cycle-7 terra F3)" });
      }
      continue;
    }
    if (invalid) invalidIds.push(safeId(r));
  }
  // cycle-8 follow-up (HIGH fix): the after-fold calls the
  // NON-exported implementation with the SAME single scan — the
  // public fold no longer accepts a scan handoff at all (a
  // runtime-forged ContainerScan must have no path into a fold),
  // and this pass already holds its own scan from the one touch
  // above. Options are a fresh literal: no digest-trust flag exists
  // to strip (verdictFoldOptions' only duty). BUT THE GATE STILL
  // OWNS THIS CALL: at HEAD the after-fold's nested enterGate frame
  // was itself the depth overflow that an enclosing cascade (or a
  // recompute reached one frame under the bound) relied on to make
  // THIS fold refuse — silently dropping that entry let a
  // past-bound recompute complete the after-fold clean instead of
  // rebuilding conservatively (cycle-6 audit-B1 regressions the
  // follow-up audit caught). So: enterGate() around the internal
  // call + the public fold's exact laundering rule.
  const afterRefusalsAtEntry = GATE_REFUSALS;
  const afterEntered = enterGate();
  const afterRaw = afterEntered
    ? foldEscapeStatesInternal(prefix, episodeId, {
        invalidIds: new Set(invalidIds),
        checkerFaults,
      }, scan)
    : blockingFold();
  const afterTraversalRefused = traversalRefusals.has(afterRaw);
  const after = afterEntered ? decorateFoldLaundering(afterRaw, afterRefusalsAtEntry) : afterRaw;
  if (afterEntered) GATE_DEPTH--;
  if (beforeTraversalRefused || afterTraversalRefused) {
    // An incomplete replay proves neither reopening nor forgery. Keep
    // independently proven invalid IDs, carry unknown validity forward,
    // and do not retry the hostile records to construct an after-state.
    const faults = [...checkerFaults];
    if (afterTraversalRefused) faults.push({ recordId: TRAVERSAL_REFUSAL_ID, reason: "after-fold traversal refused; replay state is unknown" });
    const reason = "recompute refused: a fold traversal failed; authority validity and replay state are unknown";
    const blockedAfter: EscapeFold = {
      escapes: afterTraversalRefused ? after.escapes : before.escapes,
      open: afterTraversalRefused ? after.open : before.open,
      errors: [...after.errors, reason],
      integrityFaults: [...after.integrityFaults, { recordId: TRAVERSAL_REFUSAL_ID, reason }],
      ownerIdentityVerified: false,
    };
    const proven = invalidIds.length > 0;
    return {
      before, after: blockedAfter, invalidRecordIds: invalidIds, reopened: [],
      disprovenAuthority: proven,
      faultReport: proven ? { faultKind: "disproven-authority", episodeId, invalidRecordIds: invalidIds, reopenedEscapeIds: [] } : null,
      unknownValidity: { faultKind: "checker-unavailable", episodeId, checkedRecordIds: faults.map((f) => f.recordId) },
    };
  }
  const reopened: string[] = [];
  for (const b of before.escapes) {
    const a = after.escapes.find((e) => e.escapeId === b.escapeId);
    if (b.state !== "open" && (a === undefined || a.state === "open")) reopened.push(b.escapeId);
  }
  const disprovenAuthority = reopened.length > 0 || invalidIds.length > 0;
  const faultReport: DisprovenAuthorityFaultReport | null = disprovenAuthority
    ? { faultKind: "disproven-authority", episodeId, invalidRecordIds: invalidIds, reopenedEscapeIds: reopened }
    : null;
  // audit-5c4 F-V3: a throwing checker is NOT a disproven-authority
  // claim (docs/11:11043 reserves faultReport for PROVEN
  // invalidity) — it is the distinct unknown-validity handoff, and
  // its consumer must feed the checked ids onward (see
  // RecomputeResult.unknownValidity).
  const unknownValidity: CheckerUnavailableReport | null = checkerFaults.length > 0
    ? { faultKind: "checker-unavailable", episodeId, checkedRecordIds: checkerFaults.map((f) => f.recordId) }
    : null;
  // cycle-6 AUDIT-B1 laundering rule: a depth refusal inside this
  // call's window (isInvalid nested the API past the bound and
  // discarded the blocking results) is unknown validity — it rides
  // the F-V3 channel, never the proven faultReport. If the refusal
  // TRUNCATED this call's own after-fold (the fold came back
  // refused), the reopened/disproven computation below it is
  // refusal-derived and proves NOTHING — a faultReport is reserved
  // for PROVEN invalidity (docs/11:11043), so the result is
  // rebuilt conservatively: before stands (it completed), after is
  // the conservative all-open scan, nothing disproven, validity
  // unknown.
  if (GATE_REFUSALS > refusalsAtEntry) {
    // audit-4c4 container-trap: an unscannable prefix ALSO refuses
    // the after-fold (GATE_REFUSALS++ inside readablePrefix and the
    // container fault cited in after.integrityFaults) — the same
    // conservative rebuild as a depth truncation: a refused fold
    // proves nothing and the reopened comparison is folded-derived.
    const afterRefused = after.integrityFaults.some((f) => /cycle-3 B2 depth|audit-4c4 container-trap/.test(f.reason));
    if (afterRefused) {
      // cycle-6 double-check F1: the TRUNCATED after-fold proves
      // nothing — so nothing fold-derived (the reopened comparison)
      // may be claimed, and the pairing result is rebuilt
      // conservatively (open scan, reopened []). But the checker
      // loop COMPLETED BEFORE the fold: each invalidIds entry is a
      // verdict the predicate returned successfully and is INDEPENDENT
      // of the truncated pairing — suppressing it is laundering of a
      // PROVEN fault (the same doctrine as the §14.12.3 checker-
      // failure test: a checker fault never suppresses proven
      // authority faults). docs/11:11043 reserves faultReport for
      // PROVEN invalidity — which invalidIds is — so the proven
      // claim rides the faultReport/disprovenAuthority channels with
      // the fold-derived reopenedEscapeIds held at [].
      const openScan = openScanEntries(episodeId, scan);
      const proven = invalidIds.length > 0;
      return {
        before,
        after: { ...after, escapes: openScan, open: openScan },
        invalidRecordIds: invalidIds,
        reopened: [],
        disprovenAuthority: proven,
        faultReport: proven
          ? { faultKind: "disproven-authority", episodeId, invalidRecordIds: invalidIds, reopenedEscapeIds: [] }
          : null,
        unknownValidity: {
          faultKind: "checker-unavailable",
          episodeId,
          checkedRecordIds: [...(unknownValidity?.checkedRecordIds ?? []), DEPTH_REFUSAL_CHECK_ID],
        },
      };
    }
    return {
      before,
      after,
      invalidRecordIds: invalidIds,
      reopened,
      disprovenAuthority,
      faultReport,
      unknownValidity: {
        faultKind: "checker-unavailable",
        episodeId,
        checkedRecordIds: [...(unknownValidity?.checkedRecordIds ?? []), DEPTH_REFUSAL_CHECK_ID],
      },
    };
  }
  return { before, after, invalidRecordIds: invalidIds, reopened, disprovenAuthority, faultReport, unknownValidity };
  } finally {
    GATE_DEPTH--;
  }
}

/** The sentinel entry a laundering refusal adds to unknownValidity's
 * checkedRecordIds (cycle-6 audit-B1): not a record ULID, so the
 * consumer's onward feed can never mistake it for a record whose
 * validity was merely unchecksble — it names the gate refusal
 * itself. */
const DEPTH_REFUSAL_CHECK_ID = "depth-refusal(cycle-6 audit-B1)";

/** The conservative all-open scan of an episode's escape events
 * (cycle-6 audit-B1): an unscanned/truncated prefix can never be
 * claimed consumed, so every escape event is reported OPEN (built
 * from the readable prefix WITHOUT running the fold's pairing
 * work). Shared by the over-depth recompute refusal and the
 * truncated-after laundering rebuild. */
function openScanEntries(episodeId: string, scanIn: ContainerScan): {
  escapeId: string; episodeId: string; cycle: number; taskId: string; authId: string;
  state: "open"; resolvedBy: null; waivedBy: null; line: number;
}[] {
  // cycle-7 terra F1: a refusal scan already ACTIVE (a hostile
  // getter re-entered the API and a nested blockedRecompute
  // reached this scan) — return the unscannable sentinel and do
  // ZERO work: the closed-gate rule means no nested scan may touch
  // the caller's records. The sentinel is reported OPEN: an
  // unscannable entry is the LEAST assumable state, never an empty
  // list (empty reads downstream as "nothing open" — fail-open).
  if (REFUSAL_SCAN_ACTIVE) {
    return [{
      escapeId: DEPTH_REFUSAL_CHECK_ID, episodeId, cycle: 0, taskId: "", authId: "",
      state: "open" as const, resolvedBy: null, waivedBy: null, line: 0,
    }];
  }
  REFUSAL_SCAN_ACTIVE = true;
  try {
    // cycle-6 double-check F2: the NEVER-THROW contract applies to the
    // REFUSAL path itself — this scan runs on hostile prefixes, so
    // every field read is GUARDED (cycle-2 T4 doctrine: an unreadable
    // field degrades to "", never a throw). An unguarded `r.kind`/
    // `r.id` here threw out of the conservative refusal and defeated
    // the entire point of the refusal (reproduced: an escape event
    // with a throwing `id` getter escalated the over-depth refusal
    // into an exception, losing both the blocking result and the
    // F-V3 unknown-validity handoff). A degraded (unreadable) entry
    // is still reported OPEN — an entry this conservative scan cannot
    // fully read is the LEAST assumable state.
    // audit-4c4 container-trap: an unscannable carrier yields a
    // PARTIAL (possibly empty) safe scan — and empty reads
    // downstream as "nothing open" (fail-open), the one state this
    // scan's own contract forbids. The sentinel stands in for the
    // whole unscannable prefix: LEAST assumable, never empty.
    // cycle-8 terra audit finding 2: the caller's scan travels in
    // (`scanIn`) — this refusal scan does NOT re-touch a carrier
    // the calling pass already read (a one-shot trap passes the
    // second read; the doctrine is one touch per pass).
    const scan = scanIn;
    if (scan.faulted) {
      return [{
        escapeId: DEPTH_REFUSAL_CHECK_ID, episodeId, cycle: 0, taskId: "", authId: "",
        state: "open" as const, resolvedBy: null, waivedBy: null, line: 0,
      }];
    }
    return scan.records
      .filter((r) => raw_episode_of(r) === episodeId && safeKind(r) === "scope-escape")
      .map((r, line) => {
        // cycle-7 terra F2: EACH field is read EXACTLY ONCE — a
        // stateful getter can return a string to the typeof screen
        // and a throwing-toString object to a SECOND read (the
        // double read `typeof getField(...) === "string" ?
        // String(getField(...))` reproduced a throw out of the very
        // refusal path F2 protects).
        const taskId = getField(r, "taskId");
        const authId = getField(r, "authId");
        const cycle = getField(r, "cycle");
        return {
          escapeId: safeId(r),
          episodeId,
          cycle: typeof cycle === "number" && Number.isFinite(cycle) ? cycle : 0,
          taskId: typeof taskId === "string" ? taskId : "",
          authId: typeof authId === "string" ? authId : "",
          state: "open" as const,
          resolvedBy: null,
          waivedBy: null,
          line,
        };
      });
  } catch {
    // belt AND braces: even the scan scaffolding (readablePrefix's
    // array-method calls on a hostile Proxy ARRAY) must never
    // escalate a refusal into an exception. Unscannable ⇒ the
    // sentinel, never empty, never a throw.
    return [{
      escapeId: DEPTH_REFUSAL_CHECK_ID, episodeId, cycle: 0, taskId: "", authId: "",
      state: "open" as const, resolvedBy: null, waivedBy: null, line: 0,
    }];
  } finally {
    REFUSAL_SCAN_ACTIVE = false;
  }
}

/** The over-depth authorityRecompute refusal (cycle-6 audit-B1):
 * before = a refused fold (never the trusted fold — an unrun
 * trusted fold cannot be claimed either), after = a refused fold
 * (empty state: every escape stays OPEN downstream), validity of
 * the whole scan UNKNOWN via the F-V3 channel. */
function blockedRecompute(episodeId: string, prefix: readonly EscapePrefixRecord[]): RecomputeResult {
  const refused = blockingFold();
  // Conservative after-state: every escape event of the episode is
  // reported OPEN (an unscanned prefix can never be claimed
  // consumed), built from the readable prefix WITHOUT running the
  // fold's pairing work. This refusal path is the pass's ONLY
  // touch of the carrier (cycle-8 finding 2): the scan outcome
  // travels into the refusal scan.
  const openEntries = openScanEntries(episodeId, readablePrefix(prefix));
  return {
    before: refused,
    after: {
      ...refused,
      escapes: openEntries,
      open: openEntries,
    },
    invalidRecordIds: [],
    reopened: [],
    disprovenAuthority: false,
    faultReport: null,
    unknownValidity: { faultKind: "checker-unavailable", episodeId, checkedRecordIds: [DEPTH_REFUSAL_CHECK_ID] },
  };
}

/* ===================== builders (mint doors) ========================= */

export interface EscapeEnv {
  /** the record's own id (supervisor-minted conforming ULID) */
  readonly id: string;
  readonly ts: number;
  readonly episodeId: string;
}

export interface EscapeEventFields {
  readonly cycle: number;
  readonly taskId: string;
  readonly authId: string;
  readonly paths: readonly string[];
  readonly evidenceRef: string;
}

/** The envelope+fields of a durable escape event; the builder throws
 * (never mints) on a fresh-id/field violation, then
 * {@link validateEscapeRecord} re-passes over the result. */
/** Cycle-14 terra audit (MAJOR): the four mint doors' duplicate-id
 * scan read `r.id` directly on readablePrefix's SAFE view — the
 * container is walked but the FIELD read was unguarded, so a
 * throwing `id` getter escaped as an arbitrary thrown value (the
 * builders' documented refusal is EscapeArgsError, never a raw
 * trap) and a naive guarded read would degrade an unreadable id to
 * non-collision (fail-open: freshness "proven" over an unreadable
 * id). A candidate's unreadable id is NEVER evidence of freshness:
 * it is reported as a refusal the same way a duplicate is. */
function duplicateIdSeen(records: readonly EscapePrefixRecord[], id: string): "fresh" | "duplicate" | "unreadable-id" {
  for (const r of records) {
    const rid = getField(r, "id");
    if (rid === UNREADABLE_FIELD) return "unreadable-id";
    if (rid === id) return "duplicate";
  }
  return "fresh";
}

export function buildEscapeEvent(
  env: EscapeEnv,
  fields: EscapeEventFields,
  prefix: readonly EscapePrefixRecord[],
): {
  kind: "scope-escape";
  schema: typeof ENVELOPE_SCHEMA;
  id: string;
  ts: number;
  episodeId: string;
  cycle: number;
  taskId: string;
  authId: string;
  paths: readonly string[];
  evidenceRef: string;
} {
  return mintDoorGuard("buildEscapeEvent", () => {
  // cycle-21 audit: one-touch guarded snapshots of BOTH carriers —
  // every field read exactly once (a stateful getter cannot pass a
  // check on read #1 and change the minted record on read #2), each
  // field read under getField (a trap is a refusal, never a raw
  // escape).
  const E = snapshotCarrier(env, ["id", "ts", "episodeId"]);
  const F = snapshotCarrier(fields, ["cycle", "taskId", "authId", "paths", "evidenceRef"]);
  const id = demand(E, "id", "envelope", "bad-envelope") as string;
  const ts = demand(E, "ts", "envelope", "bad-envelope") as number;
  const episodeId = demand(E, "episodeId", "envelope", "bad-envelope") as string;
  if (!isUlid(id)) throw new EscapeArgsError("bad-envelope", `id "${id}" is not a conforming ULID`);
  if (!canonicalNumber(ts)) throw new EscapeArgsError("bad-envelope", "ts must be a finite number in the canonical domain");
  if (!canonicalString(episodeId) || episodeId === "") throw new EscapeArgsError("bad-envelope", "episodeId is required (non-empty, canonical string domain)");
  const readablePrefixView = readablePrefix(prefix); // audit-4c4: never dereference a non-record entry
  // audit-4c4 container-trap: an unscannable prefix answers NOTHING
  // about id freshness — the builder refuses (throws EscapeArgsError,
  // its documented refusal path) and mints nothing on evidence it
  // could not read: fail closed, reported, never a raw trap escape.
  if (readablePrefixView.faulted) throw new EscapeArgsError("prefix-unscannable", `prefix container is unscannable (a hostile length/filter/indexed-read/iterator trap threw) — the builder refuses to mint on evidence it cannot read (audit-4c4 container-trap; docs/11 §14.12.3 posture)`);
  const dup = duplicateIdSeen(readablePrefixView.records, id);
  if (dup !== "fresh") throw new EscapeArgsError("duplicate-record-id", dup === "duplicate" ? `id "${id}" already exists in the prefix` : `a prefix record's id is unreadable (throwing getter) — freshness of "${id}" cannot be proven; the builder refuses (cycle-14 audit, docs/11 §14.12.3)`); // audit-4c4 + cycle-14
  const cycle = demand(F, "cycle", "fields", "bad-field");
  const taskId = demand(F, "taskId", "fields", "bad-field");
  const authId = demand(F, "authId", "fields", "bad-field");
  const evidenceRef = demand(F, "evidenceRef", "fields", "bad-field");
  const paths = demand(F, "paths", "fields", "bad-field");
  if (!Number.isInteger(cycle) || (cycle as number) < 0 || !canonicalNumber(cycle)) throw new EscapeArgsError("bad-field", "cycle must be a non-negative integer in the canonical domain");
  if (!canonicalString(taskId) || !canonicalString(authId) || !canonicalString(evidenceRef) || taskId === "" || authId === "" || evidenceRef === "") throw new EscapeArgsError("bad-field", "taskId/authId/evidenceRef are required non-empty strings in the canonical domain");
  // Round-15d: materialize the CHECKED elements — the minted record
  // holds these values, never the caller's live array (one-touch).
  const checkedPaths = safeIsArray(paths) ? materializeDenseStrings(paths) : null;
  if (checkedPaths === null || checkedPaths.length === 0) throw new EscapeArgsError("bad-field", "paths must be a non-empty array of non-empty canonical strings");
  const rec = {
    kind: "scope-escape" as const,
    schema: ENVELOPE_SCHEMA,
    id,
    ts,
    episodeId,
    cycle: cycle as number,
    taskId: taskId as string,
    authId: authId as string,
    paths: checkedPaths,
    evidenceRef: evidenceRef as string,
  };
  const v = validateEscapeRecord(rec);
  if (!v.ok) throw new EscapeArgsError("bad-field", v.errors.join("; "));
  return rec;
  });
}

/** The closed ACT payload of `scope-escape-resolution`
 * (schema:3719: `{escapeId, taskId, decision, authId,
 * noteDigest|null}`). */
export interface EscapeResolutionActPayload {
  readonly escapeId: string;
  readonly taskId: string;
  readonly decision: string;
  readonly authId: string;
  readonly noteDigest: string | null;
}

export interface OwnerActEnv extends EscapeEnv {
  /** "tty:<dev>" — WHERE the confirmation was collected */
  readonly channel: string;
  readonly sessionRef: string | null;
}

/**
 * Build the `scope-escape-resolution` OWNER ACT. `resolutionRecordId`
 * is the id the caller will give the resolution RECORD the act
 * authorizes (effect binding: exactly one id, records.ts:757); the
 * act is refused (throws) when the escape is unknown or already
 * consumed (mirrors `dropDispatchAuthorization`'s fail-closed
 * builder). `noteDigest` = `digestOf(note)` binding the note's
 * bytes (schema:3721).
 */
export function constructResolutionAct(
  env: OwnerActEnv,
  resolutionRecordId: string,
  fields: { readonly escapeId: string; readonly taskId: string; readonly decision: string; readonly authId: string; readonly note: string },
  prefix: readonly EscapePrefixRecord[],
): {
  kind: "owner-act";
  schema: typeof ENVELOPE_SCHEMA;
  id: string;
  ts: number;
  episodeId: string;
  op: "scope-escape-resolution";
  payload: EscapeResolutionActPayload;
  payloadDigest: string;
  channel: string;
  sessionRef: string | null;
  effectRecordIds: readonly string[];
} {
  // cycle-21 audit: guarded one-touch snapshots of both carriers.
  return mintDoorGuard("constructResolutionAct", () => {
  const E = snapshotCarrier(env, ["id", "ts", "episodeId", "channel", "sessionRef"]);
  const F = snapshotCarrier(fields, ["escapeId", "taskId", "decision", "authId", "note"]);
  const id = demand(E, "id", "envelope", "bad-envelope") as string;
  const ts = demand(E, "ts", "envelope", "bad-envelope") as number;
  const episodeId = demand(E, "episodeId", "envelope", "bad-envelope") as string;
  const channel = demand(E, "channel", "envelope", "bad-envelope") as string;
  const sessionRef = demand(E, "sessionRef", "envelope", "bad-envelope");
  // cycle-8 terra audit finding 2: ONE touch of the carrier for
  // this pass — scanned here, handed to requireFreshAct AND used
  // for every lookup below (previously the carrier was read twice:
  // once inside requireFreshAct, once here; a stateful length
  // getter that passes the first read and throws on the second
  // escaped the first door and escalated the second).
  const readable = readablePrefix(prefix); // audit-4c4: never dereference a non-record entry
  requireFreshAct(E, prefix, readable);
  // audit-4c4 container-trap: unscannable prefix ⇒ the escape's
  // openness is unknowable ⇒ mint nothing (fail closed, documented
  // throw path — never a misleading "escape-unknown" on a carrier
  // the module could not read).
  if (readable.faulted) throw new EscapeArgsError("prefix-unscannable", `prefix container is unscannable (a hostile length/filter/indexed-read/iterator trap threw) — the act builder refuses to mint on evidence it cannot read (audit-4c4 container-trap; docs/11 §14.12.3 posture)`);
  if (resolutionRecordId === "" || !isUlid(resolutionRecordId)) throw new EscapeArgsError("bad-field", "resolutionRecordId is required and must be a conforming ULID (the act's single effect; round-15c audit E-4 — a non-ULID effect id can never name a legal record)");
  const eff = readable.records.find((r) => idEqGuarded(r, resolutionRecordId, "constructResolutionAct"));
  if (eff !== undefined) {
    if (!kindEqGuarded(eff, "scope-escape-resolution", "constructResolutionAct") || raw_episode_of(eff) !== episodeId) {
      throw new EscapeArgsError("bad-field", `effect record "${resolutionRecordId}" exists but is not a scope-escape-resolution of this episode`);
    }
  }
  // audit-4c2 F7 (docs/11:11033 "consumed one-for-one per §14.10.3
  // (one act, one record)"; §14.10.3 effect binding): the claim check
  // must fire on the PREFIX, not only when the effect record is
  // already appended — an act whose effectRecordIds name a record
  // NOT YET in the prefix is a claim on that record, so a second act
  // minted for the same pending id is the double-spend the door
  // exists to refuse. HEAD checked only when `eff !== undefined`, so
  // the legitimate act-before-record flow let a caller mint TWO acts
  // for one pending record; appending both then poisoned the record
  // with a sticky F3 conflict (escape recomputed OPEN forever).
  if (readable.records.some((r) => privConsumptionActGuarded(r, "constructResolutionAct") && safeIsArray(getField(r, "effectRecordIds")) && (getField(r, "effectRecordIds") as readonly unknown[])[0] === resolutionRecordId)) {
    throw new EscapeArgsError("escape-consumed", `the resolution record "${resolutionRecordId}" already has its consuming act (one act, one record)`);
  }
  const escapeId = demand(F, "escapeId", "fields", "bad-field") as string;
  const fTaskId = demand(F, "taskId", "fields", "bad-field") as string;
  const decision = demand(F, "decision", "fields", "bad-field");
  const fAuthId = demand(F, "authId", "fields", "bad-field") as string;
  const note = demand(F, "note", "fields", "bad-field");
  if (!isEscapeDecision(decision)) throw new EscapeArgsError("bad-field", `decision "${typeof decision === "string" ? decision : String(typeof decision)}" is not in the closed enum`);
  // Round-15c audit E-3: the note is bound by digest (schema:3721) —
  // a NON-STRING note minted a dead act here (digestOf(42) pairs with
  // no string-note record; buildResolutionRecord refuses the same
  // note at ITS door). The two mint doors now agree: note is a string.
  if (!canonicalString(note)) throw new EscapeArgsError("bad-field", "note must be a string in the canonical domain (its bytes are bound by noteDigest)");
  // Convergence audit LE-1 (2026-12-09): the payload fields are
  // screened as values in their own right, not only by equality —
  // against a MALFORMED escape carrying taskId=42 the equality
  // passed and minted an illegal payload buildResolutionRecord
  // refuses. Same screen as the record door.
  if (!canonicalString(fTaskId) || fTaskId === "") throw new EscapeArgsError("bad-field", "taskId is required (non-empty canonical string, field-for-field with the escape record)");
  if (!canonicalString(fAuthId) || fAuthId === "") throw new EscapeArgsError("bad-field", "authId is required (non-empty canonical string, field-for-field with the escape record)");
  const epPrefix = readable.records.filter((r) => raw_episode_of(r) === episodeId);
  const open = openEscapeAt(epPrefix, escapeId, pairEscapeActs(epPrefix));
  if (open === null) {
    // Round-15c audit E-5: the fallback find is episode-filtered —
    // an escape of ANOTHER episode is unknown HERE, not consumed.
    const raw = epPrefix.find((r) => kindEqGuarded(r, "scope-escape", "constructResolutionAct") && idEqGuarded(r, escapeId, "constructResolutionAct"));
    throw new EscapeArgsError(raw === undefined ? "escape-unknown" : "escape-consumed", raw === undefined ? `escapeId "${escapeId}" names no scope-escape record in the prefix` : `escapeId "${escapeId}" is already consumed (one act, one record)`);
  }
  // Convergence audit LE-3: an act minted against a shape-malformed
  // escape can never consume (the fold never opens it — BLOCKING
  // fault, no verdict flip, but a dead mint). Refuse here so the
  // builder agrees with the fold's openability, not just openness.
  const openShape = validateEscapeRecord(open);
  if (!openShape.ok) throw new EscapeArgsError("escape-malformed", `escapeId "${escapeId}" names a malformed scope-escape record (${openShape.errors.join("; ")}) — no act can consume it`);
  if (fTaskId !== open.taskId) throw new EscapeArgsError("bad-field", `taskId "${String(fTaskId)}" != the escape's "${String(open.taskId)}"`);
  if (fAuthId !== open.authId) throw new EscapeArgsError("bad-field", `authId "${String(fAuthId)}" != the escape's "${String(open.authId)}"`);
  const payload: EscapeResolutionActPayload = {
    escapeId,
    taskId: fTaskId,
    decision: decision as string,
    authId: fAuthId,
    noteDigest: digestOf(note as string),
  };
  const act = {
    kind: "owner-act" as const,
    schema: ENVELOPE_SCHEMA,
    id,
    ts,
    episodeId,
    op: "scope-escape-resolution" as const,
    payload,
    payloadDigest: ownerActPayloadDigest("scope-escape-resolution", payload),
    channel,
    sessionRef: sessionRef as string | null,
    effectRecordIds: Object.freeze([resolutionRecordId]),
  };
  // Convergence NE-1s (payload arm): the WHOLE act must fit the
  // canonical cap — big taskId/authId copied from a valid escape
  // plus envelope strings can bust it while payloadDigest still
  // verifies (the fold would close CLEAN on an unencodable act).
  // Final screen on the assembled record (snapshot values only).
  if (!canonicalSizedRecord(act)) {
    throw new EscapeArgsError("bad-envelope", "act record exceeds the canonical 1 MiB total-size cap (payload + envelope budget)");
  }
  return act;
  });
}

/** The closed ACT payload of `scope-escape-waiver` (schema:3727:
 * `{escapeId}` exactly). */
export interface EscapeWaiverActPayload {
  readonly escapeId: string;
}

/**
 * Build the `scope-escape-waiver` OWNER ACT (`waiverRecordId` = the
 * id of the waiver record the act authorizes). Fail-closed like the
 * resolution builder: unknown or already-consumed escape ⇒ throw.
 */
export function constructWaiverAct(
  env: OwnerActEnv,
  waiverRecordId: string,
  escapeId: string,
  prefix: readonly EscapePrefixRecord[],
): {
  kind: "owner-act";
  schema: typeof ENVELOPE_SCHEMA;
  id: string;
  ts: number;
  episodeId: string;
  op: "scope-escape-waiver";
  payload: EscapeWaiverActPayload;
  payloadDigest: string;
  channel: string;
  sessionRef: string | null;
  effectRecordIds: readonly string[];
} {
  // cycle-21 audit: guarded one-touch snapshot of the carrier.
  return mintDoorGuard("constructWaiverAct", () => {
  const E = snapshotCarrier(env, ["id", "ts", "episodeId", "channel", "sessionRef"]);
  const id = demand(E, "id", "envelope", "bad-envelope") as string;
  const ts = demand(E, "ts", "envelope", "bad-envelope") as number;
  const episodeId = demand(E, "episodeId", "envelope", "bad-envelope") as string;
  const channel = demand(E, "channel", "envelope", "bad-envelope") as string;
  const sessionRef = demand(E, "sessionRef", "envelope", "bad-envelope");
  // cycle-8 terra audit finding 2: ONE touch of the carrier for
  // this pass — scanned here, handed to requireFreshAct AND used
  // for every lookup below (previously the carrier was read twice:
  // once inside requireFreshAct, once here; a stateful length
  // getter that passes the first read and throws on the second
  // escaped the first door and escalated the second).
  const readable = readablePrefix(prefix); // audit-4c4: never dereference a non-record entry
  requireFreshAct(E, prefix, readable);
  // audit-4c4 container-trap: unscannable prefix ⇒ the escape's
  // openness is unknowable ⇒ mint nothing (fail closed, documented
  // throw path — never a misleading "escape-unknown" on a carrier
  // the module could not read).
  if (readable.faulted) throw new EscapeArgsError("prefix-unscannable", `prefix container is unscannable (a hostile length/filter/indexed-read/iterator trap threw) — the act builder refuses to mint on evidence it cannot read (audit-4c4 container-trap; docs/11 §14.12.3 posture)`);
  if (waiverRecordId === "" || !isUlid(waiverRecordId)) throw new EscapeArgsError("bad-field", "waiverRecordId is required and must be a conforming ULID (the act's single effect; round-15c audit E-4)");
  const eff = readable.records.find((r) => idEqGuarded(r, waiverRecordId, "constructWaiverAct"));
  if (eff !== undefined) {
    if (!kindEqGuarded(eff, "scope-escape-waiver", "constructWaiverAct") || raw_episode_of(eff) !== episodeId) {
      throw new EscapeArgsError("bad-field", `effect record "${waiverRecordId}" exists but is not a scope-escape-waiver of this episode`);
    }
  }
  // audit-4c2 F7 (see constructResolutionAct): a prior act's claim
  // binds even when the effect record is not yet appended.
  if (readable.records.some((r) => privConsumptionActGuarded(r, "constructWaiverAct") && safeIsArray(getField(r, "effectRecordIds")) && (getField(r, "effectRecordIds") as readonly unknown[])[0] === waiverRecordId)) {
    throw new EscapeArgsError("escape-consumed", `the waiver record "${waiverRecordId}" already has its consuming act (one act, one record)`);
  }
  const epPrefix = readable.records.filter((r) => raw_episode_of(r) === episodeId);
  const open = openEscapeAt(epPrefix, escapeId, pairEscapeActs(epPrefix));
  if (open === null) {
    // Round-15c audit E-5: episode-filtered fallback (see
    // constructResolutionAct) — a foreign-episode escape is unknown
    // here, not consumed.
    const raw = epPrefix.find((r) => kindEqGuarded(r, "scope-escape", "constructWaiverAct") && idEqGuarded(r, escapeId, "constructWaiverAct"));
    throw new EscapeArgsError(raw === undefined ? "escape-unknown" : "escape-consumed", raw === undefined ? `escapeId "${escapeId}" names no scope-escape record in the prefix` : `escapeId "${escapeId}" is already consumed (one act, one record)`);
  }
  // Convergence audit LE-3 (waiver arm): same openability agreement
  // as constructResolutionAct — a malformed escape can never be
  // waived into consumption; refuse instead of minting a dead act.
  const openShapeW = validateEscapeRecord(open);
  if (!openShapeW.ok) throw new EscapeArgsError("escape-malformed", `escapeId "${escapeId}" names a malformed scope-escape record (${openShapeW.errors.join("; ")}) — no act can consume it`);
  const payload: EscapeWaiverActPayload = { escapeId };
  const act = {
    kind: "owner-act" as const,
    schema: ENVELOPE_SCHEMA,
    id,
    ts,
    episodeId,
    op: "scope-escape-waiver" as const,
    payload,
    payloadDigest: ownerActPayloadDigest("scope-escape-waiver", payload),
    channel,
    sessionRef: sessionRef as string | null,
    effectRecordIds: Object.freeze([waiverRecordId]),
  };
  // NE-1s (waiver arm): whole-act total-size screen, same as the
  // resolution builder (payload is tiny here; envelope already
  // screened — belt-and-suspenders on the assembled record).
  if (!canonicalSizedRecord(act)) {
    throw new EscapeArgsError("bad-envelope", "act record exceeds the canonical 1 MiB total-size cap (payload + envelope budget)");
  }
  return act;
  });
}

/** Build the `scope-escape-resolution` RECORD (no digest fields —
 * the note's bytes are bound by the ACT; this record carries the
 * note itself). Freshness-checked; the result re-passes
 * {@link validateResolution} against `prefix`. */
export function buildResolutionRecord(
  env: EscapeEnv,
  fields: { readonly escapeId: string; readonly taskId: string; readonly decision: string; readonly authId: string; readonly authority: string; readonly note: string },
  prefix: readonly EscapePrefixRecord[],
): {
  kind: "scope-escape-resolution";
  schema: typeof ENVELOPE_SCHEMA;
  id: string;
  ts: number;
  episodeId: string;
  escapeId: string;
  taskId: string;
  decision: string;
  authId: string;
  authority: string;
  note: string;
} {
  // cycle-21 audit: guarded one-touch snapshots of both carriers.
  return mintDoorGuard("buildResolutionRecord", () => {
  const E = snapshotCarrier(env, ["id", "ts", "episodeId"]);
  const F = snapshotCarrier(fields, ["escapeId", "taskId", "decision", "authId", "authority", "note"]);
  const id = demand(E, "id", "envelope", "bad-envelope") as string;
  const ts = demand(E, "ts", "envelope", "bad-envelope") as number;
  const episodeId = demand(E, "episodeId", "envelope", "bad-envelope") as string;
  if (!isUlid(id)) throw new EscapeArgsError("bad-envelope", `id "${id}" is not a conforming ULID`);
  if (!canonicalNumber(ts)) throw new EscapeArgsError("bad-envelope", "ts must be a finite number in the canonical domain");
  if (!canonicalString(episodeId) || episodeId === "") throw new EscapeArgsError("bad-envelope", "episodeId is required (non-empty, canonical string domain)");
  const readablePrefixView = readablePrefix(prefix); // audit-4c4: never dereference a non-record entry
  // audit-4c4 container-trap: an unscannable prefix answers NOTHING
  // about id freshness — the builder refuses (throws EscapeArgsError,
  // its documented refusal path) and mints nothing on evidence it
  // could not read: fail closed, reported, never a raw trap escape.
  if (readablePrefixView.faulted) throw new EscapeArgsError("prefix-unscannable", `prefix container is unscannable (a hostile length/filter/indexed-read/iterator trap threw) — the builder refuses to mint on evidence it cannot read (audit-4c4 container-trap; docs/11 §14.12.3 posture)`);
  const dup = duplicateIdSeen(readablePrefixView.records, id);
  if (dup !== "fresh") throw new EscapeArgsError("duplicate-record-id", dup === "duplicate" ? `id "${id}" already exists in the prefix` : `a prefix record's id is unreadable (throwing getter) — freshness of "${id}" cannot be proven; the builder refuses (cycle-14 audit, docs/11 §14.12.3)`); // audit-4c4 + cycle-14
  const rec = {
    kind: "scope-escape-resolution" as const,
    schema: ENVELOPE_SCHEMA,
    id,
    ts,
    episodeId,
    escapeId: demand(F, "escapeId", "fields", "bad-field") as string,
    taskId: demand(F, "taskId", "fields", "bad-field") as string,
    decision: demand(F, "decision", "fields", "bad-field") as string,
    authId: demand(F, "authId", "fields", "bad-field") as string,
    authority: demand(F, "authority", "fields", "bad-field") as string,
    note: demand(F, "note", "fields", "bad-field") as string,
  };
  // audit-4c4 container-trap: the self-validation extends the SANITIZED view (spreading the raw carrier re-fires its traps); the container-fault refusal above already covers an unscannable scan.
  const v = validateResolution(rec, [...readablePrefixView.records, rec]);
  if (!v.ok) throw new EscapeArgsError("bad-field", v.errors.join("; "));
  // Convergence audit ME-1 (2026-12-09): the record builders must
  // agree with the fold's openability like the act builders (LE-3) —
  // a resolution minted against a shape-malformed escape can never
  // consume. Shape-check the referenced escape before returning.
  const escRec = readablePrefixView.records.find((r) => kindEqGuarded(r, "scope-escape", "buildResolutionRecord") && idEqGuarded(r, rec.escapeId, "buildResolutionRecord"));
  if (escRec !== undefined) {
    const escShape = validateEscapeRecord(escRec);
    if (!escShape.ok) throw new EscapeArgsError("escape-malformed", `escapeId "${rec.escapeId}" names a malformed scope-escape record (${escShape.errors.join("; ")}) — no record can consume it`);
  }
  return rec;
  });
}

/** Build the `scope-escape-waiver` ACT RECORD (fields
 * `{escapeId, authority}` exactly — finding 5: NO taskId/authId).
 * The result re-passes {@link validateWaiver}. */
export function buildWaiverRecord(
  env: EscapeEnv,
  fields: { readonly escapeId: string; readonly authority: string },
  prefix: readonly EscapePrefixRecord[],
): {
  kind: "scope-escape-waiver";
  schema: typeof ENVELOPE_SCHEMA;
  id: string;
  ts: number;
  episodeId: string;
  escapeId: string;
  authority: string;
} {
  // cycle-21 audit: guarded one-touch snapshots of both carriers.
  return mintDoorGuard("buildWaiverRecord", () => {
  const E = snapshotCarrier(env, ["id", "ts", "episodeId"]);
  const F = snapshotCarrier(fields, ["escapeId", "authority"]);
  const id = demand(E, "id", "envelope", "bad-envelope") as string;
  const ts = demand(E, "ts", "envelope", "bad-envelope") as number;
  const episodeId = demand(E, "episodeId", "envelope", "bad-envelope") as string;
  if (!isUlid(id)) throw new EscapeArgsError("bad-envelope", `id "${id}" is not a conforming ULID`);
  if (!canonicalNumber(ts)) throw new EscapeArgsError("bad-envelope", "ts must be a finite number in the canonical domain");
  if (!canonicalString(episodeId) || episodeId === "") throw new EscapeArgsError("bad-envelope", "episodeId is required (non-empty, canonical string domain)");
  const readablePrefixView = readablePrefix(prefix); // audit-4c4: never dereference a non-record entry
  // audit-4c4 container-trap: an unscannable prefix answers NOTHING
  // about id freshness — the builder refuses (throws EscapeArgsError,
  // its documented refusal path) and mints nothing on evidence it
  // could not read: fail closed, reported, never a raw trap escape.
  if (readablePrefixView.faulted) throw new EscapeArgsError("prefix-unscannable", `prefix container is unscannable (a hostile length/filter/indexed-read/iterator trap threw) — the builder refuses to mint on evidence it cannot read (audit-4c4 container-trap; docs/11 §14.12.3 posture)`);
  const dup = duplicateIdSeen(readablePrefixView.records, id);
  if (dup !== "fresh") throw new EscapeArgsError("duplicate-record-id", dup === "duplicate" ? `id "${id}" already exists in the prefix` : `a prefix record's id is unreadable (throwing getter) — freshness of "${id}" cannot be proven; the builder refuses (cycle-14 audit, docs/11 §14.12.3)`); // audit-4c4 + cycle-14
  const rec = {
    kind: "scope-escape-waiver" as const,
    schema: ENVELOPE_SCHEMA,
    id,
    ts,
    episodeId,
    escapeId: demand(F, "escapeId", "fields", "bad-field") as string,
    authority: demand(F, "authority", "fields", "bad-field") as string,
  };
  // audit-4c4 container-trap: same sanitized self-validation as the resolution builder.
  const v = validateWaiver(rec, [...readablePrefixView.records, rec]);
  if (!v.ok) throw new EscapeArgsError("bad-field", v.errors.join("; "));
  // Convergence audit ME-1 (waiver arm): same openability agreement.
  const escRecW = readablePrefixView.records.find((r) => kindEqGuarded(r, "scope-escape", "buildWaiverRecord") && idEqGuarded(r, rec.escapeId, "buildWaiverRecord"));
  if (escRecW !== undefined) {
    const escShapeW = validateEscapeRecord(escRecW);
    if (!escShapeW.ok) throw new EscapeArgsError("escape-malformed", `escapeId "${rec.escapeId}" names a malformed scope-escape record (${escShapeW.errors.join("; ")}) — no record can consume it`);
  }
  return rec;
  });
}

function requireFreshAct(envSnap: CarrierSnap, prefix: readonly EscapePrefixRecord[], scanIn?: ContainerScan): void {
  // cycle-21 audit: the caller passes a ONE-TOUCH snapshot of the
  // envelope (see constructResolutionAct / constructWaiverAct) —
  // requireFreshAct never re-reads the live carrier.
  const id = demand(envSnap, "id", "envelope", "bad-envelope") as string;
  const ts = demand(envSnap, "ts", "envelope", "bad-envelope") as number;
  const episodeId = demand(envSnap, "episodeId", "envelope", "bad-envelope") as string;
  const channel = demand(envSnap, "channel", "envelope", "bad-envelope") as string;
  if (!isUlid(id)) throw new EscapeArgsError("bad-envelope", `act id "${id}" is not a conforming ULID`);
  if (!canonicalNumber(ts)) throw new EscapeArgsError("bad-envelope", "ts must be a finite number in the canonical domain");
  if (!canonicalString(episodeId) || episodeId === "") throw new EscapeArgsError("bad-envelope", "episodeId is required (non-empty, canonical string domain)");
  if (channel === "" || typeof channel !== "string" || !channel.startsWith("tty:")) throw new EscapeArgsError("bad-envelope", `channel "${typeof channel === "string" ? channel : String(typeof channel)}" is not a tty: confirmation channel`);
  // Round-15c audit E-4: a bare "tty:" (empty device) passed the
  // prefix screen above while the record door
  // (isOwnerAuthorityShape) requires a non-empty device — the act
  // could never pair. Same shape door, both builders.
  if (!isOwnerAuthorityShape(channel)) throw new EscapeArgsError("bad-envelope", "channel is not a conforming owner-authority shape (tty:<device> with a non-empty device)");
  // Round-15c audit E-4: sessionRef is `string | null` on the wire
  // (records.ts) — a number minted as-is. Screened here so both act
  // builders share the refusal.
  const sessionRef = demand(envSnap, "sessionRef", "envelope", "bad-envelope");
  if (sessionRef !== null && !canonicalString(sessionRef)) throw new EscapeArgsError("bad-envelope", "sessionRef must be a canonical string or null");
  // Convergence audit ME-3: the act is a ledger record too — an
  // oversize sessionRef/channel mints an act whose whole-record
  // canonical size exceeds the cap (digestOf throws; payloadDigest
  // still verifies, the fold still consumes — but the act cannot
  // be ledger-encoded). Screen the envelope strings' byte sizes
  // against a reserve for the rest of the act (ids, payload,
  // digests) — snapshot values only, never a carrier re-read.
  const envelopeStringBytes = (v: unknown): number => {
    if (typeof v !== "string") return 0;
    try { return Buffer.byteLength(JSON.stringify(v), "utf8"); }
    catch { return v.length + 2; }
  };
  if (envelopeStringBytes(sessionRef) > 512 * 1024) {
    throw new EscapeArgsError("bad-envelope", "sessionRef exceeds the canonical 1 MiB total-size cap (act envelope budget)");
  }
  if (envelopeStringBytes(channel) > 512 * 1024) {
    throw new EscapeArgsError("bad-envelope", "channel exceeds the canonical 1 MiB total-size cap (act envelope budget)");
  }
  // Convergence confirmation NE-1 (escapes b1 probe): the SUM —
  // episodeId + channel + sessionRef each pass their own screens
  // but together bust the 1 MiB whole-record cap (minted act whose
  // digest throws). Screen the envelope total against the cap
  // minus a reserve for ids/payload/digests.
  {
    const total = envelopeStringBytes(episodeId) + envelopeStringBytes(channel) + envelopeStringBytes(sessionRef);
    if (total > 512 * 1024) {
      throw new EscapeArgsError("bad-envelope", "act envelope exceeds the canonical 1 MiB total-size cap (combined episodeId/channel/sessionRef budget)");
    }
  }
  // cycle-8 terra audit finding 2: the act builder hands in the
  // pass's scan so the carrier is touched ONCE (the envelope checks
  // above never touch the carrier).
  const readablePrefixView = scanIn ?? readablePrefix(prefix); // audit-4c4: never dereference a non-record entry
  // audit-4c4 container-trap: unscannable prefix ⇒ id freshness is
  // unknowable ⇒ the act builder refuses (documented throw path),
  // mints nothing, and the trap never escapes raw (fail closed).
  if (readablePrefixView.faulted) throw new EscapeArgsError("prefix-unscannable", `prefix container is unscannable (a hostile length/filter/indexed-read/iterator trap threw) — the act builder refuses to mint on evidence it cannot read (audit-4c4 container-trap; docs/11 §14.12.3 posture)`);
  const dup = duplicateIdSeen(readablePrefixView.records, id);
  if (dup !== "fresh") throw new EscapeArgsError("duplicate-record-id", dup === "duplicate" ? `act id "${id}" already exists in the prefix` : `a prefix record's id is unreadable (throwing getter) — freshness of act id "${id}" cannot be proven; the act builder refuses (cycle-14 audit, docs/11 §14.12.3)`); // audit-4c4 + cycle-14
}
