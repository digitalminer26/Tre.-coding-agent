/**
 * WS10 — TUI driver (D11). Owns the Ink instance, the `TuiState`, and the
 * agent lifecycle: each submitted prompt becomes one `runTurn` (the SAME
 * function the plain CLI uses — session persistence, compaction, safety
 * hooks all behave identically); every `AgentEvent` is tapped into the
 * pure state machine and the Ink app re-renders. The TUI's sinks are
 * no-ops: it renders from the event stream, it does not print it.
 *
 * Keybindings (table in app.tsx): enter=send · ↑/↓=prompt history ·
 * ctrl+c=abort the run (busy) / exit 130 (idle) · y/n/esc=approval answer.
 * D16: while the input is a bare "/" command word, ↑/↓ navigate the
 * grey completion menu (menuNav) and enter completes the selected word
 * (menuComplete) before the normal submit path runs.
 * `/quit` (or `/exit`) ends the session with code 0.
 * D15: `/display-bottom [field …]` configures the reserved bottom lines
 * (pure handler in state.ts: handleSlashCommand); the driver dispatches it
 * before the unknown-command error, and passes static labels (cwd, session)
 * into the state via makeInitialState. Bare `/display-bottom` opens the
 * interactive field picker (the bottomFields modal — the model picker's
 * sibling: ↑/↓ move, space toggles, enter applies, esc discards); the
 * driver keeps an open-time baseline so esc restores and enter persists
 * only a real change.
 * C32: the bottom selection is PERSISTED — loaded from ~/.tre/tui.json at
 * startup (tui-config.ts) and saved back after every /display-bottom
 * change, so the layout survives between tre. sessions — and slash
 * commands are handled WHILE A RUN IS IN FLIGHT too (busy submits with a
 * "/" prefix go through the same handler: the line is cleared, the
 * feedback lands as an info item, and the run continues untouched).
 */
import React from "react";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, closeSync, constants, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeFileSync } from "node:fs";
const constantsO_RDONLY = constants.O_RDONLY;
const constantsO_NONBLOCK = constants.O_NONBLOCK;
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { EPISODE_SAFE_ID, EpisodeController, episodeLaunchSpec, episodeLaunchRefusal, episodeSteerLine, mintEpisodeId, oneShotGraphAndPrompt, parseEpisodeControl, prepareLaunch, readGraphEpisodeId, type EpisodeControlAction } from "./episode-control.js";
import { createEpisodeLayout, episodeDir, type EpisodeGraph } from "../episode/journal.js";
import { render } from "ink";
import { App } from "./app.js";
import { priceCachePath, resolveModelPrices } from "./model-prices.js";
import { restartCommand } from "./restart.js";
import { mcpStatusLine, type McpServerHandle } from "../mcp/registry.js";
import { fleetStatusText } from "./fleet-status.js";
import { startPerfEntrySweep } from "./perf-sweep.js";
import { isHighFrequencyStreamEvent, makeInputHandlers, makeRenderCoalescer, makeStateUpdateRouter } from "./render-coalesce.js";
import { loadTuiConfig, resolveBottomFields, saveTuiConfig, tuiConfigPath } from "./tui-config.js";
import { makeElapsedTicker } from "./elapsed-ticker.js";
import {
  approvalAnswer,
  DEGRADED_REFUSAL,
  applyEvent,
  bottomFieldsClose,
  bottomFieldsConfirm,
  bottomFieldsNav,
  bottomFieldsToggle,
  episodeTaskIdRendered,
  fleetArgOf,
  handleSlashCommand,
  inputBackspace,
  inputChar,
  inputHistory,
  inputMove,
  makeInitialState,
  menuComplete,
  menuNav,
  modelPickerClose,
  modelPickerConfirm,
  modelPickerNav,
  MODELS_SETUP_FIELDS,
  applyModelSwitch,
  modelsSetupOpen,
  noteError,
  setupBackspace,
  setupCancel,
  setupChar,
  setupConfirmField,
  setupNav,
  setupSubmit,
  pushUser,
  scrollBy,
  scrollToBottom,
  scrollToTop,
  setApproval,
  startupInfoItem,
  steerInput,
  submitInput,
  submitSlashBusy,
  subtasksBusyArmed,
  subtasksPollTick,
  type ModelsSetup,
  type ModelsSetupOpenedState,
  type TuiItem,
  type TuiState,
} from "./state.js";
import { type ClipboardAdapter } from "./clipboard.js";
import { makeCopySelection } from "./copy.js";
import { makeResizeHandler } from "./resize.js";
import { makeMouseGate } from "./mouse-gate.js";
import { mouseTrackingEnabled } from "./mouse.js";
import { compactNow, makeInteractiveAsk, runTurn, type PrintSinks } from "../cli/main.js";
import { ActiveWork } from "./active-work.js";
import { estimatePromptOverheadTokens } from "../context/compact.js";
import { pruneWorkerDir, readWorkerStatuses } from "../cli/workers.js";
import { canonicalSessionPath, readSubtasks, subtaskDir, subtaskKey } from "../tools/subtask.js";
import { loadModelsFile, parseModelsFile, readActiveModelLenient, resolveModel, sameStatFingerprint, sanitizeLoaderErrorMessage, saveModelsFileAtomic, statTarget, validateModelForSave, type ModelsFile, type ModelsFileWithExtras, type StatFingerprint } from "../config/models.js";
import { makeTelegramBridge, TELEGRAM_POLL_MS } from "./telegram.js";
import type { SteeringQueue } from "../loop/agent-loop.js";
import type { SteerEntry } from "../types.js";
import type { AskApproval } from "../tools/safety.js";
import type {
  AgentMessage,
  ExecuteToolCall,
  ModelConfig,
  StreamFn,
  SubtaskInfo,
  TextBlock,
  Tool,
  WorkerStatus,
} from "../types.js";
import { aggregateSessionUsage, type ModelTokenTotals, type Session } from "../session/session.js";
import type { ModelOption } from "./state.js";

const NULL_SINKS: PrintSinks = {
  out: { write: () => true },
  err: { write: () => true },
};

/** C11-1 — sha256 hex fingerprint of raw catalog bytes (exact, no
 *  stat-size/mtime collisions). Exported for pinning. */
export function sha256Hex(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

/** C14-1 — setup-flow redaction rule (docs/24 §2.6): setup-flow
 *  messages NEVER interpolate catalog-derived strings (model ids — the
 *  `default` pointer, entry ids, candidate ids, prefill values): a
 *  file-derived id can EQUAL or CONTAIN an `apiKey`, and copying it into
 *  an item/error lands the secret in the transcript/session JSONL.
 *  Only schema field names and launch-config paths are interpolated.
 *  Pins: F-C13-3 (inherit), F-C14-1 (success/stale/rename/prefill). */

/**
 * C11-2 — sanitize a JSON.parse / loader parse error for display in TUI
 * state (banner, form error, refusal messages). V8 parse messages can
 * embed SOURCE SNIPPETS (position context) — a malformed `apiKey` line
 * would leak the secret into state/transcript. This helper NEVER copies
 * any substring of the message that could be file content: it keeps
 * only (a) whether it was a SyntaxError (the parse-error CLASS) and
 * (b) a numeric position ("position N" / "line L column C") extracted
 * by regex from digits. Everything else is a fixed, snippet-free
 * template. Pure; exported for pinning (F-C11-2).
 */
export function sanitizeParseError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  const isSyntax = err instanceof SyntaxError || /SyntaxError/.test(msg);
  const pos = /position\s+(\d+)/i.exec(msg)?.[1]
    ?? ((): string | undefined => {
      const lc = /line\s+(\d+)\s+column\s+(\d+)/i.exec(msg);
      return lc ? `line ${lc[1]} column ${lc[2]}` : undefined;
    })();
  if (isSyntax) {
    return pos !== undefined
      ? `models.json is not valid JSON (parse error at ${pos.startsWith("line") ? pos : `position ${pos}`}) — the file will be overwritten only if you save; fix it or remove it`
      : "models.json is not valid JSON (parse error) — the file will be overwritten only if you save; fix it or remove it";
  }
  // Non-parse loader errors (missing file, schema errors): keep NO raw
  // text — loader messages can embed config values (ids, got-values).
  // A missing file surfaces as ENOENT; name that class only.
  if (/ENOENT|no such file/i.test(msg)) {
    return "models.json could not be read (missing file) — saving creates it";
  }
  return "models.json could not be loaded (parse error) — fix it or remove it, then reopen /models-setup";
}

/** C15-4 — derive the open-time state + fingerprints from ONE opener
 *  snapshot (`readExistingForSaveWithStat` output): banner basis,
 *  `openedState`, and the parseable/unparseable sha are all computed
 *  from the SAME bytes. Exported for pinning (F-C15-4); `openModelsSetup`
 *  calls this exactly once (grep-visible single call site) and the
 *  refused-open path (unreadable/unstable snapshot) never reaches it —
 *  so no form, and no `modelsSetup`, can derive from mismatched bytes.
 *  Pure: no I/O. */
export function deriveOpenState(snapshot: { raw: string | undefined; rawBytes: Buffer | undefined }): {
  openedState: ModelsSetupOpenedState;
  openedUnparseableSha: string | null;
  openedParseableSha: string | null;
  banner: string | undefined;
} {
  const openedText = snapshot.raw;
  const openedBytes = snapshot.rawBytes;
  const openedMissing = openedText === undefined;
  let banner: string | undefined;
  let shapeOk = false;
  if (!openedMissing) {
    try {
      const parsedJson: unknown = JSON.parse(openedText!);
      shapeOk = parsedJson !== null && typeof parsedJson === "object" && !Array.isArray(parsedJson) &&
        Array.isArray((parsedJson as Record<string, unknown>).models);
      // Parses but is not a catalog-shaped root: the opener's old
      // invalid-catalog banner (prefill===null case), derived here
      // from the same bytes so banner + fingerprint cannot disagree.
      if (!shapeOk) banner = sanitizeParseError(new Error("models.json: invalid catalog"));
    } catch (err) { banner = sanitizeParseError(err); }
  }
  // Missing (no bytes): the banner names the missing-file class only
  // (sanitizeParseError over a fixed ENOENT error never copies content).
  if (openedMissing) banner = sanitizeParseError(new Error("ENOENT: no such file or directory"));
  let openedState: ModelsSetupOpenedState;
  let openedUnparseableSha: string | null = null;
  let openedParseableSha: string | null = null;
  if (openedMissing) {
    openedState = "missing";
  } else if (banner === undefined || shapeOk) {
    // JSON.parse succeeded (valid catalog root, or the odd-shape case
    // whose banner is the invalid-catalog template): parseable-open.
    openedState = "parseable";
    openedParseableSha = sha256BufferHex(openedBytes!);
  } else {
    openedState = "unparseable";
    openedUnparseableSha = sha256BufferHex(openedBytes!);
  }
  return { openedState, openedUnparseableSha, openedParseableSha, banner };
}

/** C12-3 — sha256 over RAW BYTES (never the decoded string: distinct
 *  malformed byte sequences can decode to identical JS strings and
 *  would collide under utf8 hashing). Exported for pinning. */
export function sha256BufferHex(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

/** C12-2/C13-4/C13-5 — sanitize a loader (non-SyntaxError) validation
 *  error over FILE content for display in TUI state/transcript. Thin
 *  wrapper over the pure shared `sanitizeLoaderErrorMessage`
 *  (config/models.ts — used by BOTH run.tsx and state.ts): anchored
 *  prefix extraction + schema-vocabulary allowlist; got-values never
 *  copied. */
export function sanitizeLoaderError(err: unknown): string {
  return sanitizeLoaderErrorMessage(err instanceof Error ? err.message : String(err));
}

/**
 * The session file's size in bytes for /stats — the DRIVER does the I/O
 * (state.ts stays pure). undefined when no session path is configured or
 * the file is missing/unreadable (the line then shows "?" for the size).
 */
function sessionSizeBytes(sessionPath: string | undefined): number | undefined {
  if (sessionPath === undefined) return undefined;
  try {
    return statSync(sessionPath).size;
  } catch {
    return undefined;
  }
}

/**
 * WS12 (scope §7) — the driver side of `/mcp`. Renders one line per MCP
 * server handle (mcpStatusLine: `ready (N tools) | starting | failed
 * (<reason>) | disabled`) and joins them with newlines. Returns undefined
 * when no servers were configured this launch (the handler then reports
 * "no servers configured"). state.ts stays pure — it receives this string.
 */
/**
 * Step C — the driver side of `/episode`. Reads the bound episode's
 * durable state.json (S6 restart-resume anchor — a cache, never
 * authority: the line says so) and renders:
 *   episode <id> (supervisor pid N|unknown) — state.json is a cache, journal is authority
 *     <taskId>: <status>[ attempt <id>][ pid <n>][ models: a, b]
 * Sync + bounded + never throws: absent/unreadable/malformed state
 * renders an honest line. The pure handler (state.ts) selects task
 * lines by the `  <taskId>:` prefix — keep this format stable.
 */
export function episodeStatusText(episodesRoot: string | undefined, episodeId: string | undefined): string | undefined {
  if (episodeId === undefined || episodeId.trim() === "") return undefined;
  const root = episodesRoot ?? join(homedir(), ".tre", "episodes");
  let dir: string;
  try {
    dir = episodeDir(root, episodeId);
  } catch {
    // disc3 m2: operator-supplied echo is sanitized (control/ANSI).
    return `episode: invalid episode id '${episodeId.replace(/[\u0000-\u001f\u007f-\u009f]/g, "␦")}'`;
  }
  const statePath = join(dir, "state.json");
  // disc2 M1 bound (descriptor-level, no path re-lookup): open once,
  // fstat the descriptor (regular-file + size), then read at most
  // MAX_STATE_BYTES from it. A symlink to /dev/zero or a FIFO is
  // refused as non-regular — never a hanging whole-file read.
  const MAX_STATE_BYTES = 4 * 1024 * 1024;
  let raw: string;
  {
    let fd: number;
    try {
      // disc3 M1: O_NONBLOCK so a FIFO open cannot hang before the
      // fstat below refuses it (regular files are unaffected).
      fd = openSync(statePath, constantsO_RDONLY | constantsO_NONBLOCK);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code;
      // ISO: ENOENT = episode dir never scaffolded (not an error),
      // anything else is disclosed as unreadable.
      return code === "ENOENT"
        ? `episode ${episodeId}: no state yet (episode not started or wrong id; root ${root.replace(/[\u0000-\u001f\u007f-\u009f]/g, "␦")})`
        : `episode ${episodeId}: state unreadable (${code ?? "open-failed"})`;
    }
    try {
      const st = fstatSync(fd);
      if (!st.isFile()) {
        return `episode ${episodeId}: state is not a regular file (cannot render; journal remains authority)`;
      }
      if (st.size > MAX_STATE_BYTES) {
        return `episode ${episodeId}: state oversize (>${MAX_STATE_BYTES} bytes — cannot render; journal remains authority)`;
      }
      const buf = Buffer.alloc(MAX_STATE_BYTES + 1);
      const n = readSync(fd, buf, 0, MAX_STATE_BYTES + 1, 0);
      if (n > MAX_STATE_BYTES) {
        return `episode ${episodeId}: state oversize (>${MAX_STATE_BYTES} bytes — cannot render; journal remains authority)`;
      }
      raw = buf.subarray(0, n).toString("utf8");
    } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code;
      return `episode ${episodeId}: state unreadable (${code ?? "read-failed"})`;
    } finally {
      try { closeSync(fd); } catch { /* best-effort */ }
    }
  }
  let state: { schema?: unknown; episodeId?: unknown; supervisorPid?: unknown; tasks?: Record<string, { status?: unknown; attemptId?: unknown; pid?: unknown; modelsTried?: unknown }> };
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("shape");
    state = parsed as typeof state;
    if (state.tasks === null || typeof state.tasks !== "object" || Array.isArray(state.tasks)) throw new Error("shape");
  } catch {
    return `episode ${episodeId}: state malformed (cannot render — journal remains authority)`;
  }
  // disc2 m2 binding: schema + identity must match the bound episode
  // (a foreign/corrupt cache file must not render as this episode).
  if (state.schema !== "tre-episode-state/1" || state.episodeId !== episodeId) {
    return `episode ${episodeId}: state does not belong to this episode (schema/id mismatch — journal remains authority)`;
  }
  const pid = typeof state.supervisorPid === "number" && Number.isFinite(state.supervisorPid) ? Math.trunc(state.supervisorPid) : "unknown";
  const header = `episode ${episodeId} (supervisor pid ${pid}) — state.json cache, journal is authority`;
  const taskIds = Object.keys(state.tasks).sort((a, b) => a.localeCompare(b));
  if (taskIds.length === 0) return `${header}\n  (no tasks recorded)`;
  // disc1 m1 bounds: cap rendered tasks (honest truncation line).
  const MAX_TASK_LINES = 200;
  const shown = taskIds.slice(0, MAX_TASK_LINES);
  // disc2 M2: every interpolated field is single-line sanitized —
  // control chars (incl. ANSI/OSC/BEL) and newlines can never forge
  // a task line or inject terminal sequences. Non-injective ids
  // (containing ':' or newline) are rendered escaped so selection
  // by exact arg still works on the escaped form... see handler:
  // selection needs the RENDERED id; sanitize preserves printable
  // ids byte-for-byte, so ordinary ids are unaffected.
  const clean = (v: string): string => v.replace(/[\u0000-\u001f\u007f-\u009f]/g, "␦").replace(/\n/g, "␦");
  // ids additionally escape ':' so line-prefix selection stays
  // injective (arg `a` can never match rendered `a␦b:`).
  const cleanId = episodeTaskIdRendered;
  const lines = shown.map((id) => {
    const raw = state.tasks![id];
    // disc1 M1: a null/non-object task entry renders honestly —
    // NEVER throws (the reader's contract).
    const t = raw !== null && typeof raw === "object" ? raw : null;
    const status = t !== null && typeof t.status === "string" && t.status !== "" ? clean(t.status) : "unknown";
    let line = `  ${cleanId(id)}: ${status}`;
    if (t !== null) {
      if (typeof t.attemptId === "string" && t.attemptId !== "") line += ` attempt ${clean(t.attemptId)}`;
      if (typeof t.pid === "number" && Number.isFinite(t.pid)) line += ` pid ${Math.trunc(t.pid)}`;
      if (Array.isArray(t.modelsTried)) {
        const models = t.modelsTried.filter((m): m is string => typeof m === "string" && m !== "").map(clean);
        // disc1 m2: label only when something survives the filter.
        if (models.length > 0) line += ` models: ${models.slice(0, 8).join(", ")}${models.length > 8 ? ` (+${models.length - 8} more)` : ""}`;
      }
    }
    return line;
  });
  if (taskIds.length > shown.length) lines.push(`  … (${taskIds.length - shown.length} more tasks not shown)`);
  return [header, ...lines].join("\n");
}

