/**
 * `src/partition/canon.ts` — the contract-conforming
 * `tre-canonical-json/1` canonicalizer + digest helpers
 * (docs/11 §14.12.3 "Canonical serialization (v9)" + the shipped
 * conformance vectors, schema:8095ff; mapping row
 * `src/partition/canon.ts`, Q6 answer (a): partition-local,
 * conforming; `fold.ts#canonicalJson` stays as shipped for G1 and is
 * NOT this implementation — it validates only finiteness and skips
 * NFC + the numeric domain, so reusing it for scope/partition digests
 * is non-conforming (mapping cycle-0 MAJOR 1). Step 3 lands this
 * module BEFORE any snapshot digest (C2-F5).
 *
 * GR-f (digest substrate). Full §14.12.3 value domain + byte rules:
 *  - RFC 8259 inter-token whitespace PARSES and is NEVER emitted
 *    (vector 7, corrected v10 c8-M9); whitespace INSIDE a numeric
 *    literal is malformed (refused); inside a string it is untouched
 *    content.
 *  - numbers: the closed fixed-point source form
 *    `^-?(0|[1-9][0-9]*)(\.[0-9]{1,6})?$` — exponent REFUSED
 *    (vector 3), >6 fractional digits REFUSED (vector 4), and the
 *    bound |value| ≤ 2^53−1 EXACT (vector 5: 2^53 refused; vector 6:
 *    2^53−1 accepted). Comparison runs on the scaled decimal
 *    integer (exact bigint arithmetic — never a binary-float
 *    intermediate; v11 c9-M10 parse mechanics). Trailing zeros
 *    stripped, empty fraction written in integer form (`20.0`→`20`,
 *    `1.50`→`1.5`), `-0`/`-0.0…` normalize to `0`; no exponent ever.
 *    This is the CANONICAL-record domain — the provider-ingest
 *    conversion domain (§14.13.4a) is a different rule and lives in
 *    the billing fold, not here (v11 c9-M10, two domains).
 *  - strings: NFC on output (all strings — the GR-f
 *    `gr-f-digest-nfc-equivalence` vector requires decomposed vs
 *    precomposed scope paths to digest EQUAL); escaping = minimal
 *    valid JSON: quotation mark + reverse solidus escaped; control
 *    chars via \b \f \n \r \t short forms; the remaining C0
 *    (0x00–0x1F, U+0007 included — contract vector 10, schema:8117)
 *    escape \u00xx (lowercase hex); C1 (0x80–0x9F) is PERMITTED raw
 *    and MUST NOT be escaped — escaping it would change canonical
 *    bytes and digests (C4-F2: the contract's "else raw UTF-8",
 *    schema:8095, is correct as written for C1); DEL and every other
 *    non-control char live raw inside string content.
 *  - objects: duplicate keys — raw OR post-NFC — REFUSED (vector 8);
 *    keys serialized after NFC, members sorted by UTF-8 BYTE
 *    sequence of the NFC form (memcmp order — the total, normative
 *    ordering, schema:8095; NOT JS default UTF-16 order, which
 *    diverges for supplementary planes);
 *  - arrays: order SIGNIFICANT, serialized as-is;
 *  - max canonical bytes 1 MiB — larger REFUSED at canonicalization
 *    (policyRef blobs count against the same limit; blob content is
 *    canonicalized through this same entry point).
 *
 * Replay rule (§14.12.3 v8): intake stores CANONICAL bytes; every
 * later consumer verifies sha256(stored) == recorded digest and
 * re-derives values FROM THE STORED BYTES — nothing is
 * re-canonicalized from a display form. `verifyCanonical` is that
 * door; a mismatch is refused into history-integrity handling, never
 * "repaired". A canonicalizer that cannot reproduce EVERY contract
 * vector is a version bump (`tre-canonical-json/2`), never a silent
 * change — the vectors are pinned in
 * `test/partition-step3-canon.test.ts` (the CI hard gate, C1-F6).
 */

import { createHash } from "node:crypto";

/* ============================ version & limits ======================= */

/** The canonicalizer version id (contract-wide, §14.12.3). */
export const CANON_VERSION = "tre-canonical-json/1";

/** Max canonical bytes: 1 MiB (schema:8100 — larger refused at
 * canonicalization; policyRef blobs count against it). */
export const CANON_MAX_BYTES = 1024 * 1024;

/** The money-domain scale (micro-USD): six fractional digits. */
const FRAC_SCALE = 1_000_000n;

/** The closed integer bound: 2^53 − 1 (vector 6 accepts it, vector 5
 * refuses 2^53). */
const MAX_INT = (1n << 53n) - 1n;
const MIN_INT = -MAX_INT;

/** The bound is on the SCALED integer (schema v10 c8-M9: "CLOSED at
 * ±(2^53 − 1) on the scaled integer — value × 10^6 for decimals, the
 * value ITSELF for integers"). Audit cycle-1 F3 fix: v1 checked the
 * decimal scaled value against MAX_INT × 10^6, which admitted
 * `9007199254.740992` (scaled 2^53, one past the closed bound). The
 * scaled check below is against MAX_INT directly; integers bypass the
 * ×10^6 scaling per the schema's parenthetical (vector 6). */
