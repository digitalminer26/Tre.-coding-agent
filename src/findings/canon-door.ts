/**
 * Findings-side canonical door (PTA-1 boundary): host code reaches
 * the tre-canonical-json/1 canonicalizer through THIS door, never
 * by importing src/partition/* directly (the sanctioned importer
 * zone is src/findings/*). The canonical form is the ONE rule
 * (§14.12.3) — this door never re-implements it.
 */
import { canonicalValue as partitionCanonicalValue } from "../partition/canon.js";

/** Canonical tre-canonical-json/1 bytes of a payload object.
 *  Throws CanonError on hostile input (callers fail closed). */
export function canonicalValue(payload: Record<string, unknown>): string {
  return partitionCanonicalValue(payload);
}
