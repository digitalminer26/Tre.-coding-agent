/**
 * Findings-side call-ledger emission door (§14.13.4a): the
 * composition behind AttemptRunner's structural `callLedger` door.
 * Minting follows contract order: dispatch-intent (session already
 * established by the spawn observation) -> intent-open ->
 * call-started (recoveryClass by the §14.13.3 mint rule over the
 * live S5 prefix — a mint refusal declines emission, disclosed by
 * the runner, never a spawn block). Settlement appends
 * call-settled{issued} only with provider evidence refs present.
 *
 * The door is snapshot-disciplined (own-data carriers) and NEVER
 * throws into the runner: every failure returns { ok:false }.
 */
import { mintUlid } from "./ulid.js";
import { mintCallStarted, type AttemptObservation, type CallStartedFacts } from "./call-ledger.js";
import type {
  CycleRecord, DispatchIntentRecord, IntentPhaseRecord,
} from "./records.js";

export interface CallLedgerLogLike {
  append(rec: unknown): unknown;
  replay(): { readonly records: readonly unknown[] };
}

function snapObj(v: unknown): Record<string, unknown> | null {
  if (v === null || v === undefined || typeof v !== "object") return null;
  try {
    const out: Record<string, unknown> = {};
    for (const k of Reflect.ownKeys(v as object)) {
      if (typeof k !== "string") return null;
      const d = Object.getOwnPropertyDescriptor(v as object, k);
      if (d === undefined || !d.enumerable || !("value" in d)) return null;
      out[k] = d.value;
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
      if (d === undefined || !d.enumerable || !("value" in d)) return null;
      out.push(d.value);
    }
    return out;
  } catch { return null; }
}

export interface CallEmissionDoors {
  readonly appendIntentAndPhases: (args: {
    readonly episodeId: string; readonly cycle: number; readonly dispatchId: string;
    readonly taskId: string; readonly taskAttemptNumber: number; readonly sessionId: string;
    readonly model: string; readonly providerAccountId: string;
    readonly callId: string; readonly requestDigest: string;
    readonly idempotencyKey: string | null; readonly evidenceRef: string;
  }) => { readonly ok: boolean; readonly detail?: string };
  readonly settleCall: (args: {
    readonly callId: string; readonly outcome: "issued" | "no-call" | "proven-not-issued";
    readonly evidenceRef: string;
  }) => { readonly ok: boolean; readonly detail?: string };
}

/** Build the emission door over a findings S5 log + the episode's
 *  attempt-observation source (DecisionJournal recordsried as
 *  AttemptObservation facts by the caller). */
