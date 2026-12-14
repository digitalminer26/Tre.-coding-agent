/**
 * WS10 — pure TUI state machine (no Ink, no I/O — unit-testable).
 *
 * The TUI consumes the SAME `AgentEvent` stream the plain CLI prints
 * (D5/D11): `applyEvent` folds one event into a `TuiState`, and the Ink
 * layer is a dumb renderer of that state. Input is handled by the small
 * pure functions at the bottom (char / backspace / history / submit /
 * approval) — the keybinding table itself lives in app.tsx.
 */
import { QUIET_ON_SUCCESS_TOOLS, guardEvidenceNote, guardRetryNote, lengthEndNote, loopStopNote, type AgentEvent, type AgentMessage, type ModelConfig, type ProgressKind, type SubtaskInfo, type Usage, type WorkerStatus } from "../types.js";
import { SUMMARY_MARKER, defaultCompactionReserve, estimateMessageTokens } from "../context/compact.js";
import { sanitizeLoaderErrorMessage, validateModelForSave } from "../config/models.js";
import { renderEditDiff } from "./diff.js";
import { itemLines } from "./lines.js";
import { OPENROUTER_PROVIDER } from "./model-prices.js";
import wrapAnsi from "wrap-ansi";
import cliTruncate from "cli-truncate";
import stringWidth from "string-width";

const oneLine = (s: string, n: number): string => {
  const flat = s.replace(/\s+/g, " ").trim();
  return flat.length > n ? flat.slice(0, n - 1) + "…" : flat;
};

/**
 * C34 — a model as the TUI sees it: the id (wire + switch key) plus the
 * fields the TUI displays or uses for the context field. The FULL ModelConfig
 * (baseUrl, apiKey, compat, temperature) stays in the driver — the state
 * machine is pure and never talks to the wire, so it only carries what it
 * renders. The driver re-resolves the full config by id on a switch.
 */
export interface ModelOption {
  id: string;
  provider: string;
  contextWindow: number;
  maxTokens: number;
  /** The model's compaction reserve (the trigger's headroom). OPTIONAL:
   *  `undefined` (unset) → the TUI falls back to defaultCompactionReserve(window);
   *  a legitimate `0` is preserved (compact as early as possible). */
  compactionReserve?: number;
}

export type TuiItem =
  | { kind: "user"; text: string }
  | {
      kind: "assistant";
      text: string;
      streaming: boolean;
      /** A reasoning model is emitting (or emitted) thinking. */
      thinking: boolean;
      /**
       * Accumulated `thinking_delta` text (the model's reasoning, from the
       * wire's `reasoning_content`). Rendered dimmed above the reply; kept
       * after `done` so the reasoning stays visible. Empty when the model
       * did not think.
       */
      thinkingText: string;
    }
  | {
      kind: "tool";
      id: string;
      name: string;
      argsText: string;
      /** Present for `edit` calls — unified-diff lines (see diff.ts). */
      diff?: string[];
      /**
       * Audit F2: for `subtask` calls, the action captured at
       * tool_execution_start (the tool's schema REQUIRES it). The end
       * handler falls back to it when the result carries no
       * `details.action` (older/custom tools), so an observational
       * `list` is never mistaken for activity.
       */
      subtaskAction?: "create" | "list" | "mark";
      running: boolean;
      resultText?: string;
      isError?: boolean;
      /**
       * D19: set while a quiet (file-access) tool runs. The item is a
       * height-0 placeholder: dropped on success, unhidden on denial so
       * the ✗ + reason is the only file-access line the user ever sees.
       */
      hidden?: boolean;
    }
  | { kind: "compaction"; tokensBefore: number; messagesKept: number; summaryChars: number }
  | { kind: "error"; text: string }
  /**
   * Slash-command feedback (dim line in the output area). `startup` marks
   * the startup behavior block — it renders in COLOR (cyan header, green
   * labels) instead of all-dim; see `itemLines` in lines.ts.
   */
  | { kind: "info"; text: string; startup?: boolean };

export interface TuiState {
  items: TuiItem[];
  /** Current input line. */
  input: string;
  /**
   * Cursor position in `input` (0..input.length): where the next typed
   * character lands. The input row renders the type cursor (▍) at this
   * position, so its location is visible while editing.
   */
  cursorPos: number;
  /** Submitted prompts, oldest first (↑/↓ navigation). */
  history: string[];
  /** Index into `history` while navigating; null = typing a new line. */
  historyIdx: number | null;
  /** A runTurn is in flight (agent_start…agent_end). */
  busy: boolean;
  /**
   * Epoch ms the CURRENT run started (agent_start), or null when idle.
   * The header shows the elapsed time (`Date.now() − runStartedAt`) as its
   * right-most item while busy. Set/cleared by applyEvent (agent_start /
   * agent_end) — every run exit path emits agent_end (the loop's contract:
   * runAgent throws if the generator ends without it), so the clock cannot
   * get stuck.
   */
  runStartedAt: number | null;
  /** Current turn number (turn_start). */
  turn: number;
  /**
   * A tool-approval question is pending (D8). The TUI renders it and
   * routes the next y/n key to `resolve`.
   */
  approval: { question: string; resolve: (ok: boolean) => void } | null;
  /**
   * docs/24 §2.1/§2.3 — degraded boot: the TUI started without a configured
   * endpoint (placeholder model + empty catalog). While true, the turn
   * guard in `submitInput` refuses every LLM turn (no stream call is ever
   * attempted against the placeholder); non-LLM slash commands still work.
   * Wave 2's `/models-setup` hot-swap clears it (via `applyModelSwitch`).
   * Optional — absent/false = a configured endpoint (the pre-feature
   * default); `makeInitialState` always seeds it explicitly.
   */
  degraded?: boolean;
  modelLabel: string;
  /**
   * C34: the model catalog (light: id + the fields the TUI shows/switches)
   * from models.json. Feeds `/models` (list + switch). The driver seeds it;
   * the full ModelConfig (baseUrl, apiKey, compat) stays in the driver, which
   * re-resolves on a switch. Empty when no catalog was supplied.
   */
  models: ModelOption[];
  /**
   * OpenRouter pricing for the catalog rows (model id → $/1M tokens),
   * resolved by the DRIVER (model-prices.ts — a TTL cache file + fail-open
   * fetch; the state machine never does I/O). Rendered as a row suffix on
   * the OpenRouter entries of the model picker + the `/models` list report
   * (priceSuffix); empty/absent → the rows render exactly as before (no
   * suffix). Never part of ModelOption — the catalog mirrors models.json,
   * and prices are not in models.json.
   */
  modelPrices: Record<string, { in: number; out: number }>;
  /** D15: field keys shown in the reserved bottom lines, in order.
   *  C32: seeded from the persisted config (~/.tre/tui.json) and saved
   *  back by the driver after every `/display-bottom` change. */
  bottom: string[];
  /** D16: selected candidate in the slash-command menu (null = first). */
  suggestIdx: number | null;
  /**
   * C38: the interactive model picker is open — `models[index]` is the
   * highlighted entry (null = closed). Opened by bare `/models` (on the
   * active model's row); ↑/↓ move the highlight (modelPickerNav), enter
   * switches to the highlighted model (modelPickerConfirm), esc closes
   * without switching (modelPickerClose). While open the input is locked,
   * exactly like a pending approval.
   */
  modelPicker: number | null;
  /**
   * The `/display-bottom` field picker (the bottomFields modal): the
   * highlighted row index into BOTTOM_FIELDS (null = closed). Same modal
   * treatment as the model picker: while open the input is locked, ↑/↓
   * move the highlight (bottomFieldsNav), space toggles the highlighted
   * field's selection (bottomFieldsToggle), enter applies the selection
   * (bottomFieldsConfirm), esc closes without applying
   * (bottomFieldsClose). The picker renders above the top separator
   * (bottomFieldsMenu) — one row per field, checked when selected, with a
   * leading `*` on the row the current selection starts with.
   */
  bottomFields: number | null;
  /**
   * docs/24 §2.2 — the `/models-setup` form (null = closed). While open the
   * input is locked like a picker (submitInput refuses; app.tsx routes the
   * keys to the `setup*` functions). `maskedKey` is true while `apiKey` is
   * the untouched prefill — the field then shows `•`s, the raw prefill key
   * NEVER enters this state (only `maskedLast4` for display linking), and
   * submit preserves the on-disk key (the driver merges it back). Typing in
   * the apiKey field flips maskedKey=false; the typed value lives in
   * `fields.apiKey` transiently (cleared on close) and is handed to the
   * driver via `modelsSetupSave` — never persisted to items/session/tui.json.
   */
  modelsSetup?: ModelsSetup | null;
  /**
   * The `subtasks` field's EXPIRED flag (the settle-to-"none" behavior —
   * see subtasksExpired): true when the list has gone quiet within the
   * settle window (all done/failed, or live but idle — an abandoned
   * workstream), so the field shows "none" until the next subtask
   * activity. The driver's expiry poller flips it (the list itself is
   * never cleared — only the display); applyEvent resets it to false on
   * real subtask activity (a fresh create/mark re-arms the field
   * immediately; an observational `list` does NOT).
   */
  subtasksExpired: boolean;
  /**
   * The last subtask ACTIVITY stamp (ms) observed from the tool's results
   * (`details.updatedAt` on create/mark, every successful action's write
   * time). The poller normally reads `updatedAt` off the session's list
   * FILE; this mirror covers the sessionless case (the tool keeps the
   * list in memory, no file to read) — the poller falls back to it so an
   * in-memory list still settles to "none". 0 = no subtask activity seen
   * this process. (Audit F3.)
   */
  subtasksUpdatedAt: number;
  /**
   * The RUN the current subtask activity was armed for (audit F1): set to
   * `runStartedAt` when a create/mark (or a content-changing snapshot)
   * re-arms the display, null when no in-flight run has touched the list.
   * The busy exemption then requires `subtasksArmedRun === runStartedAt`:
   * a live list is only protected while the run that produced the last
   * activity is still running. This kills the "unrelated later run keeps
   * an abandoned list alive" hole that sticky expiry only half-closed:
   * the exemption is now anchored to the activity's OWN run, not to the
   * poller's last observation. A new run that does no subtask work has a
   * fresh `runStartedAt` ≠ `subtasksArmedRun` → no exemption. (Audit F1.)
   */
  subtasksArmedRun: number | null;
  /**
   * Audit F1b: the snapshot IDENTITY (`subtaskItemsSig` of the items the
   * armed activity produced) the exemption was armed FOR. The exemption
   * only protects a snapshot that still MATCHES it — when the poller
   * mirrors a list another process wrote (a replacement, not this run's
   * activity), the sig no longer matches and the foreign list cannot
   * inherit this run's exemption, for the whole rest of the run. "" =
   * unarmed. Cleared with `subtasksArmedRun` on `agent_start`.
   */
  subtasksArmedSig: string;
  /**
   * Audit F1c (rev model): the WRITE REVISION (`details.rev` of the armed
   * activity) the arm is bound to — the OWNERSHIP identity, deliberately
   * separate from `subtasksUpdatedAt` (the expiry clock). Content equality
   * is NOT ownership and neither is a timestamp: `updatedAt = Date.now()`
   * collides inside one millisecond (audit F2) and a legacy result's
   * receipt time is never the file's write time (audit F1-legacy) — a
   * monotonic per-write `rev` (bumped by every create/mark under the
   * session lock) is exact. The exemption protects the snapshot whose
   * `rev` equals this value and nothing else. 0 = no write identity
   * (legacy results without `details.rev`, hand-built states): the arm
   * falls back to the content signature (`subtasksArmedSig`).
   */
  subtasksArmedRev: number;
  /**
   * The `rev` of the currently MIRRORED list (`state.subtasks`) — the
   * poller's/applyEvent's write-identity view. Kept in sync with the
   * mirrored snapshot on every push and every activity mirror; 0 = the
   * mirrored list has no write identity (legacy, sessionless, or empty).
   */
  subtasksRev: number;
  /** Cumulative Usage.totalTokens across assistant `done` events. */
  totalTokens: number;
  /** Session token usage, accumulated separately by provider/model id. */
  modelUsage: Record<string, { total: number; promptNew: number; promptCached: number; generated: number }>;
  /** Count of tool executions started (tool_execution_start events). */
  toolCalls: number;
  /**
   * F2 (docs/08 §7) — loop-guard telemetry, session-lifetime (the TUI
   * process; events are not persisted to the JSONL, so this resets on
   * restart — same as the other tallies). `fired` counts the RUNS in which
   * the loop guard (same tool-call batch 3× in a row) fired and the loop
   * auto-retried with an approach-changing nudge (H5) — one per run, no
   * matter how many retries it spent. `recovered` counts the runs that
   * fired a retry and then ended with a clean `stop` — i.e. the model
   * changed approach and the run ended normally (the retry earned its
   * keep). A run that fired but ended `loop` (retry budget spent) or
   * `stall`/`budget`/`length`/`error`/`aborted` did NOT complete — it is
   * counted in `fired`, not `recovered`. Surfaced by `/stats_loop_guard`.
   */
  guardRetry: { fired: number; recovered: number };
  /**
   * F2 — the number of `guard_retry` events in the CURRENT run (reset on
   * `agent_start`). Internal bookkeeping for `guardRetry.recovered`: a run
   * that fires one or more retries and ends with a clean `stop` counts as
   * ONE recovered run, regardless of how many retries it spent. Not
   * surfaced directly.
   */
  guardRetryRunFired: number;
  /**
   * F1 (docs/08 §9, D32) — no-progress telemetry, session-lifetime (same
   * rule as guardRetry: events are not persisted; resets on restart).
   * Per kind: `fired` = RUNS in which the condition was detected at least
   * once (one per run per kind); `recovered` = runs that, after a fire,
   * re-established ground truth before ending (a successful tool call for
   * `no-success`, an EXECUTED bash call — even a failing one — for
   * `no-verification`). A high fire rate with a low recovery rate means the
   * DETECTOR is wrong, not the model — this is the data the mode flip needs.
   * Surfaced by `/stats_progress`.
   */
  progressStats: Record<ProgressKind, { fired: number; recovered: number }>;
  /**
   * F1 — per-run latch for `progressStats` (the counters are per-RUN per
   * kind, so each run contributes at most one fired and one recovered per
   * kind): "idle" (nothing counted yet — the next fire counts `fired`),
   * "fired" (fired counted — the next ground truth counts `recovered`),
   * "recovered" (both counted — nothing more this run; a later fire this
   * run is the SAME run and does not re-count). Reset on `agent_start`.
   */
  progressRunEpisode: Record<ProgressKind, "idle" | "fired" | "recovered">;
  /**
   * The model's context window (tokens) — static, from ModelConfig. Drives
   * the `context` bottom field; 0/absent = unknown (renders "—").
   */
  contextWindow: number;
  /** The model's output cap (maxTokens) — static, from ModelConfig. */
  maxTokens: number;
  /** The model's compaction reserve (the trigger's headroom) — static, from
   *  ModelConfig. OPTIONAL: `undefined` means "unset" (the display falls back
   *  to defaultCompactionReserve(contextWindow)), while `0` is a LEGITIMATE
   *  value ("compact as early as possible") that must be preserved, not
   *  conflated with unset. This mirrors compact.ts's compactionReserve(). */
  compactionReserve?: number;
  /**
   * Estimated tokens of the system prompt (chars/4) — static for the session
   * (the prompt is built once at startup). Feeds the `context` field's
   * breakdown and the `/context` report: the prompt is the fixed floor every
   * turn pays, so it is shown separately from the growing message history.
   * 0 = unknown (no prompt supplied — the TUI always supplies one).
   */
  systemPromptTokens: number;
  /**
   * docs/07 §7 F2 — the system prompt's VARIABLE sections, in tokens
   * (chars/4, the same estimate as `systemPromptTokens`): `ctx` = the
   * project-context files section, `skills` = the skills index section. The
   * fixed base (identity/tools, guidelines, cwd) is the remainder
   * (`systemPromptTokens − ctx − skills`) and is not shown separately.
   * Seeded once at startup by the driver (measured at prompt-build time);
   * 0/0 = unknown (no split supplied) — the `sys` number then renders
   * without the split suffix.
   */
  systemPromptSections: { ctx: number; skills: number };
  /**
   * Estimated tokens of the CURRENT compaction summary (chars/4) — set on
   * each `context_compacted` (the summary is a user message in context, so
   * it is part of contextTokens; this tracks it separately so the breakdown
   * can show system / summary / messages). 0 = no compaction yet.
   */
  summaryTokens: number;
  /**
   * Estimated tokens of the CURRENT context (what the next prompt would
   * start from): the last `done` usage's totalTokens (prompt+completion of
   * the last call), or — after a compaction — the estimate of the new
   * [summary, …kept] context (the event's contextTokens). 0 = unknown
   * (no assistant turn yet).
   */
  contextTokens: number;
  /**
   * docs/07 item 1 — the LAST assistant call's full usage (input, output,
   * cache read/write). null until the first `done` with usage. Feeds the
   * `cache` bottom field and the `/context` report's last-call line.
   */
  lastUsage: Usage | null;
  /** docs/07 item 1 — session-cumulative cached prompt tokens (0 when the
   *  endpoint never reports `prompt_tokens_details.cached_tokens`). */
  cacheReadTotal: number;
  /** docs/07 item 1 — session-cumulative cache-write tokens (0 when the
   *  endpoint never reports them). */
  cacheWriteTotal: number;
  /**
   * docs/07 item 2 — the change in context size on the last `done`/compaction
   * (new − old), or null when it can't be computed (first turn, or the event
   * carried no size). Feeds the `context` field's `+N`/`−N` suffix and the
   * `/context` report's growth line.
   */
  contextDelta: number | null;
  /** docs/07 item 2 — the last up to 8 context deltas (a compaction resets it
   *  to `[delta]` — the pre-compaction trend is not comparable to after). The
   *  turns-until-compaction prediction uses the MEAN, so one noisy turn doesn't
   *  wreck the estimate. */
  deltaHistory: number[];
  /** docs/07 item 4 — how many times compaction has fired this session.
   *  0 = none yet. Feeds the `context` field's `×N` suffix and the `/context`
   *  report's history line. */
  compactionCount: number;
  /** docs/07 item 4 — the LAST compaction event (what it compressed, how much
   *  it kept, whether it degraded to the rule-based fallback). null until the
   *  first `context_compacted`. */
  lastCompaction: {
    tokensBefore: number;
    messagesKept: number;
    summaryChars: number;
    degraded: boolean;
  } | null;
  /**
   * docs/07 §7 F1 — how the CURRENT context's message tokens break down by
   * origin: `tools` = tool results, `model` = assistant text + thinking +
   * tool-call arguments, `user` = user input (compaction summaries excluded
   * — they are the `summary` bucket). Each number is the char/4 estimate
   * (estimateMessageTokens, the same estimator the compaction trigger uses)
   * SCALED so the three parts sum to the breakdown's `msgs` number
   * (contextTokens − sys − summary) within ±1 per bucket (each part is
   * independently rounded) — the raw estimates sum to the char/4 history
   * estimate, which is less accurate than the usage-derived msgs total, so
   * the split is normalized to it. null = unknown (no message snapshot yet
   * — the bare `msgs N` renders without the suffix).
   */
  msgSplit: MsgSplit | null;
  /** Static labels the driver supplies (cwd, session, …). */
  info: Record<string, string>;
  /**
   * C28: the CONTENT row the viewport's top edge sits at (absolute in the
   * content), or null = follow the bottom (the default). While pinned, new
   * output lands BELOW the window — the view stays put until the user
   * scrolls back down (a C27 "rows above bottom" offset would drift as
   * output appends). Clamped to the scrollable range at render time.
   */
  viewTop: number | null;
  /**
   * Endpoint visibility: the LIVE worker set from the shared on-disk
   * registry (~/.tre/workers/, src/cli/workers.ts) — one entry per
   * concurrent `tre. run` process on another endpoint. The driver's 5s
   * poller (run.tsx) fills it; the state machine only CARRIES it (it never
   * reads the disk — the TUI stays pure). Feeds the `workers` bottom field.
   */
  workers: WorkerStatus[];
  /**
   * Workstream tracking: the agent's current subtask list (the `subtask`
   * tool's list, src/tools/subtask.ts). The driver's event tap fills it —
   * applyEvent reads `details.subtasks` off every successful `subtask`
   * tool_execution_end (the tool returns the FULL list in details on every
   * action, so the state always mirrors the tool's last result). The state
   * machine never reads the disk — same purity contract as `workers`.
   * Feeds the `subtasks` bottom field. Empty = no subtasks (the agent has
   * not broken the work down yet). On session RESUME the list is stale
   * (events are not replayed) — the next `subtask list` call refreshes it.
   */
  subtasks: SubtaskInfo[];
  /**
   * Mouse selection (opt-in — TRE_MOUSE=1 or the persisted `mouse` config):
   * two ANCHORS in content coordinates — each anchor indexes the item's
   * RENDERED lines (the itemLines output) by line, and that line by DISPLAY
   * column (wide chars count 2 — dispWidth). null = no selection. The anchors
   * are in CONTENT
   * space (item index + rendered line), NOT viewport space, so scrolling
   * (viewTop changes) never moves them; the highlight re-maps them to
   * viewport rows each render. A new turn (agent_start) and a compaction
   * (context_compacted) REPLACE the content — the old anchors would point
   * at different lines, so both events clear the selection. The driver owns
   * the clipboard: /copy reads the selection via selectedText and writes it
   * through the injected adapter (the state machine never touches the
   * terminal or the clipboard).
   */
  selection: { from: SelectionAnchor; to: SelectionAnchor; anchor?: SelectionAnchor } | null;
}

export function makeInitialState(
  modelLabel: string,
  info: Record<string, string> = {},
  window: number = 0,
  maxTokens: number = 0,
  /** C32: bottom fields restored from the persisted config (~/.tre/tui.json). */
  bottom: string[] = [],
  /** Estimated system-prompt tokens (chars/4) — the fixed floor of the context. */
  systemPromptTokens: number = 0,
  /** C34: the model catalog (light) for `/models` — seeded by the driver. */
  models: ModelOption[] = [],
  /** docs/07 §7 F2: the prompt's VARIABLE sections (project context, skills
   *  index) in tokens — seeded once at startup; the `sys` number in the
   *  context field splits on it. 0/0 = unknown → `sys` renders bare. */
  systemPromptSections: { ctx: number; skills: number } = { ctx: 0, skills: 0 },
  /** The model's compaction reserve (the trigger's headroom). OPTIONAL: pass
   *  `undefined` for "unset" (the display falls back to
   *  defaultCompactionReserve(window)); a legitimate `0` is preserved, not
   *  conflated with unset. */
  compactionReserve?: number,
  /** docs/24 §2.1/§2.3: degraded boot (no endpoint configured) — seeds
   *  `state.degraded`; default false keeps every existing call site's
   *  behavior identical. */
  degraded: boolean = false,
): TuiState {
  return {
    items: [],
    input: "",
    cursorPos: 0,
    history: [],
    historyIdx: null,
    busy: false,
    runStartedAt: null,
    turn: 0,
    approval: null,
    degraded,
    modelLabel,
    bottom,
    suggestIdx: null,
    modelPicker: null,
    modelPrices: {},
    bottomFields: null,
    modelsSetup: null,
    totalTokens: 0,
    modelUsage: {},
    toolCalls: 0,
    guardRetry: { fired: 0, recovered: 0 },
    guardRetryRunFired: 0,
    progressStats: {
      "no-success": { fired: 0, recovered: 0 },
      "no-verification": { fired: 0, recovered: 0 },
    },
    progressRunEpisode: { "no-success": "idle", "no-verification": "idle" },
    contextWindow: window,
    maxTokens,
    compactionReserve,
    systemPromptTokens,
    systemPromptSections,
    summaryTokens: 0,
    contextTokens: 0,
    lastUsage: null,
    cacheReadTotal: 0,
    cacheWriteTotal: 0,
    contextDelta: null,
    deltaHistory: [],
    compactionCount: 0,
    lastCompaction: null,
    msgSplit: null,
    info,
    viewTop: null,
    models,
    selection: null,
    // Endpoint visibility: the driver's workers poller (run.tsx) fills this
    // after mount — it is never a makeInitialState argument (the state
    // machine does no I/O; the poller owns the registry read).
    workers: [],
    // Workstream tracking: filled by applyEvent from the `subtask` tool's
    // results (details.subtasks on tool_execution_end) — same purity
    // contract as `workers` (the state machine never reads the disk).
    subtasks: [],
    subtasksExpired: false,
    subtasksUpdatedAt: 0,
    subtasksArmedRun: null,
    subtasksArmedSig: "",
    subtasksArmedRev: 0,
    subtasksRev: 0,
  };
}

