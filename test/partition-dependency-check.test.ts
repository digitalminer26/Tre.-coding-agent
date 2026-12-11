import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const root = process.cwd();
const checker = path.join(root, "scripts/partition-dependency-check.mjs");

function runCheckerInFixture(files: Record<string, string>): { status: number | null; output: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tre-partition-dep-"));
  try {
    const part = path.join(dir, "src/partition");
    const find = path.join(dir, "src/findings");
    fs.mkdirSync(part, { recursive: true });
    fs.mkdirSync(find, { recursive: true });
    // Trusted modules expected by checker contract.
    fs.writeFileSync(path.join(find, "records.ts"), "export const x = 1;\n");
    fs.writeFileSync(path.join(find, "ulid.ts"), 'import { randomBytes } from "node:crypto";\nexport const y = typeof randomBytes;\n');
    for (const [rel, content] of Object.entries(files)) {
      const p = path.join(dir, rel);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, content);
    }
    // Checker resolves repo root from its own path, so copy it into fixture.
    const scriptDir = path.join(dir, "scripts");
    fs.mkdirSync(scriptDir, { recursive: true });
    fs.copyFileSync(checker, path.join(scriptDir, "partition-dependency-check.mjs"));
    fs.symlinkSync(path.join(root, "node_modules"), path.join(dir, "node_modules"), "dir");
    const r = spawnSync(process.execPath, [path.join(scriptDir, "partition-dependency-check.mjs")], { cwd: dir, encoding: "utf8" });
    return { status: r.status, output: `${r.stdout}\n${r.stderr}` };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("partition-dependency-check: current partition sources pass", () => {
  const r = spawnSync(process.execPath, [checker], { cwd: root, encoding: "utf8" });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stdout, /PASS/);
});

test("partition-dependency-check: nested disallowed runtime import fails closed", () => {
  const r = runCheckerInFixture({
    "src/partition/nested/bad.ts": 'import { writeFileSync } from "node:fs";\nexport const z = writeFileSync;\n',
  });
  assert.notEqual(r.status, 0);
  assert.match(r.output, /node:fs/);
});

test("partition-dependency-check: dynamic import and Function forms fail", () => {
  const dyn = runCheckerInFixture({
    "src/partition/a.ts": 'export async function f(s: string) { return import(s); }\n',
  });
  assert.notEqual(dyn.status, 0);
  assert.match(dyn.output, /dynamic import/);
  const fn = runCheckerInFixture({
    "src/partition/a.ts": 'export function f(c: string) { return Function(c)(); }\n',
  });
  assert.notEqual(fn.status, 0);
  assert.match(fn.output, /Function/);
});

test("partition-dependency-check: empty controlled root fails", () => {
  const r = runCheckerInFixture({});
  assert.notEqual(r.status, 0);
  assert.match(r.output, /no .ts sources|missing/);
});


test("partition-dependency-check: inline type specifier still loads runtime module", () => {
  const r = runCheckerInFixture({
    "src/partition/a.ts": 'import { type T } from "../findings/intake.js";\nexport const x = 1;\n',
    "src/findings/intake.ts": 'import "node:fs";\nexport type T = string;\n',
  });
  assert.notEqual(r.status, 0);
  assert.match(r.output, /outside partition\/trusted policy|intake/);
});

test("partition-dependency-check: default node:crypto import is not a checker crash", () => {
  const r = runCheckerInFixture({
    "src/partition/a.ts": 'import crypto from "node:crypto";\nexport const x = crypto;\n',
  });
  assert.equal(r.status, 0, r.output);
});

test("partition-dependency-check: bare getBuiltinModule reference and import-type query fail", () => {
  const ref = runCheckerInFixture({
    "src/partition/a.ts": 'declare const process: any;\ndeclare function take(x: unknown): void;\ntake(process.getBuiltinModule);\n',
  });
  assert.notEqual(ref.status, 0);
  assert.match(ref.output, /getBuiltinModule/);
  const ty = runCheckerInFixture({
    "src/partition/a.ts": 'export type T = import("node:fs").Stats;\n',
  });
  assert.notEqual(ty.status, 0);
  assert.match(ty.output, /import-type/);
});

