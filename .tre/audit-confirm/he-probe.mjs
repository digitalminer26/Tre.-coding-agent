const snap = await import("../../dist/src/partition/snapshot.js");
const auth = await import("../../dist/src/partition/authorize.js");
const canon = await import("../../dist/src/partition/canon.js");
const filed = (id) => ({kind:"audit-finding",id,ts:0,episodeId:"ep-1",route:"code-fix",scopeRefs:["src/a.ts"],affectedNorm:null});
const {record} = snap.buildPartitionRecord({episodeId:"ep-1",cycle:1,baseCommit:"abc",id:"p1",ts:100}, [filed("f1")], "f1");
console.log("taskId undefined-explicit validator:", JSON.stringify(snap.validatePartitionRecord({...record, taskId: undefined})).slice(0,140));
try { console.log("digestOf(taskId-undef):", canon.digestOf({...record, taskId: undefined}).slice(0,12)); } catch(e){ console.log("digestOf THREW", e.code); }
const U = (n) => "01ARZ3NDEKTSV4RRFFQ69G5F" + String(n).padStart(2, "0");
const arec = auth.constructDispatchAuthorization({id:U(1),ts:100,episodeId:"ep-1",snapshotId:"p1",groupIndex:0,retainedFindings:["f1"],effectiveScope:["src"]});
const show = (label, fn) => { try { console.log(label, "->", JSON.stringify(fn()).slice(0,90)); } catch(e){ console.log(label, "THREW", e.name, e instanceof auth.AuthorizationArgsError ? "typed" : "RAW", String(e.message).slice(0,80)); } };
show("verifyScopeDigest(null)      ", () => auth.verifyScopeDigest(null));
show("pathAuthorized(null rec)    ", () => auth.pathAuthorized(null, "src/a.ts"));
show("authorizationStatus(null..) ", () => auth.authorizationStatus(null, U(1)));
show("validateDropConsumption('x')", () => auth.validateDropConsumption("x"));
show("validateDropConsumption(null)", () => auth.validateDropConsumption(null));
show("drop prefix null            ", () => auth.dropDispatchAuthorization({id:U(2),ts:100,episodeId:"ep-1",channel:"tty:x",sessionRef:null}, U(1), null));
show("revalidate groups-null snap ", () => auth.revalidateAndAuthorize({id:U(3),ts:100,episodeId:"ep-1",snapshot:{...record, groups: null},groupIndex:0,authority:{allow:["src"],deny:[]}}, [filed("f1")]));
show("revalidate authority garbage", () => auth.revalidateAndAuthorize({id:U(4),ts:100,episodeId:"ep-1",snapshot:record,groupIndex:0,authority: 42}, [filed("f1")]));
