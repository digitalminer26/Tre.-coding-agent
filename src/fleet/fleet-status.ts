/**
 * FLEET-STATUS — the read-only supervisor view behind the TUI's `/fleet`
 * command (docs/23-fleet-observability.md §4 Phase A).
 *
 * Phase A is PURELY a read-path: it NEVER writes to an episode directory
 * (no offset sidecars — the reads are direct bounded tail-window reads, so
 * not even a `.offset.json` appears next to a session file), never touches
 * graph/state/decisions/session files, and never intervenes in a worker
 * loop. It folds with the SAME engine P5
 * shipped in ./tail.ts — `JsonlTailer` (byte-exact bounded reads),
 * `projectSessionReplay` (entry-id dedup), `evidenceFromEntries` (the
 * §2 evidence fold), and `classifyWorkerState` (the §14.8 state machine) —
 * over the episode tree:
 *
 *   episodes root (default `~/.tre/episodes`, `--episodes-root` overrides)
 *     └─ <episodeId>/ state.json   (S6 task rows: status/pid/session/modelsTried)
 *                     graph.json   (goal + task list — identity-checked)
 *                     host.lease   (supervisor lease pid, JSON {pid})
 *                     sessions/<taskId>.jsonl   (the worker session — tailed)
 *
 * Liveness (§3.3): `processRunning` comes from a positive `kill(pid, 0)`
 * probe — ESRCH ⇒ confirmed gone (false), EPERM ⇒ alive-but-unconfirmable
 * (undefined, NEVER false), success ⇒ alive (true). `dead` therefore only
 * fires on positive confirmation (§14.8 I3).
 *
 * The reader follows the existing `/episode` discipline (docs/23 §3.5):
 * bounded descriptor-safe reads (regular-file + size gates, O_NONBLOCK),
 * single-line sanitization of every interpolated field, honest
 * "cannot render" lines over any missing/corrupt input — `fleetStatusText`
 * NEVER throws.
 */
import { closeSync, constants, fstatSync, openSync, readSync, readdirSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { kill } from "node:process";
import { GRAPH_SCHEMA_ID, STATE_SCHEMA_ID } from "../episode/journal.js";
import {
  classifyWorkerState,
  DEFAULT_STALE_AFTER_MS,
  emptyWorkerEvidence,
  evidenceFromEntries,
  projectSessionReplay,
  type SessionEntryShape,
  type TailedLine,
  type WorkerState,
  type WorkerStateEvidence,
} from "./tail.js";

/** Episode ids accepted by the supervisor side (episodeDir's contract). */
const EPISODE_SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Task statuses that mean "an operator should look" (non-terminal). */
const LIVE_TASK_STATUSES: ReadonlySet<string> = new Set(["queued", "ready", "running", "paused"]);

// ─────────────────────────── bounded reads ───────────────────────────

/** Max bytes read from any single episode JSON file (state/graph/lease).
 *  Same descriptor discipline as `episodeStatusText` (disc2 M1). */
const MAX_JSON_BYTES = 1024 * 1024;

/** Max session bytes folded per task PER SCAN (tail window, docs/23 §4
 *  "bounded tail window"). Oversize sessions degrade: only the window is
 *  folded, and the row carries a `truncated` disclosure. */
const MAX_SESSION_BYTES = 512 * 1024;

/** Hard caps on the scan itself (count-capped directory listings). */
const MAX_EPISODE_DIRS = 64;
const MAX_TASKS_PER_EPISODE = 64;

/** Global byte budget for one scan across ALL files (docs/23 §3.5: the
 *  view must stay cheap inside a live UI loop). Once exhausted, remaining
 *  sessions render honestly unclassified instead of reading more. */
const SCAN_READ_BUDGET = 32 * 1024 * 1024;

// Per-scan read-budget state. `scanFleet` resets it at entry; concurrent
// scans are not supported (a scan is sync, so two never interleave).
let budgetRemaining = SCAN_READ_BUDGET;
function budgetLeft(): number {
  return budgetRemaining;
}
function takeBudget(n: number): void {
  budgetRemaining = Math.max(0, budgetRemaining - n);
}

/** Read a whole (regular, bounded) file as text; undefined on ANY failure
 *  (absent, non-regular, oversize, unreadable). O_NONBLOCK so a FIFO can
 *  never hang the open; fstat gate refuses non-regular files. Counts
 *  against the per-scan read budget (docs/23 §3.5). */
function readBounded(path: string, maxBytes: number): string | undefined {
  if (budgetLeft() <= 0) return undefined;
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch {
    return undefined;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > maxBytes) return undefined;
    const buf = Buffer.alloc(st.size + 1);
    const n = readSync(fd, buf, 0, st.size + 1, 0);
    if (n > maxBytes) return undefined; // grew past the gate mid-read
    takeBudget(n);
    return buf.subarray(0, n).toString("utf8");
  } catch {
    return undefined;
  } finally {
    try { closeSync(fd); } catch { /* best-effort */ }
  }
}

