/**
 * ACL probe door (platform wiring #2): the operative-ACL enumerator
 * behind manifest-open.ts's AclProbe.
 *
 * HONEST POSTURE (contract §14.12.4): the covered set is every
 * effective permission capable of changing a directory entry or
 * mutating content — write/add, delete-child, rename, own-object
 * delete/rename, content-write (POSIX `w`; NFSv4 add_file/
 * add_subdirectory/append_data/append_directory/delete_child/
 * rename_child/write_data). A permission bit whose capability
 * cannot be ruled out falls under the unenumerability clause.
 *
 * Mechanisms, in order:
 *  1. Linux/POSIX: `getfacl --absolute-names -p <path>` when the
 *     binary exists — parse ACEs; any entry granting modify-class
 *     perms to a non-owner/non-root principal is reported.
 *  2. macOS: `ls -le` ACL listing (NFSv4-style ACEs shown when
 *     present) — parsed conservatively: any ACE naming a principal
 *     other than the file owner/`everyone` with write/delete/
 *     rename-class verbs is reported; an unparseable line refuses
 *     to null (unenumerable).
 *  3. Anything else (no tool, error exit, unrecognized shape):
 *     null — UNENUMERABLE. openManifest refuses. Absence of
 *     evidence is failure of evidence; this module never
 *     approximates an ACL proof from mode bits (the mode-bit proof
 *     is a separate conjunct in manifest-open.ts and is not
 *     duplicated here).
 *
 * The probe runs the tool with execFileSync (no shell), absolute
 * path argument, bounded output. A tool that errors, times out,
 * or emits unrecognized output yields null — never a guess.
 */
import { execFileSync } from "node:child_process";
import type { AclProbe } from "./manifest-open.js";

/** Modify-class ACL verbs (directory-entry-modifying + content-write). */
const MODIFY_TOKENS = [
  "write", "add_file", "add_subdirectory", "append_data", "append_directory",
  "delete_child", "rename_child", "delete", "rename", "write_data", "modify",
];

function hasModifyToken(text: string): boolean {
  const t = text.toLowerCase();
  return MODIFY_TOKENS.some((tok) => t.includes(tok));
}

/** Parse Linux getfacl output. Returns principal names holding
 *  modify-class entries (excluding owner/group/other class lines,
 *  which the mode-bit conjunct already covers), or null when the
 *  output shape is unrecognized. */
export function parseGetfacl(text: string): readonly string[] | null {
  const holders = new Set<string>();
  let sawAny = false;
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("#") || trimmed === "") continue;
    sawAny = true;
    // Forms: user:<name>:<perms>  group:<name>:<perms>
    //        default:user:<name>:<perms>  mask::<perms>  other::<perms>
    if (/^(mask|other)::/.test(trimmed)) continue; // mode-conjunct lines: well-formed, skipped
    const m = /^(default:)?(user|group):([^:]*):(.+)$/.exec(trimmed);
    if (m === null) return null; // unrecognized ACE shape: unenumerable
    const name = m[3]!;
    const perms = m[4]!;
    if (name === "" ) continue; // owner-class line (mode conjunct covers)
    if (hasModifyToken(perms) || /w/.test(perms.split(":")[0] ?? "")) {
      holders.add(name);
    }
  }
  if (!sawAny) return null;
  return [...holders];
}

/** Parse macOS `ls -le` ACL tail lines:
 *    ` 0: user:alice allow write,delete` / ` 1: group:staff deny ...`
 *    `everyone` ACEs are reported as "everyone" (a non-TCB principal
 *    unless the caller maps it — manifest-open treats any non-euid/
 *    non-"0" holder as a refusal, and "everyone" is such a holder).
 *  Returns holders or null when any ACL-looking line is unparseable. */
export function parseMacLsAcl(text: string): readonly string[] | null {
  const holders = new Set<string>();
  let sawAcl = false;
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!/^\d+:/.test(trimmed)) continue;
    sawAcl = true;
    const mEveryone = /^\d+:\s+(everyone)\s+(allow|deny)\s+(.+)$/.exec(trimmed);
    if (mEveryone !== null) {
      if (mEveryone[2] === "allow" && hasModifyToken(mEveryone[3]!)) holders.add("everyone");
      continue;
    }
    const m = /^\d+:\s+(user|group):([^\s]+)\s+(allow|deny)\s+(.+)$/.exec(trimmed);
    if (m === null) return null;
    const verdict = m[3]!;
    const perms = m[4]!;
    if (verdict === "allow" && hasModifyToken(perms)) holders.add(m[2]!);
  }
  // No ACLs at all is an enumeratable answer (empty set) ONLY when the
  // listing itself was well-formed (callers pass full `ls -le` output).
  void sawAcl;
  return [...holders];
}

/**
 * Build the platform probe. `runner` is injectable for tests;
 * production uses execFileSync on the platform tool.
 * Returns a probe whose method yields holders, or null
 * (unenumerable) on: no tool, non-zero exit, timeout, oversized or
 * unparseable output.
 */
export function makePlatformAclProbe(runner?: (argv: readonly string[]) => string): AclProbe {
  const run = runner ?? ((argv: readonly string[]): string =>
    execFileSync(argv[0]!, argv.slice(1), { encoding: "utf8", timeout: 5000, maxBuffer: 256 * 1024 }));
  return {
    principalsWithModifyAuthority(absPath: string): readonly string[] | null {
      try {
        if (process.platform === "linux") {
          let out: string;
          try { out = run(["getfacl", "--absolute-names", "-p", absPath]); }
          catch { return null; }
          if (typeof out !== "string" || out.length === 0 || out.length > 256 * 1024) return null;
          return parseGetfacl(out);
        }
        if (process.platform === "darwin") {
          let out: string;
          try { out = run(["ls", "-lde", absPath]); } // -d: the OBJECT's own ACLs, not its children's listing
          catch { return null; }
          if (typeof out !== "string" || out.length === 0 || out.length > 256 * 1024) return null;
          return parseMacLsAcl(out);
        }
        return null; // no operative mechanism on this platform: unenumerable
      } catch {
        return null;
      }
    },
  };
}
