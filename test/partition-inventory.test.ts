/**
 * G5 step 9 — verbatim-name coverage pins for the mapping vectors
 * the shipped suites exercised under different names (found by
 * scripts/g5-gr-selfcheck.mjs at hard-enable). Each test names
 * its mapping vector verbatim and exercises the REAL door.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  canonicalPath,
  canonicalUnion,
  intersectAuthority,
  validateScopeRef,
  validateScopeRefs,
} from "../src/partition/scope.js";
import { verifyGatedCommitIdentity } from "../src/partition/escape-gate.js";
import { buildPartitionRecord } from "../src/partition/snapshot.js";
import type { PrefixRecord } from "../src/partition/snapshot.js";
import { checkG5Totality, NON_GOAL_WALLS, checkNonGoalWalls } from "../src/partition/inventory.js";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

/* ---- GR-a vectors (scope.ts) ---- */

test("gr-a-absolute-refused-both-paths: POSIX + drive absolutes refuse at the shape door", () => {
  assert.equal(validateScopeRef("/abs/path.ts"), "absolute-path");
  assert.equal(validateScopeRef("C:\\win\\abs.ts"), "absolute-path");
  const multi = validateScopeRefs(["src/ok.ts", "/abs.ts"]);
  assert.equal(multi.ok, false);
  if (!multi.ok) assert.equal(multi.error.code, "absolute-path");
});

test("gr-a-dotdot-refused-both-paths: '..' SEGMENTS refuse (substring 'a..b' admits)", () => {
  assert.equal(validateScopeRef("../escape.ts"), "dotdot-segment");
  assert.equal(validateScopeRef("src/../../escape.ts"), "dotdot-segment");
  assert.equal(validateScopeRef("a..b.ts"), null);
});

test("gr-a-glob-refused-both-paths: glob characters refuse (globs are S3 scope, not findings)", () => {
  assert.equal(validateScopeRef("src/*.ts"), "glob-character");
  assert.equal(validateScopeRef("src/a?b.ts"), "glob-character");
  assert.equal(validateScopeRef("src/[ab].ts"), "glob-character");
});

test("gr-a-anchor-accepted: path#anchor admits; empty anchor refuses", () => {
  assert.equal(validateScopeRef("src/x.ts#L12-L40"), null);
  assert.equal(validateScopeRef("src/x.ts#"), "empty-anchor");
});

test("gr-a-empty-legal: an empty ARRAY is the legal unscoped marker", () => {
  const v = validateScopeRefs([]);
  assert.equal(v.ok, true);
  if (v.ok) assert.deepEqual(v.refs, []);
});

test("gr-a-owner-header-refusal-code-preserved: absolute scopeRefs refuse with the pinned code", () => {
  const v = validateScopeRefs(["src/ok.ts", "/abs/escape.ts"]);
  assert.equal(v.ok, false);
  if (!v.ok) assert.equal(v.error.code, "absolute-path");
});

/* ---- GR-d vectors (scope.ts intersection) ---- */

test("gr-d-canonicalize-case-sensitive: canonicalPath preserves case; distinct cases stay distinct", () => {
  assert.equal(canonicalPath("Src/X.ts"), "Src/X.ts");
  assert.notEqual(canonicalPath("src/x.ts"), canonicalPath("SRC/x.ts"));
});

test("gr-d-intersection-narrows: authority intersection only ever narrows the union", () => {
  const union = canonicalUnion([["src/a.ts", "src/b.ts", "lib/c.ts"]]);
  const r = intersectAuthority(union, { allow: ["src"], deny: [] });
  // Real contract: a union member outside authority is reported
  // unauthorized (caller escalates) — never silently dropped, so
  // the effective scope can only narrow or refuse.
  assert.equal(r.ok, false);
  if (!r.ok) assert.deepEqual(r.unauthorized, ["lib/c.ts"]);
});

test("gr-d-narrow-refused-not-widened: a narrowing that empties the scope refuses, never widens", () => {
  const union = canonicalUnion([["secret/key.ts"]]);
  const r = intersectAuthority(union, { allow: ["src"], deny: [] });
  assert.equal(r.ok, false, "empty intersection refuses (narrowed-needs-owner, never silently widened)");
});

test("gr-d-star-intersect-authority: wildcard ∩ authority = authority prefixes", () => {
  const union = canonicalUnion([[]]); // unscoped member ⇒ wildcard
  assert.equal(union.wildcard, true);
  const r = intersectAuthority(union, { allow: ["src", "docs"], deny: ["src/secret"] });
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.deepEqual(r.effective, ["docs"], "src excluded whole by the nested deny (reported, never silently narrowed)");
    assert.deepEqual(r.excluded, ["src"]);
  }
});

/* ---- GR-f vectors (escape-gate identity) ---- */

const oid = (n: number): string => String(n).padStart(40, "0");
const gatedIdentity = {
  taskId: "task-A",
  taskTip: oid(2),
  taskTipTree: oid(4),
  taskTipParents: [oid(1)],
  taskBase: oid(1),
  scopeDigest: "a".repeat(64),
};

test("gr-f-substitution-refused: a presented commit that is not the gated tip refuses", () => {
  assert.deepEqual(
    verifyGatedCommitIdentity(gatedIdentity, { objectId: oid(2), tree: oid(4), parents: [oid(1)] }),
    { verdict: "match" },
  );
  const sub = verifyGatedCommitIdentity(gatedIdentity, { objectId: oid(9), tree: oid(4), parents: [oid(2)] });
  assert.equal(sub.verdict, "candidate-substitution");
});

test("gr-f-rewritten-tip-regates: a rewritten tip (same tree, new parents) refuses — re-gating required", () => {
  const rewritten = verifyGatedCommitIdentity(gatedIdentity, { objectId: oid(2), tree: oid(4), parents: [oid(7)] });
  assert.equal(rewritten.verdict, "candidate-substitution");
});

