const esc = await import("../../dist/src/partition/escapes.js");
const auth = await import("../../dist/src/partition/authorize.js");
const canon = await import("../../dist/src/partition/canon.js");
const U = (n) => "01ARZ3NDEKTSV4RRFFQ69G5F" + String(n).padStart(2, "0");
const EP = "ep-1", TTY = "tty:/dev/tty1";
const OI = { ownerIdentity: { authority: TTY, channelIsCharacterDevice: true } };
const E1 = U(1), R1 = U(3), A1 = U(5);
const escape = (over = {}) => ({kind:"scope-escape",schema:"tre-supervisor/1",id:E1,ts:100,episodeId:EP,cycle:1,taskId:"T1",authId:"AU1",paths:["../x.ts"],evidenceRef:"ev",...over});
console.log("=== p6e residual: act with taskId=42 (digest-valid) vs record door ===");
try {
  const payload = {escapeId:E1, taskId:42, decision:"reverted", authId:"AU1", noteDigest: canon.digestOf("n")};
  const act = esc.constructResolutionAct({id:A1,ts:100,episodeId:EP,channel:TTY,sessionRef:null}, R1, {escapeId:E1,taskId:42,decision:"reverted",authId:"AU1",note:"n"}, [escape()]);
  console.log("constructResolutionAct(taskId=42) MINTED payload.taskId =", JSON.stringify(act.payload.taskId));
} catch(e){ console.log("constructResolutionAct(taskId=42) REFUSED", e.code, String(e.message).slice(0,110)); }
console.log("=== fold: divergent privileged duplicates (resolution records) ===");
const res = (over = {}) => ({kind:"scope-escape-resolution",schema:"tre-supervisor/1",id:R1,ts:200,episodeId:EP,escapeId:E1,taskId:"T1",decision:"reverted",authId:"AU1",authority:TTY,note:"n",...over});
const resAct = (rec, aid) => {
  const payload = {escapeId: rec.escapeId, taskId: rec.taskId, decision: rec.decision, authId: rec.authId, noteDigest: canon.digestOf(String(rec.note))};
  return {kind:"owner-act",schema:"tre-supervisor/1",id:aid,ts:201,episodeId:EP,op:"scope-escape-resolution",payload,payloadDigest:auth.ownerActPayloadDigest("scope-escape-resolution", payload),channel:TTY,sessionRef:null,effectRecordIds:[rec.id]};
};
const show = (label, prefix) => {
  const f = esc.foldEscapeStates(prefix, EP, OI);
  const v = esc.boundaryVerdict(prefix, EP, OI);
  console.log(label, "| states:", f.escapes.map(e=>e.state).join(","), "| faults:", f.integrityFaults.length, "| needsOwner:", v.needsOwner);
};
show("divergent dup resolution  ", [escape(), res(), res({note:"OTHER"}), resAct(res(), A1)]);
show("identical dup resolution  ", [escape(), res(), res(), resAct(res(), A1)]);
console.log("=== identity: consumption without ownerIdentity assurance ===");
const f = esc.foldEscapeStates([escape(), res(), resAct(res(), A1)], EP, {});
const v = esc.boundaryVerdict([escape(), res(), resAct(res(), A1)], EP, {});
console.log("no-identity:", "| states:", f.escapes.map(e=>e.state).join(","), "| faults:", f.integrityFaults.length, "| needsOwner:", v.needsOwner, "| verified:", f.ownerIdentityVerified);
console.log("=== checker-unavailable: tampered act digest ===");
const bad = {...resAct(res(), A1), payloadDigest: "0".repeat(64)};
const f2 = esc.foldEscapeStates([escape(), res(), bad], EP, OI);
console.log("tampered act:", "| states:", f2.escapes.map(e=>e.state).join(","), "| faults:", f2.integrityFaults.length);
console.log("=== sparse effectRecordIds / paths holes in fold ===");
const sparseAct = {...resAct(res(), A1), effectRecordIds: new Array(1)};
show("sparse effectRecordIds    ", [escape(), res(), sparseAct]);
show("sparse paths escape       ", [escape({paths: new Array(1)}), res(), resAct(res(), A1)]);
