/** Narrow, pure step-6 checks. None establishes a verdict, append authority,
 * record identity, or a serialized re-adjudication operation. */
import { createHash } from "node:crypto";
import { DRAFT_CAP_BYTES, prefixBinding, parseDraft, mixedIntakeDiagnostic, vocabValidate, type PrefixRecord } from "./intake.js";
import { BYTES_SOURCE_CLOSED_SET, checkClassOfRefusalCode, isBytesProvenanceValid, isOutcomeDependencyValid, isOutcomePinnedCombinationValid, isPinnedVerdictValid, isSha256Hex, type AuditFilingIntakeRefusal, type FilingIntegrityDispositionRecord, type FilingReadjudicationOutcome, type FilingRefusalCode, type OwnerFilingIntegrityFault } from "./records.js";

/** NDR-d/i: compare a claimed binding with the supplied predecessor lines,
 * not with a reserialization of parsed objects. The caller must establish
 * that these are the actual complete durable prefix and select the right
 * prefix by identity; this function cannot establish either fact. */
export function matchesPrefixBinding(
  lines: readonly string[], endId: unknown, digest: unknown,
): boolean {
  if (!Array.isArray(lines) || typeof endId !== "string" || !isSha256Hex(digest as string)) return false;
  for (const line of lines) {
    if (typeof line !== "string" || line.includes("\n") || line.endsWith("\r") ||
        Buffer.from(line, "utf8").toString("utf8") !== line) return false;
    try {
      const record: unknown = JSON.parse(line);
      if (record === null || typeof record !== "object" || Array.isArray(record) ||
          typeof (record as { id?: unknown }).id !== "string" ||
          !(record as { id: string }).id) return false;
    } catch { return false; }
  }
  const actual = prefixBinding(lines);
  return actual.intakePrefixEndId === endId && actual.intakePrefixSha256 === digest;
}

/** NDR-e/f: verify embedded wire text losslessly encodes to <=16 KiB and
 * hashes to the confirmed act digest. A match proves byte binding only;
 * it does not re-derive a draft or MIXED diagnostic. */
export function verifiedEmbeddedDraft(text: unknown, draftSha256: unknown): boolean {
  if (typeof text !== "string" || !isSha256Hex(draftSha256 as string)) return false;
  const bytes = Buffer.from(text, "utf8");
  return bytes.length <= DRAFT_CAP_BYTES && bytes.toString("utf8") === text &&
    createHash("sha256").update(bytes).digest("hex") === draftSha256;
}

/** NDR-e: the content-addressed label follows ONLY from verified bytes.
 * This deliberately does not infer 'none' from an asserted absence, or
 * manufacture the reserved fresh-spool label. */
export function embeddedBytesSource(text: unknown, draftSha256: unknown): "content-addressed" | null {
  return verifiedEmbeddedDraft(text, draftSha256) ? "content-addressed" : null;
}

/** Derive NDR-e provenance from a refusal's durable byte evidence alone.
 * Null means malformed or unsupported evidence, not a validated diagnostic.
 * Callers must separately validate the act/refusal identity, prefix binding,
 * and re-derive the diagnostic before treating a refusal as valid. */
export function refusalBytesSource(
  refusal: Pick<AuditFilingIntakeRefusal, "diagnosticCode" | "checkClass" | "adjudicatedDraftBytes" | "spoolObserved" | "observedSha256">,
  draftSha256: unknown,
): "content-addressed" | "none" | null {
  if (refusal == null || !isSha256Hex(draftSha256 as string)) return null;
  const checkClass = checkClassOfRefusalCode(refusal.diagnosticCode);
  if (checkClass === null || checkClass !== refusal.checkClass) return null;
  if (checkClass === "mixed" || checkClass === "draft-derivative") {
    return embeddedBytesSource(refusal.adjudicatedDraftBytes, draftSha256);
  }
  if (checkClass !== "filesystem-observation" || refusal.adjudicatedDraftBytes !== null) return null;
  if (refusal.spoolObserved === "absent" && refusal.observedSha256 === null) return "none";
  if (refusal.spoolObserved === "mismatch" && isSha256Hex(refusal.observedSha256 as string) &&
      refusal.observedSha256 !== draftSha256) return "none";
  return null;
}

/** The withdrawal-group core shared by the closed-group check and the
 * recovery scan: validates every line's shape and id uniqueness, locates W,
 * checks its kind, `withdrawn` outcome, and intake-refusal fault chain, and
 * enforces its P(W) binding to the lines strictly preceding W — never W's
 * own digest (NDR-i). Establishes nothing about candidates or outcomes. */