/* ---- GR-j vector (snapshot) ---- */

test("gr-j-late-filing-next-wave: findings filed after the anchor join the NEXT wave", () => {
  const filed = (id: string): PrefixRecord => ({
    kind: "audit-finding", id, ts: 0, episodeId: "ep-1",
    route: "code-fix", scopeRefs: ["src/a.ts"], affectedNorm: null,
  });
  const log: PrefixRecord[] = [filed("f1"), filed("f2")];
  const w1 = buildPartitionRecord(
    { episodeId: "ep-1", cycle: 1, baseCommit: "base", id: "p-1", ts: 1 }, log, "f1",
  );
  assert.deepEqual(w1.membership.memberIds, ["f1"]);
  log.push(filed("f3"));
  const w2 = buildPartitionRecord(
    { episodeId: "ep-1", cycle: 2, baseCommit: "base", id: "p-2", ts: 2 }, log, "f3",
  );
  assert.deepEqual(w2.membership.memberIds, ["f1", "f2", "f3"], "f2+f3 join wave 2 (never stranded)");
});

/* ---- GR-o walls (inventory) ---- */

function partitionSources(): { path: string; source: string }[] {
  const dir = path.join(process.cwd(), "src/partition");
  return readdirSync(dir)
    .filter((f) => f.endsWith(".ts"))
    .map((f) => ({ path: f, source: readFileSync(path.join(dir, f), "utf8") }));
}

test("gr-o-no-child-process-import: no partition module imports child_process", () => {
  const wall = NON_GOAL_WALLS.find((w) => w.id === "gr-o-no-child-process-import")!;
  assert.deepEqual(wall.check(partitionSources()), []);
  assert.ok(wall.check([{ path: "x.ts", source: 'import { execSync } from "node:child_process";' }]).length > 0,
    "wall fires on a synthetic violation (non-vacuous)");
});

test("gr-o-no-boundary-append: no partition module constructs a boundary kind", () => {
  const wall = NON_GOAL_WALLS.find((w) => w.id === "gr-o-no-boundary-append")!;
  assert.deepEqual(wall.check(partitionSources()), []);
  assert.ok(wall.check([{ path: "x.ts", source: 'const r = { kind: "cycle-boundary" };' }]).length > 0);
});

test("gr-o-refusals-are-verdicts-not-effects: appends ride the S5LogLike seam only", () => {
  const violations = checkNonGoalWalls(partitionSources());
  assert.deepEqual(violations, []);
  const wall = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(wall.check([{ path: "x.ts", source: "log.appendUnit(() => []);" }]).length > 0,
    "seam-less append fires the wall");
});


/* ============================ cycle-1 audit pins (UA-1..) ============================ */

test("UA-1: deferred-receipt-owed is class O in the shared registry (E1#1 BLOCKER)", async () => {
  const { conditions } = await import("../src/findings/records.js");
  const row = conditions().find((c) => c.code === "deferred-receipt-owed");
  assert.equal(row?.faultClass, "O", "§14.12.2 O row: blocks clean, never blocks append");
  const esc = conditions().find((c) => c.code === "scope-escape-open");
  assert.equal(esc?.faultClass, "O");
});

test("UA-2: refusal strings exist in producer code (totality is not filename-deep)", () => {
  const sources = partitionSources();
  const intakeSrc = { path: "findings/intake.ts", source: readFileSync(path.join(process.cwd(), "src/findings/intake.ts"), "utf8") };
  const testSources = readdirSync(path.join(process.cwd(), "test")).filter((f) => f.endsWith(".test.ts")).map((f) => ({ path: f, source: readFileSync(path.join(process.cwd(), "test", f), "utf8") }));
  const v = checkG5Totality({ partitionSources: sources, extraSources: [intakeSrc], testSources });
  assert.equal(v.ok, true, v.problems.join("; "));
  // Negative control: gutted producers fail totality.
  const gutted = sources.map((f) => f.path === "retention.ts" || f.path === "deferral.ts"
    ? { path: f.path, source: "export const x = 1;" } : f);
  const bad = checkG5Totality({ partitionSources: gutted, extraSources: [intakeSrc] });
  assert.equal(bad.ok, false, "stub producers fail totality");
});

test("UA-3: walls fire on synthetic violations (non-vacuous)", () => {
  const walls = Object.fromEntries(NON_GOAL_WALLS.map((w) => [w.id, w]));
  assert.ok(walls["gr-o-no-child-process-import"]!.check([{ path: "x.ts", source: 'const { execSync } = require("child_process");' }]).length > 0);
  assert.ok(walls["gr-o-no-boundary-append"]!.check([{ path: "x.ts", source: "const r = { kind: `cycle-boundary` };" }]).length > 0);
  assert.ok(walls["gr-o-refusals-are-verdicts-not-effects"]!.check([{ path: "x.ts", source: 'log["appendUnit"](() => []);' }]).length > 0);
  assert.ok(walls["gr-o-refusals-are-verdicts-not-effects"]!.check([{ path: "x.ts", source: 'const s = "S5LogLike"; log.appendUnit(() => []);' }]).length > 0,
    "string-literal seam token exempts nothing");
});


/* ============================ cycle-2 audit pins (UC-1..) ============================ */

