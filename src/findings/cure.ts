/**
 * findings/cure.ts — g1-implementation-mapping STEP 8 (NDR-u / NDR-v
 * cure half; docs/11 §14.10.3 cure entries; .tre/implement-audit/
 * g1s8cure/plan.md clause tables B–F).
 *
 * Three faces of the two-phase residual-cure protocol live here:
 *  1. the REAL `CureGateProtocolIfc` (step-1 seam) behind which the
 *     step-7 `recovery.ts#completeOwedCureGates` sweep ran on fakes —
 *     the differential test lands alongside (clause X-4);
 *  2. phase-1 confirmation validation of `residual-cure` acts
 *     (commitment pair, deterministic `reproDigestOrNull` rule,
 *     pair uniqueness) — clause table C;
 *  3. phase-2 settlement construction (the §14.10.3 SINGLE evidence
 *     check: the three conjuncts b1/b2/b3 for accepted-fix, the
 *     bound-claim vector for fresh-finding-cycle) plus cancellation
 *     validation — clause tables D–E.
 *
 * Contract-island posture (same as every G1 module): git and the
 * evidence filesystem are reached ONLY through the two injected
 * interfaces below (`AncestryWalkIfc`, `EvidenceContentIfc`); the
 * production caller ships the real adapters (out of G1 scope, same
 * posture as the G2-gate stub). No local digest is ever
 * re-implemented: every repro-definition digest goes through
 * `fold.ts#reproDigestOf` (v30 one-operation fold), every canonical
 * digest through `fold.ts#digestOf`.
 *
 * Q1 model (owner checklist §G-Q1, accepted by default): there is NO
 * separate confirmation record — the owner-act record durable in the
 * validated prefix IS the confirmation (§14.10.3 "at CONFIRMATION the
 * supervisor appends the gate" reads append(act) → append(gate)).
 */

import { createHash, randomBytes } from "node:crypto";
import {
  ENVELOPE_SCHEMA,
  type AncestryWitness,
  type CureGate,
  type CureGateProtocolIfc,
  type CurePreimage,
  type CurePreimageAcceptedFix,
  type CurePreimageFreshFindingCycle,
  type CureRoute,
  type ResidualCurePayload,
  type ResidualCureSettlement,
  cureSettlementId,
  isCureGateNonce,
  isSettlementWitnessValid,
  isSha256Hex,
  isUlid,
} from "./records.js";
import { digestOf, reproDigestOf } from "./fold.js";
import { mintUlid } from "./intake.js";

/* ========================= refusal errors =========================== */

/** Declarative `cure-*` diagnostic family (precedent:
 * `cure-unknown-act` etc. — JSDoc-only codes, NOT a TS enum, per the
 * FILING_REFUSAL_CODE_CLOSED_SET family scope note). Every refusal
 * here carries one of: `cure-unknown-act`, `cure-not-a-cure-act`,
 * `cure-already-cancelled`, `cure-already-settled`,
 * `cure-gate-exists`, `cure-commitment-malformed`,
 * `cure-commitment-digest-mismatch`, `cure-repro-binding`,
 * `cure-forked`, `cure-settlement-evidence`. */
export class CureRefusalError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "CureRefusalError";
  }
}

/** A failed git-ancestry walk is NOT a refusal — it is a FAILED
 * CLOSED outcome: no settlement, no witness (clause P2-4 / TA-3).
 * Thrown distinctly so the caller never mistakes it for a malformed
 * request (the act stays in its current state; evidence may arrive
 * later — settlement remains owed by evidence, never supervisor
 * effort, clause P2-11). */
export class AncestryUnverifiableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AncestryUnverifiableError";
  }
}

/* ================ injected adapters (contract islands) ============== */

/** TA-3 (b1): the ONE git contact point. The production adapter
 * walks the pinned lineage ONCE against the artifact store; missing
 * / pruned / unverifiable closure answers "fail" (fail closed — the
 * settlement builder produces NO record and NO witness, clause P2-4).
 * The walk is never re-run at replay: replay consumes the durable
 * `ancestryWitness` and never touches git (clause P2-10). */
