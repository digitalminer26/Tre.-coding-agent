/**
 * G3-1 — durable convergence policy store (§14.12.3) + round-kind
 * derivation (§14.12.4 rec 1).
 *
 * Policy is OWNER authority stored durably: the full canonical policy
 * document is published exclusive-create BEFORE its `policy-revision`
 * record appends (write-temp -> fsync(temp) -> link-exclusive ->
 * fsync(dir) -> append revision -> fsync(log) via the injected append
 * door). Graph policy is DESIRED input to an authorized publication —
 * never replay authority: evaluators resolve the revision effective
 * at a log position and verify the stored bytes' digest.
 *
 * Round-kind derivation is a pure function over INJECTED identity +
 * content evidence (the fs protocol that produces that evidence with
 * held descriptors is G3-4): alias test FIRST (byte-copy of a listed
 * contract at a non-matching inode refuses the open), membership by
 * inode identity alone (normalization is validation/intake only,
 * never a membership test), unavailable evidence refuses.
 */
import { constants, fstatSync, lstatSync, readSync } from "node:fs";
import { createHash } from "node:crypto";
import { closeSync, fsyncSync, linkSync, mkdirSync, openSync, unlinkSync, writeSync } from "node:fs";
import path from "node:path";
import { canonicalValue, canonicalize, isCanonical, CanonError } from "../partition/canon.js";
import type { PolicyRevisionRecord, RoundKind } from "./records.js";

export const POLICY_CANONICALIZER = "tre-canonical-json/1" as const;

/** Desired-state convergence policy (the episode graph's
 *  `policy.convergence` shape; the durable document published
 *  through the store — desired input only, never replay authority). */
export interface ConvergencePolicy {
  readonly cleanRoundsRequired: number;
  readonly cleanRoundsRequiredProseContract: number;
  readonly minDistinctAuditorFamilies: number;
  readonly families: Readonly<Record<string, string>>;
  readonly contractTextPaths: readonly string[];
  readonly opinionBlockers: "owner-only";
}

function ownData(o: object, k: string): unknown {
  const d = Object.getOwnPropertyDescriptor(o, k);
  if (d === undefined || !("value" in d)) return undefined;
  return d.value;
}

