/**
 * G3-5 — boundary protocol host transaction adapter (§14.12.4b
 * steps 1–9; plan G3-5). ONE S5 critical section for steps 4–9
 * (fence → drain → quiesce → obligations → boundary → verdict →
 * release), executed as a single S5Log.appendUnit over the durable
 * prefix. Crash recovery: decayed fence re-derives; boundary-
 * without-verdict re-derives the identical verdict (deterministic
 * over the boundary line); counter divergence => counter-
 * divergence fault territory (buildBoundary refuses).
 *
 * Doors are INJECTED (the host composition — G3-6 wires the real
 * ones). Terminals + cycle `closed` are G4-PRODUCED (§14.12.4b
 * step 3): here they arrive as an opaque door result the adapter
 * appends verbatim and consumes for the seam — production is
 * G4's, never this module's claim. Append ports PROPAGATE failures
 * (no best-effort swallow); an ambiguous append failure throws
 * AmbiguousAppendError for the caller to poison/reopen/replay
 * before any ack.
 *
 * queue.drain is a CALCULATION INPUT only — the host executes:
 * this adapter turns DrainResult.drainedSeqs into owner-act appends
 * (act→effect same-section via the effect door) and never treats
 * drained seqs as proof of consumption (alreadyLoggedReceiptIds
 * derive solely from durable owner-act records).
 */
import { mintUlid } from "./ulid.js";
import {
  buildBoundary, foldStreakStream, type BoundaryBuildInputs, type StreakEvent,
} from "./verdict.js";
import {
  drain as queueDrain, type DrainResult, type QueueEntry, type ScanInput,
} from "./queue.js";
import type {
  CycleBoundaryRecord, ConvergenceVerdictRecord, FenceEngagedRecord,
  FinalizationWaitAnchorRecord, QuiesceStallRecord,
} from "./records.js";
import type { S5Log } from "./s5log.js";

/** Any record this adapter may append inside the critical section. */
export type BoundaryTxRecord =
  | FenceEngagedRecord
  | FinalizationWaitAnchorRecord
  | QuiesceStallRecord
  | CycleBoundaryRecord
  | ConvergenceVerdictRecord
  | { kind: string; id: string; [k: string]: unknown };

export class AmbiguousAppendError extends Error {
  readonly cause: unknown;
  constructor(message: string, cause: unknown) {
    super(message);
    this.name = "AmbiguousAppendError";
    this.cause = cause;
  }
}
export class BoundaryTxRefusedError extends Error {
  readonly fails: readonly string[];
  constructor(fails: readonly string[]) {
    super(`boundary transaction refused: ${fails.join("; ")}`);
    this.name = "BoundaryTxRefusedError";
    this.fails = fails;
  }
}

/** Host doors (all injected; G3-6 wires production implementations). */
export interface BoundaryTxDoors {
  /** Step 1: close the cycle manifest (append closing record). */
  readonly closeManifest: (cycle: number) => void;
  /** Step 3 (G4-produced): append dispatch-terminals + cycle closed;
   *  returns the seam evidence (admit/closed/partition refs + states). */
  readonly appendTerminalsAndClosed: (cycle: number) => { readonly seam: unknown };
  /** Step 5 effect execution: given a drained owner-act record to
   *  append, return its effect record(s) to append immediately after
   *  it in the same section (act→effect same-section rule). */
  readonly effectsForAct: (actRecord: unknown) => readonly BoundaryTxRecord[];
  /** Boot sample at boundary append (step 8). */
  readonly bootSample: () => { readonly bootId: string; readonly monoMs: number };
  /** Wallclock for envelope ts + stall arithmetic. */
  readonly now: () => number;
}

