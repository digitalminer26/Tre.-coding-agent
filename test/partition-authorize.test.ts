/**
 * G5 step 4 — GR-k/GR-d vectors for `src/partition/authorize.ts`
 * (docs/11-orchestrator-schema.md §14.14.5; vector names verbatim
 * from docs/audits/g5-implementation-mapping.md row k). Every
 * fixture names the clause it establishes.
 *
 * Coverage of row k: dispatch-time revalidation drops closed/
 * rejected/held members as SKIP EVENTS (snapshot never rewritten);
 * the RETAINED-SET scope function re-run from the retained set (late
 * wildcard drop NARROWS — dropped paths unauthorized, retained
 * wildcard WIDENS to ["*"]∩authority, either re-appends a fresh
 * authorization — the stale one authorizes nothing); empty-after-
 * drops ⇒ skipped whole (no record); narrowed scope ⇒ refused +
 * needs-owner, never silently widened; `scopeDigest` =
 * tre-scope-digest/1 excluding its own field, bound with the record
 * id; `dispatch-authorization-drop` owner op consumed one-for-one
 * (dangling authorizationId refused — one act, one record); the
 * owner-act payload digest domain separation.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  revalidateAndAuthorize,
  constructDispatchAuthorization,
  verifyScopeDigest,
  validateDispatchAuthorizationRecord,
  authorizationStatus,
  latestAuthorization,
  validateDropConsumption,
  validatePrefixIntegrity,
  dropDispatchAuthorization,
  ownerActPayloadDigest,
  memberDisposition,
  retainedSetScope,
  pathAuthorized,
  AuthorizationArgsError,
  type AuthorizePrefixRecord,
} from "../src/partition/authorize.js";
import type { PartitionRecord } from "../src/findings/records.js";

/* ============================ fixtures ============================= */

/** Conforming ULIDs (first char 0–7, Crockford alphabet, 26 chars). */
const ulid = (seed: string): string =>
  `01J0000000000000000000${seed.padEnd(4, "0").slice(0, 4)}`.slice(0, 26);
const AUTH_ID_A = ulid("A001");
const AUTH_ID_B = ulid("B002");
const AUTH_ID_C = ulid("C003");
const ACT_ID_1 = ulid("D004");
const ACT_ID_2 = ulid("E005");

const filed = (id: string, scopeRefs: string[], route = "code-fix"): AuthorizePrefixRecord => ({
  kind: "audit-finding",
  id,
  ts: 0,
  episodeId: "ep-1",
  route,
  scopeRefs,
});
const closed = (id: string, findingId: string, to = "accepted-fix"): AuthorizePrefixRecord => ({
  kind: "audit-finding-update",
  id,
  ts: 0,
  episodeId: "ep-1",
  findingId,
  to,
});
const held = (id: string, findingId: string): AuthorizePrefixRecord => ({
  kind: "finding-hold",
  id,
  ts: 0,
  episodeId: "ep-1",
  findingId,
});
const heldLift = (id: string, findingId: string): AuthorizePrefixRecord => ({
  kind: "finding-hold-lift",
  id,
  ts: 0,
  episodeId: "ep-1",
  findingId,
});
const authRec = (
  id: string,
  snapshotId: string,
  groupIndex: number,
  retained: string[],
  scope: string[],
): AuthorizePrefixRecord => ({
  kind: "dispatch-authorization",
  id,
  ts: 0,
  episodeId: "ep-1",
  snapshotId,
  groupIndex,
  retainedFindings: retained,
  effectiveScope: scope,
  scopeDigest: "0".repeat(64),
});
const dropAct = (id: string, authorizationId: string): AuthorizePrefixRecord => ({
  kind: "owner-act",
  id,
  ts: 0,
  episodeId: "ep-1",
  op: "dispatch-authorization-drop",
  payload: { authorizationId },
  // GE-4: drop consumption verifies payloadDigest — fixtures mint
  // real digests (a digest-less act is now correctly uncounted).
  payloadDigest: ownerActPayloadDigest("dispatch-authorization-drop", { authorizationId }),
  channel: "tty:x",
  sessionRef: null,
  effectRecordIds: [authorizationId],
});

const snapshot = (id: string, groups: { members: string[]; scope: string[] }[]): PartitionRecord =>
  ({
    kind: "partition",
    id,
    ts: 0,
    episodeId: "ep-1",
    cycle: 4,
    computedOverRecordId: "anchor-1",
    baseCommit: "abc123",
    groups,
  }) as PartitionRecord;

const SNAP = snapshot("snap-1", [
  { members: ["f1", "f2"], scope: ["src/a.ts", "src/b.ts"] },
]);

const AUTH_ARGS = (groupIndex = 0) => ({
  id: AUTH_ID_A,
  ts: 1000,
  episodeId: "ep-1",
  snapshot: SNAP,
  groupIndex,
  authority: { allow: ["src"], deny: [] },
});

const PREFIX_OPEN: AuthorizePrefixRecord[] = [filed("f1", ["src/a.ts"]), filed("f2", ["src/b.ts#L3"])];

/* ===================== revalidation (drops) ========================= */

test("gr-k-empty-group-skipped: empty after drops skips the group whole — NO record", () => {
  const prefix: AuthorizePrefixRecord[] = [
    ...PREFIX_OPEN,
    closed("u1", "f1"),
    closed("u2", "f2", "rejected-refuted"),
  ];
  const res = revalidateAndAuthorize(AUTH_ARGS(), prefix);
  assert.equal(res.outcome, "skipped-whole");
  assert.deepEqual(res.dropped, [
    { findingId: "f1", reason: "closed", dispositionRecordId: "u1" },
    { findingId: "f2", reason: "rejected", dispositionRecordId: "u2" },
  ]);
});

test("dispatch drops a HELD member (skip event) and authorizes the rest", () => {
  const prefix: AuthorizePrefixRecord[] = [...PREFIX_OPEN, held("h1", "f2")];
  const res = revalidateAndAuthorize(AUTH_ARGS(), prefix);
  assert.equal(res.outcome, "authorized");
  assert.deepEqual(res.record.retainedFindings, ["f1"]);
  assert.deepEqual(res.dropped, [{ findingId: "f2", reason: "held", dispositionRecordId: "h1" }]);
});

test("a lifted hold re-dispatches the member (last hold/lift wins, log order)", () => {
  const prefix: AuthorizePrefixRecord[] = [...PREFIX_OPEN, held("h1", "f2"), heldLift("hl1", "f2")];
  const res = revalidateAndAuthorize(AUTH_ARGS(), prefix);
  assert.equal(res.outcome, "authorized");
  assert.deepEqual(res.record.retainedFindings, ["f1", "f2"]);
  assert.deepEqual(res.dropped, []);
});

