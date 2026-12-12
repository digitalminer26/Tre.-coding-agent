/**
 * G3-3 — verdict recurrence + boundary builder (§14.12.3 verdict
 * table + durable streak-stream recurrence; §14.12.4 boundary/verdict
 * records; plan .tre/delegation/g3/plan.md G3-3, digest preimages
 * OWNER-APPROVED 2026-12-10).
 *
 * PURE over snapshotted inputs (G3-1/G3-2 discipline: snapshot-once,
 * validation == use, hostile carriers refuse fail-closed — never
 * throw, never silently resolve).
 *
 * Recurrence (contract §14.12.3, v36): stream = merge in slot order of
 * cycle-boundary lines (slot = cycle) and round-abandoned records
 * (slot = manifest cycle) — disjoint per slot. Per-kind suffixes:
 * clean round of kind k increments sufK; unclean resets sufK to 0;
 * other kinds untouched. BARRIERS (legacy manifest without declared
 * roundKind, or round-abandoned TERMINATED-BAD) reset EVERY suffix
 * to 0 and clear the candidate. confirmingUsed counts clean rounds
 * AFTER the first clean candidate of the current run (first clean
 * sets candidate, confirmingUsed stays 0; each further consecutive
 * clean increments; unclean/barrier resets to 0 and clears).
 *
 * Verdict precedence (plan matrix, §14.12.3): nextCycleRequired :=
 * streak-insufficient OR any needs-owner condition. Satisfied+
 * owner+denied = budget-exhausted; satisfied+no-owner+denied =
 * converged; satisfied+no-owner+admitted = converged; either+owner+
 * admitted = needs-owner; insufficient+no-owner+admitted = continue;
 * insufficient+no-owner+denied = budget-exhausted.
 *
 * Seam: booleans are VERIFIED projections — every seam ref must
 * resolve to a record in the prefix with matching episode/cycle;
 * boolean claims contradicted by referenced records refuse the
 * build (never trusted assertions). Missing/out-of-prefix/cross-
 * cycle refs refuse.
 *
 * Digests (owner-approved preimages):
 *   inputsDigest   = sha256("tre-inputs-digest/1\n" + canonical
 *                    ordered [recordId, disposition] pairs)
 *   partitionDigest= sha256("tre-partition-digest/1\n" + canonical
 *                    bytes of the referenced partition record)
 */
import { createHash } from "node:crypto";
import { canonicalValue, sha256Hex } from "../partition/canon.js";
import type {
  AuditorManifestRecord, ConvergenceVerdictRecord, CycleBoundaryRecord,
  RoundAbandonedRecord, RoundKind,
} from "./records.js";
import { requiredStreak, type ConvergencePolicy } from "./policy.js";
import type { CleanlinessResult, NeedsOwnerCondition } from "./cleanliness.js";
import { UNPROVEN_BOOT_ID } from "./cycle-budget.js";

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
const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isSafeInteger(v) ? v : null;
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const kindOf = (v: unknown): RoundKind | "legacy" | null => {
  // absent vs present-null is LOAD-BEARING (legacy barrier vs code tier)
  if (v === undefined) return "legacy";
  if (v === null) return null;
  return v === "prose-contract" ? "prose-contract" : null;
};

/* ============================ streak stream ============================ */

export interface StreakEvent {
  readonly cycle: number;
  readonly kind: "boundary" | "abandoned";
  /** boundary: round kind of its manifest; abandoned: always barrier */
  readonly roundKind: RoundKind | "legacy" | null;
  readonly clean: boolean;
  readonly recordId: string;
  /** claimed cache on the boundary line (recovery compares) */
  readonly claimedStreakAfter?: number;
  readonly claimedConfirmingUsed?: number;
}

export interface RecurrenceState {
  readonly suf: Readonly<Record<string, number>>;
  readonly confirmingUsed: number;
  readonly hasCandidate: boolean;
  readonly streakAfter: number;
  readonly divergences: readonly string[];
}

const kindKey = (k: RoundKind): string => (k === "prose-contract" ? "prose-contract" : "code");

/**
 * Fold the durable streak stream (already slot-ordered by the
 * caller: merge boundaries + abandonments by cycle, boundary before
 * abandonment NEVER co-occurs in one slot — both-in-slot is
 * malformed history, surfaced in divergences). Pure.
 */
