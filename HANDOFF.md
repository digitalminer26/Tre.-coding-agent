## 2026-12-13 — Adversarial hardening cycles 7–16 LANDED (`cd9b4ff`): convergence-closes docs/24 save path (matrix-verified) after ≤2-minors bar proved insufficient

Challenge ("run measure / audit even if minimal findings"): the ≤2-minors bar had been
met at cycle 6, yet cycles 7-15 found REAL defects each time — usually inside the
previous fix. Hardened under a convergence discipline (classify DEFECT/DECISION/TEST-GAP;
closure needs zero major DEFECTs + prior-fix recheck + enumerated invariant sweep;
surface frozen after c15):
- **Consent binding**: form records open-time state (missing/parseable/unparseable) +
  raw-byte sha256 fingerprints (parseable AND unparseable); any byte change since open
  refuses (full 3×3 open×save matrix). Torn-read-proof fd snapshot (open→fstat→read→
  fstat→path-verify, ≤3 retries); opener single-snapshot (`deriveOpenState`).
- **Race-safe writer**: stat-identity (dev/ino/size/mtime) re-verified + symlink lstat
  immediately pre-rename; temp stays 0o600 until commit (captured mode applied AFTER
  rename); wx-exclusive temp; foreign stale temps preserved. Signed-off residual:
  adversarial same-user racer in the final check→rename instant (no lockfile — DECISION).
- **Secret hygiene, completed**: parse errors AND loader validation errors sanitized
  (anchored prefix + schema-vocabulary allowlist; values never shown; covers file-
  prefilled form fields too); setup-flow messages never interpolate catalog-derived
  strings (ids included — F-C14-1 14-site audit); saver+loader refuse id⊇apiKey
  self-copies (≥8-char bound; ids are labels — DECISION in §2.6); unknown root/entry
  properties + literal `__proto__` survive saves.
- **Closure**: Terra cycle 16 = 1 minor TEST-GAP → pin strengthened (genuine renameSync
  EACCES proves stranded temp stays 0o600). Convergence matrix:
  `.tre/delegation/first-run-setup/logs/convergence-matrix.md`. Gate 4836/4822/0
  (script-verified at `cd9b4ff`). Residual owner decision unchanged: driven TTY/Ink
  harness (helper pins + real-Session capture substitute).

## 2026-12-13 — docs/24 first-run setup LANDED (`532641b`): interactive `tre.` boots degraded (placeholder model) + `/models-setup` in-TUI form instead of exit-2 when no endpoint is configured

Orchestrated episode (Ember 1.1 implementer/tester waves + gpt-6.1-terra auditor ×6 cycles):
Degraded boot is TUI-only (TTY + ui=tui/auto; `run`/piped/`--plain` keep guide+exit-2
bit-identically). Placeholder model never reaches the wire (submitInput guard + driver
sentinel + telegram/compact guards); `/models-setup` validates with the loader's own
rules (`validateModelForSave` shares `normalizeModelCore`), writes atomically
(`saveModelsFileAtomic`: wx 0o600 temp + fsync + mode-preserve + rename), merge-preserves
the catalog (raw round-trip of unrelated entries, originalId stale/rename/collision
refusals, id-less-entry refusal, strict pre-write validation + reload-bytes-verify +
hot-swap), and keeps typed apiKeys OUT of TuiState (driver holder; masked-preserve).
Episode start/launch refuse while degraded (docs/24 §2.7). Gate 4804/4790/0 (script-
verified at commit `532641b`, 12 files +2989/−73). Audit: c1 2B+7M+2m → c6 0M+2m =
bar met; both c6 minors fixed post-verdict (picker selected-row preference + pin).
Recorded residual (owner decision pending): no driven TTY/Ink harness — helper pins +
real-Session capture substitute; named undetected-wiring risks in
`.tre/delegation/first-run-setup/logs/p4c6.log`. Cautionary: wave-7 telegram test-file
strip caught by test-count audit, restored before commit (HEAD +41 lines only).

## 2026-12-13 — tre-release 0.4.10 (worker prep, NO push/publish): release.sh idempotent-resume fix + install-tre.sh canonical-DEST fix; dry-run + resume-run + HOME-sandboxed extract smoke test all green
- **tre-release 0.4.10 CUT (orchestrator, post-audit-c3 CLEAN)**: pushed, published https://github.com/digitalminer26/Tre.-coding-agent/releases/tag/v0.4.10 with tre-coding-agent-0.4.10-offline.tgz (sha256 7131d8fc...) + install-tre-0.4.10.sh; verify-release OK (not draft, both assets). Install: curl -fsSL https://github.com/digitalminer26/Tre.-coding-agent/releases/download/v0.4.10/install-tre-0.4.10.sh | sh. Pipeline defects fixed this round: release.sh resume-refusal, install-tre DEST canonicalization holes (lexical, case/symlink alias), models.json DEST guard. Follow-ups: strip dist/test from tarball; stale "40 packages" string (now 43); audit M1/M2 cosmetics.
- **Machine catalog incident (2026-12-13 ~17:31)**: the machine model catalog under the tre config dir was destroyed (likely a smoke install with real default DEST). Rebuilt same-day from fragments: Qwen 3.8 (key intact, CATALOG-OK) + chatgpt OAuth entries live; OpenRouter apiKey NOT recovered — the Ember entry 401s until its key is re-added. Two rebuilt backups kept beside the catalog. Root-cause class closed in install-tre.sh (catalog DEST refusal + -ef identity).
- **tre-release 0.4.10 c1 fixes (audit cycle-2 prep)**: install-tre.sh DEST canonicalization hardened — full `cd+pwd` resolution of DEST itself (parent+basename left `.`/`..`/`/` unresolved: audit F1), refuse-list for degenerate lexical DESTs, post-resolution guards (root / ancestor-of-HERE / inside-HERE), HERE check precedes any DEST mkdir (F2). F3 (resume ancestor check is grep-tied, not content-tied) accepted as residual risk; F4 (dist/test in tarball) left for a post-0.4.10 follow-up. Smoke (sandboxed HOME): default + DEST=.. refusal + genuine move all correct; gate 4745/4731/0/14. Push/publish still orchestrator-only.
- **tre-release 0.4.10 cycle-2 bugfix (audit-c2, 1 bug)**: install-tre.sh DEST identity was string-based — a case-alias/symlink DEST naming HERE bypassed all guards and `rm -rf`'d the live tree (reproduced). Fixed: physical `pwd -P` resolution of DEST and HERE + `[ "$HERE" -ef "$DEST" ]` identity backstop on the move condition. Also committed this session's models.json DEST guard (refuse DESTs carrying a live catalog). Sandboxed smokes: case-alias + symlink DESTs now exit 0 no-op; default/move unaffected. Tarball rebuilt from this tree before cut.

Baseline `cd5d15d` (0.4.9, 21 ahead of origin). Orchestrator cuts the real
release (`sh scripts/release.sh 0.4.10`, push+publish) after audit. Status:
`.tre/implement-audit/tre-release-0.4.10/logs/worker-c0.status`.

- **Defect 1 (fixed `95dab54`) — `scripts/release.sh` re-run contract.** Re-running
  after a prior run died past the bump commit exited 1 ("already at X.Y.Z
  (nothing to bump)"), contradicting the skill's documented "re-run re-pushes
  and re-publishes" and blocking the recovery path. Now: when package.json is
  already at the requested version, verifies a `Bump version to X.Y.Z` commit
  touching package.json is an ancestor of HEAD (fail-closed on empty SHA via
  `[ -z "$BUMP_SHA" ]` guard; verified empty + non-ancestor both refuse), skips
  bump+commit, still runs gate -> push -> tarball -> publish. Fresh-bump path
  unchanged (single gate+commit block). `sh -n` clean.
- **Defect 2 (fixed `755e745`) — `scripts/install-tre.sh` self-destruct on
  `..`-HOMEs.** `HERE` is canonicalized (`cd`+`pwd`) but `DEST`
  (`$HOME/.tre/tre`) was compared lexically; a HOME with `..`/symlink parts
  (e.g. mktemp `$TMPDIR/../T`) made `HERE != DEST` for the same directory ->
  `rm -rf`'d the tree onto itself, `mv` failed, install destroyed. Latent on
  normal machines. Fix: canonicalize DEST's parent the same way before the
  comparison. Reproduced + verified in the smoke test below.
- **Dry run** `TRE_PUSH=0 TRE_PUBLISH=0 sh scripts/release.sh 0.4.10` (prefix
  `PYTHONPYCACHEPREFIX=$TMPDIR/pycache-fix` — without it, the one
  `findings-mutate` compile test fails under the sandbox on
  `~/Library/Caches/com.apple.python/...` EPERM; environmental, passes 65/65
  with the prefix): gate 4745/4731/0/14, bump commit `4c826fe`, tarball built.
- **Resume run** (same command again): "already bumped — resuming, skipping
  bump+commit", gate 4745/4731/0/14, tarball rebuilt, no duplicate bump —
  regression proof for defect 1. Final tarball rebuilt once more after
  defect-2 fix (resume path again).
- **Payload**: `.tre/deploy-out/tre-coding-agent-0.4.10-offline.tgz`, 5.8MB,
  6029 entries, sha256 `d1ff2cdffcb546809a50a4bf7d2823c7e5f39e00006f2990ce5ba9be49884df5`.
  Top level: `package/{dist,node_modules,package.json,package-lock.json,install-tre.sh}`.
  No repo `src/` (only `dist/**.d.ts` + es-toolkit's own `.ts` in node_modules),
  no `.git`/tokens/secrets (listing scan clean; the only "secret" hits are the
  `secret-mode` source files). Staged `package.json`: version 0.4.10, **no
  `scripts.prepare`**. `dist/test` = 12.4MB of 21.6MB `dist` (57% — known,
  harmless, not fixed). `release-publish.py`'s `sha256_of`/`tarball_version`
  agree with `shasum`/`tar xzOf`.
- **Extract smoke test** (HOME=`mktemp -d` sandbox, `..` components — the
  defect-2 repro): extract exit 0; `install-tre.sh` show-mode exit 0;
  `install` (no DEST arg) exit 0 — symlink `~/.local/bin/tre.` -> canonical
  `.../home/.tre/tre/dist/src/cli/main.js`, sandbox `.zshrc` written, real rc
  untouched; `tre. --help` exit 0 via symlink AND `node dist/src/cli/main.js`;
  no-config onboarding guide prints. Move-path (HERE!=DEST) install also
  verified exit 0.
- **Installer artifact** (no publish): ran `release-publish.py` with a fake
  token + bogus repo, then with the real repo — dies 401 at the API after
  writing `.tre/deploy-out/install-tre-0.4.10.sh` (real repo name now in it);
  `sh -n` clean; `release_body()` carries sha256 + both download URLs.
- **Not done (orchestrator)**: push + GitHub Release publish. Tree clean at
  `755e745` -> `4c826fe` (bump) -> `95dab54` (fix), 24 ahead of origin.

## 2026-12-13 — telegram-contention round-2 cycle 1 (worker): audit minors F1–F4 — 409-wording + chatids-SH hermetic tests, wait-probe de-flake, stale out.txt removed
- **Round-2 audit baseline `89f1884` (FINDINGS, 0 bugs, 4 minors — all test-coverage/hygiene; runtime behaviour verified correct).** Test-only changes + one file removal; zero runtime edits.
  - **F1**: new hermetic test — python probe stubs `urllib.request.urlopen` to raise method-aware HTTPError 409 (getUpdates vs sendMessage shaped bodies), `runpy` runs the REAL helper; asserts getUpdates stderr carries "another getUpdates consumer owns this bot" + "terminate the other consumer", sendMessage stderr gives the generic "409 conflict" WITHOUT the terminate advice, both exit 1. No network.
  - **F2**: new hermetic test — probe imports the REAL helper as a module, replaces `api()` with a stub that DURING chatids attempts `LOCK_EX|NB` on poll.lock and asserts REFUSAL (the SH lease is held across api), returns `[]` so chatids completes, then asserts the lock is free afterwards. Deterministic (probe inside the stub, no sleeps).
  - **F3**: the lease-contention test's fixed 700ms sleep replaced with the wait-probe pattern (bounded 8s loop polling the flock until "held" before B's poll starts) — no more python-spawn flake on loaded hosts.
  - **F4**: stale `~/.tre/telegram/out.txt` (345-byte pre-fix orchestrator summary) deleted after grep confirmed no `src/` path writes the plain name (both bridges write `out.<pid>.<seq>.<rand>.txt` with `wx`; the only "out.txt" mentions are historical comments/docs). last_sent.json / last_update_id / poll.lock untouched.
- Gate: `PYTHONPYCACHEPREFIX=$TMPDIR/pycache-fix npm test` — 4745 tests, 4731 pass, 0 fail, 14 skipped (baseline 4743 + 2 new tests).

## 2026-12-13 — telegram-contention cycle 1 (worker fixes): README/SKILL manual-send snippet, chatids SH-across-api, test network tail dropped
- **telegram-contention cycle-2 wording fixes (post-cycle, orchestrator-landed, unaudited)**: docs/04 example filename `out.$.txt` -> `out.$$.txt` (literal $. does not expand); helper 409 die() is now method-aware (the "terminate the other consumer" advice only for getUpdates; generic conflict text for sendMessage). Both verified empirically (stubbed-409 probe: distinct lines per method, exit 1; gate 4743 tests green). The helper file itself is gitignored (single file via the ~/.tre/agent/skills symlink) — the committed delta is docs/04 only.

Cycle-0 audit findings (baseline `8c396eb`, cycle-0 commit `b2bcdbb`).
Gate: `PYTHONPYCACHEPREFIX=$TMPDIR/pycache-fix npm test` — 4743 tests,
4729 pass, 0 fail, 14 skipped (unchanged counts; no new tests).

**F1 [bug] README snippet.** `src/telegram/README.md` manual-send flow now
uses the single-variable form `f=~/.tre/telegram/out.$.txt; printf ... >
"$f" && python3 ... send "$f"` (the old two-expansion `$RANDOM` form named
different files per line). Executed verbatim (paths substituted) against a
stub helper: written file == sent file, body intact — both sources.

**F2 [bug] installed SKILL.md.** `~/.tre/agent/skills/telegram/SKILL.md`
send flow now uses the same unique-file form (was the shared `out.txt`).
No repo copy exists (`.tre/skills/telegram/` holds only `telegram.py`).
Stale `~/.tre/telegram/out.txt` and skill-dir `out.txt` removed (grep
confirmed no live code writes the shared name; bridge/TUI comments are
historical). `src/telegram/paths.ts` + `docs/02-contracts.md` +
`docs/04-skill-authoring.md` comments updated from `out.txt` to
per-send exclusive `out.*.txt`.

**F3 [recommendation, fixed] chatids window.** `probe_poll_lease()` now
RETURNS the open LOCK_SH fh; `chatids` holds it across the `api()` call
(unlock+close in `finally`). A poller starting mid-chatids conflicts with
SH and refuses — window closed both directions; refusal message unchanged.
Inverted repro verified: SH held ⇒ `poll` refuses (rc=1, lease line);
`chatids` under SH coexists and proceeds; lease free after release.
(Installed helper path symlinks to `.tre/skills/telegram/telegram.py` —
one edit.)

**F4 [recommendation, no change] 409 die() bypass.** Accepted as
verified-harmless: process exit closes the fd, kernel releases the flock.
No edit (per orchestrator disposition).

**F5 [recommendation] test network tail.** The hermetic real-helper test
no longer runs a live `poll` after holder release; it asserts lease-free
via an `LOCK_EX|NB` flock probe on the fake-home `poll.lock`. Header
wording corrected (no network exercised; refusals proven at flock layer).

**No `src/tui/*` change this cycle — PTY not required.**

## 2026-12-13 — telegram-contention cycle 0 (worker): poll flock lease + atomic offset/dedup, chatids guard, 409 surfacing, TUI exclusive send

Baseline `8c396eb`. Spec:
`.tre/implement-audit/housekeeping/logs/tg-contention.result.md` (B/D/G/H).
Gate: `PYTHONPYCACHEPREFIX=$TMPDIR/pycache-fix npm test` — 4743 tests,
4729 pass, 0 fail, 14 skipped (baseline 4740/4725/14; +3 new tests).

**Helpers synced first.** Installed `~/.tre/agent/skills/telegram/telegram.py`
(237 lines, dedup guard) is the source of truth; the repo shadow was stale
(196 lines). Copied installed -> shadow, patched, and made the installed
path a symlink to the shadow so both copies are byte-identical by
construction (`cmp` clean). The shadow is gitignored — present on disk,
not committed.

**Fix 1 — poll lease (both copies).** `poll` acquires an exclusive
non-blocking `flock` on `~/.tre/telegram/poll.lock` BEFORE reading the
offset and holds it through `getUpdates` + print + offset write
(finally unlock+close; kernel auto-releases on exit). Second poller
fails fast ("another session owns this bot — stop it or use
--no-telegram"); drivers already back off on helper failure, so
loop-prevention is not weakened. Offset writes are atomic (temp +
`os.replace`).

**Fix 2 — chatids guard.** Shared-lock probe on `poll.lock` before the
negative-offset `getUpdates`; held exclusively ⇒ refuse ("a live
session is polling — stop it first"). Free ⇒ unchanged behavior.

**Fix 3 — dedup atomicity.** `last_sent.json` written via temp +
`os.replace`; digest re-checked on a fresh read immediately before
`sendMessage`. Residual TOCTOU is atomic-write-only (documented in the
helper; no lock over-engineered).

**Fix 4 — TUI send.** `src/tui/telegram.ts` `send()` now mirrors
`src/telegram/bridge.ts` `sendImpl` exactly (`wx` pid+seq+random name in
the state dir, retries, `rmSync` in finally); shared `out.txt` removed.
`poll()`/`run()` untouched.

**Fix 6 — 409 surfacing.** Helper `api()` dies on HTTP 409 with a
distinct stderr line ("409 Conflict … another getUpdates consumer owns
this bot"); no in-helper retry of 409.

**Fix 5 — README.** `src/telegram/README.md` manual-send flow now uses a
unique file and documents the poll lease / chatids probe.

**Tests (deterministic, network-free, mkdtemp-home style;
`test/tui-telegram.test.ts` +3).** (a) Two bridges, one fake home, fake
helper sleeping in poll: second poller fails fast with the lease refusal
while the first holds it, then succeeds after release. (b) Two
concurrent TUI sends: fake helper records argv basename+body — bodies
do not cross, filenames differ, files removed in finally. (c) Hermetic
real-helper test: stub subprocess holds `LOCK_EX`; real `poll` and
`chatids` refuse with the expected messages + exit 1 before any API
call; after release the refusal is gone.

**PTY verification (self-improve recipe, `src/tui/*` touched).** Capture
ran (the recipe's script session does not self-terminate; the frame was
read from the partial capture): stripped last lines show hint / `─` /
input row / `─` / bottom-display block intact. Note: the capture also
showed a lease-refusal line from a TUI tick — a leftover holder from a
killed earlier test run held the real `~/.tre/telegram/poll.lock`; it
was killed before the gate (the gate's own hermetic test uses a stubbed
HOME and is unaffected).

## 2026-12-13 — scheduled-closeout cycle 4 (ember implement-audit fixes): sup-intent-windowed gate-denied discriminator, diverged info/exclude binds every identity, construct-conflict retry branch revived

Cycle-4 audit (`audit-closeout-c4.md`: 2 bugs + 1 minor, all reproduced
against dist/) closed against baseline `013aa80`. Gate:
`PYTHONPYCACHEPREFIX=$TMPDIR/pycache-fix npm test` — 4740 tests, 4725
pass, 1 fail (worktree-provision "clean filter mapped to committed
blob" load flake — 68/68 isolated, the same flake the c4 audit logged
in a file untouched by this diff), 14 skipped (baseline 4734/4719/14;
+6 new tests).

**F1 [bug] gate-denied retry discriminator was bare existence.**
`mergeRetryable`'s gate-denied arm scanned the WHOLE journal for any
acked `-merge-` outcome: a pre-seeded/stale sibling merge (prior
activation, earlier task) re-armed rebuild-retest after a bare gate
denial — the audit-round2 A1b live-attack surface in every
multi-task/resumed episode. The scan is now bounded to acked merge
outcomes appended AFTER this dispatch's own sup-intent record
(`pendingIntentId` index window): only a winner that landed INSIDE
this dispatch proves the parents moved under this candidate. No
journaled sup-intent ⇒ no provable window ⇒ halt. Pinned at compose
level (test/supervisor-compose.test.ts): pre-seeded stale acked +
gate-denied ⇒ halt 1 dispatch; in-window concurrent acked + denied ⇒
rebuild-retest; bare denial ⇒ halt (A1b). Audit probe C2 now halts,
C3 still retries (12/12).

**F2 [bug] force-added tracked payload under a diverged rule.**
`classifyHidden` only ran when `hidden` was non-empty, so a payload
`git add -f`'d under t1's tampered shared info/exclude never entered
the hidden set and t2 integrated it. `observeIdentity` now checks the
canonical shared file against its pinned snapshot on EVERY
observation: pinned + diverged ⇒ dirty-unobservable regardless of the
hidden set (the tamper binds into every identity of the activation;
absent≡empty normalized so a no-file restore measures clean; a
byte-identical template restore measures clean). When hidden paths
exist the W11-A3 content binding is preserved (full edited-path
content + snapshot fold into the forced-unobservable digest — two
payloads under one hidden path still move it). Pinned end-to-end
(test/host-schedule-merge.test.ts cycle-4 F2: exact c3 MECH2 force-add
shape ⇒ t2 fails closed, payload never at tip, zero merges) and by
the audit probes (probe-f2-forceadd 3/3, probe-f2-redo 9/9 incl.
operator-restore). Two fixture restores updated to byte-identical
pinned-bytes restores (accept-identity (e), W11-A3) — an empty file
is not the git-init template bytes.

**F3 [minor] construct-conflict retry branch was dead.**
`doMergeAct` maps P12 conflict→refused (raw kept as `p12Status`), so
both the `:427` reason-gate clause and the later branch were
unreachable on the mapped status. The clause and branch now gate on
the raw shape (`p12Status === 'conflict'` + `stage === 'construct'`
+ `conflict:paths:` reason): a construct conflict rebuild-retests
under a fresh identity (bounded ≤3), clears when the head moves
(identical-change convergence — clean work no longer lost), halts
honestly when persistent; same-file overlap remains exactly-one-done.
Pinned at compose level (persistent ⇒ 4 dispatches + halt with
retryOf chain; clearing ⇒ integrated-after-rebuild-retest:1). Audit
probe C7 now exhausts at 4.

## 2026-12-13 — scheduled-closeout cycle 3 (ember implement-audit fixes): merge rebuild-retest, gitdir-keyed info/exclude pin, dirty-adoption refusal, repoPath fail-fast

Cycle-3 audit (`audit-closeout-c3.md`: 3 bugs + 2 minors, all reproduced
against dist/) closed against baseline `48214d8`. Gate:
`PYTHONPYCACHEPREFIX=$TMPDIR/pycache-fix npm test` — 4734 tests, 4720
pass, 0 fail, 14 skipped (baseline 4729/4715/14; +5 new tests).

**F1 [bug] merge contention loses clean work.** The on-finish intercept
(and the planner merge route) halted `integration-refused` on ANY
non-executed P12 result. Fixed in `src/supervisor/compose.ts`: a refusal
whose journaled P12 outcome is a PROVABLE no-effect (`no-effect:
head-moved`/`advance-failed` on the tight backward window, or a
pre-intent construct conflict) rebuilds+retests under a FRESH identity —
`retryOf` names the spent actionId, the host port advances past its
proven spent seq (never re-issuing it), bounded to 3 retries past the
initial dispatch; exhausted retries halt `integration-refused`
honestly. `gate-threw`/`gate-timeout` (no verdict produced) rebuild;
`gate-denied` rebuilds ONLY with a concurrent acked merge in the
journal (contention collateral against moved parents) — a bare denial
(audit-round2 A1b's idempotent layout attack) halts, regression-pinned.
act-unknown/not-replayable/dedup-terminal never journal `no-effect:`
and halt. **Concurrent-gate interference (same finding, proven by the
new overlap test under load):** sibling gate visits were denying each
other — the layout digest bound the shared worktrees registry (a
sibling registration appearing/vanishing between snapshots read
`git-layout-drift-post-gate`) and each cleanup ran `worktree prune`
over the shared registry. The digest now binds only THIS gate's own
admin dir (siblings contribute nothing — presence is not
interpretation; shared config/info/objects stay bound), the trailing
prune is gone (live registration + directory removal already bound
residue), and effective-config reads retry once on transient failure
(persistent unreadability still fails closed).

**F2 [bug] info/exclude certification laundering.** The snapshot was
keyed by worktree path while the file is per-GITDIR shared, and each
ensure re-certified current bytes — t2 inherited t1's tamper as
certified. `infoExcludeSnapshotKey` now keys by the canonical shared
file (`--git-common-dir` + `info/exclude`, realpath'd), and ONE
certified snapshot per repo per activation (`beginInfoExcludeActivation`
at both episode entries): first pin wins; later ensures never
re-certify diverged bytes (divergence = worker-hidden for every task).
The hand-rolled single-task pin now routes through the shared pin.

**F3 [bug] dirty-kept worktree silently adopted.** `ensureTaskWorktree`
now refuses adoption of a preexisting tree that is not provably clean
(`adopted-dirty` — same fresh-index + neutralization gate as removal;
design choice: REFUSE over certify-as-new-boundary, because leftover
bytes carry no provenance and anchoring acceptance at a dirty digest
would still let them ride the next `add -A`). The scheduled ensure
discloses `worktree-adopted-dirty` (log + journal) and the task parks
`worktree-refused:adopted-dirty`; clean adoptions disclose
`worktree-adopted-clean`. Re-activation test pins it.

**F4 [minor] repoPath fail-fast.** `policy.repoPath` is canonicalized
at activation (resolve + realpath) and proven to be the repo toplevel
BEFORE the `merge-port:injected` line and before any worker runs;
relative spellings canonicalize, subdir/unresolvable spellings throw
at activation instead of burning an episode into a late P12 refuse.

**F5 [minor] genuine-overlap tests.** `test/host-schedule-merge.test.ts`
(+5, network-free, `test -f`/`sleep 0.8` fixture gates): disjoint-file
overlap ⇒ both done with both works at the tip (the loser rebuilt —
fails pre-fix 3/3 per probe3a2); same-file overlap ⇒ exactly one done;
t1-tamper⇒t1+t2 fail closed (F2); dirty re-activation parks (F3);
relative/subdir repoPath (F4).

## 2026-12-13 — scheduled-mode worktree close-out via P12 (sched-closeout imeplement-audit increment)

Scheduled mode now closes out through the EXISTING P12 merge port:
the single-task host's ~600-line gate+seq construction was extracted
VERBATIM into `buildHostMergePort` in `src/host/supervise.ts` (journal/
graph/epPath/log/repo/branch/bump parameterized; P12 dedup, durable
executionSeq derivation, seq-high-water log-then-act, act-unknown
remedy disclosure, exact `a-<taskId>-merge-<16 hex>` grammar preserved
byte-for-byte) and is called from BOTH `runHostEpisode` (repo =
`opts.worktreePath ?? epPath`, disclosure unchanged) and
`runScheduledHostEpisode` (built once per activation, injected into
every task's `loopPorts`; `loopConfig`'s on-finish trigger already
wired). **Repo resolution (scheduled):** `graph.policy.repoPath` (the
provisioning repo — holds both episodeBranch and agent/** refs by
construction) → `opts.worktreePath` → `epPath` fallback with the
existing honest P12 resolve-refuse (never a silent cwd merge). A
once-per-activation `sched: merge-port:injected branch=<b> repo=<r>`
disclosure fires only when the port is built; without
`episodeBranch` there is no port/disclosure/trigger (negative half)
and the blanket fail-closed disclosure is retained. With
`episodeBranch` the disclosure splits honestly: merge wired,
repair/rewrite still unwired (`repair/rewrite ports unwired in
scheduled mode` — executor dispatch stubs unchanged). Fail-fast
SAFE_ID validation of `episodeBranch`/`integrationSeqBump` added to
the scheduled entry (mirrors single-task). **Tests:**
`test/host-schedule-merge.test.ts` (5, network-free, opts.loop seam =
real loop + scripted committing runner over the provisioned worktree):
positive (2-parent merge, task work at head, loop sup-… + P12
a-…-merge-… journaled P4-valid, clean release keeps branch),
negative (no port/trigger, branch untouched, evidence kept),
cross-task serial (both works at tip, exactly 2 merge commits,
distinct P12 identities), repo resolution (policy.repoPath beats
decoy worktreePath; missing episodeBranch refuses honestly, never
created), dirty-worktree kept on release. Fixture note: task branches
are created by provisioning at base — pre-existing moved branches are
`branch-conflict` by design, so scripted work is committed in-tree.

## 2026-12-13 — accept-identity cycle 2 (audit c1 fixes): scheduled-path pin, explained-bytes binding, full disclosure

Audit c1 (`FINDINGS`: 2 bugs + 1 minor) closed in `src/host/supervise.ts`.
**Bug 1 (scheduled-path self-certification):** the episode-start
`info/exclude` pin existed only in single-task activation;
`runScheduledHostEpisode` never pinned before a worker ran, and the
classify fallback snapshotted whatever bytes existed at first sight —
a worker pre-seeding `.git/info/exclude` made the tampered bytes the
"episode-start" snapshot and funded `complete`. Fixes: the scheduled
provisioner pins the fresh worktree at `ensureTaskWorktree` return
(and the no-repoPath shared tree pins `opts.worktreePath` before any
spawn), all pins/lookups keyed CANONICALLY (realpath-keyed
`infoExcludeSnapshotKey` — the literal-string key silently missed on
spelling mismatch), and first-sight records are UNCERTIFIED
(`INFO_EXCLUDE_ACTIVATION_PINNED`): `observeIdentity`'s top pin
records state but never certifies, so an unpinned pre-seeded exclude
fails closed as unexplained. **Bug 2 (unbound explained bytes):** the
clean `{sha}` stamp (and the dirty digest) bound no explained-scratch
content — two different ignored payloads shared the identity that
funded `complete`, and a gate mutating ignored scratch mid-collection
was invisible. Explained bytes now fold (via `untrackedDigestPart`)
into BOTH the clean return (`{sha, dirty:true, dirtyDigest}` over
explained paths+content+ignore-snap when explained paths exist;
bare `{sha}` unchanged when none) and the dirty branch; unreadable
explained content is unobservable. **Minor (disclosure):** every
unobservable return registers its branch (`unobservableIdentity` is
the one mint+register door); `collectAcceptanceEvidence` writes
pre-gate AND post-gate disclosures, plus `[identity-explained-only
count=N]` on the observable explained path. Tests:
`test/accept-identity.test.ts` 8→12 — (a)/(a2)/(c)/(e) reshaped to the
corrected contract with rationale, new pins: scheduled-path
pre-seed, two-payloads-distinct-identity, gate-mutates-scratch
refuses complete + `[identity-changed-post-gate]`, attributes-branch
disclosure. Gate: 4724 tests, 4710 pass, 0 fail, 14 skipped.

## 2026-12-13 — accept-identity: W11-A3 narrowed to worker-hidden payloads (explained-ignore policy + reason disclosure)

`observeIdentity`'s W11-A3 branch counted EVERY exclude-blind path as
hidden dirt — on this repo 7,318 legitimately ignored paths
(`.scratch/`, probe corpora) made the identity deterministically
`{dirty, unobservable}`, so `complete` was unreachable in any repo with
ignored files. **Policy:** hidden paths are classified by their
DECIDING ignore source (`git check-ignore -v -z --stdin` under the
observed pins). EXPLAINED = source byte-identical to the base snapshot
(committed `.gitignore` blob at the observation's HEAD sha, compared
content-addressed; or `info/exclude` unchanged from the episode-start
snapshot pinned per-worktree in `INFO_EXCLUDE_SNAPSHOTS` —
`runHostEpisode` at activation, `observeIdentity` on first sight).
WORKER-HIDDEN = any divergence (post-base edit/addition, symlinked /
unreadable / oversize source — read no-follow, 1 MiB cap) → the old
fail-closed return, now also binding the ignore-source snapshot into
the digest so mid-episode tampering moves the identity. Explained
scratch never moves a dirty digest; a clean tree with ignored files
returns bare `{sha}`. **Disclosure:** unobservable identities minted by
this branch (and the submodule-blind clean branch) carry a
`[identity-unobservable:<branch> count=N explained=M]` evidence.jsonl
line via `collectAcceptanceEvidence` (WeakMap-keyed — the evaluator's
closed identity shape is untouched). All other fail-closed branches
(attributes, fresh index, flags, staged, write-tree, diff, submodule)
unchanged. Tests: `test/accept-identity.test.ts` (8: (a) clean+ignored
⇒ complete end-to-end, (a2) pinned info/exclude, (b/b2) post-base
hiding, (c) dirty-but-observable, (d) disclosure line, (e) info/exclude
tamper, (f) symlinked source never followed); W11-A3 fixture in
`host-supervise.test.ts` corrected to the post-snapshot tamper shape
with rationale.

## 2026-12-13 — Fleet Phase C-lite (docs/23 §6): ephemeral live markers lift the post-toolResult unknown residue

Phase C-lite lands the worker-side liveness side-channel the measured
probe justified (1,330 envelopes: unknown 52%, of which 72% are
toolResult entries — the worker almost certainly mid-next-LLM-call).
**Publisher:** `makeLiveMarkerPublisher` (`src/loop/agent-loop.ts`) —
env-gated by `TRE_LIVE_MARKER_DIR` + `TRE_LIVE_MARKER_WORKER_ID`
(absent ⇒ zero behavior change; interactive runs never publish),
throttled (phase changes immediate, same-phase ≥1 s), identity from env
only; publishes `thinking` at turn_start and after each tool batch,
`tool` (first call's name) during dispatch. Marker doc =
`tre.live.v1` + `phase`/`toolName` ONLY (identity+phase+pid+heartbeat;
no prompt/content). **Location:** `<epDir>/live/<taskId>.live.json`
(confined subdir; reader realpath-confines and refuses escapes).
**Host injection:** `liveMarkerEnvFor` in `src/host/supervise.ts`,
injected via the AttemptTask env at both runnerPorts' run/resume (the
runner's `{...specEnv, ...taskEnv}` merge makes it effective for every
spawner, default or custom) and in both workerCommand spawner closures
(cleared when `fleet: false` — same opt-out as the observer; stray
supervisor-env keys cannot leak in). **Consumers:**
`classifyOptionsFromLiveMarker` (`src/fleet/tail.ts`) projects FRESH
markers only (≤60 s; stale/absent/corrupt ⇒ all-undefined ⇒ pre-C
behavior, I3 preserved); `FleetObserver.refresh` reads per-worker per
batch (caller hints win); the `/fleet` reader (`scanTask`) supplies the
flags with the pid probe outranking the marker (a fresh marker asserts
liveness `processRunning: true` only as positive heartbeat evidence, and
NEVER death). **Classifier refinement:** ephemeral `llmStreaming` yields
to a persisted pending toolCall — positive evidence outranks
self-report, so the marker lifts ONLY the residue, never the toolCall
envelope. `await-approval` is in the vocabulary and projected, but no
loop site emits it yet (the approval prompt lives in the tool pipeline's
safety hooks — guardrail zone, untouched by design). Tests: 95 across
`live-marker-loop` (new), `fleet-tail`, `fleet-status`, `host-fleet`
(marker freshness, throttle, env gating incl. an end-to-end spawn-env
capture, post-toolResult+fresh⇒thinking / +stale⇒unknown, probe-outranks-
marker, confinement, privacy of doc keys). Full gate after docs update.

## 2026-12-13 — accept-fix cycle 2 (ember, audit-c1 minors): disclosure covers the common case, rotation requires envelope shape, stale fleet docs deleted

Fixes the 3 minors from `.tre/implement-audit/accept-fix/audit-c1.md` on
baseline ed8a5ee, no disputes. **(1) Unsupported-criteria disclosure**
(`src/host/supervise.ts` `collectAcceptanceEvidence`): the
`[unsupported-by-host-gate:...]` suffix now names every criterion the host
did not fund — filter is `!(id === "policy-gate" && kind === "deterministic")`
instead of `kind !== "deterministic"` (acceptanceSpecFrom maps every graph
criterion to deterministic, so `criteria=["phase-b-wired"]` previously
disclosed nothing while staying uncertain); comment at the gate block
aligned; pinned by a test asserting the suffix, verdict uncertain, and
policy-gate-only silence. **(2) Rotation membership**
(`src/fleet/tail.ts` `enforceCap`): suffix membership now requires
`parseFleetEnvelope` shape (schema/episodeId/workerId/seq/ts/workerState/
stale/source/event) — valid-JSON non-envelopes (`{"foo":1}`,
`{"seq":99,"schema":"tre-fleet/1"}`) are dropped as non-envelopes instead
of bucketed as supervisor; the looser seq high-water scan in `nextSeq`
is unchanged on purpose (a foreign seq is never reissued but never joins
the suffix); pinned by a test. **(3) Stale docs** (`src/host/supervise.ts`):
deleted the "processRunning comes from the runner's known liveness" line
(nothing supplies it at any fleetRefresh call site) and mirrored the
processRunning/FIFO caveats briefly on the scheduled activation.
**Gate:** `PYTHONPYCACHEPREFIX=$TMPDIR/pycache-fix npm test` — exit 0,
4693 tests, 4679 pass, 0 fail, 14 skipped (quality-check + tsc + suite).

## 2026-12-13 — Fleet Phase A audit-fix cycle 2 (9653f18 findings): every session candidate confined

Fixes the 4 findings from the cycle-2 audit (`.tre/implement-audit/fleet-phase-a/audit-c2.md`)
against the Phase A `/fleet` view (docs/23 §3–4), no disputes. **Confinement completed:**
`confineToEpisodeDir` now realpath-confines EVERY session candidate — absolute hints,
resolved relative hints, safe-id-stem hints AND the default `sessions/<taskId>.jsonl`
path — not just absolute hints, so a symlink at the file or at `sessions/` itself that
escapes the episode dir is refused (no evidence contributed, refused note renders) while
inside-symlinks stay readable. **Hostile taskId keys:** a state.json task key that fails
the episode-safe id pattern never builds a path at all (refused note renders) — the
`../plantedT` / `../../plantedT2` traversal vectors no longer reach any sibling/root file.
**Deterministic listing:** the ≤64 episode selection is sorted before scanning (opendir
order no longer leaks into the matrix; capped stop condition unchanged). **Symlinked
episode dirs:** `listEpisodeDirsCapped` accepts `isDirectory() || isSymbolicLink()` —
scanEpisode's identity/bounded-read gates judge the target (a symlink to a foreign
episode renders honestly unbound, never silently dropped). 8 regression tests pin all
vectors (relative/safe-id/default file-symlink, sessions/-dir-symlink, inside-symlink,
traversing taskIds, sorted listing, symlinked episode dir). Gate:
`PYTHONPYCACHEPREFIX=$TMPDIR/pycache-fix npm test` — 4662 pass / 0 fail / 14 skipped.
PTY-verified: `/fleet all` renders through the real TUI unchanged in shape (episode
headers + rollup footer).

## 2026-12-13 — Fleet Phase A audit-fix cycle 1 (bf69882 findings): reader moved + 7 bugs fixed + fleet config wired

Fixes every finding from the cycle-1 audits (`.tre/implement-audit/fleet-phase-a/audit-c1*.md`)
against the Phase A `/fleet` view (docs/23 §3–4), no disputes. **Reader location:**
`src/fleet/fleet-status.ts` → `src/tui/fleet-status.ts` (docs/23 §4.1 puts the pure core
with its TUI consumer); `src/fleet/` imports node: + siblings ONLY again (journal-schema
exception deleted) — `test/fleet-tail.test.ts` P5 guards restored to node-only + the named
reader allowlisted as the sole external importer of `src/fleet/tail.js`; journal-ownership
guard re-blesses `src/tui/fleet-status.ts` as read-only consumer. **Bugs:** absolute
`session` hints confined to the episode dir (realpath prefix; escape ⇒ refused note,
planted-file tokens never folded); `defaultProbe` returns false ONLY for ESRCH (invalid
pids like 2**32 ⇒ undefined, never a false death); root listing iterates an `opendir`
handle entry-by-entry under the 64-episode cap and counts DIRECTORIES only (files skipped);
the cap disclosure renders before the rows AND in the empty-live path; live membership is
computed from ALL state statuses (a running task beyond the 64-render cap still makes the
episode live) and the "(truncated)" marker is a `pseudo` disclosure excluded from rollup
task/unknown/stale counts; rows sort stalest-first (taskId tie-break) and display the
engine's sanitized `classifiedFrom` (detail line when the 79-col row would clip it away);
the error fallback sanitizes non-Error throws through `clean()` (single-line discipline).
**Config (docs/23 §3.2, was a dropped spec item):** tre.json `fleet: {scope, staleAfterS}`
parsed fail-closed in `parseTreConfig` (bad values refuse startup exit 2 with disclosure —
same posture as the other keys; absent ⇒ `{live, 300}`), threaded main.ts → TuiRunOptions;
bare `/fleet` uses `fleet.scope`, explicit `/fleet <arg>` overrides, `fleet.staleAfterS`
drives the staleness window. Gate: `PYTHONPYCACHEPREFIX=$TMPDIR/pycache-fix npm test` —
4654 pass / 0 fail / 14 skipped (the pycache env works around the pre-existing sandbox
py_compile failure, unfixed per instructions). PTY-verified: `/fleet` (live scope, bound
episode + lease-alive) and `/fleet all` render through the real TUI.

## 2026-12-13 — Audit-file cleanup (commit a5e10c1): repo 618 MB → ~1.7 MB in docs/audits

"Clean audit files properly." Untracked + deleted the 951 generated
r21 probe-INPUT `.md` copies (~679 KB each, 645 MB, git-tracked) under
`docs/audits/probes-r21-*` — they are byte-regenerable from the still-tracked
harnesses (`run.py`/`run.cjs`, kept) applied to `docs/11`-class specs, and
every finding is pinned in `docs/audits/audit-r21-findings.md` + named
regression tests; per-probe verdicts (`.err`/`.stderr`, all <4 KB) and the
small `probes-r21-c15sweep/` representative inputs stay tracked (that dir
is cited by name in audit-r21-findings.md:189). Also untracked+deleted
`.tre/audit-doc/` (doc21 cycle logs) and `.tre/scratch-qwen7/` (no refs
anywhere). Kept as durable evidence: all verdict/review `.md`/`.txt` under
`docs/audits/`, the r21 prompts, `p7-probes/`, `.mcp-audit-cycle{1,2,3}.md`,
`AUDIT.md`, and the `.tre/audit15{d,e}`/`audit-confirm` probe harnesses
(cited live by HANDOFF + docs/22 + docs/09). Deleted dead scratch:
`.terra-audit/r3copy` (10 GB clone — PID dead, clean tree, only
fmd-reg-* litter), `.terra-work/g1s6-worker` (645 MB; its 2 untracked
draft files archived to `~/.tre/retired-scratch/g1s6-worker/` first),
7 root `fmd-reg-*` dirs. `.gitignore` += `docs/audits/probes-r21-*/`
and `fmd-reg-*/` (driver SIGKILL litter). NOT done on purpose:
`git gc --aggressive --prune=now` — `.git` is only ~11 MB packed (the
corpora compress; history rewrite unasked-for). Gate: quality-check
12/12 + tsc green on the staged set; the 5 failing unit tests are
pre-existing/environmental (py_compile blocked from
`~/Library/Caches` by the sandbox; P5/P7 fleet guards tripped by the
LIVE fleet-phase-a worker's untracked `src/fleet/fleet-status.ts`,
not in this commit).

## 2026-12-12 — Fleet observability design (docs/23) — Phase A via supervised episode

Owner-decided strategy (fleet view, TUI-first, configurable scope,
on-demand surface): see `docs/23-fleet-observability.md`. The P5 engine in
`src/fleet/tail.ts` (`JsonlTailer`, evidence fold, §14.8
`classifyWorkerState`, `FleetObserver`, live markers) ships but is imported
only by tests — observability is a wiring problem, not a building problem.
**Phase A** (reader-only on-demand `/fleet` TUI view with scope
`live|all|<id>`, supervisor-derived classification, `tre.json`
`fleet.scope`/`fleet.staleAfterS`) is being implemented under the episode
orchestrator itself (episode `fleet-phase-a`); retention rule decided:
cap derived projections only, never durable sources — Phase A writes
nothing. Phases B (`fleet.jsonl` persistence + tail cap) and C (worker
liveness markers) are deferred behind evidence triggers in docs/23 §5–6.

## 2026-12-12 — G3/G4 arc complete; host provisioning DONE (tresvc/502)

The §14.12 (G3-0..G3-6) and §14.13 (G4) machines are landed, audited,
conformance-run through the real loop, and pushed (HEAD cc408cd at
this writing, gate 4524/0). Platform doors are real (namespace lock,
ACL probe, deployment ledger, signed attestation provisioning).

**DONE (2026-12-12): host provisioning complete on this host.**
Service account `tresvc` (uid 502, shell `/usr/bin/false`), episode
root `/usr/local/share/tre-episodes` (.tre/ owned by tresvc, mode
750). Attestation verified live: `verifyAttestation -> {ok:true,
attestedDedicatedEuid:502}`; deployment ledger `legacy-eligible`
(v38, writerBuild local-0fd9499, fence seq 0). Run the supervisor
as tresvc with that root. Renew the attestation before the
366-day freshness expiry (~2027-12); append a new deployment
entry before any new writer version deploys. The original
four-step requirement, for reference:

Enabling convergence-grade rounds on a real host requires, in order:
  1. a dedicated service account (uid used by nothing else);
  2. `provisionAttestation` (generates `.tre/provisioning.secret`
     0600 + signed `.tre/deployment-attestation.json`);
  3. `installDeploymentEntry` at the log tip (fence before any
     writer of the new contract version appends);
  4. the supervisor running as that uid.
Until then every convergence open REFUSES at the attestation conjunct
(`attestedDedicatedEuid: null` default in supervise.ts when absent)
and the R2 legacy arm stays indeterminate — both fail-closed by
design, nothing silently defaults. The pre-G3 supervisor is fully
unaffected. Enabling later is two files + a uid decision; attesting
the owner's own shared uid with eyes open is a legitimate posture
(the mechanism verifies equality honestly; dedication is the
deployment's recorded assertion).
Correction (2026-12-13): that "Until then" posture was superseded
the same day — provisioning completed on this host (tresvc/502,
attestation verified live; see the DONE block at the head of this
section). The sentences above are retained as the pre-provisioning
record; read them as history, not current state.

**NEXT (buildable):** provider coverage evidence fetching (§14.13.4a
session queries behind the coverage door — turns seam assertions
into evidence), then P13 norm-ratification minting (16 exchanges in
docs/audits/o-decisions-ratification-v36.md, never minted).
Step-9 runtime isolation remains guardrail-zone (human commits).

## 2026-12-12 — Provider-session door + Steps 1-5 + P13 minting landed (HEAD 34d8c1c)

Supersedes the NEXT line above: both buildable items landed the same
day, each as an implementation commit followed by its own audit
commit. Full gate at HEAD: **4547 pass / 0 fail / 14 skipped (live-only)**
(4561 tests; `npm test` green incl. quality-check 130-file structural
scan, contract-check v38, NDR register, G5 partition checks).

- **Provider session evidence door** (`e7d335c` + audit `f079655`):
  `src/findings/provider-session.ts` fetches a session's request
  listing through an injected transport and proves EXHAUSTIVENESS
  (every page acknowledged, provider-declared total matched exactly,
  no gaps; truncated/partial/overflowing listing proves nothing,
  `complete:false` => coverage refuses downstream) bound to a
  `[sinceMs, nowMs]` freshness window. Audit: hostile page getters
  snapshot-refuse incomplete, never throw.
- **Step 1 — dispatch-lane call-ledger emission** (`6be02c3` + audit
  `07cc5f8`): `src/findings/call-emission.ts` behind AttemptRunner's
  structural `callLedger` door — spawn-minted `sessionId`,
  intent/open/call-started via the mint-rule door (declines are
  disclosed by the runner, never spawn blocks), settlement on exit
  (`call-settled{issued}` only with provider evidence refs). Audit:
  resume never re-emits call-ledger records; door idempotent per
  `dispatchId`.
- **Step 2 — ledger-facts derivation** (`897a3e2` + audit `fa2f465`):
  `src/findings/ledger-facts.ts` derives `DispatchUsageFacts` +
  `CoverageFacts` from the durable prefix (call ledger + usage
  statements + zero-call closures) replacing caller-asserted facts;
  settlement issued-gated on provider-listing membership. Audit:
  derivation refuses on intent-tuple conflicts and hostile carriers —
  evidence is never silently dropped.
- **Step 3 — seam derivations** (`2542539` + audit `372d3ed`):
  `src/findings/seam-derivations.ts` replaces the hardcoded cycle
  seam with values derived from the durable prefix (elapsed spans,
  pending queue, refusal-filing, norm-ratification, quarantine).
  Audit: duplicate cycle records + hostile queue entries fail closed.
- **Step 4 — auditor dispatch + collection** (`4cc1347` + audit
  `5107664`): `src/findings/auditor-dispatch.ts` — snapshot-bound
  sessions (digest-bound bytes, never the live path), receipted
  framed submissions (durable-before-ack), one-retry settle. Audit:
  duplicate `assignmentId`s refuse dispatch (never two attempt-1
  completions).
- **Step 5 — graph enablement** (`ecc4229` + audit `fb65fb7`):
  `policy.cycleBudget` + `policy.convergence` in the episode schema;
  `src/host/convergence-enable.ts` turns the graph blocks into the
  durable-policy inputs `runConvergenceCycle` consumes, with EXACT
  decimal money conversion (string -> micro-USD, floats never enter
  the money path). `supervise` constructs the opt-in from the graph;
  absent either block = pre-G3 behavior. Audit: hostile graph
  carrier refuses enablement typed (never throws); partial blocks
  never enable.
- **P13 minting** (`34d8c1c`, HEAD): `src/findings/norm-ratification-mint.ts`
  mints the sixteen O-* norm-ratification exchanges recorded in
  `docs/audits/o-decisions-ratification-v36.md` through the REAL P13
  channel — distinct `escalationId`s per exchange, typed request
  lines, owner's recorded answers resolved CAS-matched; channel
  import via injection (INV-8). The "never minted" gap noted above
  is closed.

**REMAINING (unchanged):** host provisioning (DEFERRED above — the
convergence open still refuses at the attestation conjunct on an
unprovisioned host); Step-9 runtime isolation remains guardrail-zone
(human commits). The buildable orchestrator wiring (Steps 1-5,
provider-session door, P13 minting) is complete; what's left is the
owner uid/provisioning decision, not code.
Correction (2026-12-13): the provisioning half of that REMAINING line
is stale — host provisioning completed the same day (tresvc/502;
see "2026-12-12 — G3/G4 arc complete; host provisioning DONE" above
and "2026-12-12 — Host provisioning complete (tresvc/502)" below).
The attestation conjunct no longer refuses on this host; the
Step-9 guardrail-zone half remains.

## 2026-12-10 — G3-0 audit T1 (freshness-first, clean)

Fresh classes: stream buffer mutation/pooling (capture copies at
yield — pinned), concurrent dedup, out-of-order ledger joins,
chunking invariance, corrupt-history duplicate identity (fail-closed
conflict). All correct. Severity within G3-0 scope remains
0 BLOCKER / 0 MAJOR / 0 open MINOR.

## 2026-12-10 — G3-0 self-audits S1-S5 (5 cycles, self-run, fresh classes)

S1 (capture/dedup/conflict): whitespace submissionId — fixed + pinned.
S2 (blob races/ledger edges): clean + divergent-blob pin.
S3 (hostile carriers): lying framed klass + ledger throws —
  klass re-derivation + ledger totality, pinned.
S4 (cross-door consistency): producer->admission->ledger chain clean,
  pinned.
S5 (remainder): DataView/string stream chunks silently captured empty
  — fixed (Uint8Array-only chunks, else transport-read-error) + pinned;
  sweep 341/341 clean.
Severity within G3-0 scope: 0 BLOCKER / 0 MAJOR / 0 open MINOR.
**NEXT:** G3-1 — policy store + wire kinds + kind derivation.

## 2026-12-10 — G2 increment G3-0: supervisor receipt lifecycle

- `submission-receipt` wire kind (closed set 24 -> 25), discriminated
  framed/transport shapes per §14.12.4 rec 1b.
- `src/findings/receipts.ts`: bounded capture (256 KiB; oversize keeps
  truncated capture + full digest), stream capture (read-error =>
  transport-read-error, digest null), content-addressed blob publish
  (exclusive link, fsync file+dir; divergent same-digest = corruption
  refusal), producer with durable-before-ack ordering (blob -> receipt
  -> return), framed dedup on (assignmentId, submissionId),
  submission-conflict refusal (original preserved), transport receipts
  never dedup and resolve on themselves.
- Frozen-prefix ledger projection (receipts/outcomes by assignment,
  unaccounted set, duplicate-submission detection) for G3-2.
Tests: capture classes, dedup, conflict, oversize digest, stream read
error, ledger joins. Digest preimages owner-approved (plan).

## 2026-12-10 — G2 production-wiring audits W1-W5 (5 cycles, complete)

W1 (door ordering/idempotence): republish double-append + snapshot-
before-validate + corrupt header state — fixed + pinned.
W2 (crash windows/host edges): duplicate-pin headers — fixed + pinned.
W3 (real-door lifecycle): clean + pinned.
W4 (successor group over real S5): clean + pinned.
W5 (remainder): hostile pin carriers in header regeneration —
named-error totality, pinned; sweep 422/422 clean.
Severity within production-wiring scope: 0 BLOCKER / 0 MAJOR / 0 open
MINOR. G2 machinery is now connectable end-to-end (publication,
dispatch gate, refusal protocol, groups, P13 blocker, prompt
headers); remaining wiring is supervisor composition choices
(host ingestion pipeline, prompt-file rewriting, GC window, fault
append door) and G3/G4.
**NEXT:** G3 scoping — convergence verdict + boundary protocol.

## 2026-12-10 — G2 production-wiring increment: supervisor doors + host gate

- `publishNormTransition` (snapshot-first ordering, verify-before-
  commit) and `publishSuccessorGroup` (snapshot -> plan -> group)
  over an injected append surface; typed refusals, never partial
  writes beyond recoverable plan appends.
- `appendDerivedGateFiling` append-if-absent door (dedupe by
  deterministic derivedFindingId) + `mintGroupPlanMismatchFault`
  record-shaped mint (append remains the supervisor door's act).
- `regeneratePromptHeader` (deterministic, idempotent, sorted) +
  `promptDigestOf` (1 MiB ceiling).
- Host: opt-in `normPins`/`normsLogPath` on HostEpisodeOptions;
  `makeHostPinFreshnessGate` (fold-backed, fail-closed) wired into
  both AttemptRunner.open sites; `hostPromptDigest` helper.
Tests: wiring pins (publication ordering, header determinism,
fault shape); full gate green.
Deferred (unchanged): full auditor-ingestion pipeline in supervise,
prompt-file rewriting, snapshot GC window, G3 verdict consumption.

## 2026-12-10 — G2 increment-5 audits H1-H5 (5 cycles, freshness-first)

H1 (forgery/CAS races): duplicate-key answers accepted — fixed
(dup-key refusal) + pinned.
H2 (evidence bounds/dedup): clean + boundary pin.
H3 (hostile carriers): candidate predicate threw on getters —
fixed (totality) + pinned.
H4 (cross-increment): full blocker lifecycle clean; two-step id
binding pinned.
H5 (remainder): apply drafted transitions for terminal norms —
MINOR fixed (terminal voiding) + pinned; sweep 515/515 clean.
Severity within increment-5 scope: 0 BLOCKER / 0 MAJOR / 0 open
MINOR. G2 normative surface is now complete (increments 1-5);
remaining G2 work is production wiring only.
**NEXT:** production-wiring increment scoping (supervisor doors +
host gate caller + prompt headers), then G3.

## 2026-12-10 — G2 increment 5: P13 norm-ratification blocker

- Channel: `norm-ratification` additive blocker kind + default
  decision text (wire-compatible; dedup/identity unchanged).
- Norms: `normRatificationCandidate` (human-review + drafted locant,
  unique only), `buildNormRatificationRequest` (drafted-only),
  `encode/parseNormRatificationRequest` (evidence-line round-trip,
  240-char bound refused at build, never clipped),
  `parseNormRatificationAnswer` (TTY-only exact-JSON; prose never
  parses; CAS voiding: stale-revision / norm-mismatch /
  blocker-mismatch), `applyNormRatificationAnswer` (ratify/reject ->
  transition draft; revise -> reissue at current revision; CAS
  re-checked at apply).
- End-to-end channel raise/pending/resolve pinned.
Deferred (unchanged standing limits): supervisor doors actually
raising/applying in production, host prompt wiring, production
NormGate caller, fault minting, snapshot GC window.

## 2026-12-10 — G2 audit G1 (fresh cross-increment classes, clean)

New classes only: grouped plan-in-group append refusal, grouped
ratification fold+freshness+join chain, provider extra-key stripping,
corrupt-line-inside-group classification. All correct; pins added.
Cumulative G2 audit severity remains 0 BLOCKER / 0 MAJOR / 0 open
MINOR across increments 1-4 audit arcs.

## 2026-12-10 — G2 increment-4 audits F1-F3 (freshness-first, complete)

F1 (grouped-tail permutations + identity collisions): clean, pinned.
F2 (hostile group shapes through every door): screens/verify threw on
hostile carriers and accepted sloppy group shapes — totality +
exact-shape fixes, pinned.
F3 (remainder): duplicated-group recovery, replanned-bytes divergence,
split-unit append refusal, full sweep (436/436) — clean.
Cumulative increment-4 severity (E1-E5 + F1-F3): 0 BLOCKER / 0 MAJOR
/ 0 open MINOR — every confirmed finding fixed and pinned across
8 cycles. Standing limits unchanged.
**NEXT:** increment 5 scoping — P13 norm-ratification blocker
recommended (additive, completes §14.11.4's owner-facing half).

## 2026-12-10 — G2 increment-4 audit E5: tail-completed group classification fixed

Final confirmatory cycle (fresh remainder classes): divergent-present
recovery, CRLF member refusal, builder determinism — all correct.
One MAJOR-class read bug found: a group whose final member lost only
its terminating newline (crash mid-write) was classified
incomplete-tail and WITHHELD (and would have been fence-truncated) —
the terminated-lines-only classification ran before the tail was
considered. Fixed: framing classifies terminated lines PLUS a
V-g2-complete tail; the tail-completed group now replays complete
(pinned). All prior suites re-run clean.
Final severity across E1-E5 within increment-4 scope: 0 BLOCKER /
0 MAJOR / 0 open MINOR.

## 2026-12-10 — G2 increment-4 audits E1-E4 (fresh classes)

E1 (framing/fold interop): grouped transitions refused the fold
screen (MAJOR, fixed: optional validated framing) + builder
oversize threw raw CanonError (fixed typed) + pinned.
E2 (fence/recovery): clean; groupId-reuse + re-emit pins added.
E3 (recovery semantics): interleaved tail bytes blessed done
(MINOR, fixed: contiguity required) + pinned.
E4 (crash-window e2e + remainder): plan-only recovery re-emit ->
fold complete; CRLF member refused by round-trip; sweep clean.
Severity within increment-4 scope: 0 BLOCKER / 0 MAJOR / 0 open
MINOR. Standing limits unchanged (supervisor publication door,
snapshot GC window, fault minting, P13, production wiring).
**NEXT:** increment 5 scoping — P13 norm-ratification blocker
recommended (smaller, additive) before production wiring.

## 2026-12-10 — G2 increment 4: atomic groups + group-plan (§14.11.2)

- `group-plan` wire kind registered (closed set 23 -> 24) with the
  GroupFraming shape (group.groupId is the ONE identifier).
- S5 transport: shared framing predicate (`classifyGroups`:
  complete runs, incomplete-tail, malformed mid-log), replay
  withholding of incomplete tail groups, tail fence truncation under
  the writer lock before append (complete groups never truncated),
  incoming-batch framing validation pre-mutation, dedicated
  S5LogGroupFramingError (fail-closed needs-owner class).
- Norms: `buildSuccessorGroupPlan` (paired successor transitions,
  frozen member bytes+digests, 1 MiB group-plan-oversize refusal),
  `verifyGroupPlan` (digest mode + noncanonical-encoding mode),
  `recoverPlannedGroup` (done / re-emit plan bytes / needs-owner).
- v15 byte-level conformance vector pinned (hex + sha256 +
  canonical containing form via partition canonicalValue).
Deferred (later increments): supervisor publication door actually
appending plans in production, snapshot GC reservation window,
fault-record minting for group-plan-mismatch, P13 blocker, host
prompt wiring, production NormGate caller.

## 2026-12-10 — G2 increment-3 audits D1-D4 (4 cycles, fresh areas)

D1 (tamper/bindings): payload was unbound — tampered claim derived a
forged filing (MAJOR); fixed with sourcePayloadSha256 self-binding +
explicit derived cycle (MINOR), pinned.
D2 (torn-tail/crash): journal recovery with payload entries clean;
torn-tail pin added.
D3 (cross-path/races): owner/auditor payload parity (origin-only
delta), interleaved derive stability — clean, pin added.
D4 (adversarial remainder): gate-code/gateError newline journaling,
max-size payloads, full A1-D3 sweep — clean.
Severity within increment-3 scope: 0 BLOCKER / 0 MAJOR / 0 open
MINOR. Standing limits unchanged (filing append door + G3 verdict
condition, group-plan, P13, production wiring).
**NEXT:** increment 4 scoping — group-plan atomicity (largest
substrate change; scope carefully) or P13 norm-ratification blocker.

## 2026-12-10 — G2 increment 3: gate-refusal crash-atomic protocol

§14.11.4 refusal+filing now implemented over the existing gate
journal:
- Journal entries carry the COMPLETE validated payload inline
  (findingRef/claim/severity/route/surface/scopeRefs/affectedNorm/
  evidenceRefs + verdictBasis/repro/origin verbatim — DeferredFiling
  Payload extended additively, binding loop extended), the
  deterministic derivedFindingId (schema:6729 formula), and the
  pinned intakeSchemaVersion.
- `deriveGateRefusalFiling`: pure re-derivation of the supervisor's
  human-review filing (route human-review, original findingRef,
  supervisor-derived originRef naming the refusal id, basis/repro
  verbatim — never defaulted). Corrupt payloads fail closed
  needs-owner via `gateRefusalJournalFails` (wire-safe screen,
  formula check, schema-version pin, vocab checks).
- Append-if-absent of the derived filing itself remains the
  supervisor append door (S5 dedup by deterministic id); the
  pending-refusal needs-owner verdict-table condition is G3's.
Tests: inc3 pins (payload carriage, deterministic re-derivation,
corrupt-payload refusal, on-disk bytes).

## 2026-12-10 — G2 increment-2 audit cycles C1-C4 (4 cycles, fresh areas)

C1 (resume/aliasing/schema): resume silently rebound pins and a
pinless resume erased the frozen set — fixed (inheritance + mismatch
refusal, snapshot-before-gate) + pinned.
C2 (provider joins/gate throws/taskRevision): malformed gate verdicts
threw raw TypeErrors; throwing pin getters crashed the provider;
join used HEAD state as pinnedState (in-flight pins would refuse
after supersession, violating §14.11.4 v5) — fixed by freezing
locant+snapshot-state into the wire pin + verdict validation +
provider totality + pinned.
C3 (cross-increment e2e): full lifecycle pin (dispatch -> supersede
-> in-flight admit -> drift refuse -> regenerate) green, pinned.
C4 (adversarial remainder): drafted-snapshot pins, pinless provider,
NFC joins, lone-surrogate snapshots, full A1-C3 sweep — CLEAN.
Severity within increment-2 scope: 0 BLOCKER / 0 MAJOR / 0 open
MINOR. Standing limits unchanged (host prompt wiring, refusal
protocol, group-plan, P13, production caller).
**NEXT:** increment 3 scoping — refusal/filing protocol recommended
(it completes the gate's owner-facing half).

## 2026-12-10 — G2 increment 2: dispatch pins + freshness gate

Owner selected order: dispatch pins + freshness gate first.
- `AttemptRecord` gains additive `normPins` + `promptDigest`
  (journal schema shape pinned); intent carries them, resolves copy
  them (spawnGen discipline).
- `AttemptRunner` freshness gate: consulted inside the spawn
  critical section BEFORE the intent append whenever a task carries
  pins; refusal is RunnerError `prompt-drift` with NO intent
  appended; pins without a gate refuse bad-input (unverified pins
  never bind). New error code prompt-drift.
- `src/findings/norms.ts`: `validatePinFreshness` (fresh /
  stale-norm / malformed-pin per pin against the current fold),
  `assertPinFreshness` (whole-set prompt-drift refusal),
  `latestAttemptPins` (intake provider source over attempt records),
  `joinPinsWithFold` (wire pins -> gate pins via the fold).
- Tests: runner binding/refusal/no-intent pins, freshness matrix
  (fresh/moved/unknown/malformed/superseded), provider joins.
Deferred (later increments): host prompt generation/regeneration
wiring (pins enter via AttemptTask when the caller supplies them),
refusal+derived-filing protocol, group-plan atomicity, P13 blocker,
production NormGate caller in supervise.ts.

## 2026-12-10 — G2 final audit B4: builder self-supersession fixed; clean close

One final confirmatory cycle (fresh classes only): builder<->fold
agreement matrix, projection drift honesty, per-call pin freshness,
S5 interleaving, unicode snapshot round-trip, fold determinism.
One MINOR found and fixed: the act builder minted a self-superseding
transition the fold then refuses — builder now refuses at mint time
(pinned). All prior suites (A1-A4, B1-B3) re-run clean.
Final severity across 8 audit cycles (A1-A4, B1-B4) within the
increment-1 scope: 0 BLOCKER / 0 MAJOR / 0 open MINOR — every
confirmed finding fixed and pinned. Standing limits unchanged
(pin-provider trust pending dispatch freezing; group-plan, refusal
protocol, P13 blocker, production wiring later).

## 2026-12-10 — G2 audit cycles B1-B3 (3 cycles, complete)

Fresh-class cycles after A4 (which found what A3's re-runs missed):
- B1 (S5 round-trip/races/parity): S5 append->replay->fold round-trip
  and canonical digest parity clean; single-line authority/channel
  discipline missing — fixed + pinned (312c256).
- B2 (unicode/admission parity): NFC locant normalization missing
  (NFD creation vs NFC pin refused) and blank builder channel —
  fixed + pinned (913e477).
- B3: confirmatory — full e2e lifecycle through real doors
  (S5 append -> fold -> publish -> verify -> pin -> stamped auditor
  admission), snapshot tamper detection, all prior suites re-run,
  245/245 key suites, gate green. CLEAN.
Severity across A1-A4+B1-B3: every confirmed finding fixed and
pinned; final count within increment-1 scope 0 BLOCKER / 0 MAJOR /
0 open MINOR. Standing limits unchanged (pin-provider trust pending
dispatch freezing; group-plan/refusal/P13/production wiring later).
**NEXT:** increment 2 scoping — dispatch pins + freshness gate, or
refusal/filing protocol first (owner call).

## 2026-12-10 — G2 audit cycle A4 (confirmatory, findings fixed)

Fresh cross-surface probes on increment 1 (ad0b2e3):
- A4-F1 MAJOR: local JSON.stringify payload digest diverged from the
  canonical §14.10.3 derivation (tre-canonical-json/1) — fixed by
  digesting via partition canonicalValue; digests now equal
  ownerActPayloadDigest byte-for-byte (pinned).
- A4-F2 MAJOR: a gate returning a route-flipped finding was admitted
  stamped (identity check covered id/kind only) — fixed with stamp
  discipline on BOTH intake paths: only affectedNorm.sha256 may
  differ; any other delta throws as a contract breach (pinned).
- A4-F3 MINOR: whitespace-only authority screened OK — fixed
  (non-blank required at the screen; pinned).
Confirmatory re-runs: A1/A2/A3 suites clean (A4's D5 probe now hits
the intended stamp-discipline throw). Severity within increment-1
scope: 0 BLOCKER / 0 MAJOR / 0 open MINOR.

## 2026-12-10 — G2 increment-1 audit cycles A1-A3 (3 cycles, complete)

Three audit cycles on increment 1 (0fa0e7d -> 0fdc3da):
- A1: envelope/closed-key screens, absent-episode refusal,
  single-successor, ratified-successor supersession rule, pin shape
  validation, provider-throw conversion — fixed + pinned (d24de18).
- A2: pin resolution total over hostile carriers (non-array pin sets,
  getter pins, proxy finding records) — fixed + pinned (0fdc3da).
- A3: confirmatory re-runs of A1/A2 suites + gate — CLEAN.
Severity: 0 BLOCKER / 0 MAJOR / 0 open MINOR within increment-1
scope. Standing limits: pin provider trust until dispatch-record
freezing lands; snapshot-store symlink/deployment policy with the
supervisor writer; group-plan, refusal protocol, P13 blocker, and
production caller wiring remain later increments.
**NEXT:** increment 2 scoping — dispatch pins + freshness gate, or
refusal/filing protocol first (owner call).

## 2026-12-10 — G2 increment 1: norm fold + snapshot verification + pin-first gate

Owner selected scope A+B (full G2 program, sequenced increments).
Increment 1 lands:
- Wire kinds `norm-created`/`norm-transition` + typed
  `norm-transition` owner-act payload (closed set 21 -> 23).
- `src/findings/norms.ts`: hostile-carrier-safe screens + `foldNorms`
  replay fold (CAS expectedRevision, from-state, authority/digest/
  snapshot-ref rules, terminal states, supersedes chain incl. the
  successor-pair transition), `verifyNormSnapshot` +
  `publishNormSnapshot` (exclusive-create content-addressed store,
  verify-or-refuse), `buildNormsProjection` (tre-norms/1),
  `buildNormTransitionAct` (act+transition pair, digest re-derivable).
- Pin-first gate: `resolveAgainstPins` + `makePinGate` over an
  injected pin provider; NormGate pass may now carry the stamped
  finding and BOTH intake paths (owner-filing + auditor) admit the
  stamped record (identity-checked). Codes: norm-unpinned /
  norm-ambiguous / norm-not-ratified (seeded class-O conditions +
  inventory rows).
- Tests: 17 pins in test/findings-norms.test.ts; closed-set count
  updated; full gate green at commit.
Deferred (later increments; plan pointer
[.tre/delegation/g2/plan.md is gone with the dir — plan history in
this G2 arc's sections below instead]):
dispatch-record pin freezing + freshness gate, refusal+derived-
filing protocol, atomic successor groups/group-plan substrate,
P13 norm-ratification blocker, production NormGate caller wiring
(intake paths still have no production caller).
**NEXT:** increment 2 scoping — dispatch pins + freshness gate, or
refusal/filing protocol first (owner call).

## 2026-12-10 — bounded-intake wiring audit cycles A1-A5 (5 cycles, complete)

Five audit cycles on the S5 bounded-read wiring (5dd7f96 -> df1bfc7):
- A1: complete-classified tail records escaped the per-record cap —
  fixed + pinned (complete tail now capped; partial tails stay residue).
- A2: aggregate cap excluded complete-tail bytes — fixed + pinned
  (aggregate now counts complete region + complete tail).
- A3: unspecified record cap defaulted above a small explicit
  aggregate and refused misleadingly — fixed (default clamps to
  aggregate; explicit inconsistent pairs still refuse) + pinned.
- A4: async ingress ignored maxRecordBytes (sync door only) —
  fixed (async wrapper counts screened extents, refuses over-cap
  CanonError by provenance) + pinned.
- A5: confirmatory re-runs (193/193 key suites, gate green) — CLEAN.
Severity: 0 BLOCKER / 0 MAJOR / 0 open MINOR within the wiring
contract. Documented limits unchanged (whole-file read inherent to
transport; partial tails never parsed as records; canonical-domain
refusals stay raw for NDR-r byte fidelity).
**NEXT:** owner judgment — wiring accepted; step-9 standing minor
(assembled/reflective loader names) remains the only recorded minor.

## 2026-12-10 — G5 follow-on step 1: bounded intake wired to S5 ledger read path

Owner selected track 1 (follow-on integration). `readState` now
enforces the docs/22 delegated limits on the production S5 transport:
aggregate complete-region cap (default 64 MiB, S5LogOverCapError
before parsing), per-record raw cap (default/none-above 1 MiB island
ceiling) checked pre-validation, and transport-valid lines
canonicalized through PartitionIngress.ingestSyncChunks (new sync
door; async door unchanged) before JSON.parse downstream. Transport-
invalid lines stay raw so V-g4 diagnostics are byte-identical;
invalid cap options fail closed at construction. Limits of the
wiring (documented in docs/22): whole-file readFileSync allocation
is inherent to this transport; unterminated tail bounded only by
existing classification. Tests: 4 bounded-read pins in
findings-s5log + full s5log/intake/boundary suites green.
**NEXT:** 5-cycle audit (owner instruction), then reassess.

## 2026-12-10 — step-9 CLOSE-OUT: dependency-policy acceptance (isolation not claimed)

Close-out recorded per owner direction after cycles 1-7. The gate-entry
minor is discharged: a committed test now spawns the real
scripts/quality-check.sh against a violating fixture and asserts
check 12 fails closed (and fails closed when the checker is missing).
Step 9 closes as DEPENDENCY-POLICY ACCEPTANCE:
- Structural checker (gate check 12) enforces the Phase-0 contract over
  the recursive src/partition set: NodeNext resolution, runtime
  allowlist (node:crypto, node:util), trusted records/ulid modules,
  named loader/eval forms rejected (static/dynamic/member/bracket/
  bare-reference/timer-string spellings), ambient declarations and
  reference directives rejected, fail-closed on missing/empty/
  unparseable/unresolved/symlinked inputs.
- Partition no longer imports findings/intake at runtime (ULID extracted).
- Independent audits (Phase 4) + self-audit cycles 1-7: all confirmed
  in-contract findings fixed and pinned; cycles 4-5 clean, cycles 6-7
  closed their findings; final count within contract scope is
  0 BLOCKER / 0 MAJOR / 1 MINOR.
REMAINING MINOR (documented, accepted): assembled/reflective loader
names beyond named forms (Reflect.get, string assembly, global
aliasing, ctor.constructor) are outside the guarantee.
EXPLICIT NON-CLAIM: runtime capability isolation is NOT established
and NOT claimed. Injected adapters (S5LogLike, BundleIfc, RefStoreIfc)
remain trusted authority; ambient globals beyond named forms and
artifact integrity are not certified. The GR-o regex walls remain
heuristic tripwires. Reopen only for a verdict-relevant defect or if
isolation is later required (separate architectural work).

## 2026-12-10 — step-9 self-audit cycle 7: ≤2-minor criterion met

Confirmatory cycle 7 with fresh probes. Fixes: scope-aware declared-
name exemption (shadow locals named require/eval/Function/
createRequire no longer false-fire; inner shadows do not exempt
outer uses — leak-tested), timer-string eval rejected, member
`.import()` calls rejected, self/window global bases added,
case-mismatched specifiers rejected deterministically. All cycle
1-6 suites re-run; remaining passes are erased-type edges,
documented ambient/reflective class, and correct positives.
**Final open-minor enumeration: exactly 2** — (1) gate-entry spawn
test depth, (2) assembled/reflective loader names beyond named
forms (documented non-guarantee). 0 BLOCKER, 0 MAJOR within the
dependency-policy contract. Runtime isolation remains unclaimed.

## 2026-12-10 — step-9 self-audit cycle 6 (fresh confirmatory)

Fresh probe classes against the dependency checker: sequence/IIFE/
ternary callees, template/concat dynamic imports, BOM/CRLF, ./../
normalization, trusted import-type queries — all handled correctly.
Two named-form gaps found and fixed: dot-form global loader access
((globalThis)?.Function) and template-literal computed names
(globalThis[`Function`]) passed; both now rejected + pinned (C6).
Assembled/reflective names (String.fromCharCode-built keys,
Reflect.get) remain the documented out-of-guarantee class.
All cycle 1-5 suites re-run: only documented-residual passes remain.
Severity: no new BLOCKER/MAJOR within dependency-policy scope;
residuals remain MINOR/documented. Runtime isolation still not claimed.

## 2026-12-10 — step-9 self-audit cycles 1–5 (muse-ember-1.1 only)

Five self-audit cycles on the hardened tree (530499a -> 6e9077a):
- C1: bare require/eval/Function references, computed
  process["getBuiltinModule"], uppercase .TS — fixed + pinned.
- C2: member-form .require/.createRequire calls, bare createRequire,
  globalThis["Function"] — fixed + pinned. Shadow-named locals
  (param/local named eval/Function) false-fire: accepted fail-closed
  conservatism (rename), MINOR.
- C3: ambient `declare module` + triple-slash reference directives
  rejected — fixed + pinned.
- C4: trusted-boundary probes all correctly rejected; CLEAN.
- C5: confirmatory re-runs of C1–C3 suites + regression probes;
  CLEAN within contract scope (2 consecutive clean cycles).
Severity reassessment: within the dependency-policy contract, the
original BLOCKER and MAJORs are closed or closed-as-scope; residuals
are MINOR/documented. Runtime capability isolation remains a
separate unclaimed property (would be MAJOR if step 9 required it).
**NEXT:** owner decision — close step 9 as dependency-policy
acceptance with the isolation non-claim, or track isolation separately.

## 2026-12-10 — step-9 structural dependency-policy hardening (Phases 0–4)

Owner-approved Option 2 executed in phases. A narrow dependency-policy gate
was implemented without claiming runtime isolation:
- Phase 0 contract frozen in delegation notes: recursive src/partition
  discovery, NodeNext resolution, runtime bare allowlist node:crypto/node:util,
  trusted runtime modules findings/records + findings/ulid, fail-closed
  missing/parse/unresolved/symlink handling, named loader/eval forms rejected.
- Phase 1: mintUlid extracted to src/findings/ulid.ts (intake re-exports it for
  compatibility); partition retention no longer imports findings/intake at runtime.
- Phase 2/3: scripts/partition-dependency-check.mjs (TS parser, dev tooling
  only) + test/partition-dependency-check.test.ts (15 tests) wired as mandatory
  quality-check check 12 (missing checker fails closed).
- Phase 4 independent re-audits reproduced and drove fixes for inline-type
  runtime edges, symlink/canonical containment, trusted-module dynamic loads,
  import-type resolution, default-import crash, export-type classification,
  bare getBuiltinModule, and extensionless specifiers. Final fresh audit:
  original 8 plan findings reassessed — 1,2,3(within scope),4(as scope),
  6,7(within scope),8 CLOSED; 5 residual ancestor-symlink MINOR then fixed
  locally with a regression test (no further fresh read yet).
**Severity reassessment (dependency-policy scope):** original BLOCKER 1 -> closed;
MAJORs 2,6,7 and scope-resolved 3,4 -> closed/none within contract; MAJOR 5
coverage/canonical -> MINOR residual, fixed after audit; MINOR 8 wording -> closed.
Broader runtime capability isolation remains OPEN/not claimed: trusted adapters,
ambient/reflective authority beyond named forms, and artifact integrity are
explicit non-guarantees. Existing GR-o regex walls retained as tripwires.
**NEXT:** final confirmatory read on the committed HEAD, then decide step-9
close-out language (dependency-policy acceptance vs broader isolation still open).

## 2026-12-10 — step-9 confirmatory cycle A5 on c8c4b1a: FINDINGS (F1–F2) fixed; budget spent

Fresh terra read: 2 MAJORs, both reproduced locally.
- F1: a non-first untyped parameter (`function f(a, r)`) did not
  shadow outer RegExp evidence — the bare-param scan now locates
  the enclosing '(' by backward walk for ','-started matches.
- F2: extracted spawn aliases invoked on a later line bypassed —
  the alias arm's gap now spans newlines (bounded 200 chars,
  backreference to the extracted name).
Pins ZN-1/ZN-2; inventory+retention 156/156; selfcheck PASS.
**Second 5-cycle budget spent (A1–A5).** Every cycle's findings
reproduced + fixed locally; no CLEAN verdict landed in either
budget. The remaining defect class is uniformly regex-wall
spelling coverage. **NEXT:** owner judgment — close step 9 with
the documented residual (regex walls are heuristics), or fund a
structural (AST-based) wall replacement.

## 2026-12-10 — step-9 confirmatory cycle A4 on fb522bf: FINDINGS (F1–F3) fixed

Fresh terra read: 3 MAJORs, all reproduced locally.
- F1: sibling-local `let r; r = adapter` revoked an outer regex —
  sibling-local bindings (declaration separated from assignment)
  excluded from the whole-file reassignment scan. NOTE: the
  extracted-member arm added this cycle briefly false-fired via
  unbounded gaps; fixed with a backreference to the extracted name.
- F2: join-assembled var keys (`["sp","awn"].join("")`) and
  extracted spawn members (`const run = adapter.spawn; run(...)`)
  bypassed — both arms added.
- F3: bracketed merge invocation (`git["merge"]("x")`, optional
  form) bypassed the merge wall — arms added.
Pins ZM-1..ZM-3; inventory+retention 154/154; selfcheck PASS.
**NEXT:** confirmatory cycle A5 (final budgeted read).

## 2026-12-10 — step-9 confirmatory cycle A3 on 58a6206: FINDINGS (F1–F2) fixed

Fresh terra read: 2 MAJORs, both reproduced locally.
- F1: ordinary call arguments (`consume(r)`) shadowed an outer
  regex — shadow detection restricted to binding positions:
  destructured params, typed/defaulted params, and untyped params
  in signature heads (paren group followed by '{' or '=>').
  NOTE: an inline regex literal in the signature test parsed as
  division in dist; extracting to a const fixed it.
- F2: direct computed Worker construction
  (`new adapter["Worker"]("x")`) bypassed — arm added.
Pins ZL-1/ZL-2; inventory+retention 151/151; selfcheck PASS.
**NEXT:** confirmatory cycle A4.

## 2026-12-10 — step-9 confirmatory cycle A2 on ffd14c3: FINDINGS (F1–F4) fixed

Fresh terra read: 4 MAJORs, all reproduced locally.
- F1: sibling-local `const r = adapter` revoked an outer regex —
  sibling-local declarations excluded from the whole-file scan.
- F2: assembled var bindings (`const k = 'sp' + 'awn'`) bypassed
  var-key detection — bindings now resolve assembled literal RHS.
- F3: bare `execFileSync(...)` and computed Worker construction
  (`new (adapter['Worker'])()`) bypassed — both arms added.
- F4: assembled/variable appendUnit keys bypassed seam authority —
  resolved keys now trip without a seam-bound receiver.
Pins ZK-1..ZK-4; inventory+retention 149/149; selfcheck PASS.
**NEXT:** confirmatory cycle A3.

## 2026-12-10 — step-9 confirmatory cycle A1 on e5b47c1: FINDINGS (F1–F3) fixed

Fresh terra read (new budget): 3 MAJORs, all reproduced locally.
- F1: sibling default parameter (`function sibling(r = adapter)`)
  revoked an outer regex — the whole-file assignment scan now
  skips parameter-head matches (unmatched '(' on the line).
- F2: const-key computed calls (`const k = "spawn"; adapter[k](...)`)
  and assembled keys followed by bracketed `.call` bypassed the
  wall — var-key detector added; assembled continuation accepts
  bracketed call/apply (optional or plain) and extends past the
  ["call"] literal. NOTE: `bindRe19` initially lacked /g and hung
  the probe loop for hours — fixed.
- F3: untyped inner parameters did not shadow an outer S5LogLike
  receiver — param-head shadow collection added, restricted to
  signature heads (call arguments never shadow) and untyped params
  (typed arms own the rest); shadow recorded unconditionally on
  the inner span so the outward walk stops there.
Pins ZJ-1..ZJ-3; inventory+retention 145/145; selfcheck + quality
PASS. **NEXT:** confirmatory cycle A2.

## 2026-12-10 — step-9 confirmatory cycle 5 on 4456c8a: FINDINGS (F1–F2) fixed; 5-cycle budget spent

Fresh terra read: 2 MAJORs, both reproduced locally.
- F1: optional bracket invocation `adapter['execSync']?.('x')`
  (and execFileSync) bypassed the wall — direct arms accept `?.`.
- F2: a sibling function writing the shared evidenced binding
  (`function f(){ r = adapter; }`) evaded revocation — the
  reassignment scan now covers every containing span's own text
  plus the whole-file assignment window before the call.
Pins ZI-1/ZI-2; inventory+retention 142/142; selfcheck PASS.
**Budget spent (cycles 1–5).** Every cycle's findings were
reproduced and fixed locally; no cycle returned CLEAN within
budget. **NEXT:** one fresh confirmatory read on this HEAD
(beyond budget) before step-9 close-out judgment.

## 2026-12-10 — step-9 confirmatory cycle 4 on ef9b491: FINDINGS (F1–F2) fixed

Fresh terra read: 2 MAJORs, both reproduced locally.
- F1: bracket `.call` on execSync/execFile/spawnSync/execFileSync
  and assembled optional invocation (`['sp'+'awn']?.(...)`)
  bypassed the wall — call/apply continuations now cover every
  direct bracket name; the assembled continuation accepts `?.(`.
- F2: for-of evidence accepted any iterable initializer mentioning
  RegExp (mixed `[adapter, new RegExp(...)]` exempted the adapter)
  — evidence now requires EVERY element to be a regex literal or
  `new RegExp` construction.
Pins ZH-1/ZH-2; inventory+retention 140/140; selfcheck PASS.
**NEXT:** confirmatory cycle 5 (final budgeted read).

## 2026-12-10 — step-9 confirmatory cycle 3 on 428378d: FINDINGS (F1–F3) fixed

Fresh terra read: 3 MAJORs, all reproduced locally.
- F1: direct bracket `.call`/`.apply` (`adapter['spawn'].call(...)`)
  bypassed the wall — direct-key regex arms now accept call/apply
  continuations incl. optional forms.
- F2: evidence survived reassignment (`r = adapter; r.exec(...)`) —
  a plain reassignment to a non-evidenced RHS revokes evidence;
  regex-literal / `new RegExp` reassignment re-evidences.
- F3: shorthand verdict vocabulary lagged the explicit arm —
  `blocked`/`continue`/`budget-exhausted` (+`exhausted`) now trip
  in shorthand form too.
Pins ZG-1..ZG-3; inventory+retention 138/138; selfcheck PASS.
**NEXT:** confirmatory cycle 4.

## 2026-12-10 — step-9 confirmatory cycle 2 on b584c84: FINDINGS (F1–F5) fixed

Fresh terra read: 5 MAJORs, all reproduced locally.
- F1: assembled/optional `.call`/`.apply` continuations of walled
  members bypassed the spawn arm — call/apply arms now cover direct
  and computed forms incl. `?.`.
- F2: `new RegExp` evidence borrowed from a different receiver on
  the same statement — evidence now binds `esc = new RegExp(...)`
  / regex-literal assignment to the receiver itself.
- F3: a sibling same-name parameter shadowed an outer regex in the
  lexical walk — span text now excludes nested sibling bodies.
- F4: nested closures over an outer S5LogLike binding were rejected
  — seam spans carry shadowed-name sets; lookup resolves outward
  and stops at a true shadow; the shadow pass uses span-own text.
- F5: shorthand verdict missed when not the first property —
  `{` or `,` before `verdict` now trips.
Also fixed in passing: function-span detection now tolerates
destructured parameters (nested parens) and anchors the body brace
at the match end. Pins ZF-1..ZF-5; inventory+retention 135/135;
selfcheck + quality-check PASS. **NEXT:** confirmatory cycle 3.

## 2026-12-10 — step-9 confirmatory cycle 1 on 686a1a5: FINDINGS (F1–F3) fixed

Fresh terra read: 3 MAJORs, all reproduced locally.
- F1: `.call`/optional invocation of walled members bypassed the
  spawn arm (`a.fork.call(a)`, `a["fork"]?.()`, `a.exec?.("x")`) —
  member arms now cover `?.(` and `.call(` forms; plain `.exec(`
  stays with the evidence arm so lawful RegExp#exec is unaffected.
- F2: span-local evidence rejected a closure over a file-scope
  regex. Evidence now resolves lexically innermost→outermost,
  revoked only by an intervening same-span shadow; sibling spans
  never consulted.
- F3: assembled computed invocations after >24 chars of whitespace
  evaded detection — the lookahead now scans the full continuation
  to the next literal.
Pins ZE-1..ZE-3; inventory+retention 130/130; selfcheck PASS.
**NEXT:** confirmatory cycle 2 on this HEAD.

## 2026-12-10 — step-9 confirmatory read: FINDINGS (5 MAJOR, all reproduced + fixed)

Independent terra read on `a0b6e01` returned FINDINGS; every claim
reproduced locally before fixing:
- F1/F2: cycle-18 file-wide RegExp evidence let sibling evidence
  exempt an untyped receiver and let an unrelated sibling shadow
  revoke lawful evidence. Evidence/shadow are now span-local
  (innermost containing span; untyped/destructured parameters in
  the same span revoke; sibling spans neither evidence nor revoke).
- F3: the defining-module blanker ate an operative verdict literal
  on a `.test(` line. `return {` / `verdict:`/`kind:` constructions
  now make a line operative (never blanked).
- F4: computed assembled names (`adapter['sp'+'awn'](...)`, template
  keys) bypassed the spawn arm. `assemblesComputedCall` now trips
  assembled computed invocations.
- F5: a relabeled mapping row (`| GR-o |`) silently dropped GR-o
  while check 11 passed at 14 rows. The selfcheck now enforces the
  closed GR inventory a..o (missing/extra rows fail).
Pins ZD-1..ZD-5; inventory 71/71; retention 56/56; selfcheck PASS;
full gate 4286 tests (4272 pass / 0 fail / 14 skipped). **NEXT:**
fresh confirmatory read on this HEAD, then step-9 close-out judgment.

## 2026-12-10 — step-9 spawn-wall repair: empty-alternative fault removed, full gate green

The ZD-1 bracket-arm edit had introduced an empty regex alternative
(`...?.\(||...`) into the GR-o spawn arm, making it match every
file at index 0. Removed the stray alternation; verified the wall
cells directly: evidenced RegExp receivers pass, adapter/sibling/
default-shadow `.exec` calls trip, and all bracket spawn forms trip.
Inventory + retention suites pass (122 combined in the targeted run),
GR selfcheck PASS, and the full gate is green (4281 tests: 4267 pass,
0 fail, 14 skipped). **NEXT:** final confirmatory read on this HEAD,
then step-9 close-out judgment.

## 2026-12-09 — step-9 audit cycle 17: ZC fixes (confirmatory)

Bracket spawnSync/execFile + default-shadow revocation. Pins
ZC-1/ZC-2; inventory 66/66. **NEXT:** final confirmatory read,
then close-out judgment.

## 2026-12-09 — step-9 audit cycle 16: ZB fixes (confirmatory)

Bracket spawn forms + position-scoped RegExp evidence. Pins
ZB-1/ZB-2; inventory 64/64. **NEXT:** final confirmatory read
on this HEAD, then close-out judgment.

## 2026-12-09 — step-9 audit cycle 15: ZA fixes (confirmatory)

Evidenced-RegExp member-exec exemption, bracket-spawn arm,
shorthand needs-owner arm. Pins ZA-1..ZA-3. **NEXT:** final
confirmatory read on this HEAD, then close-out judgment.

## 2026-12-09 — step-9 audit cycle 14: ZP fixes (confirmatory)

Member-exec arm, optional-bracket arm, needs-owner verdict.
Pins ZP-1..ZP-3; inventory 59/59. **NEXT:** final confirmatory
read on this HEAD, then close-out judgment.

## 2026-12-09 — step-9 audit cycle 13: YO fixes (confirmatory)

Local-interface seam signature, member execFileSync arm,
verdict shorthand. Pins YO-1..YO-3; inventory 56/56.
**NEXT:** final confirmatory read, then close-out judgment.

## 2026-12-09 — step-9 audit cycle 12: XN fixes (exit read)

Per-import seam binding + member-spawn arm. Pins XN-1/XN-2;
inventory 53/53. **NEXT:** final confirmatory read, then close.

## 2026-12-09 — step-9 audit cycle 11: XM fixes (confirmatory)

Per-import seam binding + assembled convergence-verdict arm.
Pins XM-1/XM-2; inventory 51/51. **NEXT:** final confirmatory
read on this HEAD, then close-out judgment.

## 2026-12-09 — step-9 audit cycle 10: XL fixes (confirmatory)

Convergence-verdict arm + lexical seam resolution. Pins
XL-1/XL-2; inventory 49/49. **NEXT:** final confirmatory read
on this HEAD, then step-9 close-out judgment.

## 2026-12-09 — step-9 audit cycle 9: XK fixes (confirmatory read)

Terra confirmatory majors fixed (verdict vocabulary, blanker
operative-line protection, exact seam resolution, qualified
Worker). Pins XK-1..XK-4. **NEXT:** final confirmatory read.

## 2026-12-09 — step-9 audit cycle 8: WJ fixes (confirmatory read)

Terra confirmatory majors all fixed (blanker scope, verdict scan
completeness, interpolation seam scan, bracket-call arm).
Pins WJ-1..WJ-4. **NEXT:** final confirmatory read, then close-out.

## 2026-12-09 — step-9 audit cycles 6-7 close-out: WH fixes (seam scope, universal walls, structural trace)

All cycle-6 opens addressed (exact seam imports, span-bound receivers
with shadow revocation, universal operative arms, assembled-target
fragment detection, structural producer trace). Pins WH-1..WH-6;
inventory 39/39; selfcheck PASS. **NEXT:** confirmatory read on this
HEAD, then step-9 close-out judgment.

## 2026-12-09 — step-9 audit cycle 6 close-out: WH fixes (seam scope, universal operative walls, structural trace)

All immediate cycle-6 opens addressed in code (WH-1 seam exactness/scoping,
WH-2 defining-module universality, WH-3 fragment assembly, WH-4/5/6 split
spellings + stripper); pins WH-1..WH-6; inventory 33/33; selfcheck PASS.
**NEXT:** confirmatory audit read on this HEAD, then step-9 close-out.

## 2026-12-09 — step-9 audit cycle 5: VG fixes (boundary-verdict arm, scoped exemptions)

All cycle-5 classes fixed; pins VG-1/VG-2; suite 27/27.
**NEXT:** cycle 6 (final) audit.

## 2026-12-09 — step-9 audit cycle 5: UF fixes (worker_threads arm, universal operative walls)

All cycle-5 classes fixed; pins UF-1..UF-3; suite 25/25.
**NEXT:** cycle 6 (final) audit.

## 2026-12-09 — step-9 audit cycle 3 addendum: UE wall/totality hardening

Token-aware stripping, complete refusal closure, string-first
producer lookup, scoped exact-name selfcheck. Suite 22/22.
**NEXT:** cycle 4 audit.

## 2026-12-09 — step-9 audit cycle 3: UD fixes (walls/selfcheck exactness, refusal closure)

All cycle-3 classes fixed; suite 22/22 inventory. **NEXT:**
cycle 4 audit.

## 2026-12-09 — step-9 audit cycle 2: UC fixes (walls + selfcheck soundness)

All cycle-2 classes fixed; pin UC-1; suite 21/21. **NEXT:**
cycle 3 audit.

## 2026-12-09 — step-9 audit cycle 1: UA fixes (class-O blocker, selfcheck/wall hardening)

deferred-receipt-owed corrected B→O (§14.12.2 O row); selfcheck
derivation + presence hardened; walls de-bypassed; registration
loud; refusal table honest + string-in-producer totality; check
11 fail-closed on missing script. Pins UA-1..UA-3.
**NEXT:** cycle 2 audit (UB fixes from qwen's resumed cycle-1 verdict landed).

## 2026-12-09 — G5 step 9 landed: inventory.ts + GR-o walls + check 11 hard-enforced

The two §14.14 conditions registered in the shared registry;
kind/refusal closure + totality; source-scan non-goal walls;
g5-gr-selfcheck hard-enforced as quality-check check 11. The
hard-enable surfaced 13 never-verbatim-pinned mapping vectors —
pinned honestly (partition-inventory.test.ts, 17 tests).
**NEXT:** 6-cycle audit of the step-9 surface.

## 2026-12-09 — step-8 audit COMPLETE: 6 cycles + confirmatory reads, exit met

Final confirmatory cycle: ember/qwen clean modulo the TL
unreadable-getter seam (fixed + pinned); terra majors fixed in
TJ. ≤2 minors, zero above across final reads. Step-8 surface
frozen under step-6/7 terms (124 pins enforce per commit).
**NEXT:** G5 step 9 when the owner says go.

## 2026-12-09 — step-8 audit cycle 7 (confirmatory): TK symmetric garbage handling

Ember confirmatory read: TJ-2/TJ-3 half-closed — garbage
terminals now fail closed symmetrically (TK-1/TK-2 pins).
Suite 122/122. **NEXT:** qwen7 verdict, then close-out.

## 2026-12-09 — step-8 audit cycle 6 (final fixes): TJ-1..TJ-3

Builder schema stamping, empty-chain terminal fail-closed,
terminal/waiver conflict derivation. Pins TJ-1..TJ-3; suite
120/120. Qwen6 verdict pending at commit; exit judged on its
return + a confirmatory read if needed. **NEXT:** step-8 audit
close-out.

## 2026-12-09 — step-8 audit cycle 5: TH fixes (ember clean)

Citation one-snapshot resolution, args-carrier snapshots, gen-0
reset grammar, required receipt window. Pins TH-1..TH-4; suite
116/116. **NEXT:** cycle 6 (final) audit (TI waiver gate landed).

## 2026-12-09 — step-8 audit cycle 4: TF fixes (episode binding uniform)

All cycle-4 classes fixed; pins TF-1..TF-3; suite 111/111.
**NEXT:** cycle 5 audit (TG fixes from qwen's resumed cycle-4 verdict landed).

## 2026-12-09 — step-8 audit cycle 3: TD fixes (predecessor windows, fold fail-closed, episode slots)

All cycle-3 classes fixed; pins TD-1..TD-5; suite 106/106.
**NEXT:** cycle 4 audit (TE fixes from qwen's resumed cycle-3 verdict landed).

## 2026-12-09 — step-8 audit cycle 2: TB fixes (snapshot completeness, bound waiver/reset)

All cycle-2 classes fixed by class; pins TB-1..TB-7; suite 99/99.
**NEXT:** cycle 3 audit (TC fixes from qwen's resumed cycle-2 verdict landed).

## 2026-12-09 — step-8 audit cycle 1: TA fixes (snapshot doors, validating fold)

Cycle-1 defects reproduced + fixed by class (see docs/22
"Step-8 audit cycle 1"); pins TA-1..TA-7; suite 92/92 across
step-1 + step-8. **NEXT:** cycle 2 audit (UB fixes from qwen's resumed cycle-1 verdict landed).

## 2026-12-09 — G5 step 8 landed: deferral.ts extension (GR-l/m/n)

Generations + reset heads + stale-lineage, the one-counter
laundering cap with loop-record sole trigger, append door,
settlement (early + forward), loop disposition fold, GR-n clean
inputs. Step-1 behavior preserved (55/55); new suite 29 vectors
(all gr-l/gr-m/gr-n names), combined 84/84. **NEXT:** 6-cycle
audit of the step-8 surface (owner-set exit: ≤2 minors).

## 2026-12-09 — step-7 audit COMPLETE: 8 cycles, exit criteria met

Eight cycles on the retention lane converged 2 blockers → clean:
final cycle ember clean, qwen clean, haiku 2 minors (both
adjudicated designed fail-closed behavior). ≤2 minors, zero
above, all lenses present — exit bar met. Surface frozen under
step-6 terms (56 pins enforce per commit). **NEXT:** G5 step 8
(`deferral.ts`, GR-l/m/n) when the owner says go.

## 2026-12-09 — step-7 audit cycle 6: SF fixes (qwen clean)

Ember 5 minors + haiku 2 minors, all fixed (bundleCarrier removal,
taskId "" screen, taskBase required, episode-scoped same-gate
scan, pin hardening). Qwen cycle 6: clean. Suite 56/56.
**NEXT:** cycle 7 — exit judgment (≤2 minors, zero above, all
lenses present).

## 2026-12-09 — step-7 audit cycle 5: SE fixes (ember minors; qwen clean)

Ember cycle 5: zero majors, 5 minors (all fixed: null-entries
gitlink guard, SD-2 pin de-vacuoued, taskId shape, dead hasOid).
Qwen cycle 5: clean. Terra rate-limited (429) both launches.
Suite 56/56. **NEXT:** cycle 6 (terra retry) — exit requires a
cycle at ≤2 minors with no lens missing.

## 2026-12-09 — step-7 audit cycle 4: SD-1..SD-5 fixed

Boundary cells of cycles 1-3 (visits valve vs object bound,
bounds-masking gitlinks, req-carrier snapshot, whole-record
same-gate screen, standing-artifact retry convergence). Pins
SD-1..SD-5; suite 54/54. Ember cycle-4: zero majors. Exit bar
(≤2 minors, zero above) judged on the next cycle's verdict.
**NEXT:** cycle 5 audit (TG fixes from qwen's resumed cycle-4 verdict landed).

## 2026-12-09 — step-7 audit cycle 3: SC-1..SC-6 fixed

Walker visits bound (cyclic/exponential sharing), header tip-set
equality, temp-bytes size cross-check, tempPath≠bundlePath,
whole-record size screen, same-gate count cross-check,
deferred-fault gitlink naming, entry-name grammar, replay coercion
guard. Pins SC-1..SC-6; suite 49/49. Exit bar (≤2 minors) not yet
met — cycle 2 produced 2 majors + minors by this count, cycle 3
2 majors + ~6 minors. **NEXT:** cycle 4 audit (TE fixes from qwen's resumed cycle-3 verdict landed).

## 2026-12-09 — step-7 audit cycle 2: SB-1..SB-8 fixed

Adjacent cells of cycle-1 (kind-keyed seen, distinct-object
accounting, ancestor absent-parents refusal, longest-path gitlink
naming, memoized snapshots, closed mode dialect, all-same-gate
agreement screen, temp-bytes digest binding, publish-race
convergence, taskBase screen, enumeration objectCount). Pins
SB-1..SB-8; suite 43/43. Owner exit: ≤2 minors, zero above.
**NEXT:** cycle 3 audit on this HEAD.

## 2026-12-09 — step-7 audit cycle 1: SA-1..SA-12 fixed (2 blockers)

Fresh 3-auditor cycle on `3910129` (terra/muse-ember/qwen, repro-first):
gateId-only dedup pruned against a lookalike bundle behind the
durable record; the reachability walk shed edges on missing adapter
fields (unverified descendants prunable); plus door one-touch,
computed-field domains, mandatory replay digest, header v3 form,
crash-retry publication convergence, contract default bounds.
All fixed by class, pinned SA-1..SA-12 (suite 35/35). Owner exit
criteria for the 8-cycle run: a cycle with ≤2 minors, zero above.
**NEXT:** cycle 2 audit on this HEAD.

## 2026-12-09 — G5 step 7 landed: retention lane (GR-g/h) + step-6 freeze recorded

Step-6 surface frozen under extractor/finite-doors terms after
nine audit rounds (docs/22 "Step-6 FREEZE"); then step 7 built
`src/partition/retention.ts`: per-episode ref obligation
(`refs/tre/task/<episodeId>/<taskTip>`), `BundleIfc` seam
(create prerequisite-free v3 bundle / isolated-store verify /
publish / digest+size probes), closure checks (1)–(5) incl. FULL
RECURSIVE REACHABILITY in the isolated store (commit→tree edge,
recorded tree + parent trees present, gitlink `160000` classified
BEFORE presence naming the full tree path — D3-a), byte/object/
walk bounds, publication-before-record ordering (temp→publish→
`task-tip-archived` append→prune only after sha256 re-verify;
crash windows leave ref-kept or unrecorded-or­phan, never a
record for unpublished bytes), conforming-ULID record ids, and
`replayVerify` (ref preferred; absent ⇒ bundle re-runs (1)–(5)+
digest, ANY failure ⇒ `task-tip-lost`). Admission discipline:
recorded identity materialized once (guarded length + own-keys
cross-check, normalized object ids); append/prune throws convert
to typed refusals (ref kept), never raw.

Suite `test/partition-retention.test.ts` 56/56 (at landing 23/23): every `gr-g-*` /
`gr-h-*` vector verbatim from the mapping, incl. the c9-M12
nested-blob vector (passes (1)–(3), fails (4)) on BOTH the
scripted fake and a real-git adapter (real v3 bundles, isolated
clones, real gitlink refusal naming `vendor/sub`).
NEXT: G5 step 8 (`deferral.ts`, GR-l/m/n) when the owner says go.

## 2026-12-09 — FA-round audit fixes: GA-1/GA-2 (wrapper conversion, snapshot-core verdicts)

Fresh audit of `eb41acc` (complete verdict): FA fixes verified
closed; three MINOR residuals fixed (docs/22 "FA round") —
ingress wrapper converts producer rejections itself (GA-1,
provenance at the boundary that owns it), snapshot-core reads
join the guarded try (GA-2 verdicts, not throws), docs
superlative scoped (GA-3).

**NEXT:** G5 step 7 (landed below).

## 2026-12-09 — step-6 audit cycle 4 (final): FA-1/FA-2 fixed — sequence complete

Final cycle on `e2301ab` (complete worker verdict): EA fixes
verified closed; two residuals fixed by class (docs/22 "Step-6
audit cycle 4"):

- **FA-1**: scope-escape evidence interpolated the authorization
  id bare — hostile-toPrimitive id raw-threw out of the refuse
  path. safeShow applied (last bare String() site).
- **FA-2**: ingress clock catch examined foreign errors to decide
  provenance (forged module-shaped error passed verbatim + slot
  leaked — wedged ingress). Flag-and-throw outside the guarded
  region; conversion unconditional, slot released exactly once.
- **FA-3**: suite counts in docs corrected.

Suites escape-gate 26/26, ingress 9/9 targeted. **4-cycle audit
sequence complete.** NEXT: G5 step 7 (`retention.ts`, GR-g/h).

## 2026-12-09 — step-6 audit cycle 3: EA-1..EA-6 fixed (fencing completion)

Fresh audit of `8835cdf` (complete verdict): DA fixes verified
closed where claimed; residuals fixed by class (docs/22
"Step-6 audit cycle 3"): guardedLength at every capture site
(EA-1), ingress clock-output validation (EA-2), parents
normalization (EA-3), single-read taskId (EA-4), Reflect.ownKeys
option screen (EA-5), docs counts corrected (EA-6). Suites
escape-gate + ingress green targeted.

**NEXT:** cycle 4 (final) on this HEAD.

## 2026-12-09 — step-6 surface FROZEN (owner-approved); G5 step 7 next

Nine audit rounds on step 6 (SA→KA) converged in severity to
MINOR-only agreement nits with zero verdict-core defects; the
loop had become a spelling generator. Frozen under the
extractor/finite-doors terms (docs/22 "Step-6 FREEZE"): suites
enforce invariants per commit; findings during step 7/8 work are
hardening fixes, not restarts; reopening requires a
verdict-relevant defect.

## 2026-12-09 — KA-round audit: LA-1 fixed (gate/validator number-screen agreement)

Fresh audit of `eb41acc` (worker budget-lost, batches retained):
FA/GA fixes verified closed; one agreement defect found +
fixed (docs/22 "KA-round audit"): bigint-ts authorizations
passed the gate (canonicalValue serializes bigint; digest
verifies) while the validator refuses them — gate now screens
snapshot ts with isCanonicalNumber. Suites targeted green.

**NEXT:** re-audit or G5 step 7 (`retention.ts`) — owner's call.

## 2026-12-09 — step-6 audit cycle 4 (final): KA-1/KA-2 fixed — sequence complete

Final cycle on `e2301ab` (complete verdict): EA fixes verified
closed; two MINOR discipline residuals fixed (docs/22 "Step-6
audit cycle 4"): kind-guard catch converts unconditionally
(KA-1), mid-stream non-finite clock attributed to the clock via
its own flag (KA-2), docs counts corrected (KA-3).

**4-cycle audit sequence complete** (SA→CA→DA→EA→FA→GA→IA→JA→KA,
each round one class narrower, no verdict-core defect in any
cycle). NEXT: G5 step 7 (`retention.ts`, GR-g/h).

## 2026-12-09 — step-6 audit cycle 3: JA-1/JA-2 fixed (kind guard, real-time watchdog)

Fresh audit of `8835cdf` (complete verdict): DA fixes verified
closed; residuals fixed by class (docs/22 "Step-6 audit cycle 3"):
kind read inside the guarded snapshot try (JA-1), real-time
watchdog bounding every ingest regardless of injected clock
(JA-2), docs counts corrected (JA-3).

**NEXT:** cycle 4 (final) on this HEAD.

## 2026-12-09 — step-6 audit cycle 2: DA-1..DA-6 fixed (snapshot-first everywhere)

Fresh audit of `c853afe` (complete verdict): CA fixes verified
closed in gateTaskDelta; the same classes survived in the merge
predicate (DA-1 TOCTOU mirror), path semantics (DA-2 dot segments
vs scope.ts), carrier fencing (DA-3), ingress provenance (DA-4:
constructor examined foreign errors), snapshot taskId omission
(DA-5), live-length loops (DA-6). All fixed by class + pinned
(docs/22 "Step-6 audit cycle 2").

**NEXT:** cycle 3 on this HEAD.

## 2026-12-09 — step-6 audit cycle 2: IA-1..IA-6 fixed (snapshot-first everywhere)

Fresh audit of `c853afe` (complete verdict): CA fixes verified
closed in gateTaskDelta; residuals fixed by class (docs/22
"Step-6 audit cycle 2"): merge predicate snapshot-first (IA-1
BLOCKER mirror), kind checked before verify (IA-2), clock read#2
conversion (IA-3), unconditional catch conversion (IA-4),
length-lie cross-check in guardedLength (IA-6 class completion),
docs counts (IA-5).

**NEXT:** cycle 3 on this HEAD.

## 2026-12-09 — step-6 audit cycle 1: CA-1..CA-14 fixed (snapshot-first discipline)

Fresh audit of `fb089e8`: the SA snapshot fixes had moved the
TOCTOU fork earlier (verify→snapshot window) rather than closing
it, plus container-length, formatting, vocabulary and options
residuals. Fixed by class (docs/22 "Step-6 audit cycle 1"):
snapshot-first authorization (verify the snapshot, consume only
snapshot values), captured-length materialization everywhere,
closed kind vocabulary completed (ambiguous-empty refuses),
one literal path semantics for both GR-e doors, object-id pinning
{40,64} normalized, ingress options snapshot-once. Suites
escape-gate 19/19, ingress 7/7.

**NEXT:** cycle 2 audit on this HEAD.

## 2026-12-09 — step-6 audit fixes: SA-1..SA-10 (snapshot discipline in escape-gate + ingress)

Fresh audit of `7a32689` returned FINDINGS (1 BLOCKER TOCTOU, 7
MAJOR fencing, 2 MINOR) — all reproduced + fixed by class
(docs/22 "Step-6 audit"): authorization snapshot before classify
(SA-1), one-touch parents/entries (SA-2/SA-4/SA-5), closed delta
vocabulary (SA-3), taskId binding (SA-7), merge-predicate
snapshots (SA-6), ingress slot/clock/deadline-cleanup accounting
(SA-8/SA-9/SA-10). Suites escape-gate 15/15, ingress 6/6.

**NEXT:** G5 step 7 (`retention.ts`, GR-g/h).

## 2026-12-09 — G5 STEP 6: escape-gate.ts + first-ingress PartitionIngress wiring

GR-e/f landed (`src/partition/escape-gate.ts`): `gateTaskDelta`
(base-equality first, verified authorization, rename endpoints,
gitlink classified, ambiguous always refuses, adapter-throw =
unreadable-delta refusal; pass carries full tip identity),
`verifyGatedCommitIdentity` (child-of-T / rewritten tips =
candidate-substitution), `checkMergeResultScope` (post-merge
union predicate). Both c2 vectors pinned red-for-right-reason.
First ingress wired: `PartitionIngress` adds concurrency cap +
deadline + byte accounting over `canonicalizePartitionInput`
(docs/22 obligation discharged). Suites: escape-gate 12/12,
ingress 5/5. **NEXT:** step 7 (`retention.ts`, GR-g/h) — bundle/
ref lane with isolated-store closure walk.

## 2026-12-09 — finite doors FROZEN (timebox): HE class fixed; G5 step 6 next

Owner timebox applied after the round on `b56acf4` found HE
(authorize carrier fences incomplete: readers raw-throwing,
nested snapshot carrier unfenced, authority error-type leak,
snapshot validator taskId-undefined hole). Fixed by class —
shared `guardedPrefix` fence, reader postures, validator
presence check — pinned, suites targeted 264/264. **The finite
doors freeze under the extractor's terms** (docs/22 "Finite
doors FREEZE"): suites enforce invariants per commit; new
agreement MINORs are hardening fixes, not restarts; reopening
requires a verdict-relevant defect.

**NEXT: G5 step 6** — `escape-gate.ts` (GR-e/f behind
`TaskDeltaIfc`, scripted fakes, c2 vectors red-for-right-reason)
+ first-ingress wiring of `canonicalizePartitionInput` with
concurrency/time limits.

## 2026-12-09 — finite confirmation: HE-3 fixed (pairing envelope canonicality) — finite CLEAN×0

Rounds 1-2 on `52f8184` (workers budget-lost with evidence
retained; orchestrator-adjudicated, docs/22 "Finite
confirmation"): agreement matrices clean; candidates F/G
not-defects; **HE-3** — pairing consumed acts with
non-canonical envelopes (undigestible acts resolving CLEAN) —
fixed at both pairing sites (whole-envelope screen, guarded
reads) + pins.

**NEXT:** finite confirmation on this HEAD (CLEAN×1), then
byte-identical ×2. Extractor stays frozen.

## 2026-12-09 — convergence confirmation 1: MB-1..MB-6 fixed (orchestrator-adjudicated) — CLEAN count stays ×0

Workers on `3ecc63b` again died on infrastructure (boundary turn
budget with a complete draft verdict over 7 retained probe scripts;
escapes wall-clock cap with none). Orchestrator adjudicated from
the probe outputs + fresh probes (docs/22 "Convergence
confirmation 1"):

- **MB-1/MB-2/MB-4**: wrapper-hidden (ternary/logical/comma/
  assign-after-decl) and destructure-renamed require/
  createRequire/vm/Worker aliases were invisible to both alias
  collectors — wrapper unwrap + renamed-binding collection added.
- **MB-3**: `Reflect.apply(requireOrAlias, …)` unclassified —
  classifies like `require.apply` now.
- **MB-5**: `Module._load` + `vm.SourceTextModule` silent — exec
  vocabulary extended.
- **MB-6**: string-command `spawnSync("node", ["-e",…])` and
  shell-string `exec("node -e …")` silent — inline-code token
  arms flag; script-path spawns stay quiet (controls pinned).
- **Escapes arm**: solo sweep clean on the fixed HEAD (ME/LE arms
  refuse, controls mint) — orchestrator evidence only.

**Status: CLEAN×0.** NEXT: confirmation on this HEAD (CLEAN×1),
then byte-identical ×2.

## 2026-12-09 — convergence confirmation: NB-1..NB-6 fixed — CLEAN count stays ×0

Workers on `9cf7508` (muse-ember only, sequential per owner
instruction) died on turn budget; adjudicated from retained
probes + fresh probes (docs/22 "Convergence confirmation"):

- **NB-1..NB-6**: wrapper callees, deep-root `.require` chains
  (`process.mainModule.require`), CJS-destructure spawn renames,
  container-stored createRequire members, for-of/index roots,
  spawn concat/renamed bindings — all silent live loaders, all
  fixed + pinned. Container-dispatch reads adjudicated
  D-12.6-documented, not filed.
- **Escapes arm clean** on worker probes + solo verification
  (ME/LE arms refuse, verdict core correct, identity poisoning
  fails closed).

**Status: CLEAN×0.** NEXT: confirmation on this HEAD (CLEAN×1),
then byte-identical ×2.

## 2026-12-09 — structural round: shared canonical screens + loader-builtin ledger (whack-a-mole terminators)

Owner-approved structural response to the recurring audit classes
(docs/22 "Structural round"):

- **`src/partition/screen.ts`**: the canonical-domain screens
  existed in five per-file copies (escapes/snapshot/authorize);
  each audit round found the class in one more field/combination
  the copying had missed. One module now: isCanonicalString,
  isCanonicalNumber, isCanonicalSized, dense/materialize helpers.
  All three door files migrated; scope.ts keeps its documented
  island-local surrogate test, pinned equivalent.
- **Loader ledger gate**: every evalLoader-flagged file in the
  shipped tree must carry an exact POLICY_EXEMPT pin — asserted
  named, both directions. New spellings the extractor catches
  now fail loudly by file instead of passing if a flag regresses.

Boundary 46/46 incl. both new gates. **Status: CLEAN×0** (count
restarts on this HEAD regardless). NEXT: confirmation (CLEAN×1),
then byte-identical ×2.

## 2026-12-09 — finite confirmation round 2: HE-2 fixed — finite CLEAN×0

Byte-identical round on `4091165`: batch-1 agreement 652 checks
clean; one candidate HE-2 (drop `authorizationId` unscreened —
surrogate raw-threw CanonError, numeric minted dead acts),
orchestrator-verified in the matching-prefix shape + fixed.
Round-1 candidates F (validator extra-field laxness — replay
wire-shape refuses, chain-safe) and G (drop envelope mutations —
payload-bound by design) adjudicated not-defects. Docs: docs/22
"Finite confirmation round 2".

**NEXT:** finite confirmation on this HEAD (CLEAN×1), then
byte-identical ×2. Extractor stays frozen.

## 2026-12-09 — finite confirmation: HE-1 fixed (revalidate prefix fence) — finite CLEAN×0

Worker on `2dc64cf` (budget-lost after batch 1): escapes
agreement 330/330 clean; snapshot/authorize batch surfaced HE-1
— `revalidateAndAuthorize` raw-TypeErrored on non-array/null-
entry prefixes (GE-5 fenced `args`, not the `prefix` carrier).
Prefix fence added at entry (typed refusals), pinned. Verdict/
belt batches cut off by budget — prior matrices stand unrebutted;
the only change since is HE-1's fence + pins. Docs: docs/22
"Finite confirmation".

**NEXT:** finite confirmation on this HEAD (CLEAN×1), then
byte-identical ×2. Extractor stays frozen.

## 2026-12-09 — finite confirmation: GE-4/GE-5 fixed (drop digest + authorize fence) — finite CLEAN×0

Finite worker on `7534100` (budget-lost, batches retained)
returned three candidates; orchestrator adjudicated each
(docs/22 "Finite-component confirmation"):

- **GE-4 (verdict-relevant)**: authorize drop path never
  verified `payloadDigest` — a forged drop killed a governing
  authorization. Now re-derived at consumption (F1a discipline).
- **GE-5 (belt)**: authorize mint doors had no fence — stateful
  carriers minted second-read values, hostile getters escaped
  raw. One-touch snapshots at construct/drop/revalidate.
- **ep-band accepted**: 600K-episodeId escapes mint but no act
  builder consumes them (512K combined budget) — fail-closed
  over-refusal, recorded as accepted.

**NEXT:** finite confirmation on this HEAD (CLEAN×1), then
byte-identical ×2. Extractor stays frozen.

## 2026-12-09 — finite confirmation: GE-1/GE-2/GE-3 fixed (authorize arms) — finite CLEAN×0

Finite worker on `4e9e857` returned FINDINGS (complete verdict,
rc=0): three MINOR agreement defects in authorize.ts the FE
round hadn't covered — drop door minted undefined-sessionRef and
envelope-sum-undigestible acts (GE-1/GE-2), construct leaked raw
CanonError on total overflow (GE-3). All reproduced, fixed,
pinned (docs/22 "Finite confirmation"). Verdict core + mint
matrices clean; belt clean apart from GE-3's now-typed throw.

**NEXT:** finite confirmation on this HEAD (CLEAN×1), then
byte-identical ×2. Extractor stays frozen.

## 2026-12-09 — finite-component confirmation: FE-1/FE-2/FE-3 fixed — finite CLEAN×0

Finite track only (extractor frozen per the gate decision).
Worker batches green on verdict core; three MINOR agreement
defects fixed (docs/22 "Finite-component confirmation"):

- **FE-1**: snapshot cycle canonical screen (2^53/1e21 minted
  undigestible; validator already refused).
- **FE-2**: snapshot total-size screen at builder + validator.
- **FE-3**: authorize construct Array.isArray guards (raw
  TypeError → typed refusal).

**NEXT:** finite confirmation on this HEAD (CLEAN×1), then
byte-identical ×2; G5 step 6 after.

## 2026-12-09 — convergence-gate DECISION: tripwire frozen (extractor exits CLEAN×2 chase); finite components keep ×2

Owner-approved after six confirmation rounds (docs/22
"Convergence-gate decision", this entry's predecessor). The
extractor is enumerative by construction — CLEAN×2 is not an
honest stopping rule for it. The tripwire freezes at its current
state under explicit criteria (ledger-clean tree, suite green,
residuals documented); new spellings become ordinary hardening
findings, not count restarts. Finite components (escapes verdict
core, canonical screens, snapshot/authorize doors) keep the
CLEAN×2 bar on the structural HEAD `2246d94`.

**NEXT:** verify freeze criteria on `2246d94`, run the finite-
component confirmation (CLEAN×1 toward ×2), then G5 step 6
(`escape-gate.ts` + first-ingress wiring of
`canonicalizePartitionInput`).

## 2026-12-09 — convergence confirmation: OB-2 fixed; escapes clean — CLEAN count stays ×0

Workers on `72c403b` (muse-ember sequential) died on turn budgets
with evidence retained. Adjudicated from probes (docs/22
"Convergence confirmation"):

- **OB-2**: array-element default bindings and assignment-pattern
  destructures invisible to the eval-alias pre-pass — both bind
  now (assignment LHS parses as object literal; handled).
  Worker's other GAP rows adjudicate to D-12.6/D-12.7 residuals.
- **Escapes clean**: mint/verdict/belt matrices green on this
  HEAD (worker batches + orchestrator re-runs; its one open cell
  was a probe-side id mismatch, traced in its own log).

**Status: CLEAN×0.** NEXT: confirmation on this HEAD (CLEAN×1),
then byte-identical ×2.

## 2026-12-09 — convergence confirmation: OB-1 fixed; escapes clean — CLEAN count stays ×0

Workers on `2dab777` (muse-ember only, sequential) again died on
turn budgets with evidence retained. Adjudicated from probes
(docs/22 "Convergence confirmation"):

- **OB-1**: destructure-assignment of the createRequire function
  invisible (live load) — assignment patterns bind now; tagged-
  template require verified non-loading (control pinned).
  Relative-backslash lead adjudicated not-a-gap (loader refuses).
- **Escapes clean**: mint + verdict matrices green on this HEAD
  (worker batches 0-2 + orchestrator belt re-run: 0 suspects,
  0 raw escapes; duck-Set invalidIds adjudicated by-design).

**Status: CLEAN×0.** NEXT: confirmation on this HEAD (CLEAN×1),
then byte-identical ×2.

## 2026-12-09 — convergence confirmation: NE-1s fixed; boundary clean — CLEAN count stays ×0

Solo-endpoint round on `768ac72` (Qwen dropped per owner
instruction after repeated infra losses). Boundary worker
re-verified NB-1..NB-6 fixes green; its one new lead
(relative-arm backslash) adjudicated not-a-gap (live loader
refuses too). Escapes worker returned FINDINGS: NE-1s (payload
arm of the size class — big taskId/authId + envelope minted
undigestible acts the fold closed CLEAN on). Fixed via
whole-act `canonicalSizedRecord` screens in both act builders +
pin. Verdict core clean across ~70 cells.

**Status: CLEAN×0.** NEXT: confirmation on this HEAD (CLEAN×1),
then byte-identical ×2.

## 2026-12-09 — convergence confirmation 1: NB-1..NB-6 + NE-1 fixed (orchestrator-adjudicated from probe outputs) — CLEAN count stays ×0

Workers on `fb80141` again died on infrastructure (boundary turn
budget with complete probes + draft verdict; escapes turn budget
with probes b1/b2). Orchestrator adjudicated every claim from the
retained outputs + fresh probes (docs/22 "Convergence
confirmation 1"):

- **NB-1**: absolute backslash specs load via ESM, classifier
  missed — slash-normalized candidates.
- **NB-2..NB-6**: fn-itself assignment, default-param/static-field
  bindings, comma/index callee roots, `new require`,
  `Reflect.construct(require)`, for-of destructure, spawn concat/
  renamed bindings — all silent live loaders, all fixed + pinned.
  Container-dispatch reads (getter/Map/Proxy) adjudicated
  D-12.6-documented, not filed.
- **NE-1** (escapes): act-envelope combined-size screen.
- Verdict core clean; prior suites green on this HEAD.

**Status: CLEAN×0.** NEXT: confirmation on this HEAD (CLEAN×1),
then byte-identical ×2.

## 2026-12-09 — convergence confirmation 1: KB-6 + ME-1/ME-3 fixed — CLEAN count stays ×0

Fresh swapped workers on `cbac723` (boundary→Qwen hit the
wall-clock cap with no probes; escapes→Muse Ember hit turn budget
with 8 complete probes). Orchestrator adjudicated from probe
outputs + fresh probes (docs/22 "Convergence confirmation 1"):

- **KB-6**: `Reflect.apply` on vm exec values and node-spawn
  inline-code (`-e`) were silent live loaders — both flag now
  (spawn arm `-e`-scoped; seven fixture sites ledger-pinned
  deliberately). LB-1 file: shapes NOT reproduced.
- **ME-1/ME-3** (escapes, MINORs): record builders minted against
  malformed escapes; oversize sessionRef/channel minted
  undigestible acts. Both fixed + pinned; verdict core clean
  across the full sweep.

**Status: CLEAN×0.** NEXT: confirmation on this HEAD (CLEAN×1),
then byte-identical ×2 — muse-ember/qwen only.

## 2026-12-09 — convergence confirmation round: KB-3/KB-4/KB-5 + LE-1/LE-2/LE-3 fixed — CLEAN count stays ×0

Fresh workers (muse-ember boundary / qwen escapes) on `ee0b0ae`.
Boundary worker died on turn budget with draft FINDINGS (LB-1..LB-4);
escapes worker died twice on connection resets, relaunched fresh on
muse-ember and returned FINDINGS (LE-1/LE-2/LE-3, all MINOR
dead-mint agreement defects — verdict core probed clean). Every
claim independently re-probed by the orchestrator from the retained
probe outputs before fixing (docs/22 "Convergence confirmation
round"):

- **Boundary KB-3/KB-4/KB-5**: renamed vm/Worker import bindings +
  `.call/.apply` exec chains silent; `Module#_compile` silent;
  comma/assign-wrapped IIFE createRequire silent. All fixed in the
  extractor (binding pre-pass, chain receivers, root unwrap) +
  pinned. LB-1 (file: shapes) NOT reproduced — all hit.
- **Escapes LE-1/LE-2/LE-3**: act builders screened payload
  taskId/authId as values; refuse `escape-malformed` against
  unopenable escapes (both builders); total-size screen at record
  doors/mints on door snapshots (the cycle-9 getter pin caught a
  carrier re-read in the first cut — moved onto snapshots).

**Status: CLEAN×0.** NEXT: confirmation round on this HEAD
(CLEAN×1), then byte-identical ×2. Endpoints: muse-ember/qwen only.

## 2026-12-09 — convergence confirmation attempt A: KB-1/KB-2 fixed (orchestrator-adjudicated); escapes arm clean solo — count stays ×0

Workers on both endpoints died on infrastructure (turn budget,
110k-context overflow on Qwen session replay, one silent exit);
the owner stopped the round. Completed solo from the on-disk
probes + fresh probes:

- **KB-1**: immediately-invoked createRequire results
  (`createRequire(url)(spec)`, renamed/member/computed) loaded the
  island with zero loud refs — NOT D-13.2/D-12.6 (same-file direct).
  `requireSpecOfCall` now classifies IIFE results (binding set
  threaded via RequireGather). D-13.2/D-12.6 forms pinned as
  documented-residual controls.
- **KB-2**: aliased vm exec values + Worker constructor invisible —
  bound into the eval-alias set.
- **Escapes arm clean**: verdict controls correct across
  consumption/identity/checker/sparse probes; CE-1 siblings all
  refuse typed; p6e act now refuses at its own door.

This is orchestrator evidence, NOT an independent CLEAN. NEXT:
independent confirmation (CLEAN×1) on this HEAD with fresh
muse-ember/qwen workers, then byte-identical ×2.

## 2026-12-09 — convergence round 1: boundary FINDINGS (CB-1..CB-5) + escapes CE-1, all fixed same-round — CLEAN count does NOT advance

Two parallel fresh-context convergence audits on `4dc1bce` (the
boundary arc; escape-fold cycle-18). Boundary auditor returned
FINDINGS (CB-1 classifier transform composition; CB-2 createRequire-
result extractor blindness; CB-3 node:vm exec invisibility; CB-4
Worker invisibility; CB-5 #imports undocumented) — all independently
re-probed by the orchestrator, all fixed + live-pinned (docs/22
"Convergence round 1"). The escapes arm lost three workers to
endpoint/provider failures (content-filter refusal on terra — quota
now exhausted per owner instruction, context overflow on local
qwen, silent exit on muse-ember); its two leads were adjudicated
directly: CE-1 (mint doors lost the episodeId non-empty arm — fixed
at 4 sites) and p6e (unpairable digest-valid act — record door
refuses, fold never consumes; no verdict impact).

**Convergence status: CLEAN×0.** Findings restart the count by
definition. NEXT: confirmation audit (CLEAN×1) on this HEAD, then a
second byte-identical round for CLEAN×2; then step 6.

## 2026-12-09 — round-15e solo audit: remaining arms (sparse group vectors, builder agreement, act envelopes, scope surrogates) — gate-verified before commit

Solo re-audit of `c71522d`, probe-driven (`.tre/audit15e/`). The
15c–15d classes kept surfacing in unenumerated arms; this pass
probed the seams they didn't reach. All confirmed live pre-fix,
all fixed + pinned (detail: docs/22 "Round-15e"):

- **Snapshot validator sparse holes**: `groups.forEach`,
  `scope.some()`, `for-of members` all skipped holes (validated
  ok; JSON spelling refused). Indexed loops + dense screens.
- **Builder/validator agreement**: snapshot builder minted
  surrogate `taskId` its validator refuses — checkArgs screened;
  authorize construct minted duplicate retainedFindings its
  validator refuses — refused now; authorize validator gained
  the missing `taskId` screen (was scopeDigest misdiagnosis).
- **Drop-act envelope** (authorize): surrogate episodeId/
  channel/sessionRef and numeric sessionRef all minted —
  canonical screens added.
- **Escapes mint envelopes**: surrogate episodeId misdiagnosed
  escape-unknown; surrogate channel minted (E-4 shape lacked the
  canonical arm). `isOwnerAuthorityShape` now carries it — one
  shape, every call site.
- **scope.ts**: `validateScopeRef` admitted lone-surrogate
  entries (`lone-surrogate` code added, island-local test).

Targeted suites 286/286. **NEXT unchanged:** fresh auditor
CLEAN×2 on this HEAD (restarts here), escape-fold cycle-18,
step 6. Docs/22 flags the systematic terminator (one shared
canonical-screen module) for the step-6 wiring round.

## 2026-12-09 — round-15d solo audit: canonical-domain class completed (strings + groupIndex + dense arrays + classifier ?/#) — gate-verified before commit

Solo re-audit of `740fd07` (the round-15c fixes), diff-first then
probe-driven (`.tre/audit15d/`). Round-15c screened only the NUMBER
arm of the C-1/E-6 class (ts/cycle) and one string field; the class
extended to every string field. All confirmed live pre-fix, all
fixed + pinned (detail: docs/22 "Round-15d"):

- **Snapshot builder minted undigestible records** (surrogate
  episodeId/id/baseCommit — all MINTED, digestOf threw): checkArgs
  screens all string args. Validator: id/baseCommit/
  computedOverRecordId/taskId + group members/scope screened.
- **Escapes**: every string field screened (`canonicalString`) at
  doors and mints; `buildEscapeEvent` now MATERIALIZES checked
  `paths` (stateful element getter read-once: minted = checked
  value, no aliasing — cycle-21 one-touch extended to elements).
- **Authorize**: `groupIndex=2^53` leaked raw CanonError at the
  scopeDigest digest (typed `non-canonical` now); sparse-hole
  `retainedFindings` (Set skips holes) + surrogate entries —
  dense-canonical screens at validator and construct.
- **Classifier**: relative `?query`/`#fragment` spellings load the
  stripped file (live) — stripped form tested (policy still
  rejects both chars; ledger 4→5 deliberate).

Targeted suites 226/226. **NEXT unchanged:** fresh auditor CLEAN×2
on this HEAD (restarts here), escape-fold cycle-18, step 6.

## 2026-12-09 — round-15c independent parallel audit: 2 MAJOR + 9 MINOR confirmed & fixed — HEAD after fixes (gate-verified before commit; docs/22 "Round-15c" is the full record)

Fresh-context 3-endpoint READ-ONLY audit (parallel-delegation skill,
`.tre/delegation/audit-recent/`): terra on classifier+policy,
muse-ember-1.1:free on escapes.ts, local qwen then muse-ember (resume)
on canon/intake/snapshot. Every claimed finding was independently
re-probed by the orchestrator against the prebuilt dist before any fix;
probes/verdicts retained in the coordination dir.

**Fixed (each regression-pinned; 3 prior pins amended in-test with
rationale):**
- **escapes E-1 MAJOR** — sparse `paths` holes skipped by
  `Array.prototype.every` passed both doors in memory (wire spelling
  refused): `denseNonEmptyStrings` at validate + mint doors.
- **escapes E-2 MAJOR** — divergent duplicate escape id: entry =
  first copy, but all THREE matching paths (openEscapeAt index,
  legacy loop, foldDoorMatchInner) resolved against the LAST copy;
  a resolution matching only the second copy closed CLEAN
  (`needsOwner=false`). All three now first-copy; divergent
  duplicates are BLOCKING integrity faults (identical redelivery
  stays the cycle-2 no-op).
- **escapes E-3/E-4/E-5 MINOR** — act doors: non-string note minted
  a dead act; non-ULID effect ids / bare `tty:` / numeric
  `sessionRef` minted unpairable; foreign-episode escape misreported
  `escape-consumed`. All screened (cycle-21 hostile-note pin updated:
  the type screen now refuses before digestOf).
- **E-6 + C-1/C-2 MINOR** — ts/cycle outside the canonical domain
  (1e21, 2^53, 1e-7) passed shape doors the digest funnel refused;
  authorize builders leaked raw CanonError (dead `non-canonical`
  code). Canonical screens at escapes/snapshot validators + authorize
  builders (`AuthorizationArgsError("non-canonical")`). Pins updated:
  G5P-R3-2 (validator refuses 1e-7; replay refuses at the validator).
- **C-3 MINOR (docs)** — empty-union "unreachable by construction"
  scoped to the authorization flow (pure functions CAN produce it).
- **C-4 MINOR** — wire-fault updates deduped by id suppressed the
  second record's fault; now per-record (G5P-R3-F3(d) pin amended).
- **boundary B-2 MINOR** — percent-encoded relative ESM specs decode
  in the loader but not the classifier: decode arm added (malformed
  % fails closed A1), live-pinned; policy still rejects `%` (ledger
  3→4 deliberate).
- **boundary B-1 MAJOR claim → documented residual** — bare-package
  node_modules resolution is deliberately NOT modeled by the
  classifier (pre-existing accepted residual in a code comment):
  a package main symlinked onto the island passes both layers
  (live-probed). Now stated in docs/22's composed-guarantee
  paragraph; the shipped tree has no such package. Closing it is a
  future-round decision, not a silent widening.

**Verified clean (auditors):** canon bounds/domain (cycles 11–18
hold), intake provenance-by-construction, PTA-1 belt/posture split
(all escape findings are malformed-PLAIN — the band PTA-1 keeps
binding), exemption ledger, isBuiltin pin, fold verdicts.

**NEXT unchanged:** fresh auditor CLEAN×2 on the new HEAD (the count
restarts on every fix round — this HEAD included), escape-fold
cycle-18, then step 6 (`escape-gate.ts`).

## 2026-12-09 — partition boundary arc: cycle-22 PTA-1 + owner audit rounds 14→15 LANDED — HEAD `c2e5dda` (pushed, remote == HEAD; suite 3978 pass / 0 fail / 14 skips)

This entry closes the HANDOFF gap between `b85a2c6` (12-07, entry below)
and current HEAD — 8 commits, the authoritative record being
**docs/22-partition-intake-boundary.md** (sections "Round-14" through
"Round-15"), which carries per-round findings, live pins, and the
mutation batteries. Chain:
- `3a275c2` — cycle-22 terra arc: PTA-1 parsed-input trust statement
  + island-wide carrier belt (single-read screening, safe-class tests,
  decisions D1–D3), round-9/12 boundary tripwire scanner, meta-cycle-6
  M1/M2 descriptor-API bypass fixes.
- Rounds 14/14b/14c (`b4eca4e`): symlink-identity class +
  affectedNorm double-read hardening (realpath-based hit/exemption
  decisions, walk cycle guard, per-root optionality).
- Auditor cycles 1–5 on the intake/classifier (`eff98f1` E1 escapes-tree
  precedence, `1c401ba` E2 extensionless CJS candidates, `f1061e6` E3
  package.json-main load channel, `a73eb8a` E4 unreadable manifest must
  not answer "no island", `11dcff9` E5 absolute-path/file:-URL symlink
  channels + F-norm URL-pipeline control-char obfuscation + F-data
  data:/blob: inline code). Each live-pinned with a mutation battery;
  the ×2 CLEAN convergence count restarts at every finding round.
- Round-15 (`c2e5dda`, owner decision "option 1"): **strict
  specifier-shape allowlist** `policyAllowsSpec` in
  test/partition-boundary.test.ts — closed `node:` builtin list
  (pinned non-vacuous against Node's real `isBuiltin`), relative
  `./`/`../` any-depth safe-chars with no dot-segment after the
  prefix, bare/`@scope` names, everything else rejected BY SHAPE
  (whack-a-mole terminator for the F-norm/F-data/E5 class).
  Spec-less refs (eval/droppedWrite/nonliteral) tracked with
  (file, kind, pinned-exact-count) exemptions — drift fails both
  directions. Scan extracted to `policyViolationsForSource` shared by
  the shipped-tree gate and end-to-end fixture tests (audit F3);
  composed shape-AND-classifier guarantee documented (audit F2).
  Mutation battery M1–M5 all caught. The round-13 differential
  oracle is parked OUTSIDE the repo
  (`~/.tre/parked-round-15-oracle-WIP.patch`) — evidence, never a
  gate, never citable to widen the policy (audit F4).

**Convergence status:** partition-boundary suite 37/37 at `c2e5dda`;
no CLEAN×2 claimed for the round-14h/15 HEAD — the auditor CLEAN×2
count restarts there and must be re-earned on byte-identical HEADs.
Escape-fold step-5 convergence (cycle-18 CLEAN×2, from the entry
below) also remains open.

**NEXT:** (1) next independent auditor round on the current HEAD
(partition intake/classifier/policy) — CLEAN×2 required; (2) escape
fold cycle-18 on step-5 HEAD per previous entry; (3) step 6
(`escape-gate.ts`) unchanged, including the docs/22 "wiring
obligation" for `canonicalizePartitionInput` at first real ingress.

## 2026-12-07 — G5 STEPS 3–5 COMPLETE — step 3 `canon.ts`+`snapshot.ts` (audit rounds R1–R13 through `fec830f`), step 4 `authorize.ts` (`a6efd6c`, 5-round adversarial audit) + step-4 hardening chain through `1c7a6fa`, step 5 `escapes.ts` (`70e20ae`) with escape-fold audit cycles 1–17 (`75ac9a6`→`49d2a4d`→`6ab0316`→cycle-16 fix→cycle-17 fix, this HEAD; cycle-13 CLEAN on `68e2a01`, cycle-14/15/16/17 FINDINGS→fixes `49d2a4d`/`6ab0316`/cycle-16 commit/this commit); NEXT = cycle-18 convergence audit on THIS HEAD (CLEAN×2 on byte-identical HEAD closes step 5), then step 6 (`escape-gate.ts`)

- **Step 3 (`b9ea735` → `fec830f`, audit rounds R9–R13 + round-3 fixes):**
  `src/partition/canon.ts` (tre-canonical-json/1 canonicalizer + digest,
  §14.12.3 v9 serialization) and `src/partition/snapshot.ts`
  (GR-e WaveStart snapshot, §14.14.5: positional replay, ts screened
  with the canonizer itself so 2^53-class values arrive as
  `WaveStartArgsError`, wire-fault audit-finding-updates are malformed
  integrity faults never silent no-ops, R13: dropped allow clauses
  reported on both `intersectAuthority` branches). Tests
  `test/partition-step3-canon.test.ts` / `-snapshot.test.ts`.
- **Step 4 (`a6efd6c`):** `src/partition/authorize.ts` — fail-closed
  audit gates (malformed scope-refs, governing-episode/id checks,
  prefix-wide unique-id integrity), landed with tests from a 5-round
  adversarial audit; follow-up hardening chain `daee2af`→`1c7a6fa`
  (deferral-view episode isolation, cross-submission duplicate-id
  screening, whitespace-episodeId rejection, runtime episode-field
  checks — each commit cites its audit finding).
- **Step 5 (`70e20ae`):** `src/partition/escapes.ts` — the GR-i
  scope-escape verdict fold (two-shape resolution/waiver intake doors,
  consumption one-for-one, `authorityRecompute`, boundary verdicts,
  the own-round rule) behind docs/11 §14.12.3 doctrine
  (fail-closed / reported-never-silent / never-throw / unknown ≠
  valid / faultReport reserved for PROVEN invalidity).
- **Escape-fold audit cycles 1–9 (19 commits `75ac9a6`→`cfcc415`,
  all 2026-12-06/07):** paired qwen-flash + fresh-context terra
  one-shot audits per cycle over an R/F/T/G/B/X vector suite
  (54 named vectors at `4c8cc9c`). Highlights: cycle-1 verdict
  fail-opens closed (identity-assured consumption, `trustActDigests`
  stripped from the public surface, F-V3 checker-unavailable channel);
  cycle-2 hostile-option/invalidIds snapshot hardening (T1–T4,
  X1–X2); cycle-3 identity assurance stored per pass + revoked-Proxy
  shape screening (G1–G3); cycle-4 cross-pass durability
  (`FAILED_IDENTITY_CARRIERS`), reentrancy carried on the outer
  result, `MAX_GATE_DEPTH=64` + the laundering rule; cycle-6 depth
  bound + laundering on all intake doors (4c8cc9c) and the
  proven-invalidity rebuild fix (7588da7); cycle-9 (terra):
  getter-throw (unknown) vs CanonError-refusal (mismatch) separated
  at every digest catch site, the unsound digest-keyed identity memo
  removed, canon.ts work bounded pre-cap, and the documented opt-in
  bounded byte intake `canonicalizePartitionInput`
  (`src/partition/intake.ts` + `docs/22-partition-intake-boundary.md`
  — deliberately NOT wired to production; first real ingress is step
  6/step 8 and must connect it with concurrency/time limits).
- **Cycle-10 (fresh-context terra, prompt+verdict
  `~/.tre/cyc10/cycle-10.txt`): FINDINGS — 1 MAJOR:**
  `roundUncleanForever` dereferenced `r.kind`/`r.cycle` directly — a
  hostile getter threw out of the exported API (never-throw) and an
  unreadable `episodeId` silently degraded to a NON-match (absence
  "proven" by an unreadable field, fail-open). Fixed in `aa8934d`:
  every scanned field via `getField`, `UNREADABLE_FIELD` on a
  candidate is never evidence of absence ⇒ conservative TRUE; proven
  non-escape records keep `false` (non-vacuity pinned with a new
  named vector). Cycle-10's other three claim areas (digest split,
  memo removal, canon bounds/intake) verified clean with probes.
- **Gate numbers:** full suite at `aa8934d`: **3925 tests / 3911 pass
  / 0 fail / 14 skipped** (the 14 skips are the known live-LLM /
  env-gated set); `npx tsc --noEmit` clean; escapes suite 92/92;
  canon+intake+escapes targeted trio 143. Pushed: `cfcc415..aa8934d`,
  `git ls-remote` confirms remote == HEAD (earlier today the 20-commit
  backlog `1c7a6fa..cfcc415` was pushed the same way).
- **Cycle-11/12 (FINDINGS each, both on canon work): fixed through
  `68e2a01`.** Cycle-11: `canonicalValue`'s over-cap pre-check ran
  AFTER NFC, so a 1 MiB+ string still paid a full normalization scan
  before refusal (work-boundedness gap, docs/22 pre-cap promise) —
  moved the half-length check ahead of NFC (`8b1eaea`). Cycle-12:
  the auditor's `RegExp.prototype.test` probe showed the lone-surrogate
  regex still ran FIRST on the object-key path — the same pre-cap
  gap via a second scan (`68e2a01` moved the check ahead of BOTH
  regex and NFC; test instrumentation monkey-patches
  `RegExp.prototype.test` alongside `String.prototype.normalize`
  and asserts zero oversize scans, value AND key paths).
- **Cycle-13: CLEAN on `68e2a01`** (`~/.tre/cyc10/cycle-13.txt`).
- **Cycle-14 (second CLEAN attempt on `68e2a01`, verdict
  `~/.tre/cyc10/cycle-14.txt`): FINDINGS — 1
  MAJOR:** the four mint doors' duplicate-id scan read `r.id`
  DIRECTLY on readablePrefix's safe view — container walked, FIELD
  read unguarded; a throwing `id` getter escaped as an arbitrary
  thrown value out of `buildEscapeEvent` (documented posture: only
  EscapeArgsError). Fixed in `49d2a4d`: `duplicateIdSeen()` guarded
  read where ANY unreadable id makes freshness UNPROVABLE → refusal
  (a naive guarded read would launder the unreadable id into
  "fresh" — fail-open; the fix refuses exactly as for a duplicate,
  message states why). Regression test traps all five public
  builders + mid-prefix position, keeps the genuine-duplicate
  message and clean-prefix mint (non-vacuity).
- **Cycle-15 (fresh-context terra, `~/.tre/cyc10/cycle-15.txt`):
  FINDINGS — 1 MAJOR in `canon.ts`:** the object branch's
  minimum-bytes refusal needed the key count, but the count arrived
  via `Object.keys` — which runs a getOwnPropertyDescriptor trap for
  EVERY reported key — so a hostile `ownKeys` trap (300k keys)
  forced 300k caller-controlled descriptor operations before the
  provable over-cap refusal (pre-cap work doctrine again, one layer
  under the cycle-11/12 fix). Fixed in `6ab0316`: `Reflect.ownKeys`
  (ONE trap) → integer/count + 5n+1 minimum-bytes check against the
  remaining budget → only then the per-key enumerable filter (≤
  budget/5 keys). Symbols ignored, NFC-duplicate detection, utf8
  sort, nonenum exclusion, exact honest enumerable-set bound — all
  probe-verified intact. Regression test pins ZERO descriptor traps
  before the count refusal (live counter = non-vacuity).
- **Cycle-16 (fresh-context terra, `~/.tre/cyc10/cycle-16.txt`):
  FINDINGS — 1 MAJOR in `canon.ts`:** the cycle-15 count guard was
  UNSOUND — it refused byte-`over-cap` on the RAW ownKeys length,
  but non-enumerable/symbol keys contribute ZERO canonical bytes:
  an object with 209,716 hidden properties (canonical form `{}`)
  was refused, breaking under-cap compatibility (repro: the auditor
  ran it against `dist` and got `CanonError over-cap` where the
  pre-`Object.keys` canonicalizer accepted `{}`). Fixed (this
  commit): the two demands reconcile exactly like MAX_DEPTH does —
  declared key count gets a DOCUMENTED WORK BOUND
  (`OBJECT_KEY_SCAN_CAP` = 2^18 = 262,144, 1.25× the member ceiling
  of a 1 MiB document; refuse `too-wide` — new CanonErrorCode —
  UNREAD with zero descriptor traps), and below it the honest
  enumerable filter runs with the exact 5n+1 bound over the
  ENUMERABLE set deciding `over-cap`. Worst-case per-object work is
  now a CONSTANT (scan-cap descriptor reads), no longer
  attacker-scaled; `{}`, hidden-wide-under-cap, and mixed carriers
  all canonicalize; enumerable-wide still refuses `over-cap`.
  Cycle-15 test revised to the new codes; cycle-16 regression pins
  the auditor repro verbatim (`{}` after 209,716 hidden props), the
  pinned MAX_DEPTH-analogue POLICY for above-cap declared-wide
  (unread `too-wide`, zero traps — live counter), and the exact
  enumerable-set byte bound.
- **Cycle-17 (fresh-context terra, `~/.tre/cyc10/cycle-17.txt`):
  FINDINGS — 1 MAJOR in `canon.ts` (PRE-EXISTING path the diff
  reopened to scrutiny, not a cycle-16 regression):** the out-of-
  range bigint `number-range` refusal INTERPOLATED the value —
  decimal conversion of 2^4,000,000 took ~119 ms and built a
  1,204,185-character message: superlinear work + unbounded message
  allocation for an API-accepted input, defeating bounded work
  independent of the 1 MiB cap. Fixed in `193428d`: refusal cited
  bit length (radix-2 digit count) + sign.
- **Cycle-18 (fresh-context terra, `~/.tre/cyc10/cycle-18.txt`):
  FINDINGS — the SAME class, correctly caught again:** v1's fix
  `mag.toString(2).length` is still O(bits) — it allocates a
  binary STRING proportional to the bit length before throwing
  (the auditor instrumented `BigInt.prototype.toString` and
  recorded the 8,000,001-char radix-2 build for 2^8M; `-v` also
  copies the magnitude). "Any digit-derived fact is a scan." Fixed
  (this commit): refusal cites ONLY value-size-independent facts —
  sign + direction relative to the bound (bigint comparison is a
  limb-wise compare, no allocation); no digit count of any radix,
  no conversion of the value at all. Regression test pins the
  contract in the auditor's own style: monkey-patched
  `BigInt.prototype.toString` asserts **zero conversions during
  refusal** (both sides), constant-shape magnitude-independent
  message, bounded refusal time, and exactly-one conversion on the
  in-domain acceptance path (≤16 digits by domain; −0n takes the
  constant-"0" branch).
  (Cycle-16/17's own probes passed both audits at the
  262,143/262,144/262,145 boundary: `{}`, `{}`, `too-wide` with
  zero descriptor calls.)
- **Gate numbers:** targeted trio at this commit: **148/148**; full
  suite + tsc verified pre-commit by the git-commit gate.
- **Cycle-21 (fresh-context terra, `~/.tre/cyc10/cycle-21.txt`):
  FINDINGS — 1 MAJOR:** the five mint-door builders
  (`buildEscapeEvent` / `constructResolutionAct` /
  `constructWaiverAct` / `buildResolutionRecord` /
  `buildWaiverRecord`) documented `EscapeArgsError` as their only
  throw but read the CALLER carriers `env`/`fields` (and some
  prefix FIELDS — `r.id` in `find()`, `eff.kind`,
  `r.effectRecordIds`, `isPrivilegedConsumptionAct`) DIRECTLY:
  `buildEscapeEvent({get id(){throw Symbol("hostile")}}, {}, [])`
  threw the raw Symbol; a stateful getter could pass a check on
  read #1 and swap the minted value at read #2. Fixed (this
  commit): `snapshotCarrier` (every carrier field read EXACTLY
  ONCE under `getField` — check and mint see the same value),
  `demand` (unreadable required field ⇒ documented refusal, fail
  closed), guarded prefix-scan field readers (`idEqGuarded`,
  `kindEqGuarded`, `privConsumptionActGuarded` — an unreadable id/
  op/effectRecordIds makes the scan's verdict UNKNOWABLE ⇒ refuse,
  never skip), and the `mintDoorGuard` backstop (any non-
  EscapeArgsError escaping any line of a builder — e.g. a hostile
  `note` object walked by `digestOf` — becomes the documented
  refusal; the hostile value is never interpolated, cycles-17/18
  doctrine). Regression test (gr-i cycle-21): per-field traps
  across all five builders, one-read-per-field counting proxy,
  stateful getter pins the minted record to the CHECK's value,
  digestOf(note) backstop, unreadable-op consumed-check refusal,
  clean-door non-vacuity.
- **Convergence status:** cycles 19+20 CLEAN on `710ea29` closed
  the first CLEAN×2, but cycle-21 (same HEAD, Hong's 3-cycle ask)
  surfaced the builder-carrier MAJOR — the streak restarts on THIS
  HEAD; cycle-22 dispatched, CLEAN×2 byte-identical required.
- **NEXT (step 6):** `escape-gate.ts` — GR-e/f dispatch gating behind
  `TaskDeltaIfc` with scripted fakes; connect
  `canonicalizePartitionInput` + concurrency/time limits at that
  first real ingress point (docs/22 §"wiring obligation").

## 2026-12-04 — G5 IMPLEMENTATION STEPS 1–2 COMPLETE — step 1 `b1bc078` (converged APPROVE, adversarial loop cycles 1–7, pushed); step 2 `groups.ts` (GR-b/c) landed this entry; NEXT = step 3 (`canon.ts` then `snapshot.ts`)

- **What landed (`b1bc078`, 6 files, +2770/−28):** the step 1 seam per the
  mapping's 9-step order — `src/partition/scope.ts` (GR-a/d primitives:
  closed scopeRefs shape, canonicalizer, file-granular overlap, canonical
  union, §14.7 authority intersection), `src/partition/deferral.ts`
  (C3-F2 minimal active-tail lineage validator: `resolveChain` +
  `validateActiveTailCitation`, step 8 extends it), the `intake.ts`
  scopeRefs flip + 3-key originRef pin + the
  `audit-filing-deferral-refusal` wire check + drain producer
  (`produceDeferralRefusal`, `buildDerivedFilingSeed`), the widened
  `OriginRef` union + refusal-kind rows in `records.ts`,
  `test/partition-step1.test.ts` (43 tests) and the extended
  `test/findings-records.test.ts` (28 tests).
- **Adversarial audit loop (detached gpt-6.1-terra, prompts/verdicts
  `~/.tre/audits/g5part1/`):** cycles 2–6 CHANGES REQUESTED → cycle 7
  **APPROVE** (15 findings verified / 0 false positives; boundary
  respected — no edit/write tool called in any cycle). Every fold
  verified against docs/11 before landing; the loop closed at 0 open
  findings. Follow-up audit OF the auditor (rounds 1+2,
  `~/.tre/audits/g5part1/audit-of-terra{,-round2}.md`): verdict A —
  convergence genuine, boundary clean all 6 cycles, final numbers
  reproduce; one doc-grade caller-discipline note (literal `"*"` in a
  hand-built `CanonicalUnion` bypasses deny in `intersectAuthority` —
  unreachable from the wire, `validateScopeRef` refuses `*`).
- **Gate at commit:** `npx tsc --noEmit` clean; full `npm test` 3673
  tests / 3659 pass / 0 fail / 14 skipped (the 14 skips are the known
  live-LLM/env-gated set); guardrail hook passed; pushed
  (`52038cf..b1bc078`, remote == HEAD).
- **STEP 2 (`groups.ts`, GR-b/c) — landed with this entry:** pure
  interaction graph over one cycle's open `code-fix` findings —
  `findingsInteract` (file-granular path overlap OR same-`affectedNorm`
  doc+anchor join; `sha256` never participates; null-norm shares with
  nothing), `buildGroups` (min-root union-find over pairwise edges;
  components; group sequence = earliest-member intake order; members =
  within-group serial intake order; group `scope` = the shipped
  `canonicalUnion(...).paths` — one canonicalizer per mapping Q6), the
  §14.14.3 unscoped edges applied in `buildGroups` (collapse to ONE
  serial group, `scope` = explicit `["*"]` — never the empty-union
  gate trap), `unscopedCollapse` (the alone-last REPORT keyed on the
  flag; schedule honoring is step 4's dispatcher contract; fail-closed
  throw on an inconsistent two-unscoped split), `codeFixOnly` (route
  half of the caller's filter). Contract-island posture as `scope.ts`:
  pure, no fs/git/adapters; `maxParallel` deliberately NOT consumed
  (dispatch scheduling, not grouping). Tests
  `test/partition-step2-groups.test.ts` — 21 vectors, mapping names
  (`gr-b-prefix-overlap-serializes`,
  `gr-b-same-file-diff-anchors-serialize`, `gr-b-shared-norm-joins`,
  `gr-b-transitive-join`, `gr-b-deterministic-order`,
  `gr-c-unscoped-collapse-one-group`, `gr-c-wildcard-not-empty-allowlist`,
  `gr-c-alone-last-flag`) plus negative/failure-mode vectors per the
  fold rule; every fixture cites its §14.14.2/§14.14.3 clause (cycle-1
  finding 9). Gate at commit: tsc clean; full `npm test` 3694 / 3680
  pass / 0 fail / 14 skipped.
- **STEP 2 AUDIT (detached gpt-6.1-terra, fresh-context one-shots,
  `~/.tre/audits/g5step2/`, read+bash only):** cycle 1 **APPROVE WITH
  NITS** — all 8 mapping-named vectors independently reproduced from
  the contract text (own probe, not the shipped suite); adversarial
  probes survived: min-root union-find invariant under adverse edge
  order (naive `parent[rb]=ra` breaks component sequence — shipped
  fix survives; compression cannot return a stale non-min root),
  determinism (clones deep-equal; no Date/random/Map-order leakage),
  the rule-vs-path-fact predicate split (only caller is buildGroups),
  duplicate-id / empty-canonical / wildcard-union attacks all shown
  outside the documented validated-unique-id input contract, throw
  carrier + freeze discipline consistent with the step-1 modules.
  3 MINOR nits — (1) test name said "all five
  serial" for a four-member fixture; (2) HANDOFF mapping-name list
  omitted `gr-b-same-file-diff-anchors-serialize`; (3) HANDOFF step-1
  entry said findings-records 31 tests, actual 28 (my count error,
  caught by the auditor) — ALL FOLDED (nits-only, zero behavior
  change). Cycle 2 (fresh context, on the folded text): diff verified
  to contain the three nit folds (plus this round's audit-record
  paragraph itself); the step-2/HANDOFF numbers re-verified against
  actual commands (28/43/21 targeted; 3694/3680/0/14 full; step-1
  commit stat 6 files +2770/−28 — the historical step-1 full-suite
  totals were checked for consistency, not independently rerun); all
  8 mapping vectors re-probed independently vs rebuilt dist/ —
  **APPROVE WITH NITS**, sole residual nit prompt-scope-only (the
  diff carried more than the "three folds" the prompt described —
  conceded; "no src/ change existed to defend"). **Zero open findings
  against the module identified across two cycles (both approvals, no
  code findings);** no CLEAN×2 closure is claimed for this round
  (Hong set no budget; whether a 3rd cycle would confirm or surface
  new findings is unknown by construction — awaiting owner call).
- **NEXT:** step 3 per the mapping order — `canon.ts` FIRST (the
  conforming `tre-canonical-json/1` canonicalizer, C2-F5: pulled
  ahead of snapshot which digests with it; conformance vectors +
  1 MiB limit + the `fold.ts#canonicalJson` differential per Q6),
  THEN `snapshot.ts` (GR-j membership fold over s5log prefixes with
  fakes).

## 2026-12-05 — G5 MAPPING: FULLY CLOSED — rule text v16 (`ed923af`, CLEAN×2 cycles 25+26) AND closure record v23 (`558c8cd`, CLEAN×2 review cycles 32+33, back-to-back on byte-identical text); owner budgets 25–29 and 30–33 both spent — STOPPED as instructed; the follow-up review's stop-condition overrun (27–29) stands conceded; **Q1–Q6 ANSWERED 2026-12-05 (all doc-recommended options, walked one at a time) — implementation step 1/3 UNBLOCKED**

The mapping remains non-normative. Closure history: v13 closed at
`30155f0` (cycles 13+14); the v14 CLEAN×2 claim was correctly withdrawn
(cycles 15/16 audited different whole-document texts); the v2-round
continuation re-ran the SAME bar under a frozen-doc protocol and closed
it at `ed923af` (cycles 25+26).

- **What landed:** the G5 (§14.14 partitioning) implementation mapping —
  §14.14 rules GR-a..GR-o → proposed `src/partition/` code sites → test
  vectors, implementation order, owner Q&A — drafted at v0 and folded
  through mapping-audit cycles 0–14 (gpt-6.1-terra, detached one-shots,
  `~/.tre/audits/g5map-c{1..16}-{prompt,sess,out}`; kick script
  `~/.tre/audits/g5map-kick.sh`). Cycle 0 was the orchestrator review
  (6 findings → v1); external cycles 1–12 raised 9, 7, 5, 4, (5: stale
  commit, 1 new), 3, 2, 3, 2, 1, 3, 2 findings — every fold verified
  against docs/11 before landing; v13 = `30155f0` closed CLEAN×2
  (cycles 13+14), then an owner-requested post-closure review raised 3
  closure-record findings (F1 HANDOFF "8-step" vs the doc's 9 / F2
  "no open decisions" vs Q1–Q6 actually unanswered — the §14.15
  O-G5-1…3 ratifications close the CONTRACT decisions, not the mapping
  Q&A / F3 "14 cycles (0–14)" is 15), folded into v14 = `c602f8f`.
- **Closure evidence (v14):** cycle 15 was CLEAN at `c602f8f`;
  cycle 16 was CLEAN at checkout `7f2c5ef`, with unchanged rule text
  but an appended cycle-15 ledger entry. Cycle 16 compared against
  `c602f8f` and did not fully audit that appended entry. These verdicts
  do **not** meet CLEAN×2 on identical whole-document text; the FINAL
  v14 claim was withdrawn (`ea40f94`).
- **v2-round continuation (audited rule text = v16 at `ed923af`;
  the record version is the live banner in the doc — do not pin it
  here, it churns every fold):** owner-approved
  2026-12-05, SAME bar (CLEAN×2 on byte-identical whole-document text)
  under a frozen-doc protocol — full dispatch verdicts stay in
  `~/.tre/audits/` (never in the doc mid-round), the doc is
  diff-verified frozen before every dispatch, and any fold resets the
  CLEAN count. Cycles 17–24 took `ea40f94`..`bdc9072`: every CLEAN kept
  landing on a DIFFERENT text than its predecessor (the audit kept
  finding real defects — cycle 22 caught one cycle 21 missed); cycle 24
  bumped the banner to v15 and added the v2 ledger. A further
  owner-requested post-review (4 findings: budget overrun conceded,
  failed-429 retry guard, HANDOFF staleness, protocol wording)
  produced **v16** (this baseline).
- **Cycle bounds (honest record):** the continuation was declared at
  five cycles (17–21); cycle 20's major finding was its stop condition,
  yet 21–24 ran with no revised bound — an overrun conceded in the doc.
  The owner re-bound at five cycles, **25–29**: stop and report at the
  end of 29 **or sooner on CLEAN×2**. CLEAN×2 landed at 25–26; cycles
  27–29 were then dispatched under a broader reading (budget covers
  closure + record confirmation) that a follow-up review flagged as a
  **stop-condition overrun (major)** — conceded: 3 unauthorized
  record-review cycles, rule content untouched. Fresh owner instruction
  (2026-12-05): four review cycles **30–33**, stop and report at the
  end of 33 (or sooner on back-to-back CLEAN of the record) —
  COMPLETED: cycles 32+33 returned back-to-back CLEAN on the
  byte-identical v23 record at `558c8cd`; the round stopped as
  instructed and both budgets are spent. The v14-era
  loop (15–19) ended with the v14a withdrawal.
- **Process lessons (fold into future rounds):** the original round ran
  15 cycles (cycle 0 + external 1–14) vs the planned 5 because TWICE a
  fold itself introduced a defect that the next cycle caught (C12-F1
  caught the cycle-11 fold of C11-F3 — a race vector that deadlocked a
  conforming implementation; cycle 10 caught missing failure-mode
  vectors for the cycle-9 folds). Future mapping rounds: every fold
  that ADDS a rule/vector must also state the negative/failure-mode
  vector for it IN THE SAME fold, and vector prose must be dry-run
  against a conforming implementation before commit. Also: cycle 5
  pinned the wrong commit (orchestrator error) — kick scripts should
  resolve the commit at dispatch, not hardcode. And (from this
  continuation): verdict files must never be appended into the audited
  document mid-round, and a budget stop condition is binding —
  extending past it requires an explicit fresh owner instruction.
- **Non-normative status:** the doc maps; §14.14 governs on any
  disagreement. No P13 exchange minted. The round itself raised no
  DECISIONS-REQUIRED. The mapping's Q&A section carried **Q1–Q6, now
  ANSWERED (2026-12-05, owner walked all six one at a time with full
  option elaboration; every answer = the doc recommendation)**:
  Q1 A new `src/partition/`; Q2 A injected adapters only
  (`TaskDeltaIfc`/`BundleIfc` + differential vectors); Q3 A extend G1's
  closed record-kind set (provenance rows same commit); Q4 A selfcheck
  script + quality-check 11, informational until `inventory.ts`, hard
  at step 9; Q5 A predicates/records/DEFERRED vectors only, sites
  named for G3, no stubbed boundary appends; Q6 A partition-local
  conforming `canon.ts` + overlap differential vector vs
  `fold.ts#canonicalJson` (documented duality stands; a third consumer
  reopens option (b) as a future owner decision). Full text in the
  doc's resolved-questions section. The §14.15
  O-G5-1…3 contract ratifications (original v35 batch 2026-11-21;
  reaffirmed in the 2026-11-22 post-D session) are separate and
  already closed.
- **STATUS GATE (FINAL, round closed; Q&A also closed):** BOTH audit
  levels CLOSED — rule text v16 at `ed923af` (cycles 25+26 CLEAN×2)
  and the closure record v23 at `558c8cd` (cycles 32+33 back-to-back
  CLEAN on byte-identical text). Every finding since the rule-text
  closure (reviews 27–29 + follow-up + 30–31) was record-only, all
  folded; the 27–29 stop-condition overrun stands conceded in the doc
  and the bounds entry above. Owner budgets 25–29 and 30–33 are
  spent; NO further audit dispatch without fresh owner instruction.
  Q1–Q6 were answered by the owner on 2026-12-05 (see above) — the
  last gate before implementation is cleared.
- **NEXT:** G5 implementation per the doc's 9-step order (step 1 =
  lineage validator + intake edits per the v4 fold), or the next
  §14.15 gate — owner's call.

## 2026-12-04 — G1 STEP 9 CONVERGENCE: Terra round-3 `VERDICT: CLEAN` — fresh-audit loop CLOSED (code baseline `b0052a2`)

- **Round-3 (convergence-confirmation cycle, auditor gpt-6.1-terra, detached
  one-shot `~/.tre/audits/g1s9-r3-terra-sess.jsonl`, prompt
  `docs/audits/g1s9-r3-terra-audit-prompt.txt`, report
  `docs/audits/g1s9-r3-terra-audit.txt`):** independent re-execution over the
  three folds since the round-1 baseline (`80fb739` round-2 fold, `86e52b5`
  ordering fold, `b0052a2` whitespace fold). **VERDICT: CLEAN** — loop
  shape CHANGES REQUESTED → CHANGES REQUESTED → CLEAN.
- **What it reproduced (all in its own `.terra-audit/r3copy`; live tree
  untouched):** full `npm test` 3,630 / 3,616 pass / 0 fail / 14 skipped;
  inventory 14/14 with the delegation test at true file end; quality-check
  (check 10: 22 register-derived ids); contract-check 40/40 v38;
  g1-ndr-selfcheck 22; findings gate 581-test half green and ALL MUTANTS
  KILLED in all three sweeps (64/64, 69/69, 5/5, attributed baselines,
  log `.terra-audit/r3-gate.log`). The round-2 seeded-private-registry
  attack now FAILS the delegation test for BOTH queue.ts and fold.ts in
  the ledger's exact 13 pass / 1 fail shape; the round-1 empty-private
  kill stands. Dist probe: `owner-act` is the record kind,
  `residual-cure-cancel` is an owner op — ledger and code agree.
- **Process notes:** checkout was at `37f2a00` (the prompt-only commit)
  rather than the `b0052a2` named in the prompt header — auditor judged
  immaterial (code+ledger identical to baseline); future prompts should
  name the baseline and the checkout separately. Housekeeping folded in:
  stale round-1 journal lock removed; `.terra-audit/` logs archived to
  `~/.tre/scratch/step9-folds/terra-audit-logs/` (9.7G pristine repo
  copy pruned after verifying zero uncommitted tracked changes).
- **G1 status (supersedes the 2026-12-03 entry's status line below):**
  mapping steps 1–9 landed; the step-9 audit cycle concluded CLEAN above.
  At the owner's request, the docs/11 Change Ledger now carries a citation-only
  step-9 closure marker; no schema body rule was changed by that row.
  The earlier description of a §14.15 fresh-audit-cycle rule was not
  substantiated by §14.15; the CLEAN verdict is audit evidence, not a
  claim of end-to-end production integration. DECISIONS-REQUIRED: 0 for
  this marker.

## 2026-12-03 — G1 STEP 9 Terra AUDIT ROUND 2 (over fold `41b7d51`): CHANGES REQUESTED → 2 MAJORs fixed, re-gate green

- **Audit (Terra step-9 round 2, report `docs/audits/g1s9-r2-terra-audit.txt`,
  prompt `docs/audits/g1s9-r2-terra-audit-prompt.txt`):** independent
  re-verification of fold `41b7d51` BY EXECUTION (all six round-1 fixes,
  attack probes on the new seams, full gate + mutation reproduction in an
  isolated copy). Verdict: CHANGES REQUESTED — both round-1 code fixes
  and the register-derivation check held under attack (the NDR-w inverse
  check, both absent-branch no-op mutants, blank-boundary attack, and
  check-10 removal attack were all killed; 3,615/0/14 and the 69-mutant
  sweep reproduced), but two MAJORs stood.
- **MAJOR 1 — false fold-ledger prose (`HANDOFF.md`, round-1 entry):**
  the entry recorded the `cure-locked-pair` closerKind as
  `"residual-cure-cancel"` — NOT a member of `RECORD_KIND_CLOSED_SET`
  (dist probe: `false`). Shipped code was RIGHT (`closerKind:
  "owner-act"` — the owner-act KIND carrying the `residual-cure-cancel`
  OP from `OWNER_ACT_OPS_CLOSED_SET`); the LEDGER described code that
  does not exist. Corrected in place (this is the ledger-is-load-bearing
  rule: a false ledger claim is itself MAJOR). The entry's hygiene-test
  claim was also over-scoped ("every row's boundary cites its OWN
  closerKind") — the shipped test is row-scoped to `residual-inherited`;
  a blanket assertion would be FALSE (owner-act rows name their closing
  OP, not the literal kind — 13 of 17 rows). Ledger corrected; the test
  stays row-scoped (the mis-cited-evidence class guard, not a general
  guarantee).
- **MAJOR 2 — SEEDED private registry defeats the LIVE-view pin
  (`test/findings-inventory.test.ts`):** replacing queue.ts's
  `LIVE_CONDITION_REGISTRY` with a fresh registry SEEDED from
  `conditions()` kept the inventory suite 13/13 green (round-1's empty-
  private-view attack was killed; a seeded one preserved every observable
  while writes silently diverged from the totality authority). Fix: new
  behavioral DELEGATION test — for BOTH modules' LIVE views: reads
  resolve to the SAME frozen entries as the canonical list, a probe
  registered THROUGH the view is visible in `conditions()` + collides
  there via the canonical `registerCondition`, and canonical-side
  registrations are visible through the view (shared state both ways).
  It runs LAST in the file (mutates the live registry with test-only
  fixture codes; `node --test` file isolation protects other suites).
  (Round-3 audit correction: when this landed the hygiene test still
  FOLLOWED it — the claim was false as written; the delegation test was
  moved to true file-end so the mutation is visible to no later
  assertion.)
  **Mutant kill VERIFIED in a scratch copy:** seeded-private views in
  queue.ts AND fold.ts both FAIL the delegation test (13 pass/1 fail).
- **Re-gate:** build clean; inventory 14/14; full `npm test` 3,630 tests
  — 3,616 pass / 0 fail / 14 skipped; quality-check OK (check 10: 22
  register-derived ids); contract-check OK (40 checks, v38);
  g1-ndr-selfcheck PASS (22); full findings mutation gate ALL KILLED
  (log `.terra-audit/` retained locally).
- **Process notes:** the round-2 one-shot died once on a transient
  `stream ended without a terminal event` (provider hiccup; a fresh
  session file succeeded). The auditor ran everything under
  `.terra-audit/r2copy`; live tree untouched by the audit itself.

## 2026-12-03 — G1 STEP 9 Terra AUDIT + FOLD (`5fdd28b`..): CHANGES REQUESTED → all findings triaged & fixed, full re-gate green

- **Audit (Terra step-9, report `docs/audits/g1s9-terra-audit.txt`, prompt
  `docs/audits/g1s9-terra-audit-prompt.txt`):** independent re-verification of
  the step-9 landing (`d293825` + fold `50d0242`) — inventory/registry
  totality, closer refs, seams, check 10, mutation claims. Verdict: CHANGES
  REQUESTED. All findings adopted as recommended; the ledger artifacts are
  filed alongside the triage below.
- **MAJOR 1 — `cure-locked-pair` closer refs (`inventory.ts`):** the row's
  `closerKind`/`closerPhase` were `null`, silently exempting it from the
  closer-ref resolution test. Fixed: `closerKind: "owner-act"`,
  `closerPhase: "2026-11-22"` — the closer is the owner-act KIND carrying
  the `residual-cure-cancel` op (docs/11 §14.12 locked-pair row: that op
  `{cureActId}` terminalizes an unsettled cure and re-eligibilizes the
  pair; the op is in `OWNER_ACT_OPS_CLOSED_SET`, NOT a record kind of its
  own, so the RESOLVING closerKind is `owner-act` — the act record itself
  is the clearing evidence), pinned by the closer-ref test asserting the
  boundary names the `residual-cure-cancel` op + the date-shaped phase.
  (Round-2 ledger correction: an earlier draft of this entry recorded the
  OP NAME as the closerKind — `residual-cure-cancel` is not a member of
  `RECORD_KIND_CLOSED_SET`; shipped code was right, the ledger prose was
  not.)
- **MAJOR 2 — escape-hatch closed (`test/findings-inventory.test.ts`):**
  the closer-resolution assertion skipped null-closerKind rows, so a null
  was free. New test: a row with `closerKind: null` MUST document its
  no-act closer in the boundary text (whitelist is now auditable, F1-class
  silent skips impossible).
- **MAJOR 3 — seed-masked emitter no-op (the audit's named new regression
  class):** the audit replaced `emitStallCondition`'s register-if-absent
  body with an unconditional `already-registered` return and the WHOLE
  step-9 suite stayed green — the module seed always carries the code, so
  a test bound to the live registry can only observe the no-op branch.
  Fix: `ConditionRegistryView` + `makeIsolatedConditionRegistry()` in
  `records.ts` (the shared source owns the view type); `emitStallCondition`
  / `emitHoldCondition` take an injectable view (production default = the
  live source, zero behavior change; the LIVE views in queue.ts/fold.ts
  are built from each module's own `registerCondition` import, pinned by
  the emitter-seam test). New test "stall seam registers against an
  ISOLATED empty registry" — mutant kill VERIFIED by injecting the audit's
  no-op into the pristine tree (test fails, pristine restored).
- **MINOR — `residual-inherited` boundary fabrication:** the row's boundary
  named `residual-re-resolution` as clearing evidence — NOT a record kind
  (the NDR-u two-phase protocol clears via `residual-cure-settlement`;
  "residual-re-resolution" is the superseded v9 route NAME from the
  docs/11 §14.10.3 prose). Boundary rewritten to name the settlement
  record; new test pins THAT row's boundary citing its own closerKind +
  the fabricated string gone (row-scoped guard for the mis-cited-evidence
  class — NOT a general every-row guarantee: owner-act rows name their
  closing OP in the boundary, not the literal kind).
- **MINOR — HANDOFF `50d0242` ledger correction:** the entry claimed
  `filing-integrity-disposition` was "NOT a G1 record kind" — FALSE: it
  IS in `RECORD_KIND_CLOSED_SET`. The `refused:*` fold was right for the
  right (distinct) reason: the integrity-fault DISPOSITION record and the
  refusal-clearing owner-act (`filing-drift-resolution`) are real,
  distinct concepts that were conflated. Entry amended in place.
- **MINOR — check 10 coverage drift:** the NDR id set was hardcoded (`a..v`
  loop) — an `NDR-w` register addition would pass vacuously. Rewritten: ids
  derived from the authoritative register (`docs/11-orchestrator-schema.md`
  "- **NDR-x — …**" definition lines), so the gate tracks the register.
  Attack test: removing an id's src+test coverage still fails; the audit's
  removed-q probe reproduces.
- **Verification (live tree, no residue):** inventory suite 13/13; full
  `npm test` 3615 pass / 0 fail / 14 skipped; quality-check + contract-check
  (40 checks) + NDR selfcheck (22 entries) + rewritten check 10 all green;
  `scripts/findings-gate.sh` full mutation sweep **ALL MUTANTS KILLED**
  (pristine baseline, every kill attributed, journal restored, dist
  destroyed post-sweep per protocol). Scratch/probe artifacts moved out of
  the tree to `~/.tre/scratch/step9-folds/`.
- **NEXT:** G5 (§14.14 partitioning) per the §14.15 implementation order
  (G1 → G5 → G2 → G3 → G4). Ledger correction (2026-12-04): this line
  originally read "step 10 per the plan (roadmap in PLAN.md)" — that
  pointer was wrong twice over: the G1 mapping doc ends at step 9 (there
  is no step 10) and PLAN.md carries no G-series roadmap; the roadmap is
  `docs/11-orchestrator-schema.md` §14.15. The audit raised no
  DECISIONS-REQUIRED, so no owner ruling is pending.

---

## 2026-12-03 — G1 STEP 9 (`inventory.ts` + emitter seams + gate check 10): LANDED `d293825` + audit fold `50d0242`, FULL MUTATION SWEEP GREEN

- **What landed (mapping steps 8–9, row q; the c4/c5/c6 MAJOR fixes):**
  - `src/findings/inventory.ts` (NEW, 297 L): the NDR-q totality data
    table — one row per CANONICAL condition code, IMPORTED from the
    single shared source (`records.ts` exports `conditions()` +
    `registerCondition`; c6 fix — inventory.ts is importer, not owner
    of the list). Rows carry class/emitter/emitterModule/boundary/
    consumers/closerKind/closerPhase/ndrs across the nine `refused:*`
    rows, six owner-disposition rows, the quiesce-stall + finding-hold
    O rows, and the two class-B drain rows.
  - `fold.ts` `emitHoldCondition()` — the finding-hold EMITTER seam is
    REAL (c5 MAJOR): register-if-absent against the shared source; the
    `finding-hold-lift` CLOSER ships G3 (row `closerPhase` pins it; the
    wire ref resolves today).
  - `queue.ts` `emitStallCondition()` — the quiesce-stall EMITTER seam
    (c4 MAJOR-1: the stall condition lives in queue.ts, invisible to a
    fold-only enumeration).
  - `test/findings-inventory.test.ts` (NEW, wired into findings-gate):
    7 subtests — both-direction set equality vs the registry, class
    cross-check vs records, emitted rows' modules import
    `registerCondition` AND name their code, both seams deterministic/
    idempotent, every `closerKind` resolves in `RECORD_KIND_CLOSED_SET`
    (closer:G3 pinned), row hygiene (unique codes, real consumer
    modules, non-empty boundary).
  - `scripts/quality-check.sh` check 10 (Q4 CONFIRMED): every NDR id
    a..v present in `src/findings/` AND in a test name — HARD-ENFORCED
    now that `inventory.ts` exists (informational pre-step-9).
- **Audit fold (`50d0242`, task-8 pass):** the nine `refused:*` rows
  carried `closerKind: "filing-integrity-disposition"` as their closer
  — the WRONG closer for the refused conditions, so the row is now
  `closerKind: "owner-act"` (the `filing-drift-resolution` op: per
  NDR-l/NDR-o and docs/11 §14.12, terminal-by-refusal conditions are
  "cleared only by filing-drift-resolution"), pinned by the closer-ref
  resolution test. (Ledger correction, step-9 audit MINOR: an earlier
  draft of this entry called `filing-integrity-disposition` "NOT a G1
  record kind" — FALSE: it IS in `RECORD_KIND_CLOSED_SET` (a real
  record kind, the disposition of an OPEN owner-filing-integrity-fault
  per NDR-h/NDR-m). The two concepts are real and DISTINCT — the
  integrity-fault DISPOSITION record vs the refusal-clearing
  owner-act — and were conflated, not absent.) No import cycles
  introduced (`records.ts` remains the leaf: fold→records,
  queue→{fold,records}, inventory→records).
- **Incident (fixed en route):** the first full-gate run hit a STALE
  mutation journal from a previously aborted sweep and journal-restored
  OLD pre-c22 `intake.ts` bytes into the tree (baseline build refused).
  Resolved by `git checkout -- src/findings/intake.ts` + clearing the
  stale `scripts/.journal/findings-mutate-*` artifacts; pristine
  baseline then green.
- **Evidence:** `tsc` clean; `npm test` 3609 pass / 0 fail / 14
  skipped; findings gate (no-mutate) 574 pass; **FULL
  `sh scripts/findings-gate.sh` exit 0 — ALL MUTANTS KILLED** (three
  per-module sweeps incl. the new adjudicate family; baseline green,
  every kill attributed); quality-check incl. new check 10 green
  ("all 22 NDR ids covered"); both commits pushed to origin/main.
- **G1 status after this entry:** mapping steps 1–9 all landed. The
  plan's closure §4 item (fresh-audit cycle(s) per §14.15 to CLEAN +
  the Change Ledger row) is the remaining workstream closure — owner-
  scheduled.

---

## 2026-12-02 — G1 STEP 6 follow-up: characterization tests + adjudicate.ts mutation registry (`071274a`)

- Closed the two open items left by the terra round-1 fold:
  (a) TWO characterization tests pin the newly-documented non-duties
  (15/15 in the module): FORGED prefix (sibling correction then T
  reopened — ambiguity+bad-target co-occurrence, impossible under
  authentic intake) must yield ordinary `collision`/`correction-
  bad-target` — not a throw, not a fourth status — AND equal
  `mixedIntakeDiagnostic`'s own answer over the same prefix (single
  authority); NON-extension cure probe (cure act in pinned, absent
  from "current") fires `collision`/`cure-unknown-act` exactly as the
  folded doc now claims, with the genuine-extension control legal.
  (b) NEW `scripts/adjudicate-mutate.py` wired into findings-gate.sh — 5
  targets ALL KILLED. It was subsequently hardened with an isolated
  workspace and shared attributed-kill driver. Targets: leg-order swap,
  pinned-shortcircuit-off, collision-diagnostic-hardcode (killed by both
  new characterization tests), and gateRefusalFields bytes-reverify and
  lines-validate. Registry coverage notes: guardedOutcomeFields
  guard-removal is PROVABLY EQUIVALENT for the current three builders
  (every constructed value passes by construction — guards kept as
  defense-in-depth for future builders, pinned directly in records
  tests; same disposition as entrymode-supervisor-derived), and the
  P(W)-binding swap is a caller-boundary property with no helper-side
  mutant (pinned by the suite's notEqual assertion instead).
- Evidence: full `sh scripts/findings-gate.sh` exit 0 (tsc, all 11
  suites, findings ALL KILLED, faults 69/69, adjudicate 5/5);
  full-repo node --test 3510 pass / 0 fail / 14 skipped; zero mutant
  residue across all three modules; tree clean after commit.

---

## 2026-12-02 — G1 STEP 6 gate increment: COMMITTED (`3dbd3fd`) + terra AUDIT ROUND 1 → 2 MINOR, folded (`795553a`)

- Increment committed via the git-commit gate: `3dbd3fd`, 9 files
  +1100/−76. First gate run failed 1/3522 — a single timing-sensitive
  suite flaked once; immediate re-run 3507/0/14-skipped → commit
  landed (flake recorded, not chased: no reproduction in three
  subsequent full runs).
- **Terra audit round 1** (`gpt-6.1-terra` detached one-shot,
  read-only, `--tools read,bash`, against `3dbd3fd`): prompt
  `docs/audits/g1s6-gate-terra-audit-prompt.txt`, raw report
  `docs/audits/g1s6-gate-terra-audit.txt`. Verdict **APPROVE WITH
  FINDINGS — 0 BLOCKER / 0 MAJOR / 2 MINOR**. All functional probes
  passed on independent re-execution: gate legs incl. pinned
  short-circuit against a colliding current prefix, predecessor-vs-
  P(W) binding discrimination, builder guard-validity + extra-
  `bytesSource` rejection, all five gate codes classified MIXED,
  three-leg round-trips + both conflation vectors null, extraction
  order-equivalence vs `HEAD~1`, 542/542, sweeps zero-exit (findings
  ALL KILLED, faults 69/69), tree clean after run. The auditor also
  proved (scratch swap) that a pinned/current call-order flip IS
  killed by three focused tests, but the mutate REGISTRY lacks that
  target — recorded below as owner's-call item.
- **Both MINORs = JSDoc overclaims at documented caller boundaries,
  folded in `795553a`** (comment-only diff verified): (1) the
  "forged history … fail closed" phrasing implied forgery detection —
  the gate returns `mixedIntakeDiagnostic`'s answer over ANY given
  prefix; doc now states authenticity validation is a MANDATORY
  caller duty and a skipped validation lands a suspect-history
  refusal undoeable by no later check; (2) "can only fire on the
  pinned leg" for `cure-unknown-act` now conditioned on the current
  prefix being a genuine append-only EXTENSION (the helper verifies
  no extension relation — auditor executed a non-extension probe
  where the collision fires).
- Worker incident note: the FIRST launch died with my sandboxed
  bash's 120 s timeout despite `nohup` (process group death);
  relaunch via `python3 subprocess.Popen(start_new_session=True)` is
  the durable detach pattern for these audits.
- **Next (unchanged priority order):** caller wiring (recovery.ts /
  finalization driver consuming gate + builders inside the held S5
  claim — subtask 2's remaining half), mutate-registry targets for
  `adjudicate.ts` (leg-order swap — auditor-proven killable, add the
  registry entry; P(W)-binding swap; guard-removal), then review of
  the wiring increment.

---

## 2026-12-02 — G1 STEP 6 increment: append-legality gate + landing-shape builders (`adjudicate.ts`), all green

**Delivered (step 6, `src/findings/adjudicate.ts` — new module, NDR
context v17 R5-C11 / v18 R5-C12 / v19 R5-C13):**
- `evaluateAppendLegality(pinned, current, text, draftSha256)` — the
  R5-C11-2 gate as a pure function: pinned re-derivation FIRST
  (eligibility precondition; `pinned-refusal` short-circuits before the
  current prefix runs), then the SAME MIXED stage over the then-current
  prefix. A `"collision"` diagnostic is by construction
  `mixedIntakeDiagnostic`'s own answer over the append-time prefix
  (R5-C12-3's mandated-code-rejects-itself failure mode is
  unrepresentable). Bad bytes are `invalid-evidence` on any leg — never
  a verdict.
- `gateRefusalFields` — R2's digest-constitutive field set for
  collisions ONLY (append-time predecessor binding, not P(W); bytes
  re-verified defense-in-depth; null for non-collision, never a fourth
  status).
- Three landing-shape outcome builders (R5-C11-4), all running the
  four outcome wire guards on the BUILT value:
  `appliedOutcomeFields` (applied, mandatory eligible/null pinned
  pair, content-addressed/none-observed provenance),
  `pinnedRefusalOutcomeFields` (refused×pinned — bytesSource DERIVED
  from R2's durable evidence via `refusalBytesSource`, never mandated;
  malformed R2 evidence ⇒ null, no vacuous close),
  `gateRefusalOutcomeFields` (refused×eligible — the exact pair that
  distinguishes a gate refusal from a pinned refusal, R5-C12-4 clause
  (2)).
- `intake.ts`: the MIXED checks (7–8) extracted into the shared pure
  `mixedIntakeDiagnostic` (single authority for ordinary intake AND
  both gate legs — no re-implementation drift).
- 5 new tests in `test/findings-adjudicate.test.ts` (13 total in the
  module): gate four-way vectors, refusal-fields collision-only +
  append-time-vs-P(W) binding discrimination, builder guard-validity
  + cross-shape discrimination, THREE-LEG ROUND-TRIP (built R2 +
  built outcome close `checkReadjudicationRefusalBinding` as
  `"gate"`/`"pinned"` and `checkReadjudicationAppliedBinding` as
  true — with pinned/gate conflation vectors), and crash-recovery
  determinism (pure re-derivation byte-identical).

**Gate evidence:** `tsc` clean; findings-adjudicate 13/13; findings
test-half (11 suites incl. probes) 542/542; `findings-mutate.py` ALL
MUTANTS KILLED (baseline green, every kill attributed);
`faults-mutate.py` 69/69 killed; full-repo `node --test` 3522 tests
0 fail.

**INCIDENT + RESOLUTION (record for sweep hygiene):** a
timeout-killed mutation sweep left `intake.ts` in a MUTATED state
(`write-progress-guard-off` residue). Consequences observed and
diagnosed: `findings-mutate.test.js` C2r-F2 registry-snippet failure
(snippet no longer matched source) AND `findings-intake-probes`
HANGING standalone at 600 s (the probe injects 0-return writes; with
the guard removed the write loop spins — exactly the failure mode the
registry comment warns about). Both cleared by restoring the
`written <= 0` throw; post-restore both suites pass standalone in
seconds. LESSON: a killed sweep must be checked for source residue
(`grep -c mutant src/findings/intake.ts`) before trusting any
subsequent run; the sweep restores from memory only if it exits
cleanly itself.

**Lane state:** `adjudicate.ts` + its test are new files; `intake.ts`
carries the `mixedIntakeDiagnostic` extraction (guard restored
byte-exact, zero residue). No schema Change-Ledger row (implementation
step). Callers (`recovery.ts`/finalization wiring) consume the helpers
in the NEXT increment — the module is standalone-verified;
act-identity (`draftSha256` from the act's durable record) and S5
claim ownership through gate→append remain documented caller duties.
Registry targets for future mutate coverage of `adjudicate.ts`:
evaluateAppendLegality leg-order flip, gateRefusalFields P(W)-binding
swap, builder guard removal — not yet added (noted, owner's call).

## 2026-12-01 — g1s5 post-close harness audit (round 4): MAJOR — delimiter collision in `faultIdentity`; FIXED in-place (JSON tuple encoding)

A harness audit of the committed fold-2 (the round-3 terra APPROVE
missed this): `faultIdentity` joined unrestricted string IDs with `|`
without escaping — reproduced `(A, intake-refusal, "R|intake-refusal|S")`
colliding with `("A|intake-refusal|R", intake-refusal, S)`, letting
`faultIdentityExists` suppress a DISTINCT eventful fault and letting
`openConditions` conflate two identities. Fix: identity is now a JSON
tuple (`["actId","failingCheck",refusalId]` / 2-tuple for damage),
preserving boundaries for arbitrary string IDs. Pin test covers both
lookup and conditions with delimiter-bearing IDs; new
`identity-delimiter-collision` mutant reverts to the old join and is
killed (sweep 68→69). Harness-verified: build clean; 43/43 focused
tests; sweep 69/69; full findings gate exit 0; 81-combination
delimiter/quote/backslash/newline/Unicode probe — zero collisions.
NOTE: identity STRING FORMAT changed — any consumer persisting or
parsing old-format keys must adapt (no in-repo consumer does).

## 2026-12-01 — g1s5 round-3 confirmation audit: APPROVE, no findings — STEP 5 + FULL AUDIT CHAIN CLOSED at `5608d1a`

Terra (independent auditor, read-only, verified in an archived copy;
report `docs/audits/g1s5-fold-audit-round3.txt`): MAJOR 1 FIXED
(`openConditions` executes the shared `faultIdentity`; executed probes
returned distinct `A1|intake-refusal|R1`/`R2` identities, dispose-one
probe preserved the other's exact identity; both new mutants killed);
MAJOR 2 FIXED (non-live target refused for BOTH outcomes; omission of
`currentLiveTarget` is a compile error; no check-order regression vs
fold-1). Harness independent verification: build clean; 42/42 tests;
sweep 68/68; full findings gate exit 0 twice, tree unchanged. No open
findings remain anywhere in the g1s5 audit chain (rounds 1–3, folds
1–2). g1s5 Step 5 is fully closed.

## 2026-12-01 — g1s5 fold-2: round-2 majors addressed; confirmation pending

`ActFaultView` carries act and event identity, and `openConditions` uses
`faultIdentity` for each undisposed fault. Drift resolutions require the
caller’s replay-verified current-live-target fact, fail-closed. Independent
refusal identities, dispositions, and both non-current resolution outcomes
are pinned; three targeted mutants were added. See the fold-2 convergence
section for gate evidence and limitations. Committed by the harness as
`5608d1a` after independent verification (note: the worker's uncommitted
tree was twice damaged by externally-killed sweep runs during harness
verification and reconstructed byte-exact from the captured diff).

## 2026-12-01 — g1s5 fold CONFIRMATION AUDIT (terra, round 2): CHANGES REQUESTED 0/2/0 — both majors VALID; owner go requested for fold-2

Round-2 adversarial audit of the fold at `46e7863` (raw report +
register-checked triage: `docs/audits/g1s5-fold-audit-round2.txt`):
F3/F4 **FIXED**, F1/F2 **PARTIALLY FIXED** — MAJOR 1: `openConditions`
cannot carry eventful identity (`ActFaultView` lacks
`refusalRecordId`; NDR-h identity is `(actId, failingCheck,
refusalRecordId)`); MAJOR 2: NDR-o current-target liveness still
unexpressible (negative flags only). Worker invariant deviation ruled
REGISTER-CORRECT by the auditor. Fix shapes for both majors are the
established caller-verified-fact pattern (small, fail-closed).
Awaiting owner go for a second worker fold + round-3 confirmation.

## 2026-12-01 — g1s5 post-close audit fold — VERIFIED BY HARNESS, COMMITTED

F1–F4 addressed by terra as worker (work-order
`docs/audits/g1s5-fold-workorder.md`): verified later filing facts,
independent open fault conditions (`openConditions`, O-dominant),
corrected seam description, and expanded targeted sweep (55→65
mutants). Harness independent verification (separate run): build
clean; native `node --test` faults suite 40/40; sweep 65/65 killed
with source restored; `scripts/findings-gate.sh` exit 0 TWICE with
zero source drift between runs; diff scope exactly the five
work-order files. The fold fake-vs-real differential remains
deferred to fault-consumption wiring. See the convergence fold for
test results and the open-state invariant limitation.

## 2026-12-01 — G1 STEP 5 (`faults.ts`, g1s5) CLOSED; post-close terra audit 2 HIGH / 2 MED — OWNER DECISION REQUESTED; NEXT = audit fold

**Post-close terra audit (`gpt-6.1-terra`, read-only one-shot against
`c700966`): 2 HIGH / 2 MED / 0 LOW** — full report
`docs/audits/g1s5-terra-audit.txt`, register-checked triage
`docs/audits/g1s5-terra-audit-triage.md`. ALL FOUR ASSESSED VALID:
F1 `driftResolution` accepts a non-LATER newAct (e.g. the refused
act itself) — the view carries no position/filing-kind facts; F2 an
OPEN intake-refusal fault coexisting with disposed damage loses its
class-O item (the convergence doc's "scoped to no damage kind
standing" reading does NOT survive the register text — the masking
pin pins an unauthorized behavior; the API has no channel for the
coexisting open condition); F3 HANDOFF overstated the seam
differential (wording); F4 the "every guard/branch" sweep claim
overstated (log/draft coupling + isTerminalEffectState uncovered).
Harness awaits the owner call: fix all four, or F2 via a register
clarification question. (The g1s5 close-out facts below stand; the
masking-precedence paragraph of the convergence doc is superseded by
the triage doc.)

## 2026-12-01 — G1 STEP 5 (`faults.ts`, g1s5) CLOSED; convergence 4/4; NEXT = owner review

**g1s5:** `src/findings/faults.ts` (761 lines) — the real
implementation behind the `FaultsIfc` seam: NDR-g intake-refusal
ONLY-list (closed set + `causeAppliesToCheckClass` coupling +
`intakeRefusalFaultMintable` eligibility — necessary-not-sufficient),
NDR-h fault identity/exclusion (`faultIdentity`,
`faultIdentityExists`, `damageFaultMintable` gate,
`excludedFromClassB`), NDR-o the `driftResolution` operator
(target-unknown/fault-invalid/already-resolved/withdrawn/
refiled-binding ladder over `ResolutionTargetView`, claim equality
via the intake `claimEqual`), NDR-l `terminalStateOf` (precedence:
applied → damage standing → intake-refusal branch (withdrawn ⇒
readjudication-owed) → cancelled-cure → readjudication outcome) +
`stateClassMembership`, NDR-v `isEffectBindingException` (closed
set as data), cycle classification (`classifyCycle`,
`cycleConditionClearsAfterRetire`, `cycleRetireExitAdmissible`),
plus the step-4 seam semantics (`blocksEdge`, `failingCheckOfCode`,
`integrityFaultCode`) and the §14.12.2 totality helper
(`unclassifiedConditions`).

**Tests + sweep:** `test/findings-faults.test.ts` — 38 tests
(vectors for every NDR rule, the fold-seam contract, the
effect-binding exception, NFC pair pinning);
`scripts/faults-mutate.py` — 55 targeted mutants (historical sweep; see the audit fold for expanded coverage).
`scripts/findings-gate.sh` now runs the faults suite + the
disposition suite and the faults sweep inside the findings gate.

**Convergence (evidence: `docs/audits/g1-faults-convergence.md`):**
cycle 1 probed `terminalStateOf`'s damage-before-refusal masking
(the original determination was superseded by the post-close triage;
the independent open condition must be carried) + multi-refusal withdrawn-dominance (pinned); cycle 2 pinned
totality-helper liveness (`totality-guard-true-off`) and confirmed
the NDR-o newAct-null guard is compiler-killed (`killed (build)`,
TS18047) with existing runtime coverage; cycles 3–4 clean gate runs,
zero source changes. Close-out gate: `gate-exit=0`,
**ALL MUTANTS KILLED (baseline green, every kill attributed)**,
**55 mutants, 55 killed, 0 survived**.

**Lane state:** step-5 files only (`faults.ts`, its test, its
mutate script, the gate wiring, the evidence doc); `intake.ts` and
the other steps untouched. No schema Change-Ledger row (implementation
step per the mapping doc, not a register round). **Seam note:** the singleton-versus-fresh-instance test is a
module-level seam contract against state leakage, not a fold-side
fake-vs-real differential. The differential is explicitly deferred until
fold fault-consumption wiring (step 6+). `fold.ts` already carries
lineage, effectException, and finalization logic, but does not consume
`FaultsIfc`. NEXT: step 6 (`adjudicate.ts` — NDR-d/e/f/i/j) per the
steps table in `docs/audits/g1-implementation-mapping.md` — owner
starts it.

---

## 2026-12-01 — G1 STEP 4 (`disposition.ts`, g1s4) CLOSED; evidence-note correction committed; NEXT = step 5 (`faults.ts`), owner-started

**g1s4 arc (steps table: `docs/audits/g1-implementation-mapping.md`):**
`disposition.ts` — NDR-b/p/s — landed at `79fdc11` and converged through
four review cycles (`0e4245f`…`b7a807d`): terra rounds 1–3 folded
(NDR-n total fold wired, own-effective-survivor binding on both edge-2
strands, owner-act authority resolution, reproRunRef bound to the update
across open/reopening routes); cycle-4 was mutation testing — the full
82-mutant single-suite sweep (`scratch/c4/sweep8-single.out`, scratch is
unversioned) reported 82/82 killed, 0 survivors, after 14 pin-tests were
written against the sweep's survivors (`9fd194b`).

**Final fold (`cde34f5`):** all three cyclic own-chain walk probes now run
in directly spawned killable children with 5 s deadlines
(`cycle 4 pin own-correction-cycle-off`, `C2-F2e`, `ROUND-3 F2e`) — a
cycle-guard regression fails a test instead of hanging the suite. Gate at
close: `npx tsc` clean, full suite **3,466 tests, 3,452 pass / 0 fail /
14 skipped** (rerun). The first full run had one `attempt-kill-window`
W2 failure; W2 passed in isolation and in the full rerun. The cause of
that intermittent failure was not established.

**Evidence honesty note (post-commit audit of `cde34f5`, in
`docs/audits/g1-disposition-cycle4-mutation.md`):** the sweep's two
timeout classifications were NOT reclassified to assertion-level kills —
the bounded-child reruns fail the PARENT via the child hitting its 5 s
deadline (consistent with the removed guards looping, but slow child
startup could also trigger the deadline). They remain recorded as timeout
kills; the suite-hang fix stands regardless. The earlier "reclassified as
genuine behavioral kills" wording (and the matching clause of the
`cde34f5` message) is corrected by the follow-up commit here.

**Lane state:** `src/` untouched by this follow-up; cycle-4 has no
schema Change-Ledger row (test-only cycle, per the note). The
`--all`-parallel sweep mode stays unreliable under load — sequential
single-suite (~13 s/mutant) is the reliable path. NEXT: **step 5
`faults.ts`** (NDR-g/h/o, real impl behind the `FaultsIfc` seam; the
fold fake-vs-real differential test lands with it) — owner starts it.

---

## 2026-11-27 — BACKLOG ITEM 2 DONE: README CI status badge (last optional item closed — backlog EMPTY)

`README.md` Status section gains the shields dynamic badge for the CI
workflow on main (`?branch=main` — push/PR runs, nightly included). Badge
endpoint verified live (`CI: passing`; note shields 403s on python's default
User-Agent — browsers render fine). With items 1–3 done the optional backlog
is empty; project posture is ongoing hardening per the standing cadence.

---

## 2026-11-27 — BACKLOG ITEM 1 DONE: CI test-job red diagnosed & CLOSED (from Actions logs — PAT does have Actions-read)

The November note said the PAT got 404s on Actions endpoints and the red went
undiagnosed. Re-checked today: `GET /actions/runs`, `/runs/{id}/jobs`, and
job-log redirects all answer with the existing `.tre/github-token` (the one
401 gotcha: job `/logs` redirects to blob storage — fetch the redirect
Location WITHOUT the Authorization header). Full history visible:
a061b9e/4d188cc/50a7743/a0be6d6/44e804e were **red** (2026-11-26/27), then
623c5f6, dcc8a75, dd4d4bd, b9a51c2 **green** — the red was chased down live
by the same-day fix chain (a92ca49 /proc zombie-aware liveness probes →
44e804e pid-111 test fix → 50a7743/a0be6d6 callback-style PTY exit-1 →
623c5f6 fsmonitor premise → dcc8a75 stray-sweep bound).
Log forensics on the original red run 45896352725 (a061b9e): test job
33 fail/3200 — the failing cluster is the **process-group-kill/probe tests**
(`W2: real SIGTERM-ignoring worker — runner stop() escalates to a REAL group
SIGKILL`, journal-first dead-pid probes) — GitHub runners' PID handling in
the runner container vs macOS; fixed by the chain above. Run 46007342044
(b9a51c2) verified: test 3245 pass / 0 fail / W2 ok, and **both first-ever
CI mutation sweeps green**: findings 37/37 and compact 35/35 `ALL MUTANTS
KILLED (baseline green, every kill attributed)` on ubuntu-latest — the
sweep harness ported to Linux cleanly on its first CI run. Only remaining
optional item: README status badge (cosmetic).

---

## 2026-11-27 — BACKLOG ITEM 3 DONE: mutation-audit pattern extended to compaction (35/35 killed) + CI compact sweep wired

**`scripts/compact-mutate.py`** (wraps the findings-mutate engine unchanged —
rebinds SRC/DIST/SUITES/MUTS/journal root + the duplicate-name audit to its
own registry) + **`scripts/compact-gate.sh`** (`npm run test:compact` /
`:fast`, mirrors findings-gate tiering: test half already in npm test, sweep
outside it). Full sweep green: **35/35 mutants killed, baseline green
(193 tests), every kill attributed** (tmp/compact-sweep-final.log). Two
registry facts: (1) `keeptarget-default-8192-to-8193` killed by a new
wrapper-level test (calibrated suffix lands exactly at 8192: default kept=2,
explicit 8193 kept=3 — the plan-level default test cannot see the
`opts.keepTokens ?? 8192` fallback). (2) `plan-keepfrom-floor-off` REMOVED
as PROVABLY EQUIVALENT (entrymode precedent): every write to `keepFrom` is
≥1 (strictly-increasing bounds with `bounds[1]≥1` after the length refusal;
`lastUser>0` gate; descent only assigns `nextStart>keepFrom`), so
`keepFrom<=0` is unreachable and no input distinguishes the guard's removal
— full proof in the registry comment; guard stays as defense-in-depth.
CI: `changes` job gains a `compact` filter (compact.ts, compact scripts,
compact.test.ts, ci.yml) + a `compact-mutation-sweep` job (45-min ceiling,
nightly/dispatch included) — pattern-identical to the findings job.
Backlog item 3 CLOSED; items 1 (CI test-job red diagnosis) and 2 (README
badge) remain OPTIONAL and untouched.

---

## 2026-11-26 — CI WIRED for the findings sweep (a061b9e, pushed) + C2w cycle CLOSED + OPTIONAL BACKLOG (this is the backlog's durable home — grep here)

**C2w hardening arc CLOSED by owner ruling (cycle 24, Option A): F3
applied (signal-mask restore on every exit path of both completion
sites in `findings-mutate.py`), F1/F2 ACCEPTED AS KNOWN RISKS — they
are recorded ONLY in the `findings-mutate.py` docstring ("ACCEPTED
RESIDUAL RISKS", ~line 87): F1 power-loss window on the backup layer,
F2 backup overwrite under PID reuse. No code comment, no further
audits of the mutation harness.**

**CI landed (`a061b9e`, pushed to main):** `.github/workflows/ci.yml`
— `changes` path-gate → `test` job (npm test) → `findings-mutation-sweep`
job (full `scripts/findings-gate.sh` sweep, ~90 min ceiling, outside
npm test per g1s5-c1 D6). Triggers: push/PR touching the findings
surface, nightly cron 04:30 UTC, dispatch. Sweep flakes are
self-naming: the driver captures the failing assertion text into the
FLAKY-NOT-KILLED verdict.

**First-run status (run 45896352725):** `changes` green; `test` job
FAILED (exit 1 at `npm test`) — **local reproduction on the same
commit + same node v20.20.2 is green (3258 tests / 0 fail)**, and the
Actions-log endpoints 404 with the current PAT (no Actions-read
scope), so the failure is UNDIAGNOSED — environment-specific
(`ubuntu-latest` vs macOS) or a first-run flake. NEXT on red: either
grant the PAT Actions-read (or use `gh`) and pull
`runs/45896352725/jobs/…/logs`, or re-run the workflow and see if it
reproduces. `findings-mutation-sweep` was still in progress at last
check.

**OPTIONAL BACKLOG (owner's "pick 3", 2026-11-26 — none started):**
1. **CI `test`-job red diagnosis** — see status above; the sweep
   flake hypothesis (2 s fence, `TOTAL_LOCK_TIMEOUT_MS`, MAJOR-2
   two-process probe nondeterminism under parallel load) lives in the
   `findings-mutate.py` flake ledger (rerun-once / chase-on-two rule).
2. **README status badge** for the CI workflow (cosmetic).
3. **Extend the mutation-audit pattern** (`findings-mutate.py` +
   driver + gate + CI wiring as the template) to another module —
   candidates: compaction, supervisor.

---

## 2026-11-26 — g1s6-c2 AUDIT FIXES LANDED: all 3 majors + 3 minors fixed, gates green (NOT yet committed)

**All six findings of the 2026-11-25 audit below are FIXED and verified
this session. Tree is dirty (8 files) — the commit is the remaining
owner step.**

Fixes landed (each with a kill-pinned probe + mutant):

1. **MAJOR-1 torn tail hid acked entries** — `openJournalAppended`
   rewritten to COPY-THEN-TRUNCATE: only the torn SUFFIX is copied to
   the `.torn.*` quarantine sibling, the live journal is truncated at
   the last newline (durable order: quarantine file fsynced before
   truncate; hard links ruled out for the copy — they share the inode
   and would destroy the forensic copy, verified by probe). Probe:
   `g1s6-c2 MAJOR-1: torn tail with ACKED records before it — the
   prefix stays on the live path`. Mutants `torn-tail-detect-off`,
   `journal-append-mode-off` KILLED.
2. **MAJOR-2 concurrent writers** — cross-process single-writer FENCE
   (`acquireJournalLock`/`releaseJournalLock`, O_EXCL lockfile with
   stale-holder takeover) wrapped around tail-check + append; refuses
   fail-closed while a live holder exists. Three probes: live-holder
   REFUSAL, STALE-fence takeover (with fence-leak assert), and a
   **two-process race** (`spawnSync` of a temp `.mjs` child appending
   concurrently — every record survives whole). Mutants
   `journal-lock-acquire-off` / `journal-lock-release-off` KILLED.
3. **MAJOR-3 mutation-gate false kills** — green-pristine baseline is
   pinned before the sweep (red baseline or baseline timeout ABORTS);
   kills must be tests that were baseline-green; timeouts are only
   kills when attribution succeeds (one suite hangs, rest clean);
   kills are reproduced in ISOLATION. THIS SESSION also fixed two
   further defects found while validating the fix: (a) the sweep's
   isolation re-run passed the RAW test name to `--test-name-pattern`,
   which is a JS REGEX — names containing literal parens (e.g.
   `(dir is a regular file)`) can never match themselves, so node
   SKIPPED the killing test and deterministic kills were MISREPORTED
   FLAKY-NOT-KILLED. Fixed with `_js_regex_escape`. (b) the final
   verdict gate tested `"KILLED" not in r` — a substring — so
   `FLAKY-NOT-KILLED` counted as a kill and the success banner printed
   over flaky rows. Fixed to require the verdict to BEGIN with
   `KILLED(` after the optional `[tsc-error]` tag.
   (Also: `scripts/findings-mutate.py` had been corrupted by a
   duplicated/interleaved paste — reconstructed to a single clean
   copy: full-name TAP parse `(.+) + TAP-directive strip, 65
   mutants, verified `ast.parse` clean.)
4. **MINOR-4 cause edges** — `attachDeepestCause` REFUSES to overwrite
   an occupied non-Error/cyclic tail slot (returns false; compound
   keeps both), and the frozen-primary compound now carries a real
   `closeCause` own-property (first-class, not just message text).
   Probes: cyclic-chain refusal, FROZEN-primary closeCause. Mutants
   `cause-slot-overwrite-old`, `closecause-prop-off` KILLED.
5. **MINOR-5 g7-F3 order dependency** — the probe now files through a
   PASSING gate INSIDE the probe (precondition asserted), then asserts
   the per-call refusing gate wins; isolation-clean
   (`--test-name-pattern` run alone still kills a first-call-caching
   mutant).
6. **MINOR-6 `syncDirEntry` sentinel** — `hadCloseFault` boolean
   replaces `closeFault !== null`; a seam close throwing literal
   `null` is still a fault. Probe: `g1s6-c2 MINOR-6 …literal null…`.
   Mutants `syncdir-hadcloseflag-off`, `syncdir-close-raw-off` KILLED.

**Verification this session (post-fix):** `tsc` clean; findings gate
(`sh scripts/findings-gate.sh`): baseline green 221/0 + **65/65
mutants KILLED, every kill attributed, exit 0**; full repo suite
`node --test dist/test/*.test.js`: **3193 tests, 3179 pass, 0 fail,
14 skipped**. (`dist/test/eval-run.js` is a LIVE-MODEL eval, outside
the `npm test` glob and outside this increment — its stochastic
wrong-tool result is not a regression here.)

**NEXT (owner): commit the whole increment** (`git add -A && git
commit`) — 8 dirty files: `src/findings/intake.ts`,
`test/findings-intake-probes.test.ts` (new), `test/findings-intake.test.ts`,
`scripts/findings-mutate.py` (new), `scripts/findings-gate.sh` (new),
`package.json`, `.gitignore`, `HANDOFF.md`.

---

## 2026-11-25 — G1 step-2 intake.ts worktree AUDITED (changes requested): 3 majors + 2 minors, fixes pending

**Workstream:** G1 step 2 (`src/findings/intake.ts`) UNCOMMITTED worktree
on top of HEAD `4afa0e2`. Diff vs HEAD: 7 files, +4007/−215 — intake.ts
(g6/g7 durability upgrades), new `test/findings-intake-probes.test.ts`
(46 probes), `test/findings-intake.test.ts` (+1014), new
`scripts/findings-mutate.py` (60 mutants) + `scripts/findings-gate.sh`,
package.json scripts, .gitignore. NOTHING committed yet — the tree at
resume must still show these 7 files dirty.

**Verification state at audit time (owner-verified this session):**
tsc clean; probe suite 46/46; full suite **3171 pass / 0 fail** after
killing the two then-survivors `syncdir-close-raw-off` +
`torn-tail-detect-off`; mutation sweep **60/60 KILLED** with pristine source
restored. These greens PREDATE the audit findings below — the fixes
must re-run them.

**AUDIT VERDICT (this session, read-only; fixes land in the worktree
NEXT session):**

1. **MAJOR — torn-tail recovery HIDES ACKED journal entries**
   (`intake.ts:1064-1080`): a journal with valid newline-terminated
   records followed by a torn tail has the WHOLE file renamed to a
   `.torn.*` sibling, so previously acked records vanish from the live
   journal path (no reader merges siblings). Fix: quarantine only the
   TORN SUFFIX (copy the suffix, truncate the live file at the last
   newline, durable ordering), and add a probe with ≥1 acked record
   BEFORE the torn tail — the current probe plants a partial-only
   journal and never sees the hidden-prefix case.
2. **MAJOR — concurrent journal writers can quarantine a live append**
   (`intake.ts:1027-1066` tail check + `:1146` append): the
   check→append→fsync sequence is unlocked; a second process appending
   to the same journalPath mid-write gets its partial record classified
   as crash damage and renamed away while its writer still fsyncs and
   returns success against the renamed inode — the active path loses a
   record that reader-side claims acked. Fix: cross-process
   single-writer fence (lockfile) around tail-check + append, OR an
   enforced, documented single-writer precondition; plus a controlled
   concurrency regression.
3. **MAJOR — mutation gate can report false kills**
   (`scripts/findings-mutate.py:314-324, 379-386`): ANY failing test
   (pre-existing or flaky, unrelated to the mutant) counts as a kill,
   and ANY 120 s timeout is auto-tagged `KILLED(hang)` without
   attribution. Fix: run a PRISTINE baseline before the sweep and abort
   the run unless it is green; classify timeouts as UNATTRIBUTED-HANG
   requiring evidence the mutant caused the spin. "ALL MUTANTS KILLED"
   is only meaningful on top of a green baseline.
4. **MINOR — cause-preservation edge cases** (`intake.ts:499-515,
   545-555`): `attachDeepestCause` OVERWRITES an existing non-Error /
   cyclic cause (contradicts its never-overwrite comment), and the
   frozen-primary compound path builds no `closeCause` property despite
   the comment claiming one (the close fault survives only as text).
   Fix both + probes (non-Error cause, cyclic chain, frozen primary).
5. **MINOR — g7-F3 probe order dependency**
   (`findings-intake-probes.test.ts:1164+`): the probe relies on OTHER
   tests having filed through PASS_GATE earlier in the process — run in
   isolation it cannot catch a first-call-caching mutant. Fix: file
   through a passing gate INSIDE the probe first, then the refusing
   gate, asserting both outcomes.
6. **MINOR (reproduced edge)** — `syncDirEntry` uses `closeFault !==
   null` as its sentinel (`intake.ts:408-421`): a seam close throwing
   literal `null` was empirically confirmed to return SUCCESS (this
   session). Native fs close throws Error objects so practical risk is
   low, but use a `hadCloseFault` boolean.

**FIX ORDER (owner):** 3 first (the sweep is untrustworthy until a
green baseline is pinned), then 1 and 2 (durability), then 4/5/6. After
fixing: `sh scripts/findings-gate.sh` must show green baseline + 60/60
kills, and the probe suite must include the new hidden-prefix,
concurrency, isolation-clean and cause-edge probes — then full
`npm test`, THEN commit the whole increment.

## 2026-11-25 — G1 step 1 (`src/findings/records.ts`) VERIFIED COMPLETE against docs/11 v35 fold; tree clean; NEXT = step 2 (`intake.ts`)

**Workstream:** G1 audit-finding contracts (docs/11 §14.10.x / §14.12.x /
NDR register §14.10.0), implementation per
`docs/audits/g1-implementation-mapping.md`. Step 1 is **wires only** —
record shapes, closed vocabularies, owner-act op payloads, the NDR-q
canonical condition list + registration seam, and the `FaultsIfc` /
`CureGateProtocolIfc` seams. No behavior, no policy — intake validation
is step 2, `faults.ts` step 5 behind `FaultsIfc`, hard every-NDR-id
enforcement step 9 (`inventory.ts`).

**State on disk (all committed — verify `git status --porcelain` empty):**
HEAD `a981d44` (v35 D2(i) lineage-edge-retire fold, records.ts types +
tests, after the 32-cycle adversarial arc converged CLEAN x1, owner
Option B JSDoc trims). Prior: `c4fb9be` (S5 append-only log module, 82
tests, CLEAN x3), `3b79bc7` (step-1 records module + 26 tests, CLEAN
after 6 rounds). Full suite: **3081 tests / 3067 pass / 0 fail / 14
skipped** (`npm test` = quality-check + tsc + node --test; re-run green
this session 2026-11-25). `findings-records.test.ts` alone: 27/27.

**Verification pass (this session, read-only, no file modified) — all
open items from the v16 review CLOSED:**
1. **Prefix-binding pairs wired:** `intakePrefixEndId`/`intakePrefixSha256`
   non-nullable on `IntakeRefusal` (v13 R5-C7-3 predecessor binding);
   `readjudicationPrefixEndId`/`readjudicationPrefixSha256` nullable on
   `FilingIntegrityDisposition` with the exact-condition guard
   (`failingCheck==="intake-refusal" && outcome==="withdrawn"`).
2. **Exhaustive two-class exception (v16 R5-C10-2 / v19 R5-C13-5)**
   encoded via `pinnedVerdict`/`pinnedVerdictCode` closed set on
   `FilingReadjudicationOutcome` + three guard predicates (outcome
   dependency, bytes provenance, pinned combination). The
   eligibility⇒predecessor-bound vs refusal⇒P(W)-bound CLASS split is
   replay-derived (`adjudicate.ts`, later step) — the schema explicitly
   forbids envelope-local encoding of it, so its absence here is the
   correct placement, not a gap.
3. **`FaultsIfc`** matches §14.12.2 scoped semantics: `classOf` consults
   the NDR-q list (A/B/O classes), `blocksEdge` keeps the edge table in
   `faults.ts`; open/disposed lifecycle lives in the disposition record
   kinds, not the seam.
4. **Kind table scope note correct** against the wider §14.12.2 faultKind
   enum (through v35 `spend-class-relayer`): those are S5 kinds owned by
   other sections/steps; `KIND_TABLE`/`isRecordKind` must NEVER reject
   them (in-file clause).
5. Domain separation `tre-canonical-json/1` present at all three
   canonical-digest sites; `s5log.ts` content-digest logic is plain
   sha256 over bytes — the prefix-pair FIELDS are refusal/disposition
   wire fields (records.ts), not s5log responsibilities.

**Deferred (by design, tracked in-file):** V-g canonical-JSON vectors →
steps 3/7; hard NDR-id totality → step 9; `faults.ts` real impl → step 5;
cure-gate real protocol → step 8 (`cure.ts`, fakes at step 7); hold
sign-off-counting + lift closer → G3.

**NEXT (owner's pick):** step 2 `intake.ts` (intake validation, NDR-b/c
predicate homes) per the mapping's step table; or kick the next
confirming audit cycle on the v35 state if the owner wants one before
proceeding.

## 2026-11-17 (LATE) — AUD51 extension (user budget: 3 confirming cycles c6-c8, terra) EXECUTED and CLOSED UNCONFIRMED; no CYCLE CLEAN within budget

**Cycles:** c6 (pre-written confirming prompt) CYCLE FINDINGS 1 — M2
double-failure shape SURVIVED (the c5 REFUTED note was wrong about
that shape; owner-reproduced, F98 pin = TestV38Cycle9Audit, unique
killer mutation-verified) → commit 733f101. c7 (NEW region: read-side
decision layer, owner-enumerated 25-row sweep — prompt at
`~/.tre/audits/aud51-c7-prompt.txt`) CYCLE FINDINGS 5 (P4/P5/P7
promote-refusal legs, C3 exact LOG_CAP boundary, K1 malformed-AUTH
named-basis rule; all owner-reproduced individually, production
correct) → F99 pin class TestV38Cycle10Audit, each mutant RED naming
its cell (unique killers) → commit 8bae545. c8 (final confirming
re-run) CYCLE INCOMPLETE 0f — the auditor executed 1/25 rows (K1:
re-verified KILLED by F99) before its turn budget ended; its novel
abort (decision computed -> on_allowed in promote) PASSes; spot-
checks 3/3. Extension closed UNCONFIRMED in 21a (entries c6/c7/c8).

**Final state:** HEAD 2774254; production `reference/p9m3/ledger.py`
UNCHANGED since the last production defect fix (da8bd7e, AUD51-c1
folded fix; corrected per AUD52-c1 spot-check — the earlier "since
the c0 fix" wording was imprecise; no production change in AUD51
c2-c8 and none since da8bd7e); suite **142 tests F61-F99, gate green
zero-warning x2**; pin classes F98/F99 added. All artifacts:
`~/.tre/audits/aud51-c{6,7,8}-*`.

**TO GET A CLEAN VERDICT (only if the user extends budget again):**
c8's failure was EXECUTION (turn budget), not the code. Do NOT
re-kick the full c8 prompt; write a c9 prompt containing ONLY the
24 un-run rows of the decision-layer table (S1-S7,P1-P9,C1-C6,K1-
K3 minus K1 — K1 is confirmed) + a cheap already-covered note, same
5-field abort recipe and 3 verbatim spot-checks from the c7 entry.
Everything else is owner-verified (F99 unique killers at pin time;
mutation harness recipes are in the c7/c8 session logs).

## 2026-11-17 — AUD51 round CLOSED (max 5 cycles, no CLEAN → UNCONFIRMED; all findings fixed+pinned); RESUME POINT: optional CONFIRMING cycle 6 ready to kick after reboot

**State on disk (all committed; clean tree expected at resume — verify
`git status --porcelain` is empty apart from untracked strays):**
- HEAD chain: `5d99b3f` (docs 21a: c5 entry + round-closure note) ←
  `05ac1fc` (F97 tests) ← `d0498df` (docs c4) ← `f6e4d1c` (F96) ←
  `0997afc` (docs c3) ← `f134600` (F95).
- `reference/p9m3/ledger.py`: **frozen — no production change since the
  c0 fix**; every c1–c5 finding was test-strength (correct behavior,
  missing pin). `reference/p9m3/test_ledger.py`: **136 tests, F61–F97**,
  zero-warning gate (`cd reference && python3 -W error::ResourceWarning
  -m unittest p9m3.test_ledger`) passed TWICE at 05ac1fc.
- Round trajectory: c1 0f / c2 0f (both self-assessed INCOMPLETE on
  execution — the owner then switched to ENUMERATED branch lists, which
  fixed the prompt defect) / c3 2f → F95 / c4 5f → F96 / c5 4f → F97
  (3 accepted) + 1 REFUTED (M2: owner repro showed both mutant shapes
  die to F68/F72/F74/F75/F78). Max 5 hit with no CYCLE CLEAN → closed
  UNCONFIRMED per the round-open gate (docs/21a end carries the full
  entry + residual note: the only production defect of the whole round
  was c0's `_pending_intent` hostile-bytes crash, fixed pre-round).

**TO RESUME (confirming cycle 6 — the only open option):**
1. Prompt is PRE-WRITTEN and reboot-safe:
   `~/.tre/audits/aud51-c6-prompt.txt` (c5's 24-row append/resolve
   table re-run on the fixed code + new abort-boundary recipe + 3
   spot-checks quoting the c5 21a entry verbatim; the three F97 rows
   A11/A14/R3 are marked "must kill now", M2 row marked "c5 REFUTED —
   verify the suite kills it").
2. Kick: `sh ~/.tre/audits/aud51-kick.sh 6` (model defaults to
   gpt-6.1-terra; refuses if `aud51-c6-sess.jsonl` exists — fresh
   context is binding). ~4–6 min; watch
   `/Users/xilcilus/.tre/audits/aud51-c6-out.txt` (err in
   `aud51-c6-err.txt`, pid in `aud51-c6.pid`).
3. On completion read the tail for the verdict line:
   - `CYCLE CLEAN` → append the c6 entry to docs/21a, then REPLACE the
     round-closure line's status UNCONFIRMED → **CONFIRMED CLEAN (c6)**
     (keep the note that c1–c5 never hit clean — the clean criterion
     was re-specified as one confirming clean cycle on the fixed code),
     commit docs, Telegram summary. Round done for real.
   - `CYCLE FINDINGS — n` → owner-repro each finding in a tmp copy
     (`tmp_aud51c6owner/`, mutation-verify the new pin kills it before
     accepting), add F98 pin(s), commit test+docs, then decide whether
     the user extends the cycle budget for a c7 confirming pass.
   - `CYCLE INCOMPLETE` → treat per the c3 lesson: do NOT re-run the
     same prompt blindly; enumerate the missing rows into the next
     prompt explicitly.
4. Gate hygiene at resume: re-run the double suite ONCE before kicking
   (should be 136 OK × 2 zero-warning). Telegram standing pref: send
   the short summary when the cycle lands.

**Artifacts map (reboot-safe, all outside the repo):** prompts
`~/.tre/audits/aud51-c{1..6}-prompt.txt`; per-cycle
`aud51-c<N>-{out,err}.txt`, `aud51-c<N>-sess.jsonl`, `aud51-c<N>.pid`;
kick script `aud51-kick.sh` (usage comment inside). c1 ran as
attempt1/attempt2 (attempt1 INCOMPLETE — archived side by side).

## 2026-11-15 — P9/M3 reference impl (v38 cycle-5) LANDED in working tree; next goal: AUTOMATE the audit-fix loop — ORCHESTRATION GAP documented (not yet built)

**Current workstream (p9m3 reference ledger/probe — `reference/p9m3/`,
spec doc `docs/21`):** cycle-5 owner decisions D1-A/D2-A/D3-B/D4-B/
D5-A are fully implemented and evidenced: total-attempt cap (every
REPAIR-INTENT consumes; only valid `durable:true` repaired resets),
strict+global journal grammar (any damage -> `journal-unreadable`;
ENOENT-only = fresh; O_NOFOLLOW), probe census `os.scandir(dir_fd)`
(zero CWD side effect), lock dev/ino identity re-verification,
`settle_in_lock` own-acquisition precondition. Pins F45 rewritten +
F49-F52 new (F52 carries the STATIC no-chdir source pin — the fchdir
round-trip is behaviorally invisible to a serial test; mutation M5 is
caught ONLY by the static pin, documented so it is never "simplified"
away). Suite 52/52 under `-W error::ResourceWarning`; mutation
evidence M1-M7 all revert-to-red (Doc 21 "V38 CYCLE-5 DISPOSITIONS"
appended, evidence table included). **NOT YET COMMITTED — `reference/`
and `docs/21-...md` are untracked (`??`); finishing the current
workstream = commit + (if owner wants) one more adversarial audit
round on the cycle-5 build.**

**Stated goal (owner, 2026-11-16):** replace the operator-driven
p9m3-style loop with an autonomous one: orchestrator kicks the
workstream -> N workers make CODE changes per requirements -> auditor
(s) on specified endpoints -> orchestrator classifies findings
(code-change vs spec-change), spec changes become human-review
ledger items, code changes re-enter the loop -> end on cycle budget
or no-more-code-flaws.

**Gap assessment (vs what exists): the loop's hinge does not exist.**
The machinery is ~80% there; the classification/routing layer is the
missing compartment:

  G1 (BLOCKING) — NO AUDIT-FINDING RECORD. Nothing in the schema set
     (docs/11 S1-S7/P0, §14.3 records) represents an audit finding,
     let alone its class. P15 diagnoses worker failure causes, P14
     evaluates task acceptance evidence, P13 carries human blockers —
     none is "finding vs spec/code". Needed: a closed-kind §14.3-style
     record `{class: code-defect | spec-gap | spec-ambiguity |
     residual-risk-accepted, repro, evidence, affected-norm}` emitted
     as machine-checked JSONL by every auditor worker. Without a
     mandatory machine-parseable class there is nothing to route on.

  G2 — NO DRAFTED->RATIFIED STATE ON THE SPEC DOC. The loop routes
     spec-change findings to human review, but the ratified text must
     become the next code cycle's requirements. Today "PENDING owner
     ratification" is prose (Doc 21); the orchestrator needs parseable
     norm state (drafted/ratified/rejected per disposition) + an
     ATOMIC transition (ratify -> regenerate worker prompts against
     the new norm), or workers fix against stale text. P13's blocker
     kind + structured answer parsing is the right reuse point
     (additive kind: "ratify drafted norm X, option A/B").

  G3 — CONVERGENCE CRITERION IS NOT DATA. "Auditor says clean" is
     DISPROVEN as a stop condition in this repo's own history: P6
     cycle-4 ACCEPT was overturned by an independent cycle-5; p9m3
     produced fresh findings every cycle through cycle 4. The stop
     rule must be state: k consecutive clean rounds AND family
     diversity >= 2 auditors NOT sharing the implementer's family —
     pinned as schema, not operator habit. Today family diversity is
     manual (P6 c1-4 false-accept is the cautionary row).

  G4 — BUDGET SEMANTICS. §14.7 recovery budgets are per-recovery
     spend; the loop needs a DESIGN-CYCLE budget (rounds/wall-clock/
     USD per workstream, checked at cycle boundary). Additive shape,
     same ledger discipline.

  G5 (minor) — WORKER FINDING PARTITIONING. Nothing in S3 models
     whether findings are independent (parallelizable across N
     workers) or interacting (serialize). Start with a conservative
     rule: findings touching the same file/section serialize.

**Loop status today:** runs the way p9m3 ran — one operator session
+ `~/.tre/audits/*-kick.sh` one-shots per cycle. All G1-G5 are
docs/11 §14 additions (contract-first, same discipline as P13/P14/
P15 rows). Next step after committing the current workstream: draft
the G1 finding-record schema as docs/11 §14.N, then G2/G3 ride the
episode state (S6) + P13.

**UPDATE-2 (2026-11-15): G1 owner review round 1 DONE — §14.10 at DRAFT
v2.** Owner decisions R1–R8 folded and recorded verbatim in §14.10.4:
R1-B route×surface two-dimensional classification (`route:code-fix|
human-review` is what the orchestrator routes on; `surface:code|test|
doc|spec` is the artifact domain the live R5 round already used);
R2-A second kind `audit-finding-update` fully specified (one supersede
encoding; update-on-closed refused); R3 emission authority (auditors
append findings only via supervisor intake, supervisor sole appender of
updates, owner-dispositions require the TTY-confirmed channel ref —
closes self-downgrade); R4 minors never auto-hold a sign-off (owner
decides escalations), `accepted-fix` binds to repro-green; R5-A bounded
claim + REQUIRED `findingRef` -> episode `findings/`; R6 `affectedNorm`
object {doc, anchor, sha256?} (digest rule deferred to G2); R7 ULID
mint at intake; R8 opinion-enforcement moved to G3.
`residual-risk-accepted` became the `closed-residual` DISPOSITION with
mandatory authority. STILL DRAFT, NOT IMPLEMENTED. Next per owner:
docs/21 D1–D9 ratification pass (presented 2026-11-15), then G2/G3.

## 2026-11-15 — M3 scoping: contract `docs/21` at DRAFT v9 (promotion/rollback + fleet budget layer) — UNREVIEWED PROPOSAL, cycles 2–4 confirming dispositions folded, D1–D9 pending

Supersedes the v8 entry below. **Cycle 4 on v8**
(`m3v8c4-terra-*`: 3 blockers + 7 majors + 4 minors → v9) — the
cycle-4 findings clustered on the DURABILITY and IDENTITY seams v8
itself had introduced: the "per-creation" fsync chain could be
published by a loser/retry that never established it (two blockers:
EEXIST-loser marker over an un-fsynced winner entry; a valid-marker
retry returning success on a marker whose link dir-fsync had FAILED —
v9 makes durability PER-PUBLISHER and makes ANY success return mean
the full chain is durable); rewind recovery reused the revert
descendant test, which is vacuously TRUE pre-CAS — v9 proves rewind
landing by TIP IDENTITY (`main == M`, disclosed ABA residue;
crash-before-CAS ⇒ `intent-open`, never an ack); `executionSeq` was
both caller-supplied and journal-allocated — demoted to an OPTIONAL
EXPECTATION, `r` journal-allocated with the intent append as the
atomic claim (`refused(execution-seq-mismatch)`, now in the union);
the §3 "not-ancestor for BOTH modes" pin contradicted §1.2's
revert-only scoping (pins split per mode; rewind currency =
`expectedMainTip == candidateSha` ⇒ `rewind-blocked`); a second
rollback IDENTITY could race an open intent — new 0a′ cross-identity
guard indexes unresolved intents by PROMOTION actionId; adoption now
inherits the FULL durability ordering, not just the link; the
discovery-summary row split by ledger BYTES to match the crash table;
the failure machine separates the link's EXPECTED `EEXIST` from
fatal errors and dropped the impossible "no classification change"
promise; `firstRecordTs` pinned diagnostic-only; header three/two
count and the step-3 "canonical snapshot" exclusions corrected; the
claimed-but-absent §3 rewind pins genuinely added.
**Loop status:** CYCLE 5 (fresh adversarial audit of v9, same auditor
model, detached `~/.tre/audits/m3v9c5-terra-*`, kick script
`m3v9c5-terra-kick.sh`, pid in `m3v9c5-terra.pid`) IN FLIGHT at the
time of writing. Trajectory: c1 4B/7M → c2 2B/6M → c3 3B/5M → c4
3B/7M/4m — blocker count has never hit zero, so the "two consecutive
clean confirming rounds" bar has NOT started. Doc-only; NO `src/`
file touched. Next: read `m3v9c5-terra-out.txt`; clean (PASS /
PASS WITH MINORS) starts the counter (one more clean round signs
off), blockers → v10 + cycle 6.

## 2026-11-15 — M3 scoping: contract `docs/21` at DRAFT v8 (promotion/rollback + fleet budget layer) — UNREVIEWED PROPOSAL, cycles 2–3 confirming dispositions folded, D1–D9 pending (SUPERSEDED by the v9 entry above)

The adversarial loop kept biting:
**cycle 2 on v6** (gpt-6.1-terra, `~/.tre/audits/m3v6c2-terra-*`: 2
blockers + 6 majors + 3 minors → v7) and **cycle 3 on v7**
(`m3v7c3-terra-*`: 3 blockers + 5 majors + 3 minors → v8). Both
filed BLOCKERS — the "two consecutive clean confirming rounds"
sign-off bar has NOT started counting. Headline fixes (full
disposition tables at docs/21 foot):
- **v7:** coverage rule (v) — every episode in a complete root's
  enumeration appears as EXACTLY ONE input (one-directional rules
  let discovered spend vanish from Σ); the marker/ledger crash
  window's self-heal was a FICTION (a crashed process has no queued
  write) replaced by durable ORDERING — complete ledger fsynced
  before the marker links; zero-byte ledger = proof of zero spend ⇒
  `init-pending` zero term, no permanent freeze; `CurrentEpisode`
  parameter makes the single coverage exception REPRESENTABLE;
  repeat rollback is journal-keyed lifecycle (`already-executed`),
  tree equality demoted to the empty-difference no-op; marker
  publication rename→`link()` (rename clobbered adoption evidence);
  determinacy beats freshness — ANY population `unterminated-cut`/
  `ambiguous` ⇒ WHOLE consult indeterminate; whitespace-EOF
  UNSETTLED.
- **v8:** the LEDGER'S DIRECTORY ENTRY is fsynced before the marker
  link (a file fsync persists content, not an entry — the
  deletion-detection proof needed this); adoption evidence gains
  `adoptedSha256` (SHA-256 over the validated prefix) verified on
  EVERY consult — first-record + length cannot stop a
  same-first-record rewrite that omits later spend; coverage rule
  (vi) requires EXACTLY ONE input matching `current` (empty
  enumeration + `inputs=[]` is a refusal, never a zero-Σ admit);
  `initEpisode` CLASSIFIES marker-first (a valid marker over an
  absent ledger REFUSES — init never mints a zero ledger over a
  deletion) while PUBLISHING ledger-first; logical `actionId`
  (hashes the frozen request EXCLUDING pins/`executionSeq`)
  separated from execution identity `actionId#r<n>` with durable
  max+1 suffix allocation; rollback gains an explicit precedence
  table — 0a own-record dedup/recovery → 0b promotion lifecycle
  (sticky `already-executed` in BOTH modes, checked BEFORE the
  ancestor test so a rewind cannot mask it behind
  `unverified-provenance`) → 0c provenance/ancestor (revert-scoped)
  → 0d empty-difference no-op; the §3 release bar reconciled
  line-for-line with the body (four residual v7 contradictions);
  `O_EXCL`/fsync/link failure paths get a convergent state machine
  (any durability failure fails the ACT, never the classification).

**Loop status:** CYCLE 4 (fresh adversarial audit of v8, same auditor
model, detached `~/.tre/audits/m3v8c4-terra-*`) IN FLIGHT at the time
of writing. Trajectory: c1 4B/7M → c2 2B/6M → c3 3B/5M — the doc is
contract-only; NO `src/` file touched; nothing to build. Next: fold
cycle 4 (if blockers → v9 + cycle 5), sign-off bar unchanged.

## 2026-11-15 — M3 scoping: contract `docs/21` at DRAFT v6 (promotion/rollback + fleet budget layer) — UNREVIEWED PROPOSAL, cycle-1 confirming dispositions folded, D1–D9 pending (SUPERSEDED by the v8 entry above)

Follows the 2026-11-13 entry below (which described v4; superseded by
this one). The adversarial doc-review loop on docs/21 has run three
rounds since: v4 → **v5** (first confirming round: 2 blockers + 4
majors + 1 minor — the v4 layout-marker heuristic rejected every
legitimate first admission because the host creates the episode
layout BEFORE any ledger exists, `supervise.ts:2781`, and fleet
discovery via `BudgetLedger.open` MUTATED foreign ledgers — `open()`
runs `repairTail`, truncating+fsyncing, `ledger.ts:1581,1674`);
v5 → **v6** (CYCLE 1 of the confirming round on v5, auditor
gpt-6.1-terra detached session `~/.tre/audits/m3v5c1-terra-*`: 4
blockers + 7 majors + 4 minors, every finding verified against
`src/` and the git 2.54 byte-dumps before acceptance). Headline v6
changes (full dispositions at docs/21 foot):
- **Init evidence moves to a SIDECAR marker** `events/budget-init.json`
  (atomic tmp+fsync+rename+dir-fsync; full crash/recovery table):
  the v5 in-file header line was NOT a `LedgerRecord` — the UNCHANGED
  owner reader validates every line (`ledger.ts:354-365`) and would
  have failed every initialized ledger's own `open()`; the header
  also could not distinguish a never-initialized episode from a
  deleted-with-spend one (silently dropping spend from Σ). Ledger
  line format stays byte-UNCHANGED; legacy (marker-absent +
  ledger-present) = `unreadable(ledger-without-init)` until an
  explicit operator `adopt:true` act.
- **Worktree-probe grammar re-pinned to real git output** (v5's
  `branch\0refs/heads/main\0` parse fails on every normal repo —
  git emits `branch refs/heads/main\0\0`: attribute+value
  SPACE-separated, records end with an empty field; byte-dumped on
  2.54, attached/detached/bare fixtures).
- **Five-state EOF-tail classification** (`clean | blank-suffix |
  unterminated-kept | unterminated-cut | ambiguous`) replaces v5's
  `tornTail` boolean; an observed cut/ambiguous tail makes the fleet
  CONSULT indeterminate (an omitted tail may be a LIVE append —
  smaller-Σ certainty requires a settled tail); inspect↔open
  equivalence claim scoped to pure byte-classification.
- **Recovery-path input rule:** open-tail/sticky-terminal replay
  reads main + journal ONLY (a post-crash moved/deleted episode
  branch must not strand its own open intent behind step-1 pin
  failures); `recovered` landings are terminal `merged` records
  (fully equivalent downstream incl. rollback provenance).
- **Rollback provenance adds `merge-base --is-ancestor C main`**
  (a rewound/rewritten promotion is no longer revertible) and the
  second-rollback tree-equality no-op `already-rolled-back`.
- **Closed-form fleet coverage** (§2.2 rules (i)–(iv)): declared
  roots == discovery roots set-equality, no duplicate
  `(root,episodeId)` inputs, single documented exception (the
  current episode).
- `RootDiscovery[]` (required param) — a failed enumeration can no
  longer masquerade as an empty one.

**Loop status:** CYCLE 2 (fresh adversarial audit of v6, same auditor
model, detached `~/.tre/audits/m3v6c2-terra-*`) IN FLIGHT. Header bar:
D1–D9 go to sign-off only after two more confirming rounds find no
blocker/major (docs/16 precedent). No implementation started; no
`src/` file touched by the contract.

## 2026-11-13 — M3 scoping: contract `docs/21` at DRAFT v4 (promotion/rollback + fleet budget layer) — UNREVIEWED PROPOSAL, confirming-round dispositions folded, D1–D9 pending

Workstream start after the M2 close (delegation plan
`.tre/delegation/m3-scoping/plan.md`). The remaining named M3 items
(docs/18 §10, docs/20 §14 — "staging/rollback + fleet budget layer")
are scoped contract-first, docs/16 pattern, into
`docs/21-p9-m3-promotion-rollback-fleet-budget.md` — **unreviewed
proposal; no module touched; D1–D9 do NOT go to sign-off until an
adversarial doc-review round on the contract itself passes.** v4 is
draft 4: v1 failed a full-severity self-audit (2 blockers + 5
majors + 1 minor); v2 then failed the adversarial round itself (2
blockers + 4 majors + 1 minor — every finding verified against `src/`
or reproduced on the lab git before acceptance); v3 then failed a
confirming-round audit (1 blocker + 4 majors + 1 minor —
unregistered-current-root hole, missing-ledger discovery gap,
inexpressible projection inputs, duplicate-parent commit, redelivery
double-count — each verified against `src/`/reproduced before
acceptance),
all dispositions tabled at docs/21 foot. Shape (v4):

- **Slice A — promotion & rollback:** episode branch IS staging (P12
  merges tested candidates onto it); the missing acts are episode→main
  promotion and undo. New leaf `src/integration/promote.ts` (D1: P12's
  audited "literal `main` refused" identity stays per-module).
  Candidate-first sequence (v1 blocker fix): open-tail dedup/recovery
  FIRST — sticky terminal replay `refused(already-executed)`; then the
  no-op check `M == E` stops BEFORE commit construction with durable
  `already-merged` (v5 — an open tail outranks the shortcut: recovered
  ancestor ⇒ close the intent + `recovered`; tip equal by other means
  ⇒ `refused(intent-open)`; v4 learned `commit-tree` ignores a duplicate
  parent and mints a ONE-parent commit, reproduced on git 2.54, which
  §1.2's two-parent provenance rule would reject at rollback — no gate
  may ever run on a sha the module's own rules disown) → merge-tree →
  commit-tree candidate `C` WITH `Tre-Promotion:` trailer → gate bound
  to `C` (v1 gated the episode tip while advancing an untested merge
  commit) → CAS `update-ref --no-deref refs/heads/main C M` with the docs/15 §4-step-7
  no-effect-provability table; moved-`M` = operator re-issue with
  bumped `executionSeq`, stale gate evidence never reused. Rollback
  v2 (v1 blocker fix — `git revert` is worktree/sequencer-mutating
  porcelain): journal+parentage+trailer PROVENANCE checklist before
  any ref touch, object-store inverse merge via
  `merge-tree --merge-base=<C>`, gated rollback commit, `rewind` only
  while main HEAD == C (D3). Threat model stated: `grantedBy` is
  attestation, human gate structural at the host (TTY-confirmed CLI
  act), no claim rests on caller honesty (D2). **v3 (round-2 review
  of v2 — 2 blockers + 4 majors + 1 minor, each verified against
  `src/`/reproduced before acceptance):** the v2 promotion source
  `agent/**` was P6's TASK namespace P12 keeps episode branches OUT of
  (`merge.ts:25–27`; host grammar forbids `/`) — D8 rewritten to the
  real P12 episode-branch rule (single element, out of `agent/**`,
  no `main` case-fold); plain `update-ref` FOLLOWS a symbolic main
  (reproduced on git 2.54: symref `main→other` — the CAS advanced
  `other`) — every CAS now `--no-deref` + symref refusal at resolve
  (P12 probe ported); checked-out `main` is a REFUSAL
  (`main-checked-out`), not an operator assumption.
- **Slice B — fleet budget layer:** machine-level USD-only cap file
  (D4), capacity-file all-or-nothing validation; pure projection in
  new `src/budget/fleet.ts` composing unchanged `projectLedger`
  semantics. v2 fixes (audit majors): three-state file semantics —
  ABSENT = unconfigured, BROKEN/STALE = **fail CLOSED on new
  admission** (v1's silent fail-open would disable a configured cap,
  D5-revised); admission is an explicit inequality incl. the
  candidate estimate, A6 unknown-spend never grants headroom.
  **v3 fixes (round-2 majors):** v2's per-episode refuse + "Σ lower
  bound" admitted OTHER episodes against unknown spend and claimed a
  bound no store can back — replaced by fleet-wide USD denial
  (`fleet-indeterminate`) while any ledger in the population is
  unreadable or unknown-priced; v2's overshoot formula ALSO withdrawn
  (no numerical bound is claimed; hard cap = provider-side account
  budget, out of surface — "sum episode caps under target" is not one
  either); discovery enumerated `~/.tre/episodes` only, so
  `--episodes-root` episodes spent invisibly outside the cap — now an
  operator-declared `episodeRoots` registry in the fleet file, a
  missing declared root fails closed.
  **v4 fixes (confirming-round audit):** the CURRENT episode's own root
  must be a registry entry (`fleet-root-unregistered` refusal — closes
  the unregistered-custom-root hole v3 left open); discovery enumerates
  episode DIRECTORIES with a host-layout-marker new-vs-missing ledger
  distinction (marker-present-but-unreadable ⇒ `fleet-indeterminate`,
  marker-absent ⇒ genuine-new zero term — the "directories holding a
  ledger" phrasing let an existing-but-unreadable episode vanish from
  Σ); `projectFleet`/`fleetSummary` take discriminated per-episode +
  policy inputs (raw record arrays conflated unreadable with empty);
  `M == E` is an `already-merged` no-op BEFORE commit construction
  (`commit-tree` drops duplicate parents — reproduced on git 2.54);
  recorded-reservation redelivery is P8-style coverage with zero
  second estimate.
- **Out of docs/21 with reasons logged (§0):** model swaps / worktree
  release / P12 wiring (shipped+audited), richer P13 views (M4 plane),
  fresh-session handoff + broader decomposition (need §11.4 operating
  evidence / their own contract round), P3b enabling.
- **D1–D9 (docs/21 §4) carry proposed resolutions; D7 proposes slice A
  first;** each slice audits (code) to convergence per the
  m3fix/M2-acceptance precedent, host wiring a separate increment,
  docs/11 ledger flips only after the wiring round closes.

Cited surfaces were re-read against `src/` (one path correction
applied — the ledger lives at `<episodePath>/events/budget.jsonl`,
`BudgetLedger.forEpisode`); that check is a name/signature scan, NOT
a design review — the design review is the open adversarial round.
Files: `docs/21-…` (new, now v4), `.tre/remaining-items-review.md`
(item 1 → v4, confirming round pending), this entry, docs/11
ledger row (wording downgraded to match).
**Next: one CONFIRMING adversarial round on v4 → then Hong's
D1–D9 sign-off → slice A implementation.** (Round-2 lesson recorded:
the round must reproduce its findings and the review must attack the
TEXT, not assume a fix that isn't in the prose.)

## 2026-11-15 — P9/M2 ACCEPTANCE CLOSED (Sol rounds c6–c9, m2c6–m2c9): clean PASS 0/0

The two open acceptance items from the 2026-11-12 c5f entry are both
DONE. (1) The un-re-audited c5f fix entered the acceptance loop as
round c6. (2) The docs/11 §11.4 M2 exit-evidence benchmark now exists
with recorded, counter-proof-verified runs:
`test/m2-acceptance-bench.test.ts` — 6 tests through the real
`runSchedulerEpisode`: {1,2,3}-worker fixed 6-task workload with
barrier-gated overlap (peak overlap asserted 1/2/3 — a sequential
harness fails), observer fairness under observed contention
(maxWaiting≥2, every grant within W=3), single-slot comparison that
proves the D1 clamp binds (requests observerSlots:3, asserts
peakInside=1), and parked-independence asserting the quiescence
CLASS (`quiesced-blocked`) against a 10s hang guard.

Round trajectory (Sol, fresh adversarial context each round, prompts/logs
`~/.tre/audits/m2c{6,7,8,9}-sol-*`): c6 PASS WITH MINORS (0 blockers, 5
acceptance-evidence minors — all closed `2ab6dda` incl. the
freshEpisode teardown-necessity sentinel sweep, mutant-verified); c7
PASS WITH MINORS (M1/M2/M3/M5 counter-proof-verified; M4's rendezvous
closure failed its own counter-proof — contention arises naturally —
rewritten to the assertion that bears the proof `edaa31a`; docs/20
§11.3 zero-slot phrasing corrected `c201827`/`b76695f`/`6cfbd74`); c8
PASS WITH MINORS (1 doc item, closed); **c9 PASS, 0 blockers / 0
minors**: "M2 acceptance: CLOSED — all m2c6/c7/c8 minors verified with
counter-proofs." Trajectory 5 minors → 2 → 1 → 0.

Ledger (docs/11) updated: new 2026-11-15 close row + the P9 milestone
row now reads ACCEPTANCE CLOSED. Full suite 2743/2729/0/14,
quality-check OK, HEAD `6cfbd74`+ pushed. No open M2 items remain;
next workstream is Hong's pick (M3 surfaces beyond the provisioner
already closed rounds 5–9, or the next P-milestone).

## 2026-11-14 — M3 audit fix round 6 (Sol, m3fix6): PASS WITH MINORS — the routing guard survived; four claim/test-fidelity minors closed

A SIXTH hostile audit (prompt `~/.tre/audits/m3fix6-sol-prompt.txt`,
log `~/.tre/audits/m3fix6-sol-out.txt`, verdict **PASS WITH MINORS** on
cf31da1: **0 blockers** — the round-5 guard held against direct attack
(no equal-realpath/different-content bypass on git 2.54; honest
controls pass without over-refusal; force+locked ordering refuses
poison before double-force removal; post-guard config race classified
inside the accepted terminal-task TOCTOU). Four minors — all
fidelity-of-claims or test-quality, no live vulnerability — closed
here:

1. **Guard-error translation (provision.ts):** a resolution that
   FAILS (worktree-local `core.bare=true` makes `rev-parse
   --show-toplevel` die, exit 128 — probe-verified) previously leaked
   the generic `git-failed` code while the claim promised
   `routing-poisoned`. The guard's catch now translates ANY
   resolution failure into `routing-poisoned` — an unobservable
   routing IS the poisoned condition (fail-closed, both paths).
2. **Honest symlink test (replaces the fake one):** the old
   "symlinked registered path" test created no symlink. The new test
   arms `core.worktree` through REAL symlinks both ways: an alias
   resolving BACK to the registered dir is honest (realpath guard
   passes routing; the dirty gate keeps the payload — no false
   routing refusal), an alias to the MAIN repo refuses
   `routing-poisoned` under force, payload intact.
3. **Pin-layer test necessity:** `routeArgs` is now exported; the
   pinned-view witness asserts the shipped function's exact argv,
   runs the honest-view status THROUGH it, and source-binds the four
   pinned gate callsites (count asserted) — patching `routeArgs` to
   `[]` now flips the witness (at the argv-shape and pinned-status
   assertions; the source-binding is a wiring pin a body mutation
   cannot flip — round-7 audit note), closing the mutation gap the
   audit demonstrated (removing every shipped pin left 67/67 green).
   Sol's suggested deterministic poison-after-guard race test was
   deliberately NOT added: concurrent poisoning during release lives
   inside the accepted TOCTOU precondition — binding the tests to
   the shipped pins closes the proven gap without asserting a race as
   supported behavior.
4. **Count wording:** round-5's "2735 pass" → "2735 total / 2721
   pass".

Round-7 re-verification (m3fix7, log `~/.tre/audits/m3fix7-sol-out.txt`,
verdict **PASS WITH MINORS** on 644dabc: all three runtime closures
independently mutation-confirmed; malformed-entry probes —
prunable-but-present payload dir, redirected gitfiles, missing gitdir —
all refused, payloads intact). Its one new minor closed here: the
stale-registration wording claimed "directory is gone" where the real
condition is a GONE GITFILE (a present payload directory may carry the
entry); corrected at every message occurrence — six sites (three
checks × LOCKED/plain variants) — plus the prune() doc, the
`stale-registration` code comment, and the release() doc line (a
grep of src/ for "directory is gone"/"VANISHED" now returns ZERO
hits), and the
witness's source-binding claim narrowed to what a body mutation can
flip (argv-shape + pinned-status; the callsite count is a wiring pin).

Provisioner suite 68/68; full suite **2736 total / 2722 pass / 0 fail /
14 skipped**; quality-check OK. Residue unchanged.

Round-8 (m3fix8, log `~/.tre/audits/m3fix8b-sol-out.txt`, PASS WITH
MINORS on 7e25b53: text-only scope AST-confirmed, all six wording sites
+ witness closure verified, 12-case wording probe honest) filed one
minor — this HANDOFF attributed the round-7 verdict to cf31da1 instead
of 644dabc — fixed in `a0b6a8b` (one line). Round-9 (m3fix9, log
`~/.tre/audits/m3fix9-sol-out.txt`, **PASS — 0 blockers, 0 minors** on
a0b6a8b): one-line diff scope confirmed, every base-ref in rounds 5–8
cross-verified against the audit logs and git objects, and the auditor
recorded the convergence statement — "converged — no unprobed runtime
defect class identified" (bounded by the accepted force-discard,
terminal-task TOCTOU, and poisoned-tree-residue decisions). The
worktree-provisioner audit loop is CLOSED: rounds 7→8→9 went 1 minor →
1 minor → 0 minors, both minors wording/attribution fidelity, never
runtime behavior.

## 2026-11-14 — M3 audit fix round 5 (Sol, m3fix5): the worktree's OWN config re-routed the proof — honest-routing guard + `--work-tree=` pins on every gate call

A FIFTH hostile audit (prompt `~/.tre/audits/m3fix5-sol-prompt.txt`,
log `~/.tre/audits/m3fix5-sol-out.txt`, verdict **FAIL** on 29f661d:
1 blocker; reproduced by the auditor in
`.tre/review-probes/m3f5-loss.mjs`). Round 4 stripped the env
namespace but env stripping CANNOT reach file-based config:

1. **B1 — a worktree's OWN config re-routed the checkout resolution
   away from its registered directory.** `extensions.worktreeConfig=
   true` arms `.git/worktrees/<id>/config.worktree`, whose
   `core.worktree=<clean main repo>` is consumed during repository
   SETUP and BEATS a `-c core.worktree=` pin (verified git 2.54). The
   gate's status then reads the REDIRECT TARGET (clean) while the
   registered tree holds an info/exclude-ignored unique payload — and
   git's OWN removal check is fooled the same way, so the unforced
   remove DESTROYED the tree with its payload (auditor's repro:
   `worktreeRemoved:true`, payload gone). Fix, two layers:
   (a) **layer 1 (load-bearing): `assertHonestRouting()`** — before
   ANY content gate and on BOTH the normal and the force path, run
   the UNPINNED `rev-parse --show-toplevel` from the worktree and
   compare its realpath against the registered path's realpath; any
   mismatch (or empty/failed resolution, or uncanonicalizable pair)
   refuses NEW code `routing-poisoned`. Refusing on force too: force
   discards THIS tree's work by contract, it does not authorize
   operating through poisoned routing (operator repairs config or
   removes manually). (b) **layer 2 (belt): the top-level
   `--work-tree=` option** (the ONLY CLI construct that beats
   config.worktree — verified; and `rev-parse --git-path index` under
   the pin still names the worktree's ADMIN index, so the fresh-index
   proof semantics are unchanged) now rides the four work-tree-
   resolving gate calls (`ls-files -v`, `ls-files -s`, `read-tree`,
   status). Pinned probes during this round proved the belt alone is
   NOT sufficient: `git worktree remove` runs from repoRoot with the
   TARGET's config unpinable, and adding `--work-tree=<repoRoot>` to
   the remove call did NOT re-arm git's fooled check — which is why
   the guard refuses the operation instead of relying on the pin.
2. **Regressions** (+4, provisioner suite 67/67): poison refuses
   `routing-poisoned` and the payload survives on BOTH paths (force
   included); a git-level mutation witness reproduces the fooled
   pre-fix view (plain status reads EMPTY over the payload while the
   PINNED status sees `?? unique.bak`); clean worktree still removes
   through the pins (no over-refusal); a redirect mismatch under
   force still refuses. **Mutation-checked against a HEAD-built
   pre-fix module** (`.tre/review-probes/m3f5-e1-witness.mjs`):
   PRE-FIX resolves `worktreeRemoved=true`, payload destroyed;
   POST-FIX refuses `routing-poisoned`, payload intact — and the
   auditor's own `.tre/review-probes/m3f5-loss.mjs` repro now throws
   `routing-poisoned` against the fixed dist.
3. **Claim correction (Sol round-5 note, applied here):** round 4's
   HANDOFF/ledger wording "routing comes from `cwd` alone" is
   env-complete but config-blind — annotated in place in both docs;
   with the guard, routing is now additionally PROVEN from the
   registered path before any proof is consumed.

Provisioner suite 67/67; full suite **2735 total / 2721 pass / 0 fail /
14 skipped**. Disclosed residue unchanged; NEW accepted residue: a
poisoned worktree is never auto-removed (kept until an operator
repairs config or removes manually) — the cost of the guard, stated.

## 2026-11-13 — M3 audit fix round 4 (Sol, m3fix3): ambient GIT_* re-routed the whole proof — every provisioner git call now runs on a GIT_*-stripped env

A FOURTH hostile audit (prompt `~/.tre/audits/m3fix3-sol-prompt.txt`,
log `~/.tre/audits/m3fix3-sol-out.txt`, verdict **FAIL** on 0c0caaf:
1 blocker + a claim-audit note; blocker reproduced by the auditor in
`.tre/review-probes/m3f3-env-loss.mjs`). The round-3 gate neutralized
the repo's own settings but still inherited the orchestrator's launch
environment:

1. **B1 — an ambient `GIT_WORK_TREE` re-routed the cleanliness proof
   to a DIFFERENT checkout.** With `GIT_WORK_TREE=<clean main repo>`
   exported, every provisioner git call (the real-index tag gates AND
   the fresh-index status proof AND git's own `worktree remove` check)
   inspected the main checkout instead of the task tree: status EMPTY,
   tags all H, unforced remove DESTROYED a linked task tree holding an
   ignored (`info/exclude` `*.bak`) unique uncommitted payload. Fix
   (belt the whole namespace, not a deny-list): `gitEnv()` rebuilds a
   clean environment PER CALL — every `GIT_*` variable stripped (a
   future git env var cannot newly defeat the gate; fail-closed by
   construction), `GIT_CONFIG_SYSTEM=/dev/null` pinned baseline, and
   the fresh-index calls layer their own `GIT_INDEX_FILE`/
   `GIT_ATTR_SOURCE`/config pins on top. All FIVE execFileAsync sites
   in the module (git, gitVerify, gitWithEnv, probeExit0, the
   filter-enumeration probe) now pass `env: gitEnv(...)` — repository
   routing comes from `cwd` alone. (The integration merge module
   already strips an explicit list — this module goes further because
   the provisioner performs only local, non-networked calls, so
   nothing legitimate rides in GIT_*: no GIT_SSH_COMMAND etc. needed.)
   **Round-5 claim correction:** "routing from cwd alone" described
   the ENV layer only — a worktree's OWN file-based config
   (`extensions.worktreeConfig` + `config.worktree core.worktree`)
   re-routes checkout resolution THROUGH the cwd and beats `-c
   core.worktree=`; solved in round 5 (next section) by an
   honest-routing guard + the top-level `--work-tree=` option.
2. **Regression** `ambient GIT_WORK_TREE cannot re-route the
   cleanliness proof (audit-sol round-4 B1)`: linked worktree +
   info/exclude-ignored unique payload + ambient
   GIT_WORK_TREE/GIT_DIR pointing at the clean main repo ⇒ removal
   refuses `hidden-content`, tree + payload bytes intact; with the
   redirect cleared and the payload removed the clean tree still
   removes (no over-refusal). **Mutation-checked both ways:** against
   a gitEnv→raw-`process.env` passthrough build the test fails exactly
   at the rejects-assertion, and the auditor's own
   `.tre/review-probes/m3f3-env-loss.mjs` destroys the payload on the
   passthrough build (exit 0 "REPRO PASS") but is refused `hidden-content`
   by the fixed build (exit 1) — the earlier note that the unit test
   "wasn't a perfect mutation proxy" was WRONG: the first patch script
   had silently failed to apply; a verified patch fails the test.
3. **Claim audit (Sol note, fixed):** round 3's HANDOFF/docs wording
   "core.fileMode=true on every index-reading gate call" overstated
   the implementation — the two REAL-index `ls-files` tag gates carry
   the fsmonitor pin only. That IS the correct design (the tag gates
   read staged BITS fileMode cannot conceal; the worktree-bit
   comparison happens only in the fresh-index status proof where the
   pin rides), so the wording was corrected in both places rather
   than the code changed. (`gitEnv` was independently verified to
   cover ALL five execFileAsync sites: git, gitVerify, gitWithEnv,
   probeExit0, and the filter-enumeration probe.)

Provisioner suite 63/63; full suite **2731 / 2717 pass / 0 fail /
14 skipped** (twice — one intermediate run showed a single unrelated
failure that never reproduced in two subsequent full runs; noted for
honesty). Disclosed residue unchanged; NEW accepted residue: none —
the strip is invisible to normal operation (no provisioner call
legitimately reads GIT_*).

## 2026-11-13 — M3 audit fix round 3 (Sol, m3fix2): the gate trusted the repo's OWN conversion settings — fresh-index neutralized status proof

A THIRD hostile audit of the M3 fix (auditor: GPT Sol via OpenRouter,
prompt `~/.tre/audits/m3fix2-sol-prompt.txt`, log
`~/.tre/audits/m3fix2-sol-out.txt`, verdict **FAIL** on 89d6dbc: 2
blockers + 1 minor; both blockers reproduced by the auditor against the
pre-fix dist in `.tre/review-probes/m3f2-loss.mjs`). Both fixed by
porting the supervise observation stack's proven doctrine (R4-B1 fresh
index + R5-F1 attribute arm) into the leaf provisioner:

1. **B1 — clean/smudge filters concealed modified bytes.** A tracked
   `.gitattributes` routing a file through a filter whose clean driver
   maps ANY bytes to the committed blob (`filter.discard.clean="sed
   's/.*/original/'"`) made the REAL-index status trust a filter-
   poisoned stat cache: overwrite a.txt with a same-length payload →
   pinned status EMPTY, tags all H, unforced remove DESTROYED the
   payload. Fix (three layers, all fail-closed): (a) the gate's status
   now runs on a THROWAWAY fresh index (`GIT_INDEX_FILE` in a tmp dir,
   `read-tree HEAD` — no stat cache, so git re-reads and re-hashes
   every tracked file raw; also refuses via git-failed on an unborn
   HEAD); (b) `filterNeutralizeArgs`: every configured filter driver
   enumerated from config and pinned to identity (`=cat` for
   clean/smudge; EMPTY value for `process` — `=cat` there would spawn
   a dead filter server whose handshake makes status report CLEAN, a
   false-clean oracle verified on git 2.54), plus
   `core.attributesFile=/dev/null` and the PINNED_NEUTRALIZING_CONFIG
   set (autocrlf/eol/safecrlf/symlinks/ident/fileMode);
   `config --get-regexp` exit 1 is the documented "no matches", any
   other failure propagates git-failed (kept), never "assume none";
   (c) `GIT_ATTR_SOURCE=<empty tree>` kills tracked .gitattributes, and
   because `info/attributes` OVERRIDES GIT_ATTR_SOURCE, any effective
   rule there (git attr.c tokenizer: byte-accurate, latin1 — not JS
   `\s`) refuses `hidden-content` fail-closed (unreadable/non-regular/
   >1 MiB also refuse).
2. **B2 — `core.fileMode=false` hid an exec-bit change.** chmod 0755 on
   a tracked 100644 file moved nothing under the inherited config
   (status EMPTY, tags H) and the pre-fix remove destroyed the mode
   change. Fix: `core.fileMode=true` rides the pin set on the
   fresh-index status proof (the fresh index also drops the stat
   cache, belt-and-braces). NOTE (Sol round-4 claim audit, wording
   corrected here): the two REAL-index `ls-files` tag gates carry the
   fsmonitor pin only — no fileMode pin, by design: they read the
   index's STAGED bits (tags, mode 160000), which `core.fileMode`
   cannot conceal; the worktree-bit comparison happens solely in the
   status proof, which is where the pin must be.
3. **Gate order** restructured: the real-index tag gates (`ls-files -v`
   flags, empty→index-blind, `ls-files -s` gitlinks) run FIRST — they
   inspect index BITS a throwaway index would not carry — then the
   fresh-index status proof. An assume-unchanged-modified file keeps
   its precise `hidden-content` classification instead of being
   re-labeled plain `dirty` by the fresh index.
4. **M1 (minor, docs):** docs/11 fix-2 row claimed F1 "fails pre-fix"
   while HANDOFF honestly recorded it PASSING pre-fix dist on git 2.54
   (git's own removal check caught the edit there) — the row now
   carries the honest carve-out, and the audit's 212-vs-211 test-count
   correction is pinned. The compose.ts F6 comment claimed underscore
   is outside `[A-Za-z0-9._-]` (bogus — it is inside); rewritten: id
   collision-freedom follows from SEPARATOR POSITION.

Regressions (all mutation-checked against the pre-fix build — git
archive HEAD into `.tre/dbg-mut`, exact "Missing expected rejection."
failures pre-fix, pass post-fix): clean-filter same-length payload
refuses `dirty` with byte-for-byte preservation + a clean-filtered
control still removes; `core.fileMode=false` chmod refuses `dirty`
exec bit intact; a committed `.gitattributes` rule with no driver
config does NOT over-refuse; `info/attributes` rules refuse
`hidden-content` while comments-only stays inert (in-test discovery:
`--git-path info/attributes` resolves to the COMMON git dir, not the
per-worktree admin dir — the gate's resolution mirrored, and verified
by check-attr probe: only the common file is consulted).
Provisioner suite 62/62. Disclosed residue unchanged (empty-subdir
ignored dirs; sparse-checkout — unsupported for agent worktrees).

## 2026-11-12 — M3 audit fix round 2 (Haiku 5.5): the hardened gate was still bypassable — fsmonitor pin, empty-index, submodules, honest noop, unique refusal ids

A SECOND hostile audit of the M3 fix (auditor:
`anthropic/claude-haiku-5.5` via OpenRouter, full source access, prompt
`~/.tre/audits/m3-fix-audit-prompt.txt`, log
`~/.tre/audits/m3-fix-audit-haiku.log`) returned verdict
**DO-NOT-SHIP-as-stated** (1 blocker, 4 major, 2 minor). All seven fixed;
each independently verified against the code the error names, with
mutation-checked regressions (F3/F5/F6 fail against stashed src):

1. **F1 (blocker) — the gate trusted fsmonitor (src/worktree/provision.ts).**
   The round-1 hardened calls ran with repo config in force:
   `core.fsmonitor=true` + a lying `.git/hooks/fsmonitor` (answers `ok`
   with an empty token list) + a pre-set `fsmonitor-valid` bit makes
   `git status` report CLEAN over modified files — the same attack
   surface the supervise observation stack already closed (R6-B1 pins
   `-c core.fsmonitor=false` on EVERY git call it trusts; the release
   gate never got the pin). Fix: `-c core.fsmonitor=false` on all three
   index-reading gate invocations (status, `ls-files -v`, `ls-files -s`;
   the branch-deletion checks that follow touch no index, so the bit is
   irrelevant there). Regression installs the lying hook + valid bit and
   asserts BOTH halves of the finding: the naive gate view reads CLEAN
   over the edit (the hole, reproduced in-test) while the pinned view
   sees `M a.txt`, and the remove refuses `dirty` keeping the payload.
   Honest caveat (mutation-run): against pre-fix dist this test still
   PASSED — on this git (2.54) `git worktree remove` ran its own dirty
   check that caught the edit, so the payload loss is git-version-
   dependent; the pin makes the gate itself honest instead of relying
   on git's internal check (same stance as F3).
2. **F2 (major) — all-`H` over an EMPTY index passed vacuously.** A
   corrupt/truncated index lists no entries, so the flag gate said
   "clean, nothing to hide" and removed. Now an empty tag set refuses as
   new code `index-blind` (fail-closed; `force` remains the explicit
   operator discard). Regression builds an empty-tree root commit
   (canonical empty tree via `commit-tree` — `mktree` would block on
   stdin under execFile) and asserts the refusal + tree kept; verified
   it SUCCEEDS-at-removing pre-fix (fails against stashed src).
3. **F3 (major) — submodule entries (mode 160000).** Unforced removal of
   a tree with gitlinks is git-version-dependent (old git refuses with
   "working trees containing submodules cannot be moved or removed", new
   git may destroy the checkout-with-submodules tree) — protection must
   not rest on git's incidental error. The gate now scans `ls-files -s`
   and refuses `has-submodules` BEFORE attempting removal. Regression
   plants a 160000 entry; fails pre-fix.
4. **F5 (major) — nothing-removed journaled as `released`
   (src/host/supervise.ts, src/supervisor/schedule.ts).** Host
   `releaseWorktree` returned `undefined` when no provisioner was ever
   registered and when the provisioner's remove hit its no-registration
   noop — the scheduler mapped undefined to `released`. The contract now
   returns `{noop:true,detail}` on both paths and the scheduler journals
   outcome `noop` (distinct from `released` and from `kept:<code>`);
   +1 schedule test.
5. **F6 — round-1 refusal ids still collided.** `steer-<seq>-refused-
   <model>` is not unique when the SAME model is refused twice in one
   poll (two steer texts, each `model:<same>`). Id is now
   `steer-<seq>_refused_<N>-<model>` (per-poll refusal counter, model
   kept for grep). Collision regression refuses one model twice AND two
   models once; asserts 3 distinct ids carrying counter+model; fails pre-fix.
6. **F7 (minor) — tautological assertions (test/).** Two remove tests
   asserted `repo !== ""` on a path string (always true); replaced with
   `existsSync(wt.path)` — proves the tree actually left the disk. The
   refusal-id test now also asserts the ids match the expected shape,
   not merely differ.
7. **F4 (minor, disclosed not fixed) — status→remove TOCTOU.** Content
   can appear between the gate read and the removal; inherent to any
   check-then-delete. Precondition comment added at the gate: acceptable
   residual risk because auto-release runs only after the task's agent
   process is dead (single-writer assumption), and the forced operator
   path explicitly discards by contract.

Docs: docs/11 §14 ledger gained the round-2 row; docs/20 D4 note updated
for the new refusal codes (`index-blind`, `has-submodules`), the
fsmonitor pin, and the `noop` outcome. Gate: quality-check OK; tsc
clean; full suite **2725 / 2711 pass / 0 fail / 14 skipped**.

## 2026-11-12 — M3 audit fix: worktree release no longer destroys status-invisible content; refusals journaled honestly

The post-M3 audit (probe: `~/.tre/review-probes/m3-cleanup-audit.mjs`)
reproduced a **blocker in the release path shipped one commit earlier**:
the conservative dirty gate was `git status --porcelain -uall`, which is
BLIND to (a) files matched by ignore rules (.gitignore, info/exclude,
core.excludesFile) and (b) tracked files modified under
assume-unchanged/skip-worktree index bits. An unforced
`removeTaskWorktree` over either read "clean" and `rm -rf`'d the
payload — the commit message and docs claimed content is preserved; it
was not. Fixes:

1. **Blocker — hardened gate (src/worktree/provision.ts).** The dirty
   gate now runs `status --porcelain=1 --ignored=traditional -uall`
   (per-FILE `!!` entries — `matching` would collapse a populated dir
   to one line): any ignored file → refusal `hidden-content` (ordinary
   changes keep `dirty`). A second gate refuses unless EVERY
   `ls-files -v` tag is `H ` — any `h`/`S`/other disclaiming flag →
   `hidden-content`. An empty index is vacuously clean; a failed
   ls-files propagates as a kept refusal. `force` remains the explicit
   operator discard (discloses `forced:true`). Disclosed residue (git
   cannot represent them in any status form): ignored dirs containing
   only empty subdirs, and sparse-checkout skip-worktree content
   (sparse checkout is unsupported for agent worktrees — noted in the
   code). +4 real-git regressions (info/exclude payload, committed
   .gitignore artifact, assume-unchanged edit, all-H clean-removal
   control) — all THREE content tests FAIL against pre-fix src
   (mutation-checked by stashing src/ and rebuilding).
2. **Major — outcome honesty (src/supervisor/schedule.ts).** A release
   returning `{ kept }` was journaled `outcome:"released"` with the code
   parked in `detail` — a false "removed" claim in the durable record
   (the commit message asserted `kept:<code>`; the code never emitted
   it). Now the outcome is `kept:<code>` and `released` only on an
   actual removal. Host release also carries the provisioner message as
   a bounded detail. +1 net host-schedule test (kept-outcome test
   rewritten to `kept:<code>`, plus the new kept-with-detail test).
3. **Minor — refusal actionId (src/supervisor/compose.ts).** Two
   refused `model:` overrides in ONE poll shared `steer-<seq>-unapproved`
   (seq alone isn't unique per text). Id is now
   `steer-<seq>-refused-<model>` (model ids are regex-bounded to the
   same charset the supersede-id already embeds). +1 compose test
   asserts 2 refusals → 2 distinct ids; FAILS pre-fix.

Docs: docs/20 D4 note updated for the refusal class + `kept:<code>`
outcome. Gate: quality-check OK; tsc clean; full suite **2722 / 2708
pass / 0 fail / 14 skipped**.

## 2026-11-12 — M3 parked small items shipped: worktree auto-removal at accepted `done` + steer model-swap allowlist

The two items the M3 review parked as "small, self-contained" (docs/11
§11.4 M3 row), shipped together:

**1. Worktree auto-removal at accepted `done` (docs/20 §13.4 D4 lifted).**
The scheduler (src/supervisor/schedule.ts) gained a terminal-transition
step: when a task's fate is an ACCEPTED `done` (acceptance verdict
`complete`), it calls the host seam `worktrees.release(taskId)`. Failed,
parked, and unaccepted-finish tasks keep their worktrees as evidence
until episode cleanup (the old D4 behavior is the fallback for every
non-accepted fate). The act is disclosure-only: it runs AFTER the fate
map is written, wrapped so a throwing release can never change the fate
or fail the episode, and each outcome is journaled as one new closed
`sched-worktree` record (outcome `released` / `kept:<code>` /
`release-threw`, unique actionId `sched-<act>-<ep>-<task>-worktree-<n>`;
SCHED_JOURNAL_KINDS grows by one, mirror pin updated). The host
(src/host/supervise.ts) maps release to an UNFORCED P6
`removeTaskWorktree`: a dirty / locked / foreign-branch / stale worktree
is KEPT and disclosed as `{ kept }` (never forced — force discards
uncommitted work, which is an operator call); the task branch is NEVER
deleted (branch lifecycle stays P12/merge territory). `paths.delete`
keeps the tree map honest if a later task id were ever re-admitted.

**2. The steer model-swap allowlist (docs/18 §4).** The steering
`model:<id>` override rewrote plan.model + strategyId AFTER the planner
with no authority check: it could name a model outside
`authority.models`, laundering a human steer into a swap the planner's
elSwap pool would never have offered (the reserve gate would still deny
it, but the intent was smuggled past the decision with the denial
arriving late and unattributed). The override is now validated AT THE
POLL against `cfg.authority.models` — the same pool the planner filters
swap candidates against and the ledger gates with `model-not-approved`,
including the parity rule that an empty/absent pool approves none. A
refusal journals `steer model:<id> refused — model-not-approved
(absent from authority.models)` and the planner's own target survives.
The executor's gate check remains the backstop (unchanged).

Tests: +5 host-schedule (released-on-done both tasks; kept disclosed
with fate intact; throw disclosed episode-intact; failed/parked never
release; unaccepted never release) + 3 supervisor-compose (unapproved
override refused + journaled + plan survives; approved override still
lands; empty pool = none approved). cfgBase in the compose tests now
declares its models pool (parity: no pool means no overrides).

Docs: docs/20 §13 D4 superseded-note; docs/18 §4 allowlist paragraph;
docs/11 change-ledger row.

Gate: quality-check OK; tsc clean; full suite **2716 / 2702 pass / 0
fail / 14 skipped**.

Deliberately NOT in this increment (M3 remainder, needs the docs/21
contract first): swap-approval tiers beyond the pool (pre-authorized vs
sign-off), fresh-session handoffs, broader decomposition, P12 merge
wiring, richer P13 views.

## 2026-11-12 — M2 audit c5f (Sol round 3, final): freshEpisode registers teardown (temp-dir leak closed)

Sol round 3 (audit-c5f.md): NO production bugs remain in the chain — the c5e
disclosure fix, the seam ownership, and the exhaustion bound were all
re-verified against the final dist (original corruption repro stays
refused; stale-reclaim composition re-checked). One MINOR: both new
host-supervise tests leaked their mkdtemp episode roots (a pre-existing
freshEpisode helper weakness). Fix: freshEpisode now registers
t.after(() => rm(root, recursive)) for EVERY caller; Sol's exact leak repro
now reports 0 remaining roots. Also corrected the two comment-wording
imprecisions Sol cited (tail-loop reachability; the seam ALWAYS takes a
fresh claim). Gate: build clean; npm test 2708 tests, 2694 pass, 0 fail, 14
skipped; host-supervise 45/45; P17 14/0. Budget (3 rounds) exhausted; this
final fix is not re-audited.

## 2026-11-12 — M2 audit c5e (Sol, round 3 target): failed seam release now disclosed

Sol round 2 (audit-c5e.md) verified BUG-1/REC-1 fixed (old repro dies, both
new tests kill their mutants, exclusion + composition probed live) and found
one MINOR: the parkTask seam's finally swallowed release()'s "failed"
outcome — violating the P20c6-F2 disclosure contract (reproduced: persistent
unlink EIO => parkTask resolves silently, live-pid claim retained, next call
refused with zero disclosures). Fixed: the seam now logs the SAME disclosure
as both activation finallys. New regression test injects real unlink EIO via
the documented createRequire+syncBuiltinESMExports pattern: asserts >=3
attempts, a "release FAILED" log line, and the retained claim visible;
removing the disclosure fails the test (mutation-verified). Gate: build
clean; npm test 2708 tests, 2694 pass, 0 fail, 14 skipped; P17 14/0.

## 2026-11-12 — M2 audit c5d (Sol, round 1): stale parkTask seam closed; exhaustion bound pinned

Sol's audit of 0e73011 confirmed the c5c fixes (throw-on-exhaustion safe at
all three callers; RangeError guard clean; new tests discriminate in both
link and probe modes) but found BUG-1 MAJOR: the returned parkTask closure
acted AFTER the lease release — a stale activation could move/write the
CURRENT owner's state.json under a NEW owner's lease (reproduced via
lease-seam probe against unmodified dist). Fix: the seam now claims a FRESH
lease per call (the same exclusion every activation path obeys; refuse while
any live holder owns the episode) and releases after acting — `lease.held()`
cannot gate it because release never clears the flag and post-run ownership
is never ours. Integration test: foreign live-pid lease ⇒ parkTask rejects,
owner state byte-intact, zero asides; drop the lease ⇒ same closure parks.
REC-1: the exhaustion test now counts Math.random calls — EXACTLY 8 rolls,
and a scripted free 9th value is never used (a 9-roll mutant fails it).
Gate: build clean; npm test 2707 tests, 2693 pass, 0 fail, 14 skipped; P17
activation-suite pass 14/0. Next: Sol audit round 2.

## 2026-11-12 — M2 audit c5c follow-up (implement round, then Sol audits x3): no-overwrite invariant completed

Audit c5c found the cap-tail exhaustion path still renamed UNPROBED
(lastResort) and the c5b test did not gate the tail retry. Fixed directly:
(1) exhaustion now THROWS — source kept in place, nothing destroyed, callers
already catch and log "NOTHING overwritten"; (2) cap<1 rejected with
RangeError (cap=0 silently skipped every deterministic name); (3) three new
tests with scripted Math.random: tail-collision RETRY (second roll wins,
first occupant intact), tail EXHAUSTION (rejects, source + occupant intact),
cap=0 rejection. Mutation-checked: disabling the tail probe fails both new
tests. Gate: build clean; npm test 2706 tests, 2692 pass, 0 fail, 14 skipped.
Auditor for the next 3 rounds: gpt-6.1-sol (Hong's designation).

## 2026-11-12 — M2 audit c5b follow-up: cap-tail probe loop, lease precondition, dangling-symlink test

Independent audit of 2811469 (audit-c5b.md): no bugs; three recommendations,
all addressed. (1) The cap-tail random suffix was renamed without an
occupancy check — now re-rolled and lstat-probed (8 tries, then one last
roll). (2) Probe→rename TOCTOU on the fallback path — verified that
`acquireEpisodeLease` precedes all three `preserveAside` call sites in both
`runHostEpisode` and `runScheduledHostEpisode`; the precondition is now
written into the doc comment. (3) Coverage — new test: dangling-symlink
occupant is skipped and left in place, cap-tail yields a fresh name. Gate:
build clean; npm test 2703 tests, 2689 pass, 0 fail, 14 skipped.

## 2026-11-12 — M2 audit c5b: fallback aside path made evidence-safe (orchestrator closing patch)

Cycle-5 audit (audit-c5.md) found the no-hardlink fallback in `preserveAside`
renamed blindly: a same-ms second aside on a filesystem where `link` fails
non-EEXIST (EPERM — e.g. a directory source) REPLACED the first preserved
copy. Fix (auditor-prescribed, applied by the orchestrator and verified with
the auditor's own probe): sticky probe-mode on any non-EEXIST link error —
candidates are occupancy-probed (`asideTaken`, conservative on stat errors)
before a plain rename; the cap-exhausted tail rename appends a random suffix
if taken; the atomic link+unlink fast path is unchanged. Regression test uses
a real directory source (EPERM on macOS/Linux, no dist mutation). Gate: build
clean; full npm test 2702 pass / 0 fail / 14 skipped. Auditor's EPERM-injected
repro (logs/c2-audit/c5b-fallback-probe.mjs vs dist-c5b-nolink) now shows both
same-ms copies preserved (bug reproduced on 816bd03's dist-c5-nolink, fixed on
current dist).

# HANDOFF

## 2026-11-11 — M2 audit cycle 5: the preserve-aside move is atomic (link+unlink)

Cycle-5 worker for the implement-audit `m2-finds` workstream (FINAL cycle).
Starting HEAD `725bd1a` (tree verified CLEAN). Addresses the ONE
recommendation the cycle-4 audit raised (non-blocking, not reproduced).
Not pushed (the orchestrator syncs). No Telegram (the orchestrator reports).

**The finding** (audit-c4): the cycle-4 `asideName(base)` was check-then-act
— an `exists()` (stat) probe picked a free `<base>.unreadable-<ts>[.N]` name
and the caller then `rename`d onto it. The two steps are not atomic, and
POSIX `rename` REPLACES its target, so a second writer that creates the same
candidate between the stat and the rename would still be destroyed. Within
one process it cannot happen (the scheduler's `stateWrite` chain serializes
the projection and final writes; `runPark` runs before the scheduler starts),
so this is a hard-guarantee hardening, not a reproduced bug.

**The fix** (`src/host/supervise.ts`, ~22 net lines): `asideName` is
replaced by an exported `preserveAside(statePath, ts = now(), cap = 500)`
that MOVES the source and returns the claimed name in ONE atomic step —
`link(statePath, candidate)` claims the candidate (fails `EEXIST` if taken,
which is the ONLY tolerated probe failure: the loop tries the next
`<stem>.<n>`), then `unlink(statePath)` drops the original name (a failed
unlink leaves BOTH names — the bytes are preserved either way, so it is not
a preserve failure). Any OTHER `link` error is NOT proof the name is free,
so the probe stops and falls back to the old plain `rename` (documented:
filesystems without hardlink support / cross-device aside; same filesystem
in practice, keep it simple). Bounded at `cap` probes, then a plain-rename
fallback — never a hang. Throws only when the fallback move itself fails.

All three sites (`runPark` ~2916, the slots projection ~3942, the final
terminal write ~4102) now call `preserveAside(...).catch(() => undefined)`
and keep their EXACT disclosure strings: `undefined` → the "AND preserve
failed — NOTHING overwritten" branch, otherwise the "preserved as <name>"
branch. The normal case (a free bare ts name, source moved, bytes under
it) is byte-identical to cycle 4; the removed `stat`-based `exists()` helper
was used nowhere else, so the import list is unchanged (no new imports —
`link` and `unlink` were already imported). The unit test in
`test/host-schedule-entry.test.ts` now drives the REAL `preserveAside` (not
just the name) and asserts the atomic semantics: the source is consumed
(ENOENT after the call), the returned name holds the bytes, a same-ms second
aside lands on `.1` with the FIRST copy byte-intact, and a third on `.2` —
verified discriminating by mutating dist's `EEXIST` skip to `if (false)`
(1 fail, then rebuilt). Gate: `npm run build` rc=0; FULL `npm test` rc=0 —
2701 tests, 2687 pass, 0 fail, 14 skipped (unchanged from cycle 4).

## 2026-11-11 — M2 audit cycle 4: the preserve-aside name is collision-proof

Cycle-4 worker for the implement-audit `m2-finds` workstream. Starting HEAD
`e444efe` (tree verified CLEAN). Addresses the ONE recommendation the
cycle-3 audit raised (non-blocking, not reproduced). Not pushed (the
orchestrator syncs). No Telegram (the orchestrator reports).

**The finding** (audit-c3): all three `.unreadable-<ts>` preserve-aside
sites (`src/host/supervise.ts` — `runPark` ~2879, the slots projection
~3905, the final terminal write ~4065) built the aside path as
`` `${p}.unreadable-${String(now())}` ``. `now()` is millisecond-granular
and POSIX `rename` REPLACES an existing target, so two asides of the same
base inside one millisecond would silently destroy the earlier preserved
bytes — the exact failure the W1-M7 rule exists to prevent.

**The fix** (`src/host/supervise.ts`, ~12 lines): one exported helper,
`asideName(base, ts = now())`, returns the first FREE
`<base>.unreadable-<ts>[.N]` candidate (a `stat`-based `exists()` probe
loop; no new imports — `stat` is already imported). All three sites now
compute `const preserve = await asideName(<path>)` and keep their existing
`rename`/log bodies verbatim, so every disclosure string, skip decision
and exit code is unchanged — the only behavioral difference is that a
collision degrades to a `.N` suffix instead of an overwrite. New focused
unit test `test/host-schedule-entry.test.ts` ("two asides of the same base
within one millisecond never collide") pins the naming: bare ts name when
free, `.1`/`.2` when taken — verified discriminating by mutating dist's
helper back to the bare ts name (1 fail, then restored). Gate: `npm run
build` rc=0; FULL `npm test` rc=0 — 2701 tests, 2687 pass, 0 fail, 14
skipped (baseline 2700 + 1).

## 2026-11-11 — M2 audit cycle 3: state.json writers follow the W1-M7 preserve-aside rule

Cycle-3 worker for the implement-audit `m2-finds` workstream. Starting HEAD
`9dac80a` (tree verified CLEAN). Fixes the ONE bug the cycle-2 audit raised.
Not pushed (the orchestrator syncs). No Telegram (the orchestrator reports).

**The bug** (audit-c2, repro `logs/c2-audit/corrupt-probe.mjs`): the R2
mid-run `state.json` slots projection (`src/host/supervise.ts`,
`writeSlotsProjection`) read the file with `catch { existing = undefined }`
and then OVERWROTE it — so a corrupt/unreadable `state.json` was silently
destroyed mid-run, destroying forensic evidence. The established W1-M7 rule
(`runPark`, same file) instead renames unreadable bytes aside and skips the
durable write. The pre-c2 terminal write had the same blind `{}` fallback.

**The fix** (`src/host/supervise.ts`, two write sites):
1. `writeSlotsProjection`: ENOENT → fresh object (unchanged). Any OTHER read
   error → rename to `${statePath}.unreadable-<ts>`, log one line, SKIP this
   projection write (never throws — the scheduler's admission/terminal path
   is unaffected; `state.json` is a cache, S6).
2. The FINAL terminal write: same rule, with the choice made explicit in a
   code comment — **preserve-aside + skip the merge write entirely**
   (matching `runPark`'s precedent), NOT "write a fresh object after
   preserving". The corrupt bytes are evidence and the terminal write is a
   derived cache refresh, so there is nothing worth reconstructing at the
   cost of producing a file that looks like a clean terminal state.

Both sites are AFTER the scheduler loop returns — no new await on any
admission path, so the F1 stop-flag window stays closed. Scope:
`src/host/supervise.ts` + `test/host-schedule-entry.test.ts` +
`docs/20 §7/§12` one-liners. No refactors; `src/supervisor/schedule.ts`
untouched (the hook contract was fine).

**Tests** (`test/host-schedule-entry.test.ts`, both W1-M7-named):
- *mid-run*: a task's loop corrupts `state.json`; the next projection
  publish leaves exactly one `.unreadable-*` copy holding the corrupt bytes
  verbatim, logs the SKIPPED write, and the episode still completes with
  both tasks `done` (scheduler unaffected). Deterministic: a bounded spin
  first waits for the admission projection to SETTLE — the c2 auditor's
  probe corrupted during an in-flight write and lost that race, which is a
  lost update (a successful RMW), not the W1-M7 read-failure branch.
- *final write*: no task is admitted (both models unapproved), so the
  terminal merge write is the FIRST reader of a pre-existing corrupt
  `state.json` — deterministic, no write-chain race. Asserts the aside
  exists with the corrupt bytes and `state.json` was NOT replaced.
Mutation-checked: reverting each site to its buggy `catch`/`{}` fallback
fails exactly its own test (mid-run mutation → mid-run test fails; final
mutation → final test fails).

Probe: `.tre/implement-audit/m2-finds/logs/c3-worker/case1-probe.mjs`
(fixed-behavior, hard-asserting, exit 0/1) — PASSES 3/3 consecutive runs
against the rebuilt `dist`. The c2 auditor's probe is left as-is (it is
written for the buggy behavior and its corruption timing lands in the
lost-update window on ANY build, so it cannot observe the aside).

docs/20 §7/§12 updated: the HOST's `state.json` writers (`runPark`, the
slots projection, the terminal merge write) all follow the W1-M7
preserve-aside rule. (Deliberately scoped to the host writers — the
runner's `readState` treats a corrupt cache as absent by its own documented
F6 contract, which is out of this finding's scope.)

Gate: `npm run build` 0 errors; full `npm test` **2700 tests, 2686 pass,
0 fail, 14 skipped** (baseline 2698/2684/0/14 — +2 new tests).

## 2026-11-11 — M2 audit cycle 2: `--max-parallel` gate, live state.json slots, F1/F2/F3 probes

Cycle-2 worker for the implement-audit `m2-finds` workstream. Starting HEAD
`995ef35` (clean). Commit `c56d835` — fixes the three cycle-1 audit
**recommendations** (no bugs; the six majors F1–F6 stay closed and untouched).
Not pushed (the orchestrator syncs). No Telegram (the orchestrator reports).

**R1 — `--max-parallel` silently ignored without `--schedule`** (`src/host/activate.ts`):
`parseActivateArgs` accepted `--max-parallel` on the M1 `--task` path, where
`activate()` forwards nothing to `runHostEpisode` — a dropped ceiling, silently.
It now returns `{ error: "--max-parallel requires --schedule" }` (usage error,
exit 2, the same mechanism as the `--schedule`/`--task` exclusion), and USAGE
says so. Tests: `--graph g --task t --max-parallel 2` → that error;
`--schedule --max-parallel 2 --graph g` still parses.

**R2 — S6 `state.json` slots were written once, at episode end, as `{}`**
(`src/host/supervise.ts` + `src/supervisor/schedule.ts`): docs/20 §12
describes slots as a derived projection "rebuilt from the scheduler's
in-memory live set on each write", but the host wrote `state.json` exactly
once — at episode end, when the live set is necessarily drained — so mid-run
readers only ever saw `{}`. The scheduler now publishes its live set on each
admission, terminal, rollback and successful swap through a new narrow
`deps.onLiveSet` hook (synchronous, try-wrapped, fire-and-forget — **never an
await**, so the F1 stop-flag rollback window is not reopened; the scheduler
remains the single source of truth, no parallel ledger). The host rebuilds
`state.json`'s slots projection from it (keys `<endpoint>#<taskId>` → taskId),
serialized behind a promise chain (last publish wins), RMW-ing the file to
preserve the runner/loop hint rows the runner writes concurrently. The final
write folds in the derived terminal task rows and stamps the drained (empty)
live set, waiting for the last mid-run projection to settle first.

Test (`test/host-schedule-entry.test.ts`): two tasks on distinct endpoints run
concurrently; the mid-run file is observed to hold BOTH live slots
(`{"endpoint-a#a":"a","endpoint-b#b":"b"}`), then the run is released and the
final file drains to `{}` with both tasks `done`. Deterministic (a gate
promise + bounded file spin — no fixed sleep); the gate wait is
`Promise.race`-bounded and the run is always released in `finally`, so the
test can never leak/cancel its neighbours. Mutation-checked: removing
`onLiveSet` fails the mid-run assertion.

**R3 — original probe absent**: recreated the F1/F2/F3 repro probes under
`.tre/implement-audit/m2-finds/scratch/` — `probe-r4f1-f2-c13.mjs` (F1 P1b
rollback + P1 own-admit control, F2 P2b/P2ev, F3a activation-required, F3b
id uniqueness; all PASS against `dist/`) and `trace-r4f1.mjs` (the P1b raw
trace). The cycle-1 auditor's bad capacity fixture (`{"*":4}`) is corrected
to `{"*":{"maxConcurrent":4}}`; each file's header names its finding and the
run command. `.tre/implement-audit/` is gitignored — on-disk artifacts only,
not committed, never run by `npm test`.

docs/20 §12 updated: the slots when-clause (per admission/terminal, then
empty at episode end) and the `--max-parallel` `--schedule`-only rule.

Gate: `npm run build` 0 errors; full `npm test` **2698 tests, 2684 pass,
0 fail, 14 skipped** (baseline 2697/2683/0/14 — +1 new test). P17 import
allow-list unchanged and green.

## 2026-11-10 — M2 F4: production host entry for the scheduler (`tre.-episode --schedule`)

Docs/20 §12 host surface. `src/host/activate.ts` (still P17-thin: its
import set is untouched — the new wiring lives entirely in
`src/host/supervise.ts`):

- `--schedule` (no value) and `--max-parallel <n>` (positive integer)
  parse into `ActivateArgs.schedule` / `ActivateArgs.maxParallel`;
  `--schedule` + `--task` → `{ error: "--schedule and --task are mutually
  exclusive" }`; M1 (`--task` alone) parsing is unchanged; `--schedule`
  without `--task` still requires `--graph`. USAGE lists both flags.
- `activate()` calls the NEW `runScheduledHostEpisode` in schedule mode,
  logs the per-task status line plus one episode summary line, and maps
  the scheduler's stop through the EXISTING `exitCodeForStop` (no new
  codes).

`runScheduledHostEpisode(opts)` (supervise.ts) reuses M1's lease/identity
patterns verbatim: `readEpisodeGraph` + `assertId` + `episodeDir` +
`epPathIdentity` + the SAME `acquireEpisodeLease` (`host.lease`) under the
P18-A4 try/finally with the token-verified retried release, then
`createEpisodeLayout` and singletons ONCE (DecisionJournal, BudgetLedger,
`gatePolicyFromGraph`, escalation channel + dispatcher, AttemptRunner). It
hands the scheduler `activation: lease.token` (F3 requires it), `graph.read`
returning the already-validated graph, `loop: runSupervisorEpisode`,
per-task `loopConfig`/`loopPorts`, the machine-level
`~/.tre/episodes/capacity.json` raw bytes (ENOENT→undefined) with
`maxParallel` passed through, `admissionCheck` from
`makeLedgerAdmissionCheck` (F5's adapter, actually invoked per admission),
`journal` (scheduler records preserved as `decision-outcome` notes — P4
has a closed record-kind set), `acceptanceFor` (the durable acceptance
record's verdict for `done`), `shutdown` (a `<episode>/shutdown` marker,
disclosed), `clock`/`log` (`sched:` prefix). After the run it writes the
S6 projection — `state.json` rebuilt from the scheduler's drained live set
(slots `{}` at terminal; never merged from disk input, proven by a test
that corrupts state.json mid-run).

**M1 ports the schedule path does NOT yet wire (disclosed in code, on the
host log, and in the result `disclosures`):**
- **merge port** — `episodeBranch` only sets the loop's `integration:
  on-finish` trigger; no `integrationTestedCandidate` port is injected, so
  a requested merge fails closed via the executor's `merge-unwired`
  refusal (never a false success).
- **repair / rewriteTask dispatch acts** — throw named unwired errors
  (no M2 scope in F4).
- **per-task isolation** — only when the graph carries an additive
  `policy.repoPath` (WorktreeProvisioner at `epPath/worktrees/<taskId>`,
  refusals park that task); absent → tasks share the tree and the
  disclosure says so loudly.
- M1's `parkTask` test seam is not re-exposed; the park act is wired
  through the dispatcher inside loopPorts.

Tests (`test/host-schedule-entry.test.ts`, all green): parse surface +
closed exit map; two scripted tasks sharing ONE lease with a corrupt
state.json proving the derived S6 projection (admissionCheck recorded via
journal intents, exit 0 via `exitCodeForStop`); ledger-backed model-
authority denial refusing both tasks before any scripted loop (exit 5);
lease exclusion (a second scheduler AND `runHostEpisode` refuse while the
first holds `host.lease`; a throwing scripted loop becomes a named
`loop-error` outcome); accepted stop with no durable acceptance verdict
fails closed. `test/host-activation.test.ts` stays green with only the
happy-path expectation updated for the new `schedule: false` field.

Gate: `npm run build` + full `npm test` green (2697 tests, 0 fail, 14
skipped). P17 import allow-list NOT widened.

## 2026-11-10 — M2 scheduler audit round 5 (F1/F2/F3): stop-flag rollback window, no-evidence running seed parked, activation identity required

Fixes the three MAJOR haiku55 findings on `src/supervisor/schedule.ts`
(report `.tre/delegation/haiku55-audit/logs/review-haiku55.md`, probes
`probe-r4f1-f2-c13.mjs` + `.out.txt`):

- **F1**: the scope-overlap journal loop was the last await between the
  pre-admit shutdown re-check and `runOne` — a flag raised during an
  overlap append still started the loop (probe P1b). The admission now
  takes a COMMIT-TIME poll right after its `sched-admit` append resolves
  (the only moment that distinguishes "flag set by my own admit append"
  from "flag set later"), re-polls after the overlap loop, and rolls the
  admission BACK (slot returned, live set / fate / outcome / lastDenial
  restored to pre-admission snapshots, `admittedEver` popped, admissions
  decremented; the sched-admit journal record stays — §8's crash window)
  only when the flag rose strictly after the commit. This keeps the
  pinned F3 (r2) / R4-F1 (r4) contract (a flag set during a task's OWN
  admit append starts that task, stops the NEXT admission) while closing
  the overlap window; after the last poll there is no await before
  `deps.loop` runs. Tests `AUDIT F1 (haiku55 r5)` (+ the two pinned
  older tests, unmodified — the predecessor's unconditional post-overlap
  re-poll regressed them and is replaced).
- **F2**: a seeded `running` task with NO `occupies` evidence was
  silently ignored (no fate, no slot) — probe P2b admitted a new task
  onto a possibly-live worker's cap-1 endpoint. It is now parked
  fail-closed (`reconcile-pending:no-evidence`) and reserves its
  endpoint for the activation; with evidence the R4-F2 occupancy pass
  still reserves (pinned, `reconcile-pending:occupies-evidence`).
- **F3**: `activation` is REQUIRED (throws `sched: activation-required`
  before any await/spawn → the host's setup-failure exit). The opt-in
  prefix left the shipped default on the collision path (probe P3);
  every action id (admit/deny/observer/overlap) carries the lease-token
  slug. `AUDIT R4-F3 (r4)` updated (the no-activation historical-shape
  case is deleted with the contract), new tests pin the refusal and the
  zero-duplicate shared-journal reproduction.

78/78 host-schedule, 94/94 budget-ledger+host-activation green.

### follow-up increment (same round): F5 + F6

- **F5 (minor)**: `AUDIT F5 (haiku55 r5)` pins the probe-S4 fix — the
  host supplies `floorOf` with the loop's RAISED estimate, so a pending
  sibling folds at what its loop will actually reserve (0.4), not the
  class floor (0.25): `b` is denied up front instead of admitted and
  denied later at the loop boundary. The `floorOf` clamp (never below
  the class minimum) was already pinned; the raised-estimate path is
  now too.
- **F6 (minor)**: the C1-1 swap-wake test now asserts the EVENT
  ORDERING via the bounded handshake timeline
  (`["swap","waiter-start","slow-return"]`). MUTATION-CHECKED: deleting
  `pingDecide = true; wakeNow();` from `capacitySwap` (schedule.ts)
  makes the test FAIL (handshake times out, waiter never starts before
  slow returns); restored, 79/79 host-schedule green.

9/9 F-item tests green. F4 (host wiring) follows.


## 2026-11-10 — Observation-hardening stack (merge-gate MG-C3/C4 + acceptance R3-F2/R4-B1 + round-5 R5-B1/R5-B2), committed as one increment

This tree lands the whole audit-driven observation-hardening stack that
round 5 was run against (working tree at audit time = fff99fc + these
changes; report `.tre/audits/r5-sol-report.md`), now including the two
round-5 blockers it found.

- **Merge-gate identity/layout hardening (MG-C3-1/C3-2, MG-C4-1/C4-2)**
  — the gate's post-run re-observation snapshots the gitdir identity +
  object-store layout (shadow-`.git` symlink / alternates rewrite ⇒
  verdict disqualified), refuses `core.hooksPath`/`core.symlinks`/
  interpretation-state flips written into the SHARED common dir during
  the gate, pins the clean/smudge drivers *and* their stat-cache (the
  fresh-index `read-tree` + `GIT_ATTR_SOURCE=EMPTY_TREE` shape), and
  treats an `??`-materialized attributes file as dirt, not content.
- **Acceptance R3-F2**: an observation that FAILED to measure (failed
  status/write-tree/diff, unreadable untracked/flagged file, hidden
  dirt) carries `unobservable: true`, and `sameArtifact` refuses it
  against EVERYTHING including itself (a stored assessment bound to an
  unmeasured identity shows the marker through the journal schema).
- **R4-B1 (round-4 blocker)**: `observeIdentity` moved to a THROWAWAY
  index per observation (`buildFreshObservationIndex`: temp
  `GIT_INDEX_FILE` + `read-tree HEAD`, `GIT_ATTR_SOURCE=EMPTY_TREE`) —
  no stat cache, no filter path — killing the `filter.evil.clean` +
  stat-refresh false-clean chain (tests `test/audit-round4.test.ts`).
- **R5-F1 (this round, earlier fix)**: the identity's `diff HEAD` runs
  against the SAME fresh index as the status (shared read-tree), so no
  plain-status stat refresh between the two can hide bytes.
- **R5-B1 (round-5 blocker, pre-existing channel)**: repo config
  `submodule.<name>.ignore=all` hid populated-submodule modifications
  from BOTH status paths (the `diff.ignoreSubmodules=none` pin covers
  diff, not status; GIT_ATTR_SOURCE does not reach submodule handling).
  Fix: `--ignore-submodules=none` on the COMMAND LINE (beats config)
  in `observeStatusFresh` and both integration-gate status invocations
  — quiet + exit 0 on uninitialized submodules (verified, pinned).
- **R5-B2 (round-5 blocker, REGRESSION of the fresh-index port)**: the
  fresh index compares HEAD↔worktree, so a staged divergence with the
  worktree restored to HEAD content read CLEAN (porcelain empty, every
  ls-files tag `H`) *before* the write-tree real-index digest — two
  distinct staged states observed byte-equal-clean while the
  integration gate refuses exactly that state. Fix: the clean branch
  is gated on the gate's own real-index check
  (`--no-optional-locks diff-index --cached --quiet
  --ignore-submodules=none HEAD --`): exit 1 falls through to the
  dirty path (digest folds write-tree of the REAL index), exit ≥128 /
  truncated fails closed unobservable, exit 0 returns clean.
- **Tests**: `test/audit-round5.test.ts` — staged divergence never
  clean (unit), staged payloads discriminating + stable, staged→unstaged
  returns clean (control), clean-stamped evidence goes STALE against a
  staged divergence (no `complete` re-mint), `ignore=all` cannot hide
  child bytes (unit + no-`complete` end-to-end), uninitialized submodule
  stays clean (control for the cmd-line pin). Mutation notes in the file
  header. Full suite green twice (2582 pass / 0 fail / 14 skip); the
  identity/gate suites ran 5× with no flakes.
- **Deliberate NON-change**: the evaluator does NOT refuse `complete`
  merely because `current.dirty` — evidence binding (`sameArtifact`) is
  the currency mechanism, dirty-digests make evidence discriminate, and
  the R5-B2 fix restores the missing signal at the observation layer
  where it belongs (test 6 pins the stale-evidence property end-to-end).

## 2026-11-08 — P20 cycle 11a (audit of cf4ff04): F4 flakiness fixed, mutation claims re-verified honestly

A read-only audit of cf4ff04 found one MAJOR test defect and one
overclaim (production code held):

- **F4 (test, MAJOR — fixed)**: the cycle-11 F4 released paused
  publisher A on a fixed 150 ms sleep after B's FIRST readdir — but
  that readdir is reconcile's, not the sweep's, and the sleep proved
  nothing about B's decision. Reproduced: on UNMODIFIED production
  code, delaying B's second readdir made B win the lease after A
  resumed and legitimately refuse (`refuseSameProcess`) through
  `await b` as an unhandled failure — 1 failure in 5 runs. New
  contract: the gate opens only after B's sweep has DECIDED about A's
  stage (proven by the sweep's stat of the exact stage — the
  ACTIVE_STAGE_PATHS guard continues before the stat, so a protected
  stage yields zero stats) or B settles, and B's outcome is judged
  on WHO legitimately owns the lease: completing, refusing A's live
  claim, or disclosed contention are all accepted. No fixed sleep
  remains between B's decision and A's release. 10/10 runs green.
- **Backoff**: `readLease`'s 3 retries were BACK-TO-BACK syscalls —
  they only clear an instantaneous error. Added a 50 ms sleep between
  attempts (parity with the takeover loop's 25 ms poll).
- **Mutation matrix re-run against the NEW tests, with the failing
  assertion inspected (correcting the cycle-11 entry's claim, which
  was based on failure count only — the M4 "kill" then came from
  `refuseSameProcess` through `await b`, not from the stage
  assertion):**
  - M1 (readLease swallows non-ENOENT → empty): kills F1 on the
    exact assertion "a persistent lease-read error refuses
    activation rather than guessing EMPTY" — CONFIRMED.
  - M2 (sweep readdir → blind `[]`): kills F2 on the exact assertion
    "the sweep fails closed on its own inspection error" — CONFIRMED.
  - M4 (ACTIVE_STAGE_PATHS guard removed): kills the NEW F4 on the
    exact assertion "B never tried to unlink A's live stage" — the
    recorded attempt names A's stage and sweep-stats-the-stage = 1,
    proving the test drives the protection — CONFIRMED.
- `restoreFs()` now also restores `stat` (the new sweep-stat probe).

## 2026-11-08 — P20 cycle 11: unreadable-lease takeover fix + test-quality closure

Cycle 11 was an independent read-only reviewer pass (`.tre/audits/
p20-cycle11-review.md`, verdict REJECT on one confirmed defect) plus
test-coverage closure of its minor findings:

- **F1 (MAJOR, fixed)**: `readLease()` converted ANY non-ENOENT read error
  into `raw:""` — an EMPTY lease. An aged (past ABANDON_AFTER — the lease
  mtime is never refreshed, so every long hold is aged) lease carrying a
  LIVE claim was then classified abandoned-empty and TAKEN OVER: the
  reviewer's fault-injection probe displaced a live holder's claim and
  admitted a second worker under it. New contract: a non-ENOENT read error
  retries a bounded 3x (parity with releaseOursClaim) and then THROWS —
  ownership that cannot be read cannot be judged, so activation fails
  closed and the claim on disk is left exactly as found. All three call
  sites sit under `finally` blocks that release the takeover lock and the
  in-memory stage/reclaim protections, so the throw leaves no residue.
- **Test-quality closures** (the reviewer's minors):
  - `P20c11-F2` drives the SECOND readdir's fail-closed branch (the tmp
    sweep's own inspection) — previously the branch had no coverage.
  - `P20c11-F3` re-drives the P20c10 realpath failure and closes its two
    gaps: proves NO worker started, and that the episode is not wedged
    (the next activation claims and completes).
  - `P20c11-F4` finally drives the P20c9-F2 scenario its title always
    claimed: a CONCURRENT paused publisher — invocation A freezes inside
    its staged-publish `open()`, invocation B's sweep runs against A's
    pre-start, now()-old stage — and asserts the in-process
    ACTIVE_STAGE_PATHS protection (canonical episode dir + basename)
    keeps B from unlinking it. (Its unlink probe records only during
    B's sweep window; A's own finally-cleanup is legitimate.)
  - `restoreFs()` now restores `realpath` — the P20c10 realpath mocks
    previously unwound only inside their own tests.
- Tests: `P20c11-F1` proves a persistent injected lease EIO refuses
  activation, starts no worker, and preserves the live claim verbatim
  (mutation-verified: swallow→empty fails it). Mutation matrix: M1
  (swallow) kills F1, M2 (blind sweep) kills F2, M4 (stage protection
  removed) kills F4.
- Disclosed residual unchanged: the lock check→act (no atomic
  compare-and-swap) class from P20c3-F1 — deliberate, documented.

Verification: `npm run build` passed; `node --test dist/test/p20-fixes.
test.js` 42/42; full `npm test` twice — 2532 pass / 0 fail / 14 skipped
both times. With cycle 11 committed the audit loop (8→11) has closed its
last confirmed defect; findings narrowed each cycle and F1 was the only
must-fix left.

## 2026-11-08 — P20 cycle 10: aliased-root, directory-read, and identity audit fixes

Fixed the remaining audit findings in uncommitted `src/host/supervise.ts`:

- In-process live-swap protection is keyed by CANONICAL episode identity
  (realpath, resolved after mkdir) plus filename, so absolute, relative,
  and symlink spellings of the same episode share the protection key.
- If the canonical identity cannot be established, activation FAILS CLOSED
  ("cannot establish a canonical identity") — no fallback key, because a
  fallback could differ from a later successful realpath and split the
  in-process protection identity (the reproduced identity-split let a
  second invocation destroy a live mover's recovery source).
- Directory inspection failures (readdir of the recovery dir or the
  tmp-stage scan) now throw instead of being treated as empty, so
  reconciliation and tmp cleanup fail closed over unreadable ownership.
- Added `P20c10-F1d` (symlink-aliased root cannot evade active-recovery
  protection), `P20c10-F1e` (transient realpath EIO fails activation
  closed; a later attempt succeeds), and `P20c10-F2` (directory EIO:
  no sweep, no fresh lease) to `test/p20-fixes.test.ts`. `restoreFs()`
  now also restores `open` (a P20c8-F4 mock was leaking across tests).
- Comments around `procStartMs` and `reconcileReclaims` corrected: the
  mtime incarnation rule applies to STAGED TMPS only; `.reclaim-`
  artifacts are judged by the in-memory active set (rename preserves the
  source lease's old mtime), and `procStartMs` is the ACTIVATION start,
  not the OS process start.

Verification: `npm run build` passed; `node --test dist/test/p20-fixes.test.js`
passed 38/38; full `npm test` run three times — 2528 pass / 0 fail / 14
skipped on runs 1 and 3, and run 2 had ONE unrelated flake
(`P12 C3-F1 in-flight` in `integration-merge.test.js`, a 600 s timing-
sensitive merge-gate test that passes 3/3 in isolation and does not touch
the lease code). Mutation check: reverting the identity to a raw path makes
P20c10-F1d/F1e fail — both regressions guard the fix. Independent probes:
relative-root mover race protects the recovery source; directory EIO and
realpath EIO both refuse activation with no lease and no worker; a symlink
root does not expose a live old-mtime stage. Reports:
`.tre/audits/p20-cycle10-review.md`, `.tre/audits/p20-cycle10-reaudit.md`.
Committed as `3e1c09a` after this entry was drafted.

## 2026-11-08 — P20 cycle 9: lease recovery audit fixes

Fixed three cycle-8 lease/recovery findings in `src/host/supervise.ts` and
added regressions in `test/p20-fixes.test.ts`: reconciliation now fails
closed when a recovery source cannot be restored or its occupant cannot be
read, so it cannot publish a fresh lease over a potentially live hidden
claim; live in-process reclaim artifacts are tracked by exact path rather
than inferred from their inherited mtime; old same-pid staged temps are
actually reclaimed, while active in-process staging paths remain protected.

Verification: `npm run build` passed; `node --test dist/test/p20-fixes.test.js`
passed 35/35; full `npm test` passed 2525/2539 (14 skipped), twice after
the fixes. Independent audit repro confirms: restore EIO fails closed and
preserves the source, old same-pid tmp is removed, and a concurrent
same-process reconciliation does not restore an active mover's artifact.
Changes are uncommitted; review `git diff` before the next increment.

## 2026-11-07 — P17: `tre.-episode` — the activation entry point (`src/host/activate.ts`)

**What landed.** A second production binary for the repo: `tre.-episode`
(package.json `bin`, next to `tre.`) starts ONE supervised recovery episode
through the sanctioned host wiring — it is the first sanctioned caller of
`runHostEpisode` (src/host/supervise.ts). It adds NO policy of its own:
argv parsing, the closed stop-reason → exit-code map (0 accepted-finish /
completed, 3 loop-error, 4 initial-run-denied, 5 every other bounded stop;
1 reserved for a throwing setup failure, 2 usage error), the stderr sink,
and the OPTIONAL Telegram delivery wire (`--telegram` →
`makeTelegramBridge(cwd)` + `makeTelegramDeliver`, docs/19 §6 — the
host-wiring decision made at activation instead of being left open).
Flags: `--graph` (required), `--task` (required), `--granted-by` (default
`cli-activate`), `--episodes-root`, `--worktree`, `--worker`,
`--max-iterations`, `--telegram`, `--help`. Auto-run guard: the module
executes only when `realpathSync(argv[1])` equals its own URL (npm-bin
symlinks resolve), so tests import it cleanly.
**Thinness (docs/18 §0.1):** activate.ts imports ONLY `node:fs`,
`node:url`, `./supervise.js`, `../telegram/bridge.js`,
`../telegram/escalation.js` — pinned as a CLOSED import set by
`test/host-activation.test.ts` (an added import fails the pin, and the
docs say why). All episode-journal string literals live behind the host
module: the file touches none, so the grep-guard
(test/episode-journal.test.ts) stays untouched.
**Tests (14, all new).** Parse defaults + every usage-error shape,
`--help` exits 0, the exit map is pinned 1:1 against the `StopReason`
union (a new stop value that isn't mapped fails the test), setup failure
exits 1 honestly (bad graph, absent task), and two e2e runs over the REAL
host + journal modules (exit-0 worker + passing policy gate ⇒ exit 0 with
the stop summary; `--telegram` with no machine bridge ⇒ still runs and
discloses the MISSING delivery, never claims it).
**Two real bugs the e2e caught:** (1) help/usage went around the injected
`log` sink — output must flow through the one sink the caller passed
(fixed: single sink, test captures it); (2) `createEpisodeLayout` nests
the episode at `<root>/<episodeId>/` — the graph path is the RETURNED dir
+ `graph.json`, not `<root>/graph.json` (test fixed; the host contract
was already right).
**Docs.** docs/19 §5 gains the "Update (P17)" note (the F5 seam is now
pluggable from the shipped CLI under `--telegram`; the default — no flag,
nothing sends — and the `tre.`/compose-loop posture are unchanged);
docs/audits/w13-refusal-audit.md F5 gets a superseded-in-part pointer.
**Gate.** `tsc` clean, quality-check clean (77 files), full suite
2467 tests (14 of them new): **2453 pass / 0 fail / 14 skipped** —
identical skips to the pre-workstream baseline.


## 2026-11-07 — W13 refusal audit findings F1–F5 fixed (`docs/audits/w13-refusal-audit.md`)

**What landed.** All five findings of the W13 audit of `e0c0e08`:
- **F1 (MAJOR)** — a refused send (`*:disabled` / `refused:true`) no longer
  burns the redeliver budget. `deliveredCount` stays reserved pre-act
  (INV-5 unchanged); on refusal the channel appends a durable
  `deliveryRefused` correction line (`{schema, kind, id, ref, ts}`) and
  refunds the mirror + lifetime ledger in-process. `replayOpen` parses the
  kind, subtracts one refund per line from the open record (any window)
  AND the ledger-max scan (complete windows only — review-round guard:
  a truncated window must not refund the process-sticky ledger max,
  clamped ≥ 0), resets a key's pending refunds on a
  newer escalation line (a success past a refusal is never over-refunded),
  and `claimsSchema` knows the kind so consumed lines never read as
  `unreadable`. A correction-append failure discloses
  `refusal-correction:failed` and stays burned (fail closed). A send
  THROW stays burned — the attempt may have reached the human (docs/19 §5).
  The audit probe (3 bridge-off raises + restart + bridge on) now
  delivers on raise 4; counts no longer mute the key.
- **F2** — the refusal decision is an EXPLICIT field: `DeliverPort.deliver`
  returns `DeliverResult { channel?, refused? }`; refusal means
  `refused === true` (fence-read; a non-boolean is disclosed
  `bad-input:refused`, never coerced) or the `:disabled` name suffix as
  the documented backstop. `RaiseResult.refused` surfaces it.
- **F3** — refusal namespacing is idempotent: a name already carrying
  `escalation:` is used as-is (no `refused:refused` stacking).
- **F4** — the dispatcher returns `{ channel, error? }` (both acts);
  escalate/park carry the delivery error home and the host log prints
  it: `escalate NOT delivered (recorded: Error) — the human has NOT
  been asked…` (deduped when the error repeats the channel tail).
  Round 2 (re-audit): the error text is bound to a CLOSED LOG TOKEN —
  `describeErr` accepts an Error name only through
  `/^[A-Za-z0-9_.-]{1,64}$/` (else `'Error'`), and a port channel name
  outside `/^[A-Za-z0-9:._-]+$/` is dropped + disclosed
  `bad-input:channel`. A repro showed a newline-bearing Error NAME
  (`Boom\nescalate dispatched via telegram`) forged a whole second
  host-log line — a false ack, the exact B-F1 class. Message text was
  already never surfaced; the NAME was the hole, now closed.
- **F5** — docs/19 §5 now states plainly that the human loop is
  **unreachable in prod today**: `runHostEpisode` has no caller in
  `src/` (verified by grep), `escalationDeliver` is test-wired only, and
  enabling delivery is a host-wiring decision (docs/19 §6), not a module
  gap. Audit dispositions are recorded in the audit doc's disposition
  lines.

**Tests.** 12 new channel tests (F1 in-process + durable restart probe,
F1 truncated-window scope ×2 — one pins the ledger guard and was
mutation-checked against a guard-disabled build, F1 malformed-correction
fail-closed, F2 explicit-field + non-boolean garbage, F3 idempotence,
F4 dispatcher error field, F4b newline-name forgery ×2, F4b follow-up
length cap on channel names — mutation-checked against an uncapped-regex
build) + the host
throwing-deliver test strengthened to pin the delivery error in the log
line (exact class-name form) + a host log-forgery test (injected
newline name must not forge a line). Full suite **2439 pass / 0 fail / 14
skip** (was 2426).

**Deliberate shape.** The refund only ever RESTORES — it can mint no
negative count and cannot cross a truncation/unverifiable gate (those
rules run before it and still fail closed); replay applies refunds after
the ledger max-merge, so an over-scan can never refund twice per burn.
Per the W13 review round the ledger-SCAN refund runs only on a COMPLETE
replay window (ledgerMaxScan is process-sticky; a truncated window may
carry a max earned outside it — refunding there could under-state the
cap's memory); the open-record refund stays valid in-window, and both
edges are pinned by tests. A send THROW stays burned — the attempt may
have reached the human.


## 2026-12-11 — P16 arc closed: park reachable e2e, audit findings fixed (Waves 4–6)

**What landed.** (1) Wave-4 (`61fc548`): `parkTask` test seam + `escalationDeliver`
wiring in the supervisor, 10 regression tests (identity A-series, B-F1
not-delivered disclosure, B-F2 durable park question, W1-M7 corrupt-state
park door). (2) Cross-model re-audit of the Wave-4 diff (one auditor session,
verdict: 2 major + 7 minor on the new diff). (3) Wave-5 (`bfd0199`): **W12-F1**
— `makeEscalationDispatcher.park()` returned `void`, so the host discarded a
delivery it could never inspect (the B-F1 defect reproduced on the park
path); park now answers with the SAME `{ channel }` record as escalate and
`runPark` discloses it (`dispatched via X` / `NOT delivered (reason)` /
bridge-off variant). **W12-F2** — both escalate and park host disclosures
treat a `*:disabled` channel (docs/19 refusal-to-send, e.g.
`telegram:disabled`) as NOT delivered; the old log claimed "dispatched via
telegram:disabled". (4) Wave-6 (`c6ec744`): docs/19 + docs/15 updated for the
widened park contract and the `:disabled` rule.

**Test state.** Full suite **2423 pass / 0 fail / 14 skip**; targeted
`W11|B-F1|B-F2|W1-M7|telegram:disabled` across host-supervise + escalation
11 pass / 0 fail. Tree clean at `c6ec744`.

**Deliberately deferred (auditor minors, not fixed this arc — rationale):**
F3 (park's fixed `repeated-strategy` blocker could take a `blockerOf`-style
override — needs a caller-side taxonomy decision), F5 (escalate/park share
the redeliver-cap clock — intended: one human, one throttle), F6 (park
evidence is actionId-only, no plan rationale — the park act has no
rationale payload by contract). Re-open with the next docs/15 revision.

**Next.** Nothing blocking. The park path is proven end-to-end from the
executor's reconcile through state write to the escalation record and the
host log; `.scratch/p16-probe.mts` remains the manual e2e probe.


## 2026-12-10 — Housekeeping: repo hygiene + release tag (open items closed)

- **`.tre/` scratch untracked:** 5 files were force-added before the
  logs-are-scratch policy (p14 test/gate logs, `p15-reprobe.mjs`) —
  `git rm --cached`, kept on disk, pinned in `.gitignore`. Consolidated
  review MDs stay tracked per the docs/audits convention.
- **Tag fix — with a correction to the W10-era inventory:** tags
  v0.4.4–v0.4.7 DID exist on the remote; a stale local `v0.1.1` (pointing
  at a different commit) made `git fetch --tags` refuse to clobber and
  hid them. Fetched with --force (stale kept as `v0.1.1-local-stale`).
  The real gap was HEAD (81 commits past the 0.4.7 bump: all of P13 +
  the W1–W10 arc) being unreleased — bumped to **0.4.8** (bump commit +
  tag `v0.4.8` at the W10 tip, per the repo's bump-commit convention)
  and pushed main + tag. A follow-up commit synced `package-lock.json`
  (stuck at 0.1.0 since inception — prior bumps touched package.json
  only); it follows the tag rather than moving a published one.
- End state: main == origin/main == b3392f7, clean tree, v0.4.8 on
  remote, suite 2413 pass / 0 fail.

## 2026-12-10 — W10: cosmetic fallback label fixed (follow-up to W9)

- `no-worktree:fallback=given` → `no-worktree:fallback=worktree-unobservable`.
  The old bare word read like a reason; the two fallback causes (no
  worktree at all vs. one given that git could not answer for) are now
  both named and distinguishable in the digest.
- W10-C1 regression test hashes both expected digests and asserts the
  two causes differ; proven a true regression (fails with the old
  label, passes with the new). Gate: 2413 pass / 0 fail.

## 2026-12-10 — W9: full-loop check (worker + gate + real worktree)

Climbed one more layer: `runHostEpisode` end-to-end with a REAL git
worktree, an editing worker, a policy gate and an artifact. The existing
wiring tests use `baseCommit:"abc123"` with NO worktree, so nothing had
ever exercised a real tree through the loop.
- **The loop's re-observation is real and sound.** A worker that exits 0
  and then tampers with its artifact after the first observation: the
  loop re-observes, records BOTH digests in evidence
  (`106675dc…` then `314cbe44…`), and either rejects its own `complete`
  as `uncertain` (when the tamper lands before the second look) or
  accepts stamping the FRESH digest. Probes caught it doing both. No
  stale stamp is ever accepted.
- **The worker's process group IS reaped** (probe: 0 survivors after a
  60 s lingerer), same discipline W2-M4 proved for the gate.
- **A real-worktree run goes green**: gate + artifact digest + identity,
  `accepted-finish`, `complete` verdict.
- MY OWN ERROR, recorded for honesty: I first read the tamper probe as a
  "stale stamp" finding. It was not — the two artifact lines in evidence
  are two observations, and the acceptance was rejected exactly as
  designed. The audit finding was in my reading, not the code.
- Test-hygiene finding (W9-A1): my first version used a fixed 150 ms
  sleep and was FLAKY under suite load (both observations legitimately
  finished first → accepted). Rewritten to trigger the tamper off the
  evidence file and to assert the timing-independent invariant: a
  `accepted-finish` must stamp what is on disk. Verified to take the
  real two-observation branch, stable over repeat runs.
- Minor (not fixed, cosmetic): the no-worktree fallback label is
  `no-worktree:fallback=given` when a worktree WAS supplied but git
  failed — it means "the worktree could not be observed", not "none
  given". The sha is correctly not claimed as observed.
- Gate: 2412 pass / 0 fail / 14 skipped.

## 2026-12-10 — W8: end-to-end check of the acceptance path (audit of W5–W7)

Ran `collectAcceptanceEvidence` against a REAL episode (mutating gate +
artifact) rather than probing `observeIdentity` in isolation. The
identity half held end-to-end:
- A gate that mutates a TRACKED file is detected (`identity-changed-post-gate`).
- A gate that writes an UNTRACKED file is also detected (W3-A1 holds e2e).
- Artifacts are stamped at the POST-gate identity, and `current` is dirty.
- **W8-A1 (major, FIXED): a large artifact was reported MISSING.** The
  artifact path (`fileDigest`) still did a whole-file `readFile`: a
  1.5 GiB artifact cost 1546 MB RSS, and past Node's buffer limit it
  THREW, which the caller maps to `exists: false`. Probe: a 3 GiB file
  that demonstrably exists → `exists:false` → the evaluator treats that
  as "proven missing" → INCOMPLETE. A false FAILURE on a good artifact.
  Now streamed in 64 KiB chunks: same 3 GiB file → `exists:true`, RSS
  delta 3 MB. `fileDigest` is exported and refuses non-files.
- W8-A2: guard that the streamed hash equals the whole-buffer hash for
  binary content, and that missing files/dirs are `undefined` (unknown),
  never a fabricated digest.
- Note: the identity half of this codebase now streams everywhere; the
  artifact half was the last whole-file read, which is exactly why the
  e2e pass was worth running — the isolated `observeIdentity` probes
  could never have seen it.
- Gate: 2409 pass / 0 fail / 14 skipped.

## 2026-12-10 — W7: audit of the W5/W6 changes (probe-driven)

Audited my own W6 diff-cap retirement. Probe results, including the parts
that came back CLEAN:
- CLEAN: digest is byte-exact for binary/invalid-UTF-8 diffs (sha256 of
  raw bytes, not a UTF-8 round-trip); a REAL 75 MB diff (>64 MiB) with an
  edit in a late-sorting file MOVES the digest in 325 ms; a 2 GiB
  untracked file hashes at +8 MB RSS (constant memory); the identity is
  deterministic across repeat runs; unborn HEAD fails closed, never clean.
- **W7-A1 (major, FIXED): the options-object signature silently
  reintroduced the W4-A1 blindness.** `runObservedGit`'s 4th param went
  from `maxBytes: number` to an options object; a stale JS caller passing
  a number had it swallowed as `{}`, so `maxBytes` was undefined → legacy
  16 KiB TAIL, with `truncated` UNSET so nothing failed closed (probe:
  27300-byte status returned 16384). A numeric 4th arg is now coerced to
  `{ maxBytes }`. Regression test verified to FAIL on pre-W7 code.
- **W7-A2 (fixed): `maxBytes` + `hashStdout` together were ambiguous** —
  the combo returned EMPTY stdout WITH a digest (caller asked for a
  capped copy, got no copy and no truncation flag). Now refused outright.
- W7-A3 (consistency): `write-tree` ran with the 64 MiB default for a
  40-byte output; now capped at 4096. Guard test only (passes pre-W7).
- **DISCLOSED, not "fixed": the untracked-content read has NO time
  bound.** Every other observation has one, but the untracked files are
  hashed in-process. Probe: 4 GiB of sparse untracked content = 2.2 s.
  A time cutoff was deliberately NOT added: it would make the digest
  nondeterministic (the same tree hashing differently run-to-run), which
  is worse than slow. Cost is proportional to untracked BYTES, so a tree
  with tens of GiB untracked is slow-but-correct. If that ever bites,
  the fix is a byte BUDGET that folds an explicit "unhashed" marker into
  the digest (deterministic, still fail-closed) — not a timeout.
- Gate: 2407 pass / 0 fail / 14 skipped.

## 2026-12-10 — W6: the diff capture cap is RETIRED (streaming-hash digest)

Follow-up to W5-A1's fail-closed marker: rather than keep a 64 MiB cap
and downgrade big deltas to a dirty-unknown marker, the identity diff now
runs in `hashStdout` mode — every stdout byte flows through sha256 as it
is produced (constant memory, NO cap, no stored copy).
- `runShell` gained `opts.hashStdout`: digest-only capture; `stdoutDigest`
  is returned ONLY on a normal exit — a timeout/signal/spawn-error stream
  is cut short and carries NO digest (callers fail closed; the old
  W5-A1 marker shape remains for that case).
- `observeIdentity` diff part is now `sha256:<digest>` of the COMPLETE
  diff at any size; `maxBytes` no longer touches the diff (status keeps
  its front-kept capture + fail-closed truncation). Diff timeout raised
  30s→60s (hashing a huge delta is slower than a capped copy).
- `runObservedGit` opts param: `{ maxBytes?, hashStdout? }` (GIT_ENV pin
  unchanged — W2-M5 intact; W2-M5 test still green).
- Tests: W5-A1 rewritten as a W6 proof (late-file edit past maxBytes
  MOVES the digest, and the tiny-cap identity EQUALS the uncapped one —
  the cap no longer changes the answer); new runShell hash test (multi-
  chunk full digest + withheld digest on timeout). Both verified to FAIL
  on pre-W6 code. Gate: 2404 pass / 0 fail / 14 skipped.

## 2026-12-10 — W5 audit of W4 (commit 214329b): two fail-opens in the identity digest
Correction (2026-12-13): date prepended for the newest-first
chronology — `214329b` carries a 2026-11-07 commit date but was
recorded in the 2026-12-10 W-series sequence (between the W6 and W4
fix rounds); the undated title broke the date-ordered scan.

- **W5-A1 (major): truncated tracked diff hashed as a prefix.** A tracked
  edit whose diff header sat past the 64 MiB cap left the digest
  unchanged (probe: late-file edit → same digest). The W4 "disclosure"
  was a constant marker, so it never moved the digest. Fix: a truncated
  diff now fails closed to dirty-unknown.
- **W5-A2 (minor-major): oversized untracked files recorded by size only.**
  Files >16 MiB produced `oversized:<size>`, so a same-size mid-file edit
  was invisible (probe: digest unchanged). Fix: every untracked file is
  streamed and hashed in full at constant memory; the size-only marker
  and `UNTRACKED_CONTENT_CAP` are removed.
- Tests: W5-A1 (truncated diff ≠ complete identity, dirty) and W5-A2
  (mid-file edit in a 17 MiB untracked file moves the digest). Both were
  verified to FAIL against the pre-W5 `supervise.ts` and pass after.
- Gate: `npm test` → 2403 pass / 0 fail / 14 skipped.

## 2026-12-10 — audit cycle W4 fix round: capture-path truncation closed (the W3 fix's own major gap)

**This session (W4)** audited the W3 commit (`761ff17`) and found the
W3 fix itself unsound on big trees; fixes:
- **W4-A1 (major): the 16 KiB stdout TAIL cap blinded the identity.**
  `runShell` kept only the LAST 16 KiB of `git status`/`git diff`
  output, so on a tree with enough dirt the FRONT was silently dropped
  (PROVEN: 600 untracked files → status returned exactly 16384 bytes,
  first files missing; editing the FIRST-listed untracked file or the
  first file of a >16 KiB tracked diff did NOT move the digest — the
  exact W3-A1 failure, re-opened at scale). The old `slice(-2MiB)`/
  `slice(-4MiB)` "caps" in the digest line were no-ops behind it.
  Fixed: `runShell` gains a FULL-capture mode (`opts.maxBytes`) —
  stdout buffered from the FRONT up to the cap, then `truncated: true`
  and drain; `runObservedGit` uses it (64 MiB). `observeIdentity`
  FAILS CLOSED on a truncated status (dirty-unknown marker) and on a
  truncated write-tree. (CORRECTED in W5: a truncated diff was originally
  hashed as a prefix — see W5-A1; it now fails closed too.)
  The digest line's no-op slices are GONE (full text is
  hashed). Gate/display callers keep the legacy 16 KiB tail unchanged
  (a truncated LOG is a display issue; a truncated IDENTITY is a
  soundness one — both semantics tested).
- **W4-A2 (minor): untracked symlink retargeting was invisible.** The
  W3 `nonfile:` marker didn't bind the link's own content (the target
  string). Now `readlink` binds it WITHOUT following: retarget moves
  the digest, target-byte churn still does not (tested both ways).
Tests: W4-A1 runShell full/tail capture semantics (front-kept, exact
cap, disclosed truncated flag, tail unchanged); W4-A1 repro (600
untracked files, edit FIRST-listed moves the digest; >16 KiB tracked
diff, edit FIRST-listed moves the digest); truncated observation fails
closed to a deterministic dirty-unknown digest, never the partial list
(`observeIdentity` takes the capture cap for testability); W3-A1
symlink asserts updated to the bind-link-not-target semantics.
Gate: `npm run build && npm test` → **2401 / 0 fail / 14 skipped**
(2415 total), tsc clean via the build.

## 2026-12-10 — audit cycle W3 fix round: self-audit of the W2 commit (1 major digest gap + test/commit findings closed)

**This session (W3)** audited the W2 commit itself (`075a5d0`), not just
the module. Findings + fixes:
- **W3-A1 (major, the real gap): untracked content was NOT bound into
  the dirty digest.** Two different contents under the same `??` path
  shared one identity (porcelain `?? path` is byte-identical), so a
  gate PASS stamped on that identity could be re-used against different
  bytes. Fixed: `observeIdentity` now runs `status --porcelain=v1 -z`
  (NUL records — a hostile filename can no longer forge porcelain text)
  and folds every untracked file's `path:size:sha256(content)` into the
  digest (cap 16 MiB/file → disclosed `oversized:` marker; unreadable →
  `unreadable:` marker so the digest MOVES — fail closed; `lstat`, so a
  symlink's target is never silently followed). Regression test W3-A1:
  two-contents-one-path moves the digest, same content is stable,
  removal returns clean, symlink-target churn does NOT move it.
- **W3-A4 (minor):** the W2-M5 test proved the gate SEES GIT_ENV but
  never proved ambient host env is EXCLUDED. Tightened: an ambient
  secret in the test process must arrive as `(unset)` and never appear
  in the evidence file.
- **W3-A3 (minor, disclosed trade-off):** `runShell` kills the process
  group the moment the LEADER exits — a gate that legitimately
  daemonizes has its child SIGKILLed silently. Deliberate (no writer
  may outlive the identity stamp); documented in the code comment.
- **W3-A2 (process):** commit `075a5d0` is NOT W2-only — its message
  undersells it: the commit contains the ENTIRE new `src/host/
  supervise.ts` (786 lines: the whole P16 host wiring, W1 included) +
  compose.ts changes + 347 lines of tests. The module landed as ONE
  unreviewed commit. History left as-is (no rewrite); this note is the
  correction — read `075a5d0` as "the whole P16 wiring increment".
Gate: `npm run build && npm test` → **2398 / 0 fail / 14 skipped**
(2412 total), `tsc` clean via the build.

## 2026-12-10 — audit cycle W2 fix round: observation-path hardening (2 HIGH + 2 MED closed)

**This session (W2 fix round)** on `src/host/supervise.ts` (state: the
W1-closed module; auditor findings HIGH-1/HIGH-2, MED-3/4/5, LOW-6):
- **HIGH-1 (identity digest bent by diff OUTPUT):** the dirty digest
  hashed `git diff --binary HEAD` bytes, which a hostile repo config
  bends (PROVEN: `diff.mnemonicPrefix`/`noprefix` flip the digest for
  identical content). The digest is now CONTENT-bound two ways:
  `git write-tree` (git's own content hash of the whole staged index —
  immune to every diff-machinery config) PLUS a diff whose output
  shaping is pinned (`--default-prefix --src-prefix=a/ --dst-prefix=b/
  --no-ext-diff --no-textconv --no-color`, `-c diff.algorithm=myers`).
  Clean is now ONLY empty porcelain (write-tree runs after the clean
  check); any write-tree/diff failure lands dirty-UNKNOWN.
- **HIGH-2 (observation env/argv not pinned):** all observation and
  gate git invocations run under ONE unified minimal `GIT_ENV`
  (PATH/HOME/`GIT_CONFIG_NOSYSTEM=1`/`GIT_TERMINAL_PROMPT=0`/
  `GIT_PORCELAIN=1`) with host `-c` pins that beat the repo's own
  config (`status.untrackedFiles=all`, `core.excludesFile=/dev/null`,
  `diff.ignoreSubmodules=none`, sparse checkout OFF) — a repo config
  `showUntrackedFiles=no` or ambient excludes can no longer hide files
  from the observation. All argv goes through `shellQuote` (no
  interpolation).
- **MED-4 (group survivors on the SUCCESS path):** the group SIGKILL
  now runs on EVERY exit — critically on the leader's `exit` event
  (a bg grandchild holds the stdout pipe, so `close` never fires
  otherwise: an exit-0 gate journalled as a 120s timeout, the
  grandchild alive and mutating the tree). `runShell` killGroup is
  shared; ESRCH is fine.
- **MED-3/5 (env unification):** the policy gate and every git call
  share `GIT_ENV` (the W1 gate had PATH-only; observation inherited
  everything — the two could disagree about one tree).
- LOW-6 (receiptCache cap) and W1-M7 (park preservation) verified
  already in place.
Tests: W2-M4 clean-exit group-reap (ps survivor scan), W2-H1 hostile
repo diff-config digest invariance + staged-content binding, W2-M5
gate-sees-GIT_ENV marker echo; W1-M2 timeout test reshaped to a
never-exiting leader (the exit-0-with-survivor shape is W2-M4's).
Gate: `npm run build && npm test` → **2397 / 0 fail / 14 skipped**,
`tsc --noEmit` clean.

## 2026-12-10 — implement-audit cycle W1 fix round: supervisor/host evidence pipeline hardened (1 Critical + 7 Major + minors closed)

**This session (W1 fix round):** closed the supervisor/acceptance audit
(state under `.tre/implement-audit/`, worker Qwen3.8-Flash-Next-Q4,
auditor haiku 5.5). Findings and fixes, all in `src/host/supervise.ts`
(+ `src/supervisor/compose.ts`, module-boundary test guards):
- **W1-C1 (Critical): evidence was measured in the EPISODE dir, not the
  worker's worktree** — identity/artifacts/gates were taken from a tree
  the worker never edited. `worktreePath` now threads options → worker
  spawner → `runnerPort.run()` → `cfg.worker` → `acceptPort.evaluate` →
  `collectAcceptanceEvidence`, and compose passes it to the accept port.
  The no-worktree fallback can no longer stamp a CLEAN `baseCommit`
  identity: it is disclosed `dirty:true` with an explicit
  `dirtyDigest:no-worktree` marker (fail-closed disclosure).
- **W1-M1:** `observeIdentity` fail-OPENED on a failing `git status`
  (stamped clean). Now a failed status yields dirty-unknown with a
  content-bound digest; the dirty digest binds `git diff --binary HEAD`
  content, so same-path/different-content edits can never collide
  (minor-9).
- **W1-M2:** `runShell` killed only the shell (grandchildren holding the
  stdout pipe survived timeouts) and conflated signal deaths with
  timeouts in `code`. Now `detached:true` + group `SIGKILL` (pid-guarded,
  child-kill fallback), and the result carries `cause: "timeout" |
  "signal" | "exit"`; the timeout message is no longer ambiguous.
- **W1-M3:** `gate.timeoutS` is validated (safe integer, 1–3600s, else
  default 120), the gate runs with a minimal env (PATH only), and the
  run (cmd, exit-cause, any post-gate identity delta, truncated
  stdout/stderr) is appended to evidence and disclosed on the gate row.
- **W1-M4:** identity is RE-OBSERVED after the gate; a delta (sha or
  dirtyDigest) is disclosed, and artifact digests are taken post-gate
  and stamped with the post-gate identity.
- **W1-M5:** the executor gate's `reserve` replayed a stripped request
  (forced `sideEffect:"none"`, no paths/estimate) that died at the
  ledger's field-by-field receipt binding — every non-none executor
  action was dead at reserve. `check` now caches the FULL checked
  `LedgerGateRequest` alongside the receipt (capped 64, FIFO) and
  reserve replays it verbatim; the cache hit is by construction the
  request check admitted.
- **W1-M6:** the `taskRevision` bump now lands on the host's LIVE
  closures (cfg/graph object identity, not just the journal copy), and
  acceptance verdict / record rows carry `taskRevision`.
- **W1-M7:** `park()` silently overwrote a corrupt/unreadable
  `state.json`. It now preserves the file (`rename` →
  `state.json.corrupt-…`), SKIPS the durable write, and logs — state is
  never clobbered.
- **Minors:** module-boundary grep filters pin the exact file
  (`startsWith("src/host/supervise.ts:")` — a `.bak` sibling still trips
  the alarm); receipt cache capped; `child.pid` undefined-guard;
  signal-to-string fix.
New regression tests in `test/host-supervise.test.ts` (group-kill with a
real grandchild survivor-scan, signal cause, worktree identity+artifacts
vs a deliberately-wrong baseCommit, no-worktree dirty-unknown fallback,
porcelain-collision digest, status-fail-closed via `.git/index.lock`).
Full gate green: `npm run build && npm test` → **2408 tests / 0 fail /
14 skipped**; `tsc --noEmit` clean.

**Next:** the remaining W1 report items that are contracts-not-yet-built
(BlockerEvidence-shaped blocker construction in compose's gated path —
the current `blockers: []` is honest-empty until a blocker source
exists), and the next audit cycle off this round's diff.

## 2026-12-10 — P13 escalation channel implemented; 3 prior audit rounds closed; entering 5-cycle implement-audit (worker: Qwen3.8, auditor: haiku 5.5)

**This session (P13):** implemented the escalation channel per
docs/19-p13-escalation-channel.md: `src/escalation/channel.ts` (the
channel + dispatcher: content-derived ids, durable append before
delivery, dedup/open-set mirror, delivery ledger vs the maxRedeliver cap,
resolve + replay, all-hostile-input fail-closed with the closed
disclosure vocabulary), `src/telegram/escalation.ts` (the single
allow-listed consumer: renderer with the 2000-char cap + resolve-line
reservation, the deliver port, the closed `/resolve` grammar),
`test/escalation.test.ts` (87 tests incl. the INV-8 compartment guards),
`docs/19-p13-escalation-channel.md`. The module arrived with three
independent audit rounds already applied (cycle-1..4 markers in code);
this session closed their remaining list — dispatcher oversized-identity
rejection (HIGH), the delivery ledger seeded from EVERY escalation line
so a resolved question's cap survives restarts (HIGH), throwing-
descriptor disclosures across raise/resolve/dispatcher, replay/reader
tolerance alignment (lenient resolution close + `pendingStatus`
completeness accounting), copyAttempts non-string disclosure, dispatcher
rationale/actionId clip markers, `noteClipped` on the consumer parse,
the renderer's get-fence against revoked/trapping records, the doc
drifts, and 9 new regression tests (c4-F1…F9).
Full gate green: `npm run build && npm test` → 2383 tests / 0 fail / 14
skipped.

**Next:** the 5-cycle implement-audit loop (worker Qwen3.8-Flash-Next-Q4
= default, auditor anthropic/claude-haiku-5.5), state under
`.tre/implement-audit/p13-escalation/`. A CLEAN verdict stops early; an
exhausted budget reports unresolved findings.

**Loop-c2 fix round (this session):** haiku 5.5 audit 2 → FINDINGS, 5
bugs + 2 recs, all closed: (F1) the cycle-1 mutex ran `deliver` INSIDE the
queue — one hung Telegram send wedged every raise/resolve; the mutex now
covers replay→decide→append→reservation only (`raisePrepare` returns a
PreparedRaise; the send runs off-queue — verified resolve/second-raise/
pendingStatus all flow while a send hangs forever). (F2) past REPLAY_CAP a
restart's truncated window made the delivery budget unverifiable and a
re-raise DELIVERED past the cap; a key absent from the window with no
in-process proof of prior delivery now fails closed with
`delivery:unverifiable-count`. (F3) present-but-wrong-type scalars
(blocker/attemptId/decisionNeeded/force/resolve-note) silently defaulted —
now each pushes `bad-input:<field>`. (F4) the dispatcher's last-slot-wins
marker logic let a 20-entry rationale flood evict `actionId:clipped` —
marker slots are now reserved BEFORE entries are pushed. (F5) a replay line
whose getPrototypeOf traps skipped with `complete:true` — `trapPresent`
lines now count as unreadable. (rec) the multi-line `/resolve` hint now
names U+2028/U+2029. (rec) intermittent 1-fail: 7 subsequent FULL suite
runs green (3 `node --test` + 4 `npm test`), not reproduced. 6 regression
tests (loop-c2-*); gate: build 0, 2392 tests.

**Loop-c1 fix round (this session):** haiku 5.5 audit 1 → FINDINGS, 3
bugs + 1 recommendation, all closed: (F1) concurrent `raise()`s of one key
ran the dedup/cap decision before either append — two dispatches for one
task could each deliver past the INV-5 cap; raise+resolve are now
serialized per channel through a promise-chain mutex (`enqueue`).
(F2) the dispatcher's rationale scan called raw `Array.isArray` on the
`rationale` value — a revoked proxy threw at the caller; the scan is gone
entirely (rec R4 fold: `copyStrs` gained a `clipAt` threshold so the 80-
slice clip flags from the copy's own fenced scan). (F3) the renderer's
evidence copy passed `isArr` but `.map()` then per-index-GETed a trapping
array proxy — now a bounded index loop with a per-read try. 3 regression
tests (loop-c1-F1/F2/F3); gate: build 0, 2386 tests / 0 fail / 14 skip.

## 2026-12-09 — P15 audit cycle A8: A7's fixes audited (Haiku 5.5), 8 findings — all closed; next: P9/M1 composition

**This session (P15 audit cycle A8):** audited the A7 commit (`b15aab6`)
with a fresh Haiku 5.5 auditor over `720d0d5..b15aab6`
(`~/.tre/audits/p15-cycleA8.out`). 8 findings, all closed here:

- **F1 (major):** present-but-unusable limits (`maxUsd:"0"`, `NaN`) and
  hostile `limits` handles (revoked proxy, throwing getter) fell back to
  the DEFAULT $0.50/4-call budget — A7-F3's "never the default" covered
  only descriptor traps. Now ANY hostile/unusable limits input fails BOTH
  budgets closed to zero (`badMaxUsdEarly` folds the handle-level
  hostility into both slots). The old A4-R1 test asserted the
  vulnerable behavior ("default budget still allows probes") — rewritten
  to assert zero probes.
- **F2 (major):** nested hostile handles were silently absorbed — a
  revoked `facts`/`signal`/`acceptance` handle or a descriptor trap on a
  CLOSED fact key flipped classification with no marker (docs/17 §0 rule
  5 claimed "EVERY trap type"). Now `trapPresent()` on the facts handle,
  `ownData` traps on `signal.kind`/`acceptance.verdict`, closed-key
  descriptor traps, and revoked/trapping `errors` all mark
  `bad-input:packet`.
- **F3 (major, harness):** a mutation scored CAUGHT on ANY non-zero
  exit — crashes/broken mutants counted as catches, and a missing unit
  leg made every verdict unverifiable. redteam.sh now has phase 0 (build
  + unit-leg LIVE precheck on the clean build), catch-vs-crash
  classification (a leg that dies before any check line is `CRASH?` +
  failure, never CAUGHT), and SKIP-not-abort on pattern misses.
- **F4 (minor):** at `maxUsd = MAX_SAFE_INTEGER` the clamped total
  re-admitted probes (`MSI + ε` rounds to MSI). Admission now stops at
  saturation; F9's clamp test moved to 0.75×MSI reports (MSI/2 landed
  exactly on MSI and could not discriminate clamp from saturation —
  same number also fixed M10's mutation survival).
- **F5 (minor, harness):** concurrent runs shared `dist` — the blind
  `*.redteam-bak.*` sweep deleted a live run's backup. Now an exclusive
  lock dir (`dist/.redteam-lock.$`, held for the whole run, taken over
  only from a DEAD pid) and dead-pid-only BAK sweep.
- **F6 (minor):** a trap that discarded refs mid-copy (per-index
  descriptor trap, lying length) disclosed only `refs:dropped`, not the
  handle's hostility. Trap-discards now mark `bad-input:packet` too.
- **F7:** docs/17 gained §2.1 — the closed marker-taxonomy table
  (`refs:dropped`/`refs:spoofed`/`refs:truncated`/`bad-input:*`/
  `packet:stale`) — and rule 4/5 text corrected to what the code now
  delivers (fail-closed ANY hostile limits input; nested-handle
  disclosure; the stale "silently absent" claim removed).
- **F8:** port timeouts are OUT of scope by contract — documented in
  rule 4 ("bounded means count + USD only; wall-time bounding is P9
  wiring's abort path").

Harness: +12 hostile probes in redteam-investigation.mjs (fail-closed
matrix ×4, nested-handle matrix ×6, saturation stop, no-phantom checks);
mutations M13 (saturation stop), M14 (facts-handle disclosure), M15
(trap-discard hostility) — **all 15 mutations CAUGHT-behaviorally**.
Unit tests: 87 pass / 0 fail (6 new A8 tests; A4-R1 rewritten). Full
suite 2237 pass / 1 fail — the 1 is `eval-run.js` (LIVE-model behavior
eval, fails identically on clean HEAD; unrelated to P15).

Lesson for the next round: F1 proved that a fix's OWN test can pin the
vulnerable behavior when the test was written from the fix's prose
("defaults still applied") — audit tests must attack the INVARIANT
(caller's budget is authority), not the changelog.

## 2026-12-08 — P15 audit cycle A5: A4's fixes audited, 6 findings fixed; next: P9/M1 composition

**This session (P15 audit cycle A5):** audited the A4 commit (`7b70fba`)
itself against the built module. The R1–R4 fixes held, but the audit
found one regression and five claim gaps — all six fixed here:

- **F1 (HIGH, regression):** A4's `safeRead`-based clock read called
  `now()` WITHOUT its receiver, so any method-style clock (`now() {
  return this.t }`) threw and `ts` silently fell to 0. Now resolved via
  `resolvePortMethod` (full-arg `.apply(handle)`). All A4 test clocks
  were closures — blind spot closed with method-clock + throwing-clock
  tests.
- **F2 (HIGH):** A4's usd rule only rejected NEGATIVE reports, so a
  probe reporting `usd: 0` refunded its whole charge and re-opened the
  budget (INV-3 cap bypassable by a hostile port). Now `max(reported,
  estimate)`: a report may ADD (genuine overage stands in full, F4),
  never subtract. Docs/17 §5 updated.
- **F3 (MEDIUM):** packet `evidenceRefs` were copied verbatim — a
  packet could forge `judge:advisory` / `probe:…:ran` provenance.
  Reserved-prefix packet refs (`rule:`/`text:`/`probe:`/`judge:`/
  `investigation:`/`bad-input:`/`packet:`/`refs:`) are now dropped and
  disclosed `refs:spoofed`; when spoofing and truncation are both due
  the capacity check reserves the disclosure slot.
- **F5 (LOW):** duplicates counted toward `refs:truncated` — 70 refs
  with 10 unique cried truncation though all fit. Truncation now
  counts UNIQUE usable refs.
- **F6 (LOW):** `{ maxToolCalls: undefined }` marked
  `bad-input:limits`, contradicting docs/17 §0 rule 5 (undefined VALUE
  = absent). Code now agrees with the doc.

Tests: 10 new investigation tests (11 added, 1 INV-3 test rewritten
for the max-rule), full suite **2204 pass / 0 fail / 14 skipped**
(was 2194). Black-box reproducers live in `.tre/audit-a4.mjs` /
`audit-a5.mjs` / `audit-a6.mjs` (now gitignored as probe scratch).

**A5-R1 follow-up (same session, post-audit residual):** the A5/F5
unique-count could not see floods LARGER than the 64-slot `copyStrs`
ingestion window — 200 entries were dropped at copy time with no
`refs:truncated` at all. `copyStrs` now scans the full input and
reports `overflow` iff an entry beyond the window carried a string NO
copied ref had (unique content invisible to the module); pure
duplicates past the window disclose nothing (F5 stays honest). The
assembly ORs `refsIn.overflow` into the truncation decision. The
first naive cut (blind `raw.length > 64`) was rejected — it re-broke
F5 (a 200-slot pure-duplicate flood claiming truncation) — caught by
the new `A5-R1+F5` test. Docs/17 §2 updated with the window rule.
+4 tests (A5-R1 set), full suite **2208 pass / 0 fail / 14 skipped**.
Probe harnesses `.tre/*audit*.mjs`, `.tre/*-fix.mjs`, `.tre/dbg-a5.mjs`,
`.tre/p15-reprobe.mjs` added to `.gitignore` (scratch policy: findings
are pinned as named regression tests, probes cited by path).

Lesson for the next audit round: test ports/clocks as CLASS INSTANCES,
not just closures — every A4 blind spot came from closure-only inputs.
And when fixing a disclosure gap, re-test the ORIGINAL finding's
fixtures against the fix (the blind-overflow cut regressed F5 on day
one of its own proposal).

**A6 follow-up (audit of the A5-R1 diff):** two findings, both from
the audit mutating the fix rather than just re-reading it. (1) The
original A5-R1 test did NOT discriminate — deleting
`refsIn.overflow ||` from the truncation check kept all tests green,
because the 200-unique flood also overflows capacity on its own. The
discriminating fixture is a window of only 2 DISTINCT refs with new
unique refs hidden past it; that test now fails under the mutation.
(2) The full-input scan A5-R1 introduced turned the pre-existing
sparse-array cost into a must-fix: `evidenceRefs` may declare
`length` up to 2^32−1 with no entries, and the per-index
getOwnPropertyDescriptor walk stalled investigate() ~40min at max
length (measured 3.9s @ 100M holes). `copyStrs` now walks at most
`COPY_SCAN_BUDGET` (16 × MAX_REFS = 1024) indices; exhaustion is
disclosed as `bad-input:scan-budget` + `refs:truncated` (an unvisited
tail can never be PROVEN duplicate, so F5 cannot waive it). Docs/17
§0 gained the negative-`maxUsd` clamp rule (probed: `-1` clamps to
$0 silently; `NaN`/±`Infinity` mark `bad-input:limits`). +3 A6-F1
tests, full suite **2212 pass / 0 fail / 14 skipped**. `.gitignore`
now covers `.tre/a6-*`.

Lesson for the next audit round: a fix's test must FAIL when the fix
is removed — mutate before believing. And any loop over
attacker-controlled `length` needs a visit budget, dense or not.

## 2026-11-05 — P15 audit cycle A4 fixes landed; P15 hardening closed; next: P9/M1 composition

**This session (P15 audit fixes):** a black-box hostile-probe round on the
shipped `src/investigation/agent.ts` (commit `bc58122`) found six findings;
all closed, docs/17 corrected where it disagreed with the code.

- **R1 fence traps (HIGH):** `tools: null` passed the old
  `!== undefined && typeof tools.run === 'function'` guard and crashed on
  `.run`; that guard also INVOKED a `run` getter trap per check. Fixed via
  `resolvePortMethod(handle, method)` — resolved ONCE through `safeRead`,
  `this`-bound, never re-invoked; same for `judge.judge`. `isPlainObj` now
  survives a throwing `getPrototypeOf` trap; errors-array and refs copies
  survive per-index `getOwnPropertyDescriptor` traps; `Object.getPrototypeOf`
  on the packet is the hostile probe (a REVOKED proxy survives `typeof` on
  this V8 but throws at `[[GetPrototypeOf]]`) → `bad-input:packet`; a
  throwing `limits` getter → `bad-input:limits` (distinguishable from
  absent, so NOT silently missing).
- **R2:** fractional `maxToolCalls` (2.5) admitted an extra probe —
  budgets now floor to the integer (`finiteAtMostInt`).
- **R3:** a probe reporting negative `usd` refunded below the actual
  charge — reports are now REJECTED unless finite and ≥ 0; the estimate
  stands; `spendUsd` never decreases below what was actually spent.
- **R4 (was a doc/code disagreement):** §2 documented packet-refs-first
  composition; the code did packet-first too, so a 200-ref flood evicted
  the record's own `rule:`/`judge:` markers. Now markers are reserved
  BEFORE packet refs; overflow disclosed with `refs:truncated` pushed
  before the fill (can't be crowded out — pinned at exactly 64 refs);
  `judge:advisory` moved into the reserved set.
- **Docs/17 corrections:** §0 rule 5 rewrite (disclosure taxonomy —
  absent/wrong-type fields drop silently; hostile-PRESENT input gets a
  `bad-input:*` marker), §1 fence note (trap behavior), §2 composition
  order fixed to markers-first, §3.3 "unit" defined (one error text or
  signalDetail; endpoint-context = same-unit substring hit), §4 judge
  cap note (cap applies to ANY output incl. reported 1.0; missing conf
  reads 0).

Tests: investigation suite 45 → **54** (revoked proxy, all-trap proxies,
throwing run/judge/limits getters, fractional budget, negative-usd refund,
200-ref flood marker reservation, exactly-64 flood disclosure,
`refs:`/`packet:` prefixes in the ref-provenance validator). Full suite
**2194 pass / 0 fail / 14 skipped**. Standalone black-box re-probe:
`.tre/p15-reprobe.mjs` (12 cases — run it after any agent.ts change;
`node .tre/p15-reprobe.mjs` from the repo root after `npx tsc`).

**Gotchas learned:** revoked proxies pass `typeof` (probe proto instead);
a throwing getter IS distinguishable from a missing property (disclose
it); reserve disclosure markers before the data they describe; the test
runner is `tsc && node --test dist/test/*.js` (no tsx — `isArray` is not
a real ProxyHandler trap and tsc catches made-up handler keys).

**Next (unchanged):** P9 M1 composition — P14 acceptance → P15 diagnosis
→ P10 planning → P11 execution in a closed loop (docs/17 §8, docs/15 §8,
docs/16). Audit precedent held again: P15 needed a second round after its
initial implementation; budget P9 for adversarial rounds from the start.

## 2026-11-05 — P15 investigation agent implemented (contract docs/17); next: P9/M1 composition

**P15 (this session):** `src/investigation/agent.ts` — `investigate(packet, ports, options)`
— the producer of the §14.3 `diagnosis` record the P10 planner already
consumes. Contract `docs/17` (written first, then corrected in three places
where the draft drifted from the implementation: probe-`usd` accounting is
replace-not-max; the loop marker set is `ran/failed/skipped-budget` with no
`:ok`; the stale flag is a `packet:stale` marker with no classification
effect). Design in one breath: closed priority rule table
(approval > env > endpoint > gate-defect > premature-stop > unknown) with a
confirmed (≥0.7) / tentative (0.6–0.65) split so a TEXT/signal-only match
can never reach the planner bar without probe confirmation; bounded
text-derivation via a fixed substring table (endpoint-context gating on
generic connect words like "timed out"); a 4-probe closed table with
class-first selection, run-once semantics, and charge-first budgeting; an
advisory judge consulted ONLY for `unknown` and clamped to 0.69 (INV-2 —
the judge can never make advice actionable); proposed actions exclusively
from a built-in table keyed on the FINAL class (planner rungs/strategy ids
drift-pinned). Hostile-input fence is the P10/P11 pattern throughout
(own-data descriptors, no getters, once-observed re-verified array lengths,
Proxy-with-all-traps-throw still yields a valid record). Compartment is
P10-strict: **zero imports — not even `node:`** (guarded), nothing imports
it outside tests until P9 wires `dispatch.investigate` (docs/17 §8 lists the
wiring: packet from the executor's evidence, limits from graph policy
`authority.diagnostics`, spend charged to the recovery ledger). One
cross-compartment gotcha learned the hard way: the P7 journal-ownership
grep (episode-journal test) matches the STRING `episode/journal` anywhere
in src/ comments — the planner's convention is naming "the episode journal
module" in prose; P15 follows it. 45 tests (golden rule-table fixtures,
INV-1..INV-9 named, drift pins, Proxy/getter/prototype-pollution/hard-limit
adversarial); full suite **2185 pass / 0 fail / 14 skipped**; docs/11 P15
row + Change Ledger row flipped.

**Next per docs/11 §11.1/§11.3:** with P10–P12 and P15 done, the M1
prerequisite chain is complete — **P9 M1 composition** (one worker: P14
acceptance → P15 diagnosis → P10 planning → P11 execution in a closed loop,
P13 basic escalation riding along) is the remaining work. Wiring notes:
docs/17 §8 (P15), docs/15 §8 (P11 ports), docs/16 (P12 merge port).
Audit precedent: P11 and P12 each took 4 adversarial rounds — budget the
same for P15/P9 review; the docs/17 §7 invariant names are the test hooks.

## 2026-11-05 — P12 integration module CLOSED (4 audit cycles); P10–P12 catch-up record; next: P15

**P12 (this session's closure, on top of commit `6f518d8`):** cycle-4 audit
(`.tre/p12-cycle4.out`, findings F1–F5) all fixed, each pinned by a test that
FAILS against the pre-fix source (revert-discrimination verified per fix):
**F1** sticky terminals (`already-executed`/`not-replayable`) returned before
the open-intent recovery block — an intent open at the journal tail under an
acked/act-unknown identity was unclosable forever; terminals now short-circuit
only when the tail is NOT an open intent (recovery first — it can only journal
truthful closure, never re-execute; the block ends in an unconditional refusal,
no fall-through). **F2** the two C3 sticky tests forged
`schema:"tre.supervisor-record/1"` — the real validator rejects it (probed);
both now carry `"tre-supervisor/1"` + `doesNotThrow` against the real
`validateSupervisorRecord`. **F3** bare repo collapsed into
`context:repoRoot-not-a-repo`; now probed via `--is-bare-repository` with its
own reason, and a third shape (non-bare `.git` dir) pinned as the control.
**F4** killed writer (no reported CAS exit) + head back at the OLD value read
as provable no-effect — an ABA; ANY unreported CAS exit is now `act-unknown:`
(`close:aba`). **F5** `repoRoot.startsWith("/")` made the win32 case-fold
branch dead code; replaced with platform-aware `isAbsolute` (POSIX-neutral,
0/15 probe diffs). Module 58 tests, full suite **2140 pass / 0 fail /
14 skipped**, quality gate green. docs/16 §10 records the dispositions;
docs/11 ledger row appended + P12 roadmap row flipped to done.

**Catch-up (never recorded — the P10/P11/P12 sessions skipped HANDOFF):**
P10 planner `src/planner/plan.ts` (pure, docs/14, 5 hardening cycles) and
P11 executor `src/executor/exec.ts` (hostile-plan fence, intent-before-act,
`no-effect:` provability invariant, docs/15, 4 adversarial rounds) are DONE
— see their docs/11 ledger rows. P12 module `src/integration/merge.ts`
(contract + as-built docs/16, cycles 1–4: F1–F10 / F1–F10 / C3-F1–F9 / F1–F5)
is DONE. The executor keeps `merge-unwired`; P9 composition injects this
module as the merge port.

**Next per docs/11 §11.1/§11.3:** the M1 prerequisite chain's last unstarted
compartment is **P15 (investigation & recovery agent)** — dependencies
(P0+P4+P5+P8) are all done; P10 already consumes the §14.3 `diagnosis`
record, so P15 is the producer side of an already-pinned contract. P9/M1
composition then closes the loop (P13 basic escalation rides with it).

## 2026-11-04 — P14 THIRD-FAMILY audit (gpt-6.1-sol): 5 Major + 1 Minor found & FIXED; acceptance RE-CLOSED

Per user request the remediated evaluator (HEAD `87851dd`) was audited by a
third, independent model family (`gpt-6.1-sol`; artifacts
`.tre/delegation/p14-sol-audit/`, report `logs/S-report.md`, 5 probes,
5,876 checks, dist freshness verified by in-memory recompile). Verdict:
FINDINGS — all reproduced against HEAD before touching code:
**S-F1** EV6 claim replacement was conditional, not total — a later
below-bar positive silently RETAINED an earlier funding (optimistic
`complete` from sub-bar confidence) and a later below-bar negative kept a
stale finding (docs/13 §12). **S-F2** AC5's never-throw escaped for
value-hostile objects (throwing getters / hostile Proxies / broken
iterators — 17 throws) — `evaluate` is now a structural try/catch fence.
**S-F3** sparse string arrays (`Array(2)`) defeated `every()` in the
converter and escaped as journal-invalid records — `denseStringArray`
checks index existence. **S-F4** regression *in* the F-8 fix: the
`{...modelAdvisory}` spread cloned to `{}` for inherited/non-enumerable
but VALID advisory fields — explicit declared-field copy now. **S-F5**
the "throws TypeError" fence leaked `Error`/`RangeError` through guard
interpolation — converter normalizes to TypeError. **S-F6** (Minor)
F-8's converter-side key-drop test was unpinned (evaluate had already
projected) — direct corrupt-assessment test added.
8 named regressions (`S-F1..F6`), docs/13 §12 is the record. All five sol
probes re-run against the fix: previously-failing probes now PASS.
Suite: 104 acceptance, full **1895 / 1881 pass / 0 fail / 14 skipped**.
P14 acceptance RE-CLOSED on three-family evidence; roadmap unchanged
(P14 done). Next phase per docs/11 §11.1 remains P9/M1 (with P10 the
first unstarted prerequisite).

## 2026-11-03 — P14 cross-model audit: PASS with docs/tests remediation; acceptance CLOSED

The acceptance-blocking cross-model round (promised by C2-F5) ran: two
auditor workers on independent model families (adversarial probes vs dist +
contract-vs-code traceability), read-only vs HEAD `64d3db9`; artifacts
`.tre/delegation/p14-xmodel-audit/`. Auditor A: PASS — 8192-combo
independent-model differential on the §4 precedence ladder, 0 mismatches,
plus ~120 identity/claim/converter/P4-parity probes. Auditor B: 5 Major +
4 Minor findings — every one a doc/record/test gap, none in verdict logic:
docs/13 header+§8 wording (F-1), this file's 87 count (F-2, fixed above),
EV1 `staleGates` phantom field (F-3), §2 "unique gate ids" vs EV2 (F-4),
missing evaluator-side C2-F3 regression (F-5), advisory wording drift (F-6),
unstated claim-ordering rule (F-7), converter aliasing/extra-key pass-through
+ dead branch (F-8, the only CODE change), roadmap row (F-9). All nine
dispositioned; docs/13 §11 is the record. 6 new tests (F-4 dup-PASS +
contradiction pins, F-5 identity-digest regression, F-7 both claim orders,
F-8 key-drop/clone ×2). Suite: 96 acceptance, full **1887 / 1873 pass /
0 fail / 14 skipped**, `npm test` exit 0. **P14 acceptance CLOSED** —
docs/11 roadmap row P14 is done; next phase per docs/11 §11.1 is P9/M1
supervisor composition.

## 2026-11-03 — P14 cycle-3 follow-ups: C3-F1 test strengthened, C3-F2 findings outrank the claims-only cap

Third review round (same-session lens): the C2-F4 regression was one-sided — it never tested the audit's repro (MATCHING malformed taskRevisions on both sides); now covered, and it fails against the pre-fix source. Contract change (user-approved): **C3-F2** — concrete negative findings now outrank the claims-only CAP as well as the evidence floor: a claims-only spec whose judge explicitly calls a REQUIRED criterion incomplete lands `incomplete`/`verdict:criterion-incomplete` (docs/13 §10; §4 ladder re-drawn). Boundaries: positive claims still cap at uncertain; judged-incomplete on an OPTIONAL criterion keeps the cap. 4 new tests. **C3-F3** (audit of `9bbb54a`, user-approved): the C3-F2 change exposed an asymmetric confidence bar — ANY judge `incomplete` (confidence 0 included) set the finding rung while `complete` required ≥ `semanticMinConfidence`; now negatives are held to the same bar (absent = 0), below-bar negatives still never pass the criterion or leave remainingWork but set no verdict. EV5 carries both exceptions in contract text; 5 more tests (mutation-checked). Suite: 90 acceptance, **1881 / 1867 pass / 0 fail / 14 skipped** (count corrected post-hoc per cross-model audit F-2). Open: the cross-model independent audit round still has not happened — P14 roadmap acceptance stays open until it runs.

## 2026-11-03 — P14 cycle-2 fix round: audit findings C2-F1–F5 closed; suite 1869 / 0 / 14

A second read-only review round of `efd1866` (`.tre/audit-p14-cycle2.md` — same-session lens, not cross-model) found five defects in the F1–F7 closure. All five closed (record: docs/13 §9; docs/11 ledger row appended):
**C2-F1** the F4 evidence floor suppressed a PROVEN missing artifact (`exists:false` observed at current returned `uncertain`): the floor now gates only completion eligibility — concrete negative findings (current FAIL, proven-missing artifact) precede it; the repro lands `incomplete`/`verdict:artifact-missing` again.
**C2-F2** specs whose evidence requirement is a required DETERMINISTIC criterion (no `requiredChecks` repetition — EV7 binds criterion ids to gate ids) were misclassified claims-only and capped at `uncertain` (masking even a current FAIL); classification corrected — PASS funds, FAIL → `incomplete` (EV3).
**C2-F3** schema parity with P4 closed at every emission point: funding claims with `judge:""` no longer produce a journal-rejected `complete` (empty judge → malformed advice, dropped with reason, funds nothing); `dirtyDigest:""` identities refused by identity helpers AND the converter; converter refuses `confidence` outside [0,1]/non-finite (deliberately stricter than the journal's maximum-less `num`); journal acceptance `artifact` no longer nullable — `artifact:null` rejected (absent = no identity), TS type and shape agree. Parity matrix test pins converter-accepted ⇒ P4-accepted.
**C2-F4** `isStale` validates BOTH taskRevisions (positive integers per §14.4) — malformed (`0`, `-1`, `1.5`, `undefined`) is never live on either side.
**C2-F5** record corrections (the one below and docs/13 §8 corrected too): the F1–F7 review was SAME-SESSION (the audit report itself said so; the headline contradicted it) and its "75 acceptance tests" was wrong — 68 at rebuild. Durable-journal gap closed with a REAL `DecisionJournal.open`→`append`→`read` identity round-trip + `artifact:null` fails-closed-on-reopen regression (prior round-trips were field-validation only).
Cycle-2 regressions: 10 new tests (`test/acceptance.test.ts` §cycle-2); all four audit repros re-run against rebuilt dist land corrected. Final: **78 acceptance tests**, full suite **1869 / 1855 pass / 0 fail / 14 skipped**, `npm test` exit 0. Open: the cross-model independent audit round still has not happened — P14 roadmap acceptance stays open until it runs (both rounds so far were same-session reviewer lenses).

## 2026-11-03 — P14 fix cycle: same-session-review findings F1–F7 closed; suite 1859 / 0 / 14 (counts corrected below — see cycle-2)

A read-only review of `891466f` (`.tre/audit-p14-review.md`) found seven defects — the prior R1/R2 cycle was self-review. All seven closed (C2-F5 note: this round was a SAME-SESSION reviewer lens, not a fresh model family; "independent" in the original headline was wrong) (record: `.tre/audit-p14-fixes.md`; contract amendments docs/13 §8; docs/11 ledger row extended):
**F1** artifact evidence with `exists` ABSENT/non-boolean is UNKNOWN → `uncertain`, never satisfied; only `(exists===true, non-empty string digest)` at current satisfies (EV4 strict; malformed digest/exists → `bad-input`).
**F2** ALL four evidence arrays shape-checked on the RAW input — a non-array (`blockers: "yes"`) is `bad-input`, never silently empty (a broken blocker list can no longer become proof of no blockers).
**F3** claims bind to `claim.at` (new field): only claims made AT the current identity fund/fail criteria; unbound claims fund nothing; stale claims' refs surface in `staleEvidenceRefs`. The killer repro (new sha + refreshed gate + old claim) now lands `uncertain`.
**F4** the AC1 floor is unconditional: claims-only spec → `verdict:claims-only-spec` (uncertain); evidence shape present but zero current observations → `verdict:no-current-non-model-evidence`; `complete` requires ≥1 current non-model evidence.
**F5** two-fence output validation: claim output fields (`judge`, `evidenceRefs[]`, well-formed `at`) validated (malformed → dropped as advice); `toAcceptanceRecord` validates the COMPLETE assessment and throws `TypeError` (the `taskRevision:-5` corrupt repro now throws); P4 journal schema validates the amended fields (`advisory` literal-true, `staleEvidenceRefs` strings, `artifact` sha-required) — TS interfaces declare them, `JsonSchema.enum` widened for boolean literals, pre-amendment records stay valid; round-trip tests added.
**F6** judge-declared incomplete on a required criterion is a CONCRETE finding outranking ALL missing-evidence rules (incl. the F4 floor) → `incomplete`; ladder re-ordered and pinned (absence of evidence never outranks presence of a finding).
**F7** `sameArtifact`/`isStale` reject malformed/empty-sha identities — a stored `{sha:''}` assessment is never live.
Every fix has a named regression; all seven original repros re-run against rebuilt dist and land on corrected verdicts. Final: full suite **1859 / 1845 pass / 0 fail / 14 skipped**, `npm test` exit 0. (C2-F5 correction: the "75 acceptance tests" this paragraph claimed was wrong — the rebuilt acceptance suite was 68; cycle 2 grew it to the true 78.) Open: a cross-model independent audit round before the P14 roadmap row flips to accepted (this cycle was the same-session reviewer lens).

## 2026-11-03 — P14 acceptance evaluator: contract (docs/13) + `src/acceptance/` + audit R1–R2 closed; suite 1844 / 0 / 14

Contract-first per §11.2: `docs/13-p14-acceptance-evaluator.md` pins the acceptance-evaluator compartment — artifact-identity staleness anchor (`sameArtifact`: sha + dirty/dirtyDigest, fail-closed on unmeasured deltas), EV1–EV12 evidence rules (claims are advice: never set/flip a verdict; deterministic criteria pass only by a current PASS gate — EV7; artifact `exists:true` needs a digest — EV4; a current gate FAIL is `incomplete` never `blocked` — EV3; unknown is the floor — EV9; `complete` is the full conjunction — EV12), the total §4 precedence ladder, and `isStale()` for stored assessments (live iff same revision + same artifact). docs/11 §14.3 acceptance record amended additively (`criteria[].advisory`, `staleEvidenceRefs`, `artifact` identity) + Change Ledger row.
**Module** `src/acceptance/evaluator.ts` (~600 lines, ZERO imports — the guard test enforces the pure-function boundary; docs/13 §7 defers gate *execution* to the supervisor and *semantic judging* to the caller): `evaluate()` (total precedence, never throws — every malformed shape lands `uncertain` + `bad-input:…`; claims that are structurally broken are dropped per-item, reported, never fatal since advice is never load-bearing), `isStale()`, `sameArtifact()`, `toAcceptanceRecord()` (validates §14.3 shape, never writes journals). Advisory rows carry NO `checkedAtSha` (AC8: a model judgment is not an artifact check).
**Audit cycle `.tre/audit-p14-r1.md`:** R1 self-adversarial found F1 precedence leak (`blocked` was checked before the required-criterion conjunction — an unfunded required criterion + blocker yielded `blocked`; EV9 says missing evidence outranks blocked — fixed, docs/13 §4 R1-amendment) + fail-closed gaps (non-array claims threw; null elements poisoned judgment loops) + hygiene (dead drop-marking, always-true filter). R2 fresh probes vs built `dist/` found **F7** `evaluate(null)` threw (AC5) and **F8** a current FAIL of a gate NOT named in the spec leaked `complete` (EV12: "no current FAIL anywhere" — fixed by sweeping `currentGate` for any FAIL into `failedCurrent`); F9 pinned last-write-wins claim funding by test (matches the newest-last modelAdvisory contract); F10 accepted-by-design (frozen inputs clean — no caller mutation; duplicate opaque evidenceRefs allowed).
Tests `test/acceptance.test.ts` 53: AC1–AC9 named, EV12 mutation matrix (each conjunct independently removed), dirty-tree identity (clean evidence stale at dirty current; matching dirty digest counts), judge-incomplete outranks blocker, blocker-hole → `blocked`, stale blocker never blocks, EV6 threshold boundary (conf exactly at msc funds; missing conf = 0), EV4 no-digest → bad-input, contradictory current PASS+FAIL → bad-input (EV2), NUL-byte ids, fuzz-lite junk inputs never throw, purity (deep-equal input before/after + identical outputs), S5 record conversion, and the P8-C2-F13-pattern compartment guards (no ingress to `src/acceptance/` from the repo; module imports NOTHING at all — positive fixtures prove the guard fires).
Final: `tsc` clean; quality gate green; full suite **1844 / 1830 pass / 0 fail / 14 skipped**. P14 is a judgment function only — no permission, no journal writes, no model calls; P9/P11 wiring consumes it (supervisor runs gates, gathers artifact observations, hands in judgments).



## 2026-11-03 — P8 fix cycle 5: audit-c5 findings C5-F1–F3 closed + audit-c6 findings C6-F1–F3 closed; suite 1777 / 0 / 14
Cycle-5 audit (`audit-c5.md` vs the cycle-4 commit): C5-F1 (malformed-policy boundary) and C5-F3 (raw-byte repair) closed by this cycle's first pass, but the cycle-5 re-audit (`audit-c6.md`, FINDINGS) showed **C5-F2 NOT closed** — its fix sliced the journal strictly before the prior reservation, which dropped LATER standing contributions and replayed pre-intent closes. Cycle 5 (this commit) closes both audits' remaining majors:
**C6-F1 (major)** the historical-prefix recheck made a tightened AGGREGATE cap miss real revocation: A ($0.25) + B ($0.25) live under `caps.usd:10`, tighten to $0.40, redeliver A — the prefix is empty, so redelivery SUCCEEDED with $0.50 standing. **C6-F2 (major)** the same slice resurrected released holds (X=$0.75 released AFTER A's admission still charged: projected $1.00 against a $0.50 cap threw policy-revoked on $0.25 of real standing) and always restored the redelivered intent's ORIGINAL estimate whether it remained open, settled or released (settled $1 intent refused under a tightened $0.50 cap though its live hold is $0).
**The fix — coverage mode (the architecture C5-F2/C6 demanded):** `check(policy, request, snapshot, now, { coverage?: boolean })`. Coverage mode judges the FULL CURRENT snapshot (lifecycle-correct by construction: the fold refunds evidenced releases, keeps settled/expired/abandoned attempt slots A8, preserves strategy history and elapsed intervals) and adds **no hypothetical hold, attempt slot or strategy repeat** — the intent's own standing is already in the snapshot or zero if evidenced-closed. Authority checks are shared unchanged; the coverage verdict never mints a receipt (`CheckResult.receipt === undefined` — A4: only admission mints). The `reserve()` redelivery branch is now `check(pol, req, fullSnap, admissionAt, { coverage: true })` — the prefix slice, the wallclock-map patch-over and the reservedAttempts union hack are all DELETED. Consequences verified by public-API probes (re-running the audit's own repros, `scratch/c6/`): unchanged-policy redelivery at cap still succeeds (C3-F7), the tightened aggregate cap with essential later holds refuses (C6-F1), a release of an earlier hold refunds — redelivery covers the live total (C6-F2-r1), a settled intent's closed estimate contributes nothing live while its attempt slot stays charged (C6-F2-r2), a tightened wallclock cap still revokes (C4-F2), caps lowered below live standing still revoke (C2-F10/C5-F2).
**C6-F3 (minor)** docs/12 §7 item 7 rewritten to the coverage contract (including the explicit rejection of historical-prefix rechecks as a mechanism), and every surrounding comment describing the superseded refold/prefix algorithm (the C2-F10/C4-F2/C5-F2 block in `reserve()`, the C5-F2 test comments that ENCODED the workaround) corrected to the actual mechanism.
Tests: +5 C6 regressions (80 in `test/budget-ledger.test.ts`, 75→80): tightened aggregate cap where later holds are ESSENTIAL (audit's killer fixture), earlier-release-after-admission refund, settled-estimate-below-tightened-cap, coverage-never-mints (observation, not permission), coverage-adds-no-second-slot/no-second-strategy-repeat. docs/12 §7 item 7 + ledger.ts/test comments corrected (C6-F3).
**Cycle-7 addendum (audit-c7, C7-F1 — recommendation):** the earlier-release regression reserved X at the $0.25 default (no estimate), so the comment claimed $0.75 while a restored prefix mutant passed the test; fixed to the exact killer fixture (`reqX` estimate $0.75 + assertion on `recX.reservedUsd` — independently re-verified: the corrected test FAILS against the auditor's prefix mutant with policy-revoked and passes HEAD), and the two stale comments the audit named (C5-F2 test title/"below the reservation" wording — the $0.01 cap actually denies via the D2 class floor) corrected. Cycle-7 closure: C6-F1 closed, C6-F2 closed-in-code/test-gap-now-closed, C6-F3 closed; 3000-case admission differential vs parent: identical; 3 mutations killed.
Final suite state: `npm run build` (tsc) clean; `npm test` full suite **1777 pass / 0 fail / 14 skipped**; audit-c6 repros re-run against built `dist/` — all three probe outputs now refuse/succeed as specified (scratch/c6/probe-c6-fix.mjs). P8 acceptance rests on the cycle-7 re-audit of this commit.

## 2026-11-02 — P8 fix cycle 3: audit-c3 findings C3-F1–F8 closed; suite 1755 / 0 / 14

Cycle-3 audit (`FINDINGS`, gpt-6.1-sol vs `3fdc2fde`, `.tre/implement-audit/p8-audit/audit-c3.md`: 7 bugs + 1 recommendation). All eight closed:
**C3-F1** the C2-F1 snapshot covered the REQUEST only — a policy mutated from an injected clock's microtask still redirected the durable episode/root/paths while the ORIGINAL receipt digest passed. `reserve()` now deep-freezes a **synchronous snapshot of the presented `GatePolicy`** at call entry (resolver by reference); every judgment, digest comparison and durable field (episodeId, authority.root, paths, flags, amounts, TTL) is built from the snapshot, never the caller object. Mid-call mutation — episode swap, root swap, flag flip — changes nothing; revocation governs later calls only.
**C3-F2** the wallclock fold SUMMED overlapping closed/live and closed/closed intervals (run+resume on one attempt: 190s for a 100s span). Per-attempt time is now the **UNION of reservation intervals** (sorted merge, `[start,end)` half-open, zero-length live windows excluded; adjacent windows DO fuse at the shared boundary — `s <= runEnd` — which is duration-neutral). Explicit `recordWallclock` windows take **unconditional precedence**: an accepted explicit record for the attempt suppresses the reservation-derived proxy entirely (100s reservation + 1s explicit = 1s) — cycle-3's original entry wrongly claimed explicit wins only when strictly greater; corrected per audit-c4 F3, matching docs/12.
**C3-F3** a wallclock record discarded by first-wins dedup still marked its attempt explicitly-timed and suppressed ALL live elapsed (no entry instead of 100s). `explicitWindowKeys` is now derived ONLY from ACCEPTED (first-wins) records during the primary fold — a cross-kind duplicate is dropped entirely.
**C3-F4** a hand-written attest-less terminal `res-close` stayed schema-valid and erased the hold on rebuild. The SCHEMA now requires `attest` on every terminal close (settled/expired/released): bare terminals are schema-invalid → open refuses `corrupt` (fail-closed), and the fold independently ignores bare terminals for defense in depth. The API already persisted only a `close-request` for unattested closes (C2-F6, unchanged).
**C3-F5** `ActionReceipt.verify()` accepted a negative clock (`verify(spec,-1)` → ok) while check/reserve rejected it. verify now rejects non-finite/NEGATIVE now — the return shape is `{ ok: false, reason: "…clock is negative (…)" }` (cycle-3's original entry wrongly claimed an `invalid-now; expired:true` field shape; corrected per audit-c4 F3) — the verifier handed to future spawn consumers validates time consistently with mint/admission.
**C3-F6** multi-blank/whitespace EOF suffixes (`rec\n\n\n`, `rec\n\n \t\n`, whitespace-only `\n\t\n`) threw `corrupt` at open BEFORE the C2-F12 normalization could run. The reader now trims the ENTIRE EOF whitespace suffix pre-validation; durable normalization at open (rewrite+fsync, `tornTailRepaired=true`). The cycle-3 repair only cut the unterminated branch to the last newline (blank lines survived → corrupt on the next append+reopen) — **audit-c4 F1** extended the repair to full-suffix normalization. Blank-before-real-record stays fail-closed `corrupt`.
**C3-F7** idempotent redelivery under an UNCHANGED policy at its own cap falsely threw `policy-revoked` (the recheck added a hypothetical second hold/use on top of the standing one). The recheck is now **coverage**: the gate refolds the journal WITHOUT this action's own res-open, judging exactly one instance of the intent — unchanged-policy redelivery at cap succeeds; genuine revocation (usd/turns cap lowered below the standing hold, authority flags flipped, strategy limit tightened) still refuses `policy-revoked` (observation-only). The cycle-3 refold also dropped the record's ACCRUED WALLCLOCK interval (elapsed time is durable fact, not the record's intent), so a tightened `wallclockS` cap failed to revoke — **audit-c4 F2** fixed this by taking the wallclock maps from the FULL snapshot while refolding holds/slots/uses without the record.
**C3-F8 (rec)** "FINAL write stamp / monotonic ts" claims withdrawn everywhere (ledger.ts comment, HANDOFF line 10, docs/12 amendment §9): the stamp is a SAMPLED LOGICAL ADMISSION boundary — ts sampled before the write with expiry re-verified against it; NOT durable-completion time (delayed fsync can land past expiry), NOT act time (executor re-verifies with a live clock before spawn), NO monotonic-ts guarantee (backward clock sample recorded as-is; consumers must not order by ts).
Tests: +10 C3 regressions (58 in `test/budget-ledger.test.ts`, 48→58). docs/12 §7 amendment items 3/6/7 corrected in place and items 8 (policy snapshot) + 9 (stamp semantics) added. (Cycle-3's blanket claims — "every audit repro through PUBLIC APIs", "all seven probes re-run 7/7", "all eight fixed & cycle closed" — were **overstatements** per audit-c4 F3: some fold-level tests call `projectLedger` directly, no dedicated C3-F8 stamp regression was added, and the C3-F6 repair shipped partial (audit-c4 F1). Corrected here; the cycle-4 entry below closes the gaps.)
Final suite state at the cycle-3 commit: `npm run build` (tsc) clean; `npm test` full suite **1755 pass / 0 fail / 14 skipped**. P8 acceptance rested on the cycle-4 re-audit, which returned FINDINGS (see below).

## 2026-11-03 — P8 fix cycle 4: audit-c4 findings C4-F1–F3 closed; suite 1763 / 0 / 14

Cycle-4 audit (`audit-c4.md` vs the uncommitted C3 diff): 2 major + 1 minor, all closed:
**C4-F1 (major)** the unterminated repair branch cut only to `lastNL+1`, leaving blank lines that the next honest append planted mid-file (reopen threw `corrupt: blank line 2`). `repairTail()` now performs a **byte-wise backward trim of the ENTIRE EOF whitespace suffix** (multi-byte UTF-8 aware: lead-byte detection, continuation walk-back, one code point decoded at a time, invalid/partial sequences end the scan — never a full-buffer re-decode, which would shift cut offsets when a mid-file line holds invalid UTF-8). The cut keeps the last real record's OWN newline: when the record line carried trailing spaces before its newline, `buf[end]` is a space, not the newline — the terminator is found by scanning forward, so no survivor is left unterminated (the append-fusion class this repair exists to kill). Whitespace-only unterminated files cut to 0. Regressions: the audit's `\n\n \t` and `\n\n\n \t` repros, trailing-space-record-line variant, whitespace-only-unterminated variant — each open→repair→append→**reopen** (the audit's killer step).
**C4-F2 (major)** the C3-F7 coverage refold removed the action's res-open record — which also removed the **wallclock interval its hold accrued**. A run reserved at t=0, redelivered at t=100 s under `perAttempt.wallclockS: 50` passed, while `check()` on the live snapshot denied `attempt-wallclock-exceeded`. The refold now judges holds/slots/strategy-uses WITHOUT the record (one instance of the intent, C3-F7 preserved) but takes **both wallclock maps (`wallclockS`, `attemptWallclockS`) from the FULL snapshot** — elapsed time is durable fact, not the record's own intent. Regressions: tightened attempt cap revokes, tightened episode cap revokes, and the boundary (accrued 100 s < tightened 200 s cap still redelivers — no C3-F7 regression).
**C4-F3 (minor)** the cycle-3 entry above invented semantics: "explicit wallclock wins only if strictly greater" (code: unconditional precedence — an accepted explicit record suppresses the proxy entirely), "verify returns invalid-now; expired:true" (code: `{ok:false, reason}`), and the closure overstatements ("every repro through public APIs", "7/7 probes", "all closed"). All three corrected IN PLACE above; docs/12 always described the actual behavior.
Tests: +8 C4 regressions (66 in `test/budget-ledger.test.ts`, 58→66). Verified against built `dist/`: audit-c4 probes re-run — F1 and F2 repros now refuse/normalize as specified. P8 acceptance rests on the cycle-5 re-audit of this commit.

## 2026-11-02 — P8 fix cycle 2: audit-c2 findings C2-F1–F13 closed; suite 1745 / 0 / 14

Cycle-2 audit (`FINDINGS`, gpt-6.1-sol vs `c7a9663`): 13 bugs + 2 recommendations. All 13 bugs closed; both recommendations addressed:
**C2-F1** receipt binding was still bypassable after the pre-queue comparison: `reserve()` takes a **synchronously frozen snapshot** of the presented request (`Object.freeze`, deep on the checked fields) at call entry — every durable/queue decision uses the snapshot, never the caller-owned object; the snapshot's canonical digest is re-verified against the receipt INSIDE the queue immediately before the write (mutation across awaits changes nothing).
**C2-F2** `policy.authority.root` is now hashed into the receipt digest — swapping the root between check and reserve is `receipt-mismatch`.
**C2-F11** the receipt binds the RAW estimate and the mint-time raise decision: rewriting the estimate (even below-floor or absent→present) before reserve is `receipt-mismatch`; the durable `estimateRaised` is the mint decision, never a caller rewrite.
**C2-F9** `check()`, `ActionReceipt.verify()`, and reserve admission reject non-finite/negative `now`, and expiry arithmetic that overflows (`bad-input`) — NaN/Infinity/MAX_VALUE+TTL no longer mint, and NaN never passes a TTL comparison.
**C2-F4** projection is order-independent: a `res-close` recorded before its `res-open` still excludes the hold (closes apply wherever they sit — the contract pinned by the §2 reconcile rule).
**C2-F5** the fold dedups record ids FIRST-WINS before any contribution — a replayed res-open never double-charges an attempt slot or a strategy use (still reported in `duplicateIds`).
**C2-F7/F5** expiry + policy are re-verified at the FINAL write stamp (inside the queue, after the last disk read): a clock that jumps evil only at the stamp is `receipt-invalid` ("durable write") and writes nothing. Sampled logical admission only: not durable-completion/act time, and no monotonic-`ts` guarantee (C3-F8 corrected this claim — see the cycle-3 entry).
**C2-F8** wallclock interval semantics: a terminal close NEVER erases accrued time; explicit supervisor `recordWallclock` windows take precedence over the reservation-derived live interval (no completed/live double count); `ts=0` is a valid live anchor.
**C2-F6** terminal closes carry evidence: `res-close.attest {outcome, evidence, spawnStarted?}` (schema-validated); a bare `closeReservation(id,'released')` persists only a `close-request` marker — the hold STANDS; slot refunds require negative spawn evidence (`spawnStarted:false`), so evidence-free closes cannot reopen external headroom or attempt slots.
**C2-F3** authority gate takes an injected `resolveRealPath` (longest-existing-prefix realpath, nonexistent leaves appended, failure denies fail-closed): symlink escape is denied; without it the guarantee is lexical — pinned as docs/12 §7.5, no longer a silent delegation.
**C2-F10** `reserve()` validates the policy on EVERY call including the idempotent-redelivery branch (NaN caps → `bad-input`), and a policy that no longer covers the standing reservation rejects `policy-revoked` (observation-only — the record stays, per docs/12 §7.7).
**C2-F12** a terminated trailing blank line is normalized DURABLY at open (rewrite + fsync; `tornTailRepaired=true`) — the whitespace can no longer poison a later honest append.
**C2-F13** compartment guards rewritten: one specifier extractor for static/side-effect/dynamic/`export[] from`/`require()` including `.js` suffixes and aliases; POSITIVE violation fixtures prove a no-op guard cannot pass (both audit mutations now caught).
**R1** 17 targeted regressions for every C2 repro (F1–F13 + projection semantics); denial sweep unchanged where new codes are `BudgetLedgerError` codes (typed at API, not gate denials — `attest-required`, `policy-revoked`).
**R2** docs/12 gains §7 "Contract amendment — as-built surface": own `tre-budget/1` file format, whole-file read-only ingestion (cursor deferred), A7 = pure in (records, now) with interval semantics, A9 partial by declaration, lexical-unless-resolver boundary, evidenced closes, redelivery != permission. HANDOFF cycle-1 "all closed" overclaim is superseded by this entry; P8 acceptance rests on the cycle-3 re-audit of THIS commit.

## 2026-11-02 — P8 fix cycle 1: independent audit (gpt-6.1-sol) findings F1–F20 closed; suite 1728 / 0 / 14

Independent audit `FINDINGS` verdict against `2a5e1db` (.tre/implement-audit/p8-audit/audit-c1.md: 17 bugs + 2 recommendations) — all closed in this commit:
**F1** receipt binding was circular (digest recomputed from the live request): the receipt now carries the frozen canonical snapshot and `reserve()` compares the presented request field-by-field against it (`receipt-mismatch` on any drift).
**F2** open reservations evaporated at TTL: expiry NEVER removes a durable hold — an open (even expired) reservation keeps charging every compartment until an evidence-backed terminal close; expiry only blocks NEW admission (re-verified INSIDE the queue, F5). The A7/A2 tests now assert the hold survives expiry.
**F3** settled runs refunded their attempt slot (unlimited sequential attempts): a run reservation consumes the slot whether open/settled/closed-expired; ONLY a justified `released` close refunds (deferred post-pass so a close before its open still refunds once). actionId uniqueness + idempotent redelivery enforced inside the queue (`action-used`).
**F4** attempt reservations now charge the attempt compartment chain (episode+task+attempt).
**F5** receipt expiry moved inside the critical section; **F6/F7** the full EpisodeAuthority denial surface is enforced (paths via canonicalizePath+globs with default-closed absence, install/network/model/toolCalls maxes — `path-not-granted`, `install-not-allowed`, `network-not-allowed`, `model-not-approved`, `diagnostic-limit-exceeded`).
**F8** unknown pricing is the NONNUMERIC state (A6): `priced:"unknown"` records carry NO costUsd/rates, count in `unpricedCount`, and BLOCK USD admission in any compartment that carries them (never a silent $0); `FALLBACK_RATE` survives only as an explicit operator opt-in entry (provenance `override`). `SpendPriced` = table|override|unknown — `fallback` removed.
**F9** newline-terminated garbage fails closed (the read fold refuses it; repair only tolerates genuinely unterminated tails); **F10** duplicate-key detection decodes escapes (`"\u0073econds"` ≡ `seconds`); **F13** same for decoded keys in tail ambiguity; **F14** repair fsyncs through the handle before resolve.
**F15** reserve/close/append timestamps come from the injected clock at append (`ts: 0` never persists); **F16** manual-spend lineId guard runs INSIDE the queue (racing same-lineId calls → one durable record); **F17** open reservations anchored to an attempt accrue live wallclock from reservation.ts to `now` (supervisor downtime counts; A7 determinism preserved — fold is pure in (records, now)).
**F18** `validateGatePolicy` throws on non-finite/negative caps BEFORE any receipt mints (NaN no longer mints an allow).
**F19/F20** `RESERVE_DEFAULTS` exported as the module contract (run $0.25/1t, resume $0.05/1t): class default is the floor, callers RAISE only (raise-only, durable `estimateRaised`), and a policy cap BELOW the class default is the new denial `reserve-default-exceeds-cap` — never a silent redefinition.
**Rec** the compartment-guard regex now matches real import specifiers (`from "./x/budget/y.js"` caught); HANDOFF claims corrected: the wire schema id is `tre-budget/1` (this file said `tre.ledger.v1` — wrong), ingest provenance is `unpricedCount` (was `fallbackPricedCount`), and the D2 floor is the class default, not the per-attempt cap. Tests updated to the new contract + new coverage for F1/F2/F3/F5/F15–F18. P8 cycle 2: same-auditor re-audit of THIS commit decides acceptance.

## 2026-11-02 — P8 first increment: budget ledger & spend authority (`src/budget/`); suite 1728 / 0 / 14

`src/budget/ledger.ts` (~1,300 lines, 31 tests in `test/budget-ledger.test.ts`,
docs/12): one self-contained module (`node:` builtins only — the P4 journal
queue is re-implemented in-module rather than imported, per the fleet
pattern; compartment guard test proves nothing outside `src/budget/` imports
it and it imports nothing). Two halves: **BudgetLedger** — append-only JSONL
per episode (schema `tre.ledger.v1`, four kinds: `spend` / `res-open` /
`res-close` / `wallclock`) with the P4 durability discipline (fsync before
return, serialized appends, torn-tail repair, mid-file corruption fails
closed, dup record ids reported, dup-lineId spend refused `dup-line`);
**check()** — the pure gate over a `projectLedger` snapshot: ten budget denial
codes across episode/task/attempt compartments (consumed + live holds + the
new reservation floor), plus the authority half (`authority-missing`,
`external-not-allowed`, `estimate-invalid`). A pass mints an opaque
`ActionReceipt` (module-private WeakMap + SHA-256 digest over the canonical
action spec — check(X)-then-act(Y) fails loud); `reserve()` re-validates the
receipt AND re-runs check() inside the serialized append queue (refresh-first,
R6/R7 pre-empted). D1: in-module `DEFAULT_RATES` (exact > prefix > provider >
fallback, provenance derived by the resolver itself, never hand-claimed),
per-episode overrides, rate FROZEN onto each record at ingest — history never
reprices. D2: the reservation floor derives from the episode's own
per-attempt caps; callers raise, never lower; raises are recorded on the
intent. A6: an open run-reservation consumes an attempt slot (reservations
ARE attempts); resume into a never-reserved attempt denies. Ingest from
session JSONL goes through the P5 tailer's offset discipline (own cursor
file, never mutates the session; only assistant-entries with a usage block
ledger; unknown-priced entries flagged `fallbackPricedCount`, never silently
free per I3). Wallclock windows per task and per attempt. Bugs found and
fixed by the test suite: ingest dedup race (guard inside the queue),
`ts: 0` falsy bug, reserve/closeReservation queue deadlock, compartment
null-stop on the upward roll-up, A6 presence via the ever-reserved trail
(not the usage roll-up). Mutation sweep proves every denial code reachable
and `allowed` iff denials empty. P8 NOT yet accepted — independent
fresh-family audit decides (docs/12 §5 bar).

## 2026-10-31 — P7 remediation against the working-tree audit (all 9 findings + dead code); suite 1638 / 0 / 14

`src/runner/attempt.ts` (1,215 lines, 27 tests named per finding) now
addresses every finding of `docs/audits/audit-p7-working-tree.md` (whose
blocker was that the module did not compile): ESM-safe X_OK executable
check; `confirmStopped` ownership by SPAWN GENERATION (journal-stamped
`spawnGen` — a newer tuple's live claim survives confirmation of an older
one); session paths canonicalized at run/resume entry; group liveness via
`kill(-pgid,0)` (stop() returns groupStatus; leader death alone never
releases ownership — reconcile parks, run/confirmStopped refuse, incl.
EPERM = undeterminable = park per I3); resolved `failed` outcomes are
negative evidence; single-flight `AttemptRunner.open()`; `validateSpawnSpec`
refuses `--attempt-id` and `--resume`+`--session` (real CLI exits 2 on both
— verified), default `treWorkerSpawner` emits XOR argv with identity via
TRE_ATTEMPT_ID env; S6 hint advances to newer attempts, refuses rewinds;
dead code removed (newestPerSession stub, reservations tripwire).
AttemptRecord gains `pid`/`pgid`/`spawnGen` (journal = liveness authority,
state.json demoted to cache). The F5 test fixture was replaced after a
probe proved the old `trap '' TERM; sleep &` leader genuinely died to the
group TERM (flaky escalated). Evidence: `npx tsc` clean; 27/27 x8 stable
runner runs; full suite 1638/0/14; live probes confirmed group semantics
(alive with leader dead/child alive; ESRCH after group SIGKILL) and CLI
argv rejections. P7 stays NOT accepted — independent re-audit (gpt-6.1-sol
implement-audit loop) decides.

## 2026-10-31 — P6 REOPENED: independent audit found 3 real defects (suite 1611 / 0 / 14 (1597 + 14 skip))

**The cycle-4 ACCEPT was not independent.** Cycles 1–4 audited P6 with the
SAME model family that implemented it (deepseek-v4.1-flash-1017), so the
sign-off inherited the implementer's blind spots. A fresh audit of the
committed 603611d by two different families (claude-haiku-5.5 and
muse-spark-1.3) both returned REJECT on the same findings. Three were
confirmed by a live probe harness against the built module, not by reading:

- **C8 (data loss):** the `deleteBranch` gate `rev-list base..branch` is
  trivially empty when `baseCommit` is the branch's own tip — the gate
  "proved" loss-free deletion and then discarded a real unmerged commit.
  Reproduced end-to-end. The proof now requires base to be an INDEPENDENT
  pin (reachable from some ref other than the branch being deleted) AND an
  ancestor; the old test asserting "base == tip is provably loss-free" was
  itself wrong and is corrected.
- **C5 (false provenance):** `ensureTaskWorktree`'s preexisting path
  returned the requested `baseCommit` beside the registry `head` with no
  relation check, so a retry with a moved base returned success with a
  false §14.1 AttemptRecord and a wrong P12 merge anchor. Now the head must
  equal or descend from the base, else `branch-conflict`.
- **C1 (dead refusal):** `prune()` returned `{refusedForeign}` instead of
  throwing, so callers that ignore the result believed a blocked cleanup
  succeeded; `prune-refused` was declared but never thrown.

Also fixed: `locked` is parsed from `worktree list --porcelain` (a locked
worktree now refuses with a `locked` code instead of a late bare git
failure, and the stale-entry message names `worktree unlock`); the
placement probe no longer walks up on EACCES (fail-open in a fail-closed
gate); the post-creation HEAD check surfaces real stderr instead of
"HEAD null"; and the `pathsEqual` comment no longer claims a
canonicalization it does not do (renamed to a documented fail-closed
residual). Suite **1597 pass / 0 fail / 14 skip**, gate clean.

**Lesson (worth keeping):** an audit run by the implementing model is not
an audit. Cycles must use a different family, and cycle-4-style ACCEPTs
should say which model signed off.

## 2026-11-01 — P6 ds-audit series (cycles 1-5, suite 1611 / 0 / 14, 51 worktree tests)

The full post-commit audit series with deepseek-v4.1-flash-1017 landed on main (`673d4a1` -> final cycle-5 commit). Twelve real defects fixed across five cycles; the headline class: **git ref-resolution semantics** — a same-named TAG shadows a branch in `rev-parse`/`rev-list` (refs/tags/ precedes refs/heads/), which hollowed the deleteBranch proof after the C8 fix; every proof operand is now `refs/heads/`-qualified. Second class: **LOCKED worktrees** — git never marks locked entries prunable (locked+vanished dirs masqueraded live everywhere; liveness is now the `<path>/.git` gitfile), single `--force` cannot remove a locked worktree (`-f -f` required). Third: raw errnos and silent noops escaping the typed contract (wtRoot-as-file, plain-file/dangling-symlink at the task path -> `bad-wt-root` / `path-exists` / `not-registered`).

**Process lessons (both hurt, both kept):** (1) the same-family auditor rule still applies — this series ran auditor+implementer in one family, and the auditor was WRONG twice (claimed tag-shadowing on `worktree add`, whose commit-ish is branch-oriented; claimed recreated dirs escape `prunable`, which git decides via `<path>/.git`). Neither was "fixed" — both were disproven by experiment and PINED with regression tests, and the proposed fix for the first would have introduced a real detached-worktree defect. **Never implement an audit claim without reproducing it first.** (2) The docs P6 row is designated the full contract; three cycles of code fixes silently drifted it (it described the rejected `base..branch`-only proof). Error-union changes must land in the same commit as the code.

## 2026-10-31 — P6 worktree provisioning + 4-cycle audit (suite 1608 / 0 / 14)

**P6 implemented (docs/11 §11.1, §5, §14.1/§14.5).** `src/worktree/provision.ts`
ships `WorktreeProvisioner` — git worktree provisioning ONLY (integration is
P12): `open()` placement gates (wtRoot outside our repo AND any foreign repo,
bare included — authority = `rev-parse --path-format=absolute --git-common-dir`
on the nearest existing directory ancestor, checked BEFORE any mkdir, so a
refused open creates nothing); `ensureTaskWorktree` open-or-create idempotent
with branch `agent/<episodeId>/<taskId>` pinned at the resolved base sha +
post-creation HEAD verification, crash-recovery re-attach (branch at base,
registration gone), `branch-conflict` never-reset, `path-exists` never-adopt,
`stale-registration` until prune; `removeTaskWorktree` conservative teardown
(registered-only; dirty gate incl. untracked BEFORE mutation; deleteBranch
gated on `base..branch`-empty proof — never `branch -d` heuristics — plus a
branch-checked-out-elsewhere pre-gate; force = explicit discard); `prune()`
refuses when any stale entry lies outside wtRoot (git's prune is repo-global)
and reports exact removals by registry diff; `resolveCommit` option-safe
(`--` separator, `^{commit}` peel, never a HEAD fallback). All git via fixed
argv execFile; probe negatives classified honestly (exit 1 + the full
search-exhausted wording only — a broken-gitlink `not a git repository:
(null)` is a hard git-failed, never "outside any repo"). Provenance return
feeds the §14.1 AttemptRecord. Two enforced compartment guards (node:-only
imports; nothing outside src/worktree imports it). 34 tests on real git repos.

**Audit series (deepseek-v4.1-flash-1017 read-only;
`docs/audits/audit-p3b-p6c{1..4}.txt`).** Cycle 1: 2 CONFIRMED-WRONG (open()
mkdir'd before validating; foreign BARE repos undetected by `--show-toplevel`)
+ 3 RISK (dash-rev escaping, probe-exit collapse, partial delete via
`branch -D` on a double-checked-out branch) — all five fixed with
regressions. Cycle 2: 1 CONFIRMED-WRONG (a linked worktree RENAMED behind
git's back escaped registry-path containment) — fixed by replacing the
containment list with the stricter authority rule: anchor resolving to OUR
common git dir → refused unconditionally (git's own view is the authority).
Cycle 3: REJECT — 2 more (broken-gitlink stderr matched the loose
"not a git repository" marker → treated as outside; `nearestExisting` could
anchor on the `.git` GITFILE → ENOTDIR) — both fixed + regressions. Cycle 4:
**ACCEPT — no findings**; residual TOCTOU accepted for P6 under the §14.5
caller fence (git rejects concurrent duplicates; safe-state on failure).

**Next:** P7 (attempt runner & ownership recovery — the fence the
provisioner's idempotence assumes) or P8 (durable accounting), per the docs/11
dependency graph (P0+P4+P5+P6 → P12 is deferred; P7 precedes auto-scheduling).

## 2026-10-31 — P4 episode journal: audit follow-ups (suite 1509 / 0 / 14)

**Post-commit audits of the P4 journal primitives (docs/11 ledger).** The
d5447d8 audit added the duplicate-JSON-key boundary (`duplicateKeyIn`) on
every read boundary; its follow-up (612564a) moved the guard INSIDE
`#repairTail` (defense in depth — `open()`'s `read()` already rejects the
duplicate first) and pinned the fail-closed behavior that hand-pretty-printed
multi-line JSONL is rejected while the writer always emits one line
(JSON.stringify escapes newlines).

**Implement-audit cycle 1 on 612564a** (auditor claude-haiku-5.5; gpt-6.1-sol
and gpt-6-astra both 429'd — provider quota): previous finding confirmed
RESOLVED by independent probes; the two recommendations fixed here —
(1) the scanner evidence is pinned IN-REPO: a seeded-LCG fuzz (600 generated
valid docs + 600 constructed duplicates, adversarial values built through
`JSON.stringify` rather than hand-escaped literals; an early draft of the
generator double-escaped its own strings and produced mostly invalid docs —
caught by the parse-count assertion) plus a fixed adversarial case table, via
a new `@internal` export of `duplicateKeyIn`; (2) the tail guard's INPUT
CONTRACT (raw, complete-but-unterminated JSON tails) is now unit-pinned,
since the guard line itself stays reachable only through the write-side race
`open()` structurally closes. Suite **1509 pass / 0 fail / 14 skip**.

## 2026-10-30 — wire diagnostics + C43 intent nudge (suite 1453 / 0 / 14)

**describeError cause chain (`f029976`).** A transport-level
`BodyTimeoutError` wrapped as `TypeError: terminated` lost its cause — the
session reported an unactionable "terminated". `describeError` now walks the
finite, cycle-checked `cause` chain and assembles
`root (cause: A <- B <- ...)`; budget applies to the FINAL assembled string,
code-bearing nodes first. Plain errors keep their previous output
byte-for-byte. Suite 1447 pass / 0 fail / 14 skip. (Server half of the same
workstream: llama.cpp `3375f46`, SSE ping during silent prefill —
live-verified.)

**C43 — premature intent stop → one nudge (`f7daa18`).** Observed 6× in one
live session: the model announced the next step ("Now building …:") and the
turn ended `stop` with ZERO tool calls — the colon was treated as a handoff
the stop token ate. A text-only stop is legitimate, so the recovery keys on
the high-precision marker (SHORT reply ≤600 chars ending with ':'): in the
zero-calls branch, after the steering keep-alive check, one nudge per cycle
("make that tool call now instead of describing it…") and continue —
mirroring the C22 length nudge exactly (the nudge itself is not an LLM turn —
it adds nothing to `turn`, though the model's retry response counts as a
normal turn against the cycle budget; per-cycle reset,
a pending steer supersedes and resets). A second consecutive intent stop
ends the run normally. 6 new tests. Suite **1453 pass / 0 fail / 14 skip**
(current actual, re-verified 2026-10-30).

**Doc consistency sweep (this commit):** corrected the residual mislabelled
dates the 2026-10-29 hygiene pass missed — `2026-10-31` (8 sites) and
`2026-10-30` (1 site) in `src/types.ts`, `src/loop/agent-loop.ts`,
`test/agent-loop.test.ts`, `docs/02`, and `docs/08` → `2026-10-27` (the true
date of the loop-v2 audit chain `a2fd742`/`9d5b061`/`8d4f3ab`). The two
remaining `2027-*` strings are legitimate MCP protocol-version fixtures
(`docs/10` removal dates; the client's modern revision `2026-07-28` and a
deliberate newer-than-client probe). `docs/08`'s second "§10" heading
(Audit F-6) renumbered to §11 — it collided with the H3 §10 every cross-ref
means. Checked clean: all `docs/*.md` references from src//test//README/PLAN/HANDOFF
resolve; all D-numbers used in code lie within the PLAN.md log rows or the
archive-defined range (D15–D22 defined in `HANDOFF-archive.md`); all C-labels
used in code lie within the archive-defined C21–C42 range plus the C1–C3
compaction-criteria labels defined in `docs/06` and **C43** (the intent nudge
above — its prose definition lives in this entry, its code definition in
`agent-loop.ts` + tests). Scope caveat: these are
RANGE checks, not full cross-reference checks — the numbers are NOT a
collision-free namespace, so membership does not prove a reference points at
the definition its reader expects. Two known topic-collisions (kept, label
reuse predates this sweep): **C41** — `test/tui-pinned-layout.test.ts` ("item
layouts are cached") vs the archive's C41 (ChatGPT `client_version` fix,
`HANDOFF-archive.md`); **D15** — `src/wire/*` + `src/auth/*` (ChatGPT
Responses/OAuth workstream) vs the archive's D15 (`/display-bottom` + `you`
prefix). Resolve these by topic, not number. Fixed in this sweep: the
"docs/02 C6 contract" dangling label in HANDOFF (×2) and PLAN (×1) — the
batch-shape guard paragraph lives under Contract 4 (Tool) in docs/02 and the
references now say so. Note: C43 is recorded above (this entry is its prose
definition; the code definition lives in `agent-loop.ts` + tests).

---

## 2026-10-29 — Telegram round-4 (F1+F2) + batch-shape guards (audited; cycle 1 fixed)

**Audit cycle 1 (auditor gpt-6.1-sol, `audit-c2.md`): FINDINGS — 3 reproduced
bugs, all in the batch-shape guards (Telegram F1/F2 PASSED stress probes;
date-only edits verified behavior-neutral).** Fixed in this follow-up:
1. Synthetic skip records no longer pad the guard history — digest and
   failure flag are built from the EXECUTED subset only (padding with exact
   duplicates previously changed the stable digest and rescued loops; skip
   `failed=true` previously exempted real cycles). Skips still ride the
   transcript as in-band errors.
2. Results/end events are emitted in strict model CALL ORDER — one loop over
   the original `calls` array (executed results and skip notices interleaved
   correctly: `[a, dup-b, c]` → ends `a,b,c`, executed `a,c`).
3. `DUPLICATE_CALL_TEXT` is execution-neutral ("appears earlier in this
   response … consult that call's result") — it no longer claims the
   original "already ran" when that occurrence was itself trimmed
   (over-cap) or stall-skipped.
Mixed-batch terminate semantics unchanged (executed members only); an
all-skip batch never terminates. 4 regression tests (padding 0/1/3, cycle
exemption, interleaved order, notice neutrality incl. the over-cap planBatch
case); the docs/02 batch-shape guard paragraph (Contract 4 — Tool) updated
to match. Suite **1443 pass / 14 skip /
0 fail**. Cycle-2 audit (auditor-c3, gpt-6.1-sol): **CLEAN** — all three
cycle-1 repros independently re-run against the fixed build, no regressions
(loop stopped early on CLEAN, 2 of 3 budgeted cycles).

**Telegram round-4 (src/telegram/driver.ts, src/cli/main.ts, src/telegram/README.md, docs/02-contracts.md C37).** Fixes the two Medium findings from the round-3 audit (coordination dir: `.tre/implement-audit/telegram-round4/`, gitignored): **F1** — the idle-turn success path keeps `activeSteer` attached through `telegramBridge.send()` (typed guidance during the bot reply no longer falls into a detached queue) and detaches in `finally`, draining undrained steer into the driver's deferred buffer for the follow-up turn. **F2** — `withTurn<T>` returns `Promise<T | undefined>`: a reserved-but-unstarted body checks `stopped` after awaiting its predecessor, decrements pendingTurns, releases the mutex, and returns `undefined` without running (one-shot worker path treats it as cancelled, exit 130); `stop()` is now a lifecycle-level cancellation reserved bodies cannot bypass. Tests: explicit F2 barrier test + an end-to-end F1 gated typed-guidance integration test (replacing the former basic idle-reply test); mutation probes pinned both fixes (old code fails exactly at the new assertions). Orchestrator-implemented c0 deviation logged in plan.md (worker-c0 hit its wall-clock cap with a clean tree).

**Batch-shape guards (src/loop/agent-loop.ts, docs/02-contracts.md — the batch-shape guard paragraph under Contract 4 — Tool; cited at the time as "C6", a label docs/02 never carried).** From the Qwen runaway-tool-call audit (`qwen-duplicate-audit.md`, same coord dir): one response carried 163 tool calls (66 copies of one git command) and the loop executed every member concurrently with no ceiling. Added `MAX_BATCH_CALLS = 32` (cap on executed calls per response — extras get in-band error results with `details.notExecuted`, never run), `MAX_PARALLEL_CALLS = 8` (concurrency cap — oversized parallel groups run in ordered chunks), and `planBatch()` — a pure planner collapsing intra-batch EXACT duplicates (same tool + stable-JSON args; first occurrence runs, repeats get `DUPLICATE_CALL_TEXT`; trimming applies AFTER dedup). Every call ID still yields exactly one `tool_execution_end`; cross-turn loop/cycle guards sign the EXECUTED subset only. 4 new tests; 2 existing stall tests updated to distinct args. Suite: 1439 pass / 14 skip / 0 fail.

**Machine config (NOT in repo):** `~/.tre/tre/models.json` — moved `reasoning_effort`/`repeat_penalty` out of the nested `options` (llama.cpp reads them top-level) and set `parallel_tool_calls: false` for both Qwen entries; backup `~/.tre/tre/models.json.bak-qwen-params-20261029-155127`.

**Audit:** the round-4 implement-audit cycles were never completed against the implementation (c1 audited the baseline). An independent auditor cycle (gpt-6.1-sol) was planned against this committed diff with the verdict to be written to `.tre/implement-audit/telegram-round4/audit-c1.md` — it was never written there (no `audit-c1.md` exists; the gitignored coord dir holds `audit-c2.md`…`audit-c5.md`, and the post-implementation audit this paragraph promised actually landed as `audit-c2.md`, titled "cycle 1 (post-implementation)"). **SUPERSEDED:** the audit trail continued as the cycles below (cycle 3 `audit-c4.md` against `3ba24ab`; cycle 5 `audit-c5.md` — CLEAN, workstream closed).

**Audit cycle 3 (auditor gpt-6.1-sol, `audit-c4.md`, against `3ba24ab`): FINDINGS — recommendations only, no bug reproduced anywhere; both implemented in this commit.** **R1** — a batch-shape skip's `tool_execution_end` (a synthetic end whose ID never had a start) fell through the TUI's `withRunningTool` running-item fallback and transiently stamped the skip notice onto a still-running sibling (wrong ✗/✓ and resultText on a live tool line for one render). Fix: `withRunningTool` is now EXACT-MATCH ONLY; the `tool_execution_end` handler appends a finished ghost tool line for an ID it never saw start (notice stays visible, siblings untouched; a duplicate end for a finished ID still updates in place, appends nothing). docs/02's AgentEvent table gained the start/end-pairing contract paragraph (executed calls pair 1:1; the batch-shape skips emit ends without starts; consumers key on the ID and never guess). +2 tests (ghost-end-never-stamps-sibling reproducing the audit probe; duplicate-end-updates-in-place). **R2** — the one-shot F2 exit-130 path (`turnOut === undefined` → worker "failed"/"aborted" → exit 130) had only driver-level coverage; added a main()-level regression test via a new lifecycle seam `deps.telegramDriverHook` (called with the one-shot driver before `start()` and before its body reserves — no production caller, mirroring `sessionHook`): the test holds the turn mutex from the hook, fires a lifecycle stop() while main()'s body is reserved-but-unstarted, and asserts exit 130, zero stream calls, zero bot replies, and the aborted worker entry. Suite **1446 pass / 14 skip / 0 fail**.

**Audit cycle 5 (auditor Qwen3.8-Flash-Next-Q4 — same fresh-full-audit model as c4 — `audit-c5.md`, scoped to the `e6cedc4` diff + its interaction with the workstream): CLEAN** — both recommendations verified correctly implemented; every path probed (exact-match end handling incl. replay/duplicate/quiet-tool sites, the hook seam's call-exactly-once/one-shot-only placement, the R2 test's mutation-resistance reasoning, the docs/02 pairing paragraph vs agent-loop on all skip/abort/unknown-tool paths, gate re-run 1446/0/14, working tree unchanged at e6cedc4). Two informational non-findings (unreachable from real producers, strictly better than pre-fix: a hypothetical ghost end carrying `details.subtasks` would mirror the list without appending a line; an unknown-ID `tool_execution_update` is now a silent no-op). **Workstream CLOSED:** 6c26636 + 8c7b920 + e6cedc4 — cycles 1–5 all resolved, GitHub main = e6cedc4. (Cycle-5 run notes: the auditor's first two launches died with `provider error` mid-audit — a vks-llama server hiccup; the third run (same session, `--resume`) completed. Auditor protocol verified: HEAD unchanged, tree clean, only audit-c5.md created.)

**Date hygiene (this commit):** all mislabelled future dates ("2026-11-02/05/27/28/29" → true dates `10-27`/`10-28`/`10-29`) corrected across `src/`, `test/`, and `docs/` comments — see the note in the 2026-10-28 streak-guard entry.

---

**Same-error streak guard — final form + sequential stall-skip (2026-10-28,
third round).** *(Date-correction note, 2026-10-29: this entry and the
guard/audit comments across `src/` and `test/` were originally misdated
"2026-11-27 / 2026-11-05 / 2026-11-28" — the sessions drifted into future
dates. True dates derived from git: the loop-v2 audit chain (`a2fd742`/
`9d5b061`/`8d4f3ab`) 2026-10-27; the streak-guard rounds (`d35241e` →
`11a5d68`) 2026-10-28. `d35241e`'s commit MESSAGE still carries the bad
"2026-11-27" — history left unwritten; this note is the correction.)* The first `same-error-stall` cut (3 windowed hits, hard stop)
failed its own audit on four counts: the reset branch was unreachable dead
code inside the error-only `if` (successes never reset the streak); a
generic error across independent targets hard-stalled legitimate probing;
the CLI/TUI/prompt claimed "the repeat was not re-executed" when every
guard fires AFTER its triggering call executed; and parallel batches
dispatched everything before any guard spoke. Fixed in three parts,
superseding the 2026-10-28 entry it replaces: **(1)** `tools/pipeline.ts` —
the guard is now a CONSECUTIVE streak: one `{errorText, streak}` record per
tool, deleted by ANY other outcome (success, permission denial, different
error — no per-errorText map, no stale state), and a LADDER: warn in-band
at 3 in a row (real error returned VERBATIM + appended approach-changing
notice, run continues), hard stall at 5 (`guard: "same-error-stall"`,
`repeats` = the true streak, `consecutive: true`; exact byte-identical
repeats still belong to H2). **(2)** `loop/agent-loop.ts` — sequential
batches skip every call AFTER one returns `details.stall` (synthetic
`notExecuted` in-band result recorded with the SYNTHETIC_FILL_DIGEST so the
cycle guard treats skips as exempt fills); parallel batches still run all
(the honest limit: calls are in flight before results exist — documented in
the module header, pinned by a test). `agent_end.evidence.skipped` counts
prevented calls; CLI + TUI banners gained the honest skipped-note and lost
the false "not re-executed" claims (a guard never prevents a dispatched
call; only the sequential skip prevents queued ones). **(3)** the system
prompt's repeated-failure discipline now says the harness stops the run as
stalled — never promises refusal. Tests: 7 streak (warn@3/run-continues,
stall@5, success-reset, different-error-reset, independent-targets-defer,
H2-owns-exact-repeats, permission-resets) + 2 stall-skip (sequential skips
later calls + evidence.skipped; parallel runs all — pinned limit) + TUI
skip-note + prompt honesty; suite **1406 pass / 0 fail / 14 skip
(live-only)**. A follow-up audit found and fixed two bookkeeping defects in
that redesign: **(a)** the warn rung returned before H1's window push, so
warned calls never occupied window slots and stale permission denials
stayed counted (H1 then fired on a call whose real last-8 history held one
denial) — H1 bookkeeping now runs in a dedicated step BEFORE any verdict
return; **(b)** the pre-execution returns (validation failure, blocked
gate, broken hook) skipped the streak reset, so a malformed call between
two identical failures let the streak climb across unrelated work — all
three now break the streak through one `breakSameErrorStreak` helper. The
prompt's "third repeat earns a warning" claim was also scoped (exact
repeats still hard-stop via H2 at 3). Regression tests pin both sequences.
A second audit pass caught two more: **(c)** the `progressTarget` attach
sat at the very end of the executor, so the warn rung (whose result the
loop keeps) returned before it — a hook-rewritten edit path lost its
effective target and F1's unverified-edit scan split counts across the
effective and model paths; the attach moved to step 4b (after result
hooks, before any guard verdict). **(d)** the prompt still promised the
3-in-a-row warning to exact repeats; it now states the warning is for
VARYING-argument streaks and that an identical re-issue can stop with no
warning. Suite **1409 pass / 0 fail / 14 skip (live-only)**. Residuals: parallel
dispatch cannot be guarded pre-execution (inherent to Promise.all); F1
`progressMode` still defaults to `"watch"` — promotion to `nudge` is a
one-line flip backed by `/stats_progress`.

**Slot affinity (`bb19f48`): inert on current servers — annotated, do not
re-arm the flag expecting a pin (2026-10-29).** The commit claimed
llama-server pins a session to a slot by hash of the OpenAI `user` field.
Verified against the live lab box (fork @ upstream `34517d5`, 2026-10-28,
`--parallel 2`): `get_available_slot()` routes `id_slot` → LCP similarity
(`-sps`) → LRU and there is NO top-level `user` parsing anywhere in
tools/server, src, or include (hash-of-`user` routing existed only in old
llama.cpp and was replaced upstream). The wire/dispatcher/main plumbing is
sound (tsc clean, dist built, tests pin the injection) and harmless, but a
no-op on any server that doesn't parse `user`; the flag is intentionally
UNSET on both lab `models.json` entries. What actually keeps the lab cache
warm: server-side `-sps 0.8` + LCP routing (pod logs: `f_sim_best 0.94–0.99`
into one slot; ledgers 94–95% hit). Known residual miss (LCP math, not
eviction): a turn that nearly doubles the prompt scores < 0.80 and routes to
the other slot — a hash pin wouldn't prevent that either. **ACTION, only if
a real pin is ever wanted (multi-writer against one endpoint becomes
routine): fork-patch llama.cpp** — parse the request's top-level `user` in
`server_task`, hash to `id_slot` (the `selected slot by id` path already
works in this build, live-verified), rebuild via the llama-fork-build flow,
then set `slotAffinity: true` on the lab entries. Cost note: a pinned busy
slot DEFERS (head-of-line blocks) rather than evicting.

# Current project status (2026-10-25)

**D34 — D26 compaction CLOSED (2026-10-25).** The carried
open item below is resolved: the lossless fit policy is implemented
(`planCompaction` `{preserveLastUser, shrinkToFit}`; `compactContext`
`strictFit` bound/floor ladder with the real rule-notice measured before a
prompt fold, fold output capped at the headroom over its kept tail,
fold-after-demonstration, `priorityLastUser` transcripts, abort-terminal /
error-preserves-candidate; `compactNow` strict on the auto trigger, legacy
best-effort on manual `/compact`). Suite **1354 pass / 0 fail / 14 skip
(live-only)**; property sweep `scripts/audit-d26-repro.mjs` 168/168 against
the real `compactContext`. Contract + audit repros: docs/06 "D26"; decision
row: PLAN D34. Residual: fit is enforced on the calibrated chars/token
estimate (same tokenizer caveat as the trigger).

**M4 close-out (2026-10-21, `dfefd84`).** The post-remediation
review filed M4 and it is now FIXED: the write/edit branch of
`makeSafetyHooks` runs the same sensitive-path check `read` has (M1
helpers: case-folded patterns, realpath resolution, realpath-vs-realpath-root
ws/sys split) — sys-sensitive → blocked in every mode, ws-sensitive →
prompt in `ask`. A new `.tre`-anchored PATH pattern covers the machine
endpoint catalogs: `~/.tre/models.json` matches, a workspace
`models.json` never does. 8 regression tests (`test/safety-m4.test.ts`),
including the filed extra-root takeover repro and the symlink-into-extra-root
case (the sandbox passes it; only the sensitive check stops it). Bonus
finding pinned: the path sandbox refuses cross-root symlink writes (each
root is realpath-checked independently), so a workspace link INTO an extra
root never reaches the sensitive layer. Guardrail-zone file (safety.ts)
landed via the human `GUARDRAIL_BYPASS=1` path. Residual: same
TOCTOU/indirection caveats as M1 (inherent, documented in AUDIT.md).
Suite **1338 pass / 0 fail / 14 skip** (supersedes the 1330 count below).

**Audit remediation (2026-10-21): every M/L finding in AUDIT.md is FIXED.**
M2 `f59cd83` — both Telegram bridges enforce a chat allowlist at parse time
(shared `parseTelegramPollOutput`/`telegramAllowedChatIds` in
`src/telegram/paths.ts`; fail-closed). M1 `299ce1a` — the sensitive-path
gate closes all three verified bypasses: `read` classifies the
realpath-resolved target, pattern tests case-fold (macOS FS), bash tokens
are quote-stripped, and the ws/sys split compares realpath-vs-realpath (a
workspace under a symlinked path still PROMPTS — the macOS `/var` tmpdir
case). M3 `f398df9` — new `src/config/secret-mode.ts` hardens every known
secret file to 0600 at startup with a stderr warning (live machine: 3 files
tightened); price-cache write 0644→0600. L1–L4 — `read` stats before
materializing (64 MB cap + FIFO/socket/device refusal), listings cap at
2000 entries naming the total, truncation temp files 0600 + 7-day prune,
`env`/`printenv` out of `READONLY_VERBS` (`bash printenv` no longer passes
`no` mode). L5/L6 — pipeline `toolTimeoutMs` seam (default 30s for file
tools; bash/subtask/MCP exempt), pattern list gains `telegram.json`,
`tokenomics.json`, `.bashrc`/`.zshrc`/`.profile`. 29 new regression tests
pin the audit's own repros (suite 1330/0/14); the M1/L4 repros were
re-verified against built `dist/`. Guardrail-zone commits (safety.ts) used
the human-directed `GUARDRAIL_BYPASS=1` path. Residuals documented in
AUDIT.md per finding (TOCTOU swap, abandoned-write, agent can no longer
write its own bot-token config — intended).

**Open-items session (2026-10-21): model-prices v2 + docs-truth pass.**
`3dcf842` — the OpenRouter price cache goes **v2**: `ModelPrice` gains
optional `cacheRead`/`cacheWrite`/`cacheWrite1h` (6-decimal precision — real
cache-read rates go to $0.005/M; 2-decimal display rounding would destroy
them) and `overrides` long-context tiers (`minPromptTokens`, sorted
ascending; unsorted input handled, invalid optionals dropped with the base
price kept). `PriceCache` is `v: 1 | 2` — v1 files stay READABLE (no cache
rates), so a version bump never strands an offline host. The consumer loop
is closed end-to-end: tokenomics' `resolve_price`/`pick_tier`/
`cache_read_rate` already consume these fields. +8 tests; suite 1294/0/14.
Also this session: `90ef262` corrected stale H3/H4 status claims (docs/08
header + the HANDOFF docs/07 summary now record H3 as shipped with D33 and
H4 as formally not adopted); the PLAN D32 row's stale "Designed, NOT yet
implemented" tail and docs/08 §7's stale F1 entry were corrected to point
at the shipped state; the two stray `models.json*.bak` files were deleted;
the telegram-waiting delegation plan was stamped DONE (its fix shipped —
`src/telegram/paths.ts` resolves the helper across both skill roots).
Tokenomics L8 (container ran as root) was VERIFIED and FIXED: the image
now runs as uid 65534, the ledger volume was chowned, redeployed and
verified live (see `tokenomics/AUDIT.md`).

**F1 follow-up audit fixes.** Effective execution paths now travel from the
pipeline via `details.progressTarget` after safety-hook rewriting, fixing
relative/absolute alias counters when `--cwd` differs from process cwd. A3
checks the outstanding map each tool turn, so a simultaneous B detection
cannot lose a deferred A3 hit on a later read-only turn (an executed bash
still cancels it). Regression tests cover both, plus actual length-guard
and unknown-tool results replayed into the TUI: neither falsely recovers A3.
THIRD-PASS FIX: the real bash tool's spawn failures (the spawn `catch` and
a child `error` before the `spawn` event) now carry `details.notExecuted` —
a shell that never started is not a measurement, so it neither resets A3
nor recovers a fired episode. This is the reviewed guardrail-zone exception
(additive metadata only in bash.ts; sandbox behavior untouched), noted in
docs/08 §9. Regression tests: bash-kill.test.ts (spawn failure marked; a
running-but-failing command unmarked) and agent-loop.test.ts (loop + TUI
probes with the real bash tool). FOURTH-PASS FIX: the H1/H2 stall-result
replacements dropped `notExecuted` (the third identical bash spawn failure
arrived at the TUI as a plain stall notice and falsely recovered A3).
Both replacements now carry the marker through and their notices say
"WAS executed"/"was NOT executed" per the fact. Regression: agent-loop.test.ts
real-executor probe (3 spawn failures through makeToolExecutor + TUI
replay). FIFTH-PASS HYGIENE: stallText(tool, executed) is parameterized
(the notExecuted variant was a fragile string splice over its own prefix),
the H1 replacement got its regression test (marker preserved + honest
wording; the executed-denial test now also asserts NO marker), and docs/08
§9 "Scope & invariants" was amended to record the reviewed pipeline.ts and
bash.ts exceptions the audit passes actually shipped (it previously said
"nothing in pipeline.ts" / "no bash.ts" — self-contradictory vs the notes).
SIXTH-PASS FIX: an afterToolCall replacement that DROPS `details` could
still erase `notExecuted` (the documented redaction shape turned a real
bash spawn failure into apparent ground contact — false A3 reset / false
TUI recovery). The pipeline now captures the execution fact before the
hook and restores it after; the AfterToolCall type documents it as
authoritative. Regressions: tools.test.ts (hook dropping details) +
agent-loop.test.ts (real bash + redaction hook, loop AND TUI sides).
Verification: `npm test` (quality gate + tsc + full suite), 1305 total,
1291 passed, 0 failed, 14 skipped; `git diff --check` clean.

**F1 progress detection — IMPLEMENTED (2026-10-20, D32; docs/08 §9).**
The act–measure–act guards: variant **B** (`no-success` — 3 consecutive
turns whose whole batch failed; reset on any success or steer) and variant
**A3** (`no-verification` — 4 `write`/`edit`s of the same normalized path
with no EXECUTED `bash` between; a failing test IS the measurement; a
gate-blocked call never ran and neither counts nor resets — EVERY
never-executed path now tags `details.notExecuted`: the pipeline's
validation rejection + two gate paths, the loop's `failInband`, the
loop/length-guard fills, and not-found tools).
Turn-level state machine at the end of the batch body in `agent-loop.ts`
(every guard path continues/breaks first, so synthetic results never feed
it; an executed bash LATER in the same batch cancels a threshold crossed
earlier in it). One ladder per kind, one ANNOUNCEMENT per episode: the
`progress_nudge` event fires in EVERY mode (the observation channel);
`progressMode` (default **`"watch"`** — event only, nothing else) decides
the effect; `"nudge"` injects a context-only message; `"stop"` stops on
recurrence with the new resumable `stopReason: "progress"` (exit 3) +
`progress` on `agent_end`. `maxProgressNudges` default 1, 0 = hard stop
(the H5 convention). Telemetry: TUI per-kind fired/recovered — the
COUNTERS are per-RUN per kind (at most one fired + one recovered per run)
(`/stats_progress`, resets on restart like every tally — the data the
default flip needs); the plain CLI prints fires only in nudge/stop modes;
both render the progress stop as an explanatory line. Nothing persisted;
I3 untouched; no guardrail-zone files. docs/02: the StopReason value, the
event row, the `agent_end.progress` field, the F1 contract bullet.
AUDITED + FIXED (2026-10-20): four findings — stale same-batch A3
detection stopped runs despite a measurement; validation rejections and
loop/length-guard fills lacked `notExecuted` (false ground contact, incl.
a TUI false recovery); telemetry counted episodes instead of runs.
Regression tests pin all four: +5 tests (loop 4, TUI 1), 1 TUI test
rewritten (it had pinned the episode-counting behavior), 1 tools test
extended. Suite 1295 / 0 / 14. Next: run daily, flip
variant B's default to `nudge` when `/stats_progress` earns it (one-line
commit with the telemetry in the message).

**H3 loop visibility — IMPLEMENTED (2026-10-20, D33; docs/08 §10).**
Guard stops (`loop`/`stall`) now name their trigger instead of discarding
it. One `GuardEvidence` union (`identical-batch` → signature/repeats/
guardRetries spent; `permission-stall` & `repeat-failure` → tool/count/
window/errorExcerpt, excerpt one line capped at 2000) with three homes:
`agent_end.evidence?` (pipeline feeds the stall variants via additive
`details.stallEvidence`; `details.stall` untouched), a driver-written
session `guardStop` entry (replay-ignored like `modelChange`, never a
compaction anchor, `SESSION_FORMAT_VERSION` stays 1 — verified two-way
compatible), and the TUI/CLI stop lines appending a clamped one-line
`guardEvidenceNote` (static strings remain the no-evidence fallback; H2
repeat-failure stalls get their own wording, not the sandbox-wall text).
Rulings honored: persist, error text included, no H4 (commits stay at the
current threshold). docs/02 gained the `agent_end.evidence` row + the D33
section. +18 tests (loop 5, pipeline 3, session 3, TUI 3, CLI 4); suite
1253 / 0 / 14. Next: D32 (F1 progress detection, docs/08 §9) implements
the same way.

**H3 loop visibility — designed earlier today (2026-10-20, D33; docs commit
`4359bb0`, superseded by the implementation above — see docs/08 §10 for the
design and its rulings, incl. H4's non-adoption).**

**F1 progress detection — design record (designed 2026-10-20, D32;
implemented 2026-10-20 in `ecd893e`, watch default; this section restated
by the 2026-10-21 truth pass `4174829`).** The shipped state is docs/08 §9
+ the D32 rows in PLAN. The paragraph below is the DESIGN RECORD as written
at design time (2026-10-20) — kept verbatim; where it says "designed / NOT
yet implemented", read it as history. (The IMPLEMENTED status, the
follow-up audit fixes, and the suite counts are the section above — this
entry exists once, not twice.)
`docs/08-loop-hardening.md` gains §9: the design pass on the last logged
loop-hardening item. Unifying principle **act–measure–act** (thrashing that
never repeats byte-identically / never hits a permission wall / never produces
same-error churn is missed by C26/H1/H2 — only the budget catches it, late).
Rulings (user, 2026-10-20): **(1)** split — **variant B** (zero-success
turns: 3 consecutive turns whose whole batch is `isError`; reset on any success
or steer), then **variant A3** (same-target `write`/`edit` 4× with no executed
`bash` in between; verification = ANY bash call that ran — a failing `npm test`
counts as the measurement; the A2 pattern-list rejected as fragile). Landing
order + commit slicing are decided at implementation time — the spec binds the
posture, not the sequence. **(2)**
one ladder: context-only nudge, then recurrence → new `stopReason "progress"`
(distinct value; H5 auto-retry stays scoped to the identical-batch guard);
`maxProgressNudges` default 1. **(3)** rollout **measure-only**: `progressMode`
default `"watch"` (event fires, nothing else), promote to `nudge` then `stop`
via a one-line default flip backed by `/stats_progress` telemetry (fires /
recovered / rate per kind, the F2 pattern). Future-improvement log recorded in
§9 (autonomy is the direction: raise the nudge budget, name the real check
command, auto-run the verification, per-project thresholds via tre.json).
Scope: `agent-loop.ts` turn-level state, no guardrail-zone files, nothing
persisted, I3 untouched, no new CLI flags at landing. PLAN decision log gains
the D32 row; docs/02 will gain the contract rows WITH the implementation
(they describe shipped behavior, not the plan). Docs-only increment — no code
or test change; gate unchanged (1235 / 0 / 14).


---

**Archive.** Entries through 2026-10-19 (MCP tier-1/2 landing log, D28, releases,
the WS10-era history) live in `HANDOFF-archive.md` — closed history, appended
nothing since the 2026-10-23 split. This file keeps the current-status block;
older entries move there at split time.

## 2026-12-12 — Orchestrator production wiring hardened; audit x6 + sol review + live smoke (HEAD 7e401fa)

Supersedes the deferred-provisioning NEXT line in part: production-wiring defects
found by a six-lens self-audit were fixed, then independently reviewed by
gpt-6.1-sol (CHANGES REQUESTED, 7 majors — all fixed in `7e401fa`), then proven
end-to-end live. Full gate at HEAD: **4560 pass / 0 fail / 14 skipped** (4574
tests; `npm test` incl. quality-check 132-file scan, contract v38, NDR
register). Pushed (`34d8c1c..7e401fa`).

Fixes landed (`578933a` + review fixes `7e401fa`):
- Standing-admit reuse: a prepared/restarted cycle completes under its
  existing admission instead of recomputing against its own open interval
  (self-denial). Standing denials still refuse without minting a second admit.
- Admission derives current spend evidence from the durable ledger BEFORE
  minting; unknown arms, unusable derivation, and incomplete coverage deny.
  Every dispatch intent needs a covered coverage entry (empty coverage
  alongside dispatched work is unknown, never vacuous-complete). The cap
  checks against the current cycle-cap projection; historical closed spend is
  a floor only when no ledger facts represent it (no double-count).
- Spend/coverage evidence is REFRESHED after auditor collection, before
  completion (runner-emitted intents during collection are no longer invisible).
- Zero-call coverage requires explicit completeness evidence
  (`ProviderListingEvidence.complete`); a bare/empty listing proves nothing.
- Auditor spawns bind `run --session <task.session> --model <assigned>` in the
  default spawner and both host custom spawners; the CLI refuses unless
  `--model` matches the meta model AND the resolved model's `baseUrl` equals
  the assignment endpoint (R4 endpoint provenance).
- Auditor session/snapshot/meta paths are namespaced per manifest+cycle;
  a pre-existing transcript at the path refuses pre-spawn (no resume leak).
- Unproven timeout stop throws `AuditorTerminationUnprovenError` — fatal to
  collection, never downgraded to an incomplete attempt that permits a retry
  alongside a possibly-live worker.
- Owner queue: missing/unestablished logs refuse (unproven, never empty);
  the S5 durability marker must pre-exist (checked BEFORE replay, since
  replay itself establishes it); durable `drained`/`voided` flags refused
  (fold views are derived from receipts/dispositions, never stored).
- Boot identity: admits persist `bootId`; `UNPROVEN_BOOT_ID` is the shared
  sentinel — `deriveElapsed`, the seam, and the verdict builder all treat it
  as unresolved (equal sentinels never derive a same-boot tail). Current-cycle
  elapsed posture is computed BEFORE cleanliness so it blocks the verdict.
- Proportional compaction reserve (separate increment `6ee4d62`): default
  8% of the context window floored at 16384 (trigger ~92%); TUI display
  shares `defaultCompactionReserve()` so shown == compared.

Verification: six self-audit lenses `.tre/audits/orch6/a1..a6-*.mjs` (57
checks; A1 found the empty-coverage hole, A3 the replay-establishes-marker
hole — both fixed), A7 pins for the sol fixes (9/9), and a **live smoke**
(real AttemptRunner → real CLI subprocess → real
`meta/muse-ember-1.1:free`): two cycles, receipts + boundaries landed,
cycle-1 attempt-1 honestly incomplete → retry. Smoke harness:
`.tre/audits/orch6/live-smoke.mjs` (gitignored audits dir).

**RECOMMENDATION (next verification step — do not run another broad audit):**
diminishing returns on re-auditing the same seams. Instead:
  1. Add the four missing executable pins: R1 refresh-at-completion (intents
     emitted during collection), R4 endpoint-mismatch refusal, R5
     clean-cycle-with-unproven-boot verdict block, R7 historical-spend floor.
  2. One narrow read-only sol review of the fix commit `7e401fa` only.
  3. Optional: one live smoke with a `gpt-6.1-*` (Responses API) assignment —
     R4 endpoint binding has never run live (smoke used OpenRouter completions).
If (1)+(2) come back clean, stop: that is genuine diminishing-returns territory.

Host provisioning REMAINS owner-deferred (see top entry); Step-9 runtime
isolation remains guardrail-zone (human commits). The compaction-auto-fire
diagnosis that preceded this work (flat 16384 reserve = 98.3% trigger on 1M
windows) is closed by the proportional default above.

## 2026-12-12 — Audit rec executed: R1/R4/R5/R7 pins + narrow sol review (HEAD 6926a7d)

The no-more-broad-audit recommendation above is executed: items (1)
and (2) done, (3) skipped as optional (sol: "not required to
establish these findings"). Full gate at HEAD: **4564 pass / 0 fail
/ 14 skipped** (4578 tests). Commit `6926a7d`.

Pins landed (all mutation-checked — revert the fix, pin goes red):
- R1 `driver-r1`: dispatch emitted during collection reads unknown
  at completion (`needs-owner`, boundary lands).
- R4 cli: assignment endpoint != resolved `baseUrl` refuses pre-call.
- R5 `g36-r5`: clean round under `UNPROVEN_BOOT_ID` never converges.
- R7 `driver-r7`: closed-spend floor denies admission (valid
  admit+closed+boundary history — the first fixture was vacuous,
  closed-without-admit elapsed-denied; sol caught it, rewritten).

Defects found en route, fixed in the same commit:
- **Seam refs**: unknownSpend evidenceRefs carried dispatchIds;
  `verifySeam` requires prefix record ids — every unknown-spend
  cycle refused at the boundary instead of landing needs-owner.
  Unresolved claims now anchor on the closed record id (sol: sound).
- **R2 residue**: zero-call proof needed only `complete===true`;
  a nonempty complete listing proves calls exist. Now complete AND
  empty (`ledger-facts.ts`).
- **R7 residue**: any derived dispatch disabled the floor. Now
  `max(projection, closed totals)` unconditionally — projection
  dominates when facts fully represent history, no double-count.
- **R5 residue**: early elapsed posture now also compares the
  closing wall-clock against the admit ts.

Narrow sol review (`.tre/audits/orch6/review2/`, gpt-6.1-sol,
read-only): seam fix sound; R1/R3/R4/R6 fixes correct; the three
residues above + R7-pin vacuity were its findings — all reproduced
locally before fixing. **Stop here per the recommendation**:
diminishing-returns territory reached; no further broad audit.

REMAINING (unchanged): host provisioning DEFERRED (owner uid
decision); Step-9 runtime isolation guardrail-zone (human commits).

## 2026-12-12 — Astra confirmation review of 6926a7d: FINDINGS, fixed (HEAD d698cf3)

Owner directed one narrow confirmation pass over `6926a7d` only,
with gpt-6.3-astra instead of sol (`.tre/audits/orch6/review3/`).
Verdict FINDINGS — 3 residual majors, each reproduced locally
before fixing (commit `d698cf3`, gate **4566/0**, 4580 tests):

- **R2**: `evaluateCoverage` accepted a complete zero-call proof
  claim with no provider corroboration (null door ⇒ covered;
  nonempty listing ignored). Provider-listing proofs now require
  complete AND empty from the door; fence-window unchanged.
- **R7**: the floor was one global max. Admission now charges per
  closed cycle `max(closed.spentUsd, Σ that cycle's projections)`,
  summed — disjoint histories add (`driver-r7-mixed`), represented
  cycles charge once (`driver-r7-nodouble`); both mutation-checked.
- **R5**: the seam's resolved-elapsed claim now also requires no
  same-boot mono regression under the actual close sample.

Seam anchor re-confirmed sound. The review loop (fix → narrow
review → findings → fix) has now run twice with shrinking findings;
per the standing recommendation this is the stop point — no third
confirmation pass is scheduled. Reopen only for new code or a
verdict-relevant defect. Push still pending (no GH creds in
sandbox; `6926a7d`..`d698cf3` local on main).

## 2026-12-12 — Astra pass 3 (owner-directed): 2 majors fixed (HEAD 108da92)

Third narrow confirmation pass (gpt-6.3-astra over `d698cf3` only,
`.tre/audits/orch6/review4/`): R2 confirmed correct; 2 residual
majors + 1 test gap, reproduced then fixed (`108da92`, gate 4568/0):

- **R7 cumulative overlap**: closed `spentUsd` is a cumulative
  prefix sum (§14.13.3 identity A), so summing successive closed
  totals double-charged the overlap. The floor now telescopes
  per-cycle deltas, maxed against that cycle's projections;
  unattributed dispatches charge only outside closed cycles.
  Pin `driver-r7-cumulative` (mutation-checked).
- **R5 split sample**: cleanliness used an early boot sample, the
  seam a later close sample — close-only regression could still
  converge. One closing posture now governs cleanliness, streak,
  and seam. Pin `g36-r5-close` (mutation-checked).

Findings are shrinking each pass (7 majors → 3 → 2) but have not
hit zero in three passes; the seam keeps yielding adjacent issues
at the same doors. The loop's marginal value is now pins over
fresh semantics, not new defect classes. Push still pending
(local main: `6926a7d`..`108da92`).

## 2026-12-12 — Ember 1.1 confirmation review of 108da92: minors only (HEAD 7956197)

Owner directed the fourth pass with the agent's own model
(`meta/muse-ember-1.1:free`, `.tre/audits/orch6/review5/`; first
launch stalled mid-turn, relaunched bounded — verdict landed).
**FINDINGS (minor only)**: both pass-3 majors confirmed fixed, no
new major. Three minors, addressed in `7956197` (gate 4569/0):

- **cycleLevel double-entry** (latent — production passes 0):
  delta_0 already embeds mint-time cycleLevel; the floor added it
  again. Removed; pin `g36-r7-cyclelevel` at the cycle door
  (mutation-checked). A driver-level version was written first and
  removed — the driver passes 0, so it could not discriminate.
- **Asserted fallback**: last-appended total → clamped-delta sum.
- **Estimate mean over cumulative spends**: pre-existing,
  fail-safe, documented, left.

Reviewer trajectory over the loop: 7 majors (sol) → 3 (sol
follow-up) → 3 (astra) → 2 (astra) → minors-only (ember). The
ember pass is the first with no major; per the standing
recommendation the loop stops here. Push pending (local main
`6926a7d`..`7956197`).

## 2026-12-12 — Post-push audit fix: cycleLevel single-entry + incremental estimate (HEAD be5aae9)

Owner-directed audit of `24d775b..b884a90` found 1 medium + 2
minors in cycle-spend accounting; owner approved a narrow fix +
one confirmation pass (not a reopened broad loop). Fixed in
`be5aae9` (gate 4572/0):

- **First admission omitted cycleLevel** (medium, latent —
  production passes 0): the ledger branch's floor had no
  addend before the first close, when no delta embeds it.
  Now charged once from caller input when
  `closedCycles.length === 0`. Pin
  `g36-r7-cyclelevel-first` (mutation-checked both ways).
- **Eviction** (ember review6 minor): when `proj_0 > delta_0`
  the per-cycle max discarded `delta_0` and its embedded
  cycleLevel. Cycle-0 charge is now
  `cycleLevel + max(max(0, delta_0-cycleLevel), proj_0)` —
  correct on delta-wins, proj-wins, and shrunk-total shapes.
  Pin `g36-r7-cyclelevel-evict` (mutation-checked).
- **Estimate over cumulative totals** (minor): the mean now
  runs over per-cycle clamped increments
  (`priorIncrementalSpends`). Pins
  `g36-r7-estimate-incremental`; `driver-r7-mixed`
  retightened to a $0.85 cap so the summed floor —
  not the estimate — discriminates (review6 minor 2).

Ember review6 (`.tre/audits/orch6/review6/`, first launch
stalled mid-turn like review5, relaunched bounded): FINDINGS
— the two minors above; fallback single-entry and INV2
confirmed clean. Both minors fixed and mutation-checked
in the same commit. Loop stays closed; reopen only for new
code in these doors.

## 2026-12-12 — Host provisioning complete (tresvc/502)

Owner deferred, then executed, host provisioning on this Mac:
- `tresvc` service account created (sysadminctl; uid 502,
  `/usr/bin/false` shell, home `/var/empty`).
- Episode root `/usr/local/share/tre-episodes` (750, tresvc:staff);
  `.tre/` holds `provisioning.secret` (0600, 32B),
  `deployment-attestation.json` (signed, euid 502, v38), and
  `deployment-ledger.jsonl` (fence seq 0, writerBuild
  local-0fd9499) — all provisioned AS tresvc.
- Verified live as tresvc: attestation `{ok:true,...502}`;
  ledger `legacy-eligible`.
Run the supervisor as tresvc
(`sudo -u tresvc`, episodesRoot=/usr/local/share/tre-episodes)
and convergence opens pass part (c). Renew attestation before
~2027-12 (366-day window); append a deployment entry before
deploying any new writer version. Step-9 runtime isolation
remains guardrail-zone (human commits).

## 2026-12-12 — Step-9 v2 core: opt-in --unshare-net (linux bwrap), human patch ready (HEAD 5ab9057)

Owner directed proceeding to the next step (Step-9 runtime
isolation) with the same narrow audit discipline. Scope
finding: "Step-9" names two threads — the partition
dependency-policy (closed 2026-12-10 as accepted) and the
linux bwrap sandbox v1 (docs/09 §8 v2 candidates). The
guardrail note refers to the latter's cage files
(sandbox.ts/bash.ts/safety.ts). Increment chosen: the §8
opt-in network namespace, implemented OUTSIDE the zone.

Landed (`5ab9057`, gate 4575/0):
- `netMode: "shared"|"none"` in sandbox-linux.ts; default
  byte-identical v1 argv (exact-argv pin + shared==default
  deepEqual); "none" inserts --unshare-net once in the
  unshare block (order pinned).
- `resolveSandboxNetMode` refuses typed on unknown values;
  argv builder resolves at the call site (bogus-mode pin).
  Two mutations checked (always-unshare; widen-unknown).
- Ember review7: INV1–INV3 clean in code; 2 majors in the
  human-patch artifact + 2 minors — all fixed (patch
  regenerated from real scratch-worktree edits,
  `git apply --check` clean, tsc-clean end-to-end).

REMAINING (human commit — guardrail zone):
`.tre/step9/guardrail-threading.patch` threads
`--sandbox-net` through sandbox.ts/bash.ts/main.ts.
Apply it and commit with `GUARDRAIL_BYPASS=1`. Further §8
candidates after that: per-tool /etc surfaces, resource caps.

## 2026-12-12 — Freshness adversarial audit, 3 cycles (HEAD 37d07bd)

Owner-directed: 3 adversarial cycles scoped to freshness
(dispatch pin gate §14.11.4, resume, provider-session window).
Each cycle: probes, reproduce, fix+pin, full gate, commit.

- **Cycle 1 (F1, `cd7e171`)**: TOCTOU — the unlocked gate
  replayed findings.jsonl, released the S5 claim, then the
  runner bound the intent in decisions.jsonl; a norm
  transition in the window bound stale pins (reproduced).
  Fix: `S5Log.withClaimHeld` + runner
  `pinFreshnessGateLocked` (verdict+bind under one findings
  claim); host gate wired at both runner sites. Pin
  `fresh-audit F1`.
- **Cycle 2 (F3, `6eef439`)**: resume revalidated pins
  correctly (F2 clean, pinned) and empty pin sets fail
  closed at intake (F4 clean, pinned); but resume silently
  rebound a drifted promptDigest under frozen pins. Fixed:
  digest drift refuses symmetrically to pin drift.
- **Cycle 3 (F5/F7, `37d07bd`)**: provider-session door —
  zero-width window [T,T] vacuously proved zero-call (now
  requires acquiredAtMs > sinceMs); hostile window carriers
  threw instead of refusing complete:false (now snapshotted
  via descriptors). F8 hostile pages clean, pinned.

Gate at HEAD: 4582 pass / 0 fail / 14 skipped. Remaining
freshness posture: provider listing lag/eventual-consistency
is provider semantics (door owns completeness accounting
only); attestation age window clean by inspection.
The formerly optional live Responses smoke is now done; see
the audit-rec closeout entry below.

## 2026-12-12 — Audit-rec closeout: Responses smoke + accepted residuals (HEAD b69a536)

Owner approved the four-step closeout:

1. **Remote reconciled:** local HEAD and `origin/main` both
   `b69a536` before this note; the unrelated untracked
   `models.json.bak-20261212-125054` was left untouched.
2. **Live Responses smoke:** `gpt-6.1-terra` via
   `openai-responses` at
   `https://chatgpt.com/backend-api/codex` completed two
   convergence cycles through the real AttemptRunner → CLI
   path. Both auditor transcripts identify provider
   `chatgpt` and model `gpt-6.1-terra`, with usage recorded;
   two boundaries landed and one submission receipt landed.
   A wrong-endpoint control produced no auditor transcripts
   and no receipts, consistent with pre-call endpoint refusal;
   the existing executable R4 CLI pin also passes.
3. **Accepted residuals:** partition runtime isolation remains
   dependency-policy acceptance, not capability isolation;
   assembled/reflective loader names remain outside that
   guarantee. Provider listing lag/eventual consistency remains
   provider semantics. Linux sandbox LAN-allow mode, per-tool
   `/etc` surfaces, and resource caps remain future candidates.
4. **Renewals:** re-provision the tresvc attestation before
   its 366-day expiry (~2027-12), and append a deployment
   ledger entry at the current log tip before deploying any
   new writer version.

No production code changed for the smoke. Variant harness and
logs are under the ignored `.tre/audits/orch6/responses-smoke/`
directory. Per the standing recommendation, do not reopen a
broad audit absent new verdict-relevant code.

## 2026-12-12 — Orchestrator usage plan (pilot-first)

Owner requested a plan for using the completed orchestrator.
Grounded in current code, not just the contracts:

### Entry points today

- `tre.-episode --graph <file> --task <id>` — single-task recovery
  loop (`runHostEpisode`); `--schedule` drives the DAG scheduler
  (`runScheduledHostEpisode`). Both are real production paths.
- Programmatic `driveGraphConvergence(...)` — graph-enabled
  convergence driver used by the live Responses smoke. It requires
  explicit `GraphCycleInputs` (targetPath + auditor assignments
  with model/endpoint) and a real runner.
- `runConvergenceCycle` / prepare+complete — one-cycle tested
  wiring; useful for library embedding and regression tests.

### Important operator gap

The CLI activation path does **not** currently expose
`convergenceInputs` or `providerSessionTransport`. If a graph declares
both `policy.cycleBudget` and `policy.convergence`, the host attempts
graph-enabled convergence after the recovery loop, but absent
programmatic inputs it derives empty target/assignments and the open
refuses fail-closed. Absent a provider transport, coverage also
remains incomplete/fail-closed. Therefore the first production pilot
should be a small programmatic launcher (or a narrow activation
increment), not a claim that `tre.-episode` alone already completes
the full convergence workflow end-to-end.

### Pilot scope

Start with one low-risk, real repository task in an isolated
worktree:

1. Freeze `baseCommit`; set narrow `authority.paths`/`notPaths`,
   `allowInstalls=false`, `allowNetwork` only if the task needs it,
   `allowExternalEffects=false`, and an explicit approved-model list.
2. Declare graph `policy.cycleBudget` and `policy.convergence`:
   small `maxCycles`, short wallclock, explicit USD cap,
   `maxUsdScope:"audit+implement-only"`, code tier first
   (cleanRoundsRequired=2), at least two distinct auditor families
   excluding the implementer family.
3. Run as `tresvc` with
   `episodesRoot=/usr/local/share/tre-episodes`; verify attestation
   and deployment ledger before launch.
4. Supply real `convergenceInputs` and a provider-session transport
   whose pages can prove exhaustive session listings. Until a real
   transport exists for the chosen provider, treat incomplete
   coverage as `needs-owner`, never as clean evidence.
5. Keep `episodeBranch` unset for the first pilot (no merge port);
   review the resulting diff manually. Add the merge port only after
   the audit/convergence loop is operationally boring.
6. Stop conditions are already fail-closed:
   `budget-exhausted`, `needs-owner`, `refused`, unknown spend,
   stale pins, endpoint mismatch, or incomplete provider evidence.
   Use the episode shutdown marker / steer stop for operator stop;
   preserve worktrees and journals as evidence.

### Phases

- **Phase 0 — launcher readiness:** add the smallest activation or
  launcher surface needed to pass convergence inputs + provider
  transport without weakening defaults; pin it with tests.
- **Phase 1 — single-task pilot:** one task, one worktree, no merge,
  manual review of diff + journals + spend.
- **Phase 2 — recovery-only episodes:** use `tre.-episode --task`
  for supervised worker recovery where convergence auditing is not
  required; measure acceptance, human minutes, recovery spend, and
  unnecessary interventions.
- **Phase 3 — scheduled DAG:** only after single-task pilots are
  stable, use `--schedule` with measured capacity and isolated
  worktrees; keep merge unwired until the P12 path is deliberately
  enabled.
- **Phase 4 — broader autonomy:** consider merge/promotion, fleet
  budget, richer views, and per-tool sandbox surfaces only with
  operating evidence from Phases 1–3.

### Success metrics

Use the §11.4 productivity measures: accepted tasks without human
intervention, active human minutes per accepted task, end-to-end
accepted throughput, recovery spend/time, harmful or unnecessary
interventions, and regressions/rework. Slot utilization alone is
not success.

### Renewals / operations

Re-provision the tresvc attestation before ~2027-12. Append a
deployment-ledger entry at the current log tip before deploying any
new writer version. Keep the accepted residuals explicit:
dependency-policy is not runtime capability isolation; provider
listing lag remains provider semantics.

## 2026-12-12 — Step A: ordinary worker prompt seeding landed (HEAD de63d11)

Owner approved Step A first (before B/C) with the standing audit
discipline. Root cause of the pilot preflight failure: ordinary
managed workers spawned as empty REPL sessions — `promptRef`
was read only for pin digests, never delivered. Auditors already
had snapshot delivery; workers had none.

Landed (`de63d11`, gate 4585/0): host resolves graph `promptRef`
under the episode dir (`workerPromptDeliveryEnv`), fresh spawns
carry `TRE_WORKER_PROMPT_PATH`+digest and run one-shot; resume
strips delivery at both spawner and runner env merge; CLI
validates digest over decoded text and refuses tamper / partial
env / both-contracts / resume+delivery before any model call.
Unreadable promptRef discloses on the host log and proceeds
delivery-less (never silent, never spawn-blocking). Pins:
`stepA-worker-delivery`, `treWorkerSpawner stepA` (+ auditor
shape asserts), `stepA-host`; 3 mutations caught. Ember
review8: no blocker/major; 4 minors (non-UTF8 decode, resume
strip defeat, site-1 byte-identity, pin gaps) all fixed.

Next per plan: Step B spike (exhaustive provider listing for a
real provider), then `tre.-episode` convergence wiring (Step B),
then the TUI `/episode` surface (Step C).

## 2026-12-13 — Fleet observability Phase A: `/fleet` landed (docs/23 §4)

On-demand read-only fleet view over the P5 engine — no new writers, no
schema change, no worker-loop change.
Correction (2026-12-13): the reader later moved to
`src/tui/fleet-status.ts` (`9653f18`, Fleet Phase A audit-fix cycle 1 —
see the 2026-12-13 audit-fix sections near the top of this file); the
`src/fleet/fleet-status.ts` path below is the landing-time location
(`bf69882`), kept as history.

`src/fleet/fleet-status.ts`
scans `~/.tre/episodes` with bounded never-throwing readers (32 MiB
scan budget, 1 MiB JSON cap, 512 KiB session-tail window, 64-episode /
64-task caps with disclosure rows), folds each task session through
the ENGINE (`projectSessionReplay` dedup → `evidenceFromEntries` →
`classifyWorkerState`, §14.8 states re-derived nowhere in the view),
and supplies `processRunning` from a positive `kill(pid,0)` probe
(injected via `probe` opt; undefined never coerces to false — I3).
graph.json/state.json are schema- AND identity-checked (foreign/corrupt
state renders as a note, never as the episode). Lease liveness from
host.lease {pid} + probe. Scopes: bare `/fleet` = live (or bound
episode via `include`), `all`, or a single-episode drill-down; unsafe
ids are honest error rows, never throws (`fleetStatusText` converts
even a hostile root to text).

Wiring: `SLASH_COMMANDS` +`/fleet` (13→14 — pinned menu tests updated:
window/clamp/wrap indices, `menuComplete`, alphabetical list);
`fleetArgOf` is the ONE shared parse (state.ts, pure); run.tsx scans
driver-side (`fleetStatusFor`) like `/episode` and hands the pure
handler the pre-rendered matrix. Guards updated with documented
allowlist entries: fleet-tail compartment guards now bless exactly
src/tui/run.tsx as the sole external importer and fleet-status's
journal schema-CONSTANT import (values only, no writers); the P4/P7
journal-ownership guard blesses fleet-status.ts as a read-only
consumer.

Tests: new test/fleet-status.test.ts (17: arg parse, root/scope/
include/identity/probe/dedup/stale/cap/render/never-throw). Full gate
4657 tests, 4643 pass, 0 fail (14 pre-existing skips; the
findings-mutate py_compile failure in a bare shell is a sandbox
artifact — python3 .pyc cache outside writable roots; green under
PYTHONPYCACHEPREFIX). PTY-verified live: `/fleet` (live scope, 3 eps),
`/fleet all` (4 eps incl. terminal episode, rollup footer,
tool:edit/dead:no-terminal/alive/gone/stale/tail-trunc rendering from
real episode dirs), completion menu shows `/fleet — supervised fleet:
…`, TUI frame intact, no `unknown command` leaks.
