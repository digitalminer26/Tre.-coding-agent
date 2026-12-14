# 24 — First-run setup: start the TUI without a configured model

Status: DESIGN (accepted 2026-12-13; implementation via orchestrated episode)

## §1 Motivation and current behavior

Today `tre.` cannot start at all without a usable `models.json`:

- `modelsPath === null` (no file found) → `buildModelsSetupGuide({})` → **exit 2**
  (`src/cli/main.ts` models block).
- File present but unparseable / no models / active model's `baseUrl` blank
  (`readActiveModelLenient` + `hasEndpoint`) → guide → **exit 2**.
- `resolveModel` cannot resolve the requested id → `error: cannot load …` →
  **exit 2**.

The guide itself is good (populated/needed field marking, a JSON template,
required vs optional split — `src/config/models.ts`). The pain is the
dead-end: edit a file by hand, re-run, repeat on any typo. The user asked:
*"is there a way to have tre. start and allow user to setup models within
tui?"* — **yes**, because the machinery already exists:

- Model switching rebinds **live**: `/models` → `resolveSwitchedModel`
  (`src/tui/run.tsx`) re-resolves the full `ModelConfig`, re-seeds the state,
  rebuilds the system prompt (`rebuildSystemPrompt`).
- The stream function takes the model **per call**:
  `StreamFn(model, ctx, opts)`; the CLI's `makeStreamDispatcher` picks the
  wire per call from the model argument. Nothing is pinned at startup, so a
  swapped-in endpoint is callable immediately.
- A catalog is just data: `ModelsFile = { default, models[] }`, and a lenient
  reader (`readActiveModelLenient`) already surfaces partially-filled configs
  without throwing — the form's prefill source.

## §2 Design

Three pieces, in dependency order.

### §2.1 Degraded boot (interactive only)

When no endpoint is configured **and the launch is interactive**
(`process.stdin.isTTY`, i.e. the `tui` UI on auto; explicit `--plain` REPL on
a TTY counts as interactive too — see §2.4), `main.ts` boots the TUI with a
**placeholder model** instead of exiting:

```ts
// placeholder (generated, never persisted)
{ id: "<not configured>", provider: "tre.", baseUrl: "",
  api: "openai-completions", contextWindow: 131072, maxTokens: 32768 }
```

Requirements:

- The placeholder is **never written to `models.json`** and never reaches the
  wire (§2.3 guard).
- `modelsFile` handed to the TUI is an **empty catalog**
  `{ default: "<not configured>", models: [] }` plus the resolved target path
  (explicit `--models` wins, else `~/.tre/tre/models.json`).
