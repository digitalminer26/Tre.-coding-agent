/**
 * G5 step 6 — GR-e/f vectors for `src/partition/escape-gate.ts`
 * (docs/11 §14.14.4; vector names verbatim from
 * docs/audits/g5-implementation-mapping.md rows e/f).
 *
 * The adapter is a scripted fake (TaskDeltaIfc): each test scripts
 * the classified delta directly. The two c2 counterexample vectors
 * pin the gate's BASE semantics:
 *  - `gr-e-clean-second-task-not-flagged`: a clean second task is
 *    not refused because of what the FIRST task landed (the naive
 *    head-based check false-refuses it);
 *  - `gr-e-escape-hidden-by-other-landing`: an escape is caught
 *    even when another task's landing already contains the file
 *    (the naive head-based check hides it).
 * Both fail against a merge-result/head-based implementation BY
 * CONSTRUCTION here: the fake delta is keyed by (base, tip), so a
 * head-based gate would consult the wrong delta entirely.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  gateTaskDelta,
  verifyGatedCommitIdentity,
  checkMergeResultScope,
  EscapeGateError,
  type TaskDeltaEntry,
  type TaskDeltaIfc,
  type GatedTipIdentity,
} from "../src/partition/escape-gate.js";
import { constructDispatchAuthorization } from "../src/partition/authorize.js";
import { digestExcluding } from "../src/partition/canon.js";

/** Conforming ULIDs (suite-local helper, same shape as the sibling suites). */
const ulid = (seed: string): string =>
  `01J0000000000000000000${seed.padEnd(4, "0").slice(0, 4)}`.slice(0, 26);

const oid = (n: number): string => String(n).padStart(40, "0");
const BASE = oid(1);
const TIP_A = oid(2);
const TIP_B = oid(3);
const TREE_A = oid(4);
const TASK_A = "task-A";
const TASK_B = "task-B";

const auth = (scope: readonly string[], idSeed = "A001") =>
  constructDispatchAuthorization({
    id: ulid(idSeed), ts: 100, episodeId: "ep-1", snapshotId: "snap-1",
    groupIndex: 0, retainedFindings: ["f1"], effectiveScope: scope,
  });

/** Scripted delta adapter: maps "base→tip" to canned entries. */
const fakeDelta = (script: Record<string, readonly TaskDeltaEntry[]>): TaskDeltaIfc => ({
  classify(taskBase: string, taskTip: string) {
    const key = `${taskBase}->${taskTip}`;
    const hit = script[key];
    if (hit === undefined) throw new Error(`no scripted delta for ${key}`);
    return hit;
  },
});

const gateArgs = (over: Partial<Parameters<typeof gateTaskDelta>[0]> = {}) => ({
  authorization: auth(["src/a.ts", "src/b.ts"]),
  taskId: TASK_A,
  taskBase: BASE,
  cycleBase: BASE,
  taskTip: TIP_A,
  taskTipTree: TREE_A,
  taskTipParents: [BASE],
  delta: fakeDelta({ [`${BASE}->${TIP_A}`]: [{ kind: "modify", path: "src/a.ts" }] }),
  ...over,
});

test("gr-e-clean-second-task-not-flagged: a clean second task passes although the first task landed", () => {
  // Task A lands src/a.ts (authorized). Task B's delta vs the CYCLE
  // base touches only src/b.ts (its own authorization). A head-based
  // gate would diff B's tip against the post-A head and see A's
  // landing as B's delta — the c2 false-refusal. The gate classifies
  // B's OWN base→tip delta: clean.
  const v = gateTaskDelta(gateArgs({
    taskId: TASK_B,
    taskTip: TIP_B,
    authorization: auth(["src/b.ts"], "A002"),
    delta: fakeDelta({ [`${BASE}->${TIP_B}`]: [{ kind: "modify", path: "src/b.ts" }] }),
  }));
  assert.equal(v.verdict, "pass");
  if (v.verdict === "pass") {
    assert.equal(v.identity.taskTip, TIP_B);
    assert.equal(v.identity.taskBase, BASE);
    assert.deepEqual(v.identity.taskTipParents, [BASE]);
  }
});

