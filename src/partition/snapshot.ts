/* BELT NOTICE (docs/22 PTA-1, owner decision 2026-11-30, cycle-22
 * round-6): every carrier fence, single-read capture, and typed trap
 * conversion in this module (marked "cycle-22 fence"/"fence" below) is
 * BELT — defense-in-depth retained from rounds 2–6, NOT binding
 * posture. Under PTA-1 the island receives parsed-plain carriers only;
 * a conforming caller delivers no throwing getter/Proxy trap. Inline
 * comments citing "docs/11 §14.12.3 posture" are citation-corrected
 * hereby: §14.12.3 governs the canonical value domain and the
 * fail-closed verdict doctrine for record SHAPES and history integrity
 * — it contains no hostile-input mandate. Binding posture for carrier
 * trust is docs/22 (first paragraphs + PTA-1). DO NOT EXTEND the
 * hostile-carrier machinery without an owner decision; malformed-data
 * refusals (wrong type, sparse, non-string, beyond-derived-length)
 * are separate contract behavior and are NOT belt. */

/**
 * G5 step 3 (second half) — GR-j: the `partition` wave-start snapshot
 * record (docs/11-orchestrator-schema.md §14.14.5, wired per
 * docs/audits/g5-implementation-mapping.md row j + cycle-1 findings
 * C1-F1/C2-F2).
 *
 * Deliverables (mapping row j):
 *
 * 1. THE RECORD. The wire shape is `PartitionRecord` (records.ts —
 *    envelope + `cycle` + `computedOverRecordId` + `baseCommit` +
 *    `groups[{ members, scope }]`). This module builds, validates, and
 *    re-derives it. `partitionDigest` is NOT a field of the record —
 *    it is the digest OF the record (mapping line 249: the boundary's
 *    `partitionSnapshotId` and the verdict's `partitionDigest` are
 *    "two records, two fields, not interchangeable"), computed over
 *    the record's canonical serialization via `canon.ts`
 *    ({@link partitionDigestOf}). Consumers (the boundary record, the
 *    convergence-verdict) carry THAT digest; nothing about it lives
 *    inside the snapshot.
 *
 * 2. ATOMIC COMPUTE-AND-APPEND (C1-F1 / C2-F2). {@link appendWaveStart}
 *    takes an `S5LogLike` — the injection seam onto `S5Log.appendUnit`
 *    (s5log.ts:1745), whose make-callback receives the LOCKED prefix:
 *    membership is computed INSIDE the same S5 critical section as the
 *    append, from the prefix the lock guarantees. The prohibited
 *    pattern (read, unlock, compute, append) cannot be expressed
 *    through this API: the caller never sees an unlocked prefix. A
 *    throw inside the make-callback (e.g. an empty log ⇒ no anchor)
 *    appends NOTHING — validate-style failure semantics.
 *
 * 3. MEMBERSHIP = DURABLE FILING, NOT RECEIPT (§14.14.5 v6 c4-M13).
 *    The open set is built from `audit-finding` RECORDS in the prefix;
 *    receipt kinds (`submission-receipt`, `submission-deferral`) are
 *    never inputs — a receipt whose finding is unfiled is pending, and
 *    the quiesce rule means no boundary commits with pending receipts.
 *    "Open" means: filed in the prefix, `route:"code-fix"`, and not
 *    closed by an `audit-finding-update` in the prefix (all five
 *    `UPDATE_TO_CLOSED_SET` closures; current state derivable by log
 *    order — `AuditFindingUpdate` carries no `from`). A hold is NOT a
 *    closure and never removes a member from an admitted wave
 *    (dispatch-time revalidation drops held members; that is GR-d,
 *    `authorize.ts`, and the snapshot is never rewritten).
 *
 * 4. THE FENCE IS POSITIONAL (v5, c3-B3). §14.14.5's eligibility
 *    fence is the append position itself: `computedOverRecordId` names
 *    the LAST LOG LINE INCLUDED, membership is over exactly the prefix
 *    through that line, and a finding filed after it joins the NEXT
 *    wave (the two-cycle-budget counterexample is closed by
 *    construction: wave-start-2's append position is after every
 *    cycle-1 auditor filing). There is no `windowOf` field on the
 *    partition record — the schema's `windowOf` lives on the
 *    intake/deferral side (§14.12.4) — and a "windowOf" copy here
 *    would be a second fence to drift. {@link prefixUpTo} is the
 *    fence, mechanically: slice through the anchor, ignore everything
 *    after (gr-j-recompute-over-computedOverRecordId-only).
 *
 * 5. SAFETY PRECEDENCE (v6): deferral moves WORK, never obligations —
 *    `submission-deferral` records are not consulted by membership; a
 *    durably filed finding is a member of the wave whose append
 *    position follows its filing regardless of any deferral of its
 *    submission. Submission-level deferral eligibility (an UNFILED
 *    next-window submission) is unreachable here by construction:
 *    unfiled was never a member (rule 3).
 *
 * 6. REPLAY DETERMINISM (GR-j.5): {@link recomputeForReplay} re-derives
 *    the snapshot from the log prefix ending at `computedOverRecordId`
 *    and compares the canonical digest — the recorded groups must
 *    re-derive exactly (grouping is `groups.ts#buildGroups`, pure and
 *    order-deterministic; the anchor pins the input; ids/ts are taken
 *    FROM the record, never re-minted). The cache sentence of §14.14.5
 *    ("cached for speed; the cache is never an input") is an
 *    implementation posture: this module IS the recompute; callers
 *    that cache must key the cache on (episodeId, computedOverRecordId)
 *    and treat a miss as the normal path, never the exception.
 *
 * Contract-island posture (G1 precedent): pure over a plain record
 * view ({@link PrefixRecord}); the ONLY side-effecting export is
 * `appendWaveStart`, and even it reaches the log through the injected
 * `S5LogLike` seam, not through fs.
 */
import { CanonError, canonicalValue, canonicalValueToken, digestOf, safeIsArray, safeIsInstance, isPlainObjectCarrier, describeThrownValue } from "./canon.js";
import { areDenseCanonicalStrings as denseCanonicalStrings, isCanonicalSized as canonicalTokenOk } from "./screen.js";
import { buildGroups, type GroupableFinding } from "./groups.js";
import { validateScopeRef, validateScopeRefs } from "./scope.js";
import {
  ENVELOPE_SCHEMA,
  ROUTE_CLOSED_SET,
  UPDATE_TO_CLOSED_SET,
  type AffectedNorm,
  type PartitionRecord,
  type Route,
} from "../findings/records.js";
import type { UnitResult } from "../findings/s5log.js";

/* ===================== the plain record view ======================= */

/**
 * The minimal record view membership reads — structurally satisfied by
 * the wire records (`AuditFinding`, `AuditFindingUpdate`, …) mixed in
 * one log; unknown kinds are seen only as `{kind}` pass-throughs. Tests
 * hand plain objects. Array ORDER is S5 append order (the log's truth;
 * `ts` is advisory and never consulted for membership).
 */
export interface PrefixRecord {
  kind: string;
  id: string;
  ts: number;
  /* audit-finding fields (narrowed; absent on other kinds) */
  schema?: string;
  episodeId?: string;
  route?: string;
  scopeRefs?: readonly string[];
  affectedNorm?: AffectedNorm | null;
  /* audit-finding-update fields */
  findingId?: string;
  to?: string;
}

/** True for the five named closures (§14.10.2) — the ONLY way a filed
 *  finding stops being open, so the ONLY reason a prefix finding is
 *  not a member. */
export function isClosedUpdateTo(to: unknown): to is string {
  return typeof to === "string" && (UPDATE_TO_CLOSED_SET as readonly string[]).includes(to);
}

/**
 * The eligibility fence, mechanically (§14.14.5 v5): the prefix
 * THROUGH the record named `computedOverRecordId` — records after it
 * belong to the next wave and are invisible to this snapshot
 * (gr-j-recompute-over-computedOverRecordId-only). The anchor is the
 * FIRST occurrence of the id (ids are unique in a log; a second copy
 * is a transport redelivery the S5 layer already refused).
 */
export function prefixUpTo(
  log: readonly PrefixRecord[],
  computedOverRecordId: string,
): { ok: true; prefix: readonly PrefixRecord[] } | { ok: false; reason: "anchor-not-found" } {
  // cycle-22 fence: a log entry is a caller carrier — the `r.id` read
  // runs traps. cycle-22 terra audit F1: an entry whose id throws can
  // NEVER BE EXCLUDED as a non-match — it may itself be the anchor —
  // so a trap ABORTS the scan and the whole fence is refused
  // (anchor-not-found: an anchor the log cannot prove is no anchor),
  // fail closed, never a crash, never a silent poisoning of the
  // prefix (docs/11 §14.12.3 posture).
  // cycle-22 terra round-3 F2: the OLD two-pass form (scan for the
  // anchor, then RE-READ log[0..idx] to build the prefix) let a
  // STATEFUL Proxy answer the second reads differently — the fence
  // proved the anchor on pass one and shipped a prefix assembled on
  // pass two (an element could mutate between reads). Single pass:
  // every element of the carrier is read AT MOST ONCE, collected as
  // the scan goes, and the prefix IS what was observed. A hole now
  // refuses immediately (matching the old composed behavior: a hole
  // at or before the anchor always failed the prefix build anyway).
  let idx = -1;
  const own: PrefixRecord[] = [];
  try {
    for (let i = 0; i < log.length; i++) {
      const r = log[i];
      if (r === undefined || r === null) {
        // a hole (sparse array / length overstatement) can never
        // belong to a re-derivable prefix: refuse fail closed.
        return { ok: false, reason: "anchor-not-found" };
      }
      let id: unknown;
      try {
        id = r.id;
      } catch {
        return { ok: false, reason: "anchor-not-found" };
      }
      own.push(r);
      if (id === computedOverRecordId) { idx = i; break; }
    }
  } catch {
    return { ok: false, reason: "anchor-not-found" };
  }
  if (idx === -1) return { ok: false, reason: "anchor-not-found" };
  // `own` already holds exactly log[0..idx] as observed ONCE. No
  // second read of the carrier is performed — nothing left to race.
  try {
    return { ok: true, prefix: own };
  } catch {
    return { ok: false, reason: "anchor-not-found" };
  }
}

