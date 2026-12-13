/**
 * FLEET-STATUS — the read-only supervisor view behind the TUI's `/fleet`
 * command (docs/23-fleet-observability.md §4 Phase A).
 *
 * Phase A is PURELY a read-path: it NEVER writes to an episode directory
 * (no offset sidecars — the reads are direct bounded tail-window reads, so
 * not even a `.offset.json` appears next to a session file), never touches
 * graph/state/decisions/session files, and never intervenes in a worker
 * loop. It folds with the SAME engine P5
 * shipped in ../fleet/tail.ts — `JsonlTailer` (byte-exact bounded reads),
 * This module lives OUTSIDE the src/fleet/ compartment (docs/23 §4.1) as
 * the ONE sanctioned external consumer of the P5 primitives: src/fleet/
 * itself imports only node: builtins and its own siblings (guard:
 * test/fleet-tail.test.ts). The journal import below is schema-id STRING
 * CONSTANTS only (`GRAPH_SCHEMA_ID`/`STATE_SCHEMA_ID`); this module is a
 * read-only consumer of episode files (guard: test/episode-journal.test.ts).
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
 * Phase C-lite (docs/23 §6): when a managed worker publishes a FRESH
 * live marker (`<epDir>/live/<taskId>.live.json`, 60 s freshness), its
 * ephemeral phase (`thinking`/`tool`/`await-approval`) is supplied to
 * the classifier — this is the ONLY reader-side lift of the
 * post-toolResult `unknown` residue, and it rests on the worker's own
 * heartbeat, never on silence. Stale/absent/corrupt markers contribute
 * NOTHING (undefined ⇒ current behavior). The marker is confined to the
 * episode dir like every other candidate path (realpath; a symlink
 * escape reads as absent) and parsed tolerantly — a foreign/corrupt
 * marker degrades to absence, never a row error.
 *
 * The reader follows the existing `/episode` discipline (docs/23 §3.5):
 * bounded descriptor-safe reads (regular-file + size gates, O_NONBLOCK),
 * single-line sanitization of every interpolated field, honest
 * "cannot render" lines over any missing/corrupt input — `fleetStatusText`
 * NEVER throws.
 */
import { closeSync, constants, fstatSync, opendirSync, openSync, readSync, realpathSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, sep } from "node:path";
import { kill } from "node:process";
import { GRAPH_SCHEMA_ID, STATE_SCHEMA_ID } from "../episode/journal.js";
import {
  classifyOptionsFromLiveMarker,
  classifyWorkerState,
  DEFAULT_STALE_AFTER_MS,
  emptyWorkerEvidence,
  evidenceFromEntries,
  LIVE_MARKER_STALE_MS,
  projectSessionReplay,
  type LiveMarkerRecord,
  type SessionEntryShape,
  type TailedLine,
  type WorkerState,
  type WorkerStateEvidence,
} from "../fleet/tail.js";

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

/** Phase C-lite (docs/23 §6): live-marker file cap. A marker is a small
 *  JSON heartbeat (identity + phase); anything past 64 KiB is not a
 *  marker this reader trusts. */