/** Fold one AgentEvent into the state (returns a new state; I3: never throws). */
export function applyEvent(state: TuiState, ev: AgentEvent): TuiState {
  switch (ev.type) {
    case "agent_start":
      // C27/C28: a new run's output is the interesting thing — follow the
      // bottom. The new turn REPLACES the content the selection anchors
      // (item indices shift as items append), so the selection is cleared —
      // a stale selection would highlight the wrong lines (documented: a
      // selection does not survive a new turn).
      // F2: a fresh run starts with no guard-retry fires of its own — the
      // per-run counter resets (the session totals survive).
      // Audit F1: a fresh run also starts UN-ARMED — the subtask busy
      // exemption belongs to the run that does subtask work, so activity
      // from a previous run (even one started in the same millisecond)
      // must not carry over. The arm is set by the first create/mark of
      // THIS run (tool_execution_end → subtasksArmedRun = runStartedAt).
      // Audit F1b: the armed snapshot identity clears with it. Rev model:
      // the armed WRITE REVISION (`subtasksArmedRev`) clears too — the arm
      // is (run, rev); `subtasksRev` (the mirrored list's rev) is NOT a
      // per-run fact and survives with the mirrored list itself.
      return { ...state, busy: true, runStartedAt: Date.now(), viewTop: null, selection: null, guardRetryRunFired: 0, progressRunEpisode: { "no-success": "idle", "no-verification": "idle" }, subtasksArmedRun: null, subtasksArmedSig: "", subtasksArmedRev: 0 };
    case "agent_end": {
      let items = state.items;
      if (ev.stopReason === "error") {
        const last = ev.messages[ev.messages.length - 1];
        const msg =
          last !== undefined && last.role === "assistant" && last.errorMessage
            ? last.errorMessage
            : "provider error";
        items = [...items, { kind: "error", text: `error: ${msg}` }];
      } else if (ev.stopReason === "aborted") {
        items = [...items, { kind: "error", text: "aborted" }];
      } else if (ev.stopReason === "length") {
        items = [...items, { kind: "error", text: lengthEndNote(ev.messages) }];
      } else if (ev.stopReason === "budget") {
        // C26: the loop auto-continues per cycle — reaching "budget" means
        // EVERY cycle was exhausted. Still an outcome, not a dead end: the
        // TUI stays usable and the next prompt starts a new run.
        // C26: name the cycles only when more than one actually ran.
        const cap =
          ev.maxTurns !== undefined
            ? ev.maxCycles !== undefined && ev.maxCycles > 1
              ? `max ${ev.maxTurns} turns × ${ev.maxCycles} cycles`
              : `max ${ev.maxTurns} turns`
            : "turns";
        items = [...items, { kind: "error", text: `budget: ${cap} reached — send another prompt to continue` }];
      } else if (ev.stopReason === "loop") {
        // C26 loop-v2 (audit re-fix 2026-10-27): evidence-driven headline —
        // the old hard-coded "3 times in a row" lied for cycle stops
        // (alternating pattern) and the 12-batch caps. The refused repeat
        // was NOT executed; a new prompt breaks the pattern.
        items = [
          ...items,
          {
            kind: "error",
            text:
              loopStopNote(ev.evidence) +
              " — send another prompt to continue" +
              (ev.evidence ? `\n${guardEvidenceNote(ev.evidence)}` : ""),
          },
        ];
      } else if (ev.stopReason === "progress") {
        // F1 (docs/08 §9, D32): the no-progress ladder ended the run — the
        // model kept acting without measuring (zero-success turns, or same-
        // target edits with nothing run in between). The batch completed
        // normally; a new prompt breaks the pattern (like loop/stall).
        const which =
          ev.progress?.kind === "no-verification"
            ? `the same file was edited ${ev.progress.count} times with nothing run in between`
            : `every tool call failed for ${ev.progress?.count ?? "?"} turns in a row`;
        items = [
          ...items,
          {
            kind: "error",
            text: `progress: stopped — ${which}. Change approach or explain the blocker — send another prompt to continue`,
          },
        ];
      } else if (ev.stopReason === "stall") {
        // The same tool failed 3× with a permission denial within its
        // recent calls (the deterministic sandbox wall — docs/08 H1: the
        // count is windowed, so interleaved successes don't hide it).
        // 2026-10-28 audit fix: the guard fires AFTER the triggering
        // call executed (its result is replaced in-band); only the
        // sequential stall-skip prevents queued calls, and only then
        // does `evidence.skipped` appear. D33: evidence names the tool,
        // the count, and the denial text (the same-error guard's stall
        // says so too).
        const h2 = ev.evidence?.guard === "repeat-failure";
        const h3 = ev.evidence?.guard === "same-error-stall";
        const skipped =
          ev.evidence && "skipped" in ev.evidence && (ev.evidence.skipped ?? 0) > 0
            ? ` ${ev.evidence.skipped} further queued call(s) in the batch were skipped (not executed).`
            : "";
        items = [
          ...items,
          {
            kind: "error",
            text:
              (h3
                ? "stall: the same tool returned the same error 5 times IN A ROW even as the arguments varied — rephrasing does not change the outcome. The error names the cause: read what it points at, change approach, or explain the unresolved failure"
                : h2
                ? "stall: the same tool returned the identical error 3 times within its last 8 calls for identical arguments. Change the operation or explain the unresolved failure"
                : "stall: the same tool failed 3 times with a permission denial within its last 8 calls — the sandbox boundary is deterministic. Change approach (a workspace path / a command the sandbox allows) or re-run with --no-sandbox") +
              skipped +
              " — send another prompt to continue" +
              (ev.evidence ? `\n${guardEvidenceNote(ev.evidence)}` : ""),
          },
        ];
      }
      // F2: this run fired one or more guard retries and ended with a clean
      // `stop` → the model changed approach and the run ended normally (the
      // retry earned its keep). One recovered RUN per run, no matter how
      // many retries it spent. A run that fired but ended `loop` (retry
      // budget spent) or `stall`/`budget`/`length`/`error`/`aborted`
      // (unrelated outcome) did NOT complete — not recovered.
      const recovered =
        state.guardRetryRunFired > 0 && ev.stopReason === "stop"
          ? state.guardRetry.recovered + 1
          : state.guardRetry.recovered;
      // docs/07 §7 F1: `agent_end` carries the run's FINAL context — the
      // authoritative message snapshot the split recomputes from (mid-run
      // `done`s keep the previous split; this refreshes it at least once per
      // prompt). The split is normalized against the CURRENT breakdown's
      // msgs number (contextTokens − sys − summary).
      const msgsTotal = Math.max(0, state.contextTokens - state.systemPromptTokens - state.summaryTokens);
      return {
        ...state,
        busy: false,
        runStartedAt: null,
        approval: null,
        items,
        msgSplit: computeMsgSplit(ev.messages, msgsTotal),
        guardRetry: { ...state.guardRetry, recovered },
        guardRetryRunFired: 0,
      };
    }
    case "turn_start":
      return { ...state, turn: ev.turn };
    case "steer":
      // No-op: the user item was already pushed at submit time (steerInput)
      // — the loop's steer event only confirms delivery. Do NOT double-add.
      return state;
    case "turn_budget":
      // C26: informational — the run continues on a fresh cycle.
      return {
        ...state,
        items: [
          ...state.items,
          {
            kind: "info",
            text: `turn budget (${ev.maxTurns}) reached — continuing (cycle ${ev.cycle}/${ev.maxCycles})`,
          },
        ],
      };
    case "guard_retry":
      // The loop guard fired (a repeated batch — identical 3× or an
      // alternating cycle pattern); the run auto-retries once with an
      // approach-changing nudge instead of stopping. Informational — the
      // run keeps going (the model must pick a different action).
      // loop-v2 (audit re-fix 2026-10-27): the text names the pattern that
      // fired — the old "3× in a row" lied for cycle fires (and legacy
      // producers without `reason` get the neutral phrasing).
      // F2: count the fire (session total) and mark the current run as
      // having fired (per-run; the recovery is decided at agent_end).
      // `fired` is per-RUN: a run that fires N retries counts once (the
      // recovery question is "did this run get unstuck?", not "how many
      // nudges were sent"). Today maxRetries=1 so this equals the event
      // count, but it stays correct if the budget is raised.
      return {
        ...state,
        items: [
          ...state.items,
          {
            kind: "info",
            // Re-audit fix (2026-10-27): shared guardRetryNote — the old
            // per-surface ternary miscounted (cycle fires said "3×" for a
            // 5-batch pattern; cap fires said "3×" for 12) and described
            // the pattern as "two tool calls" (a batch may hold many).
            text:
              guardRetryNote(ev.reason, ev.repeats) +
              ` (retry ${ev.retry}/${ev.maxRetries})`,
          },
        ],
        guardRetry: {
          ...state.guardRetry,
          fired: state.guardRetryRunFired === 0 ? state.guardRetry.fired + 1 : state.guardRetry.fired,
        },
        guardRetryRunFired: state.guardRetryRunFired + 1,
      };
    case "progress_nudge": {
      // F1 (docs/08 §9, D32): a no-progress condition fired. The transcript
      // line is informational in every mode ("watch" included — the event IS
      // the observation channel); the mode says where the ladder stood.
      // Telemetry: `fired` counts RUNS per kind — the run's FIRST fire of
      // the kind counts (the same per-run rule as guardRetry.fired); fires
      // after a mid-run recovery are the same run and do NOT re-count (the
      // audit finding: episode counting inflated the promotion data).
      const ep = state.progressRunEpisode[ev.kind];
      return {
        ...state,
        items: [
          ...state.items,
          {
            kind: "info",
            text: `no-progress detected (${ev.kind}${
              ev.target !== undefined ? `: ${ev.target}` : ""
            }, ${ev.count}) — mode ${ev.mode}`,
          },
        ],
        progressStats:
          ep === "idle"
            ? {
                ...state.progressStats,
                [ev.kind]: {
                  fired: state.progressStats[ev.kind].fired + 1,
                  recovered: state.progressStats[ev.kind].recovered,
                },
              }
            : state.progressStats,
        progressRunEpisode:
          ep === "idle"
            ? { ...state.progressRunEpisode, [ev.kind]: "fired" }
            : state.progressRunEpisode,
      };
    }
    case "start": {
      // First assistant event of a turn — open a streaming item.
      if (lastAssistantStreaming(state.items)) return state;
      return {
        ...state,
        items: [
          ...state.items,
          { kind: "assistant", text: "", streaming: true, thinking: false, thinkingText: "" },
        ],
      };
    }
    case "text_delta": {
      const items = [...state.items];
      const last = items[items.length - 1];
      if (last !== undefined && last.kind === "assistant" && last.streaming) {
        items[items.length - 1] = { ...last, text: last.text + ev.delta, thinking: false };
      } else {
        items.push({ kind: "assistant", text: ev.delta, streaming: true, thinking: false, thinkingText: "" });
      }
      return { ...state, items };
    }
    case "thinking_delta": {
      // Accumulate the reasoning text (the wire's `reasoning_content`):
      // before, only the `thinking` flag was set, so the TUI showed a static
      // "thinking…" hint and the actual thinking was never visible.
      const items = [...state.items];
      const last = items[items.length - 1];
      if (last !== undefined && last.kind === "assistant" && last.streaming) {
        items[items.length - 1] = { ...last, thinking: true, thinkingText: last.thinkingText + ev.delta };
      } else {
        items.push({ kind: "assistant", text: "", streaming: true, thinking: true, thinkingText: ev.delta });
      }
      return { ...state, items };
    }
    case "toolcall_start":
    case "toolcall_delta":
      return state; // arguments stream in silently — shown at execution start
    case "done": {
      // Close the streaming item. The live "thinking" flag clears, but the
      // accumulated thinkingText STAYS — the reasoning is part of the
      // record (the plain CLI prints nothing; the TUI shows it dimmed).
      // D15: tally usage for the optional `tokens` bottom field.
      const used = ev.message.usage?.totalTokens ?? 0;
      // docs/07 item 2: the context grew by (new − old) on this turn —
      // computed only when the new size is known (usage present) AND the old
      // size was known (a prior turn/compaction set contextTokens). First
      // turn or a usage-less endpoint → no delta (null), no history change.
      const newContext = used > 0 ? used : state.contextTokens;
      const delta =
        used > 0 && state.contextTokens > 0 ? newContext - state.contextTokens : null;
      return {
        ...state,
        totalTokens: state.totalTokens + used,
        modelUsage: (() => {
          const id = ev.message.model;
          const prior = state.modelUsage[id] ?? { total: 0, promptNew: 0, promptCached: 0, generated: 0 };
          const usage = ev.message.usage;
          if (!usage) return state.modelUsage;
          const promptCached = Math.min(usage.input, usage.cacheRead ?? 0);
          const next = {
            total: prior.total + usage.totalTokens,
            promptNew: prior.promptNew + usage.input - promptCached,
            promptCached: prior.promptCached + promptCached,
            generated: prior.generated + usage.output,
          };
          return { ...state.modelUsage, [id]: next };
        })(),
        // The last call (prompt + completion) is a close proxy for
        // the context size the NEXT prompt starts from — the same number
        // the compaction trigger (shouldCompact) compares against the
        // window. No usage (some endpoints) → keep the previous estimate.
        contextTokens: newContext,
        contextDelta: delta,
        deltaHistory: delta === null ? state.deltaHistory : [...state.deltaHistory, delta].slice(-8),
        // docs/07 item 1: keep the last call's FULL usage (input/output +
        // cache read/write) for the `cache` field and the report; the
        // cache fields are cumulative across the session. Absent
        // `cached_tokens` (endpoints that don't report it) → 0, and the
        // display treats "no data" as unknown, not a 0% hit rate.
        lastUsage: ev.message.usage ?? state.lastUsage,
        cacheReadTotal: state.cacheReadTotal + (ev.message.usage?.cacheRead ?? 0),
        cacheWriteTotal: state.cacheWriteTotal + (ev.message.usage?.cacheWrite ?? 0),
        items: state.items.map((it) =>
          it.kind === "assistant" && it.streaming ? { ...it, streaming: false, thinking: false } : it,
        ),
      };
    }
    case "tool_execution_start": {
      // D19: quiet (file-access) tools start as hidden placeholders — no
      // line, and no diff work, until the outcome says otherwise.
      const quiet = QUIET_ON_SUCCESS_TOOLS.has(ev.toolCall.name);
      const diff =
        quiet ? undefined : ev.toolCall.name === "edit" ? renderEditDiff(ev.toolCall.arguments) : undefined;
      // Audit F2: remember the subtask action the model asked for (the
      // tool schema requires it). The end handler uses it when the result
      // omits details.action (older/custom tools) so a `list` result is
      // never treated as activity.
      const subtaskAction =
        ev.toolCall.name === "subtask" &&
        (ev.toolCall.arguments.action === "create" ||
          ev.toolCall.arguments.action === "list" ||
          ev.toolCall.arguments.action === "mark")
          ? (ev.toolCall.arguments.action as "create" | "list" | "mark")
          : undefined;
      return {
        ...state,
        // /stats: count every tool execution that started (including the
        // quiet file-access tools that render no line).
        toolCalls: state.toolCalls + 1,
        items: [
          ...state.items,
          {
            kind: "tool",
            id: ev.toolCall.id,
            name: ev.toolCall.name,
            argsText: oneLine(JSON.stringify(ev.toolCall.arguments), 120),
            diff,
            ...(subtaskAction !== undefined ? { subtaskAction } : {}),
            running: true,
            ...(quiet ? { hidden: true } : {}),
          },
        ],
      };
    }
    case "tool_execution_update":
      // Long tool stdout previews: keep the last one as a live detail line.
      return withRunningTool(
        state,
        (t) => ({ ...t, resultText: oneLine(ev.text, 200) }),
        ev.toolCallId,
      );
    case "tool_execution_end": {
      // F1 (docs/08 §9, D32) — recovery tracking FIRST (this case early-
      // returns on every quiet-tool path). Ground truth closes the run's
      // recovery slot: any SUCCESSFUL call recovers "no-success"; an
      // EXECUTED bash call — even a failing one — recovers
      // "no-verification" (the reset keys on execution, so a gate-blocked
      // bash, `details.notExecuted`, does not). The latch then goes
      // "recovered": the run has contributed its one fired + one recovered
      // for the kind, and neither re-counts for the rest of the run.
      {
        const eps = state.progressRunEpisode;
        const rec: Partial<Record<ProgressKind, boolean>> = {};
        if (eps["no-success"] === "fired" && ev.result.isError !== true)
          rec["no-success"] = true;
        if (
          eps["no-verification"] === "fired" &&
          ev.result.toolName === "bash" &&
          ev.result.details?.notExecuted !== true
        )
          rec["no-verification"] = true;
        if (rec["no-success"] === true || rec["no-verification"] === true) {
          state = {
            ...state,
            progressRunEpisode: {
              ...eps,
              ...(rec["no-success"] === true ? { "no-success": "recovered" } : {}),
              ...(rec["no-verification"] === true ? { "no-verification": "recovered" } : {}),
            },
            progressStats: {
              ...state.progressStats,
              ...(rec["no-success"] === true
                ? {
                    "no-success": {
                      fired: state.progressStats["no-success"].fired,
                      recovered: state.progressStats["no-success"].recovered + 1,
                    },
                  }
                : {}),
              ...(rec["no-verification"] === true
                ? {
                    "no-verification": {
                      fired: state.progressStats["no-verification"].fired,
                      recovered: state.progressStats["no-verification"].recovered + 1,
                    },
                  }
                : {}),
            },
          };
        }
      }
      const text = oneLine(ev.result.content.map((c) => c.text).join(" "), 200);
      if (QUIET_ON_SUCCESS_TOOLS.has(ev.result.toolName)) {
        if (ev.result.isError === true) {
          // Denial — the one file-access event worth showing (unhide in place).
          return withRunningTool(
            state,
            (t) => ({ ...t, running: false, hidden: false, resultText: text, isError: true }),
            ev.toolCallId,
          );
        }
        // Success — drop the placeholder entirely (no line at all).
        const removed = state.items.findIndex((it) => it.kind === "tool" && it.id === ev.toolCallId);
        const remap = (a: SelectionAnchor): SelectionAnchor | null =>
          a.itemIndex === removed ? null : { ...a, itemIndex: a.itemIndex - (removed < a.itemIndex ? 1 : 0) };
        const from = state.selection === null ? null : removed < 0 ? state.selection.from : remap(state.selection.from);
        const to = state.selection === null ? null : removed < 0 ? state.selection.to : remap(state.selection.to);
        const anchor = state.selection === null ? null : removed < 0 ? (state.selection.anchor ?? state.selection.from) : remap(state.selection.anchor ?? state.selection.from);
        return {
          ...state,
          items: state.items.filter((it) => !(it.kind === "tool" && it.id === ev.toolCallId)),
          selection: from === null || to === null || anchor === null ? null : { from, to, anchor },
        };
      }
      // The `subtask` tool returns its FULL list in `details.subtasks` on
      // every successful action (create/list/mark) — the TUI mirrors it into
      // state.subtasks so the `subtasks` bottom field re-renders. Error
      // results carry no details (the list is unchanged) — skipped. Real
      // ACTIVITY (create/mark) also UN-EXPIRES the field (subtasksExpired →
      // false) and ARMS the display for the current run
      // (subtasksArmedRun = runStartedAt): the settle window restarts from
      // this write, and the busy exemption belongs to THIS run only. An
      // observational `list` refreshes the snapshot but must NOT re-arm it
      // — the file's updatedAt is unchanged by a read, and un-expiring
      // there pinned a settled list on screen forever (audit F1).
      // ACTION RESOLUTION (audit F2), in order of trust:
      //  1. `details.action` — the current tool tags every result;
      //  2. the action captured at tool_execution_start (the schema
      //     REQUIRES it) — covers older/custom tools that omit it, so a
      //     `list` result is never mistaken for activity;
      //  3. no start event and no tag (replays, exotic producers) → a
      //     conservative CONTENT-CHANGE heuristic: a snapshot that differs
      //     from what's displayed is an update; an identical one is a read.
      // `details.updatedAt` (the write time of the list the result mirrors)
      // is stamped into state.subtasksUpdatedAt — the poller's fallback
      // activity clock for sessionless in-memory lists (audit F3);
      // activity without a stamp falls back to the receipt time (audit A3).
      // `details.rev` (the write REVISION of the list the result mirrors)
      // is the OWNERSHIP identity — kept strictly separate from the clock
      // (rev model, DESIGN.md): the receipt time is never an ownership key
      // (audit F1-legacy), and a wall-clock stamp cannot separate two
      // identical writes in one millisecond (audit F2). A result without a
      // rev (legacy/custom tool) arms with NO write identity → the arm
      // falls back to the content signature.
      let subtasks: SubtaskInfo[] | null = null;
      let subtaskActivity = false;
      let subtaskUpdatedAt: number | null = null;
      let subtaskRev: number | null = null;
      if (ev.result.toolName === "subtask" && ev.result.isError !== true) {
        const d = ev.result.details;
        if (d !== undefined && Array.isArray(d.subtasks)) {
          const norm = normalizeSubtaskList(d.subtasks);
          if (norm !== null) {
            subtasks = norm; // null is unreachable: Array.isArray above
            const tagged = typeof d.action === "string" ? (d.action as string) : null;
            if (tagged !== null) {
              // `list` is observational; anything the tool reports (even an
              // unknown action) is activity.
              subtaskActivity = tagged !== "list";
            } else {
              let startAction: string | undefined;
              for (let i = state.items.length - 1; i >= 0; i--) {
                const it = state.items[i]!;
                if (it.kind === "tool" && it.id === ev.toolCallId && it.name === "subtask") {
                  startAction = it.subtaskAction;
                  break;
                }
              }
              if (startAction !== undefined) {
                subtaskActivity = startAction !== "list";
              } else {
                // Audit F2 fallback: unknown action, no start capture —
                // only a CONTENT change counts as activity (an identical
                // re-read must not re-arm the settle window).
                subtaskActivity =
                  JSON.stringify(norm) !== JSON.stringify(state.subtasks);
              }
            }
            // The write revision (rev > 0) of the mirrored snapshot; a
            // legacy/custom result carries none → null (no identity).
            subtaskRev =
              typeof d.rev === "number" && Number.isFinite(d.rev) && d.rev > 0
                ? Math.round(d.rev)
                : null;
            if (typeof d.updatedAt === "number" && Number.isFinite(d.updatedAt)) {
              subtaskUpdatedAt = d.updatedAt;
            } else if (subtaskActivity) {
              // Audit A3: a legacy/custom result (no updatedAt) is still
              // real activity — stamp the RECEIPT time so the settle
              // window starts from this moment. Without it the field
              // keeps the previous (possibly 0) stamp and the fresh list
              // dies on the next poll tick. applyEvent already reads the
              // clock for agent_start (runStartedAt), so this stays in
              // convention. Rev model (audit F1-legacy): this receipt
              // time is the CLOCK ONLY — the arm's identity is
              // `subtasksArmedRev`, never this value, so the file's own
              // (different) write time no longer breaks the exemption.
              subtaskUpdatedAt = Date.now();
            }
          }
        }
      }
      const ended = withRunningTool(
        state,
        (t) => ({ ...t, running: false, resultText: text, isError: ev.result.isError === true }),
        ev.toolCallId,
      );
      // Audit R1 (2026-10-29): no item matched the id — a producer emitted
      // an end without a start (the batch-shape skips: trimmed/duplicate
      // calls get synthetic results in call order, never a start). The old
      // running-item fallback stamped this notice onto an unrelated
      // still-running sibling; withRunningTool is now exact-match, so a
      // ghost APPENDS a finished line here instead — the skip stays
      // visible (✗ + reason) and the sibling keeps running untouched.
      // (withRunningTool returns the SAME state object on a no-match.)
      const endedGhost: TuiState =
        ended === state
          ? {
              ...state,
              items: [
                ...state.items,
                {
                  kind: "tool",
                  id: ev.toolCallId,
                  name: ev.result.toolName,
                  argsText: "",
                  running: false,
                  resultText: text,
                  isError: ev.result.isError === true,
                },
              ],
            }
          : ended;
      if (subtasks === null) return endedGhost;
      // Audit cycle-1 finding 3: an OBSERVATIONAL snapshot (a `list`
      // result) is another ingress path for a snapshot into the mirrored
      // view — exactly like the poller's tick — so it must go through the
      // SAME ownership reconciliation. The poller's lagging-read skip and
      // supersede-disarm are not enough while applyEvent accepts any list
      // unconditionally and preserves the arm: accepting an older snapshot
      // here left precisely the reviveable arm F3 is about (arm A rev 5,
      // list result rev 4 accepted, exact restore of A re-exempts), and
      // accepting a newer one left a stale arm that an exact restore could
      // revive. Reconcile only while the CURRENT run's arm is in effect
      // (the run-arm gate of subtasksBusyArmed) and the arm has a rev
      // identity; real ACTIVITY (create/mark) is the run's own new write
      // and re-arms outright, and a legacy rev-0 arm cannot order writes.
      // Tool-completion bookkeeping (`ended`) is applied in every case.
      if (
        !subtaskActivity &&
        state.busy &&
        state.subtasksArmedRun !== null &&
        state.subtasksArmedRun === state.runStartedAt &&
        state.subtasksArmedRev > 0
      ) {
        const obsRev = subtaskRev ?? 0;
        if (obsRev < state.subtasksArmedRev) {
          // Older-than-armed observation (a read that raced the armed
          // write, or a rollback read): NOT accepted — the display keeps
          // the owned snapshot, the arm survives for the real write, and
          // the older content is never staged for a later "exact restore"
          // to revive. (Same rule as the poller's lagging-read skip.)
          return ended;
        }
        if (obsRev > state.subtasksArmedRev) {
          // A newer committed write superseded the armed one: accept the
          // snapshot AND clear the arm (the poller's disarm rule) — the
          // exemption belongs to the armed write, and once the session
          // holds a newer write it is over, so a later exact restore of
          // the armed content cannot revive it.
          return {
            ...ended,
            subtasks,
            subtasksRev: obsRev,
            subtasksArmedRun: null,
            subtasksArmedSig: "",
            subtasksArmedRev: 0,
            ...(subtaskUpdatedAt !== null ? { subtasksUpdatedAt: subtaskUpdatedAt } : {}),
          };
        }
        // obsRev === armedRev → the armed write itself: mirror, keep the
        // arm (falls through to the normal path below).
      }
      return {
        ...ended,
        subtasks,
        ...(subtaskActivity
          ? {
              subtasksExpired: false,
              subtasksArmedRun: state.runStartedAt,
              // Audit F1b: the arm is bound to the snapshot this activity
              // produced — the exemption only protects THAT list, not any
              // list the poller happens to show while the run is in
              // flight. Rev model (audit F1c/F1-legacy/F2): the identity
              // is the write REVISION (`details.rev`); 0 = a legacy result
              // with no rev → the content signature (`subtasksArmedSig`)
              // is the best available identity.
              subtasksArmedSig: subtaskItemsSig(subtasks),
              subtasksArmedRev: subtaskRev ?? 0,
            }
          : {}),
        // The mirrored snapshot's write identity moves with the mirror
        // (activity OR an observational list read — state.subtasks is
        // being replaced either way); a snapshot with no rev is rev 0.
        subtasksRev: subtaskRev ?? 0,
        ...(subtaskUpdatedAt !== null ? { subtasksUpdatedAt: subtaskUpdatedAt } : {}),
      };
    }
    case "context_compacted": {
      // docs/07 item 2: the compaction SHRINKS the context — the delta is
      // (new − old), a large NEGATIVE number, recorded only when the event
      // carries the new estimate (ev.contextTokens) AND the old size was
      // known. It RESETS the delta history to [delta]: the pre-compaction
      // trend is not comparable to the post-compaction one.
      const delta =
        ev.contextTokens !== undefined && state.contextTokens > 0
          ? ev.contextTokens - state.contextTokens
          : null;
      return {
        ...state,
        // The context is now [summary, …kept] — the estimate the event
        // carries is what the next prompt starts from (pre-event usage
        // would overstate it). Event without the field → keep the last
        // usage-based estimate.
        contextTokens: ev.contextTokens ?? state.contextTokens,
        contextDelta: delta,
        deltaHistory: delta === null ? state.deltaHistory : [delta],
        // docs/07 item 4: how often compaction has fired + what the LAST one
        // did (so the report can show the compression, and flag a degraded
        // rule-based fallback).
        compactionCount: state.compactionCount + 1,
        lastCompaction: {
          tokensBefore: ev.tokensBefore,
          messagesKept: ev.messagesKept,
          summaryChars: ev.summaryChars,
          degraded: ev.degraded === true,
        },
        // The summary is a user message in the new context — track its size
        // separately so the context breakdown can show system / summary /
        // messages. Estimate from the summary's char count (chars/4, the
        // same estimator the loop uses).
        summaryTokens: Math.ceil(ev.summaryChars / 4),
        // docs/07 §7 F1: the compaction REPLACED the message history — the
        // old split is stale, and the event carries no kept-messages
        // snapshot (only counts), so the split drops to unknown until the
        // next `agent_end` recomputes it from the new context. A stale
        // split would misdescribe the new context; unknown renders bare.
        msgSplit: null,
        // The compaction REPLACES the context content (older messages are
        // summarized away) — the selection's anchors would point into
        // content that no longer exists in the context, so the selection is
        // cleared (documented: a selection does not survive a compaction).
        selection: null,
        items: [
          ...state.items,
          {
            kind: "compaction",
            tokensBefore: ev.tokensBefore,
            messagesKept: ev.messagesKept,
            summaryChars: ev.summaryChars,
          },
        ],
      };
    }
    case "compaction_skipped": {
      // compactNow fired (or was forced) but nothing could be compacted —
      // the context is UNCHANGED. The TUI's sinks are nulled, so this event
      // is the only channel that surfaces the skip; render it as a note
      // item (the same treatment as the other compactNow diagnostics).
      return { ...state, items: [...state.items, { kind: "info", text: ev.reason }] };
    }
    default:
      return state;
  }
}

