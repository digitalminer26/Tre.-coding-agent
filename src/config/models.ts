/**
 * WS1 — model catalog: loads models.json into typed ModelConfig[].
 *
 * models.json shape:
 *   { "default": "<id>", "models": [ { id, provider, baseUrl, api,
 *     apiKey?, contextWindow, maxTokens, temperature?, compat? } ] }
 *
 * compat flags: maxTokensField, supportsUsageInStreaming,
 * requiresAssistantAfterToolResult, promptCaching (true → top-level
 * `cache_control` for OpenRouter automatic caching — required for Anthropic
 * models, which never cache implicitly), extraParams.
 *
 * Swapping endpoints = editing models.json; the wire layer stays one code
 * path (per-model quirks live in `compat`).
 */
import { chmodSync, closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import type { ModelConfig } from "../types.js";

/** RFC 9110 §5.2 — header-name token characters (what undici accepts). */
const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
/** Control characters undici rejects in a header value (\x00–\x1f, \x7f). */
const BAD_HEADER_VALUE_RE = /[\u0000-\u001f\u007f]/;

export interface ModelsFile {
  default: string;
  models: ModelConfig[];
}

/**
 * C7-1 — save-side widening: the writer serializes whatever object it is
 * given, so a merged save may carry unknown top-level properties preserved
 * verbatim from the raw on-disk parse (keys other than `default`/`models`
 * — future/tooling keys the loader ignores). Loader-facing code must use
 * the plain `ModelsFile` above (parseModelsFile reads only its known
 * shape and strips extras in memory); only the write path uses this type.
 */
export type ModelsFileWithExtras = ModelsFile | (ModelsFile & Record<string, unknown>);

/**
 * C7-2 — stat-identity fingerprint of the save target, captured at READ
 * time. `dev`+`ino` identify the file object; `size`+`mtimeMs` catch
 * in-place rewrites of the same inode. Compared by `sameStatFingerprint`.
 */
export interface StatFingerprint {
  dev: number;
  ino: number;
  size: number;
  mtimeMs: number;
}

/**
 * Capture the target's stat fingerprint (null = missing). Follows symlinks
 * like the writer used to — the symlink refusal (C7-3) is enforced
 * separately in `saveModelsFileAtomic`, so a fingerprint taken on a
 * symlink target still describes the referenced file; non-ENOENT errors
 * propagate to the caller.
 */
export function statTarget(path: string): StatFingerprint | null {
  try {
    const s = statSync(path);
    return { dev: s.dev, ino: s.ino, size: s.size, mtimeMs: s.mtimeMs };
  } catch (err) {
    if ((err as { code?: unknown } | null)?.code === "ENOENT") return null;
    throw err;
  }
}

/** Fingerprint equality: null===null (still missing); null vs present differs. */
export function sameStatFingerprint(
  a: StatFingerprint | null,
  b: StatFingerprint | null,
): boolean {
  if (a === null || b === null) return a === b;
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs;
}

export function parseModelsFile(raw: string): ModelsFile {
  const j = JSON.parse(raw) as { default?: string; models?: unknown };
  if (!Array.isArray(j.models) || j.models.length === 0) {
    throw new Error("models.json: 'models' must be a non-empty array");
  }
  const models: ModelConfig[] = j.models.map((m, i) => normalizeModel(m, i));
  const def = j.default;
  if (def !== undefined && !models.some((m) => m.id === def)) {
    throw new Error(`models.json: default "${def}" is not in models[]`);
  }
  return { default: def ?? models[0]!.id, models };
}

/**
 * Shared core of `normalizeModel` (loader) and `validateModelForSave`
 * (the `/models-setup` form). `opts.cfgIndex` decorates messages the
 * loader way (`models[0].…`); `opts.cfgLabel` replaces the prefix for
 * the form (e.g. `model.…`). Numeric rule (§3.4): contextWindow /
 * maxTokens must be finite numbers > 0 in SAVE validation; in the
 * LOADER they are required-but-unchecked today (`need()` only rejects
 * absent/null/""), so a 0/negative loaded value keeps its old behavior
 * (only the form rejects it — the form cannot produce JSON the loader
 * would reject, and the loader stays bit-identical).
 */
function normalizeModelCore(
  m: unknown,
  i: number,
  opts: { strictNumeric: boolean; cfgPrefix: string },
): ModelConfig {
  const o = (m !== null && typeof m === "object" ? m : {}) as Record<string, unknown>;
  const prefix = opts.cfgPrefix;
  const need = (k: string): unknown => {
    if (o[k] === undefined || o[k] === null || o[k] === "") {
      throw new Error(`${prefix}.${k} is required`);
    }
    return o[k];
  };
  const needNum = (k: string): number => {
    const v = need(k);
    if (opts.strictNumeric && (typeof v !== "number" || !Number.isFinite(v) || v <= 0)) {
      throw new Error(`${prefix}.${k} must be a positive number (got ${JSON.stringify(v)})`);
    }
    return v as number;
  };
  const apiRaw = need("api") as string;
  if (apiRaw !== "openai-completions" && apiRaw !== "openai-responses") {
    throw new Error(
      `${prefix}.api must be "openai-completions" or "openai-responses" (got "${apiRaw}")`,
    );
  }
  const model: ModelConfig = {
    id: need("id") as string,
    provider: need("provider") as string,
    baseUrl: need("baseUrl") as string,
    api: apiRaw as ModelConfig["api"],
    contextWindow: needNum("contextWindow"),
    maxTokens: needNum("maxTokens"),
  };
  if (typeof o.apiKey === "string") model.apiKey = o.apiKey;
  // C15-2 (docs/24 §2.6): an id that EQUALS or CONTAINS its own apiKey
  // makes every id surface (picker, bottom field, session metadata) a
  // secret carrier — downstream state copies reloaded.default verbatim.
  // Refuse the self-copy in the SHARED core so saver and loader agree
  // fail-closed (a hand-crafted id⊇apiKey catalog now fails to load
  // with the setup guide). Bound: both non-empty strings and
  // apiKey.length >= 8 — shorter keys are exempt (a 1–7 char substring
  // check would refuse ordinary ids degenerately); a >=8-char key
  // cannot plausibly appear in an id by accident. Message is
  // sanitized-schema style (field path only; neither value is named).
  if (
    typeof model.id === "string" && model.id !== "" &&
    typeof model.apiKey === "string" && model.apiKey.length >= 8 &&
    model.id.includes(model.apiKey)
  ) {
    throw new Error(`${prefix}.id must not contain the apiKey`);
  }
  // headers: a plain object of valid HTTP header name → value. Names must be
  // RFC 9110 token characters and values must not contain control
  // characters — undici's fetch REJECTS such entries at request time with an
  // opaque TypeError, so a typo (a stray newline = header injection) would
  // otherwise fail EVERY request to the model instead of the config load.
  if (o.headers !== undefined) {
    const ok =
      typeof o.headers === "object" &&
      o.headers !== null &&
      !Array.isArray(o.headers) &&
      Object.entries(o.headers as Record<string, unknown>).every(
        ([k, v]) =>
          typeof v === "string" &&
          v.trim().length > 0 &&
          !BAD_HEADER_VALUE_RE.test(v) &&
          HEADER_NAME_RE.test(k),
      );
    if (!ok) {
      throw new Error(
        `${prefix}.headers must be an object of valid HTTP header name → value (non-empty strings, no control characters)`,
      );
    }
    model.headers = o.headers as Record<string, string>;
  }
  // compactionReserve: a finite, non-negative token count. A negative or
  // non-finite value is a config error — drop it (leave unset) so the trigger
  // falls back to the proportional default (8% of the window, floored at
  // DEFAULT_COMPACTION_RESERVE) rather than firing at a nonsense
  // (earlier-than-zero) threshold. `0` is VALID (compact as early as possible).
  if (
    typeof o.compactionReserve === "number" &&
    Number.isFinite(o.compactionReserve) &&
    o.compactionReserve >= 0
  ) {
    model.compactionReserve = o.compactionReserve;
  }
  if (typeof o.temperature === "number") model.temperature = o.temperature;
  if (o.auth === "chatgpt-oauth") model.auth = "chatgpt-oauth";
  if (o.compat && typeof o.compat === "object") {
    // promptCaching: a boolean opt-in (OpenRouter automatic caching). A
    // non-boolean is a config error — a typo would otherwise silently
    // disable caching (no `cache_control` sent) with no visible failure.
    const pc = (o.compat as Record<string, unknown>).promptCaching;
    if (pc !== undefined && typeof pc !== "boolean") {
      throw new Error(
        `${prefix}.compat.promptCaching must be a boolean (got ${JSON.stringify(pc)})`,
      );
    }
    model.compat = o.compat as ModelConfig["compat"];
  }
  return model;
}

/** Loader path — messages are `models.json: models[i].…` (bit-identical). */
function normalizeModel(m: unknown, i: number): ModelConfig {
  return normalizeModelCore(m, i, {
    strictNumeric: false,
    cfgPrefix: `models.json: models[${i}]`,
  });
}

/**
 * C7-2 + C9-1 — the writer's pre-rename safety gate, run immediately
 * before `renameSync`: (a) lstat-refuse a symlink NOW at the target
 * (statTarget follows links, so a symlink swapped in after the entry
 * lstat — even one pointing at the very inode we fingerprinted — must
 * not slip past the C7-3 refusal); (b) fingerprint-compare against the
 * stat captured at read time — a concurrent writer (another tre.
 * session / editor) that landed between our read and this rename must
 * not be silently overwritten. ENOENT on the lstat = still missing:
 * the fingerprint compare (expectedStat null) adjudicates. TOCTOU
 * honesty: this detects concurrent WRITERS (the realistic threat); it
 * is NOT a proof against an adversarial same-user racer — the
 * check→rename window can be stretched by scheduling, and no duration
 * is guaranteed.
 */
export function assertSafePreRenameTarget(path: string, expected: StatFingerprint | null): void {
  let linkNow = false;
  try { linkNow = lstatSync(path).isSymbolicLink(); }
  catch (err) {
    if ((err as { code?: unknown } | null)?.code !== "ENOENT") throw err;
  }
  if (linkNow) {
    throw new Error(
      `models-setup: refusing to write through symlink ${path} — replace the symlink with the real file or point --models at the target`,
    );
  }
  const now = statTarget(path);
  if (!sameStatFingerprint(expected, now)) {
    throw new Error(
      "models-setup: models.json changed on disk during save — reopen /models-setup",
    );
  }
}

/**
 * docs/24 §2.2 — save-path validation for the `/models-setup` form: runs
 * the SAME checks as `normalizeModel` (required fields, api enum, headers
 * shape, promptCaching boolean, compactionReserve rule) and returns the
 * normalized ModelConfig, or throws the loader's own message (with a
 * `models.json: models[0].…` prefix — IDENTICAL to the loader (F11)). Save-validation additionally
 * requires contextWindow/maxTokens to be finite numbers > 0 (§3.4) — the
 * form parses numbers itself, so a non-numeric/≤0 entry is refused HERE
 * with nothing written. Pure: no I/O, no side effects.
 */
export function validateModelForSave(m: unknown): ModelConfig {
  return normalizeModelCore(m, 0, { strictNumeric: true, cfgPrefix: "models.json: models[0]" });
}

/**
 * C13-4/C13-5 — sanitize a loader validation message for display in TUI
 * form state/transcript (pure; message-in/string-out). Loader messages
 * embed got-values (invalid api/promptCaching carrying a secret) —
 * NEVER copied. Defense-in-depth (C13-5):
 *  (a) ANCHORED: a field path is extracted ONLY at the message PREFIX —
 *      loader messages begin `models.json: models[<n>].<field>`, so a
 *      `models[0].…` token inside a got-value (`got "models[0].SECRET"`)
 *      mid-message never matches.
 *  (b) ALLOWLIST: the extracted path must consist solely of schema
 *      vocabulary — `models[<digits>]` plus dot-segments each in the
 *      known field set (REQUIRED_FIELDS + OPTIONAL_FIELDS + the
 *      `compat.promptCaching` leaf). Anything else → generic template.
 * Everything else is a fixed template; the field (when allowlisted) is
 * named, its value never. No I/O, no side effects.
 */
const LOADER_FIELD_VOCAB = new Set<string>([
  "id", "provider", "baseUrl", "api", "contextWindow", "maxTokens",
  "apiKey", "auth", "temperature", "headers", "compat", "compactionReserve",
  "promptCaching",
]); // mirrors REQUIRED_FIELDS + OPTIONAL_FIELDS + compat.promptCaching (declared below)
export function sanitizeLoaderErrorMessage(msg: string): string {
  const GENERIC = "models-setup: existing catalog failed validation (invalid catalog) — fix models.json, then reopen /models-setup";
  const m = /^models\.json:\s+(models\[\d+\][\w.[\]]*)/.exec(msg);
  if (m === null) return GENERIC;
  const field = m[1]!;
  const segs = field.split(".");
  const head = /^models\[\d+\]$/.exec(segs[0]!);
  if (head === null || segs.length < 2) return GENERIC;
  if (!segs.slice(1).every((s) => LOADER_FIELD_VOCAB.has(s))) return GENERIC;
  return `models-setup: existing catalog failed validation (${field}) — fix models.json, then reopen /models-setup`;
}

/**
 * docs/24 §2.2 — atomic models.json writer. Builds the JSON (2-space
 * indent + trailing newline), writes `<path>.tmp-<pid>` in the SAME
 * directory, fsyncs, then renameSync over the target. Creates the parent
 * directory if missing (first-run: `~/.tre/tre/` may not exist yet). On
 * any failure: best-effort unlink of the temp THIS invocation created
 * (C2-11: a `wx` EEXIST means the temp pre-existed — a foreign file this
 * invocation must never unlink), rethrow; the ORIGINAL target remains
 * byte-intact (rename is the only step that touches it). Returns the
 * exact body string written (C3-6: the caller byte-compares the
 * post-write on-disk content against it before reloading, so a
 * concurrent replacement during the write window is refused rather
 * than silently adopted).
 */
export function saveModelsFileAtomic(
  path: string,
  file: ModelsFileWithExtras,
  opts?: {
    expectedStat?: StatFingerprint | null;
    /** C11-3 TEST-SEAM ONLY (production callers pass nothing): invoked
     *  right after the temp is written+fsynced+closed, BEFORE the
     *  pre-rename gate. The temp is 0o600 here (C10-1) and stays 0o600
     *  through the rename (C15-1): the captured mode is applied to the
     *  COMMITTED target only AFTER a successful rename. A test
     *  observing the temp mode here pins the gate-before-chmod
     *  ordering. */
    onTempWritten?: (tmp: string) => void;
    /** C12-4 TEST-SEAM ONLY (production callers pass nothing): invoked
     *  immediately BEFORE assertSafePreRenameTarget (gate entry) — a
     *  test stats the temp mode there (== 0o600, C12-4) and may
     *  sabotage the target to force the rename itself to fail
     *  (F-C15-1). The temp is never chmodded before the rename
     *  (C15-1), so a rename failure leaves no widened secret temp. */
    onBeforeGate?: (tmp: string) => void;
  },
): string {
  // C7-3: refuse a symlink target BEFORE creating anything — renameSync
  // would REPLACE the link itself and orphan the real catalog. statSync
  // follows links (mode read above stays valid), so the check is lstat.
  try {
    if (lstatSync(path).isSymbolicLink()) {
      throw new Error(
        `models-setup: refusing to write through symlink ${path} — replace the symlink with the real file or point --models at the target`,
      );
    }
  } catch (err) {
    if ((err as { code?: unknown } | null)?.code === "ENOENT") { /* fresh create */ }
    else throw err;
  }
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true });
  const tmp = `${path}.tmp-${process.pid}`;
  const body = JSON.stringify(file, null, 2) + "\n";
  // F5: preserve an existing target's mode (e.g. a restrictive 0o600);
  // fresh files are 0o600 (apiKeys live here). The mode is CAPTURED here
  // but APPLIED only to the COMMITTED target AFTER a successful rename
  // (C10-1/C15-1): the temp carries secrets from the moment it is
  // written, so it stays 0o600 through the gate AND the rename —
  // chmodding the temp to an observed mode before the rename would
  // expose a new apiKey in a secret-bearing temp that a later failure
  // (gate refusal OR rename failure) leaves behind only until the
  // catch unlinks it. Post-rename, a chmod failure leaves the safer
  // 0o600 and must NOT fail the save. `wx` refuses to truncate a stale
  // temp.
  let mode = 0o600;
  try { mode = statSync(path).mode & 0o777; } catch { /* fresh create */ }
  let fd: number | undefined;
  // C2-11: only unlink a temp this invocation actually created. `wx`
  // failing with EEXIST means the path belongs to someone else (a stale
  // or foreign file) — deleting it would destroy data we never wrote.
  let created = false;
  try {
    fd = openSync(tmp, "wx", 0o600);
    created = true;
    writeFileSync(fd, body);
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    // C11-3 test seam (see opts doc): fires here — temp written, mode
    // still the wx 0o600, gate not yet run.
    if (opts?.onTempWritten !== undefined) opts.onTempWritten(tmp);
    // C7-2 lost-update guard + C9-1 symlink re-check: see
    // assertSafePreRenameTarget (exported for direct pinning). The gate
    // and the rename both run with the temp still at 0o600 (C10-1/
    // C15-1): on refusal — or on a rename failure — the temp is still
    // 0o600 when unlinked, never secret-exposed. The captured mode is
    // applied to the committed target only after the rename lands.
    if (opts !== undefined && "expectedStat" in opts) {
      if (opts.onBeforeGate !== undefined) opts.onBeforeGate(tmp);
      assertSafePreRenameTarget(path, opts.expectedStat ?? null);
    }
    renameSync(tmp, path);
    // C15-1: best-effort post-commit mode restore — a failure leaves
    // the safer 0o600 the rename just committed and must NOT fail the
    // save (outside the try, so it can never trigger the temp unlink).
    try { chmodSync(path, mode); } catch { /* keep committed 0o600 */ }
  } catch (err) {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* best-effort */ }
    }
    if (created) {
      try { unlinkSync(tmp); } catch { /* best-effort */ }
    }
    throw err;
  }
  return body;
}

