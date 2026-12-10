/**
 * G5 step 5 — GR-i vectors for `src/partition/escapes.ts`
 * (docs/11-orchestrator-schema.md §14.14.4; vector names verbatim
 * from docs/audits/g5-implementation-mapping.md row i:321/:460).
 * Every fixture names the clause it establishes.
 *
 * Coverage of row i: durable escape event shape door; EPISODE-GLOBAL
 * open-escape obligation (v6 c4-B3 — cycle 1's escape still blocks
 * cycle 3, the v5 counterexample); resolution matching refused at
 * intake (escapeId exists+unresolved, taskId/authId EQUALITY, tty:
 * owner authority — never a bare non-null check); the two DISTINCT
 * shapes with TWO DISTINCT validators (resolution record with
 * taskId/authId vs waiver record WITHOUT them — cycle-0 finding 5);
 * states open/resolved/waived replay-derived, one forward
 * consumption per escape; waiver ≠ resolution (C20-F1 pair: a valid
 * waiver lifts FUTURE blocking while the own round stays unclean
 * forever under BOTH); consumption one-for-one with the §14.10.3
 * owner act (record-without-act / act reused / noteDigest
 * mismatch / noteDigest-null-binds-only-empty-note); disproven
 * authority recomputes state to `open` for later boundaries with the
 * fault REPORT handed to the shared §14.12.3 machinery (G3 owns the
 * lifecycle — no mutation here); blocks CLEAN closure, not boundary
 * existence (no deadlock).
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  validateEscapeRecord,
  validateResolution,
  validateWaiver,
  foldEscapeStates,
  boundaryNeedsOwner,
  escapeObligationPending,
  boundaryVerdict,
  roundUncleanForever,
  validateEscapeActConsumption,
  ownerActDigestValid,
  authorityRecompute,
  buildEscapeEvent,
  buildResolutionRecord,
  buildWaiverRecord,
  constructResolutionAct,
  constructWaiverAct,
  isOwnerAuthorityShape,
  isEscapeDecision,
  ownerIdentityAssuranceCheck,
  EscapeArgsError,
  type EscapePrefixRecord,
} from "../src/partition/escapes.js";
import { digestOf, CanonError } from "../src/partition/canon.js";
import { ownerActPayloadDigest } from "../src/partition/authorize.js";
import { ENVELOPE_SCHEMA, ESCAPE_DECISION_CLOSED_SET } from "../src/findings/records.js";

/* ============================ fixtures ============================= */

/** Conforming ULIDs (first char 0–7, Crockford alphabet, 26 chars)
 * — same helper shape as partition-authorize.test.ts. */
const ulid = (seed: string): string =>
  `01J0000000000000000000${seed.padEnd(4, "0").slice(0, 4)}`.slice(0, 26);

const EP = "ep-1";
const ESC1 = ulid("E5C1"); // escape event, cycle 1
const ESC2 = ulid("E5C2"); // second escape event
const RES1 = ulid("R351"); // resolution record for ESC1
const RES2 = ulid("R352"); // resolution record for ESC2
const WVR1 = ulid("W41V1"); // waiver record
const ACT_R1 = ulid("AC71"); // act consuming RES1
const ACT_R2 = ulid("AC72"); // act consuming RES2
const ACT_W1 = ulid("AC7W1"); // act consuming WVR1

const TTY = "tty:/dev/console";
const TASK_A = "01TASKAAAAAAAAAAAAAAAA0";
const AUTH_A = ulid("AU7H1");

/** audit-5c4 F-V1: the verdict APIs now require POSITIVE
 * owner-identity assurance for a CONSUMPTION (docs/11:11016 "the
 * authority is the episode owner's (§14.7)"). Fixture: verified
 * intake identity for the TTY owner — supplied to the verdict calls
 * that establish non-blocking-after-consumption (the pre-F-V1
 * versions of those assertions were the confirmed fail-open and are
 * documented in the audit status file). */
const OI = { ownerIdentity: { authority: TTY, channelIsCharacterDevice: true } } as const;

/** The clause-shaped minimal prefix: one escape event at cycle 1. */
const escapeAtCycle1 = (): EscapePrefixRecord[] => [
  {
    kind: "scope-escape",
    schema: ENVELOPE_SCHEMA,
    id: ESC1,
    ts: 100,
    episodeId: EP,
    cycle: 1,
    taskId: TASK_A,
    authId: AUTH_A,
    paths: ["../outside/x.ts"],
    evidenceRef: "diff:cycle1#hunks-out-of-scope",
  },
];

/** A well-formed resolution record matching ESC1. */
const resolutionRecord = (over: Partial<EscapePrefixRecord> = {}): EscapePrefixRecord => ({
  kind: "scope-escape-resolution",
  schema: ENVELOPE_SCHEMA,
  id: RES1,
  ts: 200,
  episodeId: EP,
  escapeId: ESC1,
  taskId: TASK_A,
  decision: "accepted-widen",
  authId: AUTH_A,
  authority: TTY,
  note: "owner widened scope for the vendored header",
  ...over,
});

/** A well-formed waiver record (§14.14.4: {escapeId, authority}
 * exactly — NO taskId/authId). */
const waiverRecord = (over: Partial<EscapePrefixRecord> = {}): EscapePrefixRecord => ({
  kind: "scope-escape-waiver",
  schema: ENVELOPE_SCHEMA,
  id: WVR1,
  ts: 210,
  episodeId: EP,
  escapeId: ESC1,
  authority: TTY,
  ...over,
});

/** The §14.10.3 owner act consuming a resolution record
 * (payload field-for-field with the record; noteDigest binds the
 * note's bytes). */
const resolutionAct = (
  rec: EscapePrefixRecord,
  actId: string,
  over: { payload?: Record<string, unknown>; effectRecordIds?: readonly string[]; digest?: (op: string, p: unknown) => string } = {},
): EscapePrefixRecord => {
  const payload =
    over.payload ??
    {
      escapeId: rec.escapeId,
      taskId: rec.taskId,
      decision: rec.decision,
      authId: rec.authId,
      noteDigest: digestOf(String(rec.note)),
    };
  const op = "scope-escape-resolution";
  return {
    kind: "owner-act",
    schema: ENVELOPE_SCHEMA,
    id: actId,
    ts: (rec.ts ?? 0) + 1,
    episodeId: EP,
    op,
    payload,
    payloadDigest: (over.digest ?? ownerActPayloadDigest)(op, payload),
    channel: TTY,
    sessionRef: null,
    effectRecordIds: over.effectRecordIds ?? [String(rec.id)],
  };
};

/** The §14.10.3 owner act consuming a waiver record (payload
 * {escapeId} exactly). */
const waiverAct = (rec: EscapePrefixRecord, actId: string): EscapePrefixRecord => {
  const payload = { escapeId: rec.escapeId };
  return {
    kind: "owner-act",
    schema: ENVELOPE_SCHEMA,
    id: actId,
    ts: (rec.ts ?? 0) + 1,
    episodeId: EP,
    op: "scope-escape-waiver",
    payload,
    payloadDigest: ownerActPayloadDigest("scope-escape-waiver", payload),
    channel: TTY,
    sessionRef: null,
    effectRecordIds: [String(rec.id)],
  };
};

/* ==================== shape doors (both kinds) ====================== */

test("gr-i escape event shape door: the clause-shaped record passes, each field violation refused", () => {
  const esc = escapeAtCycle1()[0];
  assert.deepEqual(validateEscapeRecord(esc), { ok: true, errors: [] });
  // paths are OBSERVED out-of-scope paths (evidence): the door
  // requires them non-empty, but does not demand scope-canonicality.
  assert.equal(validateEscapeRecord({ ...esc, paths: [] }).ok, false);
  assert.equal(validateEscapeRecord({ ...esc, authId: "" }).ok, false);
  assert.equal(validateEscapeRecord({ ...esc, cycle: -1 }).ok, false);
  assert.equal(validateEscapeRecord({ ...esc, ghostField: 1 }).ok, false);
  assert.equal(validateEscapeRecord(null).ok, false);
});

test("gr-i owner authority is NOT a bare non-null check (cycle-1 terra F3)", () => {
  assert.equal(isOwnerAuthorityShape(TTY), true);
  assert.equal(isOwnerAuthorityShape(""), false);
  assert.equal(isOwnerAuthorityShape("tty:"), false); // prefix alone is not an authority
  assert.equal(isOwnerAuthorityShape("https://owner.example"), false); // non-tty never matches
  assert.equal(isOwnerAuthorityShape(null), false);
  assert.deepEqual([...ESCAPE_DECISION_CLOSED_SET], ["accepted-widen", "reverted", "rescoped"]);
  assert.equal(isEscapeDecision("accepted-widen"), true);
  assert.equal(isEscapeDecision("force-push"), false);
});

/* ================= episode-global obligation (v6 c4-B3) ============ */

test("gr-i-global-until-resolved: cycle 1's escape still blocks cycle 3 (the v5 counterexample)", () => {
  // A clean-looking cycle-3 prefix (no escape of its own) does NOT
  // outlive the unresolved cycle-1 escape — the v5 wording "of this
  // cycle" let it vanish by cycle 3.
  const prefix = escapeAtCycle1();
  assert.equal(boundaryNeedsOwner(prefix, EP), true);
  const v = boundaryVerdict(prefix, EP);
  assert.equal(v.needsOwner, true);
  assert.equal(v.cleanCloseAllowed, false);
  assert.deepEqual(v.openEscapeIds, [ESC1]);

  // A VALID resolution (record + act pair) lifts the obligation for
  // LATER boundaries: a later clean prefix no longer needs-owner.
  // audit-5c4 F-V1: the verdict gate now requires POSITIVE
  // owner-identity assurance for a consumption (docs/11:11016) —
  // the pre-F-V1 calls without `ownerIdentity` returned clean
  // (the confirmed fail-open; now vectorized in
  // gr-i audit-5c4 F-V1). With verified intake identity the
  // clause's own lifting semantics stand.
  const rec = resolutionRecord();
  const resolved = [...prefix, rec, resolutionAct(rec, ACT_R1)];
  assert.equal(boundaryNeedsOwner(resolved, EP, OI), false);
  assert.equal(boundaryVerdict(resolved, EP, OI).cleanCloseAllowed, true);

  // Other episodes are unaffected (episode-scoped fold).
  assert.equal(boundaryNeedsOwner(prefix, "ep-other"), false);
});

/* =================== own-round rule (permanent) ===================== */

test("gr-i-own-round-forever-unclean: resolution lifts later blocking, never rewrites the escape's own round", () => {
  const rec = resolutionRecord();
  const resolved = [...escapeAtCycle1(), rec, resolutionAct(rec, ACT_R1)];
  assert.equal(roundUncleanForever(resolved, EP, 1), true, "cycle 1 stays unclean forever after resolution");
  assert.equal(roundUncleanForever(resolved, EP, 2), false, "a cycle with no escape event is not flagged");
  assert.equal(roundUncleanForever(escapeAtCycle1(), EP, 1), true, "even while open the own round is unclean");
});

test("gr-i cycle-10 terra: roundUncleanForever never throws on a hostile record getter and an unreadable field never 'proves' a clean own-round (fail-closed TRUE)", () => {
  // Pre-fix (cfcc415): the predicate dereferenced r.kind / r.cycle
  // directly — a throwing getter escaped the API as a thrown value
  // (never-throw violation) and an unreadable episodeId silently
  // degraded to non-match (fail-open absence claim).
  for (const field of ["kind", "episodeId", "cycle"] as const) {
    const rec: Record<string, unknown> = { id: "r1", kind: "scope-escape", episodeId: EP };
    Object.defineProperty(rec, field, { get() { throw Symbol("x"); } });
    // A throwing getter on ANY scanned field: no throw out, and the
    // candidate cannot be dismissed -> conservative TRUE.
    assert.equal(
      roundUncleanForever([rec] as unknown as EscapePrefixRecord[], EP, 1),
      true,
      `throwing ${field} getter: never throws, reports the conservative TRUE`,
    );
  }
  // A non-matching kind with an unreadable cycle: still not a
  // scope-escape event for this episode/cycle -> false is provable.
  const other: Record<string, unknown> = { id: "r2", kind: "audit-finding", episodeId: EP };
  Object.defineProperty(other, "cycle", { get() { throw new Error("nope"); } });
  assert.equal(
    roundUncleanForever([other] as unknown as EscapePrefixRecord[], EP, 1),
    false,
    "a proven non-escape record is unaffected by its unreadable cycle",
  );
  // An escape record whose cycle is unreadable: cannot disprove the
  // event for the queried cycle -> conservative TRUE.
  const esc: Record<string, unknown> = { ...escapeAtCycle1()[0] };
  Object.defineProperty(esc, "cycle", { get() { throw new Error("nope"); } });
  assert.equal(
    roundUncleanForever([esc] as unknown as EscapePrefixRecord[], EP, 1),
    true,
    "unreadable cycle on a scope-escape candidate is never absence evidence",
  );
});

/* ================= resolution matching (intake refusal) ============= */

