/**
 * M2+ — The thin host (docs/18 §0.1): the ONE place the pure composition
 * loop (src/supervisor/compose.ts) meets the real singletons. The loop
 * imports NOTHING; this module is its caller and owns timers/IO:
 *
 *   planner  → planRecovery            (P10, src/planner/plan.ts)
 *   executor → executeRecoveryAction   (P11, src/executor/exec.ts)
 *   gate     → BudgetLedger + check()  (P8, src/budget/ledger.ts)
 *   runner   → AttemptRunner           (P7, src/runner/attempt.ts)
 *   journal  → DecisionJournal         (P4, src/episode/journal.ts)
 *   steer    → FileSteeringQueue       (P3b, src/steer/file-queue.ts)
 *   accept   → evaluate                (P14, src/acceptance/evaluator.ts)
 *   investigate → investigate          (P15, src/investigation/agent.ts)
 *   escalate → makeEscalationChannel   (P13, src/escalation/channel.ts)
 *
 * Shape of the wiring (docs/18 §2, §5): the host builds the GatePolicy
 * from the episode graph, opens every durable singleton under the
 * episode dir, adapts each to the loop's duck-typed ports, and hands
 * them to runSupervisorEpisode. The host adds NO policy of its own:
 * every authority decision stays with the ledger (P8), the planner
 * (P10), and the executor's revalidation (P11).
 */

import { appendFile, link, mkdir, readdir, readFile, rename, lstat, open, readlink, stat, realpath, writeFile, unlink, rm, mkdtemp } from "node:fs/promises";
import { tmpdir, uptime } from "node:os";
import { spawn, execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { join, resolve, sep, basename, relative, dirname } from "node:path";

import {
  check as ledgerCheck,
  BudgetLedger,
  type GatePolicy,
  type GateRequest as LedgerGateRequest,
  type ActionReceipt,
} from "../budget/ledger.js";
import {
  createEpisodeLayout,
  episodeDir,
  readEpisodeGraph,
  readEpisodeState,
  writeEpisodeState,
  DecisionJournal,
  openIntents,
  validateSupervisorRecord,
  type EpisodeGraph,
  type EpisodeState,
  type SupervisorRecord,
  type TaskAcceptance,
} from "../episode/journal.js";
import { evaluate as evaluateAcceptance } from "../acceptance/evaluator.js";
// Phase B fleet stream (docs/23 §5): the host is the sanctioned P6 wiring
// point for FleetObserver — one observer per episode activation, watching
// each worker session at the existing ingest points. test/fleet-tail.test.ts
// names this module in its external-importer allowlist.
import { FleetObserver } from "../fleet/tail.js";

/**
 * Phase C-lite live markers (docs/23 §6): the env keys the host spawner
 * injects into MANAGED worker spawns so the worker loop publishes a
 * fresh `<epDir>/live/<taskId>.live.json` heartbeat carrying its
 * ephemeral phase. The loop contract lives in src/loop/agent-loop.ts
 * (makeLiveMarkerPublisher: env-gated, throttled, identity from env
 * only, no prompt/content in the doc). Injection points are the host's
 * dispatch doors (runnerPort.run/resume + workerCommand spawner
 * closures) — the runner's spawn merge (`{...specEnv, ...taskEnv}`)
 * makes task env effective for EVERY spawner, default or custom.
 * `fleet: false` suppresses injection entirely (the same opt-out as the
 * observer); interactive processes never see these keys.
 */
export const LIVE_MARKER_DIR_ENV = "TRE_LIVE_MARKER_DIR";
export const LIVE_MARKER_WORKER_ID_ENV = "TRE_LIVE_MARKER_WORKER_ID";

/** The marker dir for an episode (inside the episode dir, confined). */
export function liveMarkerDirFor(episodeDir: string): string {
  return join(episodeDir, "live");
}

/**
 * The Phase C-lite env for one managed spawn, or undefined when fleet
 * observation is opted out. Merged into the AttemptTask env at dispatch
 * (and, in the workerCommand spawner closures, over the spec env so a
 * stray supervisor-env key can neither leak in when opted out nor be
 * overridden when opted in). `episodeId` is already bound by the
 * spawner's TRE_EPISODE_ID; the loop reads it from there.
 */
export function liveMarkerEnvFor(episodeDir: string, taskId: string, fleetEnabled: boolean): Record<string, string> | undefined {
  if (!fleetEnabled) return undefined;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(taskId)) return undefined;
  return {
    [LIVE_MARKER_DIR_ENV]: liveMarkerDirFor(episodeDir),
    [LIVE_MARKER_WORKER_ID_ENV]: taskId,
  };
}
import type { GateResult, ArtifactEvidence, ArtifactIdentity, EvaluateInput, AcceptanceAssessment } from "../acceptance/evaluator.js";
import { runSupervisorEpisode, type ComposePorts, type GatePort, type GateRequestLike, type RunnerPort, type SupervisorConfig, type SupervisorResult } from "../supervisor/compose.js";
import { executeRecoveryAction } from "../executor/exec.js";
import { planRecovery } from "../planner/plan.js";
// P9 merge-port wiring (docs/16 §0.6): the host is the ONE sanctioned
// importer of the integration module — the seam opened when the compose
// loop grew its merge port. The executor's `merge-unwired` refusal
// (docs/15 §3) stays intact for every other caller.
import { integrateTestedCandidate, type IntegrationJournalPort, type IntegrationGatePort } from "../integration/merge.js";
import { investigate as runInvestigation } from "../investigation/agent.js";
import { makeEscalationChannel, makeEscalationDispatcher, type DeliverPort, type EscalationChannel } from "../escalation/channel.js";
import { AttemptRunner, type AttemptTask } from "../runner/attempt.js";
import {
  foldNorms, assertPinFreshness, promptDigestOf, type NormPinWire,
} from "../findings/norms.js";
import { S5Log } from "../findings/s5log.js";
import { runConvergenceCycle, prepareConvergenceCycle, completePreparedConvergenceCycle, ensureDurablePolicy, type ConvergenceCycleDeps, type ConvergenceCycleRequest, type ConvergenceCycleResult } from "./convergence-cycle.js";
import type { SessionQueryTransport } from "../findings/provider-session.js";
import {
  fetchCompleteSessionListing, sessionQueryFromListing,
} from "../findings/provider-session.js";
import { deriveDispatchFacts, type LedgerPrefix } from "../findings/ledger-facts.js";
import type { CoverageFacts } from "../findings/coverage.js";
import { mintUlid } from "../findings/ulid.js";
import {
  parseNormRatificationRequest, parseNormRatificationAnswer,
  applyNormRatificationAnswer, publishNormTransition,
  type NormPublicationLog, type NormStateView,
} from "../findings/norms.js";
import { openManifest } from "../findings/manifest-open.js";
import type { AuditorSpawner } from "../findings/auditor-dispatch.js";
import { makeNamespaceLockDoor } from "../findings/namespace-lock.js";
import { makePlatformAclProbe } from "../findings/acl-probe.js";
import { convergenceFromGraph, canonicalUsdToMicro, graphCycleInputsFromConvergence, declaresCycleInputs, scheduledImplementerFamily } from "./convergence-enable.js";
import { verifyAttestation } from "../findings/provisioning.js";
import { makeCallEmissionDoor } from "../findings/call-emission.js";
import { settleIssuedGate } from "../findings/ledger-facts.js";
import { UNPROVEN_BOOT_ID } from "../findings/cycle-budget.js";
import { S5Log as FindingsS5Log } from "../findings/s5log.js";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { FileSteeringQueue } from "../steer/file-queue.js";
import { runSchedulerEpisode, type SchedulerDeps, type SchedulerResult } from "../supervisor/schedule.js";
import { makeLedgerAdmissionCheck } from "./sched-gate.js";
import { WorktreeProvisioner } from "../worktree/provision.js";
import type { TaskAcceptanceSpec } from "../acceptance/evaluator.js";

// ─── Host options ──────────────────────────────────────────────────────────

// ─── Host convergence composition (provider door, ledger derivation,
// auditor spawner, repeated driver, norm/P13 application) ───────────
/** Fatal auditor-collection failure: a timed-out worker may still be
 *  alive because the runner could not prove it stopped. This must never
 *  be downgraded to an ordinary incomplete attempt that permits a retry
 *  alongside the prior worker. */
export class AuditorTerminationUnprovenError extends Error {
  readonly code = "AUDITOR_TERMINATION_UNPROVEN";
  constructor(detail: string) {
    super(`auditor termination unproven: ${detail}`);
    this.name = "AuditorTerminationUnprovenError";
  }
}

export const failClosedSessionTransport: SessionQueryTransport = {
  fetchPage() { throw new Error("provider session listing unavailable (no transport wired) — coverage unprovable"); },
};

/** Step B: build the provider-session transport from the operator's
 *  listing command (host-owned IO — activate.ts stays authority-free
 *  and passes only the command words). Per page:
 *  `<cmd...> <sessionId> <cursor|null>` (argv, no shell), stdout must
 *  be ONE JSON page `{requestIds, declaredTotal, isLastPage}`. Any
 *  failure (spawn, timeout, non-JSON, wrong shape) throws here and
 *  the door's completeness accounting refuses complete:false — the
 *  transport never asserts completeness, it only REPORTS pages. */
export function makeCommandSessionTransport(command: readonly string[]): SessionQueryTransport {
  const [head, ...rest] = command;
  if (head === undefined || head.trim() === "") throw new Error("provider session command is empty");
  return {
    fetchPage({ sessionId, cursor }) {
      const out = execFileSync(head, [...rest, sessionId, cursor ?? "null"], {
        encoding: "utf8",
        timeout: 30_000,
        maxBuffer: 4 * 1024 * 1024,
        stdio: ["ignore", "pipe", "ignore"],
      });
      let page: unknown;
      try { page = JSON.parse(out); } catch { throw new Error("provider session listing command printed non-JSON"); }
      if (page === null || typeof page !== "object" || Array.isArray(page)) {
        throw new Error("provider session listing page malformed (not an object)");
      }
      const p = page as Record<string, unknown>;
      if (!Array.isArray(p.requestIds) || typeof p.declaredTotal !== "number" || typeof p.isLastPage !== "boolean") {
        throw new Error("provider session listing page malformed (shape)");
      }
      return {
        requestIds: p.requestIds as string[],
        declaredTotal: p.declaredTotal as number,
        isLastPage: p.isLastPage as boolean,
      };
    },
  };
}

/** (audit-fix 8) Real boot sample: boot identity from the OS
 *  (Linux /proc/sys/kernel/random/boot_id; macOS sysctl kern.uuid
 *  via `sysctl -n kern.uuid`) with uptime-based monoMs (CLOCK_MONOTONIC
 *  domain — stable across supervisor restarts, never process-relative
 *  performance.now()). Unavailable identity fails CLOSED: a synthetic
 *  constant is returned ONLY as an explicit unproven marker
 *  ("boot-unproven") and the cycle's cross-boot comparisons never
 *  match it against a proven boot. */
let cachedBootId: string | null = null;
export function realBootSample(): { bootId: string; monoMs: number } {
  if (cachedBootId === null) {
    let id: string | null = null;
    try {
      if (process.platform === "linux") {
        const t = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
        if (/^[0-9a-f-]{8,}$/i.test(t)) id = t;
      }
    } catch { /* fall through */ }
    if (id === null && process.platform === "darwin") {
      try {
        const t = String(execFileSync("sysctl", ["-n", "kern.uuid"], { encoding: "utf8" })).trim();
        if (/^[0-9A-Fa-f-]{8,}$/.test(t)) id = t;
      } catch { /* fall through */ }
    }
    cachedBootId = id ?? UNPROVEN_BOOT_ID;
  }
  let monoMs = 0;
  try { monoMs = Math.floor(uptime() * 1000); } catch { monoMs = 0; }
  return { bootId: cachedBootId, monoMs };
}


/** Build a session query from an injected transport + a freshness
 *  window supplier. Incomplete evidence maps to complete:false. */
export function makeProviderSessionQuery(
  transport: SessionQueryTransport,
  windowFor: (sessionId: string) => { sinceMs: number; acquiredAtMs: number },
) {
  return sessionQueryFromListing((sessionId) => {
    try {
      return fetchCompleteSessionListing(transport, sessionId, windowFor(sessionId));
    } catch {
      return { complete: false, requestIds: [] as readonly string[], detail: "session fetch threw" };
    }
  });
}

/* ============================ ledger derivation ============================ */

type Rec = Record<string, unknown>;

function recordsOf(log: S5Log<never>): Rec[] {
  try {
    return log.replay().records as unknown as Rec[];
  } catch { return []; }
}

const OWNER_QUEUE_DURABILITY_SUFFIX = ".durability";

/** Standard production owner-queue reader: the episode's established
 * `owner-queue.jsonl` S5 log beside `findings.jsonl`, replayed fresh for
 * each cycle. Absence is unproven — never an empty queue. An empty log
 * counts only after S5 establishment, proven by its well-formed
 * durability marker; callers map every thrown absence/access/corruption
 * case to `queueUnproven`. */
export function ownerQueueEstablishedMarkerPath(queuePath: string): string {
  return `${queuePath}${OWNER_QUEUE_DURABILITY_SUFFIX}`;
}

export async function readOwnerQueueEntries(queuePath: string): Promise<import("../findings/queue.js").QueueEntry[]> {
  const { statSync } = await import("node:fs");
  let queueStat: ReturnType<typeof statSync>;
  try {
    queueStat = statSync(queuePath);
  } catch (e) {
    throw new Error(`owner queue unavailable: ${(e as NodeJS.ErrnoException)?.code ?? "stat-failed"}`);
  }
  if (!queueStat.isFile()) throw new Error("owner queue is not a regular file");
  // Provenance BEFORE replay: S5Log.replay() itself establishes an
  // unestablished log (creates the marker), so checking after replay
  // would bless any zero-byte file a caller dropped at the path.
  // Require the well-formed marker to pre-exist; only then replay.
  let marker: unknown;
  try {
    marker = JSON.parse(readFileSync(ownerQueueEstablishedMarkerPath(queuePath), "utf8")) as unknown;
  } catch {
    throw new Error("owner queue log is not S5-established (no durability marker)");
  }
  const m = marker !== null && typeof marker === "object" && !Array.isArray(marker)
    ? marker as Record<string, unknown>
    : null;
  if (m === null || m.version !== 1 ||
      typeof m.establishedAt !== "number" || !Number.isInteger(m.establishedAt) || m.establishedAt < 0) {
    throw new Error("owner queue durability marker malformed");
  }
  const queueLog = new S5Log<never>({ path: queuePath });
  const replay = queueLog.replay();
  const entries: import("../findings/queue.js").QueueEntry[] = [];
  for (const raw of replay.records as unknown as Rec[]) {
    let entry: Rec;
    try {
      entry = {};
      for (const k of Reflect.ownKeys(raw as object)) {
        if (typeof k !== "string") throw new Error("queue entry malformed");
        const d = Object.getOwnPropertyDescriptor(raw as object, k);
        if (d === undefined || !d.enumerable || !("value" in d)) throw new Error("queue entry malformed");
        entry[k] = d.value;
      }
    } catch { throw new Error("owner queue entry unreadable"); }
    const seq = entry.seq;
    // Review R6: durable drained/voided fields are assertions, never
    // authority. Voiding requires a history-integrity disposition and
    // draining requires an owner-act receipt — both derived elsewhere.
    // A row claiming either flag in the queue file is malformed here;
    // the reader always surfaces both false (fold views default false).
    if (entry.drained !== undefined || entry.voided !== undefined) {
      throw new Error("owner queue entry carries fold-view flags (drained/voided are derived, never durable)");
    }
    const drained = false;
    const voided = false;
    if (
      typeof entry.channelOpenRecordId !== "string" || entry.channelOpenRecordId === "" ||
      typeof entry.channelId !== "string" || entry.channelId === "" ||
      typeof entry.actId !== "string" || entry.actId === "" ||
      typeof entry.queueReceiptId !== "string" || entry.queueReceiptId === "" ||
      typeof entry.payload !== "string" ||
      typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 1 ||
      (entry.drained !== undefined && typeof entry.drained !== "boolean") ||
      (entry.voided !== undefined && typeof entry.voided !== "boolean")
    ) throw new Error("owner queue entry malformed");
    // Drained/voided are fold views, never durable fields. Default
    // both false here; the boundary transaction re-derives drained
    // from durable owner-act receipts in `alreadyLoggedReceiptIds`.
    entries.push({
      channelOpenRecordId: entry.channelOpenRecordId,
      channelId: entry.channelId,
      actId: entry.actId,
      seq,
      queueReceiptId: entry.queueReceiptId,
      payload: entry.payload,
      drained,
      voided,
    });
  }
  entries.sort((a, b) => a.seq - b.seq);
  for (let i = 0; i < entries.length; i++) {
    if (entries[i]!.seq !== i + 1) throw new Error("owner queue seq is not dense from 1");
  }
  return entries;
}

/** Derive reconciliations in the LedgerPrefix micro-USD shape from
 *  durable owner-act spend-reconciliations (chain tips by append
 *  order). Malformed payloads are dropped (never asserted) — a
 *  dispatch whose reconciliation cannot be read stays unreconciled
 *  (unknown arm), fail-closed. */
export function deriveReconciliations(prefix: readonly Rec[]): LedgerPrefix["reconciliations"] {
  const out: { targetId: string; component: string; acceptedUsdMicro: number; classSplit: { initialUsdMicro: number; recoveryUsdMicro: number } | null }[] = [];
  for (const r of prefix) {
    if (r.kind !== "owner-act" || r.op !== "spend-reconciliation") continue;
    const p = (r.payload ?? null) as Rec | null;
    if (p === null || typeof p !== "object" || Array.isArray(p)) continue;
    const targetId = typeof p.targetId === "string" ? p.targetId : null;
    const component = typeof p.component === "string" ? p.component : null;
    // Serialised-vs-scaled money domain (§14.13, cycle-21 fold):
    // the durable payload carries `acceptedUsd` as a canonical
    // DECIMAL STRING in USD units (≤6 fraction digits); the scaled
    // micro-USD integer is derived by EXACT decimal conversion
    // (never binary float). A numeric `acceptedUsdMicro` is the
    // already-scaled form. Anything finer than micro refuses.
    const accepted = typeof p.acceptedUsdMicro === "number" && Number.isSafeInteger(p.acceptedUsdMicro) && p.acceptedUsdMicro >= 0
      ? p.acceptedUsdMicro
      : typeof p.acceptedUsd === "string"
        ? canonicalUsdToMicro(p.acceptedUsd)
        : null;
    if (targetId === null || component === null || accepted === null) continue;
    let classSplit: { initialUsdMicro: number; recoveryUsdMicro: number } | null = null;
    const cs = (p.classSplit ?? null) as Rec | null;
    if (cs !== null && typeof cs === "object" && !Array.isArray(cs)) {
      const i0 = typeof cs.initialUsdMicro === "number" && Number.isSafeInteger(cs.initialUsdMicro) && cs.initialUsdMicro >= 0 ? cs.initialUsdMicro
        : typeof cs.initialUsd === "string" ? canonicalUsdToMicro(cs.initialUsd) : null;
      const r0 = typeof cs.recoveryUsdMicro === "number" && Number.isSafeInteger(cs.recoveryUsdMicro) && cs.recoveryUsdMicro >= 0 ? cs.recoveryUsdMicro
        : typeof cs.recoveryUsd === "string" ? canonicalUsdToMicro(cs.recoveryUsd) : null;
      if (i0 !== null && r0 !== null && i0 >= 0 && r0 >= 0 && i0 + r0 === accepted) {
        classSplit = { initialUsdMicro: i0, recoveryUsdMicro: r0 };
      }
    }
    out.push({ targetId, component, acceptedUsdMicro: accepted, classSplit });
  }
  return out;
}

/** Open spend-class-relayer fault callIds (faults minus
 *  dispositions). Any unreadable entry is dropped — the disputed
 *  arm is additive evidence, never invented. */
export function deriveDisputedCallIds(prefix: readonly Rec[]): ReadonlySet<string> {
  const dispositioned = new Set<string>();
  for (const r of prefix) {
    if (r.kind === "history-integrity-disposition" && typeof r.faultId === "string") dispositioned.add(r.faultId);
  }
  const out = new Set<string>();
  for (const r of prefix) {
    if (r.kind !== "history-integrity-fault") continue;
    if (typeof r.id === "string" && dispositioned.has(r.id)) continue;
    if (r.faultKind !== "spend-class-relayer") continue;
    const eid = typeof r.evidenceRefs === "string" ? [r.evidenceRefs] : Array.isArray(r.evidenceRefs) ? r.evidenceRefs : [];
    for (const e of eid) if (typeof e === "string") out.add(e);
    if (typeof r.affectedRecordId === "string") out.add(r.affectedRecordId);
  }
  return out;
}

/** Build the LedgerPrefix from the durable S5 prefix. */
export function ledgerPrefixFromLog(log: S5Log<never>): LedgerPrefix {
  const prefix = recordsOf(log);
  const byKind = (k: string) => prefix.filter((r) => r.kind === k);
  return {
    intents: byKind("dispatch-intent") as never,
    phases: byKind("intent-phase") as never,
    statements: [...byKind("usage-late-arrived"), ...byKind("usage-recovered")] as never,
    zeroCallClosures: byKind("zero-call-closure") as never,
    reconciliations: deriveReconciliations(prefix),
    disputedCallIds: deriveDisputedCallIds(prefix),
  };
}

/** Per-dispatch provider listings via the session door: returns
 *  { listings: sessionId -> requestIds (complete only), coverage }. */
export function deriveCoverageAndListing(
  log: S5Log<never>,
  transport: SessionQueryTransport,
  sinceMsFor: (sessionId: string) => number,
  nowMs: number,
): { providerListing: readonly string[]; coverage: readonly { facts: CoverageFacts; provider: ReturnType<typeof makeProviderSessionQuery> }[] } {
  const prefix = ledgerPrefixFromLog(log);
  void prefix;
  const query = makeProviderSessionQuery(transport, (sessionId) => ({
    sinceMs: sinceMsFor(sessionId), acquiredAtMs: nowMs,
  }));
  const intents = recordsOf(log).filter((r) => r.kind === "dispatch-intent");
  const coverage: { facts: CoverageFacts; provider: typeof query }[] = [];
  const allIds: string[] = [];
  // Review R2: fetch each session's listing FIRST with explicit
  // completeness, then derive that dispatch's facts against the
  // evidence for ITS session. An incomplete fetch never proves
  // zero-call coverage; a complete empty listing does.
  const listingBySession = new Map<string, { requestIds: readonly string[]; complete: boolean }>();
  for (const intent of intents) {
    const sessionId = typeof intent.sessionId === "string" ? intent.sessionId : "";
    if (sessionId === "" || listingBySession.has(sessionId)) continue;
    let evidence: { requestIds: readonly string[]; complete: boolean } = { requestIds: [], complete: false };
    try {
      const ev = fetchCompleteSessionListing(transport, sessionId, { sinceMs: sinceMsFor(sessionId), acquiredAtMs: nowMs });
      if (ev.complete) evidence = { requestIds: ev.requestIds, complete: true };
    } catch { /* incomplete stays {[], false}: coverage refuses */ }
    listingBySession.set(sessionId, evidence);
    for (const id of evidence.requestIds) if (!allIds.includes(id)) allIds.push(id);
  }
  for (const intent of intents) {
    const sessionId = typeof intent.sessionId === "string" ? intent.sessionId : "";
    const dispatchId = typeof intent.dispatchId === "string" ? intent.dispatchId : "";
    if (sessionId === "" || dispatchId === "") continue;
    const evidence = listingBySession.get(sessionId) ?? { requestIds: [] as readonly string[], complete: false };
    const derived = deriveDispatchFacts(prefix, dispatchId, evidence);
    if (derived === null) continue;
    coverage.push({ facts: derived.coverage, provider: query });
  }
  return { providerListing: allIds, coverage };
}

/* ============================ auditor spawner ============================ */

/** Collect framed submissions from an auditor session file:
 *  assistant text blocks (in append order), each block its own
 *  submission buffer. Non-text / unreadable lines are skipped
 *  (transport failures downstream, never invented evidence). */
export function collectSessionSubmissions(sessionPath: string): Buffer[] {
  let text: string;
  try { text = readFileSync(sessionPath, "utf8"); } catch { return []; }
  const out: Buffer[] = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    let entry: Rec;
    try { entry = JSON.parse(line) as Rec; } catch { continue; }
    if (entry.type !== "message") continue;
    const msg = (entry.message ?? null) as Rec | null;
    if (msg === null || msg.role !== "assistant" || !Array.isArray(msg.content)) continue;
    for (const block of msg.content as Rec[]) {
      if (block?.type === "text" && typeof block.text === "string" && block.text !== "") {
        out.push(Buffer.from(block.text, "utf8"));
      }
    }
  }
  return out;
}

/** AttemptRunner-backed AuditorSpawner: runs one auditor session
 *  per assignment against ONLY the snapshot bytes (delivered via
 *  the session file — the runner spawns with ignored stdio, so the
 *  session JSONL is the submission channel). The runner is async;
 *  this synchronous door drives it by awaiting completion before
 *  returning — dispatchAuditors is synchronous, so production
 *  wiring must use the async variant below. This sync export is a
 *  fail-closed stub: without the async bridge it spawns nothing
 *  (incomplete), never fabricates submissions. */
export function makeAttemptRunnerAuditorSpawnerSyncRefused(): AuditorSpawner {
  return {
    runAuditor() {
      throw new Error("AttemptRunner auditor spawner is async — use makeAttemptRunnerAuditorSpawner (awaited at the cycle door)");
    },
  };
}

/** Async auditor spawner over AttemptRunner. `runAuditor` awaits
 *  the attempt exit, then collects the session file's framed text
 *  submissions. Delivery is by FILE (audit-fix 2): the snapshot
 *  bytes + target digest + endpoint are written ATOMICALLY
 *  (tmp+fsync+rename, 0600) into sessionsDir beside the session
 *  file BEFORE the spawn, and the AttemptTask is bound via
 *  promptDigest over the snapshot bytes (the runner's frozen-pin
 *  freshness gate). The workerCommand contract reads those files;
 *  an unwritable/unverifiable delivery refuses BEFORE any spawn
 *  (incomplete, never fabricated). */
export function makeAttemptRunnerAuditorSpawner(args: {
  runner: AttemptRunner;
  episodeId: string;
  sessionsDir: string;
  worktreePath?: string;
  timeoutMs?: number;
  /** Per-cycle namespace (manifest id / cycle) making every auditor
   *  session, snapshot and meta path unique to this cycle. Reusing a
   *  bare assignment path across cycles would resume the prior cycle's
   *  transcript in the CLI and re-collect its submissions. */
  namespace?: string;
}): AuditorSpawner & {
  runAuditorAsync(a: Parameters<AuditorSpawner["runAuditor"]>[0]): Promise<readonly Buffer[]>;
} {
  const runAuditorAsync = async (a: {
    assignmentId: string; model: string; endpoint: string;
    snapshotBytes: Buffer; targetDigest: string; attempt: number;
  }): Promise<readonly Buffer[]> => {
    const ns = args.namespace !== undefined && args.namespace !== ""
      ? `${args.namespace.replace(/[^A-Za-z0-9._-]/g, "-")}-`
      : "";
    const stem = `auditor-${ns}${a.assignmentId}-a${a.attempt}`;
    const sessionPath = join(args.sessionsDir, `${stem}.jsonl`);
    // Fresh-run isolation (review R3): a pre-existing transcript at the
    // namespaced path means a prior crashed attempt — resuming it would
    // leak prior context/submissions into this cycle. Refuse pre-spawn.
    {
      const { existsSync: existsNow } = await import("node:fs");
      if (existsNow(sessionPath)) {
        throw new Error(`auditor session path already exists for this cycle namespace (refusing resume leak): ${sessionPath}`);
      }
    }
    // (audit-fix 2) Snapshot delivery BEFORE spawn: snapshot bytes +
    // target digest + endpoint, atomically (tmp+fsync+rename, 0600)
    // beside the session file; the task binds promptDigest over the
    // snapshot bytes so the runner freshness gate ties the spawn to
    // the exact snapshot. Delivery failure refuses pre-spawn.
    const { mkdirSync, writeFileSync, renameSync, readFileSync: rdSync, chmodSync } = await import("node:fs");
    const { openSync, fsyncSync, closeSync } = await import("node:fs");
    mkdirSync(args.sessionsDir, { recursive: true, mode: 0o700 });
    const deliver = (name: string, bytes: Buffer): string => {
      const dest = join(args.sessionsDir, name);
      const tmp = `${dest}.tmp-${process.pid}`;
      const fd = openSync(tmp, "w", 0o600);
      try { writeFileSync(fd, bytes); fsyncSync(fd); } finally { closeSync(fd); }
      renameSync(tmp, dest);
      try { chmodSync(dest, 0o600); } catch { /* best-effort hardening */ }
      if (!rdSync(dest).equals(bytes)) throw new Error("auditor snapshot delivery verification failed");
      return dest;
    };
    const snapshotPath = deliver(`${stem}.snapshot`, a.snapshotBytes);
    const digestHex = a.targetDigest.replace(/^sha256:/, "");
    if (!/^[0-9a-f]{64}$/.test(digestHex)) throw new Error("auditor targetDigest malformed");
    const metaPath = deliver(`${stem}.meta.json`, Buffer.from(JSON.stringify({
      assignmentId: a.assignmentId, endpoint: a.endpoint, model: a.model,
      targetDigest: a.targetDigest, snapshotPath,
    }), "utf8"));
    void metaPath;
    const snapshotDigest = createHash("sha256").update(a.snapshotBytes).digest("hex");
    if (snapshotDigest !== digestHex) throw new Error("auditor snapshot bytes do not match targetDigest (pre-spawn refuse)");
    const task: AttemptTask = {
      episodeId: args.episodeId,
      taskId: `auditor-${a.assignmentId}`,
      session: sessionPath,
      model: a.model,
      // The delivered one-shot prompt is constructed by the CLI from
      // these exact bytes; binding its digest here therefore binds the
      // worker's actual prompt, not merely an unused metadata field.
      promptDigest: snapshotDigest,
      env: {
        TRE_AUDITOR_SNAPSHOT_PATH: snapshotPath,
        TRE_AUDITOR_META_PATH: metaPath,
        TRE_AUDITOR_TARGET_DIGEST: a.targetDigest,
        TRE_AUDITOR_ENDPOINT: a.endpoint,
        TRE_AUDITOR_ASSIGNMENT_ID: a.assignmentId,
      },
      ...(args.worktreePath !== undefined ? { worktreePath: args.worktreePath } : {}),
    };
    const handle = await args.runner.run(task);
    const timeoutMs = args.timeoutMs ?? 120_000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error("auditor session timeout")), timeoutMs); });
    let exit: { code: number | null; signal: NodeJS.Signals | null };
    try {
      exit = await Promise.race([handle.exited, timedOut]);
    } catch (raceErr) {
      // (audit-fix 7) Timeout: STOP the worker through the runner and
      // require positive termination evidence before returning [] —
      // never start a retry while the prior worker still runs.
      try {
        const stopped = await args.runner.stop({ session: sessionPath, attemptId: handle.attemptId });
        if (!stopped.stopped) {
          throw new AuditorTerminationUnprovenError(`stop unproven after timeout (groupStatus=${stopped.groupStatus})`);
        }
      } catch (stopErr) {
        if (stopErr instanceof AuditorTerminationUnprovenError) throw stopErr;
        throw new AuditorTerminationUnprovenError(stopErr instanceof Error ? stopErr.message : "stop failed after timeout");
      }
      throw raceErr instanceof Error ? raceErr : new Error("auditor session timeout");
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
    if (exit.code !== 0) {
      // A failed auditor session is incomplete evidence (never a
      // fabricated submission) — return nothing; dispatch retries.
      return [];
    }
    return collectSessionSubmissions(sessionPath);
  };
  return {
    runAuditor() {
      // Synchronous door: the cycle runs synchronously, so hosts
      // pre-collect via runAuditorAsync and inject a sync spawner
      // over the collected set (see precollectAuditorSubmissions).
      throw new Error("async spawner: pre-collect submissions before dispatchAuditors");
    },
    runAuditorAsync,
  };
}

/** Pre-collect auditor submissions for a manifest's assignments by
 *  running each auditor session to completion BEFORE the
 *  synchronous dispatch. Returns a synchronous spawner serving the
 *  collected buffers (attempt-keyed); an assignment that failed to
 *  produce a session serves [] (incomplete → one retry).
 *
 *  Attempt 2 is collected LAZILY (Audit 6): the synchronous door
 *  cannot await, so attempt-2 sessions are started on first use
 *  via a fire-and-forget prefetch only when attempt 1 served
 *  nothing framed — mirroring dispatch's own retry trigger (its
 *  framed-completion test: at least one framed receipt). A
 *  completed attempt 1 never spawns attempt 2. */
export async function precollectAuditorSubmissions(args: {
  spawner: { runAuditorAsync(a: Parameters<AuditorSpawner["runAuditor"]>[0]): Promise<readonly Buffer[]> };
  assignments: readonly { assignmentId: string; model: string; endpoint: string }[];
  snapshotBytes: Buffer;
  targetDigest: string;
}): Promise<AuditorSpawner> {
  const { captureSubmission } = await import("../findings/receipts.js");
  const collected = new Map<string, readonly Buffer[]>();
  const pending = new Map<string, Promise<readonly Buffer[]>>();
  const collect = (asg: { assignmentId: string; model: string; endpoint: string }, attempt: number): Promise<readonly Buffer[]> => {
    const key = `${asg.assignmentId}#${attempt}`;
    const existing = pending.get(key);
    if (existing !== undefined) return existing;
    const p = (async () => {
      try {
        return await args.spawner.runAuditorAsync({
          assignmentId: asg.assignmentId, model: asg.model, endpoint: asg.endpoint,
          snapshotBytes: args.snapshotBytes, targetDigest: args.targetDigest, attempt,
        });
      } catch (e) {
        // Termination uncertainty is fatal to collection: the prior
        // worker may still be alive, so attempt 2 must not start.
        if (e instanceof AuditorTerminationUnprovenError) throw e;
        return [];
      }
    })();
    pending.set(key, p);
    return p;
  };
  const framedComplete = (bufs: readonly Buffer[]): boolean =>
    bufs.some((b) => { try { return captureSubmission(b).klass === "framed"; } catch { return false; } });
  for (const asg of args.assignments) {
    const bufs = await collect(asg, 1);
    collected.set(`${asg.assignmentId}#1`, bufs);
    if (!framedComplete(bufs)) {
      // Only an incomplete attempt 1 spawns attempt 2 (mirrors
      // dispatch's retry trigger); a completed attempt 1 never
      // spawns — no eager amplification (Audit 6).
      const b2 = await collect(asg, 2);
      collected.set(`${asg.assignmentId}#2`, b2);
    }
  }
  return {
    runAuditor(a) {
      const direct = collected.get(`${a.assignmentId}#${a.attempt}`);
      if (direct !== undefined) return direct;
      // Attempt 2 first use before its prefetch landed: serve []
      // (incomplete — honest, never fabricated); the prefetch
      // result lands for any later cycle.
      return [];
    },
  };
}

/* ============================ norm / P13 seam ============================ */

/** Folded norm states (normId -> state) + open norm-ratification
 *  blockers from the P13 channel. Incomplete replay (complete:
 *  false) fails CLOSED: every norm reads drafted-open. */
export async function deriveNormSeam(
  log: S5Log<never>,
  episodeId: string,
  channel: Pick<EscalationChannel, "pendingStatus"> | null,
): Promise<{ normStates: Record<string, string>; openP13Blockers: readonly string[] }> {
  const prefix = recordsOf(log).filter((r) => r.kind === "norm-created" || r.kind === "norm-transition");
  const folded = foldNorms(prefix, { episodeId });
  const normStates: Record<string, string> = {};
  if (folded.ok) {
    for (const [id, view] of folded.norms) normStates[id] = view.state;
  } else {
    // Fail closed: an unfolded norm history cannot prove any norm
    // resolved — surface each created norm as drafted (open).
    for (const r of prefix) {
      if (r.kind === "norm-created" && typeof r.normId === "string") normStates[r.normId] = "drafted";
    }
  }
  let openP13Blockers: string[] = [];
  if (channel !== null) {
    try {
      const status = await channel.pendingStatus();
      if (status.complete) {
        openP13Blockers = status.open
          .filter((e) => e.blocker === "norm-ratification" && e.episodeId === episodeId)
          .map((e) => e.escalationId);
      } else {
        // Incomplete replay cannot prove zero open blockers.
        openP13Blockers = status.open
          .filter((e) => e.blocker === "norm-ratification" && e.episodeId === episodeId)
          .map((e) => e.escalationId);
        if (openP13Blockers.length === 0) openP13Blockers = ["unreadable-p13-replay"];
      }
    } catch {
      openP13Blockers = ["unreadable-p13-replay"];
    }
  }
  return { normStates, openP13Blockers };
}

/** Apply resolved norm-ratification answers from the channel's
 *  durable log: each resolution whose `note` carries the exact
 *  typed answer JSON (§14.11.4) for a still-open-then-resolved
 *  norm-ratification blocker is CAS-validated against the folded
 *  norm state and appended as an owner transition. Prose notes
 *  never parse; voided CAS appends nothing. Returns the count of
 *  transitions appended. The channel log is read through the
 *  host-supplied `readChannelLog` door (the channel's own replay
 *  source) — pending() holds only opens, so resolutions are read
 *  from the durable lines directly. */
export async function applyResolvedRatifications(args: {
  log: S5Log<never>;
  episodeRoot: string;
  episodeId: string;
  readChannelLog: () => Promise<readonly unknown[]>;
  now: () => number;
}): Promise<number> {
  let lines: readonly unknown[];
  try { lines = await args.readChannelLog(); } catch { return 0; }
  // Index raises (blocker + evidence request) and resolutions.
  // Snapshot discipline: every line is read ONCE through own-data
  // descriptors — a hostile carrier (throwing getter) drops that
  // ONE line, never throws raw into the caller (Audit 2).
  const raises = new Map<string, { episodeId: string; blocker: string; evidence: readonly string[] }>();
  const resolutions: { ref: string; by: string; note?: string; decision: string }[] = [];
  const snapLine = (raw: unknown): Rec | null => {
    try {
      if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
      const o: Rec = {};
      for (const k of Reflect.ownKeys(raw as object)) {
        if (typeof k !== "string") return null;
        const d = Object.getOwnPropertyDescriptor(raw as object, k);
        if (d === undefined || !d.enumerable || !("value" in d)) return null;
        o[k] = d.value;
      }
      return o;
    } catch { return null; }
  };
  for (const raw of lines) {
    const o = snapLine(raw);
    if (o === null) continue;
    if (o.kind === "escalation" && typeof o.escalationId === "string") {
      raises.set(o.escalationId, {
        episodeId: typeof o.episodeId === "string" ? o.episodeId : "",
        blocker: typeof o.blocker === "string" ? o.blocker : "",
        evidence: Array.isArray(o.evidence) ? (o.evidence as unknown[]).filter((x): x is string => typeof x === "string") : [],
      });
    } else if (o.kind === "resolution" && typeof o.ref === "string") {
      resolutions.push({
        ref: o.ref,
        by: typeof o.by === "string" ? o.by : "",
        note: typeof o.note === "string" ? o.note : undefined,
        decision: typeof o.decision === "string" ? o.decision : "",
      });
    }
  }
  let applied = 0;
  for (const res of resolutions) {
    const raised = raises.get(res.ref);
    if (raised === undefined || raised.blocker !== "norm-ratification" || raised.episodeId !== args.episodeId) continue;
    if (res.note === undefined || res.by === "") continue;
    const request = parseNormRatificationRequest(raised.evidence);
    if (request === null) continue;
    const outcome = applyRatificationAnswerText({
      log: args.log, episodeRoot: args.episodeRoot, episodeId: args.episodeId,
      answerText: res.note, request,
      authority: res.by, channel: `p13:${res.ref}`, now: args.now,
    });
    if (outcome === "applied") applied += 1;
  }
  return applied;
}

/** Apply ONE resolved ratification answer text against the folded
 *  norm state (CAS-validated). Returns "applied" | "voided" |
 *  "unparseable" | "refused:<code>". Exported for the host door
 *  that reads resolution notes off the channel. */
export function applyRatificationAnswerText(args: {
  log: S5Log<never>;
  episodeRoot: string;
  episodeId: string;
  answerText: string;
  request: { blockerId: string; normId: string; expectedRevision: number; options: readonly string[] };
  authority: string;
  channel: string;
  now: () => number;
}): string {
  const prefix = recordsOf(args.log).filter((r) => r.kind === "norm-created" || r.kind === "norm-transition");
  const folded = foldNorms(prefix, { episodeId: args.episodeId });
  if (!folded.ok) return `refused:fold-${folded.failure.code}`;
  const current = folded.norms.get(args.request.normId);
  if (current === undefined) return "refused:unknown-norm";
  const parsed = parseNormRatificationAnswer(args.answerText, {
    blockerId: args.request.blockerId, normId: args.request.normId,
    expectedRevision: args.request.expectedRevision,
    options: ["ratify", "reject", "revise"],
  });
  const application = applyNormRatificationAnswer(parsed, current);
  if (application.status === "voided") return "voided";
  if (application.status === "reissue") return "reissue";
  const transitionId = mintUlid();
  const envelope = {
    id: mintUlid(), ts: args.now(), episodeId: args.episodeId,
    channel: args.channel, sessionRef: null,
  };
  const publicationLog: NormPublicationLog = {
    append: (rec) => {
      // Snapshot-first publication is handled inside
      // publishNormTransition; here append the act + transition as
      // one unit through the log's append door.
      args.log.append(rec as never);
    },
    appendGroup: () => { throw new Error("group publication not used for single ratification"); },
    hasRecord: (id) => recordsOf(args.log).some((r) => r.id === id),
  };
  const anchoredText = application.draft.to === "ratified"
    ? readAnchoredText(args.episodeRoot, current)
    : undefined;
  const result = publishNormTransition(publicationLog, args.episodeRoot, {
    envelope, transitionId,
    normId: application.draft.normId,
    from: application.draft.from, to: application.draft.to,
    expectedRevision: application.draft.expectedRevision,
    dispositionBy: "owner", authority: args.authority,
    ...(anchoredText !== undefined ? { anchoredText } : {}),
    supersedes: current.supersedes,
    current,
  });
  return result.status === "published" ? "applied" : result.status === "refused" ? `refused:${result.code}` : "refused:published-group";
}

function readAnchoredText(episodeRoot: string, norm: NormStateView): string {
  // The anchored text is the norm's doc file bytes (the locant's
  // document) — ratification snapshots exactly those bytes.
  try {
    return readFileSync(join(episodeRoot, norm.doc), "utf8");
  } catch {
    return `${norm.doc}:${norm.anchor}`;
  }
}

/* ============================ repeated host driver ============================ */

export interface GraphCycleInputs {
  readonly taskId: string;
  readonly implementerModel: string;
  readonly implementerFamily: string | null;
  /** Graph-declared convergence target (workspace-relative). Empty
   *  or unreadable refuses at manifest open (fail-closed). */
  readonly targetPath: string;
  /** Graph-declared auditor assignments. Empty refuses at open. */
  readonly assignments: ConvergenceCycleRequest["assignments"];
}

export interface DriveConvergenceArgs {
  readonly log: S5Log<never>;
  readonly episodeRoot: string;
  readonly episodeId: string;
  readonly graph: EpisodeGraph;
  readonly inputs: GraphCycleInputs;
  readonly authority: string;
  readonly grantedBy: string;
  readonly runner: AttemptRunner | null;
  readonly sessionsDir: string;
  readonly worktreePath?: string;
  readonly transport?: SessionQueryTransport;
  readonly channel: EscalationChannel | null;
  readonly now?: () => number;
  /** Caller-supplied asserted completions (test wiring): when set,
   *  auditor dispatch is skipped and these settle the round. */
  readonly assertedCompletions?: ConvergenceCycleRequest["completions"];
  readonly assertedSubmissions?: ConvergenceCycleRequest["auditorSubmissions"];
  readonly manifestOpenOverrides?: Partial<ConvergenceCycleDeps["manifestOpen"]>;
  /** Durable channel-log door for resolved-ratification
   *  application (the same source the P13 channel replays). */
  readonly readChannelLog?: () => Promise<readonly unknown[]>;
  /** (audit-fix 5) Fresh durable owner-queue view supplier: returns
   *  the FULL queue entries (identity + canonical payload +
   *  drained/voided). Absent ⇒ queueUnproven (fail-closed open). */
  readonly readQueueEntries?: () => Promise<import("../findings/queue.js").QueueEntry[]>;
  readonly logLine: (line: string) => void;
}

/** Drive graph-enabled convergence: repeat cycles (next cycle =
 *  max standing cycle + 1) until a terminal verdict
 *  (converged/needs-owner/budget-exhausted) or a refusal. Each
 *  cycle's inputs are derived fresh from the durable prefix. */
/** Step B disc1 M1: an ENABLED driver that ran zero cycles (prior
 *  log already at maxCycles) returns null from driveGraphConvergence
 *  — indistinguishable from "disabled" unless the call site, which
 *  already knows enablement is non-null, synthesizes the refusal.
 *  Exported for direct pinning. */
export function enabledButNoCycleOutcome(): ConvergenceCycleResult {
  return { status: "refused", reason: "convergence enabled but no cycle ran (prior log already at maxCycles)" };
}

/** Step B disc4 m1 (extracted for direct pinning): run the
 *  enabled driver at a call site. A throw reads refused (never
 *  propagates to API callers) AND is disclosed via `logThrow`
 *  (disc5 minor: disclosure must not be silently dropped);
 *  a null return (zero cycles ran) synthesizes the refusal. */
export async function runEnabledConvergence(
  drive: () => Promise<ConvergenceCycleResult | null>,
  logThrow?: (message: string) => void,
): Promise<ConvergenceCycleResult> {
  try {
    const out = await drive();
    return out ?? enabledButNoCycleOutcome();
  } catch (e) {
    try { logThrow?.(`convergence-cycle:threw:${e instanceof Error ? e.message.slice(0, 120) : String(e)}`); } catch { /* disclosure is best-effort */ }
    return { status: "refused", reason: "convergence driver threw" };
  }
}

export async function driveGraphConvergence(args: DriveConvergenceArgs): Promise<ConvergenceCycleResult | null> {
  const enablement = convergenceFromGraph(args.graph);
  if (enablement === null) return null;
  const now = args.now ?? (() => Date.now());
  const transport = args.transport ?? failClosedSessionTransport;
  let last: ConvergenceCycleResult | null = null;
  for (let guard = 0; guard < enablement.budgetPolicy.maxCycles + 1; guard++) {
    const prefix = recordsOf(args.log);
    // (audit-fix 6) Restart selection: an admit WITHOUT a boundary
    // is an INCOMPLETE cycle — reconcile/complete IT (the cycle's
    // standing-record path), never skip to max+1. Two open admits
    // or an open admit behind a later closed cycle is ambiguous
    // history ⇒ refuse (elapsed stays unknown, fail-closed).
    const cycleNums = [...new Set(prefix.filter((r) => r.kind === "cycle" && typeof r.cycle === "number").map((r) => r.cycle as number))].sort((a, b) => a - b);
    const admits = new Set(prefix.filter((r) => r.kind === "cycle" && r.phase === "admit" && typeof r.cycle === "number").map((r) => r.cycle as number));
    const bounded = new Set(prefix.filter((r) => r.kind === "cycle-boundary" && typeof r.cycle === "number").map((r) => r.cycle as number));
    const openAdmits = [...admits].filter((c) => !bounded.has(c)).sort((a, b) => a - b);
    if (openAdmits.length > 1) {
      args.logLine(`convergence-cycle:refused:ambiguous-open-admits:${openAdmits.join(",")}`);
      return { status: "refused", reason: `ambiguous-open-admits:${openAdmits.join(",")}` };
    }
    const nextCycle = openAdmits.length === 1
      ? openAdmits[0]!
      : cycleNums.reduce((m, c) => Math.max(m, c), 0) + 1;
    if (nextCycle > enablement.budgetPolicy.maxCycles && openAdmits.length === 0) break;
    // Genesis anchor: the partition computes over a DURABLE record.
    // On an empty log the cycle's own bootstrap policy publication
    // (ensureDurablePolicy — the same door the cycle runs first)
    // lands the policy-revision, and the partition anchors on that
    // tail. Never an empty anchor (wave-start refuses it).
    if (prefix.length === 0) {
      ensureDurablePolicy(args.log as never, args.episodeRoot, args.episodeId,
        enablement.desiredConvergence, args.authority, now, [] as never);
    }
    const prefixNow = recordsOf(args.log);
    const computedOver = prefixNow.length > 0 ? String(prefixNow[prefixNow.length - 1]!.id ?? "") : "";
    const ledgerPrefix = ledgerPrefixFromLog(args.log);
    void ledgerPrefix;
    const sinceBySession = (sessionId: string): number => {
      const intent = prefix.find((r) => r.kind === "dispatch-intent" && r.sessionId === sessionId);
      return intent !== undefined && typeof intent.ts === "number" ? (intent.ts as number) : 0;
    };
    const { providerListing, coverage } = deriveCoverageAndListing(args.log, transport, sinceBySession, now());
    // Apply resolved ratifications BEFORE the seam reads norm
    // states (a resolved answer advances the fold for this cycle).
    if (args.readChannelLog !== undefined) {
      try {
        const n = await applyResolvedRatifications({
          log: args.log, episodeRoot: args.episodeRoot, episodeId: args.episodeId,
          readChannelLog: args.readChannelLog, now,
        });
        if (n > 0) args.logLine(`convergence-norm-ratifications-applied:${n}`);
      } catch { /* application failures disclose via the seam (open) */ }
    }
    const normSeam = await deriveNormSeam(args.log, args.episodeId, args.channel);
    const manifestOpen = {
      lock: makeNamespaceLockDoor(),
      aclProbe: makePlatformAclProbe(),
      attestedDedicatedEuid: (() => {
        const v = verifyAttestation(args.episodeRoot, typeof process.geteuid === "function" ? process.geteuid() : -1);
        return v.ok ? v.attestedDedicatedEuid : null;
      })(),
      ...(args.manifestOpenOverrides ?? {}),
    };
    // Auditor collection is intentionally absent here. The cycle is
    // first prepared through its durable admission/partition/manifest
    // boundary below; only a `prepared` result may authorize spawning.
    // With asserted completions, preparation is skipped and the
    // synchronous asserted-input cycle runs as before.
    const makeDeps = (cov: typeof coverage, listing: typeof providerListing, lp: typeof ledgerPrefix): ConvergenceCycleDeps => ({
      log: args.log as never,
      episodeRoot: args.episodeRoot,
      episodeId: args.episodeId,
      manifestOpen,
      admitClosed: {
        budgetPolicy: enablement.budgetPolicy,
        dispatchFacts: [],
        cycleLevelUsdMicro: 0,
        coverage: cov,
        ledgerPrefix: lp,
        providerListing: listing,
      },
      bootSample: () => realBootSample(),
      now,
    });
    const deps: ConvergenceCycleDeps = makeDeps(coverage, providerListing, ledgerPrefix);
    // (audit-fix 5) Fresh durable queue view per cycle. An injected
    // reader wins; otherwise the standard episode queue log beside
    // the caller's findings log is replayed. Missing file = proven
    // empty; unreadable/malformed = queueUnproven (never empty).
    const readQueue = args.readQueueEntries ?? (async () => {
      const findingsPath = (args.log as unknown as { opts?: { path?: unknown } }).opts?.path;
      if (typeof findingsPath !== "string" || findingsPath === "") throw new Error("owner queue path unresolvable");
      return readOwnerQueueEntries(join(resolve(dirname(findingsPath)), "owner-queue.jsonl"));
    });
    let queueFullEntries: import("../findings/queue.js").QueueEntry[] | undefined;
    let queueUnproven = false;
    try {
      queueFullEntries = await readQueue();
      if (!Array.isArray(queueFullEntries)) { queueFullEntries = undefined; queueUnproven = true; }
    } catch { queueFullEntries = undefined; queueUnproven = true; }
    const request: ConvergenceCycleRequest = {
      cycle: nextCycle,
      ...(queueFullEntries !== undefined ? { queueFullEntries } : {}),
      ...(queueUnproven ? { queueUnproven: true } : {}),
      taskId: args.inputs.taskId,
      baseCommit: args.graph.policy?.baseCommit ?? "",
      targetPath: args.inputs.targetPath,
      desiredPolicy: enablement.desiredConvergence,
      authority: args.authority,
      assignments: args.inputs.assignments,
      implementerModel: args.inputs.implementerModel,
      implementerFamily: args.inputs.implementerFamily,
      auditorSubmissions: [...(args.assertedSubmissions ?? [])],
      // Asserted completions are cycle-keyed: only THIS cycle's
      // completions settle this round (later cycles' completions
      // would duplicate attempt-1 → unclean).
      completions: (args.assertedCompletions ?? []).filter((c) => c.cycle === nextCycle),
      partitionPrefix: prefixNow as never,
      computedOverRecordId: computedOver,
      admitted: true,
      normStates: normSeam.normStates,
      openP13Blockers: normSeam.openP13Blockers,
    };
    let cc: ConvergenceCycleResult;
    try {
      if (args.runner !== null && args.assertedCompletions === undefined) {
        // Durable admission/partition/manifest first. A denied cycle
        // returns budget-exhausted here and spawns nothing.
        const prepared = prepareConvergenceCycle(deps, request);
        if (prepared.status !== "prepared") {
          cc = prepared;
        } else {
          const asyncSpawner = makeAttemptRunnerAuditorSpawner({
            runner: args.runner, episodeId: args.episodeId, sessionsDir: args.sessionsDir,
            namespace: `${prepared.manifest.id}-c${nextCycle}`,
            ...(args.worktreePath !== undefined ? { worktreePath: args.worktreePath } : {}),
          });
          const collectedSpawner = await precollectAuditorSubmissions({
            spawner: asyncSpawner,
            assignments: prepared.manifest.assignments,
            snapshotBytes: prepared.snapshotBytes,
            targetDigest: prepared.targetDigest,
          });
          // Review R1: spend/coverage evidence goes stale across auditor
          // collection (the runner emits dispatch intents meanwhile).
          // Re-derive ledger + coverage from the CURRENT durable prefix
          // and complete against the refreshed evidence — new intents
          // without coverage proof then read unknown at completion.
          const refreshedPrefix = recordsOf(args.log);
          const refreshedSince = (sessionId: string): number => {
            const intent = refreshedPrefix.find((r) => r.kind === "dispatch-intent" && r.sessionId === sessionId);
            return intent !== undefined && typeof intent.ts === "number" ? (intent.ts as number) : 0;
          };
          const refreshed = deriveCoverageAndListing(args.log, transport, refreshedSince, now());
          const refreshedLedger = ledgerPrefixFromLog(args.log);
          const completionDeps: ConvergenceCycleDeps = {
            ...makeDeps(refreshed.coverage, refreshed.providerListing, refreshedLedger),
            auditorDispatch: { spawner: collectedSpawner } as unknown as ConvergenceCycleDeps["auditorDispatch"],
          };
          cc = completePreparedConvergenceCycle(completionDeps, request);
        }
      } else {
        cc = runConvergenceCycle(deps, request);
      }
    } catch (e) {
      args.logLine(`convergence-cycle:threw:${e instanceof Error ? e.message.slice(0, 120) : String(e)}`);
      return { status: "refused", reason: "threw" };
    }
    last = cc;
    args.logLine(`convergence-cycle:${cc.status === "refused" ? `refused:${cc.reason}` : cc.status}`);
    if (cc.status !== "continue") break;
    // continue: next iteration derives the next cycle number.
    if (args.assertedCompletions === undefined && args.runner === null) break;
  }
  return last;
}

/** Settlement gate over the injected transport's complete listing
 *  (Step 2): issued settlements require provider membership when a
 *  transport is wired; absent transport the gate is open (the
 *  emission door's pre-Step-2 posture, disclosed by callers).
 *  `resolveSession` maps a callId to its dispatch's provider
 *  session (from the durable intent-phase prefix); the gate then
 *  fetches that session's COMPLETE listing and checks membership.
 *  Any doubt (unknown call, incomplete listing, transport throw)
 *  refuses — the settlement stays open/unknown (Step 2). */
export function makeSettlementGate(
  transport: SessionQueryTransport | null,
  sinceMsFor: (sessionId: string) => number,
  nowMs: () => number,
  resolveSession: (callId: string) => string | null,
): ((callId: string) => { ok: boolean; detail: string }) | null {
  if (transport === null) return null;
  return (callId: string) => {
    const sessionId = resolveSession(callId);
    if (sessionId === null || sessionId === "") {
      return { ok: false, detail: "settlement gate: call session unresolvable (stays open/unknown)" };
    }
    let listing: readonly string[] = [];
    try {
      const ev = fetchCompleteSessionListing(transport, sessionId, {
        sinceMs: sinceMsFor(sessionId), acquiredAtMs: nowMs(),
      });
      if (!ev.complete) return { ok: false, detail: `settlement gate: provider listing incomplete (${ev.detail})` };
      listing = ev.requestIds;
    } catch (e) {
      return { ok: false, detail: `settlement gate: provider listing threw (${e instanceof Error ? e.message : String(e)})` };
    }
    return settleIssuedGate(callId, listing);
  };
}

export interface HostEpisodeOptions {
  /** Episodes root (S4). Default: ~/.tre/episodes via defaultEpisodesRoot. */
  episodesRoot?: string;
  /** Path to graph.json. When absent, `graph` is required and the S4
   *  scaffold is created idempotently (createEpisodeLayout). */
  graphPath?: string;
  graph?: EpisodeGraph;
  /** The task this supervisor loop drives (exactly one, M2). */
  taskId: string;
  /** Grant identity for every gate request + journal record (§14.7). */
  grantedBy: string;
  /** Worker session file. Default: <episode>/sessions/<taskId>.jsonl. */
  sessionPath?: string;
  /** Steer file for the loop's SteerPort + the executor's nudge pushes.
   *  Default: <episode>/steer.jsonl. */
  steerPath?: string;
  /** Worker spawn command override (default `tre.`). */
  workerCommand?: string;
  /** Step B2: leading argv prepended to every worker spawn (e.g. the CLI
   *  entry path when workerCommand is node). */
  workerArgs?: string[];
  /** Step B2: worker steer file — injected as `--steer-file <path>` into
   *  worker spawns (the worker drains it live; §14.2 transcript dedup). */
  workerSteerFile?: string;
  /** W1-C1 (audit cycle W1): the task's WORKING TREE. The worker spawns
   *  with this cwd and the acceptance evidence (identity, gate run,
   *  artifact digests) is measured HERE — never in the episode dir.
   *  Absent = the loop still runs, but the identity is disclosed as
   *  dirty-unknown: the episode dir is not the task's tree. */
  worktreePath?: string;
  /** P9 merge port (docs/16 §0.6): the integration branch the merge
   *  advances — a SINGLE git branch-name element matching
   *  ^[A-Za-z0-9][A-Za-z0-9._-]*$ (P12's SAFE_ID grammar — the SAME
   *  shape P12's context validator admits; slash-containing names like
   *  `integrate/ep1` are refused up front, NEVER a worker started for
   *  an integration that can only halt at `context:episodeBranch` —
   *  P9 audit cycle-2 F4). PRESENT = the
   *  host injects the compose loop's merge port: the planner's `merge`
   *  action routes to integrateTestedCandidate against `worktreePath`
   *  (which must be the git repo holding both the episode branch and
   *  the agent/** task branches). ABSENT = the port is not injected and
   *  the executor's `merge-unwired` refusal remains the behavior
   *  (docs/15 §3 — an un-wired merge is still a hard refusal). */
  episodeBranch?: string;
  /** P9 audit cycle-2 F3: operator-raised baseline for the integration
   *  executionSeq. A terminal act-unknown outcome SPENDS its seq forever
   *  (P12 refuses to replay it — docs/16 §2 the recovery is a NEW
   *  identity), so a journal-derived count alone can never reach past a
   *  stuck terminal. The host logs the exact remedy per activation;
   *  setting this field is the operator's authorization to start above
   *  the spent seq (e.g. after reconciling whether the CAS landed).
   *  ABSENT = derived from the journal (count of acked merge outcomes). */
  integrationSeqBump?: number;
  /** Loop-structure cap (docs/18 §3). */
  maxIterations?: number;
  /** Host sink (stderr by default). Never throws into the loop. */
  log?: (line: string) => void;
  /** P13/B-F1 (audit cycle P16): the delivery ACT for escalations
   *  (docs/19 §5/§6 — `makeTelegramDeliver(bridge)` is the one
   *  consumer). Before this the channel was built WITHOUT deliver/read:
   *  every raise returned `delivery:{ok:false,error:"port-missing:deliver"}`
   *  while the loop journalled the escalation as acked — the human was
   *  never asked (B-F1), and restart lost the pending view (B-F2).
   *  Absent = records are appended and the MISSING delivery is
   *  disclosed on the host log, never presented as delivered. */
  escalationDeliver?: DeliverPort["deliver"];
  /** P20c3-F1 (audit cycle 2, finding 1): hardening knob — hold the
   *  takeover lock for this many ms AFTER the swap completes, so any
   *  contender that reclaimed the lock before our swap observes the
   *  lease's fresh bytes or the lock's bumped 30s steal window. The
   *  primary defense is the post-swap lock-stamp ownership fence; this
   *  is the belt. Default 0 = no hold (pre-P20c3 behavior). */
  leaseSwapHoldMs?: number;
  /** G2 dispatch pins (additive, opt-in): frozen pin set for this
   *  episode's dispatches. When PRESENT, the host wires the runner
   *  freshness gate (fold-backed) and binds pins+promptDigest into
   *  every attempt intent. ABSENT = pre-G2 behavior (pinless tasks;
   *  intake refuses norm-unpinned fail-closed for citing findings). */
  normPins?: NormPinWire[];
  /** Norms S5 log path for the freshness fold. Default:
   *  <epPath>/findings.jsonl (the episode S5 log). */
  normsLogPath?: string;
  /** G3-6 (skeleton, additive opt-in): when PRESENT, after the
   *  compose loop the host runs ONE convergence cycle (admit
   *  FIXTURE -> partition -> manifest-open -> receipts -> boundary
   *  protocol -> verdict) over the episode S5 log. ABSENT = no
   *  convergence-cycle behavior (pre-G3-6 host behavior, unchanged).
   *  Admit/closed are G4-real producers (G4d) —
   *  see convergence-cycle.ts header. */
  convergenceCycle?: {
    /** Doors; manifestOpen.lock/aclProbe DEFAULT to the real platform
     *  doors (makeNamespaceLockDoor / makePlatformAclProbe) when
     *  omitted — callers may still inject test doubles. attestedDedicatedEuid
     *  comes from provisioning (provisioning.ts); absent attestation
     *  refuses every open (fail closed, by contract). */
    readonly deps: Omit<ConvergenceCycleDeps, "log" | "episodeRoot" | "episodeId" | "manifestOpen"> & {
      readonly manifestOpen?: Partial<ConvergenceCycleDeps["manifestOpen"]>;
    };
    readonly request: Omit<ConvergenceCycleRequest, "cycle">;
    readonly cycle: number;
  };
  /** Graph-enabled convergence inputs (additive): derived auditor
   *  assignments + target for the repeated driver. ABSENT = the
   *  driver derives none (open refuses fail-closed). */
  convergenceInputs?: GraphCycleInputs;
  /** Provider session transport for coverage evidence. ABSENT =
   *  fail-closed incomplete (coverage never reads complete). */
  providerSessionTransport?: SessionQueryTransport;
  /** Phase B fleet stream (docs/23 §5): per-episode `tre-fleet/1` envelope
   *  stream at events/fleet.jsonl, observed via FleetObserver (hard tail
   *  cap inside the observer — docs/23 §3.4). Default ON when absent:
   *  the stream is a DERIVED, regenerable projection that never touches
   *  the durable sources, and every observer call on this path is
   *  disclosure-only (fire-and-forget; a throwing/slow observer can never
   *  affect scheduling or episode behavior). `fleet: false` opts out
   *  entirely (no observer, no file — byte-identical pre-Phase-B behavior);
   *  `fleet: { fleetObserverFactory }` is the in-process test seam.
   *  accept-fix doc minor: an EMPTY object `{}` enables observation
   *  exactly like omission (it selects the default observer; only
   *  `false` disables) — documented so `{}` is never mistaken for an
   *  opt-out. */
  fleet?: boolean | { fleetObserverFactory?: (episodeDir: string) => FleetObserverLike };
}

/** Structural FleetObserver seam (host wiring): the real FleetObserver
 *  satisfies it; test doubles need only these four methods. */
export interface FleetObserverLike {
  watchWorker(workerId: string, sessionFile: string, opts?: { taskId?: string; staleAfterMs?: number }): void;
  refresh(opts?: { processRunning?: boolean; now?: number; staleAfterMs?: number }): Promise<unknown>;
  emitDecision(id: string, decision: Record<string, unknown>, opts?: { workerId?: string; taskId?: string; now?: number }): Promise<unknown>;
  unwatchWorker(workerId: string): void;
  watchedWorkers(): string[];
}

export interface HostEpisodeResult {
  result: SupervisorResult;
  episodePath: string;
  /** Step B audit3 MAJOR: graph-enabled convergence outcome when
   *  the repeated driver ran (null = driver not run / disabled).
   *  Callers MUST NOT report success unless this is "converged"
   *  when convergence was enabled. */
  convergence?: ConvergenceCycleResult | null;
  /** Cumulative steer stats (host-reported, never authority). */
  steerStats: { linesRead: number; injected: number; malformed: number };
  /** P16 (audit cycle, docs/19 §6): the park ACT as the loop dispatched it
   *  — the SAME closure behind `dispatch.park` (state write + durable
   *  escalation + disclosure), exposed so tests can pin the handler's
   *  contract. The planner's `park` SEED fires only for a LIVE worker &&
   *  !ownershipProvable && !ambiguousExternalEffect — a predicate the
   *  compose loop never produces (it always sends the worker stopped
   *  between turns), so the loop path cannot drive the handler in a test.
   *  NEVER call while the episode is running; it is for the finished/
   *  stopped episode and for regression tests of the park handler.
   *
   *  P9 audit cycle-1 F1 REMOVED the `mergeTask` seam this field used to
   *  sit beside: the closure acted AFTER the episode lease was released
   *  (the outer `finally` runs before the caller receives the result),
   *  stayed callable after parked/escalation-exhausted, and bypassed the
   *  loop's intent protocol. Integration now dispatches IN the loop via
   *  the operator-declared `integration: { trigger: 'on-finish' }`
   *  config (docs/16 §0.6) — under the lease, with the loop's intent
   *  pairing — and test/host-merge-port.test.ts drives that real route. */
  parkTask: () => Promise<void>;
}

// ─── Helpers ───────────────────────────────────────────────────────────────

const now = () => Date.now();

/** W1-M7 preserve-aside (M2 audit c5): MOVE `statePath` to the first free
 *  `<statePath>.unreadable-<ts>[.N]` and return that name. `now()` is
 *  millisecond-granular and the three aside sites can fire for the same base
 *  in the same ms, so the name must be claimed ATOMICALLY. `link` is the
 *  POSIX primitive that does it: it fails with EEXIST when the name is
 *  taken, so a second writer cannot slip in between the probe and the move
 *  the way the old check-then-`rename` did (`rename` REPLACES its target,
 *  silently destroying the earlier preserved bytes). EEXIST is the ONLY
 *  tolerated probe failure; any OTHER `link` error (a filesystem without
 *  hardlink support, a cross-device aside, a vanished source) is NOT proof
 *  the name is free, so the probe stops and falls back to the old plain
 *  `rename` (same filesystem in practice — keep it simple). Bounded: `cap`
 *  probes, then the plain-rename fallback, never a hang. Throws when the
 *  fallback move itself fails OR the random tail exhausts (source then stays
 *  in place, nothing destroyed) — the caller logs the honest
 *  "preserve failed — NOTHING overwritten". cap must be >= 1.
 *  PRECONDITION: every caller holds the episode lease (acquired before all
 *  three call sites — runHostEpisode and runScheduledHostEpisode), so the
 *  probe→rename window on the fallback path has no second writer. */
export async function preserveAside(statePath: string, ts: number = now(), cap = 500): Promise<string> {
  if (cap < 1) throw new RangeError(`preserveAside: cap must be >= 1 (got ${cap})`); // cap=0 would skip every deterministic name (M2 audit c5c R1)
  const stem = `${statePath}.unreadable-${String(ts)}`;
  let probeMode = false; // sticky once link() proves unusable (see below)
  for (let n = 0; n < cap; n++) {
    const candidate = n === 0 ? stem : `${stem}.${String(n)}`;
    if (!probeMode) {
      try {
        await link(statePath, candidate); // atomic claim: EEXIST = taken
        // The link holds the bytes under the claimed name; drop the original
        // name. A failed unlink leaves BOTH names — the bytes are preserved
        // either way, so it is not a preserve failure.
        await unlink(statePath).catch(() => {});
        return candidate;
      } catch (e) {
        if ((e as NodeJS.ErrnoException)?.code === "EEXIST") continue; // try the next candidate
        // link() is unusable here (no-hardlink filesystem, cross-device,
        // a directory source — EPERM on both): a non-EEXIST error proves
        // NOTHING about the candidate, so switch to occupancy-probe mode for
        // all remaining candidates instead of blindly renaming (a plain
        // rename REPLACES a taken name — that silently destroyed a same-ms
        // first copy, M2 audit c5 finding).
        probeMode = true;
      }
    }
    if (await asideTaken(candidate)) continue; // occupied: try the next name
    // No hardlink primitive here: check-then-rename is the best available.
    // The lease serializes episode writers, so the probe->rename window has
    // no second writer (M2 audit c4 note).
    await rename(statePath, candidate);
    return candidate;
  }
  // Cap exhausted (>=cap asides of one base in one ms): never rename onto a
  // name that has not been probed free — a plain `${stem}.${cap}` rename
  // WOULD overwrite an existing aside (M2 audit c5 finding). Random tail:
  // re-roll and probe until free. On exhaustion (all 8 rolls taken — with
  // fair 32-bit randomness a ~2^-256 event, or a hostile/degenerate
  // Math.random), THROW instead of renaming: the source stays in place and
  // nothing is destroyed; callers catch and log the honest
  // "preserve failed — NOTHING overwritten" (M2 audit c5c F1).
  for (let r = 0; r < 8; r++) {
    const last = `${stem}.${String(cap)}.${Math.floor(Math.random() * 4294967296).toString(36)}`;
    if (await asideTaken(last)) continue;
    await rename(statePath, last);
    return last;
  }
  throw new Error(`preserveAside: every deterministic name (cap=${cap}) and all 8 random tail candidates are occupied — refusing to overwrite (source kept at ${statePath})`);
}

/** Is `p` already claimed? lstat success = taken; ENOENT = free; any OTHER
 *  stat error counts as taken (conservative: step aside to the next name). */
async function asideTaken(p: string): Promise<boolean> {
  try { await lstat(p); return true; } catch (e) { return (e as NodeJS.ErrnoException)?.code !== "ENOENT"; }
}

function assertId(v: string, what: string): string {
  if (typeof v !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(v)) {
    throw new Error(`host: ${what} must be a safe, non-empty path component (got ${JSON.stringify(v)})`);
  }
  return v;
}

/** Graph acceptance (string criteria) → the P14 spec shape. */
export function acceptanceSpecFrom(graph: TaskAcceptance | undefined): TaskAcceptanceSpec {
  return {
    criteria: (graph?.criteria ?? []).map((id) => ({ id, kind: "deterministic" as const, required: true })),
    requiredChecks: graph?.requiredChecks ?? [],
    artifacts: graph?.artifacts ?? [],
  };
}

/** Outcome of a shell run. `cause` is the CLOSED reason the process ended
 *  (W1-M2, audit cycle W1): "exit" = normal exit (code holds it),
 *  "signal" = killed by a signal (code holds the signal name),
 *  "timeout" = the timeout fired and the whole process GROUP was killed,
 *  "spawn-error" = the child never started. `code` is only the numeric
 *  exit code when cause === "exit"; -1 otherwise. Conflating timeout and
 *  signal into exit=-1 mislabeled evidence, so the cause is carried. */
interface ShellResult {
  code: number;
  stdout: string;
  stderr: string;
  cause: "exit" | "signal" | "timeout" | "spawn-error" | "escaped-writer";
  signal?: string;
  /** W4-A1 (audit cycle W4): true when FULL-capture (opts.maxBytes) hit
   *  the cap and STOPPED collecting — the returned stdout is NOT the
   *  complete output. Observation paths must treat this as fail-closed;
   *  tail-mode callers never see it (undefined). */
  truncated?: boolean;
  /** W6 (audit cycle W5 follow-up): set ONLY in `hashStdout` mode — the
   *  SHA-256 (hex) of EVERY stdout byte the child wrote, with no cap and
   *  no stored copy (constant memory). ABSENT when the stream was cut
   *  short (timeout / signal / spawn-error): an unaccounted prefix is
   *  never handed out as a digest, so callers must treat its absence as
   *  fail-closed. */
  stdoutDigest?: string;
}

/** The git/gate execution environment (W2-M5, audit cycle W2): ONE
 *  env for every tree-touching command — the policy gate and the
 *  identity observation must see the SAME git the worker's tree does.
 *  Inheriting the full process env leaked unrelated vars into the gate
 *  (and made the gate's git disagree with the observed git whenever the
 *  ambient config differed); inheriting NOTHING broke git's need for
 *  HOME. This is the deliberate middle: minimal, identical on both
 *  paths, with the system-config read suppressed (the sandbox cannot
 *  read /etc/gitconfig, and host-level git config must not bend the
 *  observation either way). */
export const GIT_ENV: NodeJS.ProcessEnv = {
  PATH: process.env["PATH"] ?? "/usr/bin:/bin",
  ...(process.env["HOME"] !== undefined ? { HOME: process.env["HOME"] } : {}),
  // accept-fix (audit accept-fix): the host gate runs under this MINIMAL env,
  // so no ambient TMPDIR/PYTHONPYCACHEPREFIX survives (the compiled probe
  // showed both absent) and a gate that mkdtemps / writes .pyc under
  // /tmp dies EPERM under the sandbox while the worker's own env worked.
  // Supply an explicit, writable, host-approved temp/cache location that
  // lives OUTSIDE the measured worktree (os.tmpdir()), so gate scratch
  // never enters the artifact identity. Git isolation below is retained.
  TMPDIR: tmpdir(),
  PYTHONPYCACHEPREFIX: join(tmpdir(), "tre-gate-pycache"),
  GIT_CONFIG_NOSYSTEM: "1",
  // MG-C4 (audit cycle-4, scenario global-config): NOSYSTEM alone still
  // reads $HOME/.gitconfig (and its include.path chain) — a gate that
  // mutates the invoking user's global config bends the effective
  // semantics of every observed command AND the gate itself while the
  // layout digest (which binds only repo-local files) never moves.
  // Pin the global slot to /dev/null: the observation runs with repo-
  // local config as the ONLY config source (same contract as merge.ts).
  // GIT_CONFIG_GLOBAL is honoured by git >= 2.32; NOSYSTEM covers the
  // system slot on all versions.
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_TERMINAL_PROMPT: "0",
  GIT_PORCELAIN: "1",
  // P9 audit cycle-2 F1: replacement refs silently REDIRECT object
  // interpretation (`git replace <cand> <safe>` made every observation
  // describe substituted content while the raw candidate stayed
  // different — proven). Every git run in this module resolves RAW
  // objects only; runObservedGit pins the CLI flag too.
  GIT_NO_REPLACE_OBJECTS: "1",
};

/** MG-C4-A3 (A3 BUG-tracked-eol): the empty tree's well-known OID.
 *  `GIT_ATTR_SOURCE` points git's attribute interpreter at a TREE
 *  object instead of the working tree's .gitattributes chain — the
 *  EMPTY tree carries no attributes, so every built-in conversion
 *  (text/eol/ident/export-ignore, no filter pin touches those) is
 *  pinned to identity FOR THAT COMMAND. Probe (git 2.54, this cycle):
 *  a candidate commit containing `base.txt text eol=crlf` made
 *  `worktree add` materialize CRLF bytes (≠ the raw blob), and post
 *  that, `status` read gate-rewritten CRLF bytes as CLEAN — exactly
 *  the stale-certification channel the A3 tracked-eol scenario rode.
 *  With GIT_ATTR_SOURCE=<empty tree> `worktree add` writes the RAW
 *  blob bytes and `status` compares raw (probe: " M base.txt"
 *  reappears). The empty tree is synthesised by git itself (cat-file
 *  -e succeeds on a fresh repo with no mktree), so no fixture is
 *  needed; a repo where it somehow cannot resolve fails the command
 *  — fail closed. An EMPTY env value is NOT a valid attr source
 *  (exit 128), hence the OID pin. */
export const EMPTY_TREE_OID = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

/** Run a command capturing output; never rejects (exit code + tails).
 *  W1-M2: the child is spawned detached as its OWN process group and a
 *  timeout SIGKILLs the GROUP (`kill(-pid)`), so backgrounded
 *  grandchildren (the `sleep 1000 & true` shape) die with it instead of
 *  surviving to mutate the observed tree while the harness only ever
 *  killed /bin/sh itself.
 *  W2-M4 (audit cycle W2): the group kill happens on EVERY exit path,
 *  not only the timeout — a grandchild that outlives a CLEAN exit-0
 *  shell mutated the tree after the "success" was recorded just as
 *  hard as one that outlived a timeout. ESRCH (group already reaped,
 *  the normal case) is fine.
 *  W4-A1 (audit cycle W4): the 16 KiB TAIL cap silently dropped the
 *  FRONT of `git status`/`git diff` output once a tree had enough dirt
 *  (PROVEN: 600 untracked files → exactly 16384 bytes returned, first
 *  files missing), so edits to files the cap had dropped never moved
 *  the digest — a PASS could be stamped on an identity blind to them.
 *  Observation callers now pass `maxBytes` for FULL capture: output is
 *  kept from the FRONT up to the cap, collection stops past it, and
 *  `truncated: true` fails the observation closed. Display/gate-log
 *  callers keep the 16 KiB tail (a truncated LOG is a display issue;
 *  a truncated IDENTITY is a soundness one). */
export function runShell(cmd: string, cwd: string, timeoutS = 60, opts?: { env?: NodeJS.ProcessEnv; maxBytes?: number; hashStdout?: boolean; stdin?: string }): Promise<ShellResult> {
  const maxBytes = opts?.maxBytes; // undefined = legacy 16KiB tail mode
  const hashMode = opts?.hashStdout === true; // W6: digest-only capture
  return new Promise((res) => {
    let child;
    try {
      child = spawn("/bin/sh", ["-c", cmd], { cwd, stdio: [opts?.stdin !== undefined ? "pipe" : "ignore", "pipe", "pipe"], detached: true, ...(opts?.env !== undefined ? { env: opts.env } : {}) });
    } catch (e) {
      res({ code: -1, stdout: "", stderr: String((e as Error)?.message ?? e), cause: "spawn-error" });
      return;
    }
    // accept-identity: host-supplied stdin (NUL-joined path lists for
    // `git check-ignore --stdin -z`) — argv would hit E2BIG / shell-quoting
    // limits on the 7k+-path ignored corpora this observation now handles.
    // Written host-side, then EOF; a write error (child exited early) is
    // swallowed — the close handler reports the child's real cause.
    if (opts?.stdin !== undefined && child.stdin) {
      child.stdin.on("error", () => {});
      child.stdin.end(opts.stdin, "utf8");
    }
    let stdout = "";
    let stderr = "";
    let truncated = false;
    let done = false;
    // W4-A1: full-capture mode buffers stdout chunks from the FRONT up
    // to maxBytes, then sets `truncated` and drains the rest (a
    // truncated identity fails closed upstream — nothing past the cap
    // is ever digested as if complete). Tail mode (no maxBytes) keeps
    // the legacy 16KiB-slice behavior for display/gate-log callers.
    const fullChunks: Buffer[] = [];
    // W6: hash mode digests every stdout byte as it streams (never
    // stored), so a diff of ANY size is fully bound at constant memory.
    const stdoutHash = createHash("sha256");
    let kept = 0;
    /** Resolve-once: composes the result, adding the full-capture stdout
     *  (and the truncated flag) in full mode, the tail string otherwise.
     *  `partial` passes the timeout/error case through untouched; in full
     *  mode the collected prefix is appended to it. */
    const finish = (r: ShellResult, partial = false) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (maxBytes !== undefined && !partial) res({ ...r, stdout: Buffer.concat(fullChunks).toString("utf8"), ...(truncated ? { truncated: true } : {}) });
      else if (maxBytes !== undefined) res({ ...r, stdout: r.stdout + Buffer.concat(fullChunks).toString("utf8"), ...(truncated ? { truncated: true } : {}) });
      else res(r);
    };
    const killGroup = () => {
      try { if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL"); else child.kill("SIGKILL"); }
      catch { try { child.kill("SIGKILL"); } catch { /* group already gone */ } }
    };
    // W11-A3 (audit cycle P16, finding A-M3): the leader's own exit was
    // observed but 'close' never fired (a setsid()-escaped grandchild
    // holds the inherited pipe), so the timer used to resolve a leader
    // that exited 0 as cause:"timeout"/code:-1 — the exact W1-M2
    // evidence mislabel re-created through the A-M2 escape. The cause is
    // now honest: a leader that already exited keeps ITS code/cause and
    // is disclosed with the escaped-writer marker.
    let leaderExit: { code: number | null; signal: string | null } | undefined;
    const timer = setTimeout(() => {
      if (!done) {
        killGroup();
        if (leaderExit !== undefined) {
          // Leader already exited; a pipe-holding escapee kept 'close'
          // from firing. Journal the leader's real outcome, disclosed.
          const le = leaderExit;
          finish({ code: le.code ?? -1, stdout: maxBytes !== undefined ? "" : stdout, stderr: stderr + "\n(escaped-writer: leader exited but a process outside its group held the pipe open to timeout)", cause: le.signal != null ? "signal" : "escaped-writer", ...(le.signal != null ? { signal: le.signal } : {}) }, true);
          return;
        }
        // Tail mode used to hand back the collected stdout on timeout;
        // finish() reproduces that from the closure in tail mode, and
        // prepends the collected prefix (marked truncated) in full mode.
        finish({ code: -1, stdout: maxBytes !== undefined ? "" : stdout, stderr: stderr + "\n(gate timeout: process group SIGKILLed)", cause: "timeout" }, true);
      }
    }, Math.max(1, timeoutS) * 1000);
    if (!child.stdout || !child.stderr) {
      // Defensive: spawn types the streams nullable once stdin is
      // conditionally piped; a null stream here is a spawn-shape fault
      // (fail closed, never a silent empty observation).
      try { child.kill("SIGKILL"); } catch { /* already gone */ }
      finish({ code: -1, stdout: "", stderr: "spawn-shape: stdout/stderr stream unavailable", cause: "spawn-error" });
      return;
    }
    if (hashMode) {
      // W6: digest-only capture — bytes flow into the hash and are
      // dropped; stdout is never accumulated (constant memory for a
      // diff of ANY size). No cap, so no `truncated` concept here.
      child.stdout.on("data", (d: Buffer) => { stdoutHash.update(d); });
    } else if (maxBytes !== undefined) {
      child.stdout.on("data", (d: Buffer) => {
        if (truncated) return; // drain past the cap
        if (kept + d.length <= maxBytes) { fullChunks.push(d); kept += d.length; }
        else { fullChunks.push(d.subarray(0, maxBytes - kept)); kept = maxBytes; truncated = true; }
      });
    } else {
      child.stdout.on("data", (d: Buffer) => { stdout = (stdout + d.toString()).slice(-16 * 1024); });
    }
    child.stderr.on("data", (d: Buffer) => { stderr = (stderr + d.toString()).slice(-16 * 1024); });
    child.on("error", (e) => { finish({ code: -1, stdout: maxBytes !== undefined ? "" : stdout, stderr: String((e as Error)?.message ?? e), cause: "spawn-error" }); });
    // W2-M4: the LEADER dying is the moment to reap the group — a
    // backgrounded grandchild inherits the stdout/stderr pipes, so
    // 'close' would never fire while it lives (the W1-M2 evidence
    // mislabel: an exit-0 gate journalled as a 120s timeout because a
    // lingering `sleep &` held the pipe open). Kill on 'exit'; 'close'
    // (all pipe writers gone) then resolves the result.
    // W3-A3 (disclosed trade-off): the group is killed the moment the
    // leader exits, so a gate that legitimately DAEMONIZES (spawns a
    // server meant to outlive the gate) has its child SIGKILLed silently
    // here. That is deliberate: the supervisor's tree must never have a
    // writer alive after the gate's identity was stamped — a persistent
    // service does not belong inside an acceptance gate.
    child.on("exit", (code, signal) => { leaderExit = { code: code ?? null, signal: signal ?? null }; killGroup(); });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      // W2-M4: the leader exited — the GROUP may still hold survivors
      // (grandchildren, or the shell exited but a bg job lingers).
      // Kill the group on the success path too; close (not exit) means
      // the stdio pipes are closed, so no surviving WRITER to the
      // buffers we are about to return.
      killGroup();
      if (code === null) finish({ code: -1, stdout, stderr, cause: "signal", ...(signal != null ? { signal: String(signal) } : {}) });
      // W6: the digest covers EVERY byte only on a normal exit — a
      // signal-killed stream stopped mid-flight, so no stdoutDigest.
      else finish({ code, stdout, stderr, cause: "exit", ...(hashMode ? { stdoutDigest: stdoutHash.digest("hex") } : {}) });
    });
  });
}

/** Durable per-evaluation artifact: append the observation, return its ref. */
async function appendEvidence(epPath: string, sha: string, text: string): Promise<string> {
  const dir = join(epPath, "acceptance");
  await mkdir(dir, { recursive: true });
  const p = join(dir, "evidence.jsonl");
  await appendFile(p, JSON.stringify({ at: new Date().toISOString(), sha, text }) + "\n", "utf8");
  return `acceptance/evidence.jsonl#${sha.slice(0, 12)}`;
}

/** SHA-256 of a file's content (the exists-true proof, EV4); undefined on IO error.
 *  W8-A1 (audit of the W5/W6 streaming work): this used a whole-file
 *  `readFile`, so a big artifact was slurped into memory (probe: a
 *  1.5 GiB artifact took 1546 MB RSS) and anything past Node's buffer
 *  limit THREW — which the caller mapped to `exists: false`, i.e. a
 *  PRESENT artifact was reported "proven missing" (probe: a 3 GiB file
 *  that exists → exists:false → incomplete verdict). Now streamed in
 *  64 KiB chunks: constant memory, no size limit. */
export async function fileDigest(path: string): Promise<string | undefined> {
  try {
    const st = await stat(path);
    if (!st.isFile()) return undefined;
    const h = createHash("sha256");
    const fh = await open(path, "r");
    try {
      const buf = Buffer.alloc(64 * 1024);
      let pos = 0;
      for (;;) {
        const { bytesRead } = await fh.read(buf, 0, Math.min(64 * 1024, Math.max(0, st.size - pos)), pos);
        h.update(buf.subarray(0, bytesRead));
        pos += bytesRead;
        if (bytesRead === 0 || pos >= st.size) break;
      }
    } finally {
      await fh.close();
    }
    return h.digest("hex");
  } catch {
    return undefined;
  }
}

/**
 * P16 — Real evidence collection for the acceptance evaluator. Runs the
 * episode's policy gate, observes the task's declared artifacts, and (when
 * the task names semantic criteria) asks a worker-judgment claim bound to
 * the observed identity. Every returned object is a TYPED EvaluateInput
 * fragment — the evaluator's fail-closed semantics mean a missing command
 * or unreadable artifact shows up as an honest fail/unknown, never as
 * fabricated proof.
 */
export interface AcceptEvidenceOptions {
  graph: EpisodeGraph;
  taskId: string;
  epPath: string;
  /** Working tree the gate + artifact observation run in. W1-C1 (audit
   *  cycle W1): when absent the identity falls back to baseCommit AND
   *  the fallback is DISCLOSED (the episode dir is not the task's tree —
   *  silently measuring it and stamping "clean @ baseCommit" was the
   *  critical mislabel). Callers pass the worker's worktreePath. */
  worktreePath?: string;
}

/** Observe the working tree's artifact identity (audit W1 M1/M4/minor-9,
 *  hardened W2-H1/H2, W3-A1). Fail-closed on every uncertain branch:
 *  - `git status` fails or times out       → the tree is DIRTY-UNKNOWN (a
 *    failed status can never stamp a tree clean);
 *  - CLEAN is only ever empty porcelain (untracked-files=all pinned,
 *    excludes disabled — a repo config can no longer hide files);
 *  - the dirty digest is CONTENT-bound on all three parts: `git
 *    write-tree` (the index's own content hash) + a config-pinned
 *    `git diff --binary HEAD` + the sha256 of every untracked file's
 *    content (W3-A1), so two different edits — tracked OR untracked —
 *    never collide and hostile repo diff config never bends it
 *    (W2-H1); unreadable untracked entries are
 *    disclosed in the digest (fail closed). */
/** Shell-quote one argv token for the /bin/sh -c route (single quotes;
 *  embedded single quotes re-emitted as '\''). Host-built argv only —
 *  but the observation command line is policy-critical, so it is quoted
 *  rather than interpolated. */
export function shellQuote(a: string): string {
  return `'${a.replace(/'/g, `'\\''`)}'`;
}

/** Run a git command for IDENTITY/CONTENT observation (W2-H1/H2, audit
 *  cycle W2): host policy-critical argv is EXPLICIT — host `-c`
 *  overrides beat a hostile repo's own .git/config (`git -c` has
 *  command-line precedence), pinning the observation so no repo-side
 *  config can bend it: `status.untrackedFiles=all` (a repo config
 *  `untrackedFiles=no` hid untracked files from porcelain),
 *  `core.excludesFile=/dev/null` (an ambient excludes file hid whole
 *  trees), `diff.ignoreSubmodules=none`, `--no-ext-diff` (an external
 *  diff driver rewrites the diff bytes), and sparse checkout OFF
 *  (skip-worktree entries hide on-disk deltas). The run gets the same
 *  minimal env (`GIT_ENV`) as the policy gate — the W1-era gate and
 *  observation inherited DIFFERENT things, so they could disagree about
 *  the same tree (the "clean gate passed @ dirty identity" shape). */
export async function runObservedGit(repo: string, args: string[], timeoutS = 30, opts?: { maxBytes?: number; hashStdout?: boolean; envExtra?: Record<string, string>; stdin?: string } | number): Promise<ShellResult> {
  // W7-A1 (audit of W6): the 4th param USED to be a bare `maxBytes`
  // number. A stale/untyped JS caller still passing a number would have
  // it treated as an OPTIONS OBJECT — i.e. `maxBytes` silently undefined
  // and the call falls back to the legacy 16 KiB TAIL, which is exactly
  // the W4-A1 blindness (PROVEN: 27300-byte status came back as 16384,
  // with `truncated` NOT set, so nothing failed closed). Coerce instead:
  // a numeric 4th arg is a maxBytes request, never a silent downgrade.
  const o: { maxBytes?: number; hashStdout?: boolean; envExtra?: Record<string, string>; stdin?: string } = typeof opts === "number" ? { maxBytes: opts } : (opts ?? {});
  const pinned = [
    "git",
    // P9 audit cycle-2 F1: replacement refs (refs/replace/*) REDIRECT
    // object interpretation — `git replace <cand-blob> <safe-blob>` made
    // `rev-parse HEAD`, `status`, and `ls-files` all describe the
    // SUBSTITUTED content while the raw candidate stayed UNSAFE (proven).
    // Every observed run resolves RAW objects only.
    "--no-replace-objects",
    "-c", "status.untrackedFiles=all",
    "-c", "core.excludesFile=/dev/null",
    "-c", "diff.ignoreSubmodules=none",
    "-c", "core.sparseCheckout=false",
    "-c", "core.sparseCheckoutCone=false",
    // R6-B1 (round-6 audit, repro .tre/review-probes/r6-observation-window.mjs):
    // `core.fsmonitor` is a repo-config-selected EXECUTABLE that every
    // index-touching command runs — it is NOT under core.hooksPath and
    // `--no-optional-locks` does not stop it. A helper that rewrites a
    // tracked file and answers "no changes" let the REAL-index reads that
    // follow the fresh status scan (ls-files, the staged check, write-tree)
    // observe a clean index over freshly modified bytes. The per-status/-diff
    // pins existed; every OTHER observed command was the open window. Pin
    // both caches off for EVERY runObservedGit invocation (cmd-line beats
    // config; the per-call duplicates are harmless).
    "-c", "core.fsmonitor=false",
    "-c", "core.untrackedCache=false",
    // R7-B2 (round-7 audit): `core.fileMode=false` makes EVERY worktree
    // comparison (status, diff, write-tree's stat refresh) ignore the
    // exec bit — a bare `chmod` on a tracked file stayed invisible to
    // status AND to every mode-carrying digest input (probes
    // .tre/review-probes/t5,t6: a child submodule poisoned with
    // `core.fileMode=false` hid a chmod from its own status AND from
    // the parent's aggregate scan; parent status went blind too).
    // Command-line pins propagate into the submodule child scan that
    // the parent's status spawns (probe t5: `git -c core.filemode=true
    // status` reported `M sub` over a child whose own config said
    // false), so forcing the bit here closes the config-poisoning route
    // for the WHOLE observed tree; walkChildEntries binds the on-disk
    // bit directly as a config-independent second channel.
    "-c", "core.fileMode=true",
    // MG-C4 (audit cycle-4, INCONCLUSIVE #1): the supervisor-side git
    // runs shared no hook pin, unlike merge.ts — a repo-local (or
    // gate-written) core.hooksPath made post-checkout/reference-
    // transaction hooks fire INSIDE observed commands (worktree add
    // checks files out; a reference-transaction hook sees every ref
    // operation). No observed command here consumes hook output, so
    // the hook surface is pinned closed for every invocation.
    "-c", "core.hooksPath=/dev/null",
    ...args,
  ];
  // W4-A1: identity/observation runs use FULL capture (front-kept) —
  // the 16 KiB display tail silently dropped the front of status/diff
  // output on dirty trees, blinding the digest to early entries. A cap
  // hit sets `truncated`, which observeIdentity fails CLOSED on;
  // nothing past the cap is ever digested as if complete.
  // W6: `hashStdout` replaces capture entirely for big streams — every
  // stdout byte is digested as it flows (constant memory, no cap), and
  // the digest is withheld on any cut-short stream.
  // W7-A2: hashStdout WINS over maxBytes when both are passed (probe
  // A4: the combo silently returned empty stdout WITH a digest, i.e. a
  // caller asking for a capped copy got no copy and no truncation flag).
  // Refuse the ambiguous combination rather than guess.
  if (o.maxBytes !== undefined && o.hashStdout === true) {
    throw new Error("host: runObservedGit maxBytes and hashStdout are mutually exclusive (a capped copy and a full digest cannot both be requested)");
  }
  // MG-C3-2 (cycle-3 audit): callers may add env vars (e.g.
  // GIT_INDEX_FILE for a throwaway observation index) on TOP of the
  // minimal GIT_ENV — the base stays minimal, only the named extras
  // are appended.
  const env = o.envExtra !== undefined ? { ...GIT_ENV, ...o.envExtra } : GIT_ENV;
  return runShell(pinned.map(shellQuote).join(" "), repo, timeoutS, { env, ...(o.maxBytes !== undefined ? { maxBytes: o.maxBytes } : {}), ...(o.hashStdout !== undefined ? { hashStdout: o.hashStdout } : {}), ...(o.stdin !== undefined ? { stdin: o.stdin } : {}) });
}

/** Observe the working tree's identity: HEAD sha + a digest of tracked
 *  content (the index, hashed as raw object content — the staged blob,
 *  NOT `git diff --cached` whose OUTPUT bytes depend on diff
 *  machinery/config) + the worktree change over HEAD + every untracked
 *  file's content (W3-A1).
 *  W2-H1: EVERY argv is scrubbed and env-unified; a failed observation
 *  fails CLOSED (dirty with the failure in the digest, never clean). */
/** p12c5 cycle-1 audit F2 (extended by cycle-2 audit F1): enumerate
 *  every filter driver defined in the repo — clean AND smudge AND
 *  `process` — and return argv that NEUTRALIZES conversion: `-c
 *  <driver>=cat` (identity, command-line precedence beats the exact
 *  repo key; the W11-A4 probe showed wildcards lose) plus
 *  `core.attributesFile=/dev/null`.
 *  C2-F1: git's `process` driver REPLACES clean+smudge when set (real
 *  git 2.54 probe: a process-only driver answered the clean query and
 *  a clean/smudge override left it standing), so enumerating only
 *  clean|smudge let a process driver keep rewriting bytes under a
 *  "neutralized" status. The regex covers all three; any driver we can
 *  observe gets pinned to identity. Returns null when the driver set
 *  is UNOBSERVABLE (failed/truncated enumeration): drivers we cannot
 *  enumerate may all be lying, so the caller must fail closed. Same
 *  policy observeIdentity applies to its diff digest. */
/** MG-C3-1 (cycle-3 audit, probe `gitdir-redirect` + `alternates-invalid`
 *  on real git 2.54): the gitdir and the object-store layout are part of
 *  what the gate MEASURED. A gate could `rm .git; ln -s <shadow>/.git
 *  .git` — every post-gate read then resolves against a shadow store
 *  that merely CONTAINS the candidate (rev-parse HEAD matched, status
 *  read clean, integration accepted bytes that were never tested in the
 *  certified worktree) — or write `objects/info/alternates` (the local
 *  object dir is ALWAYS consulted, so a bogus entry is a silent warning
 *  and a real one is an object-confusion door for every later consumer).
 *  Snapshot the layout content (streamed, bounded memory, fail-closed
 *  on unreadable-vs-missing flips) pre-gate and re-verify post-gate:
 *  ANY change disqualifies the verdict. */
async function gitLayoutDigest(gitdir: string, common: string, worktreeDir: string): Promise<string> {
  const h = createHash("sha256");
  // MG-C4-1 (cycle-2 verifier, repros/A2): the OBJECT LAYOUT alone is
  // not the whole interpretation state. Probe evidence: a gate writing
  // `git config core.symlinks false` (or extensions.worktreeConfig, or
  // core.hooksPath for the CAS in merge.ts) into the SHARED common
  // config passed the digest and retargeted/neutralized the
  // post-gate observation (symlink→regular-file swap read clean), and a
  // `reference-transaction` hook under a gate-installed core.hooksPath
  // fired DURING the CAS update-ref and forged the merged branch. The
  // digest therefore binds every file that can change what a git read
  // MEANS: pointers, alternates, HEAD, config (worktree AND common —
  // repo-local config is the trust boundary but it must be the SAME
  // trust boundary pre- and post-gate), info/exclude + info/attributes
  // (conversion inputs), and every worktree admin dir (config,
  // config.worktree, gitdir) under the common dir.
  // MG-C4-A3 (cycle-3 A3 audit) extends the path set with the four
  // interpretation files the A3 probe showed were NOT bound:
  //  - common/config.worktree (scenario `main-config-worktree`: with
  //    extensions.worktreeConfig on, the PRIMARY worktree reads
  //    <common>/config.worktree, which only linked worktrees' copies
  //    were covered before — a write there bent merge.ts's semantics
  //    under an unmoving digest);
  //  - shallow (scenario `shallow`: writing <common>/shallow grafts
  //    history traversal — merge-base/ancestor answers change while
  //    HEAD/tree/digest stay identical);
  //  - objects/info/commit-graph (the cached history graph redirects
  //    traversal just like shallow);
  //  - the MATERIALIZED dot-git pointer in the gate worktree (scenario
  //    `dotgit-symlink`: `rm .git; ln -s <copy> .git` kept every
  //    resolved path equal; the pointer file itself was bound nowhere).
  const files = [
    join(worktreeDir, ".git"),
    join(gitdir, "HEAD"),
    join(gitdir, "objects", "info", "alternates"),
    join(common, "objects", "info", "alternates"),
    join(gitdir, "objects", "info", "commit-graph"),
    join(common, "objects", "info", "commit-graph"),
    join(gitdir, "commondir"),
    join(gitdir, "gitdir"),
    join(gitdir, "config"),
    join(common, "config"),
    join(gitdir, "config.worktree"),
    join(common, "config.worktree"),
    join(gitdir, "shallow"),
    join(common, "shallow"),
    join(gitdir, "info", "exclude"),
    join(common, "info", "exclude"),
    join(gitdir, "info", "attributes"),
    join(common, "info", "attributes"),
  ];
  // MG-C4-A3 (scenario `object-symlink`): the OBJECT STORE's own
  // topology is part of the identity — copying the objects aside and
  // replacing `objects` with a symlink to the copy left every read
  // answering normally (initially identical bytes) while severing the
  // store from its hash-path: a later in-place write to the copy
  // forges content under unchanged OIDs. Bind directory-vs-symlink
  // (and the link target string) for both object dirs.
  for (const d of [join(gitdir, "objects"), join(common, "objects")]) {
    try {
      const lst = await lstat(d);
      if (lst.isSymbolicLink()) {
        let tgt = "unreadable";
        try { tgt = await readlink(d); } catch { /* fail-stable marker */ }
        h.update(`dirlink:${d}->${tgt}\n`);
      } else if (lst.isDirectory()) {
        h.update(`dir:${d}\n`);
      } else {
        h.update(`nondir:${d}:${String(lst.mode)}\n`);
      }
    } catch {
      h.update(`dir-missing:${d}\n`);
    }
  }
  // Worktree admin dirs: enumerated through readdir so a NEWLY created
  // worktree registration also moves the digest (its absence-then-
  // presence sequence is caught by the per-entry digest below; the
  // directory listing itself is folded in first).
  // Cycle-3 F1 (genuine-overlap interference, corrected): the registry
  // LISTING and OTHER worktrees' admin files are EXCLUDED from this
  // gate's layout digest. Two concurrent honest gates in one repo each
  // `worktree add`/`remove` their own candidate tree mid-flight; the
  // shared `<common>/worktrees/` churn (a sibling registration appearing
  // and vanishing between this gate's snapshots) moved this digest and
  // denied clean candidates with `git-layout-drift-post-gate` (proven
  // under parallel load — the sibling's gate evidence was clean while
  // the loser's read drift). A sibling admin dir cannot bend THIS
  // gate's interpretation: git resolves this checkout through its OWN
  // admin dir (`gitdir`/`commondir` pointers, bound below) and the
  // shared files above (common config/info/objects) — another
  // worktree's HEAD/config is never consulted for this tree. What
  // STAYS bound (the attack surface the digest exists for): THIS
  // gate's own admin dir files, the dot-git pointer, commondir, both
  // configs, info/exclude+attributes, alternates, shallow,
  // commit-graph, and the object-store topology. A gate that creates
  // or rewrites ANOTHER worktree's admin dir still moves nothing here —
  // and gains nothing: that dir does not interpret this gate's tree.
  let wtNames: string[] = [];
  try { wtNames = (await readdir(join(common, "worktrees"))).sort(); } catch { wtNames = []; }
  for (const wt of wtNames) {
    // Bind only the admin dir that resolves to THIS worktreeDir (its
    // `gitdir` file names this checkout's .git pointer). Siblings are
    // enumerated but contribute NOTHING — not even a presence line:
    // a sibling registration appearing/vanishing between snapshots is
    // exactly the concurrent-gate churn (proven deterministic drift:
    // the loser's snapshot listed the winner's gate registration, the
    // post-gate snapshot did not).-folding sibling presence would
    // reintroduce the interference; presence is not interpretation.
    let isOwn = false;
    try {
      const gd = (await readFile(join(common, "worktrees", wt, "gitdir"), "utf8")).trim();
      isOwn = resolve(gd, "..") === worktreeDir || gd === join(worktreeDir, ".git");
    } catch { isOwn = false; }
    if (!isOwn) continue;
    h.update(`worktrees:${wt}:own\n`);
    files.push(
      join(common, "worktrees", wt, "gitdir"),
      join(common, "worktrees", wt, "config"),
      join(common, "worktrees", wt, "config.worktree"),
      join(common, "worktrees", wt, "HEAD"),
    );
  }
  for (const f of files) {
    // MG-C4-A3 (scenario `config-symlink`): binding CONTENT alone let a
    // gate replace a digested file with a SYMLINK to an identical copy —
    // open() follows the link, the digest never moved, and the file
    // became a mutable interpretation dependency pointing wherever the
    // gate likes. Bind the lstat TYPE first: a regular file's content,
    // a symlink's TARGET STRING (never read through a link), anything
    // else its mode. Regular→symlink (or symlink retarget) moves the
    // digest even when the bytes behind it are identical.
    let lst: Awaited<ReturnType<typeof lstat>> | null = null;
    try { lst = await lstat(f); } catch { lst = null; }
    if (lst === null) {
      h.update(`missing\0:${f}\0`); // a vanished file MUST move the digest
      continue;
    }
    if (lst.isSymbolicLink()) {
      let tgt = "unreadable";
      try { tgt = await readlink(f); } catch { /* fail-stable marker */ }
      // MG-C5-A2 (round-2 audit, repros/A3/audit-existing-attr-link.mjs):
      // binding the link TEXT alone let a pre-existing `.git/info/attributes
      // -> <external>` symlink keep its text while the GATE rewrote the
      // external target to `base.txt text eol=crlf` — same digest, bent
      // interpretation (info/attributes wins over GIT_ATTR_SOURCE and the
      // CRLF-mask forgery integrated). A digested symlink is CONSUMED
      // through its target, so fingerprint the CONSUMED bytes: resolve the
      // full indirection (realpath — ancestor indirection included) and
      // hash the target's bytes, folding in the link text (retargeting
      // still moves the digest) and the resolved path. Unresolvable
      // (dangling/ELOOP/unreadable target) is its OWN marker — never the
      // same value a readable target hashes to, so an unreadable-vs-
      // readable flip always moves the digest (fail closed). RESIDUAL:
      // the target racing back-and-forth BETWEEN the two digests is the
      // documented single-late-writer window, not new exposure here.
      h.update(`link\0${tgt}\0`);
      let real: string | null = null;
      try { real = await realpath(f); } catch { real = null; }
      if (real === null) {
        h.update("unresolvable");
      } else {
        try {
          const rl = await lstat(real);
          if (!rl.isFile()) {
            h.update(`nonreal:${String(rl.mode)}`);
          } else {
            const fh = await open(real, "r");
            try {
              const buf = Buffer.alloc(64 * 1024);
              for (;;) {
                const { bytesRead } = await fh.read(buf, 0, buf.length, null);
                if (bytesRead === 0) break;
                h.update(buf.subarray(0, bytesRead));
              }
            } finally {
              await fh.close();
            }
            h.update(`real:${real}`);
          }
        } catch {
          h.update("unreadable-target"); // fail closed on open/read races
        }
      }
      h.update(`\0:${f}\0`);
      continue;
    }
    if (!lst.isFile()) {
      h.update(`nonfile\0${String(lst.mode)}\0:${f}\0`);
      continue;
    }
    try {
      const fh = await open(f, "r");
      try {
        const buf = Buffer.alloc(64 * 1024);
        for (;;) {
          const { bytesRead } = await fh.read(buf, 0, buf.length, null);
          if (bytesRead === 0) break;
          h.update(buf.subarray(0, bytesRead));
        }
        h.update(`\0:${f}\0`);
      } finally {
        await fh.close();
      }
    } catch {
      h.update(`missing\0:${f}\0`); // fail closed on open/read races
    }
  }
  // MG-C4-A3 (scenario `include-config`): a gate editing a file PULLED
  // IN by `include.path`/`includeIf` changed the EFFECTIVE config while
  // every on-disk digested path stayed byte-identical — path-binding
  // cannot close a transitive dependency it cannot enumerate. Bind the
  // EFFECTIVE values of every setting that bends observation or the CAS:
  // hooks, ignore-case, eol/symlinks/sparse, fsmonitor, worktreeConfig,
  // attributesFile/excludesFile, partial clone (promisor re-fetches
  // "missing" objects), unpacked limit, and the index/version knobs.
  // The read uses the SAME pinned argv (runObservedGit) and fails
  // closed: an unreadable effective config is never "unchanged".
  const effKeys = [
    "core.hooksPath", "core.ignoreCase", "core.symlinks", "core.sparseCheckout",
    "core.sparseCheckoutCone", "core.fsmonitor", "core.untrackedCache",
    "core.worktree", "core.excludesFile", "core.attributesFile", "core.eol",
    // R7-B2 (round-7 audit): `core.fileMode=false` makes the worktree scan
    // IGNORE exec-bit changes — a gate flipping a tracked file's mode
    // stayed invisible to status AND to every mode-carrying digest input.
    // Bind the effective value: flipping the setting itself moves the
    // digest (and pins force the scan to honor the mode, see
    // PINNED_NEUTRALIZING_CONFIG).
    "core.fileMode",
    "core.autocrlf", "core.logAllRefUpdates", "core.repositoryFormatVersion",
    "core.preferSymlinkDirs",
    "extensions.worktreeConfig", "extensions.partialClone", "extensions.objectFormat",
    "core.packedGitLimit", "core.packedGitWindowSize", "core.bigFileThreshold",
    "gc.auto", "fetch.fsckObjects", "receive.fsckObjects", "uploadpack.allowFilter",
    "index.recordExpandedIndex",
  ];
  for (const k of effKeys) {
    // `--get-all`: exit 0 = value(s), exit 1 = unset, exit >1 = a
    // genuinely unreadable/invalid config → the marker moves the digest
    // and the post-gate comparison fails the verdict closed.
    // Cycle-3 F1 (concurrent-gate transient): a single config read can
    // fail TRANSIENTLY while a sibling gate is mid-`worktree add`/
    // `remove` (index/config lock contention under parallel load) —
    // an `unreadable` marker then differs between the two snapshots of
    // an honest gate and denies a clean candidate. A PERSISTENTLY
    // unreadable config still fails closed: the read is RETRIED once
    // after a short settle, and only a double failure folds the
    // unreadable marker. The retry cannot launder a real flip — a
    // flipped value reads back flipped on the retry (the attacker's
    // write is durable), so the digest still moves exactly as before.
    let q = await runObservedGit(worktreeDir, ["config", "--get-all", k], 10, { maxBytes: 8192 });
    const readable = (q.code === 0 && !q.truncated) || (q.code === 1 && q.stdout.trim() === "");
    if (!readable) {
      await new Promise((r) => setTimeout(r, 50));
      q = await runObservedGit(worktreeDir, ["config", "--get-all", k], 10, { maxBytes: 8192 });
    }
    if (q.code === 0 && !q.truncated) h.update(`eff\0${k}=${q.stdout.trim()}\n`);
    else if (q.code === 1 && q.stdout.trim() === "") h.update(`eff\0${k}=(unset)\n`); // exit 1: no matching key
    else h.update(`eff\0${k}=unreadable:${q.code}\n`); // fail closed: digest moves
  }
  return h.digest("hex");
}

// MG-C5-A1 (round-2 audit, repros/A3/audit-autocrlf.mjs): the same
// `git config` write channel that installed filters also reaches every
// config-level transform that decides how checked-out bytes compare
// with the staged identity — `core.autocrlf` (a gate-set `true` made
// CRLF working bytes read CLEAN against the LF blob and corrupted the
// bytes on checkout), `core.eol`, `core.safecrlf`, `core.symlinks`
// (force-checkout plain files where symlinks are recorded — the
// fingerprint consumed then is NOT what the blob says), and
// `core.ident`. These pins ride on EVERY filterNeutralizeArgs consumer
// (checkout, both status scans, the diff) and are unconditional: they
// cost nothing when unset, and a conditional read would add an
// unfalsifiable path. A value predating the episode is caught by the
// layout digest (the effective-config key list includes autocrlf/eol/
// symlinks) and a mid-gate flip fails the post-gate re-observation.
// RESIDUAL closure note: the observed git runs all execute under the
// minimal GIT_ENV (GIT_CONFIG_NOSYSTEM=1, GIT_CONFIG_GLOBAL=/dev/null),
// so a value set ONLY in the system gitconfig or the user's global
// config cannot bend any observed content — it is invisible to the
// digest read AND inert in every observation. The repo/local layer
// (the attacker-reachable one, via `git config` inside the episode)
// is covered twice over: pinned here and hashed in the layout digest.
export const PINNED_NEUTRALIZING_CONFIG: ReadonlyArray<readonly [string, string]> = [
  ["core.autocrlf", "false"],
  ["core.eol", "native"],
  ["core.safecrlf", "false"],
  ["core.symlinks", "true"],
  ["core.ident", "false"],
];

// MG-C5-F1 (round-2 audit cycle 1, repro confirmed on git 2.54): the
// A2 fix fingerprints the info/attributes TARGET so a mid-episode
// rewrite moves the digest — but the deeper hole stays open: the repo's
// OWN `$GIT_DIR/info/attributes` OVERRIDES `GIT_ATTR_SOURCE` with a
// PRE-EXISTING conversion rule that never changes. A plain (or
// symlink-backed) `info/attributes` containing `base.txt text eol=crlf`
// seeded BEFORE the episode bent materialization AND both status scans
// identically — unchanged bytes sail through the digest while the
// worktree holds CRLF where the candidate has LF (`accepted-finish /
// integrated`, reproduced). `core.attributesFile` CANNOT help: the
// docs scope it to $XDG, and the XDG file ranks BELOW info/attributes.
// No `-c` pin re-ranks the source list (nor may the digest be trusted
// to "wait for a change" — the attack needs no change). Close it the
// only honest way: the interpretation of candidate bytes depends on
// this highest-precedence, per-repo, unoverridable source, so the
// gate requires it to be EMPTY/ABSENT or it refuses. Dangling symlink:
// git falls back to reading the LINK TEXT AS CONTENT (an attributes
// grammar error is a hard git error, not silently empty) — so only
// readable targets qualify; unresolvable/ELOOP/unreadable is "not
// observable" (fail closed). The path argument is a module constant,
// so no option-terminator is needed.
export async function attributesObservable(worktreeDir: string): Promise<boolean> {
  const r = await runObservedGit(worktreeDir, ["rev-parse", "--git-path", "info/attributes"], 10, { maxBytes: 4096 });
  if (r.code !== 0 || r.truncated || r.stdout.trim() === "") return false;
  const p = resolve(worktreeDir, r.stdout.trim());
  // F1 (audit round 2 follow-up): CONSERVATIVE emptiness. Git's own
  // comment rule is "a line whose FIRST character is #" — the old
  // blanket strip of `#…` anywhere plus JS `\s` (which includes NBSP)
  // treated `\u00a0# text eol=crlf` as empty while git applied it to
  // the path `\u00a0#`. Only a line that is wholly blank, or whose
  // first character is `#`, is ignorable; ANY other byte makes the
  // source a real rule (or unknown), so it is not observable.
  const effectiveEmpty = (buf: Buffer): boolean => {
    // Git's tokenizer (attr.c: `if (*line == '#' || !*line) continue`)
    // ignores ONLY a zero-byte line or one whose FIRST byte is `#`.
    // An empty line to git is "no bytes before the newline" — NOT
    // JS \s (which matches NBSP), and stripping `#…` anywhere turns
    // the real rule path `\u00a0#` into a fake comment. Work on
    // BYTES (latin1 round-trips every byte 1:1): split on \n, strip
    // one optional trailing \r, then require the first byte to be
    // SP-free... precisely: only "" or first char '#' is ignorable.
    const lines = buf.toString("latin1").split("\n");
    if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
    for (const line of lines) {
      const body = line.endsWith("\r") ? line.slice(0, -1) : line;
      if (body === "" || body.charCodeAt(0) === 0x23) continue;
      if (/^[ \t]*$/.test(body)) continue; // git trims leading blanks: blanks-only = no pattern
      return false; // NBSP-prefixed, an indented rule, a trailing-# rule: content
    }
    return true;
  };
  const MAX = 1024 * 1024; // a larger file is non-empty by construction
  try {
    const lst = await lstat(p);
    if (lst.isSymbolicLink()) {
      let real: string;
      try { real = await realpath(p); } catch { return false; }
      const rl = await lstat(real);
      if (!rl.isFile() || rl.size > MAX) return false;
      return effectiveEmpty(await readFile(real));
    }
    if (!lst.isFile() || lst.size > MAX) return false;
    return effectiveEmpty(await readFile(p));
  } catch (e) {
    // Absent is empty (nothing to interpret bytes with). Any OTHER
    // error (EACCES, ELOOP, race) means the highest-precedence
    // attribute source is NOT observable -> fail closed.
    return (e as NodeJS.ErrnoException)?.code === "ENOENT";
  }
}

export async function filterNeutralizeArgs(repo: string): Promise<string[] | null> {
  const filterDefs = await runObservedGit(repo, ["config", "--get-regexp", "^filter\\..+\\.(clean|smudge|process)$"], 10, { maxBytes: 256 * 1024 });
  if (filterDefs.code > 1 || filterDefs.truncated || (filterDefs.code !== 0 && filterDefs.stdout.trim() !== "")) return null;
  const args: string[] = ["-c", "core.attributesFile=/dev/null"];
  for (const [k, v] of PINNED_NEUTRALIZING_CONFIG) args.push("-c", `${k}=${v}`);
  for (const line of filterDefs.stdout.split("\n")) {
    const m = /^(filter\..+\.)(clean|smudge|process)(?=[ \t]|$)/.exec(line);
    if (m?.[1] !== undefined) {
      // C2-F1b (probe, git 2.54): a `process` driver MUST be pinned to
      // the EMPTY value — git's documented "disable this filter". The
      // naive `=cat` is WRONG for process keys: git SPAWNS `cat` as the
      // filter server, the handshake dies ("expected git-filter-server",
      // "cat died of signal 15") and `status` STILL EXITS 0 REPORTING
      // CLEAN — a false-clean oracle. An empty value disables the
      // driver outright; the (also-pinned) clean/smudge identity then
      // governs, or raw bytes are compared. clean/smudge keep `=cat`
      // (identity) — an empty value there would also disable, but `cat`
      // is the proven-neutral identity for the one-way conversion we
      // take through the index.
      args.push("-c", m[2] === "process" ? `${m[1]}${m[2]}=` : `${m[1]}${m[2]}=cat`);
    }
  }
  return args;
}

/** Fold every `??` (untracked) path from a `status -z --untracked-files=all`
 *  run into the digest as path + size + content sha256 (streamed, so any
 *  size is fully bound at constant memory; a path that cannot be statted or read
 *  contributes an unreadable marker so the digest MOVES — fail closed, an
 *  unreadable untracked file is dirt we cannot see, never "ignored"). */
async function untrackedDigestPart(repo: string, porcelainZ: string): Promise<string> {
  const paths: string[] = [];
  for (const rec of porcelainZ.split("\0")) {
    if (rec.startsWith("?? ")) paths.push(rec.slice(3));
  }
  paths.sort();
  const lines: string[] = [];
  for (const p of paths) {
    try {
      const st = await lstat(join(repo, p)); // lstat: never follow a hostile symlink
      if (st.isSymbolicLink()) {
        // W4-A2: a symlink's OWN content (as git sees it) is the target
        // STRING — bind it via readlink, which reads the stored link
        // without following it. Retargeting the link now moves the
        // digest; churn in whatever it points at still does NOT (the
        // target's bytes are not the link's content).
        try { lines.push(`symlink:${p}:${await readlink(join(repo, p))}`); }
        catch { lines.push(`unreadable:${p}`); }
        continue;
      }
      if (!st.isFile()) {
        lines.push(`nonfile:${p}:${String(st.mode)}`); // dir/socket/etc: path+kind, content N/A
        continue;
      }
      // W5-A2: no size-only fallback. Oversized files used to be recorded
      // as `oversized:<size>` — a same-size mid-file edit was INVISIBLE
      // (probe: digest unchanged). The hash below streams in 64 KiB chunks,
      // so the full file is bound at constant memory.
      const h = createHash("sha256");
      const fh = await open(join(repo, p), "r");
      try {
        const buf = Buffer.alloc(64 * 1024);
        let pos = 0;
        for (;;) {
          const { bytesRead } = await fh.read(buf, 0, Math.min(64 * 1024, st.size - pos), pos);
          h.update(buf.subarray(0, bytesRead));
          pos += bytesRead;
          if (bytesRead === 0 || pos >= st.size) break;
        }
      } finally {
        await fh.close();
      }
      lines.push(`file:${p}:${st.size}:${h.digest("hex")}`);
    } catch {
      lines.push(`unreadable:${p}`); // fail closed: the digest moves, never silently drops
    }
  }
  return lines.join("\n");
}

/* ---------------------------------------------------------------------
 * R6-B2 / R6-B3 (round-6 audit): submodule child state is part of what
 * the tree IS, but the parent's status/diff only ever describe a child
 * in aggregate — never its bytes (B2: two distinct child content states
 * digested IDENTICALLY, so evidence stamped at S1 stayed "current" over
 * S2), and the child's OWN index can hide content behind `h`/`S` flags
 * or staged divergence the parent's porcelain never shows (B3: bare
 * {sha} over modified child bytes). Both close here: a raw content walk
 * of each populated child folds the child bytes into the dirty digest,
 * and a child blindness check (flags + staged-vs-HEAD, recursively)
 * guards the clean return. Names/paths only bound the failure markers;
 * caps bound the walk and fail closed. */
const SUBMODULE_CHECK_MAX_DEPTH = 3;
const SUBMODULE_WALK_MAX_ENTRIES = 20000;

/** gitlink (mode 160000) paths straight off the index — the authoritative
 *  submodule set (config-independent, unlike .gitmodules). */
async function listGitlinks(repo: string): Promise<{ ok: true; paths: string[] } | { ok: false; reason: string }> {
  const r = await runObservedGit(repo, ["ls-files", "-s", "-z"], 10, { maxBytes: 4 * 1024 * 1024 });
  if (r.code !== 0 || r.truncated) return { ok: false, reason: `code=${r.cause}:${r.code}` };
  const paths: string[] = [];
  for (const rec of r.stdout.split("\0")) {
    if (rec === "") continue;
    const tab = rec.indexOf("\t"); // "<mode> <sha> <stage>\t<path>"
    if (tab < 0) continue;
    if (rec.slice(0, tab).startsWith("160000 ")) paths.push(rec.slice(tab + 1));
  }
  paths.sort();
  return { ok: true, paths };
}

/** Raw worktree walk of a submodule child (content the parent's diff
 *  never binds). Deterministic (sorted, no git, no conversion), `.git`
 *  entries skipped at every level, symlinks bound as target strings,
 *  files streamed at constant memory. `partial` on ANY unreadable or a
 *  cap hit — the caller marks the identity unobservable. */
async function walkChildEntries(root: string, rel: string, lines: string[], state: { count: number; partial: boolean }): Promise<void> {
  if (state.partial) return;
  let names: string[];
  try { names = (await readdir(root === "" ? rel : join(root, rel), { withFileTypes: true })).map((e) => e.name).sort(); }
  catch { lines.push(`unreadable:${rel || "."}`); state.partial = true; return; }
  for (const name of names) {
    if (state.partial) return;
    if (name === ".git") continue; // the child's own repo dir / gitfile
    const relp = rel === "" ? name : `${rel}/${name}`;
    const abs = join(root, relp);
    state.count += 1;
    if (state.count > SUBMODULE_WALK_MAX_ENTRIES) { state.partial = true; return; }
    let st: Awaited<ReturnType<typeof lstat>>;
    try { st = await lstat(abs); } catch { lines.push(`unreadable:${relp}`); state.partial = true; return; }
    if (st.isSymbolicLink()) {
      try { lines.push(`sym:${relp}:${await readlink(abs)}`); }
      catch { lines.push(`unreadable:${relp}`); state.partial = true; }
      continue;
    }
    if (st.isDirectory()) { await walkChildEntries(root, relp, lines, state); continue; }
    if (!st.isFile()) { lines.push(`nonfile:${relp}`); continue; }
    // R7-B2 (round-7 audit): bind the ON-DISK exec bit (0/1) beside the
    // content — a raw `chmod` with unchanged bytes used to leave this
    // walk (and the parent's whole fold) untouched, so the identity
    // never moved. `st.mode` comes from lstat, not git: no repo config
    // can hide the bit from it. The child's INDEX modes are folded
    // separately (ls-files -s in submoduleStatePart).
    const execBit = (st.mode & 0o111) !== 0 ? 1 : 0;
    try {
      const h = createHash("sha256");
      const fh = await open(abs, "r");
      let total = 0;
      try {
        const buf = Buffer.alloc(64 * 1024);
        let pos = 0;
        for (;;) {
          const { bytesRead } = await fh.read(buf, 0, 64 * 1024, pos);
          h.update(buf.subarray(0, bytesRead));
          pos += bytesRead; total += bytesRead;
          if (bytesRead === 0) break;
        }
      } finally { await fh.close(); }
      lines.push(`f:${relp}:${total}:${execBit}:${h.digest("hex")}`);
    } catch { lines.push(`unreadable:${relp}`); state.partial = true; }
  }
}

/** Fold every gitlink child's state (its HEAD sha + a raw walk of its
 *  worktree) into digest input. Unpopulated children are recorded as a
 *  stable marker (no content exists to bind). */
async function submoduleStatePart(cwd: string, gitlinkPaths: string[]): Promise<{ part: string; partial: boolean }> {
  const chunks: string[] = [];
  let partial = false;
  for (const p of gitlinkPaths) {
    const child = join(cwd, p);
    let populated = false;
    try { await stat(join(child, ".git")); populated = true; } catch { populated = false; }
    if (!populated) { chunks.push(`child-unpopulated:${p}`); continue; }
    const head = await runObservedGit(child, ["rev-parse", "HEAD"], 10, { maxBytes: 64 });
    const headSha = head.code === 0 && !head.truncated && head.stdout.trim() !== "" ? head.stdout.trim() : "";
    if (headSha === "") partial = true;
    // R7-B2 (round-7 audit): fold the child's OWN INDEX as git's
    // path/mode/blob list (`ls-files -s -z` — mode and sha are digested,
    // the index's content, config-independent of core.fileMode). The
    // parent's write-tree hashes the gitlink sha only — child staged
    // content or a staged exec-bit change left it untouched, so the
    // dirty digest never bound the child index (e.g. staged-only child
    // divergence between two dirty observations).
    const childIdx = await runObservedGit(child, ["ls-files", "-s", "-z"], 10, { hashStdout: true });
    const idxPart = childIdx.code === 0 && childIdx.stdoutDigest !== undefined && !childIdx.truncated
      ? `idx-sha256:${childIdx.stdoutDigest}`
      : `idx-failed:${childIdx.cause}:${childIdx.code ?? "no-digest"}`;
    if (idxPart.startsWith("idx-failed:")) partial = true;
    const lines: string[] = [];
    const state = { count: 0, partial: false };
    await walkChildEntries(child, "", lines, state);
    if (state.partial) partial = true;
    chunks.push(`child:${p}:head=${headSha === "" ? "unreadable" : headSha}:${idxPart}\n${lines.join("\n")}`);
  }
  return { part: chunks.join("\x00"), partial };
}

/** Clean-branch guard: a child whose OWN index hides content (h/S flags)
 *  or diverges staged-vs-HEAD is invisible to the parent's porcelain and
 *  staged checks — dirt we cannot see from the parent, so the caller
 *  fails closed. "" = every populated child observable and consistent;
 *  any other string is the discriminator. Recurses (bounded depth). */
async function submoduleBlindnessCheck(root: string, depth = 0): Promise<string> {
  if (depth > SUBMODULE_CHECK_MAX_DEPTH) return "submodule-depth-exceeded";
  const gl = await listGitlinks(root);
  if (!gl.ok) return `gitlink-enum-failed:${gl.reason}`;
  for (const p of gl.paths) {
    const child = join(root, p);
    let populated = false;
    try { await stat(join(child, ".git")); populated = true; } catch { populated = false; }
    if (!populated) continue; // no checkout -> nothing to hide
    const flags = await runObservedGit(child, ["ls-files", "-v", "-z"], 10, { maxBytes: 4 * 1024 * 1024 });
    if (flags.code !== 0 || flags.truncated) return `child-flags-unreadable:${p}:${flags.cause}:${flags.code}`;
    for (const rec of flags.stdout.split("\0")) {
      if (rec === "") continue;
      if ((rec[0] ?? "?") !== "H") return `child-index-flag:${p}:${rec[0]}:${rec.slice(2, 128)}`;
    }
    const staged = await runObservedGit(child, ["--no-optional-locks", "diff-index", "--cached", "--quiet", "--ignore-submodules=none", "--no-ext-diff", "HEAD", "--"], 15, { maxBytes: 1024 * 1024 });
    if (staged.code !== 0 && staged.code !== 1) return `child-staged-check-failed:${p}:${staged.cause}:${staged.code}`;
    if (staged.truncated) return `child-staged-check-truncated:${p}`;
    if (staged.code === 1) return `child-staged-divergence:${p}`;
    // R7-B1 (round-7 audit): a child file excluded by the child's own
    // .gitignore/info/exclude is NO dirt to any status — the parent's
    // porcelain, the child's flags, and the staged check above all read
    // byte-equal clean over an ignored payload the bare {sha} never
    // binds (probe: `echo '*.bak' > child/.gitignore; echo X >
    // child/x.bak` → parent observed clean; r7-verify-blockers B1c).
    // `ls-files --others` WITHOUT exclude options lists every untracked
    // path regardless of any exclude source (W11-A3's rule, applied to
    // the child): on the clean branch it must be EMPTY, since plain
    // untracked child content already forces the dirty path. Anything
    // here is excluded content hidden inside a supposedly clean child —
    // fail closed naming the child (paths bound only by marker).
    const childOthers = await runObservedGit(child, ["ls-files", "--others", "-z"], 10, { maxBytes: 4 * 1024 * 1024 });
    if (childOthers.code !== 0) return `child-others-check-failed:${p}:${childOthers.cause}:${childOthers.code}`;
    if (childOthers.truncated) return `child-others-check-truncated:${p}`;
    for (const rec of childOthers.stdout.split("\0")) {
      if (rec !== "") return `child-excluded-content:${p}`;
    }
    const nested = await submoduleBlindnessCheck(child, depth + 1);
    if (nested !== "") return nested;
  }
  return "";
}

/** R4-B1 (round-4 audit, repro .tre/review-probes/r4-false-clean.mjs):
 *  a plain `git status` trusts the REPO's own conversion settings on a
 *  STAT-CACHED index — a tracked `.gitattributes` `filter=evil` whose
 *  clean driver maps any bytes to the committed blob made mutated bytes
 *  compare equal to HEAD, and a plain status run (the gate, a prior
 *  observation) refreshing the stat cache hid the change even after the
 *  filter was neutralized later. Acceptance verdicts (`complete`) were
 *  minted over forged bytes. This is the SAME attack class the
 *  integration gate already closed (supervise.ts fresh-index block):
 *  build a THROWAWAY index with `read-tree HEAD` under
 *  `GIT_ATTR_SOURCE=<empty tree>` + the pinned neutralizing drivers
 *  (filterNeutralizeArgs), so `status` has NO stat cache and no
 *  conversion path — it re-reads and re-hashes every tracked file raw
 *  and mutated bytes can only report as modified (probe r5: forged
 *  bytes report " M base.txt" where the poisoned chain said clean).
 *  Failure anywhere returns a reason — the caller marks the identity
 *  dirty+unobservable (never clean, never comparable). */
export type FreshObservationIndex = { dir: string; envExtra: { GIT_INDEX_FILE: string; GIT_ATTR_SOURCE: string } };

/** R5-F1 (round-4 audit flake hunt, probe .tre/review-probes/r5-flake-full.mjs):
 *  the fresh index is built ONCE per observation and SHARED by status AND
 *  the `diff HEAD` step. It used to be status-only, and the diff kept
 *  running against the REAL index's stat cache: a forged worktree file of
 *  the SAME SIZE as the committed blob (EVIL\n vs base\n) whose stat was
 *  stamped by a poisoned plain `git status` (evil clean filter mapped the
 *  bytes to the blob, so git recorded the stat as "unchanged") made
 *  `git diff HEAD` skip the content comparison ENTIRELY — empty diff on a
 *  tree porcelain called modified, i.e. two observations of one state
 *  digested differently (non-comparable dirty deltas) and a diff channel a
 *  stat-stamp can still blind. A pristine (stat-cleared) throwaway index
 *  forces every tracked file to be re-read and re-hashed raw: the diff is
 *  deterministic and stat-stamp-proof. Caller owns `dir` and MUST rm -rf
 *  it when done (observeIdentity does, in a finally). */
async function buildFreshObservationIndex(cwd: string): Promise<{ ok: true; fresh: FreshObservationIndex } | { ok: false; reason: string }> {
  const filterArgs = await filterNeutralizeArgs(cwd);
  if (filterArgs === null) return { ok: false, reason: "filter-neutralize-failed" };
  const envExtra = { GIT_INDEX_FILE: "", GIT_ATTR_SOURCE: EMPTY_TREE_OID };
  let idxDir: string;
  try {
    idxDir = await mkdtemp(join(tmpdir(), "tre-obs-idx-"));
  } catch {
    return { ok: false, reason: "index-dir-uncreatable" };
  }
  const idxPath = join(idxDir, "idx");
  envExtra.GIT_INDEX_FILE = idxPath;
  try {
    const tree = await runObservedGit(cwd, [...filterArgs, "read-tree", "HEAD"], 30, { maxBytes: 4 * 1024 * 1024, envExtra });
    if (tree.code !== 0 || tree.truncated) {
      await rm(idxDir, { recursive: true, force: true }).catch(() => {});
      return { ok: false, reason: `fresh-index-build-failed:code=${tree.cause}:${tree.code}` };
    }
    // The index MUST exist and be non-empty: a read-tree that wrote
    // nothing would hand status an empty index whose answer ("every
    // file deleted+untracked") is noise, and an unwritten file is how
    // the integration gate catches a silently-failed build too.
    let idxStat: Awaited<ReturnType<typeof lstat>> | null = null;
    try { idxStat = await lstat(idxPath); } catch { /* fail closed below */ }
    if (idxStat === null || idxStat.size === 0) {
      await rm(idxDir, { recursive: true, force: true }).catch(() => {});
      return { ok: false, reason: "fresh-index-unwritten" };
    }
    return { ok: true, fresh: { dir: idxDir, envExtra } };
  } catch (e) {
    await rm(idxDir, { recursive: true, force: true }).catch(() => {});
    return { ok: false, reason: `fresh-index-build-threw:${String(e)}` };
  }
}

async function observeStatusFresh(cwd: string, maxBytes: number, fresh: FreshObservationIndex): Promise<{ ok: true; porcelain: string } | { ok: false; reason: string }> {
  const filterArgs = await filterNeutralizeArgs(cwd);
  if (filterArgs === null) return { ok: false, reason: "filter-neutralize-failed" };
  // fsmonitor/untrackedCache OFF: both can serve stale entries — the
  // whole point of the fresh index is that NOTHING is trusted.
  // 30s (not the plain status's 10): every tracked file is re-read
  // and re-hashed, and the clean-smudge identity runs over it.
  // R5-B1 (round-5 audit): `submodule.<name>.ignore=all` in REPO config
  // hides a populated submodule's modified bytes from status — proven:
  // with the setting, porcelain came back empty over modified child/a.
  // `diff.ignoreSubmodules=none` (the runObservedGit pin) does NOT cover
  // the status command; only `--ignore-submodules=none` on the COMMAND
  // LINE beats the per-submodule config (git precedence: cmd > config),
  // and it is harmless on uninitialized submodules (quiet, exit 0 —
  // verified). Child HEAD moves and child worktree dirt now both show.
  const st = await runObservedGit(cwd, [...filterArgs, "-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false", "status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=none"], 30, { maxBytes, envExtra: fresh.envExtra });
  if (st.code !== 0) return { ok: false, reason: `status-failed:code=${st.cause}:${st.code}` };
  if (st.truncated) return { ok: false, reason: `status-truncated:${String(st.stdout.length)}` };
  return { ok: true, porcelain: st.stdout };
}

/** accept-identity (2026-12-13): per-evaluation disclosure for an
 *  identity observation, keyed by the identity OBJECT (WeakMap — never a
 *  property on the identity: the evaluator's closed declared shape and
 *  the journal schema project declared keys only, so a reason field on
 *  the identity would silently evaporate at the durable boundary).
 *  `collectAcceptanceEvidence` reads it and writes the evidence.jsonl
 *  line; operators see the branch + counts without reverse-engineering a
 *  digest. Absent = nothing to disclose (clean / fully-measured dirty).
 *  cycle-2 (audit c1 minor): registered on EVERY unobservable/dirty
 *  explained-scratch return in observeIdentity below — a return that
 *  mints a non-clean identity without a disclosure re-opens the exact
 *  digest-reverse-engineering defect this mechanism exists to close.
 *  `discloseIdentity` is the one mint+register door: callers build the
 *  identity, then register the branch name + counts (no digest). */
const identityDisclosures = new WeakMap<ArtifactIdentity, string>();
function discloseIdentity(id: ArtifactIdentity, branch: string): ArtifactIdentity {
  identityDisclosures.set(id, branch);
  return id;
}

/** cycle-2 (audit c1 minor): the ONE door for digest-bearing failures —
 *  mints the identity AND registers its disclosure. A bare `return {
 *  sha, dirty: true, unobservable: true, dirtyDigest: ... }` anywhere in
 *  observeIdentity would re-open the digest-reverse-engineering defect
 *  (the branch is named here, never inferred from the digest). */
function unobservableIdentity(sha: string, digestText: string, branch: string): ArtifactIdentity {
  const id: ArtifactIdentity = { sha, dirty: true, unobservable: true, dirtyDigest: createHash("sha256").update(digestText).digest("hex") };
  identityDisclosures.set(id, branch);
  return id;
}

/** Read bounded, no-follow: SHA-256 a regular file's bytes, or null when
 *  the file is not a plain regular file within the cap. lstat first
 *  (a symlink is REFUSED outright — never followed, hook 2: the link
 *  target's bytes are a different file's say-so), then open + re-stat
 *  the HANDLE (a swap between lstat and open cannot widen what is read
 *  past the cap) and stream at constant memory. ENOENT → "absent"
 *  (distinct from unreadable: absence is a legitimate snapshot state;
 *  EACCES/ELOOP/oversize/non-regular are fail-closed nulls). */
async function boundRegularDigest(path: string, capBytes: number): Promise<{ kind: "absent" } | { kind: "digest"; digest: string } | { kind: "unreadable" }> {
  let lst: Awaited<ReturnType<typeof lstat>>;
  try { lst = await lstat(path); }
  catch (e) { return (e as NodeJS.ErrnoException)?.code === "ENOENT" ? { kind: "absent" } : { kind: "unreadable" }; }
  if (lst.isSymbolicLink() || !lst.isFile() || lst.size > capBytes) return { kind: "unreadable" };
  try {
    const fh = await open(path, "r");
    try {
      const st = await fh.stat();
      if (!st.isFile() || st.size > capBytes) return { kind: "unreadable" };
      const h = createHash("sha256");
      const buf = Buffer.alloc(64 * 1024);
      let pos = 0;
      for (;;) {
        const { bytesRead } = await fh.read(buf, 0, Math.min(64 * 1024, st.size - pos), pos);
        h.update(buf.subarray(0, bytesRead));
        pos += bytesRead;
        if (bytesRead === 0 || pos >= st.size) break;
      }
      return { kind: "digest", digest: h.digest("hex") };
    } finally { await fh.close(); }
  } catch { return { kind: "unreadable" }; }
}

/** accept-identity (2026-12-13) — classify the exclude-blind "other"
 *  paths that porcelain did not report (`hidden`): EXPLAINED (an ignore
 *  rule that pre-dates this observation's BASE) vs WORKER-HIDDEN (an
 *  ignore source that differs from the base snapshot).
 *
 *  Policy (the W11-A3 intent, narrowed to its actual threat):
 *  - EXPLAINED: every deciding ignore source, at its deciding path, is
 *    IDENTICAL to the base snapshot — a committed `.gitignore` whose
 *    worktree bytes equal the blob at `sha` (the observation's HEAD,
 *    which is `graph.policy.baseCommit` when HEAD has not moved — see
 *    collectAcceptanceEvidence), or an `$GIT_DIR/info/exclude` that is
 *    ABSENT or byte-identical to the snapshot taken at episode start.
 *    Legitimate ignored scratch (build output, probe corpora) under a
 *    committed rule is explained by definition and must not poison
 *    identity — the pre-fix branch counted 7,318 such paths on this
 *    repo and made `complete` unreachable on any clean tree.
 *  - WORKER-HIDDEN: any deciding source differs from the base (a
 *    .gitignore edited/added post-base, an info/exclude that is present
 *    but not byte-identical to the episode-start snapshot, a symlink /
 *    unreadable / oversize source), OR the classification itself cannot
 *    be completed (check-ignore failed/truncated/malformed, blob
 *    unreadable, deciding source not in the snapshot set).
 *    Fail closed exactly as W11-A3 did — content-bound digest, never
 *    comparable.
 *
 *  Base-snapshot definition: HEAD-committed `.gitignore` blobs AT `sha`
 *  (content-addressed — no episode state needed, mid-episode tampering
 *  moves the comparison the moment worktree bytes diverge) plus the
 *  info/exclude snapshot in `INFO_EXCLUDE_SNAPSHOTS` (taken by
 *  runHostEpisode at episode start; also written by observeIdentity
 *  itself on first sight — see its comment). Sources are read
 *  no-follow and size-capped (1 MiB, mirroring attributesObservable);
 *  never followed symlinks.
 *
 *  Mechanism: `git check-ignore -v -z --no-index --stdin` under the
 *  observed pins (which disable the GLOBAL excludes file — the one
 *  source a worker cannot own — while `$GIT_DIR/info/exclude` and
 *  per-directory .gitignore files stay active, exactly the two sources
 *  this classifier binds). The -v -z envelope gives
 *  `<source>\0<linenum>\0<pattern>\0<path>\0` per ignored path (probe
 *  verified on git 2.54): the SOURCE decides explained-vs-hidden.
 *  Paths check-ignore does not list are NOT ignored by any active
 *  source — a porcelain-vs-others disagreement of that shape is
 *  unexplained (fail closed: the envelope is the only honest
 *  explanation).
 *
 *  Returns the unexplained subset + the explained count + the base
 *  snapshot markers bound into the observation (`snap`): per-source
 *  {path → digest|absent|unreadable} for every source consulted, plus
 *  info/exclude. The caller folds `snap` into its digests so mid-episode
 *  tampering moves the identity even when the hidden set is empty-
 *  explained (a post-base rule edit with no payload yet is still a
 *  changed interpretation state — hook 2). */
const IGNORE_SOURCE_CAP = 1024 * 1024;
const INFO_EXCLUDE_SNAPSHOTS = new Map<string, string>();
/** SHA-256 of the empty byte string — the marker an EMPTY info/exclude
 *  file digests to. Absent ≡ empty-present ("no rules"): the divergence
 *  normalization in observeIdentity folds both to "absent" so restoring
 *  the snapshot state by writing an empty file measures clean again. */
const INFO_EXCLUDE_EMPTY_DIGEST = createHash("sha256").update("").digest("hex");

/** accept-identity cycle-2 (audit c1 bug 1): canonical key for the
 *  info/exclude episode-start snapshot map. The single-task pin used to
 *  key by the literal `opts.worktreePath` string while observations key
 *  by their `cwd` argument (2736) — a relative-vs-absolute or symlinked
 *  alias silently demoted activation pinning to the first-sight
 *  fallback (which self-certifies pre-seeded bytes). Every pin/lookup
 *  now goes through THIS function: realpath when the path resolves (the
 *  usual case — a provisioned worktree exists), else lexically
 *  resolved absolute. Both spellings of one tree share one entry.
 *
 *  Cycle-3 F2: the cwd is NOT the identity — `info/exclude` lives in
 *  the SHARED gitdir (`$GIT_COMMON_DIR/info/exclude`), one file per
 *  REPO, shared by every linked worktree of that repo. Keying by the
 *  worktree path let task-2's ensure certify task-1's mid-episode
 *  tamper of the shared file (probe3c: t2 done/integrated over t1's
 *  hidden rule, force-added payload at the tip). The snapshot key is
 *  now the CANONICAL SHARED FILE itself — `rev-parse
 *  --path-format=absolute --git-common-dir` + `info/exclude`,
 *  realpath'd — so every worktree of one repo (and every spelling of
 *  one tree) shares ONE snapshot entry, and the certified/uncertified
 *  distinction is per-REPO, never per-worktree. cwd can differ per
 *  task; the file cannot. Resolution failure falls back to the
 *  canonical-cwd key (fail-closed: an unresolvable tree's pins never
 *  match a resolvable repo's certification). */
async function infoExcludeSnapshotKey(cwd: string): Promise<string> {
  try {
    const r = await runObservedGit(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"], 10, { maxBytes: 4096 });
    if (r.code === 0 && r.stdout.trim() !== "") {
      const common = resolve(cwd, r.stdout.trim());
      const file = resolve(common, "info", "exclude");
      try { return await realpath(file); } catch { return file; }
    }
  } catch { /* fall through to the cwd key */ }
  try { return await realpath(resolve(cwd)); } catch { return resolve(cwd); }
}

type IgnoreSnap = { kind: "absent" } | { kind: "digest"; digest: string } | { kind: "unreadable" };

/** accept-identity: take (but never overwrite) the episode-start
 *  info/exclude snapshot for `cwd`. Called at ACTIVATION (before any
 *  worker runs) and — as cycle-2 bug 1's fail-closed first-sight
 *  record — at the TOP of every observeIdentity. The two callers are
 *  NOT equivalent:
 *  - ACTIVATION pin (runHostEpisode / scheduled provisioner): the
 *    pin is host-side state taken before any worker could touch the
 *    file — it CERTIFIES the bytes as the base.
 *  - FIRST-SIGHT pin (observeIdentity top): taken when no activation
 *    pin exists, i.e. the bytes may already be worker-seeded. It is
 *    recorded ONLY to catch later divergence; `activationPinned`
 *    (below) remembers that this entry was NOT activation-certified,
 *    so classifyHidden treats info/exclude-decided paths as
 *    unexplained (audit c1 bug 1: pre-seeded bytes self-certified).
 *  Also called at the TOP of observeIdentity — NOT lazily inside
 *  classifyHidden: a baseline observation with an empty hidden set
 *  never classifies, and a lazy pin would then snapshot the TAMPERED
 *  bytes as the base when the payload later appears (probe: clean
 *  baseline → info/exclude edit → clean identity — the W11-A3 exploit
 *  reopened). First sight records (uncertified); a later activation
 *  pin for the same tree upgrades it to certified. */
const INFO_EXCLUDE_ACTIVATION_PINNED = new Set<string>();
/** Cycle-3 F2: ONE certified snapshot per repo (shared gitdir file) per
 *  PROCESS ACTIVATION. The first activation pin for a file certifies
 *  the CURRENT bytes; every later pin in the same activation must
 *  leave the recorded bytes untouched and must NEVER upgrade a
 *  diverged record to certified — divergence from the activation
 *  snapshot is worker-hidden for EVERY task of that repo (probe3c:
 *  t2's ensure re-certified t1's tampered shared file). A new
 *  ACTIVATION is a new certification boundary: the scheduled
 *  (`runScheduledHostEpisode`) and single-task (`runHostEpisode`)
 *  entry points call `beginInfoExcludeActivation` once, before any
 *  worker runs, which drops the CERTIFIED markers (recorded bytes
 *  stay as the divergence baseline — a tampered file from a PRIOR
 *  activation still differs from its recorded bytes and fails
 *  closed; only bytes the operator actually restored measure clean). */
const INFO_EXCLUDE_ACTIVATION_CERTIFIED = new Set<string>();
function beginInfoExcludeActivation(): void {
  INFO_EXCLUDE_ACTIVATION_CERTIFIED.clear();
}
async function pinInfoExcludeSnapshot(cwd: string, certified: boolean): Promise<void> {
  const key = await infoExcludeSnapshotKey(cwd);
  if (INFO_EXCLUDE_SNAPSHOTS.has(key)) {
    // Never overwrite recorded bytes. An activation pin may upgrade an
    // UNCERTIFIED first-sight record to certified ONLY when it is the
    // FIRST certified pin for this file in this activation AND the
    // current bytes still equal the recorded bytes (cycle-3 F2: a
    // later ensure whose current bytes have DIVERGED from the
    // activation snapshot must not re-certify them — that is exactly
    // the cross-task laundering probe3c proved). The recorded-bytes
    // equality check keeps the pre-cycle-3 upgrade (activation racing
    // a first observation of the same unchanged bytes) while making
    // divergence un-certifiable.
    if (certified && !INFO_EXCLUDE_ACTIVATION_CERTIFIED.has(key)) {
      const r = await runObservedGit(cwd, ["rev-parse", "--git-path", "info/exclude"], 10, { maxBytes: 4096 });
      if (r.code === 0 && r.stdout.trim() !== "") {
        const cur = await boundRegularDigest(resolve(cwd, r.stdout.trim()), IGNORE_SOURCE_CAP);
        const curMarker = cur.kind === "digest" ? cur.digest : cur.kind;
        if (curMarker === INFO_EXCLUDE_SNAPSHOTS.get(key)) {
          INFO_EXCLUDE_ACTIVATION_PINNED.add(key);
          INFO_EXCLUDE_ACTIVATION_CERTIFIED.add(key);
        }
      }
    }
    return;
  }
  const r = await runObservedGit(cwd, ["rev-parse", "--git-path", "info/exclude"], 10, { maxBytes: 4096 });
  if (r.code !== 0 || r.stdout.trim() === "") return;
  const cur = await boundRegularDigest(resolve(cwd, r.stdout.trim()), IGNORE_SOURCE_CAP);
  INFO_EXCLUDE_SNAPSHOTS.set(key, cur.kind === "digest" ? cur.digest : cur.kind);
  if (certified && !INFO_EXCLUDE_ACTIVATION_CERTIFIED.has(key)) {
    INFO_EXCLUDE_ACTIVATION_PINNED.add(key);
    INFO_EXCLUDE_ACTIVATION_CERTIFIED.add(key);
  }
}

async function classifyHidden(cwd: string, sha: string, hidden: string[]): Promise<{ unexplained: string[]; explained: string[]; explainedCount: number; snap: string; failReason?: string }> {
  const fail = (reason: string): { unexplained: string[]; explained: string[]; explainedCount: number; snap: string; failReason: string } => ({ unexplained: [...hidden], explained: [], explainedCount: 0, snap: `classify-failed:${reason}`, failReason: reason });
  // (1) check-ignore over the hidden set — stdin, -z envelope.
  const input = hidden.map((h) => `${h}\0`).join("");
  const ci = await runObservedGit(cwd, ["check-ignore", "-v", "-z", "--no-index", "--stdin"], 30, { maxBytes: 64 * 1024 * 1024, stdin: input });
  if (ci.code !== 0 && ci.code !== 1) return fail(`check-ignore-failed:code=${ci.code}`);
  if (ci.truncated) return fail("check-ignore-truncated");
  const fields = ci.stdout.split("\0");
  // Trailing NUL ⇒ final empty field. Each record is exactly 4 fields.
  if (fields.length > 0 && fields[fields.length - 1] === "") fields.pop();
  if (fields.length % 4 !== 0) return fail("check-ignore-envelope-malformed");
  const deciding = new Map<string, string>(); // path → source (git-relative spelling)
  for (let i = 0; i < fields.length; i += 4) {
    const src = fields[i] ?? ""; const path = fields[i + 3] ?? "";
    if (path === "" || src === "") return fail("check-ignore-envelope-malformed");
    deciding.set(path, src);
  }
  // (2) Base snapshot for every deciding source + info/exclude.
  const snapLines: string[] = [];
  const sourceState = new Map<string, IgnoreSnap>();
  const infoExcludePath = resolve(cwd, (await runObservedGit(cwd, ["rev-parse", "--git-path", "info/exclude"], 10, { maxBytes: 4096 })).stdout.trim());
  const snapInfoExclude = async (): Promise<{ snap: IgnoreSnap; episodeStart: string; pinned: boolean }> => {
    const cur = await boundRegularDigest(infoExcludePath, IGNORE_SOURCE_CAP);
    const key = await infoExcludeSnapshotKey(cwd);
    const episodeStart = INFO_EXCLUDE_SNAPSHOTS.get(key);
    if (episodeStart === undefined) {
      // cycle-2 bug 1: NO pin on record (observeIdentity's top pin was
      // skipped — e.g. a non-git cwd). First-sight bytes must never
      // self-certify (audit c1: a worker that pre-seeds info/exclude
      // before any host observation made the tampered bytes the
      // "episode-start" snapshot and the hidden payload read
      // EXPLAINED). Record uncertified; the caller treats
      // info/exclude-decided paths as unexplained this time.
      const curMarker = cur.kind === "digest" ? cur.digest : cur.kind;
      INFO_EXCLUDE_SNAPSHOTS.set(key, curMarker);
      return { snap: cur, episodeStart: curMarker, pinned: false };
    }
    // PINNED (certified) only when an ACTIVATION pin certified this
    // entry. A first-sight record (observeIdentity top, no activation
    // pin) is uncertified: its bytes may be worker-seeded, so
    // info/exclude-decided paths stay unexplained (fail closed) —
    // the audit c1 bug-1 shape. `episodeStart` here is then the
    // first-sight bytes, kept only for the snap line.
    return { snap: cur, episodeStart, pinned: INFO_EXCLUDE_ACTIVATION_PINNED.has(key) };
  };
  const { snap: ieSnap, episodeStart: ieStart, pinned: iePinned } = await snapInfoExclude();
  snapLines.push(`info-exclude:${ieSnap.kind === "digest" ? ieSnap.digest : ieSnap.kind}:episode-start=${ieStart}`);
  const sourceExplained = async (src: string): Promise<boolean> => {
    const hit = sourceState.get(src);
    if (hit !== undefined) return hit.kind === "digest";
    let st: IgnoreSnap;
    try {
      if (src === ".git/info/exclude" || src.endsWith("/info/exclude")) {
        // pinned=false (no activation pin on record): an ABSENT file
        // decides nothing (a path decided BY it cannot exist in that
        // case), a present one is unpinned bytes — unexplained.
        st = !iePinned
          ? (ieSnap.kind === "absent" ? { kind: "absent" } : { kind: "unreadable" })
          : ieSnap.kind === "absent"
            ? { kind: "absent" }
            : ieSnap.kind === "digest" && ieSnap.digest === ieStart ? ieSnap : { kind: "unreadable" };
      } else {
        // Committed .gitignore at the base blob (content-addressed).
        const work = await boundRegularDigest(join(cwd, src), IGNORE_SOURCE_CAP);
        if (work.kind !== "digest") { st = work; }
        else {
          const blob = await runObservedGit(cwd, ["rev-parse", `${sha}:${src}`], 10, { maxBytes: 4096 });
          const blobSha = blob.code === 0 && !blob.truncated ? blob.stdout.trim() : "";
          if (blobSha === "") { st = { kind: "unreadable" }; }
          else {
            const cat = await runObservedGit(cwd, ["cat-file", "blob", blobSha], 15, { maxBytes: IGNORE_SOURCE_CAP });
            if (cat.code !== 0 || cat.truncated) { st = { kind: "unreadable" }; }
            else {
              const want = createHash("sha256").update(cat.stdout, "utf8").digest("hex");
              st = work.digest === want ? { kind: "digest", digest: work.digest } : { kind: "unreadable" };
            }
          }
        }
      }
    } catch { st = { kind: "unreadable" }; }
    sourceState.set(src, st);
    snapLines.push(`${src}:${st.kind === "digest" ? st.digest : st.kind}`);
    return st.kind === "digest";
  };
  const unexplained: string[] = [];
  const explained: string[] = [];
  for (const h of hidden) {
    const src = deciding.get(h);
    if (src === undefined) { unexplained.push(h); continue; }
    if (await sourceExplained(src)) explained.push(h);
    else unexplained.push(h);
  }
  unexplained.sort();
  explained.sort();
  return { unexplained, explained, explainedCount: explained.length, snap: snapLines.sort().join("\n") };
}

export async function observeIdentity(cwd: string, sha: string, maxBytes = 64 * 1024 * 1024): Promise<ArtifactIdentity> {
  // accept-identity: record the info/exclude state on EVERY
  // observation's first sight (see pinInfoExcludeSnapshot) — before
  // any early return below can skip it. UNCERTIFIED (certified=false):
  // observeIdentity is not activation, so these bytes can never
  // self-certify as explained (cycle-2 bug 1).
  await pinInfoExcludeSnapshot(cwd, false);
  // MG-C5-F1 (round-2 audit cycle 1): a non-empty `$GIT_DIR/info/attributes`
  // is a highest-precedence conversion source that GIT_ATTR_SOURCE cannot
  // override and the layout digest cannot falsify (unchanged bytes pass).
  // identity as unverifiable (dirty), fail closed. In a NON-GIT dir
  // `rev-parse` fails -> not observable -> same dirty verdict the
  // failing status below would have produced.
  // F2 (audit round 2 follow-up): an UNOBSERVABLE identity must never be
  // comparable. A constant digest here made every unobservable tree equal
  // to every other one (sameArtifact + the post-gate comparison treat
  // equal nonempty dirty digests as the same artifact), so a gate could
  // swap the worktree contents and still read "unchanged". A fresh random
  // nonce is unequal to every other digest, including itself on a
  // re-observation, so the identity can never certify anything.
  if (!(await attributesObservable(cwd))) {
    return unobservableIdentity(sha, `attributes-unobservable:${randomUUID()}`, "[identity-unobservable:attributes]");
  }
  // W3-A1: `-z` gives NUL-separated, UNSAFE-path-QUOTE-FREE records — a
  // filename containing a quote or newline can no longer forge a porcelain
  // line into (or out of) the digest text; the ?? paths are extracted raw.
  // R4-B1 (round-4 audit): this is now the FRESH-INDEX observation — the
  // plain `git status` it replaces trusted the repo's own conversion
  // settings (a tracked `filter=evil` .gitattributes collapsed mutated
  // bytes to the committed blob, probe r4-false-clean) AND a stat-cached
  // index (a prior plain status stamped the mutated file's stat so even a
  // later neutralized scan read it clean). A read-tree-built index under
  // GIT_ATTR_SOURCE=EMPTY_TREE + pinned identity drivers has neither
  // cache nor conversion: every tracked file is re-read and re-hashed
  // raw. A failed/unbuildable fresh observation is dirt we cannot see —
  // fail CLOSED as dirty+unobservable, never clean.
  // R5-F1: build the throwaway observation index ONCE; status AND the
  // `diff HEAD` below both run against it (never the real stat cache),
  // and it is removed when this observation ends.
  const freshBuilt = await buildFreshObservationIndex(cwd);
  if (!freshBuilt.ok) {
    return unobservableIdentity(sha, `fresh-${freshBuilt.reason}\x00${sha}`, `[identity-unobservable:fresh-index ${freshBuilt.reason}]`);
  }
  const fresh = freshBuilt.fresh;
  try {
  const dirty = await observeStatusFresh(cwd, maxBytes, fresh);
  if (!dirty.ok) {
    return unobservableIdentity(sha, `fresh-${dirty.reason}\x00${sha}`, `[identity-unobservable:fresh-index ${dirty.reason}]`);
  }
  // W11-A1/A3 (audit cycle P16, findings A-C1/A-C2): a tracked entry
  // flagged `--assume-unchanged` (tag `h`) or `--skip-worktree` (tag
  // `S`) makes git status BLIND to its on-disk delta — a tampered file
  // observed byte-identically CLEAN (probe: `git update-index
  // --assume-unchanged src.ts; echo BACKDOOR > src.ts` → empty
  // porcelain → accepted-finish). `git ls-files -v` reads the flags
  // straight off the index, immune to the very blindness above: ANY
  // non-`H` entry (h, S, M/K from sparse trees, R reserved…) fails
  // closed. It runs on EVERY observation (not only the clean branch),
  // so flagged entries also move the dirty digest — the tree cannot be
  // stamped "unchanged" while its index flags hide content.
  // A-C2 variant note: the host's own `core.sparseCheckout=false` pin
  // SUPPRESSES the out-of-cone delta on git 2.54 (the flag-stripped
  // status sees nothing) — the ls-files check is what catches it, since
  // the S-tagged entries are what a cone leaves behind.
  const indexFlags = await runObservedGit(cwd, ["ls-files", "-v", "-z"], 10, { maxBytes });
  if (indexFlags.code !== 0) {
    // fail closed: an index we cannot read the flags of is dirt we
    // cannot see (same rule as a failed status).
    return unobservableIdentity(sha, `ls-files-failed:code=${indexFlags.cause}:${indexFlags.code}\x00${indexFlags.stderr.slice(-2048)}`, `[identity-unobservable:ls-files-failed code=${indexFlags.cause}:${indexFlags.code}]`);
  }
  if (indexFlags.truncated) {
    return unobservableIdentity(sha, `ls-files-truncated:${indexFlags.stdout.length}\x00${indexFlags.stderr.slice(-2048)}`, `[identity-unobservable:ls-files-truncated bytes=${String(indexFlags.stdout.length)}]`);
  }
  // `ls-files -v -z` records are "XY path" (X = flag letter); the bare
  // `??`/`M ` one-char-plus-space form of a clean checkout is tag `H`.
  const flagged: string[] = [];
  for (const rec of indexFlags.stdout.split("\0")) {
    if (rec === "") continue;
    const tag = rec[0] ?? "?";
    if (tag !== "H") flagged.push(`${tag}:${rec.slice(2)}`);
  }
  // W11-A3 (finding A-C3): `core.excludesFile=/dev/null` only disables
  // the GLOBAL excludes file — `$GIT_DIR/info/exclude` is always active
  // and lives INSIDE the tree a worker owns (probe: an entry there hid
  // a whole payload → clean identity). `git ls-files --others` applies
  // NO exclude sources unless asked (`--exclude-standard` or explicit
  // `--exclude*`), so it lists every untracked file regardless of
  // .gitignore/info/exclude. Anything it sees that porcelain did not is
  // EXCLUDE-HIDDEN dirt: fail closed, disclosing the hidden paths' digest.
  // accept-identity (2026-12-13): NARROWED — hidden paths EXPLAINED by a
  // pre-base ignore source (committed .gitignore at `sha`, or an
  // info/exclude unchanged from episode start) are legitimate ignored
  // scratch and no longer poison identity (classifyHidden binds the
  // source CONTENTS into the observation, so a post-base edit still
  // moves it). Unexplained hidden paths fail closed EXACTLY as before.
  const othersAll = await runObservedGit(cwd, ["ls-files", "--others", "-z"], 10, { maxBytes });
  if (othersAll.code !== 0) {
    return unobservableIdentity(sha, `ls-files-others-failed:code=${othersAll.cause}:${othersAll.code}\x00${othersAll.stderr.slice(-2048)}`, `[identity-unobservable:ls-files-others-failed code=${othersAll.cause}:${othersAll.code}]`);
  }
  if (othersAll.truncated) {
    return unobservableIdentity(sha, `ls-files-others-truncated:${othersAll.stdout.length}\x00${othersAll.stderr.slice(-2048)}`, `[identity-unobservable:ls-files-others-truncated bytes=${String(othersAll.stdout.length)}]`);
  }
  const porcelainUntracked = new Set<string>();
  for (const rec of dirty.porcelain.split("\0")) {
    if (rec.startsWith("?? ")) porcelainUntracked.add(rec.slice(3));
  }
  const hidden: string[] = [];
  for (const rec of othersAll.stdout.split("\0")) {
    if (rec === "") continue;
    if (!porcelainUntracked.has(rec)) hidden.push(rec);
  }
  hidden.sort();
  // accept-identity: classify explained (pre-base ignore source) vs
  // worker-hidden (post-base source). The ignore-source snapshot is
  // bound into EVERY return below when hidden paths exist: a mid-episode
  // tamper with an ignore source moves the identity even before it hides
  // a payload, and a clean return requires the snapshot to match the
  // base (hook 2: tampering moves the identity).
  let ignoreSnap = "";
  let explainedCount = 0;
  // cycle-2 bug 2: explained scratch bytes are BOUND into every return
  // below (clean stamp AND dirty digest) — two different ignored
  // payloads must never share the identity that funded `complete`
  // (W3-A1's untracked guarantee, restored for explained paths), and a
  // gate that mutates ignored scratch mid-collection must move the
  // identity. The part is folded via `?? ` records exactly like honest
  // untracked content, so the same content digest covers it.
  let explainedPart = "";
  let explainedUnreadable = false;
  // Cycle-4 F2: classifyHidden (and its ignore-snapshot binding) only
  // ran when `hidden` was non-empty — so a diverged shared info/exclude
  // was invisible to an observation whose payload was TRACKED (e.g.
  // force-added under the tampered rule): the payload never enters
  // `hidden`, and t2 integrated over t1's hidden rule (audit c4
  // probe-f2-forceadd; invariant at the snapshot doc: divergence from
  // the activation snapshot is worker-hidden for EVERY task). Bind the
  // tamper into EVERY identity of the activation: pinned snapshot on
  // record + current bytes diverged ⇒ dirty-unobservable regardless of
  // the hidden set. (No pin on record: the top-of-observe first-sight
  // pin just recorded the current bytes, so an unpinned tree still
  // self-measures clean here — classifyHidden's uncertified demotion
  // covers its hidden paths; an activation pin arriving later upgrades
  // only on byte equality, never on diverged bytes.)
  let ieDiverged: { pinned: string; current: string } | undefined;
  {
    const ieKey = await infoExcludeSnapshotKey(cwd);
    const pinnedBytes = INFO_EXCLUDE_SNAPSHOTS.get(ieKey);
    if (pinnedBytes !== undefined) {
      const iePath = resolve(cwd, (await runObservedGit(cwd, ["rev-parse", "--git-path", "info/exclude"], 10, { maxBytes: 4096 })).stdout.trim());
      if (iePath) {
        const cur = await boundRegularDigest(iePath, IGNORE_SOURCE_CAP);
        // Absent and empty-present are the SAME "no rules" state —
        // classifyHidden already treats an absent file identical to
        // the episode-start snapshot bytes as explained; normalize
        // both sides so an operator restore to an empty file reads
        // clean again (accept-identity (e)).
        const norm = (m: string): string => (m === "absent" || m === INFO_EXCLUDE_EMPTY_DIGEST ? "absent" : m);
        const curMarker = cur.kind === "digest" ? cur.digest : cur.kind;
        if (norm(curMarker) !== norm(pinnedBytes)) {
          ieDiverged = { pinned: pinnedBytes, current: curMarker };
        }
      }
    }
  }
  if (ieDiverged !== undefined && hidden.length === 0) {
    // The F2 shape: no untracked hidden paths to classify, but the
    // shared file diverged — a TRACKED payload under the tampered rule
    // must still fail closed. A nonce-free digest over the divergence
    // evidence (unobservable identities never compare equal anyway;
    // the disclosure names the branch).
    return unobservableIdentity(sha, `info-exclude-diverged\x00${sha}\x00pinned=${ieDiverged.pinned}\x00current=${ieDiverged.current}`, "[identity-unobservable:info-exclude-diverged]");
  }
  if (hidden.length > 0) {
    const cls = await classifyHidden(cwd, sha, hidden);
    ignoreSnap = cls.snap;
    explainedCount = cls.explainedCount;
    if (cls.explained.length > 0) {
      explainedPart = await untrackedDigestPart(cwd, cls.explained.map((h) => `?? ${h}`).join("\0") + "\0");
      explainedUnreadable = explainedPart.split("\n").some((l) => l.startsWith("unreadable:"));
    }
    if (cls.unexplained.length > 0) {
      // Worker-hidden untracked content is DIRTY+UNOBSERVABLE by
      // definition — and the digest binds the hidden paths, their
      // CONTENT (streamed), AND the ignore-source snapshot, so two
      // different payloads under one hidden path — or one payload under
      // two different hiding rules — never collide either.
      const hiddenContent = await untrackedDigestPart(cwd, cls.unexplained.map((h) => `?? ${h}`).join("\0") + "\0");
      const id: ArtifactIdentity = { sha, dirty: true, unobservable: true, dirtyDigest: createHash("sha256").update(`untracked-hidden:${String(cls.unexplained.length)}\x00explained=${String(explainedCount)}\x00${cls.unexplained.join("\n")}\x00${hiddenContent}\x00ignore-snap\n${ignoreSnap}`).digest("hex") };
      return discloseIdentity(id, `[identity-unobservable:untracked-hidden count=${String(cls.unexplained.length)} explained=${String(explainedCount)}]`);
    }
    if (ieDiverged !== undefined) {
      // Cycle-4 F2 (hidden present, all classified explained): the
      // shared info/exclude diverged from its pinned snapshot while
      // every hidden path is explained by ANOTHER (committed) source.
      // The tamper is still worker-hidden for EVERY task — force
      // dirty-unobservable, binding the FULL hidden content (explained
      // bytes included: two payloads under one hidden path must move
      // the digest — the W11-A3 invariant this branch must not weaken)
      // plus the divergence evidence and the ignore snapshot.
      const allContent = explainedPart !== "" ? explainedPart : await untrackedDigestPart(cwd, cls.explained.map((h) => `?? ${h}`).join("\0") + "\0");
      const id: ArtifactIdentity = { sha, dirty: true, unobservable: true, dirtyDigest: createHash("sha256").update(`info-exclude-diverged:${String(hidden.length)}\x00${sha}\x00pinned=${ieDiverged.pinned}\x00current=${ieDiverged.current}\x00explained=${String(explainedCount)}\x00${hidden.join("\n")}\x00${allContent}\x00ignore-snap\n${ignoreSnap}`).digest("hex") };
      return discloseIdentity(id, `[identity-unobservable:info-exclude-diverged count=${String(hidden.length)} explained=${String(explainedCount)}]`);
    }
  }
  // R5-B2 (round-5 audit, REGRESSION of the fresh-index port): the fresh
  // index compares HEAD against the WORKTREE, so a staged divergence whose
  // worktree file was restored to HEAD content is invisible in porcelain
  // (proven: index holds `XXXX`, worktree holds `base`, porcelain empty,
  // every ls-files tag `H` → two DISTINCT staged states both observed
  // byte-equal CLEAN, while the integration gate refuses exactly this
  // state at its post-gate staged check). "Clean" must mean the REAL
  // index matches HEAD too — the same command the gate uses, run on the
  // real index (no fresh envExtra) with --no-optional-locks so the check
  // itself never writes that index. Only needed on the clean branch:
  // every dirty path already binds staged CONTENT via write-tree below.
  // exit 0 = index==HEAD, 1 = index!=HEAD (fall through dirty), >=128 or
  // truncated = unreadable -> fail closed as dirt-we-cannot-see.
  if (flagged.length === 0 && dirty.porcelain.trim() === "") {
    const staged = await runObservedGit(cwd, ["--no-optional-locks", "diff-index", "--cached", "--quiet", "--ignore-submodules=none", "--no-ext-diff", "HEAD", "--"], 15, { maxBytes: 1024 * 1024 });
    if (staged.code !== 0 && staged.code !== 1) {
      return unobservableIdentity(sha, `staged-check-failed:code=${staged.cause}:${staged.code}\x00${staged.stderr.slice(-2048)}`, `[identity-unobservable:staged-check-failed code=${staged.cause}:${staged.code}]`);
    }
    if (staged.truncated) {
      return unobservableIdentity(sha, `staged-check-truncated:${String(staged.stdout.length)}`, `[identity-unobservable:staged-check-truncated bytes=${String(staged.stdout.length)}]`);
    }
    if (staged.code === 1) {
      // Staged divergence: DIRTY. Fall through — the digest below folds in
      // `write-tree` of the REAL index, so distinct staged states get
      // distinct digests and never collide with a clean {sha}.
    } else {
      // R6-B3 (round-6 audit): the parent's porcelain is BLIND to what a
      // submodule child hides in its OWN index — an `h`/`S` flag inside
      // the child, or staged divergence there, leaves the parent reading
      // byte-equal clean over real content delta (probe: `cd sub && git
      // update-index --assume-unchanged f; echo X > f` → parent clean).
      // A child we cannot fully observe is dirt-we-cannot-see: fail
      // closed with the discriminator, never {sha}.
      const subBlind = await submoduleBlindnessCheck(cwd);
      if (subBlind !== "") {
        const id: ArtifactIdentity = { sha, dirty: true, unobservable: true, dirtyDigest: createHash("sha256").update(`submodule-blind-clean:${subBlind}\x00${sha}\x00ignore-snap\n${ignoreSnap}`).digest("hex") };
        return discloseIdentity(id, `[identity-unobservable:submodule-blind-clean:${subBlind}]`);
      }
      // accept-identity cycle-2 bug 2: explained hidden paths (pre-base
      // ignore sources) do NOT block a clean-ish return — but the
      // explained BYTES are bound, so two different ignored payloads
      // never share the identity that funded `complete` (audit c1:
      // the bare {sha} certified a tree whose ignored bytes were never
      // measured). Shape: the (c) dirty-branch shape — observable,
      // comparable, repeat-stable, moves with bytes. NO explained
      // paths (or none readable-but-bound) returns the bare {sha}
      // exactly as baseline did.
      if (explainedCount === 0) return { sha };
      if (explainedUnreadable) {
        return unobservableIdentity(sha, `explained-unreadable\x00${sha}`, "[identity-unobservable:explained-unreadable]");
      }
      const id: ArtifactIdentity = { sha, dirty: true, dirtyDigest: createHash("sha256").update(`explained-only\x00${sha}\x00explained=${String(explainedCount)}\x00${explainedPart}\x00ignore-snap\n${ignoreSnap}`).digest("hex") };
      return discloseIdentity(id, `[identity-explained-only count=${String(explainedCount)}]`);
    }
  }
  // Clean means clean: empty porcelain AND a flag-free index AND an
  // exclude-blind others list is the ONLY path that may stamp a tree
  // clean — every failure beyond this point yields dirty-unknown.
  // (With flags present we fall through: the digest below folds the
  // flag list in, so a flagged tree is dirty-unknown AND discriminating.)
  // W2-H1: the index is hashed as CONTENT via `git write-tree` — the
  // returned tree sha is git's own content-addressed digest of every
  // staged path/mode/blob, so `diff.noprefix`, `diff.mnemonicPrefix`,
  // `core.symlinks`, `diff.ignoreSubmodules` and friends can never bend
  // it (unlike any diff OUTPUT).
  const indexTree = await runObservedGit(cwd, ["write-tree"], 10, { maxBytes: 4096 });
  if (indexTree.code !== 0 || indexTree.stdout.trim() === "" || indexTree.truncated) {
    // fail closed: an index we cannot hash (unmerged entries, EACCES,
    // timeout) is dirt we cannot see.
    return unobservableIdentity(sha, `write-tree-failed:${indexTree.cause}:${indexTree.code}\x00${indexTree.stderr.slice(-2048)}`, `[identity-unobservable:write-tree-failed code=${indexTree.cause}:${indexTree.code}]`);
  }
  const indexPart = indexTree.stdout.trim();
  // W2-H1: the worktree delta's OUTPUT bytes are pinned against
  // hostile repo config — `noprefix`/`mnemonicPrefix` were PROVEN to
  // bend `git diff --binary` bytes (experiment: same content, hostile
  // config, different digest); explicit prefixes beat both. ext-diff/
  // textconv could rewrite content wholesale; -c pins hold the rest.
  // W6 (fix round for the W5 cap finding): the diff runs in STREAMING-
  // HASH mode — every byte is digested as it flows, at constant memory,
  // so the 64 MiB capture cap no longer applies to the diff AT ALL: a
  // tracked delta of any size is fully bound (no prefix, no truncation,
  // no size-only marker). The digest is withheld on a cut-short stream
  // (timeout/signal/spawn-error) — fail closed exactly like the old
  // W5-A1 marker, but WITHOUT losing coverage on large deltas.
  // W11-A4 (finding A-M1): clean/smudge filters convert worktree bytes
  // BEFORE diffing, so two different tampered contents routed through a
  // worker-authored filter collapsed to ONE digest (probe: filter
  // `clean=cat >/dev/null; echo CONSTANT` + a .gitattributes the worker
  // wrote). A wildcard `-c filter.*.clean=cat` does NOT defeat it (probe
  // on git 2.54: config wildcards lose to exact keys, so the repo's own
  // `filter.evil.clean` still won). The drivers can only be DEFINED in
  // the repo config (GIT_CONFIG_NOSYSTEM + a closed GIT_ENV kill the
  // other sources), so enumerate every defined driver and override each
  // EXACT key on the command line — `-c <key>=cat` re-sets the same key
  // with command-line precedence, and bare `cat` is the identity
  // conversion (stdin → stdout). `core.attributesFile=/dev/null` cuts
  // the ambient attributes file too (a tracked .gitattributes that
  // assigns a filter survives it, but its driver is now identity).
  // (git 2.54 has no `--no-conversion` flag on diff — probe-verified.)
  const filterPinArgs: string[] = ["-c", "core.attributesFile=/dev/null"];
  // MG-C5-A1 (round-2): the SAME conversion-neutralizing pins the
  // checkout/status observations carry ride the diff too — a gate-set
  // `core.autocrlf`/`core.eol`/`core.symlinks`/`core.ident` must not
  // bend the diff bytes relative to the staged identity.
  for (const [k, v] of PINNED_NEUTRALIZING_CONFIG) filterPinArgs.push("-c", `${k}=${v}`);
  // C2-F1 (p12c5 cycle-2 audit): `process` is enumerated too — it
  // REPLACES clean+smudge when set, so pinning only clean|smudge left a
  // process driver live under a supposedly neutralized observation.
  const filterDefs = await runObservedGit(cwd, ["config", "--get-regexp", "^filter\\..+\\.(clean|smudge|process)$"], 10, { maxBytes: 256 * 1024 });
  // git config --get-regexp exits 1 for "no matches" — that IS clean.
  if (filterDefs.code > 1 || filterDefs.truncated || (filterDefs.code !== 0 && !(filterDefs.code === 1 && filterDefs.stdout.trim() === ""))) {
    // fail closed: drivers we cannot enumerate may all be lying.
    return unobservableIdentity(sha, `filter-enum-failed:code=${filterDefs.cause}:${filterDefs.code}\x00${filterDefs.stderr.slice(-2048)}`, `[identity-unobservable:filter-enum-failed code=${filterDefs.cause}:${filterDefs.code}]`);
  }
  for (const line of filterDefs.stdout.split("\n")) {
    // Key = everything before the LAST ".clean"/".smudge"/".process"
    // token (quoted subsection names may contain spaces; values follow
    // after it). C2-F1b: a `process` driver pins to the EMPTY value
    // (git's documented disable) — `=cat` would SPAWN cat as a filter
    // server whose handshake failure leaves `status` exiting 0 CLEAN
    // (false-clean oracle, probe git 2.54).
    const m = /^(filter\..+\.)(clean|smudge|process)(?=[ \t]|$)/.exec(line);
    if (m?.[1] !== undefined) filterPinArgs.push("-c", m[2] === "process" ? `${m[1]}${m[2]}=` : `${m[1]}${m[2]}=cat`);
  }
  const diff = await runObservedGit(cwd, ["-c", "diff.algorithm=myers", "-c", "diff.ignoreBlankLines=false", "-c", "core.autocrlf=false", ...filterPinArgs, "-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false", "diff", "--binary", "--no-ext-diff", "--no-textconv", "--no-color", "--default-prefix", "--src-prefix=a/", "--dst-prefix=b/", "HEAD"], 60, { hashStdout: true, envExtra: fresh.envExtra });
  // W5-A1 (superseded by W6): a truncated diff used to fail closed as a
  // prefix marker; now any missing digest (stream cut short) or a failed
  // diff fails closed the same way — never a partial stamp.
  const diffPart = diff.code !== 0 || diff.stdoutDigest === undefined
    ? `diff-failed:code=${diff.cause}:${diff.code}:${diff.stdoutDigest ?? "no-digest"}`
    : `sha256:${diff.stdoutDigest}`;
  // W3-A1: untracked content is FOLDED IN (audit finding: two different
  // contents under the same ?? path used to share one identity, so a gate
  // PASS stamped on it could be re-used against bytes it never measured).
  const untrackedPart = await untrackedDigestPart(cwd, dirty.porcelain);
  // W11-A1 (finding A-C1/A-C2): the diff and status are BOTH blind to
  // h/S-flagged entries, so the flagged files' ON-DISK bytes are digested
  // directly here (streamed via fileDigest): two different tampers under
  // one flag must move the identity, not collide on the flag list alone.
  const flaggedContent: string[] = [];
  for (const f of flagged) {
    const p = f.slice(f.indexOf(":") + 1);
    const d = await fileDigest(join(cwd, p));
    flaggedContent.push(`${f}=${d ?? "unreadable"}`);
  }
  // R6-B2 (round-6 audit): the parent's status/diff describe a submodule
  // child only in AGGREGATE — never its bytes — so two distinct child
  // content states (e.g. child HEAD unmoved, worktree edited and
  // reverted between observations while another channel went dirty)
  // could digest IDENTICALLY, letting a PASS stamped on one state
  // certify the other. Fold a deterministic raw walk of every populated
  // child (its HEAD sha + every entry's path/size/content, `.git`
  // skipped) into the digest: child bytes are now part of the identity.
  const gitlinks = await listGitlinks(cwd);
  let subPart = "";
  let subPartial = false;
  if (gitlinks.ok) {
    const r = await submoduleStatePart(cwd, gitlinks.paths);
    subPart = r.part;
    subPartial = r.partial;
  } else {
    subPart = `gitlink-enum-failed:${gitlinks.reason}`;
    subPartial = true;
  }
  // R3-F2 (audit round-3): PARTIAL measurement is unmeasured measurement.
  // A digest built with a failed diff, an unreadable untracked file, or an
  // unreadable flagged file binds everything it COULD read but silently
  // omits what it could not — two observations of trees differing ONLY in
  // the unmeasured part compare equal. Mark such identities `unobservable`
  // (sameArtifact then refuses them, including against themselves). A
  // fully-measured dirty tree (every source digested, just not clean)
  // stays comparable — the F2 dirty-delta semantics are preserved.
  const partialMeasurement =
    diffPart.startsWith("diff-failed:") ||
    untrackedPart.split("\n").some((l) => l.startsWith("unreadable:")) ||
    flaggedContent.some((f) => f.endsWith("=unreadable")) ||
    subPartial ||
    explainedUnreadable;
  // cycle-2 bug 2: explained scratch CONTENT folds into the dirty
  // digest too (audit c1 probe c1: tracked edit + explained-only
  // change digested identically) — the (c) branch binds it exactly
  // like honest untracked content.
  const explainedDirtyPart = explainedCount > 0 ? `\x00ignore-explained=${String(explainedCount)}\x00ignore-snap\n${ignoreSnap}\x00explained-content\n${explainedPart}` : (ignoreSnap !== "" ? `\x00ignore-explained=${String(explainedCount)}\x00ignore-snap\n${ignoreSnap}` : "");
  const id: ArtifactIdentity = {
    sha,
    dirty: true,
    ...(partialMeasurement ? { unobservable: true as const } : {}),
    dirtyDigest: createHash("sha256").update(`porcelain-all\n${dirty.porcelain}\x00index-tree\n${indexPart}\x00diff-binary-head\n${diffPart}\x00untracked\n${untrackedPart}${flaggedContent.length > 0 ? `\x00index-flags\n${flaggedContent.sort().join("\n")}` : ""}${subPart !== "" ? `\x00submodule-state\n${subPart}` : ""}${explainedDirtyPart}`).digest("hex"),
  };
  // cycle-2 minor: a measured-dirty identity needs no disclosure when
  // fully observed; partial (unobservable) ones disclose their branch,
  // and explained-bound ones disclose the count — one line, no digest.
  if (partialMeasurement) {
    return discloseIdentity(id, `[identity-unobservable:partial-measurement explained=${String(explainedCount)}]`);
  }
  if (explainedCount > 0) {
    return discloseIdentity(id, `[identity-dirty-explained count=${String(explainedCount)}]`);
  }
  return id;
  } finally {
    await rm(fresh.dir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function collectAcceptanceEvidence(o: AcceptEvidenceOptions): Promise<EvaluateInput> {
  const task = o.graph.tasks.find((t) => t.id === o.taskId);
  const spec = acceptanceSpecFrom(task?.acceptance);
  const cwd = o.worktreePath ?? o.epPath;

  // 1. Current artifact identity: HEAD of the working tree (authoritative
  //    when git answers). Without a usable git tree the fallback identity
  //    is marked dirty-unknown (W1-C1): the episode dir is not the task's
  //    tree, so claiming "clean @ baseCommit" about it — with gate and
  //    artifact rows measured somewhere else entirely — was the critical
  //    mislabel this closes. The digest labels WHY there is no identity:
  //    "episode-dir" = no worktree was given at all; "worktree-unobservable"
  //    = a worktree was given but git could not answer for it (not a repo,
  //    git missing, etc.) — never "given", which read like a reason.
  let current: ArtifactIdentity = { sha: o.graph.policy?.baseCommit ?? "", dirty: true, unobservable: true, dirtyDigest: createHash("sha256").update(`no-worktree:fallback=${o.worktreePath === undefined ? "episode-dir" : "worktree-unobservable"}`).digest("hex") };
  const head = await runShell("git rev-parse HEAD", cwd, 10, { env: GIT_ENV });
  const preIdentity: ArtifactIdentity = head.code === 0 && head.stdout.trim() !== ""
    ? await observeIdentity(cwd, head.stdout.trim())
    : current;
  // accept-identity (2026-12-13) reason disclosure: the BRANCH + counts
  // ride an evidence.jsonl line (the observation's own appendEvidence
  // seam) so operators never reverse-engineer a digest to learn why
  // `complete` was unreachable. The disclosure is keyed by the identity
  // object observeIdentity minted (identityDisclosures) — the
  // evaluator's declared identity shape is closed and stays untouched
  // (no invented verdicts/keys). cycle-2 (audit c1 minor): writes the
  // PRE-gate identity's disclosure whenever one exists (unobservable
  // OR explained-bound), and the POST-gate identity's at the gate line
  // below — a post-gate unobservable must not have to wait for the
  // loop's next collection to be named.
  const discloseIdentityLine = async (id: ArtifactIdentity): Promise<void> => {
    const disclosed = identityDisclosures.get(id);
    if (disclosed !== undefined) await appendEvidence(o.epPath, id.sha, disclosed);
  };
  await discloseIdentityLine(preIdentity);

  const gates: GateResult[] = [];
  const artifacts: ArtifactEvidence[] = [];
  const claims: EvaluateInput["claims"] = [];
  const blockers: EvaluateInput["blockers"] = [];

  // 2. Policy gate — the ONE deterministic check the host can run itself
  //    (docs/18 §0.1: the host adds no policy; the gate command is the
  //    graph's grant). Evidence: the appended run record.
  //    Unsupported-criteria disclosure (accept-fix, c1 minor): every
  //    criterion/check the host did not itself run as the policy gate is
  //    disclosed here — semantic criteria, deterministic criteria whose
  //    id is not a gate the host ran (acceptanceSpecFrom maps every graph
  //    criterion to kind:"deterministic", so the common `phase-b-wired`
  //    case is exactly this), and non-policy-gate requiredChecks. They are
  //    NOT silently mapped to a gate — the evaluator refuses them
  //    (uncertain criterion:/check: remaining work, never complete); the
  //    gate evidence line discloses the gap at collection time.
  //    W1-M3: timeoutS is VALIDATED (a NaN/huge value fired setTimeout
  //    immediately or overflowed); exec runs with a MINIMAL env (no
  //    inherited secrets) in the task's tree, and the unscored-ness of
  //    host gate exec is disclosed in the evidence line itself.
  const gateCmd = o.graph.policy?.gate?.cmd;
  const rawTimeout = o.graph.policy?.gate?.timeoutS;
  const gateTimeoutS = typeof rawTimeout === "number" && Number.isSafeInteger(rawTimeout) && rawTimeout >= 1 && rawTimeout <= 3600 ? rawTimeout : 120;
  // The identity the gate was actually RUN at, and (W1-M4) the identity
  // AFTER the gate — a mutating gate (e.g. `make dist`) must not have
  // its PASS stamped on the post-mutation tree, and post-gate artifact
  // digests must be stamped on the tree they were measured on.
  let gateRanAt = preIdentity;
  let postGate = preIdentity;
  if (typeof gateCmd === "string" && gateCmd.trim() !== "") {
    // W2-M5: the gate runs under the SAME minimal env (GIT_ENV) as the
    // identity observation — one env for every tree-touching command, so
    // a PASS measured by the gate and the identity stamped under it
    // cannot come from two different gits.
    const r = await runShell(gateCmd, cwd, gateTimeoutS, { env: GIT_ENV });
    const post = await runShell("git rev-parse HEAD", cwd, 10, { env: GIT_ENV });
    // accept-fix [bug]: a FAILED/empty post-gate HEAD lookup must NEVER
    // fall back to preIdentity — that evaluated a PASS at the pre-gate
    // identity with an unknown post-state (proven: complete despite
    // post.code=1). The post-gate tree was not measured, so the current
    // identity is UNOBSERVABLE (nonce digest; sameArtifact refuses it
    // against everything, including the gate's own stamp) and the
    // observation failure is disclosed in the evidence line. The gate
    // row keeps its pre-gate stamp + PASS/FAIL (it did run there), but
    // with current unobservable it can never fund `complete`.
    const postLookupFailed = post.code !== 0 || post.stdout.trim() === "";
    postGate = postLookupFailed
      ? { sha: gateRanAt.sha, dirty: true, unobservable: true, dirtyDigest: createHash("sha256").update(`post-gate-head-unobservable:${randomUUID()}`).digest("hex") }
      : await observeIdentity(cwd, post.stdout.trim());
    const changed = gateRanAt.sha !== postGate.sha || (gateRanAt.dirtyDigest ?? "") !== (postGate.dirtyDigest ?? "");
    // cycle-2 minor: the POST-gate identity's disclosure rides its own
    // line too (pre-gate disclosure happened above) — before the gate
    // evidence line so the marker + the branch sit adjacent in order.
    if (postGate !== gateRanAt) await discloseIdentityLine(postGate);
    // accept-fix c1 minor: disclose every criterion/check this gate run
    // did NOT fund. The policy gate's row is gateId "policy-gate", so a
    // criterion funds only when id === "policy-gate" AND kind is
    // deterministic (evaluator EV7: id IS gate id). acceptanceSpecFrom
    // maps every graph criterion to deterministic, so filtering on kind
    // alone omitted the common non-policy-gate case (e.g. criteria=
    // ["phase-b-wired"]) — id must be checked too. Non-required criteria
    // are disclosed as well: the host still ran no gate for them.
    const unsupported = [
      ...spec.criteria.filter((c) => !(c.id === "policy-gate" && c.kind === "deterministic")).map((c) => `criterion:${c.id}`),
      ...spec.requiredChecks.filter((c) => c !== "policy-gate").map((c) => `check:${c}`),
    ];
    const ref = await appendEvidence(o.epPath, gateRanAt.sha, `gate ${JSON.stringify(gateCmd)} exit=${r.cause === "exit" ? r.code : r.cause}${changed ? " [identity-changed-post-gate]" : ""}${postLookupFailed ? ` [post-gate-observation-failed:code=${post.cause}:${post.code}]` : ""}${unsupported.length > 0 ? ` [unsupported-by-host-gate:${unsupported.join(",")}]` : ""}\n${r.stdout.slice(-2048)}\n${r.stderr.slice(-2048)}`);
    gates.push({ gateId: "policy-gate", pass: r.code === 0, at: gateRanAt, evidenceRef: ref });
  }
  // requiredChecks the host did not itself run have no current PASS —
  // reported as failed with an explicit ref so the evaluator's verdict
  // stays honest (the loop's executor records real check receipts; the
  // host cannot mint them).
  for (const check of spec.requiredChecks) {
    if (check === "policy-gate") continue;
    const ref = await appendEvidence(o.epPath, postGate.sha, `requiredCheck '${check}': no host-run receipt`);
    gates.push({ gateId: check, pass: false, at: postGate, evidenceRef: ref });
  }

  // 3. Artifact observation: exists + content digest (EV4 requires the
  //    digest as the exists-true proof; IO failure → unknown, never true).
  //    W1-M4: digests are taken AFTER the gate and stamped with the
  //    POST-gate identity — the tree they were measured on.
  //    W11-A5 (audit cycle P16, finding A-C4): spec.artifacts is
  //    graph-authored data, and an absolute or `../` path made
  //    `resolve(cwd, p)` mint an exists:true + digest PROOF for a file
  //    OUTSIDE the task's tree — probe A05/A06: a literal no-op worker
  //    declaring one pre-existing absolute file got `accepted-finish`
  //    with the artifact row as the sole structural constraint. Artifact
  //    paths are now CONFINED to the observed tree twice over: lexically
  //    (resolve must stay under the tree root) and by realpath (a symlink
  //    inside the tree pointing out is rejected — the digest must bind
  //    bytes that live in the tree the identity describes). A violating
  //    declaration is journalled as a REJECTED evidence line and yields
  //    exists:false — never a digest.
  const current2 = postGate;
  const rootAbs = resolve(cwd);
  let rootReal = rootAbs;
  try { rootReal = await realpath(rootAbs); } catch { /* tree vanished: digest path fails closed below */ }
  for (const p of spec.artifacts) {
    const full = resolve(rootAbs, p);
    const lexInside = full === rootAbs || full.startsWith(rootAbs + sep);
    let realInside = lexInside;
    if (lexInside) {
      try {
        const real = await realpath(full);
        realInside = real === rootReal || real.startsWith(rootReal + sep);
      } catch { /* ENOENT etc: fileDigest reports the honest exists:false */ }
    }
    if (!lexInside || !realInside) {
      const ref = await appendEvidence(o.epPath, current2.sha, `artifact '${p}': REJECTED — path escapes the observed tree (exists:false, no digest proof)`);
      artifacts.push({ path: p, exists: false, at: current2, evidenceRef: ref });
      continue;
    }
    const digest = await fileDigest(full);
    const ref = await appendEvidence(o.epPath, current2.sha, `artifact '${p}': ${digest !== undefined ? `exists digest=${digest.slice(0, 12)}` : "unreadable"}`);
    if (digest !== undefined) {
      artifacts.push({ path: p, exists: true, digest, at: current2, evidenceRef: ref });
    } else {
      artifacts.push({ path: p, exists: false, at: current2, evidenceRef: ref });
    }
  }

  // 4. No host-side blockers are asserted: worker authority denials and
  //    budget exhaustions are ledger/planner facts the loop already
  //    routes; inventing blockers here would fabricate blocked verdicts.
  return {
    taskId: o.taskId,
    taskRevision: task?.revision ?? 1,
    current: current2,
    spec,
    gates,
    artifacts,
    claims,
    blockers,
    now: now(),
  };
}

/** Build the P8 GatePolicy from the graph's episode policy (docs/12 §1).
 *  The graph is the authority grant; caps flow through verbatim. */
export function gatePolicyFromGraph(graph: EpisodeGraph, episodePath: string): GatePolicy {
  const authority = graph.policy?.authority;
  const rb = graph.policy?.recoveryBudget;
  return {
    episodeId: graph.episodeId,
    caps: {},
    ...(authority !== undefined
      ? {
          authority: {
            root: episodePath,
            paths: [...(authority.paths ?? [])],
            notPaths: [...(authority.notPaths ?? [])],
            ...(authority.allowInstalls !== undefined ? { allowInstalls: authority.allowInstalls } : {}),
            ...(authority.allowNetwork !== undefined ? { allowNetwork: authority.allowNetwork } : {}),
            ...(authority.models !== undefined ? { approvedModels: [...authority.models] } : {}),
            ...(authority.diagnostics !== undefined ? { diagnostics: { ...authority.diagnostics } } : {}),
          },
        }
      : {}),
    allowExternalEffects: authority?.allowExternalEffects === true,
    ...(rb?.maxAttemptsPerTask !== undefined ? { maxAttemptsPerTask: rb.maxAttemptsPerTask } : {}),
    ...(rb?.maxStrategyRepeats !== undefined ? { maxStrategyRepeats: rb.maxStrategyRepeats } : {}),
  };
}

function toLedgerRequest(req: GateRequestLike, taskIdDefault: string): LedgerGateRequest {
  const action = req.action === "resume" ? "resume" : "run"; // ledger gates only spawn classes
  const r = req as GateRequestLike & { paths?: string[]; install?: boolean; network?: boolean; toolCalls?: number; estimate?: { usd?: number; turns?: number } };
  return {
    action,
    actionId: req.actionId,
    ...(req.taskId !== undefined ? { taskId: req.taskId } : { taskId: taskIdDefault }),
    ...(req.attemptId !== undefined ? { attemptId: req.attemptId } : {}),
    authority: { grantedBy: req.authority.grantedBy, sideEffect: req.authority.sideEffect },
    ...(req.model !== undefined ? { model: req.model } : {}),
    ...(req.strategyId !== undefined ? { strategyId: req.strategyId } : {}),
    // W1-M5 support: the FULL §14.7 surface flows into BOTH check and
    // reserve (the same frozen object — see the executorGate cache), so
    // path authority is actually enforced at admission and the receipt's
    // field-by-field binding always has the fields to bind.
    ...(Array.isArray(r.paths) ? { paths: [...r.paths] } : {}),
    ...(r.install === true ? { install: true } : {}),
    ...(r.network === true ? { network: true } : {}),
    ...(typeof r.toolCalls === "number" ? { toolCalls: r.toolCalls } : {}),
    ...(r.estimate !== undefined && typeof r.estimate === "object" ? { estimate: { ...r.estimate } } : {}),
  };
}

// ─── The host ──────────────────────────────────────────────────────────────

/** Wire the real singletons for ONE task in ONE episode and run the
 *  closed recovery loop (docs/18 §1). Never throws for a recoverable
 *  cause — the loop itself never re-throws; host setup failures (bad
 *  graph, unreadable episode) do throw, before any loop state exists. */
const ACTIVE_RECLAIM_PATHS = new Set<string>();
const ACTIVE_STAGE_PATHS = new Set<string>();
/** Canonical same-episode key across caller spellings of the same directory.
 *  Protection sets above recognize one process's own live swap across
 *  separate runHostEpisode invocations, so every invocation must derive the
 *  SAME key for the same directory. The directory is created first (takeLease
 *  creates it anyway) so realpath always has a target; if the canonical path
 *  cannot be established the activation fails closed. No fallback key is
 *  used: a fallback could differ from a later successful realpath and split
 *  the in-process protection identity. */
const epPathIdentity = async (epPath: string): Promise<string> => {
  try {
    await mkdir(epPath, { recursive: true });
    return await realpath(epPath);
  } catch (e) {
    throw new Error(`host: cannot establish a canonical identity for ${epPath} (${(e as NodeJS.ErrnoException).code ?? (e as Error).message}); refusing activation until the episode directory is resolvable`);
  }
};

/**
 * P9/M2 carve (mechanical, behavior-identical): the episode-lease
 * acquisition block extracted VERBATIM from runHostEpisode (the P18-A4
 * "one supervisor per episode" claim + every audit-cycle refinement up
 * through P20c11 — all findings and repro notes travel with the code).
 * Claims `host.lease` under `host.lease.lock`, refuses a live holder,
 * reclaims a dead one with disclosure, and returns an ownership handle:
 *   token   — the per-activation ownership identity (intentScope);
 *   path    — the lease file path (for release-failure disclosure);
 *   held()  — whether OUR claim is currently established;
 *   release — the strict, token-verified, RETRIED release (P20c6-F2).
 * All former closure variables (epPath, epId, episodeId, log,
 * leaseSwapHoldMs) are parameters; nothing else changed. See docs/20 §2
 * ("one supervisor per episode" — the scheduler holds THE lease).
 */
async function acquireEpisodeLease(args: {
  epPath: string;
  epId: string;
  episodeId: string;
  log: (line: string) => void;
  leaseSwapHoldMs?: number;
}): Promise<{ token: string; path: string; held: () => boolean; release: () => Promise<"released" | "absent" | "failed"> }> {
  const { epPath, epId, episodeId, log } = args;
  // P18-A4 (sol audit cycle 1, the "enforce the exclusion" half): ONE
  // supervisor per episode. The channel's dedup/cap machinery assumes a
  // serialized durable domain; two live `runHostEpisode` instances on one
  // episode (the A3/A4 repros) break that. Claim an exclusive lease file
  // BEFORE any mutation: a stale lease (holder pid dead) is taken over
  // with a disclosure; a live holder refuses this activation up front —
  // before graph, ledger, or runner are touched. This is ownership, not
  // policy: no decision content, only "who may run this episode".
  //
  // P18-C3 (audit cycle 2, finding 2): recovery is SERIALIZED, not
  // optimistic. Read-then-rename is NOT compare-and-swap — two contenders
  // that both observed the same stale bytes could both swap the lease in
  // and both enter protected setup (reproduced: barrier-synchronized
  // takeover, 2 swaps). Stale-checks now run under an `mkdir` lock
  // (atomic on every POSIX filesystem, unlike any lease-file operation),
  // staleness is RE-VERIFIED under the lock, an empty/partial lease is
  // treated as a creation IN PROGRESS (retried, never claimed), and an
  // abandoned lock is only stolen after an age bound. Release requires an
  // OWNERSHIP TOKEN (per-run, written into the body) — a pid alone could
  // delete a lease re-planted by a recycled pid.
  //
  // P19-F1 (follow-up audit of bda9d1f, finding 1): `writeFile(wx)` makes
  // the CREATE atomic but NOT the write that follows it — a reader could
  // observe a partial body (`{`), parse no pid, deem the lease stale, and
  // TAKE OVER from a live creator (reproduced: pause the original writer
  // after `{`, second activation takes over while the first still runs).
  // Every lease publication now goes through stage+link: the full body is
  // written and fsynced into a sibling tmp, then `link()` publishes it —
  // a reader sees either the COMPLETE claim or nothing, and a link never
  // replaces an existing lease (EEXIST = contention). Unparseable fresh
  // content (only producible by a legacy/foreign writer under this
  // protocol) is AMBIGUOUS, never proven-dead: it is takeover-eligible
  // only past the same mtime abandon bound as the empty case.
  const leasePath = join(epPath, "host.lease");
  const leaseLockPath = join(epPath, "host.lease.lock");
  const leaseToken = `${process.pid}.${Math.random().toString(36).slice(2, 12)}.${Date.now().toString(36)}`;
  // P20c8-F3 (R5 audit): pid EQUALS ownership only within one process
  // INCARNATION. The OS recycles pids, so an artifact whose mtime PREDATES
  // this activation cannot be ours — it belongs to a long-dead namesake.
  // NOTE: procStartMs is this ACTIVATION's start (runHostEpisode may run
  // several times in one process), not the OS process start. It drives
  // the STAGED-TMP incarnation rule in the sweep below (a pre-start
  // same-pid tmp is a dead namesake's stage; disk mtimes vs a wall-clock
  // start carry the disclosed clock-skew residual — bounded, and the
  // claim body itself is still pid+token judged at every acquisition).
  // It is NOT used for `.reclaim-` artifacts: a rename preserves the
  // SOURCE lease's old mtime, so an in-flight moved-aside claim cannot be
  // classified from its timestamp. Reclaim ownership is instead the
  // in-memory set below, keyed by canonical episode identity + basename
  // (added before the move, removed when the swap completes), so a live
  // swap is recognized whatever mtime its artifact inherited — and
  // equivalent path spellings of the same episode share the key.
  const procStartMs = Date.now();
  const activeReclaims = ACTIVE_RECLAIM_PATHS;
  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
  const pidAlive = (pid: number): boolean => {
    try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
  };
  // P20-F2 (re-audit of 58c588f, finding 2): the OLD extractor regex-scanned
  // for `"pid":<digits>` anywhere in the bytes — an INCOMPLETE body like
  // `{"pid":2147483647` (truncated JSON, unparseable) yielded a pid and
  // bypassed every ambiguity guard, taking over immediately (reproduced:
  // 245ms, not the 10s abandon bound). A pid is only trustworthy when the
  // WHOLE claim parses as a JSON object with a positive safe-integer pid;
  // anything else is AMBIGUOUS content, not a holder.
  const leasePidOf = (raw: string): number | undefined => {
    let v: unknown;
    try { v = JSON.parse(raw); } catch { return undefined; }
    if (v === null || typeof v !== "object" || Array.isArray(v)) return undefined;
    const pid = (v as { pid?: unknown }).pid;
    if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0) return undefined;
    return pid;
  };
  // MISSING (ENOENT) is not EMPTY: an absent lease is claimable on the
  // next loop (a holder that just released), while an empty-but-present
  // file is a creation IN PROGRESS and must never be claimed blind.
  // P20c11-F1 (R6 audit): an UNREADABLE lease is neither missing nor
  // empty — pre-P20c11 a non-ENOENT read error returned raw:"" , and an
  // aged (past ABANDON_AFTER) lease carrying a LIVE claim was then
  // classified abandoned-empty and taken over (reproduced: a live
  // holder's claim displaced and a second worker admitted while the
  // first ran). New contract: retry a transient failure a bounded 3x
  // (parity with releaseOursClaim); a persistent non-ENOENT error
  // THROWS — ownership that cannot be read is ownership that cannot be
  // judged, so the activation fails closed and the claim on disk is
  // left exactly as found.
  const readLease = async (): Promise<{ missing: boolean; raw: string }> => {
    for (let attempt = 0; attempt < 3; attempt++) {
      try { return { missing: false, raw: await readFile(leasePath, "utf8") }; }
      catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return { missing: true, raw: "" };
        if (attempt === 2) {
          throw new Error(`host: cannot read the lease at ${leasePath} (${(e as NodeJS.ErrnoException).code ?? (e as Error).message}) — ownership is unreadable, refusing activation rather than guessing (P20c11-F1)`);
        }
        await sleep(50); // P20c11 audit: backoff — three BACK-TO-BACK syscalls clear only an instantaneous error; 50ms spans a millisecond-scale transient (parity with the takeover loop's 25ms poll)
      }
    }
    throw new Error("unreachable: the readLease retry bound always returns or throws");
  };
  // P18-C3 F2 (sol audit cycle 3): an empty-but-present lease is a
  // creation IN PROGRESS — never claimable — UNLESS its mtime proves the
  // creator died before its first write. A write follows the create in
  // microseconds; 10s past mtime with still-zero bytes cannot be a live
  // writer on any sane scheduler. This bounds crash recovery (a creator
  // killed mid-init) without ever racing a live one.
  const ABANDON_AFTER_MS = 10_000;
  const leaseAbandoned = async (): Promise<boolean> => {
    try { const st = await stat(leasePath); return Date.now() - st.mtimeMs > ABANDON_AFTER_MS; }
    catch { return false; } // vanished (or unreadable): let the next read decide
  };
  let leaseHeld = false;
  // Strict lease-body ownership: the WHOLE body parses as an object whose
  // TOP-LEVEL token equals ours. Substring membership is NOT ownership
  // (P20c4-F3: {pid:1,token:"foreign",previous:{token:ours}} embeds ours
  // but belongs to the foreign writer — reproduced passing an includes()).
  const leaseBodyIsOurs = (raw: string): boolean => {
    try {
      const v: unknown = JSON.parse(raw);
      return v !== null && typeof v === "object" && !Array.isArray(v)
        && (v as { token?: unknown }).token === leaseToken;
    } catch { return false; }
  };
  // P20c6-F2 (R4 audit, finding 2): ONE release primitive for every path
  // that drops OUR claim, with DISTINCT, RETRIED outcomes. Pre-P20c6 the
  // takeover anomaly self-release and the outer-finally release each made
  // a SINGLE read + SINGLE unlink wrapped in one swallow-everything
  // catch: one transient EIO on either read (the identity check AND the
  // self-release re-read — reproduced CLEANUP_READ_EIO) or on the unlink
  // (reproduced CLEANUP_UNLINK_EIO) abandoned the release, and the outer
  // finally never re-considered it because `leaseHeld` was still false —
  // the episode kept a lease naming our LIVE pid until process exit.
  // New contract:
  //  - "released"   — our claim was there and is gone;
  //  - "absent"     — nothing to release (ENOENT / a holder already
  //                   released it); treated as done, never an error;
  //  - "failed"     — STILL OURS after the retry bound (a persistent
  //                   read/unlink error). The caller MUST disclose it:
  //                   it is a live-pid lease owned by this process, not
  //                   a silent no-op.
  // A transient error burns a retry (three bounded attempts — retries
  // beat a wedge; a claim we cannot prove ours is never touched, so the
  // P20c3-F3 foreign-lease rule stands unchanged).
  type LeaseReleaseOutcome = "released" | "absent" | "failed";
  const releaseOursClaim = async (): Promise<LeaseReleaseOutcome> => {
    for (let attempt = 0; attempt < 3; attempt++) {
      let raw: string;
      try {
        raw = await readFile(leasePath, "utf8");
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return "absent"; // vanished: nothing to release
        continue; // P20c6-F2: transient read error — retry (reproduced CLEANUP_READ_EIO)
      }
      if (!leaseBodyIsOurs(raw)) return "absent"; // not ours (replacement owner / embed) — never touched (P20c3-F3)
      try {
        await unlink(leasePath);
        return "released";
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return "absent"; // raced a release: fine
        // P20c6-F2: transient unlink error — retry while the claim is still ours.
      }
    }
    // exhausted: the claim may still be ours on disk — caller must disclose, not swallow.
    return "failed";
  };
  const refuseSameProcess = (): never => {
    throw new Error(`host: episode ${episodeId} is already activated in this process (lease: ${leasePath}) — refusing a concurrent activation (P18-A4)`);
  };
  const refuseLive = (pid: number): never => {
    throw new Error(`host: episode ${episodeId} is already activated by pid ${pid} (lease: ${leasePath}) — refusing a concurrent activation (P18-A4)`);
  };
  const takeLease = async (): Promise<void> => {
    await mkdir(epPath, { recursive: true });
    const body = JSON.stringify({ pid: process.pid, token: leaseToken, episodeId: episodeId, claimedAt: Date.now() });
    // P19-F1: publish = stage a COMPLETE body (write + fsync), then
    // link() it into place. A concurrent reader never sees a partial
    // claim; link() is no-replace, so two racing creators get exactly
    // one winner (the loser sees EEXIST = contention).
    // The staged publish as a helper (shared by the lease and the lock):
    // full body written + fsynced into a unique tmp, then link()ed into
    // place (no-replace). P20-F3 (re-audit of 58c588f, finding 3): a
    // LIVE-but-paused publisher's staged tmp can age past any time bound
    // (SIGSTOP, fs stall), and a sweeper that judges on age alone unlinks
    // it under us — the resumed publisher died at link() with ENOENT
    // (reproduced). A vanished staging tmp is therefore a RETRY, not a
    // crash: relink once from a fresh stage. EEXIST is contention either
    // way; a second ENOENT (something is racing us aggressively) is
    // surfaced, not looped on.
    const stagedPublish = async (target: string, suffix: string): Promise<boolean> => {
      for (let attempt = 0; attempt < 2; attempt++) {
        const tmp = `${target}.tmp-${process.pid}.${leaseToken}${suffix}${attempt === 0 ? "" : `.${attempt}`}`;
        const protection = `${epId}:${basename(tmp)}`;
        ACTIVE_STAGE_PATHS.add(protection);
        try {
          const handle = await open(tmp, "wx", 0o644);
          try {
            await handle.writeFile(body + "\n", "utf8");
            await handle.sync();
          } finally {
            await handle.close();
          }
          try {
            await link(tmp, target);
            return true;
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
            if ((e as NodeJS.ErrnoException).code === "ENOENT" && attempt === 0) continue; // P20-F3: our stage was removed mid-publish — retry from fresh
            throw e;
          }
        } finally {
          ACTIVE_STAGE_PATHS.delete(protection);
          await unlink(tmp).catch(() => {});
        }
      }
      return false;
    };
    // P20c6-F1 (R4 audit, finding 1): the takeover lock is the single
    // serialization point for every decision about an EXISTING lease, so
    // a fresh EXCLUSIVE publish must yield while it exists. Pre-P20c6 the
    // fast path link()ed a claim against an absent lease even when a
    // recovery was mid-takeover (its swap had removed/replaced the lease
    // view): the reproduced OVERLAPPING_WORKERS schedule admitted a second
    // worker while the first was still running. EEXIST semantics already
    // race only another CREATE; the lock check adds "never ahead of a
    // recovery". An UNREADABLE lock dir is treated as existing (fail
    // closed). The takeover path passes underLock=true: it already holds
    // (and stamped) the lock, so it must not self-block.
    const takeoverLockActive = async (): Promise<boolean> => {
      try { await stat(leaseLockPath); return true; }
      catch (e) { return (e as NodeJS.ErrnoException).code !== "ENOENT"; }
    };
    const publishLease = async (underLock = false): Promise<boolean> => {
      if (!underLock && (await takeoverLockActive())) return false;
      return stagedPublish(leasePath, "");
    };
    // Takeover replacement UNDER the takeover lock (P18-C3 serialization
    // preserved): stage the full body (write + fsync) beside the lease,
    // move the stale claim aside, then link our complete body with
    // no-replace. Readers see complete claims or the brief disclosed gap;
    // a reader never sees a partial body.
    // P20-F1 belt: re-verify after the swap that the lease is still OURS —
    // a claim replaced under us mid-swap makes us walk away rather than
    // proceed believing we hold the episode.
    const replaceLeaseUnderLock = async (): Promise<void> => {
      const tmp = `${leasePath}.tmp-${process.pid}.${leaseToken}.takeover`;
      const gone = `${leasePath}.reclaim-${process.pid}.${leaseToken}`;
      const protection = `${epId}:${basename(gone)}`;
      activeReclaims.add(protection); // publish in-memory protection before staging/rename
      ACTIVE_STAGE_PATHS.add(`${epId}:${basename(tmp)}`);
      try {
        const handle = await open(tmp, "wx", 0o644);
        try {
          await handle.writeFile(body + "\n", "utf8");
          await handle.sync();
        } finally {
          await handle.close();
        }
        // P20c6-F1 (R4 audit, finding 1 — reproduced OVERLAPPING_WORKERS):
        // the swap is NO LONGER a blind rename over the lease. A blind
        // overwrite destroyed a live claim installed mid-swap by a lock
        // thief, and the P20c4 self-release then removed the replaced
        // lease — leaving the episode lease-less (absent) while the
        // thief's worker still ran, so a third process fast-pathed a
        // SECOND concurrent activation. New conditional swap:
        //  1. MOVE the fenced claim aside (rename lease -> .reclaim-*).
        //     ENOENT here = the lease was released under us: claim
        //     exclusive with a no-replace link instead.
        //  2. link() our staged claim in (no-replace): EEXIST means a
        //     rival re-presented the lease mid-swap — an ANOMALY, never
        //     an overwrite.
        //  3. On ANY anomaly after the move (a failed/errored claim-link
        //     or a failed post-swap admission): drop our claim (strict,
        //     retried — P20c6-F2), then link the moved-aside ORIGINAL
        //     back iff the lease is absent (hardlink preserves the old
        //     inode's mtime, so recovery eligibility survives). The
        //     lease never stays absent or ours when we walk away — the
        //     concurrent-activation window closes. A restore that fails
        //     persistently is SURFACED (a lease we moved away must never
        //     vanish silently); an original that was foreign or vanished
        //     is disclosed via `movedBody` for an honest error message.
        // DISCLOSED: steps 1-2 leave a microsecond absence window; it is
        // fenced for fresh creators by the lock-aware publishLease above
        // (this path holds the takeover lock across the swap). The CRASH
        // cost of the window is disclosed: a mover killed between the
        // move and its claim-link leaves the lease ABSENT with the lock
        // stamping its pid. Once that pid is DEAD the next creator's
        // reconcileReclaims links the `.reclaim-` original back
        // (restore-if-vacant, P20c7-F1/F2) and service self-heals
        // immediately — no wait for the steal bound. A mover ALIVE but
        // frozen mid-swap keeps fresh creators fail-closed ("contended",
        // bounded by the 30s steal bound) while its workspace survives
        // untouched. Availability-only, self-healing; the pre-P20c6
        // blind rename had no absence window but destroyed live
        // mid-swap claims (the reproduced OVERLAPPING_WORKERS) — a
        // correctness failure, strictly worse.
        const gone = `${leasePath}.reclaim-${process.pid}.${leaseToken}`;
        // P20c7-F1, hardened by P20c8-F4 (R5 audit): RE-VERIFY under the
        // lock, immediately before the move, that the lease holds no
        // LIVE claim — INCLUDING one naming THIS process. The eligibility
        // decision above was made before mkdir-raced rivals resolved; a
        // rival that re-admitted its LIVE claim in between must not have
        // it moved out from under it (the reproduced OVERLAPPING_WORKERS
        // destroyed exactly such a claim). P20c8: the pre-P20c8 version
        // skipped `prePid === process.pid`, but a second invocation of
        // THIS process takes over via the disclosed delayed-lock-removal
        // race and gets ADMITTED between our eligibility read and this
        // re-verify — its live claim moved aside anyway violated INV-B
        // before any check→act window. A live-pid holder is refused
        // regardless of whose pid it is (a same-pid body with a foreign
        // token is pid REUSE onto us: refuse that too; the F3 incarnation
        // rule never mistakes it for our own claim). This is a check→act
        // narrowing, NOT a fence: a rival frozen between THIS read and
        // the rename still gets its claim moved — the residual is the
        // disclosed P20c3-F1 class (no atomic compare-and-swap primitive
        // exists), and reconcileReclaims restores the moved copy if we
        // die before the relink.
        {
          const pre = await readLease();
          if (!pre.missing) {
            const prePid = leasePidOf(pre.raw);
            if (prePid !== undefined && pidAlive(prePid)) {
              throw new Error(`host: takeover claim on ${leasePath} refused pre-move re-verify (a live pid ${prePid} holds the lease — eligibility was disproved under the lock; P20c7-F1/P20c8-F4)`);
            }
          }
        }
        let movedAside = false;
        try {
          await rename(leasePath, gone);
          movedAside = true;
        } catch (e) {
          activeReclaims.delete(protection);
          if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
          // Released under us (nothing to move): claim exclusive below.
        }
        // Shared anomaly exit: self-release our claim, restore the
        // moved-aside original iff the lease is absent, then throw. The
        // message names the TRUE outcome of each step (P20c6-F2,
        // refined by P20c7-F3/F4) — "released"/"absent"/"failed",
        // "restored"/"occupied by a live claim (pid N)"/"occupied by a
        // stale claim"/"vanished"/"restore failed (…)" /"not-moved" —
        // never a blanket claim that may not hold.
        // The restore is a NO-REPLACE link of exactly what we moved (a
        // replacement owner's live lease is never overwritten: EEXIST
        // means the lease path holds a claim and we leave it alone), so
        // it is a true undo of our move whatever body it carries.
        // P20c7-F3: `gone` is unlinked ONLY once it is provably garbage
        // (the restore linked it back, the occupant outranks it, or it
        // vanished). A FAILED restore keeps it: `gone` is the sole
        // recovery source and the pid-aware reconcile re-links it after
        // we exit.
        const anomaly = async (why: string): Promise<never> => {
          const release = await releaseOursClaim();
          let restore: string;
          let goneIsGarbage: boolean;
          if (!movedAside) {
            restore = "not-moved"; // nothing was moved aside; nothing to restore
            goneIsGarbage = false; // the gone name was never created
          } else {
            try {
              await link(gone, leasePath); // no-replace: EEXIST = the lease path holds a claim now
              restore = "restored";
              goneIsGarbage = true;
            } catch (e) {
              const code = (e as NodeJS.ErrnoException).code;
              if (code === "EEXIST") {
                // P20c7-F4, refined by P20c8-F5 (R5 audit, MEDIUM): the
                // occupant is classified ONLY from what this observation
                // proves. Pre-P20c8, malformed nonempty content was
                // reported as definitively "stale" (the protocol treats
                // it as AMBIGUOUS elsewhere) and an ENOENT on the
                // occupant read — the path is ABSENT now — was reported
                // as "occupied". `gone` is deleted only on outcomes that
                // prove a superseding state (restored, or an occupant
                // observed present); an occupant that vanished or is
                // unreadable keeps the source for reconcile, which
                // re-judges it against the lease path then.
                let occ: string | undefined;
                let occErr: string | undefined;
                try { occ = await readFile(leasePath, "utf8"); }
                catch (oe) { occErr = (oe as NodeJS.ErrnoException).code ?? "error"; }
                if (occ === undefined) {
                  restore = occErr === "ENOENT"
                    ? "the occupant vanished after EEXIST (lease path absent at observation) — recovery source preserved"
                    : `occupant unreadable (${occErr}) — recovery source preserved`;
                  goneIsGarbage = false;
                } else {
                  const occPid = leasePidOf(occ);
                  if (occPid !== undefined) {
                    restore = pidAlive(occPid)
                      ? `occupied by a live claim (pid ${occPid})`
                      : `occupied by a stale claim (dead pid ${occPid})`;
                  } else if (occ === "") {
                    restore = "occupied by an empty partial claim (a writer mid-create)";
                  } else {
                    restore = "occupied by ambiguous content (no trustworthy pid)";
                  }
                  goneIsGarbage = true; // the occupant was OBSERVED present — it outranks the moved copy
                }
              } else if (code === "ENOENT") {
                restore = "vanished"; // the moved original was removed under us
                goneIsGarbage = true; // the name is already gone; unlink is a no-op
              } else {
                restore = `restore failed (${code ?? (e as Error).message}) — recovery source preserved for reconcile`;
                goneIsGarbage = false;
              }
            }
          }
          // `gone` is garbage ONLY when a superseding state was PROVEN
          // (the restore linked the same inode back, or an occupant was
          // observed at the lease path) or it vanished. A FAILED or
          // UNPROVEN restore keeps it: it is the recovery source
          // (P20c7-F3, P20c8-F5).
          if (goneIsGarbage) await unlink(gone).catch(() => {});
          throw new Error(`host: takeover claim on ${leasePath} anomaly (${why}) — self-release ${release}, moved-aside original ${restore} (P20c6-F1/F2, P20c7-F3/F4, P20c8-F5)`);
        };
        try {
          await link(tmp, leasePath);
        } catch (e) {
          const code = (e as NodeJS.ErrnoException).code;
          if (code === "EEXIST") {
            // A rival re-presented the lease mid-swap: not ours to touch
            // or restore over; drop our staged claim and walk away.
            await unlink(gone).catch(() => {}); // not ours to restore over a live lease
            throw new Error(`host: takeover claim on ${leasePath} was replaced mid-swap (a rival re-presented the lease before our no-replace link landed) — refusing to proceed (P20c6-F1)`);
          }
          await anomaly(`claim link failed (${code ?? (e as Error).message})`);
        }
        // P20c3-F1 (audit cycle 2, finding 1): the post-swap READ is a
        // TOCTOU, not a fence — a contender frozen between its lock rmdir
        // and the swap passes every read-based check on its own fresh
        // bytes, and the delayed reclaim double-admits. A read-only fence
        // CANNOT exist: a process that destroys our lock and publishes a
        // fresh lease is indistinguishable (from our side) from the lease
        // being legitimately released and re-created. So the fence is a
        // TIME one: the takeover lock is held for leaseSwapHoldMs AFTER
        // the swap completes (default 0 = pre-P20c3 behavior). Any
        // contender that reclaimed the lock before our swap observes the
        // lock's fresh mtime (bumping its 30s steal bound) or times out
        // and re-observes our live lease. This closes the reproduced
        // delayed-reclaim double-admission; it is a deployment-chosen
        // bound, not a mathematical impossibility result.
        const swapHoldMs = args.leaseSwapHoldMs ?? 0;
        if (swapHoldMs > 0) await sleep(swapHoldMs);
        // Post-swap verification, REWRITTEN after the cycle-4 audit.
        // The cycle-3 version THREW on a lost/vanished stamp — (a) with
        // our just-renamed claim still on disk, never marked held, never
        // released: the reproduced walkaway-wedge left OUR live-pid lease
        // until this process exits; (b) a TRANSIENT stamp-read error was
        // reported as "vanished" and wedged the episode even with no
        // contender (reproduced POST_SWAP_EIO_WEDGE); and (c) the claim
        // identity test was includes(token) — a foreign body merely
        // EMBEDDING ours passed (reproduced POST_SWAP_EMBED).
        // New contract:
        //  - claim STRICTLY ours (whole body parses, top-level token ===
        //    ours) AND stamp ours (or its read errored — an error cannot
        //    disprove the lock we won) -> proceed;
        //  - ANY anomaly -> first ensure we leave NO claim naming our
        //    live pid: release-if-strictly-ours (a replacement owner's
        //    lease is never touched), then throw. A failed takeover can
        //    no longer wedge the episode on our live pid, by construction.
        //    DISCLOSED COST (cycle-5 audit, F4): when the claim is still
        //    intact but the lock stamp hit ENOENT (a rival reclaimed the
        //    lock dir and crashed before stamping), the sole survivor
        //    releases its own VALID claim and this activation fails —
        //    availability-only and self-healing (the next activation
        //    publishes cleanly; probe-verified), and keeping the claim
        //    instead would re-open the P20c3-F1 double-admission.
        let stampOurs = true;
        try {
          const s = await readFile(join(leaseLockPath, "owner"), "utf8");
          stampOurs = s === leaseToken;
        } catch (e) {
          // Same rule as the initial stamp read (P20c3-F2): ENOENT means
          // the lock was torn down (and possibly re-created) under us —
          // NOT ours. Any OTHER error (EIO, EAGAIN, ...) cannot disprove
          // the ownership we just won with a successful wx-create, so it
          // must not fail us — that was the reproduced self-wedge.
          if ((e as NodeJS.ErrnoException).code === "ENOENT") stampOurs = false;
        }
        const mine = await readFile(leasePath, "utf8").catch(() => "");
        const claimOurs = leaseBodyIsOurs(mine);
        if (!claimOurs || !stampOurs) {
          // Same shared anomaly exit (P20c6-F1/F2): self-release OUR
          // claim (strict, token-verified, RETRIED) and restore the
          // moved-aside original iff the lease is absent, so a failed
          // takeover leaves NEITHER a lease naming our live pid NOR the
          // previous owner's claim stranded under the gone name. The
          // message names the actual per-step outcomes; the episode
          // stays recoverable.
          await anomaly(`replaced mid-swap (claim ${claimOurs ? "intact" : "not ours"}, lock stamp ${stampOurs ? "ours/unverifiable" : "lost"})`);
        }
        // Admission complete: the lease path holds OUR verified claim, so
        // the moved-aside copy is definitively garbage (P20c7: even if
        // this unlink fails, the pid-aware reconcile reclaims it once we
        // exit — a dead mover's artifact with an occupied lease path is
        // unlink-only).
        if (movedAside) await unlink(gone).catch(() => {});
      } finally {
        activeReclaims.delete(protection);
        ACTIVE_STAGE_PATHS.delete(`${epId}:${basename(tmp)}`);
        await unlink(tmp).catch(() => {});
      }
    };
    // P20c3-F1: releasing the takeover lock is STAMP-CONDITIONAL. The
    // lock's `owner` file carries our token; deleting a lock whose stamp
    // is gone or names someone else destroys a live acquirer's lock (the
    // reproduced delayed-reclaim theft). DISCLOSED RESIDUAL (cycle-4
    // audit, F4): between the stamp read and the rmdir the stamp could
    // be replaced — an unavoidable check→act TOCTOU without an
    // atomic-compare-delete primitive; `leaseSwapHoldMs` shifts the
    // schedule window but is NOT a scheduler-independent bound.
    const rmIfLockOurs = async (): Promise<void> => {
      try {
        const stamp = await readFile(join(leaseLockPath, "owner"), "utf8");
        if (stamp === leaseToken) await rm(leaseLockPath, { recursive: true, force: true });
      } catch { /* vanished or unreadable: not ours to remove */ }
    };
    // P20c8-F2 (R5 audit, finding 2): a takeover lock whose `owner`
    // stamp names a provably DEAD pid is HELD BY NOBODY — no live
    // process carries that token. The 30s steal bound exists to fence a
    // thief frozen mid-acquisition, but a frozen thief's stamp names a
    // LIVE pid (SIGSTOP keeps it alive); a dead stamper can never
    // finish, and with the lease absent/vacant the episode sat wedged
    // for the whole bound (reproduced R5-F2: fresh dead-stamped lock +
    // reconcile-restored claim → "contended" for 30s despite the
    // disclosure claiming immediate self-heal). Clear it NOW: re-read
    // the stamp immediately before the rm to narrow the check→act
    // window, and disclose the residual (a lock recreated between the
    // re-read and the rm loses it — the same P20c4-F4 class already
    // accepted for rmIfLockOurs, and the swap's own no-replace/pre-move
    // checks still hold INV-A). An UNSTAMPED or uninterpretable-stamp
    // lock keeps the age bound; a stamp naming a REUSED live pid is
    // judged alive (conservative, disclosed).
    const clearDeadStampedLock = async (): Promise<boolean> => {
      let stampRaw: string;
      try { stampRaw = (await readFile(join(leaseLockPath, "owner"), "utf8")).trim(); }
      catch { return false; } // no/unreadable stamp: age bound decides
      if (stampRaw === leaseToken) return false; // OUR OWN lock: never self-steal
      const stampPid = Number(stampRaw.split(".")[0] ?? "");
      if (!Number.isSafeInteger(stampPid) || stampPid <= 0) return false;
      if (pidAlive(stampPid)) return false; // live (or reused-pid live): never torn down
      try {
        const recheck = (await readFile(join(leaseLockPath, "owner"), "utf8")).trim();
        if (recheck !== stampRaw) return false; // stamp changed under us: a new acquirer holds it
        await rm(leaseLockPath, { recursive: true, force: true });
        log(`host-lease: takeover lock stamped by dead pid ${stampPid} held by nobody — cleared immediately, no 30s steal wait (P20c8-F2)`);
        return true;
      } catch { return false; } // vanished/errored: next attempt decides
    };
    // Crash hygiene: a publisher killed between staging and linking leaves
    // an orphaned lease/lock tmp. Reclaim is PID-AWARE (P20-F3): our own
    // in-flight tmps are never touched, a tmp naming a DEAD process is
    // garbage at any age, and only FOREIGN tmps (no pid we can judge)
    // fall back to the age bound. An aged-but-LIVE publisher's stage now
    // survives; if some other remover still gets it, stagedPublish retries.
    // P20c7: `.reclaim-` artifacts are handled by reconcileReclaims BELOW
    // (run first) — they are potential recovery sources, not blind
    // garbage — so this sweep is staged-tmp names only.
    // ── P20c7 (audit cycle 4, F1/F2): reconcile crashed-mover artifacts. ──
    // A takeover's `.reclaim-<pid>` file IS the previous owner's claim
    // between the move and the relink. While a LIVE mover holds it the
    // artifact is its workspace (never touched); once its owner is dead
    // or uninterpretable it is EITHER the recovery source (lease path
    // vacant → restore it: a no-replace link, so a racing owner or a
    // concurrent restorer always wins) OR garbage (the lease path holds a
    // claim → the moved copy is stale). Restoring BEFORE discarding is
    // what makes a mover crash self-healing: the old cycle's pid-aware
    // sweep unlinked a dead mover's artifact sight-unseen, which — with
    // the lease absent — destroyed the only recovery source and left the
    // episode wedged (reproduced wedge: next creator "contended" until
    // the lock's steal bound).
    const isReclaimName = (n: string): boolean => n.startsWith("host.lease.reclaim-");
    const reclaimOwnerPid = (n: string): number | null => {
      const m = /^host\.lease\.reclaim-(\d+)\./.exec(n);
      if (m === null) return null;
      const pid = Number(m[1]);
      return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
    };
    // Restore every DEAD/UNKNOWN-owner artifact whose lease path is
    // vacant. P20c8 (R5 audit, findings 1 & 3):
    //  - the source is unlinked ONLY after a PROVEN superseding outcome
    //    (restore linked; an occupant OBSERVED at the lease path). A
    //    transient link error (EIO, EAGAIN, ...) PRESERVES the source —
    //    pre-P20c8 an errored link fell through to unlink and destroyed
    //    the only recovery source (reproduced R5-F1: two reconcilers
    //    both failing their links with EIO lost the wedge permanently);
    //  - an own-pid artifact is skipped ONLY while it is in this
    //    process's active-reclaim set (an in-flight swap of this very
    //    invocation, registered by canonical episode identity +
    //    basename before the move). It is never judged by mtime: rename
    //    preserves the SOURCE lease's old mtime, so a live swap's
    //    artifact can look arbitrarily old. A same-pid artifact NOT in
    //    the set belongs to a dead namesake incarnation and IS
    //    reconciled (P20c8-F3).
    // Returns the number of claims restored.
    const reconcileReclaims = async (): Promise<number> => {
      let restored = 0;
      let names: string[];
      try {
        names = await readdir(epPath);
      } catch (e) {
        // Recovery cannot be judged if it cannot be observed. Fail closed:
        // a durable source may hold the only copy of a live claim.
        throw new Error(`host: cannot inspect recovery sources in ${epPath} (readdir failed: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}); refusing activation until ownership is resolved`);
      }
      for (const n of names) {
        if (!isReclaimName(n)) continue;
        const ownerPid = reclaimOwnerPid(n);
        const full = join(epPath, n);
        if (ownerPid === process.pid) {
          // A rename preserves the original lease mtime, so only the
          // in-memory active set can identify this process's live swap.
          // The identity is the canonical episode directory plus the
          // basename, so equivalent path spellings cannot evade it.
          if (activeReclaims.has(`${epId}:${basename(n)}`)) continue;
        } else if (ownerPid !== null && pidAlive(ownerPid)) {
          continue; // live mover's workspace (namesake-reuse of a FOREIGN live pid is the disclosed residual — no portable start-time probe)
        } else if (ownerPid === null) {
          // Uninterpretable owner: UNKNOWN, not dead — same age bound as
          // the tmp sweep before touching it.
          try {
            if (Date.now() - (await stat(full)).mtimeMs <= ABANDON_AFTER_MS) continue;
          } catch { continue; } // vanished mid-reconcile
        }
        // no-replace link: vacant → we restore it. On EEXIST the occupant
        // is judged by OBSERVATION before the source is removed
        // (P20c8-F5 discipline): occupant present → the moved copy is
        // superseded garbage; occupant vanished/unreadable → the source
        // survives for the next reconcile. Any other link error preserves
        // the source (P20c8-F1).
        let proven: boolean;
        try {
          await link(full, leasePath);
          restored++;
          proven = true;
        } catch (e) {
          const code = (e as NodeJS.ErrnoException).code;
          if (code === "ENOENT") continue; // the source vanished under us: nothing left either way
          if (code !== "EEXIST") {
            // A failed restore does not establish that the lease is vacant.
            // Fail closed: do not continue to the fresh-publish path while
            // a recovery source may hold the sole copy of a live claim.
            throw new Error(`host: cannot reconcile recovery source ${full} (restore link failed: ${code ?? (e as Error).message}); refusing activation until ownership is resolved`);
          }
          try { await readFile(leasePath, "utf8"); proven = true; }
          catch (oe) {
            if ((oe as NodeJS.ErrnoException).code === "ENOENT") {
              throw new Error(`host: cannot reconcile recovery source ${full} (lease path vanished after EEXIST); refusing activation until ownership is resolved`);
            }
            throw new Error(`host: cannot reconcile recovery source ${full} (lease occupant unreadable: ${(oe as NodeJS.ErrnoException).code ?? "error"}); refusing activation until ownership is resolved`);
          }
        }
        if (proven) await unlink(full).catch(() => {});
      }
      return restored;
    };
    await reconcileReclaims();
    const names = await readdir(epPath).catch((e) => {
      // Staged tmp cleanup is best-effort, but an unreadable directory is
      // inspected ownership — fail closed rather than sweeping blind.
      throw new Error(`host: cannot inspect tmp stages in ${epPath} (readdir failed: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}); refusing activation until ownership is resolved`);
    });
    {
      const nowMs = Date.now();
      for (const n of names) {
        // Staged tmps ONLY (P20c7): `.reclaim-` originals are reconciled
        // above (restore-if-vacant) before any unlink is considered.
        const m = /^host\.lease(?:\.lock)?\.tmp-(\d+)\./.exec(n);
        if (m === null) continue;
        const ownerPid = Number(m[1]);
        const full = join(epPath, n);
        if (ACTIVE_STAGE_PATHS.has(`${epId}:${basename(n)}`)) continue; // another live activation in this process owns this exact stage
        // P20-F2/F3: the sweep is PID-AWARE. A tmp whose owner pid is
        // ALIVE is never touched — a live-but-paused (SIGSTOP) or stalled
        // publisher's stage can age past any time bound, and unlinking it
        // under the publisher was the reproduced crash (link ENOENT).
        // An owner we can prove DEAD makes its tmp garbage at any age.
        // An uninterpretable pid (out of the safe-integer range) is
        // UNKNOWN, not dead — reclaimed only past the age bound.
        // P20c8-F3: our own pid skips only POST-START tmps (incarnation
        // rule) — a pre-start same-pid tmp is a dead namesake's stage.
        if (ownerPid === process.pid) {
          try {
            if ((await stat(full)).mtimeMs < procStartMs) {
              await unlink(full).catch(() => {}); // old same-pid stage: dead namesake
            }
          } catch { /* vanished mid-sweep */ }
          continue; // a live stage from this pid is never touched
        }
        const interpretable = Number.isSafeInteger(ownerPid) && ownerPid > 0;
        try {
          if (interpretable) {
            if (!pidAlive(ownerPid)) { await unlink(full).catch(() => {}); continue; } // dead owner: garbage at any age
            continue; // live owner: its stage survives, whatever its age
          }
          if (nowMs - (await stat(full)).mtimeMs > ABANDON_AFTER_MS) await unlink(full).catch(() => {}); // unknown owner + aged: reclaim
        } catch { /* vanished mid-sweep */ }
      }
    }
    // Fast path: no lease at all — publish exclusive. This races ONLY
    // another creation (both stage+link; exactly one wins) and a recovery
    // (which holds the lock and re-verifies before replacing).
    // P20c7-F2: the reconcile ran BEFORE this path, so a crashed mover's
    // restored claim is judged normally below (live → refuse; stale →
    // re-take under the lock) instead of leaving the path falsely vacant.
    if (await publishLease()) {
      leaseHeld = true;
      return;
    }
    // A lease exists. Recovery loop: every decision about a STALE lease
    // is made under the takeover lock, and re-verified after it is held.
    for (let attempt = 0; attempt < 40; attempt++) {
      const { missing, raw } = await readLease();
      if (missing) {
        // The lease vanished since the failed publish (a holder released
        // it): a takeover lock stamped by a DEAD pid is held by nobody —
        // clear it first (P20c8-F2), or the lock-aware publish would
        // yield to a claim nobody owns until the 30s steal bound. Then
        // undo any crashed mover's pending swap (P20c7-F2 —
        // restore-if-vacant, so a falsely-vacant path is judged on the
        // restored claim), then claim exclusive — races only another
        // create.
        await clearDeadStampedLock();
        await reconcileReclaims();
        if (await publishLease()) {
          leaseHeld = true;
          return;
        }
        continue; // someone beat us: re-evaluate their lease
      }
      if (raw === "") {
        // Empty/partial: a creation IN PROGRESS (open→write window) or a
        // crashed creator. Never claim blind — give the writer a moment.
        // P18-C3 F2 recovery bound: a create→write window is microseconds;
        // an EMPTY lease whose mtime is older than ABANDON_AFTER is
        // evidence its creator died before its first write, so it may be
        // taken over — but only under the takeover lock, re-verified.
        if (!(await leaseAbandoned())) {
          await sleep(25);
          continue;
        }
        // fall through: abandoned-empty is recovery-eligible, serialize.
      }
      const holderPid = leasePidOf(raw);
      if (holderPid === process.pid) refuseSameProcess();
      if (holderPid !== undefined && pidAlive(holderPid)) refuseLive(holderPid);
      if (holderPid === undefined && raw !== "" && !(await leaseAbandoned())) {
        // P19-F1: unparseable FRESH content is AMBIGUOUS, not proven-dead.
        // Under this protocol a complete-but-broken body can only come
        // from a legacy/foreign writer; give it the same abandon bound as
        // the empty case before recovery touches it.
        await sleep(25);
        continue;
      }
      // Stale (dead pid) or abandoned-ambiguous content — take over,
      // disclosed. Serialize.
      //
      // P20-F1 (re-audit of 58c588f, finding 1): the OLD steal was an
      // UNFENCED read-age→rm→mkdir. A thief that read the lock age at T0,
      // froze (SIGSTOP), let the original holder's recovery time out and
      // release, and a THIRD creator publish, then resumed: its stale
      // age-read said "abandoned", rm'ed a FRESH lock, mkdir-ed its own,
      // and it stole the takeover from under a creator that had just won
      // (reproduced: 2 activations + 2 disclosed takeovers of one lease).
      // An unlink that is race-free against any re-creation is impossible
      // (no unlink-at-only-if-unmodified primitive exists), so the fence
      // is: (1) never rm a lock whose owner stamp proves a LIVE holder;
      // (2) after acquiring (mkdir), write an ownership stamp into the
      // lock directory and RE-READ it, then RE-VERIFY — under the lock
      // and before touching anything — that the lease is still exactly
      // the claim we set out to replace AND still stale. A thief frozen
      // between mkdir and verification finds its own lock torn down by a
      // new acquirer (stamp gone/mismatch) or its lease re-check fail,
      // and re-loops instead of stealing.
      let lockHeld = false;
      let outcome: "retry" | "takeover" | "published" = "retry";
      try {
        let mkdirErr: unknown = null;
        try { await mkdir(leaseLockPath); } catch (e) { mkdirErr = e; }
        if (mkdirErr === null) {
          lockHeld = true;
          const stampPath = join(leaseLockPath, "owner");
          try {
            await writeFile(stampPath, leaseToken, { flag: "wx" });
            // Verification re-read. P20c3-F2 (audit cycle 2, finding 2):
            // the old code bailed on ANY error here — a TRANSIENT read
            // error (EIO) after a SUCCESSFUL exclusive stamp-write threw
            // away an ownership we provably had AND left our lock (stamp:
            // our live pid) on disk un-reclaimable (the steal path sees a
            // live owner forever) — the reproduced self-wedge. ENOENT
            // means the lock was torn down and re-created under us (not
            // ours — retry); any other error cannot DISPROVE the
            // wx-create we just won, so ownership stands and the
            // lease-level re-verification below still fences the swap.
            try {
              if ((await readFile(stampPath, "utf8")) !== leaseToken) lockHeld = false;
            } catch (e) {
              if ((e as NodeJS.ErrnoException).code === "ENOENT") lockHeld = false; // vanished: not ours
            }
          } catch {
            lockHeld = false; // stamp absent/occupied/failed: not ours — do NOT touch the lease
          }
          if (!lockHeld) {
            // P20c3-F2: a bail must not leave OUR freshly-created lock
            // (with our stamp, naming our live pid) wedging every future
            // acquirer. Stamp-conditional: removes only what is ours.
            await rmIfLockOurs();
          }
          if (lockHeld) {
            // Fence re-verification: the takeover premise must still hold.
            const cur0 = await readLease();
            if (cur0.missing) {
              // Released under us: claim exclusive (races only another
              // create). underLock=true: WE hold the takeover lock, so
              // the P20c6-F1 lock check must not self-block here.
              if (await publishLease(true)) outcome = "published";
            } else if (cur0.raw !== raw) {
              // The lease changed since our observation (a creator won or a
              // takeover happened): our staleness premise is dead — re-decide
              // from scratch, never act on stale bytes.
            } else if (cur0.raw.trim() === "") {
              if (await leaseAbandoned()) {
                log(`host-lease: empty lease on ${epPath} older than ${ABANDON_AFTER_MS}ms (creator died before first write) — taking over`);
                outcome = "takeover";
              }
            } else {
              const curPid0 = leasePidOf(cur0.raw);
              if (curPid0 === process.pid) refuseSameProcess(); // throws; finally releases the lock
              if (curPid0 !== undefined && pidAlive(curPid0)) refuseLive(curPid0); // holder revived/pid-reused: refuse; finally releases
              if (curPid0 === undefined && !(await leaseAbandoned())) {
                // P19-F1/P20-F2: unparseable FRESH content is ambiguous —
                // never proven dead, wait out the abandon bound.
              } else {
                log(`host-lease: stale lease on ${epPath} (holder ${curPid0 ?? "unknown"} not alive${curPid0 === undefined ? `, ambiguous content past ${ABANDON_AFTER_MS}ms abandon bound` : ""}) — taking over`);
                outcome = "takeover";
              }
            }
          }
        } else {
          const code = (mkdirErr as NodeJS.ErrnoException).code;
          if (code !== "EEXIST") throw mkdirErr;
          // P20c8-F2: a stamp naming a provably DEAD pid is held by
          // nobody — clear it immediately (any age), re-loop, and take
          // over on the next iteration. Pre-P20c8 a fresh dead-stamped
          // lock (crashed acquirer) forced the full 30s steal bound even
          // though no live process could ever resume it (reproduced
          // R5-F2 wedge with a reconcile-restored claim).
          if (await clearDeadStampedLock()) continue;
          // Lock held by someone else: steal ONLY if its owner stamp proves
          // the holder DEAD (or it carries no stamp — legacy) AND it is past
          // the age bound. A LIVE holder — even one that froze between its
          // age-observation and our check — is never torn down (P20-F1).
          // (The dead-stamp case no longer needs the bound — see
          // clearDeadStampedLock above; this legacy path now covers
          // UNSTAMPED locks and stamps with an uninterpretable pid.)
          try {
            const st = await stat(leaseLockPath);
            if (Date.now() - st.mtimeMs > 30_000) {
              let ownerAlive = false;
              let stamped = false;
              try {
                const ownerStamp = (await readFile(join(leaseLockPath, "owner"), "utf8")).trim();
                stamped = true;
                const ownerPid = Number(ownerStamp.split(".")[0] ?? "");
                if (Number.isSafeInteger(ownerPid) && ownerPid > 0 && pidAlive(ownerPid)) ownerAlive = true;
              } catch { /* no stamp: judge on age alone (legacy format) */ }
              if (!ownerAlive) {
                await rm(leaseLockPath, { recursive: true, force: true });
                log(`host-lease: takeover lock abandoned ${stamped ? "(owner not alive)" : "(no owner stamp)"} past 30s — reclaimed (P20-F1)`);
              }
            }
          } catch { /* vanished: next attempt may take it */ }
        }
      } finally {
        // NEVER leave our own lock on disk unless we are carrying it into
        // the swap below: normal retry, a published return, AND a refuse
        // throw all release it (the pre-P20 code leaked the lock on the
        // throw paths, wedging recovery behind a stamp naming our own
        // live pid).
        if (lockHeld && outcome !== "takeover") await rmIfLockOurs();
      }
      if (lockHeld && outcome === "takeover") {
        // Lock still ours and fence-verified: swap the claim atomically
        // (rename — a reader never sees a mix), then release the lock.
        // replaceLeaseUnderLock re-checks after the swap that the lease is
        // still OUR claim and that our LOCK still carries our stamp
        // (P20c3-F1: a delayed-reclaim thief makes us walk away).
        // P20c3: release is stamp-conditional — if the lock directory was
        // reclaimed under us, it is NOT ours to delete; the pre-P20c3
        // unconditional rm destroyed a fresh thief lock (the F1 repro).
        try {
          await replaceLeaseUnderLock();
          leaseHeld = true;
          return;
        } finally {
          await rmIfLockOurs();
        }
      }
      if (outcome === "published") {
        leaseHeld = true;
        return;
      }
      await sleep(50);
    }
    throw new Error(`host: episode ${episodeId} lease claim stayed contended (40 attempts on ${leasePath}) — refusing to activate (P18-C3)`);
  };
  await takeLease();
  return { token: leaseToken, path: leasePath, held: () => leaseHeld, release: releaseOursClaim };
}


/** Build the runner pin-freshness gate from the episode S5 norm log
 *  (fold-backed, §14.11.4 dispatch-time gate). Returns null when the
 *  log cannot be constructed; the runner refuses pin-carrying tasks
 *  without a gate (unverified pins never bind). */
export function makeHostPinFreshnessGate(logPath: string): ((task: AttemptTask) => { pass: true } | { pass: false; code: string }) | null {
  let slog: S5Log<{ id: string }>;
  try {
    slog = new S5Log({ path: logPath });
  } catch {
    return null;
  }
  return (task) => {
    try {
      const folded = foldNorms(slog.replay().records.filter((r) => (r as unknown as { kind: string }).kind.startsWith("norm-")));
      if (!folded.ok) return { pass: false, code: "prompt-drift" };
      const verdict = assertPinFreshness(task.normPins ?? [], folded.norms);
      return verdict.pass ? { pass: true } : { pass: false, code: verdict.code };
    } catch {
      return { pass: false, code: "prompt-drift" };
    }
  };
}

/** Locked variant (freshness audit F1): holds the findings S5
 *  claim across fold+verdict+the runner's intent append
 *  (`critical`), so a norm transition cannot land between the
 *  freshness verdict and the pin bind — §14.11.4's "same
 *  serialization as norm transitions". Returns null when the log
 *  cannot be constructed (same lifecycle as the unlocked gate).
 *  Production wiring should prefer this; the unlocked gate remains
 *  for callers that cannot bind under the claim. */
export function makeHostPinFreshnessGateLocked(logPath: string): ((task: AttemptTask, critical: () => Promise<void>) => Promise<{ pass: true } | { pass: false; code: string }>) | null {
  let slog: S5Log<{ id: string }>;
  try {
    slog = new S5Log({ path: logPath });
  } catch {
    return null;
  }
  return async (task, critical) => {
    let verdict: { pass: true } | { pass: false; code: string } = { pass: false, code: "prompt-drift" };
    let criticalError: unknown;
    let criticalRan = false;
    try {
      await slog.withClaimHeld(async (records) => {
        const folded = foldNorms(records.filter((r) => (r as unknown as { kind: string }).kind.startsWith("norm-")));
        if (!folded.ok) return;
        const v = assertPinFreshness(task.normPins ?? [], folded.norms);
        if (!v.pass) {
          verdict = { pass: false, code: v.code };
          return;
        }
        verdict = { pass: true };
        criticalRan = true;
        try {
          await critical();
        } catch (e) {
          criticalError = e;
        }
      });
    } catch {
      // Claim/snapshot faults refuse fail-closed — but a critical
      // (journal) error already captured above wins as the more
      // precise failure; rethrow after the claim releases.
      if (criticalError !== undefined) throw criticalError;
      return { pass: false, code: "prompt-drift" };
    }
    if (criticalError !== undefined) throw criticalError;
    if (verdict.pass && !criticalRan) return { pass: false, code: "prompt-drift" };
    return verdict;
  };
}

/** Prompt digest for pin binding: sha256 over the promptRef file bytes
 *  when readable and within the intake ceiling; null otherwise. */
export function hostPromptDigest(epPath: string, task: { promptRef?: string }): string | null {
  if (task.promptRef === undefined || task.promptRef === "") return null;
  try {
    const text = readFileSync(join(epPath, task.promptRef), "utf8");
    return promptDigestOf(text);
  } catch {
    return null;
  }
}

/** Step A worker-prompt delivery env for an ordinary (non-auditor)
 *  spawn: resolves the graph task's promptRef under the episode dir
 *  and returns the delivery env the spawner passes through (and the
 *  CLI validates against the file bytes). Null when the task carries
 *  no promptRef (legacy REPL spawn, unchanged). A promptRef that is
 *  present but unreadable/oversize THROWS — a graph declaring a
 *  prompt that cannot be delivered must fail loudly at spawn, never
 *  silently spawn an empty REPL worker (the pre-step-A defect). */
export function workerPromptDeliveryEnv(
  epPath: string,
  task: { promptRef?: string },
): Readonly<Record<string, string>> | null {
  if (task.promptRef === undefined || task.promptRef === "") return null;
  // Containment (pressure MAJOR-1): the prompt must resolve INSIDE
  // the episode dir — `../` segments and symlinks escaping epPath
  // refuse. Realpath both sides (prompt must exist to realpath; a
  // missing file refuses as unreadable below).
  let promptPath: string;
  try {
    const epReal = realpathSync(epPath);
    promptPath = realpathSync(join(epReal, task.promptRef));
    if (promptPath !== epReal && !promptPath.startsWith(epReal + "/")) {
      throw new Error("escapes episode dir");
    }
  } catch (e) {
    throw new Error(`worker prompt delivery unreadable: promptRef ${JSON.stringify(task.promptRef)} (${e instanceof Error ? e.message : String(e)})`);
  }
  // Bounded, regular-file-only read (pressure MINOR-2/4): stat first
  // (FIFO/dir refuses instead of blocking the host event loop), size
  // ceiling before allocating, strict UTF-8 decode.
  let text: string;
  try {
    const st = statSync(promptPath);
    if (!st.isFile()) throw new Error("not a regular file");
    if (st.size > 1024 * 1024) throw new Error(`prompt exceeds the 1 MiB intake ceiling (${st.size} bytes)`);
    text = new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(promptPath));
  } catch (e) {
    throw new Error(`worker prompt delivery unreadable: promptRef ${JSON.stringify(task.promptRef)} (${e instanceof Error ? e.message : String(e)})`);
  }
  const digest = promptDigestOf(text); // >1 MiB throws (intake ceiling)
  return { TRE_WORKER_PROMPT_PATH: promptPath, TRE_WORKER_PROMPT_DIGEST: digest };
}

/**
 * buildHostMergePort — the ONE P12 merge-port construction shared by the
 * single-task host (runHostEpisode) and the scheduled host
 * (runScheduledHostEpisode, loopPorts). Extracted verbatim from the
 * single-task wiring (2026-12-13 scheduled close-out): the gate adapter
 * and the executionSeq allocator below are byte-identical to the
 * pre-extraction closure — P12 dedup / seq-high-water / act-unknown
 * semantics, the exact `a-<taskId>-merge-<16 hex>` actionId grammar,
 * consumed-vs-held seq accounting, remedy disclosure, and log-then-act
 * are preserved EXACTLY; only the captured bindings are parameters.
 *
 *   journal          the episode DecisionJournal both paths append to
 *                    (P12 records mirror P4 §14.3 and validate there)
 *   graph            supplies policy.gate (cmd/timeout) for the
 *                    candidate gate
 *   epPath           episode dir: evidence + merge-gate worktrees land
 *                    under it
 *   log              host disclosure sink
 *   repoForMerge     the repo holding BOTH refs (caller's resolution)
 *   episodeBranch    operator-declared integration branch
 *   integrationSeqBump  operator-raised allocation baseline (remedy)
 *
 * Returns undefined when episodeBranch is absent — the executor's
 * `merge-unwired` refusal stays the behavior (docs/15 §3).
 */
function buildHostMergePort(args: {
  journal: DecisionJournal;
  graph: EpisodeGraph;
  epPath: string;
  log: (line: string) => void;
  repoForMerge: string;
  episodeBranch?: string;
  integrationSeqBump?: number;
}): ComposePorts["merge"] | undefined {
  const { journal, graph, epPath, log, repoForMerge, episodeBranch, integrationSeqBump } = args;
  const integrationJournal: IntegrationJournalPort = {
    append: async (record) => { await journal.append(record as SupervisorRecord); },
    read: async () => journal.read(),
  };
  const integrationGate: IntegrationGatePort = {
    run: async (greq) => {
      const runId = `host-gate:${greq.actionId}`.slice(0, 256);
      const shaOk = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(greq.candidateSha);
      const gateCmd = graph.policy?.gate?.cmd;
      if (!shaOk) return { pass: false, runId, sha: "", detail: "candidate-sha-invalid" };
      if (typeof gateCmd !== "string" || gateCmd.trim() === "") return { pass: false, runId, sha: greq.candidateSha, detail: "no-gate-cmd" };
      const rawT = graph.policy?.gate?.timeoutS;
      const timeoutS = typeof rawT === "number" && Number.isSafeInteger(rawT) && rawT >= 1 && rawT <= 3600 ? rawT : 120;
      // P9 audit cycle-1 F3: the directory is UNIQUE per invocation (was
      // actionId-derived: a failed/partial `worktree add` left a
      // deterministic path behind and the RETRY collided with its own
      // residue instead of starting clean). mkdir with the exclusive
      // default (no recursive) proves we own the directory BEFORE git
      // ever sees it, and the retry loop re-rolls on the (astronomical)
      // name collision.
      // F3 (audit round 2 follow-up): every PRE-GATE refusal is decided
      // BEFORE a gate directory is allocated, so a refusal can never leak
      // an empty merge-gate/g-* directory. The attributes check is pure
      // (no writes), and the filter-neutralize check likewise.
      const preGateFilterArgs = await filterNeutralizeArgs(repoForMerge);
      if (preGateFilterArgs === null) {
        return { pass: false, runId, sha: greq.candidateSha, detail: "filter-neutralize-unobservable-pre-gate" };
      }
      if (!(await attributesObservable(repoForMerge))) {
        return { pass: false, runId, sha: greq.candidateSha, detail: "attributes-source-not-empty-pre-gate" };
      }
      const parent = join(epPath, "merge-gate");
      await mkdir(parent, { recursive: true });
      let dir = "";
      for (let attempt = 0; attempt < 8 && dir === ""; attempt++) {
        const cand = join(parent, `g-${greq.actionId.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 64)}-${process.pid}-${Math.random().toString(36).slice(2, 10)}`);
        try { await mkdir(cand); dir = cand; } catch (e) {
          if ((e as NodeJS.ErrnoException)?.code !== "EEXIST") {
            return { pass: false, runId, sha: greq.candidateSha, detail: `gate-dir:${(e as NodeJS.ErrnoException)?.code ?? "mkdir-error"}`.slice(0, 512) };
          }
        }
      }
      if (dir === "") return { pass: false, runId, sha: greq.candidateSha, detail: "gate-dir:collision-exhausted" };
      // OWNERSHIP-COVERED CLEANUP (F3): the add attempt itself is inside
      // the try — git can register a worktree and fail DURING checkout,
      // and a timeout/kill after successful add leaves the same residue.
      // The first `git worktree add` into a mkdir-owned empty dir fails
      // if a registration for that path exists (fresh unique names make
      // that impossible in the normal case), so cleanup is ours on EVERY
      // path: removal is best-effort (a half-added path may answer neither
      // `remove` nor need it) and prune closes the registration window.
      let added = false;
      // p12c5 cycle-1 audit F2: a clean filter that maps altered bytes
      // back to the committed blob makes a REWRITTEN worktree read clean
      // (and a pre-existing smudge driver would convert the checkout
      // itself). The candidate is defined by RAW blob content (merge-tree/
      // commit-tree never applied filters), so the gate worktree is
      // materialized with every conversion neutralized — the on-disk
      // bytes are the candidate's bytes. An unobservable driver set
      // fails closed BEFORE the worktree is even added (checked above,
      // before the gate directory is allocated — F3).
      // MG-C5-F1: the attributes-source refusal is also decided above.
      try {
        // The candidate objects exist in the repo (P12 commit-tree'd them
        // moments ago) even though no ref names them — a detached worktree
        // materializes them without touching the task's tree.
        // MG-C4-A3 (A3 BUG-tracked-eol): a CANDIDATE COMMIT containing a
        // .gitattributes with a conversion rule (e.g. `text eol=crlf`)
        // bends the materialization itself — the commit-tree'd blob is
        // raw, checkout would apply the rule and write CRLF bytes, so
        // the bytes under the gate ≠ the candidate's bytes BEFORE the
        // gate even runs (probe git 2.54). GIT_ATTR_SOURCE pins the
        // attribute interpreter to the empty tree (see EMPTY_TREE_OID).
        const add = await runObservedGit(repoForMerge, [...preGateFilterArgs, "worktree", "add", "--detach", dir, greq.candidateSha], Math.min(timeoutS, 120), { envExtra: { GIT_ATTR_SOURCE: EMPTY_TREE_OID } });
        added = add.code === 0;
        if (!added) {
          return { pass: false, runId, sha: greq.candidateSha, detail: `worktree-add:${(add.stderr.trim() !== "" ? add.stderr : add.stdout).slice(-384)}`.slice(0, 512) };
        }
        const head = await runObservedGit(dir, ["rev-parse", "HEAD"], 30);
        const tested = head.code === 0 ? head.stdout.trim().toLowerCase() : "";
        if (tested !== greq.candidateSha) return { pass: false, runId, sha: tested, detail: "identity-mismatch-materialized" };
        // MG-C3-1 (cycle-3 audit): snapshot the gitdir IDENTITY and the
        // object-store layout (alternates/commondir/gitdir files) BEFORE
        // the command runs — any change during the gate disqualifies the
        // verdict post-run.
        const gitDirBefore = await runObservedGit(dir, ["rev-parse", "--absolute-git-dir"], 10, { maxBytes: 4096 });
        const commonDirBefore = await runObservedGit(dir, ["rev-parse", "--git-common-dir"], 10, { maxBytes: 4096 });
        let layoutBefore = "";
        if (gitDirBefore.code === 0 && gitDirBefore.stdout.trim() !== "" && commonDirBefore.code === 0 && commonDirBefore.stdout.trim() !== "") {
          const gdRaw = gitDirBefore.stdout.trim();
          const cdRaw = commonDirBefore.stdout.trim();
          const gdAbs = resolve(dir, gdRaw);
          const cdAbs = resolve(dir, cdRaw);
          let gdReal = "";
          let cdReal = "";
          try { gdReal = await realpath(gdAbs); } catch { /* fail closed below */ }
          try { cdReal = await realpath(cdAbs); } catch { /* fail closed below */ }
          if (gdReal !== "" && cdReal !== "") layoutBefore = `${gdReal}\n${cdReal}\n${await gitLayoutDigest(gdReal, cdReal, dir)}`;
        }
        if (layoutBefore === "") return { pass: false, runId, sha: greq.candidateSha, detail: "git-layout-unobservable-pre-gate" };
        const r = await runShell(gateCmd, dir, timeoutS, { env: GIT_ENV });
        // P9 audit cycle-1 F2: a PASSING command only measures the
        // candidate if what was tested IS the candidate. `rev-parse HEAD`
        // is a commit POINTER, not the bytes under it: a gate that mutates
        // tracked content, restages, or checks out a different commit
        // before exiting zero would have its verdict stamped on a sha it
        // never tested. Re-observe AFTER the command: HEAD must still be
        // the candidate, and the tracked state must still be the
        // candidate's checkout. UNTRACKED additions are tolerated — the
        // integration candidate is built from COMMITTED content, so files
        // a build step created (dist/) do not change what merges — but a
        // modified/staged/deleted TRACKED path (or any other state we
        // cannot read) fails closed: the tested bytes are no longer the
        // candidate's bytes.
        let mutated = "";
        if (r.cause === "exit" && r.code === 0) {
          const headAfter = await runObservedGit(dir, ["rev-parse", "HEAD"], 30);
          const shaAfter = headAfter.code === 0 ? headAfter.stdout.trim().toLowerCase() : "";
          if (shaAfter !== greq.candidateSha) {
            mutated = `head-moved-post-gate:${shaAfter.slice(0, 12) || "unreadable"}`;
          } else {
            // p12c5 cycle-1 audit F2: a gate can DEFINE a clean filter
            // during its own run (the linked worktree shares the common
            // .git/config), map rewritten bytes back to the committed
            // blob, assign it via .git/info/attributes, and exit 0 with
            // UNSAFE bytes on disk while `status` reads clean — the exact
            // W11-A4 class observeIdentity already neutralizes for its
            // diff. So the re-observation enumerates the driver set
            // FRESH (the config may have changed during the gate — a
            // pre-gate enumeration would be stale) and runs `status`
            // with every conversion pinned to identity: a rewrite can
            // only hide behind a filter, and a neutralized status can
            // only report clean when the ON-DISK bytes really are the
            // candidate's blobs. Unobservable driver set → fail closed.
            const postFilterArgs = await filterNeutralizeArgs(dir);
            if (postFilterArgs === null) {
              mutated = "filter-neutralize-unobservable-post-gate";
            } else {
            // MG-C3-2 (cycle-3 audit): overriding the drivers is NOT
            // enough — cleanliness is also CACHED in the index stat
            // entries. Probe on real git 2.54: a gate defines clean
            // filter mapping altered bytes to the committed blob,
            // rewrites a tracked file, runs a plain `git status` INSIDE
            // the gate (refreshing the stat cache under the poison), and
            // exits 0 — our NEUTRALIZED `update-index --really-refresh`
            // + `status` then still reported the tree CLEAN (empty
            // tracked output) while raw bytes differed. The refresh
            // busted the cache but git re-stamped the entries from
            // on-disk size+mtime without re-converting in the
            // status's window. Fix: a FRESH INDEX BUILT DURING THE
            // OBSERVATION CANNOT CARRY POISON — `read-tree HEAD` into a
            // throwaway GIT_INDEX_FILE materializes pristine stat data,
            // so the following status re-reads and re-converts every
            // tracked file with the pinned identity drivers; altered
            // raw bytes can only report as modified. Verified on the
            // exact reproduction: fresh-index status reports the mutated
            // file (" M base.txt") where the old chain said clean.
            // Unobservable build → fail closed.
            const idxDir = await mkdtemp(join(tmpdir(), "tre-gate-idx-"));
            const idxPath = join(idxDir, "idx");
            try {
              const tree = await runObservedGit(dir, [...postFilterArgs, "read-tree", "HEAD"], 30, { maxBytes: 4 * 1024 * 1024, envExtra: { GIT_INDEX_FILE: idxPath, GIT_ATTR_SOURCE: EMPTY_TREE_OID } });
              if (tree.code !== 0 || tree.truncated) {
                mutated = "fresh-index-build-failed-post-gate";
              } else {
                let idxStat: Awaited<ReturnType<typeof lstat>> | null = null;
                try { idxStat = await lstat(idxPath); } catch { /* fail closed below */ }
                if (idxStat === null || idxStat.size === 0) {
                  mutated = "fresh-index-unwritten-post-gate";
                } else {
                // R5-B1: command-line --ignore-submodules=none — repo-local
                // submodule.<name>.ignore=all must not hide child dirt here
                // either (cmd-line beats config; quiet on uninitialized subs).
                const st = await runObservedGit(dir, [...postFilterArgs, "-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false", "status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignored=matching", "--ignore-submodules=none"], 10, { maxBytes: 4 * 1024 * 1024, envExtra: { GIT_INDEX_FILE: idxPath, GIT_ATTR_SOURCE: EMPTY_TREE_OID } });
                if (st.code !== 0 || st.truncated) {
                  mutated = "tree-state-unreadable-post-gate";
                } else {
                  for (const entry of st.stdout.split("\0")) {
                    if (entry === "") continue;
                    const xy = entry.slice(0, 2);
                    // MG-C4-2 (cycle-2 verifier, repros/A2/eol): "??"
                    // entries are tolerated as CONTENT additions, but
                    // NOT when the path is an ATTRIBUTES file: the gate
                    // materializes exactly the candidate commit, so a
                    // .gitattributes present as untracked was CREATED
                    // during the gate — and attributes files feed git's
                    // BUILT-IN text/eol/ident conversions that no
                    // filter pin can neutralize (probe: `base.txt text
                    // eol=crlf` + rewritten CRLF bytes read clean).
                    // Same class: .gitmodules (submodule interpretation).
                    // MG-C4-A3 (A3 BUG-ignored-staged/ignored-attrs):
                    // the check above is blind to an interpretation file
                    // that the CANDIDATE'S OWN .gitignore excludes (e.g.
                    // a pattern matching `.gitattributes` hides the
                    // gate-written poison from `??`) — `--ignored`
                    // without a value does not consult gitignore-style
                    // patterns at all, so require `--ignored=matching`
                    // and police the `!!` entries by the same segment
                    // rule. Names only are ever read/disclosed here.
                    const p = entry.slice(3);
                    const seg = p.split("/").pop() ?? "";
                    if (xy === "??" || xy === "!!") {
                      if (seg === ".gitattributes" || seg === ".gitmodules" || seg === ".gitignore") { mutated = `untracked-attributes-post-gate:${p.slice(0, 128)}`; break; }
                      continue;
                    }
                    // "!!" with any other name is a gate-created file the
                    // merge never consumes (the CAS moves COMMIT objects,
                    // not the worktree) — tolerated as content.
                    // MG-C4-A3 (A3 BUG-staged-divergence): ANY other
                    // status code means the staged tree or the on-disk
                    // tracked content diverged from HEAD during the gate.
                    mutated = `tracked-mutation-post-gate:${xy}`; break;
                  }
                }
                }
              }
            } finally {
              await rm(idxDir, { recursive: true, force: true }).catch(() => undefined);
            }
            // P9 audit cycle-2 F1: `git status` is BLIND to on-disk deltas
            // of entries flagged `--assume-unchanged` (tag h) or
            // `--skip-worktree` (tag S) — probe: a gate that flags the
            // file, rewrites it, and exits 0 had its PASS stamped on the
            // candidate (accepted-finish/integrated with forged content
            // NEVER tested). Same blindness observeIdentity already fails
            // closed on (W11-A1/A3): read the index tags straight off with
            // `ls-files -v`; any non-`H` entry means the tested bytes are
            // not the candidate's bytes. The read itself failing or
            // truncating is the same blindness class — fail closed.
            if (mutated === "") {
              const flags = await runObservedGit(dir, ["ls-files", "-v", "-z"], 10, { maxBytes: 4 * 1024 * 1024 });
              if (flags.code !== 0 || flags.truncated) {
                mutated = `index-flags-unreadable-post-gate:${flags.code}`;
              } else {
                for (const rec of flags.stdout.split("\0")) {
                  if (rec === "") continue;
                  if ((rec[0] ?? "?") !== "H") { mutated = `index-flag-post-gate:${rec[0]}:${rec.slice(2, 128)}`; break; }
                }
              }
            }
            // MG-C4-A3 (A3 BUG-staged-divergence): the fresh-index
            // status above proves ON-DISK bytes match HEAD, but the
            // gate worktree's OWN index is a second tree the audit
            // showed could diverge while every status stayed clean
            // (the gate `git add`s altered content, then restores the
            // worktree file — status clean, staged tree forged). A
            // staged-vs-HEAD comparison goes straight through the
            // INDEX ENTRIES' content (the stat cache plays no part in
            // a --cached tree comparison): any difference fails the
            // verdict closed. --quiet: exit 0 identical, 1 differs,
            // ≥128 unreadable — all three handled.
            if (mutated === "") {
              // --quiet (= --exit-code, no output): exit 1 means the
              // index differs from HEAD. Without it diff-index exits 0
              // even when entries differ — the staged-only fixture
              // integrated under exactly that (audit finding 1).
              const staged = await runObservedGit(dir, ["--no-optional-locks", "diff-index", "--cached", "--quiet", "--ignore-submodules=none", "--no-ext-diff", "HEAD", "--"], 15, { maxBytes: 1024 * 1024 });
              if (staged.code !== 0 || staged.truncated) {
                mutated = `staged-tree-divergence-post-gate:exit=${staged.code}${staged.truncated ? "+truncated" : ""}`;
              }
            }
            // MG-C4-A3 (A3 BUG-blob-overwrite class): the object store's
            // INTERNAL consistency is part of what the candidate IS. A
            // gate that overwrites a loose object at its hash path (or
            // prunes/grafts the store) makes the SAME sha resolve to
            // different bytes for the next reader while every PATH-level
            // digest stays silent. Empirical (git 2.54, this cycle):
            // `--connectivity-only` EXITED 0 on an overwritten loose
            // blob — it never re-hashes object CONTENT — so the check
            // must be the FULL fsck, which reports "hash-path mismatch"
            // + "missing blob" and exits 1. Run ONCE post-gate (the
            // verdict only needs to prove the store the merge will
            // consume is self-consistent NOW); --no-dangling/--no-root
            // keep the noise down and no path content is read or
            // disclosed (hashes only). Cost: a full store walk per
            // gate — accepted as the price of closing the
            // reinterpretation-at-identity class; a walk that CANNOT
            // finish inside the cap is an unknown, so truncation/
            // timeout fails closed like every other unobservability.
            if (mutated === "") {
              const fs = await runObservedGit(dir, ["fsck", "--no-progress", "--no-dangling", "--"], 300, { maxBytes: 512 * 1024 });
              if (fs.code !== 0 || fs.truncated) {
                mutated = `object-store-fsck-post-gate:exit=${fs.code}${fs.truncated ? "+truncated" : ""}:${fs.stdout.slice(0, 180).replace(/\s+/g, " ")}`;
              }
            }
            // P9 audit cycle-2 F1: replacement refs survive EVERY
            // observation honest-looking if the objects are substituted
            // (proven: HEAD, status, and ls-files all described the
            // SAFE substitute while the raw candidate stayed UNSAFE).
            // --no-replace-objects pins our OWN reads to raw objects, but
            // the refs' mere existence means the repository's shared
            // state was tampered with during the gate — any consumer
            // without the pin (a later operator, a tool on the repo)
            // resolves the substitute. Fail CLOSED: the presence of ANY
            // refs/replace entry after a candidate gate disqualifies it.
            if (mutated === "") {
              const rep = await runObservedGit(repoForMerge, ["for-each-ref", "--format=%(refname)%09%(objectname)", "refs/replace"], 10, { maxBytes: 256 * 1024 });
              if (rep.code !== 0 || rep.truncated) {
                mutated = "replace-refs-unreadable-post-gate";
              } else if (rep.stdout.trim() !== "") {
                mutated = "replacement-refs-post-gate";
              }
            }
            // MG-C3-1 (cycle-3 audit): the gate runs with write access
            // to its own worktree's .git — `git worktree move` or
            // `mv .git <evil> && ln -s <evil> .git` (or rewriting the
            // gitdir/commondir pointers) makes every post-gate read
            // describe a DIFFERENT repository while HEAD still resolves
            // to the candidate sha (the evil repo is an identical clone
            // — probe: post-gate status passed while the real worktree
            // held UNSAFE bytes). Re-check the gitdir identity
            // (realpath'd) AND the object-store layout digest taken
            // pre-gate: any drift fails the verdict closed.
            if (mutated === "") {
              const gitDirAfter = await runObservedGit(dir, ["rev-parse", "--absolute-git-dir"], 10, { maxBytes: 4096 });
              const commonDirAfter = await runObservedGit(dir, ["rev-parse", "--git-common-dir"], 10, { maxBytes: 4096 });
              if (gitDirAfter.code !== 0 || gitDirAfter.stdout.trim() === "" || commonDirAfter.code !== 0 || commonDirAfter.stdout.trim() === "") {
                mutated = "git-layout-unobservable-post-gate";
              } else {
                let gdRealAfter = "";
                let cdRealAfter = "";
                try { gdRealAfter = await realpath(resolve(dir, gitDirAfter.stdout.trim())); } catch { /* mismatch below */ }
                try { cdRealAfter = await realpath(resolve(dir, commonDirAfter.stdout.trim())); } catch { /* mismatch below */ }
                const beforeLines = layoutBefore.split("\n");
                if (gdRealAfter === "" || cdRealAfter === "" || gdRealAfter !== beforeLines[0] || cdRealAfter !== beforeLines[1]) {
                  mutated = "gitdir-relocated-post-gate";
                } else {
                  const layoutAfter = await gitLayoutDigest(gdRealAfter, cdRealAfter, dir);
                  if (layoutAfter !== (beforeLines[2] ?? "")) mutated = "git-layout-drift-post-gate";
                }
              }
            }
            }
          }
        }
        // MG-C4-A3 (A3 BUG timing-status residual) — KNOWN LIMITATION,
        // not closed. The chain above is a sequence of observations taken
        // while a gate-escaped writer (setsid) can still run. A writer
        // that rewrites tracked bytes after the fresh-index status and
        // before this verdict is accepted: reproduced on this build
        // (trace: status END #2 → MUTATE → verdict accepted; the final
        // scan below ran BEFORE the write). Re-running the observation
        // here narrows nothing it cannot prove — only preventing
        // concurrent writes (an enforced isolation boundary or an
        // immutable snapshot) closes it. The merged blob is object-
        // fetched and was proven original in that fixture, so the
        // impact is stale certification of the worktree, not a
        // changed merged tree. Tracked as the deferred enforcement item.
        if (mutated === "") {
          const postFilterArgsFinal = await filterNeutralizeArgs(dir);
          if (postFilterArgsFinal === null) {
            mutated = "filter-neutralize-unobservable-final-quiescence";
          } else {
            const idxDirF = await mkdtemp(join(tmpdir(), "tre-gate-idx-f-"));
            const idxPathF = join(idxDirF, "idx");
            try {
              const treeF = await runObservedGit(dir, [...postFilterArgsFinal, "read-tree", "HEAD"], 30, { maxBytes: 4 * 1024 * 1024, envExtra: { GIT_INDEX_FILE: idxPathF, GIT_ATTR_SOURCE: EMPTY_TREE_OID } });
              let idxStatF: Awaited<ReturnType<typeof lstat>> | null = null;
              try { idxStatF = await lstat(idxPathF); } catch { /* fail closed below */ }
              if (treeF.code !== 0 || treeF.truncated || idxStatF === null || idxStatF.size === 0) {
                mutated = "final-quiescence-index-unobservable";
              } else {
                // R5-B1: same cmd-line submodule pin as the post-gate status.
                const stF = await runObservedGit(dir, [...postFilterArgsFinal, "-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false", "status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignored=matching", "--ignore-submodules=none"], 10, { maxBytes: 4 * 1024 * 1024, envExtra: { GIT_INDEX_FILE: idxPathF, GIT_ATTR_SOURCE: EMPTY_TREE_OID } });
                if (stF.code !== 0 || stF.truncated) {
                  mutated = "final-quiescence-status-unreadable";
                } else {
                  for (const entry of stF.stdout.split("\0")) {
                    if (entry === "") continue;
                    const xy = entry.slice(0, 2);
                    const p = entry.slice(3);
                    const seg = p.split("/").pop() ?? "";
                    if (xy === "??" || xy === "!!") {
                      if (seg === ".gitattributes" || seg === ".gitmodules" || seg === ".gitignore") { mutated = `untracked-attributes-final-quiescence:${p.slice(0, 128)}`; break; }
                      continue;
                    }
                    mutated = `tracked-mutation-final-quiescence:${xy}`; break;
                  }
                }
              }
            } finally {
              await rm(idxDirF, { recursive: true, force: true }).catch(() => undefined);
            }
          }
        }
        const pass = r.cause === "exit" && r.code === 0 && mutated === "";
        try {
          const ref = await appendEvidence(epPath, greq.candidateSha, `merge-gate ${JSON.stringify(gateCmd)} exit=${r.cause === "exit" ? r.code : r.cause}${mutated !== "" ? ` [${mutated}]` : ""}\n${r.stdout.slice(-2048)}\n${r.stderr.slice(-2048)}`);
          return { pass, runId, sha: tested, detail: `exit=${r.cause === "exit" ? r.code : r.cause}${mutated !== "" ? `;${mutated}` : ""}; evidence=${ref}`.slice(0, 512) };
        } catch {
          // Evidence append failed — the verdict stands (the sha binding
          // is the worktree identity, not the evidence file), disclosed.
          return { pass, runId, sha: tested, detail: `exit=${r.cause === "exit" ? r.code : r.cause}${mutated !== "" ? `;${mutated}` : ""}; evidence-append-failed`.slice(0, 512) };
        }
      } finally {
        // NEVER leave a worktree registration or directory behind on ANY
        // path — including a failed or half-completed add (F3).
        // Cycle-3 F1 (genuine-overlap interference): the former trailing
        // `git worktree prune` here REWROTE the shared worktrees
        // registry (`<common>/worktrees/`) while a CONCURRENT sibling
        // gate was mid-flight — and gitLayoutDigest binds that registry,
        // so the sibling's honest gate read `git-layout-drift-post-gate`
        // against its own snapshot and denied a clean candidate
        // (proven under parallel load: gate-evidence
        // `[git-layout-drift-post-gate]` on `sleep 0.8; test -f`).
        // Prune exists to clear registrations whose directories vanished
        // out-of-band; our own cleanup already removes the directory
        // (rm below) AND the live registration (`remove --force` above
        // when added), so a half-added path's stale registration is the
        // only residue prune would clear — and that residue is bounded
        // (unique per-invocation names, never reused) and prunable by
        // the next NON-overlapping maintenance pass. Trading a bounded
        // stale-registration leak for cross-task gate interference is
        // the wrong direction: two honest concurrent gates must not
        // deny each other. The layout digest's worktrees-registry
        // binding stays — a LONE gate mutating the registry still
        // drifts against its own snapshot exactly as before.
        if (added) await runObservedGit(repoForMerge, ["worktree", "remove", "--force", dir], 60).catch(() => undefined);
        try { await rm(dir, { recursive: true, force: true }); } catch { /* best effort */ }
      }
    },
  };
  const mergePort: ComposePorts["merge"] | undefined = episodeBranch !== undefined
    ? {
        integrate: async (mreq) => {
          // Cycle-3 F1 (rebuild-retest): the loop-supplied `retryOf`
          // names the SPENT P12 identity of a provable no-effect
          // dispatch. The allocator below derives executionSeq from
          // the journal as usual, then advances PAST every consumed /
          // no-effect-spent seq it can prove — the spent identity is
          // never re-issued within this call; the retry runs under a
          // FRESH seq (new candidate, new gate) exactly as docs/16 §3
          // prescribes ("recovery is a NEW intent, never a forced
          // retry"). Without journal proof that retryOf's seq is
          // spent, executionSeq is left untouched (P12 dedups honestly).
          const retryOf = typeof (mreq as { retryOf?: unknown }).retryOf === "string" ? (mreq as { retryOf: string }).retryOf : undefined;
          // P12's dedup identity is (repoRoot, episodeId, taskId,
          // episodeBranch, executionSeq) — WITHOUT a bumped seq a second
          // activation replays the first's terminal identity and P12
          // honestly answers already-executed (docs/16 §2: "recovery is a
          // NEW identity (bumped executionSeq)"). The host derives the
          // seq from the journal: the count of ACKED merge outcomes is
          // exactly the number of terminal identities already spent, so
          // the next integration gets the next unused seq — and a
          // restart with an OPEN (unacked) intent recomputes the SAME
          // seq the open intent carries, keeping recovery reachable.
          // P9 audit cycle-2 F2: the OLD count matched actionId by
          // PREFIX `a-${taskId}-merge-` — `t1-merge-x` outcomes embed
          // that prefix and bumped `t1`'s seq (skipping its recovery
          // identity). Count now requires the EXACT P12 action-id
          // grammar (`a-<taskId>-merge-<16 hex>`, the idDigest width)
          // AND the record's OWN episodeId/taskId identity — never
          // another task's terminal.
          // P9 audit cycle-2 F3: a terminal act-unknown outcome spends
          // the seq forever (never counted: counting it would authorize
          // a second external act under a fresh identity blindly). The
          // documented recovery is a NEW identity after reconciliation —
          // so the operator can raise the baseline explicitly via
          // integrationSeqBump, and every act-unknown terminal is
          // DISCLOSED with that remedy on every activation.
          let executionSeq = integrationSeqBump ?? 0;
          // p12c5 cycle-1 audit F3 (durable allocation): the count alone
          // LOSES spent seqs — a merge that ran under an operator-raised
          // bump leaves its terminal ABOVE the count, and the next plain
          // activation re-derives that spent identity: P12 honestly answers
          // already-executed and the task can never integrate new work.
          // Two-part fix: (a) the allocator takes max(bump, count, every
          // persisted seq-high-water record) — a LOWER bump can no longer
          // re-expose a spent seq; (b) each allocation at a NEW high-water
          // appends a seq-high-water record BEFORE the act (log-then-act),
          // so recovery no longer depends on the operator remembering the
          // historical bump flag. Re-deriving the SAME seq across a restart
          // stays reachable (max is idempotent): open-intent recovery under
          // an unchanged journal head computes the identical seq.
          let highWater = 0;
          try {
            const { records } = await integrationJournal.read();
            const exactMergeId = new RegExp(`^a-${(mreq.taskId as string).replace(/[^A-Za-z0-9._-]/g, "\\$&")}-merge-[0-9a-f]{16}$`);
            let actUnknown = 0;
            for (const r of records) {
              if (typeof r !== "object" || r === null) continue;
              const rec = r as { kind?: unknown; acked?: unknown; actionId?: unknown; episodeId?: unknown; taskId?: unknown; notes?: unknown };
              if (rec.kind !== "decision-outcome" || typeof rec.actionId !== "string" || !exactMergeId.test(rec.actionId)) continue;
              if (rec.episodeId !== mreq.episodeId || rec.taskId !== mreq.taskId) continue;
              // P9 audit cycle-3 F2: mirror P12's OWN sticky rule
              // (merge.ts dedup scan): an unacked outcome is a terminal
              // act-unknown ONLY when its notes do not start with
              // "no-effect:" — a PROVABLY effect-free refusal (clean CAS
              // rejection, stale-lock refusal) stays replayable under the
              // SAME identity and must never be announced as stranded.
              if (rec.acked === true) executionSeq++;
              else if (typeof rec.notes !== "string" || !rec.notes.startsWith("no-effect:")) actUnknown++;
            }
            // MG-C5-A3 (round-2 audit): the remedy hint is NOT emitted
            // here any more — see the post-derivation block below. The
            // bump recommendation must exceed the FINAL seq (count AND
            // held high-water); advising before the high-water is folded
            // in recommended a bump that the same journal still refused.
            // F3 (a): a persisted high-water beats a stale/lower bump —
            // spent seqs are remembered DURABLY, not by operator flag.
            // p12c5 cycle-2 audit C2-F3: a high-water record only
            // PROVES its seq was SPENT when the identity reached an
            // ACKED terminal outcome. The old unconditional
            // `rec.seq + 1` advanced past a CRASHED allocation (intent
            // appended, no outcome) — the next activation derived a
            // NEW actionId and P12's open-intent recovery could never
            // see the stranded intent; an act-unknown terminal likewise
            // got advanced past, executing a fresh identity WITHOUT
            // the reconciliation + explicit operator bump the contract
            // requires (the act-unknown terminal lives on the OLD seq,
            // so P12 cannot refuse the new one). Terminal facts are
            // read from the outcome's OWN identity: the record id
            // embeds the allocation seq (`<actionId>#o<seq>[r<k>][f]`
            // — the exact suffix grammar merge.ts lines pin); an
            // unparseable id consumes nothing (fail toward holding,
            // never toward a blind new identity).
            const consumedSeq = new Set<number>();
            for (const r of records) {
              if (typeof r !== "object" || r === null) continue;
              const rec = r as { kind?: unknown; acked?: unknown; actionId?: unknown; episodeId?: unknown; taskId?: unknown; id?: unknown };
              if (rec.kind !== "decision-outcome" || rec.acked !== true) continue;
              if (typeof rec.actionId !== "string" || !exactMergeId.test(rec.actionId)) continue;
              if (rec.episodeId !== mreq.episodeId || rec.taskId !== mreq.taskId) continue;
              if (typeof rec.id !== "string") continue;
              const tail = rec.id.slice(`${rec.actionId}#o`.length);
              const m = /^(\d+)(?:r\d+)?f?$/.exec(tail);
              const allocated = m?.[1] === undefined ? Number.NaN : Number.parseInt(m[1], 10);
              if (Number.isSafeInteger(allocated) && allocated >= 0) consumedSeq.add(allocated);
            }
            for (const r of records) {
              if (typeof r !== "object" || r === null) continue;
              const rec = r as { kind?: unknown; episodeId?: unknown; taskId?: unknown; seq?: unknown };
              if (rec.kind !== "seq-high-water" || rec.episodeId !== mreq.episodeId || rec.taskId !== mreq.taskId) continue;
              if (typeof rec.seq !== "number" || !Number.isSafeInteger(rec.seq) || rec.seq < 0) continue;
              // C2-F3: advance ONLY past CONSUMED allocations (acked
              // terminal observed for that identity). An open intent
              // or an act-unknown/no-effect terminal holds the line:
              // the next activation re-derives the SAME seq, where
              // P12 either recovers the intent on observed reality,
              // replays a provable no-effect, or refuses
              // not-replayable with the operator-bump remedy disclosed
              // above — the three dispositions the contract names.
              // Audit finding 3: an UNRESOLVED allocation (no acked
              // outcome) must still be HELD, not skipped. Skipping it
              // let a restart re-derive seq 0 while the open intent
              // (or act-unknown terminal) lived at the bumped seq,
              // bypassing its recovery. Hold = the allocator must not
              // go BELOW the highest persisted allocation: an
              // unresolved seq is re-derived (executionSeq = seq), so
              // P12 recovers it; a consumed seq advances past it.
              if (consumedSeq.has(rec.seq)) {
                if (rec.seq + 1 > highWater) highWater = rec.seq + 1;
              } else if (rec.seq > highWater) {
                highWater = rec.seq;
              }
            }
            if (highWater > executionSeq) executionSeq = highWater;
            // Cycle-3 F1: advance past the retryOf identity's PROVEN
            // spent seq. The spent proof is the same journaled
            // terminal accounting as the consumed-set above, widened
            // to provable no-effect outcomes under the retryOf
            // actionId (head-moved / advance-failed / gate-failed /
            // conflict-at-construct with unchanged parents — P12
            // wrote `no-effect:` only where nothing happened). The
            // seq is parsed from the outcome id's own `#o<seq>` tail;
            // an unparseable or unproven tail advances nothing.
            if (retryOf !== undefined) {
              let spentSeq = -1;
              for (const r of records) {
                if (typeof r !== "object" || r === null) continue;
                const rec = r as { kind?: unknown; actionId?: unknown; episodeId?: unknown; taskId?: unknown; id?: unknown; notes?: unknown };
                if (rec.actionId !== retryOf || rec.episodeId !== mreq.episodeId || rec.taskId !== mreq.taskId) continue;
                if (rec.kind !== "decision-outcome" || typeof rec.notes !== "string" || !rec.notes.startsWith("no-effect:")) continue;
                const m = typeof rec.id === "string" ? /^(\d+)(?:r\d+)?f?$/.exec(rec.id.slice(`${retryOf}#o`.length)) : null;
                const allocated = m?.[1] === undefined ? Number.NaN : Number.parseInt(m[1], 10);
                if (Number.isSafeInteger(allocated) && allocated > spentSeq) spentSeq = allocated;
              }
              if (spentSeq >= 0 && spentSeq + 1 > executionSeq) {
                log(`integration-rebuild-retest: retryOf=${retryOf} spent-seq=${spentSeq} → fresh executionSeq=${spentSeq + 1} (spent identity never re-issued)`);
                executionSeq = spentSeq + 1;
              }
            }
            // MG-C5-A3 (round-2 audit): emit the act-unknown remedy ONLY
            // after the final seq is derived (count AND held high-water).
            // Seeding an act-unknown terminal at seq7 + high-water7 made
            // the old pre-derivation hint advise `--integration-seq-bump
            // 1` (count was 0): following it re-derived seq 7 — under the
            // held high-water — and P12 refused AGAIN, one bump short.
            // The remedy must EXCEED the derivation the same journal
            // produces, so a fresh actUnknown set recomputes the advice
            // from the completed state: max(executionSeq, seq of each
            // act-unknown terminal) + 1.
            if (actUnknown > 0) {
              let strandedSeq = executionSeq;
              try {
                for (const r of records) {
                  if (typeof r !== "object" || r === null) continue;
                  const rec = r as { kind?: unknown; acked?: unknown; actionId?: unknown; episodeId?: unknown; taskId?: unknown; id?: unknown; notes?: unknown };
                  if (rec.kind !== "decision-outcome" || rec.acked === true) continue;
                  if (typeof rec.actionId !== "string" || !exactMergeId.test(rec.actionId)) continue;
                  if (rec.episodeId !== mreq.episodeId || rec.taskId !== mreq.taskId) continue;
                  if (typeof rec.notes === "string" && rec.notes.startsWith("no-effect:")) continue;
                  const m = typeof rec.id === "string" ? /^(\d+)(?:r\d+)?f?$/.exec(rec.id.slice(`${rec.actionId}#o`.length)) : null;
                  const seqOfTerminal = m?.[1] === undefined ? Number.NaN : Number.parseInt(m[1], 10);
                  if (Number.isSafeInteger(seqOfTerminal) && seqOfTerminal > strandedSeq) strandedSeq = seqOfTerminal;
                }
              } catch { /* hint degrades to executionSeq+1 */ }
              log(`integration-act-unknown: ${actUnknown} merge terminal(s) with unverified side effect at/below the current seq — P12 refuses replay (not-replayable, docs/16 §2); after RECONCILING observed reality (did the CAS land?), an operator-authorized recovery runs with --integration-seq-bump ${String(strandedSeq + 1)}`);
            }
            // F3 (b): log-then-act. Record the allocation BEFORE the
            // merge runs (id-stable per (episode, task, seq), so a retry
            // after a failed append re-records the same tuple). An append
            // failure DEGRADES to the pre-fix derivation — the CAS and
            // P12's dedup still refuse a double act — and is disclosed.
            // Re-deriving the SAME seq across a restart re-appends the
            // same value: max is idempotent, open-intent recovery under
            // an unchanged journal head still computes the identical seq.
            if (executionSeq >= highWater) {
              try {
                await integrationJournal.append({
                  schema: "tre-supervisor/1", kind: "seq-high-water",
                  id: `seqhw-${mreq.episodeId}-${mreq.taskId}-${String(executionSeq)}`,
                  ts: Math.floor(mreq.now), episodeId: mreq.episodeId, taskId: mreq.taskId,
                  seq: executionSeq,
                });
              } catch (e) {
                log(`integration-seq-high-water:append-failed seq=${String(executionSeq)} ${(e as Error)?.name ?? "error"} (spent-seq memory degraded for this allocation)`);
              }
            }
          } catch { /* a read failure falls back to the bumped baseline;
                      P12's own journal guards still refuse a replay honestly */ }
          return integrateTestedCandidate(
            {
              repoRoot: repoForMerge,
              episodeId: mreq.episodeId,
              taskId: mreq.taskId,
              episodeBranch: episodeBranch as string,
              now: mreq.now,
              grantedBy: mreq.grantedBy,
              executionSeq,
            },
            { journal: integrationJournal, gate: integrationGate },
          );
        },
      }
    : undefined;
  return mergePort;
}

export async function runHostEpisode(opts: HostEpisodeOptions): Promise<HostEpisodeResult> {
  const log = opts.log ?? ((line: string) => { process.stderr.write(`supervisor-host: ${line}\n`); });
  const episodeId = opts.graph?.episodeId ?? "unknown";

  // ── graph + S4 scaffold ─────────────────────────────────────────────────
  let graph: EpisodeGraph;
  if (opts.graphPath !== undefined) {
    graph = await readEpisodeGraph(opts.graphPath);
  } else if (opts.graph !== undefined) {
    graph = opts.graph;
  } else {
    throw new Error("host: either graphPath or graph is required");
  }
  assertId(graph.episodeId, "episodeId");
  assertId(opts.taskId, "taskId");
  assertId(opts.grantedBy, "grantedBy");
  // P9 audit cycle-2 F4: the merge-port branch is validated against
  // P12's EXACT grammar (SAFE_ID — a single path element) BEFORE any
  // worker starts, so a name P12 would refuse at integration (e.g.
  // `integrate/ep1`) fails fast at activation instead of burning a
  // whole episode into `context:episodeBranch`. The policy guards
  // (never `main` — case-folded, never the `agent` namespace) stay
  // P12's own per-call authority; this is only the contract alignment.
  if (opts.episodeBranch !== undefined && !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(opts.episodeBranch)) {
    throw new Error(`host: episodeBranch must match ^[A-Za-z0-9][A-Za-z0-9._-]*$ (P12's SAFE_ID grammar — a single git branch-name element, e.g. "episode-${graph.episodeId}")`);
  }
  if (opts.integrationSeqBump !== undefined && (!Number.isSafeInteger(opts.integrationSeqBump) || opts.integrationSeqBump < 0)) {
    throw new Error("host: integrationSeqBump must be a non-negative safe integer");
  }
  const root = opts.episodesRoot ?? join(process.env["HOME"] ?? "/tmp", ".tre", "episodes");
  const epPath = episodeDir(root, graph.episodeId);
  const epId = await epPathIdentity(epPath);

  const lease = await acquireEpisodeLease({ epPath, epId, episodeId: graph.episodeId, log, leaseSwapHoldMs: opts.leaseSwapHoldMs });
  // P18-A4: everything after the claim runs under the lease — a setup
  // throw (bad graph, task-absent, journal open) must release it too,
  // or the dead run keeps the episode locked to this (alive) process.
  try {

  await createEpisodeLayout(root, graph.episodeId, graph); // idempotent

  // Cycle-3 F2: ONE certified info/exclude snapshot per repo per
  // activation (see beginInfoExcludeActivation) — this activation's
  // first pin certifies; later ensures in the same activation never
  // re-certify diverged bytes of the shared gitdir file.
  beginInfoExcludeActivation();

  // accept-identity (2026-12-13): pin the episode-start info/exclude
  // snapshot under the task's worktree key BEFORE any worker runs — the
  // base from which classifyHidden judges "unchanged" (a mid-episode
  // edit then fails closed as worker-hidden). Best-effort: an unreadable
  // tree leaves the pin to observeIdentity's first-sight fallback, and a
  // provisioned per-task worktree (linked worktree sharing this gitdir's
  // info/exclude) resolves to the same key through rev-parse.
  if (opts.worktreePath !== undefined) {
    // cycle-2 bug 1: keyed CANONICALLY by the shared gitdir file
    // (cycle-3 F2) through the SAME pin observeIdentity keys by —
    // never a bespoke set (prologues that overwrite recorded bytes
    // would launder a prior worker's tamper into the base). Certified:
    // this pin runs before any worker (the certification source).
    try { await pinInfoExcludeSnapshot(opts.worktreePath, true); } catch { /* a failed pin leaves the worktree unpinned: classifyHidden fails closed on it */ }
  }

  const task = graph.tasks.find((t) => t.id === opts.taskId);
  if (task === undefined) throw new Error(`host: task ${JSON.stringify(opts.taskId)} not in graph ${graph.episodeId}`);

  const sessionPath = opts.sessionPath ?? join(epPath, "sessions", `${opts.taskId}.jsonl`);
  const steerPath = opts.steerPath ?? join(epPath, "steer.jsonl");

  // ── durable singletons ──────────────────────────────────────────────────
  const journal = await DecisionJournal.forEpisode(epPath);
  const ledger = await BudgetLedger.forEpisode(epPath);
  const policy = gatePolicyFromGraph(graph, epPath);
  const pinGate = makeHostPinFreshnessGate(opts.normsLogPath ?? join(epPath, "findings.jsonl"));
  const pinGateLocked = makeHostPinFreshnessGateLocked(opts.normsLogPath ?? join(epPath, "findings.jsonl"));
  // §14.13.4a call-ledger emission door: findings S5 log + attempt
  // observations folded from the DecisionJournal (sessionId-bearing
  // attempt records supply the mint join's observation fold).
  const findingsLogForEmission = new FindingsS5Log({ path: opts.normsLogPath ?? join(epPath, "findings.jsonl") });
  const journalEmissionCache: unknown[] = (await journal.read()).records;
  const emissionObservations = (): { taskId: string; attemptNumber: number; sessionId: string | null }[] => {
    const out: { taskId: string; attemptNumber: number; sessionId: string | null }[] = [];
    for (const r of journalEmissionCache) {
      const o = r as unknown as Record<string, unknown>;
      if (o.kind !== "attempt") continue;
      const m = /-a([0-9]+)$/.exec(String(o.attemptId ?? ""));
      if (m === null) continue;
      out.push({
        taskId: String(o.taskId ?? ""), attemptNumber: Number(m[1]),
        sessionId: typeof o.sessionId === "string" ? o.sessionId : null,
      });
    }
    return out;
  };
  // Settlement gate: `issued` requires the call's request in the
  // provider listing when a listing source is wired by the caller
  // via opts.convergenceCycle settlementEvidence. Absent a source
  // the gate is open (pre-step-2 posture, disclosed — settlements
  // then rest on the runner's exit evidence alone).
  const settlementListing: readonly string[] | null = (opts.convergenceCycle?.deps.admitClosed as unknown as { settlementListing?: readonly string[] } | undefined)?.settlementListing ?? null;
  const callLedgerDoor = makeCallEmissionDoor(
    findingsLogForEmission as never, emissionObservations() as never, now,
    settlementListing !== null ? (callId: string) => settleIssuedGate(callId, settlementListing) : null,
  );
  const runner = await AttemptRunner.open({
    root,
    episodeId: graph.episodeId,
    callLedger: callLedgerDoor,
    onEmissionFault: (detail) => log(`call-ledger-emission-fault:${detail.slice(0, 160)}`),
    ...(pinGateLocked !== null ? { pinFreshnessGateLocked: pinGateLocked } : pinGate !== null ? { pinFreshnessGate: pinGate } : {}),
    ...(opts.workerCommand !== undefined ? { spawner: { kind: `tre:${opts.workerCommand}`, spawn: (t: AttemptTask, attemptId: string, o?: { resume?: boolean }) => {
      const isAuditor = t.env?.["TRE_AUDITOR_SNAPSHOT_PATH"] !== undefined;
      const hasWorkerDelivery = t.env?.["TRE_WORKER_PROMPT_PATH"] !== undefined && t.env?.["TRE_WORKER_PROMPT_DIGEST"] !== undefined;
      const oneShot = isAuditor || (hasWorkerDelivery && !o?.resume);
      // Step B2: leading worker argv + `--steer-file` (the worker drains
      // the file live with §14.2 transcript dedup — no host-side copy).
      const args: string[] = [...(opts.workerArgs ?? [])];
      if (opts.workerSteerFile !== undefined) args.push("--steer-file", opts.workerSteerFile);
      if (oneShot) args.push("run");
      args.push(o?.resume ? "--resume" : "--session", t.session);
      if (oneShot && t.model !== undefined && t.model !== "") args.push("--model", t.model);
      const env: Record<string, string> = { ...(t.env ?? {}) };
      if (o?.resume) { delete env["TRE_WORKER_PROMPT_PATH"]; delete env["TRE_WORKER_PROMPT_DIGEST"]; }
      // Phase C-lite (docs/23 §6): managed workers publish live markers
      // (fleet opt-out suppresses; the task env from runnerPort carries
      // the same keys and wins the runner's merge either way).
      const markerEnv = liveMarkerEnvFor(epPath, t.taskId, opts.fleet !== false);
      return {
        command: opts.workerCommand ?? "tre.",
        args,
        cwd: t.worktreePath ?? opts.worktreePath,
        env: { ...process.env, ...env, ...(markerEnv ?? { [LIVE_MARKER_DIR_ENV]: "", [LIVE_MARKER_WORKER_ID_ENV]: "" }), TRE_ATTEMPT_ID: attemptId, TRE_EPISODE_ID: t.episodeId, TRE_TASK_ID: t.taskId },
      };
    } } } : {}),
  });

  // P3b: one queue for the loop's poll; unmanaged (the supervisor IS the
  // writer of nudges, the worker consumes them under its own attempt id).
  const steerQueue = new FileSteeringQueue({ path: steerPath, sessionPath });

  // P13: the escalation channel appends to its own durable store (the
  // decision journal validates its record kinds — escalations are not
  // supervisor records, so they live beside it).
  // B-F1/B-F2 (audit cycle P16, docs/19 §6): the channel is built with
  // the FULL composition — `read` (durable replay for pending()/dedup
  // across restarts) and `deliver` (the delivery ACT). A missing port
  // used to be silent: raises returned port-missing:deliver while the
  // loop journalled acked escalations nobody received, and every restart
  // re-noticed without a pending view. The deliver port is injectable;
  // without it the MISSING delivery is disclosed on the host log below.
  const escalationPath = join(epPath, "events", "escalations.jsonl");
  const escalation = makeEscalationChannel({
    now,
    append: async (rec) => { await appendFile(escalationPath, JSON.stringify(rec) + "\n", "utf8"); },
    read: async () => {
      // Durable replay source (docs/19 §3): JSONL lines; missing file is
      // an EMPTY log (fresh episode), any other failure THROWS — the
      // channel degrades pending() honestly rather than guessing.
      const raw = await readFile(escalationPath, "utf8").catch((e: unknown) => {
        if ((e as NodeJS.ErrnoException)?.code === "ENOENT") return "";
        throw e;
      });
      return raw.split("\n").filter((l) => l !== "").map((l) => {
        try { return JSON.parse(l) as unknown; } catch { return l; } // channel's own view rejects bad lines + counts them
      });
    },
    ...(opts.escalationDeliver !== undefined ? { deliver: opts.escalationDeliver } : {}),
  });
  // P13 dispatcher (docs/19 §6): conforms to the executor's DispatchPorts
  // and discloses every non-delivery on the host log — an escalation the
  // loop marks acked but nobody received was B-F1's exact failure mode.
  const escalationDispatcher = makeEscalationDispatcher({ channel: escalation });

  // ── Phase B fleet stream (docs/23 §5) ─────────────────────────────────
  // One FleetObserver per episode activation. Disclosure-only contract
  // (mirrors the onLiveSet slots projection): EVERY observer call below is
  // wrapped so a throwing observer can never fail the episode, and
  // refresh() runs fire-and-forget — never awaited on the loop's path.
  // watchWorker rides the existing ingestSession points (piggyback: the
  // ledger ingest stays FIRST and authoritative; the fleet watch is the
  // observation of the same session files).
  // accept-fix doc minors: (a) processRunning hint — every fleetRefresh()
  // call site below omits the argument (undefined), so no positive
  // liveness is asserted from this path; supply it only from a
  // trustworthy per-worker liveness source, never by inferring that all
  // watched processes are alive. (b) Harvest ordering: the built-in
  // FleetObserver serializes refresh/emitDecision bodies on a FIFO queue
  // (tail.ts bodyQueue), so an AWAITED final refresh drains every body
  // queued before it under the lease; a CUSTOM FleetObserverLike factory
  // must preserve that ordering for the same guarantee. (c) An empty
  // fleet object {} enables observation exactly like omission — only
  // false disables (see HostEpisodeOptions.fleet).
  const fleetEnabled = opts.fleet !== false;
  const fleetObserver: FleetObserverLike | null = (() => {
    if (!fleetEnabled) return null;
    try {
      const factory = typeof opts.fleet === "object" && opts.fleet !== null ? opts.fleet.fleetObserverFactory : undefined;
      return factory !== undefined ? factory(epPath) : new FleetObserver(epPath);
    } catch (e) {
      log(`fleet: observer construction failed (${(e as Error)?.name ?? "error"}) — fleet stream disabled for this activation`);
      return null;
    }
  })();
  const fleetWatched = new Set<string>();
  /** Idempotent watch: a second spawn of the same task reuses the slot. */
  const fleetWatch = (session: string, taskId: string): void => {
    if (fleetObserver === null || session.length === 0) return;
    const workerId = taskId;
    if (fleetWatched.has(workerId)) return;
    try {
      fleetObserver.watchWorker(workerId, session, { taskId });
      fleetWatched.add(workerId);
    } catch (e) {
      log(`fleet: watch failed for ${taskId} (${(e as Error)?.name ?? "error"}) — continuing without fleet observation`);
    }
  };
  /** Fire-and-forget refresh — MUST never be awaited by callers. */
  const fleetRefresh = (processRunning?: boolean): void => {
    if (fleetObserver === null) return;
    try {
      void fleetObserver.refresh({ now: now(), ...(processRunning !== undefined ? { processRunning } : {}) }).catch((e: unknown) => {
        try { log(`fleet: refresh failed (${(e as Error)?.name ?? "error"}) — disclosure only, episode unaffected`); } catch { /* log is not authority */ }
      });
    } catch (e) {
      try { log(`fleet: refresh threw (${(e as Error)?.name ?? "error"}) — disclosure only, episode unaffected`); } catch { /* log is not authority */ }
    }
  };
  /** Decision interleave at the journal-append seam: after the durable
   *  DecisionJournal append succeeds, mirror the record (verbatim, keyed
   *  by its journal id) into the fleet stream. Fire-and-forget; a fleet
   *  failure never reaches the journal's outcome. */
  const fleetEmitDecision = (record: Record<string, unknown>): void => {
    if (fleetObserver === null) return;
    const id = typeof record["id"] === "string" && record["id"].length > 0 ? record["id"] : undefined;
    if (id === undefined) return;
    const taskId = typeof record["taskId"] === "string" && record["taskId"].length > 0 ? record["taskId"] : undefined;
    try {
      void fleetObserver.emitDecision(id, record, { workerId: "supervisor", ...(taskId !== undefined ? { taskId } : {}), now: now() }).catch(() => undefined);
    } catch { /* disclosure only */ }
  };
  const fleetUnwatch = (taskId: string): void => {
    if (fleetObserver === null || !fleetWatched.has(taskId)) return;
    fleetWatched.delete(taskId);
    try { fleetObserver.unwatchWorker(taskId); } catch { /* disclosure only */ }
  };

  // ── ports ───────────────────────────────────────────────────────────────

  const journalPort: ComposePorts["journal"] = {
    // DecisionJournal.append validates on the way in (P4 §14.7).
    append: async (record) => {
      await journal.append(record as SupervisorRecord);
      fleetEmitDecision(record as Record<string, unknown>);
    },
    read: async () => journal.read(),
  };

  /** The loop's gate port (docs/18 §0.2): refresh-first check, reserve
   *  with the minted receipt, real attestation on close. */
  const loopGate: GatePort = {
    check: async (req) => {
      const snapshot = await ledger.snapshotAt(now());
      return ledgerCheck(policy, toLedgerRequest(req, opts.taskId), snapshot, now());
    },
    reserve: async (req, receipt) => {
      const openRec = await ledger.reserve(policy, toLedgerRequest(req, opts.taskId), receipt as ActionReceipt);
      return { id: openRec.id };
    },
    closeReservation: async (refId, reason, attest) => ledger.closeReservation(refId, reason, attest),
    ingestSession: async (session, scope) => {
      const out = await ledger.ingestSession(session, scope);
      // Phase B piggyback: watch + first harvest at the ledger's own
      // ingest points (initial run + executor spawns). The worker has
      // exited by the time the loop ingests, so processRunning is left
      // undefined here (I3 — never assert death from silence; the
      // classification falls back to persisted evidence).
      fleetWatch(session, opts.taskId);
      fleetRefresh();
      return out;
    },
    recordManualSpend: async (spend, scope) => ledger.recordManualSpend(spend, scope),
    recordWallclock: async (scope, seconds) => ledger.recordWallclock(scope, seconds),
  };

  /** The executor's gate port (docs/15 §3): the executor calls
   *  check(undefined, req) then reserve(undefined, req) — the receipt the
   *  loop's wrapper needs comes back from reserve as the OPEN RECORD, so
   *  this adapter performs check→reserve itself and caches the receipt
   *  under the actionId (the receipt's own verify() binds action/actionId/
   *  episode/task, so a cache hit for a different action is refused). */
  // W1-M5 (audit cycle W1): reserve must present the ledger EXACTLY the
  // request the receipt was minted from — sideEffect, paths, estimate,
  // model and strategyId all pass the receipt's field-by-field sameOpt +
  // digest checks. The old rebuild forced sideEffect:"none" with no
  // fields, so every non-none/path/estimate-bearing executor action died
  // at reserve (fail-closed but DEAD). The fix caches the CHECKED ledger
  // request alongside the receipt and replays it verbatim — a cache hit
  // is only ever the request that check admitted, so no substitution is
  // possible (the receipt's own verify binds action/actionId/episode/task).
  // W1-minor: the cache is capped — check-only (never-reserved) entries
  // evict FIFO past the cap instead of leaking for the process lifetime.
  const RECEIPT_CACHE_CAP = 64;
  const receiptCache = new Map<string, { receipt: ActionReceipt; req: LedgerGateRequest }>();
  const executorGate = {
    check: async (_policy: unknown, req: { action: string; actionId: string; taskId?: string; attemptId?: string; authority: { grantedBy: string; sideEffect: "none" | "worktree-local" | "external" }; model?: string; strategyId?: string }) => {
      const snapshot = await ledger.snapshotAt(now());
      const ledgerReq = toLedgerRequest(req as GateRequestLike, opts.taskId);
      const res = ledgerCheck(policy, ledgerReq, snapshot, now());
      if (res.allowed && res.receipt !== undefined) {
        if (receiptCache.size >= RECEIPT_CACHE_CAP) {
          const oldest = receiptCache.keys().next();
          if (!oldest.done) receiptCache.delete(oldest.value);
        }
        receiptCache.set(req.actionId, { receipt: res.receipt, req: ledgerReq });
      }
      return { allowed: res.allowed, denials: res.denials.map((d) => ({ code: d.code, detail: d.detail })) };
    },
    reserve: async (_policy: unknown, req: { actionId: string }) => {
      const hit = receiptCache.get(req.actionId);
      if (hit === undefined) throw new Error(`host gate: no check receipt for ${req.actionId} (check must precede reserve)`);
      receiptCache.delete(req.actionId);
      const openRec = await ledger.reserve(policy, hit.req, hit.receipt);
      return openRec;
    },
    // Close doors for the loop's wrapper (docs/18 §11): the loop owns the
    // close of executor-side reservations; the executor never calls these.
    closeReservation: async (refId: string, reason: "settled" | "released", attest?: { outcome: string; evidence: string }) => ledger.closeReservation(refId, reason, attest),
  };

  /** Session derivation: the executor's runner task carries no session
   *  path (P11 §2), the P7 AttemptTask requires one — the host owns the
   *  episode layout, so it fills it in. */
  const sessionFor = (t: { taskId?: string }): string =>
    t.taskId === undefined || t.taskId === opts.taskId ? sessionPath : join(epPath, "sessions", `${t.taskId}.jsonl`);

  const runnerPort: RunnerPort = {
    // Step A: fresh ordinary spawns carry the graph promptRef delivery
    // env (resolved under the episode dir); resume never re-delivers.
    run: async (t) => {
      let delivery: Readonly<Record<string, string>> | null = null;
      try { delivery = workerPromptDeliveryEnv(epPath, (graph.tasks.find((x) => x.id === t.taskId) ?? {}) as { promptRef?: string }); }
      catch (e) { log(`worker prompt delivery unavailable (${e instanceof Error ? e.message : String(e)}) — spawning without task prompt`); }
      // Phase C-lite (docs/23 §6): the task env is the spawn-env carrier
      // every spawner honors (runner merge, task wins) — inject the
      // live-marker keys here so default AND custom spawners alike hand
      // the worker its marker dir. `fleet: false` ⇒ no injection.
      const markerEnv = liveMarkerEnvFor(epPath, t.taskId, fleetEnabled);
      const taskEnv = { ...(t.env ?? {}), ...(delivery ?? {}), ...(markerEnv ?? {}) };
      return runner.run({ episodeId: graph.episodeId, taskId: t.taskId, session: t.session || sessionFor(t), ...(t.attemptId ? { attemptId: t.attemptId } : {}), ...(t.model ? { model: t.model } : {}), ...((t.worktreePath ?? opts.worktreePath) ? { worktreePath: t.worktreePath ?? opts.worktreePath } : {}), ...(Object.keys(taskEnv).length > 0 ? { env: taskEnv } : {}), ...(delivery ? { promptDigest: delivery["TRE_WORKER_PROMPT_DIGEST"] } : {}) });
    },
    reconcile: async (t) => runner.reconcile({ episodeId: graph.episodeId, taskId: (t as { taskId: string }).taskId, session: (t as { session?: string }).session ?? sessionFor(t as { taskId?: string }) }),
    resume: async (t, attemptId) => {
      const rid = (t as { taskId: string }).taskId;
      const markerEnv = liveMarkerEnvFor(epPath, rid, fleetEnabled);
      return runner.resume({ episodeId: graph.episodeId, taskId: rid, session: (t as { session?: string }).session ?? sessionFor(t as { taskId?: string }), ...(markerEnv ? { env: markerEnv } : {}) }, attemptId);
    },
    stop: async (h) => runner.stop({ session: h.session, ...(h.attemptId !== undefined ? { attemptId: h.attemptId } : {}) }),
    // docs/18 step A: preflight reports open intents (reconcile territory
    // stays with P7; the host only surfaces what the journal shows).
    preflight: async () => {
      const { records } = await journal.read();
      const open = openIntents(records as SupervisorRecord[]);
      if (open.length > 0) log(`preflight: ${open.length} open intent(s): ${open.map((r) => r.actionId).join(", ")}`);
    },
  };

  /** P16 (audit cycle, docs/19 §6): the park ACT — ONE body, two doors.
   *  dispatch.park drives it in the loop; parkTask is the test seam (the
   *  planner seed `park` fires only for a LIVE worker && !ownershipProvable
   *  && !ambiguousExternalEffect — a predicate the compose loop never
   *  produces, which always sends the worker stopped between turns, so the
   *  handler's contract is driven directly by tests). */
  const runPark = async (): Promise<void> => {
    const statePath = join(epPath, "state.json");
    let state;
    try {
      state = await readEpisodeState(statePath);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT") {
        // Genuinely absent: starting fresh is the only safe case.
        state = { schema: "tre-episode-state/1" as const, episodeId: graph.episodeId, tasks: {} };
      } else {
        // W1-M7 (audit cycle W1): a CORRUPT or unreadable (EACCES)
        // state.json may hold other tasks' state — the old blind
        // `state = fresh` overwrote it silently. Fail closed: move
        // the bytes aside (never destroyed), skip the durable write,
        // disclose on the host log.
        const preserve = await preserveAside(statePath).catch(() => undefined);
        if (preserve === undefined) { log(`park: state.json unreadable (${code ?? (e as Error)?.name ?? "parse"}) AND preserve failed — NOTHING overwritten, durable park write SKIPPED`); }
        else { log(`park: state.json unreadable (${code ?? (e as Error)?.name ?? "parse"}) — preserved as ${preserve}, durable park write SKIPPED`); }
        return;
      }
    }
    state.tasks[opts.taskId] = { status: "parked" };
    await writeEpisodeState(statePath, state);
    // B-F2 (audit cycle P16, docs/19 §6): a parked task is an open
    // question — 'repeated-strategy' with the approve/rewrite/abort
    // decision, raised through the dispatcher so it is durable AND
    // delivered. W12-F1 (P16 audit W5): the dispatcher's delivery record
    // is DISCLOSED here exactly as escalate's is — before, park journalled
    // the question and stayed silent about a human who was never asked
    // (the B-F1 defect on the park path).
    try {
      const r = await escalationDispatcher.park({ episodeId: graph.episodeId, taskId: opts.taskId });
      // W12-F1 + W13-F2c (P16 audit): ONE rule — the dispatcher namespaces
      // EVERY non-delivery as 'escalation:…' (invalid/recorded/re-notice/
      // redeliver-cap/refused:<channel>), so no channel-name matching is
      // needed here and a new refusal channel cannot log as dispatched.
      if (r.channel.startsWith("escalation:")) {
        // W13-F4 (audit): same cause-threading as escalate — the why,
        // not just the what (dedup when the error repeats the channel).
        let parkCause = "";
        if (r.error !== undefined) {
          const de = r.error.startsWith("deliver:") ? r.error.slice(8) : r.error;
          if (!r.channel.includes(de)) parkCause = `: ${r.error}`;
        }
        log(`park: question NOT delivered (${r.channel.slice(11)}${parkCause}) — the human has NOT been asked; see ${escalationPath}`);
      } else {
        log(`park: question dispatched via ${r.channel}`);
      }
    } catch (e) {
      log(`park: escalation raise failed (${String((e as Error)?.message ?? e).slice(0, 120)}) — state written, human NOT notified`);
    }
  };

  const executorPorts: ComposePorts["executorPorts"] = {
    journal: journalPort,
    // NOTE: the executor's runner arrives via the loop's wrapper
    // (compose.ts step 6) seeded from the top-level `runner` port below —
    // ExecutorPortsBase intentionally has no runner field.
    gate: executorGate,
    // Nudges append to the steer file (the supervisor is the file writer;
    // FileSteeringQueue.push is memory-only for shared drivers).
    steer: {
      push: async (req: { id: string; text: string; source?: string; attemptId?: string; taskId?: string }) => {
        await mkdir(epPath, { recursive: true });
        await appendFile(steerPath, JSON.stringify(req) + "\n", "utf8");
      },
    },
    dispatch: {
      investigate: async (req: object) => {
        const diag = await runInvestigation({ id: `inv-dispatch-${String((req as { actionId?: string }).actionId ?? now())}`, episodeId: graph.episodeId, taskId: (req as { taskId?: string }).taskId, attemptId: (req as { attemptId?: string }).attemptId }, { now });
        return { evidenceRefs: Array.isArray(diag.evidenceRefs) ? [...diag.evidenceRefs] : [] };
      },
      repair: async () => { throw new Error("host: repair act is unwired in M2 (no repair executor yet)"); },
      rewriteTask: async (req: object) => {
        // The revision bump IS the act (P11 §act): rewrite graph.json.
        // W1-M6: the bump must also land on the host's LIVE closures —
        // the in-memory graph task (evidence collection reads it) and
        // cfg.taskRevision (the loop forwards it to evaluate + journals
        // the acceptance record). Before this, only the on-disk graph
        // advanced and every subsequent verdict carried the stale N.
        const g = opts.graphPath !== undefined ? await readEpisodeGraph(opts.graphPath) : graph;
        const t = g.tasks.find((x) => x.id === opts.taskId);
        const bump = opts.graphPath !== undefined
          ? await (async () => { const cur = (t?.revision ?? 1) + 1; if (t) t.revision = cur; await (await import("../episode/journal.js")).writeEpisodeGraph(opts.graphPath!, g); return cur; })()
          : (task.revision ?? 1) + 1;
        task.revision = bump; // live in-memory graph (same object as `graph` when no graphPath)
        cfg.taskRevision = bump; // live loop config closure (evaluate + plan inputs read it per iteration)
        void req;
        return { taskRevision: bump };
      },
      escalate: async (req: object) => {
        // B-F1/F2 (audit cycle P16): route through the docs/19 §6
        // dispatcher (closed blocker mapping, fenced copies, evidence
        // markers) and DISCLOSE a failed delivery on the host log — the
        // loop journalling an acked escalation nobody received was the
        // exact defect. The executor keeps its own intent/outcome
        // journaling around this call (docs/15 §4).
        const r = req as { episodeId?: string; taskId?: string; actionId?: string; rationale?: string[] };
        const res = await escalationDispatcher.escalate({
          episodeId: graph.episodeId,
          taskId: typeof r.taskId === "string" ? r.taskId : opts.taskId,
          ...(typeof r.actionId === "string" ? { actionId: r.actionId } : {}),
          ...(Array.isArray(r.rationale) ? { rationale: r.rationale } : {}),
        });
        // The dispatcher returns {channel, error?}: a delivered send carries
        // the port's channel name (e.g. 'telegram'); every NON-delivery
        // is namespaced 'escalation:…' (invalid/recorded/re-notice/
        // redeliver-cap/refused:<channel>) — B-F1 demanded that
        // distinction reach the host log instead of a bare acked.
        // W13-F2c: the refusal case is namespaced AT THE SOURCE, so this
        // host has ONE rule and no channel-name set to maintain.
        // W13-F4 (audit): the delivery error rides home on the result —
        // the log names it (class name for a throw; describeErr never
        // surfaces an untrusted message), not just the fact of the
        // non-delivery.
        if (res.channel.startsWith("escalation:")) {
          // A refusal's error is `deliver:refused:<name>` — the channel
          // already carries that tail, so the cause only prints when it
          // adds information (a throw's name, e.g. ': Error').
          let cause = "";
          if (res.error !== undefined) {
            const de = res.error.startsWith("deliver:") ? res.error.slice(8) : res.error;
            if (!res.channel.includes(de)) cause = `: ${res.error}`;
          }
          log(`escalate NOT delivered (${res.channel.slice(11)}${cause}) — the human has NOT been asked; see ${escalationPath}`);
        } else {
          log(`escalate dispatched via ${res.channel}`);
        }
        return { channel: res.channel };
      },
      // The in-loop park act: ONE body (runPark above) — the handler the
      // loop's dispatch and the test seam share.
      park: runPark,
      // P16 test seam (audit cycle, docs/19 §6): the `park` seed fires only
      // when the planner sees the worker LIVE (isLive: thinking|tool|warned)
      // && !ownershipProvable && !ambiguousExternalEffect — a predicate the
      // compose loop cannot produce (it always sends the worker stopped
      // between turns, which is correct for the real loop). parkTask is the
      // ONE entry that drives the real park handler (same closure as the
      // in-loop action: state write + durable escalation + disclosure), so
      // tests assert the handler's contract without faking the planner seed.
      parkTask: async (): Promise<void> => {
        await runPark();
      },
    },
  };

  const acceptPort: ComposePorts["accept"] = {
    // P16: collect REAL evidence (policy gate run, artifact digests,
    // identity from the working tree) and hand the evaluator a fully
    // typed EvaluateInput — no spread/cast. Async is allowed: the loop
    // awaits this port (compose.ts).
    evaluate: async (input): Promise<AcceptanceAssessment> => {
      // W1-C1 (audit cycle W1): evidence is measured in the worker's
      // WORKING TREE (opts.worktreePath — the same cwd the worker spawns
      // in), never silently in the episode dir. Without an explicit
      // worktree the collector marks the identity dirty-unknown instead
      // of claiming a clean baseCommit.
      const ev = await collectAcceptanceEvidence({ graph, taskId: opts.taskId, epPath, ...(opts.worktreePath !== undefined ? { worktreePath: opts.worktreePath } : {}) });
      // The loop owns the spec/identity scalars (cfg); the four evidence
      // arrays are exclusively the host's collection (the loop always
      // forwards empty arrays — merging them would erase the evidence).
      // `current` too stays with the host: every evidence row below is
      // stamped with the OBSERVED identity, and the loop's current is
      // only the graph baseCommit the host itself seeded into cfg —
      // letting it win would mark all post-work evidence stale by
      // construction.
      const i = input as Partial<EvaluateInput>;
      const merged: EvaluateInput = {
        ...ev,
        ...(typeof i.taskId === "string" && i.taskId.length > 0 ? { taskId: i.taskId } : {}),
        ...(typeof i.taskRevision === "number" ? { taskRevision: i.taskRevision } : {}),
        ...(i.spec !== undefined && typeof i.spec === "object" ? { spec: i.spec } : {}),
        ...(typeof i.now === "number" ? { now: i.now } : {}),
      };
      return evaluateAcceptance(merged);
    },
  };

  // ── P9 merge port (docs/16 §0.6 seam — "nothing outside … imports
  // [merge] UNTIL P9 wires the merge port"; the host is that wiring) ────
  // Sched-closeout (2026-12-13): the construction lives in
  // buildHostMergePort (shared with scheduled mode); this call site
  // keeps the single-task repo resolution exactly as before — the
  // task's worktree, else the episode dir (P12's resolve stage refuses
  // honestly (never a silent elsewhere) when that is not a git repo).
  const repoForMerge = opts.worktreePath ?? epPath;
  const mergePort = buildHostMergePort({ journal, graph, epPath, log, repoForMerge,
    ...(opts.episodeBranch !== undefined ? { episodeBranch: opts.episodeBranch } : {}),
    ...(opts.integrationSeqBump !== undefined ? { integrationSeqBump: opts.integrationSeqBump } : {}) });
  if (mergePort !== undefined) {
    // Disclosure, not policy: the operator sees WHAT the merge acts on.
    // Without an explicit worktree the declared repo is the process cwd
    // and P12's own resolve stage refuses honestly (never a silent
    // merge somewhere else) — that is disclosed too.
    log(`merge-port:injected branch=${opts.episodeBranch} repo=${repoForMerge}${opts.worktreePath === undefined ? " (cwd fallback: merges will resolve-refuse)" : ""}`);
  }

  const ports: ComposePorts = {
    ...(mergePort !== undefined ? { merge: mergePort } : {}),
    planner: { planRecovery: (input) => planRecovery(input as Parameters<typeof planRecovery>[0]) },
    executor: { executeRecoveryAction: (plan, ctx, p) => executeRecoveryAction(plan, ctx as never, p as never) },
    executorPorts,
    runner: runnerPort,
    gate: loopGate,
    accept: acceptPort,
    investigate: async (packet, limits) => runInvestigation(packet as never, { now }, Object.keys(limits).length > 0 ? { limits } : undefined),
    journal: journalPort,
    steer: {
      poll: async () => {
        // Phase B: harvest the fleet stream on the supervisor poll
        // cadence (this per-iteration poll IS the loop's cadence point).
        // Fire-and-forget — the poll's return path is never delayed or
        // failed by an observer (docs/23 §5).
        fleetRefresh();
        const items = steerQueue.drain();
        const texts: string[] = [];
        let shutdown = false;
        for (const item of items) {
          const text = typeof item === "string" ? item : item.text;
          if (text.trim() === "shutdown") { shutdown = true; continue; }
          texts.push(text);
        }
        return { texts, shutdown };
      },
    },
    now,
    log,
  };

  const cfg: SupervisorConfig = {
    episodeId: graph.episodeId,
    taskId: opts.taskId,
    ...(task.revision !== undefined ? { taskRevision: task.revision } : {}),
    grantedBy: opts.grantedBy,
    worker: { session: sessionPath, ...(task.model !== undefined ? { model: task.model } : {}), ...(opts.worktreePath !== undefined ? { worktreePath: opts.worktreePath } : {}) },
    authority: graph.policy?.authority ?? { paths: [], notPaths: [] },
    acceptance: { spec: acceptanceSpecFrom(task.acceptance), ...(graph.policy?.baseCommit !== undefined ? { current: { sha: graph.policy.baseCommit } } : {}) },
    ...(graph.policy?.recoveryBudget !== undefined ? { recoveryBudget: { ...graph.policy.recoveryBudget } } : {}),
    ...(opts.maxIterations !== undefined ? { maxIterations: opts.maxIterations } : {}),
    // P9 audit cycle-1 F4: activation-unique intent namespace. The lease
    // token is exactly the activation's ownership identity; deriving the
    // scope from it means a restarted activation can never reissue the
    // previous one's intent ids (and thus never mask its orphaned merge).
    intentScope: lease.token,
    // P9 audit cycle-1 F5: the operator's declared branch IS the
    // integration trigger — a COMPLETE verdict dispatches the merge act
    // inside the loop under the lease (no post-run seam exists anymore).
    ...(mergePort !== undefined ? { integration: { trigger: "on-finish" as const } } : {}),
  };

  try {
    const result = await runSupervisorEpisode(cfg, ports);
    // Phase B terminal: final harvest, then unwatch (task terminal). The
    // final refresh is awaited under the lease so the episode's last
    // session records land in the stream before we release it — bounded
    // and disclosure-only (a failure logs and never rewrites the result).
    if (fleetObserver !== null) {
      try { await fleetObserver.refresh({ now: now() }); }
      catch (e) { log(`fleet: final refresh failed (${(e as Error)?.name ?? "error"}) — disclosure only`); }
      fleetUnwatch(opts.taskId);
    }
    // G3-6 skeleton (opt-in): one convergence cycle under the lease,
    // after fix work. A refusal/failure is DISCLOSED on the host log
    // and never rewrites the loop result (the cycle is additive).
    // Step 5 enablement: explicit caller config wins; otherwise the
    // graph's declared blocks (policy.cycleBudget + policy.convergence)
    // enable ONE convergence cycle with real doors. Absent blocks =
    // pre-G3 behavior (no cycle appended).
    const graphEnablement = opts.convergenceCycle === undefined ? convergenceFromGraph(graph) : null;
    let convergenceOutcome: ConvergenceCycleResult | null | undefined;
    if (opts.convergenceCycle !== undefined) {
      try {
        const findingsLog = new S5Log<never>({ path: opts.normsLogPath ?? join(epPath, "findings.jsonl") });
        const cc = runConvergenceCycle(
          {
            ...opts.convergenceCycle.deps,
            manifestOpen: {
              // Real platform doors by default; caller overrides win.
              // Attestation: verified from the provisioned manifest
              // when the caller does not supply it (absent/invalid
              // verification => null => every open refuses, fail closed).
              lock: makeNamespaceLockDoor(),
              aclProbe: makePlatformAclProbe(),
              attestedDedicatedEuid: (() => {
                const v = verifyAttestation(epPath, typeof process.geteuid === "function" ? process.geteuid() : -1);
                return v.ok ? v.attestedDedicatedEuid : null;
              })(),
              ...opts.convergenceCycle.deps.manifestOpen,
            },
            bootSample: (opts.convergenceCycle.deps as { bootSample?: ConvergenceCycleDeps["bootSample"] }).bootSample ?? (() => realBootSample()),
            log: findingsLog as never, episodeRoot: epPath, episodeId: graph.episodeId,
          },
          { ...opts.convergenceCycle.request, cycle: opts.convergenceCycle.cycle },
        );
        // disc1 m1: programmatic opt-in outcome threads to the
        // result too (API consumers must not read absence as 0).
        convergenceOutcome = cc;
        log(`convergence-cycle:${cc.status === "refused" ? `refused:${cc.reason}` : cc.status}`);
      } catch (e) {
        convergenceOutcome = { status: "refused", reason: "convergence-cycle threw" };
        log(`convergence-cycle:threw:${e instanceof Error ? e.message.slice(0, 120) : String(e)}`);
      }
    } else if (graphEnablement !== null) {
      // Graph-enabled repeated driver: cycles until a terminal
      // verdict or refusal, inputs derived per cycle from the
      // durable prefix. Absent convergenceInputs the open refuses
      // fail-closed (empty target/assignments) — disclosed, never
      // asserted as a clean round.
      // Step B: programmatic inputs win; otherwise the graph-declared
      // target+assignments (policy.convergence) derive them. Absent
      // either, the empty derivation refuses the open fail-closed.
      // disc2 m2: snapshot the carrier ONCE (guarded read) — a
      // hostile getter on graph.policy must decline, never throw
      // into host composition. Read failure counts as declared-
      // malformed for disclosure (absence cannot be proven).
      const cvSnapshot: { value: unknown; readFailed: boolean } = ((): { value: unknown; readFailed: boolean } => {
        try { return { value: graph.policy?.convergence, readFailed: false }; }
        catch { return { value: undefined, readFailed: true }; }
      })();
      const graphDeclared = graphCycleInputsFromConvergence(cvSnapshot.value);
      if (graphDeclared === null && opts.convergenceInputs === undefined) {
        // Step B audit1 minor: distinguish "inputs declared but
        // declined as malformed" from "not declared" — the operator
        // must not believe declared inputs were dropped silently.
        if (cvSnapshot.readFailed || declaresCycleInputs(cvSnapshot.value)) {
          log("convergence-cycle:declared inputs declined as malformed (targetPath/assignments) — open refuses fail-closed");
        }
      }
      const inputs = opts.convergenceInputs ?? {
        taskId: opts.taskId,
        implementerModel: task.model ?? "unknown",
        implementerFamily: (graphEnablement.desiredConvergence.families as Record<string, string>)[task.model ?? ""] ?? null,
        targetPath: graphDeclared?.targetPath ?? "",
        assignments: graphDeclared?.assignments ?? [],
      };
      const findingsLog = new S5Log<never>({ path: opts.normsLogPath ?? join(epPath, "findings.jsonl") });
      convergenceOutcome = await runEnabledConvergence(() => driveGraphConvergence({
        log: findingsLog,
        episodeRoot: epPath,
        episodeId: graph.episodeId,
        graph,
        inputs,
        authority: opts.grantedBy.startsWith("tty:") ? opts.grantedBy : `tty:${opts.grantedBy}`, // Step B: policy door requires tty: (§14.12.3); grantedBy is a safe path component, never tty:-prefixed on its own
        grantedBy: opts.grantedBy,
        runner,
        sessionsDir: join(epPath, "sessions"),
        ...(opts.worktreePath !== undefined ? { worktreePath: opts.worktreePath } : {}),
        ...(opts.providerSessionTransport !== undefined ? { transport: opts.providerSessionTransport } : {}),
        channel: escalation,
        readChannelLog: async () => {
          const raw = await readFile(escalationPath, "utf8").catch((e: unknown) => {
            if ((e as NodeJS.ErrnoException)?.code === "ENOENT") return "";
            throw e;
          });
          return raw.split("\n").filter((l) => l !== "").map((l) => {
            try { return JSON.parse(l) as unknown; } catch { return l; }
          });
        },
        logLine: log,
      }), log);
    }
    return {
      result,
      episodePath: epPath,
      ...(convergenceOutcome !== undefined ? { convergence: convergenceOutcome } : {}),
      steerStats: { linesRead: steerQueue.getStats().linesRead, injected: steerQueue.getStats().injected, malformed: steerQueue.getStats().malformed },
      // c5d BUG-1 (Sol audit): the OLD seam returned the raw `runPark`
      // closure — callable after this lease was released, so a STALE
      // activation could move/write the CURRENT owner's state.json under
      // the new owner's lease (reproduced: lease-seam probe). The seam now
      // re-establishes ownership PER CALL: it claims a FRESH lease and
      // refuses (throws, state untouched) while any live holder owns the
      // episode — the same exclusion every activation path obeys. (Note
      // `lease.held()` could NOT gate this: the release above never clears
      // the flag, and by contract the caller receives this object only
      // after the release ran — post-run ownership is NEVER ours.) The
      // IN-LOOP park act stays direct (ports.park = runPark, under the
      // activation's own lease). Releases on completion.
      parkTask: async (): Promise<void> => {
        const own = await acquireEpisodeLease({ epPath, epId, episodeId: graph.episodeId, log, ...(opts.leaseSwapHoldMs !== undefined ? { leaseSwapHoldMs: opts.leaseSwapHoldMs } : {}) });
        try { await runPark(); } finally {
          // c5e BUG-1 (Sol round 2): release() RETURNS "failed" on a
          // persistent read/unlink error — it never throws — and the
          // P20c6-F2 contract says the caller MUST disclose (a live-pid
          // claim of ours is still on disk). The old one-liner swallowed
          // it (reproduced: silent wedge until process exit). Same
          // disclosure as the two activation finallys.
          if (await own.release() === "failed") log(`c5e-BUG-1: parkTask lease release FAILED after 3 attempts on ${own.path} — our claim may persist until this process exits (recoverable: takeover reclaims a dead-pid lease with disclosure)`);
        }
      },
      // P9 audit cycle-1 F1: NO post-run merge seam — integration
      // dispatches IN the loop (cfg.integration.trigger, docs/16 §0.6)
      // while the lease is held. A closure returned here would act
      // outside our ownership (the release above runs before the caller
      // receives this object).
    };
  } finally {
    try { runner.close(true); } catch (e) { log(`runner-close: ${(e as Error)?.name ?? "error"}`); }
  }
  } finally {
    // P18-A4 / P18-C3 F2: release ONLY a lease carrying OUR ownership
    // token — a pid alone is ambiguous after pid reuse or after another
    // process's takeover.
    // P20c3-F3 (audit cycle 2, finding 3): the old release used
    // raw.includes(token) — a SUBSTRING match anywhere in the body. A
    // foreign lease merely EMBEDDING our token (e.g. a forensic
    // `{previous:{token:...}}` written by a predecessor) released the
    // wrong lease (reproduced). Release now requires the WHOLE body to
    // parse as an object whose TOP-LEVEL token equals ours — nested
    // occurrences never match. (The read→unlink window is a residual
    // TOCTOU of any check-then-unlink without a compare-and-delete
    // primitive; the takeover side fences it by re-verifying staleness
    // under the lock before acting.)
    if (lease.held()) {
      // P20c6-F2: the release is the SAME strict, token-verified,
      // RETRIED path as the takeover anomaly self-release. The old
      // single-shot read+unlink in one swallow-everything catch could
      // leave our claim on disk on a transient I/O error with NO
      // evidence anywhere — the next activation then faced (and could
      // wedge on) a lease naming our live pid until exit. A failed
      // release is now surfaced on the log; it stays recoverable (the
      // lease holds a real pid: takeover refuses while we live,
      // reclaims with disclosure after we exit).
      const outcome = await lease.release();
      if (outcome === "failed") {
        log(`P20c6-F2: lease release FAILED after 3 attempts on ${lease.path} — our claim may persist until this process exits (recoverable: takeover reclaims a dead-pid lease with disclosure)`);
      }
    }
  }
}

export interface HostScheduleEpisodeOptions extends Omit<HostEpisodeOptions, "taskId"> {
  maxParallel?: number;
  /** In-process test seam: never a CLI option, never starts another host. */
  loop?: typeof runSupervisorEpisode;
}

export interface HostScheduleEpisodeResult {
  result: SupervisorResult;
  episodePath: string;
  /** Step B audit3 MAJOR: see HostEpisodeResult.convergence. */
  convergence?: ConvergenceCycleResult | null;
  taskOutcomes: SchedulerResult["tasks"];
  admissions: number;
  denials: SchedulerResult["denials"];
  disclosures: string[];
}

/** M2 admission + supervision slice. Deliberately separate from M1's
 * closure-heavy wiring. Close-out (sched-closeout, 2026-12-13): with
 * episodeBranch declared, the SAME P12 merge port the single-task host
 * builds (buildHostMergePort) is injected into every task's loopPorts,
 * and loopConfig's on-finish trigger stays wired — a complete verdict
 * dispatches P12 integration in the loop, never an unintegrated
 * success. Without episodeBranch the port is absent and requested
 * integration fails closed through merge-unwired (docs/15 §3).
 * Repair and revision rewrite remain unwired in scheduled mode.
 * Without policy.repoPath no isolation is promised (shared cwd, disclosed).
 * Shutdown source: <episode>/shutdown marker; sticky until operator removes
 * it. Both scheduler admission and task steer boundaries observe it.
 */
export async function runScheduledHostEpisode(opts: HostScheduleEpisodeOptions): Promise<HostScheduleEpisodeResult> {
  const log = (line: string): void => { try { (opts.log ?? ((s) => process.stderr.write(`${s}\n`)))(`sched: ${line}`); } catch { /* reporting only */ } };
  const graph = opts.graphPath !== undefined ? await readEpisodeGraph(opts.graphPath) : opts.graph;
  if (!graph) throw new Error("host: either graphPath or graph is required");
  assertId(graph.episodeId, "episodeId");
  assertId(opts.grantedBy, "grantedBy");
  for (const task of graph.tasks) assertId(task.id, "taskId");
  if (opts.maxParallel !== undefined && (!Number.isSafeInteger(opts.maxParallel) || opts.maxParallel < 1)) throw new Error("host: maxParallel must be a positive integer");
  // Sched-closeout: same fail-fast episodeBranch grammar as the
  // single-task host (P12's SAFE_ID) — a name P12 would refuse at
  // integration must not burn a whole scheduled episode first.
  if (opts.episodeBranch !== undefined && !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(opts.episodeBranch)) {
    throw new Error(`host: episodeBranch must match ^[A-Za-z0-9][A-Za-z0-9._-]*$ (P12's SAFE_ID grammar — a single git branch-name element, e.g. "episode-${graph.episodeId}")`);
  }
  if (opts.integrationSeqBump !== undefined && (!Number.isSafeInteger(opts.integrationSeqBump) || opts.integrationSeqBump < 0)) {
    throw new Error("host: integrationSeqBump must be a non-negative safe integer");
  }
  const root = opts.episodesRoot ?? join(process.env["HOME"] ?? "/tmp", ".tre", "episodes");
  const epPath = episodeDir(root, graph.episodeId);
  const epId = await epPathIdentity(epPath);
  const lease = await acquireEpisodeLease({ epPath, epId, episodeId: graph.episodeId, log, leaseSwapHoldMs: opts.leaseSwapHoldMs });
  try {
    await createEpisodeLayout(root, graph.episodeId, graph);
    // Cycle-3 F2: one certified info/exclude snapshot per repo per
    // activation — t1's mid-episode tamper of the shared file can
    // never be re-certified by t2's ensure in this activation.
    beginInfoExcludeActivation();
    const journal = await DecisionJournal.forEpisode(epPath);
    const ledger = await BudgetLedger.forEpisode(epPath);
    const policy = gatePolicyFromGraph(graph, epPath);
    // Additive graph policy extension; P4 preserves unknown policy fields.
    const repoPath = (graph.policy as { repoPath?: unknown } | undefined)?.repoPath;
    // Sched-closeout (2026-12-13): merge is wired when episodeBranch is
    // declared (split disclosure — repair/rewrite stay unwired; merge
    // is NOT claimed unwired when it is in fact injected below). Without
    // episodeBranch the negative half holds: no port, no trigger, and
    // requested integration fails closed through merge-unwired.
    const disclosures: string[] = opts.episodeBranch !== undefined
      ? ["repair/rewrite ports unwired in scheduled mode"]
      : ["merge/repair/rewrite ports unwired in scheduled mode; requested integration fails closed"];
    // Merge repo resolution (sched-closeout): the repo must hold BOTH
    // the episode branch and the agent/<episodeId>/<taskId> refs.
    // Preference: (1) graph.policy.repoPath — the provisioning repo
    // that created the task branches, so it holds both by construction;
    // (2) opts.worktreePath — the single-task precedent; (3) epPath —
    // the honest cwd fallback: P12's resolve stage refuses there when
    // it is not a git repo holding the refs (context:repoRoot-* /
    // resolve:episodeBranch-missing), never a silent merge elsewhere.
    //
    // Cycle-3 F4 (fail fast): a RELATIVE or SUBDIR policy.repoPath used
    // to burn a full episode before P12's context stage refused
    // (`context:repoRoot` / `context:repoRoot-outer-repo`) — workers ran
    // to completion against a merge that could never land, and the
    // injection disclosure named the raw (wrong) spelling as the merge
    // repo. Canonicalize HERE, at activation: resolve + realpath when
    // the path exists, prove it IS the repo toplevel
    // (`rev-parse --show-toplevel` === the canonical path, case-folded
    // on darwin/win32 like P12's own pin), and throw BEFORE the
    // merge-port:injected line (and before the lazy provisioner open)
    // when unresolvable or not the toplevel. The provisioner already
    // resolve()s the same string successfully, so the canonical form
    // is accepted by every downstream consumer verbatim.
    let canonicalRepoPath: string | undefined;
    if (typeof repoPath === "string" && repoPath.length > 0) {
      const resolved = resolve(repoPath);
      let canonical: string;
      try { canonical = await realpath(resolved); }
      catch { throw new Error(`host: policy.repoPath ${JSON.stringify(repoPath)} does not resolve (${resolved}) — refusing activation before any worker runs (cycle-3 F4 fail-fast; name the repository toplevel, absolute or relative to the activation cwd)`); }
      const top = await runObservedGit(canonical, ["rev-parse", "--show-toplevel"], 10, { maxBytes: 4096 });
      if (top.code !== 0 || top.stdout.trim() === "") {
        throw new Error(`host: policy.repoPath ${JSON.stringify(repoPath)} (canonical ${canonical}) is not a git repository toplevel — refusing activation before any worker runs (cycle-3 F4 fail-fast; probe3b B1/B2 shape)`);
      }
      let topCanonical = top.stdout.trim();
      try { topCanonical = await realpath(topCanonical); } catch { /* compare lexically below */ }
      const samePath = process.platform === "darwin" || process.platform === "win32"
        ? (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
        : (a: string, b: string) => a === b;
      if (!samePath(topCanonical, canonical)) {
        throw new Error(`host: policy.repoPath ${JSON.stringify(repoPath)} (canonical ${canonical}) is not the repository toplevel (git reports ${topCanonical}) — refusing activation before any worker runs (cycle-3 F4 fail-fast; P12 would refuse context:repoRoot-outer-repo only after a full episode)`);
      }
      canonicalRepoPath = canonical;
    }
    const repoForMerge = canonicalRepoPath ?? (opts.worktreePath ?? epPath);
    const scheduledMergePort: ComposePorts["merge"] | undefined = buildHostMergePort({
      journal, graph, epPath, log: (line) => log(line), repoForMerge,
      ...(opts.episodeBranch !== undefined ? { episodeBranch: opts.episodeBranch } : {}),
      ...(opts.integrationSeqBump !== undefined ? { integrationSeqBump: opts.integrationSeqBump } : {}),
    });
    if (scheduledMergePort !== undefined) {
      // Once per activation (not per task): the operator sees WHAT the
      // scheduled merges act on. Mirrors the single-task disclosure.
      log(`merge-port:injected branch=${String(opts.episodeBranch)} repo=${repoForMerge}`);
    }
    const paths = new Map<string, string>();
    let worktrees: SchedulerDeps["worktrees"];
    if (canonicalRepoPath !== undefined) {
      // Open lazily inside ensure: a provisioning refusal parks that task,
      // rather than throwing the entire episode out of activation. The
      // CANONICAL repoPath (cycle-3 F4) — never the raw policy spelling.
      let provisioner: Promise<WorktreeProvisioner> | undefined;
      worktrees = { ensure: async (taskId) => {
        try {
          provisioner ??= WorktreeProvisioner.open({ repoRoot: canonicalRepoPath as string, wtRoot: join(epPath, "worktrees"), warn: log });
          if (!graph.policy?.baseCommit) return { refused: "missing-baseCommit" };
          const wt = await (await provisioner).ensureTaskWorktree({ episodeId: graph.episodeId, taskId, baseCommit: graph.policy.baseCommit });
          // Cycle-3 F3: an adopted (preexisting) tree is disclosed —
          // the provisioner refuses a dirty adoption (adopted-dirty,
          // caught below and journaled), so a clean adoption here is
          // the only reachable preexisting shape; log+journal name it
          // so the resume boundary is never silent.
          if (wt.preexisting === true) {
            const adoptNote = `worktree-adopted-clean task=${taskId} path=${wt.path} head=${wt.head} (pre-existing registered tree adopted; cleanliness=${wt.adoptCleanliness ?? "proven-clean-at-ensure"})`;
            log(adoptNote);
            try {
              await journal.append({ schema: "tre-supervisor/1", kind: "decision-outcome", id: `sched-adopt-${graph.episodeId}-${taskId}-${wt.head.slice(0, 12)}`, ts: now(), episodeId: graph.episodeId, taskId, actionId: `sched-adopt-${taskId}`, acked: true, progress: "none", notes: adoptNote } as SupervisorRecord);
            } catch { /* disclosure is best-effort; the log line above stands */ }
          }
          paths.set(taskId, wt.path);
          // cycle-2 bug 1: pin the fresh worktree's info/exclude BEFORE
          // any worker can run in it (the single-task activation pin's
          // scheduled twin). Without this, the first observation's
          // first-sight bytes self-certified (audit c1 bug 1). Best-
          // effort like the single-task pin: a failed pin leaves the
          // tree unpinned and classifyHidden fails closed on it.
          try { await pinInfoExcludeSnapshot(wt.path, true); } catch { /* unpinned => fail closed downstream */ }
          return { path: wt.path };
        } catch (e) {
          const code = String((e as { code?: string }).code ?? "provision-failed");
          // Cycle-3 F3: a dirty preexisting tree refuses adoption
          // (parked, operator cleans) — disclose `worktree-adopted-dirty`
          // in log AND journal before the refusal, never a silent
          // park over leftover payload.
          if (code === "adopted-dirty") {
            const dirtyNote = `worktree-adopted-dirty task=${taskId} — pre-existing registered worktree refused for adoption (dirty tree; operator cleans and re-activates): ${String((e as Error)?.message ?? "").slice(0, 300)}`;
            log(dirtyNote);
            try {
              await journal.append({ schema: "tre-supervisor/1", kind: "decision-outcome", id: `sched-adopt-dirty-${graph.episodeId}-${taskId}-${now()}`, ts: now(), episodeId: graph.episodeId, taskId, actionId: `sched-adopt-dirty-${taskId}`, acked: false, progress: "none", notes: dirtyNote } as SupervisorRecord);
            } catch { /* disclosure is best-effort; the log line above stands */ }
          }
          return { refused: code };
        }
      },
      // M3 (D4 lift): conservative auto-removal on accepted `done`.
      // UNFORCED removeTaskWorktree — a dirty tree, a lock, a foreign
      // branch or a stale registration is KEPT and returned as `{ kept }`
      // for the scheduler's journal; the branch is NEVER deleted (P12
      // territory). Removal failure can never fail the task: the fate
      // was already decided; this only reclaims disk.
      release: async (taskId) => {
        // Audit-haiku F5: every no-removal path returns a DISTINCT
        // outcome — a missing provisioner or a git-level noop means
        // NOTHING was removed (journalized `noop` by the scheduler),
        // never a false `released`.
        if (provisioner === undefined) return { noop: true, detail: "nothing was ever provisioned" };
        try {
          const rep = await (await provisioner).removeTaskWorktree({ episodeId: graph.episodeId, taskId });
          paths.delete(taskId);
          return rep.noop ? { noop: true, detail: "no registered worktree" } : undefined;
        } catch (e) {
          const code = String((e as { code?: string }).code ?? "remove-failed");
          const msg = (e as Error)?.message;
          return typeof msg === "string" && msg.length > 0 ? { kept: code, detail: msg.slice(0, 300) } : { kept: code };
        }
      } };
    } else {
      disclosures.push("NO per-task isolation: policy.repoPath absent; tasks run in the shared tree");
      // cycle-2 bug 1: the shared tree has no provisioner to pin at —
      // pin `opts.worktreePath` NOW, before any worker spawns, so a
      // later info/exclude edit is measured against episode-start
      // bytes rather than first-sight ones. (With no worktreePath at
      // all there is no tree to pin: observations fail closed.)
      if (opts.worktreePath !== undefined) {
        try { await pinInfoExcludeSnapshot(opts.worktreePath, true); } catch { /* unpinned => fail closed downstream */ }
      }
    }
    disclosures.forEach(log);
    const sessionFor = (id: string): string => join(epPath, "sessions", `${id}.jsonl`);
    const treeFor = (id: string): string | undefined => paths.get(id) ?? opts.worktreePath;
    const escalationPath = join(epPath, "events", "escalations.jsonl");
    const escalation = makeEscalationChannel({ now,
      append: async (rec) => { await appendFile(escalationPath, JSON.stringify(rec) + "\n", "utf8"); },
      read: async () => {
        const raw = await readFile(escalationPath, "utf8").catch((e: unknown) => {
          if ((e as NodeJS.ErrnoException).code === "ENOENT") return "";
          throw e;
        });
        return raw.split("\n").filter(Boolean).map((line) => { try { return JSON.parse(line) as unknown; } catch { return line; } });
      },
      ...(opts.escalationDeliver ? { deliver: opts.escalationDeliver } : {}),
    });
    const dispatcher = makeEscalationDispatcher({ channel: escalation });
    const acceptanceKeys = new Map<string, { ts: number; id: string }>();
    // Phase B fleet stream (scheduled mode): same disclosure-only
    // contract as the single-task path — one observer for the episode,
    // per-task watches at the loopPorts ingest points, fire-and-forget
    // refreshes on the steer-poll cadence, unwatch on scheduler terminal
    // (the onLiveSet projection below), decisions interleaved at the
    // journal-append seam. `fleet: false` = no observer, no file.
    // accept-fix c1 doc minor: same caveats as the single-task activation
    // — every fleetRefresh() here omits processRunning (undefined, no
    // positive liveness asserted; supply it only from a trustworthy
    // per-worker source, never inferred), and the built-in FIFO bodyQueue
    // (tail.ts) is what makes an awaited final refresh drain queued
    // bodies — a custom factory must preserve that ordering.
    const fleetObserver: FleetObserverLike | null = (() => {
      if (opts.fleet === false) return null;
      try {
        const factory = typeof opts.fleet === "object" && opts.fleet !== null ? opts.fleet.fleetObserverFactory : undefined;
        return factory !== undefined ? factory(epPath) : new FleetObserver(epPath);
      } catch (e) {
        log(`fleet: observer construction failed (${(e as Error)?.name ?? "error"}) — fleet stream disabled for this activation`);
        return null;
      }
    })();
    const fleetWatched = new Set<string>();
    const fleetWatch = (session: string, taskId: string): void => {
      if (fleetObserver === null || session.length === 0) return;
      if (fleetWatched.has(taskId)) return;
      try {
        fleetObserver.watchWorker(taskId, session, { taskId });
        fleetWatched.add(taskId);
      } catch (e) {
        log(`fleet: watch failed for ${taskId} (${(e as Error)?.name ?? "error"}) — continuing without fleet observation`);
      }
    };
    const fleetRefresh = (processRunning?: boolean): void => {
      if (fleetObserver === null) return;
      try {
        void fleetObserver.refresh({ now: now(), ...(processRunning !== undefined ? { processRunning } : {}) }).catch((e: unknown) => {
          try { log(`fleet: refresh failed (${(e as Error)?.name ?? "error"}) — disclosure only`); } catch { /* log is not authority */ }
        });
      } catch (e) {
        try { log(`fleet: refresh threw (${(e as Error)?.name ?? "error"}) — disclosure only`); } catch { /* log is not authority */ }
      }
    };
    const fleetEmitDecision = (record: Record<string, unknown>): void => {
      if (fleetObserver === null) return;
      const id = typeof record["id"] === "string" && record["id"].length > 0 ? record["id"] : undefined;
      if (id === undefined) return;
      const taskId = typeof record["taskId"] === "string" && record["taskId"].length > 0 ? record["taskId"] : undefined;
      try {
        void fleetObserver.emitDecision(id, record, { workerId: "supervisor", ...(taskId !== undefined ? { taskId } : {}), now: now() }).catch(() => undefined);
      } catch { /* disclosure only */ }
    };
    const fleetUnwatch = (taskId: string): void => {
      if (fleetObserver === null || !fleetWatched.has(taskId)) return;
      fleetWatched.delete(taskId);
      try { fleetObserver.unwatchWorker(taskId); } catch { /* disclosure only */ }
    };
    const journalPort: ComposePorts["journal"] = {
      append: async (rec) => {
        const r = rec as SupervisorRecord;
        await journal.append(r);
        if (r.kind === "acceptance" && r.taskId) acceptanceKeys.set(r.taskId, { ts: r.ts, id: r.id });
        fleetEmitDecision(r as unknown as Record<string, unknown>);
      },
      read: async () => journal.read(),
    };
    // P4 has a closed record-kind set. Preserve scheduler payloads in
    // decision-outcome notes, with the scheduler's activation-unique id.
    const schedulerJournal = { append: async (record: object): Promise<void> => {
      const r = record as { episodeId: string; taskId: string; actionId: string; ts: number; seq: number };
      const stored = { kind: "decision-outcome", schema: "tre-supervisor/1", episodeId: r.episodeId, taskId: r.taskId,
        id: `sched-${r.actionId}`, actionId: r.actionId, ts: r.ts, acked: true, progress: "none", notes: JSON.stringify(record) } as SupervisorRecord;
      await journal.append(stored);
      fleetEmitDecision(stored as unknown as Record<string, unknown>);
    } };
    const shutdown = { poll: async (): Promise<boolean> => {
      try { await stat(join(epPath, "shutdown")); return true; }
      catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return false; throw e; }
    } };
    const firstReservation = new Map<string, string>();
    const admissionCheck = makeLedgerAdmissionCheck({ ledger, policy, now, log,
      reservationActionIdOf: (id) => firstReservation.get(id),
      // No estimate field is defined in P4; honor additive raised estimates.
      floorOf: (id) => {
        const task = graph.tasks.find((t) => t.id === id) as { estimate?: { usd: number; turns: number } } | undefined;
        return task?.estimate ?? { usd: 0, turns: 0 }; // adapter clamps to class default
      },
    });
    const pinGate = makeHostPinFreshnessGate((opts as { normsLogPath?: string }).normsLogPath ?? join(epPath, "findings.jsonl"));
    const pinGateLocked = makeHostPinFreshnessGateLocked((opts as { normsLogPath?: string }).normsLogPath ?? join(epPath, "findings.jsonl"));
    const runner = await AttemptRunner.open({ root, episodeId: graph.episodeId, ...(pinGateLocked !== null ? { pinFreshnessGateLocked: pinGateLocked } : pinGate !== null ? { pinFreshnessGate: pinGate } : {}),
      ...(opts.workerCommand ? { spawner: { kind: `tre:${opts.workerCommand}`, spawn: (t: AttemptTask, attemptId: string, o?: { resume?: boolean }) => {
        const isAuditor = t.env?.["TRE_AUDITOR_SNAPSHOT_PATH"] !== undefined;
        const hasWorkerDelivery = t.env?.["TRE_WORKER_PROMPT_PATH"] !== undefined && t.env?.["TRE_WORKER_PROMPT_DIGEST"] !== undefined;
        const oneShot = isAuditor || (hasWorkerDelivery && !o?.resume);
        const args: string[] = [...(opts.workerArgs ?? [])];
        if (opts.workerSteerFile !== undefined) args.push("--steer-file", opts.workerSteerFile);
        if (oneShot) args.push("run");
        args.push(o?.resume ? "--resume" : "--session", t.session);
        if (oneShot && t.model !== undefined && t.model !== "") args.push("--model", t.model);
        const env: Record<string, string> = { ...(t.env ?? {}) };
        if (o?.resume) { delete env["TRE_WORKER_PROMPT_PATH"]; delete env["TRE_WORKER_PROMPT_DIGEST"]; }
        // Phase C-lite (docs/23 §6): see the single-task spawner above —
        // managed workers publish live markers; `fleet: false` clears.
        const markerEnv = liveMarkerEnvFor(epPath, t.taskId, opts.fleet !== false);
        return {
          command: opts.workerCommand!, args, cwd: t.worktreePath,
          env: { ...process.env, ...env, ...(markerEnv ?? { [LIVE_MARKER_DIR_ENV]: "", [LIVE_MARKER_WORKER_ID_ENV]: "" }), TRE_ATTEMPT_ID: attemptId, TRE_EPISODE_ID: t.episodeId, TRE_TASK_ID: t.taskId },
        };
      } } } : {}),
    });
    try {
      // M2 audit cycle 2 (R2): docs/20 §12 describes S6 state.json slots
      // as a DERIVED projection rebuilt from the scheduler's live set on
      // each write. Before this, the host wrote state.json exactly once —
      // at episode end, when the live set was necessarily empty — so a
      // mid-run reader only ever saw `slots: {}`. The scheduler now
      // publishes its live set (taskId -> endpoint) on every admission/
      // terminal/swap via deps.onLiveSet; this projection rebuilds the
      // scheduler endpoint-shape into state.json's slots shape and writes
      // it. The projection is OUTPUT ONLY — never read back as admission
      // authority (the scheduler's in-memory live set is the single source
      // of truth) — and each write RMWs to preserve any task rows the
      // runner's state.json hint cache wrote concurrently. Writes are
      // serialized behind a promise chain (last publish wins) and a
      // failure is disclosed, never fatal: state.json is a cache (S6).
      let stateWrite = Promise.resolve();
      const liveSlots = new Map<string, string>();
      const writeSlotsProjection = (): void => {
        const slots = Object.fromEntries([...liveSlots.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
        stateWrite = stateWrite.then(async () => {
          const statePath = join(epPath, "state.json");
          let existing: EpisodeState | undefined;
          try {
            existing = await readEpisodeState(statePath);
          } catch (e) {
            const code = (e as NodeJS.ErrnoException)?.code;
            // W1-M7 (audit cycle W1), the SAME rule runPark applies: ENOENT
            // is the only "genuinely absent" case — starting fresh there is
            // safe. Any OTHER read failure (corrupt JSON, EACCES) means the
            // bytes may hold other tasks' state AND are forensic evidence
            // (an M2 audit c2 finding: the old `catch { existing = undefined }`
            // then OVERWROTE the file, destroying it mid-run). Fail closed:
            // move the bytes aside, disclose on the host log, and SKIP this
            // projection write. Never throw — a projection is disclosure
            // only and the scheduler's admission/terminal path must be
            // unaffected (state.json is a cache, S6).
            if (code !== "ENOENT") {
              const preserve = await preserveAside(statePath).catch(() => undefined);
              if (preserve === undefined) { log(`state.json projection: state.json unreadable (${code ?? (e as Error)?.name ?? "parse"}) AND preserve failed — NOTHING overwritten, slots projection write SKIPPED`); }
              else { log(`state.json projection: state.json unreadable (${code ?? (e as Error)?.name ?? "parse"}) — preserved as ${preserve}, slots projection write SKIPPED`); }
              return;
            }
            existing = undefined;
          }
          const merged: EpisodeState = { ...(existing ?? { schema: "tre-episode-state/1", episodeId: graph.episodeId, tasks: {} }) };
          await writeEpisodeState(statePath, { ...merged, slots });
        }).catch((e: unknown) => { log(`state.json projection write failed (cache only, S6): ${String((e as Error)?.message ?? e).slice(0, 120)}`); });
      };
      const deps: SchedulerDeps = {
        activation: lease.token,
        graph: { read: async () => graph },
        loop: (cfg, ports) => (opts.loop ?? runSupervisorEpisode)(cfg as SupervisorConfig, ports as ComposePorts),
        loopConfig: (t): SupervisorConfig => {
          const task = graph.tasks.find((x) => x.id === t.id)!;
          return {
            episodeId: graph.episodeId, taskId: t.id, taskRevision: task.revision,
            grantedBy: opts.grantedBy, intentScope: lease.token,
            worker: { session: sessionFor(t.id), model: t.model, worktreePath: treeFor(t.id) },
            authority: graph.policy?.authority ?? { paths: [], notPaths: [] },
            acceptance: { spec: acceptanceSpecFrom(task.acceptance), ...(graph.policy?.baseCommit ? { current: { sha: graph.policy.baseCommit } } : {}) },
            recoveryBudget: graph.policy?.recoveryBudget, maxIterations: opts.maxIterations,
            ...(opts.episodeBranch ? { integration: { trigger: "on-finish" as const } } : {}),
          };
        },
        loopPorts: (t, hooks): ComposePorts => {
          const session = sessionFor(t.id);
          const steerPath = join(epPath, "steer", `${t.id}.jsonl`);
          const queue = new FileSteeringQueue({ path: steerPath, sessionPath: session });
          const gate: GatePort = {
            check: async (req) => ledgerCheck(policy, toLedgerRequest(req, t.id), await ledger.snapshotAt(now()), now()),
            reserve: async (req, receipt) => {
              const rec = await ledger.reserve(policy, toLedgerRequest(req, t.id), receipt as ActionReceipt);
              if (!firstReservation.has(t.id)) firstReservation.set(t.id, req.actionId);
              return { id: rec.id };
            },
            closeReservation: (ref, why, attest) => ledger.closeReservation(ref, why, attest),
            ingestSession: async (s, scope) => {
              const out = await ledger.ingestSession(s, scope);
              fleetWatch(s, t.id);
              fleetRefresh();
              return out;
            },
            recordManualSpend: (s, scope) => ledger.recordManualSpend(s, scope),
            recordWallclock: (scope, seconds) => ledger.recordWallclock(scope, seconds),
          };
          const receipts = new Map<string, { req: LedgerGateRequest; receipt: ActionReceipt }>();
          const executorGate = {
            check: async (_p: unknown, req: GateRequestLike) => {
              const lr = toLedgerRequest(req, t.id);
              const res = ledgerCheck(policy, lr, await ledger.snapshotAt(now()), now());
              if (res.allowed && res.receipt) {
                if (receipts.size >= 64) receipts.delete(receipts.keys().next().value!);
                receipts.set(req.actionId, { req: lr, receipt: res.receipt });
              }
              return res;
            },
            reserve: async (_p: unknown, req: { actionId: string }) => {
              const hit = receipts.get(req.actionId);
              if (!hit) throw new Error("host gate: check receipt required");
              receipts.delete(req.actionId);
              const rec = await ledger.reserve(policy, hit.req, hit.receipt);
              if (!firstReservation.has(t.id)) firstReservation.set(t.id, req.actionId);
              return rec;
            },
            closeReservation: gate.closeReservation,
          };
          let model = t.model;
          const runnerPort: RunnerPort = {
            // Step A: fresh spawns carry promptRef delivery env
            // (graph task `t` is in scope here); resume strips it.
            run: (task) => {
              let delivery: Readonly<Record<string, string>> | null = null;
              try { delivery = workerPromptDeliveryEnv(epPath, t as { promptRef?: string }); }
              catch (e) { log(`${t.id}: worker prompt delivery unavailable (${e instanceof Error ? e.message : String(e)}) — spawning without task prompt`); }
              // Phase C-lite (docs/23 §6): task-env carrier (every
              // spawner honors it; `fleet: false` ⇒ no injection).
              const markerEnv = liveMarkerEnvFor(epPath, t.id, opts.fleet !== false);
              const env = { ...((task as { env?: Record<string, string> }).env ?? {}), ...(delivery ?? {}), ...(markerEnv ?? {}) };
              return runner.run({ ...task, episodeId: graph.episodeId, session, worktreePath: treeFor(t.id), ...(Object.keys(env).length > 0 ? { env } : {}), ...(delivery ? { promptDigest: delivery["TRE_WORKER_PROMPT_DIGEST"] } : {}) });
            },
            reconcile: () => runner.reconcile({ episodeId: graph.episodeId, taskId: t.id, session, worktreePath: treeFor(t.id) }),
            resume: async (task, attemptId) => {
              const target = (task as { model?: string }).model ?? model;
              if (!hooks.capacitySwap(target, model)) throw new Error("capacity:full");
              model = target;
              const markerEnv = liveMarkerEnvFor(epPath, t.id, opts.fleet !== false);
              return runner.resume({ episodeId: graph.episodeId, taskId: t.id, session, model, worktreePath: treeFor(t.id), ...(markerEnv ? { env: markerEnv } : {}) }, attemptId);
            },
            stop: (h) => runner.stop({ session: h.session, ...(h.attemptId !== undefined ? { attemptId: h.attemptId } : {}) }),
          };
          const discloseDelivery = (r: { channel: string }): void => {
            log(`${t.id}: ${r.channel.startsWith("escalation:") ? "question NOT delivered" : "question dispatched"} (${r.channel})`);
          };
          return {
            // Sched-closeout (2026-12-13): the shared P12 merge port
            // (built once per activation above) rides every task's
            // loopPorts when episodeBranch is declared — loopConfig's
            // on-finish trigger dispatches it in-loop on a complete
            // verdict. Absent episodeBranch: no port (negative half).
            ...(scheduledMergePort !== undefined ? { merge: scheduledMergePort } : {}),
            planner: { planRecovery: (input) => planRecovery(input as Parameters<typeof planRecovery>[0]) },
            executor: { executeRecoveryAction: (plan, ctx, ports) => executeRecoveryAction(plan, ctx as never, ports as never) },
            executorPorts: { journal: journalPort, gate: executorGate,
              steer: { push: async (req: object) => { await appendFile(steerPath, JSON.stringify(req) + "\n", "utf8"); } },
              dispatch: {
                investigate: async (req: object) => {
                  const diag = await hooks.investigate({ ...req, episodeId: graph.episodeId, taskId: t.id }, {});
                  return { evidenceRefs: (diag as { evidenceRefs?: string[] }).evidenceRefs ?? [] };
                },
                repair: async () => { throw new Error("host: schedule repair unwired"); },
                rewriteTask: async () => { throw new Error("host: schedule rewrite unwired"); },
                escalate: async (req: object) => {
                  const res = await dispatcher.escalate({ ...req, episodeId: graph.episodeId, taskId: t.id });
                  discloseDelivery(res); return { channel: res.channel };
                },
                park: async () => { discloseDelivery(await dispatcher.park({ episodeId: graph.episodeId, taskId: t.id })); },
              },
            },
            runner: runnerPort, gate, journal: journalPort,
            investigate: hooks.investigate,
            accept: { evaluate: async () => evaluateAcceptance(await collectAcceptanceEvidence({ graph, taskId: t.id, epPath, worktreePath: treeFor(t.id) })) },
            steer: { poll: async () => {
              fleetRefresh();
              let stopped = await shutdown.poll();
              const texts: string[] = [];
              for (const item of queue.drain()) {
                const text = typeof item === "string" ? item : item.text;
                if (text.trim() === "shutdown") stopped = true; else texts.push(text);
              }
              return { texts, shutdown: stopped };
            } }, now, log,
          };
        },
        investigate: (_t, packet, limits) => runInvestigation(packet as never, { now }, Object.keys(limits).length ? { limits } : undefined),
        capacity: { read: async () => readFile(join(process.env["HOME"] ?? "/tmp", ".tre", "episodes", "capacity.json"), "utf8").catch((e: unknown) => {
          if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
          throw e;
        }) },
        maxParallel: opts.maxParallel, worktrees, admissionCheck, journal: schedulerJournal,
        onLiveSet: (live) => {
          liveSlots.clear();
          for (const { taskId, endpoint } of live) liveSlots.set(`${endpoint}#${taskId}`, taskId);
          writeSlotsProjection();
          // Phase B: a task leaving the scheduler's live set is terminal
          // for fleet purposes — final harvest (fire-and-forget), then
          // unwatch. Tasks still live keep their watches untouched.
          if (fleetObserver !== null) {
            const liveIds = new Set(live.map((x) => x.taskId));
            for (const watched of [...fleetWatched]) {
              if (!liveIds.has(watched)) {
                // Final harvest, THEN unwatch: the unwatch is chained
                // after the refresh settles so the slot cannot be deleted
                // while its tailer poll is in flight.
                try {
                  void fleetObserver.refresh({ now: now() }).catch(() => undefined).finally(() => fleetUnwatch(watched));
                } catch { fleetUnwatch(watched); }
              }
            }
          }
        },
        acceptanceFor: async (t) => {
          const { records } = await journal.read();
          const key = acceptanceKeys.get(t.id);
          const rec = [...records].reverse().find((r) => r.kind === "acceptance" && r.taskId === t.id && key !== undefined && r.id === key.id);
          return rec?.kind === "acceptance" ? rec.verdict : undefined;
        },
        shutdown, clock: { now }, log,
      };
      let convergenceOutcome: ConvergenceCycleResult | null | undefined;
      // disc2 m1: the scheduled path types (but never honored) the
      // programmatic convergenceCycle opt-in inherited from
      // HostEpisodeOptions. Disclose + refuse honestly instead of
      // silently dropping it (single-task path honors it; CLI
      // never passes it).
      if (opts.convergenceCycle !== undefined) {
        convergenceOutcome = { status: "refused", reason: "convergenceCycle opt-in is not honored in scheduled mode" };
        log("convergence-cycle:refused:convergenceCycle opt-in not honored in scheduled mode");
      }
      const res = await runSchedulerEpisode({ episodeId: graph.episodeId }, deps);
      // Phase B terminal (scheduled): scheduler drained — one awaited
      // final harvest under the lease, then unwatch everything left
      // (tasks that never entered the live set have no onLiveSet
      // terminal). Disclosure-only; never rewrites the result.
      if (fleetObserver !== null) {
        try { await fleetObserver.refresh({ now: now() }); }
        catch (e) { log(`fleet: final refresh failed (${(e as Error)?.name ?? "error"}) — disclosure only`); }
        for (const watched of [...fleetWatched]) fleetUnwatch(watched);
      }
      // Graph-enabled convergence (scheduled mode): same repeated
      // driver as the single-task path, under the lease, after the
      // scheduler drains. Absent blocks = pre-G3 behavior.
      if (convergenceOutcome === undefined && convergenceFromGraph(graph) !== null) {
        // disc4 m3: honor normsLogPath like the single-task path
        // (was hardcoded, splitting scheduled convergence evidence
        // from the caller's findings log).
        const findingsLog = new S5Log<never>({ path: opts.normsLogPath ?? join(epPath, "findings.jsonl") });
        const firstTask = graph.tasks[0]!;
        // Step B (audit1 MAJOR): graph-declared target+assignments
        // derive here, but implementerFamily stays null — scheduled
        // mode drives ALL ready tasks, so tasks[0] is NOT necessarily
        // the implementer; naming its family would let same-family-
        // as-implementer auditors satisfy diversity (false clean).
        // null ⇒ diversity-undecidable ⇒ refuse, the pre-Step-B
        // posture, until a multi-implementer family rule exists.
        // Programmatic convergenceInputs may still supply a family.
        // disc2 m2: snapshot the carrier ONCE (guarded read) — a
        // hostile getter on graph.policy must decline, never throw
        // into host composition. Read failure counts as declared-
        // malformed for disclosure (absence cannot be proven).
        const cvSnapshot: { value: unknown; readFailed: boolean } = ((): { value: unknown; readFailed: boolean } => {
          try { return { value: graph.policy?.convergence, readFailed: false }; }
          catch { return { value: undefined, readFailed: true }; }
        })();
        const graphDeclared = graphCycleInputsFromConvergence(cvSnapshot.value);
        if (graphDeclared === null && opts.convergenceInputs === undefined) {
          // Step B audit1 minor: distinguish "inputs declared but
          // declined as malformed" from "not declared" — the operator
          // must not believe declared inputs were dropped silently.
          if (cvSnapshot.readFailed || declaresCycleInputs(cvSnapshot.value)) {
            log("convergence-cycle:declared inputs declined as malformed (targetPath/assignments) — open refuses fail-closed");
          }
        }
        const inputs = opts.convergenceInputs ?? {
          taskId: firstTask.id,
          implementerModel: firstTask.model ?? "unknown",
          implementerFamily: scheduledImplementerFamily(),
          targetPath: graphDeclared?.targetPath ?? "",
          assignments: graphDeclared?.assignments ?? [],
        };
        convergenceOutcome = await runEnabledConvergence(() => driveGraphConvergence({
          log: findingsLog,
          episodeRoot: epPath,
          episodeId: graph.episodeId,
          graph,
          inputs,
          authority: opts.grantedBy.startsWith("tty:") ? opts.grantedBy : `tty:${opts.grantedBy}`, // Step B: policy door requires tty: (§14.12.3); grantedBy is a safe path component, never tty:-prefixed on its own
          grantedBy: opts.grantedBy,
          runner,
          sessionsDir: join(epPath, "sessions"),
          ...(opts.worktreePath !== undefined ? { worktreePath: opts.worktreePath } : {}),
          ...(opts.providerSessionTransport !== undefined ? { transport: opts.providerSessionTransport } : {}),
          channel: escalation,
          readChannelLog: async () => {
            const raw = await readFile(escalationPath, "utf8").catch((e: unknown) => {
              if ((e as NodeJS.ErrnoException)?.code === "ENOENT") return "";
              throw e;
            });
            return raw.split("\n").filter(Boolean).map((line) => { try { return JSON.parse(line) as unknown; } catch { return line; } });
          },
          logLine: log,
        }), log);
      }
      // runSchedulerEpisode returns ONLY after draining its live map. Thus
      // the terminal live projection is empty, including shutdown. Never
      // read or use state.json as admission authority — it is OUTPUT. The
      // final write folds the derived terminal task rows in and stamps the
      // empty terminal live set; it waits for the last mid-run projection
      // write to settle, and RMWs to preserve any concurrent runner hint
      // rows (S6 cache semantics — the scheduler remains the sole source
      // of the slots projection).
      await stateWrite;
      let finalState: EpisodeState | undefined;
      let finalWritable = true;
      const finalPath = join(epPath, "state.json");
      try {
        finalState = await readEpisodeState(finalPath);
      } catch (e) {
        const code = (e as NodeJS.ErrnoException)?.code;
        if (code !== "ENOENT") {
          // W1-M7 (audit cycle W1), the SAME rule runPark applies — chosen
          // here explicitly as "preserve-aside + SKIP the merge write
          // entirely" (matching runPark's precedent), NOT "write a fresh
          // object after preserving": the corrupt bytes are forensic
          // evidence and this terminal write is a derived cache refresh,
          // so there is nothing worth reconstructing at the cost of
          // producing a file that looks like a clean terminal state. The
          // bytes are moved aside (never destroyed), disclosed on the host
          // log, and the terminal merge write is skipped; the episode
          // result below is unaffected (state.json is a cache, S6).
          finalWritable = false;
          const preserve = await preserveAside(finalPath).catch(() => undefined);
          if (preserve === undefined) { log(`state.json final write: state.json unreadable (${code ?? (e as Error)?.name ?? "parse"}) AND preserve failed — NOTHING overwritten, terminal merge write SKIPPED`); }
          else { log(`state.json final write: state.json unreadable (${code ?? (e as Error)?.name ?? "parse"}) — preserved as ${preserve}, terminal merge write SKIPPED`); }
        }
        finalState = undefined;
      }
      if (finalWritable) {
        await writeEpisodeState(finalPath, {
          ...(finalState ?? { schema: "tre-episode-state/1", episodeId: graph.episodeId, tasks: {} }),
          tasks: Object.fromEntries(Object.entries(res.tasks).map(([id, fate]) => [id, { status: fate.status }])),
          slots: {},
        });
      }
      return {
        result: { stopped: res.stopped === "quiesced-complete" ? "completed" : res.stopped === "shutdown" ? "shutdown" : "halt", detail: res.detail ?? res.stopped, iterations: [], investigationCount: res.observerGrants },
        episodePath: epPath, taskOutcomes: res.tasks, admissions: res.admissions, denials: res.denials,
        ...(convergenceOutcome !== undefined ? { convergence: convergenceOutcome } : {}),
        disclosures: [...disclosures, ...res.disclosures],
      };
    } finally { try { runner.close(true); } catch { log("runner-close failed"); } }
  } finally {
    if (lease.held() && await lease.release() === "failed") log(`lease release FAILED after 3 attempts on ${lease.path}`);
  }
}

// Re-exported so callers (and the integration test) can validate records
// without importing P4 directly through a second path.
export { validateSupervisorRecord };
