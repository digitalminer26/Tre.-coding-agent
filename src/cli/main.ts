#!/usr/bin/env node
/**
 * WS6 — CLI / integration seam (PLAN.md §WS6, vertical slice §4).
 *
 * First place all modules meet: models.json (WS1) + system prompt & skills
 * (WS4) + tools (WS3) + loop (WS2) + wire (WS1) + session (WS5).
 *
 * Usage:
 *   tre. run "prompt"     one-shot: run to completion, exit
 *   tre.                  interactive: the Ink TUI on a TTY, the plain REPL
 *                         when stdin is piped (--plain forces the REPL)
 *   tre. tui              interactive Ink TUI (explicit)
 *   tre. --plain          interactive plain REPL (explicit, even on a TTY)
 *
 * (Tre Coding Agent — the legacy `coding-agent` command is an alias for `tre.`)
 *
 * Options:
 *   --model <id>       model id from models.json (default: the file's "default")
 *   --models <file>    models.json path (default: ~/.tre/tre/models.json)
 *   --tools <list>     comma list of read,write,edit,bash,subtask; "all" (default) or "none"
 *   --cwd <dir>        working directory the agent operates in (default: process.cwd())
 *   --mcp <file|none>  WS12: MCP servers (stdio). tre.json's "mcpServers" is the
 *                      default; --mcp <file> is an explicit config path (tests);
 *                      --mcp none disables all servers for this launch.
 *   --steer-file <path> file-backed steering delivery (P3b, docs/11 §3/S2):
 *                      drain the JSONL a supervisor appends at every turn
 *                      boundary; request-id dedup over the session transcript.
 *                      Requires a session file. Absent = today's behavior.
 *   --session <file>   session file: created if absent, resumed if present
 *   --resume <file>    resume an EXISTING session (error if absent)
 *   --session-auto     session file under ~/.tre/sessions/ (never inside the repo)
 *   --skills <dir>     skills dir (repeatable); defaults: <cwd>/.tre/skills then
 *                      ~/.tre/agent/skills (project skills shadow user skills by name)
 *   --max-turns <n>    per-cycle LLM-turn budget (default: derived from the
 *                      model's contextWindow/maxTokens — see deriveMaxTurns).
 *                      Durable in tre.json as "maxTurns" — the flag overrides.
 *   --max-continuations <n>
 *                      C26: how many times the loop auto-continues when a
 *                      cycle's budget is exhausted (default 3 → 4 cycles).
 *                      The runaway-loop guard (repeated batch patterns: identical 3× / alternating)
 *                      is always on, regardless of this value. Durable in
 *                      tre.json as "maxContinuations" — the flag overrides.
 *
 * Behavior:
 *   - Streaming assistant text goes to stdout as deltas; tool lines to stdout;
 *     diagnostics (error/aborted/length) to stderr.
 *   - SIGINT during a run aborts that run (the loop keeps the partial,
 *     stopReason "aborted"); a second SIGINT exits (130). In the REPL an
 *     aborted run just returns to the prompt.
 *   - Session persistence: the user message is appended BEFORE the run (a
 *     mid-run kill keeps the prompt); the run's new messages are appended
 *     after agent_end. Resume = WS5 replaySession.
 *   - I3: run failures are data (exit codes), never uncaught throws.
 */
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface, type Interface } from "node:readline";
// C23: MUST be evaluated before ink is loaded — it registers a resolve hook
// that redirects terminal-size to a fd-safe shim. ink is therefore imported
// DYNAMICALLY in the tui branch below (a static import would link the whole
// module graph — including ink — before register() runs, making the hook
// too late).
import "../tui/terminal-size-fix.js";
// C29: MUST also run before ink is linked — see the module doc for why
// (kills the DEV reconciler's per-render performance.measure at the root).
import "../tui/prod-env.js";
import {
  buildModelsSetupGuide,
  findModelsFile,
  hasEndpoint,
  loadModelsFile,
  readActiveModelLenient,
  resolveModel,
} from "../config/models.js";
import { expandTilde, findTreConfig, loadTreConfig, type TreConfig, type McpServerConfig } from "../config/tre-config.js";
import { hardenSecretFiles } from "../config/secret-mode.js";
import {
  calibrateCharsPerToken,
  compactContext,
  COMPACT_ABORTED,
  estimatePromptOverheadTokens,
  estimateTokens,
  compactionReserve,
  makeSummaryMessage,
  ruleBasedShrink,
  shouldCompact,
  summarizerMaxTokens,
  SUMMARY_MARKER,
  type CompactContextResult,
} from "../context/compact.js";
import { openAiStream } from "../wire/openai-completions.js";
import { openAiResponsesStream } from "../wire/openai-responses.js";
import { makeStreamDispatcher } from "../wire/dispatcher.js";
import { runLoop, type SteeringQueue } from "../loop/agent-loop.js";
import { isDirectInvocation, restartCommand } from "../tui/restart.js";
import { buildSystemPrompt, systemPromptSectionChars } from "../prompt/system-prompt.js";
import { loadSkillsIndex, type SkillIndexEntry } from "../prompt/skills.js";
import { DEFAULT_TOOLS, canonicalSessionPath, createBashTool, createSubtaskTool, makeToolExecutor } from "../tools/index.js";
import { bashSandboxAvailable } from "../tools/sandbox.js";
import { resolveSandboxNetMode } from "../tools/sandbox-linux.js";
import {
  startMcpServers,
  teardownAll,
  killAll,
  mcpStatusLine,
  reapPendingSpawns,
  type McpSpawnFn,
  type McpStartResult,
} from "../mcp/registry.js";
import { spawnMcpServer } from "../mcp/spawn.js";
import { validateMcpServers } from "../mcp/config.js";
import {
  makeSafetyHooks,
  makeAskQueue,
  validateExtraRoot,
  type ApprovalMode,
  type AskApproval,
} from "../tools/safety.js";
import {
  Session,
  defaultSessionPath,
  driverRunEndReason,
  replaySession,
  type Session as SessionType,
} from "../session/session.js";
import { makeTelegramBridge, TELEGRAM_LONG_POLL_SEC, type TelegramBridge, type TelegramMessage } from "../telegram/bridge.js";
import { TelegramDriver } from "../telegram/driver.js";
import { FileSteeringQueue } from "../steer/file-queue.js";
import { workerDir, workerId, writeWorkerStatus } from "./workers.js";

import { QUIET_ON_SUCCESS_TOOLS, guardEvidenceNote, guardRetryNote, lengthEndNote, loopStopNote } from "../types.js";
import type {
  AgentEvent,
  AgentMessage,
  AssistantMessage,
  ExecuteToolCall,
  ModelConfig,
  StopReason,
  StreamFn,
  SteerEntry,
  SteeringMeta,
  TextBlock,
  Tool,
  UserMessage,
  WorkerStatus,
} from "../types.js";

export function buildWorkerStatus(
  id: string,
  model: ModelConfig,
  cwd: string,
  prompt: string,
  now: number = Date.now(),
): WorkerStatus {
  const task = prompt.replace(/\\s+/g, " ").trim().slice(0, 120);
  return {
    id, model: model.id, endpoint: model.baseUrl, status: "running", turn: 0,
    activity: "starting", updatedAt: now, startedAt: now, cwd, task,
  };
}

export function makeWorkerTap(status: WorkerStatus, dir: string): (ev: AgentEvent) => void {
  return (ev) => {
    try {
      if (ev.type === "turn_start") {
        status.turn = ev.turn;
        status.activity = "working";
      } else if (ev.type === "tool_execution_start") {
        status.activity = ev.toolCall.name;
      }
      status.updatedAt = Date.now();
      writeWorkerStatus(dir, status);
    } catch {
      // Registry visibility must never interfere with a worker run.
    }
  };
}

export function workerOutcomeStatus(reason: StopReason): "done" | "failed" {
  return reason === "stop" ? "done" : "failed";
}

// ─────────────────────────────── options / parsing ───────────────────────────────

export interface CliOptions {
  oneShot: boolean;
  /** Interactive UI: "auto" (default — TUI on a TTY, plain REPL when stdin
   *  is piped), "tui" (the `tui` subcommand), or "plain" (--plain). */
  ui: "auto" | "plain" | "tui";
  /**
   * D15: a one-shot auth subcommand — `login [chatgpt]` or
   * `auth status|logout`. Dispatched BEFORE any model loading.
   */
  command?: { name: "login" | "auth"; target?: string };
  prompt?: string;
  modelId?: string;
  /** D19: undefined = auto-locate ~/.tre/tre/models.json. */
  modelsPath?: string;
  tools: string;
  cwd: string;
  sessionPath?: string;
  resumePath?: string;
  /** Step C: episode bound for the TUI `/episode` surface. */
  episodeId?: string;
  /** Episodes root for `/episode` (default ~/.tre/episodes). */
  episodesRoot?: string;
  /** docs/23 §3.2: tre.json `fleet` defaults (durable baseline for the
   *  TUI `/fleet` scope + staleness window). Filled from tre.json at
   *  startup (validated fail-closed there); undefined = built-in
   *  defaults. An explicit `/fleet <arg>` still wins per invocation. */
  fleet?: { scope: "live" | "all"; staleAfterS: number };
  /** D20: fresh session under ~/.tre/sessions/ (outside any repository). */
  sessionAuto: boolean;
  skillDirs: string[];
  /** C24: undefined = derive from the model (contextWindow/maxTokens);
   *  an explicit --max-turns N overrides the derivation, smaller or larger.
   *  C26: the cap is per-CYCLE — the loop auto-continues on exhaustion.
   *  The runaway-loop guard is always on — there is no "no cap" state. */
  maxTurns?: number;
  /** C26: undefined = default (3 auto-continuations → 4 cycles).
   *  0 restores the old hard-stop-at-first-budget-hit behavior. */
  maxContinuations?: number;
  /** --yes (default): auto-approve everything EXCEPT system-level (sys)
   *  sensitive reads + destructive commands (blocked in every mode). */
  yes: boolean;
  /** --no-approve: never prompt; only read-only, non-sensitive bash is
   *  allowed, everything else is blocked. */
  noApprove: boolean;
  /** --ask: prompt for sensitive + destructive (workspace-scoped) and
   *  mutating bash; read-only, reversible, and in-workspace write/edit run
   *  without a prompt (the pre-auto-approve behavior). */
  ask: boolean;
  /** --no-compact (WS9): disable auto-compaction (default: always on). */
  noCompact: boolean;
  /** --compact-keep (WS9): estimated tokens kept after a compaction. */
  compactKeepTokens: number;
  /** --no-sandbox (WS11): run bash without the kernel file-access sandbox
   *  (default: sandboxed where a backend exists — Seatbelt on darwin,
   *  Bubblewrap on linux; elsewhere there is no backend, so bash runs
   *  unsandboxed with or without the flag). */
  noSandbox: boolean;
  /** --sandbox-net=shared|none (linux bwrap only): opt-in network
   *  isolation for the bash sandbox child. Default shared (v1
   *  argv). Unknown values refuse at startup (exit 2), never widen. */
  sandboxNet: string | undefined;
  /** --no-telegram: never start the Telegram poller (this process only).
   *  Lets `telegram.py chatids`/`poll` run on the same bot config without a
   *  competing session consumer. */
  noTelegram: boolean;
  /** C35: --extra-root <dir> (repeatable): explicitly assigned additional
   *  read/write regions (non-sensitive dirs under the user's home), in
   *  addition to the workspace. ONE-SHOT — applies to this launch only, never
   *  written to tre.json (the durable baseline; C36). Validated at startup;
   *  a refusal exits 2. */
  extraRoots: string[];
  /** WS12: --mcp <file> (explicit config path) / --mcp none (disable all
   *  servers for a launch). undefined = the tre.json `mcpServers` default. */
  mcp?: string;
  /** P3b (docs/11 §3/S2): --steer-file <path> — file-backed steering delivery.
   *  The harness drains the JSONL appended by a supervisor at every turn
   *  boundary (same seam as typed/Telegram steer). Requires a session file
   *  (the transcript is the dedup authority, §14.2); absent flag = exactly
   *  today's behavior. */
  steerFile?: string;
}

export interface ParsedArgs extends CliOptions {
  errors: string[];
}

const KNOWN_TOOLS = new Set(DEFAULT_TOOLS.map((t) => t.name));

/** Hand-rolled arg parse (zero deps). `errors` is non-empty when the argv is invalid.
 *  Flags consume the NEXT argv entry as their value (skipped by the loop). */
export function parseArgs(argv: string[]): ParsedArgs {
  const opts: ParsedArgs = {
    oneShot: false,
    ui: "auto",
    tools: "all",
    cwd: process.cwd(),
    sessionAuto: false,
    skillDirs: [],
    // C24: undefined = derive from the model in runLoop (never hardcoded).
    maxTurns: undefined,
    // C26: undefined = default continuation count (4 cycles) in runLoop.
    maxContinuations: undefined,
    yes: false,
    noApprove: false,
    ask: false,
    noCompact: false,
    compactKeepTokens: 8192,
    noSandbox: false,
    sandboxNet: undefined,
    noTelegram: false,
    extraRoots: [],
    errors: [],
  };
  let i = 0;
  let plainFlag = false; // tracked separately so `tui --plain` / `--plain tui`
  // is a conflict either way (not a silent last-one-wins overwrite).
  while (i < argv.length) {
    const a = argv[i]!;
    if (a === "run") {
      opts.oneShot = true;
      i++;
    } else if (a === "tui") {
      opts.ui = "tui";
      i++;
    } else if (a === "login") {
      // D15: `tre. login [chatgpt]` — the only provider for now.
      opts.command = { name: "login" };
      if (argv[i + 1] === "chatgpt") i++;
      i++;
    } else if (a === "auth") {
      // D15: `tre. auth [status|logout]` (default: status).
      const target = argv[i + 1];
      if (target === "status" || target === "logout") {
        opts.command = { name: "auth", target };
        i += 2;
      } else {
        opts.command = { name: "auth", target: "status" };
        i++;
      }
    } else if (a === "--model" || a === "--models" || a === "--tools" || a === "--cwd" ||
               a === "--session" || a === "--resume" || a === "--skills" || a === "--max-turns" ||
               a === "--max-continuations" || a === "--compact-keep" || a === "--extra-root" ||
               a === "--steer-file" || a === "--mcp" || a === "--episode" || a === "--episodes-root") {
      const v = argv[i + 1];
      if (v === undefined) {
        opts.errors.push(`${a} needs a value`);
        i += 1;
        continue;
      }
      if (a === "--model") opts.modelId = v;
      else if (a === "--models") opts.modelsPath = v;
      else if (a === "--tools") opts.tools = v;
      else if (a === "--cwd") opts.cwd = v;
      else if (a === "--session") opts.sessionPath = v;
      else if (a === "--resume") opts.resumePath = v;
      else if (a === "--skills") opts.skillDirs.push(v);
      else if (a === "--extra-root") opts.extraRoots.push(v);
      else if (a === "--steer-file") opts.steerFile = v;
      else if (a === "--mcp") opts.mcp = v;
      else if (a === "--episode") opts.episodeId = v;
      else if (a === "--episodes-root") opts.episodesRoot = v;
      else if (a === "--max-turns") {
        const n = Number(v);
        if (!Number.isInteger(n) || n <= 0) opts.errors.push("--max-turns must be a positive integer");
        else opts.maxTurns = n;
      } else if (a === "--max-continuations") {
        // C26: 0 is valid (legacy hard-stop) — non-negative integer.
        const n = Number(v);
        if (!Number.isInteger(n) || n < 0) opts.errors.push("--max-continuations must be a non-negative integer");
        else opts.maxContinuations = n;
      } else {
        const n = Number(v);
        if (!Number.isInteger(n) || n <= 0) opts.errors.push("--compact-keep must be a positive integer");
        else opts.compactKeepTokens = n;
      }
      i += 2;
    } else if (a === "--yes" || a === "--no-approve" || a === "--ask" ||
               a === "--no-compact" || a === "--no-sandbox" || a === "--no-telegram" || a === "--sandbox-net" ||
               a === "--session-auto" ||
               a === "--plain") {
      if (a === "--yes") opts.yes = true;
      else if (a === "--no-approve") opts.noApprove = true;
      else if (a === "--ask") opts.ask = true;
      else if (a === "--no-compact") opts.noCompact = true;
      else if (a === "--session-auto") opts.sessionAuto = true;
      else if (a === "--plain") plainFlag = true;
      else if (a === "--no-telegram") opts.noTelegram = true;
      else if (a === "--sandbox-net") { opts.sandboxNet = argv[++i]; }
      else if (a.startsWith("--sandbox-net=")) { opts.sandboxNet = a.slice("--sandbox-net=".length); }
      else opts.noSandbox = true;
      i++;
    } else if (a === "--help" || a === "-h") {
      opts.errors.push("help");
      i++;
    } else if (!a.startsWith("--")) {
      opts.prompt = opts.prompt === undefined ? a : `${opts.prompt} ${a}`;
      i++;
    } else {
      opts.errors.push(`unknown option: ${a}`);
      i++;
    }
  }
  const auditorDeliveryPresent =
    process.env["TRE_AUDITOR_SNAPSHOT_PATH"] !== undefined ||
    process.env["TRE_AUDITOR_META_PATH"] !== undefined ||
    process.env["TRE_AUDITOR_TARGET_DIGEST"] !== undefined;
  const workerDeliveryPresent =
    process.env["TRE_WORKER_PROMPT_PATH"] !== undefined ||
    process.env["TRE_WORKER_PROMPT_DIGEST"] !== undefined;
  if (opts.oneShot && opts.prompt === undefined && !auditorDeliveryPresent && !workerDeliveryPresent) {
    opts.errors.push("`run` needs a prompt: tre. run \"your prompt\"");
  }
  if (plainFlag) {
    if (opts.ui === "tui") {
      opts.errors.push("conflict: `tui` and --plain are mutually exclusive");
    } else {
      opts.ui = "plain";
    }
  }
  if (opts.ui === "tui" && opts.prompt !== undefined) {
    opts.errors.push("`tui` takes no prompt: tre. tui [--flags]");
  }
  // Step C disc2 m3: --episode binds ONLY the interactive surfaces
  // (TUI/REPL /episode). Present anywhere else it would be silently
  // ignored — refuse loudly instead.
  if ((opts.episodeId !== undefined || opts.episodesRoot !== undefined) && (opts.command !== undefined || opts.prompt !== undefined)) {
    opts.errors.push("--episode/--episodes-root apply only to the interactive TUI/REPL session (not one-shot or auth subcommands)");
  }
  if (opts.sessionPath && opts.resumePath) {
    opts.errors.push("--session and --resume are mutually exclusive");
  }
  if (opts.sessionAuto && (opts.sessionPath || opts.resumePath)) {
    opts.errors.push("conflict: --session-auto cannot be combined with --session/--resume");
  }
  {
    const flags: [string, boolean][] = [
      ["--yes", opts.yes],
      ["--no-approve", opts.noApprove],
      ["--ask", opts.ask],
    ];
    const on = flags.filter(([, v]) => v).map(([f]) => f);
    if (on.length > 1) opts.errors.push(`approval flags are mutually exclusive: ${on.join(", ")}`);
  }
  return opts;
}

