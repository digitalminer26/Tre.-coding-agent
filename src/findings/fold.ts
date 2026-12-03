/**
 * findings/fold.ts — G1 step 3 (plan): the lineage fold + terminal taxonomy
 * + finalization predicates.
 *
 * Implements `docs/11-orchestrator-schema.md` §"Lineage fold — the
 * correction-of edge (NDR-n)" (doc 7462-7531), §"Terminal classification
 * (NDR-l)" (doc 7362-7390), and the fold half of §"Deferred effects &
 * settlement — when a channel may close (NDR-m)" (doc 7402-7451):
 * finalization predicates, the obligation-set settlement, and the NDR-v
 * effect-exception predicate shared with the intake/queue caller sites
 * (doc 7580-7680).
 *
 * FOLD OWNERSHIP (the module boundary step 1.5 fixed here):
 * intake.ts explicitly disclaims fold ownership (`fold.ts owns the fold
 * (NDR-n); nothing here computes one` — intake.ts doc 34-35), and its
 * append-only ledger is the durable source the fold is computed FROM
 * (NDR-f). This module is the single fold implementor:
 *   - it consumes plain lineage entries (the caller supplies the log —
 *     intake's ledger, S5's appended entries, or a caller's own records);
 *   - its determinism claim is the schema's: single-threaded —
 *     repeatedly folding the SAME log (same entries, same order) in the
 *     same process is bit-identical; cross-process byte-identity is NOT
 *     claimed (the `node` ordering IS the append order).
 *
 * NDR-n (fold.ts#foldLineage):
 *   - TWO edge kinds, both live here: `correctionOf[]` (fan-in allowed —
 *     many-to-one correction is NOT an error) and `supersedes` (single
 *     target, chain successor — fan-in THROWS `LineageInputError`).
 *   - Supersedes ORDER is by POSITION IN THE LOG, not by record-internal
 *     mint times (V35-M3: ULIDs mint out of order under wall-clock
 *     skew).
 *   - `correctionOf` cycles are LEGAL (NDR-n); supersedes cycles are
 *     impossible (single successor per node, log-ordered forward walk).
 *
 * THE TRAP step 3 defuses (fold.ts#backwardOnly): consumers may mutate
 * their entry objects between folds (the input is plain mutable objects;
 * an adversarial caller flips an edge, appends a record, reorders the
 * array). foldLineage copies EVERYTHING into owned structures on entry,
 * and the backward-only test proves no entry mutation changes a fact
 * already returned. A consumer CANNOT retroactively amend a correction —
 * the previous fold's chain/edges are untouched.
 */

import { createHash } from "node:crypto";
import { conditionByCode, registerCondition } from "./records.js";
import type { ConditionRegistryView } from "./records.js";

/**
 * A finalization obligation (NDR-m — schema §14.12.2): the owed item a
 * boundary must answer before it may finalize. `kind` splits the two
 * obligation shapes (drain-progressing work vs a settlement-valued
 * item); `refusal` marks the class-B terminal refusal state. Owned
 * HERE (fold.ts is its consumer home per the mapping): records.ts
 * deliberately exports no such type (the obligation is a fold-level
 * view over records, not a wire kind), so the queue module imports it
 * from fold.
 */
export interface FinalizationObligation {
  /** Machine key (unique per obligation; NDR-q condition code or a
   * drain-queue key). */
  readonly key: string;
  /** "drain" — work that must reach the head of a drain queue;
   * "settlement" — a value the channel closes on. */
  readonly kind: "drain" | "settlement";
  /** Human line (bounded). */
  readonly description: string;
  /** null while live; "permanent" once permanently refused. */
  readonly refusal: "permanent" | null;
  /** Expected settlement digest (canonical hex), settlement kind only. */
  readonly settlementValueDigest?: string | null;
}

/* ────────────────────────────────────────────────────────────────────────
 * Canonical JSON — the fold's digester.
 *
 * NDR-a (records.ts) proves JS `JSON.stringify` is insertion-ordered
 * (the hash trap), and NDR-f's byte-identity claim is a CANONICAL digest:
 * objects serialized with keys in sorted order, arrays keeping their
 * order (array order IS information — the fold's node order is the log
 * order). Non-finite numbers and non-string object keys throw: the fold's
 * digestible values are its own (pure) structures, so a violation here
 * is a bug in THIS module or a corrupted fold, never input drift.
 * ──────────────────────────────────────────────────────────────────────── */

/**
 * Canonical JSON: sorted object keys, arrays in order, JSON core scalars.
 * Bit-identical for deeply-equal values regardless of key insertion order.
 */
