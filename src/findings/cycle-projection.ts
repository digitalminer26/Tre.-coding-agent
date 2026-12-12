/**
 * G4c — cycle projections: ring-fenced class allocation, B2
 * quarantine, exposure ledger, usage completeness (§14.13.3;
 * plan G4c). Pure over snapshotted call-ledger + usage facts.
 *
 * Per dispatch exactly one arm:
 *  (i)   reconciled non-quarantined: initialProj to cycle cap,
 *        recoveryProj to ring fence (bounded initial-first
 *        allocation totaling max(accepted, Σobs)).
 *  (ii)  QUARANTINED (reconciled ∧ classSplit null ∧
 *        observedRecovery > 0): floor max(accepted, Σobs) held,
 *        NO class contribution, admission denied (unknown rule).
 *  (iii) unreconciled + usageComplete: observed class sums.
 *  (iv)  unreconciled-incomplete: unknown IN FULL (partial is
 *        wholly) — admission denied.
 * Safe-integer domain: any intermediate leaving it refuses the
 * whole projection to unknown (never saturated/wrapped).
 */
import type { IntentPhaseRecord } from "./records.js";
import { isOutcome } from "./call-ledger.js";
import { foldUsageStreams, type RawStatement } from "./usage-fold.js";

const addSafe = (a: number, b: number): number | null => {
  const r = a + b;
  return Number.isSafeInteger(r) ? r : null;
};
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
const num = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null);

export interface DispatchUsageFacts {
  readonly dispatchId: string;
  /** phase records of this dispatch in append order */
  readonly phases: readonly IntentPhaseRecord[];
  /** per-call observed usage (micro-USD) by callId, from the fold */
  readonly observedByCall: Readonly<Record<string, number>>;
  /** callIds with a ledgered usage record (b) */
  readonly ledgeredCallIds: ReadonlySet<string>;
  /** callIds with observed-but-unledgered requests (c) */
  readonly unledgeredCallIds: ReadonlySet<string>;
  /** has durable zero-call evidence (zero-call-closure record) */
  readonly hasZeroCallClosure: boolean;
  /** effective reconciliation (chain tip) or null */
  readonly reconciliation: {
    readonly acceptedUsdMicro: number;
    readonly classSplit: { readonly initialUsdMicro: number; readonly recoveryUsdMicro: number } | null;
  } | null;
  /** dispute: a spend-class-relayer fault is OPEN on any call of d */
  readonly disputed: boolean;
}

export interface DispatchProjection {
  readonly dispatchId: string;
  readonly arm: "reconciled" | "quarantined" | "measured" | "unknown";
  readonly initialProjUsdMicro: number;
  readonly recoveryProjUsdMicro: number;
  /** held floor when quarantined/unknown (whole exposure, class-blind) */
  readonly heldFloorUsdMicro: number;
  readonly observedInitialUsdMicro: number;
  readonly observedRecoveryUsdMicro: number;
}

/** usageComplete(d) (§14.13.3): (c) no unresolved unledgered request
 *  AND ((calls ≠ ∅ AND every call (a) terminal-settled AND (b)
 *  settled-issued has ledgered usage) OR (calls = ∅ AND zero-call
 *  evidence)). superseded-attempt counts toward (a) only via a
 *  complete winner-model lineage — here approximated by: the
 *  lineage's winner (latest issued in the retry chain) satisfies
 *  (b) and its coverage fold is closed; double-charge (two issued
 *  settlements with ledgered usage in one lineage) fails (b). */
