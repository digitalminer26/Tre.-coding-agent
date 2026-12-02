/**
 * G1 step 5 — `src/findings/faults.ts` tests (NDR-g/h/o/l + the
 * faultsIfc seam), vectors per g1-implementation-mapping.md rows
 * g/h/o/l:
 *  - `ndr-g-only-list`: each listed cause mints WHEN the surrounding
 *    fault context holds; each near-miss does NOT; a listed cause in
 *    isolation (identity alive / no live refusal) mints nothing
 *    (the ONLY-list is necessary, NOT sufficient).
 *  - `ndr-h-identity`: post-disposition re-observation re-mints
 *    nothing (damage kinds, for all time); a disposed intake-refusal
 *    fault does NOT suppress a later distinct forged-refusal attempt
 *    (eventful identity); the class-B exclusion is DAMAGE-kind
 *    existence-based and intake-refusal undispositioned-only.
 *  - `ndr-o-liveness`: R1's resolution never binds R2; cleared or
 *    fault-INVALID refusals are refused as targets; `refiled` binds a
 *    LATER APPLIED equal-claim filing (NDR-c NFC pair pinned).
 *  - `ndr-l-taxonomy`: state-by-state table vector; terminal-by-
 *    cancellation reachable only via the cancel input; class
 *    membership per state (readjudication-owed = class B; a disposed
 *    fault contributes nothing — the NDR-m no-re-dirty pin).
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  FAULTS,
  Faults,
  failingCheckOfCode,
  integrityFaultCode,
  isDamageKind,
  isWithdrawnOnlyKind,
  cycleConditionClearsAfterRetire,
  cycleRetireExitAdmissible,
  classifyCycle,
  isEffectBindingException,
  unclassifiedConditions,
  INTAKE_REFUSAL_FAULT_CAUSE_CLOSED_SET,
  intakeRefusalOnly,
  causeAppliesToCheckClass,
  intakeRefusalFaultMintable,
  faultIdentity,
  faultIdentityExists,
  damageFaultMintable,
  excludedFromClassB,
  ACT_EFFECT_STATES,
  TERMINAL_EFFECT_STATES,
  isTerminalEffectState,
  terminalStateOf,
  stateClassMembership,
  driftResolution,
  type IntakeRefusalFaultCause,
  type TerminalStateInput,
  type ActFaultView,
  type DriftResolutionOperands,
  type ResolutionTargetView,
} from "../src/findings/faults.js";
import {
  UPDATE_TO_CLOSED_SET,
  type AuditFilingIntakeRefusal,
  type RefusalCheckClass,
} from "../src/findings/records.js";

/* ── fixtures ──────────────────────────────────────────────────────── */

function refusal(over: Partial<AuditFilingIntakeRefusal> = {}): AuditFilingIntakeRefusal {
  return {
    schema: "tre-supervisor/1",
    id: "R1",
    ts: 1,
    episodeId: "e1",
    kind: "audit-filing-intake-refusal",
    refusedActId: "A1",
    diagnosticCode: "owner-filing-draft-drift",
    checkClass: "filesystem-observation",
    intakePrefixEndId: "P",
    intakePrefixSha256: "sha-P",
    spoolObserved: "absent",
    observedSha256: null,
    adjudicatedDraftBytes: null,
    ...over,
  };
}

/** A full-context intake-refusal mint: every surrounding clause
 * holds, only `over` varies. */
function mintCtx(over: Partial<Parameters<typeof intakeRefusalFaultMintable>[0]> = {}) {
  const base = {
    cause: "rederivation-log-failed" as string,
    refusal: refusal({ checkClass: "log-derivative" as RefusalCheckClass }),
    actId: "A1",
    evidenceRefs: ["R1"],
    undispositionedIdentityExists: false,
  };
  return { ...base, ...over };
}

/* ── seam: classOf is a lookup of the registered conditions (NDR-q) ── */

test("classOf: registered conditions answer their registered class", () => {
  assert.equal(FAULTS.classOf("integrity-fault-open"), "O");
  assert.equal(FAULTS.classOf("readjudication-owed"), "B");
  assert.equal(FAULTS.classOf("effect-owed"), "B");
  assert.equal(FAULTS.classOf("refused:owner-filing-draft-drift"), "O");
  assert.equal(FAULTS.classOf("correction-lineage-cycle"), "O");
});

test("classOf: unregistered code answers null (fail-closed, never a guessed class)", () => {
  assert.equal(FAULTS.classOf("no-such-condition"), null);
  assert.equal(FAULTS.classOf(""), null);
});

test("totality: every registered canonical condition carries a valid class", () => {
  assert.deepEqual(unclassifiedConditions(), []);
});

/* ── seam: blocksEdge table (step-4 NDR-n semantics) ───────────────── */

