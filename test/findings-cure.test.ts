/**
 * Step-8 (`cure.ts`) tests — the clause tables B–E of
 * .tre/implement-audit/g1s8cure/plan.md. Test names carry the clause
 * id; vectors named `ndr-u-*` per the g1-implementation-mapping row u.
 * Cycle-1 fold: evidence is PREFIX-BOUND (audit A2), the
 * unverifiable faces are distinct errors (A4), the owed-gate cancel
 * refusal lands (A5), confirmation validation takes the survivor
 * repro OBJECT (F-3), `cureGateOk` is the 3-arg consumer predicate.
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  CureProtocol,
  CureRefusalError,
  AncestryUnverifiableError,
  EvidenceUnverifiableError,
  CureAppendIndeterminateError,
  buildCureIndex,
  parseCommitmentPreimage,
  validateCureConfirmation,
  appendCureAct,
  appendCureCancelAct,
  validateCurePrefixOpVocabulary,
  buildResidualCureSettlement,
  validateCancel,
  pairReEligible,
  cureGateOk,
  type CurePrefixRecord,
  type CureActState,
  type CureAppendIfc,
  type EvidenceContentIfc,
  type AncestryWalkIfc,
  type SettlementDeps,
} from "../src/findings/cure.js";
import { cureSettlementId, OWNER_ACT_OPS_CLOSED_SET, type Repro } from "../src/findings/records.js";
import { validateIntakePrefixOpVocabulary } from "../src/findings/intake.js";
import { digestOf, reproDigestOf } from "../src/findings/fold.js";

/* ======================= test scaffolding =========================== */

const D1 = "a".repeat(64); // reproDigest slot
const D2 = "b".repeat(64); // expectedFixBaseline slot
const D3 = "c".repeat(64); // claimDigest slot
const NONCE = "d".repeat(64);
const REPRO_DEF: Repro = { kind: "probe", command: "true", preFixObserved: "x", postFixExpected: "y" };
const REPRO_DIGEST = reproDigestOf(REPRO_DEF);

const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

const acceptedFixPreimage = (reproDigest = D1, baseline = D2) =>
  JSON.stringify({ route: "accepted-fix", reproDigest, expectedFixBaseline: baseline });
const freshCyclePreimage = (claimDigest = D3, reproDigestOrNull: string | null = null) =>
  JSON.stringify({ route: "fresh-finding-cycle", claimDigest, reproDigestOrNull });
const commitment = (preimage: string) => ({ digest: sha256(preimage), preimage });

const cureAct = (id: string, over: Partial<CurePrefixRecord> = {}, preimage = acceptedFixPreimage()): CurePrefixRecord => ({
  id, kind: "owner-act", op: "residual-cure", ts: 1, episodeId: "ep1",
  payload: { findingId: "F1", survivorId: "S1", route: "accepted-fix", commitment: commitment(preimage) },
  ...over,
});
const gateRec = (id: string, cureActId: string, nonce = NONCE): CurePrefixRecord => ({
  id, kind: "cure-gate", ts: 2, episodeId: "ep1", cureActId, nonce,
});
const cancelRec = (id: string, cureActId: string): CurePrefixRecord => ({
  id, kind: "owner-act", op: "residual-cure-cancel", ts: 3, episodeId: "ep1", payload: { cureActId },
});
const settleRec = (id: string, cureActId: string): CurePrefixRecord => ({
  id, kind: "residual-cure-settlement", ts: 4, episodeId: "ep1", cureActId, route: "accepted-fix", evidenceRef: "R1", ancestryWitness: null,
});
/** The durable DEFINITION finding for gated runs (fold A2 binding). */
const defFinding = (id: string, repro: Repro | null = REPRO_DEF): CurePrefixRecord => ({
  id, kind: "audit-finding", ts: 1, episodeId: "ep1", repro, claimDigest: sha256("claim"), ownerActRef: null, cureActRef: null,
});
/** The durable green gated RUN record (fold A2 binding). */
const runRec = (over: Partial<CurePrefixRecord> = {}): CurePrefixRecord => ({
  id: "R1", kind: "repro-run", ts: 5, episodeId: "ep1",
  findingId: "FD", result: "green", reproDigest: REPRO_DIGEST,
  executedArtifactDigest: "e".repeat(64), runEvidenceRef: "ev://R1", cureGateId: "g1",
  ...over,
});

/** In-memory append sink: durable-on-return = pushed into the shared
 * prefix array BEFORE the call returns (the s5log ack posture). */
function sink(prefix: CurePrefixRecord[], failWith?: Error) {
  const appends: Array<{ kind: string }> = [];
  const api: CureAppendIfc = {
    append(record) {
      if (failWith) throw failWith;
      appends.push(record as { kind: string });
      prefix.push(record as unknown as CurePrefixRecord);
    },
    appendAct(record) {
      if (failWith) throw failWith;
      appends.push(record as { kind: string });
      prefix.push(record as unknown as CurePrefixRecord);
    },
  };
  return { api, appends };
}

/* ================= clause B · the real gate protocol ================ */

const mkProtocol = (prefix: CurePrefixRecord[], append?: CureAppendIfc) =>
  new CureProtocol({ prefix: () => prefix, append: append ?? sink(prefix).api });