export function validateConvergencePolicy(p: unknown): { ok: true; policy: ConvergencePolicy } | { ok: false; fails: string[] } {
  const fails: string[] = [];
  // isArray on a revoked proxy THROWS — guard before any carrier probe.
  try { if (p === null || typeof p !== "object" || Array.isArray(p)) return { ok: false, fails: ["policy-shape"] }; }
  catch { return { ok: false, fails: ["policy-shape"] }; }
  const src = p as Record<string, unknown>;
  // Hostile-carrier discipline (mirrors records.ts validateOriginRefShape /
  // norms.ts ownData): read ONLY enumerable DATA descriptors — getters
  // refuse (never invoked), revoked proxies fail closed via try, and
  // non-string own keys / inherited smuggles cannot become policy by
  // prototype. Materialize a plain snapshot first; validate the snapshot.
  let q: Record<string, unknown>;
  try {
    const keys = Reflect.ownKeys(src);
    if (keys.some((k) => typeof k !== "string")) return { ok: false, fails: ["policy-shape"] };
    q = {};
    for (const k of keys as string[]) {
      const d = Object.getOwnPropertyDescriptor(src, k);
      if (d === undefined || !d.enumerable || !("value" in d)) return { ok: false, fails: ["policy-shape"] };
      q[k] = d.value;
    }
  } catch { return { ok: false, fails: ["policy-shape"] }; }
  // families snapshot similarly (getters refuse)
  try {
    const famRaw = ownData(q, "families");
    if (famRaw !== null && typeof famRaw === "object" && !Array.isArray(famRaw)) {
      const fk = Reflect.ownKeys(famRaw as object);
      if (fk.some((k) => typeof k !== "string")) return { ok: false, fails: ["policy-shape"] };
      const famSnap: Record<string, unknown> = {};
      for (const k of fk as string[]) {
        const d = Object.getOwnPropertyDescriptor(famRaw as object, k);
        if (d === undefined || !d.enumerable || !("value" in d)) return { ok: false, fails: ["policy-shape"] };
        famSnap[k] = d.value;
      }
      q.families = famSnap;
    }
  } catch { return { ok: false, fails: ["policy-shape"] }; }
  // U4 CLOSED SHAPE: exactly the six ConvergencePolicy members —
  // an extra own key (incl. a circular self-key) refuses; the
  // snapshot above would otherwise silently DROP it and publish a
  // policy the caller never described.
  const POLICY_KEYS = ["cleanRoundsRequired", "cleanRoundsRequiredProseContract", "minDistinctAuditorFamilies", "families", "contractTextPaths", "opinionBlockers"];
  for (const k of Object.keys(q)) if (!POLICY_KEYS.includes(k)) fails.push(`extra-key:${k}`);
  for (const k of POLICY_KEYS) if (!Object.hasOwn(q, k)) fails.push(`missing-key:${k}`);
  const posInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 1;
  if (!posInt(q.cleanRoundsRequired)) fails.push("cleanRoundsRequired");
  if (!posInt(q.cleanRoundsRequiredProseContract)) fails.push("cleanRoundsRequiredProseContract");
  if (!posInt(q.minDistinctAuditorFamilies)) fails.push("minDistinctAuditorFamilies");
  if (typeof q.cleanRoundsRequiredProseContract === "number" && typeof q.cleanRoundsRequired === "number" &&
      q.cleanRoundsRequiredProseContract < q.cleanRoundsRequired) {
    fails.push("cleanRoundsRequiredProseContract<cleanRoundsRequired");
  }
  const fam = q.families;
  if (fam === null || typeof fam !== "object" || Array.isArray(fam)) {
    fails.push("families");
  } else {
    for (const [k, v] of Object.entries(fam as Record<string, unknown>)) {
      if (k === "" || typeof v !== "string" || v === "") fails.push(`families.${k}`);
    }
  }
  const paths = q.contractTextPaths;
  // U4: a hostile array (proxy/accessor elements) refuses — elements
  // are read as own-data indices only; length must be a plain count.
  let pathsOk = true; let pathsSnap: string[] = [];
  try {
    if (!Array.isArray(paths) || paths.length === 0) pathsOk = false;
    else {
      for (let i = 0; i < paths.length; i++) {
        const d = Object.getOwnPropertyDescriptor(paths, String(i));
        if (d === undefined || !d.enumerable || !("value" in d) || typeof d.value !== "string" || normalizeContractPath(d.value) === null) { pathsOk = false; break; }
        pathsSnap.push(d.value as string);
      }
    }
  } catch { pathsOk = false; }
  if (!pathsOk) fails.push("contractTextPaths");
  if (q.opinionBlockers !== "owner-only") fails.push("opinionBlockers");
  if (fails.length > 0) return { ok: false, fails };
  return {
    ok: true,
    policy: {
      cleanRoundsRequired: q.cleanRoundsRequired as number,
      cleanRoundsRequiredProseContract: q.cleanRoundsRequiredProseContract as number,
      minDistinctAuditorFamilies: q.minDistinctAuditorFamilies as number,
      families: { ...(fam as Record<string, string>) },
      contractTextPaths: pathsSnap,
      opinionBlockers: "owner-only",
    },
  };
}

/** Canonical path normalization (§14.12.4 rec 1): repo-relative,
 *  forward-slash, no leading ./, no trailing /, no .. segment, NFC.
 *  Returns null when the path fails normalization (refuse the open —
 *  normalization is validation/intake only, never membership). */
export function normalizeContractPath(p: unknown): string | null {
  if (typeof p !== "string" || p === "") return null;
  if (p.includes("\\")) return null;
  const nfc = p.normalize("NFC");
  if (nfc.startsWith("./") || nfc.startsWith("/") || nfc.endsWith("/")) return null;
  const segs = nfc.split("/");
  if (segs.some((s) => s === ".." || s === "." || s === "")) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(nfc)) return null;
  return nfc;
}

/** Canonical policy bytes (tre-canonical-json/1) + digest. The digest
 *  on the revision record is sha256 over these exact bytes. */
export function canonicalPolicyBytes(policy: ConvergencePolicy): { bytes: Buffer; digestHex: string } {
  const text = canonicalValue(policy as unknown as Record<string, unknown>);
  const bytes = Buffer.from(text, "utf8");
  return { bytes, digestHex: createHash("sha256").update(bytes).digest("hex") };
}

export function policyBlobPath(episodeRoot: string, digestHex: string): string {
  if (!/^[0-9a-f]{64}$/.test(digestHex)) throw new Error(`policy blob digest is not 64-char lowercase hex: ${digestHex}`);
  return path.join(episodeRoot, "policies", `${digestHex}.json`);
}

