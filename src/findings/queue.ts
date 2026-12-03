/**
 * `queue.ts` — the owner-act finalization queue (§14.12.2 step 5
 * state machine (a)–(d), draft v38): the three pinned queue predicates
 * (P1 transport match / P2 integrity / P3 effect completion), the
 * PRE-DRAIN FULL SCAN, the TRIPLE identity
 * `(channelOpenRecordId, channelId, actId)`, the drain with its NAMED
 * DEFERRED-EFFECT EXCUSE, the quiesce-stall conversion rule with the
 * replayable wait anchor, and void-on-retire for a retired duplicate
 * channel.
 *
 * NDR-v CALLER SWEEP (MAJOR-5 of the implementation mapping): the
 * shared effect-exception predicate lives in `fold.ts#effectException`;
 * each of the three queue sites below (P3, the drain excuse, the stall
 * paragraph) carries its OWN exclusion clause citing NDR-v and re-uses
 * that single predicate — one prefix, one classification. A caller-
 * local copy of the exception test is the defect the sweep defuses:
 * the v26 BLOCKER (R5-C19-2) was exactly the queue classing a
 * confirmed-unsettled cure act B from its own text while the fold
 * exempted it.
 *
 * THE TRAPS this module defuses (each has a pinned test):
 *   - resume-at-first-unmatched drain (v15 bypass): the scan runs over
 *     EVERY durable entry — including P1-matched and ALREADY-DRAINED
 *     ones — before any drain consumes anything; partial drain and
 *     crash replay identically.
 *   - `(channelId, actId)` identity fusion (C11-M7): identity is the
 *     TRIPLE; a second `channel-open` reusing a `channelId` never
 *     fuses the two streams' acts, the duplicate's entries are refused
 *     while the collision episode is open, and the refusal CITES the
 *     duplicate channel-open record id (it is IN the entry identity).
 *   - voided-entry quiescence failure (C12-M5): a VOIDED entry of a
 *     retired channel is excluded from all three predicates, from the
 *     duplicate scan's pair formation, and from the drain.
 *   - stranded cancelled cure (R5-C20P-3): P3 consumes the
 *     cancellation record as clearing evidence — the vacated
 *     settlement id is never an owed effect.
 *   - stall livelock: a drain making no progress for
 *     `quiesceWaitMaxMs` converts class B → class O via the DURABLE,
 *     replayable `finalization-wait-anchor` (the anchor timestamp is
 *     the fact; the timer is re-derived on every replay — a
 *     wall-clock-only timer would make crash windows nondeterministic).
 */

import { effectException, type DeferredEffectClass } from "./fold.js";
import { conditionByCode, registerCondition } from "./records.js";
import type { CanonicalCondition, ConditionRegistryView } from "./records.js";

/* ────────────────────────────────────────────────────────────────────────
 * Identity & entry shapes (§14.12.2 identity inventory, v9 c7-B3;
 * dedup key v10 c8-M7; triple re-pin v17 c11 finding 7).
 * ──────────────────────────────────────────────────────────────────────── */

/** Episode-unique queue receipt id (monotonic per-writer counter +
 * writer id — content may repeat, receipt ids NEVER do). */
export type QueueReceiptId = string;

/** Envelope `recordId` of the durable `channel-open` record that
 * minted a channel (a channel cannot forge another channel's record
 * id — the appender copies it from session state set when the
 * channel-open was appended). */
export type ChannelOpenRecordId = string;

/** Channel-assigned act id, stable across redelivery of the same
 * confirmation. */
export type ActId = string;

/** The globally-unique act identity: the TRIPLE. Under channel-id
 * uniqueness the first two components collapse to one authority; on a
 * `channel-id-collision` they keep the two streams DISTINCT. */
export interface ActIdentity {
  readonly channelOpenRecordId: ChannelOpenRecordId;
  readonly channelId: string;
  readonly actId: ActId;
}

/** Triple equality (identity comparison everywhere in this module). */
export function sameIdentity(a: ActIdentity, b: ActIdentity): boolean {
  return (
    a.channelOpenRecordId === b.channelOpenRecordId &&
    a.channelId === b.channelId &&
    a.actId === b.actId
  );
}

/** Canonical payload bytes of the entry/act (byte-identity is P2's
 * second conjunct — compared as canonical strings, never `===` on
 * objects). */
export type CanonicalPayload = string;

/** One durable queue-file entry (append-only queue file, written
 * under the SAME S5 flock as the log). */
export interface QueueEntry extends ActIdentity {
  /** File order (FIFO), dense from 1. */
  readonly seq: number;
  readonly queueReceiptId: QueueReceiptId;
  readonly payload: CanonicalPayload;
  /** True once the drain has appended this entry to the log. Drain
   * state is durable; the entry is never rewritten (append-only file
   * — the flag is the fold's view over the drain log, supplied by the
   * caller). */
  readonly drained: boolean;
  /** True once voided by a `history-integrity-disposition`
   * (retire-duplicate-channel). VOIDED ⇒ excluded from P1–P3, from
   * the duplicate scan's pair formation, and from the drain; a
   * DRAINED entry is consumed fact and is NEVER voided or un-run
   * (v21 c14 finding 3). */
  readonly voided: boolean;
  /** Effect-binding view of the matched act (supplied by the caller
   * from the fold): absent for unmatched entries. */
  readonly effect?: EntryEffectView;
}

/** The NDR-v effect view of the P1-matched act. `exceptionClass`
 * feeds the SHARED fold predicate (never a local copy):
 *  - "permanently-refused": filing-class act whose intake appended a
 *    permanent refusal in the drain pass (excuse class (i));
 *  - "derived-settlement": a confirmed, unsettled, un-cancelled
 *    `residual-cure` act whose effect is the derived settlement id
 *    that cannot exist before the evidence arrives (excuse class
 *    (ii)) — digest equality vs the expected settlement digest is
 *    REQUIRED by the shared predicate;
 *  - "settlement" / "other": NOT exempt.
 *  `effectAbsentByDefinition` is the EMPTY-effect-ops clarification
 *  (v35 cycle-19 fold M2: `lineage-edge-retire` /
 *  `residual-cure-cancel` — nothing is absent, no excuse owed; and
 *  cancellation: the cancellation record IS the clearing evidence,
 *  R5-C20P-3). */
export interface EntryEffectView {
  /** True iff every authorized effect record of the matched act is
   * present in the log (effectApplied, replay-derived). */
  readonly effectPresent: boolean;
  /** True for a `residual-cure` act confirmed, UNSETTLED and
   * un-cancelled (the NDR-v named exception). */
  readonly isUnsettledCure: boolean;
  /** True for a cure exited by a validated `residual-cure-cancel`
   * (terminal-by-cancellation — the cancellation record is the
   * clearing evidence, so nothing is owed). */
  readonly isCancelledCure: boolean;
  /** True for the CLOSED EMPTY-effect ops (their effect set IS the
   * empty set; vacuously applied — not an effect-less drain). */
  readonly isEmptyEffectOp: boolean;
  /** Shared-predicate exception class (only consulted when
   * effectPresent is false). */
  readonly exceptionClass?: DeferredEffectClass;
  /** Produced effect digest, if any (derived-settlement equality
   * operand of the shared predicate). */
  readonly effectDigest?: string | null;
  /** Expected settlement digest for the derived settlement id. */
  readonly expectedEffectDigest?: string | null;
}

/* ────────────────────────────────────────────────────────────────────────
 * The three pinned predicates (v17 c11 finding 6). Evaluated per
 * DURABLE entry over the WHOLE queue file, every entry, on every
 * recovery — never lazily, never only for entries not yet matched.
 * "matched" elsewhere in the schema means P1 only.
 * ──────────────────────────────────────────────────────────────────────── */

/** The matched log act (the P1 target as the queue consumes it). */
export interface LogActView extends ActIdentity {
  readonly queueReceiptId: QueueReceiptId;
  readonly payload: CanonicalPayload;
}

/** P1 transport match: the log contains an `owner-act` whose TRIPLE
 * equals the entry's. Receipt equality is NOT a matching condition —
 * it is enforced structurally at append (a conforming appender never
 * creates a second entry for an existing triple; same-act append
 * returns the EXISTING entry with its ORIGINAL receipt). VOIDED
 * entries are excluded (v19 c12 finding 5). */
export function p1TransportMatch(
  entry: QueueEntry,
  acts: readonly LogActView[],
): LogActView | null {
  if (entry.voided) return null;
  for (const act of acts) if (sameIdentity(entry, act)) return act;
  return null;
}

/** C10-F1: count of acts carrying the entry's TRIPLE. A conforming
 * log holds AT MOST ONE act per triple (the S5 transport refuses a
 * divergent same-id append); >1 means the append protocol was
 * violated below the queue. `p1TransportMatch` returning the FIRST
 * match in that case let P2 compare the entry against an ARBITRARY
 * twin — the twin's receipt/payload divergence was never seen, and
 * the entry settled against whichever act happened to agree
 * (fail-open). THE PRE-DRAIN SCAN consumes the count and faults
 * every twin-carrying entry (`ambiguous-log-match`), so neither the
 * DRAIN nor any predicate evaluation ever runs against an arbitrary
 * twin. */
export function p1MatchCount(entry: QueueEntry, acts: readonly LogActView[]): number {
  if (entry.voided) return 0;
  let n = 0;
  for (const act of acts) if (sameIdentity(entry, act)) n++;
  return n;
}

/** Terra v38 round-2 C3 T3-F2 (MAJOR): the UNIQUE triple match — the
 * act carrying the entry's triple, or null when ZERO OR MORE THAN ONE
 * match. `p1TransportMatch`'s first-match selection over twins made
 * P2 order-dependent (the same ambiguous act set emitted different
 * receipt/payload divergence faults depending on the act-array
 * order — see `p1MatchCount`'s docstring: "predicate evaluation must
 * not run against an arbitrary twin"). THE SCAN's reference selection
 * uses this: an ambiguous set contributes ONLY the
 * `ambiguous-log-match` fault; P2 comparisons run against a unique
 * act or the group-internal anchor, never against an arbitrary twin,
 * so the emitted fault SET is permutation-invariant. */
export function uniqueMatch(entry: QueueEntry, acts: readonly LogActView[]): LogActView | null {
  if (entry.voided) return null;
  let found: LogActView | null = null;
  for (const act of acts) {
    if (sameIdentity(entry, act)) {
      if (found !== null) return null; // ambiguous: never pick one
      found = act;
    }
  }
  return found;
}