function withdrawalGroupCore(
  lines: readonly string[], withdrawalId: string,
): { records: Record<string, unknown>[]; ids: string[]; w: FilingIntegrityDispositionRecord; wi: number; actId: string } | null {
  if (!Array.isArray(lines) || !withdrawalId ||
      lines.some((line) => typeof line !== "string")) return null;
  // Validate every original line before trusting ids or reconstructing a binding.
  const binding = prefixBinding(lines);
  if (!matchesPrefixBinding(lines, binding.intakePrefixEndId, binding.intakePrefixSha256)) return null;
  const records: Record<string, unknown>[] = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  const ids: string[] = records.map((r) => String(r.id ?? ""));
  if (new Set(ids).size !== ids.length) return null;
  const wi = ids.indexOf(withdrawalId);
  if (wi < 0) return null;
  const w = records[wi] as unknown as FilingIntegrityDispositionRecord;
  if (w.kind !== "filing-integrity-disposition" || w.outcome !== "withdrawn" ||
      typeof w.faultId !== "string" || typeof w.refusalRecordId !== "string") return null;
  const fi = ids.indexOf(w.faultId);
  const priorRefusalIndex = ids.indexOf(w.refusalRecordId);
  if (fi < 0 || fi >= wi || priorRefusalIndex < 0 || priorRefusalIndex >= fi) return null;
  const fault = records[fi] as unknown as OwnerFilingIntegrityFault;
  const priorRefusal = records[priorRefusalIndex] as unknown as AuditFilingIntakeRefusal;
  if (fault.kind !== "owner-filing-integrity-fault" || fault.failingCheck !== "intake-refusal" ||
      fault.refusalRecordId !== w.refusalRecordId || !Array.isArray(fault.evidenceRefs) ||
      !fault.evidenceRefs.includes(w.refusalRecordId) || typeof fault.actId !== "string" || !fault.actId ||
      priorRefusal.kind !== "audit-filing-intake-refusal" || priorRefusal.refusedActId !== fault.actId) return null;
  // NDR-i: W's binding is the prefix IMMEDIATELY PRECEDING W — P(W).
  if (!matchesPrefixBinding(lines.slice(0, wi), w.readjudicationPrefixEndId, w.readjudicationPrefixSha256)) return null;
  return { records, ids, w, wi, actId: fault.actId };
}

/** NDR-k (R5-C11-3) same-act candidate predicate: an `audit-finding` whose
 * originating act is the fault's act, or an `audit-filing-intake-refusal`
 * of the fault's act. Position-scrutiny only — full candidate RE-VALIDATION
 * (each refusal's binding class and digest-constitutive embedded bytes,
 * each finding's byte authority, the per-kind pinned re-derivations of
 * R5-C14-3 kinds (a)-(d)) is never decidable from lines alone and remains
 * the caller's duty. */
function isSameActCandidate(r: Record<string, unknown>, actId: string): boolean {
  return (r.kind === "audit-finding" && r.ownerActRef === actId) ||
    (r.kind === "audit-filing-intake-refusal" && r.refusedActId === actId);
}

/** CLOSED-group NDR-i/k serialized-unit context (applies ONLY when the
 * outcome has landed): validates the withdrawal-group core (see
 * `withdrawalGroupCore`), the ONE outcome record (1:1 identity) for
 * `outcomeId` positioned after W with its outcome-level wire guards
 * (dependency nullability, pinned-code nullability, byte-provenance
 * nullability, closed `bytesSource` set with the RESERVED `fresh-spool`
 * label rejected), and — per NDR-k (R5-C11-3) UNION CARDINALITY — the
 * candidate-effect enumeration over the open interval (W, O): any
 * `audit-finding` with `ownerActRef == actId` or any
 * `audit-filing-intake-refusal` with `refusedActId == actId`. A
 * conforming CLOSED group holds EXACTLY ONE such candidate; zero or two-
 * or-more (any combination) is malformed here (this check NEVER picks a
 * winner). Candidates appended AFTER the outcome are outside the critical
 * section and are NOT group members (ordinary intake governs them). The
 * OUTCOME-ABSENT recovery case (W durable, outcome absent) is NOT handled
 * here — it is `readjudicationRecoveryScan`, the group-fault path included.
 * Returns the parsed records, the candidate indexes, and the fault's act
 * id. Establishes nothing about which candidate or effect leg is CORRECT:
 * callers check the named effect's own kind/position binding and every
 * re-derivation. Null means the CLOSED group context is malformed. */
