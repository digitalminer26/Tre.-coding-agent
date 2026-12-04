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
  registerCondition,
  RECORD_KIND_CLOSED_SET,
  makeIsolatedConditionRegistry,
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
  LIVE_CONDITION_REGISTRY as LIVE_FOLD_CONDITION_REGISTRY,
} from "../src/findings/fold.js";
import {
  emitStallCondition,
  QUIESCE_STALL_CONDITION_CODE,
  LIVE_CONDITION_REGISTRY as LIVE_QUEUE_CONDITION_REGISTRY,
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

/* ── step-9 audit fold (terra c1 MAJOR): the seed-masked emitter
 * no-op. The audit of commit 6323b06 deleted the register-if-absent
 * branch of BOTH seam emitters (unconditional `already-registered`
 * return) and the step-9 suite stayed green: the records.ts seed
 * always carries the codes, so live-registry tests can ONLY observe
 * the no-op branch. The seams now take an injectable registry view;
 * these tests exercise BOTH branches against an ISOLATED (empty)
 * registry — delete either register and these tests fail. ────────── */

test("step-9 audit fold: stall seam registers against an ISOLATED empty registry (absent branch kill-pinned)", () => {
  const reg = makeIsolatedConditionRegistry();
  const first = emitStallCondition(reg.view);
  assert.deepEqual(first, {
    state: "registered",
    code: QUIESCE_STALL_CONDITION_CODE,
  });
  assert.equal(reg.list().length, 1, "the isolated registry grew by exactly the stall condition");
  const entry = reg.list()[0]!;
  assert.equal(entry.faultClass, "O");
  assert.equal(entry.code, QUIESCE_STALL_CONDITION_CODE);
  const again = emitStallCondition(reg.view);
  assert.deepEqual(again, {
    state: "already-registered",
    code: QUIESCE_STALL_CONDITION_CODE,
  });
  assert.equal(reg.list().length, 1, "a repeat emission NEVER grows the registry twice");
});

test("step-9 audit fold: hold seam registers against an ISOLATED empty registry (absent branch kill-pinned)", () => {
  const reg = makeIsolatedConditionRegistry();
  const first = emitHoldCondition({ kind: "finding-hold", findingId: "f-1" }, reg.view);
  assert.deepEqual(first, {
    state: "registered",
    code: FINDING_HOLD_CONDITION_CODE,
  });
  assert.equal(reg.list().length, 1);
  const again = emitHoldCondition({ kind: "finding-hold", findingId: "f-2" }, reg.view);
  assert.deepEqual(again, {
    state: "already-registered",
    code: FINDING_HOLD_CONDITION_CODE,
  });
  assert.equal(reg.list().length, 1, "emission is idempotent against the isolated registry too");
  // The kind/findingId guards run BEFORE any registry touch:
  assert.deepEqual(
    emitHoldCondition({ kind: "owner-act", findingId: "f-3" }, reg.view),
    { state: "not-a-hold" },
  );
  assert.equal(reg.list().length, 1, "a non-hold record never touched the registry");
});

test("step-9 audit fold: the isolated registry enforces exactly-once like the shared source (duplicate throws)", () => {
  const reg = makeIsolatedConditionRegistry();
  reg.view.register({ code: "x-once", text: "t", faultClass: "O", ref: "r" });
  assert.throws(
    () => reg.view.register({ code: "x-once", text: "t", faultClass: "O", ref: "r" }),
    /already registered/,
    "the isolated view mirrors the shared source's duplicate throw (the seam's already-registered guard is what prevents it in production)",
  );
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

/* ── step-9 audit fold (terra c1 MAJOR): the cure-locked-pair row ─────
 * declared NO closer while its closer existed (the `residual-cure-cancel`
 * owner act required by NDR-q's "held open until exactly one owner act",
 * pinned by cure.test.ts's owner-cancel case). The resolution test above
 * SKIPS null-closerKind rows, so the missing ref sailed through the
 * suite for four commits. Fold: (1) the row now names its closer (pinned
 * below); (2) a null closerKind is no longer an unexamined state — a row
 * may declare no closer ONLY when its boundary documents the closing as
 * no-act (the schema's closer-less rows: the B-row conversion rule, the
 * obligation-fulfilment row). */

test("step-9 audit fold: cure-locked-pair carries its owner-act closer ref", () => {
  const row = conditionInventoryRow("cure-locked-pair");
  assert.ok(row, "cure-locked-pair row exists");
  assert.equal(
    row!.closerKind,
    "owner-act",
    "NDR-q: the locked pair is held open until exactly one owner act — the closer is the owner-act record kind carrying the `residual-cure-cancel` op (a null here is the F1 class: a missing ref the resolution test skips)",
  );
  assert.ok(
    (RECORD_KIND_CLOSED_SET as readonly string[]).includes(row!.closerKind as string),
    "the closer ref resolves in the closed record-kind set",
  );
  assert.ok(
    row!.boundary.includes("residual-cure-cancel"),
    "the boundary names the specific owner op that closes it",
  );
  assert.match(
    row!.closerPhase as string,
    /^\d{4}-\d{2}-\d{2}$/,
    "closerPhase is the owner-cancel rule's date (the closer post-dates the row by design, like the hold row's G3 tag)",
  );
});

test("step-9 audit fold: a row with no closer ref documents its closing as no-act", () => {
  for (const row of allConditionInventoryRows()) {
    if (row.closerKind !== null) continue;
    assert.ok(
      /no act/.test(row.boundary),
      `row "${row.code}" declares closerKind null but its boundary does not document a no-act closing — a row whose closer is a real ledger op must name it (the F1 class: null refs are skipped by the resolution test above, so nothing else catches them)`,
    );
  }
});

test("step-9 audit fold: a row's boundary names its OWN closer kind as the clearing evidence (no strays)", () => {
  // The residual-inherited row's boundary called `residual-re-resolution`
  // the clearing evidence while its closerKind (and docs/11) name the
  // `residual-cure-settlement` record — a reader of the purported
  // totality authority would hunt for a record that does not exist.
  // SCOPED to this row (round-2 fold): owner-act rows correctly name
  // their closing OP (e.g. `residual-cure-cancel`), not the literal
  // kind, so a blanket every-row assertion would be false.
  const row = conditionInventoryRow("residual-inherited");
  assert.ok(row, "residual-inherited row exists");
  assert.ok(
    row!.boundary.includes(String(row!.closerKind)),
    "the boundary cites the row's own closer kind as the clearing evidence",
  );
  assert.ok(
    !row!.boundary.includes("residual-re-resolution"),
    "the fabricated `residual-re-resolution` reference is gone",
  );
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

/* ── LIVE-view delegation: the seam registers against THE registry ──
 * Round-2 audit MAJOR: the import-regex check alone does NOT pin the
 * LIVE views — replacing `LIVE_CONDITION_REGISTRY` in queue.ts with a
 * fresh private registry SEEDED from `conditions()` kept the whole
 * suite green (reads answer from the seed; writes land in private
 * storage and diverge from the totality authority). The assertion
 * below is behavioral: a probe registered through each module's LIVE
 * view must be visible in the canonical list (and collide there), and
 * a canonical registration must be visible through the LIVE view.
 * This test MUST STAY LAST IN THE FILE (round-3 audit fold — the
 * claim was false when it was written: the row-hygiene test followed
 * it): it mutates the live registry with test-only fixture codes, so
 * no later assertion in this file may read the registry (earlier
 * assertions and every other test FILE — `node --test` isolates files
 * into processes — cannot observe it). */

test("step-9 round-2 fold: both LIVE registry views DELEGATE to the canonical shared source", () => {
  const viewOf = (mod: string, view: typeof LIVE_QUEUE_CONDITION_REGISTRY) => {
    // 1. Reads delegate: an existing canonical code is visible.
    const seededSeed = conditions().find((c) => c.code === "quiesce-stall");
    assert.ok(seededSeed, "quiesce-stall is canonical");
    assert.equal(
      view.byCode("quiesce-stall"),
      seededSeed,
      `${mod} LIVE view reads resolve to the SAME frozen entries as the canonical list (not copies)`,
    );
    // 2. Writes through the LIVE view land in the canonical list.
    const probeCode = `test-only-live-view-delegation-${mod}`;
    const registered = view.register({
      code: probeCode,
      text: "round-2 delegation probe — not a schema condition",
      faultClass: "O",
      ref: "test/findings-inventory.test.ts",
    });
    assert.ok(
      conditions().some((c) => c.code === probeCode),
      `${mod} LIVE view registration is visible in the canonical list (a SEEDED private view fails HERE — the round-2 MAJOR)`,
    );
    assert.equal(
      conditionByCode(probeCode),
      registered,
      `${mod} LIVE view registration is findable via the canonical lookup (same entry)`,
    );
    // 3. Canonical registration is visible through the LIVE view, and
    //    the LIVE view shares the exactly-once discipline.
    const probeCode2 = `test-only-canonical-side-${mod}`;
    const canonicalProbe = registerCondition({
      code: probeCode2,
      text: "round-2 delegation probe (canonical side) — not a schema condition",
      faultClass: "O",
      ref: "test/findings-inventory.test.ts",
    });
    assert.equal(
      view.byCode(probeCode2),
      canonicalProbe,
      `${mod} LIVE view sees canonical registrations (shared state both directions)`,
    );
    assert.throws(
      () =>
        registerCondition({
          code: probeCode,
          text: "collision probe",
          faultClass: "A",
          ref: "test",
        }),
      /already registered/,
      `${mod} LIVE-registered code collides in the CANONICAL registry (writes truly reached the shared source)`,
    );
  };
  viewOf("queue", LIVE_QUEUE_CONDITION_REGISTRY);
  viewOf("fold", LIVE_FOLD_CONDITION_REGISTRY);
});