/**
 * G5P-R1 fix (audit round-2 F2/F3): duplicate ids are an INTEGRITY
 * fault, not a redelivery to collapse. The prefix reader keeps the
 * FIRST occurrence when indexing by id while positional checks walk
 * physical lines — a duplicated id therefore lets a stale fence pass
 * (F2) and splits membership (first filing) from grouping (last
 * filing, F3). Construction and replay screen the log with this
 * helper BEFORE any id-indexed derivation and refuse on a duplicate;
 * the byte-identical transport redelivery case never reaches them
 * (S5Log.appendUnit refiles identical bytes without writing a second
 * copy), so anything reaching here with a duplicate is malformed.
 */
export function findDuplicateRecordId(log: readonly PrefixRecord[]): string | null {
  const seen = new Set<string>();
  // cycle-22 terra audit F5: the TRAVERSAL itself (iterator lookup,
  // length, indexed reads) runs caller traps — an unreadable log is
  // refused with the same sentinel as an unreadable id: fail closed.
  try {
    for (const r of log) {
      // cycle-22 fence: caller carriers — an unreadable id can prove
      // nothing either way (it may be a duplicate!), so the log is
      // REFUSED with a sentinel duplicate rather than skipped: fail
      // closed, never a crash (docs/11 §14.12.3 posture).
      let id: unknown;
      try {
        id = r.id;
      } catch {
        return UNREADABLE_ID_SENTINEL;
      }
      if (typeof id !== "string") continue;
      if (seen.has(id)) return id;
      seen.add(id);
    }
  } catch {
    return UNREADABLE_ID_SENTINEL;
  }
  return null;
}

// Sentinel distinct from every ULID-shaped id (spaces never occur in
// ids); surfaced verbatim in the callers' duplicate-integrity refusal.
const UNREADABLE_ID_SENTINEL = " unreadable-record-id";

/** Raised when there is no last line to anchor to (an empty prefix) or
 *  the named anchor does not exist — nothing is appended on this path. */
export class WaveStartAnchorError extends Error {
  constructor(reason: string) {
    super(`wave-start partition refused: ${reason} — nothing appended`);
    this.name = "WaveStartAnchorError";
  }
}

/* ===================== membership (GR-j core) ====================== */

/** Why a filed finding is not a member. `route-not-code-fix` and the
 *  closures are routine data; the `invalid-*` reasons are wire-shape
 *  violations that are NOT silent exclusions — they surface on
 *  {@link Membership.malformed} and refuse the whole snapshot
 *  (audit cycle-1 F5). A malformed `scopeRefs` must never be coerced
 *  to unscoped — that would widen the group's authorization through
 *  a typo. */
export type MemberExclusionReason =
  | "route-not-code-fix"
  | "closed"
  | "invalid-scope-refs"
  | "invalid-affected-norm"
  | "unknown-update-to"
  | "ghost-finding-id";

/** §14.14.1 shape check the intake screen ran: a non-empty array of
 *  strings (an EMPTY array is legal and means unscoped — the §14.14.3
 *  wildcard — but a missing/non-array field is malformed). Audit
 *  cycle-1 F5: a malformed finding is NOT a silent exclusion — see
 *  {@link Membership.malformed}. */
function isValidScopeRefs(v: unknown): v is readonly string[] {
  return safeIsArray(v) && v.every((e) => typeof e === "string");
}

export interface Membership {
  /** eligible finding ids, INTAKE order = filing order in the prefix
   *  (the within-group serial order input; groups.ts preserves it) */
  readonly memberIds: readonly string[];
  /** cycle-22 terra round-7 F1: the SCREENED grouping inputs of each
   *  member, captured in the same single snapshot pass that validated
   *  them. buildPartitionRecord groups from THESE, never from a second
   *  read of the live carrier (a getter that validates narrow and
   *  groups as `[]` would widen to the wildcard). */
  readonly memberInputs: readonly GroupableFinding[];
  /** filed findings that did not make the set, in filing order —
   *  ROUTINE, data-only exclusions (non-code-fix routes, closures) */
  readonly excluded: readonly { id: string; reason: "route-not-code-fix" | "closed" }[];
  /** F5 fix (widened by G5P-R3-F3): open `code-fix` filings whose
   *  wire shape is malformed, and wire-fault `audit-finding-update`
   *  records (`unknown-update-to`, `ghost-finding-id`).
   *  Intake is the shape gate; a malformed record that stands in the
   *  durable log is an INTEGRITY failure — silently dropping it would
   *  delete an obligation from the wave. Consumers (buildPartitionRecord,
   *  recomputeForReplay) refuse the whole snapshot on a non-empty list. */
  readonly malformed: readonly { id: string; reason: "invalid-scope-refs" | "invalid-affected-norm" | "unknown-update-to" | "ghost-finding-id" | "invalid-route" | "invalid-finding-id" | "unreadable-carrier" }[];
}

/** The captured state of one affectedNorm read. `invalid` records the
 *  refusal DECISION so no later pass ever touches the carrier again;
 *  `value` is a fresh plain copy of the fields as CAPTURED. */
type NormSnap = { state: "valid"; value: { doc: string; anchor: string } | null } | { state: "invalid" };

/**
 * affectedNorm: each field read AT MOST ONCE, and only while it can
 * still change the verdict (an invalid doc never reads anchor), decided
 * on the captured values. Symlink-audit companion fix (2026-12, carrier TOCTOU
 * class): the previous form validated through isValidAffectedNorm
 * (one read of doc/anchor) and then RE-READ the live carrier to
 * build the copy — a stateful getter returned the validated value to
 * the check and a different value to the copy — and on the invalid
 * path stored the RAW carrier so membershipFromSnapshot re-tested
 * (and re-read getters of) a value the screen had already refused.
 * Now: one capture per field; validation consumes the locals; the
 * snapshot contains no live reference to the carrier on ANY path.
 * A THROWING getter propagates exactly as before (into
 * computeMembership's trap handler → unreadable-carrier fault) —
 * the trap contract is unchanged, only the double read is gone.
 */
function readNormOnce(v: unknown): NormSnap {
  // undefined normalizes to null here exactly as the old consumer
  // expression `(s.affectedNorm ?? null)` did — one normalization,
  // at capture time.
  if (v === null || v === undefined) return { state: "valid", value: null };
  if (!isPlainObjectCarrier(v)) return { state: "invalid" };
  const o = v as { doc: unknown; anchor: unknown };
  // SHORT-CIRCUIT PIN (audit F2, 2026-12): a shape check must never
  // touch a field it no longer needs. Reading anchor AFTER doc already
  // failed the check turned a clean per-record refusal
  // (invalid-affected-norm) into a whole-scan trap (unreadable-carrier,
  // NO members) when the refused carrier carried a hostile anchor
  // getter — the old eager two-read. Contract: each field is read AT
  // MOST once, and only when its value can still change the verdict;
  // an invalid doc refuses without ever consulting anchor.
  const doc = o.doc; // THE read. Validation and the copy below use
  if (typeof doc !== "string") return { state: "invalid" }; // anchor untouched
  const anchor = o.anchor; // these locals — the carrier is never touched again.
  if (typeof anchor !== "string") return { state: "invalid" };
  return { state: "valid", value: { doc, anchor } };
}

/**
 * The open `code-fix` set over a prefix, from FILED records only
 * (gr-j-membership-is-filing-not-receipt — this function has no
 * receipt-shaped input at all; a receipted-but-unfiled submission is
 * absent by construction). Duplicate filings of one id collapse to
 * their first filing position (transport redelivery posture).
 */
export function computeMembership(prefix: readonly PrefixRecord[]): Membership {
  // cycle-22 terra round-7 F2: a mid-scan trap must DISCARD NOTHING.
  // The accumulator is the caller's; every fault found before a trap
  // stays in it, and the trap adds its own "unreadable-carrier" marker
  // (never a synthetic invalid-finding-id). Membership is only
  // trustworthy when the snapshot pass completed, so a trapped scan
  // reports the partial faults and NO members.
  const faults: MalformedFault[] = [];
  let snapped: Snap[];
  try {
    snapped = snapshotPrefix(prefix, faults);
  } catch {
    faults.push({ id: "", reason: "unreadable-carrier" });
    return { memberIds: [], excluded: [], malformed: faults, memberInputs: [] };
  }
  try {
    return membershipFromSnapshot(snapped, faults);
  } catch {
    faults.push({ id: "", reason: "unreadable-carrier" });
    return { memberIds: [], excluded: [], malformed: faults, memberInputs: [] };
  }
}

