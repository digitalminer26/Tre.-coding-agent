// Orchestrator's own boundary sweep on cbac723+fixes (extractor slice).
import fs from "node:fs"; import path from "node:path"; import vm from "node:vm";
import ts from "typescript";
import { createRequire } from "node:module";
const text = fs.readFileSync("dist/test/partition-boundary.test.js", "utf8");
const start = Math.min(text.indexOf("function collectRequireAliases("), text.indexOf("function moduleRefsFromSource("));
const end = text.indexOf("\ntest(", start);
const env = { console, path, ts, createRequire, REPO: process.cwd() };
vm.createContext(env);
vm.runInContext(text.slice(start, end).replace(/export\s+/g, "").replace(/const PARTITION_(COMPILED_)?DIR =[^;]+;/g, "").replace(/const REPO =[^;]+;/g, ""), env);
const show = (label, src) => {
  const refs = env.moduleRefsFromSource(src, "f.ts");
  console.log(label, JSON.stringify(refs.map(r => r.spec ?? (r.evalLoader ? "EVAL" : r.nonliteral ? "NONLIT" : "?"))));
};
// New-form hunts beyond KB-1..5:
show("reflect-apply vm     ", `import vm from "node:vm"; Reflect.apply(vm.runInThisContext, null, ["1"]);`);
show("reflect-construct W  ", `import {Worker} from "node:worker_threads"; Reflect.construct(Worker, ["./w.mjs"]);`);
show("globalThis vm member ", `import("node:vm").then(m => m.runInThisContext("1"));`);
show("dyn import CR result ", `import {createRequire} from "node:module"; const r = createRequire(import.meta.url); r("node:vm").runInThisContext("1");`);
show("optional chain vm    ", `import vm from "node:vm"; vm?.runInThisContext?.("1");`);
show("batched execFile node", `import {execFileSync} from "node:child_process"; execFileSync(process.execPath, ["-e", "x"]);`);
show("vm via destructure   ", `import vm from "node:vm"; const {runInThisContext} = vm; runInThisContext("1");`);
show("Worker via destructure", `import wt from "node:worker_threads"; const {Worker} = wt; new Worker("./w.mjs");`);
show("ctrl plain require   ", `const x = require("./x.js");`);
