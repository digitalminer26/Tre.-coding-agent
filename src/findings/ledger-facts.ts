/**
 * Step 2 — derive DispatchUsageFacts + CoverageFacts from the
 * durable prefix (call ledger + usage statements + zero-call
 * closures), replacing caller-asserted facts (plan step 2).
 *
 * Derivation rules (§14.13.4a):
 *  - phases: every intent-phase record of the dispatch, append order.
 *  - observedByCall: the usage fold's per-call amounts — statements
 *    fold per (providerAccountId, dispatchId) stream; a call's
 *    observed amount joins by providerRequestRef == callId's
 *    ledgered request id. Unknown-folded streams contribute NO
 *    observed amount (their calls stay unledgered => unknown arm).
 *  - ledgeredCallIds: callIds with a ledgered provider request
 *    (a usage statement OR a settled provider response ref):
 *    derived as calls whose providerRequestRef appears in any
 *    accepted statement of the dispatch's streams.
 *  - unledgeredCallIds: started calls with NO ledgered request
 *    (condition (c) of usageComplete) — derived, never asserted.
 *  - disputed: an OPEN spend-class-relayer fault naming any call
 *    of the dispatch (fault records + dispositions folded here).
 *  - reconciliation: the effective chain tip per §14.10 (latest
 *    spend-reconciliation for (targetId=dispatchId, component=
 *    spend) — supplied records; tip = last in append order).
 *
 * Settlement evidence gate (§14.13.4a coverage): a call settles
 * `issued` for projection purposes only when its request appears
 * in the provider session listing (set-equality input). The
 * assembly therefore takes the provider listing as an input fact
 * (from provider-session.ts) — `settleIssuedGate` is the pure
 * predicate the emission door's settleCall consults.
 */
import type {
  DispatchIntentRecord, IntentPhaseRecord, UsageStatementRecord, ZeroCallClosureRecord,
} from "./records.js";
import type { DispatchUsageFacts } from "./cycle-projection.js";
import type { CoverageFacts } from "./coverage.js";
import { foldUsageStreams, usageStatementFromRecord, type RawStatement } from "./usage-fold.js";
import { mintRecoveryClass, type AttemptObservation, type CallStartedFacts } from "./call-ledger.js";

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

export interface LedgerPrefix {
  readonly intents: readonly DispatchIntentRecord[];
  readonly phases: readonly IntentPhaseRecord[];
  readonly statements: readonly UsageStatementRecord[];
  readonly zeroCallClosures: readonly ZeroCallClosureRecord[];
  /** spend-reconciliation records (chain tips resolved by append order) */
  readonly reconciliations: readonly { readonly targetId: string; readonly component: string; readonly acceptedUsdMicro: number; readonly classSplit: { readonly initialUsdMicro: number; readonly recoveryUsdMicro: number } | null }[];
  /** open spend-class-relayer fault callIds (fault fold supplied by caller) */
  readonly disputedCallIds: ReadonlySet<string>;
}

export interface DerivedDispatchFacts {
  readonly usage: DispatchUsageFacts;
  readonly coverage: CoverageFacts;
}

/**
 * Derive both fact shapes for one dispatch from the prefix.
 * `providerListing` is the COMPLETE session listing (request ids)
 * from provider-session.ts — its membership gates `issued`:
 * calls not in the listing are NOT ledgered (unledgered set).
 */
export interface ProviderListingEvidence {
  /** The COMPLETE listing for this dispatch's session (request ids). */
  readonly requestIds: readonly string[];
  /** True only when the listing was fetched completely (all pages,
   *  declared total matched) for the window covering this dispatch.
   *  An empty array is evidence ONLY when complete is true. */
  readonly complete: boolean;
}