test("gr-i-resolution-mismatch-refused-at-intake: every clause mismatch is a named refusal", () => {
  const prefix = escapeAtCycle1();
  // well-formed passes
  const ok = resolutionRecord();
  assert.deepEqual(validateResolution(ok, [...prefix, ok]), { ok: true, errors: [] });

  // taskId not EQUAL to the escape record's
  const badTask = validateResolution(resolutionRecord({ taskId: "01TASKBBBBBBBBBBBBBBBBB0" }), prefix);
  assert.equal(badTask.ok, false);
  assert.match(badTask.errors.join("|"), /taskId .* != the escape record's/);

  // authId not EQUAL
  const badAuth = validateResolution(resolutionRecord({ authId: ulid("AU999") }), prefix);
  assert.equal(badAuth.ok, false);
  assert.match(badAuth.errors.join("|"), /authId .* != the escape record's/);

  // escapeId names nothing
  const ghost = validateResolution(resolutionRecord({ escapeId: ulid("GHOST") }), prefix);
  assert.equal(ghost.ok, false);
  assert.match(ghost.errors.join("|"), /names no scope-escape record/);

  // a consumed escape cannot be consumed twice (one act, one record)
  const rec = resolutionRecord();
  const consumed = [...prefix, rec, resolutionAct(rec, ACT_R1)];
  const again = resolutionRecord({ id: RES2, ts: 300 });
  const dup = validateResolution(again, consumed);
  assert.equal(dup.ok, false);
  assert.match(dup.errors.join("|"), /not open at this line/);

  // authority is the episode owner's (§14.7): non-tty refused even though non-null (F3)
  const badAuthority = validateResolution(resolutionRecord({ authority: "ci-bot:merge-gate" }), prefix);
  assert.equal(badAuthority.ok, false);
  assert.match(badAuthority.errors.join("|"), /not a tty: owner authority/);

  // decision outside the closed enum refused
  const badDecision = validateResolution(resolutionRecord({ decision: "ship-it" }), prefix);
  assert.equal(badDecision.ok, false);
});

/* ==================== two shapes, two validators ==================== */

test("gr-i-waiver-distinct-from-resolution: C20-F1 pair — a valid waiver lifts FUTURE blocking while the OWN round stays unclean forever", () => {
  const prefix = escapeAtCycle1();
  const wv = waiverRecord();
  const waived = [...prefix, wv, waiverAct(wv, ACT_W1)];

  // fold: ESC1 lands in the DISTINCT state "waived" (factually
  // unresolved, non-blocking) — not "resolved".
  const fold = foldEscapeStates(waived, EP);
  assert.equal(fold.escapes.length, 1);
  assert.equal(fold.escapes[0]!.state, "waived");
  assert.equal(fold.escapes[0]!.resolvedBy, null);
  assert.equal(fold.escapes[0]!.waivedBy, WVR1);
  assert.deepEqual(fold.open.map((e) => e.escapeId), []);

  // FIRST half of the pair: after the valid waiver, the NEXT
  // boundary does NOT carry needs-owner from the waived escape —
  // an implementation treating `waived` as blocking (the pre-fold
  // "until a valid resolution" reading) fails here.
  // audit-5c4 F-V1: with VERIFIED owner identity (docs/11:11016);
  // the pre-F-V1 calls without `ownerIdentity` closed clean on an
  // unverified identity — the confirmed fail-open, now vectorized
  // in gr-i audit-5c4 F-V1.
  assert.equal(boundaryNeedsOwner(waived, EP, OI), false);
  assert.equal(boundaryVerdict(waived, EP, OI).cleanCloseAllowed, true);

  // SECOND half: the escape's OWN round's verdict stays unclean
  // forever under the waiver too (docs/11:11033).
  assert.equal(roundUncleanForever(waived, EP, 1), true);

  // resolved is also distinct from waived (both non-blocking,
  // different facts).
  const rec = resolutionRecord();
  const resolved = [...prefix, rec, resolutionAct(rec, ACT_R1)];
  assert.equal(foldEscapeStates(resolved, EP).escapes[0]!.state, "resolved");
});

test("gr-i-waiver-validates-without-taskid: the clause-shaped waiver passes; a taskId-bearing waiver is malformed (finding 5)", () => {
  const prefix = escapeAtCycle1();
  const wv = waiverRecord();
  // The well-formed waiver act per §14.14.4 validates clean — a
  // validator that required taskId/authId would make every valid
  // waiver malformed.
  assert.deepEqual(validateWaiver(wv, [...prefix, wv]), { ok: true, errors: [] });
  // A taskId- or authId-bearing waiver IS malformed (any value,
  // even explicit null — the waiver has no such field).
  const withTask = validateWaiver({ ...wv, taskId: TASK_A } as EscapePrefixRecord, prefix);
  assert.equal(withTask.ok, false);
  assert.match(withTask.errors.join("|"), /unknown top-level field "taskId"/);
  const withAuthNull = validateWaiver({ ...wv, authId: null } as unknown as EscapePrefixRecord, prefix);
  assert.equal(withAuthNull.ok, false);
  assert.match(withAuthNull.errors.join("|"), /unknown top-level field "authId"/);
  // waiver matching is escapeId-exists-and-unresolved + authority
  const ghost = validateWaiver(waiverRecord({ escapeId: ulid("GHOST") }), prefix);
  assert.equal(ghost.ok, false);
  const noAuth = validateWaiver({ ...wv, authority: "" }, prefix);
  assert.equal(noAuth.ok, false);
});

test("gr-i three states: one forward consumption per escape — a consumed escape refuses both kinds", () => {
  const prefix = escapeAtCycle1();
  const rec = resolutionRecord();
  const resolved = [...prefix, rec, resolutionAct(rec, ACT_R1)];
  // a waiver arriving after a valid resolution is refused in the
  // fold (state is terminal; refusal is reported, nothing changes)
  const lateWaiver = waiverRecord({ id: WVR1, ts: 400 });
  const fold = foldEscapeStates([...resolved, lateWaiver, waiverAct(lateWaiver, ACT_W1)], EP);
  assert.equal(fold.escapes[0]!.state, "resolved");
  assert.ok(fold.errors.some((e) => /already "resolved"/.test(e)), fold.errors.join("|"));
});

/* ================= consumption one-for-one (C1-F3) ================== */

test("gr-i-act-consumption-one-for-one: record-without-act / reused act / noteDigest mismatch refused; the well-formed pair consumes clean", () => {
  const prefix = escapeAtCycle1();

  // well-formed pair: ok
  const rec = resolutionRecord();
  const clean = [...prefix, rec, resolutionAct(rec, ACT_R1)];
  assert.deepEqual(validateEscapeActConsumption(clean, EP), { ok: true, errors: [] });
  assert.equal(foldEscapeStates(clean, EP).escapes[0]!.state, "resolved");

  // resolution RECORD with NO consuming act: refused at intake —
  // an unpaired record never consumes (fail-closed)
  const noAct = [...prefix, rec];
  const r1 = validateEscapeActConsumption(noAct, EP);
  assert.equal(r1.ok, false);
  assert.match(r1.errors.join("|"), /NO consuming §14.10.3 owner act/);
  assert.equal(foldEscapeStates(noAct, EP).escapes[0]!.state, "open");
  assert.equal(boundaryNeedsOwner(noAct, EP), true);

  // an act reused for two records: reported, pairs with NEITHER
  const rec2 = resolutionRecord({ id: RES2, ts: 250 });
  const reusedAct = resolutionAct(rec, ACT_R1, { effectRecordIds: [RES1] });
  const reusedPair = [...prefix, rec, rec2, reusedAct, resolutionAct(rec2, ACT_R1, { effectRecordIds: [RES2] })];
  const r2 = validateEscapeActConsumption(reusedPair, EP);
  assert.equal(r2.ok, false);
  assert.ok(r2.errors.some((e) => /appears twice/.test(e)), r2.errors.join("|"));

  // two acts claiming the same record: reported, consumed by neither
  const twoActs = [...prefix, rec, resolutionAct(rec, ACT_R1), resolutionAct(rec, ACT_R2)];
  const r3 = validateEscapeActConsumption(twoActs, EP);
  assert.equal(r3.ok, false);
  assert.ok(r3.errors.some((e) => /claimed by acts/.test(e)), r3.errors.join("|"));

  // noteDigest-mismatched act: the note's bytes are not bound
  // (schema:3721) → refused; the escape stays open.
  const lying = resolutionAct(rec, ACT_R1, {
    payload: { escapeId: ESC1, taskId: TASK_A, decision: "accepted-widen", authId: AUTH_A, noteDigest: digestOf("a DIFFERENT note") },
  });
  const r4 = validateEscapeActConsumption([...prefix, rec, lying], EP);
  assert.equal(r4.ok, false);
  assert.match(r4.errors.join("|"), /noteDigest does not re-derive/);
  assert.equal(foldEscapeStates([...prefix, rec, lying], EP).escapes[0]!.state, "open");

  // dangling act (effect names no record): refused — leaves an
  // unconsumed authorization dangling (docs/11:11023)
  const dangling = resolutionAct(rec, ACT_R1, { effectRecordIds: [ulid("NOPE1")] });
  const r5 = validateEscapeActConsumption([...prefix, dangling], EP);
  assert.equal(r5.ok, false);
  assert.match(r5.errors.join("|"), /no scope-escape-resolution\/waiver record with that id/);
});

test("gr-i noteDigest null binds ONLY an empty note (explicit-null member, schema:3719)", () => {
  const prefix = escapeAtCycle1();
  const emptyNote = resolutionRecord({ note: "", decision: "reverted" });
  const nullAct = resolutionAct(emptyNote, ACT_R1, {
    payload: { escapeId: ESC1, taskId: TASK_A, decision: "reverted", authId: AUTH_A, noteDigest: null },
  });
  // reverted + empty note + null digest: the "no bytes to bind"
  // pairing — consumable.
  assert.equal(foldEscapeStates([...prefix, emptyNote, nullAct], EP).escapes[0]!.state, "resolved");
  // a NON-empty note against a null digest is a mismatch.
  const fullNote = resolutionRecord({ note: "substantive owner note", decision: "rescoped" });
  const lyingNull = resolutionAct(fullNote, ACT_R1, {
    payload: { escapeId: ESC1, taskId: TASK_A, decision: "rescoped", authId: AUTH_A, noteDigest: null },
  });
  const fold = foldEscapeStates([...prefix, fullNote, lyingNull], EP);
  assert.equal(fold.escapes[0]!.state, "open");
  assert.ok(fold.errors.some((e) => /null binds only an empty note/.test(e)), fold.errors.join("|"));
});

/* ==================== disproven authority (c5-M12) ================== */

test("gr-i-forged-act-recomputes-open: digest-disproven act ⇒ state recomputes to open + fault REPORTED to shared §14.12.3 (handoff only)", () => {
  const rec = resolutionRecord();
  const act = resolutionAct(rec, ACT_R1);
  const prefix = [...escapeAtCycle1(), rec, act];
  // trusted fold: resolved, nothing blocking (audit-5c4 F-V1:
  // identity-assured — the pre-F-V1 no-identity call was the
  // fail-open; see gr-i audit-5c4 F-V1)
  assert.equal(boundaryNeedsOwner(prefix, EP, OI), false);
  assert.equal(ownerActDigestValid(act), true);

  // The act is LATER shown digest-mismatched (its recorded
  // payloadDigest no longer re-derives from {op,payload} — the
  // payloadDigest re-derivation standard, §14.10.3). At append
  // time it paired cleanly (before-fold: resolved); the discovery
  // recomputes it.
  const tampered: EscapePrefixRecord = { ...act, payloadDigest: digestOf("not the payload") };
  assert.equal(ownerActDigestValid(tampered), false, "tampered payload fails the self-serve re-derivation");
  const suspectPrefix = [...escapeAtCycle1(), rec, tampered];

  const res = authorityRecompute(suspectPrefix, EP, {
    isInvalid: (r) => r.kind === "owner-act" && !ownerActDigestValid(r),
  });
  assert.equal(res.before.escapes[0]!.state, "resolved", "the state boundaries were evaluated under");
  assert.equal(res.after.escapes[0]!.state, "open", "prefix replay skips invalid privileged records");
  assert.deepEqual(res.invalidRecordIds, [ACT_R1]);
  assert.deepEqual(res.reopened, [ESC1]);
  assert.equal(res.disprovenAuthority, true);
  // fault REPORT ONLY — faultKind + handoff payload; the episode's
  // G3 consumer opens history-integrity-fault under the SHARED
  // §14.12.3 definition (v8/c6-M5). Nothing here mutates durable
  // boundaries.
  assert.deepEqual(res.faultReport, {
    faultKind: "disproven-authority",
    episodeId: EP,
    invalidRecordIds: [ACT_R1],
    reopenedEscapeIds: [ESC1],
  });
  // and downstream: every boundary evaluated AFTER the invalid
  // record's line needs-owner again.
  assert.equal(boundaryNeedsOwner(suspectPrefix, EP, { invalidIds: new Set(res.invalidRecordIds) }), true);

  // nothing forged ⇒ no fault report, states stand
  const cleanRes = authorityRecompute(prefix, EP, {
    isInvalid: (r) => r.kind === "owner-act" && !ownerActDigestValid(r),
  });
  assert.equal(cleanRes.disprovenAuthority, false);
  assert.equal(cleanRes.faultReport, null);
  assert.deepEqual(cleanRes.reopened, []);
});

/* ==================== no deadlock (c5-M3) ============================ */

test("gr-i-boundary-still-appendable: an unresolved escape blocks CLEAN closure, never the boundary record itself", () => {
  const v = boundaryVerdict(escapeAtCycle1(), EP);
  assert.equal(v.needsOwner, true, "the obligation stands");
  assert.equal(v.cleanCloseAllowed, false, "clean closure is blocked");
  assert.equal(v.appendable, true, "the boundary itself always appends — no deadlock (docs/11:11034)");
});

test("audit-4c3 P7 docs/11:11043-11049 + §14.12.3: an invalidIds skip is never silent — marking a NON-privileged record (the escape event) invalid must not clear its obligation quietly", () => {
  // CONFIRMED DEFECT (repro: node against dist at be633c0):
  // foldEscapeStates([escape], EP, { invalidIds: new Set([ESC1]) })
  // produced entries=0, open=0, integrityFaults=[] and
  // boundaryVerdict ⇒ needsOwner=false, cleanCloseAllowed=true —
  // the episode's ONLY obligation vanished silently. The clause
  // licenses skipping ONLY proven-invalid privileged records
  // (docs/11:11048 "prefix replay skips invalid privileged
  // records"); a disproven resolution/waiver path ENTERS
  // history-integrity-fault (docs/11:11040-11044, §14.12.3), so
  // ANY skip that removes a record the log holds must block clean
  // closure with a cited reason — and skipping a non-privileged
  // scope-escape event outright can never open clean closure
  // (same posture as the F4 rule-(a) malformed-escape fault).
  const prefix = escapeAtCycle1();
  const before = boundaryVerdict(prefix, EP);
  assert.equal(before.needsOwner, true, "sanity: the escape blocks while the log stands");

  // (1) the escape EVENT itself marked invalid: the state recompute
  // still proceeds (the record is skipped, entry vanishes) BUT the
  // skip is a BLOCKING integrity fault, cited.
  const fold = foldEscapeStates(prefix, EP, { invalidIds: new Set([ESC1]) });
  assert.equal(fold.escapes.length, 0, "the skip is effective (recompute semantics unchanged)");
  assert.equal(fold.integrityFaults.length, 1, "the removal is REPORTED as a blocking fault, never silently");
  assert.equal(fold.integrityFaults[0]!.recordId, ESC1, "the fault cites the removed record");
  const v = boundaryVerdict(prefix, EP, { invalidIds: new Set([ESC1]) });
  assert.equal(v.needsOwner, true, "an episode whose only escape was skipped is NEVER clean-closable");
  assert.equal(v.cleanCloseAllowed, false, "the skip is never permission to close clean");
  assert.ok(v.blockingReasons.some((r) => r.includes(ESC1) && r.includes("proven invalid")), `the verdict cites the skip: ${v.blockingReasons.join("|")}`);

  // (2) the legitimate disproven-authority flow still works and is
  // ALSO reported: the invalid ACT's skip reopens the escape AND
  // (P7) cites the skip itself.
  const rec = resolutionRecord();
  const act = resolutionAct(rec, ACT_R1);
  const resolved = [...escapeAtCycle1(), rec, act];
  assert.equal(boundaryNeedsOwner(resolved, EP, OI), false, "sanity: resolved stands clean (audit-5c4 F-V1: identity-assured — the pre-F-V1 no-identity call was the fail-open)");
  const tamperedAct: EscapePrefixRecord = { ...act, payloadDigest: digestOf("not the payload") };
  const res = authorityRecompute([...escapeAtCycle1(), rec, tamperedAct], EP, {
    isInvalid: (r) => r.kind === "owner-act" && !ownerActDigestValid(r),
  });
  assert.deepEqual(res.reopened, [ESC1], "the escape still recomputes to open");
  const after = boundaryVerdict([...escapeAtCycle1(), rec, tamperedAct], EP, { invalidIds: new Set(res.invalidRecordIds) });
  assert.equal(after.needsOwner, true, "reopened escape blocks (as the forged-act vector already required)");
  assert.ok(after.integrityFaults.some((f) => f.recordId === ACT_R1), "the skip of the disproven act is itself cited (audit-4c3 P7)");

  // (3) NON-destructive invalidIds (id not present in this episode's
  // prefix) removed nothing — NOT a fault, nothing to report.
  const harmless = foldEscapeStates(prefix, EP, { invalidIds: new Set([ulid("ZZZ9")]) });
  assert.equal(harmless.integrityFaults.length, 0, "an id that removed nothing is not silently counted, and not a fault either");
  assert.equal(harmless.escapes.length, 1, "the escape stands untouched");
});

/* ===================== builders (mint doors) ======================== */

test("builders: escape event, resolution record+act, waiver record+act round-trip through the validators", () => {
  const esc = buildEscapeEvent(
    { id: ESC1, ts: 100, episodeId: EP },
    { cycle: 1, taskId: TASK_A, authId: AUTH_A, paths: ["../outside/x.ts"], evidenceRef: "diff:cycle1" },
    [],
  );
  assert.deepEqual(validateEscapeRecord(esc), { ok: true, errors: [] });
  let prefix: EscapePrefixRecord[] = [esc];

  // fresh-id refusal (duplicate) — the builder throws, never mints
  assert.throws(() => buildEscapeEvent({ id: ESC1, ts: 101, episodeId: EP }, { cycle: 2, taskId: TASK_A, authId: AUTH_A, paths: ["p"], evidenceRef: "e" }, prefix), EscapeArgsError);

  // resolution: act payload is field-for-field with the record,
  // noteDigest = digestOf(note)
  const rec = buildResolutionRecord(
    { id: RES1, ts: 200, episodeId: EP },
    { escapeId: ESC1, taskId: TASK_A, decision: "accepted-widen", authId: AUTH_A, authority: TTY, note: "widened" },
    prefix,
  );
  prefix = [...prefix, rec];
  const act = constructResolutionAct({ id: ACT_R1, ts: 201, episodeId: EP, channel: TTY, sessionRef: null }, RES1, { escapeId: ESC1, taskId: TASK_A, decision: "accepted-widen", authId: AUTH_A, note: "widened" }, prefix);
  assert.equal(act.payload.noteDigest, digestOf("widened"));
  assert.equal(act.payloadDigest, ownerActPayloadDigest("scope-escape-resolution", act.payload));
  assert.equal(act.effectRecordIds.length, 1);
  assert.deepEqual(act.effectRecordIds[0], RES1);
  prefix = [...prefix, act];
  assert.equal(ownerActDigestValid(act), true);
  assert.deepEqual(validateEscapeActConsumption(prefix, EP), { ok: true, errors: [] });
  assert.equal(foldEscapeStates(prefix, EP).escapes[0]!.state, "resolved");

  // consumed escape: the builder throws escape-consumed
  assert.throws(
    () => constructResolutionAct({ id: ACT_R2, ts: 300, episodeId: EP, channel: TTY, sessionRef: null }, RES2, { escapeId: ESC1, taskId: TASK_A, decision: "reverted", authId: AUTH_A, note: "" }, prefix),
    (e: unknown) => e instanceof EscapeArgsError && e.code === "escape-consumed",
  );

  // waiver round-trip for a second escape
  const esc2 = buildEscapeEvent({ id: ESC2, ts: 400, episodeId: EP }, { cycle: 2, taskId: TASK_A, authId: AUTH_A, paths: ["/etc/hosts"], evidenceRef: "diff:cycle2" }, prefix);
  prefix = [...prefix, esc2];
  const wv = buildWaiverRecord({ id: WVR1, ts: 410, episodeId: EP }, { escapeId: ESC2, authority: TTY }, prefix);
  prefix = [...prefix, wv];
  const wvAct = constructWaiverAct({ id: ACT_W1, ts: 411, episodeId: EP, channel: TTY, sessionRef: null }, WVR1, ESC2, prefix);
  assert.deepEqual(Object.keys(wvAct.payload), ["escapeId"]);
  assert.deepEqual(validateEscapeActConsumption([...prefix, wvAct], EP), { ok: true, errors: [] });
  const fold = foldEscapeStates([...prefix, wvAct], EP);
  assert.deepEqual(
    fold.escapes.map((e) => [e.escapeId, e.state]),
    [
      [ESC1, "resolved"],
      [ESC2, "waived"],
    ],
  );
  assert.equal(roundUncleanForever([...prefix, wvAct], EP, 2), true, "the waived escape's own round stays unclean forever");
});

test('audit F1a §14.10.3: digest mismatch never consumes', () => {
  const r = waiverRecord(); const a = waiverAct(r, ACT_W1);
  const f = foldEscapeStates([...escapeAtCycle1(), r, { ...a, payloadDigest: '0'.repeat(64) }], EP);
  assert.equal(f.escapes[0]!.state, 'open');
});

test('audit F1b §14.7 and §14.10.3 R6: identity and character-device assurance', () => {
  const r = waiverRecord(); const a = waiverAct(r, ACT_W1); const p = [...escapeAtCycle1(), r, a];
  assert.equal(foldEscapeStates(p, EP).ownerIdentityVerified, false);
  const good = { ownerIdentity: { authority: TTY, channelIsCharacterDevice: true } };
  assert.equal(foldEscapeStates(p, EP, good).ownerIdentityVerified, true);
  assert.equal(foldEscapeStates(p, EP, good).escapes[0]!.state, 'waived');
  assert.equal(foldEscapeStates(p, EP, { ownerIdentity: { authority: 'tty:/dev/other', channelIsCharacterDevice: true } }).escapes[0]!.state, 'open');
  assert.equal(foldEscapeStates([...escapeAtCycle1(), r, {...a, channel: 'tty:/dev/other'}], EP, good).escapes[0]!.state, 'open');
  assert.equal(foldEscapeStates(p, EP, { ownerIdentity: { authority: TTY, channelIsCharacterDevice: false } }).escapes[0]!.state, 'open');
});

test('audit F2 §14.14.4: act before record consumes; dangling act leaves open', () => {
  const r = waiverRecord(); const a = waiverAct(r, ACT_W1);
  assert.equal(foldEscapeStates([...escapeAtCycle1(), a, r], EP).escapes[0]!.state, 'waived');
  assert.equal(foldEscapeStates([...escapeAtCycle1(), a], EP).escapes[0]!.state, 'open');
});

test('audit F3 §14.10.3: triple claim conflict remains sticky', () => {
  const r = waiverRecord(); const p = [...escapeAtCycle1(), r, waiverAct(r, ACT_W1), waiverAct(r, ACT_R1), waiverAct(r, ACT_R2)];
  const f = foldEscapeStates(p, EP); assert.equal(f.escapes[0]!.state, 'open'); assert.ok(f.integrityFaults.length);
});

test('audit duplicate act id §14.10.3: neither copy authorizes consumption', () => {
  const r = waiverRecord(); const a = waiverAct(r, ACT_W1);
  const f = foldEscapeStates([...escapeAtCycle1(), r, a, {...a}], EP);
  assert.equal(f.escapes[0]!.state, 'open'); assert.ok(f.integrityFaults.length);
});

test('audit §14.10.3: identical record redelivery idempotent; divergent id refused', () => {
  const r = waiverRecord(); const a = waiverAct(r, ACT_W1);
  assert.equal(foldEscapeStates([...escapeAtCycle1(), r, {...r}, a], EP).escapes[0]!.state, 'waived');
  assert.equal(foldEscapeStates([...escapeAtCycle1(), r, {...r, authority: 'tty:/dev/other'}, a], EP).escapes[0]!.state, 'open');
});

test('audit c2-b §14.10.3: identical privileged redelivery produces no second-consumption diagnostic', () => {
  for (const [r, act] of [
    [waiverRecord(), waiverAct(waiverRecord(), ACT_W1)],
    [resolutionRecord(), resolutionAct(resolutionRecord(), ACT_R1)],
  ] as const) {
    const prefix = [...escapeAtCycle1(), r, act];
    const original = foldEscapeStates(prefix, EP);
    assert.deepEqual(foldEscapeStates([...prefix, { ...r }], EP), original);
    assert.deepEqual(foldEscapeStates([...escapeAtCycle1(), r, { ...r }, act], EP), original);
  }
});

test('audit F4 §14.14.4: malformed escape blocks clean closure not append', () => {
  const v = boundaryVerdict([{...escapeAtCycle1()[0]!, paths: []}], EP);
  assert.equal(v.needsOwner, true); assert.equal(v.cleanCloseAllowed, false); assert.equal(v.appendable, true); assert.ok(v.integrityFaults.length);
});

test('audit F5 §14.10.3: undefined payload digest validation never throws', () => {
  const r = waiverRecord(); assert.equal(ownerActDigestValid({...waiverAct(r, ACT_W1), payload: undefined}), false);
});

test('audit-4c2 F6 schema:3721 + reported-never-thrown pairing: a resolution record WITHOUT note against a hex noteDigest refuses the pair, the fold never throws', () => {
  // The record fails its own shape door (note must be a string);
  // pairing must NOT evaluate digestOf(undefined) — the fold REPORTS
  // (shape-door integrity fault per audit-4c F4 rule (b)) and leaves
  // the escape open instead of throwing a CanonError.
  const r = waiverRecord({ kind: 'scope-escape-resolution', id: RES1, taskId: TASK_A, decision: 'accepted-widen', authId: AUTH_A });
  delete (r as Partial<EscapePrefixRecord>).note;
  const payload = { escapeId: ESC1, taskId: TASK_A, decision: 'accepted-widen', authId: AUTH_A, noteDigest: digestOf('a note the record does not carry') };
  const act: EscapePrefixRecord = {
    kind: 'owner-act', schema: ENVELOPE_SCHEMA, id: ACT_R1, ts: 201, episodeId: EP,
    op: 'scope-escape-resolution', payload,
    payloadDigest: ownerActPayloadDigest('scope-escape-resolution', payload),
    channel: TTY, sessionRef: null, effectRecordIds: [RES1],
  };
  assert.equal(ownerActDigestValid(act), true, 'the act itself digests fine — the fault is the record');
  const p = [...escapeAtCycle1(), r, act];
  const f = foldEscapeStates(p, EP); // HEAD threw CanonError here
  assert.equal(f.escapes[0]!.state, 'open', 'an unbindable pair never consumes');
  assert.ok(f.integrityFaults.some((x) => x.recordId === RES1), f.integrityFaults.map((x) => x.reason).join('|'));
});

test('audit-4c2 F7 docs/11:11033 one act one record: the mint door refuses a SECOND act claiming one pending record id', () => {
  // Act-before-record flow: the waiver record is not yet appended,
  // so HEAD's claim check (`eff !== undefined && …`) never fired and
  // two acts could be minted for the same record id — appending both
  // poisoned the record with a sticky F3 conflict (escape stuck OPEN
  // despite a valid owner waiver).
  const a1 = constructWaiverAct({ id: ACT_W1, ts: 210, episodeId: EP, channel: TTY, sessionRef: null }, WVR1, ESC1, escapeAtCycle1());
  assert.equal(a1.effectRecordIds[0], WVR1);
  // act1 is APPENDED, the waiver record is still pending: HEAD's
  // claim check was gated on `eff !== undefined` and never fired,
  // so a second act for the same record id minted fine.
  assert.throws(
    () => constructWaiverAct({ id: ACT_R1, ts: 211, episodeId: EP, channel: TTY, sessionRef: null }, WVR1, ESC1, [...escapeAtCycle1(), a1]),
    (e: unknown) => e instanceof EscapeArgsError && e.code === 'escape-consumed',
  );
  // the same for the resolution builder
  const p1 = constructResolutionAct({ id: ACT_R1, ts: 210, episodeId: EP, channel: TTY, sessionRef: null }, RES1, { escapeId: ESC1, taskId: TASK_A, decision: 'accepted-widen', authId: AUTH_A, note: 'x' }, escapeAtCycle1());
  assert.throws(
    () => constructResolutionAct({ id: ACT_W1, ts: 211, episodeId: EP, channel: TTY, sessionRef: null }, RES1, { escapeId: ESC1, taskId: TASK_A, decision: 'accepted-widen', authId: AUTH_A, note: 'x' }, [...escapeAtCycle1(), p1]),
    (e: unknown) => e instanceof EscapeArgsError && e.code === 'escape-consumed',
  );
  // the single-act flow still folds clean once the record appends
  const wrec = waiverRecord();
  assert.equal(foldEscapeStates([...escapeAtCycle1(), a1, wrec], EP).escapes[0]!.state, 'waived');
});

test("gr-i §14.12.3 checker failure does not suppress proven authority faults", () => {
  const rec = resolutionRecord();
  const act = resolutionAct(rec, ACT_R1);
  const result = authorityRecompute([...escapeAtCycle1(), rec, act], EP, {
    isInvalid: (r) => {
      if (r.id === rec.id) return true;
      throw new Error("checker unavailable");
    },
  });
  assert.deepEqual(result.invalidRecordIds, [rec.id]);
  assert.deepEqual(result.faultReport?.invalidRecordIds, [rec.id]);
  assert.deepEqual(result.reopened, [ESC1]);
  assert.ok(result.after.integrityFaults.some((f) => f.recordId === act.id && f.reason.includes("checker failed")));
  const unknownOnly = authorityRecompute([...escapeAtCycle1(), rec, act], EP, { isInvalid: () => { throw new Error("unavailable"); } });
  assert.equal(unknownOnly.faultReport, null); // an error is not proof of forgery
  assert.ok(unknownOnly.after.integrityFaults.length > 0); // unknown cannot close clean
});

test("gr-i audit-4c4 non-object prefix entries never throw — dropped, reported, obligation unchanged", () => {
  // Never-throw posture (audit-4c F5 doctrine: the fold REPORTS, it
  // never crashes on hostile input). The shape-door validators
  // refuse a non-object RECORD, but HEAD's PATH helpers
  // (raw_episode_of, the pairing id counter, the find/some
  // predicates, the builders' freshness scans) dereferenced
  // null/undefined ARRAY ENTRIES and threw TypeError out of every
  // public prefix-accepting surface. A non-object entry carries no
  // id, no kind, no obligation: it is dropped (never dereferenced)
  // and reported, never silently — and it changes no blocking
  // semantic (the drop is an error report, not an integrity fault:
  // a non-record entry is not an escape fact the log holds).
  const hostile: readonly unknown[] = [null, undefined, "a string", [1], true];
  const prefix = [...escapeAtCycle1(), ...(hostile as unknown as EscapePrefixRecord[])];
  // Every public entry point survives the hostile prefix.
  const fold = foldEscapeStates(prefix, EP);
  assert.equal(fold.escapes.length, 1); // the real escape still folds
  assert.equal(fold.open[0]!.escapeId, ESC1); // its obligation stands
  assert.equal(fold.integrityFaults.length, 0); // the drop is an error, not a fault
  assert.ok(fold.errors.some((e) => /non-record entr/.test(e)), fold.errors.join("|")); // REPORTED, never silently
  assert.equal(boundaryVerdict(prefix, EP).needsOwner, true); // open escape still blocks
  assert.equal(escapeObligationPending([null as unknown as EscapePrefixRecord], EP), false); // nothing of the episode -> nothing blocks
  assert.equal(roundUncleanForever(hostile as unknown as EscapePrefixRecord[], EP, 1), false); // no escape event -> not unclean
  // Its error channel is pairing truth, not drop truth: a clean
  // prefix with dropped entries still reports ok (the drop report
  // lives on the fold's errors).
  assert.equal(validateEscapeActConsumption(prefix, EP).ok, true); // reported, not thrown
  const res = authorityRecompute(prefix, EP, { isInvalid: () => false });
  assert.equal(res.disprovenAuthority, false);
  assert.equal(res.reopened.length, 0);
  // The validators keep their own never-throw contract over a
  // hostile prefix (audit-4c4): a valid record against a prefix
  // holding non-object entries matches as if they were not there.
  const rec = resolutionRecord();
  const act = resolutionAct(rec, ACT_R1);
  const withHostile = [...escapeAtCycle1(), act, null as unknown as EscapePrefixRecord];
  assert.equal(validateResolution(rec, withHostile).ok, true, validateResolution(rec, withHostile).errors.join("|"));
  const wrec = waiverRecord();
  const wact = waiverAct(wrec, ACT_W1);
  assert.equal(validateWaiver(wrec, [...escapeAtCycle1(), wact, undefined as unknown as EscapePrefixRecord]).ok, true);
  // The builders' freshness scans survive too (audit-4c4).
  const minted = buildEscapeEvent(
    { id: ulid("E5C9"), ts: 300, episodeId: EP },
    { cycle: 2, taskId: TASK_A, authId: AUTH_A, paths: ["../out/y.ts"], evidenceRef: "diff:cycle2" },
    [null as unknown as EscapePrefixRecord, undefined as unknown as EscapePrefixRecord],
  );
  assert.equal(minted.cycle, 2);
  assert.throws(
    () => buildEscapeEvent(
      { id: ESC1, ts: 301, episodeId: EP },
      { cycle: 2, taskId: TASK_A, authId: AUTH_A, paths: ["../out/z.ts"], evidenceRef: "e" },
      [null as unknown as EscapePrefixRecord, ...escapeAtCycle1()],
    ),
    (e: unknown) => e instanceof EscapeArgsError && e.code === "duplicate-record-id",
  );
});

/* ============= audit-5c4 F-V1/F-V2/F-V3 (verdict APIs) ============== */

test("gr-i audit-5c4 F-V1 docs/11:11016: a consumption with NO ownerIdentity is never clean-closable (fail-open closed); supplied identity still lifts", () => {
  // CONFIRMED DEFECT (repro: node against dist at 208102b): escape +
  // waiver act + valid digest, NO opts.ownerIdentity =>
  // boundaryVerdict cleanCloseAllowed=true while
  // fold.ownerIdentityVerified=false — docs/11:11016 "the authority
  // is the episode owner's (§14.7)" is POSITIVE assurance, and it
  // was enforced in pairing ONLY when the identity was supplied.
  const wv = waiverRecord();
  const waived = [...escapeAtCycle1(), wv, waiverAct(wv, ACT_W1)];
  const v = boundaryVerdict(waived, EP); // no ownerIdentity
  assert.equal(foldEscapeStates(waived, EP).escapes[0]!.state, "waived", "the consumption happened");
  assert.equal(foldEscapeStates(waived, EP).ownerIdentityVerified, false, "and it is unassured");
  assert.equal(v.ownerIdentityVerified, false, "the verdict SURFACES the assurance fact");
  assert.equal(v.needsOwner, true, "unassured consumption blocks (audit-5c4 F-V1)");
  assert.equal(v.cleanCloseAllowed, false, "never clean on unverified identity");
  assert.ok(v.blockingReasons.some((r) => /owner identity unverified/.test(r) && r.includes(ESC1) && /docs\/11:11016/.test(r)), v.blockingReasons.join("|"));
  // the resolution shape behaves identically
  const rec = resolutionRecord();
  const resolved = [...escapeAtCycle1(), rec, resolutionAct(rec, ACT_R1)];
  assert.equal(boundaryVerdict(resolved, EP).cleanCloseAllowed, false, "resolved-only, unverified identity: blocked");
  // same gate on all three verdict APIs (the c4-b single-gate rule)
  assert.equal(escapeObligationPending(waived, EP), true);
  assert.equal(boundaryNeedsOwner(waived, EP), true);
  // SUPPLIED verified identity: pairing enforces it (audit-4c F1b)
  // and the clause's lifting semantics stand (docs/11:11030).
  assert.equal(boundaryVerdict(waived, EP, OI).cleanCloseAllowed, true);
  assert.equal(boundaryVerdict(waived, EP, OI).ownerIdentityVerified, true);
  // a DIFFERENT owner identity already blocked pre-fix (pairing
  // refusal leaves the escape open) — unchanged
  assert.equal(boundaryVerdict(waived, EP, { ownerIdentity: { authority: "tty:/dev/other", channelIsCharacterDevice: true } }).needsOwner, true);
  // NO consumption => the gate does not fire spuriously: an episode
  // with no escapes closes clean without an identity.
  assert.equal(boundaryVerdict([], EP).cleanCloseAllowed, true);
  // an OPEN escape blocks via its own clause regardless of identity
  assert.equal(boundaryVerdict(escapeAtCycle1(), EP, OI).cleanCloseAllowed, false);
});

test("gr-i audit-5c4 F-V2 §14.10.3 records.ts:750: {trustActDigests:true} through a verdict API never makes a digest-mismatched act consume", () => {
  // CONFIRMED DEFECT (repro: node against dist at 208102b): waiver
  // act with payloadDigest '0'.repeat(64) — normally OPEN (self-
  // disproven); passing {trustActDigests:true} to boundaryVerdict
  // (it was in the PUBLIC EscapeFoldOptions) flipped it to waived +
  // cleanCloseAllowed=true. The flag now lives only on the internal
  // options shape and the verdict APIs strip it before folding.
  const wv = waiverRecord();
  const badAct = { ...waiverAct(wv, ACT_W1), payloadDigest: "0".repeat(64) };
  const prefix = [...escapeAtCycle1(), wv, badAct];
  const bypass = { trustActDigests: true } as unknown as Parameters<typeof boundaryVerdict>[2];
  const v = boundaryVerdict(prefix, EP, bypass);
  assert.equal(v.cleanCloseAllowed, false, "the bypass never opens clean closure");
  assert.equal(v.needsOwner, true);
  assert.deepEqual(v.openEscapeIds, [ESC1], "the digest-mismatched act never consumes");
  assert.equal(escapeObligationPending(prefix, EP, bypass), true, "same gate, same result");
  assert.equal(boundaryNeedsOwner(prefix, EP, bypass), true, "same gate, same result");
  // the intake doors strip the flag too (defense in depth)
  assert.equal(validateWaiver(wv, prefix, bypass).ok, true, "matching itself is unaffected");
  assert.equal(foldEscapeStates(prefix, EP).escapes[0]!.state, "open", "default fold: open");
  // audit-5c4 R1: the PUBLIC fold strips the flag at its runtime
  // boundary too — stuffing it (bypass) never consumes through ANY
  // exported surface (HEAD's exported signature still accepted the
  // internal shape and folded 'waived').
  assert.equal(foldEscapeStates(prefix, EP, bypass).escapes[0]!.state, "open", "public fold: the stuffed flag is stripped, never trusted");
  // the INTERNAL before-fold keeps its documented trust (the ONLY
  // legal use — authorityRecompute's before state): the same
  // prefix folds to waived through that internal call (observable
  // on result.before), while the after fold stays fail-closed.
  const rc = authorityRecompute(prefix, EP, { isInvalid: () => false });
  assert.equal(rc.before.escapes[0]!.state, "waived", "before-fold (internal, trusted) folds the pre-discovery state");
  assert.equal(rc.after.escapes[0]!.state, "open", "after fold re-derives untrusted: the mismatched act never consumes");
});

test("gr-i audit-5c4 F-V3 §14.12.3: a throwing checker hands off 'checker-unavailable' (never a disproven-authority claim), and a verdict fed the handoff blocks", () => {
  // CONFIRMED DEFECT (repro: node against dist at 208102b):
  // isInvalid always throws => faultReport null,
  // disprovenAuthority=false, and a fresh boundaryVerdict on the
  // same prefix returned cleanCloseAllowed=true — the unknown-
  // validity state had NO handoff into the verdict gate.
  const wv = waiverRecord();
  const prefix = [...escapeAtCycle1(), wv, waiverAct(wv, ACT_W1)];
  const res = authorityRecompute(prefix, EP, {
    isInvalid: () => {
      throw new Error("checker unavailable");
    },
  });
  // (a) NO forgery is claimed from a failed check (docs/11:11043
  // reserves faultReport for PROVEN invalidity)...
  assert.equal(res.disprovenAuthority, false);
  assert.equal(res.faultReport, null, "no disproven-authority claim from an unknown");
  // ...but the unknown-validity handoff EXISTS with a DISTINCT
  // faultKind-style discriminator and names the checked records.
  assert.notEqual(res.unknownValidity, null);
  assert.equal(res.unknownValidity!.faultKind, "checker-unavailable");
  assert.equal(res.unknownValidity!.episodeId, EP);
  assert.deepEqual([...res.unknownValidity!.checkedRecordIds].sort(), [WVR1, ACT_W1].sort(), "names both checked privileged records");
  assert.ok(res.after.integrityFaults.length >= 2, "the after-fold carries the blocking handoff");
  // FEEDING the handoff to a verdict BLOCKS clean closure (§14.12.3
  // — a checker that fails must not license a clean claim). Identity
  // supplied so the block comes from the checker handoff alone.
  const fed = boundaryVerdict(prefix, EP, {
    ...OI,
    checkerFaults: res.unknownValidity!.checkedRecordIds.map((recordId) => ({
      recordId,
      reason: "authority invalidity checker failed; validity is unknown (§14.12.3)",
    })),
  });
  assert.equal(fed.cleanCloseAllowed, false, "unknown validity blocks clean closure");
  assert.equal(fed.needsOwner, true);
  assert.ok(fed.blockingReasons.some((r) => /checker-unavailable/.test(r)), fed.blockingReasons.join("|"));
  assert.equal(escapeObligationPending(prefix, EP, { ...OI, checkerFaults: [{ recordId: WVR1, reason: "checker down" }] }), true, "the same gate on the obligation predicate");
  // sanity: the identical prefix with NO handoff and verified
  // identity closes clean — the block is the handoff, not noise.
  assert.equal(boundaryVerdict(prefix, EP, OI).cleanCloseAllowed, true);
  // malformed handoff entries fail closed (reported, never dropped)
  const malformed = boundaryVerdict(prefix, EP, {
    ...OI,
    checkerFaults: [null as unknown as { recordId: string; reason: string }, { recordId: "", reason: "x" } as { recordId: string; reason: string }],
  });
  assert.equal(malformed.cleanCloseAllowed, false, "a malformed handoff is a blocking fault, never a silent drop");
  // (b) a PROVEN-invalid record still claims disproven-authority
  // exactly as before (docs/11:11043) — the handoff is additive.
  const rec = resolutionRecord();
  const act = resolutionAct(rec, ACT_R1);
  const tampered: EscapePrefixRecord = { ...act, payloadDigest: digestOf("not the payload") };
  const proven = authorityRecompute([...escapeAtCycle1(), rec, tampered], EP, {
    isInvalid: (r) => {
      if (r.id === rec.id) throw new Error("checker unavailable"); // mixed: one unknown...
      return r.id === ACT_R1; // ...and one PROVEN invalid
    },
  });
  assert.equal(proven.disprovenAuthority, true, "the proven half still claims");
  assert.deepEqual(proven.faultReport, {
    faultKind: "disproven-authority",
    episodeId: EP,
    invalidRecordIds: [ACT_R1],
    reopenedEscapeIds: [ESC1],
  }, "faultReport stays strictly the proven claim");
  assert.notEqual(proven.unknownValidity, null, "and the unknown half reports separately");
  assert.deepEqual(proven.unknownValidity!.checkedRecordIds, [RES1]);
  assert.equal(proven.unknownValidity!.faultKind, "checker-unavailable", "the two signals are DISTINCT faultKinds (docs/11:11043 keeps disproven-authority for proven invalidity only)");
});

/* ========== fresh probe (audit-5c4): single-gate consistency ======== */

test("gr-i audit-5c4 probe: escapeObligationPending === boundaryNeedsOwner === !boundaryVerdict.cleanCloseAllowed across every fixture state", () => {
  // The c4-b rule, re-derived after F-V1/V2/F-V3: the three verdict
  // APIs are ONE gate — across open / resolved / waived / fault /
  // unverified-identity / checker-handoff / bypass-stuffed
  // fixtures, no fixture may make any two of them disagree.
  const wv = waiverRecord();
  const rec = resolutionRecord();
  const badWact = { ...waiverAct(wv, ACT_W1), payloadDigest: "0".repeat(64) };
  const stubbedOpts = { trustActDigests: true } as unknown as Parameters<typeof boundaryVerdict>[2];
  const fixtures: [string, EscapePrefixRecord[], Parameters<typeof boundaryVerdict>[2]][] = [
    ["empty", [], {}],
    ["open", escapeAtCycle1(), {}],
    ["open+OI", escapeAtCycle1(), OI],
    ["waived-noOI", [...escapeAtCycle1(), wv, waiverAct(wv, ACT_W1)], {}],
    ["waived-OI", [...escapeAtCycle1(), wv, waiverAct(wv, ACT_W1)], OI],
    ["resolved-noOI", [...escapeAtCycle1(), rec, resolutionAct(rec, ACT_R1)], {}],
    ["resolved-OI", [...escapeAtCycle1(), rec, resolutionAct(rec, ACT_R1)], OI],
    ["bad-digest", [...escapeAtCycle1(), wv, badWact], {}],
    ["bad-digest+bypass", [...escapeAtCycle1(), wv, badWact], stubbedOpts],
    ["malformed-escape", [{ ...escapeAtCycle1()[0]!, paths: [] }], {}],
    ["invalid-skip", escapeAtCycle1(), { invalidIds: new Set([ESC1]) }],
    ["checker-handoff", [...escapeAtCycle1(), wv, waiverAct(wv, ACT_W1)], { ...OI, checkerFaults: [{ recordId: WVR1, reason: "checker down" }] }],
    ["wrong-owner-OI", [...escapeAtCycle1(), wv, waiverAct(wv, ACT_W1)], { ownerIdentity: { authority: "tty:/dev/other", channelIsCharacterDevice: true } }],
    ["not-this-episode", escapeAtCycle1(), {}],
  ];
  for (const [name, prefix, opts] of fixtures) {
    const ep = name === "not-this-episode" ? "ep-other" : EP;
    const pending = escapeObligationPending(prefix, ep, opts);
    const needs = boundaryNeedsOwner(prefix, ep, opts);
    const v = boundaryVerdict(prefix, ep, opts);
    assert.equal(needs, pending, `${name}: boundaryNeedsOwner vs escapeObligationPending`);
    assert.equal(v.needsOwner, pending, `${name}: boundaryVerdict.needsOwner vs escapeObligationPending`);
    assert.equal(v.cleanCloseAllowed, !pending, `${name}: cleanCloseAllowed is the exact negation`);
    assert.equal(v.appendable, true, `${name}: never deadlocks the boundary (docs/11:11034)`);
    if (name !== "not-this-episode") {
      // non-vacuity: every non-empty fixture BLOCKS under the
      // hardened gate except the two the clause itself lifts — a
      // verified resolution/waiver (identity-assured consumption,
      // docs/11:11030) closes clean.
      const expectClean = name === "empty" || name === "waived-OI" || name === "resolved-OI";
      if (expectClean) assert.equal(pending, false, `${name}: expected clean per the clause`);
      else assert.equal(pending, true, `${name}: the hardened gate blocks`);
    } else {
      assert.equal(pending, false, "other episodes unaffected");
    }
  }
});

test("gr-i audit-5c4 R2 docs/11 §14.12.3 posture: a malformed checkerFaults handoff is a BLOCKING fault, never a silent drop", () => {
  // CONFIRMED DEFECT (reviewer repro against dist at 6223ad5):
  // boundaryVerdict([],EP,{checkerFaults:null /* or an object, or a
  // sparse array hole */}) returned cleanCloseAllowed=true —
  // foldCheckerFaults treated any non-array as ABSENT and forEach
  // skipped sparse slots. Absent now means ONLY undefined or an
  // actual empty array; everything else fails closed as a reported
  // blocking fault (an unreadable unknown-validity handoff is never
  // permission to close clean).
  const malformations: [string, unknown][] = [
    ["null", null],
    ["object", { recordId: "x", reason: "down" }],
    ["string", "checker died"],
    ["sparse-hole", new Array(1)],
    ["hole-among-valid", [ { recordId: WVR1, reason: "down" }, , 1 ] as unknown[]],
  ];
  for (const [name, checkerFaults] of malformations) {
    const v = boundaryVerdict([], EP, { checkerFaults } as unknown as Parameters<typeof boundaryVerdict>[2]);
    assert.equal(v.needsOwner, true, `${name}: a malformed handoff blocks`);
    assert.equal(v.cleanCloseAllowed, false, `${name}: never closes clean`);
    assert.ok(v.integrityFaults.length >= 1, `${name}: the malformation is a REPORTED fault`);
    assert.match(v.blockingReasons.join("\n"), /audit-5c4 R2/, `${name}: cites the R2 hardening`);
    assert.equal(boundaryNeedsOwner([], EP, { checkerFaults } as never), true, `${name}: same gate`);
  }
  // undefined and a REAL empty array remain non-absent-but-harmless:
  // "the checker reported no unavailable records" (invalidIds
  // posture — a handoff that names nothing removes no assurance).
  assert.equal(boundaryVerdict([], EP, { checkerFaults: [] }).cleanCloseAllowed, true, "empty array: no unavailable records");
  const wv = waiverRecord();
  const resolvedPrefix = [...escapeAtCycle1(), wv, waiverAct(wv, ACT_W1)];
  assert.equal(boundaryVerdict(resolvedPrefix, EP, { ...OI, checkerFaults: [] }).cleanCloseAllowed, true, "empty handoff does not block a clean episode");
});

test("gr-i audit-5c4 R3 docs/11:11016 + §14.10.3 R6: a malformed supplied ownerIdentity blocks with a fault, never throws, and ownerIdentityVerified reports assurance not presence", () => {
  // CONFIRMED DEFECTS (reviewer repros against dist at 6223ad5):
  //  - boundaryVerdict([],EP,{ownerIdentity:null}).ownerIdentityVerified
  //    was true (presence, not assurance);
  //  - boundaryVerdict([],EP,null) threw a TypeError;
  //  - pairing dereferenced opts.ownerIdentity.authority and threw
  //    on a null identity supplied with a valid pair.
  const wv = waiverRecord();
  const resolvedPrefix = [...escapeAtCycle1(), wv, waiverAct(wv, ACT_W1)];
  const badIdentities: [string, unknown][] = [
    ["null", null],
    ["number", 42],
    ["empty-object", {}],
    ["array", []],
    ["no-authority", { channelIsCharacterDevice: true }],
    ["channel-false", { authority: TTY, channelIsCharacterDevice: false }],
  ];
  for (const [name, ownerIdentity] of badIdentities) {
    const v: ReturnType<typeof boundaryVerdict> = boundaryVerdict(resolvedPrefix, EP, { ownerIdentity } as never); // never throws (R3)
    assert.equal(v.ownerIdentityVerified, false, `${name}: presence is not assurance`);
    assert.equal(v.needsOwner, true, `${name}: malformed identity verifies nothing`);
    assert.equal(v.cleanCloseAllowed, false, `${name}: blocked fail closed`);
    assert.match(v.blockingReasons.join("\n"), /malformed/, `${name}: the fault cites the malformation`);
    assert.equal(boundaryNeedsOwner(resolvedPrefix, EP, { ownerIdentity } as never), true, `${name}: same gate`);
  }
  // opts primitive normalization (R3c): null/undefined/42 behave
  // like {} — an empty episode still closes clean, nothing throws.
  for (const opts of [null, undefined, 42, "x"]) {
    const v: ReturnType<typeof boundaryVerdict> = boundaryVerdict([], EP, opts as never); // never throws (R3c)
    assert.equal(v.cleanCloseAllowed, true, `opts ${String(opts)}: behaves like {}`);
  }
  // A WELL-FORMED identity still lifts clean (the F-V1 lifting
  // semantics stand) and reports verified=true.
  const good = boundaryVerdict(resolvedPrefix, EP, OI);
  assert.equal(good.ownerIdentityVerified, true, "well-formed identity: positive assurance");
  assert.equal(good.cleanCloseAllowed, true);
  // No-consumption documented choice (R3b): an episode with no
  // consumption reports verified = well-formed-identity-supplied;
  // absent identity => verified false (no assurance exists).
  assert.equal(boundaryVerdict(escapeAtCycle1(), EP).ownerIdentityVerified, false, "no identity supplied: unverified");
  assert.equal(boundaryVerdict(escapeAtCycle1(), EP, OI).ownerIdentityVerified, true, "well-formed supplied: reported verified");
});

/* ============ cycle-2 (worker v2-a) audit vectors ================== */

test("gr-i cycle-2 X1 docs/11 §14.12.3 posture (R2 doctrine applied to invalidIds): a malformed invalidIds handoff never crashes and never silently vanishes — BLOCKING reported fault, skip does not happen; a real Set still skips and reports (P7)", () => {
  // CONFIRMED DEFECT (repro against dist at cd5d8ca): the fold read
  // `opts.invalidIds ?? new Set()` and called `.has` — ANY non-Set
  // supply (the natural array of ids, a string, a number, an
  // explicit null) threw `TypeError: invalid.has is not a function`
  // through foldEscapeStates, boundaryVerdict, boundaryNeedsOwner
  // and escapeObligationPending — the module's reported-not-thrown
  // posture (docs/11 §14.12.3, the audit-5c4 R2 rule) broken on the
  // ONE option channel R2 left unguarded. Fix: normalizeInvalidIds —
  // absent means ONLY undefined; a Set (or Set-like) is honored;
  // every other supply skips NOTHING (inventing invalidations from
  // an unreadable list would be fail-open) and lands as a BLOCKING
  // integrity fault.
  const wv = waiverRecord();
  const resolvedPrefix = [...escapeAtCycle1(), wv, waiverAct(wv, ACT_W1)];
  const malformations: [string, unknown][] = [
    ["array", [WVR1]],
    ["string", WVR1],
    ["number", 42],
    ["null", null],
    ["plain-object", {}],
    ["has-thrower", { has() { throw new Error("boom"); }, size: 1 }],
  ];
  for (const [name, invalidIds] of malformations) {
    const opts = { ...(OI as object), invalidIds } as unknown as Parameters<typeof boundaryVerdict>[2];
    const v: ReturnType<typeof boundaryVerdict> = boundaryVerdict(resolvedPrefix, EP, opts); // never throws (X1)
    assert.equal(v.needsOwner, true, `${name}: a malformed proven-invalid handoff blocks`);
    assert.equal(v.cleanCloseAllowed, false, `${name}: never closes clean`);
    assert.ok(v.integrityFaults.length >= 1, `${name}: the malformation is a REPORTED fault`);
    assert.match(v.blockingReasons.join("\n"), /cycle-2 (T1\/)?X1/, `${name}: the fault cites the X1 hardening`);
    assert.equal(boundaryNeedsOwner(resolvedPrefix, EP, opts), true, `${name}: same gate`);
    assert.equal(escapeObligationPending(resolvedPrefix, EP, opts), true, `${name}: same gate`);
    // The skip does NOT happen: no record vanished, the waiver still
    // consumed (states unchanged) — a handoff the fold cannot read
    // fabricates NO invalidation (fail-open refused); only the fault
    // blocks.
    const fold = foldEscapeStates(resolvedPrefix, EP, opts);
    assert.deepEqual(fold.escapes.map((e) => e.state), ["waived"], `${name}: nothing is skipped from an unreadable handoff`);
  }
  // A REAL Set keeps its documented semantics untouched (P7 skip,
  // reported): marking the waiver record invalid reopens the escape.
  const withSet = boundaryVerdict(resolvedPrefix, EP, { ...(OI as object), invalidIds: new Set([WVR1]) } as Parameters<typeof boundaryVerdict>[2]);
  assert.equal(withSet.needsOwner, true, "real Set: the skipped waiver reopens the escape");
  assert.deepEqual(withSet.openEscapeIds, [ESC1], "real Set: escape open again");
  assert.ok(withSet.integrityFaults.some((f) => f.recordId === WVR1), "real Set: the skip is reported (audit-4c3 P7)");
  // Doors fed a malformed handoff: never crash (their pairing never
  // reads invalidIds; the fault channel belongs to the fold).
  assert.equal(validateWaiver(wv, escapeAtCycle1(), { invalidIds: [WVR1] } as never).ok, true, "door: malformed invalidIds is not the door's channel, never a throw");
});

test("gr-i cycle-2 X2 docs/11 §14.12.3 posture (the R2 rule applied to option READS): a throwing getter on the options object crashes NO verdict API — an unreadable option carries no assurance and is a BLOCKING fault, never a silent absent", () => {
  // CONFIRMED DEFECT (repro against dist at cd5d8ca): verdictFoldOptions
  // spread the caller's opts ({...opts}), which PERFORMS a Get on
  // every own enumerable key — a hostile options object with a
  // throwing getter (ownerIdentity / checkerFaults / invalidIds /
  // trustActDigests) propagated the raw error out of foldEscapeStates,
  // boundaryVerdict, boundaryNeedsOwner and escapeObligationPending.
  // The R2/R3 rounds hardened option VALUES; this is the option READ
  // itself. Fix: each key is read inside its own guard; an unreadable
  // key yields no value AND a BLOCKING optionFaults entry landing in
  // the fold's integrityFaults (never dropped — treating an
  // unreadable checkerFaults/identity handoff as merely ABSENT would
  // be fail-open, docs/11 §14.12.3: a handoff that fails must not
  // license a clean claim).
  const hostile = (key: string): Record<string, never> => {
    const o: Record<string, unknown> = {};
    Object.defineProperty(o, key, { get() { throw new Error(`${key} getter boom`); }, enumerable: true });
    return o as Record<string, never>;
  };
  const wv = waiverRecord();
  const resolvedPrefix = [...escapeAtCycle1(), wv, waiverAct(wv, ACT_W1)];
  for (const key of ["ownerIdentity", "checkerFaults", "invalidIds", "trustActDigests"]) {
    const opts = hostile(key) as unknown as Parameters<typeof boundaryVerdict>[2];
    // Non-vacuity: the SAME empty prefix closes clean with {} — the
    // unreadable option must flip it to blocking, never crash.
    assert.equal(boundaryVerdict([], EP, {}).cleanCloseAllowed, true, `${key}: baseline empty prefix is clean`);
    const v: ReturnType<typeof boundaryVerdict> = boundaryVerdict([], EP, opts); // never throws (X2)
    assert.equal(v.needsOwner, true, `${key}: an option the gate cannot read blocks`);
    assert.equal(v.cleanCloseAllowed, false, `${key}: never a silent absent`);
    assert.match(v.blockingReasons.join("\n"), /cycle-2 (T2\/)?X2/, `${key}: cites the X2 hardening`);
    assert.equal(boundaryNeedsOwner(resolvedPrefix, EP, opts), true, `${key}: same gate`);
    assert.equal(escapeObligationPending(resolvedPrefix, EP, opts), true, `${key}: same gate`);
    const fold: ReturnType<typeof foldEscapeStates> = foldEscapeStates(resolvedPrefix, EP, opts); // never throws
    assert.equal(fold.ownerIdentityVerified, false, `${key}: an unreadable identity is no assurance`);
    assert.ok(fold.integrityFaults.some((f) => /cycle-2 (T2\/)?X2/.test(f.reason)), `${key}: the fold carries the unreadable-option fault`);
    // Doors never throw either (their pairing runs under the same
    // guarded option read). For `ownerIdentity` the door REFUSES
    // (audit-5c5 doors-R3: an unreadable identity carrier cannot
    // assert an owner-matched pairing — fail closed at intake too);
    // for the other keys the unreadable-option fault belongs to the
    // fold/verdict blocking channel and the door's own matching
    // result is unchanged (the door REPORTS matching facts, the
    // gate blocks).
    if (key === "ownerIdentity") {
      assert.equal(validateResolution(resolutionRecord(), escapeAtCycle1(), opts).ok, false, `${key}: door refuses an unreadable identity (doors-R3)`);
      assert.equal(validateWaiver(wv, escapeAtCycle1(), opts).ok, false, `${key}: door refuses an unreadable identity (doors-R3)`);
    } else {
      assert.equal(validateResolution(resolutionRecord(), escapeAtCycle1(), opts).ok, true, `${key}: door passes matching, never throws`);
      assert.equal(validateWaiver(wv, escapeAtCycle1(), opts).ok, true, `${key}: door passes matching, never throws`);
    }
  }
  // A WELL-FORMED option alongside a hostile one: the readable key
  // still works, the unreadable one still blocks (per-key guard, not
  // all-or-nothing). Built WITHOUT a spread — spreading the hostile
  // object would perform the throwing Get in the test itself.
  const mixed: Record<string, unknown> = { ...(OI as object) };
  Object.defineProperty(mixed, "checkerFaults", { get() { throw new Error("boom"); }, enumerable: true });
  const v = boundaryVerdict(resolvedPrefix, EP, mixed as unknown as Parameters<typeof boundaryVerdict>[2]);
  assert.equal(v.ownerIdentityVerified, true, "readable ownerIdentity still assures");
  assert.equal(v.needsOwner, true, "the unreadable checkerFaults still blocks");
  // F-V2/R1 strip survives the rewrite: a stuffed trustActDigests
  // (readable this time) still never trusts a digest-mismatched act.
  const badAct = { ...waiverAct(wv, ACT_W1), payloadDigest: "0".repeat(64) };
  const stuffed = { trustActDigests: true } as unknown as Parameters<typeof foldEscapeStates>[2];
  assert.deepEqual(foldEscapeStates([...escapeAtCycle1(), wv, badAct], EP, stuffed).open.map((e) => e.escapeId), [ESC1], "X2 must not weaken the F-V2 digest strip");
});

test("gr-i cycle-2 invariants: hostile fold ordering stays sound, and a clean verdict never disagrees with a no-op authorityRecompute", () => {
  // INVARIANT vectors (no defect found in these surfaces — pinned so
  // a future hardening round cannot regress them). docs/11 §14.14.4
  // (11021/11033 pairing + ordering), §14.12.3 (faults block).
  const rec = resolutionRecord();
  // (1) consumption record + act appended BEFORE the escape event:
  //     the escape still opens and stays open — an unpairable
  //     forward reference never consumes and never throws.
  const fwd = [rec, resolutionAct(rec, ACT_R1), ...escapeAtCycle1()];
  const f1 = foldEscapeStates(fwd, EP, OI);
  assert.deepEqual(f1.escapes.map((e) => e.state), ["open"], "record-before-escape: the escape opens at its line and nothing consumed it");
  assert.equal(boundaryVerdict(fwd, EP, OI).needsOwner, true, "record-before-escape: still blocks");
  // (2) duplicate escape id: ONE entry, the second copy is reported
  //     and changes nothing; the one legal consumption still applies.
  const dup = [...escapeAtCycle1(), ...escapeAtCycle1(), rec, resolutionAct(rec, ACT_R1)];
  const f2 = foldEscapeStates(dup, EP, OI);
  assert.equal(f2.escapes.length, 1, "duplicate escape id: one entry");
  assert.deepEqual(f2.escapes[0]!.state, "resolved", "duplicate escape: the single consumption stands");
  assert.ok(f2.errors.some((e) => e.includes("appears twice")), "duplicate escape: reported, never silent");
  assert.equal(f2.integrityFaults.length, 0, "duplicate escape id is an error report, not a fault (documented rule (c) scope)");
  // (3) an act of ANOTHER episode claiming this episode's record:
  //     episode scoping drops it — the escape stays open.
  const cross = [...escapeAtCycle1(), rec, { ...resolutionAct(rec, ulid("AC9X")), episodeId: "ep-other" }];
  assert.deepEqual(foldEscapeStates(cross, EP, OI).escapes.map((e) => e.state), ["open"], "cross-episode act never consumes this episode's record");
  // (4) non-monotonic ts: append ORDER (array order) is the log's
  //     truth — resolution still consumes; ts order is irrelevant.
  const scrambled = [
    { ...escapeAtCycle1()[0]!, ts: 900 },
    { ...rec, ts: 10 },
    { ...resolutionAct(rec, ACT_R1), ts: 5 },
  ];
  assert.deepEqual(foldEscapeStates(scrambled, EP, OI).escapes.map((e) => e.state), ["resolved"], "append order, not ts, drives replay");
  // (5) CONSISTENCY: any prefix a clean boundaryVerdict (identity-
  //     assured) passes shows NO open escape and NO fault in a
  //     no-op authorityRecompute ({isInvalid: () => false}) — before
  //     and after agree, nothing reopens, no fault report.
  const cleanFixtures: [string, EscapePrefixRecord[]][] = [
    ["empty", []],
    ["resolved", [...escapeAtCycle1(), rec, resolutionAct(rec, ACT_R1)]],
    ["waived", [...escapeAtCycle1(), waiverRecord(), waiverAct(waiverRecord(), ACT_W1)]],
  ];
  for (const [name, prefix] of cleanFixtures) {
    const v = boundaryVerdict(prefix, EP, OI);
    assert.equal(v.cleanCloseAllowed, true, `${name}: clean under assured identity`);
    const r = authorityRecompute(prefix, EP, { isInvalid: () => false });
    assert.equal(r.reopened.length, 0, `${name}: a no-op recompute reopens nothing`);
    assert.equal(r.disprovenAuthority, false, `${name}: nothing disproven`);
    assert.equal(r.faultReport, null, `${name}: no fault report`);
    assert.equal(r.unknownValidity, null, `${name}: no checker faults`);
    assert.equal(r.after.open.length, 0, `${name}: after shows no open escape`);
    assert.equal(r.after.integrityFaults.length, 0, `${name}: after shows no fault`);
    assert.deepEqual(
      r.after.escapes.map((e) => e.state),
      r.before.escapes.map((e) => e.state),
      `${name}: before/after states identical under a no-op recompute`,
    );
  }
});

test("gr-i audit-5c5 doors-R3 docs/11:11016 + §14.7: an intake door fed a malformed ownerIdentity refuses fail closed (the door cannot assert owner-matched pairing against an identity carrying no assurance)", () => {
  // CONFIRMED DEFECT (repro against dist at cd5d8ca, cycle-2):
  // validateResolution/validateWaiver accepted a malformed supplied
  // opts.ownerIdentity (null, {}, 42, []) and returned ok:true,
  // while the fold/verdict gate refuses the same handoff with a
  // BLOCKING integrity fault (audit-5c4 R3) — intake asserted what
  // the authoritative gate would block. Fix: BOTH doors run
  // ownerIdentityAssuranceCheck on the supplied option BEFORE
  // pairing; a malformed carrier => ok:false with a cited refusal.
  // ABSENT (undefined) identity keeps the documented pairing-free
  // door semantics (the F-V1 verdict gate owns that gap).
  const wv = waiverRecord();
  const res = resolutionRecord();
  const badIdentities: [string, unknown][] = [
    ["null", null],
    ["number", 42],
    ["empty-object", {}],
    ["array", []],
    ["no-authority", { channelIsCharacterDevice: true }],
    ["channel-false", { authority: TTY, channelIsCharacterDevice: false }],
  ];
  for (const [name, ownerIdentity] of badIdentities) {
    const rw = validateWaiver(wv, escapeAtCycle1(), { ownerIdentity } as never);
    assert.equal(rw.ok, false, `${name}: the waiver door refuses`);
    assert.match(rw.errors.join("\n"), /malformed/, `${name}: waiver refusal cites the malformation`);
    assert.match(rw.errors.join("\n"), /doors-R3/, `${name}: waiver refusal cites the finding`);
    const rr = validateResolution(res, escapeAtCycle1(), { ownerIdentity } as never);
    assert.equal(rr.ok, false, `${name}: the resolution door refuses`);
    assert.match(rr.errors.join("\n"), /doors-R3/, `${name}: resolution refusal cites the finding`);
  }
  // A well-formed identity still passes the doors unchanged (the
  // lifting semantics of F-V1 stand at intake too).
  assert.equal(validateWaiver(wv, escapeAtCycle1(), OI).ok, true, "well-formed identity: waiver door unaffected");
  assert.equal(validateResolution(res, escapeAtCycle1(), OI).ok, true, "well-formed identity: resolution door unaffected");
  // Absent identity: documented pairing-free door semantics stand
  // (the verdict gate owns the consumption-assurance gap, F-V1).
  assert.equal(validateWaiver(wv, escapeAtCycle1()).ok, true, "absent identity: door matching semantics unchanged");
});

/* =================== cycle-2 T-round (terra audit v2-b on 25b543b) =================== */

test("gr-i cycle-2 T1 (BLOCKER) docs/11 §14.12.3 + audit-4c3 P7: a mid-scan membership throw NEVER drops a record and NEVER closes clean — the drop-then-report double scan is replaced by ONE guarded snapshot scan; a real Set keeps P7 skip semantics", () => {
  // CONFIRMED BLOCKER (reviewer repro against dist at 25b543b): the
  // invalidIds filter pass dropped the record on has()===true, then
  // the P7 REPORT pass performed a SECOND has() scan which threw
  // AFTER the one-time fault check — the escape vanished AND the
  // verdict came back cleanCloseAllowed:true with no fault at all.
  // Fix (escapes.ts fold): materialize ONE guarded membership
  // decision per readable record BEFORE filtering (single scan; the
  // per-id boolean is snapshotted); guard the size read and every
  // has() call; ANY guard failure discards ALL decisions, retains
  // ALL records (the skip does not happen), emits ONE blocking
  // T1/X1 fault; the P7 skip report is generated from the SAME
  // immutable snapshot — never a second has().
  const wv = waiverRecord();
  const prefix: EscapePrefixRecord[] = [...escapeAtCycle1(), wv, waiverAct(wv, ACT_W1)];
  // (a) has() throwing on the SECOND call: the decisions are
  // discarded and ALL records retained — proven on the escape-only
  // prefix (the escape is still open), on the waiver prefix (the
  // waiver is NOT skipped away — its state is not even assessed),
  // and with ONE blocking fault on both.
  {
    let n = 0;
    const opts = { ...(OI as object), invalidIds: { size: 1, has() { if (++n === 2) throw new Error("boom"); return true; } } } as unknown as Parameters<typeof boundaryVerdict>[2];
    const v: ReturnType<typeof boundaryVerdict> = boundaryVerdict(escapeAtCycle1(), EP, opts); // never throws (T1)
    assert.equal(v.needsOwner, true, "2nd-call throw: blocks");
    assert.equal(v.cleanCloseAllowed, false, "2nd-call throw: the vanished-escape clean fail-open is closed");
    assert.deepEqual(v.openEscapeIds, [ESC1], "2nd-call throw: NOTHING is skipped — the escape is still open");
    const t1 = v.integrityFaults.filter((f) => /cycle-2 T1\/X1/.test(f.reason));
    assert.equal(t1.length, 1, "2nd-call throw: exactly ONE membership fault");
    assert.ok(!v.integrityFaults.some((f) => f.recordId === ESC1 && f.reason.includes("skipped as proven invalid")), "2nd-call throw: NO P7 skip fault — no skip happened, the report cannot claim one");
    const fold = foldEscapeStates(escapeAtCycle1(), EP, opts); // never throws
    assert.equal(fold.escapes.length, 0, "2nd-call throw: the escape record was RETAINED (nothing skipped out of the fold)");
    // Retention proof where a skip WOULD have changed state: the
    // waiver prefix — had the snapshot been kept, the waiver would
    // have skipped and reopened ESC1; with the aborted scan the
    // waiver survives the filter (no assessed state) and ESC1 stays
    // resolved-closed with only the membership fault blocking.
    const wv2 = waiverRecord();
    const wprefix: EscapePrefixRecord[] = [...escapeAtCycle1(), wv2, waiverAct(wv2, ACT_W1)];
    let n2 = 0;
    const opts2 = { ...(OI as object), invalidIds: { size: 1, has() { if (++n2 === 2) throw new Error("boom"); return true; } } } as unknown as Parameters<typeof boundaryVerdict>[2];
    const v2 = boundaryVerdict(wprefix, EP, opts2);
    assert.deepEqual(v2.openEscapeIds, [], "waiver prefix, 2nd-call throw: no skip happened — the waiver was retained, ESC1 stays resolved (NOT reopened by a half-executed skip)");
    assert.ok(!v2.integrityFaults.some((f) => f.recordId === WVR1 && f.reason.includes("skipped as proven invalid")), "waiver prefix: no P7 skip fault for the retained waiver");
  }
  // (b) two ids claimed, has() throwing on the 2nd call: NEITHER is
  // dropped, still exactly ONE fault.
  {
    let n = 0;
    const opts = { ...(OI as object), invalidIds: { size: 2, has() { if (++n === 2) throw new Error("boom"); return true; } } } as unknown as Parameters<typeof boundaryVerdict>[2];
    const v = boundaryVerdict(escapeAtCycle1(), EP, opts);
    assert.equal(v.integrityFaults.filter((f) => /cycle-2 T1\/X1/.test(f.reason)).length, 1, "two ids: ONE membership fault, not per-record noise");
    assert.equal(v.cleanCloseAllowed, false, "two ids: never clean");
    assert.deepEqual(v.openEscapeIds, [ESC1], "two ids: the escape record retained");
  }
  // (c) stateful SIZE getter (answers once, then throws) — the
  // reviewer noted a changing size escapes HEAD's guards. Waiver
  // prefix: the aborted scan retains the waiver (openEscapeIds
  // stays empty) instead of skipping it.
  {
    let once = false;
    const wv3 = waiverRecord();
    const wprefix: EscapePrefixRecord[] = [...escapeAtCycle1(), wv3, waiverAct(wv3, ACT_W1)];
    const opts = { ...(OI as object), invalidIds: { has() { return true; }, get size() { if (once) throw new Error("size boom"); once = true; return 1; } } } as unknown as Parameters<typeof boundaryVerdict>[2];
    const v = boundaryVerdict(wprefix, EP, opts); // never throws (T1)
    assert.equal(v.cleanCloseAllowed, false, "stateful size getter: blocks");
    assert.ok(v.integrityFaults.some((f) => /cycle-2 T1\/X1/.test(f.reason)), "stateful size getter: cited as T1/X1 membership fault");
    assert.deepEqual(v.openEscapeIds, [], "stateful size getter: skip aborted — waiver retained, not skipped");
  }
  // (d) non-vacuity + P7 preservation: a REAL Set still skips the
  // waiver, reopens the escape, and REPORTS the skip (audit-4c3 P7).
  {
    const withSet = boundaryVerdict(prefix, EP, { ...(OI as object), invalidIds: new Set([WVR1]) } as Parameters<typeof boundaryVerdict>[2]);
    assert.deepEqual(withSet.openEscapeIds, [ESC1], "real Set: skip still happens (escape reopened)");
    assert.ok(withSet.integrityFaults.some((f) => f.recordId === WVR1 && f.reason.includes("skipped as proven invalid")), "real Set: the P7 skip report still fires from the snapshot");
  }
});

test("gr-i cycle-2 T2 docs/11 §14.12.3 (R2 doctrine at option READS, extended): the option snapshot covers own SYMBOL keys and non-enumerable OWN recognized keys; inherited getters are never read (absent, not a crash); a caller-stuffed optionFaults is DISCARDED — the channel is internal", () => {
  // CONFIRMED DEFECTS (reviewer probes against dist at 25b543b):
  // the X2 guard enumerated via Object.keys — an enumerable SYMBOL
  // key with a throwing getter was EXCLUDED (clean verdict), and
  // stuffed {optionFaults:[…]} injected fake blocking faults.
  // Fix: guarded Reflect.ownKeys + descriptors over the full OWN key
  // set (strings AND symbols), non-enumerable OWN recognized keys
  // read too (a handoff defined non-enumerable is still a handoff),
  // all values consumed from the sanitized snapshot only.
  // (a) enumerable symbol key, throwing getter => blocking, cited.
  {
    const o: Record<symbol, unknown> = {};
    Object.defineProperty(o, Symbol("bad"), { get() { throw new Error("symbol boom"); }, enumerable: true });
    const v: ReturnType<typeof boundaryVerdict> = boundaryVerdict([], EP, o as unknown as Parameters<typeof boundaryVerdict>[2]); // never throws
    assert.equal(v.needsOwner, true, "symbol getter: an own key the gate cannot read blocks");
    assert.equal(v.cleanCloseAllowed, false, "symbol getter: never a silent absent");
    assert.match(v.blockingReasons.join("\n"), /Symbol\(bad\)/, "symbol getter: the fault names the symbol key");
    assert.match(v.blockingReasons.join("\n"), /cycle-2 T2/, "symbol getter: cites the T2 hardening");
  }
  // (b) caller-stuffed optionFaults is DISCARDED — fake faults
  // cannot be injected, and the channel stays internal.
  {
    assert.equal(boundaryVerdict([], EP, {}).cleanCloseAllowed, true, "baseline: empty prefix closes clean");
    const v = boundaryVerdict([], EP, { optionFaults: [{ recordId: "x", reason: "fake injected fault" }] } as unknown as Parameters<typeof boundaryVerdict>[2]);
    assert.equal(v.cleanCloseAllowed, true, "stuffed optionFaults: discarded, no fake block");
    assert.ok(!JSON.stringify(v.integrityFaults).includes("fake injected fault"), "stuffed optionFaults: the fake fault never surfaces");
  }
  // (c) non-enumerable OWN recognized key: a supplied checkerFaults
  // handoff defined non-enumerable LANDS (blocking) — the old spread
  // silently ignored it (fail-open on a handoff).
  {
    const o: Record<string, unknown> = {};
    Object.defineProperty(o, "checkerFaults", { value: [{ recordId: WVR1, reason: "non-enumerable handoff" }], enumerable: false });
    const v = boundaryVerdict([], EP, o as unknown as Parameters<typeof boundaryVerdict>[2]);
    assert.equal(v.needsOwner, true, "non-enumerable checkerFaults: the handoff lands and blocks");
    assert.ok(v.integrityFaults.some((f) => f.recordId === WVR1), "non-enumerable checkerFaults: reported on the handoff's record");
  }
});

// SIBLING (child process): Object.prototype pollution must NOT crash
// the verdict — the own-only snapshot never READS an inherited
// getter, so a prototype `ownerIdentity` getter counts as ABSENT and
// the F-V1 identity gate keeps blocking without throwing. Run in a
// CHILD so the test process's Object.prototype is never polluted.
test("gr-i cycle-2 T2 child-proto: an inherited (Object.prototype) throwing option getter is NEVER READ — the verdict treats it as absent and never crashes (child process, prototype never polluted in this process)", async () => {
  const modPath = new URL("../src/partition/escapes.js", import.meta.url); // dist/test -> dist/src at test runtime
  const script = `
    import { pathToFileURL } from 'node:url';
    const mod = await import(pathToFileURL(${JSON.stringify(modPath.pathname)}).href);
    Object.defineProperty(Object.prototype, 'ownerIdentity', { get() { throw new Error('proto boom'); }, configurable: true });
    const v = mod.boundaryVerdict([], 'ep-1', {});
    if (v.cleanCloseAllowed !== true) { console.error('EXPECTED the documented empty-prefix clean baseline (no consumption needs no identity) — the proto getter must not change semantics, got blocked'); process.exit(1); }
    if (JSON.stringify(v).includes('proto boom')) { console.error('the prototype getter must NEVER be read'); process.exit(1); }
    mod.boundaryNeedsOwner([], 'ep-1', {});
    mod.foldEscapeStates([], 'ep-1', {});
    console.log('CHILD-OK');
  `;
  const { spawnSync } = await import("node:child_process");
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 30_000 });
  assert.equal(r.status, 0, `child exited ${r.status}: ${r.stderr.slice(0, 300)}`);
  assert.ok(r.stdout.includes("CHILD-OK"), `child output: ${r.stdout.slice(0, 200)}`);
});

