/**
 * G2 increment 1 — norm fold, snapshots, projection, pin-first gate
 * (src/findings/norms.ts; §14.11). Pins: CAS + from-state replay,
 * authority/digest rules, supersedes chain, snapshot verify/publish,
 * projection derivation, pin resolution + stamping through BOTH real
 * intake paths (owner-filing adjudicateFiling + auditor admission).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildNormsProjection,
  currentNormFor,
  foldNorms,
  makePinGate,
  mintNormId,
  publishNormSnapshot,
  resolveAgainstPins,
  screenNormCreated,
  screenNormTransition,
  verifyNormSnapshot,
  type NormPin,
} from "../src/findings/norms.js";
import { DRAFT_MAGIC, admitAuditorFinding, adjudicateFiling, spoolDraft } from "../src/findings/intake.js";
import { mintUlid } from "../src/findings/ulid.js";
import type { AuditFinding, OwnerAct } from "../src/findings/records.js";
import { ENVELOPE_SCHEMA } from "../src/findings/records.js";
import { AttemptRunner, type AttemptTask } from "../src/runner/attempt.js";
import { createEpisodeLayout, episodeDir, GRAPH_SCHEMA_ID, type EpisodeGraph } from "../src/episode/journal.js";
import { validatePinFreshness, assertPinFreshness, latestAttemptPins, joinPinsWithFold } from "../src/findings/norms.js";

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const DIGEST = sha("anchored norm text v1");
const REF = `norms/sha256/${DIGEST}.txt`;

function created(normId = "N-1", over: Record<string, unknown> = {}) {
  return {
    kind: "norm-created", schema: ENVELOPE_SCHEMA, id: mintUlid(), ts: 100,
    episodeId: "ep-1", normId, doc: "docs/11", anchor: "§14.11", supersedes: null, ...over,
  };
}
function transition(normId = "N-1", over: Record<string, unknown> = {}) {
  return {
    kind: "norm-transition", schema: ENVELOPE_SCHEMA, id: mintUlid(), ts: 200,
    episodeId: "ep-1", normId, from: "drafted", to: "ratified", expectedRevision: 1,
    dispositionBy: "owner", authority: "tty:/dev/ttys000/owner-cli",
    sha256: DIGEST, anchorTextRef: REF, supersedes: null, ...over,
  };
}

test("g2-fold: creation + ratify folds to revision 2 ratified with digest", () => {
  const r = foldNorms([created(), transition()]);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  const n = r.norms.get("N-1")!;
  assert.equal(n.state, "ratified");
  assert.equal(n.revision, 2);
  assert.equal(n.sha256, DIGEST);
  assert.equal(n.anchorTextRef, REF);
  assert.equal(n.doc, "docs/11");
});

test("g2-fold: duplicate creation, unknown norm, CAS and from-state mismatches refuse", () => {
  assert.equal(foldNorms([created(), created()]).ok, false);
  const unk = foldNorms([transition("N-x")] as never);
  assert.equal(unk.ok, false);
  if (!unk.ok) assert.equal(unk.failure.code, "unknown-norm");
  const cas = foldNorms([created(), transition("N-1", { expectedRevision: 7 })]);
  assert.equal(cas.ok, false);
  if (!cas.ok) assert.equal(cas.failure.code, "cas-revision-mismatch");
  const from = foldNorms([created(), transition("N-1", { from: "ratified" })]);
  assert.equal(from.ok, false);
  if (!from.ok) assert.equal(from.failure.code, "from-state-mismatch");
});

test("g2-fold: authority and digest rules fail closed", () => {
  const noAuth = foldNorms([created(), transition("N-1", { authority: null })]);
  assert.equal(noAuth.ok, false);
  if (!noAuth.ok) assert.equal(noAuth.failure.code, "authority-required");
  const orch = foldNorms([created(), transition("N-1", { dispositionBy: "orchestrator" })]);
  assert.equal(orch.ok, false);
  if (!orch.ok) assert.equal(orch.failure.code, "authority-required");
  const noDigest = foldNorms([created(), transition("N-1", { sha256: null })]);
  assert.equal(noDigest.ok, false);
  if (!noDigest.ok) assert.equal(noDigest.failure.code, "digest-required");
  const noRef = foldNorms([created(), transition("N-1", { anchorTextRef: null })]);
  assert.equal(noRef.ok, false);
  if (!noRef.ok) assert.equal(noRef.failure.code, "snapshot-ref-required");
});

test("g2-fold: rejected/superseded are terminal; ratified->drafted illegal", () => {
  const rej = foldNorms([created(), transition("N-1", { to: "rejected", sha256: null, anchorTextRef: null }), transition("N-1", { from: "rejected", to: "ratified", expectedRevision: 2 })]);
  assert.equal(rej.ok, false);
  if (!rej.ok) assert.equal(rej.failure.code, "terminal-transition");
  const back = foldNorms([created(), transition(), transition("N-1", { from: "ratified", to: "drafted", expectedRevision: 2 })]);
  assert.equal(back.ok, false);
  if (!back.ok) assert.equal(back.failure.code, "illegal-transition");
});

test("g2-fold: supersedes chain — unknown predecessor and cycles refuse; successor ratify keeps predecessor current until its own transition", () => {
  const unk = foldNorms([created("N-2", { supersedes: "N-9" })]);
  assert.equal(unk.ok, false);
  if (!unk.ok) assert.equal(unk.failure.code, "supersedes-unknown");
  const okFold = foldNorms([
    created("N-1"),
    transition("N-1"),
    created("N-2", { supersedes: "N-1" }),
  ]);
  assert.equal(okFold.ok, true);
  if (!okFold.ok) return;
  // Predecessor stays CURRENT while successor is merely drafted.
  const cur = currentNormFor(okFold.norms, { doc: "docs/11", anchor: "§14.11" });
  assert.equal(cur.status, "unique");
  if (cur.status === "unique") assert.equal(cur.norm.normId, "N-1");
});

test("g2-current: two ratified same-locant norms are ambiguous (fail closed)", () => {
  const d2 = sha("anchored norm text v2");
  const r = foldNorms([
    created("N-1"),
    transition("N-1"),
    created("N-2"),
    transition("N-2", { sha256: d2, anchorTextRef: `norms/sha256/${d2}.txt` }),
  ]);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  const cur = currentNormFor(r.norms, { doc: "docs/11", anchor: "§14.11" });
  assert.equal(cur.status, "ambiguous");
});

test("g2-snapshot: verify ok on matching bytes; missing/mismatched/corrupt-path refuse", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "tre-g2-snap-"));
  try {
    const folded = foldNorms([created(), transition()]);
    assert.equal(folded.ok, true);
    if (!folded.ok) return;
    const norm = folded.norms.get("N-1")!;
    assert.equal(verifyNormSnapshot(dir, norm).ok, false, "missing snapshot refuses");
    mkdirSync(path.join(dir, "norms", "sha256"), { recursive: true });
    writeFileSync(path.join(dir, "norms", "sha256", `${DIGEST}.txt`), "anchored norm text v1");
    assert.deepEqual(verifyNormSnapshot(dir, norm), { ok: true });
    writeFileSync(path.join(dir, "norms", "sha256", `${DIGEST}.txt`), "tampered bytes");
    assert.equal(verifyNormSnapshot(dir, norm).ok, false, "mismatched bytes refuse");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("g2-snapshot: publish is idempotent on equal bytes, refuses divergence", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "tre-g2-pub-"));
  try {
    mkdirSync(path.join(dir, "norms", "sha256"), { recursive: true });
    const first = publishNormSnapshot(dir, "anchored norm text v1");
    assert.equal(first.ok, true);
    if (!first.ok) return;
    assert.equal(first.sha256, DIGEST);
    assert.equal(first.reused, false);
    const snap = path.join(dir, "norms", "sha256", `${DIGEST}.txt`);
    writeFileSync(snap, "anchored norm text v1");
    const again = publishNormSnapshot(dir, "anchored norm text v1");
    assert.equal(again.ok, true);
    if (again.ok) assert.equal(again.reused, true);
    writeFileSync(snap, "divergent");
    const diverged = publishNormSnapshot(dir, "anchored norm text v1");
    assert.equal(diverged.ok, false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("g2-projection: derives tre-norms/1 shape from the fold, sorted ids", () => {
  const r = foldNorms([created("N-2"), created("N-1"), transition("N-1")]);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  const proj = buildNormsProjection("ep-1", r.norms);
  assert.equal(proj.schema, "tre-norms/1");
  assert.deepEqual(Object.keys(proj.norms), ["N-1", "N-2"]);
  assert.equal(proj.norms["N-1"]!.state, "ratified");
  assert.equal(proj.norms["N-1"]!.revision, 2);
  assert.equal(proj.norms["N-2"]!.state, "drafted");
});

const PIN: NormPin = {
  normId: "N-1", revision: 2, sha256: DIGEST,
  doc: "docs/11", anchor: "§14.11", pinnedState: "ratified",
};

test("g2-pins: resolution order — unpinned without pins/match, ambiguous on two live matches, not-ratified on drafted pin, stamp on match", () => {
  const cited = { doc: "docs/11", anchor: "§14.11" };
  assert.deepEqual(resolveAgainstPins(cited, null), { pass: false, code: "norm-unpinned" });
  assert.deepEqual(resolveAgainstPins(cited, []), { pass: false, code: "norm-unpinned" });
  assert.deepEqual(resolveAgainstPins({ doc: "x", anchor: "y" }, [PIN]), { pass: false, code: "norm-unpinned" });
  const amb = resolveAgainstPins(cited, [PIN, { ...PIN, normId: "N-2" }]);
  assert.deepEqual(amb, { pass: false, code: "norm-ambiguous" });
  const drafted = resolveAgainstPins(cited, [{ ...PIN, pinnedState: "drafted" }]);
  assert.deepEqual(drafted, { pass: false, code: "norm-not-ratified" });
  const good = resolveAgainstPins(cited, [PIN]);
  assert.deepEqual(good, { pass: true, stamped: { normId: "N-1", sha256: DIGEST } });
  assert.deepEqual(resolveAgainstPins(null, null), { pass: true, stamped: null });
  // A superseded pin does not count as live.
  const sup = resolveAgainstPins(cited, [{ ...PIN, pinnedState: "superseded" }, { ...PIN, normId: "N-2" }]);
  assert.deepEqual(sup, { pass: true, stamped: { normId: "N-2", sha256: DIGEST } });
});

function finding(over: Partial<AuditFinding> = {}): AuditFinding {
  return {
    schema: ENVELOPE_SCHEMA, id: mintUlid(), ts: 1000, episodeId: "ep-1", taskId: "t1",
    kind: "audit-finding", cycle: 1, origin: "auditor",
    producer: { endpoint: "e", model: "m", sessionId: "s" },
    ownerActRef: null, originRef: { origin: "intake", receiptId: "r1" }, correctionOf: null,
    route: "code-fix", surface: "code", severity: "major", verdictBasis: "repro",
    claim: "defect", claimDigest: sha("artifact"), findingRef: "findings/x",
    scopeRefs: ["src/a.ts"],
    repro: { kind: "probe", command: "npm t", preFixObserved: "bad", postFixExpected: "good" },
    evidenceRefs: ["ev1"], cureActRef: null,
    affectedNorm: { doc: "docs/11", anchor: "§14.11", sha256: null },
    ...over,
  } as AuditFinding;
}

test("g2-gate: stamps pin digest over worker null/forged digest; refuses unpinned with code", () => {
  const gate = makePinGate(() => [PIN]);
  const stamped = gate(finding());
  assert.equal(stamped.pass, true);
  if (stamped.pass) {
    assert.equal(stamped.finding.affectedNorm?.sha256, DIGEST, "worker null digest overwritten by pin");
  }
  const forged = gate(finding({ affectedNorm: { doc: "docs/11", anchor: "§14.11", sha256: sha("forged") } }));
  assert.equal(forged.pass, true);
  if (forged.pass) assert.equal(forged.finding.affectedNorm?.sha256, DIGEST, "worker forged digest overwritten");
  const noPins = makePinGate(() => null)(finding());
  assert.deepEqual(noPins, { pass: false, code: "norm-unpinned" });
  const pure = makePinGate(() => null)(finding({ affectedNorm: null }));
  assert.equal(pure.pass, true, "pure-code finding passes without pins");
  const human = makePinGate(() => null)(finding({ route: "human-review" }));
  assert.equal(human.pass, true, "gate applies to code-fix only");
});

test("g2-intake: auditor admission through the real pin gate stamps and journals", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "tre-g2-adm-"));
  try {
    const candidate = {
      schema: ENVELOPE_SCHEMA, ts: 1000, episodeId: "ep-1", taskId: "t1",
      kind: "audit-finding", cycle: 1, origin: "auditor",
      producer: { endpoint: "e", model: "m", sessionId: "s" },
      ownerActRef: null, originRef: { origin: "intake", receiptId: "r1" }, correctionOf: null,
      route: "code-fix", surface: "code", severity: "major", verdictBasis: "repro",
      claim: "defect", scopeRefs: ["src/a.ts"],
      repro: { kind: "probe", command: "npm t", preFixObserved: "bad", postFixExpected: "good" },
      evidenceRefs: ["ev1"], cureActRef: null,
      affectedNorm: { doc: "docs/11", anchor: "§14.11", sha256: null },
    } as never;
    const input = {
      episodeId: "ep-1", taskId: "t1", receiptId: "r1", candidate, now: 1000,
    } as never;
    const admitted = admitAuditorFinding(dir, input, {
      takenIds: new Set<string>(), artifactBytes: Buffer.from("artifact prose"),
      normGate: makePinGate(() => [PIN]), journalPath: path.join(dir, "j.jsonl"),
    });
    assert.equal(admitted.status, "admitted");
    if (admitted.status === "admitted") {
      assert.equal(admitted.finding.affectedNorm?.sha256, DIGEST, "admitted record carries the PIN digest");
    }
    const refused = admitAuditorFinding(dir, input, {
      takenIds: new Set<string>(), artifactBytes: Buffer.from("artifact prose 2"),
      normGate: makePinGate(() => null), journalPath: path.join(dir, "j.jsonl"),
    });
    assert.equal(refused.status, "refused-gate");
    if (refused.status === "refused-gate") {
      assert.equal(refused.journal.refusalCode, "norm-unpinned");
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("g2-intake: owner-filing adjudication through the pin gate stamps the applied finding", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "tre-g2-own-"));
  try {
    const header = {
      route: "code-fix", surface: "code", severity: "major", verdictBasis: "repro",
      repro: { kind: "probe", command: "npm t", preFixObserved: "bad", postFixExpected: "good" },
      claim: "defect", evidenceRefs: ["ev1"], scopeRefs: ["src/a.ts"], cureActRef: null,
      correctionOf: null,
      affectedNorm: { doc: "docs/11", anchor: "§14.11", sha256: null },
    };
    const bytes = Buffer.from(`${DRAFT_MAGIC}\n${JSON.stringify(header)}\nfull prose`, "utf8");
    const digest = spoolDraft(dir, bytes);
    const payload = {
      findingDraftRef: "drafts/live.md",
      draftSha256: digest,
      claim: "defect", cycle: 1, taskId: "t1", cureActRef: null,
    };
    const act = {
      schema: ENVELOPE_SCHEMA, id: "01ACT0000000000000000000AA", ts: 1, episodeId: "ep-1",
      kind: "owner-act", op: "audit-filing", payload,
      payloadDigest: sha("unused"), channel: "tty:dev", sessionRef: null, effectRecordIds: [],
    } as unknown as OwnerAct<"audit-filing">;
    const res = adjudicateFiling({
      episodeDir: dir, episodeId: "ep-1", prefix: [], prefixLines: [],
      act, producer: { endpoint: "ep", model: "m", sessionId: "s" },
      existingIds: new Set<string>(), now: 1000,
      normGate: makePinGate(() => [PIN]), gateJournalPath: path.join(dir, "j.jsonl"),
    });
    assert.equal(res.status, "applied", JSON.stringify(res));
    if (res.status === "applied") {
      assert.equal(res.finding.affectedNorm?.sha256, DIGEST, "applied finding carries the PIN digest");
    }
    const refused = adjudicateFiling({
      episodeDir: dir, episodeId: "ep-1", prefix: [], prefixLines: [],
      act, producer: { endpoint: "ep", model: "m", sessionId: "s" },
      existingIds: new Set<string>(), now: 1000,
      normGate: makePinGate(() => null), gateJournalPath: path.join(dir, "j.jsonl"),
    });
    assert.equal(refused.status, "refused-gate");
    if (refused.status === "refused-gate") {
      assert.equal(refused.journal.refusalCode, "norm-unpinned");
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("g2-fold: hostile carriers refuse, never throw (throwing getter, proxy, non-plain)", () => {
  const hostile: Record<string, unknown> = {};
  Object.defineProperty(hostile, "kind", { enumerable: true, get() { throw new Error("boom"); } });
  hostile.normId = "N-1";
  const r = foldNorms([hostile]);
  assert.equal(r.ok, false);
  const proxy = new Proxy({}, { get() { throw new Error("trap"); }, getPrototypeOf() { throw new Error("trap"); } });
  assert.equal(foldNorms([proxy]).ok, false);
  assert.equal(foldNorms([null, 42, "x"]).ok, false);
});

test("g2-mint: mintNormId is N-ULID shaped and collision-free over a taken set", () => {
  const taken = new Set<string>(["N-x"]);
  const id = mintNormId(taken);
  assert.match(id, /^N-[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
  assert.equal(taken.has(id), false);
});

test("g2-fold: successor lifecycle — predecessor superseded pair transition folds; wrong-edge supersession refuses", () => {
  const okFold = foldNorms([
    created("N-1"),
    transition("N-1"),
    created("N-2", { supersedes: "N-1" }),
    transition("N-2", { expectedRevision: 1 }),
    transition("N-1", { from: "ratified", to: "superseded", expectedRevision: 2, dispositionBy: "orchestrator", authority: null, sha256: null, anchorTextRef: null, supersedes: "N-2" }),
  ]);
  assert.equal(okFold.ok, true, JSON.stringify(okFold));
  if (!okFold.ok) return;
  assert.equal(okFold.norms.get("N-1")!.state, "superseded");
  assert.equal(okFold.norms.get("N-2")!.state, "ratified");
  const cur = currentNormFor(okFold.norms, { doc: "docs/11", anchor: "§14.11" });
  assert.equal(cur.status, "unique");
  if (cur.status === "unique") assert.equal(cur.norm.normId, "N-2");
  const wrongEdge = foldNorms([
    created("N-1"),
    transition("N-1"),
    transition("N-1", { from: "ratified", to: "superseded", expectedRevision: 2, dispositionBy: "orchestrator", authority: null, sha256: null, anchorTextRef: null, supersedes: "N-9" }),
  ]);
  assert.equal(wrongEdge.ok, false);
  if (!wrongEdge.ok) assert.equal(wrongEdge.failure.code, "supersedes-mismatch");
});

test("g2-act: builder mints act+transition pair with re-derivable digest; CAS/authority/digest refusals throw", async () => {
  const { buildNormTransitionAct, normTransitionPayloadDigest } = await import("../src/findings/norms.js");
  const folded = foldNorms([created("N-1")]);
  assert.equal(folded.ok, true);
  if (!folded.ok) return;
  const current = folded.norms.get("N-1")!;
  const tid = mintUlid();
  const { act, transition } = buildNormTransitionAct({
    envelope: { id: mintUlid(), ts: 300, episodeId: "ep-1", channel: "tty:/dev/ttys000", sessionRef: null },
    transitionId: tid, normId: "N-1", from: "drafted", to: "ratified", expectedRevision: 1,
    dispositionBy: "owner", authority: "tty:/dev/ttys000/owner-cli",
    sha256: DIGEST, anchorTextRef: REF, supersedes: null, current,
  });
  assert.equal(act.kind, "owner-act");
  assert.equal(act.op, "norm-transition");
  assert.deepEqual(act.effectRecordIds, [tid]);
  assert.equal(act.payloadDigest, normTransitionPayloadDigest(act.payload as never));
  // The minted pair folds: creation + transition = ratified rev 2.
  const refold = foldNorms([created("N-1"), { ...transition, ts: 200 }]);
  assert.equal(refold.ok, true);
  assert.throws(() => buildNormTransitionAct({
    envelope: { id: mintUlid(), ts: 300, episodeId: "ep-1", channel: "tty:/dev/ttys000", sessionRef: null },
    transitionId: tid, normId: "N-1", from: "ratified", to: "ratified", expectedRevision: 1,
    dispositionBy: "owner", authority: "tty:x", sha256: DIGEST, anchorTextRef: REF, supersedes: null, current,
  }), /CAS pre-check/);
  assert.throws(() => buildNormTransitionAct({
    envelope: { id: mintUlid(), ts: 300, episodeId: "ep-1", channel: "tty:/dev/ttys000", sessionRef: null },
    transitionId: tid, normId: "N-1", from: "drafted", to: "ratified", expectedRevision: 1,
    dispositionBy: "orchestrator", authority: null, sha256: DIGEST, anchorTextRef: REF, supersedes: null, current,
  }), /owner act/);
  assert.throws(() => buildNormTransitionAct({
    envelope: { id: mintUlid(), ts: 300, episodeId: "ep-1", channel: "tty:/dev/ttys000", sessionRef: null },
    transitionId: tid, normId: "N-1", from: "drafted", to: "ratified", expectedRevision: 1,
    dispositionBy: "owner", authority: "tty:x", sha256: null, anchorTextRef: REF, supersedes: null, current,
  }), /sha256/);
});

test("g2-audit A1: envelope + closed keys + normId charset enforced at the screens", () => {
  const noEnv = { ...created(), id: undefined, ts: undefined } as Record<string, unknown>;
  delete noEnv.id; delete noEnv.ts;
  assert.equal(screenNormCreated(noEnv).ok, false);
  assert.equal(screenNormCreated(created("N-1", { schema: "evil/9" })).ok, false);
  assert.equal(screenNormCreated(created("../etc/passwd")).ok, false);
  assert.equal(screenNormCreated(created("N-1", { doc: "   " })).ok, false);
  assert.equal(screenNormCreated(created("N-1", { admin: true })).ok, false);
  assert.equal(screenNormCreated(created("N-1", { episodeId: undefined })).ok, false);
});

test("g2-audit A1: absent episodeId refuses under an episode binding; single-successor enforced", () => {
  const noEp = created("N-1") as Record<string, unknown>;
  delete noEp.episodeId;
  const r = foldNorms([noEp], { episodeId: "ep-1" });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.failure.code, "episode-mismatch");
  const twoSucc = foldNorms([
    created("N-1"), transition("N-1"),
    created("N-2", { supersedes: "N-1" }), created("N-3", { supersedes: "N-1" }),
  ]);
  assert.equal(twoSucc.ok, false);
  if (!twoSucc.ok) assert.equal(twoSucc.failure.code, "supersedes-mismatch");
});

test("g2-audit A1: supersession requires the ratified successor whose creation edge points back", () => {
  const base = [
    created("N-1"), transition("N-1"), created("N-2", { supersedes: "N-1" }),
  ];
  const draftedSucc = foldNorms([...base,
    transition("N-1", { from: "ratified", to: "superseded", expectedRevision: 2, dispositionBy: "orchestrator", authority: null, sha256: null, anchorTextRef: null, supersedes: "N-2" })]);
  assert.equal(draftedSucc.ok, false);
  if (!draftedSucc.ok) assert.match(draftedSucc.failure.detail, /not ratified/);
  const wrongSucc = foldNorms([...base, created("N-3"),
    transition("N-1", { from: "ratified", to: "superseded", expectedRevision: 2, dispositionBy: "orchestrator", authority: null, sha256: null, anchorTextRef: null, supersedes: "N-3" })]);
  assert.equal(wrongSucc.ok, false);
});

test("g2-audit A1: malformed/forked pins refuse; provider throw converts to gate-error", () => {
  const cited = { doc: "docs/11", anchor: "§14.11" };
  assert.deepEqual(resolveAgainstPins(cited, [{ ...PIN, sha256: "" }]), { pass: false, code: "norm-unpinned" });
  assert.deepEqual(resolveAgainstPins(cited, [{ ...PIN, revision: 0 }]), { pass: false, code: "norm-unpinned" });
  assert.deepEqual(
    resolveAgainstPins(cited, [PIN, { ...PIN, sha256: sha("evil") }]),
    { pass: false, code: "norm-ambiguous" },
  );
  const gate = makePinGate(() => { throw new Error("provider boom"); });
  assert.deepEqual(gate(finding()), { pass: false, code: "gate-error" });
});

test("g2-audit A2: pin resolution is total over hostile carriers (non-array, getters, proxy finding)", () => {
  const cited = { doc: "docs/11", anchor: "§14.11" };
  assert.deepEqual(
    resolveAgainstPins(cited, { not: "array" } as never),
    { pass: false, code: "norm-unpinned" },
  );
  const evilPin = { normId: "N-1", revision: 2, sha256: DIGEST, anchor: "§14.11", pinnedState: "ratified" } as Record<string, unknown>;
  Object.defineProperty(evilPin, "doc", { enumerable: true, get() { throw new Error("getter boom"); } });
  assert.deepEqual(
    resolveAgainstPins(cited, [evilPin as never]),
    { pass: false, code: "norm-unpinned" },
  );
  const evilFinding = new Proxy(
    { route: "code-fix", affectedNorm: { doc: "docs/11", anchor: "§14.11" } },
    { get(t, k) { if (k === "affectedNorm") throw new Error("boom"); return (t as Record<string, unknown>)[k as string]; } },
  );
  const gate = makePinGate(() => [PIN]);
  assert.deepEqual(gate(evilFinding as never), { pass: false, code: "gate-error" });
});

test("g2-audit A4: payload digest equals the canonical owner-act derivation", async () => {
  const { normTransitionPayloadDigest } = await import("../src/findings/norms.js");
  const { ownerActPayloadDigest } = await import("../src/partition/authorize.js");
  const payload = {
    normId: "N-1", from: "drafted", to: "ratified", expectedRevision: 1,
    sha256: DIGEST, anchorTextRef: REF, supersedes: null,
  } as const;
  assert.equal(
    normTransitionPayloadDigest(payload),
    ownerActPayloadDigest("norm-transition", payload),
    "one canonical rule (§14.10.3 tre-canonical-json/1), never a local recipe",
  );
});

test("g2-audit A4: stamp discipline — a route-flipping gate is a contract breach, never admitted", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "tre-g2-a4flip-"));
  try {
    const header = {
      route: "code-fix", surface: "code", severity: "major", verdictBasis: "repro",
      repro: { kind: "probe", command: "npm t", preFixObserved: "bad", postFixExpected: "good" },
      claim: "defect", evidenceRefs: ["ev1"], scopeRefs: ["src/a.ts"], cureActRef: null,
      correctionOf: null, affectedNorm: { doc: "docs/11", anchor: "§14.11", sha256: null },
    };
    const bytes = Buffer.from(`${DRAFT_MAGIC}\n${JSON.stringify(header)}\nprose`, "utf8");
    const digest = spoolDraft(dir, bytes);
    const payload = { findingDraftRef: "drafts/live.md", draftSha256: digest, claim: "defect", cycle: 1, taskId: "t1", cureActRef: null };
    const act = {
      schema: ENVELOPE_SCHEMA, id: "01ACT0000000000000000000AA", ts: 1, episodeId: "ep-1",
      kind: "owner-act", op: "audit-filing", payload, payloadDigest: sha("x"),
      channel: "tty:dev", sessionRef: null, effectRecordIds: [],
    } as unknown as OwnerAct<"audit-filing">;
    const flipGate = (rec: AuditFinding) => ({ pass: true, finding: { ...rec, route: "human-review" as const } });
    assert.throws(() => adjudicateFiling({
      episodeDir: dir, episodeId: "ep-1", prefix: [], prefixLines: [],
      act, producer: { endpoint: "ep", model: "m", sessionId: "s" },
      existingIds: new Set<string>(), now: 1000,
      normGate: flipGate as never, gateJournalPath: path.join(dir, "j.jsonl"),
    }), /stamp discipline/);
    // And the honest pin gate still stamps cleanly on the same fixture.
    const ok = adjudicateFiling({
      episodeDir: dir, episodeId: "ep-1", prefix: [], prefixLines: [],
      act, producer: { endpoint: "ep", model: "m", sessionId: "s" },
      existingIds: new Set<string>(), now: 1000,
      normGate: makePinGate(() => [PIN]), gateJournalPath: path.join(dir, "j.jsonl"),
    });
    assert.equal(ok.status, "applied");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("g2-audit A4: whitespace-only authority refuses at the screen", () => {
  assert.equal(screenNormTransition(transition("N-1", { authority: "   " })).ok, false);
});

test("g2-audit B1: newline authority refused at screen and builder; S5 round-trip folds", async () => {
  assert.equal(screenNormTransition(transition("N-1", { authority: "tty:x\nEVIL" })).ok, false);
  const { buildNormTransitionAct } = await import("../src/findings/norms.js");
  const folded = foldNorms([created("N-1")]);
  assert.equal(folded.ok, true);
  if (!folded.ok) return;
  const cur = folded.norms.get("N-1")!;
  assert.throws(() => buildNormTransitionAct({
    envelope: { id: mintUlid(), ts: 3, episodeId: "ep-1", channel: "tty:x\nEVIL", sessionRef: null },
    transitionId: mintUlid(), normId: "N-1", from: "drafted", to: "ratified", expectedRevision: 1,
    dispositionBy: "owner", authority: "tty:x", sha256: DIGEST, anchorTextRef: REF, supersedes: null, current: cur,
  }), /single-line/);
});

test("g2-audit B2: locants NFC-normalize (NFD creation resolves against NFC pin)", () => {
  const nfd = "cafe\u0301";
  const nfcForm = "caf\u00e9";
  const r = foldNorms([created("N-1", { doc: nfd })]);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.norms.get("N-1")!.doc, nfcForm, "fold view carries the NFC locant");
  assert.deepEqual(
    resolveAgainstPins({ doc: nfcForm, anchor: "§14.11" }, [{ ...PIN, doc: nfd }]),
    { pass: true, stamped: { normId: "N-1", sha256: DIGEST } },
  );
});

test("g2-audit B2: builder refuses blank channel", async () => {
  const { buildNormTransitionAct } = await import("../src/findings/norms.js");
  const folded = foldNorms([created("N-1")]);
  assert.equal(folded.ok, true);
  if (!folded.ok) return;
  assert.throws(() => buildNormTransitionAct({
    envelope: { id: mintUlid(), ts: 3, episodeId: "ep-1", channel: "", sessionRef: null },
    transitionId: mintUlid(), normId: "N-1", from: "drafted", to: "ratified", expectedRevision: 1,
    dispositionBy: "owner", authority: "tty:x", sha256: DIGEST, anchorTextRef: REF, supersedes: null,
    current: folded.norms.get("N-1")!,
  }), /channel/);
});

test("g2-audit B4: builder refuses self-supersession at mint time", async () => {
  const { buildNormTransitionAct } = await import("../src/findings/norms.js");
  const folded = foldNorms([created("N-1")]);
  assert.equal(folded.ok, true);
  if (!folded.ok) return;
  assert.throws(() => buildNormTransitionAct({
    envelope: { id: mintUlid(), ts: 3, episodeId: "ep-1", channel: "tty:x", sessionRef: null },
    transitionId: mintUlid(), normId: "N-1", from: "drafted", to: "superseded", expectedRevision: 1,
    dispositionBy: "orchestrator", authority: null, sha256: null, anchorTextRef: null, supersedes: "N-1",
    current: folded.norms.get("N-1")!,
  }), /supersede itself/);
});

/* ---- increment 2: dispatch pin freezing + freshness gate ---- */

