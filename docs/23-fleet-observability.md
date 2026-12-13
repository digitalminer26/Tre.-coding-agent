# 23 — Fleet observability: on-demand `/fleet` view over episode state

Status: DESIGN (owner decisions 2026-12-12: fleet view first, TUI-first,
configurable scope, on-demand surface, retention per §4). Phase A is being
implemented under a supervised episode; Phases B/C are deferred until Phase A
evidence says they are needed.

## 1. Problem

An operator running supervised episodes cannot answer "what is every episode
doing right now?" without hand-joining four files per episode (`state.json`,
`events/decisions.jsonl`, `events/budget.jsonl`, `findings.jsonl`, plus each
worker's `sessions/<task>.jsonl`) and checking PIDs by hand. `state.json` says
`running` for working, waiting-on-LLM, hung-tool, and dead-worker alike. The
data exists; the join and the liveness semantics do not.

## 2. What already exists (do not rebuild)

`src/fleet/tail.ts` (P5, docs/11 §2/§8/S7/§13/§14.8) already implements the
observation engine, currently imported only by tests:

- `JsonlTailer` — offset-persistent JSONL tailer (torn-line holdover,
  §13.1 truncation/replacement rescan, entry-id dedup).
- `foldEntry` / `evidenceFromEntries` — evidence fold over session entries:
  pending tool calls, last tool, warn kinds (`same_error_warn`,
  `same_family_warn`, `progress_nudge`), tool call/result counts, token usage
  totals, run-terminal (`guardStop`/`runEnd`) tail.
- `classifyWorkerState` — closed §14.8 set
  `thinking | tool | await-approval | warned | stopped | dead | unknown`,
  decided by strict rules with a `classifiedFrom` audit string. Silence is
  `unknown`, never a guess (I3); `dead` requires a supervisor-written
  `crashed` terminal or *positively confirmed* process loss.
- `FleetObserver` — per-episode `tre-fleet/1` envelope stream at
  `events/fleet.jsonl`, `emitDecision` interleaving, live-worker markers
  (`writeLiveMarker`/`readLiveMarker`, 60 s freshness).

docs/11 §8 already names the three view tiers: (1) Matrix — per-worker state
lanes, (2) Drill-down — one worker, (3) Episode record — post-mortem replay.
This note covers tiers 1–2 for the TUI; tier 3 is Phase B.

## 3. Decisions

### 3.1 Primary consumer: fleet view, TUI-first

The operator glance ("who needs eyes") outranks per-episode forensics for
v1. Surface: an on-demand TUI `/fleet` overlay (not a persistent pane — the
user decides when to look, and a pane would tax the bottom display during
ordinary turns). `/episode` remains the single-episode drill-down and gains
the same classified state.

### 3.2 Scope is configurable

- `/fleet` — default scope **live**: bound episode plus any episode with a
  live lease (`host.lease` pid present), plus episodes whose `state.json`
  has a non-terminal task. Historical episodes hidden.
- `/fleet all` — every episode directory under the root.
- `/fleet <episodeId>` — drill-down to one episode (same content as the
  enriched `/episode`).
- `tre.json` (durable baseline, CLI flag wins when both exist):
  `"fleet": { "scope": "live" | "all", "staleAfterS": 300 }`.
  `staleAfterS` defaults to the existing §14.8 `DEFAULT_STALE_AFTER_MS`
  (300 s); the view's stale flag and sort use it.

### 3.3 Derive in the supervisor/host; do not instrument the worker (v1)

`ClassifyEvidenceOptions` splits signals by source:

| Signal | Source | Worker change |
|---|---|---|
| pending toolCall → `tool:<name>`, warn kinds, token totals, `stopped` (guardStop/runEnd) | derived from session tail | none |
| `processRunning` (alive / positively-confirmed-gone) | derived (host owns spawn/reap) | none |
| `toolRunning`, `llmStreaming`, `awaitApproval` | ephemeral (worker in-memory loop only) | required |

