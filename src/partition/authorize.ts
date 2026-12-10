/**
 * `src/partition/authorize.ts` — G5 dispatch-time revalidation and the
 * `dispatch-authorization` record (docs/11-orchestrator-schema.md
 * §14.14.5 "Dispatch-time revalidation (v5 … c3)"; mapping row
 * `src/partition/authorize.ts`, GR-d/GR-k).
 *
 * What the schema pins, and where each clause lives here:
 *
 * 1. REVALIDATION (v5). Membership is frozen in the snapshot for
 *    reproducibility, but IMMEDIATELY BEFORE DISPATCH each member's
 *    CURRENT disposition is re-derived from the live prefix: closed
 *    (any of the five §14.10.2 closures), rejected (the `rejected-*`
 *    closures named separately), or HELD (`finding-hold` not later
 *    lifted) members are DROPPED. Drops are skip EVENTS returned to
 *    the caller (the supervisor records them); the snapshot is never
 *    rewritten. A group whose retained set is empty is SKIPPED WHOLE
 *    — no authorization record exists for it.
 *
 * 2. THE RETAINED-SET SCOPE FUNCTION (v6 c4-M14). Re-run from the
 *    RETAINED set, never inherited from the snapshot: any retained
 *    member unscoped (`scopeRefs: []`) ⇒ the wildcard, otherwise the
 *    canonical union of RETAINED paths — then ∩ §14.7 episode
 *    authority via `scope.ts#intersectAuthority` (partition
 *    uncertainty NEVER grants authority). The empty-union refusal
 *    trap is unreachable THROUGH THIS FLOW (`canonicalUnion` yields
 *    the wildcard for any empty MEMBER; an empty retained SET is
 *    refused below before the union is computed — round-15c audit
 *    C-3 scoped the claim: the pure functions in isolation can
 *    still produce the empty concrete union). A wildcard member
 *    dropped late NARROWS the authorization (its paths are out —
 *    see 4); a wildcard retained WIDENS it to `["*"] ∩ authority`.
 *    Either change re-appends a FRESH authorization (re-dispatch
 *    revalidates and re-appends; the latest in the prefix governs —
 *    {@link authorizationStatus}).
 *
 * 3. THE RECORD. `DispatchAuthorizationRecord` (records.ts):
 *    `{ snapshotId, groupIndex, retainedFindings, effectiveScope,
 *    scopeDigest }` + envelope. `scopeDigest` = `tre-scope-digest/1`
 *    over THIS record's canonical serialization with the
 *    `scopeDigest` field EXCLUDED (v6 c4-M5 — a digest over a
 *    document containing itself is uncomputable), computed by
 *    `canon.ts#digestExcluding`; the record `id` stays in the digest
 *    input, which is what "bound with the record's id" means
 *    (schema:10989): a different authorization id ⇒ a different
 *    digest, and the digest always resolves to one exact durable
 *    authorization ({@link verifyScopeDigest}).
 *
 * 4. DROPPED PATHS ARE NOT AUTHORIZED. Because 2 re-runs from the
 *    retained set, `effectiveScope` covers retained members ONLY;
 *    {@link pathAuthorized} is the fail-closed predicate the §14.14.4
 *    gate consumes — a worker touching a dropped member's file is a
 *    `scope-escape`.
 *
 * 5. NEEDS-OWNER, NEVER WIDENED. Dispatch happens only if every
 *    retained member is still an open `code-fix` AND the intersection
 *    COVERS the retained scopes. Unauthorized entries (`ok:false`) or
 *    ANY dropped allow clause (`excluded` nonempty — the R11-1
 *    "reported, never silently vanished" policy, `scope.ts`
 *    G5P-R13-2) refuse the dispatch with needs-owner; NOTHING is
 *    silently narrowed or widened.
 *
 * 6. THE DROP OP. `dispatch-authorization-drop` is an `owner-act` op
 *    (§14.10.3, schema:3780) with payload `{ authorizationId }`.
 *    {@link dropDispatchAuthorization} builds the payload + the
 *    domain-separated `payloadDigest` (`"tre-owner-act/1\n" + op +
 *    "\n"` over `tre-canonical-json/1` bytes — records.ts:536);
 *    {@link validateDropConsumption} enforces CONSUMPTION ONE-FOR-ONE
 *    over the prefix: every drop act names an authorization that
 *    EXISTS in the prefix (a dangling `authorizationId` is an
 *    integrity fault — one act, one record, no dangling
 *    authorization) and each authorization is dropped AT MOST ONCE
 *    (a second drop of a dead authorization is a double-spend).
 *    A dropped authorization governs nothing: `authorizationStatus`
 *    answers `"dropped"` and the gate refuses on it.
 *
 * Contract-island posture (G1/snapshot.ts precedent): pure over plain
 * record views — no fs, no git, no clock. Ids and timestamps arrive
 * in `args` (supervisor-minted); the caller appends the returned
 * record through the S5 writer exactly as `appendWaveStart` does.
 */
import { canonicalValue, canonicalValueToken, CanonError, digestExcluding, sha256Hex, safeIsArray, isPlainObjectCarrier } from "./canon.js";
import { areDenseCanonicalStrings as denseCanonicalStrings, isCanonicalNumber as canonicalNumberToken, isCanonicalSized, isCanonicalString as canonicalStringToken, materializeDenseCanonicalStrings } from "./screen.js";
import {
  canonicalUnion,
  intersectAuthority,
  validateScopeRefs,
  type CanonicalUnion,
  type EpisodeAuthority,
} from "./scope.js";
import type { DispatchAuthorizationRecord, PartitionRecord } from "../findings/records.js";
import { ENVELOPE_SCHEMA, UPDATE_TO_CLOSED_SET, isSha256Hex, isUlid } from "../findings/records.js";
import type { PrefixRecord } from "./snapshot.js";

/* ===================== the plain record view ======================== */

/**
 * The minimal record view revalidation + consumption read — extends
 * the snapshot module's {@link PrefixRecord} with the fields the
 * `dispatch-authorization` and owner-act kinds carry (structurally
 * satisfied by the wire records; unknown kinds stay `{kind}`
 * pass-throughs). Array ORDER is S5 append order — the log's truth,
 * and the ONLY order governance reads (latest = last, §14.14.5).
 */
export interface AuthorizePrefixRecord extends PrefixRecord {
  /* dispatch-authorization fields */
  snapshotId?: string;
  groupIndex?: number;
  retainedFindings?: readonly string[];
  effectiveScope?: readonly string[];
  scopeDigest?: string;
  /* owner-act fields */
  op?: string;
  payload?: unknown;
  payloadDigest?: string;
  channel?: string;
  sessionRef?: string | null;
  effectRecordIds?: readonly string[];
}

/* ============================ errors ================================ */

