/**
 * G5 step 1 — the MINIMAL active-tail lineage validator
 * (`deferral.ts#validateActiveTailCitation`, mapping C3-F2).
 *
 * Scope (mapping §"Implementation order inside G5", step 1): tail
 * resolution for ONE citation at admission time — a terminal outcome
 * (a filed finding's 3-key `originRef`, or an
 * `audit-filing-deferral-refusal`) is admitted ONLY if its
 * `viaDeferralId` names the ACTIVE chain tail. Step 8 EXTENDS this
 * module with generations, reset heads, races, and the laundering
 * cap (GR-l/m/n); NOTHING here pretends to be that:
 *  - NO generation/reset logic (a `resetOfLoopId` head is treated
 *    here as an ordinary chain member — the SUPERSEDED reading is
 *    step 8's `stale-deferral-lineage` rule, and inventing it early
 *    would fake the state machine);
 *  - NO boundary/quiesce consumption (G3, mapping Q5=A);
 *  - NO append-side serialization (the S5 writer's guarantee, TA-5).
 *
 * Purity: consumes a PLAIN record view (never fs, never the s5log
 * type — the producer passes the prefix slice it already holds).
 * EPISODE RULE (post-audit, cycle 3): the view CARRIES each record's
 * episodeId (it is on the wire Envelope) and BOTH entry points
 * enforce the schema's one-episode-per-chain rule — a view spanning
 * two episodes is a splice/corruption and refuses everything. The
 * producer additionally binds the view to the episode being drained
 * (`input.episodeId`), so foreign-episode lineage never reaches an
 * outcome (F1, audit of daee2af).
 * VIEW CONTRACT — WHOLE VIEW, not per-chain (cycle-3 audit of
 * d1fdae8, F2 pin): the one-episode rule is applied to the ENTIRE
 * supplied view, so a view carrying UNRELATED chains from different
 * episodes refuses too (availability cost accepted: the check is
 * cheap and fail-closed; producers hand ONE episode's slice). If
 * broader views ever become a use case, scope the rule to the
 * submission's members explicitly — do not let it erode silently.
 * API COMPAT (cycle-3 audit of d1fdae8, F3 correction): adding the
 * required `episodeId` to `DeferralChainEntry` and `TailCitation` IS
 * a breaking change for external TypeScript callers (they must
 * supply it) and for runtime-built plain-object views (missing/blank
 * episodeIds now refuse with `invalid-episode`, not admit — the
 * `undefined === undefined` bypass is closed). Within this repo the
 * only callers are updated; treat this module's signature as 2-field
 * required from here on.
 * Replay determinism: the tail is derived from the records ALONE
 * (schema:11152 "replay recomputes the tail deterministically
 * (whichever record landed is the tail)").
 */

import type { SubmissionDeferralRecord } from "../findings/records.js";

/** The minimal chain view: the record fields tail resolution reads.
 * Structurally satisfied by `SubmissionDeferralRecord` (the wire
 * shape, records.ts step 1); tests may hand plain objects. Array
 * ORDER is S5 append order (the log's truth — `ts` is advisory).
 * `episodeId` (cycle-3 audit of daee2af, F1): part of the wire
 * Envelope, now part of the VIEW — the validator enforces the
 * one-episode-per-chain rule instead of trusting the producer's
 * slicing, and the producer binds the view to the drained episode. */
export type DeferralChainEntry = Pick<
  SubmissionDeferralRecord,
  "id" | "receiptId" | "submissionId" | "deferralOf" | "episodeId"
>;

/** A terminal-outcome citation to validate: the 3-key lineage field
 * (`{origin:"intake", receiptId, viaDeferralId}`) plus the
 * submission the terminal record names. `episodeId` (cycle-3 audit
 * of daee2af, F1): the episode of the CITING terminal record — the
 * schema's one-episode-per-chain rule makes a citation crossing
 * episodes structurally invalid (`mixed-episode`). */
export interface TailCitation {
  episodeId: string;
  submissionId: string;
  receiptId: string;
  viaDeferralId: string;
}

