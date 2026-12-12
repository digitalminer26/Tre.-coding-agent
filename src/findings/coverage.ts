/**
 * §14.13.4a coverage fold: per-dispatch provider-coverage proof.
 *
 * callUniverse = every callId in the dispatch's prefix (including
 * intent-open calls never started). Projected to logicalOps (one
 * element per retry lineage, identity = head idempotencyKey or
 * head callId). Winner model (v36 cycle-43): exactly one WINNER
 * per lineage — an `issued` member if any (at most one), else the
 * chronologically LAST settled member; every earlier
 * proven-not-issued member is a NEGATIVE ANTECEDENT (usage 0,
 * never rewritten); every other non-winner must be
 * superseded-attempt. A second no-call (two closing attestations)
 * is ambiguous => coverage false.
 *
 * Coverage TRUE iff (a) every logicalOp is in issuedSet (winner
 * settled issued WITH ledgered provider request) or provenNoCall
 * (settled no-call/proven-not-issued on INDEPENDENT evidence —
 * local attestation only when NO attempt entered call-started),
 * (b) issuedSet ledger equals the provider's observed session set
 * (set-equality against the injected provider query — a query
 * that cannot be shown COMPLETE proves nothing), (c) no logicalOp
 * outside both sets, (d) every superseded attempt belongs to a
 * valid settled linear lineage satisfying (a)–(c).
 *
 * Zero-call dispatches (empty universe) are covered ONLY by a
 * zero-call-closure attestation whose evidence is a COMPLETE
 * provider session listing showing zero requests, or the
 * log-before-socket fence's complete window coverage.
 *
 * Pure over snapshotted facts; the provider query is an injected
 * door returning { complete, requestIds } — incomplete/null
 * refuses coverage (never vacuous).
 */
import type { IntentPhaseRecord, ZeroCallClosureRecord } from "./records.js";
import { isOutcome } from "./call-ledger.js";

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

export interface ProviderSessionQuery {
  /** provider session listing for the dispatch window */
  querySession(sessionId: string): { readonly complete: boolean; readonly requestIds: readonly string[] } | null;
}

export interface CoverageFacts {
  readonly dispatchId: string;
  readonly sessionId: string;
  readonly phases: readonly IntentPhaseRecord[];
  /** callIds with a ledgered provider request (content-addressed) */
  readonly ledgeredCallIds: ReadonlySet<string>;
  /** callIds with independent negative evidence (provider/fence) */
  readonly independentNegative: ReadonlySet<string>;
  readonly zeroCallClosures: readonly ZeroCallClosureRecord[];
  /** zero-call evidence proof: provider listing complete+empty, or fence window */
  readonly zeroCallProof: { readonly kind: "provider-listing" | "fence-window"; readonly complete: boolean } | null;
}

export interface CoverageResult {
  readonly covered: boolean;
  readonly detail: string;
  readonly logicalOps: readonly string[];
  readonly winnerByLineage: Readonly<Record<string, string>>;
}

interface CallInfo {
  callId: string;
  attemptNumber: number;
  idempotencyKey: string | null;
  requestDigest: string;
  started: boolean;
  settledOutcome: string | null;
  retryOfCallId: string | null;
  order: number;
}

function collectCalls(phasesIn: unknown): CallInfo[] | null {
  const arr = snapArr(phasesIn);
  if (arr === null) return null;
  const byId = new Map<string, CallInfo>();
  let order = 0;
  for (const p0 of arr) {
    const o = snapObj(p0);
    if (o === null || typeof o.callId !== "string") return null;
    order++;
    let cur = byId.get(o.callId);
    if (cur === undefined) {
      cur = {
        callId: o.callId, attemptNumber: typeof o.attemptNumber === "number" ? o.attemptNumber : -1,
        idempotencyKey: typeof o.idempotencyKey === "string" ? o.idempotencyKey : null,
        requestDigest: typeof o.requestDigest === "string" ? o.requestDigest : "",
        started: false, settledOutcome: null, retryOfCallId: null, order,
      };
      byId.set(o.callId, cur);
    }
    if (o.phase === "call-started") cur.started = true;
    if (o.phase === "call-settled") {
      if (cur.settledOutcome !== null && cur.settledOutcome !== o.outcome) return null; // conflicting settlements: malformed set
      cur.settledOutcome = typeof o.outcome === "string" ? o.outcome : cur.settledOutcome;
    }
    if (typeof o.retryOfCallId === "string") cur.retryOfCallId = o.retryOfCallId;
  }
  return [...byId.values()];
}

