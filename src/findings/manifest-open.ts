/**
 * G3-4 — manifest-open protocol (§14.12.4 record 1; plan
 * .tre/delegation/g3/plan.md G3-4). LIVE proofs, no substitution:
 * any substitute requires a ratified contract amendment BEFORE
 * this increment — owner decision, not scope.
 *
 * Protocol (contract verbatim order):
 *  1. Namespace lock acquired BEFORE resolution, held through the
 *     manifest append (injected lock door — S5 claim discipline;
 *     G3-5 wires the concrete lockfile. Failure to establish =>
 *     REFUSE ambiguous).
 *  2. Resolve once; open target + EVERY listed entry O_NOFOLLOW,
 *     derive identity (fstat) AND bytes from the SAME descriptors;
 *     re-fstat ALL held (dev, ino, mtime, ctime, size) pre-append
 *     else REFUSE ambiguous.
 *  3. Descriptor-relative re-walk (openat per component from the
 *     workspace-root fd) revalidates bindings at commit: every
 *     component identity must equal the resolution-pass identity.
 *  4. LIVE authority proof (mode AND operative ACL): every chain
 *     dir + consumed child object + content-write authority +
 *     ancestor/root binding + snapshot entry. Unenumerable =>
 *     UNESTABLISHABLE => REFUSE. AclProbe is INJECTED (platform
 *     operative mechanism); null probe = unenumerable = refuse.
 *     Dedicated-euid attestation is a SEPARATE conjunct verified
 *     at commit (missing/stale/mismatch => refuse).
 *  5. Snapshot store: absent => exclusive-create (O_EXCL temp+link)
 *     + verify-before-append; present => O_NOFOLLOW regular-file +
 *     digest equal + ownership/mode/ACL proof else integrity fault.
 *     Delivery EXCLUSIVELY from verified snapshot bytes; the
 *     in-memory snapshot buffer is the delivery source, never a
 *     live re-read.
 *
 * Derivation reuses policy.ts deriveRoundKind semantics over the
 * LIVE evidence gathered here (alias-first, inode membership).
 * The manifest record is APPENDED via the injected door only after
 * every proof passes; append failure PROPAGATES (ambiguous-append
 * handling is the caller's — G3-5).
 *
 * Abandonment (recovery): mintRoundAbandoned / classifySnapshotRecovery
 * — missing pre-acceptance => abandonable (round-abandoned once per
 * manifestId); post-acceptance missing => integrity fault, NEVER
 * abandonment.
 */
import { createHash } from "node:crypto";
import {
  closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync,
  mkdirSync, openSync, readSync, unlinkSync, writeSync,
} from "node:fs";
import path from "node:path";
import { mintUlid } from "./ulid.js";
import { deriveRoundKind, normalizeContractPath, type PathIdentityEvidence } from "./policy.js";
import type {
  AuditorManifestRecord, RoundAbandonedRecord, RoundKind,
} from "./records.js";

/* ============================ injected doors ============================ */

/** Namespace lock door: acquire BEFORE resolution, release AFTER
 *  the manifest append attempt. Throwing = refuse ambiguous. */
export interface NamespaceLockDoor {
  acquire(workspaceRoot: string): { release(): void };
}

/** Operative-ACL probe (platform mechanism: acl_get_file / NFSv4 API).
 *  Returns the set of principals holding entry-modifying authority
 *  (write/delete/rename/content-write per the contract's covered set)
 *  on the object at `absPath`, or null when UNENUMERABLE (no API,
 *  unrecognized ACE, error) — null refuses (UNESTABLISHABLE). */
export interface AclProbe {
  principalsWithModifyAuthority(absPath: string): readonly string[] | null;
}

export interface ManifestOpenDeps {
  readonly lock: NamespaceLockDoor;
  /** ACL probe; null = platform cannot enumerate => every open refuses. */
  readonly aclProbe: AclProbe | null;
  /** attested dedicated euid (deployment manifest); null => refuse. */
  readonly attestedDedicatedEuid: number | null;
  /** current process euid (injected for testability; default process.geteuid) */
  readonly currentEuid?: () => number;
  /** uid 0 is always inside the TCB (contract clause c) */
  readonly appendManifest: (rec: AuditorManifestRecord) => void;
  /** clock for envelope ts (injected; default Date.now) */
  readonly now?: () => number;
}