test("blocksEdge: DAMAGE kinds block EVERY lifecycle edge", () => {
  for (const kind of ["effect-record", "findingRef-artifact", "act-payload", "readjudication-group"] as const) {
    for (const edge of UPDATE_TO_CLOSED_SET) {
      assert.equal(
        FAULTS.blocksEdge(integrityFaultCode(kind), edge),
        true,
        `${kind} must block ${edge}`,
      );
    }
  }
});

test("blocksEdge: intake-refusal blocks accepted-fix ONLY", () => {
  const code = integrityFaultCode("intake-refusal");
  assert.equal(FAULTS.blocksEdge(code, "accepted-fix"), true);
  for (const edge of UPDATE_TO_CLOSED_SET) {
    if (edge === "accepted-fix") continue;
    assert.equal(FAULTS.blocksEdge(code, edge), false, `${edge} stays admissible`);
  }
});

test("blocksEdge: kind-vague integrity-fault-open takes the damage reading; non-fault codes block nothing", () => {
  for (const edge of UPDATE_TO_CLOSED_SET) {
    assert.equal(FAULTS.blocksEdge("integrity-fault-open", edge), true);
  }
  // A refusal-condition code is NOT an integrity fault — never a block.
  for (const edge of UPDATE_TO_CLOSED_SET) {
    assert.equal(FAULTS.blocksEdge("refused:owner-filing-mapping", edge), false);
  }
  assert.equal(FAULTS.blocksEdge("bogus:kind", "accepted-fix"), false);
  // namespaced unknown kind falls through to null (not a fault)
  assert.equal(failingCheckOfCode("integrity-fault:not-a-kind"), null);
});

test("failingCheckOfCode: bare kind, namespaced kind, prefix unknown, refusal codes", () => {
  assert.equal(failingCheckOfCode("act-payload"), "act-payload");
  assert.equal(failingCheckOfCode("integrity-fault:findingRef-artifact"), "findingRef-artifact");
  assert.equal(failingCheckOfCode("refused:correction-ambiguity"), null);
  assert.equal(integrityFaultCode("readjudication-group"), "integrity-fault:readjudication-group");
});

/* ── NDR-g: the closed ONLY-list ───────────────────────────────────── */

test("ndr-g-only-list: the ONLY-list is the closed eight canonical causes", () => {
  assert.deepEqual([...INTAKE_REFUSAL_FAULT_CAUSE_CLOSED_SET], [
    "rederivation-log-failed",
    "rederivation-draft-failed",
    "rederivation-mixed-failed",
    "bytes-absent",
    "bytes-malformed",
    "bytes-digest-mismatch",
    "binding-pair-missing-or-malformed",
    "self-contradictory-field",
  ]);
  assert.equal(intakeRefusalOnly("rederivation-log-failed"), true);
  // near-miss spellings / causes the register does NOT name:
  assert.equal(intakeRefusalOnly("rederivation-failed"), false);
  assert.equal(intakeRefusalOnly("transient-io-retry"), false); // retries never terminalize
  assert.equal(intakeRefusalOnly("bytes-merged"), false);
  assert.equal(intakeRefusalOnly(""), false);
});

test("ndr-g-only-list: each listed cause mints WHEN the surrounding context holds", () => {
  const classFor = (c: IntakeRefusalFaultCause): RefusalCheckClass =>
    c === "rederivation-log-failed"
      ? "log-derivative"
      : c === "rederivation-draft-failed"
        ? "draft-derivative"
        : c === "rederivation-mixed-failed"
          ? "mixed"
          : c === "bytes-absent" || c === "bytes-malformed" || c === "bytes-digest-mismatch"
            ? "draft-derivative"
            : "filesystem-observation"; // the class-agnostic causes on any class
  for (const cause of INTAKE_REFUSAL_FAULT_CAUSE_CLOSED_SET) {
    const res = intakeRefusalFaultMintable(
      mintCtx({ cause, refusal: refusal({ checkClass: classFor(cause) }) }),
    );
    assert.equal(res, null, `listed cause ${cause} mints in full context`);
  }
});

test("ndr-g-only-list: an unlisted cause raises nothing even in full context", () => {
  const res = intakeRefusalFaultMintable(mintCtx({ cause: "transient-io-retry" }));
  assert.equal(res, "cause-not-listed");
});

