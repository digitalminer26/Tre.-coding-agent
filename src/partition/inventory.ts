/**
 * G5 step 9 — `inventory.ts`: the G5 condition/kind closure
 * (GR-o + totality; mapping module row inventory.ts + row o).
 *
 * WHY THIS MODULE EXISTS. Like G1's NDR-q inventory
 * (`src/findings/inventory.ts`), the G5 surface must be
 * mechanically traceable: every §14.14 condition/kind/refusal
 * class maps to exactly one site here or in a module above, and
 * the GR-o non-goals (§14.14.7: no worker spawn, no merge, no
 * boundary verdict in any G5 module) are enforced as test walls
 * (source scans), not prose.
 *
 * CONTENTS (closed tables, set-equality totality):
 *  - `G5_RECORD_KINDS` — the nine G5 wire kinds, each resolving
 *    in `RECORD_KIND_CLOSED_SET` (Q3=A one-registry rule);
 *  - `G5_REFUSAL_CLASSES` — every refusal class named in §14.14
 *    (`scope-escape`, `task-tip-lost`, `candidate-substitution`,
 *    `deferral-branch`, `stale-deferral-lineage`, archival
 *    refusals, …) mapped to its producing module + the condition
 *    it registers;
 *  - the two §14.14 conditions registered into the SHARED
 *    canonical condition list (`registerCondition` — the G1 c5
 *    m1 seam): `scope-escape-open` (class O, episode-global) and
 *    `deferred-receipt-owed` (class B while drainable, O when
 *    frozen/waived-directed — registered as B with the O
 *    conversion named in its boundary text, mirroring
 *    `readjudication-owed`);
 *  - `NON_GOAL_WALLS` — the machine-checkable §14.14.7 walls.
 *
 * POSTURE: snapshot-before-judging carrier reads (the frozen
 * sibling doors' discipline); the module registers its two
 * conditions AT IMPORT (exactly-once via the shared registry's
 * duplicate refusal — a second import in one process is a
 * module-system no-op, and a duplicate registration throws,
 * which is the correct loud failure).
 */
import {
  ENVELOPE_SCHEMA,
  KIND_TABLE,
  RECORD_KIND_CLOSED_SET,
  conditions,
  registerCondition,
  type CanonicalCondition,
  type FaultClass,
  type RecordKind,
} from "../findings/records.js";

/* ============================ the two §14.14 conditions ============================ */

/** Episode-global open scope-escape (§14.14.4): every later
 * boundary needs-owner while any escape is open; the blocking
 * effect ends at a valid resolution OR waiver. Class O. */
export const SCOPE_ESCAPE_OPEN_CODE = "scope-escape-open";

/** Deferred receipt owed-work (§14.14.5): a nonterminal deferred
 * receipt is outstanding owed work in its window (class B while
 * drainable; converts to O when the chain freezes or the drain
 * stalls — the B→O conversion text mirrors `quiesce-stall`). */
export const DEFERRED_RECEIPT_OWED_CODE = "deferred-receipt-owed";

export function registerG5Conditions(): readonly CanonicalCondition[] {
  const registered: CanonicalCondition[] = [];
  const existing = new Set(conditions().map((c) => c.code));
  const seed = (c: CanonicalCondition): void => {
    if (!existing.has(c.code)) registered.push(registerCondition(c));
  };
  seed({
    code: SCOPE_ESCAPE_OPEN_CODE,
    text: "open scope-escape (unresolved and unwaived) — episode-global needs-owner obligation; every later boundary is unclean while open; ends at a valid scope-escape-resolution record or a valid scope-escape-waiver owner act (the escape's own round stays unclean forever)",
    faultClass: "O",
    ref: "§14.14.4 / NDR-q inventory (G5 row)",
  });
  seed({
    code: DEFERRED_RECEIPT_OWED_CODE,
    text: "deferred receipt owed work — a nonterminal deferred receipt blocks clean closure in every window of its active generation (class B while its drain is progressing; converts to O when the chain freezes under a deferral-loop record or the drain stalls past the quiesce window, mirroring the §14.12.2 B-row conversion); discharged by its terminal outcome (filed XOR refused) or waive-receipt",
    faultClass: "B",
    ref: "§14.14.5 / NDR-q inventory (G5 row) / §14.12.2 B row",
  });
  return registered;
}
// Registration at import (the findings/inventory.ts precedent:
// the closure is live the moment the module loads).
registerG5Conditions();

/* ============================ kind closure ============================ */

