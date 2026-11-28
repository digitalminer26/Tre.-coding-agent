/**
 * G1 step 3 — `src/findings/fold.ts` tests (NDR-l/m/n/b/v fold half).
 *
 * Vectors ported per g1-implementation-mapping.md rows b/l/m/n/v
 * ("lineage/r4 vectors land with step 3"): the NDR-n schema vectors
 * (b)/(c)/(d) for the no-live-tip branch, the terminalized-live-tip
 * delegation, the admitted cyclic prefix (routed, not assumed away —
 * R5-C18-4), the NDR-b discharge cases, and the NDR-v shared
 * exception predicate. The queue.ts caller sites re-derive the SAME
 * classification against one prefix in findings-queue.test.ts
 * (ndr-v-one-prefix-one-class).
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  foldLineage,
  foldDigest,
  canonicalJson,
  digestOf,
  intakeLedgerFoldIntact,
  LineageInputError,
  TERMINAL_KINDS,
  isTerminalKind,
  effectiveLiveTip,
  resolveNoLiveTip,
  chainMemberDischarge,
  effectException,
  drainProgressing,
  permanentRefusal,
  isFinalizationSatisfiedBy,
  type LineageEntry,
  type TipMember,
} from "../src/findings/fold.js";

/* ── lineage fold: determinism, backward-only, malformed input ─────── */

const chain: LineageEntry[] = [
  { id: "e1" },
  { id: "e2", supersedes: "e1" },
  { id: "e3", correctionOf: ["e1"], supersedes: "e2" },
];

test("fold determinism: same log, same order, bit-identical digest", () => {
  const a = foldDigest(foldLineage(chain));
  const b = foldDigest(foldLineage(chain.map((e) => ({ ...e }))));
  assert.equal(a, b);
});

test("fold is backward-only: mutating entries after the call changes no returned fact", () => {
  const entries: LineageEntry[] = [{ id: "x1" }, { id: "x2", supersedes: "x1" }];
  const fold = foldLineage(entries);
  const before = foldDigest(fold);
  // Adversarial amend: flip the edge, append to the array, mutate ids.
  (entries[1] as { supersedes: string | null }).supersedes = null;
  (entries[0] as { id: string }).id = "mutated";
  entries.push({ id: "x3" });
  assert.equal(foldDigest(fold), before, "a prior fold must be immune to entry mutation");
  assert.equal(fold.nodes.length, 2);
});

test("malformed input throws LineageInputError: fan-in, cycles, unknown targets, truncated reads", () => {
  assert.throws(
    () => foldLineage([{ id: "a" }, { id: "b", supersedes: "a" }, { id: "c", supersedes: "a" }]),
    LineageInputError,
  ); // supersedes fan-in is a producer bug
  assert.throws(
    () => foldLineage([{ id: "a", supersedes: "b" }, { id: "b", supersedes: "a" }]),
    LineageInputError,
  ); // supersedes cycle
  assert.throws(() => foldLineage([{ id: "a", supersedes: "ghost" }]), LineageInputError);
  assert.throws(() => foldLineage([{ id: "a" }, { id: "a" }]), LineageInputError);
  assert.throws(() => foldLineage(chain, { expectedNodes: 4 }), LineageInputError);
});

test("NDR-l terminal taxonomy: precedence superseded > corrected > open", () => {
  const fold = foldLineage(chain);
  const byId = new Map(fold.nodes.map((n) => [n.id, n]));
  assert.equal(byId.get("e1")!.terminal, "superseded"); // superseded wins over corrected
  assert.equal(byId.get("e2")!.terminal, "superseded");
  assert.equal(byId.get("e3")!.terminal, "open");
  assert.deepEqual(fold.heads, ["e3"]);
  assert.equal(isTerminalKind("superseded"), true);
  assert.equal(isTerminalKind("corrected"), true);
  assert.equal(isTerminalKind("open"), false);
  assert.equal(TERMINAL_KINDS.length, 3);
  const correctedOnly = foldLineage([{ id: "p" }, { id: "q", correctionOf: ["p"] }]);
  assert.equal(new Map(correctedOnly.nodes.map((n) => [n.id, n])).get("p")!.terminal, "corrected");
});

