/**
 * G5 partitioning — the pure path layer (GR-a, GR-d).
 *
 * Contract home: docs/11-orchestrator-schema.md §14.14.1 (scopeRefs
 * closed shape), §14.14.2 (file-granular overlap), §14.14.3 (unscoped
 * rule), §14.14.4/5 (effective authorization = partition scope ∩
 * §14.7 episode authority). Mapping home:
 * docs/audits/g5-implementation-mapping.md rows GR-a/GR-d (module row
 * `src/partition/scope.ts`).
 *
 * CONTRACT-ISLAND POSTURE (G1 precedent, mapping ground rules): this
 * module is pure — no fs, no git, no imports beyond the G1 shipped
 * primitives (cycle-22 amendment, owner-review 2026-12: `node:util`'s
 * `types.isProxy` is admitted as the ONE exception — a trap-free,
 * side-effect-free built-in probe that answers on revoked proxies;
 * no project-internal cross-module import is taken). It validates and
 * composes PATH STRINGS; every caller (intake's two paths,
 * authorize.ts) owns its own refusal semantics.
 */

import { types as utilTypes } from "node:util";

/* ===================== GR-a: scopeRefs closed shape ================== */

/** Proxy detection that never runs a trap (works on revoked proxies). */
const isProxy = (v: unknown): boolean => utilTypes.isProxy(v);

/** Cycle-22 caller-carrier fence (kept local — the contract island
 * takes no project-internal cross-module imports; see the island
 * amendment in the header): `Array.isArray` runs [[IsArray]]
 * on the carrier and a REVOKED PROXY throws there; an undecidable
 * array test is conservatively FALSE (the documented non-array
 * refusal branch), never a raw TypeError escaping this validator. */
function fenceIsArray(v: unknown): v is readonly unknown[] {
  try { return Array.isArray(v); } catch { return false; }
}

/* BELT (docs/22 PTA-1, owner decision 2026-11-30): this fence exceeds
 * the BINDING posture — under PTA-1 no conforming caller hands this
 * module an active-adversary carrier (throwing getter / Proxy trap).
 * Retained as defense-in-depth from cycle-22 round-5; DO NOT EXTEND
 * the hostile-carrier machinery without an owner decision. Malformed-
 * data refusals elsewhere in this module are separate contract
 * behavior (docs/22 "What this does NOT concede").
 *
 * Original round-5 rationale: every EXPORTED door of this module is a
 * documented never-raw-throw contract under hostile input. A caller
 * carrier (revoked proxy, hostile getter, trap-throwing string proxy)
 * makes even `entry.indexOf("#")` throw a raw TypeError from inside
 * these helpers. Each exported helper runs its body inside a fence and
 * converts ANY trap-throw into this typed module refusal — fail closed
 * with a named, discriminable error, never an undecidable raw
 * TypeError from the trap (citation corrected 2026-11-30: docs/11
 * §14.12.3 defines the canonical value domain and fail-closed verdict
 * doctrine for record SHAPES — it carries no hostile-input mandate;
 * the binding trust statement is docs/22 PTA-1. Same named-error
 * contract shape as snapshot.ts's WaveStartArgsError/
 * WaveStartAnchorError). */
export class ScopeCarrierRefusalError extends TypeError {
  constructor(fn: string) {
    super(`partition scope: ${fn} refused — the input carrier is unreadable (a field getter or proxy trap threw, cycle-22); refused fail closed`);
    this.name = "ScopeCarrierRefusalError";
  }
}
function fenceRefuse(fn: string): never {
  throw new ScopeCarrierRefusalError(fn);
}

/**
 * A `scopeRefs` entry as it must appear on the wire (§14.14.1):
 * a repo-relative path, optionally with `#<anchor>`. Validated at
 * intake: NO absolute paths, NO `..` segments, NO glob characters
 * (globs are for S3 `scope`, not findings). An empty ARRAY is legal
 * but conservative (the unscoped rule, §14.14.3) — an empty PATH is
 * not a path and is refused.
 */
export type ScopeRefErrorCode =
  | "not-a-string"
  | "empty-entry"
  | "absolute-path"
  | "dotdot-segment"
  | "glob-character"
  | "empty-anchor"
  | "backslash-separator"
  | "drive-colon-segment"
  | "root-canonicalization"
  | "lone-surrogate";

