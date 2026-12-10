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
export const ENVELOPE_SCHEMA = "tre-supervisor/1";
// Conforming ULID (§14.10.1 R7 "fresh conforming ULID"): 26-char
// Crockford base32 over the 128-bit space — the FIRST character is
// restricted to 0–7 (G2 round-5 cycle-2 fold, terra G2-3: any first
// char above `7` exceeds 2^128−1, which no conforming ULID can).
const ULID_RE = /^[0-7][0123456789ABCDEFGHJKMNPQRSTVWXYZ]{25}$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
/** True iff `v` is a conforming 26-char Crockford-base32 ULID. */
export function isUlid(v) {
    return typeof v === "string" && ULID_RE.test(v);
}
/** True iff `v` is 64-char lowercase sha256 hex. */
export function isSha256Hex(v) {
    return typeof v === "string" && SHA256_HEX_RE.test(v);
}
/** True iff `v` is a `sha256:<hex>` digest string (§14.10.1 examples). */
export function isDigest(v) {
    return typeof v === "string" && DIGEST_RE.test(v);
}
/** True iff `v` is a 64-char lowercase-hex value (cure-gate nonce /
 * artifact digest wire shape, §14.10.3 v28 R5-C20-2). */
export function isHex64(v) {
    return typeof v === "string" && SHA256_HEX_RE.test(v);
}
/* ================= §14.10.1 audit-finding — vocabularies ============ */
/**
 * `route` — THE routing field (R1-B): `code-fix` re-enters the
 * implementation loop, `human-review` goes to the owner ledger.
 * G2 gates intake, never re-routes.
 */
export const ROUTE_CLOSED_SET = Object.freeze(["code-fix", "human-review"]);
/** `surface` — artifact domain (R1-B). */
export const SURFACE_CLOSED_SET = Object.freeze(["code", "test", "doc", "spec"]);
/** Intake rule (§14.10.1): `surface:"spec"` with `route:"code-fix"` is
 * invalid; everything else may pair freely. */
export function isRouteSurfaceValid(route, surface) {
    return !(route === "code-fix" && surface === "spec");
}
/** `severity` — the repo's blocker/major/minor audit vocabulary. */
export const SEVERITY_CLOSED_SET = Object.freeze(["blocker", "major", "minor"]);
/** `verdictBasis` (§14.10.1). */
export const VERDICT_BASIS_CLOSED_SET = Object.freeze([
    "repro",
    "evidence-only",
    "opinion",
]);
/** `origin` (v5 R2-2). Entry mode is derived, not a value of origin —
 * see `entryModeOf`. */
export const ORIGIN_CLOSED_SET = Object.freeze(["auditor", "owner"]);
/** `repro.kind` wire enum (v15 R5-C9-6: `command` is OUTSIDE the wire
 * enum). */