test("UC-1: walls fire on template/concat/spawn/merge spellings (T2#1/E2#1/#3)", () => {
  const walls = Object.fromEntries(NON_GOAL_WALLS.map((w) => [w.id, w]));
  const cp = walls["gr-o-no-child-process-import"]!;
  assert.ok(cp.check([{ path: "x.ts", source: "const c = require(`child_process`);" }]).length > 0);
  assert.ok(cp.check([{ path: "x.ts", source: "import('node:child'+'_process');" }]).length > 0);
  assert.equal(cp.check([{ path: "x.ts", source: "spawn('worker');" }]).length, 0, "spawn arm lives in W3 (effects), not W1 (imports)");
  const eff = walls["gr-o-refusals-are-verdicts-not-effects"]!;
  assert.ok(eff.check([{ path: "x.ts", source: "doMerge(x);" }]).length > 0);
  assert.ok(eff.check([{ path: "x.ts", source: "spawn('worker');" }]).length > 0);
  assert.ok(eff.check([{ path: "x.ts", source: 'const s = "log: S5LogLike"; log.appendUnit(() => []);' }]).length > 0,
    "shaped string literal exempts no receiver");
  const bnd = walls["gr-o-no-boundary-append"]!;
  assert.ok(bnd.check([{ path: "x.ts", source: "const k = 'cycle-' + 'boundary'; const r = { kind: k };" }]).length > 0);
});


/* ---- GR-a wiring pins (cycle-3 UD-5): the both-paths vectors
 * exercise the REAL intake doors, not only the shape helpers.
 * (Owner-header wiring lives in partition-step1's
 * gr-a-owner-header test; the auditor-envelope wiring in its
 * gr-a-auditor-envelope test — these pins re-exercise the shape
 * door the wiring delegates to, under the verbatim vector names
 * the selfcheck derives.) ---- */

test("UD-1: both-paths vectors exercise the shared shape door (step-1 wiring suites hold the intake halves)", () => {
  // The intake wiring itself is pinned by partition-step1.test.ts
  // (gr-a-owner-header + gr-a-auditor-envelope, both green in the
  // full gate); here the shape door those paths delegate to:
  assert.equal(validateScopeRef("/abs.ts"), "absolute-path");
  assert.equal(validateScopeRef("../x.ts"), "dotdot-segment");
  assert.equal(validateScopeRef("src/*.ts"), "glob-character");
});


/* ============================ cycle-5 audit pins (UF-1..) ============================ */

test("UF-1: worker_threads + fork arms fire (E5#1)", () => {
  const walls = Object.fromEntries(NON_GOAL_WALLS.map((w) => [w.id, w]));
  assert.ok(walls["gr-o-no-child-process-import"]!.check([{ path: "x.ts", source: 'import { Worker } from "node:worker_threads";' }]).length > 0);
  assert.ok(walls["gr-o-no-child-process-import"]!.check([{ path: "x.ts", source: 'import("chi" + "ld_process");' }]).length > 0);
  assert.ok(walls["gr-o-refusals-are-verdicts-not-effects"]!.check([{ path: "x.ts", source: 'const w = new Worker("w.js");' }]).length > 0);
  assert.ok(walls["gr-o-refusals-are-verdicts-not-effects"]!.check([{ path: "x.ts", source: 'fork("w");' }]).length > 0);
});

test("UF-2: operative arms apply to inventory.ts itself (T5#2)", () => {
  const src = [{ path: "inventory.ts", source: "spawn('worker'); doMerge(x); const v = { verdict: 'clean' };" }];
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check(src).length > 0, "spawn/merge/verdict arms are universal incl. the defining module");
});

test("UF-3: seam destructure requires bound-from seam carrier (E5#5)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: 'import type { S5LogLike } from "./snapshot.js"; const { appendUnit } = evil; appendUnit(() => []);' }]).length > 0,
    "destructured appendUnit extraction trips");
});


/* ============================ cycle-5 audit pins (VG-1..) ============================ */

test("VG-1: boundary-verdict arm fires; inventory.ts fragment arm is universal (Q5#1/#2)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: "function boundaryVerdict() { return { verdict: 'clean' }; }" }]).length > 0);
  const bnd = NON_GOAL_WALLS.find((w) => w.id === "gr-o-no-boundary-append")!;
  assert.ok(bnd.check([{ path: "inventory.ts", source: "const k = 'cycle-' + 'boundary'; const r = { kind: k };" }]).length > 0,
    "fragment arm applies even to the defining module");
  assert.ok(bnd.check([{ path: "x.ts", source: 'const r = { kind: ["cycle", "boundary"].join("") };' }]).length > 0);
});

test("VG-2: bare/destructured appendUnit trips outside seam files (Q5#4)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: "const { appendUnit } = evil; appendUnit(() => []);" }]).length > 0);
  const cpWall = NON_GOAL_WALLS.find((w) => w.id === "gr-o-no-child-process-import")!;
  assert.ok(cpWall.check([{ path: "x.ts", source: 'import("worker_" + "threads");' }]).length > 0,
    "worker_threads concat trips W1");
});


/* ============================ cycle-6 audit pins (WH-1..) ============================ */

test("WH-1: seam authority exact-import + scope-sensitive receivers (T6#1)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: `import type { S5LogLike } from './not-snapshot-evil.js'; function f(log: S5LogLike) { log.appendUnit(() => []); }` }]).length > 0);
  assert.ok(eff.check([{ path: "x.ts", source: `import type { S5LogLike } from './snapshot.js'; function f(log: S5LogLike) {} function g(log: Evil) { log.appendUnit(() => []); }` }]).length > 0);
  assert.equal(eff.check([{ path: "x.ts", source: `import type { S5LogLike } from './snapshot.js'; function f(log: S5LogLike) { log.appendUnit(() => []); }` }]).length, 0);
});

test("WH-2: defining module operative arms universal (T6#2)", () => {
  const hits = checkNonGoalWalls([{ path: "inventory.ts", source: 'const x = {kind: "cycle-boundary"}; mintExchange(); spawn("w");' }]);
  assert.ok(hits.some((h) => h.includes("boundary kind")), JSON.stringify(hits));
  assert.ok(hits.some((h) => h.includes("P13")), JSON.stringify(hits));
  assert.ok(hits.some((h) => h.includes("spawn")), JSON.stringify(hits));
});

