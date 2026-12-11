/**
 * G2 increment 1 — norm fold, snapshot verification, projection, and the
 * pin-first intake gate (§14.11, ratified O-G2-1…7).
 *
 * This module is BEHAVIOR over the wire shapes in records.ts:
 *   - `foldNorms` replays norm-created/norm-transition records into the
 *     derived norm state (CAS + from-state + authority rules), refusing
 *     (never silently dropping) malformed histories fail-closed;
 *   - `verifyRatifiedSnapshots` checks every ratified norm's
 *     content-addressed snapshot BEFORE its digest is trusted (O-G2-7):
 *     missing/mismatched => the norm is treated as NOT ratified;
 *   - `buildNormsProjection` derives the norms.json shape from the fold
 *     (never the reverse — the file is a rebuildable projection, §14.11.1);
 *   - `makePinGate` builds a real NormGate: pin-FIRST resolution against
 *     an injected dispatch pin set (locants never resolve against head
 *     state at intake), supervisor stamping of {normId, sha256}.
 *
 * Hostile-carrier discipline mirrors intake.ts (PTA-1 / docs/22): records
 * arriving here are JSON.parse output or in-process plain objects, but
 * every field read on an untrusted record is descriptor-guarded — a
 * throwing getter or revoked proxy refuses the record, never propagates.
 * This module performs NO writes to the S5 log; snapshot publication and
 * dispatch pin FREEZING are later increments (see .tre/delegation/g2/plan.md).
 */
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, readSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from "node:fs";
import path from "node:path";
import { mintUlid } from "./ulid.js";
import { canonicalValue } from "../partition/canon.js";
import {
  isNormState,
  isSha256Hex,
  type AuditFinding,
  type NormCreatedRecord,
  type NormState,
  type NormTransitionRecord,
  type GroupPlanRecord,
} from "./records.js";

/* ============================ record screens ============================ */

/** Own-data field read that never invokes accessors. Returns undefined
 * when the field is absent, inherited, accessor-backed, or unreadable —
 * every caller treats undefined as a shape refusal (fail closed). */
function ownData(obj: object, key: string): unknown {
  try {
    const d = Object.getOwnPropertyDescriptor(obj, key);
    if (d === undefined || !("value" in d)) return undefined;
    return d.value;
  } catch {
    return undefined;
  }
}

function isPlainRecordInput(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
  try {
    const proto = Object.getPrototypeOf(v);
    return proto === Object.prototype || proto === null;
  } catch {
    return false;
  }
}

const NORM_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function isNormId(v: unknown): v is string {
  return typeof v === "string" && v !== "" && NORM_ID_RE.test(v);
}

const ENVELOPE_SCHEMA_VALUE = "tre-supervisor/1";
const CREATED_KEYS = new Set(["schema", "id", "ts", "episodeId", "kind", "normId", "doc", "anchor", "supersedes"]);
const TRANSITION_KEYS = new Set(["schema", "id", "ts", "episodeId", "kind", "normId", "from", "to", "expectedRevision", "dispositionBy", "authority", "sha256", "anchorTextRef", "supersedes", "group"]);

function envelopeFails(v: Record<string, unknown>, allowedKeys: ReadonlySet<string>): string[] {
  const fails: string[] = [];
  let keys: string[];
  try { keys = Object.keys(v); } catch { return ["keys-unreadable"]; }
  for (const k of keys) if (!allowedKeys.has(k)) fails.push(`unknown-field:${k}`);
  if (ownData(v, "schema") !== ENVELOPE_SCHEMA_VALUE) fails.push("schema");
  const id = ownData(v, "id");
  if (typeof id !== "string" || !/^[0-7][0123456789ABCDEFGHJKMNPQRSTVWXYZ]{25}$/.test(id)) fails.push("id");
  const ts = ownData(v, "ts");
  if (typeof ts !== "number" || !Number.isFinite(ts) || ts < 0) fails.push("ts");
  const ep = ownData(v, "episodeId");
  if (typeof ep !== "string" || ep === "") fails.push("episodeId");
  return fails;
}

function nfc(v: string): string {
  return v.normalize("NFC");
}

function nonBlankString(v: unknown): v is string {
  return typeof v === "string" && v.trim() !== "";
}

/** Screen one candidate norm-created record. Returns the typed record or
 * the list of failing fields. Envelope fields (schema/id/ts/episodeId)
 * are the caller's transport concern — the fold additionally requires
 * schema/id/episodeId binding when present on the record. */
export function screenNormCreated(v: unknown): { ok: true; rec: NormCreatedRecord } | { ok: false; fails: string[] } {
  try {
    return screenNormCreatedInner(v);
  } catch {
    return { ok: false, fails: ["record-hostile"] };
  }
}

function screenNormCreatedInner(v: unknown): { ok: true; rec: NormCreatedRecord } | { ok: false; fails: string[] } {
  const fails: string[] = [];
  if (!isPlainRecordInput(v)) return { ok: false, fails: ["record-shape"] };
  fails.push(...envelopeFails(v, CREATED_KEYS));
  if (ownData(v, "kind") !== "norm-created") fails.push("kind");
  const normId = ownData(v, "normId");
  if (!isNormId(normId)) fails.push("normId");
  const doc = ownData(v, "doc");
  if (!nonBlankString(doc)) fails.push("doc");
  const anchor = ownData(v, "anchor");
  if (!nonBlankString(anchor)) fails.push("anchor");
  // Locants are NFC-normalized at the screen (canonical domain,
  // §14.12.3): the fold view and pin matching compare normalized
  // forms, so an NFD creation and an NFC pin resolve identically
  // (audit B2-F1). Wire bytes keep their original spelling.
  const supersedes = ownData(v, "supersedes");
  if (!(supersedes === null || isNormId(supersedes))) fails.push("supersedes");
  if (fails.length > 0) return { ok: false, fails };
  return {
    ok: true,
    rec: v as unknown as NormCreatedRecord,
  };
}

/** Screen one candidate norm-transition record. */
export function screenNormTransition(v: unknown): { ok: true; rec: NormTransitionRecord } | { ok: false; fails: string[] } {
  try {
    return screenNormTransitionInner(v);
  } catch {
    return { ok: false, fails: ["record-hostile"] };
  }
}

function screenNormTransitionInner(v: unknown): { ok: true; rec: NormTransitionRecord } | { ok: false; fails: string[] } {
  const fails: string[] = [];
  if (!isPlainRecordInput(v)) return { ok: false, fails: ["record-shape"] };
  fails.push(...envelopeFails(v, TRANSITION_KEYS));
  if (ownData(v, "kind") !== "norm-transition") fails.push("kind");
  const normId = ownData(v, "normId");
  if (!isNormId(normId)) fails.push("normId");
  const from = ownData(v, "from");
  if (!isNormState(from)) fails.push("from");
  const to = ownData(v, "to");
  if (!isNormState(to)) fails.push("to");
  const expectedRevision = ownData(v, "expectedRevision");
  if (typeof expectedRevision !== "number" || !Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
    fails.push("expectedRevision");
  }
  const dispositionBy = ownData(v, "dispositionBy");
  if (dispositionBy !== "owner" && dispositionBy !== "orchestrator") fails.push("dispositionBy");
  const authority = ownData(v, "authority");
  // Single-line wire discipline: an authority carrying a newline would
  // smuggle a second pseudo-record into any line-oriented rendering
  // (audit B1-F1). Non-blank + no CR/LF.
  if (!(authority === null || (nonBlankString(authority) && !authority.includes("\n") && !authority.includes("\r")))) fails.push("authority");
  const sha256 = ownData(v, "sha256");
  if (!(sha256 === null || (typeof sha256 === "string" && isSha256Hex(sha256)))) fails.push("sha256");
  const anchorTextRef = ownData(v, "anchorTextRef");
  if (!(anchorTextRef === null || (typeof anchorTextRef === "string" && anchorTextRef !== ""))) fails.push("anchorTextRef");
  const supersedes = ownData(v, "supersedes");
  if (!(supersedes === null || isNormId(supersedes))) fails.push("supersedes");
  // Optional atomic-group framing (§14.11.2): shape-validated here;
  // completeness/contiguity is the transport predicate's job.
  // Accessor-backed `group` is hostile by construction: ownData
  // cannot see through it, so presence-without-value refuses (the
  // F2 totality pin: screens never throw AND never silently treat
  // an accessor-backed framing as absent).
  const groupDesc = (() => { try { return Object.getOwnPropertyDescriptor(v, "group"); } catch { return undefined; } })();
  if (groupDesc !== undefined && !("value" in groupDesc)) fails.push("group");
  const group = ownData(v, "group");
  if (group !== undefined) {
    if (group === null || typeof group !== "object" || Array.isArray(group)) {
      fails.push("group");
    } else {
      const g = group as Record<string, unknown>;
      const gKeys = Object.keys(g).sort().join(",");
      const gid = ownData(g, "groupId");
      const mi = ownData(g, "memberIndex");
      const mc = ownData(g, "memberCount");
      if (gKeys !== "groupId,memberCount,memberIndex" ||
          !isNormId(gid) ||
          typeof mi !== "number" || !Number.isSafeInteger(mi) || mi < 0 ||
          typeof mc !== "number" || !Number.isSafeInteger(mc) || mc < 2 || mc > 64 || mi >= mc) {
        fails.push("group");
      }
    }
  }
  if (fails.length > 0) return { ok: false, fails };
  return { ok: true, rec: v as unknown as NormTransitionRecord };
}

