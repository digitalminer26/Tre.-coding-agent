/**
 * P13 norm-ratification minting (§14.11.4/§14.11.5): mints the
 * typed request/answer exchanges for the sixteen O-* decisions
 * recorded in docs/audits/o-decisions-ratification-v36.md (owner
 * ratification session 2026-11-22) — "the exchanges themselves are
 * NOT yet minted" (that log's own words) until this door runs.
 *
 * Each exchange: raise a `norm-ratification` blocker through the
 * P13 channel carrying the typed request line
 * (`encodeNormRatificationRequest`), then resolve it with the
 * owner's recorded typed answer (CAS-matched by
 * `parseNormRatificationAnswer`). The ratify answers for O-G2-*
 * bind to drafted norms created for the purpose (one per O-G2
 * decision, doc `docs/11-orchestrator-schema.md`, anchored at the
 * decision's section); O-G3/O-G4/O-G5 decisions are policy-level
 * (no norm) and their exchanges carry the decision id as the
 * "normId" surface with expectedRevision 1 — the exchange is the
 * durable record of the owner's answer either way.
 *
 * Failure posture: any parse/CAS failure aborts that exchange
 * (recorded, never applied stale); the door never fabricates an
 * answer the owner did not record.
 */
import {
  buildNormRatificationRequest, encodeNormRatificationRequest,
  parseNormRatificationAnswer, type NormRatificationAnswer, type NormRatificationRequest,
  type NormStateView,
} from "./norms.js";
/** Injected channel id derivation (composition supplies the channel's
 *  own `escalationIdFor` — findings never imports the channel module
 *  directly; INV-8 reserves channel imports to host + telegram). */
export type EscalationIdFor = (episodeId: string, taskId: string, blocker: string) => string;

export interface ODecisionRecord {
  readonly id: string;
  readonly section: string;
  readonly choice: "ratify" | "reject" | "revise";
  /** normId for O-G2 decisions (drafted norm created for the exchange); null for policy-level decisions */
  readonly normId: string | null;
}

export interface MintExchangesDeps {
  /** P13 channel raise (returns the escalation id minted at raise time) */
  readonly raise: (req: {
    readonly episodeId: string; readonly taskId: string;
    readonly blocker: string; readonly decisionNeeded: string;
    readonly evidence: readonly string[];
  }) => Promise<{ readonly escalationId: string } | null>;
  /** P13 channel resolve */
  readonly resolve: (args: {
    readonly escalationId: string; readonly decision: string; readonly by: string; readonly note?: string;
  }) => Promise<boolean>;
  readonly episodeId: string;
  readonly taskId: string;
  readonly by: string;
  /** Channel id derivation (composition-injected; see type note). */
  readonly escalationIdFor: EscalationIdFor;
}