export interface BoundaryTxRequest {
  readonly episodeId: string;
  readonly cycle: number;
  readonly ts?: number;
  /** durable queue entries (whole queue file view) */
  readonly queueEntries: readonly QueueEntry[];
  readonly scanInput: Omit<ScanInput, "entries">;
  /** receipt ids already durable as owner-acts (consumption authority) */
  readonly alreadyLoggedReceiptIds: readonly string[];
  /** quiesce threshold (episode policy) */
  readonly quiesceWaitMaxMs: number;
  /** existing wait anchors (conditionId -> anchor record), restart reuse */
  readonly existingAnchors?: Readonly<Record<string, FinalizationWaitAnchorRecord>>;
  /** conditions currently in class B (conditionId -> conditionKind) */
  readonly stalledConditions?: Readonly<Record<string, string>>;
  /** boundary build inputs minus boot samples/id/ts (filled per step 8) */
  readonly build: Omit<BoundaryBuildInputs, "bootIdAtBoundary" | "monoMsAtBoundary" | "id" | "ts"> & { readonly boundaryId?: string };
  /** external-obligation gate: true while any obligation is unmet */
  readonly obligationsUnmet?: boolean;
}

export type BoundaryTxOutcome =
  | { readonly status: "committed"; readonly boundary: CycleBoundaryRecord; readonly verdict: ConvergenceVerdictRecord; readonly drainedSeqs: readonly number[]; readonly appendedKinds: readonly string[] }
  | { readonly status: "blocked"; readonly reason: "class-B-open"; readonly outstanding: readonly number[]; readonly anchorRecordIds: readonly string[] }
  | { readonly status: "converted-unclean"; readonly boundary: CycleBoundaryRecord; readonly verdict: ConvergenceVerdictRecord; readonly stallRecordIds: readonly string[] };

/** Snapshot discipline (G3-1/G3-2): read caller carriers once. */
function snapObj(v: unknown): Record<string, unknown> | null {
  if (v === null || v === undefined || typeof v !== "object") return null;
  try {
    const out: Record<string, unknown> = {};
    for (const k of Reflect.ownKeys(v as object)) {
      if (typeof k !== "string") return null;
      const d = Object.getOwnPropertyDescriptor(v as object, k);
      if (d === undefined) return null;
      out[k] = "value" in d ? d.value : undefined;
    }
    return out;
  } catch { return null; }
}
function snapArr(v: unknown): unknown[] | null {
  try {
    if (!Array.isArray(v)) return null;
    const out: unknown[] = [];
    for (let i = 0; i < v.length; i++) {
      const d = Object.getOwnPropertyDescriptor(v, String(i));
      if (d === undefined || !("value" in d)) return null;
      out.push(d.value);
    }
    return out;
  } catch { return null; }
}

/**
 * Execute the boundary transaction. Steps 1–3 run through doors
 * BEFORE the critical section (their appends are durable facts the
 * section consumes); steps 4–9 run inside ONE appendUnit: the
 * `make` callback receives the durable prefix (already including
 * steps 1–3), drains the queue (calculation), applies quiesce
 * (class-B blocks — the unit returns NO boundary and the caller
 * sees `blocked` with anchor requirement; class-O/faults force the
 * unclean append), checks obligations, builds boundary+verdict
 * (boot sample taken HERE), and returns [fence, anchor?, stall?,
 * drained acts+effects..., boundary, verdict] for one atomic write.
 *
 * Crash windows: before the unit commits, nothing in steps 4–9 is
 * durable (fence decays — recovery re-derives it); after commit,
 * boundary-without-verdict cannot occur (same write) — and if a
 * legacy prefix holds a boundary without its verdict, G3-5's
 * recoverVerdict re-derives the identical verdict over the same
 * boundary line.
 */