/* ─── v39 owner ruling: canonical-twin adjudication ───────────────────────
 * The documented IN-BAND REPAIR for `ambiguous-log-match` (§14.12.2, v39):
 * closing the fault via `history-integrity-disposition` carries a
 * canonical-identity adjudication — the owner names WHICH twin act is
 * canonical. The log is append-only: the byte count NEVER drops; the
 * ambiguity is resolved at the AUTHORITY level, not the byte level. The
 * queue consumes the ruling as a view and evaluates the faulted entry's
 * predicates against the adjudicated act ALONE — deterministic and
 * twin-order-independent (the residual-twins hold's whole point).
 *
 * Discriminator: the canonical act's `queueReceiptId` — the receipt is
 * the unique durable identifier an act carries (a conforming channel
 * never assigns one receipt twice within an episode). The TRIPLE cannot
 * discriminate twins BY DEFINITION (twins share the triple — that IS the
 * ambiguity), so a ruling naming only the triple would resolve to every
 * twin and is useless here.
 *
 * Fail-closed resolution (the ruling may ONLY narrow, never invent):
 *  - no ruling for the fault identity → unresolved (hold stands);
 *  - the ruling names a receipt carried by ZERO acts of the entry's
 *    triple → unresolved (a dangling ruling references nothing —
 *    wiring bug or unrepaired log; the hold stands);
 *  - the ruling names a receipt carried by MORE THAN ONE act of the
 *    triple (byte-identical duplicate acts — the receipt is not a
 *    discriminator in that degenerate case) → unresolved (hold stands);
 *  - exactly ONE act matches triple + receipt → THAT act is the
 *    predicate target; the ordinary evaluateEntry path decides, and
 *    the residual-twins hold is genuinely lifted (closed = repaired).
 * A ruling NEVER bypasses the predicates and NEVER selects by array
 * position. */

/** The owner's canonical-identity adjudication of one `ambiguous-log-match`
 * fault: faultIdentity is `kind:affectedRecordId` = `ambiguous-log-match:${entrySeq}`
 * (the same identity string the fault views use); canonicalQueueReceiptId
 * is the receipt of the act adjudicated canonical among the twins. */
export interface CanonicalTwinRuling {
  readonly faultIdentity: string;
  readonly canonicalQueueReceiptId: QueueReceiptId;
}

/** Fault identity of the `ambiguous-log-match` a ruling adjudicates. */
export function ambiguousFaultIdentity(entrySeq: number): string {
  return `ambiguous-log-match:${entrySeq}`;
}

/** Resolve the canonical act for an entry under the materialized ruling
 * map. Returns null when NO ruling applies or the ruling fails closed
 * (zero or >1 triple-matching acts carry the named receipt) — callers
 * MUST treat null as "the residual-twins hold stands". */
export function resolveCanonicalTwinAct(
  entry: QueueEntry,
  acts: readonly LogActView[],
  rulings: ReadonlyMap<string, QueueReceiptId>,
): LogActView | null {
  if (entry.voided) return null;
  const receipt = rulings.get(ambiguousFaultIdentity(entry.seq));
  if (receipt === undefined) return null;
  let found: LogActView | null = null;
  for (const act of acts) {
    if (sameIdentity(entry, act) && act.queueReceiptId === receipt) {
      if (found !== null) return null; // >1 act on the canonical receipt: fail closed
      found = act;
    }
  }
  return found; // null ⇒ dangling ruling: fail closed
}

/** Terra v39 round-7 F1 (MAJOR): the SHARED rulings materializer —
 * the view is a one-shot `Iterable` (the T5-F3/T6-F1 trap) and BOTH
 * consumers (the DRAIN's residual-twins release and, since this fix,
 * the SCAN's rule-aware drift reference) need it, so the poison/drop
 * validation exists exactly ONCE. Entry validation is
 * FAIL-CLOSED-by-omission: a malformed ruling is DROPPED (the entry
 * keeps its residual hold rather than trusting garbage).
 * CONFLICTING rulings for one fault identity (the same id naming two
 * different receipts) POISON the id: the entry's hold stands — an
 * owner record set that contradicts itself adjudicates nothing.
 * Idempotent over its own output (callers that must consume the view
 * twice materialize once and re-materialize from the Map). */
export function materializeCanonicalTwinRulings(
  source: Iterable<CanonicalTwinRuling> | undefined,
): Map<string, QueueReceiptId> {
  const rulings = new Map<string, QueueReceiptId>();
  const poisoned = new Set<string>();
  for (const r of source ?? []) {
    if (!r || typeof r.faultIdentity !== "string" || r.faultIdentity.length === 0 || typeof r.canonicalQueueReceiptId !== "string" || r.canonicalQueueReceiptId.length === 0) continue;
    const prev = rulings.get(r.faultIdentity);
    if (prev === undefined) rulings.set(r.faultIdentity, r.canonicalQueueReceiptId);
    else if (prev !== r.canonicalQueueReceiptId) poisoned.add(r.faultIdentity);
  }
  for (const id of poisoned) rulings.delete(id);
  return rulings;
}

/** Terra v39 round-7 F1 (MAJOR): the rule-aware drift/P2 reference.
 * The plain `uniqueMatch` answers null on a twin set, and the scan
 * fell back to the group-internal anchor — even when the owner had
 * ALREADY adjudicated a canonical twin (`canonicalTwinRulings`): the
 * drain releases such an entry (predicates against the ruled act,
 * `resolveCanonicalTwinAct`), yet the scan's P2 coverage never
 * compared the entry against that ruled act, so entry-vs-canonical
 * drift produced NO `queue-receipt-divergence` / `queue-payload-
 * divergence` fault for disposition — a P2 surprise at evaluation
 * with no durable fault record (the v38 rule: P2 coverage spans
 * EVERY durable entry, and the reference is the MATCHED owner-act).
 * Resolution: the unique act when one exists (a ruling is a NO-OP on
 * a unique match — pinned), else the RULING-RESOLVED canonical act
 * (fail-closed: dangling/conflicting/degenerate rulings resolve to
 * null exactly like the drain's release path), else null — the
 * caller's anchor fallback. Deterministic and twin-order-independent:
 * `resolveCanonicalTwinAct` never selects by position. */
function rulingAwareMatch(
  entry: QueueEntry,
  acts: readonly LogActView[],
  rulings: ReadonlyMap<string, QueueReceiptId>,
): LogActView | null {
  return uniqueMatch(entry, acts) ?? resolveCanonicalTwinAct(entry, acts, rulings);
}

/** P2 integrity: the entry's `queueReceiptId` equals the receipt
 * cited by the P1-matched log act AND its canonical payload is
 * byte-identical to that act's. Drift detected at the PRE-DRAIN SCAN
 * (as `queue-receipt-divergence`), never as a first-drain skip. A
 * different payload under an existing identity is the append-time
 * conflict (refused + needs-owner), not a P2 pass/fail. */
export function p2Integrity(
  entry: QueueEntry,
  matched: LogActView | null,
): boolean {
  if (entry.voided || matched === null) return false;
  return entry.queueReceiptId === matched.queueReceiptId && entry.payload === matched.payload;
}

/**
 * P3 effect completion: if P1 is matched, the matched act's effect
 * record is also present. A landed act without its effect is class B
 * (effect owed, c8-B1) — it fails the emptiness test and is NEVER
 * "unmatched" in the transport sense. Exclusions (NDR-v caller-sweep
 * clause, each its own named route — a P3 failure that is excluded
 * here must be reported as NOT owed):
 *   - a confirmed, unsettled, UN-cancelled `residual-cure` act
 *     (v27 R5-C19-2 sweep — not an owed effect, never fails the
 *     emptiness test), classified through the SHARED
 *     `fold.ts#effectException` predicate;
 *   - a `residual-cure` act exited by a validated
 *     `residual-cure-cancel` (v28 R5-C20P-3 — terminal-by-
 *     cancellation per NDR-l; the cancellation record IS the
 *     clearing evidence, the vacated settlement id is never owed);
 *   - the CLOSED EMPTY-effect ops (`lineage-edge-retire`,
 *     `residual-cure-cancel` — effect set empty by definition,
 *     vacuously applied; the EMPTY clause, not an excuse).
 */
export interface P3Result {
  readonly matched: boolean;
  /** True iff the act's effect obligation is satisfied OR excluded
   * (never owed). False ⇒ class B, effect owed, recovery drives it. */
  readonly settled: boolean;
  /** True iff the exclusion route applied (reported separately so
   * the caller can assert one-prefix-one-classification against the
   * fold). */
  readonly excluded: boolean;
  /** "owed" when settled is false. */
  readonly why:
    | "present"
    | "excluded-cure-unsettled"
    | "excluded-cancelled"
    | "excluded-empty-ops"
    | "owed"
    | "missing-effect-view"
    | "unmatched";
}

export function p3EffectCompletion(
  entry: QueueEntry,
  matched: LogActView | null,
): P3Result {
  if (entry.voided) return { matched: false, settled: true, excluded: false, why: "unmatched" };
  if (matched === null) return { matched: false, settled: true, excluded: false, why: "unmatched" };
  const eff = entry.effect;
  if (eff === undefined) {
    // Audit fix (this cycle, P3-missing-view; POLARITY corrected by
    // terra C1 cycle C3-F1): a MATCHED entry with NO effect view is
    // a CALLER WIRING failure — the fold supplies the effect binding
    // for every P1-matched act (§14.12.2). The v1 shape treated
    // `undefined` as the "present" path; the v2 shape labelled it an
    // EXCLUSION with settled:true — which still blessed the missing
    // view: evaluateEntry computed no failure and isStallCandidate
    // said no, so the boundary went QUIESCENT over an unclassified
    // owed effect. FAIL CLOSED the only way the predicates read:
    // settled:false, excluded:false — the act is OWED, the queue is
    // non-empty (C6-F1/Terra C5: the entry is deliberately NOT a
    // stall candidate — isStallCandidate returns false for this
    // `why` even alongside a co-occurring P1/P2 fault; the `why`
    // routes it to the caller's wiring disposition, never to
    // transferable needs-owner work).
    return { matched: true, settled: false, excluded: false, why: "missing-effect-view" };
  }
  if (eff.effectPresent) {
    return { matched: true, settled: true, excluded: false, why: "present" };
  }
  // NDR-v caller-site exclusion, clause by clause (each cites NDR-v;
  // the shared predicate classifies — a local copy is the swept defect):
  if (eff.isCancelledCure) {
    return { matched: true, settled: true, excluded: true, why: "excluded-cancelled" };
  }
  if (eff.isEmptyEffectOp) {
    return { matched: true, settled: true, excluded: true, why: "excluded-empty-ops" };
  }
  if (
    eff.isUnsettledCure &&
    // Excuse class (ii), two shapes: the derived settlement record
    // simply does not exist yet (effectDigest absent — that ABSENCE
    // is what "unsettled" encodes; the named excuse covers it), or a
    // candidate settlement value exists and re-digests to the
    // expected derived-settlement digest (classified through the
    // SHARED fold predicate — a MISMATCH fails closed, owed).
    (eff.effectDigest == null ||
      effectException({
        effectKind: "residual-cure",
        class: eff.exceptionClass ?? "derived-settlement",
        effectDigest: eff.effectDigest,
        expectedEffectDigest: eff.expectedEffectDigest ?? null,
      }))
  ) {
    return { matched: true, settled: true, excluded: true, why: "excluded-cure-unsettled" };
  }
  return { matched: true, settled: false, excluded: false, why: "owed" };
}

/** Queue emptiness for quiescence: an entry makes the queue NON-EMPTY
 * iff it fails ANY of P1, P2, P3 (voided entries excluded). Partial
 * drain replays identically — drain resumes at the first entry
 * failing P1 and drained-prefix entries dedup by the composite rule
 * (no drain cursor). */
export interface EntryPredicateReport {
  readonly seq: number;
  readonly p1: boolean;
  readonly p2: boolean;
  readonly p3: P3Result;
  /** True iff the entry fails at least one predicate. */
  readonly fails: boolean;
}