function readjudicationGroupContext(
  lines: readonly string[], withdrawalId: string, outcomeId: string,
): { records: Record<string, unknown>[]; ids: string[]; w: FilingIntegrityDispositionRecord; o: FilingReadjudicationOutcome; wi: number; oi: number; actId: string; candidateIndexes: number[] } | null {
  if (!outcomeId) return null;
  const core = withdrawalGroupCore(lines, withdrawalId);
  if (core === null) return null;
  const { records, ids, w, wi, actId } = core;
  const oi = ids.indexOf(outcomeId);
  if (oi <= wi) return null;
  if (records.filter((record) => record.kind === "audit-filing-readjudication-outcome" &&
      record.withdrawalDispositionId === withdrawalId).length !== 1) return null;
  const o = records[oi] as unknown as FilingReadjudicationOutcome;
  if (o.kind !== "audit-filing-readjudication-outcome" ||
      o.withdrawalDispositionId !== withdrawalId) return null;
  // Outcome-level wire guards (NDR-e R5-C12-2 / R5-C13-3, v16 R5-C10-6,
  // v18 R5-C12-4): the shared context rejects structurally malformed
  // outcomes on BOTH legs. The RESERVED `fresh-spool` label has no
  // current domain and is never derivable from durable records, so no
  // conforming group outcome ever carries it — reject it closed-set-
  // membership-and-beyond.
  if (!BYTES_SOURCE_CLOSED_SET.includes(o.bytesSource) || o.bytesSource === "fresh-spool" ||
      !isOutcomeDependencyValid(o) || !isPinnedVerdictValid(o) || !isBytesProvenanceValid(o) ||
      !isOutcomePinnedCombinationValid(o)) return null;
  // NDR-k (R5-C11-3) UNION CARDINALITY over the CLOSED group's critical
  // section (W, O): exactly one same-act candidate effect (a finding or a
  // refusal of the fault's act, any combination counted). Zero or multiple
  // candidates are malformed HERE; the group-fault path is the caller's
  // duty, never a winner pick.
  const candidateIndexes: number[] = [];
  records.forEach((r, i) => { if (i > wi && i < oi && isSameActCandidate(r, actId)) candidateIndexes.push(i); });
  if (candidateIndexes.length !== 1) return null;
  return { records, ids, w, o, wi, oi, actId, candidateIndexes };
}

/** Discriminated outcome of the NDR-k recovery scan (see
 * `readjudicationRecoveryScan`). */
export type ReadjudicationRecoveryScan =
  | { status: "malformed-w" }
  | { status: "closed"; outcomeId: string; outcomeIndex: number }
  | { status: "no-candidate" }
  | { status: "candidate-needs-validation"; index: number; record: Record<string, unknown> }
  | { status: "group-fault" };

/** NDR-k (R5-C11-3) RECOVERY enumeration for the outcome-absent case: W
 * durable, outcome absent. Validates the withdrawal-group core (W
 * well-formed and bound to P(W)), then — if ANY outcome record for this
 * withdrawal exists at all — reports `closed` (the recovery scan does not
 * apply; the closed-group checks govern, and the caller verifies the
 * outcome's position/wire guards). Otherwise it enumerates ALL same-act
 * candidates over (W, end] (the UNION of both kinds: any `audit-finding`
 * with originating act A; any refusal of A) and returns by cardinality:
 * `no-candidate` ⇒ recovery RE-RUNS the adjudication over P(W) with the
 * append-legality gate; `candidate-needs-validation` ⇒ EXACTLY ONE
 * same-act candidate was counted but this scan has NOT validated it —
 * recovery runs the candidate-kind re-validation duty (R5-C14-3 kinds
 * (a)-(d): each refusal's binding class and digest-constitutive embedded
 * bytes vs the act's `draftSha256`, each finding's `findingRef`-artifact
 * byte authority R5-C15-2, and the R5-C13-4 pinned re-derivation over
 * P(W)) and routes the RESULT three ways (schema R5-C11-3
 * crash-recovery enumeration): VALID ⇒
 * record the effect WITHOUT re-adjudicating; deterministically INVALID
 * (forged/malformed candidate, re-derivation contradiction) ⇒ the
 * `readjudication-group` fault path, NEVER a recorded outcome; transient
 * evidence-read failure (missing artifact / unreadable bytes) ⇒ RETRY,
 * never a fault; `group-fault` ⇒ two-or-more candidates of ANY
 * combination — recovery NEVER picks a winner; the caller appends the
 * `owner-filing-integrity-fault` of failingCheck kind
 * `readjudication-group`. This scan counts position/kind/act candidates
 * ONLY: it does NOT re-validate any candidate, re-derive any verdict,
 * distinguish a pinned from a gate refusal binding, authorize appends, or
 * append anything — it is the ENUMERATION STEP of recovery, not the
 * recovery path. `malformed-w` means the group core itself is malformed
 * (not a cardinality state — it is ordinary history damage, not the
 * readjudication-group route). */