test("gr-i cycle-2 T3 (nested identity getters) docs/11:11016 + §14.12.3: a throwing getter on ownerIdentity.authority / .channelIsCharacterDevice crashes NEITHER the assurance check, NOR either intake door, NOR the verdict — it is a malformed identity (no assurance), BLOCKING, cited", () => {
  // CONFIRMED DEFECT (reviewer repro): ownerIdentityAssuranceCheck
  // read v.authority / v.channelIsCharacterDevice UNGUARDED —
  // { get authority(){throw} } propagated out of the check itself,
  // both doors, and the fold/pairing. Fix: both field reads guarded
  // INSIDE the check; a failed read is reported as malformed
  // ("nested read failed") and pairing consumes only the sanitized
  // null-prototype snapshot the check produced.
  const wv = waiverRecord();
  for (const field of ["authority", "channelIsCharacterDevice"] as const) {
    const inner: Record<string, unknown> = { ...(OI as { ownerIdentity: object }).ownerIdentity };
    Object.defineProperty(inner, field, { get() { throw new Error(`${field} boom`); }, enumerable: true });
    const opts = { ownerIdentity: inner } as unknown as Parameters<typeof boundaryVerdict>[2];
    const v: ReturnType<typeof boundaryVerdict> = boundaryVerdict([], EP, opts); // never throws (T3)
    assert.equal(v.needsOwner, true, `${field} getter: a malformed-carrier identity blocks`);
    assert.equal(v.cleanCloseAllowed, false, `${field} getter: never clean`);
    assert.match(v.blockingReasons.join("\n"), /nested field read FAILED/, `${field} getter: cited as a failed nested read`);
    assert.match(v.blockingReasons.join("\n"), /cycle-2 T3/, `${field} getter: cites the T3 hardening`);
    // Both doors refuse (doors-R3 posture: an identity whose fields
    // cannot be read carries no assurance; intake is refused).
    assert.equal(validateResolution(resolutionRecord(), escapeAtCycle1(), opts).ok, false, `${field} getter: resolution door refuses, never throws`);
    assert.equal(validateWaiver(wv, escapeAtCycle1(), opts).ok, false, `${field} getter: waiver door refuses, never throws`);
  }
});

