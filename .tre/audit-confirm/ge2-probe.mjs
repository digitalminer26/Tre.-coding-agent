const esc = await import("../../dist/src/partition/escapes.js");
const auth = await import("../../dist/src/partition/authorize.js");
const canon = await import("../../dist/src/partition/canon.js");
const U = (n) => "01ARZ3NDEKTSV4RRFFQ69G5F" + String(n).padStart(2, "0");
const TTY = "tty:/dev/tty1";
// (c) drop digest: tampered payloadDigest still drops?
const rec = auth.constructDispatchAuthorization({id:U(1),ts:100,episodeId:"ep-1",snapshotId:"s1",groupIndex:0,retainedFindings:["f1"],effectiveScope:["src"]});
const drop = auth.dropDispatchAuthorization({id:U(2),ts:100,episodeId:"ep-1",channel:TTY,sessionRef:null}, U(1), [rec]);
const tampered = {...drop, payloadDigest: "0".repeat(64)};
const st = auth.authorizationStatus([rec, tampered], "s1", 0);
console.log("tampered-digest drop status:", JSON.stringify(st).slice(0, 160));
console.log("validateDropConsumption:", JSON.stringify(auth.validateDropConsumption([rec, tampered])).slice(0, 200));
console.log("ownerActDigestValid(tampered):", auth.ownerActPayloadDigest ? "n/a" : "?");

try { console.log("verify via records intake?", typeof auth.validateDropConsumption); } catch(e) { console.log("ERR", e.message); }
// (f) authorize belt: stateful scope element double-read
let reads = 0;
const evilScope = ["src/a.ts"];
Object.defineProperty(evilScope, "0", { enumerable: true, configurable: true, get() { reads++; return reads === 1 ? "src/a.ts" : "OTHER.ts"; } });
try {
  const r2 = auth.constructDispatchAuthorization({id:U(3),ts:100,episodeId:"ep-1",snapshotId:"s1",groupIndex:0,retainedFindings:["f1"],effectiveScope:evilScope});
  console.log("stateful scope: reads=", reads, "minted scope=", JSON.stringify(r2.effectiveScope), "verify=", auth.verifyScopeDigest(r2));
} catch(e){ console.log("stateful scope REFUSED", e.name, String(e.message).slice(0,110)); }
// hostile env getter on construct
try {
  const env = { get retainedFindings() { throw new Error("hostile"); } };
  auth.constructDispatchAuthorization({id:U(4),ts:100,episodeId:"ep-1",snapshotId:"s1",groupIndex:0,retainedFindings:env.retainedFindings,effectiveScope:["src"]});
  console.log("hostile retained: MINTED?!");
} catch(e){ console.log("hostile retained:", e.name, e instanceof auth.AuthorizationArgsError ? "typed" : "RAW", String(e.message).slice(0,80)); }