- The TUI shows a degraded banner ("no model configured — run
  `/models-setup`") at startup and in the bottom context field.
- A malformed-but-present file (valid JSON, blank `baseUrl`) boots degraded
  with the form **prefilled** from `readActiveModelLenient`. A file that is
  not JSON at all also boots degraded, with an error note in the form (a
  snippet-free sanitized parse note (parser class/position only — never file content), so the user can see *why* it failed without secrets leaking into state.

### §2.2 `/models-setup` form + atomic writer

New slash command `/models-setup` (registry entry in `SLASH_COMMANDS`,
summary: *"configure a model endpoint (first-run setup) — writes
models.json"*).

The form edits the REQUIRED fields (same order as `REQUIRED_FIELDS`):
`id`, `provider`, `baseUrl`, `api` (enum `openai-completions` |
`openai-responses`), `contextWindow`, `maxTokens`; plus OPTIONALS `apiKey`,
`auth` (`chatgpt-oauth` or unset), `temperature`, `compactionReserve`.
Optional fields left blank are **omitted** from the written JSON (never
empty-stringed). The form's `api` field edits via a two-row picker or a
literal `1`/`2` keystroke choice — both acceptable; pick the picker (the
state machine already owns picker anatomy for `/models`).

Validation is **the same validation as the strict loader**: the form runs
`normalizeModel`-equivalent checks (which will be exported from
`src/config/models.ts` as a pure function if not already) and surfaces the
loader's own error messages inline **sanitized** (banner/validation wording
is snippet-free and field-path-only; values are never shown — a loader
message is reduced to its schema field path, and anything outside the
schema vocabulary falls back to a generic template). A rejected form **writes
nothing**.

On save:

1. Construct the file object: `{ default: <model.id>, models: [<model>] }`
   (the form configures exactly one model; if a catalog already exists the
   form is editing only the active model — see §2.5 for multi-model).
2. Write **atomically**: write to `<path>.tmp-<pid>` in the same directory,
   `fsync`, `rename` over the target. A failure (e.g. read-only home) surfaces
   in the form; the TUI does not crash. A **symlink target is refused**
   outright (before any temp is created) — `rename` would replace the link
   itself and orphan the real catalog. Unknown top-level properties and
   unknown keys on the replaced entry are preserved verbatim (including a
   literal `__proto__` key, collected on a null-prototype object so it is a
   real own property, never a prototype set).
3. **Concurrent-change detection (stat identity)**: the save captures a
   stat fingerprint (`dev`/`ino`/`size`/`mtimeMs`) at read time and the
   writer re-stats immediately before the rename — a mismatch refuses the
   save with the stale-target error and nothing is written. The read
   itself is fd-based (open once, `fstat` the fd, read through the same
   fd, **re-`fstat` after the read** (pre/post-read fstat stability), verify
   the path still names that file by its **full stat** (not just `dev`/`ino`);
   retry ≤3, then refuse), so
   the returned bytes and fingerprint always describe one file object — a
   concurrent atomic replacement between read and stat cannot pair old
   bytes with the new file's fingerprint. Honest residual: this detects
   concurrent writers between the verified read and the pre-rename
   checks ("changed since our verified read"); it is not a proof against
   an adversarial same-user racer landing anywhere in the final
   pre-rename check sequence (symlink lstat → fingerprint re-stat →
   rename) — a symlink swapped in between the gate's own lstat and stat
   checks, pointing at the fingerprinted inode, would pass both.
4. Hot-swap: the driver callback (see §2.3) re-loads the catalog from disk
   via `loadModelsFile`, resolves the new default, swaps `model` (through the
   existing `resolveSwitchedModel` path), re-seeds the state fields, rebuilds
   the system prompt, clears the degraded banner. The same hot-swap path is
   offered after a manual edit while degraded (re-open the form → it re-reads).
5. **Setup-flow messages never interpolate catalog-derived strings** — no
   model ids (the `default` pointer, entry ids, candidate ids, prefill
   values) appear in success items, refusals, or error text; only schema
   field names and launch-config paths are interpolated. (A file-derived id
   can equal or contain an `apiKey`; copying it would land the secret in
   the transcript/session JSONL — §2.6.)

### §2.3 Hot-swap + degraded turn guard

- New `TuiRunOptions` callbacks (additive, optional):
  - `onModelsConfigured?: (file: ModelsFile) => void` — driver-side: rebind
    model/stream/prompt, re-seed state, clear degraded flag.
  - The placeholder model and empty catalog flow through the **existing**
    `/models` machinery untouched (`modelPicker*`, `applyModelSwitch`,
    `resolveSwitchedModel`); degraded mode is just "catalog = ∅, active =
    placeholder".
- **Turn guard**: while degraded, a prompt submit is refused with a clear
  error item (*"no model configured — run `/models-setup` to configure an
  endpoint"*) and **no model call is attempted**. Non-LLM surfaces (`/stats`,
  `/help`, `/episode`, `/fleet`, history, quit) work normally.
- The guard is a state-machine property (`state.degraded === true`), asserted
  in tests, not just a driver convention.

### §2.4 Which launches degrade (and which do not)

| Launch | No endpoint → behavior |
|--------|------------------------|
| `tre.` on a TTY (auto `tui`) | **degraded boot** (this feature) |
| `tre. tui` on a TTY | **degraded boot** |
| `tre. --plain` on a TTY | **degraded boot** (REPL gets the form? — NO: see below) |
| `tre. run "…"` | unchanged: guide + exit 2 |
| piped stdin (no TTY) | unchanged: guide + exit 2 |
| `tre. tui` without TTY | unchanged error (needs terminal) |

Scope decision: degraded boot applies to the **TUI** (`ui === "tui"`
including auto-on-TTY) only. `--plain` REPL on a TTY keeps today's behavior
(guide + exit 2 with a hint to run the TUI) — the form is a TUI surface;
building it twice (REPL text form) is out of scope. The guide text gains one
line: *"on an interactive terminal, `tre.` now opens with a setup form —
run `/models-setup`"* (only when stderr is a TTY).

### §2.5 Multi-model editing

The form configures **one** model (the active/default). If the existing
catalog has other models, the form's save **preserves** the non-active entries
and only replaces/inserts the configured one (identified by id). This is the
conservative choice: a first-run setup must never destroy an existing
catalog. Save consent is bound to the OPEN-time state, not to whatever the
file has become by save time, and the opener is a **single-snapshot open**:
one stable fd-protocol read supplies both the parse/prefill/banner
derivation and the open-time fingerprints (an opener that cannot stabilize
within the bounded retries refuses to open, surfacing an info item and
opening no form). An unparseable-open form may overwrite only exact
sha256-matched bytes (the banner opt-in consented to those bytes); a
missing-open form refuses any file that appeared since open; a
parseable-open form refuses **any** byte change since open — including an
edit to the opened entry itself (same-entry concurrent edits are never
clobbered) — as well as the file becoming unparseable or missing. In every
changed-since-open case the save refuses and the user reopens
`/models-setup`.

### §2.6 Secret handling

`apiKey` is a secret. Rules:

- The form's apiKey field is **masked** while editing (echoes `•` per char;
  raw value lives only in the form's transient state).
- The key is **never** written to the session JSONL, TUI state persistence
  (`tui.json`), or any log line. The only persistence is the `apiKey` field
  inside `models.json` itself (the same place it lives today).
- Prefill: an existing `apiKey` is shown masked (`sk-or-…1234` last-4), and
  saving with the masked placeholder untouched **preserves** the on-disk key
  rather than writing dots. Typing a new key replaces it.
- Model ids are labels shown in the UI and session metadata — never put
  secrets in an id; the saver refuses id⊇apiKey self-copies (C15-2: the
  shared validation core rejects an entry whose `id` contains its own
  `apiKey` (both non-empty, key length ≥ 8), so neither tre. nor a
  hand-edited catalog can load with the key riding every id surface).
- A test asserts the key substring appears in **none** of: session entries,
  `state` snapshots, `tui.json`. (One real capture test, not a grep.)

### §2.7 Episodes / workers are unaffected

Managed/one-shot launches run non-interactively, so they keep the guide +
exit-2 path exactly. A degraded interactive session must never be usable as
an episode worker (the placeholder model is not a real endpoint; the turn
guard prevents any call). No schema changes to `ModelsFile`.

## §3 Acceptance criteria (checkable)

1. **Degraded boot**: `tre.` (TTY) with no `~/.tre/tre/models.json` → TUI
   opens; banner visible; `state.degraded === true`; submit → refused with the
   `/models-setup` pointer; **zero** model calls (fake streamFn count == 0).
2. **Empty-catalog setup**: `/models-setup` → fill required fields → save →
   `models.json` exists at the target path, `loadModelsFile` parses it, the
   driver's model is the new one, prompt streams against the fake streamFn.
3. **Prefill**: file with valid JSON but blank `baseUrl` → degraded boot →
   form shows populated fields prefilled; saving commits them + the new
   `baseUrl`; other catalog entries preserved.
4. **Validation parity**: invalid inputs (bad `api`, blank `baseUrl`, blank
   `id`, non-numeric/≤0 `contextWindow`/`maxTokens`, bad `headers` shape)
   are refused inline with the `normalizeModel` message and **nothing is
   written** (file mtime/content unchanged). Parameterized over the same
   cases the loader test-suite uses.
5. **Atomicity**: write failure (target dir read-only / rename fails) →
   error surfaced in the form, original file intact, TUI still alive.
6. **Secret hygiene**: apiKey never appears in session/state/`tui.json`
   (capture test, §2.6), and the prefill mask + preserve-on-untouched works.
7. **Non-interactive unchanged**: `tre. run "x"` with no config → guide +
   exit 2 (existing behavior; asserted). Piped stdin → same.
8. **Regression**: full quality gate green; `/models` picker still works on a
   configured catalog; `/models` on degraded state shows the empty-catalog
   note (no crash).

## §4 Tests

New/updated (`test/`):

- `test/models-setup.test.ts` — pure state-machine tests for the form
  (field model, validation parity vs `normalizeModel`, prefill, degraded
  guard predicate ≥ 1 direct test) in the style of `tui-state.test.ts`.
- Driver/boot tests in the style of the existing main-boot suite:
  degraded boot with a fake streamFn (zero calls), hot-swap after save,
  non-interactive exit-2 unchanged.
- One capture test for §2.6 (key substring scan).
- Update pinned registries: `SLASH_COMMANDS` count/summaries (menu tests),
  the startup guide wording snapshot if pinned.

## §5 Implementation phases (episode waves)

- **P1 — degraded boot** (`src/cli/main.ts`, `src/tui/run.tsx`,
  `src/tui/state.ts`): placeholder model, empty catalog plumbing, degraded
  flag + banner + turn guard. Non-TUI modes bit-identical.
- **P2 — form + writer + hot-swap** (`src/tui/state.ts` form state machine,
  `src/tui/run.tsx` driver wiring, `src/config/models.ts` exported pure
  validation + atomic writer, `/models-setup` command).
- **P3 — tests + gate**: criteria §3 as tests; full quality gate; fix loop.
- **P4 — audit**: independent reviewer cycle(s) per the standing discipline
  (≤2 minors to close), then commit.

## §6 Risks

- **Weakening fail-closed parse**: mitigated by calling the loader's own
  validation (§2.2) — the form cannot produce JSON the loader would reject,
  and loader messages reach state/transcript only sanitized (field path
  only, values never).
- **Placeholder leaking to the wire**: mitigated by the §2.3 turn guard +
  a test counting streamFn invocations.
- **Secret in transcript**: §2.6 capture test is the pin; form state is
  transient and excluded from persistence by construction (verify against
  `saveTuiConfig` field list). Setup-flow messages never interpolate
  catalog-derived strings (model ids included) — schema field names and
  launch paths only (§2.2.5).
- **`/restart` interplay**: restart relaunches with the same args; if the
  file is still missing it degrades again — acceptable and expected.
- **Concurrent catalog writers**: a second tre. session or an editor
  replacing `models.json` (temp+rename) during a save is detected by the
  stat-identity fingerprint (captured fd-side at read, re-checked before
  rename) and the save is refused rather than overwriting — except an
  adversarial same-user racer anywhere in the final pre-rename check
  sequence, which is undetectable in principle (see §2.2).
- **Symlink target**: `models.json` as a symlink is refused at save time
  (the link and its target are left untouched) rather than silently
  replaced by the rename.