type MalformedFault = { id: string; reason: "invalid-scope-refs" | "invalid-affected-norm" | "unknown-update-to" | "ghost-finding-id" | "invalid-route" | "invalid-finding-id" | "unreadable-carrier" };

interface Snap {
  kind: unknown;
  id: unknown;
  findingId: unknown;
  to: unknown;
  route: unknown;
  scopeRefs: unknown;
  affectedNorm: NormSnap | undefined;
}

/* One log-order read of every carrier field, each at most once. Pure
 * reads: no decision is made here, so a trap cannot leave a decision
 * half-applied. */
function snapshotPrefix(prefix: readonly PrefixRecord[], faults: MalformedFault[]): Snap[] {
  // F2: the update-fault decision needs only the filing ids seen so
  // far (log order), so it is made AS the snapshot advances. A fault
  // recorded here is already in `faults` before any later record is
  // read — a trap on a later carrier cannot erase it.
  const snap: Snap[] = [];
  const filedSoFar = new Set<string>();
  for (const r of prefix) {
    const kind = r.kind;
    if (kind === "audit-finding") {
      const id = r.id;
      snap.push({ kind, id, findingId: undefined, to: undefined, route: r.route, scopeRefs: r.scopeRefs, affectedNorm: readNormOnce(r.affectedNorm) });
      if (typeof id === "string" && id !== "") filedSoFar.add(id); // G5P-R11-2
    } else if (kind === "audit-finding-update") {
      const id = r.id;
      const findingId = r.findingId;
      const to = r.to;
      snap.push({ kind, id, findingId, to, route: undefined, scopeRefs: undefined, affectedNorm: undefined });
      const ghost = !(typeof findingId === "string" && filedSoFar.has(findingId));
      const badTo = !isClosedUpdateTo(to);
      if (ghost || badTo) {
        // Round-15c audit C-4: reported per RECORD, never deduped by
        // update id — two distinct malformed updates sharing one id
        // each report their own fault ("reported never silent" is
        // per-record; the duplicate id itself refuses separately via
        // findDuplicateRecordId in build/replay).
        faults.push({ id: typeof id === "string" ? id : String(id), reason: ghost ? "ghost-finding-id" : "unknown-update-to" });
      }
    } else {
      snap.push({ kind, id: undefined, findingId: undefined, to: undefined, route: undefined, scopeRefs: undefined, affectedNorm: undefined });
    }
  }
  return snap;
}

function membershipFromSnapshot(snap: readonly Snap[], malformed: MalformedFault[]): Membership {
  // Closures: an update applies only when its target was filed EARLIER
  // (G5P-R7-1) and its `to` is a closed value. Faults were already
  // recorded by snapshotPrefix in the same log order.
  const closed = new Set<string>();
  const filedIds = new Set<string>();
  for (const s of snap) {
    if (s.kind === "audit-finding") {
      const fid = s.id;
      if (typeof fid === "string" && fid !== "") filedIds.add(fid);
      continue;
    }
    if (s.kind !== "audit-finding-update") continue;
    const fup = s.findingId;
    const ghost = !(typeof fup === "string" && filedIds.has(fup));
    const badTo = !isClosedUpdateTo(s.to);
    if (!ghost && !badTo) closed.add(fup as string);
  }

  // Pass 2: membership, decided from the same snapshot.
  const memberIds: string[] = [];
  const memberInputs: GroupableFinding[] = [];
  const excluded: { id: string; reason: "route-not-code-fix" | "closed" }[] = [];
  const seen = new Set<string>();
  for (const s of snap) {
    if (s.kind !== "audit-finding") continue;
    const fid = s.id;
    if (typeof fid !== "string" || fid === "") {
      malformed.push({ id: typeof fid === "string" ? fid : String(fid), reason: "invalid-finding-id" });
      continue;
    }
    if (seen.has(fid)) continue; // redelivery: first filing position wins
    seen.add(fid);
    const froute = s.route;
    if (froute !== "code-fix") {
      if (ROUTE_CLOSED_SET.includes(froute as Route)) {
        excluded.push({ id: fid, reason: "route-not-code-fix" });
        continue;
      }
      malformed.push({ id: fid, reason: "invalid-route" });
      continue;
    }
    if (closed.has(fid)) {
      excluded.push({ id: fid, reason: "closed" });
      continue;
    }
    const vr = validateScopeRefs(s.scopeRefs);
    if (vr.ok === false) {
      malformed.push({ id: fid, reason: "invalid-scope-refs" });
      continue;
    }
    // The affectedNorm DECISION and its VALUE come from the single
    // capture in snapshotPrefix — no carrier is re-read here (audit
    // 2026-12: the old form re-ran isValidAffectedNorm on whatever the
    // snapshot stored, which for the invalid path was the LIVE carrier,
    // letting a getter change answers between validation passes).
    const norm = s.affectedNorm;
    if (norm === undefined || norm.state === "invalid") {
      malformed.push({ id: fid, reason: "invalid-affected-norm" });
      continue;
    }
    // F1: the grouping input is the SCREENED value, copied once here.
    memberIds.push(fid);
    memberInputs.push({
      id: fid,
      scopeRefs: [...vr.refs],
      affectedNorm: norm.value,
    });
  }
  return { memberIds, excluded, malformed, memberInputs };
}

/* ===================== record construction ========================= */

/** Envelope + wave facts the caller supplies at wave-start (the S5
 *  writer mints `id` in production — `intake.ts#mintUlid`; plain ids
 *  are test-only per records.ts envelope contract). */
export interface WaveStartArgs {
  episodeId: string;
  cycle: number;
  /** the cycle's declared base (§14.14.4 — recorded here, VERIFIED at
   *  the gate; never assumed by this module) */
  baseCommit: string;
  id: string;
  ts: number;
  taskId?: string | null;
}

/** Refusal raised by {@link buildPartitionRecord} for bad args/anchor —
 *  distinct from membership exclusions, which are data, not throws. */
export class WaveStartArgsError extends Error {
  constructor(reason: string) {
    super(`wave-start partition refused: ${reason}`);
    this.name = "WaveStartArgsError";
  }
}

function checkArgs(args: WaveStartArgs): void {
  // Round-15d solo audit: the string args are screened against the
  // canonical domain like ts — a lone-surrogate episodeId/id/
  // baseCommit minted a record partitionDigestOf could not digest
  // (the C-1 class, builder side).
  if (typeof args.episodeId !== "string" || args.episodeId === "" || !canonicalTokenOk(args.episodeId)) throw new WaveStartArgsError("episodeId must be a non-empty string in the canonical domain");
  // FE-1 (finite confirmation): cycle joins ts under the canonical
  // number screen — 2^53/1e21 are integer-valued doubles that
  // minted undigestible records (validator already refused them).
  if (!Number.isInteger(args.cycle) || args.cycle < 0 || !canonicalTokenOk(args.cycle)) throw new WaveStartArgsError(`cycle must be a non-negative integer in the canonical domain (got ${String(args.cycle)})`);
  if (typeof args.baseCommit !== "string" || args.baseCommit === "" || !canonicalTokenOk(args.baseCommit)) throw new WaveStartArgsError("baseCommit must be a non-empty string in the canonical domain");
  if (typeof args.id !== "string" || args.id === "" || !canonicalTokenOk(args.id)) throw new WaveStartArgsError("id must be a non-empty string in the canonical domain");
  // G5P-R0 (pre-cycle audit F1) fix (audit cycle-1): a finite ts can still be unrepresentable
  // in `tre-canonical-json/1` (1e-7 / 1e+21 stringify with an
  // exponent; more than 6 fractional digits overflows the money
  // domain). Those values used to pass every pre-append check, get
  // DURABLY APPENDED, then blow up the digest computation — the
  // caller saw an exception after the partition stood in the log.
  // The ts is screened against the contract's numeric closed form
  // BEFORE any append, so every digest-computable value passes.
  // G5P-R3-F1 fix (audit round-3 F1): the old finite-check + regex
  // pair screened the ts only by SHAPE — integers ≥ 2^53 stringify
  // with literal digits (e.g. 2**53 → "9007199254740992"), passed
  // both screens, and escaped appendWaveStart as a raw CanonError
  // number-range at the digest (the s5log pre-mutation digest check
  // held atomicity, but the module's named-error contract — only
  // WaveStartArgsError/WaveStartAnchorError escape — was broken).
  // The ts is now screened with the canonizer itself
  // (canon.ts#canonicalValueToken: form, precision, and the exact
  // scaled ±(2^53−1) domain in ONE place); any CanonError becomes
  // the contractual WaveStartArgsError before any append. NaN and
  // ±Infinity fail the screen too, so the old finite check is fully
  // subsumed — as is the closed-form regex.
  try {
    canonicalValueToken(args.ts);
  } catch (e) {
    throw new WaveStartArgsError(
      `ts ${String(args.ts)} is outside the canonical numeric domain (${
        safeIsInstance(e, CanonError) ? `${(e as CanonError).code}: ${(e as CanonError).message}` : describeThrownValue(e)
      })`,
    );
  }
  // G5P-R5-2 fix (audit round-6 F2): the wire envelope fixes
  // `taskId?: string | null` (records.ts), but nothing screened it — a
  // probe with `taskId: 123` was acked, appended, and replayed `ok`
  // (closedWireShapeErrors lists the field, so the shape screen passes
  // any type). Screened BEFORE any append, like every other envelope
  // arg: a present taskId must be a string or null.
  if (args.taskId !== undefined && args.taskId !== null && typeof args.taskId !== "string") {
    throw new WaveStartArgsError(`taskId must be a string or null (got ${typeof args.taskId})`);
  }
  // Round-15e: a surrogate taskId minted a record the validator
  // itself refuses — builder and door now agree.
  if (typeof args.taskId === "string" && !canonicalTokenOk(args.taskId)) {
    throw new WaveStartArgsError("taskId is outside the canonical string domain (lone surrogate)");
  }
}

