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
 *     pair uniqueness) plus the owner-act-channel entry points
 *     `appendCureAct`/`appendCureCancelAct` — the §G-Q4 wiring: the
 *     cure-specific validators run BEFORE the durable act append
 *     (audit c1 fold A1);
 *  3. phase-2 settlement construction (the §14.10.3 SINGLE evidence
 *     check: the three conjuncts b1/b2/b3 for accepted-fix, the
 *     bound-claim vector for fresh-finding-cycle) — the evidence is
 *     resolved FROM THE DURABLE PREFIX (audit c1 fold A2: the caller
 *     supplies ids only; a caller-fabricated run or filing view is
 *     structurally impossible) — plus cancellation validation
 *     (clause tables D–E).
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
  type Repro,
  type ResidualCurePayload,
  type ResidualCureSettlement,
  cureSettlementId,
  isCureGateNonce,
  isSettlementWitnessValid,
  isSha256Hex,
  isUlid,
  isOwnerActOp,
} from "./records.js";
import { digestOf, reproDigestOf } from "./fold.js";
import { mintUlid, showOperand } from "./intake.js";

/* ========================= refusal errors =========================== */

/** Declarative `cure-*` diagnostic family (precedent:
 * `cure-unknown-act` etc. — JSDoc-only codes, NOT a TS enum, per the
 * FILING_REFUSAL_CODE_CLOSED_SET family scope note). Every refusal
 * here carries one of: `cure-unknown-act`, `cure-not-a-cure-act`,
 * `cure-already-cancelled`, `cure-already-settled`,
 * `cure-gate-exists`, `cure-gate-owed`, `cure-commitment-malformed`,
 * `cure-commitment-digest-mismatch`, `cure-repro-binding`,
 * `cure-forked`, `cure-settlement-evidence`.
 * A REFUSAL is a policy verdict on well-observed evidence; an
 * evidence/ancestry face that cannot be observed at all is the
 * distinct unverifiable class below (audit c1 fold A4 — the two are
 * never conflated). */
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
 * effort, clause P2-11). A walk ADAPTER that throws (pruned store,
 * transport fault) is folded into this same class — the walk's
 * contract is `"ancestor-proper" | "fail"`, so any thrown error is
 * the fail-closed face (audit c1 fold A4). */
export class AncestryUnverifiableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AncestryUnverifiableError";
  }
}

/** Evidence the predicate COULD NOT OBSERVE (the durable content
 * named by `runEvidenceRef` is unreadable or absent) is a third
 * face, distinct from both refusal and ancestry failure (audit c1
 * fold A4): the b3 verdict is UNKNOWN, not false. No settlement is
 * appended (fail closed); the act stays owed and the check re-runs
 * when the content becomes readable — laundering it into a refusal
 * would misclassify "we could not look" as "the evidence is wrong". */
export class EvidenceUnverifiableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EvidenceUnverifiableError";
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
 * `null` (unreadable/absent) is the UNVERIFIABLE face
 * (`EvidenceUnverifiableError`, clause A4) — fail closed, no
 * settlement, re-checkable when the content becomes readable. */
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
  /** the owner-act-channel face (audit c1 fold A1): the
   * `residual-cure` / `residual-cure-cancel` act record itself,
   * appended ONLY after the cure validators pass (see
   * `appendCureAct`/`appendCureCancelAct`). */
  appendAct?(record: unknown): void;
}

/* ===================== prefix index (pure) ========================== */