test("ndr-g-only-list: cause/checkClass coupling — near-miss classes raise nothing (R5-C10-5)", () => {
  // bytes conditions apply ONLY on a draft-derivative or MIXED refusal
  assert.equal(causeAppliesToCheckClass("bytes-absent", "draft-derivative"), true);
  assert.equal(causeAppliesToCheckClass("bytes-digest-mismatch", "mixed"), true);
  assert.equal(causeAppliesToCheckClass("bytes-malformed", "log-derivative"), false);
  assert.equal(causeAppliesToCheckClass("bytes-malformed", "filesystem-observation"), false);
  // the re-derivation causes are class-specific by construction
  assert.equal(causeAppliesToCheckClass("rederivation-log-failed", "log-derivative"), true);
  assert.equal(causeAppliesToCheckClass("rederivation-log-failed", "mixed"), false);
  assert.equal(causeAppliesToCheckClass("rederivation-draft-failed", "draft-derivative"), true);
  assert.equal(causeAppliesToCheckClass("rederivation-draft-failed", "mixed"), false);
  assert.equal(causeAppliesToCheckClass("rederivation-mixed-failed", "mixed"), true);
  assert.equal(causeAppliesToCheckClass("rederivation-mixed-failed", "draft-derivative"), false);
  // the binding-pair / self-contradiction causes are class-agnostic
  assert.equal(causeAppliesToCheckClass("binding-pair-missing-or-malformed", "log-derivative"), true);
  assert.equal(causeAppliesToCheckClass("self-contradictory-field", "filesystem-observation"), true);
  // and the mint gate refuses the mismatch even though the cause is listed
  assert.equal(
    intakeRefusalFaultMintable(
      mintCtx({ cause: "bytes-absent", refusal: refusal({ checkClass: "log-derivative" }) }),
    ),
    "cause-class-mismatch",
  );
});

test("ndr-g-only-list: a listed cause IN ISOLATION mints nothing (necessary, not sufficient)", () => {
  // no live refusal at all (no live act / unresolved record):
  assert.equal(intakeRefusalFaultMintable(mintCtx({ refusal: null })), "no-live-refusal");
  // identity already standing (undispositioned fault of the same eventful identity):
  assert.equal(
    intakeRefusalFaultMintable(mintCtx({ undispositionedIdentityExists: true })),
    "identity-alive",
  );
  // the refusal is of a DIFFERENT act:
  assert.equal(
    intakeRefusalFaultMintable(mintCtx({ refusal: refusal({ checkClass: "log-derivative", refusedActId: "A2" }) })),
    "refusal-act-mismatch",
  );
  // the refusal is not among the fault's evidenceRefs (NDR-h clause):
  assert.equal(
    intakeRefusalFaultMintable(mintCtx({ evidenceRefs: ["R9"], refusal: refusal({ checkClass: "log-derivative" }) })),
    "refusal-not-evidenced",
  );
});

/* ── NDR-h: identity, mint gate, class-B exclusion ─────────────────── */

test("ndr-h-identity: damage identity is (actId, failingCheck); intake-refusal is eventful", () => {
  assert.equal(
    faultIdentity({ actId: "A1", failingCheck: "act-payload", refusalRecordId: null }),
    '["A1","act-payload"]',
  );
  const e1 = faultIdentity({ actId: "A1", failingCheck: "intake-refusal", refusalRecordId: "R1" });
  const e2 = faultIdentity({ actId: "A1", failingCheck: "intake-refusal", refusalRecordId: "R2" });
  assert.notEqual(e1, e2, "a distinct forged-refusal attempt is a DISTINCT identity");
});

test("ndr-h-identity: delimiter-bearing IDs retain tuple boundaries", () => {
  const a = { actId: "A", failingCheck: "intake-refusal" as const, refusalRecordId: "R|intake-refusal|S" };
  const b = { actId: "A|intake-refusal|R", failingCheck: "intake-refusal" as const, refusalRecordId: "S" };
  assert.notEqual(faultIdentity(a), faultIdentity(b));
  assert.equal(faultIdentityExists([a], b), false);
  assert.equal(faultIdentityExists([a], a), true);
  const result = terminalStateOf(ts({ faults: [
    { ...a, disposed: false, dispositionOutcome: null },
    { ...b, disposed: false, dispositionOutcome: null },
  ] }));
  assert.deepEqual(result.openConditions, [faultIdentity(a), faultIdentity(b)]);
  assert.notEqual(result.openConditions[0], result.openConditions[1]);
});

test("ndr-h-identity: post-disposition re-observation re-mints nothing (damage, for all time)", () => {
  const standing = [{ actId: "A1", failingCheck: "effect-record" as const, refusalRecordId: null }];
  // re-observation of the SAME damage after disposition — same identity:
  assert.equal(faultIdentityExists(standing, { actId: "A1", failingCheck: "effect-record", refusalRecordId: null }), true);
  assert.equal(
    damageFaultMintable({
      failingCheck: "effect-record",
      refusalRecordId: null,
      actId: "A1",
      identityExists: true,
    }),
    "identity-exists",
  );
  // fresh damage elsewhere mints:
  assert.equal(
    damageFaultMintable({
      failingCheck: "findingRef-artifact",
      refusalRecordId: null,
      actId: "A1",
      identityExists: false,
    }),
    null,
  );
});

