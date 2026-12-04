# G5 implementation mapping — §14.14 rules → code sites → test vectors

**Status: DRAFT v0 for owner review (pre-implementation); mapping-audit
cycle 1 NOT YET DISPATCHED.** This doc is NON-NORMATIVE mapping/audit
material: it is not a canonical expansion site of any §14.14 rule, and it
mints no P13 exchange; where it and §14.14 disagree, the schema governs
(doctrine 2). Contract ground truth:
`docs/11-orchestrator-schema.md` §14.14 (G5 finding partitioning, draft
v38, 2026-11-29; all three O-G5 decisions RATIFIED 2026-11-22 per
`docs/audits/o-decisions-ratification-v36.md` — O-G5-1 strict unscoped
default (standing re-open trigger → loose surface-overlap variant),
O-G5-2 file granularity (below-file parallelism only via a proven
merge-layer), O-G5-3 mandatory scope-escape gate with NO wave-void and
the same-norm re-verify condition DECLINED), plus the
shared interfaces §14.7 (episode authority), §14.10.1 (`scopeRefs` wire
field, G1-shipped opaque carry), §14.10.3 (owner-act op enum —
`scope-escape-resolution`, `scope-escape-waiver`,
`dispatch-authorization-drop`, `deferral-loop-disposition` all shipped),
§14.12.3 (history-integrity-fault shared definition, faultKind
`disproven-authority`), §14.12.4/4b (verdict `partitionSnapshotId`/
`partitionDigest`, cycle event ordering rule, §14.12.4b item 6). This is the same Mode B pattern
the owner approved for G1 on 2026-11-22: every canonical rule gets a
named code site and a named test vector BEFORE code lands, because the
G1/G2–G5 contract audits repeatedly found text-vs-intent divergence.
Implementation order after G1 is **G5 → G2 → G3 → G4 (§14.15)**; G1
closed 2026-12-03 at `a7957e0` (steps 1–9, mapping doc CLOSED CLEAN ×2).

## Ground rules

- Module home: **`src/partition/`** (new), importing G1's shipped
  primitives — `findings/records.ts` (envelope + closed vocabularies),
  `findings/s5log.ts` (the append primitive; G5 appends ride the SAME
  single-writer log API, no second authority), `findings/fold.ts`
  (`canonicalJson` / `digestOf` — the scope digest reuses the canonical
  serializer, §0.7). Test home: `test/partition-*.test.ts` (node --test,
  reference-model vectors, same discipline as `findings-*.test.ts`).
- **Contract-island posture (G1 precedent, `cure.ts` 115–126):** git and
  the filesystem are reached ONLY through injected adapters (interfaces
  below); the pure modules never import `child_process`. Every adapter
  answer that cannot be verified is fail-closed. Replay never re-runs an
  external observation — it consumes the durable record (the G1
  witness rule, applied to the delta gate and the bundle checks).
- **Rule ids:** G5's register IS §14.14's body text — no NDR table
  exists. This doc mints **GR-a … GR-o** as grep-mapping ids (each row
  below cites its §14.14 home clause; where a paraphrase and §14.14
  disagree, §14.14 wins and the row is corrected, never the code).
  Every site carries a `// GR-x` comment; a selfcheck (Q4) enforces each
  GR id appears in ≥1 site and ≥1 test name.
- **DEFERRED vectors, not adapted vectors** (G1 Q3 rule): a vector that
  tests behavior owned by a later workstream (boundary append, quiesce,
  verdict evaluation = G3; worker spawn/merge = P9/P11/P12) is marked
  DEFERRED and tests only the G5-side predicate/record — never a stub of
  the other workstream.
- **Ownership boundary (§14.14.7):** G5 decides which groups may run at
  once, produces the snapshot/authorization records, and answers the
  escape-gate and disposition questions. It does NOT spawn workers,
  integrate candidates, evaluate boundaries, or append boundaries — the
  orchestrator (future wiring) and G3 consume G5's outputs. Sites that
  "refuse" return a refusal verdict + evidence; the CALLER performs the
  refusal.

## Proposed module layout