test("memberDisposition fold: open / closed / rejected / held / ghost", () => {
  assert.deepEqual(memberDisposition(PREFIX_OPEN, "f1"), { state: "open" });
  assert.deepEqual(memberDisposition([...PREFIX_OPEN, closed("u", "f1")], "f1"), {
    state: "closed",
    to: "accepted-fix",
    updateId: "u",
  });
  assert.deepEqual(memberDisposition([...PREFIX_OPEN, held("h", "f1")], "f1"), {
    state: "held",
    holdId: "h",
  });
  assert.deepEqual(memberDisposition(PREFIX_OPEN, "ghost"), { state: "ghost" });
});

test("a ghost member (no filing in the prefix) refuses the dispatch as an integrity fault", () => {
  const prefix: AuthorizePrefixRecord[] = [filed("f1", ["src/a.ts"])]; // f2 missing
  assert.throws(
    () => revalidateAndAuthorize(AUTH_ARGS(), prefix),
    (e: unknown) => e instanceof AuthorizationArgsError && e.code === "member-ghost",
  );
});

/* =================== retained-set scope function ==================== */

test("gr-k-drop-narrows-scope: a late-wildcard drop re-runs the scope function from the retained set", () => {
  const snapW = snapshot("snap-W", [{ members: ["f1", "fW"], scope: ["*"] }]);
  const args = { ...AUTH_ARGS(), snapshot: snapW };
  const prefix: AuthorizePrefixRecord[] = [
    filed("f1", ["src/a.ts"]),
    filed("fW", []), // unscoped member
  ];
  const before = revalidateAndAuthorize(args, prefix);
  assert.equal(before.outcome, "authorized");
  assert.deepEqual(before.record.effectiveScope, ["src"]); // ["*"] ∩ allow src

  // Wildcard member drops (held): the authorization NARROWS to
  // f1's own scope — the wildcard is gone.
  const after = revalidateAndAuthorize({ ...args, id: AUTH_ID_B }, [...prefix, held("hW", "fW")]);
  assert.equal(after.outcome, "authorized");
  assert.notEqual(after.outcome, "skipped-whole");
  if (after.outcome === "authorized") {
    assert.deepEqual(after.record.effectiveScope, ["src/a.ts"]);
    assert.notEqual(after.record.scopeDigest, before.scopeDigest);
  }
});

test("gr-k-retained-wildcard-widens: a retained unscoped member widens to [\"*\"] ∩ authority", () => {
  const snapW = snapshot("snap-W2", [{ members: ["f1", "fW"], scope: ["*"] }]);
  const res = revalidateAndAuthorize({ ...AUTH_ARGS(), snapshot: snapW }, [
    filed("f1", ["src/a.ts"]),
    filed("fW", []),
  ]);
  assert.equal(res.outcome, "authorized");
  // ["*"] ∩ {allow:["src","docs"]} = the allow set itself — NOT a
  // whole-repo grant, and never the accidental empty allowlist.
  const res2 = revalidateAndAuthorize(
    { ...AUTH_ARGS(), snapshot: snapW, authority: { allow: ["docs", "src"], deny: [] } },
    [filed("f1", ["src/a.ts"]), filed("fW", [])],
  );
  assert.equal(res2.outcome, "authorized");
  if (res2.outcome === "authorized") {
    assert.deepEqual(res2.record.effectiveScope, ["docs", "src"]);
  }
  assert.ok(res.outcome === "authorized");
});

test("gr-k-malformed-retained-scope-never-widens: corrupt scopes throw instead of wildcard authorization", () => {
  const snap = snapshot("snap-malformed", [{ members: ["f1", "fW"], scope: ["*"] }]);
  const args = { ...AUTH_ARGS(), snapshot: snap };
  const malformed: unknown[] = [undefined, null, "src/a.ts", {}, [""], ["src/a.ts", ""], [42], Array(1)];
  for (const scopeRefs of malformed) {
    const bad = { ...filed("fW", []), scopeRefs } as AuthorizePrefixRecord;
    assert.throws(
      () => revalidateAndAuthorize(args, [filed("f1", ["src/a.ts"]), bad]),
      (e: unknown) => e instanceof AuthorizationArgsError && e.code === "malformed-scope-refs" && e.message.includes("needs-owner"),
      `scopeRefs ${String(scopeRefs)} must be rejected`,
    );
  }
  const { scopeRefs: _omitted, ...missing } = filed("fW", []);
  assert.throws(
    () => revalidateAndAuthorize(args, [filed("f1", ["src/a.ts"]), missing]),
    (e: unknown) => e instanceof AuthorizationArgsError && e.code === "malformed-scope-refs",
  );
});

test("gr-k-retained-scope-entries-face-the-intake-shape-screen (cycle-4 P1)", () => {
  // Cycle-4 (terra audit P1): the prior non-empty-string screen still
  // admitted shape-valid-looking poison — the wildcard marker "*",
  // globs, `..` paths, and root-canonicalizing spellings. Under the
  // whole-episode authority the entry ["*"] minted effectiveScope
  // ["*"] through a channel the contract reserves for the empty
  // ARRAY. Now validateScopeRefs is the screen: every §14.14.1
  // refusal code fires as malformed-scope-refs.
  const snap = snapshot("snap-shape", [{ members: ["f1", "fW"], scope: ["*"] }]);
  const args = { ...AUTH_ARGS(), snapshot: snap };
  const poison: unknown[] = [["*"], ["src/**"], ["*.ts"], ["../x"], ["src/../../etc"], ["."], ["./"], ["a/.."], ["/abs/path"], ["C:\\x"], ["src\\a.ts"], ["#anchor"]];
  for (const scopeRefs of poison) {
    const bad = { ...filed("fW", []), scopeRefs } as AuthorizePrefixRecord;
    assert.throws(
      () => revalidateAndAuthorize(args, [filed("f1", ["src/a.ts"]), bad]),
      (e: unknown) => e instanceof AuthorizationArgsError && e.code === "malformed-scope-refs",
      `scopeRefs ${JSON.stringify(scopeRefs)} must be rejected`,
    );
    // Even a whole-episode authority cannot legitimize the forged entry.
    assert.throws(
      () =>
        revalidateAndAuthorize({ ...args, authority: { allow: ["*"], deny: [] } }, [
          filed("f1", ["src/a.ts"]),
          bad,
        ]),
      (e: unknown) => e instanceof AuthorizationArgsError && e.code === "malformed-scope-refs",
      `scopeRefs ${JSON.stringify(scopeRefs)} must be rejected under allow:["*"]`,
    );
  }
  // Anchors stay legal (they are documentation, not a license).
  const ok = revalidateAndAuthorize(args, [filed("f1", ["src/a.ts"]), filed("fW", ["src/b.ts#L3"])]);
  assert.equal(ok.outcome, "authorized");
});

test("retainedSetScope: any unscoped contributor yields the wildcard (empty-union trap unreachable)", () => {
  assert.deepEqual(retainedSetScope([[], ["src/a.ts"]]), { wildcard: true, paths: ["*"] });
  assert.deepEqual(retainedSetScope([["src/b.ts"], ["src/a.ts"]]), {
    wildcard: false,
    paths: ["src/a.ts", "src/b.ts"],
  });
});