Classification order (dead/stopped → ephemeral → pending-tool → warned →
unknown) means derivation alone resolves most real states; the residue is
honest `unknown` with last-activity age. Rationale: workers are semi-trusted
(arbitrary tools, killed, resumed) — supervisor-derived state cannot be
lied to, and touches none of the interactive CLI surface. Worker-side
liveness (live-marker writer, ephemeral flags) is Phase C, gated on
evidence that `unknown` dominates in practice. The reader side
(`readLiveMarker`) already exists, so Phase C slots in without redesign.

One gap to close in derivation: `classifyWorkerState` with
`processRunning: undefined` cannot distinguish "alive, mid-LLM-call" from
"dead, never noticed". The host view supplies liveness from the lease/state
pids plus a positive `kill(pid, 0)` probe (ESRCH ⇒ confirmed gone; EPERM ⇒
alive-but-unconfirmable ⇒ `undefined`, never `false`).

### 3.4 Retention: cap the projection, never the sources

`FleetObserver` envelopes carry the verbatim session entry (`event`), so
`fleet.jsonl` ≈ session size + ~5% wrapper (measured on a live episode:
54 KB session → ~59 KB stream). It duplicates; it does not compress. Its
value per §8 is normalization ("interpretation centralized once"), not
storage. Rules:

1. **Durable sources are never retention-managed by this feature:**
   `sessions/<task>.jsonl`, `events/decisions.jsonl`, `events/budget.jsonl`,
   `findings.jsonl`. Archival of these is an operator decision following the
   `task-tip-archived` pattern (docs/11 §14.14.4: content-addressed bundle,
   digest-verified before any prune — never blind truncation).
2. **Phase A writes nothing.** The on-demand view folds live from sessions;
   there is no derived file to retain.
3. **Phase B (if/when `fleet.jsonl` is persisted) carries a hard tail cap**
   (e.g. last 1,000 envelopes per worker, byte-capped). The cap is a
   performance bound (tail speed), not a retention policy: the stream is
   deterministically regenerable from sessions (§13.2 I6 replay), so nothing
   is lost by bounding it. "Append forever" with no stated bound is how
   `docs/audits` reached 618 MB; this layer must not recreate that.

### 3.5 Classification is read-only and centralized

Views never re-derive state: every surface calls `classifyWorkerState` (or
envelopes produced from it) and displays `state`, `detail`, `stale`, and the
`classifiedFrom` reason. The TUI reader follows the existing `/episode`
discipline: bounded descriptor-safe reads (regular-file + size gates,
O_NONBLOCK), single-line sanitization of every interpolated field, honest
"cannot render" lines over any missing/corrupt input, never throws.

## 4. Phase A — on-demand `/fleet` (this note's implementation)

Reader-only. No new writers, no schema changes, no worker changes.

1. **Pure reader** (`src/tui/fleet-status.ts` or equivalent pure core +
   driver wiring, mirroring `episodeStatusText`):
   - scan the episodes root (bounded: count-capped directory listing);
   - per episode: read `host.lease` (pid), `state.json` (tasks, pids,
     attemptIds, modelsTried), `graph.json` (goal, task ids/models —
     bounded read, identity check against the directory name);
   - per task: tail-fold the worker session file into evidence
     (`evidenceFromEntries` over a bounded tail window), supply
     `processRunning` from the pid probe, classify;
   - render one line per task:
     `<episodeId>  <taskId>  <state>[:detail]  <age>  <tokens>` plus a
     rollup footer (`N episodes · M tasks · X unknown · Y stale`);
   - scope filter per §3.2 (live default; `all`; single-episode).
2. **Wiring:** `/fleet [all|<episodeId>]` slash handling in the TUI driver
   (pure parse in `episode-control.ts` style or `state.ts`), result through
   the existing episode-info surface. `tre.json` `fleet.scope` /
   `fleet.staleAfterS` read at startup (lenient read; bad values refuse
   with disclosure, matching tre.json conventions).
3. **Compartment guard update:** `test/fleet-tail.test.ts` P5 guard
   ("nothing outside src/fleet imports the fleet module") is lifted for the
   new reader path only — the guard becomes an allowlist naming the
   sanctioned importer(s). `src/fleet/` still imports only `node:` builtins.
4. **Tests:** classification integration over fixture episode dirs (live /
   dead-worker / warned / stale / corrupt-state / foreign-state),
   scope filtering, sanitization, bounds (oversize session caps degrade to
   `unknown` with disclosure, never a hang or a throw).