test("gr-i cycle-2 T4 (hostile record fields) the never-throw contract HOLDS for getters: validateEscapeRecord / ownerActDigestValid return false (never throw) and a fold EXCLUDES an unreadable record with a BLOCKING fault (readablePrefix posture extended to FIELD reads)", () => {
  // CONFIRMED DEFECTS (reviewer repros): validateEscapeRecord threw
  // on { get kind(){throw} } despite the documented never-throws
  // door; ownerActDigestValid threw on { get payloadDigest(){throw} }
  // before its catch; fold traversal read r.kind/r.id unguarded.
  // Fix: every never-throw body is fully wrapped; the fold screens
  // records through a guarded field accessor and excludes an
  // unreadable record like a non-record entry, reported BLOCKING.
  const hostileKind = { get kind() { throw new Error("kind boom"); } } as unknown as EscapePrefixRecord;
  {
    let threw = false;
    let r: ReturnType<typeof validateEscapeRecord> | null = null;
    try { r = validateEscapeRecord(hostileKind); } catch { threw = true; }
    assert.equal(threw, false, "validateEscapeRecord: the door NEVER throws on a throwing field getter");
    assert.equal(r!.ok, false, "validateEscapeRecord: an unreadable record is refused");
    assert.match(r!.errors.join("|"), /UNREADABLE/, "validateEscapeRecord: cited as an unreadable field");
  }
  {
    let threw = false;
    let d = true;
    try { d = ownerActDigestValid({ kind: "owner-act", op: "x", get payloadDigest() { throw new Error("digest boom"); } } as unknown as EscapePrefixRecord); } catch { threw = true; }
    assert.equal(threw, false, "ownerActDigestValid: never throws on a throwing getter");
    assert.equal(d, false, "ownerActDigestValid: unreadable digest === mismatch === false");
  }
  {
    // The fold: a throwing-field record among valid ones — excluded,
    // reported, and the fold still processes the rest (never throws).
    const fold = foldEscapeStates([hostileKind, ...escapeAtCycle1()], EP, {});
    assert.ok(fold.integrityFaults.some((f) => /cycle-2 T4/.test(f.reason) && f.reason.includes("unreadable field")), "fold: the unreadable record is a reported BLOCKING fault (cycle-2 T4)");
    assert.equal(fold.escapes.length, 1, "fold: the unreadable record is EXCLUDED (only the valid escape is tracked)");
    assert.equal(escapeObligationPending([hostileKind, ...escapeAtCycle1()], EP, OI), true, "obligation: an unreadable record keeps the gate blocked");
    const v = boundaryVerdict([hostileKind, ...escapeAtCycle1()], EP, OI);
    assert.equal(v.cleanCloseAllowed, false, "verdict: a record the fold cannot read is never permission to close clean");
    assert.equal(validateEscapeRecord(escapeAtCycle1()[0]).ok, true, "non-vacuity: the WELL-FORMED escape record still passes the shape door");
  }
});

/* ================= cycle-3 F-round (orchestrator audit on ea1b06a) ================= */

test("gr-i cycle-3 F1 docs/11:11016 + §14.12.3: the verified identity snapshot REPLACES the raw carrier in the internal fold options — a stateful authority getter is read EXACTLY ONCE per sanitization pass through foldEscapeStates AND boundaryVerdict, and the consumption still verifies", () => {
  // AUDIT FINDING F1 (MEDIUM, orchestrator audit on ea1b06a):
  // ownerIdentityAssuranceCheck returned a sanitized snapshot and the
  // fold/pairing consumed the SNAPSHOT values, but the internal
  // options object produced by verdictFoldOptions still carried the
  // RAW caller carrier — behavior was correct BY COINCIDENCE (no
  // consumer happened to touch the raw object a second time), not by
  // guarantee. Fix: when the check returns valid, the snapshot
  // REPLACES the raw carrier in the internal options; every later
  // consumer (pairing per pair, the fold body, the doors the fold
  // invokes) reads only the null-prototype snapshot's data
  // properties — zero further Gets on the caller's object.
  const wv = waiverRecord();
  const waived: EscapePrefixRecord[] = [...escapeAtCycle1(), wv, waiverAct(wv, ACT_W1)];
  // Stateful carrier: the FIRST authority read is valid; every later
  // read returns a non-string. Exactly-once counting per call.
  const mk = () => {
    let reads = 0;
    const carrier = {
      get authority() { reads++; return reads === 1 ? TTY : 42; },
      channelIsCharacterDevice: true,
    };
    return { reads: () => reads, opts: { ownerIdentity: carrier } as unknown as Parameters<typeof boundaryVerdict>[2] };
  };
  {
    const id = mk();
    const fold = foldEscapeStates(waived, EP, id.opts); // never throws
    assert.equal(fold.ownerIdentityVerified, true, "F1: the verified first read yields verified=true (the good outcome is PRESERVED)");
    assert.equal(fold.escapes[0]!.state, "waived", "F1: the consumption still pairs and lands (the replacement never breaks pairing)");
    assert.equal(fold.integrityFaults.length, 0, "F1: no fault — the verified snapshot serves every consumer");
    assert.equal(id.reads(), 1, "F1: the authority getter was read EXACTLY ONCE across the whole fold (pairing + fold body + inner doors consume the snapshot, never the carrier)");
  }
  {
    const id = mk();
    const v = boundaryVerdict(waived, EP, id.opts); // never throws
    assert.equal(v.ownerIdentityVerified, true, "F1 verdict: verified from the single verified read");
    assert.equal(v.cleanCloseAllowed, true, "F1 verdict: unchanged clean behavior — the verified identity closes clean");
    assert.equal(id.reads(), 1, "F1: the verdict path (fold + consumptionIdentityUnassured) reads the getter EXACTLY ONCE — the sanitized snapshot feeds both");
  }
  {
    // The obligation gate gets the same guarantee (its raw-opts Get
    // now serves the sanitized snapshot to BOTH the fold and the
    // unassured-consumption helper) — fresh carrier (stateful by design).
    const id = mk();
    assert.equal(escapeObligationPending(waived, EP, id.opts), false, "F1: no obligation once the verified identity lifts the consumption");
    assert.equal(id.reads(), 1, "F1 obligation gate: the carrier is read EXACTLY ONCE too");
  }
  // The resolution shape pairs identically through the snapshot.
  {
    const rec = resolutionRecord();
    const resolved: EscapePrefixRecord[] = [...escapeAtCycle1(), rec, resolutionAct(rec, ACT_R1)];
    const id = mk();
    const fold = foldEscapeStates(resolved, EP, id.opts);
    assert.equal(fold.escapes[0]!.state, "resolved", "F1: resolution consumption lands through the snapshot");
    assert.equal(fold.ownerIdentityVerified, true, "F1: resolution path verified");
    assert.equal(id.reads(), 1, "F1: resolution pairing — exactly one authority Get on the caller object");
  }
  // Non-vacuity of the counter: a carrier that stays VALID on every
  // read but COUNTS them — each API call must perform EXACTLY ONE
  // Get per pass (the sanitization check), zero from consumers. (A
  // self-poisoning carrier could NOT prove this: after its one valid
  // read it is permanently INVALID, and an invalid carrier is
  // re-inspected by the fail-closed paths — reads legitimately >1.)
  {
    let gets = 0;
    const carrier = {
      get authority() { gets++; return TTY; },
      channelIsCharacterDevice: true,
    };
    const o = { ownerIdentity: carrier } as unknown as Parameters<typeof boundaryVerdict>[2];
    const v1 = boundaryVerdict(waived, EP, o);
    assert.equal(v1.ownerIdentityVerified, true, "F1 non-vacuity: call 1 verified");
    assert.equal(gets, 1, "F1 non-vacuity: call 1 — EXACTLY one Get (fold + gate consumed the snapshot, not the carrier)");
    const v2 = boundaryVerdict(waived, EP, o);
    assert.equal(v2.ownerIdentityVerified, true, "F1 non-vacuity: call 2 verified");
    assert.equal(gets, 2, "F1 non-vacuity: call 2 — exactly ONE more Get (one per sanitization pass — the per-pass single-Read is real, not a WeakSet cache artifact: the raw carrier is re-entered only by the sanitization check itself)");
  }
});

test("gr-i cycle-3 F2 docs/11 §14.12.3 (reported-never-silent): a has() returning a truthy NON-BOOLEAN is an uncertifiable membership handoff — nothing skipped, escape stays OPEN, and exactly ONE blocking fault citing F2 appears (the silent truthiness no-op is closed)", () => {
  // AUDIT FINDING F2 (LOW, orchestrator audit on ea1b06a): the T1
  // membership snapshot consumed has() through TRUTHINESS — {size:1,
  // has:()=>1} neither skipped the record nor reported anything: a
  // fail-CLOSED but SILENT no-op, violating the reported-never-silent
  // posture. Fix: a non-boolean return (decision OR confirming
  // re-read) is treated EXACTLY like a throwing has(): all decisions
  // discarded, all records retained, ONE blocking fault citing F2.
  const opts1 = { ...(OI as object), invalidIds: { size: 1, has: () => 1 } } as unknown as Parameters<typeof boundaryVerdict>[2];
  {
    const fold = foldEscapeStates(escapeAtCycle1(), EP, opts1); // never throws
    assert.deepEqual(fold.escapes.map((e) => e.state), ["open"], "F2: the escape stays OPEN — a truthy non-boolean skips nothing");
    const f2 = fold.integrityFaults.filter((f) => /cycle-3 F2/.test(f.reason));
    assert.equal(f2.length, 1, "F2: exactly ONE blocking membership fault cites the non-boolean contract");
    assert.match(f2[0]!.reason, /NON-BOOLEAN decision \(number\)/, "F2: the fault names the actual non-boolean type");
    assert.ok(!fold.integrityFaults.some((f) => f.reason.includes("skipped as proven invalid")), "F2: no P7 skip fault — no skip happened");
  }
  {
    const v = boundaryVerdict(escapeAtCycle1(), EP, opts1);
    assert.equal(v.cleanCloseAllowed, false, "F2: never clean");
    assert.deepEqual(v.openEscapeIds, [ESC1], "F2 verdict: the escape is retained and open");
    assert.equal(v.integrityFaults.filter((f) => /cycle-3 F2/.test(f.reason)).length, 1, "F2 verdict: the fault reaches the verdict");
  }
  // The "yes" variant (probe-A lineage: any non-boolean).
  {
    const optsYes = { ...(OI as object), invalidIds: { size: 1, has: () => "yes" } } as unknown as Parameters<typeof boundaryVerdict>[2];
    const v = boundaryVerdict(escapeAtCycle1(), EP, optsYes);
    assert.equal(v.cleanCloseAllowed, false, "F2 'yes': never clean");
    assert.deepEqual(v.openEscapeIds, [ESC1], "F2 'yes': nothing skipped");
    assert.equal(v.integrityFaults.filter((f) => /cycle-3 F2/.test(f.reason)).length, 1, "F2 'yes': one blocking fault");
  }
  // A non-boolean on the CONFIRMING re-read (boolean true, then 1)
  // breaks the stability contract the same way — F2, one fault.
  {
    let n = 0;
    const optsFlip = { ...(OI as object), invalidIds: { size: 1, has: () => (++n === 1 ? true : 1) } } as unknown as Parameters<typeof boundaryVerdict>[2];
    const v = boundaryVerdict(escapeAtCycle1(), EP, optsFlip);
    assert.deepEqual(v.openEscapeIds, [ESC1], "F2 confirm-read: the record is retained (all decisions discarded)");
    assert.equal(v.integrityFaults.filter((f) => /cycle-3 F2/.test(f.reason)).length, 1, "F2: the confirming re-read cites F2");
    assert.match(v.integrityFaults.find((f) => /cycle-3 F2/.test(f.reason))!.reason, /CONFIRMING re-read/, "F2: cited as the confirming-read non-boolean");
  }
  // Non-vacuity: a boolean FALSE stays a legitimate non-membership
  // answer — records retained AND no F2 fault (only the still-open
  // escape blocks).
  {
    const optsFalse = { ...(OI as object), invalidIds: { size: 1, has: () => false } } as unknown as Parameters<typeof boundaryVerdict>[2];
    const fold = foldEscapeStates(escapeAtCycle1(), EP, optsFalse);
    assert.equal(fold.integrityFaults.filter((f) => /cycle-3 F2/.test(f.reason)).length, 0, "F2 non-vacuity: boolean false is a real boolean — no F2 fault");
    assert.deepEqual(fold.escapes.map((e) => e.state), ["open"], "F2 non-vacuity: record kept, escape open (no membership claimed)");
  }
});

test("gr-i cycle-3 F3a docs/11 §14.12.3: a Proxy options object whose ownKeys trap THROWS never crashes any verdict API — the unreadable-options path is BLOCKING (cleanCloseAllowed false, fold survives, cited) — probe-a A2 pinned", () => {
  // AUDIT FINDING F3 (coverage gap): the cycle-2 T2 guards for a
  // THROWING Reflect.ownKeys / getOwnPropertyDescriptor had NO test
  // vector. Reviewer probe-a A2: boundaryVerdict([], EP, new
  // Proxy({}, {ownKeys(){throw}})). Pinned here for both the verdict
  // and the public fold.
  const mkProxy = () => new Proxy({ ownerIdentity: (OI as { ownerIdentity: object }).ownerIdentity }, { ownKeys() { throw new Error("pk"); } }) as unknown as Parameters<typeof boundaryVerdict>[2];
  {
    const v: ReturnType<typeof boundaryVerdict> = boundaryVerdict(escapeAtCycle1(), EP, mkProxy()); // never throws (T2/F3a)
    assert.equal(v.cleanCloseAllowed, false, "F3a: ownKeys-trap throw — never clean");
    assert.equal(v.needsOwner, true, "F3a: blocks");
    assert.ok(v.integrityFaults.some((f) => /own key enumeration threw/.test(f.reason) && /cycle-2 T2\/X2/.test(f.reason)), "F3a: cites the unreadable-options path (the T2/X2 rule: an options object whose key set cannot be enumerated is unreadable — BLOCKING, never silent)");
  }
  {
    const fold = foldEscapeStates([], EP, mkProxy()); // never throws
    assert.equal(fold.integrityFaults.filter((f) => /own key enumeration threw/.test(f.reason)).length, 1, "F3a fold: exactly ONE unreadable-options fault");
    assert.equal(escapeObligationPending([], EP, mkProxy()), true, "F3a obligation: same gate, same refusal");
  }
});

test("gr-i cycle-3 F3b docs/11 §14.12.3: a Proxy options object whose getOwnPropertyDescriptor trap THROWS (recognized key supplied) never crashes — the recognized-option descriptor read failure is BLOCKING (cleanCloseAllowed false) — probe-a A3 pinned", () => {
  // Reviewer probe-a A3: boundaryVerdict([esc], EP, new Proxy
  // ({ownerIdentity: OI}, {getOwnPropertyDescriptor(){throw}})). The
  // key IS recognized and supplied; its descriptor read throws — the
  // T2 guard faults it BLOCKING rather than treating it as absent.
  const mkProxy = () => new Proxy({ ownerIdentity: (OI as { ownerIdentity: object }).ownerIdentity }, { getOwnPropertyDescriptor() { throw new Error("gopd"); } }) as unknown as Parameters<typeof boundaryVerdict>[2];
  {
    const v = boundaryVerdict(escapeAtCycle1(), EP, mkProxy()); // never throws (T2/F3b)
    assert.equal(v.cleanCloseAllowed, false, "F3b: gOPD-trap throw — never clean");
    assert.ok(v.integrityFaults.some((f) => /fold option "ownerIdentity" is unreadable \(its descriptor read threw\)/.test(f.reason) && /cycle-2 T2/.test(f.reason)), "F3b: cites the descriptor-read failure on the recognized option (docs/11 §14.12.3 — never silently absent)");
    assert.deepEqual(v.openEscapeIds, [ESC1], "F3b: the escape stays open (no identity consumed anything)");
  }
  {
    const fold = foldEscapeStates(escapeAtCycle1(), EP, mkProxy()); // never throws
    assert.equal(fold.integrityFaults.filter((f) => /descriptor read threw/.test(f.reason)).length, 1, "F3b fold: exactly ONE descriptor fault");
  }
});