// Durable append helpers (mirror receipts.ts spool discipline order).
let tmpSeq = 0;
// U1 audit fix (G3-1 U1 / receipts): content-addressed entries are read
// ONLY as O_NOFOLLOW regular files — a symlink (final or raced) is
// corruption/integrity-fault territory, never followed (contract
// snapshot-store rule generalized: non-regular entry is never
// followed, never overwritten). Hard links to identical bytes remain
// regular files and are accepted (inode content is what verifies).
/** Contract canonical cap (§14.12.3: max canonical bytes 1 MiB;
 *  policyRef blobs count against it). A larger stored blob can never
 *  be a conforming policy — reads refuse past cap+1 without
 *  materializing the whole file (U7). */
export const POLICY_BLOB_MAX_BYTES = 1024 * 1024;
function readRegularNoFollow(p: string, maxBytes: number = POLICY_BLOB_MAX_BYTES): Buffer | null {
  let fd: number;
  try { fd = openSync(p, constants.O_RDONLY | constants.O_NOFOLLOW); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; }
  try {
    const info = fstatSync(fd);
    if (!info.isFile()) throw new Error(`content-addressed entry is not a regular file: ${p}`);
    if (info.size > maxBytes) throw new Error(`content-addressed entry exceeds ${maxBytes}-byte cap (${info.size} bytes): ${p}`);
    const chunks: Buffer[] = []; const buf = Buffer.alloc(64 * 1024); let total = 0;
    for (;;) { const n = readSync(fd, buf, 0, buf.length, null); if (n <= 0) break; total += n; if (total > maxBytes) throw new Error(`content-addressed entry exceeds ${maxBytes}-byte cap while reading (growing file): ${p}`); chunks.push(Buffer.from(buf.subarray(0, n))); }
    return Buffer.concat(chunks);
  } finally { closeSync(fd); }
}
/** F3 store-dir guard: the content-addressed subdirectory must be a
 *  REAL directory owned by this store — a symlink there (or a
 *  symlinked episode root component we can see) escapes the episode
 *  root on both write and resolve. Refuses when the subdir exists as
 *  a symlink or non-directory; creates it otherwise. */
function ensureStoreDir(episodeRoot: string, sub: string): string {
  const dir = path.join(episodeRoot, sub);
  let st: ReturnType<typeof lstatSync> | null = null;
  try { st = lstatSync(dir); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
  if (st !== null) {
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new Error(`store subdirectory ${sub} is ${st.isSymbolicLink() ? "a symlink" : "not a directory"} — integrity fault, never followed`);
    }
    return dir;
  }
  mkdirSync(dir, { recursive: true });
  const st2 = lstatSync(dir);
  if (st2.isSymbolicLink() || !st2.isDirectory()) throw new Error(`store subdirectory ${sub} raced to a non-directory — integrity fault`);
  return dir;
}
function publishPolicyBlob(episodeRoot: string, digestHex: string, bytes: Buffer): void {
  const dir = ensureStoreDir(episodeRoot, "policies");
  const finalPath = policyBlobPath(episodeRoot, digestHex);
  const existing = readRegularNoFollow(finalPath); // U1: symlink/non-regular THROWS (never followed)
  if (existing !== null) {
    if (!existing.equals(bytes)) {
      throw new Error(`policy blob ${digestHex} exists with divergent bytes — corruption, never overwritten`);
    }
    return; // idempotent reuse (identical content already durable)
  }
  const tmpPath = path.join(dir, `.tmp-${process.pid}-${++tmpSeq}-${digestHex.slice(0, 12)}`);
  const fd = openSync(tmpPath, "wx");
  try {
    let off = 0;
    while (off < bytes.length) {
      const n = writeSync(fd, bytes, off, bytes.length - off);
      if (n <= 0) throw new Error("policy blob write made zero progress");
      off += n;
    }
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    linkSync(tmpPath, finalPath);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    const raced = readRegularNoFollow(finalPath);
    if (raced === null) throw new Error(`policy blob ${digestHex} vanished mid-publish (concurrent removal)`);
    if (!raced.equals(bytes)) throw new Error(`policy blob ${digestHex} raced with divergent bytes`);
  }
  try { unlinkSync(tmpPath); } catch { /* best-effort */ }
  const dfd = openSync(dir, "r");
  try { fsyncSync(dfd); } finally { closeSync(dfd); }
}

/** F2 snapshot: read named OWN-DATA fields of a caller carrier ONCE
 *  into a plain object. Accessors/revoked proxies yield undefined
 *  (validation then fails closed) — validation and use can never
 *  observe different values of one field. */
