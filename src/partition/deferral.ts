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

import { ENVELOPE_SCHEMA, type DeferralLoopRecord, type SubmissionDeferralRecord } from "../findings/records.js";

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
/** One-touch guarded snapshot of one carrier field (step-8 cycle-1
 * audit TA-1/E1-1/E1-2): a throwing getter, a revoked proxy, or a
 * null/sparse carrier reads as `undefined` — malformed, never a
 * raw foreign throw. Doors snapshot EVERY carrier field exactly
 * once before judging (the PTA-1 belt, applied at this module's
 * exported surface — producers hand plain views, but a malformed
 * view must refuse, never crash the drain). */
function snapField(carrier: unknown, key: string): unknown {
  try {
    if (carrier === null || typeof carrier !== "object") return undefined;
    return (carrier as Record<string, unknown>)[key];
  } catch { return undefined; }
}

/** Sentinel for "the read THREW" (cycle-8 TL-1): snapField
 * conflates absent with unreadable; the two steering reads that
 * decide claim-vs-no-claim (input.terminal, empty-chain via)
 * must distinguish them — an unreadable claim is garbage, never
 * an absent one. */
const SNAP_UNREADABLE = Symbol("snap-unreadable");
function snapFieldStrict(carrier: unknown, key: string): unknown {
  try {
    if (carrier === null || typeof carrier !== "object") return SNAP_UNREADABLE;
    return (carrier as Record<string, unknown>)[key];
  } catch { return SNAP_UNREADABLE; }
}

function snapArray(v: unknown): readonly unknown[] | null {
  try {
    if (!Array.isArray(v)) return null;
    const out: unknown[] = [];
    for (let i = 0; i < v.length; i++) {
      let el: unknown;
      try { el = v[i]; } catch { return null; }
      out.push(el);
    }
    return out;
  } catch { return null; }
}

/** Snapshot one chain entry (fields read once; malformed shapes
 * snapshot to null — callers fail closed). */
interface EntrySnap {
  readonly id: string;
  readonly receiptId: string;
  readonly submissionId: string;
  readonly deferralOf: string | null;
  readonly episodeId: string;
  readonly resetOfLoopId: string | null;
  readonly windowCycle: number | null;
  readonly windowMalformed: boolean;
}

function isUsableId(v: unknown): v is string {
  return typeof v === "string" && v.trim().length > 0;
}

function snapshotEntry(raw: unknown): EntrySnap | null {
  if (raw === null || typeof raw !== "object") return null;
  const id = snapField(raw, "id");
  const receiptId = snapField(raw, "receiptId");
  const submissionId = snapField(raw, "submissionId");
  const deferralOf = snapField(raw, "deferralOf");
  const episodeId = snapField(raw, "episodeId");
  const rstRaw = snapField(raw, "resetOfLoopId");
  const winRaw = snapField(raw, "windowOf");
  if (!isUsableId(id) || !isUsableId(receiptId) || !isUsableId(submissionId) || !isUsableEpisode(episodeId as string)) return null;
  if (!(deferralOf === null || isUsableId(deferralOf))) return null;
  let rst: string | null = null;
  if (rstRaw !== undefined && rstRaw !== null) {
    if (!isUsableId(rstRaw)) return null;
    rst = rstRaw;
  }
  let windowCycle: number | null = null;
  let windowMalformed = false;
  if (winRaw !== undefined && winRaw !== null) {
    const cyc = snapField(winRaw, "cycle");
    const part = snapField(winRaw, "partitionId");
    if (typeof cyc === "number" && Number.isInteger(cyc) && cyc >= 0 && part === null) {
      windowCycle = cyc;
    } else {
      // Non-object non-null windowOf ("x", 42) is malformed data,
      // not an absent window (cycle-3 qwen TE-3): consumers must
      // see malformed, never a silent null.
      windowMalformed = true;
    }
  }
  return {
    id, receiptId, submissionId,
    deferralOf: deferralOf as string | null,
    episodeId: episodeId as string,
    resetOfLoopId: rst,
    windowCycle,
    windowMalformed,
  };
}

function snapshotEntries(v: unknown): EntrySnap[] | null {
  const arr = snapArray(v);
  if (arr === null) return null;
  const out: EntrySnap[] = [];
  for (const el of arr) {
    const snap = snapshotEntry(el);
    if (snap === null) return null;
    out.push(snap);
  }
  return out;
}

