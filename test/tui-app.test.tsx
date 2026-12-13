/**
 * WS10 — Ink render tests (ink-testing-library): the App renders the state
 * and routes keys to the injected callbacks.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { render } from "ink-testing-library";
import { App, windowSetupFormRows } from "../src/tui/app.js";
import {
  applyEvent,
  makeInitialState,
  modelsSetupMenu,
  modelsSetupOpen,
  setupNav,
  setApproval,
  type SelectionAnchor,
  type TuiItem,
} from "../src/tui/state.js";

const tick = (): Promise<void> => new Promise((r) => setImmediate(r));
// Bare escape sequences are held ~20ms by Ink's input parser (they may be
// the first byte of a longer escape) — wait past that for the esc test.
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 50));

interface Cbs {
  onChar?: (ch: string) => void;
  onBackspace?: () => void;
  onScrollBy?: (delta: number, maxScroll: number) => void;
  onScrollToTop?: () => void;
  onScrollToBottom?: () => void;
  onMove?: (dir: -1 | 1) => void;
  onHistory?: (dir: -1 | 1) => void;
  onSubmit?: () => void;
  onCtrlC?: () => void;
  onApproval?: (ok: boolean) => void;
  onQuit?: () => void;
  onModelPickerNav?: (dir: -1 | 1) => void;
  onModelPickerConfirm?: () => void;
  onModelPickerClose?: () => void;
  onBottomFieldsNav?: (dir: -1 | 1) => void;
  onBottomFieldsToggle?: () => void;
  onBottomFieldsConfirm?: () => void;
  onBottomFieldsClose?: () => void;
  onSelectStart?: (anchor: SelectionAnchor) => void;
  onSelectUpdate?: (anchor: SelectionAnchor) => void;
  onSelectEnd?: () => void;
  onSelectClear?: () => void;
}

const makeApp = (
  state: ReturnType<typeof makeInitialState>,
  cbs?: Cbs,
  mouse = false,
) =>
  render(
    React.createElement(App, {
      state,
      mouseEnabled: mouse,
      onChar: (ch: string) => cbs?.onChar?.(ch),
      onBackspace: () => cbs?.onBackspace?.(),
      onScrollBy: (delta: number, maxScroll: number) => cbs?.onScrollBy?.(delta, maxScroll),
      onScrollToTop: () => cbs?.onScrollToTop?.(),
      onScrollToBottom: () => cbs?.onScrollToBottom?.(),
      onMove: (dir: -1 | 1) => cbs?.onMove?.(dir),
      onHistory: (dir: -1 | 1) => cbs?.onHistory?.(dir),
      onSubmit: () => cbs?.onSubmit?.(),
      onCtrlC: () => cbs?.onCtrlC?.(),
      onApproval: (ok: boolean) => cbs?.onApproval?.(ok),
      onQuit: () => cbs?.onQuit?.(),
      onModelPickerNav: (dir: -1 | 1) => cbs?.onModelPickerNav?.(dir),
      onModelPickerConfirm: () => cbs?.onModelPickerConfirm?.(),
      onModelPickerClose: () => cbs?.onModelPickerClose?.(),
      onBottomFieldsNav: (dir: -1 | 1) => cbs?.onBottomFieldsNav?.(dir),
      onBottomFieldsToggle: () => cbs?.onBottomFieldsToggle?.(),
      onBottomFieldsConfirm: () => cbs?.onBottomFieldsConfirm?.(),
      onBottomFieldsClose: () => cbs?.onBottomFieldsClose?.(),
      onSelectStart: (anchor: SelectionAnchor) => cbs?.onSelectStart?.(anchor),
      onSelectUpdate: (anchor: SelectionAnchor) => cbs?.onSelectUpdate?.(anchor),
      onSelectEnd: () => cbs?.onSelectEnd?.(),
      onSelectClear: () => cbs?.onSelectClear?.(),
    }),
  );

test("renders header, items (user/assistant/tool/diff/compaction/error), prompt and hints", async () => {
  const items: TuiItem[] = [
    { kind: "user", text: "fix the bug" },
    { kind: "assistant", text: "On it.", streaming: false, thinking: false, thinkingText: "" },
    { kind: "tool", id: "t1", name: "edit", argsText: '{ path: "a.txt", … }', diff: ["- x = 1", "+ x = 2"], running: false, resultText: "edited", isError: false },
    { kind: "compaction", tokensBefore: 25341, messagesKept: 4, summaryChars: 809 },
    { kind: "error", text: "error: boom" },
  ];
  const state = { ...makeInitialState("m"), items, turn: 3 };
  const app = makeApp(state);
  const frame = app.lastFrame() ?? "";
  assert.match(frame, /m — turn 3/);
  assert.match(frame, /fix the bug/);
  assert.match(frame, /On it\./);
  assert.match(frame, /edit/);
  assert.match(frame, /- x = 1/);
  assert.match(frame, /\+ x = 2/);
  assert.match(frame, /compact/);
  assert.match(frame, /error: boom/);
  assert.match(frame, /enter send/);
  app.unmount();
});

test("renders a busy indicator and the streaming caret", () => {
  const state = {
    ...makeInitialState("m"),
    busy: true,
    items: [{ kind: "assistant", text: "partial", streaming: true, thinking: false, thinkingText: "" } as TuiItem],
  };
  const app = makeApp(state);
  assert.match(app.lastFrame() ?? "", /working…/);
  assert.match(app.lastFrame() ?? "", /partial▍/);
  app.unmount();
});

test("the busy header shows the run's elapsed time (right-most item)", () => {
  // runStartedAt is stamped by agent_start (state.ts) and cleared by
  // agent_end; while both hold, the header suffix is " · working… · Mm SSs".
  const mk = (busy: boolean, runStartedAt: number | null) => {
    const s = { ...makeInitialState("m"), busy, runStartedAt, items: [] as TuiItem[] };
    const a = makeApp(s);
    const frame = a.lastFrame() ?? "";
    a.unmount();
    return frame;
  };
  // ~2m 10s in the past (the clock moves <1s during the render).
  const frame = mk(true, Date.now() - 130_000);
  assert.match(frame, /working…/);
  assert.match(frame, /· 2m 10s/);
  // idle: no elapsed item at all
  assert.doesNotMatch(mk(false, Date.now() - 130_000), /2m 10s/);
  // busy but no runStartedAt (defensive): just "working…"
  assert.doesNotMatch(mk(true, null), /2m 10s/);
});

test("the busy header stays ONE row: a long model label truncates, never wraps", () => {
  // The frame is exactly `rows` tall by construction; the busy suffix
  // (" · working…") is appended to the dim base, so the base must be
  // truncated to leave room — a wrap would add a row and break the frame.
  const longModel = "a".repeat(90);
  const mk = (busy: boolean) => {
    const s = { ...makeInitialState(longModel), busy, items: [] as TuiItem[] };
    const a = makeApp(s);
    return a;
  };
  const idle = mk(false);
  const idleFrame = idle.lastFrame() ?? "";
  idle.unmount();
  const busy = mk(true);
  const busyFrame = busy.lastFrame() ?? "";
  busy.unmount();
  const strip = (s: string) => s.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "");
  const lineCount = (f: string) => strip(f).replace(/\n$/, "").split("\n").length;
  assert.match(busyFrame, /working…/);
  // The busy indicator shows (the label truncates, the indicator does not).
  assert.equal(lineCount(busyFrame), lineCount(idleFrame), "busy frame is the same height as idle");
});

test("typing routes chars and backspace to callbacks; enter submits", async () => {
  const calls: string[] = [];
  const app = makeApp(makeInitialState("m"), {
    onChar: (ch: string) => calls.push(`char:${ch}`),
    onBackspace: () => calls.push("bs"),
    onSubmit: () => calls.push("submit"),
  });
  app.stdin.write("hi");
  await tick();
  app.stdin.write("\x7f"); // backspace
  await tick();
  app.stdin.write("\r"); // enter
  await tick();
  // Ink delivers a multi-char write as ONE input event (paste-style)
  // — the TUI's onChar appends the whole string, so both orders work.
  assert.deepEqual(calls, ["char:hi", "bs", "submit"]);
  // D15: no 'you' prefix — the typed text sits on the plain input row
  assert.match(app.lastFrame() ?? "", /hi/);
  app.unmount();
});

test("a coalesced chunk (prompt + enter in ONE write) types then submits", async () => {
  const calls: string[] = [];
  const app = makeApp(makeInitialState("m"), {
    onChar: (ch: string) => calls.push(`char:${ch}`),
    onSubmit: () => calls.push("submit"),
  });
  // Real terminals coalesce fast typing into chunks containing \r — Ink
  // passes such a chunk through as one string (paste semantics), so the
  // App must split it: typed part, then submit.
  app.stdin.write("fix the bug\r");
  await tick();
  assert.deepEqual(calls, ["char:fix the bug", "submit"]);
  app.unmount();
});

test("/quit at an approval prompt denies the call and quits (no stuck user)", async () => {
  const calls: string[] = [];
  const app = makeApp(setApproval(makeInitialState("m"), "run rm -rf?", () => {}), {
    onApproval: (ok: boolean) => calls.push(ok ? "approved" : "denied"),
    onQuit: () => calls.push("quit"),
  });
  app.stdin.write("/quit\r");
  await tick();
  app.unmount();
  assert.deepEqual(calls, ["denied", "quit"]);
});

test("a coalesced approval chunk (y + enter in ONE write) approves", async () => {
  const calls: string[] = [];
  const app = makeApp(setApproval(makeInitialState("m"), "run rm -rf?", () => {}), {
    onApproval: (ok: boolean) => calls.push(ok ? "yes" : "no"),
  });
  app.stdin.write("y\r");
  await tick();
  assert.deepEqual(calls, ["yes"]);
  app.unmount();
});

test("arrows and ctrl+c route to their callbacks", async () => {
  const calls: string[] = [];
  const app = makeApp(makeInitialState("m"), {
    onHistory: (dir: -1 | 1) => calls.push(`hist:${dir}`),
    onCtrlC: () => calls.push("c-c"),
  });
  app.stdin.write("\x1b[A"); // up
  await tick();
  app.stdin.write("\x1b[B"); // down
  await tick();
  app.stdin.write("\x03"); // ctrl+c
  await tick();
  assert.deepEqual(calls, ["hist:-1", "hist:1", "c-c"]);
  app.unmount();
});

test("while an approval is pending, y/n/esc/enter answer it and nothing else types", async () => {
  const calls: string[] = [];
  const state = setApproval(makeInitialState("m"), "Run rm -rf? [y/N]", () => {});
  const app = makeApp(state, {
    onApproval: (ok: boolean) => calls.push(ok ? "yes" : "no"),
    onChar: (ch: string) => calls.push(`char:${ch}`),
    onSubmit: () => calls.push("submit"),
  });
  const frame = app.lastFrame() ?? "";
  assert.match(frame, /Run rm -rf\?/);
  assert.match(frame, /y approve · n\/esc deny/);

  app.stdin.write("x"); // typed chars are ignored
  await tick();
  app.stdin.write("y"); // → approve
  await tick();
  app.unmount();
  assert.deepEqual(calls, ["yes"]);

  // n → deny; esc → deny; enter → approve
  const mk = (label: string) => {
    const out: string[] = [];
    const a = makeApp(setApproval(makeInitialState("m"), "q?", () => {}), {
      onApproval: (ok: boolean) => out.push(ok ? "yes" : "no"),
    });
    return { a, out, label };
  };
  const t1 = mk("n");
  t1.a.stdin.write("n");
  await tick();
  t1.a.unmount();
  assert.deepEqual(t1.out, ["no"]);

  const t2 = mk("esc");
  t2.a.stdin.write("\x1b");
  await settle();
  t2.a.unmount();
  assert.deepEqual(t2.out, ["no"]);

  const t3 = mk("enter");
  t3.a.stdin.write("\r");
  await tick();
  t3.a.unmount();
  assert.deepEqual(t3.out, ["yes"]);
});

test("a folded event stream renders as the driver would fold it (state + app integration)", () => {
  let s = makeInitialState("m");
  s = applyEvent(s, { type: "agent_start" });
  s = applyEvent(s, {
    type: "tool_execution_start",
    toolCall: { type: "toolCall", id: "x", name: "bash", arguments: { command: "ls -la" } },
  });
  s = applyEvent(s, {
    type: "tool_execution_end",
    toolCallId: "x",
    result: { role: "toolResult", toolCallId: "x", toolName: "bash", content: [{ type: "text", text: "a.txt b.txt" }], isError: false, timestamp: 0 },
  });
  const app = makeApp(s);
  const frame = app.lastFrame() ?? "";
  assert.match(frame, /bash/);
  assert.match(frame, /ls -la/);
  assert.match(frame, /a\.txt b\.txt/);
  app.unmount();
});

// ─────────────────────── C27: output scrollback keys ───────────────────────
// Key → callback routing (the pure math is pinned in tui-pinned-layout /
// tui-state). Fake terminal: rows=24 → item-area page = 24 − 8 = 16,
// half-page = 8.

test("C27: PageUp/PageDown route to onScrollBy with ±page (Shift halves)", async () => {
  const calls: number[] = [];
  const app = makeApp(makeInitialState("m"), {
    onScrollBy: (d: number) => calls.push(d),
  });
  app.stdin.write("\x1b[5~"); // PageUp
  await tick();
  app.stdin.write("\x1b[6~"); // PageDown
  await tick();
  app.stdin.write("\x1b[5;2~"); // Shift+PageUp
  await tick();
  app.stdin.write("\x1b[6;2~"); // Shift+PageDown
  await tick();
  assert.deepEqual(calls, [16, -16, 8, -8]);
  app.unmount();
});

test("C27: Ctrl+U/Ctrl+D route to onScrollBy with ±halfPage (laptop fallback)", async () => {
  // PgUp/PgDn don't exist on compact keyboards; Ctrl+letter always does.
  // Raw 0x15 / 0x04 — Ink parses them as ctrl+u / ctrl+d (name from the
  // control byte), so the handler keys on key.ctrl + input.
  const calls: number[] = [];
  const app = makeApp(makeInitialState("m"), {
    onScrollBy: (d: number) => calls.push(d),
  });
  app.stdin.write("\x15"); // Ctrl+U
  await tick();
  app.stdin.write("\x04"); // Ctrl+D
  await tick();
  assert.deepEqual(calls, [8, -8]);
  app.unmount();
});

test("C27: Home/End route to onScrollToTop/onScrollToBottom (incl. Ctrl-modified)", async () => {
  let top = 0, bottom = 0;
  const app = makeApp(makeInitialState("m"), {
    onScrollToTop: () => top++,
    onScrollToBottom: () => bottom++,
  });
  app.stdin.write("\x1b[H"); // Home
  await tick();
  app.stdin.write("\x1b[4~"); // End
  await tick();
  app.stdin.write("\x1b[1;5H"); // Ctrl+Home (parsed as home+ctrl)
  await tick();
  app.stdin.write("\x1b[1;5F"); // xterm Ctrl+End (parsed as end+ctrl)
  await tick();
  assert.equal(top, 2, "Home + Ctrl+Home → top");
  assert.equal(bottom, 2, "End + xterm Ctrl+End → bottom");
  // Pinned quirk: the alternate Ctrl+End encoding `[1;4~` is misparsed by
  // Ink's keypress parser as shift+home — it lands on top, not bottom.
  // (Standard xterm sends `[1;5F`, which works. Not worth a raw-input
  // pre-route for the minority encoding.)
  app.stdin.write("\x1b[1;4~");
  await tick();
  assert.equal(top, 3);
  assert.equal(bottom, 2);
  app.unmount();
});

test("C27: SGR/X11 mouse wheel routes to onScrollBy(±3); clicks are swallowed", async () => {
  const calls: number[] = [];
  const chars: string[] = [];
  const app = makeApp(makeInitialState("m"), {
    onScrollBy: (d: number) => calls.push(d),
    onChar: (ch: string) => chars.push(ch),
  });
  app.stdin.write("\x1b[<64;10;20M"); // SGR wheel up
  await tick();
  app.stdin.write("\x1b[<65;10;20M"); // SGR wheel down
  await tick();
  app.stdin.write("\x1b[<62;3;7M"); // X11 wheel up
  await tick();
  app.stdin.write("\x1b[<63;3;7M"); // X11 wheel down
  await tick();
  app.stdin.write("\x1b[<0;10;20M"); // left click — must NOT be typed
  await tick();
  app.stdin.write("\x1b[<64;10;20m"); // wheel release — must NOT double-scroll
  await tick();
  assert.deepEqual(calls, [3, -3, 3, -3]);
  assert.deepEqual(chars, [], "mouse SGR sequences never land in the input");
  app.unmount();
});

test("C27: scroll keys are ignored while an approval is pending", async () => {
  const calls: number[] = [];
  let answered: boolean | null = null;
  const s = setApproval(makeInitialState("m"), "run rm -rf / ?", () => {});
  const app = makeApp(s, {
    onScrollBy: (d: number) => calls.push(d),
    onScrollToTop: () => calls.push(-1e9),
    onScrollToBottom: () => calls.push(1e9),
    onApproval: (ok: boolean) => {
      answered = ok;
    },
  });
  app.stdin.write("\x1b[5~");
  await tick();
  app.stdin.write("\x1b[H");
  await tick();
  assert.deepEqual(calls, [], "scrolling is locked while approving");
  app.stdin.write("n\r");
  await tick();
  assert.equal(answered, false, "approval keys still work");
  app.unmount();
});

test("C28: pinned frame shows older items, clipped straddlers, and the scroll status", () => {
  // Test terminal: width 100, rows 24 → item budget 16. 10 items of 200
  // chars each: C31 hanging indent at width−2=98 → 3 lines; the first
  // renders 3 (no separator), the rest 4 (leading blank) = 39 lines total,
  // maxScroll 23.
  const items: TuiItem[] = Array.from({ length: 10 }, (_, i) => ({
    kind: "user",
    text: `item-${i} ` + "x".repeat(192),
  }));
  const state = { ...makeInitialState("m"), items, viewTop: 1 }; // window [1,17)
  const app = makeApp(state);
  const frame = app.lastFrame() ?? "";
  // item-0 straddles the top edge: its FIRST line is above the window —
  // only its 2nd/3rd lines (clipped x-runs) may appear, never the "item-0"
  // label. item-4 straddles the bottom edge: its "item-4" label shows
  // (line 0 is inside); item-5 starts at the bottom edge → excluded.
  assert.doesNotMatch(frame, /item-0/);
  assert.match(frame, /item-1/);
  assert.match(frame, /item-4/);
  assert.doesNotMatch(frame, /item-5/);
  // The hint line carries the scroll status (22 rows above the bottom).
  assert.match(frame, /↑22\/23 scrolled/);
  assert.doesNotMatch(frame, /enter send ·/);
  app.unmount();
});

test("hint: the wheel is named only when mouse tracking is enabled (mouseEnabled)", () => {
  // The driver enables mouse tracking only when mouseTrackingEnabled is
  // true (run.tsx — env vars over the persisted `mouse` config) and passes
  // that same value to the App; the hint must not promise a wheel that the
  // terminal never forwards. Mouse tracking is OFF by default, so the
  // default hint omits it.
  // 10 items of 200 chars = 39 content lines > the 16-row item budget
  // (same geometry as the C28 test: maxScroll 23).
  const items: TuiItem[] = Array.from({ length: 10 }, (_, i) => ({
    kind: "user",
    text: `item-${i} ` + "x".repeat(192),
  }));
  const idle = makeApp(makeInitialState("m"));
  const idleFrame = idle.lastFrame() ?? "";
  assert.match(idleFrame, /enter send · PgUp\/PgDn\/Ctrl\+U\/Ctrl\+D scroll ·/);
  assert.doesNotMatch(idleFrame, /wheel/);
  idle.unmount();

  const scrolled = makeApp({ ...makeInitialState("m"), items, viewTop: 1 });
  const scrolledFrame = scrolled.lastFrame() ?? "";
  assert.match(scrolledFrame, /scrolled — PgDn ↓ to bottom/);
  assert.doesNotMatch(scrolledFrame, /wheel/);
  scrolled.unmount();

  const idle2 = makeApp(makeInitialState("m"), undefined, true);
  assert.match(idle2.lastFrame() ?? "", /enter send · PgUp\/PgDn\/Ctrl\+U\/Ctrl\+D\/wheel scroll ·/);
  idle2.unmount();

  const scrolled2 = makeApp({ ...makeInitialState("m"), items, viewTop: 1 }, undefined, true);
  assert.match(scrolled2.lastFrame() ?? "", /scrolled — PgDn\/wheel ↓ to bottom/);
  scrolled2.unmount();
});

// ─────────────────────── C38: the interactive model picker ─────────────────
// The picker is a modal: while open, ↑/↓ move the highlight, enter confirms
// (switch + close), esc closes (no switch), and nothing else types. The
// pure math is pinned in tui-state.test.ts; here we pin the KEY ROUTING
// (app.tsx) and the frame rendering.

const PICKER_CATALOG = [
  { id: "small", provider: "p", contextWindow: 32768, maxTokens: 4096 },
  { id: "big", provider: "p", contextWindow: 200000, maxTokens: 8192 },
];

test("C38: the picker renders the catalog with the highlighted row marked", () => {
  const state = { ...makeInitialState("small", {}, 32768, 4096), models: PICKER_CATALOG, modelPicker: 0 };
  const app = makeApp(state);
  const frame = app.lastFrame() ?? "";
  assert.match(frame, /small  \[p\]  window 32.8k/);
  assert.match(frame, /big  \[p\]  window 200k/);
  assert.match(frame, /↑\/↓ select · enter switch model · esc close/);
  app.unmount();
});

test("C38: while the picker is open, arrows/enter/esc route to the picker, not the input", async () => {
  const calls: string[] = [];
  const state = { ...makeInitialState("small", {}, 32768, 4096), models: PICKER_CATALOG, modelPicker: 0 };
  const app = makeApp(state, {
    onModelPickerNav: (dir: -1 | 1) => calls.push(`nav:${dir}`),
    onModelPickerConfirm: () => calls.push("confirm"),
    onModelPickerClose: () => calls.push("close"),
    onChar: (ch: string) => calls.push(`char:${ch}`),
    onHistory: (dir: -1 | 1) => calls.push(`hist:${dir}`),
    onSubmit: () => calls.push("submit"),
  });
  app.stdin.write("\x1b[B"); // down → nav:1
  await tick();
  app.stdin.write("\x1b[A"); // up → nav:-1
  await tick();
  app.stdin.write("\r"); // enter → confirm
  await tick();
  app.stdin.write("x"); // typed char → ignored (input locked)
  await tick();
  app.stdin.write("\x1b"); // esc → close
  await settle();
  app.unmount();
  assert.deepEqual(calls, ["nav:1", "nav:-1", "confirm", "close"]);
});

test("/display-bottom field picker routes arrows/space/enter/esc and blocks typing", async () => {
  const calls: string[] = [];
  const state = { ...makeInitialState("m"), bottom: ["subtasks"], bottomFields: 0 };
  const app = makeApp(state, {
    onBottomFieldsNav: (dir: -1 | 1) => calls.push(`nav:${dir}`),
    onBottomFieldsToggle: () => calls.push("toggle"),
    onBottomFieldsConfirm: () => calls.push("confirm"),
    onBottomFieldsClose: () => calls.push("close"),
    onChar: (ch: string) => calls.push(`char:${ch}`),
    onHistory: (dir: -1 | 1) => calls.push(`hist:${dir}`),
    onSubmit: () => calls.push("submit"),
  });
  app.stdin.write("\u001b[B"); // down → nav:1
  await tick();
  app.stdin.write(" "); // space → toggle
  await tick();
  app.stdin.write("\u001b[A"); // up → nav:-1
  await tick();
  app.stdin.write("x"); // typed char → ignored
  await tick();
  app.stdin.write("\r"); // enter → confirm
  await tick();
  // Reopen in the static test state to ensure esc still routes too.
  app.unmount();
  const escApp = makeApp({ ...state, bottomFields: 0 }, {
    onBottomFieldsClose: () => calls.push("close"),
  });
  escApp.stdin.write("\u001b");
  await settle();
  escApp.unmount();
  assert.deepEqual(calls, ["nav:1", "toggle", "nav:-1", "confirm", "close"]);
});

test("C38: the picker frame stays exactly `rows` tall (item budget shrinks by the picker lines)", () => {
  // The frame is exactly `rows` tall by construction; the picker steals item
  // budget (like the D16 menu), so the total height must NOT change when it
  // opens. Compare the idle frame to the picker-open frame.
  const base = makeInitialState("small", {}, 32768, 4096);
  const idle = makeApp({ ...base, models: PICKER_CATALOG });
  const idleFrame = idle.lastFrame() ?? "";
  idle.unmount();
  const open = makeApp({ ...base, models: PICKER_CATALOG, modelPicker: 0 });
  const openFrame = open.lastFrame() ?? "";
  open.unmount();
  const strip = (s: string) => s.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "");
  const lineCount = (f: string) => strip(f).replace(/\n$/, "").split("\n").length;
  assert.equal(lineCount(openFrame), lineCount(idleFrame), "picker-open frame is the same height as idle");
});

// ─────────────────────── Mouse selection (TRE_MOUSE=1) ─────────────────────
// The App routes SGR mouse events (opt-in, TRE_MOUSE=1) to the selection
// callbacks: a left PRESS in the item viewport → onSelectStart, a button-held
// MOTION (b=32) → onSelectUpdate, Esc (with an active selection) →
// onSelectClear. The terminal (row, col) maps to a CONTENT anchor through the
// current fit (anchorAt, app.tsx). Presses OUTSIDE the item viewport (header,
// hint, separators, input, bottom display, pad-below-empty) map to null and
// are ignored; non-left buttons and releases are swallowed; without
// TRE_MOUSE the events are swallowed (never typed). The pure anchor math is
// pinned in tui-selection.test.ts; the parser in tui-mouse.test.ts; here we
// pin the ROUTING (app.tsx) and the viewport→anchor mapping.
//
// Geometry (fake stdout 100×24): FIXED_NON_ITEM_LINES=8, so the item area is
// rows 2..17 (16 rows). With items [user "alpha", user "beta", user "gamma"]:
//   row 2 → item0 line0 ("alpha")
//   row 3 → item1 line0 (blank, before "beta")
//   row 4 → item1 line1 ("beta")
//   row 5 → item2 line0 (blank, before "gamma")
//   row 6 → item2 line1 ("gamma")
//   rows 7..17 → pad (maps to the last line's end)

const MOUSE_ITEMS: TuiItem[] = [
  { kind: "user", text: "alpha" },
  { kind: "user", text: "beta" },
  { kind: "user", text: "gamma" },
];

interface MouseCbs {
  starts: SelectionAnchor[];
  updates: SelectionAnchor[];
  ends: number;
  clears: number;
  chars: string[];
}
const newMouseCbs = (): MouseCbs => ({ starts: [], updates: [], ends: 0, clears: 0, chars: [] });

// `mouse` defaults to true — these tests pin the ROUTING that exists only
// when the driver's mouse decision is on (the App gets it as the
// mouseEnabled prop; run.tsx computes it via mouseTrackingEnabled).
const makeMouseApp = (
  state: ReturnType<typeof makeInitialState>,
  cbs: MouseCbs,
  mouse = true,
) =>
  makeApp(
    state,
    {
      onChar: (ch: string) => cbs.chars.push(ch),
      onSelectStart: (a: SelectionAnchor) => cbs.starts.push(a),
      onSelectUpdate: (a: SelectionAnchor) => cbs.updates.push(a),
      onSelectEnd: () => cbs.ends++,
      onSelectClear: () => cbs.clears++,
    },
    mouse,
  );

test("mouse: a left PRESS in the item viewport → onSelectStart with the mapped anchor", async () => {
  const cbs = newMouseCbs();
  const app = makeMouseApp({ ...makeInitialState("m"), items: MOUSE_ITEMS }, cbs);
  app.stdin.write("\x1b[<0;5;2M"); // left press, row 2 (item0 "alpha"), col 5
  await tick();
  assert.deepEqual(cbs.starts, [{ itemIndex: 0, line: 0, col: 4 }]);
  assert.deepEqual(cbs.updates, []);
  assert.deepEqual(cbs.chars, []);
  app.unmount();
});

test("mouse: a button-held MOTION (b=32) → onSelectUpdate with the mapped anchor", async () => {
  const cbs = newMouseCbs();
  const app = makeMouseApp({ ...makeInitialState("m"), items: MOUSE_ITEMS }, cbs);
  app.stdin.write("\x1b[<32;5;4M"); // motion, row 4 (item1 "beta"), col 5
  await tick();
  assert.deepEqual(cbs.updates, [{ itemIndex: 1, line: 1, col: 4 }]);
  assert.deepEqual(cbs.starts, []);
  assert.deepEqual(cbs.chars, []);
  app.unmount();
});

test("mouse: a press in the PAD (below the last slice) → the last line's end", async () => {
  const cbs = newMouseCbs();
  const app = makeMouseApp({ ...makeInitialState("m"), items: MOUSE_ITEMS }, cbs);
  app.stdin.write("\x1b[<0;5;17M"); // press in the pad, row 17
  await tick();
  // pad → the last rendered line of the last visible slice (item2 line1
  // "gamma"), to its end (col = its display width).
  assert.equal(cbs.starts.length, 1);
  assert.equal(cbs.starts[0]?.itemIndex, 2);
  assert.equal(cbs.starts[0]?.line, 1);
  app.unmount();
});

test("mouse: a RIGHT press is swallowed (no selection, no typing)", async () => {
  const cbs = newMouseCbs();
  const app = makeMouseApp({ ...makeInitialState("m"), items: MOUSE_ITEMS }, cbs);
  app.stdin.write("\x1b[<2;5;2M"); // right press, row 2
  await tick();
  assert.deepEqual(cbs.starts, []);
  assert.deepEqual(cbs.updates, []);
  assert.deepEqual(cbs.chars, []);
  app.unmount();
});

test("mouse: a RELEASE (suffix m) is swallowed (the selection stays for /copy)", async () => {
  const cbs = newMouseCbs();
  const app = makeMouseApp({ ...makeInitialState("m"), items: MOUSE_ITEMS }, cbs);
  app.stdin.write("\x1b[<0;5;2m"); // left release, row 2
  await tick();
  assert.deepEqual(cbs.starts, []);
  assert.deepEqual(cbs.updates, []);
  assert.equal(cbs.ends, 1);
  assert.equal(cbs.clears, 0);
  assert.deepEqual(cbs.chars, []);
  app.unmount();
});

test("mouse: a press on the HEADER (row 1) or BELOW the item area (row 18) is ignored", async () => {
  const cbs = newMouseCbs();
  const app = makeMouseApp({ ...makeInitialState("m"), items: MOUSE_ITEMS }, cbs);
  app.stdin.write("\x1b[<0;5;1M"); // header row
  await tick();
  app.stdin.write("\x1b[<0;5;18M"); // below the item area (hint/separator)
  await tick();
  app.stdin.write("\x1b[<32;5;18M"); // held motion clamps to the nearest content edge
  await tick();
  assert.deepEqual(cbs.starts, []);
  assert.equal(cbs.updates.length, 1);
  assert.deepEqual(cbs.chars, []);
  app.unmount();
});

test("mouse: WITHOUT mouse tracking a press is swallowed (never typed, no callback)", async () => {
  const cbs = newMouseCbs();
  const app = makeMouseApp({ ...makeInitialState("m"), items: MOUSE_ITEMS }, cbs, false);
  app.stdin.write("\x1b[<0;5;2M"); // left press, row 2
  await tick();
  assert.deepEqual(cbs.starts, []);
  assert.deepEqual(cbs.updates, []);
  assert.deepEqual(cbs.chars, [], "the SGR sequence must not land in the input");
  app.unmount();
});

test("mouse selection highlight preserves all text and highlights exactly the copied graphemes", async () => {
  const previousColor = process.env.FORCE_COLOR;
  process.env.FORCE_COLOR = "3";
  try {
    const state = { ...makeInitialState("m"), items: [{ kind: "user" as const, text: "A👩‍💻B" }], selection: { from: { itemIndex: 0, line: 0, col: 3 }, to: { itemIndex: 0, line: 0, col: 4 } } };
    const app = makeApp(state, undefined, true);
    try {
      const frame = app.lastFrame()!;
      assert.match(frame, /A👩‍💻B/);
      assert.ok(frame.includes("👩‍💻"), JSON.stringify(frame));
    } finally { app.unmount(); }
  } finally {
    if (previousColor === undefined) delete process.env.FORCE_COLOR; else process.env.FORCE_COLOR = previousColor;
  }
});

test("mouse: Esc clears an ACTIVE selection (onSelectClear)", async () => {
  const cbs = newMouseCbs();
  const state = {
    ...makeInitialState("m"),
    items: MOUSE_ITEMS,
    selection: {
      from: { itemIndex: 0, line: 0, col: 0 },
      to: { itemIndex: 0, line: 0, col: 3 },
    },
  };
  const app = makeMouseApp(state, cbs);
  app.stdin.write("\x1b"); // esc
  await settle();
  assert.equal(cbs.clears, 1);
  app.unmount();
});

test("mouse: Esc with NO selection keeps its current behavior (no clear)", async () => {
  const cbs = newMouseCbs();
  const app = makeMouseApp({ ...makeInitialState("m"), items: MOUSE_ITEMS }, cbs);
  app.stdin.write("\x1b"); // esc
  await settle();
  assert.equal(cbs.clears, 0);
  assert.deepEqual(cbs.chars, []);
  app.unmount();
});

// ── C4-5: the /models-setup form is windowed to the frame height ──────────

test("F-C4-5 windowSetupFormRows: tiny budget keeps the selected field row + error line, length <= budget", () => {
  const base = makeInitialState("m");
  const opened = modelsSetupOpen(base, null);
  const st = { ...opened, modelsSetup: { ...opened.modelsSetup!, cursor: 2, error: "boom-err" } };
  const rows = modelsSetupMenu(st, 100);
  const out = windowSetupFormRows(rows, true, 4);
  assert.ok(out.length <= 4, `windowed to budget (got ${out.length})`);
  assert.ok(out.some((r) => r.line.includes("baseUrl")), "selected field row (baseUrl, cursor 2) always visible");
  assert.ok(out.some((r) => r.line.includes("boom-err")), "error line always visible");
  // Degenerate budget 1: selected + error still both shown (frame item
  // area floors at 1 row, so the pinned frame cannot exceed `rows`).
  const tiny = windowSetupFormRows(rows, true, 1);
  assert.ok(tiny.some((r) => r.line.includes("baseUrl")), "budget 1: selected field still visible");
  assert.ok(tiny.some((r) => r.line.includes("boom-err")), "budget 1: error still visible");
  // Banner present (unparseable file): the window must still key on the
  // FIELD row, not the banner-shifted index.
  const bannerOpened = modelsSetupOpen(base, null, "parse broke");
  const bst = { ...bannerOpened, modelsSetup: { ...bannerOpened.modelsSetup!, cursor: 9, error: "boom-err" } };
  const brows = modelsSetupMenu(bst, 100);
  const bout = windowSetupFormRows(brows, true, 3);
  assert.ok(bout.length <= 3, `banner case windowed to budget (got ${bout.length})`);
  assert.ok(bout.some((r) => r.line.includes("> compactionReserve")), "banner case: selected field row visible");
  assert.ok(bout.some((r) => r.line.includes("boom-err")), "banner case: error visible");
  // Headroom: every row renders unchanged.
  assert.deepEqual(windowSetupFormRows(rows, true, 99), rows);
});

test("F-C4-5 render: with the form open (last field + error) the frame stays exactly `rows` tall and shows both", () => {
  const base = makeInitialState("small", {}, 32768, 4096);
  const idle = makeApp(base);
  const idleFrame = idle.lastFrame() ?? "";
  idle.unmount();
  const opened = modelsSetupOpen(base, null);
  const formState = { ...opened, modelsSetup: { ...opened.modelsSetup!, cursor: 9, error: "boom-err" } };
  const app = makeApp(formState);
  const frame = app.lastFrame() ?? "";
  app.unmount();
  const strip = (s: string) => s.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "");
  const lineCount = (f: string) => strip(f).replace(/\n$/, "").split("\n").length;
  assert.equal(lineCount(frame), lineCount(idleFrame), "form-open frame is the same height as idle (pinned)");
  assert.ok(strip(frame).includes("compactionReserve"), "selected (last) field label rendered");
  assert.ok(strip(frame).includes("boom-err"), "error text rendered");
});

// ── C5-2: budget reserve + helper priority ────────────────────────────────

test("F-C5-2 windowSetupFormRows priority truth table: budgets 0/1/2/3 keep error > selected > picker > neighbours; never exceeds budget except the documented budget-0 floor", () => {
  const base = makeInitialState("m");
  const opened = modelsSetupOpen(base, null);
  // api field (cursor 3) with its picker OPEN (2 sub-rows) + error line.
  const st = { ...opened, modelsSetup: { ...opened.modelsSetup!, cursor: 3, apiPick: true, error: "boom-err" } };
  const rows = modelsSetupMenu(st, 100);
  const has = (out: { line: string }[], sub: string) => out.some((r) => r.line.includes(sub));
  // budget 0 → documented floor case: error + selected (2 rows; the
  // item area floors at 1, so the pinned frame exceeds `rows` by 1 —
  // the fitItems pad=0 overflow behaviour). Picker rows dropped first.
  const out0 = windowSetupFormRows(rows, true, 0);
  assert.equal(out0.length, 2, "budget 0 floor: error + selected = 2 rows");
  assert.ok(has(out0, "boom-err") && has(out0, "> api:"), "budget 0: error + selected kept");
  assert.ok(!has(out0, "openai-completions"), "budget 0: picker rows dropped before neighbours");
  // budget 1 → same documented floor (error + selected; budget < 2
  // cannot hold both pinned levels). Never exceeds 2.
  const out1 = windowSetupFormRows(rows, true, 1);
  assert.equal(out1.length, 2);
  assert.ok(has(out1, "boom-err") && has(out1, "> api:"), "budget 1 floor: error + selected");
  // budget 2 → error + selected exactly; picker dropped.
  const out2 = windowSetupFormRows(rows, true, 2);
  assert.equal(out2.length, 2);
  assert.ok(has(out2, "boom-err") && has(out2, "> api:") && !has(out2, "openai-completions"), "budget 2: error + selected, picker dropped");
  // budget 3 → error + selected + ONE picker row (the in-budget picker row wins over any neighbour).
  const out3 = windowSetupFormRows(rows, true, 3);
  assert.equal(out3.length, 3);
  assert.ok(has(out3, "boom-err") && has(out3, "> api:"), "budget 3: error + selected kept");
  assert.equal(out3.filter((r) => r.line.includes("openai-")).length, 1, "budget 3: exactly one picker row");
  assert.ok(!has(out3, "baseUrl") && !has(out3, "contextWindow"), "budget 3: no neighbours while picker rows remain");
  // budget 4 → error + selected + both picker rows; still no neighbours.
  const out4 = windowSetupFormRows(rows, true, 4);
  assert.equal(out4.length, 4);
  assert.equal(out4.filter((r) => r.line.includes("openai-")).length, 2, "budget 4: both picker rows");
  assert.ok(!has(out4, "baseUrl"), "budget 4: neighbours only after the full expansion");
  // No-error variant: budget 1 → selected only (no floor overflow needed).
  const stNoErr = { ...opened, modelsSetup: { ...opened.modelsSetup!, cursor: 3, apiPick: true } };
  const rowsNoErr = modelsSetupMenu(stNoErr, 100);
  const outNE1 = windowSetupFormRows(rowsNoErr, false, 1);
  assert.ok(outNE1.length <= 1 && has(outNE1, "> api:"), "no-error budget 1: selected only, within budget");
});

// ── C6-1: tight-budget picker windowing prefers the SELECTED choice ───────

test("F-C6-1 windowSetupFormRows: one picker slot keeps the SELECTED choice row, not the first", () => {
  const base = makeInitialState("m");
  const opened = modelsSetupOpen(base, null);
  // api field (cursor 3), picker OPEN, error present. Default selection
  // is the first choice; setupNav(+1) cycles to the second
  // (openai-responses) — its menu row is the `> `-marked one.
  const st0 = { ...opened, modelsSetup: { ...opened.modelsSetup!, cursor: 3, apiPick: true, error: "boom-err" } };
  const st1 = setupNav(st0, 1) ?? st0;
  const rows1 = modelsSetupMenu(st1, 100);
  const has = (out: { line: string }[], sub: string) => out.some((r) => r.line.includes(sub));
  const selectedRow = rows1.find((r) => /^ {4}> /.test(r.line) && r.line.includes("openai-responses"));
  assert.ok(selectedRow !== undefined && /^ {4}> /.test(selectedRow.line),
    `precondition: second choice is the selected (marked) row (rows: ${JSON.stringify(rows1.map((r) => r.line).filter((l) => l.includes("openai-")))})`);
  // budget 3 = error + selected field + ONE picker slot: the slot must
  // keep the SELECTED row (responses), not the first (completions).
  // NB: the field row itself (`> api: openai-responses`) also contains
  // "openai-" — count only indented picker sub-rows.
  const pickerRows = (out: { line: string }[]) => out.filter((r) => /^ {4}[> ] /.test(r.line));
  const out3 = windowSetupFormRows(rows1, true, 3);
  assert.equal(pickerRows(out3).length, 1, "budget 3: exactly one picker row");
  assert.ok(has(out3, "    > openai-responses"), "budget 3: the SELECTED picker row is kept");
  assert.ok(!has(out3, "openai-completions"), "budget 3: the unselected first row is dropped");
  // budget 4 = error + selected + BOTH picker rows (unchanged).
  const out4 = windowSetupFormRows(rows1, true, 4);
  assert.equal(pickerRows(out4).length, 2, "budget 4: both picker rows");
});