const MAX_SCALED = MAX_INT;

/** Recursion bound (fail-closed screen; the contract's records nest
 * far shallower — a deeper document is malformed, never recursed
 * into a stack overflow). */
export const CANON_MAX_DEPTH = 256;
const MAX_DEPTH = CANON_MAX_DEPTH;

/** Work bound on DECLARED own keys per object (cycle-16 terra
 * audit): the count-based byte refusal was unsound (non-enumerable
 * keys contribute zero canonical bytes), so over-cap is decided
 * exactly over the ENUMERABLE set only, and hostile pre-filter work
 * is bounded by this constant instead of an attacker-scaled
 * ownKeys-trap count. It is a documented policy bound (the MAX_DEPTH
 * analogue): an object declaring more keys than this is refused
 * unread with ZERO descriptor traps. Chosen as 2^18 = 262,144 —
 * 1.25× the member ceiling of a 1 MiB canonical document (5 bytes
 * per member minimum), so it cannot bite any document the canonical
 * output could ever encode. */
export const OBJECT_KEY_SCAN_CAP = 262144;

/* ============================== errors =============================== */

export type CanonErrorCode =
  | "empty-input"
  | "trailing-content"
  | "malformed"
  | "too-deep"
  | "number-exponent"
  | "number-precision"
  | "number-range"
  | "duplicate-key"
  | "invalid-escape"
  | "lone-surrogate"
  | "over-cap"
  | "too-wide"
  | "non-finite"
  | "unsupported-type"
  | "sparse-array";

export class CanonError extends Error {
  readonly code: CanonErrorCode;
  /** 0-based character offset into the SOURCE document (parse errors
   * only; value-domain errors on in-memory values carry -1). */
  readonly offset: number;
  constructor(code: CanonErrorCode, message: string, offset = -1) {
    super(`${CANON_VERSION}: ${message}`);
    this.name = "CanonError";
    this.code = code;
    this.offset = offset;
  }
}

/* ========================= output escaping =========================== */

/**
 * Minimal valid JSON escaping of an ALREADY-NFC'd string
 * (§14.12.3 schema:8095/8098 + vector 10 + C4-F2):
 * `"` and `\` escaped; \b \f \n \r \t short forms; remaining C0
 * \u00xx lowercase hex; everything else (C1, DEL, non-BMP,
 * printable) RAW.
 */
function escapeString(nfc: string): string {
  let out = '"';
  for (let i = 0; i < nfc.length; i++) {
    const c = nfc.charCodeAt(i);
    switch (c) {
      case 0x22: out += '\\"'; break;
      case 0x5c: out += "\\\\"; break;
      case 0x08: out += "\\b"; break;
      case 0x0c: out += "\\f"; break;
      case 0x0a: out += "\\n"; break;
      case 0x0d: out += "\\r"; break;
      case 0x09: out += "\\t"; break;
      default:
        if (c < 0x20) {
          out += `\\u${c.toString(16).padStart(4, "0")}`;
        } else {
          out += nfc[i];
        }
    }
  }
  return out + '"';
}

/** Key ordering: byte order (memcmp) of the NFC form's UTF-8
 * encoding (schema:8095 — the total, normative ordering). UTF-8
 * byte order equals code-point order, but the Buffer comparison is
 * the spelled-out normative rule (and stays correct under any
 * future non-UTF-8 change of the domain). */