test("NDR-f: intake ledger refolds intact; a rewritten ledger never verifies", () => {
  const fold = foldLineage(chain);
  assert.equal(intakeLedgerFoldIntact(chain, fold), true);
  const tampered: LineageEntry[] = [{ id: "e1" }, { id: "e2" }, { id: "e3", correctionOf: ["e1"], supersedes: "e2" }];
  assert.equal(intakeLedgerFoldIntact(tampered, fold), false, "a rewritable history is an integrity incident");
});

test("canonicalJson: key order is not information; arrays and non-scalars are", () => {
  assert.equal(digestOf({ a: 1, b: [1, 2], c: "x" }), digestOf({ c: "x", b: [1, 2], a: 1 }));
  assert.notEqual(digestOf([1, 2]), digestOf([2, 1]));
  assert.throws(() => digestOf(Number.NaN), TypeError);
});

/* ── NDR-n: effective live tip + no-live-tip vectors (a)(b)(c)(d) ──── */

test("NDR-n vectors (a)/(b): duplicate resolution follows the live tip; digests check against the TIP", () => {
  // (a) A refuted, B = correctionOf:A OPEN, D duplicate-naming-A:
  // D's outcome = B's row (open) — discharge REFUSED. The live tip
  // (B) is what duplicates resolve to.
  const linA: TipMember[] = [
    { id: "A", closure: "rejected-refuted", refutationValid: true, reproDigest: "dA" },
    { id: "B", closure: "open", reproDigest: "dB" },
  ];
  const res = effectiveLiveTip(linA);
  assert.equal(res.effectiveTip, "B");
  assert.equal(res.fullyRefuted, false);
  // Fully-refuted branch only runs with no live member; (a) keeps a
  // live member, so the no-live-tip path must not be taken:
  assert.notEqual(resolveNoLiveTip(linA, { dupeReproDigest: "dA", machineChecked: true }), "discharged");

  // (b) same chain, B later validly refuted (T = B): D discharges
  // ONLY if D.reproDigest == B.reproDigest; digest-equal-to-A-only
  // ⇒ UNCLEAN.
  const linB: TipMember[] = [
    { id: "A", closure: "rejected-refuted", refutationValid: true, reproDigest: "dA" },
    { id: "B", closure: "rejected-refuted", refutationValid: true, reproDigest: "dB" },
  ];
  assert.equal(resolveNoLiveTip(linB, { dupeReproDigest: "dB", machineChecked: true }), "discharged");
  assert.equal(resolveNoLiveTip(linB, { dupeReproDigest: "dA", machineChecked: true }), "unclean-stale-digest");
});

test("NDR-n vector (d): refuted tip + owner-authorized (kind:none) link ⇒ UNCLEAN; invalid tip fails closed independently of link authority", () => {
  const lin: TipMember[] = [
    { id: "A", closure: "rejected-refuted", refutationValid: true, reproDigest: "dA" },
    { id: "B", closure: "rejected-refuted", refutationValid: true, reproDigest: "dB" },
  ];
  // D's link-side repro is kind:"none" — no digest, owner-authorized
  // link ⇒ UNCLEAN (never discharged across a non-machine-checked
  // link).
  assert.equal(resolveNoLiveTip(lin, { dupeReproDigest: null, machineChecked: false }), "unclean-owner-link");
  // An INVALID tip refutation fails closed even with a perfect link:
  const invalidTip: TipMember[] = [
    { id: "A", closure: "rejected-refuted", refutationValid: true, reproDigest: "dA" },
    { id: "B", closure: "rejected-refuted", refutationValid: false, reproDigest: "dB" },
  ];
  assert.equal(resolveNoLiveTip(invalidTip, { dupeReproDigest: "dB", machineChecked: true }), "unclean-invalid-tip");
});

