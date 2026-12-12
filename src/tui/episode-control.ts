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
import { appendFileSync, rmSync, writeFileSync } from "node:fs";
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
): EpisodeLaunchSpec {
  const args = [treEpisodeEntry, "--graph", graphPath, "--task", taskId];
  if (episodesRoot !== undefined) args.push("--episodes-root", episodesRoot);
  return { command: nodePath, args, detached: false as const };
}

/** Parse a TUI input line into an episode-control action.
 *  `/episode launch <graphPath> <taskId>` / `/episode stop`.
 *  Pure; returns null for anything else (incl. bare /episode,
 *  which the status handler owns). */
export type EpisodeControlAction =
  | { readonly kind: "launch"; readonly graphPath: string; readonly taskId: string }
  | { readonly kind: "stop" };

export function parseEpisodeControl(line: string): EpisodeControlAction | null {
  const t = line.trim();
  if (t === "/episode stop") return { kind: "stop" };
  const m = /^\/episode\s+launch\s+(\S+)\s+(\S+)$/.exec(t);
  if (m === null) return null;
  return { kind: "launch", graphPath: m[1]!, taskId: m[2]! };
}

/** disc1 m4: a malformed launch attempt gets refusal feedback
 *  (not silent fallthrough to status). Returns the refusal line
 *  or null when the line is not a launch attempt at all. */
export function episodeLaunchRefusal(line: string): string | null {
  const t = line.trim();
  if (!/^\/episode\s+launch\b/.test(t)) return null;
  if (parseEpisodeControl(t) !== null) return null;
  return "episode: launch refused — usage: /episode launch <graphPath> <taskId>";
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
  spawn(spec.command, [...spec.args], { stdio: ["ignore", "pipe", "ignore"], detached: spec.detached }) as unknown as EpisodeChildHandle;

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

  /** disc1 m5: clear a stale stop marker before launch (scheduled
   *  mode polls it at start — a leftover would instant-stop the
   *  new supervisor). Best-effort; failure disclosed by caller. */
  clearStaleStopMarker(episodesRoot: string, episodeId: string): boolean {
    try {
      rmSync(join(episodeDir(episodesRoot, episodeId), "shutdown"), { force: true });
      return true;
    } catch { return false; }
  }

  /** Reap for TUI quit/restart: marker first (requestStop already
   *  attempted by caller paths), then SIGTERM, then SIGKILL after
   *  grace. Resolves true only when the child is proven exited.
   *  Never resolves while a child is still tracked alive. */
  async reap(): Promise<boolean> {
    const child = this.child;
    if (child === null) return true;
    const graceMs = this.opts.graceMs ?? 3000;
    const exited = new Promise<void>((res) => child.on("exit", () => res()));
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