function snapshotFields(carrier: unknown, fields: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (carrier === null || carrier === undefined || typeof carrier !== "object") return out;
  for (const f of fields) {
    try { const d = Object.getOwnPropertyDescriptor(carrier as object, f); out[f] = d !== undefined && "value" in d ? d.value : undefined; }
    catch { out[f] = undefined; }
  }
  return out;
}

export interface PolicyRevisionInput {
  readonly id: string;
  readonly ts: number;
  readonly episodeId: string;
  readonly authority: string;
}

export type PolicyPublishResult =
  | { status: "published"; record: PolicyRevisionRecord }
  | { status: "refused"; code: "duplicate-revision" | "regressed-revision" | "invalid-policy" | "canonicalizer-mismatch" | "door-fault"; detail: string };

/**
 * Publish a policy revision (§14.12.3): validate -> canonical bytes ->
 * blob durable (exclusive-create) -> revision record append. Revisions
 * are strictly increasing per episode — duplicate/regressed refuse
 * BEFORE writing anything. The append door is injected (S5Log.append);
 * if it throws, the blob is an orphan (GC-eligible only when no
 * revision/boundary references it — retention rule in resolve).
 */
export function publishPolicyRevision(
  deps: {
    appendRevision(rec: PolicyRevisionRecord): void;
    existingRevisions(): readonly PolicyRevisionRecord[];
  },
  episodeRoot: string,
  policy: ConvergencePolicy,
  input: PolicyRevisionInput & { revision: number },
): PolicyPublishResult {
  const snap = snapshotFields(input, ["id", "ts", "episodeId", "authority", "revision"]);
  const inp = snap as unknown as PolicyRevisionInput & { revision: number };
  const checked = validateConvergencePolicy(policy);
  if (!checked.ok) return { status: "refused", code: "invalid-policy", detail: checked.fails.join(",") };
  if (!Number.isSafeInteger(inp.revision) || inp.revision < 1) {
    return { status: "refused", code: "invalid-policy", detail: "revision must be a positive integer" };
  }
  if (typeof inp.authority !== "string" || !inp.authority.startsWith("tty:") ||
      inp.authority.slice(4).trim() === "" ||
      inp.authority.includes("\n") || inp.authority.includes("\r")) {
    return { status: "refused", code: "invalid-policy", detail: "authority must be tty:<non-blank> single-line (§14.12.3 `authority:\"tty:…\"`, §14.10.3 R6)" };
  }
  if (typeof inp.id !== "string" || inp.id.trim() === "" ||
      typeof inp.episodeId !== "string" || inp.episodeId.trim() === "" ||
      !Number.isSafeInteger(inp.ts) || inp.ts < 0) {
    return { status: "refused", code: "invalid-policy", detail: "envelope id/episodeId must be non-blank strings, ts a non-negative safe integer" };
  }
  // U6: the standing-revision door is read ONCE into an own-data
  // snapshot inside a try — a throwing/hostile door refuses as
  // door-fault (never a raw throw, never a silent empty read that
  // would publish over a standing revision). The door contract is
  // FRESHNESS: existingRevisions must reflect the log tip at publish
  // time under the S5 writer lock; a stale door is a caller bug the
  // resolver still catches (duplicate prefix = malformed), but the
  // producer refuses first whenever it can see the conflict.
  let priorRevs: number[]; let priorEpisodes: string[] = [];
  try {
    const raw = deps.existingRevisions() as unknown;
    if (!Array.isArray(raw)) return { status: "refused", code: "door-fault", detail: "existingRevisions() did not return an array" };
    priorRevs = [];
    for (const prior of raw as unknown[]) {
      if (prior === null || typeof prior !== "object") return { status: "refused", code: "door-fault", detail: "existingRevisions() returned a non-record entry" };
      const d = Object.getOwnPropertyDescriptor(prior as object, "revision");
      if (d === undefined || !("value" in d) || typeof d.value !== "number" || !Number.isSafeInteger(d.value)) {
        return { status: "refused", code: "door-fault", detail: "existing revision record malformed (revision not own-data safe integer)" };
      }
      const epD = Object.getOwnPropertyDescriptor(prior as object, "episodeId");
      priorEpisodes.push(epD !== undefined && "value" in epD && typeof epD.value === "string" ? epD.value : "");
      priorRevs.push(d.value as number);
    }
  } catch (e) {
    return { status: "refused", code: "door-fault", detail: `existingRevisions() threw: ${e instanceof Error ? e.message.slice(0, 80) : "non-Error"}` };
  }
  // U7 episode binding: the durable store is PER-EPISODE — a standing
  // revision from another episode in the door snapshot means the
  // door/log pairing is wrong; refuse (never publish into a mixed log).
  for (const ep of priorEpisodes) {
    if (ep !== inp.episodeId) {
      return { status: "refused", code: "door-fault", detail: `standing revision episode ${JSON.stringify(ep)} != publish episode ${JSON.stringify(inp.episodeId)} — mixed-episode door refused` };
    }
  }
  for (const priorRev of priorRevs) {
    if (priorRev === inp.revision) {
      return { status: "refused", code: "duplicate-revision", detail: `revision ${inp.revision} already stands` };
    }
    if (priorRev > inp.revision) {
      return { status: "refused", code: "regressed-revision", detail: `revision ${inp.revision} <= standing ${priorRev}` };
    }
  }
  let bytes: Buffer; let digestHex: string;
  try { ({ bytes, digestHex } = canonicalPolicyBytes(checked.policy)); } catch (e) {
    if (e instanceof CanonError) return { status: "refused", code: "invalid-policy", detail: `canonicalization refused: ${e.code}` };
    throw e;
  }
  publishPolicyBlob(episodeRoot, digestHex, bytes);
  const record: PolicyRevisionRecord = {
    schema: "tre-supervisor/1",
    id: inp.id,
    ts: inp.ts,
    episodeId: inp.episodeId,
    kind: "policy-revision",
    revision: inp.revision,
    digest: `sha256:${digestHex}`,
    policyRef: `policies/${digestHex}.json`,
    canonicalizer: POLICY_CANONICALIZER,
    authority: inp.authority,
  };
  // Append failure PROPAGATES (never swallowed / never best-effort): a
  // thrown door leaves the blob an orphan (GC-eligible only when no
  // revision/boundary names its sha, §14.12.3) and the caller sees the
  // failure — a "published" result with no durable record is impossible.
  deps.appendRevision(record);
  return { status: "published", record };
}