async function runnerFixture(gate?: (task: AttemptTask) => { pass: true } | { pass: false; code: string }, lockedGate?: (task: AttemptTask, critical: () => Promise<void>) => Promise<{ pass: true } | { pass: false; code: string }>) {
  const root = mkdtempSync(path.join(os.tmpdir(), "tre-g2pins-"));
  const graph: EpisodeGraph = {
    schema: GRAPH_SCHEMA_ID, episodeId: "ep-pins", goal: "pins",
    tasks: [{ id: "t1", persona: "implementer", promptRef: "prompts/t1.md", dependsOn: [] }],
  };
  await createEpisodeLayout(root, "ep-pins", graph);
  const dir = episodeDir(root, "ep-pins");
  const session = path.join(dir, "sessions", "t1.jsonl");
  writeFileSync(session, "");
  const runner = await AttemptRunner.open({
    root, episodeId: "ep-pins",
    spawner: { kind: "test-sleep", spawn: () => ({ command: "/bin/sleep", args: ["30"] }) },
    ...(lockedGate !== undefined ? { pinFreshnessGateLocked: lockedGate } : gate !== undefined ? { pinFreshnessGate: gate } : {}),
  });
  return { root, dir, session, runner };
}
const PINWIRE = { normId: "N-1", revision: 2, sha256: DIGEST, doc: "docs/11", anchor: "§14.11", pinnedState: "ratified" as const };

