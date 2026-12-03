/**
 * NDR-k · `recovery.ts` (g1-implementation-mapping step 7) — the
 * crash-recovery duty, TOTAL by candidate kind.
 *
 * State: W (the `filing-integrity-disposition`, outcome `withdrawn`) is
 * durable and the `audit-filing-readjudication-outcome` is ABSENT. The
 * duty enumerates ALL candidates over the UNION of kinds (any
 * `audit-finding` with `ownerActRef == A` appended after W; any refusal
 * of A (`refusedActId == A`) appended after W) — the enumeration itself
 * is `readjudicationRecoveryScan` (adjudicate.ts, R5-C11-3 cardinality:
 * ZERO / ONE / TWO-OR-MORE is decided there, and recovery NEVER picks a
 * winner). Exactly-one-valid ⇒ ONE replay-only duty: deterministically
 * re-derive the pinned verdict over P(W) + the candidate's durable
 * bytes — VALIDATION, not adjudication (appends nothing, mints no
 * effect). Then, per CANONICAL KIND (v20 R5-C14-3):
 *
 *  (a) APPLIED finding — the effect validation IS the owed
 *      verification; the pinned check re-derives the P(W) verdict over
 *      P(W) + the finding's DURABLE BYTE AUTHORITY (v21 R5-C15-2): the
 *      IMMUTABLE `findingRef` ARTIFACT, bound two-ways
 *      (`sha256(artifact) == claimDigest == act draftSha256`), parsed
 *      exactly as intake parsed the spool draft, requiring `eligible`.
 *      A re-derived REFUSAL contradicts the landed applied effect ⇒
 *      forged ⇒ group-fault path. Missing artifact / transient read ⇒
 *      RETRY. Deterministic digest mismatch against either bound ⇒
 *      post-effect `findingRef-artifact` damage on the SAME group-fault
 *      route — never an outcome. Conforming ⇒ outcome `applied` +
 *      `pinnedVerdict:"eligible"`, `pinnedVerdictCode:null`.
 *  (b) PINNED refusal (P(W)-bound) — re-derive over P(W) + its
 *      embedded/re-digesting bytes; the re-derived code MUST equal
 *      `diagnosticCode` (else forged ⇒ group fault). Conforming ⇒
 *      `pinnedVerdict:"refused"`, code == the re-derived code.
 *  (c) GATE refusal (predecessor-bound, R5-C11-2, MIXED class) — its
 *      collision diagnostic is verified over its APPEND-TIME prefix by
 *      the ordinary refusal-validation rule; the pinned duty re-derives
 *      the P(W) verdict and REQUIRES `eligible` — a re-derived REFUSAL
 *      means the gate refusal asserts `eligible` against a
 *      pinned-REFUSED prefix ⇒ forged ⇒ group fault (the assertion is
 *      PROVEN by the re-derivation, never trusted from the binding
 *      mode). Conforming ⇒ `pinnedVerdict:"eligible"`, code null.
 *  (d) BYTE-FREE drift refusal (`bytesSource:"none"`,
 *      filesystem-observation) — NO draft bytes exist; the duty runs
 *      over the refusal record's OWN RECORDED `spoolObserved`
 *      observation (current filesystem state NEVER substitutes),
 *      re-deriving the drift verdict over P(W) + that recorded
 *      observation. NO drift case is ever "eligibility-shaped" (v21
 *      R5-C15-1): a re-derivation returning `eligible` contradicts the
 *      landed P(W)-bound refusal ⇒ forged. Conforming ⇒
 *      `pinnedVerdict:"refused"`, code == R2's own `diagnosticCode`.
 *
 * FAILURE ROUTE, ALL KINDS (NDR-k): TRANSIENT re-derivation failure ⇒
 * RETRY (the duty REMAINS OPEN; nothing is terminalized — the same
 * doctrine as §14.10.3 "transient failures are retried, never
 * terminalized"). DETERMINISTIC failure ⇒ the prefix contradicts the
 * pinned-input guarantee ⇒ GROUP-FAULT path. Candidate/check mismatch ⇒
 * group fault, never an outcome. TWO OR MORE candidates of ANY
 * combination, or a candidate failing re-validation ⇒
 * `readjudication-group` fault (per NDR-h). NO candidate ⇒ re-run the
 * adjudication over P(W) with the NDR-j gate (disposition
 * `re-adjudicate`).
 *
 * WITHDRAWN-ONLY: the group fault's only exit is the `withdrawn`
 * disposition (`readjudication-group` ∈ `WITHDRAWN_ONLY_FAILING_CHECKS`
 * — `refiled` is INEXPRESSIBLE: a corrupted candidate group establishes
 * no result to replace, R5-C8-5/R5-C11-3); withdrawal RETIRES the group
 * — no re-adjudication owed — and terminalizes per NDR-l.
 *
 * TA-5 (log-atomicity scope): the D1=A complete-the-pair owed-gate
 * sweep below (`completeOwedCureGates`, marked at its enforcement site)
 * is the recovery half of the TA-5 pair; the dispatch-gating half is
 * `cure.ts` (step 8). The gate protocol is consumed through the
 * step-1 seam `CureGateProtocolIfc` (records.ts) — step 7 tests
 * complete-the-pair against FAKES of it; the real protocol lands behind
 * the same shape in step 8 (seam c3 m2).
 *
 * V-g8…V-g13 ports (the §14.10.3 (c) restart, normative source = the
 * (c1-M) outcome matrix): the second section below ports the
 * cure-gate restart SEMANTICS — (c1a) semantic-check replay (O1/O3,
 * one-gate-per-act, terminal-combination; V-g10/V-g11), terminal-
 * first classification with durability establishment (V-g12/V-g12b),
 * per-FILE single-establishing-fsync equivalence (V-g13), and the
 * pass-level outcomes P-REFUSE/P-SYNCFAIL/P-APPENDFAIL/P-COMPLETE.
 * (c0)-side mechanics — validate-without-mutation (V-g8), tail
 * repair (V-g1/V-g2/V-g4), the establishing fsync itself — are the
 * transport pass's (s5log.ts); this module owns the rows the driver
 * consumes.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import * as path from "node:path";

import {
  filingStageLadder,
  validateIntakePrefixOpVocabulary,
  showOperand,
  SpoolIoError,
  type PrefixRecord,
} from "./intake.js";
import type { AuditFilingPayload } from "./records.js";
import {
  checkClassOfRefusalCode,
  isSha256Hex,
  isOwnerActOp,
  WITHDRAWN_ONLY_FAILING_CHECKS,
  type AuditFilingIntakeRefusal,
  type AuditFinding,
  type CureGate,
  type CureGateProtocolIfc,
  type FailingCheck,
  type FilingRefusalCode,
  type RefusalCheckClass,
} from "./records.js";
import {
  matchesPrefixBinding,
  readjudicationRecoveryScan,
  refusalBytesSource,
  appliedOutcomeFields,
  pinnedRefusalOutcomeFields,
  gateRefusalOutcomeFields,
  type ReadjudicationOutcomeFields,
} from "./adjudicate.js";

/* ================= NDR-k candidate kinds (canonical a–d) ============= */

/** The canonical NDR-k candidate-kind closed set (a–d). */
export const NDRK_CANDIDATE_KINDS = Object.freeze([
  "applied-finding",
  "pinned-refusal",
  "gate-refusal",
  "byte-free-drift-refusal",
] as const);
export type NdrkCandidateKind = (typeof NDRK_CANDIDATE_KINDS)[number];

/* ======================= transient vs deterministic ================= */

/** A TRANSIENT re-derivation failure (storage unreadable, artifact
 * missing or momentarily unreadable): the duty REMAINS OPEN for the
 * next pass — it is never terminalized into a group fault (NDR-k
 * failure-route split; §14.10.3 retry doctrine). Thrown by the
 * re-derivation helpers and converted by `dutyTotal`. */
export class RecoveryTransientError extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = "RecoveryTransientError";
  }
}

/* ===================== the findingRef artifact ====================== */

export type ArtifactRead =
  | { state: "ok"; bytes: Buffer }
  | { state: "missing" };