const MAX_MARKER_BYTES = 64 * 1024;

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
  // Only ESRCH reports "gone" (§14.8 I3: `dead` needs POSITIVELY CONFIRMED
  // process loss). An invalid pid (non-integer / ≤0 / out of range —
  // kill(2**32, 0) throws ERR_INVALID_ARG_TYPE, NOT ESRCH) or any other
  // inconclusive error (EPERM, EINVAL, …) is UNOBSERVED, never false: a
  // probe FAILURE must never be misread as a confirmed death.
  if (!Number.isInteger(pid) || pid <= 0) return undefined;
  try {
    kill(pid, 0);
    return true;
  } catch (err) {
    return (err as { code?: string }).code === "ESRCH" ? false : undefined;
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
  /** True for the synthetic "(truncated)" cap marker row — a disclosure,
   *  NOT a task: excluded from live membership and from rollup task counts. */
  pseudo?: boolean;
  /** Phase C-lite (docs/23 §6): true when the classification rested on a
   *  FRESH live marker's ephemeral phase (the reason rides
   *  `classifiedFrom`). Absent/false ⇒ persisted evidence only. */
  fromLiveMarker?: boolean;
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
  /** True when state.json listed more tasks than MAX_TASKS_PER_EPISODE
   *  (the "(truncated)" marker row renders; live membership still used
   *  EVERY task status — see scanEpisode). */
  tasksTruncated?: boolean;
  /** Total task count in state.json (before the render cap). */
  taskCount?: number;
  /** True when ANY task in state.json (including beyond the render cap)
   *  has a non-terminal status — the §3.2 live-membership signal,
   *  computed from the FULL status list, never the rendered slice. */
  hasLiveTask?: boolean;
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

  let selected: string[];
  try {
    const listed = listEpisodeDirsCapped(root);
    selected = listed.dirs;
    capped = listed.capped;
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
  // Deterministic episode order (cycle-2 audit finding 3): opendir
  // order is filesystem-dependent, so sort the (≤ cap) selection
  // before scanning — result order is stable run-to-run. The capped
  // stop condition in listEpisodeDirsCapped is unchanged (which
  // episodes fall beyond the cap stays listing-order, and the capped
  // disclosure says so).
  selected.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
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

/**
 * Bounded episodes-root listing (docs/23 §3.5): iterate the directory
 * handle ENTRY BY ENTRY — never materializing the whole name list — and
 * CLOSE the handle as soon as we hold MAX_EPISODE_DIRS directories (plus
 * proof that one more exists, for the capped disclosure). Only
 * DIRECTORIES count as episodes (an entry's Dirent `isDirectory()` —
 * plus `isSymbolicLink()`: Node reports a symlink-to-dir as
 * isDirectory=false/isSymbolicLink=true, and an episode dir reached
 * through a symlink is still an episode dir; scanEpisode's
 * identity/bounded-read gates judge the target, so a stray symlink to
 * a non-episode degrades to an honest "no state.json" row rather than
 * vanishing undisclosed — cycle-2 audit finding 4); a stray FILE
 * under the root is skipped, never counted as an episode.
 * Entries are collected in listing order and STOPPED under the cap, so
 * the caller sorts the (≤ cap) selection for display; when the tree is
 * bigger than the cap, which episodes show is listing order — the
 * capped disclosure says so and points at /fleet <episodeId>.
 */
function listEpisodeDirsCapped(root: string): { dirs: string[]; capped: boolean } {
  const dirs: string[] = [];
  const dir = opendirSync(root);
  try {
    let entry;
    while ((entry = dir.readSync()) !== null) {
      if (!EPISODE_SAFE_ID.test(entry.name)) continue;
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      if (dirs.length >= MAX_EPISODE_DIRS) {
        // One more episode dir exists beyond the cap: disclose, stop.
        return { dirs, capped: true };
      }
      dirs.push(entry.name);
    }
  } finally {
    try { dir.closeSync(); } catch { /* best-effort */ }
  }
  return { dirs, capped: false };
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
      if (t.pseudo) continue; // cap marker: a disclosure, never a task
      tasks++;
      if (t.state === "unknown") unknown++;
      if (t.stale) stale++;
    }
  }
  return { root, scope, episodes, capped, rollup: { episodes: episodes.length, tasks, unknown, stale } };
}

/** §3.2 live scope: live lease, or any non-terminal task row. The
 *  pseudo cap-marker row carries taskStatus "-" and would never match —
 *  and scanEpisode sets `hasLiveTask` from ALL state statuses (not the
 *  rendered slice), so a truncated episode is live iff ANY of its tasks
 *  is. The row scan is kept as the lease-free fast path for uncapped
 *  episodes. */
