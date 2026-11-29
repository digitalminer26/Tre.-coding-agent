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
  finalizationVerdict,
  type LineageEntry,
  type TipMember,
  type FinalizationObligation,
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
  // C8-F1 note: with TWO LIVE correctors (D open, E accepted-fix) the
  // ENTRY-level ambiguousLiveTip check reports the root cause before
  // the walk (the in-walk C6-F3 route needs the ambiguity to sit
  // BEHIND the single live tip). Both routes fail closed with NO
  // effective tip; the entry flag is the stricter, earlier gate.
  const lin: TipMember[] = [
    { id: "B", closure: "rejected-duplicate", survivor: "C" },
    { id: "C", closure: "rejected-refuted", refutationValid: true },
    { id: "D", closure: "open", corrects: "C" },
    { id: "E", closure: "accepted-fix", corrects: "C" },
  ];
  const res = effectiveLiveTip(lin);
  assert.equal(res.effectiveTip, null, "no arbitrary tip");
  assert.equal(res.ambiguousLiveTip, true, "two live members — entry-level root cause (C8-F1)");
  // A SINGLE corrector still resolves (the QF-F1 route unchanged):
  const single = effectiveLiveTip(lin.filter((m) => m.id !== "E"));
  assert.equal(single.effectiveTip, "D", "exactly one corrector — deterministic tip");
  assert.equal(single.ambiguousCorrector, false);
  // The in-walk C6-F3 route, isolated: the ambiguity sits BEHIND the
  // single live tip — the duplicate chain lands on refuted C whose
  // correctors are both NON-live (terminalized) delegates.
  const behindTip: TipMember[] = [
    { id: "B", closure: "rejected-duplicate", survivor: "C" },
    { id: "C", closure: "rejected-refuted", refutationValid: true },
    { id: "D", closure: "rejected-duplicate", survivor: "F", corrects: "C" },
    { id: "E", closure: "superseded", survivor: "G", corrects: "C" },
  ];
  const res2 = effectiveLiveTip(behindTip);
  assert.equal(res2.effectiveTip, null, "no arbitrary tip behind the live chain");
  assert.equal(res2.ambiguousCorrector, true, "the in-walk ambiguity is flagged, not resolved");
  assert.equal(res2.refutedSurvivor, true, "named via the refuted-survivor route");
  assert.equal(res2.refutedSurvivorId, "C", "needs-owner names C");
  assert.equal(res2.correctionViewMissing, false, "the lineage WAS probed — it is the ambiguity that fails");
});

/* ── C8 (fold audit cycle 6): ambiguous live tip, unknown closure,
 *    terminal-refusal and digest-bound settlement in the verdict ──── */

test("C8-F1: two live-closure members — no unique live tip, fail CLOSED at entry", () => {
  // NDR-n: THE live tip is unique. Two open rows make the FIRST
  // member silently authoritative in the v1 find() — same
  // arbitrary-pick class as C6-F3. Fail closed before any walk.
  const lin: TipMember[] = [
    { id: "A", closure: "open" },
    { id: "B", closure: "accepted-fix" },
  ];
  const res = effectiveLiveTip(lin);
  assert.equal(res.effectiveTip, null, "no arbitrary live tip");
  assert.equal(res.ambiguousLiveTip, true, "root cause flagged, not resolved");
  assert.equal(res.refutedSurvivor, false, "not the refuted route");
  // Order must not matter (arbitrariness fully removed):
  const swapped = effectiveLiveTip([...lin].reverse());
  assert.deepEqual(
    { ...swapped, liveTip: null },
    { ...res, liveTip: null },
    "swapping member order changes nothing but the reported liveTip",
  );
  // One live member is still the tip (unchanged behavior):
  const one = effectiveLiveTip([{ id: "A", closure: "open" }, { id: "R", closure: "rejected-refuted", refutationValid: true }]);
  assert.equal(one.effectiveTip, "A");
  assert.equal(one.ambiguousLiveTip, false);
});

test("C8-F5: an unrecognized closure label fails CLOSED — never blessed as the tip", () => {
  // MemberClosure is a compile-time union over PLAIN mutable objects:
  // at runtime any string arrives. The v1 find(closure !==
  // "rejected-refuted") + else-branch returned an unknown label as
  // the EFFECTIVE tip (fail-open on an unknown terminal state).
  const bogus = { id: "W", closure: "wontfix" } as unknown as TipMember;
  const res = effectiveLiveTip([{ id: "A", closure: "open" }, bogus]);
  assert.equal(res.effectiveTip, null, "an unknown closure never tips");
  assert.equal(res.unknownClosure, true);
  assert.equal(res.unknownClosureId, "W", "needs-owner names the member");
  // No branch is admissible under the flag — even the duplicate
  // chain that would otherwise resolve cleanly:
  const res2 = effectiveLiveTip([{ id: "B", closure: "rejected-duplicate", survivor: "W" }, bogus]);
  assert.equal(res2.effectiveTip, null);
  assert.equal(res2.unknownClosure, true);
  assert.equal(res2.danglingSurvivor, false, "the root cause is the closure, not the edge");
});

test("C8-F2: a permanently-refused obligation fulfills itself — never holds the channel open", () => {
  // Class B terminal: the refusal IS the fulfillment (same reading
  // decideFinalization applies via refusedIds).
  const refused = {
    key: "effect:mail",
    kind: "drain" as const,
    description: "send",
    refusal: "permanent" as const,
  };
  const v = finalizationVerdict([], [refused], {});
  assert.equal(v.open, false, "a permanent refusal settles the obligation");
  // A live (non-refused) obligation still holds the channel open:
  const live = { ...refused, refusal: null };
  assert.equal(finalizationVerdict([], [live], {}).open, true);
});

