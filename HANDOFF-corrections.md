# HANDOFF corrections and current-state note

**Added:** 2026-12-19

**Scope:** additive review note for `HANDOFF.md`; the note does not rewrite
the historical handoff or published release record. Closeout separately
corrects the README example and lockfile metadata as recorded below;
`HANDOFF.md` remains unchanged.

## How to read this note

- References below use the named `HANDOFF.md` section, not a fixed line
  number. Line numbers drift when entries are prepended.
- “Verified locally” means checked against this checkout, its Git history,
  or its local build artifact. The public GitHub release check is identified
  separately below.
- Historical entries remain historical records. Later corrections should be
  read with the relevant entry, rather than silently rewriting that record.

## Verified inconsistencies in `HANDOFF.md`

### 1. The 0.4.10 release entry contains conflicting status statements

Section: **“2026-12-13 — tre-release 0.4.10 (worker prep, NO push/publish)”**

The section says both:

- the release was **“pushed, published”** and verified, with tarball SHA
  prefix `7131d8fc…`; and
- push/publish was **“Not done (orchestrator)”**, with the release still to
  be cut by the orchestrator.

It also contains two different tarball hashes:

- `7131d8fc…` in the published-release paragraph; and
- `d1ff2cdffcb546809a50a4bf7d2823c7e5f39e00006f2990ce5ba9be49884df5` in the
  payload paragraph.

The current local artifact
`.tre/deploy-out/tre-coding-agent-0.4.10-offline.tgz` hashes to:

```text
7131d8fc409b82db6b9c83b2541149bf9edbeb6b554f05d46618b7fcb86edebf
```

Therefore, the `d1ff2cd…` value does not describe the current local artifact.
The local artifact supports the `7131d8fc…` prefix. A subsequent public
GitHub API check confirmed that `v0.4.10` is published (not a draft), and
its `tre-coding-agent-0.4.10-offline.tgz` asset has the same full SHA-256
shown above. The conflicting handoff statements therefore describe the
record-keeping problem, not a missing or mismatched published asset.

The section’s commit sequence is also reversed. The actual ancestry is:

```text
95dab54 release.sh: idempotent resume when the bump already landed
4c826fe Bump version to 0.4.10
755e745 install-tre.sh: canonicalize DEST before the HERE!=DEST move check
```

The handoff instead lists `755e745 → 4c826fe → 95dab54`.

### 2. The Telegram filename correction contradicts itself

Section: **“2026-12-13 — telegram-contention cycle 1 (worker fixes)”**

One paragraph says the example was corrected from `out.$.txt` to
`out.$$.txt` because literal `$.` does not expand. A later paragraph in the
same section prescribes `out.$.txt` and says it was executed verbatim.

The corrected form is:

```bash
f=~/.tre/telegram/out.$$.txt; printf '%s\n' "<message text>" > "$f" && python3 ~/.tre/agent/skills/telegram/telegram.py send "$f"
```

Use a fresh, unique file for each send. Do not reuse a shared `out.txt`.

A related documentation inconsistency existed outside the handoff:
`README.md` told the reader to write `~/.tre/telegram/out.txt`, while
`src/telegram/README.md` correctly required a unique file and gave the
`out.$$.txt` example. The README example has since been corrected to match;
the historical handoff remains unchanged.

### 3. The claimed newest-first chronology is not reliable

Section: **“2026-12-10 — W5 audit of W4”**

Its correction says a date was prepended “for the newest-first chronology.”
The file is not consistently newest-first. Examples include:

- the **“G5 IMPLEMENTATION STEPS 1–2 COMPLETE”** section dated 2026-12-04 is
  followed by a 2026-12-05 section;
- the **“W13 refusal audit findings”** section dated 2026-11-07 is followed
  by a 2026-12-11 section;
- the **“P8 fix cycle 3”** section dated 2026-11-02 is followed by a
  2026-11-03 section, then by another 2026-11-02 section; and
- the **“Step A”** section dated 2026-12-12 is followed by a 2026-12-13
  section.

There is also a second `# HANDOFF` heading before the November 11 entries,
and a **“Current project status (2026-10-25)”** block followed by later
December entries. Use section dates and commit ancestry, not file position,
when establishing chronology.

### 4. One handoff line reference is stale

Section: **“2026-11-02 — P8 fix cycle 3”**, finding **C3-F8**

The correction refers to **“HANDOFF line 10”** for the ledger timestamp
claim. Current line 10 belongs to the unrelated torn-read-protection
discussion in the December 13 hardening entry. The reference should be
treated as a historical line-number reference, not a stable pointer.

## Current-state facts at review time

These are snapshots, not permanent status claims:

- Review time: **2026-12-19 04:25 UTC**.
- HEAD: `ae255c5066e2eeb0160d23413cc6efd6143db3b1`
  (`Bump version to 0.5.1`).
- `package.json`: **0.5.1**.
- `package-lock.json` originally remained at **0.4.9**; during closeout its
  top-level and root-package versions were corrected to **0.5.1**, matching
  `package.json`. Dependency declarations were unchanged.
- The handoff’s last commit is `6e3b99f`; commits `d49c2ee`, `24ef86d`, and
  `ae255c5` came afterward and are not described by the handoff.
- At the review snapshot, the checkout had **11 modified tracked files** and
  the untracked directory `dist.bak-20261215-fleetfix/`. Historical “clean
  tree” statements are not a substitute for a fresh worktree check.
- The current fleet reader is `src/tui/fleet-status.ts`.
  `src/fleet/fleet-status.ts` is absent. The handoff’s fleet section already
  labels the old path as landing-time history; new notes should use the
  current path.

## Corrected guidance for future notes

1. Add corrections in a new dated note or a clearly marked addendum; do not
   alter already published release information as part of cleanup.
2. Cite stable section names, commit IDs, or artifact paths instead of line
   numbers.
3. Mark whether a statement is historical, verified locally, or verified
   remotely. A local tarball alone does not prove the current GitHub release
   contents; the closeout below records a separate public API verification.
4. When recording a commit sequence, use actual Git ancestry (`git log
   --reverse`) rather than the order in which fixes are discussed.
5. Use `out.$$.txt` or another genuinely unique filename for manual Telegram
   sends; never use the shared `out.txt` for concurrent sends. The README's
   former shared-file example was corrected during closeout.
6. Treat the handoff as a chronological work log, not a current-status
   document. Check HEAD, the working tree, and current source paths before
   relying on its status statements.
7. Before adding release metadata, verify `package.json`,
   `package-lock.json`, the tarball hash, and the remote release independently.

## Closeout verification

- Public GitHub release `v0.4.10`: published, not draft; tarball asset size
  **6,126,351 bytes** and digest
  `sha256:7131d8fc409b82db6b9c83b2541149bf9edbeb6b554f05d46618b7fcb86edebf`.
- README manual-send example: corrected to use a unique `out.$$.txt` file.
- Lockfile reconciliation: `package.json` and both lockfile root version
  fields now agree at **0.5.1**; dependency declarations still match.
- Full `npm test`: **4,881 passed, 0 failed, 14 skipped** when run with
  `PYTHONPYCACHEPREFIX="$TMPDIR/pycache-closeout"`. Without that setting, one
  Python compile test failed because this sandbox denied writes to the
  default macOS Python cache; this was environmental, not a test regression.
- `HANDOFF.md` was not modified.