export interface AncestryWalkIfc {
  walk(
    executedArtifactDigest: string,
    expectedFixBaseline: string,
  ): "ancestor-proper" | "fail";
}

/** The durable evidence CONTENT NAMED BY a gated run's
 * `runEvidenceRef` (clause G-7 / Q3): `cureGateOk` runs the nonce
 * substring test over THIS content, never over the reference string.
 * `null` (unreadable/absent) fails closed — no settlement. */
export interface EvidenceContentIfc {
  content(runEvidenceRef: string): string | null;
}

/** The append face (clause G-6). `appendGate`/`appendSettlement`
 * return ONLY after durability is established (s5log ack semantics:
 * one pass, one fsync, ack gated on the sync). Failure contract:
 *  - an error that positively establishes NO bytes on disk MUST be a
 *    plain Error (pre-mutation refusals — validate-before-repair
 *    class);
 *  - a failure that CANNOT positively establish no-write (post-write
 *    / fsync / transport-unknown) MUST be
 *    `CureAppendIndeterminateError`. cure.ts never downgrades an
 *    indeterminate failure to definite, and the step-7 sweep treats
 *    EVERY exception as the append face it may be (V-g9 / P-APPENDFAIL
 *    halt) — this module only owes the honest typing. */
export class CureAppendIndeterminateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CureAppendIndeterminateError";
  }
}

export interface CureAppendIfc {
  /** durable-on-return; see failure contract above */
  append(record: CureGate | ResidualCureSettlement): void;
}

/* ===================== prefix index (pure) ========================== */

/** The minimum structural view of a validated+repaired prefix record
 * the cure state-fold consumes (append order is the array order —
 * S5 truth). Kept structural so the index never re-validates what
 * the transport already refused. */
export interface CurePrefixRecord {
  readonly id: string;
  readonly kind: string;
  readonly ts?: number;
  readonly episodeId?: string;
  readonly op?: string;
  readonly payload?: unknown;
  readonly cureActId?: string;
  readonly nonce?: string;
  readonly route?: string;
  readonly evidenceRef?: string;
  readonly ancestryWitness?: unknown;
}

/** One `residual-cure` act's derived state (clause table B/G-1).
 * `gateDuplicate` marks a prefix with a SECOND gate on the act —
 * malformed-on-its-face (§14.10.3 "AT MOST ONE" forever, clause
 * G-3): every protocol operation on the act refuses. */
export interface CureActState {
  readonly cureActId: string;
  readonly findingId: string;
  readonly survivorId: string;
  readonly route: CureRoute;
  readonly preimage: CurePreimage;
  /** 0-based append position (b2 log-position conjunct, clause P2-5) */
  readonly position: number;
  readonly episodeId: string;
  readonly gate: GateState | null;
  readonly gateDuplicate: boolean;
  readonly cancelled: boolean;
  readonly settled: boolean;
}

export interface GateState {
  readonly gateId: string;
  readonly nonce: string;
  readonly position: number;
}

/** The pure fold of a validated prefix into per-act cure state
 * (NDR-v: one prefix, one classification). Cancel precedence: a
 * cancel resolving to an already-cancelled or already-settled act is
 * itself invalid, but the index records FACTS conservatively — the
 * FIRST cancel stands, later ones are ignored as no-ops, and the
 * act-level refusal codes are the job of `validateCancel` against
 * the live prefix at act site. */
