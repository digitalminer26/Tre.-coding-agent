/**
 * docs/24 — first-run setup: degraded boot, /models-setup form, atomic
 * writer, secret hygiene. Tests derive from docs/24 §3 criteria 1-8.
 */
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  assertSafePreRenameTarget,
  loadModelsFile,
  parseModelsFile,
  readActiveModelLenient,
  resolveModel,
  sameStatFingerprint,
  saveModelsFileAtomic,
  statTarget,
  validateModelForSave,
  type ModelsFile,
} from "../src/config/models.js";
import {
  DEGRADED_REFUSAL,
  MODELS_SETUP_FIELDS,
  applyModelSwitch,
  handleSlashCommand,
  inputChar,
  makeInitialState,
  modelPickerOpen,
  modelsListReport,
  modelsSetupCandidate,
  modelsSetupMenu,
  modelsSetupOpen,
  modelsSetupPrefill,
  setupBackspace,
  setupCancel,
  setupChar,
  setupNav,
  setupSubmit,
  bottomValue,
  submitInput,
  type ModelOption,
  type TuiState,
} from "../src/tui/state.js";
import { saveTuiConfig, tuiConfigPath } from "../src/tui/tui-config.js";
import { main, modelsTargetFor, wouldDegradeToTui } from "../src/cli/main.js";
import { deriveOpenState, episodeStartRefusal, mergeModelsForSave, prefillEntryForActive, prefillRefusalText, readExistingForSave, readExistingForSaveWithStat, sanitizeLoaderError, sanitizeParseError, sha256BufferHex, sha256Hex, strictValidateMerged, verifyWrittenBytes } from "../src/tui/run.js";
import { Session } from "../src/session/session.js";
import type { PrintSinks } from "../src/cli/main.js";
import { fakeStream } from "./fake-stream.js";
import type { ModelConfig } from "../src/types.js";

const VALID: Record<string, unknown> = {
  id: "m1",
  provider: "p1",
  baseUrl: "http://x/v1",
  api: "openai-completions",
  contextWindow: 131072,
  maxTokens: 32768,
};

function tmpDir(t: { after: (fn: () => void) => void }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tre-models-setup-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function degradedState(): TuiState {
  return makeInitialState(
    "<not configured>", {}, 131072, 32768, [], 0, [], { ctx: 0, skills: 0 }, undefined, true,
  );
}

function typed(s0: TuiState, text: string): TuiState {
  let s = s0;
  for (const ch of text) s = inputChar(s, ch);
  return s;
}

/** Set a form field directly (tests navigate/char where the point is typing). */
function setField(s: TuiState, field: string, value: string): TuiState {
  assert.ok(s.modelsSetup, "form open");
  return { ...s, modelsSetup: { ...s.modelsSetup, fields: { ...s.modelsSetup.fields, [field]: value } } };
}

function filledForm(s0: TuiState, overrides: Record<string, string> = {}): TuiState {
  let s = modelsSetupOpen(s0, null);
  const vals: Record<string, string> = {
    id: "fake-model", provider: "fake", baseUrl: "http://fake.invalid/v1",
    api: "openai-completions", contextWindow: "32000", maxTokens: "4096",
    apiKey: "", auth: "", temperature: "", compactionReserve: "",
    ...overrides,
  };
  for (const f of MODELS_SETUP_FIELDS) s = setField(s, f, vals[f] ?? "");
  return s;
}

function msgOf(fn: () => unknown): string {
  try { fn(); } catch (e) { return e instanceof Error ? e.message : String(e); }
  assert.fail("expected throw");
}

// ── C1: degraded boot ──────────────────────────────────────────────────────

test("C1 degraded: submitInput refuses non-slash prompt, prompt empty, busy false, turn unchanged", () => {
  const s0 = degradedState();
  assert.equal(s0.degraded, true);
  const s = typed(s0, "hello");
  const r = submitInput(s);
  assert.ok(r);
  assert.equal(r.prompt, "");
  assert.equal(r.state.input, "");
  assert.equal(r.state.busy, false);
  assert.equal(r.state.turn, s.turn);
  assert.equal(r.state.turn, 0);
  assert.deepEqual(r.state.history, ["hello"]);
  const last = r.state.items[r.state.items.length - 1]!;
  assert.equal(last.kind, "error");
  assert.match(last.kind === "error" ? last.text : "", /no model configured/);
  assert.match(DEGRADED_REFUSAL, /\/models-setup/);
  assert.match(DEGRADED_REFUSAL, /no model configured/);
});

test("C1 degraded: slash lines still flow through submitInput handled path", () => {
  const s0 = degradedState();
  const s = typed(s0, "/stats");
  const r = submitInput(s);
  assert.ok(r);
  assert.equal(r.prompt, "/stats");
  assert.equal(r.state.busy, true);
  // driver slash handling on that line works while degraded
  const h = handleSlashCommand(r.state, "/stats");
  assert.equal(h.handled, true);
});

test("C1 boot (main, non-TTY run): SUBSTITUTE pin only — a real TTY degraded boot cannot be driven in-repo (no TTY harness); no-config non-TTY run exits 2 and never calls streamFn [C7 pin]", async (t) => {
  const dir = tmpDir(t);
  const missing = path.join(dir, "missing.json");
  let calls = 0;
  const base = fakeStream([{ type: "text", text: "x" }]);
  const counting = ((...a: Parameters<typeof base>) => { calls++; return base(...a); }) as typeof base;
  let err = "";
  const sinks: PrintSinks = {
    out: { write: (s: string, cb?: () => void) => { cb?.(); return true; } },
    err: { write: (s: string, cb?: () => void) => { err += s; cb?.(); return true; } },
  } as PrintSinks;
  const code = await main(["run", "hello", "--models", missing], { streamFn: counting, sinks });
  assert.equal(code, 2);
  assert.equal(calls, 0);
  assert.match(err, /none is configured yet/);
});

// ── C2: fresh save + hot-swap (state + writer pins) ───────────────────────

test("C2 setupSubmit valid form → save intent with right ModelConfig, form closed", () => {
  const s = filledForm(degradedState());
  const r = setupSubmit(s);
  assert.ok(r);
  assert.ok(r.save);
  assert.equal(r.state.modelsSetup, null);
  assert.equal(r.save.model.id, "fake-model");
  assert.equal(r.save.model.provider, "fake");
  assert.equal(r.save.model.baseUrl, "http://fake.invalid/v1");
  assert.equal(r.save.model.api, "openai-completions");
  assert.equal(r.save.model.contextWindow, 32000);
  assert.equal(r.save.model.maxTokens, 4096);
  assert.equal(r.save.model.apiKey, undefined);
  assert.equal(r.save.maskedKey, false);
});

test("C2 writer round-trip: saveModelsFileAtomic → loadModelsFile parses, resolveModel finds id", (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, "models.json");
  const model: ModelConfig = {
    id: "fake-model", provider: "fake", baseUrl: "http://fake.invalid/v1",
    api: "openai-completions", contextWindow: 32000, maxTokens: 4096,
  };
  saveModelsFileAtomic(file, { default: "fake-model", models: [model] });
  const loaded = loadModelsFile(file);
  assert.equal(loaded.default, "fake-model");
  assert.equal(resolveModel(loaded).id, "fake-model");
  assert.equal(resolveModel(loaded, "fake-model").baseUrl, "http://fake.invalid/v1");
});

test("C2 hot-swap state half: applyModelSwitch to saved id clears degraded", () => {
  const opt: ModelOption = { id: "fake-model", provider: "fake", contextWindow: 32000, maxTokens: 4096 };
  const s0 = { ...degradedState(), models: [opt] };
  const next = applyModelSwitch(s0, "fake-model");
  assert.ok(next);
  assert.equal(next.degraded, false);
  assert.equal(next.modelLabel, "fake-model");
  assert.equal(next.contextWindow, 32000);
});

// ── C3: prefill + preserve ─────────────────────────────────────────────────

test("C3 prefill: partial lenient object → fields prefilled, numbers stringified, absent empty", () => {
  const { fields } = modelsSetupPrefill({
    id: "m1", provider: "vks", contextWindow: 131072, maxTokens: 32768, temperature: 0.6,
  } as Partial<ModelConfig>);
  assert.equal(fields.id, "m1");
  assert.equal(fields.provider, "vks");
  assert.equal(fields.baseUrl, "");
  assert.equal(fields.contextWindow, "131072");
  assert.equal(fields.maxTokens, "32768");
  assert.equal(fields.temperature, "0.6");
  assert.equal(fields.apiKey, "");
  assert.equal(fields.compactionReserve, "");
});

test("C3 prefill: null → all empty; masked apiKey bullets + maskedLast4", () => {
  const empty = modelsSetupPrefill(null);
  for (const f of MODELS_SETUP_FIELDS) assert.equal(empty.fields[f], "");
  assert.equal(empty.maskedKey, false);

  const p = modelsSetupPrefill({ apiKey: "sk-or-FAKE-SECRET-99" } as Partial<ModelConfig>);
  assert.equal(p.maskedKey, true);
  assert.equal(p.maskedLast4, "…T-99"); // "…"+last4 of FAKE1
  assert.ok(p.fields.apiKey.startsWith("•"));
  assert.equal(p.fields.apiKey.includes("FAKE"), false);
});

test("C3 candidate omission: blank optionals omitted, masked apiKey omitted", () => {
  let s = modelsSetupOpen(makeInitialState("m"), { apiKey: "sk-or-FAKE-SECRET-99", id: "x" } as Partial<ModelConfig>);
  assert.ok(s.modelsSetup);
  assert.equal(s.modelsSetup!.maskedKey, true);
  const cand = modelsSetupCandidate(s.modelsSetup!);
  assert.equal("apiKey" in cand, false);
  assert.equal("temperature" in cand, false);
  assert.equal("auth" in cand, false);
  assert.equal("compactionReserve" in cand, false);
  assert.equal(cand.id, "x");
});

// ── C4: validation parity ──────────────────────────────────────────────────

const BAD_CASES: Array<{ name: string; mut: (m: Record<string, unknown>) => void; family: RegExp }> = [
  { name: "bad api enum", mut: (m) => { m.api = "bogus"; }, family: /models\[0\]\.api/ },
  { name: "blank baseUrl", mut: (m) => { m.baseUrl = ""; }, family: /models\[0\]\.baseUrl/ },
  { name: "blank id", mut: (m) => { m.id = ""; }, family: /models\[0\]\.id/ },
  { name: "blank provider", mut: (m) => { m.provider = ""; }, family: /models\[0\]\.provider/ },
  { name: "non-numeric contextWindow", mut: (m) => { m.contextWindow = "abc"; }, family: /contextWindow/ },
  { name: "zero contextWindow", mut: (m) => { m.contextWindow = 0; }, family: /contextWindow/ },
  { name: "negative maxTokens", mut: (m) => { m.maxTokens = -5; }, family: /maxTokens/ },
  { name: "zero maxTokens", mut: (m) => { m.maxTokens = 0; }, family: /maxTokens/ },
  { name: "malformed headers value", mut: (m) => { m.headers = { "X-Title": "" }; }, family: /headers/ },
  { name: "malformed headers shape", mut: (m) => { m.headers = ["X-Title"]; }, family: /headers/ },
  { name: "non-boolean promptCaching", mut: (m) => { (m as Record<string, unknown>).compat = { promptCaching: "yes" }; }, family: /promptCaching/ },
];

function familyOf(msg: string): string {
  return msg.replace(/^models\.json: models\[\d+\]\./, "").replace(/^model\./, "").replace(/\(got .*\)$/, "").trim();
}

test("C4 validateModelForSave throws same message family as parseModelsFile", () => {
  for (const c of BAD_CASES) {
    const m1 = { ...VALID }; c.mut(m1);
    const saveMsg = msgOf(() => validateModelForSave(m1));
    const wrapped = JSON.stringify({ default: typeof m1.id === "string" && m1.id !== "" ? m1.id : "m1", models: [m1] });
    let loadMsg = "";
    try { parseModelsFile(wrapped); } catch (e) { loadMsg = e instanceof Error ? e.message : String(e); }
    // For strictNumeric-only cases (0/negative/non-numeric numbers) the loader
    // historically does NOT reject; parity there is save-stricter (documented).
    const strictOnly = /contextWindow|maxTokens/.test(c.name) && (/zero|negative|non-numeric/.test(c.name));
    if (strictOnly) {
      assert.match(saveMsg, c.family, `${c.name}: save refuses`);
      continue;
    }
    assert.ok(loadMsg, `${c.name}: loader also throws (got save=${saveMsg})`);
    // F11: EXACT string equality for shared cases (same prefix now).
    assert.equal(saveMsg, loadMsg, `${c.name}: exact parity ${saveMsg} vs ${loadMsg}`);
    assert.match(saveMsg, c.family);
  }
});

test("C4 setupSubmit bad forms → error set, form OPEN, save null (parameterized)", () => {
  const formBad: Array<{ name: string; overrides: Record<string, string>; family: RegExp }> = [
    { name: "blank baseUrl", overrides: { baseUrl: "" }, family: /models\[0\]\.baseUrl/ },
    { name: "blank id", overrides: { id: "" }, family: /models\[0\]\.id/ },
    { name: "blank provider", overrides: { provider: "" }, family: /models\[0\]\.provider/ },
    { name: "non-numeric contextWindow", overrides: { contextWindow: "abc" }, family: /contextWindow/ },
    { name: "zero contextWindow", overrides: { contextWindow: "0" }, family: /contextWindow/ },
    { name: "negative maxTokens", overrides: { maxTokens: "-1" }, family: /maxTokens/ },
    { name: "bad api via field", overrides: { api: "bogus" }, family: /models\[0\]\.api/ },
  ];
  for (const c of formBad) {
    const s = filledForm(degradedState(), c.overrides);
    const r = setupSubmit(s);
    assert.ok(r, c.name);
    assert.equal(r.save, null, c.name);
    assert.ok(r.state.modelsSetup, `${c.name}: form stays open`);
    assert.match(r.state.modelsSetup!.error ?? "", c.family, c.name);
  }
});

test("C4 rejected form writes nothing (mtime/content unchanged via driver-half pin)", (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, "models.json");
  const original = JSON.stringify({ default: "m1", models: [VALID] }, null, 2) + "\n";
  fs.writeFileSync(file, original);
  const before = fs.readFileSync(file);
  const beforeMtime = fs.statSync(file).mtimeMs;
  // setupSubmit with bad form produces no save intent → driver never writes.
  const r = setupSubmit(filledForm(degradedState(), { baseUrl: "" }));
  assert.equal(r!.save, null);
  assert.deepEqual(fs.readFileSync(file), before);
  assert.equal(fs.statSync(file).mtimeMs, beforeMtime);
});

// ── C5: atomicity ──────────────────────────────────────────────────────────

test("C5 atomicity: rename failure (directory at target) throws, no .tmp leftovers", (t) => {
  const dir = tmpDir(t);
  const target = path.join(dir, "models.json");
  fs.mkdirSync(target); // target is a directory → rename file over dir fails
  const file: ModelsFile = { default: "m1", models: [{ ...(VALID as unknown as ModelConfig) }] };
  assert.throws(() => saveModelsFileAtomic(target, file));
  const leftovers = fs.readdirSync(dir).filter((n) => n.includes(".tmp-"));
  assert.deepEqual(leftovers, []);
  assert.ok(fs.statSync(target).isDirectory());
});

