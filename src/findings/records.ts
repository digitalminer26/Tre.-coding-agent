import { createHash } from "node:crypto";

/**
 * G1 step 1 — TypeScript wire types for the audit-finding contracts
 * (docs/11-orchestrator-schema.md §14.10.1 / §14.10.2 / §14.10.3 /
 * §14.12.4 / §14.12.4b; register §14.10.0 NDR-a…v).
 *
 * WIRES ONLY: the JSONL record shapes the S5 log carries, the closed
 * vocabularies (§14.10.1: an unknown value makes the record invalid —
 * the receiver refuses the line and surfaces it, never silently drops
 * it — NDR-t(1)), the owner-act op payload schemas (§14.10.3 closed
 * per-op payloads), the NDR-q canonical condition list + registration
 * interface (exported BEFORE its consumers, per
 * g1-implementation-mapping.md step 1 / row q), and the `faultsIfc`
 * seam (MINOR-1: `fold.ts` consumes faults through this interface;
 * `faults.ts` lands step 5 with the real impl behind it).
 *
 * Record kinds (G1 wire kinds; per-kind defining sites in the
 * RECORD_KIND_CLOSED_SET PROVENANCE block — docs/11 has no single
 * closed enumeration; the §14.12.4b inventory covers only the
 * boundary-protocol kinds): `audit-finding`,
 * `audit-finding-update`, `owner-act`, `audit-filing-intake-refusal`,
 * `owner-filing-integrity-fault`, `filing-integrity-disposition`,
 * `audit-filing-readjudication-outcome` (NDR-i serialized unit, §14.10.3),
 * `repro-run` (§14.12.4: NDR-s three-value `result`,
 * `reproDigest`/`executedArtifactDigest`/`runner`/`runEvidenceRef` +
 * `cureGateId` v28 R5-C20-2), `cure-gate` (§14.10.3 v28 R5-C20-2,
 * shape + nonce rule only — append/recovery/binding clauses are
 * §14.10.3's text, the ordering-witness predicate is NDR-u para (3)),
 * `residual-cure-settlement` (NDR-u phase 2, deterministic id
 * `cure-settlement-<cureActId>` + `ancestryWitness` closed shape
 * consumed — never recomputed — by replay), `finding-hold` /
 * `finding-hold-lift` (§14.12.4 owner records, NDR-q hold row —
 * WIRE DEPENDENCIES per g1-implementation-mapping row q: the shapes
 * + intake vocab ship in step 1 so the row's closer ref resolves;
 * sign-off-counting semantics + the lift CLOSER transition land
 * with G3), plus the `audit-filing-readjudication-outcome`-adjacent
 * re-adjudication vocabulary (NDR-i/e).
 *
 * NDR grep discipline (mapping "each site carries a `// NDR-x`
 * comment"): every register id NDR-a … NDR-v appears at least once
 * in this file at the wire obligation it governs — ids whose PREDICATE
 * homes in a later module (NDR-b/c/g/j/n/r land in
 * `disposition.ts`/`intake.ts`/`faults.ts`/`adjudicate.ts`/`fold.ts`)
 * are carried as a `per NDR-x` reference at their wire operand.
 *
 * NO behavior, NO mutation, NO policy decisions live here:
 *  - emission authority (§14.10.3) is expressed by naming each kind's
 *    producer + the kind table; the append API owns the gate;
 *  - intake validation lives in `intake.ts` (step 2); this module only
 *    makes the shapes + vocabularies expressible;
 *  - lifecycle transitions / edge fold live in `fold.ts` /
 *    `disposition.ts`.
 *
 * Envelope (all records, §14.10.1): `{schema:"tre-supervisor/1", id,
 * ts, episodeId, taskId?}` — `id` is supervisor-minted at intake:
 * fresh conforming ULID, collision-refused (R7). `ts` is advisory;
 * S5 append order is the truth. Filing identity and re-delivery
 * semantics over identical bytes are owned by NDR-r (redelivery
 * idempotence vs a new filing attempt vs same-act divergent bytes).
 */

/* ================= envelope & primitives ================= */

/** The one envelope schema string (§14.10.1). */
export const ENVELOPE_SCHEMA = "tre-supervisor/1" as const;
export type EnvelopeSchema = typeof ENVELOPE_SCHEMA;

// Conforming ULID (§14.10.1 R7 "fresh conforming ULID"): 26-char
// Crockford base32 over the 128-bit space — the FIRST character is
// restricted to 0–7 (G2 round-5 cycle-2 fold, terra G2-3: any first
// char above `7` exceeds 2^128−1, which no conforming ULID can).
const ULID_RE = /^[0-7][0123456789ABCDEFGHJKMNPQRSTVWXYZ]{25}$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;

/** True iff `v` is a conforming 26-char Crockford-base32 ULID. */
export function isUlid(v: string): boolean {
  return typeof v === "string" && ULID_RE.test(v);
}

/** True iff `v` is 64-char lowercase sha256 hex. */
export function isSha256Hex(v: string): boolean {
  return typeof v === "string" && SHA256_HEX_RE.test(v);
}

/** True iff `v` is a `sha256:<hex>` digest string (§14.10.1 examples). */
export function isDigest(v: string): boolean {
  return typeof v === "string" && DIGEST_RE.test(v);
}

/** True iff `v` is a 64-char lowercase-hex value (cure-gate nonce /
 * artifact digest wire shape, §14.10.3 v28 R5-C20-2). */
export function isHex64(v: string): boolean {
  return typeof v === "string" && SHA256_HEX_RE.test(v);
}

/** Common envelope members carried by every record (§14.10.1). */
export interface Envelope {
  schema: EnvelopeSchema;
  /** supervisor-minted fresh conforming ULID (R7); caller-supplied ids
   * are test-only */
  id: string;
  /** advisory epoch ms; append order is the truth */
  ts: number;
  episodeId: string;
  /** optional (§14.10.1): a finding may name a contract, not a task */
  taskId?: string | null;
}

/* ================= §14.10.1 audit-finding — vocabularies ============ */

/**
 * `route` — THE routing field (R1-B): `code-fix` re-enters the
 * implementation loop, `human-review` goes to the owner ledger.
 * G2 gates intake, never re-routes.
 */
export const ROUTE_CLOSED_SET = Object.freeze(["code-fix", "human-review"] as const);
export type Route = (typeof ROUTE_CLOSED_SET)[number];

/** `surface` — artifact domain (R1-B). */
export const SURFACE_CLOSED_SET = Object.freeze(["code", "test", "doc", "spec"] as const);
export type Surface = (typeof SURFACE_CLOSED_SET)[number];

/** Intake rule (§14.10.1): `surface:"spec"` with `route:"code-fix"` is
 * invalid; everything else may pair freely. */
export function isRouteSurfaceValid(route: Route, surface: Surface): boolean {
  return !(route === "code-fix" && surface === "spec");
}

/** `severity` — the repo's blocker/major/minor audit vocabulary. */
export const SEVERITY_CLOSED_SET = Object.freeze(["blocker", "major", "minor"] as const);
export type Severity = (typeof SEVERITY_CLOSED_SET)[number];

/** `verdictBasis` (§14.10.1). */
export const VERDICT_BASIS_CLOSED_SET = Object.freeze([
  "repro",
  "evidence-only",
  "opinion",
] as const);
export type VerdictBasis = (typeof VERDICT_BASIS_CLOSED_SET)[number];

/** `origin` (v5 R2-2). Entry mode is derived, not a value of origin —
 * see `entryModeOf`. */
export const ORIGIN_CLOSED_SET = Object.freeze(["auditor", "owner"] as const);
export type Origin = (typeof ORIGIN_CLOSED_SET)[number];

/** `repro.kind` wire enum (v15 R5-C9-6: `command` is OUTSIDE the wire
 * enum). */
export const REPRO_KIND_CLOSED_SET = Object.freeze([
  "probe",
  "fixture",
  "session-log",
  "none",
] as const);
export type ReproKind = (typeof REPRO_KIND_CLOSED_SET)[number];

/** `repro` object (§14.10.1). Required (`kind` ≠ "none") for every
 * NON-MINOR finding for EVERY producer — the canonical NDR-b
 * acceptance-evidence rule (docs/11:1732–1740) refuses a `kind:"none"`
 * filing of a non-minor finding regardless of route; §14.10.1's
 * narrower "required when `route:"code-fix"` AND severity ≠ minor"
 * (docs/11:2579) states the intake floor subsumed by it — an
 * unfalsifiable blocker/major is refused at intake
 * (`finding-intake-invalid`). A minor `kind:"none"` finding is not
 * itself refused at filing; it reaches `accepted-fix` ONLY via the
 * owner minor exception (G3 round-5 cycle-3 fold, terra G3-2: the
 * exception restricts the accepted-fix route, not filing generally). */
export interface Repro {
  kind: ReproKind;
  command: string;
  preFixObserved: string;
  postFixExpected: string;
}

/** `affectedNorm` (R6): an OBJECT or null (null = pure-code finding).
 * A finding binds AT MOST ONE norm. */
export interface AffectedNorm {
  doc: string;
  /** free-text locant */
  anchor: string;
  /** digest of the anchored text at reference time; **optional until
   * G2 rules** whether digests are mandatory (§14.10 R6 — the field
   * may be OMITTED; reserved now while amendment is free). When
   * present it is the digest (or null — the R6 round-1 shape spells
   * the field `sha256|null`; omission carries the same "no digest
   * yet" meaning). */
  sha256?: string | null;
}

/* ================= §14.11 G2 norm state — wire shapes ==================== */

/** Norm lifecycle states (closed, §14.11.1). Initial state is
 * `drafted`; there is no `ratified -> drafted` edge. */
export const NORM_STATES = Object.freeze([
  "drafted",
  "ratified",
  "rejected",
  "superseded",
] as const);
export type NormState = (typeof NORM_STATES)[number];

export function isNormState(v: unknown): v is NormState {
  return typeof v === "string" && (NORM_STATES as readonly string[]).includes(v);
}

/** `norm-created` record (§14.11.2): the ONLY place doc/anchor live,
 * so resolution and replay never depend on norms.json. Initial
 * revision is 1 (positive integer, incremented on every transition,
 * §14.11.1); the first transition therefore carries
 * expectedRevision 1. `supersedes` is REQUIRED non-null for a
 * successor norm (the predecessor normId it supersedes). */
export interface NormCreatedRecord extends Envelope {
  kind: "norm-created";
  normId: string;
  doc: string;
  anchor: string;
  supersedes: string | null;
}

/** `norm-transition` record (§14.11.2): from-state recorded (O-G2-2),
 * CAS on expectedRevision, digest + content-addressed snapshot ref
 * REQUIRED for ratified (O-G2-1/O-G2-4), authority REQUIRED for
 * ratified/rejected, supersedes REQUIRED non-null for superseded. */
export interface NormTransitionRecord extends Envelope {
  kind: "norm-transition";
  /** Atomic-group framing (§14.11.2) when this transition is a group
   *  member (successor ratification pair). Validated by the transport
   *  predicate; the norm fold ignores framing semantics. */
  group?: GroupFraming;
  normId: string;
  from: NormState;
  to: NormState;
  expectedRevision: number;
  dispositionBy: "owner" | "orchestrator";
  authority: string | null;
  sha256: string | null;
  anchorTextRef: string | null;
  supersedes: string | null;
}

/** `norm-transition` OWNER-ACT payload (§14.10.3 closed per-op
 * payload; exactly reconstructible from the §14.11.2 transition
 * record — v9 c7-B1). */
export interface NormTransitionPayload {
  normId: string;
  from: NormState;
  to: NormState;
  expectedRevision: number;
  sha256: string | null;
  anchorTextRef: string | null;
  supersedes: string | null;
}

/* ================= §14.11.2 group-plan wire shape ==================== */

/** Atomic-group framing carried by grouped lines (§14.11.2 v8-v9: the
 * ONE normative identifier is `group.groupId`; a legacy top-level
 * `atomicGroupId` field outside `group{}` is malformed framing).
 * memberCount ∈ [2, 64]; memberIndex ∈ [0, memberCount). */
export interface GroupFraming {
  groupId: string;
  memberIndex: number;
  memberCount: number;
}

/** `group-plan` record (§14.11.2 v11-v15): appended BEFORE the group
 * write, consumption-bound to the authorizing owner act. memberLines[]
 * hold each member's EXACT canonical line bytes verbatim (decoded
 * strings incl. the terminating newline); memberLineSha256[] are the
 * integrity digests over the decoded UTF-8 bytes. Serialized under
 * tre-canonical-json/1 like every record; plan ≤ 1 MiB. */
export interface GroupPlanRecord extends Envelope {
  kind: "group-plan";
  groupId: string;
  plannedAtTs: number;
  memberLines: string[];
  memberLineSha256: string[];
  ownerActRef: string;
}

/* ================= §14.12.4 submission receipt (G3-0) ==================== */

/** `submission-receipt` record (§14.12.4 rec 1b): supervisor-authored,
 * appended BEFORE any acknowledgement (log-then-act). Discriminated:
 *  - framed: source-assigned submissionId present (dedup applies);
 *  - transport: NO submissionId (never framed), transportError carries
 *    the refusal on the receipt itself; no dedup, no derived filing.
 * sourceBytesRef is the content-addressed blob of the EXACT received
 * bytes (`submissions/<sha256>.json`); capturedBytes/fullBytesDigest
 * record the bounded capture vs the full-stream digest (read errors
 * may leave the full digest unavailable — recorded as null). */
export interface SubmissionReceiptRecord extends Envelope {
  kind: "submission-receipt";
  assignmentId: string;
  submissionId: string | null;
  sourceBytesRef: string;
  transportError: "oversize" | "non-utf8" | "read-error" | null;
  capturedBytes: number;
  fullBytesDigest: string | null;
}

/* ================= §14.12 G3 boundary kinds (increment G3-1) ==================== */

/** Round kind (§14.12.1 tiers): null = code round (floor 2),
 * "prose-contract" = contract-text round (tier 3). ABSENCE of the
 * field on a manifest is the separate LEGACY state (barrier). */
export type RoundKind = "prose-contract" | null;

/** `auditor-manifest` record (§14.12.4 rec 1): supervisor-minted
 * assignmentIds (never model strings), closed marking the complete
 * set committed. targetDigest binds the exact audited bytes;
 * roundKind is DERIVED at open (G3-4 protocol) — replay never
 * re-derives. Legacy manifests omit roundKind entirely. */
export interface AuditorManifestRecord extends Envelope {
  kind: "auditor-manifest";
  cycle: number;
  targetDigest: string;
  targetPath: string;
  roundKind?: RoundKind;
  assignments: { assignmentId: string; model: string; endpoint: string; sessionIdRef: string }[];
  closed: boolean;
}

/** `auditor-round-completion` (§14.12.4 rec 2): one terminal completion
 * per (assignmentId, attempt); state is the ONLY predicate field. */
export interface AuditorRoundCompletionRecord extends Envelope {
  kind: "auditor-round-completion";
  cycle: number;
  manifestId: string;
  assignmentId: string;
  attempt: number;
  state: "completed" | "incomplete";
  targetDigest: string;
  submissionAccounting: { receiptIds: string[]; filed: string[]; refused: string[] };
}

/** `auditor-round-retry` (§14.12.4 rec 3): explicit, inside the same
 * cycle, one per assignment ever — valid only after attempt 1 reached
 * a terminal incomplete. */
export interface AuditorRoundRetryRecord extends Envelope {
  kind: "auditor-round-retry";
  cycle: number;
  manifestId: string;
  assignmentId: string;
}

/** `cycle-boundary` (§14.12.4): the commit point. Carries the claimed
 * cache counters (recovery recomputes by recurrence), admission
 * evidence, partition binding, boot/monotonic samples, finalization
 * tail (measured under one boot identity or null = unknown). */
export interface CycleBoundaryRecord extends Envelope {
  kind: "cycle-boundary";
  cycle: number;
  policyRevision: number;
  policyDigest: string;
  streakAfter: number;
  confirmingUsed: number;
  admissionEvidenceIds: string[];
  partitionSnapshotId: string;
  bootIdAtBoundary: string;
  bootIdAtClosed: string;
  monoMsAtBoundary: number;
  finalizationTailMs: number | null;
  foldSummary?: { foldSummaryVersion: number; warnings: { warning: string; streamKey: string; markerIdentities: string[] }[] };
}

/** `convergence-verdict` (§14.12.4): derived projection over the
 * boundary prefix — NEVER an input to recovery decisions (S3 rule);
 * the boundary line itself is the freeze. */
