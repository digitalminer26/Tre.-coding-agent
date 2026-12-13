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
import { mkdtemp, rm, writeFile, mkdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