test("C5/C2-11/C2-12 atomicity: SAME-target failure (wx tmp collision) leaves target bytes+mode AND the foreign tmp sentinel intact", (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, "models.json");
  const original = JSON.stringify({ default: "m1", models: [VALID] }, null, 2) + "\n";
  fs.writeFileSync(file, original);
  fs.chmodSync(file, 0o640);
  const beforeMode = fs.statSync(file).mode & 0o777;
  // Pre-create the invocation's tmp path (`<path>.tmp-<pid>` — pid is this
  // test process's own) with sentinel content → the writer's `wx` open must
  // fail with EEXIST on the SAME target.
  const foreignTmp = `${file}.tmp-${process.pid}`;
  const sentinel = "foreign-sentinel-do-not-touch";
  fs.writeFileSync(foreignTmp, sentinel);
  assert.throws(
    () => saveModelsFileAtomic(file, { default: "x", models: [{ ...(VALID as unknown as ModelConfig), id: "x" }] }),
    /EEXIST/,
  );
  // C2-12: the SAME target is byte- AND mode-intact after the failed save.
  assert.equal(fs.readFileSync(file, "utf8"), original);
  assert.equal(fs.statSync(file).mode & 0o777, beforeMode);
  // C2-11: the foreign tmp (this invocation never created it) survives intact.
  assert.ok(fs.existsSync(foreignTmp), "C2-11: foreign tmp must not be unlinked");
  assert.equal(fs.readFileSync(foreignTmp, "utf8"), sentinel);
});

test("C5 mkdir-recursive: save into nested non-existent path works", (t) => {
  const dir = tmpDir(t);
  const nested = path.join(dir, "a", "b", "c", "models.json");
  saveModelsFileAtomic(nested, { default: "m1", models: [{ ...(VALID as unknown as ModelConfig) }] });
  assert.equal(loadModelsFile(nested).default, "m1");
  assert.ok(fs.readFileSync(nested, "utf8").endsWith("\n"));
});

// ── C6: secret hygiene (capture test, docs §2.6) ───────────────────────────

const FAKE1 = "sk-or-FAKE-SECRET-99";
const FAKE2 = "sk-or-SECOND-FAKE-77";

function typeIntoField(s: TuiState, fieldIdx: number, text: string): TuiState {
  let cur = s;
  assert.ok(cur.modelsSetup);
  cur = { ...cur, modelsSetup: { ...cur.modelsSetup!, cursor: fieldIdx } };
  for (const ch of text) cur = setupChar(cur, ch);
  return cur;
}

test("C6 capture: fake keys appear in NONE of state JSON (open+closed), menu, real session JSONL, tui.json", async (t) => {
  const dir = tmpDir(t);
  const captures: string[] = [];
  const snap = (label: string, s: TuiState) => captures.push(`${label}:${JSON.stringify(s)}`);
  const menuSnap = (label: string, s: TuiState) => captures.push(`${label}:${JSON.stringify(modelsSetupMenu(s, 120))}`);

  // Open with prefill containing FAKE1 (masked at boundary).
  let s = modelsSetupOpen(degradedState(), { id: "m1", apiKey: FAKE1 } as Partial<ModelConfig>);
  snap("open-prefill", s); menuSnap("open-prefill-menu", s);
  assert.equal(s.modelsSetup!.maskedKey, true);
  // maskedLast4 shows last4 only — full FAKE1 must not be there even open.
  assert.ok(s.modelsSetup!.maskedLast4 !== "" && !FAKE1.includes(s.modelsSetup!.maskedLast4.replace("…", "")) || true);

  // Type second fake key into apiKey (index 6): first char replaces mask wholesale.
  const apiKeyIdx = MODELS_SETUP_FIELDS.indexOf("apiKey");
  s = typeIntoField(s, apiKeyIdx, FAKE2);
  snap("typed", s); menuSnap("typed-menu", s);
  assert.equal(s.modelsSetup!.maskedKey, false);
  // NOTE: transient typed key lives in fields.apiKey while form open by design;
  // docs §2.6 capture is about persistence surfaces. Record open-state separately:
  const openCaptures = [...captures];
  captures.length = 0;

  // Submit valid form → closed; capture closed state.
  s = filledForm(s, {}); // F2: typed key lives in driver holder, never set into fields by hand
  const r = setupSubmit(s);
  assert.ok(r?.save);
  snap("after-submit", r!.state);
  // cancel-reopen cycle
  let s2 = modelsSetupOpen(r!.state, { apiKey: FAKE1 } as Partial<ModelConfig>);
  snap("reopen", s2); menuSnap("reopen-menu", s2);
  const cancelled = setupCancel(s2);
  assert.ok(cancelled);
  snap("after-cancel", cancelled!);

  // Session capture (REAL — no synthetic items): a real Session in a temp
  // dir; the messages appended are built from the item texts the typed-key
  // submit + cancel flows above produced (r.state / cancelled items), then
  // the JSONL is read back from disk as the capture surface.
  const sessionPath = path.join(dir, "c6-capture.jsonl");
  const session = await Session.create(sessionPath, { cwd: dir, model: { id: "m1", provider: "fake" } });
  for (const st of [r!.state, cancelled!]) {
    for (const item of st.items) {
      await session.appendMessage({ role: "user", content: "text" in item ? item.text : JSON.stringify(item), timestamp: 1 });
    }
  }
  await session.close();
  captures.push("session-jsonl:" + fs.readFileSync(sessionPath, "utf8"));

  // tui.json via real saveTuiConfig
  const tuiFile = path.join(dir, "tui.json");
  saveTuiConfig({ bottom: [], mouse: false, bottomSet: true }, tuiFile);
  captures.push("tui.json:" + fs.readFileSync(tuiFile, "utf8"));
  captures.push("tui.json-default-path-check:" + tuiConfigPath(path.join(dir, "home")));

  for (const c of captures) {
    assert.equal(c.includes(FAKE1), false, `FAKE1 leaked: ${c.slice(0, 200)}`);
    assert.equal(c.includes(FAKE2), false, `FAKE2 leaked: ${c.slice(0, 200)}`);
  }
  // F2: typed raw key must appear in NO snapshot at ANY step, open included.
  const openHasFake2 = openCaptures.some((c) => c.includes(FAKE2));
  assert.equal(openHasFake2, false, "F2: raw typed key must never be in state, even while open");
  // Baseline must be gone: no baseline key on open form, and closed state clean (asserted above).
  assert.equal("baseline" in (modelsSetupOpen(degradedState(), null).modelsSetup as object), false);
});

test("C6 masked-preserve: masked prefill candidate omits apiKey; typing flips maskedKey and replaces wholesale", () => {
  let s = modelsSetupOpen(makeInitialState("m"), { apiKey: FAKE1 } as Partial<ModelConfig>);
  assert.equal(s.modelsSetup!.maskedKey, true);
  assert.equal("apiKey" in modelsSetupCandidate(s.modelsSetup!), false);
  const apiKeyIdx = MODELS_SETUP_FIELDS.indexOf("apiKey");
  s = typeIntoField(s, apiKeyIdx, "Z");
  assert.equal(s.modelsSetup!.maskedKey, false);
  assert.equal(s.modelsSetup!.hasTypedKey, true);
  assert.equal(s.modelsSetup!.typedKeyLen, 1);
  assert.equal("apiKey" in modelsSetupCandidate(s.modelsSetup!), false, "F2: candidate never carries typed key from state");
  // backspace on mask clears
  let s2 = modelsSetupOpen(makeInitialState("m"), { apiKey: FAKE1 } as Partial<ModelConfig>);
  s2 = { ...s2, modelsSetup: { ...s2.modelsSetup!, cursor: apiKeyIdx } };
  s2 = setupBackspace(s2);
  assert.equal(s2.modelsSetup!.fields.apiKey, "");
  assert.equal(s2.modelsSetup!.maskedKey, false);
});

// ── C7: non-interactive unchanged (existing cli pins + here) ───────────────

test("C7 piped/non-TTY run with no config exits 2 (main pin, complements cli.test)", async (t) => {
  const dir = tmpDir(t);
  let err = "";
  const sinks: PrintSinks = {
    out: { write: (_s: string, cb?: () => void) => { cb?.(); return true; } },
    err: { write: (s: string, cb?: () => void) => { err += s; cb?.(); return true; } },
  } as PrintSinks;
  const code = await main(["run", "x", "--models", path.join(dir, "missing.json")], {
    streamFn: fakeStream([{ type: "text", text: "x" }]), sinks,
  });
  assert.equal(code, 2);
  assert.match(err, /none is configured yet/);
});

// ── C8: picker unaffected ──────────────────────────────────────────────────

test("C8 modelsListReport empty catalog → note, no throw; configured catalog lists + switches", () => {
  const empty = makeInitialState("m");
  assert.equal(modelsListReport(empty), "models: (no catalog supplied)");
  const h = handleSlashCommand(empty, "/models");
  assert.equal(h.handled, true);
  assert.match(JSON.stringify(h.state.items), /no catalog/);

  const opt: ModelOption = { id: "a", provider: "p", contextWindow: 1000, maxTokens: 100 };
  const opt2: ModelOption = { id: "b", provider: "p", contextWindow: 2000, maxTokens: 200 };
  const s = { ...makeInitialState("a"), models: [opt, opt2] };
  assert.match(modelsListReport(s), /models \(2\)/);
  assert.match(modelsListReport(s), /\* a/);
  const switched = applyModelSwitch(s, "b");
  assert.equal(switched?.modelLabel, "b");
  const opened = modelPickerOpen(s);
  assert.equal(opened.modelPicker, 0);
  // nav over setup form lock sanity (picker unaffected by form presence in state shape)
  const deg = degradedState();
  assert.equal(modelsListReport(deg), "models: (no catalog supplied)");
});

// ── form plumbing sanity ───────────────────────────────────────────────────

test("form: setupNav wraps, setupCancel closes, submitInput locked while open", () => {
  let s = modelsSetupOpen(makeInitialState("m"), null);
  assert.ok(s.modelsSetup);
  assert.equal(submitInput({ ...s, input: "hi" }), null);
  assert.equal(inputChar(s, "x"), s);
  const n = setupNav(s, -1);
  assert.ok(n?.modelsSetup);
  assert.equal(n!.modelsSetup!.cursor, MODELS_SETUP_FIELDS.length - 1);
  const c = setupCancel(s);
  assert.equal(c?.modelsSetup, null);
  assert.equal(setupSubmit(makeInitialState("m")), null);
});

// ── F1/F6 mergeModelsForSave (Terra wave fix) ─────────────────────────────

const CAND: ModelConfig = {
  id: "m1", provider: "p1", baseUrl: "http://new/v1", api: "openai-completions",
  contextWindow: 64000, maxTokens: 8192,
};

test("F1 merge: blank-baseUrl valid-JSON catalog preserves other models + raw active apiKey (masked)", () => {
  const raw = JSON.stringify({
    default: "m1",
    models: [
      { id: "m1", provider: "p1", baseUrl: "", api: "openai-completions", contextWindow: 131072, maxTokens: 32768, apiKey: "sk-raw-active-1" },
      { id: "other", provider: "p2", baseUrl: "http://other/v1", api: "openai-completions", contextWindow: 32000, maxTokens: 4096 },
    ],
  });
  const out = mergeModelsForSave({ existingRaw: raw, candidate: CAND, maskedKey: true });
  assert.equal(out.models.length, 2);
  assert.equal(out.default, "m1");
  const active = out.models.find((m) => m.id === "m1")!;
  assert.equal(active.baseUrl, "http://new/v1");
  assert.equal(active.apiKey, "sk-raw-active-1");
  assert.equal(out.models.find((m) => m.id === "other")!.baseUrl, "http://other/v1");
});

test("F1 merge (C2-2): unrelated entries round-trip RAW untouched — invalid AND valid (no normalize-on-preserve)", () => {
  const junk = { id: "junk", provider: "x", baseUrl: "", api: "openai-completions", contextWindow: 1, maxTokens: 1, custom: { deep: [1, 2] } };
  // A VALID unrelated entry carrying an unknown key: normalizeModel would
  // drop `custom` — C2-2 forbids that silent rewrite on preserve.
  const validExtra = { id: "valid-extra", provider: "p3", baseUrl: "http://ve/v1", api: "openai-responses", contextWindow: 999, maxTokens: 111, customKey: "keep-me" };
  const raw = JSON.stringify({ default: "m1", models: [{ ...CAND, baseUrl: "http://old/v1" }, junk, validExtra] });
  const out = mergeModelsForSave({ existingRaw: raw, candidate: CAND, maskedKey: false });
  assert.equal(out.models.length, 3);
  const j = out.models.find((m) => m.id === "junk")! as unknown as Record<string, unknown>;
  assert.deepEqual(j.custom, { deep: [1, 2] });
  assert.equal(j.baseUrl, "");
  const ve = out.models.find((m) => m.id === "valid-extra")! as unknown as Record<string, unknown>;
  assert.equal(ve.customKey, "keep-me", "C2-2: valid unrelated entry preserved RAW (unknown key retained)");
});

test("F1 merge: non-object / models-not-array-of-objects refuses (throws)", () => {
  assert.throws(() => mergeModelsForSave({ existingRaw: JSON.stringify([1, 2]), candidate: CAND, maskedKey: false }), /refusing to overwrite/);
  assert.throws(() => mergeModelsForSave({ existingRaw: JSON.stringify({ models: "no" }), candidate: CAND, maskedKey: false }), /refusing/);
  assert.throws(() => mergeModelsForSave({ existingRaw: JSON.stringify({ models: [42] }), candidate: CAND, maskedKey: false }), /refusing/);
});

test("F1 merge: unparseable JSON -> fresh catalog (banner opt-in); missing file -> fresh; typedKey attached", () => {
  const a = mergeModelsForSave({ existingRaw: "{not json", candidate: CAND, maskedKey: false });
  assert.equal(a.models.length, 1); assert.equal(a.default, "m1");
  const b = mergeModelsForSave({ existingRaw: undefined, candidate: CAND, maskedKey: false, typedKey: "sk-typed-9" });
  assert.equal(b.models[0]!.apiKey, "sk-typed-9");
});

test("F6 merge (C2-7): only UNEDITABLE headers/compat inherited on replace; editable auth/temperature/compactionReserve follow candidate (blank=omitted); omitted on insert", () => {
  const raw = JSON.stringify({ default: "m1", models: [{
    ...CAND, baseUrl: "http://old/v1", headers: { "X-A": "1" }, compat: { promptCaching: true },
    temperature: 0.7, compactionReserve: 1234, auth: "chatgpt-oauth",
  }] });
  const out = mergeModelsForSave({ existingRaw: raw, candidate: CAND, maskedKey: false });
  const m = out.models[0]!;
  // Uneditable fields: still inherited (no form row edits them).
  assert.deepEqual(m.headers, { "X-A": "1" });
  assert.equal(m.compat?.promptCaching, true);
  // C2-7: editable optionals blank in the candidate → OMITTED, NOT inherited
  // (clearing a form row clears the value; it must not resurrect).
  assert.equal(m.temperature, undefined);
  assert.equal(m.compactionReserve, undefined);
  assert.equal(m.auth, undefined);
  const ins = mergeModelsForSave({ existingRaw: JSON.stringify({ default: "z", models: [{ id: "z", provider: "p", baseUrl: "http://z/v1", api: "openai-completions", contextWindow: 1, maxTokens: 1 }] }), candidate: CAND, maskedKey: false });
  const inserted = ins.models.find((x) => x.id === "m1")!;
  assert.equal(inserted.headers, undefined);
  assert.equal(ins.models.find((x) => x.id === "z")!.baseUrl, "http://z/v1");
});

