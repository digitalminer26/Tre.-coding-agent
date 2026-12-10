import { NON_GOAL_WALLS, checkG5Totality, G5_VECTOR_PRODUCERS } from "./dist/src/partition/inventory.js";
import { readdirSync, readFileSync } from "node:fs";
const W = Object.fromEntries(NON_GOAL_WALLS.map(w=>[w.id,w]));
const p = (wall, path, source) => JSON.stringify(W[wall].check([{path, source}]));
console.log("== wall probes vs CURRENT build ==");
console.log("P1a real-inv foreign W1:", p("gr-o-no-child-process-import","other.ts",readFileSync("src/partition/inventory.ts","utf8")).length, "chars");
console.log("P2a evil-as-inventory W1-ref:", p("gr-o-no-child-process-import","inventory.ts",'const c=require("child_process");'));
console.log("P2b evil-as-inventory W3:", p("gr-o-refusals-are-verdicts-not-effects","inventory.ts","spawn('w'); doMerge(x); mintExchange();"));
console.log("P3a endsWith bypass W1:", p("gr-o-no-child-process-import","a/evil-inventory.ts",'const c=require("child_process");'));
console.log("P4 fake-seam:", p("gr-o-refusals-are-verdicts-not-effects","x.ts","type S5LogLike = {}; const log: S5LogLike = {} as any; log.appendUnit(() => []);"));
console.log("P5a type-member seam:", p("gr-o-refusals-are-verdicts-not-effects","x.ts","type X={log:S5LogLike}; function f(log:Evil){log.appendUnit(()=>[])}"));
console.log("P5b destructured:", p("gr-o-refusals-are-verdicts-not-effects","x.ts","const {appendUnit}=log; appendUnit(()=>[])"));
console.log("P5c bracket-template:", p("gr-o-refusals-are-verdicts-not-effects","x.ts","log[`appendUnit`](() => [])"));
console.log("P6a kind:'cycle'+'-boundary':", p("gr-o-no-boundary-append","x.ts","const r = { kind: 'cycle' + '-boundary' };"));
console.log("P6b variable indirection:", p("gr-o-no-boundary-append","x.ts","const k='cycle-boundary'; const r = { kind: k };"));
// totality gut tests
const dir="src/partition";
const srcs = readdirSync(dir).filter(f=>f.endsWith(".ts")).map(f=>({path:f, source:readFileSync(`${dir}/${f}`,"utf8")}));
const v0 = checkG5Totality({partitionSources: srcs});
console.log("T0 shipped totality ok:", v0.ok, v0.problems.slice(0,3));
const gutted = srcs.map(f => f.path==="inventory.ts" ? f : {path:f.path, source:f.source.replace(/gr-[a-z]-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*/g,"x")});
const v1 = checkG5Totality({partitionSources: gutted});
console.log("T1 gutted-vectors non-inv ok:", v1.ok, v1.problems.slice(0,3));
let inProd=0, absent=0;
for (const r of G5_VECTOR_PRODUCERS){ const f=srcs.find(s=>s.path===r.producerModule); if(f&&f.source.includes(r.vector)) inProd++; else absent++; }
console.log("T2 verbatim-in-producer:", inProd, "absent:", absent);
// gut refusal strings from deferral.ts
const gd = srcs.map(f => f.path==="deferral.ts" ? {path:f.path, source:"export const x=1;"} : f);
const v2 = checkG5Totality({partitionSources: gd});
console.log("T3 gut deferral.ts ok:", v2.ok, "problems:", v2.problems.length);
