import { test } from "node:test";
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

const script = resolve("scripts/adjudicate-mutate.py");
const source = resolve("src/findings/adjudicate.ts");
const hash = () => createHash("sha256").update(readFileSync(source)).digest("hex");
const entries = (path: string): string[] => {
  try { return readdirSync(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
};

test("adjudicate mutation worker refuses to mutate the checkout directly", () => {
  const before = hash();
  const r = spawnSync("python3", [script, "--worker", "leg-order-swap"], { encoding: "utf8" });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /private sweep workspace/);
  assert.equal(hash(), before);
});

test("isolated adjudicate sweep propagates worker failure without modifying checkout", () => {
  const before = hash();
  const scratch = resolve(".tre/adjudicate-mutation-scratch");
  const r = spawnSync("python3", [script, "no-such-mutant"], { encoding: "utf8", timeout: 60000 });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stdout, /NO MUTANTS SELECTED/);
  const workspace = /^isolated mutation workspace: (.+)$/m.exec(r.stdout)?.[1];
  assert.ok(workspace, "wrapper must identify its workspace");
  assert.equal(dirname(workspace), scratch);
  assert.equal(existsSync(workspace), false, "own workspace must be removed");
  assert.equal(hash(), before);
});

test("adjudicate wrapper refuses an unattributed runner failure", () => {
  const before = hash();
  const r = spawnSync("python3", [resolve("scripts/adjudicate-mutate-probe.py"), "runner"], { encoding: "utf8", timeout: 120000 });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stdout, /RUN-ERROR.*zero evidence/);
  assert.match(r.stdout, /NON-KILLS/);
  assert.equal(hash(), before);
});

test("adjudicate wrapper propagates final rebuild failure", () => {
  const before = hash();
  const r = spawnSync("python3", [resolve("scripts/adjudicate-mutate-probe.py"), "rebuild"], { encoding: "utf8", timeout: 120000 });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stdout, /FINAL REBUILD FAILED/);
  assert.doesNotMatch(r.stdout, /ALL MUTANTS KILLED/);
  assert.equal(hash(), before);
});

test("journal listing treats a missing directory as empty", () => {
  assert.deepEqual(entries(resolve("scripts/.journal/nonexistent-directory-for-test")), []);
});

test("isolated sweep does not leave journal locks in checkout", () => {
  const journal = resolve("scripts/.journal");
  const before = new Set(entries(journal));
  const r = spawnSync("python3", [script, "no-such-mutant"], { encoding: "utf8", timeout: 60000 });
  assert.notEqual(r.status, 0);
  assert.deepEqual(entries(journal).filter((entry) => !before.has(entry)), []);
});