/** Resolve the --tools spec against the known toolset. Returns [tools, error]. */
export function resolveTools(spec: string): { tools: Tool[]; error?: string } {
  if (spec === "all") return { tools: DEFAULT_TOOLS };
  if (spec === "none") return { tools: [] };
  const names = spec.split(",").map((s) => s.trim()).filter(Boolean);
  const unknown = names.filter((n) => !KNOWN_TOOLS.has(n));
  if (unknown.length > 0) {
    return { tools: [], error: `unknown tool(s): ${unknown.join(", ")} (known: ${[...KNOWN_TOOLS].join(", ")})` };
  }
  return { tools: DEFAULT_TOOLS.filter((t) => names.includes(t.name)) };
}

/** Default skill dir resolution: project first, then user (both optional). */
export function defaultSkillDirs(cwd: string): string[] {
  return [`${cwd}/.tre/skills`, `${homedir()}/.tre/agent/skills`];
}

/** Load + dedupe skills across dirs by name (earlier dirs win). */
export async function loadSkills(dirs: string[]): Promise<SkillIndexEntry[]> {
  const seen = new Set<string>();
  const out: SkillIndexEntry[] = [];
  for (const dir of dirs) {
    for (const entry of await loadSkillsIndex(dir)) {
      if (seen.has(entry.name)) continue;
      seen.add(entry.name);
      out.push(entry);
    }
  }
  return out;
}

// ───────────────────────────────── run core ─────────────────────────────────

export interface RunAgentOptions {
  model: ModelConfig;
  systemPrompt: string;
  tools: Tool[];
  streamFn: StreamFn;
  signal: AbortSignal;
  initialMessages: AgentMessage[];
  /** May be async (WS9: the compaction hook awaits session appends). */
  onEvent?: (ev: AgentEvent) => void | Promise<void>;
  /** Between LLM turns: swap the context (WS9 compaction). */
  prepareNextTurn?: (context: AgentMessage[], turn: number) =>
    | AgentMessage[]
    | undefined
    | Promise<AgentMessage[] | undefined>;
  maxTurns?: number;
  /** C26: undefined = default (3 auto-continuations); 0 = legacy hard stop. */
  maxContinuations?: number;
  /** Tool pipeline (WS7 safety hooks); default: raw tool.execute. */
  executeToolCall?: ExecuteToolCall;
  /** Steering queue (TUI): guidance typed during the run, drained per turn. */
  steeringQueue?: SteeringQueue;
}

export interface RunOutcome {
  stopReason: StopReason;
  errorMessage?: string;
  /** Final context (initialMessages + everything the run added). */
  messages: AgentMessage[];
}

/**
 * One agent run (one user turn): run the loop, forward events to onEvent.
 * Never throws for endpoint/tool failures (I3) — they surface in the
 * outcome. Throws only for programming errors (bad wiring).
 */
export async function runAgent(opts: RunAgentOptions): Promise<RunOutcome> {
  let outcome: RunOutcome | undefined;
  for await (const ev of runLoop({
    model: opts.model,
    systemPrompt: opts.systemPrompt,
    initialMessages: opts.initialMessages,
    tools: opts.tools,
    streamFn: opts.streamFn,
    signal: opts.signal,
    prepareNextTurn: opts.prepareNextTurn,
    maxTurns: opts.maxTurns,
    maxContinuations: opts.maxContinuations,
    executeToolCall: opts.executeToolCall,
    steeringQueue: opts.steeringQueue,
  })) {
    await opts.onEvent?.(ev);
    if (ev.type === "agent_end") {
      const last = ev.messages[ev.messages.length - 1]!;
      outcome = {
        stopReason: ev.stopReason,
        messages: ev.messages,
      };
      if (last.role === "assistant" && last.stopReason === "error" && last.errorMessage) {
        outcome.errorMessage = last.errorMessage;
      }
    }
  }
  if (!outcome) throw new Error("runLoop ended without agent_end (contract violation)");
  return outcome;
}

/** Map a run outcome to a process exit code. */
export function exitCodeFor(stopReason: StopReason): number {
  switch (stopReason) {
    case "stop":
      return 0;
    case "aborted":
      return 130;
    case "error":
    case "length":
      return 1;
    case "toolUse":
      // Ran out of turns while the model still wanted to call a tool.
      return 1;
    case "budget":
      // C26: every cycle's turn budget was exhausted (the loop auto-
      // continues per cycle) — explicit, resumable (distinct from 0 =
      // done, 1 = provider error, 2 = usage error).
      return 3;
    case "loop":
      // C26: runaway-loop detection stopped the run (repeated batch
      // pattern: identical 3× / alternating) — resumable like budget: a new prompt breaks the pattern.
      return 3;
    case "stall":
      // The same tool failed 3× with a permission denial within its recent
      // calls (the deterministic sandbox wall — docs/08 H1: windowed, so
      // interleaved successes don't hide it) — resumable like loop: a
      // different approach or --no-sandbox breaks the pattern.
      return 3;
    case "progress":
      // F1 (docs/08 §9, D32): the no-progress detector stopped a run that
      // kept acting without measuring — resumable like loop/stall (exit 3).
      return 3;
  }
}

// ───────────────────────────────── printer ─────────────────────────────────

export interface PrintSinks {
  out: { write(s: string, cb?: () => void): unknown };
  err: { write(s: string, cb?: () => void): unknown };
}

const oneLine = (s: string, n: number) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/**
 * The event → terminal printer. Streaming text deltas go to `out` as they
 * arrive (no echo, no framing); tool lines are one line each; diagnostics go
 * to `err`. Thinking deltas are not printed. `sessionPath` (optional) lets
 * the budget note name a resume target when a session file is in use.
 */
export function printEvent(ev: AgentEvent, sinks: PrintSinks, sessionPath?: string): void {
  switch (ev.type) {
    case "text_delta":
      sinks.out.write(ev.delta);
      break;
    case "done": {
      // Mixed turn (thinking + text): the thinking/text split is
      // upstream-assigned and tre. renders it verbatim — mark the seam
      // with one dim line (same condition as the TUI marker in
      // tui/lines.ts) instead of implying "thinking finished, then the
      // answer". Pure turns (thinking-only, text-only) print as before.
      // Round-3 auditor cycle 1, finding 2: the text predicate requires a
      // NON-EMPTY text block, matching the TUI exactly (existence alone
      // fired the seam on thinking + empty-text, which the TUI renders
      // seam-free).
      const hasThinking = ev.message.content.some(
        (b) => b.type === "thinking" && b.thinking !== "",
      );
      const hasText = ev.message.content.some((b) => b.type === "text" && b.text !== "");
      if (hasThinking && hasText) {
        sinks.out.write("\n· split here (server-assigned channels)\n");
      } else if (ev.message.content.some((b) => b.type === "text")) {
        sinks.out.write("\n");
      }
      break;
    }
    case "tool_execution_start":
      // D19: file-access tools (read/write/edit) are silent on success —
      // only a denial earns a line.
      if (!QUIET_ON_SUCCESS_TOOLS.has(ev.toolCall.name)) {
        sinks.out.write(`\n→ ${ev.toolCall.name} ${oneLine(JSON.stringify(ev.toolCall.arguments), 120)}\n`);
      }
      break;
    case "tool_execution_end": {
      if (QUIET_ON_SUCCESS_TOOLS.has(ev.result.toolName) && ev.result.isError !== true) {
        break; // D19: quiet tool succeeded — no line at all
      }
      const text = ev.result.content
        .map((c) => c.text)
        .join(" ")
        .replace(/\s+/g, " ");
      sinks.out.write(`  ${ev.result.isError ? "✗" : "✓"} ${oneLine(text, 200)}\n`);
      break;
    }
    case "context_compacted":
      // D: degraded = the LLM summary failed twice; the folded prefix was
      // replaced by a rule-based notice (no LLM summary).
      const degradedNote = ev.degraded ? " [degraded: rule-based shrink, no LLM summary]" : "";
      sinks.err.write(
        `\n✂ context compacted: ~${Math.round(ev.tokensBefore / 100) / 10}k tokens → summary (${ev.summaryChars} chars) + last ${ev.messagesKept} message(s) kept${degradedNote}\n`,
      );
      break;
    case "compaction_skipped":
      // The trigger fired (or was forced) but nothing could be compacted —
      // the context is unchanged. Emitted by compactNow so the TUI (whose
      // sinks are nulled) still surfaces the skip; the CLI prints it here.
      sinks.err.write(`\n${ev.reason}\n`);
      break;
    case "turn_budget":
      // C26: informational — the run continues on a fresh cycle.
      sinks.err.write(
        `\n⏳ turn budget (${ev.maxTurns}) reached — continuing (cycle ${ev.cycle}/${ev.maxCycles})\n`,
      );
      break;
    case "guard_retry":
      // The loop guard fired (a repeated batch — identical or an alternating
      // cycle, at the fired guard's own repeat count); the run auto-retries
      // with an approach-changing nudge instead of stopping. Informational.
      // Re-audit fix (2026-10-27): shared guardRetryNote — the old
      // hard-coded "same tool call 3× in a row" lied on cycle/cap fires.
      sinks.err.write(
        `\n↻ ${guardRetryNote(ev.reason, ev.repeats)} (retry ${ev.retry}/${ev.maxRetries})\n`,
      );
      break;
    case "progress_nudge":
      // F1 (docs/08 §9): a no-progress condition fired. Printed only when the
      // mode actually does something ("nudge"/"stop"): in "watch" the event
      // is pure observation and the plain CLI stays silent (the TUI's
      // /stats_progress is the shakedown channel).
      if (ev.mode !== "watch") {
        sinks.err.write(
          `\n◌ no-progress detected (${ev.kind}${
            ev.target !== undefined ? `: ${ev.target}` : ""
          }, ${ev.count}) — mode ${ev.mode}\n`,
        );
      }
      break;
    case "agent_end":
      if (ev.stopReason === "error") {
        const last = ev.messages[ev.messages.length - 1]!;
        const msg = last.role === "assistant" && last.errorMessage ? last.errorMessage : "provider error";
        sinks.err.write(`\nerror: ${msg}\n`);
      } else if (ev.stopReason === "aborted") {
        sinks.err.write("\naborted\n");
      } else if (ev.stopReason === "length") {
        sinks.err.write(`\n${lengthEndNote(ev.messages)}\n`);
      } else if (ev.stopReason === "budget") {
        // C26: name the cycles only when more than one actually ran.
        const note =
          ev.maxTurns !== undefined
            ? ev.maxCycles !== undefined && ev.maxCycles > 1
              ? `budget: max ${ev.maxTurns} turns × ${ev.maxCycles} cycles reached`
              : `budget: max ${ev.maxTurns} turns reached`
            : "budget: turn cap reached";
        const resume = sessionPath !== undefined ? ` (resume: --resume ${sessionPath})` : "";
        sinks.err.write(`\n${note}${resume}\n`);
      } else if (ev.stopReason === "loop") {
        // loop-v2 (audit re-fix 2026-10-27): the headline is evidence-driven
        // — the old hard-coded "3 times in a row" lied for cycle stops and
        // 12-batch cap stops.
        const resume = sessionPath !== undefined ? ` (resume: --resume ${sessionPath})` : "";
        sinks.err.write(
          `\n${loopStopNote(ev.evidence)}${
            ev.evidence ? `\n${guardEvidenceNote(ev.evidence)}` : ""
          }${resume}\n`,
        );
      } else if (ev.stopReason === "progress") {
        // F1 (docs/08 §9, D32): the no-progress ladder ended the run.
        const resume = sessionPath !== undefined ? ` (resume: --resume ${sessionPath})` : "";
        const which =
          ev.progress?.kind === "no-verification"
            ? `the same file was edited ${ev.progress.count} times with nothing run in between`
            : `every tool call failed for ${ev.progress?.count ?? "?"} turns in a row`;
        sinks.err.write(
          `\nprogress: stopped — ${which}. The batch completed normally; change approach or explain the blocker to continue${resume}\n`,
        );
      } else if (ev.stopReason === "stall") {
        const resume = sessionPath !== undefined ? ` (resume: --resume ${sessionPath})` : "";
        const h2 = ev.evidence?.guard === "repeat-failure";
        const h3 = ev.evidence?.guard === "same-error-stall";
        // 2026-10-28 audit fix: every stall guard fires AFTER its
        // triggering call executed (the result is replaced, not
        // prevented) — the old "the repeat was not re-executed" wording
        // was false. Only the sequential skip prevents queued calls; when
        // it did, `evidence.skipped` says how many.
        const skipped =
          ev.evidence && "skipped" in ev.evidence && (ev.evidence.skipped ?? 0) > 0
            ? ` ${ev.evidence.skipped} further queued call(s) in the batch were skipped (not executed).`
            : "";
        sinks.err.write(
          `\n${
            h3
              ? "stall: the same tool returned the same error 5 times IN A ROW even as the arguments varied — rephrasing does not change the outcome. The error names the cause: read what it points at, change approach, or explain the unresolved failure"
              : h2
              ? "stall: the same tool returned the identical error 3 times within its last 8 calls for identical arguments. Change the operation or explain the unresolved failure"
              : "stall: the same tool failed 3 times with a permission denial within its last 8 calls — the sandbox boundary is deterministic. Change approach (a workspace path / a command the sandbox allows) or re-run with --no-sandbox"
          }${skipped}${ev.evidence ? `\n${guardEvidenceNote(ev.evidence)}` : ""}${resume}\n`,
        );
      }
      break;
    default:
      break; // start/turn/tool-call stream events: nothing to print
  }
}

/** Wait for pending stdout/stderr writes to flush before exiting (TTY/pipe). */
async function flushSinks(sinks: PrintSinks): Promise<void> {
  await Promise.all([
    new Promise<void>((r) => sinks.out.write("", () => r())),
    new Promise<void>((r) => sinks.err.write("", () => r())),
  ]);
}

// ─────────────────────────────── compaction (shared) ───────────────────────────────

/**
 * D — the compaction ladder, shared by the auto trigger (prepareNextTurn)
 * and the manual `/compact` (A6). When the trigger fired (or `force`) but
 * `compactContext` returned undefined:
 *   1. retry once with a shrunken transcript (halved clips) — covers
 *      transient failures and "summarizer input too big";
 *   2. rule-based fallback (no LLM) — the folded prefix becomes a small
 *      notice (SUMMARY_MARKER + count + file ops); the event carries
 *      `degraded: true`;
 *   3. no plan at all (context too short to fold) → skip, stderr message.
 * A candidate that is a strict reduction but still exceeds the window's
 * input budget (the kept tail is atomic — indivisible units can't be
 * shrunk) is APPLIED, not retried: it is the best available context, and
 * the event carries `overBudget: true` (stderr explains).
 * Session entry + `context_compacted` event are written here (one place).
 * Returns the new context, or undefined when nothing could be compacted.
 */