| file | contents | GR coverage |
|---|---|---|
| `src/partition/scope.ts` | pure path layer: `validateScopeRefs` (repo-relative, no absolute, no `..` segments, no glob chars, optional `#anchor` suffix — §14.14.1; **closes the G1-deferred item: `intake.ts` line ~2242 switches from opaque `string[]` carry to calling this**, seam noted below the table); canonicalization (repo-relative, `.`-normalized, case-sensitive, anchor-stripped); `pathOverlap` (file granularity, dir-prefix containment both directions); `canonicalUnion` + wildcard `["*"]` handling; `intersectAuthority` (§14.7 episode scope — partition NEVER grants authority, absence ≠ permission) | GR-a, GR-d |
| `src/partition/groups.ts` | interaction graph over open `code-fix` findings: edge iff path overlap OR same `affectedNorm` (identical `doc` AND `anchor`); connected components (union-find, deterministic member/group ordering); within-group serial order = intake order; unscoped (`scopeRefs:[]`) edges to every other finding → the one serial group (§14.14.3) | GR-b, GR-c |
| `src/partition/snapshot.ts` | the `partition` record builder+validator: wave-start position obligation (appended before the cycle's first fix dispatch — §14.12.4b item 6, ORDERING is the caller's contract here, G5 validates shape+membership); membership over the durable log prefix at `computedOverRecordId` from FILED `audit-finding` records (filing, not receipt); `windowOf` eligibility fence; groups[] with canonical scopes; `partitionDigest` = digest over canonical serialization | GR-j |
| `src/partition/authorize.ts` | dispatch-time revalidation (drop closed/rejected/held members, skip events), the RETAINED-SET SCOPE FUNCTION (any unscoped retained member ⇒ `["*"]` ∩ authority, else canonical union ∩ authority — empty-union trap unreachable by construction), `dispatch-authorization` record builder+validator (one per dispatch, latest governs, re-dispatch revalidates, `dispatch-authorization-drop` op consumption), `partitionDigest`/`authId` binding helpers incl. `scopeDigest` (v6 c4-M5: digest over the authorization record's canonical serialization with the `scopeDigest` field EXCLUDED, version `tre-scope-digest/1`, bound with the record's id) | GR-d, GR-k |
| `src/partition/escapes.ts` | `scope-escape` durable event + `scope-escape-resolution` + `scope-escape-waiver` matching validation (escapeId exists & unresolved, taskId/authId equality, owner authority §14.7 — mismatches refused at intake); the three-state fold per escape (`open`/`resolved`/`waived`) replay-derived; the episode-global obligation predicate (`boundaryNeedsOwner(escapeLogPrefix)`); own-round-forever-unclean is the CALLER's recorded fact — this module reports it, never rewrites; disproven-authority detection hook (invalid privileged record in prefix ⇒ report `disproven-authority` for G3's §14.12.3 machinery to open the fault) | GR-i |
| `src/partition/escape-gate.ts` | the MANDATORY pre-integration gate: consumes a `TaskDeltaIfc` classification of `git diff --find-renames <taskBase> <taskTip>` (rename/add/delete/mode/type/gitlink entries; unresolvable/ambiguous renames classified OUT-of-scope, conservative) and the governing authorization; verdict `pass {taskTip, taskTipTree, taskTipParents[], taskBase, scopeDigest}` or `refuse scope-escape {paths, evidenceRef}`; base-equality check (taskBase MUST equal the cycle's declared base — verified, not assumed); identity re-verification helper for integration (presented commit's object id/tree/recorded parents vs the gate record; a NEW commit whose parent is T is refused — merge-tree consumes T itself; `candidate-substitution` predicate) | GR-e, GR-f |
| `src/partition/retention.ts` | the RETENTION LANE (named component, single-writer through the same S5 append API — v11 c9-B-seam): per-episode ref obligation (`refs/tre/task/<episodeId>/<taskTip>`) with retention domain through the replay horizon; `BundleIfc` (create prerequisite-free v3 bundle, isolated-store verify); the five closure checks (1)–(5) incl. FULL RECURSIVE REACHABILITY in an isolated store (no alternates), gitlink mode `160000` classified BEFORE presence checks ⇒ archival REFUSAL naming the tree path (D3-a), resource bounds `maxArchiveBytes`/`maxArchiveObjects`/`maxArchiveWalkBytes`; publication (§14.12.3 write-temp→fsync→rename-excl→fsync) BEFORE the `task-tip-archived` record, prune only after durability + sha256 re-verify; replay verification path (no ref ⇒ load bundle, re-run (1)–(4)+(5), ANY failure ⇒ `task-tip-lost` fail-closed) | GR-g, GR-h |
| `src/partition/deferral.ts` | the receipt lifecycle state machine (`open → deferred (nonterminal) → filed XOR refused`), `submission-deferral` builder+validator (chain linearity: `deferralOf` predecessor rules, `deferral-branch` refusal, backwards/same-window refusal), generation machinery (reset heads, `resetOfLoopId`, one reset head per loop record, active-generation derivation, stale-direction invalidation `stale-deferral-lineage`), terminal-outcome binding (`viaDeferralId` names the ACTIVE tail), forward settlement + carried-forward obligation (v15), `deferral-loop` record as the SOLE trigger of the frozen state, laundering cap = `maxConfirmingCycles + 1` records since the last reset head, the two-exit rule via the §14.10.3 op vocabulary (`close-terminal-outcome`/`grant-new-window`/`waive-receipt` — consumption-bound), the three race vectors (reset vs settlement, waiver vs directed drain, second loop after reset), and the clean-predicate inputs: `owedWorkInWindow`, `blocksClean` (any deferred receipt — one or ten), standing-note derivation. Boundary/quiesce CONSUMPTION vectors are DEFERRED to G3 | GR-l, GR-m, GR-n |
| `src/partition/inventory.ts` | the G5 condition/kind closure: the eight G5 record kinds shipped in `findings/records.ts` (seam below), every refusal class named in §14.14 (`scope-escape`, `task-tip-lost`, `candidate-substitution`, `deferral-branch`, `stale-deferral-lineage`, archival-refusal shapes), the escape-obligation + deferred-receipt conditions registered into the SHARED canonical condition list (G1 c5 m1 seam), totality test — every §14.14 normative decision point maps to exactly one site here or in a module above | GR-o + totality |
| `findings/records.ts` (EDIT, not new) | extend `RECORD_KIND_CLOSED_SET` with `partition`, `dispatch-authorization`, `submission-deferral`, `deferral-loop`, `scope-escape`, `scope-escape-resolution`, `scope-escape-waiver`, `task-tip-archived`; wire shapes for each (§14.14.4/4b/5 field lists), provenance rows in the RECORD_KIND_CLOSED_SET PROVENANCE block. SHAPES ONLY — behavior stays in `src/partition/` | GR-j/k/l/i (wire) |

