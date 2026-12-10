import { checkG5Totality, G5_VECTOR_PRODUCERS } from "../../dist/src/partition/inventory.js";
import { readdirSync, readFileSync } from "node:fs";
const dir="src/partition";
const srcs = readdirSync(dir).filter(f=>f.endsWith(".ts")).map(f=>({path:f, source:readFileSync(`${dir}/${f}`,"utf8")}));
// (A) ember3#2 retest: gut gr-* vector strings from all non-inventory producers
const gutted = srcs.map(f => f.path==="inventory.ts" ? f : {path:f.path, source:f.source.replace(/gr-[a-z]-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*/g,"x")});
const v = checkG5Totality({partitionSources: gutted});
console.log("A gutted-vectors totality ok:", v.ok, v.problems.slice(0,4));
// (B) count vectors occurring verbatim in their declared producer (raw)
let inProd=0, absent=0;
for (const r of G5_VECTOR_PRODUCERS){
  const f = srcs.find(s=>s.path===r.producerModule);
  if (f && f.source.includes(r.vector)) inProd++; else absent++;
}
console.log("B vectors verbatim-in-declared-producer:", inProd, "absent:", absent, "of", G5_VECTOR_PRODUCERS.length);
