/**
 * `finalization-driver.ts` — the supervisor-seam driver for the §14.12.2
 * step-5 finalization queue (docs/11; module + test line of the v39
 * Change Ledger row, 2026-11-30).
 *
 * `queue.ts` is pure (scan → drain → verdicts, no I/O). This module is
 * the ONE seam where a finalization pass becomes a durable episode
 * fact: per pass it materializes the views, runs the scan + drain ONCE
 * over the materialized input (the T5-F3/T6-F1 one-shot-Iterable norm:
 * every Iterable view is materialized ONCE and the same re-iterable
 * set handed to each consumer — HERE the consumers are the disclosure
 * scan and the drain), and journals exactly ONE `finalization-pass`
 * record per pass through an append port that is structurally the
 * supervisor's `JournalPort` (src/supervisor/compose.ts) / P4
 * `DecisionJournal.append` (the P4 episode-layer journal) — the SAME
 * decision log the recovery loop writes. The record kind is
 * `FinalizationPassRecord` in the P4 episode-layer journal (Change Ledger
 * 2026-11-30); the shape is MIRRORED here structurally — the findings
 * island imports NOTHING from the episode layer and
 * test/findings-finalization-driver.ts pins both shapes field-for-field.
 *
 * Contract:
 *  - A pass is single-owner (S5 flock discipline, §14.12.2 C7-B3): the
 *    HOST serializes passes; this driver never parallelizes.
 *  - Exactly ONE record per pass, appended AFTER the drain (a
 *    DISCLOSURE — consumes nothing, schedules nothing, touches no
 *    ledger; never an `owner-act`, the closed owner-act enum is
 *    untouched). sync-before-ack: a resolved append IS a durable pass;
 *    an append rejection means the pass must be treated as NOT taken.
 *  - Deterministic INJECTIVE record id `fp-<len(episodeId)>-<episodeId>`
 *    `_<len(channelId)>-<channelId>-<passSeq>` (v39 audit F4: the bare
 *    `fp-<ep>-<chan>-<seq>` join was NOT injective over unrestricted
 *    ids — `("a-b","c")` and `("a","b-c")` collided; the length
 *    prefixes make the tuple decoding unique). A crash between drain
 *    and append replays the SAME passSeq over the unchanged prefix.
 *    The id is an IDEMPOTENCY KEY, not a uniqueness constraint:
 *    APPEND-IF-ABSENT is the PORT contract (v39-c1 qwen-F3 — there is
 *    no driver-side known-id suppression): the port compares the
 *    record's `canonicalPassBytes` against any durable occupant and
 *    answers `"already-present"` (byte-identical — confirms the pass
 *    with NO second write) or `"already-present-diverged"` (v39-c1
 *    terra-F2 — fail closed, poison), so an ambiguous-failure retry
 *    never double-writes (v39 audit F3). The id's DECODEABILITY is
 *    enforced: `validPassRecord` re-derives the (episodeId, channelId,
 *    passSeq) triple from the id's length markers and refuses any
 *    record whose id points at OTHER fields (v39-c1 qwen-F2 — the
 *    idempotency slot of a genuine pass must never be occupiable by a
 *    corrupt record naming different fields). A duplicate id with DIVERGENT BYTES remains an
 *    integrity fault reported by `replayFinalizationPasses` (the
 *    §14.13.4a append-if-absent discipline, same as
 *    `residual-unit-release`).
 *  - Determinism of the disclosure BYTES: `ts` comes from the port
 *    clock, so a naive retry would re-stamp it and diverge (v39 audit
 *    F5 — and `canonicalPassBytes` covers every payload field
 *    INCLUDING `ts`, so any drift is a reported divergence, never a
 *    silent "same"). The driver therefore pins the pass bytes on
 *    FIRST attempt and re-issues the IDENTICAL record on every retry;
 *    `ts` stays advisory (ordering is journal position).
 *  - AMBIGUOUS APPEND FAILURE (v39 audit F3, pinning the module's
 *    own "not taken" wording): an append rejection may conceal a
 *    COMPLETE durable write (P4 `DecisionJournal.append` documents
 *    exactly this — a failure after the write, before fsync — and
 *    requires REOPEN + REPLAY before any retry). The driver can
 *    resolve "definitely absent" only when the PORT proves it (the
 *    `already-present` signal — a throwing journal read cannot prove
 *    absence). Absent that proof the channel is POISONED: every
 *    further `runPass` on it throws until the caller re-constructs
 *    the driver over the journal's CURRENT records (the reopen
 *    route). Fail-closed — a blind retry could emit a second,
 *    byte-divergent disclosure under one id.
 *  - `passSeq` is per-channel and REPLAY-DERIVED: construction takes
 *    the journal's current records and starts each channel at
 *    1 + max(passSeq); a restart never re-issues a spent passSeq, and
 *    allocation advances ONLY after the append resolves.
 *  - Replay reconstructs the durable per-channel views: the union of
 *    `blockingFaultIds` minus the caller's closed view (the OPEN view
 *    `drain()` takes as `openFaultIdentities` — §14.12.2 "a fault
 *    stands until dispositioned"; dispositions come from the fold,
 *    never from this module), the cumulative drained seqs, and the
 *    latest disclosed quiescence. Quiescence NEVER reconstructs true
 *    over an undispositioned blocking fault.
 *  - `drainedSeqs` is a DISCLOSURE of what the pass PROPOSED to
 *    schedule, NEVER proof of consumption (v39-c2 terra-F1, BLOCKER):
 *    a crash between the disclosure append and the host's `owner-act`
 *    append leaves the triple UNCONSUMED, and a host that fed the
 *    replayed drained seqs into `alreadyLoggedReceiptIds` would skip
 *    work no act ever took. The already-logged dedup view is derived
 *    SOLELY from durable `owner-act` records (§14.12.2: the owner-act
 *    log is the consumption authority — never the queue, never a
 *    disclosure). Consumers may use drained seqs for observability
 *    and for the fault/quiescence views ONLY.
 *  - Fail-closed: a malformed pass input throws BEFORE the drain or
 *    any append; malformed disclosures are counted and excluded at
 *    replay (the caller treats `divergentIds.length + malformed > 0`
 *    as needs-owner, never as clean state).
 */