test("gr-k-dropped-path-touch-is-escape: a dropped member's path is NOT authorized (fail closed)", () => {
  const prefix: AuthorizePrefixRecord[] = [...PREFIX_OPEN, closed("u2", "f2")];
  const res = revalidateAndAuthorize(AUTH_ARGS(), prefix);
  assert.equal(res.outcome, "authorized");
  if (res.outcome !== "authorized") return;
  assert.equal(pathAuthorized(res.record, "src/a.ts"), true); // retained
  assert.equal(pathAuthorized(res.record, "src/b.ts"), false); // dropped member's file
  assert.equal(pathAuthorized(res.record, "src/b.ts#L9"), false); // anchor-stripped, still out
  assert.equal(pathAuthorized(res.record, "src/a.ts/deep/file.ts"), true); // dir subtree covers
  assert.equal(pathAuthorized(res.record, ""), false); // fail-closed
  assert.equal(pathAuthorized(res.record, "src/other.ts"), false); // never granted
});

test("the wildcard authorization covers what the INTERSECTION grants — never the whole repo", () => {
  const snapW = snapshot("snap-W3", [{ members: ["fW"], scope: ["*"] }]);
  const res = revalidateAndAuthorize({ ...AUTH_ARGS(), snapshot: snapW }, [filed("fW", [])]);
  assert.equal(res.outcome, "authorized");
  if (res.outcome === "authorized") {
    // ["*"] ∩ allow:["src"] = ["src"] — the widened EXPLICIT
    // authorization is still bounded by episode authority: in-subtree
    // paths pass, outside paths stay escapes (GR-d: absence of
    // authority is not permission).
    assert.equal(pathAuthorized(res.record, "anything/at/all.ts"), false);
    assert.equal(pathAuthorized(res.record, "src/deep/file.ts"), true);
  }
});

/* ============== needs-owner: never widened, never narrowed ========== */

test("gr-k-narrowed-needs-owner-not-widened: authority not covering the retained scope refuses with the entries named", () => {
  const args = { ...AUTH_ARGS(), authority: { allow: ["lib"], deny: [] } };
  const res = revalidateAndAuthorize(args, PREFIX_OPEN);
  assert.equal(res.outcome, "refused");
  if (res.outcome !== "refused") return;
  assert.equal(res.reason, "scope-unauthorized");
  assert.deepEqual([...(res.unauthorized ?? [])].sort(), ["src/a.ts", "src/b.ts"]);
  assert.deepEqual(res.excluded, []);
});

test("an ok intersection with EXCLUDED allow clauses refuses too (R11-1 reported, never silently vanished)", () => {
  // "./*" is a star-collapse malformed allow: grants nothing, is
  // reported in `excluded` — the caller escalates needs-owner even
  // though the intersection itself was ok.
  const args = { ...AUTH_ARGS(), authority: { allow: ["src", "./*"], deny: [] } };
  const res = revalidateAndAuthorize(args, PREFIX_OPEN);
  assert.equal(res.outcome, "refused");
  if (res.outcome !== "refused") return;
  assert.equal(res.reason, "authority-clauses-excluded");
  assert.ok(res.excluded.includes("./*"));
});

test("a deny nested in the scope refuses (fail closed), never silently trims the denied subtree", () => {
  const args = { ...AUTH_ARGS(), authority: { allow: ["src"], deny: ["src/b.ts"] } };
  const res = revalidateAndAuthorize(args, PREFIX_OPEN);
  assert.equal(res.outcome, "refused");
});

/* ===================== the record + scopeDigest ====================== */

test("gr-f binding: scopeDigest excludes its own field and binds the record id", () => {
  const rec = constructDispatchAuthorization({
    id: AUTH_ID_A,
    ts: 1000,
    episodeId: "ep-1",
    snapshotId: "snap-1",
    groupIndex: 0,
    retainedFindings: ["f1"],
    effectiveScope: ["src/a.ts"],
  });
  assert.equal(verifyScopeDigest(rec), true);
  const replay = JSON.parse(JSON.stringify(rec));
  assert.equal(verifyScopeDigest(replay), true);
  assert.equal(replay.scopeDigest, rec.scopeDigest);
  // Same fields, different id ⇒ different digest (bound with the id).
  const twin = constructDispatchAuthorization({ ...rec, id: AUTH_ID_B });
  assert.notEqual(twin.scopeDigest, rec.scopeDigest);
  // Tampering the effective scope breaks the binding.
  const tampered = { ...rec, effectiveScope: ["src/a.ts", "etc/**"] };
  assert.equal(verifyScopeDigest(tampered), false);
  // Re-materializing the identical record reproduces the digest.
  const same = constructDispatchAuthorization({
    id: AUTH_ID_A,
    ts: 1000,
    episodeId: "ep-1",
    snapshotId: "snap-1",
    groupIndex: 0,
    retainedFindings: ["f1"],
    effectiveScope: ["src/a.ts"],
  });
  assert.equal(same.scopeDigest, rec.scopeDigest);
});

test("construct refuses an empty retained set / empty effective scope (an authorization against nothing)", () => {
  const base = {
    id: AUTH_ID_A,
    ts: 1000,
    episodeId: "ep-1",
    snapshotId: "snap-1",
    groupIndex: 0,
  };
  assert.throws(
    () => constructDispatchAuthorization({ ...base, retainedFindings: [], effectiveScope: ["src"] }),
    (e: unknown) => e instanceof AuthorizationArgsError && e.code === "empty-retained",
  );
  assert.throws(
    () => constructDispatchAuthorization({ ...base, retainedFindings: ["f1"], effectiveScope: [] }),
    (e: unknown) => e instanceof AuthorizationArgsError && e.code === "empty-retained",
  );
});

test("validateDispatchAuthorizationRecord: conforming record passes; wire faults reported, never thrown", () => {
  const rec = constructDispatchAuthorization({
    id: AUTH_ID_A,
    ts: 1000,
    episodeId: "ep-1",
    snapshotId: "snap-1",
    groupIndex: 0,
    retainedFindings: ["f1", "f2"],
    effectiveScope: ["src"],
  });
  assert.deepEqual(validateDispatchAuthorizationRecord(rec), { ok: true, errors: [] });
  // null / non-object never throws (the validatePartitionRecord precedent)
  assert.equal(validateDispatchAuthorizationRecord(null).ok, false);
  assert.equal(validateDispatchAuthorizationRecord([]).ok, false);
  // unknown field
  assert.equal(
    validateDispatchAuthorizationRecord({ ...rec, bogus: 1 }).errors.some((e) => e.includes("bogus")),
    true,
  );
  // forged digest
  assert.equal(
    validateDispatchAuthorizationRecord({ ...rec, scopeDigest: "f".repeat(64) }).errors.some((e) =>
      e.includes("scopeDigest"),
    ),
    true,
  );
  // non-ULID id
  assert.equal(validateDispatchAuthorizationRecord({ ...rec, id: "nope" }).ok, false);
  // duplicate retained ids
  assert.equal(
    validateDispatchAuthorizationRecord({ ...rec, retainedFindings: ["f1", "f1"] }).ok,
    false,
  );
});

/* ============ latest governs / stale authorizes nothing ============= */