/** The nine G5 wire kinds (mapping step 1 / Q3=A one registry). */
export const G5_RECORD_KINDS = Object.freeze([
  "partition",
  "dispatch-authorization",
  "submission-deferral",
  "deferral-loop",
  "scope-escape",
  "scope-escape-resolution",
  "scope-escape-waiver",
  "task-tip-archived",
  "audit-filing-deferral-refusal",
] as const);
export type G5RecordKind = (typeof G5_RECORD_KINDS)[number];

/** Every G5 kind resolves in the shared closed set (totality:
 * a kind with no registry entry is a gate failure, never prose). */
export function g5KindsResolveInRegistry(): { ok: boolean; missing: readonly string[] } {
  const set = new Set<string>(RECORD_KIND_CLOSED_SET as readonly string[]);
  const missing = G5_RECORD_KINDS.filter((k) => !set.has(k));
  return { ok: missing.length === 0, missing };
}

export function isG5RecordKind(v: unknown): v is G5RecordKind {
  return typeof v === "string" && (G5_RECORD_KINDS as readonly string[]).includes(v);
}

/* ============================ refusal-class closure ============================ */

/** Every refusal class named in §14.14, mapped to its producing
 * module (relative to src/partition/) and the condition it
 * registers/opens. The selfcheck hard-enforces each class name
 * appearing in src/partition/ AND in a test name. */
export interface G5RefusalClassRow {
  readonly refusalClass: string;
  readonly producerModule: string;
  readonly conditionCode: string | null;
  readonly ref: string;
}

export const G5_REFUSAL_CLASSES: readonly G5RefusalClassRow[] = Object.freeze([
  { refusalClass: "scope-escape", producerModule: "escape-gate.ts", conditionCode: SCOPE_ESCAPE_OPEN_CODE, ref: "§14.14.4 gate refuses scope-escape" },
  { refusalClass: "task-tip-lost", producerModule: "retention.ts", conditionCode: DEFERRED_RECEIPT_OWED_CODE, ref: "§14.14.4 replay verification" },
  { refusalClass: "candidate-substitution", producerModule: "escape-gate.ts", conditionCode: null, ref: "§14.14.4 identity re-verification" },
  { refusalClass: "deferral-branch", producerModule: "deferral.ts", conditionCode: DEFERRED_RECEIPT_OWED_CODE, ref: "§14.14.5 chain linearity" },
  { refusalClass: "stale-deferral-lineage", producerModule: "deferral.ts", conditionCode: DEFERRED_RECEIPT_OWED_CODE, ref: "§14.14.5 stale-direction invalidation" },
  { refusalClass: "archival-refusal", producerModule: "retention.ts", conditionCode: DEFERRED_RECEIPT_OWED_CODE, ref: "§14.14.4 archival refusal (D3-a gitlink)" },
  { refusalClass: "deferral-loop", producerModule: "deferral.ts", conditionCode: DEFERRED_RECEIPT_OWED_CODE, ref: "§14.14.5 laundering cap sole trigger" },
  { refusalClass: "backwards-window", producerModule: "deferral.ts", conditionCode: DEFERRED_RECEIPT_OWED_CODE, ref: "§14.14.5 window order" },
]);

/* ============================ GR-o non-goal walls ============================ */

/** The §14.14.7 non-goal walls as machine-checkable assertions
 * over the partition module set. Each wall is a source-scan
 * predicate over (relative path, source text) pairs the CALLER
 * supplies (this module performs no I/O — the test harness reads
 * the files, mirroring the adapter-seam posture). */
export interface NonGoalWall {
  readonly id: string;
  readonly description: string;
  /** returns violation descriptions for (path, source) pairs */
  readonly check: (files: readonly { readonly path: string; readonly source: string }[]) => readonly string[];
}

const codeOnly = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const importSpecifiersOf = (source: string): string[] => {
  const out: string[] = [];
  const re = /(?:from\s+|import\s*\(?\s*)["']([^"']+)["']/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) !== null) out.push(m[1]!);
  return out;
};

