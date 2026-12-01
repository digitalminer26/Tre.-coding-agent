# G1 step 5 (`faults.ts`) — convergence audit evidence

Scope: the four required convergence cycles over the step-5
implementation (`src/findings/faults.ts`: NDR-g ONLY-list + mint
eligibility, NDR-h identity/exclusion, NDR-o drift-resolution
operator, NDR-l terminal-state classification + state-class
membership, NDR-v effect-binding exception, cycle classification,
and the step-4 `blocksEdge`/`failingCheckOfCode` seam semantics).

Evidence commands (this tree, at close-out):
- build: `npx tsc`
- suite: `node --test dist/test/findings-faults.test.js`
- full gate (baseline + attribution + sweep): `sh scripts/findings-gate.sh`
- sweep alone: `python3 scripts/faults-mutate.py`

## Cycle 1 (substantive) — `terminalStateOf` masking precedence probed

Question raised while probing for untested paths: when a DISPOSED
damage-kind fault and an UNDISPOSED `intake-refusal` fault coexist,
the damage branch returns `terminal-by-damage` before the
intake-refusal branch is reached. Was this a bug or the spec?

Determination: **spec-correct, pinned — not fixed.** The NDR-l
precedence rules (`docs/11` §14.10.0 as mapped in
`g1-implementation-mapping.md` and restated in `faults.ts`) scope
rule 3 ("open refusal ⇒ readjudication-owed") to the case with **no
damage kind standing**: record-existence of a damage-kind fault is
itself the damage condition, and its disposition (open ⇒
`terminal-by-damage` unretired; withdrawn ⇒ retired) decides the
terminal state. The open refusal condition is NOT lost — it remains
owed through its own class-O item at the disposition fold (that is
where NDR-m lives); `terminalStateOf` classifies the ACT's terminal
state, not the ledger's outstanding obligations. Empirically
confirmed by probe before deciding:
`{damage disposed} ∪ {intake-refusal open}` ⇒
`{"state":"terminal-by-damage","claimRetired":false}`.

Also probed: multi-refusal disposition dominance — with mixed
refusal dispositions, `withdrawn` dominates (`readjudication-owed`,
class B) because a withdrawal still owes re-adjudication; a
`refiled`-first preference would wrongly reach
`terminal-by-disposition`. Spec-correct as implemented.

Added pin-tests (`test/findings-faults.test.ts`):
- `ndr-l pin: damage standing MASKS the intake-refusal branch
  (precedence rule 2 > 3)` — includes the withdrawn-damage-retires
  case proving the readjudication branch is unreachable under
  damage standing.
- `ndr-l pin: MIXED intake-refusal dispositions — WITHDRAWN
  dominates refiled`.

Added mutants (`scripts/faults-mutate.py`):
- `terminal-damage-mask-open-refusal-on` (damage branch gated on
  all-refusals-disposed — kills: the mask pin-test).
- `terminal-refusal-refiled-prefer-off` (withdrawn-lookup replaced
  by refiled-lookup — kills: mixed pin-test).
- `terminal-refusal-refiled-dominant-on` (refiled presence suppresses
  the withdrawn lookup — kills: mixed pin-test).

## Cycle 2 (substantive) — totality helper + NDR-o liveness probed

`unclassifiedConditions()` (the §14.12.2/NDR-q totality check over
the registered canonical-condition set) was covered only by its
green assertion — no mutant proved the guard was live. Added
`totality-guard-true-off` (guard replaced by `if (true)` — the
"offending" set becomes everything, killing the empty-result
assertion). The helper's logic is a three-way class check over
`conditions()`; with the guard's liveness pinned, no further gap.

NDR-o `driftResolution`: every guard had a mutant except the
`view.newAct === null` refiled-binding check. Added
`drift-newact-null-off`; the sweep kills it at the BUILD step
(`killed (build)` — TS18047 strict-null: the downstream
`view.newAct.effectApplied`/`.claim` reads refuse to compile
without the guard), not by a runtime assertion. The check is
therefore compiler-enforced and its behavior additionally covered
by the existing `newAct does not resolve` runtime vector (which
passes the same input against the pristine source). No behavior gap
found; no fix needed.

Suite state after cycles 1–2: faults suite 38/38 pass; sweep
**55 mutants, 55 killed, 0 survived**.

## Cycles 3–4 (clean) — zero source changes, gate green twice

`sh scripts/findings-gate.sh` run with an unchanged tree (verified
by `git status` before and after each run — only the step-5 files
and the gate wiring present, nothing mutated in place):

- Clean cycle 1: `gate-exit=0`; sweep tail
  `MUTATION SWEEP: 55 mutants, 55 killed, 0 survived`.
- Clean cycle 2: `gate-exit=0`; full findings gate `# tests 524 /
  # pass 524 / # fail 0`; `ALL MUTANTS KILLED (baseline green,
  every kill attributed)`; `MUTATION SWEEP: 55 mutants, 55 killed,
  0 survived`.

Two consecutive clean cycles with zero source changes — the
convergence criterion is met. (Raw logs: `tmp/converge-clean1.log`,
`tmp/converge-clean2.log`; `tmp/` is gitignored, the claims above
are reproducible with the commands at the head of this doc.)

## Honesty notes

- The sweep's kill classifications are per-mutant failing-suite
  results (the runner reruns and attributes); no timeouts were
  recorded in the 55-mutant sweeps cited here.
- The masking-precedence determination cites the register mapping;
  if a future register round re-scopes rule 3, the pin-tests fail
  loudly by construction (that is their purpose).