function utf8Less(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

/* ====================== number source-form ========================== */

/** The closed fixed-point decimal source form (§14.12.3, v11
 * c9-M10 canonical domain). */
const NUMBER_FORM = /^-?(0|[1-9][0-9]*)(\.[0-9]{1,6})?$/;

const FRACTION_TOO_FINE = /^\-?(?:0|[1-9][0-9]*)\.[0-9]{7,}$/;

/**
 * Canonicalize a numeric TOKEN that already matched NUMBER_FORM
 * (grammar checks happen in the caller): trailing zeros stripped;
 * empty fraction → integer form; -0 → 0; no exponent. The range
 * check is exact on the scaled decimal (bigint, never a double).
 */
function canonicalNumberToken(token: string): string {
  let sign = "";
  let body = token;
  if (body.startsWith("-")) {
    sign = "-";
    body = body.slice(1);
  }
  const dot = body.indexOf(".");
  const intPart = dot < 0 ? body : body.slice(0, dot);
  const fracRaw = dot < 0 ? "" : body.slice(dot + 1);
  // Exact scaled magnitude (bigint — no binary-float intermediate).
  // Integers are checked on the value ITSELF (schema v10 c8-M9:
  // "value × 10^6 for decimals, the value itself for integers");
  // decimals are checked on value × 10^6. Both against the same
  // closed bound 2^53 − 1 (F3 fix).
  const scaled =
    dot < 0 ? BigInt(intPart) : BigInt(intPart) * FRAC_SCALE + BigInt(fracRaw.padEnd(6, "0"));
  if (scaled > MAX_SCALED) {
    throw new CanonError("number-range", `number out of the closed ±(2^53−1) domain: ${token}`);
  }
  if (scaled === 0n) return "0"; // -0 and -0.0… normalize to 0
  const frac = fracRaw.replace(/0+$/, "");
  return sign + (frac.length > 0 ? `${intPart}.${frac}` : intPart);
}

/**
 * Shared classifier for a numeric token that violates the closed
 * form. Refusal reasons are distinguished (exponent vs precision vs
 * plain malformation) because contract vectors 3/4 name them.
 * RFC 8259 exponents (`1e3`, `1E+3`, `1.5e-2`) and >6-digit
 * fractions never parse here — whitespace inside a numeric literal
 * makes the token scan stop at the space, and the follow-up check
 * in parseNumber turns `{a:1 0}` into a structural refusal.
 */
/**
 * G5P-R3-F1 fix (audit round-3 F1): canonical screen for a standalone
 * numeric VALUE (a timestamp, an in-memory field) that never went
 * through the document parser. Forbids the non-finite doubles that
 * have no canonical form (NaN, ±Infinity) and delegates everything
 * else to `canonicalNumberToken` — the ONE function enforcing the
 * contract's closed form (no exponent, ≤6 fractional digits) AND the
 * scaled ±(2^53−1) domain. Consumers screening args before an append
 * can reproduce the canonicalizer exactly: any `CanonError` here means
 * the value cannot be digested canonically at all, so it is refused
 * as malformed args rather than escaping later as a raw CanonError at
 * the digest. NaN/±Infinity fail canonicalNumberToken too.
 */
export function canonicalValueToken(value: number): string {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new CanonError("malformed", `value has no canonical form: ${describeThrownValue(value)}`);
  }
  const token = String(value);
  // Grammar first (canonicalNumberToken assumes a token that already
  // matched NUMBER_FORM; the parser's caller does this too), so
  // exponent spellings like 1e21 get the named CanonError instead of
  // a BigInt SyntaxError.
  if (!NUMBER_FORM.test(token)) refuseNumber(token, -1);
  return canonicalNumberToken(token);
}

function refuseNumber(token: string, offset: number): never {
  if (/[eE]/.test(token)) {
    throw new CanonError("number-exponent", `exponent notation is refused: ${token}`, offset);
  }
  if (FRACTION_TOO_FINE.test(token)) {
    throw new CanonError(
      "number-precision",
      `more than six fractional digits (the canonical domain is micro-scaled): ${token}`,
      offset,
    );
  }
  throw new CanonError(
    "malformed",
    `number does not match the closed fixed-point form: ${token}`,
    offset,
  );
}

/* ========================= parse (document) ========================== */

/**
 * Canonicalize a SOURCE DOCUMENT (a string of decoded document
 * characters — pass the UTF-8 decode of the source bytes; RFC 8259
 * inter-token whitespace permitted) to canonical bytes, returned as
 * a string whose UTF-8 encoding IS the canonical byte stream.
 * Every §14.12.3 value-domain rule applies; refusals are
 * `CanonError`. The output is a fixed point: canonicalizing
 * canonical bytes returns them unchanged (`isCanonical`).
 */