export interface ConvergenceVerdictRecord extends Envelope {
  kind: "convergence-verdict";
  cycle: number;
  boundaryId: string;
  streakAfter: number;
  confirmingUsed: number;
  verdict: "continue" | "converged" | "needs-owner" | "budget-exhausted";
  implementerFamily: string;
  roundFamilies: string[];
  completionRecordIds: string[];
  openBlockers: string[];
  partitionDigest: string;
  inputsDigest: string;
}

/** `fence-engaged` (§14.12.4b): durable proof the fence engaged for a
 * cycle — crash between engage and boundary re-derives the fence. */
export interface FenceEngagedRecord extends Envelope {
  kind: "fence-engaged";
  cycle: number;
  engagedTs: number;
}

/** `policy-revision` (§14.12.3/§14.12.4): owner-authorized policy
 * publication. digest = sha256 over the canonical policy bytes
 * (content-addressed policyRef, published exclusive-create BEFORE
 * this append). Revisions strictly increase. */
export interface PolicyRevisionRecord extends Envelope {
  kind: "policy-revision";
  revision: number;
  digest: string;
  policyRef: string;
  canonicalizer: string;
  authority: string;
}

/** `round-abandoned` (§14.12.4 rec 1): supervisor-only transition,
 * once per manifestId, legal ONLY while delivery was never accepted.
 * Makes the manifest TERMINATED-BAD (barrier) for every consumer. */
export interface RoundAbandonedRecord extends Envelope {
  kind: "round-abandoned";
  manifestRecordId: string;
  targetDigest: string;
  reason: "snapshot-missing-at-recovery";
  detectedAt: number;
}

/** `finalization-wait-anchor` (§14.12.2 step 5): durable stall-timer
 * origin — appended at first B observation, reused across restarts;
 * stall records cite it. Wall-clock domain (separate from the
 * monotonic tail evidence). */
export interface FinalizationWaitAnchorRecord extends Envelope {
  kind: "finalization-wait-anchor";
  conditionId: string;
  conditionKind: string;
  anchorTs: number;
  bootId: string;
}

/** `channel-open` (§14.12.4b inventory): TTY channel establishment —
 * minted once per channel; queue entries cite it by record id. */
export interface ChannelOpenRecord extends Envelope {
  kind: "channel-open";
  channelId: string;
  channelKind: "tty-cli";
  device: string;
}

/** `quiesce-stall` (§14.12.2): the durable B->O conversion record —
 * appended when a drain condition stalls past quiesceWaitMaxMs,
 * citing its finalization-wait-anchor. */
export interface QuiesceStallRecord extends Envelope {
  kind: "quiesce-stall";
  stalledCondition: string;
  classBefore: "B";
  classAfter: "O";
  waitedMs: number;
  refConditionRecordIds: string[];
}

/** `history-integrity-fault` (§14.12.3): one record per fault instance
 * (identity tuple per faultKind). Producer: the detecting supervisor
 * path; dedup by identity tuple.
 *
 * faultKind is the CLOSED §14.12.3 enum (contract v38) — every member
 * carries its pinned identity tuple + per-kind field requirements in
 * docs/11 §14.12.3: counter-divergence=(faultKind,boundaryId);
 * fenceless-boundary=(faultKind,boundaryId); disproven-authority /
 * duplicate-fence / policy-digest-mismatch / clock-domain /
 * group-plan-mismatch / channel-id-collision / spend-class-relayer /
 * queue-payload-divergence / ambiguous-log-match / fold-summary-
 * unsupported-version / duplicate-identical-row / append-conflict /
 * queue-receipt-divergence / unreleased-headroom=(faultKind[,boundaryId],
 * affectedRecordId) per kind. Digests + evidenceRefs are NEVER
 * identity members; evidenceRefs cardinality >=1 REQUIRED; identity
 * dedup is by tuple regardless of detector. The TYPE keeps
 * `faultKind: HistoryFaultKind` so an out-of-enum kind is
 * unrepresentable in-process (wire validation is the caller's gate
 * through isHistoryFaultKind). */
export const HISTORY_FAULT_KIND_CLOSED_SET = Object.freeze([
  "counter-divergence",
  "fenceless-boundary",
  "disproven-authority",
  "duplicate-fence",
  "duplicate-identical-row",
  "queue-payload-divergence",
  "ambiguous-log-match",
  "append-conflict",
  "policy-digest-mismatch",
  "group-plan-mismatch",
  "clock-domain",
  "channel-id-collision",
  "unreleased-headroom",
  "queue-receipt-divergence",
  "fold-summary-unsupported-version",
  "spend-class-relayer",
] as const);
export type HistoryFaultKind = (typeof HISTORY_FAULT_KIND_CLOSED_SET)[number];

export function isHistoryFaultKind(v: unknown): v is HistoryFaultKind {
  return typeof v === "string" && (HISTORY_FAULT_KIND_CLOSED_SET as readonly string[]).includes(v);
}

export interface HistoryIntegrityFaultRecord extends Envelope {
  kind: "history-integrity-fault";
  faultKind: HistoryFaultKind;
  affectedRecordId: string | null;
  boundaryId: string | null;
  recomputedDigest: string | null;
  reportedDigest: string | null;
  evidenceRefs: string[];
  detectionAnchorId: string;
}

/** `history-integrity-disposition` (§14.12.3 EXIT + §14.12.4b inventory;
 * owner-act op of the same name in OWNER_ACT_OPS_CLOSED_SET): the
 * record kind is the DURABLE disposition event — one per fault
 * record, produced via the §14.10.3 owner-act protocol (the act is
 * the durable authority anchor; this record is the fault-scoped
 * exit fact replay folds). decision is CLOSED; retire-duplicate-
 * channel REQUIRES voidedQueueIds non-null and explanationDigest
 * null, every other decision REQUIRES voidedQueueIds null, and
 * external-explanation REQUIRES a non-empty explanationDigest.
 * The episode flag clears only when NO undispositioned fault
 * remains; a disposition never rewrites the faulted record. */
export interface HistoryIntegrityDispositionRecord extends Envelope {
  kind: "history-integrity-disposition";
  faultId: string;
  decision: "accept-recomputed" | "external-explanation" | "retire-duplicate-channel";
  explanationDigest: string | null;
  voidedQueueIds: string[] | null;
  ownerActRef: string;
}

/* ================= §14.13 G4 cycle + call-ledger kinds (increment G4a/G4b) ==================== */

/** `cycle` record (§14.13.4): ONE kind, `phase` discriminates
 *  admit/closed. Exactly ONE admit per cycle number (§14.13.4);
 *  a second admit for the same number is invalid (mint refuses in
 *  cycle.ts). `admitted` is the admission DECISION on the admit
 *  phase; on closed it is meaningless (carried for shape stability —
 *  producers MUST write the admit's decision there too). Money is
 *  MICRO-USD integers (§14.13.3 safe-integer domain). */
export interface CycleRecord extends Envelope {
  kind: "cycle";
  cycle: number;
  phase: "admit" | "closed";
  admitted: boolean;
  reason: "within-budget" | "budget-exhausted" | "wallclock-exhausted" | "spend-unknown";
  estimateUsd: number;
  /** observed (admit phase: 0 by construction — producers write 0) */
  spentUsd: number;
  /** micro-USD unknown spend counted at close (0 when fully resolved) */
  unknownSpendUsd: number;
  /** admission-side monotonic anchor (§14.13.4a v9) */
  monoMsAtAdmit?: number;
  /** close-side monotonic sample + boot identity (§14.13.4a) */
  bootId?: string;
  monoMsAtClose?: number;
  /** charged elapsed seconds (closed phase; admit phase 0) */
  elapsedS: number;
  confirming: boolean;
}

/** `dispatch-intent` record (§14.13.4a; pre-call, session minted at
 *  intent time). Full ownership tuple (taskId, taskAttemptNumber,
 *  sessionId) is the dedup/conflict identity (cycle-13). */
export interface DispatchIntentRecord extends Envelope {
  kind: "dispatch-intent";
  cycle: number;
  dispatchId: string;
  taskId: string;
  taskAttemptNumber: number;
  sessionId: string;
  /** MODEL string of the dispatch (provenance; NOT an identity) */
  model: string;
}

/** `intent-phase` record (§14.13.4a closed schema, 12 members):
 *  one record per phase per callId; `recoveryClass` REQUIRED
 *  non-null ONLY on call-started (placement rule c8-M15), REQUIRED
 *  null elsewhere. Settlement outcomes closed:
 *  issued | no-call | proven-not-issued | superseded-attempt. */
export const CALL_SETTLEMENT_CLOSED_SET = Object.freeze([
  "issued", "no-call", "proven-not-issued", "superseded-attempt",
] as const);
export type CallSettlementOutcome = (typeof CALL_SETTLEMENT_CLOSED_SET)[number];

export const RECOVERY_CLASS_CLOSED_SET = Object.freeze(["initial", "recovery"] as const);
export type RecoveryClass = (typeof RECOVERY_CLASS_CLOSED_SET)[number];

export interface IntentPhaseRecord extends Envelope {
  kind: "intent-phase";
  cycle: number;
  dispatchId: string;
  providerAccountId: string;
  callId: string;
  /** per-call sequence within the dispatch (NOT the attempt number) */
  attemptNumber: number;
  phase: "intent-open" | "call-started" | "call-settled";
  outcome: CallSettlementOutcome | null;
  idempotencyKey: string | null;
  /** canonical request digest (byte-identity operand) */
  requestDigest: string;
  recoveryClass: RecoveryClass | null;
  evidenceRef: string;
  retryOfCallId: string | null;
}

/** `zero-call-closure` record (§14.13.4a v11): the ONLY evidence a
 *  call-free dispatch reaches measured-at-zero. Producer:
 *  supervisor dispatch lane, with NAMED evidence source. */
export interface ZeroCallClosureRecord extends Envelope {
  kind: "zero-call-closure";
  cycle: number;
  dispatchId: string;
  evidenceRef: string;
}

/** `usage-late-arrived` / `usage-recovered` fold statements
 *  (§14.13.4a; stream identity (providerAccountId, dispatchId);
 *  identity (dispatchId, providerRequestRef, providerStatementId)). */
export interface UsageStatementRecord extends Envelope {
  kind: "usage-late-arrived" | "usage-recovered";
  providerAccountId: string;
  dispatchId: string;
  providerRequestRef: string;
  providerStatementId: string;
  statementSeq: number | null;
  correctionOf: string | null;
  mode: "cumulative" | "delta";
  /** micro-USD integer amount (scaled domain) */
  amountUsdMicro: number;
}

/** `provider-inability-evidence` record (§14.13.4a v10): verbatim
 *  provider response / non-support proof captured at query time. */
export interface ProviderInabilityEvidenceRecord extends Envelope {
  kind: "provider-inability-evidence";
  dispatchId: string;
  evidenceRef: string;
  evidenceClass: string;
}

/** producer trio (v5: names whichever session produced the finding;
 * nullable for owner audits performed outside tre.). */
export interface Producer {
  endpoint: string | null;
  model: string | null;
  sessionId: string | null;
}

/** `originRef` binding (§14.12.4 c4-B2; entry-mode table v7 R4-C1-2).
 * G5 widening (§14.14.5 receipt-to-filing lineage, schema:11114–11118;
 * mapping intake-seam C7-F2): the intake member is a CLOSED
 * alternative — the 2-key DIRECT form (never carries the field) XOR
 * the 3-key DEFERRED form with `viaDeferralId` REQUIRED non-null (a
 * ULID naming the ACTIVE chain tail; `null` in the 3-key form is
 * REFUSED — an implementation admitting it fails the C7-F2 vector).
 * The supervisor-derived member is UNCHANGED (already shipped,
 * records.ts round-6; the derived human-review filing needs no
 * widening — mapping C7-F1). Runtime pins enforce the alternative at
 * both intake paths and the deferral-refusal wire check; the TYPE
 * makes the direct/deferred split representable without `undefined`
 * smuggling (`viaDeferralId?: undefined` blocks a stray key). */
export type OriginRef =
  | { origin: "intake"; receiptId: string; viaDeferralId?: undefined }
  | { origin: "intake"; receiptId: string; viaDeferralId: string }
  | { origin: "supervisor-derived"; fromRefusalId: string };

/**
 * Runtime SHAPE pin for an `originRef` value off the wire (G5
 * widening, mapping intake-seam C7-F2): the exact-key closed
 * alternative —
 *  - `{origin:"intake", receiptId}` DIRECT (exactly 2 keys; the
 *    field `viaDeferralId` present at all — even null/undefined —
 *    is refused);
 *  - `{origin:"intake", receiptId, viaDeferralId}` DEFERRED (exactly
 *    3 keys, `viaDeferralId` REQUIRED non-null ULID — null in the
 *    3-key form is REFUSED, schema:11184 "viaDeferralId MUST name
 *    the chain TAIL");
 *  - `{origin:"supervisor-derived", fromRefusalId}` (unchanged,
 *    exactly 2 keys, ULID).
 * Any other key set (incl. 4+ keys) or non-conforming value fails.
 * The VALUE binding (receiptId equals the arrival receipt;
 * viaDeferralId names the ACTIVE tail) is the caller's /
 * `validateActiveTailCitation`'s job — this is the SHAPE pin only.
 */
export function validateOriginRefShape(or: unknown): boolean {
  if (typeof or !== "object" || or === null || Array.isArray(or)) return false;
  const o = or as Record<string, unknown>;
  // m10 fix (audit cycle 1): OWN-property tests only (`Object.hasOwn`)
  // — `in` walks the PROTOTYPE CHAIN, so a `Object.create`d object
  // with inherited `{origin:"intake", receiptId}` keys AND zero own
  // keys used to pass the key-count gate. `Object.keys` is already
  // own-only, but the membership tests below were the hole.
  // C2-2 fix (audit cycle 2): key-COUNT plus own-membership of the
  // payload keys was still smuggeable — an object with an INHERITED
  // `origin` and own {receiptId, extra} has 2 own keys and passed
  // the 2-key intake arm. The discriminator must be an OWN key too,
  // and the own-key set must be EXACTLY the declared shape (no
  // extra own keys, inherited or otherwise irrelevant).
  // C3-3 fix (audit cycle 3, M3): `Object.keys` misses SYMBOL and
  // NON-ENUMERABLE own properties, and `o.origin === "intake"` can
  // be answered by a GETTER (which may also THROW). The exactness
  // claim now covers ALL own keys: any symbol key refuses, every
  // own property must be ENUMERABLE and a DATA descriptor (getters
  // refuse, never invoked), and the name set must equal the arm.
  const allKeys = Reflect.ownKeys(o);
  if (allKeys.some((k) => typeof k !== "string")) return false;
  const names = allKeys as string[];
  const descs = Object.getOwnPropertyDescriptors(o);
  for (const k of names) {
    const d = descs[k];
    if (d === undefined || !d.enumerable || !("value" in d)) return false;
  }
  const keys = names.slice().sort();
  const sameSet = (want: readonly string[]): boolean =>
    keys.length === want.length && want.every((k, i) => keys[i] === k);
  const origin = descs["origin"]?.value;
  if (origin === "intake" && Object.hasOwn(descs, "origin") && sameSet(["origin", "receiptId"])) {
    const receiptId = descs["receiptId"]?.value;
    return typeof receiptId === "string" && receiptId !== "";
  }
  if (
    origin === "intake" && Object.hasOwn(descs, "origin") &&
    sameSet(["origin", "receiptId", "viaDeferralId"])
  ) {
    const receiptId = descs["receiptId"]?.value;
    const via = descs["viaDeferralId"]?.value;
    return typeof receiptId === "string" && receiptId !== "" && typeof via === "string" && isUlid(via);
  }
  if (
    origin === "supervisor-derived" && Object.hasOwn(descs, "origin") &&
    sameSet(["fromRefusalId", "origin"])
  ) {
    const from = descs["fromRefusalId"]?.value;
    return typeof from === "string" && isUlid(from);
  }
  return false;
}

/** The three entry modes (v7 R4-C1-2 — "exactly three modes; a
 * validator refuses every other field combination"). */
export const ENTRY_MODE_CLOSED_SET = Object.freeze([
  "auditor-intake",
  "owner-act",
  "supervisor-derived",
] as const);
export type FindingEntryMode = (typeof ENTRY_MODE_CLOSED_SET)[number];

/**
 * Derive the entry mode from the nullability triple, per the §14.10.1
 * entry-mode table (the single normative statement; wire comments are
 * signposts). Returns null for any combination the table refuses.
 *
 * | mode               | origin            | originRef                          | ownerActRef |
 * |--------------------|-------------------|------------------------------------|-------------|
 * | auditor intake     | "auditor"         | {origin:"intake",…} REQUIRED       | null        |
 * | owner act          | "owner"           | null                               | REQUIRED    |
 * | supervisor-derived | "auditor"|"owner" | {origin:"supervisor-derived",…} REQ| null        |
 */
