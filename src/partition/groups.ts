/**
 * G5 step 2 — the interaction graph and groups (`groups.ts`, GR-b/c).
 *
 * Contract home: docs/11-orchestrator-schema.md §14.14.2 (interaction
 * relation + connected components + serial-in-group intake order),
 * §14.14.3 (unscoped collapse + the unscoped group's authorization
 * shape). Mapping home: docs/audits/g5-implementation-mapping.md
 * rows b/c (module row `src/partition/groups.ts`).
 *
 * CONTRACT-ISLAND POSTURE (G1 precedent, mapping ground rules; same
 * discipline as `scope.ts`): pure — no fs, no git, no adapters. It
 * consumes a PLAIN finding view (structurally satisfied by the shipped
 * `AuditFinding` record fields) and produces the grouping; every
 * caller (the step 4 dispatcher, the step 3 snapshot) owns its own
 * record/durability semantics. `maxParallel` is NOT consumed here —
 * "parallel across groups ≤ maxParallel" (§14.14.2) is a dispatch
 * scheduling decision; this module returns the GROUPS (the units
 * parallelism applies to), so a scheduler change can never mutate a
 * grouping, and grouping stays replay-deterministic.
 *
 * Inputs are the findings of ONE cycle's partition, already filtered
 * to OPEN `code-fix` findings (§14.14.2 "over the open `code-fix`
 * findings of a cycle") — this module does NOT re-filter by route or
 * openness (the caller derived the set from the log; re-filtering
 * here would fork the "open" definition). ScopeRefs are assumed to
 * be `validateScopeRefs` output (the intake screen, §14.14.1) —
 * grouping performs NO shape validation of its own (overlap uses the
 * shipped `pathOverlap`, whose documented domain is validated
 * entries).
 */

import { canonicalUnion, pathOverlap } from "./scope.js";
import type { AffectedNorm, Route } from "../findings/records.js";

/** The minimal finding view the grouping reads. Structurally
 * satisfied by `AuditFinding` (records.ts); tests may hand plain
 * objects. `seq` is the FINDING's id; group order is the order of
 * this array — the caller passes intake order (log order), and the
 * module preserves it for the group sequence and the within-group
 * serial order (§14.14.2 "serially in intake order" — the array IS
 * the intake order; nothing re-sorts findings by id). */
export interface GroupableFinding {
  /** the finding id (the `id` field of the record) */
  id: string;
  /** §14.14.1 scopeRefs ([] = unscoped, §14.14.3); NOT re-validated
   * here (documented input contract above) */
  scopeRefs: string[];
  /** §14.10 R6 shape; null = pure-code finding (never shares) */
  affectedNorm: AffectedNorm | null;
}

/* =================== GR-b: the interaction edge =================== */

/**
 * Two findings interact iff (§14.14.2, file-level not anchor-level):
 *  - their `scopeRefs` PATHS overlap at file granularity (prefix
 *    containment either direction; the same path always overlaps
 *    whatever the anchors say — anchors are documentation and norm
 *    linkage, never a below-file license), OR
 *  - they share an `affectedNorm` (identical `doc` AND `anchor`).
 *
 * Clause notes (each tested with a fixture naming its clause):
 *  - overlap is tested PAIRWISE over scopeRefs entries with the
 *    shipped `pathOverlap` (canonicalized, anchor-stripped);
 *  - the norm join is EXACT equality of BOTH `doc` and `anchor`;
 *    `sha256` (the optional R6 digest field) NEVER participates —
 *    two findings naming the same doc+anchor with different digests
 *    still interact (the contract's join is doc+anchor; the digest
 *    is reference-time evidence, not identity);
 *  - a null `affectedNorm` (pure-code) shares with nothing — not
 *    even another null;
 *  - an empty-scopeRefs finding OVERLAPS NOTHING here: §14.14.3 is
 *    an explicit interaction RULE, not a path fact, and is applied
 *    separately by `buildGroups`/`unscopedCollapse` (keeping the two
 *    rules distinct is what makes the unscoped-collapse vector
 *    debuggable against the overlap vector).
 */
