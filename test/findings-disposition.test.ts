/**
 * G1 step 4 — `src/findings/disposition.ts` tests (NDR-b / NDR-p /
 * NDR-s / NDR-t(3)).
 *
 * Vectors per g1-implementation-mapping.md step 4 (row names are the
 * mapping's): `ndr-b-minor-exception` (4 cases; non-null ref still
 * validated green), `ndr-p-edges` (edge (1) covers superseded; edge
 * (2)(a)/(b) strand proofs fail closed; third transition refused),
 * `ndr-s-refutation-invalid` (run on the fixed tree refused),
 * `ndr-s-no-cross-lineage-dup-of-corrected` (refused; a cross-lineage
 * discharge the register does NOT name is asserted NOT refused — the
 * pin against over-implementation).
 */
import test from "node:test";
import assert from "node:assert/strict";
import type {
  AuditFinding,
  AuditFindingUpdate,
  OwnerAct,
  ReproRun,
  Severity,
  UpdateTo,
} from "../src/findings/records.js";
import { reproDigestOf, effectiveLiveTip, type TipMember } from "../src/findings/fold.js";
import {
  acceptedFixOk,
  greenRunOk,
  refutationOk,
  refutedEvidenceDischargeOk,
  reopenEdgesOk,
  supersedeTargetOk,
  updateIntakeVerdict,
  dispositionRefusalCodes,
  __REFUSAL_TOTALITY,
  RESULT_SUPPORT_TABLE,
  type PrefixView,
  type Edge2StrandProof,
} from "../src/findings/disposition.js";

/* ================= fixtures ========================================= */

const BASELINE = "a".repeat(64); // pre-fix baseline (round targetDigest)
const FIXED_TREE = "b".repeat(64); // a tree containing the fix

const repro = {
  kind: "probe",
  command: "node repro.js",
  preFixObserved: "panic on null",
  postFixExpected: "no panic",
} as const;
const reproNoNone = { ...repro, kind: "none" } as const;

function finding(over: Partial<AuditFinding> & { id: string; severity?: Severity }): AuditFinding {
  return {
    schema: "tre-supervisor/1",
    ts: 1,
    episodeId: "ep1",
    kind: "audit-finding",
    cycle: 3,
    origin: "auditor",
    producer: { endpoint: null, model: null, sessionId: null },
    ownerActRef: null,
    originRef: { origin: "intake", receiptId: "r1" },
    correctionOf: null,
    route: "code-fix",
    surface: "code",
    severity: "major",
    verdictBasis: "runtime-observed",
    claim: "claim text",
    claimDigest: "sha256:" + "0".repeat(64),
    findingRef: "f/claim.md",
    scopeRefs: [],
    repro: { ...repro },
    evidenceRefs: ["s1"],
    cureActRef: null,
    affectedNorm: null,
    ...over,
  } as AuditFinding;
}

function run(over: Partial<ReproRun> & { id: string }): ReproRun {
  return {
    schema: "tre-supervisor/1",
    ts: 2,
    episodeId: "ep1",
    kind: "repro-run",
    findingId: "F1",
    reproDigest: reproDigestOf(repro),
    executedArtifactDigest: BASELINE,
    runner: "trusted-gate",
    result: "green",
    runEvidenceRef: "gate:1",
    cureGateId: null,
    ...over,
  } as ReproRun;
}

function dispositionAct(
  over: Partial<OwnerAct> & { id: string; reason?: string | null; findingId?: string; toStatus?: UpdateTo },
): OwnerAct {
  return {
    schema: "tre-supervisor/1",
    ts: 1,
    episodeId: "ep1",
    kind: "owner-act",
    op: "finding-disposition",
    payload: {
      findingId: over.findingId ?? "F1",
      fromStatus: "open",
      toStatus: over.toStatus ?? "accepted-fix",
      basisRef: null,
      reproRunRef: null,
      reason: over.reason === undefined ? "owner reason" : over.reason,
    },
    payloadDigest: "0".repeat(64),
    channel: "tty:/dev/ttys0",
    sessionRef: null,
    effectRecordIds: [over.effectRecordIds?.[0] ?? "U1"].filter(Boolean) as string[],
    ...over,
  } as unknown as OwnerAct;
}

function update(over: Partial<AuditFindingUpdate> & { findingId?: string; to?: UpdateTo }): AuditFindingUpdate {
  return {
    schema: "tre-supervisor/1",
    ts: 3,
    episodeId: "ep1",
    kind: "audit-finding-update",
    findingId: "F1",
    to: "accepted-fix",
    dispositionBy: "orchestrator",
    authority: null,
    reproRunRef: null,
    supersedes: null,
    reason: null,
    ...over,
  } as AuditFindingUpdate;
}

interface Fixture {
  findings: Map<string, AuditFinding>;
  closures: Map<string, UpdateTo>;
  runs: Map<string, ReproRun>;
  acts: Map<string, OwnerAct>;
  integrity: Map<string, { outcome: "refiled" | "withdrawn" }>;
  order: string[];
  unclean: Set<string>;
  baselines: Map<string, string | null>;
  /** C1-F1: the candidate-artifact tie witness (default true = the
   * run's artifact is the accepted candidate or a proven ancestor;
   * false = unbound, fail closed) */
  artifactBound?: boolean;
  /** C1-F2: caller-resolved edge-(2) strand proofs, keyed by the
   * update's findingId (absent = null = no live strand) */
  strandProofs?: Map<string, Edge2StrandProof | null>;
}