test("C8-F3: a digest-bound settlement obligation rejects a mismatched candidate", () => {
  // Key presence alone must NOT satisfy an obligation that DECLARES
  // the digest it waits for (isFinalizationSatisfiedBy is the binding
  // — the verdict may not be a weaker second source of truth).
  const o = {
    key: "settle:cure",
    kind: "settlement" as const,
    description: "residual cure",
    refusal: null,
    settlementValueDigest: "d1",
  };
  const mismatch = finalizationVerdict([], [o], {
    settledIds: ["settle:cure"],
    settlementDigests: new Map([["settle:cure", "WRONG"]]),
  });
  assert.equal(mismatch.open, true, "a digest-mismatched candidate never satisfies");
  assert.ok(mismatch.unsettled.includes("obligation:settle:cure:digest"));
  const match = finalizationVerdict([], [o], {
    settledIds: ["settle:cure"],
    settlementDigests: new Map([["settle:cure", "d1"]]),
  });
  assert.equal(match.open, false, "the declared digest satisfies");
  // No declared digest: key presence alone still settles (unchanged).
  const openO = { ...o, settlementValueDigest: null };
  assert.equal(
    finalizationVerdict([], [openO], { settledIds: ["settle:cure"] }).open,
    false,
  );
});

test("C8-F4: unsettled deferred channel records are identified by id, not kind", () => {
  const recs = [
    { id: "rec-1", kind: "queued", deferredClass: "other" as const },
    { id: "rec-2", kind: "queued", deferredClass: "permanently-refused" as const },
    { id: "rec-3", kind: "delayed", deferredClass: "other" as const },
  ];
  const v = finalizationVerdict([], [], { channelRecords: recs });
  assert.equal(v.open, true);
  assert.ok(v.unsettled.includes("record:rec-1"), "the offending record is named");
  assert.ok(v.unsettled.includes("record:rec-3"), "each offender named separately");
  assert.ok(!v.unsettled.includes("record:rec-2"), "the exempt record is not flagged");
  assert.ok(!v.unsettled.includes("record:queued"), "kind-keyed collision entries are gone");
});

test("C9-F1: a SUCCESSFUL walk must carry every member's row outcome — unconfirmed delegation fails closed", () => {
  // A(open) is the tip; G's delegation was never part of the walk.
  // Unresolvable externally: the walk did NOT confirm G's row
  // outcome — G is bypassed, and the extraction holds more than the
  // walk resolved (a second, unadjudicated chain).
  const A: TipMember = { id: "A", closure: "open", reproDigest: "dA" };
  const G: TipMember = { id: "G", closure: "superseded", survivor: "H" };
  const res = effectiveLiveTip([A, G]);
  assert.equal(res.effectiveTip, null, "G's delegation unconfirmed: fail CLOSED");
  assert.equal(res.bypassedMember, true);
  assert.equal(res.bypassedMemberId, "G");
  // Externally resolved to a SEPARATE open row: a second chain with
  // its own authoritative row — bypassed, never silently blessed.
  const separate: TipMember[] = [{ id: "H", closure: "accepted-fix" }];
  const res4 = effectiveLiveTip([A, G], (sid) => separate.find((m) => m.id === sid) ?? null);
  assert.equal(res4.bypassedMember, true, "separate authoritative row: bypassed");
  assert.equal(res4.effectiveTip, null);
  // Proven consistent: H dup→A — G's chain ENDS at the tip, so
  // every member's row outcome is the tip's. The extraction passes.
  const endAtTip: TipMember[] = [{ id: "H", closure: "rejected-duplicate", survivor: "A" }];
  const res3 = effectiveLiveTip([A, G], (sid) => endAtTip.find((m) => m.id === sid) ?? null);
  assert.equal(res3.bypassedMember, false, "proven consistent: not bypassed");
  assert.equal(res3.effectiveTip, "A");
  // A refuted member carries no row outcome (skipped), and a member
  // ON the walk is trivially covered: normal resolutions pass.
  const normal: TipMember[] = [
    { id: "D", closure: "rejected-duplicate", survivor: "A" },
    { id: "A", closure: "open" },
    { id: "R", closure: "rejected-refuted", refutationValid: true },
  ];
  const res5 = effectiveLiveTip(normal);
  assert.equal(res5.effectiveTip, "A");
  assert.equal(res5.bypassedMember, false, "walk covered D, refuted R carries no row");
});