test("gr-k-stale-auth-authorizes-nothing: a re-dispatch re-appends and the latest governs", () => {
  const first = authRec(AUTH_ID_A, "snap-1", 0, ["f1", "f2"], ["src"]);
  const second = authRec(AUTH_ID_B, "snap-1", 0, ["f1"], ["src/a.ts"]);
  const prefix = [...PREFIX_OPEN, first, second];
  assert.equal(authorizationStatus(prefix, AUTH_ID_A), "superseded");
  assert.equal(authorizationStatus(prefix, AUTH_ID_B), "governing");
  assert.equal(latestAuthorization(prefix, "snap-1", 0)?.id, AUTH_ID_B);
});

test("authorizationStatus: absent / governing / dropped (drop beats supersede)", () => {
  const a = authRec(AUTH_ID_A, "snap-1", 0, ["f1", "f2"], ["src"]);
  assert.equal(authorizationStatus(PREFIX_OPEN, AUTH_ID_A), "absent");
  assert.equal(authorizationStatus([...PREFIX_OPEN, a], AUTH_ID_A), "governing");
  const dropped = [...PREFIX_OPEN, a, dropAct(ACT_ID_1, AUTH_ID_A)];
  assert.equal(authorizationStatus(dropped, AUTH_ID_A), "dropped");
  // dropped AND superseded ⇒ the owner-stated drop is the stronger fact
  const both = [...dropped, authRec(AUTH_ID_B, "snap-1", 0, ["f1"], ["src/a.ts"])];
  assert.equal(authorizationStatus(both, AUTH_ID_A), "dropped");
  assert.equal(authorizationStatus(both, AUTH_ID_B), "governing");
});

test("different (snapshotId, groupIndex) keys never supersede each other", () => {
  const g0 = authRec(AUTH_ID_A, "snap-1", 0, ["f1", "f2"], ["src"]);
  const g1 = authRec(AUTH_ID_B, "snap-1", 1, ["f3"], ["docs"]);
  const prefix: AuthorizePrefixRecord[] = [...PREFIX_OPEN, g0, g1];
  assert.equal(authorizationStatus(prefix, AUTH_ID_A), "governing");
  assert.equal(authorizationStatus(prefix, AUTH_ID_B), "governing");
});

/* ================ the drop op, consumed one-for-one ================ */

test("dropDispatchAuthorization builds the closed {authorizationId} payload with the domain-separated digest", () => {
  const a = authRec(AUTH_ID_A, "snap-1", 0, ["f1"], ["src"]);
  const prefix = [...PREFIX_OPEN, a];
  const act = dropDispatchAuthorization(
    { id: ACT_ID_1, ts: 2000, episodeId: "ep-1", channel: "tty:/dev/ttys0", sessionRef: null },
    AUTH_ID_A,
    prefix,
  );
  assert.equal(act.kind, "owner-act");
  assert.equal(act.op, "dispatch-authorization-drop");
  assert.deepEqual(act.payload, { authorizationId: AUTH_ID_A });
  assert.deepEqual(act.effectRecordIds, [AUTH_ID_A]);
  // domain separation: "tre-owner-act/1\n" + op + "\n" over canonical payload
  assert.equal(act.payloadDigest, ownerActPayloadDigest("dispatch-authorization-drop", { authorizationId: AUTH_ID_A }));
  // a different op with the same payload digests DIFFERENTLY
  assert.notEqual(act.payloadDigest, ownerActPayloadDigest("finding-hold", { authorizationId: AUTH_ID_A }));
});

test("gr-k-drop-envelope-rejects-prefix-id-reuse-across-record-kinds", () => {
  const a = authRec(AUTH_ID_A, "snap-1", 0, ["f1"], ["src"]);
  const env = { id: ACT_ID_1, ts: 2000, episodeId: "ep-1", channel: "tty:x", sessionRef: null };
  for (const existing of [
    filed(ACT_ID_1, ["src"]),
    authRec(ACT_ID_1, "snap-2", 0, ["f1"], ["src"]),
    dropAct(ACT_ID_1, AUTH_ID_B),
    { kind: "other-kind", id: ACT_ID_1, ts: 0, episodeId: "ep-1" },
  ]) {
    assert.throws(
      () => dropDispatchAuthorization(env, AUTH_ID_A, [a, existing]),
      (e: unknown) => e instanceof AuthorizationArgsError && e.code === "bad-envelope" && e.message.includes("already exists"),
    );
  }
  assert.throws(
    () => dropDispatchAuthorization({ ...env, id: AUTH_ID_A }, AUTH_ID_A, [a]),
    (e: unknown) => e instanceof AuthorizationArgsError && e.code === "bad-envelope",
  );
  assert.equal(dropDispatchAuthorization(env, AUTH_ID_A, [a]).id, ACT_ID_1);
});

test("a drop of a non-existent authorization is refused at the builder — no dangling authorization is ever minted", () => {
  assert.throws(
    () =>
      dropDispatchAuthorization(
        { id: ACT_ID_1, ts: 2000, episodeId: "ep-1", channel: "tty:x", sessionRef: null },
        AUTH_ID_A,
        PREFIX_OPEN, // no authorization record stands
      ),
    (e: unknown) => e instanceof AuthorizationArgsError && e.message.includes("dangling"),
  );
});

test("a second drop of the same authorization is refused at the builder (one-for-one consumption)", () => {
  const a = authRec(AUTH_ID_A, "snap-1", 0, ["f1"], ["src"]);
  const prefix: AuthorizePrefixRecord[] = [...PREFIX_OPEN, a, dropAct(ACT_ID_1, AUTH_ID_A)];
  assert.throws(
    () =>
      dropDispatchAuthorization(
        { id: ACT_ID_2, ts: 2001, episodeId: "ep-1", channel: "tty:x", sessionRef: null },
        AUTH_ID_A,
        prefix,
      ),
    (e: unknown) => e instanceof AuthorizationArgsError && e.message.includes("already consumed"),
  );
});

test("validateDropConsumption screens externally-written logs fail-closed (dangling + double-spend reported)", () => {
  const a = authRec(AUTH_ID_A, "snap-1", 0, ["f1"], ["src"]);
  const b = authRec(AUTH_ID_B, "snap-1", 0, ["f1"], ["src/a.ts"]);
  // clean consumption
  assert.deepEqual(
    validateDropConsumption([...PREFIX_OPEN, a, dropAct(ACT_ID_1, AUTH_ID_A)]),
    { ok: true, errors: [] },
  );
  // dangling (names nothing)
  const dangling = validateDropConsumption([...PREFIX_OPEN, a, dropAct(ACT_ID_1, "00000000000000000000000000")]);
  assert.equal(dangling.ok, false);
  assert.ok(dangling.errors.some((e) => e.includes("dangling")));
  // double-spend
  const dbl = validateDropConsumption([
    ...PREFIX_OPEN,
    a,
    b,
    dropAct(ACT_ID_1, AUTH_ID_A),
    dropAct(ACT_ID_2, AUTH_ID_A),
  ]);
  assert.equal(dbl.ok, false);
  assert.ok(dbl.errors.some((e) => e.includes("already consumed")));
  // malformed payload (authorizationId missing) — the fold tolerates,
  // the checker reports
  const malformed: AuthorizePrefixRecord[] = [
    ...PREFIX_OPEN,
    a,
    { kind: "owner-act", id: ACT_ID_1, ts: 0, episodeId: "ep-1", op: "dispatch-authorization-drop", payload: {} },
  ];
  assert.equal(validateDropConsumption(malformed).ok, false);
});