export function entryModeOf(
  f: Pick<AuditFinding, "origin" | "originRef" | "ownerActRef">,
): FindingEntryMode | null {
  if (f.originRef !== null && f.ownerActRef !== null) return null; // never both
  if (f.origin === "owner" && f.originRef === null) {
    return f.ownerActRef !== null ? "owner-act" : null; // owner-act requires the act
  }
  if (f.originRef === null) return null; // the other two modes require originRef
  if (f.ownerActRef !== null) return null;
  if (f.originRef.origin === "intake") {
    return f.origin === "auditor" ? "auditor-intake" : null;
  }
  if (f.originRef.origin === "supervisor-derived") {
    // supervisor-derived permits either origin (who OBSERVED the defect)
    return "supervisor-derived";
  }
  return null;
}

/**
 * `audit-finding` record (§14.10.1). Immutable, starts `open` —
 * carries NO disposition field; all state changes flow through
 * `audit-finding-update` (§14.10.2). Producer: supervisor at intake
 * (all three entry modes).
 */
export interface AuditFinding extends Envelope {
  kind: "audit-finding";
  /** episode-wide round that produced it (v5 R2-5) */
  cycle: number;
  origin: Origin;
  producer: Producer;
  /** the filing ACT id (NOT a finding id); non-null ONLY in owner-act
   * mode, null otherwise (entry-mode nullability, §14.12.4) */
  ownerActRef: string | null;
  /** REQUIRED {origin:"intake",receiptId} in auditor-intake mode;
   * REQUIRED {origin:"supervisor-derived",fromRefusalId} in
   * supervisor-derived mode; null in owner-act mode */
  originRef: OriginRef | null;
  /** v6 F1: REQUIRED non-null findingId ONLY for the owner re-filing
   * that corrects a WRONG refutation (targets restricted to
   * rejected-refuted closures — `correction-bad-target`); REQUIRED
   * null otherwise; may only be non-null in owner-act mode */
  correctionOf: string | null;
  route: Route;
  surface: Surface;
  severity: Severity;
  verdictBasis: VerdictBasis;
  /** bounded summary, ≤2000 chars, single line */
  claim: string;
  /** supervisor-computed at intake over the findingRef artifact bytes
   * (plain sha256 — the artifact is evidence, not policy) */
  claimDigest: string;
  /** REQUIRED: full-prose artifact in the episode dir (R5-A);
   * append-only after filing — an edit is a NEW findingRef + NEW
   * record superseding the old, legal ONLY while the old is OPEN */
  findingRef: string;
  /** G5 (§14.14.1): repo-relative paths/#anchors; [] = unscoped.
   * OPAQUE here — G1 validates `string[]` shape only (no §14.14.3
   * semantics claimed at step 1) */
  scopeRefs: string[];
  repro: Repro;
  /** ≥1 session-log or decision-log entry id required */
  evidenceRefs: string[];
  /** v27 R5-C19-3 REQUIRED PRESENT (may be null): the DURABLE lineage
   * operand for the fresh-finding-cycle cure settlement route (NDR-u
   * (3)). A finding curing a residual names the `residual-cure` ACT's
   * record id; intake checks IDENTITY only over the intake-validation
   * prefix (unknown id / non-cure act ⇒ `cure-unknown-act`);
   * confirmed + unsettled + not-cancelled is a SETTLEMENT-prefix
   * check. This is the ONLY encoding of cure lineage — prose or
   * evidenceRefs citations settle nothing (v28 R5-C20P-5). */
  cureActRef: string | null;
  affectedNorm: AffectedNorm | null;
}

/** Intake-shape check (NDR-b): `repro.kind:"none"` is refused for
 * non-minor findings for EVERY producer. The refusal predicate NDR-b
 * states carries NO route clause (docs/11:1739: "`repro.kind:\"none\"`
 * is refused for non-minor findings for every producer"), so it binds
 * across routes — this severity-only check is the ONLY implementation
 * satisfying both rule bodies: §14.10.1's narrower "required when
 * `route:\"code-fix\"` AND severity ≠ minor" (docs/11:2579) is the
 * intake floor (silence on ¬code-fix licenses nothing — a record must
 * satisfy EVERY rule, and NDR-b refuses kind:none + non-minor +
 * human-review outright). Register doctrine (OWNER DECISION D3): the
 * canonical NDR entry governs over narrower diverging prose. */
export function isFindingReproSatisfied(
  f: Pick<AuditFinding, "severity" | "repro">,
): boolean {
  return !(f.severity !== "minor" && f.repro.kind === "none");
}

/* ================= §14.10.2 audit-finding-update ==================== */

/** The five named closures (transitions). */
export const UPDATE_TO_CLOSED_SET = Object.freeze([
  "accepted-fix",
  "rejected-refuted",
  "rejected-duplicate",
  "closed-residual",
  "superseded",
] as const);
export type UpdateTo = (typeof UPDATE_TO_CLOSED_SET)[number];

/** `dispositionBy` (§14.10.2). */
export const DISPOSITION_BY_CLOSED_SET = Object.freeze(["orchestrator", "owner"] as const);
export type DispositionBy = (typeof DISPOSITION_BY_CLOSED_SET)[number];

/**
 * `audit-finding-update` record (§14.10.2). NO `from` field — current
 * state is derivable by log order. Intake refuses a transition over an
 * already-closed finding; reopening happens ONLY through the two
 * named edges (NDR-p, jointly exhaustive):
 *  (1) owner minor-exception accepted-fix over rejected-duplicate OR
 *      superseded (minor + dispositionBy "owner" + act-bound +
 *      matching reason + reproRunRef === null);
 *  (2) owner closed-residual over rejected-duplicate OR superseded
 *      for an r4 strand ((a) owner-retired-by-withdrawal or (b)
 *      validly-refuted survivor + owner-authorized member link).
 * Both FORWARD-ONLY; every other transition over any closed state is
 * invalid. Predicates enforced in `disposition.ts` (step 4).
 */
export interface AuditFindingUpdate extends Envelope {
  kind: "audit-finding-update";
  /** MUST reference an existing audit-finding id */
  findingId: string;
  to: UpdateTo;
  dispositionBy: DispositionBy;
  /** REQUIRED non-null for closed-residual (owner authority / pinned
   * policy clause); names the owning owner-act id for owner
   * dispositions */
  authority: string | null;
  /** REQUIRED non-null for accepted-fix when severity ≠ minor, and
   * ALWAYS for rejected-refuted (v11 R5-C5-3); the minor-owner
   * exception excuses the ABSENCE of a run only where the reference
   * is null (v12 R5-C6-4) — for an accepted-fix, a non-null
   * reference must pass ordinary green-run validation regardless of
   * owner reason; for a rejected-refuted, the referenced run must
   * satisfy NDR-s (`result:"not-reproduced"` against the pre-fix
   * baseline — never green/red) */
  reproRunRef: string | null;
  /** REQUIRED non-null findingId for rejected-duplicate AND superseded.
   * Supersedes-target validity (v35 cycle-10 fold, docs §14.10.2 —
   * declarative, NOT checked here: `isUpdateShapeValid` stays at the
   * shape level, non-null alone): the target MUST resolve to an
   * existing `audit-finding` record in the bound prefix at
   * disposition-append time AND appear STRICTLY BEFORE the source
   * finding's own record (self-reference refused by the same rule) —
   * else refused `supersede-bad-target` — the refused disposition
   * appends NOTHING and creates NO obligation (no-op rejection;
   * the finding's current disposition stands; v35 cycle-20 fold
   * minor-3) (a DECLARATIVE
   * disposition-side diagnostic mirroring `correction-bad-target`'s
   * shape — no TS enum or script checks it; the disposition-append
   * adjudication itself enforces it (v35 cycle-16 fold V16-5,
   * self-consistency v35 cycle-18 fold V18-3);
   * NOT a filing-refusal code — the nine-code
   * `FILING_REFUSAL_CODE_CLOSED_SET` governs owner-filing intake
   * adjudication, and no TS enum is added per the v35 cycle-4
   * closed-set precedent). Effect: every duplicate/superseded edge
   * points strictly backward in append order, so a pure
   * duplicate/superseded cycle is IMPOSSIBLE on any prefix that
   * passed intake (docs NDR-n step-4 CYCLE PROVENANCE, both kinds) */
  supersedes: string | null;
  /** bounded single line, advisory; must EQUAL the owning
   * finding-disposition act payload's reason
   * (`disposition-reason-mismatch`) */
  reason: string | null;
}

/**
 * The minor-owner-exception predicate (§14.10.1 acceptance contract,
 * completed v12 R5-C6-4; consumer rule §14.12.2; NDR-b): PARTIAL
 * predicate — true means the transition is to "accepted-fix" AND the
 * three IN-RECORD exception conditions hold (severity minor,
 * dispositionBy "owner", reproRunRef === null). It is NOT a
 * biconditional for act-bound validity: the fourth exception
 * condition (the owner act's non-empty echoed matching reason) is
 * unobservable here and checked disposition-side, so a true result
 * does not by itself establish act-bound validity. The exception
 * excuses the ABSENCE of a run, never a bad one.
 */
export function isMinorOwnerExceptionAccept(
  findingSeverity: Severity,
  update: Pick<AuditFindingUpdate, "to" | "dispositionBy" | "reproRunRef">,
): boolean {
  return (
    update.to === "accepted-fix" &&
    findingSeverity === "minor" &&
    update.dispositionBy === "owner" &&
    update.reproRunRef === null
  );
}

/**
 * Conditional-field check for an update's REQUIRED-nullability
 * (intake-shape level only; transition legality is disposition.ts):
 *  - accepted-fix (severity ≠ minor) ⇒ reproRunRef non-null
 *  - rejected-refuted ⇒ reproRunRef non-null
 *  - closed-residual ⇒ authority non-null
 *  - rejected-duplicate / superseded ⇒ supersedes non-null
 */
export function isUpdateShapeValid(
  update: AuditFindingUpdate,
  findingSeverity: Severity,
): boolean {
  switch (update.to) {
    case "accepted-fix":
      return findingSeverity === "minor" || update.reproRunRef !== null;
    case "rejected-refuted":
      return update.reproRunRef !== null;
    case "closed-residual":
      return update.authority !== null;
    case "rejected-duplicate":
    case "superseded":
      return update.supersedes !== null;
  }
}

/* ================= §14.10.3 owner-act & closed op payloads ========== */

/**
 * `owner-act` — the durable provenance anchor every privileged record
 * binds (v6 c4-M11: the record stores the FULL canonical payload, not
 * a digest alone; validation replays the act, re-digests the payload,
 * refuses on ANY mismatch of op/digest/channel). `payloadDigest` is
 * `tre-canonical-json/1` domain-separated by
 * `"tre-owner-act/1\n" + op + "\n"`.
 */
export const OWNER_ACT_OPS_CLOSED_SET = Object.freeze([
  "finding-disposition",
  "audit-filing",
  "finding-hold",
  "finding-hold-lift",
  "norm-transition",
  "policy-revision",
  "scope-escape-resolution",
  "scope-escape-waiver",
  "remote-terminal-disposition",
  "history-integrity-disposition",
  "budget-extension",
  "spend-reconciliation",
  "elapsed-reconciliation",
  "dispatch-authorization-drop",
  "evidence-invalidation",
  "deferral-loop-disposition",
  "residual-cure",
  "residual-cure-cancel",
  "filing-drift-resolution",
  "filing-integrity-disposition",
  "lineage-edge-retire",
] as const);
export type OwnerActOp = (typeof OWNER_ACT_OPS_CLOSED_SET)[number];

/**
 * Runtime op-vocabulary membership for `owner-act` records (g1s8cure
 * post-c14 fold: the closed-set consumers' enforcement point). The
 * TYPE is compile-time-only — the wire is JSON, so every consumer of
 * a validated prefix that branches on `op` MUST gate through this
 * predicate (exact match: case and whitespace variants are OUTSIDE
 * the set and refuse, never coerce). Prefix consumers:
 * `cure.ts#validateCurePrefixOpVocabulary` (the cure boundary) and
 * `recovery.ts#scanCureGatePrefix` (the restart classification).
 */
export function isOwnerActOp(v: unknown): v is OwnerActOp {
  return typeof v === "string" && (OWNER_ACT_OPS_CLOSED_SET as readonly string[]).includes(v);
}

/** Channel classification (§14.10.3 R6: a tty path that is not a
 * character device makes the act invalid ⇒ nothing was authorized —
 * the classification predicate is `ttyCharacterDevice` in
 * `intake.ts`, step 2, because it touches the filesystem). */
export type OwnerActChannel = string;

/** G1-scope op payloads (closed schemas; omitted optional fields are
 * explicit null so absence is digest-visible). Ops outside G1 carry
 * their own contracts' payloads and are not re-typed here. */
export interface AuditFilingPayload {
  /** v14 R5-C8-7: intake re-hashes the SPOOL at
   * `drafts/sha256-<draftSha256>` — the live draft path is NEVER read */
  findingDraftRef: string;
  draftSha256: string;
  claim: string;
  cycle: number;
  /** explicit-NULL closed (v10 R5-C4-1) */
  taskId: string | null;
  /** explicit-NULL closed (v28 R5-C20P-2): the CLI copies the
   * confirmed header's cureActRef before the act append; intake
   * compares payload-to-header (`owner-filing-mapping` on mismatch) */
  cureActRef: string | null;
}

export interface FindingDispositionPayload {
  findingId: string;
  fromStatus: string;
  toStatus: UpdateTo;
  basisRef: string | null;
  reproRunRef: string | null;
  /** REQUIRED non-empty for an accepted-fix on a minor with
   * reproRunRef:null (the carve-out); advisory string or null
   * otherwise. The update record's reason must EQUAL it (≤1000 chars,
   * single line). */
  reason: string | null;
}

export interface FindingHoldPayload {
  findingId: string;
}

/** PHASE 1 cure commitment: the re-checkable pair (v26 R5-C18F-1) —
 * `digest` = sha256 of the exact `preimage` bytes; the preimage is
 * canonical single-line JSON, keys in the order shown. */
export interface CureCommitment {
  digest: string;
  preimage: string;
}

export interface CurePreimageAcceptedFix {
  route: "accepted-fix";
  reproDigest: string;
  expectedFixBaseline: string;
}

export interface CurePreimageFreshFindingCycle {
  route: "fresh-finding-cycle";
  claimDigest: string;
  /** resolved AT CONFIRMATION by deterministic rule: bind the
   * survivor's machine-checkable reproDigest if one exists, else null
   * (a null commits no digest and none may be invented,
   * v27 R5-C19-3) */
  reproDigestOrNull: string | null;
}

export type CurePreimage =
  | CurePreimageAcceptedFix
  | CurePreimageFreshFindingCycle;

/** The cure routes (payload.route — the NDR-u cure route, distinct
 * from the finding's routing `route`). */
export const CURE_ROUTE_CLOSED_SET = Object.freeze([
  "accepted-fix",
  "fresh-finding-cycle",
] as const);
export type CureRoute = (typeof CURE_ROUTE_CLOSED_SET)[number];

export interface ResidualCurePayload {
  findingId: string;
  /** names the SURVIVOR's owner-accepted residual disposition (refused
   * if never owner-accepted; a second unsettled cure on the same pair
   * refused — no forked cure) */
  survivorId: string;
  route: CureRoute;
  commitment: CureCommitment;
}

export interface ResidualCureCancelPayload {
  /** REQUIRED target CONFIRMED + UNSETTLED + not already cancelled;
   * refused `cure-already-settled` / `cure-unknown-act` /
   * `cure-already-cancelled` */
  cureActId: string;
}

export interface FilingDriftResolutionPayload {
  /** names ANY permanent-refused filing act (drift OR mapping OR any
   * exhaustive-rule intake refusal, v10 R5-C4-2 / v11 R5-C5-5;
   * renamed from driftedActId — DRAFT, no migration) */
  refusedActId: string;
  /** REQUIRED (v15 R5-C9-3): the LOG RECORD ID of the LIVE refusal
   * being resolved; dedup key is (refusedActId, refusalRecordId) */
  refusalRecordId: string;
  outcome: "refiled" | "withdrawn";
  /** refiled: REQUIRED a LATER audit-filing act with
   * effectApplied === true whose filed claim EQUALS the refused act's
   * payload claim — equality is the NDR-c rule (NFC-normalized decoded
   * JSON string values, never raw bytes of serialized payloads);
   * withdrawn: null (always admissible) */
  newActId: string | null;
}