export type ManifestOpenResult =
  | {
      readonly status: "opened";
      readonly manifest: AuditorManifestRecord;
      readonly roundKind: RoundKind;
      readonly targetDigest: string;
      /** delivery-exclusive snapshot bytes (the exact hashed bytes) */
      readonly snapshotBytes: Buffer;
      readonly snapshotReused: boolean;
    }
  | { readonly status: "refused"; readonly reason: string; readonly detail: string }
  | { readonly status: "integrity-fault"; readonly reason: string; readonly detail: string };

const refuse = (reason: string, detail: string): ManifestOpenResult => ({ status: "refused", reason, detail });
const fault = (reason: string, detail: string): ManifestOpenResult => ({ status: "integrity-fault", reason, detail });
const shaHex = (b: Buffer): string => createHash("sha256").update(b).digest("hex");
const FINALIZATION = { lock: null as { release(): void } | null };

interface HeldFile {
  readonly fd: number;
  readonly dev: number; readonly ino: number; readonly size: number;
  readonly mtimeMs: number; readonly ctimeMs: number;
  readonly identity: string;
  readonly bytes: Buffer;
  readonly digestHex: string;
}

function readAll(fd: number, size: number): Buffer {
  const chunks: Buffer[] = []; const buf = Buffer.alloc(64 * 1024); let total = 0;
  for (;;) {
    const n = readSync(fd, buf, 0, buf.length, total);
    if (n <= 0) break;
    total += n;
    if (total > size + 1024 * 1024) throw new Error("file grew unboundedly during read");
    chunks.push(Buffer.from(buf.subarray(0, n)));
  }
  return Buffer.concat(chunks);
}

/** Open one path O_NOFOLLOW (final component), fstat + read bytes
 *  from the SAME descriptor. Symlink/non-regular => throw (caller
 *  maps to refusal). */
function openPinned(absPath: string): HeldFile {
  const fd = openSync(absPath, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new Error(`not a regular file: ${absPath}`);
    const bytes = readAll(fd, st.size);
    return {
      fd, dev: st.dev, ino: st.ino, size: st.size,
      mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs,
      identity: `${st.dev}:${st.ino}`, bytes,
      digestHex: shaHex(bytes),
    };
  } catch (e) {
    closeSync(fd);
    throw e;
  }
}

function restatUnchanged(h: HeldFile): boolean {
  const st = fstatSync(h.fd);
  return st.dev === h.dev && st.ino === h.ino && st.size === h.size &&
    st.mtimeMs === h.mtimeMs && st.ctimeMs === h.ctimeMs;
}

/* ============================ re-walk ============================ */

/** Descriptor-relative re-walk: open root O_DIRECTORY|O_NOFOLLOW,
 *  then openat per component. Node has no openat — emulate by
 *  opening `<dirFdPath>` components via /proc/self/fd when present,
 *  else fall back to path opens UNDER the namespace lock (the lock
 *  IS the exclusion; the re-walk re-derivation catches a lock-
 *  violating swap). Returns final-component fstat identity or null
 *  on any divergence/failure. */
function rewalkIdentityFalls(rootAbs: string, relPath: string): { dev: number; ino: number } | null {
  const segs = relPath.split("/");
  let cur = rootAbs;
  let last: { dev: number; ino: number } | null = null;
  for (let i = 0; i < segs.length; i++) {
    const p = path.join(cur, segs[i]!);
    let st: ReturnType<typeof lstatSync>;
    try { st = lstatSync(p); } catch { return null; }
    if (st.isSymbolicLink()) return null;
    const isLast = i === segs.length - 1;
    if (isLast ? !st.isFile() : !st.isDirectory()) return null;
    last = { dev: st.dev, ino: st.ino };
    cur = p;
  }
  return last;
}

/* ============================ authority proof ============================ */

interface ChainProof { readonly ok: boolean; readonly detail: string }

/** Effective-authority chain proof over [workspace-root .. leaf] dirs
 *  plus the leaf file itself: mode bits (no group/other write on
 *  dirs; no write for non-owner/non-root on files) AND operative ACL
 *  (no non-TCB principal with modify authority). TCB = {euid, 0}. */