import {
  preDrainScan,
  drain,
  isPassBlockingFault,
  type DrainResult,
  type QueueReceiptId,
  type ScanInput,
} from "./queue.js";

/* ───────────────────────── journal record (mirrored shape) ────────────── */

/** Mirror of `FinalizationPassRecord` in the P4 episode-layer journal (kind
 * list change: Change Ledger 2026-11-30). Structural, NOT imported —
 * the island boundary; test/findings-finalization-driver.ts pins every
 * field against the P4 module. */
export interface FinalizationPassJournalRecord {
  readonly schema: "tre-supervisor/1";
  /** Deterministic INJECTIVE: `fp-<len(episodeId)>-<episodeId>_<len(channelId)>-<channelId>-<passSeq>`. */
  readonly id: string;
  readonly ts: number;
  readonly episodeId: string;
  readonly taskId?: string;
  readonly kind: "finalization-pass";
  readonly channelId: string;
  readonly passSeq: number;
  readonly quiescent: boolean;
  readonly drainable: boolean;
  readonly drainedSeqs: readonly number[];
  readonly skippedSeqs: readonly number[];
  readonly refused: readonly { seq: number; reason: string }[];
  readonly outstandingSeqs: readonly number[];
  readonly ownerHeldSeqs: readonly number[];
  readonly missingEffectViewSeqs: readonly number[];
  /** `kind:seq` identities of THIS pass's pass-blocking faults (this
   * scan's emission only, `isPassBlockingFault` — durable-open
   * carry-over is the replay union's job;
   * `duplicate-channel-refusal` excluded per the closed rule). */
  readonly blockingFaultIds: readonly string[];
}

/** The append door: structurally compose.ts `JournalPort.append` and
 * P4 `DecisionJournal.append` (sync-before-ack). A rejection means the
 * pass is NOT durable and the caller must not treat it as taken — and
 * because the rejection may conceal a COMPLETE write (ambiguous
 * failure), it POISONS the channel (see module docs, v39 audit F3).
 * The port MAY resolve with `"already-present"` to prove the id was
 * already durable (append-if-absent, §14.13.4a): that verdict confirms
 * the pass WITHOUT a second write. v39-c1 audit F2: the confirmation
 * is of the BYTES, not of the bare id — a port returns
 * `"already-present"` ONLY when the durable record under the id is
 * byte-identical to the record passed in (`canonicalPassBytes` is
 * exported for the comparison); a port that finds the id occupied by
 * DIVERGENT bytes returns `"already-present-diverged"` and the driver
 * fails closed: the channel is poisoned, the pass is NOT acknowledged,
 * and the error propagates (a conflicting disclosure under one id is
 * an integrity fault for the caller's needs-owner route — the same
 * verdict `replayFinalizationPasses` reaches via `divergentIds`).
 * `void`/`undefined` means "written now". */
export type PassAppendVerdict = "appended" | "already-present" | "already-present-diverged";
/** Append port for the driver. v39-c2 qwen-F2: a conforming port MUST
 * PROPAGATE rejections (and may return a verdict) — sync-before-ack
 * and the poison path depend on it. compose.ts's best-effort
 * `journalAppend` wrapper (swallows append failures, logs only) is
 * NOT a conforming port for this driver: wiring it would silently
 * acknowledge passes whose disclosure was lost and never poison. */
export type PassAppendPort = (record: FinalizationPassJournalRecord) => Promise<PassAppendVerdict | void>;

export interface FinalizationDriverPorts {
  append: PassAppendPort;
  /** Wall clock for the record's advisory ts ONLY (never authority —
   * ordering is journal position). A throwing clock clamps to 0. */
  now: () => number;
  log?: (line: string) => void;
}

export interface FinalizationPassInput {
  readonly episodeId: string;
  readonly taskId?: string;
  readonly channelId: string;
  /** The channel's queue + views for THIS pass (entries, acts, the
   * merged open/closed fault views, collision view, canonical-twin
   * rulings — everything `drain()` takes). */
  readonly queue: ScanInput;
  /** Receipts already carried by a durable owner-act (§14.12.2 dedup
   * key: the stable triple; the caller supplies the receipt view). */
  readonly alreadyLoggedReceiptIds?: Iterable<QueueReceiptId>;
}

export interface FinalizationPassOutcome {
  /** The durable disclosure record (also the input to replay). */
  readonly record: FinalizationPassJournalRecord;
  /** The drain verdict this record discloses. */
  readonly result: DrainResult;
}

export class FinalizationDriverError extends Error {
  override readonly name = "FinalizationDriverError";
}

function reqNonEmpty(v: unknown, what: string): string {
  if (typeof v !== "string" || v.length === 0) {
    throw new FinalizationDriverError(`finalization pass: ${what} must be a non-empty string`);
  }
  return v;
}