/** Read a finding's IMMUTABLE `findingRef` artifact (v21 R5-C15-2 byte
 * authority) under `episodeDir`. `missing` (ENOENT) ⇒ RETRY (same
 * route as a transient spool failure); every other read failure throws
 * `SpoolIoError` (also the retry route — a permission/EIO fault is
 * transient, NEVER a damage verdict). Deterministic digest mismatch is
 * decided by the CALLER over the returned bytes (damage ⇒ group-fault
 * route), never here. */
export function readFindingArtifact(episodeDir: string, findingRef: string): ArtifactRead {
  if (typeof findingRef !== "string" || findingRef === "" || path.isAbsolute(findingRef)) {
    // A non-relative findingRef cannot name an in-episode artifact;
    // treating it as damage would terminalize on a shape question the
    // record envelope already governs — retry with the repair channel.
    throw new RecoveryTransientError(`findingRef ${JSON.stringify(findingRef)} is not a relative artifact path — retry via repair`);
  }
  const p = path.normalize(path.join(episodeDir, findingRef));
  if (!p.startsWith(path.normalize(episodeDir) + path.sep)) {
    throw new RecoveryTransientError(`findingRef ${JSON.stringify(findingRef)} escapes the episode dir — retry via repair`);
  }
  let raw: Buffer;
  try {
    raw = readFileSync(p) as Buffer;
  } catch (e) {
    if ((e as { code?: string }).code === "ENOENT") return { state: "missing" };
    throw new SpoolIoError(
      `findingRef artifact read failed with a non-absence error (${(e as Error).message}) — retryable, never damage`,
    );
  }
  return { state: "ok", bytes: raw };
}

/* ============== the pure pinned re-derivation (P(W) + bytes) ========= */

/** The outcome of re-running the PURE intake stage ladder (parse →
 * vocab → mapping-shape → must-equal → MIXED → schema floor) over
 * caller-verified draft bytes against the P(W) prefix — the same
 * stages, same order, same closed codes as `adjudicateFiling`
 * (intake.ts), MINUS the spool read (the bytes are already supplied
 * from the candidate's durable authority) and MINUS the mint (this is
 * validation, not adjudication — NDR-k). `null` = `eligible`.
 * `input-error` is a TRANSIENT classification fault of the CANDIDATE
 * BYTES the caller must not record (the ladder reaching here with
 * non-parseable bytes means the bytes were NOT digest-verified first —
 * the caller's obligation). */
export type PinnedReDerivation =
  | { status: "eligible" }
  | { status: "refused"; code: FilingRefusalCode }
  | { status: "invalid-evidence" };

/** Re-run the pure filing stage ladder over digest-verified bytes and
 * the caller-validated P(W) view. The caller MUST supply bytes whose
 * sha256 equals the act's `draftSha256` (the two-way bound) and a
 * prefix parsed from the P(W) lines — this performs no digest check
 * and no binding check of its own (those are the two guards the
 * kinds-(a)/(b) dispatchers run first).
 *
 * S7-F4: this DELEGATES to intake.ts `filingStageLadder` — the single
 * source of the ordered stage sequence. The former copy here omitted
 * `CLAIM_MAX_CHARS` and the `affectedNorm.sha256` type check, so it
 * could produce a later diagnostic (or eligibility) where the live
 * intake produces `owner-filing-mapping` — exactly the drift NDR-k
 * forbids ("re-derivation using the INTAKE verdict over the durable
 * bytes, not a divergent approximation"). */
export function rederivePinnedFilingVerdict(
  prefix: readonly PrefixRecord[],
  bytes: Buffer,
  payload: AuditFilingPayload,
): PinnedReDerivation {
  const r = filingStageLadder(prefix, bytes, payload);
  if (r.outcome === "transient") throw new RecoveryTransientError(`draft parse hit a transient fault: ${r.reason}`);
  if (r.outcome === "refused") return { status: "refused", code: r.code };
  return { status: "eligible" };
}

/* ========================= duty-result union ========================= */

export type RecoveryDutyResult =
  /** W malformed / unresolvable — integrity territory, group-fault path. */
  | { duty: "group-fault"; failingCheck: FailingCheck; withdrawnOnly: true; reason: string }
  /** the group is already closed by its outcome — nothing owed. */
  | { duty: "closed"; outcomeId: string }
  /** NDR-k no-candidate branch: re-run the adjudication over P(W)
   * with the NDR-j gate (the caller owns the adjudication driver). */
  | { duty: "re-adjudicate"; withdrawalId: string }
  /** TRANSIENT re-derivation failure — the duty REMAINS OPEN (retry
   * the next pass); nothing was terminalized. */
  | { duty: "retry"; candidateKind: NdrkCandidateKind; reason: string }
  /** EXACTLY-ONE-VALID replay: the outcome fields a conforming replay
   * RECORDS (built by the adjudicate.ts builders — validation-only:
   * NOTHING is appended here). */
  | { duty: "replay"; candidateKind: NdrkCandidateKind; outcome: ReadjudicationOutcomeFields }
  /** EXACTLY-ONE-VALID but the candidate is a group kind whose
   * re-validation FAILED deterministically — group-fault path
   * (`readjudication-group` unless the damage names itself, e.g.
   * `findingRef-artifact`). */
  | { duty: "group-fault-after-validation"; failingCheck: FailingCheck; candidateKind: NdrkCandidateKind; withdrawnOnly: true; reason: string };

/* ======================== kind classification ======================== */

export type ClassifiedCandidate =
  | { kind: "applied-finding"; finding: AuditFinding }
  | { kind: "pinned-refusal"; refusal: AuditFilingIntakeRefusal }
  | { kind: "gate-refusal"; refusal: AuditFilingIntakeRefusal }
  | { kind: "byte-free-drift-refusal"; refusal: AuditFilingIntakeRefusal }
  /** candidate/check mismatch (NDR-k): class contradiction, malformed
   * byte evidence, or an illegal binding — group fault, never an
   * outcome. */
  | { kind: "mismatch"; reason: string };

/** Classify the ONE scan survivor (index `ci` into `lines`, `wi` = W's
 * index) into the canonical kind by its durable evidence: the
 * diagnostic classifier vs its `checkClass` (self-contradiction ⇒
 * mismatch), the derived `bytesSource` (NDR-e, never trusted from the
 * wire), and the prefix binding (P(W)-bound vs append-time-bound). */
export function classifyCandidate(
  lines: readonly string[], ci: number, wi: number, draftSha256: string,
): ClassifiedCandidate {
  const rec = JSON.parse(lines[ci] as string) as Record<string, unknown>;
  if (rec.kind === "audit-finding") {
    return { kind: "applied-finding", finding: rec as unknown as AuditFinding };
  }
  if (rec.kind !== "audit-filing-intake-refusal") {
    return { kind: "mismatch", reason: `scan survivor at ${ci} is neither a finding nor a refusal` };
  }
  const r = rec as unknown as AuditFilingIntakeRefusal;
  // (1) candidate/check mismatch guard: the code's class must equal
  // the record's checkClass (NDR-g: self-contradictory ⇒ malformed).
  const cls: RefusalCheckClass | null = checkClassOfRefusalCode(r.diagnosticCode);
  if (cls === null || cls !== r.checkClass) {
    return { kind: "mismatch", reason: `diagnosticCode ${JSON.stringify(r.diagnosticCode)} classifies ${JSON.stringify(cls)} but the record carries checkClass ${JSON.stringify(r.checkClass)}` };
  }
  // (2) byte provenance DERIVED from the record's own evidence.
  const bytesSource = refusalBytesSource(r, draftSha256);
  if (bytesSource === null) {
    return { kind: "mismatch", reason: "byte provenance is not derivable from the refusal's durable evidence (embedded digest mismatch / malformed observation pair)" };
  }
  const pBound = matchesPrefixBinding(lines.slice(0, wi), r.intakePrefixEndId, r.intakePrefixSha256);
  if (bytesSource === "none") {
    // (d) byte-free drift refusal — only the drift code is
    // filesystem-observation, and it is P(W)-bound (drift never
    // reaches the gate, adjudicate.ts gate note).
    if (cls !== "filesystem-observation" || r.diagnosticCode !== "owner-filing-draft-drift") {
      return { kind: "mismatch", reason: `bytesSource "none" paired with ${JSON.stringify(r.diagnosticCode)}/${cls} is not the drift shape` };
    }
    if (!pBound) return { kind: "mismatch", reason: "drift refusal is not bound to P(W)" };
    return { kind: "byte-free-drift-refusal", refusal: r };
  }
  // content-addressed: pinned (P(W)-bound) vs gate (append-time-bound)
  if (pBound) return { kind: "pinned-refusal", refusal: r };
  const appendBound = matchesPrefixBinding(lines.slice(0, ci), r.intakePrefixEndId, r.intakePrefixSha256);
  if (cls === "mixed" && appendBound) return { kind: "gate-refusal", refusal: r };
  return { kind: "mismatch", reason: "refusal binds neither P(W) nor its append-time prefix" };
}