export type TailCitationFailure =
  /** no deferral record with that id anywhere in the view — the
   * citation names a deferral that was never appended */
  | "no-such-deferral"
  /** the cited deferral belongs to a DIFFERENT submissionId — the
   * same cross-wiring class as a `deferralOf` naming another
   * submission's chain (schema:11128–11131) */
  | "submission-mismatch"
  /** the cited deferral's `receiptId` differs from the terminal
   * record's — lineage fields must agree end to end
   * (schema:11114–11118 "checkable end to end") */
  | "receipt-mismatch"
  /** a chain member has a `deferralOf` that names no earlier member
   * (or null on a NON-first record without exemption) — the chain
   * is malformed and no tail can be derived (fail closed) */
  | "chain-broken"
  /** two members name the same `deferralOf` — a branch; the schema
   * refuses branches at append (`deferral-branch`,
   * schema:11127–11131); seeing one in the view means the log is
   * corrupt and the tail is ambiguous (fail closed) */
  | "deferral-branch"
  /** F8 fix (audit cycle 1): a chain member whose `receiptId`
   * differs from the chain's ORIGINAL receipt — schema v11 c9-M13:
   * the deferral chain of a submission RETAINS the original receipt
   * (resets inherit it). A member naming a different receipt is a
   * cross-submission splice or a laundered chain; no tail may be
   * derived over it (fail closed) */
  | "chain-receipt-mismatch"
  /** the cited record is a chain member but NOT the tail — the
   * terminal record cites stale lineage (schema:11184
   * "viaDeferralId MUST name the chain TAIL … what is malformed is
   * a terminal record naming a NON-TAIL deferral") */
  | "not-tail"
  /** cycle-2 audit (deferral seam, probe P-M): TWO records ANYWHERE
   * in the view share one id — the unique-id invariant WITHIN the
   * supplied view is broken (a forked/corrupt slice). Cross-submission
   * duplicates shadow citations (the shadowed deferral becomes
   * permanently uncitable while the shadowing record may admit), so NO
   * citation is adjudicated over a duplicate-id view (fail closed — the
   * same class the `duplicate-record-id` screen closes in authorize.ts)
   * (cycle-3 audit F3: this screens the VIEW only — an id reused by a
   * non-deferral record, or a duplicate dropped by filtering, is the
   * log owner's global screen, not this module's) */
  | "duplicate-entry-id"
  /** cycle-3 audit (of d1fdae8, F1): an ENTRY carries no usable
   * episodeId (missing / non-string / blank) or the CITATION does —
   * the view or request is malformed. The TYPE requires the field
   * but types do not police plain JS objects at runtime, so the
   * validators check it (fail closed; `mixed-episode` may only be
   * reported over fully-episode-bearing views — report and
   * enforcement agree) */
  | "invalid-episode"
  /** cycle-3 audit (of daee2af, F1): the view spans TWO OR MORE
   * episodes — the schema's one-episode-per-chain rule is broken
   * (a splice or a mis-sliced prefix). Episode isolation is enforced
   * HERE, not assumed from the producer's slicing: no tail is
   * derived and no citation adjudicated over a mixed-episode view
   * (fail closed). The rule is WHOLE-VIEW by contract (cycle-3
   * audit F2 pin): a view carrying unrelated chains from different
   * episodes refuses too — producers hand ONE episode's slice, and
   * strictness is the safe direction */
  | "mixed-episode";

export type TailCitationResult =
  | { ok: true; tail: DeferralChainEntry }
  | { ok: false; reason: TailCitationFailure };

/** Report form for externally-supplied views (the
 * `validatePrefixIntegrity` precedent in authorize.ts): every
 * duplicated id with its entry count, in FIRST-APPEARANCE order of
 * the id; PLUS the episode rules — `ok` means the view's id set is
 * unique across ALL submissions, EVERY entry carries a usable
 * (non-blank string) episodeId, AND the view stays inside ONE
 * episode. Kept in lockstep with the entry points' checks (an
 * unusable episodeId is reported as such, never miscounted as a
 * second episode — cycle-3 audit of d1fdae8, F1). Callers owning an
 * S5 read can screen a prefix slice before handing it to the citable
 * entry points. */
export function validateDeferralViewIntegrity(
  entries: readonly DeferralChainEntry[],
): { ok: true } | { ok: false; errors: string[] } {
  const counts = new Map<string, number>();
  const episodes = new Set<string>();
  let invalidEpisodes = 0;
  for (const e of entries) {
    counts.set(e.id, (counts.get(e.id) ?? 0) + 1);
    if (isUsableEpisode(e.episodeId)) episodes.add(e.episodeId);
    else invalidEpisodes++;
  }
  const errors: string[] = [];
  for (const [id, n] of counts) {
    if (n > 1) errors.push(`deferral id "${id}" appears ${n} times in the view (one record, one id)`);
  }
  if (invalidEpisodes > 0) {
    errors.push(`${invalidEpisodes} entr${invalidEpisodes === 1 ? "y has" : "ies have"} no usable episodeId (non-blank string required)`);
  }
  if (episodes.size > 1) {
    errors.push(`the view spans ${episodes.size} episodes (${[...episodes].join(", ")}) — one deferral chain lives in ONE episode`);
  }
  return errors.length === 0 ? { ok: true } : { ok: false, errors };
}