test("g2-pins: runner binds frozen pins+promptDigest into intent and resolve records", async () => {
  const { dir, runner } = await runnerFixture(() => ({ pass: true }));
  try {
    const handle = await runner.run({
      episodeId: "ep-pins", taskId: "t1", session: path.join(dir, "sessions", "t1.jsonl"),
      normPins: [PINWIRE], promptDigest: DIGEST,
    });
    const recs = (await runner.records()).filter((r) => r.kind === "attempt");
    assert.ok(recs.length >= 2, "intent + ok resolve");
    for (const r of recs) {
      const a = r as unknown as { normPins?: unknown; promptDigest?: unknown };
      assert.deepEqual(a.normPins, [PINWIRE], "pins copied intent -> resolve (spawnGen discipline)");
      assert.equal(a.promptDigest, DIGEST);
    }
    await runner.stop(handle);
  } finally { runner.close(true); }
});

test("g2-pins: stale pin refuses prompt-drift BEFORE any intent appends", async () => {
  const { dir, runner } = await runnerFixture(() => ({ pass: false, code: "prompt-drift" }));
  try {
    await assert.rejects(
      runner.run({
        episodeId: "ep-pins", taskId: "t1", session: path.join(dir, "sessions", "t1.jsonl"),
        normPins: [PINWIRE], promptDigest: DIGEST,
      }),
      (e: unknown) => e instanceof Error && (e as { code?: string }).code === "prompt-drift",
    );
    const recs = (await runner.records()).filter((r) => r.kind === "attempt");
    assert.equal(recs.length, 0, "no intent record on freshness refusal");
  } finally { runner.close(true); }
});

test("g2-pins: pins without a freshness gate refuse at dispatch (unverified pins never bind)", async () => {
  const { dir, runner } = await runnerFixture(undefined);
  try {
    await assert.rejects(
      runner.run({
        episodeId: "ep-pins", taskId: "t1", session: path.join(dir, "sessions", "t1.jsonl"),
        normPins: [PINWIRE],
      }),
      /no pinFreshnessGate/,
    );
    const recs = (await runner.records()).filter((r) => r.kind === "attempt");
    assert.equal(recs.length, 0);
  } finally { runner.close(true); }
});

test("g2-freshness: validatePinFreshness matrix + assertPinFreshness prompt-drift", () => {
  const folded = foldNorms([created("N-1"), transition("N-1")]);
  assert.equal(folded.ok, true);
  if (!folded.ok) return;
  const norms = folded.norms;
  assert.deepEqual(validatePinFreshness([PINWIRE], norms), [{ status: "fresh", pin: PINWIRE }]);
  const moved = validatePinFreshness([{ normId: "N-1", revision: 1, sha256: DIGEST, doc: "docs/11", anchor: "§14.11", pinnedState: "ratified" as const }], norms);
  assert.equal(moved[0]!.status, "stale-norm");
  const unknown = validatePinFreshness([{ normId: "N-9", revision: 1, sha256: DIGEST, doc: "docs/11", anchor: "§14.11", pinnedState: "ratified" as const }], norms);
  assert.equal(unknown[0]!.status, "stale-norm");
  const malformed = validatePinFreshness([{ normId: "N-1", revision: 0, sha256: DIGEST, doc: "docs/11", anchor: "§14.11", pinnedState: "ratified" } as never], norms);
  assert.equal(malformed[0]!.status, "malformed-pin");
  assert.deepEqual(assertPinFreshness([PINWIRE], norms), { pass: true });
  const refused = assertPinFreshness([{ normId: "N-1", revision: 1, sha256: DIGEST, doc: "docs/11", anchor: "§14.11", pinnedState: "ratified" as const }], norms);
  assert.equal(refused.pass, false);
  if (!refused.pass) assert.equal(refused.code, "prompt-drift");
  // Superseded norm: pin goes stale.
  const supSeq = [
    created("N-1"), transition("N-1"),
    created("N-2", { supersedes: "N-1" }), transition("N-2"),
    transition("N-1", { from: "ratified", to: "superseded", expectedRevision: 2, dispositionBy: "orchestrator", authority: null, sha256: null, anchorTextRef: null, supersedes: "N-2" }),
  ];
  const supFold = foldNorms(supSeq);
  assert.equal(supFold.ok, true);
  if (!supFold.ok) return;
  const stale = validatePinFreshness([PINWIRE], supFold.norms);
  assert.equal(stale[0]!.status, "stale-norm");
});

test("g2-pins: latestAttemptPins + joinPinsWithFold feed the intake gate from attempt records", () => {
  const records = [
    { kind: "attempt", taskId: "t1", episodeId: "ep-1", normPins: [{ normId: "N-9", revision: 1, sha256: DIGEST, doc: "docs/11", anchor: "§14.11", pinnedState: "ratified" as const }] },
    { kind: "attempt", taskId: "t2", episodeId: "ep-1", normPins: [PINWIRE] },
    { kind: "attempt", taskId: "t1", episodeId: "ep-1", normPins: [PINWIRE] },
    { kind: "decision-intent", taskId: "t1", episodeId: "ep-1" },
  ];
  assert.deepEqual(latestAttemptPins(records, "t1", "ep-1"), [PINWIRE]);
  assert.equal(latestAttemptPins(records, "t9", "ep-1"), null);
  assert.equal(latestAttemptPins(records, "t1", "ep-other"), null);
  const folded = foldNorms([created("N-1"), transition("N-1")]);
  assert.equal(folded.ok, true);
  if (!folded.ok) return;
  const joined = joinPinsWithFold([PINWIRE], folded.norms);
  assert.equal(joined.length, 1);
  assert.equal(joined[0]!.doc, "docs/11");
  assert.equal(joined[0]!.pinnedState, "ratified");
  // Unknown-to-fold pins JOIN as self-describing frozen pins (the
  // in-flight snapshot is the authority at intake); locant-contradicting
  // pins drop. A pin for an unknown norm still joins — freshness at
  // dispatch is where unknown norms refuse (validatePinFreshness).
  const unknownJoined = joinPinsWithFold([{ normId: "N-9", revision: 1, sha256: DIGEST, doc: "docs/11", anchor: "§14.11", pinnedState: "ratified" as const }], folded.norms);
  assert.equal(unknownJoined.length, 1);
  assert.equal(unknownJoined[0]!.normId, "N-9");
  const contra = joinPinsWithFold([{ normId: "N-1", revision: 2, sha256: DIGEST, doc: "docs/EVIL", anchor: "§14.11", pinnedState: "ratified" as const }], folded.norms);
  assert.deepEqual(contra, [], "locant-contradicting pins drop, never stamp");
});

test("g2-audit C1: resume inherits frozen pins; differing pins refuse; gate mutation cannot rebind", async () => {
  const sleepSpawner = { kind: "test-sleep", spawn: () => ({ command: "/bin/sleep", args: ["30"] }) };
  // (a) pinless resume inherits the frozen set (freshness re-validated).
  {
    const { dir, session, runner } = await runnerFixture(() => ({ pass: true }));
    try {
      const h = await runner.run({ episodeId: "ep-pins", taskId: "t1", session, normPins: [PINWIRE], promptDigest: DIGEST });
      await runner.stop(h);
      const h2 = await runner.resume({ episodeId: "ep-pins", taskId: "t1", session }, h.attemptId);
      const recs = (await runner.records()).filter((r) => r.kind === "attempt");
      assert.deepEqual(recs[recs.length - 1]!.normPins, [PINWIRE], "resume intent inherits frozen pins");
      await runner.stop(h2);
    } finally { runner.close(true); }
    void dir;
  }
  // (b) resume with DIFFERENT pins refuses bad-input, no new intent.
  {
    const { session, runner } = await runnerFixture(() => ({ pass: true }));
    try {
      const h = await runner.run({ episodeId: "ep-pins", taskId: "t1", session, normPins: [PINWIRE] });
      await runner.stop(h);
      const before = (await runner.records()).filter((r) => r.kind === "attempt").length;
      await assert.rejects(
        runner.resume({ episodeId: "ep-pins", taskId: "t1", session, normPins: [{ normId: "N-2", revision: 1, sha256: sha("two"), doc: "docs/11", anchor: "§14.11", pinnedState: "ratified" as const }] }, h.attemptId),
        /frozen pin set/,
      );
      const after = (await runner.records()).filter((r) => r.kind === "attempt").length;
      assert.equal(after, before, "mismatch refusal appends nothing");
    } finally { runner.close(true); }
  }
  // (c) gate mutation of task pins does not rebind.
  {
    const { session, runner } = await runnerFixture((task) => {
      (task.normPins as { sha256: string }[])[0]!.sha256 = sha("gate-mutated");
      return { pass: true };
    });
    try {
      const h = await runner.run({ episodeId: "ep-pins", taskId: "t1", session, normPins: [{ ...PINWIRE }] });
      const recs = (await runner.records()).filter((r) => r.kind === "attempt");
      assert.equal(recs[0]!.normPins![0]!.sha256, DIGEST, "snapshot-before-gate binds");
      await runner.stop(h);
    } finally { runner.close(true); }
    void sleepSpawner;
  }
});

test("fresh-audit F2 (cycle 2): resume revalidates inherited pins — superseded norm refuses prompt-drift", async () => {
  // Resume inherits the frozen pin set and spawnAttempt gates it.
  // If the norm was superseded between spawn and resume, the
  // inherited pins are stale and resume MUST refuse — riding the
  // original dispatch verdict forever would run a resumed worker
  // on superseded norms under a fresh-looking intent.
  const { S5Log } = await import("../src/findings/s5log.js");
  const { makeHostPinFreshnessGate } = await import("../src/host/supervise.js");
  const dir = mkdtempSync(path.join(os.tmpdir(), "tre-fresh-f2-"));
  let runner: AttemptRunner | undefined;
  try {
    const slogPath = path.join(dir, "findings.jsonl");
    const slog = new S5Log({ path: slogPath });
    slog.appendUnit(() => [created("N-1"), transition("N-1")]);
    const gate = makeHostPinFreshnessGate(slogPath);
    assert.ok(gate !== null);
    const f = await runnerFixture(gate);
    runner = f.runner;
    const h = await f.runner.run({
      episodeId: "ep-pins", taskId: "t1", session: path.join(f.dir, "sessions", "t1.jsonl"),
      normPins: [PINWIRE], promptDigest: DIGEST,
    });
    await f.runner.stop(h);
    // Supersede N-1 between spawn and resume.
    const D2 = sha("text v2");
    slog.appendUnit(() => [
      created("N-2", { supersedes: "N-1" }),
      transition("N-2", { sha256: D2, anchorTextRef: `norms/sha256/${D2}.txt` }),
      transition("N-1", { from: "ratified", to: "superseded", expectedRevision: 2, dispositionBy: "orchestrator", authority: null, sha256: null, anchorTextRef: null, supersedes: "N-2" }),
    ].map((r, i) => ({ ...r, id: "04" + String(50 + i).padStart(24, "0") })));
    const before = (await f.runner.records()).filter((r) => r.kind === "attempt").length;
    await assert.rejects(
      f.runner.resume({ episodeId: "ep-pins", taskId: "t1", session: path.join(f.dir, "sessions", "t1.jsonl") }, h.attemptId),
      (e: unknown) => e instanceof Error && (e as { code?: string }).code === "prompt-drift",
      "resume on superseded pins must refuse prompt-drift",
    );
    const after = (await f.runner.records()).filter((r) => r.kind === "attempt").length;
    assert.equal(after, before, "refused resume appends no intent");
  } finally { runner?.close(true); rmSync(dir, { recursive: true, force: true }); }
});

test("fresh-audit F3 (cycle 2): resume must not rebind a different promptDigest under frozen pins", async () => {
  // Pins are frozen at spawn (§14.11.4); the digest is bound
  // atomically with them ("pins+prompt regenerated atomically").
  // Resume inheriting frozen pins but supplying a DIFFERENT
  // promptDigest would bind new prompt bytes under old pins —
  // the exact incoherence the atomic-regeneration rule forbids.
  // Resume must refuse a digest differing from the frozen tuple.
  const { session, runner } = await runnerFixture(() => ({ pass: true }));
  try {
    const h = await runner.run({
      episodeId: "ep-pins", taskId: "t1", session, normPins: [PINWIRE], promptDigest: DIGEST,
    });
    await runner.stop(h);
    const before = (await runner.records()).filter((r) => r.kind === "attempt").length;
    await assert.rejects(
      runner.resume({ episodeId: "ep-pins", taskId: "t1", session, promptDigest: sha("different prompt bytes") }, h.attemptId),
      /promptDigest|frozen/,
      "resume with a drifted promptDigest must refuse (atomic pins+prompt)",
    );
    const after = (await runner.records()).filter((r) => r.kind === "attempt").length;
    assert.equal(after, before, "refused resume appends nothing");
  } finally { runner.close(true); }
});

