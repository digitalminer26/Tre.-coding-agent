/**
 * Findings-side wave-start door (PTA-1 boundary): the ONLY path by
 * which host code reaches the partition wave-start machinery.
 * `src/findings/*` is the sanctioned importer zone for
 * `src/partition/*` (partition-boundary tripwire); the host's
 * convergence cycle calls THIS door (snapshot-once carriers,
 * own-data only) instead of importing the island directly.
 *
 * Fencing (P15 pattern): the request carrier is snapshotted once
 * (own-data descriptors; getters refuse), the append goes through
 * partition's own atomic appendWaveStart inside the S5 claim, and
 * any refusal surfaces as a typed WaveStartDoorRefusal — never a
 * raw carrier throw.
 */
import { appendWaveStart, buildPartitionRecord, type PrefixRecord } from "../partition/snapshot.js";
export type { PrefixRecord } from "../partition/snapshot.js";
import type { S5LogLike, WaveStartResult } from "../partition/snapshot.js";
import type { PartitionRecord } from "./records.js";

export class WaveStartDoorRefusal extends Error {
  readonly code: string;
  constructor(code: string, detail: string) {
    super(`wave-start door refused (${code}): ${detail}`);
    this.name = "WaveStartDoorRefusal";
    this.code = code;
  }
}

export interface WaveStartDoorRequest {
  readonly id: string;
  readonly ts: number;
  readonly episodeId: string;
  readonly cycle: number;
  readonly baseCommit: string;
  readonly taskId?: string;
  readonly computedOverRecordId: string;
}

function snapObj(v: unknown): Record<string, unknown> | null {
  if (v === null || v === undefined || typeof v !== "object") return null;
  try {
    const out: Record<string, unknown> = {};
    for (const k of Reflect.ownKeys(v as object)) {
      if (typeof k !== "string") return null;
      const d = Object.getOwnPropertyDescriptor(v as object, k);
      if (d === undefined || !d.enumerable || !("value" in d)) return null;
      out[k] = d.value;
    }
    return out;
  } catch { return null; }
}

/**
 * Build + atomically append the wave-start partition record.
 * `logLike` is partition's S5LogLike seam (src/findings S5Log
 * structurally satisfies it); `prefix` is the anchored log view.
 * Throws WaveStartDoorRefusal on any hostile/refused input —
 * never a raw carrier error.
 */
export function appendWaveStartViaDoor(
  logLike: S5LogLike,
  reqIn: WaveStartDoorRequest,
  prefixIn: readonly PrefixRecord[],
): WaveStartResult {
  const req = snapObj(reqIn);
  if (req === null) throw new WaveStartDoorRefusal("hostile-request", "wave-start request unreadable (hostile carrier)");
  const prefixSnap: PrefixRecord[] = [];
  try {
    if (!Array.isArray(prefixIn)) throw new WaveStartDoorRefusal("hostile-prefix", "prefix is not an array");
    for (const r of prefixIn) {
      const o = snapObj(r);
      if (o === null) throw new WaveStartDoorRefusal("hostile-prefix", "prefix record unreadable (hostile carrier)");
      prefixSnap.push(o as unknown as PrefixRecord);
    }
  } catch (e) {
    if (e instanceof WaveStartDoorRefusal) throw e;
    throw new WaveStartDoorRefusal("hostile-prefix", `prefix unreadable: ${e instanceof Error ? e.message : String(e)}`);
  }
  const args = {
    id: req.id, ts: req.ts, episodeId: req.episodeId, cycle: req.cycle,
    baseCommit: req.baseCommit,
    ...(typeof req.taskId === "string" ? { taskId: req.taskId } : {}),
  };
  let built: { record: PartitionRecord; membership: unknown };
  try {
    built = buildPartitionRecord(args as never, prefixSnap as never, String(req.computedOverRecordId));
  } catch (e) {
    throw new WaveStartDoorRefusal("partition-refused", e instanceof Error ? e.message : String(e));
  }
  try {
    return appendWaveStart(logLike as never, built.record);
  } catch (e) {
    throw new WaveStartDoorRefusal("append-refused", e instanceof Error ? e.message : String(e));
  }
}