/**
 * Apply `fn` to the tool item whose id matches. EXACT-MATCH ONLY (audit
 * R1, 2026-10-29): the old defensive fallback stamped `fn` onto the most
 * recent still-running tool item when the id matched nothing — but the
 * loop has producers whose end events have NO matching start (the
 * batch-shape skips: a trimmed/duplicate call gets its synthetic
 * tool_execution_end in call order, never a start), so the fallback
 * transiently stamped a skip notice onto an unrelated running sibling
 * (wrong ✗/✓, wrong resultText on a live tool line). An unknown id is a
 * no-op here; the end handler decides what a ghost deserves (see the
 * `tool_execution_end` case: it appends a finished item instead).
 */
function withRunningTool(
  state: TuiState,
  fn: (t: Extract<TuiItem, { kind: "tool" }>) => Extract<TuiItem, { kind: "tool" }>,
  id: string,
): TuiState {
  const items = [...state.items];
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]!;
    if (it.kind === "tool" && it.id === id) {
      items[i] = fn(it);
      return { ...state, items };
    }
  }
  return state;
}

function lastAssistantStreaming(items: TuiItem[]): boolean {
  const last = items[items.length - 1];
  return last !== undefined && last.kind === "assistant" && last.streaming;
}

// ───────────────────────── input (pure key handling) ─────────────────────────

/** Clamp a cursor position into [0, len] (defensive: stale index). */
const clampCursor = (pos: number, len: number): number =>
  Math.max(0, Math.min(pos, len));

export function inputChar(s: TuiState, ch: string): TuiState {
  if (s.approval) return s; // input locked while an approval is pending
  if (s.modelPicker !== null) return s; // C38: input locked while the model picker is open
  if (s.bottomFields !== null) return s; // input locked while the display-bottom picker is open
  if (s.modelsSetup) return s; // input locked while the models-setup form is open (keys route to setup* in app.tsx)
  const pos = clampCursor(s.cursorPos, s.input.length);
  const input = s.input.slice(0, pos) + ch + s.input.slice(pos);
  return { ...s, input, cursorPos: pos + ch.length, historyIdx: null };
}

export function inputBackspace(s: TuiState): TuiState {
  if (s.approval) return s;
  if (s.modelPicker !== null) return s; // C38: input locked while the model picker is open
  if (s.bottomFields !== null) return s; // input locked while the display-bottom picker is open
  if (s.modelsSetup) return s; // input locked while the models-setup form is open (keys route to setup* in app.tsx)
  const pos = clampCursor(s.cursorPos, s.input.length);
  if (pos === 0) return s; // nothing before the cursor to delete
  const input = s.input.slice(0, pos - 1) + s.input.slice(pos);
  return { ...s, input, cursorPos: pos - 1, historyIdx: null };
}

/**
 * Move the cursor left (dir -1) or right (dir 1). No-op at either end.
 * (The cursor is a column into `input`, not a display column — movement is
 * per code unit; the row is truncated for display, but the full string is
 * what the cursor addresses.)
 */
export function inputMove(s: TuiState, dir: -1 | 1): TuiState {
  if (s.approval) return s;
  if (s.modelPicker !== null) return s; // C38: input locked while the model picker is open
  if (s.bottomFields !== null) return s; // input locked while the display-bottom picker is open
  if (s.modelsSetup) return s; // input locked while the models-setup form is open (keys route to setup* in app.tsx)
  const pos = clampCursor(s.cursorPos, s.input.length) + dir;
  if (pos < 0 || pos > s.input.length) return s;
  return { ...s, cursorPos: pos };
}

/** dir: -1 = up (older), 1 = down (newer); below the newest → fresh line. */
export function inputHistory(s: TuiState, dir: -1 | 1): TuiState {
  if (s.history.length === 0) return s;
  if (s.historyIdx === null) {
    if (dir === 1) return s; // nothing newer than the fresh line
    const line = s.history[s.history.length - 1]!;
    return { ...s, historyIdx: s.history.length - 1, input: line, cursorPos: line.length };
  }
  const next = s.historyIdx + dir;
  if (next < 0) return { ...s, historyIdx: null, input: "", cursorPos: 0 };
  if (next >= s.history.length) return s;
  const line = s.history[next]!;
  return { ...s, historyIdx: next, input: line, cursorPos: line.length };
}

/**
 * Enter: null while busy/approving or on an empty line; else the prompt.
 * The DRIVER routes busy submits to `steerInput` (steering) — this function
 * only handles the idle case (a fresh prompt starts a new run).
 */
/**
 * docs/24 §2.3 — the degraded-turn-guard refusal text. Exported so the
 * driver (the Telegram/compact paths in run.tsx, which cannot go through
 * `submitInput`) refuses with the identical wording; wave-3 tests pin the
 * "no model configured" + "/models-setup" substrings against this constant.
 */
export const DEGRADED_REFUSAL =
  "no model configured — configure an endpoint with /models-setup (or edit models.json and restart): prompts are refused while degraded so the placeholder model never reaches the wire.";

/**
 * docs/24 §2.3 — the degraded turn guard, a pure state-machine property:
 * while `state.degraded` (no endpoint configured — the placeholder model),
 * a non-slash submit is REFUSED here: the line is cleared exactly like a
 * normal submit (history kept), an ERROR item carries the refusal, `busy`
 * stays false and NO prompt is returned — the driver never calls the
 * stream, so the placeholder can never reach the wire. Slash lines return
 * `null` (fall through to the driver's `handleSlashCommand` path) — the
 * guard blocks ONLY the LLM turn path; `/stats`, `/help`, `/models`, …
 * keep working while degraded. `/compact` is a slash line too, but it is a
 * model call in disguise — the driver refuses it separately (run.tsx).
 */
export function submitInput(s: TuiState): { state: TuiState; prompt: string } | null {
  if (s.approval !== null || s.modelPicker !== null || s.bottomFields !== null || s.modelsSetup || s.busy) return null; // C38: picker/form open = enter confirms it, not a submit
  const prompt = s.input.trim();
  if (prompt === "") return null;
  if (s.degraded === true && !prompt.startsWith("/")) {
    return {
      state: {
        ...s,
        input: "",
        cursorPos: 0,
        historyIdx: null,
        history: [...s.history, prompt],
        items: [...s.items, { kind: "error" as const, text: DEGRADED_REFUSAL }],
        viewTop: null,
      },
      prompt: "",
    };
  }
  return {
    state: {
      ...s,
      input: "",
      cursorPos: 0,
      historyIdx: null,
      history: [...s.history, prompt],
      busy: true,
      // C27/C28: a fresh prompt's output is the interesting thing — follow
      // the bottom again.
      viewTop: null,
    },
    prompt,
  };
}

export function pushUser(s: TuiState, text: string): TuiState {
  return { ...s, items: [...s.items, { kind: "user", text }] };
}

/**
 * Enter while a run is in flight: STEER. The line is not a new prompt —
 * it is queued by the driver for the running loop and echoed here as a
 * user item (same shape as pushUser: no new item kind, no render change).
 * null when idle, while approving, or for empty/slash lines (the driver
 * owns the /quit-abort path).
 */
export function steerInput(
  s: TuiState,
  text: string,
): { state: TuiState; text: string } | null {
  if (s.approval !== null || !s.busy) return null;
  const t = text.trim();
  if (t === "" || t.startsWith("/")) return null;
  return {
    state: {
      ...s,
      input: "",
      cursorPos: 0,
      historyIdx: null,
      history: [...s.history, t],
      items: [...s.items, { kind: "user", text: t }],
      // viewTop is intentionally NOT reset: a steer is queued into the
      // running loop, and the user's scroll position (e.g. reading earlier
      // output) must survive. If they were following the bottom, viewTop
      // is already null and stays null; if they scrolled up, the window
      // stays put (the new user item lands below the viewport).
    },
    text: t,
  };
}

/**
 * C32: Enter on a slash line while a run is in flight. The line is a UI
 * command, NOT a steer — it must never be queued for the loop. Clear it
 * exactly like submitInput does (input, cursor, history) and return the
 * cleared state plus the trimmed line; the driver hands the line to
 * handleSlashCommand (and persists a /display-bottom change). null when
 * idle, while approving, or for empty/non-slash lines (those take their
 * own paths: submitInput / steerInput).
 */
export function submitSlashBusy(s: TuiState): { state: TuiState; line: string } | null {
  if (s.approval !== null || !s.busy) return null;
  const line = s.input.trim();
  if (line === "" || !line.startsWith("/")) return null;
  return {
    state: {
      ...s,
      input: "",
      cursorPos: 0,
      historyIdx: null,
      history: [...s.history, line],
    },
    line,
  };
}

export function noteError(s: TuiState, text: string): TuiState {
  return { ...s, items: [...s.items, { kind: "error", text }] };
}

export function setApproval(s: TuiState, question: string, resolve: (ok: boolean) => void): TuiState {
  return { ...s, approval: { question, resolve } };
}

/** y/n/esc answer a pending approval; no-op when none is pending. */
export function approvalAnswer(s: TuiState, ok: boolean): TuiState {
  if (s.approval === null) return s;
  const resolve = s.approval.resolve;
  resolve(ok);
  return { ...s, approval: null };
}

// ── docs/24 §2.2 — the /models-setup form ────────────────────────────────
// A pure single-model form (state machine only — the multi-model merge +
// disk write + hot-swap are the driver's, run.tsx §C). Field order is the
// docs/24 §2.2 order (required first, then optionals). The api/auth fields
// edit via two-row pickers (apiPick / authPick in ModelsSetup). Secret
// hygiene (§2.6): an untouched prefill key is NEVER stored here — maskedKey
// + maskedLast4 only; a typed key lives in fields.apiKey transiently and is
// cleared on close (never an item, never tui.json, never the session).

/** The form's fields, in docs/24 §2.2 order. */
export const MODELS_SETUP_FIELDS = [
  "id", "provider", "baseUrl", "api", "contextWindow", "maxTokens",
  "apiKey", "auth", "temperature", "compactionReserve",
] as const;
export type ModelsSetupField = (typeof MODELS_SETUP_FIELDS)[number];

/** The `api` picker's rows. */
export const MODELS_SETUP_APIS = ["openai-completions", "openai-responses"] as const;
/** The `auth` picker's rows: "" = unset, then chatgpt-oauth. */
export const MODELS_SETUP_AUTHS = ["", "chatgpt-oauth"] as const;

/** C11-1: the on-disk file state this form was OPENED against. The
 *  banner opt-in (docs/24 §2.5) consents only to overwriting the file AS
 *  SEEN AT OPEN — a "missing" open must not silently overwrite a file
 *  created meanwhile, and an "unparseable" open consents only to the
 *  exact bytes fingerprint (`openedUnparseableSha`) it showed. */
export type ModelsSetupOpenedState = "missing" | "unparseable" | "parseable";

export interface ModelsSetup {
  /** C11-1: open-time on-disk state (see ModelsSetupOpenedState). */
  openedState?: ModelsSetupOpenedState;
  /** C11-1: sha256 hex of the raw bytes seen at open when
   *  openedState==="unparseable" (null otherwise). */
  openedUnparseableSha?: string | null;
  /** C13-1: sha256 hex of the raw bytes seen at open when
   *  openedState==="parseable". The merge refuses any byte change
   *  since open (a concurrent edit — incl. to the opened entry itself
   *  or a candidate-id entry appearing — must never be clobbered by
   *  this stale form). Undefined = legacy callers keep prior
   *  semantics. */
  openedParseableSha?: string | null;
  fields: Record<ModelsSetupField, string>;
  cursor: number;
  /** True while the `api` row shows its two-row picker (enter opens/confirms). */
  apiPick: boolean;
  /** True while the `auth` row shows its two-row picker. */
  authPick: boolean;
  /** True while fields.apiKey is the untouched (masked) prefill placeholder. */
  maskedKey: boolean;
  /** F2: a key was typed into the apiKey field. The RAW chars live ONLY in
   *  the driver holder (run.tsx) — never here. State carries just this flag
   *  + `typedKeyLen` (bullet echo). docs/24 §2.6 criterion 6. */
  hasTypedKey: boolean;
  /** Length of the driver-held typed key (bullet echo only). */
  typedKeyLen: number;
  /** Last-4 of the prefill key for display (`sk-or-…1234`); "" when none. */
  maskedLast4: string;
  /** C2-5: the id of the catalog entry this form was OPENED against
   *  (the lenient active model's id), or undefined when opened fresh.
   *  The save merge replaces THIS entry (rename-aware) — never the
   *  candidate-id entry — so a rename keeps the masked key + inherited
   *  fields with the renamed entry instead of following the new id. */
  originalId?: string;
  /** C5-1: the entry this form was OPENED against EXISTS but carries no
   *  usable (non-blank string) id. Distinct from BOTH originalId-set (a)
   *  and no-entry-at-all (c, fresh insert): the merge REFUSES any save
   *  under this marker (a candidate-id lookup would overwrite whichever
   *  sibling carries the entered id) — the user must repair/remove the
   *  id-less entry in models.json and reopen. */
  originalEntryIdless?: boolean;
  /** Inline validation/save error (the loader's own message); null = none. */
  error: string | null;
  /** Parse-error banner shown when the on-disk file was unparseable. */
  banner?: string;
}

const msField = (s: TuiState): ModelsSetupField => MODELS_SETUP_FIELDS[Math.min(s.modelsSetup?.cursor ?? 0, MODELS_SETUP_FIELDS.length - 1)]!;

function msWith(s: TuiState, patch: Partial<ModelsSetup>): TuiState {
  if (!s.modelsSetup) return s;
  return { ...s, modelsSetup: { ...s.modelsSetup, ...patch } };
}

/**
 * Map a lenient prefill (readActiveModelLenient's result, or null) to form
 * field strings: numbers → String(n), strings verbatim, absent → "". A
 * present apiKey is MASKED here — only its length/last-4 reach the state;
 * the raw key is dropped at this boundary. `banner` (the strict loader's
 * parse error) is shown verbatim when the file was unparseable.
 */
export function modelsSetupPrefill(
  prefill: Partial<ModelConfig> | null,
  banner?: string,
): { fields: Record<ModelsSetupField, string>; maskedKey: boolean; maskedLast4: string; hasTypedKey: boolean; typedKeyLen: number } {
  const fields = Object.fromEntries(MODELS_SETUP_FIELDS.map((f) => [f, ""])) as Record<ModelsSetupField, string>;
  const p = prefill ?? {};
  for (const f of MODELS_SETUP_FIELDS) {
    const v = (p as Record<string, unknown>)[f];
    if (typeof v === "number" && Number.isFinite(v)) fields[f] = String(v);
    else if (typeof v === "string") fields[f] = v;
  }
  let maskedKey = false;
  let maskedLast4 = "";
  if (fields.apiKey !== "") {
    maskedKey = true;
    maskedLast4 = fields.apiKey.length <= 4 ? "…" : `…${fields.apiKey.slice(-4)}`;
    fields.apiKey = "•".repeat(Math.max(1, Math.min(fields.apiKey.length, 16)));
  }
  void banner;
  return { fields, maskedKey, maskedLast4, hasTypedKey: false, typedKeyLen: 0 };
}

/** Open the form (the driver calls this with the lenient prefill). Zeroes
 *  the transient secret state; `banner` carries the on-disk parse error.
 *  C2-5: `originalId` records the prefill entry's id (the entry being
 *  edited) — defaults to the prefill's own id when the driver does not
 *  pass one explicitly (undefined when the prefill has no id / is null). */
export function modelsSetupOpen(
  s: TuiState,
  prefill: Partial<ModelConfig> | null,
  banner?: string,
  originalId?: string,
  originalEntryIdless?: boolean,
  openedState?: ModelsSetupOpenedState,
  openedUnparseableSha?: string | null,
  openedParseableSha?: string | null,
): TuiState {
  const p = modelsSetupPrefill(prefill, banner);
  const orig = originalId !== undefined ? originalId : (typeof prefill?.id === "string" && prefill.id !== "" ? prefill.id : undefined);
  return {
    ...s,
    modelsSetup: {
      fields: p.fields, cursor: 0, apiPick: false, authPick: false,
      maskedKey: p.maskedKey, maskedLast4: p.maskedLast4,
      hasTypedKey: p.hasTypedKey, typedKeyLen: p.typedKeyLen,
      ...(orig !== undefined ? { originalId: orig } : {}),
      ...(originalEntryIdless === true ? { originalEntryIdless: true } : {}),
      // C11-1: record the open-time file state + (for unparseable) the
      // sha256 fingerprint of the bytes seen — the banner opt-in only
      // ever consented to THAT file state.
      ...(openedState !== undefined ? { openedState } : {}),
      ...(openedUnparseableSha !== undefined ? { openedUnparseableSha } : {}),
      ...(openedParseableSha !== undefined ? { openedParseableSha } : {}),
      error: null, banner,
    },
  };
}

