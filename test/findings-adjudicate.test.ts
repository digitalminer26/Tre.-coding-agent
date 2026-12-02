import { test } from "node:test";
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { prefixBinding, mixedIntakeDiagnostic, parseDraft } from "../src/findings/intake.js";
import { checkReadjudicationAppliedBinding, checkReadjudicationRefusalBinding, compareMixedStages, embeddedBytesSource, matchesPrefixBinding, readjudicationRecoveryScan, refusalBytesSource, rederiveMixedStage, verifiedEmbeddedDraft } from "../src/findings/adjudicate.js";

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

test("NDR-d/i: binding uses supplied line bytes and both operands", () => {
  const lines = ['{"id":"a","x":1}', '{"x":2,"id":"b"}'];
  const b = prefixBinding(lines);
  assert.equal(matchesPrefixBinding(lines, b.intakePrefixEndId, b.intakePrefixSha256), true);
  assert.equal(matchesPrefixBinding(lines, "a", b.intakePrefixSha256), false);
  assert.equal(matchesPrefixBinding(['{"id":"a","x":1}', '{"id":"b","x":2}'], b.intakePrefixEndId, b.intakePrefixSha256), false);
  assert.equal(matchesPrefixBinding([...lines, '{"id":"w"}'], b.intakePrefixEndId, b.intakePrefixSha256), false);
  assert.equal(matchesPrefixBinding(['not json'], "", prefixBinding(['not json']).intakePrefixSha256), false);
  assert.equal(matchesPrefixBinding([], "", prefixBinding([]).intakePrefixSha256), true);
  assert.equal(matchesPrefixBinding(lines, "b", "bad"), false);
  const interiorCR = ['{"id":\r"a"}'];
  const crBinding = prefixBinding(interiorCR);
  assert.equal(matchesPrefixBinding(interiorCR, crBinding.intakePrefixEndId, crBinding.intakePrefixSha256), true);
  const trailingCR = ['{"id":"a"}\r'];
  const trailingBinding = prefixBinding(trailingCR);
  assert.equal(matchesPrefixBinding(trailingCR, trailingBinding.intakePrefixEndId, trailingBinding.intakePrefixSha256), false);
});

test("NDR-e/f: exact lossless digest binding, not diagnostic rederivation", () => {
  const text = "\ufeffcafé\n";
  assert.equal(embeddedBytesSource(text, sha(text)), "content-addressed");
  assert.equal(embeddedBytesSource(text, sha("other")), null);
  assert.equal(embeddedBytesSource(null, sha("")), null);
  assert.equal(verifiedEmbeddedDraft("\ud800", sha("\ufffd")), false);
  assert.equal(verifiedEmbeddedDraft("é".repeat(8192), sha("é".repeat(8192))), true);
  assert.equal(verifiedEmbeddedDraft("é".repeat(8193), sha("é".repeat(8193))), false);
  assert.equal(verifiedEmbeddedDraft("", sha("").toUpperCase()), false);
});

test("NDR-e: refusal provenance derives only from consistent durable evidence", () => {
  const digest = sha("draft");
  const mixed = { diagnosticCode: "correction-bad-target", checkClass: "mixed" as const, adjudicatedDraftBytes: "draft", spoolObserved: null, observedSha256: null };
  assert.equal(refusalBytesSource(mixed, digest), "content-addressed");
  assert.equal(refusalBytesSource({ ...mixed, adjudicatedDraftBytes: "wrong" }, digest), null);
  assert.equal(refusalBytesSource({ ...mixed, adjudicatedDraftBytes: null }, digest), null);
  assert.equal(refusalBytesSource({ ...mixed, checkClass: "draft-derivative" }, digest), null);
  assert.equal(refusalBytesSource({ ...mixed, spoolObserved: "absent" }, digest), "content-addressed");
  const draft = { ...mixed, diagnosticCode: "owner-filing-mapping", checkClass: "draft-derivative" as const };
  assert.equal(refusalBytesSource(draft, digest), "content-addressed");
  const drift = { diagnosticCode: "owner-filing-draft-drift", checkClass: "filesystem-observation" as const, adjudicatedDraftBytes: null, spoolObserved: "absent" as const, observedSha256: null };
  assert.equal(refusalBytesSource(drift, digest), "none");
  assert.equal(refusalBytesSource({ ...drift, spoolObserved: "mismatch", observedSha256: sha("other") }, digest), "none");
  assert.equal(refusalBytesSource({ ...drift, spoolObserved: "mismatch", observedSha256: digest }, digest), null);
  assert.equal(refusalBytesSource({ ...drift, spoolObserved: "mismatch", observedSha256: null }, digest), null);
  assert.equal(refusalBytesSource({ ...drift, observedSha256: sha("other") }, digest), null);
  assert.equal(refusalBytesSource({ ...drift, adjudicatedDraftBytes: "draft" }, digest), null);
  assert.equal(refusalBytesSource({ ...drift, diagnosticCode: "unknown" }, digest), null);
  assert.equal(refusalBytesSource(drift, undefined), null);
});