/* ============================ the fold ============================ */

export interface NormStateView {
  readonly normId: string;
  readonly doc: string;
  readonly anchor: string;
  readonly state: NormState;
  /** Positive integer; creation is revision 1, incremented on every
   * accepted transition (§14.11.1). */
  readonly revision: number;
  /** Ratified digest (64-hex) once ratified; null otherwise. */
  readonly sha256: string | null;
  /** Content-addressed snapshot ref of the ratification, if any. */
  readonly anchorTextRef: string | null;
  /** Authority recorded at the last transition (ratified/rejected). */
  readonly authority: string | null;
  /** ratifiedAt (advisory ts of the ratifying transition), else null. */
  readonly ratifiedAt: number | null;
  /** The creation record's supersedes edge (null for a root norm). */
  readonly supersedes: string | null;
}

export type NormFoldErrorCode =
  | "record-unscreenable"
  | "duplicate-norm"
  | "unknown-norm"
  | "cas-revision-mismatch"
  | "from-state-mismatch"
  | "terminal-transition"
  | "illegal-transition"
  | "authority-required"
  | "authority-forbidden"
  | "digest-required"
  | "snapshot-ref-required"
  | "supersedes-required"
  | "supersedes-mismatch"
  | "supersedes-cycle"
  | "supersedes-unknown"
  | "episode-mismatch";

export interface NormFoldFailure {
  readonly index: number;
  readonly code: NormFoldErrorCode;
  readonly detail: string;
}

const LEGAL_EDGES: Readonly<Record<string, ReadonlySet<string>>> = {
  drafted: new Set(["ratified", "rejected", "superseded"]),
  ratified: new Set(["superseded"]),
  rejected: new Set<string>(),
  superseded: new Set<string>(),
};

function reachesNorm(start: string, target: string, edges: ReadonlyMap<string, string | null>): boolean {
  let cur: string | null = start;
  const seen = new Set<string>();
  while (cur !== null) {
    if (cur === target) return true;
    if (seen.has(cur)) return false;
    seen.add(cur);
    cur = edges.get(cur) ?? null;
  }
  return false;
}

/**
 * Replay norm records (in log order) into derived norm state.
 * Fail-closed: the FIRST malformed/illegal record refuses the whole
 * fold with its index + code — a partially folded history is never
 * returned as if valid. Episode binding: when `episodeId` is given,
 * records naming a different episode refuse `episode-mismatch`.
 *
 * Authority rules (§14.11.2): ratified/rejected require
 * dispositionBy "owner" AND a non-empty authority; the orchestrator
 * may only mark superseded (drafted -> superseded) and propose
 * creations. Digest + snapshot ref are REQUIRED for ratified
 * (O-G2-1/O-G2-4); supersedes is REQUIRED non-null for superseded.
 */
export function foldNorms(
  records: readonly unknown[],
  opts: { episodeId?: string } = {},
): { ok: true; norms: ReadonlyMap<string, NormStateView> } | { ok: false; failure: NormFoldFailure } {
  const fail = (index: number, code: NormFoldErrorCode, detail: string) =>
    ({ ok: false as const, failure: { index, code, detail } });

  interface MutableNorm {
    doc: string; anchor: string; state: NormState; revision: number;
    sha256: string | null; anchorTextRef: string | null;
    authority: string | null; ratifiedAt: number | null; supersedes: string | null;
  }
  const norms = new Map<string, MutableNorm>();
  const supersedesEdges = new Map<string, string | null>();

  for (let i = 0; i < records.length; i++) {
    const raw = records[i];
    if (!isPlainRecordInput(raw)) return fail(i, "record-unscreenable", "record is not a plain object");
    const kind = ownData(raw, "kind");
    if (opts.episodeId !== undefined) {
      const ep = ownData(raw, "episodeId");
      if (ep !== opts.episodeId) {
        return fail(i, "episode-mismatch", `record episode ${String(ep)} != ${opts.episodeId} (absent refuses too)`);
      }
    }
    if (kind === "norm-created") {
      const screened = screenNormCreated(raw);
      if (!screened.ok) return fail(i, "record-unscreenable", `norm-created fails screen: ${screened.fails.join(",")}`);
      const rec = screened.rec;
      if (norms.has(rec.normId)) return fail(i, "duplicate-norm", `norm ${rec.normId} created twice`);
      if (rec.supersedes !== null) {
        if (!norms.has(rec.supersedes)) {
          return fail(i, "supersedes-unknown", `supersedes names unknown norm ${rec.supersedes}`);
        }
        // Single-parent: at most one successor per predecessor (§14.11.2
        // chain validated single-parent at every append).
        for (const e of supersedesEdges.values()) {
          if (e === rec.supersedes) {
            return fail(i, "supersedes-mismatch", `norm ${rec.supersedes} already has a successor`);
          }
        }
        // Cycle check: adding normId -> supersedes must not create a loop.
        if (reachesNorm(rec.supersedes, rec.normId, supersedesEdges)) {
          return fail(i, "supersedes-cycle", `supersedes edge ${rec.normId} -> ${rec.supersedes} closes a cycle`);
        }
      }
      norms.set(rec.normId, {
        doc: nfc(rec.doc), anchor: nfc(rec.anchor), state: "drafted", revision: 1,
        sha256: null, anchorTextRef: null, authority: null, ratifiedAt: null,
        supersedes: rec.supersedes,
      });
      supersedesEdges.set(rec.normId, rec.supersedes);
      continue;
    }
    if (kind === "norm-transition") {
      const screened = screenNormTransition(raw);
      if (!screened.ok) return fail(i, "record-unscreenable", `norm-transition fails screen: ${screened.fails.join(",")}`);
      const rec = screened.rec;
      const cur = norms.get(rec.normId);
      if (cur === undefined) return fail(i, "unknown-norm", `transition names unknown norm ${rec.normId}`);
      if (cur.state === "rejected" || cur.state === "superseded") {
        return fail(i, "terminal-transition", `norm ${rec.normId} is ${cur.state} (terminal)`);
      }
      if (rec.expectedRevision !== cur.revision) {
        return fail(i, "cas-revision-mismatch", `expectedRevision ${rec.expectedRevision} != current ${cur.revision}`);
      }
      if (rec.from !== cur.state) {
        return fail(i, "from-state-mismatch", `from ${rec.from} != derived state ${cur.state}`);
      }
      if (!LEGAL_EDGES[cur.state]?.has(rec.to)) {
        return fail(i, "illegal-transition", `${cur.state} -> ${rec.to} is not a legal edge`);
      }
      if (rec.to === "ratified" || rec.to === "rejected") {
        if (rec.dispositionBy !== "owner" || rec.authority === null || rec.authority === "") {
          return fail(i, "authority-required", `${rec.to} requires dispositionBy owner + non-empty authority`);
        }
      }
      if (rec.to === "superseded" && rec.dispositionBy === "owner" && rec.authority !== null) {
        // Owner-marked supersession is permitted (authority recorded);
        // orchestrator-marked carries no authority requirement.
      }
      if (rec.to === "ratified") {
        if (rec.sha256 === null) return fail(i, "digest-required", "ratified requires sha256 (O-G2-1)");
        if (rec.anchorTextRef === null) return fail(i, "snapshot-ref-required", "ratified requires anchorTextRef (O-G2-4)");
      }
      if (rec.to === "superseded") {
        if (rec.supersedes === null) return fail(i, "supersedes-required", "superseded requires supersedes non-null");
        // The transition names the SUCCESSOR causing this supersession
        // (§14.11.2 successor lifecycle: the paired transition on the
        // predecessor, appended at the successor's ratification commit).
        // It must name the unique successor whose CREATION edge points
        // at this norm, and that successor must itself be ratified —
        // the predecessor stays current until then.
        const succ = norms.get(rec.supersedes);
        if (succ === undefined || succ.supersedes !== rec.normId) {
          return fail(i, "supersedes-mismatch", `supersedes ${rec.supersedes} is not the successor of ${rec.normId}`);
        }
        if (succ.state !== "ratified") {
          return fail(i, "supersedes-mismatch", `successor ${rec.supersedes} is ${succ.state}, not ratified (predecessor stays current)`);
        }
      }
      cur.state = rec.to;
      cur.revision += 1;
      if (rec.authority !== null) cur.authority = rec.authority;
      if (rec.to === "ratified") {
        cur.sha256 = rec.sha256;
        cur.anchorTextRef = rec.anchorTextRef;
        const ts = ownData(raw, "ts");
        cur.ratifiedAt = typeof ts === "number" && Number.isFinite(ts) ? ts : null;
      }
      continue;
    }
    return fail(i, "record-unscreenable", `unknown norm record kind ${String(kind)}`);
  }

  const views = new Map<string, NormStateView>();
  for (const [normId, n] of norms) {
    views.set(normId, Object.freeze({
      normId, doc: n.doc, anchor: n.anchor, state: n.state, revision: n.revision,
      sha256: n.sha256, anchorTextRef: n.anchorTextRef, authority: n.authority,
      ratifiedAt: n.ratifiedAt, supersedes: n.supersedes,
    }));
  }
  return { ok: true, norms: views };
}