export function buildCureIndex(
  prefix: readonly CurePrefixRecord[],
): Map<string, CureActState> {
  const acts = new Map<string, CureActState>();
  const draft = new Map<
    string,
    {
      cureActId: string;
      findingId: string;
      survivorId: string;
      route: CureRoute;
      preimage: CurePreimage;
      position: number;
      episodeId: string;
      gate: GateState | null;
      gateDuplicate: boolean;
      cancelled: boolean;
      settled: boolean;
    }
  >();
  prefix.forEach((r, position) => {
    if (r.kind === "owner-act" && r.op === "residual-cure") {
      const p = r.payload as ResidualCurePayload | undefined;
      // structural intake already typed this; a malformed payload
      // here means a prefix the validation never saw — index it with
      // an empty commitment so EVERY protocol op refuses (fail closed).
      draft.set(r.id, {
        cureActId: r.id,
        findingId: p?.findingId ?? "",
        survivorId: p?.survivorId ?? "",
        route: (p?.route === "fresh-finding-cycle"
          ? "fresh-finding-cycle"
          : "accepted-fix") as CureRoute,
        preimage: (p?.commitment
          ? parseCommitmentPreimage(p.commitment.digest, p.commitment.preimage)
          : null) ?? {
            route: "accepted-fix",
            reproDigest: "",
            expectedFixBaseline: "",
          } as CurePreimageAcceptedFix,
        position,
        episodeId: r.episodeId ?? "",
        gate: null,
        gateDuplicate: false,
        cancelled: false,
        settled: false,
      });
      acts.set(r.id, freezeAct(draft.get(r.id)!));
      return;
    }
    if (r.kind === "cure-gate" && r.cureActId !== undefined) {
      const d = draft.get(r.cureActId);
      if (!d) return; // gate naming no act: the lost-gate refusal case (G-7) is handled run-side, index keeps no state
      if (d.gate === null) {
        d.gate = { gateId: r.id, nonce: r.nonce ?? "", position };
      } else {
        d.gateDuplicate = true; // clause G-3: second gate ever = malformed prefix
      }
      acts.set(r.cureActId, freezeAct(d));
      return;
    }
    if (r.kind === "owner-act" && r.op === "residual-cure-cancel") {
      const target = (r.payload as { cureActId?: string } | undefined)?.cureActId;
      const d = target !== undefined ? draft.get(target) : undefined;
      if (d && !d.cancelled) {
        d.cancelled = true;
        acts.set(target as string, freezeAct(d));
      }
      return;
    }
    if (r.kind === "residual-cure-settlement" && r.cureActId !== undefined) {
      const d = draft.get(r.cureActId);
      // first settlement at the deterministic id stands; a second is
      // the id-collision refusal case (clause P2-1) — conservatively
      // the act is settled either way.
      if (d && r.id === cureSettlementId(r.cureActId)) {
        d.settled = true;
        acts.set(r.cureActId, freezeAct(d));
      }
    }
  });
  return acts;
}

function freezeAct(
  d: Omit<CureActState, "gateDuplicate" | "cancelled" | "settled" | "gate"> & {
    gate: GateState | null;
    gateDuplicate: boolean;
    cancelled: boolean;
    settled: boolean;
  },
): CureActState {
  return Object.freeze({ ...d });
}

/* ============ the real gate protocol (clause table B) =============== */

export interface CureProtocolDeps {
  /** validated+repaired prefix, append order (the sweep calls this
   * BEFORE any queue/finalization pass, NDR-v) */
  prefix(): readonly CurePrefixRecord[];
  append: CureAppendIfc;
  /** supervisor mint hooks (TA-2): test overrides only — production
   * uses the intake minter / CSPRNG */
  mintId?(): string;
  mintNonce?(): string;
  now?(): number;
}

/**
 * The real `CureGateProtocolIfc` (clause G-1…G-6). D1=A
 * complete-the-pair per NDR-u recovery direction (TA-5 gate-append
 * half: the gate append must be DURABLE before any gated dispatch —
 * the dispatch side consults `gateDurable`, below).
 */
export class CureProtocol implements CureGateProtocolIfc {
  constructor(private readonly deps: CureProtocolDeps) {}

  private lookup(cureActId: string): CureActState {
    const act = buildCureIndex(this.deps.prefix()).get(cureActId);
    if (!act) throw new CureRefusalError("cure-unknown-act", `no residual-cure act '${cureActId}' in the validated prefix`);
    if (act.gateDuplicate) {
      throw new CureRefusalError("cure-gate-exists", `act '${cureActId}': prefix carries more than one cure-gate (malformed, clause G-3)`);
    }
    return act;
  }

  /** owesGate (clause G-1): true iff act durable, no gate yet, not
   * cancelled, not settled — the crash window only. Cancelled /
   * settled / gate-present answer FALSE (not owed — never forced);
   * an unknown act THROWS (the sweep's owe-check face). */
  owesGate(cureActId: string): boolean {
    const act = this.lookup(cureActId);
    if (act.cancelled) return false;
    if (act.settled) return false;
    return act.gate === null;
  }

