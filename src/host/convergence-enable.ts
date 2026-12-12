/**
 * Step 5 — CLI/graph enablement: turn graph `policy.cycleBudget` +
 * `policy.convergence` (desired inputs) into the durable-policy
 * inputs `runConvergenceCycle` consumes. Money conversion is
 * EXACT decimal (string → micro-USD integer, round-half-away at
 * the 7th fractional digit per §14.12.3 provider-ingest domain):
 * floats never enter the money path.
 *
 * Enablement is explicit: `convergenceEnabled(graph)` is true only
 * when BOTH blocks are present and valid (cycleBudget present ⇒
 * the operator declared a convergence loop). Absent either block
 * the host runs pre-G3 behavior (no convergence cycle appended).
 */
import type { ConvergencePolicy } from "../findings/policy.js";
import {
  validateCycleBudgetPolicy, type CycleBudgetPolicy,
} from "../findings/cycle-budget.js";

/** Exact decimal USD → micro-USD (round-half-away-from-zero at the
 *  7th fractional digit). Input must be a plain decimal token
 *  (the canonicalizer's fixed-point form, optionally more digits —
 *  provider-ingest conversion rounds, never refuses precision). */
export function decimalUsdToMicro(text: string): number | null {
  if (typeof text !== "string") return null;
  const m = /^-?(0|[1-9][0-9]*)(?:\.([0-9]+))?$/.exec(text.trim());
  if (m === null) return null;
  const neg = text.trim().startsWith("-");
  const intPart = m[1]!;
  const frac = m[2] ?? "";
  // scaled = int*10^6 + frac padded/rounded to 6 digits, half away
  let scaled: bigint;
  try {
    const head = frac.slice(0, 6).padEnd(6, "0");
    const rest = frac.slice(6);
    let micro = BigInt(intPart) * 1_000_000n + BigInt(head);
    if (rest.length > 0) {
      const roundUp = rest[0]! >= "5";
      if (roundUp) micro += 1n;
    }
    scaled = neg ? -micro : micro;
  } catch { return null; }
  if (scaled > BigInt(Number.MAX_SAFE_INTEGER) || scaled < BigInt(-Number.MAX_SAFE_INTEGER)) return null;
  return Number(scaled);
}

/** Canonical-domain decimal USD string → micro-USD (DURABLE owner
 *  payloads, §14.13 serialised-vs-scaled): ≤6 fraction digits,
 *  finer precision REFUSES (never rounds — rounding is the
 *  provider-ingest domain only, `decimalUsdToMicro`). */
export function canonicalUsdToMicro(text: string): number | null {
  if (typeof text !== "string") return null;
  const m = /^-?(0|[1-9][0-9]*)(?:\.([0-9]+))?$/.exec(text.trim());
  if (m === null) return null;
  const frac = m[2] ?? "";
  if (frac.length > 6) return null;
  return decimalUsdToMicro(text);
}

/** Graph maxUsd (number) → micro via its shortest-roundtrip token.
 *  Exponent spellings and >6-digit precision in the TOKEN refuse
 *  (the graph is a canonical record, not provider ingest — finer
 *  than micro is refused at parse per §14.12.3 canonical domain). */
export function graphUsdToMicro(value: number): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  const token = String(value);
  if (/[eE]/.test(token)) return null;
  const frac = token.split(".")[1] ?? "";
  if (frac.length > 6) return null;
  return decimalUsdToMicro(token);
}

export interface ConvergenceEnablement {
  readonly budgetPolicy: CycleBudgetPolicy;
  readonly desiredConvergence: ConvergencePolicy;
}

/** Validate the graph's desired blocks into durable-input shapes.
 *  Returns null when either block is absent/invalid (enablement
 *  off — pre-G3 behavior). Fail-closed: a malformed block never
 *  partially enables. */
export function convergenceFromGraph(graphIn: unknown): ConvergenceEnablement | null {
  if (graphIn === null || typeof graphIn !== "object") return null;
  // Hostile-carrier discipline: snapshot the graph carrier ONCE
  // (own-data; a throwing getter refuses enablement, never throws
  // into host composition).
  const graphSnap = ((): Record<string, unknown> | null => {
    try {
      const o = graphIn as Record<string, unknown>;
      const d = Object.getOwnPropertyDescriptor(o, "policy");
      if (d === undefined || !("value" in d)) return null;
      return { policy: d.value };
    } catch { return null; }
  })();
  if (graphSnap === null) return null;
  const graph = graphSnap as unknown as GraphPolicyView;
  const policy = (graph as unknown as Record<string, unknown>).policy as Record<string, unknown> | undefined;
  if (policy === undefined || policy === null || typeof policy !== "object") return null;
  const cb = policy.cycleBudget as Record<string, unknown> | undefined;
  const cv = policy.convergence as Record<string, unknown> | undefined;
  if (cb === undefined || cv === undefined || cb === null || cv === null) return null;
  const maxUsdMicro = graphUsdToMicro(cb.maxUsd as number);
  if (maxUsdMicro === null) return null;
  const budget = validateCycleBudgetPolicy({
    maxCycles: cb.maxCycles,
    maxConfirmingCycles: cb.maxConfirmingCycles,
    maxWallclockS: cb.maxWallclockS,
    maxUsdMicro,
    maxUsdScope: cb.maxUsdScope,
  });
  if (!budget.ok) return null;
  const desiredConvergence = {
    cleanRoundsRequired: cv.cleanRoundsRequired,
    cleanRoundsRequiredProseContract: cv.cleanRoundsRequiredProseContract,
    minDistinctAuditorFamilies: cv.minDistinctAuditorFamilies,
    families: cv.families,
    contractTextPaths: cv.contractTextPaths,
    opinionBlockers: cv.opinionBlockers,
  } as unknown as ConvergencePolicy;
  // snapshot-validate the desired convergence shape through the
  // durable validator (hostile carriers refuse here)
  const { validateConvergencePolicy } = convergenceValidator;
  const checked = validateConvergencePolicy(desiredConvergence);
  if (!checked.ok) return null;
  return { budgetPolicy: budget.policy, desiredConvergence: checked.policy };
}

// indirection so this module stays importable without findings/policy
// runtime cycles (policy.ts is findings-island; host imports it freely)
import { validateConvergencePolicy as _validateConvergencePolicy } from "../findings/policy.js";

// Structural graph shape (no episode-journal runtime edge from this
// module — the P7 ownership tripwire reserves journal imports to
// episode/runner/host; the graph is consumed structurally here).
export interface GraphPolicyView {
  readonly policy?: {
    readonly cycleBudget?: unknown;
    readonly convergence?: unknown;
  } | null;
}
const convergenceValidator = { validateConvergencePolicy: _validateConvergencePolicy };
