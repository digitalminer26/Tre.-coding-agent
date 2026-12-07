/**
 * G5 step 3 — `tre-canonical-json/1` conformance. THE CI HARD GATE
 * (mapping C1-F6): the contract's OWN shipped vectors (§14.12.3,
 * docs/11 schema:8105ff, vectors 1–10) run here verbatim — "the
 * vectors live in the contract, so 'the module will ship them
 * later' cannot be the answer to a defect" — plus the mapping's
 * named ADDITIONAL (non-contract-listed) vectors, labeled as such
 * (C3-F3: the CI hard gate is the contract's own vector set, not
 * extra invented vectors), the differential vectors against
 * `fold.ts#canonicalJson` over the overlap domain (Q6 answer (a)),
 * the 1 MiB cap (C1-F6), and the GR-f digest-substrate vectors that
 * live with the canonicalizer (`gr-f-digest-excludes-self-field`,
 * `gr-f-digest-nfc-equivalence`, `gr-f-digest-nfc-key-dup-refused`).
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  CANON_VERSION,
  CANON_MAX_BYTES,
  OBJECT_KEY_SCAN_CAP,
  CanonError,
  canonicalize,
  canonicalValue,
  isCanonical,
  verifyCanonical,
  sha256Hex,
  digestOf,
  digestExcluding,
} from "../src/partition/canon.js";
import { canonicalJson as foldCanonical } from "../src/findings/fold.js";

/* helpers ---------------------------------------------------------- */

const CANON = (src: string): string => canonicalize(src);

const REFUSED = (src: string, code: string): void => {
  assert.throws(
    () => canonicalize(src),
    (e: unknown) => e instanceof CanonError && e.code === code,
    `expected refusal (${code}) for ${JSON.stringify(src)}`,
  );
};

/* =========================================================================
 * THE CONTRACT'S OWN VECTORS (§14.12.3, docs/11:8105ff) — verbatim,
 * normative. A canonicalizer that cannot reproduce EVERY vector is a
 * version bump (tre-canonical-json/2), never a silent change.
 * ========================================================================= */

test("canon-vector-1: {\"a\":20.0} → {\"a\":20} (trailing-zero strip, money integral)", () => {
  assert.equal(CANON('{"a":20.0}'), '{"a":20}');
});

test("canon-vector-2: {\"a\":1.50,\"b\":0.000001,\"c\":-0.0} → {\"a\":1.5,\"b\":0.000001,\"c\":0}", () => {
  assert.equal(CANON('{"a":1.50,"b":0.000001,"c":-0.0}'), '{"a":1.5,"b":0.000001,"c":0}');
});

test("canon-vector-3: {\"a\":1e3} → REFUSED (exponent)", () => {
  REFUSED('{"a":1e3}', "number-exponent");
});

test("canon-vector-4: {\"a\":0.1234567} → REFUSED (7 fractional digits)", () => {
  REFUSED('{"a":0.1234567}', "number-precision");
});

test("canon-vector-5: {\"a\":9007199254740992} → REFUSED (2^53 exclusive edge)", () => {
  REFUSED('{"a":9007199254740992}', "number-range");
});

test("canon-vector-6: {\"a\":9007199254740991} → accepted unchanged", () => {
  assert.equal(CANON('{"a":9007199254740991}'), '{"a":9007199254740991}');
});

test("canon-vector-7: inter-token whitespace parses and strips; string whitespace untouched; whitespace inside a numeric literal refused (corrected v10 c8-M9)", () => {
  assert.equal(CANON('{"a": 20.0 }'), '{"a":20}');
  assert.equal(CANON('{"a":" 20.0 "}'), '{"a":" 20.0 "}');
  REFUSED("{a:1 0}", "malformed"); // whitespace inside a numeric literal
});

test("canon-vector-8: NFC-equal duplicate keys REFUSED (U+0065 U+0301 vs U+00E9)", () => {
  REFUSED('{"\u0065\u0301":1,"\u00e9":2}', "duplicate-key");
});

test("canon-vector-9: byte-order key sort incl. empty key before ASCII", () => {
  assert.equal(
    CANON('{"b":1,"a":[true,null],"":1}'),
    '{"":1,"a":[true,null],"b":1}',
  );
});

test("canon-vector-10: minimal escaping — backslash, quote, \\t short form; raw BEL → \\u0007", () => {
  // Source: {"a":"x\\y\"z\t" + RAW BEL (schema:8119 spells the
  // control char literally) }. Canonical: every escape re-emitted,
  // BEL as \u0007.
  const src = '{"a":"x\\\\y\\"z\\t\u0007"}';
  assert.equal(CANON(src), '{"a":"x\\\\y\\"z\\t\\u0007"}');
});

/* ============ ADDITIONAL (non-contract-listed) vectors — labeled ====== */

test("canon-additional-U0001: U+0001 → \\u0001 (mapping-retained, NOT contract-listed; C3-F3 labeling)", () => {
  assert.equal(CANON('{"a":"\u0001"}'), '{"a":"\\u0001"}');
  // the escaped source form canonicalizes identically
  assert.equal(CANON('{"a":"\\u0001"}'), '{"a":"\\u0001"}');
});

test("canon-additional-C1-raw: C1 (0x80–0x9F) permitted RAW, never escaped (C4-F2 — escaping would change digests)", () => {
  const src = '{"a":"\u0085"}'; // NEL raw
  assert.equal(CANON(src), '{"a":"\u0085"}'); // stays raw
  assert.ok(!CANON(src).includes("\\u"));
});

