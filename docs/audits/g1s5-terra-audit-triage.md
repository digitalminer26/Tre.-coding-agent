# g1s5 post-close terra audit — findings + harness triage

Auditor: `gpt-6.1-terra`, detached one-shot (`tre. run --model
gpt-6.1-terra --tools read,bash`), read-only, against HEAD `c700966`.
Prompt: `docs/audits/g1s5-terra-audit-prompt.txt`; raw report:
`docs/audits/g1s5-terra-audit.txt`. Verdict: **2 HIGH / 2 MED / 0 LOW**.

Every finding below carries the auditor's executed repro (all ran
against `dist/`); triage = the harness's register-checked assessment.
Owner decision requested at the foot.

## F1 — HIGH — `driftResolution` does not enforce "LATER filing" or establish liveness

Repro (auditor, executed): `newActId` = the refused act ITSELF,
applied+equal-claim ⇒ returns `null` (accepted), though an act cannot
be later than itself. Register (NDR-o): refiled requires "newActId
naming a **LATER `audit-filing` act** whose filing SUCCEEDED"; the
target MUST resolve to a CURRENTLY LIVE refusal.

**Triage: VALID (partially).** The operator's `ResolutionTargetView`
carries no log-position, act-kind, or verified-liveness fact — the
JSDoc *asserts* "the later audit-filing act" but nothing enforces
it, and there is no production caller that could. The register's
liveness clauses ARE checkable through the view's shape
(`refusal`/`faultInvalid`/`alreadyResolved`); what's missing is
(a) newAct later-than-refused-act, (b) newAct-is-an-audit-filing,
(c) an explicit statement that the view's booleans are
prefix-validated facts the operator trusts by contract.
**Recommended fix (fail-closed, view-only):** add required
`newActIsAuditFiling: boolean` + `newActLaterThanRefusedAct: boolean`
verified-fact fields to the view; missing/false ⇒
`drift-resolution-mismatch`; pin-tests for self-named newActId, an
earlier filing, a non-filing act.

## F2 — HIGH — disposed damage + OPEN `intake-refusal` fault: O-membership lost

Repro (auditor, executed): faults `[effect-record disposed/refiled,
intake-refusal OPEN]` ⇒ `{terminal-by-damage, claimRetired:false}`,
and `stateClassMembership(..., {openUndisposedFault:true})` ⇒
`"none"`. Register: NDR-l "An `intake-refusal` fault: open ⇒ class
O"; NDR-m the O predicate is the UNDISPOSITIONED fault CONDITION;
the precedence-by-kind expansion (docs/11 ~5322–5360) qualifies the
DAMAGE kinds' exclusion and per-kind results but states **no
inter-fault precedence scoping rule 3 away from an open refusal**.

**Triage: VALID as an API gap; the convergence doc over-claimed.**
My convergence-cycle-1 determination ("scoped to no damage kind
standing") does not survive the register text: the per-fault rules
are compatible with the act being terminal-by-damage (damage
kind's own result) WHILE the independent open refusal-condition
carries its class-O item at the finalization fold — but
`terminalStateOf`/`stateClassMembership` collapse the fault set into
ONE state and have no channel to carry the coexisting open
condition, so the O item is lost at every consumer of this API. The
masking pin-test pins a behavior the register does not authorize.
**Recommended fix:** `terminalStateOf` returns
`openConditions: string[]` (undisposed faults surviving the chosen
state); `stateClassMembership` answers `"O"` whenever that list is
non-empty (NDR-m); replace the masking pin-test with
register-conformant vectors; correct the convergence doc; add
mutants for the surviving-condition walk. ALTERNATIVE (owner
call): file a register clarification question instead if the intent
was damage-absorbs-all — the register as written does not say so.

## F3 — MED — HANDOFF seam qualification overstates coverage

**Triage: VALID (docs accuracy).** The seam-contract test (singleton
≡ fresh instance) is NOT the mapping's fold-side fake-vs-real
differential and calling it "PARTIALLY" met overstates it; also
fold.ts already carries `effectException`/finalization logic (the
HANDOFF wording "only the lineage fold" is wrong). The differential
should be explicitly DEFERRED (it needs fold fault-consumption
wiring, a step-6+ site) with accurate description of what exists.
Fix: HANDOFF wording edit only.

## F4 — MED — "55 mutants over every guard/branch" is overstated

**Triage: VALID (evidence accuracy).** Gaps named: no log/draft
class-coupling near-miss mutants (only the mixed one), no
`isTerminalEffectState` mutant, `cycle-classify-order-off` covers
the decision order not each detection guard. Fix: add ~4–6 targeted
mutants + pin-tests, or narrow the claim.

## Coverage limitations the auditor itself flagged (not counted as findings)

- Gate + sweep NOT re-run by terra (it would have to write — its
  read-only contract); the 524/55-55/gate-exit=0 claims were NOT
  independently confirmed by the auditor. My own two clean
  gate cycles remain the only execution evidence (reproducible).
- Sweep restoration after the finally-restore not independently
  verified (same reason; journal + final build check exist).

## Decision requested

- F3, F4: harness can fix now (docs + mutants/pin-tests; no
  semantics change).
- F1, F2: code + test changes per the recommended fixes, or an
  owner ruling on F2's alternative (register clarification
  question instead of code change).