function mcpStatusText(handles: McpServerHandle[] | undefined): string | undefined {
  if (!handles || handles.length === 0) return undefined;
  return handles.map((h) => mcpStatusLine(h)).join("\n");
}

/**
 * C34 — the driver side of a `/models <id>` switch. The pure
 * `applyModelSwitch` (state.ts) already re-seeded modelLabel + the context
 * field in the returned state; this re-resolves the FULL ModelConfig by id
 * (baseUrl, apiKey, compat — the state machine never sees them). Returns the
 * new ModelConfig, or null when the id is not in the catalog (the pure
 * handler already reported it as unknown — the driver just does not switch).
 */
function resolveSwitchedModel(modelsFile: ModelsFile | undefined, modelId: string): ModelConfig | null {
  if (modelsFile === undefined) return null;
  try {
    return resolveModel(modelsFile, modelId);
  } catch {
    return null;
  }
}

/**
 * D25 (deferred item) — the TUI poller's busy-branch steer decision,
 * extracted as a PURE helper so it is unit-testable (the `telegramTick`
 * closure itself is not exported and cannot be driven from a test without a
 * full TUI render). Given the polled messages and the steer queue, build the
 * `[telegram from <sender>] <text>` prompts, push them to the queue, and
 * return the prompts (the caller appends them to the visible items + the
 * info line). No state mutation, no I/O.
 */
export function steerTelegramBatch(
  msgs: [string, string, string][],
  push: (entry: SteerEntry) => void,
): string[] {
  return msgs.map(([, sender, text]) => {
    const prompt = `[telegram from ${sender}] ${text}`;
    // P3a (§14.2): the queue item is an envelope — the persisted message
    // entry records source "telegram" (the returned prompt stays plain for
    // display).
    push({ text: prompt, source: "telegram" });
    return prompt;
  });
}

/**
 * D25 — the TUI poller's BUSY-branch decision, extracted as a PURE helper so
 * the busy-vs-idle wiring is unit-testable (the `telegramTick` closure itself
 * is not exported and cannot be driven from a test without a full TUI render).
 * Given the current state, the polled batch, and the ACTIVE steering queue:
 * steer every message into the queue and return the NEW state (the prompts as
 * visible user items + the "steered" info line, in one atomic update). Returns
 * null for an empty batch (a no-op — no steer, no items, no info line). No I/O.
 */
export function steerTelegramBusy(
  state: TuiState,
  msgs: [string, string, string][],
  steerQueue: SteeringQueue,
): TuiState | null {
  if (msgs.length === 0) return null;
  const prompts = steerTelegramBatch(msgs, (p) => steerQueue.push(p));
  return {
    ...state,
    items: [
      ...state.items,
      ...prompts.map((text): TuiItem => ({ kind: "user", text })),
      { kind: "info", text: `telegram: ${msgs.length} message(s) steered into the running turn` },
    ],
  };
}

/**
 * /restart — the UNCONFIRMED-teardown abort transition, extracted as a PURE
 * helper so the decision is unit-testable (the `restartTui` closure is not
 * exported and cannot be driven from a test without a full TUI render).
 *
 * When `teardownMcp()` REJECTS, a process group survived the SIGKILL bound.
 * Spawning a replacement would run it for the whole child run alongside the
 * old (still-alive) MCP servers, and the process-exit backstop only fires
 * when the PARENT exits (after the child). So the restart is ABORTED: this
 * returns the NEW state with an `error` item telling the user (the servers
 * will be killed when this process exits; quit and re-run). The caller then
 * returns WITHOUT spawning. No I/O, no mutation of the input state.
 */
export function restartTeardownAborted(
  state: TuiState,
  err: unknown,
): TuiState {
  const msg = err instanceof Error ? err.message : String(err);
  return {
    ...state,
    items: [
      ...state.items,
      {
        kind: "error",
        text: `restart aborted: MCP teardown did not confirm every server exited — ${msg} (the servers will be killed when this process exits; quit and re-run tre.)`,
      },
    ],
  };
}

/**
 * /restart — the ACTIVE-TURN drain, extracted as a PURE helper so the
 * decision is unit-testable (the `restartTui` closure is not exported).
 *
 * A busy /restart aborts the run (a signal, not completion). Before tearing
 * down MCP + spawning the replacement, the aborted run's async
 * tool-result/session/event work must settle (it persists the final
 * result/abort state). This races the turn's promise against a bound so a
 * run that ignores the abort cannot block the restart forever. Returns
 * `true` when the turn settled within the bound (safe to proceed), `false`
 * when it did not (the caller must NOT spawn a replacement against a
 * still-live turn). No I/O, no mutation.
 */
export async function drainTurnBounded(
  turn: Promise<unknown> | null,
  timeoutMs: number,
): Promise<boolean> {
  if (turn === null) return true; // no active turn — nothing to drain
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<false>((r) => {
    timer = setTimeout(() => r(false), timeoutMs);
  });
  const settled = turn.then(
    () => true as const,
    () => true as const, // a settled (rejected) turn is still SETTLED
  );
  try {
    return await Promise.race([settled, timeout]);
  } finally {
    // Clear the bound on EVERY path: a turn that settled first must not leave
    // a referenced timer keeping the process alive for the full timeoutMs.
    clearTimeout(timer);
  }
}

/** The ordering decision for a /restart, as data (see runRestartSequence). */
export type RestartOutcome =
  | { kind: "drain-timeout" }
  | { kind: "teardown-failed"; error: unknown }
  | { kind: "unmounted" }
  | { kind: "spawned" };

export interface RestartSequenceSteps {
  /** The active turn at the moment of the restart (null = idle). */
  activeTurn: () => Promise<unknown> | null;
  drainTimeoutMs: number;
  abortTurn: () => void;
  teardown?: () => Promise<void>;
  isMounted: () => boolean;
  spawn: () => void;
}

/**
 * The /restart ORDERING, extracted so it is testable without Ink: drain the
 * active turn (bounded) → tear down MCP (must confirm) → spawn the
 * replacement. Each later step runs ONLY if the earlier one succeeded:
 *  - drain timeout  → abort again, NO teardown, NO spawn;
 *  - teardown throws → NO spawn (old servers may still be alive);
 *  - unmounted during teardown → NO spawn (the process is exiting).
 * The caller maps the outcome to UI state and flags.
 */
export async function runRestartSequence(
  steps: RestartSequenceSteps,
): Promise<RestartOutcome> {
  // ONE overall deadline across every operation that becomes active during the
  // drain. A settled operation may be replaced by a newer one (a run or a
  // compaction started in the gap): the restart must drain that too, never
  // tear down under it. Ends only when nothing is active, or on the deadline.
  const deadline = Date.now() + steps.drainTimeoutMs;
  for (;;) {
    const drain = steps.activeTurn();
    if (drain === null) break;
    // Signal the active work FIRST: the abort is what lets an abort-aware run
    // or compaction settle. Waiting for the drain bound before aborting would
    // stall every cancellable operation for the full timeout.
    try {
      steps.abortTurn();
    } catch {
      /* already aborted */
    }
    const settled = await drainTurnBounded(drain, Math.max(0, deadline - Date.now()));
    // A still-unsettled operation that is STILL the active one is stuck.
    if (!settled && steps.activeTurn() === drain) {
      return { kind: "drain-timeout" };
    }
    // Settled. Loop again ONLY if a DIFFERENT operation took the slot in the
    // gap (a replacement); the same already-settled promise means nothing new
    // is active. If a replacement is still live past the deadline, give up.
    const next = steps.activeTurn();
    if (next === null || next === drain) break;
    if (Date.now() >= deadline) return { kind: "drain-timeout" };
  }
  if (steps.teardown) {
    try {
      await steps.teardown();
    } catch (error) {
      return { kind: "teardown-failed", error };
    }
  }
  if (!steps.isMounted()) return { kind: "unmounted" };
  steps.spawn();
  return { kind: "spawned" };
}

export interface TuiRunOptions {
  model: ModelConfig;
  systemPrompt: string;
  tools: Tool[];
  streamFn: StreamFn;
  session?: Session;
  /** Pre-turn context (resume replays into this). */
  context: AgentMessage[];
  /** Message → session entry id (resume-seeded; runTurn fills new ones). */
  entryIds: Map<AgentMessage, string>;
  /** C24: undefined = derive the runaway-loop cap from the model.
   *  C26: per-cycle budget (the loop auto-continues on exhaustion). */
  maxTurns?: number;
  /** C26: undefined = default continuation count; 0 = legacy hard stop. */
  maxContinuations?: number;
  /** Builds the safety-wired tool executor for the given approver. */
  buildExecutor: (ask: AskApproval) => ExecuteToolCall;
  noCompact?: boolean;
  compactKeepTokens?: number;
  /** `--no-telegram`: never start the Telegram poller (chat discovery /
   *  bring-your-own-python runs on the same bot config). */
  noTelegram?: boolean;
  cwd?: string;
  sessionPath?: string;
  /** Step C: episode bound to this TUI session for `/episode`.
   *  Absent → `/episode` reports "no episode bound". */
  episodeId?: string;
  /** Episodes root for `/episode` (default ~/.tre/episodes). */
  episodesRoot?: string;
  /** docs/23 §3.2: tre.json `fleet` defaults (main.ts fills from tre.json,
   *  validated fail-closed at startup). Bare `/fleet` uses `fleet.scope`
   *  as its default scope and `fleet.staleAfterS` as the staleness window;
   *  an explicit `/fleet all` / `/fleet <episodeId>` argument overrides
   *  the scope per invocation. Undefined = built-in defaults. */
  fleet?: { scope: "live" | "all"; staleAfterS: number };
  /** Historical model totals loaded from all local session logs. */
  historicalModelUsage?: ModelTokenTotals;
  /**
   * The startup behavior-settings summary (approval mode, sandbox, what is
   * blocked, the optional flags). Seeded as a single multi-line INFO item so
   * the user sees the current behavior before the first prompt. Absent → no
   * startup item (the TUI behaves exactly as before).
   */
  startupInfo?: string;
  /**
   * P3b: steer-queue factory (--steer-file). When supplied, each run gets
   * the queue from this factory (the file-backed FileSteeringQueue — one
   * instance per process) instead of the per-run in-memory array queue.
   * Absent → the existing behavior (in-memory queue).
   */
  makeSteerQueue?: () => SteeringQueue;
  /**
   * C34: the parsed models.json catalog — feeds `/models` (list + switch).
   * The driver keeps the full ModelConfigs; on a switch it re-resolves by id
   * (resolveModel) and rebuilds the stream + system prompt. Absent → the
   * TUI's catalog is empty and `/models` reports "no catalog supplied".
   */
  modelsFile?: ModelsFile;
  /**
   * C34: rebuild the system prompt for a given model id (the prompt embeds
   * the model name). The driver calls it after a `/models <id>` switch so
   * the next run's prompt matches the active model. Absent → the prompt is
   * left as-is on a switch (the wire still uses the new model; only the
   * prompt's "# Model" line would be stale).
   */
  rebuildSystemPrompt?: (modelId: string) => string;
  /**
   * docs/24 §2.1/§2.3: degraded boot — main.ts started the TUI with the
   * placeholder model (`<not configured>`) + an empty catalog because no
   * endpoint is configured. Seeds `state.degraded`; the state machine's
   * turn guard (`submitInput`) refuses every LLM prompt while true (no
   * stream call is ever attempted), and the startup banner points at
   * `/models-setup` (wave 2). Absent/false (every configured launch) →
   * the TUI behaves exactly as before.
   */
  degraded?: boolean;
  /**
   * docs/24 §2.1 (wave 2): the resolved models.json target path (explicit
   * `--models` wins, else `~/.tre/tre/models.json`) the `/models-setup`
   * form will write. Threaded now so wave 2 needs no driver change here.
   */
  modelsPath?: string;
  /**
   * docs/07 §7 F2: the STARTUP prompt's variable-section char counts
   * (project-context files = `ctx`, skills index = `skills`) — the driver
   * measures them once at build time (systemPromptSectionChars). Converted
   * to tokens (chars/4, the same estimate as `systemPromptTokens`) and
   * seeded into the state; the `sys` number in the context field splits
   * into `sys N (ctx X · skills Y)`. Same lifecycle as systemPromptTokens:
   * seeded once, NOT updated on a /models switch. Absent → 0/0 (the split
   * is omitted — the old `sys N` rendering).
   */
  systemPromptSections?: { ctx: number; skills: number };
  deps?: {
    /** Injected approver (tests): bypasses the TUI's y/n prompt. */
    askApproval?: AskApproval;
    /** Injected clipboard adapter (tests): the `/copy` path writes through
     * this instead of the platform helper (pbcopy/xclip). Absent → the
     * default adapter (see clipboard.ts). */
    clipboardAdapter?: ClipboardAdapter;
  };
  /** The argv to re-exec for /restart (main.ts passes the FULL
   *  process.argv — restartCommand strips argv[0], the node binary);
   *  absent → /restart reports it is unavailable. */
  restartArgs?: string[];
  /**
   * The `subtasks` field's settle window in ms (the expiry poller — the
   * workers field's WORKER_STALE_MS analog). Defaults to 90_000. Injectable
   * so tests can drive the settle-to-"none" transition without waiting.
   */
  subtasksStaleMs?: number;
  /** The home directory used by the CLI's subtask tool (test injection). */
  home?: string;
  /**
   * WS12 (scope §7): the MCP server handles for the `/mcp` status command.
   * The driver renders one line per handle (mcpStatusLine) and feeds the
   * joined string into handleSlashCommand as the `mcpStatus` arg. Absent →
   * no servers were configured this launch → `/mcp` reports "no servers
   * configured".
   */
  mcpStatus?: McpServerHandle[];
  /**
   * WS12: graceful MCP teardown for `/restart` (main.ts provides it).
   * Awaited BEFORE the replacement TUI is spawned, so THIS process's MCP
   * servers are reaped before the new one starts. The process-exit backstop
   * alone cannot provide this ordering: under `spawnSync` the old process
   * (and its detached MCP servers) stays alive for the whole child run and is
   * only reaped when the parent finally exits.
   */
  teardownMcp?: () => Promise<void>;
  /** Notify main when the interactive driver acquires/releases SIGINT. */
  onSigintOwnership?: (owned: boolean) => void;
}

/**
 * F1/F6 + C2 (docs/24 §2.5) — merge a validated form candidate into the
 * on-disk catalog WITHOUT ever silently deleting — or rewriting —
 * unrelated entries.
 *
 * `existingRaw` is the raw file text (undefined = no file). Rules:
 *  (a) no file / unparseable JSON -> fresh catalog {default:id, models:[m]}
 *      (the form showed the parse banner — docs/24 §2.5 opt-in overwrite).
 *  (b) parseable but NOT an object with a `models` array of objects ->
 *      throw (caller refuses the save, form stays) — cannot establish
 *      preservation.
 *  (c) C2-2: EVERY unrelated entry round-trips RAW untouched — valid and
 *      invalid alike. The pre-write gate (C2-3, `strictValidateMerged`)
 *      is what decides whether the merged file may be written at all;
 *      entries are never normalized-on-preserve (that silently dropped
 *      loader-unretained fields such as unknown keys). The entry being
 *      replaced is replaced by the (validated) candidate; on INSERT the
 *      candidate is appended.
 *  (d) apiKey: maskedKey -> raw ORIGINAL entry's apiKey (even if that
 *      entry fails strict validation, e.g. blank baseUrl); typedKey
 *      (driver holder, F2) -> attached; blank candidate key -> omitted.
 *  (e) C2-7 inherit-on-replace: ONLY the UNEDITABLE fields (headers,
 *      compat) are inherited from the replaced entry when blank in the
 *      candidate. Editable optionals (auth/temperature/
 *      compactionReserve — form rows) follow the candidate EXACTLY:
 *      blank = omitted (clearing a field in the form clears it on disk;
 *      it must NOT resurrect the old value). C3-4: inheritance is
 *      per-field VALIDATED — an inherited field that fails validation
 *      REFUSES the save (see (g)); only fields the CANDIDATE itself
 *      supplied get the candidate-validation path (the final core
 *      check below).
 *  (f) C2-5 rename: `originalId` is the entry the form was OPENED
 *      against. When provided and found, THAT entry is replaced (masked
 *      key + inheritance read from it) even if the candidate id differs
 *      (a rename replaces in place — never duplicates). If the candidate
 *      id differs from `originalId` AND another entry already carries
 *      the candidate id -> throw (collision refusal; the caller restores
 *      the form with the error). Without `originalId`, the candidate id
 *      identifies the entry (legacy behavior).
 *  (g) C3-3/C3-4 refusals: (C3-3) `originalId` supplied but NO entry
 *      carries it at save time -> throw (stale form — the entry was
 *      deleted/renamed on disk since open; never fall back to the
 *      candidate-id entry, never insert silently). (C4-3) the whole
 *      catalog is gone (`existingRaw===undefined`) or unparseable at
 *      save time with an `originalId` -> the same stale refusal,
 *      raised BEFORE the fresh-catalog returns below (without an
 *      originalId both paths keep their legacy semantics — missing =
 *      fresh insert, unparseable = banner opt-in overwrite, §2.5).
 *      (C3-4) an INHERITED
 *      headers/compat present on the replaced entry but invalid ->
 *      throw with the loader's message: silently dropping it would
 *      destroy that config on a save the user believes preserved it.
 */
/**
 * C7-1 — the ModelConfig fields the candidate builder/validator emits.
 * On replace, the validated candidate overlays ONLY these known fields
 * onto a shallow copy of the existing raw entry: candidate-absent known
 * fields are DELETED from the copy (editable-blank=omit clears on disk;
 * `apiKey` absence is governed by the attach rules below, already applied
 * to `cand`), and unknown entry keys survive untouched. `headers`/`compat`
 * are known fields — inheritance (rule (e)) sets them on `cand` before
 * this overlay, so an inherited value correctly wins/stays.
 */
const KNOWN_MODEL_FIELDS = [
  "id", "provider", "baseUrl", "api", "contextWindow", "maxTokens",
  "compactionReserve", "temperature", "apiKey", "headers", "compat", "auth",
] as const;