export interface FilingIntegrityDispositionPayload {
  /** names the durable owner-filing-integrity-fault record */
  faultId: string;
  outcome: "refiled" | "withdrawn";
  /** refiled binds the equal-claim (and, for finding-named fault
   * kinds, severity/route-PRESERVING — v14 R5-C8-4 / v17 R5-C11-1
   * kind dependence) APPLIED later audit-filing act;
   * act-payload / readjudication-group kinds are withdrawn-ONLY */
  newActId: string | null;
}

export interface LineageEdgeRetirePayload {
  /** the finding whose OWN `correctionOf` edge is retired (the edge
   * `edgeSource → correctionOf(edgeSource)`); admissible ONLY against
   * an edge participating in a DETECTED fold cycle. Validation ORDER,
   * every check, and the cycle provenance are canonical in docs
   * §14.10.3 (v35 cycle-32 fold m1 — this JSDoc no longer restates
   * them; drift surface closed). Refusals, first failing check
   * supplies the code: already-retired edge ⇒
   * `lineage-edge-retired`; no live cycle over the named edge ⇒
   * `lineage-edge-not-cyclic`; proof mismatch (incl. an EMPTY list) ⇒
   * `lineage-cycle-proof-mismatch`. (check 0's bad-`edgeSource`
   * refusal reuses the generic `correction-bad-target` by name — see
   * the FAMILY SCOPE NOTE on `FILING_REFUSAL_CODE_CLOSED_SET` below
   * and docs §14.10.3.) */
  edgeSource: string;
  /** Closed walk re-derivable from the log prefix (REQUIRED — replay
   * re-derives deterministically and ANY byte mismatch against the
   * derived list is refused `lineage-cycle-proof-mismatch`; the three
   * op-specific codes are declarative — JSDoc-only like the precedent
   * `cure-*` codes, not a TS enum). The DERIVATION RULE (incl. the
   * self-loop case), live-edge-only walk, existence and precedence
   * conditions are canonical in docs §14.10.3 (v35 cycle-32 fold m1
   * — no restatement here). */
  cycleProof: string[];
}

/** Map a G1-scope op name to its closed payload type (type-level
 * closed set — an op outside the map belongs to another contract). */
export interface OwnerActPayloadMap {
  "norm-transition": NormTransitionPayload;
  "finding-disposition": FindingDispositionPayload;
  "audit-filing": AuditFilingPayload;
  "finding-hold": FindingHoldPayload;
  "finding-hold-lift": FindingHoldPayload;
  "residual-cure": ResidualCurePayload;
  "residual-cure-cancel": ResidualCureCancelPayload;
  "filing-drift-resolution": FilingDriftResolutionPayload;
  "filing-integrity-disposition": FilingIntegrityDispositionPayload;
  "lineage-edge-retire": LineageEdgeRetirePayload;
}
/** Ops whose payloads G1 does not type (other contracts; the op
 * names stay in the closed enum for validation). */
export type NonG1OwnerActOp = Exclude<OwnerActOp, keyof OwnerActPayloadMap>;

export interface OwnerAct<K extends OwnerActOp = OwnerActOp>
  extends Envelope {
  kind: "owner-act";
  op: K;
  /** FULL canonical payload bytes (v11 c9-B3: payload AND digest — a
   * digest-only act is unrecoverable exactly when recovery needs it
   * most); ≤16 KiB */
  payload: K extends keyof OwnerActPayloadMap ? OwnerActPayloadMap[K] : unknown;
  /** tre-canonical-json/1 over the payload, domain-separated
   * "tre-owner-act/1\n" + op + "\n" */
  payloadDigest: string;
  /** "tty:<dev>" — WHERE the confirmation was collected; the string
   * alone is never proof — validation re-digests the bound payload */
  channel: string;
  sessionRef: string | null;
  /** Effect binding (v10 c8-B1): ids of the authorized privileged
   * record(s) — exactly one id, exactly the member ids of the
   * authorized atomic group, OR EMPTY for a state-fold op that mints
   * no record — A CLOSED SET, ENUMERATED COMPLETE: the ONLY ops
   * with an EMPTY authorized
   * effect set are `lineage-edge-retire` and `residual-cure-cancel`
   * (v35 cycle-11 fold C11-1 + cycle-12 fold C12-1 — cancel's own
   * entry has stated EMPTY-with-attestation since v27 R5-C19-5,
   * "mints nothing new"; the C11 closure was right, short one
   * member;
   * general effect rule EMPTY clause, docs/11 §14.10.3: the durable
   * act record itself is the observation-only attestation and
   * `effectApplied` is vacuously true — hence it NEVER holds
   * `effectApplied:false` and is NOT an NDR-v exception); an EMPTY
   * set on any other op is MALFORMED, refused at validation —
   * ENFORCED BY THE STEP-3 FOLD CONSUMER, NOT YET WRITTEN
   * (v35 cycle-18 fold V18-2).
   * `effectApplied` is replay-DERIVED (true
   * iff every named record exists and validates against the act's op
   * schema), with the named exceptions: filing-class terminal-by-
   * refusal (v9 R4-C3-2 / v11 R5-C5-5 exhaustive) and the two-phase
   * residual-cure act (v26 R5-C18F-2 — effectRecordIds is the
   * SINGLETON of the derived settlement id `cure-settlement-<actId>`
   * before it exists). Derivation lives in `fold.ts` (step 3 — the
   * module is a planned step-3+ consumer, not yet written). */
  effectRecordIds: string[];
}

/* ================= §14.10.3 intake refusal / fault / disposition ==== */

/**
 * Closed diagnostic codes for permanent filing refusals
 * (v11 R5-C5-5 exhaustive terminal-by-refusal rule — EVERY intake
 * refusal of an audit-filing re-deriving on replay is
 * terminal-by-refusal, cleared ONLY by filing-drift-resolution;
 * `malformed-input` is the parse-or-schema class, §14.12.4 c4-M15).
 * G2 round-5 cycle-2 fold (terra G2-1): the set now carries the two
 * documented intake diagnostics it previously omitted —
 * `finding-intake-invalid` (non-minor finding without a falsifiable
 * repro, §14.10.1 docs/11:2580-2582 — the `repro` rule) and
 * `cure-unknown-act` (header `cureActRef` failing identity resolution
 * at intake, v28 R5-C20P-2 / R5-C20P-5 intake split, docs/11:
 * 3235-3250 — the `cureActRef` header-mapping prose.
 * FAMILY SCOPE NOTE (v35 cycle-30 fold minor-1; scope narrowed to
 * owner-FILING intake per v35 cycle-31 fold minor-2 — matching the
 * §14.10.2/supersede prose): this set governs owner-FILING intake
 * adjudication. Two codes serve beyond it BY NAME ONLY, and those
 * refusals are NOT filing-intake refusals: `correction-bad-target`
 * at the `lineage-edge-retire` owner-op check 0 (§14.10.3), and
 * `supersede-bad-target` — which is OUTSIDE this nine-code set
 * entirely (§14.10.2).
 */
export const FILING_REFUSAL_CODE_CLOSED_SET = Object.freeze([
  "owner-filing-draft-drift",
  "owner-filing-mapping",
  "correction-bad-target",
  "correction-ambiguity",
  "correction-severity-decrease",
  "correction-route-mismatch",
  "finding-intake-invalid",
  "cure-unknown-act",
  "malformed-input",
] as const);
export type FilingRefusalCode =
  (typeof FILING_REFUSAL_CODE_CLOSED_SET)[number];

/** Check-class taxonomy (v15 R5-C9-2 draft-derivative consumes the
 * confirmed draft bytes and must embed them; v16 R5-C10-3 / NDR-f
 * FOURTH class MIXED — the MIXED diagnostics (four correction codes
 * + `cure-unknown-act`, NDR-f v34 D1(a)) read BOTH the bound
 * prefix AND the draft bytes, re-derived JOINTLY; prefix-only or
 * bytes-only validation is INCOMPLETE for this class). */
export const REFUSAL_CHECK_CLASS_CLOSED_SET = Object.freeze([
  "log-derivative",
  "filesystem-observation",
  "draft-derivative",
  "mixed",
] as const);
export type RefusalCheckClass =
  (typeof REFUSAL_CHECK_CLASS_CLOSED_SET)[number];

/** The MIXED class (NDR-f, v16 R5-C10-3; FIFTH member per owner
 * decision D1(a), v34 fold — `cure-unknown-act` joins: its header
 * operand `cureActRef` comes from the digest-verified draft bytes and
 * its check is identity resolution against the intake prefix (TA-1),
 * the joint prefix+bytes shape the class defines). Closed set of
 * exactly these five — no membership by any other rule. For the
 * correction codes: header operands (`correctionOf` target id,
 * proposed severity, proposed route) from the digest-verified
 * `adjudicatedDraftBytes`, the target's state/lineage from the bound
 * prefix, the code re-derives only from the combination. */
export const MIXED_CHECK_CODES: readonly FilingRefusalCode[] = Object.freeze([
  "correction-bad-target",
  "correction-ambiguity",
  "correction-severity-decrease",
  "correction-route-mismatch",
  "cure-unknown-act",
] as const);

/** True iff `code` is a MIXED-class diagnostic (NDR-f). */
export function isMixedCheckCode(code: string): code is FilingRefusalCode {
  return (MIXED_CHECK_CODES as readonly string[]).includes(code);
}

/**
 * NDR-f class rule (closed, TOTAL over the wire filing-refusal
 * diagnostics — all nine, no gaps as of the v34 D1(a) fold):
 * `mixed` ⟺ `MIXED_CHECK_CODES` (the four correction codes AND
 * `cure-unknown-act` — NDR-f closes this set at five; no membership
 * by any other rule);
 * `draft-derivative` ⟺ the mapping/schema conditions that read the
 * draft bytes (§14.10.3 (iii): header parse/enum/claim comparisons —
 * on the wire `owner-filing-mapping`, the parse-or-schema class
 * `malformed-input`, and the header/schema class
 * `finding-intake-invalid`; see the branch below); `filesystem-observation` ⟺ the drift code
 * (spool absent/mismatch evidenced by the record's own
 * `spoolObserved`/`observedSha256`). As of v16 NO filing-refusal code
 * is log-only (R5-C10-3: the LOG-DERIVATIVE class is retained for
 * record-only conditions, none of them intake refusal codes) — so
 * nothing in `FILING_REFUSAL_CODE_CLOSED_SET` classifies
 * `log-derivative`. A record carrying a `checkClass` this function
 * contradicts is self-contradictory ⇒ malformed (NDR-g).
 */
export function checkClassOfRefusalCode(
  code: string,
): RefusalCheckClass | null {
  // MIXED first (NDR-f v34 D1(a) fold): the four correction codes
  // AND `cure-unknown-act` — the latter's `cureActRef` operand comes
  // from the digest-verified draft bytes while its identity check is
  // resolution against the intake prefix (v28 R5-C20P-5 intake
  // split, TA-1): jointly prefix-AND-bytes, the MIXED shape
  // (G3 round-5 cycle-3 gap CLOSED by owner decision D1(a); was
  // returned UNCLASSIFIED awaiting this schema fold).
  if (isMixedCheckCode(code)) return "mixed";
  // §14.10.3 (iii): draft-derivative = "mapping/schema conditions
  // that read the draft bytes" — every code below adjudicates the
  // spooled bytes and MUST embed them (R5-C9-2). G2 round-5 cycle-2
  // fold (terra G2-1): `finding-intake-invalid` is a header/schema
  // failure of the spooled finding draft (severity/repro check over
  // header values, §14.10.1) — draft-derivative.
  if (
    code === "owner-filing-mapping" ||
    code === "malformed-input" ||
    code === "finding-intake-invalid"
  ) {
    return "draft-derivative";
  }
  if (code === "owner-filing-draft-drift") return "filesystem-observation";
  return null;
}

/** Totality pin (NDR-f/R5-C10-5, strict as of the v34 D1(a) fold —
 * the G3 named-gap exemption is RETIRED: every closed filing-refusal
 * code has a check class). */
export function allRefusalCodesClassified(): boolean {
  return FILING_REFUSAL_CODE_CLOSED_SET.every(
    (c) => checkClassOfRefusalCode(c) !== null,
  );
}

/** The draft-derivative CHECK FAMILY (v15 R5-C9-2: "header parse/
 * enum/claim-comparison" checks). These are DESCRIPTIONS of the
 * checks whose re-derivation consumes the draft bytes — NOT wire
 * diagnostic codes: the wire diagnostics of this class are
 * `owner-filing-mapping`, `malformed-input`, and
 * `finding-intake-invalid` (header/schema failure over the spooled
 * draft; G2 round-5 cycle-2 fold; see `checkClassOfRefusalCode`).
 * The `claim-mismatch` check's equality rule is NDR-c (NFC-normalized
 * decoded string values). Carried as a named family so
 * `adjudicate.ts` (step 6) can key its byte-consuming check list to
 * the R5-C9-2 wording; never appears in a record field. */
export const DRAFT_DERIVATIVE_CHECK_FAMILY = Object.freeze([
  "header-parse",
  "header-enum",
  "claim-mismatch",
] as const);
export type DraftDerivativeCheck =
  (typeof DRAFT_DERIVATIVE_CHECK_FAMILY)[number];

/** Filesystem-observation self-evidence (v15 R5-C8-2): a LATER spool
 * restoration NEVER converts an absence-refusal into a forgery. */
export type SpoolObserved = "absent" | "mismatch";

/**
 * `audit-filing-intake-refusal` record (supervisor-authored, §14.10.3
 * NDR-d/e): binds the exact prefix adjudicated
 * (`intakePrefixEndId` / `intakePrefixSha256`, v7 c7-B3 — replay
 * re-derives the diagnostic over the bound prefix BEFORE honoring; a
 * binding-less / non-re-deriving refusal fails closed to an
 * `intake-refusal` integrity fault). Draft-derivative refusals embed
 * `adjudicatedDraftBytes` (≤16 KiB) re-digesting to the act's
 * draftSha256.
 */
export interface AuditFilingIntakeRefusal extends Envelope {
  kind: "audit-filing-intake-refusal";
  /** the refused audit-filing act id */
  refusedActId: string;
  /** The diagnostic code (closed set above; the policy-class codes
   * journaled by intake are the NDR-t(2) lineage). Canonical name
   * `diagnosticCode` per NDR-k/§14.10.3 dot-references (docs/11:
   * 1947, 1962, 5106, 5191, 5213, 5231 — the register doctrine: canonical
   * NDR entries GOVERN over diverging text). The two divergent prose
   * sites (§14.11.4 intake protocol, §14.12.4 kind text) are RENAMED
   * to this canonical name per OWNER DECISION D3 (folded: docs/11
   * :6212/:7760 now read `diagnosticCode`; historical changelog rows
   * keep the old name — they are records). G5R-1 surfacing, round-5
   * cycle-5 terra audit; D3 fold. */
  diagnosticCode: string;
  checkClass: RefusalCheckClass;
  /** prefix binding pair (permanent refusals bind the exact prefix
   * adjudicated; the intake-refusal fault check resolves THIS record:
   * refusedActId == fault.actId) */
  intakePrefixEndId: string;
  intakePrefixSha256: string;
  /** filesystem-observation class: self-contained evidence fields */
  spoolObserved: SpoolObserved | null;
  observedSha256: string | null;
  /** draft-derivative OR MIXED class: REQUIRED the exact bytes
   * adjudicated (≤16 KiB), re-digesting to the act's draftSha256
   * (v15 R5-C9-2 / v16 R5-C10-3 NDR-f — a MIXED refusal without
   * valid embedded bytes is malformed → integrity fault, exactly as
   * for draft-derivative); null only for the other classes */
  adjudicatedDraftBytes: string | null;
}

/**
 * `owner-filing-integrity-fault` record (supervisor-authored, class
 * O): one undispositioned record per IDENTITY. Identity: DAMAGE kinds
 * `(actId, failingCheck)` for all time (v15 R5-C7-5);
 * `intake-refusal` is EVENTFUL `(actId, failingCheck,
 * refusalRecordId)` (v16 R5-C8-2).
 */
export const FAILING_CHECK_CLOSED_SET = Object.freeze([
  "effect-record",
  "findingRef-artifact",
  "act-payload",
  "readjudication-group",
  "intake-refusal",
] as const);
export type FailingCheck = (typeof FAILING_CHECK_CLOSED_SET)[number];

/** The DAMAGE kinds (refusalRecordId REQUIRED null; class-B exclusion
 * keys on record EXISTENCE for these kinds —
 * disposition-independent, v15 R5-C8-1). */
export const DAMAGE_FAILING_CHECKS: readonly FailingCheck[] = Object.freeze([
  "effect-record",
  "findingRef-artifact",
  "act-payload",
  "readjudication-group",
] as const);

/** Kinds whose `refiled` disposition outcome is INEXPRESSIBLE
 * (withdrawn-only): a corrupt payload establishes no
 * claim/severity/route (v15 R5-C8-5), a corrupted candidate group
 * establishes no result to replace (v17 R5-C11-3). */