  /** completePair (clause G-2…G-5): refused for a cancelled act
   * (`cure-already-cancelled`), a settled act
   * (`cure-already-settled`), or an act that already carries its
   * gate; on success the gate is appended AFTER the act (positions:
   * the append lands at the tail, strictly after — the act was
   * already durably in the prefix) and returns ONLY once durable. */
  completePair(cureActId: string): CureGate {
    const act = this.lookup(cureActId);
    if (act.cancelled) throw new CureRefusalError("cure-already-cancelled", `act '${cureActId}': cancelled acts are never gated (O3 terminal-combination)`);
    if (act.settled) throw new CureRefusalError("cure-already-settled", `act '${cureActId}': settled acts are never gated`);
    if (act.gate !== null) throw new CureRefusalError("cure-gate-exists", `act '${cureActId}' already carries its gate (one per act forever)`);
    const gate: CureGate = {
      schema: ENVELOPE_SCHEMA,
      // TA-2: supervisor-minted id + nonce; the runner NEVER mints,
      // its whole obligation is the honest echo into run evidence.
      // mint sites:
      id: (this.deps.mintId ?? mintUlid)(),
      ts: (this.deps.now ?? Date.now)(),
      episodeId: act.episodeId,
      kind: "cure-gate",
      cureActId,
      nonce: (this.deps.mintNonce ?? defaultMintNonce)(),
    };
    if (!isUlid(gate.id)) throw new Error(`mintId produced a non-conforming ULID (${gate.id}) — implementation fault`);
    if (!isCureGateNonce(gate.nonce)) throw new Error(`mintNonce produced a non-conforming nonce (${gate.nonce}) — implementation fault`);
    this.deps.append.append(gate); // durable-on-return; failure contract per CureAppendIfc
    return gate;
    // TA-2
  }

  /** TA-5 dispatch-gate half (clause G-5): a gated repro dispatch is
   * legal only when the gate append is DURABLE — consulted by the
   * dispatch driver BEFORE spawning the run; a run dispatched before
   * this returns true can never satisfy `cureGateOk` and is
   * unverifiable forever (clause X-5).
   * // TA-5
   */
  gateDurable(cureActId: string): boolean {
    const act = buildCureIndex(this.deps.prefix()).get(cureActId);
    return act !== undefined && act.gate !== null && !act.gateDuplicate;
  }
}

function defaultMintNonce(): string {
  return randomBytes(32).toString("hex");
}

/* =============== the gate predicate `cureGateOk` ==================== */

/**
 * The durable gate predicate (clause G-7, §14.10.3 v28 R5-C20-2):
 * the gate nonce appears as a verbatim SUBSTRING of the durable
 * evidence CONTENT named by the run's `runEvidenceRef` — never of
 * the reference string itself. `content` is null (unreadable,
 * absent, or the lost-gate case) ⇒ fails closed.
 * // TA-2 (runner-echo verification half)
 */
export function cureGateOk(
  gate: { nonce: string },
  evidenceContent: string | null,
  evidenceContentReader: EvidenceContentIfc,
  runEvidenceRef: string,
): boolean {
  if (!isCureGateNonce(gate.nonce)) return false;
  const content = evidenceContent ?? evidenceContentReader.content(runEvidenceRef);
  if (content === null) return false;
  return content.includes(gate.nonce);
}

/* ================= phase 1: commitment (clause table C) ============= */

/**
 * TA-4 — enforcement site: the commitment re-checkable pair
 * (v26 R5-C18F-1). Validates the FULL closed contract of a
 * `residual-cure` commitment at confirmation:
 *  1. `digest` is 64 lowercase hex and
 *     sha256(preimage UTF-8 bytes) === digest (`digest`,
 *     `cure-commitment-digest-mismatch`);
 *  2. `preimage` is canonical single-line JSON in the closed key
 *     order for its route — re-serialization equality is the test
 *     (extra/missing member, whitespace, reordered or duplicated
 *     keys all fail, `cure-commitment-malformed`);
 *  3. per-route member shapes (P1-1).
 * Returns the parsed preimage or throws.
 */