export function canonicalize(source: string): string {
  if (source.length === 0) {
    throw new CanonError("empty-input", "empty document");
  }
  let pos = 0;

  const skipWs = (): void => {
    while (pos < source.length) {
      const c = source.charCodeAt(pos);
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) pos++;
      else break;
    }
  };

  /**
   * Decode one string literal into its decoded characters (escape
   * resolution per RFC 8259; unescaped C0 is malformed input — the
   * OUTPUT escaping rule is `escapeString`, separate). `forKey`
   * only labels errors.
   */
  const decodeString = (forKey: boolean): string => {
    const start = pos;
    if (source.charCodeAt(pos) !== 0x22) {
      throw new CanonError("malformed", `expected ${forKey ? "object key " : ""}string`, pos);
    }
    pos++;
    let raw = "";
    for (;;) {
      if (pos >= source.length) {
        throw new CanonError("malformed", "unterminated string", start);
      }
      const c = source.charCodeAt(pos);
      if (c === 0x22) {
        pos++;
        break;
      }
      if (c === 0x5c) {
        pos++;
        if (pos >= source.length) {
          throw new CanonError("malformed", "truncated escape", pos);
        }
        const e = source[pos]!;
        pos++;
        switch (e) {
          case '"': raw += '"'; break;
          case "\\": raw += "\\"; break;
          case "/": raw += "/"; break;
          case "b": raw += "\b"; break;
          case "f": raw += "\f"; break;
          case "n": raw += "\n"; break;
          case "r": raw += "\r"; break;
          case "t": raw += "\t"; break;
          case "u": {
            const hex = source.slice(pos, pos + 4);
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
              throw new CanonError("invalid-escape", `bad \\u escape: \\u${hex}`, pos);
            }
            pos += 4;
            raw += String.fromCharCode(parseInt(hex, 16));
            break;
          }
          default:
            throw new CanonError("invalid-escape", `invalid escape \\${e}`, pos);
        }
        continue;
      }
      if (c < 0x20) {
        // Contract vector 10's parenthetical (schema:8117-8119): a
        // RAW control char in a string literal is accepted input and
        // canonicalizes to its escape (BEL → `\u0007`); the mapping
        // row pins "control chars WITHOUT a short form escape
        // \uXXXX for the JSON-REQUIRED set — all of C0 \x00–\x1F".
        // It rides through as content; `escapeString` emits the
        // escape on output.
        raw += source[pos];
        pos++;
        continue;
      }
      raw += source[pos];
      pos++;
    }
    // The contract's domain is Unicode TEXT serialized NFC: a lone
    // surrogate cannot round-trip (normalize would corrupt it), so
    // refuse it at the door.
    if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(raw)) {
      throw new CanonError("lone-surrogate", "unpaired surrogate", start);
    }
    return raw;
  };

  const parseNumber = (): void => {
    const start = pos;
    while (pos < source.length && /[0-9+\-.eE]/.test(source[pos]!)) pos++;
    const token = source.slice(start, pos);
    if (!NUMBER_FORM.test(token)) refuseNumber(token, start);
    parts.push(canonicalNumberToken(token!));
  };

  const parseValue = (depth: number): void => {
    if (depth > MAX_DEPTH) {
      throw new CanonError("too-deep", `document deeper than ${MAX_DEPTH}`, pos);
    }
    if (pos >= source.length) {
      throw new CanonError("malformed", "unexpected end of input", pos);
    }
    const c = source.charCodeAt(pos);
    if (c === 0x7b) return parseObject(depth); // {
    if (c === 0x5b) return parseArray(depth); // [
    if (c === 0x22) {
      // value string: NFC + escape on output
      const raw = decodeString(false);
      parts.push(escapeString(raw.normalize("NFC")));
      return;
    }
    if (source.startsWith("true", pos)) {
      pos += 4;
      parts.push("true");
      return;
    }
    if (source.startsWith("false", pos)) {
      pos += 5;
      parts.push("false");
      return;
    }
    if (source.startsWith("null", pos)) {
      pos += 4;
      parts.push("null");
      return;
    }
    if (c === 0x2d || (c >= 0x30 && c <= 0x39)) return parseNumber(); // - or digit
    throw new CanonError(
      "malformed",
      `unexpected character ${JSON.stringify(source[pos])}`,
      pos,
    );
  };

  const parseArray = (depth: number): void => {
    parts.push("[");
    pos++; // [
    skipWs();
    if (source.charCodeAt(pos) === 0x5d) {
      pos++;
      parts.push("]");
      return;
    }
    let firstEl = true;
    for (;;) {
      skipWs();
      if (!firstEl) parts.push(",");
      firstEl = false;
      parseValue(depth + 1);
      skipWs();
      const c = source.charCodeAt(pos);
      if (c === 0x2c) {
        pos++;
        continue;
      }
      if (c === 0x5d) {
        pos++;
        parts.push("]");
        return;
      }
      throw new CanonError("malformed", "expected ',' or ']'", pos);
    }
  };

  const parseObject = (depth: number): void => {
    pos++; // {
    skipWs();
    if (source.charCodeAt(pos) === 0x7d) {
      pos++;
      parts.push("{}");
      return;
    }
    const members: { nfc: string; value: string }[] = [];
    const rawKeys = new Set<string>();
    const nfcSeen = new Map<string, string>(); // NFC key -> raw (diagnostics)
    for (;;) {
      skipWs();
      const keyStart = pos;
      const raw = decodeString(true);
      if (rawKeys.has(raw)) {
        throw new CanonError(
          "duplicate-key",
          `duplicate object key (raw): ${JSON.stringify(raw)}`,
          keyStart,
        );
      }
      rawKeys.add(raw);
      const nfc = raw.normalize("NFC");
      const prior = nfcSeen.get(nfc);
      if (prior !== undefined) {
        throw new CanonError(
          "duplicate-key",
          `duplicate object key after NFC: ${JSON.stringify(nfc)} (collides with ${JSON.stringify(prior)})`,
          keyStart,
        );
      }
      nfcSeen.set(nfc, raw);
      skipWs();
      if (source.charCodeAt(pos) !== 0x3a) {
        throw new CanonError("malformed", "expected ':'", pos);
      }
      pos++;
      skipWs();
      const valueStart = parts.length;
      parseValue(depth + 1);
      // A nested value pushed one or more fragments; join them —
      // they are exactly this member's value.
      const value = parts.splice(valueStart).join("");
      members.push({ nfc, value });
      skipWs();
      const c = source.charCodeAt(pos);
      if (c === 0x2c) {
        pos++;
        continue;
      }
      if (c === 0x7d) {
        pos++;
        break;
      }
      throw new CanonError("malformed", "expected ',' or '}'", pos);
    }
    // Members sorted by UTF-8 byte order of the NFC key.
    members.sort((a, b) => utf8Less(a.nfc, b.nfc));
    parts.push("{");
    members.forEach((m, i) => {
      if (i > 0) parts.push(",");
      parts.push(escapeString(m.nfc));
      parts.push(":");
      parts.push(m.value);
    });
    parts.push("}");
  };

  const parts: string[] = [];
  skipWs();
  parseValue(0);
  skipWs();
  if (pos !== source.length) {
    throw new CanonError("trailing-content", "trailing content after top-level value", pos);
  }
  const canonical = parts.join("");
  const bytes = Buffer.byteLength(canonical, "utf8");
  if (bytes > CANON_MAX_BYTES) {
    throw new CanonError("over-cap", `canonical bytes ${bytes} exceed the 1 MiB limit`);
  }
  return canonical;
}