test("NDR-n effective live tip: a terminalized live tip delegates to its survivor (R5-C17-1)", () => {
  // A refuted; B = correctionOf:A is the live tip but closed
  // rejected-duplicate onto C ⇒ B holds no row; the EFFECTIVE tip is
  // C's survivor resolution.
  const lin: TipMember[] = [
    { id: "A", closure: "rejected-refuted", refutationValid: true },
    { id: "B", closure: "rejected-duplicate", survivor: "C" },
    { id: "C", closure: "open" },
  ];
  const res = effectiveLiveTip(lin);
  assert.equal(res.liveTip, "B", "the raw live tip is still B by definition");
  assert.equal(res.effectiveTip, "C", "consumers bind the EFFECTIVE tip, never the raw one");
  assert.equal(res.cycleNeedsOwner, false);
});

test("NDR-n cyclic prefix (A→B→A): admitted, routed to needs-owner — not assumed away (R5-C18-4)", () => {
  const lin: TipMember[] = [
    { id: "A", closure: "rejected-duplicate", survivor: "B" },
    { id: "B", closure: "superseded", survivor: "A" },
  ];
  const res = effectiveLiveTip(lin);
  assert.equal(res.cycleNeedsOwner, true);
  assert.equal(res.effectiveTip, null, "NO effective tip is returned; the caller applies NO survivor row");
});

/* ── NDR-b: chain-member discharge (mapping row b cases) ───────────── */

test("ndr-b-discharge: minor member + machine-checked effective link discharges via the exception", () => {
  assert.equal(
    chainMemberDischarge({
      exceptionClosed: true,
      memberSeverity: "minor",
      effectiveLinkMachineChecked: true,
      digestsEqual: true,
      memberAlreadyClosed: false,
    }),
    "discharged",
  );
});

test("ndr-b-discharge-machine-check: a link that is not reproDigest-equal ⇒ UNCLEAN", () => {
  const base = {
    exceptionClosed: true,
    memberSeverity: "minor",
    effectiveLinkMachineChecked: true,
    memberAlreadyClosed: false,
  } as const;
  assert.equal(chainMemberDischarge({ ...base, digestsEqual: false }), "unclean-own-disposition");
  assert.equal(
    chainMemberDischarge({ ...base, digestsEqual: true, effectiveLinkMachineChecked: false }),
    "unclean-own-disposition",
  );
});

test("ndr-b-discharge-nonminor: a non-minor member never discharges via the exception", () => {
  for (const sev of ["major", "blocker"]) {
    assert.equal(
      chainMemberDischarge({
        exceptionClosed: true,
        memberSeverity: sev,
        effectiveLinkMachineChecked: true,
        digestsEqual: true,
        memberAlreadyClosed: false,
      }),
      "unclean-own-disposition",
    );
  }
});

test("NDR-p edge (1): an already-closed member awaits the reopening cure (forward-only)", () => {
  const base = {
    exceptionClosed: true,
    memberSeverity: "minor",
    effectiveLinkMachineChecked: true,
    digestsEqual: true,
  } as const;
  assert.equal(
    chainMemberDischarge({ ...base, memberAlreadyClosed: true }),
    "unclean-awaiting-ndr-p-edge-1",
  );
  assert.equal(
    chainMemberDischarge({ ...base, memberAlreadyClosed: true, ndrPEdgeOneLanded: true }),
    "discharged",
  );
});

/* ── NDR-m / NDR-v: finalization predicates ─────────────────────────── */

test("NDR-v effectException: the two named classes only, digest equality REQUIRED for derived settlement", () => {
  assert.equal(effectException({ effectKind: "k", class: "permanently-refused" }), true);
  assert.equal(
    effectException({ effectKind: "k", class: "derived-settlement", effectDigest: "d", expectedEffectDigest: "d" }),
    true,
  );
  assert.equal(
    effectException({ effectKind: "k", class: "derived-settlement", effectDigest: "d", expectedEffectDigest: "e" }),
    false,
    "a derived act with a digest MISMATCH is NOT exempt",
  );
  assert.equal(effectException({ effectKind: "k", class: "settlement" }), false);
  assert.equal(effectException({ effectKind: "k", class: "other" }), false);
});