export const WITHDRAWN_ONLY_FAILING_CHECKS: readonly FailingCheck[] = Object.freeze([
  "act-payload",
  "readjudication-group",
] as const);

export interface OwnerFilingIntegrityFault extends Envelope {
  kind: "owner-filing-integrity-fault";
  /** advisory fault time (faultTs names the observation; envelope ts
   * is the append instant) */
  faultTs: number;
  /** the faulted audit-filing act id */
  actId: string;
  failingCheck: FailingCheck;
  /** REQUIRED non-null for intake-refusal (resolves in-log to an
   * audit-filing-intake-refusal whose refusedActId == actId AND which
   * appears among evidenceRefs — any clause failed ⇒ malformed,
   * never minted); REQUIRED null for the DAMAGE kinds
   * (v15 R5-C9-4) */
  refusalRecordId: string | null;
  evidenceRefs: string[];
}

/** The v15 R5-C9-4 refusalRecordId nullability rule, isolated. */
export function isFaultRecordNullabilityValid(
  f: Pick<OwnerFilingIntegrityFault, "failingCheck" | "refusalRecordId">,
): boolean {
  return f.failingCheck === "intake-refusal"
    ? f.refusalRecordId !== null
    : f.refusalRecordId === null;
}

/**
 * Durable `filing-integrity-disposition` RECORD (the disposition the
 * owner-act authorizes; supervisor-stamped). A `withdrawn`
 * disposition of an intake-refusal fault carries the re-adjudication
 * prefix binding (v15 R5-C9-5 / v16 R5-C10-1: P(W) = predecessor id +
 * running digest at the disposition append; the record NEVER contains
 * its own digest).
 */
export interface FilingIntegrityDispositionRecord extends Envelope {
  kind: "filing-integrity-disposition";
  faultId: string;
  outcome: "refiled" | "withdrawn";
  /** the authorizing owner-act record id */
  actId: string;
  /** REQUIRED null unless the fault's failingCheck is
   * "intake-refusal" AND outcome "withdrawn"; names the refusal
   * record the re-adjudication P(W) binding is over */
  refusalRecordId: string | null;
  /** the P(W) prefix binding (predecessor id + running digest at the
   * disposition append), non-null exactly with refusalRecordId.
   * Wire field names per NDR-i / §14.10.3 (`readjudicationPrefix*`,
   * v15 R5-C9-5). */
  readjudicationPrefixEndId: string | null;
  readjudicationPrefixSha256: string | null;
}

/** nullability: refusal binding present iff intake-refusal + withdrawn */
export function isDispositionRecordRefusalBindingValid(
  d: Pick<
    FilingIntegrityDispositionRecord,
    "outcome" | "refusalRecordId" | "readjudicationPrefixEndId" | "readjudicationPrefixSha256"
  >,
  faultFailingCheck: FailingCheck,
): boolean {
  const wants = faultFailingCheck === "intake-refusal" && d.outcome === "withdrawn";
  const has =
    d.refusalRecordId !== null &&
    d.readjudicationPrefixEndId !== null &&
    d.readjudicationPrefixSha256 !== null;
  return wants === has && (has || (d.refusalRecordId === null && d.readjudicationPrefixEndId === null && d.readjudicationPrefixSha256 === null));
}

/* ================= §14.10.3 fault records (supervisor-authored) ===== */

// G1 REVIEW ROUND 5 cycle-1 fold (terra G1-6): the `FindingFault`
// interface and its asserted `FAULT_CODE_CLOSED_SET` wire enum are
// REMOVED — `finding-fault` appears nowhere in docs/11 (the schema's
// fault records are `owner-filing-integrity-fault` with the NDR-h
// five-value `failingCheck` — see `OwnerFilingIntegrityFault` above —
// plus the §14.12.3 history-integrity fault kinds), and an invented
// record kind with an invented closed vocabulary silently CHANGES the
// wire contract. There is no generic ledger "Fault" envelope kind;
// fault CODES are carried in the NDR-q canonical condition list
// (below), whose entries are seeded only from codes documented in
// §14.10/§14.12.2 — the registration interface is the extension
// seam, not a wire enum.

/* ================= §14.12.4b repro run & hold ====================== */

/**
 * `result` — the NDR-s THREE-value closed enum (§14.12.4 v25
 * R5-C18-2; the semantics are OWNED by NDR-s, §14.12.2's
 * result-semantics site is a citation): `green` = the repro executed
 * and the post-fix expectation held; `red` = executed, the defect
 * reproduced (post-fix expectation failed); `not-reproduced` =
 * executed on a tree where the defect did NOT reproduce — the
 * refutation-grade result (NDR-s: valid refutation evidence ONLY on
 * a pre-fix baseline, owner-grade). A run that did not complete
 * (crash/timeout/harness error/environment mismatch) is NO RECORD
 * and no evidence of anything (NDR-s) — there is deliberately NO
 * blocked/error value; the v28 example's stale two-value comment
 * would refuse every refutation run (v28 R5-C20F-3).
 */
export const REPRO_RESULT_CLOSED_SET = Object.freeze([
  "green",
  "red",
  "not-reproduced",
] as const);
export type ReproRunResult = (typeof REPRO_RESULT_CLOSED_SET)[number];

/** `runner` — WHO executed the run (§14.12.4; supervisor-authored
 * records only — the record's authority is the supervisor, the
 * runner field says which execution lane produced the result). */
export const REPRO_RUNNER_CLOSED_SET = Object.freeze(["trusted-gate", "supervisor"] as const);
export type ReproRunner = (typeof REPRO_RUNNER_CLOSED_SET)[number];

/** Green-set membership (NDR-s): ONLY `result === "green"` counts;
 * `red` and `not-reproduced` are both non-green (refutation evidence
 * is graded `not-reproduced`, never green). */
export function isGreenOutcome(r: ReproRunResult): boolean {
  return r === "green";
}

/**
 * `repro-run` record (§14.12.4, v5 c3 / v28 R5-C20-2/-F3): the
 * machine-checkable evidence an accepted-fix must reference
 * (14.12.2 rule 4) — with the sole NDR-b minor owner exception
 * (severity minor + owner act + echoed reason + null `reproRunRef`)
 * excusing the absence of any run (v12 R5-C6-4), supervisor-authored
 * ONLY. A run that did not complete is NO RECORD (NDR-s). Field list
 * is the canonical one:
 * the run names its DEFINITION by `findingId`; `reproDigest` must
 * equal `reproDigest(F)` of THAT finding for every run naming a
 * finding with a non-`none` repro (NDR-u para (3), v29 R5-C21-8 —
 * one operation, every site).
 */
export interface ReproRun extends Envelope {
  kind: "repro-run";
  /** the finding whose repro definition this run executed */
  findingId: string;
  /** == the finding's repro-definition digest, `reproDigest(F)`
   * (sha256 over the `tre-canonical-json/1` bytes of the finding's
   * `repro` object, NDR-u para (3)); a run whose digest does not
   * re-derive to its finding's definition is not green evidence */
  reproDigest: string;
  /** the tested tree/candidate (git sha) the run actually executed
   * against (§14.12.2 r4 artifact binding: accepted-fix requires it
   * equal the accepted candidate's sha or a proven ancestor; NDR-s
   * refutation requires it equal the PRE-FIX baseline) */
  executedArtifactDigest: string;
  runner: ReproRunner;
  result: ReproRunResult;
  /** gate log / command record; supervisor-authored only. For a run
   * dispatched under a cure-gate the gate's `nonce` MUST appear
   * verbatim in the DURABLE CONTENT NAMED BY this reference (the
   * predicate `cureGateOk`, R5-C20F-2: gate nonce substring-of the
   * durable evidence content named by runEvidenceRef — not of the
   * reference string itself) */
  runEvidenceRef: string;
  /** v28 R5-C20-2, split v28 R5-C20F-3: REQUIRED non-null iff the
   * run was DISPATCHED UNDER a cure-gate (names its `cure-gate` id;
   * APPEND-DECIDABLE at write time — the producer knows whether a
   * gate dispatch happened); null otherwise. Whether the run is cure
   * EVIDENCE is a CONSUMER judgment (NDR-u para (3) conjunct (b3) +
   * the settlement check — incl. that the gate's `cureActId` equals
   * the `cureActId` of the `residual-cure-settlement` citing this
   * run), never a producer judgment. */
  cureGateId: string | null;
}

/* G1 REVIEW ROUND 5 cycle-1 fold (terra G1-8): the former `isHeldBy`
 * helper is REMOVED — computing hold/lift lifecycle order is G3
 * behavior (g1-implementation-mapping row q: step 1 ships the hold
 * wire shapes + intake vocab only; "the sign-off-counting semantics
 * and the finding-hold-lift CLOSER transition land with G3"). A
 * wire-only module must not decide the last-act-wins rule. */

/* ================= §14.12.4 finding-hold / -lift ==================== */

/**
 * `finding-hold` / `finding-hold-lift` records (§14.12.4; the NDR-q
 * hold row — a hold keeps the finding OPEN (it is NOT a disposition),
 * a held minor counts as a sign-off holder for §14.12.2 rule 3 until
 * the owner lifts it). SUPERVISOR-STAMPED from the owner's
 * `finding-hold`/`finding-hold-lift` ACT (payload `{findingId}`):
 * `dispositionBy`/`authority` are supervisor-stamped, NOT act-bound —
 * the act binds the finding it escalates, the record carries the
 * resulting owner disposition stamp + authority (v9 c7-B1: without
 * these ops a TTY hold confirmation would be refused by the
 * closed-schema rule itself).
 *
 * G1 WIRE DEPENDENCY (g1-implementation-mapping row q, c5 MAJOR fix):
 * the shapes + intake vocab ship in step 1 so the NDR-q row's closer
 * ref resolves; the sign-off-counting semantics and the lift CLOSER
 * TRANSITION land with G3 (row marked `closer: G3`). The G1 emitter
 * is real: `fold.ts` registers the hold condition from a conforming
 * `finding-hold` record against the canonical condition list.
 */
export interface FindingHoldRecord extends Envelope {
  kind: "finding-hold";
  /** the held finding (§14.12.4) */
  findingId: string;
  /** §14.12.4 fixes the stamp: an owner escalation is NEVER
   * "orchestrator" — the closed literal is "owner" */
  dispositionBy: "owner";
  /** REQUIRED non-null — the owner authority (§14.12.4 authority
   * REQUIRED, e.g. "tty:…") */
  authority: string;
}

export interface FindingHoldLiftRecord extends Envelope {
  kind: "finding-hold-lift";
  /** the lifted finding — hold stops counting as sign-off holder */
  findingId: string;
  /** supervisor-stamped, as `finding-hold` (closed literal "owner") */
  dispositionBy: "owner";
  /** REQUIRED non-null — the owner authority */
  authority: string;
}

/* ================= §14.10.3 / §14.12.4b cure-gate & settlement ===== */

/**
 * `cure-gate` record (§14.10.3 v28 R5-C20-2; §14.12.4b inventory row
 * v28 R5-C20F-1): the pre-execution gate appended by the SUPERVISOR
 * after the `residual-cure` act's confirmation record and only ever
 * after it (normally IMMEDIATELY after as a SEPARATE append — the
 * pair is append-then-dispatch, D1=A; in the owed-completion case
 * R5-C20F-4 it is appended at recovery time, still after the act,
 * never before, never for a cancelled OR settled act —
 * R5-C20P-6 / v29 R5-C21-1). Replay-checked ordering: O1 every gate
 * follows its act; O2 IF a gated run exists its gate precedes that
 * run (an unused gate is valid history, v29 R5-C21-9, valid only
 * when it passes ALL applicable checks O1+O3+one-per-act, v33 C3-2);
 * O3 a gate for an act extinguished BEFORE it by a terminal record
 * (cancel/settlement for the same act) is refused (v33 C2-1). ONE
 * gate per cure act — a second gate for the same act is refused
 * (R5-C20F-4). The nonce is minted by the SUPERVISOR (fresh 32
 * random bytes, hex; TA-2: the runner's obligation is the honest
 * echo of it into the run evidence, never the mint), durable ONLY in
 * this record (lost gate record ⇒ runs citing it are refused,
 * R5-C20F-2). Shape + nonce/recovery rules are OWNED by §14.10.3.
 */
export interface CureGate extends Envelope {
  kind: "cure-gate";
  /** the owning `residual-cure` owner-act record id */
  cureActId: string;
  /** 32 random bytes, lowercase hex — supervisor-minted (TA-2); the
   * durable gate predicate (`cureGateOk`) is: gate nonce verbatim
   * substring of the durable evidence CONTENT NAMED BY the gated
   * run's `runEvidenceRef` (not of the reference string itself) */
  nonce: string;
}

/** The gate nonce wire shape (64 lowercase hex chars = 32 bytes). */
export function isCureGateNonce(v: string): boolean {
  return isHex64(v);
}

/**
 * `CureGateProtocolIfc` — the cure-gate protocol SEAM (G2 round-5
 * cycle-2 fold, terra G2-6; g1-implementation-mapping step-1 row /
 * step-7 seam note c3 m2, same pattern as `FaultsIfc`): step 1 ships
 * the gate/settlement/cancel RECORD TYPES plus this interface, step
 * 7 (`recovery.ts`) tests the D1=A complete-the-pair protocol
 * against FAKES of it, and step 8 (`cure.ts`) lands the real
 * protocol behind the same shape (the step-7/8 differential test
 * lands in step 8). DECLARATIONS ONLY — no policy is decided here;
 * the normative protocol body is §14.10.3 (per NDR-u, recovery
 * direction D1=A per TA-5).
 */
export interface CureGateProtocolIfc {
  /** Whether a confirmed `residual-cure` act is in the crash-window
   * state whose `cure-gate` is still OWED (act confirmed, no gate
   * yet, act not cancelled and not settled — §14.10.3 owed-
   * completion, R5-C20F-4 / R5-C20P-6 / v29 R5-C21-1). */
  owesGate(cureActId: string): boolean;
  /** D1=A complete-the-pair: append the owed gate for the act
   * (after the act, never before; refused for a cancelled or
   * settled act; one gate per act forever). */
  completePair(cureActId: string): CureGate;
}

/**
 * `ancestryWitness` — the ONE closed shape (v28 R5-C20-3, defined
 * once at §14.10.3, mirrored in the §14.12.4b inventory by reference
 * only): the settlement's durable b1 git-ancestry witness. Produced
 * by the supervisor AT settlement-append by walking the pinned gated
 * lineage ONCE (ancestor-of-connected from `expectedFixBaseline`,
 * ≠ baseline; missing/pruned/unverifiable closure FAILS CLOSED — no
 * settlement). Replay CONSUMES this field and NEVER re-walks git
 * (NDR-u para (3), §14.12.2 chain rule).
 */
export const ANCESTRY_WITNESS_RESULT_CLOSED_SET =
  Object.freeze(["ancestor-proper"] as const);
export type AncestryWitnessResult =
  (typeof ANCESTRY_WITNESS_RESULT_CLOSED_SET)[number];

export interface AncestryWitness {
  /** the gated candidate artifact the walk started from */
  executedArtifactDigest: string;
  /** the cure commitment's expected pre-fix baseline */
  expectedFixBaseline: string;
  /** closed single-value result: a failed walk produces NO
   * settlement record (fail closed), so the only value a durable
   * witness ever carries is `ancestor-proper` */
  result: AncestryWitnessResult;
}

/**
 * `residual-cure-settlement` record (§14.12.4b v25 cycle-18;
 * producer: the supervisor NEVER the owner directly — phase 2 of the
 * NDR-u two-phase protocol). `id` is the DETERMINISTIC
 * `cure-settlement-<cureActId>` (v26 R5-C18F-2): the id-collision
 * refusal IS the one-settlement-per-act guarantee. `route` is copied
 * VERBATIM from the cure act (a settlement whose route differs from
 * its act's is malformed, refused); `evidenceRef` names the green
 * `repro-run` record (accepted-fix) or the filed finding
 * (fresh-finding-cycle) passing the §14.10.3 single evidence check
 * against the act's commitment PREIMAGE (v26 R5-C18F-1).
 * `ancestryWitness` is REQUIRED non-null for `accepted-fix` and null
 * for `fresh-finding-cycle` (v28 R5-C20-3 / v29 R5-C21-6). A
 * settlement for a CANCELLED cure act is refused (the vacated
 * settlement id may never be filled, NDR-u para 4). Replayed as the
 * sole clearing evidence of the residual-inherited uncleanliness
 * forward of its append position.
 */
