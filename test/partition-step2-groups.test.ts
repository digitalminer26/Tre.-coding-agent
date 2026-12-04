/**
 * G5 step 2 — GR-b/GR-c grouping vectors. Every fixture names the
 * clause it establishes (mapping cycle-1 finding 9: "each fixture
 * cites its §14.14.2 clause"). Mapping vector names from
 * docs/audits/g5-implementation-mapping.md rows b/c are used
 * verbatim as test names where they exist.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  findingsInteract,
  buildGroups,
  unscopedCollapse,
  codeFixOnly,
  type GroupableFinding,
} from "../src/partition/groups.js";

/* fixtures: minimal GroupableFinding factory */
const F = (
  id: string,
  scopeRefs: string[],
  norm: { doc: string; anchor: string; sha256?: string | null } | null = null,
): GroupableFinding => ({ id, scopeRefs, affectedNorm: norm });

/* =================== GR-b: the interaction edge =================== */

// Clause §14.14.2 bullet 1: "path-prefix overlap counts: `src/`
// overlaps `src/x.ts`".
test("gr-b-prefix-overlap-serializes: `src/` overlaps `src/x.ts` → one group, intake order", () => {
  const groups = buildGroups([F("f1", ["src/"]), F("f2", ["src/x.ts"])]);
  assert.equal(groups.groups.length, 1);
  assert.deepEqual(groups.groups[0]!.members, ["f1", "f2"]);
  assert.equal(groups.groups[0]!.unscoped, false);
});

// Clause §14.14.2: "the same path always overlaps, whatever the
// anchors say — anchors are documentation … never a below-file
// license" (cross-ref §14.14.4).
test("gr-b-same-file-diff-anchors-serialize: same path, disjoint anchors → ONE group", () => {
  const groups = buildGroups([F("f1", ["src/x.ts#L1-L5"]), F("f2", ["src/x.ts#L400-L410"])]);
  assert.equal(groups.groups.length, 1);
  assert.deepEqual(groups.groups[0]!.members, ["f1", "f2"]);
});

// Clause §14.14.2 bullet 1 contrapositive (the negative vector,
// fold-rule: every added rule states its failure mode): disjoint
// paths and no shared norm do NOT interact.
test("gr-b-disjoint-paths-separate: `src/a.ts` vs `docs/b.md`, no norm → two groups", () => {
  const groups = buildGroups([F("f1", ["src/a.ts"]), F("f2", ["docs/b.md"])]);
  assert.deepEqual(groups.groups.map((g) => g.members), [["f1"], ["f2"]]);
});

// Clause §14.14.2 bullet 2: "share an `affectedNorm` (same `doc` and
// `anchor`)".
test("gr-b-shared-norm-joins: same doc+anchor, disjoint paths → one group", () => {
  const norm = { doc: "docs/11", anchor: "14.14.2" };
  const groups = buildGroups([
    F("f1", ["src/a.ts"], norm),
    F("f2", ["docs/b.md"], { ...norm }),
  ]);
  assert.deepEqual(groups.groups.map((g) => g.members), [["f1", "f2"]]);
});

// Clause §14.14.2 bullet 2: SAME doc, DIFFERENT anchor → no norm
// join (the join is doc AND anchor).
test("gr-b-norm-join-requires-both-fields: same doc, different anchor, disjoint paths → two groups", () => {
  const groups = buildGroups([
    F("f1", ["src/a.ts"], { doc: "docs/11", anchor: "14.14.2" }),
    F("f2", ["docs/b.md"], { doc: "docs/11", anchor: "14.14.3" }),
  ]);
  assert.equal(groups.groups.length, 2);
});

// Clause §14.10 R6: `sha256` is optional reference-time evidence —
// the §14.14.2 join is doc+anchor; differing digests (stale vs
// fresh) still join.
test("gr-b-norm-digest-irrelevant-to-join: same doc+anchor, different sha256 → join", () => {
  const groups = buildGroups([
    F("f1", ["src/a.ts"], { doc: "docs/11", anchor: "x", sha256: "aa".repeat(32) }),
    F("f2", ["docs/b.md"], { doc: "docs/11", anchor: "x", sha256: "bb".repeat(32) }),
  ]);
  assert.equal(groups.groups.length, 1);
});

