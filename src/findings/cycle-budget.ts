/**
 * G4a — cycle budget policy + admission/close producers
 * (§14.13.1/§14.13.2/§14.13.4; plan G4a). Enforcement at cycle
 * boundaries ONLY (O-G4-1): admission is a pre-check
 * `spent + estimate(n+1) ≤ cap`; ANY unresolved unknown spend/elapsed
 * consumes ALL remaining headroom (unknown ⇒ no next cycle — no
 * defined admission value, never an estimate). Estimates are the
 * mean observed cost of prior cycles (or maxUsd/maxCycles before any
 * observation) — disclosed predictions, never evidence.
 *
 * Money is MICRO-USD integers; every amount/intermediate/sum must
 * stay in the safe-integer domain or the computation REFUSES
 * (fail-closed needs-owner, §14.13.3 safe-integer domain).
 *
 * One admit per cycle number (§14.13.4) — a second admit is invalid
 * (mint refuses). Close requires all dispatches terminal (G4c
 * completeness predicate); an admit with no matching close on
 * restart reconciles as spend-unknown (blocks admission).
 */
import { mintUlid } from "./ulid.js";
import type { CycleRecord } from "./records.js";

export interface CycleBudgetPolicy {
  readonly maxCycles: number;
  readonly maxConfirmingCycles: number;
  readonly maxWallclockS: number;
  /** micro-USD cap ("audit+implement only" scope MUST be stated — O-G4-3) */
  readonly maxUsdMicro: number;
  readonly maxUsdScope: "audit+implement-only";
}

export function validateCycleBudgetPolicy(p: unknown): { ok: true; policy: CycleBudgetPolicy } | { ok: false; fails: string[] } {
  const fails: string[] = [];
  if (p === null || typeof p !== "object" || Array.isArray(p)) return { ok: false, fails: ["policy-shape"] };
  let q: Record<string, unknown>;
  try {
    const src = p as Record<string, unknown>;
    const keys = Reflect.ownKeys(src);
    if (keys.some((k) => typeof k !== "string")) return { ok: false, fails: ["policy-shape"] };
    q = {};
    for (const k of keys as string[]) {
      const d = Object.getOwnPropertyDescriptor(src, k);
      if (d === undefined || !d.enumerable || !("value" in d)) return { ok: false, fails: ["policy-shape"] };
      q[k] = d.value;
    }
  } catch { return { ok: false, fails: ["policy-shape"] }; }
  const KEYS = ["maxCycles", "maxConfirmingCycles", "maxWallclockS", "maxUsdMicro", "maxUsdScope"];
  for (const k of Object.keys(q)) if (!KEYS.includes(k)) fails.push(`extra-key:${k}`);
  for (const k of KEYS) if (!Object.hasOwn(q, k)) fails.push(`missing-key:${k}`);
  const posInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 1;
  if (!posInt(q.maxCycles)) fails.push("maxCycles");
  if (!posInt(q.maxConfirmingCycles)) fails.push("maxConfirmingCycles");
  if (!posInt(q.maxWallclockS)) fails.push("maxWallclockS");
  if (!posInt(q.maxUsdMicro)) fails.push("maxUsdMicro");
  if (q.maxUsdScope !== "audit+implement-only") fails.push("maxUsdScope must state \"audit+implement-only\" (O-G4-3)");
  if (fails.length > 0) return { ok: false, fails };
  return {
    ok: true,
    policy: {
      maxCycles: q.maxCycles as number,
      maxConfirmingCycles: q.maxConfirmingCycles as number,
      maxWallclockS: q.maxWallclockS as number,
      maxUsdMicro: q.maxUsdMicro as number,
      maxUsdScope: "audit+implement-only",
    },
  };
}

const SAFE_MAX = Number.MAX_SAFE_INTEGER;
function addSafe(a: number, b: number): number | null {
  const r = a + b;
  return Number.isSafeInteger(r) ? r : null;
}

/** Mean observed cost of prior cycles (micro-USD), or maxUsd/maxCycles
 *  before any observation (integer floor — disclosed estimate). */
export function estimateNextCycleUsdMicro(
  policy: CycleBudgetPolicy,
  priorCycleSpendsMicro: readonly number[],
): number | null {
  if (priorCycleSpendsMicro.length === 0) {
    return Math.floor(policy.maxUsdMicro / policy.maxCycles);
  }
  let sum = 0;
  for (const v of priorCycleSpendsMicro) {
    if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) return null;
    const next = addSafe(sum, v);
    if (next === null) return null;
    sum = next;
  }
  return Math.floor(sum / priorCycleSpendsMicro.length);
}

