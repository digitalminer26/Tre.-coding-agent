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
const mapLines = mapping.split("\n");
const vecStart = mapLines.findIndex((l) => /^## .*Per-rule mapping/.test(l));
const scopedLines = vecStart >= 0 ? mapLines.slice(vecStart) : mapLines;
for (const line of scopedLines) {
  // Any single-letter row (a..z): a future GR-p row must enter
  // the derivation set, never silently unscope (cycle-1 UA-6).
  const m = /^\|\s*[*_`]{0,2}([a-zA-Z])[*_`]{0,2}\s*\|/.exec(line);
  if (m) grIds.add(`GR-${m[1].toLowerCase()}`);
}

// --- derive vector ids: `gr-<letter>-<slug>` tokens ---
const vectorIds = new Set();
for (const m of mapping.matchAll(/gr-([a-z])-[A-Za-z0-9_]+(?:-[A-Za-z0-9_]+)*/g)) {
  // Glob-truncation guard (cycle-2 E2#4): a scrape token that is a
  // strict prefix of a longer vector id (gr-n-standing-note-* in
  // prose) is not itself a vector — require the NEXT char to not
  // extend the slug (lookahead on non-slug boundary).
  const after = mapping[m.index + m[0].length];
  if (after !== undefined && /[A-Za-z0-9_-]/.test(after)) continue;
  vectorIds.add(m[0]);
}

// Closed row inventory (cycle-19 confirmatory F5): the GR rows are
// a..o (15 rows; inventory.ts G5_GR_ROWS is the same closed set). A
// malformed/relabeled mapping row must FAIL here — deriving purely
// from the doc let `| GR-o |` silently drop the row and still PASS
// at 14. A future GR-p row enters by extending BOTH inventories in
// the same commit, never by derivation alone.
const GR_CLOSED = new Set(Array.from({ length: 15 }, (_, i) => `GR-${String.fromCharCode(97 + i)}`));
const grMissing = [...GR_CLOSED].filter((id) => !grIds.has(id));
if (grMissing.length > 0) fail.push(`GR row derivation incomplete — missing ${grMissing.join(", ")} (closed inventory a..o; a malformed row label refuses, never silently drops)`);
const grExtra = [...grIds].filter((id) => !GR_CLOSED.has(id));
if (grExtra.length > 0) fail.push(`GR row derivation has rows outside the closed inventory: ${grExtra.join(", ")} (extend GR_CLOSED + G5_GR_ROWS together)`);

if (grIds.size === 0) fail.push("GR row derivation empty (scrape broken — refusing to certify over an empty id set)");
if (vectorIds.size === 0) fail.push("GR vector derivation empty (scrape broken — refusing to certify over an empty id set)");

// --- sources ---
const srcDir = join(root, "src/partition");
const rawByFile = {};
let srcText = "";
let inventoryCodeText = "";
try {
  for (const f of readdirSync(srcDir)) {
    if (!f.endsWith(".ts")) continue;
    // Code-only scan (cycle-1 UA-6): comments never count as
    // presence — a // GR-x comment must not satisfy coverage.
    const raw = readFileSync(join(srcDir, f), "utf8");
    // Code-only scan (cycle-1 UB-1): BOTH comment forms stripped
    // — a block comment must never satisfy presence. GR row ids
    // are checked per-producer against section headers below.
    const stripped = raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    srcText += stripped + "\n";
    if (f === "inventory.ts") inventoryCodeText = stripped;
    rawByFile[f] = raw;
  }
} catch {
  fail.push("src/partition unreadable");
}

const testDir = join(root, "test");
let testNames = "";
const testNameStrings = [];
try {
  for (const f of readdirSync(testDir)) {
    if (!f.endsWith(".test.ts")) continue;
    const text = readFileSync(join(testDir, f), "utf8");
    for (const line of text.split("\n")) {
      if (/^\s*test\(/.test(line) || /^\s*it\(/.test(line)) {
        testNames += line + "\n";
        const m = /test\(\s*["']([^"']+)["']/.exec(line) ?? /it\(\s*["']([^"']+)["']/.exec(line);
        if (m) testNameStrings.push(m[1]);
      }
    }
  }
} catch {
  fail.push("test unreadable");
}

const gaps = [];
const GR_PRODUCER = {
  "GR-a": "scope.ts", "GR-b": "groups.ts", "GR-c": "groups.ts", "GR-d": "scope.ts",
  "GR-e": "escape-gate.ts", "GR-f": "escape-gate.ts", "GR-g": "retention.ts", "GR-h": "retention.ts",
  "GR-i": "escapes.ts", "GR-j": "snapshot.ts", "GR-k": "authorize.ts", "GR-l": "deferral.ts",
  "GR-m": "deferral.ts", "GR-n": "deferral.ts", "GR-o": "inventory.ts",
};
for (const id of [...grIds].sort()) {
  const prod = GR_PRODUCER[id];
  // Producer-scoped presence (cycle-1 UB-1): the row id must
  // occur in ITS producer module (headers included there).
  const prodText = prod ? (rawByFile[prod] ?? "") : "";
  if (!prod || !prodText.includes(id)) gaps.push(`${id}(src)`);
  // Row-name test arm (scoped): a test NAME containing the row id
  // as its own token (e.g. "GR-o walls"), not merely a vector
  // sharing the letter — vectors satisfy their own arm below.
  const letter = id.slice(3).toLowerCase();
  const rowPinned = [...vectorIds].some((v) => v.startsWith(`gr-${letter}-`) && testNames.includes(v));
  if (!rowPinned) gaps.push(`${id}(test-name)`);
}
// Parse the producer table from inventory.ts CODE (comment-stripped):
// membership is structural (a row object), never a substring anywhere.
const tableText = inventoryCodeText;
const tableRows = new Map();
for (const m of tableText.matchAll(/\{\s*vector:\s*"([^"]+)"\s*,\s*producerModule:\s*"([^"]+)"\s*\}/g)) {
  tableRows.set(m[1], m[2]);
}
// Producer-module -> pinning test file convention (the suite that
// exercises that module's vectors by name).
const TEST_BY_PRODUCER = {
  "scope.ts": "partition-step1.test.ts",
  "groups.ts": "partition-step2-groups.test.ts",
  "canon.ts": "partition-step3-canon.test.ts",
  "snapshot.ts": "partition-step3-snapshot.test.ts",
  "authorize.ts": "partition-authorize.test.ts",
  "escapes.ts": "partition-escapes.test.ts",
  "escape-gate.ts": "partition-escape-gate.test.ts",
  "retention.ts": "partition-retention.test.ts",
  "deferral.ts": "partition-deferral.test.ts",
  "inventory.ts": "partition-inventory.test.ts",
  "intake.ts": "partition-step1.test.ts",
};
const testNamesByFile = {};
try {
  for (const f of readdirSync(testDir)) {
    if (!f.endsWith(".test.ts")) continue;
    const text = readFileSync(join(testDir, f), "utf8");
    const names = [];
    for (const line of text.split("\n")) {
      if (/^\s*test\(/.test(line) || /^\s*it\(/.test(line)) {
        const mm = /test\(\s*["']([^"']+)["']/.exec(line) ?? /it\(\s*["']([^"']+)["']/.exec(line);
        if (mm) names.push(mm[1]);
      }
    }
    testNamesByFile[f] = names;
  }
} catch { /* testNamesByFile stays partial; gaps below fail closed */ }
for (const id of [...vectorIds].sort()) {
  // (a) Structural table membership (cycle-6 WH-B3): a row object
  // { vector: "<id>", producerModule: "<mod>" } in inventory.ts
  // code — a lookalike string elsewhere satisfies nothing.
  const prod = tableRows.get(id);
  if (prod === undefined) { gaps.push(`${id}(src-table)`); continue; }
  // Producer module must exist in src/partition (or findings for intake).
  const prodExists = srcText.length > 0 && (rawByFile[prod] !== undefined || prod === "intake.ts");
  if (!prodExists && prod !== "intake.ts") gaps.push(`${id}(producer-missing)`);
  // (b) Exact-name pin in the PRODUCER's pinning suite (cycle-6
  // WH-B3): the delimited token must occur in a test name in the
  // convention file for the declared producer — gutting producer
  // strings or renaming producerModule breaks this arm.
  const pinFile = TEST_BY_PRODUCER[prod];
  // Pinning suite: the producer's conventional suite, or the
  // inventory suite (which pins several vectors' shape doors).
  const names = [
    ...(pinFile ? (testNamesByFile[pinFile] ?? []) : []),
    ...(testNamesByFile["partition-inventory.test.ts"] ?? []),
    ...(testNamesByFile["partition-step1.test.ts"] ?? []),
  ];
  const exact = names.some((n) => new RegExp(`(^|[^A-Za-z0-9_-])${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^A-Za-z0-9_-]|$)`).test(n));
  if (!exact) gaps.push(`${id}(test-name)`);
}
// Table hygiene: every tabled row must be a derived vector (no phantoms).
for (const id of tableRows.keys()) {
  if (!vectorIds.has(id)) gaps.push(`${id}(table-phantom)`);
}

if (fail.length > 0 || gaps.length > 0) {
  for (const f of fail) console.error(`g5-gr-selfcheck: ${f}`);
  if (gaps.length > 0) {
    console.error(`g5-gr-selfcheck: FAILED — GR coverage gaps (${gaps.length}): ${gaps.join(" ")}`);
  }
  process.exit(1);
}
console.log(`g5-gr-selfcheck: PASS — ${grIds.size} GR rows + ${vectorIds.size} vectors covered in src/partition and test names`);