export type AuthorizationErrorCode =
  | "bad-envelope"
  | "group-index-out-of-range"
  | "member-ghost"
  | "member-not-code-fix"
  | "malformed-scope-refs"
  | "duplicate-member"
  | "duplicate-record-id"
  | "empty-retained"
  | "non-canonical";

/* ==================== prefix integrity screen ======================= */

/** First id shared by two or more prefix records (append order), or
 * null when every id is unique. Cycle-5 (audit of the changes): the
 * builders screen the NEW id against the prefix but never screened
 * the prefix ITSELF — a prefix carrying two records under one id
 * resolves differently per consumer (the member fold takes the
 * FIRST same-id filing, `latestAuthorization` folds the LAST, and
 * drop/drop-consumption read acts by id alone), so one corrupted id
 * silently forks governance. Ids are the log's primary key (§14.3
 * log-then-act): one record, one id, across ALL kinds. */
function firstDuplicateId(prefix: readonly AuthorizePrefixRecord[]): string | null {
  const seen = new Set<string>();
  for (const r of prefix) {
    if (seen.has(r.id)) return r.id;
    seen.add(r.id);
  }
  return null;
}

/** The throw form the builders use: a duplicated id aborts the
 * mint/decision fail-closed ({@link AuthorizationArgsError} — no
 * record, ever). */
function requireUniqueIds(prefix: readonly AuthorizePrefixRecord[]): void {
  const dup = firstDuplicateId(prefix);
  if (dup !== null) {
    const n = prefix.reduce((c, r) => (r.id === dup ? c + 1 : c), 0);
    throw new AuthorizationArgsError(
      "duplicate-record-id",
      `prefix carries ${String(n)} records under id "${dup}" — ids are the log's primary key; refusing to guess which record governs`,
    );
  }
}

/** Report form for externally-supplied logs (the
 * {@link validateDropConsumption} precedent): every duplicated id
 * with its record count, in FIRST-APPEARANCE order of the id (audit
 * cycle-5 nit: the report order is the id's first appearance, not
 * its second occurrence — deterministic, and it matches the log);
 * `ok` means the
 * prefix's id set is unique across all record kinds. Callers own
 * the refusal channel. */
export function validatePrefixIntegrity(
  prefix: readonly AuthorizePrefixRecord[],
): { ok: boolean; errors: string[] } {
  const counts = new Map<string, number>();
  for (const r of prefix) {
    counts.set(r.id, (counts.get(r.id) ?? 0) + 1);
  }
  const errors: string[] = [];
  const reported = new Set<string>();
  for (const r of prefix) {
    const n = counts.get(r.id) ?? 0;
    if (n > 1 && !reported.has(r.id)) {
      reported.add(r.id);
      errors.push(`record id "${r.id}" appears ${String(n)} times in the prefix (one record, one id)`);
    }
  }
  return { ok: errors.length === 0, errors };
}

/** Caller/args faults, thrown from {@link revalidateAndAuthorize} /
 * {@link constructDispatchAuthorization} BEFORE any result — the
 * snapshot.ts precedent (`WaveStartArgsError`): a throw means no
 * record, ever. A refusal on SCOPE GROUNDS is NOT an error — it is
 * the `refused` outcome of {@link revalidateAndAuthorize}. */
export class AuthorizationArgsError extends Error {
  readonly code: AuthorizationErrorCode;
  constructor(code: AuthorizationErrorCode, message: string) {
    super(`authorize: ${message}`);
    this.name = "AuthorizationArgsError";
    this.code = code;
  }
}

/**
 * Canonical-domain ts screen (round-15c audit C-2): a finite ts can
 * still be outside `tre-canonical-json/1` (1e21, 2^53, 1e-7) — the
 * builders screened by `Number.isFinite` only and then let a raw
 * CanonError escape the digest path, breaking the module's
 * "a throw means no record, ever" named-error contract (the
 * snapshot.ts G5P-R0/R3 precedent). Screened with the canonizer
 * itself; a CanonError becomes the contractual
 * AuthorizationArgsError("non-canonical", ...) — the declared code
 * now has its producer.
 */
function demandCanonicalTs(ts: number, what: string): void {
  if (typeof ts !== "number" || !Number.isFinite(ts)) {
    throw new AuthorizationArgsError("bad-envelope", `${what} must be a finite number`);
  }
  try {
    canonicalValueToken(ts);
  } catch (e) {
    throw new AuthorizationArgsError("non-canonical", `${what} ${String(ts)} is outside the canonical numeric domain${e instanceof CanonError ? ` (${e.code})` : ""}`);
  }
}


/* =================== member disposition fold ======================== */

/** A member's CURRENT disposition, folded over the live prefix
 * (§14.14.5: "revalidates each member finding's CURRENT
 * disposition"). */
export type MemberDisposition =
  | { readonly state: "open" }
  | { readonly state: "closed"; readonly to: string; readonly updateId: string }
  | { readonly state: "held"; readonly holdId: string };

/** True iff a closure `to` value is a rejection (the mapping names
 * "closed, rejected, or held" — `rejected-*` rides out with its own
 * drop reason; all five closures drop the member either way). */
function isRejection(to: string): boolean {
  return to === "rejected-refuted" || to === "rejected-duplicate";
}

/** Fold one member's disposition over the prefix in append order:
 * the filing opens it, the LAST closing update closes it, the LAST
 * hold/lift decides holding. Absence of a filing is a ghost member —
 * the snapshot's membership invariant says one stands; the caller
 * refuses the dispatch as an integrity fault. */
export function memberDisposition(
  prefix: readonly AuthorizePrefixRecord[],
  findingId: string,
): MemberDisposition | { readonly state: "ghost" } {
  let filed = false;
  let closure: { to: string; updateId: string } | null = null;
  let held: string | null = null;
  for (const r of prefix) {
    switch (r.kind) {
      case "audit-finding":
        if (r.id === findingId) filed = true;
        break;
      case "audit-finding-update":
        if (r.findingId === findingId && r.to !== undefined && isClosedUpdateTo(r.to)) {
          closure = { to: r.to, updateId: r.id };
        }
        break;
      case "finding-hold":
        if (r.findingId === findingId) held = r.id;
        break;
      case "finding-hold-lift":
        if (r.findingId === findingId) held = null;
        break;
      default:
        break;
    }
  }
  if (!filed) return { state: "ghost" };
  if (closure !== null) return { state: "closed", to: closure.to, updateId: closure.updateId };
  if (held !== null) return { state: "held", holdId: held };
  return { state: "open" };
}

function isClosedUpdateTo(to: string): boolean {
  return (UPDATE_TO_CLOSED_SET as readonly string[]).includes(to);
}

/* ==================== skip events (drops) ============================ */

/** A drop is a SKIP EVENT (the supervisor records it; the snapshot is
 * never rewritten). `dispositionRecordId` names the log line that
 * made the member undispatchable — the event's evidence. */