export function evaluateEntry(entry: QueueEntry, matched: LogActView | null): EntryPredicateReport {
  const p1 = matched !== null;
  const p2 = p2Integrity(entry, matched);
  const p3 = p3EffectCompletion(entry, matched);
  // A VOIDED entry is excluded from all three; unmatched is only a
  // failure while the entry is live.
  const fails = !entry.voided && (!p1 || !p2 || !p3.settled);
  return { seq: entry.seq, p1, p2, p3, fails };
}

/* ────────────────────────────────────────────────────────────────────────
 * Pre-drain full scan (v17 c11 finding 6, normative before/after):
 * BEFORE the drain consumes ANY entry — on every startup and before
 * every quiescence check — scan EVERY durable entry, INCLUDING
 * P1-matched and already-drained entries, ordered by seq, first
 * failure wins (per the drain ordering; the fault LIST itself is
 * complete). (i) duplicate act identities (same TRIPLE twice — a
 * nonconforming append); (ii) receipt drift (P2).
 * ──────────────────────────────────────────────────────────────────────── */

export type ScanFault =
  /** Same TRIPLE twice with BYTE-IDENTICAL payloads: the SINGLE drift
   * algorithm of §14.12.3 (v21 c14 finding 2) — reference is the
   * matched owner-act's receipt when that act exists, else the
   * FIRST-APPENDED entry's receipt; EVERY entry drifting from the
   * reference faults. Before any act exists this reduces to "the
   * second (non-first) entry drifts". */
  | { kind: "queue-receipt-divergence"; seq: number; identity: ActIdentity; entryReceiptId: QueueReceiptId; referenceReceiptId: QueueReceiptId }
  /** Same TRIPLE twice with DIFFERING payloads: append-conflict
   * needs-owner — decided by the two queue entries ALONE (v18
   * finding 3: before the first drain no owner-act exists to
   * consult). */
  | { kind: "append-conflict"; seq: number; identity: ActIdentity; conflictWithSeq: number }
  /** An entry citing a DUPLICATE channel-open: while a
   * `channel-id-collision` episode is open, entries whose
   * `channelOpenRecordId` equals the duplicate channel-open's record
   * id are NOT drained (refused per entry, episode stays
   * needs-owner); first-channel entries drain normally. */
  | { kind: "duplicate-channel-refusal"; seq: number; channelOpenRecordId: ChannelOpenRecordId }
  /** C10-F2 (flash audit #1 of this fix): the entry's TRIPLE is
   * carried by MORE THAN ONE log act — an append-protocol violation
   * below the queue. The fault MUST fire in the SCAN, not merely in
   * the classification pass: a fault that does not block the DRAIN
   * directs the caller to append over an ambiguous match (and lets
   * the entry's own row settle against an arbitrary twin). Owner
   * disposition: repair the log. */
  | { kind: "ambiguous-log-match"; seq: number; identity: ActIdentity; matchCount: number }
  /** Terra C1 cycle F3 (HIGH): the entry's TRIPLE matches a log act
   * and the RECEIPTS agree, but the canonical PAYLOADS differ — a
   * P2 byte-integrity violation visible in the scan. v1's scan
   * checked only the receipt against the matched act, so a payload
   * divergence passed the scan (`drainable: true`), the entry got
   * APPENDED, and P2 failed only later at evaluation — too late to
   * block the append. Byte integrity is a pre-drain condition. */
  | { kind: "queue-payload-divergence"; seq: number; identity: ActIdentity }
  /** Terra audit C3T-1 (HIGH): the SAME row (triple, payload AND
   * receipt byte-identical to the first-appended entry of its
   * group) appears MORE THAN ONCE in the durable queue. The drift
   * algorithm cannot see it (nothing drifts from an identical
   * reference), so v1 SCHEDULED BOTH for append in the first pass,
   * and on replay both rows were indistinguishable and skipped
   * "already logged" — the duplicate vanished into clean
   * quiescence instead of being reported. A durable duplicate is
   * an exactly-once violation: fault it, hold it for the owner.
   * Contract: docs/11-orchestrator-schema.md v37 — `duplicate-identical-row`
   * in the closed faultKind union, identity (faultKind, affectedRecordId =
   * the repeat's seq). */
  | { kind: "duplicate-identical-row"; seq: number; identity: ActIdentity; firstSeq: number };

export interface ScanInput {
  readonly entries: readonly QueueEntry[];
  readonly acts: readonly LogActView[];
  /** Record ids of channel-open records that COLLIDE (same
   * `channelId` opened twice) — the open-episode view supplied by
   * the fold (§14.12.3 `channel-id-collision`). */
  readonly duplicateChannelOpenRecordIds?: Iterable<ChannelOpenRecordId>;
  /** Set ONLY by `validateRetire`: the channel-open record id whose
   * retirement is being validated (the collision fault's
   * affectedRecordId). */
  readonly retireChannelOpenRecordId?: ChannelOpenRecordId;
  /** Terra C1 cycle C3-F4: the collision-fault VIEW for the retire —
   * true iff a `channel-id-collision` episode over
   * `retireChannelOpenRecordId` is OPEN (supplied by the fold, like
   * `duplicateChannelOpenRecordIds`). Collision validity is an
   * INPUT, never inferred from the void list: a legal retire may
   * carry an EMPTY void list (the collision has no undrained
   * entries). */
  readonly retireCollisionFaultOpen?: boolean;
  /** Postqueue terra C1 T1-F2 (MAJOR): the DURABLE disposition view —
   * the identity (`kind:affectedRecordId` = `kind:seq`) of every
   * fault closed by a `history-integrity-disposition` on the replayed
   * prefix (supplied by the fold, like the collision view). A
   * DETECTED fault whose identity is dispositioned CLOSED is NOT
   * re-emitted: §14.12.3 dedups faults by identity and a closed fault
   * is never reopened by a re-detection — v1 of the scan re-raised
   * every closed fault, so a disposition could never unblock an
   * unchanged queue (the barrier stopped EVERY pass forever).
   * Blocking is a property of OPEN faults only. */
  readonly closedFaultIdentities?: Iterable<string>;
  /** Terra v38 round-2 C3 T3-F3 (MAJOR): the DURABLE OPEN-fault view —
   * the identity (`kind:seq`, same string as `closedFaultIdentities`)
   * of every fault recorded on an EARLIER pass whose disposition is
   * still pending. §14.12.2: a fault stands until dispositioned —
   * the scan only re-emits what the CURRENT inputs still detect, so
   * when a drift reference shifts (a matching act arrives with a
   * different receipt and the entry no longer drifts against it),
   * the durable fault MUST keep blocking its entry: drain merges this
   * view with the re-detected faults by identity (supplied by the
   * fold, like the closed view). Without it an open fault silently
   * disappeared from the blocking computation. */
  readonly openFaultIdentities?: Iterable<string>;
  /** v39 owner ruling (§14.12.2 canonical-twin adjudication): the
   * DURABLE adjudication view — every closed `ambiguous-log-match`
   * fault whose `history-integrity-disposition` named the CANONICAL
   * twin act (faultIdentity → canonical receipt, see
   * `CanonicalTwinRuling`). Consumed by the DRAIN's residual-twins
   * branch (see `p1MatchCount` hold site): a fault dispositioned
   * closed WITH a ruling releases its entry — predicates evaluate
   * against the adjudicated act alone; the same fault closed WITHOUT
   * a ruling keeps the residual-twins hold (closing a record never
   * repaired the log — status quo). EMISSION is ruling-blind BY
   * DESIGN: an OPEN ambiguity fault blocks through the fault views
   * regardless of any ruling (an adjudication without disposition is
   * not a closure), and a CLOSED fault is never re-emitted (T1-F2),
   * so emission suppression would change nothing. The DRIFT/P2
   * REFERENCE is NOT ruling-blind (round-7 terra-F1): a ruled entry
   * compares against the adjudicated act via `rulingAwareMatch`, so
   * entry-vs-canonical drift is recorded as a durable
   * `queue-receipt-divergence`/`queue-payload-divergence` fault
   * rather than surprising the caller at evaluation with no record.
   * Materialized ONCE at drain entry (the one-shot-Iterable trap —
   * T5-F3/T6-F1; a standalone scan call materializes it itself). */
  readonly canonicalTwinRulings?: Iterable<CanonicalTwinRuling>;
}

export interface ScanResult {
  /** Ordered by seq, first failure wins for the drain ordering. */
  readonly faults: ScanFault[];
  /** True iff the queue may drain at all (no blocking fault). */
  readonly drainable: boolean;
}

/** Terra C1 cycle F4 (HIGH): WHICH faults freeze the FIFO pass. A
 * P2/append-protocol fault (drift, append-conflict, ambiguous match,
 * payload divergence) means the drain may append NOTHING past its
 * seq — appending a later entry over an unresolved earlier one
 * breaks the FIFO ordering the boundary's replay determinism rests
 * on, and `drainable: false` was being computed while the drain loop
 * ignored it (the probe: fault@seq1, `drainedSeqs: [2]` — a clean
 * entry overtaking an unresolved fault). A
 * `duplicate-channel-refusal` is the named EXCEPTION: it is a
 * per-entry refusal (entries of the FIRST channel drain untouched
 * regardless of position — C11-M7 pinned), never a pass blocker. */
export function isPassBlockingFault(f: ScanFault): boolean {
  return f.kind !== "duplicate-channel-refusal";
}

/** A row is a DUPLICATE when its (payload, receipt) pair is byte-identical
 * to an EARLIER same-triple row (§14.12.3, v37). Linear pass over the
 * group in seq order; repeats of the same pair each fault against the
 * FIRST occurrence (Map, not find — C4-5: no quadratic scan). */
function duplicatePairCheck(group: readonly QueueEntry[], faults: ScanFault[]): void {
  const firstSeqByPair = new Map<string, number>();
  for (const e of group) {
    const pairKey = JSON.stringify([e.payload, e.queueReceiptId]);
    const firstSeq = firstSeqByPair.get(pairKey);
    if (firstSeq !== undefined) {
      faults.push({ kind: "duplicate-identical-row", seq: e.seq, identity: triple(e), firstSeq });
    } else {
      firstSeqByPair.set(pairKey, e.seq);
    }
  }
}

/** Terra C2 cycle T2-F1 (MED): the queue-entry identity rule of
 * §14.12.2 (v37) — the numeric `seq` IS the durable queueId: file
 * order, dense from 1, unique within the queue file. A view carrying
 * a seq outside that domain (negative, fractional, NaN/Infinity) or
 * two entries on one seq is a writer/caller bug, and v1 SCHEDULED
 * such rows for append and retirement anyway (probe:
 * `drainedSeqs: [-1]`, `validateRetire([NaN]) -> ok:true`). The scan
 * is the single entry point of BOTH drain paths, so it fails closed
 * on a malformed view: a malformed view is a wiring bug (same class
 * as `missing-effect-view`), not queue state to disposition — an
 * exception is the honest signal. `validateRetire` is a pure
 * validator and answers with its own named reasons instead.
 * The dense-from-1 invariant itself belongs to the authoritative
 * queue reader/writer (a filtered tail view is a legitimate input
 * to the scan); the boundary checks the DOMAIN and UNIQUENESS. */