export function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new TypeError(`canonicalJson: non-finite number: ${String(value)}`);
    }
    return JSON.stringify(value);
  }
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) {
    // Terra audit C3T-3 (MEDIUM): `map` SKIPS HOLES — a sparse
    // array serialized as `[]`, colliding with the empty array in
    // the digest (intakeLedgerFoldIntact then accepts a fold whose
    // node is MISSING as identical to a genuinely empty fold). The
    // canonicalizer's domain is this module's pure structures, so a
    // hole is corruption, never input: fail CLOSED.
    for (let i = 0; i < value.length; i++) {
      if (!Object.hasOwn(value, i)) {
        throw new TypeError(`canonicalJson: sparse array (missing index ${i})`);
      }
    }
    return `[${value.map((el) => canonicalJson(el)).join(",")}]`;
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    const parts = keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`);
    return `{${parts.join(",")}}`;
  }
  throw new TypeError(`canonicalJson: unsupported value type: ${typeof value}`);
}

/** sha256 over the canonical serialization, lowercase hex. */
export function digestOf(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
}

/**
 * `reproDigest(F)` — THE repro-definition digest of a finding (NDR-u
 * para (3), docs/11 §14.12.4: sha256 over the `tre-canonical-json/1`
 * bytes of the finding's `repro` object). ONE OPERATION, EVERY SITE
 * (v30 fold): every consumer — the disposition-side run-binding check
 * (`disposition.ts`, step 4), the r4 refuted row, and the cure
 * settlement check (`cure.ts`, step 8) — calls THIS function; no
 * consumer re-implements the serialization (a divergent local digest
 * silently accepts runs against the wrong repro definition).
 * The domain is the repro OBJECT alone (not the finding): two
 * findings with identical repro definitions share the digest; a run
 * binds its finding by `findingId` AND this digest (records.ts
 * `ReproRun.reproDigest`).
 */
export function reproDigestOf(
  repro: { kind: string; command: string; preFixObserved: string; postFixExpected: string },
): string {
  return digestOf(repro);
}

/* ────────────────────────────────────────────────────────────────────────
 * Lineage fold (NDR-n)
 * ──────────────────────────────────────────────────────────────────────── */

/**
 * One record of the log as the fold consumes it. Plain and mutable BY
 * DESIGN — the trap is that consumers hold exactly these objects and may
 * mutate them; foldLineage copies everything into owned structures.
 *
 * Only `id` is required; absent edges are absent corrections/replacements.
 */
export interface LineageEntry {
  /** Record identifier — unique in the log (the fold's node key). */
  readonly id: string;
  /** Lineage edge (NDR-n): ids of records this one corrects. Fan-in on a target is allowed. */
  readonly correctionOf?: readonly string[];
  /** Chain successor edge (NDR-n): the record this one replaces. At most one. */
  readonly supersedes?: string | null;
}

/** A fold edge: `from` corrects / replaces `to`. */
export interface LineageEdge {
  readonly from: string;
  readonly to: string;
  readonly kind: "correctionOf" | "supersedes";
}

/** One node of the fold: a record and its classified position. */
export interface FoldNode {
  readonly id: string;
  /** True iff this record is the head of its chain (nothing supersedes it). */
  readonly isHead: boolean;
  /** Terminal classification (NDR-l) — see `terminalKind` in the taxonomy. */
  readonly terminal: TerminalKind;
  /** ids of records that hold a correctionOf edge to this one (input order). */
  readonly correctedBy: readonly string[];
}

/** The complete fold of a log (all chains, all heads, all edges). */
export interface Fold {
  /** All records in LOG order (the input array order — append order). */
  readonly nodes: readonly FoldNode[];
  /** Canonical (lexicographic by from,to,kind) deduplicated edge list. */
  readonly edges: readonly LineageEdge[];
  /** Chain heads (log order). A head is the newest record of its chain. */
  readonly heads: readonly string[];
  /** Records holding at least one correctionOf edge (log order). */
  readonly correctionRoots: readonly string[];
}

export interface FoldOptions {
  /**
   * Expected record count. A ledger read that yields FEWER records than
   * the caller expects (a truncated read) means the fold would be
   * COMPUTED ON A PARTIAL log — a silent fold of lost history. Fold
   * throws instead (the schema's fold-input clause: a caller with an
   * expected count states it).
   */
  readonly expectedNodes?: number;
}

/**
 * Malformed fold input: duplicate ids, unknown edge targets, a
 * supersedes fan-in (two records supersede the same record), self edges,
 * a supersedes cycle, or a truncated ledger read vs `expectedNodes`.
 * A THROW is the only allowed response (schema: a supersedes fan-in
 * "means a producer bug — the fold THROWS (`LineageInputError`)").
 */
export class LineageInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LineageInputError";
  }
}

/**
 * Terminal classification (NDR-l — schema 7362-7390). The COMPLETE
 * taxonomy of a record's end state; the three named kinds are terminal,
 * the open kind is not.
 *
 * Precedence (evaluated in this order — the fold applies it per node):
 *   1. 'superseded' — some record supersedes this one (it was replaced
 *      out of its chain; supersedes wins over corrected because the
 *      chain position is the structural fact).
 *   2. 'corrected' — some record holds a correctionOf edge to this one
 *      (an old record pointed at by a correction; NDR-l).
 *   3. 'open' — the record is a chain head with no incoming correction;
 *      its lifecycle is still open.
 *
 * Every non-terminal record is 'open': "an open record means its
 * lifecycle is still open — there is no fourth state, and there is no
 * record that is both open and terminal."
 */
export const TERMINAL_KINDS = ["superseded", "corrected", "open"] as const;
export type TerminalKind = (typeof TERMINAL_KINDS)[number];

/** True for 'superseded' and 'corrected'; false for 'open'. */
export function isTerminalKind(kind: TerminalKind): boolean {
  return kind === "superseded" || kind === "corrected";
}

function validateEntry(entry: LineageEntry, ids: Set<string>): void {
  if (typeof entry.id !== "string" || entry.id.length === 0) {
    throw new LineageInputError(`fold: entry id must be a non-empty string`);
  }
  if (entry.correctionOf !== undefined) {
    if (!Array.isArray(entry.correctionOf)) {
      throw new LineageInputError(`fold: '${entry.id}' correctionOf must be an array of ids`);
    }
    for (const t of entry.correctionOf) {
      if (typeof t !== "string" || !ids.has(t)) {
        throw new LineageInputError(`fold: '${entry.id}' correctionOf targets unknown record '${String(t)}'`);
      }
      if (t === entry.id) {
        throw new LineageInputError(`fold: '${entry.id}' correctionOf includes itself`);
      }
    }
  }
  if (entry.supersedes !== undefined && entry.supersedes !== null) {
    if (typeof entry.supersedes !== "string" || !ids.has(entry.supersedes)) {
      throw new LineageInputError(`fold: '${entry.id}' supersedes unknown record '${String(entry.supersedes)}'`);
    }
    if (entry.supersedes === entry.id) {
      throw new LineageInputError(`fold: '${entry.id}' supersedes itself`);
    }
  }
}

/**
 * Fold a lineage log (NDR-n — schema 7462-7531).
 *
 * Determinism (the schema's claim, verbatim): single-threaded —
 * repeatedly folding the SAME log (same entries, same ORDER) in the same
 * process is bit-identical (assert it by digesting the result over
 * canonical serialization, `digestOf(fold)`). Cross-process
 * byte-identity is NOT claimed.
 *
 * Backward-only (NDR-n): the fold RETURNS facts; it never writes to the
 * entries, and it copies every consumed field into owned structures, so
 * mutating the entries after the call cannot change a returned fact.
 */
export function foldLineage(entries: readonly LineageEntry[], opts: FoldOptions = {}): Fold {
  /* Copy-on-entry: the fold's private snapshot. An adversarial consumer
   * mutating its own objects mid-flight sees the fold it already got —
   * never a torn read of one. */
  const snapshot: { id: string; correctionOf: string[]; supersedes: string | null }[] = [];
  const ids = new Set<string>();
  // Terra audit C3T-2 (MEDIUM): the contract states "Supersedes
  // ORDER is by POSITION IN THE LOG" — the replacing record must be
  // appended AFTER the record it replaces. v1 validated existence
  // and self-reference only, so `[{older supersedes later}, {later}]`
  // folded cleanly with 'older' as the head "newest" of the chain:
  // a first-appended record terminalized a record appended after
  // it. Position is exactly the array order (the log), so the edge
  // is checked against it.
  const logPos = new Map<string, number>();
  {
    let pos = 0;
    for (const e of entries) {
      if (typeof e.id !== "string" || e.id.length === 0) {
        throw new LineageInputError(`fold: entry id must be a non-empty string`);
      }
      if (ids.has(e.id)) {
        throw new LineageInputError(`fold: duplicate record id '${e.id}'`);
      }
      ids.add(e.id);
      logPos.set(e.id, pos);
      pos++;
    }
  }
  for (const e of entries) {
    if (e.supersedes !== undefined && e.supersedes !== null) {
      const tPos = logPos.get(e.supersedes);
      const sPos = logPos.get(e.id);
      if (tPos !== undefined && sPos !== undefined && tPos > sPos) {
        throw new LineageInputError(
          `fold: '${e.id}' supersedes '${e.supersedes}' which is appended AFTER it (log positions ${sPos} → ${tPos}) — supersedes order is by position in the log`,
        );
      }
    }
    validateEntry(e, ids);
    snapshot.push({
      id: e.id,
      correctionOf: e.correctionOf ? [...e.correctionOf] : [],
      supersedes: e.supersedes ?? null,
    });
  }
  if (opts.expectedNodes !== undefined && snapshot.length !== opts.expectedNodes) {
    throw new LineageInputError(
      `fold: ledger read yielded ${snapshot.length} record(s), expected ${opts.expectedNodes} — refusing to fold a partial log`,
    );
  }

  /* Supersedes: newer → older (the edge as recorded). Build the
   * time-forward map older → newer (`supersededBy`). Fan-in (two
   * records supersede the SAME target) is a producer bug → THROW. */
  const supersededBy = new Map<string, string>(); // older → its replacement
  const supersedesSources = new Set<string>(); // records holding an edge
  for (const e of snapshot) {
    if (e.supersedes !== null) {
      supersedesSources.add(e.id);
      if (supersededBy.has(e.supersedes)) {
        throw new LineageInputError(
          `fold: '${e.supersedes}' is superseded by both '${supersededBy.get(e.supersedes)}' and '${e.id}' — supersedes fan-in is a producer bug`,
        );
      }
      supersededBy.set(e.supersedes, e.id);
    }
  }

  /* Chains: walk each chain OLDEST end (a record superseding NOTHING is
   * the newest, so the oldest end is a record no chain-walk started from:
   * roots = records that hold no supersedes edge are heads; the OLDEST
   * end of a chain is reached by walking time-forward from the record
   * nothing supersedes it — equivalently, walk each unclaimed node
   * forward via `supersededBy`). A walk that revisits a node is a
   * supersedes CYCLE (no head exists for that component); an unclaimed
   * component after all walks is the same — THROW in both cases. */
  const chainsOf = new Map<string, string[]>(); // node id → its chain (oldest→head)
  const visited = new Set<string>();
  for (const e of snapshot) {
    if (supersedesSources.has(e.id)) continue; // holds an edge: not a walk start
    const chain: string[] = [e.id];
    visited.add(e.id);
    let cursor: string | undefined = supersededBy.get(e.id);
    while (cursor !== undefined) {
      if (visited.has(cursor)) {
        throw new LineageInputError(`fold: supersedes cycle at '${cursor}' — no chain head exists`);
      }
      chain.push(cursor);
      visited.add(cursor);
      cursor = supersededBy.get(cursor);
    }
    for (const member of chain) chainsOf.set(member, chain);
  }
  if (visited.size !== snapshot.length) {
    throw new LineageInputError("fold: supersedes edges form a cycle — no chain head exists");
  }

  /* Edges + correctedBy: correctionOf edges fan-in legally; supersedes
   * edges are the chain successors. Edges are canonicalized
   * (deduplicated, lexicographic) so fold equality never depends on
   * input duplicate noise. */
  // Terra audit C2T-2 (MEDIUM): the contract promises dedup, but a
  // Set of OBJECTS keys by IDENTITY — a record declaring the same
  // correction target twice emitted the edge twice, changing both
  // the edge list and the fold digest. Dedup by VALUE.
  const edgeSeen = new Set<string>();
  const edgeList: LineageEdge[] = [];
  for (const e of snapshot.flatMap((rec) => [
    ...rec.correctionOf.map((t): LineageEdge => ({ from: rec.id, to: t, kind: "correctionOf" })),
    ...(rec.supersedes !== null ? [{ from: rec.id, to: rec.supersedes, kind: "supersedes" as const }] : []),
  ])) {
    // Terra-audit C3F2-1 (MEDIUM): the "\0"-separated key COLLIDES
    // for ids that themselves contain U+0000 (legal in JSON
    // strings): ("A","B\0C") and ("A\0B","C") encode identically
    // and one edge silently drops while correctedBy still lists
    // it — a self-contradictory fold. A JSON tuple is injective on
    // the (from,to,kind) triple: no separator is unescaped, so no
    // id content can forge another record's key.
    const key = JSON.stringify([e.from, e.to, e.kind]);
    if (edgeSeen.has(key)) continue;
    edgeSeen.add(key);
    edgeList.push(e);
  }
  const edges: LineageEdge[] = edgeList.sort((a, b) => {
    // C9-F3: the contract says LEXICOGRAPHIC — `localeCompare` is ICU
    // collation, not code-point order. Two defects: (1) default-
    // ignorable characters (U+00AD soft hyphen, U+2060 word joiner)
    // make DISTINCT canonical strings compare EQUAL, leaving the tie
    // to the input's Set-insertion order; (2) collation tables shift
    // across ICU/CLDR versions, so punctuation-bearing ids can REORDER
    // between processes — `intakeLedgerFoldIntact` compares a digest
    // persisted by an older runtime against a recompute in a newer
    // one, and a collation flip is a false ledger-corruption report.
    // Plain UTF-16 code-unit comparison is total, deterministic, and
    // locale-independent.
    const ka = canonicalJson(a);
    const kb = canonicalJson(b);
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
  const correctedBy = new Map<string, string[]>();
  for (const e of snapshot) {
    for (const t of e.correctionOf) {
      let list = correctedBy.get(t);
      if (!list) {
        list = [];
        correctedBy.set(t, list);
      }
      if (!list.includes(e.id)) list.push(e.id);
    }
  }

  /* Nodes: per record, position + terminal classification (NDR-l
   * precedence superseded > corrected > open). */
  const nodes: FoldNode[] = snapshot.map((e) => {
    const isHead = !supersededBy.has(e.id);
    const terminal: TerminalKind = supersededBy.has(e.id)
      ? "superseded"
      : (correctedBy.get(e.id)?.length ?? 0) > 0
        ? "corrected"
        : "open";
    return { id: e.id, isHead, terminal, correctedBy: [...(correctedBy.get(e.id) ?? [])] };
  });

  return {
    nodes,
    edges,
    heads: nodes.filter((n) => n.isHead).map((n) => n.id),
    correctionRoots: snapshot.filter((e) => e.correctionOf.length > 0).map((e) => e.id),
  };
}

/** Fold → canonical digest (lowercase hex sha256). Bit-identical for
 * identical folds; the determinism assertion of `foldLineage`. */
export function foldDigest(fold: Fold): string {
  return digestOf(fold);
}

/* ────────────────────────────────────────────────────────────────────────
 * NDR-n — lineage resolution: live tip, EFFECTIVE live tip, the total
 * no-live-tip branch, and (NDR-b) the chain-member discharge predicate.
 *
 * These consume the fold's STRUCTURE plus the per-record closure facts
 * (the caller supplies the closure view — `rejected-refuted` /
 * `rejected-duplicate` / `superseded` — since the fold itself is
 * lifecycle-agnostic). Semantics, schema §14.10.2 / NDR-n:
 *   - lineage = maximal correctionOf chain;
 *   - LIVE TIP = the unique member NOT closed by `rejected-refuted`;
 *     every member refuted-closed ⇒ the lineage is FULLY REFUTED (no
 *     live member);
 *   - the live tip may itself be terminalized (a `rejected-duplicate`/
 *     `superseded` closure): consumers resolve it FORWARD along that
 *     edge, TRANSITIVELY, VISIT-ONCE — a repeat visit IS the step-4
 *     cycle case ⇒ NO effective tip, the chain evaluates UNCLEAN +
 *     needs-owner naming the lineage (termination is DERIVED from the
 *     visit-once rule, not assumed — R5-C18-4);
 *   - TOTAL no-live-tip branch (v8 R4-C2-4): a duplicate naming member
 *     M resolves through the TIP-MOST member T (chain's last member):
 *     M DISCHARGES only if (i) T's own refutation is VALID and (ii)
 *     M's link is machine-checked against T's repro digest — an
 *     earlier member's digest NEVER machine-checks against T;
 *     owner-authorized link ⇒ UNCLEAN; fail-closed default.
 * ──────────────────────────────────────────────────────────────────────── */

/** How a lineage member's record closed (closure view over updates —
 * the resolution layer consumes exactly this). */
export type MemberClosure =
  | "open"
  | "rejected-refuted"
  | "rejected-duplicate"
  | "superseded"
  | "accepted-fix"
  | "closed-residual";

/** One lineage member as the resolution layer consumes it. */
export interface TipMember {
  readonly id: string;
  readonly closure: MemberClosure;
  /** For a `rejected-duplicate`/`superseded` closure: the record the
   * member names as its survivor (the forward edge). Required non-null
   * for those closures, ignored otherwise. */
  readonly survivor?: string | null;
  /** The member's repro digest (canonical), null for a
   * non-falsifiable (`kind:"none"`) repro — a null digest can NEVER
   * machine-check (equal hashes of kind:"none" equate nothing). */
  readonly reproDigest?: string | null;
  /** True iff the refutation (`rejected-refuted` closure) is VALID
   * under the r4 refuted row (conforming not-reproduced run, NDR-s). */
  readonly refutationValid?: boolean;
  /** Cycle-3 QF audit (F1): the REVERSE correction edge — this
   * member CORRECTS that id (the record's `correctionOf` carries
   * it; the fold view supplies it here). Lets a refuted member's
   * IN-LINEAGE corrector resolve without the external resolver:
   * the walk scans `members` for `corrects === refutedId` before
   * consulting `resolveCorrection`. Absent on members that correct
   * nothing. */
  readonly corrects?: string;
}

export interface TipResolution {
  /** The EFFECTIVE live tip id, null when none exists (fully refuted
   * with no tip-branch applicable, the cycle case, or a DANGLING
   * survivor edge). */
  readonly effectiveTip: string | null;
  /** C8-F1 (fold audit cycle 6): TRUE when the supplied members hold
   * MORE THAN ONE live-closure member (open / accepted-fix /
   * closed-residual). NDR-n defines THE live tip as UNIQUE; with two
   * live members no member's row is authoritative — the v1
   * `find(first non-refuted)` silently blessed the FIRST one and
   * ignored every other live member (arbitrary-pick, same class as
   * C6-F3). Fail CLOSED: NO effective tip, needs-owner naming the
   * lineage. This flag bars EVERY discharge branch — it is an
   * entry-level check (before any walk), so it reports the root
   * cause even when the same shape also trips the in-walk
   * corrector-ambiguity check. */
  readonly ambiguousLiveTip: boolean;
  /** True iff the walk hit the step-4 cycle case (repeat visit) —
   * needs-owner naming the lineage, NO row applied. */
  readonly cycleNeedsOwner: boolean;
  /** Audit fix (this cycle, F3-dangling-survivor): true when the
   * walk's survivor edge is DANGLING — a `rejected-duplicate`/
   * `superseded` closure whose `survivor` is null/absent (the field
   * is REQUIRED non-null for those closures) or names an id NOT
   * present in the supplied set. NDR-n: "a member terminalized by
   * duplicate/superseded is NEVER itself an effective tip and ALWAYS
   * delegates its row outcome" — so when the delegation target
   * cannot be resolved, the walk may NOT fall back to the
   * terminalized member (the v1 `break` did exactly that, blessing
   * a member NDR-n forbids as the effective tip). Fail CLOSED: NO
   * effective tip, consumer takes the needs-owner path. */
  readonly danglingSurvivor: boolean;
  /** Raw live tip (pre-effectivization), null when fully refuted. */
  readonly liveTip: string | null;
  /** True iff the lineage is fully refuted (no live member). */
  readonly fullyRefuted: boolean;
  /** Terra C2 cycle C4-F1: the walk LANDED on a `rejected-refuted`
   * survivor (a duplicate/superseded edge naming a refuted record —
   * schema-legal) and could NOT continue through that refuted
   * member's correction lineage: the resolver supplied only a bare
   * refuted ROW (no lineage) or the supplied external lineage itself
   * came fully refuted. NDR-n: a refuted member holds NO row outcome
   * — the walk may NOT stop on it (the v2 stop-on-refuted returned
   * the refuted row as the effective tip). Fail CLOSED: NO effective
   * tip; the consumer applies the TOTAL no-live-tip branch against
   * that refuted member (resolveNoLiveTip — admissible ONLY when
   * BOTH `correctionViewMissing` AND `ambiguousCorrector` are false,
   * see below; Terra C5 cycle C7-F2: ambiguity independently bars
   * the branch — one arbitrarily-selected refuted row of an
   * ambiguous pair must never discharge) or takes
   * needs-owner. */
  readonly refutedSurvivor: boolean;
  /** The id of the refuted survivor the walk landed on (null unless
   * `refutedSurvivor` — the consumer applies resolveNoLiveTip with
   * this member against the duplicate's link). */
  readonly refutedSurvivorId: string | null;
  /** Terra C3 cycle C5-F2: true WITH `refutedSurvivor` when the
   * correction lineage could NOT be PROBED — no `resolveCorrection`
   * resolver was supplied. It is then NOT established that the
   * landed member is tip-most: a wider log may hold its corrector
   * (the repro: B dup→C, C refuted, D correcting C open — with no
   * resolver the walk reports C, and applying resolveNoLiveTip
   * against C can discharge on STALE evidence). The consumer MUST
   * NOT apply the resolveNoLiveTip branch here — needs-owner only.
   * False when a resolver WAS supplied and proved no corrector
   * exists (then the landed member IS tip-most and the
   * resolveNoLiveTip branch is admissible). */
  readonly correctionViewMissing: boolean;
  /** Terra C4 cycle C6-F3: true when the walk landed on a refuted
   * member having MULTIPLE in-lineage correctors — NDR-n allows at
   * most one live correction per target, so which corrector is
   * authoritative is UNDECIDABLE. The v-silently-first-wins pick
   * made an arbitrary row the effective tip; fail CLOSED instead:
   * NO effective tip, needs-owner naming the refuted member
   * (`refutedSurvivorId`). Terra C5 cycle C7-F2: with this flag
   * TRUE the resolveNoLiveTip branch is INADMISSIBLE even though
   * `correctionViewMissing` is false — do not discharge against one
   * arbitrarily-selected refuted row of the ambiguous pair. */
  readonly ambiguousCorrector: boolean;
  /** C8-F5: TRUE when a supplied member's `closure` is NOT one of the
   * six MemberClosure labels (a producer bug or a future label the
   * resolver predates). MemberClosure is a COMPILE-TIME union over
   * plain mutable objects — at runtime any string arrives, and the v1
   * `find(closure !== "rejected-refuted")` blessed ANY unrecognized
   * label as the live tip, then its else-branch returned it as the
   * EFFECTIVE tip (fail-open on an unknown terminal state — the
   * module's own TRAP: inputs are consumer-mutable plain objects).
   * Fail CLOSED: NO effective tip; needs-owner naming the member
   * (`unknownClosureId`). No branch is admissible under this flag. */
  readonly unknownClosure: boolean;
  /** The first member with an unrecognized closure (null unless
   * `unknownClosure`). */
  readonly unknownClosureId: string | null;
  /** C9-F1 (fold audit cycle 7): TRUE when the walk TERMINATED IN
   * SUCCESS (an effective tip) while some OTHER non-refuted member
   * of the set was never VISITED — e.g. the set holds both a
   * delegating row (rejected-duplicate onto an external open
   * survivor) and a distinct live-closure member: the v-walk started
   * at whichever `find(first non-refuted)` returned and blessed its
   * landing, silently ignoring the rest (arbitrary pick — same
   * family as C8-F1; the entry check only sees LIVE closures, so a
   * second delegating row or an external landing that bypasses a
   * live row passed it). NDR-n: a lineage has ONE live tip and the
   * walk covers its chain — a non-refuted member outside the walk
   * means the extraction holds a second chain nobody resolved.
   * Fail CLOSED: NO effective tip, needs-owner naming the member
   * (`bypassedMemberId`). */
  readonly bypassedMember: boolean;
  /** The first non-refuted member the successful walk never visited
   * (null unless `bypassedMember`). */
  readonly bypassedMemberId: string | null;
}

/**
 * Resolve the EFFECTIVE live tip of one lineage (NDR-n).
 * `members` is the lineage in CHAIN ORDER (oldest → last); the
 * correction structure is the caller's responsibility (the lineage is
 * already extracted — this resolves the tip per NDR-n).
 *
 * Terra C1 cycle C3-F5: the live tip may legitimately delegate to a
 * survivor OUTSIDE the extracted lineage (NDR-n's own example: A
 * refuted, B = correctionOf:A closed `rejected-duplicate` onto C —
 * C is NOT a member of that correction lineage). `resolveExternal`
 * is the caller's fold view over the WIDER record set: a survivor id
 * missing from `members` is looked up there, and the walk continues
 * with the returned row (visit-once keeps it terminating). NO
 * external resolver (or one returning null/undefined) keeps the
 * F3 fail-closed route: a delegation target that cannot be resolved
 * at all yields NO effective tip — never the terminalized member.
 *
 * Terra C2 cycle C4-F1: the walk may LAND on a `rejected-refuted`
 * member (an external duplicate/superseded edge naming a refuted
 * row — schema-legal, e.g. A refuted, B dup→C where C is itself
 * refuted with correction child D open). NDR-n: a refuted member
 * holds NO row outcome — the v2 stop-on-refuted returned the
 * refuted row as the effective tip. The walk CONTINUES through the
 * refuted member's own correction lineage: `resolveCorrection`
 * (caller's wider fold view) maps a refuted id to the record that
 * CORRECTS it (correctionOf: that id), and the walk proceeds there
 * visit-once. NO resolver (or one returning null/undefined) fails
 * CLOSED: `refutedSurvivor: true`, NO effective tip.
 */
export function effectiveLiveTip(
  members: readonly TipMember[],
  resolveExternal?: (survivorId: string) => TipMember | null | undefined,
  resolveCorrection?: (refutedId: string) => TipMember | null | undefined,
): TipResolution {
  const byId = new Map(members.map((m) => [m.id, m]));
  // C8-F5: MemberClosure is a compile-time union over PLAIN mutable
  // objects — at runtime any string may arrive (producer bug or a
  // future label). The v1 `find(closure !== "rejected-refuted")`
  // blessed ANY unrecognized label as the live tip and its
  // else-branch returned it as the effective tip (fail-open). Fail
  // CLOSED: an unrecognized closure yields NO effective tip.
  const KNOWN_CLOSURES: readonly string[] = [
    "open", "rejected-refuted", "rejected-duplicate", "superseded", "accepted-fix", "closed-residual",
  ];
  const badClosure = members.find((m) => !KNOWN_CLOSURES.includes(m.closure)) ?? null;
  if (badClosure !== null) {
    return {
      effectiveTip: null, cycleNeedsOwner: false, danglingSurvivor: false,
      liveTip: null, fullyRefuted: false,
      refutedSurvivor: false, refutedSurvivorId: null, correctionViewMissing: false,
      ambiguousCorrector: false, ambiguousLiveTip: false,
      unknownClosure: true, unknownClosureId: badClosure.id,
      bypassedMember: false, bypassedMemberId: null,
    };
  }
  // Flash re-audit finding (cycle 1, HIGH #4): DUPLICATE member ids
  // collapse the `byId` map LAST-WRITE-WINS, and BOTH duplicate-row
  // defenses read only one copy: the C8-F1 entry check counts live
  // closures over the array (two rows, one live label), and the
  // C9-F1 sweep marks ids visited and ends chains on `d.id ===
  // cursor.id` — a duplicate row sharing the walked id passes both
  // trivially. `[X open, X dup→Y]` with Y externally open returned a
  // CLEAN tip `X` while the extraction still held the unresolved
  // chain X→Y; the reversed order returns `Y` — the verdict was
  // decided by which copy won the map. `foldLineage` THROWS on
  // duplicate ids (line 266); this entry point fails CLOSED the same
  // way: a duplicated id has no authoritative row, `ambiguousLiveTip`
  // (the flag that bars every discharge branch).
  const memberIds = new Set<string>();
  for (const m of members) {
    if (memberIds.has(m.id)) {
      const noLive = members.find((x) => x.closure !== "rejected-refuted") ?? null;
      return {
        effectiveTip: null, cycleNeedsOwner: false, danglingSurvivor: false,
        liveTip: noLive?.id ?? null, fullyRefuted: false,
        refutedSurvivor: false, refutedSurvivorId: null, correctionViewMissing: false,
        ambiguousCorrector: false, ambiguousLiveTip: true, unknownClosure: false, unknownClosureId: null,
        bypassedMember: false, bypassedMemberId: null,
      };
    }
    memberIds.add(m.id);
  }
  const liveMembers = members.filter(
    (m) => m.closure === "open" || m.closure === "accepted-fix" || m.closure === "closed-residual",
  );
  // C8-F1: THE live tip is UNIQUE by NDR-n. More than one live-closure
  // member = no authoritative row at all; fail CLOSED at the ENTRY
  // (before any walk) instead of blessing the first (the v1
  // `find(first non-refuted)` arbitrariness).
  if (liveMembers.length > 1) {
    const noLive = members.find((m) => m.closure !== "rejected-refuted") ?? null;
    return {
      effectiveTip: null, cycleNeedsOwner: false, danglingSurvivor: false,
      liveTip: noLive?.id ?? null, fullyRefuted: false,
      refutedSurvivor: false, refutedSurvivorId: null, correctionViewMissing: false,
      ambiguousCorrector: false, ambiguousLiveTip: true, unknownClosure: false, unknownClosureId: null,
      bypassedMember: false, bypassedMemberId: null,
    };
  }
  const live = members.find((m) => m.closure !== "rejected-refuted") ?? null;
  const fullyRefuted = live === null;
  const noTip = (cycle: boolean, dangling: boolean, refuted: boolean, refutedId: string | null, corrViewMissing = false, ambiguous = false): TipResolution => ({
    effectiveTip: null, cycleNeedsOwner: cycle, danglingSurvivor: dangling, liveTip: live?.id ?? null, fullyRefuted,
    refutedSurvivor: refuted, refutedSurvivorId: refutedId, correctionViewMissing: corrViewMissing, ambiguousCorrector: ambiguous, ambiguousLiveTip: false, unknownClosure: false, unknownClosureId: null, bypassedMember: false, bypassedMemberId: null,
  });
  if (live === null) return noTip(false, false, false, null);
  // C9-F2: the C8-F5 known-closure gate covered only the SUPPLIED
  // members; rows acquired from resolveExternal/resolveCorrection
  // entered the walk ungated. An external row with an unrecognized
  // runtime closure label matched none of the walk's branches and
  // fell into the success else-branch — blessed as the effective
  // tip (the same fail-open C8-F5 closed for the entry set). The
  // gate now covers EVERY cursor the walk lands on.
  const badExternal = (m: TipMember): TipResolution => ({
    effectiveTip: null, cycleNeedsOwner: false, danglingSurvivor: false,
    liveTip: live?.id ?? null, fullyRefuted,
    refutedSurvivor: false, refutedSurvivorId: null, correctionViewMissing: false,
    ambiguousCorrector: false, ambiguousLiveTip: false,
    unknownClosure: true, unknownClosureId: m.id,
    bypassedMember: false, bypassedMemberId: null,
  });
  // Effectivization: walk FORWARD along duplicate/superseded edges,
  // visit-once. A repeat visit is the step-4 cycle case.
  // Terra C1 audit findings 1 & 2: the ONE agreement predicate the
  // sweeps use — an external row claiming the TIP's id proves
  // arrival only if it agrees with the tip row on every fact the
  // sweeps consume: same closure, same survivor, and (C1T-2) the
  // same `corrects` EDGE WHEN THE TIP ROW DECLARES ONE — a tip row
  // carrying `corrects:"Y"` is a fact that an arrival claiming
  // `corrects:"X"` contradicts. Additivity applies only when the
  // tip row carries NO edge AND the row arrived through the
  // corrector door (a corrector row legitimately ADDS its own edge;
  // any other door never manufactures one).
  const factAgrees = (row: TipMember, tip: TipMember, arrivedViaCorrectorDoor = false): boolean =>
    row === tip ||
    (row.id === tip.id &&
      row.closure === tip.closure &&
      (row.survivor ?? null) === (tip.survivor ?? null) &&
      // Terra audit C2T-1 (HIGH): the discharge consumes the
      // refutation EVIDENCE (resolveNoLiveTip reads refutationValid
      // + reproDigest of the row its caller hands it, and
      // refutedSurvivorId resolves through the in-set map). Two
      // same-id rows disagreeing on that evidence must never be
      // treated as one — the alias guard would bless
      // `{refutationValid:false}` wearing a `refutationValid:true`
      // member's id and the caller would discharge off the
      // IN-SET row's stronger facts.
      (row.refutationValid ?? null) === (tip.refutationValid ?? null) &&
      (row.reproDigest ?? null) === (tip.reproDigest ?? null) &&
      (tip.corrects === undefined
        ? arrivedViaCorrectorDoor || row.corrects === undefined
        : row.corrects === tip.corrects));
  const visited = new Set<string>([live.id]);
  let cursor: TipMember = live;
  // Terra C1 audit finding 1 (HIGH): the bypass sweep ran ONLY in the
  // successful-tip branch. On the refuted-survivor return (the ONLY
  // admissible discharge gate), OTHER members' delegations were never
  // examined: `[B dup→C, G superseded→Z]` with C externally refuted
  // (valid) and no corrector returned admissible refuted-survivor
  // flags while G→Z was unresolved — the caller then discharged via
  // resolveNoLiveTip over a lineage the extraction proved incomplete.
  // The sweep factored out; the refuted return runs it against the
  // landed refuted row (a member may never delegate to the cursor —
  // the walk would have visited it), so any unproven member blocks
  // the admissibility via bypassedMember.
  const sweepUnproven = (tip: TipMember, seen: Set<string>): string | null => {
    for (const m of members) {
      if (m.closure === "rejected-refuted" || seen.has(m.id)) continue;
      let d: TipMember | null = m;
      const dVisited = new Set<string>();
      let chainUnresolved = false;
      // Terra C1T-2: was the LAST row acquired through the corrector
      // door? Only such a row may ADD a `corrects` edge the tip row
      // does not carry; every other door reports rows by requested
      // identity and must match the tip's declared edge exactly.
      let viaCorr = false;
      while (d !== null && !factAgrees(d, tip, viaCorr)) {
        if (dVisited.has(d.id)) { chainUnresolved = true; break; } // internal cycle — inconclusive
        dVisited.add(d.id);
        if (d.closure === "rejected-refuted") {
          // C7-F1: the SAME C4-F1 rule the main walk applies — a
          // refuted row carries NO row outcome, so the chain
          // continues through its correction lineage (in-set
          // corrector first, then the caller's resolver; more than
          // one corrector is undecidable → inconclusive).
          const cur: TipMember = d;
          const corr = members.filter((x) => x.corrects === cur.id);
          if (corr.length > 1) { chainUnresolved = true; break; } // ambiguous — inconclusive
          let nx: TipMember | null = corr[0] ?? null;
          viaCorr = nx === null;
          if (nx === null) nx = resolveCorrection ? resolveCorrection(cur.id) ?? null : null;
          if (nx === null) { chainUnresolved = true; break; } // refuted chain unresolved — inconclusive
          // Flash c1 round-3 F2: mirror the main walk's corrector
          // identity gate — a resolver row declaring a `corrects`
          // edge to a DIFFERENT record is a mis-wired contract.
          // Terra C1 cycle F1b: the gate read `corr[0] === null`
          // to mean "the row came from the resolver" — but on an
          // EMPTY corr array `corr[0]` is `undefined`, never
          // `null`, so the gate NEVER fired for exactly the
          // resolver-sourced rows it guards. `corr.length === 0`
          // is the actual provenance test.
          if (corr.length === 0 && nx.corrects !== undefined && nx.corrects !== cur.id) { chainUnresolved = true; break; }
          // Terra C2 audit finding 1 (HIGH), mirrored in the sweep: a
          // resolver-sourced corrector wearing an in-set member's id
          // with contradictory facts is a contract violation — the
          // chain's fate is unknown, never let the alias stand.
          if (corr.length === 0) {
            const clashS: TipMember | undefined = byId.get(nx.id);
            if (clashS !== undefined && !factAgrees(nx, clashS, true)) { chainUnresolved = true; break; }
          }
          d = nx;
          continue;
        }
        if (d.closure !== "rejected-duplicate" && d.closure !== "superseded") { chainUnresolved = true; break; } // live row, not the tip
        viaCorr = false; // Terra C1T-2: the corrector-door privilege lasts ONE step — a row from the survivor door never adds edges.
        const surv: string | null = d.survivor ?? null;
        if (surv === null) { chainUnresolved = true; break; } // dangling — inconclusive
        if (surv === tip.id) { d = tip; continue; } // chain ends AT the tip
        const inSet: TipMember | undefined = byId.get(surv);
        d = inSet !== undefined ? inSet : resolveExternal ? resolveExternal(surv) ?? null : null;
        // Flash c1 round-3 F2 (LOW): same identity gate as the
        // main walk's survivor door — a resolver row whose id does
        // not name the requested survivor is a contract violation
        // (inconclusive: the chain's fate is unknown, fail CLOSED
        // as bypassed), never a detour ending at an unrelated row.
        if (d !== null && inSet === undefined && d.id !== surv) { chainUnresolved = true; break; }
      }
      // Terra audit C1r2 finding 2 (HIGH): arrival must be proven
      // by FACTS, not by an id — `factAgrees` (shared with the
      // refuted-return sweep, Terra C1 finding 1), with the
      // corrector-door flag from the last acquisition step.
      if (!chainUnresolved && d !== null && factAgrees(d, tip, viaCorr)) continue;
      return m.id;
    }
    return null;
  };
  for (;;) {
    if (!KNOWN_CLOSURES.includes(cursor.closure)) return badExternal(cursor);
    let next: TipMember | null = null;
    if (cursor.closure === "rejected-duplicate" || cursor.closure === "superseded") {
      if (cursor.survivor == null) {
        // Audit fix F3: survivor REQUIRED non-null on these closures —
        // a null survivor is a dangling delegation target. Fail closed.
        return noTip(false, true, false, null);
      }
      next = byId.get(cursor.survivor) ?? null;
      if (next === null) {
        // C3-F5: the edge may name a record OUTSIDE the extracted
        // lineage — the caller's wider fold view resolves it when
        // supplied (the walk then continues on that row).
        next = resolveExternal ? resolveExternal(cursor.survivor) ?? null : null;
        if (next === null) {
          // F3 fail-closed: unresolvable target — NDR-n says a
          // terminalized member is NEVER itself an effective tip;
          // the v1 `break` fell back to it. No tip; needs-owner.
          return noTip(false, true, false, null);
        }
        // Flash c1 round-3 F2 (LOW): resolver IDENTITY gate. C9-F2
        // gates the closure LABEL of every external row; this gates
        // its identity. The walk keys the next cursor by the
        // caller's ARGUMENT (the survivor id), so a resolver
        // returning a row for a DIFFERENT id (a producer bug) steers
        // the walk and that row's closure becomes the effective tip
        // (`() => ({id:"WRONG", closure:"open"})` used to yield
        // effectiveTip "WRONG"). A mismatched id is a resolver
        // contract violation — treated as dangling, fail CLOSED.
        if (next.id !== cursor.survivor) return noTip(false, true, false, null);
      }
    } else if (cursor.closure === "rejected-refuted") {
      // C4-F1: a refuted member carries NO row outcome of its own —
      // continue through its own correction lineage instead of
      // stopping (the v2 landed on the refuted external row).
      // Cycle-3 QF F1: a corrector WITHIN the supplied set resolves
      // FIRST (the reverse `corrects` edge — the chain-order
      // extraction can legitimately hold [B dup→C, C refuted, D
      // correcting C]); only then the caller's wider fold view.
      // Terra C4 cycle C6-F3: NDR-n allows AT MOST ONE live
      // correction per target — multiple in-lineage correctors make
      // the authoritative row UNDECIDABLE, so fail CLOSED (needs-
      // owner naming the refuted member) instead of silently
      // picking the first.
      const correctors = members.filter((m) => m.corrects === cursor.id);
      if (correctors.length > 1) {
        return noTip(false, false, true, cursor.id, false, true);
      }
      const inLin = correctors[0] ?? null;
      next = inLin ?? (resolveCorrection ? resolveCorrection(cursor.id) ?? null : null);
      if (next === null) {
        // Fail CLOSED: the refuted survivor's correction lineage is
        // unresolvable — NO effective tip, never the refuted row.
        // C5-F2: resolver ABSENT ≠ resolver proved "no corrector":
        // without a probe the landed member is NOT established
        // tip-most, and the resolveNoLiveTip branch is inadmissible.
        // Terra C1 audit finding 1 (HIGH): this return is the ONLY
        // gate-admissible discharge path, so it must carry the SAME
        // sweep the success branch runs — every other non-refuted
        // member's delegation must be proven consistent with the
        // landed refuted row, or the admissible flags would let the
        // caller discharge (resolveNoLiveTip) over an extraction with
        // an unproven member (`[B dup→C, G superseded→Z]`, C refuted
        // + uncorrected, Z unresolved → v1 admitted the discharge
        // while G's fate was unknown).
        const unref = sweepUnproven(cursor, visited);
        if (unref !== null) {
          const r = noTip(false, false, true, cursor.id, resolveCorrection === undefined);
          return { ...r, bypassedMember: true, bypassedMemberId: unref };
        }
        return noTip(false, false, true, cursor.id, resolveCorrection === undefined);
      }
      // Flash c1 round-3 F2 (LOW): identity gate on the correction
      // door. Unlike the survivor door (where the row's id IS the
      // requested id), a corrector legitimately carries a DIFFERENT
      // id — but if the returned row DECLARES a `corrects` edge it
      // must name THIS refuted member. A row claiming to correct a
      // third record is a mis-wired resolver (contract violation):
      // fail CLOSED like an unresolvable lineage, never bless it.
      // Terra C1 cycle F2: the mismatch ALSO marks the correction
      // view UNPROVEN (`corrViewMissing: true`). Returning false
      // here left the refutedSurvivor discharge gate
      // (`refutedSurvivor && !correctionViewMissing &&
      // !ambiguousCorrector`) ADMISSIBLE for resolveNoLiveTip: a
      // mis-wired resolver row let the machine-checked discharge
      // proceed although nothing proved the refuted member has no
      // corrector — the exact C7-F2 defect re-opened through the
      // identity door. A contract violation proves LESS than an
      // unprobed call, so it gets the STRICTER flagging.
      if (next.corrects !== undefined && next.corrects !== cursor.id) {
        return noTip(false, false, true, cursor.id, true);
      }
      // Terra C2 audit finding 1 (HIGH): the survivor door refuses a
      // resolver row whose id ≠ the requested survivor; the corrector
      // door legitimately accepts a different id — but when the row
      // WEARS the id of an in-set member it must agree with that
      // member's facts. An aliasing resolver row `{id:"B", open}` for
      // an in-set `{id:"B", superseded→W}` was walked AS the cursor,
      // `visited.add` marked B proven, and the sweep skipped it — the
      // alias itself became effectiveTip "B" while W's fate was never
      // established (refutedSurvivor/flags stayed clean). Identity
      // clash with contradictory in-set facts is a contract
      // violation: fail CLOSED as correction-view-missing.
      if (inLin === null) {
        const clash: TipMember | undefined = byId.get(next.id);
        if (clash !== undefined && !factAgrees(next, clash, true)) {
          return noTip(false, false, true, cursor.id, true);
        }
      }
    } else {
      // open / accepted-fix / closed-residual: the effective tip.
      // C9-F1: a SUCCESSFUL walk must carry the row outcome of EVERY
      // non-refuted member. A member the walk never visited either
      // (i) is a live-closure row itself (a second chain with its
      // own authoritative row — `find(first non-refuted)` blessed
      // the other one) or (ii) delegates somewhere the walk did not
      // confirm. Either way the extraction holds more than the walk
      // resolved: fail CLOSED, needs-owner. Consistent delegates
      // (an in-set/external chain ending exactly at this tip) pass.
      // Terra C1 audit finding 1: the sweep is now the SHARED
      // `sweepUnproven` (also run on the refuted-survivor return);
      // the success branch calls it against the walked tip.
      const unprovenId = sweepUnproven(cursor, visited);
      if (unprovenId !== null) {
        const r = noTip(false, false, false, null);
        return { ...r, bypassedMember: true, bypassedMemberId: unprovenId };
      }
      return { effectiveTip: cursor.id, cycleNeedsOwner: false, danglingSurvivor: false, liveTip: live.id, fullyRefuted: false, refutedSurvivor: false, refutedSurvivorId: null, correctionViewMissing: false, ambiguousCorrector: false, ambiguousLiveTip: false, unknownClosure: false, unknownClosureId: null, bypassedMember: false, bypassedMemberId: null };
    }
    if (visited.has(next.id)) {
      return noTip(true, false, false, null);
    }
    visited.add(next.id);
    cursor = next;
  }
}