export interface MemberDrop {
  readonly findingId: string;
  readonly reason: "closed" | "rejected" | "held";
  readonly dispositionRecordId: string;
}

/* ==================== retained-set scope function =================== */

/** RETAINED-SET SCOPE FUNCTION (§14.14.5 v6 c4-M14): the pre-∩
 * union over the retained members' scopeRefs — wildcard iff ANY
 * retained member is unscoped, else the canonical union. Exported
 * for the escape-gate's error reporting; the authorization flow uses
 * {@link revalidateAndAuthorize}. */
export function retainedSetScope(retainedScopeRefs: readonly (readonly string[])[]): CanonicalUnion {
  return canonicalUnion(retainedScopeRefs);
}

/* ===================== the revalidation flow ========================= */

export interface RevalidateArgs {
  /** the envelope the new authorization record carries (supervisor-
   * minted id — a conforming ULID; advisory ts; episode) */
  readonly id: string;
  readonly ts: number;
  readonly episodeId: string;
  /** the governing snapshot record (its `id` becomes `snapshotId` —
   * binding a dispatch to the snapshot the log attests to is the
   * caller's job via `snapshot.ts#checkDispatchSnapshotBinding`) */
  readonly snapshot: PartitionRecord;
  /** index into `snapshot.groups` */
  readonly groupIndex: number;
  /** §14.7 episode authority (prefix-form; adapter-built shape) */
  readonly authority: EpisodeAuthority;
}

export type ReauthorizeResult =
  | {
      readonly outcome: "authorized";
      readonly record: DispatchAuthorizationRecord;
      readonly scopeDigest: string;
      readonly dropped: readonly MemberDrop[];
    }
  | {
      readonly outcome: "skipped-whole";
      readonly dropped: readonly MemberDrop[];
    }
  | {
      readonly outcome: "refused";
      readonly reason: "scope-unauthorized" | "authority-clauses-excluded" | "empty-effective-scope";
      /** entries of the retained scope NO allow prefix covers (set
       * on `scope-unauthorized`) */
      readonly unauthorized?: readonly string[];
      /** allow clauses the intersection dropped whole — needs-owner
       * on ANY nonempty list (R13-2), whatever the branch */
      readonly excluded: readonly string[];
      readonly dropped: readonly MemberDrop[];
    };

/**
 * The GR-k dispatch sequence, pure: revalidate every group member
 * over the live prefix, drop closed/rejected/held (skip events),
 * re-run the retained-set scope function, intersect with episode
 * authority, and CONSTRUCT the `dispatch-authorization` record with
 * its id-bound `scopeDigest`. Returns the record for the caller to
 * APPEND (one per dispatch; a re-dispatch calls this again with a
 * fresh id — the latest in the prefix governs).
 *
 * Empty-after-drops ⇒ `skipped-whole` (NO record — nothing may be
 * authorized against an empty retained set). Scope refusal is the
 * `refused` outcome (needs-owner), never a silent narrowing or
 * widening; args and prefix integrity faults throw ({@link AuthorizationArgsError}).
 * The id must be fresh across the prefix, the episode must match the
 * snapshot, and each retained filing must carry an array of non-empty
 * scope strings (a filed empty array remains the unscoped wildcard).
 */
