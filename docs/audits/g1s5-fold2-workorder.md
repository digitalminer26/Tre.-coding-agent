# g1s5 fold-2 WORK ORDER — worker: gpt-6.1-terra (you)

You filed (as round-2 auditor) two majors against your own fold; the
owner directed you to fix them. Repo: working directory, HEAD
`52815e3`. Round-2 report + binding triage (fix shapes already
register-checked by the harness):
`docs/audits/g1s5-fold-audit-round2.txt`.

READ FIRST: round-2 report (M1/M2 + your own "fix direction"
paragraphs), the triage section, `src/findings/faults.ts`
(`ActFaultView`, `faultIdentity`, `terminalStateOf`,
`ResolutionTargetView`, `driftResolution`), its test file,
`scripts/faults-mutate.py`.

SCOPE — modify ONLY:
- `src/findings/faults.ts`
- `test/findings-faults.test.ts`
- `scripts/faults-mutate.py`
- `HANDOFF.md`
- `docs/audits/g1-faults-convergence.md` (append a fold-2 section)

## M1 — eventful condition identity (NDR-h + NDR-m)

`ActFaultView` gains the components `faultIdentity` needs, mirroring
the existing mint-gate shapes:
- `actId: string` — the fault's act (the caller scopes per-act today;
  carrying it makes the condition identity self-describing and
  cross-checkable against the fold's act).
- `refusalRecordId: string | null` — REQUIRED non-null iff
  `failingCheck === "intake-refusal"`, null otherwise (exactly the
  NDR-h `faultIdentity` nullability rule; document the mirror).

`openConditions` becomes `faultIdentity`-shaped strings computed by
the SAME rule as `faultIdentity` (single identity authority — do not
invent a second format): `${actId}|${failingCheck}|${refusalRecordId}`
for intake-refusal, `${actId}|${failingCheck}` otherwise. Update the
JSDoc: conditions are identity-bearing (NDR-h), multiplicity is
array order, consumers MUST NOT dedup (deduping is a consumer defect
for eventful kinds). Where `terminalStateOf` validates its input
today, reject-or-ignore is your call ONLY if documented; preferred:
no new validation axis (the mint gate owns it) — document that the
view assumes mint-validated records.

Pin tests: two DISTINCT open intake-refusal ids on one act ⇒
`openConditions` has both full identities (multiplicity 2) and
membership "O"; disposing ONE leaves the other's exact identity
standing; the disposed-damage + open-refusal vector now carries the
full eventful identity (update the fold vectors).

## M2 — positive current-live-target fact (NDR-o)

`ResolutionTargetView` gains required
`currentLiveTarget: boolean` — replay-verified fact that the named
refusal is the act's CURRENT terminal-by-refusal standing refusal.
`driftResolution` checks it fail-closed (`!== true` ⇒ refuse) right
after `resolution-target-unknown`; JSDoc code list updated (name the
code you return: `resolution-target-not-live`). Same trust boundary
as the laterness/filing-kind facts: caller-verified, omission fails
the type.

Pin tests: your own round-2 probe as a test — valid+unresolved but
`currentLiveTarget:false` ⇒ refused for BOTH outcomes
(`refiled` and `withdrawn`); every existing happy vector gains
`currentLiveTarget: true`.

## Mutants (honest, non-equivalent) — at minimum

- M1: conditions mapped to `failingCheck` alone (identity downgrade);
  eventful branch of the conditions mapper off (both kinds get the
  short form).
- M2: `currentLiveTarget` check deleted; check weakened to
  truthy-string tolerance ONLY if you add such coercion (skip if
  none).
- Keep all existing mutants passing (source-text drift in MUTS
  entries must be updated in lockstep, as fold 1 did).

## ACCEPTANCE GATE (run yourself, in order; logs under the repo
`.terra-work/` dir — create it, leave it UNTRACKED, never commit it)

1. `npm run build` — clean.
2. `node --test dist/test/findings-faults.test.js` — all pass
   (NOTE: these are node:test suites; the earlier "npx vitest"
   invocation was wrong tooling — do not use it).
3. `python3 scripts/faults-mutate.py` — exit 0, ALL killed.
4. `sh scripts/findings-gate.sh` exit 0, TWICE, no source changes
   between runs.
5. Re-run step 2 after step 3 (sweep restoration proof).
6. `git status --short` — ONLY the five scoped files (plus
   untracked `.terra-work/`).

Do NOT `git add`/`git commit`. Do NOT touch other files. Register
contradicts this work order ⇒ REGISTER WINS — record it in the
convergence fold-2 section instead of forcing.

FINAL REPORT: each gate command + outcome, new mutant count, files
changed, deviations with register citations.