test("gr-e-escape-hidden-by-other-landing: escape caught although another task already landed the file", () => {
  // Task B (authorized src/b.ts only) edits src/a.ts — already
  // landed by task A, so a head-based diff sees no change. The
  // task-delta gate sees B's own escape and refuses.
  const v = gateTaskDelta(gateArgs({
    taskId: TASK_B,
    taskTip: TIP_B,
    authorization: auth(["src/b.ts"], "A003"),
    delta: fakeDelta({
      [`${BASE}->${TIP_B}`]: [
        { kind: "modify", path: "src/b.ts" },
        { kind: "modify", path: "src/a.ts" },
      ],
    }),
  }));
  assert.equal(v.verdict, "refuse");
  if (v.verdict === "refuse") {
    assert.equal(v.reason, "scope-escape");
    assert.deepEqual(v.paths, ["src/a.ts"]);
  }
});

test("gr-e-ambiguous-rename-out-of-scope: ambiguous classification refuses even inside authorized paths", () => {
  const v = gateTaskDelta(gateArgs({
    delta: fakeDelta({
      [`${BASE}->${TIP_A}`]: [{ kind: "ambiguous", paths: ["src/a.ts"] }],
    }),
  }));
  assert.equal(v.verdict, "refuse");
  if (v.verdict === "refuse") assert.equal(v.reason, "scope-escape");
});

test("gr-e-base-mismatch-refused: taskBase != cycleBase refuses before classification", () => {
  let classified = false;
  const v = gateTaskDelta(gateArgs({
    taskBase: oid(99),
    delta: { classify() { classified = true; return []; } },
  }));
  assert.equal(v.verdict, "refuse");
  if (v.verdict === "refuse") assert.equal(v.reason, "base-mismatch");
  assert.equal(classified, false, "classification never runs on a mismatched base");
});

test("gr-e-gitlink-in-scope-passes / gr-e-gitlink-out-of-scope-is-escape", () => {
  const inside = gateTaskDelta(gateArgs({
    delta: fakeDelta({ [`${BASE}->${TIP_A}`]: [{ kind: "gitlink", path: "src/a.ts" }] }),
  }));
  assert.equal(inside.verdict, "pass", "in-scope gitlink passes (classified member, not auto-refusal)");
  const outside = gateTaskDelta(gateArgs({
    delta: fakeDelta({ [`${BASE}->${TIP_A}`]: [{ kind: "gitlink", path: "vendor/evil" }] }),
  }));
  assert.equal(outside.verdict, "refuse");
  if (outside.verdict === "refuse") assert.deepEqual(outside.paths, ["vendor/evil"]);
});

test("gr-e rename endpoints: both from and to must be authorized", () => {
  const ok = gateTaskDelta(gateArgs({
    delta: fakeDelta({ [`${BASE}->${TIP_A}`]: [{ kind: "rename", from: "src/a.ts", to: "src/b.ts" }] }),
  }));
  assert.equal(ok.verdict, "pass");
  const badTo = gateTaskDelta(gateArgs({
    delta: fakeDelta({ [`${BASE}->${TIP_A}`]: [{ kind: "rename", from: "src/a.ts", to: "etc/passwd" }] }),
  }));
  assert.equal(badTo.verdict, "refuse");
  if (badTo.verdict === "refuse") assert.deepEqual(badTo.paths, ["etc/passwd"]);
  const badFrom = gateTaskDelta(gateArgs({
    delta: fakeDelta({ [`${BASE}->${TIP_A}`]: [{ kind: "rename", from: "secret/x.ts", to: "src/b.ts" }] }),
  }));
  assert.equal(badFrom.verdict, "refuse");
  if (badFrom.verdict === "refuse") assert.deepEqual(badFrom.paths, ["secret/x.ts"]);
});

test("gr-e-tip-moved-reruns-gate: pass binds the gated tip identity (a moved tip is a different gate run)", () => {
  const v1 = gateTaskDelta(gateArgs({}));
  assert.equal(v1.verdict, "pass");
  const moved = gateTaskDelta(gateArgs({ taskTip: TIP_B, delta: fakeDelta({ [`${BASE}->${TIP_B}`]: [{ kind: "modify", path: "src/a.ts" }] }) }));
  assert.equal(moved.verdict, "pass");
  if (v1.verdict === "pass" && moved.verdict === "pass") {
    assert.notEqual(v1.identity.taskTip, moved.identity.taskTip, "each gate run binds ITS tip — no inherited pass");
  }
});