/* ===================== caller-carrier class-test fence ==============
 * Audit-F3-class doctrine (cycle-22 terra, MAJOR): `v instanceof X`
 * runs [[GetPrototypeOf]] on v and `Array.isArray(v)` runs
 * [[IsArray]] — both THROW on a caller-supplied REVOKED PROXY (and
 * `instanceof` throws on a value thrown BY a caller-controlled
 * getter, INSIDE the enclosing catch, escaping the guard meant to
 * contain it). Any identity/class test on a caller-owned carrier or
 * a caller-thrown value is answered ONLY behind this fence; an
 * unanswerable test is FALSE — the value is not that class, and the
 * enclosing code takes its fail-closed branch. Never crash a
 * documented never-throws surface with a class test. Precedents:
 * executor/exec.ts isExecRefusal (audit F3); escapes.ts
 * ownerIdentityAssuranceCheck's cycle-3 G2 guard. */
export function safeIsInstance(v: unknown, cls: Function): boolean {
  try { return v instanceof (cls as never); } catch { return false; }
}
export function safeIsArray(v: unknown): v is readonly unknown[] {
  try { return Array.isArray(v); } catch { return false; }
}
/** Class-test fence (cycle-22): "is this a non-null non-array
 * OBJECT" answered ONLY behind the fence — a revoked Proxy passes
 * typeof and its IsArray test throws, so an undecidable carrier is
 * NOT a plain object (fail closed: the caller reports the wire
 * fault instead of dereferencing a carrier that explodes under it). */
export function isPlainObjectCarrier(v: unknown): boolean {
  try { return v !== null && typeof v === "object" && !Array.isArray(v); } catch { return false; }
}
/** Report a CAUGHT value without ever letting the report throw:
 * `String(e)` / `e.message` / `e.name` on a caller-thrown revoked
 * Proxy (or toString trap) throw INSIDE the catch — the report path
 * is fenced; an unreportable value is itself reported as such. */
export function describeThrownValue(e: unknown): string {
  try {
    return e instanceof Error ? `${String(e.name)}: ${String(e.message)}` : String(e);
  } catch {
    return "an unreportable thrown value (a caller-controlled trap threw a value whose own description throws — e.g. a revoked proxy)";
  }
}

/* ======================= canonicalize (JS value) ===================== */

/**
 * Canonicalize an IN-MEMORY JS value to canonical bytes. Same value
 * domain as {@link canonicalize}: numbers within ±(2^53−1) whose
 * shortest round-trip decimal satisfies the closed fixed-point form
 * (a binary-float artifact like 0.30000000000000004 is REFUSED,
 * never rounded — exact decimal amounts pass); bigints are accepted
 * within the integer bound (the money fold works on scaled
 * integers); sparse arrays, non-finite numbers, and non-JSON types
 * are refused. Object keys are NFC'd with duplicate detection
 * (a JS object CAN hold both NFC-distinct spellings of one key —
 * they collide here exactly like vector 8).
 */
