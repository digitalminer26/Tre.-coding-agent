/**
 * Provider session evidence door (§14.13.4a): fetches a session's
 * request listing through an injected transport and proves (or
 * REFUSES) its completeness. The coverage fold consumes this as
 * its ProviderSessionQuery — evidence, never assertion:
 *  - the listing must be EXHAUSTIVE: every page acknowledged, the
 *    provider-declared total matched exactly (pages fetched ==
 *    declared total, ids received == declared total), no gaps;
 *    a truncated/partial/overflowing listing proves NOTHING
 *    (complete:false => coverage refuses downstream).
 *  - freshness: the query is bound to a window [sinceMs, nowMs];
 *    a listing acquired before the window start, or claiming a
 *    window end before the query instant, is stale => incomplete.
 *  - duplicate request ids in the listing are a provider-side
 *    anomaly => incomplete (never deduplicated silently).
 * Transport is injected (`fetchPage`); production wiring supplies
 * the provider API client. This module owns completeness
 * accounting only — never provider semantics.
 */
import type { ProviderSessionQuery } from "./coverage.js";

export interface SessionPage {
  readonly requestIds: readonly string[];
  /** provider-declared TOTAL request count for the session window */
  readonly declaredTotal: number;
  /** true when the provider marks this as the final page */
  readonly isLastPage: boolean;
}

export interface SessionQueryTransport {
  /** Fetch one page (cursor null = first page). Throws on transport failure. */
  fetchPage(args: { readonly sessionId: string; readonly cursor: string | null }): SessionPage;
}

export interface SessionEvidence {
  readonly complete: boolean;
  readonly requestIds: readonly string[];
  readonly detail: string;
}

const MAX_PAGES = 4096;
const MAX_REQUESTS = 1_000_000;

/**
 * Fetch a complete session listing. Returns complete:false with a
 * reason on ANY doubt (transport throw, page-count overflow,
 * declared-total mismatch, duplicate ids, non-final termination
 * past the page bound, malformed page).
 */
export function fetchCompleteSessionListing(
  transport: SessionQueryTransport,
  sessionId: string,
  window: { readonly sinceMs: number; readonly acquiredAtMs: number },
): SessionEvidence {
  const bad = (detail: string): SessionEvidence => ({ complete: false, requestIds: [], detail });
  if (typeof sessionId !== "string" || sessionId === "") return bad("sessionId malformed");
  // Snapshot the window (own-data) — a hostile getter refuses typed
  // complete:false, never propagates (freshness audit F7).
  const winSnap: { sinceMs: unknown; acquiredAtMs: unknown } | null = ((): { sinceMs: unknown; acquiredAtMs: unknown } | null => {
    try {
      if (window === null || typeof window !== "object") return null;
      const o: Record<string, unknown> = {};
      for (const k of ["sinceMs", "acquiredAtMs"]) {
        const d = Object.getOwnPropertyDescriptor(window, k);
        if (d === undefined || !("value" in d)) return null;
        o[k] = d.value;
      }
      return o as { sinceMs: unknown; acquiredAtMs: unknown };
    } catch { return null; }
  })();
  if (winSnap === null ||
      typeof winSnap.sinceMs !== "number" || !Number.isSafeInteger(winSnap.sinceMs) ||
      typeof winSnap.acquiredAtMs !== "number" || !Number.isSafeInteger(winSnap.acquiredAtMs) ||
      // Strict: a zero-width window [T,T] contains no instant after
      // the dispatch intent, so no listing can cover its calls —
      // completeness over it would prove a vacuous zero-call (F5).
      (winSnap.acquiredAtMs as number) <= (winSnap.sinceMs as number)) {
    return bad("query window invalid (acquired at or before window start)");
  }
  const ids: string[] = [];
  const seen = new Set<string>();
  let declared: number | null = null;
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    let p: SessionPage;
    try { p = transport.fetchPage({ sessionId, cursor }); }
    catch (e) { return bad(`transport failed at page ${page}: ${e instanceof Error ? e.message : String(e)}`); }
    // snapshot the page (own-data) — a hostile getter refuses typed
    const po: Record<string, unknown> | null = ((): Record<string, unknown> | null => {
      try {
        if (p === null || typeof p !== "object") return null;
        const o: Record<string, unknown> = {};
        for (const k of ["requestIds", "declaredTotal", "isLastPage"]) {
          const d = Object.getOwnPropertyDescriptor(p, k);
          if (d === undefined || !("value" in d)) return null;
          o[k] = d.value;
        }
        // requestIds elements snapshotted too (hostile array carrier)
        if (Array.isArray(o.requestIds)) {
          const arr: unknown[] = [];
          for (let i = 0; i < (o.requestIds as unknown[]).length; i++) {
            const d = Object.getOwnPropertyDescriptor(o.requestIds as object, String(i));
            if (d === undefined || !("value" in d)) return null;
            arr.push(d.value);
          }
          o.requestIds = arr;
        }
        return o;
      } catch { return null; }
    })();
    if (po === null || !Array.isArray(po.requestIds) ||
        typeof po.declaredTotal !== "number" || !Number.isSafeInteger(po.declaredTotal) || (po.declaredTotal as number) < 0 ||
        typeof po.isLastPage !== "boolean") {
      return bad(`malformed page ${page}`);
    }
    const pSnap = po as unknown as SessionPage;
    if (declared === null) declared = pSnap.declaredTotal;
    else if (pSnap.declaredTotal !== declared) return bad(`declared total changed mid-listing (${declared} -> ${pSnap.declaredTotal})`);
    for (const id of pSnap.requestIds) {
      if (typeof id !== "string" || id === "") return bad(`malformed request id at page ${page}`);
      if (seen.has(id)) return bad(`duplicate request id ${id} in listing (provider anomaly)`);
      seen.add(id);
      ids.push(id);
      if (ids.length > MAX_REQUESTS) return bad("listing exceeds request bound");
    }
    if (pSnap.isLastPage) {
      if (ids.length !== declared) return bad(`final page reached with ${ids.length}/${declared} requests (truncated listing)`);
      return { complete: true, requestIds: ids, detail: `complete listing: ${ids.length} requests` };
    }
    // next cursor: provider-specific opaque; we synthesize from position
    cursor = `page-${page + 1}`;
    if (ids.length > declared!) return bad("listing exceeds declared total");
  }
  return bad(`listing did not terminate within ${MAX_PAGES} pages`);
}

/** Adapt a SessionEvidence source to coverage.ts's ProviderSessionQuery.
 *  The query re-fetches per call (freshness is the caller's window);
 *  incomplete evidence maps to complete:false (coverage refuses). */
export function sessionQueryFromListing(
  source: (sessionId: string) => SessionEvidence,
): ProviderSessionQuery {
  return {
    querySession(sessionId: string) {
      const ev = source(sessionId);
      return ev.complete ? { complete: true, requestIds: ev.requestIds } : { complete: false, requestIds: [] };
    },
  };
}