test("NDR-d/i: pinned vs gate binding derives from independently supplied verdict", () => {
  const line = (x: object) => JSON.stringify(x);
  const initial = [line({ id: "R1", kind: "audit-filing-intake-refusal", refusedActId: "A" }), line({ id: "F", kind: "owner-filing-integrity-fault", actId: "A", failingCheck: "intake-refusal", refusalRecordId: "R1", evidenceRefs: ["R1"] })];
  const pinned = prefixBinding(initial);
  const w = line({ id: "W", kind: "filing-integrity-disposition", faultId: "F", outcome: "withdrawn", refusalRecordId: "R1", readjudicationPrefixEndId: pinned.intakePrefixEndId, readjudicationPrefixSha256: pinned.intakePrefixSha256 });
  const beforeR = [...initial, w, line({ id: "unrelated" })];
  const predecessor = prefixBinding(beforeR);
  const draftText = "draft-bytes"; const draftSha = sha(draftText);
  const r = (bound: typeof pinned) => line({ id: "R2", kind: "audit-filing-intake-refusal", refusedActId: "A", diagnosticCode: "correction-bad-target", checkClass: "mixed", adjudicatedDraftBytes: draftText, spoolObserved: null, observedSha256: null, intakePrefixEndId: bound.intakePrefixEndId, intakePrefixSha256: bound.intakePrefixSha256 });
  const out = (verdict: string, code: string | null, props?: object) => line({ id: "O", kind: "audit-filing-readjudication-outcome", withdrawalDispositionId: "W", outcome: "refused", refusalRecordId: "R2", findingId: null, bytesSource: "content-addressed", observedSha256: null, pinnedVerdict: verdict, pinnedVerdictCode: code, ...props });
  const refused = { verdict: "refused" as const, code: "correction-bad-target" };
  const eligible = { verdict: "eligible" as const, code: null };
  assert.equal(checkReadjudicationRefusalBinding([...beforeR, r(pinned), out("refused", refused.code)], "W", "R2", "O", refused, draftSha), "pinned");
  assert.equal(checkReadjudicationRefusalBinding([...beforeR, r(predecessor), out("eligible", null)], "W", "R2", "O", eligible, draftSha), "gate");
  assert.equal(checkReadjudicationRefusalBinding([...beforeR, r(predecessor), out("refused", refused.code)], "W", "R2", "O", refused, draftSha), null);
  assert.equal(checkReadjudicationRefusalBinding([...beforeR, r(pinned), out("eligible", null)], "W", "R2", "O", eligible, draftSha), null);
  assert.equal(checkReadjudicationRefusalBinding([...beforeR, r(pinned), out("refused", refused.code)], "W", "R2", "O", eligible, draftSha), null);
  assert.equal(checkReadjudicationRefusalBinding([...beforeR, r(pinned), out("refused", refused.code), line({id:"W"})], "W", "R2", "O", refused, draftSha), null);
  assert.equal(checkReadjudicationRefusalBinding([...beforeR, r(pinned), out("refused", refused.code), line({id:"O2", kind:"audit-filing-readjudication-outcome", withdrawalDispositionId:"W"})], "W", "R2", "O", refused, draftSha), null);
  assert.equal(checkReadjudicationRefusalBinding([null] as unknown as string[], "W", "R2", "O", refused, draftSha), null);
  // Canonical refusal-leg provenance: the outcome's bytesSource must EQUAL
  // the label derived from R2's durable evidence — a MIXED refusal cannot
  // close under the drift-only "none" label, and a digest-mismatched or
  // missing adjudicatedDraftBytes is malformed evidence (null derivation).
  assert.equal(checkReadjudicationRefusalBinding([...beforeR, r(pinned), out("refused", refused.code, { bytesSource: "none" })], "W", "R2", "O", refused, draftSha), null);
  assert.equal(checkReadjudicationRefusalBinding([...beforeR, r(pinned), out("refused", refused.code)], "W", "R2", "O", refused, sha("other draft")), null);
  assert.equal(checkReadjudicationRefusalBinding([...beforeR, line({ ...JSON.parse(r(pinned)), adjudicatedDraftBytes: null }), out("refused", refused.code)], "W", "R2", "O", refused, draftSha), null);
  assert.equal(checkReadjudicationRefusalBinding([...beforeR, r(pinned), out("refused", refused.code)], "W", "R2", "O", refused, undefined), null);
  // Byte-free P(W)-bound drift refusal vector (NDR-e R5-C12-2 / v21
  // R5-C15-1): refused outcome + "none"/null provenance +
  // pinnedVerdict:"refused" + code == R2.diagnosticCode is the conforming
  // pinned shape; flipping the provenance label or the pinned pair away
  // from it is malformed.
  const drift = line({ id: "R2", kind: "audit-filing-intake-refusal", refusedActId: "A", diagnosticCode: "owner-filing-draft-drift", checkClass: "filesystem-observation", adjudicatedDraftBytes: null, spoolObserved: "absent", observedSha256: null, intakePrefixEndId: pinned.intakePrefixEndId, intakePrefixSha256: pinned.intakePrefixSha256 });
  const driftPinned = { verdict: "refused" as const, code: "owner-filing-draft-drift" };
  assert.equal(checkReadjudicationRefusalBinding([...beforeR, drift, out("refused", driftPinned.code, { bytesSource: "none" })], "W", "R2", "O", driftPinned, draftSha), "pinned");
  assert.equal(checkReadjudicationRefusalBinding([...beforeR, drift, out("refused", driftPinned.code)], "W", "R2", "O", driftPinned, draftSha), null);
  assert.equal(checkReadjudicationRefusalBinding([...beforeR, drift, out("refused", driftPinned.code, { bytesSource: "none" })], "W", "R2", "O", { verdict: "eligible", code: null } as typeof eligible, draftSha), null);
  // ACT-IDENTITY BOUNDARY (audit round 3): the helper verifies R2's
  // provenance against whatever digest the CALLER supplies — it does NOT
  // resolve the act or its `draftSha256` from the log. A caller passing
  // a digest chosen to match R2's embedded bytes (instead of the act's
  // true draft) makes the comparison vacuously pass; establishing that
  // the digest IS act A's (via the act's durable record through the
  // fault's actId) is the caller's obligation.
  const forged = { text: "forged-bytes", sha: sha("forged-bytes") };
  const forgedR = line({ ...JSON.parse(r(pinned)), adjudicatedDraftBytes: forged.text });
  assert.equal(checkReadjudicationRefusalBinding([...beforeR, forgedR, out("refused", refused.code)], "W", "R2", "O", refused, forged.sha), "pinned");
  // The same forged refusal is rejected when the caller supplies the
  // act's real digest — confirming the helper's comparison is only as
  // good as the identity of the digest it is handed.
  assert.equal(checkReadjudicationRefusalBinding([...beforeR, forgedR, out("refused", refused.code)], "W", "R2", "O", refused, draftSha), null);
});