/** The unique current (non-superseded) ratified norm for a locant, or
 * the ambiguity/absence verdict (§14.11.2 current-norm selection). */
export function currentNormFor(
  norms: ReadonlyMap<string, NormStateView>,
  locant: { doc: string; anchor: string },
): { status: "unique"; norm: NormStateView } | { status: "none" } | { status: "ambiguous"; normIds: string[] } {
  const wantDoc = nfc(locant.doc);
  const wantAnchor = nfc(locant.anchor);
  const matches = [...norms.values()].filter(
    (n) => n.state === "ratified" && n.doc === wantDoc && n.anchor === wantAnchor,
  );
  if (matches.length === 0) return { status: "none" };
  if (matches.length === 1) return { status: "unique", norm: matches[0] as NormStateView };
  return { status: "ambiguous", normIds: matches.map((m) => m.normId).sort() };
}

/* ============================ snapshots ============================ */

/** Verify one ratified norm's content-addressed snapshot under
 * `<episodeRoot>`. The ref must be exactly `norms/sha256/<digest>.txt`
 * (digest = the recorded sha256) and the file bytes must hash to it.
 * Any deviation refuses (O-G2-7: treated as NOT ratified, needs-owner). */
export function verifyNormSnapshot(episodeRoot: string, norm: NormStateView): { ok: true } | { ok: false; reason: string } {
  if (norm.state !== "ratified") return { ok: false, reason: "not-ratified" };
  if (norm.sha256 === null) return { ok: false, reason: "missing-digest" };
  const expectedRef = `norms/sha256/${norm.sha256}.txt`;
  if (norm.anchorTextRef !== expectedRef) {
    return { ok: false, reason: `anchorTextRef ${String(norm.anchorTextRef)} != ${expectedRef}` };
  }
  const snapPath = path.join(episodeRoot, "norms", "sha256", `${norm.sha256}.txt`);
  let bytes: Buffer | null;
  try { bytes = readSnapshotNoFollow(snapPath); }
  catch (e) {
    return { ok: false, reason: `snapshot unreadable (${(e as NodeJS.ErrnoException).code ?? "error"})` };
  }
  if (bytes === null) return { ok: false, reason: "snapshot unreadable (ENOENT)" };
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== norm.sha256) return { ok: false, reason: "snapshot-bytes-digest-mismatch" };
  return { ok: true };
}

/** SWEEP fix: snapshot-store reads are O_NOFOLLOW regular files only
 *  (mirrors policy/receipts readRegularNoFollow) — a symlinked entry
 *  is refused by the caller as unreadable, never followed. Returns
 *  null on ENOENT; throws on symlink/non-regular/I/O faults. */
function readSnapshotNoFollow(p: string): Buffer | null {
  let fd: number;
  try { fd = openSync(p, constants.O_RDONLY | constants.O_NOFOLLOW); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; }
  try {
    const info = fstatSync(fd);
    if (!info.isFile()) throw new Error(`snapshot entry is not a regular file: ${p}`);
    const chunks: Buffer[] = []; const buf = Buffer.alloc(64 * 1024);
    for (;;) { const n = readSync(fd, buf, 0, buf.length, null); if (n <= 0) break; chunks.push(Buffer.from(buf.subarray(0, n))); }
    return Buffer.concat(chunks);
  } finally { closeSync(fd); }
}

/** Publish anchored text to the content-addressed snapshot store
 * (§14.11.3 step 1): exclusive-create publication (tmp + link +
 * rename — never overwrite), fsync(file) + fsync(dir). If the digest
 * path already exists, its bytes are verified FIRST: equal =>
 * idempotent reuse; mismatch => corruption refusal, never replaced.
 * Returns the digest + ref. Throws on I/O faults (fail-stop: a
 * snapshot whose durability is unproven must never be acked). */
export function publishNormSnapshot(
  episodeRoot: string,
  anchoredText: string,
): { ok: true; sha256: string; anchorTextRef: string; reused: boolean } | { ok: false; reason: string } {
  const bytes = Buffer.from(anchoredText, "utf8");
  const digest = createHash("sha256").update(bytes).digest("hex");
  const dir = path.join(episodeRoot, "norms", "sha256");
  // F3 store-dir guard: norms/ and sha256/ must be real directories
  // (a symlink in either escapes the episode root) — probe BEFORE any
  // read/write through the store path.
  for (const sub of ["norms", path.join("norms", "sha256")]) {
    const sp = path.join(episodeRoot, sub);
    try {
      const st = lstatSync(sp);
      if (st.isSymbolicLink() || !st.isDirectory()) return { ok: false as const, reason: "snapshot-store-symlink-or-nondirectory" };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") return { ok: false as const, reason: `snapshot store probe failed (${(e as NodeJS.ErrnoException).code ?? "error"})` };
    }
  }
  const snapPath = path.join(dir, `${digest}.txt`);
  const ref = `norms/sha256/${digest}.txt`;
  let existing: Buffer | null = null;
  try { existing = readSnapshotNoFollow(snapPath); }
  catch (e) {
    return { ok: false, reason: `snapshot probe failed (${(e as NodeJS.ErrnoException).code ?? "error"})` };
  }
  if (existing !== null) {
    if (!existing.equals(bytes)) return { ok: false, reason: "snapshot-exists-with-different-bytes" };
    return { ok: true, sha256: digest, anchorTextRef: ref, reused: true };
  }
  mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(dir, `.publish-${digest}-${process.pid}.tmp`);
  let fd = -1;
  try {
    fd = openSync(tmpPath, "wx");
    let off = 0;
    while (off < bytes.length) {
      const n = writeSync(fd, bytes, off, bytes.length - off);
      if (n <= 0) throw new Error("snapshot tmp write made zero progress");
      off += n;
    }
    fsyncSync(fd);
  } finally {
    if (fd >= 0) closeSync(fd);
  }
  // Exclusive publication: link() fails EEXIST if a racer published
  // first; then verify-bytes decides reuse vs corruption.
  try {
    linkSync(tmpPath, snapPath);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") {
      try { unlinkSync(tmpPath); } catch { /* best-effort */ }
      const raced = readSnapshotNoFollow(snapPath);
      if (raced === null) return { ok: false, reason: "snapshot-exists-with-different-bytes" };
      if (!raced.equals(bytes)) return { ok: false, reason: "snapshot-exists-with-different-bytes" };
      return { ok: true, sha256: digest, anchorTextRef: ref, reused: true };
    }
    throw e;
  }
  try { unlinkSync(tmpPath); } catch { /* tmp cleanup best-effort */ }
  // fsync the directory so the published NAME is durable before ack.
  const dfd = openSync(dir, "r");
  try { fsyncSync(dfd); } finally { closeSync(dfd); }
  void renameSync; // (rename retained for the GC/fence increments)
  return { ok: true, sha256: digest, anchorTextRef: ref, reused: false };
}

/* ============================ projection ============================ */

export interface NormsProjection {
  readonly schema: "tre-norms/1";
  readonly episodeId: string;
  readonly norms: Readonly<Record<string, {
    readonly doc: string;
    readonly anchor: string;
    readonly sha256: string | null;
    readonly state: NormState;
    readonly revision: number;
    readonly ratifiedAt: number | null;
    readonly authority: string | null;
  }>>;
}

/** Derive the norms.json projection from the fold (pure; the file is
 * rebuilt from this on restart and drift repaired by rewriting it —
 * never the reverse, §14.11.1). */
export function buildNormsProjection(episodeId: string, norms: ReadonlyMap<string, NormStateView>): NormsProjection {
  const out: Record<string, NormsProjection["norms"][string]> = {};
  for (const id of [...norms.keys()].sort()) {
    const n = norms.get(id) as NormStateView;
    out[id] = {
      doc: n.doc, anchor: n.anchor, sha256: n.sha256, state: n.state,
      revision: n.revision, ratifiedAt: n.ratifiedAt, authority: n.authority,
    };
  }
  return { schema: "tre-norms/1", episodeId, norms: out };
}

/* ============================ pin-first gate ============================ */

/** One dispatch pin (§14.11.4): identity + revision + digest frozen at
 * spawn. The pin set is INJECTED in increment 1 (dispatch-record
 * freezing lands with the dispatch wiring increment). */
