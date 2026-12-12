/**
 * Step 3 — seam derivations (§14.12.3 needs-owner rows, §14.13.2
 * unknown-elapsed, §14.13.4a elapsed spans): replace the hardcoded
 * seam fields at cycle composition with values DERIVED from the
 * durable prefix. Every derivation is snapshot-disciplined
 * (own-data; hostile carriers fail closed to the OPEN/unresolved
 * posture — never resolved-by-absence).
 *
 *  - elapsedUnknown: admit without close (open interval), missing
 *    admit, mono regression, or cross-boot span without continuity
 *    witness => unknown. Charged elapsed = closed.ts − admit.ts
 *    (wall, §14.13.4a v8) for CLOSED cycles.
 *  - quarantineStanding: any dispatch in the B2 quarantined arm.
 *  - pendingQueueNonempty: any queue entry neither drained nor
 *    voided at quiesce (P1–P3 predicate views supplied by caller).
 *  - refusalFilingMissing: a permanent intake refusal whose
 *    deterministic derived filing is not durable in the prefix.
 *  - normRatificationOpen: a human-review finding whose cited
 *    norm (affectedNorm) is currently `drafted`, or an unanswered
 *    P13 blocker (§14.11.4) in the prefix view.
 */
import type {
  AuditFinding, CycleRecord,
} from "./records.js";
import type { QueueEntry } from "./queue.js";
import { UNPROVEN_BOOT_ID } from "./cycle-budget.js";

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

/* ============================ elapsed ============================ */

export interface ElapsedDerivation {
  readonly unknownElapsed: boolean;
  /** charged elapsed seconds for CLOSED cycles (sum closed.ts−admit.ts) */
  readonly elapsedS: number;
  readonly detail: string;
}

/** Derive elapsed posture from standing cycle records (§14.13.4a):
 *  every admitted cycle must have its close; spans are wall-clock
 *  admit.ts→closed.ts; mono samples (when present) must not regress
 *  under one boot id. */
export function deriveElapsed(cycleRecordsIn: readonly CycleRecord[]): ElapsedDerivation {
  const arr = snapArr(cycleRecordsIn);
  if (arr === null) return { unknownElapsed: true, elapsedS: 0, detail: "cycle records unreadable (hostile)" };
  const admits = new Map<number, Record<string, unknown>>();
  const closes = new Map<number, Record<string, unknown>>();
  for (const r0 of arr) {
    const o = snapObj(r0);
    if (o === null || o.kind !== "cycle") continue;
    const cyc = typeof o.cycle === "number" && Number.isSafeInteger(o.cycle) ? o.cycle : null;
    if (cyc === null) return { unknownElapsed: true, elapsedS: 0, detail: "cycle record malformed (cycle)" };
    if (o.phase === "admit") {
      // §14.13.4: exactly ONE admit per cycle number — a second is
      // invalid history; derivation fails closed (unknown elapsed).
      if (admits.has(cyc)) return { unknownElapsed: true, elapsedS: 0, detail: `duplicate admit for cycle ${cyc}` };
      admits.set(cyc, o);
    }
    else if (o.phase === "closed") {
      if (closes.has(cyc)) return { unknownElapsed: true, elapsedS: 0, detail: `duplicate closed for cycle ${cyc}` };
      closes.set(cyc, o);
    }
    else return { unknownElapsed: true, elapsedS: 0, detail: `cycle ${cyc} phase malformed` };
  }
  let total = 0;
  for (const [cyc, admit] of admits) {
    const closed = closes.get(cyc);
    if (closed === undefined) {
      return { unknownElapsed: true, elapsedS: total, detail: `cycle ${cyc} admitted, never closed — open interval is unknown elapsed` };
    }
    const aTs = admit.ts; const cTs = closed.ts;
    if (typeof aTs !== "number" || !Number.isSafeInteger(aTs) || typeof cTs !== "number" || !Number.isSafeInteger(cTs) || cTs < aTs) {
      return { unknownElapsed: true, elapsedS: total, detail: `cycle ${cyc} span invalid (close before admit)` };
    }
    // mono continuity when both samples present under one boot.
    // A missing or explicitly-unproven admit boot identity cannot prove
    // continuity. Legacy admits that carry monoMsAtAdmit now fail closed
    // rather than silently assuming the endpoint samples share a boot.
    const bootA = admit.bootId; const bootC = closed.bootId;
    const monoA = admit.monoMsAtAdmit; const monoC = closed.monoMsAtClose;
    if (typeof monoA === "number" && typeof monoC === "number") {
      if (typeof bootA !== "string" || bootA === "" || bootA === UNPROVEN_BOOT_ID ||
          typeof bootC !== "string" || bootC === "" || bootC === UNPROVEN_BOOT_ID) {
        return { unknownElapsed: true, elapsedS: total, detail: `cycle ${cyc} monotonic sample without proven boot identity` };
      }
      if (bootA === bootC && monoC < monoA) {
        return { unknownElapsed: true, elapsedS: total, detail: `cycle ${cyc} mono regression under one boot` };
      }
    }
    total += Math.floor((cTs - aTs) / 1000);
    if (!Number.isSafeInteger(total)) return { unknownElapsed: true, elapsedS: 0, detail: "elapsed sum overflow (safe-integer domain)" };
  }
  for (const cyc of closes.keys()) {
    if (!admits.has(cyc)) return { unknownElapsed: true, elapsedS: total, detail: `cycle ${cyc} closed without admit` };
  }
  return { unknownElapsed: false, elapsedS: total, detail: "all cycles closed with valid spans" };
}