function view(f: Fixture): PrefixView {
  return {
    findFinding: (id) => f.findings.get(id) ?? null,
    closureOf: (id) => f.closures.get(id) ?? null,
    findRun: (id) => f.runs.get(id) ?? null,
    findOwnerAct: (id) => f.acts.get(id) ?? null,
    findIntegrityDisposition: (id) => f.integrity.get(id) ?? null,
    baselineOf: (finding) =>
      f.baselines.has(finding.id) ? (f.baselines.get(finding.id) ?? null) : BASELINE,
    precedesStrict: (beforeId, afterId) => {
      const bi = f.order.indexOf(beforeId);
      const ai = f.order.indexOf(afterId);
      return bi >= 0 && ai >= 0 && bi < ai;
    },
    r4ChainUncleanNeedsOwner: (id) => f.unclean.has(id),
    // C1-F1: the tie is a view input fact; default witness TRUE, with
    // a fixture variant returning false (unbound → fail closed).
    acceptedCandidateArtifactBound: () => f.artifactBound !== false,
    // C1-F2: the caller resolves strand citations from durable
    // records; absent key = null = no live strand.
    strandProofOf: (update) => f.strandProofs?.get(update.findingId) ?? null,
  };
}

function fx(p: Partial<Fixture>): Fixture {
  return {
    findings: new Map(), closures: new Map(), runs: new Map(), acts: new Map(),
    integrity: new Map(), order: [], unclean: new Set(), baselines: new Map(),
    ...p,
  } as Fixture;
}

/* ================= NDR-b — minor exception (4 cases) ================ */
/* mapping row b vector `ndr-b-minor-exception`: the 4 cases of the
 * exception — (1) full exception accepted; (2) a non-null ref on a
 * minor is NOT the exception and must pass ordinary green validation;
 * (3) a non-null ref that is NOT green is refused regardless of owner
 * reason; (4) the orchestrator is excluded from the exception. */

test("ndr-b-minor-exception (4 cases): exception accepted; non-null ref still validated green", () => {
  const minor = finding({ id: "F1", severity: "minor", repro: reproNoNone });
  const act = dispositionAct({ id: "A1" });
  const green = run({ id: "R1", findingId: "F1", result: "green" });
  const red = run({ id: "R2", findingId: "F1", result: "red" });
  const f = fx({
    findings: new Map([["F1", minor]]),
    runs: new Map([["R1", green], ["R2", red]]),
    acts: new Map([["A1", act]]),
    order: ["F1"],
  });
  const v = view(f);

  // (1) the exception: minor + owner + act-bound + echoed reason + null ref.
  const exc = acceptedFixOk(v, minor, update({
    to: "accepted-fix", dispositionBy: "owner", authority: "A1", reproRunRef: null, reason: "owner reason",
  }));
  assert.deepEqual(exc, { ok: true, exception: true }, "case 1: full exception accepted");

  // (2) non-null ref on a minor is NOT the exception: it must pass
  // ORDINARY green validation (and here it does — kind:none has no
  // green definition to bind, so the none-route refusal governs).
  const nn = acceptedFixOk(v, minor, update({
    to: "accepted-fix", dispositionBy: "owner", authority: "A1", reproRunRef: "R1", reason: "owner reason",
  }));
  assert.equal(nn.ok, false);
  assert.equal((nn as { refusal: string }).refusal, "accepted-fix-none-needs-exception",
    "case 2: kind:none reaches accepted-fix ONLY via the exception (null ref)");

  // (2b) same shape with a falsifiable repro and a green run: regular
  // accepted-fix (exception: false).
  const maj = finding({ id: "F2" });
  const green2 = run({ id: "R3", findingId: "F2", reproDigest: reproDigestOf(repro) });
  f.findings.set("F2", maj);
  f.runs.set("R3", green2);
  const reg = acceptedFixOk(v, maj, update({
    to: "accepted-fix", reproRunRef: "R3",
  }));
  assert.deepEqual(reg, { ok: true, exception: false }, "regular green accepted-fix");

  // (3) non-null ref NOT green: refused regardless of owner reason —
  // the exception excuses the ABSENCE of a run, never a bad one.
  // C1-F5: "R1b" resolves to NO run — the refusal is exactly the
  // unresolved code (a different-DEFINITION run is the separate
  // digest-mismatch vector below, never conflated). Uses a
  // falsifiable-probe minor so the kind:none gate (which refuses
  // before run resolution) cannot mask the operand check.
  const probeMinor = finding({ id: "F1", severity: "minor", repro: { ...repro } });
  const badRef = acceptedFixOk(v, probeMinor, update({
    to: "accepted-fix", dispositionBy: "owner", authority: "A1", reproRunRef: "R1b", reason: "owner reason",
  }));
  assert.equal(badRef.ok, false);
  assert.equal((badRef as { refusal: string }).refusal, "accepted-fix-run-unresolved",
    "an unresolved run reference refuses accepted-fix-run-unresolved");
  // C1-F5: a run of a DIFFERENT definition (wrong reproDigest) is
  // refused with the distinct digest-mismatch code — via the full
  // acceptedFixOk route with a falsifiable minor repro.
  const minorProbe = finding({ id: "F5", severity: "minor", repro: { ...repro } });
  const wrongDef = run({ id: "RWDEF", findingId: "F5", reproDigest: "f".repeat(64) });
  f.findings.set("F5", minorProbe);
  f.runs.set("RWDEF", wrongDef);
  const mismatch = acceptedFixOk(v, minorProbe, update({
    to: "accepted-fix", dispositionBy: "owner", authority: "A1", reproRunRef: "RWDEF", reason: "owner reason",
  }));
  assert.equal(mismatch.ok, false);
  assert.equal((mismatch as { refusal: string }).refusal, "accepted-fix-run-digest-mismatch",
    "a ref to a run of a different definition refuses accepted-fix-run-digest-mismatch");
  const badRun = acceptedFixOk(v, finding({ id: "F1", severity: "minor", repro: { ...repro } }), update({
    to: "accepted-fix", dispositionBy: "owner", authority: "A1", reproRunRef: "R2", reason: "owner reason",
  }));
  assert.equal(badRun.ok, false);
  assert.equal((badRun as { refusal: string }).refusal, "accepted-fix-run-not-green",
    "case 3: red run refused regardless of owner reason");

  // (4) orchestrator excluded: minor + orchestrator + null ref refuses.
  f.findings.set("F4", finding({ id: "F4", severity: "minor", repro: reproNoNone }));
  const orch = acceptedFixOk(v, finding({ id: "F4", severity: "minor", repro: reproNoNone }), update({
    to: "accepted-fix", dispositionBy: "orchestrator", reproRunRef: null,
  }));
  assert.equal(orch.ok, false);
  assert.equal((orch as { refusal: string }).refusal, "accepted-fix-shape",
    "case 4: the orchestrator never takes the exception");

  // C1-F6 (mapping row b, 5th case): minor + owner + NON-NULL ref +
  // green run + act-bound — NOT the exception (exception = null-ref),
  // a regular accepted-fix that passes ordinary green validation.
  const minorProbe2 = finding({ id: "F6", severity: "minor" });
  const greenF6 = run({ id: "R6", findingId: "F6", result: "green" });
  f.findings.set("F6", minorProbe2);
  f.runs.set("R6", greenF6);
  assert.deepEqual(
    acceptedFixOk(v, minorProbe2, update({
      to: "accepted-fix", dispositionBy: "owner", authority: "A1", reproRunRef: "R6", reason: "owner reason",
    })),
    { ok: true, exception: false },
    "row b: minor + owner + non-null ref still takes ordinary green validation (exception: false)",
  );
});