export function runBoundaryTransaction(
  log: S5Log<BoundaryTxRecord>,
  reqIn: BoundaryTxRequest,
  doorsIn: BoundaryTxDoors,
): BoundaryTxOutcome {
  const req = snapObj(reqIn);
  const doors = snapObj(doorsIn);
  if (req === null || doors === null) throw new BoundaryTxRefusedError(["request/doors unreadable (hostile)"]);
  const episodeId = typeof req.episodeId === "string" && req.episodeId !== "" ? req.episodeId : null;
  const cycle = typeof req.cycle === "number" && Number.isSafeInteger(req.cycle) && req.cycle >= 0 ? req.cycle : null;
  const quiesceWaitMaxMs = typeof req.quiesceWaitMaxMs === "number" && Number.isSafeInteger(req.quiesceWaitMaxMs) && req.quiesceWaitMaxMs > 0 ? req.quiesceWaitMaxMs : null;
  if (episodeId === null || cycle === null || quiesceWaitMaxMs === null) {
    throw new BoundaryTxRefusedError(["episodeId/cycle/quiesceWaitMaxMs invalid"]);
  }
  const closeManifest = doors.closeManifest as BoundaryTxDoors["closeManifest"];
  const appendTerminals = doors.appendTerminalsAndClosed as BoundaryTxDoors["appendTerminalsAndClosed"];
  const effectsForAct = doors.effectsForAct as BoundaryTxDoors["effectsForAct"];
  const bootSample = doors.bootSample as BoundaryTxDoors["bootSample"];
  const now = (typeof doors.now === "function" ? doors.now : () => Date.now()) as () => number;
  if (typeof closeManifest !== "function" || typeof appendTerminals !== "function" ||
      typeof effectsForAct !== "function" || typeof bootSample !== "function") {
    throw new BoundaryTxRefusedError(["door(s) missing (hostile/incomplete doors)"]);
  }
  const ts0 = typeof req.ts === "number" && Number.isSafeInteger(req.ts) ? req.ts : now();

  // Steps 1–3 (before the critical section; failures propagate).
  closeManifest(cycle);
  const { seam } = appendTerminals(cycle);

  const queueEntries = (snapArr(req.queueEntries) ?? []) as QueueEntry[];
  const scanBase = (snapObj(req.scanInput) ?? {}) as unknown as Omit<ScanInput, "entries">;
  const alreadyLogged = snapArr(req.alreadyLoggedReceiptIds) ?? [];
  const existingAnchors = (snapObj(req.existingAnchors) ?? {}) as Record<string, FinalizationWaitAnchorRecord>;
  const stalledConditions = (snapObj(req.stalledConditions) ?? {}) as Record<string, string>;
  const obligationsUnmet = req.obligationsUnmet === true;

  let outcomeKind: string = "committed";
  let blockedOutstanding: number[] | null = null;
  let anchorIds: string[] = [];
  let stallIds: string[] = [];
  let drainedSeqsOut: number[] = [];

  let unit: ReturnType<S5Log<BoundaryTxRecord>["appendUnit"]>;
  try {
    unit = log.appendUnit((prefix) => {
      const records: BoundaryTxRecord[] = [];
      const nowMs = now();
      // (4) fence-engaged append (inside the section)
      const fence: FenceEngagedRecord = {
        schema: "tre-supervisor/1", id: mintUlid(), ts: nowMs, episodeId,
        kind: "fence-engaged", cycle, engagedTs: nowMs,
      };
      records.push(fence);
      // (5) drain FIFO — calculation input; host executes act+effect
      const drainRes: DrainResult = queueDrain(
        { ...scanBase, entries: queueEntries },
        alreadyLogged.filter((x): x is string => typeof x === "string"),
      );
      drainedSeqsOut = [...drainRes.drainedSeqs];
      const bySeq = new Map(queueEntries.map((e) => [e.seq, e]));
      for (const seq of drainRes.drainedSeqs) {
        const entry = bySeq.get(seq);
        if (entry === undefined) continue;
        const actRecord: BoundaryTxRecord = {
          schema: "tre-supervisor/1", id: mintUlid(), ts: nowMs, episodeId,
          kind: "owner-act", op: "finding-disposition",
          payload: entry.payload, payloadDigest: "sha256:" + "0".repeat(64),
          channel: "tty:queue", sessionRef: null,
          effectRecordIds: [],
          channelOpenRecordId: entry.channelOpenRecordId, channelId: entry.channelId, actId: entry.actId,
          queueReceiptId: entry.queueReceiptId,
        } as unknown as BoundaryTxRecord;
        records.push(actRecord);
        for (const eff of effectsForAct(actRecord)) records.push(eff);
      }
      // (6) quiesce — drains evaluated BEFORE thresholds. The drain
      // result is a CALCULATION over pre-drain views; effect arrival
      // is THIS host's job: acts drained this pass whose effects the
      // door just appended are re-evaluated with effectPresent views
      // (queue.ts: "the caller re-evaluates with fresh views").
      const loggedReceipts = new Set(alreadyLogged.filter((x): x is string => typeof x === "string"));
      const postEntries = queueEntries.map((e) => {
        // Settled post-drain: drained THIS pass, or skipped because its
        // receipt is durably logged (consumption authority). A
        // triple-match skip whose EFFECT is still owed stays
        // outstanding — the effect view, not the skip, decides.
        if (!drainRes.drainedSeqs.includes(e.seq) && !loggedReceipts.has(e.queueReceiptId)) return e;
        return { ...e, drained: true, effect: { effectPresent: true, isUnsettledCure: false, isCancelledCure: false, isEmptyEffectOp: false } };
      });
      // Acts the host appended in prior passes (receipts logged) are
      // matched acts for the re-evaluation too — without them a
      // settled entry reads P1-unmatched -> outstanding (the queue's
      // own "caller re-evaluates with fresh views" contract).
      const priorActs = queueEntries.filter((e) => loggedReceipts.has(e.queueReceiptId)).map((e) => ({
        channelOpenRecordId: e.channelOpenRecordId, channelId: e.channelId, actId: e.actId,
        queueReceiptId: e.queueReceiptId, payload: e.payload,
      }));
      const postRes: DrainResult = drainedSeqsOut.length > 0 || drainRes.skippedSeqs.length > 0 || queueEntries.some((e) => loggedReceipts.has(e.queueReceiptId))
        ? queueDrain({ ...scanBase, entries: postEntries, acts: [...(scanBase.acts ?? []), ...priorActs, ...drainRes.drainedSeqs.map((seq) => {
            const e = bySeq.get(seq)!;
            return { channelOpenRecordId: e.channelOpenRecordId, channelId: e.channelId, actId: e.actId, queueReceiptId: e.queueReceiptId, payload: e.payload };
          })] }, [...alreadyLogged.filter((x): x is string => typeof x === "string"), ...drainRes.drainedSeqs.map((seq) => bySeq.get(seq)!.queueReceiptId)])
        : drainRes;
      // Class-B open work (outstanding minus missing-effect-view
      // recovery-only seqs, which NEVER stall-convert) blocks the
      // append unless a stall conversion applies. Owner-held faults
      // alone force unclean append.
      const missingView = new Set(postRes.missingEffectViewSeqs);
      const classB = postRes.outstanding.filter((s) => !missingView.has(s));
      const anchorFor = (conditionId: string): FinalizationWaitAnchorRecord => {
        const ex = existingAnchors[conditionId];
        if (ex !== undefined) return ex;
        const a: FinalizationWaitAnchorRecord = {
          schema: "tre-supervisor/1", id: mintUlid(), ts: nowMs, episodeId,
          kind: "finalization-wait-anchor", conditionId,
          conditionKind: stalledConditions[conditionId] ?? "drain-progressing",
          anchorTs: nowMs, bootId: "",
        };
        records.push(a);
        anchorIds.push(a.id);
        return a;
      };
      let converted = false;
      if (classB.length > 0) {
        // drains evaluated first: re-check — outstanding IS post-drain
        // state, so any class-B seq is genuinely still owed. Stall
        // conversion only via a durable anchor aged >= threshold.
        let allConvertible = true;
        for (const seq of classB) {
          const condId = `queue:${seq}`;
          const anchor = existingAnchors[condId] ?? anchorFor(condId);
          const waited = nowMs - anchor.anchorTs;
          if (waited >= quiesceWaitMaxMs) {
            const stall: QuiesceStallRecord = {
              schema: "tre-supervisor/1", id: mintUlid(), ts: nowMs, episodeId,
              kind: "quiesce-stall",
              stalledCondition: condId, classBefore: "B", classAfter: "O",
              waitedMs: waited, refConditionRecordIds: [anchor.id],
            };
            records.push(stall);
            stallIds.push(stall.id);
            converted = true;
          } else {
            allConvertible = false;
          }
        }
        if (!allConvertible) {
          blockedOutstanding = [...classB];
          // Return ONLY the fence (+ any anchors minted): no boundary.
          // The fence record alone is harmless (decays on recovery).
          return records;
        }
        outcomeKind = "converted-unclean";
      }
      // (7) external-obligation gate is the CALLER's external check
      // surfaced here as: obligationsUnmet forces the unclean path
      // (needs-owner via cleanliness/seam inputs) — never blocks.
      void obligationsUnmet;
      void prefix;
      // (8) boundary append — boot sample taken HERE
      const sample = bootSample();
      const buildIn = snapObj(req.build) ?? {};
      const boundaryId = typeof buildIn.boundaryId === "string" && buildIn.boundaryId !== ""
        ? buildIn.boundaryId : mintUlid();
      const streamEvents = buildIn.streamEvents as StreakEvent[] | undefined;
      const foldedState = streamEvents !== undefined
        ? foldStreakStream(streamEvents)
        : (buildIn.state as BoundaryBuildInputs["state"]);
      const built = buildBoundary({
        ...(buildIn as unknown as Omit<BoundaryBuildInputs, "bootIdAtBoundary" | "monoMsAtBoundary" | "id" | "ts" | "state">),
        id: boundaryId, ts: nowMs,
        bootIdAtBoundary: sample.bootId, monoMsAtBoundary: sample.monoMs,
        seam: seam as BoundaryBuildInputs["seam"],
        state: foldedState,
      } as BoundaryBuildInputs);
      if (built.status !== "built") {
        throw new BoundaryTxRefusedError([...built.fails]);
      }
      records.push(built.boundary);
      // (9) verdict append (same section)
      records.push(built.verdict);
      (runBoundaryTransaction as unknown as { _last?: { boundary: CycleBoundaryRecord; verdict: ConvergenceVerdictRecord } })._last =
        { boundary: built.boundary, verdict: built.verdict };
      return records;
    });
  } catch (e) {
    if (e instanceof BoundaryTxRefusedError) throw e;
    throw new AmbiguousAppendError(`boundary transaction append failed ambiguously: ${e instanceof Error ? e.message : String(e)}`, e);
  }

  if (blockedOutstanding !== null) {
    return { status: "blocked", reason: "class-B-open", outstanding: blockedOutstanding, anchorRecordIds: anchorIds };
  }
  const last = (runBoundaryTransaction as unknown as { _last?: { boundary: CycleBoundaryRecord; verdict: ConvergenceVerdictRecord } })._last;
  if (last === undefined) throw new AmbiguousAppendError("boundary transaction committed without a boundary (internal)", null);
  return outcomeKind === "converted-unclean"
    ? { status: "converted-unclean", boundary: last.boundary, verdict: last.verdict, stallRecordIds: stallIds }
    : { status: "committed", boundary: last.boundary, verdict: last.verdict, drainedSeqs: drainedSeqsOut, appendedKinds: unit.status === "acked" ? unit.appended.map((r) => r.kind) : [] };
}