export function mergeModelsForSave(args: {
  existingRaw: string | undefined;
  candidate: ModelConfig;
  maskedKey: boolean;
  typedKey?: string | null;
  originalId?: string;
  originalEntryIdless?: boolean;
  /** C11-1: the open-time file state recorded in the form. Undefined =
   *  legacy callers (tests / older forms) — the pre-C11 semantics
   *  below apply unchanged. */
  openedState?: ModelsSetupOpenedState;
  /** C11-1: sha256 hex of the bytes seen at open when the file was
   *  unparseable. Null/undefined = form opened missing/parseable. */
  openedUnparseableSha?: string | null;
  /** C12-3: raw bytes of existingRaw (bytes from the fd read) — the
   *  open-consent hash is over THESE, not the decoded string. */
  existingRawBytes?: Buffer;
  /** C13-1: sha256 hex of the raw bytes seen at open when
   *  openedState==="parseable". A byte change since open refuses the
   *  save BEFORE candidate-id replacement/inherit (a concurrent edit —
   *  incl. the opened entry itself, C13-2 — is never clobbered by this
   *  stale form). Undefined = legacy callers keep prior semantics. */
  openedParseableSha?: string | null;
}): ModelsFileWithExtras {
  // C5-1: the form was OPENED against an existing catalog entry that
  // carries no usable id. Without a marker, the candidate-id lookup
  // below would replace whichever SIBLING carries the entered id
  // (silent overwrite of a different model) — refuse instead, before
  // ANY file-shape return (missing/unparseable included: the opened
  // entry is unrepairable via the form). The fresh-insert path (no
  // entry prefilled at all) never sets the marker and is unaffected.
  if (args.originalEntryIdless === true) {
    throw new Error(
      'models-setup: the catalog entry this form was opened against has no id — repair models.json (every entry needs an "id") or remove it, then reopen /models-setup',
    );
  }
  const cand: ModelConfig = { ...args.candidate };
  if (args.maskedKey) delete cand.apiKey;
  else if (args.typedKey) cand.apiKey = args.typedKey;
  else if (cand.apiKey === undefined || cand.apiKey === "") delete cand.apiKey;

  // C4-3: with an originalId the form was OPENED against a real catalog
  // entry — it must neither vanish nor turn unparseable under the form.
  // Both are STALE-form refusals (nothing written; the masked key lives
  // only on the replaced entry, so a fresh single-candidate catalog
  // would silently destroy it + every sibling entry). Without
  // originalId today's semantics stand: missing file = fresh insert,
  // unparseable = banner opt-in overwrite (docs/24 §2.5; a form opened
  // against an unparseable file has originalId===undefined by
  // construction — its prefill was null via readActiveModelLenient).
  if (args.existingRaw === undefined) {
    if (args.originalId !== undefined) {
      throw new Error(
        "models-setup: the catalog this form was opened against no longer exists — reopen /models-setup",
      );
    }
    // C11-1(b): opened unparseable but the file is now GONE — the file
    // changed since open (the banner opt-in consented to THAT bytes,
    // not to its disappearance); refuse with the stale message.
    if (args.openedState === "unparseable") {
      throw new Error(
        "models-setup: models.json changed since this form opened (it was unparseable when this form opened and is now missing) — reopen /models-setup",
      );
    }
    // C12-1: opened PARSEABLE (no originalId — id-less/no-prefill open)
    // but the file is now MISSING — the catalog the form edited from
    // vanished; fresh-insert consent was only for missing-at-open.
    if (args.openedState === "parseable") {
      throw new Error(
        "models-setup: models.json became missing since this form opened — reopen /models-setup",
      );
    }
    return { default: cand.id, models: [cand] };
  }
  // C11-1(a): opened against a MISSING file and a file now EXISTS (any
  // content) — the consent was for a fresh create, not for overwriting
  // whatever appeared meanwhile. Refuse BEFORE any parse/shape path
  // (parseable files would otherwise hit the merge-preserve rules
  // against a catalog the user never saw in this form).
  if (args.openedState === "missing") {
    throw new Error(
      "models-setup: models.json appeared since this form opened — reopen /models-setup",
    );
  }
  let parsed: unknown;
  try { parsed = JSON.parse(args.existingRaw); }
  catch (err) {
    if (args.originalId !== undefined) {
      // C11-2: sanitize — never embed the raw parser message (it can
      // carry a source snippet with secret values).
      throw new Error(
        `models-setup: the catalog this form was opened against is no longer parseable (${sanitizeParseError(err)}) — reopen /models-setup`,
      );
    }
    // C12-1: opened PARSEABLE (no originalId) but now UNPARSEABLE — the
    // banner never showed this file; stale refusal regardless of ids.
    if (args.openedState === "parseable") {
      throw new Error(
        `models-setup: models.json became unparseable since this form opened (${sanitizeParseError(err)}) — reopen /models-setup`,
      );
    }
    // C11-1(b/c): opened unparseable — proceed ONLY when the current
    // bytes are byte-identical to what the banner showed (sha match);
    // any different bytes (incl. a different unparseable file) is the
    // stale refusal. openedState undefined = legacy banner opt-in
    // (pre-C11 callers keep F1(d) semantics).
    if (args.openedState === "unparseable" &&
        (args.openedUnparseableSha == null || (args.existingRawBytes !== undefined ? sha256BufferHex(args.existingRawBytes) : sha256Hex(args.existingRaw)) !== args.openedUnparseableSha)) {
      throw new Error(
        "models-setup: models.json changed since this form opened — reopen /models-setup",
      );
    }
    return { default: cand.id, models: [cand] }; // F1(d) banner opt-in (sha-matched, or legacy)
  }
  // C11-1(b): opened unparseable but the file now PARSES — different
  // bytes by definition (unparseable ≠ parseable); the opt-in never
  // consented to overwriting a now-valid catalog sight-unseen.
  if (args.openedState === "unparseable") {
    throw new Error(
      "models-setup: models.json changed since this form opened — reopen /models-setup",
    );
  }
  // C13-1/C13-2 + C15-3: parseable-open fingerprint FIRST — the file
  // must be BYTE-identical to what the form opened against. The
  // fingerprint needs only the bytes, so it precedes the root-shape
  // validation: a changed file whose new shape is ALSO invalid refuses
  // with the fingerprint wording ("reopen") rather than the shape
  // wording ("fix or remove") — the user never consented to these
  // bytes, so the stale-form refusal is the honest one (F-C15-3).
  // Checked BEFORE any candidate-id/originalId replacement or
  // inheritance: a concurrent edit (an unseen candidate-id entry
  // appearing, or the opened entry itself edited externally) refuses,
  // concurrent bytes intact. Legacy callers (openedParseableSha
  // undefined) keep prior semantics.
  if (args.openedState === "parseable" && args.openedParseableSha !== undefined && args.openedParseableSha !== null &&
      (args.existingRawBytes !== undefined ? sha256BufferHex(args.existingRawBytes) : sha256Hex(args.existingRaw)) !== args.openedParseableSha) {
    throw new Error(
      "models-setup: models.json changed since this form opened — reopen /models-setup",
    );
  }
  const root = (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed))
    ? parsed as Record<string, unknown> : null;
  if (root === null || !Array.isArray(root.models) ||
      !root.models.every((m) => m !== null && typeof m === "object" && !Array.isArray(m))) {
    throw new Error("models-setup: existing models.json is not an object with a models array — refusing to overwrite (fix or remove the file, then retry)");
  }
  const rawEntries = root.models as Record<string, unknown>[];
  // C2-5/C3-3: resolve the replaced entry by ORIGINAL id when known
  // (rename-aware). C3-3: a supplied originalId with NO matching entry
  // is a STALE form (the entry was deleted on disk since open) — REFUSE;
  // never fall back to the candidate-id entry (which would overwrite a
  // different model) and never insert silently. Without originalId, the
  // candidate id identifies the entry (legacy INSERT/no-open-id path).
  let replacedIdx = -1;
  if (args.originalId !== undefined) {
    replacedIdx = rawEntries.findIndex((m) => m.id === args.originalId);
    if (replacedIdx < 0) {
      throw new Error(
        "models-setup: the model this form was opened against no longer exists — reopen /models-setup",
      );
    }
  } else {
    replacedIdx = rawEntries.findIndex((m) => m.id === cand.id);
  }
  const existingRawEntry = replacedIdx >= 0 ? rawEntries[replacedIdx]! : undefined;

  // C2-5(c): a rename onto an id ANOTHER entry already owns is refused —
  // replacing originalId's entry must never silently overwrite the other.
  if (args.originalId !== undefined && cand.id !== args.originalId) {
    const clashIdx = rawEntries.findIndex((m) => m.id === cand.id);
    if (clashIdx >= 0 && clashIdx !== replacedIdx) {
      throw new Error(
        "models-setup: cannot save under that id — another model already uses id (pick a different id)",
      );
    }
  }

  // (d) masked-preserve from the RAW parse of the ORIGINAL entry (strict
  // load may fail on it, e.g. blank baseUrl) — C2-5: read it from the
  // entry being replaced, not the candidate-id entry.
  if (args.maskedKey) {
    const k = existingRawEntry?.apiKey;
    if (typeof k === "string" && k !== "") cand.apiKey = k; else delete cand.apiKey;
  }
  // (e) C2-7 + C3-4: inherit ONLY uneditable fields (headers, compat).
  // A field ABSENT on the replaced entry is skipped; a field PRESENT but
  // INVALID refuses the save with the loader's message (C3-4: silently
  // dropping it destroyed that config — the old C2-6 per-field drop).
  // Fields the CANDIDATE itself supplied are covered by the final core
  // check below (candidate validation path), never by this refusal.
  // Editable optionals (auth/temperature/compactionReserve) follow the
  // candidate exactly — blank = omitted.
  if (existingRawEntry !== undefined) {
    for (const k of ["headers", "compat"] as const) {
      if ((cand as unknown as Record<string, unknown>)[k] !== undefined) continue;
      const inherited = existingRawEntry[k];
      if (inherited === undefined) continue;
      (cand as unknown as Record<string, unknown>)[k] = inherited as never;
      try { validateModelForSave(cand); }
      catch (err) {
        throw new Error(
          `models-setup: existing "${k}" is invalid (${sanitizeLoaderError(err)}) — fix models.json or remove the field, then retry`,
        );
      }
    }
  }
  // The candidate core must validate (the form already validated it; this
  // re-check covers the apiKey attach + inheritance above).
  try { validateModelForSave(cand); }
  catch { throw new Error("models-setup: candidate failed validation after merge"); }

  // C2-2: unrelated entries round-trip RAW untouched (valid AND invalid);
  // INSERT appends the validated candidate. C7-1: on REPLACE, start from a
  // shallow copy of the existing raw entry, then overlay the candidate's
  // KNOWN fields — candidate-absent known fields are deleted from the copy
  // (blank=omit), unknown entry keys survive untouched.
  const out: unknown[] = rawEntries.slice();
  if (replacedIdx >= 0) {
    const mergedEntry: Record<string, unknown> = { ...existingRawEntry };
    const candRec = cand as unknown as Record<string, unknown>;
    for (const k of KNOWN_MODEL_FIELDS) {
      if (candRec[k] !== undefined) mergedEntry[k] = candRec[k];
      else delete mergedEntry[k];
    }
    out[replacedIdx] = mergedEntry;
  } else out.push(cand);
  // C7-1 ROOT: preserve every unknown top-level property verbatim; the
  // merge's `default`/`models` override. (The loader ignores extras —
  // strictValidateMerged only needs to not-throw; preservation is on disk.)
  // C8-2: null-prototype collection — an ordinary `rootExtras[k] = …`
  // assignment of "__proto__" hits the Object.prototype setter and the
  // key VANISHES (no own property, no JSON output). A null-proto object
  // has no setter, so the key is a real own property and spreads /
  // JSON.stringifies like any other (F-C8-2).
  const rootExtras: Record<string, unknown> = Object.create(null);
  for (const k of Object.keys(root)) {
    if (k !== "default" && k !== "models") rootExtras[k] = root[k];
  }
  return { ...rootExtras, default: cand.id, models: out as ModelConfig[] };
}

/**
 * C2-3 — strict pre-write validation of the FULL merged catalog, exactly
 * as the loader would see it on restart: serialize with the same JSON
 * shape the atomic writer uses (2-space indent + trailing newline) and
 * run `parseModelsFile` over it. Preserved RAW entries that the loader
 * rejects (e.g. an unrelated entry with a blank baseUrl, or one carrying
 * a non-boolean `compat.promptCaching`) therefore REFUSE the save here —
 * before anything is written and before `degraded` is cleared — instead
 * of silently persisting a catalog that fails to load on restart.
 * Pure: no I/O. Returns the parsed file on success; throws the loader's
 * own message on failure.
 */
export function strictValidateMerged(merged: ModelsFile): ModelsFile {
  return parseModelsFile(JSON.stringify(merged, null, 2) + "\n");
}

/**
 * C2-1 — read the existing catalog for the merge. Distinguishes a MISSING
 * file (ENOENT → `undefined`, the merge's fresh-catalog semantics) from
 * any other read error (EACCES, EISDIR, …): an unreadable-but-existing
 * catalog must NEVER be treated as absent — overwriting it would destroy
 * the user's models. On a non-ENOENT error this throws an Error whose
 * message names the path and the underlying failure; the caller restores
 * the form and writes nothing. `readFn` is injectable for tests.
 */
export function readExistingForSave(
  path: string,
  readFn: (p: string) => string = (p) => readFileSync(p, "utf8"),
): string | undefined {
  try {
    return readFn(path);
  } catch (err) {
    const code = (err as { code?: unknown } | null)?.code;
    if (code === "ENOENT") return undefined;
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`could not read ${path}: ${msg}`);
  }
}

/**
 * C7-2 + C8-1 — like `readExistingForSave`, but ALSO captures the target's
 * stat fingerprint so the bytes and the fingerprint describe the SAME
 * file object.
 *
 * C7-2 read the bytes by path and then statted by path: a concurrent
 * atomic replacement (write-temp+rename — the standard editor/tre.
 * pattern) landing between the two calls paired OLD bytes with the NEW
 * file's fingerprint, and the writer's pre-rename re-stat then PASSED
 * against the new file — our rename silently overwrote the concurrent
 * catalog (torn fingerprint).
 *
 * C8-1 fd protocol (per attempt, ≤3): open the target ONCE (`openSync`
 * "r") → `fstatSync(fd)` → fingerprint (from the FD, never the path) →
 * read all bytes THROUGH THE SAME fd → verify the PATH still identifies
 * the same file object (`statSync(path)` dev/ino === fstat dev/ino). A
 * replacement between open and verify moves the path to a new inode:
 * the verify mismatches and the WHOLE sequence retries against the
 * current file — so the returned bytes and fingerprint always describe
 * one file. If the path never stabilizes within the attempt bound, the
 * read refuses with the stale-target error (the writer's message) and
 * nothing is written. Seam fns (open/fstat/read/stat, path-based and
 * fd-based alike) are injectable for tests; the defaults are the real
 * fs calls.
 *
 * ENOENT semantics preserved (missing → undefined bytes + null
 * fingerprint; an existence race — ENOENT at verify, success at open —
 * is one more unstable attempt). Non-ENOENT errors refuse as before
 * (named-path error). The fd is closed on every path.
 *
 * Remaining window, stated exactly: between the PATH VERIFY here and the
 * writer's rename, across the whole save, another writer may still
 * replace the target — the C7-2 pre-rename re-stat detects any change
 * since this verified read (compared against this fingerprint) whenever
 * it lands before that re-stat. The invariant this fixes is "changed
 * since our verified read", not a proof against an adversarial same-user
 * racer in the final re-stat→rename instant (models.ts writer comment).
 */
export function readExistingForSaveWithStat(
  path: string,
  seams: {
    openFn?: (p: string) => number;
    fstatFn?: (fd: number) => StatFingerprint;
    readFdFn?: (fd: number) => string | Buffer;
    statFn?: (p: string) => StatFingerprint | null;
    closeFn?: (fd: number) => void;
  } = {},
): { raw: string | undefined; rawBytes: Buffer | undefined; stat: StatFingerprint | null } {
  const openFn = seams.openFn ?? ((p: string) => openSync(p, "r"));
  const fstatFn = seams.fstatFn ?? ((fd: number) => {
    const s = fstatSync(fd);
    return { dev: s.dev, ino: s.ino, size: s.size, mtimeMs: s.mtimeMs };
  });
  const readFdFn = seams.readFdFn ?? ((fd: number) => readFileSync(fd));
  const statFn = seams.statFn ?? ((p: string) => statTarget(p));
  const closeFn = seams.closeFn ?? ((fd: number) => closeSync(fd));
  const stale = () =>
    new Error("models-setup: models.json changed on disk during save — reopen /models-setup");
  for (let attempt = 0; attempt < 3; attempt++) {
    let fd: number;
    try {
      fd = openFn(path);
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code;
      if (code === "ENOENT") {
        // Missing at open. Confirm with a path stat: still null →
        // genuinely missing (fresh-catalog semantics; the writer's
        // expectedStat=null gate refuses if a file appears before our
        // rename). Present → the file appeared between open and stat
        // (existence race): retry the whole sequence against it.
        let now: StatFingerprint | null;
        try { now = statFn(path); } catch (serr) {
          const smsg = serr instanceof Error ? serr.message : String(serr);
          throw new Error(`could not read ${path}: ${smsg}`);
        }
        if (now === null) return { raw: undefined, rawBytes: undefined, stat: null };
        continue;
      }
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`could not read ${path}: ${msg}`);
    }
    try {
      // C13-7: fingerprint the fd BEFORE the read AND again AFTER it —
      // an IN-PLACE rewrite (same inode, different bytes) during the
      // read yields torn bytes unless the pre/post fstats differ. The
      // PATH verify compares the FULL path stat (dev/ino/size/mtimeMs),
      // not just dev/ino. Any mismatch retries the bounded loop.
      const fp = fstatFn(fd);
      const rawVal = readFdFn(fd);
      const fpAfter = fstatFn(fd);
      const rawBytes = Buffer.isBuffer(rawVal) ? rawVal : Buffer.from(String(rawVal), "utf8");
      const now = statFn(path);
      if (now !== null && sameStatFingerprint(fp, fpAfter) && sameStatFingerprint(fp, now)) {
        return { raw: rawBytes.toString("utf8"), rawBytes, stat: fp };
      }
      // Path moved/vanished, or the fd's file changed in-place during
      // the read: the bytes may not describe one version — retry whole.
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code;
      if (code === "ENOENT") continue; // vanished mid-read/stat: unstable
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`could not read ${path}: ${msg}`);
    } finally {
      try { closeFn(fd); } catch { /* best-effort */ }
    }
  }
  throw stale();
}

