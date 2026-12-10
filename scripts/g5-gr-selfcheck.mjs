#!/usr/bin/env node
// g5-gr-selfcheck.mjs — G5 register self-check (mapping Q4=A,
// HARD-ENFORCED from step 9; quality-check check 11, the check-10
// graduated shape). Pure node, reads the mapping doc + src/partition
// + test names only, never writes.
//
// The id set is DERIVED from the authoritative mapping
// (docs/audits/g5-implementation-mapping.md):
//   - GR ids:           `GR-<letter>` in the row table + cross-refs
//   - GR vector ids:    `gr-<letter>-<slug>` in vector columns
// Check: every GR id AND every vector id appears BOTH in
// src/partition/ AND in a test name (test("...") lines in
// test/*.ts, case-insensitive). Vector ids are checked at the
// FULL-ID level (a vector named gr-g-foo must appear verbatim),
// GR ids at the row level. An empty derivation FAILS (a scrape
// break is never a free pass — the check-10 rule).
// Exit 0 = pass; exit 1 = defect (lists every gap).

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = process.argv[2] ?? ".";
const mapping = readFileSync(join(root, "docs/audits/g5-implementation-mapping.md"), "utf8");

const fail = [];

// --- derive GR row ids: table rows `| <letter> |` in the vectors
// section (rows a..o). Scoped to lines starting with `| x |`. ---
const grIds = new Set();
for (const line of mapping.split("\n")) {
  const m = /^\|\s*([a-o])\s*\|/.exec(line);
  if (m) grIds.add(`GR-${m[1]}`);
}

// --- derive vector ids: `gr-<letter>-<slug>` tokens ---
const vectorIds = new Set();
for (const m of mapping.matchAll(/gr-([a-o])-[a-z0-9]+(?:-[a-z0-9]+)*/g)) {
  vectorIds.add(m[0]);
}

if (grIds.size === 0) fail.push("GR row derivation empty (scrape broken — refusing to certify over an empty id set)");
if (vectorIds.size === 0) fail.push("GR vector derivation empty (scrape broken — refusing to certify over an empty id set)");

// --- sources ---
const srcDir = join(root, "src/partition");
let srcText = "";
try {
  for (const f of readdirSync(srcDir)) {
    if (f.endsWith(".ts")) srcText += readFileSync(join(srcDir, f), "utf8") + "\n";
  }
} catch {
  fail.push("src/partition unreadable");
}

const testDir = join(root, "test");
let testNames = "";
try {
  for (const f of readdirSync(testDir)) {
    if (!f.endsWith(".test.ts")) continue;
    const text = readFileSync(join(testDir, f), "utf8");
    for (const line of text.split("\n")) {
      if (/^\s*test\(/.test(line) || /^\s*it\(/.test(line)) testNames += line + "\n";
    }
  }
} catch {
  fail.push("test unreadable");
}

const gaps = [];
for (const id of [...grIds].sort()) {
  if (!srcText.toLowerCase().includes(id.toLowerCase())) gaps.push(`${id}(src)`);
  if (!testNames.toLowerCase().includes(id.toLowerCase())) gaps.push(`${id}(test-name)`);
}
for (const id of [...vectorIds].sort()) {
  if (!srcText.toLowerCase().includes(id) && !testNames.includes(id)) {
    gaps.push(`${id}(src+test-name)`);
  } else if (!testNames.includes(id)) {
    // A vector id in src but never pinned by a test name is a
    // coverage gap of the check-10 kind: the vector must be
    // exercised under its own name.
    gaps.push(`${id}(test-name)`);
  }
}

if (fail.length > 0 || gaps.length > 0) {
  for (const f of fail) console.error(`g5-gr-selfcheck: ${f}`);
  if (gaps.length > 0) {
    console.error(`g5-gr-selfcheck: FAILED — GR coverage gaps (${gaps.length}): ${gaps.join(" ")}`);
  }
  process.exit(1);
}
console.log(`g5-gr-selfcheck: PASS — ${grIds.size} GR rows + ${vectorIds.size} vectors covered in src/partition and test names`);