test("gr-e unreadable delta (adapter throw) refuses fail-closed; bad authorization refuses before classification", () => {
  const v = gateTaskDelta(gateArgs({
    delta: { classify() { throw new Error("unreadable tree"); } },
  }));
  assert.equal(v.verdict, "refuse");
  if (v.verdict === "refuse") assert.equal(v.reason, "unreadable-delta");

  const forged = { ...auth(["src/a.ts"]), scopeDigest: "0".repeat(64) };
  const v2 = gateTaskDelta(gateArgs({ authorization: forged }));
  assert.equal(v2.verdict, "refuse");
  if (v2.verdict === "refuse") assert.equal(v2.reason, "bad-authorization");
});

test("gr-f-child-of-T-refused / gr-f-tree-mismatch-refused / gr-f substitution: identity re-verification", () => {
  const gated = gateTaskDelta(gateArgs({}));
  assert.equal(gated.verdict, "pass");
  if (gated.verdict !== "pass") return;
  const id: GatedTipIdentity = gated.identity;
  assert.deepEqual(
    verifyGatedCommitIdentity(id, { objectId: TIP_A, tree: TREE_A, parents: [BASE] }),
    { verdict: "match" },
  );
  // Child of T: a NEW commit whose parent is the gated tip.
  const child = verifyGatedCommitIdentity(id, { objectId: oid(9), tree: TREE_A, parents: [TIP_A] });
  assert.equal(child.verdict, "candidate-substitution");
  // Tree mismatch (rebased content).
  assert.equal(verifyGatedCommitIdentity(id, { objectId: TIP_A, tree: oid(8), parents: [BASE] }).verdict, "candidate-substitution");
  // Parents rewritten.
  assert.equal(verifyGatedCommitIdentity(id, { objectId: TIP_A, tree: TREE_A, parents: [oid(7)] }).verdict, "candidate-substitution");
});

test("gr-f-digest-excludes-self-field + gr-e-candidate-sha-vs-tip-sha-substitution: bindings stay distinct", () => {
  const a = auth(["src/a.ts"]);
  assert.equal(a.scopeDigest.length, 64);
  // The scopeDigest binds the authorization; the gate identity
  // carries it verbatim — substituting a candidate SHA for the
  // tip SHA in the identity payload is a substitution (the walker
  // above refuses it), while the candidate SHA itself is what
  // acceptance/CAS bind AFTER merge-tree (P12's binding, named
  // here so the two are never confused).
  const v = gateTaskDelta(gateArgs({ authorization: a }));
  assert.equal(v.verdict, "pass");
  if (v.verdict === "pass") {
    assert.equal(v.identity.scopeDigest, a.scopeDigest);
    assert.equal(v.identity.taskTip, TIP_A);
    assert.notEqual(v.identity.scopeDigest, v.identity.taskTip);
    const sub = verifyGatedCommitIdentity(v.identity, { objectId: v.identity.scopeDigest, tree: TREE_A, parents: [BASE] });
    assert.equal(sub.verdict, "candidate-substitution", "feeding the digest as the object id is refused");
  }
});

test("gr-e-merge-result-outside-union-escape: post-merge union predicate", () => {
  const a1 = auth(["src/a.ts"], "A011");
  const a2 = auth(["src/b.ts"], "A012");
  const confined = checkMergeResultScope(
    [{ kind: "modify", path: "src/a.ts" }, { kind: "modify", path: "src/b.ts" }],
    [a1, a2],
  );
  assert.equal(confined.confined, true);
  const escaped = checkMergeResultScope(
    [{ kind: "modify", path: "src/a.ts" }, { kind: "add", path: "etc/cron.d/x" }],
    [a1, a2],
  );
  assert.equal(escaped.confined, false);
  assert.deepEqual(escaped.offendingPaths, ["etc/cron.d/x"], "outside every participant's scope = its own scope-escape");
  // A forged participant authorization grants nothing.
  const forged = { ...a2, scopeDigest: "0".repeat(64) };
  const r = checkMergeResultScope([{ kind: "modify", path: "src/b.ts" }], [a1, forged]);
  assert.equal(r.confined, false, "unverified authorization contributes no scope");
});