export interface ScopeRefError {
  /** index of the offending entry in the array */
  index: number;
  /** the offending entry (as received; may be non-string) */
  entry: unknown;
  code: ScopeRefErrorCode;
}

/** Glob characters banned by §14.14.1 (the S3-scope vocabulary must
 * never leak into finding scopes — a glob is not a path). */
const GLOB_CHARS = /[*?[\]]/;

/** Validate ONE entry's shape. Returns null when the entry is a
 * conforming `scopeRefs` element, else the first code that fires
 * (check order is fixed: absolute → dotdot → glob → anchor). */
export function validateScopeRef(entry: unknown): ScopeRefErrorCode | null {
  if (typeof entry !== "string") return "not-a-string";
  if (entry === "") return "empty-entry";
  // Round-15e solo audit: a lone-surrogate entry canonicalizes to
  // bytes tre-canonical-json/1 refuses (scope digests cover these
  // paths) — the island-local surrogate test mirrors canon.ts's
  // (no cross-module import; scope.ts stays import-free).
  if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(entry)) return "lone-surrogate";
  // Absolute: leading '/' (POSIX) or a drive-letter form. The
  // contract says "no absolute paths" — the leading-separator test
  // is the POSIX reading; drive letters are refused under the same
  // rule (a Windows absolute path is an absolute path).
  if (entry.startsWith("/")) return "absolute-path";
  if (/^[A-Za-z]:[\\/]/.test(entry)) return "absolute-path";
  // M7 fix (audit cycle 1): backslashes are Windows separators —
  // `src\secret.ts` is an absolute drive-relative path on some
  // platforms and an opaque file name on POSIX; either way a
  // finding scope must not smuggle separator forms past the
  // `..`/absolute screen. Refused like the drive-letter form.
  if (entry.includes("\\")) return "backslash-separator";
  const pathPart = splitAnchor(entry).path;
  if (pathPart === "") return "empty-entry";
  // `..` SEGMENTS (path components), not substrings: "a..b" is a
  // legitimate file name; "./a/../b" and "../b" are not.
  for (const seg of pathPart.split("/")) {
    if (seg === "..") return "dotdot-segment";
    // M7: a bare `C:` segment (drive-relative without separator,
    // e.g. "C:foo") is the same Windows-absolute family.
    if (/^[A-Za-z]:$/.test(seg)) return "drive-colon-segment";
  }
  if (GLOB_CHARS.test(pathPart)) return "glob-character";
  // M6 fix (audit cycle 1): entries that CANONICALIZE to empty
  // (".", "./", "a/..") are the identity of nothing — under the old
  // behavior they fell through, canonicalized to "", and were
  // silently disjoint from everything. Refused at validation.
  if (canonicalPath(entry) === "") return "root-canonicalization";
  const anchor = splitAnchor(entry).anchor;
  if (anchor !== null && anchor === "") return "empty-anchor";
  return null;
}

/** Validate a whole `scopeRefs` array (§14.14.1). Accepts a well-
 * formed array (including the legal empty array = unscoped) and
 * returns the entries; on the first offending element it returns the
 * error WITHOUT translating it into a refusal — each caller maps it
 * onto its own refusal channel (owner header → owner-filing-mapping;
 * auditor envelope → fails.push("scopeRefs")), preserving each
 * path's shipped semantics (mapping intake-seam paragraph). */
