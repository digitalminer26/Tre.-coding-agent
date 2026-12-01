# g1s5 audit-fold WORK ORDER — worker: gpt-6.1-terra (you)

You are the IMPLEMENTER this round (the owner directed that you, the
auditor of record, fix the findings you filed). Repo: current working
directory (the Tre.-coding-agent workspace, HEAD `969f5c8`). You
already audited this code — fix F1–F4 exactly as scoped below.

READ FIRST (in this order):
1. `docs/audits/g1s5-terra-audit.txt` (your own report),
2. `docs/audits/g1s5-terra-audit-triage.md` (the harness triage —
   binding scope decisions below),
3. the normative register passages: `docs/11-orchestrator-schema.md`
   NDR-l (the precedence-by-kind expansion near lines 5320–5375),
   NDR-o (§14.10.3 op entry, the drift-resolution text), NDR-m
   (class-O finalization),
4. `src/findings/faults.ts`, `test/findings-faults.test.ts`,
   `scripts/faults-mutate.py`.

SCOPE — you may modify ONLY these files:
- `src/findings/faults.ts`
- `test/findings-faults.test.ts`
- `scripts/faults-mutate.py`
- `HANDOFF.md`
- `docs/audits/g1-faults-convergence.md` (append a fold section only)

## F1 — `driftResolution`: enforce laterness + filing-kind (fail-closed)

`ResolutionTargetView.newAct` gains two REQUIRED verified-fact
booleans the operator (a future log-replaying fold) must supply:
- `isAuditFiling: boolean` — the named act is replay-derived to be an
  `audit-filing` act;
- `laterThanRefusedAct: boolean` — its log position is strictly
  after the refused act's position.

`driftResolution` returns `"drift-resolution-mismatch"` for a
`refiled` resolution when `newAct` is present but either fact is
false, and the JSDoc states the view-shape now makes lateness and
filing-kind unverifiable-by-omission (missing fields ⇒ the object
fails the type). Update the JSDoc list of codes accordingly. Pin
tests (all must refuse): newActId naming the refused act itself
(`laterThanRefusedAct:false`), an earlier filing, a non-filing act
(`isAuditFiling:false`); the existing happy paths pass with both
facts true (update test helpers).

## F2 — carry the surviving open fault CONDITIONS (class-O must not be lost)

Register basis (binding, quote it in JSDoc): NDR-l "An
`intake-refusal` fault: open ⇒ class O" (and every kind's open ⇒
needs-owner) — the DAMAGE kinds' precedence-by-kind expansion scopes
EACH FAULT'S OWN effect-state result, NOT the fold's class-O
membership (NDR-m: the class-O items are the UNDISPOSITIONED fault
conditions). So an act may be `terminal-by-damage` while a distinct
OPEN fault still carries its O item at the finalization fold.

Contract:
- `TerminalStateResult` gains `openConditions: readonly string[]` —
  every UNDISPOSED fault's identity (its `failingCheck`; for the
  eventful `intake-refusal` use `failingCheck + ":" + refusalRecordId`
  — but failingCheck alone is acceptable if you document the
  collision), in fault-array order. Invariant (assert in a test):
  `state === "open"` ⇒ `openConditions.length >= 1`.
- `stateClassMembership` returns `"O"` whenever
  `r.openConditions.length > 0` (the existing option flags keep
  their meaning for their own axes; document the new dominance).
- REPLACE the two masking pin tests (`damage masks open
  intake-refusal…`) with register-conformant vectors: the STATE
  remains `terminal-by-damage` (the damage kind's own result — its
  bytes are never evidence) AND `openConditions` carries
  `intake-refusal` AND membership is `"O"`. Keep the withdrawn
  dominance test (it stays valid: all faults disposed ⇒ empty
  conditions).
- Add mutants: dropping/suppressing the openConditions walk;
  membership ignoring openConditions — and make sure tests kill them.

## F3 — HANDOFF seam wording (accuracy only)

Edit the seam bullet in the g1s5 entries: the existing test is the
SEAM CONTRACT (module-level singleton ≡ fresh instance — state
leakage), NOT the fold-side fake-vs-real differential, which is
EXPLICITLY DEFERRED to fold fault-consumption wiring (step 6+). No
claim may imply the differential ran. (Also fix "fold.ts (which
models only the lineage fold)" — fold.ts carries effectException +
finalization.)

## F4 — close the sweep-coverage gaps

Add mutants + pinning tests: log/draft class-coupling near-misses
(log-only + draft-only; the mixed one already exists),
`isTerminalEffectState` false→true, and one per detection-guard
class that currently shares `cycle-classify-order-off` only if
cheaply expressible (do not contort the script). Update the sweep
count claims in the convergence doc's fold section to the true
number after your changes.

## ACCEPTANCE GATE (all must pass; run them yourself, in order)

1. `npm run build` — clean.
2. `npx vitest run test/findings-faults.test.ts` — all pass.
3. `python3 scripts/faults-mutate.py` — exits 0, every mutant killed
   (it mutates+restores `src/findings/faults.ts` via a journal).
4. `sh scripts/findings-gate.sh > /tmp/gate1.txt 2>&1; echo $?` →
   0, and a SECOND run → 0 (no source changes between runs).
5. `git status --short` — ONLY the five scoped files modified.
6. After step 3, re-run step 2 to prove the sweep restored the
   source (the harness will `git diff` against your work).

Do NOT `git commit` or `git add` — the harness reviews and commits.
Do NOT reformat or touch files outside scope. If a register passage
contradicts this work order, THE REGISTER WINS — record the
contradiction in the convergence doc fold section instead of
forcing the change.

FINAL REPORT (last lines of your run): the acceptance-gate results
(each command + outcome), the new mutant count, files changed, and
any place you deviated from this work order with the register
citation that forced it.