export function makeCallEmissionDoor(
  log: CallLedgerLogLike,
  observationsIn: readonly AttemptObservation[],
  now: () => number = () => Date.now(),
  settlementGate: ((callId: string) => { readonly ok: boolean; readonly detail: string }) | null = null,
): CallEmissionDoors {
  // Observation fold accumulates: seeded from the journal at
  // construction, extended by every emission's own spawn observation
  // (the ok-resolve carrying sessionId precedes the door call).
  // Single-process supervision serializes spawns through the runner,
  // so the accumulating fold is the live prefix for mint joins.
  const observations: AttemptObservation[] = [...observationsIn];
  const fail = (detail: string) => ({ ok: false, detail });
  const readPrefix = (): Record<string, unknown>[] => {
    const arr = snapArr(log.replay().records);
    if (arr === null) return [];
    const out: Record<string, unknown>[] = [];
    for (const r of arr) { const o = snapObj(r); if (o !== null) out.push(o); }
    return out;
  };
  return {
    appendIntentAndPhases(args) {
      try {
        const a = snapObj(args);
        if (a === null) return fail("args unreadable (hostile)");
        const episodeId = a.episodeId; const dispatchId = a.dispatchId;
        const taskId = a.taskId; const taskAttemptNumber = a.taskAttemptNumber;
        const sessionId = a.sessionId; const callId = a.callId;
        if (typeof episodeId !== "string" || episodeId === "" || typeof dispatchId !== "string" || dispatchId === "" ||
            typeof taskId !== "string" || taskId === "" || typeof taskAttemptNumber !== "number" ||
            !Number.isSafeInteger(taskAttemptNumber) || taskAttemptNumber < 1 ||
            typeof sessionId !== "string" || sessionId === "" || typeof callId !== "string" || callId === "") {
          return fail("args malformed");
        }
        const cycle = typeof a.cycle === "number" && Number.isSafeInteger(a.cycle) && a.cycle >= 0 ? a.cycle : 0;
        // idempotent per dispatchId: a standing intent (crash rerun)
        // is reused, never re-minted (one intent per dispatch, ever)
        const standing = readPrefix().find((r) => r.kind === "dispatch-intent" && r.dispatchId === dispatchId);
        if (standing !== undefined) return { ok: true };
        const intent: DispatchIntentRecord = {
          schema: "tre-supervisor/1", id: mintUlid(), ts: now(), episodeId,
          kind: "dispatch-intent", cycle, dispatchId,
          taskId, taskAttemptNumber, sessionId,
          model: typeof a.model === "string" ? a.model : "unknown",
        };
        log.append(intent);
        const open: IntentPhaseRecord = {
          schema: "tre-supervisor/1", id: mintUlid(), ts: now(), episodeId,
          kind: "intent-phase", cycle, dispatchId,
          providerAccountId: String(a.providerAccountId ?? "local-supervisor"),
          callId, attemptNumber: 1, phase: "intent-open", outcome: null,
          idempotencyKey: typeof a.idempotencyKey === "string" ? a.idempotencyKey : null,
          requestDigest: String(a.requestDigest ?? ""), recoveryClass: null,
          evidenceRef: String(a.evidenceRef ?? ""), retryOfCallId: null,
        };
        log.append(open);
        // mint-rule over the LIVE prefix (intent just landed)
        const prefix = readPrefix();
        const intents = prefix.filter((r) => r.kind === "dispatch-intent") as unknown as DispatchIntentRecord[];
        const starts: CallStartedFacts[] = prefix
          .filter((r) => r.kind === "intent-phase" && r.phase === "call-started")
          .map((r) => ({
            callId: String(r.callId), dispatchId: String(r.dispatchId),
            attemptNumber: typeof r.attemptNumber === "number" ? r.attemptNumber : -1,
            retryOfCallId: typeof r.retryOfCallId === "string" ? r.retryOfCallId : null,
          }));
        const settlements = prefix
          .filter((r) => r.kind === "intent-phase" && r.phase === "call-settled")
          .map((r) => ({
            callId: String(r.callId), dispatchId: String(r.dispatchId),
            attemptNumber: typeof r.attemptNumber === "number" ? r.attemptNumber : -1,
            outcome: r.outcome,
          }));
        observations.push({ taskId, attemptNumber: taskAttemptNumber, sessionId });
        const observationsSnap = snapArr(observations) as unknown as AttemptObservation[] | null;
        if (observationsSnap === null) return fail("observations unreadable (hostile)");
        const observations2 = observationsSnap;
        const started = mintCallStarted({
          ts: now(), episodeId, cycle, dispatchId,
          providerAccountId: String(a.providerAccountId ?? "local-supervisor"),
          callId, attemptNumber: 1, requestDigest: String(a.requestDigest ?? ""),
          idempotencyKey: typeof a.idempotencyKey === "string" ? a.idempotencyKey : null,
          evidenceRef: String(a.evidenceRef ?? ""), retryOfCallId: null,
          intents, observations: observations2, starts, settlements,
        });
        if (started === null) return fail("mint-rule refused (call-started not emitted; intent+open stand, interval OPEN)");
        log.append(started);
        return { ok: true };
      } catch (e) {
        return fail(`emission threw: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
    settleCall(args) {
      try {
        // Step 2 gate: `issued` requires provider-listing membership
        // when a listing source is wired (settlementGate option).
        if (settlementGate !== null && (args as { outcome?: unknown }).outcome === "issued") {
          const g = settlementGate(String((args as { callId?: unknown }).callId ?? ""));
          if (!g.ok) return fail(`settlement gate: ${g.detail}`);
        }
        const a = snapObj(args);
        if (a === null || typeof a.callId !== "string" || a.callId === "" ||
            (a.outcome !== "issued" && a.outcome !== "no-call" && a.outcome !== "proven-not-issued") ||
            typeof a.evidenceRef !== "string" || a.evidenceRef === "") {
          return fail("settlement args malformed");
        }
        const rec: IntentPhaseRecord = {
          schema: "tre-supervisor/1", id: mintUlid(), ts: now(), episodeId: "",
          kind: "intent-phase", cycle: 0, dispatchId: "", providerAccountId: "local-supervisor",
          callId: a.callId, attemptNumber: 1, phase: "call-settled",
          outcome: a.outcome, idempotencyKey: null, requestDigest: "",
          recoveryClass: null, evidenceRef: a.evidenceRef, retryOfCallId: null,
        };
        // episodeId/cycle/dispatch filled from the call's own records
        const prefix = readPrefix();
        const start = prefix.find((r) => r.kind === "intent-phase" && r.phase === "call-started" && r.callId === a.callId);
        if (start === undefined) return fail("settlement for unknown callId (no call-started in prefix)");
        rec.episodeId = String(start.episodeId ?? "");
        rec.cycle = typeof start.cycle === "number" ? start.cycle : 0;
        rec.dispatchId = String(start.dispatchId ?? "");
        rec.providerAccountId = String(start.providerAccountId ?? "local-supervisor");
        if (typeof start.attemptNumber === "number") rec.attemptNumber = start.attemptNumber;
        rec.idempotencyKey = typeof start.idempotencyKey === "string" ? start.idempotencyKey : null;
        rec.requestDigest = String(start.requestDigest ?? "");
        rec.retryOfCallId = typeof start.retryOfCallId === "string" ? start.retryOfCallId : null;
        log.append(rec);
        return { ok: true };
      } catch (e) {
        return fail(`settlement threw: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
  };
}
export type { CycleRecord };