function assertQueueIdDomain(entries: readonly QueueEntry[]): void {
  const seen = new Set<number>();
  for (const e of entries) {
    if (!Number.isSafeInteger(e.seq) || e.seq < 1) {
      throw new Error(`malformed queueId seq=${e.seq} (§14.12.2 v37: durable queueId, positive integer dense from 1)`);
    }
    if (seen.has(e.seq)) {
      throw new Error(`duplicate queueId seq=${e.seq} (§14.12.2 v37: the queueId names EXACTLY ONE entry)`);
    }
    seen.add(e.seq);
  }
}

export function preDrainScan(input: ScanInput): ScanResult {
  assertQueueIdDomain(input.entries);
  const dupChannels = new Set(input.duplicateChannelOpenRecordIds ?? []);
  // Duplicate-channel detection first (the refusal is per entry, and
  // collision entries never pair-form: their identity is distinct by
  // construction — the TRIPLE keeps the streams apart).
  const faults: ScanFault[] = [];
  // Terra v39 round-7 F1 (MAJOR): rule-aware drift/P2 reference. The
  // adjudication view is consumed by the SCAN too — an entry the
  // owner already ruled on must compare against the RULED act (the
  // drain releases it against exactly that act; a scan that ignored
  // the ruling kept anchoring on the group-internal twin and never
  // recorded entry-vs-canonical drift). Materialized ONCE here (the
  // one-shot-Iterable trap — T5-F3/T6-F1; drain hands over its own
  // materialization, and this call is idempotent over Maps per
  // `materializeCanonicalTwinRulings`). NO ruling present ⇒ the map
  // is empty and `rulingAwareMatch` degenerates to the plain
  // `uniqueMatch` — every pre-v39 behavior is bit-for-bit unchanged.
  const rulings = materializeCanonicalTwinRulings(input.canonicalTwinRulings);
  // Postqueue C1 T1-F2: disposition view — a detected fault whose
  // durable identity is CLOSED is never re-emitted (identity =
  // `kind:seq`; a closed fault is never reopened by re-detection).
  const closed = new Set(input.closedFaultIdentities ?? []);
  const live = input.entries.filter((e) => !e.voided); // v19: voided
  // entries are excluded from the scan's pair formation (v20 c13
  // finding 5 — v19 left this scan pairing them).
  const ordered = [...live].sort((a, b) => a.seq - b.seq);
  // C4-1: REFUSED (duplicate) channels are excluded from pair formation
  // for conflict/drift (their refusal is the per-entry disposition), but
  // the DUPLICATE check still runs over their rows — §14.10.3's detection
  // barrier requires every duplicate scan over the pinned prefix before a
  // retirement may append, and class (a) closure needs the fault to exist
  // so retirement can close it. A refusal is drain exclusion, NOT fault
  // suppression.
  const refusedGroups = new Map<string, QueueEntry[]>();
  for (const e of ordered) {
    if (dupChannels.has(e.channelOpenRecordId)) {
      faults.push({ kind: "duplicate-channel-refusal", seq: e.seq, channelOpenRecordId: e.channelOpenRecordId });
      // Terra postqueue C1 T1-F2 (MAJOR): the ambiguity check is NOT
      // refused-channel-exempt. §14.10.3's full scan visits EVERY
      // durable entry; a TRIPLE carried by more than one log act is
      // an append-protocol violation below the queue regardless of
      // which channel cited it — the C10-F2 rationale ("a fault that
      // does not block the drain directs the caller to append over an
      // ambiguous match") holds here too: retirement's ALL-entries
      // predicate must SEE the ambiguity before the collision
      // episode could ever close. Refusal is drain exclusion, not
      // fault suppression (C4-1).
      const n = p1MatchCount(e, input.acts);
      if (n > 1) {
        faults.push({ kind: "ambiguous-log-match", seq: e.seq, identity: triple(e), matchCount: n });
      }
      const k = JSON.stringify([e.channelOpenRecordId, e.channelId, e.actId]);
      const g = refusedGroups.get(k);
      if (g) g.push(e);
      else refusedGroups.set(k, [e]);
      continue;
    }
    // C10-F2 (flash audit #1): a TRIPLE carried by MORE THAN ONE log
    // act faults the entry IN THE SCAN — v1 of the C10-F1 fix caught
    // the ambiguity only in the classification pass, AFTER the drain
    // pass had already queued the entry for append (the result said
    // BOTH "drain it" AND "owner-held"). A fault that does not block
    // the drain is not a fault: the ambiguous entry is refused here,
    // and the classification pass (faulted-seq path) still evaluates
    // its predicates so a co-occurring class-B owed effect / missing
    // effect view stays visible alongside the class-O hold.
    const n = p1MatchCount(e, input.acts);
    if (n > 1) {
      faults.push({ kind: "ambiguous-log-match", seq: e.seq, identity: triple(e), matchCount: n });
    }
  }
  for (const [, g] of refusedGroups) {
    duplicatePairCheck(g, faults);
    // Audit follow-up (post-C3): §14.12.2 pins the duplicate-triple
    // rule ONCE, for every same-triple group — "With payloads
    // differing, it is an append-conflict needs-owner — decided by
    // the two queue entries ALONE, no logged act consulted". The
    // drift algorithm is the BYTE-IDENTICAL-payloads branch only.
    // v1 of the refused path ran the drift pass UNCONDITIONALLY, so
    // a refused group with differing payloads faulted
    // queue-receipt-divergence (a class-(a) fault the retirement
    // closes automatically) where the contract demands
    // append-conflict — a class-(b) fault each retirement must find
    // individually dispositioned BEFORE it may append. Refusal is
    // drain exclusion, not fault-kind relabeling (C4-1).
    const payloadSet = new Set(g.map((e) => e.payload));
    if (payloadSet.size > 1) {
      // Postqueue C1 T1-F1: same anchor rule as the live path — a row
      // faults append-conflict iff its payload differs from the
      // anchor's (the first-appended row), naming the anchor pair.
      const anchorR = g[0]!;
      for (const e of g.slice(1)) {
        if (e.payload !== anchorR.payload) {
          faults.push({ kind: "append-conflict", seq: e.seq, identity: triple(e), conflictWithSeq: anchorR.seq });
        }
      }
      // T1-F2 parity with the live path: P2 vs a matched act is
      // evaluated for EVERY row of the conflicted refused group —
      // receipt AND bytes are pre-drain conditions even though the
      // refusal already holds the row (v38: no P2 check is
      // refused-channel-exempt).
      // §14.12.2: a ruled entry compares against its own adjudicated act;
      // without one, the §14.12.3 group anchor remains the drift reference.
      for (const e of g) {
        const matched = rulingAwareMatch(e, input.acts, rulings);
        const reference = matched?.queueReceiptId ?? g[0]!.queueReceiptId;
        if (e.queueReceiptId !== reference) {
          faults.push({
            kind: "queue-receipt-divergence", seq: e.seq, identity: triple(e),
            entryReceiptId: e.queueReceiptId, referenceReceiptId: reference,
          });
        }
        if (matched !== null && e.payload !== matched.payload) {
          faults.push({ kind: "queue-payload-divergence", seq: e.seq, identity: triple(e) });
        }
      }
      continue; // conflicted group: anchor-P2/anchor-drift above, not the identical-payload pass
    }
    // Terra C1 cycle T1-F1 (HIGH): the v37 contract pins duplicate and
    // drift as INDEPENDENT relations — "an entry may fault BOTH kinds:
    // receipts R1, R2, R2 against reference R1 faults the third entry
    // as duplicate (of the second) AND drifting (vs R1)". v1 of the
    // refused-channel path ran ONLY the duplicate pass, so a refused
    // group with drifting receipts recorded no
    // queue-receipt-divergence for the barrier — class (a) closure
    // could never see the drift side of the same rows. Same reference
    // rule as the live path: the matched owner-act's receipt when the
    // act exists, else the first-appended entry's own receipt.
    // §14.12.2: each ruled entry uses its own adjudicated act;
    // §14.12.3 falls back to the first entry when no act resolves.
    for (const e of g) {
      const matched = rulingAwareMatch(e, input.acts, rulings);
      const reference = matched?.queueReceiptId ?? g[0]!.queueReceiptId;
      if (e.queueReceiptId !== reference) {
        faults.push({
          kind: "queue-receipt-divergence",
          seq: e.seq,
          identity: triple(e),
          entryReceiptId: e.queueReceiptId,
          referenceReceiptId: reference,
        });
      }
      // T1-F2 parity with the live path (identical-payload branch):
      // the group's payloads are byte-identical to EACH OTHER — a P2
      // violation vs the matched act's payload faults EVERY entry of
      // the group, refused rows included.
      if (matched !== null && e.payload !== matched.payload) {
        faults.push({ kind: "queue-payload-divergence", seq: e.seq, identity: triple(e) });
      }
    }
  }
  // Group live, non-collision entries by TRIPLE.
  const byIdentity = new Map<string, QueueEntry[]>();
  const keyOf = (e: QueueEntry): string =>
    JSON.stringify([e.channelOpenRecordId, e.channelId, e.actId]);
  for (const e of ordered) {
    if (dupChannels.has(e.channelOpenRecordId)) continue;
    const k = keyOf(e);
    const list = byIdentity.get(k);
    if (list) list.push(e);
    else byIdentity.set(k, [e]);
  }
  for (const [, group] of byIdentity) {
    // Audit fix (terra C1 cycle, C3-F3): the drift algorithm of
    // §14.12.3 governs EVERY group — a SINGLE-entry group is not
    // exempt. v1 skipped group.length < 2 entirely, so a lone
    // entry (drained or not) whose receipt drifted from its
    // MATCHED owner-act's receipt was never faulted by the scan
    // (only P2 caught it at evaluation time, with no
    // queue-receipt-divergence fault for disposition). Reference:
    // the matched act's receipt when the act exists, else the
    // first-appended entry's own receipt (no fault possible).
    if (group.length < 2) {
      const solo = group[0]!;
      const soloMatch = rulingAwareMatch(solo, input.acts, rulings);
      if (soloMatch !== null && solo.queueReceiptId !== soloMatch.queueReceiptId) {
        faults.push({
          kind: "queue-receipt-divergence",
          seq: solo.seq,
          identity: triple(solo),
          entryReceiptId: solo.queueReceiptId,
          referenceReceiptId: soloMatch.queueReceiptId,
        });
      }
      // Terra C1 cycle F3 (HIGH): P2 is the receipt AND the payload
      // — v1's solo check compared only the receipt, so an entry
      // whose payload differs BYTE-FOR-BYTE from its matched act's
      // (same triple, same receipt) passed the scan, got APPENDED,
      // and failed P2 only at evaluation. Byte integrity is a
      // pre-drain condition, never a post-append surprise.
      if (soloMatch !== null && solo.payload !== soloMatch.payload) {
        faults.push({ kind: "queue-payload-divergence", seq: solo.seq, identity: triple(solo) });
      }
      continue;
    }
    // Terra audit C3T-1 / follow-up (C3-mixed + C4-1): every repeat of
    // an earlier same-(payload, receipt) row of the triple faults —
    // linear pass, first occurrence of each pair is the anchor.
    duplicatePairCheck(group, faults);
    const payloadSet = new Set(group.map((e) => e.payload));
    if (payloadSet.size > 1) {
      // Postqueue C1 T1-F1 (MAJOR) — PAIR-SELECTION RULE for mixed
      // groups, pinned in §14.12.3: entry k faults `append-conflict`
      // iff its payload differs from the ANCHOR's (the first-appended
      // row — the same reference the §14.12.3 drift algorithm uses),
      // the fault naming the anchor pair as evidence
      // (`conflictWithSeq`). Mirrors the drift rule: receipts
      // R1,R2,R3 with payloads A,B,A give a payload conflict for seq
      // 2 only — seq 3 byte-equals the anchor, its receipt drift is
      // `queue-receipt-divergence`, never a relabeled conflict. v1
      // faulted every row after a payload change (seq 3 "conflicted"
      // with seq 2) AND skipped P2 for every row but the first.
      const anchor = group[0]!;
      for (const e of group.slice(1)) {
        if (e.payload !== anchor.payload) {
          faults.push({ kind: "append-conflict", seq: e.seq, identity: triple(e), conflictWithSeq: anchor.seq });
        }
      }
      // F3 + postqueue C1 T1-F1: P2 vs the matched act is evaluated
      // for EVERY row of the conflicted group (receipt AND bytes) —
      // v1 checked only the kept first row, so a later row's
      // independently detectable receipt/payload divergence against
      // the act went unrecorded, violating the v38 rule that P2
      // coverage spans every durable entry. Reference for the receipt
      // half is the matched act (the group has no single reference:
      // payloads differ).
      // §14.12.2: a ruled entry compares against its own adjudicated act;
      // without one, the §14.12.3 group anchor remains the drift reference.
      for (const e of group) {
        const matched = rulingAwareMatch(e, input.acts, rulings);
        const reference = matched?.queueReceiptId ?? group[0]!.queueReceiptId;
        if (e.queueReceiptId !== reference) {
          faults.push({
            kind: "queue-receipt-divergence", seq: e.seq, identity: triple(e),
            entryReceiptId: e.queueReceiptId, referenceReceiptId: reference,
          });
        }
        if (matched !== null && e.payload !== matched.payload) {
          faults.push({ kind: "queue-payload-divergence", seq: e.seq, identity: triple(e) });
        }
      }
      continue;
    }
    // Byte-identical payloads: the §14.12.3 drift algorithm.
    // §14.12.2: each ruled entry uses its own adjudicated act;
    // §14.12.3 falls back to the first entry when no act resolves.
    for (const e of group) {
      const matched = rulingAwareMatch(e, input.acts, rulings);
      const reference = matched?.queueReceiptId ?? group[0]!.queueReceiptId;
      if (e.queueReceiptId !== reference) {
        faults.push({
          kind: "queue-receipt-divergence",
          seq: e.seq,
          identity: triple(e),
          entryReceiptId: e.queueReceiptId,
          referenceReceiptId: reference,
        });
      }
      // F3 (same rule as the solo path): the group's payloads are
      // byte-identical to EACH OTHER — a P2 violation vs the matched
      // act's payload faults EVERY entry of the group (disposition
      // is per entry, like the receipt drift).
      if (matched !== null && e.payload !== matched.payload) {
        faults.push({ kind: "queue-payload-divergence", seq: e.seq, identity: triple(e) });
      }
    }
  }
  faults.sort((a, b) => a.seq - b.seq);
  // F4: `drainable` reports PASS-BLOCKING faults only; a
  // duplicate-channel refusal is a per-entry refusal (the named
  // non-blocker, see isPassBlockingFault).
  // Postqueue C1 T1-F2: dispositions close faults DURABLY — drop
  // re-detected faults whose identity a `history-integrity-disposition`
  // has closed, BEFORE the blocking computation: an unchanged queue
  // whose barrier fault is dispositioned resumes draining.
  const openFaults = faults.filter((f) => !closed.has(`${f.kind}:${f.seq}`));
  // Terra v38 round-2 C5 T5-F2 (MAJOR half): `drainable` is a
  // property of the OPEN fault set — that includes durable faults
  // recorded on an EARLIER pass (the `openFaultIdentities` view)
  // which the current inputs no longer re-detect. v1 ignored the
  // view it was given and could report `drainable: true` while such
  // a fault stood. An identity in BOTH views is dispositioned:
  // skipped (same precedence as drain's merge).
  const durableOpenBlocking = [...(input.openFaultIdentities ?? [])].some((id) => {
    if (closed.has(id)) return false;
    const ix = id.indexOf(":");
    if (ix <= 0) return false;
    const kind = id.slice(0, ix) as ScanFault["kind"];
    return Number.isInteger(Number(id.slice(ix + 1))) && kind !== "duplicate-channel-refusal";
  });
  return { faults: openFaults, drainable: !openFaults.some(isPassBlockingFault) && !durableOpenBlocking };
}