test("Terra C6-F1: an obligation with an unrecognized kind fails CLOSED — never silently skipped", () => {
  // FinalizationObligation.kind is a compile-time union over PLAIN
  // mutable objects: at runtime any string may arrive (producer bug
  // or a future label). The v1 drain/settlement branches matched
  // only known kinds — an unknown kind fell through BOTH and
  // vanished from the verdict (a malformed obligation never held the
  // channel open).
  const bogus = { key: "ob-x", kind: "wontfix", description: "d", refusal: null } as unknown as FinalizationObligation;
  const v = finalizationVerdict([], [bogus], {});
  assert.equal(v.open, true, "an unknown obligation kind is unsettled work");
  assert.ok(v.unsettled.includes("obligation:ob-x:unknown-kind"), "named for disposition");
  // Flash-audit finding #3: the KNOWN-kind guard runs BEFORE the
  // permanent-refusal continue. A permanent refusal of an
  // UNRECOGNIZED kind claims a terminal class-B state for a kind
  // whose fulfillment semantics are undefined — v1 let it vanish
  // fail-open. The kind violation dominates: still unsettled.
  const refusedBogus = { ...bogus, refusal: "permanent" as const };
  const vRefusedBogus = finalizationVerdict([], [refusedBogus], {});
  assert.equal(vRefusedBogus.open, true, "a refused UNKNOWN kind never settles the channel");
  assert.ok(
    vRefusedBogus.unsettled.includes("obligation:ob-x:unknown-kind"),
    "named for disposition despite the refusal",
  );
  // Counter-pin: a KNOWN kind with a permanent refusal is terminal
  // fulfillment (the C8-F2 reading stays intact).
  const refusedDrain = { key: "ob-y", kind: "drain" as const, description: "d", refusal: "permanent" as const };
  assert.equal(finalizationVerdict([], [refusedDrain], {}).open, false, "refused known kind: fulfilled");
});

test("Terra C6-F2: duplicate act ids never collapse last-write-wins in the verdict", () => {
  // `decisions` is keyed by act.id — two acts with the same id fold
  // to one entry. With the fulfilled copy LAST, the unfulfilled act
  // vanished: the channel falsely settled. foldLineage throws on
  // duplicate ids; the verdict is a second entry point and must fail
  // CLOSED the same way.
  const ob = { key: "k", kind: "drain" as const, description: "d", refusal: null };
  const fulfilledAct = { id: "A", effectKind: "mail", obligation: ob, effectDigest: null };
  const owedAct = { id: "A", effectKind: "ship", obligation: ob, effectDigest: null };
  const v = finalizationVerdict([fulfilledAct, owedAct], [], { performedIds: ["A"] });
  assert.equal(v.open, true, "a duplicated id is unsettled regardless of which copy fulfills");
  assert.ok(v.unsettled.includes("act:A:duplicate-id"));
  // No duplicates: the verdict is unchanged.
  const v2 = finalizationVerdict([fulfilledAct], [], { performedIds: ["A"] });
  assert.equal(v2.open, false);
});

test("C7-F1: the bypass check continues THROUGH a refuted row — same C4-F1 rule as the walk", () => {
  // Legal extraction: A is the tip; G dup->X where X (external) is
  // itself rejected-refuted and corrected BY A (A.corrects:X). The
  // v1 bypass check broke at refuted rows — X carried no row
  // outcome, so G's chain looked inconclusive and the whole
  // extraction failed closed (bypassedMember:G). With the C4-F1
  // rule the chain runs G -> X -> A = the tip: consistent.
  const A: TipMember = { id: "A", closure: "open", corrects: "X", reproDigest: "dA" };
  const G: TipMember = { id: "G", closure: "superseded", survivor: "X" };
  const refutedX: TipMember[] = [{ id: "X", closure: "rejected-refuted", refutationValid: true }];
  const res = effectiveLiveTip(
    [A, G],
    (sid) => refutedX.find((m) => m.id === sid) ?? null,
    (rid) => (rid === "X" ? A : null),
  );
  assert.equal(res.bypassedMember, false, "G's chain runs through refuted X to the tip");
  assert.equal(res.effectiveTip, "A");
  // Refuted X with NO corrector anywhere stays inconclusive: the
  // chain cannot reach the tip, fail CLOSED as before. (Plain A —
  // no `corrects` edge — so neither the set nor the resolver offers
  // a corrector for X.)
  const plainA: TipMember = { id: "A", closure: "open", reproDigest: "dA" };
  const res2 = effectiveLiveTip([plainA, G], (sid) => refutedX.find((m) => m.id === sid) ?? null, () => null);
  assert.equal(res2.bypassedMember, true, "unrefuted-through: still bypassed");
  assert.equal(res2.bypassedMemberId, "G");
  // Ambiguous correctors for X (the live tip A AND a refuted R both
  // claim to correct X): undecidable — inconclusive (never an
  // arbitrary pick), fail CLOSED. Only A is live, so the ENTRY
  // ambiguity check stays silent and it is the d-loop's own
  // ambiguity clause that fires.
  const R: TipMember = { id: "R", closure: "rejected-refuted", refutationValid: true, corrects: "X" };
  const res3 = effectiveLiveTip([A, R, G], (sid) => refutedX.find((m) => m.id === sid) ?? null);
  assert.equal(res3.bypassedMember, true, "ambiguous correction of X: inconclusive");
  assert.equal(res3.ambiguousLiveTip, false, "single live member — entry check not involved");
  assert.equal(res3.effectiveTip, null);
});

