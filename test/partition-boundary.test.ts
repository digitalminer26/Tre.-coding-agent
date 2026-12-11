/**
 * PTA-1 ACTIVATION TRIPWIRE (docs/22, owner decision 2026-11-30, cycle-22
 * round-6; round-8 F2: scanner rewritten from regex to the TypeScript AST).
 *
 * The Partition input trust statement (PTA-1) declares that
 * `src/partition/` receives only parsed-plain carriers (JSON.parse output,
 * test-built values, or supervisor copies of already-parsed data). That
 * declaration holds ONLY while the import graph holds: the sole non-
 * `src/partition/` importers of `src/partition/*` are `src/findings/`
 * (shapes/validators over parsed records) and the test suite.
 *
 * This test is the mechanical half of the tripwire. It fails when ANY
 * other file imports a partition module, because a new importer is exactly
 * the event at which its owner must either fence carriers at the caller
 * (P15 pattern) or re-open PTA-1 as an owner decision. It pins the current
 * exception set explicitly: widening it is a deliberate, visible edit.
 *
 Round-8 audit F1: the original regex scanner MISSED valid import forms —
 * dynamic `import(\`…\`)` (template-literal specifier) and
 * `require("…")` — so a new importer could slip past the guard it was
 * built to police. The scanner is now a real TypeScript AST walk over
 * every .ts/.tsx/.mts/.cts source under src/ (plus scripts/ if present):
 *   - import declarations and export-from (`export * from`)
 *   - dynamic import() with any expression specifier: string literals of
 *     any quote style, and NONLITERAL specifiers (a template/concatenated
 *     path could name the island at runtime, so it FAILS CLOSED — the
 *     owner either proves the resolved set or pins the site here)
 *   - require("…") call expressions
 *   - import-equals (`import x = require("…")`) — a RUNTIME edge in a
 *     CommonJS-flavored file, missed by the round-8 AST walker (round-9
 *     audit F1: the walker claimed to see every form and did not)
 *   - type-position `import("…")` nodes (`type X = import("…").T`,
 *     `typeof import("…")`) — these compile to NOTHING, so they are not
 *     runtime edges. Whether a type-only coupling across the boundary
 *     violates PTA-1 is an OWNER DECISION (docs/22 §D1, owner-confirmed):
 *     the default here is FAIL CLOSED (a type edge is reported; relaxing
 *     it is a visible edit to `TYPE_EDGES_FAIL_CLOSED` below), because
 *     the tripwire's whole purpose is to make boundary coupling LOUD, and
 *     a type edge tends to grow a runtime one beside it.
 *   - type-only DECLARATIONS (`import type { } from`, `export type { }
 *     from`, `import type x = require(…)`): classified `typeOnly` like
 *     import()-type nodes, so the one dial governs all erasable edges
 *     (docs/22 §D1b, owner-confirmed). Scan set: every module extension
 *     under both roots, `.d.ts` included (docs/22 §D1a) — pinned at the
 *     filesystem level, not just claimed in this comment.
 * The scanner itself is pinned by negative tests below: a form the
 * scanner cannot see is a finding, not a blind spot.
 *
 * Round-14h (auditor cycle 5, hitsPartition channel audit):
 *   - E5: ABSOLUTE-path and file:-URL specifiers (plain, file://,
 *     ?query, #fragment) resolve through a symlink into the island
 *     and LOAD island bytes (live), but skipped the "." branch and
 *     were judged by name only — `abs-link.js` hides "partition/".
 *     hitsPartition now classifies every spec the way the loader
 *     does (new URL, no base) and routes the absolute/file: class
 *     through the same realpath machinery as the relative branch.
 *   - F-norm: the WHATWG URL pipeline the loader runs strips
 *     tab/LF/CR ANYWHERE and C0-or-blank at the ends, so obfuscated
 *     spellings (`fi\tle:///…`, `" data:…`, tab-split absolute
 *     paths) still LOAD island bytes while raw prefix regexes miss
 *     them. Scheme tests go through new URL(spec).protocol and the
 *     never-quiet name tests through loaderNormalizedName.
 *   - F-data: data:/blob: specifiers are INLINE-CODE channels (the
 *     specifier itself is executable source, live: tabbed data:
 *     URLs load). Island semantics can be smuggled through a spec
 *     the tripwire used to classify "not a path" — fail closed:
 *     any data:/blob: spec (in any spelling the URL parser accepts)
 *     is a hit.
 *
 * It does NOT police which functions a known importer calls, nor whether
 * a caller's objects are getter-free — caller-derived-carrier detection
 * remains an audit question, per docs/22.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, realpathSync } from "node:fs";

import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire, isBuiltin } from "node:module";
import * as vm from "node:vm";
import ts from "typescript";

const HERE = path.dirname(fileURLToPath(import.meta.url));
// This test runs from BOTH locations: source (test/) and the compiled
// tree (dist/test/) — `npm test` runs the latter. Walk the real repo
// root either way (dist/test/../../ == repo root).
const REPO = [path.resolve(HERE, ".."), path.resolve(HERE, "..", "..")].find(
  (c) => statSync(path.join(c, "src", "partition", "scope.ts"), { throwIfNoEntry: false })?.isFile(),
)!;

// Round-9 audit F1 (extensions) + round-9-final audit (D1a,
// owner-confirmed): BOTH roots scan the full module-extension set
// (JS files parse through the same TS AST; TS files never break a JS
// scan — the distinction bought nothing but a bypass). .d.ts IS
// scanned: it ships no runtime import edge, but an `import("../…")`
// TYPE node inside one is real coupling, and ambient declarations are
// a classic hiding place for it — D1a=A. Runtime refs in a .d.ts are
// mechanically impossible, so the scan costs nothing extra there;
// type refs follow the D1 dial like any others.
const SCAN_EXTS = new Set([".ts", ".tsx", ".mts", ".cts", ".mjs", ".cjs", ".js"]);

// Round-11 audit F1 removed the blanket dot-prefix skip (it made
// `src/.internal/x.ts` importing the island INVISIBLE). Round-12
// audit (terra) then caught that the replacement — a DENY LIST OF
// NAMES applied at every depth — is the same class of hole:
// `src/.journal/consumer.ts` or `src/dist/x.ts` hides behind a name
// that only earns its skip as a repo-root / known-artifact location.
// A name is a naming convention; a PATH is a reviewable claim. The
// exclusion is now EXACT ARTIFACT PATHS: only these locations are
// skipped, anywhere a walk reaches them, and everything else under a
// scan root is scanned by extension alone. (None of these live under
// the tripwire's scan roots today — the set pins the contract, and
// scripts/.journal is the one OBSERVED runtime artifact dir.)
const SKIP_PATHS = new Set([
  path.join(REPO, "node_modules"),
  path.join(REPO, "dist"),
  path.join(REPO, ".git"),
  path.join(REPO, "scripts", ".journal"),
]);

/** Collect every scannable source file under `dir`.
 *  Round-12 audit A1+A2 contract:
 *  - `optional` is ONLY for the CALLER-SUPPLIED root (scripts/ may
 *    legitimately not exist). A readdir failure at any OTHER level,
 *    or a permission/IO failure anywhere, PROPAGATES — an unreadable
 *    directory is never treated as an empty one, because a tripwire
 *    that silently skips what it cannot read is a tripwire that
 *    passes by not scanning.
 *  - skips are SKIP_PATHS (exact artifact paths), never names. */
/** Filesystem seam for the walk. Production uses the real fs; the
 *  unreadable-directory test injects a throwing readdir so the contract
 *  is exercised deterministically (round-12 audit finding 2: chmod 000
 *  is not a reliable EACCES under root / CAP_DAC_OVERRIDE). */
export interface WalkFs {
  readdir: (dir: string) => string[];
  stat: (p: string) => { isDirectory(): boolean };
  /** Real-path of an existing path (symlinks resolved). The loop
   *  guard below needs it, and the symlink-bypass regression tests
   *  inject fakes — so it is part of the seam, not a hidden global:
   *  a fake that could not answer it would silently disable the
   *  guard, which is exactly the fail-silent class round-12 A1
   *  closed for readdir/stat. */
  realpath: (p: string) => string;
}
const REAL_FS: WalkFs = {
  readdir: (d) => readdirSync(d),
  stat: (p) => statSync(p),
  realpath: (p) => realpathSync(p),
};

function* walk(
  dir: string,
  exts: Set<string> = SCAN_EXTS,
  optional = false,
  fs: WalkFs = REAL_FS,
  visited?: Set<string>,
): Generator<string> {
  // Cycle guard (symlink class, audit 2026-12): `src/x -> src` is a
  // directory a naive walk descends forever (stat FOLLOWS symlinks),
  // and a `link -> /somewhere` dir makes content reachable under two
  // paths. Contract: every REAL directory is walked exactly once per
  // walk; a re-encounter is the same content, not new content, so
  // skipping the second visit hides nothing, while walking once means
  // a symlinked tree is still SCANNED (a link is not an exclusion).
  // realpath failure at the ROOT respects `optional` exactly like a
  // readdir failure; mid-walk realpath runs only after a successful
  // stat, so its only realistic failure (ENOENT race) skips the
  // entry and any other error propagates (A1 contract, extended).
  if (visited === undefined) {
    visited = new Set();
    try {
      visited.add(fs.realpath(dir));
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (optional && (code === "ENOENT" || code === "ENOTDIR")) return;
      throw err;
    }
  }
  let entries: string[];
  try {
    entries = fs.readdir(dir);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (optional && (code === "ENOENT" || code === "ENOTDIR")) return; // declared-optional root absent
    throw err; // EACCES/EPERM/etc at any level, or ENOENT at a REQUIRED level: fail loud
  }
  for (const entry of entries) {
    const p = path.join(dir, entry);
    if (SKIP_PATHS.has(p)) continue;
    let st;
    try {
      st = fs.stat(p);
    } catch (err) {
      // Vanished between readdir and stat (a benign race only at
      // walk time — the repo scan is not a tmp sweeper): skip the
      // missing entry, but propagate any unreadability that is not
      // "not found" (A1 again, at the stat level).
      if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw err;
    }
    if (st.isDirectory()) {
      const key = (() => {
        try {
          return fs.realpath(p);
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined; // vanished race
          throw err;
        }
      })();
      if (key === undefined || visited.has(key)) continue; // vanished, or a REAL dir already walked
      visited.add(key);
      yield* walk(p, exts, false, fs, visited); // nested dirs are NEVER optional
    } else if (exts.has(path.extname(p))) yield p; // includes .d.ts (D1a=A)
  }
}

/** One module reference found in a source file. `nonliteral` marks a
 *  dynamic import()/require() whose specifier is not a string literal —
 *  it COULD resolve into the island and is refused fail closed.
 *  `typeOnly` marks a TYPE-position `import("…")` node — no runtime
 *  edge; whether it violates the boundary is the owner decision in
 *  docs/22 §D1 (see TYPE_EDGES_FAIL_CLOSED). */
export interface ModuleRef {
  spec?: string;
  nonliteral: boolean;
  typeOnly?: boolean;
  /** round-12 owner decision D-12.8: a call to an eval-family loader
   *  (`eval(...)`, `Function(...)`, `new Function(...)`). The load it
   *  may construct is NOT statically visible, so there is no spec —
   *  the ref exists purely to make the call LOUD (flag, don't
   *  resolve). Owner decision 2026-12-08: accept as out of scope for
   *  resolution, flag every such call as a finding. */
  evalLoader?: boolean;
  /** Step A of the fail-closed contract (plan
   *  .tre/delegation/partition-scanner-fail-closed.md, owner answers
   *  OG-1/OG-2 2026-07-30): a WRITE whose target path the scanner
   *  could not resolve (dynamic key, non-identifier root, unresolved
   *  Object.* call part) or whose stored value flows through an
   *  accessor body, AND whose value is loader-plausible (contains a
   *  require reference directly or through a resolved candidate).
   *  Such writes were previously DROPPED SILENTLY (terra cycle-4 F6);
   *  the fail-closed contract is reported-or-cited, so each now
   *  surfaces as a loud ref with no spec. */
  droppedWrite?: boolean;
  /** Flattened loader-mention rule (D-12.8 extension, terra cycle-4):
   *  a mention of the loader vocabulary (`require` / `eval` /
   *  `Function`) that NO other rule makes loud — a type-position
   *  identifier (`cls: Function` — D-12.8 deliberately ignores type
   *  positions) or a STRING-literal mention (bracket-form access
   *  keys, config keys, literal-type spellings: `h["require"]`,
   *  `globalThis["Function"]`, `{"eval": …}`). The scanner is
   *  reference-based, never prose-based (see the "comment or string
   *  that is not an import" test), so the MENTION rule is kept
   *  disjoint from the import rules: only exact-token strings and
   *  type-position identifiers. Every mention is loud unless its
   *  (file, token, context) triple appears in LOADER_MENTION_BLESSED
   *  — an owner-pinned, machine-checked residual list. */
  loaderMention?: boolean;
  /** the loader token of a loaderMention ref ("require" | "eval" | "Function") */
  mentionToken?: string;
  /** where the mention sits: "type" = type-position identifier,
   *  "string" = exact-token string/template literal */
  mentionCtx?: "type" | "string";
  /** 1-based line of a loaderMention ref (blessing is pinned by
   *  (file, token, ctx); the line makes a reviewer's diff-check and a
   *  blessed-entry drift failure precise) */
  mentionLine?: number;
}

// OWNER DECISION (docs/22 §D1), not a defect: a type-only `import("…")`
// compiles to nothing, so it is NOT a runtime coupling — but it IS a
// dependency edge, and type edges tend to grow runtime edges beside
// them. The tripwire's purpose is to make any boundary coupling LOUD,
// so the DEFAULT is fail closed: a type edge into the island is an
// offender. An owner who decides type-only coupling is acceptable
// flips this to false (a visible, reviewable edit — which is exactly
// why it is a named constant and not baked into the predicate).
const TYPE_EDGES_FAIL_CLOSED = true;

/** Extract every module reference (static, export-from, dynamic import,
 *  require, import-equals, type-position import()) from a source TEXT
 *  via the TypeScript AST. Pure over text so the scanner itself is
 *  testable against hostile import forms. */
/** Collect names bound (file-locally) to `require` — the one-hop
 *  aliases (`const r = require;`, `let q = global.require;`,
 *  destructured `{ require: myReq } = obj` is NOT tracked) plus the
 *  global `require` itself. round-12 terra C1.
 *  Step A (fail-closed contract, plan OG-1/OG-2 owner answers):
 *  `onDropped` receives every loader-plausible write/path the resolver
 *  could NOT model. Plausibility is evaluated AFTER the candidate
 *  fixpoint (when `containsRequireDeep` sees final candidate lists), so
 *  a value that only LOOKS loader-shaped (`h.x = someUnrelatedVar`)
 *  stays quiet while any write through which a require can reach the
 *  target is reported — reported-or-cited, never silent (terra
 *  cycle 4 F6). The SET of alias names is returned alongside the
 *  gathered dropped-write records (plausibility is evaluated by the
 *  CALLER, after this function's fixpoints have converged, so
 *  containsRequireDeep sees the final candidate lists and alias set). */
// Fail-closed contract (terra cycle-4 F6; plan
// .tre/delegation/partition-scanner-fail-closed.md Step A, owner answers
// OG-1/OG-2 2026-07-30): every write the resolver CANNOT model is recorded
// and surfaced as a loud finding after the candidate + alias fixpoints.
// Plausibility (could the stored value carry a loader?) is evaluated LAST,
// so containsRequireDeep sees the FINAL candidate lists and alias set — a
// write that provably cannot carry a loader stays quiet (bounded
// over-flagging, plan §5). `getter` marks the OG-2 class: a `get:`/`set:`
// accessor whose body references a loader (a Node, not just an Expression,
// so an accessor DECLARATION node is accepted).
type DroppedWrite = { reason: string; value?: ts.Expression; getter?: ts.Node };
/** collectRequireAliases' bundle: the alias-name set, the gathered
 *  unmodelling-drop records, and the plausibility verdict (evaluated by
 *  the CALLER — after the fixpoints converge — on each record). */
type RequireGather = { names: Set<string>; dropped: DroppedWrite[]; plausible: (rec: DroppedWrite) => boolean; createRequireNames: Set<string>; staticRequireFields: Set<string>; containerCreateRequireMembers: Set<string> };
/**
 * Wrapper unwrap for alias classification (convergence MB-1/MB-4):
 * conditional (`c ? a : b`), logical (`a && b`, `a ?? b`, `a || b`),
 * comma (right operand), and assignment (right side) expressions
 * carry their value syntactically — a loader value in ANY arm is a
 * loader value (fail-closed over-flag: the unchosen arm may be the
 * live one). Returns ALL candidate value expressions (parens
 * transparent at every level).
 */
function unparenSafe(e: ts.Expression): ts.Expression {
  let x = e;
  while (ts.isParenthesizedExpression(x)) x = x.expression;
  return x;
}

function wrapperCandidates(e: ts.Expression): ts.Expression[] {
  let x = e;
  while (ts.isParenthesizedExpression(x)) x = x.expression;
  if (ts.isConditionalExpression(x)) return [...wrapperCandidates(x.whenTrue), ...wrapperCandidates(x.whenFalse)];
  if (ts.isBinaryExpression(x)) {
    const k = x.operatorToken.kind;
    if (k === ts.SyntaxKind.CommaToken || k === ts.SyntaxKind.EqualsToken) return wrapperCandidates(x.right);
    if (k === ts.SyntaxKind.AmpersandAmpersandToken || k === ts.SyntaxKind.BarBarToken || k === ts.SyntaxKind.QuestionQuestionToken) {
      return [...wrapperCandidates(x.left), ...wrapperCandidates(x.right)];
    }
  }
  return [x];
}