/** Decode the deterministic id `fp-<len(ep)>-<ep>_<len(ch)>-<ch>-<seq>`
 * back into its (episodeId, channelId, passSeq) triple, or null when
 * the string is not of the form (bad markers, lying lengths, a
 * non-integer seq, trailing junk). v39-c1 qwen-F2: the id is the
 * idempotency key AND by construction decodable — so a validator can
 * and MUST check the binding: a record whose envelope is individually
 * valid but whose id names different fields must never occupy the
 * genuine pass's idempotency slot. */
export function decodePassId(
  id: string,
): { episodeId: string; channelId: string; passSeq: number } | null {
  if (!id.startsWith("fp-")) return null;
  let p = 3;
  // `terminal` digits (the seq) may run to the end of the string;
  // marker digits (the lengths) must be followed by "-".
  const digitsAt = (from: number, terminal = false): { value: number; end: number } | null => {
    let q = from;
    while (q < id.length && id.charAt(q) >= "0" && id.charAt(q) <= "9") q += 1;
    if (q === from) return null; // no digits at all
    if (!terminal && q >= id.length) return null; // length marker must be followed by "-"
    if (!terminal && id[q] !== "-") return null; // markers are exact
    const s = id.slice(from, q);
    if (s.length > 1 && s[0] === "0") return null; // canonical: no leading zeros
    const v = Number(s);
    return Number.isSafeInteger(v) ? { value: v, end: q + 1 } : null;
  };
  const epLen = digitsAt(p);
  if (epLen === null) return null;
  p = epLen.end;
  const ep = id.slice(p, p + epLen.value);
  if (ep.length !== epLen.value) return null;
  p += epLen.value;
  if (id[p] !== "_") return null;
  p += 1;
  const chLen = digitsAt(p);
  if (chLen === null) return null;
  p = chLen.end;
  const ch = id.slice(p, p + chLen.value);
  if (ch.length !== chLen.value) return null;
  p += chLen.value;
  if (id[p] !== "-") return null;
  p += 1;
  const rest = id.slice(p);
  if (rest.length === 0 || rest.length > 1 && rest[0] === "0") return null;
  for (const c of rest) if (c < "0" || c > "9") return null;
  const seq = Number(rest);
  if (!Number.isSafeInteger(seq) || seq < 1) return null;
  return { episodeId: ep, channelId: ch, passSeq: seq };
}

/** The injective bucket key for a channel within an episode
 * (v39-c1 qwen-F1: bucketing by channelId ALONE let a record stream
 * covering two episodes hand episode A's high-water to episode B's
 * same-named channel). */
function epChanKey(episodeId: string, channelId: string): string {
  return JSON.stringify([episodeId, channelId]);
}

/** Materialize EVERY Iterable view of a ScanInput once (the closed
 * list of Iterable-typed fields) so the scan and the drain consume the
 * SAME re-iterable sets — the T5-F3/T6-F1 trap generalized to the
 * seam: two consumers, one materialization. `entries`/`acts` are
 * pinned readonly arrays by the ScanInput type; the fault/ruling/collision
 * views are Iterables and are copied here. */
function materializeQueue(q: ScanInput): ScanInput {
  return {
    ...q,
    duplicateChannelOpenRecordIds: q.duplicateChannelOpenRecordIds !== undefined ? [...q.duplicateChannelOpenRecordIds] : undefined,
    closedFaultIdentities: q.closedFaultIdentities !== undefined ? [...q.closedFaultIdentities] : undefined,
    openFaultIdentities: q.openFaultIdentities !== undefined ? [...q.openFaultIdentities] : undefined,
    canonicalTwinRulings: q.canonicalTwinRulings !== undefined ? [...q.canonicalTwinRulings] : undefined,
  };
}

/* ─────────────────────────── the driver ───────────────────────────────── */

export interface FinalizationDriver {
  /** Run ONE drain pass for ONE channel and journal its disclosure.
   * Awaited single-pass — the host owns pass serialization. Throws
   * (fail-closed, before any append) on malformed input; an append
   * rejection propagates and does NOT advance the channel passSeq. */
  runPass(input: FinalizationPassInput): Promise<FinalizationPassOutcome>;
  /** Current allocated passSeq for an (episodeId, channelId) stream
   * (0 = none taken). v39-c1 qwen-F1: the pair, never the bare
   * channelId — a driver handed a multi-episode replay prefix keeps
   * each episode's counters separate. */
  passSeqOf(episodeId: string, channelId: string): number;
  /** v39-c1 qwen-F4: poison status as data, not error-message text —
   * true iff the stream has an unresolved ambiguous/divergent append
   * failure and requires a reopen-replay re-construction. v39-c2
   * qwen-F1: keyed by the (episodeId, channelId) PAIR like passSeq —
   * a driver holding a multi-episode replay prefix must not let a
   * poisoned stream in one episode over-block the same channelId in
   * another. The poison set is in-memory, never replayed. */
  isPoisoned(episodeId: string, channelId: string): boolean;
}

/**
 * One driver instance per (episode, host activation). Construct with
 * the journal's CURRENT records (the replay prefix) so per-channel
 * `passSeq` allocation is replay-derived — a restart continues each
 * channel's sequence and never re-issues a spent passSeq. Non-
 * `finalization-pass` records and malformed disclosures are ignored
 * for allocation (a malformed record ALSO makes the caller treat the
 * episode needs-owner via replayFinalizationPasses — the high-water
 * of a channel with a malformed latest record may under-count; that
 * is the fail-closed direction: the duplicate-id check catches any
 * actual collision at the next disclosure).
 * v39-c1 qwen-F1: the high-water buckets by the (episodeId,
 * channelId) PAIR — a record stream that (mis)covers more than one
 * episode can never hand one episode's high-water to a same-named
 * channel of another. Records failing the id↔field binding
 * (`decodePassId`) or carrying an empty episodeId are ignored for
 * allocation (fail-closed: an under-count is caught by the
 * duplicate-id check; an over-ride of another episode's counter is
 * not).
 */
