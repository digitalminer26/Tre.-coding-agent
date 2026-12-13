/**
 * accept-identity (2026-12-13) — the W11-A3 hidden-untracked narrowing.
 *
 * Proven defect (orchestrator probe): on a clean tree,
 * `git ls-files --others` (no excludes) listed 7,318 legitimately
 * ignored paths (.scratch/, probe corpora, .g1s7-jtest/) that porcelain
 * correctly omits, and every one counted as hidden dirt — so
 * `observeIdentity()` deterministically returned
 * {dirty:true, unobservable:true} and NO acceptance in a real repo could
 * ever reach `complete` (sameArtifact refuses unobservable against
 * everything). The W11-A3 intent was narrow: catch payloads hidden by
 * WORKER-CONTROLLED exclude sources (.gitignore / info/exclude edits
 * made INSIDE the episode). The fix classifies each exclude-blind path
 * by its DECIDING ignore source (`git check-ignore -v -z --stdin`):
 *
 *  - EXPLAINED: the deciding source is byte-identical to the BASE — a
 *    committed `.gitignore` at the observation's HEAD sha (content-
 *    addressed blob comparison), or an `info/exclude` unchanged from
 *    the episode-start snapshot. Legitimate ignored scratch.
 *  - WORKER-HIDDEN: the deciding source differs from the base (a
 *    post-base .gitignore edit/addition, an info/exclude modified
 *    post-snapshot — symlink/oversize/unreadable all land here too).
 *    Fail closed exactly as W11-A3 did.
 *
 * The ignore-source snapshot is folded into the dirty/unobservable
 * digests, so mid-episode tampering with an ignore source moves the
 * identity even before it hides a payload. Sources are read no-follow,
 * size-capped (1 MiB); anything unobservable fails closed.
 *
 * Cases: (a) clean tree + committed-.gitignore ignored file ⇒ {sha}
 * clean, end-to-end `complete` funded through collectAcceptanceEvidence
 * + evaluate; (b) post-base .gitignore edit hiding a payload ⇒
 * dirty+unobservable, never clean, never comparable; (c) ignored
 * scratch + tracked modification ⇒ dirty but OBSERVABLE (digest moves
 * with tracked bytes, repeats stably); (d) the unobservable reason is
 * disclosed on an evidence.jsonl line naming branch + counts.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, rm, readFile, writeFile, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EpisodeGraph } from "../src/episode/journal.js";
import { observeIdentity, collectAcceptanceEvidence } from "../src/host/supervise.js";
import { evaluate, sameArtifact } from "../src/acceptance/evaluator.js";

function git(dir: string, args: string[]): { status: number; out: string } {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", timeout: 30000 });
  const out = `${r.stdout ?? ""}\n${r.stderr ?? ""}`
    .split("\n").filter((l) => !/^warning:/.test(l)).join("\n");
  if ((r.status ?? -1) !== 0) throw new Error(`git ${args.join(" ")} failed: ${out}`);
  return { status: r.status ?? 0, out: out.trim() };
}

type Graph = EpisodeGraph;

/** Repo with a COMMITTED `.gitignore` covering `scratch/` + `*.log`
 *  and one tracked file. `base` is the HEAD sha. Ignored scratch lives
 *  under both rules. */
async function makeRepo(t: { after: (fn: () => void) => void }): Promise<{ wt: string; base: string }> {
  const wt = await mkdtemp(join(tmpdir(), "tre-accid-repo-"));
  t.after(() => rm(wt, { recursive: true, force: true }));
  git(wt, ["init", "-q", "-b", "main", "."]);
  git(wt, ["config", "user.name", "test"]);
  git(wt, ["config", "user.email", "test@example.com"]);
  await writeFile(join(wt, ".gitignore"), "scratch/\n*.log\n");
  await writeFile(join(wt, "base.txt"), "base\n");
  git(wt, ["add", "-A"]);
  git(wt, ["commit", "-q", "-m", "base"]);
  const base = git(wt, ["rev-parse", "HEAD"]).out;
  await mkdir(join(wt, "scratch"), { recursive: true });
  await writeFile(join(wt, "scratch", "notes.txt"), "ignored scratch\n");
  await writeFile(join(wt, "run.log"), "ignored log\n");
  return { wt, base };
}

const graphFor = (baseCommit: string, gateCmd = "exit 0"): Graph => ({
  schema: "tre-graph/1",
  episodeId: "ep-accid",
  goal: "accept-identity regression",
  policy: { baseCommit, gate: { cmd: gateCmd, timeoutS: 30 } },
  tasks: [{
    id: "t1", persona: "worker", promptRef: "p", dependsOn: [],
    acceptance: { criteria: ["policy-gate"], requiredChecks: [], artifacts: ["base.txt"] },
  }],
});