test("NDR-i/k(a): applied effect leg binds W->finding->outcome same-act", () => {
  const line = (x: object) => JSON.stringify(x);
  const initial = [line({ id: "R1", kind: "audit-filing-intake-refusal", refusedActId: "A" }), line({ id: "F", kind: "owner-filing-integrity-fault", actId: "A", failingCheck: "intake-refusal", refusalRecordId: "R1", evidenceRefs: ["R1"] })];
  const pinned = prefixBinding(initial);
  const w = line({ id: "W", kind: "filing-integrity-disposition", faultId: "F", outcome: "withdrawn", refusalRecordId: "R1", readjudicationPrefixEndId: pinned.intakePrefixEndId, readjudicationPrefixSha256: pinned.intakePrefixSha256 });
  const beforeO = [...initial, w, line({ id: "unrelated" })];
  const finding = (id: string, act: string | null) => line({ id, kind: "audit-finding", ownerActRef: act });
  const out = line({ id: "O", kind: "audit-filing-readjudication-outcome", withdrawalDispositionId: "W", outcome: "applied", findingId: "T", refusalRecordId: null, bytesSource: "content-addressed", observedSha256: null, pinnedVerdict: "eligible", pinnedVerdictCode: null });
  assert.equal(checkReadjudicationAppliedBinding([...beforeO, finding("T", "A"), out], "W", "T", "O"), true);
  // finding must be after W and before O
  assert.equal(checkReadjudicationAppliedBinding([...initial, finding("T", "A"), w, out], "W", "T", "O"), false);
  assert.equal(checkReadjudicationAppliedBinding([...beforeO, out, finding("T", "A")], "W", "T", "O"), false);
  // same-act binding: finding from another act, or non-owner-act mode
  assert.equal(checkReadjudicationAppliedBinding([...beforeO, finding("T", "B"), out], "W", "T", "O"), false);
  assert.equal(checkReadjudicationAppliedBinding([...beforeO, finding("T", null), out], "W", "T", "O"), false);
  // outcome must be the applied shape naming THIS finding
  const obj = (x: object) => line(x);
  assert.equal(checkReadjudicationAppliedBinding([...beforeO, finding("T", "A"), obj({ ...JSON.parse(out), outcome: "refused" })], "W", "T", "O"), false);
  assert.equal(checkReadjudicationAppliedBinding([...beforeO, finding("T", "A"), obj({ ...JSON.parse(out), pinnedVerdict: "refused", pinnedVerdictCode: "correction-bad-target" })], "W", "T", "O"), false);
  assert.equal(checkReadjudicationAppliedBinding([...beforeO, finding("T", "A"), obj({ ...JSON.parse(out), findingId: "X" })], "W", "T", "O"), false);
  // W must bind P(W): a self-inclusive (W-own-digest) binding is refused
  const selfDigest = prefixBinding([...initial, w]);
  const wSelf = line({ ...JSON.parse(w), readjudicationPrefixEndId: selfDigest.intakePrefixEndId, readjudicationPrefixSha256: selfDigest.intakePrefixSha256 });
  assert.equal(checkReadjudicationAppliedBinding([...initial, wSelf, finding("T", "A"), out], "W", "T", "O"), false);
  // a second outcome per withdrawal is malformed
  assert.equal(checkReadjudicationAppliedBinding([...beforeO, finding("T", "A"), out, line({ id: "O2", kind: "audit-filing-readjudication-outcome", withdrawalDispositionId: "W" })], "W", "T", "O"), false);
  // NDR-e kind-(a) canonical provenance: the applied outcome's provenance
  // is the effect's own digest match — "none" (drift-only) and the
  // RESERVED "fresh-spool" label are malformed here, and observedSha256
  // must be null for any non-fresh-spool label.
  assert.equal(checkReadjudicationAppliedBinding([...beforeO, finding("T", "A"), obj({ ...JSON.parse(out), bytesSource: "none" })], "W", "T", "O"), false);
  assert.equal(checkReadjudicationAppliedBinding([...beforeO, finding("T", "A"), obj({ ...JSON.parse(out), bytesSource: "fresh-spool", observedSha256: sha("x") })], "W", "T", "O"), false);
  assert.equal(checkReadjudicationAppliedBinding([...beforeO, finding("T", "A"), obj({ ...JSON.parse(out), observedSha256: sha("x") })], "W", "T", "O"), false);
  // NDR-k (R5-C11-3) UNION CARDINALITY: two same-act candidates of ANY
  // combination in (W,O) is the group-fault path, never a winner pick.
  assert.equal(checkReadjudicationAppliedBinding([...beforeO, finding("T", "A"), finding("T2", "A"), out], "W", "T", "O"), false);
  assert.equal(checkReadjudicationAppliedBinding([...beforeO, finding("T", "A"), line({ id: "R2", kind: "audit-filing-intake-refusal", refusedActId: "A" }), out], "W", "T", "O"), false);
  // Candidates count SAME-ACT effects only: an unrelated finding (other
  // act, or no owner link) never breaks cardinality.
  assert.equal(checkReadjudicationAppliedBinding([...beforeO, finding("U", "B"), finding("T", "A"), out], "W", "T", "O"), true);
  assert.equal(checkReadjudicationAppliedBinding([...beforeO, line({ id: "X", kind: "audit-filing-intake-refusal", refusedActId: "B" }), finding("T", "A"), out], "W", "T", "O"), true);
  // A same-act finding AFTER the outcome left the critical section (a
  // later ordinary filing, governed by its own intake): not a member.
  assert.equal(checkReadjudicationAppliedBinding([...beforeO, finding("T", "A"), out, finding("T2", "A")], "W", "T", "O"), true);
});