export function validateDeferralViewIntegrity(
  entries: readonly DeferralChainEntry[],
): { ok: true } | { ok: false; errors: string[] } {
  const arr = snapArray(entries);
  if (arr === null) return { ok: false, errors: ["the view is not a readable array (malformed carrier — refused fail-closed)"] };
  const counts = new Map<string, number>();
  const episodes = new Set<string>();
  let invalidEpisodes = 0;
  const errors: string[] = [];
  for (const raw of arr) {
    const id = snapField(raw, "id");
    const ep = snapField(raw, "episodeId");
    if (isUsableId(id)) counts.set(id, (counts.get(id) ?? 0) + 1);
    else errors.push("a view entry has no readable non-blank string id (malformed carrier)");
    if (isUsableEpisode(ep as string)) episodes.add(ep as string);
    else invalidEpisodes++;
  }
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
function hasDuplicateEntryIds(snaps: readonly EntrySnap[]): boolean {
  const seen = new Set<string>();
  for (const e of snaps) {
    if (seen.has(e.id)) return true;
    seen.add(e.id);
  }
  return false;
}

function spansMultipleEpisodesSnaps(snaps: readonly EntrySnap[]): boolean {
  for (let i = 1; i < snaps.length; i++) {
    if (snaps[i]!.episodeId !== snaps[0]!.episodeId) return true;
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
  const snaps = snapshotEntries(entries);
  if (snaps === null) {
    const arr = snapArray(entries);
    if (arr !== null && arr.some((raw) => !isUsableEpisode(snapField(raw, "episodeId") as string))) {
      return { ok: false, reason: "invalid-episode" };
    }
    return { ok: false, reason: "chain-broken" };
  }
  return resolveChainInternal(snaps, submissionId, originalReceiptId);
}

function resolveChainInternal(
  snaps: readonly EntrySnap[],
  submissionId: string,
  originalReceiptId?: string,
): { ok: true; chain: DeferralChainEntry[]; tail: DeferralChainEntry } | { ok: false; reason: "chain-broken" | "deferral-branch" | "chain-receipt-mismatch" | "duplicate-entry-id" | "mixed-episode" | "invalid-episode" } {
  const entries = snaps as unknown as DeferralChainEntry[];
  void entries;
  // Cycle-2 audit (P-M): the WHOLE view's ids must be unique — a
  // duplicate anywhere forks the view (S5's unique-id invariant
  // WITHIN this view; an ID also used by a non-deferral record is
  // outside this module's scope — the log owner screens globally),
  // and cross-submission duplicates shadow citations. Checked on the
  // full view, not just this submission's filtered members.
  // (snapshots supplied by the caller — one read per door call)
  if (hasDuplicateEntryIds(snaps)) {
    return { ok: false, reason: "duplicate-entry-id" };
  }
  if (spansMultipleEpisodesSnaps(snaps)) {
    return { ok: false, reason: "mixed-episode" };
  }
  // Members in append order; ids unique in a log, but defend the
  // view contract: duplicate ids ⇒ ambiguous ⇒ broken.
  const members: EntrySnap[] = [];
  const byId = new Map<string, EntrySnap>();
  for (let i = 0; i < snaps.length; i++) {
    const e = snaps[i]!;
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
      const rst = e.resetOfLoopId;
      if (rst !== null) {
        // Reset head (cycle-5 TH-1): a reset SUPERSEDES a prior
        // generation — the first member overall can never be a
        // reset head (generation 0 has no resetOfLoopId by
        // definition). At most ONE per loop record (v16/v17).
        if (seen.size === 0) return { ok: false, reason: "chain-broken" };
        if (resetsSeen.has(rst)) return { ok: false, reason: "deferral-branch" };
        resetsSeen.add(rst);
      } else if (seen.size > 0) {
        return { ok: false, reason: "chain-broken" };
      }
    } else {
      if (e.resetOfLoopId !== null) return { ok: false, reason: "chain-broken" };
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
  return { ok: true, chain: members as unknown as DeferralChainEntry[], tail: last as unknown as DeferralChainEntry };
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
  // Snapshot the citation + view once (step-8 cycle-1 TA-1):
  // malformed carriers fail closed with the step-1 reasons,
  // never raw throws.
  const citEp = snapField(citation, "episodeId");
  const citSub = snapField(citation, "submissionId");
  const citRcpt = snapField(citation, "receiptId");
  const citVia = snapField(citation, "viaDeferralId");
  if (!isUsableEpisode(citEp as string)) {
    return { ok: false, reason: "invalid-episode" };
  }
  const snaps = snapshotEntries(entries);
  if (snaps === null) {
    // A malformed view entry is an unusable-episode-class fault
    // when its episodeId is the malformation; distinguish by a
    // light probe: any entry with an unusable episodeId reports
    // invalid-episode, else chain-broken.
    const arr = snapArray(entries);
    if (arr !== null && arr.some((raw) => !isUsableEpisode(snapField(raw, "episodeId") as string))) {
      return { ok: false, reason: "invalid-episode" };
    }
    return { ok: false, reason: "chain-broken" };
  }
  if (hasDuplicateEntryIds(snaps)) {
    return { ok: false, reason: "duplicate-entry-id" };
  }
  if (spansMultipleEpisodesSnaps(snaps)) {
    return { ok: false, reason: "mixed-episode" };
  }
  if (snaps.length > 0 && snaps[0]!.episodeId !== citEp) {
    return { ok: false, reason: "mixed-episode" };
  }
  const cited = typeof citVia === "string" ? snaps.find((e) => e.id === citVia) : undefined;
  if (cited === undefined) return { ok: false, reason: "no-such-deferral" };
  if (cited.submissionId !== citSub) {
    return { ok: false, reason: "submission-mismatch" };
  }
  if (cited.receiptId !== citRcpt) {
    return { ok: false, reason: "receipt-mismatch" };
  }
  // Resolve over the SNAPSHOTS this door just took (cycle-5
  // TH-2): a second read of the raw view could observe a
  // different lineage than the one screened above.
  const chain = resolveChainInternal(snaps, citSub as string, citRcpt as string);
  if (chain.ok === false) return { ok: false, reason: chain.reason };
  if (chain.tail.id !== cited.id) {
    // Step 8 (GR-l stale-direction invalidation): a cited record
    // that is the tail of a SUPERSEDED generation (a later reset
    // head exists in the chain) is stale lineage, distinct from
    // an ordinary mid-chain citation. Only the superseded
    // generation's TAIL reports stale (cycle-1 E1-11); mid-chain
    // members of a prior generation are ordinary not-tail.
    const citedIdx = chain.chain.findIndex((e) => e.id === cited.id);
    const later = chain.chain.slice(citedIdx + 1);
    const hasLaterReset = later.some((e) => resetOf(e) !== null);
    const citedIsSegTail = citedIdx === chain.chain.length - 1
      || (later[0] !== undefined && later[0]!.deferralOf === null);
    return { ok: false, reason: hasLaterReset && citedIsSegTail ? "stale-deferral-lineage" : "not-tail" };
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

interface LoopSnap {
  readonly id: string;
  readonly submissionId: string;
  readonly chainTipId: string;
  readonly limit: number;
  readonly receiptId: string;
  readonly episodeId: string | null;
}

function snapshotLoop(raw: unknown): LoopSnap | null {
  if (raw === null || typeof raw !== "object") return null;
  const id = snapField(raw, "id");
  const submissionId = snapField(raw, "submissionId");
  const chainTipId = snapField(raw, "chainTipId");
  const limit = snapField(raw, "limit");
  const receiptId = snapField(raw, "receiptId");
  const episodeId = snapField(raw, "episodeId");
  if (!isUsableId(id) || !isUsableId(submissionId) || !isUsableId(chainTipId) || !isUsableId(receiptId)) return null;
  if (typeof limit !== "number" || !Number.isInteger(limit)) return null;
  return {
    id, submissionId, chainTipId, limit, receiptId,
    episodeId: typeof episodeId === "string" && episodeId.trim() !== "" ? episodeId : null,
  };
}

function snapshotLoops(v: unknown): LoopSnap[] | null {
  const arr = snapArray(v);
  if (arr === null) return null;
  const out: LoopSnap[] = [];
  for (const el of arr) {
    const snap = snapshotLoop(el);
    if (snap === null) return null;
    out.push(snap);
  }
  return out;
}

interface DispSnap {
  readonly id: string;
  readonly loopRecordId: string;
  readonly decision: string;
  readonly episodeId: string | null;
  readonly newWindowId: string | null;
  readonly shape: { ok: true } | { ok: false; reason: LoopDispositionFailure };
}

function snapshotDisposition(raw: unknown): DispSnap | null {
  if (raw === null || typeof raw !== "object") return null;
  const id = snapField(raw, "id");
  const loopRecordId = snapField(raw, "loopRecordId");
  const decision = snapField(raw, "decision");
  const nw = snapField(raw, "newWindowId");
  if (!isUsableId(id) || !isUsableId(loopRecordId) || typeof decision !== "string") return null;
  // Raw presence is preserved for the shape door (cycle-2 T2#2):
  // absent/non-string newWindowId must NOT normalize to null
  // before validation (that laundered malformed waivers valid).
  const entry: LoopDispositionEntry = {
    id, loopRecordId, decision,
    newWindowId: nw as string | null,
  };
  const epRaw = snapField(raw, "episodeId");
  return {
    id, loopRecordId, decision,
    episodeId: isUsableEpisode(epRaw as string) ? (epRaw as string) : null,
    newWindowId: typeof nw === "string" ? nw : null,
    shape: validateLoopDispositionShape(entry),
  };
}

function snapshotDispositions(v: unknown): DispSnap[] | null {
  const arr = snapArray(v);
  if (arr === null) return null;
  const out: DispSnap[] = [];
  for (const el of arr) {
    const snap = snapshotDisposition(el);
    if (snap === null) return null;
    out.push(snap);
  }
  return out;
}

/** The dispositions that count (cycle-1 TA-3/E1-3): shape-valid
 * AND first valid disposition per loop record. Everything else
 * is refused downstream and never unfreezes. */
function validDispositions(disps: readonly DispSnap[], episodeId?: string | null): DispSnap[] {
  const seen = new Set<string>();
  const out: DispSnap[] = [];
  for (const d of disps) {
    if (!d.shape.ok || seen.has(d.loopRecordId)) continue;
    // Episode binding (cycle-2 TC-1, cycle-3 T3#1): a foreign-
    // episode disposition never counts AND does not consume the
    // first-valid slot — a later same-episode disposition for
    // the same loop still counts.
    if (episodeId !== undefined && episodeId !== null && d.episodeId !== episodeId) continue;
    seen.add(d.loopRecordId);
    out.push(d);
  }
  return out;
}


/** Screen a cap parameter (cycle-1 E1-8): nonnegative integer in
 * the canonical domain, or null. NaN/Infinity/string never
 * silently disable the cap. */
function screenMaxConfirmingCycles(v: unknown): number | null {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= Number.MAX_SAFE_INTEGER ? v : null;
}

export function validateLoopDispositionShape(
  d: LoopDispositionEntry,
): { ok: true } | { ok: false; reason: LoopDispositionFailure } {
  const decision = snapField(d, "decision");
  if (typeof decision === "string" && (RETIRED_LOOP_DECISIONS as readonly string[]).includes(decision)) {
    return { ok: false, reason: "retired-vocabulary" };
  }
  if (typeof decision !== "string" || !(LOOP_DECISION_CLOSED_SET as readonly string[]).includes(decision)) {
    return { ok: false, reason: "unknown-decision" };
  }
  const nw = snapField(d, "newWindowId");
  if (decision === "grant-new-window") {
    if (typeof nw !== "string" || nw.trim() === "") return { ok: false, reason: "missing-new-window" };
  } else if (nw !== null) {
    // Wire: omitted optional fields are explicit null (closed
    // schemas, §14.10.3) — absent is malformed here too.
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
  const snaps = snapshotEntries(chain) ?? [];
  const gens: DeferralGeneration[] = [];
  let current: DeferralChainEntry[] = [];
  const chain2 = snaps as unknown as DeferralChainEntry[];
  for (const e of chain2) {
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
 * derive from one prefix). FAIL-CLOSED (cycle-1 TA-2/E1-16): the
 * fold VALIDATES before deriving — a malformed chain derives
 * `deferred` (never clean), a terminal whose lineage does not
 * settle against the ACTIVE tail derives `deferred` (the outcome
 * is not believed), and only shape-valid FIRST dispositions count
 * (a waiver folds into terminal-refused itself). */
export function deriveReceiptState(input: ReceiptFoldInput): ReceiptDerivedState {
  const chainRaw = snapField(input, "chain");
  const loopsRaw = snapField(input, "loops");
  const dispsRaw = snapField(input, "dispositions");
  const terminalRaw = snapFieldStrict(input, "terminal");
  const chainSnaps = snapshotEntries(chainRaw);
  const loopSnaps = snapshotLoops(loopsRaw);
  const dispSnaps = snapshotDispositions(dispsRaw);
  // Malformed loop/disposition carriers fail CLOSED (cycle-2
  // T2#4/E2#2): an unreadable loop record means the freeze state
  // is UNKNOWN — derive frozen, never silently dropped. A
  // malformed disposition list likewise cannot unfreeze.
  const foldMalformed = loopSnaps === null || dispSnaps === null;
  const validDisps = dispSnaps === null ? [] : validDispositions(dispSnaps, chainSnaps !== null && chainSnaps.length > 0 ? chainSnaps[0]!.episodeId : null);
  if (chainSnaps === null || (chainSnaps.length > 0 && snapshotEntries(chainRaw) === null)) {
    return { state: "deferred", activeWindowCycle: null, recordsSinceReset: 0, frozen: false, frozenLoopId: null, settled: false };
  }
  const chain = chainSnaps;
  // Terminal validation: outcome vocabulary + ACTIVE-tail citation.
  // Homogeneous chain only (TF-2 above): a mixed fold derives
  // deferred below and never believes the terminal.
  const homogeneous = chain.length === 0 || chain.every((c) => c.submissionId === chain[0]!.submissionId
    && c.receiptId === chain[0]!.receiptId && c.episodeId === chain[0]!.episodeId);
  let terminal: { outcome: "filed" | "refused"; waived: boolean } | null = null;
  let garbageTerminal = false;
  if (terminalRaw === SNAP_UNREADABLE) {
    garbageTerminal = true;
  } else if (terminalRaw !== null && terminalRaw !== undefined) {
    // Symmetric garbage handling (cycle-7 TK-1): ANY terminal
    // carrier that does not fully validate — bogus/missing/
    // unreadable outcome, garbage/non-tail via, non-object or
    // throwing carrier — marks garbageTerminal. Downstream it
    // derives deferred (empty chain: never open-clean; with a
    // waiver: an unreadable rival claim is a CONFLICT, never
    // evidence the waiver won).
    const outcome = snapField(terminalRaw, "outcome");
    const via = snapFieldStrict(terminalRaw, "viaDeferralId");
    const waivedRaw = snapField(terminalRaw, "waived");
    let validated = false;
    if ((outcome === "filed" || outcome === "refused") && typeof via === "string"
      && chain.length > 0 && homogeneous) {
      const resolved = resolveChain(chain as unknown as DeferralChainEntry[], chain[0]!.submissionId, chain[0]!.receiptId);
      if (resolved.ok && resolved.tail.id === via) {
        terminal = { outcome, waived: waivedRaw === true };
        validated = true;
      }
    } else if (chain.length === 0 && (outcome === "filed" || outcome === "refused")) {
      // Empty-chain (direct) outcome: viaDeferralId must be ABSENT
      // or null (the direct-outcome shape) — a present garbage
      // lineage is never believed (cycle-3 E3#2).
      if (via === undefined || via === null) {
        terminal = { outcome, waived: waivedRaw === true };
        validated = true;
      }
      // via === SNAP_UNREADABLE (throwing getter) does NOT
      // satisfy the absent test — validated stays false and the
      // carrier derives deferred via garbageTerminal (TL-3).
    }
    if (!validated) garbageTerminal = true;
  }
  // Waiver fold (cycle-2 T2#3/E2#1): bound to THIS submission +
  // receipt + episode, on the ACTIVE generation, over a chain
  // that resolves. A foreign/superseded waiver never terminalizes.
  const chainResolved = chain.length > 0
    ? resolveChain(chain as unknown as DeferralChainEntry[], chain[0]!.submissionId, chain[0]!.receiptId)
    : null;
  const activeGens = chainResolved !== null && chainResolved.ok ? segmentGenerations(chainResolved.chain) : [];
  const activeGenIds = new Set((activeGens[activeGens.length - 1]?.members ?? []).map((e) => e.id));
  const waivedLoop = homogeneous ? validDisps.find((d) => d.decision === "waive-receipt"
    && (loopSnaps ?? []).some((l) => l.id === d.loopRecordId
      && l.submissionId === chain[0]?.submissionId
      && l.receiptId === chain[0]?.receiptId
      && (l.episodeId !== null && l.episodeId === chain[0]?.episodeId)
      && activeGenIds.has(l.chainTipId))) : undefined;
  if (terminal !== null && !(waivedLoop !== undefined && terminal.outcome === "filed")) {
    return {
      state: "terminal", outcome: terminal.outcome,
      waived: terminal.waived || (waivedLoop !== undefined && terminal.outcome === "refused"),
    };
  }
  if (waivedLoop !== undefined && garbageTerminal) {
    // Unreadable rival terminal claim + waiver (cycle-7 TK-1):
    // a conflict the fold cannot order — derive deferred,
    // never guess the waiver won.
    return { state: "deferred", activeWindowCycle: null, recordsSinceReset: chain.length, frozen: false, frozenLoopId: null, settled: false };
  }
  if (waivedLoop !== undefined) {
    // Terminal + waiver both supplied (cycle-6 TJ-3): the fold
    // input carries no cross-kind ordering, so the two claims
    // cannot both be honored — if they AGREE (refused) the
    // waiver stands; if they conflict (filed vs waived) the
    // fold derives deferred (never clean) and the caller must
    // supply append order to adjudicate first-admitted-wins.
    if (terminal === null || terminal.outcome === "refused") {
      return { state: "terminal", outcome: "refused", waived: true };
    }
    return { state: "deferred", activeWindowCycle: null, recordsSinceReset: chain.length, frozen: false, frozenLoopId: null, settled: false };
  }
  if (chain.length === 0) {
    // Malformed loop/disposition carriers fail CLOSED even with
    // no chain (cycle-4 T4#3): unreadable freeze state derives
    // deferred-frozen, never open-clean.
    if (garbageTerminal) {
      return { state: "deferred", activeWindowCycle: null, recordsSinceReset: 0, frozen: false, frozenLoopId: null, settled: false };
    }
    if (foldMalformed) {
      return { state: "deferred", activeWindowCycle: null, recordsSinceReset: 0, frozen: true, frozenLoopId: null, settled: false };
    }
    return { state: "open" };
  }
  // Homogeneity (cycle-4 T4#2): every entry must belong to the
  // ONE submission/receipt this fold adjudicates — a foreign
  // member (or mixed episode) means the input is not this
  // receipt's chain; derive deferred, never terminal.
  if (chain.some((c) => c.submissionId !== chain[0]!.submissionId
    || c.receiptId !== chain[0]!.receiptId
    || c.episodeId !== chain[0]!.episodeId)) {
    return { state: "deferred", activeWindowCycle: null, recordsSinceReset: chain.length, frozen: true, frozenLoopId: null, settled: false };
  }
  const gens = segmentGenerations(chain as unknown as DeferralChainEntry[]);
  const active = gens[gens.length - 1]!;
  const activeIds = new Set(active.members.map((e) => e.id));
  let frozenLoopId: string | null = null;
  for (const loop of loopSnaps ?? []) {
    if (!activeIds.has(loop.chainTipId)) continue;
    if (loop.submissionId !== chain[0]?.submissionId || loop.receiptId !== chain[0]?.receiptId) continue;
    if (loop.episodeId !== null && loop.episodeId !== chain[0]?.episodeId) continue;
    // Discharge requires an episode-BOUND valid disposition
    // (cycle-4 TG-1): an episode-less loop freezes fail-closed —
    // no act binds it, mirroring append's TF-1 freeze.
    const discharged = loop.episodeId !== null
      && validDisps.some((d) => d.loopRecordId === loop.id && d.episodeId === loop.episodeId);
    if (!discharged) frozenLoopId = loop.id;
  }
  if (foldMalformed && frozenLoopId === null && loopSnaps !== null && loopSnaps.length > 0) {
    frozenLoopId = loopSnaps[0]!.id;
  } else if (foldMalformed && frozenLoopId === null && dispSnaps === null) {
    // disposition carrier malformed while loops exist: unknown
    // disposition state — fail closed frozen on the first loop.
    frozenLoopId = (loopSnaps ?? [])[0]?.id ?? null;
  }
  const tailSnap = chainSnaps.find((c) => c.id === active.tail.id);
  return {
    state: "deferred",
    activeWindowCycle: tailSnap?.windowCycle ?? null,
    recordsSinceReset: chainResolved !== null && chainResolved.ok ? active.members.length : chain.length,
    frozen: frozenLoopId !== null || foldMalformed,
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
  // Screened (cycle-1 E1-8): a malformed cap parameter refuses
  // the successor (wouldExceed=true with limit rebuilt as a
  // refusing sentinel) — NaN/Infinity/string never disable.
  const screened = screenMaxConfirmingCycles(maxConfirmingCycles);
  const snaps = snapshotEntries(chain);
  const since = snaps === null ? Number.POSITIVE_INFINITY : deferralRecordsSince(snaps as unknown as DeferralChainEntry[]);
  if (screened === null) return { wouldExceed: true, recordsSinceReset: since, limit: -1 };
  const limit = screened + 1;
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
  // Snapshot every carrier once (cycle-1 TA-1): malformed shapes
  // refuse bad-shape, never raw throws.
  const candSnap = snapshotEntry(snapField(args, "candidate"));
  const entrySnaps = snapshotEntries(snapField(args, "entries"));
  const loopSnaps = snapshotLoops(snapField(args, "loops"));
  const dispSnaps = snapshotDispositions(snapField(args, "dispositions"));
  if (candSnap === null || entrySnaps === null || loopSnaps === null || dispSnaps === null) {
    return fail("bad-shape");
  }
  const receiptTerminal = snapField(args, "receiptTerminal") === true;
  const maxCC = screenMaxConfirmingCycles(snapField(args, "maxConfirmingCycles"));
  if (maxCC === null) return fail("bad-shape");
  if (candSnap.windowMalformed) return fail("bad-shape");
  const cand = candSnap;
  if (entrySnaps.some((e) => e.id === cand.id)) return fail("bad-shape");
  // Whole-view integrity even for a first member (cycle-1 T1#9,
  // cycle-2 T2#8): the candidate's episode must match the WHOLE
  // prefix's episode, or the resulting view is mixed-episode for
  // every later reader.
  {
    const ids = new Set<string>();
    for (const e of entrySnaps) { if (ids.has(e.id)) return fail("bad-shape"); ids.add(e.id); }
    if (entrySnaps.some((e) => e.episodeId !== cand.episodeId)) return fail("cross-episode");
  }
  // Concrete windowOf required at append (cycle-2 T2#7): the wire
  // record carries windowOf:{cycle,partitionId:null} — absent/
  // malformed windows refuse bad-shape instead of skipping the
  // strictly-later screen.
  if (cand.windowCycle === null) return fail("bad-shape");
  if (receiptTerminal) return fail("terminal-receipt");
  const members = entrySnaps.filter((e) => e.submissionId === cand.submissionId);
  if (members.some((e) => e.episodeId !== cand.episodeId)) return fail("cross-episode");
  if (members.some((e) => e.receiptId !== cand.receiptId)) return fail("receipt-mismatch");
  const validDisps = validDispositions(dispSnaps, cand.episodeId);
  const resolved = members.length === 0 ? null : resolveChain(entrySnaps as unknown as DeferralChainEntry[], cand.submissionId, cand.receiptId);
  if (resolved !== null && resolved.ok === false) return fail(resolved.reason === "deferral-branch" ? "deferral-branch" : "chain-broken");
  const rst = cand.resetOfLoopId;
  // Frozen check (active generation loop record undispositioned
  // by a VALID disposition — cycle-1 TA-3).
  if (resolved !== null && resolved.ok) {
    const gens = segmentGenerations(resolved.chain);
    const active = gens[gens.length - 1]!;
    const activeIds = new Set(active.members.map((e) => e.id));
    for (const loop of loopSnaps) {
      if (!activeIds.has(loop.chainTipId)) continue;
      if (loop.submissionId !== cand.submissionId || loop.receiptId !== cand.receiptId) continue;
      // Foreign-episode loops are not this chain's concern; an
      // episode-LESS loop naming this tip freezes fail-closed
      // (its binding is unknown — cycle-4 TF-1) and no valid
      // disposition can discharge it (none binds to it).
      if (loop.episodeId !== null && loop.episodeId !== cand.episodeId) continue;
      // Valid dispositions bind the loop's OWN episode (TC-1):
      // an episode-less loop can never be discharged (no act
      // binds to it) — it freezes fail-closed.
      const discharged = loop.episodeId !== null
        && validDisps.some((d) => d.loopRecordId === loop.id && d.episodeId === loop.episodeId);
      if (!discharged) {
        return fail("frozen-chain");
      }
    }
  }
  // Disposition semantics (cycle-2 T2#5): a valid waiver makes
  // the receipt terminal; a close-terminal-outcome DIRECTS the
  // next drain to a terminal outcome (a successor deferral is
  // not that outcome); a grant authorizes reset heads only.
  {
    const activeIds2 = resolved !== null && resolved.ok
      ? new Set(segmentGenerations(resolved.chain)[segmentGenerations(resolved.chain).length - 1]!.members.map((e) => e.id))
      : new Set<string>();
    for (const d of validDisps) {
      const loop = loopSnaps.find((l) => l.id === d.loopRecordId);
      if (loop === undefined || !activeIds2.has(loop.chainTipId)) continue;
      if (loop.submissionId !== cand.submissionId || loop.receiptId !== cand.receiptId) continue;
      if (loop.episodeId === null || loop.episodeId !== cand.episodeId) continue;
      if (d.decision === "waive-receipt") return fail("terminal-receipt");
      if (d.decision === "close-terminal-outcome" && cand.deferralOf !== null) return fail("frozen-chain");
      if (d.decision === "grant-new-window" && cand.deferralOf !== null) return fail("frozen-chain");
    }
  }
  if (cand.deferralOf === null) {
    if (members.length === 0) {
      if (rst !== null) return fail("reset-head-violation");
      // Cap applies to generation length 1 too (cycle-1 E1-8).
      if (1 > maxCC + 1) return fail("cap-exceeded");
      return { ok: true };
    }
    // Reset head: bound to THIS submission/receipt/episode loop
    // record whose FIRST valid disposition grants a new window
    // (cycle-1 TA-4/T1#3/E1-5), strictly-later window, cap restarts.
    if (rst === null) return fail("chain-broken");
    const loop = loopSnaps.find((l) => l.id === rst);
    if (loop === undefined || loop.submissionId !== cand.submissionId || loop.receiptId !== cand.receiptId
      || loop.episodeId !== cand.episodeId) {
      return fail("reset-head-violation");
    }
    const activeTip = resolved !== null && resolved.ok ? resolved.tail.id : null;
    if (loop.chainTipId !== activeTip) return fail("reset-head-violation");
    const grant = validDisps.find((d) => d.loopRecordId === rst && d.decision === "grant-new-window");
    if (grant === undefined) return fail("reset-head-violation");
    if (members.some((e) => e.resetOfLoopId === rst)) return fail("deferral-branch");
    // Strictly-later window vs the active tail (cycle-1 E1-4).
    const tailSnap = resolved !== null && resolved.ok
      ? entrySnaps.find((e) => e.id === resolved.tail.id) : undefined;
    if (tailSnap === undefined || tailSnap.windowCycle === null) return fail("bad-shape");
    if (cand.windowCycle < tailSnap.windowCycle) return fail("backwards-window");
    if (cand.windowCycle === tailSnap.windowCycle) return fail("same-window");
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
  const tailSnap = entrySnaps.find((e) => e.id === resolved.tail.id);
  // Predecessor window concrete (cycle-3 TD-1): a tail whose
  // windowOf is absent/malformed is a corrupt prefix — the
  // strictly-later screen cannot be skipped one-sidedly.
  if (tailSnap === undefined || tailSnap.windowCycle === null) return fail("bad-shape");
  const predWin = tailSnap.windowCycle;
  const candWin = cand.windowCycle;
  if (candWin < predWin) return fail("backwards-window");
  if (candWin === predWin) return fail("same-window");
  const cap = capVerdictForSuccessor(resolved.chain, maxCC);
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
  const demand = (cond: boolean, what: string): void => {
    if (!cond) throw new RetentionFrameworkError(what);
  };
  // One-touch envelope snapshot (cycle-3 TD-7): every envelope
  // field is read exactly once into locals before screening —
  // a changing getter cannot stamp an unscreened value.
  const envCarrier = snapField(args, "envelope");
  const envSchema = snapField(envCarrier, "schema");
  const envTs = snapField(envCarrier, "ts");
  const envEp = snapField(envCarrier, "episodeId");
  const envId = snapField(envCarrier, "id");
  // envelope.schema is screened for shape but NEVER stamped: the
  // builders stamp the ENVELOPE_SCHEMA constant (cycle-6 TJ-1) —
  // a caller-supplied schema literal must not mint wire records
  // no validator exists to catch.
  demand(typeof envSchema === "string" && envSchema !== "", "envelope.schema must be a non-empty string");
  demand(typeof envTs === "number" && Number.isInteger(envTs) && envTs >= 0, "envelope.ts must be a nonnegative integer");
  demand(isUsableEpisode(envEp as string), "envelope.episodeId must be a non-blank string");
  demand(isUsableId(envId), "envelope.id must be a non-blank string");
  const bReceiptId = snapField(args, "receiptId");
  const bSubmissionId = snapField(args, "submissionId");
  const bDeferralOf = snapField(args, "deferralOf");
  const bResetOf = snapField(args, "resetOfLoopId");
  const bWindowCycle = snapField(args, "windowCycle");
  const bReason = snapField(args, "reason");
  demand(isUsableId(bReceiptId), "receiptId must be a non-blank string");
  demand(isUsableId(bSubmissionId), "submissionId must be a non-blank string");
  demand(bDeferralOf === null || isUsableId(bDeferralOf), "deferralOf must be null or a non-blank string");
  demand(bResetOf === null || isUsableId(bResetOf), "resetOfLoopId must be null or a non-blank string");
  demand(typeof bWindowCycle === "number" && Number.isInteger(bWindowCycle) && bWindowCycle >= 0, "windowCycle must be a nonnegative integer");
  demand(typeof bReason === "string", "reason must be a string");
  return {
    kind: "submission-deferral",
    schema: ENVELOPE_SCHEMA,
    id: envId as string,
    ts: envTs as number,
    episodeId: envEp as string,
    receiptId: bReceiptId as string,
    submissionId: bSubmissionId as string,
    deferralOf: bDeferralOf as string | null,
    resetOfLoopId: bResetOf as string | null,
    windowOf: { cycle: bWindowCycle as number, partitionId: null },
    reason: bReason as string,
  };
}

/** Build the `deferral-loop` record appended in the SAME critical
 * section as a cap refusal (the sole frozen-state trigger). */
class RetentionFrameworkError extends Error {}
// (named local to this module's builder doors; builders throw typed —
// the snapshot/authorize builder precedent — never mint wire-invalid
// records.)

export function buildDeferralLoopRecord(args: {
  readonly envelope: DeferralEnvelope;
  readonly submissionId: string;
  readonly chainTipId: string;
  readonly limit: number;
  readonly receiptId: string;
}): DeferralLoopRecord {
  const envCarrier = snapField(args, "envelope");
  const envSchema = snapField(envCarrier, "schema");
  const envTs = snapField(envCarrier, "ts");
  const envEp = snapField(envCarrier, "episodeId");
  const envId = snapField(envCarrier, "id");
  const lim = snapField(args, "limit");
  const bSubmissionId = snapField(args, "submissionId");
  const bChainTipId = snapField(args, "chainTipId");
  const bReceiptId = snapField(args, "receiptId");
  if (typeof envSchema !== "string" || envSchema === ""
    || typeof envTs !== "number" || !Number.isInteger(envTs) || envTs < 0
    || !isUsableEpisode(envEp as string)
    || !isUsableId(envId) || !isUsableId(bSubmissionId) || !isUsableId(bChainTipId)
    || !isUsableId(bReceiptId) || typeof lim !== "number" || !Number.isInteger(lim) || lim < 1) {
    throw new RetentionFrameworkError("loop record args are malformed (ids non-blank, limit a positive integer)");
  }
  return {
    kind: "deferral-loop",
    schema: ENVELOPE_SCHEMA,
    id: envId as string,
    ts: envTs as number,
    episodeId: envEp as string,
    submissionId: bSubmissionId as string,
    chainTipId: bChainTipId as string,
    limit: lim as number,
    receiptId: bReceiptId as string,
  };
}

/* ================= settlement + disposition fold ================= */

export type SettlementVerdict =
  | { readonly verdict: "settled"; readonly forward: boolean }
  | { readonly verdict: "refused"; readonly reason: TailCitationFailure | "terminal-receipt" };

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
  const alreadyTerminal = snapField(args, "alreadyTerminal") === true;
  if (alreadyTerminal) return { verdict: "refused", reason: "terminal-receipt" };
  const citationSnap = snapField(args, "citation");
  const entriesSnap = snapField(args, "entries");
  if (citationSnap === null || citationSnap === undefined || typeof citationSnap !== "object") {
    return { verdict: "refused", reason: "chain-broken" };
  }
  const check = validateActiveTailCitation(citationSnap as TailCitation, entriesSnap as readonly DeferralChainEntry[]);
  if (check.ok === false) {
    // Preserve the step-1 door's discrimination verbatim
    // (cycle-2 E2#6): mismatch reasons are facts, not aliases.
    return { verdict: "refused", reason: check.reason };
  }
  return { verdict: "settled", forward: snapField(args, "tailFinalized") === true };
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
  readonly dischargedLoopIds?: readonly string[];
}): { readonly states: readonly LoopRecordState[]; readonly refused: readonly LoopDispositionEntry[] } {
  const loopSnapsOrNull = snapshotLoops(snapField(args, "loops"));
  const dispSnapsOrNull = snapshotDispositions(snapField(args, "dispositions"));
  const carrierRefused: LoopDispositionEntry[] = [];
  if (loopSnapsOrNull === null) {
    carrierRefused.push({ id: "<malformed-loops-carrier>", loopRecordId: "<malformed-loops-carrier>", decision: "malformed-carrier" });
  }
  if (dispSnapsOrNull === null) {
    carrierRefused.push({ id: "<malformed-dispositions-carrier>", loopRecordId: "<malformed-dispositions-carrier>", decision: "malformed-carrier" });
  }
  const loopSnaps = loopSnapsOrNull ?? [];
  const dispSnaps = dispSnapsOrNull ?? [];
  const discharged = new Set<string>(
    (snapArray(snapField(args, "dischargedLoopIds")) ?? []).filter((v): v is string => typeof v === "string"),
  );
  const refused: LoopDispositionEntry[] = [];
  const byLoop = new Map<string, LoopRecordState>();
  const seenLoopIds = new Set<string>();
  for (const loop of loopSnaps) {
    if (seenLoopIds.has(loop.id)) {
      // Duplicate loop ids refuse (cycle-1 E1-15): a second state
      // entry for one id would silently collapse in the Map.
      refused.push({ id: loop.id, loopRecordId: loop.id, decision: "duplicate-loop-id" });
      continue;
    }
    seenLoopIds.add(loop.id);
    byLoop.set(loop.id, {
      loop: loop as unknown as DeferralLoopEntry,
      disposition: null,
      dischargedByTerminal: discharged.has(loop.id),
      waived: false,
    });
  }
  const rawDisps = snapArray(snapField(args, "dispositions")) ?? [];
  // Per-loop episode binding BEFORE slot consumption (cycle-3
  // T3#1): a foreign-episode disposition for a loop never counts
  // and never consumes that loop's first-valid slot.
  const loopEpisodeOf = (loopId: string): string | null | undefined =>
    loopSnaps.find((l) => l.id === loopId)?.episodeId;
  const validIdx = new Set<number>();
  {
    const seenLoops = new Set<string>();
    for (let i = 0; i < dispSnaps.length; i++) {
      const d = dispSnaps[i]!;
      if (!d.shape.ok || seenLoops.has(d.loopRecordId)) continue;
      const loopEp = loopEpisodeOf(d.loopRecordId);
      // Loop episode ABSENT (null) fails closed too (cycle-3
      // TE-3): an unbound loop accepts no disposition — the
      // episode pairing is part of the binding, not optional.
      if (loopEp === undefined) continue;
      if (loopEp === null || d.episodeId !== loopEp) continue;
      seenLoops.add(d.loopRecordId);
      validIdx.add(i);
    }
  }
  for (let di = 0; di < dispSnaps.length; di++) {
    const d = dispSnaps[di]!;
    const original = rawDisps[di] as LoopDispositionEntry;
    const cur = byLoop.get(d.loopRecordId);
    if (!validIdx.has(di) || cur === undefined || cur.disposition !== null || cur.dischargedByTerminal) {
      refused.push(original);
      continue;
    }
    byLoop.set(d.loopRecordId, {
      loop: cur.loop,
      disposition: d.decision as LoopDecision,
      dischargedByTerminal: false,
      waived: d.decision === "waive-receipt",
    });
  }
  return { states: [...byLoop.values()], refused: [...carrierRefused, ...refused] };
}

/* ================= clean-predicate inputs (GR-n) ================= */

/** Owed work in a window: receipts whose ACTIVE-generation chain
 * range covers `cycle` (from the receipt's original window through
 * the active tail's window) and have not settled. Prior-generation
 * obligations are superseded by a reset (their notes live only in
 * historical boundaries) — only the ACTIVE generation's range
 * counts. Early-settled receipts owe nothing in any window. */
export interface ReceiptCleanInput {
  readonly submissionId: string;
  readonly state: ReceiptDerivedState;
  readonly chain: readonly DeferralChainEntry[];
  /** The receipt's ORIGINAL window cycle (C3-F4 range head for
   * generation 0) — REQUIRED (cycle-5 TH-4): absent/null means
   * the range head is UNKNOWN and the receipt contributes no
   * note (callers that minted the receipt know its window;
   * silently substituting the first deferral's target window
   * would drop the obligation's first window). Reset
   * generations range from their head regardless. */
  readonly receiptWindowCycle: number | null;
}

function cleanRangeLo(r: ReceiptCleanInput, chainSnaps: readonly EntrySnap[]): number | null {
  const gens = segmentGenerations(chainSnaps as unknown as DeferralChainEntry[]);
  if (gens.length === 0) return null;
  const active = gens[gens.length - 1]!;
  if (active.index === 0) {
    const rw = snapField(r, "receiptWindowCycle");
    if (typeof rw === "number" && Number.isInteger(rw) && rw >= 0) return rw;
    return null;
  }
  const headSnap = chainSnaps.find((c) => c.id === active.head.id);
  // Malformed/absent head window: the range head is UNKNOWN —
  // the obligation cannot be placed (cycle-1 E1-17: never default
  // to cycle 0, which would fabricate an obligation range).
  return headSnap?.windowCycle ?? null;
}

export function owedWorkInWindow(args: {
  readonly receipts: readonly ReceiptCleanInput[];
  readonly cycle: number;
}): readonly string[] {
  const owed: string[] = [];
  const cycle = snapField(args, "cycle");
  if (typeof cycle !== "number" || !Number.isInteger(cycle) || cycle < 0) return owed;
  for (const raw of snapArray(snapField(args, "receipts")) ?? []) {
    const r = raw as ReceiptCleanInput;
    const st = snapField(r, "state") as ReceiptDerivedState | null;
    if (st === null || typeof st !== "object" || snapField(st, "state") !== "deferred") continue;
    const chainSnaps = snapshotEntries(snapField(r, "chain"));
    if (chainSnaps === null || chainSnaps.length === 0) continue;
    const lo = cleanRangeLo(r, chainSnaps);
    if (lo === null) continue;
    const sub = snapField(r, "submissionId");
    if (typeof sub === "string" && cycle >= lo) owed.push(sub);
  }
  return owed;
}

/** Clean-predicate input: ANY deferred receipt blocks clean —
 * one or ten (GR-n `gr-n-one-or-ten-block-clean`). The predicate
 * consumes DERIVED state, never deferral-record counts. */
export function blocksClean(args: {
  readonly receipts: readonly { readonly submissionId: string; readonly state: ReceiptDerivedState }[];
}): boolean {
  const arr = snapArray(snapField(args, "receipts"));
  if (arr === null) return true;
  return arr.some((raw) => {
    const st = snapField(raw, "state");
    // Malformed element/state blocks (cycle-2 T2#10): a clean
    // predicate over unreadable input fails CLOSED.
    if (st === null || typeof st !== "object") return true;
    const kind = snapField(st, "state");
    return kind === "deferred" || kind !== "terminal" && kind !== "open";
  });
}

/** Standing-note derivation (GR-n): one note per deferred receipt
 * whose window range covers `cycle`, citing the active tail.
 * Cleared at the first boundary after the terminal outcome lands
 * (settled receipts derive `terminal`, never `deferred`, so the
 * note disappears by construction). Forward settlement extends
 * the range's TAIL (the obligation rides at the closed tail
 * window until settled), never its head. */
export function standingNotes(args: {
  readonly receipts: readonly ReceiptCleanInput[];
  readonly cycle: number;
}): readonly { readonly submissionId: string; readonly viaDeferralId: string; readonly frozen: boolean; readonly loopRecordId: string | null }[] {
  const notes: { submissionId: string; viaDeferralId: string; frozen: boolean; loopRecordId: string | null }[] = [];
  const cycle = snapField(args, "cycle");
  if (typeof cycle !== "number" || !Number.isInteger(cycle) || cycle < 0) return notes;
  for (const raw of snapArray(snapField(args, "receipts")) ?? []) {
    const r = raw as ReceiptCleanInput;
    const st = snapField(r, "state") as Extract<ReceiptDerivedState, { state: "deferred" }> | null;
    if (st === null || typeof st !== "object" || snapField(st, "state") !== "deferred") continue;
    const chainSnaps = snapshotEntries(snapField(r, "chain"));
    if (chainSnaps === null || chainSnaps.length === 0) continue;
    const lo = cleanRangeLo(r, chainSnaps);
    if (lo === null || cycle < lo) continue;
    const gens = segmentGenerations(chainSnaps as unknown as DeferralChainEntry[]);
    const active = gens[gens.length - 1]!;
    const sub = snapField(r, "submissionId");
    if (typeof sub !== "string") continue;
    notes.push({
      submissionId: sub,
      viaDeferralId: active.tail.id,
      frozen: snapField(st, "frozen") === true,
      loopRecordId: typeof snapField(st, "frozenLoopId") === "string" ? (snapField(st, "frozenLoopId") as string) : null,
    });
  }
  return notes;
}