export function readjudicationRecoveryScan(
  lines: readonly string[], withdrawalId: string,
): ReadjudicationRecoveryScan {
  const core = withdrawalGroupCore(lines, withdrawalId);
  if (core === null) return { status: "malformed-w" };
  const { records, ids, wi, actId } = core;
  const oi = records.findIndex((record) =>
    record.kind === "audit-filing-readjudication-outcome" && record.withdrawalDispositionId === withdrawalId);
  if (oi >= 0) return { status: "closed", outcomeId: String(ids[oi] ?? ""), outcomeIndex: oi };
  const candidates: number[] = [];
  records.forEach((r, i) => { if (i > wi && isSameActCandidate(r, actId)) candidates.push(i); });
  if (candidates.length === 0) return { status: "no-candidate" };
  if (candidates.length >= 2) return { status: "group-fault" };
  const ci = candidates[0] as number;
  return { status: "candidate-needs-validation", index: ci, record: records[ci] as Record<string, unknown> };
}

/**
 * NDR-d/i binding cross-check for already re-derived pinned verdicts.
 * The caller must provide the complete validated log prefix containing W,
 * R2 and outcome in append order, and must independently re-derive the
 * pinned verdict and R2's own diagnostic. This performs the shared
 * serialized-unit checks (see `readjudicationGroupContext`: P(W) binding,
 * 1:1 outcome, outcome wire guards, NDR-k candidate cardinality) plus
 * this leg's binding: R2 sits between W and the outcome, is a refusal of
 * the fault's act, and the outcome's pinned fields match the DERIVED
 * verdict — `"pinned"` (R2 bound to P(W)) or `"gate"` (R2 bound to its
 * own append-time predecessor, pinned eligible). The outcome's
 * `bytesSource` must equal the CANONICAL label derived from R2's own
 * durable byte evidence (`refusalBytesSource` over R2's record fields and
 * the act's `draftSha256` — MIXED/draft refusals `content-addressed` with
 * digest-matching `adjudicatedDraftBytes`, byte-free drift refusals
 * `none`; malformed evidence ⇒ null ⇒ binding fails), so a MIXED refusal
 * can never close a group under the drift-only `"none"` label. The
 * `draftSha256` parameter carries an ACT-IDENTITY OBLIGATION this helper
 * cannot check: the caller MUST supply the `draftSha256` of THE FAULT'S
 * ACT A as established by the act's own durable record (resolved via the
 * fault's `actId`) and validated through the act-intake chain. Passing a
 * digest chosen to match a candidate's embedded bytes makes the
 * provenance comparison vacuous: this helper does NOT resolve the act or
 * its digest from the log — R2 is only checked for `refusedActId == A`.
 * It does NOT re-derive the verdict or diagnostic, establish durability,
 * schema-validate record fields beyond the checked envelope fields, or
 * authorize appends; the recovery group-fault path remains a caller duty.
 * Null means the group context is malformed or the binding does not match.
 */
export function checkReadjudicationRefusalBinding(
  lines: readonly string[],
  withdrawalId: string,
  refusalId: string,
  outcomeId: string,
  derivedPinned: { verdict: "eligible"; code: null } | { verdict: "refused"; code: string },
  draftSha256: unknown,
): "pinned" | "gate" | null {
  if (!refusalId || !derivedPinned) return null;
  const ctx = readjudicationGroupContext(lines, withdrawalId, outcomeId);
  if (ctx === null) return null;
  const { records, ids, o, wi } = ctx;
  const ri = ids.indexOf(refusalId);
  if (ri <= wi || ri >= ctx.oi) return null;
  const r = records[ri] as unknown as AuditFilingIntakeRefusal;
  if (r.kind !== "audit-filing-intake-refusal" || r.refusedActId !== ctx.actId) return null;
  // Canonical refusal-leg provenance (NDR-e R5-C12-2 / R5-C13-3): the
  // outcome label is DERIVED from R2's durable evidence, never trusted
  // from the wire — a "none" label on an evidence-carrying refusal is
  // malformed here.
  if (refusalBytesSource(r, draftSha256) !== o.bytesSource) return null;
  if (o.outcome !== "refused" || o.refusalRecordId !== refusalId || o.findingId !== null) return null;
  if (derivedPinned.verdict === "refused") {
    if (typeof derivedPinned.code !== "string" || !derivedPinned.code ||
        o.pinnedVerdict !== "refused" || o.pinnedVerdictCode !== derivedPinned.code ||
        r.diagnosticCode !== derivedPinned.code) return null;
    return matchesPrefixBinding(lines.slice(0, wi), r.intakePrefixEndId, r.intakePrefixSha256) ? "pinned" : null;
  }
  if (derivedPinned.verdict !== "eligible" || derivedPinned.code !== null ||
      o.pinnedVerdict !== "eligible" || o.pinnedVerdictCode !== null ||
      checkClassOfRefusalCode(r.diagnosticCode) !== "mixed" || r.checkClass !== "mixed") return null;
  return matchesPrefixBinding(lines.slice(0, ri), r.intakePrefixEndId, r.intakePrefixSha256) ? "gate" : null;
}