/** ↑/↓ (or an open picker row): move the field cursor (wrap-around).
 *  In a picker, ↑/↓ move the picker row instead. Null when closed. */
export function setupNav(s: TuiState, dir: -1 | 1): TuiState | null {
  const ms = s.modelsSetup;
  if (!ms) return null;
  const f = msField(s);
  if (ms.apiPick && f === "api") return setupPick(s, dir);
  if (ms.authPick && f === "auth") return setupPick(s, dir);
  const n = MODELS_SETUP_FIELDS.length;
  const cur = Math.min(ms.cursor, n - 1);
  return msWith(s, { cursor: (cur + dir + n) % n, error: null });
}

/** ↑/↓ inside an open two-row picker: cycle the value. */
export function setupPick(s: TuiState, dir: -1 | 1): TuiState | null {
  const ms = s.modelsSetup;
  if (!ms) return null;
  const f = msField(s);
  if (f === "api") {
    const cur = Math.max(0, MODELS_SETUP_APIS.indexOf(ms.fields.api as (typeof MODELS_SETUP_APIS)[number]));
    const next = MODELS_SETUP_APIS[(cur + dir + MODELS_SETUP_APIS.length) % MODELS_SETUP_APIS.length]!;
    return msWith(s, { fields: { ...ms.fields, api: next }, error: null });
  }
  if (f === "auth") {
    const cur = Math.max(0, MODELS_SETUP_AUTHS.indexOf(ms.fields.auth as (typeof MODELS_SETUP_AUTHS)[number]));
    const next = MODELS_SETUP_AUTHS[(cur + dir + MODELS_SETUP_AUTHS.length) % MODELS_SETUP_AUTHS.length]!;
    return msWith(s, { fields: { ...ms.fields, auth: next }, error: null });
  }
  return null;
}

/**
 * Enter while the form is open: on an `api`/`auth` row, first enter OPENS
 * its picker (and confirm-ing an open picker closes it) — submit is the
 * LAST row's enter (see setupSubmit). Null when the form is closed.
 */
export function setupConfirmField(s: TuiState): TuiState | null {
  const ms = s.modelsSetup;
  if (!ms) return null;
  const f = msField(s);
  if (f === "api") return msWith(s, { apiPick: !ms.apiPick });
  if (f === "auth") return msWith(s, { authPick: !ms.authPick });
  return s; // plain row: enter advances (the app routes enter here)
}

/** Typing in the current field. On `apiKey`, any char flips maskedKey=false
 *  (the typed value replaces the mask wholesale on the first char). */
export function setupChar(s: TuiState, ch: string): TuiState {
  const ms = s.modelsSetup;
  if (!ms || ch === "") return s;
  const f = msField(s);
  if (f === "api" || f === "auth") return s; // picker rows edit via ↑/↓ only
  if (f === "apiKey") {
    // F2: raw char goes to the driver holder (run.tsx onModelsSetupChar
    // signals it from this transition's hasTypedKey/fields delta); state
    // keeps only flag+len+bullets. fields.apiKey = bullets (mask semantics
    // for tests/render; menu echoes typedKeyLen when hasTypedKey).
    const len = ms.maskedKey ? ch.length : ms.typedKeyLen + ch.length;
    return msWith(s, {
      fields: { ...ms.fields, apiKey: "•".repeat(Math.min(len, 64)) },
      maskedKey: false, hasTypedKey: len > 0, typedKeyLen: len, error: null,
    });
  }
  return msWith(s, { fields: { ...ms.fields, [f]: ms.fields[f] + ch }, error: null });
}

/** Backspace in the current field (mask clears to empty on first press). */
export function setupBackspace(s: TuiState): TuiState {
  const ms = s.modelsSetup;
  if (!ms) return s;
  const f = msField(s);
  if (f === "api" || f === "auth") return s;
  if (f === "apiKey" && ms.maskedKey) {
    return msWith(s, { fields: { ...ms.fields, apiKey: "" }, maskedKey: false, hasTypedKey: false, typedKeyLen: 0, error: null });
  }
  if (f === "apiKey") {
    const len = Math.max(0, ms.typedKeyLen - 1);
    return msWith(s, { fields: { ...ms.fields, apiKey: "•".repeat(len) }, hasTypedKey: len > 0, typedKeyLen: len, error: null });
  }
  const cur = ms.fields[f];
  if (cur === "") return s;
  return msWith(s, { fields: { ...ms.fields, [f]: cur.slice(0, -1) }, error: null });
}

/** Left/right within the current field value (no-op here: fields append at
 *  the end; the app still routes the keys so the form owns them). */
export function setupMove(s: TuiState, _dir: -1 | 1): TuiState {
  void _dir;
  return s;
}

/** Esc: close without saving — the transient secret is dropped here. */
export function setupCancel(s: TuiState): TuiState | null {
  if (!s.modelsSetup) return null;
  return { ...s, modelsSetup: null };
}

/** Build the candidate model object from the fields: blank optionals are
 *  OMITTED (never ""/undefined keys); numbers are parsed (NaN passes
 *  through so the validator rejects it with the loader message). */
export function modelsSetupCandidate(ms: ModelsSetup): Record<string, unknown> {
  const f = ms.fields;
  const out: Record<string, unknown> = {};
  const str = (k: ModelsSetupField) => { const v = f[k].trim(); if (v !== "") out[k] = v; };
  const num = (k: ModelsSetupField) => { const v = f[k].trim(); if (v !== "") out[k] = Number(v); };
  str("id"); str("provider"); str("baseUrl"); str("api");
  num("contextWindow"); num("maxTokens");
  // F2: a typed key is NOT in state — the driver attaches its holder
  // value at save time. Never read a key out of fields here.
  str("auth");
  num("temperature"); num("compactionReserve");
  return out;
}

/**
 * Submit (enter on the last row, or Ctrl+Enter-equivalent via the app's
 * enter routing on the last field): build + validate with the loader's
 * own validator. On throw → `error` set, form STAYS OPEN, nothing
 * written. On success → the validated ModelConfig + masked flag hand to
 * the driver as `modelsSetupSave` (the form closes; the driver merges,
 * writes atomically, hot-swaps — see run.tsx). Null when closed.
 */
export function setupSubmit(s: TuiState): { state: TuiState; save: { model: ModelConfig; maskedKey: boolean; hasTypedKey: boolean; originalId?: string; originalEntryIdless?: boolean; openedState?: ModelsSetupOpenedState; openedUnparseableSha?: string | null; openedParseableSha?: string | null } | null } | null {
  const ms = s.modelsSetup;
  if (!ms) return null;
  let model: ModelConfig;
  try {
    model = validateModelForSave(modelsSetupCandidate(ms));
  } catch (err) {
    // C13-4: route through the pure sanitizer — PREFILLED fields carry
    // file content (a secret pasted as the api value echoes in the
    // loader's got-value); the field is named, the value never.
    const msg = sanitizeLoaderErrorMessage(err instanceof Error ? err.message : String(err));
    return { state: msWith(s, { error: msg }), save: null };
  }
  return {
    state: { ...s, modelsSetup: null },
    // C2-5: thread the opened-against entry id so the driver's merge
    // replaces THAT entry (rename-aware), not the candidate-id entry.
    save: { model, maskedKey: ms.maskedKey, hasTypedKey: ms.hasTypedKey, ...(ms.originalId !== undefined ? { originalId: ms.originalId } : {}), ...(ms.originalEntryIdless === true ? { originalEntryIdless: true as const } : {}), ...(ms.openedState !== undefined ? { openedState: ms.openedState } : {}), ...(ms.openedUnparseableSha !== undefined ? { openedUnparseableSha: ms.openedUnparseableSha } : {}), ...(ms.openedParseableSha !== undefined ? { openedParseableSha: ms.openedParseableSha } : {}) },
  };
}

/**
 * The form lines the frame renders above the top separator ("" → no form).
 * One row per field in §2.2 order: `> field: value` with the cursor row
 * yellow. The apiKey row echoes `•` per char (masked while maskedKey);
 * the api/auth rows expand to their two-row picker while open. A
 * `banner` (unparseable on-disk file) and the inline `error` lead the
 * block. Hidden while an approval is pending.
 */
export function modelsSetupMenu(state: TuiState, width: number): { line: string; selected: boolean }[] {
  // (C11-2 note: `banner`/`error` entering state are already sanitized
  // by the driver — modelsSetupMenu renders state verbatim by design.)
  const ms = state.modelsSetup;
  if (!ms || state.approval !== null) return [];
  const rows: { line: string; selected: boolean }[] = [];
  if (ms.banner) rows.push({ line: cliTruncate(`models-setup: ${ms.banner}`, Math.max(1, width), { position: "end" }), selected: false });
  const disp = (f: ModelsSetupField): string => {
    if (f === "apiKey") {
      if (ms.maskedKey) return ms.maskedLast4 !== "" ? `••••${ms.maskedLast4}` : "••••";
      return "•".repeat(ms.hasTypedKey ? ms.typedKeyLen : ms.fields.apiKey.length);
    }
    return ms.fields[f];
  };
  for (let i = 0; i < MODELS_SETUP_FIELDS.length; i++) {
    const f = MODELS_SETUP_FIELDS[i]!;
    const sel = i === Math.min(ms.cursor, MODELS_SETUP_FIELDS.length - 1);
    rows.push({
      line: cliTruncate(`${sel ? "> " : "  "}${f}: ${disp(f)}`, Math.max(1, width), { position: "end" }),
      selected: sel,
    });
    if (f === "api" && ms.apiPick && sel) {
      for (const a of MODELS_SETUP_APIS) {
        rows.push({ line: cliTruncate(`    ${ms.fields.api === a ? ">" : " "} ${a}`, Math.max(1, width), { position: "end" }), selected: ms.fields.api === a });
      }
    }
    if (f === "auth" && ms.authPick && sel) {
      for (const a of MODELS_SETUP_AUTHS) {
        rows.push({ line: cliTruncate(`    ${ms.fields.auth === a ? ">" : " "} ${a === "" ? "(unset)" : a}`, Math.max(1, width), { position: "end" }), selected: ms.fields.auth === a });
      }
    }
  }
  if (ms.error !== null) {
    rows.push({ line: cliTruncate(`models-setup: ${ms.error}`, Math.max(1, width), { position: "end" }), selected: false });
  }
  return rows;
}

// ---------------------------------------------------------------------------
// C28 — output scrollback (content-anchored viewport). Pure state
// transitions; the row MATH lives in fitItemsScrollable below.
//
// C27 stored `scrollUp` (rows above the bottom). That offset drifts: as
// output appends, "N rows above the bottom" points at different content,
// and an item straddling the window edge could only be dropped whole, so
// content dominated by ONE item taller than the budget — a single long
// reply, the common shape — could not be scrolled at all. C28 stores the
// CONTENT row the viewport's top edge sits at (`viewTop`): absolute, so a
// pinned view stays pinned as output appends, and straddling items are
// clipped (see fitItemsScrollable).
// ---------------------------------------------------------------------------

/**
 * Scroll the viewport by `delta` ROWS (positive = up toward older content,
 * negative = down toward the bottom). `maxScroll` is the current scrollable
 * range (total content height − item budget, from the last fit). Reaching
 * the bottom resumes following (null), so new output keeps streaming into
 * the view.
 */
export function scrollBy(s: TuiState, delta: number, maxScroll: number): TuiState {
  const cur = s.viewTop === null ? maxScroll : Math.min(s.viewTop, maxScroll);
  const next = Math.max(0, Math.min(maxScroll, cur - delta));
  const resolved = next >= maxScroll ? null : next;
  return resolved === s.viewTop ? s : { ...s, viewTop: resolved };
}

/** Back to following the bottom (new output appears at the bottom). */
export function scrollToBottom(s: TuiState): TuiState {
  return s.viewTop === null ? s : { ...s, viewTop: null };
}

/** To the top of the content (content row 0). */
export function scrollToTop(s: TuiState): TuiState {
  return s.viewTop === 0 ? s : { ...s, viewTop: 0 };
}

// ---------------------------------------------------------------------------
// Mouse selection (opt-in — TRE_MOUSE=1 or the persisted `mouse` config).
// The selection is two ANCHORS in content coordinates: itemIndex (index into
// state.items), line (index into
// that item's RENDERED lines — the itemLines output), and col (a DISPLAY
// column on that line — wide chars count 2, dispWidth). Content coordinates
// survive scroll: a viewport move (viewTop) changes which lines are VISIBLE,
// never which line a content row IS. The App maps a terminal (row, col) to an
// anchor through the current fit (fitItemsScrollable's visible slices) and
// routes the pure transitions below; the driver owns the clipboard (/copy
// reads selectedText and writes it through the injected adapter).
//
// Lifecycle: a left-button PRESS in the item viewport starts a selection
// (selectStart), a button-held MOTION (SGR b=32) updates the endpoint
// (selectUpdate — order-normalized), a RELEASE fixes it (the selection stays
// visible for /copy), Esc clears it (selectClear), and a new turn
// (agent_start) or a compaction (context_compacted) REPLACES the content, so
// the stale anchors are cleared there (documented behavior: a selection does
// not survive a content replacement).
// ---------------------------------------------------------------------------

/** One end of a selection: a rendered cell of one item (content space). */
export interface SelectionAnchor {
  /** Index into state.items. */
  itemIndex: number;
  /** Index into that item's rendered lines (itemLines output). */
  line: number;
  /** DISPLAY column on that line (0-based; wide chars count 2). */
  col: number;
}

/** True when `a` precedes `b` in content order (item, then line, then col). */
function anchorBefore(a: SelectionAnchor, b: SelectionAnchor): boolean {
  if (a.itemIndex !== b.itemIndex) return a.itemIndex < b.itemIndex;
  if (a.line !== b.line) return a.line < b.line;
  return a.col < b.col;
}

/** True when two anchors name the same cell (STRUCTURAL — each drag event is
 * a fresh anchor object, so reference equality would never catch a no-op). */
function anchorEq(a: SelectionAnchor, b: SelectionAnchor): boolean {
  return a.itemIndex === b.itemIndex && a.line === b.line && a.col === b.col;
}

/**
 * A left-button PRESS in the item viewport: start a new selection anchored
 * at both ends on `a` (an empty selection — the drag grows it). Replaces any
 * prior selection (a new press starts a new selection).
 */
export function selectStart(s: TuiState, a: SelectionAnchor): TuiState {
  const selection = { from: a, to: a, anchor: a };
  return { ...s, selection };
}

/**
 * A button-held MOTION (SGR b=32) while a selection is active: move the
 * ENDPOINT to `a` (the original press point becomes the stable `from`). The
 * order is NORMALIZED so `from` always precedes `to` — a drag up/left flips
 * without any caller bookkeeping. Null when no selection is active (a motion
 * event without a prior press is ignored).
 */
export function selectUpdate(s: TuiState, a: SelectionAnchor): TuiState | null {
  if (s.selection === null) return null;
  const anchor = s.selection.anchor ?? s.selection.from;
  const from = anchorBefore(a, anchor) ? a : anchor;
  const to = from === anchor ? a : anchor;
  // Structural no-op check: a drag that re-reports the SAME cell (a fresh
  // anchor object) must not re-render (coalescing — the plan's "event volume
  // during drags" risk). Reference equality would miss it.
  return anchorEq(from, s.selection.from) && anchorEq(to, s.selection.to) && anchorEq(s.selection.anchor ?? s.selection.from, anchor)
    ? s
    : { ...s, selection: { from, to, anchor } };
}

/** Esc (or an explicit clear): drop the selection. */
export function selectClear(s: TuiState): TuiState {
  return s.selection === null ? s : { ...s, selection: null };
}

/**
 * The selected rendered lines as (itemIndex, line, [fromCol, toCol)) ranges,
 * IN CONTENT ORDER, for the current layout. `linesOf` supplies each item's
 * rendered lines (the App passes a closure over itemLines — the same lines
 * the fit slices and the renderer draws, so the ranges index exactly what is
 * on screen). A selection spanning one item yields per-line column ranges;
 * spanning several items yields whole lines of the items strictly between
 * the anchors and partial first/last lines at the ends. Empty (the anchors
 * coincide, or the item list shrank below the anchors) → [].
 */
export function selectedRanges(
  s: TuiState,
  linesOf: (itemIndex: number) => string[],
): { itemIndex: number; line: number; from: number; to: number }[] {
  const sel = s.selection;
  if (sel === null) return [];
  if (anchorEq(sel.from, sel.to)) return [];
  const { from: rawFrom, to: rawTo } = sel;
  const ordered = anchorBefore(rawFrom, rawTo) ? [rawFrom, rawTo] as const : [rawTo, rawFrom] as const;
  const [from, to] = ordered;
  const out: { itemIndex: number; line: number; from: number; to: number }[] = [];
  const push = (itemIndex: number, line: number, fromCol: number, toCol: number): void => {
    const w = dispWidth(linesOf(itemIndex)[line] ?? "");
    const a = Math.max(0, Math.min(fromCol, w));
    const b = Math.max(0, Math.min(toCol, w));
    out.push({ itemIndex, line, from: a, to: b });
  };
  if (from.itemIndex === to.itemIndex) {
    if (from.line === to.line) {
      push(from.itemIndex, from.line, Math.min(from.col, to.col), Math.max(from.col, to.col));
    } else {
      const first = Math.min(from.line, to.line);
      const last = Math.max(from.line, to.line);
      const startCol = from.line === first ? from.col : 0;
      const endCol = to.line === last ? to.col : 0;
      for (let l = first; l <= last; l++) {
        const f = l === first ? startCol : 0;
        // A non-last line of the selection is selected to its END (the whole
        // visible line) — push clamps to the line's display width, so pass
        // that width (0 would select nothing and drop the line).
        const t = l === last ? endCol : dispWidth(linesOf(from.itemIndex)[l] ?? "");
        push(from.itemIndex, l, f, t);
      }
    }
  } else {
    const firstItem = Math.min(from.itemIndex, to.itemIndex);
    const lastItem = Math.max(from.itemIndex, to.itemIndex);
    for (let i = firstItem; i <= lastItem; i++) {
      const lines = linesOf(i);
      if (lines.length === 0) continue;
      if (i === firstItem && i === lastItem) continue; // unreachable (indices differ)
      const isFrom = from.itemIndex === i;
      const isTo = to.itemIndex === i;
      const firstLine = isFrom ? from.line : 0;
      const lastLine = isTo ? to.line : lines.length - 1;
      for (let l = firstLine; l <= lastLine; l++) {
        // The first line starts at from.col (when this item holds `from`),
        // else at 0. The last line ends at to.col (when this item holds `to`),
        // else to the line's END — the whole visible line (push clamps to the
        // line's display width, so pass that width; 0 would drop the line).
        const f = l === firstLine ? (isFrom ? from.col : 0) : 0;
        const t = l === lastLine ? (isTo ? to.col : dispWidth(lines[l] ?? "")) : dispWidth(lines[l] ?? "");
        push(i, l, f, t);
      }
    }
  }
  return out;
}

/**
 * The PLAIN TEXT of the current selection (no ANSI, no TUI decoration): the
 * selected display cells of each rendered line, joined with "\n" — a
 * multi-line selection preserves its line breaks, a partial line keeps only
 * the selected columns. The rendered lines already carry the item's icons
 * and indents (❯/◆/gutters) as part of the text; those are part of what the
 * user SEES selected, so they are copied as-is (the spec's "no decoration"
 * is honored where the item data has no decoration of its own — the copy is
 * exactly the visible text of the highlighted cells). Empty selection → "".
 */
export function selectedText(
  s: TuiState,
  linesOf: (itemIndex: number) => string[],
): string {
  const ranges = selectedRanges(s, linesOf);
  if (ranges.length === 0) return "";
  const parts: string[] = [];
  let previous: { itemIndex: number; line: number } | null = null;
  for (const r of ranges) {
    const line = linesOf(r.itemIndex)[r.line] ?? "";
    let out = "";
    let col = 0;
    for (const grapheme of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(line)) {
      const w = stringWidth(grapheme.segment);
      const start = col;
      const end = col + w;
      if (end > r.from && start < r.to) out += grapheme.segment;
      col = end;
      if (col >= r.to) break;
    }
    if (previous !== null && r.itemIndex === previous.itemIndex && r.line > previous.line + 1) {
      for (let n = previous.line + 1; n < r.line; n++) parts.push("");
    }
    parts.push(out);
    previous = { itemIndex: r.itemIndex, line: r.line };
  }
  return parts.join("\n");
}

/**
 * The plain text of the current selection, bound to the item list at
 * `width` (the rendered lines are itemLines with each item's content
 * predecessor — the SAME lines the fit counts and the renderer draws). The
 * driver's `/copy` calls this; the width is the terminal width the App
 * renders at (the driver measures it the same way). Empty when there is no
 * selection or the selection is empty.
 */
export function copySelectionText(s: TuiState, width: number): string {
  const linesOf = (itemIndex: number): string[] => {
    const item = s.items[itemIndex];
    if (item === undefined) return [];
    const prev = itemIndex > 0 ? s.items[itemIndex - 1] : undefined;
    return itemLines(item, width, prev).map((l) => l.spans.map((sp) => sp.text).join(""));
  };
  return selectedText(s, linesOf);
}

// ---------------------------------------------------------------------------
// D14 — pinned-input layout (frame geometry). Pure functions consumed by the
// Ink renderer (app.tsx): they compute exact rendered line counts and which
// tail of items fits the frame. The height math MUST stay in lockstep with
// the `Item` rendering in app.tsx.
// ---------------------------------------------------------------------------

/** Lines reserved (blank) below the input line — future status info. */
export const RESERVED_BOTTOM_LINES = 3;
/**
 * Top separator + input line(1) + bottom separator + RESERVED_BOTTOM_LINES.
 * The input WRAPS at the terminal width (inputWrap): the MINIMUM block is
 * 1 input line; the caller adds the extra wrapped lines to the fitItems
 * budget (extraLines), so the frame stays exactly `rows` tall.
 */
export const PINNED_LINES = 6; // top separator + input line(1) + bottom separator + RESERVED_BOTTOM_LINES
/** header(1) + hint(1) + PINNED_LINES(6). */
export const FIXED_NON_ITEM_LINES = 8; // header(1) + hint(1) + PINNED_LINES(6)

/**
 * C27: the item area's row budget for the given frame — rows available for
 * output items after fixed chrome + caller-reserved lines. Exported so the
 * renderer can size scroll page steps in the same rows the fit uses.
 */
export function itemAreaBudget(rows: number, extraLines: number): number {
  return Math.max(1, rows - FIXED_NON_ITEM_LINES - extraLines);
}

/**
 * Exact line count Ink renders for a plain full-width `<Text>{text}</Text>`
 * at the given terminal width. Empty string -> 0. Must mirror Ink's wrap
 * options exactly: `{ trim: false, hard: true }`.
 */
export function wrapLineCount(text: string, width: number): number {
  if (text === "") return 0;
  return wrapAnsi(text, Math.max(1, width), { trim: false, hard: true }).split("\n").length;
}

/**
 * Exact line count the renderer renders for one `TuiItem` at the given
 * terminal width. MUST stay in lockstep with the `Item` rendering in
 * app.tsx (the lines it counts are itemLines in lines.ts). `prev` = the
 * item rendered immediately above (undefined = first): it decides the C31
 * leading blank line (a blank before every non-first item, and before a
 * non-user item that follows a user item) — the SAME rule lines.ts applies
 * (blankBefore), so the count and the render agree.
 */