/** Single-line sanitizer (mirrors episodeStatusText's `clean`). Control
 *  chars — including ANSI/OSC/BEL — can never forge a line. */
function clean(v: string): string {
  return v.replace(/[\u0000-\u001f\u007f-\u009f]/g, "␦").replace(/\n/g, "␦");
}

// ─────────────────────────── probe seam ───────────────────────────

/** §3.3 liveness probe: true = alive, false = ESRCH (confirmed gone),
 *  undefined = EPERM (alive but unconfirmable — never reported false). */
export type ProbeFn = (pid: number) => boolean | undefined;

export function defaultProbe(pid: number): boolean | undefined {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    kill(pid, 0);
    return true;
  } catch (err) {
    return (err as { code?: string }).code === "EPERM" ? undefined : false;
  }
}

// ─────────────────────────── input shapes ───────────────────────────

/** What the reader understands from state.json (S6 rows, tolerant). */
interface StateTaskRow {
  status?: unknown;
  pid?: unknown;
  session?: unknown;
  modelsTried?: unknown;
}
interface StateDoc {
  schema?: unknown;
  episodeId?: unknown;
  supervisorPid?: unknown;
  tasks?: unknown;
}

/** What the reader understands from graph.json (tolerant). */
interface GraphDoc {
  schema?: unknown;
  episodeId?: unknown;
  goal?: unknown;
  tasks?: { id?: unknown }[];
}

// ─────────────────────────── row/episode/report types ───────────────────────────

/** One task row of the fleet matrix (§4: one line per task). */
export interface FleetTaskRow {
  episodeId: string;
  taskId: string;
  /** state.json task status, or "-" when state.json was unreadable. */
  taskStatus: string;
  /** §14.8 classification (the engine's word, never a re-derivation). */
  state: WorkerState;
  /** classifyWorkerState detail (tool name / reason / warn kind). */
  detail: string;
  /** The §14.8 `classifiedFrom` audit string (§3.5: views show the WHY). */
  classifiedFrom: string;
  /** kill(pid,0): true alive · false confirmed gone · undefined unobserved. */
  processRunning: boolean | undefined;
  /** Task age: ms since the newest session-record timestamp. -1 unknown. */
  ageMs: number;
  /** Token totals from the evidence fold; -1 when no usage was recorded. */
  tokens: { input: number; output: number };
  /** True when the session file exceeded the tail window (disclosure). */
  truncated: boolean;
  /** True when the newest session record is older than staleAfterMs
   *  (measured against the scan's own clock). */
  stale: boolean;
  /** Honest per-task render note ("no session file", "session unreadable"). */
  note?: string;
  /** True when state.json recorded a model for this task (S6 `modelsTried`). */
  modelTried: boolean;
}

