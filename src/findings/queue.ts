/**
 * `queue.ts` — the owner-act finalization queue (§14.12.2 step 5
 * state machine (a)–(d), draft v35): the three pinned queue predicates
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
  | { kind: "append-conflict"; seq: number; identity: ActIdentity }
  /** An entry citing a DUPLICATE channel-open: while a
   * `channel-id-collision` episode is open, entries whose
   * `channelOpenRecordId` equals the duplicate channel-open's record
   * id are NOT drained (refused per entry, episode stays
   * needs-owner); first-channel entries drain normally. */
  | { kind: "duplicate-channel-refusal"; seq: number; channelOpenRecordId: ChannelOpenRecordId };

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
}

export interface ScanResult {
  /** Ordered by seq, first failure wins for the drain ordering. */
  readonly faults: ScanFault[];
  /** True iff the queue may drain at all (no blocking fault). */
  readonly drainable: boolean;
}

export function preDrainScan(input: ScanInput): ScanResult {
  const dupChannels = new Set(input.duplicateChannelOpenRecordIds ?? []);
  // Duplicate-channel detection first (the refusal is per entry, and
  // collision entries never pair-form: their identity is distinct by
  // construction — the TRIPLE keeps the streams apart).
  const faults: ScanFault[] = [];
  const live = input.entries.filter((e) => !e.voided); // v19: voided
  // entries are excluded from the scan's pair formation (v20 c13
  // finding 5 — v19 left this scan pairing them).
  const ordered = [...live].sort((a, b) => a.seq - b.seq);
  for (const e of ordered) {
    if (dupChannels.has(e.channelOpenRecordId)) {
      faults.push({ kind: "duplicate-channel-refusal", seq: e.seq, channelOpenRecordId: e.channelOpenRecordId });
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
      const soloMatch = input.acts.find((a) => sameIdentity(solo, a)) ?? null;
      if (soloMatch !== null && solo.queueReceiptId !== soloMatch.queueReceiptId) {
        faults.push({
          kind: "queue-receipt-divergence",
          seq: solo.seq,
          identity: triple(solo),
          entryReceiptId: solo.queueReceiptId,
          referenceReceiptId: soloMatch.queueReceiptId,
        });
      }
      continue;
    }
    const payloadSet = new Set(group.map((e) => e.payload));
    if (payloadSet.size > 1) {
      // Differing payloads: append-conflict, decided by the entries
      // alone. First (by seq) is kept for ordering; every later one
      // reports the conflict.
      for (const e of group.slice(1)) {
        faults.push({ kind: "append-conflict", seq: e.seq, identity: triple(e) });
      }
      continue;
    }
    // Byte-identical payloads: the §14.12.3 drift algorithm.
    const matched = input.acts.find((a) => sameIdentity(group[0]!, a)) ?? null;
    const reference = matched !== null ? matched.queueReceiptId : group[0]!.queueReceiptId;
    for (const e of group) {
      if (e.queueReceiptId !== reference) {
        faults.push({
          kind: "queue-receipt-divergence",
          seq: e.seq,
          identity: triple(e),
          entryReceiptId: e.queueReceiptId,
          referenceReceiptId: reference,
        });
      }
    }
  }
  faults.sort((a, b) => a.seq - b.seq);
  return { faults, drainable: faults.length === 0 };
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
  const scan = preDrainScan(input);
  const logged = new Set(alreadyLoggedReceiptIds);
  const dupChannels = new Set(input.duplicateChannelOpenRecordIds ?? []);
  const drainedSeqs: number[] = [];
  const skippedSeqs: number[] = [];
  const refused: DrainResult["refused"] = [];
  const faultedSeqs = new Set(scan.faults.map((f) => f.seq));
  const ordered = [...input.entries].sort((a, b) => a.seq - b.seq);
  for (const e of ordered) {
    if (e.voided) {
      refused.push({ seq: e.seq, reason: "voided" });
      continue;
    }
    if (dupChannels.has(e.channelOpenRecordId)) {
      refused.push({ seq: e.seq, reason: "duplicate-channel-refusal" });
      continue;
    }
    if (faultedSeqs.has(e.seq)) {
      // A blocking scan fault never drains (first failure wins).
      const f = scan.faults.find((x) => x.seq === e.seq)!;
      refused.push({ seq: e.seq, reason: f.kind });
      continue;
    }
    const matched = p1TransportMatch(e, input.acts);
    if (e.drained || (matched !== null && logged.has(e.queueReceiptId))) {
      skippedSeqs.push(e.seq); // redelivery dedup
      continue;
    }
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
      const c5Matched = p1TransportMatch(e, input.acts);
      const c5Report = evaluateEntry(e, c5Matched);
      if (c5Report.p3.why === "owed" || c5Report.p3.why === "missing-effect-view") {
        outstanding.push(e.seq); // the B condition co-exists with the O hold
        if (c5Report.p3.why === "missing-effect-view") missingEffectViewSeqs.push(e.seq);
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
 * queueIds of EXACTLY the undrained entries whose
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
export function validateRetire(voidedQueueIds: readonly string[], input: ScanInput): RetireValidation {
  // Strictly-ascending check FIRST: the wire list must be the sorted
  // list of exactly the affected ids; duplicates are refused here,
  // not silently folded by a Set.
  for (let i = 1; i < voidedQueueIds.length; i++) {
    if (voidedQueueIds[i]! <= voidedQueueIds[i - 1]!) {
      return { ok: false, reason: "unsorted-or-duplicate-list" };
    }
  }
  const listed = new Set(voidedQueueIds);
  const expected = input.entries
    .filter((e) => !e.voided && !e.drained && e.channelOpenRecordId === (input.retireChannelOpenRecordId ?? ""))
    .map((e) => e.queueReceiptId);
  // Audit fix F4 (prior cycle): a LISTED id that resolves to NO
  // entry in the queue at all is a malformed retire — checked before
  // anything else about the list holds.
  const known = new Set(input.entries.map((e) => e.queueReceiptId));
  for (const id of listed) {
    if (!known.has(id)) return { ok: false, reason: "unknown-retire-id" };
  }
  // Collision validity comes from the fault view, NOT from the
  // derived expected-set (C3-F4): an empty expected list under an
  // OPEN collision is the legal empty void list.
  if (input.retireCollisionFaultOpen !== true) return { ok: false, reason: "not-a-collision-decision" };
  for (const e of input.entries) {
    if (listed.has(e.queueReceiptId)) {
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
  return p1ok && p2ok && p3ok && p3MissingOwed && bypassClosed && stallOk;
};