test("NDR-k recovery scan: outcome-absent cardinality over (W, end]", () => {
  const line = (x: object) => JSON.stringify(x);
  const initial = [line({ id: "R1", kind: "audit-filing-intake-refusal", refusedActId: "A" }), line({ id: "F", kind: "owner-filing-integrity-fault", actId: "A", failingCheck: "intake-refusal", refusalRecordId: "R1", evidenceRefs: ["R1"] })];
  const pinned = prefixBinding(initial);
  const w = line({ id: "W", kind: "filing-integrity-disposition", faultId: "F", outcome: "withdrawn", refusalRecordId: "R1", readjudicationPrefixEndId: pinned.intakePrefixEndId, readjudicationPrefixSha256: pinned.intakePrefixSha256 });
  const finding = (id: string, act: string) => line({ id, kind: "audit-finding", ownerActRef: act });
  const refusal = (id: string, act: string) => line({ id, kind: "audit-filing-intake-refusal", refusedActId: act });
  // W durable, outcome absent, no candidate => re-run the adjudication.
  assert.deepEqual(readjudicationRecoveryScan([...initial, w], "W"), { status: "no-candidate" });
  assert.deepEqual(readjudicationRecoveryScan([...initial, w, line({ id: "unrelated" })], "W"), { status: "no-candidate" });
  // Unique candidate of EITHER kind: the scan only COUNTS and returns it
  // unvalidated ("candidate-needs-validation") — the caller runs the
  // per-kind re-validation duty and routes VALID => record, deterministic
  // INVALID => group-fault path, transient evidence-read failure => retry.
  const singleFinding = readjudicationRecoveryScan([...initial, w, line({ id: "unrelated" }), finding("T", "A")], "W");
  assert.equal(singleFinding.status, "candidate-needs-validation");
  assert.equal((singleFinding as { index: number }).index, 4);
  assert.equal((singleFinding as unknown as { record: { id: unknown } }).record.id, "T");
  assert.equal((readjudicationRecoveryScan([...initial, w, refusal("R2", "A")], "W")).status, "candidate-needs-validation");
  // Same-act effects ONLY: other-act or non-candidate kinds never count.
  assert.deepEqual(readjudicationRecoveryScan([...initial, w, finding("U", "B"), refusal("X", "B")], "W"), { status: "no-candidate" });
  // TWO OR MORE candidates of ANY combination (v17 R5-C11-3: finding+
  // finding, refusal+refusal, finding+refusal) => group-fault path.
  assert.deepEqual(readjudicationRecoveryScan([...initial, w, finding("T", "A"), finding("T2", "A")], "W"), { status: "group-fault" });
  assert.deepEqual(readjudicationRecoveryScan([...initial, w, refusal("R2", "A"), refusal("R3", "A")], "W"), { status: "group-fault" });
  assert.deepEqual(readjudicationRecoveryScan([...initial, w, finding("T", "A"), refusal("R2", "A")], "W"), { status: "group-fault" });
  // An outcome for this withdrawal has landed => the scan does not apply;
  // the closed-group checks govern (reported via the outcome's own id).
  const outcome = line({ id: "O", kind: "audit-filing-readjudication-outcome", withdrawalDispositionId: "W", outcome: "applied", findingId: "T", refusalRecordId: null, bytesSource: "content-addressed", observedSha256: null, pinnedVerdict: "eligible", pinnedVerdictCode: null });
  const closedScan = readjudicationRecoveryScan([...initial, w, finding("T", "A"), outcome], "W");
  assert.deepEqual(closedScan, { status: "closed", outcomeId: "O", outcomeIndex: 4 });
  // Even a CRASHED-WINDOW outcome sitting before the effect is still an
  // outcome: closed (with its own id), never the cardinality scan.
  assert.deepEqual(readjudicationRecoveryScan([...initial, w, outcome, finding("T", "A")], "W"), { status: "closed", outcomeId: "O", outcomeIndex: 3 });
  // Malformed W (wrong kind, unbound P(W), unknown withdrawal id) is NOT
  // a cardinality state.
  assert.deepEqual(readjudicationRecoveryScan([...initial, w], "MISSING"), { status: "malformed-w" });
  const selfDigest = prefixBinding([...initial, w]);
  const wSelf = line({ ...JSON.parse(w), readjudicationPrefixEndId: selfDigest.intakePrefixEndId, readjudicationPrefixSha256: selfDigest.intakePrefixSha256 });
  assert.deepEqual(readjudicationRecoveryScan([...initial, wSelf, finding("T", "A")], "W"), { status: "malformed-w" });
  assert.deepEqual(readjudicationRecoveryScan([null] as unknown as string[], "W"), { status: "malformed-w" });
  // Boundary characterization: a MALFORMED/forged sole candidate (missing
  // owner fields, unvalidated embedded bytes) is still counted and
  // returned as `candidate-needs-validation` — validity is invisible to
  // the scan; routing the re-validation result (VALID => record,
  // deterministic INVALID => group-fault, transient => retry) is the
  // caller's recovery duty, never this enumeration.
  assert.equal((readjudicationRecoveryScan([...initial, w, line({ id: "T", kind: "audit-finding", ownerActRef: "A" })], "W")).status, "candidate-needs-validation");
});