/* ===================== per-kind re-validation ======================== */

function pRecords(lines: readonly string[], wi: number): PrefixRecord[] {
  return lines.slice(0, wi).map((l) => JSON.parse(l) as PrefixRecord);
}

/** (a) APPLIED finding — effect validation + the findingRef-artifact
 * pinned re-derivation over P(W). */
function validateApplied(
  input: RecoveryDutyInput, finding: AuditFinding, prefix: PrefixRecord[],
): RecoveryDutyResult {
  if (typeof finding.claimDigest !== "string" || !isSha256Hex(finding.claimDigest)) {
    return groupFaultAfterValidation("readjudication-group", "applied-finding", "claimDigest is not a hex digest — the two-way bound is uncheckable");
  }
  const art = readFindingArtifact(input.episodeDir, finding.findingRef);
  if (art.state === "missing") {
    return { duty: "retry", candidateKind: "applied-finding", reason: "findingRef artifact missing — retry (missing artifact is NOT damage, v21 R5-C15-2)" };
  }
  const d = createHash("sha256").update(art.bytes).digest("hex");
  if (d !== finding.claimDigest || d !== input.actDraftSha256) {
    // deterministic mismatch against EITHER bound ⇒ post-effect
    // artifact damage on the SAME group-fault route, never an outcome.
    return groupFaultAfterValidation("findingRef-artifact", "applied-finding",
      `artifact digest ${d} diverges from claimDigest ${finding.claimDigest} / act draftSha256 ${input.actDraftSha256} — damaged candidate`);
  }
  const verdict = rederivePinnedFilingVerdict(prefix, art.bytes, input.actPayload);
  if (verdict.status === "invalid-evidence") {
    return groupFaultAfterValidation("readjudication-group", "applied-finding", "pinned re-derivation could not consume its own evidence");
  }
  if (verdict.status === "refused") {
    // a re-derived REFUSAL contradicts the landed applied effect
    return groupFaultAfterValidation("readjudication-group", "applied-finding",
      `pinned re-derivation over P(W) refused (${verdict.code}) against a landed applied effect — forged candidate`);
  }
  const outcome = appliedOutcomeFields(input.withdrawalId, finding.id);
  if (outcome === null) return groupFaultAfterValidation("readjudication-group", "applied-finding", "outcome builder rejected (empty id)");
  return { duty: "replay", candidateKind: "applied-finding", outcome };
}

/** (b) PINNED refusal — the FULL ordered intake ladder (S7-F4 single
 * source) re-derived over P(W) + the embedded bytes; the re-derived
 * verdict's CODE MUST EQUAL `diagnosticCode`. S7-F3: running only the
 * MIXED stage let a draft that the intake would have refused EARLIER
 * (malformed mapping, payload mismatch) replay under the later MIXED
 * code it happens to trigger — the ordered stages decide the verdict,
 * so the ordered ladder is what runs, for every class alike. */
function validatePinned(
  input: RecoveryDutyInput, r: AuditFilingIntakeRefusal, prefix: PrefixRecord[],
): RecoveryDutyResult {
  if (typeof r.adjudicatedDraftBytes !== "string") {
    return groupFaultAfterValidation("readjudication-group", "pinned-refusal", "pinned refusal without embedded bytes — provenance underyivable");
  }
  const verdict = rederivePinnedFilingVerdict(prefix, Buffer.from(r.adjudicatedDraftBytes, "utf8"), input.actPayload);
  if (verdict.status === "invalid-evidence") {
    return groupFaultAfterValidation("readjudication-group", "pinned-refusal", "pinned re-derivation could not consume its own evidence");
  }
  if (verdict.status !== "refused" || verdict.code !== r.diagnosticCode) {
    return groupFaultAfterValidation("readjudication-group", "pinned-refusal",
      `full-ladder re-derivation over P(W) returned ${JSON.stringify(verdict)} ≠ diagnosticCode ${JSON.stringify(r.diagnosticCode)} — forged`);
  }
  const outcome = pinnedRefusalOutcomeFields(input.withdrawalId, r.id, r, input.actDraftSha256);
  if (outcome === null) return groupFaultAfterValidation("readjudication-group", "pinned-refusal", "pinned outcome builder rejected (underyivable provenance)");
  return { duty: "replay", candidateKind: "pinned-refusal", outcome };
}

/** (c) GATE refusal — BOTH required verdicts are PROVEN (S7-F2),
 * neither inferred from the binding mode:
 *  1. the FULL intake ladder over P(W) + the embedded bytes is
 *     ELIGIBLE (the outcome records `pinnedVerdict:"eligible"` — it
 *     must be re-derived, and every earlier stage counts, not just
 *     the MIXED one);
 *  2. the recorded collision diagnostic actually HOLDS: the same
 *     ladder over the refusal's APPEND-TIME prefix must refuse with
 *     EXACTLY `diagnosticCode` (the earlier stages are
 *     prefix-independent and pass by (1); a different code — or
 *     eligibility — at append-time means the collision never
 *     happened, forged). */
function validateGate(
  input: RecoveryDutyInput, r: AuditFilingIntakeRefusal, prefix: PrefixRecord[], appendPrefix: PrefixRecord[],
): RecoveryDutyResult {
  if (typeof r.adjudicatedDraftBytes !== "string") {
    return groupFaultAfterValidation("readjudication-group", "gate-refusal", "gate refusal without embedded bytes");
  }
  const bytes = Buffer.from(r.adjudicatedDraftBytes, "utf8");
  const pinned = filingStageLadder(prefix, bytes, input.actPayload);
  if (pinned.outcome === "transient") throw new RecoveryTransientError(`P(W) ladder hit a transient fault: ${pinned.reason}`);
  if (pinned.outcome !== "eligible") {
    // the gate refusal asserts `eligible` against a pinned-REFUSED prefix
    return groupFaultAfterValidation("readjudication-group", "gate-refusal",
      `P(W) full-ladder verdict ${JSON.stringify(pinned)} — gate refusal asserts eligible against a pinned-refused prefix, forged`);
  }
  const collision = filingStageLadder(appendPrefix, bytes, input.actPayload);
  if (collision.outcome === "transient") throw new RecoveryTransientError(`append-time ladder hit a transient fault: ${collision.reason}`);
  if (collision.outcome !== "refused" || collision.code !== r.diagnosticCode) {
    return groupFaultAfterValidation("readjudication-group", "gate-refusal",
      `collision re-derivation over the append-time prefix returned ${JSON.stringify(collision)} ≠ diagnosticCode ${JSON.stringify(r.diagnosticCode)} — the collision never held, forged`);
  }
  const outcome = gateRefusalOutcomeFields(input.withdrawalId, r.id);
  if (outcome === null) return groupFaultAfterValidation("readjudication-group", "gate-refusal", "gate outcome builder rejected (empty id)");
  return { duty: "replay", candidateKind: "gate-refusal", outcome };
}

/** (d) BYTE-FREE drift refusal — re-derive the drift verdict over
 * P(W) + the record's OWN RECORDED observation (the current
 * filesystem NEVER substitutes). The drift check's evidence is exactly
 * what P(W)'s drift check consumed, so the re-derivation can only
 * return the drift refusal itself. */