test("partition-dependency-check: trusted module dynamic import fails", () => {
  const r = runCheckerInFixture({
    "src/partition/a.ts": 'import "../findings/ulid.js";\nexport const x = 1;\n',
    "src/findings/ulid.ts": 'export const f = () => import("node:fs");\n',
  });
  assert.notEqual(r.status, 0);
  assert.match(r.output, /dynamic import/);
});

test("partition-dependency-check: extensionless NodeNext specifier fails", () => {
  const r = runCheckerInFixture({
    "src/partition/a.ts": 'import \"./b\";\nexport const x = 1;\n',
    "src/partition/b.ts": 'export const y = 1;\n',
  });
  assert.notEqual(r.status, 0);
  assert.match(r.output, /unresolved/);
});

test("partition-dependency-check: export type is erased, not a runtime edge", () => {
  const r = runCheckerInFixture({
    "src/partition/a.ts": 'export type { T } from "../findings/intake.js";\n',
    "src/findings/intake.ts": 'export type T = string;\n',
  });
  assert.equal(r.status, 0, r.output);
});

test("partition-dependency-check: inline type re-export still loads runtime module", () => {
  const r = runCheckerInFixture({
    "src/partition/a.ts": 'export { type T } from "../findings/intake.js";\n',
    "src/findings/intake.ts": 'import "node:fs";\nexport type T = string;\n',
  });
  assert.notEqual(r.status, 0);
  assert.match(r.output, /outside partition\/trusted policy|intake/);
});

test("partition-dependency-check: export type star is erased", () => {
  const r = runCheckerInFixture({
    "src/partition/a.ts": 'export type * from "../findings/intake.js";\n',
    "src/findings/intake.ts": 'export type T = string;\n',
  });
  assert.equal(r.status, 0, r.output);
});

test("partition-dependency-check: in-policy import-type query resolves", () => {
  const r = runCheckerInFixture({
    "src/partition/a.ts": 'export type T = import("./b.js").T;\n',
    "src/partition/b.ts": 'export type T = string;\n',
  });
  assert.equal(r.status, 0, r.output);
});