export function validateScopeRefs(
  refs: unknown,
): { ok: true; refs: readonly string[] } | { ok: false; error: ScopeRefError } {
  // cycle-22 fence: `Array.isArray` runs [[IsArray]] on the carrier
  // — a revoked Proxy throws there (raw TypeError escaping this
  // documented never-throws validator). An undecidable array test is
  // conservatively NOT-an-array: the not-a-string refusal (the same
  // branch a decoy object already takes). Kept local — scope.ts is
  // the contract island (no cross-module imports).
  if (!fenceIsArray(refs)) {
    return { ok: false, error: { index: -1, entry: refs, code: "not-a-string" } };
  }
  // cycle-22 terra round-6 F2 (trust boundary): a Proxy-wrapped array
  // can answer every channel (ownKeys, descriptors, length, get) with
  // a consistent lie, so no probe can prove its content — the
  // hidden-index and forged-length cases are not decidable from
  // outside the carrier. A scope array is therefore accepted only as
  // a NATIVE array (a non-proxy array's length is an exact data
  // property, which the derivation below cross-checks). Proxies are
  // refused on the container channel, fail closed. util.types.isProxy
  // answers on REVOKED proxies too (it does not run traps).
  if (isProxy(refs)) {
    return { ok: false, error: { index: -1, entry: refs, code: "not-a-string" } };
  }
  // cycle-22 terra audit F4: a hostile ARRAY is a carrier too — the
  // `length` read and the indexed reads run traps and must not
  // raw-throw out of this documented never-throws validator. An
  // undecidable traversal is refused with the entry-level channel
  // (index -1: the fault is in the container, not an element). The
  // element is SNAPSHOT-READ inside the fence — never re-read for
  // the error path (a stateful getter that passed screening and
  // throws on the second read must not raw-throw from the report).
  try {
    // cycle-22 terra round-3 F3 + round-4 F1: the carrier's `length`
    // is NEVER trusted on its own — a Proxy over a POPULATED array
    // can forge a plausible low length (0!) and the round-3 fix's
    // loop shipped ok:true with a truncated/EMPTY snapshot, which
    // downstream is the LEGAL unscoped marker (wildcard
    // authorization minted by a lie about length). The length is now
    // DERIVED, not believed: ownKeys reveals every index the carrier
    // itself acknowledges (truncation hides nothing — the real
    // indices 0..n-1 are still OWN properties), and canonical-array
    // shape (contiguous indices, nothing else) is proven against it.
    // A claimed length that disagrees with the derived count PROVES
    // a forged carrier. Any deviation — a lie, a hole, an excess
    // index — refuses on the container channel (index -1) fail
    // closed. Element reads stay single-pass: the screened value IS
    // the returned snapshot (round-2 F2 posture).
    const keys = Object.keys(refs);
    const ownIdx: number[] = [];
    for (const k of keys) {
      if (!/^(0|[1-9][0-9]*)$/.test(k)) continue;
      const n = Number(k);
      if (!Number.isSafeInteger(n)) continue; // beyond 2^53-1: not canonical-array-tractable
      ownIdx.push(n);
    }
    ownIdx.sort((a, b) => a - b);
    if (ownIdx.length > 0x10_0000) {
      // An implausible element count refuses before O(n) probing;
      // no legitimate partition scopeRefs comes near this.
      return { ok: false, error: { index: -1, entry: refs, code: "not-a-string" } };
    }
    for (let i = 0; i < ownIdx.length; i++) {
      if (ownIdx[i] !== i) {
        // non-contiguous own indices (a hole, or indices beyond the
        // claimed length = a length-lie) — never a canonical array.
        return { ok: false, error: { index: -1, entry: refs, code: "not-a-string" } };
      }
    }
    const len = ownIdx.length;
    // Cross-check the carrier's claimed length: a REAL array's
    // length is exact, so a disagreement proves a forged carrier.
    const claimed = refs.length;
    if (claimed !== len) {
      return { ok: false, error: { index: -1, entry: refs, code: "not-a-string" } };
    }
    if (keys.length !== len) {
      // non-index own keys on the container: not a canonical
      // refs-array shape (scopeRefs entries are positional).
      return { ok: false, error: { index: -1, entry: refs, code: "not-a-string" } };
    }
    // cycle-22 terra round-5 F1: enumeration is not evidence of
    // CONTENT. Array indices are configurable, so proxy invariants
    // permit ownKeys to OMIT them (or a getOwnPropertyDescriptor
    // trap to report them non-enumerable) — the derived count then
    // agrees with a forged zero length and the round-4 derivation
    // shipped ok:true with an EMPTY snapshot, which downstream is
    // the legal unscoped marker (wildcard authorization minted by
    // hiding entries). The carrier is now ALSO probed one element
    // PAST the derived length through the get channel: a readable
    // non-undefined entry there PROVES the enumeration lied about
    // the content — container refusal, fail closed. (A carrier that
    // hides consistently in EVERY channel — get included — reads as
    // the shorter array and the snapshot is exactly what was seen;
    // that case is undecidable from outside the carrier.)
    const beyond = refs[len];
    if (beyond !== undefined) {
      return { ok: false, error: { index: -1, entry: refs, code: "not-a-string" } };
    }
    // cycle-22 terra round-2 F2: an ok:true carries the SNAPSHOT the
    // screen actually saw — never the live carrier (a stateful getter
    // flipped `safe` to `../escape` after validation and consumers
    // took v.refs as the authorized scope). Screening and returned
    // values are now ONE read: element reads feed both.
    const snapshot: string[] = [];
    for (let i = 0; i < len; i++) {
      const entry: unknown = refs[i];
      const code = validateScopeRef(entry);
      if (code !== null) {
        return { ok: false, error: { index: i, entry, code } };
      }
      snapshot.push(entry as string);
    }
    return { ok: true, refs: snapshot };
  } catch {
    return { ok: false, error: { index: -1, entry: refs, code: "not-a-string" } };
  }
}