export interface AdmissionInputs {
  readonly policy: CycleBudgetPolicy;
  readonly nextCycle: number;
  /** summed cycle-projection spend so far (micro-USD; G4c fold) */
  readonly spentUsdMicro: number;
  /** summed charged elapsed seconds so far */
  readonly elapsedS: number;
  readonly priorCycleSpendsUsdMicro: readonly number[];
  /** any unresolved unknown spend (fail-closed: no admission) */
  readonly unknownSpend: boolean;
  /** any unresolved open elapsed interval */
  readonly unknownElapsed: boolean;
  /** standing quarantine (rule B2) — denies admission like unknown */
  readonly quarantineStanding: boolean;
  /** confirming cycles already used in the current candidate run */
  readonly confirmingUsed: number;
}

export type AdmissionDecision =
  | { readonly admitted: true; readonly estimateUsdMicro: number }
  | { readonly admitted: false; readonly reason: "budget-exhausted" | "wallclock-exhausted" | "spend-unknown"; readonly estimateUsdMicro: number | null };

/** Admission pre-check (§14.13.2). Unknown spend/elapsed or a standing
 *  quarantine ⇒ NO defined admission value (denied, never an estimate). */
export function admitNextCycle(inpIn: AdmissionInputs): AdmissionDecision {
  const inp = inpIn as unknown as Record<string, unknown>;
  const snap = ((): Record<string, unknown> | null => {
    try {
      const out: Record<string, unknown> = {};
      for (const k of Reflect.ownKeys(inp)) {
        if (typeof k !== "string") return null;
        const d = Object.getOwnPropertyDescriptor(inp, k);
        if (d === undefined || !d.enumerable || !("value" in d)) return null;
        out[k] = d.value;
      }
      return out;
    } catch { return null; }
  })();
  if (snap === null) return { admitted: false, reason: "spend-unknown", estimateUsdMicro: null };
  const policy = snap.policy as CycleBudgetPolicy;
  const checked = validateCycleBudgetPolicy(policy);
  if (!checked.ok) return { admitted: false, reason: "spend-unknown", estimateUsdMicro: null };
  const p = checked.policy;
  const nextCycle = snap.nextCycle;
  if (typeof nextCycle !== "number" || !Number.isSafeInteger(nextCycle) || nextCycle < 1) {
    return { admitted: false, reason: "spend-unknown", estimateUsdMicro: null };
  }
  if (nextCycle > p.maxCycles) return { admitted: false, reason: "budget-exhausted", estimateUsdMicro: null };
  const confirmingUsed = snap.confirmingUsed;
  if (typeof confirmingUsed === "number" && Number.isSafeInteger(confirmingUsed) && confirmingUsed > p.maxConfirmingCycles) {
    return { admitted: false, reason: "budget-exhausted", estimateUsdMicro: null };
  }
  if (snap.unknownSpend === true || snap.unknownElapsed === true || snap.quarantineStanding === true) {
    return { admitted: false, reason: "spend-unknown", estimateUsdMicro: null };
  }
  const estimate = estimateNextCycleUsdMicro(p, (snap.priorCycleSpendsUsdMicro as readonly number[]) ?? []);
  if (estimate === null) return { admitted: false, reason: "spend-unknown", estimateUsdMicro: null };
  const spent = snap.spentUsdMicro;
  if (typeof spent !== "number" || !Number.isSafeInteger(spent) || spent < 0) {
    return { admitted: false, reason: "spend-unknown", estimateUsdMicro: estimate };
  }
  const total = addSafe(spent, estimate);
  if (total === null) return { admitted: false, reason: "spend-unknown", estimateUsdMicro: null };
  if (total > p.maxUsdMicro) return { admitted: false, reason: "budget-exhausted", estimateUsdMicro: estimate };
  const elapsed = snap.elapsedS;
  if (typeof elapsed !== "number" || !Number.isSafeInteger(elapsed) || elapsed < 0) {
    return { admitted: false, reason: "spend-unknown", estimateUsdMicro: estimate };
  }
  // wallclock: same pre-check shape (elapsed + estimated span). The
  // estimated span reuses the spend estimate's cycle fraction of the
  // wallclock cap (mean-share), disclosed as an estimate.
  const estSpanS = Math.floor(p.maxWallclockS / p.maxCycles);
  const wallTotal = addSafe(elapsed, estSpanS);
  if (wallTotal === null) return { admitted: false, reason: "spend-unknown", estimateUsdMicro: estimate };
  if (wallTotal > p.maxWallclockS) return { admitted: false, reason: "wallclock-exhausted", estimateUsdMicro: estimate };
  void SAFE_MAX;
  return { admitted: true, estimateUsdMicro: estimate };
}