/** Read + parse a models.json from disk. */
export function loadModelsFile(path: string): ModelsFile {
  return parseModelsFile(readFileSync(path, "utf8"));
}

/**
 * D19 — models.json lookup. `explicit` (from `--models`) wins and is
 * returned as-is, even if missing — the caller reports the error. Otherwise
 * `~/.tre/tre/models.json`. The catalog is deliberately not discovered from
 * cwd: `models.json` is generic and project-local files must not shadow the
 * user's endpoint configuration. Returns null when nothing is found.
 */
export function findModelsFile(
  explicit: string | undefined,
  start: string,
  home: string = homedir(),
): string | null {
  if (explicit !== undefined) return explicit;
  // `start` remains in the signature for compatibility with callers/tests;
  // never inspect it because a generic cwd `models.json` can be unrelated.
  void start;
  const homeFile = join(home, ".tre", "tre", "models.json");
  return existsSync(homeFile) ? homeFile : null;
}

/**
 * Resolve a model by id (or the default when id is undefined).
 * Throws a descriptive error on unknown id — CLI-level input validation,
 * so it is allowed to throw before any StreamFn call.
 */
export function resolveModel(file: ModelsFile, id?: string): ModelConfig {
  const wanted = id ?? file.default;
  const found = file.models.find((m) => m.id === wanted);
  if (!found) {
    const known = file.models.map((m) => m.id).join(", ");
    throw new Error(`unknown model "${wanted}" (known: ${known})`);
  }
  return found;
}