test("C9-F2: the known-closure gate covers rows from the resolvers, not just the entry set", () => {
  // B dup->X with X OUTSIDE the supplied set; the caller's wider
  // view hands back X with a runtime closure label NO branch knows
  // (MemberClosure is a compile-time union over plain objects). The
  // v1 gate inspected only `members` — X entered the walk ungated
  // and its else-branch BLESSED the unknown row as the effective
  // tip (the C8-F5 fail-open through the resolver door).
  const lin: TipMember[] = [
    { id: "A", closure: "rejected-refuted", refutationValid: true },
    { id: "B", closure: "rejected-duplicate", survivor: "X" },
  ];
  const bogusX = { id: "X", closure: "wontfix" } as unknown as TipMember;
  const res = effectiveLiveTip(lin, (sid) => (sid === "X" ? bogusX : null));
  assert.equal(res.effectiveTip, null, "an unknown-label external row never tips");
  assert.equal(res.unknownClosure, true);
  assert.equal(res.unknownClosureId, "X", "needs-owner names the row");
  // Same through the CORRECTION resolver: C refuted, its corrector X
  // external with an unknown label.
  const lin2: TipMember[] = [
    { id: "B", closure: "rejected-duplicate", survivor: "C" },
    { id: "C", closure: "rejected-refuted", refutationValid: true },
  ];
  const res2 = effectiveLiveTip(
    lin2,
    (sid) => (sid === "C" ? lin2.find((m) => m.id === sid) ?? null : null),
    (rid) => (rid === "C" ? bogusX : null),
  );
  assert.equal(res2.effectiveTip, null);
  assert.equal(res2.unknownClosure, true);
  assert.equal(res2.unknownClosureId, "X");
});

test("C9-F3: edge sort is code-point lexicographic, not ICU collation", () => {
  // U+00AD (soft hyphen) is DEFAULT-IGNORABLE under ICU collation:
  // "a\u00adb".localeCompare("ab") === 0. The old comparator let two
  // distinct canonical edges TIE, and V8's stable sort then kept the
  // Set-insertion order — "lexicographic" only by luck of input
  // order, and ICU/CLDR version drift could reorder a
  // persisted-digest-vs-recompute pair into a false corruption
  // report. Code-point order is total: "ab" < "a\u00adb" (0x62 <
  // 0x00AD), so the ab-edge sorts FIRST no matter which corrector is
  // recorded first.
  const soft = "a\u00adb";
  assert.equal(soft.localeCompare("ab"), 0, "precondition: ICU really does tie these");
  const fold = foldLineage([
    { id: "t", supersedes: null },
    { id: soft, correctionOf: ["t"] }, // inserted first
    { id: "ab", correctionOf: ["t"] },
  ]);
  const s = fold.edges.map((e) => canonicalJson(e));
  const sorted = [...s].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
  assert.deepEqual(s, sorted, "edges are code-point sorted");
  assert.equal(fold.edges[0]?.from, "ab", "code-point order beats insertion order on the ICU tie");
});

test("Flash c1 HIGH #4: duplicate member ids fail CLOSED — never a clean tip", () => {
  // The map-collapse counterexample: one label "X" on two rows —
  // one live, one delegating dup→Y (externally open). Before the
  // fix, the array counted one live closure (C8-F1 passed) and the
  // walk ended chains on `d.id === cursor.id`, so the SECOND copy
  // was invisible: a CLEAN tip "X" with the chain X→Y unresolved.
  // Reversed row order returned "Y" instead — the verdict was
  // decided by last-write-wins in `byId`. Both orders now fail
  // CLOSED with `ambiguousLiveTip` (the flag that bars EVERY
  // discharge branch), mirroring foldLineage's duplicate-id throw.
  const forward: TipMember[] = [
    { id: "X", closure: "open" },
    { id: "X", closure: "rejected-duplicate", survivor: "Y" },
  ];
  const external: TipMember[] = [{ id: "Y", closure: "open" }];
  const resolve = (sid: string) => external.find((m) => m.id === sid) ?? null;
  const r1 = effectiveLiveTip(forward, resolve);
  assert.equal(r1.ambiguousLiveTip, true, "forward: duplicates ambiguate");
  assert.equal(r1.effectiveTip, null, "forward: NO clean tip");
  const reversed: TipMember[] = [
    { id: "X", closure: "rejected-duplicate", survivor: "Y" },
    { id: "X", closure: "open" },
  ];
  const r2 = effectiveLiveTip(reversed, resolve);
  assert.equal(r2.ambiguousLiveTip, true, "reversed: same verdict, order-invariant");
  assert.equal(r2.effectiveTip, null, "reversed: NO tip via map winner");
  // Distinct ids are unaffected.
  const ok: TipMember[] = [{ id: "X", closure: "open" }];
  assert.equal(effectiveLiveTip(ok).ambiguousLiveTip, false, "distinct ids unaffected");
});

test("Flash c1r3 F2: a resolver row for a DIFFERENT id is a contract violation — fail CLOSED", () => {
  // Survivor door: B dup→S; the resolver returns an open row with a
  // WRONG id. Pre-fix the walk blessed it (effectiveTip "WRONG",
  // every fail-closed flag false) — the chain's authoritative tip
  // became whatever a producer bug supplied. Post-fix: mismatched
  // identity is treated as dangling.
  const B: TipMember = { id: "B", closure: "rejected-duplicate", survivor: "S" };
  const r1 = effectiveLiveTip([B], () => ({ id: "WRONG", closure: "open" }));
  assert.equal(r1.effectiveTip, null, "a wrong-id external row never becomes the tip");
  assert.equal(r1.danglingSurvivor, true, "identity mismatch is dangling");
  // Corrector door: X refuted; the resolver returns a row claiming
  // to correct a THIRD record ("Z") — mis-wired, fail CLOSED.
  const X: TipMember = { id: "X", closure: "rejected-refuted", refutationValid: true };
  // The walk must REACH the refuted member: B (live) dup→X, X
  // refuted, resolver answers the corrector probe with a row wired
  // to a third record.
  const B2: TipMember = { id: "B2", closure: "rejected-duplicate", survivor: "X" };
  const r2 = effectiveLiveTip([B2, X], undefined, () => ({ id: "D", closure: "open", corrects: "Z" }));
  assert.equal(r2.effectiveTip, null, "a mis-wired corrector never steers the walk");
  assert.equal(r2.refutedSurvivor, true, "the refuted member is named");
  // Controls: correct rows are unaffected.
  const r3 = effectiveLiveTip([B], (sid) => (sid === "S" ? { id: "S", closure: "open" } : null));
  assert.equal(r3.effectiveTip, "S", "identity-matching external row still resolves");
  const r4 = effectiveLiveTip([B2, X], undefined, () => ({ id: "D", closure: "open" }));
  assert.equal(r4.effectiveTip, "D", "a corrector without a declared edge still resolves");
  const r5 = effectiveLiveTip([B2, X], undefined, () => ({ id: "D", closure: "open", corrects: "X" }));
  assert.equal(r5.effectiveTip, "D", "a corrector declaring THIS target still resolves");
});

