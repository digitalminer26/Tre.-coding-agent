# WS0 — The Three Contracts

> **Status note:** This document began as the WS0 parallel-work contract and
> now also records later contract increments. The original descriptions below
> are historical where labeled (for example, MVP-era producers or behavior);
> current types and runtime behavior in `src/types.ts` and `src/` take
> precedence. For project status, see `README.md`; dated changes are in
> `HANDOFF.md`.

The gate for parallel work. Every Wave B workstream codes against the types
in `src/types.ts` and nothing else. A contract change is a *broadcast*: all
active workstreams re-check against the new shape before continuing.

## Why these three

The agent is four modules (wire, loop, tools, CLI/session) that get built in
parallel. Parallel is only safe if the seams between modules are *narrow and
typed*. The seams are exactly three:

1. **`AgentMessage`** — the shared language. The wire layer converts to/from
   provider format exactly once at the boundary; the loop, session, and CLI
   only ever see `AgentMessage[]`.
2. **`StreamFn`** — the loop's only dependency on the wire layer.
3. **`Tool`** — the loop's only dependency on tools.

(`AgentEvent` is the fourth citizen: what the loop emits and the CLI/session
consume, built *from* the first three.)

## Contract 1 — `AgentMessage` (provider-neutral)

Discriminated union on `role`:

| role         | produced by        | key fields                                                                              |
|--------------|--------------------|-----------------------------------------------------------------------------------------|
| `user`       | the human          | `content: string` (MVP), `timestamp`                                                    |
| `assistant`  | the LLM (via wire) | `content: ContentBlock[]`, `model`, `provider`, `stopReason`, `usage?`, `errorMessage?` |
| `toolResult` | the tool pipeline  | `toolCallId`, `toolName`, `content: TextBlock[]`, `isError?`, `details?`                |

Content blocks: `text`, `thinking`, `toolCall {id, name, arguments}`.

Rules:
- **JSON-serializable, closed union.** This type *is* the session file format
  (one message per JSONL line) — no runtime-only fields.
- **`toolCall.arguments` is a parsed object** — the wire layer owns JSON
  parse + salvage; everything downstream gets an object or an error.
- **`stopReason` is the outcome channel**: `stop | length | toolUse |
  error | aborted | budget | loop | stall | progress`. `length` is load-bearing: the
  loop must fail *all* tool calls in that message (truncated args may parse
  yet be incomplete). `budget`/`loop`/`stall`/`progress` are set by the LOOP
  (never a wire finish_reason) and all four are resumable.