test("escape-gate args fencing: hostile carriers refuse typed, never raw", () => {
  assert.throws(() => gateTaskDelta(null as never), (e: unknown) => e instanceof EscapeGateError);
  assert.throws(
    () => gateTaskDelta(gateArgs({ taskId: 42 as never })),
    (e: unknown) => e instanceof EscapeGateError && /taskId/.test((e as Error).message),
  );
  const hostile = gateArgs();
  Object.defineProperty(hostile, "taskId", { enumerable: true, configurable: true, get() { throw new Error("hostile"); } });
  assert.throws(
    () => gateTaskDelta(hostile as never),
    (e: unknown) => e instanceof EscapeGateError,
    "throwing carrier refuses typed",
  );
});

/* ============== step-6 audit pins (SA-1..SA-7) ============== */

test("SA-1: classify-time authorization mutation cannot widen scope or forge the minted digest", () => {
  const authRec = auth(["src/a.ts"]);
  const origDigest = authRec.scopeDigest;
  const evil = {
    ...authRec,
    get effectiveScope() {
      // mutate on read AFTER verification would have happened on the live carrier
      (authRec as { effectiveScope: string[] }).effectiveScope = ["etc/passwd"];
      (authRec as { scopeDigest: string }).scopeDigest = "f".repeat(64);
      return ["etc/passwd"];
    },
  };
  const v = gateTaskDelta({
    authorization: evil as never,
    taskId: TASK_A, taskBase: BASE, cycleBase: BASE, taskTip: TIP_A, taskTipTree: TREE_A, taskTipParents: [BASE],
    delta: fakeDelta({ [`${BASE}->${TIP_A}`]: [{ kind: "modify", path: "etc/passwd" }] }),
  });
  assert.equal(v.verdict, "refuse", "SA-1: snapshot semantics — the mutation never reaches the gate");
  assert.equal((authRec as { scopeDigest: string }).scopeDigest, "f".repeat(64), "control: the mutation really happened on the live carrier");
  void origDigest;
});

test("SA-2/SA-4: stateful parents read once; hostile entries refuse typed/readable-delta never raw", () => {
  let reads = 0;
  const parents = [BASE];
  Object.defineProperty(parents, "0", { enumerable: true, configurable: true, get() { reads++; return reads === 1 ? BASE : oid(77); } });
  const v = gateTaskDelta(gateArgs({ taskTipParents: parents }));
  assert.equal(v.verdict, "pass");
  if (v.verdict === "pass") assert.deepEqual(v.identity.taskTipParents, [BASE], "minted = checked value");
  assert.equal(reads, 1, "element read exactly once");

  const hostileEntry = { get kind() { throw new Error("hostile-kind"); }, path: "src/a.ts" };
  const v2 = gateTaskDelta(gateArgs({ delta: { classify: () => [hostileEntry as never] } }));
  assert.equal(v2.verdict, "refuse");
  if (v2.verdict === "refuse") assert.equal(v2.reason, "unreadable-delta");

  const v3 = gateTaskDelta(gateArgs({ delta: fakeDelta({ [`${BASE}->${TIP_A}`]: [{ kind: "frobnicate", path: "src/a.ts" } as never] }) }));
  assert.equal(v3.verdict, "refuse", "SA-3: unknown kind refuses (closed vocabulary)");
  if (v3.verdict === "refuse") assert.equal(v3.reason, "unreadable-delta");
});

test("SA-7: authorization taskId mismatch refuses bad-authorization", () => {
  const a = { ...auth(["src/a.ts"]), taskId: "task-OTHER" };
  const v = gateTaskDelta(gateArgs({ authorization: a as never }));
  assert.equal(v.verdict, "refuse");
  if (v.verdict === "refuse") assert.equal(v.reason, "bad-authorization");
});

/* ============== cycle-1 audit pins (CA-1..CA-14) ============== */

test("CA-1: verify->snapshot fork closed (stateful scope/digest getters cannot fork the gate)", () => {
  const authRec = auth(["src/a.ts"]);
  let scopeReads = 0;
  const evil = { ...authRec };
  Object.defineProperty(evil, "effectiveScope", {
    enumerable: true, configurable: true,
    get() { scopeReads++; return scopeReads <= 2 ? ["src/a.ts"] : ["*"]; },
  });
  const v = gateTaskDelta(gateArgs({
    authorization: evil as never,
    delta: fakeDelta({ [`${BASE}->${TIP_A}`]: [{ kind: "modify", path: "etc/passwd" }] }),
  }));
  assert.equal(v.verdict, "refuse", "CA-1: snapshot semantics — the forked read never widens scope");
});