export interface ResidualCureSettlement extends Envelope {
  kind: "residual-cure-settlement";
  /** the owning `residual-cure` owner-act record id */
  cureActId: string;
  route: CureRoute;
  /** green repro-run record id (accepted-fix) or filed finding id
   * (fresh-finding-cycle) — the single evidence check operand */
  evidenceRef: string;
  /** REQUIRED non-null for accepted-fix, null for
   * fresh-finding-cycle (v28 R5-C20-3) */
  ancestryWitness: AncestryWitness | null;
}

/** The deterministic settlement id (v26 R5-C18F-2): pure, total —
 * minting it is not a policy decision, it is the wire identity rule
 * (`cure-settlement-<cureActId>`). */
export function cureSettlementId(cureActId: string): string {
  return `cure-settlement-${cureActId}`;
}

/** Witness nullability by route (v28 R5-C20-3), isolated. */
export function isSettlementWitnessValid(
  s: Pick<ResidualCureSettlement, "route" | "ancestryWitness">,
): boolean {
  return s.route === "accepted-fix"
    ? s.ancestryWitness !== null
    : s.ancestryWitness === null;
}

/* ============ §14.10.3 re-adjudication outcome (NDR-i/e) =========== */

/**
 * `bytesSource` — the CANONICAL byte-provenance labels (NDR-e,
 * v19 R5-C13-3: `"embedded-R1"` DELETED — physical source is
 * unobservable from durable records; the label is a content-only
 * function, one label per content state): `"content-addressed"`
 * exactly when the consumed bytes re-digest to the act's
 * `draftSha256`; `"fresh-spool"` is a RESERVED label with no current
 * domain (the validator NEVER fabricates it); `"none"` only for
 * FILESYSTEM-OBSERVATION (drift) refusals where no draft bytes exist
 * to consume.
 */
export const BYTES_SOURCE_CLOSED_SET = Object.freeze([
  "content-addressed",
  "fresh-spool",
  "none",
] as const);
export type BytesSource = (typeof BYTES_SOURCE_CLOSED_SET)[number];

/** `pinnedVerdict` — the P(W) adjudication's own verdict recorded
 * separately from the landed outcome (v18 R5-C12-4): `"eligible"` =
 * the pinned-prefix verdict found the effect appendable (the
 * legality gate then decided the landing); `"refused"` = the pinned
 * verdict itself refused (the landed refusal derives from P(W) and
 * binds P(W) per the pinned class of the NDR-d two-class exception). */
export const PINNED_VERDICT_CLOSED_SET = Object.freeze(["eligible", "refused"] as const);
export type PinnedVerdict = (typeof PINNED_VERDICT_CLOSED_SET)[number];

/**
 * `audit-filing-readjudication-outcome` record (supervisor-authored,
 * §14.10.3 v15 R5-C9-5 serialized adjudication protocol, extended v16
 * R5-C10-6 / v17 R5-C11-4 / v18 R5-C12-4 / v19 R5-C13-3 / v20
 * R5-C14-4): appended LAST in the W→effect→outcome critical section
 * (NDR-i append order). `withdrawalDispositionId` is the durable 1:1
 * identity — exactly ONE outcome per withdrawal, a second is
 * malformed, never appended. Shape guards are pure wire predicates
 * below; the deterministic re-derivation of the labels from durable
 * records (the NDR-e expansion algorithm) and the recovery duty
 * (NDR-k) live in `adjudicate.ts` / `recovery.ts`, not here.
 */
export interface FilingReadjudicationOutcome extends Envelope {
  kind: "audit-filing-readjudication-outcome";
  /** the withdrawal disposition record this outcome belongs to
   * (durable 1:1 identity) */
  withdrawalDispositionId: string;
  outcome: "applied" | "refused";
  /** outcome "applied": REQUIRED non-null — the log record id of the
   * finding the adjudication minted (resolves in-log to an
   * `audit-finding` whose originating act is the fault's act,
   * same critical section); "refused": MUST be null (v16 R5-C10-6) */
  findingId: string | null;
  /** outcome "refused": REQUIRED non-null — resolves in-log to an
   * intake-refusal of act A (`refusedActId == A`), appended in the
   * same critical section, bound per NDR-d; "applied": MUST be null */
  refusalRecordId: string | null;
  /** REQUIRED (v17 R5-C11-4 / v19 R5-C13-3 canonical labels) */
  bytesSource: BytesSource;
  /** non-null EXACTLY when `bytesSource === "fresh-spool"` (NDR-e) */
  observedSha256: string | null;
  /** REQUIRED (v18 R5-C12-4) */
  pinnedVerdict: PinnedVerdict;
  /** REQUIRED null when pinnedVerdict "eligible"; REQUIRED non-null
   * (the P(W)-derived refusal diagnostic code) when "refused". An
   * APPEND-LEGALITY-GATE refusal (NDR-j) is NOT this branch: the gate
   * outcome records `pinnedVerdict:"eligible"` + `pinnedVerdictCode:
   * null` with `outcome:"refused"` — the collision diagnostic is
   * ordinary, not pinned */
  pinnedVerdictCode: string | null;
}

/** Outcome-dependence nullability (v16 R5-C10-6): applied ⇒
 * findingId non-null + refusalRecordId null; refused ⇒
 * refusalRecordId non-null + findingId null. */
export function isOutcomeDependencyValid(
  o: Pick<FilingReadjudicationOutcome, "outcome" | "findingId" | "refusalRecordId">,
): boolean {
  return o.outcome === "applied"
    ? o.findingId !== null && o.refusalRecordId === null
    : o.refusalRecordId !== null && o.findingId === null;
}

/** Byte-provenance nullability (NDR-e): `observedSha256` is non-null
 * EXACTLY when `bytesSource === "fresh-spool"`. */
export function isBytesProvenanceValid(
  o: Pick<FilingReadjudicationOutcome, "bytesSource" | "observedSha256">,
): boolean {
  return o.bytesSource === "fresh-spool"
    ? o.observedSha256 !== null
    : o.observedSha256 === null;
}

/** Pinned-verdict code nullability (v18 R5-C12-4): REQUIRED null on
 * "eligible", REQUIRED non-null on "refused". */
export function isPinnedVerdictValid(
  o: Pick<FilingReadjudicationOutcome, "pinnedVerdict" | "pinnedVerdictCode">,
): boolean {
  return o.pinnedVerdict === "eligible"
    ? o.pinnedVerdictCode === null
    : o.pinnedVerdictCode !== null;
}

/** Outcome × pinned-verdict combination guard (v18 R5-C12-4 replay
 * binding clause (3)): `applied` ⇒ `pinnedVerdict:"eligible"` +
 * null code — a pinned refusal cannot mint an effect. (The
 * refused-side clauses (1)/(2) consume R2's binding class —
 * replay-derived per NDR-d in `adjudicate.ts`, not an
 * envelope-local predicate.) */
export function isOutcomePinnedCombinationValid(
  o: Pick<
    FilingReadjudicationOutcome,
    "outcome" | "pinnedVerdict" | "pinnedVerdictCode"
  >,
): boolean {
  if (o.outcome !== "applied") return true;
  return o.pinnedVerdict === "eligible" && o.pinnedVerdictCode === null;
}

/* ================= NDR-v effect-binding exceptions ================= */

/**
 * NDR-v — the CLOSED set of effect-binding exceptions: an act may
 * legally hold `effectApplied:false` without being class B ONLY in
 * one of the named members (a consumer classifying an exception act
 * as class B from its own text is a DEFECT; every caller site —
 * `fold.ts#effectException`, `queue.ts` P3 / drain-excuse /
 * quiesce-stall — carries its own exclusion clause citing NDR-v, one
 * prefix one classification):
 *  1. `permanent-refusal-filing` — a filing-class act whose intake
 *     appended a PERMANENT refusal (NDR-d/NDR-l: the refusal IS the
 *     effect appended, terminal-by-refusal; its unresolved refusal
 *     CONDITION is the class-O item, NDR-m/NDR-o);
 *  2. `unsettled-residual-cure` — a confirmed, UNSETTLED,
 *     UN-cancelled `residual-cure` act (NDR-u: the derived effect id
 *     `cure-settlement-<cureActId>` is absent until evidence
 *     arrival; neither `effectApplied:true` nor class B nor a
 *     quiescence item nor a quiesce-stall candidate; the owed
 *     cure-gate completion in the crash window shares its parent
 *     act's classification and is NEVER ITSELF a B item,
 *     quiescence item, or stall candidate — recovery-pass work, not
 *     drain work, v29 G1-V29-C6-1).
 * The set is disjoint from the integrity-fault exclusion
 * (terminal-by-damage, NDR-h/NDR-l) and from
 * terminal-by-cancellation (NDR-l, via NDR-u).
 */
export const EFFECT_BINDING_EXCEPTION_CLOSED_SET = Object.freeze([
  "permanent-refusal-filing",
  "unsettled-residual-cure",
] as const);
export type EffectBindingException =
  (typeof EFFECT_BINDING_EXCEPTION_CLOSED_SET)[number];

/* ================= NDR-q canonical condition list ================== */

/**
 * The canonical condition list (NDR-q): the ONE ordered list both the
 * ledger (intake/fold refusals) and the faults module (fault-kind →
 * class) consume, so ledger and faults can never diverge on a code
 * (NDR-q's stated point). Registration is additive and ordered:
 * `registerCondition` refuses duplicate codes (a code registers
 * exactly once) and the list's ORDER is the canonical order —
 * consumers iterate `conditions()` and must not re-sort.
 *
 * The `FaultClass` typing here is LOCAL (a string-union mirror): the
 * real class logic is `faults.ts` step 5 behind `FaultsIfc`; the
 * condition entry carries the class as data so the ledger can answer
 * class questions without importing faults.
 *
 * The three members are the §14.12.2 finalization classes (v10 c8-B2
 * precedence table): A = met/disposed (contributes clean), B =
 * drain-progressing (the boundary append holds; the supervisor can
 * still resolve), O = owner-only (boundary appends UNCLEAN +
 * needs-owner). G1 REVIEW ROUND 5 cycle-1 fold (terra G1-5): the
 * former "A refusal / B integrity / C advisory" reading was NOT the
 * schema's classification — an unresolved permanent filing refusal
 * and an undispositioned integrity fault are class-O conditions
 * (§14.12.2 O row), and no condition in the NDR-q list is advisory.
 */
export type FaultClass = "A" | "B" | "O";

export interface CanonicalCondition {
  /** the machine code — unique across the list */
  code: string;
  /** one-line diagnostic text (bounded, single line) */
  text: string;
  /** finalization class (§14.12.2): A met/disposed, B drain-
   * progressing (append holds), O owner-only (UNCLEAN + needs-owner) */
  faultClass: FaultClass;
  /** the §14.x reference that introduced it */
  ref: string;
}

const CANONICAL_CONDITIONS: CanonicalCondition[] = [];

/**
 * Register a condition in the canonical list (NDR-q registration
 * interface; exported here, before its consumers, per
 * g1-implementation-mapping step 1 row q). Throws on a duplicate
 * code — registration is exactly-once; returns the frozen entry.
 */
export function registerCondition(c: CanonicalCondition): CanonicalCondition {
  // Round-6 audit F1 fold: read `code` ONCE (a getter on the input
  // object could otherwise answer the duplicate check with a fresh
  // code and the stored spread with a registered one — snapshot first,
  // check the snapshot, store the snapshot).
  const entry: CanonicalCondition = {
    code: c.code,
    text: c.text,
    faultClass: c.faultClass,
    ref: c.ref,
  };
  if (CANONICAL_CONDITIONS.some((x) => x.code === entry.code)) {
    throw new Error(`canonical condition code already registered: ${entry.code}`);
  }
  const frozen = Object.freeze(entry);
  CANONICAL_CONDITIONS.push(frozen);
  return frozen;
}

/** Iterate the canonical condition list in registration order.
 * G1 step-1 round-6 fold (audit F1): returns a DEFENSIVE FROZEN
 * SNAPSHOT (shallow copy + `Object.freeze`), not the backing array —
 * the `readonly` return type is compile-time only, and returning the
 * array itself let a JS caller (or a cast) clear/reorder/append
 * entries past the duplicate-code check. The entries themselves are
 * individually frozen at registration; the snapshot keeps a stable
 * order and length per call site. Copy cost is O(list) per call —
 * the list is bounded (schema conditions + step-3+ registrations),
 * so this is fine at ledger cadence. */
export function conditions(): readonly CanonicalCondition[] {
  return Object.freeze(CANONICAL_CONDITIONS.slice());
}

/** Look up one condition by code (null when unregistered). */
export function conditionByCode(code: string): CanonicalCondition | null {
  return CANONICAL_CONDITIONS.find((c) => c.code === code) ?? null;
}

/**
 * The registry VIEW a condition seam talks through (step-9 audit
 * MAJOR fold — the SEED-MASKED EMITTER NO-OP). The step-9 audit of
 * commit 6323b06 proved an emitter's register-if-absent branch could
 * be deleted outright (unconditional `already-registered` return)
 * while the whole step-9 suite stayed green: the module-level seed
 * always carries the seam's code, so a test bound to the LIVE
 * registry can only ever observe the no-op branch, and the mutation
 * sweep's source scope never reached the emitter files. A seam that
 * cannot be exercised against an EMPTY registry cannot pin its own
 * registering branch. The seam therefore takes this injectable
 * view: production call sites pass nothing (the default is the live
 * shared source — zero behavior change), and the suite builds an
 * ISOLATED registry over its own array, killing the no-op mutant.
 */
export interface ConditionRegistryView {
  byCode(code: string): CanonicalCondition | null;
  register(c: CanonicalCondition): CanonicalCondition;
}

/** Build an ISOLATED (empty) condition registry for seam tests: a
 * private array plus its view, so the absent/register branch of an
 * emitter is directly observable. Deterministic, no clock, no I/O. */
export function makeIsolatedConditionRegistry(): {
  view: ConditionRegistryView;
  list(): readonly CanonicalCondition[];
} {
  const list: CanonicalCondition[] = [];
  return {
    view: {
      byCode: (code) => list.find((c) => c.code === code) ?? null,
      register: (c) => {
        if (list.some((x) => x.code === c.code)) {
          throw new Error(
            `canonical condition code already registered: ${c.code}`,
          );
        }
        const frozen = Object.freeze({ ...c });
        list.push(frozen);
        return frozen;
      },
    },
    list: () => Object.freeze(list.slice()),
  };
}

