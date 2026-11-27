# G1 implementation workstream plan — steps 3–9 (fold → inventory)

**Status: DRAFT for owner review; plan-audit round open (gpt-6.1-terra,
detached, `~/.tre/audits/g1ws-c<N>-*`).** This doc is NON-NORMATIVE
planning material: it mints no P13 exchange, expands no NDR entry, and
is not a statement site of any contract rule. Where it (or the mapping
doc) and `docs/11-orchestrator-schema.md` §14.10.0 disagree, **the
register governs** (doctrine 2). The rule→site→vector mapping is
CLOSED (mapping-audit CLEAN ×2 at 47a0530, 9 cycles) and lives in
`docs/audits/g1-implementation-mapping.md` — this plan does not
restate it; it consumes it.

## Why this doc exists (owner directive, 2026-11-27)

Steps 1 (`records.ts` + `s5log.ts`) and 2 (`intake.ts`) are landed,
audited (g1s2/g1s5/g1s6/g1s7 families), mutation-swept, and CI-wired.
The REMAINING workstream — mapping steps 3–9, seven modules — is the
big lift of G1: ~7 implementation modules, each with its own vector
suite, two seam-differential test families, and the step-9 totality
closure. Per the owner directive, a dedicated plan doc is cut for it
and adversarially audited with terra BEFORE implementation starts, on
the same pre-implementation-audit pattern that closed the mapping doc
(CHANGES REQUESTED → fold → confirming CLEAN ×2 on identical text).

## Verified starting state (2026-11-27, this session)

- HEAD `d8bda70`, working tree clean.
- `src/findings/` contains ONLY `records.ts` (1709 L), `intake.ts`
  (2412 L), `s5log.ts` (2206 L). Modules `fold.ts`, `queue.ts`,
  `disposition.ts`, `faults.ts`, `adjudicate.ts`, `recovery.ts`,
  `cure.ts`, `inventory.ts` DO NOT EXIST (verified by `ls`).
- Findings suites green: 286/286 (`node --test dist/test/findings-*`);
  full findings gate with sweep 65/65 mutants killed (last full run);
  `g1-ndr-selfcheck` PASS (22 entries); `contract-check` 40/40.
- Step-1 seams are PRESENT and tested in `records.ts`:
  - `FaultsIfc` (line ~1595) — the step-3/5 fold↔faults seam;
  - canonical condition list + `registerCondition`/`conditions()`
    (NDR-q, line ~1468) with 19 seeded conditions (verified at
    runtime via `conditions().length`) — the step-3/9
    consumer-registration seam;
  - `CureGateProtocolIfc` (line ~1183) — the step-7/8 gate seam;
  - `EFFECT_BINDING_EXCEPTION_CLOSED_SET` (NDR-v, 2 members) +
    `OwnerAct.effectRecordIds` JSDoc: the EMPTY-set fold-consumer
    enforcement is explicitly annotated "ENFORCED BY THE STEP-3 FOLD
    CONSUMER, NOT YET WRITTEN" — step 3 carries it;
  - `KIND_TABLE`, `FaultClass`, hold/repro-run/cure record types.

## The workstream — remaining steps (mapping-doc order, binding)

Each step = own commit family, tests green BEFORE commit, gate per the
"Gate ladder" below. Step numbers, module homes, seam pattern, and
vector names are owned by the mapping doc (rows + step list); this
table adds only execution facts.