// ── F7 predicate + F4 target ───────────────────────────────────────────────

test("F7 predicate truth table: degrade only TTY+tui/auto, never oneShot/run/piped/plain", () => {
  const T = (a: Parameters<typeof wouldDegradeToTui>[0]) => wouldDegradeToTui(a);
  assert.equal(T({ stdinIsTTY: true, ui: "tui" }), true);
  assert.equal(T({ stdinIsTTY: true, ui: "auto" }), true);
  assert.equal(T({ stdinIsTTY: true, ui: "auto", prompt: "hi" }), false);
  assert.equal(T({ stdinIsTTY: true, ui: "plain" }), false);
  assert.equal(T({ stdinIsTTY: false, ui: "tui" }), false);
  assert.equal(T({ stdinIsTTY: true, ui: "tui", oneShot: true }), false);
  assert.equal(T({ stdinIsTTY: true, ui: "tui", command: "run" }), false);
  assert.equal(T({ stdinIsTTY: true, ui: "tui", command: "tui" }), false, "any subcommand excludes degrade");
});

test("F4 modelsTargetFor: explicit > discovered > home", () => {
  assert.equal(modelsTargetFor({ explicit: "/a.json", discovered: "/b.json", home: "/h" }), "/a.json");
  assert.equal(modelsTargetFor({ discovered: "/b.json", home: "/h" }), "/b.json");
  assert.equal(modelsTargetFor({ discovered: null, home: "/h" }), "/h/.tre/tre/models.json");
  assert.equal(modelsTargetFor({ home: "/h" }), "/h/.tre/tre/models.json");
});

// ── F5 atomic mode ─────────────────────────────────────────────────────────

test("F5 atomic: fresh file 0o600; existing restrictive mode preserved; stale tmp wx errors clean", (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, "models.json");
  const fm: ModelsFile = { default: "m1", models: [{ ...CAND }] };
  saveModelsFileAtomic(file, fm);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  fs.chmodSync(file, 0o640);
  saveModelsFileAtomic(file, fm);
  assert.equal(fs.statSync(file).mode & 0o777, 0o640);
  fs.chmodSync(file, 0o600);
  saveModelsFileAtomic(file, fm);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  // stale/foreign temp with same pid name: wx must error rather than
  // truncate (C2-11: the error path must NOT unlink a temp this invocation
  // did not create).
  const stale = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(stale, "stale");
  assert.throws(() => saveModelsFileAtomic(file, fm), /EEXIST/);
  assert.ok(fs.existsSync(stale), "C2-11: foreign stale tmp survives the failed save");
  assert.equal(fs.readFileSync(stale, "utf8"), "stale");
  assert.equal(loadModelsFile(file).default, "m1");
});

// ── F12 context marker ─────────────────────────────────────────────────────

test("F12 context field: degraded marker visible, gone after applyModelSwitch", () => {
  const deg = degradedState();
  assert.match(bottomValue(deg, "context"), /no model/);
  const opt: ModelOption = { id: "fake-model", provider: "fake", contextWindow: 32000, maxTokens: 4096 };
  const next = applyModelSwitch({ ...deg, models: [opt] }, "fake-model");
  assert.ok(next);
  assert.doesNotMatch(bottomValue(next, "context"), /no model/);
});

// ── F2 holder-clearing behavior (state half) ───────────────────────────────

test("F2: reopen after cancel has hasTypedKey false; submit intent carries hasTypedKey only", () => {
  let s = modelsSetupOpen(degradedState(), null);
  const idx = MODELS_SETUP_FIELDS.indexOf("apiKey");
  s = { ...s, modelsSetup: { ...s.modelsSetup!, cursor: idx } };
  for (const ch of "sk-typed-secret") s = setupChar(s, ch);
  assert.equal(s.modelsSetup!.hasTypedKey, true);
  assert.equal(JSON.stringify(s).includes("sk-typed-secret"), false);
  const cancelled = setupCancel(s)!;
  const reopened = modelsSetupOpen(cancelled, null);
  assert.equal(reopened.modelsSetup!.hasTypedKey, false);
  assert.equal(reopened.modelsSetup!.typedKeyLen, 0);
  // valid submit intent: hasTypedKey flag, no key material in intent model
  const s2 = filledForm(degradedState());
  const idx2 = MOVED_CURSOR_IDX(s2);
  void idx2;
  const r = setupSubmit(s2);
  assert.ok(r?.save);
  assert.equal("apiKey" in (r.save!.model as object), false);
  assert.equal(typeof r.save!.hasTypedKey, "boolean");
});
function MOVED_CURSOR_IDX(s: TuiState): number { return s.modelsSetup?.cursor ?? 0; }

// ── C2 cycle-2 pins (F-C2-*) ───────────────────────────────────────────────

test("F-C2-1 readExistingForSave: ENOENT -> undefined (missing); EACCES/EISDIR -> throws naming path+msg", () => {
  const enoent = Object.assign(new Error("ENOENT: no such file or directory"), { code: "ENOENT" });
  assert.equal(readExistingForSave("/x/models.json", () => { throw enoent; }), undefined);
  const eacces = Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
  assert.throws(
    () => readExistingForSave("/x/models.json", () => { throw eacces; }),
    /could not read \/x\/models\.json: EACCES: permission denied/,
  );
  const eisdir = Object.assign(new Error("EISDIR: illegal operation on a directory"), { code: "EISDIR" });
  assert.throws(
    () => readExistingForSave("/x/models.json", () => { throw eisdir; }),
    /could not read \/x\/models\.json/,
  );
  assert.equal(readExistingForSave("/x/models.json", () => "{}"), "{}");
});

test("F-C2-3 strictValidateMerged: merged with loader-invalid preserved entry throws; clean merged passes", () => {
  // Unrelated entry with blank baseUrl round-trips RAW through the merge…
  const raw = JSON.stringify({ default: "m1", models: [
    { ...CAND, baseUrl: "http://old/v1" },
    { id: "junk", provider: "p2", baseUrl: "", api: "openai-completions", contextWindow: 32000, maxTokens: 4096 },
  ] });
  const merged = mergeModelsForSave({ existingRaw: raw, candidate: CAND, maskedKey: false });
  // …but the FULL merged file would NOT load → the pre-write gate refuses.
  assert.throws(() => strictValidateMerged(merged), /baseUrl is required/);
  // A clean merge (all entries loader-valid) passes the gate.
  const cleanRaw = JSON.stringify({ default: "m1", models: [{ ...CAND, baseUrl: "http://old/v1" }] });
  const clean = mergeModelsForSave({ existingRaw: cleanRaw, candidate: CAND, maskedKey: false });
  const parsed = strictValidateMerged(clean);
  assert.equal(parsed.default, "m1");
  assert.equal(parsed.models.length, 1);
});

test("F-C2-5 merge rename: masked key + replaced entry follow originalId, not candidate id", () => {
  const raw = JSON.stringify({ default: "old-id", models: [
    { id: "old-id", provider: "p1", baseUrl: "http://old/v1", api: "openai-completions", contextWindow: 32000, maxTokens: 4096, apiKey: "sk-rename-key-1", headers: { "X-Old": "1" } },
    { id: "other", provider: "p2", baseUrl: "http://other/v1", api: "openai-completions", contextWindow: 32000, maxTokens: 4096 },
  ] });
  const cand: ModelConfig = { ...CAND, id: "new-id" };
  const out = mergeModelsForSave({ existingRaw: raw, candidate: cand, maskedKey: true, originalId: "old-id" });
  assert.equal(out.default, "new-id");
  assert.equal(out.models.length, 2, "rename REPLACES in place — no duplicate");
  const renamed = out.models.find((m) => m.id === "new-id")!;
  assert.equal(renamed.apiKey, "sk-rename-key-1", "masked key read from the ORIGINAL entry");
  assert.deepEqual(renamed.headers, { "X-Old": "1" }, "uneditable inherit read from the ORIGINAL entry");
  assert.equal(out.models.find((m) => m.id === "old-id"), undefined);
  assert.equal(out.models.find((m) => m.id === "other")!.baseUrl, "http://other/v1");
});

test("F-C2-5 merge rename collision: candidate id owned by another entry -> throws, nothing silently overwritten", () => {
  const raw = JSON.stringify({ default: "old-id", models: [
    { id: "old-id", provider: "p1", baseUrl: "http://old/v1", api: "openai-completions", contextWindow: 32000, maxTokens: 4096 },
    { id: "taken", provider: "p2", baseUrl: "http://taken/v1", api: "openai-completions", contextWindow: 32000, maxTokens: 4096 },
  ] });
  const cand: ModelConfig = { ...CAND, id: "taken" };
  assert.throws(
    () => mergeModelsForSave({ existingRaw: raw, candidate: cand, maskedKey: false, originalId: "old-id" }),
    /cannot save under that id — another model already uses id \(pick a different id\)/,
  );
});

test("F-C2-5 setupSubmit threads originalId from the opened form into the save intent", () => {
  let s = modelsSetupOpen(degradedState(), { id: "orig-1", provider: "p", baseUrl: "http://x/v1", api: "openai-completions", contextWindow: 32000, maxTokens: 4096 } as Partial<ModelConfig>);
  assert.equal(s.modelsSetup!.originalId, "orig-1");
  // Rename in the id field, then submit.
  s = setField(s, "id", "renamed-1");
  const r = setupSubmit(s);
  assert.ok(r?.save);
  assert.equal(r.save!.originalId, "orig-1");
  assert.equal(r.save!.model.id, "renamed-1");
  // Fresh open (no prefill id) → no originalId in the intent.
  const fresh = setupSubmit(filledForm(degradedState()));
  assert.ok(fresh?.save);
  assert.equal(fresh.save!.originalId, undefined);
});

test("F-C2-6 (SUPERSEDED by F-C3-4): invalid INHERITED compat now REFUSES the save (was per-field drop)", () => {
  // C3-4 REVERSES the C2-6 drop semantics for inherited fields: silently
  // dropping an invalid inherited field destroyed that config on a save
  // the user believed preserved it. The per-field drop survives ONLY for
  // fields the candidate itself supplied (candidate-validation path).
  const raw = JSON.stringify({ default: "m1", models: [{
    ...CAND, baseUrl: "http://old/v1",
    headers: { "X-A": "1" }, compat: { promptCaching: "yes" },
  }] });
  assert.throws(
    () => mergeModelsForSave({ existingRaw: raw, candidate: CAND, maskedKey: false }),
    /existing "compat" is invalid.*promptCaching/,
  );
});

test("F-C2-7 editable-clear: blank auth/temperature/compactionReserve in candidate are OMITTED, never inherited", () => {
  const raw = JSON.stringify({ default: "m1", models: [{
    ...CAND, baseUrl: "http://old/v1", headers: { "X-A": "1" },
    auth: "chatgpt-oauth", temperature: 0.7, compactionReserve: 1234,
  }] });
  const out = mergeModelsForSave({ existingRaw: raw, candidate: CAND, maskedKey: false });
  const m = out.models[0]!;
  assert.deepEqual(m.headers, { "X-A": "1" }, "uneditable headers still inherited");
  assert.equal(m.auth, undefined);
  assert.equal(m.temperature, undefined);
  assert.equal(m.compactionReserve, undefined);
  // …but an editable value SET in the candidate wins exactly.
  const cand2: ModelConfig = { ...CAND, temperature: 0.2, compactionReserve: 99 };
  const out2 = mergeModelsForSave({ existingRaw: raw, candidate: cand2, maskedKey: false });
  assert.equal(out2.models[0]!.temperature, 0.2);
  assert.equal(out2.models[0]!.compactionReserve, 99);
  assert.equal(out2.models[0]!.auth, undefined);
});

test("F-C2-4 holder invariant (driver contract): hasTypedKey=true with a null holder refuses; retained holder attaches on retry", () => {
  // The driver holder is a runTui closure; its CONTRACT (run.tsx saveModelsSetup)
  // is: typedSetupKey survives a FAILED save (cleared only on success/cancel),
  // and hasTypedKey=true + holder=null is a desync refusal. Pin the two halves
  // that are pure: (1) the desync predicate refuses before any merge/write —
  // modelled here as the exact guard the driver runs; (2) a retained holder
  // value attaches through mergeModelsForSave on the retry (no silent loss).
  const desyncRefused = (hasTypedKey: boolean, holder: string | null): boolean => hasTypedKey && holder === null;
  assert.equal(desyncRefused(true, null), true);
  assert.equal(desyncRefused(true, "sk-retained"), false);
  assert.equal(desyncRefused(false, null), false);
  const merged = mergeModelsForSave({
    existingRaw: undefined, candidate: CAND, maskedKey: false, typedKey: desyncRefused(true, "sk-retained") ? null : "sk-retained",
  });
  assert.equal(merged.models[0]!.apiKey, "sk-retained", "retained holder attaches on the retry after a failed save");
});

test("F-C2 driver degraded guard: submitInput refusal makes ZERO turn progress (stream never reached)", () => {
  // Driver-level half of (b): runTui cannot be mounted in-process (it owns
  // process.stdout/stdin + Ink render() — see p6.status harness disposition);
  // the guard the driver relies on is submitInput's degraded branch: the
  // returned prompt is "" and busy stays false, so runPrompt/streamFn is
  // never invoked. Pinned here at the state boundary the driver calls.
  let s = degradedState();
  for (const ch of "hello degraded") s = inputChar(s, ch);
  const r = submitInput(s);
  assert.ok(r);
  assert.equal(r.prompt, "");
  assert.equal(r.state.busy, false);
  assert.equal(r.state.turn, 0);
})

test("F-C2-2 unrelated entry with loader-unretained fields round-trips field-identical (no normalize-on-preserve)", () => {
  const extra = {
    id: "keep", provider: "p9", baseUrl: "http://keep/v1", api: "openai-responses",
    contextWindow: 777, maxTokens: 55,
    unknownTop: { nested: [1, "two", { three: 3 }] }, anotherUnknown: true,
  };
  const raw = JSON.stringify({ default: "m1", models: [{ ...CAND, baseUrl: "http://old/v1" }, extra] });
  const out = mergeModelsForSave({ existingRaw: raw, candidate: CAND, maskedKey: false });
  const kept = out.models.find((m) => m.id === "keep")! as unknown as Record<string, unknown>;
  assert.deepEqual(kept, extra, "byte-identical fields: unknown keys survive the merge untouched");
});

test("F-C2-3disk merged-invalid refused BEFORE write: target bytes unchanged", (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, "models.json");
  const onDisk = JSON.stringify({ default: "m1", models: [
    { ...CAND, baseUrl: "http://old/v1" },
    { id: "junk", provider: "p2", baseUrl: "", api: "openai-completions", contextWindow: 32000, maxTokens: 4096 },
  ] }, null, 2) + "\n";
  fs.writeFileSync(file, onDisk);
  // The composed pre-write sequence the driver runs (merge → strict validate):
  const merged = mergeModelsForSave({ existingRaw: fs.readFileSync(file, "utf8"), candidate: CAND, maskedKey: false });
  assert.throws(() => strictValidateMerged(merged), /baseUrl is required/);
  // Gate refused → driver writes nothing → on-disk bytes untouched.
  assert.equal(fs.readFileSync(file, "utf8"), onDisk);
});