test("NDR-m: drain-progressing is never a permanent refusal; settlement digest gates satisfaction", () => {
  const drainObligation = { key: "q1", kind: "drain" as const, description: "d", refusal: null };
  assert.equal(drainProgressing(drainObligation), true);
  assert.equal(permanentRefusal(drainObligation), false);
  const refused = { ...drainObligation, refusal: "permanent" as const };
  assert.equal(drainProgressing(refused), false, "a permanent refusal never counts as drain-progressing");
  assert.equal(permanentRefusal(refused), true);
  const settle = { key: "s1", kind: "settlement" as const, description: "s", refusal: null, settlementValueDigest: "abc" };
  assert.equal(isFinalizationSatisfiedBy(settle, "abc"), true);
  assert.equal(isFinalizationSatisfiedBy(settle, "abd"), false);
  assert.equal(isFinalizationSatisfiedBy(drainObligation, "abc"), false, "drain obligations are never digest-satisfied");
});

test("audit F3: a dangling survivor edge fails closed — a terminalized member is never its own effective tip", () => {
  // survivor names an id NOT in the supplied set: v1 broke and
  // blessed the terminalized member as effective tip; NDR-n says a
  // member terminalized by duplicate/superseded NEVER is.
  const dangling: TipMember[] = [
    { id: "A", closure: "rejected-refuted", refutationValid: true },
    { id: "B", closure: "rejected-duplicate", survivor: "C" },
  ];
  const res = effectiveLiveTip(dangling);
  assert.equal(res.danglingSurvivor, true);
  assert.equal(res.effectiveTip, null, "NO effective tip — the consumer takes the needs-owner path");
  assert.equal(res.cycleNeedsOwner, false, "dangling is its own route, distinct from the cycle case");
  // A survivor-carrying closure with survivor null/absent is dangling the same way:
  const noEdge: TipMember[] = [{ id: "B", closure: "superseded" }];
  const res2 = effectiveLiveTip(noEdge);
  assert.equal(res2.danglingSurvivor, true);
  assert.equal(res2.effectiveTip, null);
  // Well-formed walks are unaffected (danglingSurvivor: false):
  const ok: TipMember[] = [
    { id: "B", closure: "rejected-duplicate", survivor: "C" },
    { id: "C", closure: "open" },
  ];
  assert.equal(effectiveLiveTip(ok).danglingSurvivor, false);
});

test("C3-F5: a survivor OUTSIDE the extracted lineage resolves through the caller's wider fold view", () => {
  // NDR-n's own example: A refuted, B = correctionOf:A closed
  // rejected-duplicate onto C — C is NOT a member of that correction
  // lineage. With the caller's resolveExternal supplying C's row,
  // the walk CONTINUES onto it (legal delegation, not dangling).
  const lin: TipMember[] = [
    { id: "A", closure: "rejected-refuted", refutationValid: true },
    { id: "B", closure: "rejected-duplicate", survivor: "C" },
  ];
  const wider: TipMember[] = [{ id: "C", closure: "open", reproDigest: "dC" }];
  const res = effectiveLiveTip(lin, (sid) => wider.find((m) => m.id === sid) ?? null);
  assert.equal(res.danglingSurvivor, false, "resolved externally: not dangling");
  assert.equal(res.effectiveTip, "C", "consumers bind the EFFECTIVE tip through the external row");
  // External chain continues the walk (C itself duplicate onto D):
  const wider2: TipMember[] = [
    { id: "C", closure: "superseded", survivor: "D" },
    { id: "D", closure: "open" },
  ];
  const res2 = effectiveLiveTip(lin, (sid) => wider2.find((m) => m.id === sid) ?? null);
  assert.equal(res2.effectiveTip, "D", "transitive, visit-once, across the lineage boundary");
  // Visit-once still holds externally: C -> B repeats the start.
  const cycleBack: TipMember[] = [{ id: "C", closure: "rejected-duplicate", survivor: "B" }];
  const res3 = effectiveLiveTip(lin, (sid) => cycleBack.find((m) => m.id === sid) ?? null);
  assert.equal(res3.cycleNeedsOwner, true, "a repeat visit through the external view is the step-4 cycle case");
  assert.equal(res3.effectiveTip, null);
  // NO resolver: F3 fail-closed route stands (unresolvable target).
  const res4 = effectiveLiveTip(lin);
  assert.equal(res4.danglingSurvivor, true);
  assert.equal(res4.effectiveTip, null);
});