test("G-1 owesGate: owed only in the crash window (ndr-u-owed-window)", () => {
  assert.equal(mkProtocol([cureAct("A")]).owesGate("A"), true, "confirmed, no gate → owed");
  assert.equal(mkProtocol([cureAct("A"), gateRec("g1", "A")]).owesGate("A"), false, "gate present → not owed");
  assert.equal(mkProtocol([cureAct("A"), gateRec("g1", "A"), cancelRec("x1", "A")]).owesGate("A"), false, "cancelled → not owed");
  assert.equal(mkProtocol([cureAct("A"), gateRec("g1", "A"), settleRec(cureSettlementId("A"), "A")]).owesGate("A"), false, "settled → not owed");
  assert.throws(() => mkProtocol([cureAct("A")]).owesGate("Z"), (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-unknown-act");
});

test("G-2 completePair: cancelled/settled/gated refusals; honest shapes (ndr-u-complete-pair)", () => {
  const mk = (prefix: CurePrefixRecord[]) => {
    const s = sink(prefix);
    return { p: new CureProtocol({ prefix: () => prefix, append: s.api, mintNonce: () => NONCE }), s };
  };
  { const prefix = [cureAct("A"), gateRec("g1", "A"), cancelRec("x1", "A")] as CurePrefixRecord[];
    const { p, s } = mk(prefix);
    assert.throws(() => p.completePair("A"), (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-already-cancelled");
    assert.equal(s.appends.length, 0, "refusal appends nothing");
  }
  { const prefix = [cureAct("A"), gateRec("g1", "A"), settleRec(cureSettlementId("A"), "A")] as CurePrefixRecord[];
    const { p } = mk(prefix);
    assert.throws(() => p.completePair("A"), (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-already-settled");
  }
  { const prefix = [cureAct("A"), gateRec("g1", "A")] as CurePrefixRecord[];
    const { p } = mk(prefix);
    assert.throws(() => p.completePair("A"), (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-gate-exists");
  }
  const prefix = [cureAct("A")] as CurePrefixRecord[];
  const { p, s } = mk(prefix);
  const g = p.completePair("A");
  assert.equal(g.kind, "cure-gate");
  assert.equal(g.cureActId, "A");
  assert.equal(g.nonce, NONCE);
  assert.equal(g.episodeId, "ep1", "gate inherits the act's episode");
  assert.equal(s.appends.length, 1);
});

test("G-3 one gate per act forever: double-gate prefix refuses every op", () => {
  const prefix = [cureAct("A"), gateRec("g1", "A"), gateRec("g2", "A")] as CurePrefixRecord[];
  const s = sink(prefix);
  const p = new CureProtocol({ prefix: () => prefix, append: s.api });
  assert.throws(() => p.owesGate("A"), (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-gate-exists");
  assert.throws(() => p.completePair("A"), (e: unknown) => e instanceof CureRefusalError);
  assert.equal(s.appends.length, 0);
  // F-2: the refusal is at EVERY protocol entry point, cancel included
  assert.throws(() => validateCancel(prefix, "A"), (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-gate-exists");
});

test("G-5 append-then-dispatch: gateDurable flips only after the durable append", () => {
  const prefix = [cureAct("A")] as CurePrefixRecord[];
  const { api } = sink(prefix);
  const p = new CureProtocol({ prefix: () => prefix, append: api, mintNonce: () => NONCE });
  assert.equal(p.gateDurable("A"), false, "pre-dispatch: not durable");
  p.completePair("A");
  assert.equal(p.gateDurable("A"), true, "post-durable-append: dispatch admissible");
});

test("G-6 failure faces pass through honestly (indeterminate stays indeterminate)", () => {
  const prefix = [cureAct("A")] as CurePrefixRecord[];
  const boom = new CureAppendIndeterminateError("fsync outcome unknown");
  const p = new CureProtocol({ prefix: () => prefix, append: { append() { throw boom; } } });
  assert.throws(() => p.completePair("A"), (e: unknown) => e === boom);
});

test("G-7 cureGateOk: substring over CONTENT, never the reference; unreadable fails closed", () => {
  const reader: EvidenceContentIfc = { content: (ref) => (ref === "ev://here" ? `header…${NONCE}…trailer` : null) };
  assert.equal(cureGateOk({ nonce: NONCE }, "ev://here", reader), true);
  assert.equal(cureGateOk({ nonce: NONCE }, "ev://absent", reader), false, "unreadable content fails closed (consumer default)");
  assert.equal(cureGateOk({ nonce: NONCE }, "ev://ignored", { content: () => "no nonce here" }), false);
  assert.equal(cureGateOk({ nonce: "e".repeat(63) + "f" }, "ev://here", reader), false, "wrong nonce never matches");
  assert.equal(cureGateOk({ nonce: "short" }, "ev://here", { content: () => `contains ${NONCE}` }), false, "non-conforming nonce shape fails closed");
  // the reference string alone NEVER satisfies the predicate
  assert.equal(cureGateOk({ nonce: NONCE }, NONCE, { content: () => "" }), false, "of-refidence: reference is not content");
});

/* ============= clause C · phase-1 confirmation validation ============ */

const noCures = new Map<string, CureActState>();

test("P1-1 commitment pair: digest + closed shape (ndr-u-commitment-shape)", () => {
  const pre = acceptedFixPreimage();
  assert.deepEqual(parseCommitmentPreimage(sha256(pre), pre), { route: "accepted-fix", reproDigest: D1, expectedFixBaseline: D2 });
  assert.equal(parseCommitmentPreimage(D1, pre), null, "digest is not the preimage's sha256");
  assert.equal(parseCommitmentPreimage(sha256(`${pre} `), `${pre} `), null, "whitespace fails canonical equality");
  // extra member / missing member / wrong member order (canonical
  // re-serialization equality is the closed-shape test)
  const extra = JSON.stringify({ route: "accepted-fix", reproDigest: D1, expectedFixBaseline: D2, extra: 1 });
  assert.equal(parseCommitmentPreimage(sha256(extra), extra), null, "extra member refused");
  const reshaped = JSON.stringify({ expectedFixBaseline: D2, route: "accepted-fix", reproDigest: D1 });
  assert.equal(parseCommitmentPreimage(sha256(reshaped), reshaped), null, "reordered keys fall out of the closed shape");
  const shortPre = JSON.stringify({ route: "accepted-fix", reproDigest: D1 });
  assert.equal(parseCommitmentPreimage(sha256(shortPre), shortPre), null, "missing member refused");
  assert.equal(parseCommitmentPreimage(sha256(pre).toUpperCase(), pre), null, "uppercase digest refused");
});

test("P1-2 deterministic reproDigestOrNull rule: survivor REPRO OBJECT binds, digest derived internally (F-3)", () => {
  const mkPayload = (preimage: string) => ({
    findingId: "F1", survivorId: "S1", route: "fresh-finding-cycle" as const,
    commitment: commitment(preimage),
  });
  const pre = freshCyclePreimage(D3, REPRO_DIGEST);
  // machine-checkable survivor: must bind reproDigest(survivorRepro) exactly
  validateCureConfirmation(mkPayload(pre), { survivorRepro: REPRO_DEF, existingCures: noCures });
  assert.throws(
    () => validateCureConfirmation(mkPayload(freshCyclePreimage(D3, D1)), { survivorRepro: REPRO_DEF, existingCures: noCures }),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-repro-binding",
    "wrong digest refused");
  assert.throws(
    () => validateCureConfirmation(mkPayload(freshCyclePreimage(D3, null)), { survivorRepro: REPRO_DEF, existingCures: noCures }),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-repro-binding",
    "machine-checkable survivor but null committed — refused");
  // non-falsifiable survivor: null required, none invented
  validateCureConfirmation(mkPayload(freshCyclePreimage(D3, null)), { survivorRepro: null, existingCures: noCures });
  assert.throws(
    () => validateCureConfirmation(mkPayload(freshCyclePreimage(D3, D1)), { survivorRepro: null, existingCures: noCures }),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-repro-binding",
    "invented digest refused (v27 R5-C19-3)");
  // F-3 discrimination: a digest injected as the survivor would have
  // to be the reproDigest of the passed OBJECT — the object drives:
  const other = { ...REPRO_DEF, command: "false" };
  assert.notEqual(reproDigestOf(other), REPRO_DIGEST);
  assert.throws(
    () => validateCureConfirmation(mkPayload(pre), { survivorRepro: other, existingCures: noCures }),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-repro-binding",
    "committed digest must match the PASSED survivor object's digest");
});

test("P1-3 forked-cure uniqueness on (findingId, survivorId) (ndr-u-forked)", () => {
  const prefix = [cureAct("A")] as CurePrefixRecord[];
  const acts = buildCureIndex(prefix);
  const payload = { findingId: "F1", survivorId: "S1", route: "accepted-fix" as const, commitment: commitment(acceptedFixPreimage()) };
  assert.throws(
    () => validateCureConfirmation(payload, { survivorRepro: null, existingCures: acts }),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-forked");
  // after cancel the pair is re-eligible (clause C-2)
  const afterCancel = buildCureIndex([cureAct("A"), gateRec("g1", "A"), cancelRec("x1", "A")]);
  validateCureConfirmation(payload, { survivorRepro: null, existingCures: afterCancel });
  assert.equal(pairReEligible(afterCancel, "F1", "S1"), true);
  assert.equal(pairReEligible(acts, "F1", "S1"), false);
});

/* ===== A1 · owner-act-channel entry points (§G-Q4 wiring) =========== */

test("A1 appendCureAct: validation runs BEFORE the append; forked same-pair act refused, log untouched", () => {
  const none: Repro = { kind: "none", command: "", preFixObserved: "", postFixExpected: "" };
  const prefix: CurePrefixRecord[] = [cureAct("A"), defFinding("S1", none), defFinding("S2", none), defFinding("S9", none)];
  const s = sink(prefix);
  const deps = { prefix: () => prefix, append: s.api };
  // second live cure for the same pair → refused, nothing appended
  const dupe = cureAct("B");
  assert.throws(
    () => appendCureAct(deps, dupe, { survivorRepro: null }),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-forked");
  assert.equal(s.appends.length, 0, "refusal leaves the log untouched (pre-mutation)");
  assert.equal(prefix.length, 4);
  // a DIFFERENT pair appends fine
  const otherPair: CurePrefixRecord = { ...cureAct("C"), payload: { findingId: "F2", survivorId: "S2", route: "accepted-fix", commitment: cureAct("C").payload as never ? { digest: sha256(acceptedFixPreimage()), preimage: acceptedFixPreimage() } : undefined } as never };
  appendCureAct(deps, otherPair, { survivorRepro: null });
  assert.equal(s.appends.length, 1);
  // malformed commitment refused before append
  const bad: CurePrefixRecord = { id: "D", kind: "owner-act", op: "residual-cure", ts: 1, episodeId: "ep1", payload: { findingId: "F9", survivorId: "S9", route: "accepted-fix", commitment: { digest: "0".repeat(64), preimage: acceptedFixPreimage() } } };
  assert.throws(
    () => appendCureAct(deps, bad, { survivorRepro: null }),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-commitment-digest-mismatch");
  assert.equal(s.appends.length, 1, "still just the one good append");
  // wrong record shape refused
  assert.throws(
    () => appendCureAct(deps, gateRec("gX", "A"), { survivorRepro: null }),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-not-a-cure-act");
});

test("A1 appendCureCancelAct: terminal validated against the live prefix before durability", () => {
  const prefix: CurePrefixRecord[] = [cureAct("A"), gateRec("g1", "A")];
  const s = sink(prefix);
  const deps = { prefix: () => prefix, append: s.api };
  assert.throws(
    () => appendCureCancelAct(deps, cancelRec("x1", "Z"), "Z"),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-unknown-act");
  assert.equal(s.appends.length, 0);
  appendCureCancelAct(deps, cancelRec("x1", "A"), "A"); // gated act cancels fine
  assert.equal(s.appends.length, 1);
  // fold F-4: the validated target must be the RECORD'S OWN target —
  // a cancel naming an owed-gate act may not ride a gated act's check.
  const owedPrefix: CurePrefixRecord[] = [cureAct("A"), gateRec("g1", "A"), cureAct("B")];
  const s2 = sink(owedPrefix);
  assert.throws(
    () => appendCureCancelAct({ prefix: () => owedPrefix, append: s2.api }, cancelRec("x2", "B"), "A"),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-cancel-target-mismatch");
  assert.equal(s2.appends.length, 0, "mismatch refuses pre-mutation (O3 stranding blocked, F-4)");
  const noTarget: CurePrefixRecord = { id: "x3", kind: "owner-act", op: "residual-cure-cancel", ts: 3, episodeId: "ep1", payload: {} };
  assert.throws(
    () => appendCureCancelAct({ prefix: () => owedPrefix, append: s2.api }, noTarget, "A"),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-cancel-malformed");
  assert.equal(s2.appends.length, 0);
});

test("confirmation: non-falsifiable survivor binds null and absent survivor fails closed", () => {
  const none: Repro = { kind: "none", command: "", preFixObserved: "", postFixExpected: "" };
  const preimage = freshCyclePreimage(D3, null);
  const act: CurePrefixRecord = { id: "N", kind: "owner-act", op: "residual-cure", payload: {
    findingId: "F", survivorId: "S", route: "fresh-finding-cycle", commitment: commitment(preimage),
  } };
  const prefix: CurePrefixRecord[] = [defFinding("S", none)];
  const s = sink(prefix);
  appendCureAct({ prefix: () => prefix, append: s.api }, act, { survivorRepro: none });
  assert.equal(s.appends.length, 1);
  const missing: CurePrefixRecord[] = [];
  const sinkMissing = sink(missing);
  assert.throws(() => appendCureAct({ prefix: () => missing, append: sinkMissing.api }, act, { survivorRepro: null }),
    (e: unknown) => e instanceof CureRefusalError && e.code === "cure-repro-binding");
  assert.equal(sinkMissing.appends.length, 0);
  const badPreimage = freshCyclePreimage(D3, reproDigestOf(none));
  assert.throws(() => validateCureConfirmation({ findingId: "F", survivorId: "S", route: "fresh-finding-cycle", commitment: commitment(badPreimage) },
    { survivorRepro: none, existingCures: noCures }), CureRefusalError);
});

test("F-5 confirmation cross-binds the survivor operand to the DURABLE survivor record (P1-2, no invented null)", () => {
  // the survivor finding IS in the validated prefix and carries a
  // machine-checkable repro — passing survivorRepro:null must refuse
  const durableSurvivor: CurePrefixRecord = { id: "S1", kind: "audit-finding", ts: 0, episodeId: "ep1", repro: { ...REPRO_DEF } };
  const prefix: CurePrefixRecord[] = [durableSurvivor];
  const s = sink(prefix);
  const freshPayload = {
    findingId: "F1", survivorId: "S1", route: "fresh-finding-cycle" as const,
    commitment: commitment(freshCyclePreimage(sha256(JSON.stringify({ claim: "c" })), null)),
  };
  const act: CurePrefixRecord = { id: "A", kind: "owner-act", op: "residual-cure", ts: 1, episodeId: "ep1", payload: freshPayload as never };
  assert.throws(
    () => appendCureAct({ prefix: () => prefix, append: s.api }, act, { survivorRepro: null }),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-repro-binding",
    "durable survivor HAS a repro — the committed null is the invented-null face (F-5)");
  assert.equal(s.appends.length, 0);
  // the correct operand (the durable repro) confirms fine
  const actOk: CurePrefixRecord = { ...act, payload: { ...freshPayload, commitment: commitment(freshCyclePreimage(sha256(JSON.stringify({ claim: "c" })), REPRO_DIGEST)) } as never };
  appendCureAct({ prefix: () => prefix, append: s.api }, actOk, { survivorRepro: { ...REPRO_DEF } });
  assert.equal(s.appends.length, 1);
  // forged operand disagreeing with the durable record is refused
  const actForged: CurePrefixRecord = { ...actOk, id: "A2", payload: { ...freshPayload, commitment: commitment(freshCyclePreimage(sha256(JSON.stringify({ claim: "c" })), REPRO_DIGEST)) } as never };
  assert.throws(
    () => appendCureAct({ prefix: () => prefix, append: s.api }, actForged, { survivorRepro: { ...REPRO_DEF, command: "false" } }),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-repro-binding");
});

/* ================ clause C-1 · cancellation validation =============== */

test("C-1 cancel refusals: unknown / already-cancelled / already-settled", () => {
  assert.throws(() => validateCancel([cureAct("A"), gateRec("g1", "A")], "Z"), (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-unknown-act");
  assert.throws(() => validateCancel([cureAct("A"), gateRec("g1", "A"), cancelRec("x1", "A")], "A"), (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-already-cancelled");
  assert.throws(
    () => validateCancel([cureAct("A"), gateRec("g1", "A"), settleRec(cureSettlementId("A"), "A")], "A"),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-already-settled");
});

test("A5 cancel during the owed-gate window is REFUSED (O3: no terminal may strand an owed pair)", () => {
  // crash window: act durable, gate not yet appended
  assert.throws(
    () => validateCancel([cureAct("A")], "A"),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-gate-owed");
  // recovery completes the pair first...
  const prefix: CurePrefixRecord[] = [cureAct("A")];
  const p = new CureProtocol({ prefix: () => prefix, append: sink(prefix).api, mintNonce: () => NONCE });
  p.completePair("A");
  // ...then the cancel validates
  validateCancel(prefix, "A");
});

/* ================== clause D · settlement (accepted-fix) ============= */

function settleHarness(opts: {
  prefix?: CurePrefixRecord[];
  walk?: AncestryWalkIfc;
  content?: string | null;
} = {}) {
  const prefix = opts.prefix ?? [
    cureAct("A", {}, acceptedFixPreimage(REPRO_DIGEST, D2)),
    gateRec("g1", "A"),
    defFinding("FD"),
    runRec(),
  ];
  const s = sink(prefix);
  const deps: SettlementDeps = {
    prefix: () => prefix,
    ancestry: opts.walk ?? { walk: () => "ancestor-proper" },
    evidenceContent: { content: () => (opts.content !== undefined ? opts.content : `log…${NONCE}…`) },
    append: s.api,
    now: () => 42,
  };
  return { deps, s, prefix };
}

const actPre = (preimage: string): CurePrefixRecord =>
  cureAct("A", {}, preimage);

test("P2 happy path accepted-fix: settlement built, verbatim route, witness set (ndr-u-settle-happy)", () => {
  const { deps, s, prefix } = settleHarness();
  const st = buildResidualCureSettlement(deps, { cureActId: "A", evidenceRef: "R1" });
  assert.equal(st.id, cureSettlementId("A"), "deterministic id (P2-1)");
  assert.equal(st.route, "accepted-fix", "route verbatim (P2-2)");
  assert.equal(st.evidenceRef, "R1");
  const run = prefix[3] as CurePrefixRecord;
  assert.deepEqual(st.ancestryWitness, { executedArtifactDigest: run.executedArtifactDigest, expectedFixBaseline: D2, result: "ancestor-proper" });
  assert.equal(s.appends.length, 1);
});

test("P2-9 act-state refusals: unknown / cancelled (vacated id) / settled / ungated", () => {
  const { deps } = settleHarness({ prefix: [] });
  assert.throws(() => buildResidualCureSettlement(deps, { cureActId: "Z", evidenceRef: "R1" }), (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-unknown-act");
  const cancelled = settleHarness({ prefix: [actPre(acceptedFixPreimage(REPRO_DIGEST, D2)), cancelRec("x1", "A")] });
  assert.throws(() => buildResidualCureSettlement(cancelled.deps, { cureActId: "A", evidenceRef: "R1" }), (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-already-cancelled");
  const settled = settleHarness({ prefix: [actPre(acceptedFixPreimage(REPRO_DIGEST, D2)), gateRec("g1", "A"), settleRec(cureSettlementId("A"), "A"), defFinding("FD"), runRec()] });
  assert.throws(() => buildResidualCureSettlement(settled.deps, { cureActId: "A", evidenceRef: "R1" }), (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-already-settled");
  const ungated = settleHarness({ prefix: [actPre(acceptedFixPreimage(REPRO_DIGEST, D2)), defFinding("FD"), runRec()] });
  assert.throws(() => buildResidualCureSettlement(ungated.deps, { cureActId: "A", evidenceRef: "R1" }), (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-settlement-evidence", "ungated act: b3 can never hold (P2-11)");
});

test("F-c5-2 id-occupation: foreign-target settlement squatting A's deterministic id blocks a NEW settlement AND cancel (audit c5)", () => {
  // A semantically-inconsistent prefix: a settlement record AT
  // cureSettlementId('A') whose cureActId names 'B'. buildCureIndex
  // ignores it (index requires id === cureSettlementId(payload)), so
  // before the fold act A looked unsettled — the builder appended a
  // SECOND record at the id and the cancel path let A cancel.
  const squat = settleRec(cureSettlementId("A"), "B"); // id is A's, payload says B
  const h = settleHarness({ prefix: [actPre(acceptedFixPreimage(REPRO_DIGEST, D2)), gateRec("g1", "A"), squat, defFinding("FD"), runRec()] });
  assert.throws(
    () => buildResidualCureSettlement(h.deps, { cureActId: "A", evidenceRef: "R1" }),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-settlement-id-occupied",
    "occupation of the deterministic id refuses the append regardless of payload (P2-1)");
  assert.equal(h.s.appends.length, 0, "nothing appended over an occupied id");
  assert.throws(
    () => validateCancel(h.prefix, "A"),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-already-settled",
    "symmetric face: an occupied id is settled-for-everyone, so cancel refuses (C-1)");
});

test("F-c5-2/c6-1 kind-agnostic occupation: ANY record at the deterministic id blocks settlement AND cancel (audit c6)", () => {
  // a DIFFERENT kind squatting the id (audit c6 finding 1): the
  // kind-filtered check let settlement append over it.
  const squat = { id: cureSettlementId("A"), kind: "audit-finding", ts: 2, episodeId: "ep1", repro: null, claimDigest: sha256("x"), ownerActRef: null, cureActRef: null } as CurePrefixRecord;
  const h = settleHarness({ prefix: [actPre(acceptedFixPreimage(REPRO_DIGEST, D2)), gateRec("g1", "A"), squat, defFinding("FD"), runRec()] });
  assert.throws(
    () => buildResidualCureSettlement(h.deps, { cureActId: "A", evidenceRef: "R1" }),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-settlement-id-occupied",
    "occupation by any kind refuses the append (id space is the guarantee)");
  assert.equal(h.s.appends.length, 0, "nothing appended over an occupied id");
  assert.throws(
    () => validateCancel(h.prefix, "A"),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-already-settled",
    "symmetric: cancel refuses over an occupied id, whoever squats it");
});

test("c6-2 duplicate owner-act identity: malformed prefix refuses EVERYTHING (no terminal-state resurrection)", () => {
  // audit c6 finding 2: cancel A, then a SECOND act record with id A
  // and a fresh gate — last-write-wins used to erase cancelled:true
  // and the settlement sailed through. Now identity collision =
  // malformed: every protocol op refuses.
  const dup = settleHarness({ prefix: [actPre(acceptedFixPreimage(REPRO_DIGEST, D2)), gateRec("g1", "A"), cancelRec("c1", "A"), actPre(acceptedFixPreimage(REPRO_DIGEST, D2)), gateRec("g2", "A"), defFinding("FD"), runRec()] });
  assert.throws(
    () => buildResidualCureSettlement(dup.deps, { cureActId: "A", evidenceRef: "R1" }),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-act-duplicate-identity");
  assert.equal(dup.s.appends.length, 0, "no settlement resurrected from a duplicate identity");
  assert.throws(
    () => validateCancel(dup.prefix, "A"),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-act-duplicate-identity");
});

test("audit c9 F1: duplicate-identity fails CLOSED through the PAIR view — eligibility refuses, new confirmations refuse, the append entry refuses its own id collision", () => {
  // The c6-2 fold covered the direct-op faces; the invisible face was
  // the PAIR view: the index retains only the FIRST payload, so a
  // second act's pair escaped the forked-cure scan and eligibility
  // answered true from an incomplete view. All three faces now refuse.
  const mk = (id: string, f: string, s: string) => cureAct(id, { payload: { findingId: f, survivorId: s, route: "accepted-fix", commitment: commitment(acceptedFixPreimage()) } });
  const dupIndex = buildCureIndex([mk("A", "F1", "S1"), mk("A", "F2", "S2")] as CurePrefixRecord[]);
  assert.equal(dupIndex.get("A")!.duplicateIdentity, true, "precondition: identity collision flagged");
  // face 1: eligibility is NOT decidable on such a view — refuse, never true.
  assert.throws(
    () => pairReEligible(dupIndex, "F2", "S2"),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-act-duplicate-identity",
    "the exact reproduced face: (F2,S2) invisible to the index must NOT answer eligible");
  assert.throws(
    () => pairReEligible(dupIndex, "F9", "S9"),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-act-duplicate-identity",
    "even an unrelated pair refuses — pair visibility is not total on a malformed prefix");
  // face 2: a NEW confirmation against such a live view refuses (P1-3 scan).
  assert.throws(
    () => validateCureConfirmation(
      { findingId: "F9", survivorId: "S9", route: "accepted-fix" as const, commitment: commitment(acceptedFixPreimage()) },
      { survivorRepro: null, existingCures: dupIndex },
    ),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-act-duplicate-identity",
    "no new cure confirms against a prefix whose pair view is incomplete");
  // face 3: the append entry refuses an INCOMING act whose own id
  // collides — the malformedness this very append would create.
  const prefix = [mk("A", "F1", "S1")] as CurePrefixRecord[];
  const { api, appends } = sink(prefix);
  assert.throws(
    () => appendCureAct({ prefix: () => prefix, append: api }, mk("A", "F2", "S2"), { survivorRepro: null }),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-act-duplicate-identity",
    "the entry point refuses to CREATE a duplicate identity");
  assert.equal(appends.length, 0, "refusal pre-mutation: log untouched");
});

test("audit c10 F1: WHOLE-VIEW refusal precedes any pair answer — a matching live act BEFORE the duplicate in insertion order must not answer false/cure-forked from the incomplete view", () => {
  const mk = (id: string, f: string, s: string) => cureAct(id, { payload: { findingId: f, survivorId: s, route: "accepted-fix", commitment: commitment(acceptedFixPreimage()) } });
  // face 1: pairReEligible — a live act matching (N,N) precedes the
  // duplicate; the OLD loop returned false on it before reaching the
  // duplicate. The contract forbids answering EITHER polarity.
  const orderIdx = buildCureIndex([mk("N", "N1", "N2"), mk("A", "F1", "S1"), mk("A", "F2", "S2")] as CurePrefixRecord[]);
  assert.throws(
    () => pairReEligible(orderIdx, "N1", "N2"),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-act-duplicate-identity",
    "matching live act first, duplicate second: refusal, not a false from an incomplete view");
  // face 2: validateCureConfirmation — same ordering used to yield
  // cure-forked (a pair answer) instead of the duplicate refusal.
  assert.throws(
    () => validateCureConfirmation(
      { findingId: "N1", survivorId: "N2", route: "accepted-fix" as const, commitment: commitment(acceptedFixPreimage()) },
      { survivorRepro: null, existingCures: orderIdx },
    ),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-act-duplicate-identity",
    "the refusal contract names the malformedness, not the accidental pair hit");
});

test("audit c10 F2: a CLEAN view paired with a duplicate-bearing prefix refuses — the validator will not trust a view contradicting a prefix it can see", () => {
  const mk = (id: string, f: string, s: string) => cureAct(id, { payload: { findingId: f, survivorId: s, route: "accepted-fix", commitment: commitment(acceptedFixPreimage()) } });
  const none: Repro = { kind: "none", command: "", preFixObserved: "", postFixExpected: "" };
  const dupPrefix = [defFinding("S9", none), mk("A", "F1", "S1"), mk("A", "F2", "S9")] as CurePrefixRecord[];
  // the caller-supplied index is CLEAN (folded from an empty prefix);
  // the prefix it hands alongside carries the duplicate. Old posture:
  // the confirmation for (F2,S9) — the hidden pair — was ACCEPTED.
  assert.throws(
    () => validateCureConfirmation(
      { findingId: "F2", survivorId: "S9", route: "accepted-fix" as const, commitment: commitment(acceptedFixPreimage()) },
      { survivorRepro: null, existingCures: buildCureIndex([]), prefix: dupPrefix, durableSurvivorId: "S9" },
    ),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-act-duplicate-identity",
    "view/prefix contradiction is a caller-contract violation — refuse");
});

test("confirmation derives its pair view from a supplied prefix, not a stale caller index", () => {
  const none: Repro = { kind: "none", command: "", preFixObserved: "", postFixExpected: "" };
  const live = cureAct("A");
  const payload = live.payload as Parameters<typeof validateCureConfirmation>[0];
  const prefix = [defFinding("S1", none), live];
  const opts = { survivorRepro: null, existingCures: buildCureIndex([]), prefix, durableSurvivorId: "S1" };
  assert.throws(() => validateCureConfirmation(payload, opts),
    (e: unknown) => e instanceof CureRefusalError && e.code === "cure-forked");
  // A cancellation in the authoritative prefix restores eligibility.
  const cancelled = [...prefix, cancelRec("C", "A")];
  assert.doesNotThrow(() => validateCureConfirmation(payload, { ...opts, prefix: cancelled }));
  // A caller's stale live view must not block a pair cancelled in the prefix.
  assert.doesNotThrow(() => validateCureConfirmation(payload, { ...opts, prefix: cancelled, existingCures: buildCureIndex(prefix) }));
});

/* ===== A2 · prefix binding (fabricated evidence structurally impossible) == */

test("A2 fabricated run: a caller-side run view absent from the prefix can NEVER settle", () => {
  // audit repro c1: prefix [act A, gate G] and a caller-created green
  // run at 'position 99' — with prefix binding there is no caller view
  // to forge: the run id simply does not resolve.
  const h = settleHarness({ prefix: [actPre(acceptedFixPreimage(REPRO_DIGEST, D2)), gateRec("g1", "A")] });
  assert.throws(
    () => buildResidualCureSettlement(h.deps, { cureActId: "A", evidenceRef: "R-forged" }),
    (e: unknown) => e instanceof CureRefusalError && /validated prefix/.test((e as Error).message));
  assert.equal(h.s.appends.length, 0, "no settlement from a non-durable run");
});

test("A2 run→finding definition binding: recorded digest must re-derive from the finding's repro", () => {
  // finding's repro definition digests elsewhere than the run records
  const h = settleHarness({
    prefix: [
      actPre(acceptedFixPreimage(REPRO_DIGEST, D2)),
      gateRec("g1", "A"),
      defFinding("FD", { ...REPRO_DEF, command: "false" }),
      runRec(),
    ],
  });
  assert.throws(
    () => buildResidualCureSettlement(h.deps, { cureActId: "A", evidenceRef: "R1" }),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-settlement-evidence");
  // run naming no resolvable finding
  const h2 = settleHarness({
    prefix: [
      actPre(acceptedFixPreimage(REPRO_DIGEST, D2)),
      gateRec("g1", "A"),
      runRec({ findingId: "MISSING" }),
    ],
  });
  assert.throws(
    () => buildResidualCureSettlement(h2.deps, { cureActId: "A", evidenceRef: "R1" }),
    (e: unknown) => e instanceof CureRefusalError);
});

test("P2-3 run reproDigest must equal the PREIMAGE reproDigest (definition checked via reproDigestOf)", () => {
  // preimage commits a DIFFERENT reproDigest than the run records
  const h = settleHarness({ prefix: [actPre(acceptedFixPreimage(D1, D2)), gateRec("g1", "A"), defFinding("FD"), runRec()] });
  assert.throws(
    () => buildResidualCureSettlement(h.deps, { cureActId: "A", evidenceRef: "R1" }),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-settlement-evidence");
  // recorded digest diverges from the finding definition (defFinding default matches REPRO_DIGEST)
  const h2 = settleHarness({ prefix: [actPre(acceptedFixPreimage(REPRO_DIGEST, D2)), gateRec("g1", "A"), defFinding("FD"), runRec({ reproDigest: D1 })] });
  assert.throws(
    () => buildResidualCureSettlement(h2.deps, { cureActId: "A", evidenceRef: "R1" }),
    (e: unknown) => e instanceof CureRefusalError);
});

test("P2-4 (b1) ancestry: equal operands refused; unverifiable walk FAILS CLOSED (no settlement, no witness)", () => {
  const h = settleHarness({ prefix: [actPre(acceptedFixPreimage(REPRO_DIGEST, D2)), gateRec("g1", "A"), defFinding("FD"), runRec({ executedArtifactDigest: D2 })] });
  assert.throws(() => buildResidualCureSettlement(h.deps, { cureActId: "A", evidenceRef: "R1" }), (e: unknown) => e instanceof CureRefusalError, "a fix is a change");
  const hf = settleHarness({ prefix: [actPre(acceptedFixPreimage(REPRO_DIGEST, D2)), gateRec("g1", "A"), defFinding("FD"), runRec()], walk: { walk: () => "fail" } });
  assert.throws(
    () => buildResidualCureSettlement(hf.deps, { cureActId: "A", evidenceRef: "R1" }),
    (e: unknown) => e instanceof AncestryUnverifiableError, "distinct error face — NOT a refusal (P2-4)");
  assert.equal(hf.s.appends.length, 0, "no settlement, no witness");
  // A4: a THROWN walk adapter folds into the same unverifiable class
  const hthrow = settleHarness({ prefix: [actPre(acceptedFixPreimage(REPRO_DIGEST, D2)), gateRec("g1", "A"), defFinding("FD"), runRec()], walk: { walk: () => { throw new Error("pruned"); } } });
  assert.throws(
    () => buildResidualCureSettlement(hthrow.deps, { cureActId: "A", evidenceRef: "R1" }),
    (e: unknown) => e instanceof AncestryUnverifiableError, "thrown adapter is the fail-closed face (fold A4)");
  assert.equal(hthrow.s.appends.length, 0);
});

test("P2-5 (b2) log position: a run at/before the act's position is refused; alone insufficient", () => {
  // run BEFORE the act in append order (prefix positions are truth)
  const h = settleHarness({ prefix: [runRec(), actPre(acceptedFixPreimage(REPRO_DIGEST, D2)), gateRec("g1", "A"), defFinding("FD")] });
  assert.throws(
    () => buildResidualCureSettlement(h.deps, { cureActId: "A", evidenceRef: "R1" }),
    (e: unknown) => e instanceof CureRefusalError && /strictly after/.test((e as Error).message));
  // alone insufficient: b2 holds but b3 fails (no gate on the run)
  const h2 = settleHarness({ prefix: [actPre(acceptedFixPreimage(REPRO_DIGEST, D2)), gateRec("g1", "A"), defFinding("FD"), runRec({ cureGateId: null })] });
  assert.throws(
    () => buildResidualCureSettlement(h2.deps, { cureActId: "A", evidenceRef: "R1" }),
    (e: unknown) => e instanceof CureRefusalError && /gate/i.test((e as Error).message), "b3 required (P2-7)");
});

test("A6 defense-in-depth: a run that precedes its OWN gate never settles (O2 re-check)", () => {
  // scanner-rejected shape; the builder refuses it too: run between act and gate
  const h = settleHarness({
    prefix: [
      actPre(acceptedFixPreimage(REPRO_DIGEST, D2)),
      runRec(),
      gateRec("g1", "A"),
      defFinding("FD"),
    ],
  });
  assert.throws(
    () => buildResidualCureSettlement(h.deps, { cureActId: "A", evidenceRef: "R1" }),
    (e: unknown) => e instanceof CureRefusalError && /its cure-gate/.test((e as Error).message));
});

test("P2-6 (b3): gate must be THIS act's gate AND nonce in durable content; content-vs-reference discrimination", () => {
  const h = settleHarness();
  const gated = (gateId: string | null): CurePrefixRecord => runRec({ cureGateId: gateId });
  // NOTE: fresh harness instances per vector (prefix is mutated by appends)
  const hOther = settleHarness({ prefix: [actPre(acceptedFixPreimage(REPRO_DIGEST, D2)), gateRec("g1", "A"), defFinding("FD"), gated("other-gate")] });
  assert.throws(() => buildResidualCureSettlement(hOther.deps, { cureActId: "A", evidenceRef: "R1" }), (e: unknown) => e instanceof CureRefusalError, "naming another gate refused");
  // nonce missing from (readable) content though the gate id is echoed → REFUSAL
  const h2 = settleHarness({ content: "no nonce in this content" });
  assert.throws(() => buildResidualCureSettlement(h2.deps, { cureActId: "A", evidenceRef: "R1" }), (e: unknown) => e instanceof CureRefusalError, "cureGateOk over content (G-7)");
});

test("A4 unreadable evidence content is the UNVERIFIABLE face — never a refusal", () => {
  const h3 = settleHarness({ content: null });
  assert.throws(
    () => buildResidualCureSettlement(h3.deps, { cureActId: "A", evidenceRef: "R1" }),
    (e: unknown) => e instanceof EvidenceUnverifiableError, "we-could-not-look ≠ the evidence is wrong");
  assert.equal(h3.s.appends.length, 0, "fail closed: no settlement");
  assert.equal(buildCureIndex(h3.prefix).get("A")?.settled, undefined === true ? true : false, "act stays unsettled (owed by evidence)");
});

test("A3 no content override input: SettlementBuildInput is ids-only (compile-time + behavior)", () => {
  // The input carries ONLY {cureActId, evidenceRef} — an override is
  // not a member; the ONLY content path is the injected reader.
  const h = settleHarness({ content: null });
  const input: { cureActId: string; evidenceRef: string } = { cureActId: "A", evidenceRef: "R1" };
  assert.throws(() => buildResidualCureSettlement(h.deps, input), EvidenceUnverifiableError, "reader says unreadable → unverifiable, nothing else can answer for it");
});

test("F-6 a THROWN evidence-content reader folds into EvidenceUnverifiableError (never an untyped escape)", () => {
  const prefix = [actPre(acceptedFixPreimage(REPRO_DIGEST, D2)), gateRec("g1", "A"), defFinding("FD"), runRec()];
  const s = sink(prefix);
  const deps: SettlementDeps = {
    prefix: () => prefix,
    ancestry: { walk: () => "ancestor-proper" },
    evidenceContent: { content: () => { throw new Error("EIO"); } },
    append: s.api,
    now: () => 42,
  };
  assert.throws(
    () => buildResidualCureSettlement(deps, { cureActId: "A", evidenceRef: "R1" }),
    (e: unknown) => e instanceof EvidenceUnverifiableError, "a failed READ is UNKNOWN, not a plain Error escape (F-6)");
  assert.equal(s.appends.length, 0);
});

test("F-7 prefix-decidable refusals take PRECEDENCE over fallible external calls (no masking)", () => {
  // wrong-gate run (b3 identity, prefix-decidable NO) + a walk that
  // would FAIL: the policy refusal must surface, not the transient.
  const h = settleHarness({
    prefix: [actPre(acceptedFixPreimage(REPRO_DIGEST, D2)), gateRec("g1", "A"), defFinding("FD"), runRec({ cureGateId: "wrong" })],
    walk: { walk: () => "fail" },
  });
  assert.throws(
    () => buildResidualCureSettlement(h.deps, { cureActId: "A", evidenceRef: "R1" }),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-settlement-evidence",
    "a decidable NO is never laundered into a transient (F-7)");
  // and with a THROWING reader too: identity refusal before the read
  const prefix2 = [actPre(acceptedFixPreimage(REPRO_DIGEST, D2)), gateRec("g1", "A"), defFinding("FD"), runRec({ cureGateId: "wrong" })];
  const s2 = sink(prefix2);
  const deps2: SettlementDeps = {
    prefix: () => prefix2,
    ancestry: { walk: () => "ancestor-proper" },
    evidenceContent: { content: () => { throw new Error("EIO"); } },
    append: s2.api,
    now: () => 42,
  };
  assert.throws(
    () => buildResidualCureSettlement(deps2, { cureActId: "A", evidenceRef: "R1" }),
    (e: unknown) => e instanceof CureRefusalError, "wrong gate refuses before the reader is even consulted (F-7)");
});

test("P2-7 three conjuncts: ancestry alone and position alone are each NOT sufficient", () => {
  // b1+b2 hold, b3 (gate identity) missing → refused even with a perfect walk
  const h = settleHarness({ prefix: [actPre(acceptedFixPreimage(REPRO_DIGEST, D2)), gateRec("g1", "A"), defFinding("FD"), runRec({ cureGateId: null })] });
  assert.throws(() => buildResidualCureSettlement(h.deps, { cureActId: "A", evidenceRef: "R1" }), CureRefusalError);
  // b2+b3 hold, b1 walk fails → AncestryUnverifiable (fail closed), never a settlement
  const hf = settleHarness({ walk: { walk: () => "fail" } });
  assert.throws(() => buildResidualCureSettlement(hf.deps, { cureActId: "A", evidenceRef: "R1" }), AncestryUnverifiableError);
});

test("P2-11 non-green evidence: no settlement, pair stays unsettled", () => {
  const h = settleHarness({ prefix: [actPre(acceptedFixPreimage(REPRO_DIGEST, D2)), gateRec("g1", "A"), defFinding("FD"), runRec({ result: "red" })] });
  assert.throws(() => buildResidualCureSettlement(h.deps, { cureActId: "A", evidenceRef: "R1" }), (e: unknown) => e instanceof CureRefusalError);
  assert.equal(h.s.appends.length, 0);
  assert.equal(buildCureIndex(h.prefix).get("A")?.settled, false, "still owed — evidence, never supervisor effort");
});

/* ============ clause D · fresh-finding-cycle settlement ============== */

function freshHarness(opts: { reproDigestOrNull?: string | null } = {}) {
  const rdn = opts.reproDigestOrNull === undefined ? null : opts.reproDigestOrNull;
  const claimObject = { claim: "c" };
  const claimD = digestOf(claimObject);
  // durable filing: the audit-filing ACT + the filed FINDING record
  // (the finding's ownerActRef binds the act — fold A2)
  const prefix: CurePrefixRecord[] = [
    { ...cureAct("A", {}), payload: { findingId: "F1", survivorId: "S1", route: "fresh-finding-cycle", commitment: commitment(freshCyclePreimage(claimD, rdn)) } },
    gateRec("g1", "A"),
    { id: "AF1", kind: "owner-act", op: "audit-filing", ts: 2, episodeId: "ep1", payload: {} },
    { id: "F2", kind: "audit-finding", ts: 3, episodeId: "ep1", claimDigest: claimD, claim: JSON.stringify(claimObject), ownerActRef: "AF1", cureActRef: "A", repro: rdn === null ? null : { ...REPRO_DEF } },
  ];
  const s = sink(prefix);
  const deps: SettlementDeps = {
    prefix: () => prefix,
    ancestry: { walk: () => "fail" }, // must NEVER be consulted on this route
    evidenceContent: { content: () => null }, // never consulted
    append: s.api,
  };
  return { deps, s, prefix, claimObject, claimD };
}

test("P2-8 fresh-finding-cycle happy path; witness NULL for this route", () => {
  const h = freshHarness();
  const st = buildResidualCureSettlement(h.deps, { cureActId: "A", evidenceRef: "F2" });
  assert.equal(st.route, "fresh-finding-cycle");
  assert.equal(st.ancestryWitness, null, "v28 R5-C20-3");
  assert.equal(st.evidenceRef, "F2");
});

test("P2-8 counterexample closed: claim-matching finding with UNRELATED repro refused", () => {
  const h = freshHarness({ reproDigestOrNull: REPRO_DIGEST });
  // filed finding repro digests elsewhere — committed digest unbound
  const h1 = freshHarness({ reproDigestOrNull: REPRO_DIGEST });
  const idx = h1.prefix.findIndex((r) => r.id === "F2");
  h1.prefix[idx] = { ...h1.prefix[idx] as CurePrefixRecord, repro: { ...REPRO_DEF, command: "false" } };
  assert.throws(
    () => buildResidualCureSettlement(h1.deps, { cureActId: "A", evidenceRef: "F2" }),
    (e: unknown) => e instanceof CureRefusalError, "non-null reproDigestOrNull requires the finding repro to re-digest to it");
  const h2 = freshHarness({ reproDigestOrNull: REPRO_DIGEST });
  const idx2 = h2.prefix.findIndex((r) => r.id === "F2");
  h2.prefix[idx2] = { ...h2.prefix[idx2] as CurePrefixRecord, repro: null };
  assert.throws(
    () => buildResidualCureSettlement(h2.deps, { cureActId: "A", evidenceRef: "F2" }),
    (e: unknown) => e instanceof CureRefusalError, "null finding repro cannot bind a committed digest");
  const ok = buildResidualCureSettlement(h.deps, { cureActId: "A", evidenceRef: "F2" });
  assert.equal(ok.route, "fresh-finding-cycle");
});

test("P2-8 filing refusals: no ownerActRef / act mismatch / cureActRef mismatch / claim mismatch", () => {
  const h = freshHarness();
  const mut = (patch: Partial<CurePrefixRecord>) => {
    const h2 = freshHarness();
    const i = h2.prefix.findIndex((r) => r.id === "F2");
    h2.prefix[i] = { ...h2.prefix[i] as CurePrefixRecord, ...patch };
    return h2;
  };
  assert.throws(() => buildResidualCureSettlement(mut({ ownerActRef: null }).deps, { cureActId: "A", evidenceRef: "F2" }), (e: unknown) => e instanceof CureRefusalError, "no filing act to bind");
  assert.throws(() => buildResidualCureSettlement(mut({ ownerActRef: "MISSING" }).deps, { cureActId: "A", evidenceRef: "F2" }), (e: unknown) => e instanceof CureRefusalError, "act does not resolve");
  assert.throws(() => buildResidualCureSettlement(mut({ cureActRef: null }).deps, { cureActId: "A", evidenceRef: "F2" }), (e: unknown) => e instanceof CureRefusalError, "cureActRef null");
  assert.throws(() => buildResidualCureSettlement(mut({ cureActRef: "OTHER" }).deps, { cureActId: "A", evidenceRef: "F2" }), (e: unknown) => e instanceof CureRefusalError, "cureActRef names another act");
  assert.throws(() => buildResidualCureSettlement(mut({ claimDigest: D1 }).deps, { cureActId: "A", evidenceRef: "F2" }), (e: unknown) => e instanceof CureRefusalError, "claim digest mismatch");
  // A2: the evidence finding must be DURABLE in the prefix
  assert.throws(() => buildResidualCureSettlement(h.deps, { cureActId: "A", evidenceRef: "F-forged" }), (e: unknown) => e instanceof CureRefusalError && /validated prefix/.test((e as Error).message));
});

test("P2-5 analog fresh route: filing act at/before the cure act refused", () => {
  // filing act appended BEFORE the cure act
  const h = freshHarness();
  const rec = h.prefix.find((r) => r.id === "AF1") as CurePrefixRecord;
  const clone: CurePrefixRecord[] = [rec, ...h.prefix.filter((r) => r.id !== "AF1")];
  const h2 = freshHarness();
  h2.prefix.length = 0;
  h2.prefix.push(...clone);
  assert.throws(() => buildResidualCureSettlement(h2.deps, { cureActId: "A", evidenceRef: "F2" }), (e: unknown) => e instanceof CureRefusalError && /strictly after/.test((e as Error).message));
});

/* ============== X-3 · TA marker enforcement sites ==================== */

test("X-3 TA markers sit at the cure.ts enforcement sites", () => {
  const candidates = ["../../src/findings/cure.ts", "../src/findings/cure.ts"];
  let src = "";
  for (const c of candidates) {
    try { src = readFileSync(fileURLToPath(new URL(c, import.meta.url)), "utf8"); break; } catch { /* try next */ }
  }
  assert.ok(src.length > 0, "cure.ts source readable");
  const markerSites = (m: string) => src.split(`// ${m}`).length - 1;
  assert.ok(markerSites("TA-2") >= 2, "TA-2: mint site + echo-verification site");
  assert.ok(markerSites("TA-3") >= 1, "TA-3: the once-per-settlement git walk site");
  assert.ok(markerSites("TA-4") >= 1, "TA-4: the commitment re-check site");
  assert.ok(markerSites("TA-5") >= 1, "TA-5: the dispatch-gate / complete-the-pair sites");
});

/* ============ closed-set fold c15 · owner-act op vocabulary ========== */

test("c15 F1: buildCureIndex refuses a prefix carrying an out-of-set owner-act op — never skipped", () => {
  // The integration milestone named by audit cycles c11-c14: an
  // owner-act whose op falls outside OWNER_ACT_OPS_CLOSED_SET makes
  // the WHOLE prefix malformed at the cure boundary. The fold is
  // fail-closed: skipping the record would let an unnameable op
  // launder cure effect (a payload-bearing act indexing as NO act
  // while its cancel sibling folds against the real one).
  const bogus = (op: unknown): CurePrefixRecord => ({
    id: "X1", kind: "owner-act", op, ts: 1, episodeId: "ep1", payload: {},
  } as unknown as CurePrefixRecord);
  for (const op of ["RESIDUAL-CURE", " residual-cure", "residual-cure ", null, 123, "", "audit-filing-2"]) {
    assert.throws(
      () => buildCureIndex([cureAct("A"), bogus(op)] as CurePrefixRecord[]),
      (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-owner-act-op-out-of-set",
      `op ${JSON.stringify(op)} (case/whitespace/typed lookalike) must refuse the whole prefix`,
    );
  }
  // EVERY member of the closed set still folds cleanly (the gate is
  // the set, not a hand-picked subset of it).
  for (const op of OWNER_ACT_OPS_CLOSED_SET) {
    buildCureIndex([bogus(op)] as CurePrefixRecord[]); // must NOT throw
  }
});

test("c22 (fold c22): the cure gate's message construction is TOTAL — an unserializable operand never swaps the typed refusal for a TypeError (the c17-F2 class at the cure boundary)", () => {
  // The c17 fold made the INTAKE gate's formatter total (showOperand)
  // but the cure gate still interpolated JSON.stringify(r.op) /
  // String(r.id) directly: a live-object view (buildCureIndex takes
  // typed records, not JSON lines) carrying op: 10n threw
  // "Do not know how to serialize a BigInt" from the MESSAGE,
  // replacing the CureRefusalError. Shared-formatter fold; the
  // recovery scan's line-parse operands cannot produce such values
  // today (JSON-only) — formatter shared there defensively.
  const junk = (op: unknown, id?: unknown): CurePrefixRecord => ({
    id: id ?? "X1", kind: "owner-act", op, ts: 1, episodeId: "ep1", payload: {},
  } as unknown as CurePrefixRecord);
  const circ: any = { kind: "owner-act", id: "X2", ts: 1 }; circ.self = circ; circ.op = circ;
  const evilId = { kind: "owner-act", id: 10n, ts: 1, op: "RESIDUAL-CURE", payload: {} };
  for (const rec of [junk(10n), junk(Symbol("s") as unknown as undefined), circ, evilId]) {
    assert.throws(
      () => buildCureIndex([rec as CurePrefixRecord]),
      (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-owner-act-op-out-of-set",
      `operand ${typeof rec} must still produce the TYPED refusal, not a formatter error`,
    );
  }
});

test("c22 F1+F2 (fold c22-c): append faces read ONE prefix snapshot; a kind/op read that throws fails closed as the typed refusal", () => {
  // (F2, Medium conditional) audit c22: appendCureAct called
  // deps.prefix() six times (gate, c9-F1 scan, index, confirmation)
  // — a divergent-view supplier let the gate validate one view while
  // the scan answered from another (clean-first/junk-second: the junk
  // was skipped and the act APPENDED). Fold: ONE snapshot per
  // invocation. Pin both the FIRST-view gate (a junk-bearing first
  // view refuses typed no matter what later views would say) and the
  // single-read semantics (prefix() consulted exactly once — the
  // gate and every downstream decision consume the same view).
  const junk = { id: "X1", kind: "owner-act", op: "founding-disposition", ts: 1, episodeId: "ep1", payload: {} } as unknown as CurePrefixRecord;
  const mk = (id: string) => cureAct(id, { payload: { findingId: "F1", survivorId: "S1", route: "accepted-fix", commitment: commitment(acceptedFixPreimage()) } });
  const cleanView = [mk("A")] as CurePrefixRecord[];
  let calls = 0;
  const views: CurePrefixRecord[][] = [[junk, mk("A")], cleanView, cleanView, cleanView, cleanView, cleanView];
  const s = sink(views[0]!);
  assert.throws(
    () => appendCureAct({ prefix: () => views[Math.min(calls++, views.length - 1)] ?? cleanView, append: s.api }, mk("B"), { survivorRepro: null }),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-owner-act-op-out-of-set",
    "the FIRST view is THE view: junk in it refuses typed even though later views are clean",
  );
  assert.equal(calls, 1, "exactly one prefix() read — no mixed-view decisions (fold c22)");
  assert.equal(s.appends.length, 0);
  // cancel face, same pin
  let calls2 = 0;
  const cancel = cancelRec("x1", "A");
  const views2: CurePrefixRecord[][] = [[junk], [cureAct("A"), gateRec("g1", "A")]];
  const s2 = sink(views2[0]!);
  assert.throws(
    () => appendCureCancelAct({ prefix: () => views2[Math.min(calls2++, views2.length - 1)] ?? ([cureAct("A"), gateRec("g1", "A")] as CurePrefixRecord[]), append: s2.api }, cancel, "A"),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-owner-act-op-out-of-set",
    "cancel entry: first-view junk refuses typed",
  );
  assert.equal(calls2, 1, "one snapshot on the cancel face too");
  // (F1, Low) a kind/op READ that throws (in-memory accessor record)
  // fails closed with the typed refusal instead of the getter's raw
  // error — gate and index face both.
  const evil: any = { id: "X2", kind: "owner-act", ts: 1 };
  Object.defineProperty(evil, "op", { get() { throw new Error("boom"); } });
  assert.throws(
    () => buildCureIndex([evil as CurePrefixRecord]),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-owner-act-op-out-of-set",
    "throwing kind/op read must produce the typed CureRefusalError, not Error('boom')",
  );
  const evilPrefix = [evil] as CurePrefixRecord[];
  assert.throws(
    () => appendCureAct({ prefix: () => evilPrefix, append: sink(evilPrefix).api }, mk("B"), { survivorRepro: null }),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-owner-act-op-out-of-set",
    "append entry: same fail-closed on the throwing read",
  );
  // audit c23 fold: `id` is NOT part of the gate decision — a
  // record with a VALID op passes even when its id read throws
  // (the c22-c fold eagerly rendered id and false-refused; c23
  // moved the id render onto the refusal path only). A junk-op
  // record whose id read ALSO throws still refuses typed with the
  // defensive placeholder.
  const validButEvilId: any = { kind: "owner-act", ts: 1 };
  Object.defineProperty(validButEvilId, "op", { value: "residual-cure" });
  Object.defineProperty(validButEvilId, "id", { get() { throw new Error("id boom"); } });
  validateCurePrefixOpVocabulary([validButEvilId as CurePrefixRecord]); // must NOT throw
  validateIntakePrefixOpVocabulary([validButEvilId]); // intake face: same
  const junkAndEvilId: any = { kind: "owner-act" };
  Object.defineProperty(junkAndEvilId, "op", { value: "founding-disposition" });
  Object.defineProperty(junkAndEvilId, "id", { get() { throw new Error("id boom"); } });
  assert.throws(
    () => validateCurePrefixOpVocabulary([junkAndEvilId as CurePrefixRecord]),
    (e: unknown) => {
      const err = e as CureRefusalError;
      return err instanceof CureRefusalError && err.code === "cure-owner-act-op-out-of-set" && err.message.includes("<unprintable:read-throws>");
    },
    "junk op + throwing id: typed refusal with the defensive id placeholder",
  );
});

test("c15 F1 faces: every prefix-consuming entry point refuses before answering", () => {
  const junk = (id: string): CurePrefixRecord => ({
    id, kind: "owner-act", op: "founding-disposition", ts: 1, episodeId: "ep1", payload: {},
  } as unknown as CurePrefixRecord);
  const isOpRefusal = (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-owner-act-op-out-of-set";
  // face 1: validateCancel — the junk sits AFTER a live gated act, so
  // the OLD index answered the cancel from an incomplete view.
  const p1 = [cureAct("A"), gateRec("g1", "A"), junk("X1")];
  assert.throws(() => validateCancel(p1, "A"), isOpRefusal, "validateCancel refuses the malformed prefix");
  // face 2: pairReEligible over an index built from a junk-free
  // prefix answers normally (live pair → false, free pair → true);
  // with the junk the INDEX BUILD itself refuses.
  assert.equal(pairReEligible(buildCureIndex([cureAct("A")]), "F1", "S1"), false, "clean baseline: live pair is not eligible");
  assert.equal(pairReEligible(buildCureIndex([cureAct("A")]), "F9", "S9"), true, "clean baseline: free pair is eligible");
  assert.throws(() => buildCureIndex([cureAct("A"), junk("X1")]), isOpRefusal);
  // face 3: confirmation with a supplied prefix — the view/prefix
  // pair is checked even when the caller supplies a clean index.
  assert.throws(
    () => validateCureConfirmation(
      { findingId: "F1", survivorId: "S1", route: "accepted-fix" as const, commitment: commitment(acceptedFixPreimage()) },
      { survivorRepro: null, existingCures: buildCureIndex([]), prefix: [defFinding("S1"), junk("X1")], durableSurvivorId: "S1" },
    ),
    isOpRefusal,
    "a junk-bearing prefix outranks the supplied clean view",
  );
  // face 4: the settlement protocol — prefix-derived, refuses.
  const settle = settleHarness({ prefix: [actPre(acceptedFixPreimage(REPRO_DIGEST, D2)), gateRec("g1", "A"), defFinding("FD"), runRec(), junk("X1")] });
  assert.throws(() => buildResidualCureSettlement(settle.deps, { cureActId: "A", evidenceRef: "R1" }), isOpRefusal);
  assert.equal(settle.s.appends.length, 0, "refusal pre-mutation: log untouched");
  // face 5: the append entry point — appending to a junk-bearing
  // live prefix refuses (the validation runs buildCureIndex).
  const p5 = [cureAct("B", { payload: { findingId: "F9", survivorId: "S9", route: "accepted-fix", commitment: commitment(acceptedFixPreimage()) } }), junk("X1")];
  const { api, appends } = sink(p5);
  assert.throws(
    () => appendCureAct({ prefix: () => p5, append: api }, cureAct("C", { payload: { findingId: "F8", survivorId: "S8", route: "accepted-fix", commitment: commitment(acceptedFixPreimage()) } }), { survivorRepro: null }),
    isOpRefusal,
    "the append entry refuses to extend a malformed prefix",
  );
  assert.equal(appends.length, 0, "no append into a malformed prefix");
});

test("c20 F1 (fold c20-c): the vocabulary gate OUTRANKS the c9-F1 duplicate-identity scan at the append entry — a colliding incoming act against a junk-bearing prefix refuses typed, never with the duplicate refusal", () => {
  // audit c20 reproduced: prefix [junk-op act, real residual-cure A]
  // + incoming act with id A. The c9-F1 scan reads r.op BEFORE the
  // gate used to run, so the malformed prefix ANSWERED the scan and
  // produced `cure-act-duplicate-identity` instead of rejecting the
  // vocabulary. Posture: an unnameable prefix is malformed for EVERY
  // decision — the gate runs at the entry point first.
  const junk = { id: "X1", kind: "owner-act", op: "founding-disposition", ts: 1, episodeId: "ep1", payload: {} } as unknown as CurePrefixRecord;
  const mk = (id: string) => cureAct(id, { payload: { findingId: "F1", survivorId: "S1", route: "accepted-fix", commitment: commitment(acceptedFixPreimage()) } });
  const p = [junk, mk("A")] as CurePrefixRecord[];
  const { api, appends } = sink(p);
  assert.throws(
    () => appendCureAct({ prefix: () => p, append: api }, mk("A"), { survivorRepro: null }),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-owner-act-op-out-of-set",
    "the vocabulary refusal outranks the collision the malformed prefix would have answered",
  );
  assert.equal(appends.length, 0, "refusal pre-mutation: log untouched");
  // control: WITHOUT the junk the collision still refuses as c9-F1
  // designed (the fold closes precedence, not the duplicate check).
  const pClean = [mk("A")] as CurePrefixRecord[];
  const c = sink(pClean);
  assert.throws(
    () => appendCureAct({ prefix: () => pClean, append: c.api }, mk("A"), { survivorRepro: null }),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-act-duplicate-identity",
    "the c9-F1 duplicate-identity refusal survives on a clean prefix",
  );
  // symmetric face: appendCureCancelAct against a junk-bearing
  // prefix refuses typed even when the cancel's own shape is valid.
  const p2 = [cureAct("A"), gateRec("g1", "A"), junk] as CurePrefixRecord[];
  const s2 = sink(p2);
  assert.throws(
    () => appendCureCancelAct({ prefix: () => p2, append: s2.api }, cancelRec("x1", "A"), "A"),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-owner-act-op-out-of-set",
    "the cancel entry point is gated before its prefix-derived target validation",
  );
  assert.equal(s2.appends.length, 0, "no terminal appended into a malformed prefix");
});