export function canonicalValue(
  value: unknown,
  guardRead: <T>(read: () => T) => T = (read) => {
    // cycle-22 root fence: the DEFAULT guard converts a caller-
    // controlled trap throw (revoked proxy, hostile getter — even the
    // thrown value itself being a revoked proxy) into the named
    // CanonError, so NO carrier read in the walk can let a raw
    // TypeError escape the documented fail-closed surface. Callers
    // that want to distinguish traps from refusals pass their own
    // guard (guardDerivationRead in escapes.ts); this only changes
    // the no-guard default, which previously leaked.
    try {
      return read();
    } catch (e) {
      throw new CanonError("malformed", `carrier read threw a caller-controlled trap (${describeThrownValue(e)})`);
    }
  },
): string {
  const parts: string[] = [];
  let bytes = 0;
  const append = (part: string): void => {
    bytes += Buffer.byteLength(part, "utf8");
    if (bytes > CANON_MAX_BYTES) {
      throw new CanonError("over-cap", `canonical bytes exceed the ${CANON_MAX_BYTES} byte limit`);
    }
    parts.push(part);
  };
  const walk = (v: unknown, depth: number): void => {
    if (depth > MAX_DEPTH) throw new CanonError("too-deep", `value deeper than ${MAX_DEPTH}`);
    if (v === null) {
      append("null");
      return;
    }
    if (typeof v === "boolean") {
      append(v ? "true" : "false");
      return;
    }
    if (typeof v === "string") {
      // Cycle-11 audit (MAJOR): the surrogate scan and NFC below are
      // O(length) — on a huge untrusted string they ran to
      // completion BEFORE the byte-cap check, defeating the "bounded
      // work before the cap" claim. O(1) pre-check first: NFC never
      // emits fewer than ceil(units/2) UTF-8 bytes (each composed
      // pair consumes >=2 input units for >=1 byte out; every other
      // unit >=1 byte), plus the two quotes — so a string longer
      // than twice the remaining budget is provably over-cap with
      // zero character work.
      const remaining = CANON_MAX_BYTES - bytes;
      if (Math.ceil(v.length / 2) + 2 > remaining) {
        throw new CanonError("over-cap", "canonical string exceeds the byte limit");
      }
      if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(v)) {
        throw new CanonError("lone-surrogate", "unpaired surrogate in string");
      }
      const normalized = v.normalize("NFC");
      // Escaping cannot shrink UTF-8 bytes; reject before building a
      // potentially much larger escaped representation.
      if (Buffer.byteLength(normalized, "utf8") + 2 > remaining) {
        throw new CanonError("over-cap", "canonical string exceeds the byte limit");
      }
      append(escapeString(normalized));
      return;
    }
    if (typeof v === "bigint") {
      // Cycle-17/18 terra audits (MAJOR, twice): the refusal of an
      // out-of-range bigint must be O(1) in the value. v1 interpolated
      // the decimal form (1.2 M chars for 2^4M); v2 computed
      // mag.toString(2).length — still an O(bits) string allocation
      // (and -v copies the magnitude) — the auditor instrumented
      // BigInt.prototype.toString and caught the 8,000,001-char radix-2
      // build. Any digit-derived fact is a scan; the ONLY value-size-
      // independent facts are the sign and "beyond the closed bound"
      // (bigint comparison is a limb-wise compare on the heap value —
      // no allocation). In-range bigints are ≤16 decimal digits, so
      // the acceptance path's toString is bounded by the domain.
      if (v > MAX_INT || v < MIN_INT) {
        throw new CanonError("number-range", `bigint out of the closed ±(2^53−1) domain: a ${v > MAX_INT ? "too-large" : "too-small"} ${v < 0n ? "negative" : "non-negative"} bigint (value withheld — bounded-work refusal, cycles 17–18)`);
      }
      append(v === 0n ? "0" : v.toString());
      return;
    }
    if (typeof v === "number") {
      if (!Number.isFinite(v)) throw new CanonError("non-finite", `non-finite number: ${String(v)}`);
      if (v === 0) {
        append("0"); // -0 normalizes to 0
        return;
      }
      const token = String(v); // shortest round-trip form
      if (!NUMBER_FORM.test(token)) refuseNumber(token, -1);
      append(canonicalNumberToken(token));
      return;
    }
    if (guardRead(() => Array.isArray(v))) {
      // Capture the length once; every caller-controlled operation passes
      // through guardRead so a caller can distinguish traps from refusals.
      const array = v as unknown[];
      // The guard wraps ONLY the raw carrier read; the validation
      // refusal below runs OUTSIDE it so the documented TypeError
      // ("unreadable array length", never coerced — cycle-13) is
      // never laundered into the cycle-22 trap wrapper: a library
      // refusal is a refusal, not a caller trap (the test
      // "invalid proxy array lengths are never coerced" pins it).
      const lengthValue = guardRead(() => array.length as unknown);
      // A proxy can return arbitrary values for length. Reject them
      // without coercion: conversion hooks are caller-controlled and
      // cannot be evidence of a canonicalization mismatch.
      if (typeof lengthValue !== "number" || !Number.isInteger(lengthValue) || lengthValue < 0 || lengthValue > 0xffff_ffff) {
        throw new TypeError("unreadable array length");
      }
      const length = lengthValue;
      // Every element needs at least one byte and each adjacent pair
      // needs a comma, in addition to the brackets. This bound rejects
      // impossible arrays without touching any indexed properties.
      const minimumBytes = length === 0 ? 2 : 2 * length + 1;
      if (minimumBytes > CANON_MAX_BYTES - bytes) {
        throw new CanonError("over-cap", `canonical array exceeds the ${CANON_MAX_BYTES} byte limit`);
      }
      append("[");
      for (let i = 0; i < length; i++) {
        if (!guardRead(() => Object.hasOwn(array, i))) {
          throw new CanonError("sparse-array", `sparse array (missing index ${i})`);
        }
        if (i > 0) append(",");
        walk(guardRead(() => array[i]), depth + 1);
      }
      append("]");
      return;
    }
    if (typeof v === "object") {
      const proto = guardRead(() => Object.getPrototypeOf(v));
      if (proto !== Object.prototype && proto !== null) {
        throw new CanonError("unsupported-type", "non-plain object");
      }
      const obj = v as Record<string, unknown>;
      // Cycle-15 terra audit (MAJOR): `Object.keys` filters through
      // a getOwnPropertyDescriptor trap for EVERY reported key — a
      // hostile ownKeys trap could force arbitrarily many
      // caller-controlled descriptor operations before any refusal
      // (pre-cap work doctrine again, one layer under cycle-11/12).
      // Cycle-16 terra audit (MAJOR): the raw COUNT cannot establish
      // over-cap — non-enumerable and symbol keys contribute zero
      // canonical bytes, so refusing on rawKeys > budget/5 rejected
      // objects whose canonical value (even `{}`) fits. The two
      // demands reconcile exactly like MAX_DEPTH reconciles "bound
      // the work" with "don't refuse valid documents": a hard,
      // DOCUMENTED work bound on declared keys (too-wide, refused
      // with ZERO descriptor traps), below which the honest
      // enumerable filter runs and the exact 5n+1 bound over the
      // ENUMERABLE set decides over-cap. Worst-case per-object work
      // is OBJECT_KEY_SCAN_CAP descriptor reads — a constant, no
      // longer attacker-scaled. 2^18 = 262,144 is 1.25× the member
      // ceiling of a 1 MiB document (5 bytes per member minimum),
      // so the bound only bites objects far wider than anything the
      // canonical output could ever encode.
      const rawKeys = guardRead(() => Reflect.ownKeys(obj));
      // cycle-22 fence: a hostile ownKeys trap may RETURN a revoked
      // Proxy instead of a key list — the IsArray test on the
      // returned carrier must not throw either.
      const keyCount = guardRead(() => safeIsArray(rawKeys)) ? (rawKeys as readonly unknown[]).length : Number.MAX_SAFE_INTEGER;
      if (!Number.isFinite(keyCount) || keyCount > OBJECT_KEY_SCAN_CAP) {
        throw new CanonError("too-wide", `object declares ${keyCount === Number.MAX_SAFE_INTEGER ? "an uncountable" : keyCount} own keys — beyond the ${OBJECT_KEY_SCAN_CAP}-key scan bound (work bound, MAX_DEPTH analogue; declared-wide is refused unread, never walked)`);
      }
      const keys: string[] = [];
      const keySeen = new Set<string>();
      for (const rk of rawKeys as readonly (string | symbol)[]) {
        if (typeof rk !== "string") continue; // symbols are not canonical members
        if (keySeen.has(rk)) continue; // defensive: per-spec ownKeys results are unique; a repeat must never double-count
        keySeen.add(rk);
        keys.push(rk);
      }
      // Per-key descriptor filter — at most OBJECT_KEY_SCAN_CAP
      // reads (the bound above), i.e. bounded work per object.
      const enumerable = guardRead(() => {
        const out: string[] = [];
        for (const k of keys) {
          const d = Object.getOwnPropertyDescriptor(obj, k);
          if (d !== undefined && d.enumerable === true) out.push(k);
        }
        return out;
      });
      // The exact honest bound: over the ENUMERABLE set only (the
      // cycle-16 fix — hidden keys never feed a byte refusal).
      const minimumBytes = enumerable.length === 0 ? 2 : 5 * enumerable.length + 1;
      if (minimumBytes > CANON_MAX_BYTES - bytes) {
        throw new CanonError("over-cap", "canonical object exceeds the byte limit");
      }
      let keyLowerBound = minimumBytes;
      const seen = new Map<string, string>(); // NFC key -> raw key
      for (const k of enumerable) {
        // G5P-R0 (pre-cycle audit F4) fix: keys are checked for lone surrogates BEFORE NFC
        // normalization, exactly like string VALUES (canonValue's own
        // output must round-trip through canonicalize — a surrogate
        // key escaped that check and produced bytes its own parser
        // refused with `lone-surrogate`).
        // Cycle-11/12 terra audit (MAJOR): BOTH character-level scans
        // for this key (the lone-surrogate regex and NFC) are O(k)
        // and must run AFTER the O(1) lower-bound pre-check — a key
        // whose half-length alone exhausts the remaining budget is
        // provably over-cap with zero character work (regex included:
        // cycle-11 moved NFC but left the regex ahead of the check;
        // cycle-12 pinned that with a RegExp.prototype.test probe).
        if (Math.ceil(k.length / 2) > CANON_MAX_BYTES - bytes) {
          throw new CanonError("over-cap", "canonical object keys exceed the byte limit");
        }
        // G5P-R0 (pre-cycle audit F4) fix: keys are checked for lone surrogates BEFORE NFC
        // normalization, exactly like string VALUES (canonValue's own
        // output must round-trip through canonicalize — a surrogate
        // key escaped that check and produced bytes its own parser
        // refused with `lone-surrogate`).
        if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(k)) {
          throw new CanonError("lone-surrogate", "unpaired surrogate in object key");
        }
        const nfc = k.normalize("NFC");
        keyLowerBound += Buffer.byteLength(nfc, "utf8");
        if (keyLowerBound > CANON_MAX_BYTES - bytes) {
          throw new CanonError("over-cap", "canonical object keys exceed the byte limit");
        }
        const other = seen.get(nfc);
        if (other !== undefined) {
          throw new CanonError(
            "duplicate-key",
            `duplicate object key after NFC: ${JSON.stringify(nfc)} (collides with ${JSON.stringify(other)})`,
          );
        }
        seen.set(nfc, k);
      }
      const sorted = [...seen.keys()].sort(utf8Less);
      append("{");
      sorted.forEach((nfc, i) => {
        if (i > 0) append(",");
        append(escapeString(nfc));
        append(":");
        walk(guardRead(() => obj[seen.get(nfc)!]), depth + 1);
      });
      append("}");
      return;
    }
    throw new CanonError("unsupported-type", `unsupported value type: ${typeof v}`);
  };
  walk(value, 0);
  return parts.join("");
}