export const REPRO_KIND_CLOSED_SET = Object.freeze([
    "probe",
    "fixture",
    "session-log",
    "none",
]);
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
export function validateOriginRefShape(or) {
    if (typeof or !== "object" || or === null || Array.isArray(or))
        return false;
    const o = or;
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
    if (allKeys.some((k) => typeof k !== "string"))
        return false;
    const names = allKeys;
    const descs = Object.getOwnPropertyDescriptors(o);
    for (const k of names) {
        const d = descs[k];
        if (d === undefined || !d.enumerable || !("value" in d))
            return false;
    }
    const keys = names.slice().sort();
    const sameSet = (want) => keys.length === want.length && want.every((k, i) => keys[i] === k);
    const origin = descs["origin"]?.value;
    if (origin === "intake" && Object.hasOwn(descs, "origin") && sameSet(["origin", "receiptId"])) {
        const receiptId = descs["receiptId"]?.value;
        return typeof receiptId === "string" && receiptId !== "";
    }
    if (origin === "intake" && Object.hasOwn(descs, "origin") &&
        sameSet(["origin", "receiptId", "viaDeferralId"])) {
        const receiptId = descs["receiptId"]?.value;
        const via = descs["viaDeferralId"]?.value;
        return typeof receiptId === "string" && receiptId !== "" && typeof via === "string" && isUlid(via);
    }
    if (origin === "supervisor-derived" && Object.hasOwn(descs, "origin") &&
        sameSet(["fromRefusalId", "origin"])) {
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
]);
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
export function entryModeOf(f) {
    if (f.originRef !== null && f.ownerActRef !== null)
        return null; // never both
    if (f.origin === "owner" && f.originRef === null) {
        return f.ownerActRef !== null ? "owner-act" : null; // owner-act requires the act
    }
    if (f.originRef === null)
        return null; // the other two modes require originRef
    if (f.ownerActRef !== null)
        return null;
    if (f.originRef.origin === "intake") {
        return f.origin === "auditor" ? "auditor-intake" : null;
    }
    if (f.originRef.origin === "supervisor-derived") {
        // supervisor-derived permits either origin (who OBSERVED the defect)
        return "supervisor-derived";
    }
    return null;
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
export function isFindingReproSatisfied(f) {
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
]);
/** `dispositionBy` (§14.10.2). */
export const DISPOSITION_BY_CLOSED_SET = Object.freeze(["orchestrator", "owner"]);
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
export function isMinorOwnerExceptionAccept(findingSeverity, update) {
    return (update.to === "accepted-fix" &&
        findingSeverity === "minor" &&
        update.dispositionBy === "owner" &&
        update.reproRunRef === null);
}
/**
 * Conditional-field check for an update's REQUIRED-nullability
 * (intake-shape level only; transition legality is disposition.ts):
 *  - accepted-fix (severity ≠ minor) ⇒ reproRunRef non-null
 *  - rejected-refuted ⇒ reproRunRef non-null
 *  - closed-residual ⇒ authority non-null
 *  - rejected-duplicate / superseded ⇒ supersedes non-null
 */
export function isUpdateShapeValid(update, findingSeverity) {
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
]);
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
export function isOwnerActOp(v) {
    return typeof v === "string" && OWNER_ACT_OPS_CLOSED_SET.includes(v);
}
/** The cure routes (payload.route — the NDR-u cure route, distinct
 * from the finding's routing `route`). */
export const CURE_ROUTE_CLOSED_SET = Object.freeze([
    "accepted-fix",
    "fresh-finding-cycle",
]);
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
]);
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
]);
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
export const MIXED_CHECK_CODES = Object.freeze([
    "correction-bad-target",
    "correction-ambiguity",
    "correction-severity-decrease",
    "correction-route-mismatch",
    "cure-unknown-act",
]);
/** True iff `code` is a MIXED-class diagnostic (NDR-f). */
export function isMixedCheckCode(code) {
    return MIXED_CHECK_CODES.includes(code);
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
export function checkClassOfRefusalCode(code) {
    // MIXED first (NDR-f v34 D1(a) fold): the four correction codes
    // AND `cure-unknown-act` — the latter's `cureActRef` operand comes
    // from the digest-verified draft bytes while its identity check is
    // resolution against the intake prefix (v28 R5-C20P-5 intake
    // split, TA-1): jointly prefix-AND-bytes, the MIXED shape
    // (G3 round-5 cycle-3 gap CLOSED by owner decision D1(a); was
    // returned UNCLASSIFIED awaiting this schema fold).
    if (isMixedCheckCode(code))
        return "mixed";
    // §14.10.3 (iii): draft-derivative = "mapping/schema conditions
    // that read the draft bytes" — every code below adjudicates the
    // spooled bytes and MUST embed them (R5-C9-2). G2 round-5 cycle-2
    // fold (terra G2-1): `finding-intake-invalid` is a header/schema
    // failure of the spooled finding draft (severity/repro check over
    // header values, §14.10.1) — draft-derivative.
    if (code === "owner-filing-mapping" ||
        code === "malformed-input" ||
        code === "finding-intake-invalid") {
        return "draft-derivative";
    }
    if (code === "owner-filing-draft-drift")
        return "filesystem-observation";
    return null;
}
/** Totality pin (NDR-f/R5-C10-5, strict as of the v34 D1(a) fold —
 * the G3 named-gap exemption is RETIRED: every closed filing-refusal
 * code has a check class). */
export function allRefusalCodesClassified() {
    return FILING_REFUSAL_CODE_CLOSED_SET.every((c) => checkClassOfRefusalCode(c) !== null);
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
]);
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
]);
/** The DAMAGE kinds (refusalRecordId REQUIRED null; class-B exclusion
 * keys on record EXISTENCE for these kinds —
 * disposition-independent, v15 R5-C8-1). */