/** One episode in the scan. `error` set ⇒ an honest episode row. */
export interface FleetEpisodeView {
  episodeId: string;
  /** Episode goal (graph.json, identity-checked); undefined when absent. */
  goal?: string;
  /** Supervisor pid from state.json; undefined when absent/unreadable. */
  supervisorPid?: number;
  /** Host-lease pid; undefined when absent/unreadable. */
  leasePid?: number;
  /** True when the lease probe says the supervisor process is alive. */
  leaseAlive: boolean;
  /** True when state.json parsed AND bound to this episode id. */
  stateBound: boolean;
  /** Honest reason when state.json was absent/corrupt/foreign. */
  stateNote?: string;
  tasks: FleetTaskRow[];
  /** Episode-level failure (unreadable directory etc.) — tasks empty then. */
  error?: string;
}

export interface FleetScanResult {
  root: string;
  /** Scope filter that was applied. */
  scope: "live" | "all" | string;
  episodes: FleetEpisodeView[];
  /** Episode dirs capped at MAX_EPISODE_DIRS (disclosure line renders). */
  capped: boolean;
  /** Honest disclosure when the root listing itself failed (docs/23 §3.5). */
  rootError?: string;
  /** Rollup footer counts (docs/23 §4). */
  rollup: { episodes: number; tasks: number; unknown: number; stale: number };
}

export interface FleetScanOptions {
  /** Scope: "live" (default) | "all" | a single episode id. */
  scope?: "live" | "all" | string;
  /** Episode ids force-included in the "live" scope even when not live
   *  themselves (the TUI passes its bound episode — docs/23 §3.2). */
  include?: string[];
  /** Staleness window (default §14.8 300 s). */
  staleAfterMs?: number;
  /** Clock (tests inject). Default Date.now. */
  now?: () => number;
  /** Liveness probe (tests inject). Default `defaultProbe`. */
  probe?: ProbeFn;
}

// ─────────────────────────── the scan ───────────────────────────

/**
 * Scan the episode tree and classify every task. Synchronous and bounded;
 * per-episode failures degrade to honest rows. `scope`:
 *  - "live" (default): bound episodes = live lease OR a non-terminal task;
 *  - "all": every safe episode dir;
 *  - "<episodeId>": exactly one episode (missing dir renders an honest row).
 */
export function scanFleet(root: string, opts?: FleetScanOptions): FleetScanResult {
  budgetRemaining = SCAN_READ_BUDGET; // fresh per-scan budget
  const now = opts?.now ?? Date.now;
  const probe = opts?.probe ?? defaultProbe;
  const staleAfterMs = opts?.staleAfterMs ?? DEFAULT_STALE_AFTER_MS;
  const scope = opts?.scope ?? "live";
  const t0 = now();

  const episodes: FleetEpisodeView[] = [];
  let capped = false;

  if (scope !== "live" && scope !== "all") {
    // Single-episode drill-down. Unsafe ids are an honest row, never a throw.
    if (!EPISODE_SAFE_ID.test(scope)) {
      episodes.push(badEpisode(scope, `invalid episode id '${clean(scope)}'`));
    } else {
      episodes.push(scanEpisode(join(root, scope), scope, t0, staleAfterMs, probe));
    }
    return finish(root, scope, episodes, capped);
  }

  let names: string[];
  try {
    names = readdirSync(root);
  } catch (err) {
    const e = err as NodeJS.ErrnoException;
    // ENOENT (no episodes dir yet) is an honest empty scan; anything else
    // (EPERM etc.) is disclosed on the result, never swallowed (docs/23 §3.5).
    const result = finish(root, scope, [], false);
    if (e.code !== undefined && e.code !== "ENOENT") result.rootError = `root unreadable (${e.code})`;
    else if (e.code === "ENOENT") result.rootError = "no episodes directory";
    return result;
  }
  const include = new Set((opts?.include ?? []).filter((id) => EPISODE_SAFE_ID.test(id)));
  const safe = names.filter((n) => EPISODE_SAFE_ID.test(n)).sort();
  const selected = safe.slice(0, MAX_EPISODE_DIRS);
  capped = safe.length > selected.length;
  for (const id of selected) {
    const ep = scanEpisode(join(root, id), id, t0, staleAfterMs, probe);
    if (scope === "all") {
      episodes.push(ep);
    } else if (isLive(ep) || include.has(id)) {
      // §3.2: the bound episode is always shown in the live scope, even
      // when it is not itself live (the operator is looking at it).
      episodes.push(ep);
    }
  }
  // Included ids absent from the listing still render honestly (the
  // operator's bound episode may simply not be started yet).
  if (scope === "live") {
    for (const id of include) {
      if (!selected.includes(id)) episodes.push(scanEpisode(join(root, id), id, t0, staleAfterMs, probe));
    }
  }
  return finish(root, scope, episodes, capped);
}