/** Throw form is N/A here (this module reports, never throws — the
 * fail-closed channel is the union reason); the check form used by
 * both entry points. */
function hasDuplicateEntryIds(entries: readonly DeferralChainEntry[]): boolean {
  const seen = new Set<string>();
  for (const e of entries) {
    if (seen.has(e.id)) return true;
    seen.add(e.id);
  }
  return false;
}

/** Cycle-3 audit (of daee2af, F1): the view must stay inside ONE
 * episode — the schema's one-episode-per-chain rule, enforced here
 * rather than assumed from the producer's slicing. A cross-episode
 * splice of SAME-submission records would otherwise derive a tail
 * from foreign-episode lineage.
 * (Cycle-3 audit of d1fdae8, F1): the FIRST-entry check uses an
 * explicit index, NOT `undefined` as a sentinel — a missing
 * episodeId used to poison the comparison (the sentinel swallowed
 * the first entry and a chain starting with an episode-less record
 * sailed through). Call `hasInvalidEpisode` FIRST: this function
 * assumes every entry carries a real string episodeId. */
function spansMultipleEpisodes(entries: readonly DeferralChainEntry[]): boolean {
  for (let i = 1; i < entries.length; i++) {
    if (entries[i]!.episodeId !== entries[0]!.episodeId) return true;
  }
  return false;
}

/** Cycle-3 audit (of d1fdae8, F1): episode fields are CHECKED at
 * runtime, not just typed — the `episodeId` on entries (and on a
 * citation) must be a non-blank string before any episode logic
 * runs. `undefined === undefined` passing the citation bind and an
 * absent field aliasing the "first entry" sentinel are both closed
 * here.
 * (Cycle-4 audit of d978bb9, F1): BLANK means blank — a
 * whitespace-only id (" ", "\t\n") is as unusable as "" (the
 * previous length check admitted it while the docs said blank
 * refuses). Ids are compared by strict equality; trim only decides
 * USABILITY, never aliases two different ids. */
function isUsableEpisode(value: string | undefined): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/** Report-form counterpart of hasInvalidEpisode (kept in lockstep —
 * validateDeferralViewIntegrity flags what the entry points refuse
 * so the two never disagree). */
function hasInvalidEpisode(entries: readonly DeferralChainEntry[]): boolean {
  return entries.some((e) => !isUsableEpisode(e.episodeId));
}

/**
 * Resolve the chain (linear path) for one submission over the view,
 * in append order. Failures are structural: a broken or branched
 * chain has NO derivable tail (fail closed — the caller refuses).
 * `originalReceiptId` (F8, audit cycle 1): when supplied, EVERY
 * chain member must carry it — the chain of a submission retains
 * the original receipt across deferrals/resets (schema v11 c9-M13),
 * so a member naming any other receipt splices foreign lineage in.
 */