/** Input to the TOTAL no-live-tip branch (fully-refuted lineage): a
 * duplicate `dupe` naming a member of the lineage. */
export interface NoLiveTipInput {
  /** The duplicate's own link-side repro digest (null ⇒ its link is
   * NOT machine-checked — owner-authorized at best). */
  readonly dupeReproDigest: string | null;
  /** True iff the duplicate's link is machine-checkable in kind
   * (falsifiable repro on both sides); the digest equality below is
   * only consulted when this is true. */
  readonly machineChecked: boolean;
}

export type NoLiveTipOutcome =
  /** (i) T's refutation valid AND (ii) digest equality against T. */
  | "discharged"
  /** Link not machine-checked (owner-authorized): UNCLEAN, needs its
   * own disposition (vector (d)). */
  | "unclean-owner-link"
  /** T's refutation invalid/absent: fails closed INDEPENDENTLY of
   * link authority — (i) is never excused by (ii). */
  | "unclean-invalid-tip"
  /** Machine-checked link, digest equal to an EARLIER member only:
   * never machine-checks against T's corrected repro ⇒ UNCLEAN. */
  | "unclean-stale-digest";

/**
 * The total no-live-tip resolution through the TIP-MOST member T
 * (NDR-n; schema vectors (a)–(d)). `lineage` is chain order; T = the
 * chain's LAST member.
 *
 * Terra C4 cycle C6-F2 / Terra C5 cycle C7-F1 — PRECONDITIONS
 * ENFORCED, fail-closed: this branch is admissible ONLY for a
 * lineage PROVEN FULLY refuted — per NDR-n EVERY member must be
 * closed by `rejected-refuted` and T itself a valid refutation. A
 * `rejected-duplicate`/`superseded` member is NOT compatible with
 * the branch: NDR-n says such a member is never itself an effective
 * tip and ALWAYS delegates its row outcome to its survivor, so a
 * lineage holding one has a delegation the no-live-tip branch cannot
 * answer — refuse (a duplicate must never discharge through the
 * refuted member's digest: the WRONG branch). A live member
 * (open / accepted-fix / closed-residual) is a live tip refusing
 * discharge, likewise `unclean-invalid-tip`. Callers reach here ONLY
 * from an `effectiveLiveTip` result with
 * `refutedSurvivor && !correctionViewMissing && !ambiguousCorrector`
 * (a resolver PROVED no corrector exists and the correction was
 * unambiguous — C7-F2: ambiguity independently bars this branch,
 * since discharging against ONE arbitrarily-selected refuted row of
 * an ambiguous pair is exactly the stale-evidence defect); an
 * UNPROBED lineage (`correctionViewMissing: true`) is needs-owner,
 * never this call.
 *
 * G1 step-4 cycle-1 (folding raw finding F3): this is the fold site
 * where a duplicate's discharge rides a REFUTED survivor's evidence.
 * The NDR-s no-cross-lineage clause lives in
 * `disposition.ts#refutedEvidenceDischargeOk` and its third operand
 * (`duplicateOfCorrectedClaim`) is FALSE-BY-PROOF at this gate: a
 * lineage with a live corrector never arrives here (the walk
 * continues to the corrector, `refutedSurvivor: false`), and an
 * admissible arrival means the resolver PROVED no corrector exists.
 * Wiring the predicate here would consume a constant, so no wire
 * fields are invented; the structural contract is pinned by test
 * `C1-F11` (test/findings-disposition.test.ts). A consumer that
 * observes the correction view OUTSIDE this gate — and discharges a
 * duplicate of a corrected claim on refuted-run evidence — MUST
 * consult `refutedEvidenceDischargeOk` (register text: docs/11
 * NDR-s).
 */