test("Flash c1r3 F1: a deferred record of an UNRECOGNIZED kind fails CLOSED", () => {
  // The kind gate was an open continue: a `deferredClass` under a
  // lifecycle kind outside the pending/exempt enumeration vanished
  // from the verdict fail-open (the obligation path's C10-F3 class).
  const v = finalizationVerdict([], [], {
    channelRecords: [
      { id: "rec-weird", kind: "bogus-lifecycle", deferredClass: "other" as const },
      { id: "rec-ok", kind: "queued", deferredClass: "permanently-refused" as const },
      { id: "rec-done", kind: "performed", deferredClass: "other" as const },
      { id: "rec-noeffect", kind: "whatever", deferredClass: undefined },
    ],
  });
  assert.equal(v.open, true, "the unknown-kind deferred record holds the channel open");
  assert.ok(v.unsettled.includes("record:rec-weird:unknown-kind"), "the offender is named");
  assert.ok(!v.unsettled.includes("record:rec-ok"), "exempt deferred class stays exempt");
  assert.ok(!v.unsettled.includes("record:rec-done"), "explicit non-pending kind stays exempt");
  assert.ok(!v.unsettled.includes("record:rec-noeffect"), "no deferred effect: nothing owed, any kind");
});

/* ── Terra audit cycle (F1a / F1b / F2 / F5) ─────────────────────────── */

test("Terra-F1a: bypass sweep — an external survivor row with a WRONG id that equals the tip is a contract violation, never a blessed bypass", () => {
  // A open is the live tip; G superseded→X. The external survivor
  // resolver answers X with an OPEN row whose id is A — it equals
  // the tip, so v1's sweep (id-equality against the walk) accepted
  // the row and concluded the chain BYPASSED A while A was
  // legitimately live. The resolver's contract is "return the row
  // FOR the queried survivor id": an identity mismatch is the SAME
  // violation Flash c1r3 F2 pinned at the walk door, and the sweep
  // must not be the looser door.
  const A: TipMember = { id: "A", closure: "open" };
  const G: TipMember = { id: "G", closure: "superseded", survivor: "X" };
  const r = effectiveLiveTip([A, G], (sid) => (sid === "X" ? { id: "A", closure: "open" } : null));
  assert.equal(r.bypassedMember, true, "the chainUnresolved state propagates to the bypass verdict");
  assert.equal(r.bypassedMemberId, "G", "the unresolved superseding member is named");
  assert.equal(r.effectiveTip, null, "fail CLOSED: no tip is blessed over an unresolvable chain");
});

test("Terra-F1b: bypass sweep — an external corrector declaring a WRONG target faults the sweep even when no in-set corrector exists (undefined !== null skipped the gate)", () => {
  // G2 superseded→X; the external survivor X is refuted, and the
  // corrector door answers a row {id A, open, corrects "wrong"} —
  // declaring a target that is NOT X. v1's gate read `corr[0] ===
  // null` where an EMPTY resolver array is `undefined` at [0]: the
  // `!== null` comparison let the identity check be SKIPPED, and
  // the sweep accepted the row. Post-fix the sweep applies the same
  // corrects-identity gate as the walk regardless of emptiness
  // representation.
  const A: TipMember = { id: "A", closure: "open" };
  const G2: TipMember = { id: "G2", closure: "superseded", survivor: "X" };
  const r = effectiveLiveTip(
    [A, G2],
    (sid) => (sid === "X" ? { id: "X", closure: "rejected-refuted", refutationValid: true } : null),
    (tid) => (tid === "X" ? { id: "A", closure: "open", corrects: "wrong" } : null),
  );
  assert.equal(r.bypassedMember, true, "the wrong-target corrector faults the sweep");
  assert.equal(r.bypassedMemberId, "G2", "the superseding member is named");
  assert.equal(r.effectiveTip, null, "fail CLOSED");
  // Control: a corrector declaring the RIGHT target resolves (and
  // chains to the tip — the declared `corrects` edge is the ONLY
  // difference between this row and the faulted one above).
  const ok = effectiveLiveTip(
    [A, G2],
    (sid) => (sid === "X" ? { id: "X", closure: "rejected-refuted", refutationValid: true } : null),
    (tid) => (tid === "X" ? { id: "A", closure: "open", corrects: "X" } : null),
  );
  assert.equal(ok.bypassedMember, false, "a well-wired corrector does not fault the sweep");
  assert.equal(ok.effectiveTip, "A", "the chain resolves through the corrector to the tip");
});