export function revalidateAndAuthorize(
  argsIn: RevalidateArgs,
  prefix: readonly AuthorizePrefixRecord[],
): ReauthorizeResult {
  // GE-5 fence: snapshot the args carrier once (typed refusal on a
  // hostile/null carrier instead of a raw TypeError).
  const args = snapshotFields<RevalidateArgs>(argsIn, ["id", "ts", "episodeId", "snapshot", "groupIndex", "authority"], "args");
  const { snapshot, groupIndex } = args;
  if (snapshot === null || typeof snapshot !== "object") {
    throw new AuthorizationArgsError("bad-envelope", "snapshot is required (a governing partition record)");
  }
  if (args.id === "" || args.episodeId === "") {
    throw new AuthorizationArgsError("bad-envelope", "id/ts/episodeId are required on the authorization envelope");
  }
  demandCanonicalTs(args.ts, "ts");
  if (args.episodeId !== snapshot.episodeId) {
    throw new AuthorizationArgsError("bad-envelope", "authorization episodeId must match the governing snapshot");
  }
  // HE-1 (finite confirmation): the PREFIX carrier is fenced like
  // args — a non-array prefix or a null/non-record entry refuses
  // TYPED here instead of raw TypeErrors at the first .some/.id read
  // (the escapes readablePrefix posture, authorize arm).
  const prefixGuarded = guardedPrefix(prefix, "revalidate");
  if (prefixGuarded.some((r) => r.id === args.id)) {
    throw new AuthorizationArgsError("bad-envelope", `authorization id "${args.id}" already exists in the prefix`);
  }
  // Cycle-5: the prefix itself must be a well-formed log — one
  // record, one id (see {@link validatePrefixIntegrity}). Checked
  // BEFORE the member fold: a forked-log prefix must never reach a
  // scope decision at all.
  requireUniqueIds(prefixGuarded);
  // HE class (nested carrier): the snapshot argument's groups are
  // read below — a null/non-array groups (or a non-object group)
  // refuses typed here instead of raw TypeErrors at .length/[i].
  if (!Array.isArray(snapshot.groups)) {
    throw new AuthorizationArgsError("bad-envelope", "snapshot.groups must be an array of groups");
  }
  if (!Number.isInteger(groupIndex) || groupIndex < 0 || groupIndex >= snapshot.groups.length) {
    throw new AuthorizationArgsError(
      "group-index-out-of-range",
      `groupIndex ${String(groupIndex)} names no group of snapshot "${snapshot.id}" (0..${String(snapshot.groups.length - 1)})`,
    );
  }
  const group = snapshot.groups[groupIndex]!;
  if (group === null || typeof group !== "object" || !Array.isArray(group.members)) {
    throw new AuthorizationArgsError("bad-envelope", "snapshot group is malformed (members must be an array)");
  }

  // 1. Revalidate each member's CURRENT disposition (schema:11381).
  const dropped: MemberDrop[] = [];
  const retained: AuthorizePrefixRecord[] = [];
  const seen = new Set<string>();
  for (const memberId of group.members) {
    if (seen.has(memberId)) {
      throw new AuthorizationArgsError(
        "duplicate-member",
        `member "${memberId}" appears twice in snapshot "${snapshot.id}" group ${String(groupIndex)}`,
      );
    }
    seen.add(memberId);
    const d = memberDisposition(prefixGuarded, memberId);
    if (d.state === "ghost") {
      // The snapshot invariant says every member was filed in the
      // fenced prefix; a ghost is an integrity fault, not a drop.
      throw new AuthorizationArgsError(
        "member-ghost",
        `member "${memberId}" has no filing in the prefix — refusing dispatch (log-then-act, §14.3)`,
      );
    }
    if (d.state === "closed") {
      dropped.push({ findingId: memberId, reason: isRejection(d.to) ? "rejected" : "closed", dispositionRecordId: d.updateId });
      continue;
    }
    if (d.state === "held") {
      dropped.push({ findingId: memberId, reason: "held", dispositionRecordId: d.holdId });
      continue;
    }
    // open: its filing must exist and be an open code-fix (2. below).
    const filing = prefixGuarded.find((r) => r.kind === "audit-finding" && r.id === memberId);
    if (filing === undefined || filing.route !== "code-fix") {
      throw new AuthorizationArgsError(
        "member-not-code-fix",
        `open member "${memberId}" is not an open code-fix filing in the prefix — needs-owner, never widened`,
      );
    }
    retained.push(filing);
  }

  // 2. Empty after drops ⇒ skipped whole (no record).
  if (retained.length === 0) {
    return { outcome: "skipped-whole", dropped };
  }

  // 3. Retained-set scope function ∩ §14.7 authority.
  // Cycle-4 (terra audit P1): the shape screen is the §14.14.1
  // validator itself — a non-empty-string check still admitted
  // glob/star entries (the internal wildcard marker as a FILED
  // entry: under a whole-episode authority the entry spelled "*"
  // minted a wildcard effective scope through a channel the
  // contract reserves for the empty ARRAY), `..` entries (which
  // canonicalPath retains and the effective scope then carried
  // verbatim, e.g. "src/../secret"), and root-canonicalizing
  // entries (union collapsed to the empty concrete set). Retained
  // filings are intake-validated; any entry failing that screen
  // here is log corruption — needs-owner, never widened. A filed
  // EMPTY ARRAY remains the documented unscoped wildcard.
  const scopes = retained.map((f) => {
    const v = validateScopeRefs(f.scopeRefs);
    if (!v.ok) {
      throw new AuthorizationArgsError(
        "malformed-scope-refs",
        `retained member "${f.id}" has malformed scopeRefs (code "${v.error.code}") — needs-owner, never widened`,
      );
    }
    return v.refs;
  });
  const union = retainedSetScope(scopes);
  // HE class: scope.ts's carrier refusal translates to this
  // door's typed contract (never a foreign error type).
  let inter: ReturnType<typeof intersectAuthority>;
  try {
    inter = intersectAuthority(union, args.authority);
  } catch (e) {
    throw new AuthorizationArgsError("bad-envelope", `authority carrier refused (${e instanceof Error ? e.name : "unknown"}) — intersectAuthority could not read it`);
  }
  // The precise refusal first: `ok:false` NAMES the unauthorized
  // entries (and R13-2 rides `excluded` out on this branch too);
  // an `ok:true` with dropped clauses is the narrower fault.
  if (!inter.ok) {
    return {
      outcome: "refused",
      reason: "scope-unauthorized",
      unauthorized: inter.unauthorized,
      excluded: inter.excluded,
      dropped,
    };
  }
  if (inter.excluded.length > 0) {
    return {
      outcome: "refused",
      reason: "authority-clauses-excluded",
      excluded: inter.excluded,
      dropped,
    };
  }
  if (inter.effective.length === 0) {
    // The authority covers nothing of the retained scope: absence of
    // authority is not permission — refuse, the owner is asked.
    return { outcome: "refused", reason: "empty-effective-scope", excluded: inter.excluded, dropped };
  }

  // 4. Build the record and its id-bound scope digest.
  const record = constructDispatchAuthorization({
    id: args.id,
    ts: args.ts,
    episodeId: args.episodeId,
    snapshotId: snapshot.id,
    groupIndex,
    retainedFindings: retained.map((f) => f.id),
    effectiveScope: [...inter.effective],
  });
  return { outcome: "authorized", record, scopeDigest: record.scopeDigest, dropped };
}

/* ===================== the record builder =========================== */

export interface AuthorizationFields {
  readonly id: string;
  readonly ts: number;
  readonly episodeId: string;
  readonly snapshotId: string;
  readonly groupIndex: number;
  readonly retainedFindings: readonly string[];
  readonly effectiveScope: readonly string[];
}

/**
 * Build a `dispatch-authorization` record from already-decided
 * fields (the shape door `revalidateAndAuthorize` passes through;
 * exported for callers that re-materialize a record, e.g. test
 * fixtures and the gate's re-append path). `scopeDigest` is computed
 * HERE — never supplied: `tre-scope-digest/1` over the record with
 * the `scopeDigest` field itself excluded (`canon.ts#digestExcluding`,
 * v6 c4-M5), the record id IN the digest input (id binding,
 * schema:10989). An empty `retainedFindings` is refused
 * (`empty-retained`): an empty group is SKIPPED, never authorized.
 */
/**
 * One-touch guarded field read (finite-confirmation GE-5 — the
 * authorize sibling of escapes' cycle-21 snapshotCarrier): each
 * named field is read EXACTLY ONCE under a guard; a throwing getter
 * or a revoked proxy refuses TYPED (AuthorizationArgsError), never
 * a raw escape, and check-and-mint see the same values (no second
 * read can swap a checked value for a minted different one).
 */
function snapshotFields<T>(carrier: unknown, keys: readonly string[], what: string): T {
  if (carrier === null || typeof carrier !== "object") {
    throw new AuthorizationArgsError("bad-envelope", `${what} carrier is required`);
  }
  const out: Record<string, unknown> = {};
  for (const k of keys) {
    let v: unknown;
    try {
      v = (carrier as Record<string, unknown>)[k];
    } catch {
      throw new AuthorizationArgsError("bad-envelope", `${what}.${k} is unreadable (throwing getter) — the builder refuses to mint on a carrier it cannot read (finite GE-5 fence)`);
    }
    // One-touch for array fields: read each element exactly once into
    // a fresh array NOW — later screens/mint must never re-read the
    // caller's carrier (GE-5 stateful-element cell: read#2 swapped
    // the minted value). Non-arrays pass through untouched.
    if (Array.isArray(v)) {
      const copy: unknown[] = [];
      try {
        for (let i = 0; i < v.length; i++) copy.push(v[i]);
      } catch {
        throw new AuthorizationArgsError("bad-envelope", `${what}.${k} elements are unreadable (throwing getter) — the builder refuses to mint on a carrier it cannot read (finite GE-5 fence)`);
      }
      // Preserve holes so dense screens still see them as holes.
      for (let i = 0; i < v.length; i++) {
        if (!(i in v)) delete copy[i];
      }
      out[k] = copy;
    } else {
      out[k] = v;
    }
  }
  return out as T;
}