export type PolicyResolution =
  | { status: "resolved"; revision: number; policy: ConvergencePolicy; revisionDigestHex: string }
  | { status: "missing-revision"; detail: string }
  | { status: "missing-blob"; detail: string }
  | { status: "digest-mismatch"; detail: string }
  | { status: "canonicalizer-mismatch"; detail: string }
  | { status: "none" };

/**
 * Resolve the policy effective at a log position (§14.12.3 selection):
 * the LAST policy-revision record at-or-before the position whose
 * digest verifies against the stored blob. Missing revision/blob,
 * digest mismatch, and canonicalizer mismatch are distinct fail-closed
 * outcomes (history-fault forms), never defaults.
 */
/**
 * Resolve a boundary's cited policy (revision + digest echo) inside a
 * prefix (§14.12.3: boundary policyDigest must resolve in prefix;
 * digest echo verified against the revision record it names).
 * Missing revision => missing-revision form; digest mismatch =>
 * digest-mismatch. Both are history-fault forms, never defaults.
 */
export function resolveBoundaryPolicy(
  episodeRoot: string,
  revisions: readonly PolicyRevisionRecord[],
  cited: { revision: number; digest: string },
  opts: { atIndex?: number; episodeId?: string } = {},
): PolicyResolution {
  const citedSnap = snapshotFields(cited, ["revision", "digest"]);
  const optsSnap = snapshotFields(opts, ["atIndex", "episodeId"]);
  const oAt = optsSnap.atIndex as number | undefined; const oEp = optsSnap.episodeId as string | undefined;
  const cRev = citedSnap.revision as number; const cDig = citedSnap.digest as string;
  const byRev = resolvePolicyAt(episodeRoot, revisions, { atIndex: oAt, revision: cRev, episodeId: oEp });
  if (byRev.status !== "resolved") return byRev;
  // SWEEP fix (completeness): the digest echo is checked against the
  // RESOLVED revision's digest (validated by resolvePolicyAt from its
  // own snapshot) — never by re-finding/re-reading the caller's live
  // array, which a hostile container could mutate between the two.
  if (typeof cDig !== "string") return { status: "digest-mismatch", detail: "cited digest malformed (non-data/hostile)" };
  const citedHex = cDig.startsWith("sha256:") ? cDig.slice(7) : cDig;
  const recHex = byRev.revisionDigestHex;
  if (!/^[0-9a-f]{64}$/.test(citedHex) || citedHex !== recHex) {
    return { status: "digest-mismatch", detail: "boundary policyDigest does not echo the revision record it cites" };
  }
  return byRev;
}