/**
 * Startup configuration guide (deployability).
 *
 * A fresh checkout / first run on a new machine has no endpoint wired up yet,
 * so `tre.` cannot start. Rather than a bare "models.json not found" error,
 * the CLI prints a step-by-step guide to the fields it needs.
 *
 * The guide is ADAPTIVE: it distinguishes REQUIRED vs OPTIONAL fields and
 * marks each REQUIRED field as either "populated" (already filled in — show
 * the value) or "needed" (still blank — show a placeholder + what to put).
 * A model with no endpoint configuration (baseUrl blank) is the trigger.
 */

/** Required model fields, in the order the guide lists them. */
const REQUIRED_FIELDS: (keyof ModelConfig)[] = [
  "id",
  "provider",
  "baseUrl",
  "api",
  "contextWindow",
  "maxTokens",
];

/** Optional model fields (the guide lists them, but they never block start). */
const OPTIONAL_FIELDS: (keyof ModelConfig)[] = [
  "apiKey",
  "auth",
  "temperature",
  "headers",
  "compat",
  "compactionReserve",
];

function isPopulated(v: unknown): boolean {
  if (v === undefined || v === null) return false;
  if (typeof v === "string") return v.trim().length > 0;
  if (typeof v === "number") return Number.isFinite(v) && v > 0;
  if (typeof v === "object") return Object.keys(v).length > 0;
  return true;
}