test("NDR-f: all five MIXED diagnostics require verified bytes and bound prefix", () => {
  const base = { route: "code-fix", surface: "code", severity: "major", verdictBasis: "repro", repro: { kind: "probe", command: "probe", preFixObserved: "bad", postFixExpected: "good" }, claim: "defect", evidenceRefs: ["e"], scopeRefs: [], affectedNorm: null, cureActRef: null, correctionOf: "T" };
  const make = (h: object) => `tre://audit-filing-draft/1\n${JSON.stringify(h)}\nbody`;
  const target = {kind: "audit-finding" as const, id: "T", severity: "major" as const, route: "code-fix" as const, correctionOf: null, claim: "x"};
  const closed = {kind: "audit-finding-update" as const, id: "U", findingId: "T", to: "rejected-refuted"};
  const check = (p: Parameters<typeof rederiveMixedStage>[0], h: object) => { const text = make(h); return rederiveMixedStage(p, text, sha(text)); };
  assert.deepEqual(check([], {...base, correctionOf: null, cureActRef: "C"}), {status:"checked", diagnostic:"cure-unknown-act"});
  assert.deepEqual(check([{kind:"owner-act",id:"C",op:"residual-cure"}], {...base, correctionOf: null, cureActRef: "C"}), {status:"checked", diagnostic:null});
  assert.deepEqual(check([], {...base, cureActRef: "C"}), {status:"checked", diagnostic:"cure-unknown-act"});
  assert.deepEqual(check([], base), {status:"checked", diagnostic:"correction-bad-target"});
  assert.deepEqual(check([target, closed, {...target,id:"S",correctionOf:"T"}], base), {status:"checked", diagnostic:"correction-ambiguity"});
  assert.deepEqual(check([target, closed], {...base,severity:"minor"}), {status:"checked", diagnostic:"correction-severity-decrease"});
  assert.deepEqual(check([target, closed], {...base,route:"human-review"}), {status:"checked", diagnostic:"correction-route-mismatch"});
  assert.deepEqual(check([target, closed], base), {status:"checked", diagnostic:null});
  const text = make(base);
  assert.deepEqual(rederiveMixedStage([target, closed], text, sha("different")), {status:"invalid-evidence"});
  assert.deepEqual(rederiveMixedStage([target, closed], "bad", sha("bad")), {status:"invalid-evidence"});
});

test("NDR-j: compare verified MIXED inputs at pinned and current snapshots without claiming eligibility", () => {
  const h = {route: "code-fix", surface: "code", severity: "major", verdictBasis: "repro", repro: {kind: "probe", command:"probe", preFixObserved:"bad", postFixExpected:"good"}, claim:"defect", evidenceRefs:["e"], scopeRefs:[], affectedNorm:null, cureActRef:null, correctionOf:"T"};
  const text = `tre://audit-filing-draft/1\n${JSON.stringify(h)}\nbody`;
  const target = {kind:"audit-finding" as const,id:"T", severity:"major" as const, route:"code-fix" as const, correctionOf:null,claim:"x"};
  const close = {kind:"audit-finding-update" as const,id:"U",findingId:"T",to:"rejected-refuted"};
  const sibling = {...target,id:"S",correctionOf:"T"};
  const pinned = [target,close];
  assert.deepEqual(compareMixedStages(pinned,pinned,text,sha(text)), {status:"compared",pinned:null,current:null});
  assert.deepEqual(compareMixedStages(pinned,[target,sibling],text,sha(text)), {status:"compared",pinned:null,current:"correction-bad-target"});
  assert.deepEqual(compareMixedStages(pinned,[...pinned,sibling],text,sha(text)), {status:"compared",pinned:null,current:"correction-ambiguity"});
  assert.deepEqual(compareMixedStages(pinned,[...pinned,{...close,id:"U2",to:"open"}],text,sha(text)), {status:"compared",pinned:null,current:"correction-bad-target"});
  assert.deepEqual(compareMixedStages([target],pinned,text,sha(text)), {status:"compared",pinned:"correction-bad-target",current:null});
  assert.deepEqual(compareMixedStages(pinned,pinned,text,sha("wrong")), {status:"invalid-evidence"});
  assert.deepEqual(compareMixedStages(pinned,null as never,text,sha(text)), {status:"invalid-evidence"});
});

