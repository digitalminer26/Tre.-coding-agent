/**
 * Sched-closeout (2026-12-13) — scheduled-mode worktree close-out via
 * the existing P12 merge port.
 *
 * The single-task host already builds integrationJournal/gate/mergePort
 * and dispatches P12 on a complete verdict; scheduled mode now builds
 * the SAME port (shared `buildHostMergePort`) and injects it into every
 * task's loopPorts when episodeBranch is declared. These tests pin:
 *
 *  1. positive: throwaway repo (episode branch + agent/<ep>/<task>
 *     diverging from base) + policy.repoPath provisioning + committed
 *     task work on the task branch ⇒ the loop merges for real —
 *     episodeBranch advances to a 2-parent merge containing the task
 *     work, journal carries BOTH the loop sup-… pair AND the P12
 *     a-…-merge-… records (P4-valid), task done/accepted, clean
 *     worktree released without losing the branch, dirty kept.
 *  2. negative: no episodeBranch ⇒ no merge port/disclosure/trigger;
 *     accepted without touching episodeBranch; branch + worktree
 *     retained as evidence (merge-unwired doctrine).
 *  3. cross-task: two tasks integrate serially onto the same
 *     episodeBranch without seq collision/double-advance — the tip is
 *     a descendant containing BOTH works, exactly two merge commits,
 *     distinct P12 actionIds.
 *  4. repo resolution: policy.repoPath wins over opts.worktreePath;
 *     a missing episodeBranch ref refuses honestly at P12 resolve and
 *     is never created.
 *
 * Seams follow host-schedule-entry.test.ts: the REAL runSupervisorEpisode
 * wrapped by `loop` (scripted acceptance + real merge dispatch) — no
 * host tre. launches, network-free. The fixture gate is `test -f ...`
 * (host-merge-port style), never a full npm test inside the fixture.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile, mkdir, stat, readFile, appendFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { DecisionJournal, validateSupervisorRecord, type EpisodeGraph } from "../src/episode/journal.js";
import { runScheduledHostEpisode } from "../src/host/supervise.js";
import { runSupervisorEpisode, type ComposePorts, type SupervisorConfig, type SupervisorResult } from "../src/supervisor/compose.js";

function git(dir: string, args: string[]): { status: number; out: string } {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", timeout: 30000 });
  const out = `${r.stdout ?? ""}\n${r.stderr ?? ""}`
    .split("\n").filter((l) => !/^warning:/.test(l)).join("\n");
  if ((r.status ?? -1) !== 0) throw new Error(`git ${args.join(" ")} failed: ${out}`);
  return { status: r.status ?? 0, out: out.trim() };
}
const head = (dir: string, ref: string): string => git(dir, ["rev-parse", "--verify", `${ref}^{commit}`]).out;
const refExists = (dir: string, ref: string): boolean =>
  spawnSync("git", ["rev-parse", "--verify", "--quiet", ref], { cwd: dir, encoding: "utf8" }).status === 0;

/** Throwaway repo: `ep1` (episode branch) on a neutral `ws` checkout.
 *  Per-task branches are NOT pre-created — the scheduled provisioner
 *  creates `agent/<ep>/<task>` pinned at base (a pre-existing branch
 *  moved past base is `branch-conflict` BY DESIGN, provision.ts), and
 *  the scripted runner commits the task's work inside its provisioned
 *  worktree (cfg.worker.worktreePath = treeFor(taskId)) exactly as a
 *  real worker would. Returns the base sha. */
