/**
 * G4b — call ledger + mint-rule classification (§14.13.3 mint-time
 * rule, §14.13.4a call ledger; plan G4b).
 *
 * `recoveryClass` is computed ONCE at `call-started` mint from two
 * durable prefix inputs — refused (no mint, no default) when either
 * is absent:
 *  1. attemptAtDispatch — dispatch-intent's taskAttemptNumber with
 *     the SESSION JOIN: intent sessionId must equal the established
 *     run-session of attempt identity (taskId, attemptNumber) per
 *     the attempt-observation fold (multi-observation: non-null
 *     values must AGREE; conflicting or none => refuse). Cross-
 *     attempt uniqueness is EPISODE-WIDE: any other attempt record
 *     carrying the same non-null sessionId refuses the mint.
 *     Duplicate dispatch-intent: full ownership tuple
 *     (taskId, taskAttemptNumber, sessionId) — any component
 *     differing conflicts; identical tuples are idempotent
 *     redelivery.
 *  2. rootSettledProvenNotIssued — exhaustive truth table over the
 *     retryOfCallId lineage root (head/unsettled/other-closed =>
 *     false; proven-not-issued => true; missing ancestor, cycle,
 *     conflicting identities, absent/out-of-enum outcome,
 *     record-once violation => REFUSE). Root settlements are
 *     validated against the FULL canonical identity of the root
 *     call-started (callId AND dispatchId AND attemptNumber) —
 *     a forged settlement refuses (cycle-27).
 *
 * Legacy replay (pre-v35 fieldless records): version-dispatched
 * R1/R2/R3 per contract — the legacy truth table (ordered,
 * exhaustive), session join NOT applied, conservative `initial`
 * default; legacy never raises spend-class-relayer.
 *
 * Replay verification: stored recoveryClass vs mint-time derivation
 * over the same prefix — disagreement is spend-class-relayer
 * territory (detected here as `relayed: true` facts for the fault
 * minter; while open, the disputed call takes NO ring-fence
 * exemption — G4c folds that).
 */
import { mintUlid } from "./ulid.js";
import {
  CALL_SETTLEMENT_CLOSED_SET,
  type CallSettlementOutcome, type DispatchIntentRecord,
  type IntentPhaseRecord, type RecoveryClass,
} from "./records.js";

/* ============================ snapshot discipline ============================ */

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
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) ? v : null);
export const isOutcome = (v: unknown): v is CallSettlementOutcome =>
  typeof v === "string" && (CALL_SETTLEMENT_CLOSED_SET as readonly string[]).includes(v);

/* ============================ attempt session fold ============================ */

export interface AttemptObservation {
  readonly taskId: string;
  readonly attemptNumber: number;
  readonly sessionId: string | null;
}

/** Established session for attempt identity (taskId, attemptNumber):
 *  fold every observation of the identity — non-null values must
 *  AGREE (cardinality 1 established; 0 = none; ≥2 distinct =
 *  conflicting ownership). Any other attempt record (ANY task)
 *  carrying the same non-null sessionId refuses (episode-wide
 *  uniqueness). */
export function establishAttemptSession(
  observationsIn: readonly AttemptObservation[],
  taskId: string, attemptNumber: number,
): { sessionId: string } | { refused: string } {
  const obs = snapArr(observationsIn);
  if (obs === null) return { refused: "observations unreadable (hostile)" };
  const mine = new Set<string>();
  let claimed: string | null = null;
  for (const o0 of obs) {
    const o = snapObj(o0);
    if (o === null) return { refused: "observation unreadable (hostile)" };
    const t = str(o.taskId); const n = num(o.attemptNumber);
    if (t === null || n === null) return { refused: "observation malformed" };
    const sid = o.sessionId === null || o.sessionId === undefined ? null : str(o.sessionId);
    if (sid !== null) mine.add(sid);
    if (t === taskId && n === attemptNumber && sid !== null) claimed = sid;
  }
  if (claimed === null) return { refused: "no established session for claimed attempt identity" };
  if (mine.size > 1) return { refused: "conflicting session observations for attempt identity" };
  // episode-wide uniqueness: any OTHER identity carrying this session
  for (const o0 of obs) {
    const o = snapObj(o0)!;
    const t = str(o.taskId); const n = num(o.attemptNumber);
    if (t === null || n === null) continue;
    const sid = o.sessionId === null || o.sessionId === undefined ? null : str(o.sessionId);
    if (sid === claimed && !(t === taskId && n === attemptNumber)) {
      return { refused: `session ${claimed} also claimed by attempt (${t}, ${n}) — ownership conflict` };
    }
  }
  return { sessionId: claimed };
}

/* ============================ dispatch-intent join ============================ */

export type IntentJoin =
  | { readonly ok: true; readonly intent: DispatchIntentRecord }
  | { readonly ok: false; readonly reason: string };

/** Resolve the dispatch-intent for a dispatchId: absent => refuse;
 *  duplicate intents compare the FULL ownership tuple (any differing
 *  component conflicts; identical tuples are idempotent redelivery). */