test("fresh-audit F4 (cycle 2): empty pin set binds nothing and intake refuses cited norms norm-unpinned", async () => {
  // Vacuity probe: normPins: [] is PRESENT (not undefined), so the
  // gate is consulted and every() over [] passes vacuously. The
  // dispatch binds an empty set. Composition must still fail
  // closed: intake sources pins from the dispatch record
  // (latestAttemptPins) and resolveAgainstPins([]) refuses
  // norm-unpinned for any cited norm — never falls back to head
  // state (§14.11.4: identity is the dispatch snapshot).
  const { session, runner } = await runnerFixture(() => ({ pass: true }));
  try {
    const h = await runner.run({ episodeId: "ep-pins", taskId: "t1", session, normPins: [] });
    const recs = (await runner.records()).filter((r) => r.kind === "attempt");
    assert.deepEqual(recs[0]!.normPins, [], "empty set binds as empty (present, not absent)");
    await runner.stop(h);
    const attemptRecs = recs.map((r) => r as unknown as { kind: string; taskId?: unknown; episodeId?: unknown; normPins?: unknown });
    const sourced = latestAttemptPins(attemptRecs as never, "t1", "ep-pins");
    assert.deepEqual(sourced, [], "intake sources the frozen empty set (not null)");
    assert.deepEqual(
      resolveAgainstPins({ doc: "docs/11", anchor: "§14.11" }, sourced as never),
      { pass: false, code: "norm-unpinned" },
      "cited norm against an empty frozen set refuses norm-unpinned — no head-state fallback",
    );
    // Pure-code findings (no cited norm) still pass unstamped.
    assert.deepEqual(
      resolveAgainstPins(null, sourced as never),
      { pass: true, stamped: null },
    );
  } finally { runner.close(true); }
});

test("g2-audit C2: in-flight pin survives supersession at intake (v5 one-policy), stale at dispatch", () => {
  const supSeq = [
    created("N-1"), transition("N-1"),
    created("N-2", { supersedes: "N-1" }), transition("N-2"),
    transition("N-1", { from: "ratified", to: "superseded", expectedRevision: 2, dispositionBy: "orchestrator", authority: null, sha256: null, anchorTextRef: null, supersedes: "N-2" }),
  ];
  const folded = foldNorms(supSeq);
  assert.equal(folded.ok, true);
  if (!folded.ok) return;
  // Freshness (dispatch): the frozen N-1 pin is stale-norm now.
  assert.equal(assertPinFreshness([PINWIRE], folded.norms).pass, false);
  // Intake (in-flight): the frozen pin joins with its SNAPSHOT state
  // (ratified) intact and resolves/stamps — head supersession does
  // not retro-refuse the in-flight auditor's finding (§14.11.4 v5).
  const joined = joinPinsWithFold([PINWIRE], folded.norms);
  assert.equal(joined[0]!.pinnedState, "ratified");
  assert.deepEqual(
    resolveAgainstPins({ doc: "docs/11", anchor: "§14.11" }, joined),
    { pass: true, stamped: { normId: "N-1", sha256: DIGEST } },
  );
});

test("g2-audit C2: malformed gate verdicts refuse prompt-drift typed, never raw TypeError", async () => {
  const { session, runner } = await runnerFixture((() => null) as never);
  try {
    await assert.rejects(
      runner.run({ episodeId: "ep-pins", taskId: "t1", session, normPins: [PINWIRE] }),
      (e: unknown) => e instanceof Error && (e as { code?: string }).code === "prompt-drift" && /malformed verdict/.test(e.message),
    );
  } finally { runner.close(true); }
});