test("ndr-b exception operand checks: missing/mismatched echoed reason refuses (disposition-reason-mismatch)", () => {
  const minor = finding({ id: "F1", severity: "minor", repro: reproNoNone });
  const actReason = dispositionAct({ id: "A1", reason: "because owner said so" });
  const actNull = dispositionAct({ id: "A2", reason: null });
  const f = fx({
    findings: new Map([["F1", minor]]),
    acts: new Map([["A1", actReason], ["A2", actNull]]),
    order: ["F1"],
  });
  const v = view(f);
  const mismatch = acceptedFixOk(v, minor, update({
    to: "accepted-fix", dispositionBy: "owner", authority: "A1", reason: "a different reason",
  }));
  assert.equal((mismatch as { refusal: string }).refusal, "edge1-reason-mismatch");
  const missing = acceptedFixOk(v, minor, update({
    to: "accepted-fix", dispositionBy: "owner", authority: "A2", reason: null,
  }));
  assert.equal((missing as { refusal: string }).refusal, "edge1-reason-missing");
  const badAct = acceptedFixOk(v, minor, update({
    to: "accepted-fix", dispositionBy: "owner", authority: "A999", reason: "x",
  }));
  assert.equal((badAct as { refusal: string }).refusal, "edge1-act-unresolved");
});

test("ndr-b green-run operand checks: unresolved / wrong finding / digest mismatch refuse; one operation for the digest", () => {
  const maj = finding({ id: "F1" });
  const f = fx({
    findings: new Map([["F1", maj]]),
    runs: new Map([
      ["RGREEN", run({ id: "RGREEN", findingId: "F1" })],
      ["RWROnG", run({ id: "RWROnG", findingId: "OTHER" })],
      ["RDIgEo", run({ id: "RDIgEo", findingId: "F1", reproDigest: "f".repeat(64) })],
    ]),
    order: ["F1"],
  });
  const v = view(f);
  assert.equal((greenRunOk(v, maj, "NOPE") as { refusal: string }).refusal, "accepted-fix-run-unresolved");
  assert.equal((greenRunOk(v, maj, "RWROnG") as { refusal: string }).refusal, "accepted-fix-run-wrong-finding");
  assert.equal((greenRunOk(v, maj, "RDIgEo") as { refusal: string }).refusal, "accepted-fix-run-digest-mismatch");
  assert.deepEqual(greenRunOk(v, maj, "RGREEN"), { ok: true },
    "view witness true (fixture default): the tie is consulted, not skipped");
  // the candidate-artifact witness is consumed, never assumed: an
  // explicit false refuses; when the explicit arg is ABSENT the view
  // method is consulted and a false witness refuses (fail closed —
  // C1-F1; the tie is never silently skipped).
  assert.equal((greenRunOk(v, maj, "RGREEN", false) as { refusal: string }).refusal, "accepted-fix-artifact-unbound");
  const unboundF = fx({
    findings: new Map([["F1", maj]]),
    runs: new Map([["RGREEN", run({ id: "RGREEN", findingId: "F1" })]]),
    order: ["F1"],
    artifactBound: false,
  });
  assert.equal((greenRunOk(view(unboundF), maj, "RGREEN") as { refusal: string }).refusal, "accepted-fix-artifact-unbound",
    "C1-F1: undefined explicit arg + view witness false => accepted-fix-artifact-unbound (fail closed)");
  // the intake door routes through the view: updateIntakeVerdict
  // never passes an explicit arg, so an unbound artifact refuses at
  // the composing door too.
  unboundF.closures.delete("F1");
  assert.equal(
    (updateIntakeVerdict(view(unboundF), update({ findingId: "F1", to: "accepted-fix", reproRunRef: "RGREEN" })) as { refusal: string }).refusal,
    "accepted-fix-artifact-unbound",
    "C1-F1: composing door fail-closed on the unresolvable witness",
  );
  // reproDigest(F) is the single operation: definition-sensitive,
  // stable, independent of the finding id.
  assert.equal(reproDigestOf(repro), reproDigestOf({ ...repro }), "stable");
  assert.notEqual(reproDigestOf(repro), reproDigestOf({ ...repro, command: "node other.js" }));
});