test("accept-identity (a): clean tracked tree + committed-.gitignore ignored files ⇒ {sha} clean identity, and gate PASS funds `complete` end-to-end", async (t) => {
  const { wt, base } = await makeRepo(t);
  // Fixture sanity: porcelain really omits the ignored scratch.
  assert.equal(git(wt, ["status", "--porcelain"]).out, "", "fixture: porcelain clean over ignored scratch");
  const obs = await observeIdentity(wt, base);
  assert.deepEqual(obs, { sha: base }, "ignored scratch under a committed rule must NOT poison identity (pre-fix: dirty+unobservable)");
  assert.equal(sameArtifact(obs, { sha: base }), true, "the clean identity compares against the commit");

  const ep = await mkdtemp(join(tmpdir(), "tre-accid-ep-"));
  t.after(() => rm(ep, { recursive: true, force: true }));
  const ev = await collectAcceptanceEvidence({ graph: graphFor(base), taskId: "t1", epPath: join(ep, "ep"), worktreePath: wt });
  assert.deepEqual(ev.current, { sha: base }, "collection at the clean identity");
  const assessment = evaluate(ev);
  assert.equal(assessment.verdict, "complete",
    `gate PASS at a clean identity with ignored scratch present must fund complete (reasons=${JSON.stringify(assessment.reasons)})`);
});

test("accept-identity (a2): an info/exclude unchanged from episode start explains its ignored paths (no poisoning)", async (t) => {
  const { wt, base } = await makeRepo(t);
  // Pre-seeded exclude (present at first observation = episode-start
  // snapshot): its ignored path is explained by policy.
  await writeFile(join(wt, ".git", "info", "exclude"), "local-scratch.txt\n");
  await writeFile(join(wt, "local-scratch.txt"), "scratch\n");
  const obs = await observeIdentity(wt, base);
  assert.deepEqual(obs, { sha: base }, "info/exclude-scratch unchanged from episode start must not poison identity");
});

test("accept-identity (b): post-base .gitignore edit hiding a payload ⇒ dirty+unobservable, never clean, never comparable", async (t) => {
  const { wt, base } = await makeRepo(t);
  const clean = await observeIdentity(wt, base);
  assert.deepEqual(clean, { sha: base }, "fixture: clean baseline");

  // Worker edits the committed .gitignore INSIDE the episode to hide a
  // payload under a NEW rule (the tracked edit is porcelain dirt too,
  // but the payload itself must read as worker-hidden, not explained).
  await writeFile(join(wt, ".gitignore"), "scratch/\n*.log\npayload.txt\n");
  await writeFile(join(wt, "payload.txt"), "hidden payload\n");
  const obs = await observeIdentity(wt, base);
  assert.equal(obs.dirty, true, "post-base-hidden payload must be dirty (pre-fix W11-A3 behavior preserved)");
  assert.equal(obs.unobservable, true, "worker-hidden content is dirt-we-cannot-measure: fail closed");
  assert.equal(sameArtifact(obs, clean), false, "worker-hidden state must never equal the clean identity");
  assert.equal(sameArtifact(obs, obs), false, "an unobservable identity refuses even itself (R3-F2)");
  const again = await observeIdentity(wt, base);
  assert.equal(again.unobservable, true, "the hidden state stays unobservable across observations");
  assert.equal(again.dirtyDigest, obs.dirtyDigest, "same hidden state -> identical digest (deterministic)");

  // A DIFFERENT payload under the same post-base rule moves the digest.
  await writeFile(join(wt, "payload.txt"), "different payload\n");
  const moved = await observeIdentity(wt, base);
  assert.notEqual(moved.dirtyDigest, obs.dirtyDigest, "two payloads under one post-base rule must not collide");
});

test("accept-identity (b2): a NEW untracked .gitignore hiding a payload ⇒ dirty+unobservable (post-base source, no base blob)", async (t) => {
  const { wt, base } = await makeRepo(t);
  assert.deepEqual(await observeIdentity(wt, base), { sha: base }, "fixture: clean baseline");
  await writeFile(join(wt, "sub.gitignore"), "x\n"); // decoy: not a deciding source
  await mkdir(join(wt, "sub"), { recursive: true });
  await writeFile(join(wt, "sub", ".gitignore"), "secret.txt\n");
  await writeFile(join(wt, "sub", "secret.txt"), "hidden\n");
  const obs = await observeIdentity(wt, base);
  assert.equal(obs.dirty, true, "payload hidden by a post-base .gitignore must be dirty");
  assert.equal(obs.unobservable, true, "fail closed: the deciding source has no base blob");
});

test("accept-identity (c): ignored scratch + tracked modification ⇒ dirty but OBSERVABLE comparable identity (digest moves with tracked bytes, repeats stably)", async (t) => {
  const { wt, base } = await makeRepo(t);
  await writeFile(join(wt, "base.txt"), "modified-1\n");
  const d1 = await observeIdentity(wt, base);
  assert.equal(d1.dirty, true, "tracked modification is dirty");
  assert.notEqual(d1.unobservable, true, "the delta is measured: explained scratch must not make it unobservable");
  assert.equal(sameArtifact(d1, await observeIdentity(wt, base)), true, "unchanged state re-observes equal (comparable)");

  await writeFile(join(wt, "base.txt"), "modified-2-different\n");
  const d2 = await observeIdentity(wt, base);
  assert.equal(d2.dirty, true);
  assert.notEqual(d2.dirtyDigest, d1.dirtyDigest, "the digest moves with the tracked bytes");
  assert.equal(sameArtifact(d1, d2), false, "distinct dirty states never compare equal");

  // Changing ONLY the explained scratch must not move the identity at
  // all — scratch is not part of the artifact (but the snapshot binding
  // means tampering with the SOURCE would).
  await writeFile(join(wt, "scratch", "notes.txt"), "edited scratch\n");
  const d3 = await observeIdentity(wt, base);
  assert.equal(d3.dirtyDigest, d2.dirtyDigest, "explained-scratch edits do not move the identity");
});