function finish(
  root: string,
  scope: string,
  episodes: FleetEpisodeView[],
  capped: boolean,
): FleetScanResult {
  let tasks = 0;
  let unknown = 0;
  let stale = 0;
  for (const ep of episodes) {
    for (const t of ep.tasks) {
      tasks++;
      if (t.state === "unknown") unknown++;
      if (t.stale) stale++;
    }
  }
  return { root, scope, episodes, capped, rollup: { episodes: episodes.length, tasks, unknown, stale } };
}

/** §3.2 live scope: live lease, or any non-terminal task row. */
function isLive(ep: FleetEpisodeView): boolean {
  if (ep.error) return false;
  if (ep.leaseAlive) return true;
  return ep.tasks.some((t) => LIVE_TASK_STATUSES.has(t.taskStatus));
}

function badEpisode(episodeId: string, error: string): FleetEpisodeView {
  return {
    episodeId: clean(episodeId),
    leaseAlive: false,
    stateBound: false,
    tasks: [],
    error,
  };
}

function scanEpisode(
  epDir: string,
  episodeId: string,
  t0: number,
  staleAfterMs: number,
  probe: ProbeFn,
): FleetEpisodeView {
  const view: FleetEpisodeView = {
    episodeId,
    leaseAlive: false,
    stateBound: false,
    tasks: [],
  };

  // graph.json — goal, identity-checked against the directory name.
  const graph = parseJson<GraphDoc>(readBounded(join(epDir, "graph.json"), MAX_JSON_BYTES));
  if (
    graph !== undefined &&
    graph.schema === GRAPH_SCHEMA_ID &&
    graph.episodeId === episodeId &&
    typeof graph.goal === "string"
  ) {
    view.goal = clean(graph.goal).slice(0, 72);
  }

  // host.lease — JSON {pid} when readable; probe tells us if the supervisor lives.
  const lease = parseJson<{ pid?: unknown }>(readBounded(join(epDir, "host.lease"), MAX_JSON_BYTES));
  const leasePid = coercePid(lease?.pid);
  if (leasePid !== undefined) {
    view.leasePid = leasePid;
    view.leaseAlive = probe(leasePid) === true;
  }

  // state.json — bounded, schema- AND identity-checked (a foreign cache
  // must never render as this episode; disc2 M2 discipline).
  const rawState = readBounded(join(epDir, "state.json"), MAX_JSON_BYTES);
  if (rawState === undefined) {
    // Absent state.json is a scaffolded-but-unstarted episode: still show
    // the lease/goal, and say so honestly.
    view.stateNote = "no state.json";
    return view;
  }
  const state = parseJson<StateDoc>(rawState);
  if (
    state === undefined ||
    state.schema !== STATE_SCHEMA_ID ||
    state.episodeId !== episodeId ||
    state.tasks === null ||
    typeof state.tasks !== "object" ||
    Array.isArray(state.tasks)
  ) {
    const why = state === undefined ? "malformed" : "foreign/corrupt";
    view.stateNote = `state.json ${why} (journal remains authority)`;
    return view;
  }
  view.stateBound = true;
  const supPid = coercePid(state.supervisorPid);
  if (supPid !== undefined) view.supervisorPid = supPid;

  const taskMap = state.tasks as Record<string, StateTaskRow | null>;
  const taskIds = Object.keys(taskMap).sort((a, b) => a.localeCompare(b));
  let shownIds = taskIds;
  let taskCapNote = false;
  if (taskIds.length > MAX_TASKS_PER_EPISODE) {
    shownIds = taskIds.slice(0, MAX_TASKS_PER_EPISODE);
    taskCapNote = true;
  }
  for (const taskId of shownIds) {
    view.tasks.push(scanTask(episodeId, taskId, taskMap[taskId] ?? null, epDir, t0, staleAfterMs, probe));
  }
  if (taskCapNote) {
    view.tasks.push({
      episodeId,
      taskId: "(truncated)",
      taskStatus: "-",
      state: "unknown",
      detail: "",
      classifiedFrom: `task list capped at ${MAX_TASKS_PER_EPISODE}`,
      processRunning: undefined,
      ageMs: -1,
      tokens: { input: -1, output: -1 },
      truncated: true,
      stale: false,
      modelTried: false,
    });
  }
  return view;
}