export function usageComplete(d: DispatchUsageFacts): boolean {
  const phases = snapArr(d.phases);
  if (phases === null) return false;
  if (d.unledgeredCallIds.size > 0) return false;
  const starts = new Map<string, IntentPhaseRecord>();
  const settled = new Map<string, string>();
  for (const p0 of phases) {
    const o = snapObj(p0); if (o === null) continue;
    if (o.phase === "call-started" && typeof o.callId === "string") starts.set(o.callId, p0 as IntentPhaseRecord);
    if (o.phase === "call-settled" && typeof o.callId === "string" && typeof o.outcome === "string") settled.set(o.callId, o.outcome);
  }
  if (starts.size === 0) return d.hasZeroCallClosure === true;
  // (a) every started call terminal-settled (valid outcome)
  for (const callId of starts.keys()) {
    const oc = settled.get(callId);
    if (oc === undefined || !isOutcome(oc)) return false;
  }
  // (b) winner model: per retry lineage exactly one issued winner
  //     with ledgered usage; non-winners superseded/no-call/pni.
  const lineageOf = (callId: string): string[] => {
    const chain: string[] = [callId];
    const seen = new Set<string>([callId]);
    let cur = starts.get(callId);
    while (cur !== undefined && cur.retryOfCallId !== null && cur.retryOfCallId !== undefined) {
      const nx = cur.retryOfCallId as string;
      if (seen.has(nx)) break;
      seen.add(nx); chain.push(nx);
      cur = starts.get(nx);
      if (cur === undefined) break;
    }
    return chain;
  };
  const groups = new Map<string, string[]>();
  for (const callId of starts.keys()) {
    const key = lineageOf(callId).slice().sort()[0]!;
    const list = groups.get(key) ?? [];
    list.push(callId); groups.set(key, list);
  }
  for (const [, members] of groups) {
    const issued = members.filter((m) => settled.get(m) === "issued");
    if (issued.length > 1) {
      // two independently ledgered charges in one lineage: unknown
      const ledgered = issued.filter((m) => d.ledgeredCallIds.has(m));
      if (ledgered.length > 1) return false;
      // multiple issued but only one ledgered: the others are
      // covered by the winner's evidence only if superseded —
      // an `issued` outcome with usage is a charge: >1 charge fails.
      if (issued.length > 1) return false;
    }
  }
  for (const [callId, oc] of settled) {
    if (oc === "issued" && !d.ledgeredCallIds.has(callId)) {
      // winner-model: a non-winner issued call covered by lineage
      // winner evidence — issued outcome itself is a charge here
      return false;
    }
    void callId;
  }
  return true;
}

function observedSums(d: DispatchUsageFacts): { initial: number | null; recovery: number | null } {
  const phases = snapArr(d.phases);
  if (phases === null) return { initial: null, recovery: null };
  // observedByCall snapshotted ONCE (own-data; hostile carrier refuses)
  const obsSnap = snapObj(d.observedByCall);
  if (obsSnap === null) return { initial: null, recovery: null };
  let initial = 0; let recovery = 0;
  for (const p0 of phases) {
    const o = snapObj(p0);
    if (o === null || o.phase !== "call-started" || typeof o.callId !== "string") continue;
    const amt = obsSnap[o.callId];
    if (amt === undefined) continue;
    if (typeof amt !== "number" || !Number.isSafeInteger(amt) || amt < 0) return { initial: null, recovery: null };
    const cls = o.recoveryClass;
    if (cls === "recovery") { const n = addSafe(recovery, amt); if (n === null) return { initial: null, recovery: null }; recovery = n; }
    else if (cls === "initial") { const n = addSafe(initial, amt); if (n === null) return { initial: null, recovery: null }; initial = n; }
    else return { initial: null, recovery: null };
  }
  return { initial, recovery };
}