test("ndr-h: fault shape gates — nullability and closed kind", () => {
  // non-null refusalRecordId on a DAMAGE kind is malformed (R5-C9-4):
  assert.equal(
    damageFaultMintable({
      failingCheck: "act-payload",
      refusalRecordId: "R1",
      actId: "A1",
      identityExists: false,
    }),
    "nullability-invalid",
  );
  // the intake-refusal kind routes to its own gate:
  assert.equal(
    damageFaultMintable({
      failingCheck: "intake-refusal",
      refusalRecordId: "R1",
      actId: "A1",
      identityExists: false,
    }),
    "use-intake-refusal-gate",
  );
});

test("ndr-h pin: a failingCheck OUTSIDE the closed set raises bad-failing-check BEFORE any other gate", () => {
  // The closed-set gate must run FIRST: a non-member that would pass
  // every downstream gate (null refusalRecordId satisfies the
  // damage-side nullability rule) is still refused.
  assert.equal(
    damageFaultMintable({
      failingCheck: "not-a-kind" as never,
      refusalRecordId: null,
      actId: "A1",
      identityExists: false,
    }),
    "bad-failing-check",
  );
  // …and a non-member carrying a refusalRecordId is refused as
  // bad-failing-check too — NOT misrouted to nullability-invalid:
  assert.equal(
    damageFaultMintable({
      failingCheck: "not-a-kind" as never,
      refusalRecordId: "R1",
      actId: "A1",
      identityExists: false,
    }),
    "bad-failing-check",
  );
});

test("ndr-h-identity: a disposed intake-refusal fault NEVER suppresses a later distinct forged attempt", () => {
  // R1's fault was disposed (identity NOT standing); a NEW forged
  // refusal R2 for the same act is a distinct eventful identity:
  assert.equal(
    intakeRefusalFaultMintable(
      mintCtx({
        cause: "rederivation-log-failed",
        refusal: refusal({ id: "R2", checkClass: "log-derivative" }),
        evidenceRefs: ["R2"],
        undispositionedIdentityExists: false,
      }),
    ),
    null,
  );
  // but re-minting the SAME identity while undispositioned is refused:
  assert.equal(
    intakeRefusalFaultMintable(
      mintCtx({
        cause: "rederivation-log-failed",
        refusal: refusal({ id: "R2", checkClass: "log-derivative" }),
        evidenceRefs: ["R2"],
        undispositionedIdentityExists: true,
      }),
    ),
    "identity-alive",
  );
});

test("ndr-h: class-B exclusion — DAMAGE existence-based (open OR disposed), intake-refusal undispositioned-only", () => {
  for (const kind of ["effect-record", "findingRef-artifact", "act-payload", "readjudication-group"] as const) {
    assert.equal(excludedFromClassB(kind, false), true, `${kind} open excludes`);
    assert.equal(excludedFromClassB(kind, true), true, `${kind} disposed STILL excludes (v15 R5-C8-1)`);
  }
  assert.equal(excludedFromClassB("intake-refusal", false), true);
  assert.equal(excludedFromClassB("intake-refusal", true), false, "disposed lifts the exclusion (v14 R5-C8-1)");
});

test("kind tables: damage / withdrawn-only / disjointness pin", () => {
  assert.equal(isDamageKind("readjudication-group"), true);
  assert.equal(isDamageKind("intake-refusal"), false);
  assert.equal(isWithdrawnOnlyKind("act-payload"), true);
  assert.equal(isWithdrawnOnlyKind("readjudication-group"), true);
  assert.equal(isWithdrawnOnlyKind("effect-record"), false, "effect-record refiles");
});

/* ── NDR-l: terminal taxonomy, state-by-state table vector ─────────── */

const fault = (failingCheck: ActFaultView["failingCheck"], disposed: boolean, outcome: ActFaultView["dispositionOutcome"] = null, refusalId = "R1"): ActFaultView => ({
  actId: "A1",
  refusalRecordId: failingCheck === "intake-refusal" ? refusalId : null,
  failingCheck,
  disposed,
  dispositionOutcome: disposed ? outcome : null,
});

function ts(over: Partial<TerminalStateInput> = {}): TerminalStateInput {
  return {
    applied: false,
    permanentRefusalLive: false,
    cancelledCure: false,
    faults: [],
    readjudicationOutcome: null,
    ...over,
  };
}