**Intake seam (G1-deferred, closed in step 1):** `intake.ts` carries
`scopeRefs` opaquely today ("G5 semantics DEFERRED", `intake.ts` ~6 and
~2242). Step 1 lands `scope.ts#validateScopeRefs` AND flips intake to
call it, with the intake row's vectors updated (`scopeRefs` shape-only
vectors become real-validation vectors: absolute path / `..` / glob /
non-string each refused at intake). This is the only `src/findings/`
behavioral edit G5 makes.

## Per-rule mapping (GR-a … GR-o)

| rule | obligation (paraphrase; §14.14 governs) | primary site | test vectors (names) |
|---|---|---|---|
| a | `scopeRefs` closed-shape validation at intake: repo-relative paths, optional `#anchor`, no absolute, no `..`, no globs; empty array legal-but-conservative; additive amendment to §14.10.1 | `scope.ts#validateScopeRefs` + `intake.ts` flip | `gr-a-absolute-refused`; `gr-a-dotdot-refused`; `gr-a-glob-refused`; `gr-a-anchor-accepted`; `gr-a-empty-legal` |
| b | interaction = file-granular path overlap (prefix containment) OR shared `affectedNorm` (same doc+anchor); groups = connected components; serial in group (intake order), parallel across groups ≤ `maxParallel`; anchors are NEVER a below-file license | `groups.ts#buildGroups` | `gr-b-prefix-overlap-serializes` (`src/` vs `src/x.ts`); `gr-b-same-file-diff-anchors-serialize`; `gr-b-shared-norm-joins`; `gr-b-transitive-join` (component closure); `gr-b-deterministic-order` |
| c | unscoped finding interacts with EVERY open finding → one serial group; dispatched whole-repo authorized (`["*"]`), strictly serial, integrated ALONE last, recorded `"scope":["*"]` so the gate sees the widened explicit authorization, never an accidental empty allowlist | `groups.ts#unscopedCollapse` + `authorize.ts` wildcard branch | `gr-c-unscoped-collapse-one-group`; `gr-c-wildcard-not-empty-allowlist`; `gr-c-alone-last-flag` |
| d | canonical scope = anchor-stripped canonicalized union, dir-prefix authorizes subtree; EFFECTIVE authorization = partition scope ∩ §14.7 episode authority (intersection, never grant); `["*"] ∩ episodeScope`; episode scope too narrow ⇒ dispatch refused + owner asked, never widened as a partition side effect; S3 disjointness check is advisory planning signal only | `scope.ts#canonicalUnion/intersectAuthority` + `authorize.ts` | `gr-d-intersection-narrows`; `gr-d-star-intersect-authority`; `gr-d-narrow-refused-not-widened`; `gr-d-canonicalize-case-sensitive` |
| e | MANDATORY escape gate on the BASE-TO-TASK-TIP delta pre-integration (never the merge result — both wrong bases are named in v4); delta includes rename endpoints/additions/deletions/mode/type/gitlink, ambiguous renames OUT-of-scope (conservative); must be ⊆ effective authorization; unreadable tree / ambiguous classification ⇒ refuse `scope-escape` fail-closed; the gated tip sha/tree/parents/base/scopeDigest bind the CAS — a moved tip RE-RUNS the gate, never inherits a pass | `escape-gate.ts#gateTaskDelta` | `gr-e-clean-second-task-not-flagged` (the c2 false-refusal counterexample); `gr-e-escape-hidden-by-other-landing` (the c2 concealment counterexample — checked against the TASK delta, not head); `gr-e-ambiguous-rename-out-of-scope`; `gr-e-tip-moved-reruns-gate`; `gr-e-base-mismatch-refused`; `gr-e-gitlink-in-delta-refused` |
| f | no silent rewriting: integration verifies the GATED COMMIT ITSELF (object id = recorded sha, tree = recorded taskTipTree, recorded parents unchanged; merge-tree consumes T; a NEW commit whose parent is T is an unchecked object, refused); `candidate-substitution` on rebased/amended/re-created task commit; `scopeDigest` over canonical serialization EXCLUDING the `scopeDigest` field, `tre-scope-digest/1`, bound with record id; history rewriting between gate and integration re-runs the delta gate | `escape-gate.ts#verifyGatedCommitIdentity` + `authorize.ts#scopeDigestOf` | `gr-f-child-of-T-refused`; `gr-f-tree-mismatch-refused`; `gr-f-substitution-refused`; `gr-f-digest-excludes-self-field` (computable + stable); `gr-f-rewritten-tip-regates` |
| g | object retention: per-episode ref from gate until integration/abandon, domain EXTENDS through the last replay depending on the gate; migration requires the ONE accepted archive form — prerequisite-free v3 git bundle; closure checks (1)–(5): header/tip match, recorded-identity presence, parent-list resolution (root vacuous only if `parents:[]` declared; merge extra parents), FULL RECURSIVE REACHABILITY in a store built from the bundle ALONE (padding tolerated, missing never), bounds; gitlink edge ⇒ archival REFUSAL with the tree path named (ref KEPT, gate stays ref-backed); publication-before-prune with sha256 re-verify; crash windows: orphan blob GC-eligible / ref-present harmless | `retention.ts#verifyBundleClosure/archiveAndPrune` | `gr-g-bundle-prerequisite-refused`; `gr-g-nested-blob-missing-refused` (the c9-M12 vector: passes (1)–(3), fails (4)); `gr-g-root-parents-empty-vacuous`; `gr-g-merge-second-parent-missing-refused`; `gr-g-gitlink-refusal-names-path` (classified BEFORE presence, c13); `gr-g-padding-tolerated`; `gr-g-publish-before-prune` (both crash windows); `gr-g-bounds-exceeded-keeps-ref` |
| h | replay verification: no ref ⇒ load named bundle, re-run (1)–(4) AND (5) against the recorded ids, ANY failure (digest, missing object, header, prerequisite) ⇒ T unreadable ⇒ `task-tip-lost` fail-closed; no ref AND no valid archive ⇒ same | `retention.ts#replayVerify` | `gr-h-replay-reruns-bounds` (the v10 fix: over-bounds blob never sits loadable); `gr-h-no-ref-no-archive-task-tip-lost`; `gr-h-ref-preferred-archive-fallback` |
| i | durable escape event + resolution/waiver records with matching validation (escapeId existing+unresolved, taskId/authId equality, owner authority; mismatches refused at intake); states `open`/`resolved`/`waived` replay-derived; unresolved escapes are EPISODE-GLOBAL: every later boundary needs-owner until a valid resolution; own round stays unclean forever under resolution AND waiver; waiver ≠ resolution (factually unresolved stays); disproven authority ⇒ state recomputes to `open` for later boundaries + `disproven-authority` fault reported to the shared §14.12.3 machinery; blocks CLEAN closure, not boundary existence | `escapes.ts#foldEscapeStates/resolveOrWaive/authorityRecompute` | `gr-i-global-until-resolved` (cycle 1 escape still blocks cycle 3 — the v5 counterexample); `gr-i-own-round-forever-unclean`; `gr-i-waiver-distinct-from-resolution`; `gr-i-mismatch-refused-at-intake`; `gr-i-forged-act-recomputes-open` (fault handoff DEFERRED to G3); `gr-i-boundary-still-appendable` (no deadlock) |
| j | `partition` record: wave-start event appended BEFORE the cycle's first fix dispatch; membership = open `code-fix` set over the full log prefix at `computedOverRecordId`, from FILED records (receipt alone never grants membership); late filings join the next wave via `windowOf`; safety precedence (a filed holder is a holder at every later boundary regardless of deferral); later closures never re-partition an admitted wave; the snapshot is cached-for-speed only, the cache is never an input; restart re-reads, a dispatch with no matching snapshot is refused (log-then-act) | `snapshot.ts#build/validate/recomputeForReplay` | `gr-j-membership-is-filing-not-receipt`; `gr-j-late-filing-next-wave`; `gr-j-two-cycle-budget-dispatches-filed` (the c3 counterexample); `gr-j-recompute-over-computedOverRecordId-only`; `gr-j-closures-dont-repartition`; `gr-j-no-snapshot-dispatch-refused`; `gr-j-safety-precedence-deferral-keeps-holder` |
| k | dispatch-authorization record per dispatch: revalidation drops closed/rejected/held members (skip events, snapshot never rewritten); RETAINED-SET scope function re-run from the retained set (late wildcard drop NARROWS, retained wildcard WIDENS to `["*"]`∩authority, either re-appends — the stale one authorizes nothing); dropped members' paths NOT authorized (touching one is a scope-escape); group dispatches only if every retained member is open `code-fix` and the intersection covers retained scopes — else refused + needs-owner, never silently widened; empty-after-drops ⇒ skipped whole; `dispatch-authorization-drop` owner op consumed one-for-one | `authorize.ts#revalidateAndAuthorize` | `gr-k-drop-narrows-scope`; `gr-k-retained-wildcard-widens`; `gr-k-stale-auth-authorizes-nothing`; `gr-k-dropped-path-touch-is-escape`; `gr-k-empty-group-skipped`; `gr-k-narrowed-needs-owner-not-widened` |
| l | receipt lifecycle `open → deferred (NONTERMINAL) → filed XOR refused`; `submission-deferral` shapes + chain rules (first `deferralOf:null`, successors name predecessor, linear acyclic path, `deferral-branch`/backwards-window refusals, chain position not per-submission singleton); ACTIVE window = chain tail (replay-derived); obligation visibility in EVERY window from origin through tail (standing notes, uncleanness), elapsed/spend stays charged where consumed; one lifecycle (i)–(iv): drain outcome = terminal OR successor, deadline binds the tail's window, no-outcome blocks finalize, terminal receipts never gain successors; terminal binding to the ACTIVE tail + forward settlement with the one named exception (after tail finalization); generations + reset heads + `stale-deferral-lineage`; serialization of the three transitions in the S5 critical section, first-admitted wins; race vectors (i)–(iii); receipt-to-filing lineage `viaDeferralId` end-to-end checkable; deferral never immunizes from refusal classes | `deferral.ts#ReceiptStateMachine/validateDeferral/settleForward/races` | `gr-l-deferral-nonterminal-filed-xor-refused`; `gr-l-branch-refused`; `gr-l-cycle-backwards-refused`; `gr-l-early-terminal-discharges-chain`; `gr-l-forward-settlement-boundary-unchanged` (v15 conformance vector); `gr-l-reset-supersedes-stale-citation` (the v17 counterexample); `gr-l-one-reset-head-per-loop`; `gr-l-race-reset-vs-settlement-both-orders`; `gr-l-race-waiver-vs-drain-both-orders`; `gr-l-terminal-never-gains-successor`; `gr-l-lineage-end-to-end` |
| m | laundering bound: ONE representation (a successor whose append would make chain length > `maxConfirmingCycles + 1` REFUSED at append, counter = `deferralRecordsSince(resetOfLoopId)` — records since the last reset head); `deferral-loop` record in the same critical section as the refusal is the SOLE trigger — replay derives the frozen state from the record, never by counting; while undispositioned: needs-owner, later boundaries unclean (standing note), chain frozen; exactly two exits (terminal outcome discharges; owner disposition via §14.10.3 op vocabulary — `close-terminal-outcome` DIRECTS the next drain (files nothing itself), `waive-receipt` is the ONLY owner route to refuse after freeze (receipt `refused`,`waived:true`+ownerActRef), `grant-new-window` resets on a new head retaining the ORIGINAL receipt, counter restarts only there); retired vocabulary (force-file/force-refuse/reset-chain-with-new-window) rejected at validation | `deferral.ts#capAndLoop/disposeLoop` | `gr-m-cap-is-records-since-reset-head`; `gr-m-frozen-until-disposition`; `gr-m-two-exits-only`; `gr-m-loop-record-sole-trigger` (a chain without a record is NOT frozen — replay must not invent state); `gr-m-retired-vocabulary-refused`; `gr-m-counter-per-generation` |
| n | clean-predicate inputs consume the DERIVED receipt state, never deferral-record counts; any `deferred` receipt ⇒ owed work in `windowOf.cycle` ⇒ that cycle cannot finalize clean; current cycle discharged by the deferral record as evidence; NEVER a CLEAN boundary (least a converged final one) with any receipt deferred; standing note reported by every boundary while nonterminal, cleared at the first boundary after the terminal outcome lands; re-receipting a deferred submission is forbidden (re-admission reuses the original receipt+chain) | `deferral.ts#owedWorkInWindow/blocksClean/admissionReuse` | `gr-n-one-or-ten-block-clean`; `gr-standing-note-clears-after-outcome`; `gr-n-rereceipt-rejected-reuses-original`; `gr-n-boundary-appendable-never-clean` (G3-consumption half DEFERRED) |
| o | §14.14.7 non-goals enforced as test walls: no worker-spawn, no merge, no boundary verdict in any G5 module; integration refusal SHAPE only (the caller enforces); G5 mints no P13 exchange | `inventory.ts` non-goal assertions + `test/partition-scope-boundary.test.ts` | `gr-o-no-child-process-import` (source-scan: `src/partition/` imports only injected adapters); `gr-o-no-boundary-append` (source-scan: no boundary kind constructed); `gr-o-refusals-are-verdicts-not-effects` |

