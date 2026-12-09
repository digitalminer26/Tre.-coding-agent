const esc = await import("../../dist/src/partition/escapes.js");
const auth = await import("../../dist/src/partition/authorize.js");
const U = (n) => "01ARZ3NDEKTSV4RRFFQ69G5F" + String(n).padStart(2, "0");
const EP = "ep-1", TTY = "tty:/dev/tty1";
const OI = { ownerIdentity: { authority: TTY, channelIsCharacterDevice: true } };
const E1 = U(1), E2 = U(2), R1 = U(3), W1 = U(4), A1 = U(5), A2 = U(6);
const escape = (over = {}) => ({kind:"scope-escape",schema:"tre-supervisor/1",id:E1,ts:100,episodeId:EP,cycle:1,taskId:"T1",authId:"AU1",paths:["../x.ts"],evidenceRef:"ev",...over});
const res = (over = {}) => ({kind:"scope-escape-resolution",schema:"tre-supervisor/1",id:R1,ts:200,episodeId:EP,escapeId:E1,taskId:"T1",decision:"reverted",authId:"AU1",authority:TTY,note:"n",...over});
const wv = (over = {}) => ({kind:"scope-escape-waiver",schema:"tre-supervisor/1",id:W1,ts:210,episodeId:EP,escapeId:E1,authority:TTY,...over});
const canon = await import("../../dist/src/partition/canon.js");
const resAct = (rec, aid, payloadOver = {}) => {
  const payload = {escapeId: rec.escapeId, taskId: rec.taskId, decision: rec.decision, authId: rec.authId, noteDigest: canon.digestOf(String(rec.note)), ...payloadOver};
  return {kind:"owner-act",schema:"tre-supervisor/1",id:aid,ts:201,episodeId:EP,op:"scope-escape-resolution",payload,payloadDigest:auth.ownerActPayloadDigest("scope-escape-resolution", payload),channel:TTY,sessionRef:null,effectRecordIds:[rec.id]};
};
const waivAct = (rec, aid) => {
  const payload = {escapeId: rec.escapeId};
  return {kind:"owner-act",schema:"tre-supervisor/1",id:aid,ts:211,episodeId:EP,op:"scope-escape-waiver",payload,payloadDigest:auth.ownerActPayloadDigest("scope-escape-waiver", payload),channel:TTY,sessionRef:null,effectRecordIds:[rec.id]};
};
const show = (label, prefix) => {
  const f = esc.foldEscapeStates(prefix, EP, OI);
  const v = esc.boundaryVerdict(prefix, EP, OI);
  console.log(label, "| states:", f.escapes.map(e=>e.state).join(","), "| faults:", f.integrityFaults.length, "| needsOwner:", v.needsOwner, "| errors:", f.errors.length);
};
// Verdict-sanity controls
show("clean resolution        ", [escape(), res(), resAct(res(), A1)]);
show("clean waiver            ", [escape(), wv(), waivAct(wv(), A2)]);
show("double consumption      ", [escape(), res(), resAct(res(), A1), resAct(res(), A2)]);
show("res then waiver         ", [escape(), res(), resAct(res(), A1), wv(), waivAct(wv(), A2)]);
show("bare act (no record)    ", [escape(), resAct(res(), A1)]);
show("bare record (no act)    ", [escape(), res()]);
show("wrong taskId resolution ", [escape(), res(), resAct(res(), A1, {taskId:"T-OTHER"})]);
show("double-divergent escapes", [escape(), escape({taskId:"T2"}), escape({taskId:"T3"})]);
show("identical dup escape    ", [escape(), escape(), res(), resAct(res(), A1)]);
show("divergent dup + res(2nd)", [escape(), escape({taskId:"T2"}), res({taskId:"T2"}), resAct(res({taskId:"T2"}), A1)]);
console.log("=== mint agreement: episodeId siblings (CE-1 class) ===");
const tries = [
  ["buildEscapeEvent ep=''      ", () => esc.buildEscapeEvent({id:U(20),ts:100,episodeId:""}, {cycle:1,taskId:"T1",authId:"AU1",evidenceRef:"ev",paths:["../x"]}, [])],
  ["buildResolutionRecord ep='' ", () => esc.buildResolutionRecord({id:U(21),ts:100,episodeId:""}, {escapeId:E1,taskId:"T1",decision:"reverted",authId:"AU1",authority:TTY,note:"n"}, [escape()])],
  ["buildWaiverRecord ep=''     ", () => esc.buildWaiverRecord({id:U(22),ts:100,episodeId:""}, {escapeId:E1,authority:TTY}, [escape()])],
  ["constructWaiverAct ep=''    ", () => esc.constructWaiverAct({id:U(23),ts:100,episodeId:"",channel:TTY,sessionRef:null}, W1, E1, [escape()])],
  ["buildEscapeEvent taskId=42  ", () => { const r = esc.buildEscapeEvent({id:U(24),ts:100,episodeId:EP}, {cycle:1,taskId:42,authId:"AU1",evidenceRef:"ev",paths:["../x"]}, []); return r; }],
  ["constructResAct taskId=42   ", () => esc.constructResolutionAct({id:U(25),ts:100,episodeId:EP,channel:TTY,sessionRef:null}, R1, {escapeId:E1,taskId:42,decision:"reverted",authId:"AU1",note:"n"}, [escape()])],
  ["constructResAct authId=''   ", () => esc.constructResolutionAct({id:U(26),ts:100,episodeId:EP,channel:TTY,sessionRef:null}, R1, {escapeId:E1,taskId:"T1",decision:"reverted",authId:"",note:"n"}, [escape()])],
];
for (const [label, fn] of tries) {
  try { const r = fn(); console.log(label, "MINTED", JSON.stringify(r).slice(0, 110)); }
  catch(e){ console.log(label, "REFUSED", e.code ?? e.name, String(e.message).slice(0, 95)); }
}