function validateDrift(
  input: RecoveryDutyInput, r: AuditFilingIntakeRefusal, prefix: PrefixRecord[],
): RecoveryDutyResult {
  void prefix; // the drift verdict over P(W) consumes P(W) only through the recorded observation
  const rederived = rederiveDriftVerdict(r, input.actDraftSha256);
  if (rederived === "eligible") {
    // v21 R5-C15-1: no drift case is ever "eligibility-shaped"
    return groupFaultAfterValidation("readjudication-group", "byte-free-drift-refusal",
      "drift re-derivation returned eligible — contradicts the landed P(W)-bound refusal, forged");
  }
  if (rederived !== r.diagnosticCode) {
    return groupFaultAfterValidation("readjudication-group", "byte-free-drift-refusal",
      `drift re-derivation ${JSON.stringify(rederived)} ≠ recorded diagnosticCode ${JSON.stringify(r.diagnosticCode)}`);
  }
  const outcome = pinnedRefusalOutcomeFields(input.withdrawalId, r.id, r, input.actDraftSha256);
  if (outcome === null) return groupFaultAfterValidation("readjudication-group", "byte-free-drift-refusal", "drift outcome builder rejected");
  return { duty: "replay", candidateKind: "byte-free-drift-refusal", outcome };
}

/** Re-derive the drift diagnostic over the record's RECORDED
 * `spoolObserved` observation (the durable historical observation —
 * never the current filesystem). The drift check over an observation
 * of the spool against the act's `draftSha256` yields
 * `owner-filing-draft-drift` for absent/mismatch evidence and
 * "eligible" only if the observation is byte-agreeing (impossible for
 * a durably-recorded drift pair — which is the v21 R5-C15-1 point). */
export function rederiveDriftVerdict(
  r: Pick<AuditFilingIntakeRefusal, "spoolObserved" | "observedSha256">, draftSha256: string,
): "owner-filing-draft-drift" | "eligible" {
  if (r.spoolObserved === "absent") return "owner-filing-draft-drift";
  if (r.spoolObserved === "mismatch" && isSha256Hex(r.observedSha256 ?? "") && r.observedSha256 !== draftSha256) {
    return "owner-filing-draft-drift";
  }
  return "eligible";
}

/* ========================= the total duty ============================ */

export interface RecoveryDutyInput {
  /** the `filing-integrity-disposition` (outcome `withdrawn`) id — W */
  withdrawalId: string;
  /** writer-canonical log lines through the current tip (the scan's
   * authority; W must be among them) */
  lines: readonly string[];
  /** the episode dir (for the findingRef artifact read, kind (a)) */
  episodeDir: string;
  /** the faulted act's `draftSha256` as established by the act's OWN
   * durable record (the act-identity obligation adjudicate.ts imposes
   * on callers — recovery does not resolve the act itself) */
  actDraftSha256: string;
  /** the faulted act's filing payload (the must-equal stage operands
   * for the pure-ladder re-derivations) */
  actPayload: AuditFilingPayload;
}

/**
 * NDR-k duty entry — TOTAL over the scan result: every branch
 * (closed / no-candidate / ≥2 / one-candidate of each kind, each with
 * its TRANSIENT/DETERMINISTIC split) returns a named disposition; no
 * branch is silent and no branch re-executes an effect. Validation is
 * append-free; the `replay` result's `outcome` is what the caller
 * (the serialized-protocol driver) appends LAST in the W→effect→
 * outcome critical section, never here.
 */
export function dutyTotal(input: RecoveryDutyInput): RecoveryDutyResult {
  if (!Array.isArray(input.lines) || input.lines.some((l) => typeof l !== "string")) {
    return { duty: "group-fault", failingCheck: "readjudication-group", withdrawnOnly: true, reason: "non-line input — the group is not revalidable" };
  }
  if (typeof input.actDraftSha256 !== "string" || !isSha256Hex(input.actDraftSha256)) {
    return { duty: "group-fault", failingCheck: "act-payload", withdrawnOnly: true, reason: "the act digest the caller established is not hex — no re-derivation is decidable" };
  }
  const scan = readjudicationRecoveryScan(input.lines, input.withdrawalId);
  switch (scan.status) {
    case "closed":
      return { duty: "closed", outcomeId: scan.outcomeId };
    case "malformed-w":
      return { duty: "group-fault", failingCheck: "readjudication-group", withdrawnOnly: true, reason: "W (or its fault chain / P(W) binding) is malformed" };
    case "no-candidate":
      return { duty: "re-adjudicate", withdrawalId: input.withdrawalId };
    case "group-fault":
      // ≥2 candidates of ANY combination: recovery NEVER picks a
      // winner, never silently discharges, never re-mints.
      return { duty: "group-fault", failingCheck: "readjudication-group", withdrawnOnly: true, reason: "two or more candidates after W — no winner is ever picked" };
    case "candidate-needs-validation": {
      // EXACTLY ONE candidate — locate W for the P(W) view, classify,
      // then run the kind's re-validation. Transient failures escape
      // as RecoveryTransientError/SpoolIoError and become RETRY.
      let wi = -1;
      for (let i = 0; i < input.lines.length; i++) {
        try {
          const r = JSON.parse(input.lines[i] as string) as { id?: string };
          if (r.id === input.withdrawalId) { wi = i; break; }
        } catch {
          return { duty: "group-fault", failingCheck: "readjudication-group", withdrawnOnly: true, reason: "unparseable line inside a scan-validated group — implementation fault" };
        }
      }
      if (wi < 0) {
        return { duty: "group-fault", failingCheck: "readjudication-group", withdrawnOnly: true, reason: "W not found though the scan validated it — implementation fault" };
      }
      // classifyCandidate/pRecords only parse lines the scan already
      // parsed and bound — they throw nothing transient; only the
      // kind re-validations do (artifact reads, ladder parses).
      const cls = classifyCandidate(input.lines, scan.index, wi, input.actDraftSha256);
      // c17-c (audit F1 HIGH, recovery leg): the P(W) view is gated
      // BEFORE ANY validator runs — the drift re-derivation consumes
      // only the recorded observation and would otherwise replay a
      // refusal minted over a junk-op prefix that the intake would
      // have rejected (closed-set fold c17, same typed contract as
      // the filing side). Thrown OUTSIDE the transient catch: the
      // contract error never launders into a retry.
      validateIntakePrefixOpVocabulary(pRecords(input.lines, wi));
      try {
        const prefix = pRecords(input.lines, wi);
        switch (cls.kind) {
          case "mismatch":
            // candidate/check mismatch ⇒ group fault, never an outcome
            return { duty: "group-fault", failingCheck: "readjudication-group", withdrawnOnly: true, reason: `candidate/check mismatch: ${cls.reason}` };
          case "applied-finding":
            return validateApplied(input, cls.finding, prefix);
          case "pinned-refusal":
            return validatePinned(input, cls.refusal, prefix);
          case "gate-refusal":
            return validateGate(input, cls.refusal, prefix, pRecords(input.lines, scan.index));
          case "byte-free-drift-refusal":
            return validateDrift(input, cls.refusal, prefix);
        }
      } catch (e) {
        if (e instanceof RecoveryTransientError || e instanceof SpoolIoError) {
          const kind: NdrkCandidateKind =
            cls.kind === "mismatch" ? "applied-finding" : cls.kind;
          return { duty: "retry", candidateKind: kind, reason: (e as Error).message };
        }
        throw e;
      }
      return { duty: "group-fault", failingCheck: "readjudication-group", withdrawnOnly: true, reason: "exhaustiveness fallthrough — implementation fault" };
    }
  }
}

function groupFaultAfterValidation(
  failingCheck: FailingCheck, candidateKind: NdrkCandidateKind, reason: string,
): RecoveryDutyResult {
  return { duty: "group-fault-after-validation", failingCheck, candidateKind, withdrawnOnly: true, reason };
}

/** The withdrawn-only guard (NDR-k / R5-C11-3): the ONLY admissible
 * disposition outcome for a group fault is `withdrawn` — `refiled` is
 * INEXPRESSIBLE (a corrupted candidate group establishes no result to
 * replace). The disposition driver consults this BEFORE authorizing. */