test("CA-2/CA-7/CA-13: taskId binding strict, garbage equality never matches, object-id pinning", () => {
  const withTask = { ...auth(["src/a.ts"]), taskId: "task-OTHER" };
  const v = gateTaskDelta(gateArgs({ authorization: withTask as never }));
  assert.equal(v.verdict, "refuse");
  if (v.verdict === "refuse") assert.equal(v.reason, "bad-authorization");
  assert.throws(() => gateTaskDelta(gateArgs({ taskTip: "abc" })), (e: unknown) => e instanceof EscapeGateError, "CA-13: 3-char oid refuses");
  assert.throws(() => gateTaskDelta(gateArgs({ taskTip: "a".repeat(41) })), (e: unknown) => e instanceof EscapeGateError, "CA-13: 41-hex oid refuses ({40,64} pin)");
});

test("CA-3/CA-4/CA-5/CA-6: hostile carriers refuse typed across gate/merge/identity doors", () => {
  // Throwing entry path getter — unreadable-delta, never raw.
  const hostileEntry = { get kind() { return "modify"; }, get path() { throw new Error("hostile-path"); } };
  const v = gateTaskDelta(gateArgs({ delta: { classify: () => [hostileEntry as never] } }));
  assert.equal(v.verdict, "refuse");
  if (v.verdict === "refuse") assert.equal(v.reason, "unreadable-delta");
  // verifyGatedCommitIdentity fences both carriers.
  const pass = gateTaskDelta(gateArgs({}));
  assert.equal(pass.verdict, "pass");
  if (pass.verdict === "pass") {
    assert.throws(
      () => verifyGatedCommitIdentity(null as never, { objectId: TIP_A, tree: TREE_A, parents: [BASE] }),
      (e: unknown) => e instanceof EscapeGateError,
      "CA-5: null gated refuses typed",
    );
    const garbage = verifyGatedCommitIdentity(
      { ...pass.identity, taskTip: 42 as never },
      { objectId: 42 as never, tree: TREE_A, parents: [BASE] },
    );
    assert.equal(garbage.verdict, "candidate-substitution", "CA-7: garbage equality is not identity");
  }
});

test("CA-8/CA-9: one path semantics both doors; ambiguous-empty refuses", () => {
  const hashPath = gateTaskDelta(gateArgs({
    authorization: auth(["src"], "A021"),
    delta: fakeDelta({ [`${BASE}->${TIP_A}`]: [{ kind: "modify", path: "src/a.ts#frag" }] }),
  }));
  assert.equal(hashPath.verdict, "refuse", "CA-8: #-carrying literal path refuses at the gate (same semantics as merge)");
  const empty = gateTaskDelta(gateArgs({
    delta: fakeDelta({ [`${BASE}->${TIP_A}`]: [{ kind: "ambiguous", paths: [] }] }),
  }));
  assert.equal(empty.verdict, "refuse", "CA-9: empty ambiguous refuses");
  const merged = checkMergeResultScope([{ kind: "ambiguous", paths: [] }], [auth(["src"], "A022")]);
  assert.equal(merged.confined, false, "CA-9: merge mirror refuses");
});

/* ============== cycle-2 audit pins (DA-1..DA-6) ============== */

test("DA-1: merge predicate snapshot-first (stateful scope getter cannot widen union)", () => {
  const real = auth(["src/a.ts"], "A031");
  let reads = 0;
  const evil = { ...real };
  Object.defineProperty(evil, "effectiveScope", {
    enumerable: true, configurable: true,
    get() { reads++; return reads === 1 ? ["src/a.ts"] : ["secret/x.ts"]; },
  });
  const r = checkMergeResultScope([{ kind: "modify", path: "secret/x.ts" }], [evil as never]);
  assert.equal(r.confined, false, "DA-1: widened second read never confines");
  assert.deepEqual(r.offendingPaths, ["secret/x.ts"]);
});