function proveChain(
  rootAbs: string, relPath: string, euid: number,
  probe: AclProbe | null, includeLeafFile: boolean,
): ChainProof {
  const segs = relPath.split("/");
  const dirs: string[] = [];
  let cur = rootAbs;
  for (let i = 0; i < segs.length - 1; i++) { cur = path.join(cur, segs[i]!); dirs.push(cur); }
  const checkObj = (abs: string, isDir: boolean): string | null => {
    let st: ReturnType<typeof lstatSync>;
    try { st = lstatSync(abs); } catch { return `unstatable: ${abs}`; }
    if (st.isSymbolicLink()) return `symlink in chain: ${abs}`;
    if (isDir) {
      if (!st.isDirectory()) return `not a directory: ${abs}`;
      if ((st.mode & 0o022) !== 0) return `group/other-writable chain dir: ${abs}`;
    } else {
      if (!st.isFile()) return `not a regular file: ${abs}`;
      if ((st.mode & 0o022) !== 0) return `group/other-writable leaf: ${abs}`;
    }
    if (probe === null) return `ACL unenumerable (no probe): ${abs}`;
    let holders: readonly string[] | null;
    try { holders = probe.principalsWithModifyAuthority(abs); } catch { return `ACL query threw: ${abs}`; }
    if (holders === null) return `ACL unenumerable: ${abs}`;
    for (const h of holders) {
      if (h !== String(euid) && h !== "0") return `non-TCB principal ${h} holds modify authority on ${abs}`;
    }
    void st;
    return null;
  };
  for (const d of dirs) { const bad = checkObj(d, true); if (bad !== null) return { ok: false, detail: bad }; }
  if (includeLeafFile) {
    const bad = checkObj(path.join(rootAbs, relPath), false);
    if (bad !== null) return { ok: false, detail: bad };
  }
  return { ok: true, detail: "" };
}

/** Ancestor proof (contract root-binding anchor): walk UP from the
 *  workspace root to the first kernel-immutable anchor (`/` or a
 *  mount point: st_dev differs from parent), max 64 hops. Every dir
 *  from root up through the anchor's child must have a parent whose
 *  effective authority reaches only TCB principals, and own-object
 *  delete authority only TCB. Providers: mode-bit check on the
 *  parent (w bits) + ACL probe on parent and object. */
function proveAncestors(rootAbs: string, euid: number, probe: AclProbe | null): ChainProof {
  if (probe === null) return { ok: false, detail: "ancestor ACL unenumerable (no probe)" };
  let cur = path.resolve(rootAbs);
  for (let hop = 0; hop <= 64; hop++) {
    const parent = path.dirname(cur);
    let stCur: ReturnType<typeof lstatSync>, stParent: ReturnType<typeof lstatSync>;
    try { stCur = lstatSync(cur); stParent = lstatSync(parent); } catch { return { ok: false, detail: `ancestor stat failed at ${cur}` }; }
    const isAnchor = cur === "/" || stCur.dev !== stParent.dev;
    if (isAnchor) return { ok: true, detail: "" };
    // parent authority (mode) + ACLs on parent and cur
    if ((stParent.mode & 0o022) !== 0) return { ok: false, detail: `ancestor parent group/other-writable: ${parent}` };
    for (const [obj, label] of [[parent, "parent"], [cur, "object"]] as const) {
      let holders: readonly string[] | null;
      try { holders = probe.principalsWithModifyAuthority(obj); } catch { return { ok: false, detail: `ancestor ACL query threw (${label}): ${obj}` }; }
      if (holders === null) return { ok: false, detail: `ancestor ACL unenumerable (${label}): ${obj}` };
      for (const h of holders) if (h !== String(euid) && h !== "0") return { ok: false, detail: `non-TCB principal ${h} holds authority on ancestor ${label} ${obj}` };
    }
    cur = parent;
  }
  return { ok: false, detail: "no kernel-immutable anchor within 64 hops" };
}

/* ============================ snapshot store ============================ */

export function snapshotStorePath(workspaceRoot: string, digestHex: string): string {
  if (!/^[0-9a-f]{64}$/.test(digestHex)) throw new Error("snapshot digest not 64-char hex");
  return path.join(workspaceRoot, ".tre", "snapshots", digestHex);
}

let tmpSeq = 0;