export function dispositionOutcomeExpressible(failingCheck: FailingCheck): ("refiled" | "withdrawn")[] {
  return WITHDRAWN_ONLY_FAILING_CHECKS.includes(failingCheck)
    ? ["withdrawn"]
    : ["refiled", "withdrawn"];
}

/* ================= TA-5 · D1=A complete-the-pair sweep ============== */

export interface OwedGateSweepResult {
  /** gates appended by complete-the-pair this pass */
  completed: CureGate[];
  /** acts whose pair was already complete / not owed (nothing done) */
  notOwed: string[];
  /** protocol refusals: `owe-check` — the act's pair is NEVER forced
   * (cancelled/settled/unconfirmable, the fault belongs to the cure
   * protocol, no append was attempted so the sweep CONTINUES);
   * `append` — the completePair append itself failed (definite OR
   * indeterminate): under V-g9/matrix P-APPENDFAIL NO FURTHER APPEND
   * OF ANY KIND may follow, so the sweep HALTS — the indeterminate
   * failure may have left bytes on disk and a second act's append
   * could interleave behind them. The seam cannot distinguish the
   * two failure faces, so every completePair exception is treated as
   * the append failure it may be. */
  refused: { cureActId: string; face: "owe-check" | "append"; error: string }[];
  /** true iff the sweep HALTED on an append-face failure */
  halted: boolean;
  /** acts the halt left untouched (never queried, never appended) —
   * each remains OWED for the next process (matrix E-12, C1-2) */
  unattempted: string[];
}

/**
 * TA-5 (log-atomicity scope) — enforcement site (recovery half): the
 * crash tearing the confirm/gate append pair leaves a confirmed
 * `residual-cure` act with its `cure-gate` OWED; at restart, BEFORE
 * any queue/finalization pass (the boundary is never evaluated
 * against an unrestored gate, NDR-v), the sweep completes the pair
 * through the step-1 seam `CureGateProtocolIfc` — after the act,
 * never before; one gate per act forever; the step-8 `cure.ts`
 * implementation lands behind this same interface (the fake-vs-real
 * differential lands there).
 *
 * // TA-5
 */
export function completeOwedCureGates(
  protocol: CureGateProtocolIfc, cureActIds: readonly string[],
): OwedGateSweepResult {
  const completed: CureGate[] = [];
  const notOwed: string[] = [];
  const refused: { cureActId: string; face: "owe-check" | "append"; error: string }[] = [];
  let halted = false;
  let unattempted: string[] = [];
  const ids = [...cureActIds];
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i] as string;
    if (halted) {
      unattempted.push(id);
      continue;
    }
    let owed: boolean;
    try {
      owed = protocol.owesGate(id);
    } catch (e) {
      // owe-check face: nothing was attempted, the sweep CONTINUES
      refused.push({ cureActId: id, face: "owe-check", error: (e as Error).message });
      continue;
    }
    if (!owed) {
      notOwed.push(id);
      continue;
    }
    try {
      completed.push(protocol.completePair(id));
    } catch (e) {
      // S7-F1 (V-g9 / matrix P-APPENDFAIL): an indeterminate append
      // failure may have left bytes on disk — NO further append of any
      // kind this pass. The sweep HALTS; the remainder stays owed.
      refused.push({ cureActId: id, face: "append", error: (e as Error).message });
      halted = true;
    }
  }
  return { completed, notOwed, refused, halted, unattempted };
}

/* re-exported for the TA-5 traceability test */
export const TA5_ENFORCEMENT_SITE = "recovery.ts:completeOwedCureGates";

/* ==================================================================== */
/*  V-g8…V-g13 · cure-gate restart classification — the (c1-M) matrix   */
/* ==================================================================== */

/**
 * The restart classification of §14.10.3 (c), ported from the
 * normative (c1-M) OUTCOME MATRIX (v33 structural fold; matrices are
 * normative over any narrative). The transport pass (§13.1/s5log)
 * owns the MECHANICS — (c0) ownership → validation WITHOUT MUTATION
 * (V-g8: a load-rejecting file is never touched, not even an
 * independently repairable final fragment) → §13.1 tail repair (V-g1
 * partial-truncate / V-g2 complete-keep) → (c1a) semantic checks →
 * AT MOST ONE establishing fsync per pass ((c1b)/(c1c), per-FILE
 * establishment, V-g13). This section owns the SEMANTIC rows: given
 * the validated/repaired prefix, the driver's provenance knowledge,
 * the single pass-sync outcome, and the (a)-loop append outcomes, it
 * assigns every `residual-cure` act exactly one FINAL classification
 * (or a pass-level outcome that classifies nothing).
 *
 * Axes (closed, per matrix): TERMINAL — none | known-successful |
 * UNKNOWN+sync-succeeded | UNKNOWN+sync-failed | UNKNOWN+no-result;
 * GATE — absent | present-established | present-unsynced |
 * ineligible (a pass-level P-REFUSE at (c1a), never a row).
 * The (a)-loop itself (one attempt per owed gate per process, single
 * fail-stop, V-g9 no-further-appends-after-failure) is the driver's
 * obligation; this classifier consumes its outcomes.
 */

/** A record's ORIGINATING fsync provenance as KNOWN to the recovery
 * driver: `known-successful` only when an append path positively
 * established the sync (this process's own acked append); `unknown`
 * across a crash window — readable ≠ proven (V-g5; the v32 rationale
 * restatement: the window restart guards is storage failure). */
export type OriginFsyncOutcome = "known-successful" | "unknown";

/** The pass's SINGLE establishing fsync outcome (C6-1: at most one
 * per pass; establishment is PER-FILE — the outcome depends on the
 * sync's RESULT alone, never on WHICH record demanded it — V-g13).
 * `none` = never demanded or never resolved (a refused pass). */
export type EstablishingSyncOutcome = "none" | "succeeded" | "failed";

/** The (a)-loop outcome for ONE act's owed-gate append (E-10 is the
 * TRANSITIONAL state between attempt-reached and this result; the
 * classifier is called with the result, so E-10 never appears as a
 * final row — C28-1). */
export type OwedAppendOutcome = "not-attempted" | "succeeded" | "failed";

/** A (c1a)/(c0) violation: P-REFUSE — the matrix is NEVER consulted
 * for a refused prefix (C3-1). The transport's make() runs the same
 * checks before any sync; this module REPLAYS them defensively — a
 * violation thrown here means the caller classified an unrefused-
 * enough prefix (implementation fault), never a policy outcome. */
export class RecoverySemanticViolationError extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = "RecoverySemanticViolationError";
  }
}

/** S7-F5: a VIOLATED PRECONDITION, not a pass outcome. The scan's
 * input is contractually a VALIDATED + REPAIRED prefix (§14.10.3
 * (c0) validation and §13.1 tail repair run BEFORE (c1a)); a line
 * that will not parse means the caller handed the classifier corrupt
 * input it claimed was clean — an implementation/contract fault.
 * This error is a DISTINCT class from RecoverySemanticViolationError
 * precisely so `cureGateRecoveryPass` NEVER launders it into
 * P-REFUSE: a load failure and a semantic refusal must stay
 * distinguishable to the caller (the driver's repair path vs the
 * matrix's refusal path). It ALSO covers driver-trace contract
 * faults of the pass itself — an impossible append trace (V-g9
 * fail-stop, (a)-loop scope, skipped owed act): the prefix is
 * VALID, the caller's REPORT violates its contract, so these throw
 * THIS class and never route into the scan's P-REFUSE catch
 * (audit c7-F1: drivers must be able to distinguish "repair the
 * prefix / your trace" from "refuse this log"). */
export class RecoveryPrefixContractError extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = "RecoveryPrefixContractError";
  }
}

/** One durable terminal fact for an act (cancellation owner-act or
 * derived settlement). */
type TerminalFact = { id: string; index: number; kind: "cancel" | "settlement" };

/** Prefix facts for the classification, collected by ONE ordered
 * scan; the (c1a) semantic checks are replayed DURING the scan. */