export function foldStreakStream(eventsIn: readonly StreakEvent[]): RecurrenceState {
  const events = snapArr(eventsIn) as unknown[] | null;
  const divergences: string[] = [];
  if (events === null) {
    return { suf: {}, confirmingUsed: 0, hasCandidate: false, streakAfter: 0, divergences: ["stream unreadable (hostile)"] };
  }
  const suf: Record<string, number> = {};
  let confirmingUsed = 0;
  let hasCandidate = false;
  let lastCycle = -1;
  let streakAfter = 0;
  const barrier = (at: string): void => {
    for (const k of Object.keys(suf)) suf[k] = 0;
    suf["code"] = 0; suf["prose-contract"] = 0;
    confirmingUsed = 0; hasCandidate = false; streakAfter = 0;
    void at;
  };
  for (const e0 of events) {
    const o = snapObj(e0);
    if (o === null) { divergences.push("event unreadable (hostile)"); barrier("hostile"); continue; }
    const cycle = num(o.cycle);
    const kind = typeof o.kind === "string" ? o.kind : "";
    const recId = str(o.recordId) ?? "?";
    if (cycle === null || cycle < 0 || (kind !== "boundary" && kind !== "abandoned")) {
      divergences.push(`event ${recId} malformed (cycle/kind)`);
      barrier(recId);
      continue;
    }
    if (cycle === lastCycle) {
      divergences.push(`slot ${cycle} holds two stream events (${recId}) — disjointness violated`);
    }
    if (cycle < lastCycle) divergences.push(`slot order regressed at ${recId} (cycle ${cycle} after ${lastCycle})`);
    lastCycle = Math.max(lastCycle, cycle);
    const rk = o.roundKind as RoundKind | "legacy" | null;
    if (kind === "abandoned" || rk === "legacy") {
      barrier(recId);
      // Audit 5: claimed counters on a BARRIER boundary are still
      // compared (post-barrier recompute is 0/0) — a forged legacy
      // boundary claiming streakAfter>0 diverges here instead of
      // laundering through the barrier continue.
      if (kind === "boundary") {
        const csB = num(o.claimedStreakAfter);
        const ccB = num(o.claimedConfirmingUsed);
        if (csB !== null && ccB !== null) {
          if (csB !== 0 || ccB !== 0) {
            divergences.push(`boundary ${recId} counters diverge: claimed streakAfter=${csB} confirmingUsed=${ccB}, recomputed streakAfter=0 confirmingUsed=0`);
          }
        } else if (csB !== null || ccB !== null) {
          divergences.push(`boundary ${recId} partial cache claim (one counter present)`);
        }
      }
      continue;
    }
    const clean = o.clean === true;
    const key = kindKey(rk);
    const before = suf[key] ?? 0;
    if (clean) {
      suf[key] = before + 1;
      streakAfter = suf[key]!;
      if (!hasCandidate) { hasCandidate = true; confirmingUsed = 0; }
      else confirmingUsed += 1;
    } else {
      suf[key] = 0;
      streakAfter = 0;
      confirmingUsed = 0; hasCandidate = false;
    }
    // claimed-cache comparison (boundary events only when claims present)
    const cs = num(o.claimedStreakAfter);
    const cc = num(o.claimedConfirmingUsed);
    if (kind === "boundary" && cs !== null && cc !== null) {
      if (cs !== streakAfter || cc !== confirmingUsed) {
        divergences.push(`boundary ${recId} counters diverge: claimed streakAfter=${cs} confirmingUsed=${cc}, recomputed streakAfter=${streakAfter} confirmingUsed=${confirmingUsed}`);
      }
    } else if (kind === "boundary" && (cs !== null || cc !== null)) {
      divergences.push(`boundary ${recId} partial cache claim (one counter present)`);
    }
  }
  return { suf: { ...suf }, confirmingUsed, hasCandidate, streakAfter, divergences };
}

/* ============================ digests (owner-approved preimages) ============================ */

export const INPUTS_DIGEST_PREIMAGE = "tre-inputs-digest/1\n" as const;
export const PARTITION_DIGEST_PREIMAGE = "tre-partition-digest/1\n" as const;

