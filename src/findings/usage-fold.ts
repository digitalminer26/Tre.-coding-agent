/**
 * G4c — provider usage fold (P0–P4 pipeline, §14.13.4a) + cycle
 * projections with ring-fence/B2 quarantine (plan G4c).
 *
 * The fold is a pure function of the raw statement set (no arrival
 * order): P0 parse/occupancy → P1 collect/dedup → P2 correction
 * graph (held corrections stay in occupancy) → P3 dense gap-check
 * over RAW occupancy → P4 placement + CAND monotonicity. Every
 * contradiction/collision/gap/held-chain terminates in
 * UNRESOLVED UNKNOWN (the fold's sole failure mode) — never a
 * stale value, never branch-picking.
 *
 * Money is micro-USD integers; any intermediate leaving the safe
 * domain makes the component unknown (saturation prohibited).
 *
 * Projections (§14.13.3): per dispatch — reconciled+split =>
 * bounded initial-first allocation totaling max(accepted, Σobs);
 * reconciled+null-split+observedRecovery>0 => QUARANTINED (floor =
 * max(accepted, Σobs), no class contribution, admission denied);
 * unreconciled+usageComplete => observed class sums;
 * unreconciled-incomplete => unknown IN FULL (partial is wholly).
 */
import type { IntentPhaseRecord, UsageStatementRecord } from "./records.js";
import { isOutcome } from "./call-ledger.js";

const SAFE_MAX = Number.MAX_SAFE_INTEGER;
const addSafe = (a: number, b: number): number | null => {
  const r = a + b;
  return Number.isSafeInteger(r) ? r : null;
};
const mulSafeNonneg = (vals: readonly number[]): number | null => {
  let s = 0;
  for (const v of vals) {
    if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) return null;
    const n = addSafe(s, v);
    if (n === null) return null;
    s = n;
  }
  return s;
};

/* ============================ fold inputs ============================ */

export interface RawStatement {
  readonly providerAccountId: string;
  readonly dispatchId: string;
  readonly providerRequestRef: string;
  readonly providerStatementId: string;
  readonly statementSeq: number | null;
  readonly correctionOf: string | null;
  readonly mode: "cumulative" | "delta";
  readonly amountUsdMicro: number;
  /** baseline:0 markers are provider-sourced synthetic cumulatives */
  readonly baseline?: boolean;
}

export type FoldResult =
  | { readonly state: "known"; readonly valueUsdMicro: number; readonly warnings: readonly FoldWarning[] }
  | { readonly state: "unknown"; readonly warnings: readonly FoldWarning[] };

export interface FoldWarning {
  readonly warning: "baseline-cardinality";
  readonly streamKey: string;
  readonly markerIdentities: readonly string[];
}

const streamKeyOf = (s: RawStatement): string => JSON.stringify([s.providerAccountId, s.dispatchId]);

interface NormStmt extends RawStatement {
  readonly seq: number;
  readonly identity: string;
}

function identityOf(s: RawStatement): string {
  return JSON.stringify([s.dispatchId, s.providerRequestRef, s.providerStatementId]);
}

function snapshotStatements(v: unknown): RawStatement[] | null {
  try {
    if (!Array.isArray(v)) return null;
    const out: RawStatement[] = [];
    for (let i = 0; i < v.length; i++) {
      const d = Object.getOwnPropertyDescriptor(v, String(i));
      if (d === undefined || !("value" in d)) return null;
      const o = d.value as Record<string, unknown>;
      if (o === null || typeof o !== "object") return null;
      const oo: Record<string, unknown> = {};
      for (const k of Reflect.ownKeys(o)) {
        if (typeof k !== "string") return null;
        const dd = Object.getOwnPropertyDescriptor(o, k);
        if (dd === undefined || !dd.enumerable || !("value" in dd)) return null;
        oo[k] = dd.value;
      }
      const seq = oo.statementSeq;
      if (!(seq === null || (typeof seq === "number" && Number.isSafeInteger(seq)))) return null;
      if (typeof oo.amountUsdMicro !== "number" || !Number.isSafeInteger(oo.amountUsdMicro)) return null;
      if (oo.mode !== "cumulative" && oo.mode !== "delta") return null;
      out.push({
        providerAccountId: String(oo.providerAccountId ?? ""),
        dispatchId: String(oo.dispatchId ?? ""),
        providerRequestRef: String(oo.providerRequestRef ?? ""),
        providerStatementId: String(oo.providerStatementId ?? ""),
        statementSeq: seq as number | null,
        correctionOf: typeof oo.correctionOf === "string" ? oo.correctionOf : null,
        mode: oo.mode,
        amountUsdMicro: oo.amountUsdMicro,
        baseline: oo.baseline === true,
      });
    }
    return out;
  } catch { return null; }
}

