/**
 * Cycle-22 terra round-6 regression pins (audit findings F1–F4 on the
 * round-5 fixes). Each test reproduces the audit's exact attack and
 * asserts the fail-closed outcome.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { computeMembership, buildPartitionRecord, appendWaveStart, recomputeForReplay, WaveStartOutcomeUnknownError, WaveStartCarrierRefusalError, WaveStartArgsError } from "../src/partition/snapshot.js";
import { validateScopeRefs } from "../src/partition/scope.js";

test("R6-F1: a stateful finding id is read once — no closure/membership split across passes", () => {
  let n = 0;
  const finding = {
    kind: "audit-finding",
    get id() { return ++n <= 1 ? "A" : "B"; },
    route: "code-fix",
    scopeRefs: ["src/a"],
    affectedNorm: null,
  };
  const update = { kind: "audit-finding-update", id: "u1", findingId: "A", to: "accepted-fix" };
  const m = computeMembership([finding as never, update as never]);
  assert.equal(n, 1, "the id getter is read exactly once per record");
  // the closure is decided from the same snapshot that decides membership:
  // "A" is closed, so the record is excluded under "A", never membered as "B"
  assert.deepEqual(m.memberIds, [], "no member under a second identity");
  assert.deepEqual(m.excluded, [{ id: "A", reason: "closed" }]);
  assert.deepEqual(m.malformed, []);
});

test("R6-F2: a Proxy-wrapped scope array is refused whatever its traps answer", () => {
  const a: string[] = [];
  a[1] = "secret";
  const hidden = new Proxy(a, {
    ownKeys: () => ["length"],
    get: (t, k, r) => (k === "length" ? 0 : Reflect.get(t, k, r)),
  });
  const r = validateScopeRefs(hidden);
  assert.equal(r.ok, false, "a proxy carrier is never an accepted (possibly empty) scope");
  // a native array with the same content is still accepted
  assert.deepEqual(validateScopeRefs(["src/a"]), { ok: true, refs: ["src/a"] });
});

test("R6-F3: an error NAME cannot spoof a pass-through class", () => {
  const forged = new TypeError("hostile");
  forged.name = "S5LockBusyError";
  assert.throws(
    () => appendWaveStart({ appendUnit: () => { throw forged; } } as never, {} as never),
    (e: unknown) => e instanceof WaveStartOutcomeUnknownError,
    "a spoofed S5 name is not a transport decision — it is outcome-unknown",
  );
});

test("R6-F4: an invocation throw is outcome-unknown, never 'nothing appended'", () => {
  let wrote = false;
  assert.throws(
    () => appendWaveStart({ appendUnit: () => { wrote = true; throw new TypeError("after write"); } } as never, {} as never),
    (e: unknown) => e instanceof WaveStartOutcomeUnknownError,
  );
  assert.equal(wrote, true);
});

test("R6-F4: an acquisition throw (getter) is the definite refusal", () => {
  assert.throws(
    () => appendWaveStart({ get appendUnit(): never { throw new Error("g"); } } as never, {} as never),
    (e: unknown) => e instanceof WaveStartCarrierRefusalError,
  );
});

test("R8-F3: the definite acquisition refusal says WHAT failed (getter threw vs. not a function)", () => {
  // The old message always claimed the getter threw even for a plain
  // non-function member — misleading forensics on a hostile seam.
  let getterMsg = "";
  try {
    appendWaveStart({ get appendUnit(): never { throw new Error("g"); } } as never, {} as never);
  } catch (e) { getterMsg = (e as Error).message; }
  assert.match(getterMsg, /appendUnit getter threw/, "a throwing getter says the getter threw");
  assert.doesNotMatch(getterMsg, /not a function/);
  let nonFnMsg = "";
  try {
    appendWaveStart({ appendUnit: 42 } as never, {} as never);
  } catch (e) { nonFnMsg = (e as Error).message; }
  assert.match(nonFnMsg, /not a function/, "a non-function member says the member is not a function");
  assert.doesNotMatch(nonFnMsg, /getter threw/);
});

test("R7-F1: groups come from the screened snapshot — a validate-narrow/group-empty getter cannot widen to wildcard", () => {
  let reads = 0;
  const f = {
    kind: "audit-finding",
    id: "f1",
    route: "code-fix",
    get scopeRefs() { return ++reads === 1 ? ["src/a"] : []; },
    affectedNorm: null,
  };
  const built = buildPartitionRecord(
    { episodeId: "e1", cycle: 1, baseCommit: "abc", id: "p1", ts: 1 } as never,
    [f as never],
    "f1",
  );
  assert.deepEqual(built.record.groups, [{ members: ["f1"], scope: ["src/a"] }], "the validated narrow scope is what groups");
  assert.notDeepEqual(built.record.groups, [{ members: ["f1"], scope: ["*"] }]);
});

test("R7-F2: a fault found before a later trap survives the trap", () => {
  const bad = { kind: "audit-finding-update", id: "u", findingId: "ghost", to: "accepted-fix" };
  const trap = { kind: "audit-finding", id: "x", get route(): never { throw new Error("trap"); } };
  const m = computeMembership([bad as never, trap as never]);
  assert.ok(m.malformed.some((x) => x.id === "u" && x.reason === "ghost-finding-id"), "the ghost-update fault is kept");
  assert.ok(m.malformed.some((x) => x.reason === "unreadable-carrier"), "the trap is reported too");
  assert.deepEqual(m.memberIds, [], "a trapped scan yields no members");
});

test("R7-F3: a typed error thrown AFTER the seam was invoked is outcome-unknown, never a clean refusal", () => {
  let wrote = false;
  assert.throws(
    () => appendWaveStart({ appendUnit: () => { wrote = true; throw new WaveStartArgsError("post-write"); } } as never, {} as never),
    (e: unknown) => e instanceof WaveStartOutcomeUnknownError && (e as Error & { cause?: unknown }).cause instanceof WaveStartArgsError,
  );
  assert.equal(wrote, true);
});

// cycle-22 terra round-8 (owner Decision 3a): REPLAY derives groups from the
// screened single-read inputs computeMembership captured (memberInputs) — it
// never re-reads `scopeRefs` off the live carrier. Mechanically: exactly ONE
// scopeRefs read per finding per recomputeForReplay call (the membership
// scan); the old `byId`/`groupables` stage was a second read, re-exposing
// every flip/trap getter to the derivation after screening.
test("R8-F1: replay reads each finding carrier exactly once — derivation comes from the screened snapshot", () => {
  let reads = 0;
  const f = {
    kind: "audit-finding", id: "f1", route: "code-fix",
    get scopeRefs() { reads++; return ["src/a"]; },
    affectedNorm: null,
  };
  const built = buildPartitionRecord(
    { episodeId: "e1", cycle: 1, baseCommit: "abc", id: "p1", ts: 1 } as never,
    [f as never], "f1",
  );
  reads = 0; // count ONLY the replay call
  const res = recomputeForReplay(built.record, [f as never, built.record as never], { requirePredecessor: false });
  assert.equal(res.ok, true, "a stable carrier replays clean");
  assert.equal(reads, 1, "replay performs ONE carrier read per finding (screen = derivation; the old second read is gone)");
  assert.deepEqual(res.derivedGroups, [{ members: ["f1"], scope: ["src/a"] }], "groups derive from the screened value");
});