function isLive(ep: FleetEpisodeView): boolean {
  if (ep.error) return false;
  if (ep.leaseAlive) return true;
  if (ep.hasLiveTask === true) return true;
  return ep.tasks.some((t) => !t.pseudo && LIVE_TASK_STATUSES.has(t.taskStatus));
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
  view.taskCount = taskIds.length;
  // Live membership (§3.2) is decided from EVERY task status in state.json
  // — never from the rendered (capped) slice: 64 done + 1 running beyond
  // the cap is a live episode.
  view.hasLiveTask = taskIds.some((id) => {
    const r = taskMap[id];
    return r !== null && typeof r === "object" && typeof r.status === "string" && LIVE_TASK_STATUSES.has(r.status);
  });
  let shownIds = taskIds;
  let taskCapNote = false;
  if (taskIds.length > MAX_TASKS_PER_EPISODE) {
    shownIds = taskIds.slice(0, MAX_TASKS_PER_EPISODE);
    taskCapNote = true;
  }
  for (const taskId of shownIds) {
    view.tasks.push(scanTask(episodeId, taskId, taskMap[taskId] ?? null, epDir, t0, staleAfterMs, probe));
  }
  view.tasksTruncated = taskCapNote;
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
      pseudo: true,
    });
  }
  return view;
}

/** Outcome of confining one session candidate (tri-state, cycle-3 audit):
 *  a plain ABSENT file is NOT an escaping hint and must render as such. */
type EpisodeConfinement = "confined" | "refused" | "absent";

/**
 * Confine a session candidate to the episode dir (the
 * workerPromptDeliveryEnv pattern): realpath BOTH sides and require
 * the candidate's real path to be the episode dir itself or under it.
 * Applied to EVERY candidate — absolute hints, resolved-relative hints
 * and the default path alike — so a symlink at the file itself OR at
 * the `sessions/` dir that escapes the episode dir refuses (cycle-2
 * audit: the relative and default vectors slipped the absolute-only
 * confinement), while a symlink staying INSIDE the episode dir still
 * resolves and reads.
 * Tri-state (cycle-3 audit): ENOENT — and ENOTDIR (accept-fix minor:
 * a regular-file parent component, e.g. `package.json/x`, can never
 * resolve to a real file, so it is absence like ENOENT, not an escape)
 * on realpath is plain ABSENCE (the
 * not-yet-started case), NOT a hostile escape — absence flows through
 * as a candidate the reader will honestly fail on, so the note stays
 * "no session file (unreadable or absent)". "refused" (the only
 * refused-flag trigger) means a REAL candidate resolved outside the
 * episode dir: never read, evidence contributes nothing. An exotic
 * failure on the episode realpath (EACCES/EMFILE) stays "refused" —
 * confinement could not be established, which is the honest reading
 * (an ENOENT there means the episode dir vanished mid-scan and is
 * indistinguishable from candidate absence anyway).
 */