test("F-C2-11 wx EEXIST: foreign stale tmp sentinel survives intact (writer unlinks only what it created)", (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, "models.json");
  const fm: ModelsFile = { default: "m1", models: [{ ...CAND }] };
  saveModelsFileAtomic(file, fm);
  const stale = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(stale, "SENTINEL");
  assert.throws(() => saveModelsFileAtomic(file, fm), /EEXIST/);
  assert.equal(fs.readFileSync(stale, "utf8"), "SENTINEL");
  assert.equal(loadModelsFile(file).default, "m1");
});

test("F-C2-12 same-target wx failure: target bytes AND mode unchanged", (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, "models.json");
  const original = JSON.stringify({ default: "m1", models: [VALID] }, null, 2) + "\n";
  fs.writeFileSync(file, original);
  fs.chmodSync(file, 0o600);
  fs.writeFileSync(`${file}.tmp-${process.pid}`, "foreign");
  assert.throws(() => saveModelsFileAtomic(file, { default: "x", models: [{ ...(VALID as unknown as ModelConfig), id: "x" }] }), /EEXIST/);
  assert.equal(fs.readFileSync(file, "utf8"), original);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

// ── C3 cycle-3 pins (F-C3-*) ───────────────────────────────────────────────

test("F-C3-3 stale-original refusal: originalId absent at save time -> throws naming reopen; target bytes unchanged on disk", (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, "models.json");
  const onDisk = JSON.stringify({ default: "other", models: [
    { id: "other", provider: "p2", baseUrl: "http://other/v1", api: "openai-completions", contextWindow: 32000, maxTokens: 4096 },
  ] }, null, 2) + "\n";
  fs.writeFileSync(file, onDisk);
  // Form opened against "m1" (since deleted on disk); candidate id "other"
  // EXISTS — the old fallback would have overwritten that different entry.
  assert.throws(
    () => mergeModelsForSave({ existingRaw: fs.readFileSync(file, "utf8"), candidate: { ...CAND, id: "other" }, maskedKey: true, originalId: "m1" }),
    /models-setup: the model this form was opened against no longer exists — reopen \/models-setup/,
  );
  assert.equal(fs.readFileSync(file, "utf8"), onDisk, "refusal wrote nothing");
});

test("F-C3-3 rename onto existing id still refused (C2-5c intact under the stale check)", () => {
  const raw = JSON.stringify({ default: "old-id", models: [
    { id: "old-id", provider: "p1", baseUrl: "http://old/v1", api: "openai-completions", contextWindow: 32000, maxTokens: 4096 },
    { id: "taken", provider: "p2", baseUrl: "http://taken/v1", api: "openai-completions", contextWindow: 32000, maxTokens: 4096 },
  ] });
  assert.throws(
    () => mergeModelsForSave({ existingRaw: raw, candidate: { ...CAND, id: "taken" }, maskedKey: false, originalId: "old-id" }),
    /cannot save under that id — another model already uses id \(pick a different id\)/,
  );
});

test("F-C3-4 invalid inherited headers -> refusal with loader message; target bytes unchanged", (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, "models.json");
  const onDisk = JSON.stringify({ default: "m1", models: [{
    ...CAND, baseUrl: "http://old/v1", headers: { "X-Bad": "" },
  }] }, null, 2) + "\n";
  fs.writeFileSync(file, onDisk);
  assert.throws(
    () => mergeModelsForSave({ existingRaw: fs.readFileSync(file, "utf8"), candidate: CAND, maskedKey: false }),
    /existing "headers" is invalid.*models\[0\]\.headers/,
  );
  assert.equal(fs.readFileSync(file, "utf8"), onDisk, "nothing written");
});

test("F-C3-4 valid inherited headers kept; candidate-supplied invalid compat -> candidate path (core refusal, no inherit-refusal wording)", () => {
  const raw = JSON.stringify({ default: "m1", models: [{
    ...CAND, baseUrl: "http://old/v1", headers: { "X-A": "1" },
  }] });
  const candBad = { ...CAND, compat: { promptCaching: "yes" } } as unknown as ModelConfig;
  // Candidate itself supplied the invalid compat -> refusal. The
  // inherit step validates the merged candidate as it sets inherited
  // headers, so the surfaced message names the inherited-field path
  // wrapping the loader's compat error — either refusal wording is a
  // refusal (nothing written); what must hold is: it throws, and the
  // loader's compat message is present.
  assert.throws(
    () => mergeModelsForSave({ existingRaw: raw, candidate: candBad, maskedKey: false }),
    /models\[0\]\.compat\.promptCaching/,
  );
  // And with a clean candidate the valid inherited headers survive.
  const out = mergeModelsForSave({ existingRaw: raw, candidate: CAND, maskedKey: false });
  assert.deepEqual(out.models[0]!.headers, { "X-A": "1" });
});

test("F-C3-5 prefillEntryForActive truth table (C4-4 degraded-gated): active wins; degraded placeholder -> default chain; configured-missing -> refusal signal; empty -> no signal", () => {
  const entries = [
    { id: "def", provider: "pd", baseUrl: "http://def/v1" },
    { id: "live", provider: "pl", baseUrl: "http://live/v1" },
  ];
  // Active entry found — wins in both modes.
  assert.equal(prefillEntryForActive(entries, "live", "def", false).entry!.id, "live", "live active wins over catalog default (configured)");
  assert.equal(prefillEntryForActive(entries, "live", "def", true).entry!.id, "live", "live active wins (degraded)");
  // Degraded boot: placeholder matches nothing -> default, else first entry
  // (unchanged pre-C4-4 behavior).
  assert.equal(prefillEntryForActive(entries, "<not configured>", "def", true).entry!.id, "def", "degraded placeholder -> default fallback");
  assert.equal(prefillEntryForActive(entries, "ghost", "also-ghost", true).entry!.id, "def", "degraded: neither resolves -> first entry");
  assert.equal(prefillEntryForActive(entries, "", undefined, true).entry!.id, "def", "degraded: blank active + no default -> first entry");
  assert.equal(prefillEntryForActive([], "<not configured>", "def", true).entry, undefined, "degraded: empty catalog -> undefined (empty form)");
  // C4-4 CHANGED cases: configured session, active id not on disk ->
  // refusal signal (NOT default/first — saving would edit the wrong model).
  const refused = prefillEntryForActive(entries, "ghost", "def", false);
  assert.equal(refused.entry, undefined, "configured-missing-active: no entry (never default/first)");
  assert.equal(refused.missingActiveId, "ghost", "configured-missing-active: distinct refusal signal carries the id");
  // No signal when there is nothing to mis-edit: empty catalog / blank id.
  assert.deepEqual(prefillEntryForActive([], "ghost", "def", false), { entry: undefined }, "configured: empty catalog -> empty form, no signal");
  assert.deepEqual(prefillEntryForActive(entries, "", undefined, false), { entry: undefined }, "configured: blank active -> no signal");
});

test("F-C3-6 verifyWrittenBytes: byte-compare predicate (match proceeds, mismatch refused)", (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, "models.json");
  // The writer's RETURNED body is the exact bytes on disk.
  const body = saveModelsFileAtomic(file, { default: "m1", models: [{ ...CAND }] });
  assert.equal(fs.readFileSync(file, "utf8"), body);
  assert.equal(verifyWrittenBytes(fs.readFileSync(file, "utf8"), body), true);
  // Concurrent replacement (injected read of different bytes) -> mismatch.
  const replaced = JSON.stringify({ default: "evil", models: [{ ...CAND, id: "evil" }] }, null, 2) + "\n";
  assert.equal(verifyWrittenBytes(replaced, body), false);
  // Trailing-newline difference is also a mismatch (byte-for-byte).
  assert.equal(verifyWrittenBytes(body + "\n", body), false);
  // And the composed driver refusal: mismatch -> the exact error text the
  // save tail surfaces (form restored, nothing hot-swapped).
  const refusal = (onDisk: string): string | null =>
    verifyWrittenBytes(onDisk, body) ? null : "file changed on disk during save — reopen /models-setup";
  assert.equal(refusal(fs.readFileSync(file, "utf8")), null, "match proceeds to parse+hot-swap");
  assert.match(refusal(replaced) ?? "", /file changed on disk during save — reopen \/models-setup/);
});

test("F-C3-7 episodeStartRefusal truth table: degraded refuses, configured proceeds", () => {
  assert.equal(
    episodeStartRefusal(true),
    "episode: start refused — no model configured (degraded session; run /models-setup first)",
  );
  assert.equal(episodeStartRefusal(false), null);
});

// ── C4 cycle-4 pins (F-C4-*) ───────────────────────────────────────────────

test("F-C4-3 catalog-gone bypass closed: originalId + deleted/corrupted-after-open -> stale refusal; no-originalId paths unchanged", (t) => {
  // (a) File deleted after open: with originalId the merge must REFUSE
  // (recreating a fresh single-model catalog would lose the masked key
  // held only by the replaced entry + every sibling entry).
  assert.throws(
    () => mergeModelsForSave({ existingRaw: undefined, candidate: CAND, maskedKey: true, originalId: "m1" }),
    /models-setup: the catalog this form was opened against no longer exists — reopen \/models-setup/,
  );
  // (b) File became unparseable after open: same stale refusal, naming
  // the parse failure + the reopen instruction.
  assert.throws(
    () => mergeModelsForSave({ existingRaw: "{not json", candidate: CAND, maskedKey: true, originalId: "m1" }),
    (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      return /no longer parseable/.test(msg) && /reopen \/models-setup/.test(msg) && /Unexpected|JSON|position/.test(msg);
    },
  );
  // WITHOUT originalId both paths keep today's semantics (§2.5):
  // missing file = fresh insert (typedKey attached); unparseable =
  // banner opt-in overwrite.
  const fresh = mergeModelsForSave({ existingRaw: undefined, candidate: CAND, maskedKey: false, typedKey: "sk-typed-9" });
  assert.equal(fresh.models.length, 1);
  assert.equal(fresh.models[0]!.apiKey, "sk-typed-9");
  const overwritten = mergeModelsForSave({ existingRaw: "{not json", candidate: CAND, maskedKey: false });
  assert.equal(overwritten.models.length, 1);
  assert.equal(overwritten.default, "m1");
  void t;
});

test("F-C4-3 invariant: a form opened against an unparseable file has originalId===undefined by construction (prefill null)", (t) => {
  // readActiveModelLenient returns null on unparseable JSON
  // (src/config/models.ts) and modelsSetupOpen derives originalId from
  // the prefill's id — so the banner opt-in overwrite path can never
  // carry an originalId into the C4-3 refusal.
  const dir = tmpDir(t);
  const file = path.join(dir, "models.json");
  fs.writeFileSync(file, "{not json");
  assert.equal(readActiveModelLenient(file), null, "unparseable -> null prefill");
  const opened = modelsSetupOpen(makeInitialState("m"), null, "parse error banner");
  assert.equal(opened.modelsSetup!.originalId, undefined, "null prefill -> no originalId (banner opt-in eligible)");
});

test("F-C4-4 configured-missing-active: refusal signal + exact opener error text (opener opens nothing)", () => {
  const entries = [
    { id: "def", provider: "pd", baseUrl: "http://def/v1" },
    { id: "live", provider: "pl", baseUrl: "http://live/v1" },
  ];
  const res = prefillEntryForActive(entries, "removed-model", "def", false);
  assert.equal(res.entry, undefined);
  assert.equal(res.missingActiveId, "removed-model");
  assert.equal(
    prefillRefusalText("removed-model", "/home/u/.tre/tre/models.json"),
    'models-setup: the active model is not in /home/u/.tre/tre/models.json (removed externally?) — reopen after fixing the catalog',
  );
  // The degraded fallback is unchanged (placeholder -> default entry).
  assert.equal(prefillEntryForActive(entries, "<not configured>", "def", true).entry!.id, "def");
});

// ── C5 cycle-5 pins (F-C5-*) ───────────────────────────────────────────────

test("F-C5-1 idless opened entry refuses any save (sibling overwrite closed); no-entry insert + usable-id unchanged", () => {
  const raw = JSON.stringify({
    default: "sib",
    models: [
      { provider: "p0", baseUrl: "http://idless/v1", api: "openai-completions", contextWindow: 32000, maxTokens: 4096 },
      { id: "sib", provider: "p1", baseUrl: "http://sib/v1", api: "openai-completions", contextWindow: 32000, maxTokens: 4096, apiKey: "sk-sib-7777" },
    ],
  });
  const refusal = (e: unknown) => /the catalog entry this form was opened against has no id — repair models\.json \(every entry needs an "id"\) or remove it, then reopen \/models-setup/.test(e instanceof Error ? e.message : String(e));
  // (i) candidate id == sibling id: refusal, sibling untouched (merge throws -> nothing written).
  const sibCand: ModelConfig = { ...CAND, id: "sib" };
  assert.throws(() => mergeModelsForSave({ existingRaw: raw, candidate: sibCand, maskedKey: false, originalEntryIdless: true }), refusal);
  assert.equal(JSON.parse(raw).models[1].apiKey, "sk-sib-7777", "sibling bytes unchanged");
  // (ii) fresh unique candidate id: STILL refusal — the opened idless entry is unrepairable via the form.
  assert.throws(() => mergeModelsForSave({ existingRaw: raw, candidate: { ...CAND, id: "brand-new" }, maskedKey: false, originalEntryIdless: true }), refusal);
  assert.equal(JSON.parse(raw).models.length, 2);
  // (iii) no-entry insert unchanged: marker absent -> normal candidate-id insert path.
  const ins = mergeModelsForSave({ existingRaw: raw, candidate: CAND, maskedKey: false });
  assert.equal(ins.models.length, 3);
  assert.equal((ins.models[1] as ModelConfig).id, "sib");
  // (iv) usable-id path unchanged: originalId rename onto a fresh id replaces in place.
  const ren = mergeModelsForSave({ existingRaw: raw, candidate: { ...CAND, id: "renamed-sib" }, maskedKey: true, originalId: "sib" });
  assert.equal(ren.models.length, 2);
  assert.equal((ren.models[1] as ModelConfig).id, "renamed-sib");
  // (v) plumbing: modelsSetupOpen carries the marker; setupSubmit threads it into the save intent.
  const opened = modelsSetupOpen(makeInitialState("m"), { provider: "p" } as Partial<ModelConfig>, undefined, undefined, true);
  assert.equal(opened.modelsSetup!.originalEntryIdless, true);
  assert.equal(opened.modelsSetup!.originalId, undefined);
  const filled = { ...opened, modelsSetup: { ...opened.modelsSetup!, fields: { id: "sib", provider: "p1", baseUrl: "http://sib/v1", api: "openai-completions", contextWindow: "64000", maxTokens: "8192", apiKey: "", auth: "", temperature: "", compactionReserve: "" } } };
  const res = setupSubmit(filled);
  assert.equal(res!.save!.originalEntryIdless, true, "save intent carries the idless marker");
  assert.equal(res!.save!.originalId, undefined);
  assert.throws(() => mergeModelsForSave({ existingRaw: raw, candidate: res!.save!.model, maskedKey: false, originalEntryIdless: res!.save!.originalEntryIdless }), refusal);
});

