import fs from "node:fs"; import path from "node:path"; import vm from "node:vm";
import ts from "typescript";
import { createRequire } from "node:module";
const text = fs.readFileSync("dist/test/partition-boundary.test.js", "utf8");
const start = Math.min(text.indexOf("function unparenSafe("), text.indexOf("function moduleRefsFromSource("));
const end = text.indexOf("\ntest(", start);
const env = { console, path, ts, createRequire, REPO: process.cwd() };
vm.createContext(env);
vm.runInContext(text.slice(start, end).replace(/export\s+/g, "").replace(/const PARTITION_(COMPILED_)?DIR =[^;]+;/g, "").replace(/const REPO =[^;]+;/g, ""), env);
const show = (label, src) => {
  const refs = env.moduleRefsFromSource(src, "f.ts");
  console.log(label, JSON.stringify(refs.map(r => r.spec ?? (r.evalLoader ? "EVAL" : r.nonliteral ? "NONLIT" : "?"))));
};
show("destructure default vm ", `import vm from "node:vm"; const {runInThisContext: f = vm.runInThisContext} = {}; f("1");`);
show("array default vm       ", `import vm from "node:vm"; const [f = vm.runInThisContext] = []; f("1");`);
show("destructure default req", `const {r = require} = {}; r("./x.js");`);
show("assign default-pat     ", `import vm from "node:vm"; let f; ({runInThisContext: f} = vm); f("1");`);
show("ctrl direct vm         ", `import vm from "node:vm"; vm.runInThisContext("1");`);