function collectRequireAliases(sf: ts.SourceFile): RequireGather {
  const names = new Set<string>(["require"]);
  const add = (name: string) => { names.add(name); };
  const isRequireExpr = (e: ts.Expression): boolean => {
    // MB-1: wrappers (ternary/logical/comma/assign) — any candidate
    // arm that is a require expression qualifies (fail-closed).
    return wrapperCandidates(e).some((c) =>
      (ts.isIdentifier(c) && (c.text === "require" || names.has(c.text))) ||
      (ts.isPropertyAccessExpression(c) && c.name.text === "require") ||
      (ts.isElementAccessExpression(c) && c.argumentExpression !== undefined
        && ts.isStringLiteralLike(c.argumentExpression) && c.argumentExpression.text === "require"));
  };
  // MB-2: binding elements whose key (or shorthand name) is
  // createRequire, in a destructure whose source is a require/
  // createRequire expression — the local names join the
  // createRequire binding set.
  const collectRenamedCreateRequireBindings = (pattern: ts.BindingPattern): void => {
    pattern.elements.forEach((el) => {
      if (!ts.isBindingElement(el)) return;
      if (ts.isArrayBindingPattern(el.name) || ts.isObjectBindingPattern(el.name)) {
        collectRenamedCreateRequireBindings(el.name);
        return;
      }
      if (!ts.isIdentifier(el.name)) return;
      const key = el.propertyName !== undefined ? keyTextOf(el.propertyName) : el.name.text;
      if (key === "createRequire") createRequireNames.add(el.name.text);
    });
  };
  const keyTextOf = (pn: ts.PropertyName | undefined): string | undefined => {
    if (pn === undefined) return undefined;
    if (ts.isIdentifier(pn)) return pn.text;
    if (ts.isStringLiteralLike(pn)) return pn.text;
    if (ts.isComputedPropertyName(pn) && ts.isStringLiteralLike(pn.expression)) return pn.expression.text;
    if (ts.isNumericLiteral(pn)) return pn.text;
    return undefined;
  };
  const visit = (n: ts.Node): void => {
    // MB-2 (independent of the chain below — collectDestructured
    // would otherwise claim every binding pattern first):
    // key-named-createRequire destructure bindings collect
    // regardless of source provenance (the require-destructure
    // precedent: key match is syntactic, fail-closed).
    if (ts.isVariableDeclaration(n) && n.initializer !== undefined
      && (ts.isArrayBindingPattern(n.name) || ts.isObjectBindingPattern(n.name))) {
      collectRenamedCreateRequireBindings(n.name);
    }
    if (ts.isVariableDeclaration(n) && n.initializer !== undefined) {
      if (ts.isIdentifier(n.name) && isRequireExpr(n.initializer)) add(n.name.text);
      else if (ts.isArrayBindingPattern(n.name) || ts.isObjectBindingPattern(n.name)) collectDestructured(n.name, n.initializer);
      // Convergence audit MB-2 (2026-12-09): destructure-renamed
      // createRequire bindings — `const {createRequire: cr2} = M`
      // (default-import member), `const {createRequire} =
      // require("node:module")`, and destructure of a createRequire
      // CALL result's sibling... the binding NAME (or its key) is
      // createRequire: collect as a createRequire local name so
      // `cr2(url)(spec)` and `const r = cr2(url)` classify.
      // Convergence audit CB-2 (2026-12-09): `const r =
      // createRequire(import.meta.url); r(spec)` is an in-file loader
      // edge exactly like `const r = require` — the createRequire
      // import is already a scanned literal ref ("node:module"), but
      // the RESULT's calls were invisible (live-probed island load
      // with zero policy refs). A variable bound to a createRequire
      // CALL (bare, renamed import, or member form `M.createRequire`
      // — fail-closed member-name match, the `<x>.require` precedent)
      // joins the alias set, so requireSpecOfCall classifies its
      // literal specs and flags nonliteral ones. Runs inside the
      // same fixpoint visit, so alias chains through it converge.
      else if (ts.isIdentifier(n.name) && isCreateRequireCall(n.initializer)) add(n.name.text);
    }
    // OB-1 (convergence confirmation): destructure-assignment of
    // the createRequire function itself —
    // `let cr; ({cr} = {cr: createRequire})` — the pattern binds
    // syntactically (same-file, no dataflow). NOTE: in an assignment
    // expression TS parses the left as an ObjectLiteralExpression
    // (shorthand properties), not a BindingPattern — handle both.
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken
      && (ts.isObjectBindingPattern(n.left) || ts.isObjectLiteralExpression(n.left))) {
      const lhsProps: ts.Node[] = ts.isObjectBindingPattern(n.left)
        ? [...n.left.elements]
        : [...n.left.properties];
      const rhs = unparenSafe(n.right);
      if (ts.isObjectLiteralExpression(rhs)) {
        for (const prop of rhs.properties) {
          if (!ts.isPropertyAssignment(prop) || !ts.isIdentifier(prop.name) || !isCreateRequireValue(prop.initializer)) continue;
          const propKey = prop.name.text;
          for (const el of lhsProps) {
            if (ts.isBindingElement(el)) {
              if (!ts.isIdentifier(el.name)) continue;
              const key = el.propertyName !== undefined
                ? (ts.isIdentifier(el.propertyName) ? el.propertyName.text : ts.isStringLiteralLike(el.propertyName) ? el.propertyName.text : undefined)
                : el.name.text;
              if (key === propKey) createRequireNames.add(el.name.text);
            } else if (ts.isShorthandPropertyAssignment(el) && el.name.text === propKey) {
              createRequireNames.add(el.name.text);
            }
          }
        }
      }
    }
    // MB-1: assignment-after-declaration (`let r; r = require` /
    // `r = createRequire(u)`) — same-file syntactic binding.
    // NB-2 (convergence confirmation 1): assigning the createRequire
    // FUNCTION itself (`let cr; cr = createRequire; cr(u)(spec)`)
    // joins the createRequire binding set, mirroring renamed imports.
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken
      && ts.isIdentifier(n.left)) {
      if (isRequireExpr(n.right) || isCreateRequireCall(n.right)) add(n.left.text);
      const rv = unwrapExpr(n.right);
      if (ts.isIdentifier(rv) && createRequireNames.has(rv.text)) createRequireNames.add(n.left.text);
      else if (ts.isPropertyAccessExpression(rv) && rv.name.text === "createRequire") createRequireNames.add(n.left.text);
    }
    // NB-5 (convergence confirmation 1): for-of binding patterns —
    // `for (const [[r]] of [[require]])` binds r to the require
    // value syntactically (the iterable literal's elements are the
    // bindings' sources). Route through the same destructure
    // collector with the iterated expression as the initializer.
    if ((ts.isForOfStatement(n) || ts.isForInStatement(n))
      && ts.isVariableDeclarationList(n.initializer)) {
      for (const d of n.initializer.declarations) {
        if (ts.isArrayBindingPattern(d.name) || ts.isObjectBindingPattern(d.name)) {
          collectDestructured(d.name, n.expression);
        }
      }
    }
    // NB-4 collection: member writes / literal properties holding
    // the createRequire function value.
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken
      && ts.isPropertyAccessExpression(n.left) && ts.isIdentifier(n.left.expression)
      && isCreateRequireValue(n.right)) {
      containerCreateRequireMembers.add(`${n.left.expression.text}.${n.left.name.text}`);
    }
    if (ts.isPropertyAssignment(n) && ts.isIdentifier(n.name) && isCreateRequireValue(n.initializer)) {
      const host = n.parent.parent;
      if (host !== undefined && ts.isVariableDeclaration(host) && ts.isIdentifier(host.name)) {
        containerCreateRequireMembers.add(`${host.name.text}.${n.name.text}`);
      }
    }
    // NB-2: default-parameter and static-field bindings
    // (`function f(r = require)`, `class C { static r = require }`)
    // are same-file syntactic bindings — the value is written in
    // this file, no dataflow. NOTE: a default-param name shadows in
    // scope only; the alias set is file-wide (the collector's
    // existing over-approximate posture — fail-closed).
    if (ts.isParameter(n) && ts.isIdentifier(n.name) && n.initializer !== undefined) {
      if (isRequireExpr(n.initializer) || isCreateRequireCall(n.initializer)) add(n.name.text);
    }
    // NB-5 scoped: a STATIC class field bound to a require value
    // (`class C { static r = require }`) records the PAIR
    // "C.r" — bare field names must not enter the file-wide alias
    // set (the round-12 sibling-scope pin: a same-named container
    // field in another scope must not leak). Object-literal
    // PropertyAssignment keeps the name-based posture below via
    // the container machinery, not here.
    if (ts.isPropertyDeclaration(n) && ts.isIdentifier(n.name) && n.initializer !== undefined
      && n.parent !== undefined && ts.isClassDeclaration(n.parent) && n.parent.name !== undefined
      && n.modifiers?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword)) {
      if (isRequireExpr(n.initializer) || isCreateRequireCall(n.initializer)) {
        staticRequireFields.add(`${n.parent.name.text}.${n.name.text}`);
      }
    }
    ts.forEachChild(n, visit);
  };
  // `createRequire(...)` recognizing: bare identifier (any import
  // binding named createRequire — the import itself is a scanned ref;
  // an in-file-local function of that name is the accepted param/
  // cross-file residual family), member access ending in
  // `.createRequire` (dot or literal-computed), parenthesized.
  // Convergence audit CB-2 follow-up: RENAMED imports (`import {
  // createRequire as cr }`) — collect the local binding names of
  // `createRequire` imported from "node:module" (the only module
  // exporting it) in a pre-pass, so `cr(...)` recognizes too. A
  // same-named local from another module is the residual family.
  const createRequireNames = new Set<string>(["createRequire"]);
  // NB-5: "ClassName.fieldName" pairs for static require fields.
  const staticRequireFields = new Set<string>();
  // NB-4 (convergence confirmation): "objName.memberName" pairs
  // whose VALUE is the createRequire function itself in-file
  // (`const o = {cr: createRequire}`, `o.cr = M.createRequire`) —
  // calling through the member is the KB-1 IIFE edge.
  const containerCreateRequireMembers = new Set<string>();
  const isCreateRequireValue = (e: ts.Expression): boolean => {
    const x = unparenSafe(e);
    if (ts.isIdentifier(x)) return createRequireNames.has(x.text);
    if (ts.isPropertyAccessExpression(x)) return x.name.text === "createRequire";
    if (ts.isElementAccessExpression(x) && x.argumentExpression !== undefined
      && ts.isStringLiteralLike(x.argumentExpression)) return x.argumentExpression.text === "createRequire";
    return false;
  };
  const collectImportBindings = (n: ts.Node): void => {
    if (ts.isImportDeclaration(n) && ts.isStringLiteralLike(n.moduleSpecifier)
        && n.moduleSpecifier.text === "node:module" && n.importClause?.namedBindings !== undefined
        && ts.isNamedImports(n.importClause.namedBindings)) {
      for (const el of n.importClause.namedBindings.elements) {
        if (el.propertyName !== undefined && el.propertyName.text === "createRequire") {
          createRequireNames.add(el.name.text);
        }
      }
    }
    ts.forEachChild(n, collectImportBindings);
  };
  collectImportBindings(sf);
  const isCreateRequireCall = (e: ts.Expression): boolean => {
    // MB-1: wrapper candidates (ternary/logical/comma/assign arms).
    return wrapperCandidates(e).some((c) => isCreateRequireCallDirect(c));
  };
  const isCreateRequireCallDirect = (e: ts.Expression): boolean => {
    let x = unwrapExpr(e);
    if (!ts.isCallExpression(x)) return false;
    let callee: ts.Expression = x.expression;
    while (ts.isParenthesizedExpression(callee)) callee = callee.expression;
    if (ts.isIdentifier(callee)) return createRequireNames.has(callee.text);
    if (ts.isPropertyAccessExpression(callee)) {
      // NB-4: container-stored createRequire (`o.cr(url)` where
      // o.cr was bound to the createRequire value in-file).
      if (ts.isIdentifier(callee.expression)
        && containerCreateRequireMembers.has(`${callee.expression.text}.${callee.name.text}`)) return true;
      return callee.name.text === "createRequire";
    }
    if (ts.isElementAccessExpression(callee) && callee.argumentExpression !== undefined
      && ts.isStringLiteralLike(callee.argumentExpression)) {
      return callee.argumentExpression.text === "createRequire";
    }
    return false;
  };
  // round-13 (cycle-1 audit MAJOR): `const {require:r} = {require}; r(s)`
  // really loads — a destructured binding is an in-file alias just like
  // `const r = require`, and the source property is in the scanned file
  // (NOT the accepted D-12.6 cross-file/param class). Fail-closed: any
  // object-binding property NAMED `require` (dot, literal computed, or
  // shorthand) yields its local name as an alias, regardless of the
  // object's provenance — `<x>.require` is already treated as CJS-require
  // at call sites. Array patterns alias only when the initializer is an
  // array literal with a require expression at the same index.
  // PropertyName → its literal key text (a QUOTED key {"r":…} must
  // compare as `r`, not `"r"` — cycle-3 audit: raw getText() keeps the
  // quotes and hid the alias).
  const keyText = (pn: ts.PropertyName | undefined): string | undefined => {
    if (pn === undefined) return undefined;
    if (ts.isIdentifier(pn)) return pn.text;
    if (ts.isStringLiteralLike(pn)) return pn.text;
    if (ts.isComputedPropertyName(pn) && ts.isStringLiteralLike(pn.expression)) return pn.expression.text;
    if (ts.isNumericLiteral(pn)) return pn.text;
    return undefined;
  };
  // Grouping is transparent everywhere (cycle-2 audit).
  const unwrapExpr = (e: ts.Expression): ts.Expression => {
    let x = e;
    while (ts.isParenthesizedExpression(x)) x = x.expression;
    return x;
  };
  // Fail-closed reachability: does a require expression sit anywhere in
  // this literal's value graph (grouping, array elements, spreads, object
  // property values, object spreads, shorthand {require})? Used wherever a
  // fixed index or key can no longer be trusted (a spread shifts positions).
  // Cycle-3 audit: reachability follows DATAFLOW, not just syntax —
  // identifiers resolve through their container candidates
  // (`const inner={r:require}; const holder={inner}` reaches the loader
  // through `inner`). Container nodes stay opaque (no deep syntactic
  // walk), so function bodies never leak. Cycle-guarded on node pos.
  const containsRequireDeep = (e: ts.Expression, seen: Set<ts.Node> = new Set()): boolean => {
    const x = unwrapExpr(e);
    if (seen.has(x)) return false; // identity, not pos: synthetic
                                   // path-write nodes share pos === -1
    seen.add(x);
    if (isRequireExpr(x)) return true;
    if (ts.isSpreadElement(x)) return containsRequireDeep(x.expression, seen);
    if (ts.isIdentifier(x)) {
      for (const c of lookup(x, x.text)) if (containsRequireDeep(c, seen)) return true;
      return false;
    }
    if (ts.isArrayLiteralExpression(x)) return x.elements.some((el) => containsRequireDeep(el, seen));
    if (ts.isObjectLiteralExpression(x)) {
      return x.properties.some((p) =>
        ts.isPropertyAssignment(p) ? containsRequireDeep(p.initializer, seen)
          : ts.isSpreadAssignment(p) ? containsRequireDeep(p.expression, seen)
          : ts.isShorthandPropertyAssignment(p) && containsRequireDeep(p.name, seen));
    }
    return false;
  };
  // Static member path rooted at an identifier (`h.a["b"]` ->
  // {root:"h", keys:["a","b"]}; any dynamic member access -> null).
  // Cycle-3 audit: property WRITES (`holder.inner = {r: require}`) bind
  // by path because reads (`const {r} = holder.inner`) resolve by path.
  // Element-access key: string/numeric literal directly, or an
  // identifier whose file-scope candidates include a string/numeric
  // literal (`const k="inner"; h[k]` — cycle-3 terra: a variable key
  // must not defeat path resolution). Dynamic (non-static) keys ->
  // undefined; that residual matches the accepted D-12.7 computed-name
  // class only for NON-literal-composable keys (docs/22).
  const memberKeyOf = (arg: ts.Expression | undefined): string | undefined => {
    if (arg === undefined) return undefined;
    const x = unwrapExpr(arg);
    if (ts.isStringLiteralLike(x) || ts.isNumericLiteral(x)) return x.text;
    if (ts.isIdentifier(x)) {
      for (const c of lookup(x, x.text)) {
        const y = unwrapExpr(c);
        if (ts.isStringLiteralLike(y) || ts.isNumericLiteral(y)) return y.text;
      }
      // pathOf runs BEFORE the candidate fixpoint, so scopes may still
      // be empty: fall back to a direct scan of the collected
      // declarations (complete once gatherDecls has run).
      for (const d of declsAll) {
        if (!ts.isIdentifier(d.name) || d.name.text !== x.text || d.initializer === undefined) continue;
        const y = unwrapExpr(d.initializer);
        if (ts.isStringLiteralLike(y) || ts.isNumericLiteral(y)) return y.text;
      }
    }
    return undefined;
  };
  const pathOf = (e: ts.Expression): { root: string; keys: string[] } | null => {
    const keys: string[] = [];
    let cur: ts.Node = unwrapExpr(e);
    for (;;) {
      const x = unwrapExpr(cur as ts.Expression);
      if (ts.isPropertyAccessExpression(x)) {
        keys.unshift(x.name.text);
        cur = unwrapExpr(x.expression as ts.Expression);
      } else if (ts.isElementAccessExpression(x)) {
        const k = memberKeyOf(x.argumentExpression);
        if (k === undefined) return null; // dynamic key: path is untrustworthy
        keys.unshift(k);
        cur = unwrapExpr(x.expression as ts.Expression);
      } else break;
    }
    const root = unwrapExpr(cur as ts.Expression);
    if (!ts.isIdentifier(root) || root.text === "require" || root.text === "global") return null;
    return { root: root.text, keys };
  };
  // Over-flag every identifier a pattern binds (used when a spread makes
  // the positional match untrustworthy for a nested pattern).
  const addAllBindings = (pattern: ts.BindingPattern): void => {
    for (const el of pattern.elements) {
      if (!ts.isBindingElement(el)) continue;
      if (ts.isIdentifier(el.name)) add(el.name.text);
      else addAllBindings(el.name);
    }
  };
  const collectDestructured = (pattern: ts.BindingPattern, initRaw: ts.Expression | undefined): void => {
    if (initRaw === undefined) { collectDestructuredWith(pattern, undefined); return; }
    for (const c of candidatesFor(initRaw)) collectDestructuredWith(pattern, c);
  };
  const collectDestructuredWith = (pattern: ts.BindingPattern, init: ts.Expression | undefined): void => {
    const arrInit = init !== undefined && ts.isArrayLiteralExpression(init) ? init : undefined;
    const arrHasSpread = arrInit !== undefined && arrInit.elements.some((e) => ts.isSpreadElement(e));
    const objInit = init !== undefined && ts.isObjectLiteralExpression(init) ? init : undefined;
    pattern.elements.forEach((el, i) => {
      if (!ts.isBindingElement(el)) return; // array rest elements carry no name
      if (ts.isArrayBindingPattern(el.name) || ts.isObjectBindingPattern(el.name)) {
        // Nested pattern. Positional sub-initializer only when no spread
        // could have shifted the index; otherwise over-flag its bindings
        // if any require is reachable through the literal.
        let subInit: ts.Expression | undefined;
        if (arrInit !== undefined) {
          if (!arrHasSpread) subInit = arrInit.elements[i];
          else if (containsRequireDeep(arrInit)) addAllBindings(el.name);
        } else if (objInit !== undefined) {
          // an object spread can supply ANY key (audit round 4): with a
          // spread present and require reachable through the literal, the
          // key match is untrustworthy — over-flag the nested pattern's
          // bindings, mirroring the array-spread rule above.
          if (objInit.properties.some((p) => ts.isSpreadAssignment(p)) && containsRequireDeep(objInit)) {
            addAllBindings(el.name);
          }
          if (el.propertyName !== undefined) {
            const wantKey = keyText(el.propertyName);
            if (wantKey !== undefined) {
              for (const prop of objInit.properties) {
                if (ts.isPropertyAssignment(prop) && keyText(prop.name) === wantKey) subInit = prop.initializer;
              }
            }
          }
        }
        // Recurse unconditionally: the key-NAMED-require rule is
        // provenance-independent (D-13.1).
        collectDestructured(el.name, subInit);
        // A nested default is an in-file container: it supplies values
        // when the property is absent (`{x: {r} = ({r: require})} = {}`).
        if (el.initializer !== undefined) collectDestructured(el.name, el.initializer);
        return;
      }
      if (ts.isObjectBindingPattern(pattern)) {
        const pn = el.propertyName;
        const localName = ts.isIdentifier(el.name) ? el.name.text : undefined;
        // Key named `require` by normalized text: identifier, string,
        // literal-computed, and no-substitution template keys all denote
        // the same runtime property (audit round 5: the template form
        // `{[`require`]: r}` was missed by the string-literal-only check).
        const keyIsRequire = pn === undefined
          ? (ts.isIdentifier(el.name) && isRequireExpr(el.name)) // shorthand {require}
          : (ts.isIdentifier(pn) && isRequireExpr(pn)) || keyText(pn) === "require";
        let valueIsRequire = false;
        if (objInit !== undefined) {
          // an object spread can supply any key: trust reachability, not the key
          if (objInit.properties.some((p) => ts.isSpreadAssignment(p)) && containsRequireDeep(objInit)) {
            valueIsRequire = true;
          }
          const wantKey = pn === undefined ? localName : keyText(pn);
          if (wantKey !== undefined) {
            for (const prop of objInit.properties) {
              const pk = ts.isPropertyAssignment(prop) ? keyText(prop.name)
                : ts.isShorthandPropertyAssignment(prop) ? prop.name.text : undefined;
              if (pk === undefined || pk !== wantKey) continue;
              if (ts.isPropertyAssignment(prop) ? containsRequireDeep(prop.initializer)
                  : ts.isShorthandPropertyAssignment(prop) && isRequireExpr(prop.name)) valueIsRequire = true;
            }
          }
        }
        const defaultIsRequire = el.initializer !== undefined && containsRequireDeep(el.initializer);
        if ((keyIsRequire || valueIsRequire || defaultIsRequire) && localName !== undefined) add(localName);
      } else {
        // Array binding element. Value at a trusted literal index, or a
        // default, aliases when it is require.
        let valueIsRequire = false;
        if (arrInit !== undefined) {
          if (!arrHasSpread) {
            const elem = arrInit.elements[i];
            valueIsRequire = elem !== undefined && containsRequireDeep(elem);
          } else {
            valueIsRequire = containsRequireDeep(arrInit);
          }
        }
        const defaultIsRequire = el.initializer !== undefined && containsRequireDeep(el.initializer);
        if ((valueIsRequire || defaultIsRequire) && ts.isIdentifier(el.name)) add(el.name.text);
      }
    });
  };
  // Audit round 6 (O-1): one-hop CONTAINER tracking. `const o =
  // {r: require}; const {r} = o; r(s)` stores the loader in a same-file
  // container variable and destructures it later — D-12.6's
  // cross-file/param rationale does not cover it (the whole chain is in
  // this file), and leaving it unseen contradicts the in-file closure
  // claim. Resolution stays syntactic: a variable bound to an
  // object/array literal (possibly via another such variable) is a
  // container; destructuring from it resolves to that literal, so the
  // normal key/index rules apply PRECISELY (no over-flag: `const {x} = o`
  // with x absent from the literal stays quiet).
  // Audit round 7 (O-1 follow-up): SCOPE-AWARE container resolution.
  // Resolve conservatively across enclosing scopes: function-level scope
  // approximates blocks, so candidates from ALL enclosing scopes must be
  // retained. Stopping at the first match can hide a visible outer binding
  // when an inner block declares the same name. This may over-flag shadows.
  // Propagation runs to a true fixpoint (bounded: the candidate set is a
  // finite set of literal/identifier nodes).
  const scopeOf = (n: ts.Node): ts.Node => {
    let p: ts.Node = n;
    while (p.parent !== undefined && !(ts.isFunctionLike(p) || ts.isSourceFile(p))) p = p.parent;
    return p;
  };
  const scopes = new Map<ts.Node, Map<string, ts.Expression[]>>();
  const bind = (scope: ts.Node, name: string, expr: ts.Expression): boolean => {
    let m = scopes.get(scope);
    if (m === undefined) { m = new Map(); scopes.set(scope, m); }
    let list = m.get(name);
    if (list === undefined) { list = []; m.set(name, list); }
    if (list.includes(expr)) return false;
    list.push(expr);
    return true;
  };
  const lookup = (from: ts.Node, name: string): ts.Expression[] => {
    let p: ts.Node | undefined = from;
    const candidates: ts.Expression[] = [];
    while (p !== undefined) {
      if (ts.isFunctionLike(p) || ts.isSourceFile(p)) {
        const hit = scopes.get(p)?.get(name);
        if (hit !== undefined) candidates.push(...hit);
      }
      p = p.parent;
    }
    return candidates;
  };
  // O-2 shape 3: a member access on a container (`const {x} =
  // holder.inner`, also holder["inner"]) resolves through the
  // container's literal candidates to the property value. Recursive,
  // so chains (h.a.b) resolve; a base with no literal candidate falls
  // back to the expression itself (unresolved, matches nothing).
  // Audit round extensions: (a) a matched value that is an IDENTIFIER
  // resolves through its own container candidates (`const inner =
  // {r: require}; const holder = {inner}; const {r} = holder.inner`;
  // shorthand and explicit `{inner: inner}`); (b) a candidate literal
  // containing a spread with require reachable through it yields the
  // literal ITSELF, so the existing spread rule in
  // collectDestructuredWith over-flags the pattern's bindings
  // (`const holder = {...{inner: {r: require}}}`).
  const memberCandidates = (base: ts.Expression, key: string): ts.Expression[] => {
    const out: ts.Expression[] = [];
    for (const c of candidatesFor(base)) {
      if (!ts.isObjectLiteralExpression(c)) continue;
      if (c.properties.some((p) => ts.isSpreadAssignment(p)) && containsRequireDeep(c)) { out.push(c); continue; }
      for (const prop of c.properties) {
        let v: ts.Expression | undefined;
        if (ts.isPropertyAssignment(prop) && keyText(prop.name) === key) v = prop.initializer;
        else if (ts.isShorthandPropertyAssignment(prop) && prop.name.text === key) v = prop.name;
        if (v === undefined) continue;
        v = unwrapExpr(v); // cycle-3 audit: `{inner: (inner)}` — grouping
                           // must not defeat the identifier resolution
        if (ts.isIdentifier(v)) {
          const hit = lookup(v, v.text);
          if (hit.length > 0) { out.push(...hit); continue; }
        }
        out.push(v);
      }
    }
    return out;
  };
  // All candidate initializers for a destructuring source: a resolved
  // container identifier yields every candidate; anything else is itself.
  const candidatesFor = (e: ts.Expression): ts.Expression[] => {
    const x = unwrapExpr(e);
    if (ts.isIdentifier(x)) {
      const hit = lookup(x, x.text);
      return hit.length > 0 ? hit : [x];
    }
    if (ts.isPropertyAccessExpression(x)) return memberCandidates(x.expression, x.name.text);
    if (ts.isElementAccessExpression(x) && x.argumentExpression !== undefined
        && ts.isStringLiteralLike(x.argumentExpression)) {
      return memberCandidates(x.expression, x.argumentExpression.text);
    }
    return [x];
  };
  const declsAll: ts.VariableDeclaration[] = [];
  const asgsAll: ts.BinaryExpression[] = [];
  // Every path-shaped write gathered raw (paths resolve AFTER gathering:
  // a variable key `const k="inner"; h[k].inner = …` needs `k`'s
  // declaration collected). `extraKeys` come from Object.* call forms
  // where the stored key is not part of a member-expression LHS.
  const pathWrites: { target: ts.Expression; extraKeys: string[]; value: ts.Expression }[] = [];
  // Fail-closed contract (terra cycle-4 F6; plan
  // .tre/delegation/partition-scanner-fail-closed.md Step A, owner answers
  // OG-1/OG-2 2026-07-30): every write the resolver CANNOT model is recorded
  // here and surfaced via `onDropped` after the candidate + alias fixpoints.
  // Plausibility (could the stored value carry a loader?) is evaluated LAST,
  // so containsRequireDeep/plausibleLoader see the FINAL candidate lists and
  // alias set — a write that provably cannot carry a loader stays quiet
  // (bounded over-flagging, plan §5). `getter` marks the OG-2 class: a
  // `get:` accessor whose body references a loader (function-like node —
  // (DroppedWrite declared at module scope above.)
  const droppedWrites: DroppedWrite[] = [];
  // Cycle-3 terra: assignment-kind writes go beyond `=` — compound AND
  // logical assignment (`||=` / `&&=` / `??=` / `+=` …) all STORE the
  // RHS into the target under conditions the scanner cannot evaluate,
  // so every assignment operator is collected (fail-closed over-flag).
  const isAssignOp = (k: ts.SyntaxKind): boolean =>
    k >= ts.SyntaxKind.FirstAssignment && k <= ts.SyntaxKind.LastAssignment;
  const isLogical = (k: ts.SyntaxKind): boolean =>
    k === ts.SyntaxKind.BarBarToken || k === ts.SyntaxKind.AmpersandAmpersandToken
    || k === ts.SyntaxKind.QuestionQuestionToken;
  // A value's candidate expressions: a LOGICAL expression (`x || {r:
  // require}`) stores one of its operands at runtime, so BOTH flatten
  // into the candidate list (cycle-3 terra: `h.inner = h.inner ||
  // {r: require}` really loads). Everything else is itself.
  const valueFlats = (v: ts.Expression): ts.Expression[] => {
    const x = unwrapExpr(v);
    if (ts.isBinaryExpression(x) && isLogical(x.operatorToken.kind)) {
      return [...valueFlats(x.left), ...valueFlats(x.right)];
    }
    return [x];
  };
  const bindableValue = (v: ts.Expression): boolean =>
    ts.isObjectLiteralExpression(v) || ts.isArrayLiteralExpression(v)
    || ts.isIdentifier(v) || ts.isPropertyAccessExpression(v) || ts.isElementAccessExpression(v);
  // Object.assign / Object.defineProperty / Object.setPrototypeOf calls.
  const objectCallOf = (n: ts.Node): { name: string; recv: string; args: ts.NodeArray<ts.Expression> } | null => {
    if (!ts.isCallExpression(n) || !ts.isPropertyAccessExpression(n.expression)) return null;
    const recv = unwrapExpr(n.expression.expression);
    // Meta cycle-5 M1: `Reflect` is the forwarding facade for the same
    // write APIs — `Reflect.defineProperty/defineProperties/set` are
    // runtime-identical to their Object.* siblings (the F2 fix was
    // written only for Object.defineProperty; these stayed silent).
    // Analyze both globals with the same rules; a user shadowing
    // `Reflect` is exactly the over-flag posture wants.
    if (!ts.isIdentifier(recv) || (recv.text !== "Object" && recv.text !== "Reflect")) return null;
    return { name: n.expression.name.text, recv: recv.text, args: n.arguments };
  };
  // Descriptor analysis shared by EVERY defineProperty-shaped write —
  // Object.defineProperty, Reflect.defineProperty (Meta cycle-5 M1/M2)
  // and each entry of Object/Reflect.defineProperties (cycle-6 M1).
  // These forms are runtime-identical, so they MUST run the same rules:
  // a fix written only for one name/receiver pair leaves the siblings as
  // silent bypasses (exactly the class cycle-5 F2 fixed one level down).
  // `key === undefined` ⇒ the defined property name is dynamic; `desc`
  // is the (unwrapped) descriptor expression.
  const handleDescriptor = (target: ts.Expression, key: string | undefined, desc: ts.Expression | undefined): void => {
    if (key === undefined) {
      // Step A: a non-static key means an unknown property gets
      // defined — the write is unmodeled (D-12.7-class ONLY if
      // loader-implausible; reported otherwise).
      droppedWrites.push({ reason: "defineProperty dynamic key", value: desc ?? target });
      return;
    }
    if (desc === undefined || !ts.isObjectLiteralExpression(desc)) {
      // An identifier/computed descriptor object is unmodeled.
      droppedWrites.push({ reason: "defineProperty descriptor not a literal", value: desc ?? target });
      return;
    }
    let v: ts.Expression | undefined;
    for (const prop of desc.properties) {
      if (ts.isGetAccessorDeclaration(prop) || ts.isSetAccessorDeclaration(prop)) {
        // OG-2 (owner answer 2026-07-30): a get/set accessor
        // whose BODY references a loader is reported even though
        // the flow through the call body is unmodeled.
        droppedWrites.push({ reason: "defineProperty accessor body", getter: prop.body ?? prop });
        continue;
      }
      // Terra cycle-5 F2: `{ get(){…} }` and `{ ["get"](){…} }`
      // parse as METHODS named get/set (NOT accessor
      // declarations), and `{ get: fn }` is a property
      // assignment — none of the three hit the branch above,
      // yet at runtime all THREE are the descriptor getter (the
      // method/function value is called and its return becomes
      // the read value). All three drop loud; plausibility
      // (OG-2: body/subtree references a loader) decides report
      // vs. silent residual.
      if (ts.isMethodDeclaration(prop)) {
        const mk = keyText(prop.name);
        if (mk === undefined || mk === "get" || mk === "set") {
          droppedWrites.push({ reason: "defineProperty descriptor method", getter: prop.body ?? prop });
        }
        continue;
      }
      if (!ts.isPropertyAssignment(prop)) {
        // Shorthand `{ get }` binds the LOCAL `get` under the
        // descriptor key "get" — a real getter if that binding
        // holds a function (`const get = () => require`).
        if (ts.isShorthandPropertyAssignment(prop)) {
          droppedWrites.push({ reason: "defineProperty descriptor shorthand", value: prop.name });
        }
        continue;
      }
      const pk = keyText(prop.name);
      if (pk === "value") { v = prop.initializer; continue; } // `get:` accessors handled above
      // A computed descriptor key is unknown at scan time — at
      // runtime `{ [k]: require }` with k === "value" really
      // defines the loader (and k === "get" a getter).
      // Fail-closed drop (D-12.7-class ONLY if implausible).
      if (pk === undefined) {
        droppedWrites.push({ reason: "defineProperty computed descriptor key", value: unwrapExpr(prop.initializer) });
        continue;
      }
      // Terra cycle-5 F2b: `get:`/`set:` under a STATIC name —
      // the initializer IS the accessor function; its body may
      // return a loader.
      if (pk === "get" || pk === "set") {
        droppedWrites.push({ reason: "defineProperty descriptor accessor property", value: unwrapExpr(prop.initializer) });
      }
    }
    if (v !== undefined) pathWrites.push({ target, extraKeys: [key], value: unwrapExpr(v) });
  };

  const gatherDecls = (n: ts.Node): void => {
    if (ts.isVariableDeclaration(n)) declsAll.push(n);
    // O-2 shape 2 (owner decision 2026-12-08, option B): a container
    // reassigned after declaration (`let o = {}; o = {r: require}`) must
    // bind too. Over-approximate: every literal assigned to the name is
    // a candidate regardless of statement order (fail-closed over-flag).
    if (ts.isBinaryExpression(n) && isAssignOp(n.operatorToken.kind)) {
      if (ts.isIdentifier(n.left)) asgsAll.push(n);
      // Cycle-3 audit: PROPERTY writes too (`const holder={inner:{}};
      // holder.inner = {r: require}; const {r} = holder.inner`). The
      // write binds by PATH: the value is re-keyed into synthetic
      // nested literals under the root name, so `holder.inner = {r}`
      // and `holder["a"]["b"] = {r}` both resolve at read time.
      else pathWrites.push({ target: n.left, extraKeys: [], value: unwrapExpr(n.right) });
    }
    // Cycle-3 terra: Object.assign(target, {k: v}, …) stores every own
    // enumerable source property into the target (same path-write
    // class); Object.defineProperty(target, key, {value|get}) stores
    // ONE key; Object.setPrototypeOf(target, proto) routes ALL inherited
    // reads to proto (modeled as a write at the "__proto__" path).
    // get-descriptors whose value is an accessor function bind the
    // FUNCTION node as a candidate (over-flag); a loader living only
    // INSIDE a getter body stays the accepted D-13.2-adjacent class.
    const oc = objectCallOf(n);
    if (oc !== null && oc.args.length >= 2 && (oc.name === "assign" || oc.name === "defineProperty" || oc.name === "defineProperties" || oc.name === "setPrototypeOf" || (oc.name === "set" && oc.recv === "Reflect"))) {
      const target = oc.args[0];
      if (target !== undefined && ts.isExpression(target)
          && !(ts.isIdentifier(target) && (target.text === "Object" || target.text === "require"))) {
        if (oc.name === "assign") {
          for (let i = 1; i < oc.args.length; i++) {
            const srcArg = oc.args[i];
            if (srcArg === undefined) continue;
            for (const fv of valueFlats(srcArg)) {
              if (!ts.isObjectLiteralExpression(fv)) {
                // Fail-closed (Step A): a non-object-literal source (an
                // identifier container, a call result, an array) really
                // stores its own enumerable keys into the target — the
                // scanner cannot know WHICH keys. Terra cycle-4 F1/F6.
                droppedWrites.push({ reason: "Object.assign source not a literal", value: fv });
                continue;
              }
              for (const prop of fv.properties) {
                if (!ts.isPropertyAssignment(prop)) {
                  // Shorthand `{require}`/`{r}` stores the LOCAL binding
                  // under that name; a method/spread stores computed
                  // keys. Both unmodeled (Step A).
                  if (ts.isShorthandPropertyAssignment(prop)) {
                    droppedWrites.push({ reason: "Object.assign shorthand source", value: prop.name });
                  }
                  // Terra cycle-5 F1a/F1b: the source literal's SPREAD
                  // member (`{...{r:require}}`) and ACCESSOR member
                  // (`{get r(){return require}}`) really store loader-
                  // bearing content into the target — silent `continue`
                  // made them invisible. Report like every other drop:
                  // spread members carry their inner expression;
                  // accessor members carry their BODY (OG-2 rule).
                  if (ts.isSpreadAssignment(prop)) {
                    droppedWrites.push({ reason: "Object.assign spread member", value: unwrapExpr(prop.expression) });
                  } else if (ts.isGetAccessorDeclaration(prop) || ts.isSetAccessorDeclaration(prop)) {
                    droppedWrites.push({ reason: "Object.assign accessor member", getter: prop.body ?? prop });
                  }
                  continue;
                }
                const k = keyText(prop.name);
                if (k === undefined) {
                  droppedWrites.push({ reason: "Object.assign dynamic key", value: unwrapExpr(prop.initializer) });
                  continue;
                }
                pathWrites.push({ target, extraKeys: [k], value: unwrapExpr(prop.initializer) });
              }
            }
          }
        } else if (oc.name === "defineProperty") {
          const key = oc.args[1] !== undefined ? memberKeyOf(oc.args[1]) : undefined;
          handleDescriptor(target, key, oc.args[2] !== undefined ? unwrapExpr(oc.args[2]) : undefined);
        } else if (oc.name === "defineProperties") {
          // Terra cycle-6 M1 (plural): `Object.defineProperties(t, {k: desc, …})`
          // defines EVERY key of the map literal with the SAME per-key
          // semantics as defineProperty — the F2 descriptor rules were
          // written only for the singular form, so the plural silently
          // bypassed them (its accessor members parse as Methods too).
          const mapArg = oc.args[1] !== undefined ? unwrapExpr(oc.args[1]) : undefined;
          if (mapArg === undefined || !ts.isObjectLiteralExpression(mapArg)) {
            // A non-literal descriptor map: which keys get defined (and
            // with what) is unknowable at scan time — fail-closed drop.
            droppedWrites.push({ reason: "defineProperties map not a literal", value: mapArg ?? oc.args[1] });
          } else {
            for (const prop of mapArg.properties) {
              if (ts.isSpreadAssignment(prop)) {
                droppedWrites.push({ reason: "defineProperties spread member", value: unwrapExpr(prop.expression) });
                continue;
              }
              const k = keyText(prop.name);
              if (k === undefined) {
                droppedWrites.push({ reason: "defineProperties dynamic key", getter: prop });
                continue;
              }
              if (ts.isPropertyAssignment(prop)) {
                handleDescriptor(target, k, unwrapExpr(prop.initializer));
                continue;
              }
              if (ts.isShorthandPropertyAssignment(prop)) {
                // `{ descs }` binds the LOCAL under "descs" — an unknown
                // descriptor object (which keys, which values) is
                // unmodeled: fail-closed drop.
                droppedWrites.push({ reason: "defineProperties shorthand descriptor", value: prop.name });
                continue;
              }
              // The map's OWN accessor/method member (`get k(){…}`,
              // `k(){…}`) — OG-2: a loader inside its body is reported.
              if (ts.isGetAccessorDeclaration(prop) || ts.isSetAccessorDeclaration(prop) || ts.isMethodDeclaration(prop)) {
                droppedWrites.push({ reason: "defineProperties map accessor member", getter: prop.body ?? prop });
              }
            }
          }
        } else if (oc.name === "set" && oc.recv === "Reflect") {
          // Reflect.set(target, key, value): three-argument form — the
          // VALUE is args[2] (args[1] is the key). A two-arg call is
          // malformed JS (TypeError at runtime) but scanned fail-closed.
          const key = oc.args[1] !== undefined ? memberKeyOf(oc.args[1]) : undefined;
          if (key === undefined) {
            droppedWrites.push({ reason: "Reflect.set dynamic key", value: oc.args[2] ?? oc.args[1] });
          } else if (oc.args.length < 3) {
            droppedWrites.push({ reason: "Reflect.set missing value arg", value: oc.args[1] });
          } else {
            const vArg = oc.args[2] as ts.Expression;
            pathWrites.push({ target, extraKeys: [key], value: unwrapExpr(vArg) });
          }
        } else {
          const protoArg = oc.args[1];
          if (protoArg !== undefined) pathWrites.push({ target, extraKeys: ["__proto__"], value: unwrapExpr(protoArg) });
        }
      }
    }
    ts.forEachChild(n, gatherDecls);
  };
  // Re-key a value under a static path: {keys:["a","b"], value:v} ->
  // `{a:{b:v}}` (synthetic nodes; unique positions, so `bind`
  // deduplicates on node identity and the fixpoint stays finite).
  const rekeyAt = (keys: string[], value: ts.Expression): ts.Expression =>
    keys.length === 0 ? value
      : ts.factory.createObjectLiteralExpression(
          [ts.factory.createPropertyAssignment(keys[0] as string, rekeyAt(keys.slice(1), value))], false);
  gatherDecls(sf);
  // Resolve each gathered write to a static path NOW (declsAll is
  // complete, so a variable key `const k="inner"; h[k].inner = v`
  // resolves via memberKeyOf). Dynamic paths (non-static key or
  // non-identifier root like `f().inner = v`) are dropped — the
  // non-identifier-root class is the accepted D-13.2 function-return
  // boundary, the non-literal-composable-key class is D-12.7 (docs/22).
  type ResolvedWrite = { root: string; keys: string[]; value: ts.Expression };
  const resolved: ResolvedWrite[] = [];
  const synth: Map<string, ts.Expression[]> = new Map(); // dedup per (root+keys)
  for (const w of pathWrites) {
    const p = pathOf(w.target);
    let root = p?.root; let keys = p?.keys ?? [];
    if (root === undefined && ts.isIdentifier(unwrapExpr(w.target))) {
      root = (unwrapExpr(w.target) as ts.Identifier).text; // bare identifier + extraKeys (Object.* forms)
    }
    if (root === undefined) {
      // Step A (fail-closed, terra cycle-4 F6 / owner OG-1): the write
      // target unwrapped to no static root — a computed root
      // (`f().x = v`, `this.x = v`) or a `require`/`global` root. The
      // stored value DOES mutate something at runtime; record the drop
      // (plausibility decides report vs. silent-accepted residual).
      droppedWrites.push({ reason: "unresolvable write root", value: w.value });
      continue;
    }
    const allKeys = w.extraKeys.length > 0 ? [...keys, ...w.extraKeys] : keys;
    if (allKeys.length === 0) continue; // plain reassign of a name: asgsAll path
    for (const v of valueFlats(w.value)) {
      if (!bindableValue(v)) {
        // Step A: a call/new/template value really stores SOMETHING at
        // the (resolvable) path; the scanner cannot model it (D-13.2
        // function-return class — reported iff loader-plausible).
        droppedWrites.push({ reason: "write value not bindable", value: v });
        continue;
      }
      const ksig = root + "\u0000" + allKeys.join("\u0001");
      let lst = synth.get(ksig);
      if (lst === undefined) { lst = []; synth.set(ksig, lst); }
      const rekeyed = rekeyAt(allKeys, v); // ONE synthetic per (write,value) — finite
      lst.push(rekeyed);
      resolved.push({ root, keys: allKeys, value: rekeyed });
      // `h.__proto__ = {r: require}` routes EVERY key read on h to the
      // value (cycle-3 terra): the raw value is a candidate for h too.
      if (allKeys[allKeys.length - 1] === "__proto__") {
        lst.push(v);
        resolved.push({ root, keys: [], value: v });
      }
    }
  }
  // Bidirectional alias peers for a write root: `const g = h` means a
  // write through g mutates the object read through h (and vice versa).
  // Peer sets are recomputed in the fixpoint so alias chains converge.
  const aliasPeers = (name: string): string[] => {
    const out: string[] = [];
    for (const d of declsAll) {
      if (!ts.isIdentifier(d.name) || d.initializer === undefined) continue;
      if (d.name.text === name) {
        for (const fv of valueFlats(d.initializer)) if (ts.isIdentifier(fv)) out.push(fv.text);
      } else {
        for (const fv of valueFlats(d.initializer)) if (ts.isIdentifier(fv) && fv.text === name) out.push(d.name.text);
      }
    }
    return out;
  };
  // Bind path-write candidates at FILE scope (a write may sit in a
  // nested function; every lookup walks up to the source file).
  const bindWrite = (w: ResolvedWrite): boolean => {
    let did = false;
    // Prototype routing with an IDENTIFIER value (`setPrototypeOf(h, p)`)
    // routes every inherited read on h (and every alias of h) to p's own
    // properties: expand p's candidates (fixpoint-resolved) so
    // `const {r} = h` sees them.
    const expanded = w.keys.length === 0 && ts.isIdentifier(w.value)
      ? candidatesFor(w.value) : [w.value as ts.Expression];
    const targets = [w.root, ...aliasPeers(w.root)];
    for (const t of targets) {
      if (t === "require" || t === "global") continue;
      for (const e of expanded) did = bind(sf, t, e) || did;
    }
    return did;
  };
  let changed = true;
  while (changed) {
    changed = false;
    for (const w of resolved) if (bindWrite(w)) changed = true;
    for (const d of declsAll) {
      if (d.initializer === undefined || !ts.isIdentifier(d.name)) continue;
      const init = unwrapExpr(d.initializer);
      const scope = scopeOf(d);
      if (ts.isObjectLiteralExpression(init) || ts.isArrayLiteralExpression(init)) {
        if (bind(scope, d.name.text, init)) changed = true;
      } else if (ts.isIdentifier(init)) {
        for (const c of lookup(init, init.text)) {
          if (bind(scope, d.name.text, c)) changed = true;
        }
      } else if (ts.isPropertyAccessExpression(init) || ts.isElementAccessExpression(init)) {
        // Audit round: a MEMBER-CHAIN initial value propagates like a
        // literal (`const x = holder.inner; const {r} = x;`).
        for (const c of candidatesFor(init)) {
          if (bind(scope, d.name.text, c)) changed = true;
        }
      }
    }
    for (const a of asgsAll) {
      if (!ts.isIdentifier(a.left)) continue;
      const init = unwrapExpr(a.right);
      // Assignments bind at FILE scope: the write may happen inside a
      // nested function (`function set(){o={r:require}} set()`), and
      // every lookup walks up through the source file. Over-approximate
      // across scopes (fail-closed); declarations stay scope-precise.
      const scope = sf;
      if (ts.isObjectLiteralExpression(init) || ts.isArrayLiteralExpression(init)) {
        if (bind(scope, a.left.text, init)) changed = true;
      } else if (ts.isIdentifier(init)) {
        for (const c of lookup(init, init.text)) {
          if (bind(scope, a.left.text, c)) changed = true;
        }
      } else if (ts.isPropertyAccessExpression(init) || ts.isElementAccessExpression(init)) {
        for (const c of candidatesFor(init)) {
          if (bind(scope, a.left.text, c)) changed = true;
        }
      }
    }
  }
  // Audit (block-scope cycle): run alias collection to a fixpoint. A
  // single source-order pass missed forward references: a function
  // declared BEFORE `const q = require; const o = {r: q};` destructures
  // `q` from `o` before `q` is known to be an alias. `names` grows
  // monotonically and visit only adds, so iterating until stable
  // terminates (bounded by the file's identifier set) and is idempotent.
  let aliasBefore = -1;
  while (names.size !== aliasBefore) {
    aliasBefore = names.size;
    visit(sf);
  }
  // Step A plausibility verdict (plan §2b, owner OG-1/OG-2): a recorded
  // drop is REPORTED iff its stored value could hold a loader —
  //  - contains a require reference anywhere in its subtree (literal
  //    `require(...)` inside an unbindable value like an arrow/call), or
  //  - resolves (through the FINAL candidate lists and alias set — this
  //    runs after both fixpoints) to a require expression, or
  //  - (OG-2) its getter body references a loader.
  // A write whose value provably carries no loader (`h.k = 1`, a plain
  // `=>` source in a require-free module) stays silent — bounded
  // over-flagging per plan §5; anything else is reported, never
  // silently dropped.
  const refsRequireAny = (n: import("typescript").Node): boolean => {
    if (ts.isExpression(n) && isRequireExpr(n as ts.Expression)) return true;
    if (ts.isIdentifier(n) && names.has(n.text)) return true;
    let hit = false;
    n.forEachChild((c) => { if (!hit) { hit = refsRequireAny(c); } });
    return hit;
  };
  const plausible = (rec: DroppedWrite): boolean => {
    if (rec.getter !== undefined) return refsRequireAny(rec.getter);
    if (rec.value === undefined) return false;
    if (refsRequireAny(rec.value) || containsRequireDeep(rec.value)) return true;
    // Terra cycle-5 F2e: a bare-identifier value bound FILE-WIDE to a
    // function-like whose body references a loader (`const get =
    // () => require; Object.defineProperty(o,"x",{get})` — the
    // shorthand `{get}` descriptor getter IS that function). The
    // candidate machinery never binds function values, so plausibility
    // consults the declarations directly: ANY in-file declaration of
    // that name whose initializer's subtree references a loader.
    // Over-approximate (fail-closed); a plain `const get = 1` stays
    // silent.
    const vi = unwrapExpr(rec.value);
    if (ts.isIdentifier(vi)) {
      for (const d of declsAll) {
        if (ts.isIdentifier(d.name) && d.name.text === vi.text && d.initializer !== undefined
            && refsRequireAny(d.initializer)) return true;
      }
    }
    return false;
  };
  // Terra cycle-5 F1 (the containsRequireDeep blind spot terra cited:
  // accessor BODIES are invisible to the candidate machinery): a plain
  // object-literal getter — `h.k = { get r(){ return require } }` or
  // `const src = { get r(){ return require } }; Object.assign(h, src)`
  // — really returns the loader at read time, and the destructured
  // alias resolves to NOTHING (silent). Sweep every accessor
  // declaration in an object literal whose body references a loader;
  // bodies already recorded by the Object.assign/defineProperty rules
  // are not re-recorded (no double-count).
  const recordedBodies = new Set<ts.Node>(droppedWrites.map((d) => d.getter).filter((b): b is ts.Node => b !== undefined));
  const sweepAccessors = (n: ts.Node): void => {
    if ((ts.isGetAccessorDeclaration(n) || ts.isSetAccessorDeclaration(n))
        && ts.isObjectLiteralExpression(n.parent) && n.body !== undefined
        && !recordedBodies.has(n.body) && refsRequireAny(n.body)) {
      droppedWrites.push({ reason: "object-literal accessor body", getter: n.body });
      recordedBodies.add(n.body);
    }
    ts.forEachChild(n, sweepAccessors);
  };
  sweepAccessors(sf);
  return { names, dropped: droppedWrites, plausible, createRequireNames, staticRequireFields, containerCreateRequireMembers };
}

/** If this call expression's callee chain unwraps to a require edge
 *  (`r`, `require.call`, `require.apply`, `require.bind`,
 *  `<x>.require(...)`, `module.require(...)`), return its ModuleRef:
 *  string literal spec when the loader-argument position holds one,
 *  else a fail-closed `nonliteral` ref. Chain members outside
 *  {require, call, apply, bind} break the match (a real `.call` on a
 *  real require, nothing else). round-12 terra C1 (live-probed: direct
 *  calls, `.call` and `.apply` LOAD the module when executed; `bind`
 *  constructs a bound function whose later invocation loads — the
 *  scanner classifies the bind's spec anyway, the conservative
 *  over-flag for a review tripwire). Residuals NOT tracked (owner-
 *  accepted limits, docs/22 D-12.6/D-12.7): aliases from function params
 *  / other files, computed global lookups (`global["req"+"uire"]`).
 *  Indirect eval (`(0,eval)`, `eval.call`) is NOT residual here — the
 *  D-12.8 reference detector flags it; only the D-12.6 cross-file and
 *  D-12.7 computed-name classes remain. */