interface CureGatePrefixFacts {
  /** `residual-cure` owner-act id → line index */
  acts: Map<string, number>;
  /** cureActId → its single gate */
  gates: Map<string, { id: string; index: number }>;
  /** gate RECORD id → its line index (O2 operand) */
  gateIds: Map<string, number>;
  /** cureActId → its terminal records (cancel and/or settlement —
   * BOTH for one act is a violation, checked here) */
  terminals: Map<string, TerminalFact[]>;
}

/** Scan the validated/repaired prefix and replay the (c1a) semantic
 * checks (O1 gate-follows-act; O3 gate-precedes-terminal — a gate
 * appended after its act's cancellation/settlement is refused,
 * V-g10; one-gate-per-act; terminal-combination cancel+settlement
 * forbidden). Throws `RecoverySemanticViolationError` (= P-REFUSE
 * class); returns the facts only for a clean prefix. */
export function scanCureGatePrefix(lines: readonly string[]): CureGatePrefixFacts {
  // c26 fold (precedence uniformity): the prefix is FULLY parsed and
  // vocabulary-checked BEFORE any line is semantically consumed —
  // same order as the cure index and the intake gate (an out-of-set
  // owner-act op anywhere outranks a semantic violation anywhere;
  // before the fold the interleaved scan let an EARLIER malformed
  // cancellation mask a LATER junk op). Contract faults keep their
  // per-line order within the check pass (the pass consumes nothing,
  // so a fault cannot be consumed before it is reported).
  const parsed: Record<string, unknown>[] = [];
  lines.forEach((line, index) => {
    let rec: Record<string, unknown>;
    try {
      rec = JSON.parse(line) as Record<string, unknown>;
    } catch {
      // S7-F5: NOT a semantic violation — the prefix was CLAIMED
      // validated+repaired upstream; an unparseable line violates
      // that contract and must propagate as a distinct fault, never
      // laundered into a P-REFUSE outcome.
      throw new RecoveryPrefixContractError(`unparseable line at ${index} in a scan-validated prefix — implementation fault`);
    }
    if (rec.kind === "owner-act" && !isOwnerActOp(rec.op)) {
      // closed-set fold c15 (the integration milestone named by
      // audit cycles c11–c14): an owner-act whose op falls outside
      // OWNER_ACT_OPS_CLOSED_SET is malformed on its face — the
      // restart classification refuses the prefix (same P-REFUSE
      // class as a semantic violation), never skips the record: an
      // unnameable op may still carry cure effect or collide with
      // an act id.
      throw new RecoverySemanticViolationError(
        `owner-act at line ${index} (id ${showOperand(rec.id)}) carries op ${showOperand(rec.op)} outside OWNER_ACT_OPS_CLOSED_SET — the prefix is malformed (closed-set fold c15; shared total formatter fold c22 — operands here are JSON.parse output and cannot throw today, the formatter makes that local fact not needed)`,
      );
    }
    parsed.push(rec);
  });
  const facts: CureGatePrefixFacts = { acts: new Map(), gates: new Map(), gateIds: new Map(), terminals: new Map() };
  parsed.forEach((rec, index) => {
    if (rec.kind === "owner-act" && rec.op === "residual-cure") {
      facts.acts.set(rec.id as string, index);
      return;
    }
    if (rec.kind === "owner-act" && rec.op === "residual-cure-cancel") {
      const target = (rec.payload as { cureActId?: unknown })?.cureActId;
      if (typeof target !== "string") {
        throw new RecoverySemanticViolationError(`cancellation at ${index} has no cureActId — malformed terminal`);
      }
      pushTerminal(facts, target, { id: rec.id as string, index, kind: "cancel" }, "cancellation");
      return;
    }
    if (rec.kind === "residual-cure-settlement") {
      const target = rec.cureActId as string;
      if (typeof target !== "string") {
        throw new RecoverySemanticViolationError(`settlement at ${index} has no cureActId — malformed terminal`);
      }
      pushTerminal(facts, target, { id: rec.id as string, index, kind: "settlement" }, "settlement");
      return;
    }
    if (rec.kind === "repro-run") {
      // O2 (v29 R5-C21-9): IF a gated run exists its gate precedes
      // the run — an unused gate is valid history, so O2 constrains
      // only the run→gate direction.
      const gateId = rec.cureGateId;
      if (gateId !== null && gateId !== undefined) {
        const gi = facts.gateIds.get(gateId as string);
        if (gi === undefined || gi >= index) {
          throw new RecoverySemanticViolationError(`O2: gated repro-run at ${index} names gate ${JSON.stringify(gateId)} that does not precede it`);
        }
      }
      return;
    }
    if (rec.kind === "cure-gate") {
      const cureActId = rec.cureActId as string;
      if (!facts.acts.has(cureActId)) {
        throw new RecoverySemanticViolationError(`gate at ${index} names unknown act ${JSON.stringify(cureActId)}`);
      }
      if (facts.gates.has(cureActId)) {
        // one-gate-per-act (R5-C20F-4): a duplicate that slipped
        // through is CLASSIFIED here, never silently counted.
        throw new RecoverySemanticViolationError(`second cure-gate at ${index} for act ${JSON.stringify(cureActId)} — one gate per act forever`);
      }
      facts.gates.set(cureActId, { id: rec.id as string, index });
      facts.gateIds.set(rec.id as string, index);
    }
  });
  // O1 + O3 replay over every collected gate
  for (const [actId, gate] of facts.gates) {
    const actIndex = facts.acts.get(actId);
    if (actIndex === undefined || gate.index < actIndex) {
      throw new RecoverySemanticViolationError(`O1: gate ${gate.id} does not follow its act ${JSON.stringify(actId)}`);
    }
    for (const t of facts.terminals.get(actId) ?? []) {
      if (gate.index > t.index) {
        throw new RecoverySemanticViolationError(`O3 (V-g10): gate ${gate.id} at ${gate.index} was appended after its act's ${t.kind} ${t.id} at ${t.index} — the prefix is refused`);
      }
    }
  }
  return facts;
}

function pushTerminal(facts: CureGatePrefixFacts, actId: string, t: TerminalFact, label: string): void {
  if (!facts.acts.has(actId)) {
    throw new RecoverySemanticViolationError(`${label} ${t.id} at ${t.index} targets unknown act ${JSON.stringify(actId)}`);
  }
  const list = facts.terminals.get(actId) ?? [];
  // c27 fold (LOW, O(n^2)): the set-rebuild below was quadratic in
  // repeated same-kind terminals for one act (repeat-cancels are
  // tolerated facts; only the cancel+settlement MIX throws). Since a
  // mix throws, a stored list is always single-kind — comparing the
  // new kind against list[0] is the exact same predicate in O(1).
  const prior = list[0];
  if (prior !== undefined && prior.kind !== t.kind) {
    throw new RecoverySemanticViolationError(`terminal-combination: cancellation AND settlement for act ${JSON.stringify(actId)} — forbidden`);
  }
  list.push(t);
  facts.terminals.set(actId, list);
}

/** An act's FINAL classification row (E-6/E-9 are non-operative
 * explanatory entries — produced only when the caller classified a
 * pass that was refused before the demanded sync; E-10 is
 * transitional and never appears here, C28-1). */
export type CureGateRow =
  | { row: "E-1" | "E-3"; act: string; cls: "extinguished"; owed: false; gate: "none" }
  | { row: "E-2" | "E-4"; act: string; cls: "extinguished"; owed: false; gate: "inert" }
  /** V-g12(ii): NEITHER extinguished NOR owed; the disposition stands
   * on disk unestablished; pass outcome P-SYNCFAIL. */
  | { row: "E-5"; act: string; cls: "neither"; owed: false }
  /** V-g12b pending: pass refused before the demanded establishing
   * sync — non-operative, classifies nothing (E-6). */
  | { row: "E-6"; act: string; cls: "unclassified" }
  /** (d)(i) cleared — establishment provenance is outcome-equivalent
   * (own append / own-demanding sync / another act's demanding sync,
   * V-g13). */
  | { row: "E-7"; act: string; cls: "cleared"; owed: false }
  /** V-g3/V-g6: a present unsynced gate of a live act under a FAILED
   * establishing sync — neither cleared nor trusted for dispatch. */
  | { row: "E-8"; act: string; cls: "under-barrier"; owed: false }
  /** non-operative (E-9): pass refused before the sync ran. */
  | { row: "E-9"; act: string; cls: "unclassified" }
  /** own gate-append FAILED (definite: act UNSETTLED, gate OWED next
   * process; indeterminate: bytes may stand, resolved by the next
   * restart's (c), V-g5/V-g9). */
  | { row: "E-11"; act: string; cls: "owed-next-process"; owed: true }
  /** pass aborted on ANOTHER act's failure before this act's append
   * was attempted — remains OWED (C1-2; V-g9's first gate). */
  | { row: "E-12"; act: string; cls: "owed-unattempted"; owed: true };

