import { NON_GOAL_WALLS, checkNonGoalWalls, checkG5Totality } from "../../dist/src/partition/inventory.js";
import { readdirSync, readFileSync } from "node:fs";
const W = Object.fromEntries(NON_GOAL_WALLS.map(w=>[w.id,w]));
const p = (wall, path, source) => JSON.stringify(W[wall].check([{path, source}]));

// P1: are the exemptions in real inventory.ts actually NECESSARY? Run real source under a foreign path.
const realInv = readFileSync("src/partition/inventory.ts","utf8");
console.log("P1a real inventory under foreign path (W1):", p("gr-o-no-child-process-import","other.ts",realInv).slice(0,200));
console.log("P1b real inventory under foreign path (W3):", p("gr-o-refusals-are-verdicts-not-effects","other.ts",realInv).slice(0,300));
// P2: exact-path exemption — synthetic evil content claimed AS inventory.ts
console.log("P2a evil-as-inventory W1-ref:", p("gr-o-no-child-process-import","inventory.ts",'const c=require("child_process");'));
console.log("P2b evil-as-inventory W3-spawn:", p("gr-o-refusals-are-verdicts-not-effects","inventory.ts","spawn('w'); doMerge(x); mintExchange();"));
// P3: ember3#6 endsWith bypass (a/evil-inventory.ts)
console.log("P3a a/evil-inventory.ts W1:", p("gr-o-no-child-process-import","a/evil-inventory.ts",'const c=require("child_process");'));
console.log("P3b a/evil-inventory.ts W3-P13:", p("gr-o-refusals-are-verdicts-not-effects","a/evil-inventory.ts","mintExchange({});"));
// P4: terra3#2 fake-seam probe
console.log("P4 fake seam:", p("gr-o-refusals-are-verdicts-not-effects","x.ts","type S5LogLike = {}; const log: S5LogLike = {} as any; log.appendUnit(() => []);"));
// P5: ember3#5 scope-crossing seam + destructured + bracket-template
console.log("P5a type-member seam:", p("gr-o-refusals-are-verdicts-not-effects","x.ts","type X={log:S5LogLike}; function f(log:Evil){log.appendUnit(()=>[])}"));
console.log("P5b destructured:", p("gr-o-refusals-are-verdicts-not-effects","x.ts","const {appendUnit}=log; appendUnit(()=>[])"));
console.log("P5c bracket-template:", p("gr-o-refusals-are-verdicts-not-effects","x.ts","log[`appendUnit`](() => [])"));
// P6: terra3#5 boundary split point
console.log("P6a kind:'cycle'+'-boundary':", p("gr-o-no-boundary-append","x.ts","const r = { kind: 'cycle' + '-boundary' };"));
console.log("P6b variable indirection:", p("gr-o-no-boundary-append","x.ts","const k='cycle-boundary'; const r = { kind: k };"));