test("canon-additional-shortest-escapes: \\b \\f \\n \\r short forms round-trip from raw and escaped sources", () => {
  assert.equal(CANON('{"a":"\b\f\n\r"}'), '{"a":"\\b\\f\\n\\r"}');
  assert.equal(CANON('{"a":"\\b\\f\\n\\r"}'), '{"a":"\\b\\f\\n\\r"}');
});

test("canon-additional-DEL-raw: DEL (0x7F) is not a JSON-required escape — raw passthrough", () => {
  assert.equal(CANON('{"a":"\u007f"}'), '{"a":"\u007f"}');
});

test("canon-additional-utf8-key-order: key sort is UTF-8 BYTE order, not UTF-16 code-unit order", () => {
  // U+E000 encodes EE 80 80; U+1F600 encodes F0 9F 98 80 — byte
  // order puts U+E000 first; a UTF-16 sort would lead with the
  // surrogate pair (0xD83D < 0xE000).
  const src = '{"\u{1F600}":2,"\uE000":1}';
  assert.equal(CANON(src), '{"\uE000":1,"\u{1F600}":2}');
});

test("canon-additional-scaled-bound: 2^53−1 with a fractional tail and the exact negative edge", () => {
  assert.equal(CANON('{"a":-9007199254740991}'), '{"a":-9007199254740991}');
  REFUSED('{"a":-9007199254740992}', "number-range"); // symmetric bound
  REFUSED('{"a":9007199254740991.1}', "number-range"); // scaled overflow
});

// F3 fix (audit cycle-1): schema v10 c8-M9 pins the bound on the
// SCALED integer — "value × 10^6 for decimals, the value ITSELF for
// integers". v1 checked decimals against (2^53−1)×10^6 and admitted
// 9007199254.740992 (scaled = 2^53, one PAST the closed bound).
test("canon-f3-scaled-bound: decimals bound at scaled 2^53−1, integers at 2^53−1", () => {
  // The exact decimal edge: scaled 9007199254740991 ⇒ accepted.
  assert.equal(CANON('{"a":9007199254.740991}'), '{"a":9007199254.740991}');
  REFUSED('{"a":9007199254.740992}', "number-range"); // scaled 2^53 — refused
  REFUSED('{"a":-9007199254.740992}', "number-range"); // symmetric
  // Trailing-zero forms are the same VALUE domain: 9007199254.7409920
  // has 7 fractional digits (refused on precision, before range).
  REFUSED('{"a":9007199254.7409920}', "number-precision");
  // A decimal that integer-strips INSIDE the bound: 9007199254740991.0
  // is the integer 9007199254740991 — but its SOURCE is a decimal, so
  // the scaled rule governs: 9007199254740991 × 10^6 ≫ 2^53−1 ⇒
  // refused. The integer form (no fraction) is the accepted spelling.
  REFUSED('{"a":9007199254740991.0}', "number-range");
  // The integer axis is checked on the value itself (vector 6):
  assert.equal(CANON('{"a":9007199254740991}'), '{"a":9007199254740991}');
  // canonicalValue (in-memory) agrees with the parser on both axes.
  // NOTE: the nearest double to 9007199254.740991 has shortest
  // round-trip "9007199254.740992" — scaled 2^53 — so the in-memory
  // literal at the edge is (correctly) REFUSED: the domain is double
  // values, and no double strictly inside the last scaled step exists.
  assert.throws(() => canonicalValue(9007199254.740991), (e: unknown) => e instanceof CanonError && e.code === "number-range");
  assert.throws(() => canonicalValue(9007199254.7409921), (e: unknown) => e instanceof CanonError && e.code === "number-range"); // not representable
  assert.throws(() => canonicalValue(9007199254740991.5), (e: unknown) => e instanceof CanonError && e.code === "number-range"); // .5 tail: scaled overflow
  assert.equal(canonicalValue(9007199254.74099), "9007199254.74099"); // one step inside
});

test("canon-additional-trailing-zeros-and-sign-normalization", () => {
  assert.equal(CANON('{"a":1.500000,"b":-0,"c":0.0,"d":100.000001}'), '{"a":1.5,"b":0,"c":0,"d":100.000001}');
});

test("canon-additional-leading-zeros-and-forms-refused", () => {
  REFUSED('{"a":01}', "malformed"); // leading zero
  REFUSED('{"a":+1}', "malformed"); // leading plus
  REFUSED('{"a":-}', "malformed");
  REFUSED('{"a":.5}', "malformed"); // no leading digit
  REFUSED('{"a":1.}', "malformed"); // empty fraction
  REFUSED('{"a":1E+3}', "number-exponent"); // uppercase exponent too
  REFUSED('{"a":1.5e-2}', "number-exponent");
});

test("canon-additional-structural-refusals", () => {
  REFUSED("", "empty-input");
  REFUSED('{"a":1', "malformed");
  REFUSED('{"a":1,}', "malformed");
  REFUSED("[1,2,]", "malformed");
  REFUSED('{"a":1} {"b":2}', "trailing-content");
  REFUSED("nul", "malformed");
  REFUSED("truex", "trailing-content");
  REFUSED('{"a":"unterminated}', "malformed");
  REFUSED('{"a":"\\q"}', "invalid-escape");
  REFUSED('{"a":"\\u12"}', "invalid-escape");
  REFUSED('{"a":"\\uZZZZ"}', "invalid-escape");
  REFUSED('{"a":"\uD800"}', "lone-surrogate");
});

test("canon-additional-escaped-solidus-folds: \\/ canonicalizes to raw / (shortest escaping)", () => {
  assert.equal(CANON('{"a":"\\/"}'), '{"a":"/"}');
});