**Trust-basis traceability:** G5 inherits G1's TA-1…TA-5; §14.14 adds
none explicitly, but two obligations are git-trust-shaped and get TA-
style marker comments citing TA-3 (git-object honesty) at
`retention.ts` (the bundle's closure is proven against the bundle alone,
which is exactly the mitigation FOR untrusted stores — the marker notes
the residual: git binary correctness itself) and TA-5 (log-atomicity) at
`deferral.ts` serialization sites (the critical-section claim is the
S5 writer's guarantee). Documentation-grade traceability table in
`test/partition-ta.test.ts`, same shape as `findings-ta.test.ts`.

## Implementation order inside G5 (each step = own commit + tests green)

1. `records.ts` (findings edit: eight G5 wire kinds + provenance rows) +
   `scope.ts` (GR-a/d primitives) + the `intake.ts` scopeRefs flip —
   G1's deferred validation closes here; intake regression suite stays
   green (the opaque-carry vectors get updated in place, marked).
2. `groups.ts` — GR-b/c; pure graph work, no adapters; port the §14.14.2
   examples verbatim as fixtures.
3. `snapshot.ts` — GR-j; membership fold over s5log prefixes with fakes
   (filing-not-receipt, computedOverRecordId replay determinism).
4. `authorize.ts` — GR-d/k; retained-set scope function + dispatch-
   authorization + scopeDigest (digest-self-exclusion test lands here).
5. `escapes.ts` — GR-i; state fold + matching validation + global
   obligation predicate (fault handoff returns the report only).
6. `escape-gate.ts` — GR-e/f behind `TaskDeltaIfc` with a scripted fake;
   both c2 counterexample vectors must fail against a naive
   merge-result implementation (red-for-the-right-reason).
7. `retention.ts` — GR-g/h behind `BundleIfc`; the isolated-store
   closure walk is the heart — c9-M12 vector first; optional real-git
   differential test (skips cleanly where git is unavailable, precedent:
   the 14 existing skips).
8. `deferral.ts` — GR-l/m/n (last pure-state step; depends on snapshot's
   windowOf and the records shapes; the race vectors are the hard ones).
9. `inventory.ts` — GR-o + totality + selfcheck hard-enable (Q4).

Then: G5's own fresh-audit cycle(s) — detached terra, prompt built from
this mapping + §14.14 + the shipped code (Mode C pattern from the G1
steps), to CLEAN ×2, Change Ledger row, per §14.15.

## Open questions for the owner (answer before step 1)

- **Q1 module home:** new `src/partition/` (recommended — G5 is a
  separate compartment riding G1's shipped primitives; keeping it out of
  `src/findings/` keeps the audit surface honest and the §14.14.7
  non-goal scans cheap) vs. growing `src/findings/`?
- **Q2 contract islands:** git/fs reached ONLY through injected
  adapters (`TaskDeltaIfc`, `BundleIfc`; real adapters = production
  wiring OUTSIDE the audited modules, tested by differential vectors) —
  recommended, matching `cure.ts`'s AncestryWalkIfc precedent.
- **Q3 record-kind registry:** extend G1's `RECORD_KIND_CLOSED_SET`
  (recommended — one registry, provenance rows added in the same commit;
  a second closed set violates single-source-of-truth) vs. a
  partition-local kind table?
- **Q4 selfcheck:** add `scripts/g5-gr-selfcheck.mjs` + quality-check
  check 11 (every GR id present in `src/partition/` AND in a test name),
  HARD-ENFORCED once `inventory.ts` exists (step 9), informational
  before — same graduated shape as check 10.
- **Q5 G3-coupled behavior:** boundary/quiesce/verdict CONSUMPTION of
  G5's outputs (clean predicate → boundary append, partitionDigest →
  verdict, needs-owner → finalization) is G3's text; recommended: G5
  ships the predicates + records + DEFERRED-marker vectors ONLY, with
  the consumption sites named in this doc so G3's mapping doc inherits
  them. Confirm no G5 step may stub a boundary append.

## Audit disposition — mapping-audit cycle 1 (NOT YET DISPATCHED)

Prompt pattern: `~/.tre/audits/g5map-c1-terra-kick.sh` (detached
one-shot, read-only tools, terra), against the commit that lands this
doc; closure bar CLEAN ×2 on identical text (G1 precedent).