export function resolveNoLiveTip(lineage: readonly TipMember[], dupe: NoLiveTipInput): NoLiveTipOutcome {
  const T = lineage[lineage.length - 1];
  if (T === undefined) throw new LineageInputError("no-live-tip branch: empty lineage");
  // Terra C1 cycle F5 (MEDIUM): this entry point consumes a RAW
  // lineage array — bypassing effectiveLiveTip's duplicate-id guard
  // entirely. Two rows with the same id carry CONTRADICTORY facts
  // (e.g. distinct reproDigests); selecting "the last one" as the
  // tip-most T is last-write-wins — an arbitrary pick off duplicated
  // facts (the foldLineage duplicate-id THROW is the sibling
  // policy). Same input class, same refusal: throw.
  const seenIds = new Set<string>();
  for (const m of lineage) {
    if (seenIds.has(m.id)) {
      throw new LineageInputError(`no-live-tip branch: duplicate member id '${m.id}' — contradictory rows, refusing to pick`);
    }
    seenIds.add(m.id);
  }
  // C7-F1: "no live tip" means EVERY member is closed by
  // rejected-refuted — live closures refuse (C6-F2) AND
  // duplicate/superseded closures carry an UNANSWERED delegation
  // that makes the branch inapplicable.
  for (const m of lineage) {
    if (m.closure !== "rejected-refuted") {
      return "unclean-invalid-tip";
    }
  }
  if (T.closure !== "rejected-refuted" || T.refutationValid !== true) {
    return "unclean-invalid-tip";
  }
  if (!dupe.machineChecked || dupe.dupeReproDigest === null) return "unclean-owner-link";
  if (T.reproDigest != null && dupe.dupeReproDigest === T.reproDigest) return "discharged";
  return "unclean-stale-digest";
}