/* ================= NDR-s — refutation ================================= */

test("ndr-s-refutation-invalid: a run on the fixed tree (executedArtifactDigest != baseline) REFUTES NOTHING", () => {
  const F1 = finding({ id: "F1" });
  const onFixed = run({ id: "RFIX", findingId: "F1", result: "not-reproduced", executedArtifactDigest: FIXED_TREE });
  const onBase = run({ id: "RBASE", findingId: "F1", result: "not-reproduced", executedArtifactDigest: BASELINE });
  const greenRun = run({ id: "RGRN", findingId: "F1", result: "green" });
  const redRun = run({ id: "RRED", findingId: "F1", result: "red" });
  const f = fx({
    findings: new Map([["F1", F1]]),
    runs: new Map([["RFIX", onFixed], ["RBASE", onBase], ["RGRN", greenRun], ["RRED", redRun]]),
    order: ["F1"],
  });
  const v = view(f);

  // the vector: run on a tree already containing the fix — REFUTATION-INVALID
  const invalid = refutationOk(v, F1, "RFIX");
  assert.equal(invalid.ok, false);
  assert.equal((invalid as { reason: string }).reason, "run-baseline-mismatch");

  // green/red NEVER support rejected-refuted (three-value semantics)
  assert.equal((refutationOk(v, F1, "RGRN") as { reason: string }).reason, "run-not-not-reproduced");
  assert.equal((refutationOk(v, F1, "RRED") as { reason: string }).reason, "run-not-not-reproduced");

  // absent run: a run that did not complete is NO RECORD — no evidence
  assert.equal((refutationOk(v, F1, null) as { reason: string }).reason, "run-unresolved");
  assert.equal((refutationOk(v, F1, "MISSING") as { reason: string }).reason, "run-unresolved");

  // the valid refutation on the baseline passes
  assert.equal(refutationOk(v, F1, "RBASE").ok, true);

  // unresolvable baseline fails closed
  const noBase = fx({
    findings: new Map([["F1", F1]]),
    runs: new Map([["RBASE", onBase]]),
    order: ["F1"],
    baselines: new Map([["F1", null]]),
  });
  assert.equal((refutationOk(view(noBase), F1, "RBASE") as { reason: string }).reason, "baseline-unresolvable");

  // the semantic table the module enforces (register, not prose)
  assert.deepEqual(RESULT_SUPPORT_TABLE["accepted-fix"], ["green"]);
  assert.deepEqual(RESULT_SUPPORT_TABLE["rejected-refuted"], ["not-reproduced"]);
});

test("ndr-s-no-cross-lineage-dup-of-corrected: refused for a duplicate of a corrected claim; a discharge the register does NOT name is NOT refused (pin against over-implementation)", () => {
  // The register's clause (v27 R5-C19-3) is NARROW: a REFUTED RUN's
  // evidence never discharges a DUPLICATE OF A CORRECTED CLAIM.
  assert.equal(
    refutedEvidenceDischargeOk({
      survivorClosedRejectedRefuted: true,
      dischargeRidesSurvivorRefutation: true,
      duplicateOfCorrectedClaim: true,
    }),
    false,
    "refuted-run evidence against a duplicate of a corrected claim is refused",
  );
  // Pin: NOT a blanket ban on all cross-lineage discharge — the same
  // survivor/refutation against a duplicate that is NOT of a
  // corrected claim (no live corrected member) is the NDR-n
  // no-live-tip route the register does not name: assert NOT refused.
  assert.equal(
    refutedEvidenceDischargeOk({
      survivorClosedRejectedRefuted: true,
      dischargeRidesSurvivorRefutation: true,
      duplicateOfCorrectedClaim: false,
    }),
    true,
    "a cross-lineage discharge the register does NOT name is asserted NOT refused",
  );
  // And the clause never fires against non-refuted evidence:
  assert.equal(
    refutedEvidenceDischargeOk({
      survivorClosedRejectedRefuted: false,
      dischargeRidesSurvivorRefutation: true,
      duplicateOfCorrectedClaim: true,
    }),
    true,
    "the clause is owned by NDR-s and scoped to REFUTED-run evidence",
  );
});

/* ================= NDR-p — the two edges ============================== */
/* mapping row p vector `ndr-p-edges`: edge (1) covers superseded;
 * edge (2)(a)/(b) strand proofs fail closed; third transition
 * refused. */

const dupClosure = (id: string, fx_: Fixture, closure: UpdateTo = "rejected-duplicate") => {
  fx_.closures.set(id, closure);
};