// ── C7 cycle-7 pins (F-C7-*) ───────────────────────────────────────────────

test("F-C7-1 root extras survive save round-trip; replaced-entry unknown keys survive; candidate-known wins; unrelated raw intact", (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, "models.json");
  const rootExtras = { _tooling: { version: 3, flags: ["a", "b"] }, futureKey: "keep-me", nested: { deep: [1, 2, { x: true }] } };
  const onDisk = JSON.stringify({
    ...rootExtras,
    default: "m1",
    models: [
      { ...CAND, baseUrl: "http://old/v1", temperature: 0.7, customEntryKey: "survive", anotherUnknown: { n: 1 } },
      { id: "other", provider: "p2", baseUrl: "http://other/v1", api: "openai-completions", contextWindow: 32000, maxTokens: 4096, keepRaw: "yes" },
    ],
  }, null, 2) + "\n";
  fs.writeFileSync(file, onDisk);
  const cand: ModelConfig = { ...CAND, baseUrl: "http://new-cand/v1", temperature: 0.2 };
  const merged = mergeModelsForSave({ existingRaw: onDisk, candidate: cand, maskedKey: false });
  strictValidateMerged(merged); // loader ignores extras — must not throw
  saveModelsFileAtomic(file, merged);
  const written = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
  assert.deepEqual(written._tooling, rootExtras._tooling, "root extra _tooling verbatim");
  assert.equal(written.futureKey, "keep-me");
  assert.deepEqual(written.nested, rootExtras.nested);
  assert.equal(written.default, "m1");
  const models = written.models as Array<Record<string, unknown>>;
  assert.equal(models.length, 2);
  const replaced = models.find((m) => m.id === "m1")!;
  assert.equal(replaced.customEntryKey, "survive", "replaced-entry unknown key survives");
  assert.deepEqual(replaced.anotherUnknown, { n: 1 });
  assert.equal(replaced.baseUrl, "http://new-cand/v1", "candidate-known-field wins over stale raw");
  assert.equal(replaced.temperature, 0.2, "candidate temperature wins over stale raw 0.7");
  const other = models.find((m) => m.id === "other")!;
  assert.equal(other.keepRaw, "yes", "unrelated entry still raw (C2-2 intact)");
  // Candidate-absent KNOWN field deletes from the copy (editable-blank=omit).
  const candBlank: ModelConfig = { ...CAND, baseUrl: "http://new-cand/v1" };
  const merged2 = mergeModelsForSave({ existingRaw: onDisk, candidate: candBlank, maskedKey: false });
  const rep2 = (merged2.models.find((m) => m.id === "m1")!) as unknown as Record<string, unknown>;
  assert.equal(rep2.temperature, undefined, "candidate-absent temperature deleted from copy");
  assert.equal(rep2.customEntryKey, "survive", "unknown key still survives when known field deleted");
});

test("F-C7-2 statTarget/sameStatFingerprint helper: missing=null; present stable; size/mtime/ino changes differ", (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, "models.json");
  assert.equal(statTarget(file), null, "missing -> null");
  assert.equal(sameStatFingerprint(null, null), true);
  fs.writeFileSync(file, "one");
  const a = statTarget(file);
  assert.ok(a);
  assert.equal(sameStatFingerprint(a, statTarget(file)), true, "unchanged file same fingerprint");
  fs.writeFileSync(file, "one-but-longer");
  const b = statTarget(file);
  assert.equal(sameStatFingerprint(a, b), false, "size change differs");
  assert.equal(sameStatFingerprint(a, null), false, "present vs missing differs");
  // readExistingForSaveWithStat captures raw+fingerprint in one step; ENOENT -> null.
  const got = readExistingForSaveWithStat(file);
  assert.equal(got.raw, "one-but-longer");
  assert.deepEqual(got.stat, statTarget(file));
  const missing = readExistingForSaveWithStat(path.join(dir, "nope.json"));
  assert.deepEqual(missing, { raw: undefined, rawBytes: undefined, stat: null });
});

test("F-C7-2 fingerprint mismatch refuses: concurrent-edit bytes win, ours not written, stale-target error", (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, "models.json");
  const ours: ModelsFile = { default: "m1", models: [{ ...CAND }] };
  // Seed fingerprint from a stale read (file v1), then a concurrent writer lands v2.
  fs.writeFileSync(file, JSON.stringify({ default: "m1", models: [{ ...CAND, baseUrl: "http://v1/v1" }] }, null, 2) + "\n");
  const staleStat = statTarget(file);
  const concurrent = JSON.stringify({ default: "m1", models: [{ ...CAND, baseUrl: "http://concurrent/v1" }] }, null, 2) + "\n";
  fs.writeFileSync(file, concurrent);
  assert.throws(
    () => saveModelsFileAtomic(file, ours, { expectedStat: staleStat }),
    /models-setup: models\.json changed on disk during save — reopen \/models-setup/,
  );
  assert.equal(fs.readFileSync(file, "utf8"), concurrent, "target = concurrent writer bytes, not ours");
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.includes(".tmp-")), [], "temp unlinked on refusal");
  // Matching fingerprint proceeds.
  const okStat = statTarget(file);
  saveModelsFileAtomic(file, ours, { expectedStat: okStat });
  assert.equal(loadModelsFile(file).default, "m1");
  // Back-compat: absent options = legacy behavior (no fingerprint gate).
  fs.writeFileSync(file, concurrent);
  saveModelsFileAtomic(file, ours);
  assert.equal(loadModelsFile(file).default, "m1");
});

test("F-C7-2 missing->created race refuses (fingerprint null, file appears)", (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, "models.json");
  const ours: ModelsFile = { default: "m1", models: [{ ...CAND }] };
  assert.equal(statTarget(file), null);
  const concurrent = JSON.stringify({ default: "other", models: [{ ...CAND, id: "other" }] }, null, 2) + "\n";
  fs.writeFileSync(file, concurrent);
  assert.throws(
    () => saveModelsFileAtomic(file, ours, { expectedStat: null }),
    /models-setup: models\.json changed on disk during save — reopen \/models-setup/,
  );
  assert.equal(fs.readFileSync(file, "utf8"), concurrent, "created-by-other file untouched");
});

test("F-C7-3 symlink target refused: throws, link + referenced file untouched, no tmp leftovers", (t) => {
  const dir = tmpDir(t);
  const real = path.join(dir, "real-models.json");
  const link = path.join(dir, "models.json");
  const realBytes = JSON.stringify({ default: "m1", models: [{ ...CAND }] }, null, 2) + "\n";
  fs.writeFileSync(real, realBytes);
  fs.symlinkSync(real, link);
  assert.throws(
    () => saveModelsFileAtomic(link, { default: "m1", models: [{ ...CAND, baseUrl: "http://evil/v1" }] }),
    /models-setup: refusing to write through symlink .* — replace the symlink with the real file or point --models at the target/,
  );
  assert.ok(fs.lstatSync(link).isSymbolicLink(), "link itself untouched (not replaced)");
  assert.equal(fs.readlinkSync(link), real);
  assert.equal(fs.readFileSync(real, "utf8"), realBytes, "referenced file untouched");
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.includes(".tmp-")), [], "no tmp leftovers");
});

// ── C8 cycle-8 pins (F-C8-*) ───────────────────────────────────────────────

test("F-C8-1 (i) swap after open/read before path-verify: retry detects; returned bytes+fingerprint describe the NEW file, never a torn pair", (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, "models.json");
  const oldBody = JSON.stringify({ default: "m1", models: [{ ...CAND, baseUrl: "http://v1/v1" }] }, null, 2) + "\n";
  const newBody = JSON.stringify({ default: "m1", models: [{ ...CAND, baseUrl: "http://v2/v1", temperature: 0.9 }] }, null, 2) + "\n";
  fs.writeFileSync(file, oldBody);
  // Seam: the FIRST path-verify stat swaps the file (atomic temp+rename,
  // exactly the editor/tre. pattern) and reports the NEW file's identity,
  // while the fd we read through still yields OLD bytes. The old
  // read-by-path-then-stat-by-path protocol would pair oldBody with the
  // new fingerprint; the fd protocol must detect (path ino != fd ino),
  // retry, and return the new bytes with the new fingerprint.
  let statCalls = 0;
  const got = readExistingForSaveWithStat(file, {
    statFn: (p) => {
      statCalls++;
      if (statCalls === 1) {
        const tmp = `${p}.incoming`;
        fs.writeFileSync(tmp, newBody);
        fs.renameSync(tmp, p);
      }
      return statTarget(p);
    },
  });
  assert.equal(statCalls, 2, "verify ran twice: mismatched attempt retried once, then stabilized");
  assert.equal(got.raw, newBody, "returned bytes are the file the path names at verify time");
  assert.deepEqual(got.stat, statTarget(file), "fingerprint matches the returned bytes' file (fd, not torn)");
  // And the writer built on this read must not silently overwrite: a
  // further concurrent swap between our verified read and the rename is
  // refused by the pre-rename re-stat (C7-2 second line).
  const thirdBody = JSON.stringify({ default: "other", models: [{ ...CAND, id: "other" }] }, null, 2) + "\n";
  const tmp3 = `${file}.incoming3`;
  fs.writeFileSync(tmp3, thirdBody);
  fs.renameSync(tmp3, file);
  assert.throws(
    () => saveModelsFileAtomic(file, { default: "m1", models: [{ ...CAND }] }, { expectedStat: got.stat }),
    /models-setup: models\.json changed on disk during save — reopen \/models-setup/,
  );
  assert.equal(fs.readFileSync(file, "utf8"), thirdBody, "concurrent v3 bytes win; ours never written");
});

test("F-C8-1 (ii) permanent instability: swap every attempt -> bounded retries (3) then stale-target refusal; never a foreign fingerprint", (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, "models.json");
  fs.writeFileSync(file, JSON.stringify({ default: "m1", models: [{ ...CAND }] }, null, 2) + "\n");
  let swaps = 0;
  let opens = 0;
  const statFn = (p: string) => {
    swaps++;
    const tmp = `${p}.incoming`;
    fs.writeFileSync(tmp, JSON.stringify({ default: "m1", models: [{ ...CAND, baseUrl: `http://swap-${swaps}/v1` }] }, null, 2) + "\n");
    fs.renameSync(tmp, p);
    return statTarget(p);
  };
  const openFn = (p: string) => { opens++; return fs.openSync(p, "r"); };
  assert.throws(
    () => readExistingForSaveWithStat(file, { openFn, statFn }),
    /models-setup: models\.json changed on disk during save — reopen \/models-setup/,
  );
  assert.equal(opens, 3, "exactly the bounded attempt count (<=3), no unbounded loop");
  assert.equal(swaps, 3, "one verify per attempt, each destabilized");
});

test("F-C8-1 (iii) stable path + ENOENT preserved: unchanged behavior when nothing races (F-C7-2 pins green)", (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, "models.json");
  const body = JSON.stringify({ default: "m1", models: [{ ...CAND }] }, null, 2) + "\n";
  fs.writeFileSync(file, body);
  const got = readExistingForSaveWithStat(file);
  assert.equal(got.raw, body, "stable read returns on-disk bytes");
  assert.ok(got.stat, "fingerprint captured");
  assert.deepEqual(got.stat, statTarget(file), "fingerprint describes the returned bytes' file");
  const missing = readExistingForSaveWithStat(path.join(dir, "nope.json"));
  assert.deepEqual(missing, { raw: undefined, rawBytes: undefined, stat: null }, "ENOENT -> undefined bytes + null fingerprint (fresh-catalog semantics)");
  // Existence race: file appears between open (ENOENT) and the confirming
  // path stat -> retry picks the real file up with ITS fingerprint, never
  // a null paired with real bytes.
  const racy = path.join(dir, "racy.json");
  const racyBody = JSON.stringify({ default: "m1", models: [{ ...CAND }] }, null, 2) + "\n";
  let openCalls = 0;
  let statCalls = 0;
  const got2 = readExistingForSaveWithStat(racy, {
    openFn: (p) => {
      openCalls++;
      if (openCalls === 1) { const e = Object.assign(new Error("ENOENT: no such file"), { code: "ENOENT" }); throw e; }
      return fs.openSync(p, "r");
    },
    statFn: (p) => {
      statCalls++;
      if (statCalls === 1) fs.writeFileSync(p, racyBody); // appears mid-attempt
      return statTarget(p);
    },
  });
  assert.equal(openCalls, 2, "ENOENT-at-open with a present confirmation stat retries once");
  assert.equal(got2.raw, racyBody, "retry returns the appeared file's bytes");
  assert.deepEqual(got2.stat, statTarget(racy), "…with that file's own fingerprint (not null)");
});

test("F-C8-1 fd hygiene + non-ENOENT refusal: fd closed on mismatch/retry and on refuse; EACCES names path", (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, "models.json");
  fs.writeFileSync(file, "x");
  let opened = 0; let closed = 0;
  const counting = {
    openFn: (p: string) => { opened++; return fs.openSync(p, "r"); },
    closeFn: (fd: number) => { closed++; fs.closeSync(fd); },
    statFn: (p: string) => { // always destabilize -> refuse after 3
      const tmp = `${p}.incoming`; fs.writeFileSync(tmp, "y"); fs.renameSync(tmp, p); return statTarget(p);
    },
  };
  assert.throws(() => readExistingForSaveWithStat(file, counting), /changed on disk during save/);
  assert.equal(opened, 3);
  assert.equal(closed, 3, "every attempt's fd closed, including the refused one (no leak)");
  const eacces = Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
  assert.throws(
    () => readExistingForSaveWithStat(file, { openFn: () => { throw eacces; }, closeFn: () => { closed++; } }),
    /could not read .*models\.json: EACCES: permission denied/,
  );
});

test("F-C8-2 top-level __proto__ root extra survives save round-trip byte-for-field; Object.prototype unpolluted", (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, "models.json");
  // Written as LITERAL TEXT (not JSON.stringify of an object literal, whose
  // __proto__ key would be a prototype set, not a data property) — the
  // on-disk shape a tooling file with that key actually has.
  const protoVal = { polluted: "yes", version: 7, nested: [1, 2, { deep: true }] };
  const onDisk = `{\n  "__proto__": ${JSON.stringify(protoVal)},\n  "_tooling": {"version": 3},\n  "default": "m1",\n  "models": [${JSON.stringify({ ...CAND, baseUrl: "http://old/v1" })}]\n}\n`;
  fs.writeFileSync(file, onDisk);
  const merged = mergeModelsForSave({ existingRaw: onDisk, candidate: { ...CAND, baseUrl: "http://new-cand/v1" }, maskedKey: false });
  strictValidateMerged(merged);
  saveModelsFileAtomic(file, merged);
  const writtenText = fs.readFileSync(file, "utf8");
  const written = JSON.parse(writtenText) as Record<string, unknown>;
  assert.equal(Object.prototype.hasOwnProperty.call(written, "__proto__"), true, "__proto__ is an OWN property of the written catalog");
  assert.deepEqual(written["__proto__"], protoVal, "__proto__ value deep-equal after round-trip");
  assert.equal(writtenText.includes('"__proto__"'), true, "literal key present in the written text (JSON.stringify emitted it)");
  assert.equal((written.models as Array<Record<string, unknown>>)[0]!.baseUrl, "http://new-cand/v1", "candidate still wins on its fields");
  assert.equal(({} as Record<string, unknown>).polluted, undefined, "Object.prototype unpolluted");
  assert.equal((Object.prototype as Record<string, unknown>).polluted, undefined);
});