/* ================= R5-C11-2/4: append-legality gate + builders ====== */

import { evaluateAppendLegality, gateRefusalFields, appliedOutcomeFields, pinnedRefusalOutcomeFields, gateRefusalOutcomeFields } from "../src/findings/adjudicate.js";
import { isOutcomeDependencyValid, isBytesProvenanceValid, isPinnedVerdictValid, isOutcomePinnedCombinationValid } from "../src/findings/records.js";

const gateFixture = () => {
  const line = (x: object) => JSON.stringify(x);
  const initial = [line({ id: "R1", kind: "audit-filing-intake-refusal", refusedActId: "A" }), line({ id: "F", kind: "owner-filing-integrity-fault", actId: "A", failingCheck: "intake-refusal", refusalRecordId: "R1", evidenceRefs: ["R1"] })];
  const pinned = prefixBinding(initial);
  const w = line({ id: "W", kind: "filing-integrity-disposition", faultId: "F", outcome: "withdrawn", refusalRecordId: "R1", readjudicationPrefixEndId: pinned.intakePrefixEndId, readjudicationPrefixSha256: pinned.intakePrefixSha256 });
  const beforeR = [...initial, w, line({ id: "unrelated" })];
  const h = { route: "code-fix", surface: "code", severity: "major", verdictBasis: "repro", repro: { kind: "probe", command: "probe", preFixObserved: "bad", postFixExpected: "good" }, claim: "defect", evidenceRefs: ["e"], scopeRefs: [], affectedNorm: null, cureActRef: null, correctionOf: "T" };
  const text = `tre://audit-filing-draft/1\n${JSON.stringify(h)}\nbody`;
  const target = { kind: "audit-finding" as const, id: "T", severity: "major" as const, route: "code-fix" as const, correctionOf: null, claim: "x" };
  const closed = { kind: "audit-finding-update" as const, id: "U", findingId: "T", to: "rejected-refuted" as const };
  return { line, initial, pinned, w, beforeR, text, shaOf: sha(text), target, closed };
};

test("R5-C11-2: gate returns legal only when pinned eligible AND current stage clear", () => {
  const f = gateFixture();
  assert.deepEqual(evaluateAppendLegality([f.target, f.closed], [f.target, f.closed], f.text, f.shaOf), { status: "legal" });
  // Collision: a standing sibling correction on the then-current prefix
  // (eligible at P(W), ambiguity born after the withdrawal).
  const sibling = { ...f.target, id: "S", correctionOf: "T" };
  assert.deepEqual(evaluateAppendLegality([f.target, f.closed], [f.target, f.closed, sibling], f.text, f.shaOf), { status: "collision", diagnostic: "correction-ambiguity" });
  // Pinned refusal: P(W) itself refuses — the current prefix never runs.
  assert.deepEqual(evaluateAppendLegality([f.target], [f.target, f.closed], f.text, f.shaOf), { status: "pinned-refusal", diagnostic: "correction-bad-target" });
  assert.deepEqual(evaluateAppendLegality([f.target], [f.target, f.closed, sibling], f.text, f.shaOf), { status: "pinned-refusal", diagnostic: "correction-bad-target" });
  // Bad bytes are never an adjudication verdict on any leg.
  assert.deepEqual(evaluateAppendLegality([f.target, f.closed], [f.target, f.closed], f.text, sha("other")), { status: "invalid-evidence" });
  assert.deepEqual(evaluateAppendLegality([f.target], [f.target], f.text, sha("other")), { status: "invalid-evidence" });
  assert.deepEqual(evaluateAppendLegality([f.target, f.closed], null as never, f.text, f.shaOf), { status: "invalid-evidence" });
});

test("R5-C11-2: gateRefusalFields emits R2's digest-constitutive set for collisions only", () => {
  const f = gateFixture();
  const sibling = { ...f.target, id: "S", correctionOf: "T" };
  const collision = evaluateAppendLegality([f.target, f.closed], [f.target, f.closed, sibling], f.text, f.shaOf);
  const fields = gateRefusalFields(collision, f.text, f.shaOf, f.beforeR);
  const binding = prefixBinding(f.beforeR);
  assert.deepEqual(fields, { diagnosticCode: "correction-ambiguity", checkClass: "mixed", adjudicatedDraftBytes: f.text, intakePrefixEndId: binding.intakePrefixEndId, intakePrefixSha256: binding.intakePrefixSha256 });
  // The binding is the APPEND-TIME predecessor (the then-current prefix),
  // NOT P(W) — distinguish the two explicitly.
  assert.notEqual(binding.intakePrefixSha256, f.pinned.intakePrefixSha256);
  // Non-collision decisions have no refusal fields (null is not a fourth status).
  assert.equal(gateRefusalFields({ status: "legal" }, f.text, f.shaOf, f.beforeR), null);
  assert.equal(gateRefusalFields({ status: "pinned-refusal", diagnostic: "correction-bad-target" }, f.text, f.shaOf, f.beforeR), null);
  assert.equal(gateRefusalFields({ status: "invalid-evidence" }, f.text, f.shaOf, f.beforeR), null);
  // Defense-in-depth: unverified bytes never embed, non-string lines reject.
  assert.equal(gateRefusalFields(collision, "tampered", f.shaOf, f.beforeR), null);
  assert.equal(gateRefusalFields(collision, f.text, sha("other"), f.beforeR), null);
  assert.equal(gateRefusalFields(collision, f.text, f.shaOf, [null] as unknown as string[]), null);
});