export function resolveDispatchIntent(
  intentsIn: readonly DispatchIntentRecord[],
  dispatchId: string,
): IntentJoin {
  const arr = snapArr(intentsIn);
  if (arr === null) return { ok: false, reason: "intents unreadable (hostile)" };
  const matches: DispatchIntentRecord[] = [];
  let tuple: string | null = null;
  for (const i0 of arr) {
    const o = snapObj(i0);
    if (o === null || o.dispatchId !== dispatchId) continue;
    const rec: DispatchIntentRecord = {
      schema: "tre-supervisor/1", id: String(o.id ?? ""), ts: num(o.ts) ?? 0,
      episodeId: String(o.episodeId ?? ""), kind: "dispatch-intent",
      cycle: num(o.cycle) ?? -1, dispatchId,
      taskId: String(o.taskId ?? ""), taskAttemptNumber: num(o.taskAttemptNumber) ?? -1,
      sessionId: String(o.sessionId ?? ""), model: String(o.model ?? ""),
    };
    const t = JSON.stringify([rec.taskId, rec.taskAttemptNumber, rec.sessionId]);
    if (tuple === null) tuple = t;
    else if (tuple !== t) return { ok: false, reason: `conflicting dispatch-intent ownership for ${dispatchId}` };
    matches.push(rec);
  }
  if (matches.length === 0) return { ok: false, reason: `dispatch-intent absent for ${dispatchId}` };
  return { ok: true, intent: matches[0]! };
}

/* ============================ root truth table ============================ */

export interface CallStartedFacts {
  readonly callId: string;
  readonly dispatchId: string;
  readonly attemptNumber: number;
  readonly retryOfCallId: string | null;
}

export type RootVerdict =
  | { readonly rootSettledProvenNotIssued: boolean }
  | { readonly refused: string };

/** Exhaustive lineage-root truth table (§14.13.3). Walk retryOfCallId
 *  to the root (visited-set cycle detection); validate EVERY root
 *  settlement against the root call-started's FULL canonical
 *  identity (callId AND dispatchId AND attemptNumber). */
export function rootProvenNotIssued(
  startsIn: readonly CallStartedFacts[],
  settlementsIn: readonly { readonly callId: string; readonly dispatchId: string; readonly attemptNumber: number; readonly outcome: unknown }[],
  call: CallStartedFacts,
): RootVerdict {
  const starts = snapArr(startsIn);
  const settlements = snapArr(settlementsIn);
  if (starts === null || settlements === null) return { refused: "lineage unreadable (hostile)" };
  if (call.retryOfCallId === null) return { rootSettledProvenNotIssued: false };
  const byCall = new Map<string, CallStartedFacts>();
  for (const s0 of starts) {
    const o = snapObj(s0);
    if (o === null || typeof o.callId !== "string") return { refused: "call-started fact unreadable" };
    byCall.set(o.callId, {
      callId: o.callId,
      dispatchId: typeof o.dispatchId === "string" ? o.dispatchId : "",
      attemptNumber: num(o.attemptNumber) ?? -1,
      retryOfCallId: typeof o.retryOfCallId === "string" ? o.retryOfCallId : null,
    });
  }
  const visited = new Set<string>([call.callId]);
  let cursor: string | null = call.retryOfCallId;
  let root: CallStartedFacts | null = null;
  while (cursor !== null) {
    if (visited.has(cursor)) return { refused: `retry lineage cycle at ${cursor}` };
    visited.add(cursor);
    const next = byCall.get(cursor);
    if (next === undefined) return { refused: `missing lineage ancestor ${cursor}` };
    root = next;
    cursor = next.retryOfCallId;
  }
  if (root === null) return { rootSettledProvenNotIssued: false };
  // settlements of the root: validate full identity; record-once
  const rootSettlements: { outcome: unknown }[] = [];
  for (const s0 of settlements) {
    const o = snapObj(s0);
    if (o === null || o.callId !== root.callId) continue;
    if (o.dispatchId !== root.dispatchId || o.attemptNumber !== root.attemptNumber) {
      return { refused: `root settlement identity mismatch for ${root.callId} (forged settlement)` };
    }
    rootSettlements.push({ outcome: o.outcome });
  }
  if (rootSettlements.length === 0) return { rootSettledProvenNotIssued: false };
  if (rootSettlements.length > 1) {
    const outcomes = new Set(rootSettlements.map((s) => String(s.outcome)));
    if (outcomes.size > 1) return { refused: `root ${root.callId} settled twice with differing outcomes` };
    return { refused: `root ${root.callId} settlement record-once violation (second record id)` };
  }
  const outcome = rootSettlements[0]!.outcome;
  if (!isOutcome(outcome)) return { refused: `root ${root.callId} settlement outcome absent/out-of-enum` };
  return { rootSettledProvenNotIssued: outcome === "proven-not-issued" };
}

/* ============================ mint rule ============================ */

export type MintVerdict =
  | { readonly recoveryClass: RecoveryClass }
  | { readonly refused: string };