PTY verification per the self-improve skill is required before declaring
Phase A done.

## 5. Phase B — persisted envelope stream (deferred)

Host wires `FleetObserver.watchWorker` + `refresh()` into the supervise poll
loop (piggybacking the existing `ingestSession` points) so
`events/fleet.jsonl` accumulates under the §3.4 tail cap. Enables §8 tier 3
(post-mortem replay interleaving session + decision entries on one timeline)
and cross-host tokenomics ingestion through the existing push door.
Trigger to start: Phase A proves useful and an audit consumer needs the
durable stream.

## 6. Phase C — worker liveness (Phase C-lite LANDED 2026-12-13)

Worker loop publishes `writeLiveMarker` heartbeats and ephemeral flags
(`toolRunning`/`llmStreaming`/`awaitApproval`) so classification can lift
the common `unknown` residue to `thinking`/`tool`. Trigger: Phase A/B data
shows `unknown` dominating for genuinely-live workers.

**Status (2026-12-13, measured trigger):** an orchestrator probe over
7 episodes / 1,330 envelopes found `unknown` 698 (52%) — of which 72% are
toolResult entries (the instant after a tool result lands; the worker is
almost certainly mid-next-LLM-call), 20% decision envelopes (unknown BY
DESIGN, I3 — untouched), 8% trivial. Phase C-lite implements the narrow
side-channel the probe justified:

- **Publisher (worker):** `makeLiveMarkerPublisher` in
  `src/loop/agent-loop.ts` — env-gated (`TRE_LIVE_MARKER_DIR` +
  `TRE_LIVE_MARKER_WORKER_ID`, injected ONLY by the host spawner for
  managed spawns; absent ⇒ zero behavior change for interactive runs),
  throttled (phase changes immediate, same-phase ≥1 s), identity from env
  only, marker = `{schema, workerId, pid, episodeId, phase, toolName?,
  heartbeatTs}` — NO prompt/content (privacy). Publishes `thinking` at
  turn_start and after each tool batch, `tool` during dispatch.
  (`await-approval` is in the vocabulary for a future approval hook; the
  loop has no approval-prompt site today — the approval path lives in the
  tool pipeline's safety hooks, guardrail zone, deliberately untouched.)
- **Location:** `<episodeDir>/live/<taskId>.live.json` — one subdir per
  episode (confined, symlink-refused by the reader), NOT `events/`
  (fleet.jsonl's owned stream + offset state would mix with per-worker
  heartbeats) and NOT `sessions/` (the worker's own JSONL namespace).
- **Consumers:** `FleetObserver.refresh` (per-worker batch read, caller
  hints win) and the `/fleet` reader (`scanTask` → `classifyInto`).
  `classifyOptionsFromLiveMarker` projects FRESH markers only (age ≤
  `LIVE_MARKER_STALE_MS` 60 s); stale/absent/corrupt ⇒ all-undefined ⇒
  pre-Phase-C behavior (I3 preserved). A fresh marker never asserts
  death; the `kill(pid,0)` probe outranks it in the reader.
- **Classifier refinement:** ephemeral `llmStreaming` now yields to a
  persisted pending toolCall (positive evidence outranks self-report) —
  the marker lifts ONLY the post-toolResult residue, never the toolCall
  envelope itself.
- **Opt-out:** `fleet: false` suppresses injection entirely (same opt as
  the observer); the spawner closures clear stray supervisor-env keys.
- **Known limit (honest):** the 60 s freshness window means a worker
  blocked in a >60 s LLM call reverts to `unknown` until its next
  boundary heartbeat — the marker asserts life only within the window,
  by design (I3: never infer from silence).

## 7. Open questions

- Q4 (docs/11 §8): cross-host fleet transport (tokenomics collector ingesting
  `tre-fleet/1` with client = episode id) — unchanged, out of scope here.
- Should `/fleet` also surface budget headroom (reserved vs consumed from
  `events/budget.jsonl`) per episode? Cheap to add later; deliberately not
  in Phase A scope.
- Telegram surfacing of `await-approval`/`warned` transitions: the escalation
  seam exists (docs/19); only if the operator asks.