export function resolvePolicyAt(
  episodeRoot: string,
  revisions: readonly PolicyRevisionRecord[],
  opts: { atIndex?: number; revision?: number; episodeId?: string } = {},
): PolicyResolution {
  // U7 episode binding: when the caller names the episode (the store
  // is per-episode), every scoped revision must carry it — a
  // mixed-episode prefix is malformed history, never resolved across
  // episodes. Absent oEp2 preserves the legacy unbound read
  // (callers that hold a single-episode log list); new callers bind.
  const oSnap = snapshotFields(opts, ["atIndex", "revision", "episodeId"]);
  const oAt2 = oSnap.atIndex as number | undefined; const oRev = oSnap.revision as number | undefined; const oEp2 = oSnap.episodeId as string | undefined;
  if (oEp2 !== undefined && (typeof oEp2 !== "string" || oEp2 === "")) {
    return { status: "digest-mismatch", detail: "episodeId binding must be a non-empty string when given" };
  }
  // U2: a non-integer/NaN/negative atIndex is a caller bug — fail
  // closed explicitly instead of slice-coercing to a wrong prefix.
  if (oAt2 !== undefined && (!Number.isSafeInteger(oAt2) || oAt2 < 0)) {
    return { status: "digest-mismatch", detail: `atIndex must be a non-negative safe integer, got ${String(oAt2)}` };
  }
  if (oRev !== undefined && (!Number.isSafeInteger(oRev) || oRev < 1)) {
    return { status: "missing-revision", detail: `revision must be a positive safe integer, got ${String(oRev)}` };
  }
  // F3: snapshot the caller's array ONCE (own-data indices in a try)
  // — a mutated/hostile container cannot shrink/grow the prefix
  // mid-resolution or throw raw. Non-array/hostile => malformed.
  let revSnap: unknown[];
  try {
    if (!Array.isArray(revisions)) return { status: "digest-mismatch", detail: "revisions is not an array" };
    revSnap = [];
    for (let i = 0; i < revisions.length; i++) {
      const d = Object.getOwnPropertyDescriptor(revisions, String(i));
      if (d === undefined || !("value" in d)) return { status: "digest-mismatch", detail: `revisions[${i}] is not own-data (hostile container)` };
      revSnap.push(d.value);
    }
  } catch { return { status: "digest-mismatch", detail: "revisions container unreadable (hostile)" }; }
  const upto = oAt2 === undefined ? revSnap.length : Math.min(oAt2, revSnap.length);
  const scoped = revSnap.slice(0, upto) as PolicyRevisionRecord[];
  // U2 CONTRACT (§14.12.3: "revision numbers are strictly increasing
  // per episode (a duplicate or regressed revision => malformed,
  // refused)"): a prefix violating monotonicity is malformed history
  // — refuse in the digest-mismatch (history-fault) form rather than
  // silently selecting first/last. Read via own-data only; a hostile
  // revision field makes the whole prefix malformed (fail closed).
  const scopedRevs: number[] = [];
  {
    let prev = 0;
    for (const r of scoped) {
      let rev: unknown;
      try { const d = Object.getOwnPropertyDescriptor(r as object, "revision"); rev = d !== undefined && "value" in d ? d.value : undefined; }
      catch { rev = undefined; }
      if (oEp2 !== undefined) {
        let ep: unknown;
        try { const d = Object.getOwnPropertyDescriptor(r as object, "episodeId"); ep = d !== undefined && "value" in d ? d.value : undefined; }
        catch { ep = undefined; }
        if (ep !== oEp2) {
          return { status: "digest-mismatch", detail: `scoped revision episode ${String(ep)} != bound episode ${oEp2} — mixed-episode prefix refused` };
        }
      }
      if (typeof rev !== "number" || !Number.isSafeInteger(rev) || rev < 1 || rev <= prev) {
        return { status: "digest-mismatch", detail: `policy-revision sequence not strictly increasing in prefix (at revision ${String(rev)}) — malformed, refused` };
      }
      prev = rev; scopedRevs.push(rev);
    }
  }
  let chosen: PolicyRevisionRecord | undefined;
  if (oRev !== undefined) {
    // Selection by the snapshot-validated revision numbers (own-data
    // pass above) — never a live .revision read via find callback.
    const idx = scopedRevs.indexOf(oRev);
    chosen = idx >= 0 ? scoped[idx] : undefined;
    if (chosen === undefined) {
      return { status: "missing-revision", detail: `no policy-revision ${oRev} in prefix` };
    }
  } else {
    chosen = scoped[scoped.length - 1];
    if (chosen === undefined) return { status: "none" };
  }
  // Hostile-record discipline: fields are read as OWN DATA only
  // (getters refuse, revoked proxies fail closed) — a crafted revision
  // object cannot smuggle values through accessors or prototypes.
  const readF = (k: string): unknown => {
    try { const d = Object.getOwnPropertyDescriptor(chosen as object, k); return d !== undefined && "value" in d ? d.value : undefined; }
    catch { return undefined; }
  };
  const chCanon = readF("canonicalizer"); const chDigest = readF("digest"); const chRef = readF("policyRef"); const chRev = readF("revision");
  if (typeof chCanon !== "string" || typeof chDigest !== "string" || typeof chRef !== "string" ||
      typeof chRev !== "number" || !Number.isSafeInteger(chRev)) {
    return { status: "digest-mismatch", detail: "revision record fields malformed (non-data/hostile)" };
  }
  if (chCanon !== POLICY_CANONICALIZER) {
    return { status: "canonicalizer-mismatch", detail: `canonicalizer ${JSON.stringify(chCanon)} != ${POLICY_CANONICALIZER}` };
  }
  const digestHex = chDigest.startsWith("sha256:") ? chDigest.slice("sha256:".length) : chDigest;
  if (!/^[0-9a-f]{64}$/.test(digestHex)) {
    return { status: "digest-mismatch", detail: "record digest is not sha256 hex" };
  }
  if (chRef !== `policies/${digestHex}.json`) {
    return { status: "digest-mismatch", detail: "policyRef does not name the recorded digest" };
  }
  let bytes: Buffer | null;
  try { ensureStoreDir(episodeRoot, "policies"); bytes = readRegularNoFollow(policyBlobPath(episodeRoot, digestHex)); }
  catch { return { status: "digest-mismatch", detail: `policy blob ${digestHex} is not a regular file (symlink/non-regular — integrity fault, never followed)` }; }
  if (bytes === null) return { status: "missing-blob", detail: `policy blob ${digestHex} unreadable` };
  const recomputed = createHash("sha256").update(bytes).digest("hex");
  if (recomputed !== digestHex) {
    return { status: "digest-mismatch", detail: `blob digest ${recomputed} != recorded ${digestHex}` };
  }
  const text = bytes.toString("utf8");
  // Stored bytes are authoritative; a non-canonical blob (whitespace
  // variants collapse at intake, so store holds canonical bytes) is
  // refused into history handling, never re-canonicalized (§14.12.3 v8).
  if (!isCanonical(text)) {
    return { status: "digest-mismatch", detail: "blob bytes are not canonical (tre-canonical-json/1 fixed point)" };
  }
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch {
    return { status: "digest-mismatch", detail: "blob is not JSON after digest match (corrupt store)" };
  }
  const checked = validateConvergencePolicy(parsed);
  if (!checked.ok) {
    return { status: "digest-mismatch", detail: `blob policy invalid: ${checked.fails.join(",")}` };
  }
  return { status: "resolved", revision: chRev, policy: checked.policy, revisionDigestHex: digestHex };
}