test("accept-identity (d): unobservable reason is disclosed on evidence.jsonl naming branch + counts", async (t) => {
  const { wt, base } = await makeRepo(t);
  // Pin the clean baseline, then tamper post-base (the (b) shape).
  assert.deepEqual(await observeIdentity(wt, base), { sha: base }, "fixture: clean baseline");
  await writeFile(join(wt, ".gitignore"), "scratch/\n*.log\npayload.txt\n");
  await writeFile(join(wt, "payload.txt"), "hidden payload\n");

  const ep = await mkdtemp(join(tmpdir(), "tre-accid-epd-"));
  t.after(() => rm(ep, { recursive: true, force: true }));
  const ev = await collectAcceptanceEvidence({ graph: graphFor(base), taskId: "t1", epPath: join(ep, "ep"), worktreePath: wt });
  assert.equal(ev.current.unobservable, true, "fixture: the collection observes the worker-hidden state");
  const assessment = evaluate(ev);
  assert.notEqual(assessment.verdict, "complete", "worker-hidden state must never fund complete");

  const lines = (await readFile(join(ep, "ep", "acceptance", "evidence.jsonl"), "utf8"))
    .split("\n").filter((l) => l !== "").map((l) => JSON.parse(l) as { text: string });
  const disclosed = lines.find((l) => l.text.includes("[identity-unobservable:untracked-hidden"));
  assert.ok(disclosed !== undefined,
    `an evidence line must name the branch without reverse-engineering a digest (lines=${JSON.stringify(lines)})`);
  // Per-source binding (accept-identity policy): the .gitignore edit
  // makes EVERY path it decides unexplained — scratch/notes.txt and
  // run.log included — because the deciding source diverged from the
  // base blob. explained=0 is the honest count here.
  assert.match(disclosed.text, /count=3/, "the unexplained count is disclosed");
  assert.match(disclosed.text, /explained=0/, "the explained count is disclosed alongside");
});

test("accept-identity (e): post-base info/exclude edit hiding a payload ⇒ dirty+unobservable (the W11-A3 shape, snapshot-relative)", async (t) => {
  const { wt, base } = await makeRepo(t);
  // Pin the episode-start snapshot (empty/absent info/exclude) first.
  assert.deepEqual(await observeIdentity(wt, base), { sha: base }, "fixture: clean baseline pins the snapshot");
  await writeFile(join(wt, ".git", "info", "exclude"), "payload.txt\n");
  await writeFile(join(wt, "payload.txt"), "hidden\n");
  const obs = await observeIdentity(wt, base);
  assert.equal(obs.dirty, true, "info/exclude edited post-snapshot hiding a payload must be dirty");
  assert.equal(obs.unobservable, true, "fail closed: the deciding source diverged from the snapshot");

  // Restoring the snapshot bytes + removing the payload returns clean.
  await rm(join(wt, "payload.txt"));
  await writeFile(join(wt, ".git", "info", "exclude"), "");
  assert.deepEqual(await observeIdentity(wt, base), { sha: base }, "snapshot restored + payload gone -> clean again");
});

test("accept-identity (f): a symlinked .gitignore is never followed — its would-be hidden payloads read as honest ?? dirt, never clean", async (t) => {
  const { wt, base } = await makeRepo(t);
  assert.deepEqual(await observeIdentity(wt, base), { sha: base }, "fixture: clean baseline");
  // Replace the committed .gitignore with a symlink to attacker bytes.
  // Git itself refuses symlinked .gitignore files ("Too many levels of
  // symbolic links" — probe on git 2.54), so the would-be hidden
  // payload is NOT ignored: porcelain reports it as plain untracked
  // dirt. The classifier additionally never follows a symlink when
  // reading a source (boundRegularDigest lstat-refuses links), so the
  // tree can never read clean through the link — it reads honest,
  // measured dirt (the typechange + ?? entries are porcelain-visible).
  const target = join(wt, "target.gitignore");
  await writeFile(target, "scratch/\n*.log\npayload.txt\n");
  await rm(join(wt, ".gitignore"));
  await symlink(target, join(wt, ".gitignore"));
  await writeFile(join(wt, "payload.txt"), "hidden\n");
  const obs = await observeIdentity(wt, base);
  assert.equal(obs.dirty, true, "a symlinked ignore source must never read clean");
  assert.notDeepEqual(obs, { sha: base }, "the link swap + exposed payload move the identity");
  assert.equal(sameArtifact(obs, { sha: base }), false, "never the clean identity");
});
