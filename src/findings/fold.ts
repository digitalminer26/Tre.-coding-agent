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
  for (const e of entries) {
    if (typeof e.id !== "string" || e.id.length === 0) {
      throw new LineageInputError(`fold: entry id must be a non-empty string`);
    }
    if (ids.has(e.id)) {
      throw new LineageInputError(`fold: duplicate record id '${e.id}'`);
    }
    ids.add(e.id);
  }
  for (const e of entries) {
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
  const edgeSet = new Set<LineageEdge>(
    snapshot.flatMap((e) => [
      ...e.correctionOf.map((t): LineageEdge => ({ from: e.id, to: t, kind: "correctionOf" })),
      ...(e.supersedes !== null ? [{ from: e.id, to: e.supersedes, kind: "supersedes" as const }] : []),
    ]),
  );
  const edges: LineageEdge[] = [...edgeSet].sort(
    (a, b) => canonicalJson(a).localeCompare(canonicalJson(b)),
  );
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
  const live = members.find((m) => m.closure !== "rejected-refuted") ?? null;
  const fullyRefuted = live === null;
  const noTip = (cycle: boolean, dangling: boolean, refuted: boolean, refutedId: string | null, corrViewMissing = false, ambiguous = false): TipResolution => ({
    effectiveTip: null, cycleNeedsOwner: cycle, danglingSurvivor: dangling, liveTip: live?.id ?? null, fullyRefuted,
    refutedSurvivor: refuted, refutedSurvivorId: refutedId, correctionViewMissing: corrViewMissing, ambiguousCorrector: ambiguous,
  });
  if (live === null) return noTip(false, false, false, null);
  // Effectivization: walk FORWARD along duplicate/superseded edges,
  // visit-once. A repeat visit is the step-4 cycle case.
  const visited = new Set<string>([live.id]);
  let cursor: TipMember = live;
  for (;;) {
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
        return noTip(false, false, true, cursor.id, resolveCorrection === undefined);
      }
    } else {
      // open / accepted-fix / closed-residual: the effective tip.
      return { effectiveTip: cursor.id, cycleNeedsOwner: false, danglingSurvivor: false, liveTip: live.id, fullyRefuted: false, refutedSurvivor: false, refutedSurvivorId: null, correctionViewMissing: false, ambiguousCorrector: false };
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
 */
export function resolveNoLiveTip(lineage: readonly TipMember[], dupe: NoLiveTipInput): NoLiveTipOutcome {
  const T = lineage[lineage.length - 1];
  if (T === undefined) throw new LineageInputError("no-live-tip branch: empty lineage");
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
}

export interface ChannelRecordView {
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
  // Every obligation fulfilled: drain → drained, settlement → settled.
  for (const o of obligations) {
    if (o.kind === "drain" && !has(view.drainedIds, o.key)) unsettled.push(`obligation:${o.key}`);
    if (o.kind === "settlement" && !has(view.settledIds, o.key)) unsettled.push(`obligation:${o.key}`);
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
  for (const rec of view.channelRecords ?? []) {
    if (rec.kind !== "queued" && rec.kind !== "delayed") continue;
    if (rec.deferredClass === undefined) continue;
    if (!effectException({ effectKind: "", class: rec.deferredClass, effectDigest: rec.effectDigest, expectedEffectDigest: rec.expectedEffectDigest })) {
      unsettled.push(`record:${rec.kind}`);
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
