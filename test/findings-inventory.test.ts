/**
 * NDR-q condition-totalality suite (G1 mapping step 9; c4/c5/c6 MAJOR
 * fixes). The contract under test is the ONE NDR-q totality sentence:
 * every canonical condition has an inventory row and every inventory
 * row has a canonical condition (both directions), the row's class is
 * the registry's class, every `emitted` row's emitter registers
 * against the shared source (the module imports `registerCondition`
 * and its seam behaves register-if-absent), and every closer ref
 * resolves in the G1 record-kind vocabulary (`closer: G3` rows are
 * pinned at the KIND — the transition ships later; the ref resolving
 * NOW is the c5 requirement).
 *
 * The canonical list comes from records.ts (the SINGLE SHARED SOURCE,
 * c6 fix) — never re-enumerated here, so a new registration with no
 * row fails this suite (unlisted reachable hold = contract defect).
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  conditions,
  conditionByCode,
  RECORD_KIND_CLOSED_SET,
} from "../src/findings/records.js";
import {
  allConditionInventoryRows,
  conditionInventoryCodes,
  conditionInventoryRow,
  canonicalConditions,
} from "../src/findings/inventory.js";
import {
  emitHoldCondition,
  FINDING_HOLD_CONDITION_CODE,
} from "../src/findings/fold.js";
import {
  emitStallCondition,
  QUIESCE_STALL_CONDITION_CODE,
} from "../src/findings/queue.js";

const SRC_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../src/findings",
);

/* ── both-direction set equality (c4 MAJOR-1) ──────────────────────── */

test("ndr-q totality: canonical registry and inventory rows are set-equal BOTH directions", () => {
  const canonical = new Set(conditions().map((c) => c.code));
  const rows = new Set(conditionInventoryCodes());
  const missingRows = [...canonical].filter((c) => !rows.has(c));
  const orphanRows = [...rows].filter((c) => !canonical.has(c));
  assert.deepEqual(
    missingRows,
    [],
    "canonical conditions with NO inventory row (unlisted reachable hold = contract defect)",
  );
  assert.deepEqual(
    orphanRows,
    [],
    "inventory rows with NO canonical condition (the shared source is the sole authority)",
  );
  // Row-order parity with registration order (table drift check):
  assert.deepEqual(
    conditionInventoryCodes(),
    [...conditions().map((c) => c.code)],
    "inventory rows follow canonical registration order",
  );
});

/* ── class cross-check: a row may not lie about its class ──────────── */

test("ndr-q classes: every row's faultClass equals the registry's faultClass", () => {
  for (const row of allConditionInventoryRows()) {
    const entry = conditionByCode(row.code);
    assert.ok(entry, `row "${row.code}" resolves in the registry`);
    assert.equal(
      row.faultClass,
      entry!.faultClass,
      `class mismatch on "${row.code}" (row vs registry)`,
    );
  }
});

/* ── emitter seams: emitted rows import the shared register ────────── */

test("ndr-q emitters: every emitted row's module imports registerCondition (the shared-source seam)", () => {
  const emitted = allConditionInventoryRows().filter(
    (r) => r.emitter === "emitted",
  );
  assert.ok(emitted.length >= 2, "both the hold and stall rows are emitted");
  for (const row of emitted) {
    const file = path.join(SRC_DIR, row.emitterModule);
    assert.ok(existsSync(file), `emitter module ${row.emitterModule} exists`);
    const src = readFileSync(file, "utf8");
    assert.ok(
      /import\s*{[^}]*\bregisterCondition\b[^}]*}\s*from\s*"\.\/records\.js"/.test(
        src,
      ),
      `${row.emitterModule} imports registerCondition from ./records.js (register AGAINST the shared source)`,
    );
    // And the condition it owns is actually named in the module:
    assert.ok(
      src.includes(`"${row.code}"`),
      `${row.emitterModule} names its condition code "${row.code}"`,
    );
  }
});

test("ndr-q hold emitter seam: a conforming finding-hold record registers-if-absent, deterministically", () => {
  const before = canonicalConditions().length;
  const first = emitHoldCondition({ kind: "finding-hold", findingId: "f-1" });
  // The records.ts seed carries the code, so the seed path wins:
  assert.deepEqual(first, {
    state: "already-registered",
    code: FINDING_HOLD_CONDITION_CODE,
  });
  const again = emitHoldCondition({ kind: "finding-hold", findingId: "f-2" });
  assert.deepEqual(again, first, "emission is idempotent against the registry");
  assert.equal(
    canonicalConditions().length,
    before,
    "emission NEVER grows a registry that already carries the code",
  );
  // Non-hold records emit nothing (kind + payload discipline):
  assert.deepEqual(emitHoldCondition({ kind: "owner-act", findingId: "f-1" }), {
    state: "not-a-hold",
  });
  assert.deepEqual(
    emitHoldCondition({ kind: "finding-hold", findingId: "" }),
    { state: "not-a-hold" },
    "an empty findingId is not a conforming hold",
  );
});

test("ndr-q stall emitter seam: conversion registers quiesce-stall against the shared source, idempotently", () => {
  const first = emitStallCondition();
  assert.deepEqual(first, {
    state: "already-registered",
    code: QUIESCE_STALL_CONDITION_CODE,
  });
  const again = emitStallCondition();
  assert.deepEqual(again, first);
  assert.equal(conditionByCode(QUIESCE_STALL_CONDITION_CODE)?.faultClass, "O");
});

/* ── closer refs resolve over the G1 vocabulary (c5 MAJOR fix) ─────── */

test("ndr-q closers: every row's closerKind resolves in RECORD_KIND_CLOSED_SET; the hold row is pinned closer: G3", () => {
  for (const row of allConditionInventoryRows()) {
    if (row.closerKind === null) continue;
    assert.ok(
      (RECORD_KIND_CLOSED_SET as readonly string[]).includes(row.closerKind),
      `row "${row.code}" closerKind "${row.closerKind}" is a G1 record kind (the exit must be EXPRESSIBLE over G1's vocabulary even when the transition ships later)`,
    );
  }
  // The hold row specifically (the c5 MAJOR-fix row):
  const hold = conditionInventoryRow("finding-hold");
  assert.ok(hold);
  assert.equal(hold!.closerKind, "finding-hold-lift");
  assert.equal(hold!.closerPhase, "G3", "the lift TRANSITION ships with G3 (row data)");
  // closerPhase only ever qualifies an existing closerKind:
  for (const row of allConditionInventoryRows()) {
    if (row.closerPhase !== null) {
      assert.notEqual(row.closerKind, null, `phase-tagged closer on "${row.code}" must name a kind`);
    }
  }
});

/* ── row hygiene: consumers name real modules; codes unique ────────── */

test("ndr-q row hygiene: unique codes, real consumer modules, non-empty boundary", () => {
  const seen = new Set<string>();
  for (const row of allConditionInventoryRows()) {
    assert.ok(!seen.has(row.code), `duplicate inventory row "${row.code}"`);
    seen.add(row.code);
    assert.ok(row.boundary.length > 0, `row "${row.code}" carries a boundary statement`);
    assert.ok(row.consumers.length > 0, `row "${row.code}" names its consumers`);
    for (const c of row.consumers) {
      assert.ok(
        existsSync(path.join(SRC_DIR, c)),
        `row "${row.code}" consumer "${c}" is a real src/findings module`,
      );
    }
    // The emitter module is a consumer of its own condition:
    assert.ok(
      row.consumers.includes(row.emitterModule) || row.emitter === "static",
      `emitted row "${row.code}" lists its emitter among consumers`,
    );
  }
});
