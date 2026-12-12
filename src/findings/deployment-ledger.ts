/**
 * Deployment ledger (§14.13.3 R2): the durable, installer-written,
 * sequence-fenced evidence of which contract versions were ever
 * deployed to this workspace over the log's lifetime.
 *
 * Written by the installer BEFORE any writer of a contract version
 * starts, fsynced, append-only. Each entry carries
 * `{ deployedAt (advisory), contractVersion, writerBuild,
 *    logSeqAtDeploy }` where logSeqAtDeploy is the target log's
 * durable append-sequence tip read AT INSTALL TIME (0 for a
 * new-empty log) — the fence no wall clock can fake: every record
 * the installed writer produced has seq > logSeqAtDeploy.
 *
 * Reader verdicts (fail closed): missing/unparseable/non-monotonic
 * (logSeqAtDeploy regressing)/workspace-unbound ledger =>
 * "indeterminate" (needs-owner; the legacy arm NEVER opens).
 * The ledger proves no mint-rule writer ever deployed =>
 * "legacy-eligible". A mint-rule writer deployed at fence F with
 * log tip > F and no A_class => "bootstrap-violation".
 */
import { createHash } from "node:crypto";
import {
  closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync,
  openSync, readSync, writeSync,
} from "node:fs";
import path from "node:path";

export const MINT_RULE_VERSION = "v36" as const;

export interface DeploymentLedgerEntry {
  readonly deployedAt: number;
  readonly contractVersion: string;
  readonly writerBuild: string;
  readonly logSeqAtDeploy: number;
}

export function deploymentLedgerPath(workspaceRoot: string): string {
  return path.join(workspaceRoot, ".tre", "deployment-ledger.jsonl");
}

function readAllBounded(fd: number, size: number): Buffer {
  const chunks: Buffer[] = []; const buf = Buffer.alloc(64 * 1024); let total = 0;
  for (;;) {
    const n = readSync(fd, buf, 0, buf.length, total);
    if (n <= 0) break;
    total += n;
    if (total > size + 1024 * 1024) throw new Error("ledger grew unboundedly during read");
    chunks.push(Buffer.from(buf.subarray(0, n)));
  }
  return Buffer.concat(chunks);
}

/** Append one deployment entry (installer door). The fence is read
 *  by the CALLER from the log tip at install time and passed in —
 *  this door only makes it durable (fsync file + dir). Refuses on
 *  a symlinked/non-regular ledger path (integrity fault). */