/** A raw placeholder value for a not-yet-populated field (JSON.stringify
 *  adds the quotes for strings; numbers stay bare). */
function placeholder(f: keyof ModelConfig): string | number | object {
  switch (f) {
    case "id":
      return "<model-id>";
    case "provider":
      return "<provider-label>";
    case "baseUrl":
      return "http://<host>:<port>/v1";
    case "api":
      return "openai-completions";
    case "contextWindow":
      return 0;
    case "maxTokens":
      return 0;
    case "apiKey":
      return "<api-key>";
    case "auth":
      return "chatgpt-oauth";
    case "headers":
      return { "X-Title": "<app-label>" };
    case "temperature":
      return 0.6;
    case "compat":
      return {};
    case "compactionReserve":
      return 16384;
  }
}

/** Render a populated value for the one-line list (compact; the template
 *  below uses the pretty form). */
function showValue(f: keyof ModelConfig, v: unknown): string {
  if (typeof v === "number") return String(v);
  if (typeof v === "string") return JSON.stringify(v);
  return JSON.stringify(v);
}

/**
 * Build the step-by-step configuration guide for one model. `model` is the
 * (partially populated) config to describe; `fileLabel` is the path (or
 * "a new file") the user should edit.
 */
export function buildModelsSetupGuide(
  model: Partial<ModelConfig>,
  fileLabel: string,
): string {
  const lines: string[] = [];
  lines.push(`tre. needs a model endpoint to start — none is configured yet.`);
  lines.push(``);
  lines.push(`Edit ${fileLabel} and fill in the fields below. The model that`);
  lines.push(`"default" points at (or the first one) is the active model.`);
  lines.push(``);
  lines.push(`REQUIRED (tre. will not start until every one is set):`);
  let step = 1;
  for (const f of REQUIRED_FIELDS) {
    const v = model[f];
    if (isPopulated(v)) {
      lines.push(`  ${step}. ${f} — populated: ${showValue(f, v)}`);
    } else {
      lines.push(`  ${step}. ${f} — NEEDED: ${placeholder(f)}`);
    }
    step += 1;
  }
  lines.push(``);
  lines.push(`OPTIONAL (leave unset for the defaults; they never block start):`);
  for (const f of OPTIONAL_FIELDS) {
    const v = model[f];
    if (isPopulated(v)) {
      lines.push(`  - ${f} — populated: ${showValue(f, v)}`);
    } else {
      lines.push(`  - ${f} — (unset)`);
    }
  }
  lines.push(``);
  lines.push(`Template (fill the NEEDED fields):`);
  const modelObj: Record<string, unknown> = {};
  for (const f of REQUIRED_FIELDS) modelObj[f] = isPopulated(model[f]) ? model[f] : placeholder(f);
  for (const f of OPTIONAL_FIELDS) if (isPopulated(model[f])) modelObj[f] = model[f];
  const fileObj = {
    default: isPopulated(model.id) ? String(model.id) : "<model-id>",
    models: [modelObj],
  };
  for (const l of JSON.stringify(fileObj, null, 2).split("\n")) lines.push(`  ${l}`);
  lines.push(``);
  lines.push(`Then re-run tre.`);
  return lines.join("\n");
}