// Clause §14.10 R6: null affectedNorm = pure-code finding — shares
// with NOTHING, not even another pure-code finding.
test("gr-b-null-norm-shares-nothing: two null-norm findings, disjoint paths → two groups", () => {
  const groups = buildGroups([F("f1", ["src/a.ts"], null), F("f2", ["docs/b.md"], null)]);
  assert.equal(groups.groups.length, 2);
});

// Clause §14.14.2 "connected components": transitive closure a–b,
// b–c ⇒ {a,b,c} even though a∦c directly.
test("gr-b-transitive-join: a–b (path), b–c (norm) → one component {a,b,c}", () => {
  const groups = buildGroups([
    F("a", ["src/"], null),
    F("b", ["src/x.ts"], { doc: "docs/11", anchor: "n1" }),
    F("c", ["docs/z.md"], { doc: "docs/11", anchor: "n1" }),
    F("d", ["other/q.ts"], null),
  ]);
  assert.deepEqual(groups.groups.map((g) => g.members), [["a", "b", "c"], ["d"]]);
});

// Clause §14.14.2 determinism (mapping `gr-b-deterministic-order`):
// same input order → identical grouping; component order follows the
// earliest member's intake position, members in intake order.
test("gr-b-deterministic-order: component order = earliest-member intake order; members in intake order", () => {
  const input = [
    F("late-joiner", ["src/a.ts", "docs/b.md"]), // joins two components
    F("solo1", ["src/a.ts"]),
    F("solo2", ["docs/b.md"]),
    F("trailing", ["unrelated/z.ts"]),
  ];
  const first = buildGroups(input);
  const second = buildGroups(input);
  assert.deepEqual(
    first.groups.map((g) => [g.groupId, g.members]),
    [
      ["g1", ["late-joiner", "solo1", "solo2"]],
      ["g2", ["trailing"]],
    ],
  );
  assert.deepEqual(second, first);
});

// Edge-case vectors for the min-root union (audit hardening):
// components whose earliest member joins LAST still keep intake-order
// sequence (the fold of the min-root fix).
test("gr-b-min-root: joining component with an earlier solo still keys group sequence by earliest member", () => {
  const groups = buildGroups([
    F("s", ["src/"]), // index 0 — component root after join
    F("t1", ["docs/a.md"], { doc: "d", anchor: "n" }), // index 1
    F("u", ["src/deep/f.ts", "docs/a.md"]), // index 2 — bridges s (via src/) and t1 (via docs/a.md)
  ]);
  // u's path src/ overlaps s; u's path docs/a.md overlaps t1 → one component, members in intake order
  assert.deepEqual(groups.groups.map((g) => g.members), [["s", "t1", "u"]]);
});

// Group canonical scope (§14.14.4 "Canonical scope": anchors
// stripped, canonicalized, deduplicated, sorted).
test("gr-b-group-scope-is-canonical-union: anchors stripped, deduped, sorted", () => {
  const groups = buildGroups([
    F("f1", ["./src//x.ts#L1", "src/"], null),
    F("f2", ["src/x.ts"], null),
    F("f3", ["a/b.ts"], null),
  ]);
  const g = groups.groups.find((x) => x.members.includes("f1"))!;
  assert.deepEqual(g.scope, ["src", "src/x.ts"]);
  const g3 = groups.groups.find((x) => x.members.includes("f3"))!;
  assert.deepEqual(g3.scope, ["a/b.ts"]);
});

/* ==================== GR-c: unscoped rules ========================= */

// Clause §14.14.3: "A finding with scopeRefs: [] interacts with
// every other open finding. All unscoped findings therefore collapse
// into one serial group."
test("gr-c-unscoped-collapse-one-group: 2 unscoped + 2 disjoint scoped → ONE group, all five serial", () => {
  const groups = buildGroups([
    F("u1", []),
    F("s1", ["src/a.ts"]),
    F("u2", []),
    F("s2", ["docs/b.md"]),
  ]);
  assert.equal(groups.groups.length, 1);
  assert.deepEqual(groups.groups[0]!.members, ["u1", "s1", "u2", "s2"]);
  assert.equal(groups.groups[0]!.unscoped, true);
});