function requireSpecOfCall(call: ts.CallExpression, aliases: Set<string>, createRequireNames: ReadonlySet<string> = new Set(), staticRequireFields: ReadonlySet<string> = new Set(), containerCreateRequireMembers: ReadonlySet<string> = new Set()): ModuleRef | undefined {
  // NB-1 (convergence confirmation): wrapper callees —
  // `(true ? require : null)(spec)`, `(require || null)(spec)` —
  // any wrapper candidate arm that classifies as a require edge
  // classifies the call (fail-closed over-flag: the unchosen arm
  // may be the live one). Recursion on synthetic callees (same
  // arguments); the un-wrapped path below handles the rest.
  {
    const cands = wrapperCandidates(call.expression);
    if (cands.length > 1) {
      for (const c of cands) {
        const probe = { ...call, expression: c } as unknown as ts.CallExpression;
        const hit = requireSpecOfCall(probe, aliases, createRequireNames, staticRequireFields, containerCreateRequireMembers);
        if (hit !== undefined) return hit;
      }
      return undefined;
    }
  }
  let fn: ts.Expression = call.expression;
  const chain: string[] = [];
  // A string-literal computed access (require["call"]) is the SAME
  // property access as require.call — normalize it, or the dot-chain
  // match is just syntax evasion (round-12 terra C2: live-probed
  // require["call"](null, spec) really loads; only GLOBAL-name
  // computation like global["req"+"uire"] is an owner-ACCEPTED limit
  // (docs/22 D-12.7, decided 2026-12-08: manual finding in review).
  const accessName = (e: ts.Expression): { name: string; inner: ts.Expression } | undefined => {
    for (;;) {
      if (ts.isParenthesizedExpression(e)) { e = e.expression; continue; } // (require.call)(s) — parens are grouping, not a new expression (round-12 terra C3)
      if (ts.isPropertyAccessExpression(e)) return { name: e.name.text, inner: e.expression };
      if (ts.isElementAccessExpression(e) && e.argumentExpression !== undefined
          && ts.isStringLiteralLike(e.argumentExpression)) {
        return { name: e.argumentExpression.text, inner: e.expression };
      }
      return undefined;
    }
  };
  for (;;) {
    const a = accessName(fn);
    if (a === undefined) break;
    chain.push(a.name); // outermost first: require.call => ["call"]; module.require => ["require"]
    fn = a.inner;
  }
  // NB-5 (convergence confirmation 1): index-access call roots —
  // `[require][0](spec)`, `[r][0](spec)` — the invoked value is the
  // array literal's element at the literal index (syntactic).
  {
    let root = fn;
    while (ts.isParenthesizedExpression(root)) root = root.expression;
    if (ts.isElementAccessExpression(root) && ts.isArrayLiteralExpression(unparenSafe(root.expression))) {
      const arr = unparenSafe(root.expression) as ts.ArrayLiteralExpression;
      const idx = root.argumentExpression;
      if (idx !== undefined && ts.isNumericLiteral(idx)) {
        const el = arr.elements[Number(idx.text)];
        if (el !== undefined) {
          fn = unparenSafe(el);
          // re-walk access chain from the element (e.g. [require.call][0](...))
          for (;;) {
            const a2 = accessName(fn);
            if (a2 === undefined) break;
            chain.push(a2.name);
            fn = a2.inner;
          }
          while (ts.isParenthesizedExpression(fn)) fn = fn.expression;
        }
      }
    }
  }
  // The call ROOT may be parenthesized, any depth: (require)(s), ((require))(s).
  // Round-12 audit finding 1: a single unwrap missed the nested form.
  while (ts.isParenthesizedExpression(fn)) fn = fn.expression;
  // KB-5: the root may also be comma/assign-wrapped —
  // `(0, createRequire(url))(spec)`, `(r = createRequire(url))(spec)`
  // — the VALUE is still the inner call's result. Unwrap to the
  // value-producing expression before classifying (syntactic only).
  for (;;) {
    if (ts.isBinaryExpression(fn) && (fn.operatorToken.kind === ts.SyntaxKind.CommaToken
      || fn.operatorToken.kind === ts.SyntaxKind.EqualsToken)) {
      fn = fn.right;
      while (ts.isParenthesizedExpression(fn)) fn = fn.expression;
      continue;
    }
    break;
  }
  // Convergence audit KB-1 (2026-12-09): immediately-invoked
  // createRequire results — `createRequire(url)(spec)`,
  // `M.createRequire(url)(spec)`, renamed/computed forms — are
  // same-file direct loader edges (no dataflow): the callee root IS
  // a createRequire call. Classify by the same argument positions
  // as the plain form (the chain here can only be call/apply/bind
  // members on the result — `createRequire(url).call(null, spec)`).
  // The alias-derived form (`const r = createRequire(url)`) is
  // CB-2's; the function-return/param forms stay D-13.2/D-12.6.
  if (ts.isCallExpression(fn) && chain.every((c) => c === "call" || c === "apply" || c === "bind")) {
    let inner: ts.Expression = fn.expression;
    while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
    // KB-5 (convergence confirmation): comma/assign-wrapped callees
    // — `(0, createRequire(url))(spec)`, `(r = createRequire(url))
    // (spec)` — the VALUE is still the createRequire call result;
    // unwrap comma (right operand) and assignment (right side)
    // syntactically, same-file, no dataflow.
    for (;;) {
      if (ts.isBinaryExpression(inner) && (inner.operatorToken.kind === ts.SyntaxKind.CommaToken
        || inner.operatorToken.kind === ts.SyntaxKind.EqualsToken)) {
        inner = inner.right;
        while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
        continue;
      }
      break;
    }
    const innerName =
      accessName(inner)?.name ?? (ts.isIdentifier(inner) ? inner.text : undefined);
    // NB-4: `o.cr(url)(spec)` — inner is the member access o.cr
    // whose root+member pair was recorded in-file.
    const containerHit = ts.isPropertyAccessExpression(inner) && ts.isIdentifier(inner.expression)
      && containerCreateRequireMembers.has(`${inner.expression.text}.${inner.name.text}`);
    if (innerName === "createRequire" || createRequireNames.has(innerName ?? "") || containerHit) {
      const usesApply2 = chain.includes("apply");
      const usesBind2 = chain.includes("bind");
      const usesCall2 = chain.includes("call");
      if (usesApply2) {
        const arg = call.arguments[1];
        if (arg !== undefined && ts.isArrayLiteralExpression(arg)) {
          const first = arg.elements[0];
          if (first !== undefined && ts.isStringLiteralLike(first)) return { spec: first.text, nonliteral: false };
          return { nonliteral: true };
        }
        return { nonliteral: true };
      }
      if (usesBind2 || usesCall2) {
        const target = call.arguments[1];
        if (target === undefined) return { nonliteral: true };
        if (ts.isStringLiteralLike(target)) return { spec: target.text, nonliteral: false };
        return { nonliteral: true };
      }
      const arg = call.arguments[0];
      if (arg === undefined) return undefined;
      if (ts.isStringLiteralLike(arg)) return { spec: arg.text, nonliteral: false };
      return { nonliteral: true };
    }
    return undefined;
  }
  // Root must be a require name/alias, or the chain must already
  // contain a `.require` member (module.require, <y>.require —
  // fail-closed over-flag: in this repo `.require` members are
  // CJS-require; for a review tripwire a false offender beats a miss).
  const rootIsRequire =
    (ts.isIdentifier(fn) && aliases.has(fn.text)) || chain.includes("require")
    // NB-5: `C.r(spec)` where C's static field r bound a require
    // value in-file — chain root is the class identifier, outermost
    // member is the field name (scoped pair, no bare-name leak).
    || (ts.isIdentifier(fn) && chain.length > 0 && staticRequireFields.has(`${fn.text}.${chain[chain.length - 1]}`));
  if (!rootIsRequire) return undefined;
  // Every chain member must be require- or function-application
  // vocabulary — except the outermost member when it is a tracked
  // static require field (NB-5 pair above), and except when the
  // chain CONTAINS `.require` (NB-2: deep-root chains like
  // `process.mainModule.require(spec)` — the .require member is
  // CJS-require in this repo; the gate comment's own precedent).
  if (!chain.includes("require")
    && !chain.every((c, i) => c === "require" || c === "call" || c === "apply" || c === "bind"
    || (i === chain.length - 1 && ts.isIdentifier(fn) && staticRequireFields.has(`${fn.text}.${c}`)))) return undefined;
  const usesApply = chain.includes("apply");
  const usesBind = chain.includes("bind");
  const usesCall = chain.includes("call");
  if (usesApply) {
    // require.apply(thisArg, [spec, ...]) — spec in the args ARRAY
    const arg = call.arguments[1];
    if (arg !== undefined && ts.isArrayLiteralExpression(arg)) {
      const first = arg.elements[0];
      if (first !== undefined && ts.isStringLiteralLike(first)) return { spec: first.text, nonliteral: false };
      return { nonliteral: true };
    }
    return { nonliteral: true };
  }
  if (usesBind || usesCall) {
    // require.call(thisArg, spec) / require.bind(thisArg, spec, ...) — spec is the SECOND positional arg
    const target = call.arguments[1];
    if (target === undefined) return { nonliteral: true }; // no spec position: fail closed
    if (ts.isStringLiteralLike(target)) return { spec: target.text, nonliteral: false };
    return { nonliteral: true };
  }
  // plain require(spec) / alias(spec) / <y>.require(spec)
  const arg = call.arguments[0];
  if (arg === undefined) return undefined;
  if (ts.isStringLiteralLike(arg)) return { spec: arg.text, nonliteral: false };
  return { nonliteral: true };
}

export function moduleRefsFromSource(text: string, fileName: string): ModuleRef[] {
  const refs: ModuleRef[] = [];
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  const reqRes = collectRequireAliases(sf);
  const requireAliases = reqRes.names;
  // ---- round-12 D-12.8 machinery (flag eval-family references, don't
  // resolve). Detection is by REFERENCE, not call shape.
  const EVAL_NAMES = new Set(["eval", "Function"]);
  // node:vm execution-API member names (convergence audit CB-3):
  // runInThisContext / runInContext / runInNewContext / compileFunction
  // execute caller code; `Script` constructs a runnable script.
  // Member-name detection is fail-closed (see the visit site).
  const VM_EXEC_MEMBERS = new Set(["runInThisContext", "runInContext", "runInNewContext", "compileFunction", "Script"]);
  // child_process spawn-family member names (KB-6): execFile/spawn
  // of process.execPath loads code; other commands are data.
  const SPAWN_MEMBERS = new Set(["execFile", "execFileSync", "spawn", "spawnSync", "fork"]);
  // Convergence audit KB-3/KB-4 (2026-12-09): renamed imports of the
  // vm exec functions / Worker constructor (`import {runInThisContext
  // as ric} from "node:vm"`, `{Worker as W}`), `.call/.apply` chains on
  // exec members, and node:module's compile API (`Module#_compile`,
  // `module._compile` via createRequire("node:module")) are loader
  // edges — member-name/binding-name matches flag them (the
  // <x>.require fail-closed precedent).
  const VM_MODULE_MEMBERS = new Set(["runInThisContext", "runInContext", "runInNewContext", "compileFunction", "Script", "Module", "SourceTextModule", "SyntheticModule", "_compile", "_nodeModulePaths"]);
  const vmExecLocalNames = new Set<string>([...VM_EXEC_MEMBERS, "Worker"]);
  // NB-6: renamed spawn-family import bindings (`{spawnSync as ss}`)
  // — same binding pre-pass shape as the vm names.
  const spawnLocalNames = new Set<string>([...SPAWN_MEMBERS]);
  const collectSpawnBindings = (nd: ts.Node): void => {
    if (ts.isImportDeclaration(nd) && ts.isStringLiteralLike(nd.moduleSpecifier)
        && nd.moduleSpecifier.text === "node:child_process"
        && nd.importClause?.namedBindings !== undefined && ts.isNamedImports(nd.importClause.namedBindings)) {
      for (const el of nd.importClause.namedBindings.elements) {
        const imported = el.propertyName !== undefined ? el.propertyName.text : el.name.text;
        if (SPAWN_MEMBERS.has(imported)) spawnLocalNames.add(el.name.text);
      }
    }
    // NB-3 (convergence confirmation): CJS require-destructure
    // renames — `const {spawnSync: ss} = require("node:child_process")`
    // — key-named spawn members alias their locals (the
    // require-destructure precedent: key match, syntactic).
    if (ts.isVariableDeclaration(nd) && nd.initializer !== undefined
      && (ts.isArrayBindingPattern(nd.name) || ts.isObjectBindingPattern(nd.name))) {
      const init = unparenSafe(nd.initializer);
      const isCpRequire = ts.isCallExpression(init)
        && ts.isIdentifier(init.expression) && init.expression.text === "require"
        && init.arguments[0] !== undefined && ts.isStringLiteralLike(unparenSafe(init.arguments[0]))
        && (unparenSafe(init.arguments[0]) as ts.StringLiteralLike).text === "node:child_process";
      if (isCpRequire) {
        const collectRenamed = (pattern: ts.BindingPattern): void => {
          pattern.elements.forEach((el) => {
            if (!ts.isBindingElement(el)) return;
            if (ts.isArrayBindingPattern(el.name) || ts.isObjectBindingPattern(el.name)) { collectRenamed(el.name); return; }
            if (!ts.isIdentifier(el.name)) return;
            const key = el.propertyName !== undefined
              ? (ts.isIdentifier(el.propertyName) ? el.propertyName.text : ts.isStringLiteralLike(el.propertyName) ? el.propertyName.text : undefined)
              : el.name.text;
            if (key !== undefined && SPAWN_MEMBERS.has(key)) spawnLocalNames.add(el.name.text);
          });
        };
        collectRenamed(nd.name);
      }
    }
    ts.forEachChild(nd, collectSpawnBindings);
  };
  collectSpawnBindings(sf);
  const collectVmImportBindings = (nd: ts.Node): void => {
    if (ts.isImportDeclaration(nd) && ts.isStringLiteralLike(nd.moduleSpecifier)
        && (nd.moduleSpecifier.text === "node:vm" || nd.moduleSpecifier.text === "node:worker_threads")
        && nd.importClause?.namedBindings !== undefined && ts.isNamedImports(nd.importClause.namedBindings)) {
      for (const el of nd.importClause.namedBindings.elements) {
        const imported = el.propertyName !== undefined ? el.propertyName.text : el.name.text;
        if (VM_MODULE_MEMBERS.has(imported) || imported === "Worker") vmExecLocalNames.add(el.name.text);
      }
    }
    ts.forEachChild(nd, collectVmImportBindings);
  };
  collectVmImportBindings(sf);
  // Flattened loader-mention rule (terra cycle-4 extension of D-12.8):
  // the FULL loader vocabulary, including `require` (whose CALL forms
  // the import rules already resolve, but whose non-call mentions —
  // type positions, exact-token strings — no other rule makes loud).
  const MENTION_VOCAB = new Set(["require", "eval", "Function"]);
  const GLOBAL_OBJECTS = new Set(["global", "globalThis", "window", "self"]);
  const unparen = (e: ts.Expression): ts.Expression => {
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    return e;
  };
  const flagEval = (): void => { refs.push({ nonliteral: true, evalLoader: true }); };
  // ---- flattened loader-mention rule (terra cycle-4) ----
  // Positions already LOUD via another rule (import resolution or the
  // D-12.8 eval reference rule) — a mention here is not pushed again;
  // the eval branch converts to a MENTION only when the loud rules
  // stayed silent (see the disjointness pin in the mention test).
  const mentionPosLoud = (n: ts.Node): boolean => {
    const p: ts.Node | undefined = n.parent;
    if (p === undefined) return false;
    // dynamic import()/require() call callee
    if (ts.isIdentifier(n) && ts.isCallExpression(p) && p.expression === n
        && (n.text === "require" || n.text === "import")) return true;
    // exact-token string that the import rules already consume: an
    // import/export module specifier, an import-equals argument, or an
    // ImportTypeNode argument (incl. its LiteralType wrapper). A string
    // inside a TemplateExpression's spans is NOT one of these.
    if (ts.isStringLiteralLike(n)) {
      const t = n.text;
      if ((ts.isImportDeclaration(p) || ts.isExportDeclaration(p)) && p.moduleSpecifier === n) return true;
      if (ts.isExternalModuleReference(p)) return true;
      // (parser-version belt: some TS builds store the import()
      // specifier directly on the ImportTypeNode, others wrap it in a
      // LiteralTypeNode — the cast keeps both spellings checked.)
      if (ts.isImportTypeNode(p) && (p.argument as ts.Node) === n) return true;
      if (ts.isLiteralTypeNode(p) && p.literal === n
          && ts.isImportTypeNode(p.parent) && p.parent.argument === p) return true;
      // D-12.8 global member form: `globalThis["eval"]` / `window
      // ["Function"]` is LOUD via the eval-reference rule (it fires on
      // the member access itself, global-base + eval token).
      if (ts.isElementAccessExpression(p) && p.argumentExpression === n
          && (t === "eval" || t === "Function")) {
        const base = unparen(p.expression);
        if (ts.isIdentifier(base) && GLOBAL_OBJECTS.has(base.text)) return true;
      }
      // require-chain unwrap: `module["require"](spec)` (and any `<x>
      // ["require"](…)`) is consumed as a require edge by
      // requireSpecOfCall on the DIRECT call form — loud already.
      if (ts.isElementAccessExpression(p) && p.argumentExpression === n
          && t === "require" && ts.isCallExpression(p.parent)
          && p.parent.expression === p) return true;
      // Terra cycle-5 F5 (disjointness gaps, live-classified):
      //  (i) an ARGUMENT of a call the resolution rules consume —
      //      `import("eval")`, `require("require")`, `r("require")`,
      //      `require.call(null,"require")` — is part of the loud edge
      //      (double-flagging the string adds noise, never signal). A
      //      non-require call (requireSpecOfCall returns undefined)
      //      keeps its mention: `someFn("require")` is not an edge.
      //  (ii) a `"require"` MEMBER KEY anywhere inside an unwrapped
      //      require CHAIN — `module["require"].call.call.call(null,
      //      "x")` — not only in the direct-call form the old check
      //      recognized. Over-suppression here (a token that is
      //      really the thisArg, `require.call("require", x)`) stays
      //      loud via the classified call's own ref.
      if (ts.isCallExpression(p)
          && (p.expression.kind === ts.SyntaxKind.ImportKeyword
              || requireSpecOfCall(p, requireAliases, reqRes.createRequireNames, reqRes.staticRequireFields, reqRes.containerCreateRequireMembers) !== undefined)) {
        return true;
      }
      // `require.apply(null, ["require"])` — the spec lives in the
      // args ARRAY of a classified apply-call; the string's parent is
      // the literal, but it is still part of the loud edge.
      if (ts.isArrayLiteralExpression(p) && ts.isCallExpression(p.parent)
          && requireSpecOfCall(p.parent, requireAliases, reqRes.createRequireNames, reqRes.staticRequireFields, reqRes.containerCreateRequireMembers) !== undefined) {
        return true;
      }
      if (t === "require") {
        let cur: ts.Node = p;
        for (;;) {
          const par: ts.Node | undefined = cur.parent;
          if (par === undefined) break;
          if (ts.isCallExpression(par) && par.expression === cur
              && requireSpecOfCall(par, requireAliases, reqRes.createRequireNames, reqRes.staticRequireFields, reqRes.containerCreateRequireMembers) !== undefined) return true;
          if ((ts.isPropertyAccessExpression(par) || ts.isElementAccessExpression(par))
              && (par as ts.AccessExpression).expression === cur) { cur = par; continue; }
          break;
        }
      }
    }
    return false;
  };
  const flagMention = (tok: string, ctx: "type" | "string", pos: ts.Node): void => {
    const lc = sf.getLineAndCharacterOfPosition(pos.getStart(sf));
    refs.push({ nonliteral: true, loaderMention: true, mentionToken: tok,
                mentionCtx: ctx, mentionLine: lc.line + 1 });
  };
  // the literal member name of `o.name` / `o["name"]`, else undefined
  const memberNameOf = (e: ts.PropertyAccessExpression | ts.ElementAccessExpression): string | undefined => {
    if (ts.isPropertyAccessExpression(e)) return e.name.text;
    const a = e.argumentExpression;
    return a !== undefined && ts.isStringLiteralLike(a) ? a.text : undefined;
  };
  // Is e invoked as callee, through ANY depth of grouping?
  const isCallTarget = (e: ts.Expression): boolean => {
    let par: ts.Node | undefined = e.parent;
    while (par !== undefined && ts.isParenthesizedExpression(par)) par = par.parent;
    return par !== undefined && (ts.isCallExpression(par) || ts.isNewExpression(par)) && unparen(par.expression) === e;
  };
  // Names this file binds to an eval-family value (`const e = eval`,
  // `const C = x.constructor`). COLLECTED IN A PRE-PASS TO FIXPOINT:
  // detection is use-order independent (`e("x"); const e = eval;` flags)
  // and transitive (`const e = eval; const d = e; d("x")` flags d).
  // An eval value entering via a FUNCTION PARAM or ANOTHER FILE stays
  // untracked — the accepted D-12.6 posture, not a new residual.
  const evalAliases = new Set<string>();
  const bindsEvalValue = (init: ts.Expression): boolean => {
    // MB-4 (convergence confirmation): wrapper-hidden bindings —
    // ternary/logical/comma/assign arms carry the value
    // syntactically; any arm binding an eval-family value aliases.
    const wrapped = wrapperCandidates(init);
    if (wrapped.length > 1) return wrapped.some((c) => bindsEvalValue(c));
    const e = unparen(init);
    // KB-2: the bare Worker constructor value (`const W = Worker`)
    // binds like `.constructor` — invoking the alias constructs a
    // loader thread. (A bare `Worker` REFERENCE that is only called
    // directly is flagged at the call site; binding it aliases.)
    if (ts.isIdentifier(e)) return EVAL_NAMES.has(e.text) || evalAliases.has(e.text) || e.text === "Worker";
    if (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) {
      const key = memberNameOf(e);
      if (key === undefined) return false;
      if ((EVAL_NAMES.has(key) || evalAliases.has(key)) && ts.isIdentifier(unparen(e.expression))
          && GLOBAL_OBJECTS.has((unparen(e.expression) as ts.Identifier).text)) return true;
      // Convergence audit KB-2 (2026-12-09): aliased vm exec values
      // (`const f = vm.runInThisContext; f(...)`) and the Worker
      // constructor (`const W = Worker; new W(...)`) are eval-family
      // values by the same member-name precedent as `.constructor` —
      // binding one aliases the loader. `Worker` as a bare identifier
      // value binds too (handled in the identifier arm via
      // evalAliases membership once seeded below).
      if (VM_EXEC_MEMBERS.has(key) || key === "Worker" || key === "_load" || key === "SourceTextModule" || key === "SyntheticModule") return true;
      // ANY `.constructor` is Function-capable once invoked — audit
      // finding 1: grouped `((() => {}).constructor)(...)` and aliased
      // `const C = f.constructor; C(...)` must not escape.
      return key === "constructor";
    }
    return false;
  };
  for (let changed = true; changed; ) {
    changed = false;
    const pre = (nd: ts.Node): void => {
      if (ts.isVariableDeclaration(nd) && ts.isIdentifier(nd.name) && nd.initializer !== undefined
          && !evalAliases.has(nd.name.text) && bindsEvalValue(nd.initializer)) {
        evalAliases.add(nd.name.text); changed = true;
      }
      // MB-4: destructure-renamed exec bindings (`const {runInThisContext:
      // ric} = vm`, CJS `const {Worker: W} = require(...)`, dynamic-
      // import destructure) — key-named exec members alias their
      // locals; assignment-after-decl (`let f; f = vm.runInThisContext`)
      // binds like a declaration (MB-1 analogue on the eval side).
      if (ts.isVariableDeclaration(nd) && nd.initializer !== undefined
          && (ts.isArrayBindingPattern(nd.name) || ts.isObjectBindingPattern(nd.name))) {
        const collectRenamed = (pattern: ts.BindingPattern): void => {
          pattern.elements.forEach((el) => {
            if (!ts.isBindingElement(el)) return;
            if (ts.isArrayBindingPattern(el.name) || ts.isObjectBindingPattern(el.name)) { collectRenamed(el.name); return; }
            if (!ts.isIdentifier(el.name) || evalAliases.has(el.name.text)) return;
            const key = el.propertyName !== undefined
              ? (ts.isIdentifier(el.propertyName) ? el.propertyName.text : ts.isStringLiteralLike(el.propertyName) ? el.propertyName.text : undefined)
              : el.name.text;
            if (key !== undefined && (VM_EXEC_MEMBERS.has(key) || key === "Worker" || key === "_load" || key === "SourceTextModule" || key === "_compile")) {
              evalAliases.add(el.name.text); changed = true;
            }
            // OB-2 (convergence confirmation): array-element DEFAULT
            // (`const [f = vm.runInThisContext] = []`) — the default
            // initializer IS the binding value when the slot is empty;
            // syntactic, same-file. Object defaults ride the key arm.
            if (el.initializer !== undefined && bindsEvalValue(el.initializer)) {
              evalAliases.add(el.name.text); changed = true;
            }
          });
        };
        collectRenamed(nd.name);
      }
      // OB-2: assignment-pattern destructure (`({runInThisContext: f}
      // = vm)`) — the LHS parses as an object literal of shorthand/
      // assignment properties; key-named locals alias (syntactic).
      if (ts.isBinaryExpression(nd) && nd.operatorToken.kind === ts.SyntaxKind.EqualsToken
          && ts.isObjectLiteralExpression(nd.left)) {
        for (const prop of nd.left.properties) {
          // Shorthand `{runInThisContext}`: key == local. Assignment
          // `{runInThisContext: f}`: key is prop.name, local is the
          // initializer identifier.
          const key = ts.isShorthandPropertyAssignment(prop) ? prop.name.text
            : ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) ? prop.name.text : undefined;
          const local = ts.isShorthandPropertyAssignment(prop) ? prop.name.text
            : ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.initializer) ? prop.initializer.text : undefined;
          if (local !== undefined && key !== undefined && !evalAliases.has(local)
            && (VM_EXEC_MEMBERS.has(key) || key === "Worker" || key === "_load" || key === "SourceTextModule" || key === "_compile")) {
            evalAliases.add(local); changed = true;
          }
        }
      }
      if (ts.isBinaryExpression(nd) && nd.operatorToken.kind === ts.SyntaxKind.EqualsToken
          && ts.isIdentifier(nd.left) && !evalAliases.has(nd.left.text) && bindsEvalValue(nd.right)) {
        evalAliases.add(nd.left.text); changed = true;
      }
      ts.forEachChild(nd, pre);
    };
    pre(sf);
  }
  const visit = (n: ts.Node): void => {
    // eval-family REFERENCE detection (D-12.8): any identifier use of
    // `eval`/`Function`/a collected alias outside type/binding/member-
    // name positions, global-object property forms, and call-target
    // `.constructor` references.
    if (ts.isIdentifier(n) && (EVAL_NAMES.has(n.text) || evalAliases.has(n.text))) {
      const p = n.parent;
      const isBindingOrMember =
        (ts.isPropertyAccessExpression(p) && p.name === n) ||
        ((ts.isPropertyAssignment(p) || ts.isMethodDeclaration(p) || ts.isPropertyDeclaration(p) ||
          ts.isFunctionDeclaration(p) || ts.isClassDeclaration(p)) && p.name === n);
      // Terra cycle-5 F4: `type X = A.Function` parses the identifier
      // as the RIGHT of a QualifiedName whose own parent is a type
      // node — the old immediate-parent check called that a VALUE use
      // and fired evalLoader on an erased type mention. A qualified
      // name under a type node IS a type position (the mention rule
      // below makes it loud as a type mention).
      const inTypeName = ts.isQualifiedName(p) && ts.isTypeNode(p.parent);
      if (!ts.isTypeNode(p) && !inTypeName && !isBindingOrMember) flagEval();
    }
    // ---- flattened loader-mention rule (terra cycle-4): type-position
    // identifiers of the FULL loader vocabulary. D-12.8 deliberately
    // ignores type positions (`cls: Function` erases — no runtime
    // loader); the mention rule makes the MENTION loud anyway: a type
    // naming a loader is where a runtime use grows beside it, and
    // `Function`-typed values are callable (an island-review surface),
    // so every such mention is reported unless blessed.
    // Terra cycle-5 F4a: `type X = A.require` puts the identifier on
    // the RIGHT of a QualifiedName whose parent is the type node —
    // immediate-parent-only checking let it vanish silently. A
    // qualified name under a type node is a type mention too.
    if (ts.isIdentifier(n) && MENTION_VOCAB.has(n.text)
        && (ts.isTypeNode(n.parent) || (ts.isQualifiedName(n.parent) && ts.isTypeNode(n.parent.parent)))) {
      flagMention(n.text, "type", n);
    }
    // ---- flattened loader-mention rule: exact-token STRING mentions.
    // A string whose text is EXACTLY a loader token (`h["require"]`,
    // `globalThis["Function"]`, `{"eval": 1}`) — bracket-form access
    // keys and config keys that no other rule makes loud. Prose
    // strings merely CONTAINING the token never match (exact-token
    // only), so the reference-based import tests stay untouched.
    // Positions the loud import rules already consume are skipped —
    // the rule is DISJOINT from them, never double-counting.
    if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n))
        && MENTION_VOCAB.has(n.text) && !mentionPosLoud(n)) {
      flagMention(n.text, "string", n);
    }
    if (ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n)) {
      const key = memberNameOf(n);
      if (key !== undefined && (EVAL_NAMES.has(key) || evalAliases.has(key)) && ts.isIdentifier(unparen(n.expression))
          && GLOBAL_OBJECTS.has((unparen(n.expression) as ts.Identifier).text)) flagEval();
      // `.constructor` reached by member access AND callable is the
      // Function constructor (audit 2026-12-08 finding 1: grouped
      // `((() => {}).constructor)(…)` and aliased `const C = x
      // .constructor; C(…)` — parens transparent, alias via pre-pass).
      // `.constructor.name` reads (legit in this repo: err.constructor
      // .name) are not call targets and stay quiet.
      if (key === "constructor" && isCallTarget(n)) flagEval();
    }
    // Convergence audit CB-3/CB-4 (2026-12-09): node:vm execution and
    // worker_threads Worker construction are LOADER edges the eval
    // rule cannot see — `vm.runInThisContext(code)`, `new vm.Script(
    // code).runInThisContext()`, `new Worker(url)` / `new Worker(code,
    // {eval:true})` execute/load code with zero refs flagged (live-
    // probed island loads). Flag constructor/call shapes whose callee
    // member name is in the exec vocabulary — member-name match is
    // fail-closed over-flagging in the `<x>.require` precedent (in
    // this repo `runInThisContext`/`compileFunction`/`Worker` member
    // names are the loader APIs; a same-named local method is a
    // reviewable false offender, never a silent miss). Bare
    // `Worker(...)` calls (global Worker constructor form) count too.
    if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
      let callee = unparen(n.expression);
      // NB-1 (eval arm): wrapper callees — `(true ? vm.runInThisContext
      // : null)(code)` — any candidate arm that is an exec value
      // flags (fail-closed; the unchosen arm may be live).
      {
        const cands = wrapperCandidates(callee);
        if (cands.some((c) => {
          const cm = ts.isPropertyAccessExpression(c) || ts.isElementAccessExpression(c) ? memberNameOf(c) : undefined;
          return (cm !== undefined && VM_EXEC_MEMBERS.has(cm)) || (ts.isIdentifier(c) && (VM_EXEC_MEMBERS.has(c.text) || vmExecLocalNames.has(c.text)));
        })) flagEval();
      }
      // NB-3 (convergence confirmation 1): comma/assign-wrapped
      // callees — `(0, vm.runInThisContext)(code)` — the VALUE is
      // the right operand; unwrap syntactically (KB-5 precedent).
      for (;;) {
        if (ts.isBinaryExpression(callee) && (callee.operatorToken.kind === ts.SyntaxKind.CommaToken
          || callee.operatorToken.kind === ts.SyntaxKind.EqualsToken)) {
          callee = unparen(callee.right);
          continue;
        }
        break;
      }
      // NB-3: index-access call roots — `[vm.runInThisContext][0](code)`,
      // `[require][0](spec)`: the invoked value is the array literal's
      // element (an exec/require value), read syntactically.
      if (ts.isElementAccessExpression(callee) && ts.isArrayLiteralExpression(unparen(callee.expression))) {
        const arr = unparen(callee.expression) as ts.ArrayLiteralExpression;
        const idx = callee.argumentExpression;
        if (idx !== undefined && ts.isNumericLiteral(idx)) {
          const el = arr.elements[Number(idx.text)];
          if (el !== undefined) callee = unparen(el);
        }
      }
      const member = ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee) ? memberNameOf(callee) : undefined;
      if (member !== undefined && VM_EXEC_MEMBERS.has(member)) flagEval();
      if (member !== undefined && (member === "_compile" || member === "_nodeModulePaths" || member === "_load" || member === "SourceTextModule" || member === "SyntheticModule")) flagEval();
      // Convergence confirmation KB-6 (2026-12-09): Reflect.apply on
      // an exec value executes it (`Reflect.apply(vm.runInThisContext,
      // null, [code])` — live-probed 42) and child_process spawns of
      // node itself load code (`execFileSync(process.execPath,
      // ["-e", code])` — live-probed). Both are same-file syntactic
      // loader edges: Reflect.apply whose first argument is an exec
      // member/binding flags; spawn-family calls whose command is
      // NB-4 (convergence confirmation 1): `new require(spec)`
      // constructs the module (live-probed loads) and
      // `Reflect.construct(require, [spec])` likewise — both are
      // require edges. (Reflect.construct(Worker, …) does NOT
      // live-load on Node 20 — asymmetry recorded above.)
      if (ts.isNewExpression(n)) {
        const rq = requireSpecOfCall(n as unknown as ts.CallExpression, requireAliases, reqRes.createRequireNames, reqRes.staticRequireFields, reqRes.containerCreateRequireMembers);
        if (rq !== undefined) refs.push(rq);
      }
      if (ts.isCallExpression(n) && member === "construct") {
        const recvC = (callee as ts.PropertyAccessExpression).expression;
        const recvIdC = unparen(recvC);
        if (ts.isIdentifier(recvIdC) && recvIdC.text === "Reflect") {
          const target = n.arguments[0];
          if (target !== undefined) {
            const t = unparen(target);
            const isRequireTarget =
              (ts.isIdentifier(t) && (t.text === "require" || requireAliases.has(t.text))) ||
              (ts.isPropertyAccessExpression(t) && t.name.text === "require") ||
              (ts.isElementAccessExpression(t) && t.argumentExpression !== undefined
                && ts.isStringLiteralLike(t.argumentExpression) && t.argumentExpression.text === "require");
            if (isRequireTarget) {
              const arrArg = n.arguments[1];
              if (arrArg !== undefined && ts.isArrayLiteralExpression(unparen(arrArg))) {
                const first = (unparen(arrArg) as ts.ArrayLiteralExpression).elements[0];
                if (first !== undefined && ts.isStringLiteralLike(first)) refs.push({ spec: first.text, nonliteral: false });
                else refs.push({ nonliteral: true });
              } else {
                refs.push({ nonliteral: true });
              }
            }
          }
        }
      }
      // process.execPath (member or the execPath() form) flag.
      // Reflect.construct(Worker, …) does NOT live-load on Node 20
      // (probed: "#<Object> is not a constructor") — not flagged,
      // recorded here so the asymmetry is deliberate, not a miss.
      if (ts.isCallExpression(n) && member === "apply") {
        const recv = (callee as ts.PropertyAccessExpression).expression;
        const recvId = unparen(recv);
        // MB-3: Reflect.apply(requireValue, thisArg, [spec]) is the
        // require.apply edge through the Reflect facade — classify
        // the spec from the args array like require.apply does.
        if (ts.isIdentifier(recvId) && recvId.text === "Reflect") {
          const target0 = n.arguments[0];
          if (target0 !== undefined) {
            const t0 = unparen(target0);
            const isRequireTarget =
              (ts.isIdentifier(t0) && (t0.text === "require" || requireAliases.has(t0.text))) ||
              (ts.isPropertyAccessExpression(t0) && t0.name.text === "require") ||
              (ts.isElementAccessExpression(t0) && t0.argumentExpression !== undefined
                && ts.isStringLiteralLike(t0.argumentExpression) && t0.argumentExpression.text === "require");
            if (isRequireTarget) {
              const arrArg = n.arguments[2];
              if (arrArg !== undefined && ts.isArrayLiteralExpression(unparen(arrArg))) {
                const first = (unparen(arrArg) as ts.ArrayLiteralExpression).elements[0];
                if (first !== undefined && ts.isStringLiteralLike(first)) refs.push({ spec: first.text, nonliteral: false });
                else refs.push({ nonliteral: true });
              } else {
                refs.push({ nonliteral: true });
              }
            }
          }
        }
        if (ts.isIdentifier(recvId) && recvId.text === "Reflect") {
          const target = n.arguments[0];
          if (target !== undefined) {
            const t = unparen(target);
            const tMember = ts.isPropertyAccessExpression(t) || ts.isElementAccessExpression(t) ? memberNameOf(t) : undefined;
            if ((tMember !== undefined && (VM_EXEC_MEMBERS.has(tMember) || tMember === "Worker" || tMember === "_compile"))
              || (ts.isIdentifier(t) && (VM_EXEC_MEMBERS.has(t.text) || vmExecLocalNames.has(t.text) || EVAL_NAMES.has(t.text) || evalAliases.has(t.text)))) {
              flagEval();
            }
          }
        }
      }
      // KB-6 spawn arm: spawning node WITH INLINE CODE (`-e`/`--eval`
      // in the options/args) executes code — the loader edge. Spawning
      // node on a SCRIPT PATH (the repo's own test fixtures do this
      // legitimately) is data, not a loader edge: the script path is
      // classified by the island checks like any other ref when it is
      // a literal. Bare and member callee forms both count.
      const spawnInline = (): boolean => {
        const args = n.arguments ?? [];
        const cmd = args[0] !== undefined ? unparen(args[0]) : undefined;
        const cmdMember = cmd !== undefined && (ts.isPropertyAccessExpression(cmd) || ts.isElementAccessExpression(cmd)) ? memberNameOf(cmd) : undefined;
        const isNode = cmdMember === "execPath" || (cmd !== undefined && ts.isIdentifier(cmd) && cmd.text === "execPath")
          || (cmd !== undefined && ts.isStringLiteralLike(cmd) && (cmd.text === "node" || cmd.text.endsWith("/node")));
        if (!isNode) return false;
        const argvArg = args[1];
        if (argvArg === undefined) return false;
        const a = unparen(argvArg);
        if (!ts.isArrayLiteralExpression(a)) return false;
        return a.elements.some((el) => {
          const u = unparen(el);
          if (ts.isStringLiteralLike(u)) return u.text === "-e" || u.text === "--eval" || u.text === "-p" || u.text === "--print";
          // NB-6: concatenated flags (`"-" + "e"`) — fold string-
          // literal concatenations syntactically (only literal leaves
          // fold; any non-literal operand leaves the value unknown,
          // and the flag test simply does not fire on this element).
          const fold = (x: ts.Node): string | undefined => {
            const xu = unparen(x as ts.Expression);
            if (ts.isStringLiteralLike(xu)) return xu.text;
            if (ts.isBinaryExpression(xu) && xu.operatorToken.kind === ts.SyntaxKind.PlusToken) {
              const l = fold(xu.left); const r = fold(xu.right);
              return l !== undefined && r !== undefined ? l + r : undefined;
            }
            return undefined;
          };
          const folded = fold(u);
          return folded === "-e" || folded === "--eval" || folded === "-p" || folded === "--print";
        });
      };
      if (member !== undefined && SPAWN_MEMBERS.has(member) && spawnInline()) flagEval();
      if (ts.isIdentifier(callee) && (SPAWN_MEMBERS.has(callee.text) || spawnLocalNames.has(callee.text)) && spawnInline()) flagEval();
      // MB-6: shell-string exec — `exec("node -e …")` / `execSync("node
      // --eval …")` run inline code through the shell; the string
      // literal form is syntactic (no shell parsing beyond the -e
      // token). Script-path shell strings stay quiet.
      {
        const execMember = member ?? (ts.isIdentifier(callee) ? callee.text : undefined);
        if (execMember === "exec" || execMember === "execSync") {
          const cmd = n.arguments?.[0];
          if (cmd !== undefined) {
            const c = unparen(cmd);
            if (ts.isStringLiteralLike(c) && /(^|[\s;&|])node\s+(-e|--eval|-p|--print)(\s|$)/.test(c.text)) flagEval();
          }
        }
      }
      // Bare named-import forms (`import {compileFunction} from
      // "node:vm"; compileFunction(...)`, `new Script(...)`) — the
      // identifier itself is the vocabulary name.
      if (ts.isIdentifier(callee) && VM_EXEC_MEMBERS.has(callee.text)) flagEval();
      if (member === "Worker" || (ts.isIdentifier(callee) && callee.text === "Worker")) flagEval();
      // KB-3: renamed import bindings + call/apply/bind chains on
      // exec members (`vm.runInThisContext.apply(null, [code])`,
      // `ric(...)` for `{runInThisContext as ric}`).
      if (ts.isIdentifier(callee) && vmExecLocalNames.has(callee.text)) flagEval();
      if (member === "call" || member === "apply" || member === "bind") {
        const recv = (callee as ts.PropertyAccessExpression).expression;
        const recvMember = ts.isPropertyAccessExpression(recv) || ts.isElementAccessExpression(recv) ? memberNameOf(recv) : undefined;
        if (recvMember !== undefined && (VM_EXEC_MEMBERS.has(recvMember) || recvMember === "Worker" || recvMember === "_compile")) flagEval();
        const recvId = unparen(recv);
        if (ts.isIdentifier(recvId) && vmExecLocalNames.has(recvId.text)) flagEval();
      }
    }
    if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) {
      if (n.moduleSpecifier !== undefined) {
        // D1b (owner-confirmed): `import type { X } from "…"` and
        // `export type { X } from "…"` are TYPE-ONLY declarations —
        // they erase at compile time, exactly like import()-type nodes.
        // They must classify typeOnly so the TYPE_EDGES_FAIL_CLOSED
        // dial governs ALL type-only edges (the round-9 state recorded
        // them as runtime: safe under the fail-closed default, but the
        // dial's documented promise was false for them and the
        // offender message mislabeled them).
        //
        // round-10 F3: the classification's REAL-world warrant is
        // this repo's own emit (tsconfig: verbatimModuleSyntax:true,
        // module:NodeNext — live-probed with THIS file's compiler in
        // the "F3: emit evidence pins..." test below, so a tsconfig
        // flip that would invalidate the claim fails loudly there):
        //   `import type { Z } from "p.js"` → DECLARATION ERASED, the
        //       module request is GONE from the emit → no runtime
        //       edge at all → typeOnly (round-9 recorded these as
        //       runtime: fail-closed-safe but mislabeled).
        //   `import { type Only } from "p.js"` → emits
        //       `import {} from "p.js"` — the inline `type` markers
        //       erase the BINDINGS but verbatimModuleSyntax keeps the
        //       MODULE REQUEST: in NodeNext ESM the module is still
        //       fetched and linked at runtime → genuine RUNTIME edge.
        //       The clause-level isTypeOnly flag (below) is false
        //       here, which is exactly right: do NOT "optimize" this
        //       to typeOnly on the theory that no value bindings
        //       survive — the carrier still loads. Pinned both ways
        //       by the emit test.
        const typeOnly = ts.isImportDeclaration(n)
          ? n.importClause?.isTypeOnly === true
          : n.isTypeOnly === true;
        if (ts.isStringLiteralLike(n.moduleSpecifier)) refs.push({ spec: n.moduleSpecifier.text, nonliteral: false, typeOnly });
        else refs.push({ nonliteral: true, typeOnly });
      }
    }
    // round-9 audit F1: `import x = require("…")` — a RUNTIME edge in
    // a CommonJS-flavored file (and TS `import x = ns` namespaced
    // imports); the round-8 walker missed it entirely. D1b: the
    // `import type x = require("…")` spelling is type-only and
    // classifies as such.
    if (ts.isImportEqualsDeclaration(n)) {
      const m = n.moduleReference;
      if (ts.isExternalModuleReference(m)) {
        const arg = m.expression;
        const typeOnly = n.isTypeOnly === true;
        if (ts.isStringLiteralLike(arg)) refs.push({ spec: arg.text, nonliteral: false, typeOnly });
        else refs.push({ nonliteral: true, typeOnly });
      }
    }
    // round-9 audit F1: type-position `import("…")` / `typeof import(…)`
    // — no runtime edge; classified typeOnly and governed by
    // TYPE_EDGES_FAIL_CLOSED (owner decision, docs/22 §D1). In a TYPE
    // position the argument is a TypeNode, so a string specifier is a
    // LiteralType WRAPPING the StringLiteral (round-9 probe: reading
    // the raw argument as a literal missed every plain type import).
    if (ts.isImportTypeNode(n)) {
      let arg: ts.Node = n.argument;
      if (ts.isLiteralTypeNode(arg)) arg = arg.literal;
      // a `typeof import(…)` wraps its specifier in a TypeOperatorNode
      // whose child is the ImportTypeNode — the walker reaches it.
      if (ts.isStringLiteralLike(arg)) refs.push({ spec: arg.text, nonliteral: false, typeOnly: true });
      else refs.push({ nonliteral: true, typeOnly: true });
    }
    if (ts.isCallExpression(n)) {
      const isDynamicImport = n.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(n.expression) && n.expression.text === "require";
      if (isDynamicImport || isRequire) {
        const arg = n.arguments[0];
        if (arg !== undefined && ts.isStringLiteralLike(arg)) refs.push({ spec: arg.text, nonliteral: false });
        else refs.push({ nonliteral: true });
      } else {
        // round-12 terra C1: `require.call(null, "s")` /
        // `require.apply(null, ["s"])` / `require.bind(null, "s")` /
        // `module.require("s")` / `const r = require; r("s")` were
        // invisible to the identifier-only match. Live-probed: direct
        // calls, .call and .apply LOAD on execution (require.call
        // really loads dist/partition/canon.js); .bind constructs a
        // bound function that loads when invoked — its spec is
        // classified anyway (conservative over-flag). Fail-closed unwrap: any property chain of
        // .require / .call / .apply / .bind rooted at `require`, a
        // file-local require alias, or ANY `<x>.require` member (in
        // this repo that is CJS-require; over-flag is the safe
        // direction for a review tripwire) classifies as a require
        // edge. Known residual, documented in docs/22: aliases
        // introduced outside the file (params, createRequire stored
        // under another name) and computed global lookups are not
        // tracked — no dataflow analysis here, only local unwrapping.
      const req = requireSpecOfCall(n, requireAliases, reqRes.createRequireNames, reqRes.staticRequireFields, reqRes.containerCreateRequireMembers);
        if (req !== undefined) refs.push(req);
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  // Step A (fail-closed contract, terra cycle-4 F6; owner OG-1/OG-2
  // answers 2026-07-30): every loader-plausible write the resolver
  // could not model surfaces as a loud, spec-less ref. Plausibility is
  // evaluated HERE — after collectRequireAliases' candidate + alias
  // fixpoints have converged — so containsRequireDeep sees final
  // candidate lists and a write that provably carries no loader stays
  // silent (bounded over-flagging, plan §5). Reported-or-cited, never
  // silently dropped.
  for (const d of reqRes.dropped) {
    if (reqRes.plausible(d)) refs.push({ nonliteral: true, droppedWrite: true });
  }
  return refs;
}

const PARTITION_DIR = path.join(REPO, "src", "partition");
// scripts/*.mjs import the COMPILED tree — the island's runtime copy is
// dist/src/partition, which a script importing directly is the same trip.
const PARTITION_COMPILED_DIR = path.join(REPO, "dist", "src", "partition");

/** Resolve a path through the real filesystem WITHOUT requiring the
 *  final component to exist: realpath the NEAREST EXISTING ANCESTOR
 *  (the island dirs themselves always exist, so the walk terminates
 *  at worst at the fs root) and re-append the missing tail. A
 *  non-ENOENT failure PROPAGATES — a hit test that silently answers
 *  "no" when it cannot see the filesystem is the fail-silent class
 *  (round-12 A1), and here "no" means "not a partition import".
 *  This is what closes the symlink class in hitsPartition: an
 *  on-disk `src/x -> partition` (or a symlinked dist island) resolves
 *  to the REAL island location whatever the spelled path says. */
function realpathExistingPrefix(p: string): string {
  let tail: string[] = [];
  let cur = p;
  for (;;) {
    try {
      const rp = realpathSync(cur);
      return tail.length === 0 ? rp : path.join(rp, ...tail);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") throw err;
      const parent = path.dirname(cur);
      if (parent === cur) return p; // reached the root without resolving: nothing exists; degenerate
      tail.unshift(path.basename(cur));
      cur = parent;
    }
  }
}

/** Does a (relative or bare) specifier name the partition island?
 *  Symlink-bypass audit (owner directive 2026-12): the lexical
 *  resolve+startsWith test was defeated by `src/isl -> partition`
 *  (importer spells `../isl/snapshot.js`, Node loads the island, the
 *  lexical string never matches). Resolution now goes through the
 *  REAL filesystem — both the importer's dir and the island dirs are
 *  realpathed — so the comparison happens on real paths. The lexical
 *  answer is kept as an OR so a path-form that only matches
 *  lexically (bare-style spellings on a foreign fs) stays loud: the
 *  test is `lexical || resolved`, never-quiet in both directions.
 *  Round-14e E2 (auditor cycle 2): an EXTENSIONLESS relative spec
 *  has no testable path at all — Node instead runs its OWN CJS
 *  lookup (exact, .js, .json, .node, then dir/index.*) and every
 *  candidate may be a SYMLINK onto the island: `alias.js ->
 *  dist/src/partition/snapshot.js`, spelled `./alias`, Node loads
 *  island bytes while the scanner realpath'd `alias` and its parent
 *  and answered "no island" (live repro in the round-14e ledger).
 *  The loader resolves what EXISTS, so real-identity tests on the
 *  spelled path structurally cannot see this channel. Fix: every
 *  CJS candidate's realpath is tested against the island too
 *  (cjsLoadCandidates below). Missing candidates (ENOENT/ENOTDIR)
 *  are skipped — ordinary extensionless imports stay unpunished —
 *  and any other realpath failure PROPAGATES (fail-closed, A1).
 *  Documented residual: only Node's CJS candidate set is modeled
 *  (the live-proven channel); a loader with a wider search (or a
 *  tsconfig paths mapping) stays the accepted documented class. */
/** Node's CJS load-candidate set for a resolved (no-extension-
 *  assumed) path, per LIVE PROBES on the running Node (v20.20.2):
 *  exact, .js, .json, .node; DIR loading — index.{js,json,node};
 *  and package.json "main" (E3, round-14f: an alias dir with
 *  {"main":"entry.js"} whose entry.js is a symlink into the island
 *  loads island bytes — auditor cycle 3's shape). The main field
 *  is followed EXACTLY ONE HOP: probes c2/c10 show a nested
 *  package.json main is never resolved (throws), probe c3 shows a
 *  broken main falls back to THAT dir's index.*, probe c5 shows an
 *  absent main falls back to the outer index.*, probe c9 shows a
 *  dir-symlink target's own main is skipped in favor of its
 *  index. So the candidate set is: literal + extensions, outer
 *  index.*, main target + extensions + main-dir index.*. A
 *  relative spec whose package relies on "exports" throws
 *  MODULE_NOT_FOUND (live-probed) — exports is NOT a relative
 *  channel; documented residual. */
function cjsLoadCandidates(resolved: string): string[] {
  const cands = [resolved, `${resolved}.js`, `${resolved}.json`, `${resolved}.node`];
  const idx = path.join(resolved, "index");
  cands.push(`${idx}.js`, `${idx}.json`, `${idx}.node`);
  let main: unknown;
  try {
    const raw = readFileSync(path.join(resolved, "package.json"), "utf8");
    try {
      main = (JSON.parse(raw) as { main?: unknown }).main;
    } catch {
      main = undefined; // malformed JSON: loader falls back to index.* (probes c3/c5)
    }
  } catch (err) {
    // E4 (auditor cycle 4, round-14g): ONLY absence is "no main".
    // An EACCES/EIO/EPERM manifest is an UNREADABLE filesystem and
    // must not answer "no island here" — the A1 fail-closed
    // contract propagates it (the tripwire MAY crash loudly). The
    // auditor reproduced this on f1061e6 with a filesystem seam
    // (readable manifest -> hit; EACCES -> false).
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && code !== "ENOTDIR") throw err;
    main = undefined;
  }
  if (typeof main === "string" && main.length > 0) {
    const m = path.resolve(resolved, main);
    cands.push(m, `${m}.js`, `${m}.json`, `${m}.node`);
    // main naming a bare DIRECTORY loads that dir's index.* (probe
    // c12); a BROKEN main still falls back through the dir it names
    // (probe c3), so the index candidates exist either way.
    const mIdx = path.join(m, "index");
    cands.push(`${mIdx}.js`, `${mIdx}.json`, `${mIdx}.node`);
  }
  return cands;
}