test("Terra-F2: a mismatched correction row marks correctionViewMissing — the refuted-survivor discharge gate never admits on it", () => {
  // B superseded→X, X refuted (valid) with reproDigest "d". The
  // external corrector row claims to correct "wrong". v1 returned
  // `correctionViewMissing: false` for the identity violation, so
  // the caller's discharge gate (refutedSurvivor && !cvm && !amb)
  // ADMITTED and the dupe discharged against a refuted survivor
  // whose correction view contradicts the chain. Post-fix the
  // violation sets correctionViewMissing: true — the gate refuses.
  const Bx: TipMember = { id: "B", closure: "superseded", survivor: "X" };
  const Xd: TipMember = { id: "X", closure: "rejected-refuted", refutationValid: true, reproDigest: "d" };
  const r = effectiveLiveTip([Bx, Xd], undefined, () => ({ id: "D", closure: "open", corrects: "wrong" }));
  assert.equal(r.refutedSurvivor, true, "the refuted survivor is named");
  assert.equal(r.correctionViewMissing, true, "the identity violation IS a missing correction view");
  const gateAdmits = r.refutedSurvivor && !r.correctionViewMissing && !r.ambiguousCorrector;
  assert.equal(gateAdmits, false, "the discharge gate NEVER admits on a contradicting correction row");
});

test("Terra-F5: resolveNoLiveTip refuses a duplicate-id lineage — last-write-wins over contradictory rows is never a discharge", () => {
  // Two rows, same id, DIFFERENT reproDigests: selecting the last
  // as tip-most T is an arbitrary pick off contradictory facts (the
  // foldLineage duplicate-id THROW is the sibling policy — same
  // input class, same refusal). v1 consumed the RAW array and
  // discharged against T2's digest, silently ignoring T1's.
  const T1: TipMember = { id: "T", closure: "rejected-refuted", refutationValid: true, reproDigest: "d" };
  const T2: TipMember = { id: "T", closure: "rejected-refuted", refutationValid: true, reproDigest: "other" };
  assert.throws(
    () => resolveNoLiveTip([T1, T2], { dupeReproDigest: "d", machineChecked: true }),
    LineageInputError,
    "duplicate ids throw, they never pick a winner",
  );
  // Control: a unique-id lineage still discharges.
  const ok = resolveNoLiveTip([T1], { dupeReproDigest: "d", machineChecked: true });
  assert.equal(ok, "discharged", "unique-id control unchanged");
});

test("Terra audit C1r2-F2: bypass sweep — a resolver row WEARING the tip's id but contradicting its facts never proves arrival", () => {
  // [A open, G2 superseded→X]; X externally refuted (valid); the
  // corrector resolver answers X with {id:"A", closure:"superseded",
  // survivor:"Z", corrects:"X"} — an EXTERNAL row claiming the tip's
  // id while contradicting the known tip row (A open). v1's
  // post-test `d.id === cursor.id` ended the loop on the id match
  // and blessed the tip. Arrival is proven by FACTS agreeing with
  // the cursor row, not by wearing its id.
  const A: TipMember = { id: "A", closure: "open" };
  const G2: TipMember = { id: "G2", closure: "superseded", survivor: "X" };
  const r = effectiveLiveTip(
    [A, G2],
    (sid) => (sid === "X" ? { id: "X", closure: "rejected-refuted", refutationValid: true } : null),
    (tid) => (tid === "X" ? { id: "A", closure: "superseded", survivor: "Z", corrects: "X" } : null),
  );
  assert.equal(r.bypassedMember, true, "a contradictory same-id row never proves arrival");
  assert.equal(r.bypassedMemberId, "G2", "the superseding member is named");
  assert.equal(r.effectiveTip, null, "fail CLOSED");
  // Control: an external row WEARING the tip's id that AGREES with
  // the cursor's facts (open, no survivor edge) still resolves.
  const ok = effectiveLiveTip(
    [A, G2],
    (sid) => (sid === "X" ? { id: "X", closure: "rejected-refuted", refutationValid: true } : null),
    (tid) => (tid === "X" ? { id: "A", closure: "open", corrects: "X" } : null),
  );
  assert.equal(ok.bypassedMember, false, "a fact-agreeing same-id row resolves");
  assert.equal(ok.effectiveTip, "A", "the chain resolves through the agreeing corrector to the tip");
});