export async function compactNow(deps: {
  streamFn: StreamFn;
  model: ModelConfig;
  signal: AbortSignal;
  context: AgentMessage[];
  session?: SessionType | null;
  ids: Map<AgentMessage, string>;
  systemPrompt: string;
  compactKeepTokens?: number;
  charsPerToken?: number;
  /** Fixed prompt overhead (system prompt + tool schemas), in estimated
   *  tokens — included in the actual next-request estimate. */
  promptOverheadTokens?: number;
  /** A6: skip the shouldCompact trigger check (manual /compact). */
  force?: boolean;
  /** D26 (lossless fit policy): only APPLY a candidate that fits the input
   *  budget. The LLM rungs run `compactContext` in strict mode (its keep
   *  plan descends the budget ladder and only folds the live user prompt
   *  when no preserving plan can fit at all). A candidate that still does
   *  not fit (the mandatory floor is irreducible) is NOT applied as
   *  over-budget on the LLM rungs — the ladder falls through to the
   *  rule-based notice; an irreducible rule-based result is still applied
   *  (best effort, flagged). The manual `/compact` keeps the legacy
   *  best-effort behavior: the user explicitly asked, and the kept tail
   *  (with the prompt) stays verbatim with the `overBudget` event flag. */
  strictFit?: boolean;
  sinks: PrintSinks;
  onEvent: (ev: AgentEvent) => Promise<void>;
}): Promise<AgentMessage[] | undefined> {
  const { session, ids, sinks } = deps;
  const cpt = deps.charsPerToken ?? 4;
  const strictFit = deps.strictFit === true;
  const lastAsst = [...deps.context]
    .reverse()
    .find((m): m is AssistantMessage => m.role === "assistant");
  const promptOverheadTokens = deps.promptOverheadTokens ?? 0;
  const currentRequestEstimate = estimateTokens(deps.context, cpt) + promptOverheadTokens;
  // The estimate-based trigger only helps when folding can actually make the
  // request fit: the irreducible overhead (system prompt + tool schemas) +
  // output cap + slack must leave positive room for the foldable context.
  // Otherwise the overhead alone exceeds the window and no compaction can
  // make the request fit — the usage-based trigger is the right signal there
  // (and the request will fail loudly anyway). Without this gate the
  // overhead inflates the estimate and fires the trigger on the INITIAL
  // context (before any LLM call) with a bogus tokensBefore.
  const foldableRoom =
    deps.model.contextWindow - promptOverheadTokens - deps.model.maxTokens - 1024;
  const actualRequestNeedsCompaction =
    foldableRoom > 0 &&
    currentRequestEstimate + deps.model.maxTokens + 1024 > deps.model.contextWindow;
  if (
    !deps.force &&
    !actualRequestNeedsCompaction &&
    // The usage-based trigger uses the COMPACTION RESERVE (a leading
    // threshold), not maxTokens — the separate `actualRequestNeedsCompaction`
    // fit check above still reserves the full maxTokens for the next output.
    !shouldCompact(lastAsst?.usage, deps.model.contextWindow, compactionReserve(deps.model))
  ) {
    return undefined;
  }
  const tokensBefore = lastAsst?.usage?.totalTokens ?? currentRequestEstimate;
  // Reserve the fixed prompt overhead AND the summarizer's output budget in
  // the keep plan: the candidate is [summary, …kept] + overhead, so the keep
  // window must leave room for both (D26 — the overhead was counted in the
  // trigger but not fully reserved against the kept context). The summary is
  // bounded by the summarizer's maxTokens (a summary hitting the cap is
  // rejected), so that is the reservation. compactContext applies the same
  // reservation to its own plan; this keeps compactNow's ruleBasedShrink
  // fallback on the same budget so the ladder is consistent.
  //
  // The reserved headroom (window − maxTokens − slack − overhead −
  // summaryBudget) is the budget the keep plan must fit within. The keep
  // plan targets the headroom in ALL regimes (the old 512 floor is gone — it
  // was a no-op when headroom ≥ 512, and when headroom < 512 it DEFENDED the
  // reservation: a 512-token keep target left no room for the overhead +
  // summary, so the candidate could exceed the input budget by far more than
  // one atomic unit). A negative headroom is fine: planCompaction with a
  // small/negative keepTokens keeps the minimal atomic suffix (the walk
  // breaks on the first unit). Resulting guarantee (the keep budget is a
  // PLANNING target, not a hard cap — two bounded extensions can push the
  // kept suffix past it): (1) atomic units can't be split, so the kept suffix
  // may overshoot the target by at most ONE indivisible unit (and an accepted
  // summary is bounded by the summarizer's maxTokens); (2) planCompaction's
  // mandatory last-user preservation moves the keep boundary back to the most
  // recent user message, which can be MANY units behind the target — so the
  // kept suffix (and the candidate) can exceed the target by more than one
  // indivisible unit. In the normal regime (no last-user extension) the
  // candidate [summary, …kept] + overhead is bounded by requestBudget + one
  // indivisible unit; when the last-user extension fires it is bounded by
  // requestBudget + the extension. When the headroom is below 512 (or
  // negative), the plan keeps the minimal atomic suffix and the candidate can
  // still exceed requestBudget — best effort. In ALL cases the applied
  // candidate is validated against requestBudget below and flagged `overBudget`
  // when it exceeds the budget (it is still a strict reduction of the old
  // context), so the caller always knows when it was over budget.
  const summaryBudget = summarizerMaxTokens(deps.model);
  const headroom =
    deps.model.contextWindow - deps.model.maxTokens - 1024 - promptOverheadTokens - summaryBudget;
  const windowCap = headroom;
  const keepTokens = Math.min(deps.compactKeepTokens ?? 8192, windowCap);
  const requestBudget = deps.model.contextWindow - deps.model.maxTokens - 1024;
  const emit = async (
    rawSummary: string,
    kept: AgentMessage[],
    kind: "summary" | "degraded" | "degraded-over-budget" | "over-budget",
  ): Promise<AgentMessage[] | undefined> => {
    const summaryMsg = makeSummaryMessage(rawSummary);
    if (session) {
      const firstId = ids.get(kept[0]!);
      if (!firstId) {
        // A candidate was produced but can't be persisted (no session entry
        // ids) — nothing is compacted. Emit the skip as an EVENT (not a
        // direct stderr write) so the TUI, whose sinks are nulled, still
        // surfaces it; the CLI prints it via printEvent.
        await deps.onEvent({
          type: "compaction_skipped",
          reason: "compaction skipped — kept messages have no session entry ids",
        });
        return undefined;
      }
      const entryId = await session.appendCompaction(rawSummary, firstId, tokensBefore);
      ids.set(summaryMsg, entryId);
    }
    const newContext = [summaryMsg, ...kept];
    await deps.onEvent({
      type: "context_compacted",
      tokensBefore,
      messagesKept: kept.length,
      summaryChars: rawSummary.length,
      contextTokens: estimateTokens(newContext, cpt),
      ...(kind === "degraded" || kind === "degraded-over-budget" ? { degraded: true } : {}),
      ...(kind === "over-budget" || kind === "degraded-over-budget" ? { overBudget: true } : {}),
    });
    return newContext;
  };

  // The candidate ladder. Every rung returns a STRICTLY smaller context
  // (compactContext / ruleBasedShrink both refuse growth); the difference
  // between rungs is how much of the folded prefix survives:
  //   LLM summary → LLM summary (shrunken transcript) → rule-based notice.
  // Legacy policy (manual /compact): a candidate that still exceeds the
  // window's input budget is NOT a failure — it is the best available
  // context (the kept tail is atomic and irreducible), so it is applied and
  // flagged `overBudget` instead of falling through to a lossier rung.
  // D26 strict-fit policy (the auto trigger): a fitting candidate is always
  // preferred. `compactContext` in strict mode already descends the keep
  // ladder (folding oldest units, and — only when nothing preserving the
  // live prompt fits — folding the prompt itself, task carried by the
  // summary). A non-fitting summary candidate is retried ONCE with a
  // shrunken transcript (the only lever left is the summary's own size);
  // when even that doesn't fit, the smaller non-fitting candidate is
  // applied best-effort with an honest `overBudget` event flag — it beats
  // the rule-based notice (a ≤512-char notice is not necessarily smaller
  // than the narrative summary, and carries far less). The notice rung is
  // taken when no LLM candidate exists at all, or when it fits while the
  // summaries don't; a notice that is ITSELF over budget is only applied
  // when no LLM candidate exists (strict mode).
  const tryLlm = (transcriptOpts?: { perMessageChars?: number; totalChars?: number; toolResultChars?: number }) =>
    compactContext({
      streamFn: deps.streamFn,
      model: deps.model,
      signal: deps.signal,
      context: deps.context,
      keepTokens,
      charsPerToken: cpt,
      promptOverheadTokens: deps.promptOverheadTokens,
      transcriptOpts,
      force: deps.force,
      triggered: true,
      ...(strictFit ? { strictFit: true } : {}),
    });
  let bestOver: CompactContextResult | undefined; // the smaller of the non-fitting LLM candidates
  let r = await tryLlm();
  // A user abort (ESC) inside the summarizer stream — even when it left the
  // caller's signal unset — is terminal intent: stop the whole ladder, do
  // not retry and do not apply a lossy fallback right after the cancel
  // (audit finding 3).
  if (r === COMPACT_ABORTED) return undefined;
  if (r) {
    if (r.fitsInputBudget) return await emit(r.summary, r.kept, "summary");
    if (!strictFit) {
      sinks.err.write(
        `compaction: summary is smaller than the history but still over the window (~${r.estimatedTokensAfter} of ~${requestBudget} budgeted tokens; the kept tail is irreducible) — keeping it\n`,
      );
      return await emit(r.summary, r.kept, "over-budget");
    }
    // Strict fit: over budget. The transcript retry only helps through a
    // SMALLER SUMMARY — when the kept suffix + overhead alone already bust
    // the budget, even an empty summary can't fix it, so a second call
    // would burn tokens for nothing: apply this candidate best-effort.
    const keptFloor = estimateTokens(r.kept, cpt) + promptOverheadTokens;
    if (keptFloor >= requestBudget) {
      sinks.err.write(
        `compaction: summary candidate (~${r.estimatedTokensAfter}) is over the window (~${requestBudget}); the kept tail alone (~${keptFloor}) makes any fit impossible — applying the best candidate\n`,
      );
      return await emit(r.summary, r.kept, "over-budget");
    }
    bestOver = r; // fall through to the retry; a smaller summary may fit
  }
  // Cancellation is user intent, not a transient summarizer failure: do not
  // retry or apply a lossy fallback after the caller aborted compaction.
  if (deps.signal.aborted) return undefined;

  // D1: retry once with a shrunken transcript (halved clips).
  sinks.err.write("compaction: no fitting summary yet — retrying with a smaller transcript\n");
  r = await tryLlm({ perMessageChars: 750, totalChars: 12000, toolResultChars: 1000 });
  // Same as above: an abort in the retry is terminal for the ladder.
  if (r === COMPACT_ABORTED) return undefined;
  if (r) {
    if (r.fitsInputBudget) return await emit(r.summary, r.kept, "summary");
    if (!strictFit) {
      sinks.err.write(
        `compaction: summary is smaller than the history but still over the window (~${r.estimatedTokensAfter} of ~${requestBudget} budgeted tokens; the kept tail is irreducible) — keeping it\n`,
      );
      return await emit(r.summary, r.kept, "over-budget");
    }
    // Strict fit, neither LLM candidate fits: prefer the SMALLER one, then
    // the rule-based notice (below) only if it fits while the summaries
    // don't — otherwise this best candidate is applied flagged overBudget.
    if (!bestOver || r.estimatedTokensAfter < bestOver.estimatedTokensAfter) bestOver = r;
  }
  if (deps.signal.aborted) return undefined;

  // D2: rule-based fallback (no LLM). Always preserves the live prompt.
  // Under strict fit the keep plan also descends to the budget (shrinkToFit):
  // compactContext's prompt-fold rung is gated on "even the notice cannot
  // fit a preserving plan", and that gate is evaluated against the SHRUNK
  // preserving suffix — this rung must offer exactly that suffix, else the
  // gate and the applied candidate disagree.
  const shrink = ruleBasedShrink(deps.context, keepTokens, cpt, {
    shrinkToFit: strictFit,
  });
  if (shrink) {
    // Honest budget verdict for the notice candidate (kept + notice +
    // overhead).
    const noticeAfter =
      estimateTokens([shrink.notice, ...shrink.kept], cpt) + promptOverheadTokens;
    const noticeOverBudget = noticeAfter > requestBudget;
    // Strict fit and a non-fitting LLM candidate: the notice wins ONLY if
    // it fits while the summaries didn't (fitting beats informative). When
    // the notice is also over budget, the better LLM candidate — smaller
    // AND carrying the narrative — is applied instead.
    if (strictFit && bestOver) {
      if (noticeOverBudget) {
        sinks.err.write(
          `compaction: no candidate fits the window (~${requestBudget}); applying the best summary candidate (~${bestOver.estimatedTokensAfter}, kept tail irreducible)\n`,
        );
        return await emit(bestOver.summary, bestOver.kept, "over-budget");
      }
      // fall through: the fitting notice beats non-fitting summaries
    }
    sinks.err.write(
      strictFit && noticeOverBudget
        ? `compaction: rule-based notice applied over the window (~${noticeAfter} of ~${requestBudget} budgeted tokens; the kept tail is irreducible)\n`
        : "compaction: summary failed twice — fell back to rule-based shrink\n",
    );
    // The notice is a full UserMessage (marker + raw); the session entry
    // stores the raw part so replay re-adds the marker (same as the LLM path).
    const raw = shrink.notice.content.startsWith(SUMMARY_MARKER)
      ? shrink.notice.content.slice(SUMMARY_MARKER.length + 2)
      : shrink.notice.content;
    return await emit(raw, shrink.kept, noticeOverBudget ? "degraded-over-budget" : "degraded");
  }
  // D3: context too short to fold — but a non-fitting LLM candidate is
  // still better than nothing (strict mode: it is the best available).
  if (strictFit && bestOver) {
    sinks.err.write(
      `compaction: no candidate fits the window (~${requestBudget}); applying the best summary candidate (~${bestOver.estimatedTokensAfter})\n`,
    );
    return await emit(bestOver.summary, bestOver.kept, "over-budget");
  }
  // D3: context too short to fold — the skip. Emit it as an EVENT (not a
  // direct stderr write) so the TUI, whose sinks are nulled, still surfaces
  // it; the CLI prints it via printEvent.
  await deps.onEvent({
    type: "compaction_skipped",
    reason: "compaction failed and no safe shrink is possible — the next call may exceed the window",
  });
  return undefined;
}

// ─────────────────────────────── one turn (persist) ───────────────────────────────

/**
 * One REPL/one-shot turn: append the user message to the session FIRST (a
 * kill mid-run keeps the prompt), run the loop, persisting each new message
 * as it enters the context (WS9: compaction boundaries need the entry ids,
 * and a kill mid-run keeps the whole run, not just the prompt). Returns
 * { outcome, context }.
 */
export async function runTurn(opts: {
  model: ModelConfig;
  systemPrompt: string;
  tools: Tool[];
  streamFn: StreamFn;
  controller: AbortController;
  context: AgentMessage[];
  session?: SessionType;
  prompt: string;
  sinks: PrintSinks;
  /** C24: undefined = derive the runaway-loop cap from the model.
   *  C26: per-cycle budget (the loop auto-continues on exhaustion). */
  maxTurns?: number;
  /** C26: undefined = default continuation count; 0 = legacy hard stop. */
  maxContinuations?: number;
  executeToolCall?: ExecuteToolCall;
  /** WS9: message → session entry id (session-lifetime; resume seeds it
   *  from the replayed context). */
  entryIds?: Map<AgentMessage, string>;
  /** WS9: disable auto-compaction (default: on — compaction is context
   *  management, independent of session persistence). */
  noCompact?: boolean;
  /** WS9: estimated tokens kept after a compaction (default 8192). */
  compactKeepTokens?: number;
  /** Calibrated chars-per-token (calibrateCharsPerToken) — session-lifetime
   *  state the driver carries across turns; runTurn refines it from each
   *  assistant usage and returns the updated value. Default 4 (uncalibrated). */
  charsPerToken?: number;
  /** WS10: extra consumer of the event stream (the TUI renders from it). */
  tap?: (ev: AgentEvent) => void;
  /** Steering queue (TUI): guidance typed during the run, drained per turn. */
  steeringQueue?: SteeringQueue;
}): Promise<{ outcome: RunOutcome; context: AgentMessage[]; charsPerToken: number }> {
  const { controller, context, session } = opts;
  // P2 (docs/11 §14.1): driver-allocated run identity for this invocation
  // against the session; carried to the terminal runEnd entry (envelope
  // attachment on observation events lands with the supervisor, P7).
  const runId = randomUUID();
  const user: UserMessage = { role: "user", content: opts.prompt, timestamp: Date.now() };
  const seeded: AgentMessage[] = [...context, user];
  const ids = opts.entryIds ?? new Map<AgentMessage, string>();
  if (session) ids.set(user, await session.appendMessage(user));

  const persist = (m: AgentMessage, steering?: SteeringMeta): Promise<void> =>
    (async () => {
      const id = await session!.appendMessage(m, steering);
      ids.set(m, id);
    })();

  // WS9 (D10): between LLM turns, if the last assistant usage would push
  // the next prompt past the window, fold the older messages into a
  // summary (one silent LLM call) and replace the context with
  // [summary, …kept]. Compaction is CONTEXT management — it runs whenever
  // the trigger fires, with or without a session file; the session (when
  // present) additionally gets a `compaction` entry so a resume replays the
  // boundary. The UI gets a context_compacted event. A failed/empty summary
  // call skips compaction (context unchanged) — it never fails the run (I3).
  // Session-lifetime calibrated chars-per-token (A1): the driver seeds it
  // (opts.charsPerToken) and each runTurn returns the refined value.
  let cpt = opts.charsPerToken ?? 4;
  let prepareNextTurn: ((ctx: AgentMessage[]) => Promise<AgentMessage[] | undefined>) | undefined;
  if (!opts.noCompact) {
    prepareNextTurn = async (ctx: AgentMessage[]) => {
      // Calibrate the token estimate from the last real usage (chars/4
      // underestimates dense code/JSON 2–3×, which would leave the
      // compacted context OVER the window → immediate re-compaction).
      const lastAsst = [...ctx]
        .reverse()
        .find((m): m is AssistantMessage => m.role === "assistant");
      if (lastAsst?.usage) {
        cpt = calibrateCharsPerToken(lastAsst.usage, ctx, opts.systemPrompt.length);
      }
      // D: the trigger check, retry ladder, rule-based fallback, session
      // entry, and the context_compacted event all live in compactNow.
      // D26 strict fit: the AUTO path must never send an over-budget
      // request if any fold sequence fits — the keep ladder folds oldest
      // first and folds the live prompt (task carried by the summary) only
      // as the last resort. Manual /compact keeps the legacy best-effort
      // policy (the user asked explicitly; the tail stays verbatim).
      return compactNow({
        streamFn: opts.streamFn,
        model: opts.model,
        signal: controller.signal,
        context: ctx,
        session,
        ids,
        systemPrompt: opts.systemPrompt,
        compactKeepTokens: opts.compactKeepTokens,
        charsPerToken: cpt,
        promptOverheadTokens: estimatePromptOverheadTokens(opts.systemPrompt.length, opts.tools, cpt),
        strictFit: true,
        sinks: opts.sinks,
        onEvent: report,
      });
    };
  }

  const report = (ev: AgentEvent): Promise<void> => onEvent(ev);
  const onEvent = async (ev: AgentEvent): Promise<void> => {
    if (session) {
      // Incremental persistence: every message lands in the file the moment
      // it becomes part of the context (same file order as the old
      // append-after-agent_end — user, then the run's messages in event
      // order).
      if (ev.type === "done") await persist(ev.message);
      else if (ev.type === "tool_execution_end") await persist(ev.result);
      else if (ev.type === "agent_end") {
        if (ev.evidence !== undefined)
          // D33 (docs/08 §10): the guard-stop evidence entry — written AFTER
          // the run's messages (same file order as the stop), skipped when no
          // session is open. Replay ignores it; the transcript names itself.
          await session.appendGuardStop(ev.evidence);
        // P2 (docs/11 §2/§13.4): the terminal record — "the run ended and
        // why", never "the task passed". Last entry of the run in the file.
        // "toolUse" can't terminate a run; if one ever leaks, write nothing
        // (absence → `unknown`, the honest classification).
        const endReason = driverRunEndReason(ev.stopReason);
        if (endReason !== undefined) await session.appendRunEnd(runId, endReason);
      }
      else if (ev.type === "progress_nudge")
        // P1 (docs/11 §14.6): persisted warn evidence — every fire, every
        // mode (the live event died with the process; the supervisor tails
        // warn evidence from the file). Replay ignores it.
        await session.appendProgressNudge({
          kind: ev.kind,
          mode: ev.mode,
          turn: ev.turn,
          count: ev.count,
          ...(ev.target !== undefined ? { target: ev.target } : {}),
        });
      else if (ev.type === "steer")
        // The steer's user message is pushed to the context by the loop but
        // travels only as an event — persist the EXACT object the loop
        // pushed (ev.message) so a resumed session keeps the guidance AND
        // the entry-id map stays consistent: compaction keys ids by message
        // identity, so a steer that becomes the first kept message must
        // resolve to the entry persisted here.
        await persist(ev.message, ev.steering);
    }
    opts.tap?.(ev);
    printEvent(ev, opts.sinks, session?.path);
  };

  const outcome = await runAgent({
    model: opts.model,
    systemPrompt: opts.systemPrompt,
    tools: opts.tools,
    streamFn: opts.streamFn,
    signal: controller.signal,
    initialMessages: seeded,
    onEvent,
    prepareNextTurn,
    maxTurns: opts.maxTurns,
    maxContinuations: opts.maxContinuations,
    executeToolCall: opts.executeToolCall,
    steeringQueue: opts.steeringQueue,
  });

  return { outcome, context: outcome.messages, charsPerToken: cpt };
}