/** inputsDigest = sha256("tre-inputs-digest/1\n" + canonical ordered
 *  [recordId, disposition] pairs of evaluated inputs at cutoff).
 *  Pairs are (recordId, dispositionString) in evaluated order;
 *  duplicate (id, disposition) pairs refuse (a forked input set). */
export function inputsDigestOf(pairsIn: readonly (readonly [string, string])[]): string | null {
  const pairs = snapArr(pairsIn);
  if (pairs === null) return null;
  const canon: [string, string][] = [];
  const seen = new Set<string>();
  for (const p0 of pairs) {
    const p = snapArr(p0);
    if (p === null || p.length !== 2) return null;
    const [id, disp] = p as [unknown, unknown];
    if (typeof id !== "string" || id === "" || typeof disp !== "string" || disp === "") return null;
    const key = `${id}\u0000${disp}`;
    if (seen.has(key)) return null;
    seen.add(key);
    canon.push([id, disp]);
  }
  try {
    const body = canonicalValue({ pairs: canon } as unknown as Record<string, unknown>);
    return createHash("sha256").update(INPUTS_DIGEST_PREIMAGE + body, "utf8").digest("hex");
  } catch { return null; }
}

/** partitionDigest = sha256("tre-partition-digest/1\n" + canonical
 *  bytes of the referenced persisted partition record). The record
 *  must be the EXACT persisted object (snapshot fields in canonical
 *  key order — canonicalValue sorts). */
export function partitionDigestOf(recordIn: unknown): string | null {
  const o = snapObj(recordIn);
  if (o === null) return null;
  // snapshot recursively one level for nested plain data (groups arrays
  // of plain objects) — canonicalValue walks values; hostile nested
  // carriers throw there and refuse here.
  try {
    const body = canonicalValue(o as Record<string, unknown>);
    return createHash("sha256").update(PARTITION_DIGEST_PREIMAGE + body, "utf8").digest("hex");
  } catch { return null; }
}

/* ============================ seam verification ============================ */

export interface SeamRefs {
  readonly admitRecordId: string;
  readonly closedRecordId: string;
  readonly partitionRecordId: string;
  readonly admission: { readonly decision: "admitted" | "denied"; readonly reasons: readonly string[] };
  readonly unknownSpend: { readonly state: "resolved" | "unresolved"; readonly evidenceRefs: readonly string[] };
  readonly unknownElapsed: { readonly state: "resolved" | "unresolved"; readonly evidenceRefs: readonly string[] };
  readonly quarantine: { readonly state: "none" | "standing"; readonly evidenceRefs: readonly string[] };
  readonly bootIdAtClose: string;
  readonly monoMsAtClose: number;
  readonly bootIdAtBoundary: string;
  readonly monoMsAtBoundary: number;
}

export interface SeamPrefixRecord {
  readonly id: string;
  readonly kind: string;
  /** G4: admit/closed phases share kind "cycle" — phase binds the seam */
  readonly phase?: string | null;
  readonly cycle: number | null;
  readonly episodeId: string | null;
}

export type SeamVerdict =
  | { readonly ok: true; readonly unknownSpend: boolean; readonly unknownElapsed: boolean; readonly quarantineStanding: boolean; readonly admitted: boolean }
  | { readonly ok: false; readonly fails: readonly string[] };

/**
 * Verify seam claims against prefix records (never trust the
 * booleans): every ref resolves in-prefix, same episode, same cycle
 * (admit/closed/partition); admission evidence refs resolve;
 * unknown/quarantine states require their evidence refs to resolve
 * (an "unresolved" claim with no evidence is itself unverifiable —
 * fail closed: treated as unresolved WITH the ref failure recorded;
 * a "resolved"/"none" claim needs no refs but any refs given must
 * resolve). Boot samples: mono ordering is checked at build time.
 */
