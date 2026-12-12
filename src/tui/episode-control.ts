/**
 * Step D — TUI episode control: launch / follow / stop for the
 * supervised episode bound to this TUI session.
 *
 * CLAIM: `/episode launch <graph> <taskId>` starts `tre.-episode`
 * as a managed child in the SAME process group (never detached —
 * the restart lesson: a detached child loses the TTY foreground
 * group and becomes an orphan the shell cannot see); the child's
 * stderr lines surface as bounded info items; `/episode stop`
 * writes the episode shutdown marker (the supervisor's own polled
 * stop surface); on TUI quit/restart the child is stopped and
 * reaped BEFORE exit (never orphaned holding the episode lease).
 * Launch refuses when unbound, already running, or malformed.
 *
 * This module is the pure/testable core (spawn spec + lifecycle
 * state machine over an injected spawn); run.tsx owns the wiring
 * (state updates, teardown ordering). Zero deps beyond node
 * builtins + the episode journal path helper.
 */
import { spawn } from "node:child_process";
import { appendFileSync, closeSync, constants, fstatSync, openSync, readSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { episodeDir } from "../episode/journal.js";

export interface EpisodeLaunchSpec {
  readonly command: string;
  readonly args: readonly string[];
  /** ALWAYS false: the supervisor stays in this process group (a
   *  detached child loses the TTY foreground group and orphans).
   *  Pinned by test — flipping this is the M3 mutant. */
  readonly detached: false;
}

/** Everything the TUI-launched supervisor needs beyond graph+task:
 *  the working tree (worker cwd + evidence identity), the ONLINE worker
 *  command (node + absPath(dist/src/cli/main.js) — a bare `tre.` would
 *  resolve the sandbox-installed CLI), the grant identity for gate
 *  requests, and the worker steer file the supervisor drains into the
 *  delivered prompt (Step B2: live steering of the worker, not just the
 *  supervisor's own poll). All optional on the spec builder so the
 *  legacy launch shape stays byte-identical when unset. */
export interface EpisodeLaunchOpts {
  readonly worktreePath?: string;
  readonly workerNode?: string;
  readonly workerEntry?: string;
  readonly grantedBy?: string;
  readonly worktreeSteerPath?: string;
}

/** Build the supervisor spawn spec. `treEpisodeBin` is the resolved
 *  tre.-episode entry (dist/src/host/activate.js); spawned via the
 *  current node binary so PATH shadowing cannot substitute it.
 *  Never detached (see header). argv words only — no shell. */
export function episodeLaunchSpec(
  nodePath: string,
  treEpisodeEntry: string,
  graphPath: string,
  taskId: string,
  episodesRoot: string | undefined,
  opts: EpisodeLaunchOpts = {},
): EpisodeLaunchSpec {
  const args = [treEpisodeEntry, "--graph", graphPath, "--task", taskId];
  if (episodesRoot !== undefined) args.push("--episodes-root", episodesRoot);
  if (opts.worktreePath !== undefined) args.push("--worktree", opts.worktreePath);
  if (opts.workerNode !== undefined && opts.workerEntry !== undefined) {
    args.push("--worker", opts.workerNode, "--worker-arg", opts.workerEntry);
  }
  if (opts.grantedBy !== undefined) args.push("--granted-by", opts.grantedBy);
  if (opts.worktreeSteerPath !== undefined) args.push("--worker-steer-file", opts.worktreeSteerPath);
  return { command: nodePath, args, detached: false as const };
}

/** The one-shot task the TUI scaffolds for `/episode start <taskId>
/// <prompt…>`: graph + prompt bytes are pure values so the driver can
 *  pin them without touching disk. */
export interface OneShotTaskSpec {
  readonly episodeId: string;
  readonly taskId: string;
  readonly goal: string;
  /** The task prompt text (the operator's words after the ids). */
  readonly prompt: string;
  /** Worker model id (the TUI's CURRENT model — the supervisor spawns
   *  workers with `--model <id>`, so the task names it explicitly). */
  readonly model: string;
  /** Absolute working tree (worker cwd + evidence identity). */
  readonly worktreePath: string;
  /** HEAD sha at scaffold time — honesty marker for acceptance
   *  identity (disclosed, never claimed "clean"). */
  readonly baseCommit: string;
}

/** Episode/task id grammar: host assertId + the journal's safe path
 *  component — one grammar for every id the TUI mints or binds. */
export const EPISODE_SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Mint a fresh episode id for `/episode start` when the TUI is
 *  unbound: wall-clock + pid + counter (never collides within a
 *  process; the host layout's no-overwrite rule refuses reuse). */
export function mintEpisodeId(now: number, pid: number, seq: number): string {
  return `tui-${now.toString(36)}-${pid.toString(36)}-${seq.toString(36)}`;
}

/** The one-shot graph + prompt the TUI writes for `/episode start`.
 *  Pure: the driver persists the prompt under `<episodeDir>/prompts/`
 *  and seeds the layout via `createEpisodeLayout` (schema-validated,
 *  no-overwrite). Authority mirrors the live TUI's own posture:
 *  paths = the working tree itself, models = the current model only;
 *  baseCommit = the measured HEAD (honesty marker, never clean-claim).
 *  DISCLOSED (Step B2 audit cycle 1): the host pins `authority.root`
 *  to the EPISODE dir (gatePolicyFromGraph) and the ledger rejects
 *  paths escaping it — so `paths: [worktree]` is inert intent, fail-
 *  closed for any future paths-bearing gate action (the executor today
 *  sends none: spawns carry model/strategyId only). Never widened
 *  silently to compensate. */
export function oneShotGraphAndPrompt(spec: OneShotTaskSpec): {
  readonly graph: {
    schema: "tre-graph/1";
    episodeId: string;
    goal: string;
    tasks: readonly {
      id: string;
      persona: string;
      promptRef: string;
      dependsOn: readonly string[];
      model: string;
      acceptance: { criteria: readonly string[]; requiredChecks: readonly string[]; artifacts: readonly string[] };
    }[];
    policy: {
      baseCommit: string;
      authority: { paths: readonly string[]; notPaths: readonly string[]; models: readonly string[] };
    };
  };
  readonly promptRef: string;
  readonly promptText: string;
} {
  const promptRef = `prompts/${spec.taskId}.md`;
  return {
    graph: {
      schema: "tre-graph/1",
      episodeId: spec.episodeId,
      goal: spec.prompt.slice(0, 200),
      tasks: [
        {
          id: spec.taskId,
          persona: "implementer",
          promptRef,
          dependsOn: [],
          model: spec.model,
          acceptance: { criteria: [], requiredChecks: [], artifacts: [] },
        },
      ],
      policy: {
        baseCommit: spec.baseCommit,
        authority: {
          paths: [spec.worktreePath],
          notPaths: [],
          models: [spec.model],
        },
      },
    },
    promptRef,
    promptText: spec.prompt,
  };
}

/** Parse a TUI input line into an episode-control action.
 *  `/episode launch <graphPath> <taskId>` / `/episode stop` /
 *  `/episode bind <id>` / `/episode start <taskId> <prompt…>` /
 *  `/episode steer <text…>`.
 *  Pure; returns null for anything else (incl. bare /episode,
 *  which the status handler owns). */
export type EpisodeControlAction =
  | { readonly kind: "launch"; readonly graphPath: string; readonly taskId: string }
  | { readonly kind: "stop" }
  | { readonly kind: "bind"; readonly episodeId: string }
  | { readonly kind: "start"; readonly taskId: string; readonly prompt: string }
  | { readonly kind: "steer"; readonly text: string };

export function parseEpisodeControl(line: string): EpisodeControlAction | null {
  const t = line.trim();
  if (t === "/episode stop") return { kind: "stop" };
  const m = /^\/episode\s+launch\s+(\S+)\s+(\S+)$/.exec(t);
  if (m !== null) return { kind: "launch", graphPath: m[1]!, taskId: m[2]! };
  const b = /^\/episode\s+bind\s+(\S+)$/.exec(t);
  if (b !== null) return { kind: "bind", episodeId: b[1]! };
  const s = /^\/episode\s+start\s+(\S+)\s+([\s\S]+)$/.exec(t);
  if (s !== null) return { kind: "start", taskId: s[1]!, prompt: s[2]!.trim() };
  const st = /^\/episode\s+steer\s+([\s\S]+)$/.exec(t);
  if (st !== null) return { kind: "steer", text: st[1]!.trim() };
  return null;
}

/** disc1 m4: a malformed launch/start/bind/steer attempt gets refusal
 *  feedback (not silent fallthrough to status). Returns the refusal
 *  line or null when the line is not an episode-control attempt. */
export function episodeLaunchRefusal(line: string): string | null {
  const t = line.trim();
  if (parseEpisodeControl(t) !== null) return null;
  if (/^\/episode\s+launch\b/.test(t)) {
    return "episode: launch refused — usage: /episode launch <graphPath> <taskId>";
  }
  if (/^\/episode\s+start\b/.test(t)) {
    return "episode: start refused — usage: /episode start <taskId> <prompt…>";
  }
  if (/^\/episode\s+bind\b/.test(t)) {
    return "episode: bind refused — usage: /episode bind <episodeId>";
  }
  if (/^\/episode\s+steer\b/.test(t)) {
    return "episode: steer refused — usage: /episode steer <text…>";
  }
  return null;
}

/** One TUI → worker-supervisor steer line (docs/11 §3 schema: id + text
 *  required; source labels provenance). Pure: the caller appends the
 *  JSONL line to <episode>/steer.jsonl. The supervisor polls it every
 *  loop iteration and, Step B2, drains non-model texts into the next
 *  worker spawn's delivered prompt (see supervise.ts). */
export function episodeSteerLine(id: string, text: string): string {
  return JSON.stringify({ id, text, source: "tui" }) + "\n";
}

/** disc4 m1/m2 (extracted for direct pinning): read a graph file's
 *  declared episodeId under the descriptor-bounded discipline
 *  (O_NONBLOCK open, fstat regular-file + size gates, capped
 *  readSync — special files refuse promptly, never hang).
 *  Returns the id string, or null on ANY doubt (unreadable,
 *  oversize, non-regular, malformed, non-string). */
export function readGraphEpisodeId(graphPath: string): string | null {
  let fd: number;
  try {
    fd = openSync(graphPath, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch { return null; }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > 1024 * 1024) return null;
    const buf = Buffer.alloc(1024 * 1024 + 1);
    const n = readSync(fd, buf, 0, 1024 * 1024 + 1, 0);
    if (n > 1024 * 1024) return null;
    const parsed = JSON.parse(buf.subarray(0, n).toString("utf8")) as { episodeId?: unknown };
    return parsed !== null && typeof parsed === "object" && typeof parsed.episodeId === "string" ? parsed.episodeId : null;
  } catch { return null; }
  finally { try { closeSync(fd); } catch { /* best-effort */ } }
}

/** disc4 m2: launch preparation ordering as a pure decision —
 *  refuse BEFORE clearing when running/stopping; otherwise clear
 *  and report its honesty. The driver executes this verbatim. */
export type LaunchPrep =
  | { readonly kind: "refuse"; readonly reason: string }
  | { readonly kind: "proceed"; readonly clearWarning: boolean };

export function prepareLaunch(
  snapshotKind: EpisodeControlState["kind"],
  clearStale: () => boolean,
): LaunchPrep {
  if (snapshotKind === "running" || snapshotKind === "stopping") {
    return { kind: "refuse", reason: `supervisor already ${snapshotKind}` };
  }
  const cleared = clearStale();
  return { kind: "proceed", clearWarning: !cleared };
}

export type EpisodeControlState =
  | { readonly kind: "idle" }
  | { readonly kind: "running"; readonly pid: number }
  | { readonly kind: "stopping" }
  | { readonly kind: "exited"; readonly code: number | null; readonly signal: string | null };

export interface EpisodeChildHandle {
  readonly pid: number;
  kill(signal: string): void;
  on(event: "exit", listener: (code: number | null, signal: string | null) => void): void;
  on(event: "error", listener: (err: Error) => void): void;
  stderr: { on(event: "data", listener: (chunk: Buffer) => void): void } | null;
}

export type SpawnEpisodeChild = (spec: EpisodeLaunchSpec) => EpisodeChildHandle;

export const defaultSpawnEpisodeChild: SpawnEpisodeChild = (spec) =>
  // stderr MUST be piped (disc2 M1: supervisor logs to stderr;
  // ignoring it made follow dead in production). stdout also piped
  // and drained-to-nowhere by the ingest (supervisor writes little
  // there; draining prevents a full-pipe block).
  spawn(spec.command, [...spec.args], { stdio: ["ignore", "pipe", "pipe"], detached: spec.detached }) as unknown as EpisodeChildHandle;

/** Bounded follow ring: last N stderr lines kept for display. */
export const EPISODE_LOG_RING = 60;

export class EpisodeController {
  private state: EpisodeControlState = { kind: "idle" };
  private child: EpisodeChildHandle | null = null;
  private readonly ring: string[] = [];
  private partial = "";

  constructor(private readonly opts: {
    readonly spawnChild?: SpawnEpisodeChild;
    readonly onLogLine?: (line: string) => void;
    readonly onState?: (s: EpisodeControlState) => void;
    readonly now?: () => number;
    readonly graceMs?: number;
    /** Graceful self-shutdown window after requestStop, before
     *  any signal (default 5000ms). */
    readonly stopGraceMs?: number;
  }) {}

  get snapshot(): EpisodeControlState { return this.state; }
  get logTail(): readonly string[] { return this.ring; }

  private set(s: EpisodeControlState): void {
    this.state = s;
    try { this.opts.onState?.(s); } catch { /* reporting only */ }
  }

  /** Launch. Refuses (typed reason, never throws) when already
   *  running/stopping, or on malformed args. */
  launch(spec: EpisodeLaunchSpec): { ok: true } | { ok: false; reason: string } {
    if (this.state.kind === "running" || this.state.kind === "stopping") {
      return { ok: false, reason: `episode supervisor already ${this.state.kind === "running" ? "running" : "stopping"} (pid ${this.state.kind === "running" ? this.state.pid : "?"})` };
    }
    if (spec.command.trim() === "" || spec.args.some((a) => a.trim() === "")) {
      return { ok: false, reason: "launch refused: empty command/argument" };
    }
    let child: EpisodeChildHandle;
    try {
      child = (this.opts.spawnChild ?? defaultSpawnEpisodeChild)(spec);
    } catch (e) {
      return { ok: false, reason: `launch failed to spawn: ${e instanceof Error ? e.message.slice(0, 120) : String(e)}` };
    }
    this.child = child;
    this.ring.length = 0;
    this.partial = "";
    child.stderr?.on("data", (chunk: Buffer) => this.ingest(chunk));
    // stdout is piped to prevent a full-pipe block; drained/discarded
    // (the supervisor's operational log is stderr).
    (child as unknown as { stdout?: { on(ev: string, fn: (c: Buffer) => void): void } }).stdout?.on("data", () => { /* discarded */ });
    child.on("error", () => { /* classified via exit */ });
    child.on("exit", (code, signal) => {
      if (this.child === child) this.child = null;
      this.flushPartial();
      this.set({ kind: "exited", code, signal });
    });
    this.set({ kind: "running", pid: child.pid });
    return { ok: true };
  }

  private ingest(chunk: Buffer): void {
    this.partial += chunk.toString("utf8");
    // bound the partial too (a child without newlines must not OOM)
    if (this.partial.length > 8192) this.partial = this.partial.slice(-8192);
    let idx: number;
    while ((idx = this.partial.indexOf("\n")) !== -1) {
      const line = this.partial.slice(0, idx).replace(/\r$/, "");
      this.partial = this.partial.slice(idx + 1);
      this.pushLine(line);
    }
  }

  private flushPartial(): void {
    if (this.partial !== "") { this.pushLine(this.partial); this.partial = ""; }
  }

  private pushLine(line: string): void {
    const clean = line.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "␦");
    this.ring.push(clean);
    if (this.ring.length > EPISODE_LOG_RING) this.ring.splice(0, this.ring.length - EPISODE_LOG_RING);
    try { this.opts.onLogLine?.(clean); } catch { /* reporting only */ }
  }

  /** Stop via the supervisor's own surfaces (disc1 M2): BOTH the
   *  scheduled-mode marker file AND a steer line for single-task
   *  mode (its poll reads <ep>/steer.jsonl text "shutdown").
   *  Returns false when nothing is running OR when both writes
   *  failed (honest: caller must not claim success). */
  requestStop(episodesRoot: string, episodeId: string): boolean {
    if (this.state.kind !== "running") return false;
    const dir = episodeDir(episodesRoot, episodeId);
    let wrote = false;
    try { writeFileSync(join(dir, "shutdown"), "shutdown\n", "utf8"); wrote = true; } catch { /* steer may still land */ }
    try {
      appendFileSync(join(dir, "steer.jsonl"), JSON.stringify({ id: `tui-stop-${Date.now()}`, text: "shutdown", source: "tui" }) + "\n", "utf8");
      wrote = true;
    } catch { /* marker may still have landed */ }
    if (!wrote) return false;
    this.set({ kind: "stopping" });
    return true;
  }

  /** disc1 m5 / disc2 M4: clear stale stop surfaces before launch —
   *  the marker file AND the steer file (a stale "shutdown" steer
   *  line is re-read by the next supervisor poll and would
   *  instant-stop the new run; the file is quiescent pre-launch,
   *  so truncating it is safe). Best-effort; returns success. */
  clearStaleStopMarker(episodesRoot: string, episodeId: string): boolean {
    const dir = episodeDir(episodesRoot, episodeId);
    let ok = true;
    try { rmSync(join(dir, "shutdown"), { force: true }); } catch { ok = false; }
    try {
      writeFileSync(join(dir, "steer.jsonl"), "", "utf8");
    } catch (e) {
      // disc4 m3: a never-scaffolded episode dir has nothing stale
      // (the supervisor scaffolds fresh at launch) — not a failure.
      if ((e as NodeJS.ErrnoException)?.code !== "ENOENT") ok = false;
    }
    return ok;
  }

  /** Reap for TUI quit/restart: when a stop was requested, give
   *  the supervisor a graceful window to shut down ITSELF (its own
   *  cleanup: runner close, lease release, worker fan-out) —
   *  SIGTERM to a handler-less supervisor skips all finally blocks
   *  and orphans its workers (disc2 M2). Only then SIGTERM, then
   *  SIGKILL after grace. Resolves true only when the child is
   *  proven exited. */
  private reapInFlight: Promise<boolean> | null = null;

  async reap(): Promise<boolean> {
    // disc2 m1: coalesce concurrent reaps (quit + restart paths) —
    // one signal sequence, one shared verdict.
    if (this.reapInFlight !== null) return this.reapInFlight;
    const run = this.reapOnce();
    this.reapInFlight = run;
    try { return await run; } finally { if (this.reapInFlight === run) this.reapInFlight = null; }
  }

  private async reapOnce(): Promise<boolean> {
    const child = this.child;
    if (child === null) return true;
    const graceMs = this.opts.graceMs ?? 3000;
    const exited = new Promise<void>((res) => child.on("exit", () => res()));
    const waitMs = (ms: number): Promise<boolean> =>
      Promise.race([exited.then(() => true), new Promise<false>((res) => setTimeout(() => res(false), ms))]);
    if (this.state.kind === "stopping") {
      const graceful = await waitMs(this.opts.stopGraceMs ?? 5000);
      if (graceful) return true;
    }
    const kill = (sig: string): void => { try { child.kill(sig); } catch { /* already gone */ } };
    kill("SIGTERM");
    const done = await Promise.race([
      exited.then(() => true),
      new Promise<false>((res) => setTimeout(() => res(false), graceMs)),
    ]);
    if (done) return true;
    kill("SIGKILL");
    const done2 = await Promise.race([
      exited.then(() => true),
      new Promise<false>((res) => setTimeout(() => res(false), graceMs)),
    ]);
    return done2;
  }
}