// Seed the canonical list from the documented condition sites —
// the NDR-q closing inventory (§14.10.0) and the §14.12.2 B/O rows.
// G1 REVIEW ROUND 5 cycle-1 fold (terra G1-5): the seeds are now
// ONLY conditions the schema names (the former loop over the
// removed invented FAULT_CODE_CLOSED_SET is gone), permanent filing
// refusals carry class O per the §14.12.2 O row ("ANY permanent
// intake refusal of an `audit-filing`" v11 R5-C5-5), and the
// NDR-q rows `quiesce-stall` and `finding-hold` are seeded (both
// were missing). Consumers (fold.ts / queue.ts, steps 3+) register
// their emitted conditions AGAINST this list (totality test, step 9).
for (const code of FILING_REFUSAL_CODE_CLOSED_SET) {
  registerCondition({
    code: `refused:${code}`,
    text: `permanent filing intake refusal (${code}) — terminal-by-refusal, cleared only by filing-drift-resolution (per NDR-l/NDR-o)`,
    faultClass: "O",
    ref: "§14.12.2 O row",
  });
}
registerCondition({
  code: "integrity-fault-open",
  text: "undispositioned owner-filing-integrity-fault (any NDR-h failingCheck kind) — the OPEN condition is the owed-owner item (per NDR-m), cleared by filing-integrity-disposition",
  faultClass: "O",
  ref: "§14.12.2 O row / NDR-q",
});
registerCondition({
  code: "chain-unclean-retired",
  text:
    "r4 chain UNCLEAN — survivor owner-retired-by-withdrawal; each member's OWN route: OPEN member -> this table's ordinary disposition rows, ALREADY-CLOSED member -> owner closed-residual strand citation (NDR-p edge (2) strand (a); §14.12.2 withdrawn-survivor row)",
  faultClass: "O",
  ref: "NDR-q inventory / §14.12.2 withdrawn-survivor row",
});
registerCondition({
  code: "chain-unclean-link-uncheckable",
  text: "r4 chain UNCLEAN — owner-authorized member link fails machine-check (vector (d)); minor: owner minor-exception accepted-fix, non-minor: closed-residual (NDR-p edge (2)(b))",
  faultClass: "O",
  ref: "NDR-q inventory",
});
registerCondition({
  code: "residual-inherited",
  text: "residual-inherited chain member — round unclean until the NDR-u two-phase cure settles (forward-only)",
  faultClass: "O",
  ref: "NDR-q inventory / NDR-u",
});
registerCondition({
  code: "cure-locked-pair",
  text: "confirmed cure whose commitment can never be satisfied — owner residual-cure-cancel re-eligibilizes the pair (NDR-u (4))",
  faultClass: "O",
  ref: "NDR-q inventory (v27 R5-C19-5)",
});
registerCondition({
  code: "quiesce-stall",
  text: "drain stalled past quiesceWaitMaxMs — durable quiesce-stall needs-owner record; closes when the stalled condition drains (no act)",
  faultClass: "O",
  ref: "NDR-q / §14.12.2 B row (conversion rule)",
});
registerCondition({
  code: "finding-hold",
  text: "active finding-hold — held finding counts as sign-off holder until the owner finding-hold-lift record (closer: G3)",
  faultClass: "O",
  ref: "NDR-q hold row / §14.12.2 O row",
});
registerCondition({
  code: "correction-lineage-cycle",
  text: "correction/duplicate edge fold reaches a cycle (NDR-n step-4 case / visit-once repeat, v25 R5-C18-4) — NO effective tip, chain UNCLEAN + needs-owner naming the lineage. Closing act (v35 D2(i) fold): the NDR-q inventory carries a row — owner op `lineage-edge-retire {edgeSource, cycleProof}` (§14.10.3), admissible ONLY against an edge in a DETECTED fold cycle; the retired edge is excluded from fold-level edge traversal AND from cycle DETECTION (walks, member-row and chain re-derivation, step-(1)/§14.10.2 detection — v35 cycle-30 fold minor-2: the clearing condition below REQUIRES detection to drop the retired edge) for boundaries AFTER the act (forward-only; step-(1) intake-linearity UNIQUENESS still counts it — v35 cycle-15 fold V15-2), the condition clears IFF the fold re-derives without remaining cycles (one retire per surviving cycle); an exit exists ONLY for a PURE `correctionOf` cycle (cycles exist ONLY on intake-FAILED prefixes — NDR-n CYCLE PROVENANCE); a MIXED-KIND hold or a PURE duplicate/superseded cycle on an intake-FAILED prefix has NO exit by design — terminal needs-owner (NDR-q row carve-out, v35 cycle-15 fold V15-1); every other mechanism stays fail-closed against a cycle",
  faultClass: "O",
  ref: "NDR-q inventory cycle row (v35) / NDR-n step 4 / §14.10.3 `lineage-edge-retire`",
});
registerCondition({
  code: "norm-unpinned",
  text: "code-fix finding cites a norm with no matching dispatch pin — refused at intake (O-G2-6 pin-first resolution; never resolved against head state)",
  faultClass: "O",
  ref: "§14.11.4 / O-G2-6",
});
registerCondition({
  code: "norm-ambiguous",
  text: "code-fix finding locant matches more than one non-superseded pinned norm — refused at intake, identity never guessed (§14.11.2 current-norm selection)",
  faultClass: "O",
  ref: "§14.11.2 / §14.11.4",
});
registerCondition({
  code: "norm-not-ratified",
  text: "code-fix finding's pinned norm is not ratified in the pin snapshot — refused at intake; supervisor files its own human-review carrying the original findingRef (§14.11.4)",
  faultClass: "O",
  ref: "§14.11.4",
});
registerCondition({
  code: "readjudication-owed",
  text: "intake-refusal fault withdrawn with no re-adjudication outcome record yet — named durable state, drain-progressing until the outcome lands (per NDR-l/NDR-i/NDR-k)",
  faultClass: "B",
  ref: "§14.12.2 B row (v13 R5-C7-1 exception)",
});
registerCondition({
  code: "effect-owed",
  text: "drained owner-act with an outstanding effect (effectRecordIds not all present in the log, v10 c8-B1) — excluding the NDR-v/NDR-l exclusion set (terminal-by-refusal/damage/cancellation, unsettled residual-cure)",
  faultClass: "B",
  ref: "§14.12.2 B row (v10 c8-B1)",
});

/* ================= faults seam (MINOR-1) ============================ */

/**
 * `FaultsIfc` — the seam `fold.ts` consumes faults through (MINOR-1):
 * fold NEVER imports `faults.ts`; the real implementation lands step 5
 * (`src/findings/faults.ts`) and is injected here. Kept small on
 * purpose: fold needs class answers and edge-authorization checks,
 * nothing else.
 */
export interface FaultsIfc {
  /** Class of a fault code (A met/disposed / B drain-progressing /
   * O owner-only — §14.12.2 classes). Consults the canonical
   * condition list (NDR-q). */
  classOf(code: string): FaultClass | null;
  /** Whether an integrity fault of this kind blocks the given
   * lifecycle edge (step-4 semantics; seam keeps the signature,
   * fold.ts never re-implements the table). */
  blocksEdge(code: string, edge: UpdateTo): boolean;
}

/* ============ §14.14 G5 partitioning — wire kinds (SHAPES ONLY) ==== */

/**
 * G5 WIRE ADDITIONS (mapping row `findings/records.ts` EDIT; Q3=A:
 * one registry, provenance rows in the same commit). These nine kinds
 * are SHAPES ONLY — the behavior lives in `src/partition/` (§14.14.7
 * non-goals: no dispatch, no worker spawn, no merge, no boundary
 * append here). Provenance (definition sites, docs/11 §14.14):
 *   partition                     §14.14.5 snapshot record (docs/11:11367)
 *   dispatch-authorization        §14.14.5 dispatch record (docs/11:11391)
 *   submission-deferral           §14.14.5 (docs/11:11079, v7 c5-M7)
 *   deferral-loop                 §14.14.5 laundering rule (docs/11:11319, v8)
 *   scope-escape                  §14.14.4 durable escape event (docs/11:11001, v5 c3)
 *   scope-escape-resolution       §14.14.4 resolution record (docs/11:11017)
 *   scope-escape-waiver           §14.14.4 waiver act (docs/11:11012, v7 c5-M3)
 *   task-tip-archived             §14.14.4 retention lane (docs/11:10920, v10 c8-m16)
 *   audit-filing-deferral-refusal §14.14.5 terminal refusal of a drained
 *                                 deferred submission (mapping C4-F1;
 *                                 classes per the §14.12.4 receipt/outcome/
 *                                 filing table docs/11:8432–8436) —
 *                                 DISTINCT from audit-filing-intake-refusal
 *                                 (which refuses an ACT, prefix-bound);
 *                                 the two refuse different things.
 */

/** `partition` record (§14.14.5 wave-start snapshot; producer:
 * supervisor at wave-start, appended BEFORE the cycle's first fix
 * dispatch — the cycle-event-ordering rule). Membership is computed
 * over the full log prefix at `computedOverRecordId` inside the SAME
 * S5 critical section as this append (mapping C1-F1/C2-F2 — enforced
 * by `snapshot.ts#appendWaveStart`, not by the shape). */
export interface PartitionRecord extends Envelope {
  kind: "partition";
  cycle: number;
  /** last log line included (identity + membership anchor, v5) */
  computedOverRecordId: string;
  /** the cycle's declared base (§14.14.4 baseCommit — verified at
   * the gate, never assumed) */
  baseCommit: string;
  groups: {
    /** finding ids, intake order (within-group serial order) */
    members: string[];
    /** canonical scope; the unscoped group records ["*"] (§14.14.3
     * v3 — the widened EXPLICIT authorization, never an accidental
     * empty allowlist) */
    scope: string[];
  }[];
}

/** `dispatch-authorization` record (§14.14.5 v5/c3; one per
 * dispatch, the latest in the prefix governs). `effectiveScope` is
 * the RETAINED-SET SCOPE FUNCTION result (§14.14.5 v6 c4-M14):
 * wildcard if ANY retained member is unscoped, else the canonical
 * union of retained paths — each ∩ §14.7 episode authority.
 * `scopeDigest` = `tre-scope-digest/1` over this record's canonical
 * serialization EXCLUDING the `scopeDigest` field itself (v6 c4-M5),
 * bound with the record's id; computed by `canon.ts` (step 3+). */
export interface DispatchAuthorizationRecord extends Envelope {
  kind: "dispatch-authorization";
  /** the governing `partition` snapshot id */
  snapshotId: string;
  groupIndex: number;
  retainedFindings: string[];
  effectiveScope: string[];
  scopeDigest: string;
}

/** `submission-deferral` record (§14.14.5 v7 c5-M7 + v9 c7-M10 +
 * v16/v17 generations; supervisor-authored). NONTERMINAL: it MOVES
 * the processing obligation to `windowOf.cycle` and resolves
 * NOTHING (`filed XOR refused` stays the only terminal outcome set).
 * Chain rules (linearity, reset-head exemption, backwards-window
 * refusal) are enforced at append by `deferral.ts`, NOT by the shape. */
export interface SubmissionDeferralRecord extends Envelope {
  kind: "submission-deferral";
  receiptId: string;
  submissionId: string;
  /** predecessor deferral id; null IFF first-of-chain OR a
   * reset head (with resetOfLoopId — the v16 reset-head exemption) */
  deferralOf: string | null;
  /** non-null ONLY on a reset head granted by a
   * `deferral-loop-disposition` `grant-new-window`; names the
   * `deferral-loop` record; at most one reset head per loop record
   * (v16/v17) */
  resetOfLoopId: string | null;
  /** v6: supervisor-authored eligibility fence. `partitionId` is
   * pinned null at append (a deferral names a CYCLE, never a
   * snapshot — the next wave's snapshot is chosen later). */
  windowOf: { cycle: number; partitionId: null };
  reason: string;
}

/** `deferral-loop` record (§14.14.5 laundering rule, v8; producer:
 * supervisor, appended in the SAME critical section as the cap
 * refusal). The SOLE trigger of the frozen state — replay derives
 * the freeze from THIS record, never by counting a chain. */
export interface DeferralLoopRecord extends Envelope {
  kind: "deferral-loop";
  submissionId: string;
  chainTipId: string;
  /** the laundering bound: maxConfirmingCycles + 1 */
  limit: number;
  receiptId: string;
}

/** `scope-escape` durable event (§14.14.4 v5 c3; the verdict
 * table's condition reads THIS record — unresolved escapes are
 * EPISODE-GLOBAL obligations, v6 c4-B3). */
export interface ScopeEscapeRecord extends Envelope {
  kind: "scope-escape";
  cycle: number;
  taskId: string;
  /** the governing dispatch-authorization id */
  authId: string;
  paths: string[];
  evidenceRef: string;
}

/** `scope-escape-resolution` decision closed enum (§14.14.4). */
export const ESCAPE_DECISION_CLOSED_SET = Object.freeze([
  "accepted-widen",
  "reverted",
  "rescoped",
] as const);
export type EscapeDecision = (typeof ESCAPE_DECISION_CLOSED_SET)[number];

/** `scope-escape-resolution` record (§14.14.4): matching validation
 * (escapeId exists + unresolved; taskId/authId EQUAL the escape
 * record's; owner authority §14.7) lives in `escapes.ts` — the
 * shape carries the fields, the validator owns the matching. */
export interface ScopeEscapeResolutionRecord extends Envelope {
  kind: "scope-escape-resolution";
  escapeId: string;
  taskId: string;
  decision: EscapeDecision;
  authId: string;
  /** the episode owner's authority (e.g. "tty:…") — REQUIRED */
  authority: string;
  note: string;
}

/** `scope-escape-waiver` act record (§14.14.4 v7 c5-M3): DISTINCT
 * from resolution — NO taskId/authId fields (a taskId-bearing waiver
 * is malformed, mapping finding 5); the escape stays FACTUALLY
 * unresolved, the waiver lifts only the blocking effect on FUTURE
 * boundaries. One-for-one consumed per §14.10.3. */
export interface ScopeEscapeWaiverRecord extends Envelope {
  kind: "scope-escape-waiver";
  escapeId: string;
  /** REQUIRED — the owner authority */
  authority: string;
}

/** `task-tip-archived` record (§14.14.4 retention lane, v10
 * c8-m16): appended ONLY after closure checks (1)–(5) pass and the
 * bundle is PUBLISHED (write-temp→fsync→rename-excl→fsync) — every
 * field is a computed fact, "a record whose fields were never
 * computed cannot be written". */
export interface TaskTipArchivedRecord extends Envelope {
  kind: "task-tip-archived";
  /** the gate record this archive backs */
  gateId: string;
  /** content-addressed bundle path (prerequisite-free v3 bundle) */
  bundleRef: string;
  /** sha256 of the stored bundle bytes (re-verified before prune) */
  sha256: string;
  /** the verified tip */
  tipSha: string;
  /** from enumeration step (4) */
  objectCount: number;
  /** ts of the passing closure check */
  verifiedAt: number;
}

/** The COMPLETE validated source payload a policy-class deferred
 * refusal carries INLINE (§14.11.4 v4 crash-atomic protocol as
 * applied by mapping C8-F2/C9-F1 — every field the derived filing
 * needs; a content hash or external ref could not reconstruct it). */
export interface DeferredFilingPayload {
  findingRef: string;
  claim: string;
  severity: Severity;
  route: Route;
  surface: Surface;
  scopeRefs: string[];
  affectedNorm: AffectedNorm | null;
  evidenceRefs: string[];
  /** G2 increment 3: carried so the derived filing reconstructs the
   * finding's basis verbatim (opinion defaulting would falsify the
   * record). Optional for pre-G2 wire compat; derived filings from
   * payloads lacking them refuse derivation (needs-owner). */
  verdictBasis?: VerdictBasis;
  repro?: Repro;
  /** observed origin of the refused finding (supervisor-derived
   * filings permit either origin; the derived filing preserves it). */
  origin?: Origin;
}

/**
 * `audit-filing-deferral-refusal` — the terminal REFUSAL of a drained
 * deferred submission (mapping C4-F1: the ninth G5 wire kind; NO
 * shipped constructor existed before it). DISTINCT from
 * `audit-filing-intake-refusal` (that refuses an ACT and carries the
 * prefix-binding invariant; this refuses a SUBMISSION drained in its
 * deferral window). Envelope + refused submissionId +
 * `originRef`-position lineage `{origin:"intake", receiptId,
 * viaDeferralId}` (the 3-key form, `viaDeferralId` REQUIRED non-null
 * naming the ACTIVE chain tail — C7-F2) + diagnosticCode + class-
 * specific evidence + `derivedFindingId` (the schema:6729 formula).
 * The three-class receipt/outcome/filing table (docs/11:8432–8436)
 * applies UNCHANGED through a deferral (C6-F1) — `transport` is NOT
 * this record (refused on the receipt itself, no derived filing):
 *  - `parse-or-schema` (diagnosticCode "malformed-input"): raw blob
 *    ref + the structured intake error the gate recorded VERBATIM
 *    (C12-F2 — replay does no schema replay for this class, so the
 *    error text must ride this record); sourcePayload/intakeSchemaVersion
 *    null.
 *  - `policy`: the COMPLETE validated payload inline + the exact
 *    received line as a content-addressed blob (`rawBlobRef`, hash
 *    domain = raw line bytes) + `intakeSchemaVersion` PINNED
 *    (revalidate against the PINNED version, unknown-newer ⇒ fail
 *    closed — C9-F1); intakeError null.
 * The derived human-review filing is the SEPARATE supervisor-derived
 * record (`originRef {origin:"supervisor-derived", fromRefusalId}` —
 * already shipped, NO widening needed for it — C7-F1); the refusal +
 * filing is ONE crash-atomic protocol with the refusal as commit
 * point. `deferralRefusalClassOf` below is the exclusive class
 * discriminator (a shape failing the class partition is malformed).
 */
export interface AuditFilingDeferralRefusal extends Envelope {
  kind: "audit-filing-deferral-refusal";
  /** the refused submission's stable source-assigned id (§14.12.4
   * c4-B2) */
  submissionId: string;
  /** 3-key lineage form ONLY — the DIRECT 2-key form never appears
   * on this kind (a drained deferred submission always names its
   * chain tail) */
  originRef: { origin: "intake"; receiptId: string; viaDeferralId: string };
  /** diagnosticCode (same closed vocabulary as the intake-refusal;
   * "malformed-input" selects the parse-or-schema class) */
  diagnosticCode: string;
  /** truncateToUlid(sha256(this record's id || "#filing")) —
   * schema:6729, the ONE identity formula */
  derivedFindingId: string;
  /** content-addressed blob of the EXACT received line
   * (`submissions/<sha256>.json`, like submission receipts; BOTH
   * classes — the bytes→hash verification is shared, C9-F1) */
  rawBlobRef: string;
  /** parse-or-schema ONLY: the structured intake error (message +
   * code) verbatim (C12-F2); null for policy */
  intakeError: { message: string; code: string } | null;
  /** policy ONLY: the complete validated payload (C8-F2); null for
   * parse-or-schema */
  sourcePayload: DeferredFilingPayload | null;
  /** policy ONLY: the PINNED finding-schema version the embedded
   * payload validates against (C9-F1); null for parse-or-schema */
  intakeSchemaVersion: string | null;
}