export function parseCommitmentPreimage(
  digest: string,
  preimage: string,
): CurePreimage | null {
  if (!isSha256Hex(digest) || typeof preimage !== "string") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(preimage);
  } catch {
    return null;
  }
  // canonical single-line JSON in declared key order, no duplicates:
  // re-serialization must be byte-identical.
  if (JSON.stringify(parsed) !== preimage) return null;
  if (createHash("sha256").update(preimage, "utf8").digest("hex") !== digest) return null;
  return closedPreimage(parsed);
}

/** The CLOSED per-route preimage shapes (canonical key order as in
 * `records.ts` — extra/missing members refused, clause P1-1).
 * Exported for the confirmation path (below) and tests. */
export function closedPreimage(parsed: unknown): CurePreimage | null {
  if (typeof parsed !== "object" || parsed === null) return null;
  const o = parsed as Record<string, unknown>;
  const keys = Object.keys(o);
  if (o.route === "accepted-fix" && keys.length === 3 && keys[0] === "route" && keys[1] === "reproDigest" && keys[2] === "expectedFixBaseline") {
    if (isSha256Hex(o.reproDigest as string) && isSha256Hex(o.expectedFixBaseline as string)) {
      return {
        route: "accepted-fix",
        reproDigest: o.reproDigest as string,
        expectedFixBaseline: o.expectedFixBaseline as string,
      } satisfies CurePreimageAcceptedFix;
    }
    return null;
  }
  if (o.route === "fresh-finding-cycle" && keys.length === 3 && keys[0] === "route" && keys[1] === "claimDigest" && keys[2] === "reproDigestOrNull") {
    if (isSha256Hex(o.claimDigest as string) && (o.reproDigestOrNull === null || isSha256Hex(o.reproDigestOrNull as string))) {
      return {
        route: "fresh-finding-cycle",
        claimDigest: o.claimDigest as string,
        reproDigestOrNull: o.reproDigestOrNull as string | null,
      } satisfies CurePreimageFreshFindingCycle;
    }
    return null;
  }
  return null;
}

/** Phase-1 confirmation validation of a `residual-cure` act
 * (clause table C). Throws `CureRefusalError` with the declarative
 * code on any failed clause. `survivorReproDigest` is THE
 * deterministic rule input: the survivor closure's machine-checkable
 * reproDigest computed via `fold.ts#reproDigestOf` (null when the
 * closure is not falsifiable) — clause P1-2. `existingCures` is the
 * live pair view (from `buildCureIndex`) for forked-cure uniqueness,
 * clause P1-3. */
export function validateCureConfirmation(
  payload: ResidualCurePayload,
  opts: {
    survivorReproDigest: string | null;
    existingCures: ReadonlyMap<string, CureActState>;
  },
): CurePreimage {
  if (payload.findingId === "" || payload.survivorId === "") {
    throw new CureRefusalError("cure-commitment-malformed", "findingId/survivorId must be non-empty");
  }
  if (payload.route !== "accepted-fix" && payload.route !== "fresh-finding-cycle") {
    throw new CureRefusalError("cure-commitment-malformed", `unknown cure route '${String(payload.route)}'`);
  }
  // TA-4
  const pre = parseCommitmentPreimage(payload.commitment.digest, payload.commitment.preimage);
  if (pre === null) {
    // distinguish the faces for the diagnostic (codes are declarative)
    const { digest, preimage } = payload.commitment;
    if (!isSha256Hex(digest)) throw new CureRefusalError("cure-commitment-malformed", "digest is not 64-char lowercase hex");
    let parsed: unknown;
    try { parsed = JSON.parse(preimage); } catch { throw new CureRefusalError("cure-commitment-malformed", "preimage is not parseable JSON"); }
    if (JSON.stringify(parsed) !== preimage) throw new CureRefusalError("cure-commitment-malformed", "preimage is not canonical single-line JSON in the closed key order");
    if (createHash("sha256").update(preimage, "utf8").digest("hex") !== digest) throw new CureRefusalError("cure-commitment-digest-mismatch", "sha256(preimage bytes) != commitment.digest");
    throw new CureRefusalError("cure-commitment-malformed", "preimage is not a closed per-route shape");
  }
  if (pre.route !== payload.route) {
    throw new CureRefusalError("cure-commitment-malformed", `payload.route '${payload.route}' disagrees with preimage.route '${pre.route}'`);
  }
  // clause P1-2: deterministic reproDigestOrNull rule (none may be
  // invented; a machine-checkable one MUST be bound exactly)
  if (pre.route === "fresh-finding-cycle") {
    if (opts.survivorReproDigest !== null && pre.reproDigestOrNull !== opts.survivorReproDigest) {
      throw new CureRefusalError("cure-repro-binding", "reproDigestOrNull must bind the survivor's machine-checkable reproDigest exactly (or the survivor has none)");
    }
    if (opts.survivorReproDigest === null && pre.reproDigestOrNull !== null) {
      throw new CureRefusalError("cure-repro-binding", "the survivor closure has no machine-checkable reproDigest — reproDigestOrNull must be null (none may be invented, v27 R5-C19-3)");
    }
  }
  // clause P1-3: at most ONE unsettled, un-cancelled cure per pair
  for (const act of opts.existingCures.values()) {
    if (act.findingId === payload.findingId && act.survivorId === payload.survivorId && !act.cancelled && !act.settled) {
      throw new CureRefusalError("cure-forked", `an unsettled un-cancelled cure already exists for pair (${payload.findingId}, ${payload.survivorId}) — no forked cure`);
    }
  }
  return pre;
}