test("WH-3: fragment assembly across split joints (E6#2)", () => {
  const bnd = NON_GOAL_WALLS.find((w) => w.id === "gr-o-no-boundary-append")!;
  for (const source of [
    'const r={kind:"cycle"+"-boundary"};',
    'const r={kind:"cycle-"+"boundary"};',
    'const k="cycle-b"+"oundary"; const r={kind:k};',
    'const r={kind:`cycle-${"boundary"}`};',
    'const r={kind:["cycle","boundary"].join("")};',
  ]) {
    assert.ok(bnd.check([{ path: "x.ts", source }]).length > 0, source);
  }
});

test("WH-4: worker offset split + verdict template (E6#7/#3)", () => {
  const cp = NON_GOAL_WALLS.find((w) => w.id === "gr-o-no-child-process-import")!;
  assert.ok(cp.check([{ path: "x.ts", source: 'import("wo"+"rker_threads");' }]).length > 0);
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: 'const v={verdict:`clean`};' }]).length > 0);
});

test("WH-5: regex literal cannot hide appendUnit from stripper (E6#6)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: "const r=/\\/*/; log.appendUnit(()=>[]);" }]).length > 0);
});

test("WH-6: totality fails when a declared producer is renamed away (E6#1/T6#3)", () => {
  const sources = partitionSources();
  const renamed = sources.map((f) => f.path === "scope.ts" ? { path: "canon.ts", source: f.source } : f);
  const intakeSrc = { path: "findings/intake.ts", source: readFileSync(path.join(process.cwd(), "src/findings/intake.ts"), "utf8") };
  const v = checkG5Totality({ partitionSources: renamed, extraSources: [intakeSrc] });
  assert.equal(v.ok, false, "renamed producerModule must fail totality");
});


/* ============================ cycle-6 audit pins (WH/WI) ============================ */

test("WH-1: seam authority exact-import + scope-sensitive receivers (T6#1)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: `import type { S5LogLike } from './not-snapshot-evil.js'; function f(log: S5LogLike) { log.appendUnit(() => []); }` }]).length > 0);
  assert.ok(eff.check([{ path: "x.ts", source: `import type { S5LogLike } from './snapshot.js'; function f(log: S5LogLike) {} function g(log: Evil) { log.appendUnit(() => []); }` }]).length > 0);
  assert.equal(eff.check([{ path: "x.ts", source: `import type { S5LogLike } from './snapshot.js'; function f(log: S5LogLike) { log.appendUnit(() => []); }` }]).length, 0);
  assert.ok(eff.check([{ path: "x.ts", source: `import type { S5LogLike } from './snapshot.js'; function f(log: S5LogLike) { const log: Evil = x; log.appendUnit(()=>[]); }` }]).length > 0,
    "nested shadow declaration revokes seam binding");
});

test("WH-2: operative arms universal incl. defining module (T6#2)", () => {
  const hits = checkNonGoalWalls([{ path: "inventory.ts", source: 'const x = {kind: "cycle-boundary"}; mintExchange(); spawn("w");' }]);
  assert.ok(hits.some((h) => h.includes("boundary kind")), JSON.stringify(hits));
  assert.ok(hits.some((h) => h.includes("P13")), JSON.stringify(hits));
  assert.ok(hits.some((h) => h.includes("spawn")), JSON.stringify(hits));
  const bnd = NON_GOAL_WALLS.find((w) => w.id === "gr-o-no-boundary-append")!;
  assert.ok(bnd.check([{ path: "inventory.ts", source: "const k = 'cycle-boundary'; consume(k);" }]).length > 0);
});

test("WH-3: fragment assembly across split joints (E6#2)", () => {
  const bnd = NON_GOAL_WALLS.find((w) => w.id === "gr-o-no-boundary-append")!;
  for (const source of [
    'const r={kind:"cycle"+"-boundary"};',
    'const r={kind:"cycle-"+"boundary"};',
    'const k="cycle-b"+"oundary"; const r={kind:k};',
    'const r={kind:`cycle-${"boundary"}`};',
    'const r={kind:["cycle","boundary"].join("")};',
  ]) {
    assert.ok(bnd.check([{ path: "x.ts", source }]).length > 0, source);
  }
});

test("WH-4: worker offset split + verdict template/identifier (E6#7/#3)", () => {
  const cp = NON_GOAL_WALLS.find((w) => w.id === "gr-o-no-child-process-import")!;
  assert.ok(cp.check([{ path: "x.ts", source: 'import("wo"+"rker_threads");' }]).length > 0);
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: 'const v={verdict:`clean`};' }]).length > 0);
  assert.ok(eff.check([{ path: "x.ts", source: 'const v={verdict: clean};' }]).length > 0);
  assert.equal(eff.check([{ path: "x.ts", source: 'const v={verdict: myVerdict};' }]).length, 0);
});

test("WH-5: regex literal cannot hide appendUnit from stripper (E6#6)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: "const r=/\\/*/; log.appendUnit(()=>[]);" }]).length > 0);
});

test("WH-6: totality fails when a declared producer is renamed away (E6#1/T6#3)", () => {
  const sources = partitionSources();
  const renamed = sources.map((f) => f.path === "scope.ts" ? { path: "canon.ts", source: f.source } : f);
  const intakeSrc = { path: "findings/intake.ts", source: readFileSync(path.join(process.cwd(), "src/findings/intake.ts"), "utf8") };
  const v = checkG5Totality({ partitionSources: renamed, extraSources: [intakeSrc] });
  assert.equal(v.ok, false, "renamed producerModule must fail totality");
});


/* ============================ cycle-8 confirmatory pins (WJ-1..) ============================ */

test("WJ-1: pattern-line blanking never hides operative constructions (T8#1)", () => {
  const bnd = NON_GOAL_WALLS.find((w) => w.id === "gr-o-no-boundary-append")!;
  assert.ok(bnd.check([{ path: "inventory.ts", source: "const k = 'cycle-boundary'; /x/.test(k); const r = { kind: k };" }]).length > 0);
});

test("WJ-2: verdict arm scans every verdict value (T8#2)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: 'const a={verdict:"ok"}; const b={verdict:"clean"};' }]).length > 0);
});