/**
 * C3-7 — degraded-session episode guard (docs/24 §2.7: "A degraded
 * interactive session must never be usable as an episode worker (the
 * placeholder model is not a real endpoint)"). Pure predicate, exported
 * for the truth-table pin: returns the refusal text when a worker-launch
 * action must be refused, else null. Wire at EVERY action that spawns/
 * scaffolds a worker (`start` — before ANY artifact creation or
 * supervisor spawn — and `launch`); `bind`/`stop`/`steer` create no
 * worker and are deliberately NOT guarded here (a stale `steer` append
 * to a bound episode that never launched is a harmless orphan file, and
 * `stop` must stay available).
 */
export function episodeStartRefusal(degraded: boolean): string | null {
  return degraded
    ? "episode: start refused — no model configured (degraded session; run /models-setup first)"
    : null;
}

/**
 * C3-6 — byte-compare predicate for the write->reload verification: the
 * post-write on-disk content must equal the exact body the atomic writer
 * wrote. Pure, exported for the helper-level pin.
 */
export function verifyWrittenBytes(onDisk: string, writtenBody: string): boolean {
  return onDisk === writtenBody;
}

/**
 * C3-5+C4-4 — which catalog entry the /models-setup form opens against.
 * The form must edit the LIVE active model (`--model` / `/models`
 * switch), NOT the catalog default (`readActiveModelLenient`'s pick).
 * `rawEntries` are the on-disk catalog's raw `models[]` entries (parsed
 * leniently by the caller from the raw file text — a strict-invalid entry,
 * e.g. blank baseUrl, is still prefillable). Resolution is DEGRADED-GATED
 * (C4-4): `degraded=true` (the placeholder boot) keeps the old chain —
 * active, else the catalog default `fallbackDefaultId`, else the first
 * entry, else undefined (empty form). `degraded=false` resolves the
 * ACTIVE entry ONLY: a configured live model removed from disk
 * mid-session must never silently open against the default/first entry
 * (saving would then edit THAT model) — instead the result carries
 * `missingActiveId`, the distinct refusal signal the caller surfaces as
 * an opener error and opens NOTHING. A blank active id or an empty
 * catalog yields `{entry: undefined}` with no signal (nothing to
 * mis-edit; the caller falls through). Pure: no I/O. Truth-table pin in
 * test/models-setup.test.ts (F-C3-5 updated + F-C4-4).
 *
 * NOTE (disk vs memory): the caller raw-reads the FILE, deliberately —
 * the in-memory `liveModelsFile` may diverge from disk if the user
 * edited models.json externally mid-session, and the entry the form
 * edits (and later replaces by originalId) must be the one ON DISK.
 */
export function prefillEntryForActive(
  rawEntries: readonly Record<string, unknown>[],
  activeId: string,
  fallbackDefaultId: string | undefined,
  degraded: boolean,
): { entry: Record<string, unknown> | undefined; missingActiveId?: string } {
  const byId = (id: string | undefined): Record<string, unknown> | undefined =>
    id !== undefined && id !== "" ? rawEntries.find((m) => m.id === id) : undefined;
  const active = byId(activeId);
  if (active !== undefined) return { entry: active };
  if (degraded) {
    // Degraded placeholder: the live "model" is `<not configured>`,
    // which matches nothing — open against the catalog default (the
    // first entry when no default resolves). `entry` may still be
    // undefined (empty catalog -> empty form).
    return { entry: byId(fallbackDefaultId) ?? rawEntries[0] };
  }
  // Configured session: the live model was removed from disk
  // mid-session (or the active id never matched). NEVER silently open
  // another entry — saving would edit THAT model. A blank/placeholder
  // active id carries nothing to refuse on (empty form; the caller
  // falls through to the lenient read). An empty catalog has no entry
  // to mis-edit either.
  if (activeId !== "" && rawEntries.length > 0) return { entry: undefined, missingActiveId: activeId };
  return { entry: undefined };
}

/**
 * C4-4 + C14-1 — the opener error text for the prefill refusal above
 * (the form must open NOTHING; the caller surfaces this as an item).
 * Pure, exported for the helper-level pin. C14-1: the active id is
 * NEVER interpolated (file-derived — see the redaction rule above
 * `sha256Hex`); only the launch-config path is named. `activeId`
 * kept for signature stability (callers/tests); deliberately unused.
 */
export function prefillRefusalText(activeId: string, modelsPath: string): string {
  void activeId;
  return `models-setup: the active model is not in ${modelsPath} (removed externally?) — reopen after fixing the catalog`;
}