/* ============== phase 2: settlement (clause table D) ================ */

/** The gated run view consumed by the single evidence check
 * (structural: fields of `records.ts#ReproRun` + its append
 * position). `def` is the run's repro DEFINITION object — its digest
 * goes through `fold.ts#reproDigestOf` ONLY (v30 one-operation
 * fold; clause P2-3). */
export interface SettlementRunEvidence {
  readonly id: string;
  readonly result: string;
  readonly reproDigest: string;
  readonly reproDef: { kind: string; command: string; preFixObserved: string; postFixExpected: string };
  readonly executedArtifactDigest: string;
  readonly runEvidenceRef: string;
  readonly cureGateId: string | null;
  /** 0-based append position (b2 conjunct) */
  readonly position: number;
}

/** The filed-finding view for the fresh-finding-cycle route
 * (clause P2-8): an APPLIED audit-filing act + the finding it
 * filed. `claimObject` re-digests via `fold.ts#digestOf` — the
 * settlement check NEVER re-derives claim text locally. */
export interface SettlementFilingEvidence {
  readonly filingActId: string;
  readonly filingApplied: boolean;
  readonly cureActRef: string | null;
  readonly filingPosition: number;
  readonly findingId: string;
  readonly claimDigest: string;
  readonly claimObject: unknown;
  /** the finding's repro object (null when the finding carries none) */
  readonly repro: { kind: string; command: string; preFixObserved: string; postFixExpected: string } | null;
}

export interface SettlementBuildInput {
  cureActId: string;
  /** green repro-run record id (accepted-fix) / filed finding id
   * (fresh-finding-cycle) — the settlement's evidenceRef */
  evidenceRef: string;
  run?: SettlementRunEvidence;
  filing?: SettlementFilingEvidence;
  /** override for the evidence content (tests); production path
   * reads through the injected `EvidenceContentIfc` */
  evidenceContentOverride?: string | null;
}

export interface SettlementDeps {
  prefix(): readonly CurePrefixRecord[];
  ancestry: AncestryWalkIfc;
  evidenceContent: EvidenceContentIfc;
  append: CureAppendIfc;
  now?(): number;
}

/**
 * The §14.10.3 SINGLE evidence check + settlement construction
 * (clause table D). The three conjuncts (P2-7: each alone is NOT
 * sufficient — regression vectors pin them):
 *  b1 git ancestry (durable witness, TA-3, fail closed);
 *  b2 run strictly after the cure act (log position);
 *  b3 the run carries THIS act's gate AND the gate nonce appears in
 *    the run's durable evidence content (`cureGateOk`, TA-2/TA-5).
 */
