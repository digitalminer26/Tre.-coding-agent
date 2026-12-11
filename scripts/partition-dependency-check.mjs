#!/usr/bin/env node
// Structural dependency-policy checker for src/partition (Phase 0 contract:
// .tre/delegation/partition-capability-contract.md). Development tooling only;
// not a runtime sandbox and not a semantic effect proof.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');
const partitionRoot = path.join(repoRoot, 'src', 'partition');
const allowedBareRuntime = new Set(['node:crypto', 'node:util']);
const trustedLocal = new Set([
  path.join(repoRoot, 'src/findings/records.ts'),
  path.join(repoRoot, 'src/findings/ulid.ts'),
]);
const allowedTypeOnlyBare = new Set();
const unsupportedExt = new Set(['.js', '.mjs', '.cjs', '.tsx', '.mts', '.cts']);
const violations = [];
const fail = (msg) => violations.push(msg);

function discover(root) {
  if (!fs.existsSync(root)) { fail(`${root}: controlled root missing`); return []; }
  if (fs.lstatSync(root).isSymbolicLink() || hasSymlinkComponent(root)) { fail(`${root}: controlled root traverses a symlink`); return []; }
  if (!canonicalInsideRepo(root)) { fail(`${root}: controlled root resolves outside the repository`); return []; }
  const st = fs.statSync(root);
  if (!st.isDirectory()) { fail(`${root}: controlled root is not a directory`); return []; }
  const out = [];
  const walk = (dir) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
    catch (e) { fail(`${dir}: cannot read directory (${e.code || e.message})`); return; }
    for (const e of entries.slice().sort((a,b)=>a.name.localeCompare(b.name))) {
      const p = path.join(dir, e.name);
      if (e.isSymbolicLink()) { fail(`${p}: symlinks are not permitted in controlled sources`); continue; }
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) {
        if (e.name.endsWith('.ts')) out.push(p);
        else if (unsupportedExt.has(path.extname(e.name).toLowerCase()) || /\.(?:ts|tsx)$/i.test(e.name) && !e.name.endsWith('.ts')) fail(`${p}: unsupported executable extension in controlled tree`);
      }
    }
  };
  walk(root);
  if (out.length === 0 && violations.length === 0) fail(`${root}: no .ts sources discovered`);
  return out.sort();
}

function resolveRelative(fromFile, spec) {
  if (!spec.startsWith('./') && !spec.startsWith('../')) return null;
  let target = path.resolve(path.dirname(fromFile), spec);
  // NodeNext ESM: a relative runtime specifier must name the emitted
  // .js file (or an explicit .ts source). Extensionless/directory
  // fallbacks that Node would not resolve are rejected.
  const candidates = [];
  if (target.endsWith('.js')) candidates.push(target.slice(0, -3) + '.ts');
  else if (target.endsWith('.ts') || target.endsWith('.tsx') || target.endsWith('.mts') || target.endsWith('.cts')) candidates.push(target);
  else return null;
  for (const c of candidates) {
    if (!fs.existsSync(c)) continue;
    // Deterministic case: the final component must match directory
    // entry case exactly (host FS may be case-insensitive).
    try {
      const entries = fs.readdirSync(path.dirname(c));
      if (!entries.includes(path.basename(c))) continue;
    } catch { continue; }
    if (fs.lstatSync(c).isSymbolicLink() || hasSymlinkComponent(c)) return 'SYMLINK';
    if (fs.statSync(c).isFile()) return fs.realpathSync(c);
  }
  return null;
}
function isInside(file, root) { const r = path.relative(root, file); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); }
const canonicalRepoRoot = fs.existsSync(repoRoot) ? fs.realpathSync(repoRoot) : repoRoot;
function hasSymlinkComponent(p) {
  let cur = path.resolve(p);
  const parts = [];
  while (true) { parts.push(cur); const parent = path.dirname(cur); if (parent === cur) break; cur = parent; }
  // Check from filesystem root down to p for any symlink component.
  for (const c of parts.slice().reverse()) { if (fs.existsSync(c) && fs.lstatSync(c).isSymbolicLink()) return c; }
  return null;
}
function canonicalInsideRepo(p) {
  try { return isInside(fs.realpathSync(p), canonicalRepoRoot); } catch { return false; }
}
function isTypeOnlyImport(node) {
  return node.importClause?.isTypeOnly === true;
}
function isTypeOnlySpecifier(el) { return el.isTypeOnly === true; }
function importKind(node) {
  if (!node.importClause) return 'runtime';
  // Only a clause-level `import type` is erased. Inline `type`
  // specifiers still emit a runtime module load under
  // verbatimModuleSyntax, so they are runtime edges for this policy.
  if (node.importClause.isTypeOnly) return 'type';
  return 'runtime';
}
function exportKind(node) {
  // Declaration-level `export type` (including `export type *`) is erased.
  if (node.isTypeOnly) return 'type';
  if (!node.exportClause) return 'runtime';
  // Inline `type` specifiers still emit a runtime re-export load under
  // verbatimModuleSyntax, so they are runtime edges for this policy.
  return 'runtime';
}
function literalText(n) { return ts.isStringLiteral(n) ? n.text : null; }