function confineToEpisodeDir(epDir: string, candidate: string): { path?: string; verdict: EpisodeConfinement } {
  try {
    const epReal = realpathSync(epDir);
    try {
      const candReal = realpathSync(candidate);
      if (candReal === epReal || candReal.startsWith(epReal + sep)) return { path: candReal, verdict: "confined" };
      return { verdict: "refused" };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return { verdict: "absent" };
      return { verdict: "refused" };
    }
  } catch {
    return { verdict: "refused" };
  }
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

/**
 * Phase C-lite (docs/23 §6): read this task's live marker
 * (`<epDir>/live/<taskId>.live.json`) tolerantly. Confined to the
 * episode dir (realpath — a symlink escaping the episode dir reads as
 * absent, never followed); bounded (MAX_MARKER_BYTES); tolerant parse
 * (schema + identity + heartbeat must check out, phase must be in the
 * closed set — a corrupt/foreign marker is ABSENCE, never a guess).
 * Returns undefined on ANY failure. Freshness is judged by the caller
 * (`classifyOptionsFromLiveMarker` gates on `fresh`).
 */
function readTaskLiveMarker(epDir: string, taskId: string, t0: number): LiveMarkerRecord | undefined {
  const confined = confineToEpisodeDir(epDir, join(epDir, "live", `${taskId}.live.json`));
  if (confined.verdict !== "confined" || confined.path === undefined) return undefined;
  const raw = readBounded(confined.path, MAX_MARKER_BYTES);
  if (raw === undefined) return undefined;
  const doc = parseJson<{ schema?: unknown; workerId?: unknown; pid?: unknown; heartbeatTs?: unknown; phase?: unknown; toolName?: unknown; episodeId?: unknown; commandFingerprint?: unknown; startedAt?: unknown }>(raw);
  if (doc === undefined || doc.schema !== "tre.live.v1") return undefined;
  if (typeof doc.workerId !== "string" || doc.workerId !== taskId) return undefined;
  if (typeof doc.pid !== "number" || !Number.isInteger(doc.pid) || doc.pid <= 0) return undefined;
  if (typeof doc.heartbeatTs !== "number" || !Number.isFinite(doc.heartbeatTs)) return undefined;
  const ageMs = Math.max(0, t0 - doc.heartbeatTs);
  const record: LiveMarkerRecord = {
    workerId: doc.workerId,
    pid: doc.pid,
    commandFingerprint: typeof doc.commandFingerprint === "string" ? doc.commandFingerprint : "",
    startedAt: typeof doc.startedAt === "number" && Number.isFinite(doc.startedAt) ? doc.startedAt : 0,
    heartbeatTs: doc.heartbeatTs,
    fresh: ageMs <= LIVE_MARKER_STALE_MS,
    ageMs,
  };
  if (typeof doc.episodeId === "string") record.episodeId = doc.episodeId;
  if (
    typeof doc.phase === "string" &&
    (doc.phase === "thinking" || doc.phase === "tool" || doc.phase === "await-approval")
  ) {
    record.phase = doc.phase;
    if (typeof doc.toolName === "string" && doc.toolName.length > 0) {
      record.toolName = doc.toolName.slice(0, 64);
    }
  }
  return record;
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
  // default layout is sessions/<taskId>.jsonl. EVERY candidate
  // resolves INSIDE the episode dir (§3.5 descriptor discipline):
  // absolute hints, resolved relative hints, the safe-id default AND
  // the default layout path all pass through realpath confinement
  // (confineToEpisodeDir) — a symlink at the file or at `sessions/`
  // itself that escapes the episode dir is refused and contributes
  // NO evidence; an inside-symlink stays readable. The confinement on
  // the resolved candidate also covers the `sessions/`-itself-a-
  // symlink vector (the realpath follows it out). Confinement is
  // TRI-STATE (cycle-3 audit): a candidate that is simply ABSENT is
  // not an escape — it flows on as a candidate the reader fails on
  // honestly ("no session file (unreadable or absent)"), while only a
  // REAL candidate resolving outside the episode dir sets the refused
  // flags and the "(refused)" note.
  //
  // taskId gate (§3.5, cycle-2 audit finding 2): the taskId key is
  // hostile state.json input (Object.keys) — a key like
  // "../../planted" would traverse out of the episode dir via the
  // default path. A nonconforming key never builds a path AT ALL:
  // hints are skipped and only the refused note renders.
  let raw: string | undefined;
  let sessionRefused = false;
  if (!EPISODE_SAFE_ID.test(taskId)) {
    base.note = "session hint outside episode dir (refused)";
    return classifyInto(base, undefined, t0, staleAfterMs, undefined);
  }
  const hint = row !== null && typeof row === "object" && typeof row.session === "string" ? row.session : undefined;
  const candidates: string[] = [];
  let hintRefused = false;
  // An ABSENT confinement verdict never reaches the reader as a
  // candidate (a candidate is pushed only after its REAL path is
  // verified inside the episode dir — the cycle-2 invariant); it is
  // remembered here so the note can tell "nothing existed" from
  // "no path was ever built".
  let sawAbsent = false;
  if (hint !== undefined) {
    if (hint.startsWith("/")) {
      const confined = confineToEpisodeDir(epDir, hint);
      if (confined.verdict === "confined") candidates.push(confined.path!);
      else if (confined.verdict === "refused") hintRefused = true;
      else sawAbsent = true;
    } else if (EPISODE_SAFE_ID.test(hint)) {
      // Safe-id stem: sessions/<stem>.jsonl under the episode dir —
      // still realpath-confined below (sessions/link.jsonl escape).
      const confined = confineToEpisodeDir(epDir, join(epDir, "sessions", `${hint}.jsonl`));
      if (confined.verdict === "confined") candidates.push(confined.path!);
      else if (confined.verdict === "refused") hintRefused = true;
      else sawAbsent = true;
    } else if (!hint.includes("..") && /^[A-Za-z0-9._/-]+\.jsonl$/.test(hint)) {
      // Relative path: resolved against the episode dir, then confined
      // exactly like the absolute branch (sessions/link.jsonl escape).
      const confined = confineToEpisodeDir(epDir, join(epDir, hint));
      if (confined.verdict === "confined") candidates.push(confined.path!);
      else if (confined.verdict === "refused") hintRefused = true;
      else sawAbsent = true;
    }
  }
  // Default layout path — confined like every other candidate (the
  // file-symlink and sessions/-dir-symlink escapes).
  {
    const confined = confineToEpisodeDir(epDir, join(epDir, "sessions", `${taskId}.jsonl`));
    if (confined.verdict === "confined") candidates.push(confined.path!);
    else if (confined.verdict === "refused") sessionRefused = true;
    else sawAbsent = true; // the not-yet-started case
  }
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
      : hintRefused || sessionRefused
        ? "session hint outside episode dir (refused)"
        : candidates.length === 0 && !sawAbsent
          ? "no session path"
          : "no session file (unreadable or absent)";
    // Phase C-lite: a readable session is what the marker supplements —
    // no session evidence means nothing to classify WITH the phase
    // (a fresh marker alone does not manufacture a state; `no entries`
    // stays honest). The marker read is skipped entirely here.
    return classifyInto(base, undefined, t0, staleAfterMs, undefined);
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
  // Phase C-lite: supply ephemeral flags from a FRESH live marker only
  // (stale/absent/corrupt ⇒ undefined ⇒ current behavior). The probe's
  // processRunning outranks the marker's (classifyInto merges so); the
  // marker never asserts death (I3).
  const marker = evidence !== undefined ? readTaskLiveMarker(epDir, taskId, t0) : undefined;
  return classifyInto(base, evidence, t0, staleAfterMs, marker);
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
 *  undefined never coerces to false (I3). A Phase C-lite live marker
 *  (fresh only — `classifyOptionsFromLiveMarker` yields {} otherwise)
 *  supplies the ephemeral flags as the DEFAULT: the probe's
 *  `processRunning` is forwarded exactly as probed and outranks the
 *  marker's liveness claim; the marker never asserts death. */
function classifyInto(
  base: FleetTaskRow,
  evidence: WorkerStateEvidence | undefined,
  t0: number,
  staleAfterMs: number,
  marker?: LiveMarkerRecord,
): FleetTaskRow {
  const markerOpts = classifyOptionsFromLiveMarker(marker);
  const cls = classifyWorkerState(evidence ?? emptyWorkerEvidence(), {
    processRunning: base.processRunning ?? markerOpts.processRunning,
    toolRunning: markerOpts.toolRunning,
    toolName: markerOpts.toolName,
    awaitApproval: markerOpts.awaitApproval,
    llmStreaming: markerOpts.llmStreaming,
  });
  const row: FleetTaskRow = {
    ...base,
    state: cls.state,
    detail: clean(cls.detail).slice(0, 40),
    classifiedFrom: clean(cls.classifiedFrom),
  };
  // Phase C-lite disclosure: set exactly when a fresh marker's ephemeral
  // flags were supplied (the classifiedFrom reason names it); persisted-
  // evidence classifications leave it absent.
  if (
    markerOpts.toolRunning === true ||
    markerOpts.awaitApproval === true ||
    markerOpts.llmStreaming === true
  ) {
    row.fromLiveMarker = true;
  }
  if (markerOpts.processRunning === true && base.processRunning === undefined && row.processRunning === undefined) {
    row.processRunning = true;
  }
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
  // The listing-cap disclosure renders BEFORE the episode rows — and in
  // the empty path too: a truncated scan must never read as a complete
  // "nothing live" answer.
  if (result.capped) lines.push(`(episode listing capped at ${MAX_EPISODE_DIRS} — scan incomplete; /fleet all or /fleet <episodeId>)`);
  if (result.episodes.length === 0) {
    lines.push(result.scope === "live" && result.rootError === undefined
      ? result.capped
        ? "(no live episodes in the scanned set — listing truncated)"
        : "(no live episodes — /fleet all lists every episode dir)"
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
    // Stalest first (the operator glance: who needs eyes) — ageMs
    // descending, unknown-age (-1) last, taskId ascending as the
    // deterministic tie-break. The pseudo cap marker always renders
    // last, after the real tasks.
    const sorted = [...ep.tasks].sort((a, b) => {
      if (a.pseudo !== b.pseudo) return a.pseudo ? 1 : -1;
      const aa = a.ageMs < 0 ? -1 : a.ageMs;
      const bb = b.ageMs < 0 ? -1 : b.ageMs;
      if (bb !== aa) return bb - aa;
      return a.taskId < b.taskId ? -1 : a.taskId > b.taskId ? 1 : 0;
    });
    for (const t of sorted) {
      const stateCol = t.detail === "" ? t.state : `${t.state}:${t.detail}`;
      const flags = [
        t.stale ? "stale" : undefined,
        t.truncated ? "tail-trunc" : undefined,
        t.fromLiveMarker === true ? "live" : undefined,
      ].filter((x): x is string => x !== undefined);
      // §3.5: display the engine's `classifiedFrom` WHY on every row.
      // Primary line keeps the ≤79 budget; when the why would clip away
      // entirely, a second detail line carries it (still ≤79).
      const why = clean(t.classifiedFrom);
      const tail = [
        `age=${ageLabel(t.ageMs)}`,
        `tok=${tokLabel(t.tokens)}`,
        liveLabel(t.processRunning),
        ...flags,
        t.note !== undefined ? clean(t.note) : undefined,
        why !== "" ? `from=${why}` : undefined,
      ].join(" ");
      const row = `  ${clip(t.taskId, 14).padEnd(14)} ${clip(stateCol, 14).padEnd(14)} ${tail}`;
      const clippedRow = clip(row, MAX_ROW);
      lines.push(clippedRow);
      // The why must be READABLE, not just started: when the clip would
      // cut the reason mid-word, carry it whole on a detail line.
      if (why !== "" && !clippedRow.includes(`from=${why}`)) {
        lines.push(clip(`    from=${why}`, MAX_ROW));
      }
    }
    if (ep.tasksTruncated === true) {
      lines.push(clip(`  (task list capped at ${MAX_TASKS_PER_EPISODE} of ${ep.taskCount ?? ep.tasks.length} — marker row above is a disclosure, not a task)`, MAX_ROW));
    }
  }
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
    // scanFleet's only throw path is a hostile root path itself (or a
    // hostile injected clock/probe). The fallback is SINGLE-LINE text
    // like every other interpolation: the message is sanitized through
    // `clean`, and non-Error throws are stringified, never interpolated
    // raw — a newline or ANSI sequence in an error can never forge a
    // line in the info surface.
    const msg = err instanceof Error ? err.message : typeof err === "string" ? err : "unreadable root";
    return `fleet: cannot read root ${clean(root)} (${clean(msg)})`;
  }
  return renderFleet(result).join("\n");
}