/** Lineage grouping: transitive retryOfCallId closure; linear chain
 *  (no branch: two calls with same retryOfCallId => malformed). */
function lineagesOf(calls: CallInfo[]): Map<string, CallInfo[]> | null {
  const byId = new Map(calls.map((c) => [c.callId, c]));
  const childOf = new Map<string, string>(); // parent -> child (linearity)
  for (const c of calls) {
    if (c.retryOfCallId !== null) {
      if (childOf.has(c.retryOfCallId)) return null; // branch: two retries of one call
      childOf.set(c.retryOfCallId, c.callId);
    }
  }
  const rootOf = (c: CallInfo): string => {
    const seen = new Set<string>([c.callId]);
    let cur: CallInfo = c;
    while (cur.retryOfCallId !== null) {
      if (seen.has(cur.retryOfCallId)) return ""; // cycle marker
      seen.add(cur.retryOfCallId);
      const parent = byId.get(cur.retryOfCallId);
      if (parent === undefined) return ""; // dangling: treat as own root (malformed handled by caller checks)
      cur = parent;
    }
    return cur.callId;
  };
  const groups = new Map<string, CallInfo[]>();
  for (const c of calls) {
    const root = rootOf(c);
    if (root === "") return null;
    const list = groups.get(root) ?? [];
    list.push(c); groups.set(root, list);
  }
  return groups;
}

/** Winner per lineage: the issued member if any (at most one);
 *  else the chronologically LAST settled member. Returns null on
 *  ambiguity (two issued, two no-call closing attestations beyond
 *  antecedents, unsettled lineage). */
function winnerOf(members: CallInfo[]): { winner: CallInfo; antecedents: CallInfo[] } | null {
  const settled = members.filter((m) => m.settledOutcome !== null);
  if (settled.length !== members.length) return null; // unsettled member: lineage not fully settled
  const issued = settled.filter((m) => m.settledOutcome === "issued");
  if (issued.length > 1) return null; // double charge
  if (issued.length === 1) {
    const winner = issued[0]!;
    const others = settled.filter((m) => m !== winner);
    // non-winners: proven-not-issued (antecedent, any position) or superseded-attempt ONLY
    for (const o of others) {
      if (o.settledOutcome !== "proven-not-issued" && o.settledOutcome !== "superseded-attempt") return null;
    }
    return { winner, antecedents: others.filter((o) => o.settledOutcome === "proven-not-issued") };
  }
  // no issued: winner = last settled; others antecedent(pni)/superseded only;
  // a second no-call closing attestation is ambiguous => refusal
  const sorted = [...settled].sort((a, b) => a.order - b.order);
  const winner = sorted[sorted.length - 1]!;
  let noCallCount = 0;
  for (const o of settled) {
    if (o === winner) { if (o.settledOutcome === "no-call") noCallCount++; continue; }
    if (o.settledOutcome === "no-call") noCallCount++;
    else if (o.settledOutcome !== "proven-not-issued" && o.settledOutcome !== "superseded-attempt") return null;
  }
  if (noCallCount > 1) return null;
  return { winner, antecedents: settled.filter((o) => o.settledOutcome === "proven-not-issued") };
}