export function createFinalizationDriver(
  ports: FinalizationDriverPorts,
  replayRecords: readonly { readonly kind: string }[],
): FinalizationDriver {
  const passHighWater = new Map<string, number>();
  /** id → the record FIRST built for it (v39 audit F5: the disclosure
   * BYTES are pinned on first attempt — every re-issue under the same
   * id is the identical object, so a port-clock between attempts can
   * never produce byte drift under one id). */
  const pinnedRecords = new Map<string, FinalizationPassJournalRecord>();
  /** Channels with an UNRESOLVED ambiguous append failure (v39 audit
   * F3): the rejection may conceal a complete durable write and the
   * driver cannot prove absence, so further passes on the channel
   * throw until the caller re-constructs over the journal's CURRENT
   * records (the reopen route). */
  // v39-c2 qwen-F1: keyed by epChanKey (the SAME pair identity as the
  // passSeq high-water), so cross-episode drivers cannot over-block a
  // healthy episode's channel with another episode's poison.
  const poisonedStreams = new Set<string>();
  for (const rec of replayRecords) {
    if ((rec as { kind?: string }).kind !== "finalization-pass") continue;
    const r = rec as unknown as Partial<FinalizationPassJournalRecord>;
    if (typeof r.channelId !== "string" || r.channelId.length === 0) continue;
    if (typeof r.passSeq !== "number" || !Number.isInteger(r.passSeq) || r.passSeq < 1) continue;
    if (typeof r.episodeId !== "string" || r.episodeId.length === 0) continue;
    // v39-c1 qwen-F1/F2: bucket by the (episodeId, channelId) PAIR and
    // require the record's id to DECODE to its own fields — a record
    // whose id names a different (episode, channel, seq) is ignored
    // for allocation (it can neither spend another stream's counter
    // nor be trusted for this one's high-water).
    if (typeof r.id !== "string") continue;
    const bound = decodePassId(r.id);
    if (bound === null) continue;
    if (bound.episodeId !== r.episodeId || bound.channelId !== r.channelId || bound.passSeq !== r.passSeq) continue;
    const key = epChanKey(r.episodeId, r.channelId);
    const prev = passHighWater.get(key) ?? 0;
    if (r.passSeq > prev) passHighWater.set(key, r.passSeq);
  }

  async function runPass(input: FinalizationPassInput): Promise<FinalizationPassOutcome> {
    const episodeId = reqNonEmpty(input.episodeId, "episodeId");
    const channelId = reqNonEmpty(input.channelId, "channelId");
    // v39 audit F3: an unresolved ambiguous append failure means the
    // channel's durable state is UNKNOWN (the rejection may conceal a
    // complete write). A blind pass could emit a second, byte-divergent
    // disclosure under the replay-derived id — fail closed until the
    // caller re-constructs over the journal's CURRENT records.
    if (poisonedStreams.has(epChanKey(episodeId, channelId))) {
      throw new FinalizationDriverError(
        `finalization pass: channel "${channelId}" has an unresolved ambiguous append failure — reopen (re-construct the driver over the journal's current records) before any further pass on it`,
      );
    }
    if (input.queue === null || typeof input.queue !== "object") {
      throw new FinalizationDriverError("finalization pass: queue is required");
    }
    if (!Array.isArray(input.queue.entries)) {
      throw new FinalizationDriverError("finalization pass: queue.entries must be an array");
    }
    if (!Array.isArray(input.queue.acts)) {
      throw new FinalizationDriverError("finalization pass: queue.acts must be an array");
    }
    if (input.taskId !== undefined) reqNonEmpty(input.taskId, "taskId");
    // ONE materialization, TWO consumers (scan + drain) — the scan
    // result feeds the disclosure's blockingFaultIds; the drain re-
    // runs its internal scan over the SAME materialized arrays
    // (deterministic — no third consumption of any source Iterable).
    const queue = materializeQueue(input.queue);
    const scan = preDrainScan(queue);
    const result = drain(queue, input.alreadyLoggedReceiptIds !== undefined ? [...input.alreadyLoggedReceiptIds] : []);
    const passSeqKey = epChanKey(episodeId, channelId);
    const passSeq = (passHighWater.get(passSeqKey) ?? 0) + 1;
    // v39 audit F4: LENGTH-PREFIXED ids — the bare `fp-<ep>-<chan>-<seq>`
    // join collided for ("a-b","c") vs ("a","b-c"); with `len-` markers
    // the (episodeId, channelId, passSeq) tuple decodes uniquely.
    const id = `fp-${episodeId.length}-${episodeId}_${channelId.length}-${channelId}-${passSeq}`;
    // v39 audit F5: pin the disclosure BYTES on FIRST attempt — every
    // re-issue under this id (an append-if-absent retry) sends the
    // identical record, so the port clock can never stamp drift under
    // one id (`canonicalPassBytes` covers `ts` and would report it).
    let record = pinnedRecords.get(id);
    if (record === undefined) {
      const ts = (() => {
        try { const t = ports.now(); return typeof t === "number" && Number.isFinite(t) && t >= 0 ? t : 0; }
        catch { return 0; }
      })();
      record = {
        schema: "tre-supervisor/1",
        id,
        ts,
        episodeId,
        ...(input.taskId !== undefined ? { taskId: input.taskId } : {}),
        kind: "finalization-pass",
        channelId,
        passSeq,
        quiescent: result.quiescent,
        drainable: scan.drainable,
        drainedSeqs: [...result.drainedSeqs],
        skippedSeqs: [...result.skippedSeqs],
        refused: result.refused.map((r) => ({ seq: r.seq, reason: String(r.reason) })),
        outstandingSeqs: [...result.outstanding],
        ownerHeldSeqs: [...result.ownerHeld],
        missingEffectViewSeqs: [...result.missingEffectViewSeqs],
        blockingFaultIds: [...new Set(scan.faults.filter(isPassBlockingFault).map((f) => `${f.kind}:${f.seq}`))].sort(),
      };
      pinnedRecords.set(id, record);
    }
    // sync-before-ack: disclosed, or the pass did not happen — and an
    // ambiguous rejection POISONS the channel rather than licensing a
    // blind retry (v39 audit F3). An `already-present` verdict from the
    // port is append-if-absent CONFIRMATION: the pass is durable and
    // NO second write happened.
    let verdict: PassAppendVerdict | void;
    try {
      verdict = await ports.append(record);
    } catch (err) {
      poisonedStreams.add(passSeqKey);
      throw err;
    }
    // v39-c1 audit F2: `"already-present"` confirms BYTE-IDENTITY (the
    // port contract above). A port reporting a divergent occupant
    // fails closed: poison the channel and refuse to acknowledge the
    // pass — the caller's replay surfaces the same conflict via
    // `divergentIds`, and a blind retry under the pinned bytes could
    // never overwrite the durable divergence.
    if (verdict === "already-present-diverged") {
      poisonedStreams.add(passSeqKey);
      throw new FinalizationDriverError(
        `finalization pass ${id}: the port found a DIVERGENT durable record under this id (append-if-absent conflict) — channel poisoned, the pass is NOT acknowledged; treat the episode needs-owner (§14.13.4a) and reopen`,
      );
    }
    // v39-c1 audit F1: durability is settled at this point — allocate
    // the passSeq BEFORE any non-essential observation, so a throwing
    // logger can neither strand the channel (a later retry would
    // re-issue the same id and — against a non-append-if-absent port
    // — double-write) nor report failure after the port confirmed
    // durability. Logging never throws outward.
    passHighWater.set(passSeqKey, passSeq); // allocate ONLY after durability
    // v39-c2 qwen-F3: the id is CONSUMED now (high-water advanced — no
    // future pass allocates it), so the pinned disclosure bytes can
    // never be re-read; drop them so the map holds only at most one
    // pinned id per stream with an unsettled attempt (a failed attempt
    // poisons the stream, whose resolution drops the driver's whole
    // in-memory state on reopen).
    pinnedRecords.delete(id);
    if (verdict === "already-present") {
      try { ports.log?.(`finalization pass ${id}: already durable — append-if-absent confirmed, no second write`); }
      catch { /* observability only — durability stands */ }
    }
    return { record, result };
  }

  return {
    runPass,
    passSeqOf: (episodeId: string, channelId: string) => passHighWater.get(epChanKey(episodeId, channelId)) ?? 0,
    isPoisoned: (episodeId: string, channelId: string) => poisonedStreams.has(epChanKey(episodeId, channelId)),
  };
}