test("canon-additional-lone-surrogate-legal-only-in-pairs", () => {
  // a valid pair round-trips raw (non-BMP permitted raw content)
  assert.equal(CANON('{"a":"\u{1F600}"}'), '{"a":"\u{1F600}"}');
});

// F4 fix (audit cycle-1): object KEYS get the same lone-surrogate
// screen as string VALUES. canonicalValue used to emit {"\ud800":1} —
// bytes its own parser refuses with `lone-surrogate`, breaking the
// fixed-point property on the key axis.
test("canon-f4-surrogate-keys: lone surrogates in keys refuse at both doors; legal pairs round-trip", () => {
  assert.throws(() => canonicalValue({ "\ud800": 1 }), (e: unknown) => e instanceof CanonError && e.code === "lone-surrogate");
  assert.throws(() => canonicalValue({ "a\udc00b": 1 }), (e: unknown) => e instanceof CanonError && e.code === "lone-surrogate");
  // parser door: the escape form is refused too (it always was)
  REFUSED('{"\\ud800":1}', "lone-surrogate");
  // legal pairs in keys keep round-tripping:
  const src = '{"\u{1F600}":1}';
  assert.equal(CANON(src), src);
  assert.equal(canonicalValue({ "\u{1F600}": 1 }), src);
  // fixed point on the key axis: canonicalValue output re-canonicalizes
  const out = canonicalValue({ "\u{1F600}x": { "y\u{1F600}": [1, "z"] } });
  assert.ok(isCanonical(out), "canonicalValue output is canonicalize-parseable and stable");
  assert.equal(canonicalize(out), out);
});

test("canon-additional-fixed-point: canonical bytes are a fixed point of canonicalize", () => {
  const docs = [
    '{"a":20}',
    '{"":1,"a":[true,null],"b":1}',
    '{"a":"x\\\\y\\"z\\t\\u0007"}',
    '{"a":[[[]],[{}],null,true,false,0,-0.5,"é"]}',
  ];
  for (const d of docs) {
    const c = CANON(d);
    assert.equal(CANON(c), c, `fixed point for ${d}`);
    assert.ok(isCanonical(c));
  }
  assert.ok(!isCanonical('{"a":20.0}')); // non-canonical stored form
  assert.ok(!isCanonical("{ }"));
});

test("canon-additional-1mib-cap: canonical output larger than 1 MiB is refused at canonicalization (C1-F6)", () => {
  assert.equal(CANON_MAX_BYTES, 1024 * 1024);
  // one string just over the cap
  const big = "x".repeat(CANON_MAX_BYTES);
  REFUSED(`"${big}"`, "over-cap");
  // just under: accepted (bytes = cap exactly minus overhead)
  const fits = "x".repeat(CANON_MAX_BYTES - 4);
  assert.equal(CANON(`"${fits}"`).length, CANON_MAX_BYTES - 2);
});

test("canon-additional-whitespace-equal-blobs: whitespace variants collapse to one canonical blob (the intake rule vector 7 cites)", () => {
  const a = CANON('{ "b" : [ 1 , 2 ] , "a" : 20.0 }');
  const b = CANON('{"b":[1,2],"a":20}');
  assert.equal(a, b);
  assert.equal(sha256Hex(a), sha256Hex(b));
});

/* ======================= canonicalValue (JS values) ================== */

test("canonValue: same domain — NFC, byte sort, closed numbers, -0→0", () => {
  assert.equal(canonicalValue({ b: 1, a: [true, null], "": 1 }), '{"":1,"a":[true,null],"b":1}');
  assert.equal(canonicalValue({ "\u00e9": 1 }), CANON('{"\u00e9":1}'));
  assert.equal(canonicalValue(-0), "0");
  assert.equal(canonicalValue(20.0), "20");
  assert.equal(canonicalValue(0.000001), "0.000001");
  assert.equal(canonicalValue(9007199254740991), "9007199254740991");
});

test("canonValue: NFC-equal duplicate keys on one JS object REFUSED (vector 8 shape)", () => {
  const obj = { "\u0065\u0301": 1, "\u00e9": 2 } as Record<string, number>;
  assert.throws(
    () => canonicalValue(obj),
    (e: unknown) => e instanceof CanonError && e.code === "duplicate-key",
  );
});

test("canonValue: domain refusals — non-finite, 2^53 edge, float artifact, sparse, unsupported", () => {
  assert.throws(() => canonicalValue(Number.NaN), (e: unknown) => e instanceof CanonError && e.code === "non-finite");
  assert.throws(() => canonicalValue(Infinity), (e: unknown) => e instanceof CanonError && e.code === "non-finite");
  assert.throws(() => canonicalValue(2 ** 53), (e: unknown) => e instanceof CanonError && e.code === "number-range");
  assert.equal(canonicalValue(2 ** 53 - 1), "9007199254740991");
  // a binary-float artifact (String form has 17 sig digits) — the
  // closed form refuses it; NEVER rounded.
  assert.throws(
    () => canonicalValue(0.1 + 0.2),
    (e: unknown) => e instanceof CanonError && (e.code === "number-precision" || e.code === "malformed"),
  );
  const sparse: number[] = [1];
  sparse[3] = 4; // hole at 1..2
  delete sparse[2];
  assert.throws(() => canonicalValue(sparse), (e: unknown) => e instanceof CanonError && e.code === "sparse-array");
  assert.throws(() => canonicalValue(undefined), (e: unknown) => e instanceof CanonError && e.code === "unsupported-type");
  assert.throws(() => canonicalValue(() => 1), (e: unknown) => e instanceof CanonError && e.code === "unsupported-type");
  assert.throws(() => canonicalValue(new Date(0)), (e: unknown) => e instanceof CanonError && e.code === "unsupported-type");
});