/**
 * NDR-i/k kind-(a): the APPLIED effect leg of a serialized readjudication
 * unit. Same group context as the refusal check (W well-formed and bound to
 * P(W), one outcome per withdrawal, outcome wire guards, NDR-k candidate
 * cardinality — the named finding is therefore the UNIQUE same-act
 * candidate in (W, O)), W → effect → outcome order; additionally requires
 * the outcome to record `outcome:"applied"` with the NDR-i/k same-act
 * binding — `findingId` names an `audit-finding` record appended after W
 * before the outcome whose originating act (`ownerActRef`) is the fault's
 * act — the mandatory pinned combination (`pinnedVerdict:"eligible"`,
 * `pinnedVerdictCode:null`: a pinned refusal cannot mint an effect), and
 * the kind-(a) canonical provenance (`bytesSource:"content-addressed"` —
 * the applied outcome's provenance IS the effect record's own digest
 * match, so `"none"` (drift-only label) is malformed on this leg;
 * `observedSha256:null` is enforced by the shared provenance guard).
 * This validates record-position and wire-field binding ONLY: the
 * finding's byte authority (findingRef artifact vs `claimDigest` vs the
 * act's `draftSha256` — R5-C15-2, filesystem artifact, not lines) and the
 * kind-(a) pinned re-derivation requiring `eligible` are the caller's
 * duty.
 */
export function checkReadjudicationAppliedBinding(
  lines: readonly string[], withdrawalId: string, findingId: string, outcomeId: string,
): boolean {
  if (!findingId) return false;
  const ctx = readjudicationGroupContext(lines, withdrawalId, outcomeId);
  if (ctx === null) return false;
  const { records, ids, o, wi } = ctx;
  const fi = ids.indexOf(findingId);
  if (fi <= wi || fi >= ctx.oi) return false;
  const f = records[fi] as Record<string, unknown> | undefined;
  if (f === undefined || f.kind !== "audit-finding" || f.ownerActRef !== ctx.actId) return false;
  return o.outcome === "applied" && o.findingId === findingId &&
    o.refusalRecordId === null && o.pinnedVerdict === "eligible" && o.pinnedVerdictCode === null &&
    o.bytesSource === "content-addressed";
}

/** Replay the shared MIXED stage over verified embedded bytes and a caller-
 * validated bound prefix. Earlier intake stages (including payload/header
 * equality) must already have succeeded. `invalid-evidence` is not an
 * adjudication verdict and must never be recorded as a refusal diagnostic. */
export function rederiveMixedStage(
  prefix: readonly PrefixRecord[], text: unknown, draftSha256: unknown,
): { status: "checked"; diagnostic: ReturnType<typeof mixedIntakeDiagnostic> } | { status: "invalid-evidence" } {
  if (!Array.isArray(prefix) || !verifiedEmbeddedDraft(text, draftSha256) || typeof text !== "string") return { status: "invalid-evidence" };
  try {
    const { header } = parseDraft(Buffer.from(text, "utf8"));
    if (vocabValidate(header).length !== 0 ||
        !(header.cureActRef === null || typeof header.cureActRef === "string") ||
        !(header.correctionOf === null || typeof header.correctionOf === "string")) return { status: "invalid-evidence" };
    return { status: "checked", diagnostic: mixedIntakeDiagnostic(prefix, header) };
  } catch {
    return { status: "invalid-evidence" };
  }
}

/** Compare only the MIXED stage at two caller-validated snapshots. This is
 * not a complete pinned verdict or an append-legality decision: the caller
 * must validate both prefixes and all earlier intake stages, and must hold
 * exclusive storage ownership through any eventual append. */
