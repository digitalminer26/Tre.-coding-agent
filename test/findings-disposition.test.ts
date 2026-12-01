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
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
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
  ownEffectiveSurvivor,
  filingActIdFromFinding,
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
  over: Partial<OwnerAct> & { id: string; reason?: string | null; findingId?: string; toStatus?: UpdateTo; fromStatus?: string; reproRunRef?: string | null },
): OwnerAct {
  return {
    schema: "tre-supervisor/1",
    ts: 1,
    episodeId: "ep1",
    kind: "owner-act",
    op: "finding-disposition",
    payload: {
      findingId: over.findingId ?? "F1",
      fromStatus: over.fromStatus ?? "open",
      toStatus: over.toStatus ?? "accepted-fix",
      basisRef: null,
      reproRunRef: over.reproRunRef ?? null,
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
  /** cycle-1 terra F1: the FULL identity triple (§14.10.3 record
   * shape) — outcome alone let an unrelated withdrawn disposition
   * carry edge (2) */
  integrity: Map<string, { outcome: "refiled" | "withdrawn"; faultId: string; actId: string }>;
  /** cycle-1 terra F1: the fault hop disposition→fault (damaged actId) */
  faults: Map<string, { actId: string }>;
  /** cycle-1 terra F2: findingId -> the update record that CURRENTLY
   * closed it (absent = open/unresolvable) */
  closureUpdates: Map<string, AuditFindingUpdate>;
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
  /** terra F5 (cycle 3): the view's placement witness — TRUE (default)
   * iff the proof lives in the update's authority chain; false = the
   * chain does not carry it (fail closed). */
  proofPlacementOk?: boolean;
  /** terra F1 (cycle 2): correction-successor index for
   * `correctorsOf` (NDR-n fold lookup; default empty = none). */
  correctors?: Map<string, AuditFinding[]>;
  /** ids whose OWN `correctionOf` edge is retired (v35
   * `lineage-edge-retire`); default empty = all edges live. */
  retiredCorrectionEdges?: Set<string>;
}

/** terra F5 (cycle 3): sign a proof as the owner unless it already
 * states provenance — placement in the authority chain includes its
 * authorship, and the fixture models a well-formed caller. Probes of
 * the provenance door pass their proof literals directly or clear
 * the field. */
function ownerProof<T extends Edge2StrandProof>(proof: T): T {
  return proof.provenance === undefined
    ? { ...proof, provenance: { role: "owner", principal: "owner@host" } }
    : proof;
}

function view(f: Fixture): PrefixView {
  return {
    findFinding: (id) => f.findings.get(id) ?? null,
    closureOf: (id) => f.closures.get(id) ?? null,
    findRun: (id) => f.runs.get(id) ?? null,
    findOwnerAct: (id) => f.acts.get(id) ?? null,
    findIntegrityDisposition: (id) => f.integrity.get(id) ?? null,
    findIntegrityFault: (id) => f.faults.get(id) ?? null,
    // cycle-2 terra F4: the view resolves the filing act FROM THE
    // RECORD per the §14.10.1 entry-mode table (owner-act mode ⇒
    // ownerActRef; every other mode ⇒ null). The old fixture answered
    // from a standalone map, which could manufacture the association
    // for a finding whose records carry none.
    filingActIdOf: (finding) => filingActIdFromFinding(finding),
    closureUpdateOf: (findingId) => f.closureUpdates.get(findingId) ?? null,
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
    // terra F5 (cycle 3): placement witness — default TRUE (the
    // chain carries the proof); fixture variant false = unplaced.
    strandProofPlacementOk: () => f.proofPlacementOk !== false,
    // terra F1 (cycle 2): correction-successor lookup — index over
    // `correctors`, else scan `findings` by correctionOf.
    correctorsOf: (targetId) => {
      const listed = f.correctors?.get(targetId);
      if (listed) return listed;
      return [...f.findings.values()].filter((c) => c.correctionOf === targetId);
    },
    isCorrectionEdgeRetired: (correctorId) => f.retiredCorrectionEdges?.has(correctorId) === true,
    // ROUND-3 F6: the owner disposition act canonicalized for the
    // update — resolved from the update's authority exactly as the
    // edge routes resolve it (non-finding-disposition ops and
    // unresolved authorities are `undefined`).
    findOwnerDispositionAct: (update) => {
      if (update.authority === null) return undefined;
      const act = f.acts.get(update.authority);
      return act !== undefined && act.op === "finding-disposition"
        ? (act as OwnerAct<"finding-disposition">)
        : undefined;
    },
  };
}

function fx(p: Partial<Fixture>): Fixture {
  return {
    findings: new Map(), closures: new Map(), runs: new Map(), acts: new Map(),
    integrity: new Map(), faults: new Map(), closureUpdates: new Map(),
    order: [], unclean: new Set(), baselines: new Map(),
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
    // ROUND-3 F4/F6 fixture coherence: a positive act for a target
    // closed as `closure` names THAT state in `fromStatus` (the act
    // stamps the state the transition leaves).
    const act = dispositionAct({ id: "A1", fromStatus: closure });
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
  // C2-F3 (cycle-1b terra F3): S0 is an OWNER-ACT-MODE finding — the
  // durable records themselves carry the filing act (ownerActRef =
  // FA-S0), so the fixture cannot manufacture the association for an
  // intake-origin finding (the §14.10.1 entry-mode derivation).
  const survivorS0 = finding({ id: "S0", origin: "owner", originRef: null, ownerActRef: "FA-S0" });
  const f = fx({
    findings: new Map([["M1", member], ["S0", survivorS0], ["X", finding({ id: "X", origin: "owner", originRef: null, ownerActRef: "FA-X" })]]),
    // C1B-F1: full identity triple — the fault's damaged actId must
    // be the survivor's OWN filing act. C2-F3: D-OTHER is the
    // coherent disposition of a DIFFERENT survivor X's own fault
    // (FLT-X damaged FA-X) — structurally valid, but not M1's.
    integrity: new Map([
      ["D-WD", { outcome: "withdrawn" as const, faultId: "FLT", actId: "DA-1" }],
      ["D-RF", { outcome: "refiled" as const, faultId: "FLT", actId: "DA-1" }],
      ["D-OTHER", { outcome: "withdrawn" as const, faultId: "FLT-X", actId: "DA-2" }],
      ["D-NOFAULT", { outcome: "withdrawn" as const, faultId: "FLT-GONE", actId: "DA-1" }],
    ]),
    faults: new Map([["FLT", { actId: "FA-S0" }], ["FLT-X", { actId: "FA-X" }]]),
    // C1B-F3: the authority must resolve to an owner finding-disposition
    // act naming this finding + this transition.
    acts: new Map([
      ["A-RES", dispositionAct({ id: "A-RES", findingId: "M1", toStatus: "closed-residual", fromStatus: "rejected-duplicate" })],
      ["A-WRONG", dispositionAct({ id: "A-WRONG", findingId: "M1", toStatus: "accepted-fix" })],
    ]),
    order: ["S0", "X", "M1"],
  });
  dupClosure("M1", f);
  // C2-F1 (cycle-1b terra F1, BLOCKER): M1's OWN closure link points
  // at S0 — strand (a) fires because the member's own chain is
  // UNCLEAN, so the cited survivor must BE that chain's effective
  // survivor. Without this link no strand (a) proof passes at all.
  f.closureUpdates.set("M1", update({
    id: "U-M1", findingId: "M1", to: "rejected-duplicate", dispositionBy: "owner", supersedes: "S0",
  }));
  const v = view(f);
  const base = (proof: Edge2StrandProof | null | undefined, unclean: boolean, authority = "A-RES") =>
    reopenEdgesOk({
      view: v, finding: member, currentClosure: "rejected-duplicate",
      // ROUND-3 F3 fixture coherence: the owner update transcribes
      // the act it cites (reason echo, §14.10.3 closed payload).
      update: update({ findingId: "M1", to: "closed-residual", dispositionBy: "owner", authority, reason: "owner reason" }),
      r4UncleanNeedsOwner: unclean,
      // terra F5 (cycle 3): the fixture models a well-formed caller
      // — proofs arrive owner-signed & placed; the provenance door
      // itself has its own probe test below.
      strandProof: proof === null || proof === undefined ? proof : ownerProof(proof),
    });

  // C1B-F3 (terra F3): a bare non-null authority that resolves to no
  // owner act is NOT an act — refused before any strand is touched.
  assert.equal(
    (base({ strand: "a", survivorFindingId: "S0", withdrawalDispositionRecordId: "D-WD" }, true, "policy:X") as { refusal: string }).refusal,
    "edge2-act-unresolved",
    "terra F3: 'policy:X' authority with no owner act => edge2-act-unresolved",
  );
  assert.equal(
    (base({ strand: "a", survivorFindingId: "S0", withdrawalDispositionRecordId: "D-WD" }, true, "A-WRONG") as { refusal: string }).refusal,
    "edge2-act-payload-mismatch",
    "terra F3: act payload names another transition => mismatch",
  );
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
  // C1B-F1 (terra F1): a coherent WITHDRAWN disposition of an
  // UNRELATED filing (X's own fault damaged X's own filing act)
  // still does NOT carry M1's edge — the damaged act must be the
  // SURVIVOR's filing act.
  assert.equal(
    (base({ strand: "a", survivorFindingId: "S0", withdrawalDispositionRecordId: "D-OTHER" }, true) as { refusal: string }).refusal,
    "edge2-strand-a-unresolved",
    "terra F1: withdrawn disposition of another finding's act fails closed",
  );
  // …and neither does one whose fault hop is unresolvable.
  assert.equal(
    (base({ strand: "a", survivorFindingId: "S0", withdrawalDispositionRecordId: "D-NOFAULT" }, true) as { refusal: string }).refusal,
    "edge2-strand-a-unresolved",
    "terra F1: unresolvable fault hop fails closed",
  );
  // C2-F1 (cycle-1b terra F1, BLOCKER): the FULLY coherent chain of
  // an UNRELATED refuted survivor X (X's fault damaged X's own
  // filing act; X closed rejected-refuted) is refused — the cited
  // survivor must be M1's OWN effective survivor, not any finding
  // with a self-consistent withdrawal chain.
  f.closures.set("X", "rejected-refuted");
  f.runs.set("RX", run({ id: "RX", findingId: "X", result: "not-reproduced" }));
  f.closureUpdates.set("X", update({ id: "UX", findingId: "X", to: "rejected-refuted", reproRunRef: "RX" }));
  assert.equal(
    (base({ strand: "a", survivorFindingId: "X", withdrawalDispositionRecordId: "D-OTHER" }, true) as { refusal: string }).refusal,
    "edge2-strand-a-unresolved",
    "terra C2-F1: unrelated survivor with a coherent chain fails closed",
  );
  // A chain whose member link is UNRESOLVABLE fails closed too.
  f.closureUpdates.delete("M1");
  assert.equal(
    (base({ strand: "a", survivorFindingId: "S0", withdrawalDispositionRecordId: "D-WD" }, true) as { refusal: string }).refusal,
    "edge2-strand-a-unresolved",
    "terra C2-F1: unresolvable own-link walk fails closed",
  );
  f.closureUpdates.set("M1", update({
    id: "U-M1", findingId: "M1", to: "rejected-duplicate", dispositionBy: "owner", supersedes: "S0",
  }));
  // full strand (a) proof: accepted (withdrawn disposition whose
  // fault damaged the survivor's OWN filing act, the survivor being
  // the member's own effective survivor)
  assert.deepEqual(
    base({ strand: "a", survivorFindingId: "S0", withdrawalDispositionRecordId: "D-WD" }, true),
    { ok: true, reopened: true, edge: 2 },
  );
});

test("ndr-p edge (2) strand (b): refuted survivor + valid refutation re-derived; minor keeps edge (1); bad survivor refuses", () => {
  const member = finding({ id: "M1" }); // major
  const survivor = finding({ id: "S1" });
  const refRun = run({ id: "RREF", findingId: "S1", result: "not-reproduced", executedArtifactDigest: BASELINE });
  const refRun2 = run({ id: "RREF2", findingId: "S1", result: "not-reproduced", executedArtifactDigest: BASELINE });
  const badRefRun = run({ id: "RBAD", findingId: "S1", result: "green" });
  const f = fx({
    findings: new Map([["M1", member], ["S1", survivor], ["S2", finding({ id: "S2" })]]),
    runs: new Map([["RREF", refRun], ["RREF2", refRun2], ["RBAD", badRefRun]]),
    // C1B-F3: owner finding-disposition act for M1/closed-residual
    // (ROUND-3 F3 coherence: fromStatus echoes the member's closure)
    acts: new Map([["A-RES", dispositionAct({ id: "A-RES", findingId: "M1", toStatus: "closed-residual", fromStatus: "superseded" })]]),
    order: ["S1", "S2", "M1"],
  });
  f.closures.set("S1", "rejected-refuted");
  f.closures.set("S2", "accepted-fix"); // NOT refuted-closed
  dupClosure("M1", f, "superseded");
  // C1B-F2 (terra F2): M1's CURRENT closure link is its OWN owner
  // update superseding S1; S1's current closure cites RREF.
  f.closureUpdates.set("M1", update({
    id: "U-M1", findingId: "M1", to: "superseded", dispositionBy: "owner", supersedes: "S1",
  }));
  f.closureUpdates.set("S1", update({
    id: "U-S1", findingId: "S1", to: "rejected-refuted", reproRunRef: "RREF",
  }));
  const v = view(f);
  const go = (sev: Severity, survivorId: string, runRef: string) =>
    reopenEdgesOk({
      view: v,
      finding: finding({ id: "M1", severity: sev }),
      currentClosure: "superseded",
      // ROUND-3 F3 coherence: update transcribes the cited act
      update: update({ findingId: "M1", to: "closed-residual", dispositionBy: "owner", authority: "A-RES", reason: "owner reason" }),
      r4UncleanNeedsOwner: true,
      strandProof: ownerProof({ strand: "b", survivorFindingId: survivorId, survivorReproRunRef: runRef }),
    });

  // valid strand (b): survivor refuted + refutation re-validates via NDR-s
  assert.deepEqual(go("major", "S1", "RREF"), { ok: true, reopened: true, edge: 2 });
  // survivor's refutation must be VALID (green run is not a refutation)
  assert.equal((go("major", "S1", "RBAD") as { refusal: string }).refusal, "edge2-strand-b-refutation-invalid");
  // survivor must be CLOSED rejected-refuted
  assert.equal((go("major", "S2", "RREF") as { refusal: string }).refusal, "edge2-strand-b-bad-survivor");
  assert.equal((go("major", "SGONE", "RREF") as { refusal: string }).refusal, "edge2-strand-b-bad-survivor");
  // C1B-F2 (terra F2): a VALID refutation the survivor's CURRENT
  // closure does not cite is a stale/unused refutation — refused.
  assert.equal((go("major", "S1", "RREF2") as { refusal: string }).refusal, "edge2-strandb-run-closure-mismatch");
  // C1B-F2 (terra F2): a survivor that is NOT the member's own
  // closure link refuses (unrelated refuted finding X cannot carry
  // the edge even with a valid cited refutation).
  f.findings.set("X", finding({ id: "X" }));
  f.closures.set("X", "rejected-refuted");
  f.closureUpdates.set("X", update({ id: "U-X", findingId: "X", to: "rejected-refuted", reproRunRef: "RX" }));
  f.runs.set("RX", run({ id: "RX", findingId: "X", result: "not-reproduced", executedArtifactDigest: BASELINE }));
  assert.equal((go("major", "X", "RX") as { refusal: string }).refusal, "edge2-strand-b-bad-survivor",
    "terra F2: unrelated refuted finding is not the member's own closure link");
  // …and neither is the member's own link when it is MACHINE-made.
  f.closureUpdates.set("M1", update({
    id: "U-M1-M", findingId: "M1", to: "superseded", dispositionBy: "orchestrator", supersedes: "S1",
  }));
  assert.equal((go("major", "S1", "RREF") as { refusal: string }).refusal, "edge2-strand-b-bad-survivor",
    "terra F2: a machine-made closure link is not owner-authorized");
  f.closureUpdates.set("M1", update({
    id: "U-M1", findingId: "M1", to: "superseded", dispositionBy: "owner", supersedes: "S1",
  }));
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

test("C2-F2 (cycle-1b terra F2): strand (b) admits the TRANSITIVE own-effective-link chain (NDR-n step-2 transshipment M -> E -> S)", () => {
  // Append order S, E, M: E closed as duplicate of S; M closed by an
  // OWNER link to E; S later refuted with run R. M's RAW link names
  // E, its EFFECTIVE survivor (NDR-n step 2) is S — the v1 raw-link
  // equality refused this register-admitted case (an OVER); the
  // visit-once walk admits it.
  const survivor = finding({ id: "S" });
  const f = fx({
    findings: new Map([["S", survivor], ["E", finding({ id: "E" })], ["M", finding({ id: "M" })]]),
    runs: new Map([["RREF", run({ id: "RREF", findingId: "S", result: "not-reproduced", executedArtifactDigest: BASELINE })]]),
    acts: new Map([["A-RES", dispositionAct({ id: "A-RES", findingId: "M", toStatus: "closed-residual", fromStatus: "superseded" })]]),
    order: ["S", "E", "M"],
  });
  f.closures.set("S", "rejected-refuted");
  f.closures.set("E", "rejected-duplicate");
  f.closures.set("M", "superseded");
  f.closureUpdates.set("M", update({ id: "U-M", findingId: "M", to: "superseded", dispositionBy: "owner", supersedes: "E" }));
  f.closureUpdates.set("E", update({ id: "U-E", findingId: "E", to: "rejected-duplicate", dispositionBy: "owner", supersedes: "S" }));
  f.closureUpdates.set("S", update({ id: "U-S", findingId: "S", to: "rejected-refuted", reproRunRef: "RREF" }));
  const v = view(f);
  const go = () =>
    reopenEdgesOk({
      view: v,
      finding: finding({ id: "M" }), // major
      currentClosure: "superseded",
      update: update({ findingId: "M", to: "closed-residual", dispositionBy: "owner", authority: "A-RES", reason: "owner reason" }),
      r4UncleanNeedsOwner: true,
      strandProof: ownerProof({ strand: "b", survivorFindingId: "S", survivorReproRunRef: "RREF" }),
    });
  assert.deepEqual(go(), { ok: true, reopened: true, edge: 2 },
    "transshipment: M judged by its own effective link to S");
  // ROUND-3 F2 fold (NDR-n step 2 lines 2051–2055 / NDR-p "the
  // member's own link is owner-authorized"): an INTERMEDIATE hop
  // being machine-made does NOT strip the strand — each member is
  // judged by its OWN link (the cycle-2 all-hops aggregation was
  // the OVER the round-3 audit named; the machine-made OWN link
  // negative is pinned in the strand-(b) test above).
  f.closureUpdates.set("E", update({ id: "U-E2", findingId: "E", to: "rejected-duplicate", dispositionBy: "orchestrator", supersedes: "S" }));
  assert.deepEqual(go(), { ok: true, reopened: true, edge: 2 },
    "terra round-3 F2: a machine-made intermediate hop never launders, but does not refuse either — M is judged by its own link");
  f.closureUpdates.set("E", update({ id: "U-E", findingId: "E", to: "rejected-duplicate", dispositionBy: "owner", supersedes: "S" }));
});

test("C2-F2e (bounded, own-dup-cycle-off): a cyclic own-chain has no effective survivor — killable child", () => {
  // Intake-invalid robustness probe (docs/11:2086–2109): a CYCLE
  // in the member's own chain (M -> E -> M) has no effective
  // survivor: visit-once repeat fails closed (NDR-n R5-C18-4). The
  // walk is synchronous, so it runs in a killable child with a
  // deadline: removing the dup-cycle guard (mutant
  // own-dup-cycle-off) must FAIL this test, not hang the suite. The
  // env flag is set only on the child and prevents recursion.
  if (process.env.TRE_C2F2_CYCLE_PIN_CHILD !== "1") {
    const env: NodeJS.ProcessEnv = { ...process.env, TRE_C2F2_CYCLE_PIN_CHILD: "1" };
    delete env.NODE_TEST_CONTEXT;
    const child = spawnSync(process.execPath, [
      "--test-name-pattern=^C2-F2e \\(bounded, own-dup-cycle-off\\):", fileURLToPath(import.meta.url),
    ], { env, timeout: 5000, killSignal: "SIGKILL", encoding: "utf8" });
    assert.ifError(child.error);
    assert.equal(child.status, 0, `cyclic own-chain subprocess failed:\n${child.stdout}\n${child.stderr}`);
    assert.match(child.stdout, /# pass 1\b/, "the isolated cyclic own-chain test must actually execute");
    return;
  }
  const f = fx({
    findings: new Map([["S", finding({ id: "S" })], ["E", finding({ id: "E" })], ["M", finding({ id: "M" })]]),
    runs: new Map([["RREF", run({ id: "RREF", findingId: "S", result: "not-reproduced", executedArtifactDigest: BASELINE })]]),
    acts: new Map([["A-RES", dispositionAct({ id: "A-RES", findingId: "M", toStatus: "closed-residual", fromStatus: "superseded" })]]),
    order: ["S", "E", "M"],
  });
  f.closures.set("S", "rejected-refuted");
  f.closures.set("E", "rejected-duplicate");
  f.closures.set("M", "superseded");
  f.closureUpdates.set("M", update({ id: "U-M", findingId: "M", to: "superseded", dispositionBy: "owner", supersedes: "E" }));
  // CYCLE: E duplicates M while M is superseded by E.
  f.closureUpdates.set("E", update({ id: "U-E3", findingId: "E", to: "rejected-duplicate", dispositionBy: "owner", supersedes: "M" }));
  f.closureUpdates.set("S", update({ id: "U-S", findingId: "S", to: "rejected-refuted", reproRunRef: "RREF" }));
  const v = view(f);
  assert.equal(
    (reopenEdgesOk({
      view: v,
      finding: finding({ id: "M" }), // major
      currentClosure: "superseded",
      update: update({ findingId: "M", to: "closed-residual", dispositionBy: "owner", authority: "A-RES", reason: "owner reason" }),
      r4UncleanNeedsOwner: true,
      strandProof: ownerProof({ strand: "b", survivorFindingId: "S", survivorReproRunRef: "RREF" }),
    }) as { refusal: string }).refusal,
    "edge2-strand-b-bad-survivor",
    "cyclic own-chain: no effective survivor, fails closed");
});

test("C2-F4 (cycle-1b terra F4): filingActIdFromFinding follows the §14.10.1 entry-mode table — only owner-act mode HAS a filing act", () => {
  const ownerAct = finding({ id: "O", origin: "owner", originRef: null, ownerActRef: "AO" });
  // auditor-intake (fixture default origin/originRef): even a STRAY
  // ownerActRef field must not manufacture a filing act (terra F4 —
  // the entry-mode table governs, not the bare field).
  const intake = finding({ id: "I", ownerActRef: "STALE-I" });
  const derived = finding({
    id: "D", origin: "auditor", originRef: { origin: "supervisor-derived", fromRefusalId: "RF1" }, ownerActRef: null,
  });
  assert.equal(filingActIdFromFinding(ownerAct), "AO");
  assert.equal(filingActIdFromFinding(intake), null,
    "auditor intake has NO owner filing act — strand (a) fails closed for it");
  assert.equal(filingActIdFromFinding(derived), null,
    "supervisor-derived has NO owner filing act");
});

/* ================= terra F5 (cycle 3) — strand-proof provenance ===== */

test("ROUND-3 F5 fold: the strand-proof DOOR is PLACEMENT in the update's authority chain — authorship checks (the round-2 invention) are gone; unplaced fails before strand obligations", () => {
  const member = finding({ id: "M1" });
  const survivor = finding({ id: "S0", origin: "owner", originRef: null, ownerActRef: "FA-S0" });
  const f = fx({
    findings: new Map([["M1", member], ["S0", survivor]]),
    integrity: new Map([["D-WD", { outcome: "withdrawn" as const, faultId: "FLT", actId: "DA-1" }]]),
    faults: new Map([["FLT", { actId: "FA-S0" }]]),
    acts: new Map([["A-RES", dispositionAct({ id: "A-RES", findingId: "M1", toStatus: "closed-residual", fromStatus: "rejected-duplicate" })]]),
    order: ["S0", "M1"],
    unclean: new Set(["M1"]),
  });
  f.closures.set("M1", "rejected-duplicate");
  f.closureUpdates.set("M1", update({
    id: "U-M1", findingId: "M1", to: "rejected-duplicate", dispositionBy: "owner", supersedes: "S0",
  }));
  const v = view(f);
  const goodStrandA = { strand: "a", survivorFindingId: "S0", withdrawalDispositionRecordId: "D-WD" } as const;
  const go = (proof: Edge2StrandProof) =>
    reopenEdgesOk({
      view: v, finding: member, currentClosure: "rejected-duplicate",
      update: update({ findingId: "M1", to: "closed-residual", dispositionBy: "owner", authority: "A-RES", reason: "owner reason" }),
      r4UncleanNeedsOwner: true, strandProof: proof,
    });

  // ROUND-3 F5 (terraform, qualified MAJOR): the round-2 provenance
  // door (role === "owner", non-empty principal on `proof.provenance`)
  // was an INVENTED constraint — no NDR text (2209–2229, 2258–2259)
  // speaks of the proof's AUTHOR; NDR-q speaks only of placement "in
  // the update's authority". Owner identity is enforced one level up:
  // only an owner finding-disposition ACT resolving from the
  // authority carries this edge (pinned in the strand-(a) test).
  // So an UNSIGNED proof over a coherent chain now PASSES, and so do
  // author-attribution variants — none of them load-bearing.
  assert.deepEqual(go(goodStrandA), { ok: true, reopened: true, edge: 2 },
    "round-3 F5: absence of authorship is NOT a refusal — the invented door is gone");
  for (const prov of [
    { role: "auditor", principal: "auditor@host" },
    { role: "machine", principal: "machine@host" },
    { role: "owner" },
    { role: "owner", principal: "" },
  ] as const) {
    assert.deepEqual(go({ ...goodStrandA, provenance: prov }), { ok: true, reopened: true, edge: 2 },
      `round-3 F5: provenance ${JSON.stringify(prov)} carries nothing either way`);
  }
  // The placement door REMAINS: view's witness false — the proof is
  // not carried by the update's authority chain — fails BEFORE the
  // strand obligations are walked.
  const f2 = fx({ ...f, proofPlacementOk: false });
  assert.equal(
    (reopenEdgesOk({
      view: view(f2), finding: member, currentClosure: "rejected-duplicate",
      update: update({ findingId: "M1", to: "closed-residual", dispositionBy: "owner", authority: "A-RES", reason: "owner reason" }),
      r4UncleanNeedsOwner: true, strandProof: goodStrandA,
    }) as { refusal: string }).refusal,
    "edge2-strand-proof-unplaced",
    "NDR-q placement: an unplaced proof fails before the strand obligations are walked",
  );
  // placement door precedes the strand obligations: a proof whose
  // strand would otherwise FAIL is refused for the placement reason.
  const f3 = fx({ ...f, proofPlacementOk: false });
  assert.equal(
    (reopenEdgesOk({
      view: view(f3), finding: member, currentClosure: "rejected-duplicate",
      update: update({ findingId: "M1", to: "closed-residual", dispositionBy: "owner", authority: "A-RES", reason: "owner reason" }),
      r4UncleanNeedsOwner: true,
      strandProof: { strand: "a", survivorFindingId: "SGONE", withdrawalDispositionRecordId: "D-WD" },
    }) as { refusal: string }).refusal,
    "edge2-strand-proof-unplaced",
    "round-3 F5: placement is checked BEFORE strand obligations",
  );
  // …and a PLACED proof with a bogus survivor keeps the strand refusal.
  assert.equal((go({ strand: "a", survivorFindingId: "SGONE", withdrawalDispositionRecordId: "D-WD" }) as { refusal: string }).refusal,
    "edge2-strand-a-unresolved",
    "a placed but unsound strand still fails closed on the strand");
});

test("terra F5 (cycle 3): closureUpdateOf open-vs-unresolvable conformance is ENFORCED — a self-contradicting view fails the own-chain walk closed, never reads as open", () => {
  const member = finding({ id: "M1" });
  const survivor = finding({ id: "S0", origin: "owner", originRef: null, ownerActRef: "FA-S0" });
  const f = fx({
    findings: new Map([["M1", member], ["S0", survivor]]),
    integrity: new Map([["D-WD", { outcome: "withdrawn" as const, faultId: "FLT", actId: "DA-1" }]]),
    faults: new Map([["FLT", { actId: "FA-S0" }]]),
    acts: new Map([["A-RES", dispositionAct({ id: "A-RES", findingId: "M1", toStatus: "closed-residual", fromStatus: "rejected-duplicate" })]]),
    order: ["S0", "M1"],
    unclean: new Set(["M1"]),
  });
  f.closures.set("M1", "rejected-duplicate");
  f.closureUpdates.set("M1", update({
    id: "U-M1", findingId: "M1", to: "rejected-duplicate", dispositionBy: "owner", supersedes: "S0",
  }));
  const go = () =>
    reopenEdgesOk({
      view: view(f), finding: member, currentClosure: "rejected-duplicate",
      update: update({ findingId: "M1", to: "closed-residual", dispositionBy: "owner", authority: "A-RES", reason: "owner reason" }),
      r4UncleanNeedsOwner: true,
      strandProof: ownerProof({ strand: "a", survivorFindingId: "S0", withdrawalDispositionRecordId: "D-WD" }),
    });
  assert.deepEqual(go(), { ok: true, reopened: true, edge: 2 }, "consistent view: baseline");

  // (1) closed-declared with NO current-closure record → the walk's
  // required closer is unresolvable — refused, NOT read as open
  // (open M1 would have left M1 itself as the 'survivor' and taken a
  // different refusal path).
  f.closureUpdates.delete("M1");
  assert.equal((go() as { refusal: string }).refusal, "edge2-strand-a-unresolved",
    "terra F5: closed-declared with a missing record fails the walk closed");

  // (2) record whose `to` contradicts the declared closure → same.
  f.closureUpdates.set("M1", update({
    id: "U-M1B", findingId: "M1", to: "superseded", dispositionBy: "owner", supersedes: "S0",
  }));
  assert.equal((go() as { refusal: string }).refusal, "edge2-strand-a-unresolved",
    "terra F5: a record contradicting closureOf fails the walk closed");

  // (3) the CONVERSE on a HOP: an OPEN-declared survivor carrying a
  // closer record (impossible per the contract) — the walk hits the
  // lie at S0 and fails closed rather than trusting it.
  f.closureUpdates.delete("M1");
  f.closureUpdates.set("S0", update({
    id: "U-S0-LIE", findingId: "S0", to: "superseded", dispositionBy: "owner", supersedes: "M1",
  }));
  f.closureUpdates.set("M1", update({
    id: "U-M1", findingId: "M1", to: "rejected-duplicate", dispositionBy: "owner", supersedes: "S0",
  }));
  assert.equal((go() as { refusal: string }).refusal, "edge2-strand-a-unresolved",
    "terra F5: a closer record on an open-declared hop fails the walk closed");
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
  // ROUND-3 F6: the act names the state the transition leaves —
  // here the closure being cured (superseded), not "open".
  const act = dispositionAct({ id: "A7", findingId: "F7", fromStatus: "superseded" });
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
    findings: new Map([
      ["M1", finding({ id: "M1" })],
      // C2-F3/C2-F1: S0 owner-ACT-mode (records carry the filing act)
      ["S0", finding({ id: "S0", origin: "owner", originRef: null, ownerActRef: "FA-S0" })],
    ]),
    integrity: new Map([["D-WD", { outcome: "withdrawn" as const, faultId: "FLT", actId: "DA-1" }]]),
    faults: new Map([["FLT", { actId: "FA-S0" }]]),
    // C1B-F3: the composing door now requires the authority to
    // resolve to an owner finding-disposition act for this pair
    // (ROUND-3 F3/F6 coherence: fromStatus echoes the closure).
    acts: new Map([["A-RES", dispositionAct({ id: "A-RES", findingId: "M1", toStatus: "closed-residual", fromStatus: "rejected-duplicate" })]]),
    order: ["S0", "M1"],
    unclean: new Set(["M1"]),
    strandProofs: new Map([
      ["M1", ownerProof({ strand: "a", survivorFindingId: "S0", withdrawalDispositionRecordId: "D-WD" }) as Edge2StrandProof],
    ]),
  });
  f3.closures.set("M1", "rejected-duplicate");
  // C2-F1: M1's own closure link names S0 (the effective survivor).
  f3.closureUpdates.set("M1", update({
    id: "U-M1", findingId: "M1", to: "rejected-duplicate", dispositionBy: "owner", supersedes: "S0",
  }));
  const v3 = view(f3);
  assert.deepEqual(
    updateIntakeVerdict(v3, update({
      findingId: "M1", to: "closed-residual", dispositionBy: "owner", authority: "A-RES", reason: "owner reason",
    })),
    { ok: true, reopened: true, edge: 2 },
    "composing path: closed finding + owner closed-residual + live strand (a) resolved via view => edge 2",
  );
  // C1B-F3 (terra F3) through the composing door: a bare non-null
  // authority string (no owner act) is refused — the old test
  // explicitly accepted this sequence; it no longer does.
  assert.equal(
    (updateIntakeVerdict(v3, update({
      findingId: "M1", to: "closed-residual", dispositionBy: "owner", authority: "policy:X",
    })) as { refusal: string }).refusal,
    "edge2-act-unresolved",
    "terra F3: composing door refuses a non-act authority",
  );
  // null proof via the view: no live strand, fail closed.
  const f4 = fx({
    findings: new Map([["M1", finding({ id: "M1" })]]),
    acts: new Map([["A-RES", dispositionAct({ id: "A-RES", findingId: "M1", toStatus: "closed-residual", fromStatus: "rejected-duplicate" })]]),
    order: ["M1"],
    unclean: new Set(["M1"]),
    strandProofs: new Map([["M1", null]]),
  });
  f4.closures.set("M1", "rejected-duplicate");
  assert.equal(
    (updateIntakeVerdict(view(f4), update({
      findingId: "M1", to: "closed-residual", dispositionBy: "owner", authority: "A-RES", reason: "owner reason",
    })) as { refusal: string }).refusal,
    "edge2-no-strand-proof",
    "C1-F2: view resolves no strand => edge2-no-strand-proof through the door",
  );
  // a strandProofs map with NO entry for the finding behaves the same
  // (absent = null = fail closed).
  const f5 = fx({
    findings: new Map([["M1", finding({ id: "M1" })]]),
    acts: new Map([["A-RES", dispositionAct({ id: "A-RES", findingId: "M1", toStatus: "closed-residual", fromStatus: "superseded" })]]),
    order: ["M1"],
    unclean: new Set(["M1"]),
  });
  f5.closures.set("M1", "superseded");
  assert.equal(
    (updateIntakeVerdict(view(f5), update({
      findingId: "M1", to: "closed-residual", dispositionBy: "owner", authority: "A-RES", reason: "owner reason",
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

test("C1-F7: same-source runtime map and frozen table agree", () => {
  // `__REFUSAL_TOTALITY` is Record<DispositionRefusal, true> built
  // from the same literal list — a union member missing from the
  // list FAILS COMPILATION (totality direction); the list is typed
  // `readonly DispositionRefusal[]` — an entry outside the union
  // fails compilation too (subset direction). Runtime equality compares
  // two representations of the same list, not independent enumerations:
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
    // ROUND-3 F4/F6/F7 coherence: the act is fully coherent (echoes
    // the closure, the update transcribes its reason) so the refusal
    // under test is the DISPATCH tail, not an earlier act/echo gate.
    acts: new Map([["A-RES", dispositionAct({ id: "A-RES", findingId: "M1", toStatus: "closed-residual", fromStatus: "rejected-duplicate" })]]),
    order: ["S1", "M1"],
  });
  f.closures.set("S1", "rejected-refuted");
  f.runs.set("RREF", run({ id: "RREF", findingId: "S1", result: "not-reproduced" }));
  f.closureUpdates.set("S1", update({ id: "US1", findingId: "S1", to: "rejected-refuted", reproRunRef: "RREF" }));
  dupClosure("M1", f);
  f.closureUpdates.set("M1", update({ id: "UM1", findingId: "M1", to: "rejected-duplicate", dispositionBy: "owner", supersedes: "S1" }));
  const good = { strand: "b", survivorFindingId: "S1", survivorReproRunRef: "RREF" } as const;
  const input = { view: view(f), finding: member, currentClosure: "rejected-duplicate" as const,
    update: update({ findingId: "M1", to: "closed-residual", dispositionBy: "owner", authority: "A-RES", reason: "owner reason" }),
    r4UncleanNeedsOwner: true };
  assert.deepEqual(reopenEdgesOk({ ...input, strandProof: good }), { ok: true, reopened: true, edge: 2 });
  const bogus = { strand: "c", survivorFindingId: "S1", survivorReproRunRef: "RREF" } as unknown as Edge2StrandProof;
  assert.equal(
    (reopenEdgesOk({
      view: view(f), finding: member, currentClosure: "rejected-duplicate",
      update: update({ findingId: "M1", to: "closed-residual", dispositionBy: "owner", authority: "A-RES", reason: "owner reason" }),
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

/* ============ ROUND-3 F4 non-vacuity: negative fixtures ============= */
/* Mutation-audit fold: every round-3 gate must have a fixture whose
 * assertion FAILS when the gate is removed (each mutant below is the
 * exact deletion of one gate). These are the named negative vectors. */

test("ROUND-3 F1/F2 (mutation-pinned): ownEffectiveSurvivor direct vectors — closer-kind guard, own-link verdict, cycle", () => {
  // (a) positive control: a duplication closer legitimately carries
  // `supersedes`; the walk hops and the START's own link (owner) is
  // the verdict.
  const f = fx({
    findings: new Map([["M1", finding({ id: "M1" })], ["OLD", finding({ id: "OLD" })]]),
    order: ["OLD", "M1"],
  });
  f.closures.set("M1", "rejected-duplicate");
  f.closureUpdates.set("M1", update({
    id: "U-M1", findingId: "M1", to: "rejected-duplicate", dispositionBy: "owner", supersedes: "OLD",
  }));
  assert.deepEqual(ownEffectiveSurvivor(view(f), "M1"),
    { survivorId: "OLD", ownLinkOwnerAuthorized: true },
    "dup closer + backward link: legitimate hop, own owner link authorized");

  // (b) ROUND-3 F1 guard: an `accepted-fix` closer naming `supersedes`
  // contradicts its own closure kind — illegitimate hop, fail closed.
  // Removing the guard would hop to OLD here (the mutation this pins).
  const g = fx({
    findings: new Map([["M1", finding({ id: "M1" })], ["OLD", finding({ id: "OLD" })]]),
    order: ["OLD", "M1"],
  });
  g.closures.set("M1", "accepted-fix");
  g.closureUpdates.set("M1", update({
    id: "U-M1-K", findingId: "M1", to: "accepted-fix", dispositionBy: "owner", supersedes: "OLD",
  }));
  assert.equal(ownEffectiveSurvivor(view(g), "M1"), null,
    "ROUND-3 F1: a non-duplication closer naming supersedes fails the walk closed");

  // (c) same guard from `rejected-refuted` with NO live corrector: the
  // refutation carries no duplication link — fail closed, not "S0".
  const h = fx({
    findings: new Map([["M1", finding({ id: "M1" })], ["OLD", finding({ id: "OLD" })]]),
    order: ["OLD", "M1"],
  });
  h.closures.set("M1", "rejected-refuted");
  h.closureUpdates.set("M1", update({
    id: "U-M1-R", findingId: "M1", to: "rejected-refuted", dispositionBy: "owner", supersedes: "OLD",
  }));
  assert.equal(ownEffectiveSurvivor(view(h), "M1"), null,
    "ROUND-3 F1: a refuted closer with a (bogus) backward link and no corrector fails closed");

  // (d) ROUND-3 F2: intermediate hops are judged by THEIR OWN links —
  // the START closed by the ORCHESTRATOR is not owner-authorized even
  // though the hop lands on an owner-closed survivor.
  const i = fx({
    findings: new Map([["M1", finding({ id: "M1" })], ["OLD", finding({ id: "OLD" })]]),
    order: ["OLD", "M1"],
  });
  i.closures.set("M1", "superseded");
  i.closureUpdates.set("M1", update({
    id: "U-M1-O", findingId: "M1", to: "superseded", dispositionBy: "orchestrator", supersedes: "OLD",
  }));
  assert.deepEqual(ownEffectiveSurvivor(view(i), "M1"),
    { survivorId: "OLD", ownLinkOwnerAuthorized: false },
    "ROUND-3 F2: own-link verdict comes from the START's closer alone (orchestrator => false)");

  // (e) moved to its own bounded test (cycle-guard regression must not
  // hang the suite): "ROUND-3 F2e (bounded, own-dup-cycle-off)".
});

test("ROUND-3 F2e (bounded, own-dup-cycle-off): a supersedes cycle fails the walk closed — killable child", () => {
  // intake-invalid robustness probe (docs/11:2086–2109): cycle
  // M1 -> OLD -> M1 — the visited set fails the walk closed. The walk
  // is synchronous, so it runs in a killable child with a deadline:
  // removing the dup-cycle guard (mutant own-dup-cycle-off) must FAIL
  // this test, not hang the suite. The env flag is set only on the
  // child and prevents recursion.
  if (process.env.TRE_DUP_CYCLE_PIN_CHILD !== "1") {
    const env: NodeJS.ProcessEnv = { ...process.env, TRE_DUP_CYCLE_PIN_CHILD: "1" };
    delete env.NODE_TEST_CONTEXT;
    const child = spawnSync(process.execPath, [
      "--test-name-pattern=^ROUND-3 F2e \\(bounded, own-dup-cycle-off\\):", fileURLToPath(import.meta.url),
    ], { env, timeout: 5000, killSignal: "SIGKILL", encoding: "utf8" });
    assert.ifError(child.error);
    assert.equal(child.status, 0, `dup-cycle subprocess failed:\n${child.stdout}\n${child.stderr}`);
    assert.match(child.stdout, /# pass 1\b/, "the isolated dup-cycle test must actually execute");
    return;
  }
  const j = fx({
    findings: new Map([["M1", finding({ id: "M1" })], ["OLD", finding({ id: "OLD" })]]),
    order: ["OLD", "M1"],
  });
  j.closures.set("M1", "rejected-duplicate");
  j.closures.set("OLD", "rejected-duplicate");
  j.closureUpdates.set("M1", update({
    id: "U-M1", findingId: "M1", to: "rejected-duplicate", dispositionBy: "owner", supersedes: "OLD",
  }));
  j.closureUpdates.set("OLD", update({
    id: "U-OLD", findingId: "OLD", to: "rejected-duplicate", dispositionBy: "owner", supersedes: "M1",
  }));
  assert.equal(ownEffectiveSurvivor(view(j), "M1"), null,
    "a supersedes cycle fails the walk closed, never terminates on a member");
});

test("ROUND-3 F3/F6 (mutation-pinned): edge (2) transcribes the cited act — reason mismatch and stale fromStatus refuse", () => {
  const member = finding({ id: "M1" });
  const build = (act: OwnerAct) => {
    const f = fx({
      findings: new Map([["M1", member]]),
      acts: new Map([["A-RES", act]]),
      order: ["M1"],
      unclean: new Set(["M1"]),
    });
    f.closures.set("M1", "rejected-duplicate");
    return view(f);
  };
  const go = (v: PrefixView, reason: string | null) =>
    reopenEdgesOk({
      view: v, finding: member, currentClosure: "rejected-duplicate",
      update: update({ findingId: "M1", to: "closed-residual", dispositionBy: "owner", authority: "A-RES", reason }),
      r4UncleanNeedsOwner: true,
      strandProof: null, // never reached: these checks gate BEFORE strand resolution
    });

  // (1) update.reason diverges from the act payload's reason —
  // removing the line-731 gate would fall through to the (unmet)
  // strand obligation with the wrong code.
  const v1 = build(dispositionAct({ id: "A-RES", findingId: "M1", toStatus: "closed-residual", fromStatus: "rejected-duplicate" }));
  assert.equal((go(v1, "someone else's reason") as { refusal: string }).refusal,
    "disposition-reason-mismatch",
    "ROUND-3 F3/F6: edge (2) refuses an update that does not transcribe the act's reason");

  // (2) stale act: fromStatus names a different state than the
  // closure being cured — removing the line-734 gate loses the
  // staleness refusal entirely.
  const v2 = build(dispositionAct({ id: "A-RES", findingId: "M1", toStatus: "closed-residual", fromStatus: "superseded" }));
  assert.equal((go(v2, "owner reason") as { refusal: string }).refusal,
    "disposition-from-status-mismatch",
    "ROUND-3 F6: a stale act (fromStatus != the closure being cured) cannot carry edge (2)");

  // (3) control: transcribed reason + current fromStatus passes the
  // two operand gates (refuses only later, at the absent strand).
  assert.equal((go(v1, "owner reason") as { refusal: string }).refusal,
    "edge2-no-strand-proof",
    "control: coherent act passes the operand gates and fails at the strand door");
});

test("ROUND-3 F6 (mutation-pinned): edge (1) refuses a stale act whose fromStatus is not the closure being cured", () => {
  const minor = finding({ id: "F1", severity: "minor", repro: reproNoNone });
  const f = fx({
    findings: new Map([["F1", minor]]),
    // act stamped from "open" while F1's actual closure is superseded
    acts: new Map([["A1", dispositionAct({ id: "A1", fromStatus: "open" })]]),
    order: ["F1"],
  });
  f.closures.set("F1", "superseded");
  const res = reopenEdgesOk({
    view: view(f), finding: minor, currentClosure: "superseded",
    update: update({ to: "accepted-fix", dispositionBy: "owner", authority: "A1", reproRunRef: null, reason: "owner reason" }),
    r4UncleanNeedsOwner: true,
  });
  assert.equal((res as { refusal: string }).refusal, "disposition-from-status-mismatch",
    "ROUND-3 F6: an edge-(1) act naming a state other than the closure being cured is stale");
});

test("ROUND-3 F6 (mutation-pinned): open-target ownerActPayloadOk — all four operand refusals, positive control included", () => {
  const maj = finding({ id: "F1" });
  const f = fx({
    findings: new Map([["F1", maj]]),
    acts: new Map<string, OwnerAct>([
      ["A-OK", dispositionAct({ id: "A-OK", findingId: "F1", toStatus: "closed-residual", fromStatus: "open" })],
      ["A-FOREIGN", dispositionAct({ id: "A-FOREIGN", findingId: "OTHER", toStatus: "closed-residual", fromStatus: "open" })],
      ["A-STALE", dispositionAct({ id: "A-STALE", findingId: "F1", toStatus: "closed-residual", fromStatus: "superseded" })],
      ["A-TOSTATUS", dispositionAct({ id: "A-TOSTATUS", findingId: "F1", toStatus: "accepted-fix", fromStatus: "open" })],
    ]),
    order: ["F1"],
  });
  const v = view(f);
  const go = (authority: string, reason: string | null) =>
    updateIntakeVerdict(v, update({ findingId: "F1", to: "closed-residual", dispositionBy: "owner", authority, reason }));

  // positive control: fully transcribed act passes.
  assert.deepEqual(go("A-OK", "owner reason"), { ok: true, reopened: false },
    "control: coherent owner act + open target passes ownerActPayloadOk");
  // (1) authority resolves to NO owner finding-disposition act.
  assert.equal((go("NOPE", "owner reason") as { refusal: string }).refusal,
    "disposition-act-unresolved", "F6: an unresolvable owner authority refuses disposition-act-unresolved");
  // (2) act names another finding.
  assert.equal((go("A-FOREIGN", "owner reason") as { refusal: string }).refusal,
    "disposition-act-payload-mismatch", "F6: an act for another finding refuses disposition-act-payload-mismatch");
  // (2b) act names another transition.
  assert.equal((go("A-TOSTATUS", "owner reason") as { refusal: string }).refusal,
    "disposition-act-payload-mismatch", "F6: an act for another toStatus refuses disposition-act-payload-mismatch");
  // (3) reason not transcribed.
  assert.equal((go("A-OK", "diverged") as { refusal: string }).refusal,
    "disposition-reason-mismatch", "F6: an update that does not echo the act reason refuses disposition-reason-mismatch");
  // (4) stale fromStatus over an OPEN finding.
  assert.equal((go("A-STALE", "owner reason") as { refusal: string }).refusal,
    "disposition-from-status-mismatch", "F6: a stale act fromStatus over an open target refuses disposition-from-status-mismatch");
});

test("cycle 1: correction successor continues through its duplicate closer to the fixed point", () => {
  // S and R precede C; C corrects refuted R and duplicates S; M duplicates R.
  const f = fx({ findings: new Map([
    ["S", finding({ id: "S" })], ["R", finding({ id: "R" })],
    ["C", finding({ id: "C", correctionOf: "R" })], ["M", finding({ id: "M" })],
  ]), order: ["S", "R", "C", "M"] });
  f.closures.set("R", "rejected-refuted");
  f.runs.set("RR", run({ id: "RR", findingId: "R", result: "not-reproduced" }));
  f.closureUpdates.set("R", update({ id: "UR", findingId: "R", to: "rejected-refuted", reproRunRef: "RR" }));
  f.closures.set("C", "rejected-duplicate");
  f.closureUpdates.set("C", update({ id: "UC", findingId: "C", to: "rejected-duplicate", supersedes: "S" }));
  f.closures.set("M", "superseded");
  f.closureUpdates.set("M", update({ id: "UM", findingId: "M", to: "superseded", dispositionBy: "owner", supersedes: "R" }));
  assert.deepEqual(ownEffectiveSurvivor(view(f), "M"), { survivorId: "S", ownLinkOwnerAuthorized: true });
});

test("cycle 1: open duplicate and superseded owner updates transcribe their act", () => {
  for (const to of ["rejected-duplicate", "superseded"] as const) {
    const f = fx({ findings: new Map([["OLD", finding({ id: "OLD" })], ["F1", finding({ id: "F1" })]]), order: ["OLD", "F1"] });
    f.acts.set("OK", dispositionAct({ id: "OK", toStatus: to, fromStatus: "open" }));
    f.acts.set("STALE", dispositionAct({ id: "STALE", toStatus: to, fromStatus: "superseded" }));
    const go = (authority: string, reason: string) => updateIntakeVerdict(view(f), update({ to, dispositionBy: "owner", authority, reason, supersedes: "OLD" }));
    assert.deepEqual(go("OK", "owner reason"), { ok: true, reopened: false });
    assert.deepEqual(go("OK", "different"), { ok: false, refusal: "disposition-reason-mismatch" });
    assert.deepEqual(go("STALE", "owner reason"), { ok: false, refusal: "disposition-from-status-mismatch" });
  }
});

/* ================= cycle 2 — full refusal-table coverage ============
 * Cycle-2 audit: of the closed 41-code table, 8 codes had ZERO
 * test-file assertions. The sub-reason enums inside `refutationOk`
 * are tested, but the COMPOSING rule's top-level `refuted-*` codes
 * (what consumers actually observe) were never asserted; the edge-1
 * identity/act-mismatch refusals and both `residual-authority-missing`
 * routes (shape floor AND the edge-(2) check after edge2-not-owner)
 * had no vector either. Each vector below asserts the exact refusal
 * string the public route produces — closing the table's coverage to
 * 41/41. */

test("cycle 2: edge (1) refuses a non-owner attempt with edge1-not-owner (act-shaped and actless)", () => {
  const minor = finding({ id: "F1", severity: "minor", repro: reproNoNone });
  const f = fx({
    findings: new Map([["F1", minor]]),
    acts: new Map([["A1", dispositionAct({ id: "A1" })]]),
    order: ["F1"],
  });
  f.closures.set("F1", "superseded");
  const v = view(f);
  f.acts.set("A1", dispositionAct({ id: "A1", fromStatus: "superseded" }));
  assert.deepEqual(reopenEdgesOk({ view: v, finding: minor, currentClosure: "superseded",
    update: update({ dispositionBy: "owner", authority: "A1", reason: "owner reason" }) }),
    { ok: true, reopened: true, edge: 1 });
  // orchestrator carrying a perfect exception-shaped update: the
  // identity gate is the FIRST edge-1 condition after the closure
  // check — it fires before the (valid) act is ever consulted.
  assert.equal(
    (reopenEdgesOk({
      view: v, finding: minor, currentClosure: "superseded",
      update: update({ to: "accepted-fix", dispositionBy: "orchestrator", authority: "A1", reproRunRef: null, reason: "owner reason" }),
      r4UncleanNeedsOwner: true,
    }) as { refusal: string }).refusal,
    "edge1-not-owner",
    "cycle 2: non-owner edge-(1) attempt refuses edge1-not-owner",
  );
  // null authority too: still the identity refusal, not the act one.
  assert.equal(
    (reopenEdgesOk({
      view: v, finding: minor, currentClosure: "superseded",
      update: update({ to: "accepted-fix", dispositionBy: "orchestrator", authority: null, reproRunRef: null, reason: null }),
      r4UncleanNeedsOwner: true,
    }) as { refusal: string }).refusal,
    "edge1-not-owner",
    "cycle 2: identity precedes act resolution (no act diagnostic leaks past the owner gate)",
  );
});

test("cycle 2: edge (1) act for another finding/transition refuses edge1-act-payload-mismatch", () => {
  const minor = finding({ id: "F1", severity: "minor", repro: reproNoNone });
  const f = fx({
    findings: new Map([["F1", minor]]),
    acts: new Map<string, OwnerAct>([
      ["A-FOREIGN", dispositionAct({ id: "A-FOREIGN", findingId: "OTHER", toStatus: "accepted-fix" })],
      ["A-TOSTATUS", dispositionAct({ id: "A-TOSTATUS", findingId: "F1", toStatus: "closed-residual" })],
    ]),
    order: ["F1"],
  });
  f.closures.set("F1", "superseded");
  f.acts.set("A-OK", dispositionAct({ id: "A-OK", fromStatus: "superseded" }));
  const v = view(f);
  const go = (authority: string) => reopenEdgesOk({
    view: v, finding: minor, currentClosure: "superseded",
    update: update({ to: "accepted-fix", dispositionBy: "owner", authority, reproRunRef: null, reason: "owner reason" }),
    r4UncleanNeedsOwner: true,
  });
  assert.deepEqual(go("A-OK"), { ok: true, reopened: true, edge: 1 });
  assert.equal((go("A-FOREIGN") as { refusal: string }).refusal, "edge1-act-payload-mismatch",
    "cycle 2: an edge-(1) act naming another finding refuses edge1-act-payload-mismatch");
  assert.equal((go("A-TOSTATUS") as { refusal: string }).refusal, "edge1-act-payload-mismatch",
    "cycle 2: an edge-(1) act naming another transition refuses edge1-act-payload-mismatch");
});

test("cycle 2: acceptedFixOk's exception route binds its OWN edge-1 act codes (unresolved / payload-mismatch)", () => {
  // On an OPEN target the composing rule's generic ownerActPayloadOk
  // gate would answer the same mismatch with the generic code first,
  // so the exception route's edge-1 codes are exercised directly on
  // the NDR-b predicate (the open-target half of the edge-1 contract).
  const minor = finding({ id: "F1", severity: "minor", repro: reproNoNone });
  const f = fx({
    findings: new Map([["F1", minor]]),
    acts: new Map<string, OwnerAct>([
      ["A-FOREIGN", dispositionAct({ id: "A-FOREIGN", findingId: "OTHER", toStatus: "accepted-fix" })],
    ]),
    order: ["F1"],
  });
  const v = view(f);
  assert.equal(
    (acceptedFixOk(v, minor, update({ to: "accepted-fix", dispositionBy: "owner", authority: null, reproRunRef: null, reason: "x" })) as { refusal: string }).refusal,
    "edge1-act-unresolved",
    "cycle 2: null-authority exception refuses edge1-act-unresolved",
  );
  assert.equal(
    (acceptedFixOk(v, minor, update({ to: "accepted-fix", dispositionBy: "owner", authority: "A-FOREIGN", reproRunRef: null, reason: "owner reason" })) as { refusal: string }).refusal,
    "edge1-act-payload-mismatch",
    "cycle 2: exception act for another finding refuses edge1-act-payload-mismatch",
  );
});

test("cycle 2: residual-authority-missing — BOTH routes (shape floor and edge (2) after edge2-not-owner)", () => {
  // Route 1 (shape floor, OPEN target): `isUpdateShapeValid` demands
  // a non-null authority for closed-residual; the composing rule
  // maps the floor failure to residual-authority-missing.
  const maj = finding({ id: "F1" });
  const fOpen = fx({ findings: new Map([["F1", maj]]), order: ["F1"] });
  assert.equal(
    (updateIntakeVerdict(view(fOpen), update({ findingId: "F1", to: "closed-residual", authority: null })) as { refusal: string }).refusal,
    "residual-authority-missing",
    "cycle 2: open-target closed-residual with null authority refuses at the shape floor",
  );

  // Route 2 (edge (2), CLOSED target): after edge2-not-owner passes
  // (the update IS owner-signed), the edge re-checks the authority
  // before resolving any act — null refuses the same code.
  const minor = finding({ id: "F1", severity: "minor", repro: reproNoNone });
  const f = fx({ findings: new Map([["F1", minor]]), order: ["F1"], unclean: new Set(["F1"]) });
  f.closures.set("F1", "rejected-duplicate");
  const v = view(f);
  assert.equal(
    (reopenEdgesOk({
      view: v, finding: minor, currentClosure: "rejected-duplicate",
      update: update({ to: "closed-residual", dispositionBy: "owner", authority: null, reason: null }),
      r4UncleanNeedsOwner: true,
    }) as { refusal: string }).refusal,
    "residual-authority-missing",
    "cycle 2: owner edge-(2) attempt with null authority refuses residual-authority-missing (not edge2-act-unresolved)",
  );
  // Control: the check order — a NON-owner with null authority hits
  // the identity gate first (edge2-not-owner), proving the authority
  // check sits strictly after it.
  assert.equal(
    (reopenEdgesOk({
      view: v, finding: minor, currentClosure: "rejected-duplicate",
      update: update({ to: "closed-residual", dispositionBy: "orchestrator", authority: null, reason: null }),
      r4UncleanNeedsOwner: true,
    }) as { refusal: string }).refusal,
    "edge2-not-owner",
    "cycle 2: identity gate precedes the authority re-check",
  );
});

test("cycle 2: composing rule re-maps every refutationOk sub-reason to its top-level refuted-* code", () => {
  // `refutationOk`'s sub-reason enum is unit-tested; the codes the
  // CONSUMER observes are the composing rule's mapped top-level
  // strings — assert each exact string through updateIntakeVerdict.
  const maj = finding({ id: "F1" });
  const runs = new Map<string, ReproRun>([
    ["RWRONG", run({ id: "RWRONG", findingId: "OTHER" })],
    ["RGRN", run({ id: "RGRN", findingId: "F1", result: "green" })],
    ["RDIG", run({ id: "RDIG", findingId: "F1", result: "not-reproduced", reproDigest: "9".repeat(64) })],
    ["RBASE", run({ id: "RBASE", findingId: "F1", result: "not-reproduced" })],
  ]);
  const f = fx({ findings: new Map([["F1", maj]]), runs, order: ["F1"] });
  const v = view(f);
  const go = (reproRunRef: string) =>
    updateIntakeVerdict(v, update({ findingId: "F1", to: "rejected-refuted", reproRunRef }));

  assert.equal((go("NOPE") as { refusal: string }).refusal, "refuted-run-unresolved",
    "cycle 2: unresolvable run ref maps to refuted-run-unresolved");
  assert.equal((go("RWRONG") as { refusal: string }).refusal, "refuted-run-wrong-finding",
    "cycle 2: another finding's run maps to refuted-run-wrong-finding");
  assert.equal((go("RGRN") as { refusal: string }).refusal, "refuted-run-not-not-reproduced",
    "cycle 2: a green run maps to refuted-run-not-not-reproduced");
  assert.equal((go("RDIG") as { refusal: string }).refusal, "refuted-run-digest-mismatch",
    "cycle 2: a run that re-digests differently maps to refuted-run-digest-mismatch");

  // baseline-unresolvable: same valid run, but the finding's baseline
  // cannot be resolved from the prefix.
  const f2 = fx({
    findings: new Map([["F1", maj]]),
    runs,
    order: ["F1"],
    baselines: new Map([["F1", null]]),
  });
  assert.equal(
    (updateIntakeVerdict(view(f2), update({ findingId: "F1", to: "rejected-refuted", reproRunRef: "RBASE" })) as { refusal: string }).refusal,
    "refuted-baseline-unresolvable",
    "cycle 2: unresolvable baseline maps to refuted-baseline-unresolvable",
  );
  // Control: the same run resolves fine once the baseline exists.
  assert.deepEqual(go("RBASE"), { ok: true, reopened: false });
});

test("cycle 2 terra: refuted correction intermediates reach live or tip-most survivor, including branches and retirement", () => {
  const entries = [finding({id: "A"}), finding({id: "B", correctionOf: "A"}),
    finding({id: "C", correctionOf: "B"}), finding({id: "D"}), finding({id: "E"})];
  const f = fx({findings: new Map(entries.map(x => [x.id, x])), order: entries.map(x => x.id)});
  for (const id of ["A", "B"]) {
    f.closures.set(id, "rejected-refuted");
    f.closureUpdates.set(id, update({findingId: id, to: "rejected-refuted", reproRunRef: `R${id}`}));
    f.runs.set(`R${id}`, run({id: `R${id}`, findingId: id, result: "not-reproduced"}));
  }
  for (const id of ["D", "E"]) {
    f.closures.set(id, "rejected-duplicate");
    f.closureUpdates.set(id, update({findingId: id, to: "rejected-duplicate", supersedes: "A", dispositionBy: "owner"}));
  }
  for (const id of ["D", "E"]) assert.deepEqual(ownEffectiveSurvivor(view(f), id), {survivorId: "C", ownLinkOwnerAuthorized: true});
  f.closures.set("C", "rejected-refuted");
  f.closureUpdates.set("C", update({findingId: "C", to: "rejected-refuted", reproRunRef: "RC"}));
  f.runs.set("RC", run({id: "RC", findingId: "C", result: "not-reproduced"}));
  assert.deepEqual(ownEffectiveSurvivor(view(f), "D"), {survivorId: "C", ownLinkOwnerAuthorized: true});
  f.retiredCorrectionEdges = new Set(["C"]);
  assert.deepEqual(ownEffectiveSurvivor(view(f), "D"), {survivorId: "B", ownLinkOwnerAuthorized: true});
  f.findings = new Map([...f.findings].reverse());
  assert.deepEqual(ownEffectiveSurvivor(view(f), "E"), {survivorId: "B", ownLinkOwnerAuthorized: true});
});

/* ================= cycle 3 — zero-hit branch closure ================
 * Cycle-3 audit sweep of every branch in disposition.ts against the
 * register (docs/11 §14.10.0): three branches had ZERO test hits —
 *  1. `ownerDispositionActOk`'s OP gate: a resolved authority whose
 *     act is NOT a `finding-disposition` act is no disposition act
 *     at all — the route's `*-act-unresolved` code, never a payload
 *     `*-mismatch` (§14.10.3: the edge is carried by an owner
 *     finding-disposition act, op inclusion first);
 *  2. the EMPTY-STRING half of the missing-reason clause
 *     (`reason === null || reason === ""`): only null was ever
 *     proven, so deleting the `""` disjunct was mutation-invisible;
 *  3. the `correction-ambiguity` branch of `ownEffectiveSurvivor`
 *     (NDR-n step 2: two unretired successors on a refuted node —
 *     no effective survivor, fail closed).
 * Each negative ships with a same-fixture positive control. */

test("cycle 3: a resolved authority whose act op is NOT finding-disposition refuses *-act-unresolved (never mismatch), all three doors", () => {
  // Door 1: the NDR-b exception route (edge (1) codes).
  const minor = finding({ id: "F1", severity: "minor", repro: reproNoNone });
  const holdAct = { ...dispositionAct({ id: "A-HOLD", findingId: "F1", toStatus: "accepted-fix" }), op: "finding-hold" } as unknown as OwnerAct;
  const f = fx({
    findings: new Map([["F1", minor]]),
    acts: new Map<string, OwnerAct>([["A-HOLD", holdAct], ["A-OK", dispositionAct({ id: "A-OK" })]]),
    order: ["F1"],
  });
  const v = view(f);
  assert.equal(
    (acceptedFixOk(v, minor, update({ to: "accepted-fix", dispositionBy: "owner", authority: "A-HOLD", reproRunRef: null, reason: "owner reason" })) as { refusal: string }).refusal,
    "edge1-act-unresolved",
    "cycle 3: a finding-hold act behind the authority is NO disposition act — edge1-act-unresolved, not edge1-act-payload-mismatch",
  );
  assert.deepEqual(
    acceptedFixOk(v, minor, update({ to: "accepted-fix", dispositionBy: "owner", authority: "A-OK", reproRunRef: null, reason: "owner reason" })),
    { ok: true, exception: true },
    "control: the same update behind a real finding-disposition act passes the exception",
  );

  // Door 2: edge (2)'s act gate (edge-2 codes) — refused BEFORE any
  // reason/fromStatus transcription check (the op gate precedes).
  const member = finding({ id: "M1" });
  const f2 = fx({
    findings: new Map([["M1", member]]),
    acts: new Map<string, OwnerAct>([
      ["A-HOLD2", { ...dispositionAct({ id: "A-HOLD2", findingId: "M1", toStatus: "closed-residual", fromStatus: "rejected-duplicate" }), op: "finding-hold" } as unknown as OwnerAct],
      ["A-RES", dispositionAct({ id: "A-RES", findingId: "M1", toStatus: "closed-residual", fromStatus: "rejected-duplicate" })],
    ]),
    order: ["M1"],
  });
  f2.closures.set("M1", "rejected-duplicate");
  const go2 = (authority: string) =>
    reopenEdgesOk({
      view: view(f2), finding: member, currentClosure: "rejected-duplicate",
      update: update({ findingId: "M1", to: "closed-residual", dispositionBy: "owner", authority, reason: "owner reason" }),
      r4UncleanNeedsOwner: true,
    });
  assert.equal((go2("A-HOLD2") as { refusal: string }).refusal, "edge2-act-unresolved",
    "cycle 3: non-disposition op behind an edge-(2) authority refuses edge2-act-unresolved");
  assert.equal((go2("A-RES") as { refusal: string }).refusal, "edge2-no-strand-proof",
    "control: the disposition act clears the act gate and fails only later, at the absent strand");

  // Door 3: the open-target ownerActPayloadOk contract — the view's
  // `findOwnerDispositionAct` filters the op too, so the same
  // finding-hold act refuses `disposition-act-unresolved` there.
  const f3 = fx({ findings: new Map([["F1", minor]]), acts: f.acts, order: ["F1"] });
  f3.acts.set("A-OPEN-RES", dispositionAct({ id: "A-OPEN-RES", toStatus: "closed-residual" }));
  f3.acts.set("A-OPEN-HOLD", { ...f3.acts.get("A-OPEN-RES")!, op: "finding-hold" } as unknown as OwnerAct);
  assert.deepEqual(updateIntakeVerdict(view(f3), update({ findingId: "F1", to: "closed-residual", dispositionBy: "owner", authority: "A-OPEN-RES", reason: "owner reason" })), { ok: true, reopened: false });
  assert.equal((updateIntakeVerdict(view(f3), update({ findingId: "F1", to: "closed-residual", dispositionBy: "owner", authority: "A-OPEN-HOLD", reason: "owner reason" })) as { refusal: string }).refusal, "disposition-act-unresolved");
  assert.equal(
    (updateIntakeVerdict(view(f3), update({ findingId: "F1", to: "closed-residual", dispositionBy: "owner", authority: "A-HOLD", reason: "owner reason" })) as { refusal: string }).refusal,
    "disposition-act-unresolved",
    "cycle 3: open-target door — a non-finding-disposition act resolves to NO disposition act",
  );
});

test("cycle 3: an EMPTY-STRING act reason refuses edge1-reason-missing — the '' half of the missing clause (both edge-1 routes)", () => {
  // Route 1: the NDR-b predicate (open target).
  const minor = finding({ id: "F1", severity: "minor", repro: reproNoNone });
  const f = fx({
    findings: new Map([["F1", minor]]),
    acts: new Map([["A-EMPTY", dispositionAct({ id: "A-EMPTY", reason: "" })]]),
    order: ["F1"],
  });
  f.acts.set("A-OK", dispositionAct({ id: "A-OK", reason: "owner reason" }));
  assert.deepEqual(acceptedFixOk(view(f), minor, update({ to: "accepted-fix", dispositionBy: "owner", authority: "A-OK", reproRunRef: null, reason: "owner reason" })), { ok: true, exception: true });
  assert.equal(
    (acceptedFixOk(view(f), minor, update({ to: "accepted-fix", dispositionBy: "owner", authority: "A-EMPTY", reproRunRef: null, reason: "" })) as { refusal: string }).refusal,
    "edge1-reason-missing",
    "cycle 3: an update faithfully echoing a '' act reason must NOT sneak through — '' is missing, not a reason",
  );
  // Route 2: edge (1) over a closed target (reopenEdgesOk).
  const f2 = fx({
    findings: new Map([["F1", minor]]),
    acts: new Map([
      ["A-EMPTY", dispositionAct({ id: "A-EMPTY", reason: "", fromStatus: "superseded" })],
      ["A-OK", dispositionAct({ id: "A-OK", fromStatus: "superseded" })],
    ]),
    order: ["F1"],
  });
  f2.closures.set("F1", "superseded");
  const v2 = view(f2);
  assert.equal(
    (reopenEdgesOk({
      view: v2, finding: minor, currentClosure: "superseded",
      update: update({ to: "accepted-fix", dispositionBy: "owner", authority: "A-EMPTY", reproRunRef: null, reason: "" }),
      r4UncleanNeedsOwner: true,
    }) as { refusal: string }).refusal,
    "edge1-reason-missing",
    "cycle 3: edge-(1) route — the '' disjunct of the missing-reason clause fires, not the echo mismatch",
  );
  // control: the non-empty reason passes edge (1) end to end.
  assert.deepEqual(
    reopenEdgesOk({
      view: v2, finding: minor, currentClosure: "superseded",
      update: update({ to: "accepted-fix", dispositionBy: "owner", authority: "A-OK", reproRunRef: null, reason: "owner reason" }),
      r4UncleanNeedsOwner: true,
    }),
    { ok: true, reopened: true, edge: 1 },
    "control: non-empty transcribed reason carries edge (1)",
  );
});

test("cycle 3: correction-ambiguity — two unretired correctors on a refuted node fail the own-chain walk closed, with single/retired/zero controls", () => {
  // A refuted; B and C BOTH correct A (two unretired successors —
  // the `correction-ambiguity` case of NDR-n step 2); D duplicates A
  // by an owner link. Removing the ambiguity guard would transship D
  // onto an arbitrary corrector; the register admits no effective
  // survivor there.
  const A = finding({ id: "A" }), B = finding({ id: "B", correctionOf: "A" }), C = finding({ id: "C", correctionOf: "A" }), D = finding({ id: "D" });
  const f = fx({ findings: new Map([["A", A], ["B", B], ["C", C], ["D", D]]), order: ["A", "B", "C", "D"] });
  f.closures.set("A", "rejected-refuted");
  f.closureUpdates.set("A", update({ id: "UA", findingId: "A", to: "rejected-refuted", reproRunRef: "RA" }));
  f.runs.set("RA", run({ id: "RA", findingId: "A", result: "not-reproduced", executedArtifactDigest: BASELINE }));
  f.correctors = new Map([["A", [B, C]]]);
  f.closures.set("D", "rejected-duplicate");
  f.closureUpdates.set("D", update({ id: "UD", findingId: "D", to: "rejected-duplicate", dispositionBy: "owner", supersedes: "A" }));
  const v = view(f);
  assert.equal(ownEffectiveSurvivor(v, "D"), null,
    "cycle 3: two live correctors — correction-ambiguity fails the walk closed, never picks one");
  // consumer transitively: strand (b) over an ambiguous own-chain
  // fails closed at the bad-survivor door (own === null).
  f.acts.set("A-RES", dispositionAct({ id: "A-RES", findingId: "D", toStatus: "closed-residual", fromStatus: "rejected-duplicate" }));
  assert.equal(
    (reopenEdgesOk({
      view: v, finding: D, currentClosure: "rejected-duplicate",
      update: update({ findingId: "D", to: "closed-residual", dispositionBy: "owner", authority: "A-RES", reason: "owner reason" }),
      r4UncleanNeedsOwner: true,
      strandProof: ownerProof({ strand: "b", survivorFindingId: "A", survivorReproRunRef: "RA" }),
    }) as { refusal: string }).refusal,
    "edge2-strand-b-bad-survivor",
    "cycle 3: the ambiguity propagates — an own-chain that fails closed cannot carry strand (b)",
  );
  // control 1: retire C's edge — exactly one live corrector, the
  // walk transships A -> B and B (open) is the survivor.
  f.retiredCorrectionEdges = new Set(["C"]);
  assert.deepEqual(ownEffectiveSurvivor(view(f), "D"), { survivorId: "B", ownLinkOwnerAuthorized: true },
    "control: one unretired corrector after retirement — the walk proceeds, B is the effective survivor");
  // control 2: zero correctors — the refuted node itself ends the
  // walk (its closer carries no duplication link). The index entry
  // must be an explicit EMPTY list: the view's `correctorsOf` falls
  // back to scanning `findings` by `correctionOf` when the key is
  // absent, which would re-discover B and C here.
  f.correctors = new Map([["A", []]]);
  f.retiredCorrectionEdges = new Set();
  assert.deepEqual(ownEffectiveSurvivor(view(f), "D"), { survivorId: "A", ownLinkOwnerAuthorized: true },
    "control: zero live correctors — the refuted node itself is the survivor");
});

test("cycle 3 terra: correction and duplicate edges interleave to a fixed point", () => {
  // A refuted -> B corrects A -> duplicate T; T refuted -> U corrects T
  // -> supersedes V; V refuted -> W corrects V. Every duplicate points
  // to an earlier finding and every correction is filed after refutation.
  const ids = [finding({id:"V"}), finding({id:"T"}), finding({id:"A"}),
    finding({id:"B", correctionOf:"A"}), finding({id:"U", correctionOf:"T"}),
    finding({id:"W", correctionOf:"V"}), finding({id:"M"})];
  const f = fx({findings:new Map(ids.map(x => [x.id,x])), order:ids.map(x => x.id)});
  for (const id of ["V", "T", "A"]) {
    f.closures.set(id,"rejected-refuted");
    f.closureUpdates.set(id,update({findingId:id,to:"rejected-refuted",reproRunRef:`R${id}`}));
    f.runs.set(`R${id}`,run({id:`R${id}`,findingId:id,result:"not-reproduced"}));
  }
  for (const [id,to,target,by] of [["B","rejected-duplicate","T","orchestrator"], ["U","superseded","V","orchestrator"], ["M","rejected-duplicate","A","owner"]] as const) {
    f.closures.set(id,to);
    f.closureUpdates.set(id,update({findingId:id,to,supersedes:target,dispositionBy:by}));
  }
  assert.deepEqual(ownEffectiveSurvivor(view(f),"M"), {survivorId:"W",ownLinkOwnerAuthorized:true});
  assert.deepEqual(ownEffectiveSurvivor(view(f),"A"), {survivorId:"W",ownLinkOwnerAuthorized:false});
  f.retiredCorrectionEdges = new Set(["W"]);
  assert.deepEqual(ownEffectiveSurvivor(view(f),"M"), {survivorId:"V",ownLinkOwnerAuthorized:true});
});

test("owner disposition binds the act's repro run reference across open and reopening routes", () => {
  const major = finding({ id: "F1" });
  const minor = finding({ id: "M1", severity: "minor" });
  const f = fx({
    findings: new Map([["F1", major], ["M1", minor]]),
    runs: new Map([
      ["R1", run({ id: "R1", result: "green" })],
      ["R2", run({ id: "R2", result: "green" })],
      ["RR1", run({ id: "RR1", result: "not-reproduced" })],
      ["RR2", run({ id: "RR2", result: "not-reproduced" })],
    ]),
    order: ["F1", "M1"],
  });
  const v = view(f);
  for (const [to, authorized, substituted] of [
    ["accepted-fix", "R1", "R2"],
    ["rejected-refuted", "RR1", "RR2"],
  ] as const) {
    f.acts.set("A", dispositionAct({ id: "A", toStatus: to, reproRunRef: authorized }));
    const candidate = update({ to, dispositionBy: "owner", authority: "A", reason: "owner reason", reproRunRef: authorized });
    assert.deepEqual(updateIntakeVerdict(v, candidate), { ok: true, reopened: false });
    assert.deepEqual(updateIntakeVerdict(v, { ...candidate, reproRunRef: substituted }),
      { ok: false, refusal: "disposition-act-payload-mismatch" });
  }
  f.closures.set("M1", "superseded");
  f.acts.set("A1", dispositionAct({ id: "A1", findingId: "M1", fromStatus: "superseded" }));
  const edge1 = update({ findingId: "M1", dispositionBy: "owner", authority: "A1", reason: "owner reason" });
  assert.deepEqual(reopenEdgesOk({ view: v, finding: minor, currentClosure: "superseded", update: edge1 }),
    { ok: true, reopened: true, edge: 1 });
  f.acts.set("A1", dispositionAct({ id: "A1", findingId: "M1", fromStatus: "superseded", reproRunRef: "R1" }));
  assert.deepEqual(reopenEdgesOk({ view: v, finding: minor, currentClosure: "superseded", update: edge1 }),
    { ok: false, refusal: "edge1-act-payload-mismatch" });

  // Edge (2), strand (a): a fully placed withdrawal proof and member
  // closure provide a valid control; only the act's run reference changes.
  const survivor = finding({ id: "S0", origin: "owner", originRef: null, ownerActRef: "FA-S0" });
  f.findings.set("S0", survivor);
  f.order.unshift("S0");
  f.closureUpdates.set("M1", update({ id: "U-M1", findingId: "M1", to: "superseded", dispositionBy: "owner", supersedes: "S0" }));
  f.integrity.set("D-WD", { outcome: "withdrawn", faultId: "FLT", actId: "DA" });
  f.faults.set("FLT", { actId: "FA-S0" });
  const edge2 = update({ findingId: "M1", to: "closed-residual", dispositionBy: "owner", authority: "A2", reason: "owner reason" });
  const edge2Input = { view: v, finding: minor, currentClosure: "superseded" as const, update: edge2,
    r4UncleanNeedsOwner: true, strandProof: { strand: "a" as const, survivorFindingId: "S0", withdrawalDispositionRecordId: "D-WD" } };
  f.acts.set("A2", dispositionAct({ id: "A2", findingId: "M1", fromStatus: "superseded", toStatus: "closed-residual" }));
  assert.deepEqual(reopenEdgesOk(edge2Input), { ok: true, reopened: true, edge: 2 });
  f.acts.set("A2", dispositionAct({ id: "A2", findingId: "M1", fromStatus: "superseded", toStatus: "closed-residual", reproRunRef: "R1" }));
  assert.deepEqual(reopenEdgesOk(edge2Input), { ok: false, refusal: "edge2-act-payload-mismatch" });
});

/* ================= cycle-4 mutation pins (sweep survivors) ========== */
/* One pin per SURVIVOR of the cycle-4 full mutation sweep
 * (scratch/c4/disposition-mutate.py). Each test names its mutant and
 * pins the exact refusal the removed guard produces, with a control
 * (or discriminating input) showing the guard-bearing path differs.
 * Poisoned-key views (`null` as a Map key) are deliberate: they pin
 * that the MODULE refuses on the operand itself and never delegates
 * the decision to a view that happens to resolve it. */

test("cycle 4 pin acf-exception-minor-off: the accepted-fix exception is severity-gated — major+owner+null-ref takes the shape floor", () => {
  // Mutant removes `finding.severity === "minor"` from the exception
  // candidate: a MAJOR owner null-ref update would ride the exception.
  const major = finding({ id: "F1", severity: "major" });
  const minor = finding({ id: "M1", severity: "minor" });
  const act = dispositionAct({ id: "A1", findingId: "F1" });
  const actM = dispositionAct({ id: "A1M", findingId: "M1" });
  const f = fx({
    findings: new Map([["F1", major], ["M1", minor]]),
    acts: new Map([["A1", act], ["A1M", actM]]),
    order: ["F1", "M1"],
  });
  const v = view(f);
  assert.deepEqual(
    acceptedFixOk(v, major, update({
      to: "accepted-fix", dispositionBy: "owner", authority: "A1", reproRunRef: null, reason: "owner reason",
    })),
    { ok: false, refusal: "accepted-fix-shape" },
    "pin acf-exception-minor-off: a non-minor null-ref owner update refuses at the shape floor (the exception is the ONLY null-ref route and it is minor-gated)",
  );
  // control: the identical shape on a minor IS the exception.
  assert.deepEqual(
    acceptedFixOk(v, minor, update({
      findingId: "M1", to: "accepted-fix", dispositionBy: "owner", authority: "A1M", reproRunRef: null, reason: "owner reason",
    })),
    { ok: true, exception: true },
    "control: minor + owner + null ref + echoed reason = the exception",
  );
});

test("cycle 4 pin acf-shape-floor-off: acceptedFixOk refuses a non-accepted-fix `to` at the shape floor", () => {
  // Mutant removes `if (update.to !== "accepted-fix") return
  // accepted-fix-shape`: any `to` would flow into the accepted-fix
  // machinery. The discriminating input is a well-formed GREEN
  // run under a different target — pristine refuses, the mutant
  // would accept it as an accepted-fix.
  const major = finding({ id: "F1" });
  const green = run({ id: "R1", findingId: "F1", result: "green" });
  const f = fx({
    findings: new Map([["F1", major]]),
    runs: new Map([["R1", green]]),
    order: ["F1"],
  });
  assert.deepEqual(
    acceptedFixOk(view(f), major, update({
      to: "closed-residual", dispositionBy: "orchestrator", reproRunRef: "R1",
    })),
    { ok: false, refusal: "accepted-fix-shape" },
    "pin acf-shape-floor-off: a non-accepted-fix transition never passes this predicate, however green its run",
  );
});

test("cycle 4 pin e1-not-minor-off: edge (1) refuses a non-minor target even with a fully valid exception operand set", () => {
  // Mutant removes `if (finding.severity !== "minor") return
  // edge1-not-minor`. The rest of the route is set up COMPLETE and
  // green so the mutant flips this vector to `{ ok: true, edge: 1 }`.
  const major = finding({ id: "F1", severity: "major" });
  const act = dispositionAct({ id: "A1", findingId: "F1", fromStatus: "superseded" });
  const f = fx({
    findings: new Map([["F1", major]]),
    acts: new Map([["A1", act]]),
    order: ["F1"],
  });
  f.closures.set("F1", "superseded");
  assert.deepEqual(
    reopenEdgesOk({
      view: view(f), finding: major, currentClosure: "superseded",
      update: update({ to: "accepted-fix", dispositionBy: "owner", authority: "A1", reproRunRef: null, reason: "owner reason" }),
    }),
    { ok: false, refusal: "edge1-not-minor" },
    "pin e1-not-minor-off: the named edge (1) is exclusively the MINOR owner exception",
  );
});

test("cycle 4 pin e1-reason-mismatch-off: edge (1) requires the update to echo the act reason verbatim", () => {
  // Mutant removes the reason-echo check on edge (1): a deviating
  // reason would ride the edge.
  const minor = finding({ id: "M1", severity: "minor" });
  const act = dispositionAct({ id: "A1", findingId: "M1", fromStatus: "superseded", reason: "canonical reason" });
  const f = fx({
    findings: new Map([["M1", minor]]),
    acts: new Map([["A1", act]]),
    order: ["M1"],
  });
  f.closures.set("M1", "superseded");
  const v = view(f);
  assert.deepEqual(
    reopenEdgesOk({
      view: v, finding: minor, currentClosure: "superseded",
      update: update({ findingId: "M1", to: "accepted-fix", dispositionBy: "owner", authority: "A1", reproRunRef: null, reason: "deviating reason" }),
    }),
    { ok: false, refusal: "edge1-reason-mismatch" },
    "pin e1-reason-mismatch-off: a reason that does not transcribe the act cannot carry the edge",
  );
  // control: the echoed reason carries it.
  assert.deepEqual(
    reopenEdgesOk({
      view: v, finding: minor, currentClosure: "superseded",
      update: update({ findingId: "M1", to: "accepted-fix", dispositionBy: "owner", authority: "A1", reproRunRef: null, reason: "canonical reason" }),
    }),
    { ok: true, reopened: true, edge: 1 },
    "control: the verbatim echo carries edge (1)",
  );
});

test("cycle 4 pin e2-discriminant-off: an unknown strand discriminant refuses at the dispatch head, BEFORE the placement witness", () => {
  // Mutant removes the hoisted C1-F10 discriminant check. The
  // discriminating input: unknown strand "c" AND a placement witness
  // of FALSE. Pristine refuses `edge2-no-strand-proof` (the hoisted
  // check runs first — an unknown proof never reaches the view's
  // placement door); the mutant asks placement first and answers
  // `edge2-strand-proof-unplaced`.
  const major = finding({ id: "M1", severity: "major" });
  const survivor = finding({ id: "S0" });
  const act = dispositionAct({ id: "A2", findingId: "M1", fromStatus: "superseded", toStatus: "closed-residual" });
  const f = fx({
    findings: new Map([["M1", major], ["S0", survivor]]),
    acts: new Map([["A2", act]]),
    order: ["S0", "M1"],
    unclean: new Set(["M1"]),
    proofPlacementOk: false,
  });
  f.closures.set("M1", "superseded");
  f.closureUpdates.set("M1", update({ id: "U-M1", findingId: "M1", to: "superseded", dispositionBy: "owner", supersedes: "S0" }));
  const badProof = ownerProof({ strand: "c", survivorFindingId: "S0" } as unknown as Edge2StrandProof);
  assert.equal(
    (reopenEdgesOk({
      view: view(f), finding: major, currentClosure: "superseded",
      update: update({ findingId: "M1", to: "closed-residual", dispositionBy: "owner", authority: "A2", reason: "owner reason" }),
      r4UncleanNeedsOwner: true, strandProof: badProof,
    }) as { refusal: string }).refusal,
    "edge2-no-strand-proof",
    "pin e2-discriminant-off: the hoisted unknown-discriminant refusal precedes every strand obligation AND the placement witness",
  );
  // control: with placement TRUE the same unknown proof still takes
  // the structural refusal (the exhaustive-dispatch tail) — never a
  // fall-through into strand (b)'s checks.
  f.proofPlacementOk = true;
  assert.equal(
    (reopenEdgesOk({
      view: view(f), finding: major, currentClosure: "superseded",
      update: update({ findingId: "M1", to: "closed-residual", dispositionBy: "owner", authority: "A2", reason: "owner reason" }),
      r4UncleanNeedsOwner: true, strandProof: badProof,
    }) as { refusal: string }).refusal,
    "edge2-no-strand-proof",
    "control: an unknown discriminant fails closed regardless of placement",
  );
});

test("cycle 4 pin e2a-survivor-exists-off: strand (a) refuses when the cited survivor does not resolve, before touching its filing act", () => {
  // Mutant removes `if (survivor === null) return
  // edge2-strand-a-unresolved`: the walk continues into
  // `view.filingActIdOf(null)` (crash) or an unresolved-elsewhere
  // refusal. The own-chain is built to resolve to a NONEXISTENT
  // survivor id so this is the FIRST door the mutant removes.
  const major = finding({ id: "M1", severity: "major" });
  const act = dispositionAct({ id: "A2", findingId: "M1", fromStatus: "superseded", toStatus: "closed-residual" });
  const f = fx({
    findings: new Map([["M1", major]]), // "GHOST" deliberately absent
    acts: new Map([["A2", act]]),
    integrity: new Map([["D-WD", { outcome: "withdrawn", faultId: "FLT", actId: "DA" }]]),
    faults: new Map([["FLT", { actId: "FA-GHOST" }]]),
    order: ["M1"],
    unclean: new Set(["M1"]),
  });
  f.closures.set("M1", "superseded");
  f.closureUpdates.set("M1", update({ id: "U-M1", findingId: "M1", to: "superseded", dispositionBy: "owner", supersedes: "GHOST" }));
  assert.equal(
    (reopenEdgesOk({
      view: view(f), finding: major, currentClosure: "superseded",
      update: update({ findingId: "M1", to: "closed-residual", dispositionBy: "owner", authority: "A2", reason: "owner reason" }),
      r4UncleanNeedsOwner: true,
      strandProof: ownerProof({ strand: "a", survivorFindingId: "GHOST", withdrawalDispositionRecordId: "D-WD" }),
    }) as { refusal: string }).refusal,
    "edge2-strand-a-unresolved",
    "pin e2a-survivor-exists-off: a cited survivor that resolves to no finding fails strand (a) closed at its own door",
  );
});

test("cycle 4 pin e2b-survivor-closure-off: strand (b) refuses a survivor whose CURRENT closure is not rejected-refuted, even with a valid refutation run on file", () => {
  // Mutant removes `if (view.closureOf(survivor.id) !==
  // "rejected-refuted") return edge2-strand-b-bad-survivor`. The
  // discriminating survivor: self-consistent `rejected-duplicate`
  // closure (walk-end legal) plus a technically VALID refutation run
  // (not-reproduced, baseline, digest) so the mutant walks on and
  // lands on the different refusal `edge2-strandb-run-closure-mismatch`
  // — proving pristine refuses EARLIER, at the closure door.
  const major = finding({ id: "M1", severity: "major" });
  const survivor = finding({ id: "S0" });
  const act = dispositionAct({ id: "A2", findingId: "M1", fromStatus: "superseded", toStatus: "closed-residual" });
  const rr = run({ id: "RR", findingId: "S0", result: "not-reproduced", executedArtifactDigest: BASELINE });
  const f = fx({
    findings: new Map([["M1", major], ["S0", survivor]]),
    runs: new Map([["RR", rr]]),
    acts: new Map([["A2", act]]),
    order: ["S0", "M1"],
    unclean: new Set(["M1"]),
  });
  f.closures.set("M1", "superseded");
  f.closureUpdates.set("M1", update({ id: "U-M1", findingId: "M1", to: "superseded", dispositionBy: "owner", supersedes: "S0" }));
  f.closures.set("S0", "rejected-duplicate"); // NOT rejected-refuted
  f.closureUpdates.set("S0", update({ id: "U-S0", findingId: "S0", to: "rejected-duplicate", supersedes: null }));
  assert.equal(
    (reopenEdgesOk({
      view: view(f), finding: major, currentClosure: "superseded",
      update: update({ findingId: "M1", to: "closed-residual", dispositionBy: "owner", authority: "A2", reason: "owner reason" }),
      r4UncleanNeedsOwner: true,
      strandProof: ownerProof({ strand: "b", survivorFindingId: "S0", survivorReproRunRef: "RR" }),
    }) as { refusal: string }).refusal,
    "edge2-strand-b-bad-survivor",
    "pin e2b-survivor-closure-off: a survivor not CURRENTLY closed rejected-refuted is a bad survivor, whatever refutable runs exist",
  );
});

test("cycle 4 pin oda-authority-null-off: a null authority refuses at the module door even when the view resolves an act under the null key", () => {
  // Mutant removes `if (update.authority === null) return
  // refusals.unresolved`: the predicate would delegate to
  // `view.findOwnerAct(null)`. The poisoned map entry under key null
  // (a well-formed act) proves the MODULE — not the view — decides:
  // pristine refuses `*-act-unresolved`, the mutant resolves the
  // poisoned act and ACCEPTS.
  const minor = finding({ id: "F1", severity: "minor" });
  const poisoned = dispositionAct({ id: "A-NULL", findingId: "F1", reason: "owner reason" });
  const f = fx({
    findings: new Map([["F1", minor]]),
    acts: new Map<string, OwnerAct>([[null as unknown as string, poisoned]]),
    order: ["F1"],
  });
  const v = view(f);
  assert.deepEqual(
    acceptedFixOk(v, minor, update({
      to: "accepted-fix", dispositionBy: "owner", authority: null, reproRunRef: null, reason: "owner reason",
    })),
    { ok: false, refusal: "edge1-act-unresolved" },
    "pin oda-authority-null-off (exception route): a null authority is unresolved BEFORE any view lookup",
  );
  // same door on the closed route: edge (1) with a null authority.
  f.closures.set("F1", "superseded");
  assert.deepEqual(
    reopenEdgesOk({
      view: v, finding: minor, currentClosure: "superseded",
      update: update({ to: "accepted-fix", dispositionBy: "owner", authority: null, reproRunRef: null, reason: "owner reason" }),
    }),
    { ok: false, refusal: "edge1-act-unresolved" },
    "pin oda-authority-null-off (edge 1): the same unresolved refusal on the reopening route",
  );
});

test("cycle 4 pin ref-ref-null-off: refutationOk refuses a null run reference itself — it never asks the view about null", () => {
  // Mutant removes `if (runRef === null) return run-unresolved`:
  // the predicate would consult `view.findRun(null)`. The poisoned
  // entry under key null is a FULLY VALID refuting run — pristine
  // refuses `run-unresolved`, the mutant returns `{ ok: true }`.
  const major = finding({ id: "F1" });
  const poisoned = run({ id: "RR-NULL", findingId: "F1", result: "not-reproduced", executedArtifactDigest: BASELINE });
  const f = fx({
    findings: new Map([["F1", major]]),
    runs: new Map<string, ReproRun>([[null as unknown as string, poisoned]]),
    order: ["F1"],
  });
  assert.deepEqual(
    refutationOk(view(f), major, null),
    { ok: false, reason: "run-unresolved" },
    "pin ref-ref-null-off: no evidence exists without a reference; the module refuses before delegating",
  );
});

test("cycle 4 pin own-correction-cycle-off: mutually-correcting refuted findings fail the own-chain walk closed (no infinite walk)", () => {
  // Run the synchronous walk in a separately killable process: a missing
  // cycle guard must fail this test within a deadline, not hang the suite.
  // The environment flag is set only on the child and prevents recursion.
  if (process.env.TRE_CYCLE_PIN_CHILD !== "1") {
    const env: NodeJS.ProcessEnv = { ...process.env, TRE_CYCLE_PIN_CHILD: "1" };
    delete env.NODE_TEST_CONTEXT;
    const child = spawnSync(process.execPath, [
      "--test-name-pattern=^cycle 4 pin own-correction-cycle-off:", fileURLToPath(import.meta.url),
    ], { env, timeout: 5000, killSignal: "SIGKILL", encoding: "utf8" });
    assert.ifError(child.error);
    assert.equal(child.status, 0, `cycle subprocess failed:\n${child.stdout}\n${child.stderr}`);
    assert.match(child.stdout, /# pass 1\b/, "the isolated cycle test must actually execute");
    return;
  }
  // A refuted with corrector B, B refuted with corrector A: the
  // visit-once walk must terminate with null.
  const A = finding({ id: "A", correctionOf: "B" });
  const B = finding({ id: "B", correctionOf: "A" });
  const M = finding({ id: "M" });
  const f = fx({ findings: new Map([["A", A], ["B", B], ["M", M]]), order: ["A", "B", "M"] });
  for (const id of ["A", "B"] as const) {
    f.closures.set(id, "rejected-refuted");
    f.closureUpdates.set(id, update({ id: `U-${id}`, findingId: id, to: "rejected-refuted", reproRunRef: `R${id}` }));
    f.runs.set(`R${id}`, run({ id: `R${id}`, findingId: id, result: "not-reproduced" }));
  }
  f.closures.set("M", "rejected-duplicate");
  f.closureUpdates.set("M", update({ id: "UM", findingId: "M", to: "rejected-duplicate", dispositionBy: "owner", supersedes: "A" }));
  assert.equal(ownEffectiveSurvivor(view(f), "M"), null,
    "pin own-correction-cycle-off: a correction CYCLE revisits a node — the visit-once walk fails closed, never spins");
});

test("cycle 4 pin sup-exists-off: a supersedes target must resolve to a finding, strict-backward ordering notwithstanding", () => {
  // Mutant removes the `findFinding(supersedes) === null` check:
  // "GHOST" is absent from `findings` but sits in the order BEFORE
  // the source, so the mutant passes on ordering alone.
  const source = finding({ id: "F1" });
  const f = fx({ findings: new Map([["F1", source]]), order: ["GHOST", "F1"] });
  assert.deepEqual(
    supersedeTargetOk(view(f), source, "GHOST"),
    { ok: false, refusal: "supersede-bad-target" },
    "pin sup-exists-off: strict precedence of a NONEXISTENT target is nothing — existence is checked independently",
  );
});

test("cycle 4 pin sup-null-off: a null supersedes target refuses even when the view resolves something under the null key", () => {
  // Mutant removes `if (supersedes === null) return
  // supersede-bad-target`: the poisoned `findings` entry (and order
  // slot) under key null would let the mutant answer ok.
  const source = finding({ id: "F1" });
  const ghost = finding({ id: "GHOST" });
  const f = fx({
    findings: new Map<string, AuditFinding>([[null as unknown as string, ghost], ["F1", source]]),
    order: [null as unknown as string, "F1"],
  });
  assert.deepEqual(
    supersedeTargetOk(view(f), source, null),
    { ok: false, refusal: "supersede-bad-target" },
    "pin sup-null-off: the null target is refused by the module, never delegated to the view",
  );
});

test("cycle 4 pin sup-self-off: self-supersede refuses in the module even when the view (wrongly) says the finding precedes itself", () => {
  // Mutant removes `if (supersedes === source.id) return
  // supersede-bad-target`: the index-based `precedesStrict` fixture
  // would still refuse a duplicate id (indexOf collision), so this
  // pin arms a view whose ordering witness (wrongly) returns TRUE —
  // only the module's own self-check stands between it and an ok.
  const source = finding({ id: "F1" });
  const f = fx({ findings: new Map([["F1", source]]), order: ["F1"] });
  const v: PrefixView = { ...view(f), precedesStrict: () => true };
  assert.deepEqual(
    supersedeTargetOk(v, source, "F1"),
    { ok: false, refusal: "supersede-bad-target" },
    "pin sup-self-off: self-reference is a module-level refusal, independent of the ordering witness",
  );
});

test("cycle 4 pin xlineage-rides-refutation-off: the narrow clause fires ONLY when the discharge rides the refutation — a refuted-corrected lineage discharged on other evidence is NOT refused", () => {
  // Mutant replaces `in_.dischargeRidesSurvivorRefutation` with true:
  // every refuted+duplicated-claim combination would refuse —
  // over-implementation the register does not state. The
  // discriminating vector: refuted survivor + corrected claim but the
  // discharge does NOT ride the refutation.
  assert.equal(
    refutedEvidenceDischargeOk({
      survivorClosedRejectedRefuted: true,
      dischargeRidesSurvivorRefutation: false,
      duplicateOfCorrectedClaim: true,
    }),
    true,
    "pin xlineage-rides-refutation-off: without the rides operand the narrow clause does not fire",
  );
  // controls: the named triple still refuses; the other two single-off
  // variants still pass.
  assert.equal(refutedEvidenceDischargeOk({ survivorClosedRejectedRefuted: true, dischargeRidesSurvivorRefutation: true, duplicateOfCorrectedClaim: true }), false,
    "control: the register-named combination refuses");
  assert.equal(refutedEvidenceDischargeOk({ survivorClosedRejectedRefuted: false, dischargeRidesSurvivorRefutation: true, duplicateOfCorrectedClaim: true }), true,
    "control: survivor not refuted — not this clause");
  assert.equal(refutedEvidenceDischargeOk({ survivorClosedRejectedRefuted: true, dischargeRidesSurvivorRefutation: true, duplicateOfCorrectedClaim: false }), true,
    "control: not a corrected claim — the unnamed cross-lineage discharge the register does NOT ban");
});