/* ========================== verify (bytes) =========================== */

/**
 * Replay verification (§14.12.3 v8): the consumer checks
 * sha256(STORED bytes) == the recorded digest — the stored bytes are
 * authoritative; nothing is re-canonicalized from a display form.
 * This is the door; a false result routes to history-integrity
 * handling, never a "repair".
 */
export function verifyCanonical(storedBytes: string, digest: string): boolean {
  return sha256Hex(storedBytes) === digest;
}

/** The stored bytes ARE canonical iff re-canonicalizing them is the
 * identity (the fixed-point check; a non-canonical stored blob is
 * refused, never rewritten). */
export function isCanonical(bytes: string): boolean {
  try {
    return canonicalize(bytes) === bytes;
  } catch {
    return false;
  }
}

/* ============================ digests ================================ */

/** sha256 of the UTF-8 bytes, lowercase hex. */
export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * `digestOf` — sha256 over the `tre-canonical-json/1` bytes of an
 * in-memory value (the bare substrate for G5 digests; step 3's
 * snapshot digest consumes it). NOT `fold.ts#digestOf` — G1's stays
 * G1's (Q6 answer (a)).
 */
export function digestOf(value: unknown): string {
  return sha256Hex(canonicalValue(value));
}

/**
 * `digestExcluding` — the GR-f scope digest (`tre-scope-digest/1`,
 * v6 c4-M5): sha256 over the record's canonical serialization with
 * ONE named top-level field (its own `scopeDigest`) EXCLUDED,
 * domain-separated by the version line; the record `id` STAYS in
 * the serialization, which is what "bound with the record's id"
 * means — a different record id ⇒ a different digest, while the
 * excluded field's own value never affects it (that is the
 * `gr-f-digest-excludes-self-field` vector). The field must exist:
 * digesting a record without its own claim field is a caller bug,
 * refused rather than silently digesting everything.
 */