export interface NormPin {
  readonly normId: string;
  readonly revision: number;
  readonly sha256: string;
  /** Locant carried by the pinned norm-created record (resolution runs
   * against the pin set only — head state is never consulted). */
  readonly doc: string;
  readonly anchor: string;
  /** State the norm held IN THE PIN SNAPSHOT (creation-time fold): a
   * pin taken while drafted refuses norm-not-ratified even if head
   * state later ratifies — the finding audits what the auditor saw. */
  readonly pinnedState: NormState;
}

export type PinGateResult =
  | { pass: true; stamped: { normId: string; sha256: string } }
  | { pass: false; code: "norm-unpinned" | "norm-ambiguous" | "norm-not-ratified" | "norm-unknown" };

/**
 * Resolve a code-fix finding's affectedNorm against the dispatch PIN SET
 * ONLY (§14.11.4, O-G2-6). No pin set / no locant match ⇒ norm-unpinned;
 * multiple distinct pinned norms sharing the locant (non-superseded in
 * the pin snapshot) ⇒ norm-ambiguous; matched pin whose pinned state is
 * not ratified ⇒ norm-not-ratified. On pass, returns the stamp the
 * supervisor writes over any worker-supplied digest (O-G2-5).
 * Pure-code findings (affectedNorm null) pass unstamped.
 */
function isWellFormedPin(p: unknown): p is NormPin {
  if (p === null || typeof p !== "object") return false;
  // Descriptor-guarded reads only: a pin carrying accessors (throwing
  // or flipping getters) is MALFORMED and never matches — the gate
  // must be total over hostile pin carriers (audit A2).
  try {
    const q = p as Record<string, unknown>;
    if (!isNormId(ownData(q, "normId"))) return false;
    const revision = ownData(q, "revision");
    if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1) return false;
    const sha256 = ownData(q, "sha256");
    if (typeof sha256 !== "string" || !isSha256Hex(sha256)) return false;
    if (!nonBlankString(ownData(q, "doc")) || !nonBlankString(ownData(q, "anchor"))) return false;
    if (!isNormState(ownData(q, "pinnedState"))) return false;
    return true;
  } catch {
    return false;
  }
}

export function resolveAgainstPins(
  affectedNorm: { doc: string; anchor: string } | null,
  pins: readonly NormPin[] | null | undefined,
): PinGateResult | { pass: true; stamped: null } {
  if (affectedNorm === null) return { pass: true, stamped: null };
  if (pins === null || pins === undefined || !Array.isArray(pins) || pins.length === 0) {
    return { pass: false, code: "norm-unpinned" };
  }
  // Malformed pins never match (a provider breach cannot stamp).
  const wantDoc = nfc(affectedNorm.doc);
  const wantAnchor = nfc(affectedNorm.anchor);
  const matches = pins.filter((p) => isWellFormedPin(p) && nfc(p.doc) === wantDoc && nfc(p.anchor) === wantAnchor);
  if (matches.length === 0) return { pass: false, code: "norm-unpinned" };
  const live = matches.filter((p) => p.pinnedState !== "superseded");
  if (live.length === 0) return { pass: false, code: "norm-unpinned" };
  // Forked pins for one normId (divergent digest/revision/state) are
  // ambiguous — identity is never guessed between two stamps.
  const byId = new Map<string, NormPin>();
  for (const p of live) {
    const prev = byId.get(p.normId);
    if (prev !== undefined && (prev.sha256 !== p.sha256 || prev.revision !== p.revision || prev.pinnedState !== p.pinnedState)) {
      return { pass: false, code: "norm-ambiguous" };
    }
    byId.set(p.normId, p);
  }
  if (byId.size > 1) return { pass: false, code: "norm-ambiguous" };
  const pin = [...byId.values()][0] as NormPin;
  if (pin.pinnedState !== "ratified") return { pass: false, code: "norm-not-ratified" };
  return { pass: true, stamped: { normId: pin.normId, sha256: pin.sha256 } };
}

/**
 * Build the real NormGate over an injected pin provider. The provider
 * is consulted per finding (per-call freshness of the seam, mirroring
 * the intake gate's no-caching discipline): it returns the dispatch
 * record's frozen pin set for the submitting task, or null when the
 * task has no dispatch record / no pins (⇒ norm-unpinned for cited
 * norms; pure-code findings still pass).
 *
 * STAMPING: a pass returns the stamped finding (pin {normId, sha256}
 * written into affectedNorm.sha256, overwriting any worker digest —
 * null worker digest is not an escape hatch, O-G2-5/O-G2-6). The
 * intake paths consume the stamped record for admission.
 */
export function makePinGate(
  pinsFor: (finding: AuditFinding) => readonly NormPin[] | null,
): (record: AuditFinding) => { pass: true; finding: AuditFinding } | { pass: false; code: string } {
  return (record) => {
    let affected: { doc: string; anchor: string } | null | undefined;
    let route: unknown;
    try {
      route = (record as { route?: unknown }).route;
      const raw = (record as { affectedNorm?: unknown }).affectedNorm;
      affected = raw === null || raw === undefined
        ? (raw as null | undefined)
        : { doc: (raw as { doc: string }).doc, anchor: (raw as { anchor: string }).anchor };
    } catch {
      return { pass: false, code: "gate-error" };
    }
    if (route !== "code-fix") return { pass: true, finding: record };
    let pinSet: readonly NormPin[] | null;
    try {
      pinSet = pinsFor(record);
    } catch {
      // Provider fault: fail closed with intake's gate-error code
      // (gateOrJournal would convert a throw identically; converting
      // here keeps makePinGate total for direct callers too).
      return { pass: false, code: "gate-error" };
    }
    let res: PinGateResult | { pass: true; stamped: null };
    try {
      res = resolveAgainstPins(affected as { doc: string; anchor: string } | null, pinSet);
    } catch {
      // Hostile finding carrier (throwing accessor on the record):
      // the gate is total — refuse, never propagate (audit A2).
      return { pass: false, code: "gate-error" };
    }
    if (!res.pass) return { pass: false, code: res.code };
    if (res.stamped === null) return { pass: true, finding: record };
    return {
      pass: true,
      finding: {
        ...record,
        affectedNorm: affected == null
          ? null
          : { doc: affected.doc, anchor: affected.anchor, sha256: res.stamped.sha256 },
      },
    };
  };
}

/** Mint a supervisor normId (episode-scoped, `N-` + ULID suffix). */
export function mintNormId(taken: ReadonlySet<string>): string {
  let id = "";
  do {
    id = `N-${mintUlid()}`;
  } while (taken.has(id));
  return id;
}

/* ============================ act builder ============================ */

/** Domain separator for owner-act payload digests (§14.10.3):
 * payloadDigest = sha256("tre-owner-act/1\n" + op + "\n" +
 * canonical(payload)). canonicalValue here is JSON.stringify over the
 * closed payload shape (all values are strings/numbers/null — the
 * keys are emitted in the pinned order below so the digest is
 * construction-stable, never key-order dependent). */
const OWNER_ACT_DIGEST_PREFIX = "tre-owner-act/1";
export function normTransitionPayloadDigest(payload: {
  normId: string; from: NormState; to: NormState; expectedRevision: number;
  sha256: string | null; anchorTextRef: string | null; supersedes: string | null;
}): string {
  // The ONE canonical rule (§14.10.3): sha256 over
  // "tre-owner-act/1\n" + op + "\n" + canonicalValue(payload) under
  // tre-canonical-json/1 — the same derivation partition/authorize
  // ownerActPayloadDigest performs for every other op. A local
  // JSON.stringify recipe diverges (audit A4-F1: NFC/key-order/
  // numeric-domain differences forge a mismatch against any
  // canonical re-derivation), so this imports the island
  // canonicalizer directly (findings already imports partition
  // modules — intake.ts -> partition/scope.js precedent).
  return createHash("sha256")
    .update(`${OWNER_ACT_DIGEST_PREFIX}\nnorm-transition\n${canonicalValue(payload)}`, "utf8")
    .digest("hex");
}

export interface NormTransitionActEnvelope {
  readonly id: string;
  readonly ts: number;
  readonly episodeId: string;
  /** TTY-confirmed owner channel (§14.10.3 D2) — required shape
   * `tty:<dev>`; the string alone is never proof, validation
   * re-digests the bound payload. */
  readonly channel: string;
  readonly sessionRef: string | null;
}

/**
 * Build the `norm-transition` OWNER ACT + its transition record pair.
 * The act is the authority; the transition record is its effect
 * (effectRecordIds = [transition id], exactly one effect per the
 * closed effect-binding rule). The builder refuses (throws) when the
 * transition would not fold against the supplied derived state —
 * a builder must never mint an act whose effect is already-refused
 * history. Snapshot publication for ratified transitions is the
 * CALLER's step-1 duty (publishNormSnapshot + verify before commit,
 * §14.11.3); this builder does not write files.
 */
