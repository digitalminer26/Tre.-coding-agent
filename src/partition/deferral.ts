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

import type { DeferralLoopRecord, SubmissionDeferralRecord } from "../findings/records.js";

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
> & {
  /** Step 8 (GR-l/m): non-null ONLY on a reset head; absent on
   * minimal step-1 views (read as null — generation 0). */
  readonly resetOfLoopId?: string | null;
};

/** The reset-head link of one entry (absent field = null). */
function resetOf(e: DeferralChainEntry): string | null {
  const v = (e as { resetOfLoopId?: unknown }).resetOfLoopId;
  return typeof v === "string" && v !== "" ? v : null;
}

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
  /** Step 8 (GR-l, v16 stale-direction invalidation): the cited
   * record is the tail of a SUPERSEDED generation — a reset head
   * landed after it, so its lineage is stale and a terminal
   * outcome citing it is refused (the obligation rides the ACTIVE
   * generation's tail). Distinct from same-generation `not-tail`
   * so replay/audit can tell a cross-generation stale citation
   * from an ordinary mid-chain one. */
  | "stale-deferral-lineage"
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
  // twice. `deferralOf: null` is legal for the FIRST member (gen 0
  // head) and for a RESET HEAD (step 8 GR-l: deferralOf:null +
  // resetOfLoopId naming its loop record — a new generation root);
  // every other member names its predecessor. Roots per generation
  // derive the segment structure checked below.
  const seen = new Set<string>();
  const childCount = new Map<string, number>();
  const resetsSeen = new Set<string>();
  for (const e of members) {
    if (e.deferralOf === null) {
      const rst = resetOf(e);
      if (rst !== null) {
        // reset head: at most ONE per loop record (schema v16/v17)
        if (resetsSeen.has(rst)) return { ok: false, reason: "deferral-branch" };
        resetsSeen.add(rst);
      } else if (seen.size > 0) {
        return { ok: false, reason: "chain-broken" };
      }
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
  // Generation structure (step 8 GR-l): segments are maximal runs
  // delimited by reset heads. Each segment must be a linear path
  // with exactly one leaf; overall there is exactly one terminal
  // leaf (the ACTIVE tail — the last member's segment). A segment
  // whose leaf is extended by nobody but is followed by a reset
  // head is a closed prior generation (its tail is superseded).
  const roots = members.filter((e) => e.deferralOf === null);
  if (roots.length === 0) return { ok: false, reason: "chain-broken" };
  // Every non-root's parent must be IN ITS OWN segment: a member
  // naming a predecessor from a prior generation splices segments.
  {
    const segOf = new Map<string, number>();
    let seg = -1;
    for (const e of members) {
      if (e.deferralOf === null) seg++;
      segOf.set(e.id, seg);
      if (e.deferralOf !== null && segOf.get(e.deferralOf) !== seg) {
        return { ok: false, reason: "chain-broken" };
      }
    }
  }
  // Linear + acyclic (each node one parent, parents strictly
  // earlier): the ACTIVE tail is the LAST member (append order);
  // it must be a leaf. Prior segment leaves are closed
  // generations (superseded tails — cited only to be refused as
  // stale-deferral-lineage by validateActiveTailCitation).
  const last = members[members.length - 1]!;
  if (childCount.has(last.id)) return { ok: false, reason: "chain-broken" };
  return { ok: true, chain: members, tail: last };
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
  if (chain.tail.id !== cited.id) {
    // Step 8 (GR-l stale-direction invalidation): a cited record
    // that is the tail of a SUPERSEDED generation (a later reset
    // head exists in the chain) is stale lineage, distinct from
    // an ordinary mid-chain citation.
    const citedIdx = chain.chain.findIndex((e) => e.id === cited.id);
    const hasLaterReset = chain.chain.slice(citedIdx + 1).some((e) => resetOf(e) !== null);
    return { ok: false, reason: hasLaterReset ? "stale-deferral-lineage" : "not-tail" };
  }
  return { ok: true, tail: chain.tail };
}

/* ================= G5 step 8 — generations, loop/cap, fold =================
 *
 * Step 8 extends the step-1 minimal validator above with the full
 * GR-l/m/n surface (docs/11 §14.14.5; mapping rows l/m/n):
 *  - generation machinery: reset heads (`resetOfLoopId`), one per
 *    loop record; ACTIVE generation = the segment containing the
 *    latest appended member; ACTIVE TAIL = its tail;
 *    `stale-deferral-lineage` for citations of superseded tails;
 *  - the laundering cap: `deferralRecordsSince(resetOfLoopId)` —
 *    ONE counter, records since the last reset head, bound
 *    `maxConfirmingCycles + 1`; `deferral-loop` record is the SOLE
 *    trigger of the frozen state (replay derives the freeze from
 *    the record, never by counting);
 *  - the two exits + `close-terminal-outcome` direction;
 *  - settlement: an early terminal outcome satisfies every ACTIVE
 *    generation window simultaneously; a forward settlement after
 *    tail finalization (no reset head) settles the obligation
 *    without altering the finalized boundary;
 *  - the clean-predicate inputs (GR-n): `owedWorkInWindow`,
 *    `blocksClean`, standing-note derivation — over the DERIVED
 *    receipt state, never deferral-record counts.
 * Boundary/quiesce CONSUMPTION stays G3 (mapping Q5=A): this module
 * derives state and validates appends; it appends nothing.
 */

/** The wide fold view: the deferral record plus the fields the
 * generation/cap machinery reads. Structurally satisfied by
 * `SubmissionDeferralRecord`; tests hand plain objects. */
export interface DeferralFoldEntry extends DeferralChainEntry {
  readonly windowOf?: { readonly cycle?: unknown; readonly partitionId?: unknown } | null;
}

/** The loop record as the fold reads it (structural subset of
 * `DeferralLoopRecord`). */
export interface DeferralLoopEntry {
  readonly id: string;
  readonly submissionId: string;
  readonly chainTipId: string;
  readonly limit: number;
  readonly receiptId: string;
  readonly episodeId?: string;
}

/** A loop disposition act (`deferral-loop-disposition` owner op,
 * §14.10.3 closed payload) as the fold reads it. */
export interface LoopDispositionEntry {
  readonly id: string;
  readonly loopRecordId: string;
  readonly decision: string;
  readonly newWindowId?: string | null;
  readonly episodeId?: string;
}

/** Closed disposition vocabulary (GR-m two exits; the retired
 * force-file/force-refuse/reset-chain-with-new-window spellings
 * are refused at the shape door — never coerced). */
export const LOOP_DECISION_CLOSED_SET = Object.freeze([
  "close-terminal-outcome",
  "grant-new-window",
  "waive-receipt",
] as const);
export type LoopDecision = (typeof LOOP_DECISION_CLOSED_SET)[number];

/** Retired cap-exit vocabulary (schema v11): recognized ONLY to be
 * refused explicitly (`gr-m-retired-vocabulary-refused`). */
export const RETIRED_LOOP_DECISIONS = Object.freeze([
  "force-file",
  "force-refuse",
  "reset-chain-with-new-window",
] as const);

export type LoopDispositionFailure =
  | "retired-vocabulary"
  | "unknown-decision"
  | "missing-new-window"
  | "unexpected-new-window";

export function validateLoopDispositionShape(
  d: LoopDispositionEntry,
): { ok: true } | { ok: false; reason: LoopDispositionFailure } {
  const decision = (d as { decision?: unknown }).decision;
  if (typeof decision === "string" && (RETIRED_LOOP_DECISIONS as readonly string[]).includes(decision)) {
    return { ok: false, reason: "retired-vocabulary" };
  }
  if (typeof decision !== "string" || !(LOOP_DECISION_CLOSED_SET as readonly string[]).includes(decision)) {
    return { ok: false, reason: "unknown-decision" };
  }
  const nw = (d as { newWindowId?: unknown }).newWindowId;
  if (decision === "grant-new-window") {
    if (typeof nw !== "string" || nw === "") return { ok: false, reason: "missing-new-window" };
  } else if (nw !== null && nw !== undefined) {
    return { ok: false, reason: "unexpected-new-window" };
  }
  return { ok: true };
}

/** The derived state of ONE reset head's consumed loop record in
 * the fold (named for the loop record it discharges): closed by
 * terminal outcome, waived, or reset. */
export interface LoopRecordState {
  readonly loop: DeferralLoopEntry;
  readonly disposition: LoopDecision | null;
  readonly dischargedByTerminal: boolean;
  readonly waived: boolean;
}

/** One generation segment of a submission's chain (append order). */
export interface DeferralGeneration {
  readonly index: number;
  /** head member (gen 0: deferralOf null, no resetOfLoopId) */
  readonly head: DeferralChainEntry;
  readonly members: readonly DeferralChainEntry[];
  /** segment tail (last member) */
  readonly tail: DeferralChainEntry;
  readonly resetOfLoopId: string | null;
}

/** Segment a resolved chain into generations (append order).
 * Precondition: resolveChain succeeded (linear, parents earlier). */
export function segmentGenerations(chain: readonly DeferralChainEntry[]): DeferralGeneration[] {
  const gens: DeferralGeneration[] = [];
  let current: DeferralChainEntry[] = [];
  for (const e of chain) {
    if (e.deferralOf === null && current.length > 0) {
      gens.push(makeGen(gens.length, current));
      current = [];
    }
    current.push(e);
  }
  if (current.length > 0) gens.push(makeGen(gens.length, current));
  return gens;
}

function makeGen(index: number, members: DeferralChainEntry[]): DeferralGeneration {
  const head = members[0]!;
  return { index, head, members, tail: members[members.length - 1]!, resetOfLoopId: resetOf(head) };
}

/** Records since the last reset head (GR-m ONE counter): members
 * of the ACTIVE generation (the head counts as 1). Prior
 * generations never re-arm the counter. */
export function deferralRecordsSince(
  chain: readonly DeferralChainEntry[],
): number {
  const gens = segmentGenerations(chain);
  return gens.length === 0 ? 0 : gens[gens.length - 1]!.members.length;
}

export type ReceiptDerivedState =
  | { readonly state: "open" }
  | {
      readonly state: "deferred";
      /** the ACTIVE tail's window cycle (null when window unknown) */
      readonly activeWindowCycle: number | null;
      /** records since the last reset head (the cap counter) */
      readonly recordsSinceReset: number;
      /** a deferral-loop record stands undispositioned (frozen) */
      readonly frozen: boolean;
      readonly frozenLoopId: string | null;
      /** settled by a terminal outcome / waiver (terminal) */
      readonly settled: boolean;
    }
  | { readonly state: "terminal"; readonly outcome: "filed" | "refused"; readonly waived: boolean };

export interface ReceiptFoldInput {
  readonly chain: readonly DeferralChainEntry[];
  readonly loops: readonly DeferralLoopEntry[];
  readonly dispositions: readonly LoopDispositionEntry[];
  /** terminal outcome landed for this receipt (filed XOR refused);
   * `viaDeferralId` must name the ACTIVE tail — validated by
   * `settleForward`/the caller via validateActiveTailCitation */
  readonly terminal: { readonly outcome: "filed" | "refused"; readonly viaDeferralId: string; readonly waived?: boolean } | null;
}

/** Derive one receipt's state by folding its chain + loop records
 * + dispositions + terminal outcome (append order is the truth;
 * the fold consumes them in the order supplied, which producers
 * derive from one prefix). Fail-closed: a broken chain derives
 * `open` ONLY when no deferral exists at all; any structural
 * fault derives deferred-with-frozen=false but callers must
 * screen with resolveChain first (this fold assumes linear input
 * and reads defensively). */
export function deriveReceiptState(input: ReceiptFoldInput): ReceiptDerivedState {
  const { chain, loops, dispositions, terminal } = input;
  if (chain.length === 0) {
    return terminal !== null
      ? { state: "terminal", outcome: terminal.outcome, waived: terminal.waived === true }
      : { state: "open" };
  }
  if (terminal !== null) {
    return { state: "terminal", outcome: terminal.outcome, waived: terminal.waived === true };
  }
  const gens = segmentGenerations(chain);
  const active = gens[gens.length - 1]!;
  // Frozen iff the ACTIVE generation has an undispositioned loop
  // record whose chainTip names a member of the active generation
  // (a prior generation's loop never re-arms — GR-l race (iii)).
  const activeIds = new Set(active.members.map((e) => e.id));
  let frozenLoopId: string | null = null;
  for (const loop of loops) {
    if (!activeIds.has(loop.chainTipId)) continue;
    const disp = dispositions.find((d) => d.loopRecordId === loop.id);
    if (disp === undefined) frozenLoopId = loop.id;
  }
  const tailWin = (active.tail as DeferralFoldEntry).windowOf?.cycle;
  return {
    state: "deferred",
    activeWindowCycle: typeof tailWin === "number" && Number.isInteger(tailWin) ? tailWin : null,
    recordsSinceReset: active.members.length,
    frozen: frozenLoopId !== null,
    frozenLoopId,
    settled: false,
  };
}

/** Uncapped chain length the NEXT successor would reach, and the
 * cap verdict (GR-m): a successor whose append would make
 * `deferralRecordsSince(resetOfLoopId) > maxConfirmingCycles + 1`
 * is REFUSED at append (the deferral-loop record is appended in
 * the same critical section — the sole trigger). */
export function capVerdictForSuccessor(
  chain: readonly DeferralChainEntry[],
  maxConfirmingCycles: number,
): { wouldExceed: boolean; recordsSinceReset: number; limit: number } {
  const limit = maxConfirmingCycles + 1;
  const since = deferralRecordsSince(chain);
  return { wouldExceed: since + 1 > limit, recordsSinceReset: since, limit };
}

/* ================= append validation (the append-side doors) ================= */

export type DeferralAppendFailure =
  | "bad-shape"
  | "receipt-mismatch"
  | "submission-mismatch"
  | "deferral-branch"
  | "chain-broken"
  | "backwards-window"
  | "same-window"
  | "terminal-receipt"
  | "frozen-chain"
  | "cap-exceeded"
  | "reset-head-violation"
  | "cross-episode";

export type DeferralAppendResult =
  | { ok: true }
  | { ok: false; reason: DeferralAppendFailure };

/** Extract a member's window cycle from the wide view (null when
 * the field is absent/malformed — minimal step-1 views carry no
 * window and skip window-order checks). */
function windowCycleOf(e: DeferralChainEntry): number | null {
  const w = (e as DeferralFoldEntry).windowOf?.cycle;
  return typeof w === "number" && Number.isInteger(w) && w >= 0 ? w : null;
}

/**
 * Validate appending `candidate` as the next deferral of its
 * submission, over the prefix view (chain entries + loop records
 * + dispositions + receipt terminality). Pure — the S5 critical
 * section is the caller's lock (TA-5); this validates the append
 * decision inside it. Rules (GR-l/m):
 *  - receiptId immutable across the chain (original receipt);
 *  - head: deferralOf:null ONLY as first member, or a reset head
 *    (resetOfLoopId naming an undispositioned-or-granted loop
 *    record, at most one head per loop record);
 *  - successor: deferralOf names the ACTIVE tail; no branch;
 *  - window strictly later than the predecessor's (when windows
 *    are carried);
 *  - frozen chain (undispositioned loop record on the active
 *    generation) refuses ALL appends (`frozen-chain`);
 *  - cap: a successor making records-since-reset exceed
 *    `maxConfirmingCycles + 1` refuses (`cap-exceeded` — the
 *    caller appends the deferral-loop record in the same section);
 *  - a terminal receipt never gains a successor.
 */
export function validateDeferralAppend(args: {
  readonly candidate: DeferralChainEntry;
  readonly entries: readonly DeferralChainEntry[];
  readonly loops: readonly DeferralLoopEntry[];
  readonly dispositions: readonly LoopDispositionEntry[];
  readonly receiptTerminal: boolean;
  readonly maxConfirmingCycles: number;
}): DeferralAppendResult {
  const fail = (reason: DeferralAppendFailure): DeferralAppendResult => ({ ok: false, reason });
  const cand = args.candidate;
  if (cand === null || typeof cand !== "object" || typeof cand.id !== "string" || cand.id === ""
    || typeof cand.submissionId !== "string" || cand.submissionId === ""
    || typeof cand.receiptId !== "string" || cand.receiptId === ""
    || !isUsableEpisode(cand.episodeId)
    || !(cand.deferralOf === null || (typeof cand.deferralOf === "string" && cand.deferralOf !== ""))) {
    return fail("bad-shape");
  }
  if (args.entries.some((e) => e.id === cand.id)) return fail("bad-shape");
  if (args.receiptTerminal) return fail("terminal-receipt");
  const members = args.entries.filter((e) => e.submissionId === cand.submissionId);
  if (members.some((e) => e.episodeId !== cand.episodeId)) return fail("cross-episode");
  if (members.some((e) => e.receiptId !== cand.receiptId)) return fail("receipt-mismatch");
  const resolved = members.length === 0 ? null : resolveChain(args.entries, cand.submissionId, cand.receiptId);
  if (resolved !== null && resolved.ok === false) return fail(resolved.reason === "deferral-branch" ? "deferral-branch" : "chain-broken");
  const rst = resetOf(cand);
  // Frozen check (active generation loop record undispositioned).
  if (resolved !== null && resolved.ok) {
    const gens = segmentGenerations(resolved.chain);
    const active = gens[gens.length - 1]!;
    const activeIds = new Set(active.members.map((e) => e.id));
    for (const loop of args.loops) {
      if (activeIds.has(loop.chainTipId) && !args.dispositions.some((d) => d.loopRecordId === loop.id)) {
        return fail("frozen-chain");
      }
    }
  }
  const candWin = windowCycleOf(cand);
  if (cand.deferralOf === null) {
    if (members.length === 0) {
      if (rst !== null) return fail("reset-head-violation");
      return { ok: true };
    }
    // Reset head: names a loop record WITH a grant-new-window
    // disposition, at most one head per loop record.
    if (rst === null) return fail("chain-broken");
    const loop = args.loops.find((l) => l.id === rst);
    if (loop === undefined) return fail("reset-head-violation");
    const granted = args.dispositions.some((d) => d.loopRecordId === rst && d.decision === "grant-new-window");
    if (!granted) return fail("reset-head-violation");
    if (members.some((e) => resetOf(e) === rst)) return fail("deferral-branch");
    return { ok: true };
  }
  // Successor.
  if (rst !== null) return fail("reset-head-violation");
  if (resolved === null || !resolved.ok) return fail("chain-broken");
  if (cand.deferralOf !== resolved.tail.id) {
    const named = members.find((e) => e.id === cand.deferralOf);
    if (named === undefined) return fail("chain-broken");
    return fail("deferral-branch");
  }
  if (members.some((e) => e.deferralOf === cand.deferralOf)) return fail("deferral-branch");
  const predWin = windowCycleOf(resolved.tail);
  if (candWin !== null && predWin !== null) {
    if (candWin < predWin) return fail("backwards-window");
    if (candWin === predWin) return fail("same-window");
  }
  const cap = capVerdictForSuccessor(resolved.chain, args.maxConfirmingCycles);
  if (cap.wouldExceed) return fail("cap-exceeded");
  return { ok: true };
}

/* ================= builders ================= */

export interface DeferralEnvelope {
  readonly schema: string;
  readonly id: string;
  readonly ts: number;
  readonly episodeId: string;
}

export interface BuildDeferralArgs {
  readonly envelope: DeferralEnvelope;
  readonly receiptId: string;
  readonly submissionId: string;
  readonly deferralOf: string | null;
  readonly resetOfLoopId: string | null;
  readonly windowCycle: number;
  readonly reason: string;
}

/** Build one `submission-deferral` record (wire shape, records.ts).
 * Does NOT validate chain rules — `validateDeferralAppend` is the
 * door; the builder only assembles the exact wire shape. */
export function buildSubmissionDeferral(args: BuildDeferralArgs): SubmissionDeferralRecord {
  return {
    kind: "submission-deferral",
    schema: args.envelope.schema as SubmissionDeferralRecord["schema"],
    id: args.envelope.id,
    ts: args.envelope.ts,
    episodeId: args.envelope.episodeId,
    receiptId: args.receiptId,
    submissionId: args.submissionId,
    deferralOf: args.deferralOf,
    resetOfLoopId: args.resetOfLoopId,
    windowOf: { cycle: args.windowCycle, partitionId: null },
    reason: args.reason,
  };
}

/** Build the `deferral-loop` record appended in the SAME critical
 * section as a cap refusal (the sole frozen-state trigger). */
export function buildDeferralLoopRecord(args: {
  readonly envelope: DeferralEnvelope;
  readonly submissionId: string;
  readonly chainTipId: string;
  readonly limit: number;
  readonly receiptId: string;
}): DeferralLoopRecord {
  return {
    kind: "deferral-loop",
    schema: args.envelope.schema as DeferralLoopRecord["schema"],
    id: args.envelope.id,
    ts: args.envelope.ts,
    episodeId: args.envelope.episodeId,
    submissionId: args.submissionId,
    chainTipId: args.chainTipId,
    limit: args.limit,
    receiptId: args.receiptId,
  };
}

/* ================= settlement + disposition fold ================= */

export type SettlementVerdict =
  | { readonly verdict: "settled"; readonly forward: boolean }
  | { readonly verdict: "refused"; readonly reason: "stale-deferral-lineage" | "not-tail" | "chain-broken" | "terminal-receipt" | "no-such-deferral" };

/**
 * Validate a terminal outcome's lineage citation against the
 * derived state (GR-l settlement): the outcome must name the
 * ACTIVE tail (early outcome in any active-generation window is
 * legal and satisfies every window simultaneously; after tail
 * finalization a forward settlement against the last-active
 * deferral is legal ONLY while no reset head exists). A citation
 * of a superseded generation's tail is `stale-deferral-lineage`.
 */
export function settleForward(args: {
  readonly citation: TailCitation;
  readonly entries: readonly DeferralChainEntry[];
  readonly alreadyTerminal: boolean;
  /** the tail window already finalized (B→O / frozen boundary) */
  readonly tailFinalized: boolean;
}): SettlementVerdict {
  if (args.alreadyTerminal) return { verdict: "refused", reason: "terminal-receipt" };
  const check = validateActiveTailCitation(args.citation, args.entries);
  if (check.ok === false) {
    const reason = check.reason === "stale-deferral-lineage" ? "stale-deferral-lineage"
      : check.reason === "not-tail" ? "not-tail"
      : check.reason === "no-such-deferral" ? "no-such-deferral"
      : "chain-broken";
    return { verdict: "refused", reason };
  }
  return { verdict: "settled", forward: args.tailFinalized };
}

/**
 * Fold loop dispositions over the loop records (append order is
 * truth; first valid disposition per loop record wins — a second
 * disposition of a closed loop record is refused downstream).
 * Returns the derived per-loop state. A waived receipt derives
 * terminal-refused (`waived:true`) here; the caller folds it into
 * the receipt state via `deriveReceiptState`'s terminal input.
 */
export function foldLoopDispositions(args: {
  readonly loops: readonly DeferralLoopEntry[];
  readonly dispositions: readonly LoopDispositionEntry[];
}): { readonly states: readonly LoopRecordState[]; readonly refused: readonly LoopDispositionEntry[] } {
  const refused: LoopDispositionEntry[] = [];
  const byLoop = new Map<string, LoopRecordState>();
  for (const loop of args.loops) {
    byLoop.set(loop.id, { loop, disposition: null, dischargedByTerminal: false, waived: false });
  }
  for (const d of args.dispositions) {
    const shape = validateLoopDispositionShape(d);
    const cur = byLoop.get(d.loopRecordId);
    if (!shape.ok || cur === undefined || cur.disposition !== null) {
      refused.push(d);
      continue;
    }
    byLoop.set(d.loopRecordId, {
      loop: cur.loop,
      disposition: d.decision as LoopDecision,
      dischargedByTerminal: false,
      waived: d.decision === "waive-receipt",
    });
  }
  return { states: [...byLoop.values()], refused };
}

/* ================= clean-predicate inputs (GR-n) ================= */

/** Owed work in a window: receipts whose ACTIVE-generation chain
 * range covers `cycle` (from the receipt's original window through
 * the active tail's window) and have not settled. Prior-generation
 * obligations are superseded by a reset (their notes live only in
 * historical boundaries) — only the ACTIVE generation's range
 * counts. Early-settled receipts owe nothing in any window. */
export function owedWorkInWindow(args: {
  readonly receipts: readonly { readonly submissionId: string; readonly state: ReceiptDerivedState; readonly chain: readonly DeferralChainEntry[] }[];
  readonly cycle: number;
}): readonly string[] {
  const owed: string[] = [];
  for (const r of args.receipts) {
    if (r.state.state !== "deferred") continue;
    const gens = segmentGenerations(r.chain);
    if (gens.length === 0) continue;
    const active = gens[gens.length - 1]!;
    const headWin = windowCycleOf(active.head);
    // Range head = the receipt's window within the ACTIVE
    // generation (C3-F4: a boundary before the receipt exists
    // never carries the obligation). No upper bound while
    // nonterminal: v15 carried-forward obligation extends past
    // the tail window until settlement (the tail window bounds
    // the malformed-position rule, not the note range).
    const lo = headWin ?? 0;
    if (args.cycle >= lo) owed.push(r.submissionId);
  }
  return owed;
}

/** Clean-predicate input: ANY deferred receipt blocks clean —
 * one or ten (GR-n `gr-n-one-or-ten-block-clean`). The predicate
 * consumes DERIVED state, never deferral-record counts. */
export function blocksClean(args: {
  readonly receipts: readonly { readonly submissionId: string; readonly state: ReceiptDerivedState }[];
}): boolean {
  return args.receipts.some((r) => r.state.state === "deferred");
}

/** Standing-note derivation (GR-n): one note per deferred receipt
 * whose window range covers `cycle`, citing the active tail.
 * Cleared at the first boundary after the terminal outcome lands
 * (settled receipts derive `terminal`, never `deferred`, so the
 * note disappears by construction). Forward settlement extends
 * the range's TAIL (the obligation rides at the closed tail
 * window until settled), never its head. */
export function standingNotes(args: {
  readonly receipts: readonly { readonly submissionId: string; readonly state: ReceiptDerivedState; readonly chain: readonly DeferralChainEntry[] }[];
  readonly cycle: number;
}): readonly { readonly submissionId: string; readonly viaDeferralId: string; readonly frozen: boolean }[] {
  const notes: { submissionId: string; viaDeferralId: string; frozen: boolean }[] = [];
  for (const r of args.receipts) {
    if (r.state.state !== "deferred") continue;
    const gens = segmentGenerations(r.chain);
    if (gens.length === 0) continue;
    const active = gens[gens.length - 1]!;
    const headWin = windowCycleOf(active.head);
    const lo = headWin ?? 0;
    if (args.cycle >= lo) {
      notes.push({ submissionId: r.submissionId, viaDeferralId: active.tail.id, frozen: r.state.frozen });
    }
  }
  return notes;
}