/** Extract the final assistant text from a run's context (the reply that
 *  goes back to the bot). Empty when the run produced no text (e.g. it ended
 *  on a tool call or an error) — the caller then sends a fallback. */
export function finalAssistantText(ctx: AgentMessage[]): string {
  for (let i = ctx.length - 1; i >= 0; i--) {
    const m = ctx[i]!;
    if (m.role !== "assistant") continue;
    const text = m.content
      .filter((b): b is TextBlock => b.type === "text")
      .map((b) => b.text)
      .join("")
      .trim();
    if (text !== "") return text;
  }
  return "";
}

// ─────────────────────────────────── main ───────────────────────────────────

const HELP = `tre. — Tre Coding Agent: a small, fully-owned coding-agent harness

Usage:
  tre. run "prompt"             one-shot run (exit when the run ends)
  tre.                          interactive: the Ink TUI on a TTY, the plain
                                REPL when stdin is piped
  tre. tui                      interactive Ink TUI (streaming,
                                ↑/↓ history, ctrl+c abort/quit)
  tre. --plain                  interactive plain REPL (even on a TTY)

ChatGPT Plus (no API key — D15):
  tre. login [chatgpt]          log in with your ChatGPT account (opens the
                                browser; waits for the local callback or a
                                pasted redirect URL). Stores tokens in
                                ~/.tre/chatgpt-auth.json.
  tre. auth status              show the stored login (email, plan, expiry)
  tre. auth logout              delete the stored tokens
  Then point a models.json entry at the Responses API:
    { "api": "openai-responses", "auth": "chatgpt-oauth",
      "baseUrl": "https://api.openai.com/v1", "id": "<model>" }

Steering (TUI): while a run is in flight, typing a line and pressing enter
injects it as a user message mid-run — the model reacts to it on its next
turn instead of waiting for a new prompt. /quit (or /exit) still aborts.
/restart relaunches tre. in place (same session + settings) without
quitting — the new process resumes the session automatically.

Options:
  --model <id>       model id from models.json (default: the file's "default")
  --models <file>    models.json path (default: ~/.tre/tre/models.json)
  --tools <list>     read,write,edit,bash,subtask — or "all" (default) / "none"
  --cwd <dir>        project root: the agent's working directory and the
                     sandbox boundary for file tools (default: process cwd)
  --extra-root <dir> C35: an ADDITIONAL read/write root in addition to the
                     workspace (repeatable). ONE-SHOT: it applies to THIS launch
                     only and is NEVER written to tre.json — re-pass it on each
                     launch, or add it to tre.json to make it durable. Must be
                     an existing, non-sensitive dir under your home dir — the
                     startup refuses otherwise (the kernel sandbox + the
                     write/edit path sandbox both re-allow it; siblings and
                     everything else stay denied). C36: the DURABLE baseline is
                     tre.json (nearest above the launch dir, then
                     ~/.tre/tre.json) with { "extraRoots": [ ... ] }; the flag
                     appends to it for this launch. Entries (config or flag)
                     may use ~ or ~/ (expanded against your home dir, like a
                     shell) — e.g. ~/kubeconfigs
  --mcp <file|none>  WS12: MCP servers (stdio). Config home is tre.json
                     (nearest above the launch dir, then ~/.tre/tre.json) with
                     { "mcpServers": { "<name>": { "command", "args", ... } } }.
                     --mcp <file> uses an explicit config path (tests);
                     --mcp none disables all servers for this launch. Imported
                     tools are ADDITIVE to the built-in set — --tools filters
                     the built-ins only and CANNOT name/filter MCP tools (the
                     per-server "tools" allowlist in tre.json is the MCP-scoped
                     equivalent). A server's tools default to ASK (prompt in
                     ask/yes, block in no) unless the server is "trust": true.
  --steer-file <path>
                     P3b (docs/11 §3/S2): file-backed steering delivery. The
                     harness drains the JSONL appended by a supervisor at
                     every turn boundary (request-id dedup over the session
                     transcript; malformed lines skipped+counted; torn
                     trailing lines held, never repaired). Requires a session
                     file (--session/--resume/--session-auto) — the
                     transcript is the dedup authority. Absent flag = exactly
                     today's behavior.
  --session <file>   session file: create if absent, resume if present
  --resume <file>    resume an existing session file
  --session-auto     session file under ~/.tre/sessions/ (never inside the repo)
  --skills <dir>     skills dir (repeatable)
  --max-turns <n>    per-cycle LLM-turn cap (default: derived from the model's
                     contextWindow/maxTokens — hundreds of turns for a large
                     window; the runaway guard is always on). Durable in
                     tre.json as "maxTurns" — the flag overrides it.
  --max-continuations <n>
                     how many times the loop auto-continues when a cycle's
                     budget is exhausted (default 3 → 4 cycles; 0 = stop at
                     the first budget hit). Durable in tre.json as
                     "maxContinuations" — the flag overrides it. The
                     runaway-loop guard (repeated batch patterns)
                     is always on, regardless of these values.
  --ask              prompt for SENSITIVE + DESTRUCTIVE (workspace-scoped)
                     and mutating bash; read-only bash, reversible
                     git/npm/filesystem ops, and in-workspace write/edit run
                     without a prompt (the pre-auto-approve behavior)
  --yes              (DEFAULT) auto-approve everything except SYSTEMIC
                     sensitive reads + destructive commands (blocked in
                     every mode); workspace-scoped work runs without a
                     prompt
  --no-approve       never prompt: only read-only, non-sensitive bash is
                     allowed; everything else is blocked with an error
                     result (fail-closed, for non-interactive runs)
  --no-compact       disable auto-compaction (on by default — context management, session or not)
  --compact-keep <n> estimated tokens to keep after a compaction (default
                     8192)
  --no-sandbox       run bash without the kernel file-access sandbox (on by
                     default; shared network unless --sandbox-net=none)
                     default where a backend exists: Seatbelt on macOS,
                     Bubblewrap on Linux; an honest banner when unavailable)
  --plain            interactive plain REPL (one prompt per line) instead of
                     the TUI — the default when stdin is piped anyway

Safety (WS7/WS11): the read tool may read any file on the system (no root
restriction) — EXCEPT system-level sensitive material (secret/key paths that
resolve OUTSIDE the workspace: ~/.ssh/, ~/.aws/, ~/.gnupg/, ~/.kube/,
~/.config/gcloud/, ~/.docker/config.json, ~/.netrc, /etc/shadow,
id_rsa*/id_ed25519*, *.pem/*.key/*.p12/*.pfx, .env-family), which is
BLOCKED in every mode (across the board). A sensitive path INSIDE the
workspace (e.g. a project .env) is allowed in the default mode. write/edit
are sandboxed to the project root (--cwd or the process cwd) — paths that
escape it (../, absolute paths, symlinks) are refused. C35: --extra-root
adds explicitly assigned read/write roots (non-sensitive dirs under your
home) to that boundary, for the file tools AND the bash sandbox — ONE-SHOT
(this launch only, never written to tre.json); the durable baseline is
tre.json (C36), which the flag appends to. The
bash tool runs in the project root under a kernel sandbox with the same
boundary where a backend exists (Seatbelt on macOS, Bubblewrap on Linux);
elsewhere it runs in the project root unsandboxed.
Approval (D8): the DEFAULT mode (yes) auto-approves everything except
SYSTEMIC sensitive reads and SYSTEMIC destructive commands (dd to /dev/*,
raw-device redirects, mkfs, fork bomb, shutdown/reboot — inherently
system-wide), which are BLOCKED in every mode. Workspace-scoped destructive
actions (recursive rm, ANY git push, git reset --hard, forced git clean,
git branch -D, git checkout . / checkout -- <path> / git restore) are
allowed in the default mode — the sandbox confines them to the workspace and
the codebase is backed up to git. --ask prompts for those (plus SENSITIVE
and mutating bash) instead; --no-approve allows ONLY read-only,
non-sensitive bash. Anything but y is a denial, and a denial/block comes
back to the model as an error result.

SIGINT during a run aborts the run (second SIGINT exits).`;

export interface MainDeps {
  streamFn?: StreamFn;
  cwd?: string;
  /** Injectable sinks (tests capture output); defaults to the real streams. */
  sinks?: PrintSinks;
  /** Injectable approval prompt (tests); default: a readline question. */
  askApproval?: AskApproval;
  /** Injectable REPL input stream (tests): a fresh Readable per test — the
   *  shared process.stdin can only be pushed-to ONCE (EOF), so multiple
   *  REPL tests in one process would otherwise hit ERR_STREAM_PUSH_AFTER_EOF. */
  stdin?: NodeJS.ReadableStream;
  /** C36: override the tre.json path (tests). undefined = the normal
   *  lookup (nearest tre.json above the launch dir, then ~/.tre/tre.json). */
  treConfigPath?: string;
  /** Telegram driver bridge (tests inject a fake). undefined = the real
   *  spawn-based bridge (enabled only when ~/.tre/telegram.json + the helper
   *  exist). */
  telegramBridge?: TelegramBridge;
  /** Telegram driver overrides (tests injecting a fake bridge). Production
   *  uses the long-poll cadence (TELEGRAM_LONG_POLL_SEC, 15s). A fake-bridge
   *  test lowers `minIntervalMs`/`failBaseMs`: the driver's min-interval guard
   *  (driver.ts loop-prevention #2) paces the poll loop and a fake poll returns
   *  instantly — at the 15s default a steer/idle round-trip would take longer
   *  than any test may wait. No production caller sets these. */
  telegramDriverOpts?: { minIntervalMs?: number; failBaseMs?: number; failCapMs?: number };
  /** Worker registry dir override (tests); undefined uses the shared home registry. */
  workerDir?: string;
  /** Injectable home dir (tests); default: os.homedir(). */
  home?: string;
  /** Injectable fetch for the background pricing warm-up (tests): lets a
   *  test HANG the fetch to prove main() aborts it on exit (a hung
   *  connection must not hold the process open). undefined = the real
   *  global fetch. */
  pricesFetch?: typeof fetch;
  /** WS12: injectable MCP spawn function (tests). undefined = the real
   *  `spawnMcpServer` (a detached child process). A test hands in a fake
   *  that wraps an in-process mock transport — no child, no sandbox, and
   *  deterministic control over the teardown outcome (a close() that
   *  rejects models an unconfirmed process group). */
  mcpSpawnFn?: McpSpawnFn;
  /** Lifecycle seam (tests): called with the created/opened Session before
   *  the CLI/TUI consumes it, so a test can assert the session's lifecycle
   *  (e.g. that the non-TTY TUI refusal CLOSES the FileHandle — appends
   *  after main() returns must reject). No production caller. undefined =
   *  no hook. */
  sessionHook?: (session: SessionType) => void;
  /** Lifecycle seam (tests): called with the one-shot's TelegramDriver
   *  after construction, BEFORE `start()` and before the turn body is
   *  reserved — so a test can hold the turn mutex and race a lifecycle
   *  stop() against startup (the F2 `turnOut === undefined` → exit 130
   *  contract, audit R1-round4 recommendation R2). No production caller. */
  telegramDriverHook?: (driver: TelegramDriver) => void;
  /** Prompt seam (tests): replaces the built system prompt wholesale. The
   *  real prompt's VARIABLE sections (skills index, project context) are
   *  machine-level state — a dev box with ~/.tre skills carries ~4.6k tokens
   *  of overhead where a clean CI runner has ~0.4k — which flips the
   *  compaction trigger's `foldableRoom` sign for tiny-window models. Tests
   *  that reason about the trigger math pin the prompt here so they are
   *  deterministic on every host. No production caller. */
  systemPrompt?: string;
}

/**
 * WS7: one-shot default approver — a throwaway readline per question
 * (nothing else consumes stdin in one-shot mode). Non-TTY stdin → deny
 * immediately (fail-closed: no human can answer; use --yes/--no-approve).
 * EOF/error → deny. TTY: the question is shown as the readline prompt.
 */
function makeTempReadlineAsk(): AskApproval {
  return (question) => {
    if (!process.stdin.isTTY) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      let rl: Interface | undefined;
      let settled = false;
      const done = (v: boolean): void => {
        if (settled) return;
        settled = true;
        try {
          rl?.close();
        } catch {
          // already closed — fine
        }
        resolve(v);
      };
      try {
        rl = createInterface({ input: process.stdin, output: process.stdout });
      } catch {
        done(false);
        return;
      }
      rl.setPrompt(question);
      rl.prompt();
      rl.once("line", (line: string) => done(/^y(es)?$/i.test(line.trim())));
      rl.once("close", () => done(false));
    });
  };
}

/**
 * WS7: wraps an approver — serializes prompts (a parallel batch may hold
 * several gated calls, only one question may be on screen at a time) and,
 * on non-TTY stdin, logs the question to stderr (the readline prompt is
 * not visible there).
 */
export function makeInteractiveAsk(inner: AskApproval, err: PrintSinks["err"]): AskApproval {
  const queued = makeAskQueue(inner);
  return (q) => {
    if (!process.stdin.isTTY) err.write(q + "\n");
    return queued(q);
  };
}

/**
 * The behavior-settings lines shown at startup: the CURRENT approval mode +
 * sandbox state, what is always blocked (systemic sensitive/destructive),
 * and the OPTIONAL flags that change the behavior. `mode` is the resolved
 * ApprovalMode; `sandboxOn` is whether the kernel sandbox is active;
 * `durableRoots` (C36, from tre.json) and `oneShotRoots` (C35, from the
 * --extra-root flag) are the explicitly assigned additional read/write
 * regions, shown SEPARATELY so the one-shot-vs-durable distinction is
 * unmissable (each is omitted from the summary when empty; a one-shot root
 * also earns a note that it does not persist). The TUI seeds this as a
 * single multi-line info item; the plain CLI prints it to stderr.
 */
export function behaviorSettingsLines(
  mode: ApprovalMode,
  /** `true` = kernel sandbox active; `false` = user opted out (--no-sandbox);
   *  `"unsupported"` = the platform has no usable kernel sandbox backend
   *  (non-darwin/linux, or bwrap missing/refused) — bash runs UNSANDBOXED
   *  and the approval gate is the only boundary. */
  sandboxOn: boolean | "unsupported",
  durableRoots: string[] = [],
  oneShotRoots: string[] = [],
  skills: { name: string; description: string }[] = [],
  implicitRoot?: string,
  /** The EFFECTIVE per-cycle turn cap after precedence (CLI flag > tre.json
   *  > the model-derived default). undefined = derived from the model —
   *  the summary only shows the budget when it is explicitly set. */
  maxTurns?: number,
  /** The EFFECTIVE continuation count after precedence (CLI flag >
   *  tre.json > the loop's default 3). undefined = default — not shown. */
  maxContinuations?: number,
): string[] {
  const approval =
    mode === "yes"
      ? "auto-approve (default) — workspace-scoped work runs without a prompt"
      : mode === "ask"
        ? "ask — prompt for SENSITIVE + DESTRUCTIVE + mutating bash"
        : "no-approve (fail-closed) — only read-only, non-sensitive bash runs";
  const totalRoots = durableRoots.length + oneShotRoots.length;
  const sandbox =
    sandboxOn === "unsupported"
      ? "off (no kernel sandbox on this platform — bash runs UNSANDBOXED; the approval gate is the only boundary)"
      : sandboxOn
        ? totalRoots > 0
          ? `on (bash confined to the workspace + extra roots)`
          : "on (bash confined to the workspace)"
        : "off (--no-sandbox)";
  const lines = [
    "Getting started:",
    "  ChatGPT login: tre. login chatgpt (opens a browser; tokens are stored in ~/.tre/chatgpt-auth.json)",
    "  tre. can work with your configured models, inspect and edit project files, run commands, and use available skills.",
    "Behavior:",
    `  approval: ${approval}`,
    `  sandbox:  ${sandbox}`,
  ];
  if (implicitRoot) {
    lines.push(`  implicit root: ${implicitRoot}  (tre.'s own state dir — always read+write)`);
  }
  if (durableRoots.length > 0) {
    lines.push(
      `  extra roots (durable, from tre.json): ${durableRoots.join(", ")}  (read+write, in addition to the workspace)`,
    );
  }
  if (oneShotRoots.length > 0) {
    lines.push(
      `  extra roots (THIS LAUNCH ONLY, --extra-root): ${oneShotRoots.join(", ")}  (read+write, in addition to the workspace)`,
    );
    lines.push(
      "  note: --extra-root is one-shot (this launch only) and is NOT written to tre.json — to make a root durable, add it to tre.json",
    );
  }
  if (maxTurns !== undefined || maxContinuations !== undefined) {
    const turnPart = maxTurns !== undefined ? `${maxTurns} turns/cycle` : "derived turn cap";
    const contPart =
      maxContinuations !== undefined
        ? `${maxContinuations + 1} cycles (max-continuations ${maxContinuations})`
        : "4 cycles (default)";
    lines.push(`  turn budget: ${turnPart} × ${contPart}  (--max-turns / --max-continuations, or tre.json)`);
  }
  if (skills.length > 0) {
    lines.push(`  skills:   ${skills.length} available`);
    for (const skill of skills) {
      const desc =
        skill.description.length > 60 ? skill.description.slice(0, 60) + "…" : skill.description;
      lines.push(`    · ${skill.name} — ${desc}`);
    }
  }
  lines.push(
    "  blocked:  system-level sensitive reads + destructive commands (across the board)",
    "  optional: --ask (prompt per call) · --no-approve (fail-closed) · --no-sandbox · --extra-root <dir> (one-shot)",
  );
  return lines;
}