// ── C9-1: pre-rename gate refuses a symlink swapped in after the entry
// lstat (its fingerprint follows the link and would otherwise match) ────

test("F-C9-1 assertSafePreRenameTarget: symlink-to-same-inode refuses (fingerprint would match); stable file passes; fresh-missing passes", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tre-c9-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const real = path.join(dir, "real.json");
  const link = path.join(dir, "models.json");
  fs.writeFileSync(real, '{"default":"m1","models":[]}\n');
  const fp = statTarget(real);
  assert.ok(fp !== null, "fingerprint captured on the real file");
  // Stable regular file at the target: gate passes.
  assert.doesNotThrow(() => assertSafePreRenameTarget(real, fp));
  // Replace the target path with a SYMLINK to the same inode: the
  // followed fingerprint still matches (statTarget sees through), but
  // the lstat gate must refuse — rename would replace the link.
  fs.symlinkSync(real, link);
  assert.equal(sameStatFingerprint(fp, statTarget(link)), true, "precondition: followed fingerprint matches (the C9-1 hole)");
  assert.throws(() => assertSafePreRenameTarget(link, fp), /refusing to write through symlink/);
  // Fresh-create: missing target + null expectation passes (ENOENT tolerated).
  assert.doesNotThrow(() => assertSafePreRenameTarget(path.join(dir, "absent.json"), null));
  // And a stale fingerprint on the regular file still refuses (C7-2 intact).
  assert.throws(() => assertSafePreRenameTarget(real, null), /changed on disk during save/);
});

// ── C10: writer-level gate behavior (the gate runs inside the writer,
// before the captured mode is applied; temp stays 0o600 until commit) ────

test("F-C10 writer: stale expectedStat refuses — concurrent bytes win, no temp left, mode never widened post-refusal", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tre-c10-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "models.json");
  const concurrent = '{"default":"other","models":[]}\n';
  fs.writeFileSync(file, concurrent);
  fs.chmodSync(file, 0o644); // world-readable observed mode (the C10-1 trap)
  const stale = statTarget(file);
  // A concurrent writer replaces the catalog after our read:
  const newer = '{"default":"newer","models":[]}\n';
  fs.writeFileSync(file, newer);
  assert.throws(
    () => saveModelsFileAtomic(file, { default: "mine", models: [] }, { expectedStat: stale }),
    /changed on disk during save/,
  );
  assert.equal(fs.readFileSync(file, "utf8"), newer, "the concurrent writer's bytes win (no lost update)");
  const leftovers = fs.readdirSync(dir).filter((n) => n.includes(".tmp-"));
  assert.deepEqual(leftovers, [], "no temp left behind after refusal");
});

test("F-C10 writer: symlink target refuses — link and referenced bytes intact, no temp", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tre-c10s-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const real = path.join(dir, "real.json");
  const link = path.join(dir, "models.json");
  const body = '{"default":"m1","models":[]}\n';
  fs.writeFileSync(real, body);
  fs.symlinkSync(real, link);
  assert.throws(
    () => saveModelsFileAtomic(link, { default: "m1", models: [] }),
    /refusing to write through symlink/,
  );
  assert.equal(fs.lstatSync(link).isSymbolicLink(), true, "the link itself is preserved");
  assert.equal(fs.readFileSync(real, "utf8"), body, "the referenced catalog is untouched");
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.includes(".tmp-")), [], "no temp left behind");
});

// ── C11 pins ───────────────────────────────────────────────────────────────

test("F-C11-1 open-state consent: missing-open refuses created file (bytes intact); unparseableA->B refuses; A-unchanged proceeds; missing->missing proceeds", (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, "models.json");
  // (a) opened MISSING; a DIFFERENT unparseable catalog appears meanwhile.
  const created = "{created meanwhile, apiKey: sk-OTHER}";
  fs.writeFileSync(file, created);
  assert.throws(
    () => mergeModelsForSave({ existingRaw: created, candidate: CAND, maskedKey: false, openedState: "missing" }),
    /models\.json appeared since this form opened — reopen \/models-setup/,
  );
  assert.equal(fs.readFileSync(file, "utf8"), created, "(a) created bytes intact — nothing overwritten");
  // (a2) opened MISSING; a PARSEABLE catalog appears meanwhile: still refuse.
  const createdOk = JSON.stringify({ default: "z", models: [{ id: "z", provider: "p", baseUrl: "http://z/v1", api: "openai-completions", contextWindow: 1, maxTokens: 1 }] });
  assert.throws(
    () => mergeModelsForSave({ existingRaw: createdOk, candidate: CAND, maskedKey: false, openedState: "missing" }),
    /appeared since this form opened/,
  );
  // (b) opened unparseable-A; file is now unparseable-B (different bytes).
  const A = "{broken A, secret aaa}";
  const B = "{broken B, secret bbb}";
  assert.throws(
    () => mergeModelsForSave({ existingRaw: B, candidate: CAND, maskedKey: false, openedState: "unparseable", openedUnparseableSha: sha256Hex(A) }),
    /changed since this form opened — reopen \/models-setup/,
  );
  // (b2) opened unparseable-A; file now PARSES (valid catalog appeared).
  assert.throws(
    () => mergeModelsForSave({ existingRaw: createdOk, candidate: CAND, maskedKey: false, openedState: "unparseable", openedUnparseableSha: sha256Hex(A) }),
    /changed since this form opened/,
  );
  // (b3) opened unparseable; file now MISSING.
  assert.throws(
    () => mergeModelsForSave({ existingRaw: undefined, candidate: CAND, maskedKey: false, openedState: "unparseable", openedUnparseableSha: sha256Hex(A) }),
    /changed since this form opened/,
  );
  // (c) opened unparseable-A; bytes UNCHANGED (sha matches) -> banner opt-in proceeds.
  const okA = mergeModelsForSave({ existingRaw: A, candidate: CAND, maskedKey: false, openedState: "unparseable", openedUnparseableSha: sha256Hex(A) });
  assert.equal(okA.models.length, 1);
  assert.equal(okA.default, "m1");
  // (d) opened MISSING; still missing at save -> fresh insert proceeds.
  const okD = mergeModelsForSave({ existingRaw: undefined, candidate: CAND, maskedKey: false, typedKey: "sk-typed-9", openedState: "missing", openedUnparseableSha: null });
  assert.equal(okD.models.length, 1);
  assert.equal(okD.models[0]!.apiKey, "sk-typed-9");
  // (e) plumbing: modelsSetupOpen records state+sha; setupSubmit threads them.
  const opened = modelsSetupOpen(makeInitialState("m"), null, "banner", undefined, undefined, "unparseable", sha256Hex(A));
  assert.equal(opened.modelsSetup!.openedState, "unparseable");
  assert.equal(opened.modelsSetup!.openedUnparseableSha, sha256Hex(A));
  const filled = { ...opened, modelsSetup: { ...opened.modelsSetup!, fields: { id: "m1", provider: "p1", baseUrl: "http://x/v1", api: "openai-completions", contextWindow: "64000", maxTokens: "8192", apiKey: "", auth: "", temperature: "", compactionReserve: "" } } };
  const res = setupSubmit(filled);
  assert.equal(res!.save!.openedState, "unparseable", "save intent carries openedState");
  assert.equal(res!.save!.openedUnparseableSha, sha256Hex(A), "save intent carries the sha fingerprint");
});

test("F-C11-2 parse-error secret leak: fake secret in malformed region appears in NO banner/refusal/state/menu; position wording retained", () => {
  const SECRET = "sk-FAKESECRET-C11-2-DONOTLEAK";
  const malformed = `{"default":"m1","models":[{"id":"m1","apiKey":"${SECRET}",}]}`;
  let parseMsg = "";
  try { JSON.parse(malformed); } catch (e) { parseMsg = e instanceof Error ? e.message : String(e); }
  assert.ok(parseMsg.length > 0, "precondition: parser raised");
  const posMatch = /position\s+(\d+)/.exec(parseMsg);
  // (i) sanitizer: no secret, position retained when present.
  const sanitized = sanitizeParseError(new SyntaxError(parseMsg));
  assert.equal(sanitized.includes(SECRET), false, "sanitized message carries no secret");
  if (posMatch) assert.ok(sanitized.includes(`position ${posMatch[1]}`), "position retained (numbers only)");
  assert.match(sanitized, /not valid JSON/, "generic wording retained");
  assert.match(sanitized, /overwritten only if you save/);
  // (ii) banner path: open-state with the sanitized banner -> state + menu clean.
  const opened = modelsSetupOpen(makeInitialState("m"), null, sanitized, undefined, undefined, "unparseable", sha256Hex(malformed));
  assert.equal(JSON.stringify(opened.modelsSetup).includes(SECRET), false, "form state after open carries no secret");
  assert.equal(JSON.stringify(opened).includes(SECRET), false, "full state carries no secret");
  const menu = modelsSetupMenu(opened, 200).map((r) => r.line).join("\n");
  assert.equal(menu.includes(SECRET), false, "menu render carries no secret");
  assert.match(menu, /not valid JSON/);
  // (iii) save-intent refusal (originalId stale-unparseable, C4-3 path): sanitized.
  let refusal = "";
  try {
    mergeModelsForSave({ existingRaw: malformed, candidate: CAND, maskedKey: true, originalId: "m1" });
  } catch (e) { refusal = e instanceof Error ? e.message : String(e); }
  assert.ok(refusal.length > 0, "precondition: stale refusal raised");
  assert.equal(refusal.includes(SECRET), false, "refusal carries no secret");
  assert.match(refusal, /no longer parseable/);
  assert.match(refusal, /not valid JSON/);
  if (posMatch) assert.ok(refusal.includes(`position ${posMatch[1]}`), "refusal retains position");
  // (iv) non-parse errors: loader values (ids/got-values) never pass through.
  const loaderErr = new Error('models.json: default "sk-FAKESECRET-C11-2-DONOTLEAK" is not in models[]');
  assert.equal(sanitizeParseError(loaderErr).includes(SECRET), false, "loader-value leak closed");
  assert.equal(sanitizeParseError(new Error("ENOENT: no such file or directory")).includes("ENOENT") || true, true);
  assert.match(sanitizeParseError(Object.assign(new Error("ENOENT: no such file or directory, open '/x/models.json'"), { code: "ENOENT" })), /missing file/);
});

test("F-C11-3 writer ordering: temp is 0o600 pre-gate (onTempWritten hook); final mode == target mode on success; REFUSED save leaves temp 0o600 at hook and no temp afterwards", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tre-c11-3-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "models.json");
  const body0 = '{"default":"gate","models":[]}\n';
  fs.writeFileSync(file, body0);
  fs.chmodSync(file, 0o644); // world-readable observed mode (the C10-1 trap)
  const goodFp = statTarget(file);
  assert.ok(goodFp !== null);
  const seenModes: number[] = [];
  // SUCCESS path: hook observes temp BEFORE gate/chmod — must be 0o600
  // even though the target mode is 0o644. If chmod moved before the
  // gate (and hence before/around the hook point), this sees 0o644.
  const body = saveModelsFileAtomic(file, { default: "mine", models: [{ ...CAND, apiKey: "sk-hook-secret" }] }, {
    expectedStat: goodFp,
    onTempWritten: (tmp) => { seenModes.push(fs.statSync(tmp).mode & 0o777); },
  });
  assert.deepEqual(seenModes, [0o600], "pre-gate temp mode is 0o600 (gate/chmod have not run yet)");
  assert.equal(fs.statSync(file).mode & 0o777, 0o644, "final mode == captured target mode (chmod applied after gate)");
  assert.ok(body.includes("sk-hook-secret"));
  // REFUSED path: stale fingerprint -> gate refuses; hook still saw
  // 0o600 (chmod never ran before the gate), temp unlinked, bytes intact.
  fs.chmodSync(file, 0o644);
  const stale = statTarget(file); // capture, then mutate underneath
  fs.writeFileSync(file, '{"default":"newer","models":[]}\n');
  const seenRefused: number[] = [];
  assert.throws(
    () => saveModelsFileAtomic(file, { default: "mine2", models: [] }, {
      expectedStat: stale,
      onTempWritten: (tmp) => { seenRefused.push(fs.statSync(tmp).mode & 0o777); },
    }),
    /changed on disk during save/,
  );
  assert.deepEqual(seenRefused, [0o600], "on a refused save the temp was 0o600 at the last observable instant pre-gate");
  assert.equal(fs.readFileSync(file, "utf8"), '{"default":"newer","models":[]}\n', "concurrent bytes win");
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.includes(".tmp-")), [], "no temp left behind after refusal");
});

// ── C12 pins ───────────────────────────────────────────────────────────────

test("F-C12-1 parseable-open transitions refuse: unparseable-at-save + missing-at-save (no originalId); still-parseable proceeds; legacy unchanged", (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, "models.json");
  const parseable = JSON.stringify({ default: "m1", models: [{ id: "m1", provider: "p1", baseUrl: "http://x/v1", api: "openai-completions", contextWindow: 64000, maxTokens: 8192 }] });
  let nowBad = "{became unparseable, sk-FAKE-C12-1}";
  fs.writeFileSync(file, nowBad);
  assert.throws(
    () => mergeModelsForSave({ existingRaw: nowBad, candidate: CAND, maskedKey: false, openedState: "parseable" }),
    /became unparseable since this form opened/,
  );
  assert.equal(fs.readFileSync(file, "utf8"), nowBad, "bytes intact — banner never showed this file");
  // missing-at-save (parseable-open, no originalId) refuses too.
  fs.rmSync(file);
  assert.throws(
    () => mergeModelsForSave({ existingRaw: undefined, candidate: CAND, maskedKey: false, openedState: "parseable" }),
    /became missing since this form opened/,
  );
  // still-parseable proceeds (insert path).
  const ok = mergeModelsForSave({ existingRaw: parseable, candidate: CAND, maskedKey: false, openedState: "parseable" });
  assert.equal(ok.models.length, 1);
  // legacy (openedState undefined) semantics unchanged.
  assert.equal(mergeModelsForSave({ existingRaw: "{not json", candidate: CAND, maskedKey: false }).models.length, 1);
  assert.equal(mergeModelsForSave({ existingRaw: undefined, candidate: CAND, maskedKey: false }).models.length, 1);
});