/**
 * Prefix-carrier fence (finite HE class): authorize readers and
 * validators iterate the prefix carrier — a non-array prefix or a
 * non-record entry must refuse/report, never raw-throw. Readers
 * that return booleans treat an unreadable carrier as false (the
 * verifyScopeDigest posture); doors returning verdicts throw
 * typed AuthorizationArgsError.
 */
function guardedPrefix(prefix: unknown, what: string): readonly AuthorizePrefixRecord[] {
  if (!Array.isArray(prefix)) {
    throw new AuthorizationArgsError("bad-envelope", `${what} prefix must be an array of log records`);
  }
  for (const r of prefix) {
    if (r === null || typeof r !== "object" || typeof (r as { id?: unknown }).id !== "string") {
      throw new AuthorizationArgsError("bad-envelope", `${what} prefix contains a non-record entry (null or missing string id)`);
    }
  }
  return prefix as readonly AuthorizePrefixRecord[];
}

export function constructDispatchAuthorization(fieldsIn: AuthorizationFields): DispatchAuthorizationRecord {
  const F = snapshotFields<AuthorizationFields>(fieldsIn, ["id", "ts", "episodeId", "snapshotId", "groupIndex", "retainedFindings", "effectiveScope"], "fields");
  const fields = F;
  if (!isUlid(fields.id)) {
    throw new AuthorizationArgsError("bad-envelope", `authorization id "${fields.id}" is not a conforming ULID`);
  }
  demandCanonicalTs(fields.ts, "ts");
  // Round-15d solo audit: groupIndex must be in the canonical
  // domain too — 2^53 passed the integer screens and escaped as a
  // raw CanonError at the scopeDigest digest (the C-2 class).
  if (!Number.isInteger(fields.groupIndex) || fields.groupIndex < 0 || !canonicalNumberToken(fields.groupIndex)) {
    throw new AuthorizationArgsError(Number.isInteger(fields.groupIndex) && fields.groupIndex >= 0 ? "non-canonical" : "bad-envelope", "groupIndex must be a non-negative integer in the canonical domain");
  }
  if (!canonicalStringToken(fields.episodeId) || fields.episodeId === "" || !canonicalStringToken(fields.snapshotId) || fields.snapshotId === "") {
    throw new AuthorizationArgsError("bad-envelope", "episodeId and snapshotId are required (canonical string domain)");
  }
  // Round-15d: the arrays must be dense canonical strings — the
  // scopeDigest digest below refuses a lone surrogate with a raw
  // CanonError otherwise (the C-2 class), and a sparse retained list
  // mints a record its own validator could not re-read (E-1 class).
  if (!Array.isArray(fields.retainedFindings) || !denseCanonicalStrings(fields.retainedFindings)) {
    throw new AuthorizationArgsError("bad-envelope", "retainedFindings entries must be non-empty canonical strings (dense — no sparse holes)");
  }
  // Round-15e: construct/validator agreement — duplicates refused
  // here (the validator refuses them; minting them was the fork).
  if (new Set(fields.retainedFindings).size !== fields.retainedFindings.length) {
    throw new AuthorizationArgsError("bad-envelope", "retainedFindings contains duplicate ids");
  }
  if (!Array.isArray(fields.effectiveScope) || !denseCanonicalStrings(fields.effectiveScope)) {
    throw new AuthorizationArgsError("bad-envelope", "effectiveScope entries must be non-empty canonical strings (dense — no sparse holes)");
  }
  if (fields.retainedFindings.length === 0) {
    throw new AuthorizationArgsError(
      "empty-retained",
      "an empty retained set is SKIPPED WHOLE (§14.14.5) — never an authorization against nothing",
    );
  }
  if (fields.effectiveScope.length === 0) {
    throw new AuthorizationArgsError(
      "empty-retained",
      "an effective scope of [] authorizes nothing — refuse + needs-owner instead (§14.14.5 intersection rule)",
    );
  }
  const record: DispatchAuthorizationRecord = {
    schema: ENVELOPE_SCHEMA,
    id: fields.id,
    ts: fields.ts,
    episodeId: fields.episodeId,
    kind: "dispatch-authorization",
    snapshotId: fields.snapshotId,
    groupIndex: fields.groupIndex,
    retainedFindings: materializeDenseCanonicalStrings(fields.retainedFindings) ?? [],
    effectiveScope: materializeDenseCanonicalStrings(fields.effectiveScope) ?? [],
    scopeDigest: "",
  };
  // digestExcluding requires the field to EXIST; the placeholder is
  // never digested (it is the excluded member) and is then replaced
  // with the computed value — the standing record carries exactly
  // one scopeDigest, the one bound to its own id.
  // GE-3 (finite confirmation): total-size overflow at the digest
  // refuses TYPED (the door's contract is AuthorizationArgsError —
  // a raw CanonError escape breaks "a throw means no record, ever"
  // discipline; cf. FE-2 snapshot builder).
  let digest: string;
  try {
    digest = digestExcluding(record as unknown as Record<string, unknown>, "scopeDigest");
  } catch (e) {
    if (e instanceof CanonError && e.code === "over-cap") {
      throw new AuthorizationArgsError("non-canonical", "authorization record exceeds the canonical 1 MiB total-size cap");
    }
    throw e;
  }
  record.scopeDigest = digest;
  return record;
}

/**
 * Re-derive an authorization's `scopeDigest` from its own fields and
 * compare ({@link digestExcluding}, version `tre-scope-digest/1`).
 * True iff the record is internally consistent — the door the
 * §14.14.4 gate and replay verification call before trusting an
 * authorization's scope. A digest computed over a DIFFERENT record's
 * fields (or a tampered effectiveScope/retainedFindings/id) fails.
 */
export function verifyScopeDigest(rec: DispatchAuthorizationRecord): boolean {
  if (rec === null || typeof rec !== "object") return false;
  if (!isSha256Hex(rec.scopeDigest)) return false;
  try {
    return digestExcluding(rec as unknown as Record<string, unknown>, "scopeDigest") === rec.scopeDigest;
  } catch {
    return false;
  }
}

/* ==================== validation (shape door) ======================== */

/** The closed top-level field set of the wire record (§14.10.1
 * unknown-value rule). */
const AUTH_WIRE_FIELDS: readonly string[] = Object.freeze([
  "schema",
  "id",
  "ts",
  "episodeId",
  "taskId",
  "kind",
  "snapshotId",
  "groupIndex",
  "retainedFindings",
  "effectiveScope",
  "scopeDigest",
]);

/**
 * Shape validation for a standing `dispatch-authorization` record —
 * the never-throws door (the `validatePartitionRecord` precedent):
 * closed wire fields, envelope conformance, vocabularies, and the
 * scope-digest self-consistency. Chain rules (latest governs, drop
 * consumption) live in {@link authorizationStatus} /
 * {@link validateDropConsumption}, not in the shape.
 */