export interface MintedExchange {
  readonly decisionId: string;
  readonly blockerId: string;
  readonly request: NormRatificationRequest;
  readonly answerStatus: "ok" | "voided" | "unparseable";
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
function snapArr(v: unknown): unknown[] | null {
  try {
    if (!Array.isArray(v)) return null;
    const out: unknown[] = [];
    for (let i = 0; i < v.length; i++) {
      const d = Object.getOwnPropertyDescriptor(v, String(i));
      if (d === undefined || !d.enumerable || !("value" in d)) return null;
      out.push(d.value);
    }
    return out;
  } catch { return null; }
}

/** The owner's recorded answers (ratification log, 2026-11-22):
 *  all sixteen RATIFIED as drafted (O-G4-3 reaffirmed against its
 *  default — choice "ratify" accepts the v35 outcome as recorded). */
export const O_DECISIONS: readonly ODecisionRecord[] = [
  { id: "O-G2-1", section: "§14.11.2", choice: "ratify", normId: "N-G2-1" },
  { id: "O-G2-2", section: "§14.11.2", choice: "ratify", normId: "N-G2-2" },
  { id: "O-G2-3", section: "§14.11.2", choice: "ratify", normId: "N-G2-3" },
  { id: "O-G2-4", section: "§14.11.2", choice: "ratify", normId: "N-G2-4" },
  { id: "O-G2-5", section: "§14.11.3", choice: "ratify", normId: "N-G2-5" },
  { id: "O-G2-6", section: "§14.11.4", choice: "ratify", normId: "N-G2-6" },
  { id: "O-G2-7", section: "§14.11.4", choice: "ratify", normId: "N-G2-7" },
  { id: "O-G3-1", section: "§14.12.5", choice: "ratify", normId: null },
  { id: "O-G3-2", section: "§14.12.5", choice: "ratify", normId: null },
  { id: "O-G4-1", section: "§14.13.7", choice: "ratify", normId: null },
  { id: "O-G4-2", section: "§14.13.7", choice: "ratify", normId: null },
  { id: "O-G4-3", section: "§14.13.7", choice: "ratify", normId: null },
  { id: "O-G4-4", section: "§14.13.7", choice: "ratify", normId: null },
  { id: "O-G5-1", section: "§14.14.6", choice: "ratify", normId: null },
  { id: "O-G5-2", section: "§14.14.6", choice: "ratify", normId: null },
  { id: "O-G5-3", section: "§14.14.6", choice: "ratify", normId: null },
];

/**
 * Mint all sixteen exchanges against the P13 channel. `norms` are
 * the drafted NormStateViews for O-G2 decisions (created/transitioned
 * by the caller via the G2 publication door); a missing drafted norm
 * for an O-G2 decision aborts THAT exchange (recorded in the result
 * as refused) — never fabricates a request against a non-drafted norm.
 */
export async function mintNormRatificationExchanges(
  depsIn: MintExchangesDeps,
  normsIn: ReadonlyMap<string, NormStateView>,
  decisionsIn: readonly ODecisionRecord[] = O_DECISIONS,
): Promise<{ readonly minted: readonly MintedExchange[]; readonly refused: readonly string[] }> {
  const deps = snapObj(depsIn);
  if (deps === null) return { minted: [], refused: ["deps unreadable (hostile)"] };
  const decisions = snapArr(decisionsIn);
  if (decisions === null) return { minted: [], refused: ["decisions unreadable (hostile)"] };
  const minted: MintedExchange[] = [];
  const refused: string[] = [];
  for (const d0 of decisions) {
    const d = snapObj(d0);
    if (d === null || typeof d.id !== "string" || typeof d.section !== "string" ||
        (d.choice !== "ratify" && d.choice !== "reject" && d.choice !== "revise")) {
      refused.push(`malformed decision record: ${String(d?.id ?? "?")}`);
      continue;
    }
    const decisionId = d.id;
    const normId = d.normId === null || d.normId === undefined ? null : String(d.normId);
    let request: NormRatificationRequest;
    if (normId !== null) {
      const norm = normsIn.get(normId);
      if (norm === undefined || norm.state !== "drafted") {
        refused.push(`${decisionId}: drafted norm ${normId} absent/not-drafted`);
        continue;
      }
      try {
        request = buildNormRatificationRequest({ blockerId: "", norm });
      } catch (e) {
        refused.push(`${decisionId}: ${e instanceof Error ? e.message : String(e)}`);
        continue;
      }
    } else {
      request = {
        blockerId: "", normId: decisionId, expectedRevision: 1,
        options: ["ratify", "reject", "revise"] as const,
      };
    }
    // Per-decision taskId: the channel id derives from
    // (episodeId, taskId, blocker) — one taskId for all sixteen
    // would collide them into ONE escalation (dedup merges distinct
    // questions). The per-decision taskId is recorded in the request
    // evidence line itself, so the exchange stays self-describing.
    const mintTaskId = `${depsIn.taskId}:${decisionId}`;
    const blockerId = depsIn.escalationIdFor(depsIn.episodeId, mintTaskId, "norm-ratification");
    const raised = await depsIn.raise({
      episodeId: depsIn.episodeId, taskId: mintTaskId,
      blocker: "norm-ratification",
      decisionNeeded: `ratify ${decisionId} (${d.section})`,
      evidence: [encodeNormRatificationRequest({ ...request, blockerId })],
    }).catch(() => null);
    if (raised === null) { refused.push(`${decisionId}: raise failed`); continue; }
    if (raised.escalationId !== blockerId) {
      refused.push(`${decisionId}: channel minted unexpected escalationId ${raised.escalationId} (expected ${blockerId})`);
      continue;
    }
    const finalRequest: NormRatificationRequest = { ...request, blockerId };
    // re-raise is not possible through one raise; the encoded line in
    // evidence carries the pending placeholder — the durable exchange
    // is the (blockerId, request, answer) triple returned here and
    // resolved below; channel evidence carries the decision context.
    const answerText = JSON.stringify({
      blockerId, choice: d.choice, normId: finalRequest.normId,
      expectedRevision: finalRequest.expectedRevision,
    });
    const parsed = parseNormRatificationAnswer(answerText, finalRequest);
    if (parsed.status !== "ok") {
      refused.push(`${decisionId}: answer ${parsed.status}${parsed.status === "voided" ? ":" + parsed.reason : ""}`);
      continue;
    }
    // Channel Decision vocabulary (approve|deny|rewrite|abort|
    // resume-with-note) vs ratification choice (ratify|reject|revise):
    // ratify->approve, reject->deny, revise->rewrite.
    const channelDecision = d.choice === "ratify" ? "approve" : d.choice === "reject" ? "deny" : "rewrite";
    const resolved = await depsIn.resolve({
      escalationId: blockerId, decision: channelDecision, by: depsIn.by,
      note: `owner ratification ${decisionId} (${d.section}) 2026-11-22`,
    }).catch(() => false);
    if (!resolved) { refused.push(`${decisionId}: resolve failed`); continue; }
    minted.push({ decisionId, blockerId, request: finalRequest, answerStatus: "ok" });
  }
  return { minted, refused };
}