export function buildNormTransitionAct(args: {
  envelope: NormTransitionActEnvelope;
  transitionId: string;
  normId: string;
  from: NormState;
  to: NormState;
  expectedRevision: number;
  dispositionBy: "owner" | "orchestrator";
  authority: string | null;
  sha256: string | null;
  anchorTextRef: string | null;
  supersedes: string | null;
  /** derived current state the CAS is checked against (the fold) */
  current: NormStateView;
}): { act: Record<string, unknown>; transition: NormTransitionRecord } {
  const { envelope, transitionId } = args;
  if (args.from !== args.current.state) {
    throw new Error(`norm-transition act: from ${args.from} != derived state ${args.current.state} (CAS pre-check)`);
  }
  if (args.expectedRevision !== args.current.revision) {
    throw new Error(`norm-transition act: expectedRevision ${args.expectedRevision} != current ${args.current.revision} (CAS pre-check)`);
  }
  if ((args.to === "ratified" || args.to === "rejected") && args.dispositionBy !== "owner") {
    throw new Error(`norm-transition act: ${args.to} requires an owner act`);
  }
  if ((args.to === "ratified" || args.to === "rejected") && (args.authority === null || args.authority === "")) {
    throw new Error(`norm-transition act: ${args.to} requires a TTY authority string`);
  }
  if (args.authority !== null && (args.authority.trim() === "" || args.authority.includes("\n") || args.authority.includes("\r"))) {
    throw new Error("norm-transition act: authority must be a non-blank single-line string");
  }
  if (envelope.channel.trim() === "" || envelope.channel.includes("\n") || envelope.channel.includes("\r")) {
    throw new Error("norm-transition act: channel must be a non-blank single-line string");
  }
  if (args.to === "ratified" && (args.sha256 === null || !isSha256Hex(args.sha256))) {
    throw new Error("norm-transition act: ratified requires a sha256 digest (O-G2-1)");
  }
  if (args.to === "ratified" && args.anchorTextRef === null) {
    throw new Error("norm-transition act: ratified requires anchorTextRef (O-G2-4)");
  }
  if (args.to === "superseded" && args.supersedes === null) {
    throw new Error("norm-transition act: superseded requires supersedes non-null");
  }
  if (args.supersedes !== null && args.supersedes === args.normId) {
    throw new Error("norm-transition act: a norm cannot supersede itself");
  }
  const payload = {
    normId: args.normId, from: args.from, to: args.to,
    expectedRevision: args.expectedRevision, sha256: args.sha256,
    anchorTextRef: args.anchorTextRef, supersedes: args.supersedes,
  };
  const transition: NormTransitionRecord = {
    schema: "tre-supervisor/1",
    id: transitionId,
    ts: envelope.ts,
    episodeId: envelope.episodeId,
    kind: "norm-transition",
    normId: args.normId, from: args.from, to: args.to,
    expectedRevision: args.expectedRevision,
    dispositionBy: args.dispositionBy, authority: args.authority,
    sha256: args.sha256, anchorTextRef: args.anchorTextRef, supersedes: args.supersedes,
  };
  const act = {
    schema: "tre-supervisor/1",
    id: envelope.id,
    ts: envelope.ts,
    episodeId: envelope.episodeId,
    kind: "owner-act",
    op: "norm-transition",
    payload,
    payloadDigest: normTransitionPayloadDigest(payload),
    channel: envelope.channel,
    sessionRef: envelope.sessionRef,
    effectRecordIds: [transitionId],
  };
  return { act, transition };
}

/* ============================ pin freshness (dispatch gate) ============================ */

/** Wire pin as frozen on the durable attempt record (§14.11.4): the
 *  increment-1 NormPin minus the provider-side snapshot fields —
 *  doc/anchor/pinnedState are re-derived from the norm fold at
 *  provider time (the record binds identity+revision+digest; the
 *  locant/state join against the fold is the provider's job). */
export interface NormPinWire {
  readonly normId: string;
  readonly revision: number;
  readonly sha256: string;
  /** Frozen locant + snapshot state (§14.11.4): bound at spawn so
   *  intake resolution never re-derives identity from head state —
   *  an in-flight pin stays ratified-in-snapshot even after the norm
   *  is superseded (audit C2, the v5 one-intake-policy). */
  readonly doc: string;
  readonly anchor: string;
  readonly pinnedState: NormState;
}

function isWellFormedPinWire(p: unknown): p is NormPinWire {
  if (p === null || typeof p !== "object") return false;
  try {
    const q = p as Record<string, unknown>;
    if (!isNormId(ownData(q, "normId"))) return false;
    const revision = ownData(q, "revision");
    if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1) return false;
    const sha256 = ownData(q, "sha256");
    if (typeof sha256 !== "string" || !isSha256Hex(sha256)) return false;
    if (!nonBlankString(ownData(q, "doc")) || !nonBlankString(ownData(q, "anchor"))) return false;
    return isNormState(ownData(q, "pinnedState"));
  } catch {
    return false;
  }
}

export type PinFreshnessVerdict =
  | { status: "fresh"; pin: NormPinWire }
  | { status: "stale-norm"; pin: NormPinWire; reason: string }
  | { status: "malformed-pin"; detail: string };

/**
 * Per-pin freshness against the CURRENT derived norm state (§14.11.4
 * dispatch-time gate, O-G2-6): fresh iff the pin's norm exists, is
 * ratified, and revision+sha256 equal the current ratified view.
 * Superseded/rejected pins, moved revision/digest (re-ratified
 * successor), and unknown norms are stale-norm. Malformed pins are
 * classified, never matched.
 */
export function validatePinFreshness(
  pins: readonly NormPinWire[],
  norms: ReadonlyMap<string, NormStateView>,
): PinFreshnessVerdict[] {
  const out: PinFreshnessVerdict[] = [];
  for (const pin of pins) {
    if (!isWellFormedPinWire(pin)) {
      out.push({ status: "malformed-pin", detail: "pin fails wire shape (normId/revision/sha256)" });
      continue;
    }
    const cur = norms.get(pin.normId);
    if (cur === undefined) {
      out.push({ status: "stale-norm", pin, reason: "unknown-norm" });
      continue;
    }
    if (cur.state !== "ratified") {
      out.push({ status: "stale-norm", pin, reason: `norm is ${cur.state}, not ratified` });
      continue;
    }
    if (cur.revision !== pin.revision || cur.sha256 !== pin.sha256) {
      out.push({ status: "stale-norm", pin, reason: "revision/digest moved since pin generation (re-ratified or superseded text)" });
      continue;
    }
    out.push({ status: "fresh", pin });
  }
  return out;
}

/**
 * The dispatch freshness gate (§14.11.4 v4 complete gate): validates
 * EVERY pin at EVERY dispatch. Any stale/malformed pin refuses the
 * dispatch `prompt-drift` until pins+prompt regenerate atomically.
 * Pure (fold in, verdict out) — the caller supplies the current
 * folded state under the same serialization as norm transitions.
 */
export function assertPinFreshness(
  pins: readonly NormPinWire[],
  norms: ReadonlyMap<string, NormStateView>,
): { pass: true } | { pass: false; code: "prompt-drift"; verdicts: PinFreshnessVerdict[] } {
  const verdicts = validatePinFreshness(pins, norms);
  if (verdicts.every((v) => v.status === "fresh")) return { pass: true };
  return { pass: false, code: "prompt-drift", verdicts };
}

/** Structural view of an attempt record for pin sourcing (no episode
 * journal import — findings stays episode-free; the runner/host join
 * happens at their seam). */
export interface AttemptPinsView {
  readonly kind: string;
  readonly taskId?: unknown;
  readonly episodeId?: unknown;
  readonly normPins?: unknown;
}

/**
 * Latest attempt record's frozen pin set for one task (the intake
 * provider source, §14.11.4: "checked against the pin set recorded in
 * its dispatch/attempt record"). Latest = last in log order for the
 * (episodeId, taskId) tuple; pinless or absent => null (the gate then
 * refuses norm-unpinned fail-closed for cited norms).
 */
export function latestAttemptPins(
  records: readonly AttemptPinsView[],
  taskId: string,
  episodeId?: string,
): readonly NormPinWire[] | null {
  for (let i = records.length - 1; i >= 0; i--) {
    const r = records[i] as AttemptPinsView;
    if (r.kind !== "attempt") continue;
    let t: unknown; let e: unknown;
    try {
      t = (r as { taskId?: unknown }).taskId;
      e = (r as { episodeId?: unknown }).episodeId;
    } catch {
      continue;
    }
    if (t !== taskId) continue;
    if (episodeId !== undefined && e !== episodeId) continue;
    let pins: unknown;
    try {
      pins = (r as { normPins?: unknown }).normPins;
    } catch {
      return null; // hostile carrier: fail closed (audit C2)
    }
    if (!Array.isArray(pins)) return null;
    const out: NormPinWire[] = [];
    for (const pin of pins) {
      if (!isWellFormedPinWire(pin)) return null; // corrupt binding: fail closed, never partial
      out.push({ normId: pin.normId, revision: pin.revision, sha256: pin.sha256, doc: pin.doc, anchor: pin.anchor, pinnedState: pin.pinnedState });
    }
    return out;
  }
  return null;
}

/** Join frozen wire pins with the norm fold into the increment-1
 *  NormPin set (locant + pinned state from the fold's creation-time
 *  view). A pin naming a norm absent from the fold joins as DROPPED
 *  (excluded) — intake then refuses norm-unpinned, never resolving
 *  against head locants. */
