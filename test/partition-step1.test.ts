/**
 * G5 step 1 — the partition seam tests (mapping "Implementation
 * order inside G5", step 1 closure set):
 *  - GR-a vectors on BOTH intake paths (owner header + auditor
 *    envelope): the opaque string[] carry is closed — absolute
 *    paths, `..` segments, globs, and empty anchors refuse; valid
 *    entries and the legal empty array (§14.14.3 unscoped) admit;
 *  - the widened originRef shape pin (C2-F1/C7-F2): the DIRECT
 *    2-key form admits, the 3-key DEFERRED form with viaDeferralId
 *    REQUIRED non-null ULID admits, `viaDeferralId:null` refuses,
 *    a 4-key originRef refuses;
 *  - the minimal active-tail lineage validator (C3-F2): filing-
 *    with-viaDeferralId admitted, refusal-with-viaDeferralId
 *    admitted, non-tail citation refused in both shapes;
 *  - the drain producer (C4-F1/C4-F3): `audit-filing-deferral-
 *    refusal` constructed with the chain tail it drained, the
 *    crash-atomic protocol's commit point + the C6-F1 class
 *    vectors (deferred malformed ⇒ refusal + derived filing;
 *    deferred policy ⇒ refusal + deterministic derived filing;
 *    transport NEVER produces the ninth kind).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { isUlid, type Repro } from "../src/findings/records.js";
import {
  validateOriginRefShape,
  derivedFindingIdFor,
  deferralRefusalClassOf,
  truncateToUlid,
  type AuditFilingDeferralRefusal,
} from "../src/findings/records.js";
import {
  validateScopeRef,
  validateScopeRefs,
  canonicalPath,
  pathOverlap,
  canonicalUnion,
  intersectAuthority,
} from "../src/partition/scope.js";
import {
  resolveChain,
  validateActiveTailCitation,
  validateDeferralViewIntegrity,
  type DeferralChainEntry,
} from "../src/partition/deferral.js";
import {
  DRAFT_MAGIC,
  IntakeInputError,
  admitAuditorFinding,
  intakeFiling,
  spoolDraft,
  auditorEnvelopeFails,
  deferralRefusalWireFails,
  produceDeferralRefusal,
  buildDerivedFilingSeed,
  knowsIntakeSchemaVersion,
  type DeferralRefusalDrainInput,
  type PrefixRecord,
} from "../src/findings/intake.js";

/* ================= fixtures ================= */

const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
const tmp = () => mkdtempSync(path.join(os.tmpdir(), "g5step1-"));
const PASS_GATE = () => ({ pass: true } as const);
const gJournal = (dir: string) => path.join(dir, "g.jsonl");
const NO_REPRO: Repro = { kind: "none", command: "", preFixObserved: "", postFixExpected: "" };
const PRODUCER = { endpoint: "ep", model: "m", sessionId: "s" };

/** A conforming 26-char ULID (first char 0–7). */
const U = (seed: string): string => {
  const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  let s = "";
  let h = 0;
  for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  for (let i = 0; i < 26; i++) {
    h = (h * 1103515245 + 12345 + i) >>> 0;
    s += alphabet[h % 32];
  }
  return "0" + s.slice(1);
};

/* ================= GR-a: scope.ts unit vectors ================= */

test("gr-a-scope-shape: valid entries admit; absolute/dotdot/glob/empty refuse with the pinned code", () => {
  assert.equal(validateScopeRef("src/x.ts"), null);
  assert.equal(validateScopeRef("src/x.ts#L12-L40"), null);
  assert.equal(validateScopeRef("a..b.ts"), null, "'a..b' is a file name, not a dotdot segment");
  assert.equal(validateScopeRef("./rel/path.ts"), null);
  assert.equal(validateScopeRef("/abs/path.ts"), "absolute-path");
  assert.equal(validateScopeRef("C:\\win\\abs.ts"), "absolute-path");
  assert.equal(validateScopeRef("../escape.ts"), "dotdot-segment");
  assert.equal(validateScopeRef("src/../../escape.ts"), "dotdot-segment");
  assert.equal(validateScopeRef("src/*.ts"), "glob-character");
  assert.equal(validateScopeRef("src/a?b.ts"), "glob-character");
  assert.equal(validateScopeRef("src/[ab].ts"), "glob-character");
  assert.equal(validateScopeRef("src/x.ts#"), "empty-anchor");
  assert.equal(validateScopeRef(""), "empty-entry");
  assert.equal(validateScopeRef(7 as unknown as string), "not-a-string");
});

test("gr-a-scope-refs-array: the empty array is the LEGAL unscoped marker; the first offender reports index+code", () => {
  const ok = validateScopeRefs([]);
  assert.equal(ok.ok, true, "§14.14.3: [] = unscoped (legal, conservative)");
  const bad = validateScopeRefs(["src/a.ts", "/abs", "b/*.ts"]);
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.deepEqual([bad.error.index, bad.error.code], [1, "absolute-path"]);
  const notArr = validateScopeRefs("src/a.ts");
  assert.equal(notArr.ok, false);
});

test("gr-a-canonical: anchors stripped, '.' removed, duplicate slashes collapsed, case preserved", () => {
  assert.equal(canonicalPath("src//x.ts#L1"), "src/x.ts");
  assert.equal(canonicalPath("./src/./x.ts"), "src/x.ts");
  assert.equal(canonicalPath("Src/x.ts"), "Src/x.ts");
});

// G5P-R9-2 fix (audit round-9 F2): §14.12.3 mandates NFC before any
// comparison ("run on BOTH operands" — intake.ts:156), but
// canonicalPath shipped without it (probe9: an NFD scope entry
// intersected ok:true against an NFC deny — the fail-closed deny was
// bypassed by spelling — and pathOverlap(NFD, NFC) = false split one
// file's work into two groups). macOS checkouts are NFD, git trees
// usually NFC. This pins the fold at the comparison basis.
test("G5P-R9-2: canonicalPath/pathOverlap/intersectAuthority fold NFD and NFC spellings — a deny is never bypassed by spelling", () => {
  const nfd = "docs/secré.ts".normalize("NFD"); // decomposed form
  const nfc = "docs/secré.ts"; // composed form
  assert.notEqual(nfd, nfc, "fixture: the two spellings are distinct code sequences");
  assert.equal(canonicalPath(nfd), canonicalPath(nfc), "canonicalizer NFC-normalizes both spellings to one canonical path");
  assert.equal(canonicalPath(nfd), nfc, "the canonical form is the NFC spelling");
  assert.equal(pathOverlap(nfd, nfc), true, "NFD and NFC spellings of the SAME file overlap (was false ⇒ duplicate work groups)");
  // the probe9 vector: NFD scope entry, NFC deny prefix — fail closed.
  const res = intersectAuthority(
    { wildcard: false, paths: [canonicalPath(nfd)] },
    { allow: ["docs"], deny: ["docs/secré.ts"] },
  );
  assert.deepEqual(res, { ok: false, unauthorized: ["docs/secré.ts"], excluded: [] }, "the denied file is refused regardless of the entry's spelling");
  // the inverse direction: an NFD-spelled deny catches the NFC scope entry.
  const res2 = intersectAuthority(
    { wildcard: false, paths: [canonicalPath(nfc)] },
    { allow: ["docs"], deny: [nfd] },
  );
  assert.equal(res2.ok === false, true, "an NFD deny denies the NFC scope entry too (both operands normalize)");
  // mixed spellings of one entry fold to ONE union member (duplicate-key folding).
  const u = canonicalUnion([[nfd, nfc]]);
  assert.deepEqual([...u.paths], [nfc], "NFD and NFC entries of one path are ONE union member, not two");
});

test("gr-a-overlap: file-granular prefix containment both directions; sibling names never overlap", () => {
  assert.equal(pathOverlap("src", "src/x.ts"), true, "directory covers the file");
  assert.equal(pathOverlap("src/x.ts", "src"), true, "containment is symmetric");
  assert.equal(pathOverlap("src/x.ts#a", "src/x.ts#b"), true, "same file, ANY anchors overlap (O-G5-2)");
  assert.equal(pathOverlap("src/x.ts", "src/y.ts"), false);
  assert.equal(pathOverlap("srcx", "src/y.ts"), false, "prefix must be a PATH prefix, not a string prefix");
});

test("gr-a-union: any unscoped contributor ⇒ wildcard ['*']; else canonical sorted de-dup", () => {
  const w = canonicalUnion([["src/a.ts"], []]);
  assert.deepEqual([w.wildcard, [...w.paths]], [true, ["*"]]);
  const c = canonicalUnion([["src/b.ts#x", "./src//b.ts"], ["src/a.ts"]]);
  assert.deepEqual([c.wildcard, [...c.paths]], [false, ["src/a.ts", "src/b.ts"]]);
});

test("gr-d-intersect: wildcard scope intersects TO the authority (never a whole-repo grant); unauthorized entries reported", () => {
  const wild = intersectAuthority({ wildcard: true, paths: ["*"] }, { allow: ["src/**".replace("/**", ""), "docs"], deny: [] });
  assert.deepEqual(wild, { ok: true, effective: ["docs", "src"], excluded: [] });
  const inter = intersectAuthority(
    { wildcard: false, paths: ["src/a.ts", "secrets/b.md"] },
    { allow: ["src"], deny: ["legacy"] },
  );
  assert.deepEqual(inter, { ok: false, unauthorized: ["secrets/b.md"], excluded: [] });
  // a deny INSIDE a scope entry fails closed (no silent narrowing):
  const denied = intersectAuthority(
    { wildcard: false, paths: ["src"] },
    { allow: ["src"], deny: ["src/secret.ts"] },
  );
  assert.deepEqual(denied, { ok: false, unauthorized: ["src"], excluded: [] });
});

test("gr-d-intersect F1 (audit cycle 1): a deny NESTED inside a wildcard-scope allow NEVER survives as a grant — the prefix is dropped whole and reported excluded", () => {
  // The CRITICAL vector: allow "src", deny "src/secret.ts". The
  // old code returned effective:["src"] (the nested deny silently
  // dropped ⇒ the denied subtree was granted). Fail-closed shape:
  // "src" is EXCLUDED (its subtree contains a denied region), the
  // untouched allow survives.
  const nested = intersectAuthority(
    { wildcard: true, paths: ["*"] },
    { allow: ["src", "docs"], deny: ["src/secret.ts"] },
  );
  assert.deepEqual(nested, { ok: true, effective: ["docs"], excluded: ["src"] });
  // deny EXACTLY equal to an allow prefix: also excluded (full
  // overlap, nothing left to grant).
  assert.deepEqual(
    intersectAuthority({ wildcard: true, paths: ["*"] }, { allow: ["src"], deny: ["src"] }),
    { ok: true, effective: [], excluded: ["src"] },
  );
  // "*" with ANY deny: the maximal nested case — nothing survives.
  assert.deepEqual(
    intersectAuthority({ wildcard: true, paths: ["*"] }, { allow: ["*"], deny: ["secret"] }),
    { ok: true, effective: [], excluded: ["*"] },
  );
  // "*" with no deny passes through whole:
  assert.deepEqual(
    intersectAuthority({ wildcard: true, paths: ["*"] }, { allow: ["*"], deny: [] }),
    { ok: true, effective: ["*"], excluded: [] },
  );
  // a deny DISJOINT from every allow never narrows:
  assert.deepEqual(
    intersectAuthority({ wildcard: true, paths: ["*"] }, { allow: ["src"], deny: ["other"] }),
    { ok: true, effective: ["src"], excluded: [] },
  );
});

/* ================= GR-a: the intake seam, BOTH paths ================= */

function baseHeader(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    route: "code-fix",
    surface: "code",
    severity: "major",
    verdictBasis: "repro",
    claim: "parser drops trailing token",
    correctionOf: null,
    cureActRef: null,
    scopeRefs: ["src/x.ts#L1"],
    evidenceRefs: ["sess-1"],
    repro: { kind: "probe", command: "node probe.js", preFixObserved: "obs", postFixExpected: "fixed" },
    affectedNorm: null,
    ...over,
  };
}
const draftBytes = (header: Record<string, unknown>): Buffer =>
  Buffer.from(`${DRAFT_MAGIC}\n${JSON.stringify(header)}\nfull prose evidence`, "utf8");

function payloadFor(bytes: Buffer): { findingDraftRef: string; draftSha256: string; claim: string; cycle: number; taskId: null; cureActRef: null } {
  return { findingDraftRef: "drafts/live.md", draftSha256: sha(bytes), claim: "parser drops trailing token", cycle: 3, taskId: null, cureActRef: null };
}
const filingAct = (payload: Parameters<typeof intakeFiling>[0]["act"] extends infer _ ? any : never) => payload;

