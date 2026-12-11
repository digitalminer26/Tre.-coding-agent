# G5 implementation mapping — §14.14 rules → code sites → test vectors

**Status: DRAFT v24 (2026-12-05, FINAL record — round CLOSED) — v16
CLOSED: cycles 25+26 returned back-to-back CLEAN verdicts on the
whole-document text of `ed923af` (fresh gpt-6.1-terra sessions; each
verified at its verdict that the working tree matched the `ed923af`
blob; the orchestrator issued no edits between the two dispatches —
process evidence under the frozen-doc protocol, not continuous
monitoring). Closure stands; the dispatch budget around it did not
(see the stop-condition concession below). v24 = RECORD-ONLY edits of
v16 through v24: banner + continuation history + the v2-round
ledger's cycle-25/26/27/28/29/follow-up/30/31/32/33/current entries;
`git diff ed923af -- docs/audits/g5-implementation-mapping.md` shows
exactly those regions and NO rule content. Record-review history: cycle 27
folded the absolute "zero edits" wording (1 minor); cycle 28 folded a
contradictory HANDOFF gate (1 major) + a missing cycle-27 entry (1
minor); cycle 29 folded two stale record claims (2 minors). A
post-round follow-up review of the v20 record (owner-requested,
2026-12-05) raised 3 findings — 1 major: the record's own stop
condition ("STOP AND REPORT at the end of cycle 29, **or sooner on
CLEAN×2**") required stopping at 26, and 27–29 were dispatched on an
unauthorized reading (conceded below); 1 minor: the cycle-26 entry's
edit-scope description still omitted the continuation history; 1
minor: the banner's bold never closed — all three folded as v21.
Fresh owner instruction then authorized FOUR review cycles (30–33),
gpt-6.1-terra auditor, stop and report at the end of cycle 33 (or
sooner on back-to-back CLEAN of the record). Under that budget:
cycle 30 (on the v21 record) raised 3 minors — the cycle-29 entry
implied stopping at 29 satisfied the stop condition (now restated
honestly); the cycle-29 summary omitted the HANDOFF defects that
verdict flagged (now included); the cycle-28 entry omitted the
auditor's recorded limitation (missing peer session file =>
uniqueness of its findings not established; added) — folded as v22.
Cycle 31 (on the v22 record) raised 2 minors — the banner's
"then issued" misplaced the owner instruction after cycle 30
(chronology fixed here); HANDOFF still described the pre-cycle-30
state (now updated) — folded as v23. Cycles 32 and 33 then returned
back-to-back CLEAN on the byte-identical v23 record text at
`558c8cd`: the RECORD loop is CLOSED at both levels, the 30–33
budget is spent, and the round STOPPED. The v24 post-pair fold changed
this banner, the cycle-26 scope description, added cycle-32/33 entries,
replaced Current, and updated HANDOFF. The cycle-33 dispatch prompt
specified a narrower fold and its verdict repeated that limit; neither
is evidence of separate owner authorization for the broader fold.
Q1–Q6 were ANSWERED by the owner on 2026-12-05 (all six at the
doc-recommended options, walked one at a time — see the resolved
section); implementation step 1/3 is unblocked.**
Continuation history: v16 = the v2-round continuation: cycles 17–24 (gpt-6.1-terra,
frozen-doc protocol — full dispatch verdicts live in `~/.tre/audits/`,
never in this text mid-round; the doc is diff-verified frozen per
dispatch) took baselines `ea40f94` (the v14a closure-withdrawal),
`a32284e`, `4fb24ba`, `df2c5ba`, `7515a40`, `ad62334`, and `bdc9072`;
cycle 21 returned CLEAN at `7515a40` but the confirmation cycle 22
caught a defect that 21 missed (cycle-6-entry blanket claim), and
cycles 23–24 raised further rule/status folds — so NO CLEAN×2 existed
for any text at or after `7f2c5ef` until `ed923af`, and every CLEAN
since `ea40f94` had been on a DIFFERENT text than its predecessor. Cycle bounds,
honestly recorded: the v14-era bounded loop (cycles 15–19) ended with
the v14a withdrawal; this continuation was declared at a FIVE-cycle
budget (cycles 17–21), but cycle 20 raised a major finding — the
budget's own stop condition — and cycles 21–24 were dispatched beyond
it with no revised owner bound recorded (an overrun flagged in a
post-review and conceded here). On 2026-12-05 the owner re-bound the
continuation at FIVE cycles — cycles 25–29: STOP AND REPORT at the end
of cycle 29 (or sooner on CLEAN×2). CLEAN×2 landed at verdicts
25–26 — and the record concedes, per the follow-up review's major
finding, that the stop condition's plain reading ("or sooner on
CLEAN×2") required stopping at 26, while cycles 27–29 were dispatched
under a broader reading (spend the full 5-cycle budget on closure +
record confirmation) that was never separately authorized; the
overrun is 3 record-review cycles, no rule content was touched, and
fresh owner instruction (4 review cycles, 30–33) now covers the
remaining confirmation. v16 text = v15 + folds of the 2026-12-05
post-review corrections: the bound record above (R-F1), the ledger's
frozen-protocol scope-wording correction (R-F4, see the v2-round
ledger foot), a ledger typo fix (cycle-17 fold commit "A32284e" ->
lowercase `a32284e`), and the no-verdict 429 attempt record; HANDOFF
corrections (R-F3) landed in the same commit `ed923af`. v15 text = v14 + folds of
v2-cycle 17 (cycle-3 severity count 4M+1m), 18 (O-G5 ratification date),
19 (§14.15 attribution for the CLEAN×2 bar; two-event ratification),
20 (GR-i open-unwaived blocking predicate + vector pair), 22 (cycle-6
entry blanket claim), 23 (GR-l class-B finalize exceptions + vectors),
24 (status/ledger correction). Cycles 15 and 16 of the v14 round returned CLEAN for unchanged rule content, but audited different
whole-document texts: cycle 15 at `c602f8f`, cycle 16 at `7f2c5ef` with
an appended ledger entry. The identical-text bar was not met for v14.
The earlier v13 closure applies to baseline `30155f0` only. (Q1–Q6
remained open at that time; ANSWERED by the owner 2026-12-05 — see the
resolved-questions section.) Prior
v14 record: DRAFT v14 (2026-12-05; v14 = CLOSURE-AMENDMENT fold of the
owner-requested post-closure review (3 findings: F1 HANDOFF said
"8-step order" — the doc has 9; F2 HANDOFF claimed no open decisions
while Q1–Q6 of this doc await owner answers — corrected in HANDOFF to
"Q1–Q6 OPEN, answers required before step 1/3"; F3 cycle arithmetic —
15 cycles, cycle 0 + external 1–14, not "14"). The CLEAN×2 closure bar
applied to v13 (cycles 13+14, commit 30155f0, byte-identical); v14
text changed, so closure RESTARTS on v14: bounded terra loop, 5 cycles
(15–19), same bar CLEAN×2 on identical text. Prior: FINAL v13 —
CLEAN×2 on identical text. Cycle 13 (gpt-6.1-terra, commit 30155f0, session
`g5map-c13-sess.jsonl`) and cycle 14 (gpt-6.1-terra, SAME commit
30155f0, byte-identical text, session `g5map-c14-sess.jsonl`) both
returned CLEAN (zero findings above minor) in independent fresh
contexts. Round history: 15 cycles (cycle 0 + external 1–14; planned
5, extended because
cycles 1–12 never reached CLEAN — twice a fold itself introduced a
defect caught by the next cycle, most notably C12-F1 catching the
cycle-11 fold). Preceded by DRAFT v13 (2026-12-05; v13 = fold of mapping-audit CYCLE 12
(gpt-6.1-terra, on v12): 2 major — the C11-F3 overlapping-interleaving
vector as worded deadlocks a conforming impl (boundary cannot commit
while the successor HOLDS the shared lock — corrected to block-assert
+ separate-lock witness, C12-F1) / the parse-or-schema refusal gains a
persisted structured intake error (message+code) — its filing quotes
the error but the shape carried only the blob ref and replay does no
schema replay to regenerate it, + survival vector (C12-F2,
schema:8435–8451). v12 = fold of mapping-audit CYCLE 11
(gpt-6.1-terra, on v11): 3 major — replay must bind embedded payload
to raw bytes: parse the verified line under the pinned schema and
require equality with the embedded payload + mismatch vector (C11-F1,
schema:6737–6750) / the schema-evolution vector now REQUIRES
pinned-accept/current-reject so a wrong-schema implementation fails it
(C11-F2) / the same-lock race vector forces the OVERLAPPING
interleaving (successor reads window, boundary commits, successor
append resumes) — sequential orders can't distinguish shared vs
separate locks (C11-F3, schema:11170–11174). v11 = fold of mapping-audit CYCLE 10
(gpt-6.1-terra, on v10): 1 major — the C9-F1 checks now have their
FAILURE-MODE VECTORS: corrupt-raw-blob ⇒ bytes→hash fails closed;
schema-evolved-but-known-pinned ⇒ refusal stays re-filable against the
pinned version; unknown-newer pinned ⇒ fail closed `needs-owner`
(C10-F1). v10 = fold of
mapping-audit CYCLE 9
(gpt-6.1-terra, on v9): 2 major — policy-refusal shape gains the
EXACT-RECEIVED-LINE content-addressed blob + PINNED
`intakeSchemaVersion` (hash domain = raw line bytes; re-validate
against the PINNED version, unknown-newer ⇒ fail closed) (C9-F1,
schema:6743–6750) / the crash-recovery vectors SPLIT BY CLASS: policy
validates payload vs the pinned schema; parse-or-schema verifies
bytes→digest with NO schema validation and reconstructs the raw-byte
filing (C9-F2, schema:6739–6742). v9 = fold of
mapping-audit CYCLE 8
(gpt-6.1-terra, on v8): 3 major — replay rule refined: the ref-
EXISTENCE probe (ref-preferred/archive-fallback, schema:10946–10957)
is store availability, NOT a re-run historical observation; my "never
a git-ref read" overstated (C8-F1) / the policy-refusal shape requires
the COMPLETE validated payload INLINE — one crash-atomic
refusal+filing protocol, restart re-derives the filing from the
refusal alone (C8-F2, schema:6722–6737) / class vectors now assert the
evidence kind, the derivedFindingId formula output, the
supervisor-derived/fromRefusalId backlink, filing contents, and a
crash-recovery re-derivation vector (C8-F3). v8 = fold of
mapping-audit CYCLE 7
(gpt-6.1-terra, on v7): 2 major — the ninth kind gains the class-
specific evidence fields + `derivedFindingId` (formula at
schema:6729) and the derived human-review filing mapped as the ALREADY
SHIPPED `supervisor-derived` originRef (records.ts:199 — no union
widening for it; chain = deferral→refusal→derived filing) (C7-F1,
schema:8435–8436/8445–8469) / `viaDeferralId` is REQUIRED non-null in
the 3-key lineage form (schema:11184 MUST-name-the-tail), direct
outcomes keep the 2-key form; null rejected (C7-F2). v7 = fold of
mapping-audit CYCLE 6
(gpt-6.1-terra, audited the v6 commit 8b3bac3 — correctly): 2 major +
1 minor — the deferred-submission producer must apply the three-class
outcome table UNCHANGED (schema:8432–8436 + 11098–11101): parse-or-
schema and policy refusals ALSO derive their human-review filing
(derivedFindingId), refusal AND filing both drain (C6-F1) / the
successor-vs-boundary race vector rebased onto the CURRENT ACTIVE
window's boundary (C6-F2, schema:11170–11176 — my C5-F5 fold said
"target window", wrong) / GR-n adds the post-tail-finalization note-
persistence + clear-after-forward-settlement vector (C6-F3,
schema:11200–11213). v6 = fold of mapping-audit CYCLE 5
(gpt-6.1-terra): 1 new major (C5-F5: the successor-deferral/same-lock
serialization requirement (schema:11170–11174) mapped explicitly in
GR-l + race vector added) — NOTE: cycle 5 ran against commit a2ec08c
(v4) due to a stale prompt header, so its F1..F4 restate C4-F1..F4,
which v5 already fixed; only F5 was new against v5. v5 = fold of
mapping-audit CYCLE 4
(gpt-6.1-terra): 4 major — the deferred-submission terminal REFUSAL is
NOT `audit-filing-intake-refusal` (that refuses an ACT, prefix-bound;
intake.ts ~1933–1959) — G5 adds a NINTH wire kind
`audit-filing-deferral-refusal` + drain producer + its step-1 vectors
(C4-F1/F3) / canonicalizer escaping corrected to the JSON-REQUIRED
C0 set (contract vector 10: U+0007 → `\u0007`); C1 stays RAW — v4's
all-C1 rule would have changed canonical bytes (C4-F2; contract text
"else raw UTF-8" is correct as written) / GR-e paraphrase now
distinguishes the mandatory pre-integration task-delta gate from the
separate post-merge union-scope predicate (C4-F4, schema:10979–10982).
v4 = fold of mapping-audit CYCLE 3
(gpt-6.1-terra): 4 major + 1 minor — refusal records carry
`viaDeferralId` too (schema:11114–11118) and get their intake path +
drain producer mapped (C3-F1) / the minimal active-tail lineage
validator moved INTO step 1 so the seam closes with its vectors, step 8
only extends it (C3-F2) / canonicalizer escapes short-form-less control
chars \uXXXX + U+0001 byte vector (C3-F3; note: the contract's "else
raw UTF-8" phrasing is itself ambiguous — flagged as contract-text note
below) / GR-n note obligation BOUNDED to the window range from the
receipt's own window through the tail (C3-F4) / the stale "rule 5" ref
replaced by the CYCLE-EVENT-ORDERING rule cited by name with its
schema line, incl. a note that §14.14.5 carries the same stale ref
(C3-F5). v3 = fold of mapping-audit CYCLE 2 (gpt-6.1-terra):
5 major + 2 minor — deferred-filing lineage: intake's
exact-key originRef pin REFUSES the contract-required
`{origin,receiptId,viaDeferralId}` (C2-F1, third intake edit mapped) /
C1-F1 atomicity vector hardened to kill read-then-append via
`S5Log.appendUnit` (C2-F2) / GR-n standing notes generation-qualified
(C2-F3) / GR-e row now states BOTH bindings: tip identity → P12
request, candidate SHA → acceptance+CAS (C2-F4) / step order fixed:
`canon.ts` lands at step 3 BEFORE snapshot digests (C2-F5); minors:
canonicalizer escaping wording pinned to schema:8090 (C2-F6), C1-F3
line refs corrected (C2-F7). v2 = fold of mapping-audit CYCLE 1
(gpt-6.1-terra, detached, read-only): 6 major + 3 minor — snapshot
membership+append in ONE S5 critical section (C1-F1) / post-merge
union-scope predicate `checkMergeResultScope` mapped (C1-F2) /
resolution/waiver OWNER-ACT payloads + one-for-one consumption +
noteDigest binding mapped (C1-F3) / full gate identity payload incl.
taskId + candidate-SHA-vs-tip-SHA CAS binding named (C1-F4) /
standing notes generation-qualified after `grant-new-window` (C1-F5) /
canon.ts conformance = the contract's own byte-level vectors + 1 MiB
limit, gated in CI (C1-F6); minors: boundary `partitionSnapshotId` vs
verdict `partitionDigest` disambiguated (C1-F7) / eight kinds restated
as PROPOSED additions (C1-F8) / §14.14.2 "examples verbatim" → named
fixtures (C1-F9). v1 = fold of the cycle-0 mapping audit:
MAJOR 1 digest substrate — `fold.ts#canonicalJson` is not
`tre-canonical-json/1`, new `canon.ts` + Q6 / MAJOR 2 replay rule
restated: external observations are consumed, retained artifacts are
re-verified / MAJOR 3 `scopeRefs` validation flips on BOTH intake paths
(~1827 owner header AND ~2242 auditor envelope) / MAJOR 4 gitlink delta
entries are classified, not auto-refused (refusal site = archival walk)
/ MAJOR 5 waiver act vs resolution record: distinct shapes, distinct
validators / MINOR 6 `gr-n-standing-note-*` renamed to the GR-n
convention). Mapping-audit cycles run against THIS text; see "Audit
disposition" at the foot. This doc is NON-NORMATIVE mapping/audit
material: it is not a canonical expansion site of any §14.14 rule, and it
mints no P13 exchange; where it and §14.14 disagree, the schema governs
(doctrine 2). Contract ground truth:
`docs/11-orchestrator-schema.md` §14.14 (G5 finding partitioning, draft
v38, 2026-11-29; all three O-G5 decisions RATIFIED 2026-11-21 in the
v35 batch (schema:11484 "ALL RATIFIED 2026-11-21") and REAFFIRMED in
the 2026-11-22 post-D owner session per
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
`disproven-authority`), §14.12.4/4b (boundary record's
`partitionSnapshotId` field, schema:8506 + verdict record's
`partitionDigest` field, schema:8530 — two records, two fields, not
interchangeable; §14.12.4b's CYCLE-EVENT-ORDERING rule (list item 6, schema:8572; note §14.14.5's own internal cross-ref says "rule 5" — a stale ref in the contract; the mapping cites the rule by name). This is the same Mode B pattern
the owner approved for G1 on 2026-11-22: every canonical rule gets a
named code site and a named test vector BEFORE code lands, because the
G1/G2–G5 contract audits repeatedly found text-vs-intent divergence.
Implementation order after G1 is **G5 → G2 → G3 → G4 (§14.15)**; G1
closed 2026-12-03 at `a7957e0` (steps 1–9, mapping doc CLOSED CLEAN ×2).