/**
 * Entry point. Returns the process exit code; never throws for expected
 * failures (I3). `deps` is for tests (inject streamFn/sinks); the real entry
 * uses the openAiStream wire layer.
 */
// SIGINT ownership: how many interactive drivers (TUI / plain REPL) currently
// own SIGINT in this process. The startup/teardown fallback handler stands
// down while this is > 0 — including STALE fallbacks left behind by a
// previous in-process main() invocation whose teardown ended unconfirmed.
let sigintInteractiveOwners = 0;

/**
 * F7/F4 (docs/24 §2.1/§2.4) — degraded-boot predicate, factored pure for
 * unit tests (no TTY harness in-repo). Degrade ONLY for an interactive
 * TUI launch: TTY stdin, ui tui (or auto with no prompt), not one-shot,
 * no subcommand. `run`/piped/`--plain` never degrade.
 */
export function wouldDegradeToTui(a: {
  stdinIsTTY: boolean; ui?: string; oneShot?: boolean; command?: string; prompt?: string;
}): boolean {
  return !a.oneShot && a.command === undefined && a.stdinIsTTY === true &&
    (a.ui === "tui" || (a.ui === "auto" && a.prompt === undefined));
}

/**
 * F4 — models target path for the /models-setup writer: explicit
 * --models wins, else the DISCOVERED catalog path (the file that was
 * actually read), else the home target. Writing to home when a catalog
 * was discovered elsewhere would silently create a second catalog.
 */
export function modelsTargetFor(a: {
  explicit?: string; discovered?: string | null; home: string;
}): string {
  return a.explicit ?? a.discovered ?? path.join(a.home, ".tre", "tre", "models.json");
}

export async function main(argv: string[], deps: MainDeps = {}): Promise<number> {
  // Owns the MCP lifecycle for this invocation. Every return path of the body
  // (early refusals included) funnels through this finally, so a session-open
  // failure or a non-TTY refusal can no longer leak spawned servers — and the
  // process-level signal/exit listeners come off only once teardown is done.
  const mcpHolder: McpHolder = { result: null, installed: false };
  mcpHolder.warn = (msg) => {
    (deps.sinks ?? { err: process.stderr }).err.write(msg + "\n");
  };
  try {
    return await mainBody(argv, deps, mcpHolder);
  } finally {
    if (mcpHolder.result) {
      const result = mcpHolder.result;
      try {
        await teardownAll(result);
        mcpHolder.result = null;
        mcpHolder.unconfirmed = false;
      } catch (e) {
        // An UNCONFIRMED group survived the graceful path. Make the final
        // synchronous SIGKILL attempt NOW (while the result is still held) and
        // report it — a silent discard would leave a live group unaddressed.
        killAll(result);
        mcpHolder.unconfirmed = true;
        mcpHolder.warn?.(
          `mcp: cleanup did not confirm every server exited — ${e instanceof Error ? e.message : String(e)} (SIGKILL sent)`,
        );
      }
    }
    if (mcpHolder.installed && mcpHolder.result === null) {
      // Keep the process-level backstop when a group could not be confirmed:
      // the exit listener stays so a later process exit still SIGKILLs it. It
      // is detached only on a fully confirmed teardown.
      if (!mcpHolder.unconfirmed) {
        process.off("exit", mcpHolder.onExit!);
        process.off("SIGTERM", mcpHolder.onSigterm!);
        process.off("SIGHUP", mcpHolder.onSighup!);
        process.off("SIGINT", mcpHolder.onSigint!);
      }
    }
  }
}

/** Per-invocation MCP lifecycle state, owned by main() and shared with the
 *  body. `result` is what teardown reaches; the listeners are the process
 *  backstop installed before any spawn and removed only after teardown. */
interface McpHolder {
  result: McpStartResult | null;
  installed: boolean;
  /** Set when a teardown could not confirm every group exited (the exit
   *  backstop is kept). */
  unconfirmed?: boolean;
  /** Reports a cleanup failure on the caller's error sink. */
  warn?: (msg: string) => void;
  onExit?: () => void;
  onSigterm?: () => void;
  onSighup?: () => void;
  onSigint?: () => void;
}