export const NON_GOAL_WALLS: readonly NonGoalWall[] = Object.freeze([
  {
    id: "gr-o-no-child-process-import",
    description: "src/partition/ imports only injected adapters — no child_process (no worker spawn, no git/fs execution in audited modules)",
    check: (files) => {
      const violations: string[] = [];
      for (const f of files) {
        for (const spec of importSpecifiersOf(codeOnly(f.source))) {
          if (spec === "child_process" || spec.startsWith("node:child_process")) {
            violations.push(`${f.path}: imports ${spec}`);
          }
        }
      }
      return violations;
    },
  },
  {
    id: "gr-o-no-boundary-append",
    description: "no G5 module constructs a boundary kind (cycle-boundary): predicates and records only; boundary append is G3 consumption (Q5=A)",
    check: (files) => {
      const violations: string[] = [];
      for (const f of files) {
        const code = codeOnly(f.source);
        if (/kind:\s*["']cycle-boundary["']/.test(code) || /kind:\s*["']boundary["']/.test(code)) {
          violations.push(`${f.path}: constructs a boundary kind`);
        }
      }
      return violations;
    },
  },
  {
    id: "gr-o-refusals-are-verdicts-not-effects",
    description: "refusals are verdicts, not effects: no G5 module appends to a log, spawns, merges, or mints P13 exchanges — appends go through injected S5LogLike seams only",
    check: (files) => {
      const violations: string[] = [];
      for (const f of files) {
        const code = codeOnly(f.source);
        if (/\.appendUnit\s*\(/.test(code) && !/S5LogLike/.test(code)) {
          violations.push(`${f.path}: appends without the S5LogLike seam`);
        }
        // The wall's own defining module (inventory.ts) is exempt
        // from the P13 arm: its regex literal necessarily names
        // the pattern; every OTHER module is scanned.
        if (!f.path.endsWith("inventory.ts") && /mintExchange\s*\(|P13Exchange/.test(code)) {
          violations.push(`${f.path}: references a P13 exchange mint`);
        }
      }
      return violations;
    },
  },
]);

/** Run every non-goal wall over a supplied file set (the test
 * harness reads src/partition/*.ts and hands (path, source)
 * pairs here). Returns violation strings; empty = walls hold. */
export function checkNonGoalWalls(
  files: readonly { readonly path: string; readonly source: string }[],
): readonly string[] {
  const out: string[] = [];
  for (const wall of NON_GOAL_WALLS) {
    for (const v of wall.check(files)) out.push(`${wall.id}: ${v}`);
  }
  return out;
}

/* ============================ totality ============================ */

/** The §14.14 decision-point closure check (GR-o totality):
 * every registered G5 condition resolves in the shared registry,
 * every G5 kind resolves, every refusal class names a real
 * producer module, and every non-goal wall holds over the
 * supplied partition sources. Pure over inputs (the registry is
 * read live so a second import/registration cannot fork it). */
export function checkG5Totality(args: {
  readonly partitionSources: readonly { readonly path: string; readonly source: string }[];
}): { ok: boolean; problems: readonly string[] } {
  const problems: string[] = [];
  const codes = new Set(conditions().map((c) => c.code));
  if (!codes.has(SCOPE_ESCAPE_OPEN_CODE)) problems.push(`condition ${SCOPE_ESCAPE_OPEN_CODE} not registered in the shared registry`);
  if (!codes.has(DEFERRED_RECEIPT_OWED_CODE)) problems.push(`condition ${DEFERRED_RECEIPT_OWED_CODE} not registered in the shared registry`);
  const kinds = g5KindsResolveInRegistry();
  if (!kinds.ok) problems.push(`G5 kinds missing from RECORD_KIND_CLOSED_SET: ${kinds.missing.join(", ")}`);
  for (const k of G5_RECORD_KINDS) {
    if (KIND_TABLE[k as RecordKind] !== true) problems.push(`kind table lacks ${k}`);
  }
  for (const row of G5_REFUSAL_CLASSES) {
    if (row.conditionCode !== null && !codes.has(row.conditionCode)) {
      problems.push(`refusal class ${row.refusalClass} names unregistered condition ${row.conditionCode}`);
    }
    if (!args.partitionSources.some((f) => f.path.endsWith(row.producerModule))) {
      problems.push(`refusal class ${row.refusalClass} producer ${row.producerModule} not in the supplied module set`);
    }
  }
  for (const v of checkNonGoalWalls(args.partitionSources)) problems.push(v);
  return { ok: problems.length === 0, problems };
}

/** The G5 envelope schema literal (re-exported for wall tests
 * that pin builder stamps against the registry constant). */
export const G5_ENVELOPE_SCHEMA = ENVELOPE_SCHEMA;

/** Fault-class lookup for the two G5 conditions (the shared
 * registry's own answer — never a second table). */
export function g5ConditionClass(code: string): FaultClass | null {
  const found = conditions().find((c) => c.code === code);
  return found?.faultClass ?? null;
}