test("ndr-p-edges: edge (1) over rejected-duplicate AND superseded; every third transition refused", () => {
  for (const closure of ["rejected-duplicate", "superseded"] as const) {
    const minor = finding({ id: "F1", severity: "minor", repro: reproNoNone });
    const act = dispositionAct({ id: "A1" });
    const f = fx({
      findings: new Map([["F1", minor]]),
      acts: new Map([["A1", act]]),
      order: ["F1"],
    });
    dupClosure("F1", f, closure);
    const v = view(f);
    const res = reopenEdgesOk({
      view: v,
      finding: minor,
      currentClosure: closure,
      update: update({
        to: "accepted-fix", dispositionBy: "owner", authority: "A1", reproRunRef: null, reason: "owner reason",
      }),
      r4UncleanNeedsOwner: true,
    });
    assert.deepEqual(res, { ok: true, reopened: true, edge: 1 },
      `edge (1) cures a ${closure} closure (v11 R5-C5-4)`);
  }

  // Third transitions are refused over any closed state:
  const closedMajor = finding({ id: "F9" });
  const f2 = fx({ findings: new Map([["F9", closedMajor]]), order: ["F9"] });
  dupClosure("F9", f2, "rejected-duplicate");
  const v2 = view(f2);
  const reRefute = reopenEdgesOk({
    view: v2, finding: closedMajor, currentClosure: "rejected-duplicate",
    update: update({ findingId: "F9", to: "rejected-refuted", reproRunRef: "R" }), r4UncleanNeedsOwner: true,
  });
  assert.equal((reRefute as { refusal: string }).refusal, "already-closed",
    "re-refuting a closed finding is a third edge — refused");
  const reDupe = reopenEdgesOk({
    view: v2, finding: closedMajor, currentClosure: "rejected-duplicate", // matches view (C1-F3)
    update: update({ findingId: "F9", to: "superseded", supersedes: "F0" }), r4UncleanNeedsOwner: true,
  });
  assert.equal((reDupe as { refusal: string }).refusal, "already-closed");
  // even a run-backed accepted-fix over a closed target is the third edge
  const greenBacked = reopenEdgesOk({
    view: v2, finding: closedMajor, currentClosure: "rejected-duplicate",
    update: update({ findingId: "F9", to: "accepted-fix", reproRunRef: "RGOOD" }), r4UncleanNeedsOwner: true,
  });
  assert.equal((greenBacked as { refusal: string }).refusal, "already-closed",
    "exception = null-ref; a run-backed accepted-fix over closed is refused");
});

test("ndr-p edge (2) strand (a): withdrawal disposition cite required, fail closed per strand", () => {
  const member = finding({ id: "M1" }); // non-minor member over a dup closure
  const f = fx({
    findings: new Map([["M1", member]]),
    integrity: new Map([["D-WD", { outcome: "withdrawn" as const }], ["D-RF", { outcome: "refiled" as const }]]),
    order: ["S0", "M1"],
  });
  dupClosure("M1", f);
  const v = view(f);
  const base = (proof: Edge2StrandProof | null | undefined, unclean: boolean) =>
    reopenEdgesOk({
      view: v, finding: member, currentClosure: "rejected-duplicate",
      update: update({ findingId: "M1", to: "closed-residual", dispositionBy: "owner", authority: "policy:X" }),
      r4UncleanNeedsOwner: unclean, strandProof: proof,
    });

  // no live strand ⇒ refused, closure untouched — even with unclean
  assert.equal((base(null, true) as { refusal: string }).refusal, "edge2-no-strand-proof");
  // chain not currently UNCLEAN+needs-owner ⇒ refused
  assert.equal(
    (base({ strand: "a", survivorFindingId: "S0", withdrawalDispositionRecordId: "D-WD" }, false) as { refusal: string }).refusal,
    "edge2-chain-not-unclean",
  );
  // the withdrawal cite must resolve AND be `withdrawn`
  assert.equal(
    (base({ strand: "a", survivorFindingId: "S0", withdrawalDispositionRecordId: "NOPE" }, true) as { refusal: string }).refusal,
    "edge2-strand-a-unresolved",
  );
  assert.equal(
    (base({ strand: "a", survivorFindingId: "S0", withdrawalDispositionRecordId: "D-RF" }, true) as { refusal: string }).refusal,
    "edge2-strand-a-unresolved",
  );
  // the survivor's FINDING id must also be cited/resolvable
  assert.equal(
    (base({ strand: "a", survivorFindingId: "SGONE", withdrawalDispositionRecordId: "D-WD" }, true) as { refusal: string }).refusal,
    "edge2-strand-a-unresolved",
  );
  // full strand (a) proof: accepted
  f.findings.set("S0", finding({ id: "S0" }));
  assert.deepEqual(
    base({ strand: "a", survivorFindingId: "S0", withdrawalDispositionRecordId: "D-WD" }, true),
    { ok: true, reopened: true, edge: 2 },
  );
});

test("ndr-p edge (2) strand (b): refuted survivor + valid refutation re-derived; minor keeps edge (1); bad survivor refuses", () => {
  const member = finding({ id: "M1" }); // major
  const survivor = finding({ id: "S1" });
  const refRun = run({ id: "RREF", findingId: "S1", result: "not-reproduced", executedArtifactDigest: BASELINE });
  const badRefRun = run({ id: "RBAD", findingId: "S1", result: "green" });
  const f = fx({
    findings: new Map([["M1", member], ["S1", survivor], ["S2", finding({ id: "S2" })]]),
    runs: new Map([["RREF", refRun], ["RBAD", badRefRun]]),
    order: ["S1", "S2", "M1"],
  });
  f.closures.set("S1", "rejected-refuted");
  f.closures.set("S2", "accepted-fix"); // NOT refuted-closed
  dupClosure("M1", f, "superseded");
  const v = view(f);
  const go = (sev: Severity, survivorId: string, runRef: string) =>
    reopenEdgesOk({
      view: v,
      finding: finding({ id: "M1", severity: sev }),
      currentClosure: "superseded",
      update: update({ findingId: "M1", to: "closed-residual", dispositionBy: "owner", authority: "policy:X" }),
      r4UncleanNeedsOwner: true,
      strandProof: { strand: "b", survivorFindingId: survivorId, survivorReproRunRef: runRef },
    });

  // valid strand (b): survivor refuted + refutation re-validates via NDR-s
  assert.deepEqual(go("major", "S1", "RREF"), { ok: true, reopened: true, edge: 2 });
  // survivor's refutation must be VALID (green run is not a refutation)
  assert.equal((go("major", "S1", "RBAD") as { refusal: string }).refusal, "edge2-strand-b-refutation-invalid");
  // survivor must be CLOSED rejected-refuted
  assert.equal((go("major", "S2", "RREF") as { refusal: string }).refusal, "edge2-strand-b-bad-survivor");
  assert.equal((go("major", "SGONE", "RREF") as { refusal: string }).refusal, "edge2-strand-b-bad-survivor");
  // the minor case keeps edge (1): strand (b) is the non-minor route
  assert.equal((go("minor", "S1", "RREF") as { refusal: string }).refusal, "edge2-strand-b-minor-takes-edge1");
  // strand cure requires OWNER authority; a closure outside the two cured closures refuses
  const orchestrator = reopenEdgesOk({
    view: v, finding: member, currentClosure: "superseded", // matches view (C1-F3 check)
    update: update({ findingId: "M1", to: "closed-residual", dispositionBy: "orchestrator", authority: "policy:X" }),
    r4UncleanNeedsOwner: true, strandProof: { strand: "a", survivorFindingId: "S1", withdrawalDispositionRecordId: "D" },
  });
  assert.equal((orchestrator as { refusal: string }).refusal, "edge2-not-owner");
  const refutedTarget = reopenEdgesOk({
    view: v, finding: survivor, currentClosure: "rejected-refuted",
    update: update({ findingId: "S1", to: "closed-residual", dispositionBy: "owner", authority: "policy:X" }),
    r4UncleanNeedsOwner: true, strandProof: { strand: "a", survivorFindingId: "S1", withdrawalDispositionRecordId: "D" },
  });
  assert.equal((refutedTarget as { refusal: string }).refusal, "edge2-bad-closure",
    "a rejected-refuted closure admits neither named edge (v35 cycle-3 fold)");
});