export function buildResidualCureSettlement(
  deps: SettlementDeps,
  input: SettlementBuildInput,
): ResidualCureSettlement {
  const acts = buildCureIndex(deps.prefix());
  const act = acts.get(input.cureActId);
  // clause P2-9 settlement-state checks on the act
  if (!act) throw new CureRefusalError("cure-unknown-act", `no residual-cure act '${input.cureActId}'`);
  if (act.cancelled) throw new CureRefusalError("cure-already-cancelled", `the settlement id of cancelled act '${input.cureActId}' is permanently vacated and may never be filled (clause C-2)`);
  if (act.settled) throw new CureRefusalError("cure-already-settled", `act '${input.cureActId}' is already settled (the deterministic id refuses the second, clause P2-1)`);
  if (act.gateDuplicate) throw new CureRefusalError("cure-gate-exists", `act '${input.cureActId}': prefix carries more than one cure-gate (malformed)`);
  // clause P2-11 pre-state: an ungated act cannot settle — the gate
  // (and hence a correctly gated dispatch) is a prerequisite of the
  // b3 conjunct; no supervisor effort substitutes for evidence.
  if (act.gate === null) throw new CureRefusalError("cure-settlement-evidence", `act '${input.cureActId}': no durable cure-gate — nothing can satisfy the b3 conjunct yet (clause P2-11)`);

  const settlementBase = {
    schema: ENVELOPE_SCHEMA,
    id: cureSettlementId(input.cureActId), // clause P2-1: deterministic id, collision IS the one-settlement guarantee
    ts: (deps.now ?? Date.now)(),
    episodeId: act.episodeId,
    kind: "residual-cure-settlement" as const,
    cureActId: input.cureActId,
    route: act.route, // clause P2-2: copied VERBATIM from the act
    evidenceRef: input.evidenceRef,
  };

  let ancestryWitness: AncestryWitness | null = null;
  if (act.route === "accepted-fix") {
    const run = input.run;
    if (!run || run.id !== input.evidenceRef) {
      throw new CureRefusalError("cure-settlement-evidence", "accepted-fix requires the named green repro-run record as evidence");
    }
    const pre = act.preimage as CurePreimageAcceptedFix;
    // green outcome
    if (run.result !== "green") throw new CureRefusalError("cure-settlement-evidence", `run '${run.id}' result '${run.result}' is not green`);
    // clause P2-3: the run's repro DEFINITION re-digests (ONE
    // operation, reproDigestOf) to the PREIMAGE's reproDigest; the
    // run's own recorded digest must agree with its definition.
    const defDigest = reproDigestOf(run.reproDef);
    if (defDigest !== run.reproDigest || defDigest !== pre.reproDigest) {
      throw new CureRefusalError("cure-settlement-evidence", "the run's repro definition does not re-digest to the preimage reproDigest (clause P2-3)");
    }
    // clause P2-4 (b1): git ancestry, walked ONCE here (TA-3), a fix
    // is a change (operands must differ), failure CLOSED.
    if (run.executedArtifactDigest === pre.expectedFixBaseline) {
      throw new CureRefusalError("cure-settlement-evidence", "executedArtifactDigest equals expectedFixBaseline — a fix is a change (clause P2-4)");
    }
    const walk = deps.ancestry.walk(run.executedArtifactDigest, pre.expectedFixBaseline);
    if (walk !== "ancestor-proper") {
      throw new AncestryUnverifiableError(`ancestry walk(${run.executedArtifactDigest} ⊐ ${pre.expectedFixBaseline}) unverifiable — no settlement, no witness (TA-3, fail closed)`);
    }
    ancestryWitness = {
      executedArtifactDigest: run.executedArtifactDigest,
      expectedFixBaseline: pre.expectedFixBaseline,
      result: "ancestor-proper",
    };
    // clause P2-5 (b2): strictly after the cure act
    if (!(run.position > act.position)) {
      throw new CureRefusalError("cure-settlement-evidence", "the run's log position is not strictly after the cure act (clause P2-5 / b2)");
    }
    // clause P2-6 (b3): THIS act's gate + nonce in durable content
    if (run.cureGateId === null || run.cureGateId !== act.gate.gateId) {
      throw new CureRefusalError("cure-settlement-evidence", "the run names no cureGateId or a different gate (clause P2-6 / b3)");
    }
    const ok = cureGateOk(
      { nonce: act.gate.nonce },
      input.evidenceContentOverride !== undefined ? input.evidenceContentOverride : null,
      deps.evidenceContent,
      run.runEvidenceRef,
    );
    if (!ok) {
      throw new CureRefusalError("cure-settlement-evidence", "the gate nonce is absent from the durable evidence content named by runEvidenceRef (cureGateOk, clause G-7)");
    }
    // TA-3 / TA-5
  } else {
    const fi = input.filing;
    if (!fi || fi.findingId !== input.evidenceRef) {
      throw new CureRefusalError("cure-settlement-evidence", "fresh-finding-cycle requires the filed finding as evidence with its filing act view");
    }
    const pre = act.preimage as CurePreimageFreshFindingCycle;
    if (!fi.filingApplied) throw new CureRefusalError("cure-settlement-evidence", "the filing act is not APPLIED (clause P2-8)");
    if (fi.cureActRef !== input.cureActId) throw new CureRefusalError("cure-settlement-evidence", "the filing's cureActRef does not name THIS cure act (clause P2-8 — the counterexample closed)");
    // claim re-digests to the preimage claimDigest (digestOf only)
    const claimDigest = digestOf(fi.claimObject);
    if (claimDigest !== fi.claimDigest || claimDigest !== pre.claimDigest) {
      throw new CureRefusalError("cure-settlement-evidence", "the filed claim does not re-digest to the preimage claimDigest (clause P2-8)");
    }
    if (pre.reproDigestOrNull !== null) {
      if (fi.repro === null || reproDigestOf(fi.repro) !== pre.reproDigestOrNull) {
        throw new CureRefusalError("cure-settlement-evidence", "the finding's repro does not re-digest to the committed reproDigestOrNull (clause P2-8)");
      }
    }
    // position: the filing act strictly after the cure act
    if (!(fi.filingPosition > act.position)) {
      throw new CureRefusalError("cure-settlement-evidence", "the filing act's log position is not strictly after the cure act (clause P2-5 analog)");
    }
  }

  const settlement: ResidualCureSettlement = {
    ...settlementBase,
    ancestryWitness,
  };
  if (!isSettlementWitnessValid(settlement)) {
    // structural self-check: route/witness nullability is derived
    // above, so a failure here is an implementation fault.
    throw new Error("settlement witness nullability violates v28 R5-C20-3 — implementation fault");
  }
  deps.append.append(settlement); // durable-on-return; same failure contract (clause G-6 analog)
  return settlement;
}

