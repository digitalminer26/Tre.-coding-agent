/**
 * NDR-k duty tests — POSITIVE `dutyTotal` coverage over the four
 * candidate kinds, focused on the S7-F2/F3 single-source guarantee:
 * recovery re-derives with the FULL ordered filing stage ladder
 * (`filingStageLadder`, S7-F4), so a candidate that would have been
 * refused at an EARLIER live-intake stage can never replay under a
 * later MIXED code, and a gate refusal is legal only when the full
 * ladder is ELIGIBLE over P(W) while the recorded collision code
 * holds over the refusal's append-time prefix.
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { dutyTotal, type RecoveryDutyInput } from "../src/findings/recovery.js";
import { prefixBinding, DRAFT_MAGIC } from "../src/findings/intake.js";
import type { AuditFilingPayload } from "../src/findings/records.js";

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const line = (x: object) => JSON.stringify(x);

const OK_REPRO = { kind: "probe", command: "node probe.js", preFixObserved: "observed defect", postFixExpected: "no defect" };

const baseHeader = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  route: "code-fix",
  surface: "code",
  severity: "major",
  verdictBasis: "repro",
  claim: "parser drops trailing token",
  correctionOf: null,
  cureActRef: null,
  scopeRefs: ["src/x.ts#L1"],
  evidenceRefs: ["sess-1"],
  repro: OK_REPRO,
  affectedNorm: null,
  ...over,
});

const draftText = (header: Record<string, unknown>): string =>
  `${DRAFT_MAGIC}\n${JSON.stringify(header)}\nfull prose evidence`;

const payloadOf = (text: string, over: Partial<AuditFilingPayload> = {}): AuditFilingPayload => ({
  findingDraftRef: "drafts/x",
  draftSha256: sha(text),
  claim: "parser drops trailing token",
  cycle: 1,
  taskId: null,
  cureActRef: null,
  ...over,
});

/** Build a duty input over: [R1, F, ...pLines, W, ...post] with the
 * candidate refusal R2 LAST. `bindingLines` decides which prefix R2
 * binds (P(W) → pinned; its own predecessor → gate-shaped). */
function dutyFixture(opts: {
  pLines?: string[];
  postLines?: string[];
  bind: "pinned" | "append-time";
  refusal: Record<string, unknown>;
  actDraftSha256: string;
  actPayload: AuditFilingPayload;
}): { result: ReturnType<typeof dutyTotal>; lines: string[] } {
  const head = [
    line({ id: "R1", kind: "audit-filing-intake-refusal", refusedActId: "A" }),
    line({ id: "F", kind: "owner-filing-integrity-fault", actId: "A", failingCheck: "intake-refusal", refusalRecordId: "R1", evidenceRefs: ["R1"] }),
    ...(opts.pLines ?? []),
  ];
  const pBind = prefixBinding(head);
  const w = line({ id: "W", kind: "filing-integrity-disposition", faultId: "F", outcome: "withdrawn", refusalRecordId: "R1", readjudicationPrefixEndId: pBind.intakePrefixEndId, readjudicationPrefixSha256: pBind.intakePrefixSha256 });
  const before = [...head, w, ...(opts.postLines ?? [])];
  const bindBase = opts.bind === "pinned" ? head : before;
  const b = prefixBinding(bindBase);
  const r2 = line({
    id: "R2", kind: "audit-filing-intake-refusal", refusedActId: "A",
    spoolObserved: null, observedSha256: null,
    intakePrefixEndId: b.intakePrefixEndId, intakePrefixSha256: b.intakePrefixSha256,
    ...opts.refusal,
  });
  const lines = [...before, r2];
  const result = dutyTotal({
    withdrawalId: "W", lines, episodeDir: "/unused-for-refusals",
    actDraftSha256: opts.actDraftSha256, actPayload: opts.actPayload,
  });
  return { result, lines };
}

test("dutyTotal (b) POSITIVE pinned refusal: full ladder over P(W) re-derives the recorded code → replay", () => {
  // cureActRef "CURE" names no residual-cure act anywhere: the MIXED
  // stage yields cure-unknown-act over P(W); every earlier stage
  // passes. R2 is P(W)-bound → kind (b) → replay.
  const h = baseHeader({ cureActRef: "CURE" });
  const text = draftText(h);
  const { result } = dutyFixture({
    bind: "pinned",
    refusal: { diagnosticCode: "cure-unknown-act", checkClass: "mixed", adjudicatedDraftBytes: text },
    actDraftSha256: sha(text),
    actPayload: payloadOf(text, { cureActRef: "CURE" }),
  });
  assert.equal(result.duty, "replay");
  if (result.duty === "replay") {
    assert.equal(result.candidateKind, "pinned-refusal");
    assert.equal(result.outcome.pinnedVerdict, "refused");
    assert.equal(result.outcome.pinnedVerdictCode, "cure-unknown-act");
    assert.equal(result.outcome.refusalRecordId, "R2");
  }
});