// Follow runtime re-export-only modules to terminal modules for policy.
// A trusted file may re-export; if it re-exports an unapproved runtime edge, fail.
function checkDependencyEdge(fromFile, spec, kind, at) {
  if (!spec) { fail(`${at}: module specifier is not a string literal`); return; }
  if (spec.startsWith('node:') || !spec.startsWith('.')) {
    if (kind === 'runtime' && !allowedBareRuntime.has(spec)) fail(`${at}: runtime bare dependency ${JSON.stringify(spec)} is not approved`);
    if (kind === 'type' && !allowedBareRuntime.has(spec) && !allowedTypeOnlyBare.has(spec)) fail(`${at}: type-only bare dependency ${JSON.stringify(spec)} is not approved`);
    return;
  }
  const resolvedRaw = resolveRelative(fromFile, spec);
  if (resolvedRaw === 'SYMLINK') { fail(`${at}: dependency resolves through a symlink (${spec})`); return; }
  const resolved = resolvedRaw;
  if (!resolved) { fail(`${at}: unresolved dependency ${JSON.stringify(spec)}`); return; }
  const normalized = fs.realpathSync(resolved);
  if (!isInside(normalized, canonicalRepoRoot)) { fail(`${at}: dependency escapes repository (${spec})`); return; }
  if (kind === 'type') return;
  if (isInside(normalized, partitionRoot) || trustedLocal.has(normalized)) return;
  fail(`${at}: runtime dependency ${spec} resolves outside partition/trusted policy (${path.relative(repoRoot, normalized)})`);
}