test("ndr-l-taxonomy: the taxonomy is the closed five terminal states + readjudication-owed + open", () => {
  assert.deepEqual([...ACT_EFFECT_STATES], [
    "applied",
    "terminal-by-refusal",
    "terminal-by-damage",
    "terminal-by-disposition",
    "terminal-by-cancellation",
    "readjudication-owed",
    "open",
  ]);
  assert.equal(TERMINAL_EFFECT_STATES.length, 5);
  assert.equal(isTerminalEffectState("readjudication-owed"), false, "the named NON-terminal durable state");
  assert.equal(isTerminalEffectState("open"), false);
  for (const s of TERMINAL_EFFECT_STATES) assert.equal(isTerminalEffectState(s), true);
});

test("ndr-l-taxonomy: state-by-state table vector", () => {
  const cases: [string, TerminalStateInput, string, boolean][] = [
    ["cancel op ⇒ terminal-by-cancellation", ts({ cancelledCure: true }), "terminal-by-cancellation", false],
    ["damage open ⇒ open (class O via the condition)", ts({ faults: [fault("effect-record", false)] }), "open", false],
    ["damage refiled ⇒ terminal-by-damage, claim live", ts({ faults: [fault("effect-record", true, "refiled")] }), "terminal-by-damage", false],
    ["damage withdrawn ⇒ terminal-by-damage + claim-retired", ts({ faults: [fault("findingRef-artifact", true, "withdrawn")] }), "terminal-by-damage", true],
    ["group withdrawn ⇒ EXACTLY like damage withdrawn (v19 R5-C13-1/2)", ts({ faults: [fault("readjudication-group", true, "withdrawn")], readjudicationOutcome: null }), "terminal-by-damage", true],
    ["act-payload withdrawn ⇒ terminal-by-damage + retired (refiled inexpressible)", ts({ faults: [fault("act-payload", true, "withdrawn")] }), "terminal-by-damage", true],
    ["intake-refusal open ⇒ open (class O)", ts({ faults: [fault("intake-refusal", false)] }), "open", false],
    ["intake-refusal refiled ⇒ terminal-by-disposition", ts({ faults: [fault("intake-refusal", true, "refiled")] }), "terminal-by-disposition", false],
    ["intake-refusal withdrawn, no outcome ⇒ readjudication-owed", ts({ faults: [fault("intake-refusal", true, "withdrawn")] }), "readjudication-owed", false],
    ["intake-refusal withdrawn + outcome applied ⇒ applied", ts({ faults: [fault("intake-refusal", true, "withdrawn")], readjudicationOutcome: "applied" }), "applied", false],
    ["intake-refusal withdrawn + outcome refused ⇒ terminal-by-refusal", ts({ faults: [fault("intake-refusal", true, "withdrawn")], readjudicationOutcome: "refused" }), "terminal-by-refusal", false],
    ["live permanent refusal ⇒ terminal-by-refusal", ts({ permanentRefusalLive: true }), "terminal-by-refusal", false],
    ["applied ⇒ applied", ts({ applied: true }), "applied", false],
    ["nothing ⇒ open", ts(), "open", false],
  ];
  for (const [name, input, state, retired] of cases) {
    const r = terminalStateOf(input);
    assert.equal(r.state, state, name);
    assert.equal(r.claimRetired, retired, `${name} (claimRetired)`);
  }
});

test("ndr-l: terminal-by-cancellation is reachable by the cancel input ONLY (it dominates)", () => {
  // even with damage and a live refusal standing, the cancellation
  // fact (from the residual-cure-cancel op) is the classification:
  const r = terminalStateOf(
    ts({
      cancelledCure: true,
      permanentRefusalLive: true,
      applied: true,
      faults: [fault("effect-record", true, "withdrawn")],
    }),
  );
  assert.equal(r.state, "terminal-by-cancellation");
  assert.equal(stateClassMembership(r), "none", "neither a B item nor an O item — the record IS the clearing evidence");
});

test("ndr-l: damage precedence — an OPEN damage fault is the act's item (class O), never the refusal branch", () => {
  const r = terminalStateOf(
    ts({ permanentRefusalLive: true, faults: [fault("act-payload", false)] }),
  );
  assert.equal(r.state, "open");
  assert.equal(stateClassMembership(r, { openUndisposedFault: true }), "O");
});

