// Orchestrator escapes sweep on 3ecc63b+ME fixes: LE/ME regression checks.
import { buildEscapeEvent, buildResolutionRecord, buildWaiverRecord, constructResolutionAct, constructWaiverAct, foldEscapeStates, boundaryVerdict, validateEscapeRecord, EscapeArgsError } from "../../dist/src/partition/escapes.js";
import { digestOf } from "../../dist/src/partition/canon.js";
const U = (n) => "01ARZ3NDEKTSV4RRFFQ69G5F" + String(n).padStart(2, "0");
const EP = "ep-1", TTY = "tty:/dev/tty1";
const OI = { ownerIdentity: { authority: TTY, channelIsCharacterDevice: true } };
const E1 = U(1), R1 = U(3), W1 = U(4);
const escRec = (over = {}) => ({kind:"scope-escape",schema:"tre-supervisor/1",id:E1,ts:100,episodeId:EP,cycle:1,taskId:"T1",authId:"A1",paths:["../x"],evidenceRef:"ev",...over});
const show = (label, fn) => { try { const r = fn(); console.log(label, "MINTED", JSON.stringify(r).slice(0, 80)); } catch(e){ console.log(label, "REFUSED", e.code ?? e.name, String(e.message).slice(0, 90)); } };
// ME-1 arms
show("ME-1 resRec vs paths[]      ", () => buildResolutionRecord({id:R1,ts:200,episodeId:EP}, {escapeId:E1,taskId:"T1",decision:"reverted",authId:"A1",authority:TTY,note:"n"}, [escRec({paths:[]})]));
show("ME-1 waivRec vs cycle -1    ", () => buildWaiverRecord({id:W1,ts:200,episodeId:EP}, {escapeId:E1,authority:TTY}, [escRec({cycle:-1})]));
show("ME-1 resRec vs good (ctrl)  ", () => buildResolutionRecord({id:R1,ts:200,episodeId:EP}, {escapeId:E1,taskId:"T1",decision:"reverted",authId:"A1",authority:TTY,note:"n"}, [escRec()]));
// ME-3 arms
show("ME-3 sessRef 700K           ", () => constructWaiverAct({id:U(5),ts:100,episodeId:EP,channel:TTY,sessionRef:"x".repeat(700*1024)}, W1, E1, [escRec()]));
show("ME-3 channel 700K           ", () => constructWaiverAct({id:U(6),ts:100,episodeId:EP,channel:"tty:"+"x".repeat(700*1024),sessionRef:null}, W1, E1, [escRec()]));
show("ME-3 sessRef small (ctrl)   ", () => constructWaiverAct({id:U(7),ts:100,episodeId:EP,channel:TTY,sessionRef:"ok"}, W1, E1, [escRec()]));
// LE-3 arms (regression)
show("LE-3 act vs paths[]         ", () => constructWaiverAct({id:U(8),ts:100,episodeId:EP,channel:TTY,sessionRef:null}, W1, E1, [escRec({paths:[]})]));
show("LE-1 act taskId=42          ", () => constructResolutionAct({id:U(9),ts:100,episodeId:EP,channel:TTY,sessionRef:null}, R1, {escapeId:E1,taskId:42,decision:"reverted",authId:"A1",note:"n"}, [escRec()]));
// fold verdict spot checks
const good = [escRec()];
const f = foldEscapeStates(good, EP, OI);
console.log("fold open escape         ", f.escapes.map(e=>e.state).join(","), "needsOwner:", boundaryVerdict(good, EP, OI).needsOwner);