/* ───────────────────────────── replay ─────────────────────────────────── */

export interface ReconstructedChannel {
  readonly episodeId: string; // v39-c1 qwen-F1: views are per (episode, channel)
  readonly channelId: string;
  /** Union of every pass's `blockingFaultIds` minus the caller's
   * closed view — the durable OPEN view `drain()` takes as
   * `openFaultIdentities` (§14.12.2: a fault stands until
   * dispositioned; dispositions are supplied by the fold). */
  readonly openFaultIds: string[];
  /** Cumulative seqs disclosed as drained — a DISCLOSURE of what the
   * passes proposed to schedule, NOT proof of consumption (v39-c2
   * terra-F1: a disclosure fsynced before the host's `owner-act`
   * append leaves the triple UNCONSUMED; the already-logged dedup
   * view derives SOLELY from durable owner-act records — never from
   * these seqs). Safe uses: observability, fault/quiescence views. */
  readonly drainedSeqs: number[];
  readonly lastPassSeq: number;
  /** Latest disclosed quiescence (highest passSeq; a malformed copy
   * never rewrites a verdict), ANDed with "no open fault stands". */
  readonly quiescent: boolean;
}

export interface ReplayFinalizationResult {
  /** Bucketed by the (episodeId, channelId) PAIR (v39-c1 qwen-F1:
   * channelId alone merged two episodes' views and let one episode's
   * high-water leak into a same-named channel of another). Key =
   * `JSON.stringify([episodeId, channelId])`. */
  readonly channels: ReadonlyMap<string, ReconstructedChannel>;
  /** Record ids appended more than once (same id, any bytes). */
  readonly duplicateIds: string[];
  /** Ids whose COPIES DIVERGE (byte-differing disclosures under one
   * id — an integrity fault per the §14.13.4a append-if-absent
   * discipline: the episode fails closed to needs-owner). */
  readonly divergentIds: string[];
  /** Disclosures that failed structural validation — counted, never
   * reconstructed from (fail-closed: caller treats >0 as
   * needs-owner). */
  readonly malformed: number;
}