/* ===================== args screens ================================ */

test("gr-k-envelope-rejects-prefix-id-reuse-and-episode-mismatch", () => {
  for (const existing of [
    authRec(AUTH_ID_A, "snap-1", 0, ["f1"], ["src"]),
    { kind: "other-kind", id: AUTH_ID_A, ts: 0, episodeId: "ep-1" },
  ]) {
    assert.throws(
      () => revalidateAndAuthorize(AUTH_ARGS(), [...PREFIX_OPEN, existing]),
      (e: unknown) => e instanceof AuthorizationArgsError && e.code === "bad-envelope",
    );
  }
  assert.throws(
    () => revalidateAndAuthorize({ ...AUTH_ARGS(), episodeId: "ep-other" }, PREFIX_OPEN),
    (e: unknown) => e instanceof AuthorizationArgsError && e.code === "bad-envelope",
  );
  // Envelope faults are rejected even when the group would be skipped.
  assert.throws(
    () => revalidateAndAuthorize({ ...AUTH_ARGS(), episodeId: "ep-other" }, [...PREFIX_OPEN, closed("u1", "f1"), closed("u2", "f2")]),
    (e: unknown) => e instanceof AuthorizationArgsError && e.code === "bad-envelope",
  );
  // Cycle-4 (terra audit P3): id-collision rides the same screen —
  // checked before folding, so a would-be-skipped group still throws.
  assert.throws(
    () =>
      revalidateAndAuthorize(AUTH_ARGS(), [
        ...PREFIX_OPEN,
        closed("u1", "f1"),
        closed("u2", "f2"),
        authRec(AUTH_ID_A, "snap-1", 0, ["f1"], ["src"]),
      ]),
    (e: unknown) => e instanceof AuthorizationArgsError && e.code === "bad-envelope",
  );
});

/* ===================== prefix integrity (cycle-5) ================== */

test("validatePrefixIntegrity reports every duplicated id (report form, one-for-one precedent)", () => {
  assert.deepEqual(validatePrefixIntegrity(PREFIX_OPEN), { ok: true, errors: [] });
  const dup = validatePrefixIntegrity([
    ...PREFIX_OPEN,
    closed("u1", "f1"),
    held("f2", "f2"), // a hold reusing finding f2's id
    closed("f2-again", "f1"),
  ]);
  assert.equal(dup.ok, false);
  // f2 appears twice (filing + hold); u1 once.
  assert.equal(dup.errors.length, 1);
  assert.ok(dup.errors[0]!.includes('"f2"'));
  assert.ok(dup.errors[0]!.includes("2 times"));
});

test("validatePrefixIntegrity: multiple duplicated ids, triple counts, first-appearance report order (cycle-5 audit)", () => {
  // [A, B, B, A]: both duplicated; reported in first-APPEARANCE order.
  const ab = validatePrefixIntegrity([held("A", "x"), held("B", "y"), held("B", "y2"), held("A", "z")]);
  assert.equal(ab.ok, false);
  assert.equal(ab.errors.length, 2);
  assert.ok(ab.errors[0]!.includes('"A"') && ab.errors[0]!.includes("2 times"));
  assert.ok(ab.errors[1]!.includes('"B"') && ab.errors[1]!.includes("2 times"));
  // Triple: counted in full, reported once.
  const tri = validatePrefixIntegrity([held("T", "a"), held("T", "b"), held("T", "c")]);
  assert.equal(tri.errors.length, 1);
  assert.ok(tri.errors[0]!.includes("3 times"));
});

test("duplicate-id fault and fresh-id collision both refuse; the earlier bad-envelope check takes precedence", () => {
  // Fresh-id collision with the envelope id AND a forked prefix:
  // the envelope screen fires first (existing bad-envelope), both fail closed.
  const forked: AuthorizePrefixRecord[] = [filed("f1", ["src/a.ts"]), filed("f1", ["src/b.ts"]), authRec(AUTH_ID_B, "snap-1", 0, ["f1"], ["src"])];
  assert.throws(
    () => revalidateAndAuthorize({ ...AUTH_ARGS(), id: "f1" }, forked),
    (e: unknown) => e instanceof AuthorizationArgsError && e.code === "bad-envelope",
  );
  // Forked prefix with a fresh id: the duplicate-record-id screen fires.
  assert.throws(
    () => revalidateAndAuthorize({ ...AUTH_ARGS(), id: AUTH_ID_C }, forked),
    (e: unknown) => e instanceof AuthorizationArgsError && e.code === "duplicate-record-id",
  );
});

test("a prefix with duplicate record ids refuses authorization — fail-closed, never a first/last guess (cycle-5 D1/D3)", () => {
  // D1: two filings under one id resolved FIRST-wins in the member
  // fold while latestAuthorization folds LAST-wins — the fork itself
  // is the fault, so no scope decision may be reached.
  const doubleFiled: AuthorizePrefixRecord[] = [filed("f1", ["src/a.ts"]), filed("f1", ["src/b.ts"])];
  assert.throws(
    () => revalidateAndAuthorize(AUTH_ARGS(), doubleFiled),
    (e: unknown) => e instanceof AuthorizationArgsError && e.code === "duplicate-record-id",
  );
  // D3: duplicate authorization ids (the would-be governing pair).
  const dupAuth: AuthorizePrefixRecord[] = [
    ...PREFIX_OPEN,
    authRec(AUTH_ID_B, "snap-1", 0, ["f1"], ["src"]),
    authRec(AUTH_ID_B, "snap-1", 0, ["f1"], ["src/z"]),
  ];
  assert.throws(
    () => revalidateAndAuthorize({ ...AUTH_ARGS(), id: AUTH_ID_C }, dupAuth),
    (e: unknown) => e instanceof AuthorizationArgsError && e.code === "duplicate-record-id",
  );
  // Cross-kind too (an update under a filing's id).
  assert.throws(
    () => revalidateAndAuthorize({ ...AUTH_ARGS(), id: AUTH_ID_C }, [...PREFIX_OPEN, closed("f1", "f2")]),
    (e: unknown) => e instanceof AuthorizationArgsError && e.code === "duplicate-record-id",
  );
  // The screen runs BEFORE the fold: a group that would skip whole
  // still refuses against a forked log.
  assert.throws(
    () =>
      revalidateAndAuthorize(AUTH_ARGS(), [
        filed("f1", ["src/a.ts"]),
        filed("f1", ["src/b.ts"]),
        closed("u1", "f1"),
        closed("u2", "f2"),
      ]),
    (e: unknown) => e instanceof AuthorizationArgsError && e.code === "duplicate-record-id",
  );
});