test("R5-C11-4: the three landing-shape builders emit guard-valid outcome bodies", () => {
  const guards = (x: object) => [isOutcomeDependencyValid, isBytesProvenanceValid, isPinnedVerdictValid, isOutcomePinnedCombinationValid].every((g) => g(x as never));
  const applied = appliedOutcomeFields("W", "T");
  assert.deepEqual(applied, { withdrawalDispositionId: "W", outcome: "applied", findingId: "T", refusalRecordId: null, bytesSource: "content-addressed", observedSha256: null, pinnedVerdict: "eligible", pinnedVerdictCode: null });
  assert.equal(guards(applied!), true);
  assert.equal(appliedOutcomeFields("", "T"), null);
  assert.equal(appliedOutcomeFields("W", ""), null);

  const mixed = { diagnosticCode: "correction-bad-target", checkClass: "mixed" as const, adjudicatedDraftBytes: "draft", spoolObserved: null, observedSha256: null };
  const digest = sha("draft");
  const pinnedRef = pinnedRefusalOutcomeFields("W", "R2", mixed, digest);
  assert.deepEqual(pinnedRef, { withdrawalDispositionId: "W", outcome: "refused", findingId: null, refusalRecordId: "R2", bytesSource: "content-addressed", observedSha256: null, pinnedVerdict: "refused", pinnedVerdictCode: "correction-bad-target" });
  assert.equal(guards(pinnedRef!), true);
  const drift = { diagnosticCode: "owner-filing-draft-drift", checkClass: "filesystem-observation" as const, adjudicatedDraftBytes: null, spoolObserved: "absent" as const, observedSha256: null };
  assert.equal(pinnedRefusalOutcomeFields("W", "R2", drift, digest)!.bytesSource, "none");
  // Malformed R2 evidence never closes a group (no vacuous provenance).
  assert.equal(pinnedRefusalOutcomeFields("W", "R2", { ...mixed, adjudicatedDraftBytes: "other" }, digest), null);
  assert.equal(pinnedRefusalOutcomeFields("W", "R2", mixed, undefined), null);
  assert.equal(pinnedRefusalOutcomeFields("", "R2", mixed, digest), null);

  const gateRef = gateRefusalOutcomeFields("W", "R2");
  assert.deepEqual(gateRef, { withdrawalDispositionId: "W", outcome: "refused", findingId: null, refusalRecordId: "R2", bytesSource: "content-addressed", observedSha256: null, pinnedVerdict: "eligible", pinnedVerdictCode: null });
  assert.equal(guards(gateRef!), true);
  assert.equal(gateRefusalOutcomeFields("W", ""), null);
  // The gate refusal and the applied outcome share outcome:"eligible"
  // pinned pairs but differ on outcome/refusal-vs-finding — the exact
  // discrimination v18 R5-C12-4 clause (2) requires.
  assert.equal(JSON.stringify(gateRef) === JSON.stringify(applied), false);
});

test("R5-C11-4 round-trip: built outcome bodies close the binding checkers on all three legs", () => {
  const f = gateFixture();
  // Leg 3 (gate): R2 from gateRefusalFields + outcome from the builder
  // must close checkReadjudicationRefusalBinding under eligible/null.
  const sibling = { ...f.target, id: "S", correctionOf: "T" };
  const collision = evaluateAppendLegality([f.target, f.closed], [f.target, f.closed, sibling], f.text, f.shaOf);
  const fields = gateRefusalFields(collision, f.text, f.shaOf, f.beforeR)!;
  const r2 = f.line({ id: "R2", kind: "audit-filing-intake-refusal", refusedActId: "A", ...fields });
  const outcome = f.line({ id: "O", kind: "audit-filing-readjudication-outcome", ...gateRefusalOutcomeFields("W", "R2") });
  const gateLog = [...f.beforeR, r2, outcome];
  assert.equal(checkReadjudicationRefusalBinding(gateLog, "W", "R2", "O", { verdict: "eligible", code: null }, f.shaOf), "gate");
  // A gate landing presented as a pinned verdict never passes — the
  // pinned/gate legs cannot be conflated at the checker.
  assert.equal(checkReadjudicationRefusalBinding(gateLog, "W", "R2", "O", { verdict: "refused", code: "correction-ambiguity" }, f.shaOf), null);
  // Leg 2 (pinned): the refusal binds P(W); builder outcome + refused
  // derived verdict closes as "pinned".
  const pinnedR2 = f.line({ id: "R2", kind: "audit-filing-intake-refusal", refusedActId: "A", diagnosticCode: "correction-bad-target", checkClass: "mixed", adjudicatedDraftBytes: f.text, spoolObserved: null, observedSha256: null, intakePrefixEndId: f.pinned.intakePrefixEndId, intakePrefixSha256: f.pinned.intakePrefixSha256 });
  const pinnedOutcome = f.line({ id: "O", kind: "audit-filing-readjudication-outcome", ...pinnedRefusalOutcomeFields("W", "R2", JSON.parse(pinnedR2), f.shaOf)! });
  assert.equal(checkReadjudicationRefusalBinding([...f.beforeR, pinnedR2, pinnedOutcome], "W", "R2", "O", { verdict: "refused", code: "correction-bad-target" }, f.shaOf), "pinned");
  // Leg 1 (applied): builder body closes the applied effect leg.
  const finding = f.line({ id: "T", kind: "audit-finding", ownerActRef: "A" });
  const appliedOutcome = f.line({ id: "O", kind: "audit-filing-readjudication-outcome", ...appliedOutcomeFields("W", "T")! });
  assert.equal(checkReadjudicationAppliedBinding([...f.beforeR, finding, appliedOutcome], "W", "T", "O"), true);
});

