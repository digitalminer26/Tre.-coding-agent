import fs from "node:fs"; import path from "node:path"; import vm from "node:vm";
import ts from "typescript";
import { createRequire } from "node:module";
const text = fs.readFileSync("dist/test/partition-boundary.test.js", "utf8");
const start = Math.min(text.indexOf("function collectRequireAliases("), text.indexOf("function moduleRefsFromSource("));
const end = text.indexOf("\ntest(", start);
const env = { console, path, ts, createRequire, REPO: process.cwd() };
vm.createContext(env);
vm.runInContext(text.slice(start, end).replace(/export\s+/g, "").replace(/const PARTITION_(COMPILED_)?DIR =[^;]+;/g, "").replace(/const REPO =[^;]+;/g, ""), env);
const refsOf = (src) => env.moduleRefsFromSource(src, "f.ts").map(r => r.spec ?? (r.evalLoader ? "EVAL" : r.nonliteral ? "NONLIT" : "?"));
const cases = [
  ["IIFE bare        ", `import {createRequire} from "node:module"; createRequire(import.meta.url)("./x.js");`],
  ["IIFE renamed     ", `import {createRequire as cr} from "node:module"; cr(import.meta.url)("./x.js");`],
  ["IIFE member      ", `import M from "node:module"; M.createRequire(import.meta.url)("./x.js");`],
  ["IIFE computed    ", `import M from "node:module"; M["createRequire"](import.meta.url)("./x.js");`],
  ["IIFE paren       ", `import {createRequire} from "node:module"; (createRequire(import.meta.url))("./x.js");`],
  ["vm aliased f     ", `import vm from "node:vm"; const f = vm.runInThisContext; f("1");`],
  ["Worker aliased W ", `import {Worker} from "node:worker_threads"; const W = Worker; new W("./w.mjs");`],
  ["vm.Script aliased", `import vm from "node:vm"; const S = vm.Script; new S("1");`],
  ["bare ctrl eval   ", `const e = eval; e("1");`],
];
for (const [label, src] of cases) console.log(label, JSON.stringify(refsOf(src)));