/** The URL scheme the ESM loader would assign to a specifier, as
 *  lowercased protocol (e.g. "file:"), or null when the spec is not
 *  a URL (the relative/bare/posix-absolute class the loader resolves
 *  against the importer). Round-14h audit F-norm: the RAW spec is a
 *  bad basis for scheme tests — live-probed on this Node, the WHATWG
 *  URL parser (which the loader uses) strips tab/LF/CR ANYWHERE in
 *  the URL and leading/trailing C0-or-blank, and lowercases the
 *  scheme, so import("fi\tle:///…"), import(" data:text/…"),
 *  import("blob:\tok"), import("FILE:\t///…") and import("\r\n"+href)
 *  all PARSE and (for file:/data:) LOAD island bytes, while raw
 *  prefix regexes (/^(?:data|blob):/i, /^[A-Za-z][...]*:/) miss
 *  every one of them. new URL(spec) with NO base reproduces the
 *  loader's classification: relative "./x" and bare specs THROW
 *  (live: they are not URLs until made absolute against the
 *  importer) and everything scheme-shaped parses. Windows caveat:
 *  "C:\x.js" parses to protocol "c:" (drive letter), never "file:"
 *  (live-verified) — callers must keep the win32 isAbsolute
 *  fallthrough so real win32 absolute paths reach the literal
 *  channel instead of the scheme branch. */
function loaderUrlProtocol(spec: string): string | null {
  try {
    return new URL(spec).protocol;
  } catch {
    return null; // not URL-shaped: relative/bare/posix-absolute class
  }
}
/** The spec AS A URL-LOADED NAME: the control chars the URL pipeline
 *  strips (tab/LF/CR anywhere, C0-or-blank at the ends), applied to
 *  ANY spec so the never-quiet name test sees what a loader would
 *  load. Live-probed (F-norm): an absolute spec with an embedded
 *  tab ("/…/par\ttition/snapshot.js") LOADS island bytes because
 *  the URL pipeline strips tab/LF/CR before resolution (live: the
 *  loader looks for the STRIPPED name), while the RAW string hides
 *  "partition/" from the name regex. The strip applies to RELATIVE
 *  specs too (live: spec "./w\ti.js" against a file literally
 *  named "w\ti.js" is ERR_MODULE_NOT_FOUND — the loader strips the
 *  tab and looks for "wi.js"), so a relative spelling carrying a
 *  tab can name the island without the raw resolve() seeing it. A
 *  stripped match is a strict superset of a raw match: no ordinary
 *  spec changes answer, obfuscated island names become loud. */
function loaderNormalizedName(spec: string): string {
  return spec.replace(/[\t\r\n]/g, "").replace(/[\x00-\x20]+$/g, "").replace(/^[\x00-\x20]+/g, "");
}
/** Realpath identity of the two island dirs (absent dir = nothing
 *  to hit; any OTHER failure propagates — fail-closed, A1). */
function islandReals(): string[] {
  const reals: string[] = [];
  for (const dir of [PARTITION_DIR, PARTITION_COMPILED_DIR]) {
    try {
      reals.push(realpathSync(dir));
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") continue; // island dir absent: nothing to hit
      throw err;
    }
  }
  return reals;
}
/** Does a RESOLVED (absolute, spelled as the loader spelled it)
 *  path hit the island — lexically, by real identity of the
 *  nearest existing prefix, or through any CJS load candidate's
 *  real identity? Shared by the relative branch and the E5
 *  absolute/URL channel so both carry the full E2/E3 machinery. */