test("ndr-l class membership per state: readjudication-owed = class B; terminal states owe nothing", () => {
  assert.equal(stateClassMembership({ state: "readjudication-owed", claimRetired: false, openConditions: [] }), "B");
  assert.equal(stateClassMembership({ state: "terminal-by-refusal", claimRetired: false, openConditions: [] }), "O", "the unresolved refusal CONDITION is the class-O item");
  assert.equal(
    stateClassMembership({ state: "terminal-by-refusal", claimRetired: false, openConditions: [] }, { permanentRefusalConditionOpen: false }),
    "none",
    "refusal resolved by NDR-o ⇒ the condition is gone; nothing owed",
  );
  assert.equal(stateClassMembership({ state: "terminal-by-damage", claimRetired: true, openConditions: [] }), "none");
  assert.equal(stateClassMembership({ state: "terminal-by-disposition", claimRetired: false, openConditions: [] }), "none");
  assert.equal(stateClassMembership({ state: "applied", claimRetired: false, openConditions: [] }), "none");
  assert.equal(stateClassMembership({ state: "open", claimRetired: false, openConditions: [] }), "none");
  assert.equal(stateClassMembership({ state: "open", claimRetired: false, openConditions: [] }, { openUndisposedFault: true }), "O");
});

test("ndr-l pin: MIXED damage dispositions — `some` withdrew, claim retired once, not twice", () => {
  // one damage fault withdrawn + one refiled ⇒ the claim is RETIRED
  // (the withdrawal); `every`-semantics would wrongly keep it live:
  const mixed = [fault("effect-record", true, "withdrawn"), fault("findingRef-artifact", true, "refiled")];
  const r = terminalStateOf(ts({ faults: mixed }));
  assert.equal(r.state, "terminal-by-damage");
  assert.equal(r.claimRetired, true, "any withdrawal retires the claim (v19 R5-C13-2)");
  // all refiled ⇒ claim live via the fresh findings:
  const allRefiled = [fault("effect-record", true, "refiled"), fault("findingRef-artifact", true, "refiled")];
  const r2 = terminalStateOf(ts({ faults: allRefiled }));
  assert.equal(r2.state, "terminal-by-damage");
  assert.equal(r2.claimRetired, false, "no withdrawal ⇒ claim stays live");
});

test("ndr-l pin: damage terminality preserves the open refusal condition", () => {
  // Damage determines effect state; the independent open condition remains O.
  const r = terminalStateOf(
    ts({
      faults: [
        fault("effect-record", true, "refiled"),
        fault("intake-refusal", false),
      ],
    }),
  );
  assert.equal(r.state, "terminal-by-damage");
  assert.equal(r.claimRetired, false);
  assert.deepEqual(r.openConditions, ['["A1","intake-refusal","R1"]']);
  assert.equal(stateClassMembership(r), "O");
  // withdrawn damage retires the claim even with a refusal fault in
  // the set — retirement keys on the DAMAGE set only:
  const r2 = terminalStateOf(
    ts({
      faults: [
        fault("act-payload", true, "withdrawn"),
        fault("intake-refusal", true, "withdrawn"),
      ],
      readjudicationOutcome: "applied",
    }),
  );
  assert.equal(r2.state, "terminal-by-damage", "not 'applied' — the readjudication branch is unreachable under damage standing");
  assert.equal(r2.claimRetired, true);
  assert.deepEqual(r2.openConditions, []);
});

test("ndr-h/m: distinct open refusal identities survive independent disposition", () => {
  const r1 = fault("intake-refusal", false, null, "R1");
  const r2 = fault("intake-refusal", false, null, "R2");
  const both = terminalStateOf(ts({ faults: [r1, r2] }));
  assert.deepEqual(both.openConditions, ['["A1","intake-refusal","R1"]', '["A1","intake-refusal","R2"]']);
  assert.equal(stateClassMembership(both), "O");
  const remaining = terminalStateOf(ts({ faults: [{ ...r1, disposed: true, dispositionOutcome: "refiled" }, r2] }));
  assert.deepEqual(remaining.openConditions, ['["A1","intake-refusal","R2"]']);
  assert.equal(stateClassMembership(remaining), "O");
});

test("ndr-l pin: MIXED intake-refusal dispositions — WITHDRAWN dominates refiled", () => {
  // one refiled + one withdrawn refusal ⇒ the withdrawn chain decides
  // (a preference for refiled would wrongly reach terminal-by-
  // disposition while a withdrawal still owes re-adjudication):
  const mixed = [fault("intake-refusal", true, "refiled"), fault("intake-refusal", true, "withdrawn")];
  const r = terminalStateOf(ts({ faults: mixed }));
  assert.equal(r.state, "readjudication-owed");
  assert.equal(stateClassMembership(r), "B");
});

/* ── NDR-o: drift-resolution binds the REFUSAL ─────────────────────── */

function targetView(over: Partial<ResolutionTargetView> = {}): ResolutionTargetView {
  return {
    refusal: refusal(),
    currentLiveTarget: true,
    faultInvalid: false,
    alreadyResolved: false,
    refusedActClaim: "claim text",
    newAct: null,
    ...over,
  };
}