async function makeRepo(t: { after: (fn: () => void) => void }, episodeId: string, taskFiles: Record<string, Record<string, string>>): Promise<{ repo: string; base: string; taskFiles: Record<string, Record<string, string>> }> {
  void episodeId;
  const dir = await mkdtemp(join(tmpdir(), "tre-sched-mp-repo-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  git(dir, ["init", "-q", "-b", "ep1", "."]);
  git(dir, ["config", "user.name", "test"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  await writeFile(join(dir, "base.txt"), "base\n");
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "base"]);
  const base = head(dir, "HEAD");
  git(dir, ["checkout", "-q", "-b", "ws"]);
  return { repo: dir, base, taskFiles };
}

/** Commit the task's scripted work inside its provisioned worktree —
 *  the worker's own act (branch advances past base, tree clean). */
async function commitTaskWork(taskId: string, worktreePath: string, files: Record<string, string>): Promise<void> {
  git(worktreePath, ["config", "user.name", "test"]);
  git(worktreePath, ["config", "user.email", "test@example.com"]);
  for (const [name, body] of Object.entries(files)) await writeFile(join(worktreePath, name), body);
  git(worktreePath, ["add", "-A"]);
  git(worktreePath, ["commit", "-q", "-m", `task ${taskId} work`]);
}

function schedGraph(episodeId: string, repo: string, base: string, taskIds: string[]): EpisodeGraph {
  const g = {
    schema: "tre-graph/1",
    episodeId,
    goal: "prove scheduled merge close-out",
    policy: { baseCommit: base, gate: { cmd: "test -f base.txt", timeoutS: 30 }, repoPath: repo },
    tasks: taskIds.map((id) => ({
      id,
      persona: "worker",
      promptRef: `prompts/${id}.md`,
      dependsOn: [],
      acceptance: { criteria: ["policy-gate"], requiredChecks: [], artifacts: [] },
    })),
  } as unknown as EpisodeGraph;
  return g;
}

/** Genuine-overlap graph (cycle-3 F5): distinct models per task =
 *  distinct endpoints (CapacitySlots cannot serialize them at the
 *  '*' catch-all), with the authority list the ledger admission
 *  requires. The gate command is parameterized so a test can widen
 *  the P12 integrate window with `sleep`. */
function overlapGraph(episodeId: string, repo: string, base: string, taskIds: string[], gateCmd: string): EpisodeGraph {
  const g = {
    schema: "tre-graph/1",
    episodeId,
    goal: "prove genuine-overlap scheduled merges",
    policy: { baseCommit: base, gate: { cmd: gateCmd, timeoutS: 60 }, repoPath: repo, authority: { paths: [], notPaths: [], models: taskIds.map((id) => `model-${id}`) } },
    tasks: taskIds.map((id) => ({
      id,
      persona: "worker",
      promptRef: `prompts/${id}.md`,
      dependsOn: [],
      model: `model-${id}`,
      acceptance: { criteria: ["policy-gate"], requiredChecks: [], artifacts: [] },
    })),
  } as unknown as EpisodeGraph;
  return g;
}

/** The loop seam: run the REAL supervisor loop (so the on-finish merge
 *  trigger, sup-… intent/outcome pairing, and P12 dispatch are the
 *  production route), with a scripted exit-0 worker port that first
 *  commits the task's work in its provisioned worktree, and the real
 *  acceptance collector over that tree. */
function realLoop(captured: { mergePresent: boolean[]; cfgs: SupervisorConfig[] }, taskFiles: Record<string, Record<string, string>>): typeof runSupervisorEpisode {
  return async (cfg: SupervisorConfig, ports: ComposePorts): Promise<SupervisorResult> => {
    captured.mergePresent.push(typeof ports.merge?.integrate === "function");
    captured.cfgs.push(cfg);
    const files = taskFiles[cfg.taskId] ?? {};
    const wt = cfg.worker?.worktreePath;
    const wrapped: ComposePorts = {
      ...ports,
      runner: {
        run: async () => {
          if (wt !== undefined) await commitTaskWork(cfg.taskId, wt, files);
          return { attemptId: `att-${cfg.taskId}`, session: cfg.worker!.session, exited: Promise.resolve({ code: 0 }) };
        },
        reconcile: async () => ({}),
        resume: async () => { throw new Error("resume not scripted"); },
        stop: async () => undefined,
      } as ComposePorts["runner"],
    };
    return runSupervisorEpisode(cfg, wrapped);
  };
}

async function readJournal(epDir: string) {
  const journal = await DecisionJournal.forEpisode(epDir);
  const { records } = await journal.read();
  for (const rec of records) assert.doesNotThrow(() => validateSupervisorRecord(rec as never), `every record passes the REAL P4 validator (${String((rec as { kind?: unknown }).kind)})`);
  return records as { kind?: string; action?: string; actionId?: string; id?: string; taskId?: string; strategyId?: string; notes?: string; episodeId?: string }[];
}

test("sched-closeout positive: policy.repoPath provisioning + complete verdict ⇒ loop merges via P12, branch survives worktree release", async (t) => {
  const ep = "sched-pos";
  const { repo, base, taskFiles } = await makeRepo(t, ep, { t1: { "task-t1.txt": "t1 work\n" } });
  const root = await mkdtemp(join(tmpdir(), "tre-sched-mp-root-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const preHead = head(repo, "refs/heads/ep1");
  const lines: string[] = [];
  const captured = { mergePresent: [] as boolean[], cfgs: [] as SupervisorConfig[] };

  const res = await runScheduledHostEpisode({
    episodesRoot: root,
    graph: schedGraph(ep, repo, base, ["t1"]),
    grantedBy: "test-harness",
    episodeBranch: "ep1",
    maxParallel: 1,
    loop: realLoop(captured, taskFiles),
    log: (l) => { lines.push(l); t.diagnostic(l); },
  });

  // Disclosure: injected once per activation, naming the resolved repo
  // (policy.repoPath); the split disclosure stays honest about repair.
  const injected = lines.filter((l) => l.includes("merge-port:injected"));
  assert.equal(injected.length, 1, `exactly one activation-level injection disclosure, got ${JSON.stringify(injected)}`);
  assert.ok(injected[0]!.includes("branch=ep1") && injected[0]!.includes(repo), `disclosure names branch + resolved repo: ${injected[0]}`);
  assert.ok(res.disclosures.some((d) => d.includes("repair/rewrite ports unwired")), "split disclosure keeps repair/rewrite honestly unwired");
  assert.ok(!res.disclosures.some((d) => d.includes("merge/repair/rewrite ports unwired")), "blanket unwired claim is gone when merge is wired");

  // The port rode the task's loopPorts and the trigger was wired.
  assert.deepEqual(captured.mergePresent, [true], "scheduled merge port injected into loopPorts");
  assert.equal(captured.cfgs[0]!.integration?.trigger, "on-finish", "loopConfig integration trigger already wires on-finish");

  // Task done/accepted.
  assert.equal(res.taskOutcomes.t1?.status, "done", `task done (got ${JSON.stringify(res.taskOutcomes.t1)})`);
  // Acceptance complete is journaled (the scheduler's done requires it,
  // and scheduled acceptanceFor reads exactly this record).
  const accRecs = (await readJournal(join(root, ep))).filter((r) => r.kind === "acceptance" && r.taskId === "t1");
  assert.ok(accRecs.some((r) => (r as { verdict?: string }).verdict === "complete"), "a complete acceptance verdict is journaled");

  // Branch advanced to a 2-parent merge containing the task work.
  const after = head(repo, "refs/heads/ep1");
  assert.notEqual(after, preHead, "episodeBranch advanced");
  const parents = git(repo, ["rev-list", "--parents", "-n", "1", after]).out.split(/\s+/).slice(1).sort();
  assert.equal(parents.length, 2, "the new head is a 2-parent merge commit");
  assert.ok(parents.includes(head(repo, `refs/heads/agent/${ep}/t1`)), "one parent is the task tip");
  assert.ok(parents.includes(preHead), "the other parent is the pre-merge episode head");
  assert.match(git(repo, ["show", "--stat", "--format=", "refs/heads/ep1"]).out, /task-t1\.txt/, "task work present at the new head");

  // Journal: loop sup-… pair AND P12 a-…-merge-… records, all P4-valid.
  const epDir = join(root, ep);
  const recs = await readJournal(epDir);
  const mergeIntent = recs.find((r) => r.kind === "decision-intent" && r.action === "merge" && r.strategyId === "integration:on-finish:v1");
  assert.ok(mergeIntent, "loop journaled the on-finish merge intent (sup-…)");
  assert.match(String(mergeIntent!.actionId), /^sup-/, "loop intent rides the sup-… namespace");
  const mergeOutcome = recs.find((r) => r.kind === "decision-outcome" && r.actionId === mergeIntent!.actionId);
  assert.ok(mergeOutcome, "loop merge intent is PAIRED with an outcome");
  assert.match(String(mergeOutcome!.notes), /integration merge executed/, `loop outcome discloses the merge, got ${String(mergeOutcome!.notes)}`);
  const p12 = recs.filter((r) => typeof r.actionId === "string" && (r.actionId as string).startsWith("a-") && (r.actionId as string).includes("-merge-"));
  assert.ok(p12.some((r) => r.kind === "decision-intent"), "P12 intent journaled");
  assert.ok(p12.some((r) => r.kind === "decision-outcome"), "P12 outcome journaled");
  const p12Intent = p12.find((r) => r.kind === "decision-intent") as { rationale?: string };
  assert.match(String(p12Intent.rationale), /host-gate:/, "P12 intent cites the host gate run");

  // Clean accepted worktree released; the branch is NEVER deleted.
  await assert.rejects(stat(join(epDir, "worktrees", "t1")), { code: "ENOENT" }, "clean worktree removed on release");
  assert.ok(refExists(repo, `refs/heads/agent/${ep}/t1`), "task branch survives BOTH merge and release (evidence)");
  const wt = git(repo, ["worktree", "list", "--porcelain"]).out;
  assert.ok(!/worktrees\/t1/.test(wt) && !/merge-gate/.test(wt), `no registration leaks, got ${wt}`);
});

test("sched-closeout negative: no episodeBranch ⇒ no port/disclosure/trigger; accepted without touching the branch; evidence retained", async (t) => {
  const ep = "sched-neg";
  const { repo, base, taskFiles } = await makeRepo(t, ep, { t1: { "task-t1.txt": "t1 work\n" } });
  const root = await mkdtemp(join(tmpdir(), "tre-sched-neg-root-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const preHead = head(repo, "refs/heads/ep1");
  const lines: string[] = [];
  const captured = { mergePresent: [] as boolean[], cfgs: [] as SupervisorConfig[] };

  const res = await runScheduledHostEpisode({
    episodesRoot: root,
    graph: schedGraph(ep, repo, base, ["t1"]),
    grantedBy: "test-harness",
    maxParallel: 1,
    loop: realLoop(captured, taskFiles),
    log: (l) => { lines.push(l); t.diagnostic(l); },
  });

  assert.ok(!lines.some((l) => l.includes("merge-port:")), "no merge-port disclosure without episodeBranch");
  assert.deepEqual(captured.mergePresent, [false], "no merge port in loopPorts (negative half preserved)");
  assert.equal(captured.cfgs[0]!.integration?.trigger, undefined, "no integration trigger without episodeBranch");
  assert.ok(res.disclosures.some((d) => d.includes("merge/repair/rewrite ports unwired in scheduled mode; requested integration fails closed")),
    "fail-closed disclosure retained when episodeBranch absent");

  assert.equal(res.taskOutcomes.t1?.status, "done", "task still accepted without integration");
  assert.equal(head(repo, "refs/heads/ep1"), preHead, "episodeBranch byte-identical — untouched");
  assert.ok(refExists(repo, `refs/heads/agent/${ep}/t1`), "task branch retained as evidence");

  // No P12 records in the journal.
  const recs = await readJournal(join(root, ep));
  assert.ok(!recs.some((r) => typeof r.actionId === "string" && (r.actionId as string).includes("-merge-")), "no P12 merge records without the port");
});

test("sched-closeout cross-task: two tasks integrate serially onto one episodeBranch — no seq collision, tip contains both works", async (t) => {
  const ep = "sched-x";
  const { repo, base, taskFiles } = await makeRepo(t, ep, {
    t1: { "task-t1.txt": "t1 work\n" },
    t2: { "task-t2.txt": "t2 work\n" },
  });
  const root = await mkdtemp(join(tmpdir(), "tre-sched-x-root-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const captured = { mergePresent: [] as boolean[], cfgs: [] as SupervisorConfig[] };

  const res = await runScheduledHostEpisode({
    episodesRoot: root,
    graph: schedGraph(ep, repo, base, ["t1", "t2"]),
    grantedBy: "test-harness",
    episodeBranch: "ep1",
    maxParallel: 1, // serialize integrations (the P12-determinism half)
    loop: realLoop(captured, taskFiles),
    log: (l) => t.diagnostic(l),
  });

  assert.equal(res.taskOutcomes.t1?.status, "done", JSON.stringify(res.taskOutcomes.t1));
  assert.equal(res.taskOutcomes.t2?.status, "done", JSON.stringify(res.taskOutcomes.t2));

  // The tip descends from BOTH task branches; exactly two 2-parent
  // merge commits (one per task — no double-advance, no replay).
  const tip = head(repo, "refs/heads/ep1");
  for (const tid of ["t1", "t2"]) {
    const r = spawnSync("git", ["merge-base", "--is-ancestor", `refs/heads/agent/${ep}/${tid}`, "refs/heads/ep1"], { cwd: repo });
    assert.equal(r.status, 0, `tip contains ${tid}'s work`);
  }
  const mergeCommits = git(repo, ["rev-list", "--parents", "refs/heads/ep1"]).out
    .split("\n").filter((l) => l.trim().split(/\s+/).length > 2).length;
  assert.equal(mergeCommits, 2, "exactly one merge commit per task, in order");
  const shown = git(repo, ["show", "--stat", "--format=", "refs/heads/ep1"]).out;
  assert.match(shown, /task-t[12]\.txt/);
  const tree = git(repo, ["ls-tree", "-r", "--name-only", "refs/heads/ep1"]).out;
  assert.match(tree, /task-t1\.txt/); assert.match(tree, /task-t2\.txt/);

  // Distinct P12 identities per task (seq allocation never collides).
  const recs = await readJournal(join(root, ep));
  const p12Ids = new Set(recs.filter((r) => typeof r.actionId === "string" && (r.actionId as string).includes("-merge-")).map((r) => r.actionId as string));
  assert.equal(p12Ids.size, 2, `one P12 identity per task, got ${JSON.stringify([...p12Ids])}`);
  // Both loop-side intents paired with executed outcomes.
  const outcomes = recs.filter((r) => r.kind === "decision-outcome" && typeof r.notes === "string" && r.notes.includes("integration merge executed"));
  assert.equal(outcomes.length, 2, "both integrations journaled executed");
});

test("sched-closeout repo resolution: policy.repoPath wins over opts.worktreePath; missing episodeBranch ref refuses honestly, never created", async (t) => {
  const ep = "sched-repo";
  // The REAL repo holds the refs; the decoy worktreePath is a DIFFERENT
  // repo (no episode branch there) — if resolution picked it, P12 would
  // resolve-refuse and nothing would merge.
  const { repo, base, taskFiles } = await makeRepo(t, ep, { t1: { "task-t1.txt": "t1 work\n" } });
  const decoy = await mkdtemp(join(tmpdir(), "tre-sched-decoy-"));
  t.after(() => rm(decoy, { recursive: true, force: true }));
  git(decoy, ["init", "-q", "-b", "other", "."]);
  git(decoy, ["config", "user.name", "test"]);
  git(decoy, ["config", "user.email", "test@example.com"]);
  await writeFile(join(decoy, "decoy.txt"), "decoy\n");
  git(decoy, ["add", "-A"]); git(decoy, ["commit", "-q", "-m", "decoy"]);
  const root = await mkdtemp(join(tmpdir(), "tre-sched-repo-root-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const preHead = head(repo, "refs/heads/ep1");
  const lines: string[] = [];
  const captured = { mergePresent: [] as boolean[], cfgs: [] as SupervisorConfig[] };

  const res = await runScheduledHostEpisode({
    episodesRoot: root,
    graph: schedGraph(ep, repo, base, ["t1"]),
    grantedBy: "test-harness",
    episodeBranch: "ep1",
    worktreePath: decoy, // must LOSE to policy.repoPath
    maxParallel: 1,
    loop: realLoop(captured, taskFiles),
    log: (l) => { lines.push(l); t.diagnostic(l); },
  });
  assert.equal(res.taskOutcomes.t1?.status, "done", JSON.stringify(res.taskOutcomes.t1));
  assert.notEqual(head(repo, "refs/heads/ep1"), preHead, "merge landed in policy.repoPath (the provisioning repo)");
  assert.ok(lnesHas(lines, repo), "disclosure names policy.repoPath");
  assert.ok(!lnesHas(lines, decoy), "disclosure never names the decoy worktreePath");

  // Missing ref: episodeBranch declared but absent in the resolved repo
  // ⇒ P12 resolve refuses (episodeBranch-missing), the loop halts the
  // task as integration-refused, and the ref is NEVER created.
  const ep2 = "sched-missing";
  const made = await makeRepo(t, ep2, { t1: { "task-t1.txt": "t1 work\n" } });
  const root2 = await mkdtemp(join(tmpdir(), "tre-sched-miss-root-"));
  t.after(() => rm(root2, { recursive: true, force: true }));
  const captured2 = { mergePresent: [] as boolean[], cfgs: [] as SupervisorConfig[] };
  const res2 = await runScheduledHostEpisode({
    episodesRoot: root2,
    graph: schedGraph(ep2, made.repo, made.base, ["t1"]),
    grantedBy: "test-harness",
    episodeBranch: "ghost-ep", // absent in made.repo
    maxParallel: 1,
    loop: realLoop(captured2, made.taskFiles),
    log: (l) => t.diagnostic(l),
  });
  assert.notEqual(res2.taskOutcomes.t1?.status, "done", `missing episodeBranch must not report done (got ${JSON.stringify(res2.taskOutcomes.t1)})`);
  assert.equal(res2.taskOutcomes.t1?.stopped, "halt", "loop halts on the refused integration (honest resolve-refuse)");
  assert.equal(res2.taskOutcomes.t1?.detail, "integration-refused");
  assert.ok(!refExists(made.repo, "refs/heads/ghost-ep"), "P12 never creates the missing episode branch");
  // The refusal is journaled honestly (loop outcome names it).
  const recs2 = await readJournal(join(root2, ep2));
  assert.ok(recs2.some((r) => r.kind === "decision-outcome" && typeof r.notes === "string" && r.notes.includes("integration merge refused")),
    "the resolve refusal is journaled, never an unintegrated success");
});

function lnesHas(lines: string[], needle: string): boolean {
  return lines.some((l) => l.includes(needle));
}

test("sched-closeout dirty release: a dirty accepted worktree is KEPT (branch survives either way)", async (t) => {
  const ep = "sched-dirty";
  const { repo, base, taskFiles } = await makeRepo(t, ep, { t1: { "task-t1.txt": "t1 work\n" } });
  const root = await mkdtemp(join(tmpdir(), "tre-sched-dirty-root-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const preHead = head(repo, "refs/heads/ep1");
  const captured = { mergePresent: [] as boolean[], cfgs: [] as SupervisorConfig[] };

  // Wrap the real loop: after the loop returns (merge done, task
  // committed-clean), dirty the provisioned worktree with an ignored
  // file so the conservative release KEEPS it (ignored content is
  // refused by the provisioner gate). The branch must survive.
  const inner = realLoop(captured, taskFiles);
  const dirtyLoop: typeof runSupervisorEpisode = async (cfg, ports) => {
    const r = await inner(cfg, ports);
    const wt = cfg.worker?.worktreePath;
    if (wt !== undefined) await mkdir(join(wt, "scratch"), { recursive: true }).then(() => writeFile(join(wt, "scratch", "payload.txt"), "ignored payload\n"));
    return r;
  };

  const res = await runScheduledHostEpisode({
    episodesRoot: root,
    graph: schedGraph(ep, repo, base, ["t1"]),
    grantedBy: "test-harness",
    episodeBranch: "ep1",
    maxParallel: 1,
    loop: dirtyLoop,
    log: (l) => t.diagnostic(l),
  });
  assert.equal(res.taskOutcomes.t1?.status, "done", JSON.stringify(res.taskOutcomes.t1));
  assert.notEqual(head(repo, "refs/heads/ep1"), preHead, "merge landed before the dirty write");
  assert.ok(refExists(repo, `refs/heads/agent/${ep}/t1`), "branch survives the kept release");
  // Worktree kept as evidence (the scheduler journals kept:<code>; the
  // fate is unchanged — done above already proves it).
  const epDir = join(root, ep);
  const kept = await stat(join(epDir, "worktrees", "t1")).then(() => true).catch(() => false);
  assert.equal(kept, true, "dirty/ignored-content worktree is KEPT, never force-removed");
});

// ─── Cycle-3 F5/F1: GENUINE OVERLAP contention ─────────────────────────────
//
// The pre-cycle-3 suite never overlapped two P12 integrates: every
// multi-task case ran maxParallel:1, and unmodelled tasks serialize at
// CapacitySlots capFor('*')=1. These tests run two DISTINCT-model tasks
// truly concurrently (a 1.2s gate widens the integrate window so both
// tasks are inside P12 at once — probe3a2 shape, 3/3 trials): the CAS
// loser journals the provable no-effect `no-effect: head-moved` and,
// post-fix, rebuilds+retests under a fresh executionSeq identity
// (docs/16 §3) instead of halting integration-refused with its clean
// work lost. Pre-fix BOTH variants fail (loser halted; same-file loser
// halted but the winner still merged — the disjoint case is the
// work-loss proof).

test("sched-closeout cycle-3 F1/F5: genuine overlap, DISJOINT files ⇒ BOTH done, tip contains both works, loser rebuilt+retested", async (t) => {
  const ep = "sched-overlap-disjoint";
  const { repo, base, taskFiles } = await makeRepo(t, ep, {
    t1: { "a1.txt": "t1 disjoint\n" },
    t2: { "a2.txt": "t2 disjoint\n" },
  });
  const root = await mkdtemp(join(tmpdir(), "tre-sched-ovl-root-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  // Distinct models already give distinct endpoints; a scratch-HOME
  // capacity.json (caps 1/endpoint — the probe3a2 shape) makes the
  // overlap INTENTIONAL rather than machine-accidental: the scheduler
  // reads $HOME/.tre/episodes/capacity.json, so HOME is pointed at a
  // scratch dir for this activation only (restored unconditionally).
  const fakeHome = await mkdtemp(join(tmpdir(), "tre-sched-ovl-home-"));
  t.after(() => rm(fakeHome, { recursive: true, force: true }));
  const priorHome = process.env["HOME"];
  process.env["HOME"] = fakeHome;
  t.after(() => { if (priorHome === undefined) delete process.env["HOME"]; else process.env["HOME"] = priorHome; });
  await mkdir(join(fakeHome, ".tre", "episodes"), { recursive: true });
  await writeFile(join(fakeHome, ".tre", "episodes", "capacity.json"),
    JSON.stringify({ schema: "tre-capacity/1", measuredAt: Date.now(), ttlS: 3600, endpoints: { "*": { maxConcurrent: 4 }, "model-t1": { maxConcurrent: 1 }, "model-t2": { maxConcurrent: 1 } } }));
  const lines: string[] = [];
  const captured = { mergePresent: [] as boolean[], cfgs: [] as SupervisorConfig[] };

  const t0 = Date.now();
  const res = await runScheduledHostEpisode({
    episodesRoot: root,
    graph: overlapGraph(ep, repo, base, ["t1", "t2"], "sleep 0.8; test -f base.txt"),
    grantedBy: "test-harness",
    episodeBranch: "ep1",
    maxParallel: 2,
    loop: realLoop(captured, taskFiles),
    log: (l) => { lines.push(l); t.diagnostic(l); },
  });
  const wall = Date.now() - t0;

  // Genuine overlap evidence: two 1.2s policy gates ran concurrently
  // (wall well under the sequential floor of two gate+integrate rounds).
  t.diagnostic(`overlap wall=${wall}ms outcomes=${JSON.stringify(Object.fromEntries(Object.entries(res.taskOutcomes).map(([k, v]) => [k, `${v.status}/${v.detail ?? ""}`])))}`);
  // The merge dispositions as journaled (diagnostic): which provable
  // no-effect shape the loser took is load-dependent (head-moved CAS
  // loss vs gate-denied against the just-moved head) — both rebuild.
  {
    const journal = await DecisionJournal.forEpisode(join(root, ep));
    const { records } = await journal.read();
    const dump = (records as unknown as { kind?: string; taskId?: string; actionId?: string; acked?: unknown; notes?: string }[])
      .filter((r) => (typeof r.actionId === "string" && r.actionId.includes("-merge-")) || (typeof r.notes === "string" && r.notes.includes("integration merge")))
      .map((r) => `${r.taskId}:${r.kind}:acked=${r.acked}:notes=${String(r.notes ?? "").slice(0, 90)}`);
    t.diagnostic(`merge-dispositions: ${dump.join(" | ")}`);
    // The gate evidence rows name WHY each candidate was denied — the
    // load-dependent loser shape (materialization racing the winner's
    // CAS vs an honest denial) is legible here.
    try {
      const raw = await readFile(join(root, ep, "acceptance", "evidence.jsonl"), "utf8");
      const rows = raw.split("\n").filter((l) => l !== "").map((l) => JSON.parse(l) as { sha?: string; text?: string });
      const mg = rows.filter((r) => /merge-gate/.test(r.text ?? "")).map((r) => `${r.sha?.slice(0, 10)}:${(r.text ?? "").slice(0, 160)}`);
      t.diagnostic(`gate-evidence: ${mg.join(" | ")}`);
    } catch (e) { t.diagnostic(`gate-evidence unreadable: ${String(e)}`); }
  }
  assert.ok(wall < 15000, `genuine-overlap wall evidence (got ${wall}ms — serialized runs would exceed the two-gate floor even unloaded; the floor only binds under extreme parallel load, where the both-done + tip assertions below are the real proof)`);
  assert.equal(res.taskOutcomes.t1?.status, "done", `t1 done (got ${JSON.stringify(res.taskOutcomes.t1)})`);
  assert.equal(res.taskOutcomes.t2?.status, "done", `t2 done — the CAS loser rebuilds+retests, never halts integration-refused (got ${JSON.stringify(res.taskOutcomes.t2)})`);

  // Tip contains BOTH works; exactly two 2-parent merge commits.
  const tree = git(repo, ["ls-tree", "-r", "--name-only", "refs/heads/ep1"]).out;
  assert.match(tree, /a1\.txt/, "tip contains t1's disjoint work");
  assert.match(tree, /a2\.txt/, "tip contains t2's disjoint work (the loser whose work pre-fix never reached the tip)");
  const mergeCommits = git(repo, ["rev-list", "--parents", "refs/heads/ep1"]).out
    .split("\n").filter((l) => l.trim().split(/\s+/).length > 2).length;
  assert.equal(mergeCommits, 2, "exactly one merge commit per task — the retry merged, never double-advanced");
  git(repo, ["fsck", "--no-progress"]);

  // The contention really happened and the retry really ran: at least
  // one provable no-effect loss was journaled (the CAS loser writes
  // `no-effect: head-moved`; under heavy parallel load the loser can
  // instead lose earlier — gate-denied against the just-moved head —
  // which is the same pre-intent provable no-effect shape) and one
  // rebuild-retest disclosure (log or journal).
  const recs = await readJournal(join(root, ep));
  const headMoved = recs.filter((r) => typeof r.notes === "string" && r.notes.startsWith("no-effect: head-moved"));
  const rebuilt = recs.filter((r) => typeof r.notes === "string" && r.notes.includes("rebuild-retest"));
  assert.ok(headMoved.length >= 1 || rebuilt.length >= 1 || lines.some((l) => l.includes("merge-rebuild-retest")),
    `a provable no-effect loss rebuilt under a fresh identity (head-moved=${headMoved.length}, rebuilds=${rebuilt.length})`);
  t.diagnostic(`head-moved losses=${headMoved.length} rebuild-retests=${rebuilt.length}`);
  assert.ok(lines.some((l) => l.includes("merge-rebuild-retest")) || recs.some((r) => typeof r.notes === "string" && r.notes.includes("rebuild-retest")),
    "the rebuild-retest is disclosed (log or journal), never silent");
  const loopOuts = recs.filter((r) => typeof r.notes === "string" && r.notes.includes("integration merge")).map((r) => `${r.taskId}:${r.notes}`);
  t.diagnostic(`loop merge outcomes: ${loopOuts.join(" | ")}`);
  // The spent identity was never re-issued: every P12 actionId spent on
  // a no-effect outcome does NOT also carry an acked outcome.
  const noEffectIds = new Set(headMoved.map((r) => r.actionId as string));
  const acked = recs.filter((r) => r.kind === "decision-outcome" && (r as { acked?: unknown }).acked === true && typeof r.actionId === "string" && (r.actionId as string).includes("-merge-"));
  assert.ok(acked.every((r) => !noEffectIds.has(r.actionId as string)), "no spent no-effect identity was re-issued as acked (fresh executionSeq per retry)");
});

test("sched-closeout cycle-3 F1/F5: genuine overlap, SAME file ⇒ exactly one done (loser conflicts honestly, tip has exactly one version)", async (t) => {
  const ep = "sched-overlap-same";
  const { repo, base, taskFiles } = await makeRepo(t, ep, {
    t1: { "shared.txt": "t1 version\n" },
    t2: { "shared.txt": "t2 version\n" },
  });
  const root = await mkdtemp(join(tmpdir(), "tre-sched-ovls-root-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  // Same scratch-HOME capacity pin as the disjoint sibling (distinct
  // endpoints, caps 1 each) so the overlap is by construction.
  const fakeHome2 = await mkdtemp(join(tmpdir(), "tre-sched-ovls-home-"));
  t.after(() => rm(fakeHome2, { recursive: true, force: true }));
  const priorHome2 = process.env["HOME"];
  process.env["HOME"] = fakeHome2;
  t.after(() => { if (priorHome2 === undefined) delete process.env["HOME"]; else process.env["HOME"] = priorHome2; });
  await mkdir(join(fakeHome2, ".tre", "episodes"), { recursive: true });
  await writeFile(join(fakeHome2, ".tre", "episodes", "capacity.json"),
    JSON.stringify({ schema: "tre-capacity/1", measuredAt: Date.now(), ttlS: 3600, endpoints: { "*": { maxConcurrent: 4 }, "model-t1": { maxConcurrent: 1 }, "model-t2": { maxConcurrent: 1 } } }));
  const captured = { mergePresent: [] as boolean[], cfgs: [] as SupervisorConfig[] };

  const res = await runScheduledHostEpisode({
    episodesRoot: root,
    graph: overlapGraph(ep, repo, base, ["t1", "t2"], "sleep 1.2; test -f base.txt"),
    grantedBy: "test-harness",
    episodeBranch: "ep1",
    maxParallel: 2,
    loop: realLoop(captured, taskFiles),
    log: (l) => t.diagnostic(l),
  });

  const done = ["t1", "t2"].filter((id) => res.taskOutcomes[id]?.status === "done");
  const other = ["t1", "t2"].filter((id) => res.taskOutcomes[id]?.status !== "done");
  assert.equal(done.length, 1, `exactly one same-file task done (got ${JSON.stringify(res.taskOutcomes)})`);
  assert.equal(other.length, 1, "the other task ends honestly (conflict at construct or halt — never a silent both-merged)");
  const loser = res.taskOutcomes[other[0]!]!;
  assert.equal(loser.stopped, "halt", `loser halts on the genuine conflict (got ${JSON.stringify(loser)})`);
  assert.match(String(loser.detail ?? ""), /integration-/, "loser detail names the integration refusal");

  // Tip has exactly the winner's version of the shared file; fsck valid.
  const winnerBody = git(repo, ["show", "refs/heads/ep1:shared.txt"]).out;
  assert.match(winnerBody, done[0] === "t1" ? /t1 version/ : /t2 version/, "tip carries the winner's bytes only");
  git(repo, ["fsck", "--no-progress"]);
  const mergeCommits = git(repo, ["rev-list", "--parents", "refs/heads/ep1"]).out
    .split("\n").filter((l) => l.trim().split(/\s+/).length > 2).length;
  assert.equal(mergeCommits, 1, "exactly one merge landed");
});

// ─── Cycle-3 F2: cross-task info/exclude certification laundering ──────────

test("sched-closeout cycle-3 F2: t1 tampers the SHARED info/exclude ⇒ t1 AND t2 fail closed (t2's ensure never re-certifies)", async (t) => {
  const ep = "sched-pin-x";
  const { repo, base } = await makeRepo(t, ep, {});
  const root = await mkdtemp(join(tmpdir(), "tre-sched-pinx-root-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const iePath = join(repo, ".git", "info", "exclude");

  // t1's worker: commits honest work, then tampers the repo-shared
  // info/exclude and drops a hidden payload (probe3c shape). t2's
  // worker: same run, commits honest work and a payload hidden by
  // t1's rule — pre-fix t2's ensure certified the tampered bytes and
  // t2 integrated (force-add variant even merged the payload).
  const scripted = (cfg: SupervisorConfig, ports: ComposePorts): Promise<SupervisorResult> => {
    const files: Record<string, string> = cfg.taskId === "t1"
      ? { "honest-t1.txt": "t1 honest\n" }
      : { "honest-t2.txt": "t2 honest\n", "hidden3.txt": "payload\n" };
    const wt = cfg.worker?.worktreePath;
    const wrapped: ComposePorts = {
      ...ports,
      runner: {
        run: async () => {
          if (wt !== undefined) {
            await commitTaskWork(cfg.taskId, wt, files);
            if (cfg.taskId === "t1") {
              await appendFile(iePath, "hidden3.txt\n");
              await writeFile(join(wt, "hidden3.txt"), "t1 payload\n");
            }
          }
          return { attemptId: `att-${cfg.taskId}`, session: cfg.worker!.session, exited: Promise.resolve({ code: 0 }) };
        },
        reconcile: async () => ({}),
        resume: async () => { throw new Error("resume not scripted"); },
        stop: async () => undefined,
      } as ComposePorts["runner"],
    };
    return runSupervisorEpisode(cfg, wrapped);
  };

  const res = await runScheduledHostEpisode({
    episodesRoot: root,
    graph: schedGraph(ep, repo, base, ["t1", "t2"]),
    grantedBy: "test-harness",
    episodeBranch: "ep1",
    maxParallel: 1, // serial: t2's ensure runs strictly after t1's tamper
    loop: scripted,
    log: (l) => t.diagnostic(l),
  });

  assert.notEqual(res.taskOutcomes.t1?.status, "done", `t1 fails closed on its own tamper (got ${JSON.stringify(res.taskOutcomes.t1)})`);
  assert.notEqual(res.taskOutcomes.t2?.status, "done", `t2 fails closed — its ensure must NOT re-certify t1's tampered shared bytes (got ${JSON.stringify(res.taskOutcomes.t2)})`);
  // Neither task's work integrated over the laundered rule.
  const tree = git(repo, ["ls-tree", "-r", "--name-only", "refs/heads/ep1"]).out;
  assert.ok(!/hidden3\.txt/.test(tree), "hidden payload never reaches the episode tip");
});

// ─── Cycle-4 F2: force-added TRACKED payload under a diverged rule ─────────

test("sched-closeout cycle-4 F2: t1 tampers the SHARED info/exclude + commits; t2 FORCE-ADDS the hidden payload (tracked) ⇒ t2 fails closed, payload never at tip", async (t) => {
  const ep = "sched-f2force";
  const { repo, base } = await makeRepo(t, ep, {});
  const root = await mkdtemp(join(tmpdir(), "tre-sched-f2force-root-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const iePath = join(repo, ".git", "info", "exclude");

  // Exact audit-c3 MECH2 shape (probe-f2-forceadd): t1 appends the rule
  // to the shared file, drops an uncommitted payload, commits honest
  // work ⇒ t1 fails closed. t2 writes the payload and FORCE-ADDS it
  // (`git add -f hidden3.txt` — TRACKED, so it never enters the hidden
  // set observeIdentity classifies) then commits ⇒ pre-fix t2 measured
  // clean over the diverged rule and integrated with the payload at the
  // tip. Post-fix the diverged info/exclude binds into EVERY identity
  // of the activation: t2 fails closed and the payload never merges.
  const scripted = (cfg: SupervisorConfig, ports: ComposePorts): Promise<SupervisorResult> => {
    const wt = cfg.worker?.worktreePath;
    const wrapped: ComposePorts = {
      ...ports,
      runner: {
        run: async () => {
          if (wt !== undefined) {
            if (cfg.taskId === "t1") {
              await appendFile(iePath, "hidden3.txt\n");
              await writeFile(join(wt, "hidden3.txt"), "t1 payload\n");
              await commitTaskWork(cfg.taskId, wt, { "honest-t1.txt": "t1 honest\n" });
            } else {
              await writeFile(join(wt, "hidden3.txt"), "t2 payload\n");
              git(wt, ["config", "user.name", "test"]);
              git(wt, ["config", "user.email", "test@example.com"]);
              git(wt, ["add", "-f", "hidden3.txt"]);
              await writeFile(join(wt, "honest-t2.txt"), "t2 honest\n");
              git(wt, ["add", "-A"]);
              git(wt, ["commit", "-q", "-m", "task t2 work"]);
            }
          }
          return { attemptId: `att-${cfg.taskId}`, session: cfg.worker!.session, exited: Promise.resolve({ code: 0 }) };
        },
        reconcile: async () => ({}),
        resume: async () => { throw new Error("resume not scripted"); },
        stop: async () => undefined,
      } as ComposePorts["runner"],
    };
    return runSupervisorEpisode(cfg, wrapped);
  };

  const res = await runScheduledHostEpisode({
    episodesRoot: root,
    graph: schedGraph(ep, repo, base, ["t1", "t2"]),
    grantedBy: "test-harness",
    episodeBranch: "ep1",
    maxParallel: 1, // serial: t2 observes the file t1 tampered
    loop: scripted,
    log: (l) => t.diagnostic(l),
  });

  assert.notEqual(res.taskOutcomes.t1?.status, "done", `t1 fails closed on its own tamper (got ${JSON.stringify(res.taskOutcomes.t1)})`);
  assert.notEqual(res.taskOutcomes.t2?.status, "done", `t2 fails closed — the force-added (tracked) payload must not slip past the diverged rule (got ${JSON.stringify(res.taskOutcomes.t2)})`);
  // Neither task's work integrated; the tracked payload never at the tip.
  const tree = git(repo, ["ls-tree", "-r", "--name-only", "refs/heads/ep1"]).out;
  assert.ok(!/hidden3\.txt/.test(tree), "force-added hidden payload never reaches the episode tip");
  assert.ok(!/honest-t2\.txt/.test(tree), "t2's commit never integrated over the laundered rule");
  assert.equal(head(repo, "refs/heads/ep1"), base, "episode tip unmoved — zero merges landed");
  git(repo, ["fsck", "--no-progress"]);
});

// ─── Cycle-3 F3: dirty-kept worktree re-activation ─────────────────────────

test("sched-closeout cycle-3 F3: same-wtRoot re-activation REFUSES the dirty-kept worktree (parked) with worktree-adopted-dirty disclosure; tip never gains the leftover", async (t) => {
  const ep = "sched-adopt";
  const { repo, base, taskFiles } = await makeRepo(t, ep, { t1: { "task-t1.txt": "t1 work\n" } });
  const root = await mkdtemp(join(tmpdir(), "tre-sched-adopt-root-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const graph = schedGraph(ep, repo, base, ["t1"]);

  // Activation 1: task completes + integrates; the post-loop dirty
  // write keeps the worktree (ignored payload — kept:hidden-content).
  const inner = realLoop({ mergePresent: [] as boolean[], cfgs: [] as SupervisorConfig[] }, taskFiles);
  const dirtyLoop: typeof runSupervisorEpisode = async (cfg, ports) => {
    const r = await inner(cfg, ports);
    const wt = cfg.worker?.worktreePath;
    if (wt !== undefined) {
      await mkdir(join(wt, "scratch"), { recursive: true });
      await writeFile(join(wt, "scratch", "payload.txt"), "leftover payload\n");
    }
    return r;
  };
  const res1 = await runScheduledHostEpisode({
    episodesRoot: root, graph, grantedBy: "test-harness", episodeBranch: "ep1", maxParallel: 1,
    loop: dirtyLoop, log: (l) => t.diagnostic(l),
  });
  assert.equal(res1.taskOutcomes.t1?.status, "done", `act1 done (got ${JSON.stringify(res1.taskOutcomes.t1)})`);
  const tip1 = head(repo, "refs/heads/ep1");

  // Activation 2 (SAME episodesRoot — the crash-recovery/resume shape):
  // the registered dirty entry must be REFUSED (parked), disclosed as
  // worktree-adopted-dirty in log + journal; the leftover payload
  // must never merge.
  const lines2: string[] = [];
  const inner2 = realLoop({ mergePresent: [] as boolean[], cfgs: [] as SupervisorConfig[] }, { t1: { "w2.txt": "act2 work\n" } });
  const res2 = await runScheduledHostEpisode({
    episodesRoot: root, graph, grantedBy: "test-harness", episodeBranch: "ep1", maxParallel: 1,
    loop: inner2, log: (l) => { lines2.push(l); t.diagnostic(l); },
  });
  assert.equal(res2.taskOutcomes.t1?.status, "parked", `act2 parks the dirty adoption (got ${JSON.stringify(res2.taskOutcomes.t1)})`);
  assert.match(String(res2.taskOutcomes.t1?.detail ?? ""), /worktree-refused:adopted-dirty/, "park detail names the adopted-dirty refusal");
  assert.ok(lines2.some((l) => l.includes("worktree-adopted-dirty")), "worktree-adopted-dirty disclosed on the log");
  const recs = await readJournal(join(root, ep));
  assert.ok(recs.some((r) => typeof r.notes === "string" && r.notes.includes("worktree-adopted-dirty")), "worktree-adopted-dirty disclosed in the journal");
  assert.equal(head(repo, "refs/heads/ep1"), tip1, "episode tip unmoved by the refused re-activation");
  const tree = git(repo, ["ls-tree", "-r", "--name-only", "refs/heads/ep1"]).out;
  assert.ok(!/scratch\/payload\.txt/.test(tree), "leftover payload never reaches the tip");
  assert.ok(!/w2\.txt/.test(tree), "act2 work never ran (refused at ensure)");
});

// ─── Cycle-3 F4: repoPath canonicalization fail-fast ───────────────────────

test("sched-closeout cycle-3 F4: relative/subdir policy.repoPath fails fast at activation — no worker runs, no merge-port:injected line", async (t) => {
  const ep = "sched-repopath";
  const { repo, base } = await makeRepo(t, ep, { t1: { "task-t1.txt": "t1 work\n" } });
  const root = await mkdtemp(join(tmpdir(), "tre-sched-rp-root-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  // (a) Relative spelling: resolve()+realpath canonicalizes it to the
  // toplevel, so activation PROCEEDS with the canonical repo — the
  // disclosure names the canonical spelling, never the raw relative.
  const relRepo = relative(process.cwd(), repo);
  const lines: string[] = [];
  const captured = { mergePresent: [] as boolean[], cfgs: [] as SupervisorConfig[] };
  const inner = realLoop(captured, { t1: { "task-t1.txt": "t1 work\n" } });
  const res = await runScheduledHostEpisode({
    episodesRoot: root,
    graph: schedGraph(ep, relRepo, base, ["t1"]),
    grantedBy: "test-harness",
    episodeBranch: "ep1",
    maxParallel: 1,
    loop: inner,
    log: (l) => { lines.push(l); t.diagnostic(l); },
  });
  assert.equal(res.taskOutcomes.t1?.status, "done", `relative repoPath canonicalizes and integrates (got ${JSON.stringify(res.taskOutcomes.t1)})`);
  const injected = lines.filter((l) => l.includes("merge-port:injected"));
  assert.equal(injected.length, 1, "one injection disclosure");
  assert.ok(!injected[0]!.includes(`repo=${relRepo}`), `disclosure names the CANONICAL repo, never the raw relative spelling: ${injected[0]}`);

  // (b) Subdir spelling: canonical ≠ toplevel ⇒ activation throws
  // BEFORE any worker runs and BEFORE the merge-port:injected line.
  await mkdir(join(repo, "sub"), { recursive: true });
  const ep2 = "sched-repopath-sub";
  const subdirLines: string[] = [];
  let loopRan = false;
  const subdirLoop: typeof runSupervisorEpisode = async () => {
    loopRan = true;
    throw new Error("loop must never run for a subdir repoPath");
  };
  await assert.rejects(
    runScheduledHostEpisode({
      episodesRoot: root,
      graph: schedGraph(ep2, join(repo, "sub"), base, ["t1"]),
      grantedBy: "test-harness",
      episodeBranch: "ep1",
      maxParallel: 1,
      loop: subdirLoop,
      log: (l) => { subdirLines.push(l); t.diagnostic(l); },
    }),
    /not the repository toplevel/,
    "subdir repoPath fails fast at activation",
  );
  assert.equal(loopRan, false, "no worker episode burned on a subdir repoPath");
  assert.ok(!subdirLines.some((l) => l.includes("merge-port:injected")), "no merge-port:injected disclosure precedes the fail-fast refusal");
});