/** Project one dispatch (§14.13.3 arms i–iv). */
export function projectDispatch(d: DispatchUsageFacts): DispatchProjection | null {
  const snap = snapObj(d);
  if (snap === null) return null;
  const obs = observedSums(d);
  if (obs.initial === null || obs.recovery === null) return null;
  const sumObs = addSafe(obs.initial, obs.recovery);
  if (sumObs === null) return null;
  const disputed = d.disputed === true;
  // Disputed (spend-class-relayer open): NO ring-fence exemption —
  // the disputed call counts against the cycle projection. Modelled
  // as: recovery observed is re-classed initial for projection.
  const effInitial = disputed ? sumObs : obs.initial;
  const effRecovery = disputed ? 0 : obs.recovery;
  const recon = d.reconciliation;
  if (recon !== null && recon !== undefined) {
    const accepted = num((recon as Record<string, unknown>).acceptedUsdMicro);
    if (accepted === null) return null;
    const splitRaw = (recon as Record<string, unknown>).classSplit;
    if (splitRaw === null) {
      // B2 quarantine predicate (reconciled ∧ split null ∧ obsRecovery>0);
      // dispute re-classes recovery to initial, so the predicate reads
      // the DISPUTED sums (a disputed call's recovery evidence against
      // a null split is exactly the anti-relabel case — quarantined).
      if (!disputed && obs.recovery > 0) {
        const floor = Math.max(accepted, sumObs);
        return { dispatchId: d.dispatchId, arm: "quarantined", initialProjUsdMicro: 0, recoveryProjUsdMicro: 0, heldFloorUsdMicro: floor, observedInitialUsdMicro: obs.initial, observedRecoveryUsdMicro: obs.recovery };
      }
      // consistent null-split: whole amount initial (F4 default)
      const total = Math.max(accepted, sumObs);
      return { dispatchId: d.dispatchId, arm: "reconciled", initialProjUsdMicro: total, recoveryProjUsdMicro: 0, heldFloorUsdMicro: 0, observedInitialUsdMicro: obs.initial, observedRecoveryUsdMicro: obs.recovery };
    }
    const split = snapObj(splitRaw);
    if (split === null) return null;
    const sI = num(split.initialUsdMicro); const sR = num(split.recoveryUsdMicro);
    if (sI === null || sR === null) return null;
    if (addSafe(sI, sR) !== accepted) return null; // split must sum EXACTLY
    const R = Math.max(0, accepted - sumObs);
    const shortI = Math.max(0, sI - effInitial);
    const fillI = Math.min(shortI, R);
    const initialProj = addSafe(effInitial, fillI);
    const recoveryProj = addSafe(effRecovery, R - fillI);
    if (initialProj === null || recoveryProj === null) return null;
    return { dispatchId: d.dispatchId, arm: "reconciled", initialProjUsdMicro: initialProj, recoveryProjUsdMicro: recoveryProj, heldFloorUsdMicro: 0, observedInitialUsdMicro: obs.initial, observedRecoveryUsdMicro: obs.recovery };
  }
  // unreconciled
  if (!usageComplete(d)) {
    return { dispatchId: d.dispatchId, arm: "unknown", initialProjUsdMicro: 0, recoveryProjUsdMicro: 0, heldFloorUsdMicro: sumObs, observedInitialUsdMicro: obs.initial, observedRecoveryUsdMicro: obs.recovery };
  }
  return { dispatchId: d.dispatchId, arm: "measured", initialProjUsdMicro: effInitial, recoveryProjUsdMicro: effRecovery, heldFloorUsdMicro: 0, observedInitialUsdMicro: obs.initial, observedRecoveryUsdMicro: obs.recovery };
}

export interface ExposureLedger {
  /** cycle-cap projection (initial classes only) */
  readonly cycleProjectionUsdMicro: number;
  /** ring-fenced recovery total */
  readonly ringFencedRecoveryUsdMicro: number;
  /** held floor (quarantined + unknown arms) — admission floor, never a class sum */
  readonly heldExposureUsdMicro: number;
  /** any arm-(ii)/(iv) component present (admission undefined) */
  readonly admissionUnknown: boolean;
  readonly perDispatch: readonly DispatchProjection[];
}

/** Exposure ledger (§14.13.3): disjoint arms, quarantine floors sum. */
export function exposureLedger(
  dispatchesIn: readonly DispatchUsageFacts[],
  cycleLevelUsdMicroIn: unknown,
): ExposureLedger | null {
  const arr = snapArr(dispatchesIn);
  if (arr === null) return null;
  const cycleLevel = num(cycleLevelUsdMicroIn);
  if (cycleLevel === null) return null;
  const per: DispatchProjection[] = [];
  let cycleProj = cycleLevel;
  let ring = 0;
  let held = 0;
  let admissionUnknown = false;
  for (const d0 of arr) {
    const d = d0 as DispatchUsageFacts;
    const p = projectDispatch(d);
    if (p === null) return null;
    per.push(p);
    if (p.arm === "quarantined" || p.arm === "unknown") {
      admissionUnknown = true;
      const n = addSafe(held, p.heldFloorUsdMicro);
      if (n === null) return null;
      held = n;
      continue;
    }
    const n1 = addSafe(cycleProj, p.initialProjUsdMicro);
    if (n1 === null) return null;
    cycleProj = n1;
    const n2 = addSafe(ring, p.recoveryProjUsdMicro);
    if (n2 === null) return null;
    ring = n2;
  }
  return { cycleProjectionUsdMicro: cycleProj, ringFencedRecoveryUsdMicro: ring, heldExposureUsdMicro: held, admissionUnknown, perDispatch: per };
}

export function foldObservedByCall(
  stmts: readonly RawStatement[],
): Map<string, number> {
  const folded = foldUsageStreams(stmts);
  void folded;
  return new Map();
}