const op = (over: Partial<DriftResolutionOperands> = {}): DriftResolutionOperands => ({
  refusedActId: "A1",
  refusalRecordId: "R1",
  outcome: "withdrawn",
  newActId: null,
  ...over,
});

test("ndr-o: a valid unresolved non-current target fails closed for both outcomes", () => {
  const view = targetView({ currentLiveTarget: false, newAct: { isAuditFiling: true, laterThanRefusedAct: true, effectApplied: true, claim: "claim text" } });
  assert.equal(driftResolution(op(), view), "resolution-target-not-live");
  assert.equal(driftResolution(op({ outcome: "refiled", newActId: "A2" }), view), "resolution-target-not-live");
  assert.equal(driftResolution(op(), { ...view, currentLiveTarget: undefined as unknown as boolean }), "resolution-target-not-live");
});

test("ndr-o-liveness: withdrawn against a live refusal is admissible; newActId must be null", () => {
  assert.equal(driftResolution(op(), targetView()), null);
  assert.equal(driftResolution(op({ newActId: "A9" }), targetView()), "withdrawn-carries-new-act");
});

test("ndr-o-liveness: refiled binds a LATER APPLIED equal-claim filing", () => {
  assert.equal(
    driftResolution(
      op({ outcome: "refiled", newActId: "A2" }),
      targetView({ newAct: { isAuditFiling: true, laterThanRefusedAct: true, effectApplied: true, claim: "claim text" } }),
    ),
    null,
  );
  // the NDR-c pin: NFC-decomposed vs composed claim pair is EQUAL
  // ("e"+U+0301 decomposes; U+00E9 composes — same NFC form):
  assert.equal(
    driftResolution(
      op({ outcome: "refiled", newActId: "A2" }),
      targetView({
        refusedActClaim: "bim caf\u0065\u0301 probe", // decomposed
        newAct: { isAuditFiling: true, laterThanRefusedAct: true, effectApplied: true, claim: "bim café probe" }, // composed
      }),
    ),
    null,
  );
});

test("ndr-o-liveness: refiled near-misses are all refused drift-resolution-mismatch", () => {
  // no newActId:
  assert.equal(driftResolution(op({ outcome: "refiled", newActId: null }), targetView()), "drift-resolution-mismatch");
  // newAct does not resolve:
  assert.equal(
    driftResolution(op({ outcome: "refiled", newActId: "A2" }), targetView({ newAct: null })),
    "drift-resolution-mismatch",
  );
  // newAct NOT effectApplied (a conforming act that drifted/was refused must NOT clear the hold):
  assert.equal(
    driftResolution(op({ outcome: "refiled", newActId: "A2" }), targetView({ newAct: { isAuditFiling: true, laterThanRefusedAct: true, effectApplied: false, claim: "claim text" } })),
    "drift-resolution-mismatch",
  );
  // claim NOT equal (case-differ is NOT an NFC pair — stays unequal):
  assert.equal(
    driftResolution(op({ outcome: "refiled", newActId: "A2" }), targetView({ newAct: { isAuditFiling: true, laterThanRefusedAct: true, effectApplied: true, claim: "Claim text" } })),
    "drift-resolution-mismatch",
  );
  // refused act's claim unestablishable from durable evidence ⇒ fail closed:
  assert.equal(
    driftResolution(op({ outcome: "refiled", newActId: "A2" }), targetView({ refusedActClaim: null, newAct: { isAuditFiling: true, laterThanRefusedAct: true, effectApplied: true, claim: "claim text" } })),
    "drift-resolution-mismatch",
  );
});

test("ndr-o: same or earlier act and non-filing cannot resolve", () => {
  for (const [id, isAuditFiling, laterThanRefusedAct] of [
    ["A1", true, false], ["A0", true, false], ["A2", false, true],
  ] as const) {
    assert.equal(driftResolution(op({ outcome: "refiled", newActId: id }),
      targetView({ newAct: { isAuditFiling, laterThanRefusedAct, effectApplied: true, claim: "claim text" } })),
      "drift-resolution-mismatch");
  }
});

test("ndr-l: open fault conditions survive independently and in order", () => {
  const r = terminalStateOf(ts({ faults: [fault("effect-record", false), fault("intake-refusal", false)] }));
  assert.equal(r.state, "open");
  assert.deepEqual(r.openConditions, ['["A1","effect-record"]', '["A1","intake-refusal","R1"]']);
  assert.ok(r.openConditions.length >= 1);
  assert.equal(stateClassMembership(r), "O");
  assert.equal(stateClassMembership({ state: "readjudication-owed", claimRetired: false, openConditions: ['["A1","intake-refusal","R1"]'] }), "O");
});