export function evaluateCoverage(
  factsIn: CoverageFacts,
  provider: ProviderSessionQuery | null,
): CoverageResult {
  const facts = snapObj(factsIn);
  const fail = (detail: string, logicalOps: string[] = []): CoverageResult =>
    ({ covered: false, detail, logicalOps, winnerByLineage: {} });
  if (facts === null) return fail("facts unreadable (hostile)");
  const calls = collectCalls(facts.phases);
  if (calls === null) return fail("phase records unreadable/conflicting (hostile)");
  const dispatchId = str(facts.dispatchId);
  const sessionId = str(facts.sessionId);
  if (dispatchId === null || sessionId === null) return fail("dispatchId/sessionId malformed");
  const ledgered = facts.ledgeredCallIds instanceof Set ? facts.ledgeredCallIds : new Set<string>();
  const independent = facts.independentNegative instanceof Set ? facts.independentNegative : new Set<string>();

  // zero-call dispatch: covered ONLY by closure attestation + proof
  if (calls.length === 0) {
    const closures = snapArr(facts.zeroCallClosures) ?? [];
    const hasClosure = closures.some((c) => snapObj(c)?.dispatchId === dispatchId);
    const proof = snapObj(facts.zeroCallProof);
    const proofOk = proof !== null && proof.complete === true &&
      (proof.kind === "provider-listing" || proof.kind === "fence-window");
    if (!hasClosure) return fail("zero-call dispatch without closure attestation (vacuous coverage refused)");
    if (!proofOk) return fail("zero-call closure without complete proof (provider listing/fence window)");
    // (astra review) The proof claim alone never suffices: the
    // provider door must corroborate — complete AND empty. A null,
    // incomplete, throwing, or nonempty listing refuses (a nonempty
    // listing proves calls exist; it can never prove zero-call).
    // Fence-window claims have no provider listing to corroborate
    // against and keep the claim-only path.
    if (proof?.kind === "provider-listing") {
      if (provider === null) return fail("zero-call provider-listing proof without provider door (unprovable)");
      let observed: { complete: boolean; requestIds: readonly string[] } | null;
      try { observed = provider.querySession(sessionId); }
      catch { return fail("provider session query threw (unprovable)"); }
      if (observed === null || observed.complete !== true) return fail("provider session query incomplete (proves nothing)");
      if (observed.requestIds.length > 0) return fail(`provider listing nonempty (${observed.requestIds.length} requests) contradicts zero-call proof`);
    }
    return { covered: true, detail: "zero-call closure proven", logicalOps: [], winnerByLineage: {} };
  }

  const groups = lineagesOf(calls);
  if (groups === null) return fail("malformed lineage (branch/cycle/dangling)");

  const logicalOps: string[] = [];
  const winnerByLineage: Record<string, string> = {};
  const issuedSet = new Set<string>();
  const provenNoCall = new Set<string>();
  for (const [rootId, members] of groups) {
    const head = members.find((m) => m.callId === rootId)!;
    const opId = head.idempotencyKey ?? head.callId;
    logicalOps.push(opId);
    // lineage digest uniformity (byte-identical request semantics)
    const digests = new Set(members.map((m) => m.requestDigest));
    if (digests.size > 1) return fail(`lineage ${opId} request digest divergence`, logicalOps);
    const w = winnerOf(members);
    if (w === null) return fail(`lineage ${opId} has no valid winner (unsetteled/double-charge/ambiguous)`, logicalOps);
    winnerByLineage[opId] = w.winner.callId;
    const anyStarted = members.some((m) => m.started);
    if (w.winner.settledOutcome === "issued") {
      if (!ledgered.has(w.winner.callId)) return fail(`lineage ${opId} winner issued without ledgered request`, logicalOps);
      issuedSet.add(winnerKey(w.winner));
    } else if (w.winner.settledOutcome === "no-call" || w.winner.settledOutcome === "proven-not-issued") {
      // local attestation suffices ONLY when no attempt entered call-started
      const hasIndependent = [...independent].some((id) => members.some((m) => m.callId === id));
      if (anyStarted && !hasIndependent) {
        return fail(`lineage ${opId} negative settlement without independent evidence (local attestation insufficient after call-started)`, logicalOps);
      }
      if (!anyStarted && !hasIndependent && independent.size === 0 && members.some((m) => independent.has(m.callId)) === false) {
        // no-call with no evidence at all is not derivable (v9 c7-M5)
        return fail(`lineage ${opId} no-call without independent evidence`, logicalOps);
      }
      provenNoCall.add(winnerKey(w.winner));
    } else {
      return fail(`lineage ${opId} winner outcome ${String(w.winner.settledOutcome)} not issued/no-call/pni`, logicalOps);
    }
  }
  // (c) every logicalOp accounted
  // (set-equality (b) against provider session)
  if (provider === null) return fail("provider session query unavailable (coverage unprovable)", logicalOps);
  let observed: { complete: boolean; requestIds: readonly string[] } | null;
  try { observed = provider.querySession(sessionId); }
  catch { return fail("provider session query threw (unprovable)", logicalOps); }
  if (observed === null || observed.complete !== true) {
    return fail("provider session query incomplete (proves nothing)", logicalOps);
  }
  const observedSet = new Set(observed.requestIds);
  for (const id of issuedSet) if (!observedSet.has(id)) return fail(`issued request ${id} absent from provider session (set-equality)`, logicalOps);
  for (const id of observedSet) if (!issuedSet.has(id)) return fail(`provider observed request ${id} not in issuedSet (set-equality)`, logicalOps);
  return { covered: true, detail: "coverage proven (a-d + set-equality)", logicalOps, winnerByLineage };
}

function winnerKey(c: CallInfo): string {
  return c.idempotencyKey ?? c.callId;
}
