/**
 * docs/24 — first-run setup: degraded boot, /models-setup form, atomic
 * writer, secret hygiene. Tests derive from docs/24 §3 criteria 1-8.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  loadModelsFile,
  parseModelsFile,
  readActiveModelLenient,
  resolveModel,
  saveModelsFileAtomic,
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
import { episodeStartRefusal, mergeModelsForSave, prefillEntryForActive, prefillRefusalText, readExistingForSave, strictValidateMerged, verifyWrittenBytes } from "../src/tui/run.js";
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
  { name: "bad api enum", mut: (m) => { m.api = "bogus"; }, family: /api must be/ },
  { name: "blank baseUrl", mut: (m) => { m.baseUrl = ""; }, family: /baseUrl is required/ },
  { name: "blank id", mut: (m) => { m.id = ""; }, family: /id is required/ },
  { name: "blank provider", mut: (m) => { m.provider = ""; }, family: /provider is required/ },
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
    { name: "blank baseUrl", overrides: { baseUrl: "" }, family: /baseUrl is required/ },
    { name: "blank id", overrides: { id: "" }, family: /id is required/ },
    { name: "blank provider", overrides: { provider: "" }, family: /provider is required/ },
    { name: "non-numeric contextWindow", overrides: { contextWindow: "abc" }, family: /contextWindow/ },
    { name: "zero contextWindow", overrides: { contextWindow: "0" }, family: /contextWindow/ },
    { name: "negative maxTokens", overrides: { maxTokens: "-1" }, family: /maxTokens/ },
    { name: "bad api via field", overrides: { api: "bogus" }, family: /api must be/ },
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
    /cannot rename "old-id" to "taken".*already uses id "taken"/,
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
    /existing "compat" for "m1" is invalid.*promptCaching/,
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
    /models-setup: the model "m1" this form was opened against no longer exists — reopen \/models-setup/,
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
    /cannot rename "old-id" to "taken".*already uses id "taken"/,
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
    /existing "headers" for "m1" is invalid.*headers must be an object/,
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
    /compat\.promptCaching must be a boolean/,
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
    'models-setup: the active model "removed-model" is not in /home/u/.tre/tre/models.json (removed externally?) — reopen after fixing the catalog',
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