test("canonValue: bigint within ±(2^53−1); outside refused; −0n → 0", () => {
  assert.equal(canonicalValue(9007199254740991n), "9007199254740991");
  assert.equal(canonicalValue(-0n), "0");
  assert.throws(() => canonicalValue(2n ** 53n), (e: unknown) => e instanceof CanonError && e.code === "number-range");
});

test("cycle-17/18 terra: an out-of-range huge bigint refuses with O(1) work — NO value conversion, no digit-derived field, bounded message", () => {
  // The refusal path went through TWO bounded-work failures the
  // auditor caught: v1 interpolated the decimal form (1,204,185-char
  // message, ~119 ms for 2^4M); v2 computed mag.toString(2).length —
  // still an O(bits) string allocation (auditor instrumented
  // BigInt.prototype.toString and saw the 8,000,001-char radix-2
  // build). v3's contract is what this test pins, in the auditor's
  // own style: (a) refuse with a CONSTANT-SHAPE message derived from
  // sign + bound-comparison only (no digit count of any radix),
  // (b) ZERO calls to BigInt.prototype.toString during the refusal,
  // (c) refusal time magnitude-independent.
  const orig = BigInt.prototype.toString;
  const calls: Array<[number | undefined, number]> = [];
  (BigInt.prototype as { toString(radix?: number): string }).toString = function (radix?: number) {
    const s = orig.call(this, radix);
    calls.push([radix, s.length]);
    return s;
  };
  const probe = (bits: number) => {
    calls.length = 0;
    const t = performance.now();
    try { canonicalValue(1n << BigInt(bits)); throw new Error("must refuse"); }
    catch (e) {
      const dur = performance.now() - t;
      assert.ok(e instanceof CanonError && e.code === "number-range", "still a number-range refusal");
      return { dur, len: (e as CanonError).message.length, message: (e as CanonError).message, conversions: calls.length };
    }
  };
  try {
    const small = probe(1024);
    const huge = probe(8_000_000);
    // (b) THE load-bearing assertion: the refusal converts nothing.
    assert.equal(huge.conversions, 0, `refusal must not call BigInt#toString at all (v2 built an ${"8,000,001"}-char radix-2 string here)`);
    assert.equal(small.conversions, 0, "same on the small side (non-vacuity: the probe itself would record any conversion)");
    // (a) constant-shape message, magnitude-independent.
    assert.ok(huge.len < 256, `message is a fixed shape (got ${huge.len}; pre-fix v1: 1,204,185)`);
    assert.match(huge.message, /too-large non-negative bigint/, "refusal names the direction, not the value");
    assert.ok(huge.len === small.len, "message length identical across magnitudes");
    // (c) time does not scale with magnitude (pre-fix v1: 0 vs 119 ms).
    assert.ok(huge.dur < 10 * (small.dur + 1) + 50, `refusal time bounded (small ${small.dur.toFixed(1)} ms, huge ${huge.dur.toFixed(1)} ms)`);
    // Negative side: too-small, still zero conversions.
    calls.length = 0;
    try { canonicalValue(-(2n ** 7_000_000n)); throw new Error("must refuse"); }
    catch (e) {
      assert.match((e as CanonError).message, /too-small negative bigint/);
      assert.equal(calls.length, 0, "negative refusal converts nothing either");
    }
    // In-domain bigints still serialize exactly — the acceptance path
    // converts once and is bounded by the domain (≤16 decimal digits).
    calls.length = 0;
    assert.equal(canonicalValue(9007199254740991n), "9007199254740991");
    assert.equal(canonicalValue(-0n), "0");
    assert.equal(calls.length, 1, "acceptance path converts once for the in-domain value (−0n takes the constant-\"0\" branch — no conversion)");
  } finally {
    (BigInt.prototype as { toString(radix?: number): string }).toString = orig;
  }
});

test("canonValue agrees with canonicalize on the overlap (decoded documents)", () => {
  const v = { a: [1, "x", { b: true }], c: null };
  assert.equal(canonicalValue(v), CANON(JSON.stringify(v)));
});

/* ================= differential vs fold.ts#canonicalJson ============= */

/* Q6 answer (a): fold.ts stays G1's narrower variant (sorted keys —
 * JS default order, finiteness-only, no NFC, JSON.stringify number
 * forms). The differential vectors pin the OVERLAP domain (pure
 * structures: finite integers within the closed domain, ASCII
 * strings, BMP-safe keys, JSON-stringifiable numbers) where the two
 * agree, and pin the DIVERGENCES explicitly so a future "just reuse
 * fold" shortcut fails CI loudly. */

test("differential-fold: AGREEMENT over the overlap domain", () => {
  const overlap: unknown[] = [
    null,
    true,
    false,
    0,
    1,
    -7,
    123456789,
    4503599627370496, // 2^52, safely representable and form-legal
    "plain ascii",
    "",
    [],
    {},
    [1, [2, [3]]],
    { a: 1, b: [true, null, "x"], c: { d: [] } },
    { Zebra: 1, apple: 2, "_x": 3, "0": 4 },
  ];
  for (const v of overlap) {
    assert.equal(canonicalValue(v), foldCanonical(v), `agreement on ${JSON.stringify(v)}`);
  }
});