export function itemHeight(item: TuiItem, width: number, prev?: TuiItem): number {
  // C31: the leading blank line (see blankBefore in lines.ts — mirrored
  // here so the count and the render share one rule). Hidden tools render
  // nothing, not even the separator.
  const blank =
    item.kind !== "tool" || !item.hidden
      ? prev === undefined
        ? 0
        : item.kind === "user" || prev.kind === "user"
          ? 1
          : 0
      : 0;
  switch (item.kind) {
    case "user":
      // C31: the prompt gets a ❯ icon (2 columns) and its text hangs under
      // it — wrapped at width−2 (the icon column is constant, so the wrap
      // width is constant too). Empty text still renders one line.
      return blank + (item.text ? wrapLineCount(item.text, Math.max(1, width - 2)) : 1);
    case "assistant": {
      // The streaming cursor renders as part of the text — count it (C28:
      // before, the cursor line rendered but did not count, overflowing the
      // frame by one row mid-stream).
      const text = item.text + (item.streaming ? "\u258d" : "");
      // The accumulated reasoning renders as a distinct block above the
      // reply (lines.ts): one dim header line ("◦ thinking…"), the
      // reasoning under a "│ " gutter wrapped at width−2, an optional
      // dim seam-marker line on mixed turns (thinkingText + text —
      // "· split here…", wrapped at width−2 like the gutter), and a blank
      // line before the reply — count exactly what the renderer draws.
      // Round-3 auditor cycle 1, finding 3: this arithmetic is NOT the
      // authority — itemLines(item, width).length below is (the renderer
      // wraps the seam marker, so a fixed "+1" undercounts narrow frames).
      // Kept as a cross-checkable formula; the mutation "drop the seam
      // term" survives the suite precisely because itemLines is what
      // matters, not this number.
      const think =
        item.thinkingText !== ""
          ? 1 +
            wrapLineCount(item.thinkingText, Math.max(1, width - 2)) +
            (item.text !== ""
              ? wrapLineCount("· split here (server-assigned channels)", Math.max(1, width - 2))
              : 0) +
            1
          : 0;
      // The renderer expands Markdown table blocks into aligned rows (and
      // retains the assistant gutter), so count those exact rendered rows.
      // Mixed turn (thinkingText + text): the seam-marker line ("· split
      // here…") is part of itemLines output, so the length already counts
      // it — the lockstep contract holds with no extra math (same as the
      // thinking block itself, counted via itemLines, not via `think`).
      return blank + itemLines(item, width).length;
    }
    case "tool": {
      if (item.hidden) return 0; // D19: quiet tool mid-flight — renders nothing
      const mark =
        item.resultText !== undefined
          ? item.isError
            ? "\u2717"
            : "\u2713"
          : item.running
            ? "\u2192"
            : "\u00b7";
      let count = wrapLineCount(`${mark} ${item.name} ${item.argsText}`, width);
      if (item.diff !== undefined) {
        // C31: diff lines hang under the header — wrapped at width−2 (the
        // 2-space indent applies to EVERY row, so the wrap sees width−2).
        for (const line of item.diff) {
          if (line !== "") count += wrapLineCount(line, Math.max(1, width - 2));
        }
      }
      if (item.resultText !== undefined) {
        // C31: the result hangs under the header too — the 2-space indent
        // applies to every row, so the wrap sees width−2 (the mark+space
        // prefix is the same 2 columns).
        count += wrapLineCount(item.resultText, Math.max(1, width - 2));
      }
      return blank + count;
    }
    case "compaction":
      // The item carries no `text` field; mirror the exact line app.tsx
      // renders so the height stays in lockstep with the renderer. C31: the
      // ✂ icon (2 columns) leads; the text hangs under it (width−2).
      return (
        blank +
        wrapLineCount(
          `compacted: ~${Math.round(item.tokensBefore / 100) / 10}k tokens \u2192 summary (${item.summaryChars} chars) + last ${item.messagesKept} message(s) kept`,
          Math.max(1, width - 2),
        )
      );
    case "error":
    case "info":
      // C31: a ⚠ / ℹ icon (2 columns) leads; the text hangs under it
      // (width−2). Empty text renders nothing (no icon alone).
      return blank + wrapLineCount(item.text, Math.max(1, width - 2));
  }
}

/** Sum of `itemHeight` over `items` (each item sees its predecessor). */
export function itemsHeight(items: TuiItem[], width: number): number {
  let total = 0;
  for (let i = 0; i < items.length; i++) {
    total += itemHeight(items[i]!, width, items[i - 1]);
  }
  return total;
}

/**
 * Choose the tail of items that fits the frame window plus the pad that
 * fills the rest. `budget = rows - FIXED_NON_ITEM_LINES - (hasApproval ? 1 : 0)`,
 * clamped to >= 1. Keeps the longest TAIL of items whose `itemsHeight` is
 * <= budget (never reorders; if only the last item fits, keep just it; if
 * even the last item alone exceeds the budget, keep just it and let
 * pad = 0 — the frame may then exceed rows. The CALLER (fitItemsScrollable)
 * CLIPS that overflowing tail item back to the budget before rendering: an
 * unclipped overflow would make the frame taller than the viewport, which
 * trips Ink's full-clear fallback (\u001b[3J erases the terminal scrollback).
 * `pad = max(0, budget - itemsHeight(visible))`.
 */
export function fitItems(
  items: TuiItem[],
  width: number,
  rows: number,
  /** D16: lines reserved BELOW the item area (approval line, menu lines). */
  extraLines: number,
): { visible: TuiItem[]; pad: number } {
  const budget = Math.max(1, rows - FIXED_NON_ITEM_LINES - extraLines);
  if (items.length === 0) return { visible: [], pad: budget };
  let total = 0;
  let start = items.length;
  for (let i = items.length - 1; i >= 0; i--) {
    // C31: each item's height counts its C31 leading blank line — the SAME
    // `prev` the render side uses (its actual predecessor in `items`).
    const h = itemHeight(items[i]!, width, items[i - 1]);
    if (total > 0 && total + h > budget) break;
    total += h;
    start = i;
  }
  const visible = items.slice(start);
  return { visible, pad: Math.max(0, budget - itemsHeight(visible, width)) };
}

/**
 * C28 — fit result with scrollback. The item area is a viewport over the
 * full content (all items, not just the tail). `viewTop` is the CONTENT row
 * the viewport's top edge sits at (null = follow the bottom — exactly the
 * legacy `fitItems` window). While pinned, items straddling a window edge
 * are CLIPPED to their visible rows (sliced), never skipped: the viewport
 * renders exactly `budget` content rows, so any content — including a
 * single item taller than the budget — scrolls. `visible` is always a
 * contiguous slice (no reordering).
 */
/** One visible piece of an item: rendered lines [from, to) of itemLines. */
export interface VisibleSlice {
  item: TuiItem;
  /** First rendered line of `item` shown by the viewport. */
  from: number;
  /** One past the last rendered line shown. */
  to: number;
}

export interface FitWithScroll {
  /** Contiguous slice of `items` intersecting the viewport (clipped). */
  visible: VisibleSlice[];
  /** Blank lines below the window (follow path only; 0 while pinned). */
  pad: number;
  /** Total rendered lines of ALL items at `width` (0 when none). */
  total: number;
  /** Scrollable range: max(0, total − budget). */
  maxScroll: number;
  /** Rows between the viewport's bottom edge and the content's bottom. */
  eff: number;
}

export function fitItemsScrollable(
  items: TuiItem[],
  width: number,
  rows: number,
  extraLines: number,
  viewTop: number | null,
): FitWithScroll {
  const budget = itemAreaBudget(rows, extraLines);
  // Identity-cached layouts make unchanged historical items O(1) across
  // stream updates and scrolling. The WeakMap cache in lines.ts keys on the
  // immutable item identity, width, and predecessor (separator semantics).
  const lineLists = items.map((it, i) => itemLines(it, width, items[i - 1]));
  const total = lineLists.reduce((a, l) => a + l.length, 0);
  const maxScroll = Math.max(0, total - budget);

  // Follow the bottom (or nothing to scroll): the legacy fitItems tail
  // window + pad, expressed as full-item slices — every pre-C28 frame is
  // unchanged (except the now-counted streaming cursor row).
  if (viewTop === null || total <= budget) {
    const legacy = fitItems(items, width, rows, extraLines);
    const start = items.length - legacy.visible.length;
    // C30: the legacy window keeps a tail item WHOLE even when it alone
    // exceeds the budget (fitItems' documented "let pad = 0 — the frame may
    // then exceed rows, which Ink handles by scrolling"). Ink does NOT
    // handle that: an overflowing frame trips shouldClearTerminalForFrame →
    // clearTerminal, and \u001b[3J erases the TERMINAL SCROLLBACK — the
    // "output clears on a new turn, can't scroll back" bug. Clip the tail
    // to the budget instead (the SAME clip the pinned path applies), so the
    // frame is never taller than the viewport and no clear is ever emitted.
    // When the tail fits (the common case) the clip is a no-op and the frame
    // is byte-identical to the legacy window.
    let shown = 0;
    const visible: VisibleSlice[] = [];
    for (let i = 0; i < legacy.visible.length; i++) {
      const item = legacy.visible[i]!;
      const h = lineLists[start + i]!.length;
      const room = budget - shown;
      if (room <= 0) break;
      if (h <= room) {
        visible.push({ item, from: 0, to: h });
        shown += h;
      } else {
        // The tail item overflows: show its LAST `room` lines (follow the
        // bottom) and clip the rest. Keep the ORIGINAL item and record the
        // line range [h-room, h) — the renderer slices itemLines to it (the
        // same mechanism the pinned path uses), so no per-kind rebuild.
        visible.push({ item, from: h - room, to: h });
        shown += room;
        break;
      }
    }
    return { visible, pad: Math.max(0, budget - shown), total, maxScroll, eff: 0 };
  }

  // Pinned: the viewport covers content rows [W, W + budget). Straddlers
  // are clipped to the window, so the frame holds exactly `budget` content
  // rows — even when one item taller than the budget dominates the content.
  const W = Math.max(0, Math.min(viewTop, maxScroll));
  const bottomEdge = W + budget;
  const out: VisibleSlice[] = [];
  let acc = 0;
  for (let i = 0; i < items.length; i++) {
    const h = lineLists[i]!.length;
    const start = acc;
    const end = acc + h;
    acc = end;
    const from = Math.max(start, W) - start;
    const to = Math.min(end, bottomEdge) - start;
    if (to > from) out.push({ item: items[i]!, from, to });
  }
  return { visible: out, pad: 0, total, maxScroll, eff: maxScroll - W };
}

/**
 * Display width of one code point (a small, owned approximation of
 * string-width — no new dependency): 0 for zero-width combining marks, 2 for
 * wide (CJK/Hangul) chars, 1 otherwise. The input row is plain text (no ANSI),
 * so per-code-point widths are enough to window it to one display row.
 * Exported (mouse selection): the viewport→anchor mapping, the highlight
 * renderer, and the copy extractor all index by DISPLAY column, so they must
 * share this exact width rule.
 */
export function charWidth(cp: number): number {
  return stringWidth(String.fromCodePoint(cp));
}

/** Total display width of a string (sum of per-code-point widths). Exported
 * (mouse selection): the viewport→anchor mapping in app.tsx clamps a
 * terminal column against the line's display width with this exact rule. */
export function dispWidth(s: string): number {
  return stringWidth(s);
}

/**
 * The input line content as an ARRAY of display lines: the input with the
 * type cursor (▍) rendered at `cursorPos` (where the next character lands),
 * so the cursor's LOCATION is visible, not just at the end. The cursor is
 * ALWAYS shown — an empty input renders as the cursor alone (one line).
 *
 * Wrapped to at most `width` display columns per line (wide/CJK chars count
 * as 2). Wrapping is word-aware: an overflowing line breaks at the LAST space
 * inside it (the space is consumed, never repeated); with no space it
 * hard-breaks at the column limit. A space that would start a wrapped line is
 * dropped (no leading spaces on lines 1+). Trailing spaces are trimmed at each
 * wrap point (the LAST line is never trimmed), so no wrapped line has leading
 * or trailing whitespace. Every line is ≤ `width` display columns, so the
 * frame geometry (fitItems) can count them exactly.
 */
export function inputWrap(input: string, cursorPos: number, width: number): string[] {
  const w = Math.max(1, width);
  const pos = clampCursor(cursorPos, input.length);
  const full = input.slice(0, pos) + "\u258d" + input.slice(pos);
  const lines: string[] = [];
  let cur = "";
  let curW = 0;
  for (const ch of full) {
    const cw = charWidth(ch.codePointAt(0)!);
    if (curW + cw > w) {
      // Overflow: break before `ch`, preferring the last space in `cur` at a
      // display column > 0 (a space at column 0 would yield an empty line).
      let breakAt = -1;
      let col = 0;
      let idx = 0;
      for (const c of cur) {
        if (c === " " && col > 0) breakAt = idx;
        col += charWidth(c.codePointAt(0)!);
        idx += c.length;
      }
      if (breakAt > 0) {
        // Trim trailing spaces at the wrap point: the break lands on the LAST
        // space, but an earlier space of the same run would otherwise trail
        // the line (the "aaa " bug). The LAST line is never trimmed.
        lines.push(cur.slice(0, breakAt).replace(/ +$/, ""));
        cur = cur.slice(breakAt + 1);
        curW = dispWidth(cur);
      } else {
        lines.push(cur.replace(/ +$/, ""));
        cur = "";
        curW = 0;
      }
      if (ch === " ") continue; // a space never starts a line
      cur += ch;
      curW += cw;
    } else if (ch === " " && cur === "" && lines.length > 0) {
      // A space never starts a WRAPPED line. Only line 0 may start with a
      // space (it mirrors a leading space of the input). Without this, a
      // space run after the break point leaked its extra spaces onto the
      // start of the next line.
      continue;
    } else {
      cur += ch;
      curW += cw;
    }
  }
  lines.push(cur);
  return lines;
}

/**
 * How many display lines the input block renders at `width` (1 for empty or
 * short input; more when the input wraps). MUST stay in lockstep with the
 * App's input rendering (app.tsx) — it feeds the fitItems budget so the
 * frame stays exactly `rows` tall while the input wraps.
 */
export function inputWrapLineCount(input: string, cursorPos: number, width: number): number {
  return Math.max(1, inputWrap(input, cursorPos, width).length);
}

/** One-line approval question ending in ' [y/N]', truncated to width. */
export function approvalLine(question: string, width: number): string {
  return cliTruncate(question + " [y/N]", width, { position: "end" });
}

// ---------------------------------------------------------------------------
// D16 — slash-command completion menu. When the input line holds a bare
// command word (starts with "/", no spaces yet), the frame renders the
// matching commands GREY above the top separator — alphabetical, filtered by
// the typed prefix — with the selected one marked. The menu is a SCROLLING
// WINDOW of at most MENU_MAX_LINES rows: ↑/↓ navigate across ALL candidates
// (wrap-around) and the window follows the selection, so every command is
// reachable by the arrows even when the list is longer than the window.
// Enter completes the selected word (a second enter submits); anything else
// just edits the word and the menu recomputes. All pure: the registry, the
// candidate filter, the nav/complete transitions, and the visible lines —
// the single source of truth shared by the render and the fitItems budget.
// ---------------------------------------------------------------------------

export interface SlashCommand {
  /** Command name without the leading "/". */
  name: string;
  /** Short description shown after the name in the menu. */
  summary: string;
}

/** The D16 registry — single source of truth for the menu; run.tsx
    dispatches by name. Adding a command = one entry here. */
export const SLASH_COMMANDS: SlashCommand[] = [
  { name: "compact", summary: "manually compact the context now (summarize older messages)" },
  { name: "context", summary: "context breakdown: system/summary/messages + compaction trigger" },
  { name: "display-bottom", summary: "pick the bottom display fields (↑/↓ + space + enter) / /display-bottom f1 f2 … sets" },
  { name: "episode", summary: "bound episode: status / <taskId> / launch <graph> <task> / stop" },
  { name: "exit", summary: "end the session (alias of /quit)" },
  { name: "fleet", summary: "supervised fleet: live episodes, per-task worker state (§14.8) / all / <episodeId>" },
  { name: "models", summary: "pick the active model (↑/↓ + enter) / /models <id> switches" },
  { name: "models-setup", summary: "configure a model endpoint (first-run setup) — writes models.json" },
  { name: "mcp", summary: "MCP server status: one line per server (ready/starting/failed/disabled)" },
  { name: "usage", summary: "historical token totals by model across local sessions" },
  { name: "quit", summary: "end the session" },
  { name: "restart", summary: "restart tre. in place (same session + settings; no quit/re-invoke)" },
  { name: "stats", summary: "session stats: turns, tokens, tool calls, session size" },
  { name: "stats_loop_guard", summary: "loop-guard telemetry: how often the auto-retry recovered (F2)" },
  { name: "stats_progress", summary: "no-progress detectors: fires / recovered per kind (F1)" },
];

/** At most this many lines the menu may take (more candidates → the window
    scrolls; the selection is always inside the window). */
export const MENU_MAX_LINES = 5;

/**
 * Candidate command lines ("/name") for the current input: only when the
 * input is a BARE command word — starts with "/", no spaces yet (a space
 * means arguments, where the menu hides). The word's stem prefix-filters
 * the registry; the result is alphabetical ("/" alone → all commands).
 */
export function slashCandidates(input: string): string[] {
  if (!input.startsWith("/") || input.includes(" ")) return [];
  const stem = input.slice(1);
  return SLASH_COMMANDS.filter((c) => c.name.startsWith(stem)).map((c) => "/" + c.name).sort();
}

/**
 * The menu lines the frame renders above the top separator ("" → no menu).
 * Each line is exactly one row at `width`: `> /name — summary` (selected)
 * or `  /name — summary` (not). Hidden while an approval is pending (the
 * input is locked then anyway).
 */
/**
 * The candidates the menu actually shows: a SCROLLING WINDOW of at most
 * MENU_MAX_LINES over the full candidate list (slashCandidates). The
 * selection (suggestIdx, clamped into the list) is always inside the window —
 * ↑/↓ move across ALL commands, the window follows the selection, and the
 * menu never grows past MENU_MAX_LINES rows (the layout budget is fixed).
 * suggestMenu, menuNav and menuComplete all operate on the list + window.
 */
function menuWindow(input: string, selIdx: number | null): { list: string[]; start: number; sel: number } {
  const list = slashCandidates(input);
  if (list.length === 0) return { list, start: 0, sel: 0 };
  const sel = Math.min(selIdx ?? 0, list.length - 1);
  const start = Math.max(0, Math.min(sel - (MENU_MAX_LINES - 1), list.length - MENU_MAX_LINES));
  return { list, start, sel };
}

export function suggestMenu(state: TuiState, width: number): { line: string; selected: boolean }[] {
  if (state.approval !== null) return [];
  const { list, start, sel } = menuWindow(state.input, state.suggestIdx);
  if (list.length === 0) return [];
  return list.slice(start, start + MENU_MAX_LINES).map((cmd, i) => {
    const cmdDef = SLASH_COMMANDS.find((c) => "/" + c.name === cmd);
    const full = `${i + start === sel ? "> " : "  "}${cmd}${cmdDef ? " — " + cmdDef.summary : ""}`;
    return { line: cliTruncate(full, Math.max(1, width), { position: "end" }), selected: i + start === sel };
  });
}

/**
 * ↑/↓ while the menu is visible: move the selection across the FULL
 * candidate list (wrap-around) — the visible window follows the selection
 * (menuWindow). Null when the menu is not visible — the caller falls
 * through to history navigation.
 */
export function menuNav(s: TuiState, dir: -1 | 1): TuiState | null {
  const list = slashCandidates(s.input);
  if (list.length === 0) return null;
  const cur = Math.min(s.suggestIdx ?? 0, list.length - 1);
  return { ...s, suggestIdx: (cur + dir + list.length) % list.length };
}

/**
 * Enter while the menu is visible: if the typed word is not yet the exact
 * selected command, complete it (input = chosen + " "; the trailing space
 * hides the menu, so a second enter submits). The selection is the one at
 * suggestIdx in the FULL list (the window only affects rendering). Null →
 * let the normal submit path run (exact match, or no menu).
 */
export function menuComplete(s: TuiState): TuiState | null {
  const list = slashCandidates(s.input);
  if (list.length === 0) return null;
  const sel = Math.min(s.suggestIdx ?? 0, list.length - 1);
  const chosen = list[sel]!;
  if (s.input === chosen) return null; // exact → submit
  return { ...s, input: chosen + " ", suggestIdx: null };
}

// ---------------------------------------------------------------------------
// D15 — configurable bottom display. The RESERVED_BOTTOM_LINES under the
// input line were blank placeholders; `/display-bottom` now fills them with
// user-selected fields. All pure: the field registry, the value getters, the
// rendered lines, and the slash-command handler. The driver (run.tsx) routes
// submitted `/…` lines here before treating them as unknown commands.
// ---------------------------------------------------------------------------

/** Fields the user may pin into the bottom lines, in menu order. */
export const BOTTOM_FIELDS = ["model", "status", "turn", "tokens", "context", "cache", "cwd", "session", "workers", "subtasks"] as const;
export type BottomField = (typeof BOTTOM_FIELDS)[number];

/** Compact token count: 0 → "0", 999 → "1k", 45234 → "45.2k", 2100000 → "2.1M". */
function fmtTokens(t: number): string {
  if (t <= 0) return "0";
  if (t >= 1_000_000) return `${Math.round(t / 100_000) / 10}M`;
  return `${Math.round(t / 100) / 10}k`;
}

/**
 * USD per 1M tokens, rendered readably: 0 → "$0.00/M" (a free model — the
 * SAME shape as a priced one, by design), 0.1 → "$0.10/M", 14 → "$14.00/M".
 * Two decimals: OpenRouter's per-token values are 1e-8-scale, so $/M carries
 * at most two meaningful digits.
 */
function fmtUsdPerM(usdPerM: number): string {
  if (!Number.isFinite(usdPerM) || usdPerM <= 0) return "$0.00/M";
  return "$" + usdPerM.toFixed(2) + "/M";
}

/**
 * The price suffix for a catalog row — the model picker and the `/models`
 * list report share the row shape, so they share this. Empty string when
 * the model is not OpenRouter-priced (no suffix — the row renders exactly
 * as before); otherwise `  $0.10/M in · $0.50/M out` (two leading spaces,
 * the row's field separator). Free models ($0 in + $0 out) keep the same
 * shape with $0.00/M — consistency over a "free" label (user decision).
 * The suffix sits at the END of the row, so on a narrow terminal the
 * existing width truncation clips the price first (unchanged behavior).
 */
export function priceSuffix(
  provider: string,
  id: string,
  prices: Record<string, { in: number; out: number }>,
): string {
  if (provider !== OPENROUTER_PROVIDER) return "";
  const p = prices[id];
  if (p === undefined) return "";
  return `  ${fmtUsdPerM(p.in)} in · ${fmtUsdPerM(p.out)} out`;
}

/**
 * The compaction trigger threshold — the value of `contextTokens` at which
 * compact.ts's `shouldCompact` fires: `totalTokens + reserve + slack >
 * window`, i.e. `totalTokens > window − reserve − slack` (slack 1024). The
 * `reserve` is the model's COMPACTION RESERVE (the leading "start compacting
 * now" threshold), NOT its output cap — so this matches the loop's real
 * trigger, which also uses the reserve. 0 = unknown (no window).
 */
export function compactThreshold(window: number, reserve: number, slack = 1024): number {
  if (window <= 0) return 0;
  // Clamp to 0 when the window is smaller than the reserve + slack
  // (compaction could never make the context fit): the trigger is then
  // "always due", which the display treats the same as an unknown window.
  return Math.max(0, window - reserve - slack);
}

/**
 * docs/07 item 2 — render a context delta compactly: `+820` for a growth,
 * `−170k` for a shrink (U+2212 minus, matching the spec's negative form).
 * `fmtTokens` handles the magnitude; the sign is added here (fmtTokens(0) →
 * "0", so a flat turn renders `+0` — still worth showing). No leading space:
 * the `context` field joins its parts with " · ", which supplies the spacing.
 */