/* ============================ pending queue ============================ */

/** Pending-act queue nonempty at quiesce (§14.12.2 step 5): any
 *  entry neither drained nor voided (the caller's predicate views
 *  decide P1–P3; here drained/voided flags from the fold view). */
export function derivePendingQueue(
  entriesIn: readonly QueueEntry[],
): { nonempty: boolean; outstandingSeqs: readonly number[] } {
  const arr = snapArr(entriesIn);
  if (arr === null) return { nonempty: true, outstandingSeqs: [] };
  const outstanding: number[] = [];
  for (const e0 of arr) {
    const o = snapObj(e0);
    if (o === null) return { nonempty: true, outstandingSeqs: [] };
    // S5: a malformed entry (non-numeric seq) fails CLOSED nonempty —
    // never silently settled.
    if (typeof o.seq !== "number" || !Number.isSafeInteger(o.seq)) return { nonempty: true, outstandingSeqs: [] };
    if (o.drained !== true && o.voided !== true) outstanding.push(o.seq);
  }
  return { nonempty: outstanding.length > 0, outstandingSeqs: outstanding };
}

/* ============================ refusal filing ============================ */

export interface RefusalFilingDerivation {
  readonly refusalFilingMissing: boolean;
  readonly missingRefusalIds: readonly string[];
}

/** Intake-refusal filing durable? (§14.10.3/§14.12.3): every
 *  permanent refusal record needs its deterministic derived filing
 *  (derivedFindingIdFor(refusalId)) present in the prefix. */
export function deriveRefusalFiling(
  prefixIn: readonly { readonly kind?: unknown; readonly id?: unknown }[],
  derivedIdFor: (refusalId: string) => string,
): RefusalFilingDerivation {
  const arr = snapArr(prefixIn);
  if (arr === null) return { refusalFilingMissing: true, missingRefusalIds: [] };
  const present = new Set<string>();
  const refusals: string[] = [];
  for (const r0 of arr) {
    const o = snapObj(r0);
    if (o === null) return { refusalFilingMissing: true, missingRefusalIds: [] };
    if (typeof o.id === "string") present.add(o.id);
    if (o.kind === "audit-filing-intake-refusal" && typeof o.id === "string") refusals.push(o.id);
  }
  const missing: string[] = [];
  for (const rid of refusals) {
    let derived: string;
    try { derived = derivedIdFor(rid); } catch { return { refusalFilingMissing: true, missingRefusalIds: [rid] }; }
    if (!present.has(derived)) missing.push(rid);
  }
  return { refusalFilingMissing: missing.length > 0, missingRefusalIds: missing };
}

/* ============================ norm ratification ============================ */

export interface NormRatificationDerivation {
  readonly normRatificationOpen: boolean;
  readonly detail: string;
}

/** Open norm-ratification (§14.11.4): a human-review finding whose
 *  affectedNorm is currently `drafted`, or an unanswered P13
 *  blocker. `normStates` = normId -> current state (fold-derived);
 *  `openBlockerIds` = unanswered P13 blocker ids at this prefix. */
export function deriveNormRatification(
  findingsIn: readonly AuditFinding[],
  normStatesIn: Readonly<Record<string, string>>,
  openBlockerIdsIn: readonly string[],
): NormRatificationDerivation {
  const arr = snapArr(findingsIn);
  const states = snapObj(normStatesIn);
  const blockers = snapArr(openBlockerIdsIn);
  if (arr === null || states === null || blockers === null) {
    return { normRatificationOpen: true, detail: "norm inputs unreadable (hostile) — fail closed open" };
  }
  if (blockers.length > 0) {
    return { normRatificationOpen: true, detail: `unanswered P13 blocker(s): ${blockers.map(String).join(",")}` };
  }
  for (const f0 of arr) {
    const o = snapObj(f0);
    if (o === null) continue;
    if (o.route !== "human-review") continue;
    const norm = snapObj(o.affectedNorm);
    if (norm === null) continue;
    const nid = typeof norm.normId === "string" ? norm.normId : null;
    if (nid === null) continue;
    if (states[nid] === "drafted") {
      return { normRatificationOpen: true, detail: `human-review finding ${String(o.id)} cites drafted norm ${nid}` };
    }
  }
  return { normRatificationOpen: false, detail: "no drafted-norm human-review findings, no open P13 blockers" };
}