/* ────────────────────────────────────────────────────────────────────────
 * NDR-b — CHAIN-MEMBER DISCHARGE predicate (canonical home
 * `fold.ts#chainMemberDischarge`, mapping row b).
 *
 * An exception-closed `accepted-fix` (the minor owner exception — a
 * null-run accepted-fix closed under the owner reason) discharges a
 * chain member ONLY where BOTH operands hold:
 *   1. the MEMBER is minor, AND
 *   2. the member's OWN EFFECTIVE LINK (per NDR-n step 2 —
 *      effectivization already applied by the caller) is
 *      machine-checked: falsifiable repro on both sides AND
 *      `reproDigest` equality against the survivor's repro.
 * Otherwise UNCLEAN, needing its own disposition; an already-closed
 * member is cured ONLY via NDR-p edge (1), forward-only. A non-minor
 * member NEVER discharges via the exception. A non-null run reference
 * is still validated green regardless of owner reason — the exception
 * excuses the ABSENCE of a run, never a bad one (R5-C5-6).
 * ──────────────────────────────────────────────────────────────────────── */

export interface DischargeInput {
  /** True iff an exception-closed accepted-fix backs the survivor
   * (the minor owner exception). A VALID-repro-run accepted-fix
   * discharges EVERY member (that row lives above this predicate —
   * the caller routes it, not this function). */
  readonly exceptionClosed: boolean;
  /** The member's severity ("minor" | "major" | "blocker"). */
  readonly memberSeverity: string;
  /** The member's OWN EFFECTIVE link machine-checks in kind (both
   * repros falsifiable). */
  readonly effectiveLinkMachineChecked: boolean;
  /** reproDigest(member) === reproDigest(effective survivor). */
  readonly digestsEqual: boolean;
  /** True iff the member is ALREADY CLOSED (a run cannot reach it —
   * even where the predicate would pass, discharge needs the NDR-p
   * edge (1) cure to have landed; until then UNCLEAN + needs-owner
   * naming it). */
  readonly memberAlreadyClosed: boolean;
  /** True iff the NDR-p edge (1) reopening has landed (forward-only
   * cure in effect). */
  readonly ndrPEdgeOneLanded?: boolean;
}