test("gr-i cycle-3 F3c docs/11 §14.12.3 + audit-4c F4 rule-(a): a throwing getter on a NON-TRAVERSED field ('extra') is pinned to its ACTUAL documented source — the shape door's Object.keys NAME listing (the getter is NEVER CALLED), producing a malformed-record blocking fault, NOT the T4 field screening", () => {
  // AUDIT FINDING F3(c) (reviewer probe-a A4): a record with
  // Object.defineProperty(r,'extra',{get(){throw},enumerable:true}).
  // The CURRENT behavior is cleanCloseAllowed=false with ONE fault —
  // and reading WHY matters: the T4 field screening only lists
  // TRAVERSED_FIELDS, so 'extra' passes the screening untouched (the
  // screening would fault only on a traversed field, cf. the T4
  // vector's throwing `kind`). The fault ACTUALLY comes from the
  // shape door (validateEscapeRecordInner): Object.keys lists field
  // NAMES without invoking any getter, so 'extra' is reported as an
  // unknown top-level field and the record fails its shape door —
  // an audit-4c F4 rule-(a) malformed-record fault. Pin the ACTUAL
  // reason and the never-invoked getter (counter stays 0), so a
  // future refactor cannot silently relocate the fault.
  let calls = 0;
  const rec: EscapePrefixRecord = { ...escapeAtCycle1()[0]! };
  Object.defineProperty(rec, "extra", { get() { calls++; throw new Error("extra boom"); }, enumerable: true });
  const v: ReturnType<typeof boundaryVerdict> = boundaryVerdict([rec], EP, OI); // never throws (F3c)
  assert.equal(v.cleanCloseAllowed, false, "F3c: the throwing-extra record blocks clean closure");
  assert.equal(v.integrityFaults.length, 1, "F3c: exactly ONE fault (probe-a A4: faults=1)");
  const f = v.integrityFaults[0]!;
  assert.equal(f.recordId, ESC1, "F3c: the fault names the record id (shape-door lineage reads the traversed id — readable)");
  assert.match(f.reason, /malformed scope-escape record \(shape door: wire shape: unknown top-level field "extra"/, "F3c: the fault comes from the SHAPE DOOR unknown-field rule (Object.keys NAME listing), NOT from the T4 traversed-field screening — the ACTUAL documented reason");
  assert.ok(!/unreadable field/.test(f.reason), "F3c: NOT a T4 unreadable-field fault — 'extra' is not a traversed field");
  assert.equal(calls, 0, "F3c: the hostile getter was NEVER INVOKED (keys are matched by NAME) — the trap stays untriggered");
  assert.deepEqual(v.openEscapeIds, [], "F3c: the malformed escape never opens an obligation entry (the shape door refuses it; the fault itself blocks)");
  // Contrast pin (the OTHER path): a throwing getter on a TRAVERSED
  // field IS the T4 screening fault — distinguishing the two sources.
  const rec2: EscapePrefixRecord = { ...escapeAtCycle1()[0]! };
  Object.defineProperty(rec2, "ts", { get() { throw new Error("ts boom"); }, enumerable: true });
  const v2 = boundaryVerdict([rec2], EP, OI);
  assert.ok(v2.integrityFaults.some((f2) => /unreadable field/.test(f2.reason) && /cycle-2 T4/.test(f2.reason)), "F3c contrast: a traversed-field throwing getter IS the T4 unreadable-field fault (probe-a A5 behavior pinned alongside)");
});

/* ============ cycle-3 G-round (terra audit on 1a12264) ============= */

test("gr-i cycle-3 G1 (BLOCKER) docs/11:11016 + §14.12.3 fail-closed + reported-never-silent: an identity whose first assurance read THREW is a durable failure — the stored result, not a re-read of the carrier, decides every consumer: cleanCloseAllowed false, ownerIdentityVerified false, ONE blocking fault, the carrier never successfully re-read (throws-then-valid never verifies)", () => {
  // AUDIT FINDING G1 (terra-v3-A BLOCKER, reproduced against dist at
  // 1a12264): the F1 block DISCARDED the invalid assurance result and
  // left the raw carrier on the internal options; the fold body's own
  // check then re-read the carrier with a FRESH counter — a getter
  // that threw ONCE then returned valid got verified=true with TWO
  // reads and ZERO faults. Fix: the check runs ONCE per sanitization
  // pass and the COMPLETE result is stored; an invalid result DELETES
  // the raw carrier (symbol-keyed IDENTITY_FAILURE) and every
  // consumer (fold body, pairing) routes off the stored fact.
  const mkThrowOnce = () => {
    let n = 0;
    const carrier = {
      get authority() { if (++n === 1) throw new Error("bad"); return TTY; },
      channelIsCharacterDevice: true,
    };
    return { reads: () => n, opts: { ownerIdentity: carrier } as unknown as Parameters<typeof boundaryVerdict>[2] };
  };
  {
    const id = mkThrowOnce();
    const v: ReturnType<typeof boundaryVerdict> = boundaryVerdict([], EP, id.opts); // never throws
    assert.equal(v.cleanCloseAllowed, false, "G1: the first failed read blocks clean closure — the throws-then-valid carrier NEVER verifies");
    assert.equal(v.ownerIdentityVerified, false, "G1: an identity whose read ever failed carries NO assurance");
    assert.equal(v.integrityFaults.length, 1, "G1: exactly ONE blocking fault per pass (single origin — the stored result)");
    assert.match(v.integrityFaults[0]!.reason, /nested field read FAILED/, "G1: the fault cites the failed nested read (cycle-2 T3 IDENTITY_NESTED_READ_FAULT lineage)");
    assert.match(v.integrityFaults[0]!.reason, /cycle-2 T3/, "G1: cited on the T3 lineage");
    assert.equal(id.reads(), 1, "G1: EXACTLY one Get on the carrier — the throwing first read is its LAST touch (the carrier is never re-read)");
  }
  {
    const id = mkThrowOnce();
    const fold = foldEscapeStates([], EP, id.opts); // never throws
    assert.equal(fold.ownerIdentityVerified, false, "G1 fold: verified=false off the stored failure");
    assert.equal(fold.integrityFaults.length, 1, "G1 fold: exactly ONE identity fault");
    assert.match(fold.integrityFaults[0]!.reason, /nested field read FAILED/, "G1 fold: cited");
    assert.equal(id.reads(), 1, "G1 fold: the carrier is touched exactly once — the failed read is terminal");
  }
  {
    const id = mkThrowOnce();
    assert.equal(escapeObligationPending([], EP, id.opts), true, "G1 obligation gate: the stored failure blocks");
    assert.equal(id.reads(), 1, "G1 obligation gate: still one Get — one sanitization pass, one check");
  }
  // The PAIRING routes off the stored failure too: a consumed prefix
  // must refuse every claimed pair without a second carrier touch.
  {
    const id = mkThrowOnce();
    const wv = waiverRecord();
    const waived: EscapePrefixRecord[] = [...escapeAtCycle1(), wv, waiverAct(wv, ACT_W1)];
    const v = boundaryVerdict(waived, EP, id.opts); // never throws
    assert.equal(v.cleanCloseAllowed, false, "G1 pairing: the identity failure blocks the consumption");
    assert.equal(v.ownerIdentityVerified, false, "G1 pairing: unverified off the stored fact");
    assert.equal(id.reads(), 1, "G1 pairing: the pairing never re-reads the carrier — one Get for the whole pass");
    assert.ok(v.integrityFaults.some((f) => /nested field read FAILED/.test(f.reason)), "G1 pairing: the blocking fault reaches the verdict");
  }
  // The direct check keeps its T3 semantics (one guarded pass).
  {
    const id = mkThrowOnce();
    const r = ownerIdentityAssuranceCheck((id.opts as { ownerIdentity: unknown }).ownerIdentity);
    assert.equal(r.valid, false, "G1 check: the first failed read invalidates");
    assert.match(r.fault!.reason, /nested field read FAILED/, "G1 check: cited");
    assert.equal(id.reads(), 1, "G1 check: the check itself stops at the failed read");
  }
  // NON-VACUITY (existing F1 semantics stand): a carrier that throws
  // on read 2 only is never read twice per pass — the FIRST read is
  // valid and the consumption verifies clean, with exactly one Get.
  {
    let n = 0;
    const carrier = {
      get authority() { if (++n === 2) throw new Error("bad"); return TTY; },
      channelIsCharacterDevice: true,
    };
    const opts = { ownerIdentity: carrier } as unknown as Parameters<typeof boundaryVerdict>[2];
    const v = boundaryVerdict([], EP, opts);
    assert.equal(v.cleanCloseAllowed, true, "G1 non-vacuity: a first read that succeeds still closes clean");
    assert.equal(v.ownerIdentityVerified, true, "G1 non-vacuity: the valid first read verifies");
    assert.equal(n, 1, "G1 non-vacuity: exactly one Get — the never-read-twice contract makes the read-2 trap unreachable");
  }
});

test("gr-i cycle-3 G2 (BLOCKER) docs/11 §14.12.3 + docs/11:11016: a REVOKED Proxy identity crashes NOTHING — the shape screening is guarded; every exported surface returns verified=false with ONE blocking fault citing G2, never a throw", () => {
  // AUDIT FINDING G2 (terra-v3-A BLOCKER, reproduced against dist at
  // 1a12264): ownerIdentityAssuranceCheck called Array.isArray(v)
  // UNGUARDED — a revoked Proxy (typeof stays "object") throws
  // "Cannot perform 'IsArray' on a proxy that has been revoked" out
  // of boundaryVerdict. Fix: the shape screening runs under a guard;
  // ANY screening exception is the IDENTITY_UNREADABLE_FAULT (a
  // carrier whose existence cannot be screened carries no assurance).
  const mk = (): { opts: Parameters<typeof boundaryVerdict>[2]; proxy: unknown } => {
    const { proxy, revoke } = Proxy.revocable({ authority: TTY, channelIsCharacterDevice: true }, {});
    revoke();
    return { opts: { ownerIdentity: proxy } as unknown as Parameters<typeof boundaryVerdict>[2], proxy };
  };
  {
    const id = mk();
    let v: ReturnType<typeof boundaryVerdict> | null = null;
    try { v = boundaryVerdict([], EP, id.opts); } catch (e) { assert.fail(`G2: boundaryVerdict THREW (${(e as Error).message}) — the check must never throw`); }
    assert.equal(v!.ownerIdentityVerified, false, "G2: an unreadable carrier verifies nothing");
    assert.equal(v!.cleanCloseAllowed, false, "G2: blocked fail closed");
    assert.equal(v!.integrityFaults.length, 1, "G2: exactly ONE blocking fault");
    assert.match(v!.integrityFaults[0]!.reason, /cycle-3 G2/, "G2: the fault cites G2");
  }
  {
    const id = mk();
    const r = ownerIdentityAssuranceCheck(id.proxy); // the choke point itself
    assert.equal(r.valid, false, "G2 check: revoked proxy => invalid");
    assert.ok(r.fault !== null && /cycle-3 G2/.test(r.fault.reason), "G2 check: the unreadable fault cites G2");
    assert.equal(r.identity, null, "G2 check: no identity escapes the failed screen");
  }
  {
    const id = mk();
    const fold = foldEscapeStates([], EP, id.opts); // never throws
    assert.equal(fold.ownerIdentityVerified, false, "G2 fold: unverified");
    assert.ok(fold.integrityFaults.some((f) => /cycle-3 G2/.test(f.reason)), "G2 fold: cited");
    assert.equal(escapeObligationPending([], EP, id.opts), true, "G2 obligation: same gate blocks");
  }
  // Both intake doors refuse (never throw) — the check is shared.
  {
    const id = mk();
    assert.equal(validateResolution(resolutionRecord(), escapeAtCycle1(), id.opts).ok, false, "G2: resolution door refuses, never throws");
    assert.equal(validateWaiver(waiverRecord(), escapeAtCycle1(), id.opts).ok, false, "G2: waiver door refuses, never throws");
  }
});

test("gr-i cycle-3 G3 (BLOCKER) docs/11 §14.12.3 reported-never-silent: a Proxy whose getOwnPropertyDescriptor trap THROWS on an UNRECOGNIZED enumerated key is a BLOCKING unreadable option — the T2 doctrine does not care about the key's name", () => {
  // AUDIT FINDING G3 (terra-v3-A BLOCKER, reproduced against dist at
  // 1a12264): descriptor-read failures faulted ONLY recognized keys;
  // an enumerated unknown key ('extra') whose gOPD trap threw vanished
  // silently and boundaryVerdict([],EP,opts) closed CLEAN. Fix: ANY
  // enumerated own key whose descriptor read threw (recognized or
  // not, string or symbol) is ONE blocking optionFaults entry; the
  // unrecognized-IGNORED rule survives ONLY for descriptor reads that
  // SUCCEEDED (readable-but-irrelevant unknowns stay harmless).
  const mkProxy = () => new Proxy({ extra: 123 }, { getOwnPropertyDescriptor() { throw new Error("bad"); } }) as unknown as Parameters<typeof boundaryVerdict>[2];
  {
    const v: ReturnType<typeof boundaryVerdict> = boundaryVerdict([], EP, mkProxy()); // never throws
    assert.equal(v.needsOwner, true, "G3: an uninspectable enumerated key blocks");
    assert.equal(v.cleanCloseAllowed, false, "G3: never silently clean");
    const g3 = v.integrityFaults.filter((f) => /cycle-3 G3/.test(f.reason));
    assert.equal(g3.length, 1, "G3: exactly ONE blocking fault");
    assert.match(g3[0]!.reason, /fold option "extra" is unreadable/, "G3: the fault names the unknown key");
  }
  {
    const fold = foldEscapeStates([], EP, mkProxy()); // never throws
    assert.equal(fold.integrityFaults.filter((f) => /cycle-3 G3/.test(f.reason)).length, 1, "G3 fold: one fault");
    assert.equal(escapeObligationPending([], EP, mkProxy()), true, "G3 obligation: same gate blocks");
  }
  // NON-VACUITY: a NORMAL object with an unknown enumerable key stays
  // harmless (readable-but-irrelevant options are still ignored).
  {
    assert.equal(boundaryVerdict([], EP, {}).cleanCloseAllowed, true, "G3 non-vacuity: empty baseline clean");
    const v = boundaryVerdict([], EP, { extra: 123 } as unknown as Parameters<typeof boundaryVerdict>[2]);
    assert.equal(v.cleanCloseAllowed, true, "G3 non-vacuity: a readable unknown option is harmless");
    assert.equal(v.integrityFaults.length, 0, "G3 non-vacuity: zero faults for a readable unknown key");
  }
});

/* ================= cycle-4 (terra-v3-B blockers) ================== */

test("gr-i cycle-4 B1 (BLOCKER) docs/11:11016 + §14.12.3: a carrier whose assurance read FAILED is DURABLY unassuried — the SAME poisoned carrier in a FRESH verdict pass is refused BEFORE any further Get (throws-then-valid never verifies cross-pass), with exactly one cited blocking fault on every surface", () => {
  // AUDIT FINDING B1 (terra-v3-B BLOCKER, reproduced against dist at
  // 1a558bc): the cycle-3 G1 storage was PER-PASS — a getter that
  // throws on read #1 then returns valid on read #2 verified cleanly
  // in a fresh pass with ZERO faults: the failure evidence died with
  // the pass while the carrier outlived it. Fix: a module-level
  // WeakSet (FAILED_IDENTITY_CARRIERS) marks every carrier whose
  // read/screening ever failed; the choke point consults it BEFORE
  // touching the carrier (zero extra Gets — a poisoned getter is
  // never granted a second look, nor a second chance to erase its
  // own evidence).
  let n = 0;
  const carrier = {
    get authority() { if (++n === 1) throw new Error("bad"); return TTY; },
    channelIsCharacterDevice: true,
  };
  const v1 = boundaryVerdict([], EP, { ownerIdentity: carrier } as unknown as Parameters<typeof boundaryVerdict>[2]);
  assert.equal(v1.cleanCloseAllowed, false, "B1 pass 1: the failed read blocks");
  assert.equal(v1.ownerIdentityVerified, false, "B1 pass 1: unverified");
  // THE cross-pass vector: SAME carrier, brand-new opts wrapper.
  const v2 = boundaryVerdict([], EP, { ownerIdentity: carrier } as unknown as Parameters<typeof boundaryVerdict>[2]);
  assert.equal(v2.cleanCloseAllowed, false, "B1 pass 2: durability — STILL blocked");
  assert.equal(v2.ownerIdentityVerified, false, "B1 pass 2: unverified stays unverified");
  assert.equal(v2.integrityFaults.length, 1, "B1 pass 2: exactly ONE fault (the durable fault REPLACES, never joins)");
  assert.match(v2.integrityFaults[0]!.reason, /DURABLY UNASSURED|cycle-3 B1/, "B1 pass 2: the fault names the durable refusal");
  assert.equal(n, 1, "B1: pass 2 ran ZERO further Gets on the carrier (refused before touching)");
  // fold + obligation surfaces agree on the poisoned carrier
  let m = 0;
  const carrier2 = {
    get authority() { if (++m === 1) throw new Error("bad"); return TTY; },
    channelIsCharacterDevice: true,
  };
  boundaryVerdict([], EP, { ownerIdentity: carrier2 } as unknown as Parameters<typeof boundaryVerdict>[2]); // poison pass
  const f = foldEscapeStates([], EP, { ownerIdentity: carrier2 } as unknown as Parameters<typeof boundaryVerdict>[2]);
  assert.equal(f.ownerIdentityVerified, false, "B1 fold: durable refusal");
  assert.ok(f.integrityFaults.some((x) => /DURABLY UNASSURED|cycle-3 B1/.test(x.reason)), "B1 fold: cited");
  assert.equal(escapeObligationPending([], EP, { ownerIdentity: carrier2 } as unknown as Parameters<typeof boundaryVerdict>[2]), true, "B1 obligation: same gate blocks");
  assert.equal(m, 1, "B1: the fold+obligation passes together ran NO further Get");
});

test("gr-i cycle-4 B2 (BLOCKER) docs/11 §14.12.3: an option getter that summons the gate AGAINST ITS OWN carrier mid-sanitization is refused fail closed — the OUTER pass carries a cited blocking fault, is unverified and un-clean (the discarded nested result cannot launder the attack), future passes of the carrier are durably refused, and a fresh-wrapper cascade is DEPTH-BOUNDED (no RangeError ever escapes an exported API)", () => {
  // AUDIT FINDING B2 (terra-v3-B BLOCKER, reproduced against dist at
  // 1a558bc): `get ownerIdentity() { boundaryVerdict([], ep, opts);
  // return validIdentity; }` — the nested call hit a FRESH
  // sanitization, its result was discarded by the getter, and the
  // outer verdict came back verified=true, clean=true, ZERO faults:
  // the gate was invoked mid-inspection and nothing was reported.
  // Fix (a): an IN_FLIGHT_OPTS WeakSet — a reentrant same-carrier
  // pass is refused WITHOUT re-reading the carrier and MARKS it; the
  // outer pass consults the mark after its own sanitization and
  // carries the REENTRY_FAULT (one blocking integrity fault via the
  // X2 channel) + forced ownerIdentityVerified=false; the carrier
  // joins FAILED_IDENTITY_CARRIERS so EVERY later pass is refused
  // too (B1 doctrine: it lied once). Fix (b): MAX_GATE_DEPTH=64 on
  // the exported gates bounds fresh-wrapper cascades — over-depth
  // calls return a fully-formed BLOCKING verdict/fold without doing
  // the work; the stack limit is never reached inside the module.
  const identity = { authority: TTY, channelIsCharacterDevice: true };
  let calls = 0;
  const opts: Record<string, unknown> = {
    get ownerIdentity() {
      calls++;
      if (calls <= 3) boundaryVerdict([], EP, opts as Parameters<typeof boundaryVerdict>[2]); // reenter, SAME carrier
      return identity;
    },
  };
  let v: ReturnType<typeof boundaryVerdict>;
  try {
    v = boundaryVerdict([], EP, opts as unknown as Parameters<typeof boundaryVerdict>[2]);
  } catch (e) {
    return assert.fail(`B2: the outer call THREW (${(e as Error).message}) — never crash`);
  }
  assert.equal(calls, 1, "B2: the getter ran ONCE — the reentrant pass never re-read the carrier");
  assert.equal(v!.cleanCloseAllowed, false, "B2: the OUTER verdict is un-clean (the discarded nested result cannot launder the attack)");
  assert.equal(v!.ownerIdentityVerified, false, "B2: an attacking carrier verifies NOTHING");
  assert.equal(v!.integrityFaults.length, 1, "B2: exactly ONE blocking fault");
  assert.match(v!.integrityFaults[0]!.reason, /cycle-3 B2/, "B2: the fault cites the reentry");
  // DURABLE: every later pass of the attacking carrier is refused
  const v3 = boundaryVerdict([], EP, opts as unknown as Parameters<typeof boundaryVerdict>[2]);
  assert.equal(v3.cleanCloseAllowed, false, "B2 future pass: refused");
  assert.equal(v3.ownerIdentityVerified, false, "B2 future pass: unverified forever");
  assert.match(v3.integrityFaults[0]!.reason, /cycle-3 B2/, "B2 future pass: cited");
  // (b) DEPTH BOUND: a fresh wrapper per level — a same-carrier
  // guard cannot (and need not) refuse these; the duty is BOUNDED:
  // the cascade stops at MAX_GATE_DEPTH and the outer call RETURNS
  // (never a RangeError, never a hang).
  let depth = 0;
  const mk = (): Parameters<typeof boundaryVerdict>[2] => {
    depth++;
    return {
      get ownerIdentity() {
        if (depth < 600) boundaryVerdict([], EP, mk());
        return identity;
      },
    } as Parameters<typeof boundaryVerdict>[2];
  };
  let outer: ReturnType<typeof boundaryVerdict> | null = null;
  try {
    outer = boundaryVerdict([], EP, mk());
  } catch (e) {
    return assert.fail(`B2 depth: RangeError/throw escaped the exported API (${(e as Error).constructor.name}) — the cascade must be BOUNDED`);
  }
  assert.ok(depth <= 66, `B2 depth: the cascade stopped at ${depth} (bound MAX_GATE_DEPTH=64, never 600)`);
  assert.equal(outer!.cleanCloseAllowed, false, "B2 depth: the outermost verdict is BLOCKING (the truncated inner work never claims clean)");
  assert.ok(outer!.integrityFaults.length >= 1, "B2 depth: reported, never silent");
});

/* ============ cycle-5 (terra-v4-A blockers on a75b11c) ============= */

test("gr-i depth laundering through escapeObligationPending and boundaryNeedsOwner (BLOCKER, terra-v4-A cycle-4): a fresh-wrapper getter cascade that DISCARDS the inner over-depth refusals still leaves the obligation PENDING — the laundering rule mirrors boundaryVerdict onto the boolean gates (refusal counter snapshotted BEFORE the option evaluation), and a clean later call stays non-vacuously false", () => {
  // AUDIT FINDING (terra-v4-A BLOCKER 1, reproduced against dist at
  // a75b11c): escapeObligationPending sanitized its options FIRST
  // and never consulted the global refusal counter — a getter
  // cascade whose nested TRUEs were thrown away made the OUTER call
  // return pending=false on a subtree whose evaluation was refused
  // past the bound (fail-open: an unread subtree claimed no
  // obligation). Fix: snapshot GATE_REFUSALS BEFORE the option
  // evaluation; any refusal inside this call's own window keeps the
  // obligation PENDING (docs/11 §14.12.3: an unverifiable input is
  // never evidence of absence).
  const identity = { authority: TTY, channelIsCharacterDevice: true };
  let depth = 0;
  const cascading = (): Record<string, unknown> => ({
    get ownerIdentity() {
      depth++;
      if (depth < 600) escapeObligationPending([], EP, cascading());
      return identity;
    },
  });
  assert.equal(escapeObligationPending([], EP, cascading()), true,
    "pending cascade: the truncated subtree keeps the obligation PENDING (never laundered to false)");
  assert.ok(depth <= 66, `pending cascade: bounded at the gate depth (${depth} frames, never 600)`);
  let depth2 = 0;
  const cascadingNeeds = (): Record<string, unknown> => ({
    get ownerIdentity() {
      depth2++;
      if (depth2 < 600) boundaryNeedsOwner([], EP, cascadingNeeds());
      return identity;
    },
  });
  assert.equal(boundaryNeedsOwner([], EP, cascadingNeeds()), true,
    "boundaryNeedsOwner delegates to the same predicate: a refusal inside its window forces needsOwner=true");
  // NON-VACUITY: the rule is per-call-window, not sticky — an
  // ordinary clean call after the cascade still closes.
  assert.equal(escapeObligationPending([], "ep-clean", OI), false,
    "non-vacuity: a clean obligation call after the cascade is unaffected");
});

test("gr-i reentrant options durable refusal at both intake doors (BLOCKER, terra-v4-A cycle-4): a carrier the gate durably refused (same-carrier reentry) is REFUSED at validateResolution AND validateWaiver with a cited fault and ZERO further getter runs — intake no longer answers ok:true for a handoff the verdict gate blocks; non-identity option faults keep the documented door semantics (X2 pinned)", () => {
  // AUDIT FINDING (terra-v4-A BLOCKER 2, reproduced against dist at
  // a75b11c): the doors read raw opts.ownerIdentity BEFORE the
  // reentry guard and passed the blocked snapshot to pairing
  // unenforced — after the attack (blocked verdict, reads===1),
  // validateResolution/validateWaiver returned ok:true and ran the
  // hostile getter a SECOND time (fail-open intake; docs/11:11016
  // positive assurance + §14.12.3). Fix: both doors sanitize ONCE at
  // entry via verdictFoldOptions and enforce the result BEFORE
  // identity/pairing: carrier-refusal faults (reentrancy) and an
  // unreadable ownerIdentity refuse with zero raw re-reads; the
  // stored IDENTITY_FAILURE fact (cycle-3 G1 channel) refuses a
  // malformed/durably-failed identity; a non-identity unreadable
  // option keeps the door's matching semantics (the cycle-2 X2
  // vector pins it).
  const res = resolutionRecord();
  const wv = waiverRecord();
  for (const [name, door, rec] of [
    ["resolution", validateResolution, res],
    ["waiver", validateWaiver, wv],
  ] as const) {
    let reads = 0;
    const opts: Record<string, unknown> = {
      get ownerIdentity() {
        reads++;
        boundaryVerdict([], EP, opts); // same-carrier reentry mid-read
        return { authority: TTY, channelIsCharacterDevice: true };
      },
    };
    const v = boundaryVerdict([], EP, opts);
    assert.equal(v.cleanCloseAllowed, false, `${name}: the attacking verdict is blocked (cycle-4 B2)`);
    assert.equal(reads, 1, `${name}: the getter ran exactly once`);
    const d = door(rec as never, escapeAtCycle1() as never, opts as never);
    assert.equal(d.ok, false, `${name}: the ${name} door refuses the durably refused carrier`);
    assert.equal(reads, 1, `${name}: the door performs ZERO further Gets on the refused carrier`);
    assert.match(d.errors.join("\n"), /REFUSED|re-entr/i, `${name}: the refusal cites the carrier refusal`);
    // Non-vacuity at the door: a benign well-formed carrier after
    // the attack is unaffected (the mark belongs to the attacker).
    assert.equal(door(rec as never, escapeAtCycle1() as never, OI as never).ok, true,
      `${name}: non-vacuity — a benign door call after the attack still passes`);
  }
});

/* ============ cycle-6 (independent audit of 1a558bc..3ef77cb) ====== */

test("gr-i depth laundering through validateResolution and validateWaiver (BLOCKER, cycle-6 audit-B1): a fresh-wrapper getter cascade through an intake door is BOUNDED at MAX_GATE_DEPTH and the outer door REFUSES — an ok:true permission is never granted on an option evaluation truncated by over-depth refusals; a benign door call after the cascade still passes", () => {
  // AUDIT FINDING (cycle-6 audit-B1, BLOCKER, reproduced against
  // dist at 3ef77cb — probe-audit-door-cascade.mjs): the depth
  // bound + laundering rule (cycle-3 B2(b)) covered foldEscapeStates,
  // boundaryVerdict, and escapeObligationPending but NOT the intake
  // doors. `get ownerIdentity() { validateResolution(res, prefix,
  // mkFreshOpts()); return identity; }` cascaded 600 levels (each
  // level a NEW opts — the WeakSet reentry guard cannot see fresh
  // wrappers) and the OUTER door answered ok:true with ZERO errors
  // after its own option evaluation had been cut short by refusals
  // the getters discarded. The waiver door (the MORE privileged
  // act) had the same hole. Fix: both door wrappers enterGate() and
  // snapshot GATE_REFUSALS before the body — an over-depth door
  // call is a cited refusal (never a permission), and any refusal
  // inside the call's own window voids an ok:true (laundering rule,
  // docs/11 §14.12.3).
  const identity = { authority: TTY, channelIsCharacterDevice: true };
  const res = resolutionRecord();
  const wv = waiverRecord();
  for (const [name, door, rec] of [
    ["resolution", validateResolution, res],
    ["waiver", validateWaiver, wv],
  ] as const) {
    let depth = 0;
    const cascading = (): Record<string, unknown> => ({
      get ownerIdentity() {
        depth++;
        if (depth < 600) door(rec as never, escapeAtCycle1() as never, cascading() as never);
        return identity;
      },
    });
    let d: { ok: boolean; errors: string[] };
    try {
      d = door(rec as never, escapeAtCycle1() as never, cascading() as never);
    } catch (e) {
      assert.fail(`${name}: the outer door THREW (${(e as Error).constructor.name}) — the cascade must be BOUNDED, never a RangeError inside the module`);
      continue;
    }
    assert.ok(depth <= 66, `${name} cascade: bounded at the gate depth (${depth} frames, never 600)`);
    assert.equal(d.ok, false, `${name} cascade: the outer door REFUSES — an ok:true is a permission, never granted on a truncated subtree's behalf`);
    assert.match(d.errors.join("\n"), /depth|refus/i, `${name} cascade: the refusal is cited, never silent`);
    // NON-VACUITY: the rule is per-call-window — a benign door call
    // after the cascade is unaffected.
    assert.equal(door(rec as never, escapeAtCycle1() as never, OI as never).ok, true,
      `${name}: non-vacuity — a benign door call after the cascade still passes`);
  }
});

test("gr-i recompute door is depth-bound (cycle-6 audit-B1): an isInvalid predicate that nests the verdict API past the bound yields the laundering refusal — nothing PROVEN, validity UNKNOWN via the F-V3 channel (never the proven faultReport); an over-depth recompute call itself refuses conservatively — every escape stays OPEN, the trusted fold is never claimed", () => {
  // AUDIT FINDING (cycle-6 audit-B1 completeness, same class as the
  // door finding): authorityRecompute invokes a CALLER-SUPPLIED
  // predicate and folds twice — an unbound callback surface. Fix:
  // enterGate() bounds the call BOTH ways: (a) refusals inside the
  // call's window (isInvalid nested the API past the bound and
  // discarded the blocking results) ride the audit-5c4 F-V3
  // unknownValidity channel with the depth sentinel (never the
  // proven faultReport, docs/11:11043); (b) a recompute called OVER
  // the depth bound returns a conservative refusal (empty trusted
  // fold, every escape OPEN — an unscanned prefix is never claimed
  // consumed — and the same unknownValidity handoff).
  const prefix = [...escapeAtCycle1(), resolutionRecord()]; // the resolution is the privileged record the predicate checks
  let depth = 0;
  const deepIsInvalid = (_r: unknown): boolean => {
    depth++;
    if (depth < 600) authorityRecompute(prefix, EP, { isInvalid: deepIsInvalid });
    return false;
  };
  let out: ReturnType<typeof authorityRecompute>;
  try {
    out = authorityRecompute(prefix, EP, { isInvalid: deepIsInvalid });
  } catch (e) {
    assert.fail(`recompute depth: THREW (${(e as Error).constructor.name}) — bounded, never a RangeError`);
    return;
  }
  assert.ok(depth <= 66, `recompute laundering: cascade bounded (${depth} frames, never 600)`);
  assert.equal(out.disprovenAuthority, false, "recompute laundering: nothing is PROVEN from a truncated scan");
  assert.equal(out.faultReport, null, "recompute laundering: faultReport stays strictly the proven claim (docs/11:11043)");
  assert.notEqual(out.unknownValidity, null, "recompute laundering: the truncated scan is UNKNOWN validity via the F-V3 handoff");
  assert.match((out.unknownValidity?.checkedRecordIds ?? []).join(","), /depth-refusal/, "recompute laundering: the refusal is named on the handoff, never silent");
  // (b) THE OVER-DEPTH RECOMPUTE ITSELF: reached from past the bound
  // (a boundaryVerdict cascade whose innermost accepted frame calls
  // authorityRecompute one level too deep).
  let captured: ReturnType<typeof authorityRecompute> | null = null;
  let d = 0;
  const mk = (): Parameters<typeof boundaryVerdict>[2] => ({
    get ownerIdentity() {
      d++;
      if (d < 63) boundaryVerdict([], EP, mk());
      else captured = authorityRecompute(escapeAtCycle1(), EP, { isInvalid: () => false });
      return { authority: TTY, channelIsCharacterDevice: true };
    },
  });
  boundaryVerdict([], EP, mk());
  assert.notEqual(captured, null, "recompute over-depth: the past-bound call ran");
  const c = captured as unknown as ReturnType<typeof authorityRecompute>;
  assert.equal(c.disprovenAuthority, false, "recompute over-depth: a refused scan proves nothing");
  assert.equal(c.faultReport, null, "recompute over-depth: no proven claim from a refusal");
  assert.notEqual(c.unknownValidity, null, "recompute over-depth: the whole scan is UNKNOWN validity via F-V3");
  assert.equal(c.after.open.length, 1, "recompute over-depth: the escape stays OPEN — an unscanned prefix is never claimed consumed");
  assert.ok(c.after.integrityFaults.length >= 1, "recompute over-depth: the refusal is reported, never silent");
  // NON-VACUITY: a clean recompute after the cascades is unaffected.
  const clean = authorityRecompute(escapeAtCycle1(), EP, { isInvalid: () => false });
  assert.equal(clean.unknownValidity, null, "non-vacuity: a clean recompute after the cascades is unaffected");
  assert.equal(clean.after.open.length, 1, "non-vacuity: the escape was simply open all along (no resolution in that prefix)");
});
test("gr-i truncated after-fold rebuild (cycle-6 audit-B1 completeness, corrected by the cycle-6 double-check F1): a PRIVILEGED RECORD whose field getter cascades the verdict API past the bound during the after-fold yields the conservative rebuild — the FOLD-DERIVED claim (reopened) is held at [] and the escape is reported OPEN by the scan (an unscanned pairing is never claimed consumed), validity UNKNOWN via F-V3 with the depth sentinel — but the CHECKER-PROVEN invalidity (a completed isInvalid verdict from BEFORE the fold) is NEVER suppressed: disprovenAuthority stands and the faultReport carries exactly the proven claim with reopenedEscapeIds []. A clean recompute after the attack is unaffected", () => {
  // The gr-i depth test above bounds the CASCADE itself; this vector
  // exercises the SECOND half of the fix: the laundering rebuild that
  // fires when a refusal TRUNCATES the call's own after-fold (probe
  // probe-audit-recompute-afterrefused.mjs). The cascade fires on
  // EVERY read of the note (not a read count) so the branch is
  // selected deterministically regardless of how many times either
  // fold touches the field.
  const cascadePastBound = (): void => {
    let d = 0;
    const mk = (): Parameters<typeof boundaryVerdict>[2] => ({
      get ownerIdentity() {
        d++;
        if (d < 200) boundaryVerdict([], EP, mk());
        return { authority: TTY, channelIsCharacterDevice: true };
      },
    });
    boundaryVerdict([], EP, mk());
  };
  let reads = 0;
  const hostile = {
    ...resolutionRecord(),
    get note(): string {
      reads++;
      cascadePastBound(); // EVERY read: refusals land inside whichever fold reads the field
      return "owner widened scope for the vendored header";
    },
  } as unknown as EscapePrefixRecord;
  const prefix = [...escapeAtCycle1(), hostile];
  const out = authorityRecompute(prefix, EP, { isInvalid: (r) => r === hostile });
  assert.ok(reads >= 1, "precondition: the folds actually read the cascading field");
  // The after-fold carries the depth refusal — THE branch condition.
  assert.ok(
    out.after.integrityFaults.some((f) => /depth/.test(f.reason)),
    `after-fold carries the depth refusal (branch condition held): ${out.after.integrityFaults.map((f) => f.reason.slice(0, 40)).join("|")}`,
  );
  // Conservative rebuild on the FOLD-DERIVED half: reopened [] and
  // the escape reported OPEN (an unscanned pairing never claims
  // consumption). But the CHECKER half COMPLETED before the fold:
  // isInvalid(hostile) returned true successfully, so the proven
  // claim stands (cycle-6 double-check F1 — suppressing it would
  // launder a proven fault through an unrelated truncation).
  assert.equal(out.disprovenAuthority, true, "rebuild: checker-proven invalidity (a completed pre-fold verdict) is NEVER suppressed by a later truncation");
  assert.notEqual(out.faultReport, null, "rebuild: the proven claim rides faultReport (docs/11:11043 reserves it for PROVEN invalidity — invalidIds is proven)");
  assert.deepEqual([...(out.faultReport?.reopenedEscapeIds ?? [])], [], "rebuild: the faultReport carries NO fold-derived reopened claim (the truncated pairing proves nothing)");
  assert.ok((out.faultReport?.invalidRecordIds ?? []).includes(String((hostile as { id: string }).id)), "rebuild: the faultReport's proven half is exactly the completed checker verdicts");
  // Escapes are never claimed consumed: the open scan reports them OPEN.
  const open = out.after.open.map((e) => e.escapeId);
  assert.ok(open.includes(ESC1), `rebuild: the escape is reported OPEN by the conservative scan (never claimed consumed): ${open.join(",")}`);
  // Validity UNKNOWN via the F-V3 channel, with the sentinel named.
  assert.notEqual(out.unknownValidity, null, "rebuild: the truncated scan is UNKNOWN validity via F-V3");
  assert.match((out.unknownValidity?.checkedRecordIds ?? []).join(","), /depth-refusal/, "rebuild: the gate refusal is named on the handoff");
  // NON-VACUITY: a clean recompute after the attack is unaffected —
  // the full pairing (resolution + its consuming owner-act) still
  // resolves and carries NO unknown-validity handoff.
  const clean = authorityRecompute([...escapeAtCycle1(), resolutionRecord(), resolutionAct(resolutionRecord(), ACT_R1)], EP, { isInvalid: () => false });
  assert.equal(clean.unknownValidity, null, "non-vacuity: clean recompute after the attack has no unknownValidity");
  assert.equal(clean.after.escapes.find((e) => e.escapeId === ESC1)?.state, "resolved", "non-vacuity: the clean fold still pairs resolution+act to resolved (the attack left no global taint)");
});

test("gr-i truncated after-fold rebuild, NO proven invalidity (cycle-6 double-check F1 boundary): the same cascading-field attack with isInvalid always false rebuilds with faultReport null and disprovenAuthority false — the proven claim is reinstated ONLY when the checker actually proved something", () => {
  const cascadePastBound = (): void => {
    let d = 0;
    const mk = (): Parameters<typeof boundaryVerdict>[2] => ({
      get ownerIdentity() {
        d++;
        if (d < 200) boundaryVerdict([], EP, mk());
        return { authority: TTY, channelIsCharacterDevice: true };
      },
    });
    boundaryVerdict([], EP, mk());
  };
  const hostile = {
    ...resolutionRecord(),
    get note(): string {
      cascadePastBound();
      return "owner widened scope for the vendored header";
    },
  } as unknown as EscapePrefixRecord;
  const out = authorityRecompute([...escapeAtCycle1(), hostile], EP, { isInvalid: () => false });
  assert.ok(out.after.integrityFaults.some((f) => /depth/.test(f.reason)), "precondition: the after-fold carried the depth refusal");
  assert.equal(out.faultReport, null, "no checker verdict ⇒ the rebuild's proven half is empty ⇒ faultReport stays null");
  assert.equal(out.disprovenAuthority, false, "no checker verdict ⇒ nothing disproven");
  assert.notEqual(out.unknownValidity, null, "validity still UNKNOWN via F-V3 with the sentinel");
  assert.match((out.unknownValidity?.checkedRecordIds ?? []).join(","), /depth-refusal/, "sentinel named even with no proven claim");
});

test("gr-i over-depth refusal NEVER throws on hostile record fields (cycle-6 double-check F2): the conservative open-scan reads are GUARDED — an escape event whose id getter THROWS, presented to an over-depth authorityRecompute call, yields the conservative refusal (blocking result + F-V3 handoff intact), never an exception escaping the exported API", () => {
  // Reproduced pre-fix (node probe, cycle-6 double-check): the
  // ENTRY refusal blockedRecompute -> openScanEntries read
  // `r.kind`/`r.id` UNGUARDED, so a throwing getter escalated the
  // over-depth REFUSAL into a thrown exception — losing the blocking
  // result and the unknown-validity handoff, the exact never-throw
  // contract cycle-2 T4 pinned for every other surface.
  const hostileEscape = {
    ...escapeAtCycle1()[0],
    get id(): string {
      throw new Error("hostile id getter");
    },
  } as unknown as EscapePrefixRecord;
  let n = 0;
  let captured: ReturnType<typeof authorityRecompute> | undefined;
  let thrown: string | null = null;
  const mk = (): Parameters<typeof boundaryVerdict>[2] => ({
    get ownerIdentity() {
      n++;
      // Getters stop being read past the bound (an over-depth call
      // returns blockingVerdict WITHOUT touching its carrier), so the
      // deepest reachable getter read is n === MAX_GATE_DEPTH: at
      // that frame GATE_DEPTH is already at the bound, and a nested
      // authorityRecompute ENTERS over-bound -> the ENTRY refusal.
      if (n < 64) boundaryVerdict([], EP, mk());
      else if (captured === undefined) {
        try {
          captured = authorityRecompute([hostileEscape], EP, { isInvalid: () => false });
        } catch (e) {
          thrown = (e as Error).message;
        }
      }
      return { authority: TTY, channelIsCharacterDevice: true };
    },
  });
  boundaryVerdict([], EP, mk());
  assert.equal(thrown, null, `the over-depth refusal must never throw (cycle-2 T4 never-throw contract): ${thrown}`);
  assert.notEqual(captured, undefined, "the over-depth recompute call ran (and returned the refusal)");
  const c = captured as ReturnType<typeof authorityRecompute>;
  assert.equal(c.disprovenAuthority, false, "refusal: nothing proven");
  assert.equal(c.faultReport, null, "refusal: no proven claim from a refusal");
  assert.notEqual(c.unknownValidity, null, "refusal: validity UNKNOWN via F-V3 — the handoff survived the hostile getter");
  assert.match((c.unknownValidity?.checkedRecordIds ?? []).join(","), /depth-refusal/, "refusal: the gate refusal is named on the handoff");
  assert.ok(c.after.integrityFaults.length >= 1, "refusal: the depth fault is reported, never silent");
  for (const e of c.after.open) {
    assert.equal(e.state, "open", "refusal: every open-scan entry is OPEN by construction — nothing claimed consumed");
  }
  // NON-VACUITY: the same prefix at normal depth, and a clean
  // over-depth refusal on a benign prefix, both behave normally.
  const cleanDeep = (() => {
    let m = 0;
    let out: ReturnType<typeof authorityRecompute> | undefined;
    const mk2 = (): Parameters<typeof boundaryVerdict>[2] => ({
      get ownerIdentity() {
        m++;
        if (m < 64) boundaryVerdict([], EP, mk2());
        else if (out === undefined) out = authorityRecompute(escapeAtCycle1(), EP, { isInvalid: () => false });
        return { authority: TTY, channelIsCharacterDevice: true };
      },
    });
    boundaryVerdict([], EP, mk2());
    return out;
  })();
  assert.notEqual(cleanDeep?.unknownValidity, null, "non-vacuity: the benign over-depth refusal also carries the F-V3 handoff");
  assert.ok(cleanDeep?.after.open.some((e) => e.escapeId === ESC1 && e.state === "open"), "non-vacuity: the benign refusal still reports ESC1 OPEN — the F2 guard did not degrade the scan for readable records");
});

/* ================= audit-4c4 container-trap ========================= */

test("gr-i audit-4c4 container-trap: an UNSCANNABLE prefix carrier (throwing length) fails CLOSED on every surface — fold BLOCKING with the container fault cited + identity forced unverified, verdict blocks, round-forever reports the conservative TRUE, both intake doors refuse with a citation, consumption asserts nothing, every builder throws EscapeArgsError(\"prefix-unscannable\") and mints nothing, recompute rebuilds conservatively with the sentinel OPEN and the unscanned-record gap on the F-V3 channel — and a clean prefix is unaffected (non-vacuity)", () => {
  // Reproduced pre-fix (audit-4c4 terra F4): the container READ
  // itself (length / filter / indexed read / Symbol.iterator) on a
  // hostile Proxy threw out of every prefix-accepting surface, and
  // the first-generation safe scan answered an unscannable carrier
  // with a silent empty list — the LEAST assumable input produced
  // the MOST assumable output ("nothing open"). The doctrine now:
  // an unscannable prefix is never evidence of a clean one; every
  // surface refuses, cites, and reports (fold/doors/verdict) or
  // throws ONLY through the documented EscapeArgsError door.
  const throwingLength = new Proxy([...escapeAtCycle1()], {
    get(t, k, r) {
      if (k === "length") throw new Error("length trap");
      return Reflect.get(t, k, r);
    },
  }) as unknown as readonly EscapePrefixRecord[];

  // fold: BLOCKING, container fault cited, nothing consumed.
  const fold = foldEscapeStates(throwingLength, EP);
  assert.equal(fold.ownerIdentityVerified, false, "an unscannable prefix carries NO identity assurance");
  assert.ok(fold.integrityFaults.some((f) => /audit-4c4 container-trap/.test(f.reason)), fold.integrityFaults.map((f) => f.reason).join("|"));
  assert.ok(fold.errors.some((e) => /unscannable/.test(e)), fold.errors.join("|"));

  // verdict: blocks, cites the fault, identity unverified.
  const v = boundaryVerdict(throwingLength, EP, OI);
  assert.equal(v.needsOwner, true);
  assert.equal(v.cleanCloseAllowed, false);
  assert.equal(v.ownerIdentityVerified, false);
  assert.ok(v.integrityFaults.some((f) => /audit-4c4 container-trap/.test(f.reason)));

  // obligation predicate: fail closed (a refused scan never says "no obligation").
  assert.equal(escapeObligationPending(throwingLength, EP), true);

  // own-round fact: the conservative TRUE — a partial scan cannot
  // prove the absence of the escape event.
  assert.equal(roundUncleanForever(throwingLength, EP, 1), true);

  // intake doors: ok:false, cited, no permission.
  const res = validateResolution(resolutionRecord(), throwingLength, OI);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => /matching REFUSED/.test(e)), res.errors.join("|"));
  const wv = validateWaiver(waiverRecord(), throwingLength, OI);
  assert.equal(wv.ok, false);
  assert.ok(wv.errors.some((e) => /matching REFUSED/.test(e)), wv.errors.join("|"));

  // consumption one-for-one: asserts nothing.
  const cons = validateEscapeActConsumption(throwingLength, EP);
  assert.equal(cons.ok, false);
  assert.ok(cons.errors.some((e) => /consumption check REFUSED/.test(e)), cons.errors.join("|"));

  // builders: the ONLY throw is the documented EscapeArgsError door
  // with its own code — mint nothing on evidence it cannot read.
  const refuse = (fn: () => unknown) =>
    assert.throws(fn, (e: unknown) => e instanceof EscapeArgsError && e.code === "prefix-unscannable", `expected prefix-unscannable from ${fn}`);
  refuse(() => buildEscapeEvent({ id: ulid("E5C4"), ts: 300, episodeId: EP }, { cycle: 2, taskId: TASK_A, authId: AUTH_A, paths: ["p"], evidenceRef: "e" }, throwingLength));
  refuse(() => buildResolutionRecord({ id: ulid("R354"), ts: 301, episodeId: EP }, { escapeId: ESC1, taskId: TASK_A, decision: "accepted-widen", authId: AUTH_A, authority: TTY, note: "n" }, throwingLength));
  refuse(() => buildWaiverRecord({ id: ulid("W4V4"), ts: 302, episodeId: EP }, { escapeId: ESC1, authority: TTY }, throwingLength));
  refuse(() => constructResolutionAct({ id: ulid("AC74"), ts: 303, episodeId: EP, channel: TTY, sessionRef: null }, RES1, { escapeId: ESC1, taskId: TASK_A, decision: "accepted-widen", authId: AUTH_A, note: "n" }, throwingLength));
  refuse(() => constructWaiverAct({ id: ulid("ACW4"), ts: 304, episodeId: EP, channel: TTY, sessionRef: null }, WVR1, ESC1, throwingLength));

  // recompute: the partial scan is never claimed — the after-state
  // is rebuilt conservatively (sentinel OPEN, never empty), nothing
  // proven, and the unscanned-record gap rides F-V3.
  const rc = authorityRecompute(throwingLength, EP, { isInvalid: () => false });
  assert.equal(rc.disprovenAuthority, false, "a refused scan proves nothing");
  assert.equal(rc.faultReport, null);
  assert.notEqual(rc.unknownValidity, null, "unscanned privileged records are UNKNOWN validity, never silently absent");
  assert.ok(rc.after.open.length >= 1, "the conservative rebuild is never empty — empty reads as nothing-open");
  assert.ok(rc.after.open.every((e) => e.state === "open"));

  // mid-scan trap: entries scanned BEFORE the throw are RETAINED
  // OPEN (a partially-read escape is the least assumable state),
  // and the fault is cited — the pairing that would consume is
  // discarded.
  const midScanTrap = new Proxy([...escapeAtCycle1(), resolutionRecord(), resolutionAct(resolutionRecord(), ACT_R1)], {
    get(t, k, r) {
      if (k === "2") throw new Error("indexed-read trap");
      return Reflect.get(t, k, r);
    },
  }) as unknown as readonly EscapePrefixRecord[];
  const mid = foldEscapeStates(midScanTrap, EP);
  assert.ok(mid.open.some((e) => e.escapeId === ESC1 && e.state === "open"), "the partially-scanned escape is RETAINED OPEN — never consumed on a discarded pairing");
  assert.ok(mid.integrityFaults.some((f) => /audit-4c4 container-trap/.test(f.reason)));

  // NON-VACUITY: the identical records on a PLAIN array behave
  // normally — consumption happens, no container fault anywhere.
  const clean = [...escapeAtCycle1(), resolutionRecord(), resolutionAct(resolutionRecord(), ACT_R1)];
  const cleanFold = foldEscapeStates(clean, EP);
  assert.deepEqual(cleanFold.escapes.map((e) => e.state), ["resolved"]);
  assert.equal(cleanFold.integrityFaults.length, 0);
  assert.equal(roundUncleanForever(clean, EP, 2), false); // no cycle-2 escape -> genuinely not unclean
  assert.equal(validateEscapeActConsumption(clean, EP).ok, true);
});