test("Terra C1T-1: the refuted-survivor return runs the bypass sweep — an unproven sibling member blocks the discharge-admissible flags", () => {
  // [B dup→C, G superseded→Z]; C externally refuted (valid, digest
  // "d") with NO corrector; Z unresolvable. v1 returned admissible
  // refuted-survivor flags WITHOUT examining G — the caller's gate
  // (refutedSurvivor && !cvm && !amb) then admitted
  // resolveNoLiveTip over an extraction with an unresolved
  // delegation. Post-fix the shared sweep runs on this return too.
  const B: TipMember = { id: "B", closure: "rejected-duplicate", survivor: "C" };
  const G: TipMember = { id: "G", closure: "superseded", survivor: "Z" };
  const r = effectiveLiveTip(
    [B, G],
    (sid) => (sid === "C" ? { id: "C", closure: "rejected-refuted", refutationValid: true, reproDigest: "d" } : null),
    (tid) => (tid === "C" ? null : null),
  );
  assert.equal(r.refutedSurvivor, true, "the refuted survivor is still named");
  assert.equal(r.bypassedMember, true, "the unproven sibling G blocks the return");
  assert.equal(r.bypassedMemberId, "G", "G is named as the bypassed member");
  const gateAdmits = r.refutedSurvivor && !r.correctionViewMissing && !r.ambiguousCorrector && !r.bypassedMember;
  assert.equal(gateAdmits, false, "a caller gate honoring bypassedMember NEVER admits the discharge");
  // Control: no G — every member was walked, the discharge stays admissible.
  const ok = effectiveLiveTip(
    [B],
    (sid) => (sid === "C" ? { id: "C", closure: "rejected-refuted", refutationValid: true, reproDigest: "d" } : null),
    () => null,
  );
  assert.equal(ok.refutedSurvivor, true);
  assert.equal(ok.bypassedMember, false, "fully-walked extraction stays admissible");
  assert.equal(resolveNoLiveTip([{ id: "C", closure: "rejected-refuted", refutationValid: true, reproDigest: "d" }], { dupeReproDigest: "d", machineChecked: true }), "discharged", "control discharge unchanged");
});

test("Terra C1T-2: arrival must match a tip-declared corrects edge — the additive exception applies only when the TIP row carries no edge", () => {
  // [A open corrects:"Y", G superseded→X]; X refuted (valid); the
  // corrector resolver answers {id:"A", open, corrects:"X"} — the
  // additive rule justified adding an edge to an edge-less tip, but
  // A DECLARES corrects:"Y": two views of A's single-target edge
  // contradict (Y vs X). v1's arrival check ignored `corrects`
  // unconditionally and blessed tip A.
  const A: TipMember = { id: "A", closure: "open", corrects: "Y" };
  const G: TipMember = { id: "G", closure: "superseded", survivor: "X" };
  const r = effectiveLiveTip(
    [A, G],
    (sid) => (sid === "X" ? { id: "X", closure: "rejected-refuted", refutationValid: true } : null),
    (tid) => (tid === "X" ? { id: "A", closure: "open", corrects: "X" } : null),
  );
  assert.equal(r.bypassedMember, true, "a contradicted tip edge never proves arrival");
  assert.equal(r.bypassedMemberId, "G", "the delegating member is named");
  assert.equal(r.effectiveTip, null, "fail CLOSED");
  // Control: edge-less tip A — the corrector row legitimately ADDS
  // its edge and arrival stands (Terra-F1b's rule preserved).
  const A2: TipMember = { id: "A", closure: "open" };
  const ok = effectiveLiveTip(
    [A2, G],
    (sid) => (sid === "X" ? { id: "X", closure: "rejected-refuted", refutationValid: true } : null),
    (tid) => (tid === "X" ? { id: "A", closure: "open", corrects: "X" } : null),
  );
  assert.equal(ok.bypassedMember, false, "additive corrects onto an edge-less tip still resolves");
  assert.equal(ok.effectiveTip, "A");
});

test("Terra audit C2F1-1: a corrector-door resolver row WEARING an in-set member's id with contradictory facts fails closed (no alias absorption)", () => {
  // [A dup→C, B superseded→W]; C externally refuted (valid); the
  // corrector resolver answers {id:"B", closure:"open"} for C — no
  // `corrects` edge, so the edge gate passes vacuously. v1 walked
  // the ALIAS as the cursor, `visited.add("B")` marked the real B
  // proven, the sweep skipped it, and "B" became the effective tip
  // while W's fate was never established.
  const A: TipMember = { id: "A", closure: "rejected-duplicate", survivor: "C" };
  const B: TipMember = { id: "B", closure: "superseded", survivor: "W" };
  const ext = (sid: string): TipMember | null => (sid === "C" ? { id: "C", closure: "rejected-refuted", refutationValid: true } : null);
  const r = effectiveLiveTip(
    [A, B],
    ext,
    (tid) => (tid === "C" ? { id: "B", closure: "open" } : null),
  );
  assert.equal(r.effectiveTip, null, "alias with contradictory in-set facts never becomes the tip");
  assert.equal(r.correctionViewMissing, true, "contract violation flags the correction view UNPROVEN");
  // Control: alias AGREES with the in-set facts (additive edge) —
  // walking it is consistent, so the walk proceeds to that tip.
  const B2: TipMember = { id: "B", closure: "open" };
  const ok = effectiveLiveTip(
    [A, B2],
    ext,
    (tid) => (tid === "C" ? { id: "B", closure: "open", corrects: "C" } : null),
  );
  assert.equal(ok.effectiveTip, "B", "a fact-agreeing corrector row stands");
  assert.equal(ok.bypassedMember, false);
});