export type DischargeOutcome = "discharged" | "unclean-own-disposition" | "unclean-awaiting-ndr-p-edge-1";

export function chainMemberDischarge(in_: DischargeInput): DischargeOutcome {
  const passes =
    in_.exceptionClosed &&
    in_.memberSeverity === "minor" &&
    in_.effectiveLinkMachineChecked &&
    in_.digestsEqual;
  if (!passes) return "unclean-own-disposition";
  if (in_.memberAlreadyClosed) {
    return in_.ndrPEdgeOneLanded === true ? "discharged" : "unclean-awaiting-ndr-p-edge-1";
  }
  return "discharged";
}


/* ─────────────────────────────────────────────────────────────────────────
 * NDR-f — the intake ledger is the durable source of the fold.
 *
 * The claim step 5's mutation matrix must keep TRUE: an intake ledger
 * whose fold can be recomputed identically from its entries
 * (append-only ledger, fold recomputable — NDR-f). This is the verifier
 * a caller runs against a ledger + the fold it previously computed:
 * refold the ledger and compare digests. A mismatch means the ledger
 * was REWRITTEN (records lost or edges amended) — a violation of the
 * ledger's append-only contract; it is never silently reconciled.
 * ───────────────────────────────────────────────────────────────────────── */

/**
 * True iff `existing` equals the fold recomputed from `ledger` (the
 * intake ledger replayed as lineage entries). `expectedNodes` guards a
 * truncated read. NOT a repair and NOT a cache — a check whose false is
 * an integrity incident, not a re-fold-and-overwrite.
 */
export function intakeLedgerFoldIntact(
  ledger: readonly LineageEntry[],
  existing: Fold,
  opts: FoldOptions = {},
): boolean {
  const recomputed = foldLineage(ledger, opts);
  return foldDigest(recomputed) === foldDigest(existing);
}

/* ────────────────────────────────────────────────────────────────────────
 * Finalization & settlement (NDR-m — fold half; queue.ts holds the
 * drain/anchor machinery).
 *
 * The schema (doc 7402-7451): an ACT is a caller request for an external
 * side effect. An act finalizes once its effect is PERFORMED or
 * PERMANENTLY REFUSED (not while merely queued/delayed) — or, for a
 * derived settlement (below), once its effect digest equals its
 * expected-effect digest. Until then the channel is open.
 * ──────────────────────────────────────────────────────────────────────── */

/**
 * The effect-exception classes (NDR-v — schema 7671-7678). EXACTLY TWO
 * deferred-effect classes are EXEMPT from finalization; everything else
 * is subject to it:
 *   - 'permanently-refused': an effect the executor refuses forever —
 *     terminal; the obligation is fulfilled by the refusal itself.
 *   - 'derived-settlement': a pure function of settled state (the
 *     residual-cure) — once produced and digest-verified it settles
 *     immediately.
 * `settlement` appears in the class UNION as an intake label, but it
 * is NOT an alias inside the predicate: effectException() recognizes
 * ONLY the two schema class names above, and an unrecognized label
 * (including 'settlement') FAILS CLOSED to false — owed, never
 * exempt. The intake layer is responsible for labeling the
 * residual-cure class with the schema name 'derived-settlement'
 * (the test pins the fail-closed reading; a silent alias would let
 * a mislabeled obligation escape finalization).
 */