export async function runTui(opts: TuiRunOptions): Promise<number> {
  // D15: static labels for the /display-bottom fields (cwd, session).
  const info: Record<string, string> = { cwd: opts.cwd ?? process.cwd() };
  if (opts.sessionPath !== undefined) info.session = opts.sessionPath;
  // The model's window + output cap seed the `context` bottom field
  // (used/window/% — the compaction trigger's own numbers).
  // C32: the bottom selection is restored from the persisted TUI config
  // (~/.tre/tui.json) — a missing/corrupt file silently yields the default
  // (empty selection), so a first launch behaves exactly as before.
  const tuiConfig = loadTuiConfig();
  // The `subtasks` field is ON by default (like `workers` — a live
  // workstream indicator the user did not explicitly turn off). The seed
  // decision lives in resolveBottomFields (tui-config.ts, pure + unit-
  // tested): it seeds `["subtasks"]` only on a TRUE first launch (no config
  // file), honors an explicit `bottomSet` decision verbatim (including an
  // explicit off), and — critically — honors a PRE-UPGRADE config (file
  // present, no marker) verbatim so the upgrade never clobbers the user's
  // saved layout.
  const bottomFields = resolveBottomFields(tuiConfig, existsSync(tuiConfigPath()));
  // The marker's live value — flipped to true on the first /display-bottom
  // (any selection, including off) and persisted with the selection.
  let tuiConfigBottomSet = tuiConfig.bottomSet;
  // The bottomFields picker's open-time baseline (the selection it opened
  // with): captured when the picker transitions null→open, used by the
  // esc-close to restore (discarding the live space-toggles) and by the
  // enter-confirm to decide whether the applied selection changed (persist
  // only on a real change). null when the picker is closed.
  let bottomPickerBaseline: string[] | null = null;
  // The system prompt is the fixed floor of every turn's context — estimate
  // its size (chars/4, the loop's estimator) so the `context` field can show
  // where the tokens come from (system prompt vs the message history).
  const systemPromptTokens = Math.ceil((opts.systemPrompt ?? "").length / 4);
  // docs/07 §7 F2: the prompt's VARIABLE sections (project-context files,
  // skills index) — char counts measured once at build time by the driver,
  // converted to tokens with the SAME chars/4 estimate as systemPromptTokens
  // so the split's parts live on the same scale as the `sys` total. Seeded
  // once, like systemPromptTokens (NOT re-measured on a /models switch).
  const systemPromptSectionTokens = {
    ctx: Math.ceil((opts.systemPromptSections?.ctx ?? 0) / 4),
    skills: Math.ceil((opts.systemPromptSections?.skills ?? 0) / 4),
  };
  // C34: the ACTIVE model + system prompt are MUTABLE — `/models <id>`
  // re-resolves the full ModelConfig by id and rebuilds the prompt, so the
  // next run uses the new model. `opts.model`/`opts.systemPrompt` are the
  // startup values; `model`/`systemPrompt` are the live ones runPrompt reads.
  let model: ModelConfig = opts.model;
  let systemPrompt: string = opts.systemPrompt;
  // Step B2: the bound episode is MUTABLE — `/episode bind`/`start` rebind
  // in-TUI (no relaunch, no --episode flag needed). Every episode surface
  // reads this, never opts.episodeId (the startup value only seeds it).
  let boundEpisodeId: string | undefined = opts.episodeId;
  let episodeMintSeq = 0;
  // Step B2: a scaffold-in-flight guard — `createEpisodeLayout` is async,
  // so two rapid `/episode start` commands could interleave (double
  // scaffold, double mint, or launch racing the prompt write). Synchronous
  // set before the await; cleared on ANY settle.
  let episodeStartInFlight = false;
  // The light catalog the TUI renders (/models list) — id + the fields the
  // context field uses. The full ModelConfigs stay in the LIVE modelsFile
  // below (mutable: a /models-setup save rebuilds it — docs/24 §2.5).
  const toCatalog = (f: ModelsFile | undefined): ModelOption[] => (f?.models ?? []).map((m) => ({
    id: m.id,
    provider: m.provider,
    contextWindow: m.contextWindow,
    maxTokens: m.maxTokens,
    compactionReserve: m.compactionReserve,
  }));
  let liveModelsFile: ModelsFile | undefined = opts.modelsFile;
  let state: TuiState = makeInitialState(
    model.id,
    info,
    model.contextWindow,
    model.maxTokens,
    bottomFields,
    systemPromptTokens,
    toCatalog(liveModelsFile),
    systemPromptSectionTokens,
    // Preserve `undefined` (unset → TUI defaults to DEFAULT_COMPACTION_RESERVE);
    // a legitimate 0 must NOT be mapped to "unset" here.
    model.compactionReserve,
    // docs/24 §2.1: degraded boot seeds the turn guard (default false).
    opts.degraded === true,
  );
  state = { ...state, modelUsage: opts.historicalModelUsage ?? {} };
  // OpenRouter pricing for the /models picker + list (model-prices.ts):
  // resolved in the BACKGROUND — a fresh TTL cache (24h) is served without a
  // network round-trip, otherwise one GET refreshes the cache file (so the
  // cache "updates every time tre. runs"). Fail-open: on any failure the
  // last fresh cache (or nothing) is used, so the picker renders exactly as
  // before. The resolved map lands in state.modelPrices via setStateNow
  // (a no-op repaint when the map is empty — e.g. no OpenRouter catalog).
  const pricesAbort = new AbortController();
  void resolveModelPrices({ file: priceCachePath(opts.home ?? homedir()), signal: pricesAbort.signal })
    .then((prices) => {
      if (pricesAbort.signal.aborted || !mounted) return;
      setStateNow({ ...state, modelPrices: prices });
    })
    .catch(() => undefined); // fail-open: prices are decoration, never a blocker
  // The startup behavior-settings summary — a single multi-line INFO item
  // (the ℹ gutter + dim text, wrapped at width−2) so the user sees the
  // current approval/sandbox behavior and the optional flags before the
  // first prompt. It scrolls away with the rest of the history.
  if (opts.startupInfo !== undefined && opts.startupInfo !== "") {
    state = { ...state, items: [startupInfoItem(opts.startupInfo)] };
  }
  // docs/24 §2.1/§2.3 — the degraded banner: an ERROR-style item (red ⚠,
  // not the ℹ startup block) stating no model is configured and pointing
  // at `/models-setup` (wave 2 adds the command; the banner points at it
  // now). Appended after any startup-info item so it stays visible at the
  // seeded bottom; the turn guard refuses prompts with the same text.
  if (opts.degraded === true) {
    state = {
      ...state,
      items: [
        ...state.items,
        {
          kind: "error" as const,
          text: `no model configured — configure an endpoint with /models-setup${opts.modelsPath !== undefined ? ` (writes ${opts.modelsPath})` : ""}; prompts are refused while degraded so the placeholder model never reaches the wire.`,
        },
      ],
    };
  }
  let context: AgentMessage[] = opts.context;
  // A1: session-lifetime calibrated chars-per-token (runTurn refines it
  // from each assistant usage; carried across turns like `context`).
  let cpt = 4;
  let exitCode = 0;
  let controller = new AbortController();
  // F4: timestamp of the last SIGINT/ctrl+c while busy — a second interrupt
  // within SIGINT_GRACE_MS force-exits (a hung run that ignores the abort
  // would otherwise trap the user). Reset when a run settles (runPrompt).
  let lastInt = 0;
  const SIGINT_GRACE_MS = 2000;
  let mounted = true;
  let app: ReturnType<typeof render>;
  // Steering: guidance typed while a run is in flight. The loop drains it
  // before each LLM call; runPrompt replaces it with a fresh queue per run,
  // so leftovers from an aborted run are discarded (never delivered later).
  let steerQueue: SteeringQueue = { push: () => {}, drain: () => [] };

  // ── Telegram (15s poller) ────────────────────────────────────────────────
  // While the TUI is open, poll the bot every 15s. A poll is a non-blocking
  // HTTPS GET to the Telegram Bot API (the LLM endpoint is NOT involved);
  // the LLM is only spent when a real message arrives and a turn runs to
  // answer it. Incoming messages become prompts (idle → new run, busy →
  // steer into the running loop); the run's final text is replied via the
  // bot. The poller is inert until setup is done (~/.tre/telegram.json).
  const telegram = makeTelegramBridge(opts.cwd ?? process.cwd(), homedir());
  let telegramTimer: NodeJS.Timeout | undefined;
  // A poll that outlives the 15s cadence (slow Telegram, a 429 sleep) must
  // not overlap the next tick — overlapping polls can both read the same
  // offset file and double-consume updates. The tick self-reschedules
  // (setTimeout, not setInterval) and skips if the previous one is in flight.
  let telegramTickInFlight = false;
  // Routed through setState (not a bare `state =`) so the Ink app re-renders —
  // a bare mutation would update the state var but never repaint the frame.
  // setState is declared below but initialized before any of these are CALLED.
  const telegramInfo = (text: string): void => {
    setStateNow({ ...state, items: [...state.items, { kind: "info", text }] });
  };
  // Extract the final assistant text from a run's context (the reply that
  // goes back to the bot). Empty when the run produced no text (e.g. it
  // ended on a tool call or an error) — the caller then sends a fallback.
  const finalAssistantText = (ctx: AgentMessage[]): string => {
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
  };
  const telegramTick = async (): Promise<void> => {
    // A previous poll is still in flight (it outlived the 15s cadence) —
    // skip; the in-flight tick reschedules the next one when it finishes.
    if (telegramTickInFlight) return;
    telegramTickInFlight = true;
    try {
      // D25: do NOT skip the tick while a run is in flight — the poll runs
      // either way, and the post-await busy re-check below decides: busy →
      // steer the batch into the running loop; idle → start a new run.
      let msgs: [string, string, string][] | null;
      try {
        msgs = await telegram.poll();
      } catch (err) {
        telegramInfo(`telegram poll error: ${String(err)}`);
        return; // retry on the next tick
      }
      if (msgs === null) return;
      // M6: the poll was in flight when stopTelegram() ran — a stop happened
      // during the await; do not act on these messages (no steer/run/reply).
      if (telegramStopped) return;
      // A /restart is in flight (the MCP teardown await is live, before
      // spawnSync freezes the loop). Do NOT steer into the (already-aborted)
      // run or start a fresh one against MCP servers that are closing — the
      // poll's await can land in that window. The messages are dropped (the
      // user is mid-restart); a re-send after the restart is the recovery.
      if (restartInFlight || restartFailed) return;
      // docs/24 §2.3 — degraded turn guard (Telegram path): while degraded,
      // the placeholder model must never be called. C2-10: the poll above
      // ALREADY CONSUMED these messages (poll advances the helper's offset
      // destructively — there is no peek), so they will NOT survive in the
      // bot's buffer for a later session. Instead of silently eating them,
      // reply to the bot with the refusal via the SAME send path the idle
      // branch uses (`telegram.send`), surface the refusal locally as an
      // ERROR item, and stop: no run starts, no steer is queued. Checked
      // on the LIVE state (post-await), like busy.
      if (state.degraded === true) {
        setStateNow({
          ...state,
          items: [...state.items, { kind: "error" as const, text: DEGRADED_REFUSAL }],
        });
        if (!telegramStopped) {
          try {
            await telegram.send(DEGRADED_REFUSAL, { force: true });
            telegramInfo("telegram: degraded refusal sent via the bot");
          } catch (err) {
            telegramInfo(`telegram degraded-refusal send error: ${String(err)}`);
          }
        }
        return;
      }
      // Re-check after the await: a run may be in flight either because it
      // was already running when the tick fired (D25: the tick no longer
      // early-returns on busy, so mid-turn messages are picked up here) or
      // because a user prompt started one while the poll was in flight.
      if (state.busy) {
        // Steer every message into the ACTIVE running loop (the queue that
        // runPrompt installed — it is drained before the next LLM call). No
        // reply is sent here: the running run's final text answers the user's
        // prompt. Empty batch → null (a no-op: no steer, no items, no info
        // line). One atomic state update (prompts + info line together).
        const next = steerTelegramBusy(state, msgs, steerQueue);
        if (next === null) return;
        setStateNow(next);
        return;
      }
      // Idle — fold the whole batch into ONE prompt (a single run answers all
      // of them, and one reply goes back to the bot). Folding avoids the
      // stale-queue trap: runPrompt installs a FRESH steering queue, so extra
      // messages pushed before the run would be lost. Set busy NOW (the
      // runPrompt→agent_start gap is async — the session append happens before
      // the first event, and busy is only flipped by agent_start) so a
      // concurrent user submit can't start a second runTurn on the same
      // context — exactly why submitInput sets busy eagerly. Follow the
      // bottom, as a fresh run does.
      // M6: a stop during the poll must not start a new run after quit/unmount.
      if (telegramStopped) return;
      const prompt = msgs.map(([, sender, text]) => `[telegram from ${sender}] ${text}`).join("\n");
      setStateNow({ ...state, busy: true, viewTop: null, items: [...state.items, { kind: "user", text: prompt }] });
      void (async () => {
        try {
          // runPrompt returns the run's resulting context, or null when the
          // run errored (the net case) — never read the shared `context` var
          // here, which would hold the PREVIOUS run's text on error.
          const resultCtx = await runPrompt(prompt);
          if (resultCtx === null) {
            telegramInfo("telegram: run errored — no reply sent");
            return;
          }
          const reply = finalAssistantText(resultCtx);
          // M6: the run settled after a stop — never send a reply post-quit.
          if (telegramStopped) return;
          await telegram.send(
            reply !== "" ? reply : "I received your message but produced no reply this turn.",
          );
          telegramInfo("telegram: replied via the bot");
        } catch (err) {
          telegramInfo(`telegram reply error: ${String(err)}`);
        }
      })();
    } finally {
      telegramTickInFlight = false;
    }
  };

  // ── state + render ───────────────────────────────────────────────────────
  //
  // Only high-frequency stream taps use coalesced paints. Interactive and
  // lifecycle updates bypass the window so their feedback is immediate.
  const coalescer = makeRenderCoalescer({
    paint: () => {
      if (mounted) app.rerender(React.createElement(App, { state, mouseEnabled, ...handlers }));
    },
  });
  const stateUpdates = makeStateUpdateRouter<TuiState>({
    getState: () => state,
    setState: (s) => { state = s; },
    schedule: () => { if (mounted) coalescer.schedule(); },
    paintNow: () => { if (mounted) coalescer.paintNow(); },
  });
  const setState = stateUpdates.stream;
  const setStateNow = stateUpdates.interactive;
  const resizeHandler = makeResizeHandler({
    stream: process.stdout,
    getState: () => state,
    setStateNow,
  });
  resizeHandler.attach();
  const mouseGate = makeMouseGate({ getState: () => state, setStateNow });
  const quit = (code: number): void => {
    resizeHandler.detach();
    exitCode = code;
    mounted = false;
    coalescer.cancel(); // a pending deferred paint must not fire post-unmount
    pricesAbort.abort(); // a quit mid-pricing-fetch must not outlive the app
    app.unmount();
  };

  // Step D: quit must reap the episode supervisor BEFORE the process
  // exits (an orphaned supervisor holds the episode lease and wedges
  // relaunches). The first quit request starts the reap (marker +
  // SIGTERM/SIGKILL grace, bounded); unmount/exit waits for it.
  let episodeReapInFlight = false;
  const quitWithEpisodeReap = (code: number): void => {
    if (episodeReapInFlight) return;
    if (episodeController.snapshot.kind === "idle" || episodeController.snapshot.kind === "exited") {
      quit(code);
      return;
    }
    episodeReapInFlight = true;
    if (boundEpisodeId !== undefined) {
      try { episodeController.requestStop(opts.episodesRoot ?? join(homedir(), ".tre", "episodes"), boundEpisodeId); } catch { /* reap escalates anyway */ }
    }
    void episodeController.reap().then((reaped) => {
      // disc1 m1: an unproven reap is disclosed, never silent —
      // exit still proceeds (bounded), but the lease may be held
      // by a dead-pid file the next launch's takeover recovers.
      if (!reaped) {
        try { process.stderr.write("episode: supervisor reap unproven on quit (child may hold the episode lease; next launch recovers via dead-pid takeover)\n"); } catch { /* stderr gone */ }
      }
      quit(code);
    }).catch(() => quit(code));
  };
  // disc1 M1: signal/force exits must reap first (bounded): kick
  // the reap, then exit when it settles or after a hard cap.
  const forceExitWithEpisodeReap = (code: number): void => {
    if (episodeController.snapshot.kind === "idle" || episodeController.snapshot.kind === "exited") {
      process.exit(code);
    }
    let exited = false;
    const finish = (): void => { if (!exited) { exited = true; process.exit(code); } };
    void episodeController.reap().then(finish).catch(finish);
    setTimeout(finish, 8000).unref?.();
  };

  /**
   * /restart — re-exec the same argv as a child that inherits the TTY,
   * BLOCKING until that child exits (spawnSync, no `detached`). The child
   * resumes the session file automatically (append-only log; resume =
   * replay) — nothing is re-sent.
   *
   * Why blocking + no detached (the earlier `detached:true` + `unref` +
   * immediate-exit version was broken): `detached` calls setsid(), so the
   * child becomes the leader of a NEW session — a grandchild of the shell
   * that is NOT the terminal's foreground process group. The moment the
   * parent exited, the shell (the tty's session leader) reclaimed the
   * terminal as its own foreground group, and the child could no longer read
   * keyboard input (SIGTTIN): the TUI came up but looked dead. By keeping
   * the parent ALIVE while the child runs (spawnSync blocks), the child stays
   * in the parent's process group — the tty's foreground group — for its
   * whole lifetime, and the shell never reclaims the tty. When the child
   * exits, the parent unmounts + exits with the child's status, and the shell
   * shows its prompt — indistinguishable from the user having typed `tre.`
   * again. The parent's Ink app stays mounted during the block, but its event
   * loop is frozen (spawnSync), so it neither re-renders nor steals input.
   */
  // Re-entry guard for /restart: set SYNCHRONOUSLY (before the first await)
  // so a second /restart during the teardown window is ignored — the event
  // loop is still live during the teardown await (before spawnSync freezes
  // it), so input can race it.
  let restartInFlight = false;
  // Set when the MCP teardown could NOT confirm every server exited. The
  // restart is aborted, but the app stays alive: /quit must still work and
  // /restart may retry the teardown. New runs are refused (they would start
  // against servers whose state is unknown). Cleared only by a successful
  // teardown.
  let restartFailed = false;
  const restartTui = async (): Promise<void> => {
    // Step B2: the relaunch argv must carry the CURRENT episode binding
    // (a `/episode bind`/`start` rebind is in-memory only — the inherited
    // argv predates it). Strip any inherited --episode/--episodes-root
    // pair and append the live ones so the replacement TUI rebinds.
    const baseArgs = (opts.restartArgs ?? []).filter((a, i, arr) => {
      if (a === "--episode" || a === "--episodes-root") return false;
      const prev = arr[i - 1];
      if (prev === "--episode" || prev === "--episodes-root") return false;
      return true;
    });
    if (boundEpisodeId !== undefined) baseArgs.push("--episode", boundEpisodeId);
    if (opts.episodesRoot !== undefined) baseArgs.push("--episodes-root", opts.episodesRoot);
    const spec = restartCommand(baseArgs, process.env);
    if (spec === null) {
      setStateNow({ ...state, items: [...state.items, { kind: "info", text: "restart: no relaunch argv available — quit and run tre. again" }] });
      return;
    }
    if (restartInFlight) return; // a restart is already in flight (teardown or spawnSync)
    restartInFlight = true;
    // (A prior failed teardown is retried here — restartFailed is cleared
    // only when the retry actually confirms the servers are gone.)
    // DRAIN the active turn BEFORE tearing down MCP: the busy /restart path
    // aborted the run (a signal, not completion) — the aborted run still has
    // async tool-result/session/event work to finish (persisting its final
    // result/abort state). If we tore down + spawned the replacement before
    // that settled, spawnSync would freeze the parent mid-flight and the
    // replacement would replay the session before the parent recorded its
    // tail (the cycle-2 finding). Bounded: a run that ignores the abort must
    // not block the restart forever (the force-exit Ctrl+C is the escape).
    // Ordering (drain → teardown → spawn) lives in runRestartSequence so it
    // is unit-tested; this closure maps each outcome to UI state and flags.
    const outcome = await runRestartSequence({
      activeTurn: () => activeWork.current()?.promise ?? null,
      drainTimeoutMs: 5000,
      abortTurn: () => (activeWork.current()?.abort ?? controller).abort(),
      // Step D: reap the episode supervisor FIRST (marker + TERM/KILL
      // grace) — it must never outlive into the replacement TUI holding
      // the episode lease. Unproven reap aborts the restart (no spawn).
      teardown: async () => {
        if (boundEpisodeId !== undefined) {
          try { episodeController.requestStop(opts.episodesRoot ?? join(homedir(), ".tre", "episodes"), boundEpisodeId); } catch { /* reap escalates below */ }
        }
        const reaped = await episodeController.reap();
        if (!reaped) throw new Error("episode supervisor did not exit (orphan risk) — restart aborted; quit to retry");
        if (opts.teardownMcp) await opts.teardownMcp();
      },
      isMounted: () => mounted,
      spawn: () => {
        // The child (the new tre.) owns the terminal and handles its own
        // SIGINT, so drop the parent's handler for the duration.
        process.off("SIGINT", onSigint);
        const result = spawnSync(spec.execPath, spec.args, {
          stdio: "inherit",
          env: spec.env,
        });
        quit(result.error ? 1 : (result.status ?? 0));
      },
    });
    if (outcome.kind === "drain-timeout") {
      restartInFlight = false;
      setStateNow({
        ...state,
        items: [
          ...state.items,
          { kind: "error", text: "restart aborted: the running turn did not settle within 5s after abort — press Ctrl+C twice to force-exit" },
        ],
      });
      return;
    }
    if (outcome.kind === "teardown-failed") {
      // UNCONFIRMED termination: a process group survived the SIGKILL bound.
      // No replacement; the exit backstop reaps stragglers when this exits.
      restartInFlight = false;
      restartFailed = true;
      setStateNow(restartTeardownAborted(state, outcome.error));
      return;
    }
    restartFailed = false;
    if (outcome.kind === "unmounted") {
      // Quit during the teardown window: the process is already exiting.
      return;
    }
    // outcome.kind === "spawned": spawn() already quit() with the child's status.
  };

  const runPromptCore = async (prompt: string): Promise<AgentMessage[] | null> => {
    controller = new AbortController();
    // One steering queue per run — a closure over a plain array (the
    // contract is push/drain; the loop drains, onSubmit pushes).
    // P3a: items may be plain strings (typed lines) or envelopes (telegram
    // driver); the loop normalizes each at drain time.
    const steerState: { q: (string | SteerEntry)[] } = { q: [] };
    steerQueue = opts.makeSteerQueue
      ? opts.makeSteerQueue()
      : {
          push: (t) => steerState.q.push(t),
          drain: () => {
            const out = steerState.q;
            steerState.q = [];
            return out;
          },
        };
    try {
      const result = await runTurn({
        model,
        systemPrompt,
        tools: opts.tools,
        streamFn: opts.streamFn,
        controller,
        context,
        session: opts.session,
        prompt,
        sinks: NULL_SINKS,
        maxTurns: opts.maxTurns,
        maxContinuations: opts.maxContinuations,
        executeToolCall: executor,
        entryIds: opts.entryIds,
        noCompact: opts.noCompact,
        compactKeepTokens: opts.compactKeepTokens,
        charsPerToken: cpt,
        steeringQueue: steerQueue,
        tap: (ev) => {
          // The elapsed clock follows the run's own events: armed on
          // agent_start, stopped on agent_end (see the timer above).
          if (ev.type === "agent_start") {
            onAgentStart();
            // Audit F1: reconcile the subtasks display the moment a run
            // starts — a deadline that elapsed while idle (or a list
            // first observed while this run was already busy) must not
            // stay on screen until the next 5s tick just because the
            // flag hadn't flipped yet. The tick runs on the PRE-event
            // state (busy still false → not armed), so the new run can
            // never exempt the previous workstream.
            subtasksTick();
          } else if (ev.type === "agent_end") onAgentEnd();
          (isHighFrequencyStreamEvent(ev) ? setState : setStateNow)(applyEvent(state, ev));
        },
      });
      context = result.context;
      cpt = result.charsPerToken;
      if (mounted) coalescer.paintNow(); // flush final state without fabricating an update
      lastInt = 0; // F4: run settled — reset the force-exit grace window
      return result.context;
    } catch (err) {
      // I3: runTurn does not throw for expected failures — this is a net.
      lastInt = 0; // F4: run settled (errored) — reset the grace window
      // The run died WITHOUT agent_end (a streamFn that throws before the
      // loop's first yield, or a wiring error) — the tap never stopped the
      // elapsed ticker, so stop it here or it would repaint forever (the
      // clock is cleared by the busy:false below, but the 1s timer is not).
      stopElapsedTick();
      setStateNow(noteError({ ...state, busy: false }, `run error: ${String(err)}`));
      return null;
    }
  };

  // The ACTIVE turn's completion promise (a user or telegram run). A /restart
  // while busy must DRAIN this before tearing down MCP + spawning the
  // replacement: the abort is a signal, not completion — the aborted run still
  // has async tool-result/session/event work to finish (persisting its final
  // result/abort state), and spawnSync would freeze the parent mid-flight,
  // letting the replacement replay the session before the parent recorded its
  // tail (the cycle-2 finding). The REPL drains its Telegram turn mutex the
  // same way; the TUI had no analogous barrier.
  // The ACTIVE work (a run OR a manual /compact) — see active-work.ts. /restart
  // reads it through runRestartSequence, so both are signalled and drained.
  const activeWork = new ActiveWork();
  const runPrompt = (prompt: string): Promise<AgentMessage[] | null> => {
    const p = runPromptCore(prompt);
    activeWork.track(p, controller);
    return p;
  };

  /**
   * A6 — manual `/compact` (idle only). A silent summarizer call OUTSIDE a
   * run: force:true skips the trigger, the ladder (D) and the session entry
   * are shared with auto-compaction via compactNow. Events flow through the
   * same applyEvent tap as a run (the ✂ line + context field update).
   * `context` (and the busy flag) update when the call settles.
   */
  // Step D — episode control (launch/follow/stop). The supervisor
  // child runs in THIS process group (never detached); its stderr
  // lines append as info items; quit/restart reap it first.
  // disc1 m2: transcript-side follow bound (controller ring bounds
  // memory; the transcript must not grow per stderr line forever).
  let episodeLogShown = 0;
  const episodeController = new EpisodeController({
    onLogLine: (line) => {
      if (!mounted) return;
      episodeLogShown += 1;
      if (episodeLogShown > 500) {
        if (episodeLogShown === 501) {
          setStateNow({ ...state, items: [...state.items, { kind: "info", text: "episode⁝ (follow line cap reached — further supervisor lines are kept in the controller ring only)" }] });
        }
        return;
      }
      setStateNow({ ...state, items: [...state.items, { kind: "info", text: `episode⁝ ${line}` }] });
    },
    onState: (s) => {
      if (!mounted) return;
      const text = s.kind === "running" ? `episode: supervisor launched (pid ${s.pid}) — /episode stop to stop, /episode for status`
        : s.kind === "stopping" ? "episode: stop requested (shutdown marker written)"
        : s.kind === "exited" ? `episode: supervisor exited (code ${s.code ?? "?"}, signal ${s.signal ?? "none"})`
        : "episode: supervisor idle";
      setStateNow({ ...state, items: [...state.items, { kind: "info", text }] });
    },
  });
  const episodeActivateEntry = (() => {
    try {
      return fileURLToPath(new URL("../host/activate.js", import.meta.url));
    } catch { return ""; }
  })();
  // Step B2: the ONLINE worker command — `node <this install's CLI>`
  // (never a bare `tre.` — that resolves the sandbox-installed binary).
  const workerEntry = (() => {
    try {
      return fileURLToPath(new URL("../cli/main.js", import.meta.url));
    } catch { return ""; }
  })();
  const episodeRootNow = (): string => opts.episodesRoot ?? join(homedir(), ".tre", "episodes");
  // /fleet (docs/23 §4 Phase A): driver-side read like /episode — scan the
  // episode tree with the bounded, never-throwing reader and hand the pure
  // handler the pre-rendered matrix. The bound episode rides along in the
  // live scope (§3.2) even when it is not itself live.
  const fleetStatusFor = (line: string): string | undefined => {
    const arg = fleetArgOf(line);
    if (arg === null) return undefined;
    // docs/23 §3.2: bare `/fleet` takes its scope from tre.json's
    // `fleet.scope` (durable baseline, main.ts-validated); an explicit
    // argument (`all` / an episode id) overrides it. The staleness
    // window always comes from tre.json's `fleet.staleAfterS`.
    return fleetStatusText(episodeRootNow(), {
      scope: arg === "" ? (opts.fleet?.scope ?? "live") : arg,
      ...(opts.fleet !== undefined ? { staleAfterMs: opts.fleet.staleAfterS * 1000 } : {}),
      ...(boundEpisodeId !== undefined ? { include: [boundEpisodeId] } : {}),
    });
  };
  const episodeInfo = (text: string): void => {
    setStateNow({ ...state, items: [...state.items, { kind: "info", text }] });
  };
  // Shared launch tail (legacy graph launch + one-shot start): stale-stop
  // clearing is ordered BEFORE any spawn (prepareLaunch), the graph id is
  // bound-checked (disc1 M2a), and the spec carries the ONLINE worker +
  // worktree + grant + worker-steer file (Step B2).
  const launchSupervisor = (graphPath: string, taskId: string, boundId: string): boolean => {
    const root = episodeRootNow();
    const graphEpisodeId = readGraphEpisodeId(graphPath);
    if (graphEpisodeId !== null && graphEpisodeId !== boundId) {
      episodeInfo(`episode: launch refused — graph episodeId '${graphEpisodeId}' ≠ bound '${boundId}' (stop marker would target the wrong episode)`);
      return false;
    }
    const prep = prepareLaunch(episodeController.snapshot.kind, () => episodeController.clearStaleStopMarker(root, boundId));
    if (prep.kind === "refuse") {
      episodeInfo(`episode: launch refused — ${prep.reason}`);
      return false;
    }
    if (prep.clearWarning) {
      episodeInfo("episode: warning — stale stop surfaces could not be cleared (new supervisor may instant-stop)");
    }
    episodeLogShown = 0;
    const spec = episodeLaunchSpec(process.execPath, episodeActivateEntry, graphPath, taskId, opts.episodesRoot, {
      worktreePath: resolve(opts.cwd ?? process.cwd()),
      workerNode: process.execPath,
      workerEntry: workerEntry !== "" ? workerEntry : undefined,
      grantedBy: "tui",
      worktreeSteerPath: join(episodeDir(root, boundId), "worker-steer.jsonl"),
    });
    const res = episodeController.launch(spec); // C3-7: callers refuse while degraded BEFORE reaching here (start/launch guards)
    if (!res.ok) {
      episodeInfo(`episode: launch refused — ${res.reason}`);
      return false;
    }
    return true;
  };
  const handleEpisodeControl = (action: EpisodeControlAction): void => {
    if (action.kind === "stop") {
      if (boundEpisodeId === undefined) {
        episodeInfo("episode: no episode bound — nothing to stop");
        return;
      }
      const root = episodeRootNow();
      const ok = episodeController.requestStop(root, boundEpisodeId);
      const alreadyStopping = episodeController.snapshot.kind === "stopping";
      episodeInfo(ok ? "episode: stop requested (shutdown marker written)" : alreadyStopping ? "episode: stop already in progress" : "episode: no supervisor running to stop");
      return;
    }
    if (action.kind === "bind") {
      if (!EPISODE_SAFE_ID.test(action.episodeId)) {
        episodeInfo(`episode: bind refused — '${action.episodeId.replace(/[\u0000-\u001f\u007f-\u009f]/g, "␦")}' is not a safe episode id`);
        return;
      }
      // Rebind is refused while a supervisor runs — stop must target the
      // episode the running supervisor actually owns.
      if (episodeController.snapshot.kind === "running" || episodeController.snapshot.kind === "stopping") {
        episodeInfo("episode: bind refused — a supervisor is running; /episode stop first");
        return;
      }
      boundEpisodeId = action.episodeId;
      episodeInfo(`episode: bound to '${action.episodeId}' — /episode for status, /episode launch <graph> <task> or /episode start <task> <prompt…> to run`);
      return;
    }
    if (action.kind === "steer") {
      if (boundEpisodeId === undefined) {
        episodeInfo("episode: steer refused — no episode bound (pass --episode <id> or /episode bind <id>)");
        return;
      }
      // The WORKER steer file (--steer-file on the worker spawn; the
      // running worker drains it live at its next turn, §14.2 deduped
      // against its session transcript) is distinct from the
      // supervisor's own steer.jsonl (shutdown/model: overrides). The
      // line is appended — never claim instant delivery; it lands at
      // the worker's next turn boundary.
      const path = join(episodeDir(episodeRootNow(), boundEpisodeId), "worker-steer.jsonl");
      try {
        mkdirSync(join(episodeDir(episodeRootNow(), boundEpisodeId)), { recursive: true });
        appendFileSync(path, episodeSteerLine(`tui-steer-${Date.now().toString(36)}-${episodeMintSeq++}`, action.text), "utf8");
      } catch (e) {
        episodeInfo(`episode: steer NOT delivered — append failed (${e instanceof Error ? e.message.slice(0, 120) : String(e)})`);
        return;
      }
      episodeInfo("episode: steer queued for the worker (appended to the worker steer file — the running worker drains it at its next turn; never instant)");
      return;
    }
    if (action.kind === "start") {
      // C3-7 (docs/24 §2.7): a degraded session must never scaffold or
      // spawn an episode worker with the placeholder model. Live state
      // at action time, before ANY artifact creation or supervisor spawn.
      const startRefusal = episodeStartRefusal(state.degraded === true);
      if (startRefusal !== null) {
        episodeInfo(startRefusal);
        return;
      }
      if (episodeStartInFlight) {
        episodeInfo("episode: start refused — a previous /episode start is still scaffolding (wait for it to settle)");
        return;
      }
      if (!EPISODE_SAFE_ID.test(action.taskId)) {
        episodeInfo(`episode: start refused — taskId '${action.taskId.replace(/[\u0000-\u001f\u007f-\u009f]/g, "␦")}' is not a safe id`);
        return;
      }
      if (episodeActivateEntry === "" || workerEntry === "") {
        episodeInfo("episode: start refused — supervisor/worker entry unresolvable in this install");
        return;
      }
      // Mint when unbound; bind when bound (the start JOINS the bound
      // episode — one task per start command).
      const episodeId = boundEpisodeId ?? mintEpisodeId(Date.now(), process.pid, episodeMintSeq++);
      const worktreePath = resolve(opts.cwd ?? process.cwd());
      let baseCommit = "";
      try {
        baseCommit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktreePath, encoding: "utf8", timeout: 5000 }).trim();
      } catch { baseCommit = ""; }
      if (!/^[0-9a-f]{40,64}$/i.test(baseCommit)) {
        episodeInfo(`episode: start refused — '${worktreePath}' is not a git worktree (HEAD unobservable — a task needs a measured base)`);
        return;
      }
      const { graph, promptRef, promptText } = oneShotGraphAndPrompt({
        episodeId, taskId: action.taskId, goal: action.prompt.slice(0, 200), prompt: action.prompt,
        model: model.id, worktreePath, baseCommit,
      });
      const root = episodeRootNow();
      const dir = episodeDir(root, episodeId);
      episodeStartInFlight = true;
      // createEpisodeLayout is async (fs/promises) — the handler stays
      // sync-shaped by firing it and launching on settle; the info line
      // below is only appended on success.
      void (async () => {
        try {
          // Prompt bytes FIRST: a re-start with a different prompt must
          // hit the typed refusal below, not createEpisodeLayout's
          // graph-identity throw (which would mask it as a generic
          // scaffold failure). The prompt is written only if absent —
          // graph/prompt are immutable once seeded, never replaced.
          const promptsDir = join(dir, "prompts");
          mkdirSync(promptsDir, { recursive: true });
          const promptPath = join(dir, promptRef);
          // wx (create-or-fail): two TUI processes racing the same task
          // can never silently overwrite each other's prompt — EEXIST
          // falls through to the byte-compare refusal below.
          try {
            writeFileSync(promptPath, promptText, { encoding: "utf8", flag: "wx" });
          } catch (e) {
            if ((e as NodeJS.ErrnoException)?.code !== "EEXIST") throw e;
            const existing = readFileSync(promptPath, "utf8");
            if (existing !== promptText) {
              episodeInfo(`episode: start refused — task '${action.taskId}' was already scaffolded with a different prompt (graph/prompt are immutable once seeded)`);
              return;
            }
          }
          await createEpisodeLayout(root, episodeId, graph as EpisodeGraph);
          const graphPath = join(dir, "graph.json");
          boundEpisodeId = episodeId;
          episodeInfo(`episode: scaffolded '${episodeId}' task '${action.taskId}' (model ${model.id}) — launching supervisor…`);
          launchSupervisor(graphPath, action.taskId, episodeId);
        } catch (e) {
          // A prompt written before the layout publishes is an orphan
          // (no graph.json = the episode never existed, S4 commit-marker
          // rule). Name it: the retry compares against it, so the
          // operator must know the bytes exist.
          episodeInfo(`episode: start refused — scaffold failed (${e instanceof Error ? e.message.slice(0, 160) : String(e)}); any prompt bytes already written under '${dir}' remain (no graph.json published — remove the orphan prompt to retry clean)`);
        } finally {
          episodeStartInFlight = false;
        }
      })();
      return;
    }
    // launch (legacy explicit-graph path)
    // C3-7 (§2.7): same degraded guard as `start` — `launch` spawns a
    // supervisor whose workers would run on the placeholder model.
    const launchRefusal = episodeStartRefusal(state.degraded === true);
    if (launchRefusal !== null) {
      episodeInfo(launchRefusal.replace("episode: start refused", "episode: launch refused"));
      return;
    }
    if (boundEpisodeId === undefined) {
      episodeInfo("episode: no episode bound — /episode bind <id> (or pass --episode <id>) before launch");
      return;
    }
    if (episodeActivateEntry === "") {
      episodeInfo("episode: supervisor entry unresolvable in this install — cannot launch");
      return;
    }
    launchSupervisor(action.graphPath, action.taskId, boundEpisodeId);
  };

  const manualCompact = (s: TuiState): void => {
    // docs/24 §2.3 — `/compact` is a slash line that makes an LLM call in
    // disguise; while degraded the placeholder must never be called, so
    // refuse with the same guard text before any summarizer call.
    if (s.degraded === true) {
      setStateNow({
        ...s,
        busy: false,
        items: [...s.items, { kind: "error" as const, text: DEGRADED_REFUSAL }],
      });
      return;
    }
    if (opts.noCompact) {
      setStateNow({
        ...s,
        busy: false,
        items: [...s.items, { kind: "info", text: "compact: compaction disabled (--no-compact)" }],
      });
      return;
    }
    setStateNow({
      ...s,
      items: [...s.items, { kind: "info", text: "compact: summarizing older messages…" }],
    });
    const compactAbort = new AbortController();
    activeWork.track((async () => {
      try {
        const newCtx = await compactNow({
          streamFn: opts.streamFn,
          model,
          signal: compactAbort.signal,
          context,
          session: opts.session,
          ids: opts.entryIds,
          systemPrompt,
          compactKeepTokens: opts.compactKeepTokens,
          charsPerToken: cpt,
          // C2: the estimate-based trigger needs the same fixed overhead the
          // auto path passes (system prompt + tool schemas) — without it the
          // manual trigger under-counts the actual next request.
          promptOverheadTokens: estimatePromptOverheadTokens(systemPrompt.length, opts.tools, cpt),
          force: true,
          sinks: NULL_SINKS,
          onEvent: async (ev) => {
            // /compact is NOT a run: compactNow emits only compaction events
            // (context_compacted / compaction_skipped) — it never emits
            // agent_start/agent_end (those come from runLoop), so the
            // elapsed clock is untouched by a manual compact. The ✂ line and
            // context-field update flow through applyEvent like any event.
            (isHighFrequencyStreamEvent(ev) ? setState : setStateNow)(applyEvent(state, ev));
          },
        });
        if (newCtx === undefined) {
          setStateNow({
            ...state,
            busy: false,
            items: [...state.items, { kind: "info", text: "compact: nothing to compact (context too short)" }],
          });
        } else {
          context = newCtx;
          setStateNow({ ...state, busy: false });
        }
      } catch (err) {
        setStateNow(noteError({ ...state, busy: false }, `compact error: ${String(err)}`));
      }
    })(), compactAbort);
  };

  /**
   * `/copy` — copy the current mouse selection to the system clipboard.
   * The selection is read in CONTENT coordinates (copySelectionText, state.ts)
   * at the CURRENT terminal width (the rendered lines are width-dependent —
   * wrapping changes the line breaks, so the copy must use the width the
   * App renders at). The clipboard write is the driver's I/O (clipboard.ts,
   * injectable adapter); the result lands as an info item (success: the byte
   * count; failure: the reason — no helper, timeout, empty selection). The
   * selection itself is NOT cleared (the user may copy it again after a
   * scroll; Esc clears it). Never throws (I3): a clipboard failure is a
   * reported info item, not a crash.
   */
  // ── docs/24 §2.2/§2.5 — /models-setup driver helpers ──────────────────
  // Open: prefill from the lenient read (driver passes readActiveModelLenient
  // through modelsSetupOpen; numbers→String, absent→""). Unparseable file →
  // empty prefill + the strict loader's parse error quoted as the banner.
  // Absent modelsPath → report and open nothing.
  const openModelsSetup = (base: TuiState): TuiState => {
    if (opts.modelsPath === undefined) {
      return { ...base, items: [...base.items, { kind: "info", text: "models-setup: no models target configured for this launch" }] };
    }
    // C3-5: prefill from the LIVE active model's entry, not the catalog
    // default. Raw-read the file (honest source — liveModelsFile may
    // diverge from disk after an external edit mid-session; see
    // prefillEntryForActive's NOTE) and resolve: entry by the live
    // model id (`model.id` — the --model / /models-switched model);
    // a degraded placeholder id (`<not configured>`) matches nothing ->
    // the catalog default fallback. Missing/unreadable/unparseable file
    // -> the lenient read (empty/banners as before).
    // C4-4: the default/first fallback is DEGRADED-ONLY (`base.degraded`
    // — the session flag threaded everywhere via state; opts.degraded
    // was the boot seed). A CONFIGURED live model removed from disk
    // mid-session refuses the open with an error item and opens NOTHING
    // (saving a silently-fallback form would edit the wrong model).
    // C13-6: ONE stable snapshot at open \u2014 the fd-protocol read
    // (readExistingForSaveWithStat) supplies BOTH the parse/prefill/
    // banner derivation AND the opened*Sha fingerprints, so banner +
    // fingerprint always describe the same bytes. Unstable after the
    // bounded retries (or otherwise unreadable) => REFUSE TO OPEN with
    // an info item (no form, no fingerprint to go stale).
    let snapshot: { raw: string | undefined; rawBytes: Buffer | undefined; stat: StatFingerprint | null };
    try {
      snapshot = readExistingForSaveWithStat(opts.modelsPath);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const text = /changed on disk during save/.test(msg)
        ? "models-setup: models.json changed while opening \u2014 reopen /models-setup"
        : "models-setup: models.json could not be read \u2014 fix it, then reopen /models-setup";
      return { ...base, items: [...base.items, { kind: "info", text }] };
    }
    const openedText = snapshot.raw;
    let rawEntries: Record<string, unknown>[] | undefined;
    let catalogDefault: string | undefined;
    let parsedRoot: Record<string, unknown> | null = null;
    if (openedText !== undefined) {
      try {
        const parsedJson: unknown = JSON.parse(openedText);
        if (parsedJson !== null && typeof parsedJson === "object" && !Array.isArray(parsedJson)) {
          const root = parsedJson as Record<string, unknown>;
          if (Array.isArray(root.models)) {
            parsedRoot = root;
            rawEntries = root.models.filter(
              (m): m is Record<string, unknown> => m !== null && typeof m === "object" && !Array.isArray(m),
            );
            if (typeof root.default === "string") catalogDefault = root.default;
          }
        }
      } catch { rawEntries = undefined; }
    }
    const { entry: picked, missingActiveId } = rawEntries !== undefined
      ? prefillEntryForActive(rawEntries, model.id, catalogDefault, base.degraded === true)
      : { entry: undefined, missingActiveId: undefined };
    if (missingActiveId !== undefined) {
      return {
        ...base,
        items: [...base.items, { kind: "error", text: prefillRefusalText(missingActiveId, opts.modelsPath) }],
      };
    }
    let prefill: Partial<ModelConfig> | null;
    if (picked !== undefined) {
      prefill = picked as Partial<ModelConfig>;
    } else if (parsedRoot !== null) {
      // Lenient projection FROM THE SNAPSHOT (readActiveModelLenient
      // semantics over the same bytes \u2014 no second read).
      const arr = parsedRoot.models as unknown[];
      if (arr.length === 0) {
        prefill = {};
      } else {
        const asRec = (x: unknown): Record<string, unknown> =>
          x !== null && typeof x === "object" ? (x as Record<string, unknown>) : {};
        const first = asRec(arr[0]);
        const wanted = typeof parsedRoot.default === "string"
          ? parsedRoot.default
          : typeof first.id === "string" ? first.id : undefined;
        const match = wanted !== undefined ? arr.find((x) => asRec(x).id === wanted) : undefined;
        const m = asRec(match ?? first);
        const out: Record<string, unknown> = {};
        for (const f of KNOWN_MODEL_FIELDS) if (m[f] !== undefined) out[f] = m[f];
        prefill = out as Partial<ModelConfig>;
      }
    } else {
      prefill = null; // missing or unparseable snapshot
    }
    // C15-4: open-state + fingerprints + banner come from the SINGLE
    // derivation over THIS snapshot (deriveOpenState — one call).
    // C11-1/C13-1: ENOENT => missing; JSON.parse fails => unparseable
    // (+ sha); otherwise parseable (+ sha). The banner is surfaced
    // only on the null-prefill (missing/unparseable) open, as before.
    const derived = deriveOpenState(snapshot);
    const { openedState, openedUnparseableSha, openedParseableSha } = derived;
    const banner = prefill === null ? derived.banner : undefined;
    typedSetupKey = null;
    const usableId = typeof prefill?.id === "string" && prefill.id.trim() !== "" ? prefill.id : undefined;
    const originalId = usableId;
    const originalEntryIdless = picked !== undefined && usableId === undefined;
    return modelsSetupOpen(base, prefill, banner, originalId, originalEntryIdless, openedState, openedUnparseableSha, openedParseableSha);
  };

  // Submit: merge-preserve against the on-disk catalog (parseable →
  // replace/insert by id, default := model; unparseable/missing → empty
  // catalog). apiKey: masked → existing entry's key; else the validated
  // candidate's key (blank was omitted by the candidate builder). Save
  // atomically, then hot-swap via the EXISTING switch application (the
  // three resolveSwitchedModel sites below): rebuild liveModelsFile +
  // state.models, resolveSwitchedModel, rebuildSystemPrompt, and
  // applyModelSwitch (re-seed + degraded:false). Save failure → error
  // item, form REOPENS with fields intact, degraded unchanged.
  // F2: driver-side holder for the RAW typed apiKey. Single form instance.
  // C2-4 INVARIANT: the holder is cleared ONLY on a SUCCESSFUL save (after
  // write + reload) or on cancel/close — NOT at save start. A failed save
  // restores the form with hasTypedKey=true, and the holder must still hold
  // the key so a retry saves WITH it (never silently without). Conversely,
  // a restored form claiming hasTypedKey=true while the holder is null is a
  // DESYNC (e.g. a crash path dropped the holder): the save is refused and
  // the restored form clears hasTypedKey (see saveModelsSetup).
  let typedSetupKey: string | null = null;

  const saveModelsSetup = (
    save: { model: ModelConfig; maskedKey: boolean; hasTypedKey: boolean; originalId?: string; originalEntryIdless?: boolean; openedState?: ModelsSetupOpenedState; openedUnparseableSha?: string | null; openedParseableSha?: string | null },
    priorForm: ModelsSetup | null | undefined,
  ): void => {
    const path = opts.modelsPath!;
    // C2-4 desync guard: the restored form claims a typed key but the
    // holder is empty (crash path / stale form) — refuse rather than save
    // silently WITHOUT the key, and clear the claim in the restored form
    // so the user sees the key is gone and re-enters it.
    if (save.hasTypedKey && typedSetupKey === null) {
      const msg = "typed key no longer available — re-enter it";
      const restored = priorForm ? { ...priorForm, error: msg, hasTypedKey: false, typedKeyLen: 0 } : priorForm;
      setStateNow({
        ...state,
        modelsSetup: restored ?? state.modelsSetup,
        items: [...state.items, { kind: "error", text: `models-setup: ${msg}` }],
      });
      return;
    }
    const typedKey = typedSetupKey; // retained across failures (C2-4)
    // C2-1: a MISSING file (ENOENT) merges as a fresh catalog; any OTHER
    // read error (EACCES, EISDIR, …) refuses the save WITHOUT writing —
    // an unreadable-but-existing catalog must never be overwritten with a
    // single-model file. The prior form is restored with the error inline.
    let existingRaw: string | undefined;
    let existingRawBytes: Buffer | undefined;
    let readStat: StatFingerprint | null = null;
    try {
      const got = readExistingForSaveWithStat(path);
      existingRaw = got.raw;
      existingRawBytes = got.rawBytes;
      readStat = got.stat;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const restored = priorForm ? { ...priorForm, error: msg } : priorForm;
      setStateNow({
        ...state,
        modelsSetup: restored ?? state.modelsSetup,
        items: [...state.items, { kind: "error", text: `models-setup: ${msg}` }],
      });
      return;
    }
    let merged: ModelsFileWithExtras;
    try {
      merged = mergeModelsForSave({
        existingRaw, existingRawBytes, candidate: save.model, maskedKey: save.maskedKey,
        typedKey: save.hasTypedKey ? typedKey : null,
        originalId: save.originalId,
        originalEntryIdless: save.originalEntryIdless,
        // C11-1: thread the form's open-time state/fingerprint so the
        // merge refuses a file that changed since open (missing→appeared,
        // unparseable→different bytes) instead of overwriting sight-unseen.
        openedState: save.openedState,
        openedUnparseableSha: save.openedUnparseableSha,
        openedParseableSha: save.openedParseableSha,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const restored = priorForm ? { ...priorForm, error: msg } : priorForm;
      setStateNow({
        ...state,
        modelsSetup: restored ?? state.modelsSetup,
        items: [...state.items, { kind: "error", text: `models-setup: ${msg}` }],
      });
      return;
    }
    // C2-3: strictly validate the FULL merged file as the loader would,
    // BEFORE writing. A preserved RAW entry the loader rejects refuses
    // the save here — nothing written, degraded unchanged.
    try {
      strictValidateMerged(merged);
    } catch (err) {
      const msg = sanitizeLoaderError(err);
      const restored = priorForm ? { ...priorForm, error: msg } : priorForm;
      setStateNow({
        ...state,
        modelsSetup: restored ?? state.modelsSetup,
        items: [...state.items, { kind: "error", text: `models-setup: ${msg}` }],
      });
      return;
    }
    let writtenBody: string;
    try {
      writtenBody = saveModelsFileAtomic(path, merged, { expectedStat: readStat });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const restored = priorForm ? { ...priorForm, error: `failed to write ${path}: ${msg}` } : priorForm;
      setStateNow({
        ...state,
        modelsSetup: restored ?? state.modelsSetup,
        items: [...state.items, { kind: "error", text: `models-setup: failed to write ${path}: ${msg}` }],
      });
      return;
    }
    // C3-6: verify the post-write bytes BEFORE reloading — `loadModelsFile`
    // alone would accept ANY concurrent replacement that landed in the
    // write->reload window and hot-swap from it. Byte-compare the on-disk
    // content against the exact body the writer wrote (saveModelsFileAtomic
    // returns it); mismatch -> refusal, form restored, holder RETAINED
    // (C2-4), degraded unchanged, liveModelsFile untouched. Match -> parse
    // from the verified bytes (never a second, racy disk read).
    let reloaded: ModelsFile;
    try {
      const onDisk = readFileSync(path, "utf8");
      if (!verifyWrittenBytes(onDisk, writtenBody)) {
        const msg = "file changed on disk during save — reopen /models-setup";
        const restored = priorForm ? { ...priorForm, error: msg } : priorForm;
        setStateNow({
          ...state,
          modelsSetup: restored ?? state.modelsSetup,
          items: [...state.items, { kind: "error", text: `models-setup: ${msg}` }],
        });
        return;
      }
      reloaded = parseModelsFile(onDisk);
    } catch (err) {
      const msg = sanitizeLoaderError(err);
      const restored = priorForm ? { ...priorForm, error: `saved file would not reload: ${msg}` } : priorForm;
      setStateNow({
        ...state,
        modelsSetup: restored ?? state.modelsSetup,
        items: [...state.items, { kind: "error", text: `models-setup: saved file would not reload: ${msg}` }],
      });
      return;
    }
    // Success (write + reload): only NOW is the holder cleared (C2-4).
    typedSetupKey = null;
    liveModelsFile = reloaded;
    const switched = applyModelSwitch(
      { ...state, modelsSetup: null, models: toCatalog(reloaded) },
      reloaded.default,
    );
    const next = switched ?? { ...state, modelsSetup: null, models: toCatalog(reloaded) };
    setStateNow({
      ...next,
      items: [...next.items, { kind: "info", text: `models-setup: saved to ${path} (active)` }],
    });
    const nm = resolveSwitchedModel(reloaded, reloaded.default);
    if (nm !== null) {
      model = nm;
      if (opts.rebuildSystemPrompt !== undefined) systemPrompt = opts.rebuildSystemPrompt(nm.id);
    }
  };

  const copySelection = makeCopySelection({
    getState: () => state,
    setStateNow,
    clipboardAdapter: opts.deps?.clipboardAdapter,
    isMounted: () => mounted,
    width: () => (process.stdout.columns > 0 ? process.stdout.columns : 80),
  });

  const inputHandlers = makeInputHandlers<TuiState>(
    () => state,
    stateUpdates,
    {
      char: (s, ch) => inputChar(s, ch),
      backspace: (s) => inputBackspace(s),
      move: (s, dir) => inputMove(s, dir),
      history: (s, dir) => {
        // D16: arrows steer the completion menu when it is visible, else the
        // prompt history.
        const nav = menuNav(s, dir);
        return nav !== null ? nav : inputHistory(s, dir);
      },
    },
  );

  const handlers = {
    ...inputHandlers,
    onSubmit: (): void => {
      // A /restart is in flight (MCP teardown window, before spawnSync
      // freezes the loop): the event loop is still live, so swallow ALL
      // input — a prompt submitted here would start a run mid-teardown (the
      // restart's controller.abort() already ran, so it would be a stray run).
      if (restartInFlight) return;
      if (restartFailed) {
        // A failed restart leaves the app alive but NOT able to run new turns
        // against servers of unknown state. /quit exits; /restart retries the
        // teardown; everything else is refused with a visible notice (never
        // swallowed silently).
        const cmd = state.input.trim();
        if (cmd === "/quit" || cmd === "/exit") {
          quitWithEpisodeReap(0);
          return;
        }
        if (cmd === "/restart") {
          setStateNow({ ...state, input: "" });
          void restartTui();
          return;
        }
        setStateNow({
          ...state,
          input: "",
          items: [...state.items, { kind: "info", text: "restart failed earlier — /quit to exit, or /restart to retry the MCP teardown" }],
        });
        return;
      }
      // D16: enter first completes the selected menu candidate (one more
      // enter submits the completed word).
      const completed = menuComplete(state);
      if (completed !== null) {
        setStateNow(completed);
        return;
      }
      const r = submitInput(state);
      if (r === null) {
        // Busy (or an empty line): an explicit /quit still wins — abort the
        // running turn and exit 0. Without this, /quit is swallowed by the
        // busy guard while its characters sit in the input line, looking dead.
        // D16: trimmed — menu completion leaves "/quit " with a trailing space.
        const trimmed = state.input.trim();
        if ((trimmed === "/quit" || trimmed === "/exit") && state.busy) {
          controller.abort();
          quitWithEpisodeReap(0);
        }
        // /restart while busy: abort the in-flight run (the session log
        // already holds every completed message — a torn tail is dropped
        // on replay by design), then re-exec.
        if (trimmed === "/restart" && state.busy) {
          // restartTui aborts the active work itself (via runRestartSequence),
          // so a busy compaction is signalled too — not only the run.
          // Fire-and-forget: onSubmit is sync, but restartTui awaits the MCP
          // teardown (event loop live) before spawnSync freezes it. The
          // synchronous restartInFlight guard inside restartTui prevents a
          // second /restart from racing the teardown window.
          void restartTui();
          return;
        }
        // C32: slash commands are UI commands — they are handled while a run
        // is in flight too (e.g. /display-bottom reconfigures the bottom
        // lines mid-task). submitSlashBusy clears the line (never a steer —
        // it must not be queued for the loop); the pure handler appends the
        // feedback info item and state.busy is left untouched, so the run
        // continues and the loop's next drain is unaffected. /quit above
        // already won; unhandled slash lines are swallowed (as before) and
        // non-slash lines steer.
        const slashBusy = submitSlashBusy(state);
        if (slashBusy !== null) {
          // A6: /compact is never a steer — reject it while a run is in
          // flight (the auto trigger will compact at the next turn boundary).
          if (slashBusy.line === "/compact") {
            setStateNow({
              ...slashBusy.state,
              items: [
                ...slashBusy.state.items,
                { kind: "info", text: "compact: cannot compact while a run is in flight" },
              ],
            });
            return;
          }
          // /copy while busy: the selection is on the rendered content, not
          // the running loop — it copies fine mid-run (the line was already
          // cleared by submitSlashBusy).
          if (slashBusy.line === "/copy") {
            copySelection();
            return;
          }
          // Step D: episode launch/stop while busy — child spawn and
          // marker write do not touch the running turn.
          {
            const action = parseEpisodeControl(slashBusy.line);
            if (action !== null) {
              handleEpisodeControl(action);
              return;
            }
            const refusal = episodeLaunchRefusal(slashBusy.line);
            if (refusal !== null) {
              setStateNow({ ...slashBusy.state, items: [...slashBusy.state.items, { kind: "info", text: refusal }] });
              return;
            }
          }
          if (slashBusy.line.trim() === "/models-setup") {
            setStateNow(openModelsSetup(slashBusy.state));
            return;
          }
          const prevBottom = state.bottom;
          const slash = handleSlashCommand(slashBusy.state, slashBusy.line, sessionSizeBytes(opts.sessionPath), mcpStatusText(opts.mcpStatus), episodeStatusText(opts.episodesRoot, boundEpisodeId), fleetStatusFor(slashBusy.line));
          setStateNow(slash.handled ? slash.state : slashBusy.state);
          // The picker transitioned null→open (bare /display-bottom while
          // busy): snapshot the selection it opened with — esc restores it,
          // enter compares against it (persist only on a real change).
          if (slash.handled && slashBusy.state.bottomFields === null && slash.state.bottomFields !== null) {
            bottomPickerBaseline = slashBusy.state.bottom;
          }
          if (slash.handled && slash.state.bottom !== prevBottom) {
            // Preserve the `mouse` key — the file is the durable mouse
            // setting; /display-bottom must not clobber it. The bottomSet
            // marker flips to true on the FIRST /display-bottom (any
            // selection, including off) so an explicit off survives the
            // relaunch.
            tuiConfigBottomSet = true;
            saveTuiConfig({ bottom: slash.state.bottom, mouse: tuiConfig.mouse, bottomSet: tuiConfigBottomSet });
          }
          // C34: a /models <id> switch re-resolves the full ModelConfig (the
          // state machine only re-seeded the label + context field). The
          // running turn keeps the old model; the NEXT run uses the new one.
          if (slash.handled && slash.state.modelLabel !== slashBusy.state.modelLabel) {
            const nm = resolveSwitchedModel(liveModelsFile, slash.state.modelLabel);
            if (nm !== null) {
              model = nm;
              if (opts.rebuildSystemPrompt !== undefined) systemPrompt = opts.rebuildSystemPrompt(nm.id);
            }
          }
          return;
        }
        // Steering (TUI): a non-empty, non-slash line typed while busy is
        // guidance for the running loop — echo it as a user item and queue
        // it for the loop's next drain. /quit above already won; slash
        // commands and empty lines fall through (swallowed, as before).
        if (state.busy && trimmed !== "" && !trimmed.startsWith("/")) {
          const s = steerInput(state, trimmed);
          if (s !== null) {
            steerQueue.push(s.text);
            setStateNow(s.state);
            return;
          }
        }
        return;
      }
      const prompt = r.prompt;
      // docs/24 §2.3 — degraded turn guard (driver sentinel): `submitInput`
      // returns prompt:"" for a refused non-slash line while degraded (the
      // refusal ERROR item is already in r.state — no stream call, no turn
      // increment). Publish that state and stop BEFORE any prompt handling
      // ("/quit" etc. cannot be "" so slash/home paths are unaffected).
      if (prompt === "") {
        setStateNow(r.state);
        return;
      }
      if (prompt === "/quit" || prompt === "/exit") {
        quitWithEpisodeReap(0);
        return;
      }
      if (prompt === "/restart") {
        // Fire-and-forget (onSubmit is sync): restartTui awaits the MCP
        // teardown before spawnSync; the restartInFlight guard inside prevents
        // a second /restart from racing the teardown window.
        void restartTui();
        return;
      }
      // A6: manual compaction — the driver runs the silent summarizer call
      // (side effects stay in the driver; the pure machine only carries the
      // registry entry for the completion menu).
      if (prompt === "/compact") {
        manualCompact(r.state);
        return;
      }
      // Step D: episode launch/stop are driver actions (like /compact),
      // intercepted before the pure handler's status display.
      {
        const action = parseEpisodeControl(prompt);
        if (action !== null) {
          handleEpisodeControl(action);
          return;
        }
        const refusal = episodeLaunchRefusal(prompt);
        if (refusal !== null) {
          setStateNow({ ...r.state, busy: false, items: [...r.state.items, { kind: "info", text: refusal }] });
          return;
        }
      }
      // Mouse selection: /copy copies the current selection to the system
      // clipboard (driver I/O — clipboard.ts). It is a UI command like
      // /compact (handled before the generic slash dispatch, which would
      // report it as unknown). The selection survives the copy (Esc clears
      // it); only the input line is cleared (submitInput already did).
      if (prompt === "/copy") {
        copySelection();
        return;
      }
      // D15: slash commands are UI commands, not runs — dispatch through the
      // pure handler, then clear the busy flag submitInput raised. The
      // driver measures the session file (I/O) for /stats and the MCP
      // handles for /mcp.
      if (prompt.trim() === "/models-setup") {
        setStateNow({ ...openModelsSetup(r.state), busy: false });
        return;
      }
      const prevBottom = state.bottom;
      const slash = handleSlashCommand(r.state, prompt, sessionSizeBytes(opts.sessionPath), mcpStatusText(opts.mcpStatus), episodeStatusText(opts.episodesRoot, boundEpisodeId), fleetStatusFor(prompt));
      if (slash.handled) {
        setStateNow({ ...slash.state, busy: false });
        // The picker transitioned null→open (bare /display-bottom): snapshot
        // the selection it opened with — esc restores it, enter compares
        // against it (persist only on a real change).
        if (r.state.bottomFields === null && slash.state.bottomFields !== null) {
          bottomPickerBaseline = r.state.bottom;
        }
        // C32: persist the bottom selection — /display-bottom is the only
        // handled command that changes it (the others keep the same array
        // reference, so this fires exactly on a real change). The bottomSet
        // marker flips to true on the FIRST /display-bottom (any selection,
        // including off) so an explicit off survives the relaunch.
        if (slash.state.bottom !== prevBottom) {
          // Preserve the `mouse` key — the file is the durable mouse
          // setting; /display-bottom must not clobber it.
          tuiConfigBottomSet = true;
          saveTuiConfig({ bottom: slash.state.bottom, mouse: tuiConfig.mouse, bottomSet: tuiConfigBottomSet });
        }
        // C34: a /models <id> switch re-resolves the full ModelConfig (the
        // state machine only re-seeded the label + context field); rebuild
        // the system prompt (it embeds the model name) so the next run is
        // fully consistent.
        if (slash.state.modelLabel !== r.state.modelLabel) {
          const nm = resolveSwitchedModel(liveModelsFile, slash.state.modelLabel);
          if (nm !== null) {
            model = nm;
            if (opts.rebuildSystemPrompt !== undefined) systemPrompt = opts.rebuildSystemPrompt(nm.id);
          }
        }
        return;
      }
      if (prompt.startsWith("/")) {
        setStateNow(noteError({ ...r.state, busy: false }, `unknown command: ${prompt}`));
        return;
      }
      setStateNow(pushUser(r.state, prompt));
      void runPrompt(prompt);
    },
    onCtrlC: (): void => {
      if (state.busy) {
        // F4: first ctrl+c aborts; a second within the grace window
        // force-exits (a run that ignores the abort would otherwise trap us).
        const now = Date.now();
        if (now - lastInt < SIGINT_GRACE_MS) {
          stopTelegram();
          stopWorkersPoller();
          stopSubtasksPoller();
          stopElapsedTick();
          restoreMouseMode();
          forceExitWithEpisodeReap(130);
        }
        controller.abort();
        lastInt = now;
      } else quitWithEpisodeReap(130);
    },
    onApproval: (ok: boolean): void => setStateNow(approvalAnswer(state, ok)),
    onQuit: (): void => quitWithEpisodeReap(0),
    // C38: the model picker — pure state transitions (nav/close); confirm
    // switches via applyModelSwitch AND re-resolves the full ModelConfig +
    // system prompt (the same driver work as a typed `/models <id>` switch).
    onModelPickerNav: (dir: -1 | 1): void => {
      const nav = modelPickerNav(state, dir);
      if (nav !== null) setStateNow(nav);
    },
    onModelPickerConfirm: (): void => {
      // Capture the OLD label BEFORE setState: setState reassigns the outer
      // `state` to the confirmed state, so comparing confirmed against
      // `state` afterwards would compare it to itself (always equal) and the
      // driver's model re-resolution would never fire — the header would
      // switch but the wire would keep the old model.
      const prevLabel = state.modelLabel;
      const confirmed = modelPickerConfirm(state);
      if (confirmed === null) return; // picker closed — nothing to do
      setStateNow(confirmed);
      if (confirmed.modelLabel !== prevLabel) {
        const nm = resolveSwitchedModel(liveModelsFile, confirmed.modelLabel);
        if (nm !== null) {
          model = nm;
          if (opts.rebuildSystemPrompt !== undefined) systemPrompt = opts.rebuildSystemPrompt(nm.id);
        }
      }
    },
    onModelPickerClose: (): void => {
      const closed = modelPickerClose(state);
      if (closed !== null) setStateNow(closed);
    },
    // The /display-bottom field picker (bottomFields modal) — the same pure
    // state transitions as the model picker, plus the driver's bookkeeping:
    // the open-time baseline (captured on the null→open transition) is what
    // esc restores and what enter compares against to decide whether the
    // applied selection changed (persist only on a real change).
    onBottomFieldsNav: (dir: -1 | 1): void => {
      const nav = bottomFieldsNav(state, dir);
      if (nav !== null) setStateNow(nav);
    },
    onBottomFieldsToggle: (): void => {
      const toggled = bottomFieldsToggle(state);
      if (toggled !== null) setStateNow(toggled);
    },
    onBottomFieldsConfirm: (): void => {
      const confirmed = bottomFieldsConfirm(state);
      if (confirmed === null) return; // picker closed — nothing to do
      const baseline = bottomPickerBaseline;
      bottomPickerBaseline = null;
      setStateNow(confirmed);
      // Persist the applied selection when it differs from what the picker
      // opened with (the toggles edited state.bottom live — confirm only
      // closes; the change is already in confirmed.bottom).
      const changed = baseline !== null &&
        (confirmed.bottom.length !== baseline.length || confirmed.bottom.some((field, i) => field !== baseline[i]));
      if (changed) {
        tuiConfigBottomSet = true;
        saveTuiConfig({ bottom: confirmed.bottom, mouse: tuiConfig.mouse, bottomSet: tuiConfigBottomSet });
      }
    },
    onBottomFieldsClose: (): void => {
      const closed = bottomFieldsClose(state, bottomPickerBaseline ?? state.bottom);
      if (closed !== null) {
        bottomPickerBaseline = null;
        setStateNow(closed);
      }
    },
    // docs/24 §2.2 — the /models-setup form (app.tsx routes the keys here
    // while open, mirroring the picker routing). Nav moves rows (or cycles
    // an open api/auth picker); enter on api/auth toggles its picker, on
    // any other row advances, on the LAST row submits; a validation
    // rejection keeps the form open (error in state); a save hands the
    // validated model to saveModelsSetup (merge + atomic write + hot-swap).
    onModelsSetupNav: (dir: -1 | 1): void => {
      const nav = setupNav(state, dir);
      if (nav !== null) setStateNow(nav);
    },
    onModelsSetupChar: (ch: string): void => {
      const ms = state.modelsSetup;
      if (ms && MODELS_SETUP_FIELDS[Math.min(ms.cursor, MODELS_SETUP_FIELDS.length - 1)] === "apiKey") {
        if (ms.maskedKey) typedSetupKey = ch;
        else typedSetupKey = (typedSetupKey ?? "") + ch;
        setStateNow(setupChar(state, ch));
        return;
      }
      setStateNow(setupChar(state, ch));
    },
    onModelsSetupBackspace: (): void => {
      const ms = state.modelsSetup;
      if (ms && MODELS_SETUP_FIELDS[Math.min(ms.cursor, MODELS_SETUP_FIELDS.length - 1)] === "apiKey") {
        if (ms.maskedKey) typedSetupKey = null;
        else typedSetupKey = typedSetupKey ? typedSetupKey.slice(0, -1) : typedSetupKey;
        setStateNow(setupBackspace(state));
        return;
      }
      setStateNow(setupBackspace(state));
    },
    onModelsSetupConfirm: (): void => {
      const ms = state.modelsSetup;
      if (!ms) return;
      const field = MODELS_SETUP_FIELDS[Math.min(ms.cursor, MODELS_SETUP_FIELDS.length - 1)]!;
      if (field === "api" || field === "auth") {
        const c = setupConfirmField(state);
        if (c !== null) setStateNow(c);
        return;
      }
      if (ms.cursor >= MODELS_SETUP_FIELDS.length - 1) {
        const res = setupSubmit(state);
        if (res === null) return;
        if (res.save === null) { setStateNow(res.state); return; } // validation: stays open
        const priorForm = state.modelsSetup; // F3: capture BEFORE close
        setStateNow(res.state);
        saveModelsSetup(res.save, priorForm);
        return;
      }
      setStateNow({ ...state, modelsSetup: { ...ms, cursor: ms.cursor + 1, error: null } });
    },
    onModelsSetupSubmit: (): void => {
      const res = setupSubmit(state);
      if (res === null) return;
      if (res.save === null) { setStateNow(res.state); return; }
      const priorForm = state.modelsSetup;
      setStateNow(res.state);
      saveModelsSetup(res.save, priorForm);
    },
    onModelsSetupClose: (): void => {
      typedSetupKey = null;
      const closed = setupCancel(state);
      if (closed !== null) setStateNow(closed);
    },
    // C28: output scrollback — pure state transitions (see state.ts).
    onScrollBy: (delta: number, maxScroll: number): void =>
      setStateNow(scrollBy(state, delta, maxScroll)),
    onScrollToTop: (): void => setStateNow(scrollToTop(state)),
    onScrollToBottom: (): void => setStateNow(scrollToBottom(state)),
    // Mouse selection (opt-in — mouse tracking enabled): pure state
    // transitions (see state.ts) gated by the drag flag (mouse-gate.ts) —
    // a motion is ignored unless a press is in flight. The App maps the
    // terminal cell to a content anchor; the clipboard is the driver's job
    // — /copy reads the selection and writes it through the injected
    // adapter (clipboard.ts).
    ...mouseGate,
  };

  // C27: terminal mouse-wheel forwarding so wheel/trackpad events reach the
  // input parser. The DRIVER owns the terminal: enable once here (never
  // inside a component — a raw write would corrupt the frame stream).
  //
  // OFF BY DEFAULT (selection-friendly): with a mouse-tracking mode active
  // the terminal forwards pointer events to the app INSTEAD of doing its
  // own highlight-and-copy, so native text selection dies. The default
  // stays off — but it is now PERSISTENTLY CONFIGURABLE: the `mouse` key of
  // ~/.tre/tui.json (the TUI's permanent home) turns it on without an env
  // var, and the env vars override the file either way for a one-off
  // launch (mouseTrackingEnabled, mouse.ts — the single source of truth;
  // the App receives the same value as a prop so routing and the modes can
  // never disagree):
  //   TRE_NO_MOUSE=1 → off (legacy opt-out, wins over everything)
  //   TRE_MOUSE=1    → on  (legacy opt-in)
  //   otherwise      → ~/.tre/tui.json "mouse" (default false)
  //
  // TWO modes, not one: 1006 is only the SGR *report format* — in
  // xterm-compatible terminals it enables NO mouse reporting on its own, so
  // a trackpad wheel is never forwarded and scrolling appears dead. 1002
  // (button-event tracking) is the base mode that actually makes the
  // terminal send events (wheel = button 64/65 press+release); 1006 then
  // shapes them as SGR `CSI < b ; x ; y M/m`, which the app parses. 1002 is
  // chosen over 1003 (any-event) so plain pointer motion is NOT reported —
  // less noise, and clicks/drags are still swallowed by the app.
  const mouseEnabled = mouseTrackingEnabled(process.env, tuiConfig.mouse);
  let mouseMode = false;
  if (mouseEnabled) {
    process.stdout.write("\u001b[?1002h\u001b[?1006h");
    mouseMode = true;
  }
  const restoreMouseMode = (): void => {
    if (mouseMode) {
      mouseMode = false;
      process.stdout.write("\u001b[?1006l\u001b[?1002l");
    }
  };
  // C28: restore the terminal on EVERY death path, not just the finally
  // above. 'exit' fires on process.exit / uncaught errors / normal exit;
  // SIGTERM/SIGHUP (service manager, terminal close) default to a bare
  // kill, so route them through process.exit to run the 'exit' handlers.
  // (SIGKILL can't run anything — nothing to be done; the pty_feed
  // watchdog's kill -9 is the only one we hit, and it tears the PTY down.)
  process.on("exit", restoreMouseMode);
  process.on("SIGTERM", () => forceExitWithEpisodeReap(143));
  process.on("SIGHUP", () => forceExitWithEpisodeReap(129));

  app = render(React.createElement(App, { state, mouseEnabled, ...handlers }), { exitOnCtrlC: false });

  // C25: React's DEV build fills Node's unbounded performance (User-Timing)
  // buffer with one entry per component render — the 40MB/turn heap growth
  // behind the 2GB OOM crash. Sweep it so long sessions stay flat.
  const stopPerfSweep = startPerfEntrySweep();

  // Telegram poller: start only when setup is done (a config exists). The
  // timer is unref'd so it never keeps the process alive on its own, and it
  // is cleared on every exit path below.
  let telegramStopped = false;
  const stopTelegram = (): void => {
    telegramStopped = true;
    if (telegramTimer !== undefined) {
      clearTimeout(telegramTimer);
      telegramTimer = undefined;
    }
  };
  if (telegram.enabled && !opts.noTelegram) {
    telegramInfo(`telegram: polling every ${TELEGRAM_POLL_MS / 1000}s (reply via bot)`);
    // Self-rescheduling setTimeout (not setInterval): the next tick is only
    // armed after the previous one settles, so a slow poll (a 429 sleep, a
    // hung network) can never overlap the next one — the in-flight guard in
    // telegramTick is the backstop for the same reason.
    const telegramArm = (): void => {
      if (telegramStopped) return; // a tick in flight at stop time must not re-arm
      telegramTimer = setTimeout(() => {
        void telegramTick().finally(telegramArm);
      }, TELEGRAM_POLL_MS);
      telegramTimer.unref?.();
    };
    telegramArm();
  }

  // ── Workers (5s poller) — endpoint visibility ───────────────────────────
  // While the TUI is open, poll the shared on-disk worker registry
  // (~/.tre/workers/, src/cli/workers.ts) every 5s. Each concurrent `tre. run`
  // process on another endpoint writes its WorkerStatus there (the WRITER
  // half of the feature); this poller reads the live set and, when it CHANGES
  // since the last tick, updates state.workers so the `workers` bottom field
  // re-renders. The read is the frozen contract (readWorkerStatuses — never
  // throws; stale entries already dropped); pruneWorkerDir opportunistically
  // deletes stale files so a crashed worker's file does not accumulate.
  //
  // Mirrors the Telegram poller's shape: a self-rescheduling, unref'd
  // setTimeout (never keeps the process alive on its own), started after the
  // Ink app is mounted, and cleared on every exit path (stopWorkersPoller in
  // the finally + the SIGINT force-exit paths). The tick body is wrapped in
  // try/catch (I3): a read/prune failure just means "no update this tick".
  const WORKERS_POLL_MS = 5000;
  let workersTimer: NodeJS.Timeout | undefined;
  let workersStopped = false;
  // The last rendered set's signature — a cheap change detector so an
  // unchanged set does not trigger a re-render (avoid churn every 5s).
  let workersSig = "";
  const stopWorkersPoller = (): void => {
    workersStopped = true;
    if (workersTimer !== undefined) {
      clearTimeout(workersTimer);
      workersTimer = undefined;
    }
  };
  const workersTick = (): void => {
    try {
      const workers: WorkerStatus[] = readWorkerStatuses();
      pruneWorkerDir(); // best-effort cleanup of stale files (I3: no-op on failure)
      const sig = JSON.stringify(workers);
      if (sig !== workersSig) {
        // The set CHANGED (a worker started/finished/updated, or one went
        // stale and dropped) — push it into state and re-render. setState
        // guards the rerender on `mounted`, so a tick racing an unmount is
        // harmless (it updates the state var but never repaints a dead app).
        workersSig = sig;
        setStateNow({ ...state, workers });
      }
    } catch {
      // I3: the poller must NEVER throw — a read/prune failure is swallowed
      // and the next tick retries.
    }
  };
  const workersArm = (): void => {
    if (workersStopped) return; // a tick in flight at stop time must not re-arm
    workersTimer = setTimeout(() => {
      workersTick();
      workersArm();
    }, WORKERS_POLL_MS);
    workersTimer.unref?.();
  };
  workersArm();

  // ── Subtask expiry tick (5s) ────────────────────────────────────────────
  // The `subtasks` field settles to "none" like the `workers` field does
  // when its entries go stale (pruneWorkerDir): once no subtask has been
  // created/marked within SUBTASK_STALE_MS, the field shows "none" until
  // the next subtask activity. The list itself is NOT cleared (the tool's
  // file keeps the full history — `list` still shows it); only the DISPLAY
  // expires. The file's `updatedAt` is refreshed by every create/mark, so
  // "quiet" is exactly "the workstream is over (or abandoned) and nobody
  // is touching it". A list with live items is exempt ONLY WHILE THE RUN
  // THAT PRODUCED THE LAST SUBTASK ACTIVITY IS IN FLIGHT (a long tool
  // call between marks must not blank the field) — the ARM-anchored
  // exemption (audit F1): busyArmed = subtasksBusyArmed(state), i.e. the
  // run's own create/mark armed it. An unrelated later run gets no
  // exemption; a live list from an abandoned workstream follows the same
  // quiet window while idle (or under an unrelated run) and settles to
  // "none" instead of pinning the field forever (audit F2).
  //
  // The poller mirrors the workers poller's shape (self-rescheduling,
  // unref'd, try/catch I3), but the tick's decision is the PURE
  // subtasksPollTick (state.ts): file-snapshot-only signature + derived-
  // flag comparison against the live state — the audit F1b self-heal
  // (an out-of-band flip of state.subtasksExpired no longer desyncs the
  // poller permanently) and the rev-model arm-ownership rule (the
  // exemption is bound to the armed activity's WRITE REVISION — exact per
  // write; a newer-rev snapshot disarms the exemption outright, and an
  // older-rev snapshot is never mirrored while the owning run is armed).
  // It only pushes
  // a new state when the file's view and the state disagree, so a quiet
  // session costs one cheap file read per 5s and no re-renders.
  // Sessionless runs (no session path — the tool then keeps the list in
  // memory only) have no file to read: the tick expires from the state's
  // own activity stamp (applyEvent mirrors `details.updatedAt` into
  // state.subtasksUpdatedAt) — audit F3.
  const SUBTASK_STALE_MS = opts.subtasksStaleMs ?? 90_000; // default = WORKER_STALE_MS
  let subtasksTimer: NodeJS.Timeout | undefined;
  let subtasksStopped = false;
  let subtasksSig: string | null = null; // null = not yet evaluated
  const stopSubtasksPoller = (): void => {
    subtasksStopped = true;
    if (subtasksTimer !== undefined) {
      clearTimeout(subtasksTimer);
      subtasksTimer = undefined;
    }
  };
  const subtasksTick = (): void => {
    try {
      // Sessionless runs (no session path) have no file — the tick decides
      // from the state's own activity stamp (audit F3); file-backed runs
      // read the snapshot and reconcile through the pure tick
      // (subtasksPollTick — the F1b self-heal lives there, unit-tested).
      let file: { items: SubtaskInfo[]; updatedAt: number; rev?: number } | null = null;
      if (opts.sessionPath !== undefined) {
        const dir = subtaskDir(opts.home ?? homedir());
        const sid = subtaskKey(canonicalSessionPath(resolve(opts.sessionPath)));
        file = readSubtasks(dir, sid); // I3: never throws (missing → empty list)
      }
      const r = subtasksPollTick({
        state: {
          subtasks: state.subtasks,
          subtasksExpired: state.subtasksExpired,
          subtasksUpdatedAt: state.subtasksUpdatedAt,
          // Audit F1: the exemption belongs to the run that produced the
          // last subtask activity — not to any run in flight.
          busyArmed: subtasksBusyArmed(state),
          // Audit F1b: …and to the SNAPSHOT that activity produced — a
          // list another process wrote (mirrored below) never inherits it.
          // In the rev model the sig is the fallback identity for a
          // legacy rev-0 arm only.
          subtasksArmedSig: state.subtasksArmedSig,
          // Rev model (audit F1c/F1-legacy/F2): the ownership identity is
          // the armed WRITE REVISION — exact per write, unlike a stamp.
          subtasksArmedRev: state.subtasksArmedRev,
          // The rev of the currently mirrored list (a pushed field the
          // self-healing comparison checks).
          subtasksRev: state.subtasksRev,
        },
        file,
        lastSig: subtasksSig,
        now: Date.now(),
        staleMs: SUBTASK_STALE_MS,
      });
      // Rev model: the snapshot on disk SUPERSEDED the armed write — a rev
      // strictly newer than the armed one (a foreign write, whatever its
      // content). An older-rev snapshot never disarms (a lagging read
      // cannot supersede; while this run is armed it is not even mirrored —
      // the tick's lagging-read skip). The exemption is over: clear the
      // arm so the deadline rules alone decide, until the run's NEXT real
      // subtask activity re-arms.
      if (r.disarm && state.subtasksArmedRun !== null) {
        setStateNow({
          ...state,
          subtasksArmedRun: null,
          subtasksArmedSig: "",
          subtasksArmedRev: 0,
        });
      }
      if (r.push) {
        subtasksSig = r.sig;
        // File changes from another process (or a list update) are mirrored
        // too; the expired flag is evaluated from the same snapshot so the
        // renderer cannot retain a stale list after the poller's first tick.
        setStateNow({
          ...state,
          subtasks: r.subtasks,
          subtasksExpired: r.subtasksExpired,
          subtasksUpdatedAt: r.subtasksUpdatedAt,
          // Mirror the snapshot's write identity with the snapshot itself.
          subtasksRev: r.rev,
        });
      }
    } catch {
      // I3: the poller must NEVER throw — a read failure is swallowed and
      // the next tick retries.
    }
  };
  const subtasksArm = (): void => {
    if (subtasksStopped) return; // a tick in flight at stop time must not re-arm
    subtasksTimer = setTimeout(() => {
      subtasksTick();
      subtasksArm();
    }, 5000);
    subtasksTimer.unref?.();
  };
  subtasksArm();

  // ── Elapsed-time tick (1s, armed only while busy) ───────────────────────
  // The header's right-most item is the RUN's elapsed time (runStartedAt →
  // now). Stream events repaint continuously while the model streams, but a
  // LONG TOOL CALL (bash can run minutes) emits no stream events — without
  // a tick the clock would freeze mid-run. So: while busy, repaint once a
  // second (a fresh state reference — the router no-ops on an identical
  // reference, and the elapsed value is computed at RENDER time in app.tsx,
  // so a fresh reference with identical data is exactly what repaints).
  //
  // The timer is ARMED, not always-running: it starts on `agent_start`
  // (the run's first event — the same event that sets runStartedAt) and
  // stops on `agent_end` (the run's last — the same event that clears
  // runStartedAt). While idle there is no pending 1s timer at all — the
  // old always-on version kept a live (unref'd) timer and a no-op repaint
  // pass alive for the whole session, and its `elapsedStopped` flag made it
  // un-armable after any exit path ran. A manual `/compact` is NOT a run
  // (compactNow emits no agent_start/agent_end — only compaction events),
  // so it leaves the clock untouched; the clock follows real runs only.
  // The arm/stop/tick contract itself is unit-tested in
  // test/elapsed-ticker.test.ts.
  const elapsedTicker = makeElapsedTicker({
    shouldPaint: () => state.busy && state.runStartedAt !== null && mounted,
    paint: () => setStateNow({ ...state }), // fresh reference → the router repaints
  });
  const stopElapsedTick = (): void => elapsedTicker.stop();
  const onAgentStart = (): void => elapsedTicker.arm();
  const onAgentEnd = (): void => elapsedTicker.stop();

  // ── approval + executor ──────────────────────────────────────────────────
  const ask: AskApproval =
    opts.deps?.askApproval ??
    ((q: string) =>
      new Promise<boolean>((resolve) => {
        setStateNow(setApproval(state, q, resolve));
      }));
  const executor = opts.buildExecutor(makeInteractiveAsk(ask, NULL_SINKS.err));

  // ── lifecycle ────────────────────────────────────────────────────────────
  const onSigint = (): void => {
    // Fallback for non-raw-mode stdin; in raw mode Ink delivers ctrl+c as
    // a key event (handlers.onCtrlC) instead of a process signal.
    if (state.busy) {
      // F4: first SIGINT aborts; a second within the grace window force-exits.
      const now = Date.now();
      if (now - lastInt < SIGINT_GRACE_MS) {
        stopTelegram();
        stopWorkersPoller();
        stopSubtasksPoller();
        stopElapsedTick();
        restoreMouseMode();
        forceExitWithEpisodeReap(130);
      }
      controller.abort();
      lastInt = now;
    } else {
      stopTelegram(); // process.exit skips the finally below
      stopWorkersPoller();
      stopSubtasksPoller();
      stopElapsedTick();
      restoreMouseMode();
      forceExitWithEpisodeReap(130);
    }
  };
  process.on("SIGINT", onSigint);
  opts.onSigintOwnership?.(true);
  try {
    await app.waitUntilExit();
  } finally {
    stopTelegram();
    stopWorkersPoller();
    stopSubtasksPoller();
    stopElapsedTick();
    restoreMouseMode();
    stopPerfSweep();
    process.off("SIGINT", onSigint);
    opts.onSigintOwnership?.(false);
  }
  return exitCode;
}