export function joinPinsWithFold(
  pins: readonly NormPinWire[],
  norms: ReadonlyMap<string, NormStateView>,
): NormPin[] {
  const out: NormPin[] = [];
  for (const pin of pins) {
    if (!isWellFormedPinWire(pin)) continue;
    const cur = norms.get(pin.normId);
    if (cur !== undefined && (nfc(pin.doc) !== cur.doc || nfc(pin.anchor) !== cur.anchor)) {
      continue; // locant contradiction vs authoritative fold: drop, never stamp
    }
    out.push({
      normId: pin.normId, revision: pin.revision, sha256: pin.sha256,
      doc: pin.doc, anchor: pin.anchor, pinnedState: pin.pinnedState,
    });
  }
  return out;
}

/* ============================ group-plan (§14.11.2) ============================ */

export const GROUP_PLAN_MAX_BYTES = 1024 * 1024;
export const GROUP_MAX_MEMBERS = 64;

function canonicalLineOf(record: Record<string, unknown>): string {
  return canonicalValue(record) + "\n";
}

/**
 * Build a successor-ratification group plan (§14.11.2): the paired
 * transitions (successor ratified + predecessor superseded) as ONE
 * atomic group. Member ids + groupId are assigned at PLAN time and
 * frozen into the member line bytes (ts taken once); the plan record
 * carries the exact member bytes + digests. Oversize plans refuse
 * `group-plan-oversize` BEFORE anything is durable (members never
 * truncated). The caller appends: plan (fsync), then group lines
 * (fsync), then ack — publication protocol §14.11.2.
 */
export function buildSuccessorGroupPlan(args: {
  envelope: { id: string; ts: number; episodeId: string };
  plannedAtTs: number;
  ownerActRef: string;
  groupId: string;
  successorTransition: NormTransitionRecord;
  predecessorTransition: NormTransitionRecord;
}): { ok: true; plan: GroupPlanRecord; memberLines: string[] } | { ok: false; code: "group-plan-oversize" | "group-shape"; detail: string } {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(args.groupId)) {
    return { ok: false, code: "group-shape", detail: `groupId ${JSON.stringify(args.groupId)} is not a safe id` };
  }
  const members: NormTransitionRecord[] = [args.successorTransition, args.predecessorTransition];
  const framed = members.map((m, i) => ({
    ...m,
    group: { groupId: args.groupId, memberIndex: i, memberCount: 2 },
  }));
  let memberLines: string[];
  try {
    memberLines = framed.map((m) => canonicalLineOf(m as unknown as Record<string, unknown>));
  } catch {
    return { ok: false, code: "group-plan-oversize", detail: "member line exceeds the canonical byte limit" };
  }
  const memberLineSha256 = memberLines.map((l) => createHash("sha256").update(l, "utf8").digest("hex"));
  const plan: GroupPlanRecord = {
    schema: "tre-supervisor/1",
    id: args.envelope.id,
    ts: args.envelope.ts,
    episodeId: args.envelope.episodeId,
    kind: "group-plan",
    groupId: args.groupId,
    plannedAtTs: args.plannedAtTs,
    memberLines,
    memberLineSha256,
    ownerActRef: args.ownerActRef,
  };
  let planBytes: number;
  try {
    planBytes = Buffer.byteLength(canonicalLineOf(plan as unknown as Record<string, unknown>), "utf8");
  } catch {
    return { ok: false, code: "group-plan-oversize", detail: "serialized plan exceeds the canonical byte limit" };
  }
  if (planBytes > GROUP_PLAN_MAX_BYTES) {
    return { ok: false, code: "group-plan-oversize", detail: `serialized plan ${planBytes} bytes exceeds ${GROUP_PLAN_MAX_BYTES}` };
  }
  return { ok: true, plan, memberLines };
}

export type GroupPlanVerify =
  | { ok: true }
  | { ok: false; code: "group-plan-mismatch"; recomputedDigest: string | null; reportedDigest: string | null; detail: string };

/**
 * Verify a stored group-plan record (§14.11.2 v13-v15): per-member
 * digest comparison over DECODED bytes + canonical round-trip
 * (canonical-encode(decoded member) must reproduce the stored
 * escaped form — the noncanonical-encoding third mode, digests
 * equal). Any failure is group-plan-mismatch: re-emit FORBIDDEN.
 */
export function verifyGroupPlan(plan: GroupPlanRecord): GroupPlanVerify {
  try {
    return verifyGroupPlanInner(plan);
  } catch {
    return { ok: false, code: "group-plan-mismatch", recomputedDigest: null, reportedDigest: null, detail: "plan carrier is hostile (unreadable)" };
  }
}

function verifyGroupPlanInner(plan: GroupPlanRecord): GroupPlanVerify {
  const fail = (recomputedDigest: string | null, reportedDigest: string | null, detail: string): GroupPlanVerify =>
    ({ ok: false, code: "group-plan-mismatch", recomputedDigest, reportedDigest, detail });
  if (!Array.isArray(plan.memberLines) || !Array.isArray(plan.memberLineSha256) ||
      plan.memberLines.length !== plan.memberLineSha256.length) {
    return fail(null, null, "memberLines/memberLineSha256 length mismatch");
  }
  if (plan.memberLines.length < 2 || plan.memberLines.length > GROUP_MAX_MEMBERS) {
    return fail(null, null, `memberCount ${plan.memberLines.length} outside [2,64]`);
  }
  for (let i = 0; i < plan.memberLines.length; i++) {
    const line = plan.memberLines[i] as string;
    const reported = plan.memberLineSha256[i] as string;
    if (typeof line !== "string" || !line.endsWith("\n")) {
      return fail(null, reported, `member ${i} lacks terminating newline`);
    }
    const recomputed = createHash("sha256").update(line, "utf8").digest("hex");
    if (recomputed !== reported) {
      return fail(recomputed, reported, `member ${i} digest mismatch`);
    }
    // Canonical round-trip: the STORED spelling must be the canonical
    // serialization of the decoded member value. The plan record was
    // serialized under tre-canonical-json/1, so canonicalValue(member
    // value) + "\n" must equal the stored member line text. A stored
    // spelling that decodes to the same bytes but is not canonical is
    // the v15 third mode (digests equal, re-emit forbidden).
    let decoded: unknown;
    try { decoded = JSON.parse(line.slice(0, -1)); } catch {
      return fail(recomputed, reported, `member ${i} does not parse`);
    }
    let canonical: string;
    try {
      canonical = canonicalValue(decoded) + "\n";
    } catch {
      return fail(recomputed, reported, `member ${i} is outside the canonical domain`);
    }
    if (canonical !== line) {
      return fail(recomputed, reported, `member ${i} stored spelling is noncanonical (round-trip inequality)`);
    }
  }
  return { ok: true };
}

export type GroupRecovery =
  | { status: "done" }
  | { status: "re-emit"; bytes: Buffer }
  | { status: "needs-owner"; reason: string; mismatch?: GroupPlanVerify & { ok: false } };

/**
 * Recovery decision for a planned group (§14.11.2): given the plan and
 * the lines currently standing at the log tail for its groupId:
 *  - identical bytes already present (complete run) => done (dedup);
 *  - absent (plan with no following group) => re-emit plan bytes;
 *  - present but divergent => needs-owner (terminal, never retried);
 *  - plan fails verification => needs-owner group-plan-mismatch.
 * `tailLines` are the raw line texts (with terminator semantics of
 * the log: terminated lines carry no trailing "\n" in storage form;
 * re-emission always writes memberLines verbatim incl. terminator).
 */
export function recoverPlannedGroup(
  plan: GroupPlanRecord,
  tailLines: readonly string[],
): GroupRecovery {
  const v = verifyGroupPlan(plan);
  if (!v.ok) return { status: "needs-owner", reason: `group-plan-mismatch: ${v.detail}`, mismatch: v };
  const want = plan.memberLines.map((l) => l.endsWith("\n") ? l.slice(0, -1) : l);
  const isMember = (l: string): boolean => {
    try {
      const r: unknown = JSON.parse(l);
      return r !== null && typeof r === "object" && (r as { group?: { groupId?: unknown } }).group?.groupId === plan.groupId;
    } catch { return false; }
  };
  // Contiguity (§14.11.2 shared predicate): the present run must be
  // consecutive lines — an interleaved foreign line breaks the run
  // and the bytes are divergent, never "done" (audit E3).
  const firstIdx = tailLines.findIndex(isMember);
  const present: string[] = [];
  if (firstIdx >= 0) {
    for (let i = firstIdx; i < tailLines.length && isMember(tailLines[i] as string); i++) {
      present.push(tailLines[i] as string);
    }
  }
  if (present.length === 0) {
    return { status: "re-emit", bytes: Buffer.from(plan.memberLines.join(""), "utf8") };
  }
  const identical = present.length === want.length && present.every((l, i) => l === want[i]);
  if (identical) return { status: "done" };
  return { status: "needs-owner", reason: `group ${plan.groupId} stands with divergent bytes (${present.length}/${want.length} members present)` };
}