function collectBindingNames(nameNode, out) {
  if (!nameNode) return;
  if (ts.isIdentifier(nameNode)) out.add(nameNode.text);
  else if (ts.isObjectBindingPattern(nameNode) || ts.isArrayBindingPattern(nameNode)) {
    for (const el of nameNode.elements) collectBindingNames(ts.isOmittedExpression(el) ? null : el.name, out);
  }
}
function declaredNamesInScope(node) {
  const out = new Set();
  const params = node.parameters ?? [];
  for (const param of params) collectBindingNames(param.name, out);
  const body = node.body;
  const stmts = body && ts.isBlock(body) ? body.statements : (ts.isSourceFile(node) ? node.statements : []);
  for (const st of stmts) {
    if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations) collectBindingNames(d.name, out);
    else if (ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) { if (st.name) out.add(st.name.text); }
    else if (ts.isImportDeclaration(st) && st.importClause) {
      if (st.importClause.name) out.add(st.importClause.name.text);
      const nb = st.importClause.namedBindings;
      if (nb && ts.isNamespaceImport(nb)) out.add(nb.name.text);
      else if (nb && ts.isNamedImports(nb)) for (const el of nb.elements) collectBindingNames(el.name, out);
    }
  }
  return out;
}
const LOADER_IDENT_NAMES = new Set(['require', 'eval', 'Function', 'createRequire']);
function checkSyntaxForms(sf, fileRel, currentFileForSyntax = null) {
  const visit = (node, scopeNames) => {
    const declaredHere = (ts.isSourceFile(node) || ts.isBlock(node) || ts.isFunctionLike(node)) ? declaredNamesInScope(node) : null;
    const activeScope = declaredHere && declaredHere.size ? new Set([...scopeNames, ...declaredHere]) : scopeNames;
    const isDeclared = (name) => LOADER_IDENT_NAMES.has(name) && activeScope.has(name);
    const at = `${fileRel}:${sf.getLineAndCharacterOfPosition(node.getStart()) .line + 1}`;
    if (ts.isCallExpression(node)) {
      const expr = node.expression;
      if (expr.kind === ts.SyntaxKind.ImportKeyword) fail(`${at}: dynamic import() is rejected`);
      if (ts.isIdentifier(expr) && expr.text === 'require' && !isDeclared(expr.text)) fail(`${at}: require() is rejected`);
      if (ts.isIdentifier(expr) && (expr.text === 'eval' || expr.text === 'Function') && !isDeclared(expr.text)) fail(`${at}: ${expr.text}() is rejected`);
      if (ts.isPropertyAccessExpression(expr) && expr.expression.getText(sf) === 'process' && expr.name.text === 'getBuiltinModule') fail(`${at}: process.getBuiltinModule is rejected`);
      if (ts.isIdentifier(expr) && expr.text === 'createRequire' && !isDeclared(expr.text)) fail(`${at}: createRequire is rejected`);
      // Timer-string evaluation: setTimeout("code") runs string code.
      if (ts.isIdentifier(expr) && (expr.text === 'setTimeout' || expr.text === 'setInterval' || expr.text === 'setImmediate')) {
        const first = node.arguments[0];
        if (first && (ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first))) {
          fail(`${at}: ${expr.text}() with string-code argument is rejected`);
        }
      }
    }
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'Function' && !isDeclared('Function')) {
      fail(`${fileRel}:${sf.getLineAndCharacterOfPosition(node.getStart()).line + 1}: new Function is rejected`);
    }
    if (ts.isImportEqualsDeclaration(node) && node.moduleReference && !ts.isLiteralTypeNode?.(node.moduleReference)) {
      // External import-equals require(...) style and alias forms are rejected in v1.
      fail(`${fileRel}:${sf.getLineAndCharacterOfPosition(node.getStart()).line + 1}: import-equals module alias is rejected`);
    }
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'getBuiltinModule' && node.expression.getText(sf) === 'process') {
      const isCallTarget = ts.isCallExpression(node.parent) && node.parent.expression === node;
      if (!isCallTarget) fail(`${at}: process.getBuiltinModule reference is rejected`);
    }
    if (ts.isImportTypeNode(node)) {
      const arg = node.argument;
      if (!(ts.isLiteralTypeNode(arg) && ts.isStringLiteral(arg.literal))) { fail(`${at}: non-literal import-type query is rejected`); }
      else {
        const spec = arg.literal.text;
        // Validate resolution/policy now; do not defer to later compilation.
        if (spec.startsWith('.')) {
          const r = resolveRelative(currentFileForSyntax, spec);
          if (r === 'SYMLINK' || !r) fail(`${at}: import-type query ${JSON.stringify(spec)} does not resolve within policy`);
          else if (!isInside(fs.realpathSync(r), canonicalRepoRoot)) fail(`${at}: import-type query ${JSON.stringify(spec)} escapes the repository`);
        } else if (!allowedBareRuntime.has(spec)) {
          fail(`${at}: import-type query ${JSON.stringify(spec)} is not approved`);
        }
      }
    }
    // Member-form named loaders: `x.require()`, `x.createRequire()`,
    // `x["require"]()`, and bracket extraction of the eval globals
    // from globalThis/global are the named forms spelled via members.
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (ts.isPropertyAccessExpression(callee) && (callee.name.text === 'require' || callee.name.text === 'createRequire' || callee.name.text === 'import')) {
        fail(`${at}: member ${callee.name.text}() loader call is rejected`);
      }
      if (ts.isElementAccessExpression(callee) && ts.isStringLiteral(callee.argumentExpression) && (callee.argumentExpression.text === 'require' || callee.argumentExpression.text === 'createRequire' || callee.argumentExpression.text === 'import')) {
        fail(`${at}: member ${callee.argumentExpression.text}() loader call is rejected`);
      }
    }
    // Dot-form global loader access: (globalThis as any)?.Function etc.
    // (base normalized through parens/as-casts; optional-chain `?.`
    // member names still read .name.)
    if (ts.isPropertyAccessExpression(node)) {
      const base = node.expression.getText(sf).replace(/\s*as\s+[^\s()]+/g, '').replace(/[()]/g, '').replace(/\?\.\s*$/, '').trim();
      const lit = node.name.text;
      if ((base === 'globalThis' || base === 'global' || base === 'self' || base === 'window') && (lit === 'Function' || lit === 'eval' || lit === 'require' || lit === 'createRequire')) {
        fail(`${at}: global ${lit} property access is rejected`);
      }
    }
    if (ts.isElementAccessExpression(node)) {
      const arg = node.argumentExpression;
      const lit = ts.isStringLiteral(arg) ? arg.text
        : (ts.isNoSubstitutionTemplateLiteral(arg) ? arg.text : null);
      if (lit !== null) {
        const base = node.expression.getText(sf).replace(/\s*as\s+[^\s()]+/g, '').replace(/[()]/g, '').trim();
        if ((base === 'globalThis' || base === 'global' || base === 'self' || base === 'window') && (lit === 'Function' || lit === 'eval' || lit === 'require' || lit === 'createRequire')) {
          fail(`${at}: global ${lit} computed access is rejected`);
        }
        if (lit === 'getBuiltinModule') {
          fail(`${at}: getBuiltinModule computed access is rejected`);
        }
      }
    }
    // Bare value references to the named loader/eval identifiers are
    // rejected too (they can be returned/aliased and invoked later).
    // Type positions (e.g. `cls: Function`), declaration names, and
    // property names are not value references and are not flagged.
    if (ts.isIdentifier(node) && LOADER_IDENT_NAMES.has(node.text) && !isDeclared(node.text)) {
      const parent = node.parent;
      const isTypePosition = !!parent && (
        ts.isTypeReferenceNode(parent) || ts.isTypeQueryNode(parent) || ts.isExpressionWithTypeArguments(parent) && false ||
        ts.isQualifiedName(parent) ||
        (ts.isPropertyDefinition?.(parent) && parent.name === node) ||
        false);
      const isDeclName = !!parent && (
        (ts.isFunctionDeclaration(parent) || ts.isClassDeclaration(parent) || ts.isVariableDeclaration(parent) ||
         ts.isParameter(parent) || ts.isMethodDeclaration(parent) || ts.isPropertyDeclaration(parent) ||
         ts.isEnumDeclaration(parent) || ts.isInterfaceDeclaration(parent) || ts.isTypeAliasDeclaration(parent) ||
         ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent) || ts.isBindingElement(parent)) && parent.name === node);
      const isPropertyName = !!parent && (
        (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
        (ts.isPropertyAssignment(parent) && parent.name === node) ||
        (ts.isMethodDeclaration(parent) && parent.name === node) ||
        (ts.isGetAccessorDeclaration(parent) && parent.name === node) ||
        (ts.isSetAccessorDeclaration(parent) && parent.name === node));
      // Calls/new already reported above; avoid double-reporting the callee.
      const isCallee = !!parent && ((ts.isCallExpression(parent) && parent.expression === node) || (ts.isNewExpression(parent) && parent.expression === node));
      if (!isTypePosition && !isDeclName && !isPropertyName && !isCallee) {
        // Ancestor in type position: walk up through QualifiedName/TypeReference/TypeQuery
        let anc = parent; let inType = false;
        while (anc && (ts.isQualifiedName(anc) || ts.isTypeReferenceNode(anc) || ts.isTypeQueryNode(anc) || ts.isArrayTypeNode(anc) || ts.isUnionTypeNode(anc) || ts.isIntersectionTypeNode(anc) || ts.isParenthesizedTypeNode(anc) || ts.isTupleTypeNode(anc) || ts.isFunctionTypeNode(anc) || ts.isLiteralTypeNode(anc))) { inType = true; anc = anc.parent; }
        if (!inType) fail(`${at}: bare ${node.text} reference is rejected`);
      }
    }
    // Ambient module declarations and triple-slash reference
    // directives name modules outside the import-edge inventory;
    // they have no legitimate use in controlled/trusted sources.
    if (ts.isModuleDeclaration(node) && ts.isStringLiteral(node.name)) {
      fail(`${at}: ambient module declaration ${JSON.stringify(node.name.text)} is rejected`);
    }
    ts.forEachChild(node, (child) => visit(child, activeScope));
  };
  visit(sf, new Set());
  for (const ref of sf.referencedFiles ?? []) {
    fail(`${fileRel}: triple-slash reference directive is rejected`);
  }
}

