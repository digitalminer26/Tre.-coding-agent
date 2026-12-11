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
  { refusalClass: "intake-refusal", producerModule: "findings/intake.ts", conditionCode: DEFERRED_RECEIPT_OWED_CODE, ref: "§14.14.5 deferred submissions refuse through the same three-class table (C6-F1)" },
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
  let prevSignificant = "";
  while (i < n) {
    const ch = source[i]!;
    const nx = source[i + 1] ?? "";
    if (ch === "/" && nx !== "*" && nx !== "/" && canStartRegex(prevSignificant, out)) {
      // Regex literal: consume through closing unescaped / outside [].
      out += ch; i++;
      let inClass = false;
      while (i < n) {
        const c = source[i]!; out += c; i++;
        if (c === "\\") { if (i < n) { out += source[i]!; i++; } continue; }
        if (c === "[") inClass = true;
        else if (c === "]") inClass = false;
        else if (c === "/" && !inClass) break;
        else if (c === "\n") break;
      }
      prevSignificant = "/";
      continue;
    }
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
      prevSignificant = q;
      continue;
    }
    out += ch;
    if (!/\s/.test(ch)) prevSignificant = ch;
    i++;
  }
  return out;
};

function canStartRegex(prev: string, outSoFar: string): boolean {
  if (prev === "") return true;
  if ("(,=:[!&|?{;+-*%<>^~".includes(prev)) return true;
  const tail = outSoFar.slice(-24);
  if (/\b(?:return|typeof|instanceof|in|of|new|delete|void|yield|await|case)$/.test(tail.trimEnd())) return true;
  return false;
}
const codeOnly = stripComments;

const importSpecifiersOf = (source: string): string[] => {
  const out: string[] = [];
  const re = /(?:from\s+|import\s*\(?\s*)["']([^"']+)["']/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) !== null) out.push(m[1]!);
  return out;
};


/** Scope spans carrying S5LogLike declarations in string-stripped code.
 * Function spans are extracted from signature starts to their matching
 * close brace; a declaration belongs to its innermost containing
 * function span (parameters in the signature belong to that span).
 * Top-level (file-scope) declarations belong to the whole-file span.
 * A receiver use is seam-bound only when its innermost containing
 * span declares that name with S5LogLike — a same-named parameter in
 * a sibling function shadows honestly (cycle-6 WH-A). */