test("C4-F1: the walk continues THROUGH a refuted external survivor's correction lineage", () => {
  // A refuted, B = dup→C where C lives outside the lineage and is
  // itself `rejected-refuted` with correction child D (open). NDR-n:
  // a refuted member carries NO row outcome — the walk may not stop
  // on C (the v2 stop-on-refuted returned the refuted row as the
  // effective tip).
  const lin: TipMember[] = [
    { id: "A", closure: "rejected-refuted", refutationValid: true },
    { id: "B", closure: "rejected-duplicate", survivor: "C" },
  ];
  const wider: TipMember[] = [
    { id: "C", closure: "rejected-refuted", refutationValid: true },
    { id: "D", closure: "open", reproDigest: "dD" },
  ];
  const res = effectiveLiveTip(
    lin,
    (sid) => wider.find((m) => m.id === sid) ?? null,
    // C's correction child is D (the record with correctionOf:C):
    (rid) => (rid === "C" ? wider.find((m) => m.id === "D") ?? null : null),
  );
  assert.equal(res.refutedSurvivor, false, "the walk CONTINUED past C — no landed refuted survivor");
  assert.equal(res.effectiveTip, "D", "the effective tip is D, never the refuted row C");
  // NO correction resolver: fail CLOSED — refutedSurvivor, no tip.
  const res2 = effectiveLiveTip(lin, (sid) => wider.find((m) => m.id === sid) ?? null);
  assert.equal(res2.refutedSurvivor, true, "landed on the refuted survivor with no correction view: fail closed");
  assert.equal(res2.refutedSurvivorId, "C", "the landed member id");
  // C5-F2: with NO resolver the lineage was never PROBED — C is NOT
  // established tip-most, and the resolveNoLiveTip branch (which
  // would discharge against C here) is INADMISSIBLE:
  assert.equal(res2.correctionViewMissing, true, "unprobed correction lineage — distinct from a proved-fully-refuted one");
  assert.equal(res2.effectiveTip, null, "NEVER the refuted row");
  // Resolver returning null for the refuted id: same fail-closed,
  // but now PROVED there is no corrector — the no-live-tip branch
  // against C is admissible (correctionViewMissing stays false):
  const res3 = effectiveLiveTip(lin, (sid) => wider.find((m) => m.id === sid) ?? null, () => null);
  assert.equal(res3.refutedSurvivor, true);
  assert.equal(res3.correctionViewMissing, false, "resolver present and proved: C IS tip-most");
  assert.equal(res3.effectiveTip, null);
  // Correction chain continues visit-once: C corrects to E, E dup→B
  // repeats the start — the step-4 cycle case, not an infinite walk.
  const cycleWider: TipMember[] = [{ id: "E", closure: "rejected-duplicate", survivor: "B" }];
  const res4 = effectiveLiveTip(
    lin,
    (sid) => wider.find((m) => m.id === sid) ?? null,
    (rid) => (rid === "C" ? cycleWider.find((m) => m.id === "E") ?? null : null),
  );
  assert.equal(res4.cycleNeedsOwner, true, "a repeat visit through the correction lineage is the cycle case");
  assert.equal(res4.effectiveTip, null);
  // In-lineage refuted start is UNCHANGED: members are chain order,
  // the first non-refuted member still starts the walk.
  const inLin: TipMember[] = [
    { id: "A", closure: "rejected-refuted", refutationValid: true },
    { id: "B", closure: "open" },
  ];
  const res5 = effectiveLiveTip(inLin);
  assert.equal(res5.effectiveTip, "B");
  assert.equal(res5.refutedSurvivor, false);
});

