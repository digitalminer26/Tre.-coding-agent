/**
 * Namespace lock door (G3-4 production wiring): a REAL workspace
 * namespace lock satisfying manifest-open.ts's NamespaceLockDoor.
 *
 * Mechanism: the S5 claim-registry discipline (s5log.ts acquireLock
 * shape) over `<workspaceRoot>/.tre/workspace.namespace.lock/` —
 *   1. registry dir created (lstat-validated: symlink/non-directory
 *      refuses, never followed — the registry path itself can be
 *      attacked, so it is proven before any claim exists);
 *   2. our claim file `claim-<pid>-<ms>-<rand64>` O_EXCL, token
 *      fsynced (crash residue clears by itself);
 *   3. stale sweep (dead-pid claims past the stale window removed —
 *      only entries we can prove dead: pid not alive);
 *   4. SOLE OCCUPANCY proof: exactly one live entry, and it is ours
 *      (no clock involved — the c7-B1 lesson);
 *   5. retry until deadline, then REFUSE (throw — openManifest maps
 *      any acquire failure to ambiguous refusal: never lockless).
 * Release unlinks ONLY our own claim (name unforgeable), then tries
 * to rmdir the registry (best-effort; a raced successor wins).
 *
 * liveness: process.kill(pid, 0) — EPERM means alive (other user),
 * ESRCH means dead. A claim whose pid we cannot probe is treated
 * as LIVE (fail closed: never steal what we cannot prove dead).
 */
import { randomBytes } from "node:crypto";
import {
  closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync,
  rmdirSync, unlinkSync, writeSync,
} from "node:fs";
import path from "node:path";
function sleepSyncIfAvailable(ms: number): void {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* busy-wait fallback: loop re-checks deadline */ }
}
import type { NamespaceLockDoor } from "./manifest-open.js";

export interface NamespaceLockOptions {
  /** ms to wait for sole occupancy before refusing (default 5000) */
  readonly waitMs?: number;
  /** ms after which a dead-pid claim is sweepable (default 30_000) */
  readonly staleMs?: number;
}

export class NamespaceLockBusyError extends Error {
  readonly code = "ELOCKBUSY";
  constructor(lockDir: string, waitedMs: number) {
    super(`namespace lock contended at ${lockDir} after ${waitedMs}ms — refusing (never lockless)`);
    this.name = "NamespaceLockBusyError";
  }
}

function pidAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

function claimName(): string {
  return `claim-${process.pid}-${Date.now()}-${randomBytes(8).toString("hex")}`;
}

function listClaims(regPath: string): string[] {
  try {
    return readdirSync(regPath).filter((n) => n.startsWith("claim-"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}

function sweepDead(regPath: string, staleMs: number): void {
  const now = Date.now();
  for (const name of listClaims(regPath)) {
    const m = /^claim-(\d+)-(\d+)-([0-9a-f]+)$/.exec(name);
    if (m === null) continue; // foreign entry: never touch (not ours to remove)
    const pid = Number(m[1]);
    const createdMs = Number(m[2]);
    if (pidAlive(pid)) continue;
    if (now - createdMs < staleMs) continue; // grace: pid may be mid-startup
    try { unlinkSync(path.join(regPath, name)); } catch { /* raced removal is fine */ }
  }
}

/**
 * Build the production namespace-lock door for a workspace.
 * `acquire` throws NamespaceLockBusyError on contention past the
 * deadline (openManifest refuses ambiguous) and plain errors on
 * registry-shape attacks (symlinked/non-directory registry).
 */
export function makeNamespaceLockDoor(opts: NamespaceLockOptions = {}): NamespaceLockDoor {
  const waitMs = opts.waitMs ?? 5000;
  const staleMs = opts.staleMs ?? 30_000;
  return {
    acquire(workspaceRoot: string) {
      const regPath = path.join(workspaceRoot, ".tre", "workspace.namespace.lock");
      const started = Date.now();
      const deadline = started + waitMs;
      for (;;) {
        // (1) registry shape proof BEFORE any claim exists
        let st: ReturnType<typeof lstatSync> | null = null;
        try { st = lstatSync(regPath); }
        catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
        }
        if (st !== null) {
          if (st.isSymbolicLink() || !st.isDirectory()) {
            throw Object.assign(
              new Error(`namespace lock registry ${regPath} is ${st.isSymbolicLink() ? "a symlink" : "not a directory"} — refusing (operator must remediate)${""}`),
              { code: "ENOTDIR" },
            );
          }
        } else {
          try { mkdirSync(regPath, { recursive: true }); }
          catch (e) {
            if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
          }
          // re-prove after create (a racer may have planted a symlink)
          const st2 = lstatSync(regPath);
          if (st2.isSymbolicLink() || !st2.isDirectory()) {
            throw Object.assign(new Error(`namespace lock registry ${regPath} raced to a non-directory — refusing`), { code: "ENOTDIR" });
          }
        }
        // (2) our claim, O_EXCL, token fsynced
        const name = claimName();
        const claimPath = path.join(regPath, name);
        let fd: number;
        try {
          fd = openSync(claimPath, "wx", 0o600);
        } catch (e) {
          const code = (e as NodeJS.ErrnoException).code;
          if (code === "ENOENT" || code === "EEXIST") {
            if (Date.now() >= deadline) throw new NamespaceLockBusyError(regPath, Date.now() - started);
            sleepSyncIfAvailable(10);
            continue;
          }
          throw e;
        }
        try {
          const token = `${process.pid} ${randomBytes(8).toString("hex")}\n`;
          let off = 0;
          const buf = Buffer.from(token, "utf8");
          while (off < buf.length) {
            const n = writeSync(fd, buf, off, buf.length - off);
            if (n <= 0) throw new Error("lock token write made zero progress");
            off += n;
          }
          fsyncSync(fd);
        } catch (e) {
          try { closeSync(fd); } catch { /* best effort */ }
          try { unlinkSync(claimPath); } catch { /* best effort */ }
          throw e;
        }
        closeSync(fd);
        // (3)+(4) sweep dead, then SOLE OCCUPANCY proof
        sweepDead(regPath, staleMs);
        const live = listClaims(regPath);
        if (live.length === 1 && live[0] === name) {
          return {
            release: () => {
              try { unlinkSync(claimPath); } catch { /* already gone: fine */ }
              try { rmdirSync(regPath); } catch { /* successor holds it: fine */ }
            },
          };
        }
        // contested: unlink ONLY our own claim, retry or refuse
        try { unlinkSync(claimPath); } catch { /* raced */ }
        if (Date.now() >= deadline) throw new NamespaceLockBusyError(regPath, Date.now() - started);
        sleepSyncIfAvailable(10);
      }
    },
  };
}