export const DAMAGE_FAILING_CHECKS = Object.freeze([
    "effect-record",
    "findingRef-artifact",
    "act-payload",
    "readjudication-group",
]);
/** Kinds whose `refiled` disposition outcome is INEXPRESSIBLE
 * (withdrawn-only): a corrupt payload establishes no
 * claim/severity/route (v15 R5-C8-5), a corrupted candidate group
 * establishes no result to replace (v17 R5-C11-3). */
export const WITHDRAWN_ONLY_FAILING_CHECKS = Object.freeze([
    "act-payload",
    "readjudication-group",
]);
/** The v15 R5-C9-4 refusalRecordId nullability rule, isolated. */
export function isFaultRecordNullabilityValid(f) {
    return f.failingCheck === "intake-refusal"
        ? f.refusalRecordId !== null
        : f.refusalRecordId === null;
}
/** nullability: refusal binding present iff intake-refusal + withdrawn */
export function isDispositionRecordRefusalBindingValid(d, faultFailingCheck) {
    const wants = faultFailingCheck === "intake-refusal" && d.outcome === "withdrawn";
    const has = d.refusalRecordId !== null &&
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
]);
/** `runner` — WHO executed the run (§14.12.4; supervisor-authored
 * records only — the record's authority is the supervisor, the
 * runner field says which execution lane produced the result). */
export const REPRO_RUNNER_CLOSED_SET = Object.freeze(["trusted-gate", "supervisor"]);
/** Green-set membership (NDR-s): ONLY `result === "green"` counts;
 * `red` and `not-reproduced` are both non-green (refutation evidence
 * is graded `not-reproduced`, never green). */
export function isGreenOutcome(r) {
    return r === "green";
}
/** The gate nonce wire shape (64 lowercase hex chars = 32 bytes). */
export function isCureGateNonce(v) {
    return isHex64(v);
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
export const ANCESTRY_WITNESS_RESULT_CLOSED_SET = Object.freeze(["ancestor-proper"]);
/** The deterministic settlement id (v26 R5-C18F-2): pure, total —
 * minting it is not a policy decision, it is the wire identity rule
 * (`cure-settlement-<cureActId>`). */
export function cureSettlementId(cureActId) {
    return `cure-settlement-${cureActId}`;
}
/** Witness nullability by route (v28 R5-C20-3), isolated. */
export function isSettlementWitnessValid(s) {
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
]);
/** `pinnedVerdict` — the P(W) adjudication's own verdict recorded
 * separately from the landed outcome (v18 R5-C12-4): `"eligible"` =
 * the pinned-prefix verdict found the effect appendable (the
 * legality gate then decided the landing); `"refused"` = the pinned
 * verdict itself refused (the landed refusal derives from P(W) and
 * binds P(W) per the pinned class of the NDR-d two-class exception). */
export const PINNED_VERDICT_CLOSED_SET = Object.freeze(["eligible", "refused"]);
/** Outcome-dependence nullability (v16 R5-C10-6): applied ⇒
 * findingId non-null + refusalRecordId null; refused ⇒
 * refusalRecordId non-null + findingId null. */
export function isOutcomeDependencyValid(o) {
    return o.outcome === "applied"
        ? o.findingId !== null && o.refusalRecordId === null
        : o.refusalRecordId !== null && o.findingId === null;
}
/** Byte-provenance nullability (NDR-e): `observedSha256` is non-null
 * EXACTLY when `bytesSource === "fresh-spool"`. */
export function isBytesProvenanceValid(o) {
    return o.bytesSource === "fresh-spool"
        ? o.observedSha256 !== null
        : o.observedSha256 === null;
}
/** Pinned-verdict code nullability (v18 R5-C12-4): REQUIRED null on
 * "eligible", REQUIRED non-null on "refused". */