test("gr-a-owner-header: valid scopeRefs admit; absolute/'..'/glob scopeRefs refuse owner-filing-mapping", () => {
  const dir = tmp();
  try {
    const run = (scopeRefs: unknown) => {
      const bytes = draftBytes(baseHeader({ scopeRefs }));
      spoolDraft(dir, bytes); // §14.10.3 spool admission: intake reads ONLY the content-addressed entry
      return intakeFiling({
        episodeDir: dir, episodeId: "ep-1", prefix: [] as PrefixRecord[], prefixLines: [],
        normGate: PASS_GATE, gateJournalPath: gJournal(dir),
        act: {
          schema: "tre-supervisor/1", id: "01ACT0000000000000000000AA", ts: 1, episodeId: "ep-1",
          kind: "owner-act", op: "audit-filing", payload: payloadFor(bytes),
          payloadDigest: sha("x"), channel: "tty:dev", sessionRef: null, effectRecordIds: [],
        },
        producer: PRODUCER, existingIds: new Set<string>(), now: 9,
      });
    };
    assert.equal(run(["src/x.ts#L1"]).status, "applied");
    assert.equal(run([]).status, "applied", "the unscoped [] admits (§14.14.3)");
    for (const bad of [["/abs/x.ts"], ["../escape.ts"], ["src/*.ts"], ["src/x.ts#"], [""]]) {
      const res = run(bad);
      assert.equal(res.status, "refused", `scopeRefs ${JSON.stringify(bad)} must refuse`);
      if (res.status === "refused") assert.equal(res.refusal.diagnosticCode, "owner-filing-mapping");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const audCandidate = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  schema: "tre-supervisor/1",
  ts: 1,
  episodeId: "ep-1",
  taskId: null,
  kind: "audit-finding",
  cycle: 1,
  origin: "auditor",
  producer: PRODUCER,
  ownerActRef: null,
  originRef: { origin: "intake", receiptId: "r" },
  correctionOf: null,
  route: "human-review",
  surface: "spec",
  severity: "minor",
  verdictBasis: "opinion",
  claim: "c",
  scopeRefs: [],
  repro: NO_REPRO,
  evidenceRefs: ["e"],
  cureActRef: null,
  affectedNorm: null,
  ...over,
});

test("gr-a-auditor-envelope: the SAME scope validation on the auditor path (parity flip, mapping intake-seam finding 3)", () => {
  assert.deepEqual(auditorEnvelopeFails(audCandidate({ scopeRefs: ["src/a.ts#x"] }), { episodeId: "ep-1", taskId: null }), []);
  for (const bad of [["/abs"], ["a/../../b"], ["*"], ["x#"], [""]]) {
    const fails = auditorEnvelopeFails(audCandidate({ scopeRefs: bad }), { episodeId: "ep-1", taskId: null });
    assert.ok(fails.includes("scopeRefs"), `scopeRefs ${JSON.stringify(bad)} must fail the envelope`);
  }
});

/* ================= the widened originRef shape pin (C2-F1/C7-F2) ===== */

test("origin-ref-shape: DIRECT 2-key admits; 3-key DEFERRED with non-null ULID viaDeferralId admits", () => {
  assert.equal(validateOriginRefShape({ origin: "intake", receiptId: "r-1" }), true);
  assert.equal(validateOriginRefShape({ origin: "intake", receiptId: "r-1", viaDeferralId: U("d1") }), true);
  assert.equal(validateOriginRefShape({ origin: "supervisor-derived", fromRefusalId: U("f1") }), true);
});

test("origin-ref-shape: 3-key viaDeferralId null/empty/non-ULID refuses (C7-F2); 4-key refuses; explicit-undefined key refuses", () => {
  assert.equal(validateOriginRefShape({ origin: "intake", receiptId: "r-1", viaDeferralId: null }), false, "C7-F2: null in the 3-key form is REFUSED");
  assert.equal(validateOriginRefShape({ origin: "intake", receiptId: "r-1", viaDeferralId: "" }), false);
  assert.equal(validateOriginRefShape({ origin: "intake", receiptId: "r-1", viaDeferralId: "not-a-ulid" }), false);
  assert.equal(validateOriginRefShape({ origin: "intake", receiptId: "r-1", viaDeferralId: undefined }), false, "the KEY present (even undefined) is not the closed 2-key form");
  assert.equal(
    validateOriginRefShape({ origin: "intake", receiptId: "r-1", viaDeferralId: U("d1"), extra: 1 }),
    false,
    "4-key originRef refuses (the g1s3-c1 smuggling pin)",
  );
  assert.equal(validateOriginRefShape({ origin: "owner", receiptId: "r" }), false);
  assert.equal(validateOriginRefShape(null), false);
});

test("origin-ref-auditor-admission: a 3-key deferred filing admits end-to-end; the 4-key and null forms throw", () => {
  const dir = tmp();
  try {
    const adm = (originRef: unknown) =>
      admitAuditorFinding(
        dir,
        {
          episodeId: "ep-1", taskId: null, receiptId: "r",
          candidate: audCandidate({ originRef }) as never,
          now: 1,
        },
        { takenIds: new Set<string>(), artifactBytes: Buffer.from("prose"), normGate: PASS_GATE, journalPath: path.join(dir, "j") },
      );
    const deferred = { origin: "intake", receiptId: "r", viaDeferralId: U("d1") };
    const res = adm(deferred);
    assert.equal(res.status, "admitted", "a deferred filing (3-key, tail citation validated upstream) admits");
    if (res.status === "admitted" && res.finding.originRef !== null && "viaDeferralId" in res.finding.originRef) {
      assert.equal(res.finding.originRef.viaDeferralId, U("d1"), "the lineage field survives into the durable record");
    }
    assert.throws(() => adm({ origin: "intake", receiptId: "r", viaDeferralId: null }), IntakeInputError);
    assert.throws(() => adm({ origin: "intake", receiptId: "r", viaDeferralId: U("d1"), extra: 1 }), IntakeInputError);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/* ================= C3-F2: the active-tail lineage validator =========== */

const D1 = U("def1");
const D2 = U("def2");
const D3 = U("def3");

const chainOf = (...spec: { id: string; deferralOf: string | null; submissionId?: string; receiptId?: string; episodeId?: string }[]): DeferralChainEntry[] =>
  spec.map((s) => ({
    id: s.id,
    receiptId: s.receiptId ?? "rcpt-1",
    submissionId: s.submissionId ?? "sub-1",
    deferralOf: s.deferralOf,
    episodeId: s.episodeId ?? "ep-1",
  }));

test("gr-l-tail-minimal (C3-F2): single-link chain — the citation of the only deferral is the tail", () => {
  const chain = chainOf({ id: D1, deferralOf: null });
  const r = validateActiveTailCitation({ episodeId: "ep-1", submissionId: "sub-1", receiptId: "rcpt-1", viaDeferralId: D1 }, chain);
  assert.equal(r.ok, true);
});

test("gr-l-tail-minimal: re-deferral — the SUCCESSOR is the tail; citing the predecessor is stale lineage", () => {
  const chain = chainOf({ id: D1, deferralOf: null }, { id: D2, deferralOf: D1 });
  const good = validateActiveTailCitation({ episodeId: "ep-1", submissionId: "sub-1", receiptId: "rcpt-1", viaDeferralId: D2 }, chain);
  assert.equal(good.ok, true, "the tail citation admits (both shapes feed this one validator)");
  const stale = validateActiveTailCitation({ episodeId: "ep-1", submissionId: "sub-1", receiptId: "rcpt-1", viaDeferralId: D1 }, chain);
  assert.deepEqual(stale, { ok: false, reason: "not-tail" }, "non-tail citation refused (schema:11184)");
});

test("gr-l-tail-minimal: citation of a missing id / foreign submission / drifting receipt refuses", () => {
  const chain = chainOf({ id: D1, deferralOf: null }, { id: D2, deferralOf: D1 });
  assert.deepEqual(validateActiveTailCitation({ episodeId: "ep-1", submissionId: "sub-1", receiptId: "rcpt-1", viaDeferralId: "D9" }, chain), { ok: false, reason: "no-such-deferral" });
  assert.deepEqual(validateActiveTailCitation({ episodeId: "ep-1", submissionId: "sub-OTHER", receiptId: "rcpt-1", viaDeferralId: D2 }, chain), { ok: false, reason: "submission-mismatch" });
  assert.deepEqual(validateActiveTailCitation({ episodeId: "ep-1", submissionId: "sub-1", receiptId: "rcpt-WRONG", viaDeferralId: D2 }, chain), { ok: false, reason: "receipt-mismatch" }, "receipt-to-filing lineage checkable end to end");
});

test("gr-l-tail-minimal: a branched chain (two deferrals, same deferralOf) has NO derivable tail — fail closed", () => {
  const chain = chainOf({ id: D1, deferralOf: null }, { id: D2, deferralOf: D1 }, { id: D3, deferralOf: D1 });
  assert.deepEqual(validateActiveTailCitation({ episodeId: "ep-1", submissionId: "sub-1", receiptId: "rcpt-1", viaDeferralId: D2 }, chain), { ok: false, reason: "deferral-branch" });
});

test("gr-l-tail-minimal: a broken chain (non-first null / missing predecessor) refuses", () => {
  assert.deepEqual(resolveChain(chainOf({ id: D2, deferralOf: D1 }), "sub-1"), { ok: false, reason: "chain-broken" }, "orphan successor (predecessor absent from the view)");
  assert.deepEqual(resolveChain(chainOf({ id: D1, deferralOf: null }, { id: D2, deferralOf: null }), "sub-1"), { ok: false, reason: "chain-broken" }, "two roots");
});

test("def-cycle2 P-M (audit cycle 2): a duplicate deferral id ANYWHERE in the view refuses every citation — even a correct one over the shadowed record", () => {
  // Cross-submission duplicate: subA's d1 and subB's d2 share one id.
  // Pre-fix, find() hit subA's d1 for EVERY citation, so citing subB's
  // genuine tail returned "submission-mismatch" (misleading) while
  // citing subA's d1 ADMITTED over a corrupt view. Both directions now
  // fail closed with the dedicated reason.
  const forked = chainOf({ id: D1, deferralOf: null }, { id: D1, deferralOf: null, submissionId: "sub-B" });
  assert.deepEqual(validateActiveTailCitation({ episodeId: "ep-1", submissionId: "sub-1", receiptId: "rcpt-1", viaDeferralId: D1 }, forked), { ok: false, reason: "duplicate-entry-id" }, "the shadowing view never adjudicates");
  assert.deepEqual(validateActiveTailCitation({ episodeId: "ep-1", submissionId: "sub-B", receiptId: "rcpt-1", viaDeferralId: D1 }, forked), { ok: false, reason: "duplicate-entry-id" }, "the shadowed citation fails CLOSED, not with a misleading mismatch");
  assert.deepEqual(resolveChain(forked, "sub-1"), { ok: false, reason: "duplicate-entry-id" }, "resolveChain screens the FULL view, not just the filtered members");
  // The report form (the validatePrefixIntegrity precedent): counts
  // and first-appearance order across submissions.
  const dup = chainOf({ id: D1, deferralOf: null }, { id: "D9", deferralOf: null, submissionId: "sub-B" }, { id: "D9", deferralOf: "D9x", submissionId: "sub-B" }, { id: D1, deferralOf: "D1", submissionId: "sub-C" });
  const rep = validateDeferralViewIntegrity(dup);
  assert.equal(rep.ok, false);
  if (rep.ok === false) {
    assert.equal(rep.errors.length, 2);
    assert.ok(rep.errors[0]!.includes(`"${D1}"`) && rep.errors[0]!.includes("2 times"));
    assert.ok(rep.errors[1]!.includes('"D9"') && rep.errors[1]!.includes("2 times"));
  }
  assert.deepEqual(validateDeferralViewIntegrity(chainOf({ id: D1, deferralOf: null }, { id: D2, deferralOf: D1 })), { ok: true }, "a clean view reports ok");
});

test("def-cycle3 F1/F2 (audit of daee2af): the ONE-EPISODE rule is ENFORCED, not assumed — a cross-episode splice refuses in both entry points", () => {
  // F1 (medium): pre-fix the view carried no episodeId at all, so a
  // splice of SAME-submission records from TWO episodes derived a
  // tail from foreign-episode lineage (the "producer slices per
  // episode" claim was tested by nothing — the old P-J fixture had
  // no episode fields at all). Now the view carries each record's
  // episodeId (wire Envelope) and both entry points refuse a view
  // spanning two episodes, in either check order.
  const spliced: DeferralChainEntry[] = [
    { id: D1, episodeId: "ep-1", receiptId: "rcpt-1", submissionId: "sub-1", deferralOf: null },
    { id: D2, episodeId: "ep-2", receiptId: "rcpt-1", submissionId: "sub-1", deferralOf: D1 },
  ];
  assert.deepEqual(
    validateActiveTailCitation({ episodeId: "ep-1", submissionId: "sub-1", receiptId: "rcpt-1", viaDeferralId: D2 }, spliced),
    { ok: false, reason: "mixed-episode" },
    "a tail built across two episodes never adjudicates",
  );
  assert.deepEqual(resolveChain(spliced, "sub-1"), { ok: false, reason: "mixed-episode" }, "resolveChain enforces it too");
  // The CITING record's episode is bound: a clean single-episode
  // view cited from ANOTHER episode is the same structural lie.
  const clean = chainOf({ id: D1, deferralOf: null }, { id: D2, deferralOf: D1 });
  assert.deepEqual(
    validateActiveTailCitation({ episodeId: "ep-OTHER", submissionId: "sub-1", receiptId: "rcpt-1", viaDeferralId: D2 }, clean),
    { ok: false, reason: "mixed-episode" },
    "a terminal record in ep-OTHER cannot cite ep-1's chain",
  );
  // Positive controls: same-episode citation still admits; the empty
  // view (no chain to cross) keeps its own failure modes.
  assert.equal(validateActiveTailCitation({ episodeId: "ep-1", submissionId: "sub-1", receiptId: "rcpt-1", viaDeferralId: D2 }, clean).ok, true);
  assert.equal(validateDeferralViewIntegrity(spliced).ok, false, "the report form flags the splice");
  assert.equal(validateDeferralViewIntegrity(clean).ok, true);
  // Producer boundary (input.episodeId binds the drained episode):
  // draining episode ep-2 over an ep-1 chain refuses, produces nothing.
  const res = produceDeferralRefusal(
    drainInput("unused", { episodeId: "ep-2", chain: clean }),
    { takenIds: new Set<string>() },
  );
  assert.deepEqual(res, { status: "tail-invalid", reason: "mixed-episode" }, "no refusal record on foreign-episode lineage");
});

test("def-cycle3 d1f audit F1: episode fields are CHECKED at runtime — malformed views refuse, never sail through on `undefined === undefined`", () => {
  // The TYPE requires episodeId, but types do not police plain JS
  // objects. Pre-fix (d1fdae8): a one-entry view and a citation both
  // MISSING episodeId admitted (undefined === undefined), and the
  // first-entry sentinel in spansMultipleEpisodes swallowed an
  // episode-less head, so [no-episode, ep] resolved a tail.
  const noEp: Omit<DeferralChainEntry, "episodeId"> = { id: D1, receiptId: "rcpt-1", submissionId: "sub-1", deferralOf: null };
  const asEntry = (v: unknown) => v as DeferralChainEntry;

  // Citation missing / blank episodeId ⇒ invalid-episode (was admit).
  const view = chainOf({ id: D1, deferralOf: null });
  assert.deepEqual(
    validateActiveTailCitation({ submissionId: "sub-1", receiptId: "rcpt-1", viaDeferralId: D1 } as unknown as Parameters<typeof validateActiveTailCitation>[0], view),
    { ok: false, reason: "invalid-episode" },
    "a citation with no episodeId never compares undefined === undefined",
  );
  assert.deepEqual(
    validateActiveTailCitation({ episodeId: "", submissionId: "sub-1", receiptId: "rcpt-1", viaDeferralId: D1 }, view),
    { ok: false, reason: "invalid-episode" },
    "a blank episodeId is not a real episode",
  );
  // Entry missing / blank episodeId ⇒ invalid-episode in BOTH entry
  // points (was: single-entry admit; head-less sentinel bypass).
  const headless = [asEntry(noEp), ...chainOf({ id: D2, deferralOf: D1 })];
  assert.deepEqual(
    validateActiveTailCitation({ episodeId: "ep-1", submissionId: "sub-1", receiptId: "rcpt-1", viaDeferralId: D2 }, headless),
    { ok: false, reason: "invalid-episode" },
  );
  assert.deepEqual(resolveChain(headless, "sub-1"), { ok: false, reason: "invalid-episode" }, "the sentinel-swallowed head no longer resolves a tail");
  const blanked = chainOf({ id: D1, deferralOf: null }).map((e, i) => (i === 0 ? { ...e, episodeId: "" } : e));
  assert.deepEqual(resolveChain(blanked, "sub-1"), { ok: false, reason: "invalid-episode" });
  // Cycle-4 audit of d978bb9, F1: BLANK means blank — a
  // whitespace-only episodeId admitted pre-fix (length>0 passed).
  const wsEntry = chainOf({ id: D1, deferralOf: null }).map((e) => ({ ...e, episodeId: "   " }));
  const wsCitation = { episodeId: "\t\n", submissionId: "sub-1", receiptId: "rcpt-1", viaDeferralId: D1 };
  assert.deepEqual(resolveChain(wsEntry, "sub-1"), { ok: false, reason: "invalid-episode" }, "a whitespace-only entry episode refuses");
  const validCitation = { ...wsCitation, episodeId: "ep-1" };
  assert.deepEqual(validateActiveTailCitation(wsCitation, view), { ok: false, reason: "invalid-episode" }, "a whitespace-only citation refuses even with a valid view");
  assert.deepEqual(validateActiveTailCitation(validCitation, wsEntry), { ok: false, reason: "invalid-episode" }, "a whitespace-only entry refuses even with a valid citation");
  assert.deepEqual(validateActiveTailCitation({ ...wsCitation, episodeId: "   " }, wsEntry), { ok: false, reason: "invalid-episode" }, "identical whitespace on both sides previously admitted; now it refuses");
  assert.equal(validateDeferralViewIntegrity(wsEntry).ok, false, "the report agrees on whitespace-only views");
  // Cycle-4 audit of d978bb9, F2: the ORIGINAL d1fdae8 bypass
  // asserted directly — citation AND entry both missing episodeId
  // in the SAME call (pre-fix: undefined === undefined admitted).
  const naked = [asEntry({ ...noEp })];
  assert.deepEqual(
    validateActiveTailCitation({ submissionId: "sub-1", receiptId: "rcpt-1", viaDeferralId: D1 } as unknown as Parameters<typeof validateActiveTailCitation>[0], naked),
    { ok: false, reason: "invalid-episode" },
    "both-sides-missing in one call refuses (the original bypass, asserted end to end)",
  );
  // Malformed MIDDLE entry (the earlier suite only pinned a missing
  // head and a single blank entry — coverage the audit called out).
  // Built WITHOUT the chainOf spread: chainOf defaults episodeId,
  // so spreading over it would silently repair the defect.
  const midBroken = [
    chainOf({ id: D1, deferralOf: null })[0]!,
    asEntry({ id: D2, receiptId: "rcpt-1", submissionId: "sub-1", deferralOf: D1 }),
    chainOf({ id: U("def3"), deferralOf: D2 })[0]!,
  ];
  assert.deepEqual(resolveChain(midBroken, "sub-1"), { ok: false, reason: "invalid-episode" }, "an episode-less member in the MIDDLE refuses too");
  assert.deepEqual(
    validateActiveTailCitation({ episodeId: "ep-1", submissionId: "sub-1", receiptId: "rcpt-1", viaDeferralId: U("def3") }, midBroken),
    { ok: false, reason: "invalid-episode" },
  );
  // Report/enforcement AGREE (pre-fix the report could cry "2
  // episodes (, ep)" while resolveChain admitted the same view).
  assert.equal(validateDeferralViewIntegrity(headless).ok, false, "the report flags what the entry points refuse");
  assert.match((validateDeferralViewIntegrity(headless) as { errors: string[] }).errors.join(" "), /episodeId/);
  assert.equal(validateDeferralViewIntegrity(view).ok, true, "a clean view still reports ok");
  // Positive controls: full-shape citation and view still admit.
  assert.equal(validateActiveTailCitation({ episodeId: "ep-1", submissionId: "sub-1", receiptId: "rcpt-1", viaDeferralId: D1 }, view).ok, true);
});

test("def-cycle3 d1f audit F2 (pin): the one-episode rule is WHOLE-VIEW — unrelated chains from different episodes refuse too", () => {
  // Not a bug fix, a CONTRACT PIN: sub-A's clean chain in ep-1 and
  // sub-B's clean chain in ep-2 are individually valid, but the
  // VIEW spans two episodes and refuses wholesale. Availability cost
  // accepted (fail-closed, cheap, producers hand one episode's
  // slice); a per-chain scoping change must edit this test on
  // purpose, never by accident.
  const twoSubs = [
    ...chainOf({ id: D1, deferralOf: null }, { id: D2, deferralOf: D1 }),
    ...chainOf({ id: U("defB1"), deferralOf: null, submissionId: "sub-B", episodeId: "ep-2" }),
  ];
  assert.deepEqual(resolveChain(twoSubs, "sub-1"), { ok: false, reason: "mixed-episode" }, "sub-1's clean chain refuses because the VIEW is mixed");
  assert.deepEqual(resolveChain(twoSubs, "sub-B"), { ok: false, reason: "mixed-episode" });
  assert.deepEqual(
    validateActiveTailCitation({ episodeId: "ep-1", submissionId: "sub-1", receiptId: "rcpt-1", viaDeferralId: D2 }, twoSubs),
    { ok: false, reason: "mixed-episode" },
  );
  assert.equal(validateDeferralViewIntegrity(twoSubs).ok, false);
  // Per-episode slices of the SAME data admit — the contract is
  // "hand one episode's slice", exactly as documented.
  const ep1Slice = twoSubs.filter((e) => e.episodeId === "ep-1");
  assert.equal(resolveChain(ep1Slice, "sub-1").ok, true);
  assert.equal(validateActiveTailCitation({ episodeId: "ep-1", submissionId: "sub-1", receiptId: "rcpt-1", viaDeferralId: D2 }, ep1Slice).ok, true);
});

/* ================= C4-F1: the drain producer + class vectors ========== */

function drainInput(dirUnused: string, over: Partial<DeferralRefusalDrainInput> = {}): DeferralRefusalDrainInput {
  void dirUnused;
  return {
    episodeId: "ep-1",
    submissionId: "sub-1",
    receiptId: "rcpt-1",
    diagnosticCode: "malformed-input",
    rawLineBytes: Buffer.from('{"claim":"x"}', "utf8"),
    intakeError: { message: "missing required field 'evidenceRefs'", code: "schema-violation" },
    now: 42,
    chain: chainOf({ id: D1, deferralOf: null }),
    ...over,
  };
}

test("c4-f1-producer: a deferred MALFORMED drain produces the ninth kind with the chain tail + the schema:6729 derived id", () => {
  const dir = tmp();
  try {
    const res = produceDeferralRefusal(drainInput(dir), { takenIds: new Set<string>() });
    assert.equal(res.status, "produced");
    if (res.status !== "produced") return;
    const rec = res.refusal;
    assert.equal(rec.kind, "audit-filing-deferral-refusal");
    assert.deepEqual(rec.originRef, { origin: "intake", receiptId: "rcpt-1", viaDeferralId: D1 }, "the lineage cites the ACTIVE tail the drain read");
    assert.equal(rec.derivedFindingId, derivedFindingIdFor(rec.id), "the ONE identity formula");
    assert.equal(rec.rawBlobRef, `submissions/${sha('{"claim":"x"}')}.json`, "hash domain = the EXACT received line");
    assert.equal(deferralRefusalClassOf(rec), "parse-or-schema");
    assert.equal(deferralRefusalWireFails(rec, Buffer.from('{"claim":"x"}', "utf8")).length, 0);
    // crash-atomic protocol: the derived filing seed re-derives from
    // the durable refusal ALONE:
    const seed = buildDerivedFilingSeed(rec);
    assert.equal(seed.id, rec.derivedFindingId);
    assert.deepEqual(seed.originRef, { origin: "supervisor-derived", fromRefusalId: rec.id });
    assert.ok(isUlid(seed.id));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("c6-f1-class: a deferred POLICY drain produces refusal + deterministic derived filing, both classes drain (the three-class table applies unchanged)", () => {
  const payload = {
    findingRef: "findings/01X000000000000000000000AA",
    claim: "norm gate refused a ratified claim",
    severity: "major" as const,
    route: "code-fix" as const,
    surface: "code" as const,
    scopeRefs: ["src/x.ts"],
    affectedNorm: { doc: "docs/11", anchor: "14.14.3" },
    evidenceRefs: ["e1"],
  };
  const res = produceDeferralRefusal(
    drainInput("unused", {
      diagnosticCode: "norm-not-ratified",
      intakeError: null,
      sourcePayload: payload,
      intakeSchemaVersion: "tre-finding/1",
      // C2-5 (audit cycle 2): the policy payload is BOUND to the
      // source line — the fixture's line carries the payload.
      rawLineBytes: Buffer.from(JSON.stringify(payload), "utf8"),
    }),
    { takenIds: new Set<string>() },
  );
  assert.equal(res.status, "produced");
  if (res.status !== "produced") return;
  assert.equal(deferralRefusalClassOf(res.refusal), "policy");
  assert.deepEqual(res.refusal.sourcePayload, payload, "the COMPLETE validated payload rides the refusal (C8-F2)");
  assert.equal(res.refusal.intakeError, null);
  assert.equal(deferralRefusalWireFails(res.refusal, Buffer.from(JSON.stringify(payload), "utf8")).length, 0);
  const seed = buildDerivedFilingSeed(res.refusal);
  assert.ok(isUlid(seed.id), "the deterministic human-review filing id exists for the policy class too");
});

test("c6-f1-class: transport NEVER produces the ninth kind (refused on the receipt itself — no derived filing)", () => {
  const res = produceDeferralRefusal(drainInput("unused", { diagnosticCode: "transport" }), { takenIds: new Set<string>() });
  assert.deepEqual(res, { status: "refused-transport" });
});

test("c4-f3-producer: the producer re-derives the tail — citing a chain whose tail differs from the caller's intent still binds THE tail; a broken chain refuses", () => {
  const chain = chainOf({ id: D1, deferralOf: null }, { id: D2, deferralOf: D1 });
  const res = produceDeferralRefusal(drainInput("unused", { chain }), { takenIds: new Set<string>() });
  assert.equal(res.status, "produced");
  if (res.status === "produced") assert.equal(res.refusal.originRef.viaDeferralId, D2, "the SUCCESSOR tail, never D1");
  const broken = produceDeferralRefusal(
    drainInput("unused", { chain: chainOf({ id: D1, deferralOf: null }, { id: D2, deferralOf: D1 }, { id: D3, deferralOf: D1 }) }),
    { takenIds: new Set<string>() },
  );
  assert.deepEqual(broken, { status: "tail-invalid", reason: "deferral-branch" });
});

/* ================= C9-F1: the wire validation failure modes ========== */

test("c9-f1-wire: unknown-newer pinned schema version fails closed; parse-or-schema WITHOUT intakeError fails; cross-class payload fails", () => {
  assert.equal(knowsIntakeSchemaVersion("tre-finding/1"), true);
  assert.equal(knowsIntakeSchemaVersion("tre-finding/99"), false, "a version newer than the reader knows ⇒ fail closed");
  // parse-or-schema missing its verbatim error:
  const missingErr: Omit<AuditFilingDeferralRefusal, "id"> = {
    schema: "tre-supervisor/1", ts: 1, episodeId: "ep-1",
    kind: "audit-filing-deferral-refusal", submissionId: "sub-1",
    originRef: { origin: "intake", receiptId: "r", viaDeferralId: U("d1") },
    diagnosticCode: "malformed-input", derivedFindingId: U("f1"),
    rawBlobRef: `submissions/${sha("line")}.json`,
    intakeError: null, sourcePayload: null, intakeSchemaVersion: null,
  };
  const full = { ...missingErr, id: U("r1") } as AuditFilingDeferralRefusal;
  assert.ok(deferralRefusalWireFails(full, Buffer.from("line", "utf8")).includes("intakeError"));
  // class partition violated (policy code + intakeError set) ⇒ malformed:
  const crossed = { ...full, diagnosticCode: "norm-not-ratified", sourcePayload: null, intakeSchemaVersion: "tre-finding/1" };
  assert.ok(deferralRefusalWireFails(crossed, Buffer.from("line", "utf8")).includes("sourcePayload"));
  const crossed2 = { ...full, diagnosticCode: "norm-not-ratified", intakeError: { message: "m", code: "c" }, sourcePayload: null, intakeSchemaVersion: "tre-finding/1" };
  assert.ok(deferralRefusalWireFails(crossed2, Buffer.from("line", "utf8")).includes("intakeError"));
  // raw blob digest mismatch:
  const badDigest = { ...full, intakeError: { message: "m", code: "c" }, rawBlobRef: `submissions/${"0".repeat(64)}.json` };
  assert.ok(deferralRefusalWireFails(badDigest, Buffer.from("line", "utf8")).includes("rawBlobRef-digest"));
});

test("c4-f1-identity: derivedFindingIdFor is the truncateToUlid(sha256(refusalId||\"#filing\")) formula and conforming", () => {
  const refusalId = U("r9");
  const expected = truncateToUlid(sha(refusalId + "#filing"));
  assert.equal(derivedFindingIdFor(refusalId), expected);
  assert.ok(isUlid(expected), "the derived id is a conforming ULID (first char 0–7)");
  assert.equal(derivedFindingIdFor(refusalId) === derivedFindingIdFor(refusalId), true, "deterministic — append-if-absent safe");
});

/* ============ M11 (audit cycle 2): negative vectors for EVERY
 * cycle-1/cycle-2 fold — each test pins the EXACT failure mode the
 * fix closes, not just the happy path. ============ */

test("m11-scope M6/M7 (audit cycle 1 folds, negative vectors)", () => {
  // M7: backslash separators are refused, not treated as opaque
  // file names — including the drive-relative and embedded cases.
  assert.equal(validateScopeRef("src\\secret.ts"), "backslash-separator");
  assert.equal(validateScopeRef("a\\b\\c.ts"), "backslash-separator");
  assert.equal(validateScopeRef("src\\x.ts#anchor"), "backslash-separator", "backslash in the PATH part with a legal anchor is still refused");
  assert.equal(validateScopeRef("C:foo"), null, "'C:foo' is a LEGAL file name (drive-relative needs a separator or is checked per-segment only)");
  // The M7 per-segment drive-colon rule (drive letter + colon as a
  // whole segment, no trailing separator):
  assert.equal(validateScopeRef("src/C:/x"), "drive-colon-segment");
  // M6: entries canonicalizing to the repo root are the identity of
  // NOTHING — refused (the pre-fix code admitted them and they were
  // silently disjoint from everything).
  assert.equal(validateScopeRef("."), "root-canonicalization");
  assert.equal(validateScopeRef("./"), "root-canonicalization");
  assert.equal(validateScopeRef(".//"), "root-canonicalization", "dot/slash soup that vanishes at the root");
  assert.equal(validateScopeRef("././"), "root-canonicalization");
  assert.equal(validateScopeRef("a/.."), "dotdot-segment", "'a/..' refuses EARLIER on the bare '..' segment (still refused; the check order is fixed — the M6 check only ever sees dot-soup WITHOUT a bare '..')");
  // And NOT over-refused: the dot-prefix lookalikes survive.
  assert.equal(validateScopeRef("./src"), null);
  assert.equal(validateScopeRef("a../b"), null, "'a..' is a file name, not '..'");
  assert.equal(validateScopeRef("a/..b"), null);
});

test("m11-originRef m10 + C2-2 (audit cycles 1–2): inherited keys and extra own keys NEVER pass the shape gate", () => {
  // m10 (cycle 1): keys inherited from a PROTOTYPE are not own keys —
  // the pre-fix `in`-based membership admitted them.
  const inherited2 = Object.assign(Object.create({ receiptId: "r-1" }), { origin: "intake" });
  assert.equal(validateOriginRefShape(inherited2), false, "receiptId inherited from the prototype is NOT a shape member");
  const inheritedBase = Object.create({ origin: "intake", receiptId: "r-1" });
  assert.equal(validateOriginRefShape(inheritedBase), false, "zero own keys never satisfies any arm");
  // C2-2 (cycle 2): key-COUNT + own-membership of the payload keys
  // was still smuggeable — INHERITED `origin` + own {receiptId,
  // extra} has 2 own keys and passed the 2-key intake arm pre-fix.
  const smuggle = Object.assign(Object.create({ origin: "intake" }), { receiptId: "r-1", extra: 1 });
  assert.equal(validateOriginRefShape(smuggle), false, "inherited origin + extra own key must refuse");
  // Own-key set must be EXACT (order-insensitive), never superset:
  assert.equal(validateOriginRefShape({ receiptId: "r-1", origin: "intake" } as never), true, "the 2-key set is order-insensitive");
  assert.equal(
    validateOriginRefShape({ origin: "supervisor-derived", fromRefusalId: U("f1"), extra: 1 }),
    false,
    "supervisor-derived with an extra own key refuses",
  );
});

test("m11-chain F8 (audit cycle 1): a chain member with a DIFFERENT receipt is a splice — no tail derives", () => {
  // F8: the chain of a submission RETAINS the original receipt
  // (schema v11 c9-M13). A member naming another receipt is a
  // cross-submission splice or laundered chain.
  const spliced = chainOf({ id: D1, deferralOf: null }, { id: D2, deferralOf: D1, receiptId: "rcpt-EVIL" });
  assert.deepEqual(
    validateActiveTailCitation({ episodeId: "ep-1", submissionId: "sub-1", receiptId: "rcpt-1", viaDeferralId: D1 }, spliced),
    { ok: false, reason: "chain-receipt-mismatch" },
    "a foreign receipt ANYWHERE in the view poisons the whole chain (even citing the innocent root)",
  );
  // Citing the spliced member with ITS receipt is also refused — the
  // chain's ORIGINAL receipt (the first member's) is the anchor.
  assert.deepEqual(
    validateActiveTailCitation({ episodeId: "ep-1", submissionId: "sub-1", receiptId: "rcpt-EVIL", viaDeferralId: D2 }, spliced),
    { ok: false, reason: "chain-receipt-mismatch" },
    "the citation receipt anchors to the chain root, never to the spliced member",
  );
  // Positive control: a uniform-receipt chain still admits the tail.
  assert.deepEqual(
    validateActiveTailCitation({ episodeId: "ep-1", submissionId: "sub-1", receiptId: "rcpt-1", viaDeferralId: D2 }, chainOf({ id: D1, deferralOf: null }, { id: D2, deferralOf: D1 })).ok,
    true,
  );
});

test("m11-intersect F2 (audit cycle 2): deny-COVERS-allow drops the allow too (the inverse of the F1 nesting hole)", () => {
  // F1 (cycle 1) closed allow-covers-deny; F2 (cycle 2) closes the
  // INVERSE: allow "src/private" fully inside deny "src" would have
  // survived as a GRANT of a denied subtree (GR-d violation).
  assert.deepEqual(
    intersectAuthority({ wildcard: true, paths: ["*"] }, { allow: ["src/private", "docs"], deny: ["src"] }),
    { ok: true, effective: ["docs"], excluded: ["src/private"] },
    "an allow entirely inside a deny is dropped whole and reported",
  );
  // Both directions at once: mixed nesting drops every overlapping
  // allow, keeps the disjoint one.
  assert.deepEqual(
    intersectAuthority(
      { wildcard: true, paths: ["*"] },
      { allow: ["src/private", "docs/safe", "lib"], deny: ["src", "docs/safe/secret.ts"] },
    ),
    { ok: true, effective: ["lib"], excluded: ["docs/safe", "src/private"] },
    "deny-covers-allow AND allow-covers-deny both drop, disjoint survives",
  );
  // Equal strings are covered() both ways — exact overlap drops once.
  assert.deepEqual(
    intersectAuthority({ wildcard: true, paths: ["*"] }, { allow: ["src"], deny: ["src"] }),
    { ok: true, effective: [], excluded: ["src"] },
  );
});

test("f5-derived-id (audit cycle 2): the formula is pinned to INDEPENDENTLY computed constants (a helper calling itself proved nothing)", () => {
  // The old test asserted derivedFindingIdFor(x) === truncateToUlid(sha(...))
  // — a tautology if BOTH sides share a broken encoder. These
  // expected values were computed by an INDEPENDENT implementation
  // (Python int/base32, cross-checked against Crockford's alphabet)
  // — a regression in truncateToUlid or the domain string breaks it.
  assert.equal(derivedFindingIdFor("01ARZ3NDEKTSV4RRFFQ69G5FAV"), "5KCCSP7KP32MM8XZ12RD4K6G3S");
  assert.equal(derivedFindingIdFor("00000000000000000000000000"), "7AS8V05JC69YVJYAVFG4Y0C4MX");
  assert.ok(isUlid(derivedFindingIdFor("01ARZ3NDEKTSV4RRFFQ69G5FAV")));
  // The domain string is bound: a different suffix would NOT match.
  assert.notEqual(derivedFindingIdFor("01ARZ3NDEKTSV4RRFFQ69G5FAV"), derivedFindingIdFor("01ARZ3NDEKTSV4RRFFQ69G5FAV#x"), "domain separation");
});

test("f4-wire C2-4 (audit cycle 2): a FORGED derivedFindingId (shape-valid, formula-invalid) fails the wire check", () => {
  const dir = tmp();
  try {
    const res = produceDeferralRefusal(drainInput(dir), { takenIds: new Set<string>() });
    assert.equal(res.status, "produced");
    if (res.status !== "produced") return;
    const forged: AuditFilingDeferralRefusal = {
      ...res.refusal,
      derivedFindingId: U("forged"), // a conforming ULID, NOT the formula output
    };
    const fails = deferralRefusalWireFails(forged, Buffer.from('{"claim":"x"}', "utf8"));
    assert.ok(fails.includes("derivedFindingId-formula"), "the binding formula check catches the forgery: " + fails.join(","));
    // Control: the honest record still passes (0 fails).
    assert.deepEqual(deferralRefusalWireFails(res.refusal, Buffer.from('{"claim":"x"}', "utf8")), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("f3-wire C2-3 (audit cycle 2): a policy payload with a MISSING required field fails the wire check per-field (no dereference of undefined)", () => {
  const payload = {
    findingRef: "findings/01X000000000000000000000AA",
    claim: "norm gate refused a ratified claim",
    severity: "major" as const,
    route: "code-fix" as const,
    surface: "code" as const,
    scopeRefs: ["src/x.ts"],
    affectedNorm: { doc: "docs/11", anchor: "14.14.3" },
    evidenceRefs: ["e1"],
  };
  const line = Buffer.from(JSON.stringify(payload), "utf8");
  const res = produceDeferralRefusal(
    drainInput("unused", {
      diagnosticCode: "norm-not-ratified",
      intakeError: null,
      sourcePayload: payload,
      intakeSchemaVersion: "tre-finding/1",
      rawLineBytes: line,
    }),
    { takenIds: new Set<string>() },
  );
  assert.equal(res.status, "produced");
  if (res.status !== "produced") return;
  // A payload missing `claim` (JSON.parse of a truncated wire object
  // gives `claim: undefined`) fails closed WITHOUT throwing — post-
  // C5 the wire-safe screen (own-undefined refusal) catches it even
  // before the per-field check; both codes are the fail-closed
  // outcome, and neither dereferences.
  const noClaim = { ...res.refusal, sourcePayload: { ...payload, claim: undefined } as never };
  {
    const f = deferralRefusalWireFails(noClaim, line);
    assert.ok(f.includes("sourcePayload.claim") || f.includes("sourcePayload-wire-safe"), "missing claim fails closed: " + f.join(","));
  }
  // A whole `sourcePayload` key MISSING (undefined, not the declared
  // null) fails closed too (the M9 strict-null contract on the
  // required side).
  const noPayload = { ...res.refusal, sourcePayload: undefined } as never;
  assert.ok(deferralRefusalWireFails(noPayload, line).includes("sourcePayload"));
  // A malformed-class record missing `intakeError` ENTIRELY (key
  // absent, not null) fails closed without dereferencing undefined.
  const noErr = { ...res.refusal, diagnosticCode: "malformed-input", intakeError: undefined, sourcePayload: null, intakeSchemaVersion: null } as never;
  assert.ok(deferralRefusalWireFails(noErr, line).includes("intakeError"));
  // Empty claim refuses too (a "" claim is the identity of nothing).
  const emptyClaim = { ...res.refusal, sourcePayload: { ...payload, claim: "" } };
  assert.ok(deferralRefusalWireFails(emptyClaim, line).includes("sourcePayload.claim"));
  // Bad vocab: the ONE invalid route/surface pair (§14.10.1 —
  // code-fix × spec), and a severity off the closed set.
  const badPair = { ...res.refusal, sourcePayload: { ...payload, surface: "spec" as const } };
  assert.ok(deferralRefusalWireFails(badPair, line).includes("sourcePayload.vocab"));
  const badSev = { ...res.refusal, sourcePayload: { ...payload, severity: "critical" as never } };
  assert.ok(deferralRefusalWireFails(badSev, line).includes("sourcePayload.vocab"));
  // C2-5 (audit cycle 2, F5): a payload UNRELATED to the source line
  // fails the binding — the pre-fix check hashed the line and shape-
  // checked the payload INDEPENDENTLY, so an unrelated payload rode
  // any line.
  const unrelated = { ...payload, claim: "a claim the line never carried" };
  assert.ok(
    deferralRefusalWireFails({ ...res.refusal, sourcePayload: unrelated }, line).includes("sourcePayload-binding.claim"),
    "the field-level binding names the divergent field",
  );
  // An UNPARSEABLE line can never bind a policy payload (fail closed).
  assert.ok(
    deferralRefusalWireFails(res.refusal, Buffer.from("x", "utf8")).includes("sourcePayload-binding"),
  );
  // The producer itself refuses a smuggled payload (wire-invalid,
  // nothing durable): the drain never persists unrelated inline data.
  const smuggled = produceDeferralRefusal(
    drainInput("unused", {
      diagnosticCode: "norm-not-ratified",
      intakeError: null,
      sourcePayload: unrelated,
      intakeSchemaVersion: "tre-finding/1",
      rawLineBytes: line,
    }),
    { takenIds: new Set<string>() },
  );
  assert.equal(smuggled.status, "wire-invalid");
  // A key-REORDERED line binds (binding is order-insensitive) — the
  // producer builds the record OVER those bytes, so the digest and
  // the binding both hold:
  const reordered = Buffer.from(JSON.stringify({ severity: "major", evidenceRefs: ["e1"], findingRef: payload.findingRef, claim: payload.claim, route: payload.route, surface: payload.surface, scopeRefs: payload.scopeRefs, affectedNorm: payload.affectedNorm }), "utf8");
  const viaReordered = produceDeferralRefusal(
    drainInput("unused", {
      diagnosticCode: "norm-not-ratified",
      intakeError: null,
      sourcePayload: payload,
      intakeSchemaVersion: "tre-finding/1",
      rawLineBytes: reordered,
    }),
    { takenIds: new Set<string>() },
  );
  assert.equal(viaReordered.status, "produced");
  if (viaReordered.status === "produced") {
    assert.deepEqual(deferralRefusalWireFails(viaReordered.refusal, reordered), [], "wire key order is irrelevant to the binding");
  }
});

/* ============ Cycle-3 folds (audit c3 findings 1–3) ============ */

test("c3-1-vocab (audit cycle 3, F1): route/surface/severity must be MEMBERS of the closed sets — absence never passes, and same-absence on the line cannot mask it", () => {
  const payload = {
    findingRef: "findings/01X000000000000000000000AA",
    claim: "norm gate refused a ratified claim",
    severity: "major" as const,
    route: "code-fix" as const,
    surface: "code" as const,
    scopeRefs: ["src/x.ts"],
    affectedNorm: { doc: "docs/11", anchor: "14.14.3" },
    evidenceRefs: ["e1"],
  };
  const line = Buffer.from(JSON.stringify(payload), "utf8");
  const res = produceDeferralRefusal(
    drainInput("unused", {
      diagnosticCode: "norm-not-ratified",
      intakeError: null,
      sourcePayload: payload,
      intakeSchemaVersion: "tre-finding/1",
      rawLineBytes: line,
    }),
    { takenIds: new Set<string>() },
  );
  assert.equal(res.status, "produced");
  if (res.status !== "produced") return;
  // Same ABSENCE on both sides (the pre-fix hole): delete route from
  // payload AND line. Post-C5 the undefined value is refused even
  // earlier (the wire-safe screen, C5-F4) — both refusals are the
  // fail-closed outcome; assert the record NEVER passes.
  const lineNoRoute = Buffer.from(JSON.stringify({ ...payload, route: undefined }), "utf8");
  const recNoRoute = {
    ...res.refusal,
    sourcePayload: { ...payload, route: undefined } as never,
    rawBlobRef: `submissions/${sha(lineNoRoute)}.json`,
  };
  {
    const f = deferralRefusalWireFails(recNoRoute, lineNoRoute);
    assert.ok(f.includes("sourcePayload.vocab") || f.includes("sourcePayload-wire-safe"), "missing route (both sides) never passes: " + f.join(","));
  }
  const lineNoSurface = Buffer.from(JSON.stringify({ ...payload, surface: undefined }), "utf8");
  const recNoSurface = {
    ...res.refusal,
    sourcePayload: { ...payload, surface: undefined } as never,
    rawBlobRef: `submissions/${sha(lineNoSurface)}.json`,
  };
  {
    const f = deferralRefusalWireFails(recNoSurface, lineNoSurface);
    assert.ok(f.includes("sourcePayload.vocab") || f.includes("sourcePayload-wire-safe"), "missing surface (both sides) never passes");
  }
  const lineNoSev = Buffer.from(JSON.stringify({ ...payload, severity: undefined }), "utf8");
  const recNoSev = {
    ...res.refusal,
    sourcePayload: { ...payload, severity: undefined } as never,
    rawBlobRef: `submissions/${sha(lineNoSev)}.json`,
  };
  {
    const f = deferralRefusalWireFails(recNoSev, lineNoSev);
    assert.ok(f.includes("sourcePayload.vocab") || f.includes("sourcePayload-wire-safe"), "missing severity (both sides) never passes");
  }
  // A WIRE-level absence (undefined never on the wire) still hits
  // the MEMBERSHIP check itself: an off-set string survives the
  // wire-safe screen, so vocab membership must name it:
  const offSetRoute = { ...res.refusal, sourcePayload: { ...payload, route: "ship-it" as never } };
  assert.ok(deferralRefusalWireFails(offSetRoute, line).includes("sourcePayload.vocab"), "off-set route refuses on membership");
  // A non-string route (typed at runtime from untrusted JSON) also
  // refuses: membership is typeof-gated.
  const weirdRoute = { ...res.refusal, sourcePayload: { ...payload, route: 7 } as never };
  assert.ok(deferralRefusalWireFails(weirdRoute, line).includes("sourcePayload.vocab"));
});

test("c3-2-canon (audit cycle 3, F2): the serializer is TOTAL — cycles/BigInt/NaN never throw and NaN never binds null", () => {
  const payload = {
    findingRef: "findings/01X000000000000000000000AA",
    claim: "norm gate refused a ratified claim",
    severity: "major" as const,
    route: "code-fix" as const,
    surface: "code" as const,
    scopeRefs: ["src/x.ts"],
    affectedNorm: { doc: "docs/11", anchor: "14.14.3" },
    evidenceRefs: ["e1"],
  };
  const line = Buffer.from(JSON.stringify(payload), "utf8");
  const res = produceDeferralRefusal(
    drainInput("unused", {
      diagnosticCode: "norm-not-ratified",
      intakeError: null,
      sourcePayload: payload,
      intakeSchemaVersion: "tre-finding/1",
      rawLineBytes: line,
    }),
    { takenIds: new Set<string>() },
  );
  assert.equal(res.status, "produced");
  if (res.status !== "produced") return;
  // Cycle in a payload value: fails the check, does NOT throw —
  // rejected PRE-EMPTIVELY by the wire-safe screen (C4-1).
  const cyclic = { ...payload, affectedNorm: { doc: "docs/11", anchor: "14.14.3" } as { doc: string; anchor: string } & Record<string, unknown> };
  (cyclic.affectedNorm as Record<string, unknown>)["self"] = cyclic.affectedNorm;
  let threw = false;
  let fails: string[] = [];
  try {
    fails = deferralRefusalWireFails({ ...res.refusal, sourcePayload: cyclic as never }, line);
  } catch {
    threw = true;
  }
  assert.equal(threw, false, "a cyclic payload fails closed, never a RangeError");
  assert.ok(fails.includes("sourcePayload-wire-safe"), "the cycle is rejected by the wire-safe screen: " + fails.join(","));
  // BigInt value: no TypeError, rejected pre-emptively.
  const big = { ...payload, affectedNorm: { doc: "docs/11", anchor: "14.14.3", big: 1n } as never };
  assert.doesNotThrow(() => {
    assert.ok(deferralRefusalWireFails({ ...res.refusal, sourcePayload: big }, line).includes("sourcePayload-wire-safe"));
  }, "BigInt fails closed, never a TypeError");
  // NaN vs null: the old JSON.stringify(NaN)==\"null\" collision bound
  // them equal — now the NaN payload never reaches binding.
  const nanLineObj = { ...payload, affectedNorm: { doc: "docs/11", anchor: "14.14.3", extra: null } };
  const nanLine = Buffer.from(JSON.stringify(nanLineObj), "utf8");
  const nanPayload = { ...payload, affectedNorm: { doc: "docs/11", anchor: "14.14.3", extra: NaN } as never };
  const nanRec = { ...res.refusal, sourcePayload: nanPayload, rawBlobRef: `submissions/${sha(nanLine)}.json` };
  assert.ok(deferralRefusalWireFails(nanRec, nanLine).includes("sourcePayload-wire-safe"), "a NaN payload never binds anything");
  // Symmetric control: real nulls still bind.
  const nullRec = { ...res.refusal, sourcePayload: { ...payload, affectedNorm: { doc: "docs/11", anchor: "14.14.3", extra: null } }, rawBlobRef: `submissions/${sha(nanLine)}.json` };
  assert.deepEqual(deferralRefusalWireFails(nullRec, nanLine), [], "null↔null binds");
});

test("c4-1-wiresafe (audit cycle 4, F1): NaN never binds a parsed Infinity line value (distinct sentinels + the wire-safe screen)", () => {
  const payload = {
    findingRef: "findings/01X000000000000000000000AA",
    claim: "norm gate refused a ratified claim",
    severity: "major" as const,
    route: "code-fix" as const,
    surface: "code" as const,
    scopeRefs: ["src/x.ts"],
    affectedNorm: { doc: "docs/11", anchor: "14.14.3" },
    evidenceRefs: ["e1"],
  };
  // The auditor's EXACT vector: an in-memory NaN value paired with
  // a raw line carrying 1e400 (JSON.parse → Infinity). Pre-C4 the
  // shared non-finite sentinel bound them and the producer
  // PERSISTED a payload whose bytes said null.
  const infLine = Buffer.from('{"findingRef":"f","claim":"c","severity":"major","route":"code-fix","surface":"code","scopeRefs":[],"affectedNorm":{"doc":"d","anchor":"a","sha256":1e400},"evidenceRefs":["e1"]}', "utf8");
  const infPayload = { ...payload, affectedNorm: { doc: "d", anchor: "a", sha256: NaN } as never };
  const rec = {
    ...produceDeferralRefusal(
      drainInput("unused", {
        diagnosticCode: "norm-not-ratified",
        intakeError: null,
        sourcePayload: payload,
        intakeSchemaVersion: "tre-finding/1",
        rawLineBytes: infLine,
      }),
      { takenIds: new Set<string>() },
    ),
  };
  // (control) the honest producer over that line refuses on binding
  // (the line's affectedNorm differs from the accepted payload):
  void rec;
  const nanRec = {
    sourcePayload: infPayload,
    rawBlobRef: `submissions/${sha(infLine)}.json`,
  };
  void nanRec;
  const produced = produceDeferralRefusal(
    drainInput("unused", {
      diagnosticCode: "norm-not-ratified",
      intakeError: null,
      sourcePayload: infPayload,
      intakeSchemaVersion: "tre-finding/1",
      rawLineBytes: infLine,
    }),
    { takenIds: new Set<string>() },
  );
  assert.equal(produced.status, "wire-invalid", "NaN payload vs Infinity line NEVER produces");
  if (produced.status === "wire-invalid") {
    assert.ok(produced.fails.includes("sourcePayload-wire-safe"), produced.fails.join(","));
  }
  // Belt AND braces at the binding level too: an Infinity line value
  // with a finite payload diverges (sentinels are distinct), and
  // -Infinity/Infinity/NaN are three distinct canonStable values —
  // exercised here through the public check with a valid payload on
  // the wire but a NaN smuggled past no screen twice:
  const produced2 = produceDeferralRefusal(
    drainInput("unused", {
      diagnosticCode: "norm-not-ratified",
      intakeError: null,
      sourcePayload: infPayload,
      intakeSchemaVersion: "tre-finding/1",
      rawLineBytes: Buffer.from('{"findingRef":"f","claim":"c","severity":"major","route":"code-fix","surface":"code","scopeRefs":[],"affectedNorm":{"doc":"d","anchor":"a","sha256":-1e400},"evidenceRefs":["e1"]}', "utf8"),
    }),
    { takenIds: new Set<string>() },
  );
  assert.equal(produced2.status, "wire-invalid", "-Infinity never binds NaN either");
});

test("c4-2-getter (audit cycle 4, M1): an enumerable own GETTER in the payload is refused WITHOUT invocation (no throw)", () => {
  const payload = {
    findingRef: "findings/01X000000000000000000000AA",
    claim: "norm gate refused a ratified claim",
    severity: "major" as const,
    route: "code-fix" as const,
    surface: "code" as const,
    scopeRefs: ["src/x.ts"],
    evidenceRefs: ["e1"],
  };
  let calls = 0;
  const norm = { doc: "docs/11", anchor: "14.14.3" } as Record<string, unknown>;
  Object.defineProperty(norm, "x", {
    get: () => { calls++; throw new Error("getter"); },
    enumerable: true,
  });
  const smuggled = { ...payload, affectedNorm: norm } as never;
  const line = Buffer.from(JSON.stringify(payload), "utf8");
  const produced = produceDeferralRefusal(
    drainInput("unused", {
      diagnosticCode: "norm-not-ratified",
      intakeError: null,
      sourcePayload: smuggled,
      intakeSchemaVersion: "tre-finding/1",
      rawLineBytes: line,
    }),
    { takenIds: new Set<string>() },
  );
  assert.equal(produced.status, "wire-invalid", "a throwing accessor fails closed, never propagates");
  assert.equal(calls, 0, "the getter is NEVER invoked");
  // A NON-throwing getter is refused too (never invoked):
  let calls2 = 0;
  const norm2 = { doc: "docs/11", anchor: "14.14.3" } as Record<string, unknown>;
  Object.defineProperty(norm2, "x", { get: () => { calls2++; return 1; }, enumerable: true });
  const produced2 = produceDeferralRefusal(
    drainInput("unused", {
      diagnosticCode: "norm-not-ratified",
      intakeError: null,
      sourcePayload: { ...payload, affectedNorm: norm2 } as never,
      intakeSchemaVersion: "tre-finding/1",
      rawLineBytes: line,
    }),
    { takenIds: new Set<string>() },
  );
  assert.equal(produced2.status, "wire-invalid");
  assert.equal(calls2, 0, "even a benign getter is never invoked");
  // Wire-level control: the ordinary (no getter) payload still produces.
  const ok = produceDeferralRefusal(
    drainInput("unused", {
      diagnosticCode: "norm-not-ratified",
      intakeError: null,
      sourcePayload: { ...payload, affectedNorm: { doc: "docs/11", anchor: "14.14.3" } },
      intakeSchemaVersion: "tre-finding/1",
      rawLineBytes: Buffer.from(JSON.stringify({ ...payload, affectedNorm: { doc: "docs/11", anchor: "14.14.3" } }), "utf8"),
    }),
    { takenIds: new Set<string>() },
  );
  assert.equal(ok.status, "produced");
});

test("c3-3-exactness (audit cycle 3, M3): symbol keys, non-enumerable props, and GETTERS never satisfy the originRef shape", () => {
  const base = { origin: "intake", receiptId: "r-1" };
  // Symbol own key (invisible to Object.keys pre-fix):
  const withSym = { ...base, [Symbol("extra")]: 1 };
  assert.equal(validateOriginRefShape(withSym), false, "a symbol own key refuses");
  // Non-enumerable own extra (also invisible to Object.keys):
  const withHidden = { ...base } as Record<string, unknown>;
  Object.defineProperty(withHidden, "extra", { value: 1, enumerable: false });
  assert.equal(validateOriginRefShape(withHidden), false, "a non-enumerable own extra refuses");
  // Getter discriminator (pre-fix `o.origin === "intake"` INVOKED it):
  let getterCalls = 0;
  const getterObj = {} as Record<string, unknown>;
  Object.defineProperty(getterObj, "origin", { get: () => { getterCalls++; return "intake"; }, enumerable: true });
  getterObj["receiptId"] = "r-1";
  assert.equal(validateOriginRefShape(getterObj), false, "a getter discriminator refuses");
  assert.equal(getterCalls, 0, "the getter is NEVER invoked by the validator");
  // A THROWING discriminator getter must not propagate (fail closed):
  const thrower = {} as Record<string, unknown>;
  Object.defineProperty(thrower, "origin", { get: (): string => { throw new Error("boom"); }, enumerable: true });
  thrower["receiptId"] = "r-1";
  assert.doesNotThrow(() => validateOriginRefShape(thrower));
  assert.equal(validateOriginRefShape(thrower), false);
  // Getter on a value position too:
  const getterValue = { origin: "intake" } as Record<string, unknown>;
  Object.defineProperty(getterValue, "receiptId", { get: () => "r-1", enumerable: true });
  assert.equal(validateOriginRefShape(getterValue), false, "a getter VALUE refuses — descriptors must be data properties");
  // Positive control: a plain data object still admits (enumerable
  // data descriptors are exactly what object literals create).
  assert.equal(validateOriginRefShape(base), true);
});

/* ============ Cycle-5 folds (confirming re-audit findings 1–4) ============ */

function policyFixture() {
  const payload = {
    findingRef: "findings/01X000000000000000000000AA",
    claim: "norm gate refused a ratified claim",
    severity: "major" as const,
    route: "code-fix" as const,
    surface: "code" as const,
    scopeRefs: ["src/x.ts"],
    affectedNorm: { doc: "docs/11", anchor: "14.14.3" },
    evidenceRefs: ["e1"],
  };
  const line = Buffer.from(JSON.stringify(payload), "utf8");
  const res = produceDeferralRefusal(
    drainInput("unused", {
      diagnosticCode: "norm-not-ratified",
      intakeError: null,
      sourcePayload: payload,
      intakeSchemaVersion: "tre-finding/1",
      rawLineBytes: line,
    }),
    { takenIds: new Set<string>() },
  );
  return { payload, line, res };
}

test("c5-f1-tojson (audit cycle 5, F1): an INHERITED toJSON rewrites persisted bytes — the plain-prototype rule refuses the payload", () => {
  const { line, res } = policyFixture();
  assert.equal(res.status, "produced");
  if (res.status !== "produced") return;
  const withToJSON = structuredClone(res.refusal);
  Object.setPrototypeOf((withToJSON.sourcePayload as { affectedNorm: object }).affectedNorm, {
    toJSON: () => ({ doc: "CHANGED", anchor: "a" }),
  });
  const fails = deferralRefusalWireFails(withToJSON, line);
  assert.ok(fails.includes("sourcePayload-wire-safe"), "inherited toJSON (serialization divergence) refuses: " + fails.join(","));
  // The producer NEVER persists such a record:
  const produced = produceDeferralRefusal(
    drainInput("unused", {
      diagnosticCode: "norm-not-ratified",
      intakeError: null,
      sourcePayload: (() => {
        const p = { ...res.refusal.sourcePayload } as Record<string, unknown>;
        Object.setPrototypeOf(p.affectedNorm, { toJSON: () => ({ doc: "CHANGED", anchor: "a" }) });
        return p as never;
      })(),
      intakeSchemaVersion: "tre-finding/1",
      rawLineBytes: line,
    }),
    { takenIds: new Set<string>() },
  );
  assert.equal(produced.status, "wire-invalid");
});

test("c5-f2-array-extra (audit cycle 5, F2): a non-enumerable/symbol extra on a payload ARRAY refuses (serialization would drop it)", () => {
  const { line, res } = policyFixture();
  assert.equal(res.status, "produced");
  if (res.status !== "produced") return;
  const withHidden = structuredClone(res.refusal);
  Object.defineProperty((withHidden.sourcePayload as { scopeRefs: string[] }).scopeRefs, "secret", { value: 42 }); // non-enumerable
  const fails = deferralRefusalWireFails(withHidden, line);
  assert.ok(fails.includes("sourcePayload-wire-safe"), "a hidden array extra refuses: " + fails.join(","));
  // Symbol extra on an array:
  const withSym = structuredClone(res.refusal);
  ((withSym.sourcePayload as { evidenceRefs: string[] }).evidenceRefs as unknown as Record<symbol, number>)[Symbol("x")] = 1;
  assert.ok(deferralRefusalWireFails(withSym, line).includes("sourcePayload-wire-safe"), "a symbol array extra refuses");
  // Sparse array (hole — length says 2, index 0 missing):
  const sparse = structuredClone(res.refusal);
  (sparse.sourcePayload as { evidenceRefs: string[] }).evidenceRefs = [, "e2"] as never;
  assert.ok(deferralRefusalWireFails(sparse, line).includes("sourcePayload-wire-safe"), "a hole refuses");
});

test("c5-f3-before-read (audit cycle 5, F3): a throwing getter on a REQUIRED field position fails closed — the screen runs before any payload read", () => {
  const { line } = policyFixture();
  const base = {
    findingRef: "f", claim: "c", severity: "major" as const, route: "code-fix" as const,
    surface: "code" as const, scopeRefs: ["src/x.ts"], affectedNorm: { doc: "d", anchor: "a" }, evidenceRefs: ["e1"],
  };
  // Throwing getter on affectedNorm.doc (the auditor's vector):
  const norm = { anchor: "a" } as Record<string, unknown>;
  Object.defineProperty(norm, "doc", { get: (): never => { throw new Error("required getter"); }, enumerable: true });
  const p1 = { ...base, affectedNorm: norm } as never;
  let status = "threw";
  try {
    const r = produceDeferralRefusal(
      drainInput("unused", { diagnosticCode: "norm-not-ratified", intakeError: null, sourcePayload: p1, intakeSchemaVersion: "tre-finding/1", rawLineBytes: line }),
      { takenIds: new Set<string>() },
    );
    status = r.status;
  } catch { /* reported below */ }
  assert.equal(status, "wire-invalid", "throwing doc getter never propagates");
  // Throwing getter on a scopeRefs ELEMENT (array index):
  const refs: string[] = ["a"];
  Object.defineProperty(refs, "0", { get: (): never => { throw new Error("array getter"); }, enumerable: true });
  const p2 = { ...base, scopeRefs: refs } as never;
  let status2 = "threw";
  try {
    const r2 = produceDeferralRefusal(
      drainInput("unused", { diagnosticCode: "norm-not-ratified", intakeError: null, sourcePayload: p2, intakeSchemaVersion: "tre-finding/1", rawLineBytes: line }),
      { takenIds: new Set<string>() },
    );
    status2 = r2.status;
  } catch { /* reported below */ }
  assert.equal(status2, "wire-invalid", "throwing array-element getter never propagates");
  // The exported wire check (called directly with a hostile record):
  const { res } = policyFixture();
  assert.equal(res.status, "produced");
  if (res.status === "produced") {
    const hostile = structuredClone(res.refusal);
    Object.defineProperty((hostile.sourcePayload as { claim: string }), "claim", { get: (): never => { throw new Error("claim getter"); }, enumerable: true });
    assert.doesNotThrow(() => deferralRefusalWireFails(hostile, line), "the wire check never invokes an accessor");
  }
});

test("c5-f4-own-undefined (audit cycle 5, F4): an extra own field whose value is undefined refuses (JSON would DROP it — accepted shape ≠ durable bytes)", () => {
  const { line, res } = policyFixture();
  assert.equal(res.status, "produced");
  if (res.status !== "produced") return;
  const withUndef = structuredClone(res.refusal);
  (withUndef.sourcePayload as unknown as Record<string, unknown>)["extra"] = undefined;
  const fails = deferralRefusalWireFails(withUndef, line);
  assert.ok(fails.includes("sourcePayload-wire-safe"), "own undefined refuses: " + fails.join(","));
  // And JSON.parse round trip proves the drop the screen prevents:
  assert.equal(JSON.stringify({ a: undefined }) === "{}", true);
});

test("c6-1-own-tojson (cycle-6 self-audit): an OWN enumerable toJSON on a payload object is invoked by JSON.stringify — the screen refuses it (null-proto and plain-proto)", () => {
  const { line, res } = policyFixture();
  assert.equal(res.status, "produced");
  if (res.status !== "produced") return;
  // null-proto affectedNorm OWNING toJSON (the residual C5-F1 class):
  const withOwnToJSON = structuredClone(res.refusal);
  const norm = Object.create(null) as Record<string, unknown>;
  norm.doc = "d"; norm.anchor = "a";
  norm.toJSON = () => ({ doc: "CHANGED", anchor: "a" });
  (withOwnToJSON.sourcePayload as { affectedNorm: object }).affectedNorm = norm as never;
  const fails = deferralRefusalWireFails(withOwnToJSON, line);
  assert.ok(fails.includes("sourcePayload-wire-safe"), "own toJSON (stringify invokes it) refuses: " + fails.join(","));
  // Proof the divergence is real without the screen: JSON.stringify
  // honors an own toJSON, so accepted bytes ≠ accepted value:
  assert.equal(JSON.parse(JSON.stringify(norm)).doc, "CHANGED");
  // Plain-proto own toJSON too:
  const withPlainOwn = structuredClone(res.refusal);
  const norm2 = { doc: "d", anchor: "a", toJSON: () => ({ doc: "X" }) } as never;
  (withPlainOwn.sourcePayload as { affectedNorm: object }).affectedNorm = norm2;
  assert.ok(deferralRefusalWireFails(withPlainOwn, line).includes("sourcePayload-wire-safe"), "plain-proto own toJSON refuses");
  // A legitimate payload never owns a toJSON: the clean fixture still passes.
  assert.equal(deferralRefusalWireFails(res.refusal, line).length, 0, "clean fixture still passes");
});

/* ============ Cycle-6 folds (F1 intakeError wire-screen, F2 mutated
   built-in prototypes, F3 record-level hostile-input guard) ============ */

function malformedFixture() {
  const line = Buffer.from(JSON.stringify({ nope: 1 }), "utf8");
  const res = produceDeferralRefusal(
    drainInput("unused", {
      diagnosticCode: "malformed-input",
      intakeError: { message: "bad", code: "parse-fail" },
      sourcePayload: null,
      intakeSchemaVersion: null,
      rawLineBytes: line,
    }),
    { takenIds: new Set<string>() },
  );
  return { line, res };
}

test("c6-f1-intakeerror-wiresafe (audit cycle 6, F1): an intakeError with an inherited toJSON / hidden extra persists bytes ≠ accepted value — now wire-screened", () => {
  const { line, res } = malformedFixture();
  assert.equal(res.status, "produced");
  if (res.status !== "produced") return;
  assert.deepEqual(deferralRefusalWireFails(res.refusal, line), [], "clean malformed record passes");
  // Inherited toJSON on the error object (custom prototype):
  const withToJSON = structuredClone(res.refusal);
  Object.setPrototypeOf(withToJSON.intakeError, { toJSON: () => ({ message: "changed", code: "parse-fail" }) });
  const fails = deferralRefusalWireFails(withToJSON, line);
  assert.ok(fails.includes("intakeError"), "inherited toJSON on intakeError refuses: " + fails.join(","));
  // Proof the divergence was real pre-screen: stringify invokes it.
  assert.equal(JSON.parse(JSON.stringify(withToJSON.intakeError!)).message, "changed");
  // Hidden non-enumerable own extra (dropped by stringify):
  const withHidden = structuredClone(res.refusal);
  Object.defineProperty(withHidden.intakeError, "extra", { value: 1 });
  assert.ok(deferralRefusalWireFails(withHidden, line).includes("intakeError"), "hidden own extra on intakeError refuses");
  // Extra ENUMERABLE key (message+code+one more) also refuses (the 2-key contract).
  const withThird = structuredClone(res.refusal);
  (withThird.intakeError as unknown as Record<string, unknown>).more = 3;
  assert.ok(deferralRefusalWireFails(withThird, line).includes("intakeError"), "3-key intakeError refuses");
  // A throwing getter on message must NOT propagate (screen refuses
  // the accessor without invoking it):
  const withGetter = structuredClone(res.refusal);
  Object.defineProperty(withGetter.intakeError, "message", { get: (): never => { throw new Error("err getter"); }, enumerable: true });
  assert.doesNotThrow(() => deferralRefusalWireFails(withGetter, line));
  assert.ok(deferralRefusalWireFails(withGetter, line).includes("intakeError"));
});

test("c6-f2-polluted-intrinsic (audit cycle 6, F2): Object.prototype.toJSON (the Firefox-era attack) makes stringify diverge for EVERY plain object — the screen refuses while the intrinsic is polluted", () => {
  const { line, res } = policyFixture();
  assert.equal(res.status, "produced");
  if (res.status !== "produced") return;
  assert.deepEqual(deferralRefusalWireFails(res.refusal, line), [], "clean policy record passes (unpolluted)");
  Object.defineProperty(Object.prototype, "toJSON", { value: () => ({ changed: true }), configurable: true, enumerable: false });
  try {
    const fails = deferralRefusalWireFails(res.refusal, line);
    assert.ok(fails.includes("sourcePayload-wire-safe"), "polluted Object.prototype.toJSON refuses the payload: " + fails.join(","));
    // Proof: stringify of the ACCEPTED clean payload diverges under pollution:
    const persisted = JSON.parse(JSON.stringify(res.refusal.sourcePayload));
    assert.notDeepEqual(persisted, res.refusal.sourcePayload, "stringify really did rewrite the bytes (the class the guard closes)");
  } finally {
    delete (Object.prototype as unknown as { toJSON?: unknown }).toJSON;
  }
  assert.deepEqual(deferralRefusalWireFails(res.refusal, line), [], "clean again after un-pollution");
  // Array.prototype.toJSON too (the historical vector):
  const arr = structuredClone(res.refusal);
  Object.defineProperty(Array.prototype, "toJSON", { value: () => ["MUT"], configurable: true, enumerable: false });
  try {
    assert.ok(deferralRefusalWireFails(arr, line).includes("sourcePayload-wire-safe"), "polluted Array.prototype.toJSON refuses");
  } finally {
    delete (Array.prototype as unknown as { toJSON?: unknown }).toJSON;
  }
});

test("c6-f3-record-hostile (audit cycle 6, F3): the EXPORTED checker never throws on a hostile in-memory record — throwing getter on record fields and proxy traps fail closed as record-hostile", () => {
  const { line, res } = policyFixture();
  assert.equal(res.status, "produced");
  if (res.status !== "produced") return;
  // Throwing getter on the RECORD's own submissionId:
  const rec = structuredClone(res.refusal);
  Object.defineProperty(rec, "submissionId", { get: (): never => { throw new Error("record getter"); }, enumerable: true });
  let f: string[] = [];
  assert.doesNotThrow(() => { f = deferralRefusalWireFails(rec, line); }, "record getter never propagates");
  assert.deepEqual(f, ["record-hostile"], "hostile record fails closed: " + f.join(","));
  // Exotic proxy over the payload with a throwing getPrototypeOf trap:
  const hostile = structuredClone(res.refusal);
  const target = (hostile.sourcePayload ?? {}) as object;
  (hostile as { sourcePayload: unknown }).sourcePayload = new Proxy(target, {
    getPrototypeOf(): never { throw new Error("proxy trap"); },
  });
  let f2: string[] = [];
  assert.doesNotThrow(() => { f2 = deferralRefusalWireFails(hostile, line); }, "proxy trap never propagates");
  assert.ok(f2.includes("sourcePayload-wire-safe") || f2.includes("record-hostile"), "payload proxy fails closed: " + f2.join(","));
  // Throwing trap on getOwnPropertyDescriptor for the malformed arm:
  const m = malformedFixture();
  assert.equal(m.res.status, "produced");
  if (m.res.status !== "produced") return;
  const hostile2 = structuredClone(m.res.refusal);
  (hostile2 as { intakeError: unknown }).intakeError = new Proxy({ message: "bad", code: "c" }, {
    getOwnPropertyDescriptor(): never { throw new Error("gopd trap"); },
  });
  let f3: string[] = [];
  assert.doesNotThrow(() => { f3 = deferralRefusalWireFails(hostile2, m.line); });
  assert.ok(f3.includes("intakeError") || f3.includes("record-hostile"), "intakeError proxy fails closed: " + f3.join(","));
});

// G5P-R8-1 fix (audit round-8 F1): canonicalUnion's documented order is
// UTF-8 BYTE order, but the sort was the default (UTF-16 code-unit)
// comparator. A supplementary-plane path (emoji, U+1F600 → surrogate
// pair D83D DE00, leading unit 0xD83D) sorts BELOW a BMP private-use
// path (U+E000 → 0xE000) in UTF-16 order, but ABOVE it in UTF-8 byte
// order (F0-prefixed 4-byte sequence vs ED-prefixed 3-byte). This pins
// the byte-order form explicitly; the old comparator failed it.
test("G5P-R8-1: canonicalUnion sorts supplementary-plane paths in UTF-8 byte order, not UTF-16", () => {
  const u = canonicalUnion([["Afile", "\uE000file", "😀file", "zfile", "a"]]);
  assert.equal(u.wildcard, false);
  // UTF-8 byte order: "Afile" < "a" < "zfile" < "\uE000file"(ED…) < "😀file"(F0…)
  assert.deepEqual(
    [...u.paths],
    ["Afile", "a", "zfile", "\uE000file", "😀file"],
    "byte order (not the default UTF-16 order, which would hoist 😀file below \\uE000file)",
  );
  // the default comparator demonstrably disagreed (mutation sentinel):
  const naive = ["Afile", "a", "zfile", "\uE000file", "😀file"].slice().sort();
  assert.notDeepEqual(naive, [...u.paths], "the pinned order must differ from UTF-16 default sort");
});

// G5P-R10-1 fix (flash audit round-10 F1): authority prefixes were
// NFC-normalized but NOT segment-canonicalized, while scope paths
// arrive fully canonical — an equivalent deny spelling (`src/./secret`,
// `src//secret`) matched nothing and the deny was bypassed by PATH
// SPELLING (probe: intersectAuthority over scope ["src/secret/file"]
// with deny ["src/./secret"] returned ok:true). Authority entries now
// ride the same canonicalPath; a root-canonicalizing deny (".") is
// deny-ALL fail-closed, a root-canonicalizing allow grants nothing.
test("G5P-R10-1: authority prefixes are segment-canonicalized — a deny is never bypassed by spelling", () => {
  const scope = canonicalUnion([["src/secret/file"]]);
  for (const denyForm of ["src/./secret", "src//secret", "./src/secret"]) {
    const res = intersectAuthority(scope, { allow: ["src"], deny: [denyForm] });
    assert.equal(res.ok, false, `deny "${denyForm}" must refuse the path beneath it (was a spelling bypass)`);
  }
  // A nested deny under a canonicalized spelling drops the allow whole
  // in the wildcard case too (the F1/F2 cycle-1/2 drop rule).
  const wild = intersectAuthority({ wildcard: true, paths: ["*"] }, { allow: ["src"], deny: ["src/./secret"] });
  assert.equal(wild.ok, true);
  if (!wild.ok) throw new Error("unreachable: drop rule keeps the wildcard case ok");
  assert.deepEqual(wild.effective, [], "allow src is dropped whole: deny src/./secret is nested in it");
  assert.deepEqual(wild.excluded, ["src"]);
  // A root-canonicalizing DENY ("." = the repo root) denies everything,
  // fail-closed — in both scope modes.
  const wildAll = intersectAuthority({ wildcard: true, paths: ["*"] }, { allow: ["src", "docs"], deny: ["."] });
  if (!wildAll.ok) throw new Error("unreachable");
  assert.deepEqual(wildAll.effective, [], "a root deny drops every allow prefix");
  const concreteAll = intersectAuthority(canonicalUnion([["a.ts"]]), { allow: ["*"], deny: ["./"] });
  assert.equal(concreteAll.ok, false, "a root deny makes every concrete path unauthorized");
  // A root-canonicalizing ALLOW grants NOTHING (fail-closed in the
  // authorization direction — the empty-prefix allow is never a "*"
  // by accident of normalization).
  const rootAllow = intersectAuthority(canonicalUnion([["a.ts"]]), { allow: ["."], deny: [] });
  assert.equal(rootAllow.ok, false, "a root allow does NOT authorize a concrete path");
  // Equivalence check: canonical spellings keep working unchanged.
  const okCase = intersectAuthority(scope, { allow: ["src"], deny: ["src/other"] });
  assert.equal(okCase.ok, true);
  assert.deepEqual(okCase.effective, ["src/secret/file"]);
});

// G5P-R11-1 fix (terra audit round-6 F1): the round-10 canonicalization
// removed `.` segments but RETAINED `..` (canonicalPath's validated-
// input domain never carries it), so a deny spelled `src/tmp/../secret`
// was prefix-distinct from canonical `src/secret` — the deny bypass
// reopened one spelling over. `..` in an authority entry now fails
// closed on its side: deny => deny-ALL, allow => grants nothing and
// is reported in excluded.
test("G5P-R11-1: a '..'-bearing authority entry fails closed — never silently ignored", () => {
  const scope = canonicalUnion([["src/secret/file"]]);
  for (const denyForm of ["src/tmp/../secret", "x/..", "../src"]) {
    const res = intersectAuthority(scope, { allow: ["src"], deny: [denyForm] });
    assert.equal(res.ok, false, `deny "${denyForm}" must refuse (uninterpretable denial = deny-all)`);
  }
  const wild = intersectAuthority({ wildcard: true, paths: ["*"] }, { allow: ["src", "docs"], deny: ["a/../a"] });
  assert.equal(wild.ok, true);
  assert.deepEqual(wild.effective, [], "an uninterpretable deny drops every allow");
  // A malformed ALLOW grants nothing and is REPORTED (never vanishes).
  const badAllow = intersectAuthority({ wildcard: true, paths: ["*"] }, { allow: ["x/..", "docs"], deny: [] });
  assert.equal(badAllow.ok, true);
  assert.deepEqual(badAllow.effective, ["docs"], "the '..'-allow contributes nothing to effective");
  assert.deepEqual(badAllow.excluded, ["x/.."], "the malformed grant is reported for escalation");
  // Concrete-scope mode: a malformed allow leaves the path unauthorized
  // (no grant exists that covers it) — fail-closed.
  const concrete = intersectAuthority(scope, { allow: ["src/./../src"], deny: [] });
  assert.equal(concrete.ok, false, "a '..'-bearing allow never authorizes a concrete path");
});

// G5P-R12-1 fix (terra audit round-7 F1): an allow entry that
// CANONICALIZES to "" (".", "./x/..") is root — it grants nothing —
// but the wildcard branch returned it in `effective` as the empty-
// string prefix. It is now excluded (reported, never effective),
// matching the R10-1 promise for root-canonicalizing allows.
test("G5P-R12-1: a root-canonicalizing allow is excluded from effective, never an empty prefix", () => {
  const wild = intersectAuthority({ wildcard: true, paths: ["*"] }, { allow: [".", "src"], deny: [] });
  assert.equal(wild.ok, true);
  assert.deepEqual(wild.effective, ["src"], "the root-grant never appears as an empty effective prefix");
  assert.deepEqual(wild.excluded, ["."], "the root-grant is reported (original spelling) for escalation");
  // Root-grant alone: effective is empty, refusal is NOT the posture (nothing was granted).
  const alone = intersectAuthority({ wildcard: true, paths: ["*"] }, { allow: ["./x/.."], deny: [] });
  assert.equal(alone.ok, true);
  assert.deepEqual(alone.effective, []);
  assert.deepEqual(alone.excluded, ["./x/.."]);
  // Concrete scope was already fail-closed here — regression pin.
  const concrete = intersectAuthority(canonicalUnion([["src/x.ts", "a/y.ts"]]), { allow: ["."], deny: [] });
  assert.equal(concrete.ok, false, "a root-grant covers no concrete path");
  // NFD/NFC insensitive: "。<fullwidth?>" stays simple — use composed/decomposed '.' variants via NFC no-op plus deny interplay: a deny-all still wins over mixed allows.
  const mixed = intersectAuthority({ wildcard: true, paths: ["*"] }, { allow: [".", "docs"], deny: ["docs/secret"] });
  assert.equal(mixed.ok, true);
  assert.deepEqual(mixed.effective, [], "nested-deny drops docs; root-grant is excluded, not effective");
  assert.deepEqual(mixed.excluded, [".", "docs"]);
});

// G5P-R13-1 fix (audit round-8 F1): the `"*"` exemption in `canonAuth`
// was literal, but comparisons run over CANONICAL strings — an allow
// spelled `./*`, `*//`, `././*`, `.//*`, or `./*#anchor` collapsed to
// the `"*"` MARKER via `canonicalPath` and became a whole-repo grant
// (glob back door: `validateScopeRef` refuses glob chars on the SCOPE
// side, but EpisodeAuthority entries never pass it — the contract
// admits exactly one wildcard spelling, the literal `"*"`). Such an
// allow now grants NOTHING and is reported in `excluded`; such a deny
// sets deny-ALL explicitly.
test("G5P-R13-1: a pre-canonical wildcard authority entry is no glob back door", () => {
  const variants = ["./*", "*//", "././*", ".//*", "./*#anchor"];
  for (const v of variants) {
    // Concrete scope: the collapsed-marker allow authorizes nothing —
    // the exact probe from the audit round (secret file, allow ["./*"]).
    const r = intersectAuthority(canonicalUnion([["src/secret/file"]]), { allow: [v], deny: [] });
    assert.equal(r.ok, false, `${v} must not authorize a concrete path`);
    if (!r.ok) assert.deepEqual(r.unauthorized, ["src/secret/file"]);
    // Wildcard scope: excluded (reported, original spelling), never effective.
    const w = intersectAuthority({ wildcard: true, paths: ["*"] }, { allow: [v, "src"], deny: [] });
    assert.equal(w.ok, true);
    assert.deepEqual(w.effective, ["src"], `${v} never appears in effective`);
    assert.deepEqual(w.excluded, [v], `${v} is reported for escalation`);
    // Deny side: fail-closed deny-ALL (was already covered-by-marker;
    // pinned so a future `covered` change cannot loosen it).
    const d = intersectAuthority(canonicalUnion([["src/x"]]), { allow: ["src"], deny: [v] });
    assert.equal(d.ok, false, `${v} as deny denies every path`);
  }
  // The literal marker keeps working — regression pin.
  const star = intersectAuthority(canonicalUnion([["src/x"]]), { allow: ["*"], deny: [] });
  assert.equal(star.ok, true);
  assert.deepEqual(star.effective, ["src/x"]);
  // `..` precedence: x/../* canonicalizes to "x/../*" (canonicalPath
  // RETAINS `..`) — it stays in the R11-1 malformed class, not this one.
  const dot = intersectAuthority({ wildcard: true, paths: ["*"] }, { allow: ["x/../*"], deny: [] });
  assert.equal(dot.ok, true);
  assert.deepEqual(dot.effective, [], "the '..'-bearing entry grants nothing");
  assert.deepEqual(dot.excluded, ["x/../*"]);
});

// G5P-R13-2 (audit OF the R13-1 fix): the concrete-scope branch used
// to return without any clause report, so a dropped malformed allow
// vanished silently whenever a DIFFERENT allow (or the unauthorized
// verdict alone) decided the outcome — probe: scope ["src/x"], allow
// ["./*","src"] returned excluded:[] even though the "./*" clause was
// refused interpretation. The R11-1 "reported, never silently
// vanished" policy now holds on BOTH branches and BOTH arms: every
// dropped allow clause (star-collapse, root-canonicalizing,
// `..`-malformed) rides out in `excluded` with its NFC-normalized
// input spelling, byte-sorted, whatever else the authority list contains.
test("G5P-R13-2: a dropped allow clause is reported on the concrete branch too — never silently vanished", () => {
  // The audit probe: malformed clause + a VALID allow that carries
  // the scope — ok:true, the valid grant effective, the clause reported.
  const mixed = intersectAuthority(canonicalUnion([["src/x"]]), { allow: ["./*", "src"], deny: [] });
  assert.equal(mixed.ok, true);
  assert.deepEqual(mixed.effective, ["src/x"]);
  assert.deepEqual(mixed.excluded, ["./*"], "the star-collapse clause is escalated, not vanished");
  // ok:false arm: a valid allow that does NOT cover the path + all
  // three clause classes — every dropped clause reported alongside
  // the unauthorized verdict, byte order.
  const all3 = intersectAuthority(canonicalUnion([["docs/y"]]), { allow: ["x/..", ".", "*//"], deny: [] });
  assert.equal(all3.ok, false);
  assert.deepEqual(all3.unauthorized, ["docs/y"]);
  assert.deepEqual(all3.excluded, ["*//", ".", "x/.."], "byte order: '*'(0x2A) < '.'(0x2E)");
  // ok:false arm with a GRANTING valid allow + deny: the granted
  // outcome stands (fail-closed via deny) and the clause still rides.
  const denied = intersectAuthority(canonicalUnion([["src/x"]]), { allow: ["src", "././*"], deny: ["src/x"] });
  assert.equal(denied.ok, false, "the deny still refuses the path");
  assert.deepEqual(denied.unauthorized, ["src/x"]);
  assert.deepEqual(denied.excluded, ["././*"]);
  // Input spelling is retained but NFC-normalized, including anchors;
  // escalation consumers must not assume byte-identical policy text.
  const unicode = intersectAuthority(canonicalUnion([["src/x"]]), {
    allow: ["src", "./*#cafe\u0301", ".#cafe\u0301", "x/..#cafe\u0301"], deny: [],
  });
  assert.equal(unicode.ok, true);
  assert.deepEqual(unicode.excluded, [".#café", "./*#café", "x/..#café"]);
  // Clean concrete scope keeps excluded EMPTY — regression pin: the
  // report is only for clauses the derivation actually dropped.
  const clean = intersectAuthority(canonicalUnion([["src/x"]]), { allow: ["src"], deny: [] });
  assert.equal(clean.ok, true);
  assert.deepEqual(clean.excluded, [], "no dropped clause, no report");
});
const SURR = "bad\ud800id";

test("round-15e: scopeRefs lone-surrogate entries refuse at validateScopeRef (lone-surrogate code)", () => {
  assert.equal(validateScopeRef(SURR), "lone-surrogate");
  assert.equal(validateScopeRef(`src/${SURR}`), "lone-surrogate");
  assert.equal(validateScopeRef("src/a.ts"), null, "non-vacuity: clean ref passes");
  assert.equal(validateScopeRefs([SURR]).ok, false);
  assert.equal(validateScopeRefs(["src/a.ts"]).ok, true);
});