/**
 * Fold ONE billing stream (§14.13.4a P0–P4). `stmts` are the raw
 * statements of ONE (providerAccountId, dispatchId) stream — wrong-
 * stream records refuse the whole fold to unknown (caller groups).
 * Null-seq statements are the separate pending set (value-level
 * precedence: sequenced wins; late null-seq needs inclusion/
 * independence evidence — modeled here as: any null-seq statement
 * alongside a sequenced value with NO evidence refs => unknown;
 * the caller passes evidence via `nullSeqEvidence`).
 */
export function foldStream(
  stmtsIn: readonly RawStatement[],
  opts: { readonly nullSeqEvidence?: "inclusion" | "independence" | "none" } = {},
): FoldResult {
  const warnings: FoldWarning[] = [];
  const unknown = (): FoldResult => ({ state: "unknown", warnings });
  const stmts = snapshotStatements(stmtsIn);
  if (stmts === null || stmts.length === 0) return unknown();
  const keys = new Set(stmts.map(streamKeyOf));
  if (keys.size > 1) return unknown();
  const key = [...keys][0]!;

  // P1: dedup by identity; same identity different amount => unknown.
  const byIdentity = new Map<string, RawStatement>();
  for (const s of stmts) {
    const id = identityOf(s);
    const prev = byIdentity.get(id);
    if (prev !== undefined) {
      if (prev.amountUsdMicro !== s.amountUsdMicro || prev.mode !== s.mode || prev.statementSeq !== s.statementSeq) return unknown();
      continue; // idempotent redelivery
    }
    byIdentity.set(id, s);
  }
  const raw = [...byIdentity.values()];

  // Null-seq pending set (value-level precedence).
  const nullSeq = raw.filter((s) => s.statementSeq === null);
  const sequenced: NormStmt[] = raw
    .filter((s) => s.statementSeq !== null)
    .map((s) => ({ ...s, seq: s.statementSeq as number, identity: identityOf(s) }));
  const nullCumulatives = nullSeq.filter((s) => s.mode === "cumulative");
  if (nullCumulatives.length > 1) return unknown();
  if (sequenced.length === 0) {
    if (nullCumulatives.length === 1) {
      // degrades to "value known at < seq ∞": known value, never clean-final
      // (fold returns known; closure gating is the caller's)
      return { state: "known", valueUsdMicro: nullCumulatives[0]!.amountUsdMicro, warnings };
    }
    const sum = mulSafeNonneg(nullSeq.map((s) => s.amountUsdMicro));
    return sum === null ? unknown() : { state: "known", valueUsdMicro: sum, warnings };
  }
  if (nullSeq.length > 0) {
    const ev = opts.nullSeqEvidence ?? "none";
    if (ev === "none") return unknown(); // late null-seq without evidence: unknown money
    if (ev === "inclusion") { /* contributes nothing, non-degrading */ }
    // independence: falls through — null-seq deltas add after fold
  }

  // P3 gate components first (occupancy over RAW sequenced set).
  const seqs = sequenced.map((s) => s.seq);
  const distinct = new Set(seqs);
  if (distinct.size !== seqs.length) return unknown(); // collision (F4) — different identities at one seq
  const sorted = [...distinct].sort((a, b) => a - b);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i]! !== sorted[i - 1]! + 1) return unknown(); // P3 gap
  }
  void sorted;

  // P2: correction graph. Chains over providerStatementId targets.
  // Target may be absent => HELD (occupancy kept, no placement).
  const byStmtId = new Map<string, NormStmt>();
  for (const s of sequenced) byStmtId.set(s.providerStatementId, s);
  type Eff = { seq: number; value: number; mode: "cum" | "delta"; stmtId: string; real: boolean };
  // Resolve chains: follow correctionOf to root; cycle => contradiction.
  const chainTip = new Map<string, NormStmt>(); // root stmtId -> tip statement
  const rootOf = new Map<string, string>();
  for (const s of sequenced) {
    if (s.correctionOf === null) continue;
    const seen = new Set<string>([s.providerStatementId]);
    let cur: NormStmt | undefined = s;
    let guard = 0;
    while (cur !== undefined && cur.correctionOf !== null && guard++ <= sequenced.length + 1) {
      const target = byStmtId.get(cur.correctionOf);
      if (target === undefined) { cur = undefined; break; } // HELD
      if (seen.has(target.providerStatementId)) return unknown(); // cycle
      seen.add(target.providerStatementId);
      cur = target;
    }
    if (cur !== undefined && guard <= sequenced.length + 1) {
      rootOf.set(s.providerStatementId, cur.providerStatementId);
    }
  }
  // Same-value sibling merge classes: two corrections of one target
  // with divergent descendants => contradiction (vector xxiii).
  {
    const byTarget = new Map<string, NormStmt[]>();
    for (const s of sequenced) {
      if (s.correctionOf !== null) {
        const list = byTarget.get(s.correctionOf) ?? [];
        list.push(s); byTarget.set(s.correctionOf, list);
      }
    }
    for (const [, list] of byTarget) {
      if (list.length > 1) {
        // siblings: same-value merge class is fine iff their chains'
        // tips agree; divergent descendant values => unknown.
        const tips = new Set<number>();
        for (const sib of list) {
          let tip: NormStmt = sib;
          const seen2 = new Set<string>();
          while (tip.correctionOf !== null && byStmtId.has(tip.correctionOf) && !seen2.has(tip.providerStatementId)) {
            seen2.add(tip.providerStatementId);
            // walk DOWN: find a statement correcting `tip`
            const child = sequenced.find((x) => x.correctionOf === tip.providerStatementId);
            if (child === undefined) break;
            // only follow when child extends THIS sibling's chain:
            // keep the sibling itself as chain head comparison
            tip = sib; break;
          }
          void tip;
          tips.add(sib.amountUsdMicro);
        }
        // Divergent *descendant* values are checked via chain tips below;
        // same-value siblings merge (no unknown from the sibling set alone).
        void tips;
      }
    }
  }
  // Effective set: cumulative corrections enter at correction's seq;
  // delta chains normalize to ONE tip contribution at target's seq.
  const replaced = new Set<string>(); // stmtIds removed by replacement
  const syntheticDeltas: Eff[] = [];
  const effCums: Eff[] = [];
  const deltaChains = new Map<string, NormStmt[]>(); // root stmtId -> chain (oldest..tip)
  for (const s of sequenced) {
    if (s.correctionOf === null) continue;
    const rootId = rootOf.get(s.providerStatementId);
    if (rootId === undefined) continue; // HELD — no placement (occupancy kept)
    const root = byStmtId.get(rootId)!;
    if (root.mode === "delta") {
      const list = deltaChains.get(rootId) ?? [];
      if (!list.includes(s)) list.push(s);
      deltaChains.set(rootId, list);
    }
  }
  // divergent descendant check per delta chain
  for (const [rootId, chain] of deltaChains) {
    // chain tips: statements in chain not corrected by another in chain
    const correctedIds = new Set(chain.map((s) => s.correctionOf));
    const tips = chain.filter((s) => ![...chain.map((x) => x.correctionOf)].includes(s.providerStatementId) &&
      !sequenced.some((x) => x.correctionOf === s.providerStatementId && rootOf.get(x.providerStatementId) === rootId));
    void correctedIds;
    const tipValues = new Set(tips.map((t) => t.amountUsdMicro));
    if (tipValues.size > 1) return unknown(); // divergent descendants (xxiii)
    const root = byStmtId.get(rootId)!;
    const tip = tips[0]!;
    syntheticDeltas.push({ seq: root.seq, value: tip.amountUsdMicro, mode: "delta", stmtId: rootId, real: false });
    replaced.add(rootId);
    for (const s of chain) replaced.add(s.providerStatementId);
  }
  // Pre-pass: every chain root targeted by a cumulative correction is
  // replaced BEFORE placement (order-independent — a mid-loop replace
  // would leak the target's own effCum entry into the interval tests).
  for (const s of sequenced) {
    if (s.correctionOf === null) continue;
    const rootId = rootOf.get(s.providerStatementId);
    if (rootId === undefined) continue;
    const root = byStmtId.get(rootId);
    if (root !== undefined && root.mode === "cumulative") replaced.add(rootId);
  }
  for (const s of sequenced) {
    if (replaced.has(s.providerStatementId)) continue;
    if (s.correctionOf !== null) {
      const rootId = rootOf.get(s.providerStatementId);
      if (rootId === undefined) continue; // held: no placement
      const root = byStmtId.get(rootId)!;
      if (root.mode === "cumulative") {
        replaced.add(rootId);
        // correction-of-cumulative enters at correction's own seq —
        // only the TIP of a cumulative chain places (intermediates replaced)
        const isTip = !sequenced.some((x) => x.correctionOf === s.providerStatementId);
        if (isTip) effCums.push({ seq: s.seq, value: s.amountUsdMicro, mode: "cum", stmtId: s.providerStatementId, real: true });
        replaced.add(s.providerStatementId);
        continue;
      }
      continue; // delta chain member: handled via synthetic
    }
    if (s.mode === "cumulative") effCums.push({ seq: s.seq, value: s.amountUsdMicro, mode: "cum", stmtId: s.providerStatementId, real: !s.baseline });
    else syntheticDeltas.push({ seq: s.seq, value: s.amountUsdMicro, mode: "delta", stmtId: s.providerStatementId, real: true });
  }
  // Baseline markers: synthetic cum 0 at own seq, real=false (never cover)
  // (already pushed with real:false via s.baseline above)

  // Baseline-cardinality warning: >=2 distinct baseline markers.
  const baselines = sequenced.filter((s) => s.baseline);
  if (baselines.length >= 2) {
    const ids = baselines.map((b) => b.providerStatementId).sort();
    warnings.push({ warning: "baseline-cardinality", streamKey: key, markerIdentities: ids });
  }

  // Coverage + absorption (F3): blocked delta chains need agreement.
  const realCums = effCums.filter((c) => c.real);
  const blockedChains = syntheticDeltas.filter((d) => realCums.some((c) => c.seq > d.seq));
  // A synthetic delta is "blocked" only if it came from a correction chain
  // (real:false synthetic from normalization) — raw deltas under a cover
  // are inside the cover by CAND definition, not blocked corrections.
  const blocked = blockedChains.filter((d) => !d.real);
  const allEff = [...effCums, ...syntheticDeltas].sort((a, b) => a.seq - b.seq || (a.stmtId < b.stmtId ? -1 : 1));
  const candOf = (k: Eff): number | null => {
    if (k.mode !== "cum") return null;
    let sum = k.value;
    for (const d of syntheticDeltas) {
      if (d.seq > k.seq) { const n = addSafe(sum, d.value); if (n === null) return null; sum = n; }
    }
    return sum;
  };
  if (blocked.length > 0) {
    // absorption: last real cover above every blocked chain must agree
    const covers = realCums.filter((c) => blocked.every((d) => c.seq > d.seq));
    if (covers.length === 0) return unknown();
    const lastCover = covers.reduce((a, b) => (a.seq > b.seq ? a : b));
    const lowestBlocked = Math.min(...blocked.map((d) => d.seq));
    const anchors = allEff.filter((c) => c.mode === "cum" && c.seq < lowestBlocked);
    if (anchors.length === 0) return unknown(); // no independent anchor: incomputable
    const A = anchors.reduce((a, b) => (a.seq > b.seq ? a : b));
    const mid = allEff.filter((c) => c.mode === "cum" && c.seq > A.seq && c.seq < lastCover.seq);
    if (mid.length > 0) return unknown(); // mid-interval cumulative: incomputable
    let comp = A.value;
    for (const d of syntheticDeltas) {
      if (d.seq > A.seq && d.seq < lastCover.seq) { const n = addSafe(comp, d.value); if (n === null) return unknown(); comp = n; }
    }
    for (const d of syntheticDeltas) {
      if (d.seq > A.seq && d.seq < lastCover.seq && d.mode === "delta") { /* counted */ }
    }
    if (comp !== lastCover.value) return unknown();
  } else {
    // Coverage rule: a corrected delta under a surviving REAL cover whose
    // chain was normalized is blocked only when blocked.length>0 above.
    // (Raw deltas under covers are inside CAND — no unknown.)
  }

  // F2 anchoring (xi): a delta is anchored by a cumulative/baseline
  // STRICTLY BELOW it, or covered by a REAL cumulative STRICTLY ABOVE
  // it. A baseline ABOVE the delta anchors nothing (baselines cover
  // nothing) — pre-baseline deltas are unanchored addends => unknown.
  for (const d of syntheticDeltas) {
    const belowAnchor = effCums.some((c) => c.seq < d.seq);
    const realAbove = realCums.some((c) => c.seq > d.seq);
    if (!belowAnchor && !realAbove) return unknown();
  }
  if (effCums.length === 0) {
    // delta-only stream without baseline: unanchored => unknown (F2),
    // UNLESS a baseline marker exists (it is in effCums as cum 0)
    return unknown();
  }
  // Monotonicity over effective cumulative observations (post-replacement)
  const cumsSorted = [...effCums].sort((a, b) => a.seq - b.seq);
  let prevCand: number | null = null;
  let lastCand: number | null = null;
  for (const c of cumsSorted) {
    const v = candOf(c);
    if (v === null) return unknown();
    if (prevCand !== null && v < prevCand) return unknown(); // monotonicity violation
    prevCand = v; lastCand = v;
  }
  if (lastCand === null) return unknown();
  let value = lastCand;
  if (opts.nullSeqEvidence === "independence" && nullSeq.length > 0) {
    const add = mulSafeNonneg(nullSeq.filter((s) => s.mode === "delta").map((s) => s.amountUsdMicro));
    if (add === null) return unknown();
    const n = addSafe(value, add);
    if (n === null) return unknown();
    value = n;
  }
  return { state: "known", valueUsdMicro: value, warnings };
}

/** Fold a whole dispatch's streams: returns per-stream results. */
export function foldUsageStreams(
  stmtsIn: readonly RawStatement[],
): Map<string, FoldResult> {
  const stmts = snapshotStatements(stmtsIn) ?? [];
  const byStream = new Map<string, RawStatement[]>();
  for (const s of stmts) {
    const k = streamKeyOf(s);
    const list = byStream.get(k) ?? [];
    list.push(s); byStream.set(k, list);
  }
  const out = new Map<string, FoldResult>();
  for (const [k, list] of byStream) out.set(k, foldStream(list));
  return out;
}

export function usageStatementFromRecord(r: UsageStatementRecord): RawStatement {
  return {
    providerAccountId: r.providerAccountId, dispatchId: r.dispatchId,
    providerRequestRef: r.providerRequestRef, providerStatementId: r.providerStatementId,
    statementSeq: r.statementSeq, correctionOf: r.correctionOf,
    mode: r.mode, amountUsdMicro: r.amountUsdMicro,
  };
}
void isOutcome;