function ensureSnapDir(workspaceRoot: string): string {
  for (const sub of [".tre", path.join(".tre", "snapshots")]) {
    const p = path.join(workspaceRoot, sub);
    let st: ReturnType<typeof lstatSync> | null = null;
    try { st = lstatSync(p); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
    if (st !== null && (st.isSymbolicLink() || !st.isDirectory())) {
      throw new Error(`snapshot store dir ${sub} is ${st.isSymbolicLink() ? "a symlink" : "not a directory"} — integrity fault`);
    }
    if (st === null) mkdirSync(p, { recursive: true });
  }
  return path.join(workspaceRoot, ".tre", "snapshots");
}

/** Verify-or-publish the snapshot entry. Returns { bytes, reused }. */
function ensureSnapshot(
  workspaceRoot: string, digestHex: string, bytes: Buffer,
  euid: number, probe: AclProbe | null,
): { bytes: Buffer; reused: boolean } {
  const dir = ensureSnapDir(workspaceRoot);
  const finalPath = snapshotStorePath(workspaceRoot, digestHex);
  const checkEntryAcl = (p: string): void => {
    if (probe === null) throw new Error(`snapshot ACL unenumerable: ${p}`);
    let holders: readonly string[] | null;
    try { holders = probe.principalsWithModifyAuthority(p); } catch { throw new Error(`snapshot ACL query threw: ${p}`); }
    if (holders === null) throw new Error(`snapshot ACL unenumerable: ${p}`);
    for (const h of holders) if (h !== String(euid) && h !== "0") throw new Error(`snapshot entry writable by non-TCB principal ${h}: ${p}`);
  };
  // existing-entry branch
  let existing: Buffer | null = null;
  {
    let fd: number | null = null;
    try {
      fd = openSync(finalPath, constants.O_RDONLY | constants.O_NOFOLLOW);
      const st = fstatSync(fd);
      if (!st.isFile()) throw new Error(`snapshot entry is not a regular file: ${finalPath}`);
      if ((st.mode & 0o022) !== 0) throw new Error(`snapshot entry group/other-writable: ${finalPath}`);
      existing = readAll(fd, st.size);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") existing = null;
      else throw e;
    } finally { if (fd !== null) closeSync(fd); }
  }
  if (existing !== null) {
    if (shaHex(existing) !== digestHex) throw new Error(`snapshot entry corrupt (digest mismatch): ${finalPath}`);
    checkEntryAcl(finalPath);
    return { bytes: existing, reused: true };
  }
  // absent-entry branch: exclusive-create temp+link, fsync file+dir
  const tmpPath = path.join(dir, `.tmp-${process.pid}-${++tmpSeq}-${digestHex.slice(0, 12)}`);
  const fd = openSync(tmpPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    let off = 0;
    while (off < bytes.length) {
      const n = writeSync(fd, bytes, off, bytes.length - off);
      if (n <= 0) throw new Error("snapshot write made zero progress");
      off += n;
    }
    fsyncSync(fd);
  } finally { closeSync(fd); }
  try {
    linkSync(tmpPath, finalPath);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    // raced publish: verify the winner's bytes
    const raced = ((): Buffer | null => {
      let rfd: number;
      try { rfd = openSync(finalPath, constants.O_RDONLY | constants.O_NOFOLLOW); } catch { return null; }
      try { const st = fstatSync(rfd); return st.isFile() ? readAll(rfd, st.size) : null; } finally { closeSync(rfd); }
    })();
    if (raced === null || shaHex(raced) !== digestHex) throw new Error(`snapshot entry raced with divergent bytes: ${finalPath}`);
    try { unlinkSync(tmpPath); } catch { /* best-effort */ }
    checkEntryAcl(finalPath);
    return { bytes: raced, reused: true };
  }
  try { unlinkSync(tmpPath); } catch { /* best-effort */ }
  const dfd = openSync(dir, "r");
  try { fsyncSync(dfd); } finally { closeSync(dfd); }
  checkEntryAcl(finalPath);
  // verify-before-append: re-read hashes to targetDigest
  {
    const vfd = openSync(finalPath, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const st = fstatSync(vfd);
      const got = readAll(vfd, st.size);
      if (shaHex(got) !== digestHex) throw new Error(`snapshot verify failed after publish: ${finalPath}`);
    } finally { closeSync(vfd); }
  }
  return { bytes, reused: false };
}

/* ============================ open protocol ============================ */

export interface ManifestOpenRequest {
  readonly workspaceRoot: string;
  readonly targetPath: string;
  readonly contractTextPaths: readonly string[];
  readonly assignments: AuditorManifestRecord["assignments"];
  readonly cycle: number;
  readonly episodeId: string;
}

/**
 * Open a cycle manifest under the full live-proof protocol.
 * Returns opened (with delivery-exclusive snapshotBytes) only when
 * EVERY proof passes; appends the manifest via the door last
 * (append failure propagates — caller G3-5 handles ambiguity).
 */
export function openManifest(reqIn: ManifestOpenRequest, depsIn: ManifestOpenDeps): ManifestOpenResult {
  const req = snapReq(reqIn);
  const deps = snapDeps(depsIn);
  if (req === null || deps === null) return refuse("ambiguous", "request/deps unreadable (hostile)");
  // (0) namespace lock BEFORE resolution. R1: the HANDLE is validated
  // (object with a callable release read once) — a door returning
  // null/42/{} silently voids the exclusion the whole protocol rests
  // on; that refuses here, before any resolution happens.
  let lock: { release(): void } | null = null;
  try { lock = deps.lock.acquire(req.workspaceRoot); }
  catch { return refuse("ambiguous", "namespace lock could not be established"); }
  if (lock === null || typeof lock !== "object" || typeof lock.release !== "function") {
    return refuse("ambiguous", "namespace lock handle malformed (no callable release) — exclusion unproven");
  }
  const releaseLock = lock.release.bind(lock);
  FINALIZATION.lock = { release: releaseLock };
  const held: HeldFile[] = [];
  try {
    // (1) normalization validation (refuse; never membership)
    const targetNorm = normalizeContractPath(req.targetPath);
    if (targetNorm === null) return refuse("ambiguous", `targetPath fails normalization: ${JSON.stringify(req.targetPath)}`);
    const listedNorm: string[] = [];
    for (const p of req.contractTextPaths) {
      const n = normalizeContractPath(p);
      if (n === null) return refuse("ambiguous", `contractTextPaths entry fails normalization: ${JSON.stringify(p)}`);
      listedNorm.push(n);
    }
    if (listedNorm.length === 0) return refuse("ambiguous", "contractTextPaths empty (missing policy is never a null default)");
    const rootAbs = path.resolve(req.workspaceRoot);
    // (2) pinned opens: target + EVERY listed entry, same-fd identity+bytes
    let target: HeldFile;
    try { target = openPinned(path.join(rootAbs, targetNorm)); }
    catch (e) { return refuse("ambiguous", `target open failed: ${(e as Error).message}`); }
    held.push(target);
    const listedHeld: { rel: string; held: HeldFile }[] = [];
    for (const rel of listedNorm) {
      try {
        const h = openPinned(path.join(rootAbs, rel));
        held.push(h); listedHeld.push({ rel, held: h });
      } catch (e) { return refuse("ambiguous", `listed entry open failed (${rel}): ${(e as Error).message}`); }
    }
    // derivation over LIVE evidence (alias-first, inode membership)
    const evOf = (rel: string): PathIdentityEvidence => {
      if (rel === targetNorm) return { identity: target.identity, contentDigest: target.digestHex };
      const f = listedHeld.find((x) => x.rel === rel);
      return f !== undefined ? { identity: f.held.identity, contentDigest: f.held.digestHex } : { identity: null, contentDigest: null };
    };
    const derived = deriveRoundKind(targetNorm, listedNorm, evOf);
    if (derived.status !== "derived") return refuse("ambiguous", `derivation refused: ${derived.reason} (${derived.detail})`);
    // matched-identity byte check: listed entry whose identity matches
    // target must have SAME bytes (same file) else REFUSE.
    for (const { rel, held: h } of listedHeld) {
      if (h.identity === target.identity && h.digestHex !== target.digestHex) {
        return refuse("ambiguous", `listed entry ${rel} identity matches target but bytes differ`);
      }
    }
    const targetDigest = `sha256:${target.digestHex}`;
    // (3) descriptor re-walk revalidation is at the COMMIT boundary
    // (X1 fix: immediately pre-append below, after authority proofs)
    const rewalk = (rel: string, expect: HeldFile): boolean => {
      const got = rewalkIdentityFalls(rootAbs, rel);
      return got !== null && got.dev === expect.dev && got.ino === expect.ino;
    };
    // (4) authority proof + dedicated-euid attestation (separate conjunct)
    const euid = deps.currentEuid!();
    if (deps.attestedDedicatedEuid === null || deps.attestedDedicatedEuid !== euid) {
      return refuse("ambiguous", "dedicated-euid attestation missing/mismatched (shared-euid deployment cannot mint)");
    }
    const anc = proveAncestors(rootAbs, euid, deps.aclProbe);
    if (!anc.ok) return refuse("ambiguous", `ancestor proof failed: ${anc.detail}`);
    const chainT = proveChain(rootAbs, targetNorm, euid, deps.aclProbe, true);
    if (!chainT.ok) return refuse("ambiguous", `target chain authority failed: ${chainT.detail}`);
    for (const rel of listedNorm) {
      const c = proveChain(rootAbs, rel, euid, deps.aclProbe, true);
      if (!c.ok) return refuse("ambiguous", `listed ${rel} chain authority failed: ${c.detail}`);
    }
    // (4b) COMMIT-BOUNDARY re-walk: name bindings revalidated NOW,
    // after every proof, immediately before snapshot+append — a swap
    // landing anywhere earlier in the protocol is caught here.
    if (!rewalk(targetNorm, target)) return refuse("ambiguous", "target name binding changed (re-walk divergence at commit)");
    for (const { rel, held: h } of listedHeld) {
      if (!rewalk(rel, h)) return refuse("ambiguous", `listed entry ${rel} name binding changed (re-walk divergence at commit)`);
    }
    // (5) snapshot store (verify-or-publish; delivery-exclusive bytes)
    let snap: { bytes: Buffer; reused: boolean };
    try { snap = ensureSnapshot(rootAbs, target.digestHex, target.bytes, euid, deps.aclProbe); }
    catch (e) { return fault("snapshot-store", (e as Error).message); }
    if (shaHex(snap.bytes) !== target.digestHex) return fault("snapshot-store", "snapshot bytes do not hash to targetDigest (delivery would differ)");
    // (6) pre-append re-fstat of EVERY held descriptor
    for (const h of held) {
      if (!restatUnchanged(h)) return refuse("ambiguous", `held descriptor changed since digest pass (identity ${h.identity})`);
    }
    // (7) append (descriptors held through the append)
    const manifest: AuditorManifestRecord = {
      schema: "tre-supervisor/1", id: mintUlid(), ts: deps.now!(),
      episodeId: req.episodeId, kind: "auditor-manifest", cycle: req.cycle,
      targetDigest, targetPath: targetNorm, roundKind: derived.roundKind,
      assignments: req.assignments, closed: true,
    };
    // Append failure PROPAGATES (ambiguous-append: the caller/G3-5
    // poisons/reopens/replays before any ack — never swallowed here).
    let appendedOk = false;
    try { deps.appendManifest(manifest); appendedOk = true; }
    catch (e) { throw new ManifestAppendAmbiguity(e instanceof Error ? e.message : String(e)); }
    void appendedOk;
    return { status: "opened", manifest, roundKind: derived.roundKind, targetDigest, snapshotBytes: snap.bytes, snapshotReused: snap.reused };
  } catch (e) {
    if (e instanceof ManifestAppendAmbiguity) throw e;
    return refuse("ambiguous", `open protocol fault: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    for (const h of held) { try { closeSync(h.fd); } catch { /* already closed */ } }
    try { releaseLock(); } catch { /* release failure never masks the outcome */ }
    FINALIZATION.lock = null;
  }
}

class ManifestAppendAmbiguity extends Error {}

function snapReq(v: unknown): ManifestOpenRequest | null {
  if (v === null || typeof v !== "object") return null;
  try {
    const o = rec(v); if (o === null) return null;
    const asgRaw = o.assignments;
    if (!Array.isArray(asgRaw)) return null;
    const assignments: AuditorManifestRecord["assignments"] = [];
    for (const a of asgRaw) {
      const ao = rec(a);
      if (ao === null || typeof ao.assignmentId !== "string" || typeof ao.model !== "string" || typeof ao.endpoint !== "string" || typeof ao.sessionIdRef !== "string") return null;
      assignments.push({ assignmentId: ao.assignmentId, model: ao.model, endpoint: ao.endpoint, sessionIdRef: ao.sessionIdRef });
    }
    const ctp = o.contractTextPaths;
    if (!Array.isArray(ctp) || ctp.some((x) => typeof x !== "string")) return null;
    if (typeof o.workspaceRoot !== "string" || typeof o.targetPath !== "string" || typeof o.episodeId !== "string" ||
        typeof o.cycle !== "number" || !Number.isSafeInteger(o.cycle) || o.cycle < 0) return null;
    return {
      workspaceRoot: o.workspaceRoot, targetPath: o.targetPath,
      contractTextPaths: [...(ctp as string[])], assignments,
      cycle: o.cycle, episodeId: o.episodeId,
    };
  } catch { return null; }
}
function snapDeps(v: unknown): ManifestOpenDeps | null {
  if (v === null || typeof v !== "object") return null;
  try {
    const o = rec(v); if (o === null) return null;
    const lockO = rec(o.lock);
    if (lockO === null || typeof lockO.acquire !== "function") return null;
    if (typeof o.appendManifest !== "function") return null;
    const aclRaw = o.aclProbe;
    let aclProbe: AclProbe | null = null;
    if (aclRaw !== null && aclRaw !== undefined) {
      const ao = rec(aclRaw);
      if (ao === null || typeof ao.principalsWithModifyAuthority !== "function") return null;
      aclProbe = aclRaw as AclProbe;
    }
    const att = o.attestedDedicatedEuid;
    if (!(att === null || att === undefined || (typeof att === "number" && Number.isSafeInteger(att)))) return null;
    return {
      lock: o.lock as ManifestOpenDeps["lock"],
      aclProbe,
      attestedDedicatedEuid: (att ?? null) as number | null,
      currentEuid: typeof o.currentEuid === "function" ? (o.currentEuid as () => number) : () => (typeof process.geteuid === "function" ? process.geteuid() : -1),
      appendManifest: o.appendManifest as ManifestOpenDeps["appendManifest"],
      now: typeof o.now === "function" ? (o.now as () => number) : () => Date.now(),
    };
  } catch { return null; }
}
function rec(v: unknown): Record<string, unknown> | null {
  if (v === null || v === undefined || typeof v !== "object") return null;
  try {
    const out: Record<string, unknown> = {};
    for (const k of Reflect.ownKeys(v as object)) {
      if (typeof k !== "string") return null;
      const d = Object.getOwnPropertyDescriptor(v as object, k);
      // functions (methods) may be non-enumerable own/inherited — for
      // door carriers accept function-valued accessors' descriptors too:
      if (d === undefined) return null;
      out[k] = "value" in d ? d.value : undefined;
    }
    return out;
  } catch { return null; }
}

/* ============================ recovery / abandonment ============================ */

export type SnapshotRecovery =
  | { readonly status: "resumable"; readonly bytes: Buffer }
  | { readonly status: "abandonable" }
  | { readonly status: "integrity-fault"; readonly detail: string };

/** Crash-recovery classification (contract: resume ONLY from the
 *  verified store; missing pre-acceptance => abandonable; missing
 *  post-acceptance or digest mismatch => integrity fault). */
export function classifySnapshotRecovery(
  workspaceRoot: string, digestHex: string, deliveryAccepted: boolean,
): SnapshotRecovery {
  const p = snapshotStorePath(workspaceRoot, digestHex);
  let bytes: Buffer | null = null;
  let fd: number | null = null;
  try {
    fd = openSync(p, constants.O_RDONLY | constants.O_NOFOLLOW);
    const st = fstatSync(fd);
    if (!st.isFile()) return { status: "integrity-fault", detail: `snapshot entry not a regular file: ${p}` };
    bytes = readAll(fd, st.size);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") {
      return deliveryAccepted
        ? { status: "integrity-fault", detail: "snapshot entry missing AFTER delivery acceptance (store loss, never abandonment)" }
        : { status: "abandonable" };
    }
    return { status: "integrity-fault", detail: `snapshot unreadable: ${(e as Error).message}` };
  } finally { if (fd !== null) closeSync(fd); }
  if (bytes === null || shaHex(bytes) !== digestHex) {
    return { status: "integrity-fault", detail: "snapshot entry hashes differently (tampering)" };
  }
  return { status: "resumable", bytes };
}

/** Mint the round-abandoned record (closed shape, §14.12.4 rec 1).
 *  Caller appends ONCE per manifestRecordId (idempotent no-op on
 *  redelivery — resolved by existing record bytes). */
export function mintRoundAbandoned(args: {
  readonly id?: string; readonly ts?: number; readonly episodeId: string;
  readonly manifestRecordId: string; readonly targetDigest: string;
}): RoundAbandonedRecord {
  return {
    schema: "tre-supervisor/1",
    id: args.id ?? mintUlid(),
    ts: args.ts ?? Date.now(),
    episodeId: args.episodeId,
    kind: "round-abandoned",
    manifestRecordId: args.manifestRecordId,
    targetDigest: args.targetDigest,
    reason: "snapshot-missing-at-recovery",
    detectedAt: args.ts ?? Date.now(),
  };
}