function validPassRecord(rec: unknown): rec is FinalizationPassJournalRecord {
  const r = rec as FinalizationPassJournalRecord;
  if (typeof r !== "object" || r === null) return false;
  if (r.schema !== "tre-supervisor/1" || r.kind !== "finalization-pass") return false;
  if (typeof r.id !== "string" || r.id.length === 0) return false;
  // v39-c1 qwen-F2: the id is the idempotency key AND decodable by
  // construction — re-derive the triple from the length markers and
  // require it to agree with the record's own fields. A corrupt
  // record must never occupy the genuine pass's idempotency slot (or
  // contribute another channel's views).
  const bound = decodePassId(r.id);
  if (bound === null) return false;
  if (bound.episodeId !== r.episodeId || bound.channelId !== r.channelId || bound.passSeq !== r.passSeq) return false;
  // v39-c1 audit F3: envelope alignment with the journal schema —
  // `ts` is required, numeric, finite, non-negative (the journal's
  // `num` shape); a record the P4 validator would refuse must count
  // MALFORMED here too, never contribute drained seqs or quiescence.
  if (typeof r.ts !== "number" || !Number.isFinite(r.ts) || r.ts < 0) return false;
  if (typeof r.episodeId !== "string" || r.episodeId.length === 0) return false;
  if (r.taskId !== undefined && (typeof r.taskId !== "string" || r.taskId.length === 0)) return false;
  if (typeof r.channelId !== "string" || r.channelId.length === 0) return false;
  if (!Number.isInteger(r.passSeq) || r.passSeq < 1) return false;
  if (typeof r.quiescent !== "boolean" || typeof r.drainable !== "boolean") return false;
  const seqArrays: readonly (readonly number[])[] = [r.drainedSeqs, r.skippedSeqs, r.outstandingSeqs, r.ownerHeldSeqs, r.missingEffectViewSeqs];
  for (const a of seqArrays) {
    if (!Array.isArray(a)) return false;
    for (const x of a) if (!Number.isInteger(x) || x < 0) return false;
  }
  if (!Array.isArray(r.blockingFaultIds)) return false;
  for (const x of r.blockingFaultIds) if (typeof x !== "string" || x.length === 0) return false;
  if (!Array.isArray(r.refused)) return false;
  for (const x of r.refused) {
    // v39-c1 audit F3: `reason` is the journal's non-empty `id` shape —
    // an empty reason must count malformed, not valid.
    if (typeof x !== "object" || x === null || !Number.isInteger(x.seq) || x.seq < 0 || typeof x.reason !== "string" || x.reason.length === 0) return false;
  }
  return true;
}

/** Reconstruct the durable finalization views from a journal's records
 * (in journal order). Other kinds are ignored; malformed disclosures
 * are counted and excluded (fail-closed).
 * v39-r6 terra-F2 CONTRACT: `closedFaultIdentities` is the disposition
 * view of the SAME queue stream the disclosures came from — ONE
 * episode journal, one queue file, whose `seq` is the durable queueId
 * (dense from 1, exactly one entry per seq — §14.12.2 v37), so
 * `kind:seq` identities are unique within the stream and a closed
 * identity applies to exactly one channel's fault. Feeding records
 * from MORE THAN ONE queue stream is out of contract: same-`seq`
 * faults of different streams would then close jointly (the buckets
 * stay separate, but the closure set would not). Reconstruct one
 * stream at a time. */
export function replayFinalizationPasses(
  records: readonly unknown[],
  closedFaultIdentities?: Iterable<string>,
): ReplayFinalizationResult {
  const closed = new Set(closedFaultIdentities ?? []);
  interface ChState { episodeId: string; open: Set<string>; drained: Set<number>; lastSeq: number; latestQuiescent: boolean }
  const channels = new Map<string, ChState>();
  const byId = new Map<string, string>();
  const duplicateIds: string[] = [];
  const divergentIds: string[] = [];
  let malformed = 0;
  for (const rec of records) {
    if ((rec as { kind?: string })?.kind !== "finalization-pass") continue;
    if (!validPassRecord(rec)) { malformed += 1; continue; }
    const r = rec;
    const bytes = canonicalPassBytes(r);
    const prev = byId.get(r.id);
    if (prev !== undefined) {
      if (!duplicateIds.includes(r.id)) duplicateIds.push(r.id);
      if (prev !== bytes && !divergentIds.includes(r.id)) divergentIds.push(r.id);
      continue; // first copy governs; divergent duplicates are REPORTED, never merged
    }
    byId.set(r.id, bytes);
    const key = epChanKey(r.episodeId, r.channelId);
    let ch = channels.get(key);
    if (!ch) { ch = { episodeId: r.episodeId, open: new Set(), drained: new Set(), lastSeq: 0, latestQuiescent: true }; channels.set(key, ch); }
    for (const f of r.blockingFaultIds) ch.open.add(f);
    for (const s of r.drainedSeqs) ch.drained.add(s);
    if (r.passSeq > ch.lastSeq) { ch.lastSeq = r.passSeq; ch.latestQuiescent = r.quiescent; }
  }
  const out = new Map<string, ReconstructedChannel>();
  for (const [key, ch] of channels) {
    const openIds = [...ch.open].filter((f) => !closed.has(f)).sort();
    out.set(key, {
      episodeId: ch.episodeId,
      channelId: (JSON.parse(key) as [string, string])[1],
      openFaultIds: openIds,
      drainedSeqs: [...ch.drained].sort((a, b) => a - b),
      lastPassSeq: ch.lastSeq,
      // Quiescence NEVER reconstructs true over an undispositioned
      // blocking fault — the durable fault view governs.
      quiescent: ch.latestQuiescent && openIds.length === 0,
    });
  }
  return { channels: out, duplicateIds, divergentIds, malformed };
}

