const auth = await import("../../dist/src/partition/authorize.js");
const esc = await import("../../dist/src/partition/escapes.js");
const ULID = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
console.log("=== groupIndex=2^53 at construct ===");
try {
  const r = auth.constructDispatchAuthorization({id:ULID,ts:100,episodeId:"ep-1",snapshotId:"s1",groupIndex:2**53,retainedFindings:["f1"],effectiveScope:["src"]});
  console.log("MINTED groupIndex", r.groupIndex, "validate:", JSON.stringify(auth.validateDispatchAuthorizationRecord(r)));
} catch(e){ console.log("THREW", e.name, e.code ?? "", String(e.message).slice(0,120)); }
console.log("=== groupIndex inside snapshot.groups (validate) ===");
const snap = await import("../../dist/src/partition/snapshot.js");
const filed = (id) => ({kind:"audit-finding",id,ts:0,episodeId:"ep-1",route:"code-fix",scopeRefs:["src/a.ts"],affectedNorm:null});
const clean = snap.buildPartitionRecord({episodeId:"ep-1",cycle:1,baseCommit:"abc",id:"p3",ts:100}, [filed("f1")], "f1").record;
console.log("groups[0] keys:", Object.keys(clean.groups[0] ?? {}));
console.log("=== escapes minted-record digest roundtrip (surrogate taskId) ===");
const SURR = "bad\ud800id";
try {
  const rec = esc.buildEscapeEvent({id:"01ARZ3NDEKTSV4RRFFQ69G5FAV",ts:100,episodeId:"ep-1"}, {cycle:1,taskId:SURR,authId:"A1",evidenceRef:"ev",paths:["../x"]}, []);
  console.log("MINTED taskId surr; validate:", JSON.stringify(esc.validateEscapeRecord(rec)));
  const canon = await import("../../dist/src/partition/canon.js");
  try { console.log("digestOf:", canon.digestOf(rec).slice(0,12)); } catch(e){ console.log("digestOf THREW", e.code, String(e.message).slice(0,90)); }
} catch(e){ console.log("THREW", e.name, e.code ?? "", String(e.message).slice(0,120)); }
console.log("=== snapshot digestOf on surr-id record ===");
try { const canon2 = await import("../../dist/src/partition/canon.js"); console.log("digestOf:", canon2.digestOf({...clean, id:SURR}).slice(0,12)); }
catch(e){ console.log("THREW", e.code); }