test("S7-F3 ORDERING: a draft the intake refuses EARLIER never replays under a later MIXED code", () => {
  // The draft header CLAIM disagrees with the act payload (must-equal
  // stage → owner-filing-mapping) AND names an unknown cure act
  // (MIXED cure-unknown-act). The live intake refuses at the EARLIER
  // stage, so a durable R2 recording the LATER mixed code is forged:
  // the MIXED-only re-derivation the old code ran would have replayed
  // it; the full ordered ladder rejects it.
  const h = baseHeader({ cureActRef: "CURE" });
  const text = draftText(h);
  const { result } = dutyFixture({
    bind: "pinned",
    refusal: { diagnosticCode: "cure-unknown-act", checkClass: "mixed", adjudicatedDraftBytes: text },
    actDraftSha256: sha(text),
    actPayload: payloadOf(text, { cureActRef: "CURE", claim: "A DIFFERENT claim than the header carries" }),
  });
  assert.equal(result.duty, "group-fault-after-validation");
  if (result.duty === "group-fault-after-validation") {
    assert.equal(result.candidateKind, "pinned-refusal");
    assert.equal(result.failingCheck, "readjudication-group");
    assert.ok(result.reason.includes("owner-filing-mapping"), "the re-derived verdict names the EARLIER stage's code");
  }
});

test("S7-F4 vocab-before-shape ORDER: a bad vocab replays only as malformed-input, never under a shape code", () => {
  // severity fails the closed vocab; the header ALSO has a malformed
  // affectedNorm (a later shape stage). The ladder's FIRST failing
  // stage is vocab → malformed-input.
  const h = baseHeader({ severity: "apocalyptic", affectedNorm: { doc: 7, anchor: "a" } as unknown });
  const text = draftText(h);
  const ok = dutyFixture({
    bind: "pinned",
    refusal: { diagnosticCode: "malformed-input", checkClass: "draft-derivative", adjudicatedDraftBytes: text },
    actDraftSha256: sha(text),
    actPayload: payloadOf(text),
  });
  assert.equal(ok.result.duty, "replay");
  const forged = dutyFixture({
    bind: "pinned",
    refusal: { diagnosticCode: "owner-filing-mapping", checkClass: "draft-derivative", adjudicatedDraftBytes: text },
    actDraftSha256: sha(text),
    actPayload: payloadOf(text),
  });
  assert.equal(forged.result.duty, "group-fault-after-validation");
});

test("dutyTotal (c) POSITIVE gate refusal: full ladder ELIGIBLE over P(W) + collision code holds at append-time → replay", () => {
  // P(W) carries finding T CLOSED by rejected-refuted → the
  // correction draft is eligible there. After W, an update moves T
  // OUT of the closed state before R2 appends — the same ladder over
  // R2's append-time prefix refuses correction-bad-target. Both
  // verdicts PROVEN (S7-F2).
  const h = baseHeader({ correctionOf: "T", severity: "blocker" });
  const text = draftText(h);
  const pLines = [
    line({ id: "T", kind: "audit-finding", severity: "major", route: "code-fix", ownerActRef: "OA-T" }),
    line({ id: "U1", kind: "audit-finding-update", findingId: "T", to: "rejected-refuted" }),
  ];
  const postLines = [
    line({ id: "U2", kind: "audit-finding-update", findingId: "T", to: "accepted" }),
  ];
  const { result } = dutyFixture({
    pLines, postLines, bind: "append-time",
    refusal: { diagnosticCode: "correction-bad-target", checkClass: "mixed", adjudicatedDraftBytes: text },
    actDraftSha256: sha(text),
    actPayload: payloadOf(text),
  });
  assert.equal(result.duty, "replay");
  if (result.duty === "replay") {
    assert.equal(result.candidateKind, "gate-refusal");
    assert.equal(result.outcome.pinnedVerdict, "eligible");
    assert.equal(result.outcome.pinnedVerdictCode, null);
  }
});

