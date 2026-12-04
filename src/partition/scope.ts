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
 * primitives. It validates and composes PATH STRINGS; every caller
 * (intake's two paths, authorize.ts) owns its own refusal semantics.
 */

/* ===================== GR-a: scopeRefs closed shape ================== */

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
  | "root-canonicalization";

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
  if (!Array.isArray(refs)) {
    return { ok: false, error: { index: -1, entry: refs, code: "not-a-string" } };
  }
  for (let i = 0; i < refs.length; i++) {
    const code = validateScopeRef(refs[i]);
    if (code !== null) {
      return { ok: false, error: { index: i, entry: refs[i], code } };
    }
  }
  return { ok: true, refs: refs as readonly string[] };
}

/* ================= path canonicalization (GR-d) ===================== */

/** Split an entry into `path` and optional `anchor` at the FIRST
 * `#` (the anchor is free text — a second `#` belongs to it). */
export function splitAnchor(entry: string): { path: string; anchor: string | null } {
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
export function canonicalPath(entry: string): string {
  const { path } = splitAnchor(entry);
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
  return splitAnchor(entry).path;
}

/**
 * File-granular path overlap (§14.14.2): path-prefix containment in
 * EITHER direction over canonical paths — `src` overlaps
 * `src/x.ts`, the same canonical path always overlaps whatever the
 * anchors say. Empty canonical paths never overlap anything (the
 * defensive case documented on `canonicalPath`).
 */
export function pathOverlap(a: string, b: string): boolean {
  const ca = canonicalPath(a);
  const cb = canonicalPath(b);
  if (ca === "" || cb === "") return false;
  return ca === cb || cb.startsWith(ca + "/") || ca.startsWith(cb + "/");
}

/* ==================== canonical union (GR-c/d) ====================== */

/** The canonical-union result: either a concrete path set or the
 * whole-repo wildcard marker `["*"]` (§14.14.3 v3 — an unscoped
 * member makes the union WILDCARD, never empty: the empty-union
 * refusal trap is unreachable by construction, §14.14.5 v6 c4-M14). */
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
export function canonicalUnion(memberScopeRefs: readonly (readonly string[])[]): CanonicalUnion {
  if (memberScopeRefs.some((refs) => refs.length === 0)) {
    return { wildcard: true, paths: ["*"] };
  }
  const set = new Set<string>();
  for (const refs of memberScopeRefs) {
    for (const entry of refs) {
      const c = canonicalPath(entry);
      if (c !== "") set.add(c);
    }
  }
  return { wildcard: false, paths: [...set].sort() };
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
       * Empty for concrete scopes. */
      excluded: readonly string[];
    }
  | { ok: false; unauthorized: readonly string[] };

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
        ? authority.deny.length > 0
        : authority.deny.some((d) => covered(a, d) || covered(d, a));
    const excluded = authority.allow.filter(drops).sort();
    const effective = authority.allow.filter((a) => !drops(a)).sort();
    return { ok: true, effective, excluded };
  }
  const unauthorized: string[] = [];
  for (const p of scope.paths) {
    const allowed = authority.allow.some((a) => covered(a, p));
    // deny touching: a deny that covers p (or IS covered by p —
    // p's subtree contains a denied region) makes p unauthorized
    // fail-closed.
    const denied = authority.deny.some((d) => covered(d, p) || (p !== "*" && covered(p, d)));
    if (!allowed || denied) unauthorized.push(p);
  }
  if (unauthorized.length > 0) return { ok: false, unauthorized: unauthorized.sort() };
  return { ok: true, effective: [...scope.paths].sort(), excluded: [] };
}