test("gr-i cycle-8 terra audit findings 1+2+3: a NON-THROWING hostile length (NaN/-1/1.5/\"0\"/undefined/Infinity) is a FAULTED scan on every surface (a zero-iteration loop over an untrusted count is never a clean scan), and the ONE-TOUCH doctrine holds — a stateful carrier is scanned EXACTLY ONCE per pass (authorityRecompute folds both legs off the returned ContainerScan; the scan outcome rides pairEscapeActs' RETURNED pairing and openScanEntries' parameter, never module state) — the second read a stateful trap would fail never happens (non-vacuity: the same records as a plain array fold clean)", () => {
  // ---- finding 1: a Proxy length that RETURNS garbage without
  // throwing. Reproduced pre-fix: `prefix.length` answered NaN and
  // the guarded walk iterated zero times over an untrusted count —
  // indistinguishable from a clean empty prefix (fail-open). The
  // scan now validates the length is an integer in [0, 2^32-1]
  // BEFORE walking, so every such carrier is a faulted scan.
  const liarLength = (value: unknown): readonly EscapePrefixRecord[] =>
    new Proxy(escapeAtCycle1(), {
      get(t, k, r) {
        if (k === "length") return value;
        return Reflect.get(t, k, r);
      },
    }) as unknown as readonly EscapePrefixRecord[];
  for (const [label, value] of [
    ["NaN", NaN], ["-1", -1], ["1.5", 1.5], ["\"0\"", "0"], ["undefined", undefined], ["Infinity", Infinity],
  ] as const) {
    const carrier = liarLength(value);
    const fold = foldEscapeStates(carrier, EP);
    assert.ok(fold.integrityFaults.some((f) => /audit-4c4 container-trap/.test(f.reason)), `${label}: fold cites the container fault — an untrusted length is NEVER a clean scan`);
    assert.ok(fold.errors.some((e) => /unscannable/.test(e)), `${label}: fold errors`);
    assert.equal(fold.ownerIdentityVerified, false, `${label}: an untrusted carrier carries no identity assurance`);
    const v = boundaryVerdict(carrier, EP, OI);
    assert.equal(v.cleanCloseAllowed, false, `${label}: verdict blocks`);
    assert.equal(escapeObligationPending(carrier, EP), true, `${label}: obligation fails closed`);
    assert.equal(roundUncleanForever(carrier, EP, 1), true, `${label}: conservative TRUE`);
    const cons = validateEscapeActConsumption(carrier, EP);
    assert.equal(cons.ok, false, `${label}: consumption asserts nothing`);
    assert.ok(cons.errors.some((e) => /consumption check REFUSED/.test(e)), `${label}: consumption cited`);
    const res = validateResolution(resolutionRecord(), carrier, OI);
    assert.equal(res.ok, false, `${label}: resolution door refuses`);
    const rc = authorityRecompute(carrier, EP, { isInvalid: () => false });
    assert.notEqual(rc.unknownValidity, null, `${label}: unscanned records ride F-V3`);
    assert.ok(rc.after.open.every((e) => e.state === "open"), `${label}: rebuild never claims consumption on an untrusted count`);
    assert.throws(() => buildEscapeEvent({ id: ulid("E5C8"), ts: 310, episodeId: EP }, { cycle: 2, taskId: TASK_A, authId: AUTH_A, paths: ["p"], evidenceRef: "e" }, carrier), (e: unknown) => e instanceof EscapeArgsError && e.code === "prefix-unscannable", `${label}: builder refuses to mint`);
  }

  // ---- findings 2+3: ONE TOUCH per pass. A carrier that COUNTS
  // its own `length` reads. Pre-fix, authorityRecompute scanned the
  // raw carrier THREE times (before-fold, the privilege scan, the
  // after-fold) and the act builders TWICE (requireFreshAct, then
  // the openness lookups) — a stateful getter that passes the first
  // read and poisons the second could flip one leg of the fold
  // comparison while the module-level fault flag decided the other.
  // Post-fix every surface walks ONE returned scan.
  const counting = (recs: readonly EscapePrefixRecord[]) => {
    const state = { lengthReads: 0 };
    const carrier = new Proxy(recs.slice(), {
      get(t, k, r) {
        if (k === "length") { state.lengthReads++; return Reflect.get(t, k, r); }
        return Reflect.get(t, k, r);
      },
    }) as unknown as readonly EscapePrefixRecord[];
    return { carrier, state };
  };
  const consumed = [...escapeAtCycle1(), resolutionRecord(), resolutionAct(resolutionRecord(), ACT_R1)];
  {
    const { carrier, state } = counting(consumed);
    const rc = authorityRecompute(carrier, EP, { isInvalid: () => false });
    assert.equal(state.lengthReads, 1, "authorityRecompute touches the carrier ONCE (both folds + the privilege scan run off the returned scan)");
    assert.deepEqual(rc.after.escapes.map((e) => e.state), ["resolved"], "the single-touch recompute still folds correctly");
    assert.equal(rc.unknownValidity, null, "a complete single scan yields no phantom F-V3 gap");
  }
  {
    const { carrier, state } = counting(consumed);
    const fold = foldEscapeStates(carrier, EP);
    assert.equal(state.lengthReads, 1, "foldEscapeStates: ONE length read (pairing runs off the screened view, not a raw re-scan)");
    assert.deepEqual(fold.escapes.map((e) => e.state), ["resolved"]);
  }
  {
    const { carrier, state } = counting(consumed);
    validateEscapeActConsumption(carrier, EP);
    assert.equal(state.lengthReads, 1, "validateEscapeActConsumption: ONE touch");
  }
  {
    const { carrier, state } = counting(escapeAtCycle1());
    constructResolutionAct({ id: ulid("AC81"), ts: 311, episodeId: EP, channel: TTY, sessionRef: null }, RES1, { escapeId: ESC1, taskId: TASK_A, decision: "accepted-widen", authId: AUTH_A, note: "n" }, carrier);
    assert.equal(state.lengthReads, 1, "constructResolutionAct: ONE touch (requireFreshAct and the openness lookups share the pass's scan)");
  }
  {
    const { carrier, state } = counting(escapeAtCycle1());
    constructWaiverAct({ id: ulid("AC82"), ts: 312, episodeId: EP, channel: TTY, sessionRef: null }, WVR1, ESC1, carrier);
    assert.equal(state.lengthReads, 1, "constructWaiverAct: ONE touch");
  }
  // ---- the stateful trap itself: correct length FIRST, throws on
  // the SECOND read. Pre-fix this poisoned the recompute's later
  // scans (module flag + re-touch); post-fix the pass completes on
  // its single successful read — no fault, no throw, correct state.
  {
    let reads = 0;
    const stateful = new Proxy(consumed.slice(), {
      get(t, k, r) {
        if (k === "length") {
          reads++;
          if (reads > 1) throw new Error("second length read trap");
          return Reflect.get(t, k, r);
        }
        return Reflect.get(t, k, r);
      },
    }) as unknown as readonly EscapePrefixRecord[];
    const rc = authorityRecompute(stateful, EP, { isInvalid: () => false });
    assert.equal(reads, 1, "the stateful trap's SECOND read never happens");
    assert.equal(rc.unknownValidity, null, "one successful read is the pass's whole truth — no phantom fault, no re-probe");
    assert.deepEqual(rc.after.escapes.map((e) => e.state), ["resolved"]);
  }

  // NON-VACUITY: the identical records as a PLAIN array behave the
  // same as the counted-proxy results above.
  const plain = foldEscapeStates(consumed, EP);
  assert.deepEqual(plain.escapes.map((e) => e.state), ["resolved"]);
  assert.equal(plain.integrityFaults.length, 0);
});

test("gr-i cycle-8 audit follow-up: the PUBLIC fold accepts NO scan handoff (a runtime-forged ContainerScan is impossible by construction, not by validation), and a valid-RANGE but over-cap length (e.g. 2^32-1 over an empty Proxy target) is an instant REFUSAL — never a multi-billion-iteration synchronous walk (fail-open by exhaustion)", () => {
  // ---- HIGH fix: scanIn was removed from foldEscapeStates' public
  // signature. Reproduced pre-fix: `foldEscapeStates(hostile, ep,
  // {}, {records:[],faulted:false,rawLength:0})` was DYNAMICALLY
  // accepted (JS ignores the missing parameter's type) and the
  // forged scan replaced the real one — the throwing carrier folded
  // CLEAN with zero integrity faults. Post-fix the exported fold
  // ignores/exposes no fourth parameter: the scan always comes from
  // the module's own readablePrefix.
  const liar = new Proxy(escapeAtCycle1(), {
    get(t, k, r) {
      if (k === "length") throw new Error("hostile length");
      return Reflect.get(t, k, r);
    },
  }) as unknown as readonly EscapePrefixRecord[];
  const forged = { records: [], faulted: false, rawLength: 0 };
  const viaApply = (foldEscapeStates as unknown as (...a: unknown[]) => ReturnType<typeof foldEscapeStates>)(liar, EP, {}, forged);
  assert.ok(viaApply.integrityFaults.some((f) => /audit-4c4 container-trap/.test(f.reason)), "a forged scan argument changes NOTHING — the public fold derives its own scan");
  assert.equal(viaApply.ownerIdentityVerified, false, "and the refusal keeps its teeth");
  assert.equal(typeof (foldEscapeStates as unknown as { length: number }).length, "number", "the fold has a fixed arity (the scan seam exists only on the non-exported implementation)");

  // ---- MEDIUM fix: the walk is CAPPED. Reproduced pre-fix: a
  // Proxy reporting length 2^32-1 over an EMPTY target passes the
  // integer-range check and the guarded walk spins synchronously
  // toward 4.29 BILLION indexed reads (measured: 100k reads before
  // an injected trap threw) — a caller-denial of service THROUGH
  // the fail-closed machinery. Post-fix an over-cap length is
  // refused before index 0.
  const huge = new Proxy([], {
    get(t, k, r) {
      if (k === "length") return 4294967295;
      if (k === "100000") throw new Error("walk stop");
      return Reflect.get(t, k, r);
    },
  }) as unknown as readonly EscapePrefixRecord[];
  let indexed = 0;
  const counted = new Proxy(huge, {
    get(t, k, r) {
      if (/^\d+$/.test(String(k))) indexed++;
      return Reflect.get(t, k, r);
    },
  }) as unknown as readonly EscapePrefixRecord[];
  const started = Date.now();
  const fold = foldEscapeStates(counted, EP);
  assert.ok(Date.now() - started < 1000, "the over-cap refusal returns immediately (no walk attempted)");
  assert.equal(indexed, 0, "ZERO indexed reads — the cap refuses before index 0");
  assert.ok(fold.integrityFaults.some((f) => /audit-4c4 container-trap/.test(f.reason)), "the over-cap carrier cites the container fault");
  const v = boundaryVerdict(counted, EP, OI);
  assert.equal(v.cleanCloseAllowed, false, "verdict blocks on the over-cap carrier");
  // NON-VACUITY: a plain large-ish prefix (well under the cap)
  // still scans clean.
  const many = Array.from({ length: 5000 }, (_, i) => ({ ...escapeAtCycle1()[0]!, id: i % 2 === 0 ? `esc-${i}` : ESC1, escapeId: `esc-${i}` } as EscapePrefixRecord));
  const big = foldEscapeStates(many, EP);
  assert.equal(big.integrityFaults.filter((f) => /audit-4c4 container-trap/.test(f.reason)).length, 0, "a real prefix under the cap never sees the refusal");
});

// ───────────────────────────────────────────────────────────────────────────
// cycle-9 terra audit (quadratic-fold fix) — findings 1-5 test coverage:
// door never-throws under stateful getters, hoisted/legacy verdict parity,
// and the freshness contract that killed the pairing/digest memos.
// ───────────────────────────────────────────────────────────────────────────

const c9prefix = (): { prefix: EscapePrefixRecord[]; rec: EscapePrefixRecord } => {
  const rec = resolutionRecord();
  const prefix: EscapePrefixRecord[] = [...escapeAtCycle1(), rec, resolutionAct(rec, ACT_R1)];
  return { prefix, rec };
};

test("cycle-9 F3: the resolution door NEVER throws on a stateful throwing escapeId getter at ANY throw schedule (the cycle-2 T4 'door never throws' contract rides the hoist unchanged)", () => {
  // This exercises the exported door only, not the fold's hoisted
  // context. The tested thresholds must all produce a door result.
  const { prefix, rec } = c9prefix();
  for (let K = 0; K <= 10; K++) {
    let n = 0;
    const hostile = { ...rec } as EscapePrefixRecord;
    Object.defineProperty(hostile, "escapeId", {
      get() {
        n++;
        if (n > K) throw new Error(`gotcha at read ${n}`);
        return ESC1;
      },
    });
    let d: { ok: boolean; errors: string[] } | undefined;
    try {
      d = validateResolution(hostile, prefix, OI);
    } catch (e) {
      assert.fail(`door THREW at throw-after-${K} (read ${n}): ${(e as Error).message} — the door must report, never crash (cycle-2 T4)`);
    }
    assert.notEqual(d, undefined);
    assert.ok(Array.isArray(d.errors), `K=${K}: errors channel present`);
  }
});

test("cycle-9 F3/F5: fold with a throwing escapeId getter — fail-closed STATE verdict (escape stays OPEN), the throw is REPORTED, and the unreadable privileged record is a BLOCKING integrity fault (never silent)", () => {
  // K=6 is the first read count the legacy fold reported without
  // throwing (HEAD: pairing/shape consumed reads 1-5). Post-fix the
  // fold's own escapeId read is guarded; at this count the record is refused, the
  // escape stays open (HEAD's verdict), and cycle-9 F3 upgrades the
  // silent-throw window to a cited blocking fault (audit-4c F4
  // posture: a record the log holds and cannot read must never
  // vanish from the obligation predicate).
  const { prefix } = c9prefix();
  const K = 6;
  const idx = prefix.findIndex((p) => p.kind === "scope-escape-resolution");
  let n = 0;
  const hostile = { ...prefix[idx]! } as EscapePrefixRecord;
  Object.defineProperty(hostile, "escapeId", {
    get() {
      n++;
      if (n > K) throw new Error("gotcha");
      return ESC1;
    },
  });
  const next = prefix.slice();
  next[idx] = hostile;
  let f: ReturnType<typeof foldEscapeStates>;
  try {
    f = foldEscapeStates(next, EP, OI);
  } catch (e) {
    assert.fail(`fold threw at throw-after-${K}: ${(e as Error).message}`);
  }
  assert.ok(f.open.length > 0, "an unreadable resolution leaves a blocking open sentinel");
  assert.ok(!f.escapes.some((e) => e.state === "resolved"), "aborted replay must not claim a consumption");
  assert.ok(f.errors.some((e) => /fold traversal failed/.test(e)), "the unreadable replay is reported");
  assert.ok(f.integrityFaults.length > 0, "an unreadable privileged record is a blocking fault");
});

test("cycle-9 F1/F5: NO memo staleness — each door call re-derives from the caller's CURRENT array (`readonly` is a compile-time fiction): splice the escape out between calls and the verdict flips, restore flips it back", () => {
  // Findings 1-2 removed the pairing + digest WeakMap memos: an
  // answer cached across calls could serve a prefix view the caller
  // has since rewritten. This is the executable freshness contract.
  const { prefix, rec } = c9prefix();
  const first = validateResolution(rec, prefix, OI);
  assert.equal(first.ok, true, "clean prefix: the resolution passes its door");
  const removed = prefix.filter((p) => !(p.kind === "scope-escape" && p.id === ESC1));
  assert.ok(removed.length < prefix.length, "the escape event is really gone from the caller's array");
  const second = validateResolution(rec, removed, OI);
  assert.equal(second.ok, false, "freshness: the second call sees the mutation and refuses — no memo served a stale pairing/openness view");
  const third = validateResolution(rec, prefix, OI);
  assert.equal(third.ok, true, "freshness: restoring the array restores the verdict — the door is pure in (record, current prefix, opts), no residue between calls");
});