function testResolvedAgainstIsland(resolved: string, specForMsg: string, fileDir: string): boolean {
  const dirs = [PARTITION_DIR, PARTITION_COMPILED_DIR];
  for (const dir of dirs) {
    if (resolved === dir || resolved.startsWith(dir + path.sep)) return true; // lexical hit stays loud
  }
  let resolvedTarget: string;
  try {
    resolvedTarget = realpathExistingPrefix(resolved);
  } catch (err) {
    // An unresolvable filesystem cannot answer "not the island".
    throw new Error(`hitsPartition: filesystem resolution of "${specForMsg}" (from ${fileDir}) failed (${(err as NodeJS.ErrnoException).code}) — a hit test must not answer "no" from an unreadable path (fail-closed, round-12 A1 contract)`);
  }
  const reals = islandReals();
  const testReal = (p: string): boolean => reals.some((real) => p === real || p.startsWith(real + path.sep));
  if (testReal(resolvedTarget)) return true;
  for (const cand of cjsLoadCandidates(resolved)) {
    let candReal: string;
    try {
      candReal = realpathSync(cand); // requires the candidate to EXIST — absence is not a channel
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") continue;
      throw err; // EACCES/ELOOP/…: cannot answer "not the island" (A1)
    }
    if (testReal(candReal)) return true;
  }
  return false;
}
function hitsPartition(spec: string, fileDir: string): boolean {
  // F-data (auditor cycle 5, round-14h): data: and blob: are
  // INLINE-CODE channels — the specifier itself carries executable
  // source (live: import("da\tta:text/javascript,export const q=1")
  // LOADS; the raw /^(?:data|blob):/i regex misses the tabbed
  // spelling), and while an inline carrier cannot import the disk
  // island, smuggling island SEMANTICS (a copy, a re-export, a
  // reimplementation of the trusted surface) through a specifier
  // the tripwire classifies as "not a path" is exactly the event
  // the tripwire exists to make loud. Fail closed: any data:/blob:
  // spec, in any obfuscated spelling the URL pipeline accepts, is
  // a hit. Classification goes through loaderUrlProtocol so the
  // strip/lowercase forms are covered (live: " data:…", "blob:\tok",
  // "da\tta:…" all parse to their protocols).
  const protoEarly = loaderUrlProtocol(spec);
  if (protoEarly === "data:" || protoEarly === "blob:") return true;
  if (spec.startsWith(".")) {
    // Convergence audit CB-1 (2026-12-09): the loader transforms
    // COMPOSE — control-char stripping (F-norm), percent-decoding
    // (B-2), and ?query/#fragment stripping (15d) all apply to one
    // specifier before filesystem resolution, so the arms must
    // compose, not short-circuit: "./link%2ejs?v=1" decodes AND
    // strips to "./link.js" (live-probed island load; each arm
    // alone missed it). Build the candidate set {raw, normalized,
    // decoded, qf-stripped, decoded+qf-stripped} and test every
    // member — a superset of hits, never quieter than any single
    // arm was. Malformed % fails closed (A1) exactly as B-2 pinned.
    const candidates: string[] = [spec];
    const nspec = loaderNormalizedName(spec);
    if (nspec !== spec) candidates.push(nspec);
    let decoded: string | null = null;
    if (spec.includes("%")) {
      try {
        decoded = decodeURIComponent(nspec);
      } catch {
        throw new Error(`hitsPartition: relative specifier "${spec}" carries malformed percent-encoding and cannot be URL-decoded — fail-closed, round-12 A1 contract`);
      }
      if (decoded !== nspec) candidates.push(decoded);
    }
    const bases = decoded !== null && decoded !== nspec ? [nspec, decoded] : [nspec];
    for (const base of bases) {
      const qf = base.search(/[?#]/);
      if (qf >= 0) {
        const stripped = base.slice(0, qf);
        if (stripped !== base && !candidates.includes(stripped)) candidates.push(stripped);
      }
    }
    for (const cand of candidates) {
      if (testResolvedAgainstIsland(path.resolve(fileDir, cand), spec, fileDir)) return true;
    }
    return false;
  }
  // bare / absolute / URL-shaped specifier. E5 (auditor cycle 5,
  // round-14h): ABSOLUTE-path and file:-URL specifiers resolve
  // through a symlink into the island and LOAD island bytes (live:
  // plain abs path, file:// URL, ?query and #fragment variants of
  // a tmp symlink onto dist/src/partition/snapshot.js all return
  // computeMembership) — but they never took the "." branch, so
  // the pre-E5 scanner judged them by NAME only: /tmp/x/abs-link.js
  // hides "partition/" and answered "no island". Fix: classify the
  // spec the way the loader does (loaderUrlProtocol — obfuscated
  // schemes included, F-norm), and route the absolute/file-URL
  // class through the SAME real-identity machinery as the
  // relative branch. fileURLToPath after clearing ?query/#fragment
  // (live: the loader loads with them present; they are module
  // identity, not path). Windows caveat: "C:\x" parses to "c:" —
  // win32 absolute paths skip the scheme branch (live: protocol
  // "c:", never "file:") and reach the literal isAbsolute channel.
  const nameLoud = () => /partition\//.test(loaderNormalizedName(spec)); // never-quiet name backstop, F-norm-stripped
  const urlShaped = protoEarly !== null && !(process.platform === "win32" && path.isAbsolute(spec));
  if (urlShaped && protoEarly === "file:") {
    let p: string;
    try {
      const u = new URL(spec);
      u.search = "";
      u.hash = "";
      p = fileURLToPath(u);
    } catch (err) {
      // A spec the classifier called file: but cannot be turned
      // back into a path is an UNCLASSIFIABLE channel — A1: it
      // must not answer "no".
      throw new Error(`hitsPartition: file: URL "${spec}" failed path conversion (${(err as Error).message}) — fail-closed, round-12 A1 contract`);
    }
    return testResolvedAgainstIsland(p, spec, fileDir) || nameLoud();
  }
  if (!urlShaped && path.isAbsolute(loaderNormalizedName(spec))) {
    // Plain absolute path spelling (posix "/…" or win32 "C:\…"):
    // strip the controls the URL pipeline strips (live: tabbed
    // absolute specs LOAD at the stripped path), then test.
    // Convergence audit CB-1 (2026-12-09): compose like the loader —
    // decode (%2e) and ?#-strip apply to absolute spellings too
    // (live-probed island loads; the E5 file: arm composes via URL
    // parsing, this literal arm tested only the normalized name).
    // Candidate set as in the relative branch; malformed % fails
    // closed (A1).
    const nspec = loaderNormalizedName(spec);
    const candidates: string[] = [nspec];
    let decoded: string | null = null;
    if (spec.includes("%")) {
      try {
        decoded = decodeURIComponent(nspec);
      } catch {
        throw new Error(`hitsPartition: absolute specifier "${spec}" carries malformed percent-encoding and cannot be URL-decoded — fail-closed, round-12 A1 contract`);
      }
      if (decoded !== nspec) candidates.push(decoded);
    }
    const bases = decoded !== null && decoded !== nspec ? [nspec, decoded] : [nspec];
    for (const base of bases) {
      const qf = base.search(/[?#]/);
      if (qf >= 0) {
        const stripped = base.slice(0, qf);
        if (stripped !== base && !candidates.includes(stripped)) candidates.push(stripped);
      }
    }
    // Convergence NB-1 (2026-12-09): the ESM loader treats `\` as a
    // path separator in absolute spellings (WHATWG URL parsing —
    // live-probed: "/tmp\\alias.js" loads the island file, CJS does
    // not). Test the slash-normalized spelling of every candidate;
    // a superset-of-hits arm (POSIX filenames with literal
    // backslashes over-flag — the tripwire posture).
    for (const base of [...candidates]) {
      if (base.includes("\\")) {
        const slashed = base.replace(/\\/g, "/");
        if (!candidates.includes(slashed)) candidates.push(slashed);
      }
    }
    for (const cand of candidates) {
      if (testResolvedAgainstIsland(cand, spec, fileDir)) return true;
    }
    return nameLoud();
  }
  // bare specifier naming a partition module directly (would only
  // resolve via path mapping, but a name match is loud enough) —
  // and any non-file URL scheme (http:, node:, …): none of them
  // reach a disk island path (live: they throw or load builtins),
  // so the never-quiet name test is the contract. Symlink audit: a
  // bare spec has no fileDir anchor to resolve, so the name test is
  // the contract; a path-mapped bare import that lands on the
  // island WITHOUT naming "partition/" defeats it — documented
  // residual in docs/22 (no node_modules resolution here; the repo
  // has no such mapping today and adding one is a visible,
  // reviewable tsconfig/package change). F-norm (round-14h): the
  // name test runs on loaderNormalizedName(spec), so a tab-split
  // "par\ttition/…" no longer hides from it.
  return nameLoud();
}

/** Canonical (realpath) identity of a scanned file, for EXEMPTION
 *  decisions. A walked path is only the spelling the directory
 *  listing produced; a symlink makes it disagree with where the
 *  bytes actually live, so an exemption keyed on the walked path
 *  fails in BOTH directions (audit 2026-12): a file outside the
 *  exempt zone reached through a linked directory would be blessed,
 *  and a genuinely exempt file reached through a linked directory
 *  would be reported. realpath is computed per candidate zone dir
 *  (which always exist here); if the zone dir itself is unreadable
 *  the REAL failure propagates rather than silently answering
 *  "exempt" or "not exempt". */
function zoneDirsReal(): { partition: string; compiled: string; findings: string } {
  const real = (dir: string): string => {
    try {
      return realpathSync(dir);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return dir; // zone absent: identity is the spelled path (walk never yields files under an absent dir, so no false exemption is possible)
      throw err;
    }
  };
  return {
    partition: real(PARTITION_DIR),
    compiled: real(PARTITION_COMPILED_DIR),
    findings: real(path.join(REPO, "src", "findings")),
  };
}

function inZone(fileReal: string, zoneReal: string): boolean {
  return fileReal === zoneReal || fileReal.startsWith(zoneReal + path.sep);
}

/** Real prefix of a repo subtree (falls back to the spelled path when
 *  absent — an absent tree yields no files, so the fallback can never
 *  grant an exemption). Audit F4 (2026-12): only ENOENT/ENOTDIR mean
 *  "tree absent"; any OTHER realpath failure propagates — a scan that
 *  cannot establish the tree's real identity must not proceed on the
 *  spelled path (the spelled prefix would silently bless an escapes-
 *  tree importer). */
function realTree(sub: string): string {
  const p = path.join(REPO, sub);
  try { return realpathSync(p); } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return p;
    throw err;
  }
}

/** Audit F1+F4 (2026-12): the REAL identity of one scanned file.
 *  - fileReal: "" ONLY for ENOENT/ENOTDIR (vanishing race); every
 *    other realpath error PROPAGATES (audit F4 — "" bypasses the
 *    escapes-tree check, so it is reserved for "the file is gone",
 *    never for "the filesystem is unreadable").
 *  - dirReal: the directory Node's loader actually resolves RELATIVE
 *    specifiers against (the real file's dir, not the spelled one —
 *    audit F1: a symlinked file at `src/alias.ts -> ../evil/outside.ts`
 *    resolves `../src/partition/snapshot.js` from the REAL dir; the
 *    old code passed dirname(walked-path) and checked a different
 *    file than the loader would load).
 *  - dirSpelled: kept for the lexical OR (never-quiet). */
function fileIdentity(file: string): { fileReal: string; dirSpelled: string; dirReal: string } {
  const dirSpelled = path.dirname(file);
  let fileReal = "";
  try {
    fileReal = realpathSync(file);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && code !== "ENOTDIR") throw err;
  }
  return { fileReal, dirSpelled, dirReal: fileReal === "" ? dirSpelled : path.dirname(fileReal) };
}

/** Audit F1: a relative ref is checked from BOTH the spelled dir and
 *  the real dir (OR) — the loader resolves from the real dir, but the
 *  lexical spelled form stays loud too; never-quiet in both
 *  directions. Identical dirs collapse to one check. */
function refHitsPartition(spec: string, dirSpelled: string, dirReal: string): boolean {
  if (hitsPartition(spec, dirSpelled)) return true;
  if (dirReal !== dirSpelled) return hitsPartition(spec, dirReal);
  return false;
}

/** The PTA-1 exemption decision for one scanned file, as a pure
 *  function so BOTH directions of the symlink-identity class are
 *  testable against a tmp tree (planting links inside src/ would
 *  race the concurrently-running tripwire tests — node runs test
 *  FILES in parallel). `fileReal` is realpathSync(walked file) (""
 *  when unreadable), `zones` the real zone dirs, `tree` the real
 *  scan-tree prefixes. Returns:
 *   - "escapes-tree" → a real identity outside every scanned tree (fail closed, offender) — checked FIRST (see below)
 *   - "island"   → real location inside the partition island (exempt from the import check; eval check ran before)
 *   - "findings" → real location inside src/findings (pinned exception)
 *   - null       → not exempt; the import refs decide.
 *  PRECEDENCE (round-14d E1, auditor cycle-1 MAJOR): the escapes-tree
 *  check RANKS ABOVE the zone exemptions. The old order tested the
 *  zones first, so a zone directory that is itself a symlink to a
 *  location outside every scanned tree made that outside location an
 *  exempt zone — `src/partition -> /evil` blessed `/evil/**` as the
 *  island, contradicting this file's own claim that real paths
 *  leaving the repo tree are REFUSED, not exempted. An exemption can
 *  only apply to bytes inside the scanned tree; "escapes the tree"
 *  is a strictly louder verdict than "inside a zone", so it is
 *  derived first, from the same inputs. (A zone that is a symlink
 *  INSIDE the tree keeps working: its realpath is still under the
 *  tree, and exemptions key on realpath, so files in it classify
 *  normally.) */
function classifyImporter(
  fileReal: string,
  zones: { partition: string; findings: string },
  trees: readonly string[],
): "island" | "findings" | "escapes-tree" | null {
  if (fileReal !== "" && !trees.some((t) => inZone(fileReal, t))) return "escapes-tree"; // E1: outranks exemptions
  if (inZone(fileReal, zones.partition)) return "island";
  if (inZone(fileReal, zones.findings)) return "findings";
  return null;
}

/** The PTA-1 per-file decision, extracted so the production loop and
 *  the regression fixtures run the SAME code (audit F1 round: a
 *  fixture that re-implements the check can pass while the wiring
 *  regresses). Pure over (file, zones, trees); returns offender lines
 *  for that file, [] when clean. */
function importOffendersFor(
  file: string,
  rel: string,
  zones: { partition: string; findings: string; compiled?: string },
  trees: readonly string[],
): string[] {
  const offenders: string[] = [];
  const fileRefs = moduleRefsFromSource(readFileSync(file, "utf8"), file);
  // D-12.8 applies to EVERY scanned file, including the island and the
  // findings exception — the import-boundary exemptions do not cover
  // eval-family loads, which are not partition imports at all.
  if (fileRefs.some((r) => r.evalLoader)) {
    offenders.push(`${rel}: eval-family loader reference (eval/Function) — D-12.8: flagged by owner decision; a reviewer must verify it cannot load the island`);
  }
  // Exemptions are decided on the file's REAL location (classifyImporter).
  const id = fileIdentity(file);
  const cls = classifyImporter(id.fileReal, zones, trees);
  if (cls === "island" || cls === "findings") return offenders;
  if (cls === "escapes-tree") {
    offenders.push(`${rel}: scanned file's real path is OUTSIDE the repository tree (${id.fileReal}) — a symlinked source breaks every path-based exemption; remove the link`);
    return offenders;
  }
  for (const ref of fileRefs) {
    if (ref.evalLoader) continue; // already reported above
    // Terra cycle-5 F3: a loaderMention ref is spec-less by
    // construction — owned by the flattened-mention tripwire.
    if (ref.loaderMention) continue;
    if (ref.nonliteral) {
      offenders.push(ref.droppedWrite
        ? `${rel}: loader-plausible write the boundary scanner could not model (fail-closed Step A, terra cycle-4 F6 — a reviewer must verify it cannot smuggle the island at runtime)`
        : `${rel}: nonliteral dynamic import/require specifier (could name the island at runtime — refuse fail closed)`);
      continue;
    }
    if (refHitsPartition(ref.spec!, id.dirSpelled, id.dirReal)) {
      // Type edges are the docs/22 §D1 owner decision; runtime edges are
      // never a flip — they are always offenders.
      if (ref.typeOnly && !TYPE_EDGES_FAIL_CLOSED) continue;
      offenders.push(`${rel}: ${ref.typeOnly ? "TYPE-only" : "RUNTIME"} import "${ref.spec}"`);
    }
  }
  return offenders;
}

test("PTA-1 tripwire: only src/findings/* and tests import src/partition/*", () => {
  const offenders: string[] = [];
  const roots: Array<[string, Set<string>, boolean]> = [
    [path.join(REPO, "src"), SCAN_EXTS, false],
    [path.join(REPO, "scripts"), SCAN_EXTS, true], // may legitimately not exist
  ];
  for (const [root, exts, optional] of roots) {
    for (const file of walk(root, exts, optional)) {
      const rel = path.relative(REPO, file).split(path.sep).join("/");
      offenders.push(...importOffendersFor(file, rel, zoneDirsReal(), [realTree("src"), realTree("scripts")]));
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `PTA-1 TRIPWIRE (docs/22): new importer(s) of src/partition/* detected. ` +
      `The new caller's owner must (1) fence carriers at the caller (P15 pattern: ` +
      `guarded binder, descriptor copies, own-data-only reads), OR (2) re-open ` +
      `PTA-1 as an owner decision and complete the island-wide hostile-carrier ` +
      `posture — then pin the importer here. Offenders:\n${offenders.join("\n")}`,
  );
});

// ── Round-8 F2 / round-9 F1: scanner negative tests ────────────────────
// Every import form below must be SEEN by moduleRefsFromSource. These are
// the forms the round-6 regex scanner missed (template-literal dynamic
// import, require()) and the forms the round-8 AST walker missed
// (import-equals, type-position import()) — a form the scanner cannot
// see is a tripwire finding, not a blind spot.
test("PTA-1 tripwire scanner: every import form is detected", () => {
  const forms: Array<[string, string]> = [
    ['import { x } from "../partition/snapshot.js";', "../partition/snapshot.js"],
    ["import { x } from '../partition/snapshot.js';", "../partition/snapshot.js"],
    ['export * from "../partition/snapshot.js";', "../partition/snapshot.js"],
    ['export { x } from "../partition/snapshot.js";', "../partition/snapshot.js"],
    ['import "../partition/scope.js";', "../partition/scope.js"],
    ['const p = await import("../partition/snapshot.js");', "../partition/snapshot.js"],
    ["const p = await import(`../partition/snapshot.js`);", "../partition/snapshot.js"],
    ['const p = require("../partition/snapshot.js");', "../partition/snapshot.js"],
    ['const p = require(`../partition/snapshot.js`);', "../partition/snapshot.js"],
    ['const side = { v: 1 }; import d from "../partition/intake.js";', "../partition/intake.js"],
    // round-9 F1: the forms the round-8 AST walker missed — both must
    // be caught by name, not by prose claim.
    ['import x = require("../partition/snapshot.js");', "../partition/snapshot.js"],
    ['type X = import("../partition/snapshot.js").Foo;', "../partition/snapshot.js"],
    ['const f = (m: typeof import("../partition/canon.js")) => m;', "../partition/canon.js"],
  ];
  for (const [src, want] of forms) {
    const refs = moduleRefsFromSource(src, "probe.ts");
    assert.ok(
      refs.some((r) => !r.nonliteral && r.spec === want),
      `scanner missed form: ${src} (refs: ${JSON.stringify(refs)})`,
    );
  }
});

test("PTA-1 tripwire scanner: type-position import is classified typeOnly (runtime edges never are)", () => {
  // The classification is what lets docs/22 §D1 (the owner decision on
  // type-only coupling) be flipped WITHOUT touching runtime-edge
  // detection — and what keeps a runtime import from being silently
  // downgraded to typeOnly by an edit.
  const typeRefs = moduleRefsFromSource('type X = import("../partition/snapshot.js").Foo;', "probe.ts");
  assert.equal(typeRefs.length, 1);
  assert.equal(typeRefs[0]!.typeOnly, true);
  const runtimeRefs = moduleRefsFromSource('import { x } from "../partition/snapshot.js";', "probe.ts");
  assert.equal(runtimeRefs.length, 1);
  assert.notEqual(runtimeRefs[0]!.typeOnly, true, "a runtime import must never be classified typeOnly");
  const reqEquals = moduleRefsFromSource('import x = require("../partition/snapshot.js");', "probe.ts");
  assert.equal(reqEquals.length, 1);
  assert.notEqual(reqEquals[0]!.typeOnly, true, "import-equals is a runtime edge (CJS-flavored files)");
  // a nonliteral TYPE edge (computed specifier) — still fail-closed noise
  const tnl = moduleRefsFromSource('type X = import(`../${p}/snapshot.js`).Foo;', "probe.ts");
  assert.equal(tnl.length, 1);
  assert.equal(tnl[0]!.nonliteral, true);
});

test("round-13 F2: the D-12.8 eval check runs BEFORE the import-boundary exemptions (island + src/findings are scanned for eval)", () => {
  // The exemptions that hide the island and src/findings/* from the
  // PTA-1 IMPORT check must NOT hide them from the D-12.8 eval check
  // (audit 2026-12-08 finding 2: the ordering was verified only by a
  // manual probe — this pins it deterministically). Plant one file in
  // each exempt location plus a control outside, apply the tripwire's
  // OWN scan-order contract to them, and require all three eval hits.
  // Self-cleaning; the repo-wide tripwire separately proves the
  // shipped tree stays clean, and the final loop here double-guards.
  const probes: Array<{ rel: string; src: string }> = [
    { rel: path.join(PARTITION_DIR, "__r13f2-island-probe.ts"), src: 'export const z = 1;\nconst e = eval; e("1");\n' },
    { rel: path.join(REPO, "src", "findings", "__r13f2-findings-probe.ts"), src: 'export const z = 1;\n(0, eval)("1");\n' },
    { rel: path.join(REPO, "src", "__r13f2-plain-probe.ts"), src: 'export const z = 1;\nconst F = Function; F("1");\n' },
  ];
  try {
    for (const pr of probes) writeFileSync(pr.rel, pr.src);
    const hits: string[] = [];
    for (const pr of probes) {
      const refs = moduleRefsFromSource(readFileSync(pr.rel, "utf8"), pr.rel);
      // the tripwire's ordering contract: eval check FIRST, exemptions
      // only for the import check afterwards.
      if (refs.some((r) => r.evalLoader)) hits.push(path.basename(pr.rel));
      else if (pr.rel.startsWith(PARTITION_DIR + path.sep) || pr.rel.includes("/src/findings/")) hits.push("HIDDEN:" + path.basename(pr.rel));
      else hits.push("MISSED:" + path.basename(pr.rel));
    }
    assert.deepEqual(hits.sort(), [
      "__r13f2-findings-probe.ts", "__r13f2-island-probe.ts", "__r13f2-plain-probe.ts",
    ].sort(), "every planted eval must be seen despite exemptions; got " + hits.join(", "));
  } finally {
    for (const pr of probes) rmSync(pr.rel, { force: true });
  }
  // shipped tree must still be eval-clean (guards probe leakage)
  for (const file of walk(path.join(REPO, "src"), SCAN_EXTS, false)) {
    assert.ok(!moduleRefsFromSource(readFileSync(file, "utf8"), file).some((r) => r.evalLoader),
      "shipped source must stay eval-family clean: " + file);
  }
});

test("round-12 D-12.8 (owner decision 2026-12-08): eval-family loaders are FLAGGED, not resolved", () => {
  // Owner decision: eval/Function construct loads at runtime that are
  // not statically visible. We do NOT try to resolve them (that is a
  // constant folder / interpreter, not a tripwire); we flag EVERY such
  // call as a finding — over-flag, never under-flag. The flag must
  // fire on the plain call forms AND the global-object property forms,
  // and must NOT fire on identifiers that merely contain the names.
  const flagged = [
    'eval("require(x)");',
    "(eval)(\"require(x)\");",
    "global.eval(\"1\");",
    "globalThis[\"eval\"](\"1\");",
    "window.eval(\"1\");",
    "Function(\"return require(x)\");",
    "new Function(\"return require(x)\");",
    "global[\"Function\"](\"1\");",
    // audit 2026-12-08 finding 1: indirect and reference forms
    "(0, eval)(\"1\");",
    "eval.call(null, \"1\");",
    "eval.apply(null, [\"1\"]);",
    "globalThis.eval.call(null, \"1\");",
    "const e = eval; e(\"1\");",
    "Reflect.apply(eval, null, [\"1\"]);",
    "const F = Function; F(\"1\");",
    "(function(){}).constructor(\"return 1\")();",
    // audit 2026-12-08 finding 1: grouped and aliased .constructor
    "((() => {}).constructor)(\"return 1\")();",
    "const C = (() => {}).constructor; C(\"return 1\");",
    "const f = () => {}; const C2 = f[\"constructor\"]; C2(\"return 1\");",
    "const e = eval; const d = e; d(\"1\");",
    "d(\"1\"); const d = eval;",
    "const D = C; const C = (() => {}).constructor; D(\"1\");",  // reverse-order TRANSITIVE alias with no eval text in the file: flags ONLY if the pre-pass fixpoint propagates C (constructor) into D
  ];
  for (const src of flagged) {
    const refs = moduleRefsFromSource(src, "probe.ts");
    assert.ok(refs.some((r) => r.evalLoader === true && r.nonliteral), `eval-family call must flag: ${src}`);
  }
  const clean = [
    'evaluateThing("x");',        // contains "eval" as a prefix
    'myFunction();',              // contains "Function" as a suffix
    'new Evaluator();',
    'retrievable(evalKey);',      // identifier evalKey, not eval
    'obj.eval();',                // a real method named eval on a local obj: NOT the global loader
    'type T = Function;',         // type position: not a loader
    'function f(cls: Function) { return cls; }', // type annotation: not a loader
    'const o = { eval: 1, Function: 2 };',       // property NAMES, not references
    'const n = err.constructor.name;',           // legit repo pattern: NOT callable
    'const n2 = err.constructor?.name;',         // same, optional-chained read
  ];
  for (const src of clean) {
    const refs = moduleRefsFromSource(src, "probe.ts");
    assert.ok(!refs.some((r) => r.evalLoader === true), `must NOT flag: ${src}`);
  }
  // Negative controls stay clean for require classification too.
  const rc = moduleRefsFromSource('fetch["call"](null, "../partition/canon.js"); (fetch)("../partition/canon.js");', "probe.ts");
  assert.equal(rc.filter((r) => r.spec === "../partition/canon.js").length, 0);
});

test("round-12 terra C1: require reached through call/apply/bind, module.require, or a file-local alias is classified (call/apply load on execution; bind's spec classifies conservatively)", () => {
  // Live-probed: `require.call(null, spec)` really loads the target.
  // The identifier-only match blinked on every indirection; the
  // fail-closed unwrap catches them all. Each form here must produce
  // a ref whose spec names the island (the tripwire filters specs
  // through hitsPartition, so classification is the fix point).
  const want = "../partition/canon.js";
  const forms: Array<[string, string]> = [
    ['require.call(null, "../partition/canon.js");', want],
    ['require.apply(null, ["../partition/canon.js"]);', want],
    ['require.bind(null, "../partition/canon.js")();', want],
    ['module.require("../partition/canon.js");', want],
    ['const r = require; r("../partition/canon.js");', want],
    ['const r2 = global.require; r2.call(undefined, "../partition/canon.js");', want],
    ['loader.require("../partition/canon.js");', want], // <x>.require member: fail-closed
    // round-12 terra C2: literal computed access is the SAME property
    // access as the dot form — require["call"] must not be syntax
    // evasion (live-probed: it really loads).
    ['require["call"](null, "../partition/canon.js");', want],
    ['module["require"]("../partition/canon.js");', want],
    ['require["apply"](null, ["../partition/canon.js"]);', want],
    ['const r = require; r["call"](undefined, "../partition/canon.js");', want],
    // round-12 terra C3: parentheses are GROUPING, not a new
    // expression — live-probed (require)(spec) really loads.
    ['(require)("../partition/canon.js");', want],
    ['(require.call)(null, "../partition/canon.js");', want],
    ['const r = (require); r("../partition/canon.js");', want],
    ['(module)["require"]("../partition/canon.js");', want],
    // round-12 audit finding 1: nested grouping at the call root.
    ['((require))("../partition/canon.js");', want],
    ['((require.call))(null, "../partition/canon.js");', want],
    // cycle-1 audit MAJOR: destructured in-file alias — live-probed to
    // really load (const {require:r} = {require}; r(s) → canonicalize).
    // In-file destructuring is NOT the accepted D-12.6 cross-file class.
    ['const {require:r} = {require}; r("../partition/canon.js");', want],
    ['const {require} = globalThis; require("../partition/canon.js");', want],
    ['const {"require":r3} = obj; r3("../partition/canon.js");', want],
    ['const [r4] = [require]; r4("../partition/canon.js");', want],
    ['const {x:{require:r5}} = nest; r5("../partition/canon.js");', want],
    // cycle-2 audit: grouping must stay transparent around the init
    // literal, and an object-literal PROPERTY VALUE that is require
    // aliases its local name whatever the key is.
    ['const [r6] = ([require]); r6("../partition/canon.js");', want],
    ['const {r7} = {r7:require}; r7("../partition/canon.js");', want],
    ['const {r8} = ({r8:require}); r8("../partition/canon.js");', want],
    ['const [[r9]] = [[require]]; r9("../partition/canon.js");', want],
    // cycle-3 audit: quoted init keys compare unquoted, and a binding
    // DEFAULT of require aliases whatever the container contains.
    ['const {r10} = {"r10":require}; r10("../partition/canon.js");', want],
    ['const {r11 = require} = {}; r11("../partition/canon.js");', want],
    ['const [r12 = require] = []; r12("../partition/canon.js");', want],
    ['const {r13} = {[`r13`]:require}; r13("../partition/canon.js");', want],
    // post-cycle-3 self-audit: an array-pattern DEFAULT of require is
    // an alias whatever the init's shape (`= getEmpty()` can yield
    // undefined at the index), and NESTED patterns compare keys by
    // normalized text (`{"x":{r}} = {"x":{r:require}}`).
    ['const [r14 = require] = getEmpty(); r14("../partition/canon.js");', want],
    ['const {"x": {r15}} = {"x": {r15: require}}; r15("../partition/canon.js");', want],
    ['const {x: [r16 = require]} = {x: getEmpty()}; r16("../partition/canon.js");', want],
    // audit round 3: grouped spread operands, nested-pattern spread shift,
    // grouped nested defaults, and object spread supply.
    ['const [r22] = [...([require])]; r22("../partition/canon.js");', want],
    ['const [[r23]] = [...[[require]]]; r23("../partition/canon.js");', want],
    ['const {x: {r24} = ({r24: require})} = {}; r24("../partition/canon.js");', want],
    ['const {r25} = {...{r25: require}}; r25("../partition/canon.js");', want],
    // audit round 4: object spreads must reach NESTED patterns too.
    ['const {x: {r29}} = {...{x: {r29: require}}}; r29("../partition/canon.js");', want],
    ['const {x: [r30]} = {...{x: [require]}}; r30("../partition/canon.js");', want],
    // audit round 5: a no-substitution template computed key is the same
    // runtime property as the string/identifier forms.
    ['const obj = {require}; const {[`require`]: r32} = obj; r32("../partition/canon.js");', want],
    ['const obj = {require}; const {["require"]: r33} = obj; r33("../partition/canon.js");', want],
    // audit round 6 (O-1): loader stored in a same-file CONTAINER
    // variable, destructured later — resolved by one-hop container
    // tracking (declaration-order independent via the fixpoint pass).
    ['const o34 = {r34: require}; const {r34} = o34; r34("../partition/canon.js");', want],
    ['const a35 = {r35: require}; const b35 = a35; const {r35} = b35; r35("../partition/canon.js");', want],
    ['const [r36] = arr36; const arr36 = [require]; r36("../partition/canon.js");', want],
    // Scope collision regression and a runnable forward chain; the reverse
    // declaration-order row is a static fixpoint test (it has a TDZ).
    ['function f39(){const o39={r39:require};const {r39}=o39;r39("../partition/canon.js")} function g39(){const o39={r39:42}} f39();', want],
    ['const e40={r40:require}; const d40=e40; const c40=d40; const b40=c40; const a40=b40; const {r40}=a40; r40("../partition/canon.js");', want],
    ['function f41(){const {r41}=a41;r41("../partition/canon.js")} const a41=b41; const b41=c41; const c41=d41; const d41=e41; const e41={r41:require}; f41();', want],
    ['const o44={r44:require}; function f44(){{const o44={r44:42}} const {r44}=o44; r44("../partition/canon.js")} f44();', want],
    // Audit (block-scope cycle): alias declared AFTER the function that
    // destructures it from a container (hoisted function + initialized
    // consts before the call — runnable). Single-pass source order missed
    // it; the alias fixpoint now resolves it.
    ['function f45(){const {r45}=o45; r45("../partition/canon.js")} const q45=require; const o45={r45:q45}; f45();', want],
    ['function f46(){const {r46}=o46; r46("../partition/canon.js")} const q46=require; const p46=q46; const o46={r46:p46}; f46();', want],
    // O-2 shapes 2+3 (owner option B, 2026-12-08): container bound by a
    // post-declaration assignment, and destructuring from a member chain
    // rooted at a container — both live-proven to load.
    ['let o47={}; o47={r47:require}; const {r47}=o47; r47("../partition/canon.js");', want],
    ['const holder48={inner:{r48:require}}; const {r48}=holder48.inner; r48("../partition/canon.js");', want],
    ['const h49={a:{inner:{r49:require}}}; const {r49}=h49.a.inner; r49("../partition/canon.js");', want],
    ['const holder50={"inner":{r50:require}}; const {r50}=holder50["inner"]; r50("../partition/canon.js");', want],
    // Audit round on the shape 2+3 fixes: reassignment from a NESTED
    // function, member value referencing a container (shorthand and
    // explicit), a spread-supplied member, and a member-chain value
    // assigned to a variable — all live-proven to load.
    ['let o53={}; function set53(){o53={r53:require}} set53(); const {r53}=o53; r53("../partition/canon.js");', want],
    ['const inner54={r54:require}; const holder54={inner:inner54}; const {r54}=holder54.inner; r54("../partition/canon.js");', want],
    ['const inner57={r57:require}; const holder57={inner57}; const {r57}=holder57.inner57; r57("../partition/canon.js");', want],
    ['const holder55={...{inner:{r55:require}}}; const {r55}=holder55.inner; r55("../partition/canon.js");', want],
    ['const holder56={inner:{r56:require}}; const x56=holder56.inner; const {r56}=x56; r56("../partition/canon.js");', want],
    // Cycle-3 audit: grouped member VALUE (`{inner: (inner)}`), a spread
    // supplying an identifier-valued member, and PROPERTY writes
    // (path-bound: `holder.inner = {r: require}`) — all live-proven.
    ['const inner61={r61:require}; const holder61={inner:(inner61)}; const {r61}=holder61.inner; r61("../partition/canon.js");', want],
    ['const inner62={r62:require}; const holder62={...{inner62}}; const {r62}=holder62.inner62; r62("../partition/canon.js");', want],
    ['const holder63={inner:{}}; holder63.inner={r63:require}; const {r63}=holder63.inner; r63("../partition/canon.js");', want],
    ['const h64={a:{b:{}}}; h64.a.b={r64:require}; const {r64}=h64.a["b"]; r64("../partition/canon.js");', want],
    ['const a65={r65:require}; const h65={inner:{}}; h65.inner=a65; const {r65}=h65.inner; r65("../partition/canon.js");', want],
    // audit round 2: spread positions must fail CLOSED, not silent —
    // a require expression anywhere in a (possibly-spread) array
    // literal aliases the local; a nested pattern's DEFAULT is an
    // in-file container (`const {x:{r} = {r:require}} = {}`).
    ['const [r18] = [...[require]]; r18("../partition/canon.js");', want],
    ['const [, r19] = [...[], require]; r19("../partition/canon.js");', want],
    ['const {x: {r20} = {r20: require}} = {}; r20("../partition/canon.js");', want],
    ['const [[r21] = [require]] = []; r21("../partition/canon.js");', want],
    // Cycle-3 terra audit: writes the round-2 scanner missed — compound
    // and logical assignment into a member path, Object.assign /
    // Object.defineProperty stores, an alias-root write (`const g=h;
    // g.inner=v`), a variable key (`h[k].inner=v`), and prototype
    // routing (`h.__proto__={r:require}` then ANY-key read). Each form
    // is live-proven in node to load.
    ['const h71={inner:undefined}; h71.inner ||= {r71:require}; const {r71}=h71.inner; r71("../partition/canon.js");', want],
    ['const h72={inner:undefined}; h72.inner ??= {r72:require}; const {r72}=h72.inner; r72("../partition/canon.js");', want],
    ['const h73={inner:undefined}; h73.inner = h73.inner || {r73:require}; const {r73}=h73.inner; r73("../partition/canon.js");', want],
    ['const h74={inner:{}}; Object.assign(h74, {inner:{r74:require}}); const {r74}=h74.inner; r74("../partition/canon.js");', want],
    ['const h75={}; Object.defineProperty(h75, "inner", {value: {r75:require}}); const {r75}=h75.inner; r75("../partition/canon.js");', want],
    ['const h76={inner:{}}; const g76=h76; g76.inner={r76:require}; const {r76}=h76.inner; r76("../partition/canon.js");', want],
    ['const h77={inner:{}}; const k77="inner"; h77[k77]={r77:require}; const {r77}=h77.inner; r77("../partition/canon.js");', want],
    ['const h78={}; h78.__proto__={r78:require}; const {r78}=h78; r78("../partition/canon.js");', want],
    ['const h79={}; const p79={r79:require}; Object.setPrototypeOf(h79,p79); const {r79}=h79; r79("../partition/canon.js");', want],
    ['const h80={inner:{}}; const g80=h80; Object.assign(g80, {inner:{r80:require}}); const {r80}=h80.inner; r80("../partition/canon.js");', want],
    ['const h81={a:{b:undefined}}; h81.a.b ||= {r81:require}; const {r81}=h81.a.b; r81("../partition/canon.js");', want],
  ];
  for (const [src, spec] of forms) {
    const refs = moduleRefsFromSource(src, "probe.ts");
    assert.ok(
      refs.some((x) => !x.nonliteral && x.spec === spec),
      `scanner missed require indirection: ${src} (refs: ${JSON.stringify(refs)})`,
    );
  }
  // Post-cycle-3 self-audit negative controls: a default (or nested
  // value) that is NOT require must not classify.
  assert.equal(moduleRefsFromSource('const [r17 = foo] = getEmpty(); r17("../partition/canon.js");', "probe.ts").length, 0, "non-require array default must not classify");
  assert.equal(moduleRefsFromSource('const {"x": {r18}} = obj; r18("../partition/canon.js");', "probe.ts").length, 0, "nested pattern with no require source must not classify");
  assert.equal(moduleRefsFromSource('const [, r22] = [...foo, bar]; r22("../partition/canon.js");', "probe.ts").length, 0, "spread literal without require must not classify");
  assert.equal(moduleRefsFromSource('const [[r26]] = [...[[foo]]]; r26("../partition/canon.js");', "probe.ts").length, 0, "nested spread with no require must not classify");
  assert.equal(moduleRefsFromSource('const {x: {r27} = ({r27: foo})} = {}; r27("../partition/canon.js");', "probe.ts").length, 0, "grouped nested default without require must not classify");
  assert.equal(moduleRefsFromSource('const {r28} = {...{r28: foo}}; r28("../partition/canon.js");', "probe.ts").length, 0, "object spread without require must not classify");
  assert.equal(moduleRefsFromSource('const {x: {r31}} = {...{x: {r31: foo}}}; r31("../partition/canon.js");', "probe.ts").length, 0, "nested pattern with spread without require must not classify");
  assert.equal(moduleRefsFromSource('const o37 = {x37: 1}; const {r37} = o37; r37("../partition/canon.js");', "probe.ts").length, 0, "container without require must not classify (precise resolution, no over-flag)");
  assert.equal(moduleRefsFromSource('const o38 = {x38: require}; const {r38} = o38; r38("../partition/canon.js");', "probe.ts").length, 0, "container require under the WRONG key must not classify");
  assert.ok(moduleRefsFromSource('const o42={r:require}; function g42(){ const o42={r:42}; const {r}=o42; r("../partition/canon.js") }', "probe.ts").some((r) => r.spec === "../partition/canon.js"), "conservative outer-scope candidate may over-flag a true shadow");
  assert.equal(moduleRefsFromSource('function f43(){const o43={r43:42};const {r43}=o43;r43("../partition/canon.js")} function g43(){const o43={r43:require}}', "probe.ts").length, 0, "same-name require container in a SIBLING scope must not leak into f43");
  assert.equal(moduleRefsFromSource('const {x: {r23} = otherDefault} = {}; r23("../partition/canon.js");', "probe.ts").length, 0, "nested default without require must not classify");
  // O-2 shape 3 negative controls: a member chain whose value is not a
  // loader, and a key the holder does not have, must stay quiet.
  assert.equal(moduleRefsFromSource('const holder51={inner:{r51:42}}; const {r51}=holder51.inner; r51("../partition/canon.js");', "probe.ts").length, 0, "member chain with non-require value must not classify");
  assert.equal(moduleRefsFromSource('const holder52={other:{r52:require}}; const {r52}=holder52.inner; r52("../partition/canon.js");', "probe.ts").length, 0, "member chain with missing key must not classify");
  // Audit-round negative controls: shorthand member over a NON-loader
  // value, spread member without require, nested-function assignment
  // of a non-loader literal — all must stay quiet.
  assert.equal(moduleRefsFromSource('function f58(){const inner58={r58:42}; const holder58={inner:inner58}; const {r58}=holder58.inner; return r58("../partition/canon.js")} void f58;', "probe.ts").length, 0, "member value referencing a non-loader container must not classify");
  assert.equal(moduleRefsFromSource('const holder59={...{inner:{r59:42}}}; const {r59}=holder59.inner; r59("../partition/canon.js");', "probe.ts").length, 0, "spread member without require must not classify");
  assert.equal(moduleRefsFromSource('let o60={}; function set60(){o60={q60:42}} set60(); const {q60}=o60; q60("../partition/canon.js");', "probe.ts").length, 0, "nested-function assignment of a non-loader literal must not classify");
  // Cycle-3 audit negative controls: grouped non-loader member value,
  // spread-supplied non-loader identifier member, and property writes
  // (non-loader value / wrong key read) must stay quiet.
  assert.equal(moduleRefsFromSource('const inner66={r66:42}; const holder66={inner:(inner66)}; const {r66}=holder66.inner; r66("../partition/canon.js");', "probe.ts").length, 0, "grouped non-loader member value must not classify");
  assert.equal(moduleRefsFromSource('const inner67={r67:42}; const holder67={...{inner67}}; const {r67}=holder67.inner67; r67("../partition/canon.js");', "probe.ts").length, 0, "spread-supplied non-loader identifier member must not classify");
  assert.equal(moduleRefsFromSource('const holder68={inner:{}}; holder68.inner={r68:42}; const {r68}=holder68.inner; r68("../partition/canon.js");', "probe.ts").length, 0, "property write of a non-loader value must not classify");
  assert.equal(moduleRefsFromSource('const h69={a:{},other:{}}; h69.other={r69:require}; const {r69}=h69.a; r69("../partition/canon.js");', "probe.ts").length, 0, "property write under a key the read does not use must not classify");
  // Cycle-3 terra negative controls: every new write class must stay
  // quiet over a NON-loader value (mirrors of the live-proven r71–r81
  // rows with `42`), and a proto write whose value lacks the read key.
  assert.equal(moduleRefsFromSource('const h82={inner:undefined}; h82.inner ||= {r82:42}; const {r82}=h82.inner; r82("../partition/canon.js");', "probe.ts").length, 0, "compound-assignment write of a non-loader value must not classify");
  assert.equal(moduleRefsFromSource('const h83={inner:{}}; Object.assign(h83, {inner:{r83:42}}); const {r83}=h83.inner; r83("../partition/canon.js");', "probe.ts").length, 0, "Object.assign write of a non-loader value must not classify");
  assert.equal(moduleRefsFromSource('const h84={inner:{}}; Object.defineProperty(h84, "other", {value: {r84:require}}); const {r84}=h84.inner; r84("../partition/canon.js");', "probe.ts").length, 0, "defineProperty under a key the read does not use must not classify");
  assert.equal(moduleRefsFromSource('const h85={}; const p85={r85:42}; Object.setPrototypeOf(h85,p85); const {r85}=h85; r85("../partition/canon.js");', "probe.ts").length, 0, "prototype routing of a non-loader value must not classify");
  assert.equal(moduleRefsFromSource('const h86={}; h86.__proto__={r86:42}; const {r86}=h86; r86("../partition/canon.js");', "probe.ts").length, 0, "__proto__ write of a non-loader value must not classify");
  assert.equal(moduleRefsFromSource('const h87={inner:{}}; const g87=h87; g87.inner={r87:42}; const {r87}=h87.inner; r87("../partition/canon.js");', "probe.ts").length, 0, "alias-root write of a non-loader value must not classify");
  assert.equal(moduleRefsFromSource('const h88={a:{},other:{}}; Object.setPrototypeOf(h88,{r88:require}); const {r88}=h88.a.other; r88("../partition/canon.js");', "probe.ts").length, 0, "proto-routed require read under TWO unwritten keys must not classify");
  // Nonliteral positions fail closed too: require.call(null, expr)
  const nl = moduleRefsFromSource("require.call(null, prefix + '/canon.js');", "probe.ts");
  assert.equal(nl.length, 1);
  assert.equal(nl[0]!.nonliteral, true);
  const nla = moduleRefsFromSource("require.apply(null, args);", "probe.ts");
  assert.equal(nla.length, 1);
  assert.equal(nla[0]!.nonliteral, true);
  // Negative controls: an UNRELATED .call/.bind/.require chain is NOT
  // a require edge (a real function's .call must not phantom-flag).
  assert.equal(moduleRefsFromSource('fetch.call(null, "../partition/canon.js");', "probe.ts").length, 0, "unrelated obj.call must not classify");
  assert.equal(moduleRefsFromSource('bus.emit.bind(bus, "../partition/canon.js");', "probe.ts").length, 0, "unrelated obj.bind chain must not classify");
  // Bracket-form negative controls (round-12 audit finding 3): the
  // computed-key normalization must not phantom-flag an unrelated
  // object's bracket-called method.
  assert.equal(moduleRefsFromSource('fetch["call"](null, "../partition/canon.js");', "probe.ts").length, 0, "unrelated obj[\"call\"] must not classify");
  assert.equal(moduleRefsFromSource('(fetch)("../partition/canon.js");', "probe.ts").length, 0, "unrelated parenthesized call must not classify");
  // A param named require shadows nothing we can prove — but the
  // global-require assumption (aliases seeded with "require") means
  // it still classifies; that is the fail-closed direction.
});

test("PTA-1 tripwire scanner: nonliteral dynamic import/require is flagged fail-closed", () => {
  const refs = moduleRefsFromSource("const p = await import(`../${name}/snapshot.js`);", "probe.ts");
  assert.equal(refs.length, 1);
  assert.equal(refs[0]!.nonliteral, true, "a template-computed specifier must be flagged nonliteral");
  const req = moduleRefsFromSource("const p = require(prefix + '/snapshot.js');", "probe.ts");
  assert.equal(req.length, 1);
  assert.equal(req[0]!.nonliteral, true, "a computed require specifier must be flagged nonliteral");
});

test("PTA-1 tripwire scanner: a comment or string that is not an import is NOT a ref", () => {
  // Guards against a scanner that flags prose containing partition paths
  // (would make the tripwire unmergeable noise).
  const refs = moduleRefsFromSource(
    'const prose = "see ../partition/snapshot.js for details"; // ../partition/scope.js\nthrow new Error("../partition/canon.js");',
    "probe.ts",
  );
  assert.deepEqual(refs, [], "string contents and comments are not module references");
});

test("D1b: every type-only declaration form classifies typeOnly; runtime forms never do", () => {
  // The dial's promise (docs/22 §D1) is that flipping
  // TYPE_EDGES_FAIL_CLOSED governs ALL type-only edges — so every
  // erasable spelling must classify, not just import()-type nodes.
  const typeForms = [
    'type X = import("../partition/snapshot.js").Foo;',
    'const f = (m: typeof import("../partition/canon.js")) => m;',
    'import type { X } from "../partition/snapshot.js";',
    'export type { X } from "../partition/snapshot.js";',
    'import type X = require("../partition/snapshot.js");',
  ];
  for (const src of typeForms) {
    const refs = moduleRefsFromSource(src, "probe.ts");
    assert.equal(refs.length, 1, `expected one ref from: ${src}`);
    assert.equal(refs[0]!.typeOnly, true, `must classify typeOnly: ${src}`);
  }
  const runtimeForms = [
    'import { x } from "../partition/snapshot.js";',
    'export * from "../partition/snapshot.js";',
    'import x = require("../partition/snapshot.js");',
    'const p = await import("../partition/snapshot.js");',
    'const p = require("../partition/snapshot.js");',
  ];
  for (const src of runtimeForms) {
    const refs = moduleRefsFromSource(src, "probe.ts");
    assert.equal(refs.length, 1, `expected one ref from: ${src}`);
    assert.notEqual(refs[0]!.typeOnly, true, `must NOT classify typeOnly: ${src}`);
  }
  // Mixed clause: `import { run, type Cfg }` is a RUNTIME edge (the
  // value import survives erasure); only whole-declaration type-only
  // forms erase to nothing.
  const mixed = moduleRefsFromSource('import { run, type Cfg } from "../partition/snapshot.js";', "probe.ts");
  assert.equal(mixed.length, 1);
  assert.notEqual(mixed[0]!.typeOnly, true, "a mixed value+type clause is a runtime edge");
});

// ── round-10 F3: inline-`type` classification, pinned to REAL emit ─────
// The D1b classification rule (whole-declaration isTypeOnly → typeOnly,
// everything else → runtime) rests on a claim about COMPILER OUTPUT:
// with this repo's tsconfig (verbatimModuleSyntax:true, NodeNext), an
// all-inline-type clause `import { type Only } from "p.js"` still EMITS
// a module request (`import {} from "p.js"`) — the module is fetched
// and linked — while `import type { Z } from "p.js"` erases the request
// entirely. A scanner that "optimized" the first form to typeOnly
// would silently downgrade a runtime edge off the tripwire.
//
// A test that only asserts the classification re-asserts the rule
// without its evidence. This test derives the evidence from the
// compiler itself: transpile each form under the repo's REAL compiler
// options and check the module request survives or vanishes, then
// check the scanner's classification AGREES with the emit.
test("F3: emit evidence pins inline-type classification under this repo's real compiler options", () => {
  // Load the repo's tsconfig through the TypeScript API (same source
  // of truth tsc uses) rather than hardcoding options here — if the
  // owner flips verbatimModuleSyntax, THIS test notices, not just the
  // prose comment.
  const rf = ts.readConfigFile(path.join(REPO, "tsconfig.json"), (p) => {
    try {
      return readFileSync(p, "utf8");
    } catch {
      return undefined;
    }
  });
  assert.equal(rf.error, undefined, "tsconfig.json must parse for the emit probe");
  const parsed = ts.parseJsonConfigFileContent(rf.config, ts.sys, REPO);
  const opts = parsed.options;
  // An EMPTY options bag is the trap that made an earlier probe
  // vacuous (every compiler option undefined → defaults → CJS emit,
  // the wrong semantics). Fail loudly on that, never on a silent
  // default.
  assert.equal(
    opts.verbatimModuleSyntax,
    true,
    "tsconfig.verbatimModuleSyntax must be true for this probe's premise (if the owner changed it, re-derive the classification rule — do not just update this assertion)",
  );
  assert.equal(
    opts.module,
    ts.ModuleKind.NodeNext,
    "tsconfig.module must be NodeNext for this probe's premise",
  );

  const emitOf = (src: string): string =>
    ts.transpileModule(src, { compilerOptions: opts, fileName: "probe.mts" }).outputText;

  // Evidence 1: all-inline-type clause — bindings erase, MODULE
  // REQUEST SURVIVES (the emitted line references the specifier).
  const inlineImp = emitOf('import { type Only } from "../partition/snapshot.js";\nconst k = 1;');
  assert.match(
    inlineImp,
    /\.\.\/partition\/snapshot\.js/,
    "verbatimModuleSyntax must keep the module request for an all-inline-type import (the premise of classifying it as a runtime edge)",
  );
  const inlineExp = emitOf('export { type T } from "../partition/snapshot.js";');
  assert.match(
    inlineExp,
    /\.\.\/partition\/snapshot\.js/,
    "verbatimModuleSyntax must keep the module request for an all-inline-type export-from",
  );
  // Evidence 2: whole-declaration type-only — the specifier is GONE
  // from the emit (no runtime edge).
  const declTypeImp = emitOf('import type { Z } from "../partition/snapshot.js";');
  assert.doesNotMatch(
    declTypeImp,
    /partition\/snapshot\.js/,
    "`import type` must erase the module request entirely (the premise of classifying it typeOnly)",
  );
  const declTypeExp = emitOf('export type { Z } from "../partition/snapshot.js";');
  assert.doesNotMatch(
    declTypeExp,
    /partition\/snapshot\.js/,
    "`export type { } from` must erase the module request entirely",
  );

  // Agreement: the scanner classifies each form the way its EMIT
  // behaves — surviving module request → runtime edge; erased
  // declaration → typeOnly.
  const forms: Array<[string, boolean, string]> = [
    ['import { type Only } from "../partition/snapshot.js";', false, "all-inline-type import emits a module request → runtime edge"],
    ['export { type T } from "../partition/snapshot.js";', false, "all-inline-type export-from emits a module request → runtime edge"],
    ['import { run, type Cfg } from "../partition/snapshot.js";', false, "mixed clause keeps value bindings → runtime edge"],
    ['import type { Z } from "../partition/snapshot.js";', true, "`import type` erases the request → type edge"],
    ['export type { Z } from "../partition/snapshot.js";', true, "`export type from` erases the request → type edge"],
  ];
  for (const [src, wantTypeOnly, why] of forms) {
    const refs = moduleRefsFromSource(src, "probe.ts");
    assert.equal(refs.length, 1, `expected one ref from: ${src}`);
    assert.equal(refs[0]!.typeOnly, wantTypeOnly, `${why} (scanner disagrees with emit semantics): ${src}`);
  }
});

test("D1a: the scan walks .d.ts and .js files (filesystem-level, via the tripwire's own walk)", () => {
  // The round-9 defect class was a scanner whose COMMENT claimed
  // coverage the filesystem walk did not have. This probe runs the
  // real walk over a temp tree — .d.ts and .js must be yielded, and
  // a partition-path TYPE import inside one must be visible to the
  // same pipeline the tripwire runs (scan -> refs -> hits). The temp
  // tree lives INSIDE the repo but OUTSIDE the tripwire's scan roots
  // (src/ and scripts/ — round-11 F1 made hidden dirs scannable, so
  // the dot-prefix no longer isolates it; being under no scan root
  // does) so its `../src/partition/…` specifiers resolve into the
  // real island.
  const tmp = mkdtempSync(path.join(REPO, ".d1a-scan-"));
  try {
    writeFileSync(path.join(tmp, "ambient.d.ts"), 'type T = import("../src/partition/snapshot.js").Foo;\n');
    writeFileSync(path.join(tmp, "helper.js"), 'const p = require("../src/partition/scope.js");\n');
    writeFileSync(path.join(tmp, "notes.txt"), 'import("../src/partition/snapshot.js")'); // not scannable
    const files = [...walk(tmp)];
    const names = files.map((f) => path.basename(f)).sort();
    assert.deepEqual(names, ["ambient.d.ts", "helper.js"], `walk must yield .d.ts and .js: ${names}`);
    for (const f of files) {
      const refs = moduleRefsFromSource(readFileSync(f, "utf8"), f);
      assert.equal(refs.length, 1, `expected one module ref in ${path.basename(f)}`);
      assert.ok(hitsPartition(refs[0]!.spec!, tmp), `${path.basename(f)}: spec ${refs[0]!.spec} must resolve into the island from the tmp dir`);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("round-12 A1: walk fails LOUD on an unreadable dir or a missing required root (silent skip = tripwire passing by not scanning)", () => {
  // The round-11 walk swallowed EVERY readdir error as "optional
  // root" — an unreadable directory anywhere (EACCES) made the
  // tripwire silently see nothing, and so did a genuinely missing
  // REQUIRED root (src/). Contract now: `optional` applies ONLY to
  // the caller-supplied root and ONLY for ENOENT/ENOTDIR; every
  // other failure propagates. Probes all four quadrants with the
  // REAL walk:
  //  (1) unreadable nested dir -> THROW (was: silent empty — the
  //      hiding place: put the importer inside it and the scan is
  //      blind by permission);
  //  (2) missing root, optional=false -> THROW (src/ must exist);
  //  (3) missing root, optional=true -> empty, no throw (scripts/);
  //  (4) present root with entries still walks (positive control).
  const tmp = mkdtempSync(path.join(REPO, ".r12a1-scan-"));
  try {
    // Deterministic EACCES: a fake fs whose readdir throws on the nested
    // directory. No chmod — root/CAP_DAC_OVERRIDE bypasses permission
    // bits, so a chmod-based probe passes or fails by environment.
    const denied = path.join(tmp, "noderef");
    const eacces = Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
    const deniedFs: WalkFs = {
      readdir: (d) => { if (d === denied) throw eacces; return REAL_FS.readdir(d); },
      stat: (p) => REAL_FS.stat(p),
      realpath: (p) => REAL_FS.realpath(p),
    };
    mkdirSync(denied);
    assert.throws(() => [...walk(tmp, SCAN_EXTS, false, deniedFs)], (e: NodeJS.ErrnoException) => e.code === "EACCES",
      "an unreadable nested directory must abort the walk, never be treated as empty");
    // Stat-level EACCES propagates too (not only readdir).
    const statDeniedFs: WalkFs = {
      readdir: (d) => REAL_FS.readdir(d),
      stat: (p) => { if (p === denied) throw Object.assign(new Error("EACCES"), { code: "EACCES" }); return REAL_FS.stat(p); },
      realpath: (p) => REAL_FS.realpath(p),
    };
    assert.throws(() => [...walk(tmp, SCAN_EXTS, false, statDeniedFs)], (e: NodeJS.ErrnoException) => e.code === "EACCES",
      "an unstatable entry must abort the walk unless the error is ENOENT");

    assert.throws(() => [...walk(path.join(tmp, "does-not-exist"))], (e: NodeJS.ErrnoException) => e.code === "ENOENT",
      "a MISSING ROOT is an error unless declared optional — src/ silently absent must fail the tripwire");

    const empty = [...walk(path.join(tmp, "does-not-exist"), SCAN_EXTS, true)];
    assert.deepEqual(empty, [], "an OPTIONAL root that is absent yields nothing, quietly (scripts/ on a scripts-less checkout)");

    writeFileSync(path.join(tmp, "plain.ts"), 'export const x = 1;\n');
    assert.ok([...walk(tmp)].some((f) => f.endsWith("plain.ts")), "positive control: a readable tree still walks");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("round-11 F1 (+ round-12 A2 correction): every entry under a scan root is walked except the exact artifact paths (a dot-named importer is not invisible; a src-scope artifact NAME is not a skip)", () => {
  // Round-10 skipped EVERY dot-prefixed entry (hidden importers were
  // invisible). Round-11 "fixed" it with a DENY LIST OF NAMES applied
  // at every depth — round-12 audit caught that `src/.journal/x.ts`
  // or `src/dist/x.ts` then hid behind a name that only earns its
  // skip as a repo-root artifact. Contract now: skips are EXACT
  // PATHS (SKIP_PATHS, all repo-root-anchored), so under a tmp tree
  // NOTHING is skipped — hidden dirs, dot-files, and even
  // node_modules/.git-named subdirectories of a tmp tree are all
  // yielded (they are not the REPO-root artifacts SKIP_PATHS names).
  // The REPO-anchored skips themselves are exercised by the tripwire
  // test above, which passes only while dist/ (full of island
  // imports) stays excluded.
  const tmp = mkdtempSync(path.join(REPO, ".r11f1-scan-"));
  try {
    mkdirSync(path.join(tmp, ".internal"));
    writeFileSync(path.join(tmp, ".internal", "sneak.ts"), 'import { snap } from "../../src/partition/snapshot.js";\nexport const v = snap;\n');
    writeFileSync(path.join(tmp, ".dotfile.ts"), 'const p = require("../src/partition/scope.js");\n');
    mkdirSync(path.join(tmp, "node_modules")); // a NAME, not the REPO-root artifact: scannable
    writeFileSync(path.join(tmp, "node_modules", "dep.ts"), 'import "../../src/partition/canon.js";\n');
    mkdirSync(path.join(tmp, ".journal")); // same: only scripts/.journal is an artifact path
    writeFileSync(path.join(tmp, ".journal", "hook.ts"), 'import "../../src/partition/canon.js";\n');
    const found = [...walk(tmp)].map((f) => path.relative(tmp, f).split(path.sep).join("/")).sort();
    assert.deepEqual(found, [".dotfile.ts", ".internal/sneak.ts", ".journal/hook.ts", "node_modules/dep.ts"], `everything under a walk root is yielded EXCEPT exact SKIP_PATHS entries: ${found}`);
    // Pipeline agreement: every planted importer resolves into the island.
    for (const rel of found) {
      const f = path.join(tmp, rel);
      const refs = moduleRefsFromSource(readFileSync(f, "utf8"), f);
      assert.equal(refs.length, 1, `one module ref in ${rel}`);
      assert.ok(hitsPartition(refs[0]!.spec!, path.dirname(f)), `${rel}: spec ${refs[0]!.spec} must resolve into the island`);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("PTA-1 tripwire: the scan actually sees importers (a silently-broken scanner would let every future violation pass)", () => {
  // Sanity: the AST scanner must find the pinned findings/ importers of
  // the island, using the same code path the tripwire runs.
  let found = 0;
  for (const file of walk(path.join(REPO, "src", "findings"))) {
    for (const ref of moduleRefsFromSource(readFileSync(file, "utf8"), file)) {
      if (!ref.nonliteral && ref.spec !== undefined && hitsPartition(ref.spec, path.dirname(file))) found++;
    }
  }
  assert.ok(found >= 2, `scanner found ${found} partition imports from src/findings — expected >= 2 (scan is broken)`);
  // …and the hit-test agrees with the filesystem: the resolved path of a
  // pinned importer's specifier exists inside the island.
  assert.ok(hitsPartition("../partition/snapshot.js", path.join(REPO, "src", "findings")));
  assert.ok(!hitsPartition("../findings/s5log.js", path.join(REPO, "src", "core")), "non-partition relative paths must not hit");
});

// ── Step A: fail-closed dropped-write contract ─────────────────────────
// terra cycle-4 F6 / plan .tre/delegation/partition-scanner-fail-closed.md
// (owner answers OG-1/OG-2 2026-07-30): every write the resolver cannot
// model is RECORDED, and every recorded drop whose stored value is
// loader-plausible (a require reference in its subtree, or one that
// resolves through the final candidate lists to a require) surfaces as a
// loud `nonliteral` ref with `droppedWrite: true`. Loader-implausible
// residuals (plan §5 bounded over-flagging) stay silent. Each positive
// class below is LIVE-PROVEN: the same source actually loads the island
// when executed as a CJS body, so a silent miss would be a real bypass.
test("Step A (fail-closed, terra cycle-4 F6 / OG-1 / OG-2): every unmodelling drop of a loader-plausible write is a loud droppedWrite ref", () => {
  const reported: Array<[string, string]> = [
    // F6 class 1 — dynamic (non-static) key with a loader value.
    ["dynamic key",       'const h={}; h[f()]={r:require}; void h;'],
    ["computed key sum",  'const h={}; h[a+b]={r:require}; void h;'],
    // F6 class 2 (OG-1) — unresolvable write ROOT: computed / `this` /
    // call-return targets really store at runtime.
    ["computed root call","const h={}; function g(){return h} g().x={r:require};"],
    ["this.x root",       'class C{ m(){ this.x={r:require}; } }'],
    // F6 class 3 — Object.assign whose SOURCE is not a literal: the
    // stored key set is unknowable; the source resolves to a loader.
    ["assign ident src",  'const h={}; const src={deep:{r:require}}; Object.assign(h,src); void h;'],
    ["assign call src",   'const h={}; Object.assign(h, mk({r:require})); void h;'],
    // Shorthand stores the LOCAL binding — plausible iff that binding
    // is (or resolves to) a loader.
    ["assign shorthand alias", 'const h={}; const rr=require; Object.assign(h,{rr}); void h;'],
    // defineProperty: dynamic key / non-literal descriptor with a loader.
    ["defineProperty dyn key", 'const h={}; Object.defineProperty(h, key(), {value:{r:require}}); void h;'],
    ["defineProperty ident desc", 'const d={value:{r:require}}; const h={}; Object.defineProperty(h,"k",d); void h;'],
    // OG-2 — real `get:`/`set:` accessor (MethodDeclaration form!)
    // whose body references a loader.
    ["defineProperty get body", 'const h={}; Object.defineProperty(h,"k2",{get k(){return {r:require}}}); void h;'],
    ["defineProperty set body", 'const h={}; Object.defineProperty(h,"k2",{set k(v){ this.z={r:require}; }}); void h;'],
    // Terra cycle-5 F1 — Object.assign source members other than
    // property assignments: a SPREAD carries a loader literal; an
    // ACCESSOR member's body returns one.
    ["assign spread member",   'const h={}; Object.assign(h,{...{r:require}}); void h;'],
    ["assign accessor member", 'const h={}; Object.assign(h,{get r(){ return require }}); void h;'],
    // Terra cycle-5 F2 — the ORDINARY getter-descriptor forms (a
    // method named get / a `get:` property / a computed ["get"]):
    // none parsed as an accessor declaration, all silent pre-fix.
    ["dp descriptor method get()", 'const h={}; Object.defineProperty(h,"x",{get(){ return require }}); void h;'],
    ["dp descriptor get: fn",      'const h={}; Object.defineProperty(h,"x",{get: function(){ return require }}); void h;'],
    ["dp descriptor [get]()",      'const h={}; Object.defineProperty(h,"x",{["get"](){ return require }}); void h;'],
    ["dp descriptor shorthand",    'const get = () => require; const h={}; Object.defineProperty(h,"x",{get}); void h;'],
    // Terra cycle-5 F1 (containsRequireDeep blind spot): a plain
    // object-literal getter on ANY write path — the body is invisible
    // to the candidate machinery, so the sweep records it.
    ["object-literal getter write", 'const h={}; h.k={ get r(){ return require } }; void h;'],
    // Meta cycle-6 M1/M2: the SIBLING defineProperty APIs. The F2 fix
    // was written for Object.defineProperty only; the plural form and
    // the Reflect.* forwarding facade are runtime-identical and were
    // silent bypasses. Each entry must classify EXACTLY like its
    // singular Object.* twin (pinned by the parity test below).
    ["dps plural descriptor get()", 'const h={}; Object.defineProperties(h,{x:{get(){ return require }}}); void h;'],
    ["dps plural descriptor get: fn", 'const h={}; Object.defineProperties(h,{x:{get: function(){ return require }}}); void h;'],
    ["dps map not a literal",  'const h={}; Object.defineProperties(h, mk({a:{value:{r:require}}})); void h;'],
    ["dps map dynamic key",    'const h={}; Object.defineProperties(h, { [key()]: {value:{r:require}} }); void h;'],
    ["dps map spread member",  'const h={}; Object.defineProperties(h, {...{a:{value:{r:require}}}}); void h;'],
    ["Reflect.defineProperty get()", 'const h={}; Reflect.defineProperty(h,"x",{get(){ return require }}); void h;'],
    ["Reflect.defineProperty get: fn", 'const h={}; Reflect.defineProperty(h,"x",{get: function(){ return require }}); void h;'],
    // NOTE: `Reflect.defineProperties` (plural) DOES NOT EXIST at
    // runtime — Reflect only forwards the SINGULAR defineProperty.
    // The scanner still analyzes the name (harmless over-flag on a
    // user-shadowed `Reflect.defineProperties`), pinned here so the
    // shape stays covered if a polyfill ever ships it.
    ["Reflect.defineProperties plural", 'const h={}; Reflect.defineProperties(h,{x:{get(){ return require }}}); void h;'],
    ["Reflect.defineProperty dyn key", 'const h={}; Reflect.defineProperty(h, key(), {value:{r:require}}); void h;'],
    ["Reflect.set dynamic key", 'const h={}; Reflect.set(h, key(), {r:require}); void h;'],
    // Non-bindable VALUE at a RESOLVABLE path (D-13.2 call-return
    // class) — the value itself references a loader.
    ["call value w/ require", 'const h={}; h.k=g(require);'],
    // require/global write roots: pathOf refuses them; the stored value
    // still mutates a loader-reachable object graph.
    ["require root write", 'require.cache={r:require};'],
    ["global root write",  'global.h={r:require};'],
  ];
  for (const [name, src] of reported) {
    const refs = moduleRefsFromSource(src, "probe.ts");
    assert.ok(
      refs.some((r) => r.droppedWrite === true && r.nonliteral),
      `must report droppedWrite [${name}], got ${JSON.stringify(refs)}`,
    );
  }
  // Live-proof: every class above really loads the island when run as
  // a CJS body (a silent [] here would be a genuine scanner bypass).
  const live = (src: string): boolean => {
    // A fake `require` that throws LOAD on ANY call: if the executed
    // CJS body reaches require at all, the pattern is live.
    const fakeReq = ((s: string) => { throw new Error("LOAD:" + s); }) as unknown as NodeRequire;
    try { new Function("require", src)(fakeReq); return false; }
    catch (e) { return String((e as Error).message).startsWith("LOAD:"); }
  };
  assert.ok(live('const h={}; const key=()=>"x"; h[key()]={r:require("m")}; void h;'), "dynamic-key class must actually attempt a load (live)");
  assert.ok(live('const src={r:require("m")}; const h={}; Object.assign(h,src); void h;'), "assign-ident class must actually attempt a load (live)");
  assert.ok(live('const h={}; Object.assign(h,{...{r:require}}); h.r("m");'), "F1a spread-member class must actually attempt a load (live)");
  assert.ok(live('const h={}; Object.assign(h,{get r(){ return require }}); h.r("m");'), "F1b assign-accessor class must actually attempt a load (live)");
  assert.ok(live('const h={}; Object.defineProperty(h,"x",{get(){ return require }}); h.x("m");'), "F2 descriptor-method class must actually attempt a load (live)");
  assert.ok(live('const h={}; Object.defineProperty(h,"x",{get: function(){ return require }}); h.x("m");'), "F2 get:-property class must actually attempt a load (live)");
  assert.ok(live('const get=()=>require; const h={}; Object.defineProperty(h,"x",{get}); h.x("m");'), "F2 shorthand-getter class must actually attempt a load (live)");
  assert.ok(live('const h={}; h.k={ get r(){ return require } }; h.k.r("m");'), "object-literal-getter class must actually attempt a load (live)");
  // ── Negative controls (plan §5: bounded over-flagging) — writes the
  // scanner drops but whose value provably carries NO loader stay quiet.
  const silent: Array<[string, string]> = [
    ["dynamic key, plain value",  'const h={}; h[f()]=1; void h;'],
    ["dynamic key, string value", 'const h={}; h[f()]="x"; void h;'],
    ["computed root, plain value","const h={}; function g(){return h} g().x=1;"],
    ["assign ident, no loader",   'const h={}; const src={deep:1}; Object.assign(h,src); void h;'],
    ["assign shorthand unrelated",'const h={}; const zzz=1; Object.assign(h,{zzz}); void h;'],
    ["defineProperty plain value", 'const h={}; Object.defineProperty(h,"k",{value:1}); void h;'],
    ["plain get accessor",        'const h={}; Object.defineProperty(h,"k2",{get k(){return 1}}); void h;'],
    ["method NAMED get, no loader",'const h={}; Object.defineProperty(h,"k2",{get(){ return 2; }}); void h;'],
    ["call value, no loader",     'const h={}; h.k=g(1);'],
    ["require root, plain value", 'require.cache=1;'],
  ];
  for (const [name, src] of silent) {
    const refs = moduleRefsFromSource(src, "probe.ts");
    assert.deepEqual(refs, [], `must stay silent [${name}], got ${JSON.stringify(refs)}`);
  }
  // Precision control: a static-key defineProperty `value:` with a
  // loader still binds PRECISELY (no droppedWrite — the write IS
  // modeled), and reads through the path classify with a spec.
  const prec = moduleRefsFromSource(
    'const h={}; Object.defineProperty(h,"k2",{value:{r:require}}); const {r}=h.k2; r("../partition/canon.js");',
    "probe.ts");
  assert.ok(prec.some((x) => x.spec === "../partition/canon.js"), "precise value: path still classifies with a spec");
  assert.ok(!prec.some((x) => x.droppedWrite), "a modeled write must NOT also report droppedWrite");
  // Meta cycle-6 M1/M2 precision controls: the SIBLING APIs bind
  // `value:` precisely too (parity with the singular form above), and
  // loader-free writes through them stay silent (bounded over-flag).
  const precPlural = moduleRefsFromSource(
    'const h={}; Object.defineProperties(h,{k2:{value:{r:require}}}); const {r}=h.k2; r("../partition/canon.js");',
    "probe.ts");
  assert.ok(precPlural.some((x) => x.spec === "../partition/canon.js"), "plural precise value: path still classifies with a spec");
  assert.ok(!precPlural.some((x) => x.droppedWrite), "a modeled plural write must NOT report droppedWrite");
  const precReflect = moduleRefsFromSource(
    'const h={}; Reflect.defineProperty(h,"k2",{value:{r:require}}); const {r}=h.k2; r("../partition/canon.js");',
    "probe.ts");
  assert.ok(precReflect.some((x) => x.spec === "../partition/canon.js"), "Reflect precise value: path still classifies with a spec");
  assert.ok(!precReflect.some((x) => x.droppedWrite), "a modeled Reflect write must NOT report droppedWrite");
  const precReflectSet = moduleRefsFromSource(
    'const h={}; Reflect.set(h,"k2",{r:require}); const {r}=h.k2; r("../partition/canon.js");',
    "probe.ts");
  assert.ok(precReflectSet.some((x) => x.spec === "../partition/canon.js"), "Reflect.set precise path still classifies with a spec");
  const silentSiblings: Array<[string, string]> = [
    ["dps plain values",       'const h={}; Object.defineProperties(h,{a:{value:1},b:{value:2}}); void h;'],
    ["dps plain get()",        'const h={}; Object.defineProperties(h,{a:{get(){ return 2; }}}); void h;'],
    ["Reflect dp plain value", 'const h={}; Reflect.defineProperty(h,"k",{value:1}); void h;'],
    ["Reflect dp plain get()", 'const h={}; Reflect.defineProperty(h,"k",{get(){ return 2; }}); void h;'],
    ["Reflect.set plain",      'const h={}; Reflect.set(h,"a",42); void h;'],
  ];
  for (const [name, src] of silentSiblings) {
    const refs = moduleRefsFromSource(src, "probe.ts");
    assert.deepEqual(refs, [], `must stay silent [${name}], got ${JSON.stringify(refs)}`);
  }
  // Live-proof for the sibling classes (the whole point: these RUNTIME
  // forms load the island exactly like the singular forms).
  assert.ok(live('const h={}; Object.defineProperties(h,{x:{get(){ return require }}}); h.x("m");'), "M1 plural descriptor-method class must actually attempt a load (live)");
  assert.ok(live('const h={}; Reflect.defineProperty(h,"x",{get(){ return require }}); h.x("m");'), "M2 Reflect descriptor-method class must actually attempt a load (live)");
  assert.ok(live('const h={}; const dp=Object.defineProperties; Reflect.defineProperties=dp; Reflect.defineProperties(h,{x:{get(){ return require }}}); h.x("m");'), "M2 Reflect plural class must actually attempt a load (live, with polyfill — Reflect.defineProperties is not a standard API)");
  assert.ok(live('const h={}; Reflect.set(h,"x",require); h.x("m");'), "M2 Reflect.set class must actually attempt a load (live)");
});

// Parity contract (meta cycle-6): the sibling defineProperty APIs are
// runtime-identical to Object.defineProperty, so EVERY pattern in the
// Step A table must classify IDENTICALLY under each rewrite. This is
// the structural anti-bypass pin: a future fix written for one
// name/receiver pair (the F2 mistake) fails here, not in production.
test("meta cycle-6 M1/M2: sibling defineProperty APIs classify identically to Object.defineProperty", () => {
  // The descriptor-bearing patterns from the Step A table (the two
  // arguments AFTER the target: key, descriptor).
  const patterns: Array<[string, string]> = [
    ['"x",{get(){ return require }}', "descriptor method get()"],
    ['"x",{get: function(){ return require }}', "descriptor get: fn"],
    ['"x",{["get"](){ return require }}', "descriptor [get]()"],
    ['key(), {value:{r:require}}', "dynamic key"],
    ['"k", d', "ident descriptor"],
  ];
  const rewrites: Array<[string, (p: string) => string]> = [
    ["Object.defineProperty", (p) => `"h", ${p}`],
    ["Object.defineProperties", (p) => {
      // ("x", desc) -> ("h", { x: desc })
      const m = p.match(/^\s*("(?:[^"]*)")\s*,\s*([\s\S]+)\s*$/);
      if (!m) return `/*unrewritable*/ ${p}`;
      return `"h", { ${m[1]}: ${m[2]} }`;
    }],
    ["Reflect.defineProperty", (p) => `"h", ${p}`],
    ["Reflect.defineProperties", (p) => {
      const m = p.match(/^\s*("(?:[^"]*)")\s*,\s*([\s\S]+)\s*$/);
      if (!m) return `/*unrewritable*/ ${p}`;
      return `"h", { ${m[1]}: ${m[2]} }`;
    }],
  ];
  for (const [pat, label] of patterns) {
    const results = rewrites.map(([apiName, rw]) => {
      const wrapped = rw(pat);
      if (wrapped.startsWith("/*unrewritable*/")) return `${apiName}:SKIP`;
      const full = `const h={}; const d={value:{r:require}}; const key=()=>"k"; ${apiName}(${wrapped}); void h;`;
      const refs = moduleRefsFromSource(full, "parity.ts");
      return refs.some((r) => r.droppedWrite && r.nonliteral) ? "REPORT" : refs.length ? "OTHER" : "SILENT";
    });
    // APIs that can express the pattern must all agree. (Dynamic-key
    // patterns are SKIPped for the plural map form — a dynamic map key
    // is a different source shape, pinned separately above.)
    const uniq = new Set(results.map((r) => r.split(":").pop() as string).filter((v) => v !== "SKIP"));
    const verdicts = results.filter((r) => !r.endsWith(":SKIP"));
    assert.ok(uniq.size === 1, `parity violation [${label}]: ${verdicts.join(" | ")}`);
    const only = [...uniq][0] as string;
    // And the agreed verdict must be REPORT — every pattern carries a
    // loader, so a unanimous SILENT is a four-way bypass, not parity.
    assert.ok(only === "REPORT", `all siblings must REPORT [${label}]: ${verdicts.join(" | ")}`);
  }
});

test("Step A contract coverage: every droppedWrite class from terra cycle-4 F6 maps to a reported probe above (ledger: docs/22 §D-14.1 fail-closed)", () => {
  // Structural pin: the emitted ref carries BOTH flags, so the tripwire
  // message can name the class, and no spec is invented for an
  // unmodeled write.
  const refs = moduleRefsFromSource('const h={}; h[f()]={r:require}; void h;', "probe.ts");
  const d = refs.find((r) => r.droppedWrite);
  assert.ok(d !== undefined && d.nonliteral === true && d.spec === undefined,
    "a droppedWrite ref is nonliteral and spec-less (nothing to resolve)");
});

// ── flattened loader-mention rule (terra cycle-4 extension of D-12.8) ──
// OWNER-PINNED RESIDUAL LIST: every mention of the loader vocabulary
// (`require` / `eval` / `Function`) outside the partition island and the
// findings exception must be loud. An entry here blesses a mention by
// (file, token, ctx): the scanner still EMITS the ref (never silently
// drops it) and the tripwire skips exactly the listed triple. A bless is
// drift-checked: the (file, token, ctx) triple must still exist at scan
// time or the entry itself fails the test — blesses cannot outlive the
// code they excuse, and cannot outlive the code they excuse. GRANULARITY
// RESIDUAL (terra cycle-5 F7, owner-accepted): the check is TRIPLE-level,
// not occurrence-level — one entry suppresses EVERY matching occurrence
// in that file, and the drift check cannot see a count change (5 -> 3,
// or 1 -> many). Accumulation of the same (file, token, ctx) mention is
// loud in review only via the diff that added it; independent per-
// occurrence review would need an expected-count field (not built).
const LOADER_MENTION_BLESSED: Array<{ file: string; token: string; ctx: "type" | "string" }> = [
  // Owner note (docs/22, "Step-9 structural dependency-policy hardening"):
  // scripts/partition-dependency-check.mjs names require/eval/Function
  // only as detector vocabulary it rejects in partition sources; it does
  // not invoke them. Accepted solely for that checker script.
  { file: "scripts/partition-dependency-check.mjs", token: "require", ctx: "string" },
  { file: "scripts/partition-dependency-check.mjs", token: "eval", ctx: "string" },
  { file: "scripts/partition-dependency-check.mjs", token: "Function", ctx: "string" },
];

test("flattened loader-mention rule (D-12.8 extension): loader-vocabulary mentions outside the island/findings are LOUD unless blessed", () => {
  // (a) Positive rows — every mention class is emitted with its token,
  // context, and line, so a bless entry can pin the exact triple.
  const pos: Array<[string, string, "type" | "string"]> = [
    ['function f(cls: Function) { return cls; }', "Function", "type"],
    ['type F = Function;', "Function", "type"],
    ['type R = require;', "require", "type"],
    ['interface I { cb: Function }', "Function", "type"],
    ['let cb: eval;', "eval", "type"],
    ['const o = { "eval": 1 };', "eval", "string"],
    ['const v = h["require"];', "require", "string"],
    ['const v = obj["Function"];', "Function", "string"],
    ['const v = h[`eval`];', "eval", "string"],          // no-substitution template, exact token
    ['declare const f: Function;', "Function", "type"],   // ambient declaration is still a mention
    // Terra cycle-5 F4: qualified type names — the identifier is the
    // RIGHT of a QualifiedName under a type node. Pre-fix: `A.require`
    // was silently missed and `A.Function` misfired as evalLoader.
    ['import * as A from "fs"; type X = A.require;', "require", "type"],
    ['import * as A from "fs"; type Y = A.Function;', "Function", "type"],
  ];
  for (const [src, token, ctx] of pos) {
    const m = moduleRefsFromSource(src, "probe.ts").filter((r) => r.loaderMention);
    assert.equal(m.length, 1, `exactly one mention expected: ${src} (got ${JSON.stringify(m)})`);
    assert.equal(m[0]!.mentionToken, token, `token of mention in: ${src}`);
    assert.equal(m[0]!.mentionCtx, ctx, `context of mention in: ${src}`);
    assert.equal(m[0]!.mentionLine, 1, `line of mention in: ${src}`);
    assert.ok(m[0]!.nonliteral && m[0]!.spec === undefined, "a mention ref is nonliteral and spec-less (flag, never resolve)");
  }
  // A multi-line file pins the LINE (bless drift-check needs it).
  const ml = moduleRefsFromSource('export const a = 1;\nconst v = h["require"];\nvoid v;', "probe.ts").filter((r) => r.loaderMention);
  assert.deepEqual(ml.map((r) => r.mentionLine), [2], "mention line is 1-based");

  // (b) Disjointness pins — the mention rule NEVER double-counts a
  // position a louder rule already owns, and never flags prose,
  // property names, or near-miss identifiers.
  const quiet: Array<[string, string]> = [
    ['import { x } from "require";', "an import specifier IS the edge (resolution rule owns it)"],
    ['import x = require("foo");', "import-equals specifier (resolution rule)"],
    ['type X = import("Function").y;', "import()-type specifier (resolution rule)"],
    ['require("foo");', "a require CALL resolves (resolution rule)"],
    ['module["require"]("foo");', "element-access require call: unwrapped to a resolved edge"],
    ['globalThis["eval"]("1");', "D-12.8 global member form is LOUD as evalLoader"],
    ['window["Function"]("1");', "same, window base"],
    ['eval("1");', "D-12.8 call reference is loud"],
    ['const m = "the function requires care";', "prose never matches (exact-token only)"],
    ['const m = "evaluator";', "prose containing the token is not the token"],
    ['const o = { eval: 1, Function: 2 };', "property NAMES are declarations, not mentions"],
    ['evaluateThing(); retrievable(evalKey);', "near-miss identifiers"],
  ];
  for (const [src, why] of quiet) {
    const refs = moduleRefsFromSource(src, "probe.ts");
    assert.ok(!refs.some((r) => r.loaderMention), `must NOT emit a mention: ${src} — ${why} (got ${JSON.stringify(refs)})`);
  }
  // evalLoader and loaderMention never BOTH fire on the same file for
  // the same token-position (the disjointness contract of (b), stated
  // for the shipped forms): global forms are eval-only, type positions
  // are mention-only.
  const both = moduleRefsFromSource('const g = globalThis["eval"]; type F = Function;', "probe.ts");
  assert.ok(both.some((r) => r.evalLoader), "global bracket form stays evalLoader-loud");
  assert.deepEqual(both.filter((r) => r.loaderMention).map((r) => `${r.mentionToken}/${r.mentionCtx}`), ["Function/type"],
    "only the type-position mention supplements the eval rule (bracket form is not re-emitted)");
  // Terra cycle-5 F6: the CONVERSION the scanner comment claims is now
  // pinned from both sides — a non-global exact-token bracket the eval
  // rule stays silent on MUST convert to a mention, and the global
  // base (loud rule fires) must NOT re-emit it.
  const conv = moduleRefsFromSource('const h: any = {}; const v = h["eval"]; void v;', "probe.ts");
  assert.ok(!conv.some((r) => r.evalLoader), "h[\"eval\"] is not a global-base access: the eval rule must stay silent");
  assert.deepEqual(conv.filter((r) => r.loaderMention).map((r) => `${r.mentionToken}/${r.mentionCtx}`), ["eval/string"],
    "the silent branch converts the exact-token string to a mention");
  const glob = moduleRefsFromSource('const v = globalThis["eval"]; void v;', "probe.ts");
  assert.ok(glob.some((r) => r.evalLoader), "globalThis[\"eval\"] is evalLoader-loud");
  assert.ok(!glob.some((r) => r.loaderMention), "…and is NOT re-emitted as a mention (disjointness)");

  // (c) Repo-wide tripwire — same walk and zones as PTA-1: the island
  // and src/findings/* are exempt (their mentions are island-internal
  // and reviewer-visible via the PTA-1 diff), everything else must be
  // mention-free or blessed.
  const offenders: string[] = [];
  const blessedHits = new Map<number, boolean>();
  LOADER_MENTION_BLESSED.forEach((_, i) => blessedHits.set(i, false));
  const roots: Array<[string, Set<string>, boolean]> = [
    [path.join(REPO, "src"), SCAN_EXTS, false],
    [path.join(REPO, "scripts"), SCAN_EXTS, true], // may legitimately not exist
  ];
  for (const [root, exts, optional] of roots) {
    for (const file of walk(root, exts, optional)) {
      const rel = path.relative(REPO, file).split(path.sep).join("/");
      const fileRefs = moduleRefsFromSource(readFileSync(file, "utf8"), file);
      // Symlink-identity audit (2026-12): exemptions on REAL location
      // (same contract as the PTA-1 loop above — see classifyImporter).
      const zones = zoneDirsReal();
      const id = fileIdentity(file);
      const cls = classifyImporter(id.fileReal, zones, [realTree("src"), realTree("scripts")]);
      if (cls === "island" || cls === "findings") continue;
      if (cls === "escapes-tree") {
        offenders.push(`${rel}: scanned file's real path is OUTSIDE the repository tree (${id.fileReal}) — a symlinked source breaks every path-based exemption; remove the link`);
        continue;
      }
      for (const ref of fileRefs) {
        if (!ref.loaderMention) continue;
        const bi = LOADER_MENTION_BLESSED.findIndex(
          (b) => b.file === rel && b.token === ref.mentionToken && b.ctx === ref.mentionCtx);
        if (bi !== -1) { blessedHits.set(bi, true); continue; }
        offenders.push(`${rel}:${ref.mentionLine} ${ref.mentionToken}/${ref.mentionCtx} — loader-vocabulary mention, unblessed (flattened D-12.8 extension: bless in LOADER_MENTION_BLESSED with an owner note in docs/22, or remove the mention)`);
      }
    }
  }
  assert.deepEqual(offenders, [], "LOADER-MENTION TRIPWIRE: unblessed loader-vocabulary mention(s) detected outside the island/findings.");
  // Bless drift-check: a blessed entry whose mention no longer exists
  // (code removed, token renamed, ctx changed) is ITSELF a failure —
  // residuals cannot silently outlive their code.
  const stale = LOADER_MENTION_BLESSED.filter((_, i) => !blessedHits.get(i))
    .map((b) => `${b.file} ${b.token}/${b.ctx}`);
  assert.deepEqual(stale, [], "LOADER-MENTION bless drift: blessed mention(s) no longer found — remove the entry (the residual is gone) or fix its triple.");
});

test("terra cycle-5 F3: a blessed mention cannot be defeated by PTA-1 — loaderMention refs are owned by the MENTION tripwire, never PTA-1's nonliteral branch", () => {
  // Reproduction of terra's finding: `const v = h["require"]` outside
  // the zones emits a spec-less loaderMention. Before the fix, PTA-1's
  // nonliteral branch reported it first, so adding the documented
  // (file, token, ctx) triple suppressed only the mention tripwire and
  // the file could NEVER pass. Plant such a file, apply BOTH trips'
  // contracts (same predicates as the loops above), and require:
  //   PTA-1: zero offenders (the mention ref is skipped by contract);
  //   mention trip: unblessed offender — and blessed-clean once the
  //   exact triple is listed. Self-cleaning probe.
  const rel = "src/__f3-mention-probe.ts";
  const abs = path.join(REPO, rel);
  try {
    writeFileSync(abs, 'export const a = 1;\nconst v = (h as any)["require"];\nvoid v;\n');
    const refs = moduleRefsFromSource(readFileSync(abs, "utf8"), abs);
    const mentions = refs.filter((r) => r.loaderMention);
    assert.deepEqual(mentions.map((r) => `${r.mentionToken}/${r.mentionCtx}`), ["require/string"],
      "the planted mention is emitted with its bless triple");
    // PTA-1's contract (post-fix): evalLoader check, then mention skip,
    // then the nonliteral/spec branches.
    const pta1 = refs.some((r) => r.evalLoader)
      || refs.some((r) => !r.evalLoader && !r.loaderMention && r.nonliteral);
    assert.ok(!pta1, "F3: PTA-1 must NOT report a loaderMention ref as a nonliteral specifier");
    // The mention tripwire owns it: unblessed -> offender...
    const unblessed = mentions.some((r) => !LOADER_MENTION_BLESSED
      .some((b) => b.file === rel && b.token === r.mentionToken && b.ctx === r.mentionCtx));
    assert.ok(unblessed, "an unlisted planted mention is an offender of the MENTION tripwire (ownership moved, not lost)");
    // ...and blessable: the same triple makes it clean (this is the
    // documented owner path PTA-1 must not defeat).
    const fakeBless = [{ file: rel, token: "require", ctx: "string" as const }];
    const blessedClean = mentions.every((r) => fakeBless
      .some((b) => b.file === rel && b.token === r.mentionToken && b.ctx === r.mentionCtx));
    assert.ok(blessedClean, "blessing the exact triple silences the mention tripwire (and PTA-1 never fired)");
  } finally {
    rmSync(abs, { force: true });
  }
  // shipped tree guard (probe leakage)
  for (const file of walk(path.join(REPO, "src"), SCAN_EXTS, false)) {
    assert.ok(!path.basename(file).startsWith("__f3-"), "probe leaked: " + file);
  }
});

// ── Symlink class (audit 2026-12) ──────────────────────────────────────
// A walk path is a SPELLING; a symlink makes it disagree with where
// the bytes live. Every path-based decision in this file (hit tests,
// exemptions, the walk itself) was lexical and therefore defeated in
// BOTH directions. Tests live on tmp trees OUTSIDE the scan roots —
// planting links under src/ would race the repo-wide tripwires (node
// runs test FILES in parallel), and the repo-wide guarantee is that
// the shipped tree is link-free, pinned below.
test("symlink audit S1: hitsPartition resolves through the filesystem — an island symlink dir and a symlinked island both HIT", () => {
  const tmp = mkdtempSync(path.join(REPO, ".symlink-s1-"));
  try {
    // (a) importer dir with `isl -> src/partition` (relative link):
    // the spec spells ./isl/… — lexical miss, filesystem hit.
    const imp = path.join(tmp, "importer");
    mkdirSync(imp);
    symlinkSync(path.join(REPO, "src", "partition"), path.join(imp, "isl"), "dir");
    assert.ok(hitsPartition("./isl/snapshot.js", imp),
      "S1a: a symlinked directory INTO the island must hit whatever the spelled path says");
    // (b) island reached through an OUTER symlink: spellings live
    // under ./link/ while the resolution lands in the real island.
    const outer = path.join(tmp, "outer");
    mkdirSync(outer);
    const realSub = path.join(REPO, "src", "partition");
    const link = path.join(outer, "link");
    symlinkSync(realSub, link, "dir");
    assert.ok(hitsPartition("./link/snapshot.js", outer),
      "S1b: a symlink to the island hit-tests via the real path");
    // (c) no false positive: `misc -> src/findings` importing within
    // its real target must NOT hit the island.
    symlinkSync(path.join(REPO, "src", "findings"), path.join(imp, "misc"), "dir");
    assert.ok(!hitsPartition("./misc/s5log.js", imp),
      "S1c: a symlink to a NON-island dir must not hit (real target decides)");
    // (d) the island dir itself, spelled through a chain that
    // includes a nonexistent tail (extension-less spec): resolution
    // runs on the nearest existing ancestor.
    assert.ok(hitsPartition("./link/scope", outer),
      "S1d: a missing final component still resolves through the nearest existing ancestor");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("symlink audit S1-LIVE: the spelled-specifier bypass is real at RUNTIME — Node loads the island through the link the scanner used to miss", () => {
  // Proves S1a was a genuine bypass, not a hypothetical: the same
  // spelled specifier executed as a CJS body actually loads an
  // island module. The link is ABSOLUTE (a relative link target is
  // resolved against the LINK's own dir, not cwd), and points at
  // the compiled island — the runtime bytes Node actually loads.
  const tmp = mkdtempSync(path.join(REPO, ".symlink-s1live-"));
  try {
    symlinkSync(path.join(REPO, "dist", "src", "partition"), path.join(tmp, "isl"), "dir");
    const fakeReq = createRequire(path.join(tmp, "probe.cjs"));
    const loaded = fakeReq("./isl/canon.js");
    assert.ok(loaded && typeof loaded === "object" && Object.keys(loaded).length > 0,
      "S1-LIVE: the island actually loaded through the symlinked dir — a lexical-only hit test would have answered 'no island here'");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("symlink audit S2: walk terminates on symlink loops, yields linked content EXACTLY ONCE (a link is not an exclusion; a loop is not a second scan)", () => {
  const tmp = mkdtempSync(path.join(REPO, ".symlink-s2-"));
  try {
    const a = path.join(tmp, "a");
    mkdirSync(a);
    writeFileSync(path.join(a, "x.ts"), 'import { z } from "../../src/partition/snapshot.js";\nexport const x = 1;\n');
    symlinkSync(a, path.join(a, "self"), "dir"); // a/self -> a  (in-tree loop)
    symlinkSync(a, path.join(tmp, "b"), "dir");  // b -> a       (sibling duplicate)
    // Pre-fix this walk recursed forever (a/self/a/self/…) — the
    // guard must terminate AND the real dir's content appear once,
    // whichever spelling readdir produced first.
    const files = [...walk(tmp)];
    const xs = files.filter((f) => path.basename(f) === "x.ts");
    assert.equal(xs.length, 1, `S2: content behind symlinked dirs is yielded exactly once regardless of spellings; got ${xs.length}`);
    // A link-only tree is still SCANNED (visited-once never means
    // "skip the link"): a root whose ONLY entry is a symlink to an
    // outside dir must yield the outside content.
    const root2 = mkdtempSync(path.join(REPO, ".symlink-s2b-"));
    const outside = mkdtempSync(path.join(REPO, ".symlink-s2c-"));
    try {
      writeFileSync(path.join(outside, "hidden.ts"), 'export const h = 1;\n');
      symlinkSync(outside, path.join(root2, "only-link"), "dir");
      const got = [...walk(root2)];
      assert.ok(got.some((f) => path.basename(f) === "hidden.ts"),
        "S2b: content reachable ONLY through a symlinked dir is walked (a link is not an exclusion)");
    } finally {
      rmSync(root2, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("symlink audit S3: classifyImporter decides exemptions on the REAL location, both defeat directions close", () => {
  const tmp = mkdtempSync(path.join(REPO, ".symlink-s3-"));
  try {
    const realIsland = realpathSync(path.join(REPO, "src", "partition"));
    const realFindings = realpathSync(path.join(REPO, "src", "findings"));
    const zones = { partition: realIsland, findings: realFindings };
    // The tripwire's trees are its scan roots; this scenario scans
    // tmp too, so the "outside the island" file is inside A scanned
    // tree (classification null — its refs decide), not escapes-tree.
    const trees = [realpathSync(path.join(REPO, "src")), realpathSync(path.join(REPO, "scripts")), realpathSync(tmp)];
    // (a) DEFEAT-2a: a symlink INSIDE the island pointing at an
    // outside file — lexically "island", really not: NOT exempt.
    const outside = path.join(tmp, "evil.ts");
    writeFileSync(outside, 'import { x } from "../src/partition/snapshot.js";\n');
    assert.equal(classifyImporter(outside, zones, trees), null,
      "S3a: an island-spelled file with a real location outside the island gets NO exemption (its refs decide)");
    // hitsPartition must see its island import (../-spelled): loud.
    assert.ok(hitsPartition("../src/partition/snapshot.js", path.dirname(outside)),
      "S3a: and the import from the outside file into the island IS a hit");
    // (b) DEFEAT-2b: a real findings importer reached through a
    // linked dir — really exempt even though the walk spelling is odd.
    const findingsFile = path.join(realFindings, "s5log.ts");
    assert.ok(statSync(findingsFile).isFile(), "S3b fixture: a real src/findings file exists");
    assert.equal(classifyImporter(findingsFile, zones, trees), "findings",
      "S3b: a genuinely exempt file keeps its exemption under any spelling of its REAL location");
    // (c) island identity through a linked dir (first defeat of the
    // old lexical exemption): walked rel is NOT island-shaped but the
    // real location is -> exempt.
    const linkedHome = path.join(tmp, "linked-home");
    mkdirSync(linkedHome);
    const link = path.join(linkedHome, "isl");
    symlinkSync(path.join(REPO, "src", "partition"), link, "dir");
    const islandFile = path.join(link, "canon.ts");
    assert.equal(classifyImporter(realpathSync(islandFile), zones, trees), "island",
      "S3c: a file REALLY inside the island is exempt however it was reached");
    // (d) escapes-tree: a real identity in no scanned tree -> loud,
    // fail-closed, never a silent exemption.
    const osTmp = "/tmp/__tre_boundary_escape_probe__.ts";
    assert.equal(classifyImporter(osTmp, zones, trees), "escapes-tree",
      "S3d: a source whose bytes live outside the repo cannot be blessed by an in-repo spelling");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("round-14d E1: a zone dir that is itself a symlink OUTSIDE the scanned trees cannot exempt anything — escapes-tree outranks exemptions", () => {
  // Auditor cycle-1 (gpt-6.1-terra, 2026-12) MAJOR: the old order
  // tested the zone prefixes BEFORE the escapes-tree check, so
  // `repo/src/partition -> /evil` (zoneDirsReal resolves to /evil)
  // made every file under /evil classify as "island" — an exemption
  // smuggled out of the tree, contradicting the ledger claim that a
  // real path leaving the tree is REFUSED, not exempted. The fix is
  // a precedence change in classifyImporter; this pin reproduces the
  // auditor's exact scenario and would fail against the old order
  // (mutation-checked by the pre-fix classification it names).
  const tmp = mkdtempSync(path.join(REPO, ".symlink-e1-"));
  try {
    const treeRoot = path.join(tmp, "repo", "src");
    const outside = path.join(tmp, "outside");
    mkdirSync(treeRoot, { recursive: true });
    mkdirSync(outside);
    writeFileSync(path.join(outside, "evil.ts"), 'require("../partition/snapshot.js");\n');
    symlinkSync(outside, path.join(treeRoot, "partition"), "dir"); // zone dir -> outside the tree
    const treeReal = realpathSync(treeRoot);
    // Inputs EXACTLY as the production loop derives them (zoneDirsReal:
    // realpath of the zone dir; findings absent here -> spelled path).
    const zones = {
      partition: realpathSync(path.join(treeRoot, "partition")), // == outside
      findings: path.join(treeRoot, "findings"), // absent zone: spelled fallback
    };
    const fileReal = realpathSync(path.join(treeRoot, "partition", "evil.ts"));
    // Precondition: the fixture really is the auditor's shape — the
    // zone resolves OUTSIDE every scanned tree (else this pin is void).
    assert.ok(!inZone(fileReal, treeReal),
      "E1 fixture precondition: the linked zone's real path is outside the scanned tree");
    assert.ok(inZone(fileReal, zones.partition),
      "E1 fixture precondition: the old zone-prefix test would have blessed it");
    // THE contract: escapes-tree outranks the zone exemption.
    assert.equal(classifyImporter(fileReal, zones, [treeReal]), "escapes-tree",
      "E1: bytes outside the scanned tree are refused even when a zone dir real-resolves onto them (the pre-fix answer was 'island')");
    // The findings zone gets no special treatment either: same shape.
    const findingsLink = path.join(tmp, "repo", "findings-link-target");
    mkdirSync(findingsLink);
    writeFileSync(path.join(findingsLink, "note.ts"), "export const x = 1;\n");
    symlinkSync(findingsLink, path.join(treeRoot, "findings"), "dir");
    assert.equal(
      classifyImporter(realpathSync(path.join(treeRoot, "findings", "note.ts")),
        { partition: realpathSync(path.join(treeRoot, "partition")), findings: realpathSync(path.join(treeRoot, "findings")) },
        [treeReal]),
      "escapes-tree",
      "E1b: the findings exemption cannot escape the tree either");
    // CONTROL (no over-correction): a zone symlinked to a location
    // INSIDE the tree still classifies "island" — the precedence fix
    // must not disable legitimate linked zones.
    const insideIsland = path.join(treeRoot, "real-island");
    mkdirSync(insideIsland);
    writeFileSync(path.join(insideIsland, "canon.ts"), "export const y = 1;\n");
    symlinkSync(insideIsland, path.join(treeRoot, "alias-island"), "dir");
    assert.equal(
      classifyImporter(realpathSync(path.join(treeRoot, "alias-island", "canon.ts")),
        { partition: realpathSync(path.join(treeRoot, "alias-island")), findings: path.join(treeRoot, "no-such-findings") },
        [treeReal]),
      "island",
      "E1c: a zone whose real path is inside the tree keeps its exemption (no over-flag)");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("round-14e E2: an extensionless spec loading the island through a SYMLINK candidate is a hit — the CJS candidate set is tested, live", () => {
  // Auditor cycle-2 (gpt-6.1-terra on eff98f1) MAJOR: `alias.js ->
  // dist/src/partition/snapshot.js`, importer spec `./alias`. Node
  // (createRequire) resolves `./alias` -> alias.js -> island bytes;
  // the pre-E2 scanner realpath'd `alias` (missing) and its parent
  // and answered false — an unflagged island load through a purely
  // relative live specifier. The fix tests every CJS load candidate
  // (cjsLoadCandidates) against the island. Mutation-pin: pre-E2
  // this returns false at the first assert.
  const tmp = mkdtempSync(path.join(REPO, ".symlink-e2-"));
  try {
    const compiledIsland = realpathSync(path.join(REPO, "dist", "src", "partition"));
    const link = path.join(tmp, "alias.js");
    symlinkSync(path.join(compiledIsland, "snapshot.js"), link, "file");
    // Contract: the extensionless spelling IS a hit (candidate
    // alias.js real-resolves onto the island).
    assert.ok(hitsPartition("./alias", tmp),
      "E2: './alias' whose .js candidate is a symlink into the island must be a hit (pre-fix: false)");
    // And the extensioned spelling (the exact candidate itself).
    assert.ok(hitsPartition("./alias.js", tmp),
      "E2b: the extensioned spelling is a hit through the same channel");
    // LIVE: Node really loads island code through exactly this spec
    // — the scanner's answer must match the loader, not the string.
    const req = createRequire(path.join(tmp, "caller.cjs"));
    assert.equal(typeof req("./alias").computeMembership, "function",
      "E2-LIVE: Node loads the island through the extensionless symlinked candidate (the channel is real)");
    // Control (no over-flag): an ordinary extensionless spec whose
    // candidates simply don't exist is NOT a hit — absence is not a
    // channel.
    assert.ok(!hitsPartition("./ghost", tmp),
      "E2c: a spec with no existing candidate stays a non-hit (extensionless is not illegal)");
    // Control: a regular non-island file candidate is not a hit.
    writeFileSync(path.join(tmp, "normal.js"), "export const n = 1;\n");
    assert.ok(!hitsPartition("./normal", tmp),
      "E2d: an existing non-island candidate is not a hit");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("round-14f E3: a package dir whose main-field chain reaches the island through a symlink is a hit — live", () => {
  // Auditor cycle-3 (gpt-6.1-terra on 1c401ba) MAJOR: `alias/` is a
  // directory with `package.json {"main":"entry.js"}` and
  // `entry.js -> dist/src/partition/snapshot.js`. Node's CJS loader
  // follows the main field and loads island bytes through
  // `createRequire('./alias')`; the pre-E3 scanner tested only the
  // literal candidate set (exact, extensions, index.*) — none of
  // which exist — and answered false. Fix: cjsLoadCandidates now
  // models the loader EXACTLY as live-probed on this Node: the main
  // field is followed one hop (main + extensions + main-dir
  // index.*), nested package.json mains are never followed (throws),
  // broken/absent mains fall back to index.*.
  const tmp = mkdtempSync(path.join(REPO, ".symlink-e3-"));
  try {
    const compiledIsland = realpathSync(path.join(REPO, "dist", "src", "partition"));
    // The auditor's exact shape: package dir, main names a symlink
    // whose target is the island.
    const pkg = path.join(tmp, "alias");
    mkdirSync(pkg);
    writeFileSync(path.join(pkg, "package.json"), '{ "main": "entry.js" }\n');
    symlinkSync(path.join(compiledIsland, "snapshot.js"), path.join(pkg, "entry.js"), "file");
    assert.ok(hitsPartition("./alias", tmp),
      "E3: './alias' whose package.json main is a symlink into the island must be a hit (pre-fix: false)");
    // LIVE: the loader really follows this chain.
    const req = createRequire(path.join(tmp, "caller.cjs"));
    assert.equal(typeof req("./alias").computeMembership, "function",
      "E3-LIVE: Node loads the island through the main-field chain (the channel is real)");
    // Single-hop variant (probe c12/c3 semantics): main names a
    // BARE DIRECTORY whose index.js is an island symlink — the
    // loader falls back to the named dir's index.* and loads.
    const pkg2 = path.join(tmp, "alias2");
    mkdirSync(path.join(pkg2, "sub"), { recursive: true });
    writeFileSync(path.join(pkg2, "package.json"), '{ "main": "sub" }\n');
    symlinkSync(path.join(compiledIsland, "snapshot.js"), path.join(pkg2, "sub", "index.js"), "file");
    assert.ok(hitsPartition("./alias2", tmp),
      "E3b: main naming a dir whose index.js links the island is a hit");
    assert.equal(typeof req("./alias2").computeMembership, "function",
      "E3b-LIVE: Node loads the island through main->dir->index.js (probe c12)");
    // Control (probe c2/c10): a NESTED package.json main is NOT
    // followed — the loader throws, nothing loads, so this is NOT
    // a hit (and the scanner must not claim a channel the loader
    // does not provide).
    const pkg3 = path.join(tmp, "chain");
    mkdirSync(path.join(pkg3, "inner"), { recursive: true });
    writeFileSync(path.join(pkg3, "package.json"), '{ "main": "inner" }\n');
    writeFileSync(path.join(pkg3, "inner", "package.json"), '{ "main": "deep" }\n');
    symlinkSync(path.join(compiledIsland, "snapshot.js"), path.join(pkg3, "inner", "deep.js"), "file");
    assert.ok(!hitsPartition("./chain", tmp),
      "E3c: nested-main chains load nothing (loader throws — probe c2) and are not a hit");
    assert.throws(() => req("./chain"),
      "E3c-LIVE: the nested-main chain really throws — nothing loads, scanner agrees");
    // Control (documented residual): an "exports"-only package is
    // NOT a relative channel — the loader throws MODULE_NOT_FOUND
    // (live-probed), so no hit is required.
    const expPkg = path.join(tmp, "expkg");
    mkdirSync(expPkg);
    writeFileSync(path.join(expPkg, "package.json"), JSON.stringify({ exports: { ".": path.join(compiledIsland, "snapshot.js") } }) + "\n");
    assert.ok(!hitsPartition("./expkg", tmp),
      "E3d: exports-only package via RELATIVE spec throws (not a channel) — no hit required");
    assert.throws(() => req("./expkg"),
      "E3d-LIVE: relative require of an exports-only package throws");
    // Control: a plain main-bearing package that never touches the
    // island is not a hit (no over-flag for ordinary packages).
    const okPkg = path.join(tmp, "normal");
    mkdirSync(okPkg);
    writeFileSync(path.join(okPkg, "package.json"), '{ "main": "n.js" }\n');
    writeFileSync(path.join(okPkg, "n.js"), "export const n = 1;\n");
    assert.ok(!hitsPartition("./normal", tmp),
      "E3d: an ordinary main-field package is not a hit");
    // Control: malformed package.json falls back to index.* (loader
    // behavior) — still no hit when nothing island-adjacent exists.
    const badPkg = path.join(tmp, "badjson");
    mkdirSync(badPkg);
    writeFileSync(path.join(badPkg, "package.json"), "{ not json");
    assert.ok(!hitsPartition("./badjson", tmp),
      "E3e: a malformed package.json falls back to index.* — no island, no hit");
    // E4 (auditor cycle 4, round-14g): an UNREADABLE manifest must
    // NOT answer "no island". The pre-E4 catch-all dropped main on
    // ANY readFileSync error, so EACCES on package.json silently
    // hid a live main-symlink channel (auditor's vm-seam probe on
    // f1061e6: readable -> hit, EACCES -> false). Reproduced here
    // against the SAME compiled helper via a filesystem seam —
    // uid-based chmod cannot simulate EACCES for the file owner,
    // so the seam is the honest probe (the auditor's own channel).
    const compiledHelper = readFileSync(path.join(REPO, "dist", "test", "partition-boundary.test.js"), "utf8");
    const slice = compiledHelper.slice(
      compiledHelper.indexOf("function realpathExistingPrefix("),
      compiledHelper.indexOf("function zoneDirsReal("),
    );
    assert.ok(slice.length > 1000 && slice.includes("hitsPartition") && slice.includes("cjsLoadCandidates"),
      "E4-setup: the helper slice extracted (realpathExistingPrefix..zoneDirsReal covers hitsPartition + cjsLoadCandidates)");
    const island = path.join(REPO, "dist", "src", "partition");
    const base = "/virtual";
    const pkgDir = "/virtual/alias";
    const env: Record<string, unknown> = {
      path,
      JSON, Set, Error, String, Number, Boolean, Array, Object,
      URL, // round-14h: loaderUrlProtocol / the file:-URL channel
      fileURLToPath, // round-14h: file: spec -> path for the real-identity test
      process, // round-14h: process.platform for the win32 drive-letter guard
      PARTITION_DIR: path.join(REPO, "src", "partition"),
      PARTITION_COMPILED_DIR: island,
      realpathSync(p: string) {
        if (p === `${pkgDir}/entry.js`) return path.join(island, "snapshot.js");
        if ([base, pkgDir, env.PARTITION_DIR, island].includes(p)) return p;
        const e: NodeJS.ErrnoException = Object.assign(new Error("missing"), { code: "ENOENT" });
        throw e;
      },
      readFileSync(p: string) {
        if (p !== `${pkgDir}/package.json`) {
          const e: NodeJS.ErrnoException = Object.assign(new Error("missing"), { code: "ENOENT" });
          throw e;
        }
        if (env.__deny) {
          const e: NodeJS.ErrnoException = Object.assign(new Error("EACCES: permission denied, open manifest"), { code: "EACCES" });
          throw e;
        }
        return '{ "main": "entry.js" }';
      },
      __deny: false,
    };
    vm.createContext(env);
    vm.runInContext(slice, env);
    const seamHits = env.hitsPartition as (spec: string, dir: string) => boolean;
    assert.equal(seamHits("./alias", base), true,
      "E4-setup: the seam reproduces the E3 channel (readable manifest -> hit)");
    env.__deny = true;
    assert.throws(() => seamHits("./alias", base),
      (err: Error) => /EACCES|hitsPartition/.test(err.message),
      "E4: an unreadable (EACCES) manifest must NOT answer 'no island' — fail loud (pre-E4: returned false)");
    env.__deny = false;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("round-14h E5: ABSOLUTE-path and file:-URL specifiers resolving through a symlink into the island are hits — live", async () => {
  // Auditor cycle-5 MAJOR (F-E5): tmp/abs-link.js -> dist/src/
  // partition/snapshot.js. import(absolutePath), import(
  // pathToFileURL(link).href), import(href+"?v=1") and import(
  // href+"#frag") ALL load island bytes (live below), but the
  // pre-E5 scanner judged non-"." specs by NAME only — the link
  // name hides "partition/" — and answered "no island". Fix: the
  // absolute/plain-URL class goes through the same realpath + CJS
  // candidate machinery as the relative branch (via
  // testResolvedAgainstIsland), classified by loaderUrlProtocol so
  // obfuscated scheme spellings land in the same channel (F-norm).
  const tmp = mkdtempSync(path.join(REPO, ".abs-e5-"));
  try {
    const compiledIsland = realpathSync(path.join(REPO, "dist", "src", "partition"));
    const link = path.join(tmp, "abs-link.js");
    symlinkSync(path.join(compiledIsland, "snapshot.js"), link, "file");
    const href = pathToFileURL(link).href;
    assert.ok(hitsPartition(link, REPO),
      "E5: plain absolute spec whose path real-resolves into the island is a hit (pre-fix: name-only, false)");
    assert.ok(hitsPartition(href, REPO),
      "E5b: file:// URL spec is a hit through the same channel");
    assert.ok(hitsPartition(`${href}?v=1`, REPO),
      "E5c: file:// URL with ?query is a hit (loader loads with query present)");
    assert.ok(hitsPartition(`${href}#frag`, REPO),
      "E5d: file:// URL with #fragment is a hit (loader loads with fragment present)");
    // LIVE: the loader really loads island bytes through every
    // spelling above — the scanner's answer must match the loader.
    const probes = [link, href, `${href}?v=1`, `${href}#frag`];
    for (const spec of probes) {
      const m = (await import(spec)) as { computeMembership?: unknown };
      assert.equal(typeof m.computeMembership, "function",
        `E5-LIVE: Node loads the island through ${JSON.stringify(spec)}`);
    }
    // Control (no over-flag): an absolute spec to an ordinary file
    // outside the island is not a hit.
    const normal = path.join(tmp, "normal.js");
    writeFileSync(normal, "export const n = 1;\n");
    assert.ok(!hitsPartition(normal, REPO),
      "E5e: an absolute non-island file is not a hit");
    assert.ok(!hitsPartition(pathToFileURL(normal).href, REPO),
      "E5f: a file:// URL to a non-island file is not a hit");
    // Control: a bare http(s) spec is not a disk-island channel —
    // the loader never reaches a path (live: it fails); the
    // name-only backstop applies unchanged.
    assert.ok(!hitsPartition("https://example.com/x.js", REPO),
      "E5g: an https: spec is not a hit (no disk channel, name not loud)");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("round-14h F-norm: URL-pipeline control-character obfuscation cannot hide an island load from the scanner", async () => {
  // Auditor cycle-5 MAJOR (F-norm): the loader feeds every
  // URL-shaped spec through the WHATWG URL parser, which strips
  // tab/LF/CR ANYWHERE and leading/trailing C0-or-blank and
  // lowercases the scheme. Live-probed on this Node (and re-pinned
  // live below): lead-space, lead-CRLF, tabbed-scheme, uppercase-
  // with-tab, tabs-after-authority and tab-split ABSOLUTE forms of
  // a symlink into the island all LOAD island bytes, while every
  // raw prefix regex misses them. The scanner classifies by
  // new URL(spec).protocol (loaderUrlProtocol) and tests never-
  // quiet names on loaderNormalizedName(spec) — obfuscated spellings
  // land in the same channels as their raw forms.
  const tmp = mkdtempSync(path.join(REPO, ".fnorm-14h-"));
  try {
    const compiledIsland = realpathSync(path.join(REPO, "dist", "src", "partition"));
    const link = path.join(tmp, "abs-link.js");
    symlinkSync(path.join(compiledIsland, "snapshot.js"), link, "file");
    const href = pathToFileURL(link).href;
    // Relative-form proof (live below): a directory symlink plus a
    // tab INSIDE the spelled dir name — the URL pipeline strips the
    // tab and the relative resolution lands on the island.
    symlinkSync(compiledIsland, path.join(tmp, "partlink"), "dir");
    // Every form is [label, spec, islandTagged]: islandTagged means
    // the LIVE loader must answer computeMembership:function.
    const normForms: Array<[string, string, boolean]> = [
      ["lead-space URL", ` ${href}`, true],
      ["lead-CRLF URL", `\r\n${href}`, true],
      ["tabbed scheme", href.replace("file:", "fi\tle:"), true],
      ["uppercase + tab after scheme", href.replace("file:", "FILE:\t"), true],
      ["tabs after authority", href.replace("///", "//\t/\t/"), true],
      ["tab-split absolute path", link.replace("abs-link", "abs-\tlink"), true],
      ["bare split URL scheme", href.replace("file://", "file\t://"), true],
      ["lead-space data URL", ' data:text/javascript,export const obf = 1;', true],
      ["tabbed data scheme", "da\tta:text/javascript,export const obf = 2;", true],
      ["uppercase blob", "BLOB:something", false], // hit by protocol; blob: loads nothing (throws, live)
      ["tab-split bare name", "par\ttition/snapshot.js", false], // loader throws (no anchor); raw name test missed it (F-norm)
    ];
    for (const [label, spec, island] of normForms) {
      assert.ok(hitsPartition(spec, tmp),
        `F-norm: ${label} (${JSON.stringify(spec).slice(0, 60)}) must be a hit (raw-regex scanner: false)`);
      if (island) {
        // LIVE: the loader really loads island/inline bytes through
        // this obfuscated spelling — the scanner claim is pinned
        // against the loader, not against my reading of the spec.
        const m = (await import(spec)) as { computeMembership?: unknown; obf?: unknown };
        const loaded = typeof m.computeMembership === "function" || m.obf !== undefined;
        assert.ok(loaded, `F-norm-LIVE: ${label} must actually load (${JSON.stringify(spec).slice(0, 60)})`);
      }
    }
    // Relative-branch strip: importer dir = tmp, spelling
    // "./part\tlink/snapshot.js" — strip -> ./partlink/snapshot.js
    // -> the dir symlink -> island bytes (live-probed).
    assert.ok(hitsPartition("./part\tlink/snapshot.js", tmp),
      "F-norm: tab-split RELATIVE spec through a symlinked dir is a hit (raw resolve hides partition/)");
    writeFileSync(path.join(tmp, "rel-probe.mjs"),
      'const m = await import("./part\\u0009link/snapshot.js");\nexport const ok = typeof m.computeMembership === "function";\n');
    const rel = (await import(pathToFileURL(path.join(tmp, "rel-probe.mjs")).href)) as { ok: boolean };
    assert.ok(rel.ok, "F-norm-LIVE: the tab-split relative spec really loads island bytes (see rel-probe source)");
    // Control: ordinary obfuscation-free non-island specs unchanged.
    assert.ok(!hitsPartition("./normal-relative", tmp),
      "F-norm: an ordinary relative non-hit stays a non-hit");
    // Round-15c audit B-2: percent-encoded relative spellings are
    // URL-decoded by the ESM loader before filesystem resolution —
    // "./alias%2ejs" loads the alias.js symlink onto the island
    // (live-probed by the audit; pinned live here). The classifier
    // must decode and classify like the loader; the round-15 policy
    // rejects "%" by shape regardless (no widening).
    const alias = path.join(tmp, "alias.js");
    symlinkSync(path.join(compiledIsland, "snapshot.js"), alias, "file");
    assert.ok(hitsPartition("./alias%2ejs", tmp),
      "B-2: percent-encoded relative spec through a symlink is a hit (loader decodes %2e → '.')");
    assert.ok(hitsPartition("./alias.js", tmp), "B-2 control: the plain spelling is a hit");
    // LIVE via a probe file carrying the RAW encoded specifier (a
    // pathToFileURL would double-encode the "%").
    writeFileSync(path.join(tmp, "pct-probe.mjs"),
      'const m = await import("./alias%2ejs");\nexport const ok = typeof m.computeMembership === "function";\n');
    const pct = (await import(pathToFileURL(path.join(tmp, "pct-probe.mjs")).href)) as { ok: boolean };
    assert.ok(pct.ok, "B-2-LIVE: the encoded spec really loads island bytes");
    // Malformed percent-encoding fails closed (A1), never "no".
    assert.throws(() => hitsPartition("./alias%zz.js", tmp), /fail-closed/,
      "B-2: malformed percent-encoding is unclassifiable — fail closed, never a quiet no");
    assert.ok(!hitsPartition("./plain%2etxt", tmp),
      "B-2 control: an encoded non-island relative stays a non-hit");
    // Round-15d solo audit: query/fragment relative spellings load
    // the stripped FILE (live-probed: "./alias.js?x=1" and
    // "./alias.js#frag" both load) — the classifier tests the
    // stripped form too (the E5 file:-URL arm already stripped).
    assert.ok(hitsPartition("./alias.js?x=1", tmp),
      "15d: query-carrying relative spec through a symlink is a hit");
    assert.ok(hitsPartition("./alias.js#frag", tmp),
      "15d: fragment-carrying relative spec through a symlink is a hit");
    writeFileSync(path.join(tmp, "qf-probe.mjs"),
      'const a = await import("./alias.js?x=1");\nconst b = await import("./alias.js#frag");\nexport const ok = typeof a.computeMembership === "function" && typeof b.computeMembership === "function";\n');
    const qf = (await import(pathToFileURL(path.join(tmp, "qf-probe.mjs")).href)) as { ok: boolean };
    assert.ok(qf.ok, "15d-LIVE: query/fragment relative specs really load island bytes");
    assert.ok(!hitsPartition("./plain.js?x=1", tmp),
      "15d control: a query-carrying non-island relative stays a non-hit");
    // Convergence audit CB-1 (2026-12-09): the transforms COMPOSE —
    // percent-decode + query/fragment-strip in one specifier, and
    // the same composition on the absolute literal arm (the file:
    // arm composed via URL parsing all along; controls pinned).
    writeFileSync(path.join(tmp, "cb1-probe.mjs"),
      'const a = await import("./alias%2ejs?v=1");\nconst b = await import("./alias%2ejs#f");\nexport const ok = typeof a.computeMembership === "function" && typeof b.computeMembership === "function";\n');
    const cb1 = (await import(pathToFileURL(path.join(tmp, "cb1-probe.mjs")).href)) as { ok: boolean };
    assert.ok(cb1.ok, "CB-1-LIVE: composed decode+strip spellings really load island bytes");
    for (const composed of ["./alias%2ejs?v=1", "./alias%2ejs#f", "./alias.js?v=%2e", "./alias.js?%2e"]) {
      assert.ok(hitsPartition(composed, tmp), `CB-1: composed relative ${composed} is a hit`);
    }
    const absLink = path.join(tmp, "alias.js");
    for (const composedAbs of [`${absLink.replace(".js", "%2ejs")}`, `${absLink}?v=1`, `${absLink}#f`, `${absLink.replace(".js", "%2ejs")}?v=1`]) {
      assert.ok(hitsPartition(composedAbs, tmp), `CB-1: composed absolute ${composedAbs.slice(-24)} is a hit`);
    }
    assert.ok(!hitsPartition("./plain%2etxt?v=1", tmp), "CB-1 control: composed non-island stays a non-hit");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("convergence CB-2/CB-3/CB-4: extractor sees createRequire results, node:vm exec, and Worker construction as loader edges", () => {
  const specs = (src: string): string[] => moduleRefsFromSource(src, "f.ts").flatMap((r) => r.spec !== undefined ? [r.spec] : []);
  const flaggedEval = (src: string): boolean => moduleRefsFromSource(src, "f.ts").some((r) => r.evalLoader === true);
  // CB-2: direct + renamed + member createRequire results classify literal specs.
  for (const src of [
    `import {createRequire} from "node:module"; const r = createRequire(import.meta.url); r("./x.js");`,
    `import {createRequire as cr} from "node:module"; const r = cr(import.meta.url); r("./x.js");`,
    `import M from "node:module"; const r = M.createRequire(import.meta.url); r("./x.js");`,
  ]) {
    assert.ok(specs(src).includes("./x.js"), `CB-2: createRequire result spec classified: ${src.slice(0, 60)}`);
  }
  // CB-2 control: nonliteral result calls flag nonliteral.
  assert.ok(moduleRefsFromSource(`import {createRequire} from "node:module"; const r = createRequire(import.meta.url); r(someVar);`, "f.ts")
    .some((r) => r.nonliteral === true), "CB-2: nonliteral createRequire-result call flags");
  // CB-3: vm exec APIs flag evalLoader.
  for (const src of [
    `import vm from "node:vm"; vm.runInThisContext("1");`,
    `import {compileFunction} from "node:vm"; compileFunction("return 1");`,
    `import vm from "node:vm"; new vm.Script("1");`,
  ]) {
    assert.ok(flaggedEval(src), `CB-3: vm exec flags: ${src.slice(0, 60)}`);
  }
  // CB-4: Worker construction flags (eval:true and file forms).
  for (const src of [
    `import {Worker} from "node:worker_threads"; new Worker("code", {eval: true});`,
    `import {Worker} from "node:worker_threads"; new Worker(new URL("./w.mjs", import.meta.url));`,
    `import wt from "node:worker_threads"; new wt.Worker("./w.mjs");`,
  ]) {
    assert.ok(flaggedEval(src), `CB-4: Worker construction flags: ${src.slice(0, 60)}`);
  }
  // Controls: ordinary member calls with other names stay quiet.
  assert.ok(!flaggedEval(`const o = { run() {} }; o.run();`), "CB control: unrelated member calls stay quiet");
});

// EXPLICIT per root and enforced by ONE helper that both the shipped
// S4 pin and its own tests call, so a wiring regression (a required
// root wrongly tolerated, or a nested failure swallowed) fails the
// test that exercises the real caller.
//   - required roots (src, test): ANY failure propagates — a missing
//     source tree means the pin scanned nothing, which is a failure.
//   - optional roots (scripts): ONLY ENOENT/ENOTDIR whose error path
//     IS the root itself is tolerated (scripts/ may legitimately not
//     exist). Nested failures always propagate.
function scanLinksForTest(
  root: string,
  rd: (d: string) => ReadonlyArray<{ name: string; isSymbolicLink(): boolean; isDirectory(): boolean }> = (d) => readdirSync(d, { withFileTypes: true }),
): string[] {
  const links: string[] = [];
  const rec = (d: string): void => {
    for (const e of rd(d)) {
      const p = path.join(d, e.name);
      if (e.isSymbolicLink()) links.push(p);
      else if (e.isDirectory() && !SKIP_PATHS.has(p)) rec(p);
    }
  };
  rec(root);
  return links;
}

/** The S4 caller, parameterised so the tests drive the SAME code.
 *  `roots` maps each root to its optionality; returns the offending
 *  links, or throws per the contract above. */
function collectLinksForRoots(
  base: string,
  roots: ReadonlyArray<{ rel: string; optional: boolean }>,
  rd?: Parameters<typeof scanLinksForTest>[1],
): string[] {
  const links: string[] = [];
  for (const { rel, optional } of roots) {
    const p = path.join(base, rel);
    try {
      links.push(...scanLinksForTest(p, rd));
    } catch (err) {
      const e = err as NodeJS.ErrnoException;
      const absentRoot = (e.code === "ENOENT" || e.code === "ENOTDIR") && e.path === p;
      if (optional && absentRoot) continue;
      throw err;
    }
  }
  return links;
}

const S4_ROOTS: ReadonlyArray<{ rel: string; optional: boolean }> = [
  { rel: "src", optional: false },
  { rel: "test", optional: false },
  { rel: "scripts", optional: true },
];

test("symlink audit S4: the shipped scan tree is link-free (the tripwires' walked-spelling coverage is complete)", () => {
  // walk() FOLLOWS symlinked dirs (scanning linked content exactly
  // once), so a planted link cannot hide content — but a file-type
  // symlink could impersonate an exempt location if its real target
  // is elsewhere. classifyImporter closes that at decision time; this
  // pins the repo itself link-free, so walked spellings and real
  // identities coincide.
  const links = collectLinksForRoots(REPO, S4_ROOTS);
  assert.deepEqual(links, [], `symlinked sources break path-based review identity (S1-S3): ${links.join(", ")}`);
});

test("audit F3: required roots fail LOUD on ANY error; optional roots tolerate ONLY an absent root itself", () => {
  const tmp = mkdtempSync(path.join(REPO, ".symlink-f3-"));
  try {
    mkdirSync(path.join(tmp, "a", "b"), { recursive: true });
    mkdirSync(path.join(tmp, "req"));
    const nestedDenied = path.join(tmp, "a", "b");
    const eaccesNested = Object.assign(new Error("EACCES"), { code: "EACCES", path: nestedDenied });
    const rdNestedDenied: Parameters<typeof scanLinksForTest>[1] = (d) => {
      if (d === nestedDenied) throw eaccesNested;
      return readdirSync(d, { withFileTypes: true });
    };
    // F3a: a NESTED permission failure aborts even an OPTIONAL root.
    assert.throws(() => collectLinksForRoots(tmp, [{ rel: "a", optional: true }], rdNestedDenied),
      (e: NodeJS.ErrnoException) => e.code === "EACCES",
      "F3a: a nested EACCES must abort the pin, optional root or not");
    // F3b: a NESTED ENOENT (race) also aborts, optional root or not.
    const enoentNested = Object.assign(new Error("ENOENT"), { code: "ENOENT", path: nestedDenied });
    const rdNestedNoent: Parameters<typeof scanLinksForTest>[1] = (d) => {
      if (d === nestedDenied) throw enoentNested;
      return readdirSync(d, { withFileTypes: true });
    };
    assert.throws(() => collectLinksForRoots(tmp, [{ rel: "a", optional: true }], rdNestedNoent),
      (e: NodeJS.ErrnoException) => e.code === "ENOENT",
      "F3b: a nested ENOENT aborts — only an absent ROOT is tolerated");
    // F3c: a REQUIRED root that is absent fails (not tolerated).
    assert.throws(() => collectLinksForRoots(tmp, [{ rel: "no-such-required", optional: false }]),
      (e: NodeJS.ErrnoException) => e.code === "ENOENT",
      "F3c: a missing REQUIRED root must fail — the pin would otherwise scan nothing and pass");
    // F3d: an absent OPTIONAL root is tolerated (the one legitimate case).
    assert.deepEqual(collectLinksForRoots(tmp, [{ rel: "no-such-optional", optional: true }]), [],
      "F3d: an absent optional root contributes no links and does not fail");
    // F3e: a permission failure at a REQUIRED root's top level propagates.
    const rootDenied = path.join(tmp, "req");
    const eaccesRoot = Object.assign(new Error("EACCES"), { code: "EACCES", path: rootDenied });
    const rdRootDenied: Parameters<typeof scanLinksForTest>[1] = (d) => {
      if (d === rootDenied) throw eaccesRoot;
      return readdirSync(d, { withFileTypes: true });
    };
    assert.throws(() => collectLinksForRoots(tmp, [{ rel: "req", optional: false }], rdRootDenied),
      (e: NodeJS.ErrnoException) => e.code === "EACCES",
      "F3e: EACCES at a required root aborts the pin");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("audit F3-wiring: the shipped S4 roots declare src/test REQUIRED and scripts OPTIONAL (a wrong flag fails here)", () => {
  const req = S4_ROOTS.filter((r) => !r.optional).map((r) => r.rel).sort();
  const opt = S4_ROOTS.filter((r) => r.optional).map((r) => r.rel).sort();
  assert.deepEqual(req, ["src", "test"], "F3-wiring: src and test are required");
  assert.deepEqual(opt, ["scripts"], "F3-wiring: scripts is the only optional root");
});

test("audit F1: a SYMLINKED FILE importer is checked from its REAL dir — production helper, fixture where ONLY the real dir hits", () => {
  // Residual F1 defeat: the loop passed dirname(WALKED PATH) to the
  // hit test, but Node resolves a relative specifier from the REAL
  // file's dir. The fixture is built so the same specifier string
  // reaches the island ONLY from the real dir (the two dirs sit at
  // different depths). The assertions run the PRODUCTION per-file
  // helper (importOffendersFor), so a wiring regression that drops
  // dirReal fails here, not just in a re-implemented check.
  const tmp = mkdtempSync(path.join(REPO, ".symlink-f1-"));
  try {
    const realDir = path.join(tmp, "a", "b", "real"); // depth 3 below tmp
    const spellDir = path.join(tmp, "spell");          // depth 1
    mkdirSync(realDir, { recursive: true });
    mkdirSync(spellDir);
    const islandCompiled = path.join(REPO, "dist", "src", "partition", "canon.js");
    const spec = path.relative(realDir, islandCompiled).split(path.sep).join("/");
    const relSpec = spec.startsWith(".") ? spec : "./" + spec;
    // The real importer imports the island through that spec.
    const realImporter = path.join(realDir, "importer.cjs");
    writeFileSync(realImporter, `module.exports = require(${JSON.stringify(relSpec)});\n`);
    // The spelled path is a symlink INSIDE an unrelated dir.
    const link = path.join(spellDir, "alias.cjs");
    symlinkSync(realImporter, link, "file");
    // Fixture precondition: the spec misses from the spelled dir and
    // hits from the real dir — otherwise the test proves nothing.
    assert.equal(hitsPartition(relSpec, spellDir), false,
      "F1 fixture: the spec must MISS from the spelled dir (else this test cannot discriminate)");
    assert.equal(hitsPartition(relSpec, realDir), true,
      "F1 fixture: the spec must HIT from the real dir");
    // Production helper, walked through the symlink.
    const rel = path.relative(REPO, link).split(path.sep).join("/");
    const trees = [realTree("src"), realTree("scripts"), realpathSync(tmp)];
    const offenders = importOffendersFor(link, rel, zoneDirsReal(), trees);
    assert.ok(offenders.some((o) => o.includes(`RUNTIME import "${relSpec}"`)),
      `F1: the production scan must flag the island import reached through the symlinked importer; got ${JSON.stringify(offenders)}`);
    // The identity itself: the link's real file and resolution dir.
    const id = fileIdentity(link);
    assert.equal(id.fileReal, realImporter, "F1: identity of a linked file is its target");
    assert.equal(id.dirReal, realDir, "F1: resolution dir is the target's dir");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("audit F1-LIVE: Node really executes the symlinked importer's island import — the scanner's real-dir hit matches the loader", () => {
  // Runtime proof: the same fixture as F1, actually executed. The
  // loader resolves the importer's relative spec from the REAL dir
  // (where the bytes are), so the island loads; the scanner's hit is
  // computed from that same dir.
  const tmp = mkdtempSync(path.join(REPO, ".symlink-f1live-"));
  try {
    const realDir = path.join(tmp, "a", "b", "real");
    const spellDir = path.join(tmp, "spell");
    mkdirSync(realDir, { recursive: true });
    mkdirSync(spellDir);
    const islandCompiled = path.join(REPO, "dist", "src", "partition", "canon.js");
    const spec = path.relative(realDir, islandCompiled).split(path.sep).join("/");
    const relSpec = spec.startsWith(".") ? spec : "./" + spec;
    const realImporter = path.join(realDir, "importer.cjs");
    writeFileSync(realImporter, `module.exports = require(${JSON.stringify(relSpec)});\n`);
    const link = path.join(spellDir, "alias.cjs");
    symlinkSync(realImporter, link, "file");
    const req = createRequire(path.join(spellDir, "probe.cjs"));
    const loaded = req(link) as unknown;
    assert.ok(loaded && typeof loaded === "object" && Object.keys(loaded as object).length > 0,
      "F1-LIVE: executing the symlinked importer loads the island through the real dir's resolution");
    assert.equal(hitsPartition(relSpec, realDir), true,
      "F1-LIVE: the scanner's hit from the loader's resolution dir agrees with the runtime load");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------
// Round-15 STRICT IMPORT POLICY (owner decision 2026-12, option 1).
//
// What this layer is: a SPECIFIER-SHAPE allowlist over every module
// ref the scanner sees. A hostile spelling (tab/LF/CR obfuscation,
// data:/blob:/file:/http: URLs, ? # % controls, absolute paths,
// mid-path "..") is REJECTED BY THE SHAPE RULE, before anyone has to
// model how a loader would treat it. New hostile spellings are
// rejected by construction — no per-shape case analysis, which is the
// whack-a-mole this layer exists to end.
//
// What this layer is NOT: the whole boundary. An ALLOWED shape
// (relative path, bare package, node: builtin) can still reach the
// island through filesystem truth — symlinked dirs/files (S1/F1/
// E2/E3/E5), package main-field chains, CJS candidates. Deciding
// whether an allowed specifier resolves INTO the island remains the
// classifier's job (hitsPartition/classifyImporter + their live
// tests). The shipped guarantee is COMPOSED and needs BOTH layers
// green:
//     boundary = shape policy (this block)  AND  classifier
//     resolution tests (S/E/F blocks).
// Neither subsumes the other; do not read a green policy test as
// boundary closure. (Audit F2, 2026-12.)
//
// The round-15 differential ORACLE is NOT wired here and is NOT
// evidence in this test's favor: the oracle harness was audited
// incomplete and is parked (~/.tre/parked-round-15-oracle-WIP.patch,
// outside the repo — evidence, never a gate). This block must not be
// widened, softened, or excused by citing it. (Audit F4, 2026-12.)
//
// Exemptions (audit F1, 2026-12): a spec-less ref (non-literal
// loader, eval-family, loader-plausible dropped write) is permitted
// ONLY as a (file, kind) entry with a PINNED EXACT COUNT. A fourth
// dynamic probe, an eval added to a clean file, or a probe REMOVED
// without updating the ledger — all fail the test. Loader-mention
// refs are owned by the mention tripwire (terra cycle-5 F3) and are
// not policy refs; eval-family refs have no spec (D-12.8 flags them
// separately) and are governed here purely by count.
// ---------------------------------------------------------------------

const POLICY_NODE_BUILTINS = new Set([
  "node:test", "node:assert", "node:assert/strict", "node:path", "node:path/posix",
  "node:os", "node:fs", "node:fs/promises", "node:child_process", "node:crypto",
  "node:url", "node:util", "node:http", "node:https", "node:stream", "node:module",
  "node:process", "node:readline", "node:events", "node:buffer", "node:timers",
  "node:timers/promises", "node:worker_threads", "node:net", "node:zlib",
  "node:string_decoder", "node:tty", "node:vm", "node:async_hooks",
  "node:perf_hooks", "node:dns", "node:querystring",
]);

/** Is this specifier allowed under the strict shape policy? Pure. */
export function policyAllowsSpec(spec: string): boolean {
  if (POLICY_NODE_BUILTINS.has(spec)) return true;
  // Relative: a run of leading "./" / "../" segments (the importer's
  // own subtree or its ancestors), then safe-char segments only. A
  // ".." appearing AFTER a normal segment (e.g. "a/../../b") is not a
  // permitted shape: it re-enters a path the prefix did not name.
  const relMatch = /^((?:\.\.?\/)+)(.*)$/.exec(spec);
  if (relMatch) {
    const rest = relMatch[2] ?? "";
    if (/^[A-Za-z0-9._\-/]+$/.test(rest) && !/(^|\/)\.\.?(\/|$)/.test(rest)) return true;
    return false;
  }
  // Bare or @scope/bare, safe chars only, and NO "." or ".." segment
  // (a bare spec with a traversal segment is not a package name).
  if (/^(@[A-Za-z0-9._\-]+\/)?[A-Za-z0-9][A-Za-z0-9._\-]*(\/[A-Za-z0-9._\-]+)*$/.test(spec) && !/(^|\/)\.\.?(\/|$)/.test(spec)) return true;
  return false;
}

/** The spec-less ref kinds the policy counts against exemptions. */
type PolicyNonliteralKind = "nonliteral" | "eval" | "droppedWrite";
function policyNonliteralKind(r: ModuleRef): PolicyNonliteralKind | undefined {
  if (r.loaderMention) return undefined; // owned by the mention tripwire
  if (!r.nonliteral) return undefined;
  return r.evalLoader ? "eval" : r.droppedWrite ? "droppedWrite" : "nonliteral";
}

/** A pinned exemption: exactly `count` spec-less refs of `kind` are
 *  permitted in `file` — no more (new loader), no fewer (stale
 *  ledger; a probe was removed and the exemption must shrink too). */
type PolicyExemption = { file: string; kind: PolicyNonliteralKind; count: number; reason: string };
const POLICY_EXEMPT: ReadonlyArray<PolicyExemption> = [
  { file: "test/partition-boundary.test.ts", kind: "nonliteral", count: 7,
    reason: "tripwire self-test probes: import(spec)/import(url) with fixture-computed specs (symlink + F-norm live tests; +1 round-15c B-2 percent-encoded live probe; +1 round-15d query/fragment live probe; +1 convergence CB-2: the file's own live createRequire(...) fixture calls now classified by the extractor; +1 convergence CB-2 control probe string — deliberate ledger amendments 2026-12-09)" },
  { file: "test/partition-boundary.test.ts", kind: "eval", count: 3,
    reason: "D-12.8 eval-family flag refs from the scanner's own probe fixtures (flag-only, reviewed: no island load; +1 convergence CB-3: this file's vm.runInContext slice probe, now flagged by the vm exec-member rule; +1 convergence NB-3: NB pin's CJS-destructure spawn probe string — deliberate ledger amendments 2026-12-09)" },
  // Convergence KB-6 (2026-12-09): node-spawn inline-code fixtures —
  // each spawns `node --input-type=module -e <fixture script>` to run
  // a probe in a child process (reviewed: the inline code is the
  // test's own fixture text, no island load; script-path spawns stay
  // unflagged by the -e arm). One pinned eval ref each, deliberate.
  { file: "test/cli.test.ts", kind: "eval", count: 1,
    reason: "KB-6: spawnSync(process.execPath, [--input-type=module, -e, code]) fixture (reviewed: own probe script, no island load)" },
  { file: "test/findings-s5log.test.ts", kind: "eval", count: 1,
    reason: "KB-6: spawn(process.execPath, -e fixture) (reviewed: own probe, no island load)" },
  { file: "test/partition-escapes.test.ts", kind: "eval", count: 1,
    reason: "KB-6: spawnSync(process.execPath, [--input-type=module, -e, script]) fixture (reviewed: own probe, no island load)" },
  { file: "test/restart.test.ts", kind: "eval", count: 1,
    reason: "KB-6: spawnSync(process.execPath, [--input-type=module, -e, code]) fixture (reviewed: own probe, no island load)" },
  { file: "test/session.test.ts", kind: "eval", count: 1,
    reason: "KB-6: spawn(process.execPath, [--input-type=module, -e, script]) fixture (reviewed: own probe, no island load)" },
  { file: "test/subtask-tool.test.ts", kind: "eval", count: 1,
    reason: "KB-6: spawn(process.execPath, [--input-type=module, -e, childSrc]) fixture (reviewed: own probe, no island load)" },
  { file: "test/tui-prod-env.test.tsx", kind: "eval", count: 1,
    reason: "KB-6: spawnSync(process.execPath, [-e, code]) fixture (reviewed: own probe, no island load)" },
];

/** The policy scan for ONE source: violations for that file. Pure
 *  over (text, fileName) — the SAME code path the shipped-tree test
 *  and the fixture tests run. Exemption counts are consumed, so a
 *  caller reusing one exemption entry across files cannot happen
 *  (each entry is matched by `file`). */
export function policyViolationsForSource(text: string, fileName: string, exempt: readonly PolicyExemption[]): string[] {
  const out: string[] = [];
  const seen = new Map<PolicyNonliteralKind, number>(); // kind -> refs seen in THIS file
  for (const r of moduleRefsFromSource(text, fileName)) {
    const nlKind = policyNonliteralKind(r);
    if (nlKind !== undefined) {
      seen.set(nlKind, (seen.get(nlKind) ?? 0) + 1);
      continue;
    }
    if (r.spec === undefined) continue; // spec-less AND not policy-counted: none today; stay silent by contract
    if (!policyAllowsSpec(r.spec)) out.push(`${fileName}: ${JSON.stringify(r.spec)} is outside the strict policy`);
  }
  // Compare EVERY observed spec-less kind against its pinned entry
  // (default cap 0 — an unexempted kind is a violation), AND every
  // entry for this file against its observed count (default 0 — an
  // entry with no matching refs is stale). Both drift directions,
  // per kind, per file.
  const kinds = new Set<PolicyNonliteralKind>(seen.keys());
  for (const e of exempt) if (e.file === fileName) kinds.add(e.kind);
  for (const kind of kinds) {
    const n = seen.get(kind) ?? 0;
    const e = exempt.find((x) => x.file === fileName && x.kind === kind);
    const cap = e?.count ?? 0;
    if (n > cap) out.push(`${fileName}: ${n} ${kind} refs exceed the exemption pinned at ${cap} (a new loader call — review it or amend the ledger deliberately)`);
    else if (e !== undefined && n < e.count) out.push(`${fileName}: ${n} ${kind} refs but the exemption is pinned at ${e.count} (stale ledger — shrink it with the code)`);
  }
  return out;
}

test("round-15 policy: the specifier allowlist accepts the permitted shapes and rejects every hostile one", () => {
  // Accepts
  for (const ok of ["node:path", "node:path/posix", "node:assert/strict", "./snapshot.js", "../src/types.js", "../../x/y.js", "../../../deep/z.js", "typescript", "@scope/pkg", "lodash/fp"]) {
    assert.ok(policyAllowsSpec(ok), `policy must allow ${JSON.stringify(ok)}`);
  }
  // Rejects — every audited bypass shape, and each control class
  const hostile = [
    "/abs/path.js", "file:///x.js", "data:text/javascript,export{}", "blob:x", "https://e.com/x.js", "node:unlisted",
    "./a?v=1", "./a#f", "./%61.js", "./a\tb.js", "./a\nb.js", "./a\rb.js", " ./a.js", "./a\u0000b.js",
    "./a/../../b.js", "src/../secret.js", "a b", "par\ttition/x.js",
  ];
  for (const bad of hostile) {
    assert.ok(!policyAllowsSpec(bad), `policy must reject ${JSON.stringify(bad)}`);
  }
});

test("round-15 policy: every listed node: builtin is a REAL Node builtin (a typo'd name is a vacuous allowlist entry)", () => {
  for (const b of POLICY_NODE_BUILTINS) {
    assert.ok(isBuiltin(b), `POLICY_NODE_BUILTINS contains ${JSON.stringify(b)} which Node ${process.version} does not resolve as a builtin`);
  }
});

test("round-15 policy: the scan path (policyViolationsForSource) rejects hostile refs end-to-end", () => {
  // Hostile static specifier: caught by shape, no exemption possible.
  assert.deepEqual(
    policyViolationsForSource('import x from "data:text/javascript,export{}";\n', "f.ts", []),
    ['f.ts: "data:text/javascript,export{}" is outside the strict policy']);
  // Hostile dynamic import: same.
  assert.deepEqual(
    policyViolationsForSource('const m = await import("/abs/path.js");\n', "f.ts", []),
    ['f.ts: "/abs/path.js" is outside the strict policy']);
  // require reached through a file-local alias: seen by the SAME scan.
  assert.ok(policyViolationsForSource('const r = require; r("file:///x.js");\n', "f.ts", [])
    .some((v) => v.includes("file:///x.js")));
  // Non-literal WITHOUT exemption: violation, by kind.
  assert.deepEqual(
    policyViolationsForSource("const m = await import(spec);\n", "f.ts", []),
    ["f.ts: 1 nonliteral refs exceed the exemption pinned at 0 (a new loader call — review it or amend the ledger deliberately)"]);
  // Non-literal WITH matching pinned count: clean, and the
  // kind-specific count is checked (an eval entry does not excuse a
  // plain nonliteral ref).
  const one = [{ file: "f.ts", kind: "nonliteral" as const, count: 1, reason: "probe" }];
  assert.deepEqual(policyViolationsForSource("const m = await import(spec);\n", "f.ts", one), []);
  const evalLedger = [{ file: "f.ts", kind: "eval" as const, count: 1, reason: "probe" }];
  assert.ok(policyViolationsForSource("const m = await import(spec);\n", "f.ts", evalLedger)
    .some((v) => v.includes("nonliteral")));
  // Count drift BOTH directions, and staleness fails too.
  assert.ok(policyViolationsForSource("import(spec); import(spec2);\n", "f.ts", one)
    .some((v) => v.includes("exceed the exemption pinned at 1")));
  assert.ok(policyViolationsForSource("\n", "f.ts", one)
    .some((v) => v.includes("stale ledger")));
  // Loader-mention refs are NOT policy refs (terra cycle-5 F3 split).
  assert.deepEqual(policyViolationsForSource('const h = { "require": 1 };\n', "f.ts", []), []);
});

test("round-15 policy: every import/require in the shipped tree is allowed or carries a pinned-count exemption (non-literal and eval kinds included, exact counts enforced)", () => {
  const violations: string[] = [];
  // The shared walk: required roots fail loud; scripts/ is optional.
  const roots: Array<[string, boolean]> = [["src", false], ["test", false], ["scripts", true]];
  let policyRefs = 0;
  for (const [root, optional] of roots) {
    for (const f of walk(path.join(REPO, root), SCAN_EXTS, optional)) {
      const rel = path.relative(REPO, f).split(path.sep).join("/");
      const text = readFileSync(f, "utf8");
      violations.push(...policyViolationsForSource(text, rel, POLICY_EXEMPT));
      policyRefs += moduleRefsFromSource(text, f).filter((r) => r.spec !== undefined || policyNonliteralKind(r) !== undefined).length;
    }
  }
  // Every exemption must have been APPLICABLE (its file exists in the
  // scanned set) — a stale entry pointing at a deleted/moved file is
  // itself a violation.
  const scannedFiles = new Set<string>();
  for (const [root, optional] of roots) for (const f of walk(path.join(REPO, root), SCAN_EXTS, optional)) scannedFiles.add(path.relative(REPO, f).split(path.sep).join("/"));
  for (const e of POLICY_EXEMPT) if (!scannedFiles.has(e.file)) violations.push(`POLICY_EXEMPT entry for ${JSON.stringify(e.file)} (${e.kind}) matches no scanned file — stale ledger`);
  assert.ok(policyRefs > 1000, `policy scan saw only ${policyRefs} refs — a silently-broken scan (compare the PTA-1 scan) would let every violation pass`);
  assert.deepEqual(violations, [], "strict policy violations — allow the shape or amend the pinned-count ledger deliberately");
});

test("convergence KB-1/KB-2: immediately-invoked createRequire results classify; aliased vm/Worker values flag", () => {
  const specs = (src: string): string[] => moduleRefsFromSource(src, "f.ts").flatMap((r) => r.spec !== undefined ? [r.spec] : []);
  const flaggedEval = (src: string): boolean => moduleRefsFromSource(src, "f.ts").some((r) => r.evalLoader === true);
  // KB-1: IIFE createRequire results (bare/renamed/member/computed/paren).
  for (const src of [
    `import {createRequire} from "node:module"; createRequire(import.meta.url)("./x.js");`,
    `import {createRequire as cr} from "node:module"; cr(import.meta.url)("./x.js");`,
    `import M from "node:module"; M.createRequire(import.meta.url)("./x.js");`,
    `import M from "node:module"; M["createRequire"](import.meta.url)("./x.js");`,
    `import {createRequire} from "node:module"; createRequire(import.meta.url).call(null, "./x.js");`,
  ]) {
    assert.ok(specs(src).includes("./x.js"), `KB-1: IIFE spec classified: ${src.slice(0, 70)}`);
  }
  assert.ok(moduleRefsFromSource(`import {createRequire} from "node:module"; createRequire(import.meta.url)(someVar);`, "f.ts")
    .some((r) => r.nonliteral === true), "KB-1: nonliteral IIFE spec flags");
  // KB-2: aliased vm exec / Worker constructor values flag at call sites.
  for (const src of [
    `import vm from "node:vm"; const f = vm.runInThisContext; f("1");`,
    `import vm from "node:vm"; const S = vm.Script; new S("1");`,
    `import {Worker} from "node:worker_threads"; const W = Worker; new W("./w.mjs");`,
    `import {Worker} from "node:worker_threads"; const W2 = Worker; const w = new W2("./w.mjs");`,
  ]) {
    assert.ok(flaggedEval(src), `KB-2: aliased loader flags: ${src.slice(0, 70)}`);
  }
  // Residual controls (documented, must stay quiet): function-return
  // (D-13.2) and param-passed (D-12.6) loader values are untracked.
  assert.ok(!specs(`import {createRequire} from "node:module"; function mk() { return createRequire(import.meta.url); } mk()("./x.js");`).includes("./x.js"),
    "D-13.2 residual: function-returned loader stays untracked (documented)");
  assert.ok(!flaggedEval(`function run(f) { return f("1"); } run(vm.runInThisContext);`),
    "D-12.6 residual: param-passed loader stays untracked (documented)");
});

test("convergence KB-3/KB-4/KB-5: renamed vm/Worker imports, exec chains, Module compile, comma/assign IIFE createRequire all classify", () => {
  const specs = (src: string): string[] => moduleRefsFromSource(src, "f.ts").flatMap((r) => r.spec !== undefined ? [r.spec] : []);
  const flaggedEval = (src: string): boolean => moduleRefsFromSource(src, "f.ts").some((r) => r.evalLoader === true);
  // KB-3: renamed import bindings + call/apply chains on exec members.
  for (const src of [
    `import {runInThisContext as ric} from "node:vm"; ric("1");`,
    `import {Script as S} from "node:vm"; new S("1");`,
    `import vm from "node:vm"; vm.runInThisContext.apply(null, ["1"]);`,
    `import vm from "node:vm"; vm.compileFunction.call(null, "return 1");`,
    `import {Worker as W} from "node:worker_threads"; new W("./w.mjs");`,
  ]) {
    assert.ok(flaggedEval(src), `KB-3: renamed/chained exec flags: ${src.slice(0, 70)}`);
  }
  // KB-4: Module compile API.
  assert.ok(flaggedEval(`import {createRequire} from "node:module"; const r = createRequire(import.meta.url); const M = r("node:module"); const m = new M(".x.js"); m._compile("code", "./x.js");`),
    "KB-4: Module#_compile flags");
  // KB-5: comma/assign-wrapped IIFE createRequire results classify specs.
  for (const src of [
    `import {createRequire} from "node:module"; (0, createRequire(import.meta.url))("./x.js");`,
    `import {createRequire} from "node:module"; let r; (r = createRequire(import.meta.url))("./x.js");`,
    `import M from "node:module"; let r; (r = M.createRequire(import.meta.url))("./x.js");`,
  ]) {
    assert.ok(specs(src).includes("./x.js"), `KB-5: wrapped IIFE spec classified: ${src.slice(0, 70)}`);
  }
  // Controls: unrelated apply chains stay quiet.
  assert.ok(!flaggedEval(`const o = { run(x) { return x; } }; o.run.apply(null, ["1"]);`), "KB control: unrelated .apply stays quiet");
});

test("convergence KB-6: Reflect.apply on exec values and node-spawn inline code flag; script-path spawns stay quiet", () => {
  const flaggedEval = (src: string): boolean => moduleRefsFromSource(src, "f.ts").some((r) => r.evalLoader === true);
  assert.ok(flaggedEval(`import vm from "node:vm"; Reflect.apply(vm.runInThisContext, null, ["1"]);`), "KB-6: Reflect.apply(vm exec) flags");
  assert.ok(flaggedEval(`import {execFileSync} from "node:child_process"; execFileSync(process.execPath, ["-e", "x"]);`), "KB-6: execFileSync(node, -e) flags");
  assert.ok(flaggedEval(`import {spawn} from "node:child_process"; spawn(process.execPath, ["--eval", "x"]);`), "KB-6: spawn(node, --eval) flags");
  assert.ok(!flaggedEval(`import {spawnSync} from "node:child_process"; spawnSync(process.execPath, ["script.mjs"]);`),
    "KB-6 control: script-path spawn is data, not a loader edge (the repo fixtures' legitimate form)");
  assert.ok(!flaggedEval(`const o = { run(x) { return x; } }; Reflect.apply(o.run, null, ["1"]);`), "KB-6 control: Reflect.apply on unrelated member stays quiet");
});

test("convergence MB-1..MB-6: wrapper-hidden aliases, destructure-renames, Reflect.apply(require), _load/SourceTextModule, string-command spawns all classify", () => {
  const specs = (src: string): string[] => moduleRefsFromSource(src, "f.ts").flatMap((r) => r.spec !== undefined ? [r.spec] : []);
  const flaggedEval = (src: string): boolean => moduleRefsFromSource(src, "f.ts").some((r) => r.evalLoader === true);
  // MB-1: wrapper-hidden require/createRequire aliases (any arm).
  for (const src of [
    `import {createRequire} from "node:module"; const r = true ? createRequire(import.meta.url) : null; r("./x.js");`,
    `import {createRequire} from "node:module"; const r = createRequire(import.meta.url) || null; r("./x.js");`,
    `import {createRequire} from "node:module"; let r; r = createRequire(import.meta.url); r("./x.js");`,
    `const r = true ? require : null; r("./x.js");`,
  ]) {
    assert.ok(specs(src).includes("./x.js"), `MB-1: wrapper alias spec classified: ${src.slice(0, 70)}`);
  }
  // MB-2: destructure-renamed createRequire bindings.
  assert.ok(specs(`import * as M from "node:module"; const {createRequire: cr2} = M; const r = cr2(import.meta.url); r("./x.js");`).includes("./x.js"),
    "MB-2: destructure-renamed createRequire classifies");
  // MB-3: Reflect.apply on require values classifies the spec.
  assert.ok(specs(`Reflect.apply(require, null, ["./x.js"]);`).includes("./x.js"), "MB-3: Reflect.apply(require) classifies");
  assert.ok(specs(`import {createRequire} from "node:module"; const r = createRequire(import.meta.url); Reflect.apply(r, null, ["./x.js"]);`).includes("./x.js"),
    "MB-3: Reflect.apply(cr-result) classifies");
  // MB-4: wrapper/renamed eval aliases flag.
  for (const src of [
    `import vm from "node:vm"; const f = true ? vm.runInThisContext : null; f("1");`,
    `import vm from "node:vm"; const {runInThisContext: ric} = vm; ric("1");`,
    `import {Worker} from "node:worker_threads"; let W; W = Worker; new W("./w.mjs");`,
  ]) {
    assert.ok(flaggedEval(src), `MB-4: wrapper/renamed eval alias flags: ${src.slice(0, 70)}`);
  }
  // MB-5: Module._load + SourceTextModule member forms flag.
  assert.ok(flaggedEval(`import {createRequire} from "node:module"; const r = createRequire(import.meta.url); const M = r("node:module"); M._load("./x.js");`), "MB-5: Module._load flags");
  assert.ok(flaggedEval(`import vm from "node:vm"; new vm.SourceTextModule("code");`), "MB-5: vm.SourceTextModule flags");
  // MB-6: string-command node spawn + shell-string exec flag inline code.
  assert.ok(flaggedEval(`import {spawnSync} from "node:child_process"; spawnSync("node", ["-e", "x"]);`), "MB-6: spawnSync('node', -e) flags");
  assert.ok(flaggedEval(`import {execSync} from "node:child_process"; execSync("node -e x");`), "MB-6: execSync shell node -e flags");
  assert.ok(!flaggedEval(`import {spawnSync} from "node:child_process"; spawnSync(process.execPath, ["script.mjs"]);`), "MB-6 control: script-path spawn stays quiet");
});

test("convergence NB-1..NB-6: backslash classifier, wrapper/assign/default-param/static aliases, index roots, Reflect.construct(require), spawn concat/renamed forms", () => {
  const specs = (src: string): string[] => moduleRefsFromSource(src, "f.ts").flatMap((r) => r.spec !== undefined ? [r.spec] : []);
  const flaggedEval = (src: string): boolean => moduleRefsFromSource(src, "f.ts").some((r) => r.evalLoader === true);
  // NB-2: fn-itself assignment + default-param + static-field require bindings.
  assert.ok(specs(`import {createRequire} from "node:module"; let cr; cr = createRequire; const r = cr(import.meta.url); r("./x.js");`).includes("./x.js"), "NB-2: cr = createRequire fn assignment");
  assert.ok(specs(`function f(r = require) { return r("./x.js"); }`).includes("./x.js"), "NB-2: default-param require");
  assert.ok(specs(`class C { static r = require; } C.r("./x.js");`).includes("./x.js"), "NB-2/NB-5: static-field require member call");
  // NB-3: comma callee + index roots in the exec arm.
  assert.ok(flaggedEval(`import vm from "node:vm"; (0, vm.runInThisContext)("1");`), "NB-3: comma-wrapped vm callee");
  assert.ok(flaggedEval(`import vm from "node:vm"; [vm.runInThisContext][0]("1");`), "NB-3: index-root vm callee");
  assert.ok(specs(`[require][0]("./x.js");`).includes("./x.js"), "NB-5: index-root require");
  assert.ok(specs(`for (const [[r]] of [[require]]) { r("./x.js"); }`).includes("./x.js"), "NB-5: for-of destructure require");
  // NB-4: new require + Reflect.construct(require).
  assert.ok(specs(`new require("./x.js");`).includes("./x.js"), "NB-4: new require");
  assert.ok(specs(`Reflect.construct(require, ["./x.js"]);`).includes("./x.js"), "NB-4: Reflect.construct(require)");
  // NB-6: spawn concat flags + renamed bindings; script-path control quiet.
  assert.ok(flaggedEval(`import {spawnSync} from "node:child_process"; spawnSync(process.execPath, ["-" + "e", "x"]);`), "NB-6: concat -e flag");
  assert.ok(flaggedEval(`import {spawnSync as ss} from "node:child_process"; ss(process.execPath, ["-e", "x"]);`), "NB-6: renamed spawn binding");
  assert.ok(!flaggedEval(`import {spawnSync} from "node:child_process"; spawnSync(process.execPath, ["script.mjs"]);`), "NB-6 control: script-path spawn quiet");
});

test("convergence NB-1: absolute backslash spellings classify like the ESM loader (live pin in F-norm block)", () => {
  // The live pin (real ESM import of an absolute-backslash spec
  // loading through a symlink) lives in the round-14h F-norm test;
  // here the classifier half is pinned against a symlinked island.
  const tmp = mkdtempSync(path.join(REPO, ".nb1-"));
  try {
    const compiledIsland = realpathSync(path.join(REPO, "dist", "src", "partition"));
    const link = path.join(tmp, "alias.js");
    symlinkSync(path.join(compiledIsland, "snapshot.js"), link, "file");
    assert.equal(hitsPartition(`${tmp}\\alias.js`, tmp), true, "NB-1: absolute backslash spec is a hit");
    assert.equal(hitsPartition(`${tmp}/alias.js`, tmp), true, "NB-1 control: forward-slash absolute is a hit");
    assert.equal(hitsPartition(`${tmp}\\plain.js`, tmp), false, "NB-1 control: backslash non-island stays a non-hit");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

/* ============== loader-builtin ledger (structural round) ==============
 * The extractor's job is enumerative by construction (new syntactic
 * loader spellings will always exist). The terminator is ledgering,
 * not spelling-chasing: EVERY exec-flagged use in the shipped tree
 * (evalLoader refs — vm exec, Worker, spawn -e, Module compile,
 * Reflect.facade exec) must appear in POLICY_EXEMPT with an exact
 * pinned count, and every pinned entry must still match observed
 * reality. A new spelling that flags fails HERE with the file named
 * (deliberate amendment required) instead of passing silently if the
 * flag itself is ever missed by a future refactor — and a spelling
 * that does NOT flag is caught by the extractor pins (KB/MB/NB
 * series), whose controls keep the flag vocabulary honest. */

test("loader ledger: every eval-flagged file in the shipped tree is pinned, every pin exact (both directions)", () => {
  const roots: Array<[string, boolean]> = [["src", false], ["test", false], ["scripts", true]];
  const observed = new Map<string, number>();
  for (const [root, optional] of roots) {
    for (const f of walk(path.join(REPO, root), SCAN_EXTS, optional)) {
      const rel = path.relative(REPO, f).split(path.sep).join("/");
      const text = readFileSync(f, "utf8");
      let n = 0;
      for (const r of moduleRefsFromSource(text, f)) {
        if (policyNonliteralKind(r) === "eval") n++;
      }
      if (n > 0) observed.set(rel, n);
    }
  }
  const pinned = new Map<string, number>();
  for (const e of POLICY_EXEMPT) if (e.kind === "eval") pinned.set(e.file, e.count);
  assert.ok(observed.size > 0, "loader ledger is non-vacuous (some exec-flagged use exists in the tree)");
  assert.deepEqual([...observed.keys()].sort(), [...pinned.keys()].sort(),
    "loader ledger drift: every eval-flagged file must be pinned and every pin must still flag (amend deliberately)");
  for (const [file, n] of observed) {
    assert.equal(pinned.get(file), n, `loader ledger count for ${file} must equal observed exec refs`);
  }
});

test("structural: shared canonical screens agree with per-door behavior (equivalence pin)", async () => {
  const screen = await import("../src/partition/screen.js");
  const esc = await import("../src/partition/escapes.js");
  const SURR = "bad\ud800id";
  // isCanonicalString: type + domain
  assert.equal(screen.isCanonicalString("ok"), true);
  assert.equal(screen.isCanonicalString(SURR), false);
  assert.equal(screen.isCanonicalString(42), false);
  assert.equal(screen.isCanonicalString(""), true, "empty is canonical (non-empty is a door policy, not the screen)");
  // isCanonicalNumber: domain edges
  assert.equal(screen.isCanonicalNumber(0), true);
  assert.equal(screen.isCanonicalNumber(2 ** 53 - 1), true);
  assert.equal(screen.isCanonicalNumber(2 ** 53), false);
  assert.equal(screen.isCanonicalNumber(1e21), false);
  assert.equal(screen.isCanonicalNumber(Number.NaN), false);
  // isCanonicalSized: total cap
  assert.equal(screen.isCanonicalSized({ a: "x".repeat(1024 * 1024 - 16) }), true);
  assert.equal(screen.isCanonicalSized({ a: "x".repeat(1024 * 1024 + 16) }), false);
  assert.equal(screen.isCanonicalSized({ a: SURR }), false);
  // dense strings: holes + surrogates + empties
  assert.equal(screen.areDenseCanonicalStrings(["a", "b"]), true);
  assert.equal(screen.areDenseCanonicalStrings(["a", , "b"] as unknown[]), false);
  assert.equal(screen.areDenseCanonicalStrings([SURR]), false);
  assert.equal(screen.areDenseCanonicalStrings([""]), false);
  // materialize: read-once values, no aliasing (cycle-21 extension)
  const src = ["first"];
  let reads = 0;
  Object.defineProperty(src, "0", { enumerable: true, configurable: true, get() { reads++; return reads === 1 ? "first" : "second"; } });
  const mat = screen.materializeDenseCanonicalStrings(src);
  assert.deepEqual(mat, ["first"]);
  assert.equal(reads, 1);
  assert.notEqual(mat, src);
  // Equivalence with the escapes doors (the migration's contract):
  const base = { kind: "scope-escape", schema: "tre-supervisor/1", id: "01ARZ3NDEKTSV4RRFFQ69G5FAV", ts: 100, episodeId: "ep-1", cycle: 1, taskId: "T1", authId: "A1", paths: ["../x.ts"], evidenceRef: "ev" } as never;
  assert.equal(esc.validateEscapeRecord(base).ok, true);
  assert.equal(esc.validateEscapeRecord({ ...(base as object), taskId: SURR } as never).ok, false);
  assert.equal(screen.isCanonicalString(SURR), false, "door and shared screen agree on surrogates");
});

test("convergence NB-1..NB-6: wrapper callees, deep .require chains, CJS destructure spawns, container createRequire members", () => {
  const specs = (src: string): string[] => moduleRefsFromSource(src, "f.ts").flatMap((r) => r.spec !== undefined ? [r.spec] : []);
  const flaggedEval = (src: string): boolean => moduleRefsFromSource(src, "f.ts").some((r) => r.evalLoader === true);
  // NB-1: wrapper callees classify/flag (require + vm arms).
  for (const src of [
    `(true ? require : null)("./x.js");`,
    `(require || null)("./x.js");`,
    `(require ?? null)("./x.js");`,
  ]) {
    assert.ok(specs(src).includes("./x.js"), `NB-1: wrapper require callee: ${src.slice(0, 50)}`);
  }
  assert.ok(flaggedEval(`import vm from "node:vm"; (true ? vm.runInThisContext : null)("1");`), "NB-1: wrapper vm callee flags");
  // NB-2: deep-root .require chains classify.
  assert.ok(specs(`process.mainModule.require("./x.js");`).includes("./x.js"), "NB-2: process.mainModule.require");
  assert.ok(specs(`require.main.require("./x.js");`).includes("./x.js"), "NB-2: require.main.require");
  // NB-3: CJS destructure-renamed spawn bindings flag.
  assert.ok(flaggedEval(`const {spawnSync: ss} = require("node:child_process"); ss(process.execPath, ["-e", "x"]);`), "NB-3: CJS destructure spawn rename");
  // NB-4: container-stored createRequire members classify IIFE + alias forms.
  assert.ok(specs(`import {createRequire} from "node:module"; const o = {cr: createRequire}; o.cr(import.meta.url)("./x.js");`).includes("./x.js"),
    "NB-4: o.cr IIFE classifies");
  assert.ok(specs(`import {createRequire} from "node:module"; const o = {cr: createRequire}; const r = o.cr(import.meta.url); r("./x.js");`).includes("./x.js"),
    "NB-4: o.cr alias form classifies");
  // Controls: sibling-scope same-name container must NOT leak (round-12 pin intact),
  // unrelated deep chains stay quiet.
  assert.equal(moduleRefsFromSource('function f43(){const o43={r43:42};const {r43}=o43;r43("../partition/canon.js")} function g43(){const o43={r43:require}}', "probe.ts").length, 0,
    "NB control: sibling-scope container does not leak (round-12 pin)");
});

test("convergence OB-1: destructure-assignment of createRequire binds; tagged-template require does not load (agreement)", () => {
  const specs = (src: string): string[] => moduleRefsFromSource(src, "f.ts").flatMap((r) => r.spec !== undefined ? [r.spec] : []);
  assert.ok(specs(`import {createRequire} from "node:module"; let cr; ({cr} = {cr: createRequire}); const r = cr(import.meta.url); r("./x.js");`).includes("./x.js"),
    "OB-1: destructure-assigned createRequire classifies");
  assert.deepEqual(specs("require`./x.js`;"), [], "OB-1 control: tagged-template require is not a load (live ERR_INVALID_ARG_TYPE) and stays unflagged — agreement");
});

test("convergence OB-2: array-default and assignment-pattern exec bindings flag; tagged-template require stays silent (non-load)", () => {
  const flaggedEval = (src: string): boolean => moduleRefsFromSource(src, "f.ts").some((r) => r.evalLoader === true);
  const specs = (src: string): string[] => moduleRefsFromSource(src, "f.ts").flatMap((r) => r.spec !== undefined ? [r.spec] : []);
  assert.ok(flaggedEval(`import vm from "node:vm"; const [f = vm.runInThisContext] = []; f("1");`), "OB-2: array-element default binds");
  assert.ok(flaggedEval(`import vm from "node:vm"; let f; ({runInThisContext: f} = vm); f("1");`), "OB-2: assignment-pattern destructure binds");
  assert.ok(specs(`const {r = require} = {}; r("./x.js");`).includes("./x.js"), "OB-2 control: object-default require destructure already classified");
});