test("differential-fold: DIVERGENCES — fold is NOT tre-canonical-json/1 (cycle-0 MAJOR 1 pinned)", () => {
  // (1) numeric domain: fold serializes float artifacts, we refuse.
  assert.doesNotThrow(() => foldCanonical(0.1 + 0.2));
  assert.throws(() => canonicalValue(0.1 + 0.2));
  // (2) exponent form: fold round-trips huge/tiny doubles as e-notation
  const eForm = 1e21; // String(1e21) === "1e+21"
  assert.match(foldCanonical(eForm), /e\+21/);
  assert.throws(() => canonicalValue(eForm), (e: unknown) => e instanceof CanonError && e.code === "number-exponent");
  // (3) NFC: fold passes decomposed keys through, we normalize.
  assert.notEqual(canonicalValue({ "\u0065\u0301": 1 }), foldCanonical({ "\u0065\u0301": 1 }));
  // (4) key ordering diverges for supplementary-plane keys (fold =
  // UTF-16 code units; contract = UTF-8 bytes).
  const keys = { "\u{1F600}": 2, "\uE000": 1 } as Record<string, number>;
  assert.notEqual(canonicalValue(keys), foldCanonical(keys));
  // fold.ts documents its domain as "this module's pure structures"
  // (fold.ts:80–82) — using it for scope/partition digests is
  // non-conforming; these four witnesses are why.
});

/* ============================ digests ================================ */

test("gr-f-digest-excludes-self-field: digestExcluding is computable, stable, and independent of the excluded field's own value", () => {
  const recA = {
    kind: "dispatch-authorization",
    id: "01A",
    ts: 1700000000,
    episodeId: "ep",
    snapshotId: "01P",
    groupIndex: 0,
    retainedFindings: ["f1"],
    effectiveScope: ["src/"],
    scopeDigest: "claim-one",
  };
  const recB = { ...recA, scopeDigest: "claim-two" };
  const d1 = digestExcluding(recA, "scopeDigest");
  const d2 = digestExcluding(recB, "scopeDigest");
  assert.equal(d1, d2, "the excluded field must not change the digest");
  // bound with the record id: a different id ⇒ different digest
  assert.notEqual(d1, digestExcluding({ ...recA, id: "01B" }, "scopeDigest"));
  // a different scope ⇒ different digest
  assert.notEqual(d1, digestExcluding({ ...recA, effectiveScope: ["docs/"] }, "scopeDigest"));
  // the field must exist (caller bug refusal)
  assert.throws(
    () => digestExcluding({ id: "01A" }, "scopeDigest"),
    (e: unknown) => e instanceof CanonError && e.code === "malformed",
  );
});

test("gr-f-digest-nfc-equivalence: decomposed vs precomposed scope paths digest EQUAL", () => {
  const decomposed = { effectiveScope: ["docs/caf\u0065\u0301/readme.md"] };
  const precomposed = { effectiveScope: ["docs/caf\u00e9/readme.md"] };
  assert.equal(digestOf(decomposed), digestOf(precomposed));
});

test("gr-f-digest-nfc-key-dup-refused: two keys distinct pre-NFC, equal post-NFC ⇒ REFUSED per §14.12.3", () => {
  const rec = { path: "x", "\u0065\u0301": 1, "\u00e9": 2 };
  assert.throws(
    () => digestOf(rec),
    (e: unknown) => e instanceof CanonError && e.code === "duplicate-key",
  );
});

test("digest substrate: digestOf == sha256 of canonical bytes; verifyCanonical is the replay door (stored bytes rule)", () => {
  const v = { kind: "partition", cycle: 4, groups: [{ members: ["f1"], scope: ["src/"] }] };
  const bytes = canonicalValue(v);
  assert.equal(digestOf(v), sha256Hex(bytes));
  assert.ok(verifyCanonical(bytes, digestOf(v)));
  assert.ok(!verifyCanonical(bytes + " ", digestOf(v)), "tampered stored bytes never verify");
  assert.equal(
    sha256Hex('{"":1,"a":[true,null],"b":1}'),
    digestOf({ b: 1, a: [true, null], "": 1 }),
    "vector-9 bytes digest",
  );
});

test("version identity: CANON_VERSION is the contract id (a vectors-failing change is tre-canonical-json/2, never silent)", () => {
  assert.equal(CANON_VERSION, "tre-canonical-json/1");
});

// G5P-R1-6 fix (audit round-1 F6): the digestExcluding clone used to
// be a plain `{}`, so `clone["__proto__"] = v` hit the inherited
// setter — an own `__proto__` field was LOST (two distinct records,
// one digest) and an object-valued `__proto__` tripped
// `unsupported-type`. The clone is null-prototype now: `__proto__` is
// an own data property like any other key.
test("G5P-R1-6: digestExcluding preserves an own __proto__ field (null- and object-valued)", () => {
  const withProto = JSON.parse('{"__proto__":null,"scopeDigest":"a"}');
  const plain = { scopeDigest: "a" };
  assert.notEqual(
    digestExcluding(withProto, "scopeDigest"),
    digestExcluding(plain, "scopeDigest"),
    "an own __proto__ is a field like any other: it must change the digest",
  );
  // object-valued __proto__ digests instead of tripping unsupported-type…
  const objProto = JSON.parse('{"__proto__":{"polluted":1},"scopeDigest":"a"}');
  const d = digestExcluding(objProto, "scopeDigest");
  assert.equal(typeof d, "string");
  // …stably, and still independent of the excluded field's own value:
  assert.equal(d, digestExcluding(JSON.parse('{"__proto__":{"polluted":1},"scopeDigest":"ZZZ"}'), "scopeDigest"));
  assert.notEqual(d, digestExcluding(JSON.parse('{"__proto__":{"polluted":2},"scopeDigest":"a"}'), "scopeDigest"));
});