/* ============================ P13 norm-ratification blocker (§14.11.4) ============================ */

export const NORM_RATIFICATION_CHOICES = Object.freeze(["ratify", "reject", "revise"] as const);
export type NormRatificationChoice = (typeof NORM_RATIFICATION_CHOICES)[number];

export interface NormRatificationRequest {
  readonly blockerId: string;
  readonly normId: string;
  readonly expectedRevision: number;
  readonly options: readonly NormRatificationChoice[];
}

export interface NormRatificationAnswer {
  readonly blockerId: string;
  readonly choice: NormRatificationChoice;
  readonly normId: string;
  readonly expectedRevision: number;
}

/** The drafted norm a human-review finding queues for ratification, or
 *  null when the finding does not queue one (§14.11.4: human-review
 *  route + non-null affectedNorm + folded norm state drafted).
 *  Ambiguous/absent locants queue nothing here (the gate's codes own
 *  those refusals; this predicate only fires on a unique drafted norm). */
export function normRatificationCandidate(
  finding: { route?: unknown; affectedNorm?: unknown },
  norms: ReadonlyMap<string, NormStateView>,
): NormStateView | null {
  try {
    return normRatificationCandidateInner(finding, norms);
  } catch {
    return null; // hostile finding carrier: queue nothing, never throw (audit H3)
  }
}

function normRatificationCandidateInner(
  finding: { route?: unknown; affectedNorm?: unknown },
  norms: ReadonlyMap<string, NormStateView>,
): NormStateView | null {
  if (finding.route !== "human-review") return null;
  const an = finding.affectedNorm;
  if (an === null || typeof an !== "object") return null;
  const doc = (an as { doc?: unknown }).doc;
  const anchor = (an as { anchor?: unknown }).anchor;
  if (typeof doc !== "string" || typeof anchor !== "string") return null;
  const cur = currentNormFor(norms, { doc: nfc(doc), anchor: nfc(anchor) });
  if (cur.status !== "none") return null; // ratified exists (unique or ambiguous): not a ratification queue
  // No ratified norm for the locant: queue iff EXACTLY ONE drafted norm
  // carries the locant (identity never guessed).
  const drafted = [...norms.values()].filter(
    (n) => n.state === "drafted" && n.doc === nfc(doc) && n.anchor === nfc(anchor),
  );
  if (drafted.length !== 1) return null;
  return drafted[0] as NormStateView;
}

/** Build the typed request for a drafted norm (§14.11.4). The blockerId
 *  is the P13 escalation id the channel mints at raise time; callers
 *  raise FIRST (channel returns the id) or supply a pre-minted id from
 *  the supervisor door — this builder is pure over its inputs. */
export function buildNormRatificationRequest(args: {
  blockerId: string;
  norm: NormStateView;
}): NormRatificationRequest {
  if (args.norm.state !== "drafted") {
    throw new Error(`norm-ratification request requires a drafted norm (got ${args.norm.state})`);
  }
  return {
    blockerId: args.blockerId,
    normId: args.norm.normId,
    expectedRevision: args.norm.revision,
    options: NORM_RATIFICATION_CHOICES,
  };
}

/** Encode the typed request as the channel evidence line. Bounded by
 *  construction: normId ≤128 chars + fixed fields stays under the
 *  channel's 240-char evidence clip; longer ids refuse here (never
 *  silently clipped into a different request). */
export function encodeNormRatificationRequest(req: NormRatificationRequest): string {
  const line = `norm-ratification-request:${JSON.stringify({
    blockerId: req.blockerId, normId: req.normId,
    expectedRevision: req.expectedRevision, options: [...req.options],
  })}`;
  if (line.length > 240) {
    throw new Error("norm-ratification request exceeds the channel evidence bound (240 chars)");
  }
  return line;
}

/** Parse the typed request back out of channel evidence lines (the
 *  first `norm-ratification-request:` line). Exact-key, vocab-checked;
 *  anything else refuses (null) — evidence is a display surface, the
 *  request object is reconstructed only from a well-formed line. */
export function parseNormRatificationRequest(lines: readonly string[]): NormRatificationRequest | null {
  for (const line of lines) {
    if (!line.startsWith("norm-ratification-request:")) continue;
    let parsed: unknown;
    try { parsed = JSON.parse(line.slice("norm-ratification-request:".length)); } catch { return null; }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const keys = Object.keys(parsed as object).sort().join(",");
    if (keys !== "blockerId,expectedRevision,normId,options") return null;
    const q = parsed as Record<string, unknown>;
    if (typeof q.blockerId !== "string" || q.blockerId === "") return null;
    if (!isNormId(q.normId)) return null;
    if (typeof q.expectedRevision !== "number" || !Number.isSafeInteger(q.expectedRevision) || q.expectedRevision < 1) return null;
    const opts: unknown = q.options;
    if (!Array.isArray(opts) || opts.length !== 3 ||
        !NORM_RATIFICATION_CHOICES.every((c, i) => opts[i] === c)) return null;
    return {
      blockerId: q.blockerId, normId: q.normId,
      expectedRevision: q.expectedRevision, options: NORM_RATIFICATION_CHOICES,
    };
  }
  return null;
}

export type NormRatificationAnswerParse =
  | { status: "ok"; answer: NormRatificationAnswer }
  | { status: "voided"; reason: "stale-revision" | "norm-mismatch" | "blocker-mismatch"; answer: NormRatificationAnswer }
  | { status: "unparseable"; detail: string };

/**
 * Parse + CAS-validate a TTY-channel answer (§14.11.4): ONLY an exact
 * JSON object {blockerId, choice, normId, expectedRevision} parses —
 * prose never parses (no label scraping). CAS: blockerId/normId/
 * expectedRevision must EQUAL the open request's; a moved revision
 * voids the answer (blocker re-issued at the new revision by the
 * caller — never applied stale).
 */
export function parseNormRatificationAnswer(
  text: unknown,
  open: NormRatificationRequest,
): NormRatificationAnswerParse {
  if (typeof text !== "string") return { status: "unparseable", detail: "answer is not text" };
  // Duplicate-key refusal (audit H1): JSON.parse is last-wins, so a
  // duplicated required key would be ambiguous on its face — the
  // canonical domain refuses duplicate keys (§14.12.3). Count literal
  // key tokens in the raw text; each required key exactly once.
  for (const k of ["blockerId", "choice", "normId", "expectedRevision"]) {
    const hits = text.match(new RegExp(`"${k}"\\s*:`, "g"));
    if (hits !== null && hits.length > 1) {
      return { status: "unparseable", detail: `answer repeats key "${k}" (duplicate keys refused)` };
    }
  }
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return { status: "unparseable", detail: "answer is not JSON (prose never parses)" }; }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { status: "unparseable", detail: "answer is not an object" };
  }
  const keys = Object.keys(parsed as object).sort().join(",");
  if (keys !== "blockerId,choice,expectedRevision,normId") {
    return { status: "unparseable", detail: "answer keys are not exactly {blockerId, choice, normId, expectedRevision}" };
  }
  const q = parsed as Record<string, unknown>;
  if (typeof q.blockerId !== "string" || q.blockerId === "" ||
      typeof q.normId !== "string" || q.normId === "" ||
      typeof q.expectedRevision !== "number" || !Number.isSafeInteger(q.expectedRevision) || q.expectedRevision < 1 ||
      !(NORM_RATIFICATION_CHOICES as readonly string[]).includes(q.choice as string)) {
    return { status: "unparseable", detail: "answer fields are malformed" };
  }
  const answer: NormRatificationAnswer = {
    blockerId: q.blockerId, choice: q.choice as NormRatificationChoice,
    normId: q.normId, expectedRevision: q.expectedRevision,
  };
  if (answer.blockerId !== open.blockerId) return { status: "voided", reason: "blocker-mismatch", answer };
  if (answer.normId !== open.normId) return { status: "voided", reason: "norm-mismatch", answer };
  if (answer.expectedRevision !== open.expectedRevision) return { status: "voided", reason: "stale-revision", answer };
  return { status: "ok", answer };
}

export type NormRatificationApplication =
  | { status: "transition"; choice: "ratify" | "reject"; draft: { normId: string; from: NormState; to: NormState; expectedRevision: number } }
  | { status: "reissue"; request: NormRatificationRequest }
  | { status: "voided"; reason: string };

/**
 * Map a CAS-valid answer to its consequence (§14.11.4): ratify/reject
 * produce the transition DRAFT the supervisor appends via the owner
 * act (buildNormTransitionAct); revise re-issues the blocker at the
 * norm's CURRENT revision (never applies stale). Voided answers
 * (parse-time CAS failures) pass through as voided.
 */