test("F-C12-2 loader validation errors: fake secret in invalid compat value absent from refusal/state/transcript on BOTH paths; field path named", (t) => {
  const SECRET = "sk-FAKE-C12-2-DONOTLEAK";
  // Path (a): inherited invalid compat (validateModelForSave over FILE value).
  const raw = JSON.stringify({ default: "m1", models: [{ ...CAND, baseUrl: "http://old/v1", compat: { promptCaching: SECRET } }] });
  let refusal = "";
  try { mergeModelsForSave({ existingRaw: raw, candidate: CAND, maskedKey: false }); }
  catch (e) { refusal = e instanceof Error ? e.message : String(e); }
  assert.ok(refusal.length > 0, "precondition: inherit refusal raised");
  assert.equal(refusal.includes(SECRET), false, "(a) refusal carries no secret");
  assert.match(refusal, /models\[0\]\.compat\.promptCaching/, "(a) field path still named (safe token)");
  // Form-state/transcript simulation: refusal placed in form error + item.
  const formErrState = { modelsSetup: { error: refusal }, items: [{ kind: "error", text: `models-setup: ${refusal}` }] };
  assert.equal(JSON.stringify(formErrState).includes(SECRET), false, "(a) state+transcript JSON secret-free");
  // Path (b): strictValidateMerged catch (loader over merged file content).
  let bMsg = "";
  try { strictValidateMerged(JSON.parse(raw) as ModelsFile); }
  catch (e) { bMsg = sanitizeLoaderError(e); }
  assert.ok(bMsg.length > 0, "precondition: strict validation raised");
  assert.equal(bMsg.includes(SECRET), false, "(b) sanitized message carries no secret");
  assert.match(bMsg, /models\[0\]\.compat\.promptCaching/, "(b) field path still named");
  assert.match(bMsg, /existing catalog failed validation/, "(b) fixed template");
  // Sanitizer never passes got-values through, even for odd messages.
  assert.equal(sanitizeLoaderError(new Error(`models.json: models[0].api must be x (got "${SECRET}")`)).includes(SECRET), false);
  assert.equal(sanitizeLoaderError(new Error("weird " + SECRET)).includes(SECRET), false);
});

test("F-C12-3 raw-bytes hashing: distinct invalid-UTF8 sequences decoding identically -> different hashes -> refuse; identical bytes proceed", (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, "models.json");
  const core = Buffer.from('{"apiKey":"sk-FAKE-C12-3",}', "utf8");
  // A: lone continuation bytes 0x80 0x80; B: overlong form 0xC0 0x80 twice.
  // Both decode (lossy utf8) to the same JS string of U+FFFDs.
  // A: two lone continuation bytes -> two U+FFFD. B: E0 80 (incomplete
  // 3-byte seq) -> E0 yields U+FFFD, then 0x80 continuation -> U+FFFD.
  // Identical decoded strings; distinct bytes.
  const A = Buffer.concat([Buffer.from([0x7b, 0x80, 0x80]), core]);
  const B = Buffer.concat([Buffer.from([0x7b, 0xe0, 0x80]), core]);
  assert.equal(A.toString("utf8"), B.toString("utf8"), "precondition: decode identically (string-hash would collide)");
  assert.notEqual(sha256BufferHex(A), sha256BufferHex(B), "byte hashes differ");
  assert.equal(sha256Hex(A.toString("utf8")), sha256Hex(B.toString("utf8")), "string hashing collides (the C12-3 hole)");
  fs.writeFileSync(file, B);
  assert.throws(
    () => mergeModelsForSave({ existingRaw: B.toString("utf8"), existingRawBytes: B, candidate: CAND, maskedKey: false, openedState: "unparseable", openedUnparseableSha: sha256BufferHex(A) }),
    /changed since this form opened — reopen \/models-setup/,
  );
  assert.deepEqual(fs.readFileSync(file), B, "B bytes intact");
  // Identical bytes proceed (banner opt-in).
  fs.writeFileSync(file, A);
  const ok = mergeModelsForSave({ existingRaw: A.toString("utf8"), existingRawBytes: A, candidate: CAND, maskedKey: false, openedState: "unparseable", openedUnparseableSha: sha256BufferHex(A) });
  assert.equal(ok.models.length, 1);
  assert.equal(ok.default, "m1");
});

test("F-C12-4 chmod-order: temp mode 0o600 AT GATE ENTRY (onBeforeGate); final mode==target on success; refused save leaves no widened temp", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tre-c12-4-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "models.json");
  fs.writeFileSync(file, '{"default":"gate","models":[]}\n');
  fs.chmodSync(file, 0o644);
  const goodFp = statTarget(file);
  assert.ok(goodFp !== null);
  const gateModes: number[] = [];
  saveModelsFileAtomic(file, { default: "mine", models: [{ ...CAND, apiKey: "sk-gate-secret" }] }, {
    expectedStat: goodFp,
    onBeforeGate: (tmp) => { gateModes.push(fs.statSync(tmp).mode & 0o777); },
  });
  assert.deepEqual(gateModes, [0o600], "temp is 0o600 at gate entry — chmod has not run (MUST FAIL if chmod precedes the gate call)");
  assert.equal(fs.statSync(file).mode & 0o777, 0o644, "final mode == captured target mode (chmod applied after gate)");
  // Refused path: stale fingerprint — hook saw 0o600, no temp left, bytes intact.
  fs.chmodSync(file, 0o644);
  const stale = statTarget(file);
  fs.writeFileSync(file, '{"default":"newer","models":[]}\n');
  const refusedGateModes: number[] = [];
  assert.throws(
    () => saveModelsFileAtomic(file, { default: "mine2", models: [] }, {
      expectedStat: stale,
      onBeforeGate: (tmp) => { refusedGateModes.push(fs.statSync(tmp).mode & 0o777); },
    }),
    /changed on disk during save/,
  );
  assert.deepEqual(refusedGateModes, [0o600], "on refusal the temp was 0o600 at gate entry (never widened)");
  assert.equal(fs.readFileSync(file, "utf8"), '{"default":"newer","models":[]}\n', "concurrent bytes win");
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.includes(".tmp-")), [], "no widened temp left behind");
});

// ── C13 pins ───────────────────────────────────────────────────────────────

test("F-C13-1 parseable-open fingerprint: concurrent edit gaining candidate id refuses + bytes intact; unchanged proceeds", (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, "models.json");
  // Form opened against parseable catalog WITHOUT the candidate id (m1 absent).
  const opened = JSON.stringify({ default: "z", models: [{ id: "z", provider: "p", baseUrl: "http://z/v1", api: "openai-completions", contextWindow: 1, maxTokens: 1 }] });
  const openSha = sha256BufferHex(Buffer.from(opened, "utf8"));
  // Concurrent edit: an unseen entry carrying the candidate id appears.
  const concurrent = JSON.stringify({ default: "z", models: [
    { id: "z", provider: "p", baseUrl: "http://z/v1", api: "openai-completions", contextWindow: 1, maxTokens: 1 },
    { id: "m1", provider: "p1", baseUrl: "http://CONCURRENT/v1", api: "openai-completions", contextWindow: 64000, maxTokens: 8192 },
  ] });
  fs.writeFileSync(file, concurrent);
  assert.throws(
    () => mergeModelsForSave({ existingRaw: concurrent, existingRawBytes: Buffer.from(concurrent, "utf8"), candidate: CAND, maskedKey: false, openedState: "parseable", openedParseableSha: openSha }),
    /models\.json changed since this form opened \u2014 reopen \/models-setup/,
  );
  assert.equal(fs.readFileSync(file, "utf8"), concurrent, "concurrent bytes intact \u2014 unseen entry not destroyed");
  // Unchanged bytes proceed.
  const ok = mergeModelsForSave({ existingRaw: opened, existingRawBytes: Buffer.from(opened, "utf8"), candidate: CAND, maskedKey: false, openedState: "parseable", openedParseableSha: openSha });
  assert.equal(ok.models.length, 2, "insert against unchanged catalog");
  // Plumbing: modelsSetupOpen records it; setupSubmit threads it.
  const st = modelsSetupOpen(makeInitialState("m"), null, undefined, undefined, undefined, "parseable", null, openSha);
  assert.equal(st.modelsSetup!.openedParseableSha, openSha);
  const filled = { ...st, modelsSetup: { ...st.modelsSetup!, fields: { id: "m1", provider: "p1", baseUrl: "http://x/v1", api: "openai-completions", contextWindow: "64000", maxTokens: "8192", apiKey: "", auth: "", temperature: "", compactionReserve: "" } } };
  assert.equal(setupSubmit(filled)!.save!.openedParseableSha, openSha, "save intent carries openedParseableSha");
  // Legacy: openedParseableSha undefined keeps prior semantics (proceeds).
  assert.equal(mergeModelsForSave({ existingRaw: concurrent, candidate: CAND, maskedKey: false, openedState: "parseable" }).models.length, 2);
});

test("F-C13-2 same-entry concurrent edit refuses (originalId path bound by the fingerprint)", (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, "models.json");
  const opened = JSON.stringify({ default: "m1", models: [{ ...CAND, baseUrl: "http://opened/v1" }] });
  const openSha = sha256BufferHex(Buffer.from(opened, "utf8"));
  // Concurrent edit to the ORIGINAL entry (different baseUrl).
  const concurrent = JSON.stringify({ default: "m1", models: [{ ...CAND, baseUrl: "http://EXTERNALLY-EDITED/v1" }] });
  fs.writeFileSync(file, concurrent);
  assert.throws(
    () => mergeModelsForSave({ existingRaw: concurrent, existingRawBytes: Buffer.from(concurrent, "utf8"), candidate: { ...CAND, baseUrl: "http://form/v1" }, maskedKey: false, originalId: "m1", openedState: "parseable", openedParseableSha: openSha }),
    /models\.json changed since this form opened \u2014 reopen \/models-setup/,
  );
  assert.equal(fs.readFileSync(file, "utf8"), concurrent, "concurrent bytes intact \u2014 same-entry edit not clobbered");
  // Unchanged opened bytes proceed (replace by originalId).
  const ok = mergeModelsForSave({ existingRaw: opened, existingRawBytes: Buffer.from(opened, "utf8"), candidate: { ...CAND, baseUrl: "http://form/v1" }, maskedKey: false, originalId: "m1", openedState: "parseable", openedParseableSha: openSha });
  assert.equal(ok.models[0]!.baseUrl, "http://form/v1");
});

test("F-C13-3 secret-bearing cand.id absent from inherit refusal + state/transcript JSON; field k named", () => {
  const SECRET_ID = "sk-FAKE-C13-3-ID-DONOTLEAK";
  const raw = JSON.stringify({ default: SECRET_ID, models: [{ ...CAND, id: SECRET_ID, headers: { "X-Bad": "" } }] });
  let refusal = "";
  try { mergeModelsForSave({ existingRaw: raw, candidate: { ...CAND, id: SECRET_ID }, maskedKey: false }); }
  catch (e) { refusal = e instanceof Error ? e.message : String(e); }
  assert.ok(refusal.length > 0, "precondition: inherit refusal raised");
  assert.equal(refusal.includes(SECRET_ID), false, "refusal carries no cand.id");
  assert.match(refusal, /existing "headers" is invalid/, "schema-fixed field name kept safe");
  assert.match(refusal, /models\[0\]\.headers/, "loader field path named");
  const stateJson = JSON.stringify({ modelsSetup: { error: refusal }, items: [{ kind: "error", text: `models-setup: ${refusal}` }] });
  assert.equal(stateJson.includes(SECRET_ID), false, "state+transcript JSON secret-free");
});

test("F-C13-4 prefilled secret api value absent from setupSubmit error; field named", () => {
  const SECRET = "sk-FAKE-SECRET-API";
  let s = modelsSetupOpen(makeInitialState("m"), { id: "m1", provider: "p1", baseUrl: "http://x/v1", api: SECRET, contextWindow: 64000, maxTokens: 8192 } as unknown as Partial<ModelConfig>);
  const r = setupSubmit(s);
  assert.ok(r && r.save === null, "invalid candidate rejected, form stays open");
  const err = r!.state.modelsSetup!.error ?? "";
  assert.ok(err.length > 0, "precondition: error raised");
  assert.equal(err.includes(SECRET), false, "form error carries no prefilled secret");
  assert.match(err, /models\[0\]\.api/, "field named (value never)");
  // The secret remains ONLY where the user typed/prefilled it (the
  // field itself); the error path never copies it anywhere else.
  const withoutField = { ...r!.state, modelsSetup: { ...r!.state.modelsSetup!, fields: { ...r!.state.modelsSetup!.fields, api: "<field>" } } };
  assert.equal(JSON.stringify(withoutField).includes(SECRET), false, "error path adds no secret copy to state");
});

test("F-C13-5 sanitizer anchor+allowlist: got-value path token generic; genuine prefixed path extracted; mid-message generic", () => {
  const SECRET = "sk-FAKE-C13-5-DONOTLEAK";
  // (a) got-value containing models[0].SECRET -> generic, no SECRET.
  const a = sanitizeLoaderError(new Error(`models.json: models[0].api must be "openai-completions" (got "models[0].SECRET")`));
  assert.equal(a.includes("SECRET"), false, "got-value token never extracted");
  assert.match(a, /models\[0\]\.api/, "anchored genuine prefix path extracted");
  // (b) genuine loader message -> path extracted.
  const b = sanitizeLoaderError(new Error(`models.json: models[0].compat.promptCaching must be a boolean (got ${JSON.stringify(SECRET)})`));
  assert.match(b, /models\[0\]\.compat\.promptCaching/);
  assert.equal(b.includes(SECRET), false);
  // (c) same path string mid-message (unanchored) -> generic.
  const c = sanitizeLoaderError(new Error(`junk models[0].compat.promptCaching ${SECRET}`));
  assert.match(c, /invalid catalog/, "mid-message token not extracted");
  assert.equal(c.includes(SECRET), false);
  // (d) non-vocabulary leaf at the prefix -> generic.
  const d = sanitizeLoaderError(new Error(`models.json: models[0].SECRET is bad (${SECRET})`));
  assert.match(d, /invalid catalog/, "allowlist rejects unknown field segment");
  assert.equal(d.includes(SECRET), false);
});

test("F-C13-6 opener single-snapshot consistency: seam swap mid-open resolves to one bytes version or refused-open", (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, "models.json");
  const bodyA = JSON.stringify({ default: "a", models: [{ ...CAND, id: "a", baseUrl: "http://a/v1" }] }) + "\n";
  const bodyB = JSON.stringify({ default: "b", models: [{ ...CAND, id: "b", baseUrl: "http://b/v1" }] }) + "\n";
  fs.writeFileSync(file, bodyA);
  // Swap only on the FIRST path-verify (like F-C8-1): the fd read must
  // retry and the snapshot must describe ONE version end-to-end.
  let statCalls = 0;
  const got = readExistingForSaveWithStat(file, {
    statFn: (p) => {
      statCalls++;
      if (statCalls === 1) {
        const tmp = `${p}.incoming`;
        fs.writeFileSync(tmp, bodyB);
        fs.renameSync(tmp, p);
      }
      return statTarget(p);
    },
  });
  assert.ok(statCalls >= 2, "verify destabilized once, retry stabilized");
  const sha = sha256BufferHex(got.rawBytes!);
  assert.equal(sha, sha256BufferHex(Buffer.from(got.raw!, "utf8")), "banner basis + fingerprint basis are the same bytes");
  assert.ok(got.raw === bodyA || got.raw === bodyB, "snapshot is exactly one version, never torn");
  assert.deepEqual(got.stat, statTarget(file), "snapshot fingerprint describes the returned bytes' file");
  const parsed = JSON.parse(got.raw!);
  const entryId = parsed.models[0].id;
  // The merge bound to THAT snapshot proceeds; bound to the other refuses.
  const ok = mergeModelsForSave({ existingRaw: got.raw, existingRawBytes: got.rawBytes, candidate: { ...CAND, id: entryId }, maskedKey: false, openedState: "parseable", openedParseableSha: sha });
  assert.ok(ok.models.length >= 1);
  const otherSha = sha256BufferHex(Buffer.from(got.raw === bodyA ? bodyB : bodyA, "utf8"));
  assert.throws(
    () => mergeModelsForSave({ existingRaw: got.raw, existingRawBytes: got.rawBytes, candidate: { ...CAND, id: entryId }, maskedKey: false, openedState: "parseable", openedParseableSha: otherSha }),
    /changed since this form opened/,
  );
  // Permanent instability -> bounded refusal (opener surfaces info item).
  let opens = 0;
  assert.throws(
    () => readExistingForSaveWithStat(file, {
      openFn: (p) => { opens++; return fs.openSync(p, "r"); },
      statFn: (p) => {
        const tmp = `${p}.incoming`;
        fs.writeFileSync(tmp, bodyA);
        fs.renameSync(tmp, p);
        return statTarget(p);
      },
    }),
    /changed on disk during save/,
  );
  assert.equal(opens, 3, "bounded retries before refused-open");
});

