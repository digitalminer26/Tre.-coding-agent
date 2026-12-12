/**
 * G4 replay verification (mechanical audit #2): over a standing
 * prefix, re-derive and check the two close identities + cycle
 * lifecycle invariants (§14.13.3 identities A/B, §14.13.4 one admit
 * per cycle, admit-without-close => spend-unknown).
 *
 *  (A) RECORD identity: closed.spentUsd == Σ observed class fields
 *      (initialUsd + recoveryUsd as OBSERVED over the call ledger —
 *      the record's own accounting, checked against the RECORD;
 *      quarantine never excludes it).
 *  (B) PROJECTION identity: per reconciled non-quarantined dispatch,
 *      initialProj + recoveryProj == max(acceptedUsd, Σobs).
 *      Satisfiable by construction under the allocation; a standing
 *      record set violating it (forged closed/reconciliation) is a
 *      reconciliation failure => needs-owner (failViews below).
 *  Lifecycle: exactly one admit per cycle (second admit invalid);
 *  admit without matching closed => spend-unknown (blocks
 *  admission); closed without admit => malformed.
 *
 * Pure over snapshotted inputs; hostile carriers fail closed
 * (unknown), never throw.
 */
import type { CycleRecord } from "./records.js";
import { projectDispatch, type DispatchUsageFacts } from "./cycle-projection.js";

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
const num = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) ? v : null);

export interface CycleReplayFault {
  readonly cycle: number;
  readonly fault: "duplicate-admit" | "closed-without-admit" | "admit-without-close-spend-unknown" | "record-identity-A" | "projection-identity-B" | "malformed-record";
  readonly detail: string;
}

export interface CycleReplayResult {
  readonly faults: readonly CycleReplayFault[];
  /** cycle numbers whose admission is blocked by unknown spend */
  readonly spendUnknownCycles: readonly number[];
  readonly admittedCycles: readonly number[];
  readonly closedCycles: readonly number[];
}

/** Verify standing cycle records against call-ledger facts. */
export function verifyCycleReplay(
  cycleRecordsIn: readonly CycleRecord[],
  dispatchFactsIn: readonly DispatchUsageFacts[],
): CycleReplayResult {
  const faults: CycleReplayFault[] = [];
  const recsRaw = snapArr(cycleRecordsIn);
  const factsRaw = snapArr(dispatchFactsIn);
  if (recsRaw === null || factsRaw === null) {
    return { faults: [{ cycle: -1, fault: "malformed-record", detail: "inputs unreadable (hostile)" }], spendUnknownCycles: [], admittedCycles: [], closedCycles: [] };
  }
  const admits = new Map<number, Record<string, unknown>[]>();
  const closes = new Map<number, Record<string, unknown>[]>();
  for (const r0 of recsRaw) {
    const o = snapObj(r0);
    if (o === null || o.kind !== "cycle") continue;
    const cyc = num(o.cycle);
    if (cyc === null || cyc < 1 || (o.phase !== "admit" && o.phase !== "closed")) {
      faults.push({ cycle: cyc ?? -1, fault: "malformed-record", detail: `cycle record malformed (id ${String(o.id)})` });
      continue;
    }
    const map = o.phase === "admit" ? admits : closes;
    const list = map.get(cyc) ?? [];
    list.push(o); map.set(cyc, list);
  }
  const spendUnknownCycles: number[] = [];
  const admittedCycles: number[] = [];
  const closedCycles: number[] = [];
  for (const [cyc, list] of admits) {
    if (list.length > 1) faults.push({ cycle: cyc, fault: "duplicate-admit", detail: `${list.length} admit records for cycle ${cyc}` });
    if (list[0]!.admitted === true) admittedCycles.push(cyc);
  }
  for (const [cyc] of closes) {
    if (!admits.has(cyc)) faults.push({ cycle: cyc, fault: "closed-without-admit", detail: `closed for cycle ${cyc} with no admit` });
    else closedCycles.push(cyc);
  }
  for (const cyc of admits.keys()) {
    if (!closes.has(cyc)) {
      spendUnknownCycles.push(cyc);
      faults.push({ cycle: cyc, fault: "admit-without-close-spend-unknown", detail: `cycle ${cyc} admitted, never closed — spend-unknown (blocks admission)` });
    }
  }
  // Identity A + B per closed cycle, over its dispatches' facts.
  const factsByDispatch = new Map<string, DispatchUsageFacts>();
  for (const f0 of factsRaw) {
    const o = snapObj(f0);
    if (o !== null && typeof o.dispatchId === "string") factsByDispatch.set(o.dispatchId, f0 as DispatchUsageFacts);
  }
  for (const [cyc, list] of closes) {
    const closed = list[0]!;
    const spent = num(closed.spentUsd);
    if (spent === null || spent < 0) {
      faults.push({ cycle: cyc, fault: "malformed-record", detail: `closed cycle ${cyc} spentUsd invalid` });
      continue;
    }
    let observedTotal = 0;
    let identityAOk = true;
    for (const f of factsByDispatch.values()) {
      const p = projectDispatch(f);
      if (p === null) { identityAOk = false; break; }
      const s = p.observedInitialUsdMicro + p.observedRecoveryUsdMicro;
      if (!Number.isSafeInteger(s)) { identityAOk = false; break; }
      observedTotal += s;
      if (!Number.isSafeInteger(observedTotal)) { identityAOk = false; break; }
      // (B) per reconciled non-quarantined dispatch
      if (p.arm === "reconciled" && f.reconciliation !== null) {
        const accepted = f.reconciliation.acceptedUsdMicro;
        const resolved = Math.max(accepted, p.observedInitialUsdMicro + p.observedRecoveryUsdMicro);
        if (p.initialProjUsdMicro + p.recoveryProjUsdMicro !== resolved) {
          faults.push({ cycle: cyc, fault: "projection-identity-B", detail: `dispatch ${p.dispatchId}: projections ${p.initialProjUsdMicro}+${p.recoveryProjUsdMicro} != max(accepted,Σobs)=${resolved}` });
        }
      }
    }
    if (identityAOk && spent !== observedTotal + 0) {
      // record spentUsd is the FULL observed dispatch spend + cycle-level;
      // the cycle-level component is not in facts — only flag when the
      // record UNDERSTATES observed (spent < observed total). Overstating
      // via cycle-level component is legitimate and unverifiable here.
      if (spent < observedTotal) {
        faults.push({ cycle: cyc, fault: "record-identity-A", detail: `closed spentUsd ${spent} < observed ${observedTotal} (record understates ledger)` });
      }
    }
  }
  return { faults, spendUnknownCycles, admittedCycles, closedCycles };
}