test("dropDispatchAuthorization refuses to mint against a forked prefix (cycle-5, mirrored)", () => {
  const a = authRec(AUTH_ID_A, "snap-1", 0, ["f1"], ["src"]);
  const forked: AuthorizePrefixRecord[] = [...PREFIX_OPEN, a, closed("f1", "f2")]; // update under f1's id
  assert.throws(
    () =>
      dropDispatchAuthorization(
        { id: ACT_ID_1, ts: 2000, episodeId: "ep-1", channel: "tty:x", sessionRef: null },
        AUTH_ID_A,
        forked,
      ),
    (e: unknown) => e instanceof AuthorizationArgsError && e.code === "duplicate-record-id",
  );
});

test("groupIndex out of range / duplicate member throw as args faults (no record, ever)", () => {
  assert.throws(
    () => revalidateAndAuthorize(AUTH_ARGS(7), PREFIX_OPEN),
    (e: unknown) => e instanceof AuthorizationArgsError && e.code === "group-index-out-of-range",
  );
  const dupSnap = snapshot("snap-dup", [{ members: ["f1", "f1"], scope: ["src/a.ts"] }]);
  assert.throws(
    () => revalidateAndAuthorize({ ...AUTH_ARGS(), snapshot: dupSnap }, PREFIX_OPEN),
    (e: unknown) => e instanceof AuthorizationArgsError && e.code === "duplicate-member",
  );
});

/* ============== round-15c audit finding C-2 ==============
 * ts outside the canonical domain must refuse as the contractual
 * AuthorizationArgsError("non-canonical") — never a raw CanonError
 * out of the builder (the module's "a throw means no record, ever"
 * named-error contract; the declared non-canonical code now has
 * its producer). */

test("round-15c C-2: uncanonicalizable ts refuses non-canonical at every builder; validator agrees", () => {
  const fields = {
    id: AUTH_ID_A, ts: 1e21, episodeId: "ep-1", snapshotId: "snap-1",
    groupIndex: 0, retainedFindings: ["f1"], effectiveScope: ["src"],
  };
  assert.throws(
    () => constructDispatchAuthorization(fields),
    (e: unknown) => e instanceof AuthorizationArgsError && e.code === "non-canonical",
    "constructDispatchAuthorization refuses ts=1e21 as non-canonical (not raw CanonError)",
  );
  assert.throws(
    () => revalidateAndAuthorize({ ...AUTH_ARGS(), ts: 2 ** 53 }, PREFIX_OPEN),
    (e: unknown) => e instanceof AuthorizationArgsError && e.code === "non-canonical",
    "revalidateAndAuthorize refuses ts=2^53 as non-canonical",
  );
  assert.throws(
    () => dropDispatchAuthorization({ id: ACT_ID_1, ts: 1e-7, episodeId: "ep-1", channel: "tty:x", sessionRef: null }, AUTH_ID_A, PREFIX_OPEN),
    (e: unknown) => e instanceof AuthorizationArgsError && e.code === "non-canonical",
    "the drop act builder refuses ts=1e-7 as non-canonical",
  );
  // The never-throws validator door agrees (a record the builder
  // refuses cannot validate either). A genuinely-valid record comes
  // from the builder itself (the authRec fixtures carry no schema).
  const rec = constructDispatchAuthorization({
    id: AUTH_ID_B, ts: 1700, episodeId: "ep-1", snapshotId: "snap-1",
    groupIndex: 0, retainedFindings: ["f1"], effectiveScope: ["src"],
  });
  assert.equal(validateDispatchAuthorizationRecord(rec).ok, true, "non-vacuity: clean record validates");
  assert.equal(validateDispatchAuthorizationRecord({ ...rec, ts: 1e21 }).ok, false, "ts=1e21 refuses at the validator");
});

/* ============== round-15d solo-audit pins (canonical domain, strings + groupIndex) ============== */

test("round-15d: groupIndex outside the canonical domain refuses typed at construct; validator agrees", () => {
  assert.throws(
    () => constructDispatchAuthorization({ id: AUTH_ID_B, ts: 1700, episodeId: "ep-1", snapshotId: "snap-1", groupIndex: 2 ** 53, retainedFindings: ["f1"], effectiveScope: ["src"] }),
    (e: unknown) => e instanceof AuthorizationArgsError && e.code === "non-canonical",
    "groupIndex=2^53 refuses non-canonical (was a raw CanonError escape)",
  );
  const rec = constructDispatchAuthorization({ id: AUTH_ID_C, ts: 1701, episodeId: "ep-1", snapshotId: "snap-1", groupIndex: 0, retainedFindings: ["f1"], effectiveScope: ["src"] });
  assert.equal(validateDispatchAuthorizationRecord(rec).ok, true, "non-vacuity: clean record validates");
  assert.equal(validateDispatchAuthorizationRecord({ ...rec, groupIndex: 2 ** 53 }).ok, false, "validator refuses groupIndex=2^53 at its own screen");
});

test("round-15d: sparse/surrogate retainedFindings + effectiveScope refuse dense-canonical at validator and construct", () => {
  const rec = constructDispatchAuthorization({ id: AUTH_ID_C, ts: 1702, episodeId: "ep-1", snapshotId: "snap-1", groupIndex: 0, retainedFindings: ["f1"], effectiveScope: ["src"] });
  assert.equal(validateDispatchAuthorizationRecord({ ...rec, retainedFindings: new Array(1) }).ok, false, "sparse retainedFindings refuses (Set skipped the hole)");
  assert.equal(validateDispatchAuthorizationRecord({ ...rec, effectiveScope: ["bad\ud800x"] }).ok, false, "surrogate effectiveScope entry refuses");
  assert.equal(validateDispatchAuthorizationRecord({ ...rec, episodeId: "bad\ud800x" }).ok, false, "surrogate episodeId refuses");
  assert.throws(
    () => constructDispatchAuthorization({ id: AUTH_ID_C, ts: 1703, episodeId: "ep-1", snapshotId: "snap-1", groupIndex: 0, retainedFindings: new Array(1) as string[], effectiveScope: ["src"] }),
    (e: unknown) => e instanceof AuthorizationArgsError && (e as AuthorizationArgsError).code === "bad-envelope",
    "sparse retainedFindings refuses at construct",
  );
  assert.throws(
    () => constructDispatchAuthorization({ id: AUTH_ID_C, ts: 1704, episodeId: "bad\ud800x", snapshotId: "snap-1", groupIndex: 0, retainedFindings: ["f1"], effectiveScope: ["src"] }),
    (e: unknown) => e instanceof AuthorizationArgsError && (e as AuthorizationArgsError).code === "bad-envelope",
    "surrogate episodeId refuses at construct (was a raw CanonError at the digest)",
  );
});

/* ============== round-15e solo-audit pins (construct/validator agreement + drop envelope) ============== */