/**
 * Build the wave-start `partition` record over `log` with the fence at
 * `computedOverRecordId`: slice through the anchor, take the open
 * `code-fix` set, group via `groups.ts#buildGroups` (the ONE grouping
 * implementation — GR-b/c; the unscoped group records `["*"]` there),
 * and assemble the EXACT wire shape (no extra fields: consumers digest
 * the record, so a stray field is a digest fork).
 *
 * Throws {@link WaveStartAnchorError} when the anchor is absent and
 * {@link WaveStartArgsError} for bad envelope args; membership
 * exclusions are reported on the record's ABSENT members (data), never
 * as throws.
 */
export function buildPartitionRecord(
  args: WaveStartArgs,
  log: readonly PrefixRecord[],
  computedOverRecordId: string,
): { record: PartitionRecord; membership: Membership } {
  // cycle-22 fence: this door's documented throws are TYPED
  // (WaveStartAnchorError/WaveStartArgsError) — a raw TypeError from
  // a caller carrier's trap (a stateful getter that passes screening
  // then throws on a derivation re-read) must be converted to the
  // typed refusal, never escape raw (docs/11 §14.12.3 posture).
  try {
    return buildPartitionRecordInner(args, log, computedOverRecordId);
  } catch (e) {
    // cycle-22 terra audit F2: the TESTED value is attacker-chosen —
    // `e instanceof X` on a revoked proxy THROWS inside the catch.
    // safeIsInstance answers false on an undecidable carrier, which
    // then takes the wrapped-refusal branch (fail closed).
    if (safeIsInstance(e, WaveStartAnchorError) || safeIsInstance(e, WaveStartArgsError)) throw e;
    throw new WaveStartArgsError(`integrity: the log carries an unreadable record (a field read threw mid-derivation, cycle-22) — wave-start refused fail closed`);
  }
}

function buildPartitionRecordInner(
  args: WaveStartArgs,
  log: readonly PrefixRecord[],
  computedOverRecordId: string,
): { record: PartitionRecord; membership: Membership } {
  checkArgs(args);
  // G5P-R3-F2 fix (audit round-3 F2): a partition id that collides
  // with ANY id in the anchored prefix (not just another partition)
  // used to build cleanly, then poison every downstream dup screen
  // (findDuplicateRecordId refuses on ANY duplicate id), permanently
  // bricking the episode's wave path. Refuse at construction — the
  // retry path below matches kind==="partition" only, so the guard
  // belongs here, before any derivation.
  // cycle-22 fence: an unreadable id in the log can never DISPROVE
  // the collision, so a trap-throwing carrier is refused fail closed
  // as if it collided (typed refusal, never a raw TypeError).
  let collides = false;
  try {
    collides = log.some((r) => r.id === args.id);
  } catch {
    throw new WaveStartArgsError("integrity: the log carries an unreadable record (a field read threw) — a log the caller cannot prove collision-free is refused fail closed (cycle-22)");
  }
  if (collides) {
    throw new WaveStartArgsError(`integrity: record id "${args.id}" already stands in the log — a partition id is never reused (not even across kinds)`);
  }
  // G5P-R1-2 fix (audit round-2 F2): duplicate ids are an integrity
  // fault screened BEFORE any id-indexed derivation (see
  // findDuplicateRecordId); construction refuses, nothing appended.
  const dup = findDuplicateRecordId(log);
  if (dup !== null) {
    throw new WaveStartArgsError(`integrity: duplicate record id "${dup}" in the log — ids are unique; a second copy is a wire fault, not a redelivery`);
  }
  const fenced = prefixUpTo(log, computedOverRecordId);
  if (fenced.ok === false) {
    throw new WaveStartAnchorError(`computedOverRecordId "${computedOverRecordId}" names no record in the log`);
  }
  const membership = computeMembership(fenced.prefix);
  // G5P-R0 (pre-cycle audit F5) fix (audit cycle-1): a malformed open code-fix filing in the
  // anchored prefix is an integrity failure — refuse the snapshot
  // rather than silently dropping an obligation out of the wave.
  // (Routine exclusions — routes, closures — remain data.)
  if (membership.malformed.length > 0) {
    const list = membership.malformed.map((m) => `"${m.id}" (${m.reason})`).join(", ");
    throw new WaveStartArgsError(`integrity: malformed record(s) inside the anchored prefix: ${list}`);
  }
  // cycle-22 terra round-7 F1: group from the SCREENED snapshot that
  // membership validated — never a second read of the live finding
  // (a getter that validated narrow and reads `[]` here would widen
  // the group to the unscoped wildcard).
  const groups = buildGroups(membership.memberInputs);
  const record: PartitionRecord = {
    schema: ENVELOPE_SCHEMA,
    id: args.id,
    ts: args.ts,
    episodeId: args.episodeId,
    ...(args.taskId !== undefined ? { taskId: args.taskId } : {}),
    kind: "partition",
    cycle: args.cycle,
    computedOverRecordId,
    baseCommit: args.baseCommit,
    groups: groups.groups.map((g) => ({ members: [...g.members], scope: [...g.scope] })),
  };
  // FE-2 (builder arm): the assembled record must digest — big
  // scopeRefs/members summing over the cap minted undigestible
  // partitions (validator agreed pre-fix; both now refuse).
  if (!canonicalTokenOk(record)) {
    throw new WaveStartArgsError("partition record exceeds the canonical 1 MiB total-size cap (convergence FE-2)");
  }
  return { record, membership };
}

/**
 * `partitionDigest` — the digest OF the partition record (consumed by
 * the boundary's reference and the convergence-verdict's
 * `partitionDigest` field so "the schedule the verdict relied on is
 * reproducible"): sha256 over the `tre-canonical-json/1` bytes of the
 * record ({@link digestOf}, canon.ts — the contract-conforming
 * canonicalizer per mapping Q6; `fold.ts#canonicalJson` is NOT that
 * implementation and is never used for digests). NOT
 * `digestExcluding` — that is `tre-scope-digest/1`, the dispatch-
 * authorization record's `scopeDigest` recipe (GR-f/GR-d); applying it
 * here would fork the two digests the mapping line 249 insists are
 * distinct.
 */
export function partitionDigestOf(record: PartitionRecord): string {
  return digestOf(record);
}

/* ===================== atomic wave-start (C1-F1/C2-F2) ============= */

/**
 * The injection seam onto the S5 writer ({@link UnitResult} is a
 * type-only import of s5log.ts): `appendUnit(make)` holds the
 * cross-process lock across a full prefix read, runs `make` on the
 * LOCKED prefix, then appends what `make` returned under one fsync
 * (s5log.ts:1715–1745). `S5Log<T>` structurally satisfies this
 * interface; the shape exists so tests can substitute a spy and so
 * the atomicity claim is checkable at the seam, not asserted.
 */
export interface S5LogLike<T extends object = PrefixRecord> {
  appendUnit(make: (prefix: { readonly records: readonly T[] }) => readonly T[]): UnitResult<T>;
}

export interface WaveStartResult<T extends object = PrefixRecord> {
  /** the snapshot as built INSIDE the lock (and handed to append) */
  record: PartitionRecord;
  /** its canonical digest — what the boundary/verdict will reference */
  digest: string;
  /** membership as computed inside the lock (the authoritative set) */
  membership: Membership;
  /** the S5 unit's verdict: `acked` ⇒ durable; `refiled-only` ⇒ an
   *  identical snapshot already stands (idempotent redelivery, nothing
   *  written); `refused`/`corrupted` ⇒ see s5log.ts semantics */
  unit: UnitResult<T>;
}

/**
 * GR-j.2 (C1-F1, hardened C2-F2): the full wave-start sequence as ONE
 * atomic operation through the S5 writer's lock. `make` receives the
 * locked prefix; `computedOverRecordId` is the LOCK TAIL (the last
 * line the compute considered — "the last log line included"); the
 * record is built from the same locked read it is appended beside, so
 * a filing by another writer can never land between compute and
 * append, and membership can never exclude a filing the log already
 * ordered before the snapshot's own line. An empty prefix has no last
 * line to anchor to ⇒ {@link WaveStartAnchorError} thrown from inside
 * the section ⇒ NOTHING is appended.
 */