- **C26 — the turn budget is per-cycle, and the runaway guard is
  pattern-based.** `maxTurns` (derived or explicit) caps one *cycle*; at
  exhaustion the loop injects `BUDGET_CONTINUE_TEXT` (a user message) and
  resets the counter, emitting `turn_budget`, up to `maxContinuations`
  times (default 3 → 4 cycles). Only when every continuation is spent does
  the run stop with `budget`. Independently, the same tool-call batch
  (tool names + stable-JSON arguments, in order) issued 3 times in a row
  is a runaway-loop signature: the third repeat is failed in-band with
  `LOOP_GUARD_TEXT` (never executed). Since the 2026-10-27 audit (loop
  detection v2, docs/08) the guard is RESULT-AWARE and PATTERN-aware: a
  repeat whose results keep arriving fresh is progress, not a loop — it is
  only capped at `POLL_CAP` (12) identical batches / `CYCLE_CAP` (12)
  strictly-alternating batches; a stable-period-2 ALTERNATION (X,Y,X,Y,X…
  with unchanged per-position results) trips a `cycle-batch` guard with
  `CYCLE_GUARD_TEXT` (evidence variant `cycle-batch`); and failed repeats
  stay exempt from the cycle rule (the stall guards' domain) — the stable
  cycle check exempts ALL FOUR history records, not just the pattern's
  first pair (audit 2026-10-27: a synthetically-answered second pair can
  digest like a real result and must not complete a "stable" alternation).
  Two identical
  batches remain allowed (legit retries exist). Before stopping, the loop AUTO-RETRIES
  ONCE with an approach-changing nudge (`GUARD_RETRY_TEXT`, emitting the
  `guard_retry` event; bounded by `maxGuardRetries`, default 1 — see
  `docs/08-loop-hardening.md` H5): the identical-batch history is reset for
  the retry, and only if the guard fires again (or `maxGuardRetries` is 0)
  does the run stop with `loop`. Two identical batches remain allowed
  (legit retries exist).
- **Stall detection (tool pipeline) — the deterministic-failure guard.**
  The kernel sandbox makes permission denials DETERMINISTIC: the same
  operation fails identically forever ("Operation not permitted" /
  "permission denied"). The tool pipeline (`makeToolExecutor`) counts
  permission-signature failures PER TOOL (per executor instance — the CLI
  builds one per run), WINDOWED (docs/08 H1, 2026-09-30): the count is
  "how many permission failures of this tool within its last
  `STALL_WINDOW` (8) calls" — NOT "how many in a row". The count is keyed
  on the tool NAME, not the arguments: a model that rephrases the command
  each retry (`git push` → `git push origin main` → …) defeats the loop's
  3-identical-batch guard, and rephrasing is exactly the stall pattern —
  so it must NOT reset the count. A model PROBEING the boundary
  interleaves successful calls with the denied ones — so a success or a
  non-permission failure must NOT reset the count either (it occupies a
  slot in the window); the window sliding past a failure drops it (a
  stale denial 8+ calls ago must not stall a fresh retry). Each tool has
  its own window and count — a different tool neither inherits nor resets
  it. The `STALL_THRESHOLD` (3)th permission failure of a tool within its
  window is replaced in-band with `stallText(tool)` + `details.stall`
  (I3: every call gets a result); the call WAS executed (a denial is a
  harmless no-op), so a legitimate call that SUCCEEDS never trips it. The
  loop maps `details.stall` onto `stopReason: "stall"` and stops —
  resumable like `loop` (exit 3). Non-permission failures (transient
  errors are normal retries) never count toward the threshold. The two
  guards are complementary: byte-identical retries are caught by the loop
  guard (stopReason `loop`); rephrased or interleaved retries are caught
  here (stopReason `stall`).
- **F1 — no-progress detection (act–measure–act; docs/08 §9, D32).** Two
  turn-level detectors in the loop (the pipeline is call-scoped and cannot
  see a whole turn). **Variant B (`no-success`)**: `NO_SUCCESS_TURNS` (3)
  consecutive turns whose tool batch was non-empty and whose EVERY result
  carried `isError` (gate-blocked calls count — being refused repeatedly IS
  the signal). A turn with no tool calls is neutral; a turn with any success
  resets; a steer delivery resets (the D27 Finding 2 rule). **Variant A3
  (`no-verification`)**: `UNVERIFIED_EDITS` (4) `write`/`edit` calls against
  the SAME normalized path (the pipeline's `details.progressTarget` records
  the effective path AFTER workspace/safety-hook rewriting, so relative and
  absolute aliases unify even under `--cwd`; custom executors without this
  metadata fall back to resolving the call's path against process cwd)
  with no EXECUTED `bash` call in between — the reset keys on
  EXECUTION, not outcome (a failing `npm test` is precisely a measurement),
  and a bash call resets ALL path counters (ground contact is global). A
  gate-blocked call never executed: the pipeline marks it
  `details.notExecuted` and it neither counts nor resets — the same marker
  covers argument-VALIDATION rejections (the tool never ran). Synthetic
  in-band results (loop guard, length guard, abort/error fills, not-found
  tools) all carry `details.notExecuted` and never feed the counters or
  the A3 bash reset — every guard path continues or breaks before the
  evaluation. The bash tool marks its own spawn failures the same way (the
  spawn `catch`, and a child `error` before the `spawn` event; a command
  that started and later errored stays unmarked). The H1/H2 stall-result
  replacements PRESERVE `notExecuted` and their notices state the truth
  ("WAS executed" only when it was). `notExecuted` is the AUTHORITATIVE
  execution fact: the pipeline restores it if an `afterToolCall`
  replacement drops `details` entirely (redaction cannot fake ground
  contact).
  One ladder per kind: the `progress_nudge` event fires in EVERY mode (it
  is the observation channel); `progressMode` (default `"watch"` — event
  only, nothing else) decides the effect: `"nudge"` injects a context-only
  user message per kind, `"stop"` additionally stops the run with
  `stopReason: "progress"` when the condition recurs after the ladder is
  spent (`maxProgressNudges` per kind, default 1; 0 = hard stop on first
  hit). Ground truth (a success / an executed bash) deletes the kind's
  ladder entry — "recurrence with no intervening ground truth" falls out of
  that rule. Nothing is persisted; the nudge rides the context only (like
  the budget and guard-retry nudges). I3 untouched: the nudge is appended
  after the batch's results are all in context; the stop happens after the
  batch completed normally.
- **C35 — extra roots: an explicitly assigned, non-sensitive directory under
  home becomes an additional read/write region (one boundary, two layers).**
  The boundary is a *set* of roots, not a single value: the workspace
  (`--cwd`) plus each `--extra-root <dir>` (repeatable). The two layers that
  enforce it MUST move together — the bash kernel policy
  (`generateBashSandboxPolicy(root, extraRoots)`) re-allows each extra root's
  subpath (real path, read **and** write, with its ancestor-metadata chain),
  emitted BEFORE the workspace rule so the workspace stays the last matching
  rule; and the write/edit path sandbox (`checkPathWithinRoots(roots, p)`)
  allows a path under ANY root. `read` stays unrestricted **as to roots**
  (docs/04: it may read any file, but the sensitive-path gate still
  applies — systemic-sensitive reads are blocked in every mode). An extra root
  re-allows **its own subpath only** — never its parent or siblings — so a
  path outside every root is refused by the write/edit path hook; on the
  kernel side it is outside everything the policy **re-allows** bash, with
  the D12 v1 boundary's documented exceptions — macOS Seatbelt is a denylist
  (`(allow default)` + targeted denies) that keeps per-user temp
  `/private/var/folders` readable+writable independent of the roots
  (`src/tools/sandbox.ts`); Linux bwrap is an empty-root model where paths
  outside the roots+mounts are simply not visible
  (`docs/09-linux-sandbox.md`).
  **The sensitive-root guard (what makes it a
  contract):** at startup
  each extra root is validated and the run REFUSES to start (exit 2, like
  `--cwd` on a missing dir) if its real path is sensitive (`~/.ssh`, `~/.aws`,
  `*.pem`, `.env`-family, …) or outside the user's home dir (v1 rule: a
  non-sensitive dir under `~`). The (ws)/(sys) sensitive split keeps using
  the PRIMARY root only — an extra root widens the *boundary* but never
  downgrades a path from (sys)-sensitive to (ws), so a `.env` under an extra
  root is still blocked in every mode. **Inherited-sandbox limitation:** when
  `TRE_SANDBOX === "1"`, the bash child spawns unwrapped (it inherits the
  caller's confinement and the per-call policy is not re-applied), so extra
  roots are inert there — same as the workspace re-allow today. Full spec:
  `docs/05-extra-roots-spec.md`.
- **C36 — durable extra roots: `tre.json` persists the C35 boundary.** C35's
  extra roots were flag-only (`--extra-root`, re-passed every launch). C36 adds
  a config file `tre.json` with a single field, `extraRoots` (an array of
  directory strings). **Lookup:** walk UP from the launch directory for a
  `tre.json` (the same convention as a `.git` dir), then fall back to
  `~/.tre/tre.json`. Unlike `models.json` (D19 — deliberately NOT discovered
  from the working tree, so a project-local `models.json` can't shadow the
  endpoint config), `tre.json` IS discovered from the working tree.
  **Precedence:**
  the CLI flag APPENDS to the config — `tre.json` is the durable baseline and
  `--extra-root` is the per-launch addition (both are validated). **Tilde
  (2026-09-30):** an entry (config OR flag) may start with `~` or `~/` — it is
  expanded against the home dir at startup (`expandTilde` in
  `src/config/tre-config.ts`), shell-style, BEFORE the C35 validation, so
  `~/kubeconfigs` is portable across machines/users; `~` alone means the home
  dir; a bare `~name` is NOT expanded (no user-lookup — it resolves to the
  literal `~name` path and fails the exists check, fail-closed). **Guard
  (fail-closed):** every `tre.json` entry is validated at startup EXACTLY like a
  `--extra-root` value (`validateExtraRoot` — exists, non-sensitive, under
  home); a malformed file (bad JSON, non-array `extraRoots`, non-string/empty
  entry) or a refused entry REFUSES the startup (exit 2, like a bad flag) —
  never a silent ignore. A missing `tre.json` is the flag-only C35 behavior
  (no durable roots). `tre.json` is the first durable config surface; `extraRoots`
  is its first field (future fields are additive).

- **C37 — background Telegram driver for the plain CLI (one-shot + REPL),
  with loop prevention.** The TUI already polls the bot (`src/tui/run.tsx`);
  the plain CLI did not (the user's messages were only seen after the
  workstream finished). C37 adds a background driver
  (`src/telegram/driver.ts` + `src/telegram/bridge.ts`) that LONG-POLLS the
  bot (one `getUpdates` per cycle, blocking up to 15s via the helper's new
  `poll --timeout N`) and routes each message: a turn in flight → **steer** it
  into the running loop (the existing `SteeringQueue`); idle → run a turn and
  reply via the bot (REPL only — one-shot is a single turn). **Loop
  prevention is the contract's core** — a naive `while (true) { poll(); }`
  hot-spins (hundreds of process spawns/sec) when a poll fails FAST (network
  down, bad token). Three independent mechanisms make that impossible:
  (1) **long-poll self-pacing** — each poll blocks up to 15s, so a no-message
  cycle takes ~15s; (2) **min-interval guard** — a hard cap keeps ≥15s between
  poll STARTS even if a poll returns instantly (a helper that ignores
  `--timeout`, or a fast failure); (3) **capped exponential backoff on
  failure** — a fast-failing poll backs off `min(base·2ⁿ, cap)` (default
  1s→60s), so a persistent failure settles to one poll per 60s, never a spin;
  a success (even "no message") resets the counter. The driver is also
  **interruptible** (`stop()` kills the in-flight poll child, wakes any sleep,
  and cancels reserved turn bodies that have not started); the caller aborts
  the active run's controller, and `stopAndDrain()` waits for queued/running
  bodies to settle. A turn mutex serializes user + Telegram turns so two turns
  never run concurrently on shared context. In a REPL Telegram idle turn, its
  steer queue stays attached across the bot reply-send await; typed guidance
  arriving there is preserved through the handoff buffer for the next queued
  turn. REPL typed-input semantics are distinct: a line resolves a pending
  user prompt (queuing a serialized user turn); only when no prompt consumer
  is pending does a non-command line steer the active turn. The driver is
  **inert** when the bridge is not enabled (no `~/.tre/telegram.json` +
  helper)
  — the no-telegram path is byte-for-byte the old behavior. The LLM endpoint
  is NOT involved in polling (a poll is one HTTPS GET); the LLM is only spent
  when a real message arrives and a turn runs.
- **C38 — implicit `~/.tre` root: tre.'s own state dir is an always-on,
  by-construction extra root (C35/C36 follow-through).** `~/.tre` —
  tre.'s own state dir (sessions, `chatgpt-auth.json`, the model catalog) —
  is an **implicit, always-on** root: at startup `main()` computes
  `implicitRoot = path.join(deps.home ?? homedir(), ".tre")` and PREPENDS it —
  `extraRoots = [implicitRoot, ...durableRoots, ...oneShotRoots]` — so the
  boundary is workspace + `~/.tre` + user-assigned roots on **every** machine,
  **by construction** (no config, no flag). It is **NOT validated**: the C35
  sensitive-root guard (`validateExtraRoot` — exists, non-sensitive, under
  home) applies to USER-supplied roots only; the implicit root is built from
  the home dir and is never checked or refused. It is **NOT persisted**: never
  written to `tre.json` (C36). It **flows through the existing C35 mechanism**
  — the kernel policy re-allows its subpath (read and write, with its
  ancestor-metadata chain), the write/edit path sandbox
  (`checkPathWithinRoots`) allows paths under it, and the prompt's "Working
  directory" section lists it as an additional read/write root — with no new
  code paths in the guardrail zone. The startup banner shows it on its own
  line: `  implicit root: <path>  (tre.'s own state dir — always read+write)`.
  Enumeration still holds: a **sibling** of `~/.tre` (e.g. `~/other`) is still
  OUTSIDE the boundary — denied by the kernel (bash) and refused by the
  write/edit path hook. (`read` is the one file tool with NO root restriction
  — see the read/sandbox boundary in `docs/04-skill-authoring.md`; it is
  gated by the sensitive-path list, and under `--no-approve` every `read`
  is blocked fail-closed.) Full spec:
  `docs/05-extra-roots-spec.md` §6.
- **C39 — ChatGPT 401 recovery: a wire 401 forces a token refresh + one
  retry (stale-but-unexpired token).** The ChatGPT backend resolves its
  Bearer token from the local store (`resolveAccessToken`), which refreshes
  only when the access token is within 60s of expiry. A token can be rejected
  by the server (401) while still nominally unexpired — the expiry check then
  never fires and every request keeps failing. C39 closes that: when the
  Responses stream gets a **pre-stream 401** and `model.auth ===
  "chatgpt-oauth"`, the wire layer calls `resolveAccessToken({ force: true })`
  (the new `force` flag bypasses the unexpired early-return) and retries the
  stream **once** with the refreshed token. A second 401, a non-401 error, or
  a rejected refresh (4xx → `AuthRequiredError`) is a clean `done(error)` —
  **no infinite retry loop**. Static-key models (no `chatgpt-oauth`) are
  unaffected: their 401 is a plain error, never retried. The forced refresh
  uses the same refresh-token grant + rotation + persistence as the expiry
  path. Test seam: `__setTokenRefreshForTests` / `__resetTokenRefreshForTests`
  point the default-endpoint refresh at a mock (no network).
- **C40 — machine-level Telegram config + state: `~/.tre/telegram.json` +
  `~/.tre/telegram/` (config consistency).** The Telegram bot bridge
  (C37) read its config from `<cwd>/.tre/telegram.json` and its poll state
  from `<cwd>/.tre/telegram/` — workspace-relative, so a bot configured in
  one project was invisible from every other launch dir, breaking the
  "launch tre. from any directory" deployment model. C40 moves both to the
  machine level: the config is `~/.tre/telegram.json` and the state dir is
  `~/.tre/telegram/` (`last_update_id` + per-send exclusive `out.*.txt`), resolved by new
  `src/telegram/paths.ts` helpers (`telegramConfigPath(home)`,
  `telegramStateDir(home)`; `home` injectable, default `os.homedir()`).
  BOTH bridges (`src/telegram/bridge.ts`, `src/tui/telegram.ts`) take
  `home` as the second `makeTelegramBridge(cwd, home)` parameter and gate
  `enabled` on the machine-level config; the helper (`telegram.py`) reads
  config/state from `~/.tre` too (never the CWD). The HELPER (code) is
  still resolved across skill roots — project shadows user — unchanged.
  Only the config + state moved; the poll cadence, loop prevention, and
  stderr-surfacing behavior are byte-for-byte the old behavior.

## Contract 2 — Events

### `AssistantStreamEvent` (emitted by `StreamFn`, one per assistant message)

| event            | when                                 | payload                                                    |
|------------------|--------------------------------------|------------------------------------------------------------|
| `start`          | first, always                        | `partial` — empty skeleton                                 |
| `text_delta`     | per content chunk                    | `delta` + cumulative `partial`                             |
| `thinking_delta` | per reasoning chunk                  | `delta` + cumulative `partial`                             |
| `toolcall_start` | per tool call (name/id arrive first) | `index` (position in response), `id?`, `name?`, `partial`  |
| `toolcall_delta` | per argument fragment                | `index`, `argsDelta` (raw JSON string fragment), `partial` |
| `done`           | last, always                         | `message` — final; `stopReason` carries the outcome        |

Invariants:
- **I2 — every event carries the full in-progress message.** The loop pushes
  `partial` into one context slot on `start` and replaces the same slot on
  every event; an abort at any point leaves a consistent truncated message.
- **`done` is always the final event, even on failure** — a network error
  yields `done` with `stopReason: "error"` + `errorMessage` (I3).

### `AgentEvent` (emitted by the loop — what the CLI prints, what the session persists)

`AgentEvent = AssistantStreamEvent` (passed through unchanged) plus:

| event                     | when                         | payload                                    |
|---------------------------|------------------------------|--------------------------------------------|
| `agent_start`             | run begins                   | —                                          |
| `turn_start` / `turn_end` | per LLM turn                 | `turn` (1-based)                           |
| `tool_execution_start`    | per tool call                | `toolCall`                                 |
| `tool_execution_update`   | optional progress            | `toolCallId`, `text`                       |
| `tool_execution_end`      | per tool call, in call order | `toolCallId`, `result` (ToolResultMessage) |
| `steer`                   | mid-run guidance was delivered: queued user message(s) pushed into the running loop's context (D25/D27; the driver persists them — session entry ids keyed by message identity) | `turn`, `text`, `message` (UserMessage) |
| `context_compacted`       | between LLM turns — CLI auto-compaction (D10, WS9) | `tokensBefore`, `messagesKept`, `summaryChars`; `contextTokens?`, `degraded?` (fallback shrink, docs/06 D), `overBudget?` (strict reduction still over budget — kept anyway) |
| `compaction_skipped`      | the compaction trigger fired (or was forced) but nothing could be compacted — context UNCHANGED | `reason` |
| `turn_budget`             | C26: a cycle's budget was exhausted, the loop auto-continues (informational, NOT an error) | `turn`, `cycle`, `maxCycles`, `maxTurns` |
| `guard_retry`             | the loop guard fired (a repeated batch — identical or an alternating cycle); the loop auto-retries with an approach-changing nudge instead of stopping (informational, NOT an error; bounded by `maxGuardRetries`) | `turn`, `retry`, `maxRetries`, `reason?` (`"identical"` \| `"cycle"` — loop-v2), `repeats?` (the fired guard's own count: issued batches incl. the refused one — re-audit 2026-10-27; absent on older producers; displays then make no count claim) |
| `progress_nudge`          | F1 (docs/08 §9, D32): a no-progress condition fired — fires in ALL modes including `watch` (the observation channel; informational, NOT an error) | `turn`, `kind` (`no-success` \| `no-verification`), `mode` (`watch` \| `nudge` \| `stop`), `target?` (normalized path, only `no-verification`), `count` |
| `agent_end`               | run ends                     | `stopReason`, `messages` (final context); `maxTurns` + `maxCycles` when `stopReason === "budget"`; `evidence` (GuardEvidence) when `stopReason` is `"loop"` or `"stall"` — D33, see below; `progress` (`{ kind, count }`) when `stopReason === "progress"` — F1, docs/08 §9 |

**Start/end pairing (audit R1, 2026-10-29; corrected 2026-10-30):** every
EXECUTED call emits exactly one `tool_execution_start` … one
`tool_execution_end` (in call order). Two SHAPEs of synthetic result exist
for never-executed calls, and they differ on the start event:
- **Batch-shape skips** (trimmed/duplicate padding — `details.batchSkipped`)
  emit the synthetic `tool_execution_end` WITHOUT a start: a consumer may
  see an end whose ID never started.
- **Guard/in-band fills** (the length guard — docs/01 §4.1 — and the
  abort/error `failInband` fills) emit BOTH the start and the end: a start
  event is NOT proof the call executed. The discriminator is
  `details.notExecuted` on the result — set on every synthetic fill
  (batch skips, length-guard, failInband, stall skips).

So consumers must key on the ID, never guess from the event shape, and use
`notExecuted` (not the presence of a start) to decide whether ground was
touched. The TUI's end handler matches items by ID exclusively (the old
running-item fallback mislabeled a still-running sibling with a ghost's
notice — fixed R1) and appends a finished ghost line for an ID it never
saw start, so the skip notice stays visible without touching live items.
**Exception (audit cycle-1, 2026-10-30):** quiet tools (`read`/`write`/
`edit` — `QUIET_ON_SUCCESS_TOOLS`) take an earlier branch in the end
handler: a quiet-tool ERROR result unhidden-in-place requires a matching
item, so a batch-skipped quiet tool (error result, no start) finds no
item and renders NO line at all — the skip notice is not visible for
those. The contract above is about the EVENT STREAM (every ID gets
exactly one end); the TUI's quiet-tool branch simply drops that
synthetic end.

#### D33 — guard-stop evidence (`GuardEvidence`)

A guard stop names its trigger instead of discarding it. One discriminated
union (exported from `types.ts`), three homes:

- **The event:** `agent_end.evidence` (above). `identical-batch` /
  `cycle-batch` → `signature` (batchSignature output; the cycle variant
  joins the pattern's two batch signatures with `\u0001` and adds
  `cycleLength`), `repeats`, `stable`, optional `capReason`, `guardRetries`
  (H5 retries spent); `permission-stall` / `repeat-failure` → `tool`, count
  (`denials`/`repeats`) + `window`, `errorExcerpt` (one line, capped at
  `GUARD_EXCERPT_MAX` = 2000). The pipeline feeds the stall variants via
  the additive `details.stallEvidence` on the in-band result —
  `details.stall` keeps its exact meaning; the loop copies the evidence off
  it.
  - **Loop-v2 fields (audit re-fix 2026-10-27).** `repeats` is ONE counting
    unit for both loop variants: batches ISSUED in the pattern including the
    refused one (identical-stable 3; alternating-stable 5; the caps at
    `POLL_CAP`/`CYCLE_CAP`). `stable` distinguishes a stuck stop (the
    pattern stopped bringing new results — `true`) from a cap stop
    (`false`); `capReason` (`"fresh"` | `"failed"`, cap stops only) says
    WHY the cap fired when "results stopped changing" is not the truth —
    `"failed"` repeats digest as constant too and belong to the stall
    guards. Evidence from before loop-v2 has neither field (sessions on
    disk stay valid; the display degrades to claims it can still prove).
- **The session:** a `guardStop` entry (`{ type, id, timestamp, evidence }`)
  written by the DRIVER on the evidence-carrying `agent_end` — harness
  metadata, NOT LLM context: replay ignores it (like `modelChange`), it is
  never a compaction `firstKeptEntryId`. `SESSION_FORMAT_VERSION` stays 1:
  additive entry types are two-way compatible (loaders cast blindly;
  replay skips unknown types by fall-through).
- **The display:** the TUI error item and the CLI stderr stop line render
  `loopStopNote(evidence)` (loop) / the static stall headline, each
  appending `guardEvidenceNote(evidence)` — one clamped line
  (`trigger: …`). Headlines are EVIDENCE-DRIVEN (loop-v2): a cycle stop
  never says "3 times in a row", a cap stop never claims "changing
  results", and a stable stop says "no change in results"; without
  evidence (older producers) the headline makes no count or results claim.
  The `guard_retry` transcript line is the shared `guardRetryNote(reason,
  repeats)` (re-audit 2026-10-27) — pattern-honest with the fired guard's
  own count, no per-surface ternary.

Privacy: signatures and excerpts are tool arguments/errors already persisted
in the session's message entries — the entry adds naming, not disclosure.

## Contract 3 — `StreamFn`

```ts
type StreamFn = (
  model: ModelConfig,
  ctx: LlmContext,          // { systemPrompt, messages, tools }
  opts: { apiKey?: string; signal: AbortSignal },
) => AsyncIterable<AssistantStreamEvent>;
```

- **Owns:** HTTP fetch + bounded retry + abort, request building
  (`buildParams` / `convertMessages`), SSE parse, per-index tool-call
  argument accumulation + best-effort JSON salvage, usage capture.
- **Does not own:** context, tool dispatch, anything loop-shaped.
- **Must:** emit exactly one `start` … one `done` per call; honor `signal`;
  never throw for endpoint failures (I3).

## Contract 4 — `Tool`

```ts
interface Tool {
  name: string;
  description: string;
  parameters: JsonSchema;                 // sent to the LLM verbatim
  executionMode?: "parallel" | "sequential";
  execute(toolCallId, args, signal, onUpdate?): Promise<ToolResult>;
}
```

- **Errors never throw out** — a failed tool returns a result whose text the
  model reads (the loop marks the message `isError`). The model is part of the
  error-handling system.
- **`executionMode: "sequential"`** (e.g. file mutators) forces the whole
  batch to run in call order; the default is parallel.
- **Batch-shape guard (2026-10-29, Qwen Flash Next audit).** A response may
  carry dozens or hundreds of calls (observed: 163 calls in one response,
  one `bash` command repeated 66× plus a near-identical variant 55×). Such
  megabatches can launch large concurrent side effects before any per-call
  guard fires, so the loop trims oversized batches BEFORE dispatch:
  `MAX_BATCH_CALLS` (32) caps executed calls per response, and
  `MAX_PARALLEL_CALLS` (8) bounds concurrent `parallel`-tool dispatch
  (oversized parallel groups run in follow-up chunks, in call order;
  results still land in call order). Both constants are exported for
  tests/tuning. Extra members are NOT executed — each gets an in-band
  error result (`BATCH_TRIMMED_TEXT`) plus `details.notExecuted` (and
  `details.batchSkipped`), so they never feed progress counters or the A3
  bash reset. Intra-batch EXACT duplicates (same tool + stable-JSON args
  after the first occurrence) are likewise skipped with an in-band
  `DUPLICATE_CALL_TEXT` result (`details.notExecuted`, `details.batchSkipped`);
  only the first occurrence executes, and the notice is EXECUTION-NEUTRAL —
  it never claims the original ran (the earlier occurrence may itself have
  been trimmed or stall-skipped; audit cycle 1). Every call ID yields exactly
  one `tool_execution_end` and ALL end events — executed results and skip
  notices interleaved — fire in model call order. The cross-turn loop/cycle
  guards sign and digest the EXECUTED subset only: skip records ride the
  transcript but never pad the result digest and never mark a batch failed
  (audit cycle 1: padding must not rescue a stable loop, and synthetic
  failures must not exempt a real cycle); a trimmed tail never stamps a
  megabatch signature into `batchHistory`. The duplicate-vs-distinct
  distinction is contractual: sequential-stall tests use distinct arguments
  to pin the stall path, and the parallel in-flight limitation is pinned
  for DISTINCT calls (duplicates collapse before dispatch instead).
- **`terminate: true`** on a result: if *every* result in a batch terminates,
  the loop stops after the batch.
- Must honor `signal` (abort mid-flight).

## `ModelConfig` (models.json)

`{ id, provider, baseUrl, api, contextWindow, maxTokens, compactionReserve?, temperature?, apiKey?, headers?, auth?, compat? }`
— one entry per model. `maxTokens` is the output cap (the `max_tokens` sent to
the server); `compactionReserve` (optional, default 8% of `contextWindow`,
floored at 16384) is the compaction
trigger's reserved headroom — a SEPARATE knob that sets the leading "start
compacting now" threshold without touching output capacity. `headers` (per-model,
optional) is sent verbatim with every request (validated at config load;
OpenRouter attribution headers live here). `auth` (optional, `"chatgpt-oauth"`)
picks the token source instead of a static `apiKey` — only meaningful with
`api: "openai-responses"` (D15). `compat` (per-model
flags: `maxTokensField`, `supportsUsageInStreaming`,
`requiresAssistantAfterToolResult`, `promptCaching`, `extraParams`) is where
endpoint quirks live, so the wire layer stays one code path. `promptCaching`
(true → top-level `cache_control: { type: "ephemeral" }` on every request)
enables OpenRouter's automatic prompt caching — REQUIRED for Anthropic models,
which never cache implicitly. Swapping endpoints = editing
models.json.

## The invariants, restated

1. **Everything the model sees is a message; everything it can do is a tool;
   results flow back through the same message channel.**
2. **Every streaming event carries the full in-progress message.**
3. **No exceptions cross module boundaries — failures become data.**

## Change protocol

A contract change is a broadcast: author the change, re-run `tsc` across all
workstreams, and record it in `PLAN.md` §9 (decision log). Wave B workstreams
must not fork these types privately.