test("round-15e: construct refuses duplicate retainedFindings (was: minted what its validator refuses)", () => {
  assert.throws(
    () => constructDispatchAuthorization({ id: AUTH_ID_C, ts: 1710, episodeId: "ep-1", snapshotId: "snap-1", groupIndex: 0, retainedFindings: ["f1", "f1"], effectiveScope: ["src"] }),
    (e: unknown) => e instanceof AuthorizationArgsError && /duplicate/.test((e as Error).message),
    "duplicate retained ids refuse at construct",
  );
  const rec = constructDispatchAuthorization({ id: AUTH_ID_C, ts: 1711, episodeId: "ep-1", snapshotId: "snap-1", groupIndex: 0, retainedFindings: ["f1"], effectiveScope: ["src"] });
  assert.equal(validateDispatchAuthorizationRecord({ ...rec, retainedFindings: ["f1", "f1"] }).ok, false, "validator agrees");
  assert.equal(validateDispatchAuthorizationRecord({ ...rec, taskId: 123 as never }).ok, false, "numeric taskId refuses at its own screen (was: scopeDigest misdiagnosis)");
  assert.equal(validateDispatchAuthorizationRecord({ ...rec, taskId: "bad\ud800x" }).ok, false, "surrogate taskId refuses");
});

test("round-15e: drop-act envelope screens canonical strings (episodeId/channel/sessionRef)", () => {
  const rec = constructDispatchAuthorization({ id: AUTH_ID_B, ts: 1712, episodeId: "ep-1", snapshotId: "snap-1", groupIndex: 0, retainedFindings: ["f1"], effectiveScope: ["src"] });
  const S = "bad\ud800id";
  for (const env of [
    { id: ACT_ID_1, ts: 1713, episodeId: S, channel: "tty:x", sessionRef: null },
    { id: ACT_ID_2, ts: 1714, episodeId: "ep-1", channel: `tty:${S}`, sessionRef: null },
    { id: ulid("AC16"), ts: 1715, episodeId: "ep-1", channel: "tty:x", sessionRef: S },
    { id: ulid("AC15"), ts: 1716, episodeId: "ep-1", channel: "tty:x", sessionRef: 42 as never },
  ]) {
    assert.throws(
      () => dropDispatchAuthorization(env, AUTH_ID_B, [rec]),
      (e: unknown) => e instanceof AuthorizationArgsError && (e as AuthorizationArgsError).code === "bad-envelope",
      `envelope refuses: ${JSON.stringify(env).slice(0, 60)}`,
    );
  }
});

test("finite FE-3: constructDispatchAuthorization refuses non-array retainedFindings/effectiveScope typed (was raw TypeError)", () => {
  const base = { id: AUTH_ID_C, ts: 1720, episodeId: "ep-1", snapshotId: "snap-1", groupIndex: 0, effectiveScope: ["src"] };
  assert.throws(
    () => constructDispatchAuthorization({ ...base, retainedFindings: "f1" as never }),
    (e: unknown) => e instanceof AuthorizationArgsError && /dense/.test((e as Error).message),
    "string retainedFindings refuses typed",
  );
  assert.throws(
    () => constructDispatchAuthorization({ ...base, retainedFindings: null as never }),
    (e: unknown) => e instanceof AuthorizationArgsError,
    "null retainedFindings refuses typed (was: raw TypeError reading length)",
  );
  assert.throws(
    () => constructDispatchAuthorization({ id: AUTH_ID_C, ts: 1721, episodeId: "ep-1", snapshotId: "snap-1", groupIndex: 0, retainedFindings: ["f1"], effectiveScope: 42 as never }),
    (e: unknown) => e instanceof AuthorizationArgsError,
    "numeric effectiveScope refuses typed",
  );
});

/* ============== finite confirmation pins (GE-1/GE-2/GE-3) ============== */

test("finite GE-1/GE-2: drop door refuses undefined sessionRef and oversize envelope sums typed", () => {
  const rec = constructDispatchAuthorization({ id: AUTH_ID_B, ts: 1720, episodeId: "ep-1", snapshotId: "snap-1", groupIndex: 0, retainedFindings: ["f1"], effectiveScope: ["src"] });
  assert.throws(
    () => dropDispatchAuthorization({ id: ACT_ID_1, ts: 1721, episodeId: "ep-1", channel: "tty:x", sessionRef: undefined as never }, AUTH_ID_B, [rec]),
    (e: unknown) => e instanceof AuthorizationArgsError && /sessionRef/.test((e as Error).message),
    "GE-1: undefined sessionRef refuses typed (was: minted undigestible act)",
  );
  assert.throws(
    () => dropDispatchAuthorization({ id: ACT_ID_2, ts: 1722, episodeId: "e".repeat(600 * 1024), channel: `tty:${"c".repeat(600 * 1024)}`, sessionRef: null }, AUTH_ID_B, [rec]),
    (e: unknown) => e instanceof AuthorizationArgsError && /total-size/.test((e as Error).message),
    "GE-2: envelope sum over cap refuses typed",
  );
  const ok = dropDispatchAuthorization({ id: ulid("AC17"), ts: 1723, episodeId: "ep-1", channel: "tty:x", sessionRef: null }, AUTH_ID_B, [rec]);
  assert.equal(ok.op, "dispatch-authorization-drop", "non-vacuity: clean drop mints");
});

test("finite GE-3: construct total-size overflow refuses typed non-canonical (never raw CanonError)", () => {
  assert.throws(
    () => constructDispatchAuthorization({ id: AUTH_ID_C, ts: 1724, episodeId: "ep-1", snapshotId: "snap-1", groupIndex: 0, retainedFindings: ["f".repeat(600 * 1024)], effectiveScope: ["s".repeat(600 * 1024)] }),
    (e: unknown) => e instanceof AuthorizationArgsError && (e as AuthorizationArgsError).code === "non-canonical",
    "GE-3: oversize totals refuse typed (was: raw CanonError escape)",
  );
});

/* ============== finite confirmation pins (GE-4/GE-5) ============== */

test("finite GE-4: tampered drop digest never consumes (status stays governing; validator reports)", () => {
  const rec = constructDispatchAuthorization({ id: AUTH_ID_B, ts: 1730, episodeId: "ep-1", snapshotId: "snap-1", groupIndex: 0, retainedFindings: ["f1"], effectiveScope: ["src"] });
  const drop = dropDispatchAuthorization({ id: ACT_ID_1, ts: 1731, episodeId: "ep-1", channel: "tty:x", sessionRef: null }, AUTH_ID_B, [rec]);
  const tampered = { ...drop, payloadDigest: "0".repeat(64) };
  assert.equal(authorizationStatus([rec, drop], AUTH_ID_B), "dropped", "control: clean drop drops");
  assert.equal(authorizationStatus([rec, tampered], AUTH_ID_B), "governing", "GE-4: forged drop does not kill the authorization");
  const v = validateDropConsumption([rec, tampered]);
  assert.equal(v.ok, false);
  assert.ok(v.errors.some((e) => /payloadDigest/.test(e)), "validator cites the digest mismatch");
});