export function findingsInteract(a: GroupableFinding, b: GroupableFinding): boolean {
  if (a.id === b.id) return false; // no self-edges (input ids are unique in a log)
  if (a.affectedNorm !== null && b.affectedNorm !== null) {
    if (a.affectedNorm.doc === b.affectedNorm.doc && a.affectedNorm.anchor === b.affectedNorm.anchor) {
      return true;
    }
  }
  for (const ra of a.scopeRefs) {
    for (const rb of b.scopeRefs) {
      if (pathOverlap(ra, rb)) return true;
    }
  }
  return false;
}

/* ================== GR-b: groups (components) ===================== */

/** One group: a connected component of the interaction graph, or the
 * collapsed unscoped mega-group (§14.14.3). Members are listed in
 * INTAKE order (the input order); the group's own position in the
 * result array is the position of its EARLIEST member (deterministic
 * given the input order — no wall clock, no Map-iteration luck). */
export interface FindingGroup {
  /** deterministic group label `g1..gN` by result order (1-based).
   * NOT a durable groupId: the durable `group-plan` record's groupId
   * is minted by the step 3/6 dispatcher (S5 writer's domain) — this
   * label only orders the wave plan. */
  groupId: string;
  /** member finding ids, INTAKE order = the within-group serial
   * order (§14.14.2 "serially in intake order") */
  members: string[];
  /** true for the §14.14.3 collapsed group (some member is
   * unscoped); its `scope` is `["*"]`, NOT the empty union */
  unscoped: boolean;
  /** the group's canonical scope union (§14.14.4 "Canonical
   * scope"): anchors stripped, canonicalized, deduplicated, sorted;
   * the unscoped group carries `["*"]` (§14.14.3 v3 — the widened
   * EXPLICIT authorization the snapshot records as
   * `"scope":["*"]`, never an accidental empty allowlist). */
  scope: readonly string[];
}

/**
 * GR-b + GR-c: the groups of one cycle's open `code-fix` findings.
 *
 *  - groups are the CONNECTED COMPONENTS of the interaction graph
 *    (§14.14.2) — computed by union-find over pairwise edges (the
 *    pairwise scan is O(n²); a wave set is bounded by what intake
 *    admitted for one cycle, and determinism here beats micro-
 *    performance — no spatial index is implied or needed);
 *  - an unscoped finding (`scopeRefs: []`) interacts with EVERY
 *    other open finding (§14.14.3), so ALL unscoped findings — and
 *    every finding interacting with one — collapse into ONE serial
 *    group; that group is flagged `unscoped` with `scope: ["*"]`;
 *  - within-group order = intake order; across groups there is no
 *    order CLAIM beyond determinism of the returned array —
 *    parallelism up to `maxParallel` is the dispatcher's choice
 *    (§14.14.2), expressed over `groups`;
 *  - `aloneLast` is NOT decided here: "integrated ALONE (last in
 *    the cycle)" (§14.14.3 v3 b) is a dispatch-order directive
 *    between THIS module's output and the integrator (step 4/6);
 *    the `unscoped` flag is the durable fact it keys on (mapping
 *    vector `gr-c-alone-last-flag` asserts the FLAG, not the
 *    schedule — the schedule test lives with the dispatcher).
 */