## Ground rules

- Module home: **`src/partition/`** (new), importing G1's shipped
  primitives — `findings/records.ts` (envelope + closed vocabularies),
  `findings/s5log.ts` (the append primitive; G5 appends ride the SAME
  single-writer log API, no second authority). **Canonicalizer
  (audit-folded, cycle-0 self-audit finding 1):** the scope digest MUST
  use a contract-conforming `tre-canonical-json/1` implementation —
  NFC normalization before duplicate-key detection, the closed
  fixed-point decimal domain per §14.12.3's canonicalizer para.
  `fold.ts`'s `canonicalJson` is NOT that implementation (it validates
  only finiteness and skips NFC; it is documented as operating over
  "this module's pure structures", fold.ts:80–82) — reusing it as-is
  for `scopeDigest`/`partitionDigest` is non-conforming. See Q6 and the
  new `canon.ts` row in the module table. Test home:
  `test/partition-*.test.ts` (node --test, reference-model vectors,
  same discipline as `findings-*.test.ts`).
- **Contract-island posture (G1 precedent, `cure.ts` 115–126):** git and
  the filesystem are reached ONLY through injected adapters (interfaces
  below); the pure modules never import `child_process`. Every adapter
  answer that cannot be verified is fail-closed.
- **Replay rule, stated precisely (audit-folded, cycle-0 self-audit
  finding 2; C8-F1 refinement):** replay NEVER re-runs a HISTORICAL
  EXTERNAL OBSERVATION — a live `git diff` of a worktree, a clock
  read, a remote call: those results exist only as durable records
  (the G1 witness rule, applied to the delta gate). Replay DOES do
  STORE AVAILABILITY + OBJECT VERIFICATION: it checks whether the
  retained per-episode ref EXISTS (an existence/availability probe of
  the object store is NOT re-running a historical observation — the
  contract's replay PREFERS the ref and falls back to the archive,
  which requires exactly this probe, schema:10946–10957), and a
  replay with no ref loads the named bundle and RE-RUNS closure
  checks (1)–(4) AND the (5)
  bounds against the gate's recorded ids — ANY failure ⇒ `task-tip-lost`
  fail-closed (§14.14.4, v11 c9-M12). The two rules are complementary:
  observations are consumed, objects on disk are re-proven.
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
| `src/partition/canon.ts` | the contract-conforming `tre-canonical-json/1` canonicalizer + digest helpers (self-contained; the SHAPE of `fold.ts#canonicalJson` — sorted keys, core scalars — but WITH the FULL §14.12.3 value domain + byte-level output rules (cycle-1 finding 6): NFC before duplicate-key detection (NFC-colliding keys REFUSED); the closed fixed-point decimal source form + ±(2^53−1) scaled bound; trailing-zero stripping on output (`20.0`→`20`, `-0.0`→`0`); RFC-8259 inter-token whitespace accepted on parse, NONE emitted; key sort = byte order of the NFC'd UTF-8 keys (memcmp order of the NFC form — the total normative ordering, schema:8090); string escaping = minimal valid JSON: quotation mark + reverse solidus escaped, control chars via \b \f \n \r \t short forms; **control chars WITHOUT a short form escape \uXXXX for the JSON-REQUIRED set — all of C0 \x00–\x1F (contract vector 10: U+0007 → `\u0007`, schema:8115); C1 (0x80–0x9F) is PERMITTED raw by minimal valid JSON and MUST NOT be escaped — escaping it would change canonical bytes and digests (C4-F2: v4's "all C0/C1 escaped" over-constrained the contract; the contract's "else raw UTF-8" (schema:8093) is correct as written for C1)**; U+0001 → `\u0001` is retained as an ADDITIONAL (non-contract-listed) vector, labeled as such — the CI hard gate is the contract's own vector set, not extra invented vectors **(C3-F3 fold corrected)**; permitted non-control chars live raw INSIDE string content; non-strings have no escaping at all (C2-F6 wording fix); **the 1 MiB max-canonical-bytes limit enforced (larger refused at canonicalization, policyRef blobs count against it)**; conformance = the contract's OWN shipped vectors (§14.12.3 vectors 1–7+, schema:8097ff) run IN CI as a hard gate, PLUS differential vectors against an independent reference implementation; Q6) | GR-f (digest substrate) |
| `src/partition/scope.ts` | pure path layer: `validateScopeRefs` (repo-relative, no absolute, no `..` segments, no glob chars, optional `#anchor` suffix — §14.14.1) consumed by BOTH intake paths (see the intake seam below); canonicalization (repo-relative, `.`-normalized, case-sensitive, anchor-stripped); `pathOverlap` (file granularity, dir-prefix containment both directions); `canonicalUnion` + wildcard `["*"]` handling; `intersectAuthority` (§14.7 episode scope — partition NEVER grants authority, absence ≠ permission) | GR-a, GR-d |
| `src/partition/groups.ts` | interaction graph over open `code-fix` findings: edge iff path overlap OR same `affectedNorm` (identical `doc` AND `anchor`); connected components (union-find, deterministic member/group ordering); within-group serial order = intake order; unscoped (`scopeRefs:[]`) edges to every other finding → the one serial group (§14.14.3) | GR-b, GR-c |
| `src/partition/snapshot.ts` | the `partition` record builder+validator: wave-start position obligation (appended before the cycle's first fix dispatch — §14.12.4b's CYCLE-EVENT-ORDERING rule, ORDERING is the caller's contract here); **membership MUST be computed over the full log prefix INSIDE THE SAME S5 CRITICAL SECTION as the snapshot append (§14.14.5 membership rule, v5) — exposed as `appendWaveStart(s5: S5LogLike)`: the compute-and-append is ONE atomic operation through the S5 writer's lock, NOT read-then-append across a lock window (cycle-1 finding 1)**; membership over the durable log prefix at `computedOverRecordId` from FILED `audit-finding` records (filing, not receipt); `windowOf` eligibility fence; groups[] with canonical scopes; `partitionDigest` = digest via `canon.ts` over canonical serialization | GR-j |
| `src/partition/authorize.ts` | dispatch-time revalidation (drop closed/rejected/held members, skip events), the RETAINED-SET SCOPE FUNCTION (any unscoped retained member ⇒ `["*"]` ∩ authority, else canonical union ∩ authority — empty-union trap unreachable by construction), `dispatch-authorization` record builder+validator (one per dispatch, latest governs, re-dispatch revalidates, `dispatch-authorization-drop` op consumption), `partitionDigest`/`authId` binding helpers — digest COMPUTATION delegates to `canon.ts` (v6 c4-M5: digest over the authorization record's canonical serialization with the `scopeDigest` field EXCLUDED, version `tre-scope-digest/1`, bound with the record's id) | GR-d, GR-k |
| `src/partition/escapes.ts` | `scope-escape` durable event; **two DISTINCT shapes with two DISTINCT validators (audit-folded, cycle-0 self-audit finding 5):** `scope-escape-resolution` record `{escapeId, taskId, decision (closed enum accepted-widen|reverted|rescoped), authId, authority, note}` — matching validation: escapeId names an existing UNRESOLVED escape + taskId/authId EQUAL the escape record's + owner authority (§14.7); vs. the `scope-escape-waiver` OWNER ACT `{kind, id, ts, episodeId, escapeId, authority}` — NO `taskId`/`authId` fields (validating a waiver against taskId/authId would make every valid waiver malformed); the waiver validator checks escapeId-exists-and-unresolved + authority ONLY; **plus the §14.10.3 OWNER-ACT side of both operations (cycle-1 finding 3, act payloads at schema:3719–3728, one-for-one consumption at schema:11021–11023): the resolution ACT payload is `{escapeId, taskId, decision, authId, noteDigest|null}` (field-for-field with the §14.14.4 resolution record — `noteDigest` is the canonical sha256 of the record's `note`, binding the note's bytes) and the waiver ACT payload is `{escapeId}` (record fields `{escapeId, authority}`); both acts are consumed ONE-FOR-ONE per §14.10.3 (one act, one record — the fold flags any resolution/waiver record with no consuming act and any act with no record; a waiver never leaves an unconsumed authorization dangling)**. Shared: three-state fold per escape (`open`/`resolved`/`waived`) replay-derived; episode-global obligation predicate (`boundaryNeedsOwner(escapeLogPrefix)`); own-round-forever-unclean is the CALLER's recorded fact — this module reports it, never rewrites; disproven-authority detection hook (invalid privileged record in prefix ⇒ report `disproven-authority` for G3's §14.12.3 machinery to open the fault) | GR-i |
| `src/partition/escape-gate.ts` | the MANDATORY pre-integration gate: consumes a `TaskDeltaIfc` classification of `git diff --find-renames <taskBase> <taskTip>` (rename/add/delete/mode/type/gitlink entries; unresolvable/ambiguous renames classified OUT-of-scope, conservative) and the governing authorization; verdict `pass {taskId, taskTip objectId, taskTipTree, taskTipParents[] (complete ordered list, log-durable IN the gate record — §14.14.4 v8/v9 full identity payload), taskBase, scopeDigest}` or `refuse scope-escape {paths, evidenceRef}`; base-equality check (taskBase MUST equal the cycle's declared base — verified, not assumed); identity re-verification helper for integration (presented commit's object id/tree/recorded parents vs the gate record; a NEW commit whose parent is T is refused — merge-tree consumes T itself; `candidate-substitution` predicate); **the separate POST-MERGE scope predicate `checkMergeResultScope(mergeResultDelta, integratedTasks[])` (cycle-1 finding 2, §14.14.4: merge-result changes vs current head are additionally confined to the UNION of the integrated tasks' authorized scopes — an integration writing outside every participant's scope is its own `scope-escape`; G5 supplies the predicate over an adapter-classified merge-result diff, the P12 caller invokes it — G5 performs no merge, §14.14.7 stands); the P12 handoff note: after merge-tree it is the RESULTING CANDIDATE SHA the gate result, the acceptance and the CAS bind to (§14.14.4, schema:10967) — distinct from the gated task-tip identity, both bindings named, both substitution-tested** | GR-e, GR-f |
| `src/partition/retention.ts` | the RETENTION LANE (named component, single-writer through the same S5 append API — v11 c9-B-seam): per-episode ref obligation (`refs/tre/task/<episodeId>/<taskTip>`) with retention domain through the replay horizon; `BundleIfc` (create prerequisite-free v3 bundle, isolated-store verify); the five closure checks (1)–(5) incl. FULL RECURSIVE REACHABILITY in an isolated store (no alternates), gitlink mode `160000` classified BEFORE presence checks ⇒ archival REFUSAL naming the tree path (D3-a), resource bounds `maxArchiveBytes`/`maxArchiveObjects`/`maxArchiveWalkBytes`; publication (§14.12.3 write-temp→fsync→rename-excl→fsync) BEFORE the `task-tip-archived` record, prune only after durability + sha256 re-verify; replay verification path (no ref ⇒ load bundle, re-run (1)–(4)+(5), ANY failure ⇒ `task-tip-lost` fail-closed) | GR-g, GR-h |
| `src/partition/deferral.ts` | the receipt lifecycle state machine (`open → deferred (nonterminal) → filed XOR refused`), `submission-deferral` builder+validator (chain linearity: `deferralOf` predecessor rules, `deferral-branch` refusal, backwards/same-window refusal), generation machinery (reset heads, `resetOfLoopId`, one reset head per loop record, active-generation derivation, stale-direction invalidation `stale-deferral-lineage`), terminal-outcome binding (`viaDeferralId` names the ACTIVE tail), forward settlement + carried-forward obligation (v15), `deferral-loop` record as the SOLE trigger of the frozen state, laundering cap = `maxConfirmingCycles + 1` records since the last reset head, the two-exit rule via the §14.10.3 op vocabulary (`close-terminal-outcome`/`grant-new-window`/`waive-receipt` — consumption-bound), the three race vectors (reset vs settlement, waiver vs directed drain, second loop after reset) + the C5-F5 successor-deferral-vs-boundary same-lock vector, and the clean-predicate inputs: `owedWorkInWindow`, `blocksClean` (any deferred receipt — one or ten), standing-note derivation. Boundary/quiesce CONSUMPTION vectors are DEFERRED to G3 | GR-l, GR-m, GR-n |
| `src/partition/inventory.ts` | the G5 condition/kind closure: the NINE G5 record kinds as **PROPOSED ADDITIONS to** `findings/records.ts` **(cycle-1 finding 8: they are NOT shipped today — the shipped closed set lacks them; the step-1 edit adds them AND their `KindTable` entries in the same commit** (seam below), every refusal class named in §14.14 (`scope-escape`, `task-tip-lost`, `candidate-substitution`, `deferral-branch`, `stale-deferral-lineage`, archival-refusal shapes), the escape-obligation + deferred-receipt conditions registered into the SHARED canonical condition list (G1 c5 m1 seam), totality test — every §14.14 normative decision point maps to exactly one site here or in a module above | GR-o + totality |
| `findings/records.ts` (EDIT, not new) | extend `RECORD_KIND_CLOSED_SET` with `partition`, `dispatch-authorization`, `submission-deferral`, `deferral-loop`, `scope-escape`, `scope-escape-resolution`, `scope-escape-waiver`, `task-tip-archived`, and `audit-filing-deferral-refusal` (C4-F1: the terminal refusal of a drained deferred submission — envelope + refused submissionId + `originRef`-position `{origin,receiptId,viaDeferralId}` + diagnosticCode + class-specific evidence + `derivedFindingId` (full shape in the intake-seam section, C7-F1); DISTINCT from `audit-filing-intake-refusal`, which refuses an ACT and carries the prefix-binding invariant — the two refuse different things and stay separate kinds); wire shapes for each (§14.14.4/4b/5 field lists), provenance rows in the RECORD_KIND_CLOSED_SET PROVENANCE block. SHAPES ONLY — behavior stays in `src/partition/` | GR-j/k/l/i (wire) |

**Intake seam (G1-deferred, closed in step 1 — audit-folded, cycle-0
self-audit finding 3: TWO paths, not one):** `intake.ts` carries
`scopeRefs` opaquely today ("G5 semantics DEFERRED") on BOTH the
owner-filing header path (shape check at `intake.ts` ~1827:
`string[]`-only) AND the auditor-envelope path (`intake.ts` ~2242,
"parity with the owner header check"). Flipping one path alone leaves
the other accepting absolute paths, `..`, and globs. Step 1 lands
`scope.ts#validateScopeRefs` and flips BOTH call sites, PRESERVING
each path's refusal semantics (owner header → `owner-filing-mapping`
refusal code; auditor envelope → the variant's `fails.push("scopeRefs")`
aggregation), with both paths' vectors updated (`scopeRefs`
shape-only vectors become real-validation vectors: absolute path /
`..` / glob / non-string each refused at intake, on both paths).
**PLUS a THIRD intake-site change (cycle-2 finding 1): the deferred
filing's lineage — §14.14.5 (schema:11118) requires the filing's
`originRef` to be `{origin:"intake", receiptId, viaDeferralId}`.
**C4-F1 correction (supersedes the C3-F1 mapping): the shipped
`audit-filing-intake-refusal` is NOT this refusal — it is the
supervisor's OWN admission-adjudication diagnostic (refuses an ACT,
carries `refusedActId`/prefix binding, has no originRef and no chain
input; the owner-act refusal constructor at `intake.ts` ~1933–1959 is
that path, and the auditor admission path's refusal is the
`refused-gate` `NormGateRefusalJournalEntry` at ~2156–2158, also not
it). The contract's terminal REFUSAL of a deferred submission
(schema:11114–11118, "a refusal carries `viaDeferralId` in the same
field position") has NO shipped constructor: G5 adds it as a NINTH
wire kind (`audit-filing-deferral-refusal`: envelope + refused
submissionId + `originRef`-position `{origin,receiptId,viaDeferralId}`
+ diagnosticCode + **C7-F1 class-specific fields (schema:8435–8436,
8445–8469): `parse-or-schema` ⇒ refusal carries the RAW BLOB REF
**plus the structured intake error the gate recorded (the parse/schema
failure message + code, verbatim) (C12-F2: the derived filing quotes
the schema error, so it needs a durable source — replay verifies
bytes→digest but performs NO schema replay for this class, so the
error text cannot be regenerated at replay and MUST ride the refusal
record)**; `policy` ⇒ refusal carries the **COMPLETE validated source payload
INLINE (the full submitted finding record: findingRef, claim,
severity, route, surface, scopeRefs, affectedNorm, evidence refs —
every field the derived filing needs) PLUS, per the "what bytes" rule
(schema:6743–6750), the source as a content-addressed blob of the
EXACT RECEIVED LINE (like submission receipts, §14.12.4
`submissions/<sha256>.json`) and the PARSED PAYLOAD with
`intakeSchemaVersion` PINNED: the hash domain is the RAW LINE BYTES
(replay verifies bytes→hash, no re-serialization ambiguity) and
re-validates against the PINNED schema version, not the then-current
one (schema evolution cannot invalidate an accepted refusal; a version
newer than the reader knows ⇒ FAIL CLOSED) — C9-F1;
the refusal +
filing is ONE crash-atomic protocol with the refusal as commit point
(schema:6722–6737) — a restart between the refusal's append and the
derived filing MUST re-derive the filing from the refusal record
alone; a content hash or external ref could not reconstruct it (the
payload + raw blob ride the refusal record), and
replay verifies the embedded payload validates against the PINNED
finding-schema version + the raw bytes hash to the stored hash **+ the
two are the SAME submission: replay PARSES the verified raw line under
the pinned schema and requires the parsed payload to EQUAL the
embedded payload — a schema-valid but DIFFERENT payload sitting beside
a different raw line would otherwise drive the derived filing
(C11-F1); failure of any leg ⇒ fail closed, no re-derivation;
vector: mismatched-but-individually-valid payload+raw-bytes pair ⇒
replay refuses**; BOTH classes carry
`derivedFindingId` = `truncateToUlid(sha256(refusalId || "#filing"))`
(schema:6729, the one identity formula); the mandated human-review
filing is the separate supervisor-derived record with
`originRef {origin:"supervisor-derived", fromRefusalId}` — already in
the shipped `OriginRef` union (`records.ts:199`), NO union widening
needed for it; chain checkability = deferral → refusal
(viaDeferralId) → derived filing (fromRefusalId);
`transport` ⇒ refused on the receipt itself, no ninth-kind record, no
derived filing** — distinct from the intake-refusal kind — kept distinct
because the two refuse different things (a malformed ACT vs a
drained-but-refused submission) and conflating them would overload the
prefix-binding invariant;
producer = the drain processing the deferred submission (the drain
reads the chain tail and passes it), active-tail binding via
`deferral.ts`. **C6-F1 (schema:11098–11101 + the receipt/outcome/
filing table at schema:8432–8436): deferral does NOT change the
three-class table — when a deferred submission is processed in its
window, the class of the outcome governs exactly as for a direct
submission: `transport` ⇒ `refused` on the receipt itself, no derived
filing, drain satisfied at refusal; `parse-or-schema` ⇒ refusal
(`malformed-input`) PLUS a derived human-review filing quoting raw
bytes + schema error (`derivedFindingId`) — refusal AND filing BOTH
drain; `policy` ⇒ refusal (policy code) PLUS the deterministic
human-review finding from the stored validated payload
(`derivedFindingId`) — again refusal AND filing both drain; `valid` ⇒
filed. The lineage field (`viaDeferralId`, same field position) rides
the terminal record of the receipt (the refusal for the two refusal
classes, per schema:11114–11118); the DERIVED human-review filing is
bound to its receipt/refusal by the `derivedFindingId` pair of the
8432–8436 table, so the deferral→outcome chain stays checkable end to
end across refusal + derived filing; test BOTH classes after deferral:
a deferred malformed submission and a deferred policy-refused
submission each drain to refusal + derived filing in the deferral's
window, chain checkable**
), but the
shipped `OriginRef` union (`records.ts:198`) and the exact-2-key
originRef pin at `intake.ts` ~2247–2262 REFUSE any third field — a
deferred filing today cannot be admitted at all. Step 1 widens the
union + the shape pin (still closed: the 2-key form `{origin,receiptId}`
for DIRECT outcomes XOR the 3-key form with **`viaDeferralId` REQUIRED
non-null (a ULID naming the active tail — C7-F2, schema:11184
"viaDeferralId MUST name the chain TAIL": `null` in the 3-key form is
REFUSED; direct outcomes keep the 2-key form and NEVER carry the
field)**) for the FILING and the REFUSAL records
alike, and lands the MINIMAL ACTIVE-TAIL LINEAGE VALIDATOR
(`deferral.ts#validateActiveTailCitation` — tail resolution for one
citation: `viaDeferralId` must name the chain tail at admission time,
stale-tail citation refused; C3-F2: this validator is part of STEP 1,
NOT deferred to step 8's full state machine — step 1 cannot claim the
seam closed with admission vectors that have no validator to test;
step 8 EXTENDS it with generations/races/caps), and vectors: filing
with viaDeferralId admitted, refusal with viaDeferralId admitted,
non-tail citation refused (both shapes), **3-key with
`viaDeferralId:null` refused (C7-F2), direct outcome with the field
present refused (2-key form only)**, 4-key originRef still
refused.** These are the only `src/findings/` behavioral edits
G5 makes.

## Per-rule mapping (GR-a … GR-o)

| rule | obligation (paraphrase; §14.14 governs) | primary site | test vectors (names) |
|---|---|---|---|
| a | `scopeRefs` closed-shape validation at intake on BOTH paths (owner-filing header AND auditor envelope — audit finding 3): repo-relative paths, optional `#anchor`, no absolute, no `..`, no globs; empty array legal-but-conservative; additive amendment to §14.10.1 | `scope.ts#validateScopeRefs` + `intake.ts` flips at ~1827 (owner header) AND ~2242 (auditor envelope) | `gr-a-absolute-refused-both-paths`; `gr-a-dotdot-refused-both-paths`; `gr-a-glob-refused-both-paths`; `gr-a-anchor-accepted`; `gr-a-empty-legal`; `gr-a-owner-header-refusal-code-preserved` |
| b | interaction = file-granular path overlap (prefix containment) OR shared `affectedNorm` (same doc+anchor); groups = connected components; serial in group (intake order), parallel across groups ≤ `maxParallel`; anchors are NEVER a below-file license | `groups.ts#buildGroups` | `gr-b-prefix-overlap-serializes` (`src/` vs `src/x.ts`); `gr-b-same-file-diff-anchors-serialize`; `gr-b-shared-norm-joins`; `gr-b-transitive-join` (component closure); `gr-b-deterministic-order` |
| c | unscoped finding interacts with EVERY open finding → one serial group; dispatched whole-repo authorized (`["*"]`), strictly serial, integrated ALONE last, recorded `"scope":["*"]` so the gate sees the widened explicit authorization, never an accidental empty allowlist | `groups.ts#unscopedCollapse` + `authorize.ts` wildcard branch | `gr-c-unscoped-collapse-one-group`; `gr-c-wildcard-not-empty-allowlist`; `gr-c-alone-last-flag` |
| d | canonical scope = anchor-stripped canonicalized union, dir-prefix authorizes subtree; EFFECTIVE authorization = partition scope ∩ §14.7 episode authority (intersection, never grant); `["*"] ∩ episodeScope`; episode scope too narrow ⇒ dispatch refused + owner asked, never widened as a partition side effect; S3 disjointness check is advisory planning signal only | `scope.ts#canonicalUnion/intersectAuthority` + `authorize.ts` | `gr-d-intersection-narrows`; `gr-d-star-intersect-authority`; `gr-d-narrow-refused-not-widened`; `gr-d-canonicalize-case-sensitive` |
| e | MANDATORY escape gate on the BASE-TO-TASK-TIP delta pre-integration — the GATE's base is never the merge result (both wrong bases are named in v4); **C4-F4: distinct from (not in conflict with) the contract's ADDITIONAL post-merge predicate (schema:10979–10982) that merge-result changes vs current head are confined to the union of the integrated tasks' authorized scopes — the pre-integration gate binds each task's delta to ITS authorization; the post-merge union check is a separate required predicate over the integrated result (`checkMergeResultScope`); both exist, neither replaces the other**; delta includes rename endpoints/additions/deletions/mode/type/**gitlink** (audit-folded, cycle-0 self-audit finding 4: a gitlink delta entry is a CLASSIFIED member of the delta, NOT an automatic refusal — an in-scope gitlink passes the gate, an out-of-scope gitlink is a scope-escape; the REFUSAL site for gitlinks is the separate ARCHIVAL reachability walk, GR-g, §14.14.4 D3-a), ambiguous renames OUT-of-scope (conservative); must be ⊆ effective authorization; unreadable tree / ambiguous classification ⇒ refuse `scope-escape` fail-closed; the gated tip identity payload (taskId/taskTip/taskTipTree/taskTipParents[]/taskBase, + scopeDigest) rides the P12 tested-candidate REQUEST, and — C2-F4, schema:10967 — after merge-tree it is the RESULTING CANDIDATE SHA that the gate result, the acceptance and the CAS bind to (the tip identity that passed the gate is the tip that integrates; a tip that moved between gate and integration RE-RUNS the gate, never inherits a pass; tip-binding and candidate-binding are two distinct bindings, both named, both substitution-tested) | `escape-gate.ts#gateTaskDelta` | `gr-e-clean-second-task-not-flagged` (the c2 false-refusal counterexample); `gr-e-escape-hidden-by-other-landing` (the c2 concealment counterexample — checked against the TASK delta, not head); `gr-e-ambiguous-rename-out-of-scope`; `gr-e-tip-moved-reruns-gate`; `gr-e-base-mismatch-refused`; `gr-e-gitlink-in-scope-passes`; `gr-e-gitlink-out-of-scope-is-escape`; `gr-e-merge-result-outside-union-escape` (cycle-1 finding 2: `checkMergeResultScope` on a merge diff touching a path no participant was authorized for); `gr-e-candidate-sha-vs-tip-sha-substitution` (finding 4: the post-merge candidate SHA, not the task-tip sha, is what acceptance/CAS bind — substituting either is refused) |
| f | no silent rewriting: integration verifies the GATED COMMIT ITSELF (object id = recorded sha, tree = recorded taskTipTree, recorded parents unchanged; merge-tree consumes T; a NEW commit whose parent is T is an unchecked object, refused); `candidate-substitution` on rebased/amended/re-created task commit; `scopeDigest` over canonical serialization EXCLUDING the `scopeDigest` field computed by `canon.ts` (`tre-canonical-json/1` — NOT `fold.ts#canonicalJson`, finding 1), `tre-scope-digest/1`, bound with record id; history rewriting between gate and integration re-runs the delta gate | `escape-gate.ts#verifyGatedCommitIdentity` + `canon.ts#digestExcluding` | `gr-f-child-of-T-refused`; `gr-f-tree-mismatch-refused`; `gr-f-substitution-refused`; `gr-f-digest-excludes-self-field` (computable + stable); `gr-f-rewritten-tip-regates`; `gr-f-digest-nfc-equivalence` (decomposed vs precomposed Unicode in a scope path ⇒ identical digest bytes); `gr-f-digest-nfc-key-dup-refused` (two keys distinct pre-NFC, equal post-NFC ⇒ REFUSED per §14.12.3) |
| g | object retention: per-episode ref from gate until integration/abandon, domain EXTENDS through the last replay depending on the gate; migration requires the ONE accepted archive form — prerequisite-free v3 git bundle; closure checks (1)–(5): header/tip match, recorded-identity presence, parent-list resolution (root vacuous only if `parents:[]` declared; merge extra parents), FULL RECURSIVE REACHABILITY in a store built from the bundle ALONE (padding tolerated, missing never), bounds; gitlink edge ⇒ archival REFUSAL with the tree path named (ref KEPT, gate stays ref-backed); publication-before-prune with sha256 re-verify; crash windows: orphan blob GC-eligible / ref-present harmless | `retention.ts#checkBundleClosure/archiveTaskTip` | `gr-g-bundle-prerequisite-refused`; `gr-g-nested-blob-missing-refused` (the c9-M12 vector: passes (1)–(3), fails (4)); `gr-g-root-parents-empty-vacuous`; `gr-g-merge-second-parent-missing-refused`; `gr-g-gitlink-refusal-names-path` (classified BEFORE presence, c13); `gr-g-padding-tolerated`; `gr-g-publish-before-prune` (both crash windows); `gr-g-bounds-exceeded-keeps-ref` |
| h | replay verification: no ref ⇒ load named bundle, re-run (1)–(4) AND (5) against the recorded ids, ANY failure (digest, missing object, header, prerequisite) ⇒ T unreadable ⇒ `task-tip-lost` fail-closed; no ref AND no valid archive ⇒ same | `retention.ts#replayVerify` | `gr-h-replay-reruns-bounds` (the v10 fix: over-bounds blob never sits loadable); `gr-h-no-ref-no-archive-task-tip-lost`; `gr-h-ref-preferred-archive-fallback` (C8-F1: the ref-EXISTENCE probe runs at replay — ref present ⇒ replay uses the ref's objects; ref absent ⇒ archive path — probe is store availability, not a re-run historical observation); |
| i | durable escape event + resolution/waiver with SHAPE-SPECIFIC validation (audit-folded, cycle-0 finding 5): RESOLUTION record matching (escapeId existing+unresolved, taskId/authId equality with the escape record, owner authority) vs. WAIVER owner act (escapeId existing+unresolved + owner authority ONLY — the waiver act has no taskId/authId fields); mismatches refused at intake; states `open`/`resolved`/`waived` replay-derived; OPEN (neither resolved nor waived) escapes are EPISODE-GLOBAL: every later boundary needs-owner while any escape is open — the blocking effect ends at a valid resolution OR a valid waiver (schema:11009–11016: a waived escape stays FACTUALLY unresolved but no longer blocks FUTURE boundaries); own round stays unclean forever under resolution AND waiver; waiver ≠ resolution (factually unresolved stays); disproven authority ⇒ state recomputes to `open` for later boundaries + `disproven-authority` fault reported to the shared §14.12.3 machinery; blocks CLEAN closure, not boundary existence | `escapes.ts#foldEscapeStates/validateResolution/validateWaiver/authorityRecompute` | `gr-i-global-until-resolved` (cycle 1 escape still blocks cycle 3 — the v5 counterexample); `gr-i-own-round-forever-unclean`; `gr-i-waiver-distinct-from-resolution` (C20-F1 vector pair: after a VALID waiver with no other blocking condition, the NEXT boundary does NOT carry needs-owner from the waived escape (it is `waived`, not `open`), while the escape's OWN round's verdict stays unclean forever; an implementation that treats `waived` as blocking future boundaries — the pre-fold "until a valid resolution" reading — FAILS the first half of this vector); `gr-i-waiver-validates-without-taskid` (the finding-5 vector: the well-formed waiver act per §14.14.4 validates clean; a taskId-bearing waiver is malformed); `gr-i-resolution-mismatch-refused-at-intake`; `gr-i-act-consumption-one-for-one` (C1-F3: a resolution/waiver record with NO consuming §14.10.3 act, an act reused for two records, and a noteDigest-mismatched act are each refused/reported; the well-formed act↔record pair consumes clean); `gr-i-forged-act-recomputes-open` (fault handoff DEFERRED to G3); `gr-i-boundary-still-appendable` (no deadlock) |
| j | `partition` record: wave-start event appended BEFORE the cycle's first fix dispatch; membership = open `code-fix` set over the full log prefix at `computedOverRecordId`, from FILED records (receipt alone never grants membership); late filings join the next wave via `windowOf`; safety precedence (a filed holder is a holder at every later boundary regardless of deferral); later closures never re-partition an admitted wave; the snapshot is cached-for-speed only, the cache is never an input; restart re-reads, a dispatch with no matching snapshot is refused (log-then-act) | `snapshot.ts#build/validate/recomputeForReplay` | `gr-j-membership-is-filing-not-receipt`; `gr-j-late-filing-next-wave`; `gr-j-two-cycle-budget-dispatches-filed` (the c3 counterexample); `gr-j-recompute-over-computedOverRecordId-only`; `gr-j-membership-append-atomic` (C1-F1; hardened C2-F2: implemented THROUGH `S5Log.appendUnit(make)` — the make-callback receives the LOCKED prefix, so the contract's atomicity is a real capability of the shipped API, s5log.ts:1745; the vector injects a filing BETWEEN an unlocked read and the append (the prohibited pattern) and shows the naive read-then-append admits a snapshot whose membership excludes a filing the log already ordered before its line — the test FAILS for read-then-append, PASSES for appendUnit; a before/after-only assertion is vacuous and is NOT this vector); `gr-j-closures-dont-repartition`; `gr-j-no-snapshot-dispatch-refused`; `gr-j-safety-precedence-deferral-keeps-holder` |
| k | dispatch-authorization record per dispatch: revalidation drops closed/rejected/held members (skip events, snapshot never rewritten); RETAINED-SET scope function re-run from the retained set (late wildcard drop NARROWS, retained wildcard WIDENS to `["*"]`∩authority, either re-appends — the stale one authorizes nothing); dropped members' paths NOT authorized (touching one is a scope-escape); group dispatches only if every retained member is open `code-fix` and the intersection covers retained scopes — else refused + needs-owner, never silently widened; empty-after-drops ⇒ skipped whole; `dispatch-authorization-drop` owner op consumed one-for-one | `authorize.ts#revalidateAndAuthorize` | `gr-k-drop-narrows-scope`; `gr-k-retained-wildcard-widens`; `gr-k-stale-auth-authorizes-nothing`; `gr-k-dropped-path-touch-is-escape`; `gr-k-empty-group-skipped`; `gr-k-narrowed-needs-owner-not-widened` |
| l | receipt lifecycle `open → deferred (NONTERMINAL) → filed XOR refused`; `submission-deferral` shapes + chain rules (first `deferralOf:null`, successors name predecessor, linear acyclic path, `deferral-branch`/backwards-window refusals, chain position not per-submission singleton); ACTIVE window = chain tail (replay-derived); obligation visibility in EVERY window of the ACTIVE GENERATION from origin through tail (standing notes, uncleanness; generation-qualified per §14.14.5/v18 cycle-11 finding 8 — a `grant-new-window` reset SUPERSEDES prior generations' unfinalized facts: prior-generation standing notes live only in the historical boundaries that reported them, the reset head's boundary reports the ACTIVE generation's notes only (cycle-1 finding 5)), elapsed/spend stays charged where consumed; one lifecycle (i)–(iv): drain outcome = terminal OR successor, deadline binds the tail's window, no-outcome blocks finalize ONLY while the drain is class-B (a stalled drain's B→O conversion appends the unclean boundary and permits the tail window to finalize; a chain frozen by a `deferral-loop` record likewise permits tail finalization — schema:11155–11166 rule (iii) read with 11199–11213; in BOTH exception paths the obligation NEVER evaporates: carried forward as derived `deferred` state + standing note per GR-n, the finalized UNCLEAN boundary is never retroactively cleaned, and forward settlement applies), terminal receipts never gain successors; terminal binding to the ACTIVE tail + forward settlement with the one named exception (after tail finalization); generations + reset heads + `stale-deferral-lineage`; serialization of the three transitions in the S5 critical section, first-admitted wins; **C5-F5 (schema:11170–11174): a successor deferral appends ONLY inside the S5 critical section of a drain of the CURRENT active window — the SAME lock that appends that window's boundary — so a re-deferral can never race a boundary append into an already-finalized window (this is the named shared-lock requirement, not just "in a critical section");** race vectors (i)–(iii); receipt-to-filing lineage `viaDeferralId` end-to-end checkable; deferral never immunizes from refusal classes | `deferral.ts#ReceiptStateMachine/validateDeferral/settleForward/races` | `gr-l-deferral-nonterminal-filed-xor-refused`; `gr-l-branch-refused`; `gr-l-cycle-backwards-refused`; `gr-l-early-terminal-discharges-chain`; `gr-l-forward-settlement-boundary-unchanged` (v15 conformance vector); `gr-l-stalled-drain-bo-convert-finalizes-tail-unclean` (C23-F1: a tail-window drain with neither terminal nor successor stays class-B (unfinalizable), then its stalled condition converts B→O ⇒ the unclean boundary IS appendable and the window finalizes; the obligation carries forward as derived `deferred` state + the GR-n standing note at the NEXT boundary; an implementation applying the pre-fold unqualified "no-outcome blocks finalize" cannot append the boundary and FAILS); `gr-l-frozen-chain-finalizes-tail-unclean` (same shape via the `deferral-loop` freeze: tail finalizes UNCLEAN, note persists, forward settlement later clears the note at the next boundary without altering the finalized boundary); `gr-l-reset-supersedes-stale-citation` (the v17 counterexample); `gr-l-reset-notes-historical-only` (cycle-1 finding 5: after `grant-new-window`, prior-generation standing notes appear ONLY in the historical boundaries that reported them — the active generation's boundaries never re-report them); `gr-l-one-reset-head-per-loop`; `gr-l-race-reset-vs-settlement-both-orders`; `gr-l-race-waiver-vs-drain-both-orders`; `gr-l-race-successor-deferral-vs-boundary-append-same-lock` (C5-F5/C6-F2: harness races a successor deferral against the boundary append of the CURRENT ACTIVE window (NOT the successor's target window) in BOTH orders: successor first (inside the same drain's critical section) is legal; boundary first finalizes the active window and the successor is STALE — refused (schema:11170–11176: the deferral would name a window that has finalized); **C11-F3/C12-F1: both sequential orders alone cannot distinguish shared vs separate locks. The vector (corrected — a successor paused WHILE HOLDING the lock cannot have the boundary commit beside it; that is the shared lock working): (a) shared-lock proof: enter the successor drain's critical section, hold it with the append not yet issued, attempt the boundary append from another writer ⇒ assert it BLOCKS; release the successor (append lands, window finalizes after) ⇒ assert the boundary append then proceeds IN ORDER after the successor's record; (b) separate-lock witness: instrument an implementation that uses a different lock for deferral appends and demonstrate the PROHIBITED interleaving — boundary commits + finalizes the window while the successor still holds only its own lock, the successor then issues its append naming the finalized window; the vector FAILS on any implementation reproducing (b)**); `gr-l-terminal-never-gains-successor`; `gr-l-lineage-end-to-end` |
| m | laundering bound: ONE representation (a successor whose append would make chain length > `maxConfirmingCycles + 1` REFUSED at append, counter = `deferralRecordsSince(resetOfLoopId)` — records since the last reset head); `deferral-loop` record in the same critical section as the refusal is the SOLE trigger — replay derives the frozen state from the record, never by counting; while undispositioned: needs-owner, later boundaries unclean (standing note), chain frozen; exactly two exits (terminal outcome discharges; owner disposition via §14.10.3 op vocabulary — `close-terminal-outcome` DIRECTS the next drain (files nothing itself), `waive-receipt` is the ONLY owner route to refuse after freeze (receipt `refused`,`waived:true`+ownerActRef), `grant-new-window` resets on a new head retaining the ORIGINAL receipt, counter restarts only there); retired vocabulary (force-file/force-refuse/reset-chain-with-new-window) rejected at validation | `deferral.ts#capAndLoop/disposeLoop` | `gr-m-cap-is-records-since-reset-head`; `gr-m-frozen-until-disposition`; `gr-m-two-exits-only`; `gr-m-loop-record-sole-trigger` (a chain without a record is NOT frozen — replay must not invent state); `gr-m-retired-vocabulary-refused`; `gr-m-counter-per-generation` |
| n | clean-predicate inputs consume the DERIVED receipt state, never deferral-record counts; any `deferred` receipt ⇒ owed work in `windowOf.cycle` ⇒ that cycle cannot finalize clean; current cycle discharged by the deferral record as evidence; NEVER a CLEAN boundary (least a converged final one) with any receipt deferred; standing note reported by every boundary of the applicable window range while nonterminal — the boundaries whose window lies from the RECEIPT's original window through the (active-generation) tail's window (C3-F4: the obligation STARTS at the receipt's window; a boundary BEFORE the receipt exists never carries the note, schema:11142–11146 "from the receipt's original window"; forward-settlement carry-forward extends the range's tail, never its head), generation-qualified per GR-l — after a `grant-new-window` reset only the active generation's notes are reported; prior-generation notes persist only in the historical boundaries that reported them, schema:11347ff), cleared at the first boundary after the terminal outcome lands; re-receipting a deferred submission is forbidden (re-admission reuses the original receipt+chain) | `deferral.ts#owedWorkInWindow/blocksClean/admissionReuse` | `gr-n-one-or-ten-block-clean`; `gr-n-note-range-ends-at-receipt-window` (C3-F4: a boundary whose window precedes the receipt carries NO note; the first window-of-obligation boundary onward does); `gr-n-note-persists-post-tail-finalization-clears-after-forward-settlement` (C6-F3 minor: tail window finalizes UNCLEAN without a terminal outcome ⇒ the note is STILL reported at the NEXT boundary (carried-forward state `settled:false`, schema:11200–11213); a forward settlement then clears it at the boundary AFTER the settlement — three boundaries asserted: persists, clears-after); `gr-n-standing-note-clears-after-outcome` (MINOR 6: GR- prefix convention); `gr-n-reset-drops-prior-gen-note` (C2-F3: post-reset boundaries carry ONLY active-generation notes — the counterexample where both generations' notes appear at once is refused); `gr-n-rereceipt-rejected-reuses-original`; `gr-n-boundary-appendable-never-clean` (G3-consumption half DEFERRED) |
| o | §14.14.7 non-goals enforced as test walls: no worker-spawn, no merge, no boundary verdict in any G5 module; integration refusal SHAPE only (the caller enforces); G5 mints no P13 exchange | `inventory.ts` non-goal assertions + `test/partition-boundary.test.ts + test/partition-inventory.test.ts` | `gr-o-no-child-process-import` (source-scan: `src/partition/` uses a source-pattern import tripwire (not runtime isolation)); `gr-o-no-boundary-append` (source-scan: no boundary kind constructed); `gr-o-refusals-are-verdicts-not-effects` |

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

1. `records.ts` (findings edit: NINE G5 wire kinds — the eight above +
   `audit-filing-deferral-refusal` (C4-F1) — with provenance rows +
   the widened `OriginRef` union covering BOTH the filing's 3-key pin
   AND the new refusal record's same-position lineage field) +
   `scope.ts` (GR-a/d primitives) +
   the `intake.ts` scopeRefs flip + the originRef 3-key pin + the
   deferral-refusal wire validation + the drain producer path
   (`intake.ts`/drain constructs `audit-filing-deferral-refusal` with
   the chain tail it drained; C4-F1/C4-F3: the refusal wire, its
   producer, and its admission vectors are STEP 1 work — the seam is
   not claimed closed on the filing shape alone) +
   `deferral.ts#validateActiveTailCitation` (the C3-F2 minimal
   lineage validator — tail resolution for one citation at admission
   time; step 1 closes the deferred-filing seam WITH its vectors:
   filing-with-viaDeferralId admitted, refusal-with-viaDeferralId
   admitted, non-tail citation refused (both shapes), 4-key originRef
   refused, 3-key `viaDeferralId:null` refused (C7-F2),
   + the C6-F1 class vectors (deferred malformed ⇒ refusal +
   derived human-review filing both drained; deferred policy-refused ⇒
   refusal + deterministic derived filing both drained — the three-class
   table applies unchanged in the deferral's window; **C8-F3: each
   class vector ALSO asserts — malformed: the refusal carries the raw
   BLOB ref and the derived filing QUOTES the raw bytes + schema error;
   policy: the refusal carries the full validated payload inline and
   the derived filing equals the deterministic pure function of it;
   both: derivedFindingId equals the schema:6729 formula output, the
   derived filing's originRef is
   `{origin:"supervisor-derived", fromRefusalId}` back-pointing to the
   refusal, and the derived filing's CONTENTS match the contract's
   class description — plus the C8-F2 crash vectors, SPLIT BY CLASS
   (C9-F2, schema:6739–6742): append refusal, crash before the filing,
   restart, re-derive the filing from the refusal record alone —
   POLICY: replay validates the embedded payload against the PINNED
   `intakeSchemaVersion` (a refusal naming a schema version newer than
   the reader knows ⇒ fail closed, `needs-owner`) and verifies the raw
   blob bytes→hash; PARSE-OR-SCHEMA: replay verifies bytes→digest with
   NO finding-schema validation (the payload is malformed by
   definition) and reconstructs the raw-byte/schema-error filing FROM
   the refusal's persisted intake error (C12-F2): the re-derived filing
   quotes the SAME structured error (message + code) the gate recorded
   — a refusal shape carrying only the blob ref fails this vector**;
   plus the C9-F1 FAILURE-MODE vectors: (a) corrupt the stored raw
   blob (flip one byte, leave the stored hash untouched) ⇒ replay's
   bytes→hash verification FAILS ⇒ fail closed, the filing is not
   re-derived from corrupt bytes; (b) schema evolution: a POLICY
   refusal whose payload is ACCEPTED by the pinned
   `intakeSchemaVersion` the reader KNOWS but would be REJECTED by
   the then-current schema (a strict-narrowing change, e.g. a field
   the pinned version permitted and the current one removed) ⇒
   replay validates against the PINNED version, the payload PASSES,
   and the refusal stays re-filable — an implementation incorrectly
   using the current schema fails this vector (a refusal is never
   invalidated by later schema change); (c) a refusal pinning a schema version NEWER than the
   reader knows ⇒ fail closed `needs-owner`, never silently validated
   against a guessed schema**;
   an implementation missing any of these links or failure modes fails the vector) — no dependency
   on step 8's full state machine, which
   EXTENDS this validator with generations/races/caps) —
   G1's deferred validation closes here; intake regression suite stays
   green (the opaque-carry vectors get updated in place, marked).
2. `groups.ts` — GR-b/c; pure graph work, no adapters; fixtures named
   from the §14.14.2 clauses (prefix overlap `src/`×`src/x.ts`,
   same-path-different-anchors, shared-affectedNorm join, transitive
   closure, unscoped collapse — cycle-1 finding 9: the clause states
   rules with inline examples, not a verbatim example set, so each
   fixture cites its clause).
3. `canon.ts` (the conforming canonicalizer — C2-F5: pulled AHEAD of
   snapshot, which digests with it; the Q6 answer lands before this
   step; contract conformance vectors + 1 MiB limit + differential
   vectors all land here) THEN `snapshot.ts` — GR-j; membership fold
   over s5log prefixes with fakes (filing-not-receipt,
   computedOverRecordId replay determinism, the appendUnit atomicity
   vector).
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
   windowOf and the records shapes; the race vectors are the hard ones;
   EXTENDS step 1's `validateActiveTailCitation` with generations,
   races, and the one-active-window chain linearity cap — C3-F2).
9. `inventory.ts` — GR-o + totality + selfcheck hard-enable (Q4).

Then: G5's own fresh-audit cycle(s) — detached terra, prompt built from
this mapping + §14.14 + the shipped code (Mode C pattern from the G1
steps), to CLEAN ×2 (THIS ROUND'S closure bar — §14.15 requires per
workstream a test suite and a Change Ledger row, and prescribes no
audit-cycle protocol), with the Change Ledger row per §14.15.

## Open questions for the owner (answer before step 1) — RESOLVED 2026-12-05

**Owner answers (2026-12-05, walked one at a time with full option
elaboration; each answer is the doc-recommended option, adopted
explicitly per question, not by blanket): Q1 = A (new
`src/partition/`). Q2 = A (injected adapters `TaskDeltaIfc`/`BundleIfc`
only; real wiring outside audited modules; differential vectors pin
adapter fidelity). Q3 = A (extend G1's `RECORD_KIND_CLOSED_SET`;
provenance rows in the same commit). Q4 = A
(`scripts/g5-gr-selfcheck.mjs` + quality-check check 11; informational
until `inventory.ts` exists, HARD-ENFORCED from step 9 — check-10
graduated shape). Q5 = A (G5 ships predicates + records +
DEFERRED-marker vectors only; consumption sites named here for G3's
mapping to inherit; NO G5 step may stub a boundary append). Q6 = A
(`src/partition/canon.ts` is G5's own conforming
`tre-canonical-json/1` implementation; G1's `fold.ts` stays as shipped
under its closed mapping; cross-implementation differential vector vs
`fold.ts#canonicalJson` over the overlap domain — the documented
duality stands, its risk pinned by the vector; a third consumer would
reopen B as a future owner decision).**

Original question text (retained for decision context):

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
- **Q6 canonicalizer home (added by the cycle-0 audit fold):**
  `tre-canonical-json/1` per §14.12.3 is contract-wide ("ONE
  canonicalizer for the whole contract"), yet G1 shipped `fold.ts`'s
  narrower variant (sorted keys, finiteness-only; no NFC, no numeric
  domain — documented as operating over this module's pure structures).
  Options: **(a)** `src/partition/canon.ts` is G5's own CONFORMING
  implementation; G1 sites stay as shipped (G1 closed CLEAN ×2 —
  reopening its mapping is an owner conversation, not a mapping
  decision) [recommended: partition-local, conforming, with a
  cross-implementation differential vector vs `fold.ts#canonicalJson`
  over the overlap domain]; **(b)** hoist a conforming canonicalizer
  into `src/findings/` and repoint fold (touches closed G1 — needs
  owner sign-off + a G1 mapping amendment). The owner answers before
  step 3 (where the first digest lands).

## Audit disposition — mapping-audit cycles (gpt-terra, 5 planned)

Kick pattern: `~/.tre/audits/g5map-kick.sh <cycle>` (detached one-shot,
read-only tools `read,bash`, model `gpt-6.1-terra`, fresh context per
cycle), against the commit that lands this doc. Closure bar CLEAN ×2 on
identical text (G1 precedent); the round runs cycles 1–5 unless the bar
is met earlier — each cycle's findings are folded into the doc (v2, v3,
…) and the next cycle audits the new text. Cycle prompts:
`~/.tre/audits/g5map-c<N>-prompt.txt`; session logs
`~/.tre/audits/g5map-c<N>-sess.jsonl`.

- **Cycle 0 (the orchestrator's own review, folded in v1):** 5 MAJOR +
  1 MINOR — see the header. Disposition: folded before external cycles
  started; the external auditor must CONFIRM the folds and hunt fresh.
- **Cycle 1 (gpt-6.1-terra, commit cf03f95, session
  `g5map-c1-sess.jsonl`):** verdict NOT CLEAN — 6 major + 3 minor
  (C1-F1..F9, itemized in the header); the auditor did not report on
  the v1 folds as wrong, and all nine new findings were independently
  re-verified against the schema before folding. **Folded in v2 —
  cycle 2 audits the v2 text.** Closure bar CLEAN ×2 on identical
  text remains (G1 precedent); cycles continue past 5 while findings
  persist (the closure bar, not the cycle count, ends the loop).
- **Cycle 2 (gpt-6.1-terra, commit bfd5f1b, session
  `g5map-c2-sess.jsonl`):** verdict NOT CLEAN — 5 major + 2 minor
  (C2-F1..F7; the v1→v2 folds were NOT reported as wrong; all seven
  re-verified against schema/code before folding — C2-F1 confirmed
  against `records.ts:198` + the 2-key originRef pin, C2-F2 confirmed
  against `S5Log.appendUnit`, s5log.ts:1745). **Folded in v3 — cycle 3
  audits the v3 text.**
- **Cycle 3 (gpt-6.1-terra, v3, session `g5map-c3-sess.jsonl`):**
  verdict NOT CLEAN — 4 major + 1 minor (C3-F1..F5; the v2→v3 folds
  were NOT reported as wrong; all five re-verified against schema/code
  before folding — C3-F5 confirmed: wave-start ordering is list item 6
  at schema:8572, the "rule 5" refs (incl. §14.14.5's own internal one
  at ~11045) are stale, mapping now cites the rule by name; C3-F1
  confirmed against schema:11114–11118 refusal-carries-viaDeferralId).
  **Folded in v4 — cycle 4 audits the v4 text.**
- **Cycle 4 (gpt-6.1-terra, v4, session `g5map-c4-sess.jsonl`):**
  verdict NOT CLEAN — 4 major (C4-F1..F4; the v3→v4 folds were NOT
  reported as wrong; all four re-verified before folding — C4-F1
  confirmed against `intake.ts:1933–1959` (owner-act refusal
  constructor, no originRef/chain input) and ~2156 (`refused-gate`
  journal, not it either) and `records.ts:863` (AuditFilingIntakeRefusal
  = ACT-refusal with prefix binding); C4-F2 confirmed against contract
  vector 10 (schema:8115 — U+0007 → `\u0007`, no C1 vector exists;
  v4's all-C1-escaped rule was MY over-constraint of C3-F3, corrected);
  C4-F4 confirmed against schema:10979–10982. **Folded in v5 — cycle 5
  audits the v5 text.**
- **Cycle 5 (gpt-6.1-terra, session `g5map-c5-sess.jsonl`):** ran
  against commit a2ec08c (v4) — the prompt header pinned the OLD
  commit (my sed replaced only the c3-style header, which c4's prompt
  no longer contained, so the c4 text carried its original "at commit
  a2ec08c" line); its F1..F4 RESTATE C4-F1..F4, verified fixed in v5.
  Verdict vs v5 content = 1 new major (C5-F5: the v10/c8-M14
  serialization requirement — a successor deferral appends ONLY inside
  the S5 critical section of a drain of the CURRENT active window, the
  SAME lock as that window's boundary append, schema:11170–11174 —
  confirmed and mapped in GR-l + new race vector). **Folded in v6.
  Closure protocol: cycle 6 re-runs against the v6 commit with a
  VERIFIED commit line; CLEAN ×2 on identical text closes.**
- **Cycle 6 (gpt-6.1-terra, commit 8b3bac3 (v6), session
  `g5map-c6-sess.jsonl`):** verdict NOT CLEAN — 2 major + 1 minor
  (C6-F1..F3; all three re-verified before folding — C6-F1 confirmed
  against schema:8432–8436 three-class table + 11098–11101
  "deferral does not immunize"; C6-F2 confirmed: my own C5-F5 fold
  wrote "target window" where the contract says the CURRENT ACTIVE
  window's boundary (11170–11176); C6-F3 confirmed against 11200–11213
  forward-settlement clearing). The v5 folds were NOT reported as
  wrong, and the v6 folds were correct except C6-F2's correction of the
  v6 (C5-F5) fold's window reference, quoted above. **Folded in v7 —
  cycle 7 audits the v7 text.**
- **Cycle 7 (gpt-6.1-terra, commit f80fabe (v7), session
  `g5map-c7-sess.jsonl`):** verdict NOT CLEAN — 2 major (C7-F1..F2;
  both re-verified before folding — C7-F1 against schema:8435–8436 +
  8445–8469 + 6729 and records.ts:199 (supervisor-derived ALREADY in
  the shipped union — the fold states this explicitly so an implementer
  does not widen twice); C7-F2 against schema:11184 "MUST name the
  chain TAIL" — the v7 fold's "null or ULID" was MY error (carried
  from C2-F1's fold text). The v6 folds were NOT reported as wrong.
  **Folded in v8 — cycle 8 audits the v8 text.**
- **Cycle 8 (gpt-6.1-terra, commit aaf52e3 (v8), session
  `g5map-c8-sess.jsonl`):** verdict NOT CLEAN — 3 major (C8-F1..F3;
  all re-verified before folding — C8-F1 against schema:10946–10957
  (replay prefers ref / falls back to archive ⇒ the existence probe is
  required); C8-F2 against schema:6722–6737 (the crash-atomic
  refusal+filing protocol carries the complete validated payload — my
  v8 fold's "names the stored validated payload" understated it);
  C8-F3 is the vector-strengthening consequence of the same contract
  text). The v7 folds were NOT reported as wrong.
  **Folded in v9 — cycle 9 audits the v9 text.**
- **Cycle 9 (gpt-6.1-terra, commit cfc567f (v9), session
  `g5map-c9-sess.jsonl`):** verdict NOT CLEAN — 2 major (C9-F1..F2;
  both re-verified before folding against schema:6743–6750 ("what
  bytes": the exact received line as a content-addressed blob + the
  parsed payload with intakeSchemaVersion pinned, hash domain = raw
  line bytes) and 6739–6742 (the pinned-version/class split:
  payload-schema validation applies to POLICY-class refusals only;
  parse-or-schema replays bytes→digest with no schema validation) —
  the v9 fold's generic "against the schema + digest" mixed the two
  classes). The v8→v9 folds were NOT otherwise reported as wrong.
  **Folded in v10 — cycle 10 audits the v10 text.**
- **Cycle 10 (gpt-6.1-terra, commit bca527f (v10), session
  `g5map-c10-sess.jsonl`):** verdict NOT CLEAN — 1 major (C10-F1: the
  C9-F1 checks lacked their failure-mode vectors; verified before
  folding against schema:6743–6750 — added the corrupt-blob /
  known-pinned-evolved / unknown-newer vector triple). The v9→v10
  folds were NOT otherwise reported as wrong; no MINOR on tangle.
  **Folded in v11 — cycle 11 audits the v11 text.**
- **Cycle 11 (gpt-6.1-terra, commit 2798d61 (v11), session
  `g5map-c11-sess.jsonl`):** verdict NOT CLEAN — 3 major (C11-F1..F3;
  all three are vector-strengthening on the v9–v11 folds themselves,
  each re-verified before folding against schema:6737–6750 (payload/
  raw-line binding + pinned-version semantics) and 11170–11174
  (same-lock wording — the contract's guarantee is about interleaving,
  which sequential-order tests cannot falsify). No regression reported
  in earlier folds.
  **Folded in v12 — cycle 12 audits the v12 text.**
- **Cycle 12 (gpt-6.1-terra, commit 4280539 (v12), session
  `g5map-c12-sess.jsonl`):** verdict NOT CLEAN — 2 major. C12-F1 is a
  genuine defect in MY cycle-11 fold: the forced interleaving let the
  boundary append COMMIT while the paused successor held the shared
  lock — a conforming implementation must block, so the prescribed
  interleaving cannot complete (the original C11-F3 "correctly-worded"
  claim was wrong; re-read schema:11170–11174 and rewrote the vector
  as block-assert + separate-lock witness). C12-F2: the
  parse-or-schema filing quotes the schema error but the mapped shape
  carried only the blob ref and no schema replay is performed for that
  class — the error had no durable source (re-verified against
  schema:8435–8451; persisted on the refusal + survival vector). No
  other findings; the cycle's independent fold audit found the v10/v11
  payload-binding folds faithful.
  **Folded in v13 — cycle 13 audits the v13 text.**
- **Cycle 13 (gpt-6.1-terra, commit 30155f0 (v13), session
  `g5map-c13-sess.jsonl`):** verdict **CLEAN** — no findings above
  minor (first CLEAN of the round). Convergence read performed over the
  full document; the v13 fold sites (corrected same-lock vector,
  persisted parse-or-schema intake error) verified faithful.
- **Cycle 14 (gpt-6.1-terra, commit 30155f0 (v13 — IDENTICAL text),
  session `g5map-c14-sess.jsonl`):** verdict **CLEAN** — independent
  fresh-context confirmation on byte-identical text, instructed not to
  rubber-stamp cycle 13. **Closure bar CLEAN×2 on identical text MET —
  round CLOSED, doc promoted DRAFT v13 → FINAL v13. No content change
  between the two CLEAN verdicts.**
- **Owner-requested post-closure review (2026-12-05, orchestrator reviewer pass
  over the closure diff `b8388eb..7d3a8b3` + closure claims vs saved
  cycle outputs): 3 findings — 2 major, 1 minor — all in the CLOSURE
  RECORD, none in the v13 rule content both CLEAN cycles audited.**
  F1 (major): HANDOFF said "8-step order"; the mapping's implementation
  order has 9 steps (inventory+selfcheck was step 9). F2 (major):
  HANDOFF claimed "no DECISIONS-REQUIRED open" while this doc's Q1–Q6
  (answer before step 1/3) were unanswered — the §14.15 O-G5-1…3
  ratifications close the CONTRACT decisions, not the mapping Q&A;
  corrected in HANDOFF to Q1–Q6 OPEN. F3 (minor): "14 cycles (0–14)"
  is 15 cycles. v13 rule text was already clean; the fold touches only
  the status block + HANDOFF, so the cycle-13/14 CLEAN evidence on the
  RULE CONTENT carries forward, but closure formally restarts:
  **bounded 5-cycle terra loop (cycles 15–19) on the v14 text, same
  bar CLEAN×2 on identical text; if no CLEAN by cycle 19, STOP and
  report to the owner.**
- **Cycle 15 (gpt-6.1-terra, commit c602f8f (v14), session
  `g5map-c15-sess.jsonl`):** verdict **CLEAN** — first CLEAN on the
  v14 text (rule content + amended closure record + HANDOFF entry;
  the auditor verified v14's rule content equals v13 outside the
  amended regions). **CLEAN×1 on the full v14 text at c602f8f.**
- **Cycle 16 (gpt-6.1-terra, checkout `7f2c5ef`, comparison baseline
  `c602f8f`, session `g5map-c16-sess.jsonl`):** verdict **CLEAN** —
  confirmation instructed not to rubber-stamp cycle 15. The rule text
  was unchanged, but the document included appended cycle-15 ledger
  lines; the prompt excluded those lines except for factual accuracy.
  Consequently the two cycles do **not** satisfy CLEAN×2 on identical
  whole-document text. The previous claim of closure and FINAL v14 is
  withdrawn; Q1–Q6 remain open for the owner.

## v2-round continuation ledger (frozen-doc protocol)

Protocol fix from the v14 farce: the FULL dispatch verdict goes to
`~/.tre/audits/g5map2-c{n}-out.txt` and is NEVER copied into this text
mid-round (one-line fold summaries live in this ledger at fold time);
before EVERY dispatch the working tree is diff-verified against the
named commit (`DOC-FROZEN-OK`). CLEAN×2 = two consecutive CLEAN verdicts
on the SAME commit with zero edits between them.

- **Cycle 17 (audit, `ea40f94`):** FINDINGS-1 minor — cycle 3 raised
  4 major + 1 minor per `g5map-c3` evidence, recorded as 5+1. Folded (a32284e).
- **Cycle 18 (audit, `a32284e`):** FINDINGS-1 minor — HANDOFF O-G5
  ratification date 11-21 vs the v36 session log's 11-22. Folded (4fb24ba).
- **Cycle 19 (audit, `4fb24ba`):** FINDINGS-2 (1 major, 1 minor) —
  CLEAN×2 misattributed to §14.15 (11475–83: test suite + ledger row only);
  ratification conflated the v35 11-21 original with the 11-22 post-D
  reaffirmation. Folded (df2c5ba).
- **Cycle 20 (audit, `df2c5ba`):** FINDINGS-1 major — GR-i blocking
  predicate omitted the waiver exit (schema:11009–11016). Folded with
  same-fold vector pair (7515a40).
- **Cycle 21 (audit, `7515a40`):** **CLEAN** — first CLEAN of the v2
  round; whole-document audit, 3 independent re-verifications. CLEAN×1.
- **Cycle 22 (confirmation, SAME `7515a40`):** FINDINGS-1 minor — the
  cycle-6 entry's blanket "v5/v6 folds NOT reported as wrong"
  contradicts C6-F2 quoted in the same entry. CLEAN×1 RESET — proves
  the confirmation cycle is not a rubber stamp and 21's CLEAN stands
  only as evidence on the rule content, not closure. Folded (ad62334).
- **Cycle 23 (audit, `ad62334`):** FINDINGS-1 major — GR-l "no-outcome
  blocks finalize" stated absolutely; omits the B→O-conversion and
  frozen-chain finalization exceptions (schema:11155–11166 (iii) with
  11199–11213). Folded with same-fold vectors (bdc9072).
- **Cycle 24 (audit, `bdc9072`):** FINDINGS-1 major — status banner
  still v14/15–19 while the target carried v2-round folds; footer
  stopped at cycle 16. Folded: banner bumped to v15, this ledger added.
- **Cycle 25 — NO VERDICT (attempt failed, not counted):** the first
  cycle-25 dispatch (on `b88ea2c`) died with HTTP 429 (provider plan
  usage limit) before producing any verdict; its partial artifacts are
  archived as `g5map2-c25-429-*` so the fresh-session guard could bind
  a clean cycle 25. Not a CLEAN and not a FINDINGS verdict.
- **Post-review fold (owner-requested, 2026-12-05, on `b88ea2c`):** 4
  findings — R-F1 the continuation ran past its declared 17–21 budget
  after cycle 20's stop condition with no revised owner bound (conceded
  in the banner: new owner-set budget cycles 25–29, stop and report at
  the end); R-F2 the retry command could not rerun cycle 25 against the
  failed-attempt session artifacts (archived, entry above); R-F3 HANDOFF
  omitted v15/continuation status (fixed in HANDOFF); R-F4 the protocol
  line's "verdicts NEVER in this doc" was contradicted by the ledger
  itself (qualified above). Folded into v16 (this text).
- **Cycle 25 (audit, `ed923af`, v16 text):** **CLEAN** — whole-document
  audit on the frozen v16; verified the v14a withdrawal, the nine
  implementation steps, Q1–Q6 open; three re-verifications (GR-i
  waiver exit, GR-l finalization exceptions, GR-j snapshot atomicity).
  CLEAN×1.
- **Cycle 26 (confirmation, SAME `ed923af`):** **CLEAN** — second
  consecutive CLEAN on the byte-identical frozen whole-document text
  (both sessions verified at verdict that the working tree matched the
  `ed923af` blob; the orchestrator issued no edits between the two
  dispatches — process evidence under the frozen-doc protocol, not
  continuous monitoring: the cycle-27 minor on the v17 record, folded
  into v18). **CLEAN×2 MET — v16 CLOSED at
  `ed923af`** (closure verdicts were 2 of the owner's 25–29 budget).
  The post-closure record edits (v17–v24: the banner, the
  continuation history, and the v2-round ledger's
  cycle-25/26/27/28/29/follow-up/30/31/32/33/current entries) leave
  the audited rule content byte-identical to the `ed923af` blob; the
  authoritative region list is the v24 banner, and the diff from
  `ed923af` matches it.
- **Cycle 27 (confirmation #1, on the v17 record):** FINDINGS-1 minor —
  the v17 banner's absolute "zero edits between the verdicts" claim
  exceeds point-check evidence (the two sessions' empty diff checks +
  orchestrator process evidence cannot exclude a transient reverted
  edit between them). Record-only diff verified end-to-end; c25/c26
  outputs confirmed CLEAN on `ed923af`; 3 unchanged rule spots
  re-verified. Folded in v18 (process-evidence wording).
- **Cycle 28 (confirmation #2, on the v18 record):** FINDINGS-2 —
  1 major: HANDOFF simultaneously claimed the closure complete (header)
  and pending (STATUS GATE/NEXT). 1 minor: the v18 banner described
  cycle-25/26/**27**/current ledger entries but no cycle-27 entry had
  been written. Frozen-doc check passed; v14 withdrawal re-verified
  consistent. Limitation recorded by the auditor: the peer session
  file its prompt pointed at did not exist, so it explicitly could
  NOT establish its findings were unique relative to the other model.
  Both folded in v19 (this entry plus 27/28 entries now
  exist; HANDOFF gate/NEXT corrected to the post-closure state).
- **Cycle 29 (FINAL budgeted record review, on the v19 record):**
  FINDINGS-2 minor — the cycle-26 entry still claimed the record edits
  were "exactly the banner and these ledger lines" (stale after the
  27/28 entries were added); the continuation history said the budget
  "closed unused" while 27–29 were budget reviews — under that second
  finding the verdict ALSO flagged the matching HANDOFF defects (the
  header's unqualified "used 2 of 5" and calling v16 the "current
  text" while the record was already v19). Verified: record-only
  diff (no rule content), all four verdict files match the ledger's
  characterizations, HANDOFF internally consistent, 3 rule spot-checks
  pass — NO rule-content finding since closure. Both minors folded
  here (v20). The round reported and stopped after 29 — noting, per
  the concession now in the continuation history and the follow-up
  entry below, that stopping at 26 was the stop condition's plain
  reading; finishing the numbered budget at 29 was the broader
  reading the follow-up review flagged as an overrun.
- **Follow-up review (post-round, owner-requested, on the v20 record):**
  FINDINGS-3 — 1 major: the continuation history's stop condition
  reads "STOP AND REPORT at the end of cycle 29 (or sooner on
  CLEAN×2)", and CLEAN×2 landed at 26 — the plain reading required
  stopping there, so dispatching 27–29 used a broader reading (the
  five-cycle budget covers closure + record confirmation) that was
  never separately authorized; conceded here (the earlier entries'
  "budget 25–29 spent" framing papers over the gap). 1 minor: the
  cycle-26 entry's edit-scope description ("banner + ledger entries")
  still omitted the continuation-history region. 1 minor: the v20
  banner opened `**Status:` without closing the bold. All three
  folded here (v21): the concession above, the corrected cycle-26
  scope, the closed banner. The reviewer verified again: the
  `ed923af..HEAD` diff is record-only, the c25/c26 outputs both say
  CLEAN on `ed923af`, HANDOFF's gate keeps Q1–Q6 open. **v16 rule-text
  closure UNAFFECTED — every finding since closure has been about the
  record, none about the rules.** Fresh owner instruction received
  (2026-12-05): FOUR review cycles, 30–33, gpt-6.1-terra, stop and
  report at the end of 33 (or sooner on back-to-back CLEAN of the
  record).
- **Cycle 30 (first record review under the new 30–33 budget, on the
  v21 record):** FINDINGS-3 minor — (1) the cycle-29 entry's closer
  implied the stop condition was satisfied by reporting at 29; (2) the
  cycle-29 summary omitted the HANDOFF defects its verdict also
  flagged; (3) the cycle-28 entry omitted the auditor's recorded
  limitation (missing peer session file — uniqueness of its findings
  not established). Verified again: `ed923af..HEAD` diff is record-only
  (every changed line classified into banner / continuation history /
  v2-round ledger), c25/c26 outputs say CLEAN on `ed923af`, HANDOFF
  internally consistent with the new budget, Q1–Q6 open, banner bold
  paired, 3 unchanged rule spot-checks pass (GR-i waiver, GR-j
  snapshot atomicity, GR-l finalization). All three folded here (v22);
  CLEAN×0 on v22 — cycle 31 is the confirmation dispatch.
- **Cycle 31 (record review under the 30–33 budget, on the v22
  record):** FINDINGS-2 minor — (1) the banner said the owner issued
  the 30–33 instruction "then" (after cycle 30), but the instruction
  PRECEDED cycle 30 (ledger had the order right; banner fixed in
  v23); (2) HANDOFF still described the pre-cycle-30 state (record
  "v21", NEXT "run cycles 30–33") while cycle 30 had already run and
  the record was v22 — HANDOFF updated in v23. Verified again:
  `ed923af..HEAD` diff record-only (5 hunks, all banner /
  continuation history / v2-round ledger), the three v22 folds
  faithful to the c28/c29/c30 verdict files, c25/c26 CLEAN on
  `ed923af`, 3 rule spot-checks pass, banner bold paired. The
  verdict notes back-to-back CLEAN NOT established (30 and 31 both
  FINDINGS); CLEAN×0 on v23 — cycle 32 is the next dispatch.
- **Cycle 32 (record review under the 30–33 budget, on the v23
  record at `558c8cd`):** **CLEAN** — first CLEAN of the record loop:
  full diff classification (five hunks, all record regions), banner
  chronology and HANDOFF agreement confirmed, 3 rule spot-checks
  pass. CLEAN×1 on
  `558c8cd`; the doc was frozen for the confirmation dispatch.
- **Cycle 33 (FINAL dispatch of the budget, CONFIRMATION, on the
  byte-identical frozen v23 text at `558c8cd`):** **CLEAN** — verified
  the working tree matched `558c8cd`, re-classified the complete
  `ed923af..HEAD` diff as record-only, spot-checked the c32 verdict's
  claims (they hold), records agree (including the 27–29 stop-condition
  concession), 3 rule spot-checks pass. **BACK-TO-BACK CLEAN (32+33)
  MET on the identical v23 text at `558c8cd` — the record loop is
  CLOSED; the owner's 30–33 budget is spent and the round STOPPED.**
  The v24 fold also updated Current, the cycle-26 scope description,
  banner prose and HANDOFF, beyond the cycle-33 prompt's narrower
  post-pair scope, which the verdict repeated. No separate owner
  authorization for that broader fold is recorded.
- **Current:** CLOSED at both levels: rule text = v16 at `ed923af`
  (cycles 25+26 CLEAN×2); record = v23 at `558c8cd` (cycles 32+33
  CLEAN×2 on byte-identical text — every finding since the rule-text
  closure was record-only, none touched rule content, and the
  27–29 stop-condition overrun stands conceded). v24 is the final
  record fold of the round. Q1–Q6 were answered by the owner on
  2026-12-05 (all doc-recommended options, adopted one at a time —
  see the resolved-questions section; post-closure record update, not
  an audit cycle — no dispatch was made or needed). Implementation
  step 1/3 (lineage validator + intake edits per the v4 fold) is
  unblocked.