/** Deterministic byte form for divergence detection (pinned key order;
 * arrays in record order — a disclosure's content is positional).
 * EXPORTED: the append-if-absent port compares a pinned id's durable
 * bytes against `canonicalPassBytes(record)` to choose between
 * `"already-present"` and `"already-present-diverged"` (v39-c1 audit
 * F2 — the verdict is of the BYTES, never the bare id). */
export function canonicalPassBytes(r: FinalizationPassJournalRecord): string {
  return JSON.stringify([
    r.schema, r.id, r.ts, r.episodeId, r.taskId ?? null, r.channelId, r.passSeq,
    r.quiescent, r.drainable,
    r.drainedSeqs, r.skippedSeqs, r.refused.map((x) => [x.seq, x.reason]),
    r.outstandingSeqs, r.ownerHeldSeqs, r.missingEffectViewSeqs, r.blockingFaultIds,
  ]);
}

/**
 * Append-if-absent adapter — the §14.13.4a discipline (`residual-unit-release`)
 * lifted from the driver into a reusable port helper (v39-c2 terra-F3:
 * the driver NEVER claims to enforce the contract AT the port; an
 * append-rejecting port must ADAPT to it — this is the adapter).
 *
 * v39-c3 terra-F1..F4 redesign — three ordering rules:
 *  1. PREFLIGHT (F1): occupants are read BEFORE any write. An ordinary
 *     append accepts duplicate ids (DecisionJournal has no absence
 *     check), so a check-after-write adapter would write a second
 *     record under a taken id. Under the caller's exclusive-writer
 *     fence, preflight + write is the absence discipline.
 *  2. VERDICT PROPAGATION (F2): the underlying port's own verdict is
 *     never discarded — `"already-present-diverged"` from the port IS
 *     the result (poison path), `"already-present"` from the port is
 *     CONFIRMED by a post-hoc all-occupant byte comparison before it
 *     is returned.
 *  3. DURABLE RECONCILIATION (F3): `replay` MUST return records read
 *     through a durability-establishing reopen (see
 *     `durableJournalReplay` — DecisionJournal.open fsyncs before
 *     returning, §13.1 per-file establishment). A raw read of a
 *     possibly-unsynced line may NOT be treated as proof of an
 *     occupant; ports that cannot establish durability must not be
 *     wired here.
 *
 * Semantics:
 *  - Preflight occupant, BYTE-IDENTICAL → `"already-present"`, no write.
 *  - Preflight occupant with DIVERGENT bytes → `"already-present-diverged"`.
 *  - Absent at preflight → append; the underlying verdict is then
 *    propagated as above (a port reporting its OWN divergent occupant
 *    wins over a clean-looking resolve).
 *  - A rejected append with NO established occupant rethrows the
 *    original failure — absence is proven but the write genuinely
 *    failed; callers treat it exactly like the driver treats an
 *    unresolvable ambiguous failure (poison/stop).
 *  - Divergence check is OVER ALL OCCUPANTS (F4): any occupant under
 *    the id that differs byte-wise yields `"already-present-diverged"`
 *    — an identical occupant next to a divergent one is an integrity
 *    conflict (replayFinalizationPasses would report divergentIds),
 *    never a confirmation.
 */
export async function appendFinalizationPassIfAbsent(
  port: { append: PassAppendPort; replay: () => Promise<readonly unknown[]> },
  record: FinalizationPassJournalRecord,
): Promise<"appended" | "already-present" | "already-present-diverged"> {
  const verdictOf = (occupants: readonly unknown[]): "already-present" | "already-present-diverged" => {
    // v39-r7 terra-F2: EVERY durable record under the id is an
    // occupant — journals key ids across kinds. A FOREIGN kind under
    // this id is a divergent conflict, never absence. A same-kind but
    // shape-invalid record is NOT shape-checked here (r8 cycles 2-3
    // adjudicated: unreachable via documented ports — replay runs over
    // DecisionJournal, whose validators THROW on such a record before
    // any write, the correct fail-closed posture pinned by
    // "malformed FINALIZATION-PASS same-kind record THROWS").
    if (occupants.some((o) => (o as FinalizationPassJournalRecord)?.kind !== "finalization-pass")) {
      return "already-present-diverged";
    }
    // F4: EVERY occupant must be byte-identical — one divergent twin
    // anywhere under this id poisons, even alongside an identical one.
    return occupants.every((o) => canonicalPassBytes(o as FinalizationPassJournalRecord) === canonicalPassBytes(record))
      ? "already-present"
      : "already-present-diverged";
  };
  const occupantsOf = (records: Iterable<unknown>): unknown[] =>
    Array.from(records).filter(
      (r) => (r as { id?: string } | null)?.id === record.id,
    );
  // (1) Preflight: the id must be PROVEN absent before any write.
  let preflight: unknown[];
  try {
    preflight = Array.from(await port.replay());
  } catch {
    // Cannot prove absence: never write blind — surface the failure
    // so the caller treats the stream exactly like an ambiguous one.
    throw new FinalizationDriverError(
      "appendFinalizationPassIfAbsent: preflight reconciliation read failed — absence is unproven, the pass is NOT acknowledged",
    );
  }
  const pre = occupantsOf(preflight);
  if (pre.length > 0) return verdictOf(pre);
  // (2) Append, propagating the underlying verdict.
  let verdict: PassAppendVerdict | void = undefined;
  // v39-r6 terra-F1: a boolean flag, NOT a null sentinel — a port may
  // reject with `null`/`undefined` themselves, which must never read as
  // "no failure" (that path acknowledged a non-durable pass).
  let appendFailed = false;
  let firstFailure: unknown = undefined;
  try {
    verdict = await port.append(record);
  } catch (e) {
    appendFailed = true;
    firstFailure = e;
  }
  if (!appendFailed) {
    if (verdict === "already-present-diverged") return "already-present-diverged"; // F2
    if (verdict === "already-present") {
      // The port claims byte-identity; confirm it over the ESTABLISHED
      // durable prefix (a port's word is not authority — F2/F4).
      let confirm: unknown[];
      try {
        confirm = Array.from(await port.replay());
      } catch {
        throw new FinalizationDriverError(
          "appendFinalizationPassIfAbsent: confirmation read failed after a port-reported already-present — the pass is NOT acknowledged",
        );
      }
      const occ = occupantsOf(confirm);
      if (occ.length === 0) {
        // The port reported an occupant that the durable read cannot
        // find: ambiguous — refuse to acknowledge.
        throw new FinalizationDriverError(
          "appendFinalizationPassIfAbsent: port reported already-present but no established occupant exists — the pass is NOT acknowledged",
        );
      }
      return verdictOf(occ);
    }
    return "appended"; // clean write (void/undefined or explicit "appended")
  }
  // (3) Rejected append: reconcile over the established prefix — the
  // rejection may conceal a complete write.
  let existing: unknown[];
  try {
    existing = Array.from(await port.replay());
  } catch {
    // The reconciliation read itself failed: nothing is proven —
    // surface the ORIGINAL append failure, never a swallow.
    throw firstFailure;
  }
  const occ = occupantsOf(existing);
  if (occ.length === 0) throw firstFailure; // append genuinely failed; absence proven
  return verdictOf(occ);
}

