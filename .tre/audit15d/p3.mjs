const auth = await import("../../dist/src/partition/authorize.js");
console.log("validate groupIndex=2^53:");
const rec = {kind:"dispatch-authorization",schema:"tre-supervisor/1",id:"01ARZ3NDEKTSV4RRFFQ69G5FAV",ts:100,episodeId:"ep-1",snapshotId:"s1",groupIndex:2**53,retainedFindings:["f1"],effectiveScope:["src"],scopeDigest:"0".repeat(64)};
try { console.log(JSON.stringify(auth.validateDispatchAuthorizationRecord(rec)).slice(0,300)); } catch(e){ console.log("THREW", e.name, e.code ?? "", String(e.message).slice(0,120)); }
console.log("validate groupIndex=1e21:");
try { console.log(JSON.stringify(auth.validateDispatchAuthorizationRecord({...rec, groupIndex:1e21, scopeDigest:"0".repeat(64)})).slice(0,300)); } catch(e){ console.log("THREW", e.name, e.code ?? "", String(e.message).slice(0,120)); }
