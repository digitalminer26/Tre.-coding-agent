const snap = await import("../../dist/src/partition/snapshot.js");
const esc = await import("../../dist/src/partition/escapes.js");
const auth = await import("../../dist/src/partition/authorize.js");
const canon = await import("../../dist/src/partition/canon.js");
const filed = (id) => ({kind:"audit-finding",id,ts:0,episodeId:"ep-1",route:"code-fix",scopeRefs:["src/a.ts"],affectedNorm:null});
const SURR = "bad\ud800id";
console.log("=== P1: snapshot builder with lone-surrogate args ===");
for (const [label, args] of [
  ["episodeId surr", {episodeId:SURR,cycle:1,baseCommit:"abc",id:"p1",ts:100}],
  ["id surr", {episodeId:"ep-1",cycle:1,baseCommit:"abc",id:SURR,ts:100}],
  ["baseCommit surr", {episodeId:"ep-1",cycle:1,baseCommit:SURR,id:"p2",ts:100}],
]) {
  try { const r = snap.buildPartitionRecord(args, [filed("f1")], "f1"); console.log(label, "MINTED id=", JSON.stringify(r.record.id)); }
  catch(e){ console.log(label, "THREW", e.name, e.code ?? "", String(e.message).slice(0,90)); }
}
console.log("=== P2: snapshot validator with surrogate fields (on a minted clean record) ===");
const clean = snap.buildPartitionRecord({episodeId:"ep-1",cycle:1,baseCommit:"abc",id:"p3",ts:100}, [filed("f1")], "f1").record;
for (const [label, rec] of [
  ["id surr", {...clean, id:SURR}],
  ["baseCommit surr", {...clean, baseCommit:SURR}],
  ["computedOver surr", {...clean, computedOverRecordId:SURR}],
  ["episodeId surr", {...clean, episodeId:SURR}],
]) console.log(label, JSON.stringify(snap.validatePartitionRecord(rec)));
console.log("=== P3: escapes validator with surrogate strings ===");
const escBase = {kind:"scope-escape",schema:"tre-supervisor/1",id:"01J0000000000000000000E5C1",ts:100,episodeId:"ep-1",cycle:1,taskId:"T1",authId:"A1",paths:["../x.ts"],evidenceRef:"ev"};
for (const [label, rec] of [
  ["taskId surr", {...escBase, taskId:SURR}],
  ["paths[0] surr", {...escBase, paths:[SURR]}],
  ["evidenceRef surr", {...escBase, evidenceRef:SURR}],
  ["episodeId surr", {...escBase, episodeId:SURR}],
]) console.log(label, JSON.stringify(esc.validateEscapeRecord(rec)));
console.log("=== P4: authorize construct groupIndex=2^53 ===");
try {
  const r = auth.constructDispatchAuthorization({id:"01J0000000000000000000AU7H",ts:100,episodeId:"ep-1",snapshotId:"s1",groupIndex:2**53,retainedFindings:["f1"],effectiveScope:["src"]});
  console.log("MINTED groupIndex", r.groupIndex);
  console.log("validate:", JSON.stringify(auth.validateDispatchAuthorizationRecord(r)));
} catch(e){ console.log("THREW", e.name, e.code ?? "", String(e.message).slice(0,110)); }
console.log("=== P5: canon accepts? ===");
for (const v of [SURR, 2**53]) { try { canon.canonicalValue(v); console.log(JSON.stringify(String(v)).slice(0,30), "accepted"); } catch(e){ console.log(JSON.stringify(String(v)).slice(0,30), "refused", e.code); } }