/** Durability-establishing replay for `appendFinalizationPassIfAbsent`
 * (v39-c3 terra-F3): re-OPENS the decisions journal (DecisionJournal.open
 * performs one establishing fsync before returning, §13.1), then reads
 * its records — so a complete-but-unsynced line can never be reported
 * as an established occupant. Wire THIS (or an equivalent reopen-based
 * reader) as the adapter's `replay`; a raw in-place read of an open
 * handle does NOT qualify. */
export async function durableJournalReplay(
  open: (path: string) => Promise<{ read: () => Promise<{ records: readonly unknown[] }> }>,
  path: string,
): Promise<readonly unknown[]> {
  const journal = await open(path); // establishing fsync inside open()
  const { records } = await journal.read();
  return records;
}

/** CI self-check (pure, no I/O): replay-derivation of passSeq
 * high-water, union/open-view reconstruction with a closed-fault
 * filter, quiescence-and-open-fault, duplicate + divergence
 * detection. True iff every pin holds. */
export function __selfCheckFinalizationDriver(): boolean {
  try {
    const mk = (over: Partial<FinalizationPassJournalRecord>): FinalizationPassJournalRecord => ({
      schema: "tre-supervisor/1", id: "fp-2-ep_2-c1-1", ts: 0, episodeId: "ep",
      kind: "finalization-pass", channelId: "c1", passSeq: 1,
      quiescent: true, drainable: true,
      drainedSeqs: [], skippedSeqs: [], refused: [],
      outstandingSeqs: [], ownerHeldSeqs: [], missingEffectViewSeqs: [],
      blockingFaultIds: [], ...over,
    });
    const p1 = mk({ quiescent: false, blockingFaultIds: ["queue-receipt-divergence:1"], drainedSeqs: [] });
    const p2 = mk({ id: "fp-2-ep_2-c1-2", passSeq: 2, quiescent: true, drainedSeqs: [1] });
    const replay = replayFinalizationPasses([p1, p2]);
    const c = replay.channels.get(JSON.stringify(["ep", "c1"]));
    if (!c) return false;
    if (c.lastPassSeq !== 2 || !c.drainedSeqs.includes(1)) return false;
    if (c.openFaultIds.length !== 1 || c.openFaultIds[0] !== "queue-receipt-divergence:1") return false;
    if (c.quiescent) return false; // open fault governs over the later quiescent verdict
    const closedReplay = replayFinalizationPasses([p1, p2], ["queue-receipt-divergence:1"]);
    if (!closedReplay.channels.get(JSON.stringify(["ep", "c1"]))!.quiescent) return false;
    // Duplicate + divergence:
    const dupSame = replayFinalizationPasses([p1, p1]);
    if (dupSame.duplicateIds.length !== 1 || dupSame.divergentIds.length !== 0) return false;
    const dupDiff = replayFinalizationPasses([p1, mk({ quiescent: true })]);
    if (dupDiff.duplicateIds.length !== 1 || dupDiff.divergentIds.length !== 1) return false;
    // Malformed excluded, counted:
    const bad = replayFinalizationPasses([mk({ passSeq: 0 }), mk({ blockingFaultIds: [""] }) as unknown]);
    if (bad.malformed !== 2 || bad.channels.size !== 0) return false;
    // passSeq high-water:
    const driver = createFinalizationDriver({ append: async () => {}, now: () => 0 }, [p1, p2]);
    if (driver.passSeqOf("ep", "c1") !== 2) return false;
    if (driver.passSeqOf("ep", "cX") !== 0) return false;
    if (driver.passSeqOf("OTHER-EP", "c1") !== 0) return false; // v39-c1 qwen-F1: per (episode, channel)
    if (driver.isPoisoned("ep", "c1")) return false;
    return true;
  } catch {
    return false;
  }
}