function fmtDelta(d: number): string {
  const mag = fmtTokens(Math.abs(d));
  return d < 0 ? `−${mag}` : `+${mag}`;
}

/**
 * docs/07 item 2 — the turns-until-compaction prediction line for the
 * `/context` report, or null when it must be omitted. The MEAN of the delta
 * history (not the last value) smooths one noisy turn. Three cases:
 *   - `headroom <= 0` → null (already at/past the trigger — the DUE line
 *     covers it; a "~N turns" prediction would be meaningless);
 *   - `avgDelta <= 0` (the context is flat or shrinking, e.g. right after a
 *     compaction) → "compaction is not approaching";
 *   - otherwise → `~N turns until compaction` where N = floor(headroom/avg).
 * No history yet (the first turn) → null (nothing to average).
 */
function compactionPrediction(state: TuiState): string | null {
  const bd = contextBreakdown(state);
  if (bd.headroom <= 0 || state.deltaHistory.length === 0) return null;
  const avg = state.deltaHistory.reduce((a, b) => a + b, 0) / state.deltaHistory.length;
  if (avg <= 0) return "compaction is not approaching";
  return `~${Math.floor(bd.headroom / avg)} turns until compaction`;
}

/**
 * Where the current context's tokens come from, plus when compaction fires.
 * The state machine holds one context number (contextTokens — the last
 * usage's total, or the post-compaction estimate) and the static system
 * prompt size, so the breakdown is a three-way split:
 *   system   — the fixed prompt floor (every turn pays it).
 *   summary  — the current compaction summary (a user message in context;
 *              0 until the first compaction).
 *   messages — the rest of the message history (prompts, replies, tool
 *              results).
 *   total    — contextTokens (system + summary + messages).
 *   threshold— the compaction trigger (compactThreshold).
 *   headroom — threshold − total (negative = compaction is due).
 */
export interface ContextBreakdown {
  system: number;
  summary: number;
  messages: number;
  total: number;
  threshold: number;
  headroom: number;
}

/** docs/07 §7 F1 — the msgs bucket split by origin (see computeMsgSplit). */
export interface MsgSplit {
  tools: number;
  model: number;
  user: number;
}

export function contextBreakdown(state: TuiState): ContextBreakdown {
  const total = state.contextTokens;
  const system = state.systemPromptTokens;
  const summary = state.summaryTokens;
  const messages = Math.max(0, total - system - summary);
  // The trigger's reserve — EXACTLY compact.ts's compactionReserve(model):
  // `compactionReserve ?? defaultCompactionReserve(contextWindow)`.
  // `undefined` (unset) → the proportional default; a legitimate `0` is
  // preserved (NOT conflated with unset), so the displayed threshold is the
  // number the loop actually compares against.
  const reserve = state.compactionReserve ?? defaultCompactionReserve(state.contextWindow);
  const threshold = compactThreshold(state.contextWindow, reserve);
  return { system, summary, messages, total, threshold, headroom: threshold - total };
}

/**
 * docs/07 §7 F1 — the message-composition split: classify one message's
 * char/4 estimate by origin. Tool results → `tools`; assistant content
 * (text + thinking + tool-call arguments) → `model`; user messages → `user`
 * EXCEPT compaction summaries (SUMMARY_MARKER) — they are the breakdown's
 * separate `summary` bucket and must not double-count here.
 */
function classifyMessageTokens(m: AgentMessage): "tools" | "model" | "user" | null {
  if (m.role === "toolResult") return "tools";
  if (m.role === "assistant") return "model";
  if (m.role === "user") return m.content.startsWith(SUMMARY_MARKER) ? null : "user";
  return null;
}

/**
 * docs/07 §7 F1 — the raw per-bucket char/4 estimates over a message
 * snapshot, then SCALED so the three parts sum exactly to `msgsTotal` (the
 * breakdown's usage-derived `messages` number — more accurate than the raw
 * estimate's own sum). `msgsTotal <= 0` or `estTotal <= 0` (nothing to
 * normalize against — an empty/summary-only history) → null (the split is
 * unknown; the displays render bare `msgs N`, never fake zeros).
 */
export function computeMsgSplit(
  messages: AgentMessage[],
  msgsTotal: number,
): { tools: number; model: number; user: number } | null {
  const raw = { tools: 0, model: 0, user: 0 };
  for (const m of messages) {
    const bucket = classifyMessageTokens(m);
    if (bucket === null) continue;
    raw[bucket] += estimateMessageTokens(m);
  }
  const estTotal = raw.tools + raw.model + raw.user;
  if (msgsTotal <= 0 || estTotal <= 0) return null;
  const scale = msgsTotal / estTotal;
  return {
    tools: Math.round(raw.tools * scale),
    model: Math.round(raw.model * scale),
    user: Math.round(raw.user * scale),
  };
}

/**
 * The multi-line report `/context` appends as an info item: the used/window
 * total, the system / summary / messages split (where the tokens come
 * from), and the compaction trigger with its headroom. "—" marks an unknown
 * window; the no-usage case reports the window alone (nothing to break down
 * yet).
 */
export function contextReport(state: TuiState): string {
  const bd = contextBreakdown(state);
  const win = state.contextWindow > 0 ? fmtTokens(state.contextWindow) : "—";
  if (bd.total <= 0) {
    return win === "—" ? "context: — (no usage yet)" : `context: ${win} window (no usage yet)`;
  }
  const pct = state.contextWindow > 0 ? ` (${Math.round((bd.total / state.contextWindow) * 100)}%)` : "";
  const lines = [
    `context: ${fmtTokens(bd.total)}/${win}${pct}`,
    `  system prompt: ${fmtTokens(bd.system)} (fixed floor)`,
  ];
  if (bd.summary > 0) lines.push(`  summary: ${fmtTokens(bd.summary)}`);
  // docs/07 §7 F1: the messages bucket split by origin (tools / model /
  // user), when the message snapshot has been seen (unknown → the bare
  // line, never a fake zero split).
  const split =
    state.msgSplit !== null && bd.messages > 0
      ? ` (tools ${fmtTokens(state.msgSplit.tools)} · model ${fmtTokens(state.msgSplit.model)} · user ${fmtTokens(state.msgSplit.user)})`
      : "";
  lines.push(`  messages: ${fmtTokens(bd.messages)}${split}`);
  // docs/07 item 1: the last call's in/out split + how much of the input
  // came from the endpoint's prompt cache, and the session-cumulative
  // cache traffic. Omitted entirely when the endpoint reports no cache
  // data (no misleading zeros).
  const u = state.lastUsage;
  if (u) {
    const cached =
      u.cacheRead !== undefined && u.cacheRead > 0 ? ` (cached ${fmtTokens(u.cacheRead)})` : "";
    lines.push(`  last call: in ${fmtTokens(u.input)}${cached} / out ${fmtTokens(u.output)}`);
  }
  if (state.cacheReadTotal > 0 || state.cacheWriteTotal > 0) {
    const w = state.cacheWriteTotal > 0 ? ` · write ${fmtTokens(state.cacheWriteTotal)}` : "";
    lines.push(`  session cache: read ${fmtTokens(state.cacheReadTotal)}${w}`);
  }
  if (bd.threshold > 0) {
    lines.push(
      bd.headroom > 0
        ? `  compaction: at ${fmtTokens(bd.threshold)} — ${fmtTokens(bd.headroom)} headroom left`
        : `  compaction: DUE — over the trigger by ${fmtTokens(-bd.headroom)}`,
    );
  }
  // docs/07 item 4: how often compaction has fired this session and what the
  // LAST one did (tokensBefore → summary size + msgs kept). The summary size
  // is the same chars/4 estimate the breakdown's `summary` line uses. A
  // (degraded) suffix marks a rule-based fallback (no LLM summary).
  if (state.compactionCount > 0 && state.lastCompaction !== null) {
    const lc = state.lastCompaction;
    const summaryTok = fmtTokens(Math.ceil(lc.summaryChars / 4));
    const degraded = lc.degraded ? " (degraded)" : "";
    lines.push(
      `  compactions: ${state.compactionCount} · last: ${fmtTokens(lc.tokensBefore)} → ${summaryTok} summary + ${lc.messagesKept} msgs kept${degraded}`,
    );
  }
  // docs/07 item 2: how fast the context is filling (the last turn's delta +
  // the mean of the recent history) and how many turns until compaction.
  // Omitted on the first turn (no delta yet).
  if (state.contextDelta !== null) {
    const avg =
      state.deltaHistory.reduce((a, b) => a + b, 0) / state.deltaHistory.length;
    lines.push(
      `  growth: ${fmtDelta(state.contextDelta)} last turn · ${fmtDelta(avg)} avg (${state.deltaHistory.length} turn${state.deltaHistory.length === 1 ? "" : "s"})`,
    );
    const pred = compactionPrediction(state);
    if (pred !== null) lines.push(`  ${pred}`);
  }
  return lines.join("\n");
}

/**
 * The urgency color for the `context` bottom field, by how close the context
 * is to the compaction trigger (not the raw window — compaction fires at the
 * threshold, which is window − output − slack, so "close to the window" is
 * the wrong scale). Unknown (no window or no usage yet) → undefined (dim).
 */
export function contextUrgencyColor(state: TuiState): string | undefined {
  const bd = contextBreakdown(state);
  if (bd.threshold <= 0 || bd.total <= 0) return undefined;
  const ratio = bd.total / bd.threshold;
  if (ratio >= 0.9) return "red";
  if (ratio >= 0.7) return "yellow";
  return "green";
}

/**
 * Validate + coerce an unknown value (from a tool result's
 * `details.subtasks`) into a `SubtaskInfo[]`, or null when it is not a list
 * (defensive: the tool is the only producer, but a hand-crafted or future
 * result must not corrupt state). Pure — no I/O. Items that are not
 * objects with a usable name are dropped; ids fall back to 1-based
 * positions, unknown statuses to "queued" (mirrors the tool's
 * normalizeSubtaskFile so the two can never drift on shape).
 */
export function normalizeSubtaskList(parsed: unknown): SubtaskInfo[] | null {
  if (!Array.isArray(parsed)) return null;
  const out: SubtaskInfo[] = [];
  for (let i = 0; i < parsed.length; i++) {
    const it = parsed[i];
    if (it === null || typeof it !== "object" || Array.isArray(it)) continue;
    const r = it as Record<string, unknown>;
    const name = typeof r.name === "string" ? r.name : "";
    if (name === "") continue;
    const id = typeof r.id === "number" && Number.isFinite(r.id) ? Math.round(r.id) : i + 1;
    const status =
      r.status === "queued" || r.status === "in-progress" || r.status === "done" || r.status === "failed"
        ? r.status
        : "queued";
    out.push({ id, name, status });
  }
  return out;
}

/**
 * The elapsed-time format for the header's right-most item: `<s>s` under a
 * minute, `<m>m <ss>s` under an hour (seconds zero-padded to 2 — `3m 07s`),
 * `<h>h <mm>m` beyond (minutes zero-padded to 2 — `1h 04m`). Negative input
 * (a skewed clock) clamps to 0. Pure — unit-testable.
 */
export function formatElapsedMs(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
  if (m > 0) return `${m}m ${String(sec).padStart(2, "0")}s`;
  return `${sec}s`;
}

/** The value shown for one field ("—" when a static label is absent). */
export function bottomValue(state: TuiState, field: BottomField): string {
  switch (field) {
    case "model":
      return state.modelLabel;
    case "status":
      return state.busy ? "working…" : "idle";
    case "turn":
      return String(state.turn);
    case "tokens":
      return state.totalTokens > 0 ? `${state.totalTokens} total` : "—";
    case "context": {
      // Window from the model config; used = the last call's usage
      // (prompt+completion ≈ next prompt size — the compaction trigger's
      // own number) or, right after a compaction, the estimate of the new
      // [summary, …kept] context. Beyond used/window it shows WHERE the
      // tokens come from (system prompt / summary / messages) and WHEN
      // compaction fires (the trigger `@T`; "DUE" when already over it).
      // The headroom number lives in the multi-line `/context` report — the
      // one-liner stays short enough to fit a bottom line. "—" marks an
      // unknown side.
      const win = state.contextWindow > 0 ? fmtTokens(state.contextWindow) : "—";
      // F12 (docs/24 §2.1): persistent degraded marker in the bottom
      // context field — always visible while degraded, gone after
      // applyModelSwitch clears it. Least invasive: prefix the value.
      const deg = state.degraded === true ? "(no model) · " : "";
      if (state.contextTokens <= 0) return `${deg}${win === "—" ? "—" : `${win} window (no usage yet)`}`;
      const bd = contextBreakdown(state);
      const pct = state.contextWindow > 0 ? ` (${Math.round((bd.total / state.contextWindow) * 100)}%)` : "";
      const parts = [
        `${fmtTokens(bd.total)}/${win}${pct}`,
        // docs/07 §7 F2: the `sys` number splits into the prompt's VARIABLE
        // sections (project context · skills index) when the driver seeded
        // them; 0/0 (unknown) → the bare `sys N` (byte-identical to before).
        `sys ${fmtTokens(bd.system)}${
          state.systemPromptSections.ctx > 0 || state.systemPromptSections.skills > 0
            ? ` (ctx ${fmtTokens(state.systemPromptSections.ctx)} · skills ${fmtTokens(
                state.systemPromptSections.skills,
              )})`
            : ""
        }`,
        ...(bd.summary > 0 ? [`sum ${fmtTokens(bd.summary)}`] : []),
        // docs/07 §7 F1: the msgs number gains its origin split (t=tools,
        // m=model, u=user) once the message snapshot has been seen; before
        // that, the bare `msgs N` (unknown → never a fake zero).
        `msgs ${fmtTokens(bd.messages)}${
          state.msgSplit !== null && bd.messages > 0
            ? ` (t ${fmtTokens(state.msgSplit.tools)} · m ${fmtTokens(state.msgSplit.model)} · u ${fmtTokens(state.msgSplit.user)})`
            : ""
        }`,
      ];
      if (bd.threshold > 0) {
        parts.push(bd.headroom > 0 ? `@${fmtTokens(bd.threshold)}` : "DUE");
      }
      // docs/07 item 4: how many times compaction has fired (×1 is already
      // notable) — omitted until the first compaction.
      if (state.compactionCount > 0) parts.push(`×${state.compactionCount}`);
      // docs/07 item 2: how much the context changed on the last turn
      // (`+820` / ` −170k`) — omitted on the first turn (no prior size).
      if (state.contextDelta !== null) parts.push(fmtDelta(state.contextDelta));
      return deg + parts.join(" · ");
    }
    case "cache": {
      // docs/07 item 1: the last call's prompt-cache hit rate — how much of
      // the input the endpoint served from cache. `—` when the endpoint
      // never reports cached_tokens (absence of the field is NOT a 0% hit
      // rate — the two must not be confused).
      const u = state.lastUsage;
      if (!u || u.cacheRead === undefined || u.input <= 0) return "—";
      const pct = Math.min(100, Math.round((u.cacheRead / u.input) * 100));
      return `cached ${fmtTokens(u.cacheRead)}/${fmtTokens(u.input)} (${pct}%)`;
    }
    case "cwd":
      return state.info.cwd ?? "—";
    case "session":
      return state.info.session ?? "—";
    case "workers":
      // Endpoint visibility: the live worker set (state.workers, filled by
      // the driver's poller). Compact one-liner: `<count>: <model> t<turn>
      // <activity>` per worker, joined with " · "; done/failed workers get a
      // ✓/✗ mark so a finished endpoint stays visible until it is pruned.
      // More than 3 workers → the first 3 + a `+N` suffix (this is ONE
      // bottom line; bottomLines truncates it to the terminal width).
      return workersBottomValue(state.workers);
    case "subtasks":
      // Workstream progress: `done/total <name>`. The name is the ACTIVE
      // subtask (first in-progress by id) — that is what the agent is
      // working on RIGHT NOW; when none is in-progress but some remain, the
      // NEXT one (first queued) is shown with a `(next)` marker; all done →
      // `done`; the only remaining item failed → `(failed)`. The fraction is
      // done/total (a failed item is not done). Empty list → "none" (the
      // agent has not broken the work down yet). bottomLines truncates the
      // name to the terminal width. The line is colored PER SEGMENT in the
      // frame (subtasksLineAnsi): the fraction is dim, the name is tinted
      // by the shown subtask's status (in-progress → green, queued →
      // yellow, done → gray, failed → red), and "none" is dim.
      return subtasksBottomValue(state.subtasks);
  }
}

/**
 * One worker's segment string: `<model> t<turn>` + optional ` <activity>` +
 * optional done/failed mark. Shared by `workersBottomValue` (the plain
 * one-liner) and `workersBottomSpans` (the per-worker colored spans) so the
 * two can never drift. An empty activity (before a worker's first tool) is
 * omitted — no dangling space in the segment.
 */
function workerSegment(w: WorkerStatus): string {
  const mark = w.status === "done" ? " ✓" : w.status === "failed" ? " ✗" : "";
  const act = w.activity !== "" ? ` ${w.activity}` : "";
  return `${w.model} t${w.turn}${act}${mark}`;
}

/**
 * The `workers` field's one-liner, split out of bottomValue's switch to
 * keep the case readable (same pure contract: state in, string out).
 * See the `workers` case for the format.
 */
function workersBottomValue(workers: WorkerStatus[]): string {
  if (workers.length === 0) return "none";
  const shown = workers.slice(0, 3).map(workerSegment);
  const extra = workers.length - 3;
  const base = shown.join(" · ");
  // The overflow suffix is a count, not a worker — it is appended with a
  // plain space (not the " · " worker separator) so it reads as a summary
  // tail: `a t0 · b t0 · c t0 +1`.
  return extra > 0 ? `${workers.length}: ${base} +${extra}` : `${workers.length}: ${base}`;
}

/**
 * One subtask's status → the color of its name in the `subtasks` bottom
 * line (the progress at a glance): in-progress → "green" (the agent is
 * working on it RIGHT NOW), queued → "yellow" (next up — worth a glance),
 * done → "gray" (finished — dimmed, like a finished worker), failed →
 * "red" (something died — the only status that demands attention).
 */
export function subtaskStatusColor(status: SubtaskInfo["status"]): string {
  switch (status) {
    case "in-progress":
      return "green";
    case "queued":
      return "yellow";
    case "done":
      return "gray";
    case "failed":
      return "red";
  }
}

/**
 * The `subtasks` field's one-liner, split out of bottomValue's switch to
 * keep the case readable (same pure contract: state in, string out).
 * Format: `done/total <name>` — see the `subtasks` case for the selection
 * rules (active → next → all-done → failed-only).
 */
export function subtasksBottomValue(subtasks: SubtaskInfo[]): string {
  if (subtasks.length === 0) return "none";
  const total = subtasks.length;
  const done = subtasks.filter((s) => s.status === "done").length;
  const byId = [...subtasks].sort((a, b) => a.id - b.id);
  const active = byId.find((s) => s.status === "in-progress");
  if (active !== undefined) return `${done}/${total} ${active.name}`;
  if (done === total) return `${done}/${total} done`;
  const next = byId.find((s) => s.status === "queued");
  if (next !== undefined) return `${done}/${total} ${next.name} (next)`;
  // Nothing in-progress, not all done, nothing queued → the only remaining
  // state is failed item(s): name the first (by id) so the user sees WHICH
  // subtask died.
  const failed = byId.find((s) => s.status === "failed");
  return failed !== undefined ? `${done}/${total} ${failed.name} (failed)` : `${done}/${total}`;
}

/**
 * The `subtasks` bottom line as an ANSI string, exactly ONE row: a dim
 * `subtasks: ` prefix, the dim `done/total ` fraction, and the shown
 * subtask's name tinted by its status (subtaskStatusColor — in-progress
 * green, queued yellow, done gray, failed red). "none" (no subtasks yet)
 * is fully dim. The SGR codes match Ink's palette (green = \x1b[32m,
 * yellow = \x1b[33m, gray = \x1b[90m, red = \x1b[31m, dim = \x1b[2m —
 * chalk's named colors) so the line renders identically to the JSX the
 * rest of the chrome uses. The whole line is truncated to one row at
 * `width` (cli-truncate is ANSI-aware — SGR codes survive, so the frame
 * stays exactly `rows` tall).
 */
export function subtasksLineAnsi(subtasks: SubtaskInfo[], width: number): string {
  const dim = (s: string): string => `\u001b[2m${s}\u001b[0m`;
  const paint = (s: string, color: string): string => {
    const code =
      color === "green" ? "32" : color === "yellow" ? "33" : color === "red" ? "31" : "90";
    return `\u001b[${code}m${s}\u001b[0m`;
  };
  if (subtasks.length === 0) {
    return cliTruncate(dim("subtasks: none"), Math.max(1, width), { position: "end" });
  }
  const total = subtasks.length;
  const done = subtasks.filter((s) => s.status === "done").length;
  const byId = [...subtasks].sort((a, b) => a.id - b.id);
  // The same selection rules as subtasksBottomValue (active → all-done →
  // next → failed) — kept here so the colored line and the plain one-liner
  // can never disagree about WHICH subtask is shown.
  const active = byId.find((s) => s.status === "in-progress");
  if (active !== undefined) {
    return cliTruncate(
      dim("subtasks: ") + dim(`${done}/${total} `) + paint(active.name, subtaskStatusColor("in-progress")),
      Math.max(1, width),
      { position: "end" },
    );
  }
  if (done === total) {
    return cliTruncate(
      dim("subtasks: ") + dim(`${done}/${total} `) + paint("done", subtaskStatusColor("done")),
      Math.max(1, width),
      { position: "end" },
    );
  }
  const next = byId.find((s) => s.status === "queued");
  if (next !== undefined) {
    return cliTruncate(
      dim("subtasks: ") + dim(`${done}/${total} `) + paint(`${next.name} (next)`, subtaskStatusColor("queued")),
      Math.max(1, width),
      { position: "end" },
    );
  }
  const failed = byId.find((s) => s.status === "failed");
  if (failed !== undefined) {
    return cliTruncate(
      dim("subtasks: ") + dim(`${done}/${total} `) + paint(`${failed.name} (failed)`, subtaskStatusColor("failed")),
      Math.max(1, width),
      { position: "end" },
    );
  }
  return cliTruncate(dim(`subtasks: ${done}/${total}`), Math.max(1, width), { position: "end" });
}

/**
 * The `subtasks` field's EXPIRY (the same "settle to none" behavior the
 * `workers` field gets from pruneWorkerDir): the list is a live workstream
 * indicator — once nothing has changed within `staleMs` (the file's
 * `updatedAt` — refreshed by every create/mark), the field shows "none"
 * until the NEXT subtask activity. The rules, in order:
 *  - empty list → "none" (nothing to expire);
 * - any item still queued/in-progress, a run is in flight (`busy`), AND
 *   the field is not already expired → LIVE (never expires — the work is
 *   happening RIGHT NOW; a long tool call between marks must not blank
 *   the field);
 * - settled (all done/failed), or live but IDLE (the workstream was
 *   abandoned — aborted run, errored loop, or a model that stopped
 *   marking), and `updatedAt` within `staleMs` → still shown (the change
 *   just happened — the user wants to see the state, e.g. `5/5 done`,
 *   for a moment);
 * - and `updatedAt` older than `staleMs` → "none".
 *
 * The busy-aware live rule (audit F2): before it, a live list NEVER
 * expired, so an aborted/abandoned workstream (items stuck queued/
 * in-progress with no run in flight) pinned the field forever. While
 * idle, a live list now follows the same quiet window as a settled one —
 * an abandoned `2/5 foo` settles to "none" like everything else.
 *
 * The exemption is ARM-anchored (audit F1, superseding the first sticky
 * attempt): `busyArmed` is not "a run is in flight" but "the IN-FLIGHT
 * RUN has subtask activity of its own" (`subtasksArmedRun ===
 * runStartedAt`, maintained by applyEvent). A live list is protected only
 * while the run that produced the last activity is still running — an
 * UNRELATED later run (fresh runStartedAt, no subtask activity) gets no
 * exemption even if the previous run armed the list, and even if the
 * expiry deadline elapsed between two poll ticks while the flag was still
 * false. Nothing is sticky: each tick derives the flag from the CURRENT
 * snapshot + the CURRENT arm, so a newly observed external snapshot is
 * never judged with a stale flag (audit F3). Audit F1b closes the last
 * leak: the arm also carries the armed snapshot's IDENTITY
 * (`subtasksArmedSig`), so a live list that ANOTHER process wrote (the
 * poller mirrors a replacement for this run's list) cannot inherit this
 * run's exemption — the exemption is per (run, snapshot), not per run.
 * Pure (the driver computes `busyArmed` from the state and passes it
 * in); `now` and `busyArmed` are injectable for tests.
 */