/* ================= NDR-t(3) — supersede route ======================== */

test("supersede-target validity: existing, strictly backward, never self — else supersede-bad-target (no-op rejection)", () => {
  const f = fx({
    findings: new Map([["OLD", finding({ id: "OLD" })], ["NEW", finding({ id: "NEW" })]]),
    order: ["OLD", "NEW"],
  });
  const v = view(f);
  const NEW = f.findings.get("NEW")!;
  assert.deepEqual(supersedeTargetOk(v, NEW, "OLD"), { ok: true });
  assert.equal((supersedeTargetOk(v, NEW, "NEW") as { refusal: string }).refusal, "supersede-bad-target", "self-reference refused");
  assert.equal((supersedeTargetOk(v, NEW, "GONE") as { refusal: string }).refusal, "supersede-bad-target");
  assert.equal((supersedeTargetOk(v, NEW, null) as { refusal: string }).refusal, "supersede-bad-target");
  // forward reference (NEW precedes OLD is false)
  const f2 = fx({ findings: f.findings, order: ["NEW", "OLD"] });
  assert.equal((supersedeTargetOk(view(f2), NEW, "OLD") as { refusal: string }).refusal, "supersede-bad-target",
    "the target must appear STRICTLY BEFORE the source in append order");
});

/* ================= composing intake verdict ========================== */