/** True when the model has a usable endpoint (baseUrl populated). */
export function hasEndpoint(model: Partial<ModelConfig>): boolean {
  return isPopulated(model.baseUrl);
}

/**
 * Lenient read of a models.json for the startup guide: returns the active
 * (or first) model's populated fields WITHOUT throwing on missing required
 * fields — so the guide can show which are already filled in. Returns null
 * when the file is unreadable or not valid JSON (the strict loader reports
 * those); returns {} when the file has no models at all (an empty config).
 */
export function readActiveModelLenient(path: string): Partial<ModelConfig> | null {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    return null;
  }
  let j: unknown;
  try {
    j = JSON.parse(raw);
  } catch {
    return null;
  }
  const o = (j ?? {}) as { default?: unknown; models?: unknown };
  const arr = Array.isArray(o.models) ? (o.models as unknown[]) : [];
  if (arr.length === 0) return {};
  const asRec = (x: unknown): Record<string, unknown> =>
    x !== null && typeof x === "object" ? (x as Record<string, unknown>) : {};
  const first = asRec(arr[0]);
  const wanted =
    typeof o.default === "string"
      ? o.default
      : typeof first.id === "string"
        ? first.id
        : undefined;
  const match =
    wanted !== undefined ? arr.find((x) => asRec(x).id === wanted) : undefined;
  const m = asRec(match ?? first);
  const out: Record<string, unknown> = {};
  for (const f of [...REQUIRED_FIELDS, ...OPTIONAL_FIELDS]) {
    if (m[f] !== undefined) out[f] = m[f];
  }
  return out as Partial<ModelConfig>;
}
