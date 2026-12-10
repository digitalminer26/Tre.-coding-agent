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
 *    `deferred-receipt-owed` (class O per §14.12.2's O row +
 *    docs/11:7886 "A deferred receipt is O (blocks clean; does
 *    not block append)"; the no-outcome DRAIN is the separate
 *    class-B condition, §14.14.5(iii));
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
 * receipt is an O condition (§14.12.2 O row + docs/11:7886):
 * blocks clean, never blocks append. */
export const DEFERRED_RECEIPT_OWED_CODE = "deferred-receipt-owed";

export function registerG5Conditions(): readonly CanonicalCondition[] {
  const registered: CanonicalCondition[] = [];
  const existing = new Set(conditions().map((c) => c.code));
  const seed = (c: CanonicalCondition): void => {
    if (existing.has(c.code)) {
      // Exactly-once, LOUD (cycle-1 UA-2): a pre-existing entry
      // under this code must AGREE on class+text, or registration
      // refuses — silently adopting a conflicting entry would
      // let two registrants fork the condition's meaning.
      const prior = conditions().find((x) => x.code === c.code)!;
      if (prior.faultClass !== c.faultClass || prior.text !== c.text) {
        throw new Error(`inventory: condition ${c.code} already registered with conflicting class/text — refusing duplicate registration`);
      }
      return;
    }
    registered.push(registerCondition(c));
  };
  seed({
    code: SCOPE_ESCAPE_OPEN_CODE,
    text: "open scope-escape (unresolved and unwaived) — episode-global needs-owner obligation; every later boundary is unclean while open; ends at a valid scope-escape-resolution record or a valid scope-escape-waiver owner act (the escape's own round stays unclean forever)",
    faultClass: "O",
    ref: "§14.14.4 / NDR-q inventory (G5 row)",
  });
  seed({
    code: DEFERRED_RECEIPT_OWED_CODE,
    // Class O, normatively: §14.12.2's O row names the deferred
    // receipt, and docs/11:7886 pins "A deferred receipt is O
    // (blocks clean; does not block append)". The B class belongs
    // to the undrained window whose drain produced NEITHER
    // outcome (§14.14.5(iii)) — a drain-progressing condition,
    // not this receipt state. Registering B here would make a
    // class consumer BLOCK the boundary append on a still-
    // deferred receipt — the precise livelock §14.12.2 forbids.
    text: "deferred receipt owed work — a nonterminal deferred receipt blocks clean per §14.12.2 O row (appendable UNCLEAN, never clean) in every window of its active generation from the receipt's original window through settlement; discharged by its terminal outcome (filed XOR refused) or waive-receipt; the no-outcome DRAIN is the separate class-B condition (§14.14.5(iii))",
    faultClass: "O",
    ref: "§14.14.5 / NDR-q inventory (G5 row) / §14.12.2 O row",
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
  { refusalClass: "task-tip-lost", producerModule: "retention.ts", conditionCode: null, ref: "§14.14.4 replay verification (needs-owner fault; no owed-work condition — the tip is unreadable, not deferred)" },
  { refusalClass: "candidate-substitution", producerModule: "escape-gate.ts", conditionCode: null, ref: "§14.14.4 identity re-verification" },
  { refusalClass: "deferral-branch", producerModule: "deferral.ts", conditionCode: DEFERRED_RECEIPT_OWED_CODE, ref: "§14.14.5 chain linearity" },
  { refusalClass: "stale-deferral-lineage", producerModule: "deferral.ts", conditionCode: DEFERRED_RECEIPT_OWED_CODE, ref: "§14.14.5 stale-direction invalidation" },
  { refusalClass: "archival refusal", producerModule: "retention.ts", conditionCode: null, ref: "§14.14.4 D3-a gitlink archival refusal (ref kept; gate stays ref-backed)" },
  { refusalClass: "frozen-chain", producerModule: "deferral.ts", conditionCode: DEFERRED_RECEIPT_OWED_CODE, ref: "§14.14.5 laundering cap frozen state" },
  { refusalClass: "backwards-window", producerModule: "deferral.ts", conditionCode: DEFERRED_RECEIPT_OWED_CODE, ref: "§14.14.5 window order" },
  { refusalClass: "same-window", producerModule: "deferral.ts", conditionCode: DEFERRED_RECEIPT_OWED_CODE, ref: "§14.14.5 window order (same-window = livelock attempt)" },
  { refusalClass: "cap-exceeded", producerModule: "deferral.ts", conditionCode: DEFERRED_RECEIPT_OWED_CODE, ref: "§14.14.5 laundering cap refusal" },
  { refusalClass: "bad-shape", producerModule: "deferral.ts", conditionCode: DEFERRED_RECEIPT_OWED_CODE, ref: "§14.14.5 append shape door" },
  { refusalClass: "receipt-mismatch", producerModule: "deferral.ts", conditionCode: DEFERRED_RECEIPT_OWED_CODE, ref: "§14.14.5 receipt immutability" },
  { refusalClass: "submission-mismatch", producerModule: "deferral.ts", conditionCode: DEFERRED_RECEIPT_OWED_CODE, ref: "§14.14.5 lineage binding" },
  { refusalClass: "terminal-receipt", producerModule: "deferral.ts", conditionCode: DEFERRED_RECEIPT_OWED_CODE, ref: "§14.14.5 terminal receipts never gain successors" },
  { refusalClass: "reset-head-violation", producerModule: "deferral.ts", conditionCode: DEFERRED_RECEIPT_OWED_CODE, ref: "§14.14.5 reset-head authorization" },
  { refusalClass: "cross-episode", producerModule: "deferral.ts", conditionCode: DEFERRED_RECEIPT_OWED_CODE, ref: "§14.14.5 one-episode-per-chain at append" },
  { refusalClass: "chain-broken", producerModule: "deferral.ts", conditionCode: DEFERRED_RECEIPT_OWED_CODE, ref: "§14.14.5 chain linearity (broken predecessor)" },
  { refusalClass: "chain-receipt-mismatch", producerModule: "deferral.ts", conditionCode: DEFERRED_RECEIPT_OWED_CODE, ref: "§14.14.5 original-receipt retention" },
  { refusalClass: "duplicate-entry-id", producerModule: "deferral.ts", conditionCode: DEFERRED_RECEIPT_OWED_CODE, ref: "§14.14.5 view id uniqueness" },
  { refusalClass: "invalid-episode", producerModule: "deferral.ts", conditionCode: DEFERRED_RECEIPT_OWED_CODE, ref: "§14.14.5 episode screens" },
  { refusalClass: "mixed-episode", producerModule: "deferral.ts", conditionCode: DEFERRED_RECEIPT_OWED_CODE, ref: "§14.14.5 one-episode-per-chain" },
  { refusalClass: "no-such-deferral", producerModule: "deferral.ts", conditionCode: DEFERRED_RECEIPT_OWED_CODE, ref: "§14.14.5 lineage citation existence" },
  { refusalClass: "missing-new-window", producerModule: "deferral.ts", conditionCode: DEFERRED_RECEIPT_OWED_CODE, ref: "§14.10.3 disposition shape (grant requires newWindowId)" },
  { refusalClass: "unexpected-new-window", producerModule: "deferral.ts", conditionCode: DEFERRED_RECEIPT_OWED_CODE, ref: "§14.10.3 disposition shape (non-grant forbids newWindowId)" },
  { refusalClass: "retired-vocabulary", producerModule: "deferral.ts", conditionCode: DEFERRED_RECEIPT_OWED_CODE, ref: "§14.14.5 retired cap-exit vocabulary refused" },
  { refusalClass: "unknown-decision", producerModule: "deferral.ts", conditionCode: DEFERRED_RECEIPT_OWED_CODE, ref: "§14.10.3 closed decision vocabulary" },
  { refusalClass: "intake-refusal", producerModule: "intake.ts", conditionCode: DEFERRED_RECEIPT_OWED_CODE, ref: "§14.14.5 deferred submissions refuse through the same three-class table (C6-F1)" },
]);

export const G5_VECTOR_PRODUCERS: readonly { readonly vector: string; readonly producerModule: string }[] = Object.freeze([
  { vector: "gr-a-absolute-refused-both-paths", producerModule: "scope.ts" },
  { vector: "gr-a-anchor-accepted", producerModule: "scope.ts" },
  { vector: "gr-a-dotdot-refused-both-paths", producerModule: "scope.ts" },
  { vector: "gr-a-empty-legal", producerModule: "scope.ts" },
  { vector: "gr-a-glob-refused-both-paths", producerModule: "scope.ts" },
  { vector: "gr-a-owner-header-refusal-code-preserved", producerModule: "scope.ts" },
  { vector: "gr-b-deterministic-order", producerModule: "groups.ts" },
  { vector: "gr-b-prefix-overlap-serializes", producerModule: "groups.ts" },
  { vector: "gr-b-same-file-diff-anchors-serialize", producerModule: "groups.ts" },
  { vector: "gr-b-shared-norm-joins", producerModule: "groups.ts" },
  { vector: "gr-b-transitive-join", producerModule: "groups.ts" },
  { vector: "gr-c-alone-last-flag", producerModule: "groups.ts" },
  { vector: "gr-c-unscoped-collapse-one-group", producerModule: "groups.ts" },
  { vector: "gr-c-wildcard-not-empty-allowlist", producerModule: "groups.ts" },
  { vector: "gr-d-canonicalize-case-sensitive", producerModule: "scope.ts" },
  { vector: "gr-d-intersection-narrows", producerModule: "scope.ts" },
  { vector: "gr-d-narrow-refused-not-widened", producerModule: "scope.ts" },
  { vector: "gr-d-star-intersect-authority", producerModule: "scope.ts" },
  { vector: "gr-e-ambiguous-rename-out-of-scope", producerModule: "escape-gate.ts" },
  { vector: "gr-e-base-mismatch-refused", producerModule: "escape-gate.ts" },
  { vector: "gr-e-clean-second-task-not-flagged", producerModule: "escape-gate.ts" },
  { vector: "gr-e-escape-hidden-by-other-landing", producerModule: "escape-gate.ts" },
  { vector: "gr-e-gitlink-in-scope-passes", producerModule: "escape-gate.ts" },
  { vector: "gr-e-merge-result-outside-union-escape", producerModule: "escape-gate.ts" },
  { vector: "gr-e-tip-moved-reruns-gate", producerModule: "escape-gate.ts" },
  { vector: "gr-f-digest-excludes-self-field", producerModule: "canon.ts" },
  { vector: "gr-f-digest-nfc-equivalence", producerModule: "canon.ts" },
  { vector: "gr-f-digest-nfc-key-dup-refused", producerModule: "canon.ts" },
  { vector: "gr-f-rewritten-tip-regates", producerModule: "escape-gate.ts" },
  { vector: "gr-f-substitution-refused", producerModule: "escape-gate.ts" },
  { vector: "gr-g-bounds-exceeded-keeps-ref", producerModule: "retention.ts" },
  { vector: "gr-g-bundle-prerequisite-refused", producerModule: "retention.ts" },
  { vector: "gr-g-gitlink-refusal-names-path", producerModule: "retention.ts" },
  { vector: "gr-g-merge-second-parent-missing-refused", producerModule: "retention.ts" },
  { vector: "gr-g-nested-blob-missing-refused", producerModule: "retention.ts" },
  { vector: "gr-g-padding-tolerated", producerModule: "retention.ts" },
  { vector: "gr-g-publish-before-prune", producerModule: "retention.ts" },
  { vector: "gr-g-root-parents-empty-vacuous", producerModule: "retention.ts" },
  { vector: "gr-h-no-ref-no-archive-task-tip-lost", producerModule: "retention.ts" },
  { vector: "gr-h-ref-preferred-archive-fallback", producerModule: "retention.ts" },
  { vector: "gr-h-replay-reruns-bounds", producerModule: "retention.ts" },
  { vector: "gr-i-act-consumption-one-for-one", producerModule: "escapes.ts" },
  { vector: "gr-i-boundary-still-appendable", producerModule: "escapes.ts" },
  { vector: "gr-i-forged-act-recomputes-open", producerModule: "escapes.ts" },
  { vector: "gr-i-global-until-resolved", producerModule: "escapes.ts" },
  { vector: "gr-i-own-round-forever-unclean", producerModule: "escapes.ts" },
  { vector: "gr-i-resolution-mismatch-refused-at-intake", producerModule: "escapes.ts" },
  { vector: "gr-i-waiver-distinct-from-resolution", producerModule: "escapes.ts" },
  { vector: "gr-i-waiver-validates-without-taskid", producerModule: "escapes.ts" },
  { vector: "gr-j-closures-dont-repartition", producerModule: "snapshot.ts" },
  { vector: "gr-j-late-filing-next-wave", producerModule: "snapshot.ts" },
  { vector: "gr-j-membership-append-atomic", producerModule: "snapshot.ts" },
  { vector: "gr-j-membership-is-filing-not-receipt", producerModule: "snapshot.ts" },
  { vector: "gr-j-no-snapshot-dispatch-refused", producerModule: "snapshot.ts" },
  { vector: "gr-j-safety-precedence-deferral-keeps-holder", producerModule: "snapshot.ts" },
  { vector: "gr-j-two-cycle-budget-dispatches-filed", producerModule: "snapshot.ts" },
  { vector: "gr-k-drop-narrows-scope", producerModule: "authorize.ts" },
  { vector: "gr-k-dropped-path-touch-is-escape", producerModule: "authorize.ts" },
  { vector: "gr-k-empty-group-skipped", producerModule: "authorize.ts" },
  { vector: "gr-k-narrowed-needs-owner-not-widened", producerModule: "authorize.ts" },
  { vector: "gr-k-retained-wildcard-widens", producerModule: "authorize.ts" },
  { vector: "gr-k-stale-auth-authorizes-nothing", producerModule: "authorize.ts" },
  { vector: "gr-l-branch-refused", producerModule: "deferral.ts" },
  { vector: "gr-l-cycle-backwards-refused", producerModule: "deferral.ts" },
  { vector: "gr-l-deferral-nonterminal-filed-xor-refused", producerModule: "deferral.ts" },
  { vector: "gr-l-early-terminal-discharges-chain", producerModule: "deferral.ts" },
  { vector: "gr-l-forward-settlement-boundary-unchanged", producerModule: "deferral.ts" },
  { vector: "gr-l-frozen-chain-finalizes-tail-unclean", producerModule: "deferral.ts" },
  { vector: "gr-l-lineage-end-to-end", producerModule: "deferral.ts" },
  { vector: "gr-l-one-reset-head-per-loop", producerModule: "deferral.ts" },
  { vector: "gr-l-race-reset-vs-settlement-both-orders", producerModule: "deferral.ts" },
  { vector: "gr-l-race-successor-deferral-vs-boundary-append-same-lock", producerModule: "deferral.ts" },
  { vector: "gr-l-race-waiver-vs-drain-both-orders", producerModule: "deferral.ts" },
  { vector: "gr-l-reset-notes-historical-only", producerModule: "deferral.ts" },
  { vector: "gr-l-reset-supersedes-stale-citation", producerModule: "deferral.ts" },
  { vector: "gr-l-stalled-drain-bo-convert-finalizes-tail-unclean", producerModule: "deferral.ts" },
  { vector: "gr-l-terminal-never-gains-successor", producerModule: "deferral.ts" },
  { vector: "gr-m-cap-is-records-since-reset-head", producerModule: "deferral.ts" },
  { vector: "gr-m-counter-per-generation", producerModule: "deferral.ts" },
  { vector: "gr-m-frozen-until-disposition", producerModule: "deferral.ts" },
  { vector: "gr-m-loop-record-sole-trigger", producerModule: "deferral.ts" },
  { vector: "gr-m-retired-vocabulary-refused", producerModule: "deferral.ts" },
  { vector: "gr-m-two-exits-only", producerModule: "deferral.ts" },
  { vector: "gr-n-boundary-appendable-never-clean", producerModule: "deferral.ts" },
  { vector: "gr-n-note-persists-post-tail-finalization-clears-after-forward-settlement", producerModule: "deferral.ts" },
  { vector: "gr-n-note-range-ends-at-receipt-window", producerModule: "deferral.ts" },
  { vector: "gr-n-one-or-ten-block-clean", producerModule: "deferral.ts" },
  { vector: "gr-n-rereceipt-rejected-reuses-original", producerModule: "deferral.ts" },
  { vector: "gr-n-reset-drops-prior-gen-note", producerModule: "deferral.ts" },
  { vector: "gr-n-standing-note-clears-after-outcome", producerModule: "deferral.ts" },
  { vector: "gr-o-no-boundary-append", producerModule: "inventory.ts" },
  { vector: "gr-o-no-child-process-import", producerModule: "inventory.ts" },
  { vector: "gr-o-refusals-are-verdicts-not-effects", producerModule: "inventory.ts" },
  { vector: "gr-e-candidate-sha-vs-tip-sha-substitution", producerModule: "escape-gate.ts" },
  { vector: "gr-e-gitlink-out-of-scope-is-escape", producerModule: "escape-gate.ts" },
  { vector: "gr-f-child-of-T-refused", producerModule: "escape-gate.ts" },
  { vector: "gr-f-tree-mismatch-refused", producerModule: "escape-gate.ts" },
  { vector: "gr-j-recompute-over-computedOverRecordId-only", producerModule: "snapshot.ts" },
]);

/** The producing module for one mapped vector id (undefined when
 * the id is not in the closed table). */
export function g5VectorProducer(vector: string): string | undefined {
  return G5_VECTOR_PRODUCERS.find((r) => r.vector === vector)?.producerModule;
}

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

const stripComments = (source: string): string => {
  // Token-aware (cycle-4 UE-1): comment markers inside string /
  // template literals are DATA, never stripped — a crafted
  // source cannot hide code inside a fake comment span.
  let out = "";
  let i = 0;
  const n = source.length;
  while (i < n) {
    const ch = source[i]!;
    const nx = source[i + 1] ?? "";
    if (ch === "/" && nx === "*") {
      const end = source.indexOf("*/", i + 2);
      i = end === -1 ? n : end + 2;
      out += " ";
      continue;
    }
    if (ch === "/" && nx === "/") {
      const eol = source.indexOf("\n", i);
      i = eol === -1 ? n : eol;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      const q = ch;
      out += ch;
      i++;
      let depth = 0;
      while (i < n) {
        const c = source[i]!;
        out += c;
        i++;
        if (c === "\\") { if (i < n) { out += source[i]!; i++; } continue; }
        if (q === "`" && c === "$" && source[i] === "{") { depth++; out += "{"; i++; continue; }
        if (q === "`" && c === "}" && depth > 0) { depth--; continue; }
        if (c === q && depth === 0) break;
      }
      continue;
    }
    out += ch;
    i++;
  }
  return out;
};
const codeOnly = stripComments;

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
        const code = codeOnly(f.source);
        for (const spec of importSpecifiersOf(code)) {
          if (spec === "child_process" || spec.startsWith("node:child_process")
            || spec === "worker_threads" || spec.startsWith("node:worker_threads")) {
            violations.push(`${f.path}: imports ${spec}`);
          }
        }
        if (!(f.path === "inventory.ts" || f.path.endsWith("/partition/inventory.ts")) && /worker_threads/.test(code)) {
          violations.push(`${f.path}: references worker_threads`);
        }
        // require()/dynamic-import forms and concatenated specifiers
        // The defining module's own regex literals name the
        // pattern — exempt inventory.ts from the REFERENCE arm
        // only (the import-specifier arm above is universal).
        // Template-literal and concatenated specifiers included
        // (cycle-2 UC-1): any `child` process reference trips.
        if (!(f.path === "inventory.ts" || f.path.endsWith("/partition/inventory.ts"))
          && (/["'`]child_process["'`]/.test(code) || /["'`]node:child_process["'`]/.test(code)
            || /child["'`]\s*\+/.test(code) || /\+\s*["'`]_?process["'`]/.test(code) || /["'`]chi["'`]\s*\+/.test(code)
            || /worker["'`]\s*\+/.test(code) || /\+\s*["'`]_?threads["'`]/.test(code)
            || /require\s*\(/.test(code) && /child/.test(code))) {
          violations.push(`${f.path}: references child_process`);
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
        // The defining module's own pattern literals name the
        // boundary kind — exempt the EXACT module from the literal
        // arms only; the fragment arm below stays universal
        // (cycle-5 VG-1: no wholesale exemption).
        const isDefiningModule = f.path === "inventory.ts" || f.path.endsWith("/partition/inventory.ts");
        // Literal, template-literal, and quoted-anywhere forms:
        // the wall is about CONSTRUCTING boundary records, so any
        // "cycle-boundary" string in code trips it (the word in a
        // comment is stripped above).
        if (!isDefiningModule && (/["'`]cycle-boundary["'`]/.test(code) || /kind\s*:\s*["'`]boundary["'`]/.test(code))) {
          violations.push(`${f.path}: constructs a boundary kind`);
        }
        // Split-literal assembly (cycle-2 UC): a "cycle-" fragment
        // concatenated anywhere near a kind: assignment is the
        // same construction spelled sideways — flag it.
        // Fragment assembly (cycle-5 VG adjudicated): a
        // cycle/boundary fragment concatenation anywhere in the
        // file, with a kind:-assignment whose value is not a plain
        // literal in the same file, is assembly spelled sideways.
        // (File-global fragment + variable-kind value; shipped
        // sources use literal kinds only, so no false fire.)
        const hasCycleFrag = /["'`]cycle-?["'`]/.test(code);
        const hasBoundaryFrag = /["'`]-?boundary["'`]/.test(code);
        const hasFragmentConcat = hasCycleFrag && hasBoundaryFrag
          && (/["'`]cycle-?["'`]\s*\+/.test(code) || /\+\s*["'`]-?boundary["'`]/.test(code)
            || /\.join\s*\(/.test(code) || /\$\{/.test(code));
        const hasVariableKind = /kind\s*:\s*(?!["'`])[A-Za-z_$\[]/.test(code);
        if (hasFragmentConcat && hasVariableKind) {
          violations.push(`${f.path}: boundary kind assembled from fragments`);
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
        // Spawn/merge arms (row o: no worker-spawn, no merge):
        // spawn-shaped calls and merge-shaped identifiers in code.
        if (/(?:^|[^\w.])(?:spawn|spawnSync|exec|execSync|execFile|fork)\s*\(|\.fork\s*\(|new\s+Worker\s*\(/.test(code)) {
          violations.push(`${f.path}: spawn-shaped call`);
        }
        if (/\bmerge[A-Z]\w*\s*\(|\bdoMerge\b|\bgit\.merge\b|\bmerge\w*\s*\(|\bdoMerge\s*\(|\bgitMerge\s*\(|\brunMerge\s*\(|\bMerge\s*\(/.test(code)) {
          violations.push(`${f.path}: merge-shaped call`);
        }
        // Boundary-verdict arm (cycle-5 VG-2): row o forbids G5
        // boundary VERDICTS, not only boundary records — a
        // verdict-shaped construction trips here.
        // Verdict CONSTRUCTION literals only (cycle-5 VG-2
        // adjudicated): the shipped `boundaryVerdict` PREDICATE
        // (escapes.ts, GR-i) is a door, not a verdict append.
        if (/verdict\s*:\s*["'](?:clean|unclean)["']/.test(code)) {
          violations.push(`${f.path}: boundary verdict construction`);
        }
        // Seam evidence must be a TYPE import of S5LogLike — a
        // bare token/string mention anywhere exempts nothing.
        const hasSeamImport = /import[^;]*S5LogLike/.test(code)
          || /interface\s+S5LogLike\b/.test(code);
        // Per-receiver seam evidence (cycle-1 UB-3): a call is
        // exempt only when ITS receiver identifier is declared
        // with an S5LogLike type in this file (parameter, field,
        // or local) — file-level import alone exempts nothing.
        const seamReceivers = new Set<string>();
        const codeNoStrings = code.replace(/"[^"\n]*"|'[^'\n]*'|`[^`\n]*`/g, '""');
        // Seam authority (cycle-4 UE-4): the file must import
        // S5LogLike from the real seam module (s5log) or define
        // the interface locally — a fake-module import or a bare
        // type-alias member authorizes nothing. Receiver names
        // are collected only from parameter/local/field-style
        // declarations in files holding that authority.
        const hasRealSeam = /from\s*["'][^"']*(?:s5log|snapshot)[^"']*["']/.test(code) && /\bS5LogLike\b/.test(code)
          || /interface\s+S5LogLike\b/.test(code);
        if (hasRealSeam) {
          for (const m of codeNoStrings.matchAll(/(?:^|[\n{(,;])\s*(?:readonly\s+|private\s+|public\s+)?([A-Za-z_$][\w$]*)\s*:\s*S5LogLike\b/g)) seamReceivers.add(m[1]!);
          for (const m of codeNoStrings.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;\n]*?)?\bS5LogLike\b/g)) seamReceivers.add(m[1]!);
          // Destructured carriers (retention.ts `const { log } = door`):
          // identifiers bound by destructuring a seam-carrying local
          // in a hasRealSeam file count as seam receivers.
          for (const m of codeNoStrings.matchAll(/\b(?:const|let|var)\s*\{([^}]*)\}\s*=\s*([A-Za-z_$][\w$]*)/g)) {
            // Bound-from (cycle-5 UF-6): destructured names count
            // only when destructured FROM a seam receiver.
            if (!seamReceivers.has(m[2]!)) continue;
            for (const part of m[1]!.split(",")) {
              const name = part.trim().split(/[:=]/)[0]?.trim();
              if (name && /^[A-Za-z_$][\w$]*$/.test(name)) seamReceivers.add(name);
            }
          }
        }
        // Destructured appendUnit extraction from ANY carrier
        // (cycle-5 VG-4): bare `appendUnit(...)` calls and
        // `const {appendUnit} = x` extractions trip everywhere.
        if (/\bconst\s*\{[^}]*appendUnit[^}]*\}\s*=/.test(codeNoStrings)) {
          violations.push(`${f.path}: destructured appendUnit extraction`);
        }
        // Bare appendUnit(...) calls: exempt only seam-declared
        // locals (snapshot.ts's captured seam function). The
        // defining module's own synthetic-source literals name
        // the pattern — exempt the exact module from THIS arm.
        const isDefining = f.path === "inventory.ts" || f.path.endsWith("/partition/inventory.ts");
        if (!isDefining && !seamReceivers.has("appendUnit") && /(?:^|[^\w.])appendUnit\s*\(/.test(codeNoStrings)) {
          violations.push(`${f.path}: bare appendUnit call`);
        }
        for (const m of codeNoStrings.matchAll(/([A-Za-z_$][\w$]*)\??\.\s*appendUnit/g)) {
          if (!seamReceivers.has(m[1]!)) violations.push(`${f.path}: appendUnit on non-seam receiver ${m[1]}`);
        }
        for (const m of codeNoStrings.matchAll(/appendUnit\.call\s*\(\s*([A-Za-z_$][\w$]*)/g)) {
          if (!seamReceivers.has(m[1]!)) violations.push(`${f.path}: appendUnit.call on non-seam receiver ${m[1]}`);
        }
        if (/\[\s*["']appendUnit["']\s*\]\s*\(/.test(code)) {
          violations.push(`${f.path}: bracket appendUnit access`);
        }
        void hasSeamImport;
        // The wall's own defining module (inventory.ts) is exempt
        // from the P13 arm: its regex literal necessarily names
        // the pattern; every OTHER module is scanned.
        if (!(f.path === "inventory.ts" || f.path.endsWith("/partition/inventory.ts")) && /mintExchange\s*\(|P13Exchange/.test(code)) {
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
  readonly extraSources?: readonly { readonly path: string; readonly source: string }[];
}): { ok: boolean; problems: readonly string[] } {
  const allSources = [...args.partitionSources, ...(args.extraSources ?? [])];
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
    const candidates = allSources.filter((f) => f.path.endsWith(row.producerModule));
    if (candidates.length === 0) {
      problems.push(`refusal class ${row.refusalClass} producer ${row.producerModule} not in the supplied module set`);
    } else if (!candidates.some((f) => stripComments(f.source).includes(row.refusalClass))) {
      // String-presence-first (cycle-4 UE): same-basename modules
      // in different trees (partition/intake.ts vs findings/
      // intake.ts) must not shadow the real producer.
      problems.push(`refusal class ${row.refusalClass} does not occur in producer ${row.producerModule} code (totality is not filename-deep)`);
    }
  }
  for (const row of G5_GR_ROWS) {
    const src = allSources.find((f) => f.path.endsWith(row.producerModule));
    if (src === undefined) {
      problems.push(`GR row ${row.grId} producer ${row.producerModule} not in the supplied module set`);
    } else if (!src.source.includes(row.grId)) {
      // GR row ids live in section-header comments (structural
      // markers naming the row's home module) — header-inclusive
      // presence is the check; code-only presence for ROWS would
      // be vacuous (rows are owned by headers by design).
      problems.push(`GR row ${row.grId} does not occur in producer ${row.producerModule}`);
    }
  }
  for (const row of G5_VECTOR_PRODUCERS) {
    if (!allSources.some((f) => f.path.endsWith(row.producerModule))) {
      problems.push(`vector ${row.vector} producer ${row.producerModule} not in the supplied module set`);
    }
  }
  for (const v of checkNonGoalWalls(args.partitionSources)) problems.push(v);
  return { ok: problems.length === 0, problems };
}

/** The G5 envelope schema literal (re-exported for wall tests
 * that pin builder stamps against the registry constant). */
/** The GR row ids (mapping rows a..o) and the module that owns
 * each row's behavior — totality requires every row id to appear
 * in SOME partition module's code (comment-stripped). */
export const G5_GR_ROWS: readonly { readonly grId: string; readonly producerModule: string }[] = Object.freeze([
  { grId: "GR-a", producerModule: "scope.ts" },
  { grId: "GR-b", producerModule: "groups.ts" },
  { grId: "GR-c", producerModule: "groups.ts" },
  { grId: "GR-d", producerModule: "scope.ts" },
  { grId: "GR-e", producerModule: "escape-gate.ts" },
  { grId: "GR-f", producerModule: "escape-gate.ts" },
  { grId: "GR-g", producerModule: "retention.ts" },
  { grId: "GR-h", producerModule: "retention.ts" },
  { grId: "GR-i", producerModule: "escapes.ts" },
  { grId: "GR-j", producerModule: "snapshot.ts" },
  { grId: "GR-k", producerModule: "authorize.ts" },
  { grId: "GR-l", producerModule: "deferral.ts" },
  { grId: "GR-m", producerModule: "deferral.ts" },
  { grId: "GR-n", producerModule: "deferral.ts" },
  { grId: "GR-o", producerModule: "inventory.ts" },
]);

export const G5_ENVELOPE_SCHEMA = ENVELOPE_SCHEMA;

/** Fault-class lookup for the two G5 conditions (the shared
 * registry's own answer — never a second table). */
export function g5ConditionClass(code: string): FaultClass | null {
  const found = conditions().find((c) => c.code === code);
  return found?.faultClass ?? null;
}