test("updateIntakeVerdict: shape floor, open-target routing, closed-target goes through the two doors only", () => {
  const maj = finding({ id: "F1" });
  const green = run({ id: "R1", findingId: "F1" });
  const base = run({ id: "R2", findingId: "F1", result: "not-reproduced", executedArtifactDigest: BASELINE });
  const f = fx({
    findings: new Map([["F1", maj], ["OLD", finding({ id: "OLD" })]]),
    runs: new Map([["R1", green], ["R2", base]]),
    order: ["OLD", "F1"],
  });
  const v = view(f);

  // open target, accepted-fix with green run: ok
  assert.deepEqual(
    updateIntakeVerdict(v, update({ findingId: "F1", to: "accepted-fix", reproRunRef: "R1" })),
    { ok: true, reopened: false },
  );
  // shape floor: non-minor accepted-fix with null ref
  assert.equal((updateIntakeVerdict(v, update({ findingId: "F1", to: "accepted-fix", reproRunRef: null })) as { refusal: string }).refusal, "accepted-fix-shape");
  // shape floor: rejected-refuted with null ref
  assert.equal((updateIntakeVerdict(v, update({ findingId: "F1", to: "rejected-refuted", reproRunRef: null })) as { refusal: string }).refusal, "refuted-shape");
  // rejected-refuted on a baseline not-reproduced run: ok
  assert.deepEqual(
    updateIntakeVerdict(v, update({ findingId: "F1", to: "rejected-refuted", reproRunRef: "R2" })),
    { ok: true, reopened: false },
  );
  // closed-residual needs authority (open target): the shape floor
  // already refuses null authority — a non-null authority passes.
  assert.deepEqual(
    updateIntakeVerdict(v, update({ findingId: "F1", to: "closed-residual", authority: "policy:X" })),
    { ok: true, reopened: false },
  );
  // duplicate onto a strictly-earlier finding: ok
  assert.deepEqual(
    updateIntakeVerdict(v, update({ findingId: "F1", to: "rejected-duplicate", supersedes: "OLD" })),
    { ok: true, reopened: false },
  );
  // C1-F9: an unknown target is NOT a closure claim — the update
  // names no audit-finding in the prefix (no-op rejection).
  assert.equal((updateIntakeVerdict(v, update({ findingId: "GONE", to: "accepted-fix", reproRunRef: "R1" })) as { refusal: string }).refusal, "target-not-found");

  // closed target routes through the edge doors ONLY: a minor owner
  // exception accepted-fix reopens with edge 1.
  const minor = finding({ id: "F7", severity: "minor", repro: reproNoNone });
  const act = dispositionAct({ id: "A7", findingId: "F7" });
  const f2 = fx({
    findings: new Map([["F7", minor]]),
    acts: new Map([["A7", act]]),
    order: ["F7"],
    unclean: new Set(["F7"]),
  });
  f2.closures.set("F7", "superseded");
  const v2 = view(f2);
  assert.deepEqual(
    updateIntakeVerdict(v2, update({ findingId: "F7", to: "accepted-fix", dispositionBy: "owner", authority: "A7", reason: "owner reason" })),
    { ok: true, reopened: true, edge: 1 },
  );
  // the same update WITHOUT the reopening conditions (orchestrator):
  // refused — the doors are the only passage.
  assert.equal(
    (updateIntakeVerdict(v2, update({ findingId: "F7", to: "accepted-fix", reproRunRef: "R1" })) as { refusal: string }).refusal,
    "already-closed",
  );

  // C1-F2: edge (2) is reachable THROUGH the composing door — the
  // closed-target branch resolves the strand proof via the view
  // (never an unreachable `undefined` operand).
  const f3 = fx({
    findings: new Map([["M1", finding({ id: "M1" })]]),
    integrity: new Map([["D-WD", { outcome: "withdrawn" as const }]]),
    order: ["S0", "M1"],
    unclean: new Set(["M1"]),
    strandProofs: new Map([
      ["M1", { strand: "a", survivorFindingId: "S0", withdrawalDispositionRecordId: "D-WD" } as Edge2StrandProof],
    ]),
  });
  f3.closures.set("M1", "rejected-duplicate");
  f3.findings.set("S0", finding({ id: "S0" }));
  const v3 = view(f3);
  assert.deepEqual(
    updateIntakeVerdict(v3, update({
      findingId: "M1", to: "closed-residual", dispositionBy: "owner", authority: "policy:X",
    })),
    { ok: true, reopened: true, edge: 2 },
    "composing path: closed finding + owner closed-residual + live strand (a) resolved via view => edge 2",
  );
  // null proof via the view: no live strand, fail closed.
  const f4 = fx({
    findings: new Map([["M1", finding({ id: "M1" })]]),
    order: ["M1"],
    unclean: new Set(["M1"]),
    strandProofs: new Map([["M1", null]]),
  });
  f4.closures.set("M1", "rejected-duplicate");
  assert.equal(
    (updateIntakeVerdict(view(f4), update({
      findingId: "M1", to: "closed-residual", dispositionBy: "owner", authority: "policy:X",
    })) as { refusal: string }).refusal,
    "edge2-no-strand-proof",
    "C1-F2: view resolves no strand => edge2-no-strand-proof through the door",
  );
  // a strandProofs map with NO entry for the finding behaves the same
  // (absent = null = fail closed).
  const f5 = fx({
    findings: new Map([["M1", finding({ id: "M1" })]]),
    order: ["M1"],
    unclean: new Set(["M1"]),
  });
  f5.closures.set("M1", "superseded");
  assert.equal(
    (updateIntakeVerdict(view(f5), update({
      findingId: "M1", to: "closed-residual", dispositionBy: "owner", authority: "policy:X",
    })) as { refusal: string }).refusal,
    "edge2-no-strand-proof",
    "absent proof key fails closed exactly like an explicit null",
  );
});

test("C1-F3: reopenEdgesOk re-checks the caller operands against the view (divergent closure / foreign finding refuse already-closed)", () => {
  const minor = finding({ id: "F1", severity: "minor", repro: reproNoNone });
  const act = dispositionAct({ id: "A1" });
  const f = fx({
    findings: new Map([["F1", minor], ["F2x", finding({ id: "F2x", severity: "minor", repro: reproNoNone })]]),
    closures: new Map([["F1", "accepted-fix" as UpdateTo]]), // the LOG says accepted-fix…
    acts: new Map([["A1", act]]),
    order: ["F1"],
    unclean: new Set(["F1"]),
  });
  const v = view(f);
  // …yet the caller supplies `rejected-duplicate` (a cured closure the
  // edge-1 door would otherwise accept). The view wins: refusal.
  const divergent = reopenEdgesOk({
    view: v,
    finding: minor,
    currentClosure: "rejected-duplicate",
    update: update({
      to: "accepted-fix", dispositionBy: "owner", authority: "A1", reproRunRef: null, reason: "owner reason",
    }),
    r4UncleanNeedsOwner: true,
  });
  assert.deepEqual(divergent, { ok: false, refusal: "already-closed" },
    "a stale caller closure diverging from view.closureOf refuses already-closed");
  // Consistent closure passes the check (control):
  const ok = reopenEdgesOk({
    view: v,
    finding: minor,
    currentClosure: "accepted-fix",
    update: update({
      to: "accepted-fix", dispositionBy: "owner", authority: "A1", reproRunRef: null, reason: "owner reason",
    }),
    r4UncleanNeedsOwner: true,
  });
  assert.equal((ok as { refusal: string }).refusal, "edge1-bad-closure",
    "consistent closure proceeds to the real edge adjudication (accepted-fix is not a cured closure)");
  // A finding carried for a DIFFERENT target id: same refusal.
  const foreign = reopenEdgesOk({
    view: v,
    finding: f.findings.get("F2x")!,
    currentClosure: "accepted-fix", // matches F1's closure — the id check must fire
    update: update({
      findingId: "F1", to: "accepted-fix", dispositionBy: "owner", authority: "A1", reproRunRef: null, reason: "owner reason",
    }),
    r4UncleanNeedsOwner: true,
  });
  assert.deepEqual(foreign, { ok: false, refusal: "already-closed" },
    "a carried finding whose id ≠ update.findingId refuses already-closed");
});

/* ================= closed-code-set guards ============================ */