test("cycle-3 QF F1: a refuted survivor's corrector INSIDE the supplied set resolves without the external resolver", () => {
  // The chain-order extraction legitimately holds the whole walk:
  // B dup→C, C refuted, D corrects C. Without the reverse `corrects`
  // edge the walk fell closed (refutedSurvivor) even though D is
  // sitting in the same members array.
  const lin: TipMember[] = [
    { id: "B", closure: "rejected-duplicate", survivor: "C" },
    { id: "C", closure: "rejected-refuted", refutationValid: true },
    { id: "D", closure: "open", corrects: "C", reproDigest: "dD" },
  ];
  const res = effectiveLiveTip(lin);
  assert.equal(res.refutedSurvivor, false, "D resolved IN-LINEAGE — no fail-closed landing");
  assert.equal(res.effectiveTip, "D");
  // In-lineage wins over the external view (consistency of the
  // supplied extraction), and a self-correcting member cycles:
  const selfCorr: TipMember[] = [
    { id: "B", closure: "rejected-duplicate", survivor: "C" },
    { id: "C", closure: "rejected-refuted", refutationValid: true, corrects: "C" },
  ];
  const res2 = effectiveLiveTip(selfCorr);
  assert.equal(res2.effectiveTip, null, "a self-correction is a repeat visit — the cycle case, fail closed");
  assert.equal(res2.cycleNeedsOwner, true);
});

test("C6-F2: resolveNoLiveTip refuses a lineage with a live member anywhere", () => {
  // The branch's name is its precondition: NO live tip exists. A
  // supplied lineage holding an open member CONTRADICTS that — the
  // open member is a live tip refusing discharge, so the call
  // returns unclean-invalid-tip rather than "discharged".
  const T = { id: "T", closure: "rejected-refuted" as const, refutationValid: true, reproDigest: "x" };
  const withLive: TipMember[] = [
    { id: "A", closure: "open" }, // live tip hiding under a refuted last member
    T,
  ];
  assert.equal(
    resolveNoLiveTip(withLive, { dupeReproDigest: "x", machineChecked: true }),
    "unclean-invalid-tip",
    "a live member ANYWHERE invalidates the no-live-tip branch",
  );
  // C7-F1: a PROVEN fully-refuted lineage means EVERY member closed
  // by rejected-refuted — a rejected-duplicate member delegates its
  // row outcome to its survivor and makes the branch inapplicable
  // (a duplicate must never discharge through the refuted row):
  const withDupe: TipMember[] = [
    { id: "A", closure: "rejected-duplicate", survivor: "T" },
    T,
  ];
  assert.equal(
    resolveNoLiveTip(withDupe, { dupeReproDigest: "x", machineChecked: true }),
    "unclean-invalid-tip",
    "C7-F1: a duplicate-closed member bars the no-live-tip branch",
  );
  // A fully rejected-refuted lineage still discharges:
  const allRefuted: TipMember[] = [
    { id: "A", closure: "rejected-refuted", refutationValid: true, reproDigest: "a" },
    T,
  ];
  assert.equal(
    resolveNoLiveTip(allRefuted, { dupeReproDigest: "x", machineChecked: true }),
    "discharged",
  );
});

test("C6-F3: multiple correctors of one refuted member fail CLOSED as ambiguous", () => {
  // NDR-n: at most one live correction per target. The silent
  // first-wins made an ARBITRARY row the effective tip (swapping the
  // array swapped the answer). Fail closed: needs-owner.
  const lin: TipMember[] = [
    { id: "B", closure: "rejected-duplicate", survivor: "C" },
    { id: "C", closure: "rejected-refuted", refutationValid: true },
    { id: "D", closure: "open", corrects: "C" },
    { id: "E", closure: "accepted-fix", corrects: "C" },
  ];
  const res = effectiveLiveTip(lin);
  assert.equal(res.effectiveTip, null, "no arbitrary tip");
  assert.equal(res.ambiguousCorrector, true, "the ambiguity is flagged, not resolved");
  assert.equal(res.refutedSurvivor, true, "named via the refuted-survivor route");
  assert.equal(res.refutedSurvivorId, "C", "needs-owner names C");
  assert.equal(res.correctionViewMissing, false, "the lineage WAS probed — it is the ambiguity that fails");
  // A SINGLE corrector still resolves (the QF-F1 route unchanged):
  const single = effectiveLiveTip(lin.filter((m) => m.id !== "E"));
  assert.equal(single.effectiveTip, "D", "exactly one corrector — deterministic tip");
  assert.equal(single.ambiguousCorrector, false);
});
