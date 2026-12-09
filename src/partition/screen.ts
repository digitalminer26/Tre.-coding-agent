/**
 * Shared canonical-domain screens for the partition island
 * (structural round, 2026-12-09 — owner-approved terminator for the
 * door-vs-encoding class chased field-by-field through rounds
 * 15c–15e + convergence KB/MB/NE).
 *
 * WHY ONE MODULE: before this module, `canonicalString`,
 * `canonicalNumber`, `canonicalSizedRecord`, `denseCanonicalStrings`
 * and friends were re-implemented per door file (escapes, snapshot,
 * authorize — five copies of the same four screens). Every audit
 * round found the class in one more field/combination the copying
 * had missed. The screens now live HERE, once; doors keep their
 * per-field *policy* (which fields, which error messages, refusal
 * channels) but never re-implement the canonical-domain test.
 *
 * POSTURE: pure, no I/O. The oracle is canon.ts itself
 * (`canonicalValue` / `canonicalValueToken`): a value the
 * canonicalizer refuses (lone surrogates, out-of-domain numbers,
 * over-cap totals) fails the screen. `scope.ts` is the ONE
 * deliberate exception — contract-island posture forbids its
 * imports beyond `node:util`; its local surrogate test is pinned
 * equivalent to `isCanonicalString` by test (partition-step1).
 */
import { canonicalValue, canonicalValueToken } from "./canon.js";

/** True iff `v` is a string the canonicalizer accepts (no lone
 * surrogates; within the byte cap as a standalone value). */
export function isCanonicalString(v: unknown): boolean {
  if (typeof v !== "string") return false;
  try {
    canonicalValue(v);
    return true;
  } catch {
    return false;
  }
}

/** True iff `v` is a finite number in the tre-canonical-json/1
 * closed domain (form + precision + ±(2^53−1) scaled bound). */
export function isCanonicalNumber(v: unknown): boolean {
  if (typeof v !== "number" || !Number.isFinite(v)) return false;
  try {
    canonicalValueToken(v);
    return true;
  } catch {
    return false;
  }
}

/** True iff the whole value canonicalizes within the 1 MiB cap —
 * the total-size screen (fields individually canonical, total
 * undigestible is the LE-2 defect shape). Operate on snapshots of
 * already-screened values; never re-read a hostile carrier here. */
export function isCanonicalSized(v: unknown): boolean {
  try {
    canonicalValue(v);
    return true;
  } catch {
    return false;
  }
}

/** Dense non-empty canonical strings (the E-1 sparse-hole class):
 * indexed `in` test reaches holes that every/some/for-of skip. */
export function areDenseCanonicalStrings(v: readonly unknown[]): boolean {
  for (let i = 0; i < v.length; i++) {
    if (!(i in v)) return false;
    const p = v[i];
    if (typeof p !== "string" || p === "" || !isCanonicalString(p)) return false;
  }
  return true;
}

/** Materializing dense check (the cycle-21 one-touch guarantee,
 * extended to elements): reads each element exactly once into a
 * fresh array so check-and-mint see the same values and the minted
 * record never aliases the caller's live array. Null on any hole,
 * non-string, empty, or non-canonical element. */
export function materializeDenseCanonicalStrings(v: readonly unknown[]): string[] | null {
  const out: string[] = [];
  for (let i = 0; i < v.length; i++) {
    if (!(i in v)) return null;
    const p = v[i];
    if (typeof p !== "string" || p === "" || !isCanonicalString(p)) return null;
    out.push(p);
  }
  return out;
}