/* ============== cancellation (clause table E) ======================== */

/** Validate a `residual-cure-cancel` against the live prefix
 * (clause C-1). The cancel's OWN effect set is EMPTY with the
 * durable act record as the observation-only attestation
 * (`effectApplied` vacuously true; NDR-v: never in the exception
 * set, clause C-3 — pinned on the records.ts effect-binding closed
 * set, asserted here defensively). */
export function validateCancel(
  prefix: readonly CurePrefixRecord[],
  cureActId: string,
): CureActState {
  const acts = buildCureIndex(prefix);
  const act = acts.get(cureActId);
  if (!act) throw new CureRefusalError("cure-unknown-act", `no residual-cure act '${cureActId}' in the validated prefix`);
  if (act.cancelled) throw new CureRefusalError("cure-already-cancelled", `act '${cureActId}' is already cancelled`);
  if (act.settled) throw new CureRefusalError("cure-already-settled", `act '${cureActId}' is already settled — a settlement is never undone`);
  return act;
}

/** Clause C-2 fold-effect view: after a cancel stands, the derived
 * settlement id is PERMANENTLY VACATED and the pair is re-eligible
 * once no un-cancelled unsettled cure remains for it. */
export function pairReEligible(
  acts: ReadonlyMap<string, CureActState>,
  findingId: string,
  survivorId: string,
): boolean {
  for (const act of acts.values()) {
    if (act.findingId === findingId && act.survivorId === survivorId && !act.cancelled && !act.settled) return false;
  }
  return true;
}