/** Classify ONE `residual-cure` act per the matrix (terminal-first,
 * (c1b)/(d) — extinguishment outranks gate presence; the gate
 * branches follow for an otherwise-live act). `origin` reports each
 * record's originating-fsync provenance; `passSync` the pass's single
 * establishing fsync outcome; `append` this act's (a)-loop result
 * (gate-absent acts). */
export function classifyCureGateAct(
  facts: CureGatePrefixFacts, act: string,
  origin: (recordId: string) => OriginFsyncOutcome,
  passSync: EstablishingSyncOutcome,
  append: OwedAppendOutcome,
): CureGateRow {
  const terminals = facts.terminals.get(act) ?? [];
  const gate = facts.gates.get(act);
  if (terminals.length > 0) {
    // (d) terminal-first: established via ANY known-successful
    // terminal, else via the pass's own establishing sync (E-3/E-4),
    // else unestablished remainder (E-5 / E-6).
    const establishedByOrigin = terminals.some((t) => origin(t.id) === "known-successful");
    const terminalOutcome: "established" | "sync-succeeded" | "sync-failed" | "no-result" =
      establishedByOrigin ? "established"
        : passSync === "succeeded" ? "sync-succeeded"
          : passSync === "failed" ? "sync-failed" : "no-result";
    if (terminalOutcome === "established") {
      return gate
        ? { row: "E-2", act, cls: "extinguished", owed: false, gate: "inert" } // V-g10(i): inert history, demands NO sync (C18-1)
        : { row: "E-1", act, cls: "extinguished", owed: false, gate: "none" };
    }
    if (terminalOutcome === "sync-succeeded") {
      return gate
        ? { row: "E-4", act, cls: "extinguished", owed: false, gate: "inert" }
        : { row: "E-3", act, cls: "extinguished", owed: false, gate: "none" };
    }
    if (terminalOutcome === "sync-failed") {
      return { row: "E-5", act, cls: "neither", owed: false }; // V-g12(ii)
    }
    return { row: "E-6", act, cls: "unclassified" }; // V-g12b pending (explanatory)
  }
  // otherwise-live act: the gate branches
  if (gate !== undefined) {
    if (origin(gate.id) === "known-successful" || passSync === "succeeded") {
      return { row: "E-7", act, cls: "cleared", owed: false }; // (d)(i), V-g13 provenances equivalent
    }
    if (passSync === "failed") {
      return { row: "E-8", act, cls: "under-barrier", owed: false }; // V-g3/V-g6
    }
    return { row: "E-9", act, cls: "unclassified" }; // explanatory
  }
  // gate absent: the (a)-loop outcome decides E-7 / E-11 / E-12
  if (append === "succeeded") return { row: "E-7", act, cls: "cleared", owed: false };
  if (append === "failed") return { row: "E-11", act, cls: "owed-next-process", owed: true };
  return { row: "E-12", act, cls: "owed-unattempted", owed: true };
}

/** Whether the prefix DEMANDS the pass's establishing fsync (§0:
 * demanded by every act in TERMINAL=UNKNOWN or GATE=present-unsynced
 * OF AN OTHERWISE-LIVE ACT — an INERT gate demands nothing, C18-1;
 * an absent gate demands nothing — owed-ness is not an fsync
 * demand). Drivers that skip a demanded sync under-classify. */
export function establishingSyncDemanded(
  facts: CureGatePrefixFacts, origin: (recordId: string) => OriginFsyncOutcome,
): boolean {
  for (const [act, gate] of facts.gates) {
    const terminals = facts.terminals.get(act) ?? [];
    if (terminals.length > 0) {
      // established terminal ⇒ inert gate demands nothing (E-2);
      // UNKNOWN terminal ⇒ the TERMINAL demands the sync (v33 C4-1).
      if (!terminals.some((t) => origin(t.id) === "known-successful")) return true;
      continue;
    }
    if (origin(gate.id) !== "known-successful") return true; // E-8's demand
  }
  for (const [act, ts] of facts.terminals) {
    void act;
    if (!ts.some((t) => origin(t.id) === "known-successful")) return true;
  }
  return false;
}

export type CureGatePassOutcome =
  /** (c0) validation fault or (c1a) violation: file untouched /
   * prefix refused, NO sync, nothing cleared, established, appended. */
  | { outcome: "P-REFUSE"; reason: string }
  /** the demanded establishing fsync failed: nothing depending on it
   * classifies; independently established rows are KEPT (§0/P-
   * SYNCFAIL — the fail-stop governs process progression, not the
   * erasure of established state). */
  | { outcome: "P-SYNCFAIL"; rows: CureGateRow[] }
  /** an owed-gate append failed (definite or indeterminate): no
   * further appends of any kind this pass (V-g9/C1-2). */
  | { outcome: "P-APPENDFAIL"; rows: CureGateRow[] }
  /** the only normal completion: every act classified, no owed gate
   * remains. */
  | { outcome: "P-COMPLETE"; rows: CureGateRow[] };

export interface CureGatePassInput {
  /** the VALIDATED (c0) and (if needed) REPAIRED prefix — the
   * classifier's contract boundary; unparseable lines mean the caller
   * mis-spoke (P-REFUSE defensive throw). */
  lines: readonly string[];
  /** per-record originating-fsync provenance (the driver's knowledge;
   * `unknown` across the crash window) */
  origin: (recordId: string) => OriginFsyncOutcome;
  /** the pass's single establishing fsync outcome (C6-1/V-g13) */
  passSync: EstablishingSyncOutcome;
  /** the (a)-loop's per-act owed-append outcome (absent-gate acts) */
  appendOutcome: (cureActId: string) => OwedAppendOutcome;
}

/** The full (c1-M) pass classification: scan + (c1a) replay, one row
 * per `residual-cure` act in line order, then the derived pass-level
 * outcome with the matrix precedence — P-REFUSE precedes everything
 * (never consult the matrix for a refused prefix), P-SYNCFAIL precedes
 * P-APPENDFAIL (the single establishing fsync resolves BEFORE the (a)
 * loop, §0), rows keep their attachment (classifications never detach
 * within a pass). */