export function appendWaveStart<T extends object>(
  s5: S5LogLike<T>,
  args: WaveStartArgs,
): WaveStartResult<T> {
  // cycle-22 terra round-6 F4: the seam's `appendUnit` METHOD GET is
  // a caller trap that runs BEFORE any lock exists — a throw there
  // provably appended nothing, so it is a definite refusal. The CALL
  // is different: once invoked, the seam may have committed a write
  // before throwing, so an invocation throw is OUTCOME-UNKNOWN and
  // must not be reported as "nothing appended" (one exception, made
  // explicit below: a refusal raised inside `make` passes through as
  // definite UNDER THE S5 SEAM CONTRACT, not as a proven fact — see
  // the comment on that pass-through).
  let appendUnit: S5LogLike<T>["appendUnit"];
  try {
    appendUnit = s5.appendUnit;
  } catch {
    throw new WaveStartCarrierRefusalError("its appendUnit getter threw");
  }
  if (typeof appendUnit !== "function") {
    throw new WaveStartCarrierRefusalError("its appendUnit member is not a function");
  }
  return appendWaveStartInner(s5, args, appendUnit);
}

/* Named refusal for a hostile SEAM/args carrier whose acquisition
 * failed (the appendUnit getter threw, or the member is not a
 * function). Definite: the failure happened before the seam was
 * invoked, nothing appended. */
export class WaveStartCarrierRefusalError extends TypeError {
  constructor(why: string) {
    super(
      `wave-start partition refused: the append seam is an unreadable carrier (${why}, cycle-22) — nothing appended`,
    );
    this.name = "WaveStartCarrierRefusalError";
  }
}

/* Named refusal for an invocation throw from the seam. OUTCOME
 * UNKNOWN: the seam was invoked and may have committed before
 * throwing, so callers must re-read the log to learn what landed.
 * Never claims "nothing appended". */
export class WaveStartOutcomeUnknownError extends Error {
  constructor(cause?: unknown) {
    super(
      "wave-start partition outcome UNKNOWN: the append seam threw during its invocation and may have committed — re-read the log before retrying (cycle-22)",
      cause === undefined ? undefined : { cause },
    );
    this.name = "WaveStartOutcomeUnknownError";
  }
}

function appendWaveStartInner<T extends object>(
  s5: S5LogLike<T>,
  args: WaveStartArgs,
  appendUnit: S5LogLike<T>["appendUnit"],
): WaveStartResult<T> {
  let built: { record: PartitionRecord; membership: Membership; digest: string } | null = null;
  // Set ONLY when `make` itself refuses (a module-typed throw from the
  // locked callback, before it returns records to append). Nothing has
  // been handed to the transport then, so the refusal is definite.
  let refusedInMake: unknown = undefined;
  let unit: UnitResult<T>;
  try {
    unit = appendUnit.call(s5, (locked) => {
    // cycle-22 fence (terra audit F3): the ENTIRE callback body runs
    // caller carriers — the prefix.length read, checkArgs(args)'s
    // argument reads, the prior lookup and the envelope re-reads —
    // so the fence opens at the top: any raw trap-throw (including
    // one raised inside checkArgs) is converted to the typed refusal
    // thrown inside `make`, so nothing is appended (docs/11 §14.12.3).
    try {
    const prefix = locked.records as readonly PrefixRecord[];
    if (prefix.length === 0) {
      throw new WaveStartAnchorError("the log prefix is empty — there is no last line to anchor the snapshot to");
    }
    checkArgs(args);
    // G5P-R1-5 fix (audit round-1 F5): crash-retry idempotence. A
    // retry of a SUCCESSFUL wave-start with the same args used to
    // rebuild the same id over the now-later tail (filings that landed
    // since the acked append — or simply the acked partition itself),
    // producing different bytes and an S5ReplayIntegrityError at the
    // transport. Under the lock, a partition with the requested id is
    // checked against the REQUEST: envelope identity must match and
    // the durable record must re-derive (recomputeForReplay: closed
    // wire shape, positional fence, digest); the retry then re-files
    // the DURABLE bytes verbatim (transport NDR-r (b): refiled-only,
    // nothing written) and returns the durable record. An id reused
    // with a different envelope is an integrity refusal — never a
    // silent overwrite, never a silent new snapshot.
    // cycle-22 fence: every carrier read below (the prior lookup's
    // kind/id reads, the envelope re-reads, the anchor read) runs
    // caller traps — covered by the top-of-callback fence, whose
    // catch converts any raw trap-throw into the typed refusal
    // thrown inside `make`, so nothing is appended (docs/11
    // §14.12.3 posture).
    const prior = prefix.find(
      (r) => r.kind === "partition" && r.id === args.id,
    ) as PartitionRecord | undefined;
    if (prior !== undefined) {
      const mismatches: string[] = [];
      if (prior.episodeId !== args.episodeId) mismatches.push(`episodeId "${String(prior.episodeId)}" != "${args.episodeId}"`);
      if (prior.cycle !== args.cycle) mismatches.push(`cycle ${String(prior.cycle)} != ${String(args.cycle)}`);
      if (prior.baseCommit !== args.baseCommit) mismatches.push(`baseCommit "${String(prior.baseCommit)}" != "${args.baseCommit}"`);
      if (prior.ts !== args.ts) mismatches.push(`ts ${String(prior.ts)} != ${String(args.ts)}`);
      if ((prior.taskId ?? null) !== (args.taskId ?? null)) mismatches.push(`taskId "${String(prior.taskId ?? null)}" != "${String(args.taskId ?? null)}"`);
      if (mismatches.length > 0) {
        throw new WaveStartArgsError(
          `integrity: partition "${args.id}" already stands with a different envelope (${mismatches.join("; ")}) — an id is never reused`,
        );
      }
      const replay = recomputeForReplay(prior, prefix);
      if (!replay.ok) {
        throw new WaveStartArgsError(
          `integrity: partition "${args.id}" already stands but fails replay over the locked prefix: ${replay.errors.join("; ")}`,
        );
      }
      const fencedPrior = prefixUpTo(prefix, prior.computedOverRecordId);
      if (fencedPrior.ok === false) {
        throw new WaveStartArgsError(`integrity: standing partition "${args.id}" names no anchor in the locked prefix`);
      }
      const priorMembership = computeMembership(fencedPrior.prefix);
      if (priorMembership.malformed.length > 0) {
        const list = priorMembership.malformed.map((m) => `"${m.id}" (${m.reason})`).join(", ");
        throw new WaveStartArgsError(`integrity: malformed record(s) inside the standing partition's anchored prefix: ${list}`);
      }
      built = { record: prior, membership: priorMembership, digest: partitionDigestOf(prior) };
      // Re-file the durable bytes: identical bytes classify as NDR-r
      // (b) at the transport (refiled-only, nothing written); any
      // divergence refuses with S5ReplayIntegrityError.
      return [prior as unknown as T];
    }
    const anchor = prefix[prefix.length - 1]!.id;
    const { record, membership } = buildPartitionRecord(args, prefix, anchor);
    // G5P-R0 (pre-cycle audit F1) fix (audit cycle-1): the digest is computed HERE, inside the
    // lock and BEFORE this callback returns the record for append.
    // The old order (append, then digest outside) meant any
    // canonicalizer refusal (an unrepresentable ts, a surrogate in an
    // episodeId) produced a DURABLE partition whose append the caller
    // saw fail — and a same-id retry then hit S5ReplayIntegrityError.
    // A throw inside `make` happens before any sync or mutation
    // (s5log c1a): refusal ⇒ NOTHING appended.
    const digest = partitionDigestOf(record);
    built = { record, membership, digest };
    return [record as unknown as T];
    } catch (e) {
      // cycle-22 terra audit F2: no raw `instanceof` on an
      // attacker-chrown thrown value — undecidable takes the wrapped
      // refusal branch (fail closed).
      if (safeIsInstance(e, WaveStartAnchorError) || safeIsInstance(e, WaveStartArgsError)) {
        refusedInMake = e;
        throw e;
      }
      const unreadable = new WaveStartAnchorError("the append unit produced no snapshot: the locked prefix carries an unreadable record (a field read threw, cycle-22) — refused, nothing appended");
      refusedInMake = unreadable;
      throw unreadable;
    }
  });
  } catch (e) {
    // cycle-22 terra round-7 F3: once the seam has been INVOKED, any
    // throw may follow a committed write (a hostile seam or a transport
    // whose post-fsync errors are documented as "the ack was owed").
    // Class identity says what was thrown, not whether anything was
    // written. So the DEFAULT for an invocation throw is
    // WaveStartOutcomeUnknownError — never a clean refusal.
    // The original error is kept as `cause` for diagnosis only.
    // THE ONE EXCEPTION, stated precisely: a refusal raised INSIDE
    // `make` passes through as definite. Its definiteness ("nothing
    // was written") is NOT proven inside this module — it rests on
    // the S5LogLike seam CONTRACT: the real transport calls `make`
    // before any sync or mutation (s5log c1a), and under docs/22
    // PTA-1 the seam is that declared transport. A seam violating
    // the contract (writing before/inside make) is a PTA-1 breach:
    // from this side its outcome is indistinguishable. Outside the
    // contract, treat a passed-through make refusal as
    // outcome-unknown too.
    if (refusedInMake !== undefined && e === refusedInMake) throw e;
    throw new WaveStartOutcomeUnknownError(e);
  }
  if (built === null) {
    // make ran and threw, or the host refused before make: no snapshot.
    throw new WaveStartAnchorError("the append unit produced no snapshot (refused before or inside make)");
  }
  const { record, membership, digest } = built;
  return { record, membership, digest, unit };
}

/* ===================== replay + validation ========================= */