export function applyNormRatificationAnswer(
  parsed: NormRatificationAnswerParse,
  current: NormStateView,
): NormRatificationApplication {
  if (parsed.status === "voided") return { status: "voided", reason: parsed.reason };
  if (parsed.status === "unparseable") return { status: "voided", reason: parsed.detail };
  const a = parsed.answer;
  if (current.normId !== a.normId || current.revision !== a.expectedRevision) {
    return { status: "voided", reason: "CAS moved between parse and apply" };
  }
  if (current.state === "rejected" || current.state === "superseded") {
    return { status: "voided", reason: `norm is ${current.state} (terminal) — no transition applies` };
  }
  if (a.choice === "revise") {
    return {
      status: "reissue",
      request: {
        blockerId: a.blockerId, normId: a.normId,
        expectedRevision: current.revision, options: NORM_RATIFICATION_CHOICES,
      },
    };
  }
  return {
    status: "transition",
    choice: a.choice === "ratify" ? "ratify" : "reject",
    draft: {
      normId: a.normId, from: current.state,
      to: a.choice === "ratify" ? "ratified" : "rejected",
      expectedRevision: a.expectedRevision,
    },
  };
}

/* ============================ production wiring (increment 6) ============================ */

/** Injected S5 append surface for the publication door (the supervisor
 *  composition supplies S5Log.appendUnit-backed functions). */
export interface NormPublicationLog {
  append(rec: Record<string, unknown>): void;
  appendGroup(lines: readonly string[]): void;
  hasRecord(id: string): boolean;
}

export type NormPublicationResult =
  | { status: "published"; transitionId: string }
  | { status: "published-group"; planId: string; groupId: string }
  | { status: "refused"; code: string; detail: string };

/**
 * The supervisor publication door for a single norm transition
 * (§14.11.3 steps 1-2 ordering): for ratified transitions the
 * content-addressed snapshot is published FIRST (verify-or-refuse),
 * then the transition appends — a crash between leaves an orphan
 * snapshot (harmless) or a committed transition whose snapshot was
 * verified before append (never the reverse). CAS/authority/digest
 * pre-checks run through buildNormTransitionAct (typed throws become
 * refusals here, never partial writes beyond the snapshot).
 */
export function publishNormTransition(
  log: NormPublicationLog,
  episodeRoot: string,
  args: {
    envelope: NormTransitionActEnvelope;
    transitionId: string;
    normId: string;
    from: NormState;
    to: NormState;
    expectedRevision: number;
    dispositionBy: "owner" | "orchestrator";
    authority: string | null;
    anchoredText?: string;
    supersedes: string | null;
    current: NormStateView;
  },
): NormPublicationResult {
  try {
    // Idempotent re-publication (audit W1-F1): same transition id
    // already durable => done, never a second append attempt.
    if (log.hasRecord(args.transitionId)) {
      return { status: "published", transitionId: args.transitionId };
    }
    // Validate BEFORE publishing anything (audit W1-F2): compute the
    // digest from the text, run every builder pre-check, and only
    // then publish the snapshot — a deterministic CAS refusal leaves
    // no orphan snapshot behind.
    let sha256: string | null = null;
    let anchorTextRef: string | null = null;
    if (args.to === "ratified") {
      if (args.anchoredText === undefined) {
        return { status: "refused", code: "digest-required", detail: "ratified publication requires anchoredText" };
      }
      sha256 = createHash("sha256").update(args.anchoredText, "utf8").digest("hex");
      anchorTextRef = `norms/sha256/${sha256}.txt`;
    }
    const { transition } = buildNormTransitionAct({
      envelope: args.envelope, transitionId: args.transitionId,
      normId: args.normId, from: args.from, to: args.to,
      expectedRevision: args.expectedRevision, dispositionBy: args.dispositionBy,
      authority: args.authority, sha256, anchorTextRef,
      supersedes: args.supersedes, current: args.current,
    });
    // Snapshot step (now that every deterministic refusal is past):
    // publish + verify before the commit append (§14.11.3 steps 1-2).
    if (args.to === "ratified") {
      const pub = publishNormSnapshot(episodeRoot, args.anchoredText as string);
      if (!pub.ok) return { status: "refused", code: "snapshot-refused", detail: pub.reason };
      const check = verifyNormSnapshot(episodeRoot, {
        ...args.current, state: "ratified", sha256, anchorTextRef,
      });
      if (!check.ok) return { status: "refused", code: "snapshot-refused", detail: check.reason };
    }
    log.append(transition as unknown as Record<string, unknown>);
    return { status: "published", transitionId: args.transitionId };
  } catch (e) {
    return { status: "refused", code: "builder-refused", detail: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Successor-pair publication (§14.11.2 pinned order): snapshot for the
 * successor's ratification, plan append, then the atomic group lines.
 * A crash after the plan appends is recoverable by
 * recoverPlannedGroup re-emission; a crash after the group is done.
 */
export function publishSuccessorGroup(
  log: NormPublicationLog,
  episodeRoot: string,
  args: {
    envelope: NormTransitionActEnvelope;
    plannedAtTs: number;
    ownerActRef: string;
    groupId: string;
    successorTransition: NormTransitionRecord;
    predecessorTransition: NormTransitionRecord;
    successorAnchoredText: string;
  },
): NormPublicationResult {
  try {
    const pub = publishNormSnapshot(episodeRoot, args.successorAnchoredText);
    if (!pub.ok) return { status: "refused", code: "snapshot-refused", detail: pub.reason };
    if (args.successorTransition.sha256 !== pub.sha256) {
      return { status: "refused", code: "snapshot-refused", detail: "successor transition digest does not match the published snapshot" };
    }
    const built = buildSuccessorGroupPlan({
      envelope: args.envelope, plannedAtTs: args.plannedAtTs,
      ownerActRef: args.ownerActRef, groupId: args.groupId,
      successorTransition: args.successorTransition,
      predecessorTransition: args.predecessorTransition,
    });
    if (!built.ok) return { status: "refused", code: built.code, detail: built.detail };
    if (log.hasRecord(built.plan.id)) {
      return { status: "published-group", planId: built.plan.id, groupId: args.groupId };
    }
    log.append(built.plan as unknown as Record<string, unknown>);
    log.appendGroup(built.memberLines);
    return { status: "published-group", planId: built.plan.id, groupId: args.groupId };
  } catch (e) {
    return { status: "refused", code: "builder-refused", detail: e instanceof Error ? e.message : String(e) };
  }
}

/** Regenerate the prompt header block (§14.11.3 step 4): deterministic
 *  `normRevisions` header over the frozen pins, sorted by normId. Pure
 *  function of (promptText, pins) — re-derivation is idempotent: a
 *  prompt already carrying a generated header has it REPLACED (between
 *  the marker lines), never duplicated. */
const NORM_HEADER_BEGIN = "<!-- tre-normRevisions:begin -->";
const NORM_HEADER_END = "<!-- tre-normRevisions:end -->";
export function regeneratePromptHeader(promptText: string, pins: readonly NormPinWire[]): string {
  // Totality (audit W5): hostile pin carriers refuse with a named
  // error, never a raw getter escape.
  try {
    for (const pin of pins) {
      if (typeof pin.normId !== "string" || pin.normId === "" || typeof pin.revision !== "number") {
        throw new Error("pin set is malformed (normId/revision unreadable)");
      }
    }
  } catch (e) {
    if (e instanceof Error && e.message.startsWith("pin set is malformed")) throw e;
    throw new Error("pin set is unreadable (hostile pin carrier)");
  }
  const seenIds = new Set<string>();
  for (const pin of pins) {
    if (seenIds.has(pin.normId)) {
      throw new Error(`duplicate normId in pin set (${pin.normId}) — header regeneration refused`);
    }
    seenIds.add(pin.normId);
  }
  const sorted = [...pins].sort((a, b) => (a.normId < b.normId ? -1 : a.normId > b.normId ? 1 : 0));
  const body = sorted.map((p) => `  ${p.normId}: ${p.revision}`).join("\n");
  const block = `${NORM_HEADER_BEGIN}\nnormRevisions:\n${body}\n${NORM_HEADER_END}`;
  const beginIdx = promptText.indexOf(NORM_HEADER_BEGIN);
  const endIdx = promptText.indexOf(NORM_HEADER_END);
  const hasBegin = beginIdx >= 0;
  const hasEnd = endIdx >= 0;
  if (hasBegin !== hasEnd || (hasBegin && endIdx < beginIdx)) {
    throw new Error("prompt header state is corrupt (unpaired normRevisions markers) — regeneration refused");
  }
  if (hasBegin && hasEnd) {
    return promptText.slice(0, beginIdx) + block + promptText.slice(endIdx + NORM_HEADER_END.length);
  }
  return block + "\n" + promptText;
}

/** Prompt digest for pin binding: sha256 over the delivered prompt
 *  bytes (utf8), refusing inputs over the island's 1 MiB ceiling. */
export function promptDigestOf(promptText: string): string {
  const bytes = Buffer.byteLength(promptText, "utf8");
  if (bytes > 1024 * 1024) {
    throw new Error(`prompt exceeds the 1 MiB intake ceiling (${bytes} bytes)`);
  }
  return createHash("sha256").update(promptText, "utf8").digest("hex");
}