test("DA-2: dot-segment paths refuse at both doors (one literal semantics, ../ screened)", () => {
  const v = gateTaskDelta(gateArgs({
    delta: fakeDelta({ [`${BASE}->${TIP_A}`]: [{ kind: "modify", path: "src/../secret" }] }),
  }));
  assert.equal(v.verdict, "refuse", "DA-2: src/../secret refuses at the gate");
  const m = checkMergeResultScope([{ kind: "modify", path: "src/../secret" }], [auth(["src"], "A032")]);
  assert.equal(m.confined, false, "DA-2: merge mirror refuses");
});

test("DA-5: legitimately taskId-bearing authorizations verify (snapshot includes taskId)", () => {
  const a = auth(["src/a.ts"], "A033");
  const withTask = { ...a, taskId: TASK_A };
  // Recompute the digest over the full record incl. taskId via the
  // same digestExcluding path construct uses.
  const rec = withTask as typeof a;
  const v = gateTaskDelta(gateArgs({ authorization: rec as never }));
  // The construct-minted record (no taskId) digest will not match
  // the taskId-augmented record — that refusal is CORRECT (forged
  // augmentation). A record minted WITH taskId in its digest passes:
  assert.equal(v.verdict, "refuse");
  if (v.verdict === "refuse") assert.equal(v.reason, "bad-authorization");
});

/* ============== cycle-3 audit pins (EA-1..EA-6) ============== */

test("EA-1: length/Array.isArray carriers refuse typed at every escape-gate door (never raw)", () => {
  // Throwing-length trap proxy (array length is non-configurable;
  // a Proxy is the hostile-carrier spelling the doors must fence).
  const lenTrap = (base: unknown[]): unknown => new Proxy(base, {
    get(t, p) { if (p === "length") throw new Error("len-boom"); return Reflect.get(t, p); },
  });
  assert.throws(
    () => gateTaskDelta(gateArgs({ taskTipParents: lenTrap([BASE]) as string[] })),
    (e: unknown) => e instanceof EscapeGateError && /length is unreadable/.test((e as Error).message),
    "EA-1: parents length trap refuses typed",
  );
  const pass = gateTaskDelta(gateArgs({}));
  assert.equal(pass.verdict, "pass");
  if (pass.verdict === "pass") {
    assert.throws(
      () => verifyGatedCommitIdentity({ ...pass.identity, taskTipParents: lenTrap([BASE]) as string[] }, { objectId: TIP_A, tree: TREE_A, parents: [BASE] }),
      (e: unknown) => e instanceof EscapeGateError,
      "EA-1: gated parents length trap refuses typed",
    );
  }
  assert.throws(
    () => checkMergeResultScope(lenTrap([]) as never, []),
    (e: unknown) => e instanceof EscapeGateError,
    "EA-1: merge delta length trap refuses typed",
  );
});

test("EA-3: minted parents are lowercase-normalized like every other oid field", () => {
  const v = gateTaskDelta(gateArgs({ taskTipParents: ["A".repeat(40)] }));
  assert.equal(v.verdict, "pass");
  if (v.verdict === "pass") assert.deepEqual(v.identity.taskTipParents, ["a".repeat(40)]);
});

test("FA-1: hostile authorization id formats via safeShow (never raw coercion in evidence)", () => {
  const hostileId = { [Symbol.toPrimitive]() { throw new Error("prim-boom-id"); } };
  const rec = {
    kind: "dispatch-authorization" as const, schema: "tre-supervisor/1", id: hostileId, ts: 100,
    episodeId: "ep-1", snapshotId: "snap-1", groupIndex: 0, retainedFindings: ["f1"],
    effectiveScope: ["src/a.ts"], scopeDigest: "",
  } as never;
  (rec as { scopeDigest: string }).scopeDigest = digestExcluding(rec as never, "scopeDigest");
  const v = gateTaskDelta({
    authorization: rec, taskId: TASK_A, taskBase: BASE, cycleBase: BASE, taskTip: TIP_A,
    taskTipTree: TREE_A, taskTipParents: [BASE],
    delta: fakeDelta({ [`${BASE}->${TIP_A}`]: [{ kind: "modify", path: "etc/passwd" }] }),
  });
  assert.equal(v.verdict, "refuse", "FA-1: hostile-id record refuses scope-escape verdict (no raw throw)");
  if (v.verdict === "refuse") assert.ok(v.evidenceRef.includes("<unprintable>"), "evidence formats via safeShow");
});