/**
 * Shape validation for a standing `dispatch-authorization` record —
 * the never-throws door (the `validatePartitionRecord` precedent):
 * closed wire fields, envelope conformance, vocabularies, and the
 * scope-digest self-consistency. Chain rules (latest governs, drop
 * consumption) live in {@link authorizationStatus} /
 * {@link validateDropConsumption}, not in the shape.
 */
export function validateDispatchAuthorizationRecord(
  rec: unknown,
): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!isPlainObjectCarrier(rec)) {
    return { ok: false, errors: ["wire shape: the supplied dispatch-authorization record is not a plain object"] };
  }
  const r = rec as Record<string, unknown>;
  // cycle-22 fence: isPlainObjectCarrier admits a Proxy whose
  // getPrototypeOf answers Object.prototype — enumeration and field
  // reads below run traps too; answer as a reported wire fault.
  try {
  for (const key of Object.keys(r)) {
    if (!AUTH_WIRE_FIELDS.includes(key)) {
      errors.push(`wire shape: unknown top-level field "${key}" on dispatch-authorization "${String(r.id)}"`);
    }
  }
  if (r.kind !== "dispatch-authorization") errors.push(`kind must be "dispatch-authorization", got ${String(r.kind)}`);
  if (r.schema !== ENVELOPE_SCHEMA) errors.push(`schema must be "${ENVELOPE_SCHEMA}"`);
  if (typeof r.id !== "string" || !isUlid(r.id)) errors.push(`id "${String(r.id)}" is not a conforming ULID`);
  if (typeof r.ts !== "number" || !Number.isFinite(r.ts) || !canonicalNumberToken(r.ts)) errors.push("ts must be a finite number in the canonical domain");
  if (!canonicalStringToken(r.episodeId) || r.episodeId === "") errors.push("episodeId is required (canonical string domain)");
  if (!canonicalStringToken(r.snapshotId) || r.snapshotId === "") errors.push("snapshotId is required (canonical string domain)");
  if (typeof r.groupIndex !== "number" || !Number.isInteger(r.groupIndex) || r.groupIndex < 0 || !canonicalNumberToken(r.groupIndex)) {
    errors.push("groupIndex must be a non-negative integer in the canonical domain");
  }
  if (!safeIsArray(r.retainedFindings) || r.retainedFindings.length === 0) {
    errors.push("retainedFindings must be a non-empty array (an empty group is skipped, never authorized)");
  } else if (!denseCanonicalStrings(r.retainedFindings)) {
    // Round-15d: holes skip Set/every checks (the E-1 class) and a
    // lone-surrogate entry cannot be digested — dense + canonical.
    errors.push("retainedFindings entries must be non-empty canonical strings (dense — no sparse holes)");
  } else if (new Set(r.retainedFindings).size !== r.retainedFindings.length) {
    errors.push("retainedFindings contains duplicate ids");
  }
  if (!safeIsArray(r.effectiveScope) || r.effectiveScope.length === 0) {
    errors.push("effectiveScope must be a non-empty array");
  } else if (!denseCanonicalStrings(r.effectiveScope)) {
    errors.push("effectiveScope entries must be non-empty canonical strings (dense — no sparse holes)");
  }
  if (r.taskId !== undefined && r.taskId !== null && (typeof r.taskId !== "string" || !canonicalStringToken(r.taskId))) {
    errors.push("taskId must be a canonical string or null when present");
  }
  if (typeof r.scopeDigest !== "string" || !isSha256Hex(r.scopeDigest)) {
    errors.push("scopeDigest must be 64-char lowercase sha256 hex");
  } else if (!verifyScopeDigest(r as unknown as DispatchAuthorizationRecord)) {
    errors.push(`scopeDigest does not re-derive from the record's own fields (id binding, v6 c4-M5) on "${String(r.id)}"`);
  }
  return { ok: errors.length === 0, errors };
  } catch {
    return { ok: false, errors: [...errors, "wire shape: the supplied dispatch-authorization record is an UNREADABLE carrier (a key enumeration or field getter threw — revoked proxy or hostile getter, cycle-22); refused fail closed"] };
  }
}

/* ===================== governance over the prefix ===================== */

/** The (snapshotId, groupIndex) a dispatch-authorization record
 * governs. */
export function authorizationKey(
  rec: AuthorizePrefixRecord,
): { snapshotId: string; groupIndex: number } | null {
  if (rec.kind !== "dispatch-authorization") return null;
  if (typeof rec.snapshotId !== "string" || typeof rec.groupIndex !== "number") return null;
  return { snapshotId: rec.snapshotId, groupIndex: rec.groupIndex };
}

/**
 * The LATEST dispatch-authorization for (snapshotId, groupIndex) in
 * append order — §14.14.5 "one authorization per dispatch … the
 * latest in the prefix governs". Null ⇒ the dispatch has no standing
 * authorization (log-then-act: refuse, §14.3).
 */
export function latestAuthorization(
  prefix: readonly AuthorizePrefixRecord[],
  snapshotId: string,
  groupIndex: number,
): AuthorizePrefixRecord | null {
  if (!Array.isArray(prefix)) return null;
  let latest: AuthorizePrefixRecord | null = null;
  for (const r of prefix) {
    const k = authorizationKey(r);
    if (k !== null && k.snapshotId === snapshotId && k.groupIndex === groupIndex) latest = r;
  }
  return latest;
}

export type AuthorizationStatus = "governing" | "superseded" | "dropped" | "absent";

/**
 * Governance state of an authorization id:
 *  - `"governing"` — latest for its key AND not dropped: dispatch,
 *    the §14.14.4 gate and the verdict scope check consume it;
 *  - `"superseded"` — a later authorization for the same key stands
 *    (re-dispatch re-appended — "the stale one authorizes nothing");
 *  - `"dropped"` — a `dispatch-authorization-drop` owner act names
 *    it (consumption-bound): it authorizes nothing after its drop;
 *  - `"absent"` — no such record in the prefix.
 * A record that is BOTH superseded and dropped reports `"dropped"`:
 * drop is the stronger, owner-stated fact.
 */
export function authorizationStatus(
  prefix: readonly AuthorizePrefixRecord[],
  authId: string,
): AuthorizationStatus {
  if (!Array.isArray(prefix)) return "absent";
  let found: AuthorizePrefixRecord | null = null;
  for (const r of prefix) {
    if (r === null || typeof r !== "object") continue;
    if (r.kind === "dispatch-authorization" && r.id === authId) found = r;
  }
  if (found === null) return "absent";
  const k = authorizationKey(found);
  if (k !== null && latestAuthorization(prefix, k.snapshotId, k.groupIndex)?.id === authId && !isDropped(prefix, authId)) {
    return "governing";
  }
  return isDropped(prefix, authId) ? "dropped" : "superseded";
}

/** Fold the drop acts (log order) over the prefix: TRUE iff a
 * `dispatch-authorization-drop` owner act names `authId`. */
