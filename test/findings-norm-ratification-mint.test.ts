/**
 * P13 minting: all sixteen O-* exchanges mint against a fake P13
 * channel (raise carries the typed request evidence; resolve
 * applies the owner's recorded CAS answer). Missing drafted norms
 * refuse per-exchange without aborting the rest.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  mintNormRatificationExchanges, O_DECISIONS,
} from "../src/findings/norm-ratification-mint.js";
import { parseNormRatificationRequest, type NormStateView } from "../src/findings/norms.js";
import { escalationIdFor } from "../src/escalation/channel.js";

function draftedNorms(): Map<string, NormStateView> {
  const m = new Map<string, NormStateView>();
  for (const d of O_DECISIONS) {
    if (d.normId === null) continue;
    m.set(d.normId, {
      normId: d.normId, doc: "docs/11-orchestrator-schema.md", anchor: d.section,
      state: "drafted", revision: 1, sha256: null, supersedes: null,
    } as NormStateView);
  }
  return m;
}

test("p13-mint: all sixteen exchanges mint + resolve against the REAL channel; evidence round-trips with real escalationIds", async () => {
  const { makeEscalationChannel } = await import("../src/escalation/channel.js");
  const lines: string[] = [];
  const channel = makeEscalationChannel({
    append: async (rec: object) => { lines.push(JSON.stringify(rec)); },
    read: async () => [...lines].map((l) => JSON.parse(l)),
    now: () => 4242,
  });
  const deps = {
    episodeId: "ep-p13", taskId: "ratify", by: "owner:tty",
    escalationIdFor: (e: string, t: string, b: string) => escalationIdFor(e, t, b as never),
    raise: async (req: { episodeId: string; taskId: string; blocker: string; decisionNeeded: string; evidence: readonly string[] }) => {
      const res = await channel.raise(req as never);
      return res === null ? null : { escalationId: res.record.escalationId };
    },
    resolve: async (a: { escalationId: string; decision: string; by: string; note?: string }) =>
      (await channel.resolve(a.escalationId, { decision: a.decision, by: a.by, note: a.note })) !== null,
  };
  const r = await mintNormRatificationExchanges(deps as never, draftedNorms());
  assert.deepEqual(r.refused, [], JSON.stringify(r.refused));
  assert.equal(r.minted.length, 16);
  assert.ok(r.minted.every((m) => m.answerStatus === "ok"));
  assert.equal(new Set(r.minted.map((m) => m.blockerId)).size, 16, "sixteen DISTINCT escalation ids (no dedup collision)");
  const pending = await channel.pending();
  assert.equal(pending.length, 0, "every exchange resolved durably");
  const firstLine = lines.find((l) => l.includes("norm-ratification-request:"))!;
  const parsed = parseNormRatificationRequest([JSON.parse(firstLine).evidence.find((e: string) => e.startsWith("norm-ratification-request:"))]);
  assert.ok(parsed !== null && parsed.normId === "N-G2-1" && parsed.expectedRevision === 1);
  assert.equal(parsed.blockerId, r.minted[0]!.blockerId, "evidence line carries the REAL escalationId (no placeholder)");
});

test("p13-mint: missing drafted norm refuses only its exchange; policy-level decisions still mint", async () => {
  const norms = draftedNorms();
  norms.delete("N-G2-3");
  let n = 0;
  const deps = {
    episodeId: "ep-p13", taskId: "t1", by: "owner:tty",
    escalationIdFor: (e: string, t: string, b: string) => escalationIdFor(e, t, b as never),
    raise: async (req: { taskId: string }) => ({ escalationId: escalationIdFor("ep-p13", req.taskId, "norm-ratification") }),
    resolve: async () => true,
  };
  void n;
  const r = await mintNormRatificationExchanges(deps as never, norms);
  assert.equal(r.minted.length, 15);
  assert.deepEqual(r.refused.length, 1);
  assert.match(r.refused[0]!, /O-G2-3/);
});