export function appendDeploymentEntry(
  workspaceRoot: string,
  entry: DeploymentLedgerEntry,
): void {
  if (typeof entry.contractVersion !== "string" || entry.contractVersion === "" ||
      typeof entry.writerBuild !== "string" || entry.writerBuild === "" ||
      typeof entry.deployedAt !== "number" || !Number.isSafeInteger(entry.deployedAt) ||
      typeof entry.logSeqAtDeploy !== "number" || !Number.isSafeInteger(entry.logSeqAtDeploy) || entry.logSeqAtDeploy < 0) {
    throw new Error("deployment entry malformed (contractVersion/writerBuild/deployedAt/logSeqAtDeploy)");
  }
  const dir = path.join(workspaceRoot, ".tre");
  let st: ReturnType<typeof lstatSync> | null = null;
  try { st = lstatSync(dir); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
  if (st !== null && (st.isSymbolicLink() || !st.isDirectory())) throw new Error("deployment ledger dir is a symlink/non-directory — integrity fault");
  if (st === null) mkdirSync(dir, { recursive: true });
  const p = deploymentLedgerPath(workspaceRoot);
  let lst: ReturnType<typeof lstatSync> | null = null;
  try { lst = lstatSync(p); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
  if (lst !== null && (lst.isSymbolicLink() || !lst.isFile())) throw new Error("deployment ledger is a symlink/non-regular file — integrity fault");
  const line = JSON.stringify({
    deployedAt: entry.deployedAt, contractVersion: entry.contractVersion,
    writerBuild: entry.writerBuild, logSeqAtDeploy: entry.logSeqAtDeploy,
    workspaceDigest: createHash("sha256").update(path.resolve(workspaceRoot), "utf8").digest("hex"),
  }) + "\n";
  const fd = openSync(p, constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW, 0o600);
  try {
    const buf = Buffer.from(line, "utf8");
    let off = 0;
    while (off < buf.length) {
      const n = writeSync(fd, buf, off, buf.length - off);
      if (n <= 0) throw new Error("ledger write made zero progress");
      off += n;
    }
    fsyncSync(fd);
  } finally { closeSync(fd); }
  const dfd = openSync(dir, "r");
  try { fsyncSync(dfd); } finally { closeSync(dfd); }
}

export type DeploymentLedgerVerdict =
  | { readonly status: "legacy-eligible"; readonly entries: readonly DeploymentLedgerEntry[] }
  | { readonly status: "bootstrap-violation"; readonly fence: number }
  | { readonly status: "indeterminate"; readonly detail: string };

function parseEntries(text: string): DeploymentLedgerEntry[] | null {
  const out: DeploymentLedgerEntry[] = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    let o: Record<string, unknown>;
    try { o = JSON.parse(line) as Record<string, unknown>; } catch { return null; }
    if (typeof o.contractVersion !== "string" || typeof o.writerBuild !== "string" ||
        typeof o.deployedAt !== "number" || !Number.isSafeInteger(o.deployedAt) ||
        typeof o.logSeqAtDeploy !== "number" || !Number.isSafeInteger(o.logSeqAtDeploy) || o.logSeqAtDeploy < 0 ||
        typeof o.workspaceDigest !== "string") {
      return null;
    }
    out.push({
      deployedAt: o.deployedAt, contractVersion: o.contractVersion,
      writerBuild: o.writerBuild, logSeqAtDeploy: o.logSeqAtDeploy,
    });
    // workspace binding verified by caller via digest recompute below
    (out[out.length - 1] as unknown as Record<string, unknown>).workspaceDigest = o.workspaceDigest;
  }
  return out;
}

/**
 * Read + verify the ledger for the R2 legacy-arm decision.
 * `logTipSeq` = the log's final durable append-sequence.
 * `hasAClass` = the log resolves an activation revision (R1 path —
 * caller decides separately; R2 is consulted only without it).
 */
export function readDeploymentLedger(
  workspaceRoot: string,
  logTipSeq: number,
): DeploymentLedgerVerdict {
  const p = deploymentLedgerPath(workspaceRoot);
  let fd: number;
  try {
    fd = openSync(p, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { status: "indeterminate", detail: "deployment ledger missing (absence of version evidence is never legacy)" };
    return { status: "indeterminate", detail: `deployment ledger unreadable: ${(e as Error).message}` };
  }
  let text: string;
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return { status: "indeterminate", detail: "deployment ledger not a regular file" };
    text = readAllBounded(fd, st.size).toString("utf8");
  } catch (e) {
    return { status: "indeterminate", detail: `deployment ledger read failed: ${e instanceof Error ? e.message : String(e)}` };
  } finally { closeSync(fd); }
  const entries = parseEntries(text);
  if (entries === null) return { status: "indeterminate", detail: "deployment ledger unparseable" };
  const expectDigest = createHash("sha256").update(path.resolve(workspaceRoot), "utf8").digest("hex");
  let prevFence = -1;
  for (const e of entries) {
    const dig = (e as unknown as Record<string, unknown>).workspaceDigest;
    if (dig !== expectDigest) return { status: "indeterminate", detail: "deployment ledger workspace binding unverifiable" };
    if (e.logSeqAtDeploy < prevFence) return { status: "indeterminate", detail: "deployment ledger non-monotonic in logSeqAtDeploy" };
    prevFence = e.logSeqAtDeploy;
  }
  // strip the digest side-channel before returning entries
  const clean = entries.map((e) => ({ deployedAt: e.deployedAt, contractVersion: e.contractVersion, writerBuild: e.writerBuild, logSeqAtDeploy: e.logSeqAtDeploy }));
  if (typeof logTipSeq !== "number" || !Number.isSafeInteger(logTipSeq) || logTipSeq < 0) {
    return { status: "indeterminate", detail: "log tip sequence invalid (ordering unprovable)" };
  }
  const mintRuleDeployed = clean.filter((e) => versionAtLeast(e.contractVersion, MINT_RULE_VERSION));
  if (mintRuleDeployed.length === 0) return { status: "legacy-eligible", entries: clean };
  const fence = Math.min(...mintRuleDeployed.map((e) => e.logSeqAtDeploy));
  if (logTipSeq > fence) return { status: "bootstrap-violation", fence };
  return { status: "legacy-eligible", entries: clean };
}

/** Installer hook (§14.13.3 R2): read the log tip (durable append
 *  sequence = complete-record count at install time) and append the
 *  deployment entry fenced at that tip. MUST be called before any
 *  writer of the new contract version appends — every record that
 *  writer produces then has seq > logSeqAtDeploy. Synchronous:
 *  the fence read and the fsynced append are one install act. */
export function installDeploymentEntry(
  workspaceRoot: string,
  logTipSeq: number,
  args: { readonly contractVersion: string; readonly writerBuild: string; readonly now?: number },
): DeploymentLedgerEntry {
  if (typeof logTipSeq !== "number" || !Number.isSafeInteger(logTipSeq) || logTipSeq < 0) {
    throw new Error("installer fence invalid (logSeqAtDeploy must be a non-negative safe integer read from the log tip)");
  }
  const entry: DeploymentLedgerEntry = {
    deployedAt: args.now ?? Date.now(),
    contractVersion: args.contractVersion,
    writerBuild: args.writerBuild,
    logSeqAtDeploy: logTipSeq,
  };
  appendDeploymentEntry(workspaceRoot, entry);
  return entry;
}

/** Version compare on the contract's own ordering: "vNN" numeric
 *  suffix compare; unrecognized shapes compare as not-at-least. */
export function versionAtLeast(version: string, floor: string): boolean {
  const num = (v: string): number | null => {
    const m = /^v(\d+)$/.exec(v.trim());
    return m !== null ? Number(m[1]) : null;
  };
  const a = num(version); const b = num(floor);
  if (a === null || b === null) return false;
  return a >= b;
}
