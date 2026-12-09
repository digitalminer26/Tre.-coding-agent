const esc = await import("../../dist/src/partition/escapes.js");
console.log("=== stateful paths[0] getter: minted value must be the CHECKED value, read once ===");
const paths = ["first"];
let reads = 0;
Object.defineProperty(paths, "0", { enumerable: true, configurable: true, get() { reads++; return reads === 1 ? "first" : "second"; } });
const rec = esc.buildEscapeEvent({id:"01ARZ3NDEKTSV4RRFFQ69G5FAV",ts:100,episodeId:"ep-1"}, {cycle:1,taskId:"T1",authId:"A1",evidenceRef:"ev",paths}, []);
console.log("minted paths[0] =", JSON.stringify(rec.paths[0]), "| element reads =", reads, "| aliased =", rec.paths === paths);
console.log("validate minted:", JSON.stringify(esc.validateEscapeRecord(rec)));