test("disposition-side refusal codes are a closed table (union members join the table)", () => {
  const codes = dispositionRefusalCodes();
  assert.equal(new Set(codes).size, codes.length, "no duplicate codes");
  // The mapping-named vectors all live inside the closed table:
  for (const c of ["already-closed", "target-not-found", "edge1-not-minor", "edge1-reason-mismatch", "edge2-no-strand-proof", "edge2-strand-b-minor-takes-edge1", "supersede-bad-target", "accepted-fix-run-not-green", "refuted-run-baseline-mismatch", "accepted-fix-artifact-unbound"]) {
    assert.ok(codes.includes(c), `table carries ${c}`);
  }
});

test("C1-F7: the compile-time totality map and the frozen table agree (both self-check directions are non-vacuous)", () => {
  // `__REFUSAL_TOTALITY` is Record<DispositionRefusal, true> built
  // from the same literal list — a union member missing from the
  // list FAILS COMPILATION (totality direction); the list is typed
  // `readonly DispositionRefusal[]` — an entry outside the union
  // fails compilation too (subset direction). Runtime equality pins
  // the two enumerations:
  const mapKeys = Object.keys(__REFUSAL_TOTALITY).sort();
  const table = [...dispositionRefusalCodes()].sort();
  assert.deepEqual(mapKeys, table, "totality map keys === frozen table entries");
  assert.equal(table.length, mapKeys.length);
  // the new C1-F9 code joined both enumerations:
  assert.equal(__REFUSAL_TOTALITY["target-not-found"], true);
});

test("C1-F10: an unknown strand discriminant is NOT walked into strand (b) — fails closed as no-strand-proof", () => {
  const member = finding({ id: "M1" });
  const survivor = finding({ id: "S1" });
  const f = fx({
    findings: new Map([["M1", member], ["S1", survivor]]),
    order: ["S1", "M1"],
  });
  f.closures.set("S1", "rejected-refuted"); // (b)'s checks WOULD pass — must never run
  dupClosure("M1", f);
  const bogus = { strand: "c", survivorFindingId: "S1", survivorReproRunRef: "RREF" } as unknown as Edge2StrandProof;
  assert.equal(
    (reopenEdgesOk({
      view: view(f), finding: member, currentClosure: "rejected-duplicate",
      update: update({ findingId: "M1", to: "closed-residual", dispositionBy: "owner", authority: "policy:X" }),
      r4UncleanNeedsOwner: true, strandProof: bogus,
    }) as { refusal: string }).refusal,
    "edge2-no-strand-proof",
    "the two strands are jointly exhaustive; an unknown discriminant fails closed",
  );
});

test("C1-F11 (NDR-s clause consumer contract, F3 fold site): a refuted survivor's evidence can only ever be consumed where the register's clause CANNOT fire — a live corrected claim never discharges through resolveNoLiveTip", () => {
  // The fold's ONLY admissible discharge gate against a refuted
  // survivor is `refutedSurvivor && !correctionViewMissing &&
  // !ambiguousCorrector` (resolveNoLiveTip's precondition). Pin the
  // documented contract (no wire fields invented):
  //   1. CORRECTED CLAIM LIVE (a resolvable corrector exists): the
  //      walk CONTINUES to the corrector — `refutedSurvivor` is
  //      false, so `dischargeRidesSurvivorRefutation` is structurally
  //      false: the duplicate resolves through the live tip's row,
  //      never the refuted member's evidence.
  const refuted = { id: "M", closure: "rejected-refuted" as const, refutationValid: true, reproDigest: "dM" };
  const dupe = { id: "X", closure: "rejected-duplicate" as const, survivor: "M" };
  const corrector: TipMember = { id: "D", closure: "open", corrects: "M", reproDigest: "dD" };
  const liveRes = effectiveLiveTip([refuted, dupe], undefined, (rid) => (rid === "M" ? corrector : null));
  assert.equal(liveRes.refutedSurvivor, false, "a live corrector (the corrected claim) — the walk never lands on the refuted member");
  assert.equal(liveRes.effectiveTip, "D", "the duplicate resolves through the LIVE corrected claim's row");

  //   2. UNPROBED correction lineage (no resolver): the branch is
  //      needs-owner — no discharge rides the refuted evidence.
  const unprobed = effectiveLiveTip([refuted, dupe]);
  assert.equal(unprobed.refutedSurvivor, true);
  assert.equal(unprobed.correctionViewMissing, true, "unprobed — the resolveNoLiveTip gate is INADMISSIBLE");

  //   3. REFUTED SURVIVOR WITH A PROVED-ABSENT corrector (resolver
  //      called, returned null): the gate is admissible, but then
  //      `duplicateOfCorrectedClaim` is FALSE by proof (no corrector
  //      exists ⇒ the claim is not a corrected claim) — the exact
  //      operand the refutedEvidenceDischargeOk clause needs is
  //      structurally unavailable at this site, so no wiring can add
  //      protection the gate does not already carry.
  const proved = effectiveLiveTip([refuted, dupe], undefined, () => null);
  assert.equal(proved.refutedSurvivor, true);
  assert.equal(proved.correctionViewMissing, false, "resolver PROVED no corrector exists");
  assert.equal(proved.ambiguousCorrector, false);
  // and the predicate itself is the documented refusal for the triple
  // the gate cannot produce simultaneously:
  assert.equal(
    refutedEvidenceDischargeOk({
      survivorClosedRejectedRefuted: proved.refutedSurvivor,
      dischargeRidesSurvivorRefutation: true, // hypothetical consumer
      duplicateOfCorrectedClaim: true, // unreachable here — proved ABSENT
    }),
    false,
    "consumer obligation (docs/11 NDR-s): a duplicate of a CORRECTED claim never rides a refuted survivor's evidence",
  );
});