test("S7-F2: a gate-shaped refusal whose P(W) ladder is NOT eligible is forged, even when the collision code holds", () => {
  // Same collision as the positive gate test, but the draft's claim
  // disagrees with the payload: the FULL ladder refuses
  // owner-filing-mapping over P(W) too — the recorded
  // pinnedVerdict:"eligible" the gate shape asserts is FALSE.
  const h = baseHeader({ correctionOf: "T", severity: "blocker" });
  const text = draftText(h);
  const pLines = [
    line({ id: "T", kind: "audit-finding", severity: "major", route: "code-fix", ownerActRef: "OA-T" }),
    line({ id: "U1", kind: "audit-finding-update", findingId: "T", to: "rejected-refuted" }),
  ];
  const postLines = [line({ id: "U2", kind: "audit-finding-update", findingId: "T", to: "accepted" })];
  const { result } = dutyFixture({
    pLines, postLines, bind: "append-time",
    refusal: { diagnosticCode: "correction-bad-target", checkClass: "mixed", adjudicatedDraftBytes: text },
    actDraftSha256: sha(text),
    actPayload: payloadOf(text, { claim: "payload claim disagrees with the header (mapping stage fails FIRST everywhere)" }),
  });
  assert.equal(result.duty, "group-fault-after-validation");
  if (result.duty === "group-fault-after-validation") {
    assert.equal(result.candidateKind, "gate-refusal");
    assert.ok(result.reason.includes("eligible"));
  }
});

test("S7-F2: a gate refusal whose APPEND-TIME ladder yields a DIFFERENT code is forged (the collision never held)", () => {
  // Eligible over P(W); append-time the draft really fails
  // correction-bad-target — but R2 records correction-ambiguity.
  const h = baseHeader({ correctionOf: "T", severity: "blocker" });
  const text = draftText(h);
  const pLines = [
    line({ id: "T", kind: "audit-finding", severity: "major", route: "code-fix", ownerActRef: "OA-T" }),
    line({ id: "U1", kind: "audit-finding-update", findingId: "T", to: "rejected-refuted" }),
  ];
  const postLines = [line({ id: "U2", kind: "audit-finding-update", findingId: "T", to: "accepted" })];
  const { result } = dutyFixture({
    pLines, postLines, bind: "append-time",
    refusal: { diagnosticCode: "correction-ambiguity", checkClass: "mixed", adjudicatedDraftBytes: text },
    actDraftSha256: sha(text),
    actPayload: payloadOf(text),
  });
  assert.equal(result.duty, "group-fault-after-validation");
  if (result.duty === "group-fault-after-validation") {
    assert.equal(result.candidateKind, "gate-refusal");
    assert.ok(result.reason.includes("collision"));
  }
});

/* ============ closed-set fold c17-c (audit c17 F1, recovery leg) ======
 * dutyTotal gates the P(W) view with the SAME closed-set vocabulary
 * check BEFORE any kind validator runs. The drift re-derivation
 * consumes only the recorded observation and would otherwise replay a
 * byte-free drift refusal minted over a junk-op prefix the live intake
 * (post-fold) could never have produced. */

test("c17-c dutyTotal: a junk-op record inside P(W) throws the typed contract error BEFORE any validator runs (drift bypass closed)", () => {
  const h = baseHeader();
  const text = draftText(h);
  const junk = line({ id: "JUNK", kind: "owner-act", op: "totally-invalid" });
  // The typed error ESCAPES dutyTotal (never laundered into a group
  // fault or retry row) — ANY kind reaches the gate; the drift-shaped
  // candidate is the one that never consumes P(W) itself, and it is
  // the audited bypass:
  assert.throws(
    () => dutyFixture({
      pLines: [junk],
      bind: "pinned",
      refusal: {
        diagnosticCode: "owner-filing-draft-drift", checkClass: "filesystem-observation",
        adjudicatedDraftBytes: null, spoolObserved: "absent", observedSha256: null,
      },
      actDraftSha256: sha(text),
      actPayload: payloadOf(text),
    }),
    /OWNER_ACT_OPS_CLOSED_SET/,
  );
  // control: identical fixture, junk removed → drift replay works.
  const ok = dutyFixture({
    bind: "pinned",
    refusal: {
      diagnosticCode: "owner-filing-draft-drift", checkClass: "filesystem-observation",
      adjudicatedDraftBytes: null, spoolObserved: "absent", observedSha256: null,
    },
    actDraftSha256: sha(text),
    actPayload: payloadOf(text),
  });
  assert.equal(ok.result.duty, "replay");
  if (ok.result.duty === "replay") assert.equal(ok.result.candidateKind, "byte-free-drift-refusal");
});

test("c17-c dutyTotal: a junk-op record AFTER W (outside P(W)) does not trigger the gate (the gate is scoped to the claimed prefix)", () => {
  const h = baseHeader({ cureActRef: "CURE" });
  const text = draftText(h);
  const junk = line({ id: "JUNK", kind: "owner-act", op: "totally-invalid" });
  const { result } = dutyFixture({
    bind: "pinned",
    postLines: [junk],
    refusal: { diagnosticCode: "cure-unknown-act", checkClass: "mixed", adjudicatedDraftBytes: text },
    actDraftSha256: sha(text),
    actPayload: payloadOf(text, { cureActRef: "CURE" }),
  });
  assert.equal(result.duty, "replay");
});