function triple(e: QueueEntry): ActIdentity {
  return { channelOpenRecordId: e.channelOpenRecordId, channelId: e.channelId, actId: e.actId };
}

/* ────────────────────────────────────────────────────────────────────────
 * Drain (step (b)): FIFO into the log inside the finalization
 * critical section. An act whose queue-receipt id already appears as
 * an `owner-act` in the log is skipped (redelivery dedup). The
 * NAMED DEFERRED-EFFECT EXCUSE governs which effects may be legally
 * absent at drain time — via the SHARED fold predicate (see
 * p3EffectCompletion; the drain and P3 consume the SAME clause, so
 * they cannot diverge). An act whose effect is owed (class B) makes
 * the quiesce check fail — the boundary never commits between an act
 * and its effect.
 * ──────────────────────────────────────────────────────────────────────── */

export interface DrainResult {
  /** Seqs of entries appended to the log by this drain pass, in
   * order. */
  readonly drainedSeqs: number[];
  /** Seqs skipped as already consumed (receipt-id dedup — an act
   * whose queue-receipt id already appears as an owner-act). */
  readonly skippedSeqs: number[];
  /** Seqs refused (duplicate-channel entries, voided, scan-faulted). */
  readonly refused: { seq: number; reason: ScanFault["kind"] | "voided" }[];
  /** True iff the queue reached the empty-for-quiescence state. */
  readonly quiescent: boolean;
  /** Entries still failing a predicate after this pass (class B
   * drain-progressing work owed; drives the stall anchor). */
  readonly outstanding: number[];
  /** Terra C2 cycle C4-F2: seqs held by a CLASS-O OWNER-ONLY fault
   * (a scan fault — drift / append-conflict — or a
   * duplicate-channel refusal). Such a fault permits an UNCLEAN
   * needs-owner boundary per the schema: the FAULT ITSELF is not
   * class-B drain-progressing work, so it lives here, where the
   * stall machinery can never convert THE FAULT and a
   * duplicate-channel entry cannot hold drain progress open
   * forever. It STILL holds `quiescent` false — the boundary may
   * settle UNCLEAN+needs-owner over it, never CLEAN.
   * Terra C3 cycle C5-F1 — OVERLAP IS INTENTIONAL (§14.12.2: an O
   * never waives a co-occurring B): a faulted/fault-holding entry
   * whose own predicates INDEPENDENTLY report class-B owed work
   * (P3 "owed" / "missing-effect-view") appears HERE (for the
   * class-O fault) AND in `outstanding` (for the co-occurring
   * class-B condition). Consumers MUST NOT read either view as
   * excluding the other: `outstanding ∩ ownerHeld` may be non-empty,
   * and an owner hold is NEVER sufficient to append while the entry
   * also appears in `outstanding` / `missingEffectViewSeqs`. */
  readonly ownerHeld: number[];
  /** Terra C1 cycle C3-F1: seqs whose P3 route is the FAIL-CLOSED
   * `missing-effect-view` — a CALLER WIRING bug, not class-B work.
   * These seqs ALSO appear in `outstanding` (the predicate view
   * fails closed — quiescence is held open), but the explicit route
   * here sends them to the caller's recovery path (rebuild the
   * fold's effect view) instead of needs-owner: `isStallCandidate`
   * is false for them, so they never convert. */
  readonly missingEffectViewSeqs: number[];
}