export function resolveChain(
  entries: readonly DeferralChainEntry[],
  submissionId: string,
  originalReceiptId?: string,
): { ok: true; chain: DeferralChainEntry[]; tail: DeferralChainEntry } | { ok: false; reason: "chain-broken" | "deferral-branch" | "chain-receipt-mismatch" | "duplicate-entry-id" | "mixed-episode" | "invalid-episode" } {
  // Cycle-2 audit (P-M): the WHOLE view's ids must be unique — a
  // duplicate anywhere forks the view (S5's unique-id invariant
  // WITHIN this view; an ID also used by a non-deferral record is
  // outside this module's scope — the log owner screens globally),
  // and cross-submission duplicates shadow citations. Checked on the
  // full view, not just this submission's filtered members.
  if (hasDuplicateEntryIds(entries)) {
    return { ok: false, reason: "duplicate-entry-id" };
  }
  // Cycle-3 audit of d1fdae8 (F1): every entry's episodeId is a
  // real string BEFORE episode logic — malformed views refuse.
  if (hasInvalidEpisode(entries)) {
    return { ok: false, reason: "invalid-episode" };
  }
  // Cycle-3 audit (F1): one episode per chain — a mixed-episode
  // view is a splice, never a log prefix.
  if (spansMultipleEpisodes(entries)) {
    return { ok: false, reason: "mixed-episode" };
  }
  // Members in append order; ids unique in a log, but defend the
  // view contract: duplicate ids ⇒ ambiguous ⇒ broken.
  const members: DeferralChainEntry[] = [];
  const byId = new Map<string, DeferralChainEntry>();
  for (const e of entries) {
    if (e.submissionId !== submissionId) continue;
    if (originalReceiptId !== undefined && e.receiptId !== originalReceiptId) {
      return { ok: false, reason: "chain-receipt-mismatch" };
    }
    if (byId.has(e.id)) return { ok: false, reason: "chain-broken" };
    byId.set(e.id, e);
    members.push(e);
  }
  if (members.length === 0) return { ok: false, reason: "chain-broken" };

  // Predecessor bookkeeping: every non-first member must name an
  // EARLIER member (append order), and no predecessor may be named
  // twice. `deferralOf: null` is legal only for the FIRST member
  // (step 8 adds the reset-head exemption with resetOfLoopId).
  const seen = new Set<string>();
  const childCount = new Map<string, number>();
  for (const e of members) {
    if (e.deferralOf === null) {
      if (seen.size > 0) return { ok: false, reason: "chain-broken" };
    } else {
      const parent = byId.get(e.deferralOf);
      // A predecessor must be an earlier member of THIS chain (a
      // `deferralOf` of a different submission, a missing id, or a
      // forward reference all mean the view cannot be a log prefix).
      if (parent === undefined || !seen.has(e.deferralOf)) {
        return { ok: false, reason: "chain-broken" };
      }
      childCount.set(e.deferralOf, (childCount.get(e.deferralOf) ?? 0) + 1);
      if (childCount.get(e.deferralOf)! > 1) {
        return { ok: false, reason: "deferral-branch" };
      }
    }
    seen.add(e.id);
  }
  // Linear + acyclic (each node one parent, parents strictly
  // earlier): the tail is the unique node no member names.
  // G5P-R9-4 fix (audit round-9 F4, dead code): the loop below is
  // the operative leaf computation; the old O(n²) tail-walk here was
  // fully overwritten by it and never decided anything — removed.
  const roots = members.filter((e) => e.deferralOf === null);
  if (roots.length !== 1) return { ok: false, reason: "chain-broken" };
  // Linear + acyclic (each node one parent, parents strictly
  // earlier): the tail is the unique member no other member
  // extends (exactly one leaf in a linear chain).
  const leaves = members.filter((e) => !childCount.has(e.id));
  if (leaves.length !== 1) return { ok: false, reason: "chain-broken" };
  return { ok: true, chain: members, tail: leaves[0]! };
}

/**
 * The minimal active-tail lineage check (C3-F2): a terminal outcome
 * naming `viaDeferralId` is admitted ONLY if the id names the ACTIVE
 * tail of the submission's chain in the given prefix view. Both
 * shapes carry the same field position (the filed finding's
 * `originRef.viaDeferralId`, the deferral refusal's
 * `originRef.viaDeferralId`) — this validates one citation for
 * either.
 */
export function validateActiveTailCitation(
  citation: TailCitation,
  entries: readonly DeferralChainEntry[],
): TailCitationResult {
  // Fail closed BEFORE adjudication (cycle-2 audit, P-M): over a
  // duplicate-id view even a correct citation is indeterminate
  // (find() may hit the shadowing record — a genuine tail can
  // return a misleading "submission-mismatch" while the shadowing
  // foreign record admits). Screen the view first, in every case.
  if (hasDuplicateEntryIds(entries)) {
    return { ok: false, reason: "duplicate-entry-id" };
  }
  // Cycle-3 audit of d1fdae8 (F1): the citation AND every entry
  // carry a usable episodeId before episode logic runs (types do
  // not police plain JS objects — `undefined === undefined` used to
  // pass the citation bind).
  if (!isUsableEpisode(citation.episodeId)) {
    return { ok: false, reason: "invalid-episode" };
  }
  if (hasInvalidEpisode(entries)) {
    return { ok: false, reason: "invalid-episode" };
  }
  // Cycle-3 audit (F1): the view is one episode (schema's rule,
  // enforced not assumed), and the CITING terminal record lives in
  // that same episode — a citation reaching across episodes names
  // foreign lineage and refuses.
  if (spansMultipleEpisodes(entries)) {
    return { ok: false, reason: "mixed-episode" };
  }
  if (entries.length > 0 && entries[0]!.episodeId !== citation.episodeId) {
    return { ok: false, reason: "mixed-episode" };
  }
  const cited = entries.find((e) => e.id === citation.viaDeferralId);
  if (cited === undefined) return { ok: false, reason: "no-such-deferral" };
  if (cited.submissionId !== citation.submissionId) {
    return { ok: false, reason: "submission-mismatch" };
  }
  if (cited.receiptId !== citation.receiptId) {
    return { ok: false, reason: "receipt-mismatch" };
  }
  const chain = resolveChain(entries, citation.submissionId, citation.receiptId);
  if (chain.ok === false) return { ok: false, reason: chain.reason };
  if (chain.tail.id !== cited.id) return { ok: false, reason: "not-tail" };
  return { ok: true, tail: chain.tail };
}
