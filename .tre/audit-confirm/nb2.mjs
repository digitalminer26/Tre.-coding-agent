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
show("decl [[r]]=[[require]] ", `const [[r]] = [[require]]; r("./x.js");`);
show("forof [[r]] of [[req]] ", `for (const [[r]] of [[require]]) { r("./x.js"); }`);
show("forof [r] of [require] ", `for (const [r] of [require]) { r("./x.js"); }`);
show("forof r of [require]   ", `for (const r of [require]) { r("./x.js"); }`);
show("decl {r}={r:require}   ", `const {r} = {r: require}; r("./x.js");`);