export const DEFERRED_EFFECT_CLASSES = [
  "permanently-refused",
  "derived-settlement",
  "settlement",
  "other",
] as const;
export type DeferredEffectClass = (typeof DEFERRED_EFFECT_CLASSES)[number];

/** The named exempt classes: settlement resolves to derived-settlement. */
const NAMED_DEFERRED_CLASSES: readonly DeferredEffectClass[] = [
  "permanently-refused",
  "derived-settlement",
];

export interface EffectExceptionInput {
  readonly effectKind: string;
  readonly class: DeferredEffectClass;
  /** The effect's produced digest (canonical) — required for derived settlement. */
  readonly effectDigest?: string | null;
  /** The act's expected-effect digest — required for derived settlement. */
  readonly expectedEffectDigest?: string | null;
}

/**
 * The effect-exception predicate (NDR-v — schema 7671-7678). True iff
 * this act finalizes WITHOUT the effect being performed in the world:
 *   - a permanently-refused obligation (refusal is terminal);
 *   - a derived settlement whose effect digest EQUALS its expected-effect
 *     digest (a derived act with a digest MISMATCH is NOT exempt —
 *     equality is required; the queue and intake caller sites both use
 *     this predicate — a caller-local copy is the bug the shared
 *     predicate defuses).
 */
export function effectException(act: EffectExceptionInput): boolean {
  if (act.class === "permanently-refused") return true;
  if (act.class === "derived-settlement") {
    return (
      typeof act.effectDigest === "string" &&
      act.effectDigest === act.expectedEffectDigest
    );
  }
  return false;
}

/** True iff the class is one of the two NAMED exempt classes. */
export function isNamedDeferredEffectClass(cls: string): cls is DeferredEffectClass {
  return (NAMED_DEFERRED_CLASSES as readonly string[]).includes(cls);
}

/** True for 'permanently-refused'. */
export function isPermanentlyRefusedClass(cls: string): boolean {
  return cls === "permanently-refused";
}

/** True for 'derived-settlement' (the schema's residual-cure class name). */
export function isDerivedSettlementClass(cls: string): boolean {
  return cls === "derived-settlement";
}

/** A queue/ledger record as the finalization predicate consumes it. */
export interface ActRecord {
  readonly id: string;
  readonly effectKind: string;
  /** The act's obligation (its record's finalization obligation). */
  readonly obligation: FinalizationObligation;
  /** Produced effect digest (canonical), null while unperformed. */
  readonly effectDigest?: string | null;
}

/** Per-act finalization decision (NDR-m predicates, one act). */
export interface ActFinalization {
  readonly actId: string;
  readonly effectKind: string;
  readonly obligation: FinalizationObligation;
  /** True iff the effect is PERFORMED in the world (class P fulfillment). */
  readonly effectPerformed: boolean;
  /** True iff PERMANENTLY REFUSED (class B terminal). */
  readonly permanentlyRefused: boolean;
  /** True iff a derived settlement with digest equality (NDR-v). */
  readonly derivedSettled: boolean;
  /** True iff the obligation is fulfilled — all three paths OR'd. */
  readonly fulfilled: boolean;
}

/**
 * Finalization predicate set (NDR-m — schema 7425-7437):
 *   effectPerformed(o)  — performed in the world (class P fulfillment)
 *   permanentlyRefused(o) — refuses forever (class B terminal)
 *   drainProgressing(o) — OBLIGATION-SIDE: the obligation is a drain
 *     obligation, NOT a permanent refusal (class O: drain-progressing
 *     obligations are NOT permanent refusals — a drain in progress is
 *     never a refusal)
 *   finalizes(act)      — performed OR permanently refused OR (derived
 *     settlement && digest-equal) (NDR-v)
 *
 * A caller with a fulfillment/drain/queue view supplies `performedIds` /
 * `drainQueueIds` / `refusedIds`; a derived-queue view supplies
 * `derivedIds` (every entry is a derived settlement — its own
 * effectDigest vs expected-effect digest decides).
 */
export interface FinalizationView {
  /** Act ids whose effect is performed in the world. */
  readonly performedIds?: Iterable<string>;
  /** Act ids in a drain queue (drain-progressing; NEVER permanent refusal). */
  readonly drainQueueIds?: Iterable<string>;
  /** Act ids whose effect is refused forever (terminal). */
  readonly refusedIds?: Iterable<string>;
  /** Act ids whose obligation is derived (settlement-valued). */
  readonly derivedIds?: Iterable<string>;
  /** act id → expected-effect digest (canonical); required for derived acts. */
  readonly expectedEffectDigests?: ReadonlyMap<string, string>;
  /** act id → produced effect digest (canonical). */
  readonly effectDigests?: ReadonlyMap<string, string>;
}

function has(set: Iterable<string> | undefined, id: string): boolean {
  if (set === undefined) return false;
  for (const s of set) if (s === id) return true;
  return false;
}

/** Per-act decision over a view (the predicate set applied). */
export function decideFinalization(
  acts: readonly ActRecord[],
  view: FinalizationView,
): Map<string, ActFinalization> {
  const out = new Map<string, ActFinalization>();
  for (const act of acts) {
    const performed = has(view.performedIds, act.id);
    const refused = has(view.refusedIds, act.id);
    const derived = has(view.derivedIds, act.id);
    const expected = view.expectedEffectDigests?.get(act.id) ?? null;
    const produced = act.effectDigest ?? view.effectDigests?.get(act.id) ?? null;
    const derivedSettled = derived && produced !== null && produced === expected;
    // An act whose obligation carries its own exception class
    // (queue-side 'deferredClass') ORs in via the shared predicate.
    const deferredClass = (act as { deferredClass?: DeferredEffectClass }).deferredClass;
    const exceptionByClass =
      deferredClass !== undefined &&
      effectException({
        effectKind: act.effectKind,
        class: deferredClass,
        effectDigest: produced,
        expectedEffectDigest: expected,
      });
    const fulfilled = performed || refused || derivedSettled || exceptionByClass;
    out.set(act.id, {
      actId: act.id,
      effectKind: act.effectKind,
      obligation: act.obligation,
      effectPerformed: performed,
      permanentlyRefused: refused,
      derivedSettled,
      fulfilled,
    });
  }
  return out;
}

/** obligation-side: drain obligation && NOT permanent refusal (class O). */
export function drainProgressing(o: FinalizationObligation): boolean {
  return o.kind === "drain" && o.refusal !== "permanent";
}

/** obligation-side: permanent refusal (class B terminal). */
export function permanentRefusal(o: FinalizationObligation): boolean {
  return o.refusal === "permanent";
}

/**
 * The settlement predicate over an OBLIGATION SET (NDR-m — schema
 * 7431-7437): the set settles (the channel may close) iff EVERY
 * obligation is fulfilled — each drain obligation drained, each
 * settlement-valued obligation settled — and for EVERY deferred effect
 * of an act on the channel, the exception applies (effect-performed, or
 * one of the two named exempt classes, or a digest-equal derived
 * settlement). A deferred effect that is neither performed nor exempt
 * KEEPS THE CHANNEL OPEN.
 *
 * `drainedIds` / `settledIds` are the per-act views (the caller's drain
 * progress & settlement ledger); `channelActs` carries each act's
 * obligation + deferred class + digests.
 */
export interface ChannelActivityView {
  readonly drainedIds?: Iterable<string>;
  readonly settledIds?: Iterable<string>;
  /** Ids of channel acts whose effect is performed in the world. */
  readonly performedIds?: Iterable<string>;
  /** C8-F3: obligation key → the CANDIDATE settlement digest produced
   * for it. Consulted only for settlement obligations that DECLARE a
   * `settlementValueDigest`: satisfaction requires equality (the same
   * binding `isFinalizationSatisfiedBy` enforces — the verdict must
   * not be a second, weaker source of truth where key presence alone
   * satisfies a digest-bound obligation). */
  readonly settlementDigests?: ReadonlyMap<string, string>;
}

export interface ChannelRecordView {
  /** C8-F4: the record's identity. The v1 unsettled-entry keyed
   * deferred records as `record:${rec.kind}` — "queued"/"delayed"
   * only — so a caller with several deferred records could not tell
   * WHICH one keeps the channel open (and the entries collide). The
   * entry is `record:${rec.id}`. */
  readonly id: string;
  /** A channel record's kind as its activity consumes it (queue.ts's
   * ChannelRecordKind is structurally compatible). */
  readonly kind: string;
  /** The act's deferred class (if any). */
  readonly deferredClass?: DeferredEffectClass;
  readonly effectDigest?: string | null;
  readonly expectedEffectDigest?: string | null;
}

