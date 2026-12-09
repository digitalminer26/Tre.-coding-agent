const auth = await import("../../dist/src/partition/authorize.js");
const esc = await import("../../dist/src/partition/escapes.js");
const scope = await import("../../dist/src/partition/scope.js");
const SURR = "bad\ud800id";
const U = (n) => "01ARZ3NDEKTSV4RRFFQ69G5F" + String(n).padStart(2, "0");
const arec = auth.constructDispatchAuthorization({id:U(1),ts:100,episodeId:"ep-1",snapshotId:"s1",groupIndex:0,retainedFindings:["f1"],effectiveScope:["src"]});
console.log("=== drop-act envelope strings (fresh ids) ===");
for (const [label, env] of [
  ["episodeId surr", {id:U(2),ts:100,episodeId:SURR,channel:"tty:x",sessionRef:null}],
  ["channel surr",   {id:U(3),ts:100,episodeId:"ep-1",channel:"tty:" + SURR,sessionRef:null}],
  ["sessionRef surr",{id:U(4),ts:100,episodeId:"ep-1",channel:"tty:x",sessionRef:SURR}],
  ["sessionRef num", {id:U(5),ts:100,episodeId:"ep-1",channel:"tty:x",sessionRef:42}],
]) {
  try { const r = auth.dropDispatchAuthorization(env, U(1), [arec]); console.log(label, "MINTED", JSON.stringify({ep:r.episodeId, ch:r.channel, sr:r.sessionRef})); }
  catch(e){ console.log(label, "THREW", e.code ?? e.name, String(e.message).slice(0,100)); }
}
console.log("=== escapes act envelope: episodeId/channel surrogate ===");
const prefix0 = [{kind:"scope-escape",schema:"tre-supervisor/1",id:U(9),ts:100,episodeId:"ep-1",cycle:1,taskId:"T1",authId:"A1",paths:["../x"],evidenceRef:"ev"}];
for (const [label, env] of [
  ["episodeId surr", {id:U(10),ts:100,episodeId:SURR,channel:"tty:x",sessionRef:null}],
  ["channel surr",   {id:U(11),ts:100,episodeId:"ep-1",channel:"tty:" + SURR,sessionRef:null}],
  ["episodeId num",  {id:U(12),ts:100,episodeId:42,channel:"tty:x",sessionRef:null}],
]) {
  try { const r = esc.constructWaiverAct(env, U(20), U(9), prefix0); console.log(label, "MINTED"); }
  catch(e){ console.log(label, "THREW", e.code ?? e.name, String(e.message).slice(0,110)); }
}
console.log("=== scope.validateScopeRef / validateScopeRefs ===");
console.log(Object.keys(scope).filter(k => /valid|scope/i.test(k)).join(", "));
for (const v of [["src/a.ts"], [SURR], ["src/" + SURR], [""], [42]]) {
  try { console.log(JSON.stringify(v.map(x => typeof x === "string" ? x.slice(0,12) : x)), "->", JSON.stringify(scope.validateScopeRefs(v))); }
  catch(e){ console.log("THREW", e.name, String(e.message).slice(0,90)); }
}
// sparse scopeRefs through validateScopeRefs
const sparse = ["src/a.ts", , "src/b.ts"];
try { console.log("sparse ->", JSON.stringify(scope.validateScopeRefs(sparse))); } catch(e){ console.log("sparse THREW", String(e.message).slice(0,90)); }