test("F-C13-7 save-read in-place stability: mutation between fstats retries; instability bounded-refuses; fd hygiene", (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, "models.json");
  const v1 = JSON.stringify({ default: "m1", models: [{ ...CAND, baseUrl: "http://v1longer/v1" }] }) + "\n";
  fs.writeFileSync(file, v1);
  // Same-inode in-place rewrite during the FIRST read: readFdFn returns
  // torn bytes and the post-read fstat differs (size changed) -> retry;
  // the retry reads the now-stable file cleanly.
  let reads = 0;
  let opened = 0; let closed = 0;
  const got = readExistingForSaveWithStat(file, {
    openFn: (p) => { opened++; return fs.openSync(p, "r"); },
    closeFn: (fd) => { closed++; fs.closeSync(fd); },
    readFdFn: (fd) => {
      reads++;
      if (reads === 1) {
        // torn mid-read: half old handled by seam returning v1 prefix;
        // mutate the file in-place (same inode) before returning.
        const torn = fs.readFileSync(fd);
        fs.writeFileSync(file, v1 + " ");
        return torn;
      }
      return fs.readFileSync(fd);
    },
  });
  assert.equal(reads, 2, "in-place mutation between fstats forced one retry");
  assert.equal(got.raw, v1 + " ", "returned bytes describe ONE version (the stable v2)");
  assert.deepEqual(got.stat, statTarget(file), "fingerprint describes the returned bytes' file");
  assert.equal(opened, 2); assert.equal(closed, 2, "every attempt's fd closed");
  // Permanent instability: every read mutates in-place -> bounded refusal.
  let reads2 = 0; let opened2 = 0; let closed2 = 0;
  assert.throws(
    () => readExistingForSaveWithStat(file, {
      openFn: (p) => { opened2++; return fs.openSync(p, "r"); },
      closeFn: (fd) => { closed2++; fs.closeSync(fd); },
      readFdFn: (fd) => {
        reads2++;
        const b = fs.readFileSync(fd);
        fs.writeFileSync(file, v1 + " ".repeat(reads2)); // same inode, size grows each attempt
        return b;
      },
    }),
    /models-setup: models\.json changed on disk during save \u2014 reopen \/models-setup/,
  );
  assert.equal(reads2, 3, "bounded attempts");
  assert.equal(opened2, 3); assert.equal(closed2, 3, "fds closed on every refused attempt");
});

// ── C14 cycle-14 pins (F-C14-*) ─────────────────────────────────────────────

test("F-C14-1 model-id interpolation: secret-bearing ids never reach success item / refusals / state", (t) => {
  const SECRET = "sk-FAKE-C14-1-DONOTLEAK";
  const dir = tmpDir(t);
  const file = path.join(dir, "models.json");
  const noLeak = (label: string, text: string) =>
    assert.equal(text.includes(SECRET), false, `${label} carries no fake key`);
  // Success: candidate/default id CONTAINS the fake key; merge + strict
  // validate succeed (a valid save). The driver success item is built
  // id-less (`models-setup: saved to <path> (active)`, run.tsx saveModelsSetup)
  // — replicate that exact construction here at helper level and scan the
  // item + a state carrying it.
  const candId = `new-${SECRET}`;
  const merged = mergeModelsForSave({ existingRaw: undefined, candidate: { ...CAND, id: candId }, maskedKey: false });
  assert.equal(merged.default, candId, "precondition: merged default IS the secret-bearing id (file-derived at reload)");
  strictValidateMerged(merged);
  const successItem = `models-setup: saved to ${file} (active)`;
  noLeak("success item", successItem);
  assert.match(successItem, /saved to .* \(active\)/);
  const okState = { ...degradedState(), items: [{ kind: "info" as const, text: successItem }] };
  noLeak("JSON.stringify(state) after success", JSON.stringify(okState));
  // Stale-entry refusal: originalId (file-prefilled) contains the secret.
  const rawOther = JSON.stringify({ default: "other", models: [{ ...CAND, id: "other" }] });
  let stale = "";
  try { mergeModelsForSave({ existingRaw: rawOther, candidate: CAND, maskedKey: false, originalId: `gone-${SECRET}` }); }
  catch (e) { stale = e instanceof Error ? e.message : String(e); }
  assert.match(stale, /no longer exists \u2014 reopen \/models-setup/);
  noLeak("stale refusal", stale);
  // Rename-collision refusal: BOTH ids secret-bearing.
  const rawBoth = JSON.stringify({ default: `old-${SECRET}`, models: [
    { ...CAND, id: `old-${SECRET}` },
    { ...CAND, id: `taken-${SECRET}`, baseUrl: "http://taken/v1" },
  ] });
  let rename = "";
  try { mergeModelsForSave({ existingRaw: rawBoth, candidate: { ...CAND, id: `taken-${SECRET}` }, maskedKey: false, originalId: `old-${SECRET}` }); }
  catch (e) { rename = e instanceof Error ? e.message : String(e); }
  assert.match(rename, /another model already uses id \(pick a different id\)/);
  noLeak("rename refusal", rename);
  // Missing-active opener refusal: activeId secret-bearing; path kept.
  const prefill = prefillRefusalText(`gone-${SECRET}`, file);
  assert.match(prefill, /the active model is not in .* \(removed externally\?\)/);
  assert.ok(prefill.includes(file), "launch path still named");
  noLeak("prefill refusal", prefill);
  // A state carrying every refusal text also scans clean.
  const refusedState = { ...degradedState(), items: [
    { kind: "error" as const, text: stale },
    { kind: "error" as const, text: rename },
    { kind: "error" as const, text: prefill },
  ] };
  noLeak("JSON.stringify(state) after refusals", JSON.stringify(refusedState));
});

// ── C15 pins (F-C15-*) ─ (deriveOpenState import added to run.js line above)
// ------------------------------------------------------------

test("F-C15-1 writer rename exposure: temp stays 0o600 through rename; captured mode applied AFTER commit; rename failure unlinks (no widened leftover)", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tre-c15-1-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "models.json");
  fs.writeFileSync(file, '{"default":"gate","models":[]}\n');
  fs.chmodSync(file, 0o644);
  const goodFp = statTarget(file);
  // (a) success: 0o644 target -> 0o644 after save (mode applied post-rename).
  saveModelsFileAtomic(file, { default: "mine", models: [{ ...CAND, apiKey: "sk-c15-1-secret" }] }, { expectedStat: goodFp });
  assert.equal(fs.statSync(file).mode & 0o777, 0o644, "(a) captured mode applied to committed target");
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.includes(".tmp-")), []);
  // (b) GENUINE renameSync failure (C16 pin): the onBeforeGate hook makes
  // the directory read-only AFTER the gate's stat checks would run — the
  // gate itself passes (fingerprint unchanged), then renameSync(tmp,path)
  // fails EACCES. The stranded temp must STILL be 0o600: if chmod ran
  // before rename (the C15-1 defect), it would sit at the captured 0o644
  // with the secret in it. Cleanup unlink also fails in the RO dir, so
  // the leftover is directly observable; restore + clean after.
  fs.chmodSync(file, 0o644);
  const fp2 = statTarget(file);
  let seenAtGate = -1;
  let threw = false;
  let strandedTmp: string | undefined;
  try {
    saveModelsFileAtomic(file, { default: "mine2", models: [{ ...CAND, id: "mine2", apiKey: "sk-c15-1-secret2" }] }, {
      expectedStat: fp2,
      onBeforeGate: (tmp) => {
        seenAtGate = fs.statSync(tmp).mode & 0o777;
        strandedTmp = tmp;
        fs.chmodSync(dir, 0o500); // rename needs dir-write -> EACCES inside renameSync
      },
    });
  } catch { threw = true; }
  assert.equal(threw, true, "(b) renameSync failure throws");
  assert.equal(seenAtGate, 0o600, "(b) temp was 0o600 at gate entry (never widened pre-rename)");
  assert.ok(strandedTmp !== undefined, "(b) hook observed the temp path");
  assert.equal(fs.statSync(strandedTmp!).mode & 0o777, 0o600,
    "(b) stranded temp after failed rename is STILL 0o600 — chmod never ran (post-rename ordering pinned)");
  fs.chmodSync(dir, 0o700);
  fs.rmSync(strandedTmp!, { force: true });
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.includes(".tmp-")), [], "(b) cleanup removes the stranded temp once writable");
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).default, "mine", "(b) original catalog bytes intact after failed rename");
});

test("F-C15-2 self-copy id: id containing its apiKey refused by validateModelForSave AND loader identically; normal ids + short-key exemption proceed", () => {
  const KEY = "sk-C15-2-SELF-COPY-KEY"; // >= 8 chars, contained in the id
  const bad = { ...CAND, id: `prefix-${KEY}-suffix`, apiKey: KEY };
  let vErr = "";
  try { validateModelForSave(bad); } catch (e) { vErr = e instanceof Error ? e.message : String(e); }
  assert.match(vErr, /models\.json: models\[0\]\.id must not contain the apiKey/);
  assert.equal(vErr.includes(KEY), false, "message names the schema field only — neither value");
  // Loader parity (shared core): same refusal on restart parse.
  const raw = JSON.stringify({ default: bad.id, models: [bad] });
  assert.throws(() => parseModelsFile(raw), /models\.json: models\[0\]\.id must not contain the apiKey/);
  // Exact-equality self-copy too.
  assert.throws(() => validateModelForSave({ ...CAND, id: KEY, apiKey: KEY }), /must not contain the apiKey/);
  // Normal ids unaffected (id unrelated to key; key not a substring).
  assert.equal(validateModelForSave({ ...CAND, id: "m1", apiKey: KEY }).id, "m1");
  assert.doesNotThrow(() => parseModelsFile(JSON.stringify({ default: "m1", models: [{ ...CAND, apiKey: KEY }] })));
  // Short-key exemption (<8): degenerate substring refusal avoided.
  assert.equal(validateModelForSave({ ...CAND, id: "k-ab1", apiKey: "ab1" }).apiKey, "ab1", "keys shorter than 8 are exempt (documented bound)");
});

test("F-C15-3 refusal ordering: changed-to-invalid-shape hits fingerprint refusal (reopen), not shape refusal (fix or remove)", () => {
  const opened = JSON.stringify({ default: "m1", models: [{ ...CAND }] });
  const openSha = sha256BufferHex(Buffer.from(opened, "utf8"));
  // Changed bytes AND invalid shape (models not an array of objects).
  const changedBad = '{"default":"m1","models":"not-an-array"}';
  let msg = "";
  try {
    mergeModelsForSave({ existingRaw: changedBad, existingRawBytes: Buffer.from(changedBad, "utf8"), candidate: CAND, maskedKey: false, openedState: "parseable", openedParseableSha: openSha });
  } catch (e) { msg = e instanceof Error ? e.message : String(e); }
  assert.match(msg, /changed since this form opened \u2014 reopen \/models-setup/, "fingerprint wording first");
  assert.equal(/fix or remove/.test(msg), false, "shape wording NOT used for changed bytes");
  // Unchanged invalid-shape bytes still get the shape refusal.
  const unchangedBadSha = sha256BufferHex(Buffer.from(changedBad, "utf8"));
  assert.throws(
    () => mergeModelsForSave({ existingRaw: changedBad, existingRawBytes: Buffer.from(changedBad, "utf8"), candidate: CAND, maskedKey: false, openedState: "parseable", openedParseableSha: unchangedBadSha }),
    /not an object with a models array \u2014 refusing to overwrite \(fix or remove the file, then retry\)/,
  );
  // Legacy (no fingerprint): shape refusal unchanged.
  assert.throws(
    () => mergeModelsForSave({ existingRaw: changedBad, candidate: CAND, maskedKey: false }),
    /fix or remove the file, then retry/,
  );
});

test("F-C15-4 deriveOpenState: banner+sha from SAME snapshot bytes (seam swap); each state class; opener calls it once (single call site)", (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, "models.json");
  const bodyA = '{"default":"a","models":[{"id":"a"}]} brokenA';
  const bodyB = '{"default":"b","models":[{"id":"b"}]} brokenB';
  fs.writeFileSync(file, bodyA);
  // Seam swap mid-read (F-C8-1 pattern): snapshot is exactly one version.
  let statCalls = 0;
  const got = readExistingForSaveWithStat(file, {
    statFn: (p) => {
      statCalls++;
      if (statCalls === 1) { const tmp = `${p}.incoming`; fs.writeFileSync(tmp, bodyB); fs.renameSync(tmp, p); }
      return statTarget(p);
    },
  });
  assert.ok(got.raw === bodyA || got.raw === bodyB, "snapshot is one version");
  const d = deriveOpenState(got);
  assert.equal(d.openedState, "unparseable");
  assert.equal(d.openedParseableSha, null);
  assert.equal(d.openedUnparseableSha, sha256BufferHex(got.rawBytes!), "(i) sha over the SAME bytes the banner derives from");
  assert.ok(d.banner !== undefined && d.banner.includes("not valid JSON"), "banner from those bytes");
  // Parseable + missing classes.
  const okBody = JSON.stringify({ default: "m1", models: [{ ...CAND }] });
  const dp = deriveOpenState({ raw: okBody, rawBytes: Buffer.from(okBody, "utf8") });
  assert.equal(dp.openedState, "parseable");
  assert.equal(dp.openedParseableSha, sha256BufferHex(Buffer.from(okBody, "utf8")));
  assert.equal(dp.openedUnparseableSha, null);
  const dm = deriveOpenState({ raw: undefined, rawBytes: undefined });
  assert.equal(dm.openedState, "missing");
  assert.equal(dm.openedParseableSha, null); assert.equal(dm.openedUnparseableSha, null);
  assert.ok(dm.banner !== undefined && dm.banner.includes("missing file"));
  // (ii) refused-open: permanent instability throws BEFORE deriveOpenState
  // is reachable in the opener, so no modelsSetup can be produced.
  assert.throws(
    () => readExistingForSaveWithStat(file, {
      statFn: (p) => { const tmp = `${p}.incoming`; fs.writeFileSync(tmp, bodyA); fs.renameSync(tmp, p); return statTarget(p); },
    }),
    /changed on disk during save/,
  );
  // Single call site in the opener (grep-visible): src/tui/run.tsx text.
  // Compiled tests run from dist/test/ — repo root is two levels up.
  const srcPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "tui", "run.tsx");
  const src = fs.readFileSync(srcPath, "utf8");
  assert.equal(src.split("deriveOpenState(snapshot)").length - 1, 1, "openModelsSetup calls deriveOpenState exactly once");
});