/* ================= path canonicalization (GR-d) ===================== */

/** Split an entry into `path` and optional `anchor` at the FIRST
 * `#` (the anchor is free text — a second `#` belongs to it). */
export function splitAnchor(entry: string): { path: string; anchor: string | null } {
  // cycle-22 terra round-5 F3 fence (see fenceRefuse): the entry is
  // a caller carrier — every string op below runs its traps.
  try {
    return splitAnchorInner(entry);
  } catch {
    fenceRefuse("splitAnchor");
  }
}

function splitAnchorInner(entry: string): { path: string; anchor: string | null } {
  const i = entry.indexOf("#");
  if (i === -1) return { path: entry, anchor: null };
  return { path: entry.slice(0, i), anchor: entry.slice(i + 1) };
}

/**
 * Canonicalize a VALIDATED entry's path (§14.14.2 comparison basis):
 * anchor stripped, `.` segments removed, duplicate slashes collapsed,
 * trailing slash dropped; case is PRESERVED (the contract's overlap
 * is case-sensitive — two casings of a name on a case-insensitive
 * filesystem are the deployment's problem, not a partition merge).
 * A canonicalized-empty path (entry was `.`/`./`/`a/..`) is
 * REFUSED UPSTREAM by `validateScopeRef` (code
 * `root-canonicalization`, the M6 fix), so it never reaches
 * comparison; the `""` canonicalize still returns for such an entry
 * is treated by overlap as matching nothing (defensive: unscoped is
 * the `[]` marker, never the empty string). The cycle-1 wording
 * "`validateScopeRef` admits it" described the pre-M6 behavior and
 * was FALSE of the shipped code (audit cycle 2 minor).
 */
// G5P-R9-2 fix (audit round-9 F2): §14.12.3 mandates NFC before ANY
// comparison and intake.ts applies it to BOTH operands; this
// canonicalizer shipped without it. macOS checkouts are NFD, git
// trees usually NFC, so an NFD scope entry did not intersect against
// an NFC deny prefix — the fail-closed deny was bypassed by SPELLING,
// and pathOverlap(NFD, NFC) = false split one file's work into two
// groups. NFC-normalize the entry up front: mixed spellings fold to
// ONE canonical path (the same duplicate-folding canonicalUnion
// already performs), never into two comparison operands.
export function canonicalPath(entry: string): string {
  // cycle-22 terra round-5 F3 fence (see fenceRefuse).
  try {
    return canonicalPathInner(entry);
  } catch {
    fenceRefuse("canonicalPath");
  }
}

function canonicalPathInner(entry: string): string {
  const { path } = splitAnchorInner(entry.normalize("NFC"));
  const segs: string[] = [];
  for (const seg of path.split("/")) {
    if (seg === "" || seg === ".") continue;
    segs.push(seg);
  }
  return segs.join("/");
}

/** Strip the anchor from a validated entry (documented: anchors are
 * documentation and norm linkage, never a below-file license —
 * O-G5-2). */
export function stripAnchor(entry: string): string {
  // cycle-22 terra round-5 F3 fence (see fenceRefuse).
  try {
    return splitAnchorInner(entry).path;
  } catch {
    fenceRefuse("stripAnchor");
  }
}

/**
 * File-granular path overlap (§14.14.2): path-prefix containment in
 * EITHER direction over canonical paths — `src` overlaps
 * `src/x.ts`, the same canonical path always overlaps whatever the
 * anchors say. Empty canonical paths never overlap anything (the
 * defensive case documented on `canonicalPath`).
 */
export function pathOverlap(a: string, b: string): boolean {
  // cycle-22 terra round-5 F3 fence (see fenceRefuse): BOTH operands
  // are caller carriers.
  try {
    const ca = canonicalPathInner(a);
    const cb = canonicalPathInner(b);
    if (ca === "" || cb === "") return false;
    return ca === cb || cb.startsWith(ca + "/") || ca.startsWith(cb + "/");
  } catch {
    fenceRefuse("pathOverlap");
  }
}