// G5P-R2-4 fix (audit round-3 F4): the MAX_DEPTH 256 screen was
// unvectorized at BOTH doors. 257 nested levels refuse with
// "too-deep" on the parse door (canonicalize) and on canonicalValue;
// exactly 256 still pass (the cap is > 256, closed at 256).
test("G5P-R2-4: documents deeper than 256 refuse with too-deep at both doors; 256 pass", () => {
  const DEEP_SRC = "[".repeat(257) + "1" + "]".repeat(257);
  REFUSED(DEEP_SRC, "too-deep");
  const BOUNDARY_SRC = "[".repeat(256) + "1" + "]".repeat(256);
  assert.equal(canonicalize(BOUNDARY_SRC), BOUNDARY_SRC, "exactly 256 levels is inside the cap");

  let deep: unknown = 1;
  for (let i = 0; i < 257; i++) deep = [deep];
  assert.throws(
    () => canonicalValue(deep),
    (e: unknown) => e instanceof CanonError && e.code === "too-deep",
    "canonicalValue must refuse a 257-deep value",
  );
  let boundary: unknown = 1;
  for (let i = 0; i < 256; i++) boundary = [boundary];
  assert.equal(canonicalValue(boundary), "[".repeat(256) + "1" + "]".repeat(256));
});

// G5P-R9-3 fix (audit round-9 F3): the §14.12.3 "closed without
// excluding money" sentence is amended (docs/11, same section) to
// DECLARE the boundary exclusion: doubles whose shortest-roundtrip
// spelling is exponential (0<|x|<1e-6 — finer than micro-scale, the
// provider-ingest conversion rounds such amounts to whole
// micro-USD BEFORE canonicalization — and |x|≥1e21 past the scaled
// 2^53−1 bound) are OUT OF DOMAIN, refused fail-closed at intake
// (the wave-start `ts` screen calls canonicalValueToken, which
// refuses exactly these) rather than silently re-spelled into a
// lossy fixed-point form. This test pins the declared domain edges.
test("G5P-R9-3: the declared out-of-domain set is refused fail-closed; the closed form includes every in-domain micro-scaled value", () => {
  // Boundary just INSIDE the domain: still represents, and exactly.
  assert.equal(canonicalValue(0.000001), "0.000001", "smallest in-domain positive micro-unit");
  assert.equal(canonicalValue(-0.000001), "-0.000001");
  assert.equal(canonicalValue(Number.MAX_SAFE_INTEGER), String(Number.MAX_SAFE_INTEGER), "2^53−1 integer bound");
  // Out of domain, both directions of the declared exclusion:
  assert.throws(() => canonicalValue(0.0000005), (e: unknown) => e instanceof CanonError, "sub-micro double is declared out-of-domain (provider amounts convert to micro-USD before canonicalization)");
  assert.throws(() => canonicalValue(1e21), (e: unknown) => e instanceof CanonError, "≥1e21 is past the scaled bound");
  // refusal is a NAMED CanonError at intake-screen time — never a raw
  // throw class that could escape a caller's malformed-args funnel.
  assert.throws(() => canonicalValue(0.0000005), CanonError);
});

test("canonicalValue traverses array indices rather than caller-supplied forEach", () => {
  const values = [1, 2];
  Object.defineProperty(values, "forEach", { get() { throw new Error("must not call forEach"); } });
  assert.equal(canonicalValue(values), "[1,2]");
  assert.equal(digestOf(values), digestOf([1, 2]));
});

test("canonicalValue enforces the UTF-8 byte cap incrementally at its exact boundary", () => {
  assert.equal(Buffer.byteLength(canonicalValue("x".repeat(CANON_MAX_BYTES - 2))), CANON_MAX_BYTES);
  assert.throws(() => canonicalValue("x".repeat(CANON_MAX_BYTES - 1)), (e: unknown) => e instanceof CanonError && e.code === "over-cap");
  const fits = "é".repeat((CANON_MAX_BYTES - 2) / 2);
  assert.equal(Buffer.byteLength(canonicalValue(fits)), CANON_MAX_BYTES);
  assert.throws(() => canonicalValue(fits + "é"), (e: unknown) => e instanceof CanonError && e.code === "over-cap");
  assert.throws(() => canonicalValue(["x".repeat(CANON_MAX_BYTES - 4), 0]), (e: unknown) => e instanceof CanonError && e.code === "over-cap");
});

test("cycle-11 terra: a far-over-cap string/key refuses with ZERO character work (no NFC, no surrogate scan before the cap)", () => {
  // Pre-fix, a 20 MiB string ran the lone-surrogate regex and a full
  // NFC normalization to completion BEFORE the byte cap fired —
  // unbounded work the 1 MiB cap was supposed to bound. The O(1)
  // lower-bound pre-check (NFC output >= ceil(units/2) bytes, +2
  // quotes) must refuse it while NEVER calling String#normalize.
  const original = String.prototype.normalize;
  let normalizeCalls = 0;
  let scannedLength = -1;
  (String.prototype as unknown as { normalize: (f?: string) => string }).normalize = function (this: string, ...args: unknown[]) {
    normalizeCalls++;
    scannedLength = this.length;
    return (original as (f?: string) => string).apply(this, args as []);
  };
  const origTest = RegExp.prototype.test;
  let regexScanned: number[] = [];
  (RegExp.prototype as unknown as { test: (s: string) => boolean }).test = function (s: string) {
    if (typeof s === "string" && s.length > CANON_MAX_BYTES) regexScanned.push(s.length);
    return origTest.call(this, s);
  };
  try {
    assert.throws(() => canonicalValue("x".repeat(20 * CANON_MAX_BYTES)), (e: unknown) => e instanceof CanonError && e.code === "over-cap");
    assert.equal(normalizeCalls, 0, "over-cap string must refuse before ANY NFC normalization");
    assert.deepEqual(regexScanned, [], "over-cap string must refuse before ANY surrogate regex scan (cycle-12)");
    assert.throws(() => canonicalValue({ ["k".repeat(3 * CANON_MAX_BYTES)]: 1 }), (e: unknown) => e instanceof CanonError && e.code === "over-cap");
    assert.equal(normalizeCalls, 0, "over-cap object key must refuse before ANY NFC normalization");
    assert.deepEqual(regexScanned, [], "over-cap object key must refuse before ANY surrogate regex scan (cycle-12 pin: NFC moved but the regex ran ahead of the check)");
    // Non-vacuity: an under-cap string STILL normalizes (the counter
    // is live and the fix does not refuse everything pre-emptively).
    assert.equal(canonicalValue("e\u0301"), '"é"');
    assert.equal(normalizeCalls, 1);
    assert.equal(scannedLength, 2);
  } finally {
    String.prototype.normalize = original;
    RegExp.prototype.test = origTest;
  }
});