function computeSeamSpans(codeNoStrings: string): { start: number; end: number; names: Set<string>; shadowed?: Set<string> }[] {
  const spans: { start: number; end: number; names: Set<string>; shadowed: Set<string> }[] = [];
  const fnStarts: number[] = [];
  const fnRe = /(?:^|\n)\s*(?:export\s+)?(?:async\s+)?function\s+\w*\s*\(|\b\w+\s*\([^)]*\)\s*\{|=>\s*\{|\(\s*[^)]*\)\s*=>\s*\{/g;
  let fm: RegExpExecArray | null;
  while ((fm = fnRe.exec(codeNoStrings)) !== null) {
    const braceIdx = codeNoStrings.indexOf("{", fm.index);
    if (braceIdx === -1) continue;
    let depth = 0; let end = codeNoStrings.length;
    for (let i = braceIdx; i < codeNoStrings.length; i++) {
      if (codeNoStrings[i] === "{") depth++;
      else if (codeNoStrings[i] === "}") { depth--; if (depth === 0) { end = i; break; } }
    }
    fnStarts.push(fm.index);
    spans.push({ start: fm.index, end, names: new Set<string>(), shadowed: new Set<string>() });
  }
  const fileSpan: { start: number; end: number; names: Set<string>; shadowed: Set<string> } = { start: 0, end: codeNoStrings.length, names: new Set<string>(), shadowed: new Set<string>() };
  const declRe = /(?:^|[\n{(,;])\s*(?:readonly\s+|private\s+|public\s+)?([A-Za-z_$][\w$]*)\s*:\s*S5LogLike\b|\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;\n]*?)?\bS5LogLike\b/g;
  const decls: { name: string; pos: number }[] = [];
  let m: RegExpExecArray | null;
  while ((m = declRe.exec(codeNoStrings)) !== null) {
    const name = m[1] ?? m[2];
    if (name) decls.push({ name, pos: m.index });
  }
  const filtered = decls.filter((d) => {
    const before = codeNoStrings.slice(Math.max(0, d.pos - 200), d.pos);
    const lastTypeOpen = before.lastIndexOf("type ");
    const lastFunc = Math.max(before.lastIndexOf("function "), before.lastIndexOf("=>"));
    if (lastTypeOpen > lastFunc && /\btype\s+[A-Za-z_$][\w$]*\s*=\s*\{[^}]*$/.test(before.slice(lastTypeOpen))) return false;
    return true;
  });
  const innermost = (pos: number) => {
    let best: { start: number; end: number; names: Set<string> } | null = null;
    for (const sp of spans) {
      if (pos >= sp.start && pos <= sp.end && (best === null || sp.end - sp.start < best.end - best.start)) best = sp;
    }
    return best;
  };
  const shadowed = new Map<string, number>(); // pos -> shadowed (later non-seam decl of same name in nested span)
  for (let i = 0; i < codeNoStrings.length; i++) {
    // (shadow detection below in decl scan)
    void i;
  }
  for (const d of filtered) {
    const sp = innermost(d.pos) ?? fileSpan;
    sp.names.add(d.name);
  }
  // Shadow pass: any `name: <NonSeamType>` or `const name: <Other>` declaration
  // for a seam-bound name inside a span removes it from that span.
  // Span-own text: nested function bodies blanked (offsets preserved)
  // so a sibling/nested shadow cannot delete an outer seam binding it
  // does not lexically cover (cycle-21 confirmatory F3/F4 seam twin).
  const ownTextOf = (sp: { start: number; end: number }): string => {
    let text = codeNoStrings.slice(sp.start, sp.end + 1);
    const nested = spans
      .filter((n) => n !== sp && n.start > sp.start && n.end <= sp.end)
      .sort((a, b) => a.start - b.start);
    for (const n of nested) {
      const a = n.start - sp.start;
      const b = Math.min(text.length, n.end - sp.start + 1);
      text = text.slice(0, a) + " ".repeat(Math.max(0, b - a)) + text.slice(b);
    }
    return text;
  };
  for (const sp of [...spans, fileSpan]) {
    const slice = ownTextOf(sp);
    for (const m of slice.matchAll(/(?:^|[\n{(,;])\s*(?:readonly\s+|private\s+|public\s+)?([A-Za-z_$][\w$]*)\s*:\s*(?!S5LogLike\b)([A-Za-z_$][\w$<>\[\], ]*)|\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*:\s*(?!S5LogLike\b)([A-Za-z_$][\w$<>\[\], ]*)/g)) {
      // Untyped/defaulted parameters also bind (and shadow): `function g(log)` / `function g(log = x)` in a nested span. The typed arm above misses them (cycle-25 confirmatory F3); collect param-head names whose following char is ',' or ')' or '='.
    }
    for (const m of slice.matchAll(/[(,]\s*([A-Za-z_$][\w$]*)\s*(?::([^,)=}]*))?(?:=|[,)])/g)) {
      const pn19 = m[1]!;
      const type19 = (m[2] ?? "").trim();
      if (pn19 === "S5LogLike" || type19 !== "") continue;
      // Signature-head test (cycle-26): the enclosing paren group must
      // be a parameter list — its matching ')' is followed by '{' or
      // '=>' (returns/throws annotations aside). Call arguments are
      // not bindings and must never shadow.
      let sig19 = false;
      {
        let d19 = 0;
        for (let qi19 = m.index; qi19 < slice.length; qi19++) {
          const qc19 = slice[qi19]!;
          if (qc19 === "(") d19++;
          else if (qc19 === ")") { d19--; if (d19 === 0) { const rest19 = slice.slice(qi19 + 1, qi19 + 24); sig19 = /^\s*(?::[^{;=]*)?(?:\{|=>)/.test(rest19); break; } }
          else if (qc19 === ";" || qc19 === "{") break;
        }
        // first-param matches start at '(' itself; scan from there too
        if (!sig19 && slice[m.index] === "(") {
          let e19 = 0;
          for (let qi19 = m.index; qi19 < slice.length; qi19++) {
            const qc19 = slice[qi19]!;
            if (qc19 === "(") e19++;
            else if (qc19 === ")") { e19--; if (e19 === 0) { const rest19 = slice.slice(qi19 + 1, qi19 + 24); sig19 = /^\s*(?::[^{;=]*)?(?:\{|=>)/.test(rest19); break; } }
            else if (qc19 === ";" || qc19 === "{") break;
          }
        }
      }
      if (sig19) { sp.shadowed?.add(pn19); sp.names.delete(pn19); }
    }
    for (const m of slice.matchAll(/(?:^|[\n{(,;])\s*(?:readonly\s+|private\s+|public\s+)?([A-Za-z_$][\w$]*)\s*:\s*(?!S5LogLike\b)([A-Za-z_$][\w$<>\[\], ]*)|\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*:\s*(?!S5LogLike\b)([A-Za-z_$][\w$<>\[\], ]*)/g)) {
      const shadowName = m[1] ?? m[3];
      if (shadowName) { sp.shadowed?.add(shadowName); sp.names.delete(shadowName); }
    }
  }
  for (const sp of [...spans, fileSpan]) {
    const slice = codeNoStrings.slice(sp.start, sp.end + 1);
    for (const dm of slice.matchAll(/\b(?:const|let|var)\s*\{([^}]*)\}\s*=\s*([A-Za-z_$][\w$]*)/g)) {
      if (!sp.names.has(dm[2]!)) continue;
      for (const part of dm[1]!.split(",")) {
        const nm = part.trim().split(/[:=]/)[0]?.trim();
        if (nm && /^[A-Za-z_$][\w$]*$/.test(nm)) sp.names.add(nm);
      }
    }
  }
  spans.push(fileSpan);
  return spans;
}


/** True when `code` assembles `target` from string fragments via
 * `+` concatenation, Array#join, or template interpolation
 * (cycle-6 WH-3): literal pieces in textual order within a
 * 240-char window join to exactly the target. Shipped sources
 * contain no such assembly for the walled targets. */
function assemblesTarget(code: string, target: string, requireAssembly = false): boolean {
  const litRe = /"([^"\n]*)"|'([^'\n]*)'|`([^`]*)`/g;
  const lits: { value: string; index: number }[] = [];
  let m: RegExpExecArray | null;
  while ((m = litRe.exec(code)) !== null) {
    const v = m[1] ?? m[2] ?? m[3] ?? "";
    const interp = v.replace(/\$\{[^}]*\}/g, "");
    lits.push({ value: interp, index: m.index });
  }
  for (let i = 0; i < lits.length; i++) {
    const window = code.slice(lits[i]!.index, lits[i]!.index + 240);
    if (!/\+|\.join\s*\(|\$\{|\[/.test(window)) continue;
    let joined = "";
    for (let j = i; j < lits.length && lits[j]!.index - lits[i]!.index < 240; j++) {
      joined += lits[j]!.value;
      if (joined === target) return true;
      if (!target.startsWith(joined)) break;
    }
    if (!requireAssembly && window.includes(target)) return true;
  }
  return false;
}


/** True when `code` invokes a walled effect name through a COMPUTED
 * bracket key assembled from fragments (`adapter['sp'+'awn'](...)`, or
 * a template key `adapter[`sp${'awn'}`](...)`) — the direct bracket
 * forms are pinned in the spawn regex, the assembled forms are the
 * same call spelled sideways (cycle-19 confirmatory F4). */
function assemblesComputedCall(code: string, targets: readonly string[]): boolean {
  const litRe = /("[^"\n]*"|'[^'\n]*'|`[^`\n]*`)/g;
  const lits: { value: string; index: number; end: number }[] = [];
  let m: RegExpExecArray | null;
  while ((m = litRe.exec(code)) !== null) {
    const raw = m[1]!;
    const v = raw.slice(1, -1).replace(/\$\{[^}]*\}/g, (whole19: string) => {
      // Template interpolation of a plain string literal contributes
      // its text (`sp${'awn'}` assembles "spawn"); a non-literal
      // interpolation contributes nothing decidable.
      const inner = whole19.slice(2, -1).trim();
      const quoted = /^"([^"\n]*)"$/.test(inner) ? inner.slice(1, -1)
        : /^'([^'\n]*)'$/.test(inner) ? inner.slice(1, -1)
        : "";
      return quoted;
    });
    lits.push({ value: v, index: m.index, end: m.index + m[0]!.length });
  }
  for (let i = 0; i < lits.length; i++) {
    let joined = "";
    for (let j = i; j < lits.length; j++) {
      joined += lits[j]!.value;
      const assembledHere = j > i || (lits[i]!.value !== "" && /`[^`\n]*\$\{/.test(code.slice(lits[i]!.index, lits[i]!.index + 1) + code.slice(lits[i]!.index, lits[j]!.end)));
      if (targets.includes(joined) && assembledHere) {
        // Invocation may follow arbitrary whitespace/newlines after
        // the closing bracket (cycle-20 confirmatory F3): scan the
        // full continuation, bounded only by the next literal.
        // Extend past a following ["call"]/["apply"] literal: the
        // continuation scanner must see the invocation that follows
        // it, not stop at its opening quote (cycle-26 F2b).
        let tailEnd = lits[j + 1] !== undefined ? lits[j + 1]!.index : code.length;
        if (lits[j + 1] !== undefined && (lits[j + 1]!.value === "call" || lits[j + 1]!.value === "apply")) {
          tailEnd = lits[j + 2] !== undefined ? lits[j + 2]!.index : code.length;
        }
        const after = code.slice(lits[j]!.end, tailEnd);
        if (/^\s*\]\s*(?:\(\s*|\?\.\s*\(|\??\.\s*(?:call|apply)\s*\(|\??\.?\s*\[\s*["'`]call["'`]\s*\]\s*\(|\??\.?\s*\[\s*["'`]apply["'`]\s*\]\s*\()/.test(after)) return true;
      }
      if (!targets.some((t) => t.startsWith(joined))) break;
      if (lits[j + 1] !== undefined && !/^\s*(\+|\$\{)/.test(code.slice(lits[j]!.end, lits[j + 1]!.index))) break;
    }
  }
  return false;
}

/** True when a computed bracket key is a bare identifier bound (in
 * this file) to a walled effect name by a const/local string
 * initializer (`const k = "spawn"; adapter[k](...)`, cycle-25
 * confirmatory F2). Only simple literal bindings count. */
function assemblesVarKeyCall(code: string, targets: readonly string[]): boolean {
  const litAlt19 = `"([^"\\n]*)"|'([^'\\n]*)'|` + "`([^`\\n]*)`";
  const bindRe19 = new RegExp('\\b(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*(["\x27][^"\x27\\n]*["\x27]|\\`[^`\\n]*\\`)(?:\\s*\\+\\s*(?:["\x27][^"\x27\\n]*["\x27]|\\`[^`\\n]*\\`))*', "g");
  const joinRe19 = new RegExp('\\b(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*\\[[^\\]]*\\]\\s*\\.\\s*join\\s*\\(', "g");
  const boundNames19 = new Set<string>();
  let bm19: RegExpExecArray | null;
  while ((bm19 = bindRe19.exec(code)) !== null) {
    const val19 = bm19[0].slice(bm19[0].indexOf("=") + 1).replace(/["'`+\s]/g, "").replace(/\$\{[^}]*\}/g, "");
    if (targets.includes(val19)) boundNames19.add(bm19[1]!);
  }
  let jm19: RegExpExecArray | null;
  while ((jm19 = joinRe19.exec(code)) !== null) {
    const arr19 = jm19[0].slice(jm19[0].indexOf("[") + 1, jm19[0].lastIndexOf("]"));
    const parts19 = arr19.split(",").map((t19) => t19.trim().replace(/^["'`]|["'`]$/g, "")).filter((t19) => t19 !== "");
    const joined19 = parts19.join("");
    if (targets.includes(joined19)) boundNames19.add(jm19[1]!);
  }
  if (boundNames19.size === 0) return false;
  for (const name19 of boundNames19) {
    const esc19 = name19.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const callRe19 = new RegExp('\\[\\s*' + esc19 + '\\s*\\]\\s*(?:\\(\\s*|\\?\\.\\s*\\(|\\.?\\s*\\[\\s*["`]call["`]\\s*\\]\\s*\\(|\\.\\s*(?:call|apply)\\s*\\()');
    if (callRe19.test(code)) return true;
  }
  return false;
}

/** Blank inventory.ts's own wall-pattern regex literals (only) so the
 * defining module is scanned universally without self-tripping on the
 * patterns it exists to enforce. A literal is blanked only when it
 * sits on a line that also defines a wall regex (contains `new RegExp`
 * is not used; pattern lines carry the regex literal for a wall arm).
 * Narrow by construction: lines matching /RegExp|\.test\(|matchAll\(/ are
 * pattern-definition lines; blank string/template literals on them. */
function blankWallPatternLiterals(code: string): string {
  return code.split("\n").map((line) => {
    const isPatternLine = /\.test\(|matchAll\(|RegExp|description\s*:|assemblesTarget\(|child_process|worker_threads|assemblesComputedCall\(/.test(line);
    const isOperative = /require\s*\(|import\s*\(|new\s+Worker|mintExchange\s*\(|kind\s*:|\b\w+\s*=\s*["'`]|\breturn\s*\{|[{,]\s*(?:verdict|kind)\s*:\s*["'`]/.test(line);
    if (!isPatternLine || isOperative) return line;
    // Pattern-definition line: blank only string/template literal
    // CONTENTS (operative code on the line survives — cycle-8 WJ-1:
    // a real construction sharing a line with a pattern test must
    // still be visible to the walls).
    return line.replace(/"([^"\n]*)"|'([^'\n]*)'|`([^`]*)`/g, '""');
  }).join("\n");
}

export const NON_GOAL_WALLS: readonly NonGoalWall[] = Object.freeze([
  {
    id: "gr-o-no-child-process-import",
    description: "source-pattern tripwire: no src/partition/ source imports child_process/worker_threads (not a runtime-isolation guarantee)",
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
        const w1Scan = (f.path === "inventory.ts" || f.path.endsWith("/partition/inventory.ts")) ? blankWallPatternLiterals(code) : code;
        if (assemblesTarget(w1Scan, "child_process", true) || assemblesTarget(w1Scan, "worker_threads", true)
          || assemblesTarget(w1Scan, "node:child_process", true) || assemblesTarget(w1Scan, "node:worker_threads", true)) {
          violations.push(`${f.path}: assembles a walled module specifier from fragments`);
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
        const w1RefScan = (f.path === "inventory.ts" || f.path.endsWith("/partition/inventory.ts")) ? blankWallPatternLiterals(code) : code;
        if ((/["'`]child_process["'`]/.test(w1RefScan) || /["'`]node:child_process["'`]/.test(w1RefScan)
            || /child["'`]\s*\+/.test(w1RefScan) || /\+\s*["'`]_?process["'`]/.test(w1RefScan) || /["'`]chi["'`]\s*\+/.test(w1RefScan)
            || /worker["'`]\s*\+/.test(w1RefScan) || /\+\s*["'`]_?threads["'`]/.test(w1RefScan)
            || /require\s*\(/.test(w1RefScan) && /child/.test(w1RefScan))) {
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
        // comment is stripped above). WH: no defining-module exemption —
        // inventory.ts scan blanks only its own wall-pattern regex
        // literals (blankWallPatternLiterals), never whole-file.
        const scanCode = isDefiningModule ? blankWallPatternLiterals(code) : code;
        if (/["'`]cycle-boundary["'`]/.test(scanCode) || /kind\s*:\s*["'`]boundary["'`]/.test(scanCode)) {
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
        const hasCycleFrag = /["'`]cycle-?["'`]/.test(scanCode);
        const hasBoundaryFrag = /["'`]-?boundary["'`]/.test(scanCode);
        const hasFragmentConcat = hasCycleFrag && hasBoundaryFrag
          && (/["'`]cycle-?["'`]\s*\+/.test(scanCode) || /\+\s*["'`]-?boundary["'`]/.test(scanCode)
            || /\.join\s*\(/.test(scanCode) || /\$\{/.test(scanCode));
        const hasVariableKind = /kind\s*:\s*(?!["'`])[A-Za-z_$\[]/.test(scanCode);
        const hasLiteralConcatKind = /kind\s*:\s*(?:["'`]cycle[^"'`]*["'`]\s*\+|["'`]cycle[^"'`]*["'`]\s*\.join\s*\(|`cycle[^`]*boundary)/.test(scanCode)
          || /kind\s*:\s*\[[^\]]*["'`]cycle["'`][^\]]*["'`]boundary["'`][^\]]*\]\s*\.join\s*\(/.test(scanCode);
        if ((hasFragmentConcat && hasVariableKind) || hasLiteralConcatKind || assemblesTarget(scanCode, "cycle-boundary")) {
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
        const rawCode = codeOnly(f.source);
        const code = (f.path === "inventory.ts" || f.path.endsWith("/partition/inventory.ts")) ? blankWallPatternLiterals(rawCode) : rawCode;
        const codeNoStrings = code
          .replace(/"([^"\n]*)"|'([^'\n]*)'/g, '""')
          .replace(/`([^`]*)`/g, (_whole, tpl: string) => "`" + tpl.replace(/\$\{([^{}]*)\}/g, (_m: string, expr: string) => expr) + "`");
        // Spawn/merge arms (row o: no worker-spawn, no merge):
        // spawn-shaped calls and merge-shaped identifiers in code.
        if (/(?:^|[^\w.])(?:spawn|spawnSync|exec|execSync|execFile|execFileSync|fork)\s*\(|\.(?:fork|spawn|spawnSync|execFileSync|execFile|execSync)\s*(?:\?\.)?\s*\(|\.(?:fork|spawn|spawnSync|execFileSync|execFile|execSync)(?:\?\.|\.)(?:call|apply)\s*\(|\.(?:exec)\s*(?:\?\.)\s*\(|\.(?:exec)(?:\?\.|\.)(?:call|apply)\s*\(|\[\s*["'`]spawn["'`]\s*\](?:\?\.|\.)?(?:call|apply)\s*\(|\[\s*["'`]spawn["'`]\s*\]\s*\(|\[\s*["'`]exec["'`]\s*\](?:\?\.|\.)?(?:call|apply)\s*\(|\[\s*["'`]exec["'`]\s*\]\s*\(|\[\s*["'`]fork["'`]\s*\](?:\?\.|\.)?(?:call|apply)\s*\(|\[\s*["'`]fork["'`]\s*\]\s*(?:\?\.)?\s*\(|\[\s*["'`]execSync["'`]\s*\](?:\?\.|\.)?(?:call|apply)\s*\(|\[\s*["'`]execSync["'`]\s*\]\s*(?:\?\.)?\s*\(|\[\s*["'`]execFileSync["'`]\s*\](?:\?\.|\.)?(?:call|apply)\s*\(|\[\s*["'`]execFileSync["'`]\s*\]\s*(?:\?\.)?\s*\(|\[\s*["'`]spawnSync["'`]\s*\](?:\?\.|\.)?(?:call|apply)\s*\(|\[\s*["'`]spawnSync["'`]\s*\]\s*(?:\?\.)?\(\s*|\[\s*["'`]execFile["'`]\s*\](?:\?\.|\.)?(?:call|apply)\s*\(|\[\s*["'`]execFile["'`]\s*\]\s*(?:\?\.)?\(\s*|\[\s*["'`]spawn["'`]\s*\]\s*\?\.\(|\[\s*["'`]exec["'`]\s*\]\s*\?\.\(|\[\s*["'`]merge["'`]\s*\]\s*(?:\?\.)?\s*\(|\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\.(?:spawn|spawnSync|exec|execSync|execFile|execFileSync|fork)\b[\s\S]{0,200}?\b\1\s*\(|new\s+(?:[A-Za-z_$][\w$]*\.)*Worker\s*\(|new\s+\(\s*[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*|\[\s*["'`]Worker["'`]\s*\])\s*\)\s*\(|new\s+[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\[\s*["'`]Worker["'`]\s*\]\s*\(/.test(code)
          || assemblesComputedCall(code, ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"])
          || assemblesVarKeyCall(code, ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"])
          || Array.from(codeNoStrings.matchAll(/([A-Za-z_$][\w$]*)\.exec\s*\(/g)).some((mm) => {
            const recv = mm[1]!;
            const esc = recv.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            // Evidence must precede the call in the SAME innermost
            // span (or file scope): reuse seam-span machinery shape
            // — find declaration offsets and check containment.
            const declRes = [
              new RegExp(`\\b${esc}\\s*(?::[^=;\\n]*\\bRegExp\\b|=[^;\\n]*/[^/\\n]*/)`),
              new RegExp(`\\b${esc}\\s*:\\s*RegExp\\b`),
            ];
            const callPos = mm.index ?? 0;
            // Span-local evidence (cycle-19 confirmatory F1/F2): the
            // cycle-18 file-wide test let sibling-span evidence exempt
            // an untyped receiver (F1) and let an unrelated sibling
            // shadow revoke lawful evidence (F2). Evidence and shadow
            // are now judged in the call's INNERMOST containing span
            // (file scope counts as its own span): a RegExp declaration
            // for this receiver inside that span evidences it; a
            // same-name non-RegExp binding (typed otherwise, untyped
            // parameter, destructured parameter, or non-regex
            // initializer) inside the same span revokes it. Declarations
            // in sibling spans neither evidence nor revoke.
            const spans19 = ((): { start: number; end: number }[] => {
              const out: { start: number; end: number }[] = [{ start: 0, end: codeNoStrings.length }];
              const fnRe19 = /(?:^|\n)\s*(?:export\s+)?(?:async\s+)?function\s+\w*\s*\([^)]*\)\s*(?::[^{;]*)?\{|\b\w+\s*\((?:[^()]|\([^()]*\))*\)\s*(?::[^{;]*)?\{|=>\s*\{|\(\s*[^)]*\)\s*=>\s*\{/g;
              let f19: RegExpExecArray | null;
              while ((f19 = fnRe19.exec(codeNoStrings)) !== null) {
                const braceIdx = codeNoStrings.indexOf("{", f19.index + f19[0].length - 1);
                if (braceIdx === -1) continue;
                let depth = 0;
                for (let i2 = braceIdx; i2 < codeNoStrings.length; i2++) {
                  const c2 = codeNoStrings[i2]!;
                  if (c2 === "{") depth++;
                  else if (c2 === "}") { depth--; if (depth === 0) { out.push({ start: f19.index, end: i2 }); break; } }
                }
              }
              return out;
            })();
            // Lexical resolution (cycle-20 confirmatory F2): walk
            // containing spans innermost → outermost. Evidence in a
            // span counts unless an INNER span (between evidence and
            // call) binds the same name non-RegExp. A closure over a
            // file-scope regex is lawful; a shadowing parameter in
            // the closure revokes it. Sibling spans never consulted.
            const containing19 = spans19
              .filter((sp19) => callPos >= sp19.start && callPos <= sp19.end)
              .sort((a19, b19) => (a19.end - a19.start) - (b19.end - b19.start));
            const shadowRes19 = [
              new RegExp(`\\{\\s*${esc}\\b[^}]*[,}]|[(,]\\s*${esc}\\b(?!\\s*:\\s*RegExp\\b)\\s*(?::[^,)=}]*|=[^,)]*)(?:=|[,)])`),
              new RegExp(`\\b${esc}\\s*:\\s*(?!RegExp\\b)[A-Za-z_$][\\w$<>\\[\\], ]*`),
              new RegExp(`\\b(?:const|let|var)\\s+${esc}\\s*[:=](?![^;\\n]*(?:\\bRegExp\\b|/))`),
              new RegExp(`[(,]\\s*${esc}\\s*=(?![^;\\n]*(?:\\bRegExp\\b|/))`),
            ];
            // Span text excludes nested function bodies other than the
            // one on the path to the call (cycle-21 confirmatory F3):
            // a sibling function's same-name parameter must not shadow
            // an outer binding the call actually resolves to.
            const spanTextOwn19 = (sp19: { start: number; end: number }): string => {
              let text19 = codeNoStrings.slice(sp19.start, sp19.end + 1);
              const nested19 = spans19
                .filter((n19) => n19 !== sp19 && n19.start > sp19.start && n19.end <= sp19.end
                  && !(callPos >= n19.start && callPos <= n19.end))
                .sort((a19, b19) => a19.start - b19.start);
              for (const n19 of nested19) {
                const a19 = n19.start - sp19.start;
                const b19 = Math.min(text19.length, n19.end - sp19.start + 1);
                text19 = text19.slice(0, a19) + " ".repeat(Math.max(0, b19 - a19)) + text19.slice(b19);
              }
              return text19;
            };
            const evidenceIn19 = (sp19: { start: number; end: number }): boolean => {
              const text19 = spanTextOwn19(sp19);
              const head19 = text19.slice(0, Math.min(text19.length, callPos - sp19.start + 1));
              if (declRes.some((re) => re.test(head19))) return true;
              if (new RegExp(`\\b${esc}\\s*(?::[^=;,\\n]*)?=\\s*(?:new\\s+RegExp\\b|/[^/\\n]*/)`).test(head19)) return true;
              if (new RegExp(`\\b${esc}\\b\\s*:\\s*RegExp\\b[^;\\n]{0,40}=`).test(head19)) return true;
              if (new RegExp(`\\bfor\\s*\\(\\s*(?:const|let|var)\\s+${esc}\\b[^)]*\\bof\\s+[^)]*(?:RegExp|/[^/\\n]*/)`).test(head19)) return true;
              const fm19 = new RegExp(`\\bfor\\s*\\(\\s*(?:const|let|var)\\s+${esc}\\b[^)]*\\bof\\s+([A-Za-z_$][\\w$]*)`).exec(head19);
              if (fm19 !== null) {
                const iterName19 = fm19[1]!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
                const arrM19 = new RegExp(`\\b(?:const|let|var)\\s+${iterName19}\\s*(?::[^=;\\n]*)?=\\s*\\[([^\\]]*)\\]`).exec(head19);
                if (arrM19 !== null) {
                  const elems19 = (arrM19[1] ?? "").split(",").map((e19) => e19.trim()).filter((e19) => e19 !== "");
                  const allRe19 = elems19.every((e19) => e19.startsWith("/") || e19.startsWith("new RegExp") || e19.startsWith("new  RegExp"));
                  if (elems19.length > 0 && allRe19) return true;
                }
              }
              return false;
            };
            const shadowIn19 = (sp19: { start: number; end: number }): boolean => {
              const text19 = spanTextOwn19(sp19);
              const head19 = text19.slice(0, Math.min(text19.length, callPos - sp19.start + 1));
              const paramText19 = text19;
              if (shadowRes19.some((re) => re.test(head19))) return true;
              // Untyped parameter shadow (cycle-27 confirmatory F1
              // refinement): `function bad(esc)` binds esc — the
              // enclosing paren group must be a signature head
              // (matching ')' followed by '{' or '=>'), so ordinary
              // call arguments like `consume(r)` never shadow.
              const bareParam19 = new RegExp(`[(,]\\s*${esc}\\b\\s*(?:,|\\)|=)`, "g");
              bareParam19.lastIndex = 0;
              let bm19: RegExpExecArray | null;
              while ((bm19 = bareParam19.exec(paramText19)) !== null) {
                if (bareParam19.lastIndex <= bm19.index) bareParam19.lastIndex = bm19.index + 1;
                // Locate the enclosing '(' (also for ','-started
                // matches in non-first param positions, cycle-29 F1):
                // walk backward to an unmatched '('.
                let openIdx19 = bm19.index;
                if (paramText19[bm19.index] !== "(") {
                  let bd19 = 0;
                  for (let bi19 = bm19.index; bi19 >= 0; bi19--) {
                    const bc19 = paramText19[bi19]!;
                    if (bc19 === ")") bd19++;
                    else if (bc19 === "(") { if (bd19 === 0) { openIdx19 = bi19; break; } bd19--; }
                    else if (bc19 === ";" || bc19 === "{") break;
                  }
                }
                let d19 = 0;
                for (let qi19 = openIdx19; qi19 < paramText19.length; qi19++) {
                  const qc19 = paramText19[qi19]!;
                  if (qc19 === "(") d19++;
                  else if (qc19 === ")") {
                    d19--;
                    if (d19 === 0) {
                      const rest19 = paramText19.slice(qi19 + 1, qi19 + 24);
                      const sigHit19 = /^\s*(?::[^{;=]*)?(?:\{|=>)/.test(rest19);
                      if (sigHit19) return true;
                      break;
                    }
                  } else if (qc19 === ";" || qc19 === "{") break;
                }
              }
              return false;
            };
            let resolved19 = false;
            for (const sp19 of containing19) {
              if (shadowIn19(sp19)) { resolved19 = false; break; }
              if (evidenceIn19(sp19)) { resolved19 = true; break; }
            }
            if (!resolved19) return true;
            // Reassignment revocation (cycle-22 confirmatory F2): a
            // plain `esc = <non-evidenced>` between the last evidence
            // and the call revokes it, in the innermost containing
            // span's own text. `esc = /lit/` and `esc = new RegExp`
            // re-evidence instead.
            {
              // Scan EVERY containing span's own text (cycle-24
              // confirmatory F2): a sibling function that writes the
              // shared outer binding (`function f(){ r = adapter; }`)
              // can replace the evidenced value before the call's
              // span runs — revoke on any non-evidenced write found
              // in any containing span before the call position.
              const whole19 = codeNoStrings;
              const assignWindow19 = whole19.slice(0, callPos + 1);
              const assignResWhole19 = new RegExp(`(?<![\\w$.])${esc}\\s*=(?![=>])\\s*([^;\\n]*)`, "g");
              {
                let amW19: RegExpExecArray | null;
                while ((amW19 = assignResWhole19.exec(assignWindow19)) !== null) {
                  // Parameter-head exclusion (cycle-25 confirmatory F1):
                  // `function sibling(r = adapter)` binds a LOCAL r —
                  // its default is not a write to the outer binding.
                  // Textual test: scanning back on this line from the
                  // match, an unmatched '(' (no ')' or ';' first) means
                  // the match sits inside a parameter list.
                  const beforeW19 = assignWindow19.slice(Math.max(0, amW19.index - 200), amW19.index);
                  const lineStartW19 = beforeW19.lastIndexOf("\n") + 1;
                  const segW19 = beforeW19.slice(lineStartW19);
                  let depthW19 = 0; let inParamsW19 = false;
                  for (let ci19 = segW19.length - 1; ci19 >= 0; ci19--) {
                    const ch19 = segW19[ci19]!;
                    if (ch19 === ")") depthW19++;
                    else if (ch19 === "(") { if (depthW19 === 0) { inParamsW19 = true; break; } depthW19--; }
                    else if (ch19 === ";" || ch19 === "{") break;
                  }
                  if (inParamsW19) continue;
                  // Sibling-local declaration exclusion (cycle-26
                  // confirmatory F1): `const esc = ...` inside a
                  // function body binds a LOCAL esc — not a write to
                  // the outer evidenced binding.
                  if (/\b(?:const|let|var)\s+$/.test(beforeW19.slice(-24))) continue;
                  const rhsW19 = amW19[1] ?? "";
                  // Sibling-local binding exclusion (cycle-28
                  // confirmatory F1): if the match sits inside a
                  // sibling span that declares esc locally
                  // (let/const/var/parameter), the write targets
                  // that local binding, not the outer one.
                  if (amW19.index >= callPos) continue;
                  {
                    let local19 = false;
                    for (const spW19 of spans19) {
                      if (amW19.index >= callPos) continue;
                      if (spW19.start === 0 && spW19.end === assignWindow19.length) continue;
                      if (amW19.index < spW19.start || amW19.index > spW19.end) continue;
                      if (spW19.start === 0) continue;
                      if (callPos >= spW19.start && callPos <= spW19.end) continue;
                      const bodyW19 = whole19.slice(spW19.start, spW19.end + 1);
                      if (new RegExp(`\\b(?:const|let|var)\\s+${esc}\\b`).test(bodyW19)
                        || new RegExp(`[(,]\\s*${esc}\\b\\s*(?:,|\\)|:|=)`).test(bodyW19)) { local19 = true; break; }
                    }
                    if (local19) continue;
                  }
                  if (/^\s*(?:new\s+RegExp\b|\/)/.test(rhsW19)) continue;
                  if (!/^\s*(?:new\s+RegExp\b|\/|RegExp\b)/.test(rhsW19)) return true;
                }
              }
              for (const scan19 of containing19) {
                const text19 = spanTextOwn19(scan19);
                const head19 = text19.slice(0, Math.min(text19.length, callPos - scan19.start + 1));
                const assignRes19 = new RegExp(`(?<![\\w$.])${esc}\\s*=(?![=>])\\s*([^;\\n]*)`, "g");
                let am19: RegExpExecArray | null;
                while ((am19 = assignRes19.exec(head19)) !== null) {
                  const rhs19 = am19[1] ?? "";
                  // Only the FIRST (declaration) assignment may evidence;
                  // a later plain reassignment must be judged on its own
                  // RHS — but the declaration site itself is exempt here
                  // because evidence was already resolved above. Skip any
                  // match that is the declaration introducing a regex.
                  if (/^\s*(?:new\s+RegExp\b|\/)/.test(rhs19)) continue;
                  if (!/^\s*(?:new\s+RegExp\b|\/|RegExp\b)/.test(rhs19)) return true;
                }
              }
            }
            return false;
          })) {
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
        if (/[{,]\s*verdict\s*[,}]/.test(code) && /\bverdict\s*=\s*[`"'](?:clean|unclean|needs-owner|budget-exhausted|exhausted|blocked|continue)[`"']/.test(code)) {
          violations.push(`${f.path}: boundary verdict construction`);
        }
        for (const vm of code.matchAll(/verdict\s*:\s*([`"'A-Za-z_$][^,;\n}]*)/g)) {
          if (/clean|unclean|needs-owner|budget-exhausted|exhausted|blocked|continue/i.test(vm[1]!)) {
            violations.push(`${f.path}: boundary verdict construction`);
            break;
          }
        }
        if (/kind\s*:\s*[`"']convergence-verdict[`"']/.test(code) || assemblesTarget(code, "convergence-verdict", true)) {
          violations.push(`${f.path}: convergence-verdict construction`);
        }
        // Seam evidence must be a TYPE import of S5LogLike — a
        // bare token/string mention anywhere exempts nothing.
        const hasSeamImport = /import[^;]*S5LogLike/.test(code)
          || /interface\s+S5LogLike\b/.test(code);
        // Per-receiver seam evidence (cycle-1 UB-3): a call is
        // exempt only when ITS receiver identifier is declared
        // with an S5LogLike type in this file (parameter, field,
        // or local) — file-level import alone exempts nothing.
        // Seam authority (WH-A): exact seam imports only — either
        // findings/s5log.ts directly, or partition/snapshot.ts (the
        // local re-export/definition owner) — plus a local
        // interface definition. Substring paths such as
        // ./not-snapshot-evil.js authorize nothing.
        // Lexical resolution (cycle-10 XL-2): the specifier must
        // resolve, relative to the IMPORTING file's directory,
        // to findings/s5log.js or partition/snapshot.js exactly.
        const seamResolves = (spec: string): boolean => {
          const dirParts = f.path.includes("/") ? f.path.split("/").slice(0, -1) : ["src", "partition"];
          const out: string[] = [...dirParts];
          for (const seg of spec.split("/")) {
            if (seg === "" || seg === ".") continue;
            if (seg === "..") { out.pop(); continue; }
            out.push(seg);
          }
          const joined = out.join("/");
          return joined.endsWith("findings/s5log.js") || joined.endsWith("partition/snapshot.js");
        };
        const seamSpecifiers: string[] = [];
        for (const m of code.matchAll(/from\s*["']([^"']+)["']/g)) seamSpecifiers.push(m[1]!);
        const seamImportOk = seamSpecifiers.some((sp) => seamResolves(sp));
        // Per-import binding (cycle-11 XM-1): the S5LogLike NAMED
        // import's OWN specifier must resolve — authority cannot be
        // borrowed from an unrelated import in the same file.
        const namedSeamImport = (() => {
          for (const im of code.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s+from\s*["']([^"']+)["']/g)) {
            // Local binding must be exactly `S5LogLike` (unaliased):
            // `S5LogLike as Genuine` binds Genuine, not S5LogLike —
            // a second evil S5LogLike import then shadows nothing.
            const bindsLocal = im[1]!.split(",").some((part) => {
              const t = part.trim().replace(/^type\s+/, "");
              return t === "S5LogLike";
            });
            if (bindsLocal && seamResolves(im[2]!)) return true;
          }
          return false;
        })();
        const localSeamDefined = /interface\s+S5LogLike[^\{]*\{[^}]*appendUnit\s*\(\s*make\s*:/.test(code);
        const seamAliasShadow = /type\s+S5LogLike\s*=/.test(code);
        const hasRealSeam = !seamAliasShadow && (namedSeamImport || localSeamDefined);
        // Scope-sensitive receiver collection: split code into
        // brace-delimited scopes by tracking function/block spans.
        // A receiver name is seam-bound only inside the span where
        // its S5LogLike declaration occurs.
        const seamSpans: { start: number; end: number; names: Set<string>; shadowed?: Set<string> }[] = [];
        if (hasRealSeam) {
          const spans = computeSeamSpans(codeNoStrings);
          for (const sp of spans) seamSpans.push(sp);
        }
        const isSeamReceiverAt = (name: string, pos: number): boolean => {
          // Lexical resolution (cycle-21 confirmatory F4): a nested
          // closure inherits an outer S5LogLike binding; only an
          // intervening same-name shadow (already deleted from that
          // span's names by the shadow pass) stops the walk. Containing
          // spans are tried innermost-outward; the first span that
          // BINDS the name at all decides.
          const containing = seamSpans
            .filter((sp) => pos >= sp.start && pos <= sp.end)
            .sort((a, b) => (a.end - a.start) - (b.end - b.start));
          for (const sp of containing) {
            if (sp.shadowed?.has(name)) return false;
            if (sp.names.has(name)) return true;
          }
          return false;
        };
        // Destructured appendUnit extraction from ANY carrier
        // (cycle-5 VG-4): bare `appendUnit(...)` calls and
        // `const {appendUnit} = x` extractions trip everywhere.
        for (const dm of codeNoStrings.matchAll(/\b(?:const|let|var)\s*\{[^}]*appendUnit[^}]*\}\s*=\s*([A-Za-z_$][\w$]*)/g)) {
          if (!isSeamReceiverAt(dm[1]!, dm.index)) {
            violations.push(`${f.path}: destructured appendUnit extraction`);
          }
        }
        // Bare appendUnit(...) calls: exempt only seam-declared
        // locals (snapshot.ts's captured seam function). The
        // defining module's own synthetic-source literals name
        // the pattern — exempt the exact module from THIS arm.
        const isDefining = f.path === "inventory.ts" || f.path.endsWith("/partition/inventory.ts");
        const bareRe = /(?:^|[^\w.])appendUnit\s*\(/g;
        let bm: RegExpExecArray | null;
        while ((bm = bareRe.exec(codeNoStrings)) !== null) {
          if (!isSeamReceiverAt("appendUnit", bm.index)) {
            violations.push(`${f.path}: bare appendUnit call`);
          }
        }
        for (const m of codeNoStrings.matchAll(/([A-Za-z_$][\w$]*)\??\.\s*appendUnit/g)) {
          if (!isSeamReceiverAt(m[1]!, m.index)) violations.push(`${f.path}: appendUnit on non-seam receiver ${m[1]}`);
        }
        for (const m of codeNoStrings.matchAll(/appendUnit\.call\s*\(\s*([A-Za-z_$][\w$]*)/g)) {
          if (!isSeamReceiverAt(m[1]!, m.index)) violations.push(`${f.path}: appendUnit.call on non-seam receiver ${m[1]}`);
        }
        if (/\[\s*["'`]appendUnit["'`]\s*\]\s*(?:\?\.|\(|\.call\s*\()/.test(code)
          || /\[\s*["'`]appendUnit["'`]\s*\]\s*\.call\s*\(/.test(code)) {
          violations.push(`${f.path}: bracket appendUnit access`);
        }
        // Assembled / variable appendUnit keys (cycle-26 confirmatory
        // F4): `adapter['append'+'Unit'](x)`, `const k='appendUnit';
        // adapter[k](x)` — resolved targets still require seam
        // authority on the receiver. Receiver must be seam-bound at
        // the bracket position to pass.
        if (assemblesComputedCall(code, ["appendUnit"]) || assemblesVarKeyCall(code, ["appendUnit"])) {
          const keyPos19 = code.search(/\[\s*(?:["'`][^"'`]*["'`]\s*(?:\+|\])|[A-Za-z_$][\w$]*\s*\])/);
          violations.push(`${f.path}: bracket appendUnit access (assembled/variable key)`);
          void keyPos19;
        }
        void hasSeamImport;
        // P13 arm is CALL-SHAPED and universal (cycle-6 WH-2):
        // the defining module's own regex literal spells
        // `mintExchange\s*\(` — the backslash breaks the
        // call-shape match, so no exemption is needed or taken.
        if (/mintExchange\s*\(/.test(code)) {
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
  /** Optional test sources: when supplied, every vector must also
   * be pinned by an exact test-name token in the pinning suite for
   * its declared producer (cycle-6 WH-D trace enforcement). */
  readonly testSources?: readonly { readonly path: string; readonly source: string }[];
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
  const pinFileFor = (producerModule: string): string | undefined => {
    const m: Record<string, string> = {
      "scope.ts": "partition-step1.test.ts", "groups.ts": "partition-step2-groups.test.ts",
      "canon.ts": "partition-step3-canon.test.ts", "snapshot.ts": "partition-step3-snapshot.test.ts",
      "authorize.ts": "partition-authorize.test.ts", "escapes.ts": "partition-escapes.test.ts",
      "escape-gate.ts": "partition-escape-gate.test.ts", "retention.ts": "partition-retention.test.ts",
      "deferral.ts": "partition-deferral.test.ts", "inventory.ts": "partition-inventory.test.ts",
      "intake.ts": "partition-step1.test.ts",
    };
    return m[producerModule];
  };
  const testNameStringsOf = (srcText: string): string[] => {
    const names: string[] = [];
    for (const line of srcText.split("\n")) {
      if (/^\s*test\(/.test(line) || /^\s*it\(/.test(line)) {
        const mm = /test\(\s*["']([^"']+)["']/.exec(line) ?? /it\(\s*["']([^"']+)["']/.exec(line);
        if (mm) names.push(mm[1]!);
      }
    }
    return names;
  };
  const exactIn = (names: readonly string[], id: string): boolean => {
    const esc = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`(^|[^A-Za-z0-9_-])${esc}([^A-Za-z0-9_-]|$)`);
    return names.some((n) => re.test(n));
  };
  for (const row of G5_VECTOR_PRODUCERS) {
    if (!allSources.some((f) => f.path.endsWith(row.producerModule))) {
      problems.push(`vector ${row.vector} producer ${row.producerModule} not in the supplied module set`);
      continue;
    }
    if (args.testSources !== undefined) {
      const pin = pinFileFor(row.producerModule);
      const pinSrc = args.testSources.find((f) => f.path.endsWith(pin ?? ""));
      const invSrc = args.testSources.find((f) => f.path.endsWith("partition-inventory.test.ts"));
      const step1Src = args.testSources.find((f) => f.path.endsWith("partition-step1.test.ts"));
      const names = [
        ...(pinSrc !== undefined ? testNameStringsOf(pinSrc.source) : []),
        ...(invSrc !== undefined ? testNameStringsOf(invSrc.source) : []),
        ...(step1Src !== undefined ? testNameStringsOf(step1Src.source) : []),
      ];
      if (!exactIn(names, row.vector)) {
        problems.push(`vector ${row.vector} not pinned by exact test name in ${pin ?? "?"} (producer ${row.producerModule})`);
      }
    }
  }
  for (const v of checkNonGoalWalls(args.partitionSources)) problems.push(v);
  return { ok: problems.length === 0, problems };
}

/** The G5 envelope schema literal (re-exported for wall tests
 * that pin builder stamps against the registry constant). */
/** The GR row ids (mapping rows a..o) and the module that owns
 * each row's behavior — totality requires every row id to appear
 * in its producer module (section headers included: rows are
 * owned by headers by design, cycle-6 WH honesty note). */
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