function coercePid(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isInteger(v) && v > 0) return v;
  return undefined;
}

function parseJson<T>(raw: string | undefined): T | undefined {
  if (raw === undefined) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    return parsed as T;
  } catch {
    return undefined;
  }
}

/** Fold one task's session file and classify it. NEVER throws. */
function scanTask(
  episodeId: string,
  taskId: string,
  row: StateTaskRow | null,
  epDir: string,
  t0: number,
  staleAfterMs: number,
  probe: ProbeFn,
): FleetTaskRow {
  const taskStatus =
    row !== null && typeof row === "object" && typeof row.status === "string" && row.status !== ""
      ? clean(row.status)
      : "-";
  const pid = row !== null && typeof row === "object" ? coercePid(row.pid) : undefined;
  const processRunning = pid === undefined ? undefined : probe(pid);

  const base: FleetTaskRow = {
    episodeId,
    taskId: clean(taskId),
    taskStatus,
    state: "unknown",
    detail: "",
    classifiedFrom: "no entries",
    processRunning,
    ageMs: -1,
    tokens: { input: -1, output: -1 },
    truncated: false,
    stale: false,
    modelTried:
      row !== null && typeof row === "object" && Array.isArray(row.modelsTried) && row.modelsTried.length > 0,
  };

  // Session file: state.json's `session` is the cache hint (S6); the
  // default layout is sessions/<taskId>.jsonl.
  let raw: string | undefined;
  const hint = row !== null && typeof row === "object" && typeof row.session === "string" ? row.session : undefined;
  const candidates: string[] = [];
  if (hint !== undefined) {
    if (hint.startsWith("/")) candidates.push(hint);
    else if (EPISODE_SAFE_ID.test(hint)) candidates.push(join(epDir, "sessions", `${hint}.jsonl`));
    else if (!hint.includes("..") && /^[A-Za-z0-9._/-]+\.jsonl$/.test(hint)) candidates.push(join(epDir, hint));
  }
  candidates.push(join(epDir, "sessions", `${taskId}.jsonl`));
  for (const p of candidates) {
    raw = readBoundedTail(p, MAX_SESSION_BYTES);
    if (raw !== undefined) {
      base.truncated = mayBeTruncated(p) || budgetLeft() <= 0;
      break;
    }
  }
  if (raw === undefined) {
    base.note = budgetLeft() <= 0
      ? "not read (scan byte budget exhausted — /fleet <episodeId> for a focused view)"
      : candidates.length === 0 ? "no session path" : "no session file (unreadable or absent)";
    return classifyInto(base, undefined, t0, staleAfterMs);
  }

  const entries: SessionEntryShape[] = [];
  let sawDedupCollision = false;
  // Fold through the engine: lines → projection (dedup) → evidence.
  const lines = raw
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  const tailed: TailedLine[] = lines.map((text, i) => {
    let json: Record<string, unknown> | null = null;
    try {
      const v = JSON.parse(text) as unknown;
      if (v !== null && typeof v === "object" && !Array.isArray(v)) json = v as Record<string, unknown>;
    } catch {
      /* torn/invalid line: counted as seen, dropped — same as the P5 tailer */
    }
    return {
      text,
      offset: i,
      json,
      id:
        json !== null && typeof json.id === "string" && json.id.length > 0
          ? json.id
          : fingerprintLine(text),
      resume: false,
    };
  });
  const projection = projectSessionReplay(tailed);
  sawDedupCollision = projection.duplicates.length > 0;
  for (const r of projection.replay) entries.push(r.entry);
  const evidence = entries.length > 0 ? evidenceFromEntries(entries) : undefined;
  if (sawDedupCollision && evidence !== undefined) {
    // Dedup happened — fold once, disclosure rides the note.
    base.note = `deduped ${projection.duplicates.length} duplicate entr${projection.duplicates.length === 1 ? "y" : "ies"}`;
  }
  return classifyInto(base, evidence, t0, staleAfterMs);
}