export function drain(input: ScanInput, alreadyLoggedReceiptIds: Iterable<QueueReceiptId>): DrainResult {
  // Terra C3 cycle T3-F1 (MED): `duplicateChannelOpenRecordIds` is an
  // Iterable — a ONE-SHOT generator is exhausted by the scan's own
  // pass over it, so the second `new Set(...)` drain used to build
  // came back EMPTY (probe: generator input → drainedSeqs [3] past a
  // blocking duplicate-identical-row fault at seq 2, while the array
  // input correctly drained nothing). Materialize ONCE, before the
  // scan, and hand the SAME re-iterable Set to both consumers.
  const dupChannels = new Set(input.duplicateChannelOpenRecordIds ?? []);
  // Terra v38 round-2 C5 T5-F3 (MAJOR): SAME one-shot-Iterable trap
  // as dupChannels (T3-F1 C3) — `closedFaultIdentities` is consumed
  // by the scan AND by the durable merge below. v1 built two sets
  // from the raw iterable, so a generator input resurrected every
  // dispositioned fault in the drain (probe: closed generator + the
  // same id in openFaultIdentities → the drain treated the disposed
  // fault as blocking forever). Materialize ONCE; the scan gets the
  // same re-iterable Set.
  // Terra v38 round-2 C6 T6-F1 (BLOCKER): the T5-F3 fix materialized
  // `closedFaultIdentities` but left `openFaultIdentities` raw — the
  // scan's `new Set(...)` consumed the generator and the durable
  // merge below iterated the EXHAUSTED iterable (probe: generator
  // open view `['queue-receipt-divergence:1']` + a now-matching act
  // at seq 1 → the fault vanished from the merge and seq 2 appended
  // past an undispositioned blocking fault, while the array input
  // correctly drained []). EVERY Iterable view is now materialized
  // ONCE at drain entry and the same Set handed to each consumer.
  const openIds = new Set(input.openFaultIdentities ?? []);
  const closedIds = new Set(input.closedFaultIdentities ?? []);
  // v39 owner ruling: materialize the canonical-twin adjudication view
  // ONCE (the same one-shot-Iterable trap as T5-F3/T6-F1 — and since
  // round-7 F1 the SCAN consumes it too, so the array view is what
  // drain hands the scan's `...input` spread: every consumer below
  // re-iterates the pinned array, never the raw view a second time).
  // Entry validation is FAIL-CLOSED-by-omission: a malformed ruling is
  // DROPPED (the entry keeps its residual hold rather than trusting
  // garbage). CONFLICTING rulings for one fault identity (the same id
  // naming two different receipts) POISON the id: the entry's hold
  // stands — an owner record set that contradicts itself adjudicates
  // nothing. Shared with the scan via `materializeCanonicalTwinRulings`
  // (r7-F1: one validation implementation, two consumers).
  const twinRulingsView: CanonicalTwinRuling[] = [...(input.canonicalTwinRulings ?? [])];
  const twinRulings = materializeCanonicalTwinRulings(twinRulingsView);
  const scan = preDrainScan({
    ...input,
    duplicateChannelOpenRecordIds: dupChannels,
    closedFaultIdentities: closedIds,
    // Terra v38 round-2 C5 T5-F2 (MAJOR half): the scan's own
    // `drainable` must reflect the durable OPEN view too — a fault
    // recorded on an earlier pass (no longer re-detected) keeps the
    // queue non-drainable until dispositioned.
    openFaultIdentities: openIds,
    // r7-F1: the RULED array view (not the raw one-shot iterable).
    canonicalTwinRulings: twinRulingsView,
  });
  const logged = new Set(alreadyLoggedReceiptIds);
  const drainedSeqs: number[] = [];
  const skippedSeqs: number[] = [];
  // T2-F1 (v38 round 2): triples consumed EARLIER IN THIS PASS — the
  // exactly-once guard inside a single drain (the log view cannot see
  // appends this pass has not made yet).
  const scheduledTriples = new Set<string>();
  const refused: DrainResult["refused"] = [];
  // Terra v38 round-2 C3 T3-F3 (MAJOR): blocking is a property of
  // OPEN faults — the durable open-fault view (recorded on an
  // earlier pass, disposition still pending) merges with this pass's
  // re-detected faults BY IDENTITY (`kind:seq`). §14.12.2: a fault
  // stands until dispositioned; the scan only re-emits what the
  // CURRENT inputs detect, so when the drift reference shifts (a
  // matching act arrives carrying a receipt that makes the faulted
  // entry itself agree) the durable fault MUST keep blocking its
  // entry until dispositioned. A durable identity present in the
  // closed view is dispositioned — no longer blocking. (`closedIds`
  // materialized above — T5-F3 — shared with the scan; `openIds`
  // likewise — T6-F1, the merge iterates the SAME materialized set
  // the scan got, never the raw iterable a second time.)
  const durableBlocking = new Map<number, ScanFault["kind"]>();
  for (const id of openIds) {
    if (closedIds.has(id)) continue; // dispositioned since the fault was recorded
    const ix = id.indexOf(":");
    if (ix <= 0) continue;
    const kind = id.slice(0, ix) as ScanFault["kind"];
    const seq = Number(id.slice(ix + 1));
    if (!Number.isInteger(seq)) continue;
    if (kind !== "duplicate-channel-refusal") durableBlocking.set(seq, kind);
  }
  const faultedSeqs = new Set(scan.faults.map((f) => f.seq));
  for (const seq of durableBlocking.keys()) faultedSeqs.add(seq);
  const ordered = [...input.entries].sort((a, b) => a.seq - b.seq);
  for (const e of ordered) {
    if (e.voided) {
      refused.push({ seq: e.seq, reason: "voided" });
      continue;
    }
    if (dupChannels.has(e.channelOpenRecordId)) {
      refused.push({ seq: e.seq, reason: "duplicate-channel-refusal" });
      // Terra C1 cycle T1-F2 (MED): scan/drain consistency. A
      // pass-blocking fault recorded AT a refused row's seq (a
      // duplicate or drift inside the refused group) must stop the
      // pass exactly as a live-row fault does — v1 refused the rows
      // and kept walking, so the scan reported `drainable: false`
      // while a LATER first-channel entry appended (the probe:
      // drainedSeqs [4] against drainable false). "FIRST FAILURE
      // WINS" is position-based, not stream-based: the §14.10.3
      // detection barrier requires the fault to be dispositioned
      // before anything above it appends. First-channel progress
      // resumes on the next pass, once the barrier fault is closed.
      const blocking = scan.faults.find((x) => x.seq === e.seq && isPassBlockingFault(x));
      // Terra v38 round-2 C5 T5-F2 (BLOCKER): a DURABLE open fault
      // at this refused row (recorded earlier, no longer re-detected
      // — a reference change is the documented way) blocks exactly
      // like a re-detected one: the "FIRST FAILURE WINS" rule is
      // about the OPEN fault set, not the currently-re-detected
      // subset. v1 checked only scan.faults here and kept walking,
      // so a durable fault at a refused seq 1 let seq 2 append
      // (probe: drainedSeqs [2] with openFaultIdentities
      // ['queue-receipt-divergence:1']).
      if (blocking !== undefined || durableBlocking.has(e.seq)) break;
      continue;
    }
    if (faultedSeqs.has(e.seq)) {
      // A blocking scan fault never drains. Terra C1 cycle F4
      // (HIGH): v1 refused the faulted entry and CONTINUED the loop,
      // so a clean entry at a LATER seq overtook the unresolved
      // fault and appended — breaking the FIFO ordering the
      // boundary's replay determinism rests on (the probe:
      // fault@seq1 yet drainedSeqs:[2]). This module's own scan
      // docstring is the rule: "ordered by seq, FIRST FAILURE
      // WINS". A pass-blocking fault now STOPS the drain at its
      // seq: the faulted entry is refused, the pass ends, and every
      // later entry waits unreached (never drained, never refused —
      // the owner repairs the fault, then the next drain pass
      // reaches them). `duplicate-channel-refusal` is the named
      // non-blocker (C11-M7: a per-entry refusal — first-channel
      // entries drain untouched regardless of position).
      const f = scan.faults.find((x) => x.seq === e.seq) ?? (durableBlocking.has(e.seq) ? { kind: durableBlocking.get(e.seq)!, seq: e.seq } as ScanFault : undefined);
      if (f === undefined) break; // durable-only fault on this row: blocks (isPassBlockingFault of its stored kind)
      refused.push({ seq: e.seq, reason: f.kind });
      if (isPassBlockingFault(f)) break;
      continue;
    }
    const matched = p1TransportMatch(e, input.acts);
    // Terra C2 (v38 round 2) T2-F2 + T2-F1 (BLOCKERs): the skip
    // predicate is the TRIPLE. §14.12.2 (v10 c8-M7 re-pin): the dedup
    // key is the stable composite `(channelOpenRecordId, channelId,
    // actId)` — the drain skips a queue entry whose FULL TRIPLE
    // already appears in a log `owner-act`. v1 additionally required
    // `logged.has(e.queueReceiptId)`, so a caller supplying an empty
    // receipt view scheduled an ALREADY-CONSUMED act for a second
    // append (probe: one live entry + one matching act + empty
    // iterable → drainedSeqs [1]). Receipt equality is a P2 INTEGRITY
    // check (the scan's job), never an additional matching condition
    // here. T2-F1: dedup also covers the PASS ITSELF — a repeat row
    // whose `duplicate-identical-row` fault was dispositioned closed
    // shares its triple with the first row, and closing the FAULT
    // never authorizes consuming the repeat: the first row in seq
    // order consumes the triple, every later same-triple row is
    // skipped. `alreadyLoggedReceiptIds` remains as a FAIL-CLOSED
    // cross-check: a receipt the caller claims as logged is skipped
    // even without a triple match (a stale act view must never turn
    // into a double append), but its absence can no longer enable an
    // append the triple view already forbids.
    // Terra v38 round-2 C4 T4-F1 (BLOCKER): the key must be an
    // INJECTIVE encoding of the triple. v1 joined the raw components
    // with \0 — IDs are unrestricted strings, so ("a\0b","c","d")
    // and ("a","b\0c","d") collided: a distinct second triple was
    // wrongly treated as already consumed (probe: drainedSeqs [1],
    // skippedSeqs [2] for two DISTINCT triples). JSON.stringify of
    // the tuple is injective — the same encoding the scan's group
    // keys use.
    const tkey = JSON.stringify([e.channelOpenRecordId, e.channelId, e.actId]);
    if (e.drained || matched !== null || logged.has(e.queueReceiptId) || scheduledTriples.has(tkey)) {
      skippedSeqs.push(e.seq); // triple already consumed (act / pass / claim)
      continue;
    }
    scheduledTriples.add(tkey);
    drainedSeqs.push(e.seq);
  }
  // Quiescence is the predicate view over the POST-drain state: an
  // entry whose act+effect settle (or are NDR-v excluded) no longer
  // fails. Effect arrival is not this function's job — the caller
  // re-evaluates with fresh views.
  //
  // Audit fix (this cycle, drain-faulted-outstanding): a SCAN-FAULTED
  // entry (drift / append-conflict) or a duplicate-channel-refused
  // entry is UNRESOLVED WORK — it was refused, not settled. The v1
  // view skipped faulted/dup-channel entries entirely, so a queue
  // holding only faulted entries reported `quiescent: true` with an
  // empty `outstanding`: the boundary would commit OVER an
  // unresolved append-conflict and the fault would vanish from the
  // caller's work list. Faulted entries now stay in `outstanding`
  // (the queue is NON-quiescent while any fault stands); voided
  // entries remain excluded (a voided entry is consumed fact).
  //
  // Audit fix (terra C1 cycle, C3-F2): the v2 exemption
  // `!drainedSeqs.includes(e.seq)` was WRONG — appending an act to
  // the log does NOT establish its effect. Quiescence is the
  // predicate view (P1/P2/P3) over the POST-drain state: a drained
  // entry whose effect is owed (class B) keeps the queue NON-EMPTY
  // and the boundary MUST NOT commit between an act and its effect
  // (this module's own docstring). Every non-voided, non-refused
  // entry is now judged by evaluateEntry on its predicates alone.
  const outstanding: number[] = [];
  const ownerHeld: number[] = [];
  const missingEffectViewSeqs: number[] = [];
  for (const e of ordered) {
    if (e.voided) continue;
    if (dupChannels.has(e.channelOpenRecordId) || faultedSeqs.has(e.seq)) {
      // C4-F2: refused ≠ settled — the fault stands and blocks a
      // CLEAN commit, but it is an OWNER-ONLY class-O hold, not
      // class-B drain-progressing work: the schema permits an
      // UNCLEAN needs-owner boundary over it. The v2 piled these
      // into `outstanding` unconditionally, conflating the two.
      ownerHeld.push(e.seq);
      // Terra C3 cycle C5-F1: §14.12.2 — an O condition NEVER
      // waives a co-occurring B condition. The early `continue`
      // classified the ENTIRE entry owner-only without evaluating
      // P3: a drift-faulted entry whose matched act's effect is
      // independently OWED vanished from `outstanding` (and from
      // `missingEffectViewSeqs`), so a consumer building its wait
      // anchor from `outstanding` could append over a live class-B
      // condition. The predicates still run; only the P3-CLASS
      // routes join the class-B view (an UNMATCHED faulted entry is
      // dispositioned by its own fault, never stall-converted —
      // that was C4-F2's named defect and stays fixed).
      // Post-audit fix (2026-11-29): P3 depends ONLY on the
      // EXISTENCE of a matched act plus the entry's OWN effect view
      // — p3EffectCompletion reads no field of the act beyond
      // nullness — so twins cannot skew it: pass the first
      // transport match purely as the non-null marker when the
      // uniqueMatch is ambiguous (an owed effect stays owed under
      // ANY twin; the missing-view wiring route stands), while NO
      // P1/P2 predicate is computed against an arbitrary twin (no
      // evaluateEntry here at all — the C5-F1/C10-F1 twin pins
      // stand unchanged).
      const c5P3 = p3EffectCompletion(
        e,
        uniqueMatch(e, input.acts) ?? p1TransportMatch(e, input.acts),
      );
      if (c5P3.why === "owed" || c5P3.why === "missing-effect-view") {
        outstanding.push(e.seq); // the B condition co-exists with the O hold
        if (c5P3.why === "missing-effect-view") missingEffectViewSeqs.push(e.seq);
      }
      continue;
    }
    // C10-F1 + flash-audit findings #1/#2: an entry whose TRIPLE is
    // carried by MORE THAN ONE log act is faulted IN THE SCAN
    // (`ambiguous-log-match`), so it arrives HERE through the
    // faultedSeqs path — the class-O hold plus the §14.12.2
    // co-occurring class-B evaluation are applied by that ONE path
    // (a local copy would be the second-implementation defect the
    // audits sweep). No separate branch: the scan owns the
    // disposition, this loop owns the views.
    // Post-audit fix (2026-11-29, fail-closed-on-residual-twins):
    // the ONE path this comment describes is only reached while the
    // ambiguity fault is OPEN — a disposition-CLOSED ambiguity is
    // filtered out of the scan's emission (T1-F2) and would arrive
    // HERE, where `p1TransportMatch` picked the FIRST act and
    // evaluateEntry saw an arbitrary twin (reproduced: one entry,
    // twin acts [match, diverge]; order [match, diverge] reported
    // `quiescent: true`, order [diverge, match] reported FALSE —
    // quiescence driven by act-array order alone, one ordering
    // blessing a clean close over an unresolved ambiguity). AMBIGUITY
    // REMAINS as a property of the ACT SET — count > 1 — regardless
    // of the fault record's disposition; closing a fault never
    // repairs the log. Fail closed: the entry is a class-O hold on
    // the count, NO predicate is evaluated against an arbitrary
    // twin, and the queue is non-quiescent until the log is actually
    // repaired (the disposition's documented route) — at which point
    // the count drops to 1 and the ordinary path decides.
    // v39 OWNER RULING (§14.12.2 canonical-twin adjudication): the
    // documented repair IS the adjudication — a closure whose
    // disposition named the canonical twin act (`canonicalTwinRulings`
    // view) releases this entry: predicates evaluate against the
    // ADJUDICATED act alone (`resolveCanonicalTwinAct` — triple +
    // canonical receipt, exactly one match or fail-closed), so no
    // predicate ever sees an arbitrary twin and the release is
    // twin-order-independent. Without a resolving ruling the hold
    // below stands unchanged — closing a record without adjudicating
    // never repaired the ambiguity.
    if (p1MatchCount(e, input.acts) > 1) {
      const canonical = resolveCanonicalTwinAct(e, input.acts, twinRulings);
      if (canonical !== null) {
        // Adjudicated: the ordinary predicate path, against the RULED
        // act only. An unresolved/voided ruling falls through to the
        // hold (fail-closed), exactly like the pre-v39 behavior.
        const cReport = evaluateEntry(e, canonical);
        if (cReport.fails) outstanding.push(e.seq);
        if (cReport.p3.why === "missing-effect-view") missingEffectViewSeqs.push(e.seq);
        continue;
      }
      ownerHeld.push(e.seq);
      // CONFIRM-AUDIT T0-F1 (2026-11-29, BLOCKER): the hold must NOT
      // swallow a co-occurring class-B condition (§14.12.2 C5-F1 —
      // an O never waives a B; the same rule the OPEN-ambiguity path
      // applies above). P3 is twin-immune (reads only act EXISTENCE
      // plus the entry's own effect view), so the first transport
      // match serves purely as the non-null marker: an owed effect
      // stays owed and a missing effect view stays the caller's
      // wiring route under ANY twin — still no P1/P2 predicate and
      // no evaluateEntry against an arbitrary twin.
      const twinP3 = p3EffectCompletion(e, p1TransportMatch(e, input.acts));
      if (twinP3.why === "owed" || twinP3.why === "missing-effect-view") {
        outstanding.push(e.seq); // the B condition co-exists with the O hold
        if (twinP3.why === "missing-effect-view") missingEffectViewSeqs.push(e.seq);
      }
      continue;
    }
    const matched = p1TransportMatch(e, input.acts);
    const report = evaluateEntry(e, matched);
    if (report.fails) outstanding.push(e.seq);
    // C3-F1 explicit route: the wiring-bug seq is collected here so
    // the caller's recovery path (effect-view rebuild) sees it
    // distinctly from transferable class-B work.
    if (report.p3.why === "missing-effect-view") missingEffectViewSeqs.push(e.seq);
  }
  return {
    drainedSeqs, skippedSeqs, refused,
    // C4-F2: the queue is NON-quiescent while any fault stands —
    // class-B owed work OR an owner-only hold. `outstanding` alone
    // would let a queue of pure faulted work report quiescent:true
    // (the v1 bug); `ownerHeld` alone must NEVER drive the stall
    // anchor (class-O permits the UNCLEAN needs-owner boundary).
    quiescent: outstanding.length === 0 && ownerHeld.length === 0,
    outstanding, ownerHeld, missingEffectViewSeqs,
  };
}