export function compareMixedStages(
  pinnedPrefix: readonly PrefixRecord[], currentPrefix: readonly PrefixRecord[],
  text: unknown, draftSha256: unknown,
): { status: "compared"; pinned: ReturnType<typeof mixedIntakeDiagnostic>; current: ReturnType<typeof mixedIntakeDiagnostic> } | { status: "invalid-evidence" } {
  const pinned = rederiveMixedStage(pinnedPrefix, text, draftSha256);
  if (pinned.status !== "checked") return { status: "invalid-evidence" };
  const current = rederiveMixedStage(currentPrefix, text, draftSha256);
  if (current.status !== "checked") return { status: "invalid-evidence" };
  return { status: "compared", pinned: pinned.diagnostic, current: current.diagnostic };
}

/** Closed decision of the APPEND-LEGALITY GATE (v17 R5-C11-2, mapping
 * closed by v18 R5-C12-3). Every member is a final gate fact, selected
 * with no wall-clock or spool input:
 *  - `"legal"` — the same MIXED-class intake-legality checks a fresh
 *    append of A's finding would pass over the THEN-CURRENT prefix
 *    together with the verified draft bytes ⇒ effect + outcome append
 *    as specified (the effect leg is `checkReadjudicationAppliedBinding`).
 *  - `"collision"` — a legality collision over the append-time prefix:
 *    the effect is NOT appended; refusal R2 carries EXACTLY this
 *    `diagnostic` (the CLOSED MAPPING of gate failures — one of the
 *    NDR-f MIXED codes, NO new diagnostic: it is the same code ordinary
 *    intake produces for the SAME verified bytes over the SAME
 *    append-time prefix, so R2's MIXED re-derivation over that prefix +
 *    its embedded bytes yields exactly this code). R2 binds its
 *    APPEND-TIME prefix under the GENERAL rule and the outcome records
 *    `outcome:"refused"` + `pinnedVerdict:"eligible"` +
 *    `pinnedVerdictCode:null` (binding leg `"gate"`).
 *  - `"pinned-refusal"` — the P(W) adjudication over the SAME pinned
 *    prefix and bytes does NOT find the effect eligible (its MIXED
 *    stage yields `diagnostic`): the gate is UNREACHED (it only
 *    applies "once the P(W) adjudication finds the effect eligible").
 *    The landing is the PINNED refusal leg (R2 bound to P(W), outcome
 *    `pinnedVerdict:"refused"` + `pinnedVerdictCode == diagnostic`) —
 *    this member is how a recovery RE-RUN (crash rule: same
 *    adjudication over the SAME pinned prefix) surfaces a pinned
 *    refusal deterministically; an `applied` claim contradicted by P(W)
 *    is the forged-candidate group-fault path.
 *  - `"invalid-evidence"` — the draft bytes fail verification/parse;
 *    NOT an adjudication verdict, never a refusal diagnostic. */
export type AppendLegalityGate =
  | { status: "legal" }
  | { status: "collision"; diagnostic: FilingRefusalCode }
  | { status: "pinned-refusal"; diagnostic: FilingRefusalCode }
  | { status: "invalid-evidence" };

/** Evaluate the APPEND-LEGALITY GATE (v17 R5-C11-2 + v18 R5-C12-3):
 * first re-derive the pinned MIXED verdict over P(W) + the digest-
 * verified bytes (the eligibility precondition — the frozen verdict
 * must be re-checkable, determinism clause (3)); then evaluate the
 * SAME MIXED-class legality stage over the THEN-CURRENT prefix + the
 * SAME verified bytes. The current-prefix diagnostic IS the closed
 * mapping: `mixedIntakeDiagnostic` is the single authority ordinary
 * intake applies, so the selected code re-derives to itself over the
 * append-time prefix (R5-C12-3's stated failure mode — a mandated
 * code that fails its own MIXED re-derivation — is unrepresentable
 * here). The spec's FIXED PRIORITY (1 ambiguity, 2 bad-target,
 * 3 severity-decrease, 4 route-mismatch) and the stage's internal
 * order AGREE on every prefix ordinary intake could have produced: a
 * STANDING sibling correction only lands over a target the intake
 * found in the correctable closed-rejected-refuted state, so (1) and
 * (2) cannot co-occur on non-forged history. On FORGED history both
 * candidate failures could co-occur: this gate does NOT detect or
 * reject the forgery — it returns `mixedIntakeDiagnostic`'s answer
 * over the given prefix (per the mandate above, only that answer
 * survives the required re-derivation, so it governs BY
 * CONSTRUCTION). Validating prefix authenticity is the caller's
 * mandatory duty (below): a caller that skips validation lands a
 * refusal derived from suspect history, and no later check undoes it.
 * `cure-unknown-act` fires only on the pinned leg WHEN the current
 * prefix is a genuine append-only extension of the pinned prefix
 * (owner-acts are append-only: a cure act resolving in P(W)
 * resolves in every true extension) — the helper takes arbitrary
 * arrays and verifies no extension relation, so establishing the
 * extension is likewise a caller duty.
 * DUTIES THIS HELPER DOES NOT TAKE: it does not validate the two
 * prefix arrays nor the extension relation between them (caller,
 * mandatory — see above), does not hold or require the S5 registry
 * claim (the caller evaluates the gate INSIDE the same claim
 * ownership section per NDR-i — exclusive ownership through
 * prefix-read → gate → append is what makes "THEN-CURRENT" mean
 * something), does not authorize or perform any append, and does not
 * build the landed records (see `gateRefusalFields` for R2's
 * digest-constitutive field set). */