function isDropped(prefix: readonly AuthorizePrefixRecord[], authId: string): boolean {
  return dropActs(prefix).some((a) => a.authorizationId === authId && a.digestValid);
}

interface DropAct {
  actId: string;
  authorizationId: string;
  /** GE-4: payloadDigest re-derivation result (false = tampered). */
  digestValid: boolean;
}

/** Extract every `dispatch-authorization-drop` act's payload binding
 * in append order, tolerant of malformed payloads (they are REPORTED
 * by {@link validateDropConsumption}, never thrown here). */
function dropActs(prefix: readonly AuthorizePrefixRecord[]): DropAct[] {
  const acts: DropAct[] = [];
  for (const r of prefix) {
    if (r.kind !== "owner-act" || r.op !== "dispatch-authorization-drop") continue;
    const p = r.payload as { authorizationId?: unknown } | null;
    // GE-4 (finite confirmation): a drop act whose payloadDigest
    // does not re-derive is FORGED — it must not kill a governing
    // authorization (the escapes fold's pairing discipline,
    // F1a: a digest that fails re-derivation pairs with NOTHING).
    // Malformed payloads (uncanonicalizable) also fail closed.
    let digestValid = false;
    try {
      const pd = (r as { payloadDigest?: unknown }).payloadDigest;
      digestValid = typeof pd === "string"
        && pd === ownerActPayloadDigest("dispatch-authorization-drop", r.payload);
    } catch {
      digestValid = false;
    }
    // HE-3 (drop arm): envelope must also be canonical-valued —
    // an unencodable act never consumes here either.
    if (digestValid) {
      // Present fields only (absent optionals are not non-canonical;
      // sessionRef absent ≡ null on the wire is NOT true — the act
      // envelope carries it explicitly; an absent sessionRef reads
      // as undefined → canonicalValue refuses → correctly uncounted,
      // matching the escapes GE-1 screen).
      const envSnapshot: Record<string, unknown> = {
        id: r.id, ts: r.ts, channel: r.channel,
      };
      const schemaF = (r as { schema?: unknown }).schema;
      if (schemaF !== undefined) envSnapshot.schema = schemaF;
      const srF = (r as { sessionRef?: unknown }).sessionRef;
      envSnapshot.sessionRef = srF === undefined ? null : srF;
      const effF = (r as { effectRecordIds?: unknown }).effectRecordIds;
      // HE-3 completion: effectRecordIds is a REQUIRED wire field —
      // its absence is non-canonical-by-omission, never a pass.
      if (effF === undefined) digestValid = false;
      else envSnapshot.effectRecordIds = effF;
      if (digestValid) digestValid = isCanonicalSized(envSnapshot);
    }
    acts.push({
      actId: r.id,
      authorizationId: typeof p?.authorizationId === "string" ? p.authorizationId : "",
      digestValid,
    });
  }
  return acts;
}

/**
 * Consumption one-for-one over the prefix (§14.10.3 consumption-bound
 * ops; §14.14.5 drop semantics):
 *  - every drop act's payload is exactly `{ authorizationId }` with a
 *    non-empty string (an empty/absent id is malformed — it came from
 *    the malformed-tolerant fold);
 *  - every named authorization EXISTS in the prefix — a drop naming
 *    a non-existent authorization is a DANGLING authorization: the
 *    one-act-one-record invariant is violated fail-closed;
 *  - each authorization is dropped AT MOST ONCE — a second drop is a
 *    double-spend of a consumed authorization.
 * Returns per-act errors; `ok` means the prefix's drop consumption is
 * well-formed (consumed one-for-one, nothing dangling).
 */
export function validateDropConsumption(
  prefixIn: readonly AuthorizePrefixRecord[],
): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  // HE class: a non-array carrier (incl. an iterable STRING, which
  // for-of would walk char-by-char into a vacuous ok:true) is a
  // reported refusal, never silent.
  if (!Array.isArray(prefixIn)) {
    return { ok: false, errors: ["prefix is not an array of log records — drop consumption cannot be validated"] };
  }
  const prefix = prefixIn;
  const authIds = new Set<string>();
  for (const r of prefix) {
    if (r.kind === "dispatch-authorization") authIds.add(r.id);
  }
  const droppedOnce = new Set<string>();
  for (const act of dropActs(prefix)) {
    if (!act.digestValid) {
      errors.push(`drop act "${act.actId}": payloadDigest does not re-derive from the payload (digest-mismatched — a forged drop never consumes, §14.10.3 F1a discipline)`);
      continue;
    }
    if (act.authorizationId === "") {
      errors.push(`drop act "${act.actId}": payload.authorizationId is missing or not a string`);
      continue;
    }
    if (!authIds.has(act.authorizationId)) {
      errors.push(
        `drop act "${act.actId}": authorizationId "${act.authorizationId}" names no dispatch-authorization in the prefix (dangling authorization — one act, one record)`,
      );
      continue;
    }
    if (droppedOnce.has(act.authorizationId)) {
      errors.push(
        `drop act "${act.actId}": authorization "${act.authorizationId}" is already consumed by an earlier drop (one-for-one consumption)`,
      );
      continue;
    }
    droppedOnce.add(act.authorizationId);
  }
  return { ok: errors.length === 0, errors };
}

/* ===================== owner-act digest ============================== */

/** The owner-act payload-digest domain-separation line (records.ts
 * :536 — `tre-canonical-json/1` over the payload, domain-separated
 * by `"tre-owner-act/1\n" + op + "\n"`). */
export const OWNER_ACT_DIGEST_VERSION = "tre-owner-act/1";

/**
 * `payloadDigest` for an `owner-act`:
 * `sha256( "tre-owner-act/1\n" + op + "\n" + canonicalValue(payload) )`
 * — the `canon.ts` canonicalizer underneath (NFC, byte-ordered keys,
 * the closed numeric domain), the op in the domain-separation so two
 * ops with equal payloads never collide.
 *
 * cycle-9 terra audit FIX (finding 2 BLOCKER): a WeakMap digest memo
 * keyed on payload object IDENTITY returns the OLD digest forever
 * once a caller mutates the payload in place (REPRO transcripted
 * twice: d(op,p) still equals the pre-mutation digest while
 * d(op,{...p}) — the true digest of the current content — differs;
 * the cached value no longer corresponds to p, for the lifetime of
 * p, and a getter that would now throw skips re-derivation too). The
 * append-only chain makes mutation *detectable after the fact*,
 * which is NOT the same as making an identity cache sound HERE: this
 * function is itself the re-derivation other checks use to disprove
 * tampering. Identity is not a sound cache key for a content-derived
 * digest, so the memo is REMOVED — re-derivation per call, exactly
 * as HEAD. The fold's quadratic-digest cost is removed instead by
 * the hoisted door context pairing ONCE per fold
 * ({@link buildFoldDoorContext} in escapes.ts), not by caching
 * across caller-mutable identities.
 */