test("ndr-o pin: refiled WITHOUT newActId is refused even when a live applied newAct exists", () => {
  // An applied act with an equal claim is NOT enough: without the
  // explicit newActId operand there is no binding to resolve against.
  assert.equal(
    driftResolution(
      op({ outcome: "refiled", newActId: null }),
      targetView({ newAct: { isAuditFiling: true, laterThanRefusedAct: true, effectApplied: true, claim: "claim text" } }),
    ),
    "drift-resolution-mismatch",
  );
});

test("ndr-o pin: a null newAct claim fails closed (never coerced equal to an empty claim)", () => {
  // claimEqual is a total function over non-null strings; a null
  // claim must refuse BEFORE the comparison (a "" coercion would
  // match an empty refused claim):
  assert.equal(
    driftResolution(
      op({ outcome: "refiled", newActId: "A2" }),
      targetView({ refusedActClaim: "", newAct: { isAuditFiling: true, laterThanRefusedAct: true, effectApplied: true, claim: null as unknown as string } }),
    ),
    "drift-resolution-mismatch",
  );
});

test("ndr-o-liveness: R1's resolution NEVER binds R2; a cleared refusal is refused as a target", () => {
  // R1 already resolved: second resolution naming R1 is refused…
  assert.equal(driftResolution(op(), targetView({ alreadyResolved: true })), "resolution-already-resolved");
  // …but after re-adjudication appends R2, a resolution naming R2 is
  // admissible (dedup key (refusedActId, refusalRecordId) is per-refusal):
  assert.equal(
    driftResolution(
      op({ refusalRecordId: "R2" }),
      targetView({ refusal: refusal({ id: "R2" }), alreadyResolved: false }),
    ),
    null,
  );
});

test("ndr-o-liveness: a fault-INVALID refusal is NEVER a resolution target", () => {
  assert.equal(driftResolution(op(), targetView({ faultInvalid: true })), "resolution-target-fault-invalid");
  // …even if it also looks already-resolved (invalidity checked first-class, no case split):
  assert.equal(
    driftResolution(op(), targetView({ faultInvalid: true, alreadyResolved: true })),
    "resolution-target-fault-invalid",
  );
});

test("ndr-o-liveness: an unknown refusalRecordId, or one of a different act, is no target at all", () => {
  assert.equal(driftResolution(op(), targetView({ refusal: null })), "resolution-target-unknown");
  assert.equal(
    driftResolution(op({ refusedActId: "AX" }), targetView()),
    "resolution-target-unknown",
    "operands must agree with the resolved record on every axis",
  );
  assert.equal(
    driftResolution(op({ refusalRecordId: "R7" }), targetView()),
    "resolution-target-unknown",
  );
});

/* ── cycle conditions (NDR-n step 4 / v35) ─────────────────────────── */

test("cycle clearing predicate + exit admissibility (v35 D2(i))", () => {
  assert.equal(cycleConditionClearsAfterRetire(0), true);
  assert.equal(cycleConditionClearsAfterRetire(1), false, "one retire per surviving cycle");
  assert.equal(cycleRetireExitAdmissible("pure-correctionOf"), true);
  assert.equal(cycleRetireExitAdmissible("mixed-kind"), false, "terminal needs-owner, no exit");
  assert.equal(cycleRetireExitAdmissible("pure-duplicate-superseded"), false);
  assert.equal(classifyCycle(["correctionOf", "correctionOf"]), "pure-correctionOf");
  assert.equal(classifyCycle(["duplicate", "superseded"]), "pure-duplicate-superseded");
  assert.equal(classifyCycle(["correctionOf", "superseded"]), "mixed-kind");
  assert.equal(classifyCycle(["correctionOf", "duplicate"]), "mixed-kind");
});

test("NDR-v effect-binding exception membership is the closed set check", () => {
  assert.equal(isEffectBindingException("permanent-refusal-filing"), true);
  assert.equal(isEffectBindingException("unsettled-residual-cure"), true);
  assert.equal(
    isEffectBindingException("derived-settlement-digest-equal" as never),
    false,
    "not a member of the closed set",
  );
});

/* ── seam contract: Faults is stateless and injectable ─────────────── */

test("the concrete Faults implements the seam and is stateless across calls", () => {
  const f = new Faults();
  assert.equal(f instanceof Faults, true);
  const a1 = f.blocksEdge(integrityFaultCode("act-payload"), "accepted-fix");
  const a2 = f.blocksEdge(integrityFaultCode("act-payload"), "accepted-fix");
  assert.equal(a1 && a2, true);
  assert.equal(f.classOf("integrity-fault-open"), f.classOf("integrity-fault-open"));
  // the injected singleton answers IDENTICALLY to a fresh instance
  // (one canonical condition list — fold and faults can never drift):
  assert.equal(FAULTS.classOf("quiesce-stall"), f.classOf("quiesce-stall"));
});