export interface ReplayCheck {
  ok: boolean;
  /** groups re-derived from the anchored prefix (null: anchor absent) */
  derivedGroups: PartitionRecord["groups"] | null;
  /** digestOf(rebuilt record with derived groups) === digestOf(record) */
  digestMatches: boolean;
  errors: string[];
}

/**
 * GR-j.5 replay determinism: from the RECORDED `computedOverRecordId`,
 * recompute membership+groups over exactly that prefix and rebuild the
 * record with the recorded envelope fields — the canonical digests
 * must agree. A replay that disagrees means the log's history is not
 * what the snapshot claimed over its anchor (divergence → the G3
 * recovery path's history-integrity handling; nothing here rewrites).
 */
export interface ReplayOptions {
  /** F2 fix (audit cycle-1): the positional fence. A wave-start built
   *  by `appendWaveStart` is appended IMMEDIATELY after its anchor —
   *  nothing may sit between the last line the compute considered and
   *  the snapshot line. Replay verifies that mechanically: the record
   *  must stand in the log AND its immediate predecessor must be the
   *  named `computedOverRecordId`. A stale anchor (a partition whose
   *  prefix skipped filings that physically precede it) fails here
   *  even when the groups re-derive over the named prefix.
   *  Default TRUE; pass `{ requirePredecessor: false }` for detached
   *  re-derivation of a record that does not stand in `log` (e.g. a
   *  cross-log comparison). */
  requirePredecessor?: boolean;
}

/**
 * G5P-R1-1 fix (audit round-2 F1): the CLOSED wire shape of a
 * `partition` record. The wire contract (§14.14.5, records.ts) fixes
 * the top-level field set; a field outside it is a wire fault, never
 * an input to a digest. This is the screen recomputeForReplay runs on
 * the record handed to it BEFORE any derivation, so "unknown field"
 * and "forged field" cannot slip past the positional fence as a
 * same-ID substitute.
 */
const PARTITION_WIRE_FIELDS: readonly string[] = [
  "schema", "id", "ts", "episodeId", "taskId", "kind", "cycle",
  "computedOverRecordId", "baseCommit", "groups",
];
const PARTITION_GROUP_FIELDS: readonly string[] = ["members", "scope"];

export function closedWireShapeErrors(rec: PartitionRecord): string[] {
  const errors: string[] = [];
  // G5P-R10-2 fix (flash audit round-10 F2): replay's door must never
  // throw on a malformed record — `Object.keys(null)` threw a TypeError
  // out of recomputeForReplay instead of returning the advertised
  // integrity failure (probe: recomputeForReplay(null, []) threw
  // "Cannot convert undefined or null to object"). A non-object is a
  // wire fault, reported as one.
  if (!isPlainObjectCarrier(rec)) {
    return ["wire shape: the supplied partition record is not a plain object"];
  }
  // cycle-22 fence: isPlainObjectCarrier admits a Proxy whose
  // getPrototypeOf answers Object.prototype — the key enumeration and
  // every field read below run traps too and must be answered as a
  // reported wire fault, never an escaping TypeError.
  try {
  for (const key of Object.keys(rec)) {
    if (!PARTITION_WIRE_FIELDS.includes(key)) {
      errors.push(`wire shape: unknown top-level field "${key}" on partition "${String((rec as { id?: unknown }).id)}"`);
    }
  }
  if (safeIsArray(rec.groups)) {
    // Round-15e: indexed loop — forEach SKIPS sparse group holes, so
    // a hole validated silently while JSON (null) refused as not-an-object.
    for (let i = 0; i < rec.groups.length; i++) {
      const g = rec.groups[i];
      if (!(i in rec.groups)) {
        errors.push(`group[${i}] is a sparse hole (dense arrays only)`);
        continue;
      }
      if (g === null || typeof g !== "object") continue; // shape validator owns this case
      for (const key of Object.keys(g)) {
        if (!PARTITION_GROUP_FIELDS.includes(key)) {
          errors.push(`wire shape: unknown field "${key}" on groups[${String(i)}]`);
        }
      }
    }
  }
  return errors;
  } catch {
    return [...errors, "wire shape: the supplied partition record is an UNREADABLE carrier (a key enumeration or field getter threw — revoked proxy or hostile getter, cycle-22); refused fail closed (docs/11 §14.12.3 posture)"];
  }
}

export function recomputeForReplay(
  record: PartitionRecord,
  log: readonly PrefixRecord[],
  options: ReplayOptions = {},
): ReplayCheck {
  // cycle-22 fence: after the shape doors pass, replay still reads
  // `record.id`/`record.computedOverRecordId`/groups directly and
  // every read runs caller traps — a revoked proxy or hostile getter
  // between the doors and the digest would raw-throw a TypeError out
  // of the advertised {ok:false} contract. Answer fail closed, never
  // crash (docs/11 §14.12.3 posture).
  try {
    return recomputeForReplayInner(record, log, options);
  } catch {
    return {
      ok: false,
      derivedGroups: null,
      digestMatches: false,
      errors: ["replay: the supplied partition record is an UNREADABLE carrier (a field read threw mid-replay — revoked proxy or hostile getter, cycle-22); replay refused fail closed"],
    };
  }
}