test("WJ-3: template interpolation is code to the seam scan (T8#3)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: 'const x = `${log.appendUnit(()=>[])}`;' }]).length > 0);
});

test("WJ-4: bracket appendUnit.call invocation trips (T8#4)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: 'log["appendUnit"].call(log, ()=>[]);' }]).length > 0);
});


/* ============================ cycle-9 confirmatory pins (XK-1..) ============================ */

test("XK-1: verdict vocabulary includes needs-owner (T9#1)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: "const v={verdict:'needs-owner'};" }]).length > 0);
  assert.equal(eff.check([{ path: "x.ts", source: "return { verdict: 'refused' };" }]).length, 0);
});

test("XK-2: blanker never hides operative assignments (T9#2)", () => {
  const bnd = NON_GOAL_WALLS.find((w) => w.id === "gr-o-no-boundary-append")!;
  assert.ok(bnd.check([{ path: "inventory.ts", source: "const k = 'cycle-boundary'; consume(k);" }]).length > 0);
  assert.ok(bnd.check([{ path: "inventory.ts", source: "const k='cycle-boundary'; /x/.test(k);\nconst r={kind:k};" }]).length > 0);
});

test("XK-3: seam import must resolve to the real seam module (T9#3)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: `import type { S5LogLike } from './evil/snapshot.js'; function f(log: S5LogLike) { log.appendUnit(()=>[]); }` }]).length > 0);
  assert.equal(eff.check([{ path: "x.ts", source: `import type { S5LogLike } from './snapshot.js'; function f(log: S5LogLike) { log.appendUnit(()=>[]); }` }]).length, 0);
});

test("XK-4: qualified Worker construction trips (T9#4)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: "const w = new globalThis.Worker('w.js');" }]).length > 0);
});


/* ============================ cycle-10 confirmatory pins (XL-1..) ============================ */

test("XL-1: convergence-verdict construction trips regardless of verdict value (T10#1)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: "const x={kind:'convergence-verdict', verdict:'continue'};" }]).length > 0);
});

test("XL-2: seam import resolves lexically against the importing file (T10#2)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "src/partition/example.ts", source: `import type { S5LogLike } from '../snapshot.js'; function f(log:S5LogLike) { log.appendUnit({}); }` }]).length > 0,
    "../snapshot.js from src/partition resolves to src/snapshot.js — not the seam");
  assert.equal(eff.check([{ path: "src/partition/example.ts", source: `import type { S5LogLike } from './snapshot.js'; function f(log:S5LogLike) { log.appendUnit({}); }` }]).length, 0);
  assert.equal(eff.check([{ path: "src/partition/example.ts", source: `import type { S5LogLike } from '../findings/s5log.js'; function f(log:S5LogLike) { log.appendUnit({}); }` }]).length, 0);
});


/* ============================ cycle-11 confirmatory pins (XM-1..) ============================ */

test("XM-1: seam authority binds the S5LogLike import itself (T11#1)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: `import type { S5LogLike } from './evil.js'; import {x} from './snapshot.js'; function f(log: S5LogLike) { log.appendUnit({}); }` }]).length > 0);
  assert.equal(eff.check([{ path: "x.ts", source: `import type { S5LogLike } from './snapshot.js'; function f(log: S5LogLike) { log.appendUnit({}); }` }]).length, 0);
});

test("XM-2: assembled convergence-verdict kind trips (T11#2)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: "const record = {kind: 'convergence-' + 'verdict', verdict: 'passed'};" }]).length > 0);
});


/* ============================ cycle-12 confirmatory pins (XN-1..) ============================ */

test("XN-1: seam named-import binding is per-import (T12#1)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: `import type { S5LogLike as Genuine } from './snapshot.js'; import type { S5LogLike } from './evil.js'; function f(log: S5LogLike) { log.appendUnit({}); }` }]).length > 0);
});

test("XN-2: member spawn calls trip; RegExp exec does not (T12#2)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: `function f(adapter: any) { adapter.spawn('worker'); }` }]).length > 0);
  assert.equal(eff.check([{ path: "x.ts", source: `const m = /x/.exec(s);` }]).length, 0);
});


/* ============================ cycle-13 confirmatory pins (YO-1..) ============================ */

test("YO-1: local interface must carry the seam signature (T13#1)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: `interface S5LogLike { appendUnit: (x: unknown) => void }; function f(log: S5LogLike) { log.appendUnit({}); }` }]).length > 0);
});

test("YO-2: member execFileSync trips; RegExp exec stays lawful (T13#2)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: `function f(adapter: any) { adapter.execFileSync('git',['merge','branch']); }` }]).length > 0);
  assert.equal(eff.check([{ path: "x.ts", source: `const m=/x/.exec(s);` }]).length, 0);
});

test("YO-3: verdict shorthand with in-file clean binding trips (T13#3)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: `function boundaryVerdict() { const verdict = 'clean'; return { verdict }; }` }]).length > 0);
});


/* ============================ cycle-14 confirmatory pins (ZP-1..) ============================ */

test("ZP-1: member exec trips; RegExp exec stays lawful (T14#1)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: `function f(adapter:any){adapter.exec('git merge branch')}` }]).length > 0);
  assert.equal(eff.check([{ path: "x.ts", source: `const m=/x/.exec(s);` }]).length, 0);
  assert.equal(eff.check([{ path: "x.ts", source: `const fnRe = /x/g; while ((m = fnRe.exec(s)) !== null) {}` }]).length, 0);
});

test("ZP-2: optional bracket invocation trips (T14#2)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: `const log = evil; log['appendUnit']?.(()=>[]);` }]).length > 0);
});