/* ============================ round-kind derivation ============================ */

export interface PathIdentityEvidence {
  /** (dev, ino) pair as a comparable string, or null when unavailable. */
  readonly identity: string | null;
  /** sha256 hex of the file's exact bytes, or null when unavailable. */
  readonly contentDigest: string | null;
}

export type RoundKindDerivation =
  | { status: "derived"; roundKind: RoundKind }
  | { status: "refused"; reason: "alias-suspected" | "identity-unavailable" | "normalization-refused" | "policy-missing"; detail: string };

/**
 * Derive a manifest's roundKind (§14.12.4 rec 1, pure over injected
 * evidence — the fs protocol producing evidence is G3-4).
 * Order is normative: normalization validation FIRST (refuses), then
 * the alias test (byte-copy at non-matching inode REFUSES — never
 * kinded null), then inode-identity membership alone decides.
 * Unavailable evidence refuses; missing policy refuses (never a null
 * default).
 */
export function deriveRoundKind(
  targetPath: string,
  contractTextPaths: readonly string[] | null | undefined,
  evidenceOf: (normalizedPath: string) => PathIdentityEvidence,
): RoundKindDerivation {
  if (contractTextPaths === null || contractTextPaths === undefined || contractTextPaths.length === 0) {
    return { status: "refused", reason: "policy-missing", detail: "contractTextPaths missing/empty — missing policy is never a null default" };
  }
  const target = normalizeContractPath(targetPath);
  if (target === null) {
    return { status: "refused", reason: "normalization-refused", detail: `targetPath fails normalization: ${JSON.stringify(targetPath)}` };
  }
  const listed: string[] = [];
  for (const p of contractTextPaths) {
    const n = normalizeContractPath(p);
    if (n === null) {
      return { status: "refused", reason: "normalization-refused", detail: `contractTextPaths entry fails normalization: ${JSON.stringify(p)}` };
    }
    listed.push(n);
  }
  // U3: evidence is read through OWN-DATA descriptors only inside a
  // try — a throwing getter / revoked proxy / throwing evidenceOf
  // REFUSES (identity-unavailable), never propagates to the caller.
  const readEvidence = (path: string): PathIdentityEvidence | null => {
    let raw: unknown;
    try { raw = evidenceOf(path); } catch { return null; }
    if (raw === null || raw === undefined || typeof raw !== "object") return null;
    try {
      const idD = Object.getOwnPropertyDescriptor(raw, "identity");
      const dgD = Object.getOwnPropertyDescriptor(raw, "contentDigest");
      if (idD === undefined || dgD === undefined || !("value" in idD) || !("value" in dgD)) return null;
      return { identity: idD.value as PathIdentityEvidence["identity"], contentDigest: dgD.value as PathIdentityEvidence["contentDigest"] };
    } catch { return null; }
  };
  const evidenceShapeOk = (ev: PathIdentityEvidence): boolean =>
    (ev.identity === null || (typeof ev.identity === "string" && ev.identity !== "" && !/[\u0000-\u001f\u007f]/.test(ev.identity) && ev.identity.trim() === ev.identity)) &&
    (ev.contentDigest === null || (typeof ev.contentDigest === "string" && /^[0-9a-f]{64}$/.test(ev.contentDigest)));
  // F1 snapshot discipline: each DISTINCT normalized path is read
  // EXACTLY ONCE (target included when it is also listed) — a
  // time-varying evidenceOf cannot mix two observations of one path
  // into one verdict. Repeated listed entries dedup to one read.
  const evCache = new Map<string, PathIdentityEvidence | null>();
  const readOnce = (path: string): PathIdentityEvidence | null => {
    let ev = evCache.get(path);
    if (ev === undefined) { ev = readEvidence(path); evCache.set(path, ev); }
    return ev;
  };
  const targetEv = readOnce(target);
  if (targetEv === null || !evidenceShapeOk(targetEv)) {
    return { status: "refused", reason: "identity-unavailable", detail: "target evidence malformed (identity/digest shape)" };
  }
  if (targetEv.identity === null || targetEv.contentDigest === null) {
    return { status: "refused", reason: "identity-unavailable", detail: "target identity/content evidence unavailable" };
  }
  const listedEvidence: { path: string; ev: PathIdentityEvidence }[] = [];
  for (const p of listed) {
    const ev = readOnce(p);
    if (ev === null || !evidenceShapeOk(ev)) {
      return { status: "refused", reason: "identity-unavailable", detail: `listed entry evidence malformed: ${p}` };
    }
    if (ev.identity === null || ev.contentDigest === null) {
      return { status: "refused", reason: "identity-unavailable", detail: `listed entry evidence unavailable: ${p}` };
    }
    listedEvidence.push({ path: p, ev });
  }
  // Alias test FIRST: byte-identical to a listed contract while the
  // identity matches NO listed entry => suspected alias, REFUSE.
  const identityMatches = listedEvidence.some((e) => e.ev.identity === targetEv.identity);
  if (!identityMatches) {
    const alias = listedEvidence.find((e) => e.ev.contentDigest === targetEv.contentDigest);
    if (alias !== undefined) {
      return { status: "refused", reason: "alias-suspected", detail: `target bytes equal listed contract ${alias.path} at a different inode` };
    }
  }
  return { status: "derived", roundKind: identityMatches ? "prose-contract" : null };
}

/** Required streak for a round kind under a resolved policy. */
export function requiredStreak(policy: ConvergencePolicy, kind: RoundKind): number {
  return kind === "prose-contract" ? policy.cleanRoundsRequiredProseContract : policy.cleanRoundsRequired;
}