test("partition-dependency-check: relative edge through symlinked ancestor fails", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tre-partition-dep-link-"));
  try {
    const part = path.join(dir, "src/partition");
    const find = path.join(dir, "src/findings");
    fs.mkdirSync(path.join(part, "nested"), { recursive: true });
    fs.mkdirSync(find, { recursive: true });
    fs.writeFileSync(path.join(find, "records.ts"), "export const x = 1;\n");
    fs.writeFileSync(path.join(find, "ulid.ts"), 'import { randomBytes } from "node:crypto";\nexport const y = typeof randomBytes;\n');
    fs.writeFileSync(path.join(part, "nested/b.ts"), "export const y = 1;\n");
    fs.symlinkSync(path.join(part, "nested"), path.join(part, "alias"), "dir");
    fs.writeFileSync(path.join(part, "a.ts"), 'import "../partition/alias/b.js";\nexport const x = 1;\n');
    const scriptDir = path.join(dir, "scripts"); fs.mkdirSync(scriptDir, { recursive: true });
    fs.copyFileSync(checker, path.join(scriptDir, "partition-dependency-check.mjs"));
    fs.symlinkSync(path.join(root, "node_modules"), path.join(dir, "node_modules"), "dir");
    const r = spawnSync(process.execPath, [path.join(scriptDir, "partition-dependency-check.mjs")], { cwd: dir, encoding: "utf8" });
    assert.notEqual(r.status, 0);
    assert.match(`${r.stdout}\n${r.stderr}`, /symlink/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("partition-dependency-check: bare loader identifier references fail (cycle C1)", () => {
  // NOTE (cycle C7): `declare const require` is an ambient declaration
  // of the name, not a value binding the checker can scope-exempt --
  // such fixtures previously borrowed the global via declare. The bare
  // global references are exercised without any declaration now; the
  // declared-shadow exemption is pinned by the C7 test below.
  for (const src of [
    'export function f() { return require; }\n',
    'export function f() { return eval; }\n',
    'export function f() { return Function; }\n',
    'const r = require; export const x = r;\n',
  ]) {
    const r = runCheckerInFixture({ "src/partition/a.ts": src });
    assert.notEqual(r.status, 0, src);
    assert.match(r.output, /bare .* reference is rejected/);
  }
});

test("partition-dependency-check: computed getBuiltinModule access fails (cycle C1)", () => {
  const r = runCheckerInFixture({
    "src/partition/a.ts": 'declare const process: any;\nexport function f(n: string) { return process["getBuiltinModule"](n); }\n',
  });
  assert.notEqual(r.status, 0);
  assert.match(r.output, /getBuiltinModule/);
});

test("partition-dependency-check: type-position Function does not false-fire (cycle C1)", () => {
  const r = runCheckerInFixture({
    "src/partition/a.ts": 'export function f(cls: Function) { return typeof cls; }\n',
  });
  assert.equal(r.status, 0, r.output);
});

test("partition-dependency-check: uppercase .TS extension fails closed (cycle C1)", () => {
  const r = runCheckerInFixture({
    "src/partition/a.ts": 'export const ok = 1;\n',
    "src/partition/B.TS": 'export const x = 1;\n',
  });
  assert.notEqual(r.status, 0);
  assert.match(r.output, /unsupported executable extension/);
});

test("partition-dependency-check: member-form loader calls fail (cycle C2)", () => {
  for (const src of [
    'declare const global: any; export function f() { return global.require("fs"); }\n',
    'declare const o: any; export function f() { return o["createRequire"]("x"); }\n',
    'export function f() { return createRequire; }\n',
    'declare function createRequire(x: any): any; export function f(c: string) { return new (globalThis as any)["Function"](c)(); }\n',
  ]) {
    const r = runCheckerInFixture({ "src/partition/a.ts": src });
    assert.notEqual(r.status, 0, src);
  }
});

test("partition-dependency-check: ordinary member data access is not a loader call (cycle C2)", () => {
  const r = runCheckerInFixture({
    "src/partition/a.ts": 'export const o = { Function: 1, eval: 2, require: 3 }; export const x = o.Function + o.eval + o.require;\n',
  });
  assert.equal(r.status, 0, r.output);
});

test("partition-dependency-check: ambient declarations and reference directives fail (cycle C3)", () => {
  const amb = runCheckerInFixture({
    "src/partition/a.ts": 'declare module "node:fs" { export const x: number; } export const y = 1;\n',
  });
  assert.notEqual(amb.status, 0);
  assert.match(amb.output, /ambient module declaration/);
  const ref = runCheckerInFixture({
    "src/partition/a.ts": '/// <reference path="../findings/intake.ts" />\nexport const x = 1;\n',
    "src/findings/intake.ts": 'export const z = 1;\n',
  });
  assert.notEqual(ref.status, 0);
  assert.match(ref.output, /reference directive/);
});

test("partition-dependency-check: dot-form and template-literal global loader access fail (cycle C6)", () => {
  for (const src of [
    'export function f(c: string) { return (globalThis as any).Function(c)(); }\n',
    'export function f(c: string) { return (globalThis as any)?.Function?.(c); }\n',
    'export function f(c: string) { return (globalThis as any)[`Function`](c); }\n',
    'export function f(c: string) { return (globalThis as any)[`eval`](c); }\n',
  ]) {
    const r = runCheckerInFixture({ "src/partition/a.ts": src });
    assert.notEqual(r.status, 0, src);
    assert.match(r.output, /global .* (property|computed) access is rejected/);
  }
});

test("partition-dependency-check: scope-declared shadow names are exempt (cycle C7)", () => {
  for (const src of [
    'export function f(Function: any) { return Function; }\n',
    'export function f() { const eval = (x: string) => x; return eval("a"); }\n',
    'function require(s: string) { return s; } export function f() { return require("x"); }\n',
    'import { createHash as createRequire } from "node:crypto"; export function f() { return createRequire; }\n',
  ]) {
    const r = runCheckerInFixture({ "src/partition/a.ts": src });
    assert.equal(r.status, 0, src + r.output);
  }
  // BUT: a shadow in an inner scope must not exempt a top-level global use.
  const leak = runCheckerInFixture({
    "src/partition/a.ts": 'export function f() { const eval = (x: string) => x; return eval("a"); }\nexport function g(c: string) { return eval(c); }\n',
  });
  assert.notEqual(leak.status, 0);
});

test("partition-dependency-check: timer-string, member-import, self-global, case fixes (cycle C7)", () => {
  const timer = runCheckerInFixture({ "src/partition/a.ts": 'setTimeout("evil()", 1); export const x = 1;\n' });
  assert.notEqual(timer.status, 0);
  assert.match(timer.output, /string-code/);
  const memberImport = runCheckerInFixture({
    "src/partition/a.ts": 'import { r } from "../findings/records.js"; export const x = r;\n',
    "src/findings/records.ts": 'export const g = (o: any) => o.import("node:fs"); export const r = 1;\n',
  });
  assert.notEqual(memberImport.status, 0);
  const selfG = runCheckerInFixture({
    "src/partition/a.ts": 'declare const self: any; export function f(c: string) { return self.Function(c); }\n',
  });
  assert.notEqual(selfG.status, 0);
  const caseSpec = runCheckerInFixture({
    "src/partition/a.ts": 'import { x } from "./B.js"; export const y = x;\n',
    "src/partition/b.ts": 'export const x = 1;\n',
  });
  assert.notEqual(caseSpec.status, 0);
  assert.match(caseSpec.output, /unresolved/);
});

test("partition-dependency-check: quality gate check 12 fails closed end-to-end (close-out)", () => {
  // Spawn the REAL gate entry point against a fixture tree: a violating
  // partition source must make scripts/quality-check.sh exit nonzero,
  // and removing the checker must fail closed (never skip).
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tre-partition-gate-"));
  try {
    const part = path.join(dir, "src/partition");
    const find = path.join(dir, "src/findings");
    fs.mkdirSync(part, { recursive: true });
    fs.mkdirSync(find, { recursive: true });
    fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
    fs.mkdirSync(path.join(dir, "docs"), { recursive: true });
    fs.writeFileSync(path.join(find, "records.ts"), "export const r = 1;\n");
    fs.writeFileSync(path.join(find, "ulid.ts"), 'import { randomBytes } from "node:crypto"; export const u = typeof randomBytes;\n');
    fs.writeFileSync(path.join(part, "a.ts"), 'import { writeFileSync } from "node:fs"; export const x = writeFileSync;\n');
    for (const f of ["quality-check.sh", "partition-dependency-check.mjs", "check-deps.mjs", "g5-gr-selfcheck.mjs", "g1-ndr-selfcheck.mjs"]) {
      const src = path.join(root, "scripts", f);
      if (fs.existsSync(src)) fs.copyFileSync(src, path.join(dir, "scripts", f));
    }
    // Minimal docs/11 the contract check may read; if absent the gate
    // must still reach check 12's failure (aggregate nonzero either way).
    fs.symlinkSync(path.join(root, "node_modules"), path.join(dir, "node_modules"), "dir");
    fs.copyFileSync(path.join(root, "package.json"), path.join(dir, "package.json"));
    if (fs.existsSync(path.join(root, "package-lock.json"))) fs.copyFileSync(path.join(root, "package-lock.json"), path.join(dir, "package-lock.json"));
    const gateSh = path.join(dir, "scripts/quality-check.sh");
    const run = () => {
      const r = spawnSync("sh", [gateSh], { cwd: dir, encoding: "utf8", timeout: 120000 });
      return { status: r.status, out: `${r.stdout}\n${r.stderr}` };
    };
    const violating = run();
    assert.notEqual(violating.status, 0, `violating fixture must fail the gate:\n${violating.out}`);
    assert.match(violating.out, /check 12 FAILED/);
    // Missing checker must fail closed, not skip.
    fs.rmSync(path.join(dir, "scripts/partition-dependency-check.mjs"));
    const missing = run();
    assert.notEqual(missing.status, 0, `missing checker must fail the gate:\n${missing.out}`);
    assert.match(missing.out, /check 12 FAILED.*MISSING/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("partition-dependency-check: parse failure fails", () => {
  const r = runCheckerInFixture({
    "src/partition/a.ts": 'export const = ;\n',
  });
  assert.notEqual(r.status, 0);
  assert.match(r.output, /parse diagnostic/);
});