export function verifySeam(
  seamIn: unknown,
  prefixIn: readonly SeamPrefixRecord[],
  episodeIdIn: unknown,
  cycleIn: unknown,
): SeamVerdict {
  const fails: string[] = [];
  const seam = snapObj(seamIn);
  const prefixArr = snapArr(prefixIn);
  const episodeId = str(episodeIdIn);
  const cycle = num(cycleIn);
  if (seam === null || prefixArr === null || episodeId === null || cycle === null || cycle < 0) {
    return { ok: false, fails: ["seam/prefix/episode/cycle unreadable or invalid (hostile)"] };
  }
  const byId = new Map<string, SeamPrefixRecord>();
  for (const r0 of prefixArr) {
    const o = snapObj(r0);
    if (o === null || typeof o.id !== "string" || typeof o.kind !== "string") { fails.push("prefix record unreadable"); continue; }
    if (byId.has(o.id)) fails.push(`prefix duplicate id ${o.id} (shadowing refused)`);
    byId.set(o.id, {
      id: o.id, kind: o.kind, phase: typeof o.phase === "string" ? o.phase : null,
      cycle: typeof o.cycle === "number" && Number.isSafeInteger(o.cycle) ? o.cycle : null,
      episodeId: typeof o.episodeId === "string" ? o.episodeId : null,
    });
  }
  const resolve = (id: unknown, label: string, needCycle: boolean, expectKind?: string): boolean => {
    const s = str(id);
    if (s === null) { fails.push(`${label} ref malformed`); return false; }
    const rec = byId.get(s);
    if (rec === undefined) { fails.push(`${label} ${s} not in prefix`); return false; }
    if (rec.episodeId !== episodeId) { fails.push(`${label} ${s} episode ${String(rec.episodeId)} != ${episodeId}`); return false; }
    if (needCycle && rec.cycle !== cycle) { fails.push(`${label} ${s} cycle ${String(rec.cycle)} != ${cycle}`); return false; }
    // W1-A: a ref resolving to the WRONG KIND does not support the claim.
    // G4: cycle admit/closed share kind "cycle" — phase binds them.
    if (expectKind !== undefined) {
      const kindOk = rec.kind === expectKind ||
        (expectKind === "cycle-admit" && rec.kind === "cycle" && rec.phase === "admit") ||
        (expectKind === "closed" && rec.kind === "cycle" && rec.phase === "closed");
      if (!kindOk) { fails.push(`${label} ${s} kind ${rec.kind}${rec.phase ? "/" + rec.phase : ""} != ${expectKind}`); return false; }
    }
    return true;
  };
  const resolveList = (v: unknown, label: string): void => {
    const arr = snapArr(v);
    if (arr === null) { fails.push(`${label} refs unreadable`); return; }
    for (const id of arr) resolve(id, label, false);
  };
  resolve(seam.admitRecordId, "admit", true, "cycle-admit");
  resolve(seam.closedRecordId, "closed", true, "closed");
  resolve(seam.partitionRecordId, "partition", true, "partition");
  const adm = snapObj(seam.admission);
  let admitted = false;
  if (adm === null || (adm.decision !== "admitted" && adm.decision !== "denied")) {
    fails.push("admission claim malformed");
  } else {
    admitted = adm.decision === "admitted";
    resolveList(adm.reasons, "admission-reason");
  }
  const probe = (label: string, expectState: string): boolean => {
    const o = snapObj(seam[label]);
    if (o === null || typeof o.state !== "string") { fails.push(`${label} claim malformed`); return true; }
    const refs = snapArr(o.evidenceRefs);
    if (refs === null) { fails.push(`${label} evidenceRefs unreadable`); return true; }
    for (const id of refs) resolve(id, `${label}-evidence`, false);
    // W1-C: a RESOLVED/"none" claim with NO evidence is vacuous —
    // "resolved" must be supported by at least one resolving ref.
    // (An UNRESOLVED claim needs no refs: unknown is the safe state.)
    // claiming-known = the claim asserts resolved (the OPPOSITE of
    // the unknown-state expectState "unresolved") — spend/elapsed
    // resolution is a POSITIVE fact needing evidence refs.
    // Quarantine "none" is the ABSENCE of a standing record — the
    // default, provable by absence, needing no refs (W1 fixture
    // adjudication: honest seams carry quarantine none + []).
    const claimingKnown = expectState === "unresolved" && o.state !== expectState;
    if (claimingKnown && refs.length === 0) {
      fails.push(`${label} claims ${String(o.state)} with no evidence (vacuous)`);
      return true;
    }
    // W1-D: report the CLAIMED state faithfully — "unresolved" =>
    // unknown=true; "resolved" => false; "standing" => true;
    // "none" => false. A state outside {expectState, its opposite}
    // is malformed.
    if (o.state === expectState) return expectState === "unresolved" || expectState === "standing";
    if (o.state === (expectState === "unresolved" ? "resolved" : expectState === "standing" ? "none" : "unresolved")) return !(expectState === "unresolved" || expectState === "standing");
    fails.push(`${label} state ${o.state} outside closed set`);
    return true;
  };
  const unknownSpend = probe("unknownSpend", "unresolved");
  const unknownElapsed = probe("unknownElapsed", "unresolved");
  const quarantineStanding = probe("quarantine", "standing");
  if (fails.length > 0) return { ok: false, fails };
  return { ok: true, unknownSpend, unknownElapsed, quarantineStanding, admitted };
}