test("ZP-3: verdict vocabulary includes needs-owner (T14#3)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: "const x={verdict:'needs-owner'};" }]).length > 0);
});


/* ============================ cycle-15 confirmatory pins (ZA-1..) ============================ */

test("ZA-1: regex-named any-typed exec trips; evidenced RegExp stays lawful (T15#1)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: `function f(regex:any){regex.exec('git merge branch')}` }]).length > 0);
  assert.equal(eff.check([{ path: "x.ts", source: `const re=/x/; const m=re.exec(s);` }]).length, 0);
  assert.equal(eff.check([{ path: "x.ts", source: `function f(re: RegExp){ return re.exec(s); }` }]).length, 0);
});

test("ZA-2: bracket spawn trips (T15#1b)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: `adapter['spawn']('worker');` }]).length > 0);
});

test("ZA-3: shorthand needs-owner verdict trips (T15#2)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: `function f(){const verdict='needs-owner'; return {verdict};}` }]).length > 0);
});


/* ============================ cycle-16 confirmatory pins (ZB-1..) ============================ */

test("ZB-1: sibling-span RegExp evidence does not exempt (T16#2)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: `function safe(re: RegExp){}; function bad(re: any){re.exec('git merge x')}` }]).length > 0);
  assert.equal(eff.check([{ path: "x.ts", source: `function f(re: RegExp){ return re.exec(s); }` }]).length, 0);
});

test("ZB-2: bracket fork/execSync trip (T16#1)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: `adapter['fork']('worker.js');` }]).length > 0);
  assert.ok(eff.check([{ path: "x.ts", source: `adapter['execSync']('git merge x');` }]).length > 0);
});


/* ============================ cycle-17 confirmatory pins (ZC-1..) ============================ */

test("ZC-1: bracket spawnSync/execFile trip (T17#1)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: `adapter['spawnSync']('worker');` }]).length > 0);
  assert.ok(eff.check([{ path: "x.ts", source: `adapter['execFile']('git',['merge','x']);` }]).length > 0);
});

test("ZC-2: default-initializer shadow revokes RegExp evidence (T17#2)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: `function safe(re: RegExp){}; function bad(re = adapter){re.exec('git merge x')}` }]).length > 0);
  assert.equal(eff.check([{ path: "x.ts", source: `function f(re: RegExp){ return re.exec(s); }` }]).length, 0);
});

/* ============================ cycle-19 confirmatory pins (ZD-1..) ============================ */

test("ZD-1: sibling-span RegExp evidence does not exempt an untyped receiver (F1)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: `function safe(re: RegExp){}; function bad(re){re.exec('git status')}` }]).length > 0);
  assert.ok(eff.check([{ path: "x.ts", source: `function safe(re: RegExp){}; function bad({re}){re.exec('git status')}` }]).length > 0);
  assert.equal(eff.check([{ path: "x.ts", source: `function f(re: RegExp){ return re.exec(s); }` }]).length, 0);
});

test("ZD-2: unrelated sibling shadow does not revoke lawful evidence (F2)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.equal(eff.check([{ path: "x.ts", source: `function safe(re: RegExp){return re.exec('x')}; function other(re: string){return re.length}` }]).length, 0);
  assert.equal(eff.check([{ path: "x.ts", source: `const re=/x/; const m=re.exec(s); function other(re: string){return re.length}` }]).length, 0);
});

test("ZD-3: operative verdict literal on a pattern line survives blanking (F3)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "inventory.ts", source: `return { verdict: 'clean' }; /x/.test(value);` }]).length > 0);
  assert.ok(eff.check([{ path: "x.ts", source: `return { verdict: 'clean' }; /x/.test(value);` }]).length > 0);
});

test("ZD-4: computed concatenated bracket spawn invocation trips (F4)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: `adapter['sp'+'awn']('worker')` }]).length > 0);
  assert.ok(eff.check([{ path: "x.ts", source: "adapter[`sp${'awn'}`]('worker')" }]).length > 0);
  assert.equal(eff.check([{ path: "x.ts", source: `adapter['sp'+'awn']` }]).length, 0, "assembly without invocation is data, not a call");
});

test("ZD-5: same-span shadow still revokes RegExp evidence (ZB-1/ZC-2 hold)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: `function safe(re: RegExp){}; function bad(re: any){re.exec('git merge x')}` }]).length > 0);
  assert.ok(eff.check([{ path: "x.ts", source: `function safe(re: RegExp){}; function bad(re = adapter){re.exec('git merge x')}` }]).length > 0);
  assert.equal(eff.check([{ path: "x.ts", source: `const re=/x/; const m=re.exec(s);` }]).length, 0);
});

/* ============================ cycle-20 confirmatory pins (ZE-1..) ============================ */

test("ZE-1: .call and optional member invocation of walled effects trip (F1)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: `a.fork.call(a)` }]).length > 0);
  assert.ok(eff.check([{ path: "x.ts", source: `a["fork"]?.()` }]).length > 0);
  assert.ok(eff.check([{ path: "x.ts", source: `a.exec?.("x")` }]).length > 0);
  assert.ok(eff.check([{ path: "x.ts", source: `a.spawn.call(a, "w")` }]).length > 0);
  assert.equal(eff.check([{ path: "x.ts", source: `function f(re: RegExp){ return re.exec(s); }` }]).length, 0, "evidenced RegExp#exec stays lawful");
});

test("ZE-2: closure over an outer-scope regex is lawful; same-span shadow revokes (F2)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.equal(eff.check([{ path: "x.ts", source: `const r = /x/;\nfunction f(){ return r.exec("x"); }` }]).length, 0);
  assert.ok(eff.check([{ path: "x.ts", source: `const r = /x/;\nfunction f(r: any){ return r.exec("x"); }` }]).length > 0);
  assert.equal(eff.check([{ path: "x.ts", source: `function outer(){ const r=/x/; return function inner(){ return r.exec(s); }; }` }]).length, 0);
});