export function subtasksExpired(
  subtasks: SubtaskInfo[],
  updatedAt: number,
  now: number,
  staleMs: number,
  busyArmed = false,
): boolean {
  if (subtasks.length === 0) return true;
  const live = subtasks.some((s) => s.status === "queued" || s.status === "in-progress");
  if (live && busyArmed) return false;
  return now - updatedAt > staleMs;
}

/**
 * The canonical IDENTITY of a subtask snapshot (audit F1b): the items'
 * (id, name, status) triple in order — deliberately NOT the updatedAt
 * stamp, so the arm survives nothing but a CONTENT change. A foreign list
 * mirrored by the poller has a different sig than the snapshot the armed
 * activity produced, so it cannot inherit that run's busy exemption.
 * Pure, deterministic (explicit field order → key order can never drift).
 */
export function subtaskItemsSig(items: SubtaskInfo[]): string {
  return JSON.stringify(items.map((s) => [s.id, s.name, s.status]));
}

/**
 * The busy exemption for the CURRENT state (audit F1): a run is in
 * flight AND the last subtask activity belongs to THAT run. Null-safe on
 * both sides (a never-armed list has `subtasksArmedRun === null`, which
 * must never match a null `runStartedAt` — hence the explicit null
 * check). Exported for the poller and tests; applyEvent maintains the
 * arm (create/mark → `subtasksArmedRun = runStartedAt`).
 *
 * Rev model (audit F1c/F1-legacy/F2, DESIGN.md): the arm's IDENTITY is
 * the armed write's monotonic REVISION (`subtasksArmedRev`), NOT a stamp
 * — `updatedAt = Date.now()` collides inside one millisecond (two
 * identical writes indistinguishable, F2) and a legacy result's receipt
 * time is never the file's write time (F1-legacy), so neither is fit to
 * identify the write. When a `snapshot` is passed (with its write
 * revision `rev`):
 *  - a legacy run-only arm (no sig, no rev — hand-built states) keeps the
 *    run-only check (nothing to compare);
 *  - a rev arm (`subtasksArmedRev > 0`) is owned iff `rev ===
 *    subtasksArmedRev` — EXACT write identity, unique per write (closes
 *    F1-legacy: the file's own live list carries the armed rev whatever
 *    its `updatedAt`; closes F2: a same-content rewrite is rev R+1, not R);
 *  - a legacy content-only arm (rev 0 — a legacy/custom result without
 *    `details.rev`) falls back to the content signature (audit F1b): a
 *    foreign list has different content, so it is still rejected.
 */
export function subtasksBusyArmed(
  state: {
    busy: boolean;
    runStartedAt: number | null;
    subtasksArmedRun: number | null;
    subtasksArmedSig?: string;
    subtasksArmedRev?: number;
  },
  snapshot?: SubtaskInfo[],
  rev?: number,
): boolean {
  if (!state.busy || state.subtasksArmedRun === null || state.subtasksArmedRun !== state.runStartedAt) {
    return false;
  }
  if (snapshot !== undefined) {
    const armedSig = state.subtasksArmedSig ?? "";
    const armedRev = state.subtasksArmedRev ?? 0;
    if (armedSig === "" && armedRev === 0) return true; // legacy: run-only
    if (armedRev > 0) {
      // Exact write identity: rev is bumped under the session lock by
      // every write, so a match means the snapshot IS the armed write
      // (same content included) and anything else — same-content rewrite,
      // restore, foreign list — is not.
      return rev === armedRev;
    }
    // Legacy content-only arm (rev 0): content match is all it claims.
    return armedSig === subtaskItemsSig(snapshot);
  }
  return true;
}

/**
 * One tick of the driver's `subtasks` expiry poller, as a PURE decision
 * (the same extraction convention as telegramBusyDecision — the poller's
 * closure in run.tsx only does the file read and the state push).
 *
 * `file` is the session list-file snapshot (items + expiry clock + write
 * revision), or null for a SESSIONLESS run (the tool keeps the list in
 * memory — there is no file; the tick then expires from the state's own
 * activity stamp, audit F3). `file.rev` is optional and defaults to 0 =
 * a legacy file with no write identity (written before revisions existed).
 *
 * Change detection (audit F1b + A2): for a file-backed session the
 * signature covers ONLY the file snapshot — never the derived `expired`
 * flag — and the push condition compares EVERYTHING the push writes
 * against the live state: the file-vs-last-snapshot signature (items,
 * updatedAt AND rev — a same-content different-rev write IS a change, so
 * a foreign same-millisecond rewrite cannot hide behind an identical
 * signature), the displayed ITEMS vs the file's items (audit A2: same
 * updatedAt with different content — e.g. a same-millisecond write, or
 * applyEvent's mirror of a result that raced a later file write), the
 * activity stamp, the mirrored write revision, and the derived expiry
 * flag. The old
 * version folded `expired` into the signature alone, so an out-of-band
 * flip of `state.subtasksExpired` (applyEvent's un-expire on create/mark)
 * desynced the poller permanently: it recomputed the same signature it
 * last pushed and never re-expired the display, pinning a settled list on
 * screen forever after any `list` call. Comparing the live state makes
 * the poller self-healing: whenever the state and the file's view of the
 * world disagree on ANY pushed field, the file's view wins on the next
 * tick (and while they agree, nothing is pushed — no 5s churn).
 *
 * ARM OWNERSHIP (rev model, DESIGN.md — supersedes the (items, stamp)
 * identity): the exemption is bound to the armed activity's WRITE
 * REVISION (`subtasksArmedRev`), not to a timestamp — `updatedAt` is only
 * the expiry clock (audit F1-legacy: a legacy result's receipt time is
 * never the file's write time; audit F2: Date.now() collides within one
 * millisecond). The tick:
 *  - exempts a snapshot iff its rev EQUALS the armed rev (exact write
 *    identity — closes F1-legacy and F2), falling back to the content
 *    signature for a legacy rev-0 arm (audit F1b preserved);
 *  - reports `disarm` when the observed snapshot SUPERSEDES the armed
 *    write (rev > armedRev — a newer write, whatever its content);
 *  - LAGGING-READ SKIP (audit F3): while the owning run is in flight and
 *    armed (rev R), a file snapshot with rev < R raced the armed write
 *    (the tool result already established rev R under the session lock) —
 *    the tick neither mirrors it nor derives the expiry from it (push:
 *    false, disarm: false). The display keeps the owned snapshot, the arm
 *    survives for the real write, and — crucially — the older snapshot is
 *    never "accepted", so a later exact restore to rev R with the armed
 *    content is genuinely the armed write again (re-exempting is correct)
 *    and a restore to rev > R is a foreign write (disarm, no exemption).
 *    The skip is gated on the exemption actually being in effect
 *    (busyArmed): once the owning run is over the arm protects nothing,
 *    and the file (however old its rev) is the truth the display follows.
 * After a disarm the driver clears the arm fields and the deadline rules
 * alone decide, until the run's NEXT real subtask activity re-arms.
 */
export interface SubtasksPollTick {
  /** The current state's subtask fields (the poller's view to reconcile). */
  subtasks: SubtaskInfo[];
  subtasksExpired: boolean;
  subtasksUpdatedAt: number;
  /**
   * The busy exemption for the current run (audit F1): computed by the
   * driver via subtasksBusyArmed(state) — "a run is in flight AND the
   * last subtask activity belongs to it". NOT plain `state.busy`.
   * Optional (defaults false = no exemption) so pure decision tests can
   * omit it.
   */
  busyArmed?: boolean;
  /**
   * Audit F1b: the armed snapshot CONTENT signature (`state.subtasksArmedSig`).
   * Used ONLY as the identity fallback for a legacy rev-0 arm (a
   * legacy/custom result without `details.rev`): the exemption then
   * requires the evaluated snapshot to still match it — a foreign list
   * (this run's list replaced by another process) never inherits the
   * exemption, even while the owning run is in flight. Undefined/"" = no
   * identity constraint (pure decision tests, legacy states).
   */
  subtasksArmedSig?: string;
  /**
   * Rev model (audit F1c/F1-legacy/F2): the armed WRITE REVISION
   * (`state.subtasksArmedRev`) — the ownership identity. The exemption
   * requires the evaluated snapshot's rev to EQUAL it (exact write
   * identity); 0 = no write identity → the content-signature fallback.
   */
  subtasksArmedRev?: number;
  /**
   * The rev of the currently MIRRORED list (`state.subtasksRev`) — one of
   * the pushed fields the self-healing comparison checks (a state whose
   * mirrored rev disagrees with the file's is re-synced on the next tick).
   */
  subtasksRev?: number;
}

export interface SubtasksPollResult {
  /** Push a new state (and repaint)? */
  push: boolean;
  /** The fields to push (meaningful only when `push`). */
  subtasks: SubtaskInfo[];
  subtasksExpired: boolean;
  subtasksUpdatedAt: number;
  /**
   * The write revision to mirror (the file's rev, or the state's own for
   * the sessionless branch) — pushed into `subtasksRev` with the list.
   */
  rev: number;
  /** The new file signature (meaningful only when `push` and file-backed). */
  sig: string;
  /**
   * The observed snapshot SUPERSEDED the armed write — a rev STRICTLY
   * newer than the armed one (a foreign write, whatever its content). The
   * driver must CLEAR the arm fields (`subtasksArmedRun`/
   * `subtasksArmedSig`/`subtasksArmedRev`): the exemption belongs to the
   * armed write, and once the file holds a newer write the exemption is
   * over — even if a later foreign write happens to reproduce the armed
   * content (A→B→A). An older-rev snapshot never disarms (a lagging read
   * cannot supersede the armed write; the arm survives for the real
   * write, and the snapshot is not mirrored at all — see the
   * lagging-read skip). A legacy rev-0 arm never disarms (rev 0 cannot
   * order writes).
   */
  disarm: boolean;
}

export function subtasksPollTick(opts: {
  state: SubtasksPollTick;
  file: { items: SubtaskInfo[]; updatedAt: number; rev?: number } | null;
  lastSig: string | null;
  now: number;
  staleMs: number;
}): SubtasksPollResult {
  // Rev model (DESIGN.md): the exemption belongs to the armed activity's
  // OWN write — identified by its monotonic revision, not by a timestamp
  // and not by content — and is evaluated per snapshot (the in-memory
  // list or the file's list), so a replacement observed mid-tick is judged
  // on its own merits, never with the armed list's exemption.
  //  - rev arm (armedRev > 0): owned iff the snapshot's rev === armedRev.
  //    Unique per write (bumped under the session lock), so a same-content
  //    rewrite in the same millisecond is rev R+1 and NOT exempt (F2), and
  //    the owning run's own live file is exempt whatever its updatedAt
  //    (F1-legacy — the receipt time is the clock, never the identity).
  //  - legacy content-only arm (armedRev === 0, sig set): content match
  //    is all it claims (a foreign list differs → rejected, F1b).
  //  - no identity at all (sig "" and rev 0, hand-built/legacy): run-only.
  // DISARM on SUPERSEDE: rev > armedRev is a newer write → the exemption
  // is over. rev < armedRev is the LAGGING-READ case (F3): never a disarm,
  // never mirrored while the owning run is armed (see below).
  const armedSigOf = (): string => opts.state.subtasksArmedSig ?? "";
  const armedRevOf = (): number => opts.state.subtasksArmedRev ?? 0;
  const hasIdentity = (): boolean => armedSigOf() !== "" || armedRevOf() !== 0;
  const exemptFor = (items: SubtaskInfo[], rev: number): boolean => {
    if (opts.state.busyArmed !== true) return false;
    if (!hasIdentity()) return true; // legacy/hand-built: run-only check
    const armedRev = armedRevOf();
    if (armedRev > 0) return rev === armedRev; // exact write identity
    // Legacy rev-0 arm: content match is all it ever claimed (F1b).
    return subtaskItemsSig(items) === armedSigOf();
  };
  const disarmFor = (items: SubtaskInfo[], rev: number): boolean => {
    const armedRev = armedRevOf();
    if (armedRev === 0) return false; // no rev identity → cannot order writes
    if (rev < armedRev) return false; // lagging read → cannot supersede
    if (rev === armedRev) return false; // the armed write itself
    return true; // rev > armedRev: a newer write superseded the armed one
  };
  if (opts.file === null) {
    // Sessionless (in-memory): the state IS the list; only the expired
    // flag can move (nothing else has changed — no run of code touches
    // these fields without going through applyEvent, which keeps the arm
    // and the mirrored rev in sync, so `disarm` never fires for a real
    // sessionless run).
    const stateRev = opts.state.subtasksRev ?? 0;
    const expired = subtasksExpired(
      opts.state.subtasks,
      opts.state.subtasksUpdatedAt,
      opts.now,
      opts.staleMs,
      exemptFor(opts.state.subtasks, stateRev),
    );
    return {
      push: expired !== opts.state.subtasksExpired,
      subtasks: opts.state.subtasks,
      subtasksExpired: expired,
      subtasksUpdatedAt: opts.state.subtasksUpdatedAt,
      rev: stateRev,
      sig: opts.lastSig ?? "",
      disarm: disarmFor(opts.state.subtasks, stateRev),
    };
  }
  const fileRev = opts.file.rev ?? 0;
  const armedRev = armedRevOf();
  // LAGGING-READ SKIP (audit F3, the crucial half; refined by cycle-1
  // finding 4): while the owning run is armed and in flight (busyArmed —
  // the exemption actually in effect), a file snapshot with rev < armedRev
  // raced the armed write: the tool result already established rev =
  // armedRev as the truth under the session lock, so this older snapshot is
  // a transient lagging read or a rollback — neither is the armed write.
  // Do NOT mirror it and do NOT take its clock: the display keeps the
  // RETAINED snapshot and the arm survives for the real write (disarm:
  // false). Because the older snapshot is never "accepted", a later exact
  // restore to rev = armedRev with the armed content is genuinely the armed
  // write again (exempting it is correct), and a restore to rev > armedRev
  // is a plain foreign write (disarm + deadline rules). BUT the skip only
  // ignores the older FILE's view — it must not freeze the RETAINED view:
  // the exemption protects LIVE items only, so a settled (all done/failed)
  // retained list still follows the quiet window from its OWN clock even
  // while the owning run is busy and the file keeps reading old. Derive
  // the expiry from the retained state (its items, its mirrored rev, the
  // mirrored activity clock) and push an expiry-only change when it flips
  // — otherwise a lagging/rolled-back file could keep a settled list
  // visible indefinitely during a long unrelated tool call (the cycle-1
  // finding). Gated on busyArmed: once the owning run is over the
  // exemption protects nothing and the file is the truth the display
  // follows, rev or no rev.
  if (opts.state.busyArmed === true && armedRev > 0 && fileRev < armedRev) {
    const stateRev = opts.state.subtasksRev ?? 0;
    const retainedExpired = subtasksExpired(
      opts.state.subtasks,
      opts.state.subtasksUpdatedAt,
      opts.now,
      opts.staleMs,
      exemptFor(opts.state.subtasks, stateRev),
    );
    return {
      // Expiry-only change; the retained items/clock/rev never move.
      push: retainedExpired !== opts.state.subtasksExpired,
      subtasks: opts.state.subtasks,
      subtasksExpired: retainedExpired,
      subtasksUpdatedAt: opts.state.subtasksUpdatedAt,
      rev: stateRev,
      sig: opts.lastSig ?? "",
      disarm: false,
    };
  }
  const expired = subtasksExpired(
    opts.file.items,
    opts.file.updatedAt,
    opts.now,
    opts.staleMs,
    exemptFor(opts.file.items, fileRev),
  );
  const sig = JSON.stringify({ items: opts.file.items, updatedAt: opts.file.updatedAt, rev: fileRev });
  const push =
    sig !== opts.lastSig ||
    opts.state.subtasksExpired !== expired ||
    opts.state.subtasksUpdatedAt !== opts.file.updatedAt ||
    // The mirrored write identity disagrees with the file's (pushed field).
    (opts.state.subtasksRev ?? 0) !== fileRev ||
    // Audit A2: the displayed items differ from the file's (same stamp,
    // different content — a same-millisecond write, or applyEvent's
    // mirror racing a later file write). The file wins.
    JSON.stringify(opts.state.subtasks) !== JSON.stringify(opts.file.items);
  return {
    push,
    subtasks: opts.file.items,
    subtasksExpired: expired,
    subtasksUpdatedAt: opts.file.updatedAt,
    rev: fileRev,
    sig,
    disarm: disarmFor(opts.file.items, fileRev),
  };
}

/**
 * One segment of the `workers` bottom line: the plain text (byte-identical to
 * `workerSegment`) plus the per-worker color. `running` → "green" (the active
 * endpoint for the current workstream); `done`/`failed` → "gray" (a model that
 * already ran — its name + turn count stay visible, dimmed).
 */
export interface WorkerSpan {
  text: string;
  color: "green" | "gray";
}

/**
 * The per-worker segments of the `workers` bottom line, in display order
 * (same order as `workersBottomValue`: oldest-start first, first 3 shown,
 * overflow collapsed into the `+N` suffix). Pure: `state.workers` in, spans
 * out. The renderer (app.tsx) draws a dim `workers: ` prefix, these spans
 * joined by a dim " · ", and a dim ` +N` suffix when `extra > 0`.
 */
export function workersBottomSpans(
  workers: WorkerStatus[],
): { spans: WorkerSpan[]; extra: number; count: number } {
  const count = workers.length;
  const spans = workers.slice(0, 3).map(
    (w): WorkerSpan => ({
      text: workerSegment(w),
      color: w.status === "running" ? "green" : "gray",
    }),
  );
  const extra = Math.max(0, count - 3);
  return { spans, extra, count };
}

/**
 * The `workers` reserved line as an ANSI string, exactly ONE row: a dim
 * `workers: ` prefix + dim `<count>: ` (the same count the plain one-liner
 * carries), the per-worker spans from `workersBottomSpans` (running → green,
 * done/failed → gray — a model that already ran keeps its name + turn count
 * visible, dimmed), joined by a dim " · ", and a dim ` +N` overflow suffix.
 * The SGR codes match Ink's palette (green = \x1b[32m,
 * gray = \x1b[90m, dim = \x1b[2m — chalk's named colors), so the line renders
 * identically to the JSX the rest of the chrome uses. The whole line is
 * truncated to one row at `width` (cli-truncate is ANSI-aware — SGR codes
 * survive, so the frame stays exactly `rows` tall).
 */
export function workersLineAnsi(state: TuiState, width: number): string {
  const { spans, extra, count } = workersBottomSpans(state.workers);
  const dim = (s: string): string => `\u001b[2m${s}\u001b[0m`;
  // No workers → the plain "workers: none" (dim), matching the old one-liner.
  if (count === 0) return cliTruncate(dim("workers: none"), Math.max(1, width), { position: "end" });
  // The dim `workers: ` prefix + dim `<count>: ` (the same count the plain
  // one-liner carries) + the per-worker spans (green/gray) + dim ` +N`.
  const parts: string[] = [dim("workers: "), dim(`${count}: `)];
  spans.forEach((s, i) => {
    if (i > 0) parts.push(dim(" · "));
    parts.push(s.color === "green" ? `\u001b[32m${s.text}\u001b[0m` : `\u001b[90m${s.text}\u001b[0m`);
  });
  if (extra > 0) parts.push(dim(` +${extra}`));
  return cliTruncate(parts.join(""), Math.max(1, width), { position: "end" });
}

/**
 * The RESERVED_BOTTOM_LINES strings drawn under the input line: one
 * `field: value` per selected field, in order, each truncated to one row
 * at `width`. Fewer fields than lines → the rest are empty (the renderer
 * substitutes a space so the row keeps its height). Unknown keys are skipped
 * defensively — the command validates at set-time.
 */
export function bottomLines(state: TuiState, width: number): string[] {
  const lines: string[] = [];
  for (const key of state.bottom) {
    if (lines.length >= RESERVED_BOTTOM_LINES) break;
    const i = (BOTTOM_FIELDS as readonly string[]).indexOf(key);
    if (i === -1) continue;
    lines.push(
      cliTruncate(`${key}: ${bottomValue(state, BOTTOM_FIELDS[i]!)}`, Math.max(1, width), { position: "end" }),
    );
  }
  while (lines.length < RESERVED_BOTTOM_LINES) lines.push("");
  return lines;
}

/**
 * The tint for the `workers` bottom field, by how many workers are RUNNING
 * (endpoint visibility): any running → "green" (endpoints are actively
 * working), workers present but none running (all done/failed) → "yellow"
 * (the fan-out has settled — worth a look), none at all → undefined (dim —
 * the field shows "none", which is not news).
 */
export function workersUrgencyColor(state: TuiState): string | undefined {
  const w = state.workers;
  if (w.length === 0) return undefined;
  return w.some((x) => x.status === "running") ? "green" : "yellow";
}

/**
 * The colors for the RESERVED_BOTTOM_LINES, aligned one-for-one with
 * `bottomLines(state, width)`: the `context` field is tinted by compaction
 * urgency (green → yellow → red as the context nears the trigger; undefined
 * = dim when unknown), the `workers` field by how many workers are running
 * (green/yellow/undefined — see workersUrgencyColor), every other field is
 * undefined (the renderer dims it). It mirrors bottomLines' iteration
 * EXACTLY (same skip of unknown keys, same RESERVED_BOTTOM_LINES cap, same
 * padding) so line i's color pairs with line i's text — including when an
 * unknown key would shift indices.
 */
export function bottomLineColors(state: TuiState): (string | undefined)[] {
  const colors: (string | undefined)[] = [];
  for (const key of state.bottom) {
    if (colors.length >= RESERVED_BOTTOM_LINES) break;
    if (!(BOTTOM_FIELDS as readonly string[]).includes(key)) continue;
    if (key === "context") colors.push(contextUrgencyColor(state));
    else if (key === "workers") colors.push(workersUrgencyColor(state));
    else colors.push(undefined);
  }
  while (colors.length < RESERVED_BOTTOM_LINES) colors.push(undefined);
  return colors;
}

/**
 * The one-line report `/stats` appends as an info item: session turn
 * count, cumulative tokens, tool-call count, and the session file size
 * (bytes, when the caller could measure it — the driver does the I/O;
 * this stays pure). "—" marks a value the session does not carry: no
 * session file was configured (info.session absent) or its size is
 * unknown (undefined) — a missing/unreadable file reports as unknown.
 */
export function statsLine(state: TuiState, sessionBytes?: number): string {
  const session = state.info.session !== undefined ? `${state.info.session} (${sessionBytes ?? "?"} bytes)` : "—";
  return `stats: ${state.turn} turn(s), ${state.totalTokens} tokens, ${state.toolCalls} tool call(s), session: ${session}`;
}