/* ============================ verdict ============================ */

export type VerdictKind = "continue" | "converged" | "needs-owner" | "budget-exhausted";

export interface VerdictInputs {
  readonly policy: ConvergencePolicy;
  readonly roundKind: RoundKind | "legacy";
  readonly state: RecurrenceState;
  readonly cleanliness: Pick<CleanlinessResult, "clean" | "needsOwnerReasons">;
  readonly admitted: boolean;
}

/**
 * Verdict precedence (pinned matrix): nextCycleRequired :=
 * (streakAfter < requiredStreak(roundKind)) OR needsOwnerReasons
 * non-empty. Legacy current round NEVER converges (barrier: streak
 * insufficient by definition — surfacing as needs-owner condition
 * via the caller adding it; here legacy forces insufficient).
 */
export function decideVerdict(inp: VerdictInputs): { verdict: VerdictKind; streakAfter: number; confirmingUsed: number; nextCycleRequired: boolean } {
  const snap = snapObj(inp);
  if (snap === null) return { verdict: "budget-exhausted", streakAfter: 0, confirmingUsed: 0, nextCycleRequired: true };
  const rk = snap.roundKind as RoundKind | "legacy";
  const state = inp.state;
  const streakAfter = typeof state?.streakAfter === "number" && Number.isSafeInteger(state.streakAfter) ? state.streakAfter : 0;
  const confirmingUsed = typeof state?.confirmingUsed === "number" && Number.isSafeInteger(state.confirmingUsed) ? state.confirmingUsed : -1;
  const needsOwner = ((inp.cleanliness?.needsOwnerReasons ?? []).length > 0);
  const required = rk === "legacy" ? Number.POSITIVE_INFINITY : requiredStreak(inp.policy, rk);
  const streakInsufficient = !(streakAfter >= required);
  const nextCycleRequired = streakInsufficient || needsOwner;
  const admitted = inp.admitted === true;
  let verdict: VerdictKind;
  if (!nextCycleRequired) verdict = "converged";
  else if (!admitted) verdict = "budget-exhausted";
  else if (needsOwner) verdict = "needs-owner";
  else verdict = "continue";
  return { verdict, streakAfter, confirmingUsed: Math.max(confirmingUsed, 0) === confirmingUsed ? confirmingUsed : 0, nextCycleRequired };
}

/* ============================ boundary builder ============================ */

export interface BoundaryBuildInputs {
  readonly id: string;
  readonly ts: number;
  readonly episodeId: string;
  readonly cycle: number;
  readonly policy: ConvergencePolicy;
  readonly policyRevision: number;
  readonly policyDigest: string;
  readonly partitionRecord: unknown;
  readonly partitionRecordId: string;
  readonly cleanliness: CleanlinessResult;
  readonly state: RecurrenceState;
  readonly roundKind: RoundKind | "legacy";
  readonly roundManifest: AuditorManifestRecord | null;
  readonly seam: unknown;
  readonly seamPrefix: readonly SeamPrefixRecord[];
  readonly admitted: boolean;
  readonly bootIdAtClosed: string;
  readonly monoMsAtClosed: number;
  readonly bootIdAtBoundary: string;
  readonly monoMsAtBoundary: number;
  readonly evaluatedInputs: readonly (readonly [string, string])[];
  readonly foldSummary?: CycleBoundaryRecord["foldSummary"];
  readonly implementerFamily: string;
  readonly roundFamilies: readonly string[];
  readonly completionRecordIds: readonly string[];
  readonly openBlockers: readonly string[];
}