function recomputeForReplayInner(
  record: PartitionRecord,
  log: readonly PrefixRecord[],
  options: ReplayOptions,
): ReplayCheck {
  const errors: string[] = [];
  const requirePredecessor = options.requirePredecessor !== false;

  // G5P-R3-2 fix (audit round-4 F2): a malformed-but-validated durable
  // record (e.g. `ts:1e-7` — finite, so envelope validation passes, but
  // refused by the canonicalizer's number grammar) made the digest
  // comparison THROW a CanonError out of replay instead of returning
  // the advertised integrity failure. Every digest calculation in
  // recomputeForReplay goes through this funnel: a canonicalization
  // failure becomes {ok:false, errors:[integrity …]} and is routed
  // into history-integrity handling, never an exception.
  const digestForReplay = (rec: PartitionRecord): { digest: string } | { err: string } => {
    try {
      return { digest: partitionDigestOf(rec) };
    } catch (e) {
      return {
        err: `integrity: partition record "${String(rec.id)}" cannot be canonicalized for the replay digest (${describeThrownValue(e)})`,
      };
    }
  };

  // G5P-R1-2 fix (audit round-2 F2): duplicate ids in the replayed log
  // are an integrity fault, screened BEFORE any id-based derivation.
  // With a duplicated anchor the predecessor check (physical positions,
  // last copy) and prefixUpTo (id index, first copy) disagree — exactly
  // the split the F2 probe exploited. A byte-identical transport
  // redelivery never produces a second copy here (appendUnit refiles
  // identical bytes without writing), so a duplicate reaching replay
  // is malformed and refused.
  const dup = findDuplicateRecordId(log);
  if (dup !== null) {
    return {
      ok: false,
      derivedGroups: null,
      digestMatches: false,
      errors: [`integrity: duplicate record id "${dup}" in the replayed log — ids are unique; a second copy is a wire fault, not a redelivery`],
    };
  }

  // G5P-R1-1 fix (audit round-2 F1): closed wire shape on the supplied
  // record before anything is derived from it — unknown fields are
  // refused, never digested.
  const shapeErrors = closedWireShapeErrors(record);
  if (shapeErrors.length > 0) {
    return { ok: false, derivedGroups: null, digestMatches: false, errors: shapeErrors };
  }

  // G5P-R3-1 fix (audit round-4 F1): replay must reproduce a VALID
  // snapshot, not merely compare its groups. The CLOSED-WIRE check
  // above screens unknown fields but never ran the full envelope/
  // group validation, so a standing partition with `schema:"bogus"`,
  // `cycle:-1`, or `baseCommit:""` still replayed `ok:true` whenever
  // its groups re-derived. The complete standing record is validated
  // BEFORE anything is derived; its validation errors are replay
  // integrity failures. (In positional mode the fence below forces
  // the supplied record's canonical content to equal the logged
  // one's, so validating the supplied record validates the standing
  // one.) A malformed record reaching validatePartitionRecord must
  // never throw out of replay either — a throw is routed into the
  // same integrity channel.
  try {
    const standing = validatePartitionRecord(record);
    if (!standing.ok) {
      return {
        ok: false,
        derivedGroups: null,
        digestMatches: false,
        errors: standing.errors.map((e) => `integrity: standing partition "${String(record.id)}" is not a valid snapshot: ${e}`),
      };
    }
  } catch (e) {
    return {
      ok: false,
      derivedGroups: null,
      digestMatches: false,
      errors: [`integrity: validating standing partition "${String(record.id)}" failed (${describeThrownValue(e)})`],
    };
  }

  // G5P-R1-1 fix (audit round-2 F1): positional replay verifies the
  // record that STANDS IN THE LOG, not the supplied one. The supplied
  // record's complete canonical content must equal the logged record's
  // at the located position, and every subsequent derivation runs
  // EXCLUSIVELY on the logged record — a same-ID substitute with forged
  // envelope fields can no longer reach the digest comparison.
  let source: PartitionRecord = record;
  let prefix: readonly PrefixRecord[];
  if (requirePredecessor) {
    const pos = log.findIndex((r) => r.kind === "partition" && r.id === record.id);
    if (pos === -1) {
      return {
        ok: false,
        derivedGroups: null,
        digestMatches: false,
        errors: [`partition record "${record.id}" does not stand in the replayed log (positional fence)`],
      };
    }
    const logged = log[pos] as unknown as PartitionRecord;
    // G5P-R3-2 fix (audit round-4 F2): the fence digest comparison
    // goes through the integrity funnel — a non-canonicalizable
    // record refuses into {ok:false}, it never throws.
    const loggedDigest = digestForReplay(logged);
    if ("err" in loggedDigest) {
      return { ok: false, derivedGroups: null, digestMatches: false, errors: [loggedDigest.err] };
    }
    const suppliedDigest = digestForReplay(record);
    if ("err" in suppliedDigest) {
      return { ok: false, derivedGroups: null, digestMatches: false, errors: [suppliedDigest.err] };
    }
    if (loggedDigest.digest !== suppliedDigest.digest) {
      return {
        ok: false,
        derivedGroups: null,
        digestMatches: false,
        errors: [
          `replay: the supplied record "${record.id}" does not match the partition standing at log position ${String(pos)} — same id, different canonical content`,
        ],
      };
    }
    source = logged;
    const prev = log[pos - 1];
    if (prev === undefined || prev.id !== source.computedOverRecordId) {
      return {
        ok: false,
        derivedGroups: null,
        digestMatches: false,
        errors: [
          `positional fence: the record preceding partition "${source.id}" is ` +
            `"${String(prev?.id ?? null)}", not the named anchor "${source.computedOverRecordId}" — ` +
            `the snapshot skipped filings that physically precede it`,
        ],
      };
    }
    // G5P-R1-2 fix (audit round-2 F2): the prefix is derived DIRECTLY
    // from the verified partition position — the predecessor check just
    // established that the line immediately before it is the named
    // anchor, so no second id search is needed (or wanted).
    prefix = log.slice(0, pos);
  } else {
    const fenced = prefixUpTo(log, source.computedOverRecordId);
    if (fenced.ok === false) {
      return {
        ok: false,
        derivedGroups: null,
        digestMatches: false,
        errors: [`computedOverRecordId "${source.computedOverRecordId}" not found in the replayed log`],
      };
    }
    prefix = fenced.prefix;
  }
  const membership = computeMembership(prefix);
  if (membership.malformed.length > 0) {
    return {
      ok: false,
      derivedGroups: null,
      digestMatches: false,
      errors: membership.malformed.map(
        (m) => `integrity: malformed record "${m.id}" (${m.reason}) inside the anchored prefix`,
      ),
    };
  }
  // cycle-22 terra round-8 (owner Decision 3a, 2026-11-30): replay
  // derives grouping from the SCREENED single-read inputs the
  // membership pass already produced — the old form RE-READ
  // `f.scopeRefs` off the live carrier (a second getter read; under a
  // stateful flip the first read authorized ["src/a"] and the second
  // returned [], replaying to the wildcard marker with ok:true).
  // Under PTA-1 (docs/22) the flip is unreachable, but construction
  // already screens from the snapshot; replay keeping a second read
  // was the last validation/derivation split in the module. The
  // malformed screen above already refuses any finding the membership
  // pass would have screened out, and first-filing-wins is decided
  // INSIDE computeMembership (seen set) — no carrier re-read needed.
  const derived = buildGroups(membership.memberInputs).groups.map((g) => ({ members: [...g.members], scope: [...g.scope] }));
  // G5P-R1-1 fix (audit round-2 F1): the digest comparison rebuilds
  // from the verified SOURCE record (the logged one in positional
  // mode), never from a same-ID substitute handed in by the caller.
  const rebuilt: PartitionRecord = { ...source, groups: derived };
  // G5P-R3-2 fix (audit round-4 F2): the final digest comparison is
  // also funneled — in detached mode (no fence) a non-canonicalizable
  // standing record reaches here directly and used to throw.
  const rebuiltDigest = digestForReplay(rebuilt);
  if ("err" in rebuiltDigest) {
    return { ok: false, derivedGroups: derived, digestMatches: false, errors: [rebuiltDigest.err] };
  }
  const sourceDigest = digestForReplay(source);
  if ("err" in sourceDigest) {
    return { ok: false, derivedGroups: derived, digestMatches: false, errors: [sourceDigest.err] };
  }
  const digestMatches = rebuiltDigest.digest === sourceDigest.digest;
  if (!digestMatches) errors.push("digest mismatch: the recorded groups do not re-derive over the anchored prefix");
  return { ok: errors.length === 0, derivedGroups: derived, digestMatches, errors };
}

/**
 * Standalone wire validation of a `partition` record (no log needed —
 * log-context checks are {@link recomputeForReplay}'s job): envelope,
 * wave facts, and group integrity (unique members, no empty group, no
 * empty scope entry; `["*"]` is the legal unscoped scope).
 */
export function validatePartitionRecord(rec: PartitionRecord): { ok: boolean; errors: string[] } {
  // cycle-22 fence: isPlainObjectCarrier admits a Proxy whose
  // getPrototypeOf answers Object.prototype — every field read, the
  // groups forEach, and the member/scope scans below run traps that
  // throw on a revoked proxy or hostile getter. The documented
  // contract is "never throws on a malformed record — returns
  // {ok:false, errors}": answer as a reported wire fault (cycle-22;
  // docs/11 §14.12.3 posture).
  const errors: string[] = [];
  try {
    // cycle-22 terra round-5 F4: the errors accumulator is built by
    // the INNER walk and is the caller's — a later hostile getter
    // (the catch) must APPEND its carrier fault, never REPLACE the
    // faults already discovered. The old catch returned the
    // unreadable message ALONE, silently discarding independent
    // wire faults found before the trap (reported-never-silent,
    // docs/11 §14.12.3).
    validatePartitionRecordInner(rec, errors);
    return { ok: errors.length === 0, errors };
  } catch {
    errors.push("the supplied partition record is an UNREADABLE carrier (a field getter or enumeration threw — revoked proxy or hostile getter, cycle-22); refused fail closed");
    return { ok: false, errors };
  }
}