/* ────────────────────────────────────────────────────────────────────────
 * Quiesce-stall (step 3 v9 scoping, c7-M13): the MUST-NOT-APPEND
 * applies while ANY failing condition is DRAIN-PROGRESSING (class B)
 * — Terra C5 cycle C7-F3 wording fix: per §14.12.2 an O never
 * waives a co-occurring B (C5-F1), so a mix {O, B} is governed by
 * its B condition and still forbids appending; only an ALL-O set
 * permits the UNCLEAN needs-owner boundary. A drain that makes NO
 * progress for `quiesceWaitMaxMs`
 * converts the condition to class O (durable `quiesce-stall`
 * needs-owner record) so finalization can never livelock without a
 * recorded fact. The wait is anchored by the DURABLE
 * `finalization-wait-anchor` record — the timer is REPLAYED from the
 * anchor's timestamp, never a wall-clock start (crash-window
 * determinism). NDR-v exclusion clause (the caller sweep, §14.12.2
 * stall paragraph): an act excluded by the NDR-v effect-binding
 * exception is NOT a quiescence item and NEVER a stall candidate —
 * the cure's boundary while unsettled is the residual's own UNCLEAN
 * + needs-owner boundary, not a stall; the stall route is explicitly
 * VACATED for it (no supervisor-owed work exists to convert). The
 * owed cure-gate shares the parent class and is likewise never a B/
 * quiescence/stall item (recovery-pass work, v29 G1-V29-C6-1).
 * ──────────────────────────────────────────────────────────────────────── */

export interface WaitAnchor {
  /** The durable record's id (dedup: one anchor per stall
   * condition per finalization attempt). */
  readonly id: string;
  /** Epoch ms of the anchor append — the SOLE timer source. */
  readonly anchorTs: number;
  /** Condition key (NDR-q code or drain key) the anchor waits on. */
  readonly conditionKey: string;
  /** True once the stalled condition drained — the anchor's exit
   * (no act; the quiesce-stall condition closes when the stalled
   * condition drains). */
  readonly cleared: boolean;
}

export type StallVerdict =
  /** Still inside the grace window — keep waiting, class B, the
   * boundary MUST NOT append. */
  | { state: "waiting"; waitedMs: number }
  /** Grace exhausted — CONVERT to class O: append the durable
   * `quiesce-stall` needs-owner record (condition code
   * `quiesce-stall`, registered in records.ts). */
  | { state: "convert-to-needs-owner"; waitedMs: number }
  /** The condition drained — nothing to convert, no record. */
  | { state: "cleared" };

/** Replayable stall verdict: deterministic in (anchorTs, nowMs) —
 * a pure function of the durable anchor and the evaluation instant;
 * every replay at the same prefix and instant agrees. */
export function stallVerdict(anchor: WaitAnchor, nowMs: number, quiesceWaitMaxMs: number): StallVerdict {
  if (anchor.cleared) return { state: "cleared" };
  const waited = nowMs - anchor.anchorTs;
  if (waited >= quiesceWaitMaxMs) return { state: "convert-to-needs-owner", waitedMs: waited };
  return { state: "waiting", waitedMs: waited };
}

/* ────────────────────────────────────────────────────────────────────────
 * NDR-q stall-row emitter seam (G1 mapping row q, c4 MAJOR-1 fix):
 * the queue owns the `quiesce-stall` condition and registers it
 * AGAINST the SINGLE SHARED SOURCE in records.ts (register-if-absent
 * — the seed carries the code; a repeat emission must never throw
 * through the drain). Enumerating the inventory from fold.ts alone
 * would miss this condition and the hold — the both-emitter test
 * pins each emitter module imports `registerCondition`.
 * ──────────────────────────────────────────────────────────────────────── */

/** The condition code this seam registers (the seed code in
 * records.ts — named so the emitter and the inventory row agree). */
export const QUIESCE_STALL_CONDITION_CODE = "quiesce-stall";

/* The injectable registry view type + the isolated-registry factory
 * live in records.ts (the shared source owns the view type); the
 * LIVE view is built HERE from the module's own `registerCondition`
 * import (step-9 audit MAJOR fold — the seed-masked emitter no-op):
 * the audit of commit 6323b06 replaced the register-if-absent body
 * below with an unconditional `already-registered` return and the
 * whole step-9 suite stayed green — the seed ALWAYS carries the
 * code, so a test bound to the live registry can only ever observe
 * the no-op branch. With the view injected, the suite exercises the
 * ABSENT branch against an empty registry: delete the register and
 * the isolated test fails (the audit's kill-pinned-test
 * requirement). The module keeps importing `registerCondition`
 * directly — the emitter seam test pins that import. */
export type { ConditionRegistryView } from "./records.js";

/** The live shared source wrapped as this seam's default view. */
export const LIVE_CONDITION_REGISTRY: ConditionRegistryView = {
  byCode: (code) => conditionByCode(code),
  register: (c) => registerCondition(c),
};

export type StallEmissionOutcome =
  /** The condition was NOT in the registry — this emission
   * registered it (first emitter wins). */
  | { state: "registered"; code: string }
  /** The condition was already registered (the seed path) — the
   * emission is a no-op against the shared source. */
  | { state: "already-registered"; code: string };

/** Emit the quiesce-stall condition against the canonical condition
 * list at a `convert-to-needs-owner` verdict (register-if-absent;
 * deterministic, no clock, no I/O — the DURABLE record append of the
 * `quiesce-stall` needs-owner fact is the caller's job; this seam
 * keeps the CONDITION registry honest). */
export function emitStallCondition(
  registry: ConditionRegistryView = LIVE_CONDITION_REGISTRY,
): StallEmissionOutcome {
  if (registry.byCode(QUIESCE_STALL_CONDITION_CODE) !== null) {
    return { state: "already-registered", code: QUIESCE_STALL_CONDITION_CODE };
  }
  registry.register({
    code: QUIESCE_STALL_CONDITION_CODE,
    text: "drain stalled past quiesceWaitMaxMs — durable quiesce-stall needs-owner record; closes when the stalled condition drains (no act)",
    faultClass: "O",
    ref: "NDR-q / §14.12.2 B row (conversion rule)",
  });
  return { state: "registered", code: QUIESCE_STALL_CONDITION_CODE };
}