/* ==================== canonical union (GR-c/d) ====================== */

/** The canonical-union result: either a concrete path set or the
 * whole-repo wildcard marker `["*"]` (§14.14.3 v3 — an unscoped
 * MEMBER makes the union WILDCARD, never empty. Round-15c audit
 * C-3: the empty-union refusal trap is unreachable THROUGH THE
 * AUTHORIZATION FLOW (`revalidateAndAuthorize` refuses an empty
 * retained set before this function is consulted, and refuses an
 * empty effective scope after) — the exported pure functions in
 * isolation CAN produce the empty concrete union
 * (`canonicalUnion([])` → `{wildcard:false, paths:[]}`); callers
 * outside the flow must guard the empty input themselves. */
export interface CanonicalUnion {
  /** true ⇒ the union is the wildcard `["*"]` (some contributing
   * member set was unscoped). `paths` is `["*"]` iff wildcard. */
  readonly wildcard: boolean;
  readonly paths: readonly string[];
}

/**
 * Canonical union over per-member scope-ref sets. Input: one array of
 * validated scopeRefs entries PER CONTRIBUTING FINDING. Any empty
 * contributor (an unscoped finding, §14.14.3) yields the wildcard.
 * Otherwise: canonical, de-duplicated, deterministically sorted
 * (byte order — the same total ordering the canonicalizer uses for
 * keys).
 */
// G5P-R8-1 fix (audit round-8 F1): the canonical union's documented
// order is BYTE order (docs/11 §14.14 — "byte order (not locale
// collation)", the same total ordering canon.ts uses for object keys
// via its `utf8Less`). The default `Array.prototype.sort()` compares
// UTF-16 code units: for a path set mixing a supplementary-plane
// character (emoji, CJK ext, private-use above U+FFFF) with BMP
// characters the two orders DIVERGE (U+1F600 leads with surrogate
// D83D < U+E000 in UTF-16, but F0-prefixed UTF-8 sorts AFTER the
// ED-prefixed U+E000 bytes), so the scope digests derived from this
// set were not the byte-order digests the contract guarantees.
// Explicit UTF-8 byte comparison, duplicated here (island posture:
// canon.ts's comparator is private and this module imports nothing).
const utf8Less = (a: string, b: string): number =>
  Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));

export function canonicalUnion(memberScopeRefs: readonly (readonly string[])[]): CanonicalUnion {
  // cycle-22 terra round-5 F3 fence (see fenceRefuse): the outer
  // array, each per-member refs array, and each entry string are all
  // caller carriers (some()/for-of/length/.add reads run traps).
  try {
    return canonicalUnionInner(memberScopeRefs);
  } catch {
    fenceRefuse("canonicalUnion");
  }
}

function canonicalUnionInner(memberScopeRefs: readonly (readonly string[])[]): CanonicalUnion {
  if (memberScopeRefs.some((refs) => refs.length === 0)) {
    return { wildcard: true, paths: ["*"] };
  }
  const set = new Set<string>();
  for (const refs of memberScopeRefs) {
    for (const entry of refs) {
      const c = canonicalPathInner(entry);
      if (c !== "") set.add(c);
    }
  }
  return { wildcard: false, paths: [...set].sort(utf8Less) };
}

/* ================= authority intersection (GR-d) ==================== */

/**
 * §14.7 episode authority as the PARTITION sees it: prefix form.
 * Episode-scope globs (`"src/**"`) are converted to prefixes by the
 * ADAPTER that builds this shape (contract-island posture — this
 * module never parses globs); the wildcard `"*"` is the whole-episode
 * grant. `deny` entries (policy `notPaths`) are prefixes that are
 * NEVER authorized. Conversion fidelity is pinned by adapter
 * differential vectors (mapping Q2 answer), not by this module.
 */
export interface EpisodeAuthority {
  /** authorized prefixes; `"*"` = whole repo */
  readonly allow: readonly string[];
  /** never-authorized prefixes */
  readonly deny: readonly string[];
}

/** True iff prefix `p` covers path `q` (p == q or p is a proper
 * ancestor directory of q). `"*"` covers everything. */
function covered(p: string, q: string): boolean {
  if (p === "*") return true;
  return q === p || q.startsWith(p + "/");
}