/**
 * F2 (docs/08 §7) — the `/stats_loop_guard` report: how often the loop
 * guard's autonomous retry (H5) actually RECOVERED, over this TUI session
 * (the process lifetime — the events are not persisted, so the counters
 * reset on restart, like the other tallies).
 *
 * `fired` = the number of RUNS in which the loop guard fired and the loop
 * converted the hit into an approach-changing retry (one per run).
 * `recovered` = the number of RUNS that fired at least one retry and then
 * ended with a clean `stop` (the model changed approach and the run ended
 * normally — the retry earned its keep). A run that fired but ended `loop`
 * (retry budget spent) or `stall`/`budget`/`length`/`error`/`aborted` did
 * not complete: counted in `fired`, not in `recovered`. The rate is the
 * answer to "does the auto-retry earn its keep" — the evidence for whether
 * a stall detector (or a higher retry budget) is worth building.
 */
export function statsLoopGuardLine(state: TuiState): string {
  const { fired, recovered } = state.guardRetry;
  if (fired === 0) {
    return "loop guard: no guard-retry fires this session (the loop guard has not fired)";
  }
  const rate = ((recovered / fired) * 100).toFixed(0);
  const verdict =
    recovered === fired
      ? "every fire recovered"
      : recovered === 0
        ? "no fire recovered (none completed after the retry)"
        : `${fired - recovered} fire(s) did not complete after the retry`;
  return `loop guard: ${fired} fire(s), ${recovered} recovered (${rate}%) — ${verdict} (this session)`;
}

/**
 * F1 (docs/08 §9, D32) — the `/stats_progress` report: the no-progress
 * detectors' telemetry over this TUI session (process lifetime; the events
 * are not persisted, so the counters reset on restart, like every other
 * tally). One line per kind: `fired` = runs in which the condition was
 * detected at least once; `recovered` = runs that, after a fire,
 * re-established ground truth before ending (a successful tool call for
 * `no-success`; an EXECUTED bash call — even a failing one — for
 * `no-verification`). This is the data the mode flip needs, AND the
 * false-positive audit: a high fire rate with a low recovery rate means the
 * DETECTOR is wrong, not the model.
 */
export function statsProgressLine(state: TuiState): string {
  const kinds: Array<[ProgressKind, string]> = [
    ["no-success", "no-success (variant B: every tool call failed for a row of turns)"],
    ["no-verification", "no-verification (variant A3: same-target edits with nothing run in between)"],
  ];
  const lines = kinds.map(([kind, label]) => {
    const { fired, recovered } = state.progressStats[kind];
    if (fired === 0) return `  ${label}: 0 fires this session`;
    const rate = ((recovered / fired) * 100).toFixed(0);
    return `  ${label}: ${fired} fire(s), ${recovered} recovered (${rate}%)`;
  });
  return "no-progress detectors (this session):\n" + lines.join("\n");
}

/**
 * C34 — the multi-line report `/models` (no arg) appends as an info item:
 * one line per model in the catalog, the ACTIVE one marked with `*`. Each
 * line shows id + provider + window (so a switch's effect on the context
 * field is visible before it happens); an OpenRouter entry with a resolved
 * price (state.modelPrices, driver-fetched) appends the priceSuffix
 * (`  $0.10/M in · $0.50/M out`) — the same suffix the picker rows use.
 * An empty catalog reports the bare "no models" note (the driver seeds the
 * catalog, so this only happens if it supplied none).
 */
export function modelsListReport(state: TuiState): string {
  if (state.models.length === 0) return "models: (no catalog supplied)";
  const lines = state.models.map((m) => {
    const active = m.id === state.modelLabel ? "* " : "  ";
    return `${active}${m.id}  [${m.provider}]  window ${fmtTokens(m.contextWindow)}${priceSuffix(m.provider, m.id, state.modelPrices)}`;
  });
  return `models (${state.models.length}) — * = active:\n` + lines.join("\n");
}

/**
 * C34 — the pure model switch: find `modelId` in the catalog and return the
 * state with the active model's identity + context field re-seeded (the
 * driver re-resolves the FULL ModelConfig by id and rebuilds the stream —
 * the state machine only updates what it renders). Returns null when the id
 * is unknown (the caller reports it) — so a typo can never silently switch.
 * The context estimate (contextTokens) is left as-is: the next turn's usage
 * will re-measure it against the new window.
 */
export function applyModelSwitch(state: TuiState, modelId: string): TuiState | null {
  const m = state.models.find((x) => x.id === modelId);
  if (m === undefined) return null;
  return {
    ...state,
    modelLabel: m.id,
    contextWindow: m.contextWindow,
    maxTokens: m.maxTokens,
    // Preserve `undefined` (unset) — a legitimate 0 must not become "unset".
    compactionReserve: m.compactionReserve,
    // docs/24 §2.3: a successful switch to a REAL catalog model ends the
    // degraded boot — the turn guard lifts with it (the wave-2 hot-swap
    // rides this same machinery). A switch settles on a real endpoint by
    // construction (the id was found in the catalog).
    degraded: false,
  };
}

// ── C38 — the interactive model picker ─────────────────────────────────────
// Bare `/models` opens a modal list of the catalog (the active model's row
// highlighted); ↑/↓ move the highlight, enter switches to the highlighted
// model, esc closes without switching. The state machine only carries the
// highlight (modelPicker); the SWITCH itself is applyModelSwitch (the driver
// re-resolves the full ModelConfig by id, as for the typed `/models <id>`).
// The picker is an input lock like a pending approval: while open, typing,
// history and submit are inert (the keybinding table in app.tsx routes
// arrows/enter/esc here instead).

/** The row the picker opens on: the ACTIVE model's index (null when the
 * catalog is empty or the active model is not in it — e.g. a catalog that
 * was replaced after startup). */
export function modelPickerInitialIndex(state: TuiState): number | null {
  const i = state.models.findIndex((m) => m.id === state.modelLabel);
  return i >= 0 ? i : null;
}

/** Open the picker (bare `/models`). No catalog → the closed state,
 * unchanged (the caller reports "no catalog supplied"). */
export function modelPickerOpen(state: TuiState): TuiState {
  const idx = modelPickerInitialIndex(state);
  if (idx === null) return state;
  return { ...state, modelPicker: idx };
}

/**
 * ↑/↓ while the picker is open: move the highlight (wrap-around, like the
 * D16 completion menu). Null when the picker is closed — the caller falls
 * through to history navigation.
 */
export function modelPickerNav(s: TuiState, dir: -1 | 1): TuiState | null {
  if (s.modelPicker === null || s.models.length === 0) return null;
  const cur = Math.min(s.modelPicker, s.models.length - 1);
  return { ...s, modelPicker: (cur + dir + s.models.length) % s.models.length };
}

/**
 * Enter while the picker is open: switch to the highlighted model (the
 * switch is applyModelSwitch — label + context field re-seeded; the driver
 * re-resolves the full ModelConfig by id, exactly as for a typed
 * `/models <id>`), then close the picker. Null when the picker is closed —
 * the caller runs the normal submit path.
 */
export function modelPickerConfirm(s: TuiState): TuiState | null {
  if (s.modelPicker === null || s.models.length === 0) return null;
  const cur = Math.min(s.modelPicker, s.models.length - 1);
  const m = s.models[cur]!;
  const next = applyModelSwitch(s, m.id);
  if (next === null) return { ...s, modelPicker: null }; // defensive: can't happen
  return { ...next, modelPicker: null };
}

/** Esc while the picker is open: close it, no switch. Null when closed. */
export function modelPickerClose(s: TuiState): TuiState | null {
  if (s.modelPicker === null) return null;
  return { ...s, modelPicker: null };
}

// ───────────────────────── /display-bottom field picker ─────────────────────
// The bottomFields modal — the same modal treatment as the model picker
// (C38), one row per BOTTOM_FIELDS entry. The highlight (state.bottomFields)
// starts on the row the CURRENT selection begins with (bottomFieldsInitialIndex;
// first row when the selection is empty). Space toggles the highlighted
// field in/out of the pending selection (bottomFieldsToggle — the pending
// selection IS state.bottom while the picker is open, so a space-toggle is
// immediately visible in the reserved lines below); enter applies (the
// current state.bottom, unchanged by the nav/toggle semantics — it already
// IS the applied selection) and closes (bottomFieldsConfirm); esc closes
// without applying (bottomFieldsClose — the pending toggles are discarded
// by restoring the selection the picker opened with, carried in the
// driver's open-time baseline snapshot).

/**
 * The row the picker opens on: the index of the first selected field in
 * BOTTOM_FIELDS order (the selection's starting point), or 0 when nothing
 * is selected.
 */
export function bottomFieldsInitialIndex(s: TuiState): number {
  for (let i = 0; i < BOTTOM_FIELDS.length; i++) {
    if (s.bottom.includes(BOTTOM_FIELDS[i]!)) return i;
  }
  return 0;
}

/** Open the picker: highlight the selection's starting row. */
export function bottomFieldsOpen(s: TuiState): TuiState {
  return { ...s, bottomFields: bottomFieldsInitialIndex(s) };
}

/** ↑/↓ while the picker is open: move the highlight (wrap-around). Null when closed. */
export function bottomFieldsNav(s: TuiState, dir: -1 | 1): TuiState | null {
  if (s.bottomFields === null) return null;
  const n = BOTTOM_FIELDS.length;
  const cur = Math.min(s.bottomFields, n - 1);
  return { ...s, bottomFields: (cur + dir + n) % n };
}

/**
 * Space while the picker is open: toggle the highlighted field in/out of
 * the pending selection (state.bottom — order of FIRST selection is
 * preserved, duplicates impossible by construction). Null when closed.
 */
export function bottomFieldsToggle(s: TuiState): TuiState | null {
  if (s.bottomFields === null) return null;
  const field = BOTTOM_FIELDS[Math.min(s.bottomFields, BOTTOM_FIELDS.length - 1)]!;
  const has = s.bottom.includes(field);
  const bottom = has ? s.bottom.filter((f) => f !== field) : [...s.bottom, field];
  return { ...s, bottom };
}

/**
 * Enter while the picker is open: apply the pending selection (already in
 * state.bottom — the toggles edited it live) and close. Null when closed.
 */
export function bottomFieldsConfirm(s: TuiState): TuiState | null {
  if (s.bottomFields === null) return null;
  return { ...s, bottomFields: null };
}

/**
 * Esc while the picker is open: close WITHOUT applying — restore the
 * selection the picker opened with (the baseline snapshot the driver took
 * at open time, passed in so this stays pure over state alone). Null when
 * closed.
 */
export function bottomFieldsClose(s: TuiState, baseline: string[]): TuiState | null {
  if (s.bottomFields === null) return null;
  return { ...s, bottomFields: null, bottom: baseline };
}

/**
 * The picker lines the frame renders above the top separator ("" → no
 * picker). One row per field: `> [x] name` (highlighted + selected) /
 * `  [x] name` (selected) / `> [ ] name` (highlighted) / `  [ ] name` —
 * plus a leading `*` (after the highlight marker) on the row the CURRENT
 * selection starts with, so the order of the selected fields is visible
 * at a glance. Hidden while an approval is pending (the input is locked
 * then anyway).
 */
export function bottomFieldsMenu(
  state: TuiState,
  width: number,
): { line: string; selected: boolean; on: boolean }[] {
  if (state.bottomFields === null || state.approval !== null) return [];
  const sel = Math.min(state.bottomFields, BOTTOM_FIELDS.length - 1);
  const firstIdx = state.bottom.length > 0 ? BOTTOM_FIELDS.indexOf(state.bottom[0] as BottomField) : -1;
  return (BOTTOM_FIELDS as readonly string[]).map((f, i) => {
    const on = state.bottom.includes(f);
    const line = `${i === sel ? "> " : "  "}${on ? "[x]" : "[ ]"}${i === firstIdx ? " *" : ""} ${f}`;
    return {
      line: cliTruncate(line, Math.max(1, width), { position: "end" }),
      selected: i === sel,
      on,
    };
  });
}

/**
 * The picker lines the frame renders above the top separator ("" → no
 * picker). One row per model: `> id  [provider]  window Nk` (highlighted)
 * or two leading spaces (not) — the same line shape modelsListReport uses
 * for its info item, so the modal and the list read identically. OpenRouter
 * entries with a resolved price (state.modelPrices) append the priceSuffix
 * at the row's END, so the existing width truncation clips the price first
 * on a narrow terminal (the window stays visible; the behavior is unchanged
 * for non-OpenRouter rows). Hidden while an approval is pending (the input
 * is locked then anyway).
 */
export function modelPickerMenu(state: TuiState, width: number): { line: string; selected: boolean }[] {
  if (state.modelPicker === null || state.approval !== null) return [];
  const sel = Math.min(state.modelPicker, state.models.length - 1);
  return state.models.map((m, i) => {
    const full = `${i === sel ? "> " : "  "}${m.id}  [${m.provider}]  window ${fmtTokens(m.contextWindow)}${priceSuffix(m.provider, m.id, state.modelPrices)}`;
    return { line: cliTruncate(full, Math.max(1, width), { position: "end" }), selected: i === sel };
  });
}

/**
 * A plain info item (dim in the output area). Returns the `info` VARIANT
 * (a `TuiItem`) so callers can read `startup` directly (undefined here).
 */
export const infoItem = (text: string): { kind: "info"; text: string; startup?: boolean } => ({
  kind: "info",
  text,
});

/**
 * A startup info item — the startup behavior block. Carries `startup: true`
 * so `itemLines` (lines.ts) colors it (cyan "Behavior:" header, green
 * labels) instead of the all-dim plain-info rendering. Returns the `info`
 * VARIANT (a `TuiItem`) so callers can read `startup` directly.
 */
export const startupInfoItem = (text: string): { kind: "info"; text: string; startup?: boolean } => ({
  kind: "info",
  text,
  startup: true,
});

/**
 * Handle a submitted `/…` line. Commands:
 *   /context                   multi-line info item: the context breakdown
 *                              (system prompt / summary / messages) and the
 *                              compaction trigger + headroom
 *   /display-bottom            opens the interactive field picker (the
 *                              bottomFields modal: one row per field,
 *                              checked when selected; ↑/↓ move, space
 *                              toggles, enter applies, esc closes)
 *   /display-bottom off|none   clear the bottom lines
 *   /display-bottom f1 f2 …    set the fields (deduped, order preserved)
 *   /models                    C38: opens the interactive model picker
 *                              (modelPicker: the catalog as a modal, the
 *                              active model's row highlighted; ↑/↓ move,
 *                              enter switches, esc closes). No catalog →
 *                              the "no models" note as an info item.
 *   /models <id>               switch the active model (re-seeds modelLabel +
 *                              the context field; the driver re-resolves the
 *                              full ModelConfig by id — see applyModelSwitch)
 *   /mcp                       WS12 (scope §7): one line per configured MCP
 *                              server, reflecting its §4.4 state (ready (N
 *                              tools) | starting | failed (<reason>) |
 *                              disabled). Driver-side, like /stats — the
 *                              driver measures the status string from the
 *                              live handles (this stays pure); undefined →
 *                              "no servers configured".
 *   /stats                     one info line: turns, tokens, tool calls,
 *                              session file (path + size in bytes)
 *   /stats_loop_guard          F2 (docs/08 §7): loop-guard telemetry — how
 *                              often the guard's autonomous retry (H5)
 *                              recovered, this session (fires / recovered
 *                              / rate)
 *   /stats_progress            F1 (docs/08 §9, D32): no-progress detector
 *                              telemetry — fires / recovered / rate per kind
 *                              (no-success, no-verification), this session
 * Feedback lands as an `info` item in the output area. `/quit` and `/exit`
 * are NOT handled here — the driver owns them (it must unmount). `/restart`
 * IS handled here (it appends the "relaunching" feedback info item); the
 * re-exec itself is performed by the driver. Returns `handled: false` for
 * every other line. `sessionBytes` is the session
 * file size in bytes, measured by the CALLER (the driver does the I/O —
 * this stays pure); undefined → the size renders as "?" (unknown).
 */
/** Step C disc3 m1 / disc4 A / disc5 A / disc6 A: the char-exact
 *  injective rendered form of a task id for `/episode` lines
 *  (driver renders with this; handlers escape the operator arg
 *  with this). Per-char codes (marker-doubling first, then class
 *  escapes; verified exhaustive over short strings):
 *    literal ␦→␦␦, ␚→␚␚, ␤→␤␤
 *    control→␦␚hh (hh = 2-digit lowercase hex of the code point)
 *    newline→␦␤, ':'→␚␦
 *  Ordinary ids unchanged. */
export function episodeTaskIdRendered(id: string): string {
  // disc6 A: char-exact — each control char encodes its own hex
  // pair (␦␚cx where cx = two lowercase hex digits of the code
  // point), so distinct controls never collide. Markers double
  // first; class escapes introduce markers only afterwards.
  return id
    .replace(/␦/g, "␦␦")
    .replace(/␚/g, "␚␚")
    .replace(/␤/g, "␤␤")
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, (c) => `␦␚${c.charCodeAt(0).toString(16).padStart(2, "0")}`)
    .replace(/\n/g, "␦␤")
    .replace(/:/g, "␚␦");
}

/**
 * `/fleet` argument parse (pure, exported so the driver and the handler
 * agree on exactly one regex — docs/23 §4 Phase A). Returns the raw scope
 * word ('' = bare command) when the line IS a /fleet command, null when
 * it is not. The scope's MEANING ("live" default | "all" | episode id)
 * is resolved on the scan side (`scanFleet`), not here.
 */
export function fleetArgOf(line: string): string | null {
  const fm = /^\/fleet(?:\s+(\S+))?\s*$/.exec(line.trim());
  return fm === null ? null : (fm[1] ?? "");
}

export function handleSlashCommand(
  s: TuiState,
  line: string,
  sessionBytes?: number,
  mcpStatus?: string,
  episodeStatus?: string,
  fleetStatus?: string,
): { state: TuiState; handled: boolean } {
  const withInfo = (st: TuiState, text: string): TuiState => ({
    ...st,
    items: [...st.items, { kind: "info", text }],
  });
  if (line.trim() === "/stats") {
    return { state: withInfo(s, statsLine(s, sessionBytes)), handled: true };
  }
  // Step C: /episode (and /episode <taskId>) — operator view of the
  // supervised episode this TUI is bound to. Driver-side read, like
  // /stats and /mcp: the driver supplies a pre-rendered status string
  // (state.ts stays pure; durable reads live in the driver). Bare
  // /episode shows the episode summary; an arg selects one task.
  // No episode bound (driver supplied undefined) reports that plainly.
  {
    const em = /^\/episode(?:\s+(.*))?$/.exec(line.trim());
    if (em !== null) {
      if (episodeStatus === undefined) {
        return { state: withInfo(s, "episode: no episode bound to this session (pass --episode <id> to bind one)"), handled: true };
      }
      const arg = (em[1] ?? "").trim();
      // disc6 m2: operator echo in replies is sanitized (the arg may
      // contain control chars typed/pasted into the input line).
      const argShown = arg.replace(/[\u0000-\u001f\u007f-\u009f]/g, "␦");
      if (arg === "") {
        return { state: withInfo(s, episodeStatus), handled: true };
      }
      // task selection happens on the pre-rendered lines (driver format:
      // header line first, then one "  <taskId>: ..." line per task).
      const lines = episodeStatus.split("\n");
      const hit = lines.find((l) => l.startsWith(`  ${episodeTaskIdRendered(arg)}:`));
      if (hit === undefined) {
        // disc2 m1: a truncated listing must not call an existing
        // task "unknown" — the trailer proves more tasks exist.
        const truncated = lines.some((l) => l.startsWith("  … (") && l.includes("more tasks not shown"));
        return {
          state: withInfo(s, truncated
            ? `episode: task '${argShown}' is beyond the shown cap (listing truncated — try /episode for the shown set)`
            : `episode: unknown task '${argShown}' (try /episode)`),
          handled: true,
        };
      }
      return { state: withInfo(s, `${lines[0] ?? "episode"}\n${hit}`), handled: true };
    }
  }
  // Phase A (docs/23 §4): /fleet [all|<episodeId>] — the read-only fleet
  // matrix. Driver-side read like /episode and /mcp (state.ts stays pure):
  // the driver parsed the scope with fleetArgOf and pre-rendered the scan;
  // undefined here means the driver declined (never happens in practice —
  // the driver always attempts the scan; it renders its own honest errors).
  if (fleetArgOf(line) !== null) {
    return { state: withInfo(s, fleetStatus ?? "fleet: scan unavailable"), handled: true };
  }
  if (line.trim() === "/mcp") {
    // WS12 (scope §7): one line per configured MCP server, reflecting its
    // §4.4 state (ready (N tools) | starting | failed (<reason>) | disabled).
    // Driver-side, like /stats — the driver measures the status string from
    // the live McpServerHandles (state.ts stays pure); undefined → no servers
    // were configured this launch (the flag was --mcp none / tre.json had
    // none), so we report that instead of an empty list.
    return { state: withInfo(s, mcpStatus ?? "mcp: no servers configured"), handled: true };
  }
  if (line.trim() === "/stats_loop_guard") {
    return { state: withInfo(s, statsLoopGuardLine(s)), handled: true };
  }
  if (line.trim() === "/stats_progress") {
    return { state: withInfo(s, statsProgressLine(s)), handled: true };
  }
  if (line.trim() === "/context") {
    return { state: withInfo(s, contextReport(s)), handled: true };
  }
  if (line.trim() === "/usage") {
    const rows = Object.entries(s.modelUsage).sort(([a], [b]) => a.localeCompare(b));
    const report = rows.length === 0
      ? "usage: no reported token usage in local sessions"
      : "usage — all local sessions by model (total prompts / new prompt / cached prompt / generated):\n" + rows.map(([id, u]) => `  ${id}: ${fmtTokens(u.promptNew + u.promptCached)} / ${fmtTokens(u.promptNew)} / ${fmtTokens(u.promptCached)} / ${fmtTokens(u.generated)}`).join("\n");
    return { state: withInfo(s, report), handled: true };
  }
  const mm = /^\/models(?:\s+(.*))?$/.exec(line.trim());
  if (mm !== null) {
    const arg = (mm[1] ?? "").trim();
    if (arg === "") {
      // C38: bare /models opens the interactive picker (↑/↓ + enter/esc)
      // instead of a static list. No catalog → the old note (the driver
      // seeds the catalog, so this only happens if it supplied none).
      if (s.models.length === 0) {
        return { state: withInfo(s, modelsListReport(s)), handled: true };
      }
      return { state: modelPickerOpen(s), handled: true };
    }
    const next = applyModelSwitch(s, arg);
    if (next === null) {
      const known = s.models.map((m) => m.id).join(", ") || "(none)";
      return { state: withInfo(s, `models: unknown model '${arg}' — known: ${known}`), handled: true };
    }
    return { state: withInfo(next, `models: switched to ${arg} (window ${fmtTokens(next.contextWindow)})`), handled: true };
  }
  if (line.trim() === "/restart") {
    return { state: withInfo(s, "restart: relaunching tre. — the session resumes in the new process"), handled: true };
  }
  const m = /^\/display-bottom(?:\s+(.*))?$/.exec(line.trim());
  if (m === null) return { state: s, handled: false };
  const words = (m[1] ?? "").split(/\s+/).filter((w) => w !== "");
  const menu = BOTTOM_FIELDS.join(" ");
  if (words.length === 0) {
    // The bare command opens the interactive field picker (the bottomFields
    // modal — same treatment as bare /models): ↑/↓ move, space toggles the
    // highlighted field (live in the reserved lines below), enter applies,
    // esc closes without applying.
    return { state: bottomFieldsOpen(s), handled: true };
  }
  if (words.length === 1 && (words[0] === "off" || words[0] === "none")) {
    return { state: withInfo({ ...s, bottom: [] }, "display-bottom: off"), handled: true };
  }
  const unknown = words.find((w) => !(BOTTOM_FIELDS as readonly string[]).includes(w));
  if (unknown !== undefined) {
    return { state: withInfo(s, `display-bottom: unknown field '${unknown}' — fields: ${menu}`), handled: true };
  }
  const fields = [...new Set(words)];
  return { state: withInfo({ ...s, bottom: fields }, `display-bottom: ${fields.join(" ")}`), handled: true };
}
