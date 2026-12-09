const snap = await import("../../dist/src/partition/snapshot.js");
const auth = await import("../../dist/src/partition/authorize.js");
const canon = await import("../../dist/src/partition/canon.js");
const SURR = "bad\ud800id";
const ULID = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
const filed = (id) => ({kind:"audit-finding",id,ts:0,episodeId:"ep-1",route:"code-fix",scopeRefs:["src/a.ts"],affectedNorm:null});
const clean = snap.buildPartitionRecord({episodeId:"ep-1",cycle:1,baseCommit:"abc",id:"p-e",ts:100}, [filed("f1"), filed("f2")], "f2").record;
const V = (label, rec) => console.log(label, JSON.stringify(snap.validatePartitionRecord(rec)));
console.log("clean:", JSON.stringify(snap.validatePartitionRecord(clean)));
console.log("=== sparse arrays ===");
V("groups sparse [g,,g2]      ", {...clean, groups:[clean.groups[0], , clean.groups[0]]});
const g0 = clean.groups[0];
V("scope sparse [s,,x]        ", {...clean, groups:[{...g0, scope:["src/a.ts", , "src/b.ts"]}]});
V("members sparse [f1,,f2]    ", {...clean, groups:[{...g0, members:["f1", , "f2"]}]});
V("members dup across groups  ", {...clean, groups:[{members:["f1"],scope:["src/a.ts"]},{members:["f1"],scope:["src/b.ts"]}]});
console.log("=== builder taskId surrogate ===");
try { const r = snap.buildPartitionRecord({episodeId:"ep-1",cycle:1,baseCommit:"abc",id:"p-e2",ts:100,taskId:SURR}, [filed("f1")], "f1"); console.log("MINTED taskId surr; validate:", JSON.stringify(snap.validatePartitionRecord(r.record))); }
catch(e){ console.log("THREW", e.name, String(e.message).slice(0,110)); }
console.log("=== authorize: construct duplicate retainedFindings ===");
try { const r = auth.constructDispatchAuthorization({id:ULID,ts:100,episodeId:"ep-1",snapshotId:"s1",groupIndex:0,retainedFindings:["f1","f1"],effectiveScope:["src"]}); console.log("MINTED dup retained; validate:", JSON.stringify(auth.validateDispatchAuthorizationRecord(r))); }
catch(e){ console.log("THREW", e.name, e.code ?? "", String(e.message).slice(0,100)); }
console.log("=== authorize: validator taskId surrogate (field exists in wire set) ===");
const arec = auth.constructDispatchAuthorization({id:ULID,ts:100,episodeId:"ep-1",snapshotId:"s1",groupIndex:0,retainedFindings:["f1"],effectiveScope:["src"]});
console.log("taskId surr:", JSON.stringify(auth.validateDispatchAuthorizationRecord({...arec, taskId:SURR})).slice(0,260));
console.log("taskId num  :", JSON.stringify(auth.validateDispatchAuthorizationRecord({...arec, taskId:123})).slice(0,260));
console.log("=== drop-act envelope: surrogate episodeId/channel ===");
try { auth.dropDispatchAuthorization({id:ULID,ts:100,episodeId:SURR,channel:"tty:x",sessionRef:null}, "someauth", [arec]); console.log("MINTED surr episodeId?!"); }
catch(e){ console.log("THREW", e.name, e.code ?? "", String(e.message).slice(0,120)); }
try { const r = auth.dropDispatchAuthorization({id:ULID,ts:100,episodeId:"ep-1",channel:"tty:x",sessionRef:SURR}, ULID, [arec]); console.log("MINTED drop act sessionRef surr; validate-drop?", JSON.stringify(r.sessionRef)); }
catch(e){ console.log("drop surr sessionRef THREW", e.name, e.code ?? "", String(e.message).slice(0,120)); }
