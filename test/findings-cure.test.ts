/**
 * Step-8 (`cure.ts`) tests — the clause tables B–E of
 * .tre/implement-audit/g1s8cure/plan.md. Test names carry the clause
 * id; vectors named `ndr-u-*` per the g1-implementation-mapping row u.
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
  CureAppendIndeterminateError,
  buildCureIndex,
  parseCommitmentPreimage,
  validateCureConfirmation,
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
import { cureSettlementId } from "../src/findings/records.js";
import { digestOf, reproDigestOf } from "../src/findings/fold.js";

/* ======================= test scaffolding =========================== */

const D1 = "a".repeat(64); // reproDigest slot
const D2 = "b".repeat(64); // expectedFixBaseline slot
const D3 = "c".repeat(64); // claimDigest slot
const NONCE = "d".repeat(64);
const REPRO_DEF = { kind: "probe", command: "true", preFixObserved: "x", postFixExpected: "y" };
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
  };
  return { api, appends };
}

/* ================= clause B · the real gate protocol ================ */

test("G-1 owesGate: owed only in the crash window (ndr-u-owed-window)", () => {
  const mk = (prefix: CurePrefixRecord[]) =>
    new CureProtocol({ prefix: () => prefix, append: sink(prefix).api });

  assert.equal(mk([cureAct("A")]).owesGate("A"), true, "confirmed, no gate → owed");
  assert.equal(mk([cureAct("A"), gateRec("g1", "A")]).owesGate("A"), false, "gate present → not owed");
  assert.equal(mk([cureAct("A"), cancelRec("x1", "A")]).owesGate("A"), false, "cancelled → not owed");
  assert.equal(mk([cureAct("A"), settleRec(cureSettlementId("A"), "A"), gateRec("g1", "A")]).owesGate("A"), false, "settled → not owed");
  assert.throws(() => mk([cureAct("A")]).owesGate("Z"), (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-unknown-act");
});

test("G-2 completePair: cancelled/settled/gated refusals; honest shapes (ndr-u-complete-pair)", () => {
  const mk = (prefix: CurePrefixRecord[]) => {
    const s = sink(prefix);
    return { p: new CureProtocol({ prefix: () => prefix, append: s.api, mintNonce: () => NONCE }), s };
  };
  { const { prefix } = { prefix: [cureAct("A"), cancelRec("x1", "A")] as CurePrefixRecord[] };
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

test("G-7 cureGateOk: substring over CONTENT, never the reference; lost/unreadable fails closed", () => {
  const reader: EvidenceContentIfc = { content: (ref) => (ref === "ev://here" ? `header…${NONCE}…trailer` : null) };
  assert.equal(cureGateOk({ nonce: NONCE }, null, reader, "ev://here"), true);
  assert.equal(cureGateOk({ nonce: NONCE }, null, reader, "ev://absent"), false, "unreadable content fails closed");
  assert.equal(cureGateOk({ nonce: NONCE }, "no nonce here", reader, "ev://ignored"), false);
  assert.equal(cureGateOk({ nonce: "e".repeat(63) + "f" }, "content without that nonce", reader, "ev://here"), false, "wrong nonce never matches");
  assert.equal(cureGateOk({ nonce: "short" }, `contains ${NONCE}`, reader, "ev://here"), false, "non-conforming nonce shape fails closed");
  // the reference string alone NEVER satisfies the predicate
  assert.equal(cureGateOk({ nonce: NONCE }, "", { content: () => "" }, NONCE), false, "of-refidence: reference is not content");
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

test("P1-2 deterministic reproDigestOrNull rule: bind exactly or bind null (both branches)", () => {
  const mkPayload = (preimage: string) => ({
    findingId: "F1", survivorId: "S1", route: "fresh-finding-cycle" as const,
    commitment: commitment(preimage),
  });
  const pre = freshCyclePreimage(D3, REPRO_DIGEST);
  // machine-checkable survivor: must bind it exactly
  validateCureConfirmation(mkPayload(pre), { survivorReproDigest: REPRO_DIGEST, existingCures: noCures });
  assert.throws(
    () => validateCureConfirmation(mkPayload(freshCyclePreimage(D3, D1)), { survivorReproDigest: REPRO_DIGEST, existingCures: noCures }),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-repro-binding",
    "wrong digest refused");
  assert.throws(
    () => validateCureConfirmation(mkPayload(freshCyclePreimage(D3, null)), { survivorReproDigest: REPRO_DIGEST, existingCures: noCures }),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-repro-binding",
    "machine-checkable survivor but null committed — refused");
  // non-falsifiable survivor: null required, none invented
  validateCureConfirmation(mkPayload(freshCyclePreimage(D3, null)), { survivorReproDigest: null, existingCures: noCures });
  assert.throws(
    () => validateCureConfirmation(mkPayload(freshCyclePreimage(D3, D1)), { survivorReproDigest: null, existingCures: noCures }),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-repro-binding",
    "invented digest refused (v27 R5-C19-3)");
});

test("P1-3 forked-cure uniqueness on (findingId, survivorId) (ndr-u-forked)", () => {
  const prefix = [cureAct("A")] as CurePrefixRecord[];
  const acts = buildCureIndex(prefix);
  const payload = { findingId: "F1", survivorId: "S1", route: "accepted-fix" as const, commitment: commitment(acceptedFixPreimage()) };
  assert.throws(
    () => validateCureConfirmation(payload, { survivorReproDigest: null, existingCures: acts }),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-forked");
  // after cancel the pair is re-eligible (clause C-2)
  const afterCancel = buildCureIndex([cureAct("A"), cancelRec("x1", "A")]);
  validateCureConfirmation(payload, { survivorReproDigest: null, existingCures: afterCancel });
  assert.equal(pairReEligible(afterCancel, "F1", "S1"), true);
  assert.equal(pairReEligible(acts, "F1", "S1"), false);
});

test("C-1 cancel refusals: unknown / already-cancelled / already-settled", () => {
  assert.throws(() => validateCancel([cureAct("A")], "Z"), (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-unknown-act");
  assert.throws(() => validateCancel([cureAct("A"), cancelRec("x1", "A")], "A"), (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-already-cancelled");
  assert.throws(
    () => validateCancel([cureAct("A"), gateRec("g1", "A"), settleRec(cureSettlementId("A"), "A")], "A"),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-already-settled");
  validateCancel([cureAct("A")], "A"); // live act cancels fine
});

/* ================== clause D · settlement (accepted-fix) ============= */

function settleHarness(opts: {
  prefix?: CurePrefixRecord[];
  walk?: AncestryWalkIfc;
  content?: string | null;
} = {}) {
  const prefix = opts.prefix ?? [cureAct("A"), gateRec("g1", "A")];
  const s = sink(prefix);
  const deps: SettlementDeps = {
    prefix: () => prefix,
    ancestry: opts.walk ?? { walk: () => "ancestor-proper" },
    evidenceContent: { content: () => (opts.content !== undefined ? opts.content : `log…${NONCE}…`) },
    append: s.api,
    now: () => 42,
  };
  const runPos = prefix.length; // strictly after the act by construction
  const run = {
    id: "R1", result: "green", reproDigest: REPRO_DIGEST, reproDef: REPRO_DEF,
    executedArtifactDigest: D2 === D1 ? "f".repeat(64) : "e".repeat(64),
    runEvidenceRef: "ev://R1", cureGateId: "g1", position: runPos,
  };
  return { deps, run, s, prefix };
}

const actPre = (preimage: string): CurePrefixRecord =>
  cureAct("A", {}, preimage);

test("P2 happy path accepted-fix: settlement built, verbatim route, witness set (ndr-u-settle-happy)", () => {
  const { deps, run, s } = settleHarness({ prefix: [actPre(acceptedFixPreimage(REPRO_DIGEST, D2)), gateRec("g1", "A")] });
  const st = buildResidualCureSettlement(deps, { cureActId: "A", evidenceRef: "R1", run });
  assert.equal(st.id, cureSettlementId("A"), "deterministic id (P2-1)");
  assert.equal(st.route, "accepted-fix", "route verbatim (P2-2)");
  assert.equal(st.evidenceRef, "R1");
  assert.deepEqual(st.ancestryWitness, { executedArtifactDigest: run.executedArtifactDigest, expectedFixBaseline: D2, result: "ancestor-proper" });
  assert.equal(s.appends.length, 1);
});

test("P2-9 act-state refusals: unknown / cancelled (vacated id) / settled / ungated", () => {
  const { deps } = settleHarness({ prefix: [] });
  assert.throws(() => buildResidualCureSettlement(deps, { cureActId: "Z", evidenceRef: "R1" }), (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-unknown-act");
  const cancelled = settleHarness({ prefix: [cureAct("A"), cancelRec("x1", "A")] });
  assert.throws(() => buildResidualCureSettlement(cancelled.deps, { cureActId: "A", evidenceRef: "R1" }), (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-already-cancelled");
  const settled = settleHarness({ prefix: [cureAct("A"), gateRec("g1", "A"), settleRec(cureSettlementId("A"), "A")] });
  assert.throws(() => buildResidualCureSettlement(settled.deps, { cureActId: "A", evidenceRef: "R2", run: { ...settled.run, id: "R2" } }), (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-already-settled");
  const ungated = settleHarness({ prefix: [cureAct("A")] });
  assert.throws(() => buildResidualCureSettlement(ungated.deps, { cureActId: "A", evidenceRef: "R1", run: ungated.run }), (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-settlement-evidence", "ungated act: b3 can never hold (P2-11)");
});

test("P2-3 run repro definition must re-digest to the PREIMAGE reproDigest", () => {
  // preimage commits a DIFFERENT reproDigest than the run defines
  const { deps, run } = settleHarness({ prefix: [actPre(acceptedFixPreimage(D1, D2)), gateRec("g1", "A")] });
  assert.throws(
    () => buildResidualCureSettlement(deps, { cureActId: "A", evidenceRef: "R1", run }),
    (e: unknown) => e instanceof CureRefusalError && (e as CureRefusalError).code === "cure-settlement-evidence");
  // recorded digest diverges from the definition
  const h2 = settleHarness({ prefix: [actPre(acceptedFixPreimage(REPRO_DIGEST, D2)), gateRec("g1", "A")] });
  assert.throws(
    () => buildResidualCureSettlement(h2.deps, { cureActId: "A", evidenceRef: "R1", run: { ...h2.run, reproDigest: D1 } }),
    (e: unknown) => e instanceof CureRefusalError);
});

test("P2-4 (b1) ancestry: equal operands refused; unverifiable walk FAILS CLOSED (no settlement, no witness)", () => {
  const h = settleHarness({ prefix: [actPre(acceptedFixPreimage(REPRO_DIGEST, D2)), gateRec("g1", "A")] });
  assert.throws(() => buildResidualCureSettlement(h.deps, { cureActId: "A", evidenceRef: "R1", run: { ...h.run, executedArtifactDigest: D2 } }), (e: unknown) => e instanceof CureRefusalError, "a fix is a change");
  const hf = settleHarness({ prefix: [actPre(acceptedFixPreimage(REPRO_DIGEST, D2)), gateRec("g1", "A")], walk: { walk: () => "fail" } });
  assert.throws(
    () => buildResidualCureSettlement(hf.deps, { cureActId: "A", evidenceRef: "R1", run: hf.run }),
    (e: unknown) => e instanceof AncestryUnverifiableError, "distinct error face — NOT a refusal (P2-4)");
  assert.equal(hf.s.appends.length, 0, "no settlement, no witness");
});

test("P2-5 (b2) log position: a run at/before the act's position is refused", () => {
  const h = settleHarness({ prefix: [actPre(acceptedFixPreimage(REPRO_DIGEST, D2)), gateRec("g1", "A")] });
  const actPos = 0;
  assert.throws(
    () => buildResidualCureSettlement(h.deps, { cureActId: "A", evidenceRef: "R1", run: { ...h.run, position: actPos } }),
    (e: unknown) => e instanceof CureRefusalError && /strictly after/.test((e as Error).message));
  // alone insufficient: b2 holds but b3 fails (no gate on the run)
  assert.throws(
    () => buildResidualCureSettlement(h.deps, { cureActId: "A", evidenceRef: "R1", run: { ...h.run, cureGateId: null } }),
    (e: unknown) => e instanceof CureRefusalError && /gate/i.test((e as Error).message), "b3 required (P2-7)");
});

test("P2-6 (b3): gate must be THIS act's gate AND nonce in durable content; content-vs-reference discrimination", () => {
  const h = settleHarness({ prefix: [actPre(acceptedFixPreimage(REPRO_DIGEST, D2)), gateRec("g1", "A")] });
  assert.throws(() => buildResidualCureSettlement(h.deps, { cureActId: "A", evidenceRef: "R1", run: { ...h.run, cureGateId: "other-gate" } }), (e: unknown) => e instanceof CureRefusalError, "naming another gate refused");
  // nonce missing from content though the gate id is echoed
  const h2 = settleHarness({ prefix: [actPre(acceptedFixPreimage(REPRO_DIGEST, D2)), gateRec("g1", "A")], content: "no nonce in this content" });
  assert.throws(() => buildResidualCureSettlement(h2.deps, { cureActId: "A", evidenceRef: "R1", run: h2.run }), (e: unknown) => e instanceof CureRefusalError, "cureGateOk over content (G-7)");
  // unreadable content fails closed
  const h3 = settleHarness({ prefix: [actPre(acceptedFixPreimage(REPRO_DIGEST, D2)), gateRec("g1", "A")], content: null });
  assert.throws(() => buildResidualCureSettlement(h3.deps, { cureActId: "A", evidenceRef: "R1", run: h3.run }), (e: unknown) => e instanceof CureRefusalError);
});

test("P2-7 three conjuncts: ancestry alone and position alone are each NOT sufficient", () => {
  // b1+b2 hold, b3 (gate identity) missing → refused even with a perfect walk
  const h = settleHarness({ prefix: [actPre(acceptedFixPreimage(REPRO_DIGEST, D2)), gateRec("g1", "A")] });
  assert.throws(() => buildResidualCureSettlement(h.deps, { cureActId: "A", evidenceRef: "R1", run: { ...h.run, cureGateId: null } }), CureRefusalError);
  // b2+b3 hold, b1 walk fails → AncestryUnverifiable (fail closed), never a settlement
  const hf = settleHarness({ prefix: [actPre(acceptedFixPreimage(REPRO_DIGEST, D2)), gateRec("g1", "A")], walk: { walk: () => "fail" } });
  assert.throws(() => buildResidualCureSettlement(hf.deps, { cureActId: "A", evidenceRef: "R1", run: hf.run }), AncestryUnverifiableError);
});

test("P2-11 non-green evidence: no settlement, pair stays unsettled", () => {
  const h = settleHarness({ prefix: [actPre(acceptedFixPreimage(REPRO_DIGEST, D2)), gateRec("g1", "A")] });
  assert.throws(() => buildResidualCureSettlement(h.deps, { cureActId: "A", evidenceRef: "R1", run: { ...h.run, result: "red" } }), (e: unknown) => e instanceof CureRefusalError);
  assert.equal(h.s.appends.length, 0);
  assert.equal(buildCureIndex(h.prefix).get("A")?.settled, false, "still owed — evidence, never supervisor effort");
});

/* ============ clause D · fresh-finding-cycle settlement ============== */

function freshHarness(opts: { reproDigestOrNull?: string | null } = {}) {
  const rdn = opts.reproDigestOrNull === undefined ? null : opts.reproDigestOrNull;
  const claimObject = { claim: "c" };
  const claimD = digestOf(claimObject);
  const prefix: CurePrefixRecord[] = [
    { ...cureAct("A", {}), payload: { findingId: "F1", survivorId: "S1", route: "fresh-finding-cycle", commitment: commitment(freshCyclePreimage(claimD, rdn)) } },
    gateRec("g1", "A"),
  ];
  const s = sink(prefix);
  const deps: SettlementDeps = {
    prefix: () => prefix,
    ancestry: { walk: () => "fail" }, // must NEVER be consulted on this route
    evidenceContent: { content: () => null }, // never consulted
    append: s.api,
  };
  const filing = {
    filingActId: "AF1", filingApplied: true, cureActRef: "A", filingPosition: prefix.length,
    findingId: "F2", claimDigest: claimD, claimObject,
    repro: rdn === null ? null : { ...REPRO_DEF },
  };
  return { deps, filing, s, prefix };
}

test("P2-8 fresh-finding-cycle happy path; witness NULL for this route", () => {
  const h = freshHarness();
  const st = buildResidualCureSettlement(h.deps, { cureActId: "A", evidenceRef: "F2", filing: h.filing });
  assert.equal(st.route, "fresh-finding-cycle");
  assert.equal(st.ancestryWitness, null, "v28 R5-C20-3");
  assert.equal(st.evidenceRef, "F2");
});

test("P2-8 counterexample closed: claim-matching finding with UNRELATED repro refused", () => {
  const h = freshHarness({ reproDigestOrNull: REPRO_DIGEST });
  // finding repro digests elsewhere — committed digest unbound
  assert.throws(
    () => buildResidualCureSettlement(h.deps, { cureActId: "A", evidenceRef: "F2", filing: { ...h.filing, repro: { ...REPRO_DEF, command: "false" } } }),
    (e: unknown) => e instanceof CureRefusalError, "non-null reproDigestOrNull requires the finding repro to re-digest to it");
  assert.throws(
    () => buildResidualCureSettlement(h.deps, { cureActId: "A", evidenceRef: "F2", filing: { ...h.filing, repro: null } }),
    (e: unknown) => e instanceof CureRefusalError, "null finding repro cannot bind a committed digest");
  const ok = buildResidualCureSettlement(h.deps, { cureActId: "A", evidenceRef: "F2", filing: h.filing });
  assert.equal(ok.route, "fresh-finding-cycle");
});

test("P2-8 filing refusals: unapplied / cureActRef mismatch / claim digest mismatch", () => {
  const h = freshHarness();
  assert.throws(() => buildResidualCureSettlement(h.deps, { cureActId: "A", evidenceRef: "F2", filing: { ...h.filing, filingApplied: false } }), (e: unknown) => e instanceof CureRefusalError);
  assert.throws(() => buildResidualCureSettlement(h.deps, { cureActId: "A", evidenceRef: "F2", filing: { ...h.filing, cureActRef: null } }), (e: unknown) => e instanceof CureRefusalError);
  assert.throws(() => buildResidualCureSettlement(h.deps, { cureActId: "A", evidenceRef: "F2", filing: { ...h.filing, cureActRef: "OTHER" } }), (e: unknown) => e instanceof CureRefusalError);
  assert.throws(() => buildResidualCureSettlement(h.deps, { cureActId: "A", evidenceRef: "F2", filing: { ...h.filing, claimObject: { claim: "different" } } }), (e: unknown) => e instanceof CureRefusalError);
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