export function finalizationVerdict(
  channelActs: readonly ActRecord[],
  obligations: readonly FinalizationObligation[],
  view: ChannelActivityView & { channelRecords?: readonly ChannelRecordView[] },
): { open: boolean; unsettled: string[] } {
  const unsettled: string[] = [];
  // Terra C6-F1 (parity with C8-F5): `kind` is a compile-time union
  // over PLAIN mutable objects — at runtime any string may arrive.
  // The drain/settlement branches below match ONLY known kinds, so an
  // unrecognized obligation kind hit NEITHER branch and silently
  // vanished from the verdict (fail-open: a malformed obligation
  // never held the channel open). Fail CLOSED: an unknown kind is
  // itself unsettled work, needs-owner.
  const KNOWN_OBLIGATION_KINDS: readonly string[] = ["drain", "settlement"];
  // Terra C6-F2: `decisions` is keyed by act.id, so DUPLICATE act ids
  // in channelActs collapse last-write-wins — an unfulfilled act
  // shadowed by a fulfilled same-id act falsely settled the channel
  // (foldLineage throws on duplicate lineage ids; the verdict is a
  // second entry point and was silent). Fail CLOSED: every duplicated
  // id is named as unsettled regardless of which copy fulfills.
  const seenActIds = new Set<string>();
  const dupActIds = new Set<string>();
  for (const a of channelActs) {
    if (seenActIds.has(a.id)) dupActIds.add(a.id);
    seenActIds.add(a.id);
  }
  for (const id of dupActIds) unsettled.push(`act:${id}:duplicate-id`);
  // Every obligation fulfilled: drain → drained, settlement → settled.
  // C8-F2: a PERMANENTLY REFUSED obligation is fulfilled by the
  // refusal itself (NDR-l/§14.12: class B terminal — the same reading
  // decideFinalization applies via refusedIds and effectException
  // applies to 'permanently-refused'); it must not hold the channel
  // open forever.
  for (const o of obligations) {
    // Flash-audit finding #3 (C10-F3): the KNOWN-kind guard runs
    // BEFORE the permanent-refusal continue. A permanently refused
    // obligation of an UNRECOGNIZED kind is a schema violation, not
    // a terminal fulfillment — v1's ordering let
    // `{kind:"bogus", refusal:"permanent"}` vanish from the verdict
    // fail-open (the refusal claimed a terminal class-B state for a
    // kind whose fulfillment semantics are undefined).
    if (!KNOWN_OBLIGATION_KINDS.includes(o.kind)) {
      unsettled.push(`obligation:${o.key}:unknown-kind`);
      continue;
    }
    if (o.refusal === "permanent") continue;
    if (o.kind === "drain" && !has(view.drainedIds, o.key)) unsettled.push(`obligation:${o.key}`);
    if (o.kind === "settlement" && !has(view.settledIds, o.key)) unsettled.push(`obligation:${o.key}`);
    // C8-F3: a settlement obligation DECLARING a settlementValueDigest
    // is satisfied only by a candidate whose digest EQUALS it (the
    // isFinalizationSatisfiedBy binding — key presence alone is not
    // satisfaction when the obligation names the digest it waits for).
    if (
      o.kind === "settlement" &&
      o.settlementValueDigest != null &&
      view.settlementDigests?.get(o.key) !== o.settlementValueDigest
    ) {
      unsettled.push(`obligation:${o.key}:digest`);
    }
  }
  // Per-act finalization: performed | refused-permanent | digest-equal derived.
  const decisions = decideFinalization(channelActs, {
    performedIds: view.performedIds,
    derivedIds: channelActs.flatMap((a) =>
      (a as { deferredClass?: DeferredEffectClass }).deferredClass === "derived-settlement" ? [a.id] : [],
    ),
    expectedEffectDigests: new Map(
      channelActs.flatMap((a) => {
        const exp = (a as { expectedEffectDigest?: string | null }).expectedEffectDigest;
        return exp != null ? [[a.id, exp] as [string, string]] : [];
      }),
    ),
    effectDigests: new Map(
      channelActs.flatMap((a) => (a.effectDigest != null ? [[a.id, a.effectDigest] as [string, string]] : [])),
    ),
    refusedIds: channelActs.flatMap((a) =>
      permanentRefusal(a.obligation) ? [a.id] : [],
    ),
  });
  for (const act of channelActs) {
    const d = decisions.get(act.id);
    if (d && !d.fulfilled) unsettled.push(`act:${act.id}`);
  }
  // Deferred effects of channel records that are neither performed nor
  // exempt keep the channel open (the caller enumerates the channel's
  // current record views).
  // Flash c1 round-3 F1 (LOW): the kind gate was an open continue —
  // `kind` is a compile-time `string` (caller-supplied plain
  // objects), and a record carrying a `deferredClass` under an
  // UNRECOGNIZED lifecycle kind vanished from the verdict fail-open
  // (the same class C10-F3 closed for obligations): an unrecognized
  // kind does not prove the deferred effect is no longer pending.
  // Fail CLOSED: pending kinds are adjudicated as before; EXPLICIT
  // non-pending kinds are exempt; any OTHER kind with a deferred
  // effect holds the channel open (`:unknown-kind`), owner-
  // dispositioned. (Deliberate closed enumeration — a caller adding
  // a lifecycle kind adds it HERE or the record fails closed; the
  // pinned test in findings-fold.test.ts owns that contract.)
  const PENDING_RECORD_KINDS: readonly string[] = ["queued", "delayed"];
  const NONPENDING_RECORD_KINDS: readonly string[] = ["performed", "cancelled"];
  for (const rec of view.channelRecords ?? []) {
    if (rec.deferredClass === undefined) continue; // nothing owed, any kind
    if (!PENDING_RECORD_KINDS.includes(rec.kind)) {
      if (!NONPENDING_RECORD_KINDS.includes(rec.kind)) {
        unsettled.push(`record:${rec.id}:unknown-kind`);
      }
      continue;
    }
    if (!effectException({ effectKind: "", class: rec.deferredClass, effectDigest: rec.effectDigest, expectedEffectDigest: rec.expectedEffectDigest })) {
      unsettled.push(`record:${rec.id}`);
    }
  }
  return { open: unsettled.length > 0, unsettled };
}

/**
 * Is `candidate` (a settlement record value, canonical digest) the
 * settlement fulfillment of obligation `o`? `settlementValueDigest`
 * declares the expected digest; a candidate that is not a settlement
 * value, or digest-mismatched, does NOT fulfill it.
 */
export function isFinalizationSatisfiedBy(
  o: FinalizationObligation,
  candidateDigest: string,
): boolean {
  if (o.kind !== "settlement") return false;
  const expected = o.settlementValueDigest;
  return typeof expected === "string" && expected === candidateDigest;
}

/**
 * The obligation a settlement record carries: settlement-valued AND the
 * SAME obligation key — a settlement with a DIFFERENT obligation key is
 * an orphan (never fulfills anything — a second producer settling the
 * same key twice is the fan-in violation; keys are one-writer by
 * binding).
 */
export function settlementObligationOf(
  o: FinalizationObligation,
): FinalizationObligation {
  return {
    ...o,
    kind: "settlement",
    description: `settlement-of ${o.key}`,
  };
}

/* ────────────────────────────────────────────────────────────────────────
 * NDR-q hold-row emitter seam (G1 mapping row q, c5 MAJOR fix): the
 * G1 EMITTER for the `finding-hold` canonical condition is REAL. A
 * conforming `finding-hold` record (§14.12.4 wire kind, shipped step
 * 1) registers the hold condition against the SINGLE SHARED SOURCE in
 * records.ts (register-if-absent — the seed already carries it; a
 * later dynamic registration with a taken code would otherwise THROW,
 * and an emitter must never crash the fold on a repeat). Only the
 * sign-off-counting semantics and the `finding-hold-lift` CLOSER
 * TRANSITION land with G3 (inventory row `closerPhase: "G3"`); the
 * exit stays expressible over G1's vocabulary (the lift wire type
 * shipped step 1 so the row's closer ref resolves).
 * ──────────────────────────────────────────────────────────────────────── */

/** The condition code this seam registers (also the seed code in
 * records.ts — named here so the emitter and the inventory row agree
 * on one literal). */
export const FINDING_HOLD_CONDITION_CODE = "finding-hold";

/** A minimal structural view of a `finding-hold` record (the seam
 * avoids importing the full Envelope type surface: the emitter only
 * needs the discriminator + the finding it holds). */
export interface FindingHoldEmissionInput {
  readonly kind: string;
  readonly findingId: string;
}

export type HoldEmissionOutcome =
  /** The condition was NOT in the registry — this emission
   * registered it (first emitter wins; impossible today because the
   * records.ts seed carries the code, kept for a registry a host
   * builds without the seed). */
  | { state: "registered"; code: string }
  /** The condition was already registered (the seed path) — the
   * emission is a no-op against the shared source. */
  | { state: "already-registered"; code: string }
  /** The record is not a `finding-hold` (kind mismatch) — nothing
   * was registered; a conforming consumer filters before emitting. */
  | { state: "not-a-hold" };

/** The live shared source wrapped as this seam's default view
 * (built from THIS module's `registerCondition` import — the
 * emitter-seam test pins that the import stays). */
export const LIVE_CONDITION_REGISTRY: ConditionRegistryView = {
  byCode: (code) => conditionByCode(code),
  register: (c) => registerCondition(c),
};

/** Emit a `finding-hold` record against the canonical condition list
 * (register-if-absent; deterministic, no clock, no I/O). The
 * registry view is injectable for the step-9 audit fold — the
 * absent-code branch is only observable against an EMPTY registry
 * (see the note on LIVE_CONDITION_REGISTRY). */
export function emitHoldCondition(
  record: FindingHoldEmissionInput,
  registry: ConditionRegistryView = LIVE_CONDITION_REGISTRY,
): HoldEmissionOutcome {
  if (record.kind !== "finding-hold") return { state: "not-a-hold" };
  if (record.findingId.length === 0) return { state: "not-a-hold" };
  if (registry.byCode(FINDING_HOLD_CONDITION_CODE) !== null) {
    return { state: "already-registered", code: FINDING_HOLD_CONDITION_CODE };
  }
  registry.register({
    code: FINDING_HOLD_CONDITION_CODE,
    text: "active finding-hold — held finding counts as sign-off holder until the owner finding-hold-lift record (closer: G3)",
    faultClass: "O",
    ref: "NDR-q hold row / §14.12.2 O row",
  });
  return { state: "registered", code: FINDING_HOLD_CONDITION_CODE };
}

/* ────────────────────────────────────────────────────────────────────────
 * Module self-check (the exported symbols the queue and step-5 tests
 * consume).
 * ──────────────────────────────────────────────────────────────────────── */

export const __selfCheckFold = (): boolean => {
  const e1: LineageEntry = { id: "e1" };
  const e2: LineageEntry = { id: "e2", supersedes: "e1" };
  const e3: LineageEntry = { id: "e3", correctionOf: ["e1"], supersedes: "e2" };
  const fold = foldLineage([e1, e2, e3]);
  const d1 = foldDigest(fold);
  const d2 = foldDigest(foldLineage([e1, e2, e3]));
  const taxonomyOk =
    TERMINAL_KINDS.length === 3 &&
    isTerminalKind("superseded") &&
    isTerminalKind("corrected") &&
    !isTerminalKind("open");
  const settleOk =
    effectException({ effectKind: "k", class: "permanently-refused" }) &&
    effectException({ effectKind: "k", class: "derived-settlement", effectDigest: "d", expectedEffectDigest: "d" }) &&
    !effectException({ effectKind: "k", class: "derived-settlement", effectDigest: "d", expectedEffectDigest: "e" }) &&
    !effectException({ effectKind: "k", class: "other" });
  return d1 === d2 && taxonomyOk && settleOk;
};