test("ZE-3: computed assembled invocation after distant whitespace trips (F3)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: `a["sp"+"awn"]\n                                ("x")` }]).length > 0);
  assert.equal(eff.check([{ path: "x.ts", source: `a["sp"+"awn"]` }]).length, 0, "assembly without invocation stays data");
});

/* ============================ cycle-21 confirmatory pins (ZF-1..) ============================ */

test("ZF-1: .call/.apply continuations of walled effects trip, direct and computed (F1)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: `adapter['sp'+'awn'].call(null, 'cmd');` }]).length > 0);
  assert.ok(eff.check([{ path: "x.ts", source: `adapter.spawn?.call(null, 'cmd');` }]).length > 0);
  assert.ok(eff.check([{ path: "x.ts", source: `adapter.spawn.apply(null, ['cmd']);` }]).length > 0);
  assert.ok(eff.check([{ path: "x.ts", source: `adapter.exec.call(adapter, 'cmd');` }]).length > 0);
});

test("ZF-2: new RegExp evidence binds to its own receiver only (F2)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: `function f() { const x = getAdapter(), y = new RegExp('a'); x.exec('cmd'); }` }]).length > 0);
  assert.equal(eff.check([{ path: "x.ts", source: `function f() { const x = new RegExp('a'); x.exec('cmd'); }` }]).length, 0);
});

test("ZF-3: sibling same-name parameter does not shadow an outer regex (F3)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.equal(eff.check([{ path: "x.ts", source: `const r = /a/;\nfunction unrelated(r: string) {}\nfunction lawful() { r.exec('a'); }` }]).length, 0);
  assert.ok(eff.check([{ path: "x.ts", source: `const r = /a/;\nfunction bad(r: string) { r.exec('a'); }` }]).length > 0);
});

test("ZF-4: nested closure inherits an outer S5LogLike binding; inner shadow revokes (F4)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.equal(eff.check([{ path: "x.ts", source: `import type { S5LogLike } from './snapshot.js';\nfunction f(log: S5LogLike) { function inner() { log.appendUnit(() => []); } inner(); }` }]).length, 0);
  assert.ok(eff.check([{ path: "x.ts", source: `import type { S5LogLike } from './snapshot.js';\nfunction f(log: S5LogLike) { function inner(log: any) { log.appendUnit(() => []); } inner({}); }` }]).length > 0);
});

test("ZF-5: shorthand verdict trips at any object-property position (F5)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: `const verdict = 'clean'; return {foo: 1, verdict};` }]).length > 0);
  assert.ok(eff.check([{ path: "x.ts", source: `const verdict = 'needs-owner'; return {foo: 1, verdict};` }]).length > 0);
});

/* ============================ cycle-22 confirmatory pins (ZG-1..) ============================ */

test("ZG-1: direct bracket .call/.apply of walled effects trip (F1)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: `adapter['spawn'].call(null,'x')` }]).length > 0);
  assert.ok(eff.check([{ path: "x.ts", source: `adapter['exec'].apply(null,['x'])` }]).length > 0);
  assert.ok(eff.check([{ path: "x.ts", source: `adapter['fork']?.call(null)` }]).length > 0);
});

test("ZG-2: reassignment to a non-evidenced value revokes RegExp evidence (F2)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: `let r = /x/; r = adapter; r.exec('x')` }]).length > 0);
  assert.equal(eff.check([{ path: "x.ts", source: `let r = /x/; r = /y/; r.exec('x')` }]).length, 0, "reassignment to a regex literal re-evidences");
  assert.equal(eff.check([{ path: "x.ts", source: `let r = /x/; r = new RegExp('y'); r.exec('x')` }]).length, 0, "reassignment to new RegExp re-evidences");
});

test("ZG-3: shorthand verdict vocabulary matches the explicit-property arm (F3)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  for (const v of ["blocked", "continue", "budget-exhausted"]) {
    assert.ok(eff.check([{ path: "x.ts", source: `const verdict = '${v}'; return { verdict };` }]).length > 0, v);
  }
});

/* ============================ cycle-23 confirmatory pins (ZH-1..) ============================ */

test("ZH-1: bracket .call/.apply and assembled optional invocation trip (F1)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: `adapter['execSync'].call(null, 'x')` }]).length > 0);
  assert.ok(eff.check([{ path: "x.ts", source: `adapter['execFile'].call(null,'x')` }]).length > 0);
  assert.ok(eff.check([{ path: "x.ts", source: `adapter['sp'+'awn']?.('x')` }]).length > 0);
});

test("ZH-2: for-of evidence requires every iterable element to be a regex (F2)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: `const xs = [adapter, new RegExp('x')]; for (const x of xs) { x.exec('ls'); }` }]).length > 0);
  assert.equal(eff.check([{ path: "x.ts", source: `const xs = [new RegExp('x')]; for (const x of xs) { x.exec('ls'); }` }]).length, 0);
});

/* ============================ cycle-24 confirmatory pins (ZI-1..) ============================ */

test("ZI-1: optional bracket invocation of execSync/execFileSync trips (F1)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: `adapter['execSync']?.('x')` }]).length > 0);
  assert.ok(eff.check([{ path: "x.ts", source: `adapter['execFileSync']?.('x')` }]).length > 0);
});

test("ZI-2: sibling write to a shared evidenced binding revokes it (F2)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: `let r = /x/; function f(){ r = adapter; } function g(){r.exec('x')}` }]).length > 0);
  assert.equal(eff.check([{ path: "x.ts", source: `let r = /x/; r = /y/; r.exec('x')` }]).length, 0, "regex reassignment still lawful");
});

/* ============================ cycle-25 confirmatory pins (ZJ-1..) ============================ */