// Clause §14.14.3: a scoped finding joined via an unscoped finding
// is part of the mega-group even if its paths are disjoint from
// everything else.
test("gr-c-unscoped-propagates-through-component: scoped sibling joins mega group via unscoped", () => {
  const groups = buildGroups([F("s1", ["src/a.ts"]), F("u", []), F("s2", ["docs/b.md"])]);
  assert.equal(groups.groups.length, 1);
  assert.equal(groups.groups[0]!.unscoped, true);
});

// Clause §14.14.3 v3 (a): no unscoped finding → no unscoped group
// (wildcard never appears); normal components stand.
test("gr-c-no-unscoped-no-wildcard: all scoped → every group scope is a path list", () => {
  const built = buildGroups([F("f1", ["src/a.ts"]), F("f2", ["docs/b.md"])]);
  assert.deepEqual(built.groups.map((g) => g.scope), [["src/a.ts"], ["docs/b.md"]]);
  const rep = unscopedCollapse(built.groups);
  assert.equal(rep.group, null);
  assert.equal(rep.aloneLast, false);
});

// Clause §14.14.3 v3: the unscoped group's scope is the widened
// EXPLICIT `["*"]` — never the empty union the §14.14.4 gate would
// refuse everything against (mapping `gr-c-wildcard-not-empty-allowlist`).
test("gr-c-wildcard-not-empty-allowlist: collapsed group scope is exactly [\"*\"]", () => {
  const built = buildGroups([F("u", []), F("s", ["src/a.ts"])]);
  const rep = unscopedCollapse(built.groups);
  assert.notEqual(rep.group, null);
  assert.deepEqual([...rep.group!.scope], ["*"]);
  assert.equal(rep.group!.scope.length, 1); // not [] and not the members' union
});

// Clause §14.14.3 v3 (b) alone-last: the report keys on the flag
// (mapping `gr-c-alone-last-flag` — the FLAG, the schedule lives
// with the step 4 dispatcher).
test("gr-c-alone-last-flag: unscopedCollapse reports aloneLast iff the group exists", () => {
  const built = buildGroups([F("u", [])]);
  const rep = unscopedCollapse(built.groups);
  assert.equal(rep.aloneLast, true);
  assert.deepEqual(rep.group!.members, ["u"]);
});

// Fail-closed on inconsistent input (two unscoped groups is
// unreachable from buildGroups — §14.14.3 forces one component):
// unscopedCollapse refuses to pick.
test("gr-c-refuses-inconsistent-split: two unscoped groups throws", () => {
  const fake = [
    { groupId: "g1", members: ["a"], unscoped: true, scope: ["*"] as const },
    { groupId: "g2", members: ["b"], unscoped: true, scope: ["*"] as const },
  ];
  assert.throws(() => unscopedCollapse(fake), /more than one unscoped group/);
});

/* ================= route helper ================================== */

test("codeFixOnly keeps code-fix records in order (caller's route half of the open-code-fix filter)", () => {
  const recs = [
    { id: "1", route: "code-fix" as const },
    { id: "2", route: "human-review" as const },
    { id: "3", route: "code-fix" as const },
  ];
  assert.deepEqual(codeFixOnly(recs).map((r) => r.id), ["1", "3"]);
  assert.deepEqual(codeFixOnly([]), []);
});

/* ================= findingsInteract unit vectors ================== */

test("findingsInteract: self never interacts; symmetry holds on both edge kinds", () => {
  const a = F("a", ["src/"], { doc: "d", anchor: "n" });
  const b = F("b", ["src/x.ts"], null);
  assert.equal(findingsInteract(a, a), false);
  assert.equal(findingsInteract(a, b), true);
  assert.equal(findingsInteract(b, a), true);
  const c = F("c", ["other/"], { doc: "d2", anchor: "n2" });
  assert.equal(findingsInteract(a, c), false);
  assert.equal(findingsInteract(c, a), false);
});

// An empty scopeRefs contributes NO path fact to overlap in
// findingsInteract (the §14.14.3 rule is applied by buildGroups, not
// the edge predicate — keeping the clauses distinct).
test("findingsInteract: unscoped vs scoped is FALSE at the edge predicate (GR-c is a rule, not a path fact)", () => {
  assert.equal(findingsInteract(F("u", []), F("s", ["src/a.ts"])), false);
});

// Empty input → empty groups (no vacuous group).
test("buildGroups on empty input yields no groups", () => {
  assert.deepEqual(buildGroups([]).groups, []);
});