const files = discover(partitionRoot);
const programFiles = files.slice();
for (const file of programFiles) {
  let source;
  try { source = fs.readFileSync(file, 'utf8'); } catch (e) { fail(`${path.relative(repoRoot,file)}: cannot read source (${e.code||e.message})`); continue; }
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const parseDiagnostics = sf.parseDiagnostics || [];
  for (const d of parseDiagnostics) {
    const pos = d.start ?? 0; const lc = sf.getLineAndCharacterOfPosition(pos);
    fail(`${path.relative(repoRoot,file)}:${lc.line+1}:${lc.character+1}: parse diagnostic ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
  }
  const rel = path.relative(repoRoot, file);
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt)) {
      const spec = literalText(stmt.moduleSpecifier);
      checkDependencyEdge(file, spec, importKind(stmt), `${rel}:${sf.getLineAndCharacterOfPosition(stmt.getStart()).line+1}`);
    } else if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier) {
      const spec = literalText(stmt.moduleSpecifier);
      checkDependencyEdge(file, spec, exportKind(stmt), `${rel}:${sf.getLineAndCharacterOfPosition(stmt.getStart()).line+1}`);
    }
  }
  checkSyntaxForms(sf, rel, file);
}

// Trusted local modules: inventory their own runtime edges. records.ts may use
// only node:crypto; ulid.ts only node:crypto. Any other runtime bare/relative
// edge fails, preventing trust-boundary expansion by stealth.
for (const trusted of [...trustedLocal].sort()) {
  if (!fs.existsSync(trusted)) { fail(`${path.relative(repoRoot,trusted)}: trusted module missing`); continue; }
  if (fs.lstatSync(trusted).isSymbolicLink() || hasSymlinkComponent(trusted) || !canonicalInsideRepo(trusted)) { fail(`${path.relative(repoRoot,trusted)}: trusted module traverses a symlink or resolves outside the repository`); continue; }
  const source = fs.readFileSync(trusted,'utf8');
  const sf = ts.createSourceFile(trusted, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  for (const d of sf.parseDiagnostics || []) fail(`${path.relative(repoRoot,trusted)}: parse diagnostic`);
  const rel = path.relative(repoRoot, trusted);
  checkSyntaxForms(sf, rel, trusted);
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && !isTypeOnlyImport(stmt)) {
      const spec = literalText(stmt.moduleSpecifier);
      if (spec && !allowedBareRuntime.has(spec)) fail(`${rel}:${sf.getLineAndCharacterOfPosition(stmt.getStart()).line+1}: trusted module runtime dependency ${JSON.stringify(spec)} is not approved`);
    }
    if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier && exportKind(stmt)==='runtime') {
      fail(`${rel}:${sf.getLineAndCharacterOfPosition(stmt.getStart()).line+1}: trusted module runtime re-export is not approved`);
    }
  }
}

if (violations.length) {
  console.error('partition-dependency-check: FAIL');
  for (const v of violations) console.error(`- ${v}`);
  process.exit(1);
}
console.log(`partition-dependency-check: PASS — ${programFiles.length} partition source(s); runtime policy enforced`);