/** Read the LAST maxBytes of a regular file (a true tail window). The
 *  first newline after the window start is dropped (torn first line). */
function readBoundedTail(path: string, maxBytes: number): string | undefined {
  if (budgetLeft() <= 0) return undefined;
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch {
    return undefined;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return undefined;
    const size = st.size;
    const start = size > maxBytes ? size - maxBytes : 0;
    const len = Math.min(size - start, budgetLeft());
    const buf = Buffer.alloc(len + 1);
    const n = readSync(fd, buf, 0, len + 1, size - len);
    takeBudget(n);
    let text = buf.subarray(0, Math.min(n, len)).toString("utf8");
    if (size - len > 0 || size > maxBytes) {
      // Window start (budget or maxBytes) landed mid-file: drop the torn head.
      const nl = text.indexOf("\n");
      text = nl === -1 ? "" : text.slice(nl + 1);
    }
    return text;
  } catch {
    return undefined;
  } finally {
    try { closeSync(fd); } catch { /* best-effort */ }
  }
}

function mayBeTruncated(path: string): boolean {
  try {
    return statSync(path).size > MAX_SESSION_BYTES;
  } catch {
    return false;
  }
}

/** Dedup-key fallback for id-less lines — same shape as the P5 tailer's
 *  own content fingerprint (stable for identical text). */
function fingerprintLine(s: string): string {
  return `fp-${createHash("sha256").update(s).digest("hex").slice(0, 16)}`;
}

/** Run the §14.8 machine on the fold and fill the row. The classification
 *  call is the ENGINE's (`classifyWorkerState`) — the view re-derives
 *  nothing (§3.5). `processRunning` is forwarded exactly as probed:
 *  undefined never coerces to false (I3). */
function classifyInto(
  base: FleetTaskRow,
  evidence: WorkerStateEvidence | undefined,
  t0: number,
  staleAfterMs: number,
): FleetTaskRow {
  const cls = classifyWorkerState(evidence ?? emptyWorkerEvidence(), {
    processRunning: base.processRunning,
  });
  const row: FleetTaskRow = {
    ...base,
    state: cls.state,
    detail: clean(cls.detail).slice(0, 40),
    classifiedFrom: clean(cls.classifiedFrom),
  };
  if (evidence !== undefined) {
    if (evidence.lastRecordTimestamp !== null) {
      row.ageMs = Math.max(0, t0 - evidence.lastRecordTimestamp);
      row.stale = row.ageMs > staleAfterMs;
    }
    row.tokens = { input: evidence.usageInput, output: evidence.usageOutput };
  } else if (row.note === undefined) {
    row.note = "no evidence (empty session)";
  }
  return row;
}

// ─────────────────────────── rendering ───────────────────────────

const MAX_ROW = 79; // TUI info items hard-wrap at 80.

function clip(s: string, w: number): string {
  return s.length <= w ? s : s.slice(0, w - 1) + "…";
}