/** Mint the admit-phase cycle record (§14.13.4). Exactly one admit per
 *  cycle number — `standingAdmits` (cycle numbers already admitted in
 *  the prefix) refusing a second is the caller's fold; mint returns
 *  null on a duplicate. */
/** Explicit marker for a boot whose OS identity could not be proven.
 *  It is never same-boot evidence: equal unproven samples do not establish
 *  monotonic continuity. */
export const UNPROVEN_BOOT_ID = "boot-unproven";

export function mintAdmitRecord(args: {
  readonly id?: string; readonly ts: number; readonly episodeId: string;
  readonly cycle: number; readonly decision: AdmissionDecision;
  readonly spentUsdMicro: number; readonly elapsedS: number;
  readonly confirming: boolean; readonly monoMsAtAdmit: number;
  readonly bootIdAtAdmit?: string;
  readonly standingAdmits: ReadonlySet<number>;
}): CycleRecord | null {
  if (args.standingAdmits.has(args.cycle)) return null;
  if (typeof args.cycle !== "number" || !Number.isSafeInteger(args.cycle) || args.cycle < 1) return null;
  if (typeof args.monoMsAtAdmit !== "number" || !Number.isSafeInteger(args.monoMsAtAdmit) || args.monoMsAtAdmit < 0) return null;
  if (args.bootIdAtAdmit !== undefined && (typeof args.bootIdAtAdmit !== "string" || args.bootIdAtAdmit === "")) return null;
  return {
    schema: "tre-supervisor/1",
    id: args.id ?? mintUlid(), ts: args.ts, episodeId: args.episodeId,
    kind: "cycle", cycle: args.cycle, phase: "admit",
    admitted: args.decision.admitted,
    reason: args.decision.admitted ? "within-budget" : args.decision.reason,
    estimateUsd: args.decision.estimateUsdMicro ?? 0,
    spentUsd: 0,
    unknownSpendUsd: 0,
    monoMsAtAdmit: args.monoMsAtAdmit,
    ...(args.bootIdAtAdmit !== undefined ? { bootId: args.bootIdAtAdmit } : {}),
    elapsedS: 0,
    confirming: args.confirming,
  };
}

/** Mint the closed-phase cycle record (§14.13.4/§14.13.4a). Elapsed
 *  endpoint = closed.ts (minted at append). Exit shape is the
 *  caller's completeness gate (G4c folds usageComplete). */
export function mintClosedRecord(args: {
  readonly id?: string; readonly ts: number; readonly episodeId: string;
  readonly cycle: number; readonly admitted: boolean;
  readonly spentUsdMicro: number; readonly unknownSpendUsdMicro: number;
  readonly elapsedS: number; readonly confirming: boolean;
  readonly bootId: string; readonly monoMsAtClose: number;
}): CycleRecord | null {
  if (typeof args.spentUsdMicro !== "number" || !Number.isSafeInteger(args.spentUsdMicro) || args.spentUsdMicro < 0) return null;
  if (typeof args.unknownSpendUsdMicro !== "number" || !Number.isSafeInteger(args.unknownSpendUsdMicro) || args.unknownSpendUsdMicro < 0) return null;
  if (typeof args.elapsedS !== "number" || !Number.isSafeInteger(args.elapsedS) || args.elapsedS < 0) return null;
  if (typeof args.monoMsAtClose !== "number" || !Number.isSafeInteger(args.monoMsAtClose) || args.monoMsAtClose < 0) return null;
  if (typeof args.bootId !== "string" || args.bootId === "") return null;
  return {
    schema: "tre-supervisor/1",
    id: args.id ?? mintUlid(), ts: args.ts, episodeId: args.episodeId,
    kind: "cycle", cycle: args.cycle, phase: "closed",
    admitted: args.admitted,
    reason: args.unknownSpendUsdMicro > 0 ? "spend-unknown" : "within-budget",
    estimateUsd: 0,
    spentUsd: args.spentUsdMicro,
    unknownSpendUsd: args.unknownSpendUsdMicro,
    bootId: args.bootId, monoMsAtClose: args.monoMsAtClose,
    elapsedS: args.elapsedS,
    confirming: args.confirming,
  };
}