export function cureGateRecoveryPass(input: CureGatePassInput): CureGatePassOutcome {
  let facts: CureGatePrefixFacts;
  try {
    facts = scanCureGatePrefix(input.lines);
  } catch (e) {
    if (e instanceof RecoverySemanticViolationError) return { outcome: "P-REFUSE", reason: e.message };
    throw e;
  }
  const rows: CureGateRow[] = [];
  // audit c4-F2 (matrix §0, normative): the establishing fsync is
  // issued ONLY when the prefix demands it, and an issued one always
  // reports — validate passSync against the demand BEFORE any row is
  // built, in BOTH directions:
  // (a) demanded + "none": the caller skipped the demanded (c1b)
  //     sync — caller-contract fault, never a laundered P-REFUSE
  //     (audit c3-F2: this UPFRONT check supersedes the post-row
  //     E-6/E-9 scan; E-6/E-9 are explanatory rows of a directly
  //     classified act, never the pass's way to report the fault).
  // (b) undemanded + "succeeded"/"failed": §0 issues NO sync when
  //     nothing is demanded — a reported outcome for a sync that
  //     cannot have run is the same mis-spoke pass shape; the old
  //     classifier inferred failure solely from E-5/E-8 rows and
  //     ACCEPTED an impossible "failed" as normal completion
  //     (P-COMPLETE with all-established rows).
  // audit c5-F1: the origin callback answers a FACT about history
  // (which fsync durably recorded a record) — answers MUST be stable
  // across the pass. An unstable callback lets a driver game the
  // pass: "unknown" at demand-validation (accepting the failed
  // sync) then "known-successful" at row-building (E-7 instead of
  // E-5/E-8) launders the failed demanded sync into P-COMPLETE.
  // Verify stability over every record the pass consults (gates and
  // terminals — the only rows origin is asked about), then use a
  // MEMOIZED view so demand-validation and row-building see one
  // snapshot by construction.
  const originCache = new Map<string, OriginFsyncOutcome>();
  const originOf = (recordId: string): OriginFsyncOutcome => {
    const hit = originCache.get(recordId);
    if (hit !== undefined) return hit;
    const v = input.origin(recordId);
    originCache.set(recordId, v);
    return v;
  };
  for (const [actId, gate] of facts.gates) {
    void actId;
    const first = input.origin(gate.id);
    const second = input.origin(gate.id);
    if (first !== second) {
      throw new RecoveryPrefixContractError(`unstable provenance answer for gate ${JSON.stringify(gate.id)}: "${first}" then "${second}" — originating-fsync provenance is a fact about history; an inconsistent callback cannot be classified (it games demand-validation against row-building, matrix §0)`);
    }
    originCache.set(gate.id, first);
  }
  for (const list of facts.terminals.values()) {
    for (const t of list) {
      const first = input.origin(t.id);
      const second = input.origin(t.id);
      if (first !== second) {
        throw new RecoveryPrefixContractError(`unstable provenance answer for ${t.kind} ${JSON.stringify(t.id)}: "${first}" then "${second}" — originating-fsync provenance is a fact about history; an inconsistent callback cannot be classified (it games demand-validation against row-building, matrix §0)`);
      }
      originCache.set(t.id, first);
    }
  }
  const demanded = establishingSyncDemanded(facts, originOf);
  if (demanded && input.passSync === "none") {
    throw new RecoveryPrefixContractError("demanded establishing sync missing: the prefix demands the establishing fsync (an UNKNOWN terminal or a present unsynced gate of an otherwise-live act) yet the pass reports passSync \"none\" — the caller skipped the demanded (c1b) sync; this is a caller-contract fault, never a laundered P-REFUSE (matrix §0/C17-5)");
  }
  if (!demanded && input.passSync !== "none") {
    throw new RecoveryPrefixContractError(`undemanded establishing sync reported: passSync "${input.passSync}" but the prefix demands NO establishing fsync (every terminal established, every present gate of a live act established, absent gates demand nothing) — §0 issues no sync in this shape, so its outcome cannot exist; never a P-COMPLETE classification of an impossible report (matrix §0)`);
  }
  // S7-F6 (V-g9 fail-stop, normative): the (a)-loop attempts owed
  // gate appends in log order and STOPS at the first failure — NO
  // append of any kind is attempted after one (audit c2-F1: even a
  // second FAILURE is an impossible attempt, not just a success).
  // A driver claiming any attempted outcome after a failure either
  // mis-attributes outcomes or appended behind a definite/
  // indeterminate failure (matrix P-APPENDFAIL) — a contract
  // violation, thrown, never a classified pass.
  let afterAppendFailure = false;
  for (const act of facts.acts.keys()) {
    const append = input.appendOutcome(act);
    if (afterAppendFailure && append !== "not-attempted") {
      throw new RecoveryPrefixContractError(`V-g9 fail-stop violated: act ${JSON.stringify(act)}'s append reported "${append}" after an earlier act's append failure — the (a)-loop must halt at the first failure, every later act stays unattempted (matrix P-APPENDFAIL)`);
    }
    // audit c3-F1 (a)-loop scoping: the loop appends owed gates ONLY
    // for a surviving act with NO gate (V-g8(c2)) and none after the
    // establishing sync failed (§0/P-SYNCFAIL: no record whose
    // durability depends on it is "owed-appended", C10-1). A driver
    // reporting an ATTEMPTED outcome for a gated/terminated act (the
    // gate is already in the prefix — appending another is the
    // double-append the protocol forbids) or after a failed
    // establishing sync mis-spokes the pass shape; the row builders
    // would silently swallow the claim (gate branch / terminal branch
    // ignore `append`), laundering an impossible append into
    // P-COMPLETE or P-SYNCFAIL. Contract fault, thrown.
    if (append !== "not-attempted") {
      if ((facts.terminals.get(act)?.length ?? 0) > 0 || facts.gates.has(act)) {
        throw new RecoveryPrefixContractError(`(a)-loop scoping violated: act ${JSON.stringify(act)}'s append reported "${append}" but the act has ${facts.gates.has(act) ? "a gate already in the prefix" : "an established-prefix terminal record"} — the owed-gate append applies only to a surviving gate-absent act`);
      }
      if (input.passSync === "failed") {
        throw new RecoveryPrefixContractError(`(a)-loop after failed establishing sync: act ${JSON.stringify(act)}'s append reported "${append}" but the pass's establishing fsync failed — the (c1b) fail-stop precedes the (a) loop; no append is attempted this pass (matrix P-SYNCFAIL, C10-1)`);
      }
    }
    if (append === "failed") afterAppendFailure = true;
    else if (
      append === "not-attempted" && !afterAppendFailure && input.passSync !== "failed" &&
      facts.gates.get(act) === undefined && (facts.terminals.get(act)?.length ?? 0) === 0
    ) {
      // audit c4-F1 (matrix E-12, C1-2): the (a)-loop attempts owed
      // gates in LOG order, so an unattempted gate-absent surviving
      // act is legal ONLY because the loop had already halted — an
      // EARLIER act's append failure (V-g9) or the failed
      // establishing sync (§0, before the loop). A LATER act's
      // failure cannot explain skipping this one: the driver either
      // mis-attributed outcomes or reordered attempts — E-12 here
      // would launder the skipped owed append into a "normal"
      // P-APPENDFAIL. Contract fault, thrown (the old post-row
      // "E-12 with no failure" scan only caught the all-skipped
      // pass).
      throw new RecoveryPrefixContractError(`(a)-loop skipped owed act ${JSON.stringify(act)}: it is gate-absent and surviving, yet its append was never attempted while NO earlier act failed and the establishing sync did not fail — E-12 requires the pass to have halted BEFORE this act's attempt; a later act's failure cannot justify skipping an earlier one (matrix E-12, C1-2)`);
    }
    rows.push(classifyCureGateAct(facts, act, originOf, input.passSync, append));
  }
  // audit c3-F2 (matrix C17-5, normative): E-6/E-9 name combinations
  // the axes leave with NO operative row — they arise ONLY when the
  // prefix DEMANDS the establishing sync (unknown terminal or present
  // unsynced live-gate) yet the pass reports passSync "none". The
  // UPFRONT demand check above makes this UNREACHABLE (same facts,
  // same origin function); kept belt-and-suspenders so a future edit
  // to either check cannot re-admit an explanatory row into a
  // returned pass.
  if (rows.some((r) => r.row === "E-6" || r.row === "E-9")) {
    throw new RecoveryPrefixContractError("demanded establishing sync missing: a row (E-6/E-9) names a combination whose sync the prefix demands while the pass reports passSync \"none\" — the caller skipped the demanded (c1b) sync; this is a caller-contract fault, never a laundered P-REFUSE (matrix C17-5)");
  }
  if (rows.some((r) => r.row === "E-5" || r.row === "E-8")) {
    return { outcome: "P-SYNCFAIL", rows };
  }
  if (rows.some((r) => r.row === "E-11")) {
    return { outcome: "P-APPENDFAIL", rows };
  }
  if (rows.some((r) => r.row === "E-12")) {
    // E-12 names a pass ABORTED on another act's failure — with no
    // failure row the driver skipped an owed append it owed to
    // attempt: contract violation, not an outcome.
    throw new RecoveryPrefixContractError("E-12 row with no failure in the pass — the (a) loop must attempt every owed gate (C1-2 scoping)");
  }
  return { outcome: "P-COMPLETE", rows };
}