export const SCOPE_DIGEST_VERSION = "tre-scope-digest/1";

export function digestExcluding(record: Record<string, unknown>, field: string): string {
  // cycle-22 fence: `record` is a caller carrier — hasOwn and keys run
  // [[GetPrototypeOf]]/[[OwnPropertyKeys]] traps that throw on a
  // revoked proxy; the field-existence contract answers fail-closed.
  let hasField: boolean;
  let ownKeys: readonly string[];
  try {
    hasField = Object.hasOwn(record, field);
    ownKeys = Object.keys(record);
  } catch {
    throw new CanonError("malformed", "digestExcluding: record is an unreadable carrier (a trap threw — revoked proxy or hostile getter)");
  }
  if (!hasField) {
    throw new CanonError("malformed", `digestExcluding: record has no '${field}' field to exclude`);
  }
  // G5P-R1-6 fix: the clone is a NULL-PROTOTYPE object. A plain `{}`
  // clone lost an own `__proto__` field: `clone["__proto__"] = value`
  // invokes the inherited Object.prototype setter instead of creating
  // an own property, so `digestExcluding({__proto__:null, scopeDigest})`
  // digested identically to `{scopeDigest}` (two distinct records, one
  // scope digest) and an object-valued `__proto__` tripped
  // `unsupported-type` downstream. On a null-prototype object plain
  // assignment defines an own data property named `__proto__`
  // (`Object.keys` includes it, canonicalValue walks it), so every
  // own enumerable key — special names included — survives the copy.
  const clone: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  try {
    for (const k of ownKeys) {
      if (k !== field) clone[k] = record[k];
    }
  } catch {
    throw new CanonError("malformed", "digestExcluding: a value on the record carrier is unreadable (a trap threw during the clone)");
  }
  return sha256Hex(`${SCOPE_DIGEST_VERSION}\n${canonicalValue(clone)}`);
}