export function evaluateAppendLegality(
  pinnedPrefix: readonly PrefixRecord[], currentPrefix: readonly PrefixRecord[],
  text: unknown, draftSha256: unknown,
): AppendLegalityGate {
  const pinned = rederiveMixedStage(pinnedPrefix, text, draftSha256);
  if (pinned.status !== "checked") return { status: "invalid-evidence" };
  if (pinned.diagnostic !== null) return { status: "pinned-refusal", diagnostic: pinned.diagnostic };
  const current = rederiveMixedStage(currentPrefix, text, draftSha256);
  if (current.status !== "checked") return { status: "invalid-evidence" };
  return current.diagnostic === null
    ? { status: "legal" }
    : { status: "collision", diagnostic: current.diagnostic };
}

/** The digest-constitutive field set of the gate refusal R2 (v17
 * R5-C11-2): defined ONLY for a `"collision"` decision — R2 carries
 * the selected diagnostic, `checkClass:"mixed"`, the EXACT bytes the
 * gate consumed (so R2 is independently validatable without the
 * spool), and the binding pair of its APPEND-TIME predecessor (the
 * then-current prefix at append time — NOT P(W): its derivation
 * consumed that prefix; the R5-C10-2 P(W) exception covers only
 * refusals whose verdict consumed P(W)). The bytes are RE-VERIFIED
 * against `draftSha256` here (defense-in-depth): a text that does not
 * digest to the act's `draftSha256` yields null, never an embedding
 * that R2's MIXED validation would later reject. The envelope fields
 * (id/ts/episodeId/schema) and `refusedActId` are the caller's
 * append-time stamping duties; this returns no `refusedActId` — it
 * cannot resolve the act. Returns null for a non-collision decision
 * or unverified bytes; null is NOT a fourth gate status. */
export function gateRefusalFields(
  gate: AppendLegalityGate, text: unknown, draftSha256: unknown,
  appendTimeLines: readonly string[],
): { diagnosticCode: FilingRefusalCode; checkClass: "mixed"; adjudicatedDraftBytes: string; intakePrefixEndId: string; intakePrefixSha256: string } | null {
  if (gate.status !== "collision") return null;
  if (!verifiedEmbeddedDraft(text, draftSha256) || typeof text !== "string") return null;
  if (!Array.isArray(appendTimeLines) || appendTimeLines.some((line) => typeof line !== "string")) return null;
  const binding = prefixBinding(appendTimeLines);
  return {
    diagnosticCode: gate.diagnostic,
    checkClass: "mixed",
    adjudicatedDraftBytes: text,
    intakePrefixEndId: binding.intakePrefixEndId,
    intakePrefixSha256: binding.intakePrefixSha256,
  };
}

/* ============ R5-C11-4 landing-shape outcome builders ============== */

/** The ENVELOPE-LESS field set of an
 * `audit-filing-readjudication-outcome`: exactly the fields the three
 * landing shapes DERIVE (envelope fields — schema/id/ts/episodeId —
 * and the `kind` discriminator are the caller's append-time
 * stamping duties, never derived content). */
export type ReadjudicationOutcomeFields = Omit<
  FilingReadjudicationOutcome,
  "kind" | "schema" | "id" | "ts" | "episodeId" | "taskId"
>;

/** Every builder run through ALL FOUR outcome wire guards (dependency
 * nullability, byte provenance, pinned-code nullability, outcome×
 * pinned combination): a builder that would emit a record the CLOSED
 * group check rejects is a builder bug, caught HERE at construction —
 * the guards run on the built value, so a future field-plan change
 * cannot silently emit a malformed outcome. */
function guardedOutcomeFields(fields: ReadjudicationOutcomeFields): ReadjudicationOutcomeFields | null {
  return isOutcomeDependencyValid(fields) && isBytesProvenanceValid(fields) &&
    isPinnedVerdictValid(fields) && isOutcomePinnedCombinationValid(fields)
    ? fields
    : null;
}