export type IntersectResult =
  | {
      ok: true;
      effective: readonly string[];
      /** allow prefixes the intersection EXCLUDED (F1, audit
       * cycle-1: a deny nested inside an allow cannot be subtracted
       * from `effective`, so the prefix is dropped whole and
       * reported — the caller escalates, never silently narrows).
       * G5P-R13-2: on BOTH branches now — every allow clause the
       * derivation dropped (malformed `..`, root-canonicalizing,
       * star-collapse) is reported, whatever the scope shape. Dropped
       * malformed clauses retain their input path spelling and anchor,
       * NFC-normalized (not necessarily byte-identical to the input).
       * A caller must escalate when this list is nonempty, even if
       * `ok` is true; this pure function does not enforce escalation. */
      excluded: readonly string[];
    }
  | {
      ok: false;
      unauthorized: readonly string[];
      /** G5P-R13-2 (audit of the R13-1 fix): the concrete branch
       * used to return `{ok:false}` with NO clause report, so a
       * malformed allow vanished silently whenever some OTHER allow
       * (or the unauthorized verdict alone) decided the outcome —
       * exactly the silent-vanishing the R11-1 policy refuses. The
       * dropped clauses ride out here too; the caller escalates. */
      excluded: readonly string[];
    };

/**
 * EFFECTIVE AUTHORIZATION = partition scope ∩ §14.7 episode
 * authority (§14.14.5 "Effective authorization is an INTERSECTION",
 * v4 c2): partition uncertainty NEVER grants authority — absence of
 * authority is not permission. Semantics:
 *  - wildcard scope (`["*"]`) intersects TO the authority: the
 *    effective authorization IS the authority's allow set (minus
 *    anything denied). It is NOT a whole-repo grant.
 *  - a concrete entry is authorized iff some allow prefix covers it
 *    AND no deny prefix touches it (a deny nested INSIDE a scope
 *    entry fails closed: file-granular subtraction is not
 *    expressible, and GR-d forbids silent narrowing of a claimed
 *    scope by dropping the denied part — the dispatch is refused and
 *    the owner asked, never widened and never quietly trimmed).
 *  - any unauthorized entry ⇒ `ok:false` naming them; the CALLER
 *    refuses the dispatch + escalates needs-owner. This module
 *    never rewrites the scope.
 */
export function intersectAuthority(
  scope: CanonicalUnion,
  authority: EpisodeAuthority,
): IntersectResult {
  // cycle-22 terra round-5 F3 fence (see fenceRefuse): `scope` and
  // `authority` are caller carriers — the allow/deny array reads,
  // the per-entry string ops, and scope.paths iteration all run
  // traps below; any throw converts to the typed refusal.
  try {
    return intersectAuthorityInner(scope, authority);
  } catch {
    fenceRefuse("intersectAuthority");
  }
}