function validatePartitionRecordInner(rec: PartitionRecord, errors: string[]): void {
  // G5P-R10-2 fix (flash audit round-10 F2): the documented contract is
  // "never throws on a malformed record — returns {ok:false, errors}"
  // (the F6 fix pinned it for group shapes), but the field screens
  // below dereference the top level, so validatePartitionRecord(null)
  // threw "Cannot read properties of null (reading 'kind')" (probe).
  // A non-object is a wire fault like any other: report, don't throw.
  if (!isPlainObjectCarrier(rec)) {
    errors.push("the supplied partition record is not a plain object");
    return;
  }
  if (rec.kind !== "partition") errors.push(`kind is "${String(rec.kind)}", expected "partition"`);
  if (rec.schema !== ENVELOPE_SCHEMA) errors.push(`schema is "${String(rec.schema)}", expected "${ENVELOPE_SCHEMA}"`);
  if (typeof rec.id !== "string" || rec.id === "") errors.push("id must be a non-empty string");
  else if (!canonicalTokenOk(rec.id)) errors.push("id is outside the canonical string domain (lone surrogate)");
  // Round-15c audit C-1: the construction screen (checkArgs) refuses
  // ts values outside the canonical domain via canonicalValueToken
  // (G5P-R3-F1) — this validator screened by Number.isFinite only, so
  // validatePartitionRecord accepted records its own construction path
  // refuses and partitionDigestOf cannot digest (1e21, 2^53). Same
  // screen here, reported as a wire fault — the door agrees with the
  // builder and the digest funnel. (A lone-surrogate episodeId is
  // likewise outside the canonical domain the digest requires; the
  // replay digest funnel already refuses it — C-1's second arm is
  // screened by the same token check on the string fields below.)
  if (!Number.isFinite(rec.ts) || !canonicalTokenOk(rec.ts)) errors.push("ts must be finite and in the canonical domain");
  if (typeof rec.episodeId !== "string" || rec.episodeId === "") errors.push("episodeId must be a non-empty string");
  else if (!canonicalTokenOk(rec.episodeId)) errors.push("episodeId is outside the canonical string domain (lone surrogate)");
  if (!Number.isInteger(rec.cycle) || rec.cycle < 0 || !canonicalTokenOk(rec.cycle)) errors.push("cycle must be a non-negative integer in the canonical domain");
  if (typeof rec.baseCommit !== "string" || rec.baseCommit === "") errors.push("baseCommit must be a non-empty string");
  else if (!canonicalTokenOk(rec.baseCommit)) errors.push("baseCommit is outside the canonical string domain (lone surrogate)");
  // G5P-R5-2 fix (audit round-6 F2): the envelope requires
  // `taskId?: string | null` (records.ts) but record validation never
  // screened its TYPE — a durable record with `taskId: 123` validated
  // and replayed `ok:true`. A present taskId that is neither a string
  // nor null is a wire fault.
  if (rec.taskId !== undefined && rec.taskId !== null && typeof rec.taskId !== "string") {
    errors.push("taskId must be a string or null when present");
  } else if (Object.prototype.hasOwnProperty.call(rec, "taskId") && rec.taskId === undefined) {
    // HE class: present-but-undefined is not absent — the digest
    // funnel refuses it (unsupported-type) while this validator
    // passed it (validator/digest disagreement).
    errors.push("taskId is present but undefined (not a wire value — omit the field or use null)");
  } else if (typeof rec.taskId === "string" && !canonicalTokenOk(rec.taskId)) {
    errors.push("taskId is outside the canonical string domain (lone surrogate)");
  }
  if (typeof rec.computedOverRecordId !== "string" || rec.computedOverRecordId === "") errors.push("computedOverRecordId must be a non-empty string");
  else if (!canonicalTokenOk(rec.computedOverRecordId)) errors.push("computedOverRecordId is outside the canonical string domain (lone surrogate)");
  if (!safeIsArray(rec.groups)) {
    errors.push("groups must be an array");
    return;
  }
  const seen = new Map<string, number>();
  // Round-15e: indexed loop — forEach SKIPS sparse group holes, so
  // a hole validated silently while JSON (null) refused as not-an-object.
  for (let i = 0; i < rec.groups.length; i++) {
    const g = rec.groups[i];
    if (!(i in rec.groups)) {
      errors.push(`group[${i}] is a sparse hole (dense arrays only)`);
      continue;
    }
    // G5P-R0 (pre-cycle audit F6) fix (audit cycle-1): a wire-malformed record must return
    // {ok:false, errors} — NEVER throw. The old body reached
    // `g.members`/`g.scope` before the array checks narrowed g (a
    // null group threw) and iterated `g.members ?? []` after flagging
    // it as a non-array (e.g. members: 4 → "4 is not iterable").
    if (g === null || typeof g !== "object") {
      errors.push(`group[${i}] is not an object`);
      return;
    }
    const membersOk = safeIsArray(g.members);
    if (!membersOk) {
      errors.push(`group[${i}].members is not an array`);
    } else if (g.members.length === 0) {
      errors.push(`group[${i}] has no members`);
    }
    const scopeOk = safeIsArray(g.scope);
    if (!scopeOk) {
      errors.push(`group[${i}].scope is not an array (an unscoped group records ["*"], never [])`);
    } else if (g.scope.length === 0) {
      errors.push(`group[${i}] has an empty scope (an unscoped group records ["*"], never [])`);
    } else if (!denseCanonicalStrings(g.scope)) {
      // Round-15e solo audit: indexed loop — `.some()`/for-of skip
      // sparse holes, so ["src/a.ts",, "src/b.ts"] validated ok
      // while the same record over JSON (holes → null) refused.
      errors.push(`group[${i}] scope has an empty/non-string/sparse entry outside the canonical string domain`);
    } else if (!(g.scope.length === 1 && g.scope[0] === "*")) {
      // G5P-R2-5 fix (audit round-3 F5): shape alone let a wire-valid
      // but semantically malformed scope through — "/absolute",
      // "a/../b", or a "*" smuggled among other refs. §14.14.1 form
      // is re-screened here cheaply: the ONLY legal wildcard is the
      // exact single-entry unscoped marker ["*"] (§14.14.3); every
      // other entry must pass validateScopeRef.
      g.scope.forEach((s: string, j: number) => {
        const code = validateScopeRef(s);
        if (code !== null) {
          errors.push(`group[${i}] scope entry ${String(j)} "${String(s)}" violates §14.14.1 (${code})`);
        }
      });
    }
    if (!membersOk) return; // malformed members is already an error; never iterate it
    for (let j = 0; j < g.members.length; j++) {
      if (!(j in g.members)) {
        errors.push(`group[${i}] has a sparse member hole (dense arrays only)`);
        continue;
      }
      const m = g.members[j];
      if (typeof m !== "string" || m === "" || !canonicalTokenOk(m)) {
        errors.push(`group[${i}] has an empty or non-canonical member id`);
        continue;
      }
      const prior = seen.get(m);
      if (prior !== undefined) errors.push(`finding ${m} appears in groups ${String(prior)} and ${String(i)}`);
      else seen.set(m, i);
    }
  }
  // FE-2 (finite confirmation): total canonical size — fields
  // individually canonical but summing over the 1 MiB cap passed
  // this validator while partitionDigestOf threw. Screen the
  // screened-value snapshot (never re-read the carrier).
  if (errors.length === 0 && !canonicalTokenOk({
    kind: rec.kind, schema: rec.schema, id: rec.id, ts: rec.ts, episodeId: rec.episodeId,
    cycle: rec.cycle, baseCommit: rec.baseCommit,
    ...(rec.taskId !== undefined ? { taskId: rec.taskId } : {}),
    computedOverRecordId: rec.computedOverRecordId, groups: rec.groups,
  })) errors.push("record exceeds the canonical 1 MiB total-size cap (convergence FE-2)");
}

/* ============== log-then-act: dispatch needs its snapshot ========== */

export type DispatchBinding =
  | { ok: true; snapshot: PartitionRecord }
  // G5P-R9-4 fix (audit round-9 F4): a standing record that fails
  // canonicalization gets its OWN reason — "the log is malformed
  // (needs-owner on the log)" is a different owner disposition from
  // "the dispatch claim is wrong" (digest-mismatch), and consumers
  // must be able to tell them apart.
  | { ok: false; reason: "no-snapshot" | "digest-mismatch" | "un-canonicalizable"; snapshot?: PartitionRecord };

/**
 * §14.14.5 "Restart re-reads the snapshot; a dispatch with no matching
 * snapshot is refused (log-then-act)": look the snapshot up IN THE LOG
 * by id; `expectedPartitionDigest` (the dispatcher's cached copy or
 * the dispatch record's binding) must equal the freshly computed
 * digest of the log's record — a cache whose digest drifted is not the
 * snapshot. This is the binding check ONLY; dispatch-time revalidation
 * and the authorization record are GR-d/GR-k (`authorize.ts`).
 *
 * G5P-R2-1 fix (audit round-3 F1): the digest argument is REQUIRED.
 * With it optional, omitting it returned `{ok:true}` for ANY record
 * found by id — `partitionDigestOf` never ran, so a tampered,
 * non-canonical record in the log passed the §14.14.5 door. The
 * binding is now always a digest comparison recomputed FROM THE LOG
 * record: a cache (or caller) without the expected digest cannot
 * bind at all; it passes `undefined` and gets a digest-mismatch.
 */
export function checkDispatchSnapshotBinding(
  log: readonly PrefixRecord[],
  snapshotId: string,
  expectedPartitionDigest: string | undefined,
): DispatchBinding {
  // cycle-22 fence: the log entries are caller carriers — the
  // kind/id reads in the find below (and any traversal fault in the
  // guarded helpers' own iteration) must surface as a binding
  // refusal, never a raw throw (docs/11 §14.12.3 posture). An
  // unreadable snapshot can attest nothing: refuse.
  try {
    return checkDispatchSnapshotBindingInner(log, snapshotId, expectedPartitionDigest);
  } catch {
    return { ok: false, reason: "digest-mismatch" };
  }
}

function checkDispatchSnapshotBindingInner(
  log: readonly PrefixRecord[],
  snapshotId: string,
  expectedPartitionDigest: string | undefined,
): DispatchBinding {
  // G5P-R4-1 fix (audit round-5 F1, screens b+c): duplicate ids are screened here
  // exactly as construction and replay screen them — two divergent
  // same-id records are an integrity fault, not a first-copy lookup.
  const dup = findDuplicateRecordId(log);
  if (dup !== null) return { ok: false, reason: "digest-mismatch" };
  const snapshot = log.find((r) => r.kind === "partition" && r.id === snapshotId) as PartitionRecord | undefined;
  if (snapshot === undefined) return { ok: false, reason: "no-snapshot" };
  // G5P-R2-1 fix: an absent expectation is refused, never trusted.
  if (expectedPartitionDigest === undefined) return { ok: false, reason: "digest-mismatch", snapshot };
  // G5P-R4-1 fix (audit round-5 F1a): a standing record that fails
  // canonicalization (e.g. externally-written `ts:1e21`) must route into
  // history-integrity handling as {ok:false}, never throw a CanonError
  // out of the binding call — same policy as the replay digest funnel.
  // G5P-R9-4 fix (audit round-9 F4): distinct reason — the log is
  // malformed (owner disposition on the LOG), not a wrong dispatch claim.
  let digest: string;
  try {
    digest = partitionDigestOf(snapshot);
  } catch {
    return { ok: false, reason: "un-canonicalizable", snapshot };
  }
  // G5P-R4-1 fix (audit round-5 F1, screens b+c): the dispatch door binds only a
  // VALID snapshot, mirroring replay's standing-record screen.
  const validation = validatePartitionRecord(snapshot);
  if (!validation.ok || digest !== expectedPartitionDigest) {
    return { ok: false, reason: "digest-mismatch", snapshot };
  }
  // G5P-R5-1 fix (audit round-6 F1): a matching digest is not enough —
  // the binding now requires SUCCESSFUL POSITIONAL REPLAY of the
  // standing record over the same log before it may bind. A snapshot
  // that skipped filings physically preceding it (stale anchor), or
  // carries an unknown top-level field, fails `recomputeForReplay`
  // (closed-wire shape, standing-record validation, the positional
  // fence, and membership re-derivation) yet used to bind on its own
  // digest alone. §14.14.5 binds the dispatch to the snapshot the log
  // actually attests to, not merely to a byte-identical record.
  const replay = recomputeForReplay(snapshot, log);
  if (!replay.ok) {
    return { ok: false, reason: "digest-mismatch", snapshot };
  }
  return { ok: true, snapshot };
}