test("Terra audit C2T-1: a corrector alias contradicting the in-set row's REFUTATION EVIDENCE fails closed (factAgrees compares refutationValid + reproDigest)", () => {
  // [A dup→C, B refuted(valid, digest "good")]; C externally refuted;
  // the corrector resolver answers alias {id:"B", refuted,
  // corrects:"C", refutationValid:false, reproDigest:"bad"}.
  // factAgrees compared id/closure/survivor/corrects only — the
  // alias passed, B was marked visited, and the gate admitted the
  // discharge while resolveNoLiveTip([alias]) REFUSED the very row
  // the walk walked (byNamedMember discharged off B's stronger
  // facts).
  const A: TipMember = { id: "A", closure: "rejected-duplicate", survivor: "C" };
  const B: TipMember = { id: "B", closure: "rejected-refuted", refutationValid: true, reproDigest: "good" };
  const alias: TipMember = { id: "B", closure: "rejected-refuted", corrects: "C", refutationValid: false, reproDigest: "bad" };
  const r = effectiveLiveTip(
    [A, B],
    (sid) => (sid === "C" ? ({ id: "C", closure: "rejected-refuted" } as TipMember) : null),
    (tid) => (tid === "C" ? alias : null),
  );
  const gate = r.refutedSurvivor && !r.correctionViewMissing && !r.ambiguousCorrector && !r.bypassedMember;
  assert.equal(gate, false, "evidence-contradicting alias never yields a discharge-admissible gate");
  assert.equal(r.correctionViewMissing, true, "contract violation flags the correction view UNPROVEN");
  // Control: alias agreeing on every fact INCLUDING evidence passes
  // the guard (the walk terminates consistently at B).
  const ok: TipMember = { id: "B", closure: "rejected-refuted", corrects: "C", refutationValid: true, reproDigest: "good" };
  const r2 = effectiveLiveTip(
    [A, B],
    (sid) => (sid === "C" ? { id: "C", closure: "rejected-refuted" } : null),
    (tid) => (tid === "C" ? ok : null),
  );
  assert.equal(r2.correctionViewMissing, false, "fully-agreeing alias stands");
});

test("Terra audit C2T-2: fold edge canonicalization deduplicates by VALUE — a repeated correction target is input noise, not a second edge", () => {
  // Contract: "Edges are canonicalized (deduplicated, lexicographic)
  // so fold equality never depends on input duplicate noise." A
  // Set<LineageEdge> keyed by object IDENTITY — recording B→A twice
  // in one correctionOf array emitted the edge twice and shifted
  // the digest.
  const base = foldLineage([
    { id: "A", closure: "open", correctionOf: [], supersedes: null },
    { id: "B", closure: "open", correctionOf: ["A"], supersedes: null },
  ] as never);
  const dup = foldLineage([
    { id: "A", closure: "open", correctionOf: [], supersedes: null },
    { id: "B", closure: "open", correctionOf: ["A", "A"], supersedes: null },
  ] as never);
  assert.equal(foldDigest(dup), foldDigest(base), "duplicate target never changes the fold digest");
  const edges = dup.edges.filter((e) => e.from === "B" && e.to === "A");
  assert.equal(edges.length, 1, "the edge appears exactly once");
});

test("Terra audit C3F2-1: edge-dedup key is injective — ids containing U+0000 can never collide and silently drop an edge", () => {
  // The value-dedup key was `from \0 to \0 kind`: ("A","B\0C") and
  // ("A\0B","C") encode to the SAME string, so one edge dropped
  // while correctedBy still classified C as corrected — a
  // self-contradictory fold. JSON-tuple keys are injective.
  const fold = foldLineage([
    { id: "A", closure: "open", correctionOf: ["B\u0000C"], supersedes: null },
    { id: "B\u0000C", closure: "open", correctionOf: [], supersedes: null },
    { id: "A\u0000B", closure: "open", correctionOf: ["C"], supersedes: null },
    { id: "C", closure: "open", correctionOf: [], supersedes: null },
  ] as never);
  const abToC = fold.edges.filter((e) => e.from === "A\u0000B" && e.to === "C");
  assert.equal(abToC.length, 1, "the second edge survives despite the adversarial NUL ids");
  const aToBC = fold.edges.filter((e) => e.from === "A" && e.to === "B\u0000C");
  assert.equal(aToBC.length, 1, "the first edge survives too");
});

test("Terra audit C3T-3: canonicalJson refuses sparse arrays — a hole never digests as the empty array", () => {
  // `map` skips holes: Array(1) used to serialize as `[]`, so
  // digestOf(Array(1)) === digestOf([]) and intakeLedgerFoldIntact
  // accepted a fold with a MISSING node slot as identical to an
  // empty fold — an integrity-check false negative.
  assert.throws(() => canonicalJson(Array(1)), TypeError, "a sparse array is corruption, not input");
  assert.throws(() => digestOf(Array(2)), TypeError);
  assert.equal(canonicalJson([]), "[]", "the genuinely empty array still serializes");
  const empty = foldLineage([]);
  assert.throws(
    () => intakeLedgerFoldIntact([], { ...empty, nodes: Array(1) } as never),
    TypeError,
    "a fold object with a hole in nodes can never pass as empty",
  );
});

test("Terra audit C3T-2: a supersedes edge pointing FORWARD in the log throws — order is by position in the log", () => {
  // [{older supersedes 'later'}, {later}] used to fold cleanly with
  // 'older' as the chain HEAD "newest", terminalizing a record
  // appended after it. Contract (fold.ts header): "Supersedes ORDER
  // is by POSITION IN THE LOG".
  assert.throws(
    () =>
      foldLineage([
        { id: "older", closure: "open", correctionOf: [], supersedes: "later" },
        { id: "later", closure: "open", correctionOf: [], supersedes: null },
      ] as never),
    LineageInputError,
    "a forward supersedes edge is a producer bug — throw",
  );
  // Control: the time-correct direction folds.
  const ok = foldLineage([
    { id: "older", closure: "open", correctionOf: [], supersedes: null },
    { id: "later", closure: "open", correctionOf: [], supersedes: "older" },
  ] as never);
  assert.equal(ok.heads.length, 1);
  assert.equal(ok.heads[0], "later");
});
