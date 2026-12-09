import fs from "node:fs"; import path from "node:path"; import os from "node:os";
import { pathToFileURL } from "node:url";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pct15d-"));
const island = fs.realpathSync(path.join(process.cwd(), "dist/src/partition"));
fs.symlinkSync(path.join(island, "snapshot.js"), path.join(tmp, "alias.js"), "file");
async function live(spec) {
  const probe = path.join(tmp, "probe.mjs");
  fs.writeFileSync(probe, `const m = await import(${JSON.stringify(spec)}); export const ok = typeof m.computeMembership === "function";`);
  try { const m = await import(pathToFileURL(probe).href + "?t=" + Math.random()); return m.ok; }
  catch(e){ return "THREW " + e.code; }
}
for (const s of ["./alias.js?x=1", "./alias.js#frag", "./alias.js%3Fx", "./alias%2Ejs", "./alias%252Ejs"]) {
  console.log(JSON.stringify(s), "->", await live(s));
}
fs.rmSync(tmp, {recursive:true, force:true});