/** Mint-time classification (§14.13.3): "recovery" iff
 *  attemptAtDispatch ≥ 2 OR rootSettledProvenNotIssued. Both inputs
 *  validated together; any failure refuses (never a class default). */
export function mintRecoveryClass(args: {
  readonly intents: readonly DispatchIntentRecord[];
  readonly observations: readonly AttemptObservation[];
  readonly starts: readonly CallStartedFacts[];
  readonly settlements: readonly { readonly callId: string; readonly dispatchId: string; readonly attemptNumber: number; readonly outcome: unknown }[];
  readonly call: CallStartedFacts;
}): MintVerdict {
  const join = resolveDispatchIntent(args.intents, args.call.dispatchId);
  if (!join.ok) return { refused: join.reason };
  const intent = join.intent;
  if (intent.taskAttemptNumber < 1) return { refused: "dispatch-intent taskAttemptNumber invalid" };
  const est = establishAttemptSession(args.observations, intent.taskId, intent.taskAttemptNumber);
  if ("refused" in est) return { refused: est.refused };
  if (est.sessionId !== intent.sessionId) return { refused: "session join mismatch (intent session != established attempt session)" };
  const root = rootProvenNotIssued(args.starts, args.settlements, args.call);
  if ("refused" in root) return { refused: root.refused };
  return { recoveryClass: intent.taskAttemptNumber >= 2 || root.rootSettledProvenNotIssued ? "recovery" : "initial" };
}

/** Legacy classification (§14.13.3 legacy truth table, ordered):
 *  attempt≥2 => recovery (lineage NOT consulted); head => initial;
 *  complete chain => root outcome decides (absent/out-of-enum
 *  outcome => initial, conservative); incomplete/ambiguous/cyclic
 *  => initial. Session join NOT applied. */
export function legacyRecoveryClass(args: {
  readonly intents: readonly DispatchIntentRecord[];
  readonly starts: readonly CallStartedFacts[];
  readonly settlements: readonly { readonly callId: string; readonly dispatchId: string; readonly attemptNumber: number; readonly outcome: unknown }[];
  readonly call: CallStartedFacts;
}): RecoveryClass {
  const join = resolveDispatchIntent(args.intents, args.call.dispatchId);
  const attempt = join.ok ? join.intent.taskAttemptNumber : null;
  if (attempt !== null && attempt >= 2) return "recovery";
  if (args.call.retryOfCallId === null) return "initial";
  const root = rootProvenNotIssued(args.starts, args.settlements, args.call);
  if ("refused" in root) return "initial";
  return root.rootSettledProvenNotIssued ? "recovery" : "initial";
}

/** Replay verification: stored class vs mint-time derivation over
 *  the same prefix. Disagreement is spend-class-relayer territory
 *  (caller mints the fault; while open the call takes NO ring-fence
 *  exemption — G4c folds that). Legacy (fieldless) records never
 *  relay (no stored value to contradict). */
export function verifyStoredClass(args: {
  readonly stored: RecoveryClass | null;
  readonly derived: MintVerdict;
}): { relayed: boolean } {
  if (args.stored === null) return { relayed: false };
  if ("refused" in args.derived) return { relayed: true };
  return { relayed: args.stored !== args.derived.recoveryClass };
}

/* ============================ mint call-started ============================ */

export interface MintCallStartedArgs {
  readonly id?: string; readonly ts: number; readonly episodeId: string;
  readonly cycle: number; readonly dispatchId: string; readonly providerAccountId: string;
  readonly callId: string; readonly attemptNumber: number;
  readonly requestDigest: string; readonly idempotencyKey: string | null;
  readonly evidenceRef: string; readonly retryOfCallId: string | null;
  readonly intents: readonly DispatchIntentRecord[];
  readonly observations: readonly AttemptObservation[];
  readonly starts: readonly CallStartedFacts[];
  readonly settlements: readonly { readonly callId: string; readonly dispatchId: string; readonly attemptNumber: number; readonly outcome: unknown }[];
}

/** Mint the call-started phase record with its derived recoveryClass
 *  (null refused — the mint rule's refusals are total). */
export function mintCallStarted(args: MintCallStartedArgs): IntentPhaseRecord | null {
  const call: CallStartedFacts = {
    callId: args.callId, dispatchId: args.dispatchId,
    attemptNumber: args.attemptNumber, retryOfCallId: args.retryOfCallId,
  };
  const verdict = mintRecoveryClass({ intents: args.intents, observations: args.observations, starts: args.starts, settlements: args.settlements, call });
  if ("refused" in verdict) return null;
  return {
    schema: "tre-supervisor/1", id: args.id ?? mintUlid(), ts: args.ts, episodeId: args.episodeId,
    kind: "intent-phase", cycle: args.cycle, dispatchId: args.dispatchId,
    providerAccountId: args.providerAccountId, callId: args.callId,
    attemptNumber: args.attemptNumber, phase: "call-started", outcome: null,
    idempotencyKey: args.idempotencyKey, requestDigest: args.requestDigest,
    recoveryClass: verdict.recoveryClass, evidenceRef: args.evidenceRef,
    retryOfCallId: args.retryOfCallId,
  };
}