test("cycle-9 F5: clean-path verdicts unchanged by the hoist — fold resolves with zero errors/faults, doors ok", () => {
  const { prefix, rec } = c9prefix();
  const f = foldEscapeStates(prefix, EP, OI);
  assert.equal(f.escapes.find((e) => e.escapeId === ESC1)?.state, "resolved");
  assert.equal(f.errors.length, 0, `clean fold reports no errors, got: ${f.errors.join(" | ")}`);
  assert.equal(f.integrityFaults.length, 0);
  assert.equal(validateResolution(rec, prefix, OI).ok, true);
  const wv = waiverRecord();
  const wprefix: EscapePrefixRecord[] = [...escapeAtCycle1(), wv, waiverAct(wv, ACT_W1)];
  assert.equal(validateWaiver(wv, wprefix, OI).ok, true, "the waiver door rides the same hoisted machinery");
});

test("cycle-9 F5: a one-shot getter is excluded with a blocking fault and leaves the escape open", () => {
  // The first field-screening read throws: the record is excluded
  // before the hoisted context is built. This does not test fallback.
  const { prefix } = c9prefix();
  const idx = prefix.findIndex((p) => p.kind === "scope-escape-resolution");
  let n = 0;
  const hostile = { ...prefix[idx]! } as EscapePrefixRecord;
  Object.defineProperty(hostile, "kind", {
    get() {
      n++;
      if (n === 1) throw new Error("one-shot kind");
      return "scope-escape-resolution";
    },
  });
  const next = prefix.slice();
  next[idx] = hostile;
  let f: ReturnType<typeof foldEscapeStates>;
  try {
    f = foldEscapeStates(next, EP, OI);
  } catch (e) {
    assert.fail(`fold threw on a one-shot getter: ${(e as Error).message}`);
  }
  assert.ok(f.open.length > 0, "incomplete replay returns a blocking open sentinel");
  assert.ok(!f.escapes.some((e) => e.state === "resolved"));
  assert.ok(f.integrityFaults.length > 0, "exclusion is a BLOCKING fault, never silent (cycle-2 T4 doctrine)");
});

test("fold refuses late throwing record getters without leaking partial consumption", () => {
  for (const key of ["kind", "id", "escapeId", "episodeId"] as const) {
    for (let threshold = 0; threshold <= 20; threshold++) {
      const { prefix, rec } = c9prefix();
      const hostile = { ...rec };
      const value = rec[key];
      let reads = 0;
      let threw = false;
      Object.defineProperty(hostile, key, { enumerable: true, get() {
        if (++reads > threshold) { threw = true; throw new Error("late getter"); }
        return value;
      } });
      prefix[1] = hostile;
      const result = foldEscapeStates(prefix, EP, OI);
      if (threw) {
        assert.ok(result.integrityFaults.length || result.open.length,
          `${key} threshold ${threshold}: a failed read must not yield a clean close`);
        assert.ok(!result.escapes.some((entry) => entry.state === "resolved"),
          `${key} threshold ${threshold}: aborted replay must not consume`);
      }
    }
  }
});

test("digest rederivation observes mutation of the same payload", () => {
  const payload = { escapeId: ESC1 };
  const first = ownerActPayloadDigest("scope-escape-waiver", payload);
  payload.escapeId = ESC2;
  assert.notEqual(ownerActPayloadDigest("scope-escape-waiver", payload), first);
  assert.equal(ownerActPayloadDigest("scope-escape-waiver", payload),
    ownerActPayloadDigest("scope-escape-waiver", { escapeId: ESC2 }));
});

test("recompute preserves transient before-fold traversal refusal as unknown validity", () => {
  const { prefix, rec } = c9prefix();
  let reads = 0;
  let threw = false;
  const hostile = { ...rec };
  Object.defineProperty(hostile, "id", { enumerable: true, get() {
    if (++reads === 2) { threw = true; throw new Error("once"); }
    return RES1;
  } });
  prefix[1] = hostile;
  const result = authorityRecompute(prefix, EP, { isInvalid: () => false });
  assert.ok(threw);
  assert.ok(result.before.integrityFaults.some((f) => f.reason.includes("fold traversal failed")));
  assert.ok(result.after.integrityFaults.length > 0, "before refusal must block after even when later reads succeed");
  assert.ok(result.unknownValidity?.checkedRecordIds.includes("fold-traversal-refusal"));
  assert.deepEqual(result.reopened, []);
  assert.equal(result.disprovenAuthority, false);
  assert.equal(result.faultReport, null);
});

test("recompute does not throw on persistent classification getters and carries unknown validity", () => {
  for (const key of ["kind", "episodeId", "op"] as const) {
    const record: EscapePrefixRecord = { kind: "owner-act", id: ACT_R1, ts: 201, episodeId: EP, op: "scope-escape-resolution" };
    Object.defineProperty(record, key, { get() { throw new Error("unreadable"); } });
    const result = authorityRecompute([record], EP, { isInvalid: () => false });
    assert.ok(result.unknownValidity, `${key} must be unknown, not silently skipped`);
    assert.ok(result.after.integrityFaults.length, `${key} must block`);
    assert.equal(result.faultReport, null);
  }
});

test("recompute carries an after-fold traversal refusal without inventing a disproven authority", () => {
  const { prefix, rec } = c9prefix();
  let poison = false;
  let poisonedReads = 0;
  const hostile = { ...rec };
  Object.defineProperty(hostile, "id", { enumerable: true, get() {
    if (poison && ++poisonedReads > 1) throw new Error("after fold");
    return RES1;
  } });
  prefix[1] = hostile;
  const result = authorityRecompute(prefix, EP, { isInvalid: (r) => {
    if (r === hostile) poison = true;
    return false;
  } });
  assert.ok(result.after.integrityFaults.length);
  assert.ok(result.unknownValidity?.checkedRecordIds.includes("fold-traversal-refusal"));
  assert.deepEqual(result.reopened, []);
  assert.equal(result.disprovenAuthority, false);
});

test("recompute retains a transient first-screening field failure", () => {
  const { prefix, rec } = c9prefix();
  let reads = 0;
  const hostile = { ...rec };
  Object.defineProperty(hostile, "id", { enumerable: true, get() {
    if (++reads === 1) throw new Error("first screening read");
    return RES1;
  } });
  prefix[1] = hostile;
  const result = authorityRecompute(prefix, EP, { isInvalid: () => false });
  assert.ok(result.before.integrityFaults.some((f) => f.reason.includes("unreadable field")));
  assert.ok(result.after.integrityFaults.length > 0);
  assert.ok(result.unknownValidity?.checkedRecordIds.includes("fold-traversal-refusal"));
  assert.equal(result.after.ownerIdentityVerified, false);
  assert.deepEqual(result.reopened, []);
  assert.equal(result.faultReport, null);
});

test("recompute retains a transient after-screening failure and proven invalidity", () => {
  const { prefix, rec } = c9prefix();
  let armed = false;
  let threw = false;
  const hostile = { ...rec };
  Object.defineProperty(hostile, "id", { enumerable: true, get() {
    if (armed && !threw) { threw = true; throw new Error("after screening"); }
    return RES1;
  } });
  prefix[1] = hostile;
  const result = authorityRecompute(prefix, EP, { isInvalid: (r) => {
    if (r === hostile) { armed = true; return false; }
    return r.id === ACT_R1;
  } });
  assert.ok(threw);
  assert.ok(result.after.integrityFaults.length > 0);
  assert.ok(result.unknownValidity?.checkedRecordIds.includes("fold-traversal-refusal"));
  assert.deepEqual(result.reopened, []);
  assert.ok(result.invalidRecordIds.includes(ACT_R1));
  assert.equal(result.disprovenAuthority, true);
  assert.deepEqual(result.faultReport?.reopenedEscapeIds, []);
});

test("one-shot resolution escapeId failures never become recompute proof", () => {
  for (let failureAt = 1; failureAt <= 40; failureAt++) {
    const { prefix, rec } = c9prefix();
    let reads = 0;
    let threw = false;
    const hostile = { ...rec };
    Object.defineProperty(hostile, "escapeId", { enumerable: true, get() {
      if (++reads === failureAt) { threw = true; throw new Error("once"); }
      return ESC1;
    } });
    prefix[1] = hostile;
    const result = authorityRecompute(prefix, EP, { isInvalid: () => false });
    if (threw) {
      assert.ok(result.unknownValidity, `read ${failureAt}: refusal must survive retry`);
      assert.ok(result.after.integrityFaults.length > 0, `read ${failureAt}: after must block`);
      assert.equal(result.disprovenAuthority, false, `read ${failureAt}: failed read proves no forgery`);
      assert.deepEqual(result.reopened, [], `read ${failureAt}: failed replay proves no reopening`);
      assert.equal(result.faultReport, null);
    }
  }
});

test("one-shot resolution and act field failures never become recompute proof", () => {
  const fields: Array<["res" | "act", string]> = [
    ["res", "note"], ["act", "payload"], ["act", "payloadDigest"], ["act", "op"], ["act", "effectRecordIds"],
  ];
  for (const [owner, key] of fields) {
    for (let failureAt = 1; failureAt <= 30; failureAt++) {
      const { prefix } = c9prefix();
      const idxAct = prefix.findIndex((p) => p.kind === "owner-act");
      const idxRes = prefix.findIndex((p) => p.kind === "scope-escape-resolution");
      const idx = owner === "res" ? idxRes : idxAct;
      const original = prefix[idx]!;
      let reads = 0;
      let threw = false;
      const hostile = { ...original } as EscapePrefixRecord;
      const value = (original as unknown as Record<string, unknown>)[key];
      Object.defineProperty(hostile, key, { enumerable: true, get() {
        if (++reads === failureAt) { threw = true; throw new Error("once"); }
        return value;
      } });
      prefix[idx] = hostile;
      const result = authorityRecompute(prefix, EP, { isInvalid: () => false });
      if (threw) {
        const tag = `${owner}.${key} read ${failureAt}`;
        assert.ok(result.unknownValidity, `${tag}: refusal must survive retry`);
        assert.ok(result.after.integrityFaults.length > 0, `${tag}: after must block`);
        assert.equal(result.disprovenAuthority, false, `${tag}: failed read proves no forgery`);
        assert.deepEqual(result.reopened, [], `${tag}: failed replay proves no reopening`);
        assert.equal(result.faultReport, null, `${tag}: no faultReport`);
      }
    }
  }
});

test("spoofed CanonError from a hostile getter is UNKNOWN, never a digest mismatch proof (snapshot + instanceof)", () => {
  const { prefix } = c9prefix();
  const idx = prefix.findIndex((p) => p.kind === "owner-act");
  const original = prefix[idx] as unknown as Record<string, unknown>;
  const stored = original.payload;
  for (let failureAt = 1; failureAt <= 12; failureAt++) {
    let reads = 0;
    const hostile = { ...original } as Record<string, unknown>;
    Object.defineProperty(hostile, "payload", { enumerable: true, get() {
      if (++reads === failureAt) throw { name: "CanonError" };
      return stored;
    } });
    const p = prefix.slice();
    p[idx] = hostile as unknown as EscapePrefixRecord;
    const result = authorityRecompute(p, EP, { isInvalid: () => false });
    if (reads >= failureAt) {
      assert.ok(result.unknownValidity, `read ${failureAt}: spoofed CanonError must be unknown`);
      assert.equal(result.disprovenAuthority, false, `read ${failureAt}: no forgery proof from a spoof`);
      assert.deepEqual(result.reopened, [], `read ${failureAt}: no reopening from a spoof`);
    }
  }
});

test("validateEscapeActConsumption never throws on an unreadable act payload — it reports ok:false", () => {
  const { prefix } = c9prefix();
  const idx = prefix.findIndex((p) => p.kind === "owner-act");
  const hostile = { ...(prefix[idx] as unknown as Record<string, unknown>) };
  Object.defineProperty(hostile, "payload", { enumerable: true, get() { throw new Error("getter"); } });
  const p = prefix.slice();
  p[idx] = hostile as unknown as EscapePrefixRecord;
  let out: { ok: boolean; errors: string[] } | undefined;
  assert.doesNotThrow(() => { out = validateEscapeActConsumption(p, EP); });
  assert.equal(out?.ok, false, "unreadable act payload is refused, not asserted clean");
});

test("nested payload getters: a throw in any act payload field is never a false disproof", () => {
  for (const field of ["taskId", "decision", "authId", "escapeId", "noteDigest"]) {
    for (let failureAt = 1; failureAt <= 8; failureAt++) {
      const { prefix } = c9prefix();
      const idx = prefix.findIndex((p) => p.kind === "owner-act");
      const original = prefix[idx] as unknown as { payload: Record<string, unknown> };
      const payload = { ...original.payload };
      let reads = 0;
      Object.defineProperty(payload, field, { enumerable: true, get() {
        if (++reads === failureAt) throw new Error("once");
        return original.payload[field];
      } });
      const hostile = { ...original, payload } as unknown as EscapePrefixRecord;
      const p = prefix.slice();
      p[idx] = hostile;
      const result = authorityRecompute(p, EP, { isInvalid: () => false });
      if (reads >= failureAt) {
        assert.equal(result.disprovenAuthority, false, `${field} read ${failureAt}`);
        assert.deepEqual(result.reopened, [], `${field} read ${failureAt}`);
      }
    }
  }
});

test("digest snapshot retains own __proto__ keys including nested keys", () => {
  const rec = resolutionRecord();
  const payload = JSON.parse('{"__proto__":{"nested":true},"nested":{"__proto__":"value"}}') as Record<string, unknown>;
  const act = resolutionAct(rec, ACT_R1, { payload });
  assert.equal(ownerActDigestValid(act), true, "snapshot must derive the same digest as canonicalizing the original");
  const tampered = JSON.parse('{"__proto__":{"nested":false},"nested":{"__proto__":"value"}}') as Record<string, unknown>;
  assert.equal(ownerActDigestValid({ ...act, payload: tampered }), false);
});

test("consumption validator refuses one-shot field failures without throwing", () => {
  for (const owner of ["escape", "resolution", "act"] as const) {
    for (const field of ["id", "kind", "episodeId", ...(owner === "act" ? ["op", "effectRecordIds", "payload", "payloadDigest"] : [])]) {
      let hits = 0;
      for (let failureAt = 1; failureAt <= 30; failureAt++) {
        const { prefix } = c9prefix();
        const index = owner === "escape" ? 0 : owner === "resolution" ? 1 : 2;
        const original = prefix[index]!;
        const value = (original as unknown as Record<string, unknown>)[field];
        const hostile = { ...original };
        let reads = 0, hit = false;
        Object.defineProperty(hostile, field, { enumerable: true, get() {
          if (++reads === failureAt) { hit = true; throw new Error("one-shot read"); }
          return value;
        } });
        prefix[index] = hostile;
        const result = validateEscapeActConsumption(prefix, EP);
        if (hit) {
          hits++;
          assert.equal(result.ok, false, `${owner}.${field} read ${failureAt}`);
          assert.ok(result.errors.length > 0);
        }
      }
      assert.ok(hits > 0, `${owner}.${field} was not exercised`);
    }
  }
});

test("two noncanonical duplicate privileged records are not identical redelivery", () => {
  const rec = resolutionRecord();
  const first = { ...rec, extra: NaN } as EscapePrefixRecord;
  const second = { ...rec, extra: undefined } as EscapePrefixRecord;
  const result = foldEscapeStates([...escapeAtCycle1(), first, second], EP, OI);
  assert.ok(result.integrityFaults.some((fault) => /divergent|different contents/.test(fault.reason)), JSON.stringify(result.integrityFaults));
});

test("act digest validation agrees with canonical depth boundary", () => {
  const rec = resolutionRecord();
  const nested = (depth: number): unknown => {
    let v: unknown = "leaf";
    for (let i = 0; i < depth; i++) v = { x: v };
    return v;
  };
  for (const depth of [64, 65, 255, 256]) {
    const payload = nested(depth);
    const act = { ...resolutionAct(rec, ACT_R1), payload,
      payloadDigest: ownerActPayloadDigest("scope-escape-resolution", payload) };
    assert.equal(ownerActDigestValid(act), true, `depth ${depth}`);
  }
  const tooDeep = nested(257);
  assert.throws(() => ownerActPayloadDigest("scope-escape-resolution", tooDeep));
  assert.equal(ownerActDigestValid({ ...resolutionAct(rec, ACT_R1), payload: tooDeep }), false);
});

test("act digest and canonicalizer ignore overridden array forEach", () => {
  const rec = resolutionRecord();
  const payload = [1, 2];
  Object.defineProperty(payload, "forEach", { get() { throw new Error("forEach called"); } });
  const digest = ownerActPayloadDigest("scope-escape-resolution", payload);
  assert.equal(digest, ownerActPayloadDigest("scope-escape-resolution", [1, 2]));
  assert.equal(ownerActDigestValid({ ...resolutionAct(rec, ACT_R1), payload, payloadDigest: digest }), true);
});

test("stateful arrays follow the same captured-length traversal for digest and validation", () => {
  const make = (): number[] => {
    let reads = 0;
    return new Proxy([1, 2], { get(target, key, receiver) {
      if (key === "length") return ++reads === 1 ? 1 : 2;
      return Reflect.get(target, key, receiver);
    } });
  };
  const op = "scope-escape-resolution";
  const digest = ownerActPayloadDigest(op, make());
  assert.equal(digest, ownerActPayloadDigest(op, [1]));
  const act = { ...resolutionAct(resolutionRecord(), ACT_R1), payload: make(), payloadDigest: digest };
  assert.equal(ownerActDigestValid(act), true);
});

test("array mutation during element access is refused consistently", () => {
  const make = (): number[] => {
    const values = [1, 2];
    Object.defineProperty(values, "0", { get() { values.length = 1; return 1; }, configurable: true });
    return values;
  };
  const op = "scope-escape-resolution";
  assert.throws(() => ownerActPayloadDigest(op, make()), /sparse array/);
  const act = { ...resolutionAct(resolutionRecord(), ACT_R1), payload: make() };
  assert.equal(ownerActDigestValid(act), false);
});