/** Landing shape (1) `applied` (v16 R5-C10-6 / v18 R5-C12-4 clause
 * (3)): the gate returned `"legal"` and the minted finding landed.
 * The applied outcome's provenance IS the effect's own digest match
 * (NDR-e kind-(a) canonical label): `bytesSource:"content-addressed"`,
 * `observedSha256:null`; `findingId` names the minted finding,
 * `refusalRecordId:null`; the pinned combination is mandatory
 * `eligible`/null — a pinned refusal cannot mint an effect. Returns
 * null only on an empty id (the guards above run too; no other input
 * can make this shape malformed). */
export function appliedOutcomeFields(withdrawalDispositionId: string, findingId: string): ReadjudicationOutcomeFields | null {
  if (!withdrawalDispositionId || !findingId) return null;
  return guardedOutcomeFields({
    withdrawalDispositionId,
    outcome: "applied",
    findingId,
    refusalRecordId: null,
    bytesSource: "content-addressed",
    observedSha256: null,
    pinnedVerdict: "eligible",
    pinnedVerdictCode: null,
  });
}

/** Landing shape (2) `refused` — PINNED leg (v18 R5-C12-4 clause (1),
 * v19 R5-C13-5): R2's verdict consumed P(W), so R2 binds P(W) and
 * the outcome records `pinnedVerdict:"refused"` with
 * `pinnedVerdictCode == R2.diagnosticCode`. The `bytesSource` is
 * DERIVED from R2's own durable byte evidence via
 * `refusalBytesSource` (MIXED/draft refusals with digest-matching
 * embedded bytes ⇒ `content-addressed`; byte-free drift refusals ⇒
 * `none`) — the label is never taken from the wire and never
 * mandated. A pinned refusal whose R2 evidence does not derive a
 * label (malformed R2, digest mismatch, class/code disagreement)
 * yields null: the group must never close under a vacuous
 * provenance. `draftSha256` carries the SAME act-identity obligation
 * as `checkReadjudicationRefusalBinding` (the caller supplies ACT A's
 * digest from A's durable record). */
export function pinnedRefusalOutcomeFields(
  withdrawalDispositionId: string, refusalId: string,
  refusal: Pick<AuditFilingIntakeRefusal, "diagnosticCode" | "checkClass" | "adjudicatedDraftBytes" | "spoolObserved" | "observedSha256">,
  draftSha256: unknown,
): ReadjudicationOutcomeFields | null {
  if (!withdrawalDispositionId || !refusalId) return null;
  const bytesSource = refusalBytesSource(refusal, draftSha256);
  if (bytesSource === null) return null;
  const code = refusal.diagnosticCode;
  if (typeof code !== "string" || !code) return null;
  return guardedOutcomeFields({
    withdrawalDispositionId,
    outcome: "refused",
    findingId: null,
    refusalRecordId: refusalId,
    bytesSource,
    observedSha256: null,
    pinnedVerdict: "refused",
    pinnedVerdictCode: code,
  });
}

/** Landing shape (3) `refused` — APPEND-LEGALITY-GATE leg (v17
 * R5-C11-2 / v18 R5-C12-4 clause (2)): the pinned verdict was
 * `eligible`, the gate collided, and R2 (built from
 * `gateRefusalFields`) bound its APPEND-TIME prefix under the GENERAL
 * rule. The outcome records `outcome:"refused"` naming R2 with
 * `pinnedVerdict:"eligible"` + `pinnedVerdictCode:null` — exactly the
 * pair that distinguishes a gate refusal from a pinned refusal, a
 * plain `outcome:"refused"` cannot. Provenance is CONSTRUCTIVELY
 * `content-addressed`: a gate refusal is always a MIXED refusal
 * embedding the bytes the gate consumed (no drift class reaches the
 * gate — drift fails the pinned adjudication before eligibility).
 * `refusalId`/`withdrawalDispositionId` must be non-empty; the four
 * wire guards run on the built value. This validates the SHAPE only
 * — R2's own binding, its embedded-bytes digest, and the group
 * close remain `checkReadjudicationRefusalBinding` (leg `"gate"`)
 * and the caller's duties. */
export function gateRefusalOutcomeFields(
  withdrawalDispositionId: string, refusalId: string,
): ReadjudicationOutcomeFields | null {
  if (!withdrawalDispositionId || !refusalId) return null;
  return guardedOutcomeFields({
    withdrawalDispositionId,
    outcome: "refused",
    findingId: null,
    refusalRecordId: refusalId,
    bytesSource: "content-addressed",
    observedSha256: null,
    pinnedVerdict: "eligible",
    pinnedVerdictCode: null,
  });
}