/** Human age — "—" unknown, else s/m/h/d. */
function ageLabel(ms: number): string {
  if (ms < 0) return "—";
  const s = Math.floor(ms / 1000);
  if (s < 120) return `${s}s`;
  if (s < 7200) return `${Math.floor(s / 60)}m`;
  if (s < 172800) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

/** Token compact label — in/out; "—" when usage was never recorded. */
function tokLabel(t: { input: number; output: number }): string {
  if (t.input < 0 && t.output < 0) return "—";
  const k = (n: number): string => (n >= 1000 ? `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}k` : `${n}`);
  return `${k(Math.max(0, t.input))}/${k(Math.max(0, t.output))}`;
}

function liveLabel(p: boolean | undefined): string {
  return p === true ? "alive" : p === false ? "gone" : "unobs";
}

/**
 * Render the scan (§4's one-line-per-task matrix + rollup footer). Lines
 * are ≤ 79 chars; every interpolated field is sanitized upstream.
 */
export function renderFleet(result: FleetScanResult): string[] {
  const lines: string[] = [];
  lines.push(`fleet · ${clip(clean(result.root), MAX_ROW - 8)} · scope=${clean(result.scope)}`);
  if (result.rootError !== undefined) {
    lines.push(`(${clean(result.rootError)})`);
  }
  if (result.episodes.length === 0) {
    lines.push(result.scope === "live" && result.rootError === undefined
      ? "(no live episodes — /fleet all lists every episode dir)"
      : "(no episodes)");
    lines.push(rollupLine(result));
    return lines.map(clipRow);
  }
  for (const ep of result.episodes) {
    lines.push("");
    if (ep.error !== undefined) {
      lines.push(clip(`${ep.episodeId}  ERROR ${ep.error}`, MAX_ROW));
      continue;
    }
    const sup = ep.supervisorPid !== undefined ? `sup ${ep.supervisorPid}${ep.leaseAlive ? " (lease alive)" : ""}` : ep.leaseAlive ? "lease alive" : "no lease";
    lines.push(clip(`${ep.episodeId}  ${sup}${ep.goal !== undefined ? `  ${ep.goal}` : ""}`, MAX_ROW));
    if (ep.stateNote !== undefined) {
      lines.push(clip(`  ${ep.stateNote}`, MAX_ROW));
      continue;
    }
    if (ep.tasks.length === 0) {
      lines.push("  (no tasks recorded)");
      continue;
    }
    for (const t of ep.tasks) {
      const stateCol = t.detail === "" ? t.state : `${t.state}:${t.detail}`;
      const flags = [
        t.stale ? "stale" : undefined,
        t.truncated ? "tail-trunc" : undefined,
      ].filter((x): x is string => x !== undefined);
      const tail = [
        `age=${ageLabel(t.ageMs)}`,
        `tok=${tokLabel(t.tokens)}`,
        liveLabel(t.processRunning),
        ...flags,
        t.note !== undefined ? clean(t.note) : undefined,
      ].join(" ");
      lines.push(
        clip(
          `  ${clip(t.taskId, 14).padEnd(14)} ${clip(stateCol, 14).padEnd(14)} ${tail}`,
          MAX_ROW,
        ),
      );
    }
  }
  if (result.capped) lines.push(`(episode listing capped at ${MAX_EPISODE_DIRS} — refine with /fleet <episodeId>)`);
  lines.push("");
  lines.push(rollupLine(result));
  return lines.map(clipRow);
}

function rollupLine(result: FleetScanResult): string {
  const r = result.rollup;
  return `${r.episodes} episodes · ${r.tasks} tasks · ${r.unknown} unknown · ${r.stale} stale`;
}

function clipRow(l: string): string {
  return l.length <= MAX_ROW ? l : l.slice(0, MAX_ROW - 1) + "…";
}

/**
 * Full command text for `/fleet [all|<episodeId>]` — scan + render, with
 * the root-level failure disclosed as text (the TUI info surface wants a
 * string; NEVER throws, docs/23 §3.5).
 */
export function fleetStatusText(
  root: string,
  opts?: FleetScanOptions,
): string {
  let result: FleetScanResult;
  try {
    result = scanFleet(root, opts);
  } catch (err) {
    // scanFleet's only throw path is a hostile root path itself.
    return `fleet: cannot read root ${clean(root)} (${(err as Error).message})`;
  }
  return renderFleet(result).join("\n");
}