| step | module | consumes (must exist) | provides to later steps | NDR coverage | est. lift |
|---|---|---|---|---|---|
| 3 | `fold.ts` + `queue.ts` (same commit family) | `records.ts` (incl. `FaultsIfc` fakes, condition list, exception set) | fold predicates consumed by 4–8; queue.ts NDR-v exclusion clauses land WITH the predicate | l, m, n, r, v | LARGE — lineage fold is the heart; port the schema worked vectors first |
| 4 | `disposition.ts` | 1, 3 (fold's effective-link step-2 for NDR-b discharge) | update-intake legality for 6/7 | b, p, s | MEDIUM |
| 5 | `faults.ts` | 1 (`FaultsIfc`), 3 (fold fakes → real differential test lands HERE) | real fault identity/class for 6–9 | g, h, o | MEDIUM |
| 6 | `adjudicate.ts` | 1, 3, 5 | serialized withdrawal→effect→outcome unit for 7 | d, e, f, i, j | LARGE |
| 7 | `recovery.ts` | 1 (gate seam fakes), 3, 5, 6 | D1=A complete-the-pair against `CureGateProtocolIfc` fakes | k + restart ordering c0/c1a/c1b/c1c, V-g8…V-g13 | LARGE |
| 8 | `cure.ts` | 1, 3, 5, 6, 7 (and `s5log.ts`) | real gate protocol + step-7/8 differential test lands HERE | u, v cure half | LARGE |
| 9 | `inventory.ts` + totality test | 1 (imports condition list), 3, 4, 5, 6, 7, 8 (ALL emitters) | closes the id set → **check 10 flips HARD-ENFORCED** | q | MEDIUM (small code, whole-suite dependency) |

Dependency confirmations (mapping-doc build order, re-verified against
the actual tree): step 3's queue.ts NDR-v caller sites land in the
step-3 family (MAJOR-5 fold); step 5 lands the fold fake-vs-real
differential test; step 8 lands the recovery fake-vs-real differential
test; nothing consumes what a later step defines.

## Gate ladder (per step, then per round)

1. **Per step:** `node_modules/.bin/tsc` clean → new suite green →
   existing findings suites green → full repo `npm test` green →
   commit. (Same discipline that closed steps 1–2.)
2. **Mutation sweep per module:** `scripts/findings-mutate.py` is
   currently SRC-bound to `src/findings/intake.ts` (single-SRC design,
   65-mutant registry — counted via AST). EXTENSION DECISION (owner-visible): follow the
   `compact-mutate.py` precedent — a per-module mutate driver wrapper
   rebinding SRC/DIST/SUITES/MUTS + own journal root + own duplicate-
   name registry — rather than generalizing findings-mutate.py in
   place (the g1s7 arc hardened the latter into a trust anchor; do not
   churn it). Each new module lands WITH its mutant registry, and the
   module's gate script mirrors `findings-gate.sh` tiering (tests in
   npm test; sweep out of it, CI-wired on the same changes-filter
   pattern). This is additive per step 3+; the decision is re-stated
   at each step commit so the owner can veto.
3. **Per audit round (code):** after each step lands, a detached
   terra code-audit of the step commit (fresh session family
   `g1s<step>-c<N>`, read+bash only, `--max-turns 600`) — CHANGES
   REQUESTED findings fixed with kill-pinned probes + mutants before
   the next step starts (the g1s2→g1s7 pattern: majors fixed → sweep
   re-run → HANDOFF entry → next step).
4. **Closure:** step 9 + `ndr-q-totality` green + check-10 hard +
   G1 fresh-audit cycle(s) per §14.15 to CLEAN, Change Ledger row.

## Trust-basis traceability (MINOR-2)

TA-1…TA-5 marker comments land at their enforcement sites as steps
land (traceability table + `test/findings-ta.test.ts` assertion — every
TA cited by ≥1 site — completes at step 9 alongside check-10).

## Standing risks (carried, named)

- **R1 — fold.ts complexity cliff (step 3).** The 4-step lineage fold,
  cycle detection/provenance, effective-tip walk, and the class-O/B
  condition registration surface are the largest single-judgment
  concentration in G1. Mitigation: schema worked vectors ported FIRST
  (red) then implemented; fake-`FaultsIfc` fakes keep faults out of
  step 3's blast radius.
- **R2 — mutation-harness SRC pattern scale-out.** Eight per-module
  journals/drivers multiply the g1s7 residual-risk surface
  (F1/F2 ACCEPTED, do not re-audit). Mitigation: the driver is reused
  UNCHANGED (wrapper rebind only — the compact-mutate precedent);
  journal keys must include the module name (the g1s7-C1-F1
  cross-checkout journal collision class is already fixed for intake;
  new drivers inherit the fix).
- **R3 — step-9 totality flips late.** A condition emitted by step 3
  but registered nowhere fails at step 9, not at step 3. Mitigation:
  the registration interface is live from step 1 and each step's tests
  assert `conditions()` grew exactly as its rows claim (incremental
  self-discipline grep until check 10 goes hard).
- **R4 — docs/11 drift under implementation.** 11,310-line contract;
  steps 3–9 span weeks. If a v36+ fold changes a rule mid-build, the
  affected step re-audits against the new register text before
  landing (register-governs doctrine).

## Audit plan for THIS doc (the plan-audit round, open)

- Auditor: `gpt-6.1-terra`, detached one-shot, fresh session per
  cycle (`~/.tre/audits/g1ws-c<N>-*`, prompt
  `~/.tre/audits/g1ws-c<N>-prompt.txt`, kick `g1ws-kick.sh`,
  read+bash only, no writes to tracked files).
- Closure bar (same as the mapping round): **CLEAN ×2 on identical
  text**; any adopted finding folds in place and resets the clock.
- Question set (cycle 1): plan-vs-mapping/register fidelity (the plan
  must not contradict or restate rule bodies), build-order truth
  against the actual tree, gate adequacy, mutation-harness extension
  decision soundness, estimation reasonableness, freshness.

## Audit disposition — plan-audit cycle 1 (…)

*(open — to be folded on receipt)*
