/**
 * Telegram bridge for the TUI driver — a 15-second poller that turns
 * incoming bot messages into agent prompts and routes the agent's replies
 * back to the bot.
 *
 * The LLM endpoint is NOT involved in polling: a poll is one non-blocking
 * HTTPS GET to the Telegram Bot API (`getUpdates`, `timeout: 0`) via the
 * skill's stdlib-`python3` helper. The helper is resolved across the
 * canonical skill roots (`<cwd>/.tre/skills` then `~/.tre/agent/skills`) —
 * see `src/telegram/paths.ts` — so a deployment that installs it in the user
 * agent-skills dir still enables the poller (the 2026-10-02 fix). The LLM is
 * only spent when a real message arrives and a turn runs to answer it.
 * `python3` is the sandbox-safe network path (curl/git TLS is broken under
 * the kernel sandbox; node is not on the sandboxed PATH).
 *
 * The driver owns the timer; this module keeps the pure/async helpers so
 * the driver's lifecycle code stays readable.
 */
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  resolveTelegramHelper,
  telegramConfigPath,
  telegramStateDir,
  telegramAllowedChatIds,
  parseTelegramPollOutput,
} from "../telegram/paths.js";

const pExecFile = promisify(execFile);

/** Poll cadence: every 15 seconds while the TUI is open. */
export const TELEGRAM_POLL_MS = 15_000;
/**
 * Hard cap per helper call — a BACKSTOP above the helper's own worst case,
 * not the primary pacing (the 15s cadence is). The helper's HTTP read
 * timeout is 60s and a 429 makes it sleep the full `retry_after` before
 * retrying once, so the cap must clear `60 + 60 + margin` — a cap below
 * that (the old 15s) killed the helper on every slow response / rate limit
 * and surfaced as a bare `Command failed:` with no detail.
 */
export const TELEGRAM_TIMEOUT_MS = 135_000;

export interface TelegramBridge {
  /** True once the `~/.tre/telegram.json` config exists (setup done). */
  enabled: boolean;
  /**
   * One non-blocking poll. Returns the new messages as `[chatId, sender,
   * text]` tuples, or null when there are none. Throws on a helper failure
   * (the driver logs and retries on the next tick).
   */
  poll(): Promise<[string, string, string][] | null>;
  /**
   * Send `text` to the configured chat (chunked by the helper).
   * C3-8: `{ force: true }` bypasses the helper's duplicate guard
   * (identical content within the 600s cooldown is skipped) — used ONLY
   * by the degraded-session refusal reply, where every per-message
   * refusal must deliver even when its text repeats verbatim.
   */
  send(text: string, opts?: { force?: boolean }): Promise<void>;
}

/**
 * Build a bridge for the workspace `cwd`. `enabled` is false when the
 * machine-level config (`~/.tre/telegram.json`) is missing (setup not done)
 * — the driver then never starts the timer. The helper resolves its
 * config/state against `~/.tre` (machine-level, see src/telegram/paths.ts),
 * so the spawn's cwd does not affect the bot's paths. `home` is injectable
 * for tests; `timeoutMs` is the hard cap per helper call (default
 * `TELEGRAM_TIMEOUT_MS`; injectable for tests).
 */
export function makeTelegramBridge(
  cwd: string,
  home: string = homedir(),
  timeoutMs: number = TELEGRAM_TIMEOUT_MS,
): TelegramBridge {
  // Resolve the helper across the canonical skill roots (project then user
  // agent-skills) — see src/telegram/paths.ts. The config + state are
  // MACHINE-LEVEL (~/.tre) — a bot configured once works from any launch dir.
  const script = resolveTelegramHelper(cwd, home);
  const outDir = telegramStateDir(home);
  let sendSeq = 0;
  // M2 (cross-chat leak): the owner's chat id, from the machine-level config.
  // Messages from any OTHER chat are dropped at parse time — see
  // telegramAllowedChatIds in ./paths.ts.
  const allowedChats = telegramAllowedChatIds(home);
  const enabled =
    existsSync(telegramConfigPath(home)) && script !== null;
  const run = async (args: string[]): Promise<string> => {
    if (script === null) {
      throw new Error(
        "telegram: helper not found in any skill root " +
          "(<cwd>/.tre/skills or ~/.tre/agent/skills) — the bridge is disabled",
      );
    }
    let stdout = "";
    try {
      ({ stdout } = await pExecFile("python3", [script, ...args], {
        cwd,
        timeout: timeoutMs,
        maxBuffer: 1024 * 1024,
      }));
    } catch (err) {
      // Surface the helper's stderr (its die() messages, urllib tracebacks) —
      // without it a failure is an undiagnosable bare `Command failed:
      // python3 … poll`. Node's execFile error ALREADY embeds stderr for a
      // non-zero exit, so append only when it is absent (a timeout-kill has
      // none) — and name the kill when the cap fired.
      const e = err as Error & { stderr?: unknown; killed?: boolean };
      const detail = typeof e?.stderr === "string" ? e.stderr.trim() : "";
      let msg = e.message.trimEnd();
      let changed = msg !== e.message;
      if (detail.length > 0 && !msg.includes(detail)) {
        msg += `\n${detail.slice(0, 2000)}`;
        changed = true;
      }
      if (e.killed === true) {
        msg +=
          ` (helper killed at the ${Math.round(timeoutMs / 1000)}s cap — ` +
          "usually a slow Telegram response or a 429 retry_after sleep)";
        changed = true;
      }
      if (!changed) throw err;
      const wrapped = new Error(msg);
      wrapped.name = e.name;
      throw wrapped;
    }
    return stdout;
  };
  return {
    enabled,
    async poll() {
      const out = (await run(["poll"])).trim();
      if (out === "" || out.startsWith("telegram: no new messages")) return null;
      // M2: shared parse + chat allowlist (see ../telegram/paths.ts).
      const msgs = parseTelegramPollOutput(out, allowedChats);
      return msgs.length > 0 ? msgs : null;
    },
    async send(text: string, opts?: { force?: boolean }) {
      // Per-send EXCLUSIVE file (mirrors src/telegram/bridge.ts sendImpl,
      // the P18-C2 F6 fix the TUI path missed): a fresh
      // `wx` pid+seq+random name in the state dir, removed in finally.
      // The old shared out.txt let a concurrent sender (another bridge,
      // an escalation deliver, a manual send) overwrite the body between
      // write and the helper's read — A's helper would send B's body and
      // still exit 0. `wx` proves the name is fresh.
      mkdirSync(outDir, { recursive: true });
      let file = "";
      for (let tries = 0; tries < 5; tries++) {
        sendSeq += 1;
        const candidate = join(
          outDir,
          `out.${process.pid}.${sendSeq}.${Math.floor(Math.random() * 2 ** 32).toString(36)}.txt`,
        );
        try {
          writeFileSync(candidate, text, { encoding: "utf8", flag: "wx" });
          file = candidate;
          break;
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
          // name collision (astronomically unlikely): retry with a new one
        }
      }
      if (file === "") throw new Error("telegram: could not create an exclusive send file");
      try {
        await run(opts?.force === true ? ["send", file, "--force"] : ["send", file]);
      } finally {
        try {
          rmSync(file, { force: true });
        } catch {
          /* best effort */
        }
      }
    },
  };
}