test("oversized proxy array is refused before any index operation", () => {
  let touched = 0;
  const array = new Proxy([], {
    get(target, key, receiver) {
      if (key === "length") return 1_100_000;
      touched++;
      return Reflect.get(target, key, receiver);
    },
    getOwnPropertyDescriptor(target, key) {
      touched++;
      return Reflect.getOwnPropertyDescriptor(target, key);
    },
  });
  assert.throws(() => canonicalValue(array), (e: unknown) => e instanceof CanonError && e.code === "over-cap");
  assert.equal(touched, 0);
});

test("incremental cap stops reading later object properties", () => {
  let read = false;
  const value = { a: "x".repeat(CANON_MAX_BYTES), get z() { read = true; return 1; } };
  assert.throws(() => canonicalValue(value), (e: unknown) => e instanceof CanonError && e.code === "over-cap");
  assert.equal(read, false);
});

test("canonical object minimum bound refuses excess keys before reading values", () => {
  let valueReads = 0;
  const count = Math.floor((CANON_MAX_BYTES - 1) / 5) + 1;
  const value: Record<string, unknown> = {};
  for (let i = 0; i < count; i++) Object.defineProperty(value, String(i), {
    enumerable: true, get() { valueReads++; return 0; },
  });
  assert.throws(() => canonicalValue(value), (e: unknown) => e instanceof CanonError && e.code === "over-cap");
  assert.equal(valueReads, 0);
});

test("canonical object key bounds preserve normalization and exact boundaries", () => {
  const key = "x".repeat(CANON_MAX_BYTES - 6);
  const value = { [key]: 0 };
  assert.equal(Buffer.byteLength(canonicalValue(value)), CANON_MAX_BYTES);
  assert.throws(() => canonicalValue({ [key + "x"]: 0 }), (e: unknown) => e instanceof CanonError && e.code === "over-cap");
  assert.equal(canonicalValue({ "e\u0301": "e\u0301" }), '{"é":"é"}');
});

test("cycle-15 terra: a declared-wide object refuses with ZERO per-key descriptor traps (Reflect.ownKeys is one trap; Object.keys pays one per key)", () => {
  // Pre-fix (cycle-15 repro): the minimum-bytes refusal needed the
  // key count, but the count arrived via Object.keys — which runs a
  // getOwnPropertyDescriptor trap for EVERY reported key — so a
  // hostile ownKeys trap returning 300k keys forced 300k caller-
  // controlled descriptor operations BEFORE the provable over-cap
  // refusal (same pre-cap work doctrine as cycle-11/12, one layer
  // down). The fix: Reflect.ownKeys (one trap), scan bound, only
  // then a per-key enumerable filter within the bound.
  // (Cycle-16 refined the refusal CODE: a raw declared count is a
  // WORK bound → "too-wide", never the byte-code "over-cap".)
  let descTraps = 0;
  const build = (n: number) =>
    new Proxy({}, {
      ownKeys() { return Array.from({ length: n }, (_, i) => `k${i}`); },
      getOwnPropertyDescriptor() { descTraps++; return { configurable: true, enumerable: true, value: 0 }; },
    });
  // Non-vacuity: the trap counter is live — a within-count carrier
  // DOES pay descriptor traps (the filter walks real keys).
  const small = new Proxy({ a: 1 }, {
    ownKeys() { return ["a"]; },
    getOwnPropertyDescriptor(t, k) { descTraps++; return Reflect.getOwnPropertyDescriptor(t as object, k); },
    get(t, k, r) { return Reflect.get(t as object, k, r); },
  });
  assert.equal(canonicalValue(small), '{"a":1}');
  assert.ok(descTraps > 0, "instrumentation is live: a real walk pays descriptor reads");
  descTraps = 0;
  // 300k keys declared: beyond OBJECT_KEY_SCAN_CAP — refused UNREAD
  // (cycle-16 doctrine: a raw count cannot prove byte over-cap, since
  // non-enumerable keys contribute zero canonical bytes, so declared-
  // wide is a documented work-bound refusal with zero descriptor
  // traps — never a byte-code refusal of potentially-valid input).
  assert.throws(() => canonicalValue(build(300_000)), (e: unknown) => e instanceof CanonError && e.code === "too-wide");
  assert.equal(descTraps, 0, "cycle-15/16: declared-wide must refuse before ANY per-key descriptor trap");
  // Even 2^20 claimed keys (a total lie over an empty target).
  const liar = new Proxy({}, {
    ownKeys(): string[] { return Array.from({ length: 1 << 20 }, (_, i) => `x${i}`); },
    getOwnPropertyDescriptor() { descTraps++; return { configurable: true, enumerable: true, value: 1 }; },
  });
  assert.throws(() => canonicalValue(liar), (e: unknown) => e instanceof CanonError && e.code === "too-wide");
  assert.equal(descTraps, 0, "MAX_SCANNABLE-class lie: still zero descriptor traps before refusal");
  // Non-enumerable filtering is intact: an engine-level nonenum is
  // excluded, an enum member still serializes.
  const mixed = { a: 1 };
  Object.defineProperty(mixed, "hidden", { value: 2, enumerable: false });
  assert.equal(canonicalValue(mixed), '{"a":1}');
  // NFC-duplicate detection survives the restructure (decomposed vs
  // precomposed arrive as distinct own keys; the NFC map still clashes).
  assert.throws(
    () => canonicalValue({ "e\u0301": 1, "\u00E9": 2 }),
    (e: unknown) => e instanceof CanonError && e.code === "duplicate-key",
    "NFC duplicate keys still refused after the Reflect.ownKeys restructure",
  );
  // Symbol keys remain ignored (Reflect.ownKeys reports them; the
  // canonical form never has).
  const withSym: Record<string | symbol, unknown> = { a: 1 };
  withSym[Symbol("s")] = 2;
  assert.equal(canonicalValue(withSym), '{"a":1}');
});