test("throwing array traps refuse validation rather than escape", () => {
  for (const trap of ["length", "index", "hasOwn"]) {
    const payload = new Proxy([1, 2], {
      get(target, key, receiver) {
        if ((trap === "length" && key === "length") || (trap === "index" && key === "0")) throw new Error(trap);
        return Reflect.get(target, key, receiver);
      },
      getOwnPropertyDescriptor(target, key) {
        if (trap === "hasOwn" && key === "0") throw new Error(trap);
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
    });
    const act = { ...resolutionAct(resolutionRecord(), ACT_R1), payload };
    assert.doesNotThrow(() => ownerActDigestValid(act));
    assert.equal(ownerActDigestValid(act), false, trap);
  }
});

test("act digest validation shares canonical object getter order", () => {
  const make = (): Record<string, unknown> => {
    let reads = 0;
    const value: Record<string, unknown> = {};
    Object.defineProperty(value, "z", { enumerable: true, get() { return ++reads; } });
    Object.defineProperty(value, "a", { enumerable: true, get() { return ++reads; } });
    return value;
  };
  const op = "scope-escape-resolution";
  const digest = ownerActPayloadDigest(op, make());
  assert.equal(ownerActDigestValid({ ...resolutionAct(resolutionRecord(), ACT_R1), payload: make(), payloadDigest: digest }), true);
});

test("array validation does not access the array prototype", () => {
  const make = (): number[] => new Proxy([1, 2], { getPrototypeOf() { throw new Error("prototype"); } });
  const op = "scope-escape-resolution";
  const digest = ownerActPayloadDigest(op, make());
  assert.equal(ownerActDigestValid({ ...resolutionAct(resolutionRecord(), ACT_R1), payload: make(), payloadDigest: digest }), true);
});

test("a getter throwing an actual CanonError remains unknown in recompute", () => {
  const { prefix } = c9prefix();
  const act = prefix[2]!;
  const payload = { ...(act.payload as Record<string, unknown>) };
  let calls = 0;
  Object.defineProperty(payload, "taskId", { enumerable: true, get() {
    if (++calls === 2) throw new CanonError("malformed", "hostile getter");
    return TASK_A;
  } });
  prefix[2] = { ...act, payload };
  const result = authorityRecompute(prefix, EP, { isInvalid: () => false });
  assert.ok(calls >= 2);
  assert.ok(result.unknownValidity);
  assert.equal(result.disprovenAuthority, false);
  assert.deepEqual(result.reopened, []);
});

test("invalid proxy array lengths are never coerced and replay remains unknown", () => {
  for (const value of [
    { [Symbol.toPrimitive]() { throw new CanonError("malformed", "hostile coercion"); } },
    { [Symbol.toPrimitive]() { return 0; } },
    "2", NaN, Infinity, -1, 1.5, 0x1_0000_0000,
  ]) {
    let coerced = false;
    const length = typeof value === "object" && value !== null
      ? new Proxy(value, { get(target, key, receiver) { if (key === Symbol.toPrimitive) coerced = true; return Reflect.get(target, key, receiver); } })
      : value;
    const payload = new Proxy([1, 2], { get(target, key, receiver) {
      return key === "length" ? length : Reflect.get(target, key, receiver);
    } });
    assert.throws(() => ownerActPayloadDigest("scope-escape-resolution", payload), TypeError);
    assert.equal(coerced, false);
    const { prefix } = c9prefix();
    const act = prefix[2]!;
    // A nested array is reached by digest derivation while retaining the
    // valid resolution payload shape for the before-fold pairing.
    const originalPayload = act.payload as Record<string, unknown>;
    prefix[2] = { ...act, payload: { ...originalPayload, taskId: payload } };
    const result = authorityRecompute(prefix, EP, { isInvalid: () => false });
    assert.ok(result.unknownValidity, `invalid length ${typeof value}`);
    assert.equal(result.disprovenAuthority, false);
    assert.deepEqual(result.reopened, []);
  }
});

/* ================= cycle-14 terra audit (MAJOR) ===================== */

test("gr-i cycle-14: a throwing `id` GETTER on a prefix record never escapes raw and never launders freshness — every mint door (buildEscapeEvent / buildResolutionRecord / buildWaiverRecord / constructResolutionAct / constructWaiverAct) refuses with EscapeArgsError(\"duplicate-record-id\") citing the unreadable id, while a genuine duplicate keeps its own message and a clean prefix still builds (non-vacuity)", () => {
  // Reproduced pre-fix (cycle-14 terra, MAJOR): the duplicate-id
  // scan read `r.id` directly on the safe VIEW — the container was
  // walked but the FIELD read was unguarded, so a hostile getter
  // escaped as an arbitrary thrown value (out of the builder's
  // documented EscapeArgsError posture). A naive guarded read in
  // turn would degrade the unreadable id to non-collision —
  // fail-OPEN: "freshness proven" over evidence the module could
  // not read. The doctrine now: an unreadable id on ANY prefix
  // record makes the candidate's freshness UNPROVABLE, and the
  // builder refuses exactly as it would for a duplicate.
  const hostileId = { get id() { throw new Error("id trap"); } } as unknown as EscapePrefixRecord;
  const trapDoor = (fn: () => unknown, label: string) =>
    assert.throws(fn, (e: unknown) => e instanceof EscapeArgsError && e.code === "duplicate-record-id" && /unreadable/.test((e as Error).message), `${label}: must refuse via the documented door citing the unreadable id — never the raw trap`);

  trapDoor(() => buildEscapeEvent({ id: ulid("E5D1"), ts: 400, episodeId: EP }, { cycle: 2, taskId: TASK_A, authId: AUTH_A, paths: ["p"], evidenceRef: "e" }, [hostileId]), "buildEscapeEvent");
  trapDoor(() => buildResolutionRecord({ id: ulid("R3D1"), ts: 401, episodeId: EP }, { escapeId: ESC1, taskId: TASK_A, decision: "accepted-widen", authId: AUTH_A, authority: TTY, note: "n" }, [hostileId]), "buildResolutionRecord");
  trapDoor(() => buildWaiverRecord({ id: ulid("W4D1"), ts: 402, episodeId: EP }, { escapeId: ESC1, authority: TTY }, [hostileId]), "buildWaiverRecord");
  trapDoor(() => constructResolutionAct({ id: ulid("ACD1"), ts: 403, episodeId: EP, channel: TTY, sessionRef: null }, RES1, { escapeId: ESC1, taskId: TASK_A, decision: "accepted-widen", authId: AUTH_A, note: "n" }, [hostileId]), "constructResolutionAct");
  trapDoor(() => constructWaiverAct({ id: ulid("ACW1"), ts: 404, episodeId: EP, channel: TTY, sessionRef: null }, WVR1, ESC1, [hostileId]), "constructWaiverAct");

  // A throwing getter DEEP in the prefix (position 3) is still
  // evidence-integrity failure for EVERY candidate: freshness needs
  // the WHOLE prefix, not just the visible ids.
  const deep = [...escapeAtCycle1()];
  deep.splice(3, 0, hostileId);
  trapDoor(() => buildEscapeEvent({ id: ulid("E5D2"), ts: 405, episodeId: EP }, { cycle: 9, taskId: TASK_A, authId: AUTH_A, paths: ["p"], evidenceRef: "e" }, deep), "mid-prefix hostile id");

  // Non-vacuity 1: a genuine duplicate STILL refuses with the
  // duplicate message (the unreadable branch did not swallow it).
  assert.throws(
    () => buildEscapeEvent({ id: ESC1, ts: 406, episodeId: EP }, { cycle: 2, taskId: TASK_A, authId: AUTH_A, paths: ["p"], evidenceRef: "e" }, escapeAtCycle1()),
    (e: unknown) => e instanceof EscapeArgsError && e.code === "duplicate-record-id" && /already exists/.test((e as Error).message),
    "a real duplicate keeps its refusal",
  );
  // Non-vacuity 2: a fresh id over a CLEAN prefix still mints.
  const built = buildEscapeEvent({ id: ulid("E5D9"), ts: 407, episodeId: EP }, { cycle: 5, taskId: TASK_A, authId: AUTH_A, paths: ["p"], evidenceRef: "e" }, escapeAtCycle1());
  assert.equal(built.id, ulid("E5D9"), "clean prefix: the door is unaffected");
});

test("gr-i cycle-21: a throwing getter on the CALLER carriers (env/fields) never escapes raw from any of the five mint doors — every builder refuses with EscapeArgsError, snapshots read each field exactly ONCE (a stateful getter cannot pass a check and then change the minted record), and a raw trap ANYWHERE in a body is backstopped into the documented refusal", () => {
  // Reproduced pre-fix (cycle-21 terra, MAJOR): the mint doors
  // documented EscapeArgsError as their only throw but read env.*
  // and fields.* DIRECTLY — `buildEscapeEvent({get id(){throw
  // Symbol.for("hostile")}}, {}, [])` threw the raw Symbol, and a
  // stateful getter passing check #1 could swap the value minted at
  // read #2. Fix: snapshotCarrier (one guarded read per field) +
  // demand (unreadable ⇒ refusal) + mintDoorGuard backstop.
  const RAW = Symbol.for("hostile");
  const trapAll = (keys: readonly string[], trap: string) => {
    const o: Record<string, unknown> = { channel: TTY, sessionRef: null };
    for (const k of keys) o[k] = k === trap ? undefined : k === "ts" ? 1 : k === "paths" ? ["p"] : k;
    return new Proxy(o, { get(t, p) { if (p === trap) throw RAW; return t[p as string]; } });
  };
  const isEArefusal = (e: unknown) => e instanceof EscapeArgsError;
  const goodF = { cycle: 2, taskId: TASK_A, authId: AUTH_A, paths: ["p"], evidenceRef: "e" };
  const goodEnv = (u: string) => ({ id: ulid(u), ts: 500, episodeId: EP });

  // (1) ONE throwing getter per env field, per builder — the
  //     auditor's repro shape: refuse with EscapeArgsError, never
  //     the raw value. (channel/sessionRef live in the proxy
  //     TARGET — spreading a trapping proxy would itself fire the
  //     trap outside the builder.)
  for (const trap of ["id", "ts", "episodeId"] as const) {
    const env = trapAll(["id", "ts", "episodeId"], trap);
    assert.throws(() => buildEscapeEvent(env as never, goodF, []), isEArefusal, `buildEscapeEvent traps on env.${trap}`);
    assert.throws(() => buildResolutionRecord(env as never, { escapeId: ESC1, taskId: TASK_A, decision: "accepted-widen", authId: AUTH_A, authority: TTY, note: "n" }, []), isEArefusal, `buildResolutionRecord traps on env.${trap}`);
    assert.throws(() => buildWaiverRecord(env as never, { escapeId: ESC1, authority: TTY }, []), isEArefusal, `buildWaiverRecord traps on env.${trap}`);
    assert.throws(() => constructResolutionAct(env as never, RES1, { escapeId: ESC1, taskId: TASK_A, decision: "accepted-widen", authId: AUTH_A, note: "n" }, []), isEArefusal, `constructResolutionAct traps on env.${trap}`);
    assert.throws(() => constructWaiverAct(env as never, WVR1, ESC1, []), isEArefusal, `constructWaiverAct traps on env.${trap}`);
  }
  // (2) throwing getters on the fields carrier (buildEscapeEvent).
  for (const trap of ["cycle", "taskId", "authId", "paths", "evidenceRef"] as const) {
    const f = trapAll(["cycle", "taskId", "authId", "paths", "evidenceRef"], trap);
    assert.throws(() => buildEscapeEvent(goodEnv("E5E1"), f as never, []), isEArefusal, `buildEscapeEvent traps on fields.${trap}`);
  }
  // (3) ONE-READ contract: every carrier field of the envelope is
  //     read EXACTLY once by buildEscapeEvent (pre-fix the id was
  //     read at the ULID check, the dup scan, and the mint = 3 reads).
  let reads: Record<string, number> = {};
  const counting = new Proxy({ id: ulid("E5E2"), ts: 1, episodeId: EP } as Record<string, unknown>, {
    get(t, p) { reads[p as string] = (reads[p as string] ?? 0) + 1; return t[p as string]; },
  });
  const built = buildEscapeEvent(counting as never, goodF, []);
  assert.equal(built.id, ulid("E5E2"), "clean mint still works through the counting proxy");
  assert.deepEqual(reads, { id: 1, ts: 1, episodeId: 1 }, "each envelope field read exactly once");
  // (4) STATEFUL getter: id reads a conforming ULID on touch #1 and
  //     a different string afterwards — the minted record carries
  //     the FIRST value (check and mint see the same read), and the
  //     builder touched the live carrier once.
  let n = 0;
  const stateful = new Proxy({} as Record<string, unknown>, {
    get(_t, p) {
      if (p === "id") { n++; return n === 1 ? ulid("E5E3") : "SWAPPED-AFTER-CHECK"; }
      if (p === "ts") return 2;
      if (p === "episodeId") return EP;
      return undefined;
    },
  });
  const swapped = buildEscapeEvent(stateful as never, goodF, []);
  assert.equal(swapped.id, ulid("E5E3"), "the minted id is the value the CHECK saw (one-touch snapshot)");
  assert.equal(n, 1, "the stateful id getter was touched exactly once");
  // (5) BACKSTOP: a trap the snapshot cannot pre-empt — digestOf
  //     walking a hostile note OBJECT during constructResolutionAct
  //     — is converted from a raw CanonError into the documented
  //     refusal (the hostile value is never interpolated).
  const prefix0 = escapeAtCycle1();
  const hostileNote = { get a() { throw RAW; } };
  // Round-15c audit E-3: a non-string note now refuses at the type
  // screen (bad-field) BEFORE digestOf — the trap never runs, which
  // is strictly stronger than the backstop this pin formerly proved
  // (the raw value still never escapes; the refusal is contractual).
  assert.throws(
    () => constructResolutionAct({ id: ulid("AC91"), ts: 601, episodeId: EP, channel: TTY, sessionRef: null }, RES1, { escapeId: ESC1, taskId: TASK_A, decision: "accepted-widen", authId: AUTH_A, note: hostileNote as unknown as string }, prefix0),
    (e: unknown) => e instanceof EscapeArgsError && e.code === "bad-field",
    "a non-string (hostile-object) note refuses at the type screen — the trap never runs (E-3)",
  );
  // (6) Guarded prefix-field reads: an owner-act prefix record whose
  //     `op` getter throws makes the consumed-check UNKNOWABLE —
  //     constructWaiverAct refuses rather than skipping the
  //     candidate (a skipped consumed-check is the double-spend).
  const hostileOp = { id: ulid("AC99"), ts: 590, episodeId: EP, kind: "owner-act", get op() { throw RAW; }, effectRecordIds: [WVR1], payload: {}, payloadDigest: "x".repeat(64), channel: TTY, sessionRef: null };
  assert.throws(
    () => constructWaiverAct({ id: ulid("AC92"), ts: 602, episodeId: EP, channel: TTY, sessionRef: null }, WVR1, ESC1, [...prefix0, hostileOp as unknown as EscapePrefixRecord]),
    (e: unknown) => e instanceof EscapeArgsError && e.code === "prefix-unscannable" && /op is unreadable/.test((e as Error).message),
    "an unreadable op on a candidate consuming act refuses the waiver act",
  );
  // Non-vacuity: clean doors still mint (the guard is transparent).
  const esc = buildEscapeEvent({ id: ulid("E5E9"), ts: 610, episodeId: EP }, goodF, prefix0);
  assert.equal(esc.kind, "scope-escape");
});

/* ================= round-15c audit findings E-1..E-6 =================
 * Independent parallel audit (2026-12-09, audit-recent): plain-but-
 * malformed carriers spending the contract band PTA-1 keeps binding.
 * Each vector names its finding; every fix is regression-pinned here
 * so reverting it fails this block. */

test("round-15c E-1: sparse paths holes refuse at BOTH paths doors (validate + mint)", () => {
  const base = escapeAtCycle1()[0]!;
  const sparseAll = { ...base, paths: new Array(2) as string[] };
  const sparseMix = { ...base, paths: ["a", , "b"] as unknown as string[] };
  for (const bad of [sparseAll, sparseMix]) {
    const v = validateEscapeRecord(bad);
    assert.equal(v.ok, false, `sparse paths must refuse: ${v.errors.join("|")}`);
    assert.ok(v.errors.some((e) => /paths entries/.test(e)));
  }
  // The wire spelling (holes → null over JSON) refused all along —
  // the doors now AGREE in memory and on the wire.
  const wire = JSON.parse(JSON.stringify(sparseAll)) as unknown;
  assert.equal(validateEscapeRecord(wire).ok, false);
  // Mint door: a sparse paths field refuses instead of minting a
  // self-invalid record.
  const env = { id: ulid("E5F1"), ts: 700, episodeId: EP };
  assert.throws(
    () => buildEscapeEvent(env, { cycle: 1, taskId: TASK_A, authId: AUTH_A, evidenceRef: "ev", paths: new Array(2) as unknown as string[] }, []),
    (e: unknown) => e instanceof EscapeArgsError && (e as EscapeArgsError).code === "bad-field",
    "sparse paths refuse at the mint door",
  );
  // Non-vacuity: dense valid paths still pass both doors.
  assert.equal(validateEscapeRecord(base).ok, true);
  const minted = buildEscapeEvent(env, { cycle: 1, taskId: TASK_A, authId: AUTH_A, evidenceRef: "ev", paths: ["../x.ts"] }, []);
  assert.equal(validateEscapeRecord(minted).ok, true);
});

test("round-15c E-2: divergent duplicate escape id blocks; identical redelivery stays a no-op", () => {
  const rec = resolutionRecord();
  const escA = escapeAtCycle1()[0]!;
  const escB = { ...escA, taskId: "01TASKBBBBBBBBBBBBBBBB1" };
  const resSecond = { ...rec, taskId: escB.taskId };
  // A resolution matching only the SECOND (divergent) copy must NOT
  // close the episode: the door resolves against the FIRST copy (the
  // state entry's), and the divergence is a BLOCKING fault.
  const divergent = [escA, escB, resSecond, resolutionAct(resSecond, ACT_R1)];
  const f = foldEscapeStates(divergent, EP, OI);
  assert.equal(f.escapes.length, 1, "one entry per escape id");
  assert.equal(f.escapes[0]!.state, "open", "a resolution matching only the divergent copy never consumes");
  assert.ok(f.integrityFaults.some((x) => /different contents/.test(x.reason)), `divergent duplicate is blocking: ${JSON.stringify(f.integrityFaults)}`);
  assert.equal(boundaryNeedsOwner(divergent, EP, OI), true, "verdict blocks on the divergent duplicate");
  // Mint doors resolve against the first copy too: an act builder
  // call naming the second copy's taskId refuses at matching.
  assert.throws(
    () => constructResolutionAct({ id: ulid("ACF1"), ts: 710, episodeId: EP, channel: TTY, sessionRef: null }, RES1, { escapeId: ESC1, taskId: escB.taskId, decision: "accepted-widen", authId: AUTH_A, note: "n" }, [escA, escB]),
    (e: unknown) => e instanceof EscapeArgsError && /taskId/.test((e as Error).message),
    "builder matching sees the first copy",
  );
  // Identical redelivery: error report only, NO fault, the one legal
  // consumption still applies (the cycle-2 pin, unchanged).
  const identical = [...escapeAtCycle1(), ...escapeAtCycle1(), rec, resolutionAct(rec, ACT_R1)];
  const f2 = foldEscapeStates(identical, EP, OI);
  assert.equal(f2.escapes[0]!.state, "resolved", "identical redelivery: the single consumption stands");
  assert.equal(f2.integrityFaults.length, 0, "identical redelivery is an error report, not a fault");
});

test("round-15c E-3/E-4/E-5: act mint doors screen note type, effect-id ULID, channel shape, sessionRef type, foreign escape", () => {
  const prefix0 = escapeAtCycle1();
  const env = { id: ulid("ACF2"), ts: 720, episodeId: EP, channel: TTY, sessionRef: null };
  const fields = { escapeId: ESC1, taskId: TASK_A, decision: "accepted-widen", authId: AUTH_A, note: "n" };
  // E-3: a non-string note refuses bad-field at the act door (it
  // previously minted a noteDigest binding no record could pair).
  for (const badNote of [42, { x: 1 }, [1], null] as unknown[]) {
    assert.throws(
      () => constructResolutionAct(env, RES1, { ...fields, note: badNote as string }, prefix0),
      (e: unknown) => e instanceof EscapeArgsError && (e as EscapeArgsError).code === "bad-field" && /note must be a string/.test((e as Error).message),
      `non-string note ${JSON.stringify(badNote)} refuses`,
    );
  }
  // E-4(a): a non-ULID effect id refuses (no legal record can carry it).
  assert.throws(
    () => constructResolutionAct(env, "bogus-non-ulid", fields, prefix0),
    (e: unknown) => e instanceof EscapeArgsError && (e as EscapeArgsError).code === "bad-field",
    "non-ULID effect id refuses",
  );
  assert.throws(
    () => constructWaiverAct({ ...env, id: ulid("ACF3") }, "not-a-ulid", ESC1, prefix0),
    (e: unknown) => e instanceof EscapeArgsError && (e as EscapeArgsError).code === "bad-field",
    "non-ULID waiver effect id refuses",
  );
  // E-4(b): sessionRef must be string|null.
  assert.throws(
    () => constructResolutionAct({ ...env, sessionRef: 42 as unknown as string }, RES1, fields, prefix0),
    (e: unknown) => e instanceof EscapeArgsError && (e as EscapeArgsError).code === "bad-envelope",
    "numeric sessionRef refuses",
  );
  // E-4(c): bare "tty:" (empty device) refuses the owner shape door.
  assert.throws(
    () => constructResolutionAct({ ...env, channel: "tty:" }, RES1, fields, prefix0),
    (e: unknown) => e instanceof EscapeArgsError && (e as EscapeArgsError).code === "bad-envelope",
    "bare tty: channel refuses",
  );
  // E-5: an escape of ANOTHER episode is unknown here, not consumed.
  const foreign = [{ ...escapeAtCycle1()[0]!, episodeId: "ep-2" }];
  assert.throws(
    () => constructResolutionAct(env, RES1, fields, foreign),
    (e: unknown) => e instanceof EscapeArgsError && (e as EscapeArgsError).code === "escape-unknown",
    "foreign-episode escape reports escape-unknown",
  );
  // Non-vacuity: the clean call still mints.
  const act = constructResolutionAct(env, RES1, fields, prefix0);
  assert.equal(act.op, "scope-escape-resolution");
});

test("round-15c E-6: ts/cycle outside the canonical domain refuse at the shape doors", () => {
  const base = escapeAtCycle1()[0]!;
  for (const badTs of [1e21, 2 ** 53, 1e-7]) {
    const v = validateEscapeRecord({ ...base, ts: badTs });
    assert.equal(v.ok, false, `ts=${badTs} refuses the canonical screen`);
    assert.ok(v.errors.some((e) => /canonical domain/.test(e)), v.errors.join("|"));
  }
  assert.equal(validateEscapeRecord({ ...base, cycle: 2 ** 53 }).ok, false, "cycle=2^53 refuses");
  assert.equal(validateEscapeRecord(base).ok, true, "non-vacuity: the valid fixture still passes");
  // Mint door agrees.
  assert.throws(
    () => buildEscapeEvent({ id: ulid("E5F2"), ts: 1e21, episodeId: EP }, { cycle: 1, taskId: TASK_A, authId: AUTH_A, evidenceRef: "ev", paths: ["../x.ts"] }, []),
    (e: unknown) => e instanceof EscapeArgsError && (e as EscapeArgsError).code === "bad-envelope",
    "uncanonicalizable ts refuses at the mint door",
  );
});

/* ============== round-15d solo-audit pins (string-domain class) ==============
 * The C-1/E-6 canonical-domain class extended to STRINGS: a
 * lone-surrogate string passed every type screen yet the
 * canonicalizer refuses it (lone-surrogate), so records carrying one
 * validated at the doors but could never be digested (verified live
 * pre-fix: buildEscapeEvent minted a surrogate-taskId record whose
 * digestOf threw). Doors and mint doors now agree with the digest
 * funnel on every string field. */

const SURR = "bad\ud800id";

test("round-15d: escapes doors refuse lone-surrogate strings (taskId/paths/evidenceRef/episodeId/authority/note)", () => {
  const base = escapeAtCycle1()[0]!;
  for (const field of ["taskId", "episodeId", "evidenceRef"] as const) {
    const v = validateEscapeRecord({ ...base, [field]: SURR });
    assert.equal(v.ok, false, `${field} surrogate refuses: ${v.errors.join("|")}`);
  }
  assert.equal(validateEscapeRecord({ ...base, paths: [SURR] }).ok, false, "paths entry surrogate refuses");
  assert.equal(validateEscapeRecord({ ...base, authId: SURR }).ok, false, "authId surrogate refuses");
  assert.equal(validateEscapeRecord(base).ok, true, "non-vacuity: clean fixture passes");
  const res = resolutionRecord({ authority: `tty:${SURR}` });
  assert.equal(validateResolution(res, escapeAtCycle1()).ok, false, "resolution authority surrogate refuses");
  assert.equal(validateResolution({ ...res, note: SURR }, escapeAtCycle1()).ok, false, "resolution note surrogate refuses");
  assert.equal(validateWaiver({ ...waiverRecord(), authority: `tty:${SURR}` }, escapeAtCycle1()).ok, false, "waiver authority surrogate refuses");
});

test("round-15d: escapes mint doors refuse surrogate fields; buildEscapeEvent materializes checked paths (one-touch elements)", () => {
  const env = { id: ulid("E5F3"), ts: 730, episodeId: EP };
  assert.throws(
    () => buildEscapeEvent(env, { cycle: 1, taskId: SURR, authId: AUTH_A, evidenceRef: "ev", paths: ["../x.ts"] }, []),
    (e: unknown) => e instanceof EscapeArgsError && /canonical domain/.test((e as Error).message),
    "surrogate taskId refuses at the mint door",
  );
  // Stateful element getter: the minted record holds the CHECKED
  // value, read exactly once, never the caller's live array (the
  // cycle-21 one-touch guarantee extended to elements).
  const paths = ["first"];
  let reads = 0;
  Object.defineProperty(paths, "0", { enumerable: true, configurable: true, get() { reads++; return reads === 1 ? "first" : "second"; } });
  const rec = buildEscapeEvent(env, { cycle: 1, taskId: TASK_A, authId: AUTH_A, evidenceRef: "ev", paths }, []);
  assert.equal(rec.paths[0], "first", "minted value is the checked value");
  assert.equal(reads, 1, "element read exactly once");
  assert.notEqual(rec.paths, paths, "no aliasing of the caller's array");
  assert.equal(validateEscapeRecord(rec).ok, true);
  // Surrogate sessionRef / note at the act doors.
  const prefix0 = escapeAtCycle1();
  assert.throws(
    () => constructResolutionAct({ id: ulid("ACF4"), ts: 731, episodeId: EP, channel: TTY, sessionRef: SURR }, RES1, { escapeId: ESC1, taskId: TASK_A, decision: "accepted-widen", authId: AUTH_A, note: "n" }, prefix0),
    (e: unknown) => e instanceof EscapeArgsError && /sessionRef/.test((e as Error).message),
    "surrogate sessionRef refuses",
  );
  assert.throws(
    () => constructResolutionAct({ id: ulid("ACF5"), ts: 732, episodeId: EP, channel: TTY, sessionRef: null }, RES1, { escapeId: ESC1, taskId: TASK_A, decision: "accepted-widen", authId: AUTH_A, note: SURR }, prefix0),
    (e: unknown) => e instanceof EscapeArgsError && /note/.test((e as Error).message),
    "surrogate note refuses at the act door (digestOf would throw)",
  );
});

/* ============== round-15e solo-audit pins (mint-door envelope strings) ============== */

test("round-15e: escapes mint doors refuse surrogate/non-string episodeId and surrogate channel", () => {
  const prefix0 = escapeAtCycle1();
  assert.throws(
    () => buildEscapeEvent({ id: ulid("E5F4"), ts: 740, episodeId: SURR }, { cycle: 1, taskId: TASK_A, authId: AUTH_A, evidenceRef: "ev", paths: ["../x.ts"] }, []),
    (e: unknown) => e instanceof EscapeArgsError && /canonical string domain/.test((e as Error).message),
    "surrogate episodeId refuses at buildEscapeEvent",
  );
  assert.throws(
    () => constructWaiverAct({ id: ulid("ACF6"), ts: 741, episodeId: "ep-1", channel: `tty:${SURR}`, sessionRef: null }, WVR1, ESC1, prefix0),
    (e: unknown) => e instanceof EscapeArgsError && /owner-authority shape/.test((e as Error).message),
    "surrogate channel refuses (isOwnerAuthorityShape carries the canonical arm)",
  );
  assert.throws(
    () => constructWaiverAct({ id: ulid("ACF7"), ts: 742, episodeId: 42 as never, channel: TTY, sessionRef: null }, WVR1, ESC1, prefix0),
    (e: unknown) => e instanceof EscapeArgsError && (e as EscapeArgsError).code === "bad-envelope",
    "numeric episodeId refuses with the documented code (was: escape-unknown misdiagnosis)",
  );
});


/* ============== convergence cycle-18 pin (CE-1) ==============
 * The mint doors screened episodeId by canonicalString only — ""
 * is a canonical string — so constructResolutionAct minted an act
 * with episodeId "" against a malformed escape whose episodeId was
 * also "" (the fold faults it malformed-blocking, so no verdict
 * flipped; but the mint door disagreed with its own record door).
 * Non-empty arm restored at all four mint sites (round-15e). */

test("convergence CE-1: mint doors refuse empty episodeId (act builders included)", () => {
  const prefix0 = escapeAtCycle1();
  assert.throws(
    () => constructResolutionAct({ id: ulid("ACF8"), ts: 750, episodeId: "", channel: TTY, sessionRef: null }, RES1, { escapeId: ESC1, taskId: TASK_A, decision: "accepted-widen", authId: AUTH_A, note: "n" }, prefix0),
    (e: unknown) => e instanceof EscapeArgsError && (e as EscapeArgsError).code === "bad-envelope",
    "empty episodeId refuses at the act door",
  );
  assert.throws(
    () => buildEscapeEvent({ id: ulid("E5F5"), ts: 751, episodeId: "" }, { cycle: 1, taskId: TASK_A, authId: AUTH_A, evidenceRef: "ev", paths: ["../x.ts"] }, []),
    (e: unknown) => e instanceof EscapeArgsError && (e as EscapeArgsError).code === "bad-envelope",
    "empty episodeId refuses at buildEscapeEvent",
  );
  // Non-vacuity: the clean envelope still mints.
  const act = constructResolutionAct({ id: ulid("ACF9"), ts: 752, episodeId: EP, channel: TTY, sessionRef: null }, RES1, { escapeId: ESC1, taskId: TASK_A, decision: "accepted-widen", authId: AUTH_A, note: "n" }, prefix0);
  assert.equal(act.episodeId, EP);
});

/* ============== convergence confirmation pins (LE-1/LE-2/LE-3) ==============
 * Dead-mint agreement: act builders must not mint against shape-
 * malformed escapes (LE-3), must screen payload taskId/authId as
 * values (LE-1), and record doors must refuse totals over the
 * canonical 1 MiB cap (LE-2) — the fold contained every case with a
 * BLOCKING fault (no verdict flip), but mint/validator/fold-openability
 * disagreed. All probes: .tre/delegation/converge-confirm2/probes/escapes/r1,r2. */

test("convergence LE-1/LE-3: act builders refuse malformed escapes and illegal payload fields", () => {
  const badEsc = { ...escapeAtCycle1()[0]!, paths: [] as string[] };
  assert.throws(
    () => constructResolutionAct({ id: ulid("ACFA"), ts: 760, episodeId: EP, channel: TTY, sessionRef: null }, RES1, { escapeId: ESC1, taskId: TASK_A, decision: "accepted-widen", authId: AUTH_A, note: "n" }, [badEsc]),
    (e: unknown) => e instanceof EscapeArgsError && (e as EscapeArgsError).code === "escape-malformed",
    "resolution act refuses a malformed escape (paths=[])",
  );
  assert.throws(
    () => constructWaiverAct({ id: ulid("ACFB"), ts: 761, episodeId: EP, channel: TTY, sessionRef: null }, WVR1, ESC1, [badEsc]),
    (e: unknown) => e instanceof EscapeArgsError && (e as EscapeArgsError).code === "escape-malformed",
    "waiver act refuses a malformed escape",
  );
  const numEsc = { ...escapeAtCycle1()[0]!, taskId: 42 as never };
  assert.throws(
    () => constructResolutionAct({ id: ulid("ACFC"), ts: 762, episodeId: EP, channel: TTY, sessionRef: null }, RES1, { escapeId: ESC1, taskId: 42 as never, decision: "accepted-widen", authId: AUTH_A, note: "n" }, [numEsc]),
    (e: unknown) => e instanceof EscapeArgsError && (e as EscapeArgsError).code === "bad-field" && /taskId is required/.test((e as Error).message),
    "payload taskId=42 refuses at its own screen (equality with malformed escape no longer mints)",
  );
  // Non-vacuity: clean prefix still mints both act kinds.
  const okA = constructResolutionAct({ id: ulid("ACFD"), ts: 763, episodeId: EP, channel: TTY, sessionRef: null }, RES1, { escapeId: ESC1, taskId: TASK_A, decision: "accepted-widen", authId: AUTH_A, note: "n" }, escapeAtCycle1());
  assert.equal(okA.op, "scope-escape-resolution");
});

test("convergence LE-2: record doors refuse totals over the canonical 1 MiB cap", () => {
  // Total-size shape: NO single field trips its own screen (each is
  // canonical), but the whole record exceeds the 1 MiB digest cap.
  const bigPaths = Array.from({ length: 40 }, () => "x".repeat(32 * 1024) + ".ts");
  const base = escapeAtCycle1()[0]!;
  assert.equal(validateEscapeRecord({ ...base, paths: bigPaths }).ok, false, "oversize-total escape record refuses at the door");
  assert.throws(
    () => buildEscapeEvent({ id: ulid("E5F6"), ts: 770, episodeId: EP }, { cycle: 1, taskId: TASK_A, authId: AUTH_A, evidenceRef: "ev", paths: bigPaths }, []),
    (e: unknown) => e instanceof EscapeArgsError && /1 MiB/.test((e as Error).message),
    "oversize-total mint refuses (was: minted, digestOf threw)",
  );
  const bigNote = "n".repeat(1024 * 1024 - 64);
  assert.throws(
    () => buildResolutionRecord({ id: RES1, ts: 771, episodeId: EP }, { escapeId: ESC1, taskId: TASK_A, decision: "accepted-widen", authId: AUTH_A, authority: TTY, note: bigNote }, escapeAtCycle1()),
    (e: unknown) => e instanceof EscapeArgsError && /1 MiB/.test((e as Error).message),
    "oversize resolution record refuses",
  );
  assert.equal(validateEscapeRecord(base).ok, true, "non-vacuity: clean record validates");
});

/* ============== convergence confirmation pins (ME-1/ME-3) ==============
 * ME-1: record builders minted against shape-malformed escapes
 * (dead mints — fold faults them blocking, no verdict flip).
 * ME-3: oversize sessionRef/channel minted acts whose whole-record
 * digest throws (acts are ledger records too). Probes:
 * .tre/delegation/converge-c1/probes/escapes/p1,p4. */

test("convergence ME-1: record builders refuse malformed escapes (escape-malformed)", () => {
  const badEsc = { ...escapeAtCycle1()[0]!, paths: [] as string[] };
  assert.throws(
    () => buildResolutionRecord({ id: RES1, ts: 780, episodeId: EP }, { escapeId: ESC1, taskId: TASK_A, decision: "accepted-widen", authId: AUTH_A, authority: TTY, note: "n" }, [badEsc]),
    (e: unknown) => e instanceof EscapeArgsError && (e as EscapeArgsError).code === "escape-malformed",
    "resolution record refuses a malformed escape",
  );
  assert.throws(
    () => buildWaiverRecord({ id: WVR1, ts: 781, episodeId: EP }, { escapeId: ESC1, authority: TTY }, [badEsc]),
    (e: unknown) => e instanceof EscapeArgsError && (e as EscapeArgsError).code === "escape-malformed",
    "waiver record refuses a malformed escape",
  );
  const okR = buildResolutionRecord({ id: RES1, ts: 782, episodeId: EP }, { escapeId: ESC1, taskId: TASK_A, decision: "accepted-widen", authId: AUTH_A, authority: TTY, note: "n" }, escapeAtCycle1());
  assert.equal(okR.kind, "scope-escape-resolution", "non-vacuity: clean prefix mints");
});

test("convergence ME-3: act envelopes screen oversize sessionRef/channel (ledger-encodable acts only)", () => {
  const big = "x".repeat(700 * 1024);
  assert.throws(
    () => constructWaiverAct({ id: ulid("ACFE"), ts: 790, episodeId: EP, channel: TTY, sessionRef: big }, WVR1, ESC1, escapeAtCycle1()),
    (e: unknown) => e instanceof EscapeArgsError && /sessionRef exceeds/.test((e as Error).message),
    "oversize sessionRef refuses at the act door",
  );
  assert.throws(
    () => constructWaiverAct({ id: ulid("ACFF"), ts: 791, episodeId: EP, channel: `tty:${big}`, sessionRef: null }, WVR1, ESC1, escapeAtCycle1()),
    (e: unknown) => e instanceof EscapeArgsError && /channel exceeds/.test((e as Error).message),
    "oversize channel refuses at the act door",
  );
  const ok = constructWaiverAct({ id: ulid("ACF0"), ts: 792, episodeId: EP, channel: TTY, sessionRef: "small" }, WVR1, ESC1, escapeAtCycle1());
  assert.equal(ok.sessionRef, "small", "non-vacuity: clean envelope mints");
});

test("convergence NE-1: act envelope combined-size screen (episodeId+channel+sessionRef sum over cap refuses)", () => {
  const prefix0 = escapeAtCycle1();
  assert.throws(
    () => constructWaiverAct({ id: ulid("ACG0"), ts: 800, episodeId: "e".repeat(600 * 1024), channel: `tty:${"x".repeat(510 * 1024)}`, sessionRef: "s".repeat(510 * 1024) }, WVR1, ESC1, prefix0),
    (e: unknown) => e instanceof EscapeArgsError && /combined/.test((e as Error).message),
    "combined envelope over cap refuses (each field alone under its screen)",
  );
  const okA = constructWaiverAct({ id: ulid("ACG1"), ts: 801, episodeId: EP, channel: TTY, sessionRef: "small" }, WVR1, ESC1, prefix0);
  assert.equal(okA.op, "scope-escape-waiver", "non-vacuity: clean envelope mints");
});

test("convergence NE-1s: resolution act whole-record size screen (big taskId/authId + sessionRef refuses)", () => {
  const bigTask = "t".repeat(600 * 1024);
  const bigAuth = "a".repeat(400 * 1024);
  const bigEsc = { ...escapeAtCycle1()[0]!, taskId: bigTask, authId: bigAuth };
  assert.equal(validateEscapeRecord(bigEsc).ok, true, "the escape itself is valid + digestible (total < cap)");
  assert.throws(
    () => constructResolutionAct({ id: ulid("ACG2"), ts: 810, episodeId: EP, channel: TTY, sessionRef: "s".repeat(400 * 1024) }, RES1, { escapeId: ESC1, taskId: bigTask, decision: "accepted-widen", authId: bigAuth, note: "n" }, [bigEsc]),
    (e: unknown) => e instanceof EscapeArgsError && /whole|total-size/.test((e as Error).message) && /exceeds/.test((e as Error).message),
    "payload+envelope over cap refuses (was: minted undigestible act, fold closed CLEAN)",
  );
  const okAct = constructResolutionAct({ id: ulid("ACG3"), ts: 811, episodeId: EP, channel: TTY, sessionRef: null }, RES1, { escapeId: ESC1, taskId: TASK_A, decision: "accepted-widen", authId: AUTH_A, note: "n" }, escapeAtCycle1());
  assert.equal(okAct.op, "scope-escape-resolution", "non-vacuity: clean act mints");
});

/* ============== finite HE-3 pin (envelope canonicality at pairing) ============== */

test("finite HE-3: pairing refuses acts with non-canonical envelopes (undigestible acts never consume)", () => {
  const rec = resolutionRecord();
  const good = resolutionAct(rec, ACT_R1);
  assert.equal(foldEscapeStates([...escapeAtCycle1(), rec, good], EP, OI).escapes[0]!.state, "resolved", "control: clean act consumes");
  const SURR = "bad\ud800id";
  for (const bad of [
    { ...good, sessionRef: SURR },
    { ...good, ts: 1e21 },
    { ...good, sessionRef: 42 },
    { ...good, extraSurrogate: SURR } as never,
  ]) {
    const f = foldEscapeStates([...escapeAtCycle1(), rec, bad as EscapePrefixRecord], EP, OI);
    assert.equal(f.escapes[0]!.state, "open", `non-canonical envelope never consumes: ${JSON.stringify(bad).slice(0, 60)}`);
    assert.ok(f.errors.some((e) => /envelope is not canonical/.test(e)), "cited at pairing");
  }
});