/** The minimum structural view of a validated+repaired prefix record
 * the cure state-fold and the settlement evidence binding consume
 * (append order is the array order — S5 truth). Kept structural so
 * the index never re-validates what the transport already refused.
 *
 * The optional `repro-run` / `audit-finding` durable fields
 * (audit c1 fold A2) are the EVIDENCE BINDING: the settlement
 * builder resolves its run/finding/filing records from THIS prefix
 * by id — the caller never supplies an evidence VIEW, so a
 * fabricated record or position cannot enter the single evidence
 * check. */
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
  /* repro-run durable fields (evidence binding, fold A2) */
  readonly findingId?: string;
  readonly result?: string;
  readonly reproDigest?: string;
  readonly executedArtifactDigest?: string;
  readonly runEvidenceRef?: string;
  readonly cureGateId?: string | null;
  /* audit-finding durable fields (evidence binding, fold A2/P2-8) */
  readonly claimDigest?: string;
  readonly claim?: string;
  readonly cureActRef?: string | null;
  readonly ownerActRef?: string | null;
  readonly repro?: Repro | null;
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
  /** fold c6-2 (audit c6): a second owner-act record with THIS id in
   *  the prefix. Ids are identity — a prefix carrying two acts under
   *  one id is malformed (same posture as gateDuplicate/G-3), and the
   *  FIRST record stands un-overwritten (the old last-write-wins
   *  silently resurrected terminal state: cancel A, duplicate act A,
   *  new gate — the second draft lost cancelled:true). */
  readonly duplicateIdentity: boolean;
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
  // closed-set fold c15: the ONE choke point through which every
  // cure-boundary view derives — an owner-act with an op outside
  // OWNER_ACT_OPS_CLOSED_SET makes the whole prefix malformed (see
  // `validateCurePrefixOpVocabulary`; never skipped, never coerced).
  validateCurePrefixOpVocabulary(prefix);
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
      duplicateIdentity: boolean;
      cancelled: boolean;
      settled: boolean;
    }
  >();
  prefix.forEach((r, position) => {
    if (r.kind === "owner-act" && r.op === "residual-cure") {
      // fold c6-2 (audit c6): identity collision = malformed prefix.
      // The FIRST record stands (never overwritten); the act is
      // flagged duplicateIdentity and EVERY protocol op on it refuses
      // (fail closed — same posture as gateDuplicate, clause G-3).
      if (acts.has(r.id)) {
        const first = acts.get(r.id)!;
        acts.set(r.id, freezeAct({ ...first, duplicateIdentity: true }));
        draft.set(r.id, { ...draft.get(r.id)!, duplicateIdentity: true });
        return;
      }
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
        duplicateIdentity: false,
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

/**
 * CLOSED-OP enforcement at the cure boundary (the standing
 * integration milestone named by audit cycles c11–c14:
 * `OWNER_ACT_OPS_CLOSED_SET` had no runtime consumer). A `kind ===
 * "owner-act"` prefix record whose `op` falls outside the closed set
 * — including a NON-STRING op: null, a number, a case or whitespace
 * variant — makes the whole prefix malformed for every cure-boundary
 * decision. It is NOT skipped: a record the vocabulary cannot name
 * may nonetheless carry cure effect (`payload.cureActId`,
 * `cureActRef`) or collide with an act id, and a skip would let an
 * unnameable op launder cure state past the duplicate/fork/terminal
 * checks (e.g. `op:"residual-cure "` indexing as NO act while its
 * cancel sibling folds against the real act; a case-variant act
 * hiding the pair while its cancel points at the canonical id).
 * Runs BEFORE any prefix-derived answer (fork refusal, protocol
 * operation, settlement, eligibility); the refusal is fail-closed
 * and declarative. Direct callers of the pure validators must run
 * this gate on their prefix first — every entry point here does.
 */
export function validateCurePrefixOpVocabulary(
  prefix: readonly CurePrefixRecord[],
): void {
  prefix.forEach((r, position) => {
    // fold c22-c (audit c22 F1, LOW; corrected by audit c23): the
    // kind/op READ is part of the decision — an in-memory record
    // whose read throws (a defining getter that raises) is as
    // unnameable as an out-of-set op and fails closed the same way,
    // never escaping as the getter's raw error. `id` is NOT part of
    // the decision: a record with a valid op must pass even when its
    // id read throws, so the id is rendered ONLY on the refusal
    // path, defensively there (c23 fold).
    let kind: unknown;
    let op: unknown;
    try {
      kind = r.kind;
      op = r.op;
    } catch {
      throw new CureRefusalError(
        "cure-owner-act-op-out-of-set",
        `prefix record at position ${position} throws on kind/op field access — unnameable, the prefix is malformed for the cure boundary (closed-set fold c22)`,
      );
    }
    if (kind === "owner-act" && !isOwnerActOp(op)) {
      let idPrinted: string;
      try {
        idPrinted = showOperand((r as { id?: unknown }).id);
      } catch {
        idPrinted = "<unprintable:read-throws>";
      }
      throw new CureRefusalError(
        "cure-owner-act-op-out-of-set",
        `owner-act at prefix position ${position} (id '${idPrinted}') carries op ${showOperand(op)} outside OWNER_ACT_OPS_CLOSED_SET — the prefix is malformed for the cure boundary (closed-set fold c15, message totality fold c22)`,
      );
    }
  });
}

function freezeAct(
  d: Omit<CureActState, "gateDuplicate" | "duplicateIdentity" | "cancelled" | "settled" | "gate"> & {
    gate: GateState | null;
    gateDuplicate: boolean;
    duplicateIdentity: boolean;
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
    if (act.duplicateIdentity) {
      // fold c6-2 (audit c6): two acts under one id = malformed prefix.
      throw new CureRefusalError("cure-act-duplicate-identity", `act '${cureActId}': the prefix carries more than one owner-act with this id (malformed, fold c6-2 — identity refuses everything)`);
    }
    if (act.gateDuplicate) {
      throw new CureRefusalError("cure-gate-exists", `act '${cureActId}': prefix carries more than one cure-gate (malformed, clause G-3)`);
    }
    return act;
  }

  /** owesGate (clause G-1): true iff act exists, no gate yet, not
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
    // TA-2: supervisor-minted id + nonce; the runner NEVER mints,
    // its whole obligation is the honest echo into run evidence.
    // // TA-2
    const gate: CureGate = {
      schema: ENVELOPE_SCHEMA,
      id: (this.deps.mintId ?? mintUlid)(),
      ts: (this.deps.now ?? Date.now)(),
      episodeId: act.episodeId,
      kind: "cure-gate",
      cureActId,
      nonce: (this.deps.mintNonce ?? defaultMintNonce)(),
    };
    if (!isUlid(gate.id)) throw new Error(`mintId produced a non-conforming ULID (${gate.id}) — implementation fault`);
    if (!isCureGateNonce(gate.nonce)) throw new Error(`mintNonce produced a non-conforming nonce (${gate.nonce}) — implementation fault`);
    // // TA-5 (complete-the-pair half: durable gate before any gated dispatch)
    this.deps.append.append(gate); // durable-on-return; failure contract per CureAppendIfc
    return gate;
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
    return act !== undefined && act.gate !== null && !act.gateDuplicate && !act.duplicateIdentity;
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
 * the reference string itself. The predicate is BOOLEAN by contract:
 * unreadable/absent content answers FALSE (fail closed for any
 * consumer). The settlement builder distinguishes the UNVERIFIABLE
 * face itself (it must throw `EvidenceUnverifiableError`, audit c1
 * fold A4), so it reads through `EvidenceContentIfc` directly; this
 * predicate stays the safe consumer default.
 * // TA-2 (runner-echo verification half)
 */
export function cureGateOk(
  gate: { nonce: string },
  runEvidenceRef: string,
  evidenceContentReader: EvidenceContentIfc,
): boolean {
  if (!isCureGateNonce(gate.nonce)) return false;
  const content = evidenceContentReader.content(runEvidenceRef);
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
 * code on any failed clause. `survivorRepro` is THE deterministic
 * rule INPUT — the survivor closure's repro definition OBJECT (null
 * when the closure is not falsifiable); the module derives the
 * digest via `fold.ts#reproDigestOf` INTERNALLY (audit c1 fold F-3,
 * v30 one-operation fold), so a caller can never inject an
 * arbitrary digest as the binding target — clause P1-2.
 * `existingCures` is the live pair view (from `buildCureIndex`) for
 * forked-cure uniqueness, clause P1-3, when no prefix is supplied.
 * When a prefix is supplied, its derived view is authoritative; the
 * supplied view is still checked for duplicate identities. */
export function validateCureConfirmation(
  payload: ResidualCurePayload,
  opts: {
    survivorRepro: Repro | null;
    existingCures: ReadonlyMap<string, CureActState>;
    /** The append entry point supplies the prefix and survivor id;
     * a missing finding fails closed. Direct callers of this pure
     * validator must independently establish the operand's provenance. */
    prefix?: readonly CurePrefixRecord[];
    durableSurvivorId?: string;
  },
): CurePreimage {
  // closed-set fold c15: a supplied prefix is vocabulary-checked
  // before ANY answer is given from it (see
  // `validateCurePrefixOpVocabulary` — an unnameable op may carry
  // cure effect, so it outranks every view-derived check).
  if (opts.prefix) validateCurePrefixOpVocabulary(opts.prefix);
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
  // invented; a machine-checkable one MUST be bound exactly). The
  // binding target is DERIVED here — never supplied (fold F-3).
  const survivorReproDigest = opts.survivorRepro === null || opts.survivorRepro.kind === "none"
    ? null : reproDigestOf(opts.survivorRepro);
  // fold F-5 (audit c2): the caller-supplied operand is cross-bound
  // to the DURABLE survivor when that record is in the validated
  // prefix — `null` against a durable survivor that DOES carry a
  // machine-checkable repro is the invented-null face (P1-2), and a
  // supplied repro that disagrees with the durable record is a
  // forged operand. An append must resolve the survivor in the same
  // prefix; absence is not proof that a caller-supplied value is true.
  const survivorRec = opts.prefix ? opts.prefix.find((r) => r.kind === "audit-finding" && r.id === opts.durableSurvivorId) : undefined;
  if (opts.prefix && survivorRec === undefined) {
    throw new CureRefusalError("cure-repro-binding", `survivor '${String(opts.durableSurvivorId)}' is not a finding in the validated prefix`);
  }
  if (survivorRec !== undefined) {
    const durableRepro = survivorRec.repro;
    if (!durableRepro || typeof durableRepro !== "object" || typeof durableRepro.kind !== "string") {
      throw new CureRefusalError("cure-repro-binding", "survivor finding has no valid repro definition");
    }
    const durableDigest = durableRepro.kind === "none" ? null : reproDigestOf(durableRepro);
    if (durableDigest !== survivorReproDigest) {
      throw new CureRefusalError("cure-repro-binding", `the survivor '${String(opts.durableSurvivorId)}' closure in the validated prefix ${durableDigest === null ? "has no machine-checkable repro" : `re-digests to ${durableDigest}`}, but the confirmation operand is ${survivorReproDigest === null ? "null (none may be invented, P1-2/F-5)" : "a different digest (operand must bind the durable survivor, F-5)"} — refused`);
    }
  }
  if (pre.route === "fresh-finding-cycle") {
    if (survivorReproDigest !== null && pre.reproDigestOrNull !== survivorReproDigest) {
      throw new CureRefusalError("cure-repro-binding", "reproDigestOrNull must bind the survivor's machine-checkable reproDigest exactly (or the survivor has none)");
    }
    if (survivorReproDigest === null && pre.reproDigestOrNull !== null) {
      throw new CureRefusalError("cure-repro-binding", "the survivor closure has no machine-checkable reproDigest — reproDigestOrNull must be null (none may be invented, v27 R5-C19-3)");
    }
  }
  // audit c10 F1: WHOLE-VIEW refusal must precede any pair answer —
  // a matching live act BEFORE the duplicate in insertion order used
  // to return false (or cure-forked) from an incomplete view, which
  // is exactly the defect class (neither true NOR false may be
  // answered on a malformed prefix). Pre-scan the whole view first.
  for (const act of opts.existingCures.values()) {
    if (act.duplicateIdentity) {
      throw new CureRefusalError("cure-act-duplicate-identity", `act '${act.cureActId}': the prefix carries more than one owner-act with this id (malformed, fold c6-2) — pair uniqueness is not decidable, no new cure confirms (audit c9 F1/c10 F1)`);
    }
  }
  // A supplied prefix is authoritative, including for ordinary live
  // acts: a stale clean caller view must not hide a fork. Derive the
  // whole view from that prefix and refuse duplicate identities before
  // answering any pair question, even when a matching act comes first.
  const pairView = opts.prefix ? buildCureIndex(opts.prefix) : opts.existingCures;
  if (opts.prefix) {
    for (const act of pairView.values()) {
      if (act.duplicateIdentity) {
        throw new CureRefusalError("cure-act-duplicate-identity", `act '${act.cureActId}': the prefix carries more than one residual-cure owner-act with this id — pair uniqueness is not decidable`);
      }
    }
  }
  // clause P1-3: at most ONE unsettled, un-cancelled cure per pair
  for (const act of pairView.values()) {
    if (act.findingId === payload.findingId && act.survivorId === payload.survivorId && !act.cancelled && !act.settled) {
      throw new CureRefusalError("cure-forked", `an unsettled un-cancelled cure already exists for pair (${payload.findingId}, ${payload.survivorId}) — no forked cure`);
    }
  }
  return pre;
}

/* ===== owner-act-channel entry points (audit c1 fold A1, §G-Q4) ==== */

/** Deps for the pre-append validation entry points: the live prefix
 * (pair-uniqueness + cancel-target state read from it) and the
 * append face (durable-on-return, failure contract per
 * CureAppendIfc). */
export interface CureActAppendDeps {
  prefix(): readonly CurePrefixRecord[];
  append: CureAppendIfc;
}

/**
 * The owner-act-channel entry point for `op:"residual-cure"`
 * (§G-Q4 wiring, audit c1 fold A1): runs the FULL phase-1
 * confirmation validation against the LIVE prefix BEFORE the act
 * becomes durable, then appends. A refusal leaves the log
 * untouched (pre-mutation). The owner-act integration must route
 * `residual-cure` acts through this validator in the same serialized
 * prefix-read/append critical section. This module alone cannot
 * prevent a caller from bypassing it via the generic log transport.
 */
export function appendCureAct(
  deps: CureActAppendDeps,
  act: CurePrefixRecord,
  opts: { survivorRepro: Repro | null },
): void {
  // audit c20 F1 (fold c20-c) + audit c22 F2 (fold c22-c): the
  // prefix-read was SIX separate deps.prefix() calls (entry gate,
  // c9-F1 scan, index, confirmation) — a caller-supplied prefix()
  // returning DIVERGENT views let the entry gate validate one view
  // while the scan answered from another (clean-first/junk-second
  // stub: the junk was skipped and the act APPENDED). The fold:
  // ONE snapshot per invocation — the gate and every decision that
  // follows read the same view; per c1/A1 the owner-act integration
  // serializes this read with the append, so snapshot semantics are
  // what the critical section provides anyway.
  const prefix = deps.prefix();
  validateCurePrefixOpVocabulary(prefix);
  if (act.kind !== "owner-act" || act.op !== "residual-cure") {
    throw new CureRefusalError("cure-not-a-cure-act", `record ${act.id} is not a residual-cure owner-act`);
  }
  const payload = act.payload as ResidualCurePayload | undefined;
  if (!payload || typeof payload !== "object" || !payload.commitment) {
    throw new CureRefusalError("cure-commitment-malformed", "residual-cure act carries no payload/commitment");
  }
  // audit c9 F1 (face 3): the INCOMING act's own id colliding with a
  // durable act is the malformedness this append would itself create
  // — the generic index scan cannot see the incoming payload's pair,
  // so the entry point refuses it directly before any validation.
  if (prefix.some((r) => r.kind === "owner-act" && r.op === "residual-cure" && r.id === act.id)) {
    throw new CureRefusalError("cure-act-duplicate-identity", `act '${act.id}': a residual-cure owner-act with this id is already durable (ids are identity — the second is malformed, fold c6-2/audit c9 F1)`);
  }
  validateCureConfirmation(payload, {
    survivorRepro: opts.survivorRepro,
    existingCures: buildCureIndex(prefix),
    prefix,
    durableSurvivorId: payload.survivorId,
  });
  if (!deps.append.appendAct) {
    throw new Error("CureAppendIfc.appendAct missing — the owner-act channel is not wired (implementation fault)");
  }
  deps.append.appendAct(act); // durable-on-return
}

/**
 * The owner-act-channel entry point for `op:"residual-cure-cancel"`
 * (§G-Q4 wiring, audit c1 fold A1): validates the cancellation
 * against the LIVE prefix BEFORE the terminal becomes durable.
 */
export function appendCureCancelAct(
  deps: CureActAppendDeps,
  cancel: CurePrefixRecord,
  cureActId: string,
): void {
  if (cancel.kind !== "owner-act" || cancel.op !== "residual-cure-cancel") {
    throw new CureRefusalError("cure-not-a-cure-act", `record ${cancel.id} is not a residual-cure-cancel owner-act`);
  }
  // fold c20-c (symmetry with appendCureAct / audit c20 F1) +
  // fold c22-c (audit c22 F2): ONE prefix snapshot — the entry gate
  // and validateCancel below consume the same view, so a
  // divergent-view prefix() cannot validate one view and answer the
  // cancel decision from another.
  const cancelPrefix = deps.prefix();
  validateCurePrefixOpVocabulary(cancelPrefix);
  // fold F-4 (audit c2): the validated target must be the RECORD'S
  // OWN target — the derived index takes the cancel's effect from
  // payload.cureActId, so validating some other act would let a
  // gated-act check license cancelling an owed-gate act (O3 stranding
  // laundered through the entry point).
  const target = (cancel.payload as { cureActId?: unknown } | undefined)?.cureActId;
  if (typeof target !== "string" || target === "") {
    throw new CureRefusalError("cure-cancel-malformed", `cancel record '${cancel.id}' carries no payload.cureActId`);
  }
  if (target !== cureActId) {
    throw new CureRefusalError("cure-cancel-target-mismatch", `cancel '${cancel.id}' validates target '${cureActId}' but the record names '${target}' — validation must bind the record's own effect (F-4)`);
  }
  validateCancel(cancelPrefix, cureActId);
  if (!deps.append.appendAct) {
    throw new Error("CureAppendIfc.appendAct missing — the owner-act channel is not wired (implementation fault)");
  }
  deps.append.appendAct(cancel); // durable-on-return
}

/* ============== phase 2: settlement (clause table D) ================ */

/** The settlement builder consumes ONLY ids — every evidence record
 * (the green repro-run, its finding definition, the filed finding,
 * the filing act) is RESOLVED from the durable validated prefix by
 * identity (audit c1 fold A2): a caller-fabricated run, position,
 * or filing view is structurally impossible. The fresh-finding-cycle
 * route additionally derives `filingApplied` from the log itself
 * (finding record durable with `ownerActRef` resolving to an
 * APPLIED `audit-filing` act — the durable record IS the
 * observation, same posture as C-3's observation-only attestation). */
export interface SettlementBuildInput {
  cureActId: string;
  /** green repro-run record id (accepted-fix) / filed finding id
   * (fresh-finding-cycle) — the settlement's evidenceRef */
  evidenceRef: string;
}

export interface SettlementDeps {
  prefix(): readonly CurePrefixRecord[];
  ancestry: AncestryWalkIfc;
  evidenceContent: EvidenceContentIfc;
  append: CureAppendIfc;
  now?(): number;
}

/** The first position of the record (kind, id) in the prefix, or -1.
 * Positions are prefix-derived — never caller-supplied (fold A2). */
function prefixIndexOf(prefix: readonly CurePrefixRecord[], kind: string, id: string): number {
  return prefix.findIndex((r) => r.kind === kind && r.id === id);
}

/**
 * The §14.10.3 SINGLE evidence check + settlement construction
 * (clause table D). The three conjuncts (P2-7: each alone is NOT
 * sufficient — regression vectors pin them):
 *  b1 git ancestry (durable witness, TA-3, fail closed);
 *  b2 run strictly after the cure act (log position, prefix-derived);
 *  b3 the run carries THIS act's gate AND the gate nonce appears in
 *    the run's durable evidence content (`cureGateOk`, TA-2/TA-5);
 *    unreadable content is the UNVERIFIABLE face (fold A4), a
 *    readable nonce-less content is a refusal.
 */
export function buildResidualCureSettlement(
  deps: SettlementDeps,
  input: SettlementBuildInput,
): ResidualCureSettlement {
  const prefix = deps.prefix();
  const acts = buildCureIndex(prefix);
  const act = acts.get(input.cureActId);
  // clause P2-9 settlement-state checks on the act
  if (!act) throw new CureRefusalError("cure-unknown-act", `no residual-cure act '${input.cureActId}'`);
  if (act.duplicateIdentity) throw new CureRefusalError("cure-act-duplicate-identity", `act '${input.cureActId}': the prefix carries more than one owner-act with this id (malformed, fold c6-2)`);
  if (act.cancelled) throw new CureRefusalError("cure-already-cancelled", `the settlement id of cancelled act '${input.cureActId}' is permanently vacated and may never be filled (clause C-2)`);
  if (act.settled) throw new CureRefusalError("cure-already-settled", `act '${input.cureActId}' is already settled (the deterministic id refuses the second, clause P2-1)`);
  if (act.gateDuplicate) throw new CureRefusalError("cure-gate-exists", `act '${input.cureActId}': prefix carries more than one cure-gate (malformed)`);
  // clause P2-11 pre-state: an ungated act cannot settle — the gate
  // (and hence a correctly gated dispatch) is a prerequisite of the
  // b3 conjunct; no supervisor effort substitutes for evidence.
  if (act.gate === null) throw new CureRefusalError("cure-settlement-evidence", `act '${input.cureActId}': no durable cure-gate — nothing can satisfy the b3 conjunct yet (clause P2-11)`);
  // A durable gate with a malformed nonce is a prefix-integrity
  // refusal: an empty/garbage nonce would substring-match anything.
  if (!isCureGateNonce(act.gate.nonce)) {
    throw new CureRefusalError("cure-settlement-evidence", `gate '${act.gate.gateId}': durable nonce is not a conforming 64-hex gate nonce (prefix integrity)`);
  }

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

  // fold F-c5-2/c6-1 (audits c5+c6): the deterministic id's
  // ONE-RECORD guarantee is enforced against the WHOLE id space —
  // occupation by ANY prefix record (any kind, whoever its payload
  // claims) refuses the append. A kind-filtered check let a
  // non-settlement record squat the id and still append a second
  // record there (c6 finding 1); the id is the guarantee (clause
  // P2-1), so ANY record at it IS the collision.
  if (prefix.some((r) => r.id === settlementBase.id)) {
    throw new CureRefusalError("cure-settlement-id-occupied", `settlement id '${settlementBase.id}' is already occupied in the prefix by another record (fold F-c5-2/c6-1: the deterministic id admits one record; occupation is checked before append)`);
  }

  let ancestryWitness: AncestryWitness | null = null;
  if (act.route === "accepted-fix") {
    // ---- evidence resolution (fold A2): run + its finding, from the prefix
    const runPos = prefixIndexOf(prefix, "repro-run", input.evidenceRef);
    if (runPos < 0) {
      throw new CureRefusalError("cure-settlement-evidence", `no repro-run record '${input.evidenceRef}' in the validated prefix (clause P2-11: settlement owed by durable evidence, never by a caller view)`);
    }
    const run = prefix[runPos] as CurePrefixRecord;
    // green outcome (normal negative evidence: a refusal, not unverifiable)
    if (run.result !== "green") throw new CureRefusalError("cure-settlement-evidence", `run '${run.id}' result '${String(run.result)}' is not green`);
    const pre = act.preimage as CurePreimageAcceptedFix;
    // clause P2-3: the run's recorded reproDigest must equal the
    // PREIMAGE's reproDigest, AND re-derive from its finding's
    // repro DEFINITION via the one-operation fold (records.ts
    // ReproRun.reproDigest: "a run whose digest does not re-derive
    // to its finding's definition is not green evidence").
    if (run.reproDigest !== pre.reproDigest) {
      throw new CureRefusalError("cure-settlement-evidence", "the run's recorded reproDigest does not equal the preimage reproDigest (clause P2-3)");
    }
    if (typeof run.findingId !== "string" || run.findingId === "") {
      throw new CureRefusalError("cure-settlement-evidence", `run '${run.id}' names no finding — its repro definition cannot be resolved (clause P2-3)`);
    }
    const defPos = prefixIndexOf(prefix, "audit-finding", run.findingId);
    if (defPos < 0) {
      throw new CureRefusalError("cure-settlement-evidence", `the run's finding '${run.findingId}' is not in the validated prefix — the repro definition cannot be re-digested (clause P2-3)`);
    }
    const defFinding = prefix[defPos] as CurePrefixRecord;
    if (!defFinding.repro) {
      throw new CureRefusalError("cure-settlement-evidence", `finding '${defFinding.id}' carries no repro definition — the run cannot bind a committed reproDigest (clause P2-3)`);
    }
    if (reproDigestOf(defFinding.repro) !== run.reproDigest) {
      throw new CureRefusalError("cure-settlement-evidence", "the finding's repro definition does not re-digest to the run's reproDigest (clause P2-3, reproDigestOf only)");
    }
    // clause P2-5 (b2) + O2 defense-in-depth + clause P2-6 (b3,
    // identity half) are ALL prefix-decidable and run BEFORE the
    // fallible external calls (fold F-7, audit c2): a wrong-gate /
    // wrong-position prefix is a policy REFUSAL and must never be
    // masked by an ancestry or content failure (refusal-to-transient
    // laundering — a "we could not look" must not hide a "NO").
    if (!(runPos > act.position)) {
      throw new CureRefusalError("cure-settlement-evidence", "the run's log position is not strictly after the cure act (clause P2-5 / b2)");
    }
    if (!(runPos > act.gate.position)) {
      throw new CureRefusalError("cure-settlement-evidence", "the run's log position is not strictly after its cure-gate (O2 defense-in-depth)");
    }
    if (run.cureGateId === null || run.cureGateId === undefined || run.cureGateId !== act.gate.gateId) {
      throw new CureRefusalError("cure-settlement-evidence", "the run names no cureGateId or a different gate (clause P2-6 / b3)");
    }
    // clause P2-4 (b1): git ancestry, walked ONCE here (TA-3), a fix
    // is a change (operands must differ), failure CLOSED.
    // clause P2-4 (b1): git ancestry, walked ONCE here (TA-3), a fix
    // is a change (operands must differ), failure CLOSED.
    if (typeof run.executedArtifactDigest !== "string" || run.executedArtifactDigest === "") {
      throw new CureRefusalError("cure-settlement-evidence", `run '${run.id}' carries no executedArtifactDigest — b1 has no operand (clause P2-4)`);
    }
    if (run.executedArtifactDigest === pre.expectedFixBaseline) {
      throw new CureRefusalError("cure-settlement-evidence", "executedArtifactDigest equals expectedFixBaseline — a fix is a change (clause P2-4)");
    }
    let walk: "ancestor-proper" | "fail";
    try {
      // TA-3
      walk = deps.ancestry.walk(run.executedArtifactDigest, pre.expectedFixBaseline);
    } catch (e) {
      // A thrown walk adapter IS the fail-closed face (fold A4): the
      // adapter's contract is the closed union — any throw is an
      // unobservable walk, never a policy refusal.
      throw new AncestryUnverifiableError(`ancestry walk(${run.executedArtifactDigest} ⊐ ${pre.expectedFixBaseline}) adapter threw (${(e as Error)?.message ?? "unknown"}) — treated fail-closed, no settlement, no witness (TA-3)`);
    }
    if (walk !== "ancestor-proper") {
      throw new AncestryUnverifiableError(`ancestry walk(${run.executedArtifactDigest} ⊐ ${pre.expectedFixBaseline}) unverifiable — no settlement, no witness (TA-3, fail closed)`);
    }
    ancestryWitness = {
      executedArtifactDigest: run.executedArtifactDigest,
      expectedFixBaseline: pre.expectedFixBaseline,
      result: "ancestor-proper",
    };
    // clause P2-6 (b3, content half): the gate nonce appears in the
    // run's durable content. A THROWN reader is the same face as
    // unreadable content — UNKNOWN, not an unclassified escape and
    // never a refusal (fold F-6, audit c2: the read failed, that is
    // not a statement that the nonce is absent).
    let content: string | null;
    try {
      content = deps.evidenceContent.content(run.runEvidenceRef ?? "");
    } catch (e) {
      throw new EvidenceUnverifiableError(`the evidence-content reader THREW (${(e as Error)?.message ?? "unknown"}) for runEvidenceRef '${String(run.runEvidenceRef)}' — b3 is unverifiable (F-6), no settlement, act stays owed`);
    }
    if (content === null) {
      // fold A4: the predicate could not observe the evidence —
      // UNKNOWN, not false. Fail closed WITHOUT a refusal: the act
      // stays owed and the check re-runs when content arrives.
      throw new EvidenceUnverifiableError(`the durable content named by runEvidenceRef '${String(run.runEvidenceRef)}' is unreadable or absent — b3 is unverifiable (clause G-7 / A4), no settlement, act stays owed`);
    }
    if (!content.includes(act.gate.nonce)) {
      throw new CureRefusalError("cure-settlement-evidence", "the gate nonce is absent from the durable evidence content named by runEvidenceRef (cureGateOk, clause G-7)");
    }
    // TA-3 / TA-5
  } else {
    // ---- fresh-finding-cycle evidence resolution (fold A2)
    const findPos = prefixIndexOf(prefix, "audit-finding", input.evidenceRef);
    if (findPos < 0) {
      throw new CureRefusalError("cure-settlement-evidence", `no audit-finding record '${input.evidenceRef}' in the validated prefix (clause P2-8 / P2-11)`);
    }
    const filed = prefix[findPos] as CurePrefixRecord;
    const pre = act.preimage as CurePreimageFreshFindingCycle;
    // the filing ACT resolves through the finding's durable
    // ownerActRef; the finding record durable in the log IS the
    // applied observation (fold A2 — no caller `filingApplied`).
    if (typeof filed.ownerActRef !== "string" || filed.ownerActRef === "") {
      throw new CureRefusalError("cure-settlement-evidence", `finding '${filed.id}' carries no ownerActRef — no filing act to bind (clause P2-8)`);
    }
    const actPos = prefixIndexOf(prefix, "owner-act", filed.ownerActRef);
    const actRec = actPos >= 0 ? prefix[actPos] : undefined;
    if (actPos < 0 || actRec?.op !== "audit-filing") {
      throw new CureRefusalError("cure-settlement-evidence", `finding '${filed.id}' ownerActRef '${filed.ownerActRef}' does not resolve to an audit-filing act in the prefix (clause P2-8)`);
    }
    // cureActRef names THIS cure act (identity check mirrors intake's
    // `cure-unknown-act`: identity resolution over the prefix,
    // confirmed/unsettled/not-cancelled is THIS settlement prefix's
    // judgment — records.ts v27 R5-C19-3).
    if (filed.cureActRef !== input.cureActId) {
      throw new CureRefusalError("cure-settlement-evidence", "the finding's cureActRef does not name THIS cure act (clause P2-8 — the counterexample closed)");
    }
    // the filing's claimDigest (intake-computed over the artifact
    // bytes) must equal the preimage claimDigest
    if (filed.claimDigest !== pre.claimDigest) {
      throw new CureRefusalError("cure-settlement-evidence", "the filed claimDigest does not equal the preimage claimDigest (clause P2-8)");
    }
    if (pre.reproDigestOrNull !== null) {
      if (!filed.repro || reproDigestOf(filed.repro) !== pre.reproDigestOrNull) {
        throw new CureRefusalError("cure-settlement-evidence", "the finding's repro does not re-digest to the committed reproDigestOrNull (clause P2-8)");
      }
    }
    // position: the filing act strictly after the cure act
    if (!(actPos > act.position)) {
      throw new CureRefusalError("cure-settlement-evidence", "the filing act's log position is not strictly after the cure act (clause P2-5 analog)");
    }
    // the claim is intake-computed (`claimDigest` over the artifact
    // bytes, records.ts AuditFinding.claimDigest) — the settlement
    // check NEVER re-derives claim text locally (clause P2-8); any
    // future claim-object re-derivation goes through
    // `fold.ts#digestOf` (the canonical digest, v30 one-operation
    // fold posture).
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
 * (clause C-1 + audit c1 fold A5): target must resolve to a
 * CONFIRMED act, NOT already cancelled, NOT settled, the prefix
 * must not carry a duplicate gate for it, and — O3 (fold A5) — the
 * owed gate must already be DURABLY COMPLETED: a cancel appended
 * during the crash window would strand the pair (the sweep stops
 * owing a cancelled act, so no gate ever completes and the terminal
 * outran the pair it should never have escaped). Refusal
 * `cure-gate-owed`; recovery completes the pair first
 * (`completePair`), then the owner may cancel.
 * The cancel's OWN effect set is EMPTY with the durable act record
 * as the observation-only attestation (`effectApplied` vacuously
 * true; NDR-v: never in the exception set, clause C-3 — pinned on
 * the records.ts effect-binding closed set, asserted here
 * defensively). */
export function validateCancel(
  prefix: readonly CurePrefixRecord[],
  cureActId: string,
): CureActState {
  const acts = buildCureIndex(prefix);
  const act = acts.get(cureActId);
  if (!act) throw new CureRefusalError("cure-unknown-act", `no residual-cure act '${cureActId}' in the validated prefix`);
  // fold c6-2: identity malformedness outranks every other face.
  if (act.duplicateIdentity) throw new CureRefusalError("cure-act-duplicate-identity", `act '${cureActId}': the prefix carries more than one owner-act with this id (malformed, fold c6-2)`);
  if (act.gateDuplicate) throw new CureRefusalError("cure-gate-exists", `act '${cureActId}': prefix carries more than one cure-gate (malformed, clause G-3)`);
  if (act.cancelled) throw new CureRefusalError("cure-already-cancelled", `act '${cureActId}' is already cancelled`);
  if (act.settled) throw new CureRefusalError("cure-already-settled", `act '${cureActId}' is already settled — a settlement is never undone`);
  // fold F-c5-2/c6-1 (audits c5+c6, symmetric face): occupation of
  // this act's deterministic settlement id by ANY prefix record
  // (any kind) blocks cancellation — the id admits one record, and a
  // cancel over an occupied id could produce two records there.
  if (prefix.some((r) => r.id === cureSettlementId(cureActId))) {
    throw new CureRefusalError("cure-already-settled", `settlement id '${cureSettlementId(cureActId)}' is already occupied in the prefix (fold F-c5-2/c6-1): a settlement stands for the id, whoever its payload claims to settle`);
  }
  // fold A5 (audit c1): the cancellation terminal never outruns the
  // owed gate — O3.
  if (act.gate === null) throw new CureRefusalError("cure-gate-owed", `act '${cureActId}' is in the crash window (gate owed) — recovery completes the pair first; a terminal may not strand an owed pair (O3)`);
  return act;
}

/** Clause C-2 fold-effect view: after a cancel stands, the derived
 * settlement id is PERMANENTLY VACATED and the pair is re-eligible
 * once no un-cancelled unsettled cure remains for it.
 * Audit c9 F1 (face 1): a duplicate-identity act in the view means
 * the prefix is malformed AND the index retained only the first
 * payload — pair visibility is not total, so eligibility is NOT
 * decidable; refuse the question (throw) rather than answer true
 * from an incomplete view (fail closed — the c7 probe's surviving
 * face: pair (f2,s2) answered eligible while an invisible second
 * act claimed it). */
export function pairReEligible(
  acts: ReadonlyMap<string, CureActState>,
  findingId: string,
  survivorId: string,
): boolean {
  // audit c10 F1: WHOLE-VIEW refusal precedes any pair answer — a
  // matching live act BEFORE the duplicate in insertion order used to
  // return false from an incomplete view (the defect class forbids
  // answering EITHER true or false on a malformed prefix).
  for (const act of acts.values()) {
    if (act.duplicateIdentity) {
      throw new CureRefusalError("cure-act-duplicate-identity", `act '${act.cureActId}': the prefix carries more than one owner-act with this id (malformed, fold c6-2) — pair eligibility is not decidable on such a prefix (audit c9 F1/c10 F1)`);
    }
  }
  for (const act of acts.values()) {
    if (act.findingId === findingId && act.survivorId === survivorId && !act.cancelled && !act.settled) return false;
  }
  return true;
}