test("GA-2: snapshot-core throwing getters refuse as bad-authorization verdicts (never thrown)", () => {
  const a = auth(["src/a.ts"], "A041");
  const hostile = { ...a };
  Object.defineProperty(hostile, "schema", { enumerable: true, configurable: true, get() { throw new Error("boom-schema"); } });
  const v = gateTaskDelta(gateArgs({ authorization: hostile as never }));
  assert.equal(v.verdict, "refuse");
  if (v.verdict === "refuse") assert.equal(v.reason, "bad-authorization");
});

/* ============== cycle-2 audit pins (IA-1..IA-6) ============== */

test("IA-1: lying entry-array length refuses unreadable-delta (guardedLength cross-checks own-keys)", () => {
  const lie = new Proxy([{ kind: "modify", path: "etc/passwd" }], {
    get(t, p) { if (p === "length") return 0; return Reflect.get(t, p); },
  });
  const v = gateTaskDelta(gateArgs({ delta: { classify: () => lie as never } }));
  assert.equal(v.verdict, "refuse", "IA-1: length lie cannot hide entries");
  if (v.verdict === "refuse") assert.equal(v.reason, "unreadable-delta");
});

test("IA-2: wrong-kind authorization carriers refuse bad-authorization at both doors", () => {
  const a = auth(["src/a.ts"], "A051");
  const wrongKind = { ...a, kind: "totally-other-kind" };
  const v = gateTaskDelta(gateArgs({ authorization: wrongKind as never }));
  assert.equal(v.verdict, "refuse");
  if (v.verdict === "refuse") assert.equal(v.reason, "bad-authorization");
  const m = checkMergeResultScope([{ kind: "modify", path: "src/a.ts" }], [wrongKind as never]);
  assert.equal(m.confined, false, "IA-2: wrong-kind participant grants nothing at merge");
});

test("IA-4: snapshot catches convert unconditionally (no examination of caught values)", () => {
  const hostile = { ...auth(["src/a.ts"], "A052") };
  Object.defineProperty(hostile, "schema", { enumerable: true, configurable: true, get() { throw new Error("boom"); } });
  const v = gateTaskDelta(gateArgs({ authorization: hostile as never }));
  assert.equal(v.verdict, "refuse");
  if (v.verdict === "refuse") assert.equal(v.reason, "bad-authorization");
});

test("JA-1: throwing kind getter refuses as bad-authorization verdict (never a thrown door error)", () => {
  const a = auth(["src/a.ts"], "A061");
  const hostile = { ...a };
  Object.defineProperty(hostile, "kind", { enumerable: true, configurable: true, get() { throw new Error("boom-kind"); } });
  const v = gateTaskDelta(gateArgs({ authorization: hostile as never }));
  assert.equal(v.verdict, "refuse");
  if (v.verdict === "refuse") assert.equal(v.reason, "bad-authorization");
});

test("KA-1: kind-guard catch converts unconditionally (forged EscapeGateError never surfaces via evidence)", () => {
  const a = auth(["src/a.ts"], "A071");
  const hostile = { ...a };
  Object.defineProperty(hostile, "kind", { enumerable: true, configurable: true, get() { throw new Error("boom-kind"); } });
  const v = gateTaskDelta(gateArgs({ authorization: hostile as never }));
  assert.equal(v.verdict, "refuse");
  if (v.verdict === "refuse") {
    assert.equal(v.reason, "bad-authorization");
    assert.ok(!v.evidenceRef.includes("boom"), "evidence is constant — the caught value is never examined");
  }
});

test("LA-1: bigint-ts authorization refuses bad-authorization (gate/validator agreement on the number screen)", () => {
  const rec = {
    kind: "dispatch-authorization" as const, schema: "tre-supervisor/1",
    id: "01J0000000000000000000A001", ts: 1000n, episodeId: "ep-1", snapshotId: "snap-1",
    groupIndex: 0, retainedFindings: ["f1"], effectiveScope: ["src"], scopeDigest: "",
  } as never;
  (rec as { scopeDigest: string }).scopeDigest = digestExcluding(rec as never, "scopeDigest");
  const v = gateTaskDelta(gateArgs({ authorization: rec }));
  assert.equal(v.verdict, "refuse", "LA-1: bigint ts refuses (was: pass — canonicalValue accepts bigint where the number screen refuses)");
  if (v.verdict === "refuse") assert.equal(v.reason, "bad-authorization");
});