/**
 * NDR-v stall exclusion (caller-site clause): true iff the entry is
 * NOT a stall candidate because its owed-effect question is excluded
 * by the effect-binding exception (unsettled cure / cancelled cure /
 * empty-effect ops) — its predicate report shows `excluded`, and the
 * residual's own UNCLEAN + needs-owner boundary is carried by the
 * NDR-q row, not by a stall. An `owed` entry (class B) IS a stall
 * candidate.
 */
export function isStallCandidate(report: EntryPredicateReport): boolean {
  if (!report.fails) return false;
  // Terra C1 cycle C3-F1: the FAIL-CLOSED owed routes convert through
  // the stall machinery. Note `missing-effect-view` is DELIBERATELY
  // absent here — it is a caller wiring bug, not class-B owed work:
  // it holds quiescence open via `fails` (never a silent commit) but
  // must not masquerade as transferable work in needs-owner; the
  // `why` routes it to wiring disposition.
  // Terra C4 cycle C6-F1: the wiring-bug clause outranks the p1/p2
  // clause — a missing-view entry co-reporting a P2 integrity fault
  // (the C5-F1 owner-hold overlap) must STILL never stall-convert:
  // converting a wiring bug into needs-owner would let the consumer
  // append an UNCLEAN boundary while the owed-effect question remains
  // unclassified. The quiescence hold (via `fails`/`outstanding`) is
  // the correct disposition; recovery rebuilds the view.
  if (report.p3.why === "missing-effect-view") return false;
  return (
    report.p3.why === "owed" ||
    report.p3.why === "unmatched" ||
    !report.p1 ||
    !report.p2
  );
}

/* ────────────────────────────────────────────────────────────────────────
 * Void-on-retire (v18 c11 finding 5 / v19 c12 finding 5):
 * `retire-duplicate-channel` requires `voidedQueueIds` = the sorted
 * queue-entry `seq`s (the unique per-entry key; receipt ids are NOT
 * unique — duplicate rows may share one, Terra C3T-1 follow-up) of
 * EXACTLY the undrained entries whose
 * `channelOpenRecordId` equals the fault's affectedRecordId — any
 * other set refused. A drained entry is consumed fact and is NEVER
 * voided. The list is complete because no later append for the
 * retired channel can land.
 * ──────────────────────────────────────────────────────────────────────── */

export interface RetireValidation {
  readonly ok: boolean;
  readonly reason?:
    | "voids-drained-entry" // a drained entry is never voided (v21)
    | "voids-voided-entry" // Terra C2 C4-F3: listed id is ALREADY voided
    | "missing-undrained-entry" // an undrained collision entry is unlisted
    | "voids-foreign-entry" // listed entry is not of the retired channel
    | "unknown-retire-id" // listed id resolves to NO queue entry at all
    | "unsorted-or-duplicate-list" // wire list not strictly ascending
    | "duplicate-entry-seq" // C4-2: two entries share a queueId — the ID names one entry
    | "malformed-queue-id" // T2-F1: a seq outside the domain (safe integer, >= 1) — writer/caller bug
    | "not-a-collision-decision"; // retire only valid on channel-id-collision
}

/**
 * Audit fix (terra C1 cycle, C3-F4), two parts:
 *  - COLLISION VALIDITY IS AN INPUT, not an inference from the void
 *    list. v1 derived "this is a collision decision" from
 *    `expected.length > 0` — but the schema PERMITS an empty void
 *    list when the collision has no undrained entries, so
 *    `validateRetire([], …)` wrongly answered `not-a-collision-decision`
 *    for a legal retire. The caller supplies the collision-fault
 *    view (`retireCollisionFaultOpen`, the open `channel-id-collision`
 *    episode over `retireChannelOpenRecordId` — the fold supplies it,
 *    exactly like `duplicateChannelOpenRecordIds`).
 *  - THE WIRE VALUE is the SORTED LIST of exactly the affected
 *    receipt ids. v1 collapsed it to a Set, so duplicates and
 *    unsorted order passed. The list arrives as an array; it must be
 *    strictly ascending (no duplicates) or the retire is malformed.
 */
export function validateRetire(voidedSeqs: readonly number[], input: ScanInput): RetireValidation {
  // Terra C6-F3: the retire MUST name its target. With
  // `retireChannelOpenRecordId` undefined the expected-filter below
  // coerces `?? ""`, NOTHING matches, and an empty void list under a
  // (flag-only) open collision answered `ok: true` — a retire that
  // designates no channel passed the gate. Fail CLOSED: no target,
  // no validation.
  if (input.retireChannelOpenRecordId === undefined || input.retireChannelOpenRecordId === "") {
    return { ok: false, reason: "not-a-collision-decision" };
  }
  // C4-2 (fail closed at the boundary): the queue-entry identity rule of
  // §14.12.2 says a queueId names EXACTLY ONE entry — a writer bug (or a
  // hand-built view) with two entries on one seq would make a single
  // listed id void both. Checked before anything about the wire list.
  // T2-F1: the same boundary enforces the queueId DOMAIN (terra C2
  // probe: validateRetire([NaN]) answered ok:true — NaN never matches
  // an entry so the retire vacuously passed; and a malformed VIEW
  // sailed through). Fail closed with named reasons.
  {
    const seqSeen = new Set<number>();
    for (const e of input.entries) {
      if (!Number.isSafeInteger(e.seq) || e.seq < 1) return { ok: false, reason: "malformed-queue-id" };
      if (seqSeen.has(e.seq)) return { ok: false, reason: "duplicate-entry-seq" };
      seqSeen.add(e.seq);
    }
    for (const id of voidedSeqs) {
      if (!Number.isSafeInteger(id) || id < 1) return { ok: false, reason: "malformed-queue-id" };
    }
  }
  // Strictly-ascending check: the wire list must be the sorted
  // list of exactly the affected ids; duplicates are refused here,
  // not silently folded by a Set.
  for (let i = 1; i < voidedSeqs.length; i++) {
    if (voidedSeqs[i]! <= voidedSeqs[i - 1]!) {
      return { ok: false, reason: "unsorted-or-duplicate-list" };
    }
  }
  const listed = new Set(voidedSeqs);
  const expected = input.entries
    .filter((e) => !e.voided && !e.drained && e.channelOpenRecordId === (input.retireChannelOpenRecordId ?? ""))
    .map((e) => e.seq);
  // Audit fix F4 (prior cycle): a LISTED id that resolves to NO
  // entry in the queue at all is a malformed retire — checked before
  // anything else about the list holds.
  const known = new Set(input.entries.map((e) => e.seq));
  for (const id of listed) {
    if (!known.has(id)) return { ok: false, reason: "unknown-retire-id" };
  }
  // Collision validity comes from the fault view, NOT from the
  // derived expected-set (C3-F4): an empty expected list under an
  // OPEN collision is the legal empty void list.
  if (input.retireCollisionFaultOpen !== true) return { ok: false, reason: "not-a-collision-decision" };
  for (const e of input.entries) {
    if (listed.has(e.seq)) {
      if (e.channelOpenRecordId !== input.retireChannelOpenRecordId) {
        return { ok: false, reason: "voids-foreign-entry" };
      }
      // Terra C2 cycle C4-F3: `expected` EXCLUDES already-voided
      // entries (consumed fact), so listing one made two different
      // wire lists both "exactly the current set to void". A listed
      // id already voided is a malformed retire.
      if (e.voided) return { ok: false, reason: "voids-voided-entry" };
      if (e.drained) return { ok: false, reason: "voids-drained-entry" };
    }
  }
  for (const id of expected) {
    if (!listed.has(id)) return { ok: false, reason: "missing-undrained-entry" };
  }
  return { ok: true };
}

/* ────────────────────────────────────────────────────────────────────────
 * Module self-check.
 * ──────────────────────────────────────────────────────────────────────── */

export const __selfCheckQueue = (): boolean => {
  const e1: QueueEntry = {
    channelOpenRecordId: "cor-1", channelId: "ch-1", actId: "A",
    seq: 1, queueReceiptId: "r1", payload: "{}", drained: false, voided: false,
  };
  const act: LogActView = { channelOpenRecordId: "cor-1", channelId: "ch-1", actId: "A", queueReceiptId: "r1", payload: "{}" };
  const p1ok = p1TransportMatch(e1, [act]) !== null;
  const p2ok = p2Integrity(e1, act);
  // F2/C3-F1 pinned: effect view ABSENT on a matched entry is OWED
  // (fail closed) — the v1 "present" path was the silent-settle bug.
  const p3MissingOwed = p3EffectCompletion(e1, act).why === "missing-effect-view" &&
    p3EffectCompletion(e1, act).settled === false;
  const p3ok = p3EffectCompletion({ ...e1, effect: { effectPresent: true, isUnsettledCure: false, isCancelledCure: false, isEmptyEffectOp: false } }, act).settled;
  // Pinned counterexample (v15 bypass): two entries, same act, same
  // payload, different receipts, first drained then crash — the scan
  // visits BOTH and reports the second's drift.
  const e2: QueueEntry = { ...e1, seq: 2, queueReceiptId: "r2" };
  const scan = preDrainScan({ entries: [e1, e2], acts: [act] });
  const bypassClosed =
    scan.faults.length === 1 &&
    scan.faults[0]!.kind === "queue-receipt-divergence" &&
    scan.faults[0]!.seq === 2;
  const stall = stallVerdict({ id: "w1", anchorTs: 0, conditionKey: "k", cleared: false }, 10, 100);
  const stallOk = stall.state === "waiting" && stall.waitedMs === 10;
  // v39 owner ruling pins: twins + NO ruling → residual hold; twins +
  // ruling to the entry-matching twin → released clean (evaluateEntry
  // against the RULED act); ruling naming an absent receipt → hold
  // (dangling ruling fails closed). All in BOTH twin orders.
  const twinA: LogActView = { channelOpenRecordId: "cor-1", channelId: "ch-1", actId: "A", queueReceiptId: "r1", payload: "{}" };
  const twinB: LogActView = { channelOpenRecordId: "cor-1", channelId: "ch-1", actId: "A", queueReceiptId: "rX", payload: "{\"z\":1}" };
  const eEff = { ...e1, effect: { effectPresent: true, isUnsettledCure: false, isCancelledCure: false, isEmptyEffectOp: false } };
  for (const twins of [[twinA, twinB], [twinB, twinA]] as const) {
    const base = { entries: [eEff], acts: twins, closedFaultIdentities: ["ambiguous-log-match:1"] };
    const held = drain({ ...base }, []);
    const released = drain({ ...base, canonicalTwinRulings: [{ faultIdentity: "ambiguous-log-match:1", canonicalQueueReceiptId: "r1" }] }, []);
    const dangling = drain({ ...base, canonicalTwinRulings: [{ faultIdentity: "ambiguous-log-match:1", canonicalQueueReceiptId: "rGONE" }] }, []);
    if (!(!held.quiescent && held.ownerHeld.includes(1) && !held.outstanding.includes(1))) return false;
    if (!(released.quiescent && released.ownerHeld.length === 0 && released.outstanding.length === 0)) return false;
    if (!(!dangling.quiescent && dangling.ownerHeld.includes(1))) return false;
  }
  return p1ok && p2ok && p3ok && p3MissingOwed && bypassClosed && stallOk;
};