/** Exclusive class discriminator (C6-F1/C9-F2 class split):
 * "malformed-input" ⇒ parse-or-schema (intakeError REQUIRED, payload
 * null); any other diagnosticCode ⇒ policy (payload + pinned
 * version REQUIRED, intakeError null); a shape violating its class's
 * field partition returns null (malformed, fail closed). */
export function deferralRefusalClassOf(
  r: Pick<
    AuditFilingDeferralRefusal,
    "diagnosticCode" | "intakeError" | "sourcePayload" | "intakeSchemaVersion"
  >,
): "parse-or-schema" | "policy" | null {
  // M9 fix (audit cycle 1): STRICT null tests — `!== null` admits
  // `undefined` (a missing field on a JSON-parsed object is
  // indistinguishable from the required value being ABSENT, and
  // fail-closed means an `undefined` where a value is REQUIRED
  // returns null). Loose `!=`/strict `=== null` pair below rejects
  // both null and undefined on the required side.
  if (r.diagnosticCode === "malformed-input") {
    // required side must be non-null AND non-undefined (`!= null`
    // is false for both); the null-side is STRICT `=== null` (an
    // `undefined` there is a missing field, not the declared null).
    return r.intakeError != null && r.sourcePayload === null && r.intakeSchemaVersion === null
      ? "parse-or-schema"
      : null;
  }
  return r.intakeError === null && r.sourcePayload != null && r.intakeSchemaVersion != null
    ? "policy"
    : null;
}

/**
 * `derivedFindingId = truncateToUlid(sha256(refusalId || "#filing"))`
 * — schema:6729, the ONE identity formula (the v4 raw-concatenation
 * notation denotes THIS derived id; a record claiming a follow-up id
 * not equal to this output is malformed). `truncateToUlid` is the
 * Crockford-base32 truncation of the digest's leading 128 bits
 * (first character 0–7 by construction, conforming ULID shape).
 */
export function truncateToUlid(digestHex: string): string {
  if (!SHA256_HEX_RE.test(digestHex)) return "";
  // 128 bits = the first 32 hex chars, re-emitted as 26 Crockford
  // base32 characters (5 bits each, top-padded to 130 bits; the top
  // 2 bits are zero ⇒ first char ∈ 0–7).
  const v = BigInt("0x" + digestHex.slice(0, 32));
  const digits = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  let out = "";
  // 128 bits = 3 + 25*5: the TOP Crockford digit carries the top 3
  // bits (value 0–7, the conforming-ULID first-char pin); the
  // remaining 25 digits carry 5 bits each — every digest bit is
  // bound exactly once.
  for (let i = 0; i < 26; i++) {
    out += digits[Number((v >> BigInt(125 - 5 * i)) & 31n)];
  }
  return out;
}

/** The derived filing id for a refusal id (schema:6729):
 * sha256 over the UTF-8 bytes of `refusalId || "#filing"`. */
export function derivedFindingIdFor(refusalId: string): string {
  return truncateToUlid(createHash("sha256").update(refusalId + "#filing", "utf8").digest("hex"));
}

/* ================= kind table (NDR-q "kind table") ================== */

/**
 * The kind table (g1-implementation-mapping row q; §14.10 "closed
 * kind enum"): the closed set of §14.10 finding-record wire kinds
 * this module defines, each with its interface. SCOPE (G2 round-5
 * cycle-2 fold, terra G2-5; g1-implementation-mapping row q
 * MINOR-3 envelope/record-kind scope note): this table is scoped to
 * **G1's OWN wire kinds plus the named wire dependencies** — it is
 * NOT a claim about the global S5 log inventory: other documented
 * supervisor records (e.g. the §14.13 usage-fold kinds) are valid S5
 * kinds owned by other sections/steps, and
 * `isRecordKind`/`KIND_TABLE` must NEVER be used to reject them.
 * (G3-1 scope move: the §14.12.2 `quiesce-stall` record and the other
 * §14.12.4/§14.12.4b boundary kinds ENTERED this table with G3-1.)
 * Within scope an unknown `kind` makes the finding-record line
 * invalid (§14.10.1 unknown-value rule). The map type is the
 * PROVENANCE (F02 fold cycle-3; refs corrected cycles 4–5 — each ref
 * grepped AND section-checked; definition sites, with register/constraint
 * rows labelled as such where docs/11 defines by constraint):
 *   audit-finding                     §14.10.1 wire shape (docs/11:2501)
 *   audit-finding-update              §14.10.2 transition shape (docs/11:2691)
 *   owner-act                         shape §14.10.3 (docs/11:3355); owner-act mode row of the audit-finding entry-mode table §14.10.1 (docs/11:2643)
 *   audit-filing-intake-refusal       constraint sites §14.10.3: fault-resolution rule (docs/11:4759), prefix-binding pair (docs/11:3060), spoolObserved/observedSha256 (docs/11:4807) — docs/11 defines this record BY CONSTRAINT across §14.10.3, no single field-level block
 *   owner-filing-integrity-fault      field list §14.10.3 (docs/11:4739 ff); disposition cross-ref (docs/11:5433)
 *   filing-integrity-disposition      payload definition §14.10.3 (docs/11:4585); NDR-q closing-inventory row, cites NDR-m as authority (docs/11:2151)
 *   audit-filing-readjudication-outcome canonical register statement §14.10.0 (docs/11:1894); field shape §14.10.3 (docs/11:4936)
 *   repro-run                         §14.12.4 record shape (docs/11:7834)
 *   cure-gate                         shape §14.10.3 (docs/11:3608); §14.12.4b inventory bullet (docs/11:8051)
 *   residual-cure-settlement          shape §14.10.3 (docs/11:4407); §14.12.4b inventory bullet (docs/11:8031)
 *   finding-hold                      §14.12.4 shape (docs/11:7845); payload §14.10.3 (docs/11:3457); rule-5 usage §14.12.2 (docs/11:6786)
 *   finding-hold-lift                 §14.12.4 (docs/11:7847)
 * --- G5 additions (docs/audits/g5-implementation-mapping.md step 1,
 *     Q3=A: ONE registry; provenance rows in the same commit):
 *   partition                         §14.14.5 snapshot record (docs/11:11367)
 *   dispatch-authorization            §14.14.5 dispatch record (docs/11:11391)
 *   submission-deferral               §14.14.5 (docs/11:11079)
 *   deferral-loop                     §14.14.5 laundering rule (docs/11:11319)
 *   scope-escape                      §14.14.4 durable escape event (docs/11:11001)
 *   scope-escape-resolution           §14.14.4 resolution record (docs/11:11017)
 *   scope-escape-waiver               §14.14.4 waiver act (docs/11:11012)
 *   task-tip-archived                 §14.14.4 retention lane (docs/11:10920)
 *   audit-filing-deferral-refusal     mapping C4-F1 ninth kind; §14.14.5
 *                                     lineage (docs/11:11114–11118) + the
 *                                     §14.12.4 class table (docs/11:8432–8436)
 * --- G2 additions (increment 1; §14.11.2):
 *   norm-created                      §14.11.2 creation record (docs/11:6364)
 *   norm-transition                   §14.11.2 transition record (docs/11:6383)
 *   group-plan                        §14.11.2 draft-plan record (docs/11:6486;
 *                                     inventory §14.12.4b docs/11:8706)
 *   submission-receipt                §14.12.4 rec 1b (docs/11:8419)
 * --- G3 additions (increment G3-1; §14.12.4/§14.12.4b inventory):
 *   auditor-manifest                  §14.12.4 rec 1 (docs/11:8404)
 *   auditor-round-completion/-retry   §14.12.4 rec 2-3
 *   cycle-boundary/-verdict           §14.12.4 boundary records
 *   fence-engaged                     §14.12.4b inventory
 *   policy-revision                   §14.12.3 durable policy records
 *   round-abandoned                   §14.12.4 rec 1 abandonment clause
 *   finalization-wait-anchor          §14.12.2 step 5 stall timer origin
 *   channel-open                      §14.12.4b inventory (TTY producer)
 *   quiesce-stall                     §14.12.2 B->O conversion record
 *   history-integrity-fault           §14.12.3 unified fault records
 *   history-integrity-disposition     §14.12.3 EXIT / §14.12.4b inventory
 */
/**
 * RECORD OWNERSHIP (G3-1; producer / append door / uniqueness key /
 * replay transition / consumer / clearing route per kind):
 * - auditor-manifest: supervisor intake lane door; uniqueness = record
 *   id (assignmentIds minted inside); replay: closed-set evidence for
 *   G3-2; consumer G3-2/G3-3; clearing n/a (round facts).
 * - auditor-round-completion: supervisor intake lane; uniqueness =
 *   (manifestId, assignmentId, attempt) terminal; replay: G3-2 step 1.
 * - auditor-round-retry: supervisor intake lane; uniqueness =
 *   (manifestId, assignmentId) once ever; replay: G3-2 step 1.
 * - cycle-boundary: supervisor finalization path (G3-5 transaction);
 *   uniqueness = record id, one per cycle (second = malformed);
 *   replay: G3-3 recurrence cache; consumer G3-3/G3-5 recovery.
 * - convergence-verdict: supervisor finalization path; derived
 *   projection only (NEVER recovery input, S3); replay re-derives.
 * - fence-engaged: supervisor finalization path; uniqueness =
 *   (cycle) once without intervening boundary (second =
 *   duplicate-fence fault); replay: fence derivation on recovery.
 * - policy-revision: owner-authorized publication door
 *   (findings/policy.ts publishPolicyRevision); uniqueness =
 *   strictly increasing revision per episode; replay: effective-at-
 *   position selection; consumer G3-2/G3-3 via resolvePolicyAt.
 * - round-abandoned: supervisor recovery path; uniqueness =
 *   manifestRecordId once; replay: TERMINATED-BAD barrier.
 * - finalization-wait-anchor: supervisor finalization path; uniqueness
 *   = conditionId once per condition; replay reuses anchor across
 *   restarts; clearing = stall citing it or drain.
 * - channel-open: TTY establishment path (G3-5 delivers the mint);
 *   uniqueness = channelId (second reuse = channel-id-collision fault).
 * - quiesce-stall: supervisor finalization retry path; uniqueness =
 *   (stalledCondition, anchor) conversion fact; replay: O-derivation.
 * - history-integrity-fault: supervisor detection paths; uniqueness =
 *   per-kind identity tuple (§14.12.3); clearing route =
 *   history-integrity-disposition per kind; consumer: G3-2 needs-owner.
 * - history-integrity-disposition: owner via TTY CLI owner-act
 *   protocol; uniqueness = faultId once (undispositioned only);
 *   replay: fault closure fold; consumer G3-2/G3-3.
 * Receipts (submission-receipt) ownership is owned by receipts.ts (G3-0).
 */
export const RECORD_KIND_CLOSED_SET = Object.freeze([
  "audit-finding",
  "audit-finding-update",
  "owner-act",
  "audit-filing-intake-refusal",
  "owner-filing-integrity-fault",
  "filing-integrity-disposition",
  "audit-filing-readjudication-outcome",
  "repro-run",
  "cure-gate",
  "residual-cure-settlement",
  "finding-hold",
  "finding-hold-lift",
  "partition",
  "dispatch-authorization",
  "submission-deferral",
  "deferral-loop",
  "scope-escape",
  "scope-escape-resolution",
  "scope-escape-waiver",
  "task-tip-archived",
  "audit-filing-deferral-refusal",
  "norm-created",
  "norm-transition",
  "group-plan",
  "submission-receipt",
  "auditor-manifest",
  "auditor-round-completion",
  "auditor-round-retry",
  "cycle-boundary",
  "convergence-verdict",
  "fence-engaged",
  "policy-revision",
  "round-abandoned",
  "finalization-wait-anchor",
  "channel-open",
  "quiesce-stall",
  "history-integrity-fault",
  "history-integrity-disposition",
  "cycle",
  "dispatch-intent",
  "intent-phase",
  "zero-call-closure",
  "usage-late-arrived",
  "usage-recovered",
  "provider-inability-evidence",
] as const);
export type RecordKind = (typeof RECORD_KIND_CLOSED_SET)[number];

/** kind → interface map (type-level; consumed by `intake.ts`
 * discriminant dispatch). */
export interface KindTable {
  "audit-finding": AuditFinding;
  "audit-finding-update": AuditFindingUpdate;
  "owner-act": OwnerAct;
  "audit-filing-intake-refusal": AuditFilingIntakeRefusal;
  "owner-filing-integrity-fault": OwnerFilingIntegrityFault;
  "filing-integrity-disposition": FilingIntegrityDispositionRecord;
  "audit-filing-readjudication-outcome": FilingReadjudicationOutcome;
  "repro-run": ReproRun;
  "cure-gate": CureGate;
  "residual-cure-settlement": ResidualCureSettlement;
  "finding-hold": FindingHoldRecord;
  "finding-hold-lift": FindingHoldLiftRecord;
  partition: PartitionRecord;
  "dispatch-authorization": DispatchAuthorizationRecord;
  "submission-deferral": SubmissionDeferralRecord;
  "deferral-loop": DeferralLoopRecord;
  "scope-escape": ScopeEscapeRecord;
  "scope-escape-resolution": ScopeEscapeResolutionRecord;
  "scope-escape-waiver": ScopeEscapeWaiverRecord;
  "task-tip-archived": TaskTipArchivedRecord;
  "audit-filing-deferral-refusal": AuditFilingDeferralRefusal;
  "norm-created": NormCreatedRecord;
  "norm-transition": NormTransitionRecord;
  "group-plan": GroupPlanRecord;
  "submission-receipt": SubmissionReceiptRecord;
  "auditor-manifest": AuditorManifestRecord;
  "auditor-round-completion": AuditorRoundCompletionRecord;
  "auditor-round-retry": AuditorRoundRetryRecord;
  "cycle-boundary": CycleBoundaryRecord;
  "convergence-verdict": ConvergenceVerdictRecord;
  "fence-engaged": FenceEngagedRecord;
  "policy-revision": PolicyRevisionRecord;
  "round-abandoned": RoundAbandonedRecord;
  "finalization-wait-anchor": FinalizationWaitAnchorRecord;
  "channel-open": ChannelOpenRecord;
  "quiesce-stall": QuiesceStallRecord;
  "history-integrity-fault": HistoryIntegrityFaultRecord;
  "history-integrity-disposition": HistoryIntegrityDispositionRecord;
  cycle: CycleRecord;
  "dispatch-intent": DispatchIntentRecord;
  "intent-phase": IntentPhaseRecord;
  "zero-call-closure": ZeroCallClosureRecord;
  "usage-late-arrived": UsageStatementRecord;
  "usage-recovered": UsageStatementRecord;
  "provider-inability-evidence": ProviderInabilityEvidenceRecord;
}

/** Any IN-SCOPE finding record (discriminated union over the kind
 * table — G1's own wire kinds + named dependencies ONLY; other valid
 * S5 kinds like §14.12.2's `quiesce-stall` are outside this union,
 * per the kind-table scope note above). */
export type AnyRecord = KindTable[RecordKind];

/** The kind table as a value (closed set membership at runtime; the
 * keys are exactly `RECORD_KIND_CLOSED_SET`). G1 step-1 round-6 fold
 * (audit F2): NULL-PROTOTYPE and FROZEN — a plain object answers
 * `KIND_TABLE["constructor"]` / `["toString"]` with inherited Object
 * members (truthy — a naive `if (KIND_TABLE[v])` membership test
 * would accept them as kinds); with a null prototype ONLY the own
 * kind keys answer, and the freeze makes the table immutable. The
 * test pins both properties. */
export const KIND_TABLE: Readonly<Record<RecordKind, true>> =
  Object.freeze(
    Object.assign(
      Object.create(null) as Record<string, true>,
      Object.fromEntries(
        RECORD_KIND_CLOSED_SET.map((k) => [k, true as const]),
      ),
    ),
  ) as Readonly<Record<RecordKind, true>>;

/** Runtime kind membership. */
export function isRecordKind(v: string): v is RecordKind {
  return (RECORD_KIND_CLOSED_SET as readonly string[]).includes(v);
}

/**
 * Runtime vocabulary membership helper (NDR-t(1): an unknown value of
 * a closed vocabulary makes the record invalid — the caller refuses
 * the line, never silently drops).
 */
export function inClosedSet<T extends readonly string[]>(
  set: T,
  v: string,
): v is T[number] {
  return (set as readonly string[]).includes(v);
}