async function mainBody(argv: string[], deps: MainDeps, mcpHolder: McpHolder): Promise<number> {
  const args = parseArgs(argv);
  const sinks: PrintSinks = deps.sinks ?? { out: process.stdout, err: process.stderr };
  if (args.errors.includes("help")) {
    sinks.out.write(HELP + "\n");
    return 0;
  }
  if (args.errors.length > 0) {
    for (const e of args.errors) sinks.err.write(`error: ${e}\n`);
    return 2;
  }

  // Auditor delivery contract: a managed auditor spawn carries its
  // snapshot/meta paths and target digest in the environment. The CLI
  // validates those bytes before any model work and uses exactly them
  // as the one-shot prompt. A missing/mismatched delivery fails closed.
  // Auth subcommands (login/auth) are exempt: they never carry delivery
  // semantics, and stray delivery env must not brick them (pressure
  // cycle 2 minor — the dispatch below runs before model loading).
  const auditorSnapshotPath = args.command !== undefined ? undefined : process.env["TRE_AUDITOR_SNAPSHOT_PATH"];
  const auditorMetaPath = args.command !== undefined ? undefined : process.env["TRE_AUDITOR_META_PATH"];
  const auditorTargetDigest = args.command !== undefined ? undefined : process.env["TRE_AUDITOR_TARGET_DIGEST"];
  const auditorEnvPresent =
    auditorSnapshotPath !== undefined || auditorMetaPath !== undefined || auditorTargetDigest !== undefined;
  let auditorMetaForEndpoint: string | null = null;
  if (auditorEnvPresent) {
    if (!args.oneShot || args.prompt !== undefined ||
        auditorSnapshotPath === undefined || auditorMetaPath === undefined ||
        auditorTargetDigest === undefined || !/^sha256:[0-9a-f]{64}$/.test(auditorTargetDigest)) {
      sinks.err.write("error: auditor delivery environment is incomplete or conflicts with CLI prompt\n");
      return 2;
    }
    let snapshotBytes: Buffer;
    let meta: unknown;
    try {
      snapshotBytes = readFileSync(auditorSnapshotPath);
      meta = JSON.parse(readFileSync(auditorMetaPath, "utf8")) as unknown;
    } catch (err) {
      sinks.err.write(`error: auditor snapshot delivery unreadable: ${String(err)}\n`);
      return 2;
    }
    const digest = `sha256:${createHash("sha256").update(snapshotBytes).digest("hex")}`;
    const m = meta !== null && typeof meta === "object" && !Array.isArray(meta) ? meta as Record<string, unknown> : null;
    if (digest !== auditorTargetDigest || m?.targetDigest !== auditorTargetDigest ||
        m?.snapshotPath !== auditorSnapshotPath ||
        typeof m?.assignmentId !== "string" || m.assignmentId === "" ||
        process.env["TRE_AUDITOR_ASSIGNMENT_ID"] !== m.assignmentId ||
        typeof m?.endpoint !== "string" || m.endpoint === "" ||
        process.env["TRE_AUDITOR_ENDPOINT"] !== m.endpoint ||
        typeof m?.model !== "string" || m.model === "" ||
        args.modelId !== m.model) {
      sinks.err.write("error: auditor snapshot delivery does not bind to target digest/meta/model\n");
      return 2;
    }
    // Step C disc6 m3: auditor-delivery one-shot twin of the worker
    // delivery refusal — --episode can never surface here.
    if (args.episodeId !== undefined || args.episodesRoot !== undefined) {
      sinks.err.write("error: --episode/--episodes-root apply only to the interactive TUI/REPL session (not one-shot runs)\n");
      return 2;
    }
    args.prompt = snapshotBytes.toString("utf8");
    auditorMetaForEndpoint = typeof m?.endpoint === "string" ? m.endpoint : null;
  }

  // Step A worker delivery contract: an ordinary managed worker spawn
  // carries its task prompt file + digest in the environment (the host
  // resolves graph promptRef under the episode dir). The CLI validates
  // the digest and uses exactly those bytes as the one-shot prompt —
  // without this, managed workers spawned empty REPL sessions and
  // waited for interactive input that never arrives. Delivery binds
  // ONCE at first spawn: --resume with delivery env refuses (the
  // transcript is the resume authority). Auditor delivery above takes
  // precedence when both are present is impossible by construction
  // (the host sets exactly one contract per spawn) — both present
  // refuses rather than guessing.
  const workerPromptPath = args.command !== undefined ? undefined : process.env["TRE_WORKER_PROMPT_PATH"];
  const workerPromptDigest = args.command !== undefined ? undefined : process.env["TRE_WORKER_PROMPT_DIGEST"];
  const workerEnvPresent = workerPromptPath !== undefined || workerPromptDigest !== undefined;
  if (auditorEnvPresent && workerEnvPresent) {
    sinks.err.write("error: worker prompt delivery conflicts with auditor delivery (both env contracts present)\n");
    return 2;
  }
  if (workerEnvPresent) {
    if (!args.oneShot || args.prompt !== undefined ||
        workerPromptPath === undefined || workerPromptDigest === undefined ||
        !/^[0-9a-f]{64}$/.test(workerPromptDigest)) {
      sinks.err.write("error: worker prompt delivery environment is incomplete or conflicts with CLI prompt\n");
      return 2;
    }
    if (args.resumePath !== undefined) {
      sinks.err.write("error: worker prompt delivery with --resume refused — the prompt binds once at first spawn; resume replays the transcript\n");
      return 2;
    }
    let promptBytes: Buffer;
    try {
      promptBytes = readFileSync(workerPromptPath);
    } catch (err) {
      sinks.err.write(`error: worker prompt delivery unreadable: ${String(err)}\n`);
      return 2;
    }
    // Strict UTF-8 decode (pressure MINOR-4): lossy decoding would
    // let non-UTF8 bytes verify against the digest of their U+FFFD
    // substitution — a prompt string that is not the delivered bytes.
    // Fatal decode refuses instead. Empty prompt refuses too (an
    // empty first turn proves nothing and burns a model call).
    let promptText: string;
    try {
      promptText = new TextDecoder("utf-8", { fatal: true }).decode(promptBytes);
    } catch {
      sinks.err.write("error: worker prompt delivery is not valid UTF-8\n");
      return 2;
    }
    if (promptText === "") {
      sinks.err.write("error: worker prompt delivery is empty\n");
      return 2;
    }
    const digest = createHash("sha256").update(promptText, "utf8").digest("hex");
    if (digest !== workerPromptDigest) {
      sinks.err.write("error: worker prompt delivery does not bind to its digest\n");
      return 2;
    }
    // Pressure MAJOR-2 backstop: delivery binds once at FIRST spawn.
    // A pre-existing session file with replayed context means this
    // session already bound a prompt (retry/fresh-run on a used
    // session path) — refuse rather than append a second prompt.
    // The session open/replay below runs before any model call, so
    // this check sits there (see workerDeliveryBoundPrompt).
    if (args.modelId === undefined || args.modelId === "") {
      sinks.err.write("error: worker prompt delivery needs an explicit --model (managed spawns name their model)\n");
      return 2;
    }
    // Pressure F3: any path that resolves to the TUI would
    // validate-then-discard the delivered prompt (TUI branch ignores
    // oneShot) — explicit `run tui`, or ui=auto on a TTY which
    // resolves to tui later (main.ts ui computation). Refuse both;
    // managed spawns (no TTY) never reach here via auto.
    const wouldBeTui = args.ui === "tui" || (args.ui === "auto" && process.stdin.isTTY === true);
    if (wouldBeTui) {
      sinks.err.write("error: worker prompt delivery with the TUI refused — delivery is a one-shot contract\n");
      return 2;
    }
    // Step C disc3 m3: a delivery-bound one-shot can never surface
    // /episode — refuse loudly instead of silently ignoring it.
    if (args.episodeId !== undefined || args.episodesRoot !== undefined) {
      sinks.err.write("error: --episode/--episodes-root apply only to the interactive TUI/REPL session (not one-shot runs)\n");
      return 2;
    }
    (args as { workerDeliveryBoundPrompt?: boolean }).workerDeliveryBoundPrompt = true;
    args.prompt = promptText;
    // Pressure F4: scrub the delivery keys from THIS process env so
    // bash-tool children (nested tre.) do not inherit a contract
    // that bricks their launches. The delivered prompt is already
    // bound above; nothing downstream needs the env.
    delete process.env["TRE_WORKER_PROMPT_PATH"];
    delete process.env["TRE_WORKER_PROMPT_DIGEST"];
  }

  // D15: one-shot auth subcommands run BEFORE any model loading — they do
  // not need a models.json. `login` reads stdin for the manual paste
  // fallback (headless/SSH); `auth status|logout` are pure file ops.
  if (args.command) {
    const { authLogoutCommand, authStatusCommand, makeStdinPrompt, runLoginCommand } =
      await import("./auth-commands.js");
    if (args.command.name === "login") {
      return await runLoginCommand(
        { out: sinks.out, err: sinks.err },
        process.stdin.isTTY ? makeStdinPrompt() : undefined,
      );
    }
    if (args.command.target === "logout") {
      return authLogoutCommand({ out: sinks.out, err: sinks.err });
    }
    return authStatusCommand({ out: sinks.out, err: sinks.err });
  }

  // M3 (audit 2026-10-21): tighten any world-readable secret file BEFORE
  // anything reads it this run. One pass per startup; warnings go to stderr
  // (they are operator-facing security lines, not conversation). Never
  // fatal — a chmod failure warns and the run proceeds.
  {
    const { warnings } = hardenSecretFiles();
    for (const w of warnings) sinks.err.write(w + "\n");
  }

  // models (D19: --models wins; otherwise use the installation catalog at
  // ~/.tre/tre/models.json, never a generic models.json from cwd).
  //
  // Deployability: a fresh checkout / first run on a new machine has no
  // endpoint wired up yet. Rather than a bare "not found" error, the startup
  // prints a step-by-step configuration guide — REQUIRED vs OPTIONAL fields,
  // each REQUIRED field marked populated (show the value) or needed (show a
  // placeholder) — whenever there is NO endpoint configuration populated
  // (no models.json, or the active model's baseUrl is blank).
  const modelsPath = args.modelsPath ?? findModelsFile(undefined, path.resolve(process.cwd()));
  // docs/24 §2.1/§2.4 — degraded boot predicate (BEFORE the models block):
  // an interactive-TUI launch only — stdin is a TTY, the ui resolves to
  // "tui" (explicit `tui`, or auto-on-TTY), and NOT one-shot `run` (the
  // prompt-bearing path — `tre. run "…"` with a prompt must stay
  // guide+exit-2 bit-identically; a bare `run tui`-argv shape is refused
  // earlier by parseArgs when it carries a prompt, and `tui` + prompt is
  // refused there too). `--plain`, piped stdin and `run` NEVER degrade.
  const wouldBeTuiDegraded = wouldDegradeToTui({
    stdinIsTTY: process.stdin.isTTY === true,
    ui: args.ui,
    oneShot: args.oneShot,
    command: args.command,
    prompt: args.prompt,
  });
  // Resolved target for the wave-2 `/models-setup` writer: explicit
  // --models wins; otherwise the installation catalog path (honoring the
  // test-injected home). Threaded into the TUI opts below.
  const modelsTargetPath = modelsTargetFor({
    explicit: args.modelsPath,
    discovered: modelsPath,
    home: deps.home ?? homedir(),
  });
  // docs/24 §2.4: the ONLY guide change — when stderr is a TTY, append the
  // hint that an interactive TUI now opens degraded with a setup form.
  // Built once here; moved to a helper so all three exit-2 sites append it
  // identically (non-TTY stderr → undefined → bit-identical guide).
  const ttyGuideHint =
    process.stderr.isTTY === true
      ? "note: on an interactive terminal, `tre.` now opens with a setup form — run `/models-setup` (degraded boot); non-interactive launches keep this guide + exit 2.\n"
      : undefined;
  // Definite-assignment (`!`): every path below assigns both before use —
  // the configured load/resolve, or `enterDegraded` — and every other path
  // returns 2. TS cannot see through the closure assignment, hence `!`.
  let model!: ModelConfig;
  // C34: the full catalog (all models, not just the active one) — the TUI's
  // /models lists + switches across it. Loaded once; the active model is
  // resolved from it below.
  let modelsFile!: ReturnType<typeof loadModelsFile>;
  // docs/24 §2.1: set only on the degraded-boot path below.
  let degraded = false;
  const enterDegraded = (): boolean => {
    model = {
      id: "<not configured>",
      provider: "tre.",
      baseUrl: "",
      api: "openai-completions" as const,
      contextWindow: 131072,
      maxTokens: 32768,
    };
    modelsFile = { default: "<not configured>", models: [] };
    degraded = true;
    sinks.err.write(
      `note: no model configured — starting degraded; configure ${modelsTargetPath} with /models-setup in the TUI\n`,
    );
    return true;
  };
  if (modelsPath === null) {
    if (wouldBeTuiDegraded && enterDegraded()) {
      // degraded boot — fall through to the configured startup path
    } else {
      sinks.err.write(
        buildModelsSetupGuide({}, "~/.tre/tre/models.json (or pass --models <file>)") + "\n",
      );
      if (ttyGuideHint !== undefined) sinks.err.write(ttyGuideHint);
      return 2;
    }
  } else {
    // A file that does not even parse (or has no models) cannot be strict-
    // loaded; the lenient reader still tells the guide what is populated.
    const lenient = readActiveModelLenient(modelsPath);
    if (lenient === null || !hasEndpoint(lenient)) {
      if (!(wouldBeTuiDegraded && enterDegraded())) {
        sinks.err.write(buildModelsSetupGuide(lenient ?? {}, modelsPath) + "\n");
        if (ttyGuideHint !== undefined) sinks.err.write(ttyGuideHint);
        return 2;
      }
    } else {
      try {
        modelsFile = loadModelsFile(modelsPath);
        model = resolveModel(modelsFile, args.modelId);
      } catch (err) {
        // F7: a strict-load/resolve failure with a usable endpoint present
        // (unknown explicit --model id, bad headers, bad default pointer …)
        // is a CONFIG error — fail closed exit 2 even on a TTY. Degrade
        // only on no-file / lenient-null-or-no-endpoint (cases i+ii above).
        sinks.err.write(`error: cannot load ${modelsPath}: ${String(err)}\n`);
        if (ttyGuideHint !== undefined) sinks.err.write(ttyGuideHint);
        return 2;
      }
    }
  }
  // Review R4: endpoint provenance — the assignment's declared endpoint
  // must be the endpoint the resolved model actually calls. Env/meta
  // agreeing with each other proves nothing about the model catalog.
  // SKIPPED in degraded mode (docs/24 §2.1): there is no endpoint to bind
  // (the placeholder's baseUrl is "" by construction) — the check is
  // meaningless without one.
  if (!degraded && auditorEnvPresent && auditorMetaForEndpoint !== null && auditorMetaForEndpoint !== undefined) {
    const expected = String(auditorMetaForEndpoint);
    if (expected === "" || model.baseUrl !== expected) {
      sinks.err.write(`error: auditor endpoint binding refused: assignment endpoint ${JSON.stringify(expected)} != resolved model endpoint ${JSON.stringify(model.baseUrl)}\n`);
      return 2;
    }
  }

  // tools
  const { tools, error: toolError } = resolveTools(args.tools);
  if (toolError) {
    sinks.err.write(`error: ${toolError}\n`);
    return 2;
  }

  // WS7: project root — the sandbox boundary for the file tools and the
  // working directory for bash.
  const root = path.resolve(args.cwd);
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    sinks.err.write(`error: cwd ${root} is not an existing directory\n`);
    return 2;
  }
  // C36: durable extra roots — tre.json (nearest above the launch dir, then
  // ~/.tre/tre.json) supplies the baseline; the --extra-root flag APPENDS
  // (per-launch additions). A malformed tre.json refuses the startup
  // (exit 2), like a bad --extra-root — never a silent ignore.
  const treConfigPath =
    deps.treConfigPath ?? findTreConfig(undefined, path.resolve(process.cwd()));
  let configExtraRoots: string[] = [];
  let treConfig: TreConfig | null = null;
  if (treConfigPath !== null) {
    try {
      treConfig = loadTreConfig(treConfigPath);
      configExtraRoots = treConfig.extraRoots;
    } catch (err) {
      sinks.err.write(`error: ${treConfigPath}: ${String(err)}\n`);
      return 2;
    }
  }

  // Durable turn-budget keys (tre.json) — the CLI flag wins, tre.json is the
  // durable baseline, absent everywhere → the derived default (C24 turn cap
  // from the model) / the loop's default continuation count (C26). Same
  // precedence as extraRoots, same fail-closed parse (a malformed value
  // already refused the startup in loadTreConfig, exit 2).
  if (args.maxTurns === undefined && treConfig?.maxTurns !== undefined) {
    args.maxTurns = treConfig.maxTurns;
  }
  if (args.maxContinuations === undefined && treConfig?.maxContinuations !== undefined) {
    args.maxContinuations = treConfig.maxContinuations;
  }
  // docs/23 §3.2: durable /fleet defaults from tre.json (scope + staleness
  // window). parseTreConfig already validated them fail-closed (a bad
  // value refused the startup above, exit 2, with disclosure). The TUI
  // applies them to a bare `/fleet`; an explicit `/fleet <arg>` wins.
  args.fleet = treConfig?.fleet;
  // C35: validate the explicitly assigned extra roots BEFORE wiring anything
  // (fail-closed: a root that would widen the boundary onto a secret surface
  // or outside the home dir refuses the startup). Tracked in two lists so the
  // startup summary can label each: durableRoots (C36, from tre.json — persist
  // across launches) and oneShotRoots (C35, from --extra-root — THIS launch
  // only, never written to tre.json). extraRoots = durable + one-shot is the
  // combined boundary wired into the bash policy / write-edit sandbox / prompt.
  const durableRoots: string[] = [];
  for (let i = 0; i < configExtraRoots.length; i++) {
    const dir = expandTilde(configExtraRoots[i]!);
    const reason = validateExtraRoot(path.resolve(dir));
    if (reason !== undefined) {
      sinks.err.write(`error: ${treConfigPath} extraRoots[${i}]: ${reason}\n`);
      return 2;
    }
    durableRoots.push(path.resolve(dir));
  }
  const oneShotRoots: string[] = [];
  for (let i = 0; i < args.extraRoots.length; i++) {
    const dir = args.extraRoots[i]!;
    const resolved = expandTilde(dir);
    const reason = validateExtraRoot(path.resolve(resolved));
    if (reason !== undefined) {
      sinks.err.write(`error: --extra-root ${dir} (${reason})\n`);
      return 2;
    }
    oneShotRoots.push(path.resolve(resolved));
  }
  // Step-9 v2: validate the sandbox net mode at startup — an
  // unknown value refuses here (exit 2), never widening silently
  // to shared inside the sandbox.
  try {
    resolveSandboxNetMode(args.sandboxNet);
  } catch (e) {
    sinks.err.write(`error: --sandbox-net: ${e instanceof Error ? e.message : String(e)}\n`);
    return 2;
  }
  // Implicit root: ~/.tre is tre.'s own state dir (sessions, chatgpt-auth.json,
  // the model catalog). It is part of the boundary BY CONSTRUCTION — every
  // machine, no config — so the bash child and the write/edit tools can reach
  // tre.'s own state without the user manually assigning it as an extra root.
  // It flows through the same C35 extraRoots mechanism (kernel policy + path
  // sandbox + prompt) and is never validated (it is not a user-supplied root).
  const implicitRoot = path.join(deps.home ?? homedir(), ".tre");
  const extraRoots = [implicitRoot, ...durableRoots, ...oneShotRoots];
  // bash runs in the project root, so its relative paths mean the same
  // thing as the file tools' (the safety hook resolves those against it);
  // where a backend exists (darwin Seatbelt, linux bwrap) the child is
  // kernel-sandboxed to the same boundary (WS11).
  // C35: extra roots are re-allowed in the per-call kernel policy AND in
  // the write/edit path sandbox — one boundary, both layers.
  //
  // The session PATH is computed BEFORE the tools are wired: the `subtask`
  // tool binds to the session id (the file's basename) so its list is
  // scoped per session. Only the path moves up — the session OPEN/CREATE
  // block (replay, model re-resolve, its side effects) keeps its position
  // below, unchanged.
  // Every interactive TUI run gets a durable session by default. Sessions
  // stay outside repositories (~/.tre/sessions/) so the agent never operates
  // on its own history as project files (D20's isolation is repo-level —
  // the C38 implicit root makes the session dir tool-reachable; see
  // docs/04). Explicit --session/--resume always take precedence;
  // --session-auto retains its existing behavior for non-TUI invocations too.
  const ui: "plain" | "tui" =
    args.ui === "tui" ? "tui" : args.ui === "plain" ? "plain" : process.stdin.isTTY ? "tui" : "plain";
  let autoSessionPath: string | undefined;
  if (args.sessionAuto || (ui === "tui" && !args.sessionPath && !args.resumePath)) {
    autoSessionPath = defaultSessionPath();
    mkdirSync(path.dirname(autoSessionPath), { recursive: true });
    sinks.err.write(`session: ${autoSessionPath}\n`);
  }
  const sessionFile = args.resumePath ?? args.sessionPath ?? autoSessionPath;

  // P3b (docs/11 §3/S2, §14.2): file-backed steering delivery. One queue
  // instance per process = one consumer per steer file (§3: "One consumer
  // per file (the run's harness)"). Requires a session file: the transcript
  // is the dedup authority (request ids are recovered by scanning persisted
  // steering envelopes), so the flag without a session is a startup refusal
  // (exit 2), never a silent degradation. Managed mode (attemptId scoping)
  // is NOT wired here — that arrives with the supervisor (P9); standalone
  // `--steer-file` runs unmanaged (mismatch check off, §14.2).
  let fileSteer: FileSteeringQueue | undefined;
  if (args.steerFile !== undefined) {
    if (sessionFile === undefined) {
      sinks.err.write(
        "error: --steer-file requires a session file — pass --session <file>, --resume <file>, or --session-auto (the session transcript is the steer dedup authority, docs/11 §14.2)\n",
      );
      return 2;
    }
    fileSteer = new FileSteeringQueue({
      path: args.steerFile,
      sessionPath: sessionFile,
      warn: (m) => sinks.err.write(`${m}\n`),
    });
    sinks.err.write(`steer-file: draining ${args.steerFile}\n`);
  }

  // WS12: MCP servers (scope §4.1/§4.4/§6). Config home is tre.json (the same
  // walk-up + ~/.tre/tre.json as extraRoots); `--mcp <file>` overrides with an
  // explicit config path (tests) and `--mcp none` disables all servers for a
  // launch. Startup is BLOCKING (spawn at startup, §4.4): the imported tools
  // must be present for the first LLM call, so we await the start before
  // assembling wiredTools. Per-server isolation (§4.4): one server's failure
  // never aborts the launch — it is marked `failed` (its tools absent, a
  // one-line notice), the others proceed. A malformed / missing config
  // refuses the startup (exit 2), like a bad extraRoots.
  // The body's view of the MCP result is the holder's: the outer `finally`
  // in main() tears down whatever is held there on EVERY return path.
  const mcpRef = {
    get current(): McpStartResult | null {
      return mcpHolder.result;
    },
    set current(v: McpStartResult | null) {
      mcpHolder.result = v;
    },
  };
  // WS12 lifecycle — installed BEFORE any MCP spawn so a signal during
  // startup (while servers are still pending, owned by no handle yet) reaps
  // them too. Idempotent: reapPendingSpawns() and killAll() are no-ops once
  // nothing is live. SIGTERM/SIGHUP route through process.exit so the 'exit'
  // backstop runs (the default would be a bare kill that skips it).
  const reapAllMcp = (): void => {
    reapPendingSpawns();
    if (mcpRef.current) killAll(mcpRef.current);
  };
  const onMcpExit = (): void => reapAllMcp();
  const onMcpSigterm = (): void => process.exit(143);
  const onMcpSighup = (): void => process.exit(129);
  // The interactive driver owns SIGINT while its listener is installed.
  // Before startup and after that listener is removed, this fallback routes
  // Ctrl+C through process.exit so detached MCP groups are reaped.
  const onMcpSigint = (): void => {
    // An interactive driver (TUI / plain REPL) owns SIGINT while running —
    // the fallback stands down. The module-level counter (not a listener
    // scan) is what makes a STALE fallback from a previous in-process
    // main() invocation stand down too.
    if (sigintInteractiveOwners > 0) return;
    process.exit(130);
  };
  // Ownership handoff: the interactive driver registers as the SIGINT owner;
  // the fallback is removed while owned and resumes on the last release.
  const acquireSigint = (): void => {
    sigintInteractiveOwners++;
    process.off("SIGINT", onMcpSigint);
  };
  const releaseSigint = (): void => {
    sigintInteractiveOwners = Math.max(0, sigintInteractiveOwners - 1);
    if (!process.listeners("SIGINT").includes(onMcpSigint)) process.on("SIGINT", onMcpSigint);
  };
  process.on("SIGINT", onMcpSigint);
  process.on("exit", onMcpExit);
  process.on("SIGTERM", onMcpSigterm);
  process.on("SIGHUP", onMcpSighup);
  mcpHolder.installed = true;
  mcpHolder.onExit = onMcpExit;
  mcpHolder.onSigterm = onMcpSigterm;
  mcpHolder.onSighup = onMcpSighup;
  mcpHolder.onSigint = onMcpSigint;
  {
    let mcpServers: Record<string, McpServerConfig>;
    let skipValidation = false;
    if (args.mcp === "none") {
      // Disable ALL servers for this launch (a clean off switch): no spawn,
      // no tools, no validation. The configured servers (if any) are reported
      // as `disabled` by /mcp. A server's broken cwd is NOT a launch error
      // here — the user explicitly opted out of MCP for this launch.
      mcpServers = { ...(treConfig?.mcpServers ?? {}) };
      for (const k of Object.keys(mcpServers)) mcpServers[k]!.disabled = true;
      skipValidation = true;
    } else if (args.mcp !== undefined) {
      // Explicit config path (tests): a tre.json-shaped file. A missing or
      // malformed file refuses the startup (exit 2), like a bad extraRoots.
      try {
        mcpServers = loadTreConfig(args.mcp).mcpServers;
      } catch (err) {
        sinks.err.write(`error: --mcp ${args.mcp}: ${String(err)}\n`);
        return 2;
      }
    } else {
      mcpServers = treConfig?.mcpServers ?? {};
    }
    if (Object.keys(mcpServers).length > 0) {
      if (!skipValidation) {
        // Validate BEFORE spawning (fail-closed, like a bad extraRoots): a
        // server whose cwd does not exist refuses the startup.
        const mcpErrors = validateMcpServers(mcpServers, root);
        if (mcpErrors.length > 0) {
          for (const e of mcpErrors) sinks.err.write(`error: ${e}\n`);
          return 2;
        }
      }
      mcpRef.current = await startMcpServers(mcpServers, deps.mcpSpawnFn ?? spawnMcpServer, {
        launchDir: root,
        workspace: root,
        extraRoots,
        parentEnv: { ...process.env },
        builtinNames: tools.map((t) => t.name),
      });
      for (const h of mcpRef.current.handles) {
        if (h.state === "failed") {
          sinks.err.write(`mcp: ${mcpStatusLine(h)}\n`);
        }
      }
    }
  }

  // WS12 lifecycle: from the moment the MCP servers exist, the process may
  // die via process.exit (the TUI's SIGINT double-press / SIGTERM / SIGHUP,
  // the plain CLI's SIGINT, or an EARLY return such as a session-open failure
  // below) — none of which run async finally blocks. Install the SYNCHRONOUS
  // group-SIGKILL backstop NOW so detached children are reaped on EVERY exit
  // path, including the early returns that precede the per-branch handlers.
  // Idempotent: a later normal-path teardownAll() nulls mcpRef.current, so this is
  // a no-op on the clean path.
  const builtInWired = tools.map((t) => {
    if (t.name === "bash") {
      return createBashTool(root, { sandbox: !args.noSandbox, extraRoots, netMode: resolveSandboxNetMode(args.sandboxNet) });
    }
    if (t.name === "subtask") {
      // Bound to the session file's PATH so the subtask list is scoped per
      // session — keyed by basename + a short hash of the FULL path
      // (subtaskKey) so two sessions in different directories with the same
      // filename do NOT collide onto one list. The path is resolved to
      // ABSOLUTE and CANONICALIZED here (the driver owns the CWD context):
      // a relative `--session X` opened from two different working dirs must
      // key to two different lists, and the file itself is CWD-relative, so
      // the absolute path is exactly where it lives; canonicalization
      // (realpath) additionally makes a symlinked spelling of the same
      // physical file key to the SAME list as its target. No session file (plain run without
      // --session-auto and no TTY) → IN-MEMORY-ONLY: a sessionless run must
      // not share the "default" file, or unrelated runs on the same machine
      // would clobber each other's lists. The list still works for the run's
      // lifetime; it just does not survive the process.
      const subtaskSession =
        sessionFile !== undefined
          ? canonicalSessionPath(path.resolve(sessionFile))
          : undefined;
      return createSubtaskTool(
        subtaskSession ?? "default",
        deps.home ?? homedir(),
        subtaskSession !== undefined,
      );
    }
    return t;
  });
  // WS12: MCP tools are ADDITIVE to the built-in set (§6): `--tools` filters
  // the built-in set only; the imported tools (from the enabled servers) are
  // appended here. Each carries its `mcpTrusted`/`mcpAnnotations` side-table
  // fields, which the approval gate (§5.3) reads to classify the call.
  const wiredTools: Tool[] = [...builtInWired, ...(mcpRef.current?.tools ?? [])];

  // skills
  const skillDirs = args.skillDirs.length > 0 ? args.skillDirs : defaultSkillDirs(root);
  const skills = await loadSkills(skillDirs);

  // system prompt
  const systemPromptOpts = {
    cwd: root,
    tools: wiredTools,
    model: model.id,
    skills,
    extraRoots,
  };
  let systemPrompt = deps.systemPrompt ?? buildSystemPrompt(systemPromptOpts);
  // docs/07 §7 F2: the prompt's VARIABLE sections (project-context files,
  // skills index) measured ONCE at build time — the `sys` number in the TUI
  // context field splits into `sys N (ctx X · skills Y)`. Same lifecycle as
  // systemPromptTokens: seeded at startup, NOT re-measured on a /models
  // switch (the section sizes don't change with the model name).
  const systemPromptSections = systemPromptSectionChars(systemPromptOpts);

  // session (resume / create / --session-auto) — `sessionFile` was computed
  // above (before the tool wiring) so the `subtask` tool can bind to the
  // session id; this block only OPENS/CREATES the session (replay, model
  // re-resolve) — its side effects keep their original position.
  let session: SessionType | undefined;
  let context: AgentMessage[] = [];
  // A1: session-lifetime calibrated chars-per-token (runTurn refines it
  // from each assistant usage; the REPL carries it across turns).
  let cpt = 4;
  // WS9: message → session entry id, for the session's lifetime. Seeded
  // from the replay on resume (a compaction's firstKeptEntryId must name a
  // kept message's entry); filled as new messages are appended.
  const entryIds = new Map<AgentMessage, string>();
  if (sessionFile !== undefined) {
    try {
      // Pressure F1: a torn create (0-byte file, or a partial first
      // line with no newline — crash between Session.create's
      // open(wx) and its header append) bricks the path forever:
      // replaySession/loadSession throws before any delivery logic.
      // With delivery bound, quarantine exactly that shape (unlink +
      // fall through to create); mid-file corruption still throws.
      if ((args as { workerDeliveryBoundPrompt?: boolean }).workerDeliveryBoundPrompt === true && !args.resumePath && existsSync(sessionFile)) {
        const { readFileSync: rf, unlinkSync: uf } = await import("node:fs");
        const rawHead = rf(sessionFile);
        const nl = rawHead.indexOf(0x0a);
        const tornCreate = rawHead.length === 0 || nl === -1;
        if (tornCreate) uf(sessionFile);
      }
      if (args.resumePath || existsSync(sessionFile)) {
        const replayed = await replaySession(sessionFile);
        // Pressure MAJOR-2 backstop: worker delivery binds once, at
        // first spawn. A pre-existing session with replayed context
        // already bound its prompt — delivering again would append a
        // second (possibly edited) prompt onto the transcript.
        if ((args as { workerDeliveryBoundPrompt?: boolean }).workerDeliveryBoundPrompt === true && replayed.context.length > 0) {
          sinks.err.write("error: worker prompt delivery refused — session already bound a prompt (delivery binds once at first spawn; use --resume)\n");
          return 2;
        }
        session = await Session.open(sessionFile);
        context = replayed.context;
        replayed.context.forEach((m, i) => entryIds.set(m, replayed.contextEntryIds[i]!));
        if (replayed.model && !args.modelId) {
          try {
            model = resolveModel(modelsFile, replayed.model.id);
          } catch {
            sinks.err.write(`note: session model "${replayed.model.id}" not in models.json — using ${model.id}\n`);
          }
        }
        if (replayed.droppedTornTail) {
          sinks.err.write(`note: session ${sessionFile} had a torn trailing line — it was dropped\n`);
        }
        sinks.err.write(`resumed ${sessionFile}: ${context.length} context message(s)\n`);
      } else {
        session = await Session.create(sessionFile, {
          cwd: root,
          model: { id: model.id, provider: model.provider },
        });
      }
    } catch (err) {
      sinks.err.write(`error: session: ${String(err)}\n`);
      return 2;
    }
    // Lifecycle seam (tests): hand the created/opened Session to the test so
    // it can assert closure (appends after main() returns must reject).
    if (session) deps.sessionHook?.(session);
  }

  // D15: route each LLM call to the wire matching the CURRENT model's `api`
  // — chat/completions (local llama.cpp, etc.) vs the OpenAI Responses API
  // (ChatGPT subscription backend). This is what makes mid-session `/models`
  // switches work ACROSS backends: the TUI/REPL re-resolves the active
  // ModelConfig on a switch and passes it to runTurn, and the dispatcher
  // picks the wire per call. Nothing is pinned at startup. `deps.streamFn`
  // (tests) wins.
  //
  // Prompt-cache slot affinity: a session-lifetime key handed to every
  // chat/completions call (as `user`, for models with compat.slotAffinity).
  // Derived from the session file name (stable across resume of the same
  // session) or one random UUID per process (keyless runs) — two concurrent
  // tre. processes never share a key, so llama-server --parallel never maps
  // them to the same slot, and neither evicts the other's cached prefix.
  const affinityKey =
    sessionFile !== undefined
      ? `tre-${path.basename(sessionFile, ".jsonl")}`
      : `tre-${crypto.randomUUID()}`;
  const streamFn: StreamFn =
    deps.streamFn ?? makeStreamDispatcher(openAiStream, openAiResponsesStream, affinityKey);

  // WS7: safety hooks (path sandbox + approval gate) wired into the loop's
  // tool pipeline. The DEFAULT mode is "yes" (auto-approve): the kernel
  // sandbox confines bash to the workspace and the codebase is backed up to
  // git, so workspace-scoped work runs without a prompt; only SYSTEMIC
  // (sys) sensitive reads and destructive commands are blocked (across the
  // board). --ask opts into the prompt-per-call behavior; --no-approve is
  // the fail-closed mode (only read-only, non-sensitive bash).
  const mode: ApprovalMode = args.noApprove ? "no" : args.ask ? "ask" : "yes";
  const buildExecutor = (ask: AskApproval) =>
    makeToolExecutor({
      beforeToolCall: makeSafetyHooks({ root, mode, ask, extraRoots }),
    });

  // The behavior-settings summary shown at startup: the CURRENT approval
  // mode + sandbox state, and the OPTIONAL flags that change them. The TUI
  // seeds it as a single multi-line info item; the plain CLI prints it to
  // stderr (below). Durable (tre.json) and one-shot (--extra-root) roots are
  // passed separately so the summary labels each (one-shot is flagged as
  // this-launch-only + not written to tre.json).
  // The actual sandbox state, not the flag: where no kernel backend is
  // available (e.g. Linux without a usable bwrap), the kernel sandbox is
  // unavailable, so bash runs UNSANDBOXED even though --no-sandbox was not
  // passed. The banner must show the reality —
  // claiming "on" there is a false sense of containment (verified on
  // Ubuntu 24.04, 2026-10-05).
  const sandboxOn = !args.noSandbox
    ? (bashSandboxAvailable() ? true : "unsupported")
    : false;
  const behavior = behaviorSettingsLines(mode, sandboxOn, durableRoots, oneShotRoots, skills, implicitRoot, args.maxTurns, args.maxContinuations);

  // Bare `tre.` (ui "auto"): the Ink TUI on a TTY, the plain REPL when stdin
  // is piped (a pipe has no terminal for raw mode — the REPL is the
  // non-interactive fallback). Explicit `tui` / `--plain` skip this.
  // WS10: the Ink TUI — same setup as the REPL, different presentation.
  // It installs its own SIGINT handling (abort while busy / exit 130 idle).
  if (ui === "tui") {
    // Ink needs raw-mode stdin, which only a TTY provides — fail cleanly
    // (I3) instead of dumping Ink's raw-mode error.
    if (!process.stdin.isTTY) {
      sinks.err.write(
        "error: `tui` needs an interactive terminal; use `tre. run \"...\"` or `tre. --plain` without one\n",
      );
      // The teardown + session-close pair is FINALLY-guarded: a REJECTED
      // teardown (an unconfirmed group — teardownAll rejects on the SIGKILL
      // bound) must not skip the close, and must not turn the refusal
      // (exit 2) into a thrown error (I3). On rejection the holder KEEPS the
      // result, so main()'s outer finally re-runs the teardown (killAll +
      // warn + keeping the process-exit backstop).
      try {
        // WS12 lifecycle: MCP servers were ALREADY spawned above — the
        // non-TTY refusal must tear them down (an early `return` here used
        // to leak the detached children after the process exits).
        if (mcpRef.current) {
          await teardownAll(mcpRef.current);
          mcpRef.current = null;
        }
      } catch {
        // handled by main()'s finally — see above.
      } finally {
        // Same lifecycle as the post-runTui return below: the auto session
        // file was already CREATED (the TUI default-session block runs
        // before this check), and this early return is OUTSIDE the plain
        // CLI's try/finally — without an explicit close the FileHandle is
        // only released by the GC, which Node >= 26 reports as an error
        // ("A FileHandle object was closed during garbage collection").
        // P3b: persist the final steer-file cursor before the session closes
        // (the last drain's safe offset must survive the run — docs/11 §13.3).
        if (fileSteer !== undefined) {
          const st = fileSteer.getStats();
          sinks.err.write(
            `steer-file: lines=${st.linesRead} injected=${st.injected} malformed=${st.malformed} scope_mismatch=${st.scopeMismatch} dedup_acked=${st.dedupAcked} conflict_rejected=${st.conflictRejected}\n`,
          );
          fileSteer.close();
        }
        if (session) await session.close();
      }
      return 2;
    }
    // C23: dynamic — see the terminal-size-fix import above. Loading ink
    // after the resolve hook is registered is what makes the fix apply.
    const { runTui } = await import("../tui/run.js");
    const { aggregateSessionUsage, defaultUsageDirs } = await import("../session/session.js");
    // Scan where sessions actually live (~/.tre/sessions, <root>/.tre/sessions,
    // and the delegation worker-log trees in both) — a bare `tre.` writes
    // neither of the flat dirs, so the delegation tree is the real source.
    const historicalModelUsage = await aggregateSessionUsage(defaultUsageDirs(root));
    const code = await runTui({
      historicalModelUsage,
      model,
      systemPrompt,
      tools: wiredTools,
      streamFn,
      session,
      context,
      entryIds,
      maxTurns: args.maxTurns,
      maxContinuations: args.maxContinuations,
      buildExecutor,
      noCompact: args.noCompact,
      compactKeepTokens: args.compactKeepTokens,
      noTelegram: args.noTelegram,
      ...(args.episodeId !== undefined ? { episodeId: args.episodeId } : {}),
      ...(args.episodesRoot !== undefined ? { episodesRoot: args.episodesRoot } : {}),
      ...(args.fleet !== undefined ? { fleet: args.fleet } : {}),
      // C34: the full catalog + a prompt rebuild for /models switches (the
      // system prompt embeds the model name, so a switch must rebuild it).
      modelsFile,
      // docs/24 §2.1 (wave 2): degraded boot + the resolved models target
      // path for the `/models-setup` writer. Absent (configured launches)
      // → undefined/false → the TUI behaves exactly as before.
      degraded,
      modelsPath: modelsTargetPath,
      rebuildSystemPrompt: (modelId: string) =>
        buildSystemPrompt({ cwd: root, tools: wiredTools, model: modelId, skills, extraRoots }),
      // docs/07 §7 F2: the startup prompt's variable-section char counts
      // (project context, skills index) — the `sys` split in the context
      // field. Seeded once, like systemPromptTokens (no per-switch update).
      systemPromptSections,
      // D15: static labels for the TUI's /display-bottom fields.
      cwd: root,
      sessionPath: sessionFile,
      home: deps.home,
      // WS12 (scope §7): the live MCP handles for the TUI's /mcp status
      // command (one line per server, reflecting its §4.4 state). Absent →
      // no servers configured → /mcp reports "no servers configured".
      mcpStatus: mcpRef.current?.handles,
      // WS12: graceful MCP teardown for /restart — awaited by the TUI BEFORE
      // it spawns the replacement, so THIS process's MCP servers are reaped
      // before the new tre. starts (the process-exit backstop alone cannot
      // provide that ordering: the old process stays alive for the whole child
      // run under spawnSync). Idempotent: the post-runTui teardown below then
      // finds every handle already disposed.
      teardownMcp: mcpRef.current
        ? async () => {
            const live = mcpRef.current;
            if (!live) return;
            try {
              await teardownAll(live);
              mcpRef.current = null; // mirrors the REPL path: the post-run block must not re-teardown
              mcpHolder.unconfirmed = false;
            } catch (e) {
              // Unconfirmed: SIGKILL now (synchronous) so no retry is needed to
              // stop the stragglers, then re-throw so the TUI locks the session.
              killAll(live);
              mcpHolder.unconfirmed = true;
              throw e;
            }
          }
        : undefined,
      // The startup behavior-settings summary — seeded as a single multi-line
      // info item so the user sees the current approval/sandbox behavior and
      // the optional flags before the first prompt.
      startupInfo: behavior.join("\n"),
      // P3b: --steer-file → every TUI run drains the file-backed queue
      // (the run's queue). Absent flag → undefined → in-memory queues.
      makeSteerQueue: fileSteer !== undefined ? () => fileSteer as SteeringQueue : undefined,
      deps: { askApproval: deps.askApproval },
      onSigintOwnership: (owned) => (owned ? acquireSigint() : releaseSigint()),
      // /restart: re-exec this exact argv (the child resumes the session
      // file automatically). Pass the FULL process.argv — restartCommand
      // strips argv[0] (the node binary); passing a pre-sliced array would
      // drop the entry script (double-slice).
      restartArgs: autoSessionPath && !args.sessionPath && !args.resumePath
        ? [process.argv[0]!, process.argv[1]!, ...process.argv.slice(2).filter((a) => a !== "--session-auto"), "--resume", autoSessionPath]
        : process.argv,
    });
    if (mcpRef.current) {
      await teardownAll(mcpRef.current);
      mcpRef.current = null; // the 'exit' backstop must not re-kill post-teardown
      // (killAll is idempotent anyway — this is hygiene, not correctness).
    }
    // P3b: persist the final steer-file cursor before the session closes
    // (the last drain's safe offset must survive the run — docs/11 §13.3).
    if (fileSteer !== undefined) {
      const st = fileSteer.getStats();
      sinks.err.write(
        `steer-file: lines=${st.linesRead} injected=${st.injected} malformed=${st.malformed} scope_mismatch=${st.scopeMismatch} dedup_acked=${st.dedupAcked} conflict_rejected=${st.conflictRejected}\n`,
      );
      fileSteer.close();
    }
        if (session) await session.close();
    return code;
  }

  // Plain CLI (one-shot + REPL): the TUI shows the behavior summary as an
  // info item, so here it goes to stderr (the transcript sink is the model's
  // context; the behavior summary is for the human).
  for (const line of behavior) sinks.err.write(line + "\n");

  // OpenRouter pricing cache (TTL file at ~/.tre/tre/openrouter-prices.json):
  // refreshed on EVERY run so the TUI's /models picker shows current prices.
  // The TUI branch above does its own (it reads the resolved map into state);
  // here the plain CLI has no picker, so this is fire-and-forget — it warms
  // the cache for the next TUI launch. Fail-open: resolveModelPrices never
  // throws, and a background rejection is swallowed (prices are decoration,
  // never a blocker). The fetch is bounded by a 10s timeout AND aborted in
  // the finally block below (every exit path — one-shot return, REPL return,
  // or an error), so a hung connection can't hold the process open past the
  // run even if the entry point's process.exit is ever removed.
  const pricesAbort = new AbortController();
  void import("../tui/model-prices.js")
    .then(({ priceCachePath, resolveModelPrices }) =>
      resolveModelPrices({
        file: priceCachePath(deps.home ?? homedir()),
        fetchImpl: deps.pricesFetch,
        signal: pricesAbort.signal,
      }),
    )
    .catch(() => undefined);

  // ── Telegram background driver (plain CLI: one-shot + REPL) ─────────────
  // Long-polls the bot in the background (one getUpdates per cycle, blocking
  // up to 15s). A message STEERS the in-flight turn (if any) or runs a turn
  // + replies (when idle, REPL only). LOOP PREVENTION lives in the driver
  // (long-poll self-pacing + min-interval guard + capped backoff) — see
  // src/telegram/driver.ts. Inert when the bridge is not enabled (no
  // ~/.tre/telegram.json + helper). The driver is created per branch below
  // (one-shot vs REPL) because the executor + turn bookkeeping differ.
  const telegramBridge = (() => {
    const b = deps.telegramBridge ?? makeTelegramBridge(root, deps.home ?? homedir());
    // --no-telegram: force the bridge OFF for THIS process (the flag wins over
    // an existing config, and over an injected test bridge), so no poller
    // competes for the bot's update queue while e.g. `telegram.py chatids`
    // runs against the same config. The driver's start() checks
    // bridge.enabled, so a disabled bridge never polls.
    return args.noTelegram && b.enabled ? { ...b, enabled: false } : b;
  })();
  // The in-flight run's steer sink (the driver's onSteer pushes into it).
  let activeSteer: SteeringQueue | null = null;
  // One steering queue per run — a closure over a plain array (the contract
  // is push/drain; the loop drains before each LLM call).
  const makeSteerQueue = (): SteeringQueue => {
    // P3b: with --steer-file the file-backed queue IS the run's queue — it
    // drains pushed items first (TTY/Telegram steer), file lines after,
    // and keeps the push/drain contract (§3: identical semantics to the
    // in-memory queue at the turn-boundary seam).
    if (fileSteer !== undefined) return fileSteer;
    // P3a: items may be plain strings (typed lines) or envelopes (telegram
    // driver); the loop normalizes each at drain time.
    const state: { q: (string | SteerEntry)[] } = { q: [] };
    return {
      push: (t) => state.q.push(t),
      drain: () => {
        const out = state.q;
        state.q = [];
        return out;
      },
    };
  };
  const telegramInfo = (text: string): void => {
    sinks.err.write(`telegram: ${text}\n`);
  };
  const telegramDriverOpts = {
    onPollError: (err: unknown, delayMs: number) =>
      telegramInfo(`poll error — backing off ${Math.round(delayMs / 1000)}s: ${String(err)}`),
    onHandlerError: (err: unknown) => telegramInfo(`idle-turn error: ${String(err)}`),
    // Test seam (see MainDeps.telegramDriverOpts): production leaves these at
    // the driver defaults (15s min-interval / 1s fail base / 60s fail cap).
    ...(deps.telegramDriverOpts ?? {}),
  };

  // SIGINT: first aborts the active run, second exits (plain CLI only).
  let controller = new AbortController();
  let active = false;
  let lastInt = 0;
  const onSigint = (): void => {
    if (active) {
      const now = Date.now();
      if (now - lastInt < 2000) {
        telegramDriver?.stop();
        if (mcpRef.current) killAll(mcpRef.current); // sync group-SIGKILL backstop (§4.4)
        process.exit(130);
      }
      controller.abort();
      lastInt = now;
    } else {
      if (mcpRef.current) killAll(mcpRef.current); // sync group-SIGKILL backstop (§4.4)
      process.exit(130);
    }
  };
  process.on("SIGINT", onSigint);
  acquireSigint();


  let rl: Interface | undefined;
  // The REPL's background Telegram driver (declared here so the `finally` can
  // stop it — a block-scoped const inside the `try` would be out of scope).
  let telegramDriver: TelegramDriver | undefined;
  try {
    if (args.oneShot) {
      active = true;
      const ask = deps.askApproval ?? makeTempReadlineAsk();
      const executor = buildExecutor(makeInteractiveAsk(ask, sinks.err));
      const steerQueue = makeSteerQueue();
      // The background driver STEERS this one-shot run (a message that arrives
      // mid-run is injected as guidance on the next turn). allowIdleTurns is
      // false: one-shot is a single turn — a message with no run in flight does
      // NOT start a new run. The driver is loop-prevented (see driver.ts).
      const driver = new TelegramDriver(
        telegramBridge,
        {
          onSteer: (m) => {
            // Route through the driver: pre-attach (or a steer racing the
            // handoff) lands in the buffer and is claimed by attach below.
            driver.steer(`[telegram from ${m.sender}] ${m.text}`);
          },
        },
        { ...telegramDriverOpts, allowIdleTurns: false },
      );
      // Audit R4-R2 (2026-10-29): lifecycle seam for the exit-130 test —
      // the ONLY caller is test/telegram-driver.test.ts.
      deps.telegramDriverHook?.(driver);
      void driver.start();
      const workerIdValue = workerId();
      const worker = buildWorkerStatus(workerIdValue, model, root, args.prompt!);
      const dir = deps.workerDir ?? workerDir();
      try {
        try { writeWorkerStatus(dir, worker); } catch { /* Visibility is best-effort. */ }
        // F2: withTurn resolves undefined when a lifecycle stop cancels a
        // reserved-but-unstarted body (a stop racing startup) — nothing ran.
        const turnOut = await driver.withTurn(async () => {
          // Attach AFTER acquiring the mutex: a steer that raced the
          // pre-attach window sits in the buffer and is claimed here.
          for (const t of driver.attachSteerTarget(steerQueue, "run")) steerQueue.push(t);
          try {
            return await runTurn({
              model, systemPrompt, tools: wiredTools, streamFn, controller, context, session,
              prompt: args.prompt!, sinks, maxTurns: args.maxTurns, maxContinuations: args.maxContinuations,
              executeToolCall: executor,
              entryIds, noCompact: args.noCompact, compactKeepTokens: args.compactKeepTokens,
              steeringQueue: steerQueue,
              tap: makeWorkerTap(worker, dir),
            });
          } finally {
            driver.detachSteerTarget();
          }
        });
        if (turnOut === undefined) {
          // stop() fired before the body started: nothing ran, no outcome.
          driver.stop();
          try { writeWorkerStatus(dir, { ...worker, status: "failed", activity: "aborted", updatedAt: Date.now() }); } catch { /* Visibility is best-effort. */ }
          await flushSinks(sinks);
          return 130;
        }
        const { outcome } = turnOut;
        driver.stop();
        worker.status = workerOutcomeStatus(outcome.stopReason);
        worker.activity = worker.status === "done" ? "done" : outcome.stopReason;
        worker.updatedAt = Date.now();
        try { writeWorkerStatus(dir, worker); } catch { /* Visibility is best-effort. */ }
        await flushSinks(sinks);
        return exitCodeFor(outcome.stopReason);
      } finally {
        // Leave the done/failed status for the TUI to show until its stale-TTL prune.
        driver.stop();
      }
    }

    // REPL
    const r = createInterface({ input: deps.stdin ?? process.stdin, output: process.stdout });
    rl = r;
    // WS7: one pending question at a time — either the "you> " REPL prompt
    // or a tool-approval prompt — both routed to the same readline
    // interface. Piped stdin can still answer (each line resolves the
    // pending question).
    type Consumer =
      | { kind: "user"; resolve: (line: string | null) => void }
      | { kind: "approve"; resolve: (yes: boolean) => void };
    let consumer: Consumer | undefined;
    let rlClosed = false;
    // Piped stdin can burst several lines (and EOF) in one tick, before the
    // REPL loop is awaiting the next question. Lines that arrive with no
    // pending consumer are queued instead of dropped (WS10 e2e s8: the second
    // piped prompt was lost and the REPL exited after the first turn).
    const queuedLines: string[] = [];
    const settle = (fn: (c: Consumer) => void): void => {
      const c = consumer;
      if (!c) return;
      consumer = undefined;
      fn(c);
    };
    r.on("line", (line: string) => {
      const c = consumer;
      if (!c) {
        // Steering (plain REPL): a non-empty, non-slash line typed while a
        // run is in flight is guidance for the running loop — echo it and
        // queue it for the loop's next drain (the keep-alive path). The TUI
        // does the same (submitInput → steerInput); the REPL previously
        // buffered such lines as the NEXT prompt, so steering was TUI-only.
        // Slash lines and empty lines keep the old behavior (queued as the
        // next prompt).
        if (active && activeSteer !== null) {
          const trimmed = line.trim();
          if (trimmed !== "" && !trimmed.startsWith("/")) {
            activeSteer.push(trimmed);
            sinks.err.write(`steered into the running turn: ${trimmed}\n`);
            return;
          }
        }
        queuedLines.push(line);
        return;
      }
      consumer = undefined;
      if (c.kind === "user") c.resolve(line);
      else c.resolve(/^y(es)?$/i.test(line.trim()));
    });
    r.on("close", () => {
      rlClosed = true;
      settle((c) => (c.kind === "user" ? c.resolve(null) : c.resolve(false)));
    });
    const askLine = (): Promise<string | null> =>
      new Promise((resolve) => {
        // Drain the queue before prompting or declaring EOF — burst lines
        // are older than the question being asked.
        const queued = queuedLines.shift();
        if (queued !== undefined) {
          resolve(queued);
          return;
        }
        // A piped stdin closes the interface itself at EOF — never prompt
        // a closed interface (ERR_USE_AFTER_CLOSE).
        if (rlClosed) {
          resolve(null);
          return;
        }
        consumer = { kind: "user", resolve };
        r.setPrompt("you> ");
        r.prompt();
      });
    const replAsk: AskApproval = (question) =>
      new Promise((resolve) => {
        if (rlClosed) {
          resolve(false);
          return;
        }
        consumer = { kind: "approve", resolve };
        r.setPrompt(question);
        r.prompt();
      });
    const ask = deps.askApproval ?? replAsk;
    const executor = buildExecutor(makeInteractiveAsk(ask, sinks.err));
    // The REPL's background driver: a message STEERS the in-flight turn
    // (onSteer → activeSteer) or, when idle, runs a turn + replies (onIdle,
    // serialized with user turns by the driver's mutex). Loop-prevented
    // (long-poll self-pacing + min-interval guard + capped backoff — driver.ts).
    const td = new TelegramDriver(
      telegramBridge,
      {
        onSteer: (m) => {
          // Route through the driver: an attached queue gets it directly;
          // a steer racing the mutex handoff lands in the driver's buffer
          // and reaches the next turn body (see driver.ts steer()).
          td.steer(`[telegram from ${m.sender}] ${m.text}`);
        },
        onIdle: async (msgs, pendingSteers = []) => {
          // Idle claims become the prompt (a plain user turn), so only the
          // envelope texts are used; their provenance is not persisted.
          const prompt = [...pendingSteers.map((s) => s.text), ...msgs.map((m) => `[telegram from ${m.sender}] ${m.text}`)].join("\n");
          // Mirror the user-turn bookkeeping so SIGINT aborts the idle turn
          // (active=true → onSigint aborts `controller`, not exits).
          active = true;
          controller = new AbortController();
          const steerQueue = makeSteerQueue();
          activeSteer = steerQueue;
          // Claim the handoff buffer: steers that raced into this turn
          // (driver saw "idle" while the mutex was already ours) or out of
          // the previous turn are injected via the queue before the loop's
          // first drain. After attach, steers route here directly.
          for (const t of td.attachSteerTarget(steerQueue, "telegram-idle")) steerQueue.push(t);
          try {
            const result = await runTurn({
              model, systemPrompt, tools: wiredTools, streamFn, controller, context, session,
              prompt, sinks, maxTurns: args.maxTurns, maxContinuations: args.maxContinuations,
              executeToolCall: executor,
              entryIds, noCompact: args.noCompact, compactKeepTokens: args.compactKeepTokens,
              charsPerToken: cpt,
              steeringQueue: steerQueue,
            });
            // F1: the steer queue stays attached across the bot reply send
            // below — guidance typed during the send lands in the queue and
            // the finally detach drains it into the driver's buffer (where
            // it reaches a follow-up turn), instead of vanishing into a
            // detached queue while still claiming "steered into the
            // running turn". `active` stays true across the send for the
            // same reason (SIGINT during the send aborts the turn's
            // controller rather than killing the process).
            context = result.context;
            cpt = result.charsPerToken;
            const reply = finalAssistantText(result.context);
            await telegramBridge.send(
              reply !== "" ? reply : "I received your message but produced no reply this turn.",
            );
            telegramInfo("replied via the bot");
          } finally {
            td.detachSteerTarget();
            active = false;
            lastInt = 0;
            activeSteer = null;
          }
        },
      },
      telegramDriverOpts,
    );
    if (telegramBridge.enabled) {
      telegramInfo(`polling every ${TELEGRAM_LONG_POLL_SEC}s (long-poll; reply via bot)`);
      void td.start();
    }
    telegramDriver = td;
    sinks.err.write("tre. REPL — /quit to exit, SIGINT aborts the current run\n");
    // Set when a /restart could NOT confirm its MCP teardown. The session
    // stays alive for /quit (and a /restart retry), but no normal turn may run
    // against servers of unknown state. Telegram was already stopped.
    let replRestartFailed = false;
    for (;;) {
      // EOF on piped stdin — but only once queued burst lines are drained:
      // stdin can close in the same tick the piped lines arrive (WS10 e2e s8).
      if (rlClosed && queuedLines.length === 0) break;
      const line = await askLine();
      if (line === null) break; // EOF (Ctrl-D)
      const prompt = line.trim();
      if (prompt === "") continue;
      if (prompt === "/quit" || prompt === "/exit") break;
      if (replRestartFailed && prompt !== "/restart") {
        sinks.err.write("restart failed earlier — /quit to exit, or /restart to retry the MCP teardown\n");
        continue;
      }
      // A6: manual compaction — the same compactNow the auto trigger uses,
      // forced (the trigger check is skipped). The ✂ line prints via the
      // context_compacted event, like the auto path.
      if (prompt === "/compact") {
        if (args.noCompact) {
          sinks.err.write("compact: compaction disabled (--no-compact)\n");
        } else {
          const newCtx = await compactNow({
            streamFn,
            model,
            signal: controller.signal,
            context,
            session,
            ids: entryIds,
            systemPrompt,
            compactKeepTokens: args.compactKeepTokens,
            charsPerToken: cpt,
            promptOverheadTokens: estimatePromptOverheadTokens(systemPrompt.length, tools, cpt),
            force: true,
            sinks,
            onEvent: async (ev) => {
              printEvent(ev, sinks, session?.path);
            },
          });
          if (newCtx === undefined) {
            sinks.err.write("compact: nothing to compact (context too short)\n");
          } else {
            context = newCtx;
          }
        }
        continue;
      }
      // /restart — re-exec the same argv as a child that inherits the
      // terminal, BLOCKING until it exits (spawnSync, no `detached` — same
      // reason as the TUI driver: a detached grandchild is NOT the tty's
      // foreground process group, so once the shell reclaims the terminal
      // the child can't read keyboard input). The child resumes the session
      // file automatically; when it exits, the REPL exits with the child's
      // status (the finally-block cleanup still runs). Only when launched
      // directly as the entry file (a module import has no re-executable
      // argv).
      if (prompt === "/restart") {
        const spec = restartCommand(process.argv, process.env);
        if (spec === null || !isDirectInvocation(process.argv[1], entryPath)) {
          sinks.err.write("restart: not available in this launch — quit and run tre. again\n");
        } else {
          // Stop background Telegram dispatch first: nothing may start a turn
          // against servers that are about to close.
          telegramDriver?.stop();
          controller.abort();
          // The driver stop only cancels polling. An idle Telegram turn may
          // still own the session: drain its mutex before closing MCP or
          // letting the replacement replay the same session file.
          await telegramDriver?.stopAndDrain();
          // Reap THIS process's MCP servers BEFORE the replacement spawns —
          // under spawnSync the old process (and its MCP children) stays alive
          // for the whole child run otherwise. An UNCONFIRMED teardown aborts
          // the restart: a replacement would run alongside still-live servers.
          const liveMcp = mcpRef.current;
          if (liveMcp) {
            try {
              await teardownAll(liveMcp);
              mcpRef.current = null;
            } catch (e) {
              const msg = e instanceof Error ? e.message : String(e);
              // Final SIGKILL attempt while the result is still held, then the
              // session is locked to quit/retry (no normal turns).
              killAll(liveMcp);
              replRestartFailed = true;
              sinks.err.write(
                `restart aborted: MCP teardown did not confirm every server exited — ${msg} (SIGKILL sent; /quit to exit, /restart to retry)\n`,
              );
              continue;
            }
          }
          replRestartFailed = false;
          // The child owns the terminal and handles its own SIGINT; drop the
          // REPL's handler for the duration so a Ctrl+C during the child's
          // run isn't acted on by the REPL too (after spawnSync returns).
          process.off("SIGINT", onSigint);
          const result = spawnSync(spec.execPath, spec.args, {
            stdio: "inherit",
            env: spec.env,
          });
          await flushSinks(sinks);
          return result.error ? 1 : (result.status ?? 0);
        }
        continue;
      }
      // /models — switch the active model mid-session (plain REPL). With no
      // argument, list the catalog. The wire follows the new model per call
      // (the dispatcher above picks by `model.api`), so switching between a
      // local chat/completions model and a ChatGPT Responses model works.
      if (prompt === "/models") {
        const lines = modelsFile.models.map((m) =>
          `${m.id === model.id ? "* " : "  "}${m.id}  [${m.api}]`,
        );
        sinks.err.write(`models (active: ${model.id}):\n${lines.join("\n")}\n`);
        continue;
      }
      if (prompt.startsWith("/models ")) {
        const id = prompt.slice("/models ".length).trim();
        try {
          model = resolveModel(modelsFile, id);
          systemPrompt = buildSystemPrompt({ cwd: root, tools: wiredTools, model: model.id, skills, extraRoots });
          sinks.err.write(`model: ${model.id} [${model.api}]\n`);
        } catch (err) {
          sinks.err.write(`model: ${err instanceof Error ? err.message : String(err)}\n`);
        }
        continue;
      }
      // /mcp — one line per configured server, reflecting its §4.4 state
      // (ready (N tools) | starting | failed (<reason>) | disabled).
      // Driver-side, like /stats (scope §7).
      if (prompt === "/mcp") {
        if (!mcpRef.current || mcpRef.current.handles.length === 0) {
          sinks.err.write("mcp: no servers configured\n");
        } else {
          for (const h of mcpRef.current.handles) sinks.err.write(mcpStatusLine(h) + "\n");
        }
        continue;
      }
      // Step C: /episode — same driver-side reader as the TUI surface
      // (state.ts pure handler serves the TUI; the REPL prints the
      // pre-rendered status directly, with per-task selection here).
      if (/^\/episode(\s|$)/.test(prompt.trim())) {
        const { episodeStatusText } = await import("../tui/run.js");
        const status = episodeStatusText(args.episodesRoot, args.episodeId);
        if (status === undefined) {
          sinks.err.write("episode: no episode bound to this session (pass --episode <id> to bind one)\n");
        } else {
          const arg = prompt.slice("/episode".length).trim();
          if (arg === "") {
            sinks.err.write(status + "\n");
          } else {
            const lines = status.split("\n");
            const { episodeTaskIdRendered } = await import("../tui/state.js");
            const hit = lines.find((l) => l.startsWith(`  ${episodeTaskIdRendered(arg)}:`));
            const truncated = hit === undefined && lines.some((l) => l.startsWith("  … (") && l.includes("more tasks not shown"));
            const argShown = arg.replace(/[\u0000-\u001f\u007f-\u009f]/g, "␦");
            sinks.err.write(hit !== undefined
              ? `${lines[0] ?? "episode"}\n${hit}\n`
              : truncated
                ? `episode: task '${argShown}' is beyond the shown cap (listing truncated — try /episode for the shown set)\n`
                : `episode: unknown task '${argShown}' (try /episode)\n`);
          }
        }
        continue;
      }
      if (prompt.startsWith("/")) {
        sinks.err.write(`unknown command: ${prompt}\n`);
        continue;
      }
      try {
        // Run under the driver's turn mutex so a telegram idle-turn and a user
        // turn never run concurrently on the shared context. The in-flight
        // bookkeeping (active/activeSteer) happens INSIDE the mutex: between
        // the user pressing Enter and the mutex being granted, an idle-turn
        // may still be finishing its reply — marking this turn active BEFORE
        // the handoff would route a telegram steer into the waiting turn's
        // queue, and the idle turn's finally would then clear it away
        // (activeSteer = null) — a silently lost steer. Inside the mutex, the
        // previous holder's finally has run, so the steer can only land in the
        // queue of the turn that actually runs.
        await td.withTurn(async () => {
          controller = new AbortController();
          active = true;
          const steerQueue = makeSteerQueue();
          activeSteer = steerQueue;
          // Attach AFTER acquiring the mutex (and claim the handoff buffer):
          // a steer that raced the previous turn's end or this turn's start
          // reaches THIS queue, before the loop's first drain.
          for (const t of td.attachSteerTarget(steerQueue, "user")) steerQueue.push(t);
          try {
            const result = await runTurn({
              model, systemPrompt, tools: wiredTools, streamFn, controller, context, session,
              prompt, sinks, maxTurns: args.maxTurns, maxContinuations: args.maxContinuations,
              executeToolCall: executor,
              entryIds, noCompact: args.noCompact, compactKeepTokens: args.compactKeepTokens,
              charsPerToken: cpt,
              steeringQueue: steerQueue,
            });
            context = result.context;
            cpt = result.charsPerToken;
          } finally {
            active = false;
            lastInt = 0;
            activeSteer = null;
            // Detach before the mutex releases: a steer racing the turn's
            // end lands in the driver's buffer, not this dead queue.
            td.detachSteerTarget();
          }
        });
      } finally {
        // Turn-owned state is cleared inside the mutex, before the next body.
      }
    }
    await flushSinks(sinks);
    return 0;
  } finally {
    process.off("SIGINT", onSigint);
    releaseSigint();
    // Abort the background pricing fetch — an in-flight request (socket or
    // timeout timer) must not keep the process alive after the run.
    pricesAbort.abort();
    // Stop the background Telegram driver (kills the in-flight poll child and
    // wakes any backoff sleep) so the process can exit cleanly.
    telegramDriver?.stop();
    // Abort FIRST (the driver's documented drain contract): an in-flight
    // turn's body must not run to completion just because we drain before
    // closing — abort settles it, then the drain waits for the finallys.
    controller.abort();
    await telegramDriver?.stopAndDrain();
    // WS12: graceful MCP teardown (idempotent) — every clean exit path. The
    // synchronous killAll backstop in onSigint covers the immediate-exit path.
    if (mcpRef.current) await teardownAll(mcpRef.current);
    // Cleanup is best-effort: the REPL may already have ended (EOF).
    try {
      rl?.close();
    } catch {
      // already closed — fine
    }
    // P3b: persist the final steer-file cursor before the session closes
    // (the last drain's safe offset must survive the run — docs/11 §13.3).
    if (fileSteer !== undefined) {
      const st = fileSteer.getStats();
      sinks.err.write(
        `steer-file: lines=${st.linesRead} injected=${st.injected} malformed=${st.malformed} scope_mismatch=${st.scopeMismatch} dedup_acked=${st.dedupAcked} conflict_rejected=${st.conflictRejected}\n`,
      );
      fileSteer.close();
    }
        if (session) await session.close();
  }
}

// `node dist/src/cli/main.js ...` (or via the npm bin shim — argv[1] is the
// symlink, so compare realpath). When imported by tests, this stays false.
const entryPath = fileURLToPath(import.meta.url);
if (
  process.argv[1] &&
  (() => {
    try {
      return realpathSync(process.argv[1]!) === entryPath;
    } catch {
      return false;
    }
  })()
) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
