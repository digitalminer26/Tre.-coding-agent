/**
 * Findings-side escape door (PTA-1 boundary): the ONLY path by
 * which host code reaches the partition escape fold. `src/findings/*`
 * is the sanctioned importer zone for `src/partition/*`; the host's
 * convergence cycle calls THIS door (snapshot-once carriers,
 * own-data only) instead of importing the island directly.
 *
 * The fold is pure over the durable prefix: `scope-escape` opens,
 * a paired resolution/waiver consumes — unpaired or unverified
 * consumption never reads as resolved. Any unreadable prefix
 * returns a BLOCKING sentinel (open) — never an empty list that
 * could read as "no escapes".
 */
import { foldEscapeStates, type EscapeFold } from "../partition/escapes.js";
import type { EscapePrefixRecord } from "../partition/escapes.js";

function snapArr(v: unknown): EscapePrefixRecord[] | null {
  try {
    if (!Array.isArray(v)) return null;
    const out: EscapePrefixRecord[] = [];
    for (let i = 0; i < v.length; i++) {
      const d = Object.getOwnPropertyDescriptor(v, String(i));
      if (d === undefined || !("value" in d)) return null;
      const o = d.value as Record<string, unknown>;
      if (o === null || typeof o !== "object") return null;
      const oo: Record<string, unknown> = {};
      for (const k of Reflect.ownKeys(o)) {
        if (typeof k !== "string") return null;
        const dd = Object.getOwnPropertyDescriptor(o, k);
        if (dd === undefined || !dd.enumerable || !("value" in dd)) return null;
        oo[k] = dd.value;
      }
      out.push(oo as unknown as EscapePrefixRecord);
    }
    return out;
  } catch { return null; }
}

/** Fold the escape state over a durable prefix. Returns the open
 *  escape ids (blocking set) plus integrity-fault record ids.
 *  Hostile/unreadable input folds BLOCKING (sentinel open entry),
 *  never throws. */
export function foldEscapesViaDoor(
  prefixIn: readonly unknown[],
  episodeId: string,
): { openEscapeIds: readonly string[]; integrityFaultRecordIds: readonly string[] } {
  const prefix = snapArr(prefixIn);
  if (prefix === null || typeof episodeId !== "string" || episodeId === "") {
    return { openEscapeIds: ["unreadable-escape-prefix"], integrityFaultRecordIds: [] };
  }
  let fold: EscapeFold;
  try {
    fold = foldEscapeStates(prefix, episodeId);
  } catch {
    return { openEscapeIds: ["unreadable-escape-prefix"], integrityFaultRecordIds: [] };
  }
  return {
    openEscapeIds: fold.open.map((e) => e.escapeId),
    integrityFaultRecordIds: fold.integrityFaults.map((f) => f.recordId),
  };
}