export function isPinnedVerdictValid(o) {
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
export function isOutcomePinnedCombinationValid(o) {
    if (o.outcome !== "applied")
        return true;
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
]);
const CANONICAL_CONDITIONS = [];
/**
 * Register a condition in the canonical list (NDR-q registration
 * interface; exported here, before its consumers, per
 * g1-implementation-mapping step 1 row q). Throws on a duplicate
 * code — registration is exactly-once; returns the frozen entry.
 */
export function registerCondition(c) {
    // Round-6 audit F1 fold: read `code` ONCE (a getter on the input
    // object could otherwise answer the duplicate check with a fresh
    // code and the stored spread with a registered one — snapshot first,
    // check the snapshot, store the snapshot).
    const entry = {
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
export function conditions() {
    return Object.freeze(CANONICAL_CONDITIONS.slice());
}
/** Look up one condition by code (null when unregistered). */
export function conditionByCode(code) {
    return CANONICAL_CONDITIONS.find((c) => c.code === code) ?? null;
}
/** Build an ISOLATED (empty) condition registry for seam tests: a
 * private array plus its view, so the absent/register branch of an
 * emitter is directly observable. Deterministic, no clock, no I/O. */
export function makeIsolatedConditionRegistry() {
    const list = [];
    return {
        view: {
            byCode: (code) => list.find((c) => c.code === code) ?? null,
            register: (c) => {
                if (list.some((x) => x.code === c.code)) {
                    throw new Error(`canonical condition code already registered: ${c.code}`);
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
    text: "r4 chain UNCLEAN — survivor owner-retired-by-withdrawal; each member's OWN route: OPEN member -> this table's ordinary disposition rows, ALREADY-CLOSED member -> owner closed-residual strand citation (NDR-p edge (2) strand (a); §14.12.2 withdrawn-survivor row)",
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
/** `scope-escape-resolution` decision closed enum (§14.14.4). */
export const ESCAPE_DECISION_CLOSED_SET = Object.freeze([
    "accepted-widen",
    "reverted",
    "rescoped",
]);
/** Exclusive class discriminator (C6-F1/C9-F2 class split):
 * "malformed-input" ⇒ parse-or-schema (intakeError REQUIRED, payload
 * null); any other diagnosticCode ⇒ policy (payload + pinned
 * version REQUIRED, intakeError null); a shape violating its class's
 * field partition returns null (malformed, fail closed). */
export function deferralRefusalClassOf(r) {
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
export function truncateToUlid(digestHex) {
    if (!SHA256_HEX_RE.test(digestHex))
        return "";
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
export function derivedFindingIdFor(refusalId) {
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
 * supervisor records (e.g. the §14.12.2 `quiesce-stall` needs-owner
 * record) are valid S5 kinds owned by other sections/steps, and
 * `isRecordKind`/`KIND_TABLE` must NEVER be used to reject them.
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
]);
/** The kind table as a value (closed set membership at runtime; the
 * keys are exactly `RECORD_KIND_CLOSED_SET`). G1 step-1 round-6 fold
 * (audit F2): NULL-PROTOTYPE and FROZEN — a plain object answers
 * `KIND_TABLE["constructor"]` / `["toString"]` with inherited Object
 * members (truthy — a naive `if (KIND_TABLE[v])` membership test
 * would accept them as kinds); with a null prototype ONLY the own
 * kind keys answer, and the freeze makes the table immutable. The
 * test pins both properties. */
export const KIND_TABLE = Object.freeze(Object.assign(Object.create(null), Object.fromEntries(RECORD_KIND_CLOSED_SET.map((k) => [k, true]))));
/** Runtime kind membership. */
export function isRecordKind(v) {
    return RECORD_KIND_CLOSED_SET.includes(v);
}
/**
 * Runtime vocabulary membership helper (NDR-t(1): an unknown value of
 * a closed vocabulary makes the record invalid — the caller refuses
 * the line, never silently drops).
 */
export function inClosedSet(set, v) {
    return set.includes(v);
}