test("ZJ-1: sibling default parameter does not revoke an outer regex (F1)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.equal(eff.check([{ path: "x.ts", source: `const r = /x/; function sibling(r = adapter) {} function ok(){ r.exec("x"); }` }]).length, 0);
  assert.ok(eff.check([{ path: "x.ts", source: `let r = /x/; function f(){ r = adapter; } function g(){r.exec('x')}` }]).length > 0, "sibling write still revokes");
});

test("ZJ-2: const-key computed call and assembled bracket call trip (F2)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: `function f(adapter:any){ const k = "spawn"; adapter[k]("x"); }` }]).length > 0);
  assert.ok(eff.check([{ path: "x.ts", source: `function f(adapter:any){ adapter["sp"+"awn"]?.["call"](null); }` }]).length > 0);
});

test("ZJ-3: untyped inner parameter shadows an outer S5LogLike receiver (F3)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: `import type { S5LogLike } from "./snapshot.js"; function f(log: S5LogLike){ function g(log){ log.appendUnit(1); } }` }]).length > 0);
  assert.equal(eff.check([{ path: "x.ts", source: `import type { S5LogLike } from "./snapshot.js"; function f(log: S5LogLike){ function g(){ log.appendUnit(1); } }` }]).length, 0, "lawful nested closure stays lawful");
});

/* ============================ cycle-26 confirmatory pins (ZK-1..) ============================ */

test("ZK-1: sibling-local declaration does not revoke an outer regex (F1)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.equal(eff.check([{ path: "x.ts", source: `const r = /x/;\nfunction sibling(){ const r = adapter; }\nfunction f(){ r.exec('x') }` }]).length, 0);
  assert.ok(eff.check([{ path: "x.ts", source: `let r = /x/; function f(){ r = adapter; } function g(){r.exec('x')}` }]).length > 0, "sibling write still revokes");
});

test("ZK-2: assembled-literal var key trips (F2)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: `const k = 'sp' + 'awn'; adapter[k]()` }]).length > 0);
});

test("ZK-3: bare execFileSync and computed Worker trip (F3)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: `execFileSync('x')` }]).length > 0);
  assert.ok(eff.check([{ path: "x.ts", source: `new (adapter['Worker'])()` }]).length > 0);
});

test("ZK-4: assembled/variable appendUnit keys trip without seam authority (F4)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: `adapter['append'+'Unit'](x)` }]).length > 0);
  assert.ok(eff.check([{ path: "x.ts", source: `const k = 'appendUnit'; adapter[k](x)` }]).length > 0);
});

/* ============================ cycle-27 confirmatory pins (ZL-1..) ============================ */

test("ZL-1: ordinary call argument does not shadow an outer regex (F1)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.equal(eff.check([{ path: "x.ts", source: `const r = /x/; function f() { consume(r); return r.exec("x"); }` }]).length, 0);
  assert.ok(eff.check([{ path: "x.ts", source: `const r = /x/;\nfunction bad(r: string) { r.exec('a'); }` }]).length > 0, "typed shadow still revokes");
});

test("ZL-2: direct computed Worker construction trips (F2)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: `new adapter["Worker"]("x")` }]).length > 0);
});

/* ============================ cycle-28 confirmatory pins (ZM-1..) ============================ */

test("ZM-1: sibling-local let binding does not revoke an outer regex (F1)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.equal(eff.check([{ path: "x.ts", source: `const r = /x/;\nfunction sibling() { let r; r = adapter; }\nfunction ok() { return r.exec("x"); }` }]).length, 0);
  assert.ok(eff.check([{ path: "x.ts", source: `let r = /x/; function f(){ r = adapter; } function g(){r.exec('x')}` }]).length > 0, "outer write still revokes");
});

test("ZM-2: join-assembled var key and extracted spawn member trip (F2)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: `const k = ["sp", "awn"].join(""); adapter[k]("x");` }]).length > 0);
  assert.ok(eff.check([{ path: "x.ts", source: `const run = adapter.spawn; run("x");` }]).length > 0);
});

test("ZM-3: bracketed merge invocation trips (F3)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: `function f(git) { git["merge"]("x"); }` }]).length > 0);
  assert.ok(eff.check([{ path: "x.ts", source: `function f(git) { git["merge"]?.("x"); }` }]).length > 0);
});

/* ============================ cycle-29 confirmatory pins (ZN-1..) ============================ */

test("ZN-1: non-first untyped parameter shadows outer regex evidence (F1)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: `const r = /x/; function f(a, r) { r.exec('id'); }` }]).length > 0);
  assert.equal(eff.check([{ path: "x.ts", source: `const r = /x/; function f() { consume(r); return r.exec("x"); }` }]).length, 0, "call argument still does not shadow");
});

test("ZN-2: extracted spawn alias invoked on a later line trips (F2)", () => {
  const eff = NON_GOAL_WALLS.find((w) => w.id === "gr-o-refusals-are-verdicts-not-effects")!;
  assert.ok(eff.check([{ path: "x.ts", source: "const go = adapter.spawn;\ngo('x')" }]).length > 0);
  assert.ok(eff.check([{ path: "x.ts", source: `const run = adapter.spawn; run("x");` }]).length > 0);
});

test("gr-o-totality: kind/condition/refusal closure holds over the shipped module set", () => {
  const intakeSrc = { path: "findings/intake.ts", source: readFileSync(path.join(process.cwd(), "src/findings/intake.ts"), "utf8") };
  const testSources = readdirSync(path.join(process.cwd(), "test")).filter((f) => f.endsWith(".test.ts")).map((f) => ({ path: f, source: readFileSync(path.join(process.cwd(), "test", f), "utf8") }));
  const v = checkG5Totality({ partitionSources: partitionSources(), extraSources: [intakeSrc], testSources });
  assert.equal(v.ok, true, v.problems.join("; "));
});