export type BoundaryBuildResult =
  | { readonly status: "built"; readonly boundary: CycleBoundaryRecord; readonly verdict: ConvergenceVerdictRecord; readonly inputsDigest: string; readonly partitionDigest: string }
  | { readonly status: "refused"; readonly fails: readonly string[] };

/**
 * Build the cycle-boundary + convergence-verdict pair (PURE — the
 * caller appends; G3-5 owns the transaction). Refuses (never
 * builds) on: hostile Snapshot, seam forgery/unresolvable refs,
 * partition missing/out-of-prefix/cross-cycle, boot-sample
 * inconsistency under one boot id, counter divergence vs the
 * recurrence, legacy-current-round convergence claims (verdict
 * still builds as needs-owner/budget-exhausted — legacy NEVER
 * converges, enforced by decideVerdict), missing foldSummary
 * post-activation is the CALLER's append-time gate (§14.12.4b R1/R2
 * resolution lives with the prefix policy lineage — here: if
 * foldSummary is supplied it must be version 1-shaped; omission is
 * recorded as absent, replay-side legacy test decides).
 */
export function buildBoundary(inpIn: BoundaryBuildInputs): BoundaryBuildResult {
  const fails: string[] = [];
  const inp = snapObj(inpIn);
  if (inp === null) return { status: "refused", fails: ["inputs unreadable (hostile)"] };
  const cycle = num(inp.cycle);
  const episodeId = str(inp.episodeId);
  const id = str(inp.id);
  const ts = num(inp.ts);
  if (cycle === null || cycle < 0 || episodeId === null || id === null || ts === null || ts < 0) {
    return { status: "refused", fails: ["envelope (id/ts/episodeId/cycle) invalid"] };
  }
  const policySnap = snapObj(inp.policy);
  if (policySnap === null) return { status: "refused", fails: ["policy unreadable (hostile)"] };
  // partition digest + referential check
  const partDigest = partitionDigestOf(inp.partitionRecord);
  if (partDigest === null) fails.push("partition record unreadable (missing/hostile)");
  const prefixArr = snapArr(inp.seamPrefix);
  if (prefixArr === null) fails.push("seam prefix unreadable");
  const partRec = prefixArr !== null ? prefixArr.map((r) => snapObj(r)).find((o) => o !== null && o.id === inp.partitionRecordId) : undefined;
  if (partRec === undefined || partRec === null) fails.push(`partition record ${String(inp.partitionRecordId)} not in prefix`);
  else {
    if (partRec.episodeId !== episodeId) fails.push("partition record episode mismatch");
    if (partRec.cycle !== cycle) fails.push("partition record cross-cycle");
  }
  // seam verification
  const seamV = verifySeam(inp.seam, (prefixArr ?? []) as SeamPrefixRecord[], episodeId, cycle);
  if (!seamV.ok) fails.push(...seamV.fails.map((f) => `seam: ${f}`));
  // boot samples (boundary's own sample is supplied by the builder caller)
  const bootClosed = str(inp.bootIdAtClosed);
  const bootBoundary = str(inp.bootIdAtBoundary);
  const monoClosed = num(inp.monoMsAtClosed);
  const monoBoundary = num(inp.monoMsAtBoundary);
  if (bootClosed === null || bootBoundary === null || monoClosed === null || monoBoundary === null || monoClosed < 0 || monoBoundary < 0) {
    fails.push("boot/monotonic samples invalid");
  }
  let finalizationTailMs: number | null = null;
  if (bootClosed !== null && bootBoundary !== null &&
      (bootClosed === UNPROVEN_BOOT_ID || bootBoundary === UNPROVEN_BOOT_ID)) {
    // The sentinel names absent evidence. It is not a comparable boot
    // identity, so no tail can be derived from equal sentinels.
    finalizationTailMs = null;
  } else if (bootClosed !== null && bootClosed === bootBoundary && monoClosed !== null && monoBoundary !== null) {
    if (monoBoundary < monoClosed) fails.push("monoMsAtBoundary < monoMsAtClosed under one boot id (clock-domain)");
    else finalizationTailMs = monoBoundary - monoClosed;
  }
  // foldSummary shape (if supplied): version 1, sorted unique warnings
  const fs = inp.foldSummary as CycleBoundaryRecord["foldSummary"] | undefined;
  if (fs !== undefined) {
    const fso = snapObj(fs);
    if (fso === null || fso.foldSummaryVersion !== 1 || !Array.isArray(fso.warnings)) fails.push("foldSummary malformed (version/shape)");
    else {
      const seen = new Set<string>();
      let prevKey = "";
      for (const w0 of fso.warnings as unknown[]) {
        const w = snapObj(w0);
        if (w === null || typeof w.warning !== "string" || typeof w.streamKey !== "string" || !Array.isArray(w.markerIdentities)) { fails.push("foldSummary warning malformed"); break; }
        const key = `${w.warning}\u0000${w.streamKey}`;
        if (seen.has(key)) { fails.push("foldSummary duplicate (warning,streamKey)"); break; }
        seen.add(key);
        if (key < prevKey) { fails.push("foldSummary warnings unsorted"); break; }
        prevKey = key;
      }
    }
  }
  // counter divergence vs recurrence (state already folded by caller
  // INCLUDING this boundary's event — recompute compare happens in
  // foldStreakStream divergences; a divergence refuses the build)
  const state = inp.state as RecurrenceState | undefined;
  if (state === undefined || state === null || typeof state !== "object") fails.push("recurrence state missing");
  else if ((state.divergences?.length ?? 0) > 0) fails.push(`counter divergence: ${(state.divergences ?? []).join("; ")}`);
  const inputsDig = inputsDigestOf((inp.evaluatedInputs ?? []) as readonly (readonly [string, string])[]);
  if (inputsDig === null) fails.push("evaluated inputs malformed (duplicate/malformed pairs)");
  if (fails.length > 0) return { status: "refused", fails };

  const cleanliness = inp.cleanliness as CleanlinessResult;
  const decision = decideVerdict({
    policy: inp.policy as ConvergencePolicy,
    roundKind: inp.roundKind as RoundKind | "legacy",
    state: state as RecurrenceState,
    cleanliness,
    admitted: seamV.ok === true ? seamV.admitted : (inp.admitted === true),
  });
  const policyRevision = num(inp.policyRevision);
  const policyDigest = str(inp.policyDigest);
  if (policyRevision === null || policyRevision < 1 || policyDigest === null) {
    return { status: "refused", fails: ["policyRevision/policyDigest invalid"] };
  }
  const boundary: CycleBoundaryRecord = {
    schema: "tre-supervisor/1", id, ts, episodeId,
    kind: "cycle-boundary", cycle,
    policyRevision, policyDigest,
    streakAfter: decision.streakAfter,
    confirmingUsed: decision.confirmingUsed,
    admissionEvidenceIds: (() => {
      const a = snapObj(inp.seam);
      const adm = a !== null ? snapObj(a.admission) : null;
      const refs = adm !== null ? snapArr(adm.reasons) : null;
      return refs !== null ? (refs.filter((x): x is string => typeof x === "string")) : [];
    })(),
    partitionSnapshotId: String(inp.partitionRecordId),
    bootIdAtBoundary: bootBoundary!, bootIdAtClosed: bootClosed!,
    monoMsAtBoundary: monoBoundary!,
    finalizationTailMs,
    ...(fs !== undefined ? { foldSummary: fs } : {}),
  };
  const verdict: ConvergenceVerdictRecord = {
    schema: "tre-supervisor/1", id: `${id}-verdict`, ts, episodeId,
    kind: "convergence-verdict", cycle, boundaryId: id,
    streakAfter: decision.streakAfter, confirmingUsed: decision.confirmingUsed,
    verdict: decision.verdict,
    implementerFamily: typeof inp.implementerFamily === "string" ? inp.implementerFamily : "",
    roundFamilies: [...((snapArr(inp.roundFamilies) ?? []).filter((x): x is string => typeof x === "string"))],
    completionRecordIds: [...((snapArr(inp.completionRecordIds) ?? []).filter((x): x is string => typeof x === "string"))],
    openBlockers: [...((snapArr(inp.openBlockers) ?? []).filter((x): x is string => typeof x === "string"))],
    partitionDigest: partDigest!, inputsDigest: inputsDig!,
  };
  void sha256Hex;
  return { status: "built", boundary, verdict, inputsDigest: inputsDig!, partitionDigest: partDigest! };
}