function intersectAuthorityInner(
  scope: CanonicalUnion,
  authority: EpisodeAuthority,
): IntersectResult {
  // G5P-R9-2 fix (audit round-9 F2): authority entries are normalized
  // here too (both-operand NFC). Producers may hand us NFD spellings
  // (a policy file written on macOS), and every comparison below runs
  // over NFC canonical scope paths — comparing an NFC scope against
  // an un-normalized deny is the exact bypass the probe exploited.
  // G5P-R10-1 fix (flash audit round-10 F1): NFC alone was NOT the
  // whole comparison basis. Scope paths arrive fully canonicalized
  // (`canonicalPath`: `.` segments removed, duplicate slashes
  // collapsed), so an authority prefix spelled `src/./secret` or
  // `src//secret` was prefix-DISTINCT from canonical `src/secret`
  // and the deny was bypassed by PATH SPELLING (probe:
  // intersectAuthority(canonicalUnion([["src/secret/file"]]),
  // {allow:["src"],deny:["src/./secret"]}) returned ok:true).
  // Authority entries now go through the SAME canonicalization as
  // scope paths (NFC + segment normalization), with one carve-out:
  // the wildcard `"*"` is a marker, not a path, and survives
  // verbatim. An entry that canonicalizes to EMPTY (e.g. ".",
  // "./x/..") denotes the repo root: as a DENY it covers EVERY
  // path (fail-closed — dropping it silently would turn a
  // malformed deny-all into no-deny); as an ALLOW it covers
  // NOTHING (the empty-prefix allow grants nothing, fail-closed in
  // the authorization direction).
  // G5P-R11-1 fix (terra audit round-6 F1): canonicalPath REMOVES `.`
  // segments but RETAINS `..` (its validated-input contract never has
  // `..`; validateScopeRef refuses it at finding intake). Authority
  // entries never pass validateScopeRef, so a deny spelled
  // `src/tmp/../secret` stayed prefix-DISTINCT from canonical
  // `src/secret` and the deny was bypassed AGAIN — one round after
  // the F1 fix (probe: intersectAuthority over scope
  // ["src/secret/file"], allow ["src"], deny ["src/tmp/../secret"]
  // returned ok:true; deny "x/.." failed to deny the root).
  // Resolution is deliberately NOT attempted (an unresolvable mix of
  // `..` is exactly what must not be interpreted); instead the
  // malformed entry fails closed on its side of the ledger: a
  // `..`-containing DENY is treated as deny-ALL (an uninterpretable
  // never-authorize clause may never authorize anything by being
  // ignored), a `..`-containing ALLOW grants NOTHING and is dropped
  // into `excluded` (an uninterpretable grant is no grant).
  const hasDotDot = (entry: string): boolean =>
    (entry.normalize("NFC").split("#")[0] ?? "").split("/").some((s) => s === "..");
  const canonAuth = (entry: string): string =>
    entry === "*" ? "*" : canonicalPath(entry.normalize("NFC"));
  // G5P-R13-1 fix (audit round-8 F1): the `"*"` exemption in
  // `canonAuth` was LITERAL (`entry === "*"`) but every comparison
  // below runs over CANONICAL strings (`covered`): an allow entry
  // spelled `./*`, `*//`, `././*`, `.//*`, or `./*#anchor` survives
  // `canonicalPath` AS `"*"` (the `.` and empty segments are dropped)
  // and became a whole-repo grant through a glob back door. The
  // EpisodeAuthority contract admits EXACTLY ONE wildcard spelling —
  // the literal marker (the adapter converts globs to prefixes and
  // never hands this module a glob; the scope side refuses glob chars
  // at intake via `validateScopeRef`). Probe: intersectAuthority over
  // scope ["src/secret/file"] with allow ["./*"] returned ok:true
  // with effective the full path set. Such entries join the R11-1
  // malformed class: as an ALLOW they grant NOTHING and are reported
  // in `excluded` (NFC-normalized input spelling), never effective;
  // as a DENY they were already fail-closed (canonical `"*"` covers
  // every path via `covered`) and now set deny-ALL explicitly, so
  // the posture no longer depends on `covered`'s marker handling.
  // The `hasDotDot` clause keeps precedence: `x/../*` canonicalizes
  // to `x/../*` (canonicalPath RETAINS `..`), so it stays in the
  // `..`-malformed class, never this one.
  const starCollapse = (entry: string): boolean =>
    entry !== "*" && !hasDotDot(entry) && canonAuth(entry) === "*";
  const allowMalformed = authority.allow.filter((a) => a !== "*" && hasDotDot(a));
  const allowStarRaw = authority.allow
    .filter((a) => a !== "*" && !hasDotDot(a) && canonAuth(a) === "*")
    .map((a) => a.normalize("NFC"));
  // G5P-R13-2 (audit of the R13-1 fix): rootRaw lifted OUT of the
  // wildcard branch — the R11-1/R12-1/R13-1 "reported, never
  // silently vanished" policy applies to every dropped allow clause
  // on EVERY branch. The concrete branch used to drop these clauses
  // without a trace (probe: scope ["src/x"], allow ["./*","src"]
  // returned ok:true with excluded:[] — the malformed clause
  // vanished because a DIFFERENT allow decided the outcome). The
  // Input spellings are NFC-normalized (not necessarily byte-identical
  // to the policy file), paired once here and returned on both branches.
  const rootRaw = authority.allow
    .filter((a) => a !== "*" && !hasDotDot(a) && canonAuth(a) === "")
    .map((a) => a.normalize("NFC"));
  const droppedClauses = [
    ...rootRaw,
    ...allowStarRaw,
    ...allowMalformed.map((a) => a.normalize("NFC")),
  ].sort(utf8Less);
  const allow = authority.allow
    .filter((a) => !starCollapse(a) && !(a !== "*" && hasDotDot(a)))
    .map(canonAuth);
  const denyRaw = authority.deny.map(canonAuth);
  // A deny that canonicalizes to "" OR carries a `..` segment denies
  // the repo (root-denial or uninterpretable denial): fail-closed as
  // deny-all — wildcard branch drops every allow, concrete branch
  // makes every path unauthorized.
  // G5P-R13-1: a deny collapsing to the `"*"` MARKER (`./*` and
  // friends) is likewise deny-ALL, stated explicitly rather than
  // relying on `covered` recognizing the collapsed string.
  const denyAll =
    denyRaw.some((d) => d === "" || d === "*") ||
    authority.deny.some((d) => d !== "*" && hasDotDot(d));
  const deny = denyAll ? ["*"] : denyRaw;
  if (scope.wildcard) {
    // F1 fix (audit cycle 1, CRITICAL): a nested deny (deny INSIDE an
    // allow prefix) CANNOT be represented as subtraction over
    // `effective: string[]` — dropping the check silently GRANTED the
    // denied subtree (allow ["src"], deny ["src/secret.ts"] returned
    // effective ["src"]). Fail closed instead: any allow prefix whose
    // subtree contains a deny is DROPPED whole (never grant anything
    // overlapping a denied region) and reported in `excluded` so the
    // caller sees the narrowing and escalates needs-owner. `"*"` with
    // ANY deny is the maximal nested case ⇒ excluded too.
    // F2 fix (audit cycle 2, C2-1): BOTH nesting directions drop
    // the allow. allow-covers-deny (F1) is the un-subtractable
    // nested case; deny-covers-allow (deny ["src"] vs allow
    // ["src/private"]) means the allow subtree is ENTIRELY denied —
    // keeping it would grant a denied subtree (GR-d violation, the
    // exact inverse hole F1 left open). Either way the prefix is
    // dropped whole and reported.
    const drops = (a: string): boolean =>
      a === "*"
        ? deny.length > 0
        : deny.some((d) => covered(a, d) || covered(d, a));
    // G5P-R8-1 fix: byte-order sort (see `utf8Less` above) — these
    // lists feed the effective-scope digests just like `canonicalUnion`.
    // G5P-R11-1: a malformed (`..`-bearing) allow grants nothing and
    // is REPORTED in excluded, so the caller escalates — silently
    // vanishing an authority clause is the same failure the F5
    // malformed-filing policy refuses.
    // G5P-R12-1 fix (terra audit round-7 F1): an allow entry that
    // CANONICALIZES to "" (".", "./x/..") is the root-grant case the
    // R10-1 comment promises grants NOTHING — but it was returned in
    // `effective` as the empty-string prefix (probe: allow [".","src"]
    // over the wildcard scope returned effective ["","src"]), letting
    // a downstream digest read "" as an ordinary scope entry. It is
    // now excluded exactly like a `..`-malformed grant (reported,
    // never effective). The concrete-scope branch was already
    // fail-closed here (an empty prefix covers no path).
    // `excluded` reports the NFC-normalized input spelling, not the
    // empty string it collapsed to; these clauses are paired once
    // above (G5P-R13-2) and folded in here.
    const excluded = [
      ...allow.filter((a) => a !== "" && drops(a)),
      ...droppedClauses,
    ].sort(utf8Less);
    const effective = allow.filter((a) => a !== "" && !drops(a)).sort(utf8Less);
    return { ok: true, effective, excluded };
  }
  const unauthorized: string[] = [];
  for (const p of scope.paths) {
    const allowed = allow.some((a) => covered(a, p));
    // deny touching: a deny that covers p (or IS covered by p —
    // p's subtree contains a denied region) makes p unauthorized
    // fail-closed.
    const denied = deny.some((d) => covered(d, p) || (p !== "*" && covered(p, d)));
    if (!allowed || denied) unauthorized.push(p);
  }
  // G5P-R8-1 fix: byte-order sort on every scope list this function returns.
  // G5P-R13-2: dropped malformed/root/star allow clauses are reported
  // on THIS branch too (NFC-normalized input spellings) — a clause the derivation
  // refused to interpret never vanishes silently, whatever decided
  // the outcome. The caller escalates needs-owner over `excluded`
  // exactly as in the wildcard branch.
  if (unauthorized.length > 0)
    return { ok: false, unauthorized: unauthorized.sort(utf8Less), excluded: droppedClauses };
  return { ok: true, effective: [...scope.paths].sort(utf8Less), excluded: droppedClauses };
}