export function buildGroups(findings: readonly GroupableFinding[]): {
  groups: FindingGroup[];
  /** every finding id that ended up grouped (set-equality with the
   * input ids is the caller's integrity check; duplicates in the
   * input are the caller's problem — ids are unique in a log) */
  grouped: ReadonlySet<string>;
} {
  // union-find over indices; parent array doubles as the
  // "earliest index of the component" tracker after path compression
  const n = findings.length;
  const parent = new Uint32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (x: number): number => {
    while (parent[x] !== x) {
      const gp = parent[parent[x]!]!;
      parent[x] = gp;
      x = gp;
    }
    return x;
  };
  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) {
      // ALWAYS attach to the LOWER root → component root is its
      // earliest member index (min-root union; without it, a later
      // edge could re-home a component onto a higher root and the
      // group sequence below would stop following intake order).
      parent[Math.max(ra, rb)!] = Math.min(ra, rb);
    }
  };

  // §14.14.3: an unscoped finding interacts with EVERY other; the
  // pairwise edges below then carry its component to everything.
  const unscopedFlags = findings.map((f) => f.scopeRefs.length === 0);
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (unscopedFlags[i] || unscopedFlags[j] || findingsInteract(findings[i]!, findings[j]!)) {
        union(i, j);
      }
    }
  }

  // Collect components keyed by root; component order = first-member
  // order (roots iterate in intake order below).
  const byRoot = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    const bucket = byRoot.get(r);
    if (bucket === undefined) byRoot.set(r, [i]);
    else bucket.push(i);
  }
  const roots = [...byRoot.keys()].sort((a, b) => a - b);

  const groups: FindingGroup[] = [];
  let g = 0;
  for (const r of roots) {
    const idxs = byRoot.get(r)!; // intake order by construction
    g += 1;
    const unscoped = idxs.some((i) => unscopedFlags[i]);
    // §14.14.4 "Canonical scope": the shipped canonicalUnion (ONE
    // canonicalizer — mapping Q6), per-member scopeRefs arrays; the
    // unscoped group overrides to the explicit `["*"]` (§14.14.3 v3
    // — never the empty union the gate would refuse against).
    const scope = unscoped
      ? (["*"] as const)
      : canonicalUnion(idxs.map((i) => findings[i]!.scopeRefs)).paths;
    groups.push({
      groupId: `g${g}`,
      members: idxs.map((i) => findings[i]!.id),
      unscoped,
      scope,
    });
  }
  return { groups, grouped: new Set(findings.map((f) => f.id)) };
}

/* ==================== GR-c: unscoped collapse ====================== */

/**
 * GR-c `unscopedCollapse` (mapping row c): the collapsed unscoped
 * group's authorization facts, derived FROM the grouping output —
 *  - `oneSerialGroup`: at most one group is flagged unscoped (any
 *    number of unscoped findings ⇒ exactly ONE group, §14.14.3);
 *  - `wildcard`: that group's scope is EXACTLY `["*"]` — never the
 *    empty union the §14.14.4 gate would refuse everything against
 *    (`gr-c-wildcard-not-empty-allowlist`);
 *  - `aloneLast`: the dispatch directive keyed on the flag (§14.14.3
 *    v3 b): integrate alone, last in the cycle, never beside scoped
 *    candidates. This module REPORTS the directive; honoring it is
 *    the dispatcher's contract (same fact, two sides — the vector
 *    asserts the report).
 */
export interface UnscopedReport {
  /** the unscoped group or null when no finding is unscoped */
  readonly group: FindingGroup | null;
  /** true iff group is non-null; the alone-last directive */
  readonly aloneLast: boolean;
}

export function unscopedCollapse(groups: readonly FindingGroup[]): UnscopedReport {
  const unscoped = groups.filter((x) => x.unscoped);
  if (unscoped.length > 1) {
    // UNREACHABLE from buildGroups (the §14.14.3 edge to EVERY
    // finding forces one component). Fail closed rather than pick:
    // a caller handing us an inconsistent split gets no directive.
    throw new Error("unscopedCollapse: more than one unscoped group (inconsistent grouping input)");
  }
  const group = unscoped[0] ?? null;
  return { group, aloneLast: group !== null };
}

/** Route narrowing helper (kept here for the caller's convenience —
 * the "open `code-fix` findings of a cycle" filter is the caller's,
 * but the ROUTE half is vocabulary this module owns so the filter
 * can't silently widen to human-review): given records with a
 * `route`, return the code-fix ones in order. */
export function codeFixOnly<T extends { route: Route }>(records: readonly T[]): T[] {
  return records.filter((r) => r.route === "code-fix");
}