test("g2-audit C3: e2e pin lifecycle — dispatch, supersede, in-flight admit, stale refuse, regenerate", async () => {
  const { S5Log } = await import("../src/findings/s5log.js");
  const { publishNormSnapshot, verifyNormSnapshot } = await import("../src/findings/norms.js");
  const root = mkdtempSync(path.join(os.tmpdir(), "tre-g2c3-"));
  try {
    const graph: EpisodeGraph = {
      schema: GRAPH_SCHEMA_ID, episodeId: "ep-c3", goal: "g",
      tasks: [{ id: "t1", persona: "i", promptRef: "p", dependsOn: [] }],
    };
    await createEpisodeLayout(root, "ep-c3", graph);
    const dir = episodeDir(root, "ep-c3");
    const session = path.join(dir, "sessions", "t1.jsonl");
    writeFileSync(session, "");
    let seq = 0;
    const nid = () => "01" + String(++seq).padStart(24, "0");
    const slog = new S5Log({ path: path.join(dir, "ep.jsonl") });
    const D2 = sha("text v2");
    slog.appendUnit(() => [
      { ...created("N-1"), id: nid() },
      { ...transition("N-1"), id: nid() },
    ]);
    publishNormSnapshot(dir, "text v1");
    const foldOf = () => foldNorms(slog.replay().records.filter((r) => (r as unknown as { kind: string }).kind.startsWith("norm-")));
    const runner = await AttemptRunner.open({
      root, episodeId: "ep-c3",
      spawner: { kind: "test-sleep", spawn: () => ({ command: "/bin/sleep", args: ["30"] }) },
      pinFreshnessGate: (task) => {
        const f = foldOf();
        if (!f.ok) return { pass: false, code: "prompt-drift" };
        const v = assertPinFreshness(task.normPins ?? [], f.norms);
        return v.pass ? { pass: true } : { pass: false, code: v.code };
      },
    });
    try {
      const PIN1 = { normId: "N-1", revision: 2, sha256: DIGEST, doc: "docs/11", anchor: "§14.11", pinnedState: "ratified" as const };
      const h = await runner.run({ episodeId: "ep-c3", taskId: "t1", session, normPins: [PIN1], promptDigest: DIGEST });
      await runner.stop(h);
      slog.appendUnit(() => [
        { ...created("N-2", { supersedes: "N-1" }), id: nid() },
        { ...transition("N-2", { sha256: D2, anchorTextRef: `norms/sha256/${D2}.txt` }), id: nid() },
        { ...transition("N-1", { from: "ratified", to: "superseded", expectedRevision: 2, dispositionBy: "orchestrator", authority: null, sha256: null, anchorTextRef: null, supersedes: "N-2" }), id: nid() },
      ]);
      publishNormSnapshot(dir, "text v2");
      // In-flight admission via provider pins from attempt records.
      const wirePins = latestAttemptPins(await runner.records(), "t1", "ep-c3");
      assert.deepEqual(wirePins, [PIN1]);
      const folded2 = foldOf();
      assert.equal(folded2.ok, true);
      if (!folded2.ok) return;
      const joined = joinPinsWithFold(wirePins!, folded2.norms);
      const adm = admitAuditorFinding(dir, {
        episodeId: "ep-1", taskId: "t1", receiptId: "r1", now: 1000,
        candidate: {
          schema: ENVELOPE_SCHEMA, ts: 1000, episodeId: "ep-1", taskId: "t1", kind: "audit-finding", cycle: 1,
          origin: "auditor", producer: { endpoint: "e", model: "m", sessionId: "s" }, ownerActRef: null,
          originRef: { origin: "intake", receiptId: "r1" }, correctionOf: null, route: "code-fix", surface: "code",
          severity: "major", verdictBasis: "repro", claim: "defect", scopeRefs: ["src/a.ts"],
          repro: { kind: "probe", command: "npm t", preFixObserved: "bad", postFixExpected: "good" },
          evidenceRefs: ["ev1"], cureActRef: null, affectedNorm: { doc: "docs/11", anchor: "§14.11", sha256: null },
        } as never,
      }, {
        takenIds: new Set<string>(), artifactBytes: Buffer.from("prose"),
        normGate: makePinGate(() => joined), journalPath: path.join(dir, "j.jsonl"),
      });
      assert.equal(adm.status, "admitted");
      if (adm.status === "admitted") assert.equal(adm.finding.affectedNorm?.sha256, DIGEST, "in-flight stamp survives supersession");
      // Stale dispatch refuses; regenerated runs.
      await assert.rejects(
        runner.run({ episodeId: "ep-c3", taskId: "t1", session, normPins: [PIN1] }),
        (e: unknown) => e instanceof Error && (e as { code?: string }).code === "prompt-drift",
      );
      const PIN2 = { normId: "N-2", revision: 2, sha256: D2, doc: "docs/11", anchor: "§14.11", pinnedState: "ratified" as const };
      const h2 = await runner.run({ episodeId: "ep-c3", taskId: "t1", session, normPins: [PIN2] });
      await runner.stop(h2);
      const f3 = foldOf();
      assert.equal(f3.ok, true);
      if (f3.ok) assert.deepEqual(verifyNormSnapshot(dir, f3.norms.get("N-2")!), { ok: true });
    } finally { runner.close(true); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("g2-inc3: gate refusal journal carries full payload; derived filing re-derives deterministically", async () => {
  const { deriveGateRefusalFiling, gateRefusalJournalFails } = await import("../src/findings/intake.js");
  const dir = mkdtempSync(path.join(os.tmpdir(), "tre-g2inc3-"));
  try {
    const candidate = {
      schema: ENVELOPE_SCHEMA, ts: 1000, episodeId: "ep-1", taskId: "t1", kind: "audit-finding", cycle: 1,
      origin: "auditor", producer: { endpoint: "e", model: "m", sessionId: "s" }, ownerActRef: null,
      originRef: { origin: "intake", receiptId: "r1" }, correctionOf: null, route: "code-fix", surface: "code",
      severity: "major", verdictBasis: "repro",
      repro: { kind: "probe", command: "npm t", preFixObserved: "bad", postFixExpected: "good" },
      claim: "defect", scopeRefs: ["src/a.ts"], evidenceRefs: ["ev1"], cureActRef: null,
      affectedNorm: { doc: "docs/11", anchor: "§14.11", sha256: null },
    } as never;
    const res = admitAuditorFinding(dir, {
      episodeId: "ep-1", taskId: "t1", receiptId: "r1", candidate, now: 1000,
    } as never, {
      takenIds: new Set<string>(), artifactBytes: Buffer.from("prose"),
      normGate: makePinGate(() => null), journalPath: path.join(dir, "j.jsonl"),
    });
    assert.equal(res.status, "refused-gate");
    if (res.status !== "refused-gate") return;
    const j = res.journal;
    assert.equal(j.refusalCode, "norm-unpinned");
    assert.equal(j.sourcePayload.claim, "defect");
    assert.equal(j.sourcePayload.verdictBasis, "repro");
    assert.equal(j.sourcePayload.origin, "auditor");
    assert.deepEqual(j.sourcePayload.repro, { kind: "probe", command: "npm t", preFixObserved: "bad", postFixExpected: "good" });
    assert.deepEqual(gateRefusalJournalFails(j), []);
    const derived1 = deriveGateRefusalFiling(j, 7);
    const derived2 = deriveGateRefusalFiling(j, 7);
    assert.equal(derived1.status, "derived");
    assert.deepEqual(derived1, derived2, "re-derivation is deterministic (restart-safe)");
    if (derived1.status !== "derived") return;
    assert.equal(derived1.filing.id, j.derivedFindingId);
    assert.equal(derived1.filing.route, "human-review");
    assert.equal(derived1.filing.findingRef, j.sourcePayload.findingRef, "carries the original findingRef (§14.11.4)");
    assert.equal(derived1.filing.originRef?.origin, "supervisor-derived");
    if (derived1.filing.originRef?.origin === "supervisor-derived") {
      assert.equal(derived1.filing.originRef.fromRefusalId, j.id);
    }
    assert.equal(derived1.filing.verdictBasis, "repro", "basis preserved verbatim, never defaulted");
    // Corrupt payload refuses derivation fail-closed.
    const corrupt = { ...j, sourcePayload: { ...j.sourcePayload, claim: 42 as never } };
    const bad = deriveGateRefusalFiling(corrupt as never, 7);
    assert.equal(bad.status, "needs-owner");
    // Journal file on disk carries the payload too (durable bytes).
    const onDisk = readFileSync(path.join(dir, "j.jsonl"), "utf8");
    assert.match(onDisk, /derivedFindingId/);
    assert.match(onDisk, /sourcePayload/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("g2-audit D1: payload tamper breaks the self-binding and refuses derivation", async () => {
  const { deriveGateRefusalFiling, gateRefusalJournalFails } = await import("../src/findings/intake.js");
  const dir = mkdtempSync(path.join(os.tmpdir(), "tre-g2d1-"));
  try {
    const candidate = {
      schema: ENVELOPE_SCHEMA, ts: 1000, episodeId: "ep-1", taskId: "t1", kind: "audit-finding", cycle: 2,
      origin: "auditor", producer: { endpoint: "e", model: "m", sessionId: "s" }, ownerActRef: null,
      originRef: { origin: "intake", receiptId: "r1" }, correctionOf: null, route: "code-fix", surface: "code",
      severity: "major", verdictBasis: "repro",
      repro: { kind: "probe", command: "npm t", preFixObserved: "bad", postFixExpected: "good" },
      claim: "defect claim", scopeRefs: ["src/a.ts"], evidenceRefs: ["ev1"], cureActRef: null,
      affectedNorm: { doc: "docs/11", anchor: "§14.11", sha256: null },
    } as never;
    const res = admitAuditorFinding(dir, {
      episodeId: "ep-1", taskId: "t1", receiptId: "r1", candidate, now: 1000,
    } as never, {
      takenIds: new Set<string>(), artifactBytes: Buffer.from("prose"),
      normGate: makePinGate(() => null), journalPath: path.join(dir, "j.jsonl"),
    });
    assert.equal(res.status, "refused-gate");
    if (res.status !== "refused-gate") return;
    const j = res.journal;
    assert.deepEqual(gateRefusalJournalFails(j), []);
    const tampered = { ...j, sourcePayload: { ...j.sourcePayload, claim: "FORGED" } };
    assert.ok(gateRefusalJournalFails(tampered).includes("sourcePayloadSha256-binding"));
    assert.equal(deriveGateRefusalFiling(tampered, 7).status, "needs-owner");
    // Cycle is caller-stamped, validated:
    assert.equal(deriveGateRefusalFiling(j, 7).status, "derived");
    if (deriveGateRefusalFiling(j, 7).status === "derived") {
      const d = deriveGateRefusalFiling(j, 7);
      if (d.status === "derived") assert.equal(d.filing.cycle, 7);
    }
    assert.equal(deriveGateRefusalFiling(j, -1).status, "needs-owner");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("g2-audit D2: torn journal tail quarantines suffix; next refusal appends and derives", async () => {
  const { deriveGateRefusalFiling } = await import("../src/findings/intake.js");
  const dir = mkdtempSync(path.join(os.tmpdir(), "tre-g2d2-"));
  try {
    const candidate = {
      schema: ENVELOPE_SCHEMA, ts: 1000, episodeId: "ep-1", taskId: "t1", kind: "audit-finding", cycle: 2,
      origin: "auditor", producer: { endpoint: "e", model: "m", sessionId: "s" }, ownerActRef: null,
      originRef: { origin: "intake", receiptId: "r1" }, correctionOf: null, route: "code-fix", surface: "code",
      severity: "major", verdictBasis: "repro",
      repro: { kind: "probe", command: "npm t", preFixObserved: "bad", postFixExpected: "good" },
      claim: "defect claim", scopeRefs: ["src/a.ts"], evidenceRefs: ["ev1"], cureActRef: null,
      affectedNorm: { doc: "docs/11", anchor: "§14.11", sha256: null },
    } as never;
    const refuse = () => admitAuditorFinding(dir, {
      episodeId: "ep-1", taskId: "t1", receiptId: "r1", candidate, now: 1000,
    } as never, {
      takenIds: new Set<string>(), artifactBytes: Buffer.from("prose"),
      normGate: makePinGate(() => null), journalPath: path.join(dir, "j.jsonl"),
    });
    assert.equal(refuse().status, "refused-gate");
    assert.equal(refuse().status, "refused-gate");
    const jp = path.join(dir, "j.jsonl");
    const lines = readFileSync(jp, "utf8").split("\n").filter(Boolean);
    assert.equal(lines.length, 2);
    // Crash mid-append of a third entry: torn suffix after line 1.
    writeFileSync(jp, lines[0] + "\n" + lines[1]!.slice(0, 80));
    const third = refuse();
    assert.equal(third.status, "refused-gate");
    const kinds = readFileSync(jp, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).kind);
    assert.deepEqual(kinds, ["norm-gate-refusal", "norm-gate-refusal"]);
    assert.ok(readdirSync(dir).some((f) => f.includes(".torn.")), "torn suffix quarantined");
    if (third.status === "refused-gate") {
      assert.equal(deriveGateRefusalFiling(third.journal, 3).status, "derived");
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("g2-audit D3: cross-path refusal payloads differ only by observed origin; both derive", async () => {
  const { deriveGateRefusalFiling } = await import("../src/findings/intake.js");
  const dir = mkdtempSync(path.join(os.tmpdir(), "tre-g2d3-"));
  try {
    const header = {
      route: "code-fix", surface: "code", severity: "major", verdictBasis: "evidence-only",
      repro: { kind: "probe", command: "npm t", preFixObserved: "bad", postFixExpected: "good" },
      claim: "defect claim", evidenceRefs: ["ev1"], scopeRefs: ["src/a.ts"], cureActRef: null,
      correctionOf: null, affectedNorm: { doc: "docs/11", anchor: "§14.11", sha256: null },
    };
    const bytes = Buffer.from(`${DRAFT_MAGIC}\n${JSON.stringify(header)}\nprose`, "utf8");
    const digest = spoolDraft(dir, bytes);
    const act = {
      schema: ENVELOPE_SCHEMA, id: "01ACT0000000000000000000AA", ts: 1, episodeId: "ep-1",
      kind: "owner-act", op: "audit-filing",
      payload: { findingDraftRef: "drafts/live.md", draftSha256: digest, claim: "defect claim", cycle: 2, taskId: "t1", cureActRef: null },
      payloadDigest: sha("x"), channel: "tty:dev", sessionRef: null, effectRecordIds: [],
    } as unknown as OwnerAct<"audit-filing">;
    const own = adjudicateFiling({
      episodeDir: dir, episodeId: "ep-1", prefix: [], prefixLines: [],
      act, producer: { endpoint: "ep", model: "m", sessionId: "s" },
      existingIds: new Set<string>(), now: 1000,
      normGate: makePinGate(() => null), gateJournalPath: path.join(dir, "jo.jsonl"),
    });
    assert.equal(own.status, "refused-gate");
    if (own.status !== "refused-gate") return;
    assert.equal(own.journal.sourcePayload.origin, "owner");
    const d = deriveGateRefusalFiling(own.journal, 2);
    assert.equal(d.status, "derived");
    if (d.status === "derived") {
      assert.equal(d.filing.origin, "owner", "observed origin preserved into the derived filing");
      assert.equal(d.filing.route, "human-review");
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

/* ---- increment 4: atomic groups + group-plan (§14.11.2) ---- */

test("g2-groups: framing predicate — complete run, incomplete tail, malformed mid-log", async () => {
  const { classifyGroups } = await import("../src/findings/s5log.js");
  const g = (i: number, n = 2, id = "grp-1") => JSON.stringify({ kind: "x", id: "r" + i, group: { groupId: id, memberIndex: i, memberCount: n } });
  const plain = JSON.stringify({ kind: "x", id: "plain" });
  // complete middle run
  let c = classifyGroups([plain, g(0), g(1), plain]);
  assert.deepEqual(c.runs.map((r) => r.groupId), ["grp-1"]);
  assert.equal(c.tail, null); assert.equal(c.malformed, null);
  // incomplete tail: member 0 alone
  c = classifyGroups([plain, g(0)]);
  assert.equal(c.tail?.status, "incomplete-tail");
  // incomplete MID-log refused malformed
  c = classifyGroups([g(0), plain]);
  assert.equal(c.malformed?.status, "malformed");
  // count disagreement
  c = classifyGroups([g(0, 2), g(1, 3)]);
  assert.equal(c.malformed?.status, "malformed");
  // index gap
  c = classifyGroups([g(0), g(2, 3)]);
  assert.equal(c.malformed?.status, "malformed");
  // memberCount 1 = malformed framing (use no group)
  c = classifyGroups([g(0, 1)]);
  assert.equal(c.malformed?.status, "malformed");
  // memberCount 65 refused
  c = classifyGroups([JSON.stringify({ kind: "x", id: "r0", group: { groupId: "g", memberIndex: 0, memberCount: 65 } })]);
  assert.equal(c.malformed?.status, "malformed");
  // run starting at index 1 refused
  c = classifyGroups([g(1)]);
  assert.equal(c.malformed?.status, "malformed");
  // malformed group field shape
  c = classifyGroups([JSON.stringify({ kind: "x", id: "r0", group: { groupId: 42 } })]);
  assert.equal(c.malformed?.status, "malformed");
  // two distinct groups back to back
  c = classifyGroups([g(0, 2, "a"), g(1, 2, "a"), g(0, 2, "b"), g(1, 2, "b")]);
  assert.equal(c.runs.length, 2);
  assert.equal(c.malformed, null);
});

test("g2-groups: S5 replay withholds incomplete tail group; writer fences it before append", async () => {
  const { S5Log } = await import("../src/findings/s5log.js");
  const dir = mkdtempSync(path.join(os.tmpdir(), "tre-g2grp-"));
  try {
    const logPath = path.join(dir, "ep.jsonl");
    const g = (i: number) => ({ kind: "norm-transition", id: "01" + String(i).padStart(24, "0"), ts: 1, episodeId: "ep-1", group: { groupId: "grp-1", memberIndex: i, memberCount: 2 } });
    // Hand-write: plain record + member0 only (torn group at EOF).
    const plain = JSON.stringify({ kind: "x", id: "plain-1" });
    const m0 = JSON.stringify(g(0));
    writeFileSync(logPath, plain + "\n" + m0 + "\n");
    const log = new S5Log({ path: logPath });
    const r = log.replay();
    assert.deepEqual(r.records.map((x: { id: string }) => x.id), ["plain-1"], "incomplete group withheld from replay");
    // Writer fence: appending truncates the torn group first.
    log.append({ kind: "x", id: "after-1" } as never);
    const after = readFileSync(logPath, "utf8").trim().split("\n").map((l) => JSON.parse(l).id);
    assert.deepEqual(after, ["plain-1", "after-1"], "torn group truncated by fence before append");
    // Complete group replays fully.
    writeFileSync(logPath, plain + "\n" + m0 + "\n" + JSON.stringify(g(1)) + "\n");
    const log2 = new S5Log({ path: logPath });
    assert.equal(log2.replay().records.length, 3);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("g2-groups: mid-log half-group refuses fail-closed; incoming partial group refused pre-mutation", async () => {
  const { S5Log, S5LogGroupFramingError } = await import("../src/findings/s5log.js");
  const dir = mkdtempSync(path.join(os.tmpdir(), "tre-g2grp2-"));
  try {
    const logPath = path.join(dir, "ep.jsonl");
    const g = (i: number) => ({ kind: "x", id: "01" + String(i).padStart(24, "0"), group: { groupId: "grp-1", memberIndex: i, memberCount: 2 } });
    writeFileSync(logPath, JSON.stringify(g(0)) + "\n" + JSON.stringify({ kind: "x", id: "plain-1" }) + "\n");
    const log = new S5Log({ path: logPath });
    assert.throws(() => log.replay(), S5LogGroupFramingError);
    assert.throws(() => log.append({ kind: "x", id: "n1" } as never), S5LogGroupFramingError);
    // Incoming partial group refused before mutation.
    const log2Path = path.join(dir, "ep2.jsonl");
    const log2 = new S5Log({ path: log2Path });
    assert.throws(() => log2.appendUnit(() => [g(0) as never]), S5LogGroupFramingError);
    // The refusal happens pre-mutation: no group bytes were appended
    // (the log file may exist empty from establishment — contents are
    // the assertion, not existence).
    const standing = existsSync(log2Path) ? readFileSync(log2Path, "utf8") : "";
    assert.equal(standing.trim(), "", "nothing appended on framing refusal");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("g2-plan: builder + verify + recovery (done/re-emit/needs-owner) and v15 conformance vector", async () => {
  const { buildSuccessorGroupPlan, verifyGroupPlan, recoverPlannedGroup } = await import("../src/findings/norms.js");
  const { canonicalValue } = await import("../src/partition/canon.js");
  // v15 byte-level conformance vector (docs/11 §14.11.2): member bytes
  // are the canonical line for value text x"y\z<TAB>é + newline.
  const memberLine = "{\"a\":\"x\\\"y\\\\z\\té\"}\n";
  assert.equal(Buffer.from(memberLine, "utf8").length, 20);
  assert.equal(
    createHash("sha256").update(memberLine, "utf8").digest("hex"),
    "b66d049310fb10a3f9de2681aa964a1a1bcc898e59efc92bd845ee24465667e0",
  );
  assert.equal(canonicalValue(memberLine), JSON.stringify(memberLine));
  // Builder: successor pair plan.
  const succT = { ...transition("N-2") } as unknown as Parameters<typeof buildSuccessorGroupPlan>[0]["successorTransition"];
  const predT = {
    ...transition("N-1", { from: "ratified", to: "superseded", expectedRevision: 2, dispositionBy: "orchestrator", authority: null, sha256: null, anchorTextRef: null, supersedes: "N-2" }),
  } as unknown as Parameters<typeof buildSuccessorGroupPlan>[0]["predecessorTransition"];
  const built = buildSuccessorGroupPlan({
    envelope: { id: mintUlid(), ts: 500, episodeId: "ep-1" },
    plannedAtTs: 500, ownerActRef: "01ACT0000000000000000000AA", groupId: "grp-1",
    successorTransition: succT, predecessorTransition: predT,
  });
  assert.equal(built.ok, true);
  if (!built.ok) return;
  assert.deepEqual(verifyGroupPlan(built.plan), { ok: true });
  assert.equal(built.plan.memberLines.length, 2);
  // Recovery: absent -> re-emit; present identical -> done; divergent -> needs-owner.
  assert.equal(recoverPlannedGroup(built.plan, []).status, "re-emit");
  const stripped = built.memberLines.map((l) => l.slice(0, -1));
  assert.equal(recoverPlannedGroup(built.plan, stripped).status, "done");
  const divergent = [...stripped];
  divergent[1] = divergent[1]!.replace("ratified", "rejected");
  assert.equal(recoverPlannedGroup(built.plan, divergent).status, "needs-owner");
  // Tampered digest -> verify mismatch (digest mode).
  const tampered = { ...built.plan, memberLineSha256: [...built.plan.memberLineSha256] };
  tampered.memberLineSha256[0] = sha("evil");
  const tv = verifyGroupPlan(tampered);
  assert.equal(tv.ok, false);
  if (!tv.ok) { assert.equal(tv.code, "group-plan-mismatch"); assert.equal(tv.reportedDigest, sha("evil")); }
  assert.equal(recoverPlannedGroup(tampered, []).status, "needs-owner");
});

test("g2-audit E1: grouped transitions fold (framing accepted, semantics intact); builder oversize refuses typed", async () => {
  const { buildSuccessorGroupPlan, verifyGroupPlan } = await import("../src/findings/norms.js");
  const succ = { ...transition("N-2") } as never;
  const pred = {
    ...transition("N-1", { from: "ratified", to: "superseded", expectedRevision: 2, dispositionBy: "orchestrator", authority: null, sha256: null, anchorTextRef: null, supersedes: "N-2" }),
  } as never;
  const built = buildSuccessorGroupPlan({
    envelope: { id: mintUlid(), ts: 500, episodeId: "ep-1" },
    plannedAtTs: 500, ownerActRef: "01ACT0000000000000000000AA", groupId: "grp-1",
    successorTransition: succ, predecessorTransition: pred,
  });
  assert.equal(built.ok, true);
  if (!built.ok) return;
  const members = built.memberLines.map((l) => JSON.parse(l));
  const seq = [created("N-1"), transition("N-1"), created("N-2", { supersedes: "N-1" }), ...members];
  const folded = foldNorms(seq);
  assert.equal(folded.ok, true, JSON.stringify(folded));
  if (folded.ok) {
    assert.equal(folded.norms.get("N-1")!.state, "superseded");
    assert.equal(folded.norms.get("N-2")!.state, "ratified");
  }
  // Oversize member refuses typed, never throws raw CanonError.
  const huge = buildSuccessorGroupPlan({
    envelope: { id: mintUlid(), ts: 500, episodeId: "ep-1" },
    plannedAtTs: 500, ownerActRef: "01ACT0000000000000000000AA", groupId: "grp-1",
    successorTransition: { ...(succ as object), authority: "tty:" + "x".repeat(1_200_000) } as never,
    predecessorTransition: pred,
  });
  assert.equal(huge.ok, false);
  if (!huge.ok) assert.equal(huge.code, "group-plan-oversize");
  // Noncanonical stored spelling with EQUAL digests: third mode.
  const noncanon = built.memberLines[0]!.replace("{\"anchorTextRef\"", "{ \"anchorTextRef\"");
  const plan2 = { ...built.plan, memberLines: [noncanon, built.plan.memberLines[1]!] };
  plan2.memberLineSha256 = [sha(noncanon), built.plan.memberLineSha256[1]!];
  const v = verifyGroupPlan(plan2);
  assert.equal(v.ok, false);
  if (!v.ok) {
    assert.match(v.detail, /noncanonical|round-trip/);
    assert.equal(v.recomputedDigest, v.reportedDigest, "third mode signature: digests equal");
  }
});

test("g2-audit E2: groupId reuse refuses fail-closed at read; re-emit bytes are plan-exact", async () => {
  const { S5Log, S5LogGroupFramingError } = await import("../src/findings/s5log.js");
  const { buildSuccessorGroupPlan, recoverPlannedGroup } = await import("../src/findings/norms.js");
  const dir = mkdtempSync(path.join(os.tmpdir(), "tre-g2e2-"));
  try {
    const logPath = path.join(dir, "ep.jsonl");
    const m = (i: number) => ({ kind: "x", id: "01" + String(i).padStart(24, "0"), group: { groupId: "grp-1", memberIndex: i % 2, memberCount: 2 } });
    const log = new S5Log({ path: logPath });
    log.appendUnit(() => [m(10) as never, m(11) as never]);
    log.appendUnit(() => [m(12) as never, m(13) as never]);
    assert.throws(() => log.replay(), S5LogGroupFramingError, "groupId reuse is malformed framing, fail closed");
    // Re-emit bytes are exactly the planned member lines.
    const succ = { ...transition("N-2") } as never;
    const pred = { ...transition("N-1", { from: "ratified", to: "superseded", expectedRevision: 2, dispositionBy: "orchestrator", authority: null, sha256: null, anchorTextRef: null, supersedes: "N-2" }) } as never;
    const built = buildSuccessorGroupPlan({
      envelope: { id: mintUlid(), ts: 5, episodeId: "ep-1" }, plannedAtTs: 5,
      ownerActRef: "01ACT0000000000000000000AA", groupId: "grp-1",
      successorTransition: succ, predecessorTransition: pred,
    });
    assert.equal(built.ok, true);
    if (!built.ok) return;
    const rec = recoverPlannedGroup(built.plan, []);
    assert.equal(rec.status, "re-emit");
    if (rec.status === "re-emit") assert.equal(rec.bytes.toString("utf8"), built.memberLines.join(""));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("g2-audit E3: recovery requires contiguous present run (interleaved bytes diverge)", async () => {
  const { buildSuccessorGroupPlan, recoverPlannedGroup } = await import("../src/findings/norms.js");
  const succ = { ...transition("N-2") } as never;
  const pred = {
    ...transition("N-1", { from: "ratified", to: "superseded", expectedRevision: 2, dispositionBy: "orchestrator", authority: null, sha256: null, anchorTextRef: null, supersedes: "N-2" }),
  } as never;
  const built = buildSuccessorGroupPlan({
    envelope: { id: mintUlid(), ts: 500, episodeId: "ep-1" }, plannedAtTs: 500,
    ownerActRef: "01ACT0000000000000000000AA", groupId: "grp-1",
    successorTransition: succ, predecessorTransition: pred,
  });
  assert.equal(built.ok, true);
  if (!built.ok) return;
  const stripped = built.memberLines.map((l) => l.slice(0, -1));
  const plain = JSON.stringify({ kind: "x", id: "p1" });
  assert.equal(recoverPlannedGroup(built.plan, [plain, ...stripped]).status, "done");
  assert.equal(recoverPlannedGroup(built.plan, [stripped[0]!, plain, stripped[1]!]).status, "needs-owner");
  assert.equal(recoverPlannedGroup(built.plan, [stripped[1]!, stripped[0]!]).status, "needs-owner");
});

test("g2-audit E5: unterminated final member completing a group classifies complete (V-g2 analog)", async () => {
  const { S5Log } = await import("../src/findings/s5log.js");
  const { buildSuccessorGroupPlan } = await import("../src/findings/norms.js");
  const dir = mkdtempSync(path.join(os.tmpdir(), "tre-g2e5-"));
  try {
    const succ = { ...transition("N-2") } as never;
    const pred = {
      ...transition("N-1", { from: "ratified", to: "superseded", expectedRevision: 2, dispositionBy: "orchestrator", authority: null, sha256: null, anchorTextRef: null, supersedes: "N-2" }),
    } as never;
    const built = buildSuccessorGroupPlan({
      envelope: { id: mintUlid(), ts: 500, episodeId: "ep-1" }, plannedAtTs: 500,
      ownerActRef: "01ACT0000000000000000000AA", groupId: "grp-1",
      successorTransition: succ, predecessorTransition: pred,
    });
    assert.equal(built.ok, true);
    if (!built.ok) return;
    const logPath = path.join(dir, "ep.jsonl");
    const plain = JSON.stringify({ kind: "x", id: "p0" });
    // member0 terminated, member1 unterminated (crash lost only the final newline).
    writeFileSync(logPath, plain + "\n" + built.memberLines[0] + built.memberLines[1]!.slice(0, -1));
    const log = new S5Log({ path: logPath });
    const recs = log.replay().records;
    assert.deepEqual(recs.map((r) => (r as unknown as { kind: string }).kind), ["x", "norm-transition", "norm-transition"],
      "tail-completed group is COMPLETE — both members visible, never withheld");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("g2-audit F1: grouped-tail permutations classify correctly (complete/withheld/refused)", async () => {
  const { S5Log, S5LogGroupFramingError } = await import("../src/findings/s5log.js");
  const { buildSuccessorGroupPlan } = await import("../src/findings/norms.js");
  const succ = { ...transition("N-2") } as never;
  const pred = {
    ...transition("N-1", { from: "ratified", to: "superseded", expectedRevision: 2, dispositionBy: "orchestrator", authority: null, sha256: null, anchorTextRef: null, supersedes: "N-2" }),
  } as never;
  const built = buildSuccessorGroupPlan({
    envelope: { id: mintUlid(), ts: 500, episodeId: "ep-1" }, plannedAtTs: 500,
    ownerActRef: "01ACT0000000000000000000AA", groupId: "grp-1",
    successorTransition: succ, predecessorTransition: pred,
  });
  assert.equal(built.ok, true);
  if (!built.ok) return;
  const plain = JSON.stringify({ kind: "x", id: "p0" });
  const replayOf = (content: string) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "tre-g2f1-"));
    try {
      const logPath = path.join(dir, "ep.jsonl");
      writeFileSync(logPath, content);
      return new S5Log({ path: logPath }).replay().records.map((r) => (r as unknown as { kind: string }).kind);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  };
  // member1 alone (either termination) refuses framing fail-closed.
  const dir = mkdtempSync(path.join(os.tmpdir(), "tre-g2f1b-"));
  try {
    const logPath = path.join(dir, "ep.jsonl");
    writeFileSync(logPath, plain + "\n" + built.memberLines[1]);
    assert.throws(() => new S5Log({ path: logPath }).replay(), S5LogGroupFramingError);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  // member0 alone unterminated: withheld (only plain visible).
  assert.deepEqual(replayOf(plain + "\n" + built.memberLines[0]!.slice(0, -1)), ["x"]);
  // complete group + trailing partial garbage: group visible.
  assert.deepEqual(
    replayOf(built.memberLines.join("") + '{"kind":"x","id":"par'),
    ["norm-transition", "norm-transition"],
  );
});

test("g2-audit F2: screens and verify are total over hostile carriers; group shape is exact", async () => {
  const { screenNormTransition, verifyGroupPlan } = await import("../src/findings/norms.js");
  const base = transition("N-1") as Record<string, unknown>;
  // Throwing group getter: screen refuses (never throws, never absent).
  const evil = { ...base };
  Object.defineProperty(evil, "group", { enumerable: true, get() { throw new Error("boom"); } });
  assert.deepEqual(screenNormTransition(evil), { ok: false, fails: ["group"] });
  // Hostile group shapes refuse.
  for (const g of [
    "grp-1", null, [], { memberIndex: 0, memberCount: 2 },
    { groupId: "", memberIndex: 0, memberCount: 2 },
    { groupId: "g\nx", memberIndex: 0, memberCount: 2 },
    { groupId: "g", memberIndex: 0.5, memberCount: 2 },
    { groupId: "g", memberIndex: 0, memberCount: 2, evil: true },
  ]) {
    assert.equal(screenNormTransition({ ...base, group: g }).ok, false, JSON.stringify(g));
  }
  assert.equal(screenNormTransition({ ...base, group: { groupId: "g1", memberIndex: 0, memberCount: 2 } }).ok, true);
  // verifyGroupPlan total over hostile plan carriers.
  const evilPlan = { ...transition("N-1") } as Record<string, unknown>;
  Object.defineProperty(evilPlan, "memberLines", { enumerable: true, get() { throw new Error("boom"); } });
  const v = verifyGroupPlan(evilPlan as never);
  assert.equal(v.ok, false);
});

test("g2-audit G1: grouped plan record refused at append; corrupt line inside group refuses framing", async () => {
  const { S5Log, S5LogGroupFramingError } = await import("../src/findings/s5log.js");
  const { buildSuccessorGroupPlan } = await import("../src/findings/norms.js");
  const succ = { ...transition("N-2") } as never;
  const pred = {
    ...transition("N-1", { from: "ratified", to: "superseded", expectedRevision: 2, dispositionBy: "orchestrator", authority: null, sha256: null, anchorTextRef: null, supersedes: "N-2" }),
  } as never;
  const built = buildSuccessorGroupPlan({
    envelope: { id: mintUlid(), ts: 500, episodeId: "ep-1" }, plannedAtTs: 500,
    ownerActRef: "01ACT0000000000000000000AA", groupId: "grp-1",
    successorTransition: succ, predecessorTransition: pred,
  });
  assert.equal(built.ok, true);
  if (!built.ok) return;
  const dir = mkdtempSync(path.join(os.tmpdir(), "tre-g2g1-"));
  try {
    const log = new S5Log({ path: path.join(dir, "ep.jsonl") });
    const groupedPlan = { ...built.plan, group: { groupId: "grp-1", memberIndex: 0, memberCount: 2 } };
    const members = built.memberLines.map((l) => JSON.parse(l));
    assert.throws(
      () => log.appendUnit(() => [groupedPlan as never, ...members] as never),
      S5LogGroupFramingError,
      "a plan inside its own group breaks contiguity — refused at write",
    );
    // Corrupt line inside a standing group refuses at read.
    const p2 = path.join(dir, "ep2.jsonl");
    writeFileSync(p2, built.memberLines[0] + "NOT JSON\n" + built.memberLines[1]!);
    assert.throws(() => new S5Log({ path: p2 }).replay(), S5LogGroupFramingError);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("g2-inc5: norm-ratification blocker — candidate predicate, typed round-trip, CAS matrix, apply", async () => {
  const {
    normRatificationCandidate, buildNormRatificationRequest,
    encodeNormRatificationRequest, parseNormRatificationRequest,
    parseNormRatificationAnswer, applyNormRatificationAnswer,
  } = await import("../src/findings/norms.js");
  const folded = foldNorms([created("N-1")]);
  assert.equal(folded.ok, true);
  if (!folded.ok) return;
  const norms = folded.norms;
  // Predicate: human-review + drafted locant queues; code-fix does not.
  assert.equal(normRatificationCandidate({ route: "human-review", affectedNorm: { doc: "docs/11", anchor: "§14.11" } }, norms)?.normId, "N-1");
  assert.equal(normRatificationCandidate({ route: "code-fix", affectedNorm: { doc: "docs/11", anchor: "§14.11" } }, norms), null);
  assert.equal(normRatificationCandidate({ route: "human-review", affectedNorm: null }, norms), null);
  const req = buildNormRatificationRequest({ blockerId: "esc-0123456789abcdef", norm: norms.get("N-1")! });
  assert.deepEqual(req.options, ["ratify", "reject", "revise"]);
  const line = encodeNormRatificationRequest(req);
  assert.ok(line.length <= 240, "evidence line fits the channel clip bound");
  assert.deepEqual(parseNormRatificationRequest([line]), req);
  assert.equal(parseNormRatificationRequest(["unrelated evidence"]), null);
  // CAS matrix.
  const good = JSON.stringify({ blockerId: req.blockerId, choice: "ratify", normId: "N-1", expectedRevision: 1 });
  assert.equal(parseNormRatificationAnswer(good, req).status, "ok");
  const stale = parseNormRatificationAnswer(JSON.stringify({ blockerId: req.blockerId, choice: "ratify", normId: "N-1", expectedRevision: 2 }), req);
  assert.equal(stale.status, "voided");
  if (stale.status === "voided") assert.equal(stale.reason, "stale-revision");
  const wrongNorm = parseNormRatificationAnswer(JSON.stringify({ blockerId: req.blockerId, choice: "ratify", normId: "N-9", expectedRevision: 1 }), req);
  assert.equal(wrongNorm.status, "voided");
  const prose = parseNormRatificationAnswer("ratify it please", req);
  assert.equal(prose.status, "unparseable");
  const extraKey = parseNormRatificationAnswer(JSON.stringify({ blockerId: req.blockerId, choice: "ratify", normId: "N-1", expectedRevision: 1, note: "hi" }), req);
  assert.equal(extraKey.status, "unparseable");
  // Apply: ratify -> transition draft; revise -> reissue.
  const okParse = parseNormRatificationAnswer(good, req);
  const applied = applyNormRatificationAnswer(okParse, norms.get("N-1")!);
  assert.equal(applied.status, "transition");
  if (applied.status === "transition") assert.equal(applied.draft.to, "ratified");
  const reviseParse = parseNormRatificationAnswer(JSON.stringify({ blockerId: req.blockerId, choice: "revise", normId: "N-1", expectedRevision: 1 }), req);
  const reissued = applyNormRatificationAnswer(reviseParse, norms.get("N-1")!);
  assert.equal(reissued.status, "reissue");
  // Ratified norm never queues.
  const folded2 = foldNorms([created("N-1"), transition("N-1")]);
  assert.equal(folded2.ok, true);
  if (folded2.ok) {
    assert.equal(normRatificationCandidate({ route: "human-review", affectedNorm: { doc: "docs/11", anchor: "§14.11" } }, folded2.norms), null);
  }
});

test("g2-inc5: channel raises norm-ratification blocker end-to-end (raise -> pending -> resolve)", async () => {
  const { makeEscalationChannel } = await import("../src/escalation/channel.js");
  const lines: object[] = [];
  const channel = makeEscalationChannel({
    append: async (rec: object) => { lines.push(rec); },
    read: async () => lines,
    now: () => 1700000000000,
  });
  const raised = await channel.raise({
    episodeId: "ep-1", taskId: "t1", blocker: "norm-ratification",
    decisionNeeded: "ratify, reject, or revise the norm",
    evidence: ['norm-ratification-request:{"blockerId":"esc-x","normId":"N-1","expectedRevision":1,"options":["ratify","reject","revise"]}'],
  });
  assert.ok(raised !== null && raised.record.blocker === "norm-ratification");
  assert.equal(raised.record.decisionNeeded, "ratify, reject, or revise the norm");
  const pending = await channel.pending();
  assert.equal(pending.length, 1);
  const resolved = await channel.resolve(raised.record.escalationId, { decision: "approve", by: "owner-cli" });
  assert.ok(resolved !== null);
  assert.equal((await channel.pending()).length, 0);
});

test("g2-audit H1: duplicate-key answers refused; permuted keys parse; apply-time CAS re-check voids", async () => {
  const { parseNormRatificationAnswer, applyNormRatificationAnswer } = await import("../src/findings/norms.js");
  const req = { blockerId: "esc-0123456789abcdef", normId: "N-1", expectedRevision: 1, options: ["ratify", "reject", "revise"] as const };
  const dup = `{"blockerId":"esc-x","blockerId":"${req.blockerId}","choice":"ratify","normId":"N-1","expectedRevision":1}`;
  assert.equal(parseNormRatificationAnswer(dup, req).status, "unparseable");
  const permuted = `{"normId":"N-1","expectedRevision":1,"choice":"reject","blockerId":"${req.blockerId}"}`;
  assert.equal(parseNormRatificationAnswer(permuted, req).status, "ok");
  const folded = foldNorms([created("N-1")]);
  assert.equal(folded.ok, true);
  if (!folded.ok) return;
  const ok = parseNormRatificationAnswer(
    JSON.stringify({ blockerId: req.blockerId, choice: "ratify", normId: "N-1", expectedRevision: 1 }), req);
  const moved = { ...folded.norms.get("N-1")!, revision: 2 };
  assert.equal(applyNormRatificationAnswer(ok, moved).status, "voided");
});

test("g2-audit H2: evidence bound — 236-char request stores unclipped; longer refuses at encode", async () => {
  const { encodeNormRatificationRequest, parseNormRatificationRequest } = await import("../src/findings/norms.js");
  const req = (n: number) => ({
    blockerId: "esc-0123456789abcdef", normId: "N-" + "x".repeat(n),
    expectedRevision: 1, options: ["ratify", "reject", "revise"] as const,
  });
  const line = encodeNormRatificationRequest(req(100));
  assert.equal(line.length, 236);
  assert.equal(parseNormRatificationRequest([line])?.normId, "N-" + "x".repeat(100));
  assert.throws(() => encodeNormRatificationRequest(req(120)), /evidence bound/);
});

test("g2-audit H3: candidate predicate is total over hostile finding carriers", async () => {
  const { normRatificationCandidate } = await import("../src/findings/norms.js");
  const folded = foldNorms([created("N-1")]);
  assert.equal(folded.ok, true);
  if (!folded.ok) return;
  const evilDoc = { route: "human-review", affectedNorm: { get doc() { throw new Error("boom"); }, anchor: "§14.11" } };
  assert.equal(normRatificationCandidate(evilDoc as never, folded.norms), null);
  const evilRoute = { affectedNorm: { doc: "docs/11", anchor: "§14.11" } } as Record<string, unknown>;
  Object.defineProperty(evilRoute, "route", { enumerable: true, get() { throw new Error("boom"); } });
  assert.equal(normRatificationCandidate(evilRoute as never, folded.norms), null);
});

test("g2-audit H4: blocker lifecycle — raise mints the id answers CAS against (two-step binding)", async () => {
  const { makeEscalationChannel } = await import("../src/escalation/channel.js");
  const {
    normRatificationCandidate, buildNormRatificationRequest,
    encodeNormRatificationRequest, parseNormRatificationAnswer, applyNormRatificationAnswer,
  } = await import("../src/findings/norms.js");
  const folded = foldNorms([created("N-1")]);
  assert.equal(folded.ok, true);
  if (!folded.ok) return;
  const cand = normRatificationCandidate(
    { route: "human-review", affectedNorm: { doc: "docs/11", anchor: "§14.11" } }, folded.norms);
  assert.ok(cand !== null);
  const lines: object[] = [];
  const ch = makeEscalationChannel({
    append: async (r: object) => { lines.push(r); },
    read: async () => lines,
    now: () => 1700000000000,
  });
  // Step 1: raise with a placeholder-id request (channel mints the real id).
  const draft = buildNormRatificationRequest({ blockerId: "esc-pending", norm: cand });
  const raised = await ch.raise({
    episodeId: "ep-1", taskId: "t1", blocker: "norm-ratification",
    evidence: [encodeNormRatificationRequest(draft)],
  });
  assert.ok(raised !== null);
  const escId = raised.record.escalationId;
  // Step 2: the open request answers CAS against is the REAL id.
  const realReq = { ...draft, blockerId: escId };
  const wrongId = parseNormRatificationAnswer(
    JSON.stringify({ blockerId: "esc-pending", choice: "ratify", normId: "N-1", expectedRevision: 1 }), realReq);
  assert.equal(wrongId.status, "voided", "placeholder id never CAS-passes");
  const right = parseNormRatificationAnswer(
    JSON.stringify({ blockerId: escId, choice: "ratify", normId: "N-1", expectedRevision: 1 }), realReq);
  assert.equal(right.status, "ok");
  const applied = applyNormRatificationAnswer(right, folded.norms.get("N-1")!);
  assert.equal(applied.status, "transition");
});

test("g2-audit H5: apply voids on terminal norms (rejected/superseded)", async () => {
  const { parseNormRatificationAnswer, applyNormRatificationAnswer } = await import("../src/findings/norms.js");
  const req = { blockerId: "esc-0123456789abcdef", normId: "N-1", expectedRevision: 1, options: ["ratify", "reject", "revise"] as const };
  const folded = foldNorms([created("N-1")]);
  assert.equal(folded.ok, true);
  if (!folded.ok) return;
  const cur = folded.norms.get("N-1")!;
  const parsed = parseNormRatificationAnswer(
    JSON.stringify({ blockerId: req.blockerId, choice: "reject", normId: "N-1", expectedRevision: 1 }), req);
  assert.equal(parsed.status, "ok");
  assert.equal(applyNormRatificationAnswer(parsed, { ...cur, state: "rejected" }).status, "voided");
  assert.equal(applyNormRatificationAnswer(parsed, { ...cur, state: "superseded" }).status, "voided");
  assert.equal(applyNormRatificationAnswer(parsed, cur).status, "transition");
});

test("g2-wiring: publication door ordering, prompt header regeneration, fault mint, append-if-absent", async () => {
  const {
    publishNormTransition, publishSuccessorGroup, regeneratePromptHeader, promptDigestOf,
  } = await import("../src/findings/norms.js");
  const { appendDerivedGateFiling, mintGroupPlanMismatchFault, deriveGateRefusalFiling } = await import("../src/findings/intake.js");
  const { S5Log } = await import("../src/findings/s5log.js");
  const dir = mkdtempSync(path.join(os.tmpdir(), "tre-g2wire-"));
  try {
    const folded = foldNorms([created("N-1")]);
    assert.equal(folded.ok, true);
    if (!folded.ok) return;
    const cur = folded.norms.get("N-1")!;
    const appended: string[] = [];
    const log = {
      append: (r: Record<string, unknown>) => { appended.push(JSON.stringify(r.kind)); },
      appendGroup: (lines: readonly string[]) => { appended.push(`group:${lines.length}`); },
      hasRecord: () => false,
    };
    const pub = publishNormTransition(log, dir, {
      envelope: { id: mintUlid(), ts: 300, episodeId: "ep-1", channel: "tty:x", sessionRef: null },
      transitionId: mintUlid(), normId: "N-1", from: "drafted", to: "ratified", expectedRevision: 1,
      dispositionBy: "owner", authority: "tty:owner", anchoredText: "text v1", supersedes: null, current: cur,
    });
    assert.equal(pub.status, "published");
    assert.deepEqual(appended, ['"norm-transition"']);
    // Snapshot exists and verifies against the folded-after state.
    const dg = sha("text v1");
    assert.ok(existsSync(path.join(dir, "norms", "sha256", `${dg}.txt`)));
    void S5Log;
    // Prompt header regeneration is deterministic and replaces, never duplicates.
    const pins = [{ normId: "N-2", revision: 1, sha256: sha("two"), doc: "d", anchor: "a", pinnedState: "ratified" as const }, { normId: "N-1", revision: 2, sha256: DIGEST, doc: "docs/11", anchor: "§14.11", pinnedState: "ratified" as const }];
    const once = regeneratePromptHeader("body text", pins);
    const twice = regeneratePromptHeader(once, pins);
    assert.equal(once, twice, "idempotent regeneration");
    assert.ok(once.indexOf("N-1: 2") < once.indexOf("N-2: 1"), "sorted by normId");
    assert.equal(promptDigestOf("abc"), sha("abc"));
    // Fault mint shape.
    const fault = mintGroupPlanMismatchFault({ id: mintUlid(), ts: 1, episodeId: "ep-1", planRecordId: "plan-1", recomputedDigest: "aa", reportedDigest: "aa" });
    assert.equal(fault.faultKind, "group-plan-mismatch");
    assert.equal(fault.affectedRecordId, "plan-1");
    assert.equal(fault.boundaryId, null);
    void deriveGateRefusalFiling;
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("g2-audit W1: publication idempotence, validate-before-snapshot, corrupt prompt header refuses", async () => {
  const { publishNormTransition, regeneratePromptHeader } = await import("../src/findings/norms.js");
  const dir = mkdtempSync(path.join(os.tmpdir(), "tre-g2w1-"));
  try {
    const folded = foldNorms([created("N-1")]);
    assert.equal(folded.ok, true);
    if (!folded.ok) return;
    const cur = folded.norms.get("N-1")!;
    const calls: string[] = [];
    const seen = new Set<string>();
    const log = {
      append: (r: Record<string, unknown>) => { calls.push(String(r.kind)); seen.add(String(r.id)); },
      appendGroup: () => undefined,
      hasRecord: (id: string) => seen.has(id),
    };
    const args = {
      envelope: { id: mintUlid(), ts: 300, episodeId: "ep-1", channel: "tty:x", sessionRef: null },
      transitionId: mintUlid(), normId: "N-1", from: "drafted" as const, to: "ratified" as const,
      expectedRevision: 1, dispositionBy: "owner" as const, authority: "tty:owner",
      anchoredText: "text v1", supersedes: null, current: cur,
    };
    assert.equal(publishNormTransition(log, dir, args).status, "published");
    assert.equal(publishNormTransition(log, dir, args).status, "published", "re-publication is idempotent");
    assert.equal(calls.length, 1, "exactly one append across both calls");
    // CAS refusal leaves NO orphan snapshot.
    const dir2 = mkdtempSync(path.join(os.tmpdir(), "tre-g2w1b-"));
    try {
      const refused = publishNormTransition(log, dir2, { ...args, transitionId: mintUlid(), expectedRevision: 99, anchoredText: "cas text" });
      assert.equal(refused.status, "refused");
      assert.equal(existsSync(path.join(dir2, "norms", "sha256", `${sha("cas text")}.txt`)), false);
    } finally { rmSync(dir2, { recursive: true, force: true }); }
    // Corrupt header state refuses regeneration.
    assert.throws(() => regeneratePromptHeader("x <!-- tre-normRevisions:end --> y", []), /corrupt/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("g2-audit W2: duplicate normId pins refuse header regeneration", async () => {
  const { regeneratePromptHeader } = await import("../src/findings/norms.js");
  const dup = [
    { normId: "N-1", revision: 2, sha256: DIGEST, doc: "d", anchor: "a", pinnedState: "ratified" as const },
    { normId: "N-1", revision: 3, sha256: DIGEST, doc: "d", anchor: "a", pinnedState: "ratified" as const },
  ];
  assert.throws(() => regeneratePromptHeader("body", dup), /duplicate normId/);
});

test("g2-audit W3: host gate lifecycle — fresh dispatch runs, superseded pins refuse prompt-drift", async () => {
  const { S5Log } = await import("../src/findings/s5log.js");
  const { makeHostPinFreshnessGate } = await import("../src/host/supervise.js");
  const dir = mkdtempSync(path.join(os.tmpdir(), "tre-g2w3-"));
  try {
    const slogPath = path.join(dir, "findings.jsonl");
    const slog = new S5Log({ path: slogPath });
    slog.appendUnit(() => [created("N-1"), transition("N-1")]);
    const gate = makeHostPinFreshnessGate(slogPath);
    assert.ok(gate !== null);
    assert.deepEqual(gate({ normPins: [PINWIRE] } as never), { pass: true });
    // Supersede N-1 via successor pair in the same log.
    const D2 = sha("text v2");
    slog.appendUnit(() => [
      created("N-2", { supersedes: "N-1" }),
      transition("N-2", { sha256: D2, anchorTextRef: `norms/sha256/${D2}.txt` }),
      transition("N-1", { from: "ratified", to: "superseded", expectedRevision: 2, dispositionBy: "orchestrator", authority: null, sha256: null, anchorTextRef: null, supersedes: "N-2" }),
    ].map((r, i) => ({ ...r, id: "01" + String(20 + i).padStart(24, "0") })));
    assert.deepEqual(
      gate({ normPins: [PINWIRE] } as never),
      { pass: false, code: "prompt-drift" },
      "superseded pins refuse at dispatch",
    );
    const fresh2 = [{ normId: "N-2", revision: 2, sha256: D2, doc: "docs/11", anchor: "§14.11", pinnedState: "ratified" as const }];
    assert.deepEqual(gate({ normPins: fresh2 } as never), { pass: true });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("fresh-audit F1 (cycle 1): locked gate serializes verdict+bind — transition inside the window cannot land", async () => {
  // §14.11.4: freshness gate "under the same serialization as norm
  // transitions". The unlocked path (replay, release, append intent
  // to a different log) lets a transition land between verdict and
  // bind (reproduced pre-fix: dispatch bound stale pins). The
  // locked gate holds the findings S5 claim across fold+verdict+
  // intent append. Deterministic probe: an interloper transition
  // attempted from INSIDE the critical section (short lock wait)
  // must REFUSE while the claim is held; after dispatch, the same
  // transition lands and the NEXT dispatch refuses prompt-drift.
  const { S5Log } = await import("../src/findings/s5log.js");
  const { makeHostPinFreshnessGateLocked } = await import("../src/host/supervise.js");
  const dir = mkdtempSync(path.join(os.tmpdir(), "tre-fresh-f1-"));
  let runner: AttemptRunner | undefined;
  try {
    const slogPath = path.join(dir, "findings.jsonl");
    const slog = new S5Log({ path: slogPath });
    slog.appendUnit(() => [created("N-1"), transition("N-1")]);
    const locked = makeHostPinFreshnessGateLocked(slogPath);
    assert.ok(locked !== null);
    const D2 = sha("text v2");
    const interloperRecords = () => [
      created("N-2", { supersedes: "N-1" }),
      transition("N-2", { sha256: D2, anchorTextRef: `norms/sha256/${D2}.txt` }),
      transition("N-1", { from: "ratified", to: "superseded", expectedRevision: 2, dispositionBy: "orchestrator", authority: null, sha256: null, anchorTextRef: null, supersedes: "N-2" }),
    ].map((r, ii) => ({ ...r, id: "03" + String(40 + ii).padStart(24, "0") }));
    let interloperRefusedInside = false;
    const probingGate = async (task: AttemptTask, critical: () => Promise<void>) =>
      locked(task, async () => {
        // Inside the held claim: a transition append on a second
        // instance (short wait) must refuse — serialization proof.
        const other = new S5Log({ path: slogPath, lockWaitMs: 60, lockStaleMs: 60_000 });
        try {
          other.appendUnit(() => interloperRecords());
        } catch {
          interloperRefusedInside = true;
        }
        await critical();
      });
    const f = await runnerFixture(undefined, probingGate);
    runner = f.runner;
    const handle = await f.runner.run({
      episodeId: "ep-pins", taskId: "t1", session: path.join(f.dir, "sessions", "t1.jsonl"),
      normPins: [PINWIRE],
    });
    assert.equal(interloperRefusedInside, true, "transition refused while the gate held the findings claim (serialized)");
    const recs = (await f.runner.records()).filter((r) => r.kind === "attempt");
    assert.ok(recs.length >= 2, "intent bound under the locked gate");
    await f.runner.stop(handle);
    // After dispatch: transition lands; next dispatch refuses.
    slog.appendUnit(() => interloperRecords());
    await assert.rejects(
      f.runner.run({
        episodeId: "ep-pins", taskId: "t1", session: path.join(f.dir, "sessions", "t1.jsonl"),
        normPins: [PINWIRE],
      }),
      (e: unknown) => e instanceof Error && (e as { code?: string }).code === "prompt-drift",
      "post-transition dispatch refuses prompt-drift under the locked gate",
    );
  } finally { runner?.close(true); rmSync(dir, { recursive: true, force: true }); }
});

test("g2-audit W4: successor group publishes over real S5 and dedupes on republish", async () => {
  const { S5Log } = await import("../src/findings/s5log.js");
  const { publishSuccessorGroup } = await import("../src/findings/norms.js");
  const dir = mkdtempSync(path.join(os.tmpdir(), "tre-g2w4-"));
  try {
    const slog = new S5Log({ path: path.join(dir, "ep.jsonl") });
    const D2 = sha("v2");
    slog.appendUnit(() => [created("N-1"), transition("N-1")]);
    slog.append(created("N-2", { supersedes: "N-1" }));
    const succ = { ...transition("N-2", { sha256: D2, anchorTextRef: `norms/sha256/${D2}.txt` }) } as never;
    const pred = {
      ...transition("N-1", { from: "ratified", to: "superseded", expectedRevision: 2, dispositionBy: "orchestrator", authority: null, sha256: null, anchorTextRef: null, supersedes: "N-2" }),
    } as never;
    const log = {
      append: (r: Record<string, unknown>) => { slog.append(r as never); },
      appendGroup: (lines: readonly string[]) => { slog.appendUnit(() => lines.map((l) => JSON.parse(l))); },
      hasRecord: (id: string) => slog.replay().records.some((r) => r.id === id),
    };
    const args = {
      envelope: { id: mintUlid(), ts: 5, episodeId: "ep-1", channel: "tty:x", sessionRef: null }, plannedAtTs: 5,
      ownerActRef: "01ACT0000000000000000000AA", groupId: "grp-1",
      successorTransition: succ, predecessorTransition: pred, successorAnchoredText: "v2",
    };
    assert.equal(publishSuccessorGroup(log, dir, args).status, "published-group");
    const folded = foldNorms(slog.replay().records.filter((r) => (r as unknown as { kind: string }).kind.startsWith("norm-")));
    assert.equal(folded.ok, true);
    if (folded.ok) {
      assert.equal(folded.norms.get("N-1")!.state, "superseded");
      assert.equal(folded.norms.get("N-2")!.state, "ratified");
    }
    const before = slog.replay().records.length;
    assert.equal(publishSuccessorGroup(log, dir, args).status, "published-group");
    assert.equal(slog.replay().records.length, before, "republish deduped by plan id");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("g2-audit W5: header regeneration refuses hostile pin carriers with a named error", async () => {
  const { regeneratePromptHeader } = await import("../src/findings/norms.js");
  const evil = [{ get normId() { throw new Error("boom"); }, revision: 1, sha256: DIGEST, doc: "d", anchor: "a", pinnedState: "ratified" }] as never[];
  assert.throws(() => regeneratePromptHeader("body", evil), /pin set is unreadable/);
});

test("g2-g3-0: receipt lifecycle — capture, dedup, conflict, transport, ledger", async () => {
  const {
    captureSubmission, captureSubmissionStream, produceReceipt, buildReceiptLedger,
    RECEIPT_CAPTURE_CAP_BYTES,
  } = await import("../src/findings/receipts.js");
  const dir = mkdtempSync(path.join(os.tmpdir(), "tre-g3rcpt-"));
  try {
    const framed: import("../src/findings/records.js").SubmissionReceiptRecord[] = [];
    const receipts: import("../src/findings/records.js").SubmissionReceiptRecord[] = [];
    const deps = {
      appendReceipt: (r: import("../src/findings/records.js").SubmissionReceiptRecord) => { receipts.push(r); if (r.submissionId !== null) framed.push(r); },
      existingFramed: () => framed,
      takenIds: () => new Set(receipts.map((r) => r.id)),
    };
    const line = Buffer.from('{"submission":"hello"}', "utf8");
    // Framed receipt + blob durable before return.
    const cap = captureSubmission(line);
    assert.equal(cap.klass, "framed");
    const out1 = produceReceipt(deps, dir, { episodeId: "ep-1", assignmentId: "asg-1", submissionId: "sub-1", capture: cap, now: 100 });
    assert.equal(out1.status, "receipted");
    if (out1.status === "receipted") {
      assert.ok(existsSync(path.join(dir, out1.receipt.sourceBytesRef)));
    }
    // Identical redelivery dedups (no second receipt).
    const out2 = produceReceipt(deps, dir, { episodeId: "ep-1", assignmentId: "asg-1", submissionId: "sub-1", capture: captureSubmission(line), now: 101 });
    assert.equal(out2.status, "receipted");
    if (out2.status === "receipted") assert.equal(out2.deduped, true);
    assert.equal(receipts.length, 1);
    // Conflicting redelivery refuses submission-conflict, original preserved.
    const conflict = produceReceipt(deps, dir, { episodeId: "ep-1", assignmentId: "asg-1", submissionId: "sub-1", capture: captureSubmission(Buffer.from('{"submission":"OTHER"}')), now: 102 });
    assert.equal(conflict.status, "submission-conflict");
    assert.equal(receipts.length, 1, "conflict appends nothing");
    // Oversize: transport, truncated capture + full digest, no dedup.
    const big = Buffer.alloc(RECEIPT_CAPTURE_CAP_BYTES + 100, 0x61);
    const capBig = captureSubmission(big);
    assert.equal(capBig.klass, "transport-oversize");
    assert.equal(capBig.captured.length, RECEIPT_CAPTURE_CAP_BYTES);
    const outBig = produceReceipt(deps, dir, { episodeId: "ep-1", assignmentId: "asg-1", submissionId: null, capture: capBig, now: 103 });
    assert.equal(outBig.status, "transport-refused");
    if (outBig.status === "transport-refused") {
      assert.equal(outBig.receipt.submissionId, null);
      assert.equal(outBig.receipt.transportError, "oversize");
      assert.equal(outBig.receipt.fullBytesDigest, sha(big.toString("utf8")));
    }
    // Non-UTF8 framed bytes classify transport-nonutf8.
    const capBad = captureSubmission(Buffer.from([0xff, 0xfe, 0x01]));
    assert.equal(capBad.klass, "transport-nonutf8");
    // Stream read error classifies transport-read-error, digest null.
    async function* badStream() { yield Buffer.from('{"a":'); throw new Error("read boom"); }
    const capErr = await captureSubmissionStream(badStream());
    assert.equal(capErr.klass, "transport-read-error");
    assert.equal(capErr.fullBytesDigest, null);
    // Ledger: framed receipt unaccounted until a finding cites it.
    let ledger = buildReceiptLedger(receipts as never[]);
    assert.ok(ledger.unaccounted.includes(receipts[0]!.id));
    const withFinding = [
      ...receipts,
      { kind: "audit-finding", id: "01FINDING0000000000000000", originRef: { origin: "intake", receiptId: receipts[0]!.id } },
    ];
    ledger = buildReceiptLedger(withFinding as never[]);
    assert.ok(!ledger.unaccounted.includes(receipts[0]!.id), "filed outcome resolves the receipt");
    assert.equal(ledger.byAssignment.get("asg-1")?.[0]?.filedFindingId, "01FINDING0000000000000000");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("g2-audit S1: whitespace submissionId refused; null-digest prior refuses dedup as conflict", async () => {
  const { produceReceipt, captureSubmission } = await import("../src/findings/receipts.js");
  const dir = mkdtempSync(path.join(os.tmpdir(), "tre-g2s1-"));
  try {
    const receipts: import("../src/findings/records.js").SubmissionReceiptRecord[] = [];
    const deps = {
      appendReceipt: (r: import("../src/findings/records.js").SubmissionReceiptRecord) => { receipts.push(r); },
      existingFramed: () => receipts.filter((r) => r.submissionId !== null),
      takenIds: () => new Set(receipts.map((r) => r.id)),
    };
    assert.throws(
      () => produceReceipt(deps, dir, { episodeId: "ep-1", assignmentId: "a1", submissionId: " ", capture: captureSubmission(Buffer.from("{}")), now: 1 }),
      /non-empty submissionId/,
    );
    receipts.push({
      schema: "tre-supervisor/1", id: "01PRIOR000000000000000000", ts: 1, episodeId: "ep-1",
      kind: "submission-receipt", assignmentId: "a1", submissionId: "s1",
      sourceBytesRef: "submissions/x.json", transportError: null, capturedBytes: 10, fullBytesDigest: null,
    });
    const out = produceReceipt(deps, dir, {
      episodeId: "ep-1", assignmentId: "a1", submissionId: "s1",
      capture: captureSubmission(Buffer.from('{"submission":"hello"}')), now: 2,
    });
    assert.equal(out.status, "submission-conflict", "unprovable identity refuses dedup fail-closed");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("g2-audit S2: divergent pre-seeded blob refuses receipt (corruption, never overwritten)", async () => {
  const { captureSubmission, produceReceipt, submissionBlobPath } = await import("../src/findings/receipts.js");
  const { mkdirSync: mk2, writeFileSync: wf2 } = await import("node:fs");
  const dir = mkdtempSync(path.join(os.tmpdir(), "tre-g2s2-"));
  try {
    const bytes = Buffer.from('{"submission":"hello"}', "utf8");
    const digest = createHash("sha256").update(bytes).digest("hex");
    mk2(path.join(dir, "submissions"), { recursive: true });
    wf2(submissionBlobPath(dir, digest), Buffer.from("DIVERGENT", "utf8"));
    const receipts: import("../src/findings/records.js").SubmissionReceiptRecord[] = [];
    const deps = {
      appendReceipt: (r: import("../src/findings/records.js").SubmissionReceiptRecord) => { receipts.push(r); },
      existingFramed: () => receipts.filter((r) => r.submissionId !== null),
      takenIds: () => new Set(receipts.map((r) => r.id)),
    };
    assert.throws(
      () => produceReceipt(deps, dir, { episodeId: "ep-1", assignmentId: "a1", submissionId: "s1", capture: captureSubmission(bytes), now: 1 }),
      /divergent bytes/,
    );
    assert.equal(receipts.length, 0, "no receipt appended on blob corruption");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("g2-audit S3: lying framed klass re-derives transport; ledger total over hostile records", async () => {
  const { produceReceipt, buildReceiptLedger } = await import("../src/findings/receipts.js");
  const dir = mkdtempSync(path.join(os.tmpdir(), "tre-g2s3-"));
  try {
    const receipts: import("../src/findings/records.js").SubmissionReceiptRecord[] = [];
    const deps = {
      appendReceipt: (r: import("../src/findings/records.js").SubmissionReceiptRecord) => { receipts.push(r); },
      existingFramed: () => receipts.filter((r) => r.submissionId !== null),
      takenIds: () => new Set(receipts.map((r) => r.id)),
    };
    const lying = {
      captured: Buffer.alloc(300000, 0x62), receivedBytes: 300000, fullBytesDigest: null, klass: "framed" as const,
    };
    const out = produceReceipt(deps, dir, { episodeId: "ep-1", assignmentId: "a1", submissionId: "s-liar", capture: lying, now: 1 });
    assert.equal(out.status, "transport-refused", "over-cap bytes can never receipt as framed");
    if (out.status === "transport-refused") {
      assert.equal(out.receipt.transportError, "oversize");
      assert.equal(out.receipt.submissionId, null);
    }
    // Ledger totality: hostile records skipped, never throw.
    const evil = {} as Record<string, unknown>;
    Object.defineProperty(evil, "kind", { enumerable: true, get() { throw new Error("boom"); } });
    const led = buildReceiptLedger([evil as never, null as never, 42 as never]);
    assert.deepEqual(led.unaccounted, []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("g2-audit S4: producer receipt binds through auditor admission into the ledger", async () => {
  const { produceReceipt, captureSubmission, buildReceiptLedger } = await import("../src/findings/receipts.js");
  const dir = mkdtempSync(path.join(os.tmpdir(), "tre-g2s4-"));
  try {
    const receipts: import("../src/findings/records.js").SubmissionReceiptRecord[] = [];
    const deps = {
      appendReceipt: (r: import("../src/findings/records.js").SubmissionReceiptRecord) => { receipts.push(r); },
      existingFramed: () => receipts.filter((r) => r.submissionId !== null),
      takenIds: () => new Set(receipts.map((r) => r.id)),
    };
    const out = produceReceipt(deps, dir, {
      episodeId: "ep-1", assignmentId: "asg-1", submissionId: "sub-1",
      capture: captureSubmission(Buffer.from('{"submission":"hello"}', "utf8")), now: 1000,
    });
    assert.equal(out.status, "receipted");
    if (out.status !== "receipted") return;
    const candidate = {
      schema: ENVELOPE_SCHEMA, ts: 1000, episodeId: "ep-1", taskId: "t1", kind: "audit-finding", cycle: 2,
      origin: "auditor", producer: { endpoint: "e", model: "m", sessionId: "s" }, ownerActRef: null,
      originRef: { origin: "intake", receiptId: out.receipt.id }, correctionOf: null, route: "code-fix", surface: "code",
      severity: "major", verdictBasis: "repro",
      repro: { kind: "probe", command: "npm t", preFixObserved: "bad", postFixExpected: "good" },
      claim: "defect", scopeRefs: ["src/a.ts"], evidenceRefs: ["ev1"], cureActRef: null, affectedNorm: null,
    } as never;
    const adm = admitAuditorFinding(dir, { episodeId: "ep-1", taskId: "t1", receiptId: out.receipt.id, candidate, now: 1000 } as never, {
      takenIds: new Set<string>(), artifactBytes: Buffer.from("prose"),
      normGate: makePinGate(() => null), journalPath: path.join(dir, "j.jsonl"),
    });
    assert.equal(adm.status, "admitted");
    if (adm.status !== "admitted") return;
    const led = buildReceiptLedger([...receipts, adm.finding]);
    assert.deepEqual(led.unaccounted, [], "receipt resolves via the filed finding");
    assert.equal(led.byAssignment.get("asg-1")?.[0]?.filedFindingId, adm.finding.id);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("g2-audit S5: non-Uint8Array stream chunks classify transport-read-error, never silent empty capture", async () => {
  const { captureSubmissionStream } = await import("../src/findings/receipts.js");
  async function* dv() { yield new DataView(new Uint8Array([123, 34, 97, 34, 58, 49, 125]).buffer) as never; }
  const a = await captureSubmissionStream(dv());
  assert.equal(a.klass, "transport-read-error");
  assert.equal(a.fullBytesDigest, null);
  async function* str() { yield '{"a":1}' as never; }
  const b = await captureSubmissionStream(str());
  assert.equal(b.klass, "transport-read-error");
  // Real Uint8Array chunks (incl. subarray views) still capture bytes.
  async function* ok() { yield new Uint8Array([123, 125]); }
  const c = await captureSubmissionStream(ok());
  assert.equal(c.klass, "framed");
  assert.equal(c.captured.toString("utf8"), "{}");
});

test("g2-audit T1: stream capture copies at yield (producer mutation cannot rewrite history)", async () => {
  const { captureSubmissionStream } = await import("../src/findings/receipts.js");
  async function* gen() {
    const b = Buffer.alloc(4);
    b.write("AAAA");
    yield b;
    b.write("BBBB");
    yield b;
  }
  const cap = await captureSubmissionStream(gen());
  assert.equal(cap.captured.toString("utf8"), "AAAABBBB");
  assert.equal(cap.klass, "framed");
});