test("finite GE-5: authorize mint doors snapshot once (stateful carriers mint the checked value; hostile carriers refuse typed)", () => {
  let reads = 0;
  const evilScope = ["src/a.ts"];
  Object.defineProperty(evilScope, "0", { enumerable: true, configurable: true, get() { reads++; return reads === 1 ? "src/a.ts" : "OTHER.ts"; } });
  const r = constructDispatchAuthorization({ id: AUTH_ID_C, ts: 1732, episodeId: "ep-1", snapshotId: "snap-1", groupIndex: 0, retainedFindings: ["f1"], effectiveScope: evilScope });
  assert.deepEqual(r.effectiveScope, ["src/a.ts"], "GE-5: minted value is the checked value (one-touch)");
  assert.equal(reads, 1, "GE-5: element read exactly once");
  const hostile = { id: AUTH_ID_C, ts: 1733, episodeId: "ep-1", snapshotId: "snap-1", groupIndex: 0, get retainedFindings() { throw new Error("hostile"); }, effectiveScope: ["src"] };
  assert.throws(
    () => constructDispatchAuthorization(hostile as never),
    (e: unknown) => e instanceof AuthorizationArgsError && /unreadable/.test((e as Error).message),
    "GE-5: throwing getter refuses typed (was: raw Error escape)",
  );
  assert.throws(
    () => revalidateAndAuthorize(null as never, []),
    (e: unknown) => e instanceof AuthorizationArgsError,
    "GE-5: null args refuse typed (was: raw TypeError)",
  );
});

test("finite HE-1: revalidateAndAuthorize fences the prefix carrier (typed refusal, never raw TypeError)", () => {
  const snap = snapshot("snap-he1", [{ members: ["f1"], scope: ["src/a.ts"] }]);
  const args = { ...AUTH_ARGS(), snapshot: snap };
  for (const bad of [null, undefined, "x", 42] as never[]) {
    assert.throws(
      () => revalidateAndAuthorize(args, bad),
      (e: unknown) => e instanceof AuthorizationArgsError,
      `non-array prefix refuses typed: ${String(bad)}`,
    );
  }
  assert.throws(
    () => revalidateAndAuthorize(args, [null] as never),
    (e: unknown) => e instanceof AuthorizationArgsError && /non-record/.test((e as Error).message),
    "null entry refuses typed",
  );
  const ok = revalidateAndAuthorize(args, PREFIX_OPEN);
  assert.equal(ok.outcome, "authorized", "non-vacuity: clean prefix authorizes");
});

test("finite HE-2: drop authorizationId screened as a payload field (surrogate/numeric refuse typed, never raw CanonError)", () => {
  const rec = constructDispatchAuthorization({ id: AUTH_ID_B, ts: 1740, episodeId: "ep-1", snapshotId: "snap-1", groupIndex: 0, retainedFindings: ["f1"], effectiveScope: ["src"] });
  const env = { id: ACT_ID_1, ts: 1741, episodeId: "ep-1", channel: "tty:x", sessionRef: null };
  assert.throws(
    () => dropDispatchAuthorization(env, "bad\ud800id", [rec]),
    (e: unknown) => e instanceof AuthorizationArgsError && /authorizationId/.test((e as Error).message),
    "HE-2: surrogate authorizationId refuses typed (was: raw CanonError at payload digest)",
  );
  assert.throws(
    () => dropDispatchAuthorization(env, 42 as never, [rec]),
    (e: unknown) => e instanceof AuthorizationArgsError,
    "HE-2: numeric authorizationId refuses typed (was: dead mint)",
  );
  const ok = dropDispatchAuthorization(env, AUTH_ID_B, [rec]);
  assert.equal(ok.op, "dispatch-authorization-drop", "non-vacuity: clean drop mints");
});

test("finite HE-3: drop consumption refuses non-canonical envelopes (ts/sessionRef/effectRecordIds)", () => {
  const rec = constructDispatchAuthorization({ id: AUTH_ID_B, ts: 1750, episodeId: "ep-1", snapshotId: "snap-1", groupIndex: 0, retainedFindings: ["f1"], effectiveScope: ["src"] });
  const drop = dropDispatchAuthorization({ id: ACT_ID_1, ts: 1751, episodeId: "ep-1", channel: "tty:x", sessionRef: null }, AUTH_ID_B, [rec]);
  assert.equal(authorizationStatus([rec, drop], AUTH_ID_B), "dropped", "control: clean drop drops");
  for (const bad of [{ ...drop, ts: 1e21 }, { ...drop, sessionRef: "bad\ud800id" }, { ...drop, effectRecordIds: undefined }]) {
    assert.equal(authorizationStatus([rec, bad], AUTH_ID_B), "governing", `non-canonical envelope never drops: ${String(bad.ts)}`);
    assert.equal(validateDropConsumption([rec, bad]).ok, false, "validator refuses too");
  }
});

/* ============== finite HE pins (authorize carrier fences) ============== */

test("finite HE: authorize readers/validators fence carriers typed (no raw escapes)", () => {
  assert.equal(verifyScopeDigest(null as never), false, "verifyScopeDigest(null) = false, never throw");
  assert.equal(pathAuthorized(null as never, "src/a.ts"), false, "pathAuthorized(null) = false");
  assert.equal(authorizationStatus(null as never, AUTH_ID_A), "absent", "status(null prefix) = absent");
  assert.equal(latestAuthorization(null as never, "snap-1", 0), null, "latest(null prefix) = null");
  assert.equal(validateDropConsumption("x" as never).ok, false, "string prefix refuses (not vacuous-ok)");
  assert.equal(validateDropConsumption(null as never).ok, false, "null prefix refuses");
  assert.throws(
    () => dropDispatchAuthorization({ id: ACT_ID_1, ts: 1760, episodeId: "ep-1", channel: "tty:x", sessionRef: null }, AUTH_ID_B, null as never),
    (e: unknown) => e instanceof AuthorizationArgsError,
    "drop null prefix refuses typed",
  );
});

test("finite HE: revalidate fences nested snapshot carrier + translates authority refusals typed", () => {
  const snap = snapshot("snap-he", [{ members: ["f1"], scope: ["src/a.ts"] }]);
  assert.throws(
    () => revalidateAndAuthorize({ ...AUTH_ARGS(), snapshot: { ...snap, groups: null } as never }, PREFIX_OPEN),
    (e: unknown) => e instanceof AuthorizationArgsError && /groups/.test((e as Error).message),
    "null groups refuses typed (was: raw TypeError)",
  );
  assert.throws(
    () => revalidateAndAuthorize({ ...AUTH_ARGS(), snapshot: snap, authority: 42 as never }, PREFIX_OPEN),
    (e: unknown) => e instanceof AuthorizationArgsError && /authority carrier refused/.test((e as Error).message),
    "garbage authority refuses typed AuthorizationArgsError (was: ScopeCarrierRefusalError leak)",
  );
  const ok = revalidateAndAuthorize({ ...AUTH_ARGS(), snapshot: snap }, PREFIX_OPEN);
  assert.equal(ok.outcome, "authorized", "non-vacuity: clean revalidate authorizes");
});