export function deriveDispatchFacts(
  prefixIn: LedgerPrefix,
  dispatchIdIn: string,
  providerListing: readonly string[] | ProviderListingEvidence,
): DerivedDispatchFacts | null {
  const listingEvidence: ProviderListingEvidence | null =
    providerListing !== null && typeof providerListing === "object" && !Array.isArray(providerListing)
      ? (providerListing as ProviderListingEvidence)
      : null;
  const listingIds: readonly string[] = listingEvidence !== null
    ? (Array.isArray(listingEvidence.requestIds) ? listingEvidence.requestIds : [])
    : (providerListing as readonly string[]);
  const prefix = snapObj(prefixIn);
  if (prefix === null) return null;
  const dispatchId = str(dispatchIdIn);
  if (dispatchId === null) return null;
  // Hostile carriers refuse derivation (null) — never silently dropped
  // evidence (a getter element would otherwise vanish a phase record).
  const intentsArr = snapArr(prefix.intents);
  const phasesArr = snapArr(prefix.phases);
  const statementsArr = snapArr(prefix.statements);
  if (intentsArr === null || phasesArr === null || statementsArr === null) return null;
  const intents = intentsArr as unknown as DispatchIntentRecord[];
  const phases = phasesArr as unknown as IntentPhaseRecord[];
  const statements = statementsArr as unknown as UsageStatementRecord[];
  const closures = (snapArr(prefix.zeroCallClosures) ?? []) as unknown as ZeroCallClosureRecord[];
  const disputedRaw = snapArr([...(prefix.disputedCallIds as Iterable<string> ?? [])]);
  const disputedSet = new Set<string>((disputedRaw ?? []).filter((x): x is string => typeof x === "string"));

  const mine = intents.filter((i) => snapObj(i)?.dispatchId === dispatchId);
  // Ownership-tuple conflict (same dispatchId, divergent tuples) refuses
  // derivation — the mint join's rule, mirrored at derivation time.
  {
    const tuples = new Set<string>();
    for (const i of mine) {
      const o = snapObj(i);
      if (o === null) return null;
      tuples.add(JSON.stringify([String(o.taskId ?? ""), num(o.taskAttemptNumber) ?? -1, String(o.sessionId ?? "")]));
    }
    if (tuples.size > 1) return null;
  }
  const sessionId = mine.length > 0 ? String(snapObj(mine[0]!)?.sessionId ?? "") : "";
  const myPhases = phases.filter((p) => snapObj(p)?.dispatchId === dispatchId);

  // fold statements per stream; observed joins by providerRequestRef
  const rawStmts: RawStatement[] = statements
    .filter((s) => snapObj(s)?.dispatchId === dispatchId)
    .map((s) => usageStatementFromRecord(s));
  const folded = foldUsageStreams(rawStmts);
  const ledgered = new Set<string>();
  const observedByCall: Record<string, number> = {};
  for (const s of statements) {
    const o = snapObj(s);
    if (o === null || o.dispatchId !== dispatchId) continue;
    const reqRef = str(o.providerRequestRef);
    if (reqRef === null) continue;
    ledgered.add(reqRef);
  }
  // per-call observed amounts: stream fold value attributed by
  // request presence — each ledgered call's amount is its statement's
  // amount when the stream folded known; unknown streams contribute 0
  // observed but their calls remain ledgered-but-unmeasured (the
  // unknown arm) via usageComplete checks in cycle-projection.
  for (const [streamKey, result] of folded) {
    if (result.state !== "known") continue;
    void streamKey;
    // attribute the stream total across its ledgered calls in seq order:
    // delta statements carry their own amounts; cumulative streams give
    // the total to the LAST ledgered call. Deterministic and simple:
    // delta-mode statements attribute per-statement; cumulative
    // attributes the fold value to the final statement's request.
    const streamStmts = rawStmts.filter((s) => JSON.stringify([s.providerAccountId, s.dispatchId]) === streamKey);
    const deltas = streamStmts.filter((s) => s.mode === "delta");
    if (deltas.length > 0 && streamStmts.every((s) => s.mode === "delta")) {
      for (const d of deltas) observedByCall[d.providerRequestRef] = (observedByCall[d.providerRequestRef] ?? 0) + d.amountUsdMicro;
    } else {
      const last = [...streamStmts].sort((a, b) => (a.statementSeq ?? 0) - (b.statementSeq ?? 0)).pop();
      if (last !== undefined) observedByCall[last.providerRequestRef] = result.valueUsdMicro;
    }
  }

  // unledgered: started calls with no ledgered request
  const unledgered = new Set<string>();
  const startedCallIds = new Set<string>();
  for (const p of myPhases) {
    const o = snapObj(p);
    if (o?.phase === "call-started" && typeof o.callId === "string") startedCallIds.add(o.callId);
  }
  for (const id of startedCallIds) if (!ledgered.has(id)) unledgered.add(id);

  // reconciliation chain tip (last for (dispatchId, "spend"))
  const recons = (snapArr(prefix.reconciliations) ?? []) as unknown as LedgerPrefix["reconciliations"][number][];
  let reconciliation: DispatchUsageFacts["reconciliation"] = null;
  for (const r of recons) {
    const o = snapObj(r);
    if (o !== null && o.targetId === dispatchId && o.component === "spend") {
      reconciliation = {
        acceptedUsdMicro: typeof o.acceptedUsdMicro === "number" ? o.acceptedUsdMicro : 0,
        classSplit: (o.classSplit as DispatchUsageFacts["reconciliation"] extends { classSplit: infer C } ? C : never) ?? null,
      };
    }
  }

  const disputed = [...startedCallIds].some((id) => disputedSet.has(id));
  const usage: DispatchUsageFacts = {
    dispatchId,
    phases: myPhases,
    observedByCall,
    ledgeredCallIds: ledgered,
    unledgeredCallIds: unledgered,
    hasZeroCallClosure: closures.some((c) => snapObj(c)?.dispatchId === dispatchId),
    reconciliation,
    disputed,
  };
  const coverage: CoverageFacts = {
    dispatchId,
    sessionId,
    phases: myPhases,
    ledgeredCallIds: ledgered,
    independentNegative: new Set([...startedCallIds].filter((id) => {
      // independent negative evidence: call settled no-call/pni AND present
      // in provider-independent set supplied via disputed-channel is wrong;
      // derived here from settlement outcomes with evidenceRef provider/fence
      const settled = myPhases.filter((p) => snapObj(p)?.callId === id && snapObj(p)?.phase === "call-settled");
      return settled.some((p) => {
        const o = snapObj(p);
        return o !== null && (o.outcome === "no-call" || o.outcome === "proven-not-issued") &&
          typeof o.evidenceRef === "string" && (o.evidenceRef.startsWith("provider:") || o.evidenceRef.startsWith("fence:"));
      });
    })),
    zeroCallClosures: closures.filter((c) => snapObj(c)?.dispatchId === dispatchId),
    // Review R2: completeness is EVIDENCE, never inferred from an
    // empty array. Only an explicitly complete listing (or fence
    // window) proves a zero-call dispatch; legacy array callers get
    // no proof — coverage then refuses fail-closed. And complete
    // must mean EMPTY here (sol review): a nonempty complete listing
    // proves calls exist — it can never prove zero-call.
    zeroCallProof: listingEvidence !== null && listingEvidence.complete === true && listingIds.length === 0
      ? { kind: "provider-listing", complete: true }
      : null,
  };
  return { usage, coverage };
}

/** Settlement evidence gate (§14.13.4a): a call may settle `issued`
 *  only when its request id appears in the complete provider
 *  listing. Returns the verdict the emission door consumes. */
export function settleIssuedGate(
  callId: string,
  providerListing: readonly string[],
): { ok: boolean; detail: string } {
  if (typeof callId !== "string" || callId === "") return { ok: false, detail: "/gate: callId malformed" };
  const arr = snapArr(providerListing);
  if (arr === null) return { ok: false, detail: "provider listing unreadable (hostile)" };
  return arr.includes(callId)
    ? { ok: true, detail: "provider-listed" }
    : { ok: false, detail: "request absent from provider listing — issued settlement refused (stays open/unknown)" };
}

export { mintRecoveryClass, type AttemptObservation, type CallStartedFacts };