test("cycle-16 terra: a hidden-key-wide object must NOT be refused — over-cap is decided over the ENUMERABLE set only", () => {
  // Pre-fix (cycle-16 repro, MAJOR): the cycle-15 count guard asked
  // the raw ownKeys LENGTH, but non-enumerable and symbol keys
  // contribute ZERO canonical bytes — an object with 209,716 hidden
  // properties has canonical form `{}` and was refused over-cap,
  // breaking under-cap compatibility (the pre-Object.keys canonicalizer
  // accepted it). The fix: declared-wide is a WORK bound ("too-wide"
  // at OBJECT_KEY_SCAN_CAP, refused unread); byte over-cap is decided
  // exactly over the enumerable set.
  const o = {};
  for (let i = 0; i < Math.ceil(CANON_MAX_BYTES / 5); i++) {
    Object.defineProperty(o, "x" + i, { value: 1 }); // non-enumerable
  }
  assert.equal(Object.keys(o).length, 0, "repro carrier: zero enumerable keys");
  assert.equal(canonicalValue(o), "{}", "exactly the auditor repro: canonical {} accepted");
  assert.equal(canonicalValue({}), "{}", "empty object accepts");
  // Mixed under the scan cap: 200k hidden + 3 real members —
  // canonical output fits, accepted with the real members only.
  const mixed = { a: 1, b: 2, c: 3 };
  for (let i = 0; i < 200_000; i++) Object.defineProperty(mixed, "h" + i, { value: 0 });
  assert.equal(canonicalValue(mixed), '{"a":1,"b":2,"c":3}', "under-cap hidden mass: real members accepted");
  // Pinned POLICY (not an oversight): objects declaring MORE than
  // OBJECT_KEY_SCAN_CAP keys — even all-hidden or all-symbol, whose
  // canonical form is tiny — are refused unread with "too-wide",
  // exactly like MAX_DEPTH refuses a 257-deep document whose
  // canonical bytes would fit. Declared shape bounds work; only
  // enumerable shape bounds bytes.
  const symWide = {} as Record<string | symbol, unknown>;
  for (let i = 0; i < 600_000; i++) Object.defineProperty(symWide, Symbol(String(i)), { value: 1 });
  assert.throws(() => canonicalValue(symWide), (e: unknown) => e instanceof CanonError && e.code === "too-wide",
    "symbol-keyed mass beyond the scan bound: documented unread refusal, MAX_DEPTH doctrine");
  // And the true byte over-cap over ENUMERABLE keys still refuses:
  // 200k enumerable keys are UNDER the scan cap (the filter runs),
  // but the accumulated per-key lower bound crosses 1 MiB partway
  // through — a byte-domain refusal (over-cap), not a work bound.
  const many = {};
  for (let i = 0; i < 200_000; i++) (many as Record<string, number>)["k" + i] = 1;
  assert.throws(() => canonicalValue(many), (e: unknown) => e instanceof CanonError && e.code === "over-cap",
    "enumerable-wide still refuses over-cap (exact honest bound)");
  // Boundary of the work bound: exactly OBJECT_KEY_SCAN_CAP declared
  // keys run the filter (at/under bound); one more refuses unread.
  const atBound = { z: 1 };
  for (let i = 0; i < OBJECT_KEY_SCAN_CAP - 1; i++) Object.defineProperty(atBound, "b" + i, { value: 0 });
  assert.equal(canonicalValue(atBound), '{"z":1}', "at-cap declared-wide: filter runs, canonical accepted");
  let trapProbe = 0;
  const overBound = new Proxy({ z: 1 }, {
    ownKeys() { return ["z", ...Array.from({ length: OBJECT_KEY_SCAN_CAP }, (_, i) => `o${i}`)]; },
    getOwnPropertyDescriptor(t, k) { trapProbe++; return Reflect.getOwnPropertyDescriptor(t as object, k); },
    get(t, k, r) { return Reflect.get(t as object, k, r); },
  });
  assert.throws(() => canonicalValue(overBound), (e: unknown) => e instanceof CanonError && e.code === "too-wide");
  assert.equal(trapProbe, 0, "one past the scan bound: refused unread, zero descriptor traps");
});