test("R5-C11-2 determinism: crash-recovery re-derivation reproduces gate, fields, and outcomes byte-identically", () => {
  const f = gateFixture();
  const sibling = { ...f.target, id: "S", correctionOf: "T" };
  const current = [f.target, f.closed, sibling];
  // Same inputs, fresh evaluation (post-crash re-run over re-read state):
  // decision, refusal fields, and built outcomes are identical.
  const g1 = evaluateAppendLegality([f.target, f.closed], current, f.text, f.shaOf);
  const g2 = evaluateAppendLegality([f.target, f.closed], current, f.text, f.shaOf);
  assert.deepEqual(g1, g2);
  const a = gateRefusalFields(g1, f.text, f.shaOf, f.beforeR);
  const b = gateRefusalFields(g2, f.text, f.shaOf, f.beforeR);
  assert.deepEqual(a, b);
  assert.equal(JSON.stringify(a) === JSON.stringify(b), true);
  const o1 = gateRefusalOutcomeFields("W", "R2");
  const o2 = gateRefusalOutcomeFields("W", "R2");
  assert.equal(JSON.stringify(o1) === JSON.stringify(o2), true);
  // Divergence direction: recovery that re-reads a DIFFERENT current
  // prefix re-derives a different decision — the gate is a pure function
  // of (pinned, current, bytes), never of call order or time.
  assert.deepEqual(evaluateAppendLegality([f.target, f.closed], [f.target, f.closed], f.text, f.shaOf), { status: "legal" });
});

// Characterization tests for the two terra round-1 MINOR folds
// (795553a): the gate's documented NON-duties are now pinned behavior,
// not aspirational prose. Both vectors are the auditor's executed
// probes; if a future edit re-diverges the JSDoc from behavior, these
// fail.
test("R5-C11-2 doc contract: forged prefixes are NOT detected — ordinary collision, caller validation mandatory", () => {
  const f = gateFixture();
  const sibling = { ...f.target, id: "S", correctionOf: "T" };
  // FORGED history: T reopened after its correction S landed — no
  // ordinary-intake run could have appended this prefix (a standing
  // sibling correction only lands over a target closed in the
  // rejected-refuted state, so ambiguity (spec priority 1) and
  // bad-target (priority 2) never co-occur on authentic history).
  const reopen = { kind: "audit-finding-update" as const, id: "U2", findingId: "T", to: "open" as const };
  const forged = [f.target, f.closed, sibling, reopen];
  // The gate does NOT detect or reject the forgery: it returns the
  // stage's own answer over the given prefix — bad-target, since the
  // final update leaves T open — as an ordinary collision (NOT a
  // refusal-status, NOT a throw, NOT a distinct fourth status).
  assert.deepEqual(evaluateAppendLegality([f.target, f.closed], forged, f.text, f.shaOf), { status: "collision", diagnostic: "correction-bad-target" });
  // And that answer IS mixedIntakeDiagnostic's answer over the same
  // prefix (single-authority by construction — the doc's mandate):
  assert.equal(mixedIntakeDiagnostic(forged, parseDraft(Buffer.from(f.text, "utf8")).header), "correction-bad-target");
});

test("R5-C11-2 doc contract: cure monotonicity holds only for true extensions — the helper verifies no extension relation", () => {
  const f = gateFixture();
  const cureAct = { kind: "owner-act" as const, id: "C", op: "residual-cure" };
  const cureText = f.text.replace('"cureActRef":null', '"cureActRef":"C"');
  const cureSha = sha(cureText);
  // FORGED non-extension: the pinned prefix contains the cure act,
  // the "current" prefix omits it (impossible if current were a
  // genuine append-only extension of pinned). The doc claim "can only
  // fire on the pinned leg" holds ONLY under extension; the helper
  // accepts arbitrary arrays, so the collision fires here.
  assert.deepEqual(evaluateAppendLegality([f.target, f.closed, cureAct], [f.target, f.closed], cureText, cureSha), { status: "collision", diagnostic: "cure-unknown-act" });
  // Genuine extension: the cure resolves in every extension, so the
  // collision is unreachable on authentic history.
  assert.deepEqual(evaluateAppendLegality([f.target, f.closed, cureAct], [f.target, f.closed, cureAct, { kind: "unrelated", id: "X" }], cureText, cureSha), { status: "legal" });
});