export function ownerActPayloadDigest(op: string, payload: unknown): string {
  return sha256Hex(`${OWNER_ACT_DIGEST_VERSION}\n${op}\n${canonicalValue(payload)}`);
}

/* ===================== the drop op (builder) ========================== */

/** The closed payload of the `dispatch-authorization-drop` op
 * (schema:3780): exactly `{ authorizationId }`. */
export interface DispatchAuthorizationDropPayload {
  authorizationId: string;
}

export interface DropActEnvelope {
  /** the ACT's own id (supervisor/owner-minted conforming ULID) */
  readonly id: string;
  readonly ts: number;
  readonly episodeId: string;
  /** where the confirmation was collected (e.g. "tty:…") */
  readonly channel: string;
  readonly sessionRef: string | null;
}

/**
 * Build the `dispatch-authorization-drop` OWNER ACT. `authorizationId`
 * is first checked to exist in the prefix — a drop of a
 * non-existent authorization is refused HERE (the builder throws),
 * so no well-intentioned caller ever mints a dangling-authorization
 * act; the prefix-level {@link validateDropConsumption} still screens
 * externally-written logs fail-closed. The act's `effectRecordIds`
 * is the singleton `[authorizationId]`: the ONE effect of a drop is
 * the authorization it consumes (§14.10.3 effect binding — exactly
 * one id, exactly the member of the authorized group). The act id
 * must be fresh across the entire prefix, regardless of record kind.
 */
export function dropDispatchAuthorization(
  envIn: DropActEnvelope,
  authorizationId: string,
  prefix: readonly AuthorizePrefixRecord[],
): {
  kind: "owner-act";
  schema: typeof ENVELOPE_SCHEMA;
  id: string;
  ts: number;
  episodeId: string;
  op: "dispatch-authorization-drop";
  payload: DispatchAuthorizationDropPayload;
  payloadDigest: string;
  channel: string;
  sessionRef: string | null;
  effectRecordIds: string[];
} {
  // GE-5 fence: one-touch guarded snapshot (typed refusal on a
  // throwing carrier instead of a raw escape).
  const env = snapshotFields<DropActEnvelope>(envIn, ["id", "ts", "episodeId", "channel", "sessionRef"], "envelope");
  // HE-2 (finite confirmation): authorizationId is a payload
  // field — screened like every other (a surrogate id raw-threw
  // CanonError at the payload digest; a numeric id minted a dead
  // act its own validator refuses).
  if (!canonicalStringToken(authorizationId) || authorizationId === "") {
    throw new AuthorizationArgsError("bad-envelope", "authorizationId must be a non-empty canonical string");
  }
  if (!isUlid(env.id)) {
    throw new AuthorizationArgsError("bad-envelope", `owner-act id "${env.id}" is not a conforming ULID`);
  }
  if (!canonicalStringToken(env.episodeId) || env.episodeId === "" || !canonicalStringToken(env.channel) || env.channel === "") {
    throw new AuthorizationArgsError("bad-envelope", "ts/episodeId/channel are required on the act envelope (canonical string domain)");
  }
  // GE-1 (finite confirmation): undefined (explicit or missing
  // key) refuses typed — the minted act must never carry an
  // unencodable sessionRef (escapes requireFreshAct posture).
  if (env.sessionRef !== null && !canonicalStringToken(env.sessionRef)) {
    throw new AuthorizationArgsError("bad-envelope", "sessionRef must be a canonical string or null");
  }
  demandCanonicalTs(env.ts, "ts");
  // HE class: the prefix carrier is fenced like revalidate's.
  const prefixGuarded = guardedPrefix(prefix, "drop");
  if (prefixGuarded.some((r) => r.id === env.id)) {
    throw new AuthorizationArgsError("bad-envelope", `owner-act id "${env.id}" already exists in the prefix`);
  }
  // Cycle-5: same prefix-integrity screen as the authorization
  // builder — a drop act must never be minted against a forked log.
  requireUniqueIds(prefixGuarded);
  const exists = prefixGuarded.some((r) => r.kind === "dispatch-authorization" && r.id === authorizationId);
  if (!exists) {
    throw new AuthorizationArgsError(
      "bad-envelope",
      `authorizationId "${authorizationId}" names no dispatch-authorization in the prefix — a drop never mints a dangling authorization`,
    );
  }
  if (isDropped(prefixGuarded, authorizationId)) {
    throw new AuthorizationArgsError(
      "bad-envelope",
      `authorization "${authorizationId}" is already consumed by an earlier drop — one-for-one consumption`,
    );
  }
  const payload: DispatchAuthorizationDropPayload = { authorizationId };
  const act = {
    kind: "owner-act" as const,
    schema: ENVELOPE_SCHEMA,
    id: env.id,
    ts: env.ts,
    episodeId: env.episodeId,
    op: "dispatch-authorization-drop" as const,
    payload,
    payloadDigest: ownerActPayloadDigest("dispatch-authorization-drop", payload),
    channel: env.channel,
    sessionRef: env.sessionRef as string | null,
    effectRecordIds: [authorizationId],
  };
  // GE-2 (finite confirmation): whole-act total-size screen — the
  // drop door's NE-1/ME-3 sibling arms (episodeId+channel+
  // sessionRef sums) minted undigestible acts whose payloadDigest
  // still verified. Screen the assembled act, typed refusal.
  if (!isCanonicalSized(act)) {
    throw new AuthorizationArgsError("bad-envelope", "drop act record exceeds the canonical 1 MiB total-size cap (payload + envelope budget)");
  }
  return act;
}

/* =============== the fail-closed path predicate ====================== */

/**
 * Is `path` (a §14.14.3-canonical scope path, anchor stripped) inside
 * the authorization's EFFECTIVE scope? This is the predicate behind
 * "dropped members' paths are NOT authorized (a worker changing a
 * dropped member's file is a scope-escape, fail closed)": the
 * effective scope is built from RETAINED members only, so a dropped
 * member's file answers false. Directory prefixes cover their
 * subtrees; the wildcard marker `*` (only ever present as the whole
 * `["*"] ∩ authority` grant left standing by `intersectAuthority`)
 * covers everything. Fail-closed: a non-string / empty path is NOT
 * authorized.
 */
export function pathAuthorized(rec: DispatchAuthorizationRecord, path: string): boolean {
  if (rec === null || typeof rec !== "object" || !Array.isArray(rec.effectiveScope)) return false;
  if (typeof path !== "string" || path === "") return false;
  const p = path.normalize("NFC").split("#")[0] ?? "";
  for (const entry of rec.effectiveScope) {
    if (entry === "*") return true;
    if (p === entry || p.startsWith(entry + "/")) return true;
  }
  return false;
}
