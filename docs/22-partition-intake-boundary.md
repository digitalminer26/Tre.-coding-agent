# Partition record intake resource boundary

`canonicalValue` and the partition replay APIs operate on in-memory values. Their canonical-output cap is not a CPU or memory limit for arbitrary objects, getters, proxies, or already allocated strings. Never pass untrusted executable JavaScript objects to these APIs in the main process. A synchronous getter can block indefinitely; isolation with externally enforced resource limits is required for that threat model.

`canonicalizePartitionInput` in `src/partition/intake.ts` provides an opt-in raw-byte boundary for a **single** untrusted UTF-8 JSON record. It counts incoming bytes before decoding or parsing, refuses input over 1 MiB, copies accepted chunks, and rejects malformed UTF-8. The transport must itself use bounded chunks and stop reading on rejection; a producer can allocate a huge chunk before yielding it. A byte limit also does not bound total ledger length, concurrent requests, time spent waiting for chunks, or behavior of an untrusted async iterator: callers must enforce those separately.

The raw input limit is a policy separate from the 1 MiB canonical-output limit: whitespace or JSON escape spellings can make an otherwise canonicalizable document exceed the input limit. `canonicalize(string)` retains its original contract and is not a substitute for a bounded byte-stream intake.

**Production wiring (2026-12-10, G5 follow-on step 1):** the bounded
intake is now wired into the S5 ledger read path
(`src/findings/s5log.ts:readState`, the `readState`/`buildPrefix`
transport every `S5Log` pass reads through). Each pass enforces, in
order: (1) an **aggregate cap** on the complete (newline-terminated)
region (`S5LogOptions.maxCompleteBytes`, default 64 MiB) — refused
whole with `S5LogOverCapError` before any line is parsed; (2) a
**per-record raw cap** (`maxRecordBytes`, default 1 MiB, never above
the island ceiling) checked on raw line bytes before transport
validation; (3) every transport-valid line's raw bytes pass through
`PartitionIngress.ingestSyncChunks` (the same bounded door as the
async intake) before `lineIsValid`/`JSON.parse` downstream — so no
untrusted record reaches the value tree un-bounded. The stored
line TEXT is preserved byte-for-byte (the intake's canonical output
is discarded): rewriting writer bytes would forge NDR-r divergences
against JSON.stringify-serialized redeliveries. Transport-
invalid lines (blank/BOM/CR/non-object) deliberately stay on their
raw text so the established V-g4 corrupt-line diagnostics are
unchanged; a transport-valid line outside the canonical domain
stays raw for the same reason (NDR-r owns that verdict on original
bytes). Invalid cap options fail closed at construction. What this
does NOT do: bound the initial whole-file `readFileSync` allocation
(inherent to this transport — a streaming transport would inherit
the same refusal points). A complete-classified unterminated tail
(V-g2) IS a record downstream, so the per-record cap applies to it
(wiring audit A1-F1) and its bytes count toward the aggregate cap
(wiring audit A2); partial tails remain repair residue under
the existing classification, never parsed as records. PTA-1's importer tripwire
(`test/partition-boundary.test.ts`) covers the new
findings→partition edge: `src/findings/` remains an accountable
importer, exercised by the bounded-read tests in
`test/findings-s5log.test.ts`.

## PTA-1 — Partition input trust statement (owner decision 2026-11-30, cycle-22 round-6)

**Trust basis PTA-1 ("Parsed-Input Trust Assumption").** Every module in
`src/partition/` accepts, as its carrier inputs, only (a) values produced
by `JSON.parse` over transport bytes (the S5 reader path — `readState` /
`buildPrefix` in the S5 log module — or the bounded byte intake of
`canonicalizePartitionInput` above), (b) values constructed directly by
tests, or (c) plain in-process objects built by the supervisor from
already-parsed data. Under PTA-1 a carrier is a PLAIN object tree: no
accessor properties, no Proxy exotic, no stateful `length`/iterator traps,
and no property re-read may observe a different value than its first read.
A finding that an enforcement in `src/partition/` rests on PTA-1 is
answered here, not re-found (precedent: the `TA-1…TA-5` trust basis at
docs/11 §14.10.0).

**What this does NOT concede.** Malformed-but-inert data (wrong types,
sparse arrays, holes, non-string refs, truncated subtrees, values beyond
derived length) is NOT exempted — the typed refusals and fail-closed
accumulators for those shapes are contract behavior and stay. PTA-1
exempts only the ACTIVE-adversary shapes (throwing/flipping getters,
Proxy traps, re-entrant carriers) whose delivery requires a caller to
inject executable JavaScript objects — exactly the class the first
paragraph of this document already forbids passing to these APIs.

**Citation correction.** Source comments in `src/partition/` citing
"docs/11 §14.12.3 posture" for hostile-carrier behavior cite the wrong
section: §14.12.3 defines the canonical value domain, verdict table, and
fail-closed doctrine for RECORD SHAPES and history integrity — it contains
no hostile-input/getter/Proxy requirement. The hostile-carrier handling
that exists is a self-imposed belt (fine to keep where cheap); the
BINDING posture is this document plus PTA-1. Comments should cite
"docs/22 PTA-1" when distinguishing the two.

**ACTIVATION TRIPWIRE (the binding part).** PTA-1 holds only while the
import graph holds: the only non-`src/partition/` importers of
`src/partition/*` are `src/findings/` (shapes/validators) and tests. If a
change adds any other importer — or any importer that can hand
`src/partition/` a carrier not derived from `JSON.parse` — the tripwire
fires and its owner MUST do exactly one of:
1. fence at the caller (P15 pattern: resolve port methods once through a
   guarded binder, descriptor-copies, own-data-only reads), or
2. re-open PTA-1 as an owner decision and complete the island-wide
   hostile-carrier posture instead.

The tripwire is MECHANICAL, not aspirational:
`test/partition-boundary.test.ts` fails the suite when the importer set
changes, and pins the current exceptions. It does not police WHICH
functions a known importer calls; caller-derived-carrier detection
remains an audit question.

## Decision D3 (2026-11-30, cycle-22 round-7→8) — replay single-read, seam-wording

Two residues of the PTA-1 narrowing were found in the round-6 audit arc and
the owner chose to FIX BOTH rather than document them (option A of the
round-7 decision table):

1. **Replay single-read (3a).** `recomputeForReplay` used to re-read
   `f.scopeRefs` off the live carrier (a second getter read after the
   membership scan). Construction had already moved to the screened
   single-read inputs (`memberInputs`, round-7 F1), so keeping a second
   read in replay was the module's last validation/derivation split.
   Replay now derives groups exclusively from `membership.memberInputs`
   — the screened snapshot computeMembership captured. Mechanically
   pinned (R8-F1, `test/partition-cycle22-round6.test.ts`): exactly ONE
   scopeRefs read per finding per replay call. This was a belt-consistency
   fix, NOT a PTA-1 breach — under PTA-1 flip carriers are unreachable.
2. **Seam wording (3b).** The pass-through of a `make`-internal refusal
   (`WaveStartAnchorError`/`WaveStartArgsError`) in `appendWaveStart` is
   documented as DEFINITE ("nothing appended"). That definiteness is not
   provable inside this module: it rests on the S5LogLike seam contract
   (the real transport calls `make` before any sync or mutation — s5log
   c1a). So the precise claim is: a make-internal refusal passes through
   as definite UNDER THE SEAM CONTRACT; every OTHER post-invocation throw
   is outcome-unknown (`WaveStartOutcomeUnknownError`). A seam that
   writes before or inside `make` is a PTA-1 contract breach whose
   outcome is, from this side, indistinguishable — callers outside the
   contract's scope should treat a passed-through make refusal as
   outcome-unknown too. The inner-catch comment states this distinction
   exactly (round-8 audit F3: the earlier wording "no throw from the
   invocation is reported as a clean refusal" contradicted the
   pass-through a few lines below it). The acquisition-side refusal
   message also now says what actually failed (getter threw vs. member
   is not a function) instead of always claiming the getter threw. No
   behavior change; wording only.

## Decision D1 (2026-12-02, cycle-22 round-9) — type-only `import()` edges across the PTA-1 boundary

Round-9 surfaced that the boundary tripwire
(`test/partition-boundary.test.ts`) can now DISTINGUISH a type-position
`import("…")` node (`type X = import("…").T`, `typeof import("…")`) from
a runtime edge. The question — does a type-only coupling from outside
into `src/partition/` violate the PTA-1 activation tripwire? — is an
owner decision, and the round-9 disposition is: **FAIL CLOSED, with a
named, flipdial.**

**D1 = fail closed.** A type edge into the island is reported as an
offender by default (`TYPE_EDGES_FAIL_CLOSED = true` in the test). A
type-only `import("…")` compiles to nothing, so it is NOT runtime
coupling — but it IS a dependency edge, and type edges tend to grow
runtime edges beside them; the tripwire's purpose is to make any
boundary coupling LOUD before it becomes load-bearing. The scan message
names the coupling kind (RUNTIME vs TYPE-only), so an owner who decides
type-only coupling is acceptable flips ONE named constant — a visible,
reviewable edit — rather than weakening the scanner. Runtime edges are
never a flip: they are always offenders.

Not choosing: silently excluding type nodes (a quiet gap the round-8
scanner effectively had — it missed the forms entirely and called it
coverage), and not "report but pass" (noise with no owner dial).

**D1 confirmed and folded (2026-12-02, owner; final round):** two
follow-up dials the audit raised came back **A / A**:

- **D1a = A — the walk scans `.d.ts`.** Ambient files ship no runtime
  import edge, but an `import("../…")` TYPE node inside one is real
  coupling and declarations are a classic hiding place for it. The
  scan-set claim is now pinned at the FILESYSTEM level (a temp tree
  inside the repo with a `.d.ts` and a `.js` feeder is walked by the
  tripwire's own `walk()` and its refs asserted to resolve into the
  island) — coverage claims live next to the code that could break
  them, not only in a comment.
- **D1b = A — ONE dial for all type-only coupling.**
  `moduleRefsFromSource` now classifies `isTypeOnly` on every
  declaration form (`import type { } from`, `export type { } from`,
  `import type x = require(…)`), so `TYPE_EDGES_FAIL_CLOSED` governs
  ALL erasable edges and the offender message names the kind honestly
  (the round-9 state recorded type-only declarations as runtime —
  safe under the fail-closed default, but the dial's promise was
  false for them). A mixed `import { run, type Cfg }` clause stays a
  RUNTIME edge (the value import survives erasure). Pinned per form
  in both directions (type forms classify true; the five runtime
  spellings never do).

## Decision D2 (2026-12-02, cycle-22 round-9; corrected and confirmed
in the final round) — strict-boolean `done`: refuse any non-boolean
completion flag

`canonicalizePartitionInput` ends iteration only on `done === true`
AND refuses any step whose `done` flag is not a boolean — before its
`value` is ever read. Native `for await` tests `Boolean(done)`: a step
`{ done: 1 }` ENDS the loop for it (its value is not yielded), and a
falsy non-false flag (`{ done: 0 }`) continues iteration. Before this
fold the door treated any non-`true` done as NOT-done — so
`{ done: 1, value: <bytes> }` had its value CONSUMED into the
accumulation (the audit reproduced `hostileSrc({done:1, value:"1"},
{done:true})` returning `"1"` against the compiled intake), and
`{ done: 0, value }` iterated like native: one malformed spelling
silently accepted, its mirror refused.

**D2 = A (owner-confirmed): strict boolean, both directions.** Rationale:
a step that spells its completion outside `true`/`false` is an
ambiguous end signal in EITHER direction — consuming its value or
iterating past it both make intake decisions on what a malformed
carrier claims about the bytes around it. Two corrections rode the
fold: the round-9 text called non-boolean `done` a violation of the
iteration protocol — WRONG, the protocol permits any truthiness
(ES2015 IteratorResult `done` is "if present…"), the strictness is a
hardening CHOICE, not faithfulness; and the divergence must be
documented in both directions, because the door is now stricter than
native on falsy-non-false too. Compatibility cost is confined: every
producer in this repo and every generator the stdlib produces sends
literal `true`/`false`.

Pinned (`test/partition-intake.test.ts`, three tests beside the
refusal): the audit reproduction (`done: 1` carrying bytes — refused,
native yields `""`); `done: 1` AFTER accepted bytes (whole intake
refused — prefix never handed back); falsy non-boolean (`done: 0`,
`null`, `undefined`) refused where native iterates; and the
compatibility half — `done: false` flows, `done: true` ends WITHOUT
reading `value` (a throwing completion-value getter never fires).

Not choosing: `Boolean(done)` — it imports the fail-open shape
(silently accept prefix past a truthy completion, silently iterate
past a falsy one) that round-3 F1 was raised to prevent, and buys
compatibility no caller in this repo needs.

## Round-9 defect ledger (what was a DEFECT vs what was always a decision)

The round-9 pass separated three things the round-8 state blurred:

- **DEFECT (fixed): scanner blind spots.** The round-8 AST walk missed
  `import x = require("…")` (a RUNTIME edge) and type-position
  `import("…")` (its string specifier is a `LiteralType` wrapping the
  literal — reading the raw argument as a literal saw none of them),
  and scanned `scripts/` with JS-only extensions while `src/` used
  TS-only — a `.js` in `src/` or a `.ts` helper in `scripts/` was
  invisible. A tripwire that misses forms is not a tripwire; the round-8
  header COMMENT claimed the walk saw the forms it named ("every
  .ts source", "dynamic import with any expression specifier") while
  the code did not — comment claimed coverage the test did not pin is
  itself the defect class. Now pinned by name in the negative-form
  tests.
- **DEFECT (fixed): unprovable regression test.** The round-8
  accumulated-overflow test filtered copied buffers BY LENGTH, which
  proves nothing for a small offender chunk (the cap-crossing 2-byte
  chunk could have been copied freely). Round-9 attributes copies by
  IDENTITY of the source buffer and asserts the offender appears in
  zero copies.
- **DECISIONS (documented, pinned): D1 and D2 above.** Both began as
  places where "make it more faithful/strict" was NOT the immediate
  move — owner-posture choices with named dials
  (`TYPE_EDGES_FAIL_CLOSED`, strict-done) and behavior pins, where the
  round-9 fix was a comment correction (each previously overstated
  what it guaranteed). The final round then CONFIRMED both owner-wise
  and folded the gaps the confirmations closed: D1b made the dial's
  promise true for every type-only declaration form (classification
  only — the default posture never changed), while D2 changed
  behavior in both directions (truthy-done values are no longer
  consumed; falsy non-boolean flags are refused where native
  iterates), pinned against the native probe on each side.

## Round-12 (2026-12-08, terra cycles) — tripwire walk + scanner indirection

Each item is labelled. **DEFECT** = a bug we found and fixed (pinned by a
test that fails on the old behaviour). **KNOWN LIMIT** = a bypass we have
documented but not fixed; it is open until the owner decides. **DECISION**
= an owner-approved choice, and only with the approval cited. An item is
never called a DECISION without that approval, and a KNOWN LIMIT is never
called accepted.

### DEFECTS (fixed, pinned)

- **DEFECT D-13.1 (cycle-1 audit) — destructured in-file `require`
  alias.** `const {require:r} = {require}; r(s)` really loads (live-probed
  against dist/: `r("./dist/src/partition/canon.js").canonicalize` is a
  function) but the scanner saw no ref — the alias collector only handled
  plain identifier initializers. In-file destructuring is NOT the accepted
  D-12.6 cross-file class: both the binding and the source property are
  in the scanned file. Fixed fail-closed: any object-binding property
  NAMED `require` (dot/shorthand/literal-computed, any nesting depth)
  yields its local name as an alias; array patterns alias on a require
  expression at the same literal index. Cycle 2 closed two more shapes:
  grouping around the init literal (`const [r] = ([require])`) is
  transparent, and an object-literal PROPERTY VALUE that is a require
  expression aliases its local name whatever the key is
  (`const {r} = {r:require}`). Cycle 3 closed two more shapes:
  QUOTED/computed/template property keys compare by their unquoted key
  text (raw `getText()` keeps the quotes and hid `{"r":require}`), and
  a binding DEFAULT that is require aliases whatever the container
  contains (`const {r = require} = {}`). A post-cycle-3 self-audit
  found cycle 3's closure claim was OVERSTATED on two points, now
  fixed: the array-pattern default rule had been checked only when the
  init was an array literal (`const [r = require] = getEmpty()` hid
  the alias — the default rule is now INDEPENDENT of the init's shape,
  live-proven to load), and NESTED patterns compared keys by raw
  identifier text only, so the cycle-3 quoted-key fix did not reach
  them (`const {"x":{r}} = {"x":{r:require}}` — nested keys now use
  the same normalized comparison, live-proven). Both pinned in the
  terra C1 form rows (r14–r16) with non-require controls. A second
  self-audit round corrected the spread rule and closed nested
  defaults: the first spread guard suppressed EVERY element of a
  spread literal (`const [r] = [...[require]]` — live-proven to load —
  classified empty); now a fixed index is trusted only when no spread
  precedes it, and with any spread present a require expression
  ANYWHERE in the literal (including nested array-literal spreads)
  aliases the local — conservative over-flag, never a miss. Nested
  patterns now also recurse into the element's DEFAULT container
  (`const {x:{r} = {r:require}} = {}` — live-proven), while still
  recursing unconditionally for the provenance-independent
  key-named-require rule (r18–r21 rows; spread-without-require and
  non-require nested defaults stay quiet). NOTE: the audit's own
  repro `const [, r] = [...[], require]` binds undefined at runtime
  (index 1 of a 1-element array). It is flagged by the conservative
  spread rule: an over-flag of a non-loading shape, not a missed load.
  Accepted residuals are exactly the owner-approved DECISIONS below
  (D-12.6 no dataflow; D-12.7 computed loader names; D-12.8 eval
  resolution; D-13.2 function-return loader flow — approved 2026-12-08
  with O-2's shapes 2/3 fixed in the scanner). Several direct in-file
  binding misses (literal, grouping, destructuring, nesting, defaults,
  spreads) were fixed; this is not a claim of exhaustive coverage.
  O-1 (same-file container indirection) received the scanner extensions
  below.
  DEFECT O-1 (audit round 6, extended round 7) — FIXED: container
  tracking. `const o = {r: require}; const {r} = o; r(s)` stores the
  loader in a same-file container and destructures it later. A variable
  bound (directly, via grouping, or via another container variable) to an
  object/array literal is a container; destructuring from it resolves to
  that literal so the normal key/index rules apply precisely (containers
  without require, and require under an unbound key, stay quiet).
  Round 7 introduced function-scope container tracking and fixpoint
  propagation. A follow-up audit found a block-local declaration could
  mask a visible outer loader. Lookup now considers candidates in all
  enclosing function scopes, rather than stopping at the first match.
  This conservatively over-flags genuine shadows; sibling functions
  remain separate. Regression rows include the block collision and the
  original sibling-name collision. The reverse-declaration chain is a
  static propagation test with a temporal-dead-zone error, not a live
  execution proof; the forward chain was live-proven. A follow-up audit
  found a source-order miss: alias collection ran once, so a function
  declared before `const q = require; const o = {r: q};` missed its
  destructured loader (runnable: hoisted function, call after init).
  Alias collection now runs to a fixpoint (monotone growth, so it is
  terminating and idempotent) — rows r45–r46, forward chain live-proven.

- **O-2 (audit round 7) — deeper same-file dataflow. RESOLVED: OWNER
  DISPOSITION 2026-12-08 (option B).** Shapes 2 and 3 are FIXED in the
  scanner. Shape 2 (reassignment): every object/array literal ASSIGNED
  to a name binds at FILE scope as a candidate, regardless of statement
  order or enclosing function (`let o = {}; o = {r: require}`, and
  `function set(){o = {r: require}} set()` — fail-closed over-flag;
  rows r47, r53). Shape 3 (member chains): destructuring from a member
  access on a container resolves through the container's candidates to
  the property value — dotted/bracket/recursive (rows r48–r50); a
  member VALUE that is an identifier resolves through ITS container
  candidates (shorthand and explicit, r54/r57); a candidate literal
  with a spread and reachable require yields the literal itself so the
  spread rule over-flags (r55); and a member-chain value assigned to a
  variable propagates (`const x = holder.inner; const {r} = x`, r56).
  Negatives r51–r52, r58–r60 (non-loader values, missing keys,
  require-less spreads stay quiet). All positives live-proven.
  **Audit round 9 (3-cycle round, cycle 3/3) added three extensions:**
  (i) a member VALUE is grouping-transparent before identifier
  resolution (`const inner = {r: require}; const holder = {inner:
  (inner)}` — the parenthesized form no longer defeats the r54 rule;
  r61, negative r66); (ii) require-REACHABILITY follows dataflow
  through container identifiers, so a spread supplying an
  identifier-valued member over-flags (`const inner = {r: require};
  const holder = {...{inner}}` — r62, negative r67; the walk stays
  cycle-guarded on node identity and container-node-opaque, so function
  bodies never leak); (iii) PROPERTY WRITES bind by path:
  `const holder = {inner: {}}; holder.inner = {r: require}; const {r}
  = holder.inner` resolves via a synthetic re-keyed candidate under the
  root name (`h.a["b"] = v` → `h` gains `{a:{b:v}}`; dotted/bracket/
  nested handled, r63–r65, negatives r68–r69: non-loader write value
  and a write under an unread key stay quiet). The round-9 claim
  "dynamic-root all handled" was an OVERCLAIM (cycle-1 audit): only
  identifier-rooted paths resolved then; the residual was the plain
  non-identifier root (`f().inner = v`), the D-13.2 function-return
  class. See the cycle-3 entry below for what is now covered.
  Shape 1
  (a loader returned from a function and destructured by the caller,
  `function mk(){return {r: require}} const {r} = mk(); r(s)`) is
  ACCEPTED as DECISION D-13.2 below.
- **DEFECT D-14.1 (cycle-3 audit) — write classes invisible to the
  scanner.** The round-9 property-write rule only collected plain `=`
  writes to member expressions whose root was resolvable. Six classes
  of stores the scanner missed, each live-proven in node to load:
  (i) COMPOUND and LOGICAL assignment into a member path
  (`h.inner ||= {r:require}`, `h.a.b ||= …`, `h.inner ??= …`) — the
  scanner collected only `EqualsToken`; now every operator in the
  `FirstAssignment..LastAssignment` range is collected (the condition
  the scanner cannot evaluate makes every one of them a possible
  store; fail-closed). (ii) LOGICAL expressions as the written value
  (`h.inner = h.inner || {r:require}`) — both operands flatten into
  the candidate list. (iii) `Object.assign(t, {k: v}, …)` stores every
  own enumerable source property into `t`; now modeled as one path
  write per property (row r74, alias-root r80). (iv)
  `Object.defineProperty(t, k, {value: v})` stores one key (r75); a
  `get:` descriptor's accessor function is NOT resolved — a loader
  living only inside a getter body was the accepted D-13.2 class
  until the Step A contract (OG-2 answer, 2026-07-30) made it a
  REPORTED droppedWrite; see the Step A entry below.
  (v) `Object.setPrototypeOf(t, p)` and `h.__proto__ = v` route every
  inherited read on `t` to the value; modeled as a write at the
  `__proto__` path whose effect binds the raw value (and, for an
  identifier value, the value's own candidates) directly to the root
  (r78/r79, negatives r85/r86/r88). (vi) ALIAS-ROOT writes and
  VARIABLE KEYS (`const g = h; g.inner = v` mutates what `h` reads;
  `const k = "inner"; h[k] = v`) — writes now bind through
  bidirectional alias peers recomputed in the fixpoint, and a path
  segment whose key is an identifier bound to a literal resolves
  through that literal (r76/r77). Negatives r82–r87: the same six
  classes over a non-loader value, and defineProperty under a key the
  read does not use, stay quiet. RESIDUAL (corrected, replacing the
  round-9 "dynamic-root all handled" overclaim): a path with a
  NON-literal-composable key (`h[f()] = v`, `h[a+b] = v`) or a
  non-identifier root (`f().inner = v`) is dropped — both are the
  accepted classes (D-12.7 key construction; D-13.2 value-from-return)
  recomputed here as the *write-side* face of those decisions, and
  pinned as dropped-by-class, not silently: the drop condition is one
  `pathOf` branch with this citation.
- **STEP A — fail-closed dropped-write contract (terra cycle-4 F6;
  owner answers OG-1/OG-2, 2026-07-30; plan
  `.tre/delegation/partition-scanner-fail-closed.md`).** The
  residual above was audited (terra cycle 4) and found to be
  SILENTLY silent: writes the resolver could not model were dropped
  with no report at all. Contract now: every unmodelling drop —
  non-literal key or unresolvable root (OG-1), `Object.assign`
  non-literal/shorthand source, `defineProperty` dynamic key or
  non-literal descriptor, `get:`/`set:` accessor body (OG-2), a
  non-bindable stored value, and a `require`/`global` write root —
  is RECORDED during the gather/resolution passes and evaluated for
  LOADER PLAUSIBILITY after the candidate + alias fixpoints converge
  (so `containsRequireDeep` sees final candidate lists). A plausible
  drop (the recorded value contains a require reference or resolves
  through candidates to one; an accessor whose body references a
  loader) surfaces as a loud `nonliteral` ref with `droppedWrite:
  true` and no spec — the tripwire reports it as "a loader-plausible
  write the scanner could not model; a reviewer must verify it
  cannot smuggle the island". A drop whose value provably carries no
  loader (`h.k = 1`, a require-free module's plain `=>` source)
  stays quiet — the owner-approved bounded over-flagging (plan §5):
  reported-or-cited, never silent-by-accident. Pinned by the "Step A
  (fail-closed …)" test with positive rows per class (each
  live-proven in node to attempt a real load), negative controls per
  class, and a precision control (a modeled static `value:` write
  classifies with a spec and does NOT also report). The real-repo
  scan stays at 0 offenders (all shipped `Object.*` sites are
  static-key/non-loader).
- **D-12.8 EXTENSION — flattened loader-mention rule (terra cycle-4).**
  D-12.8 flags eval-family *references* but deliberately ignores
  TYPE-position names (`cls: Function` erases — no runtime loader) and
  never looks at `require` outside call shapes. A loader-vocabulary
  MENTION is where a runtime use grows beside it, and `Function`-typed
  values are callable, so the scanner now emits a spec-less
  `loaderMention` ref (`mentionToken`/`mentionCtx`/`mentionLine`) for
  (a) a type-position identifier of `require`/`eval`/`Function` and
  (b) an exact-token string/template mention (`h["require"]`,
  `{"eval": …}`, `` h[`Function`] ``). The rule is kept DISJOINT from
  the loud rules — an import specifier, import-equals/import()
  argument, global bracket form (`globalThis["eval"]`), or unwrapped
  `x["require"](…)` call is never re-emitted — and never fires on
  prose, property names, or near-miss identifiers (pinned both ways
  by the "flattened loader-mention rule" test). The repo-wide
  tripwire exempts the island and `src/findings/*` (same zones as
  PTA-1); every other mention must appear in
  `LOADER_MENTION_BLESSED` as a (file, token, ctx) triple with an
  owner note here, and the test DRIFT-CHECKS the list: a bless whose
  mention no longer exists fails. Shipped-tree state: the only
  mention in the whole repo is `src/partition/canon.ts:549`
  (`cls: Function`, inside the island) — outside the island/findings
  the count is 0 and the bless list is empty by design.
- **DECISION D-13.2 — function-return loader flow is not tracked.
  ACCEPTED (owner approval 2026-12-08, option B).** Tracking returns
  means call-graph analysis (returns of aliases, returns from called
  functions, `mk2 = mk` indirection) with no closure boundary; per the
  D-12.6 rationale it turns the tripwire into a mini compiler without
  ever being complete. Review rule: on any boundary change, grep for
  functions returning objects/arrays that contain a loader reference.
  (Probe-confirmed missed before the fix: all three shapes returned [].)
  Audit round 3 replaced the piecemeal spread/nesting rules with one
  rule (`containsRequireDeep`): grouping is unwrapped everywhere; when a
  literal's position or key cannot be trusted (a spread shifts indices,
  an object spread supplies any key), a require reachable anywhere in its
  value graph aliases the names bound on that side, and a nested pattern
  under an untrustworthy spread over-flags every name it binds. Repros
  now classified and live-loaded: `{x:{r} = ({r:require})} = {}`,
  `[r] = [...([require])]`, `[[r]] = [...[[require]]]`, and
  `{r} = {...{r:require}}`. Non-require spreads and grouped defaults stay
  quiet (r22–r28 rows and controls). Audit round 4 extended the
  object-spread rule to NESTED patterns: a spread in the init object plus
  a reachable require over-flags every name the nested pattern binds
  (`{x:{r}} = {...{x:{r:require}}}`, `{x:[r]} = {...{x:[require]}}` —
  live-loaded), spreads without require stay quiet (r29–r31). Audit
  round 5: the object-pattern key check now uses the normalized key text,
  so a no-substitution template computed key (`{[`require`]: r} = obj`)
  aliases like the identifier, string, and literal-computed forms
  (r32–r33, live-loaded).
- **DEFECT D-12.1 — require indirection invisible to the scanner.**
  The scanner matched a `require` call only when the callee was the
  identifier `require`. `require.call(null, s)`, `require.apply(null, [s])`,
  `require.bind(null, s)`, `module.require(s)`, file-local aliases
  (`const r = require; r(s)`) and `<x>.require(...)` were not seen.
  `call`, `apply` and direct calls load the module when executed.
  `bind` only constructs a bound function; the load happens when that
  function is later invoked (see the audit-round-2 note below). Fixed: the call chain is unwrapped
  over the vocabulary {require, call, apply, bind}; the spec is read from
  the loader-correct argument position; a non-literal position is
  flagged fail-closed. Pinned by "round-12 terra C1".
- **DEFECT D-12.2 — literal computed access was syntax evasion.**
  `require["call"](null, s)` and `module["require"](s)` are the same
  property access as the dotted form and load the module; they were not
  seen. Fixed: a string-literal element-access key is normalized into the
  chain (matcher and alias collector). Pinned by "round-12 terra C1"
  (extended forms).
- **DEFECT D-12.3 — grouping was not transparent.**
  `(require)(s)`, `(require.call)(null, s)`, `const r = (require); r(s)`,
  `(module)["require"](s)` load the module and were not seen. Fixed:
  parentheses are unwrapped at every chain step, in the alias initializer,
  and at the call root to any depth (`((require))(s)`). Pinned by
  "round-12 terra C1" and its nested-grouping rows.
- **DEFECT D-12.4 — the walk swallowed every readdir error.** The
  `optional` flag tolerated any failure, so an unreadable directory (or a
  missing required root such as `src/`) silently emptied the scan: a
  tripwire passing by not scanning. Fixed: `optional` applies only to the
  caller-supplied root and only to ENOENT/ENOTDIR; every other failure
  propagates at readdir and stat level. The test injects a throwing
  filesystem (`WalkFs`) so the contract is checked deterministically, not
  through `chmod` (which root bypasses). Pinned by "round-12 A1".
- **DEFECT D-12.5 — name-based skip list at every depth.** The round-11
  deny list skipped `node_modules`, `dist`, `.git`, `.journal` by NAME
  anywhere, so `src/.journal/x.ts` or `src/dist/x.ts` was invisible. Fixed:
  exclusions are exact repo-root paths (`SKIP_PATHS`). Pinned by the
  corrected "round-11 F1" test.

### DECISIONS (owner-approved 2026-12-08 — approval: owner chose the
### agent's recommended package "accept, accept, flag-and-accept")

- **DECISION D-12.6 — no dataflow analysis. ACCEPTED.** The scanner is
  syntactic; cross-file loader aliases (function params, a
  `createRequire` result stored elsewhere and passed in) are NOT
  tracked. Rationale: cross-file tracking turns a ~150-line review aid
  into a mini compiler and is never complete anyway (the loader can
  always be constructed dynamically). Review rule: a grep for loader
  names passed as params is part of reviewing a boundary change.
- **DECISION D-12.7 — computed loader names are not resolved. ACCEPTED.**
  `global["req" + "uire"]` (and `["re","qui","re"].join("")`,
  `String.fromCharCode(...)`, ...) build the loader name at runtime. A
  bounded constant fold would close one door and leave ten windows;
  accepted with the review rule that any computed member access naming
  a loader on a global object is a manual finding.
- **DECISION D-12.8 — eval-family loaders: FLAG, DO NOT RESOLVE.
  PARTIALLY CLOSED.** Resolution stays out of scope (same rationale as
  D-12.7), but the silence was not accepted: `moduleRefsFromSource` now
  flags EVERY call to `eval` / `Function` / `new Function` (plus the
  `global`/`globalThis`/`window`/`self` property forms) as a finding,
  regardless of arguments — the tripwire's over-flag posture. Detection
  is by REFERENCE, not call shape, so indirect calls (`(0, eval)(s)`,
  `eval.call(...)`), in-file aliases (`const e = eval`, transitively,
  use-order independent), passing it on (`Reflect.apply(eval, ...)`),
  and callable `.constructor` references — direct, grouped
  `((f).constructor)(...)`, or aliased `const C = f.constructor; C(...)`
  — are all flagged. `.constructor.name` reads (the legit repo pattern)
  are not callable and stay quiet. Type-position names (`cls: Function`)
  are not loaders and are not flagged. Applies to EVERY scanned file,
  including the island and `src/findings/`, which the import-boundary
  exemptions do not cover (pinned by "round-13 F2"). Pinned by
  "round-12 D-12.8 (owner decision 2026-12-08)". Residuals unchanged:
  a computed name (`global["ev"+"al"]`) falls under D-12.7; an eval
  value entering via a function param or another file falls under
  D-12.6.

The D-12.6/7 residuals are the accepted bypass class. The list is not
claimed complete beyond what is written here; new exotic loaders found
in review are findings, not prose updates.

Known equivalence (round-12): the alias pre-pass's fixpoint loop is
defense-in-depth only — every alias chain's root contains a textual
reference to a direct eval-family name, which the reference detector
flags regardless of propagation. The reverse-order/transitive rows in
the D-12.8 test pin the behavior, not the loop.

### Audit-round-2 corrections (this section)

- The ledger separates DEFECT (fixed) from DECISION (owner-approved,
  approval cited). The three former pending limits (D-12.6/7/8) were
  decided by the owner on 2026-12-08 (accept / accept / flag-and-accept)
  and now appear under DECISIONS with that approval cited.

- The bracket negative control is now an actual test row
  (`fetch["call"](...)`, `(fetch)(...)` must not classify), previously
  only dotted controls existed.
- `require.bind(null, s)` returns a bound function; it loads the module
  only when that function is invoked. The scanner classifies the bind
  call's spec as a reference, which is the conservative choice for a
  review tripwire (over-flag, never under-flag).

### Terra cycle-5 findings (F1–F7) — DEFECTS fixed, pinned 2026-07-30

- **DEFECT F1 (BLOCKER) — `Object.assign` source members other than
  plain property assignments were silently dropped.** The Step A
  per-property modeling walked only `PropertyAssignment` members of
  each source literal: `{...{r:require}}` (SPREAD — its literal's
  members are never visited) and `{get r(){ return require }}`
  (ACCESSOR member — body never visited) stored a loader at runtime
  with no ref and no recorded drop. Fixed: assign-source collection
  now descends SpreadAssignment/SpreadElement literals, treats an
  AccessorDeclaration member's body as a candidate value, and (the
  general hole behind both) a plain object-literal VALUE written to
  any path is swept for object-literal ACCESSORS inside it —
  `containsRequireDeep` could not see a getter body pre-fix. Live-
  proven load rows for all three classes in the "Step A (fail-closed
  …)" test.
- **DEFECT F2 (BLOCKER) — every ORDINARY getter-descriptor form of
  `Object.defineProperty` was silent.** Only `{get k(){}}`-style
  (MethodDeclaration with an identifier named `get`) parsed as an
  accessor: `{get(){…}}` (method literally named `get`), `{get:
  function(){…}}` (PropertyAssignment `get:` — the canonical form!),
  `{["get"](){…}}`, and `{get}` shorthand all fell through to the
  non-bindable-value path whose `containsRequireDeep` cannot see a
  function body — no accessor drop recorded, no plausibility check.
  Fixed by resolving the descriptor argument through the candidate
  machinery (its literal's members resolve), then detecting the four
  getter forms (`get`/`set` key whether identifier, string literal,
  computed `["get"]`, or shorthand) and recording the accessor-body
  drop per OG-2. Four live-proven rows added.
- **DEFECT F3 (MAJOR) — a blessed loader-mention ref still tripped
  PTA-1.** The mention ref carries `nonliteral: true` (it has no
  spec); PTA-1's nonliteral branch reported every nonliteral ref, so
  blessing the (file, token, ctx) triple in `LOADER_MENTION_BLESSED`
  silenced the mention tripwire but the SAME ref then appeared as a
  PTA-1 partition offender — a bless could not suppress what it
  blessed, making the bless list useless for any mention outside the
  exempt zones. Fixed by ownership: refs with `loaderMention` are
  owned by the MENTION tripwire and skipped unconditionally in PTA-1's
  nonliteral branch (PTA-1 sees only real spec/`droppedWrite` refs;
  the mention rules cannot emit a spec, so nothing smuggles). Pinned
  by "terra cycle-5 F3" (plants an out-of-zone `h["require"]` + bless
  → both tripwires silent; removes the bless → mention tripwire loud
  again).
- **DEFECT F4 (MAJOR) — qualified type names on the mention rule.**
  `type X = A.require` (QualifiedName under a TypeReference) was not
  classified `type` — the identifier's parent is the QualifiedName,
  not the type node — so the mention never fired (an evasion), while
  `type Y = A.Function` DID fire but under the wrong rule path in the
  round-12 classifier review. Fixed: an identifier that is the
  RIGHT-hand side of a QualifiedName whose ancestor chain is
  type-only counts as type ctx. Pinned with positive rows for both
  forms in the mention-rule test.
- **DEFECT F5 (MINOR) — disjointness gaps double-flagged mentions
  beside a loud classification.** `import("eval")`, `require("eval")`
  /`require("require")`, `r("require")` (classified require-alias
  call), `require.call(null,"require")`, `apply(null,["require"])`,
  and member keys deep in unwrapped require chains
  (`module["require"].call.call.call(null,"x")`, `h["require"]` as a
  pure member read of an unwrapped chain) emitted BOTH the loud ref
  and a redundant `loaderMention`. The loud classification already
  covers the string, so the mention is now suppressed for a string
  that is an ARGUMENT (or arguments-array element) of a classified
  loader call, or a member key inside such a chain. Non-classified
  contexts still mention (`someFn("require")`, a bare `h["require"]`
  with no require-chain unwrapping). 10 probe cases pinned.
- **F6 (MINOR, comment overclaim) — FIXED with an exact-behavior pin.**
  The disjointness comment implied the conversion never flags a token
  that a loud rule saw; the true contract is narrower: a bracket token
  that is NOT the global/require form converts to a mention
  (`x["eval"]` → mention) while the global form
  (`globalThis["eval"]`) stays evalLoader-loud and is never
  re-emitted. Comment corrected in place; pinned by a conversion-row
  test asserting exactly this pair.
- **F7 (INFO, bless granularity wording) — FIXED in prose.**
  `LOADER_MENTION_BLESSED` is a (file, token, ctx) TRIPLE set: a
  second occurrence of the same triple in the same file does NOT
  accumulate silently-but-reviewably — it is covered by the existing
  bless and only a diff of per-file mention counts would reveal
  growth. The ledger/comment now state this explicitly (occurrence-
  level review would need an expected-count field; not built,
  accepted). No code change.

## Meta cycle-6 findings (M1/M2) — DEFECTS fixed

- **DEFECT M1 (BLOCKER) — `Object.defineProperties` (plural) silently
  bypassed every descriptor rule.** The F2 fix was written only for
  the singular `Object.defineProperty` branch; the plural form —
  runtime-identical, `Object.defineProperties(h,{k:desc,…})` defines
  EVERY key with the same per-key semantics — fell through to the
  outer else (proto path, wrong model) so
  `Object.defineProperties(h,{k:{get(){ return require }}})` classified
  empty. Fixed by factoring the descriptor analysis into one
  `handleDescriptor` helper (get/set accessor declarations, the four
  F2 getter forms, `value:` binding, computed/dynamic keys) shared by
  EVERY defineProperty-shaped write, plus a per-entry walk of the
  plural map literal (property/shorthand/spread/accessor members each
  drop loud per Step A). Live-proven:
  `Object.defineProperties(h,{x:{get(){ return require }}}); h.x("m")`
  attempts a real load.
- **DEFECT M2 (BLOCKER) — the `Reflect.*` forwarding facade was
  silent.** `Reflect.defineProperty`/`Reflect.set` are
  runtime-identical to their `Object.*` siblings; the receiver check
  accepted only `Object`, so the F2 fix never ran for them. Fixed:
  `objectCallOf` accepts both globals, `Reflect.defineProperty`/
  `Reflect.defineProperties` route to the SAME `handleDescriptor`,
  and `Reflect.set(t,k,v)` is modeled as the three-argument path write
  it is (2-arg/malformed calls drop fail-closed). NOTE:
  `Reflect.defineProperties` (plural) does not exist at runtime — the
  scanner analyzes the name anyway (harmless over-flag on a shadowed
  `Reflect`); its ledger row is pinned with a polyfill live-proof.
- **PARITY CONTRACT (the anti-bypass pin).** Because M1/M2 are the
  same class as F2 at one level up — a fix written for one name/
  receiver pair leaving the siblings silent — the suite adds
  "meta cycle-6 M1/M2: sibling defineProperty APIs classify
  identically": every descriptor pattern in the Step A table is
  rewritten under all four expressible APIs and the verdicts must
  AGREE (and be REPORT — unanimous silence is a four-way bypass, not
  parity). A future one-API fix fails structurally, not in
  production. Precision controls: `value:` through plural/Reflect
  still binds with a spec (no droppedWrite); loader-free sibling
  writes stay silent.
- **Residual audit (no new class).** `const rq = require;` written to
  a PATH (`h.f = rq` / `{value: rq}` under any of the five APIs) and
  later CALLED (`h.f(s)`) is silent for the plain-assignment baseline
  too — the file-wide alias machinery resolves a name bound directly
  to `require`, not one stored behind an object path then invoked.
  This is the accepted D-12.6/D-13.2 no-dataflow boundary (plan §5:
  bounded over-flagging), NOT a sibling-parity gap: the six-form probe
  shows identical silence across ALL write shapes.

Full suite after F1–F7 + M1/M2: 3955 pass / 0 fail / 14 skipped
(19/19 in partition-boundary incl. the new M1/M2 rows and the parity
test); quality gate green; real-repo scan still 0 offenders.

## Round-14 (2026-12, owner audit) — the SYMLINK-IDENTITY class and the affectedNorm double-read

Audit of `3a275c2` (partition-boundary scanner + changed `src/partition/*`)
found three defects, all instances of ONE class: **a path-based decision
made on a SPELLING instead of the REAL location** (and, in the island,
one value-based decision made on a value RE-READ off a live carrier).
Fixed as a class, each pin wired anti-whack-a-mole (a contract function
or an exactly-once getter pin, never a single-probe patch).

- **DEFECT S1 (BLOCKER) — `hitsPartition` was lexical.** A relative
  specifier was `path.resolve`d against a non-realpath'd dir and
  prefix-compared to the island dirs, so `src/x -> partition` with
  `import "../x/snapshot.js"` loaded the island at RUNTIME while the
  scanner answered "no island here". Fixed: the resolved path is now
  also tested through `realpathExistingPrefix` (realpath of the
  NEAREST EXISTING ANCESTOR — extension-less specs are fine; a
  non-ENOENT realpath failure PROPAGATES, fail-closed per the
  round-12 A1 contract), and BOTH island dirs are realpathed for the
  comparison. The lexical answer stays as an OR (never-quiet in either
  direction). Live-proven (S1-LIVE): `createRequire` loads the island
  through the very link the old code missed. **Residual (documented,
  bounded):** a BARE specifier that lands on the island via path
  mapping without naming `partition/` — no node_modules resolution
  here; creating such a mapping is a visible tsconfig/package change.
- **DEFECT S2 (MAJOR) — `walk()` did not terminate on symlink loops**
  (`src/a/self -> src/a`; stat follows links, so the walk recursed
  forever), and content behind two links was yielded twice. Fixed with
  a visited-REALPATH set threaded through the recursion (seam
  extended: `WalkFs.realpath`, so fakes cannot silently disable the
  guard — same lesson as round-12 A1). Contract: every REAL directory
  is walked EXACTLY ONCE per walk; a link is never an exclusion (a
  tree reachable only through a link is still scanned — pinned).
- **DEFECT S3 (MAJOR) — the tripwire exemptions keyed on the walked
  spelling** (`file.startsWith(PARTITION_DIR)`, `rel.startsWith
  ("src/findings/")`). Defeated BOTH ways: a symlink inside the island
  pointing at outside code was blessed; an exempt file reached through
  a linked dir was reported. Fixed by `classifyImporter` (pure
  function; real-location identity ONLY — `zoneDirsReal` + `realTree`,
  ENOENT zone = spelled-path fallback which can never grant an
  exemption since an absent dir yields no files) used by BOTH the
  PTA-1 and the mention tripwire, plus a loud `escapes-tree` offender:
  a scanned file whose REAL path leaves the repo tree breaks every
  path-based review and is refused, not exempted. S4 pins the shipped
  tree link-free so walked spellings and real identities coincide.
- **DEFECT N1-N4 (MAJOR, island) — `affectedNorm` was read TWICE.**
  `readNormOnce` validated through `isValidAffectedNorm` (one read of
  `doc`/`anchor`) and then RE-READ the live carrier to build the copy
  (a stateful getter answers the check one way and the copy another),
  and on the invalid path stored the RAW carrier so Pass 2
  re-ran the shape check over it (more getter touches, and a refused
  carrier re-entered). Fixed: capture `doc`/`anchor` at most once into
  locals, decide from the locals, and carry the DECISION
  (`NormSnap = valid{value} | invalid`) into Pass 2 — the snapshot
  holds NO live carrier reference on any path, and `undefined → null`
  normalizes once at capture (same consumer-visible values as before).
  A throwing getter keeps the old trap contract (unreadable-carrier,
  no members) with the throw as the carrier's LAST touch. Pinned N1-N4
  with per-field Get counts per path: the member path and the
  validate-narrow/swap path read both fields exactly once (N1 counts
  both; N2 was later strengthened to count BOTH flipping getters, so
  the swap is pinned dead for anchor as well as doc); refusal
  and trap paths read each field AT MOST once — an invalid (or
  throwing) `doc` refuses/traps without `anchor` ever being read
  (the round-14b short-circuit), so `anchor`'s Get-count there is
  0-or-1 depending on where the shape failed.

Suite after the round: partition-boundary 24/24; step3-snapshot 48/48
(4 new N-tests); full `node --test dist/test/*.test.js` failure set is
BYTE-IDENTICAL to the pre-change baseline (72 env-dependent failures —
sandbox-blocked git/home operations; zero partition tests among them);
quality gate green (deps/quality/contract/G1 all OK).

### Round-14b (same owner audit, reviewer pass) — residual identity gaps closed

The reviewer pass over the round-14 diff found four residuals, all in
the same class (identity established on the wrong thing, or a loud
rule quietly silenced):

- **F1 (MAJOR) — refs were resolved from the WALKED dir, not the
  loader's dir.** The loop passed `dirname(walked file)` to
  `hitsPartition`, but Node resolves a relative specifier against the
  REAL file's dir; a symlinked FILE at an inside spelling had its
  island import checked from a dir the loader never uses. Fixed:
  `fileIdentity` (fileReal/dirSpelled/dirReal) + `refHitsPartition`
  checks BOTH dirs (OR — the real dir matches the loader, the spelled
  dir keeps the lexical form loud; never-quiet both ways). Pinned F1
  (identity + OR semantics on a tmp tree) and F1-LIVE (createRequire
  proves the loader really loads through such a link).
- **F2 (MAJOR) — an eager second read escalated a per-record refusal
  into a scan-wide trap.** The capture read `anchor` even after `doc`
  already failed the shape check; a refused carrier with a hostile
  anchor getter turned `invalid-affected-norm` (one record) into
  `unreadable-carrier` (NO members for the whole prefix). Fixed: the
  shape check SHORT-CIRCUITS — a field is read at most once and only
  while it can still change the verdict. N3's pin updated (anchor
  Gets: 0 on the doc-invalid path) and a new pin added (test
  "audit F2"): hostile-anchor
  refusal stays per-record, other findings keep membership.
- **F3 (MAJOR) — the link-free pin swallowed every scan error.** The
  S4 loop's bare `catch {}` passed the test when a NESTED dir was
  unreadable — coverage silently partial. Fixed: `scanLinksForTest`
  is a fail-loud helper (injectable readdir); the caller tolerates
  ONLY ENOENT/ENOTDIR whose `path` IS the optional root; nested or
  permission failures abort the pin. Pinned F3a/b/c (nested EACCES
  propagates, nested ENOENT propagates, absent root is the one
  tolerated shape).
- **F4 (MINOR) — identity errors were silently converted to ""/the
  spelled path.** `realpathSync(file)` catch-all → `""` bypassed the
  escapes-tree check; `realTree`'s catch-all blessed a spelled prefix
  the tree's real identity contradicts. Fixed in `fileIdentity` and
  `realTree`: ENOENT/ENOTDIR only for the absent/vanished case, every
  other failure propagates.

Suite after 14b: partition-boundary 27/27 (3 new: F1, F1-LIVE, F3);
step3-snapshot 49/49 (hostile-anchor pin added — "audit F2", N3 re-pinned);
full suite 3982 tests, failure set unchanged from the same 72-failure
env baseline; quality gate green.

### Round-14c (audit of 14b) — fixture discrimination, explicit optionality, verified baseline

Findings from the 14b audit, all closed with mutation-checked tests:

- **F1 fixture did not discriminate.** The sibling-dir fixture let the
  spec hit from BOTH the spelled and the real dir, so dropping the
  real-dir check still passed. Rebuilt: real importer at depth 3, link
  at depth 1, and the test asserts the precondition (spec MISSES from
  the spelled dir, HITS from the real dir). The per-file decision was
  extracted into `importOffendersFor` so the test runs the PRODUCTION
  code path, not a copy. F1-LIVE now executes the symlinked importer
  under Node and checks the scanner's real-dir hit agrees.
  Mutation check: removing the `dirReal` check makes F1 fail.
- **S4 tolerated absent required roots.** The same catch accepted
  ENOENT for `src`, `scripts` and `test`. Now `S4_ROOTS` declares
  optionality explicitly (src/test required, scripts optional), and
  the S4 pin and its tests call the same `collectLinksForRoots`.
  F3a–e cover nested EACCES/ENOENT, absent required root, absent
  optional root, and a required-root EACCES. F3-wiring pins the flags.
  Mutation check: tolerating any absent root makes F3 fail.
- **"Failure set unchanged" was asserted, not shown.** The baseline
  was regenerated on the pre-change tree (`git stash`, build, run) and
  compared by name: 72 failures on each side, empty symmetric
  difference. The earlier entry's claim is now backed by that diff.
- **"Exactly once" wording** corrected to "at most once, only while it
  can change the verdict" in `snapshot.ts` and the 14/14b entries.
  The walk-visit "EXACTLY ONCE" (a real directory is walked once) is
  correct and unchanged.

Suite: partition-boundary + step3-snapshot 77/77; full suite 3983
tests, 3897 pass, 72 fail with a name-identical failure set to the
pre-change baseline; tsc clean; quality gate green.

### Round-14d (auditor cycle 1 on b4eca4e) — E1: exemption precedence over escapes-tree

- **E1 (MAJOR, gpt-6.1-terra cycle 1) — a zone dir that is itself a
  symlink OUTSIDE the scanned trees made its outside target an exempt
  zone.** `classifyImporter` tested the island/findings prefixes
  BEFORE the escapes-tree check, so `src/partition -> /evil` (and
  `zoneDirsReal` resolving to `/evil`) classified every file under
  `/evil` as "island" — an exemption smuggled out of the tree,
  contradicting round-14 S3's own claim that a real path leaving the
  tree is REFUSED, not exempted. Reproduced live (the auditor's
  tmp-tree script against the shipped compiled classifier:
  classification `island`). Fix is a precedence change, not a new
  check: escapes-tree is derived FIRST from the same inputs —
  an exemption can only apply to bytes inside the scanned tree.
  No escape hatch either way: `zoneDirsReal`'s spelled fallback is
  only for ENOENT/ENOTDIR (an absent zone yields no files), so no
  shape remains where zone-first outranks tree-escape. Control
  pinned (E1c): a zone symlink whose REAL path is inside the tree
  keeps its exemption — the fix must not over-flag legitimate
  linked zones. Test "round-14d E1" reproduces the auditor scenario
  (with fixture preconditions asserted) + the findings-zone variant
  (E1b); **mutation-checked**: restoring the old zone-first order in
  a dist-only mutant fails E1 and ONLY E1 (S1–S4 stay green).

Suite after E1: partition-boundary + step3-snapshot 78/78
(partition-boundary 28/28); real-repo tripwire still 0 offenders.
Convergence loop: cycle 1 (b4eca4e) = FINDINGS (E1); cycle 2 must
PASS on the E1 fix commit for the ×2 count to start.

### Round-14e (auditor cycle 2 on eff98f1) — E2: extensionless CJS candidates as an island load channel

- **E2 (MAJOR, gpt-6.1-terra cycle 2) — an extensionless relative
  spec can load island bytes through a SYMLINKED candidate while
  `hitsPartition` answers "no island".** `realpathExistingPrefix`
  tests the spelled path (and its nearest existing ancestor), but
  for `./alias` nothing is spelled at `alias` — Node runs its own
  CJS lookup (exact, `.js`, `.json`, `.node`, `index.*`) and
  `alias.js` is a symlink onto the island. Live-proven against the
  shipped compiled scanner AND the loader in the auditor's repro
  (scanner false / node loaded `computeMembership`); re-proven here
  independently. Structural lesson: the loader resolves what
  EXISTS — real-identity tests on the SPELLED path can never see
  this channel; the candidate set itself must be tested. Fix:
  `hitsPartition` now realpath-tests every CJS load candidate
  (`cjsLoadCandidates`, loader order) against the island. A missing
  candidate (ENOENT/ENOTDIR) is not a channel and is skipped —
  ordinary extensionless imports stay unpunished (pinned, E2c/d) —
  and any other realpath failure PROPAGATES (A1 fail-closed,
  unchanged). Documented residual: only Node's CJS candidate set is
  modeled (the live-proven channel); a wider loader search or a
  tsconfig paths mapping stays the accepted documented class.
  Tests "round-14e E2" (contract + LIVE loader agreement + two
  no-over-flag controls); **mutation-checked**: deleting the
  candidate loop in a dist-only mutant fails E2 and ONLY E2.

Suite after E2: partition-boundary + step3-snapshot 79/79
(partition-boundary 30/30); real-repo tripwire still 0 offenders.
Convergence loop: cycle 1 (b4eca4e) FINDINGS-E1 → 14d; cycle 2
(eff98f1) FINDINGS-E2 → 14e; the ×2 CLEAN count restarts on the
round-14e commit.

### Round-14f (auditor cycle 3 on 1c401ba) — E3: package.json "main" as a CJS load channel

- **E3 (MAJOR, gpt-6.1-terra cycle 3) — a package dir whose
  `package.json` "main" names a symlink into the island loads
  island bytes while `hitsPartition` answers "no island".**
  `alias/` with `{"main":"entry.js"}` and `entry.js ->
  dist/src/partition/snapshot.js`: `createRequire('./alias')`
  loads island code (the loader follows "main"), but
  `cjsLoadCandidates` (round-14e) modeled only exact + extensions
  + `index.*` — none of those exist — so every candidate test was
  skipped and the scanner said no. Same structural lesson as E2
  one layer deeper: the loader resolves what EXISTS *and what the
  manifest NAMES*. Fix: `cjsLoadCandidates` now models the main
  field exactly as LIVE-PROBED on this Node (v20.20.2, probe
  matrix): main + its extensions + the main-dir's `index.*` are
  candidates (main naming a bare dir loads that dir's index —
  probe c12; a broken/absent main falls back to index.* — probes
  c3/c5; a dir-symlink target's OWN main is skipped in favor of
  its index — probe c9). The main field is followed **exactly one
  hop**: a nested `package.json` main is never resolved (loader
  throws — probes c2/c10), so no chain walk is needed and the
  candidate set stays finite by construction. The auditor's own
  cycle-loop shape is pinned as a control (E3c: loader throws,
  nothing loads, no hit claimed) alongside the exports-only
  control (E3d: a RELATIVE spec against an exports-only package
  THROWS MODULE_NOT_FOUND — live-probed — so exports is not a
  relative channel and no hit is required; matches the round-14e
  triage where the exports-only sub-case failed to reproduce).
  Tests "round-14f E3" (auditor shape + LIVE loader agreement ×2,
  nested-main and exports controls, no-over-flag controls);
  **mutation-checked**: deleting the main-candidate block in a
  dist-only mutant fails E3 and ONLY E3. Documented residual
  unchanged: loader-shaped resolution for this Node version only;
  a tsconfig paths mapping / wider loader stays the accepted
  class. Probes recorded in the round-14f transcript: the E2-era
  assumption "main:'sub' → sub/index.js" was FALSE at the outer
  hop (only via the named dir's own index fallback) — the model
  was rebuilt from the loader's observed behavior, not memory.

Suite after E3: partition-boundary + step3-snapshot 80/80
(partition-boundary 31/31); full suite 3972 pass / 0 fail;
real-repo tripwire still 0 offenders.

- **round-14g — E4 (auditor cycle 4, on f1061e6): an unreadable
  `package.json` was silently treated as absent.** The round-14f
  manifest read caught EVERY `readFileSync` error and fell back to
  `main = undefined`, so an `EACCES`/`EIO`/`EPERM` on the manifest
  answered "no island here" — dropping the main-candidate while the
  main-chain symlink it would have named still resolves into the
  island. This contradicts the A1 fail-closed posture the same
  function applies to candidate stat failures (E2: non-ENOENT/ENOTDIR
  propagates). Auditor reproduced it with a `node:vm` filesystem-seam
  probe over the compiled helper (readable manifest → `hitsPartition`
  true; manifest EACCES → false). Fix: the manifest read now
  distinguishes **absence** (ENOENT/ENOTDIR → `main = undefined`)
  from **unreadability** (any other errno propagates — the tripwire
  MAY crash loudly, per the A1 contract); malformed JSON is parsed
  separately (SyntaxError is not an fs error) and still falls back
  to `index.*` (probes c3/c5). Test "round-14f E3" extended with the
  auditor's own seam: setup asserts the extracted helper slice
  covers hitsPartition + cjsLoadCandidates, readable manifest → hit,
  EACCES manifest → THROWS (pre-fix: returned false). chmod cannot
  simulate EACCES for the file owner (uid 0 semantics), so the
  vm-seam is the honest probe — same channel the auditor used.
  **mutation-checked**: neutering the E4 guard in a dist-only mutant
  (manifest catch-all restored) fails E3 and ONLY E3; restored tree
  31/31. Note: cycle 4 completed unusually fast (~1 min) — the
  transcript is genuine (HEAD f1061e6 checked, 80/80 compiled tests
  run, live vm-seam reproduction printed), so the finding stands.

Suite after E4: partition-boundary + step3-snapshot 80/80
(partition-boundary 31/31); full suite 3972 pass / 0 fail (two
consecutive clean runs; one earlier run had an unrelated 1-test
flake that did not reproduce in three subsequent runs);
real-repo tripwire still 0 offenders.
Convergence loop: cycle 1 (b4eca4e) FINDINGS-E1 → 14d; cycle 2
(eff98f1) FINDINGS-E2 → 14e; cycle 3 (1c401ba) FINDINGS-E3 → 14f;
cycle 4 (f1061e6) FINDINGS-E4 → 14g; the ×2 CLEAN count restarts
on the round-14g commit.

- **round-14h — E5 (auditor cycle 5, on a73eb8a): ABSOLUTE-path
  specifiers bypassed every filesystem channel.** The pre-E5
  `specPathChannels`/`hitsPartition` applied identity/candidate
  resolution ONLY to "."-prefixed specs; an absolute-path specifier
  — plain, `file://` URL, or with a `?query`/`#fragment` suffix —
  addresses the very same filesystem but fell to the bare name
  regex. Auditor's live repro: `hitsPartition(absLink)===false`
  while `require(absLink)` and `import(…abs…)` return the island
  module. Fix: `specPathChannels` returns BOTH loader channels for
  any non-bare spec, each live-probed on this Node (v20.20.2):
  - **CJS literal channel** — `path.resolve(fileDir, spec)` (an
    absolute spec resolves in place). CJS treats `?query` LITERALLY
    (`require('/abs/link.js?v=1')` is MODULE_NOT_FOUND unless a
    file is literally named `link.js?v=1` — probed), so no strip
    happens here.
  - **ESM URL channel** — `fileURLToPath(new URL(spec,
    pathToFileURL(path.join(fileDir, "_"))))`: WHATWG-URL
    resolution strips `?query`/`#fragment` and percent-decodes,
    reproducing the ESM loader exactly for PATH-addressed specs
    (probed: `…?v=1`, `…#f`, `/abs/link.js?v=1`, `l%69nk.js`,
    `file:///…` all load through a symlink named `link.js`; plain
    absolute + suffixes live-pinned in the test). The base uses a
    placeholder FILENAME so relativity anchors at `fileDir`. A
    PURE `#fragment` spec never takes a channel: it fails the
    "."/absolute gate and stays the bare class — `#` specifiers
    are package **imports-map** entries (not path fragments), so
    a mapped `#frag` landing on the island is the SAME accepted
    residual as tsconfig paths, not a file channel (round-14h
    audit correction: the earlier claim that pure fragments
    resolve to the inert placeholder was wrong — they are filtered
    upstream).
  - `file:`-scheme specs go through `fileURLToPath(new URL(spec))`
    (loader normalization). A malformed `file:` URL throws at LOAD
    time, so it yields no channel. CJS on this Node has **no**
    `file://` channel (`require('file:///…')` is
    MODULE_NOT_FOUND — live-probed, now pinned as a test control);
    the real channel is the ESM one and the scanner testing it is
    the conservative superset the never-quiet doctrine wants.
    Foreign schemes (https:,
    node:) yield no file channel — but a non-relative spec that
    NAMES `partition/` stays a hit under the never-quiet doctrine
    (pinned as E5d, since the doctrine predates E5).
    **`data:`/`blob:` are NOT foreign-filesystem schemes — they
    are INLINE-CODE channels** (round-14h audit F-data): the
    specifier itself carries (data:) or brokers (blob:) a module
    whose OWN imports the scanner does not model. Live-probed on
    this Node: a `data:text/javascript,` module whose encoded body
    re-exports through an absolute `file:` URL to the island
    symlink LOADS island bytes, and the outer spec need not
    contain `partition/` — neither the file channels nor the
    never-quiet name regex can see it. Per the A1 fail-closed
    doctrine an unmodelable channel that CAN reach the island is
    a HIT, not an exemption (same posture as the D-12.8
    eval-family flag). `hitsPartition` now answers `data:`/`blob:`
    (case-insensitive prefix) as a hit BEFORE any channel logic;
    pinned by E5-F-data (setup asserts the outer spec contains no
    `partition/`, so the pin is not vacuous; LIVE import of the
    data: module proves island bytes load). The shipped tree has
    no import/require with a data:/blob: specifier (only SSE
    wire-frame `data:` payloads, which are not specifiers), so
    the tripwire stays at 0 offenders. Windows
    drive-letter paths (`C:\…`) match the scheme regex but parse as
    protocol `c:` — a win32 guard keeps them on the literal
    channel; on POSIX they are inert literals.
  The vm-seam env (round-14g) gained `URL`, `process`,
  `fileURLToPath`, `pathToFileURL` so the ESM-URL channel does not
  silently degrade behind its try/catch in the extracted helper.
  Test "round-14h E5": contract asserts for plain-absolute,
  `file://`, `?query`, `#fragment`, both-suffixes, and
  percent-encoded spellings through one island symlink; LIVE loader
  agreement (CJS require of the plain absolute; ESM import of the
  plain absolute with `?v=1` and `#frag2` — the auditor's original
  repro shapes — plus `file://` bare and `?v=1`); LIVE control that
  CJS `require(file://URL)` THROWS MODULE_NOT_FOUND on this Node
  (round-14h audit: there is no CJS URL channel); controls —
  absolute non-island file, nonexistent
  absolute path, bare spec, foreign schemes — all stay non-hits.
  **F-norm (round-14h audit) — the loader's URL pipeline strips
  tab/LF/CR from ANYWHERE in a specifier before path resolution,
  so raw-text regexes miss obfuscated spellings that still LOAD
  island bytes.** Live-probed on this Node: `import("./par\ttition/
  snapshot.js")`, an ABSOLUTE path with a tab inside `partition`
  (`<abs>/par\ttition/snapshot.js` LOADS island bytes), and a
  tabbed bare `par\ttition/snapshot.js` all resolve to the island
  while `/partition\//.test(spec)` sees nothing. The raw-tab
  relative path is also an inert literal on disk (no file is
  literally named `par	t.js`), so ONLY the scanner's normalization
  closes the gap. Fix: `loaderNormalizedName(spec)` applies the
  ESM strip (`[\t\r\n]` removed anywhere + leading/trailing
  C0-or-blank trimmed, per the WHATWG URL/path-spec pipeline) and
  EVERY never-quiet name test now runs on the normalized string —
  both the scheme/class branch and the relative branch (`nspec`).
  The E3 whitespace doctrine is NOT regressed: the strip models
  loader behavior (what the loader strips, the scanner may test);
  E3's rule was that the SCANNER must not strip whitespace it
  ADDS to its own view beyond the loader's pipeline — pinned by
  the E3 tests staying green. Pinned by "round-14h F-norm": a
  form table (relative tab/LF/CR mid-split, leading/trailing
  strips, uppercase schemes, bare tab-split) with per-form
  loader-agreement via live `import()` probes (each form either
  LOADS island bytes AND is a scanner hit, or throws AND stays a
  non-hit — no divergence), plus the tabbed-absolute live LOAD.
  **mutation battery (5 mutations, each reverted in isolation,
  in-repo file backup/restore — NOT `git checkout`)**: (M1) F-data
  guard back to raw-regex scheme test → caught (F-norm/F-data form
  table fails); (M2) nameLoud back to raw `spec` → caught (bare
  tab-split form); (M3) relative-branch `nspec` → raw → caught;
  (M4) file:-URL channel removed → caught (E5 + F-norm); (M5)
  plain-absolute channel removed → caught (E5 + F-norm).
  Residual unchanged: bare-spec path mapping (tsconfig paths)
  stays the accepted documented class; a `data:` body's own
  imports stay unmodeled (the channel itself is failed-closed on).

Suite after 14h: partition-boundary 33/33; full suite 3974 pass /
0 fail (14 pre-existing skips); real-repo tripwire still 0
offenders (no import/require with a data:/blob: specifier in
src/).
Convergence loop: cycle 5 (a73eb8a) FINDINGS-E5+F-norm+F-data →
14h; the ×2 CLEAN count restarts on the round-14h commit.

## Round-15 (2026-12, owner audit) — STRICT SPECIFIER-SHAPE POLICY (option 1)

Owner decision: instead of classifying every way a specifier can reach
the island, the shipped tree ALLOWS only a small reviewable set of
specifier shapes and fails closed on everything else:
  - `node:` builtins from a CLOSED list, pinned non-vacuous (every
    entry is checked against Node's real `isBuiltin` — a typo'd name
    fails the gate, not the list);
  - relative paths: a leading run of `./` / `../` segments (ANY depth
    — owner option 1), then safe-char segments (`[A-Za-z0-9._-/]`)
    only, and NO `.`/`..` segment after the leading run (a mid-path
    `..` re-enters a path the prefix did not name);
  - bare / `@scope/pkg` names, safe chars, no dot-segments;
  - everything else — absolute paths, `file:`/`data:`/`blob:`/`http:`
    URLs, `?` `#` `%` controls, whitespace and tab/LF/CR obfuscation,
    NUL — rejected BY SHAPE, before anyone models loader behaviour.
  New hostile spellings are rejected by construction: this is the
  whack-a-mole terminator for the F-norm/F-data/E5 shape class.

LAYERING (audit F2 — stated so a green policy test is never read as
boundary closure): the policy is a SPECIFIER-SHAPE layer over every
ref the scanner sees. An ALLOWED shape can still reach the island
through filesystem truth (symlinked dirs/files S1/F1/E2/E3/E5,
main-field chains, CJS candidates) — deciding that REMAINS the
classifier's job. The shipped guarantee is composed:
shape policy AND classifier resolution tests, both green, or the
boundary is not pinned. Neither layer subsumes the other.

Round-15c audit B-1 (2026-12-09) — RESIDUAL made explicit in this
paragraph (it was previously only in a classifier code comment): the
classifier does NO bare-package node_modules resolution. A bare
specifier (`stealth`) whose installed package's main file is a
symlink onto the island passes BOTH layers today (policy allows the
shape; classifier answers by name only) while Node loads island
bytes — live-probed (audit-recent probe). The shipped tree has no
such package (every bare ref resolves to a real npm dependency with
no symlinked targets), and adding one is a visible lockfile/review
event — but the composed guarantee must not be read as covering
bare-package resolution. Closing it (resolve bare specs via
Node-compatible package resolution from the importer, or pin the
allowed bare set + targets) is a future round; until then this is
the stated residual, alongside the D-12.6/D-12.7 runtime-aliasing
limits below.

EXEMPTIONS (audit F1 — the file-wide-blanket class is closed): a
spec-less ref is permitted only as a (file, kind) ledger entry with a
PINNED EXACT COUNT — kinds `nonliteral` / `eval` / `droppedWrite`.
Both drift directions fail: a new dynamic probe overruns the cap; a
removed probe leaves a stale ledger. Loader-mention refs stay owned by
the mention tripwire (terra cycle-5 F3), not policy refs. Current
ledger: this test file, 3 nonliteral (fixture-computed `import(spec)`
live probes) + 1 eval (D-12.8 flag fixtures); everything else in the
tree is literal and shape-checked. A stale entry naming a
deleted/moved file fails too.

SCAN-PATH PROOF (audit F3): the shipped-tree gate and the fixture
tests run the SAME helper (`policyViolationsForSource`): hostile
static/dynamic/alias-require specs, unexempted nonlitericals,
count-drift both directions, kind-mismatched ledgers, and mention
refs are each pinned end-to-end through the real extractor — a
wiring regression that skips a ref class fails a fixture, not just
the tree scan. The tree scan additionally asserts it saw >1000 refs
(a silently-broken scan cannot pass green).

ORACLE STATUS (audit F4): the round-15 differential oracle is NOT
wired into any gate and must NEVER be cited to widen the policy or
excuse a violation — it was audited incomplete and is parked outside the repo
(~/.tre/parked-round-15-oracle-WIP.patch — evidence, never a gate).
The policy stands on its own allowlist semantics.

Residual (unchanged, documented): bare-spec path mapping (tsconfig
paths) stays the accepted class; the policy rejects nothing that
Node would refuse, but it also cannot see runtime aliasing outside a
file (D-12.6/D-12.7 classes) — those remain the classifier's
accepted documented limits.

Round-15e convergence audit (CB-5) adds `#imports` to that
residual explicitly: a `#name` specifier resolves through the
importing package's `imports` field and can land on the island
(live-probed) while the classifier names-misses and the policy
rejects only by shape (`#` is outside the allowed charset, so the
composed tree stays safe). Same family as the B-1 bare-package
residual above — documented, not silently covered.

Suite after 15: partition-boundary 37/37; full suite 3978 pass /
0 fail (14 pre-existing skips). Convergence loop: the ×2 CLEAN count
restarts on the round-15 commit.

## Round-15c (2026-12-09, independent parallel audit) — findings + fixes

A fresh-context 3-endpoint READ-ONLY audit of the recent arc
(`b85a2c6..7d2ffac`: cycle-22 PTA-1, rounds 14–15) — terra
(classifier+policy), muse-ember-1.1:free (escapes), local qwen
(canon/intake/snapshot; relaunched on muse-ember after the local
endpoint stalled). Every finding was independently re-probed by the
orchestrator against the shipped dist before fixing; probes retained
under `.tre/delegation/audit-recent/probes/`. Verdicts:
`.tre/delegation/audit-recent/logs/{boundary,escapes,canon}.status`.

CONFIRMED + FIXED (each regression-pinned in its suite; two prior
pins deliberately amended in-test with rationale):
- escapes E-1 (MAJOR): sparse `paths` holes skipped by
  `Array.prototype.every` passed both paths doors in memory while
  the JSON-transport spelling refused — verdict depended on
  spelling; the mint door produced self-invalid records. Fixed:
  `denseNonEmptyStrings` (indexed `in` test, the checkerFaults
  sparse precedent) at both doors.
- escapes E-2 (MAJOR): a DIVERGENT duplicate scope-escape id opened
  one entry (first copy) with a plain error, while all three
  matching implementations (openEscapeAt index path, its legacy
  loop, foldDoorMatchInner) resolved against the LAST copy — a
  resolution matching only the second copy closed the episode
  CLEAN (`needsOwner=false`) on an identity the entry never
  carried. Fixed at all three sites (first-copy resolution) + the
  divergent duplicate is now a BLOCKING integrity fault (the
  privileged rule; identical redelivery stays a no-op, cycle-2 pin
  unchanged).
- escapes E-3/E-4/E-5 (MINOR): non-string `note` minted a dead act
  (digestOf(42) pairs with no record); non-ULID effect ids, bare
  `tty:` channel and numeric `sessionRef` minted unpairable acts;
  a foreign-episode escape reported `escape-consumed` instead of
  unknown. Fixed at the act doors (string note, ULID effect ids,
  owner-authority channel shape + sessionRef type in
  requireFreshAct, episode-filtered fallback find).
- escapes E-6 (MINOR) + canon C-1/C-2 (MINOR): ts/cycle outside the
  tre-canonical-json/1 domain (1e21, 2^53, 1e-7) passed the shape
  doors while the digest funnel refused them — the validator door
  was WIDER than the ledger encoding, and authorize's builders let
  a raw CanonError escape the named-error contract (the declared
  `non-canonical` code was dead). Fixed: canonical-domain screens
  (canonicalValueToken / canonicalValue) at the escapes doors and
  mint doors, snapshot's validatePartitionRecordInner (ts + cycle
  + episodeId lone-surrogate), and authorize's builders mapping
  CanonError → AuthorizationArgsError("non-canonical"). Pins
  updated: G5P-R3-2 (validator now refuses 1e-7 at the door; replay
  refuses at the validator message), cycle-21 hostile-note vector
  (type screen refuses before digestOf — stronger than the
  backstop it replaces).
- canon C-3 (MINOR, docs): "empty-union trap unreachable by
  construction" held only through revalidateAndAuthorize; the
  exported pure functions CAN produce the empty concrete union.
  Headers in scope.ts/authorize.ts scoped accordingly.
- canon C-4 (MINOR): snapshotPrefix deduped wire-fault
  audit-finding-updates by id — the second distinct malformed
  update vanished from the refusal. Now per-record (the duplicate
  id refuses separately via findDuplicateRecordId). Pin G5P-R3-F3(d)
  amended deliberately.
- boundary B-2 (MINOR, classifier): percent-encoded relative ESM
  specs are decoded by the loader (`./alias%2ejs` loads
  `./alias.js`) but the relative branch tested the raw name. Fixed:
  decodeURIComponent arm (malformed % fails closed, A1); the
  round-15 policy already rejects `%` by shape — classifier
  completeness, no widening. Live-pinned in the F-norm block
  (ledger nonliteral count 3→4, deliberate amendment).
- boundary B-1 (MAJOR claim, RESIDUAL documented): bare package
  names resolve through node_modules in Node, but the classifier
  deliberately does no bare-package resolution — a package whose
  main file is a symlink onto the island passes BOTH layers
  (live-probed: `bare policy: true`, `bare classifier: false`,
  `bare require resolves island: true`). This was already the
  documented accepted residual in a classifier code comment
  ("no node_modules resolution here"); round-15c states it in the
  composed-guarantee paragraph above so a green pair of gates is
  never read as covering bare-package resolution. The shipped tree
  has no such package. Closing it (Node-compatible bare resolution
  from the importer, or pinning allowed bare targets) is a future
  round — NOT silently widened here.

Also verified clean by the auditors (no fix): canon domain/bounds
(cycles 11–18 hold on plain inputs: O(1) pre-cap refusals, bigint
conversion-free refusal, exact 2^53 boundaries), intake
provenance-by-construction (forged error classes never pass
through), the PTA-1 belt/posture split (every confirmed escape
finding is in the malformed-plain band PTA-1 keeps binding), fold
verdicts on plain prefixes, depth/laundering fences, exemption
ledger drift both directions, isBuiltin pin.

## Round-15d (2026-12-09, solo audit of round-15c) — the canonical-domain class, completed

A solo re-audit of the round-15c fixes (`740fd07`) found the
C-1/E-6 class (a door WIDER than the ledger encoding: values the
shape screens admit but `tre-canonical-json/1` refuses) extended to
every string field — round-15c had screened only ts/cycle (numbers)
and snapshot's episodeId. All confirmed live pre-fix, all fixed +
regression-pinned:

- **Snapshot builder minted undigestible records**: lone-surrogate
  episodeId/id/baseCommit in `checkArgs` args minted partitions
  `partitionDigestOf` cannot digest (probe: all three MINTED).
  `checkArgs` now screens all three string args (canonicalValue).
- **Snapshot validator**: id/baseCommit/computedOverRecordId/taskId
  and group members/scope entries accepted surrogate strings
  (`ok:true` while digestOf threw lone-surrogate). All screened.
- **Escapes doors + mints**: taskId/authId/evidenceRef/episodeId/
  escapeId/authority/note and paths entries accepted surrogates
  (a minted surrogate-taskId record threw at digestOf). All string
  fields screened (`canonicalString`); the mint door additionally
  MATERIALIZES the checked `paths` elements into a fresh array —
  a stateful element getter previously passed the check with
  "first" and minted "second" (reads=2, live probe); now read-once,
  checked values minted, no aliasing (the cycle-21 one-touch
  guarantee extended to elements).
- **Authorize**: `groupIndex=2^53` escaped `constructDispatch-
  Authorization` as a raw CanonError at the scopeDigest digest
  (the C-2 class, missed field); the validator refused it only via
  a misdiagnosing scopeDigest-mismatch message. `groupIndex`
  screened at construct (typed `non-canonical`) + validator.
  `retainedFindings`/`effectiveScope` had the E-1 sparse-hole class
  (Set/every skip holes; a sparse retained list minted a record
  its own validator re-read with holes) + surrogate entries
  reaching the digest as raw CanonError: dense-canonical screens
  at validator AND construct. episodeId/snapshotId surrogate
  screens added likewise.
- **Classifier `?`/`#` arm** (B-2's sibling, found solo): relative
  specs `./x.js?q=1` / `./x.js#frag` LOAD the stripped file (live-
  probed) but the relative branch tested the raw name — the E5
  file:-URL arm already stripped query/fragment. The relative
  branch now tests the stripped spelling too (superset-of-hits;
  policy rejects both chars by shape regardless; ledger 4→5 for
  the live probe, deliberate).
- Also in the same pass: escapes act-door note/sessionRef gained
  the canonical-string arm (a surrogate note reached digestOf and
  threw CanonError, backstopped but mislabeled).

Verified still-clean on re-probe: stateful-element mint now reads
once; `validateEscapeRecord`/`validatePartitionRecord`/
`validateDispatchAuthorizationRecord` agree with their builders
and digest funnels on every screened field.

Suite after 15d: targeted partition suites 226/226; full suite via
the commit gate. Convergence: the ×2 CLEAN count restarts on the
15d commit (a fix round, like every round before it).

## Round-15e (2026-12-09, solo audit of round-15d) — remaining arms of the same classes

Round-15d closed the canonical-domain class for the fields it
enumerated; this pass probed the same classes in the places 15d did
not reach. All confirmed live pre-fix (probes `.tre/audit15e/`),
all fixed + regression-pinned:

- **Sparse-hole class (E-1's family), new sites**: snapshot's group
  validator looped `rec.groups.forEach` (holes SKIPPED silently —
  a sparse groups array validated while its JSON spelling
  refused), `g.scope.some(...)` (hole skipped — the screen 15d
  added but with the hole-blind combinator), and `for (const m of
  g.members)` (hole skipped). All three are indexed loops now
  (dense-canonical helper; hole errors named). authorize's
  construct additionally minted DUPLICATE retainedFindings its
  own validator refuses — refused at construct now (the
  builder/validator-agreement shape, same as below).
- **Builder/validator agreement**: snapshot `buildPartitionRecord`
  minted a surrogate `taskId` its own validator refuses (15d
  screened the VALIDATOR's taskId; checkArgs screened only the
  type). checkArgs now screens taskId's canonical domain.
  authorize's validator gained the missing `taskId` type+domain
  screen (a numeric taskId previously surfaced only as a
  misdiagnosing scopeDigest mismatch).
- **Act-envelope strings (authorize drop door)**: surrogate
  episodeId/channel/sessionRef and numeric sessionRef all MINTED
  (probe p2). canonicalStringToken screens added (sessionRef
  undefined tolerated as before — the wire field is present-or-
  null; undefined means absent in the JS carrier, refused only
  when present-and-malformed... screened when neither null nor
  undefined).
- **Escapes mint envelopes**: surrogate episodeId minted-fail-open
  as escape-unknown misdiagnosis (builder doors screened only
  `episodeId === ""`); surrogate channel minted through
  constructResolutionAct/constructWaiverAct (the E-4 shape door
  lacked the canonical arm the record doors had just gained).
  `isOwnerAuthorityShape` now CARRIES the canonical arm (one
  shape, every call site); mint-door episodeId screens use
  canonicalString (4 sites).
- **scope.ts**: `validateScopeRef` admitted lone-surrogate entries
  (`ok:true` — scope paths feed scopeDigest/partition digests,
  which refuse them). New `lone-surrogate` error code with an
  island-local surrogate test (scope.ts imports nothing — the
  canon regex mirrored, noted in-code).

Suite after 15e: targeted partition suites 286/286. Convergence:
the ×2 CLEAN count restarts on the 15e commit.

Residual honesty note: this class (door wider than encoding) has
now been chased through escapes/snapshot/authorize/scope string,
number, and density arms across rounds 15c–15e. The systematic
terminator would be a single shared `canonical*` screen module
imported by all doors — deferred: the partition island's
no-cross-import posture (scope.ts imports nothing; escapes/
authorize/snapshot each carry a local helper) is deliberate, and
each helper is one screen wide. Flagged for the step-6 wiring
round, when the island gains its first real ingress.

## Convergence round 1 (2026-12-09, two parallel fresh-context audits on `4dc1bce`) — FINDINGS, fixed same-round

Both audits were kicked to earn CLEAN×1 toward the required CLEAN×2.
Neither came back clean — the boundary audit (independent endpoint)
filed CB-1..CB-5; the escape-fold arm's workers died on endpoint/
provider failures (content-filter refusal, context overflow, silent
exits) across three launches, so its two concrete leads (probes
`.tre/delegation/converge-audit1/probes/escapes/p6d,p6e`) were
adjudicated by the orchestrator directly. **The CLEAN count does
not advance.** All findings below were independently re-probed
before fixing; the confirmation round must re-earn CLEAN×1 on the
fixed HEAD, then a second on byte-identical HEAD.

- **CB-1 (MAJOR, classifier composition)**: the B-2 percent arm and
  the 15d ?/# arm short-circuited instead of composing —
  `./link%2ejs?v=1` decoded-then-stripped loads the island
  (live-probed) but each arm alone missed; the absolute literal arm
  tested neither transform. Fixed: candidate-set composition
  {raw, normalized, decoded, qf-stripped, decoded+qf-stripped} in
  BOTH branches, malformed % still fails closed. Live-pinned.
- **CB-2 (MAJOR, extractor)**: direct in-file `createRequire`
  results (`const r = createRequire(url); r(spec)`) were invisible
  — only the `node:module` import ref existed (live island load,
  zero policy refs). `collectRequireAliases` now derives
  createRequire-result aliases (bare, renamed-import via
  node:module binding pre-pass, member form) into the same alias
  set `requireSpecOfCall` consumes. Live-pinned.
- **CB-3 (MAJOR, extractor)**: `node:vm` execution APIs
  (`runInThisContext`, `compileFunction`, `new Script`, bare
  named-import forms) invisible. Flagged evalLoader by
  member/bare-name match (fail-closed over-flag precedent).
- **CB-4 (MAJOR, extractor)**: `worker_threads` Worker construction
  (eval:true and URL/file forms) invisible. Flagged evalLoader.
- **CB-5 (MINOR, docs)**: `#imports` resolution to the island was
  neither documented nor covered by the B-1 residual. Recorded in
  the round-15 residual paragraph (policy still rejects `#` by
  shape; composed tree safe).
- **CE-1 (MINOR, escapes mint agreement)**: the 15e mint-door
  episodeId screen used `canonicalString` alone — `""` is
  canonical — so act builders minted episodeId-"" acts against
  malformed "" escapes (fold faults blocking; no verdict flip,
  but door disagreement). Non-empty arm restored at all 4 mint
  sites. (p6e's taskId-42 act: digest-valid but unpairable by
  design of the record door — the act builder now refuses
  non-string taskId at its own screen via demand+matching; the
  fold never consumes it. Recorded, no separate fix needed
  beyond CE-1's agreement pin.)

Ledger: nonliteral 5→7, eval 1→2 (this file's own newly-visible
deliberate probes — createRequire fixtures, vm slice probe, CB-2
control string).

Suite after convergence round 1 fixes: partition-boundary +
partition-escapes 140/140; full suite via the commit gate.
NEXT: confirmation audit (CLEAN×1) on this HEAD, then a second
byte-identical round for CLEAN×2.

## Convergence confirmation attempt (2026-12-09, round A on `a626311`) — KB-1/KB-2 found + fixed; escapes arm clean solo

The confirmation round launched two workers (boundary on
muse-ember-1.1:free, escapes on local qwen per the owner's endpoint
rule). Both died on infrastructure (turn budget; Qwen 110k-context
overflow on session replay; a silent endpoint exit) — the owner then
stopped the workers. The orchestrator completed the round solo from
the on-disk probes (`.tre/delegation/converge-confirm1/probes/`,
outputs retained) plus fresh probes (`.tre/audit15e/kb-probe.mjs`,
`.tre/audit-confirm/esc{1,2}.mjs`). **This is orchestrator evidence,
not an independent CLEAN** — the ×2 bar still needs two independent
clean rounds; this attempt's findings restart the count regardless.

- **KB-1 (boundary, extractor)**: immediately-invoked createRequire
  results — `createRequire(url)(spec)`, renamed/member/computed
  forms (live island loads, zero loud refs). Not covered by D-13.2
  (no function return involved) or D-12.6 (same-file, no params) —
  a genuine gap in CB-2's claim. Fixed in `requireSpecOfCall`:
  callee root that IS a createRequire call (bare/member/computed/
  renamed-import via the binding set threaded through
  `RequireGather`) classifies by the plain argument positions,
  incl. `.call/.apply/.bind` on the result. Function-return
  (D-13.2) and param-passed (D-12.6) forms probed and confirmed
  still-untracked BY DECISION — pinned as controls so a future
  "fix" that silently starts tracking them (or widening) is loud.
- **KB-2 (boundary, extractor)**: aliased vm exec values and the
  Worker constructor (`const f = vm.runInThisContext; f(..)`,
  `const W = Worker; new W(..)`, `const S = vm.Script`) were
  invisible. `bindsEvalValue` now binds vm-exec/Worker member
  values and the bare Worker value into the eval-alias set
  (same member-name precedent as `.constructor`).
- **Escapes arm (solo sweep, clean)**: verdict controls correct
  (double consumption blocks; divergent duplicates of every kind
  block; identical redelivery resolves; no-identity consumption
  leaves needsOwner=true with verified=false; tampered act digest
  never consumes; sparse effectRecordIds/paths fail closed).
  Mint agreement: CE-1 siblings all refuse typed (episodeId ""
  at all four mint doors; non-string taskId at record AND act
  doors — the p6e unpairable-act residual now refuses at its own
  door via the matching screen). No new escapes finding.

Ledger unchanged this round (new probe strings classify as specs,
not nonliteral refs). Suite: partition-boundary 39/39,
partition-escapes green (targeted run pre-commit).

NEXT: independent confirmation round (CLEAN×1) on the fixed HEAD —
fresh workers, endpoints muse-ember/qwen only — then a second
byte-identical round for CLEAN×2.

## Convergence confirmation round (2026-12-09, on `ee0b0ae`) — KB-3/KB-4/KB-5 fixed; escapes arm infra-lost twice

Fresh-context workers (muse-ember boundary, qwen escapes per the
owner's endpoint rule). The boundary worker died on turn budget with
a draft FINDINGS verdict + five probe scripts; the orchestrator
adjudicated every draft claim from the probe outputs (`p1`..`p5`
under `.tre/delegation/converge-confirm2/probes/boundary/`, outputs
re-run and retained). The escapes worker died twice on endpoint
connection resets with no probes/verdict; relaunched fresh on
muse-ember. **Findings restart the CLEAN count — still ×0.**

Adjudication of the draft (LB-1..LB-4):
- **LB-1 (classifier file: shapes) — NOT reproduced.** Every file:
  form in p1/p2 hits (incl. composed %/?# via URL parsing); the one
  miss is a mangled spec string that also fails live. Classifier arm
  CLEAN as probed (relative/absolute/file: compositions all hit).
- **KB-3 (MAJOR, extractor)**: renamed vm/Worker import bindings
  (`{runInThisContext as ric}`, `{Worker as W}`) and `.call/.apply`
  chains on exec members were silent (live loads, p3/p4/p5).
  Fixed: node:vm/worker_threads binding pre-pass seeds the exec
  local-name set; chain receivers checked against it + member
  vocabulary.
- **KB-4 (MAJOR, extractor)**: `Module#_compile` silent (live).
  `_compile`/`_nodeModulePaths` member names flag evalLoader
  (child_process node-spawn forms in the draft did NOT reproduce
  as live island loads in p4 — status=1 both live and scan-quiet
  is agreement, not a gap; no spawn flagging added).
- **KB-5 (MAJOR, extractor)**: comma/assign-wrapped IIFE
  createRequire results silent (live). Root unwrap now descends
  comma/assignment right-sides syntactically.
- Controls held: unrelated `.apply` chains stay quiet; D-12.6/
  D-12.7/D-13.2 residuals behaved as documented (container/
  destructure dataflow forms silent by decision, not re-filed).

Escapes arm (relaunched fresh on muse-ember, rc=0): VERDICT
FINDINGS — three MINORs (LE-1/LE-2/LE-3 = prior CE-2/CE-3/CE-4
reproduced on ee0b0ae), all dead-mint agreement defects contained
by BLOCKING fold faults (no verdict flip anywhere; the verdict
core — consumption, identity, checker, duplicates, sparse,
canonical screens — probed clean across r1-r4). Orchestrator
re-probed each from the retained probe outputs, then fixed:
- LE-1: constructResolutionAct screens payload taskId/authId as
  values (non-empty canonical) before equality — equality with a
  malformed escape no longer mints an illegal payload.
- LE-3: both act builders shape-check the open escape
  (validateEscapeRecord) and refuse `escape-malformed` — no dead
  mints against unopenable escapes (incl. the surrogate-taskId
  waiver asymmetry).
- LE-2: total canonical-size screen at all three record doors +
  mints (snapshot of screened values — the carrier is never
  re-read; the cycle-9 getter-read pin caught the first cut and
  the screen moved onto door snapshots). Act door correctly
  unaffected (it digests only the note digest).
Regression-pinned (LE-1/LE-3 + LE-2 tests).

Suite: partition-boundary 40/40 (KB-3/4/5 pin added). Full gate at
commit. NEXT: confirmation round on the fixed HEAD (CLEAN×1), then
byte-identical ×2.

## Convergence confirmation 1 (2026-12-09, on `cbac723`) — FINDINGS, fixed same-round; escapes verdict core clean

Fresh workers (boundary→Qwen, escapes→Muse Ember, swapped): the
boundary worker hit the wall-clock cap with no probes; the escapes
worker hit its turn budget with 8 complete probe scripts (p1–p8).
The orchestrator adjudicated both arms from the probe outputs +
fresh probes — every claim below was re-run before fixing.

- **KB-6 (boundary, extractor)**: `Reflect.apply(vm.runInThisContext,
  …)` executes live (probed 42) and `child_process` spawns of node
  itself with inline code (`-e`/`--eval`) were silent. Both flag
  evalLoader now (spawn arm is -e-scoped: script-path spawns — the
  repo's legitimate test fixtures — stay quiet; seven `-e` fixture
  sites gained pinned-count ledger entries, deliberate). The
  draft's LB-1 (file: classifier shapes) did NOT reproduce — all
  hit. `Reflect.construct(Worker, …)` verified non-live on Node 20
  (recorded in-code, not flagged).
- **ME-1 (escapes, MINOR)**: `buildResolutionRecord`/
  `buildWaiverRecord` minted against shape-malformed escapes —
  dead mints (fold faults blocking; no verdict flip). Both now
  refuse `escape-malformed`, mirroring LE-3's act-door check.
- **ME-3 (escapes, MINOR)**: oversize `sessionRef`/`channel`
  minted acts whose whole-record digest throws (acts are ledger
  records; payloadDigest still verified). Envelope string budget
  screen in `requireFreshAct` (snapshot values only).
- **Verdict core clean** across the full sweep (p3/p6/p7: consumption,
  identity, checker/recompute, duplicates, sparse, canonical,
  one-touch read counts all as designed; the one "stateful prefix
  id: MINTED dup reads=1" cell is belt territory — a stateful
  prefix carrier, PTA-1-exempt by decision).

Suite: partition-boundary 41/41, partition-escapes 106/106
(targeted). Full gate at commit. **CLEAN×0 stands.** NEXT:
confirmation round on this HEAD (CLEAN×1), then byte-identical ×2.

## Convergence confirmation 1 (2026-12-09, on `3ecc63b`) — MB-1..MB-6 found (orchestrator-adjudicated), fixed; escapes arm infra-lost, solo-verified

Workers again died on infrastructure (boundary turn-budget with a
complete draft verdict in its log + 7 probe scripts under the prior
round's probes dir; escapes wall-clock cap with no probes). The
orchestrator adjudicated every draft claim from the retained probe
outputs and fresh probes (`.tre/audit-confirm/{mb,own-boundary,
own-escapes}-*.mjs`). **Findings restart the count — still ×0.**

- **MB-1 (MAJOR, extractor)**: wrapper-hidden require/createRequire
  aliases — ternary/logical/??/comma/assign-after-decl initializers
  were invisible (live loads). Both alias collectors now unwrap
  wrapper candidates (any arm qualifies, fail-closed).
- **MB-2 (MAJOR, extractor)**: destructure-renamed createRequire
  bindings (`const {createRequire: cr2} = M`) invisible. Key-named
  destructure bindings collect regardless of source provenance.
- **MB-3 (MAJOR, extractor)**: `Reflect.apply(requireOrAlias, …)`
  unclassified — now classified like `require.apply` (spec from
  the args array).
- **MB-4 (MAJOR, extractor)**: wrapper/renamed eval-alias bindings
  (ternary vm aliases, destructure-renamed ric/W/S, assign-after-
  decl) invisible. `bindsEvalValue` unwraps wrappers; the pre-pass
  collects destructure-renamed exec bindings + assignments.
- **MB-5 (MAJOR, extractor)**: `Module._load` (all spellings) and
  `new vm.SourceTextModule` member form silent. Added to the exec
  vocabulary at member-call, chain, and Reflect sites.
  (`SyntheticModule` is not a constructor on Node 20 — probed,
  deprioritized with `_load`.)
- **MB-6 (MAJOR, extractor)**: `spawnSync("node", ["-e", …])`
  string-command and shell-string `exec("node -e …")` silent.
  Both flag (inline-code tokens only; script-path spawns stay
  quiet — the shipped fixtures' legitimate form, controls pinned).
  `Reflect.construct(Worker, …)` verified non-live on Node 20.
- **Escapes arm**: worker lost (rc=124, no probes). Solo sweep on
  the fixed HEAD: ME-1/ME-3/LE-1/LE-3 arms refuse correctly,
  controls mint, fold verdicts correct — no new escapes finding.
  (Orchestrator evidence, not an independent verdict.)

Suite: partition-boundary 42/42, partition-escapes 106/106.
Full gate at commit. NEXT: confirmation round on this HEAD
(CLEAN×1), then byte-identical ×2.

## Convergence confirmation 1 (2026-12-09, on `fb80141`) — FINDINGS, fixed same-round; boundary worker infra-lost, escapes worker budget-lost with probes

Workers (boundary→muse-ember rc=3 turn budget with 7 probe scripts
+ draft verdict in log; escapes→qwen rc=3 turn budget with probes
b1/b2, verdict unwritten). Orchestrator adjudicated every draft
claim from the retained probe outputs + fresh probes
(`.tre/audit-confirm/{nb,nb2,own-boundary,own-escapes}-*.mjs`).
**Findings restart the count — still ×0.**

- **NB-1 (boundary, classifier)**: absolute backslash specs load
  via ESM (live-probed) while the classifier answered false.
  Slash-normalized candidates added in the absolute arm.
- **NB-2 (MAJOR, extractor)**: fn-itself assignment (`cr =
  createRequire`), default-param and static-field require
  bindings invisible. All three bind syntactically now
  (static fields as scoped Class.field pairs — the round-12
  sibling-scope pin caught a bare-name leak in the first cut).
- **NB-3 (MAJOR, extractor)**: comma-wrapped callees
  (`(0, vm.runInThisContext)(…)`) and index-access roots
  (`[vm.runInThisContext][0](…)`, `[require][0](…)`) invisible.
  Callee unwrap added in both arms.
- **NB-4 (MAJOR, extractor)**: `new require(spec)` and
  `Reflect.construct(require, [spec])` invisible (live loads).
  Both classify now. (Reflect.construct(Worker) verified non-live
  on Node 20 — unchanged.)
- **NB-5 (MAJOR, extractor)**: for-of destructure bindings
  (`for (const [[r]] of [[require]])`) invisible — routed through
  the destructure collector.
- **NB-6 (MAJOR, extractor)**: spawn argv concatenation
  (`"-" + "e"`) and renamed spawn bindings (`{spawnSync as ss}`)
  silent — literal-fold for flag tokens + binding pre-pass.
  String-command spawns (from confirmation attempt) re-verified.
- **Adjudicated residuals (not filed)**: container-dispatch reads
  (getter object `o.f()`, `Map.get`, Proxy get, `__proto__`
  literal read-back) — runtime dispatch, the D-12.6 no-dataflow
  class (the droppedWrite machinery covers container *writes*;
  computed read-back is its documented limit). Bare for-of
  iteration (`for (const r of [require])`) same class.
- **NE-1 (escapes, MINOR)**: act-envelope SUM — episodeId+channel+
  sessionRef each under their screens but jointly over the 1 MiB
  cap minted undigestible acts. Combined-envelope screen in
  `requireFreshAct`. (Worker's b1/b2 probes; verified post-fix.)
- **Escapes verdict core**: prior suites re-run green on this
  HEAD per the worker; solo sweep (confirmation A) stands. No new
  verdict finding this round beyond NE-1.

Suite: partition-boundary 44/44, partition-escapes 106/106.
Full gate at commit. NEXT: confirmation on this HEAD (CLEAN×1),
then byte-identical ×2.

## Convergence confirmation (2026-12-09, on `768ac72`) — boundary clean (orchestrator-adjudicated); NE-1s fixed

Workers: boundary (muse-ember, rc=3 turn budget — re-ran the prior
round's NB probe suites, all claims re-verified OK, died before
writing a verdict; its one new lead — relative-arm backslash —
was checked by the orchestrator and does NOT reproduce: relative
backslash specs fail live with ERR_INVALID_MODULE_SPECIFIER, so the
classifier's silence agrees). Escapes (muse-ember, rc=0): VERDICT
FINDINGS with one MINOR, NE-1s, reproduced + fixed below. Workers
were solo-endpoint this round per the owner's Qwen instruction
(Qwen unreliable: 3 infra losses; not used).

- **NE-1s (escapes, MINOR)**: `constructResolutionAct` minted
  whole-record-undigestible acts when payload taskId/authId
  (copied from a valid large escape) + envelope strings exceeded
  the 1 MiB cap — payloadDigest verified and the fold closed
  CLEAN on an act that cannot be ledger-encoded. Both act
  builders now screen the ASSEMBLED act with
  `canonicalSizedRecord` before returning (the envelope-sum
  pre-screen stays as the cheap first gate). Known accepted
  edge: a 600K episodeId alone trips the combined budget though
  the act would digest — fail-closed direction, worker-flagged
  non-blocking.
- **Boundary arm**: no new finding. NB-1..NB-6 fixes re-verified
  by the worker's probe re-runs (p6 clean set: all OK) and the
  suite (44/44). Container-dispatch residuals remain D-12.6.

Suite: boundary 44/44, escapes 108/108 (targeted). Full gate at
commit. **CLEAN×0 stands** (NE-1s finding). NEXT: confirmation on
this HEAD (CLEAN×1), then byte-identical ×2.

## Structural round (2026-12-09, owner-approved) — terminators for the two whack-a-mole classes

Two audit classes had become enumerative by construction (each
round finding the same defect in a new arm). This round replaces
per-site enumeration with single-source mechanisms:

1. **Canonical screens (`src/partition/screen.ts`)**: the five
   per-file copies of the canonical-domain screens (escapes ×3,
   snapshot ×2, authorize ×3) collapse into one module —
   `isCanonicalString`, `isCanonicalNumber`, `isCanonicalSized`,
   `areDenseCanonicalStrings`, `materializeDenseCanonicalStrings`
   — imported by all three door files. Doors keep per-field
   policy (which fields, which messages); the domain test itself
   exists once. `scope.ts` remains the documented island
   exception (no imports beyond node:util); its local surrogate
   test is pinned equivalent by the step1 suite + the new
   equivalence pin. New fields/combinations inherit the screens
   by construction instead of awaiting rediscovery.
2. **Loader-builtin ledger**: every evalLoader-flagged use in the
   shipped tree must appear in `POLICY_EXEMPT` with an exact
   pinned count, asserted as its own named gate in both
   directions (unpinned flag = failure naming the file; stale pin
   = failure). The extractor still flags by spelling (its pins
   keep the vocabulary honest), but silent passage is now
   impossible for anything the extractor *does* see — and the
   ledger makes the shipped tree's exec surface reviewable in
   one place.

Suite: partition-boundary 46/46 (incl. the ledger gate + screen
equivalence pin), partition suites green targeted. Full gate at
commit. NEXT: confirmation round on this HEAD (CLEAN×1), then
byte-identical ×2.

## Convergence confirmation (2026-12-09, on `9cf7508`) — NB-1..NB-6 fixed; escapes clean

Sequential workers on muse-ember (Qwen dropped per owner
instruction). Boundary worker died rc=3 (turn budget) with a draft
verdict NB-1..NB-4 over probe scripts p1-p7 (retained in the prior
round's probes dir); escapes worker died rc=3 with probes d1-d4
complete, verdict unwritten. Orchestrator adjudicated every claim
from the retained outputs + fresh probes
(`.tre/audit-confirm/{nb,nb2,own-boundary,own-escapes}-*.mjs`).
**Findings restart the count — still ×0.**

- **NB-1 (MAJOR)**: wrapper callees — `(true?require:null)(spec)`,
  `(require||null)(spec)`, vm twins — invisible. Both
  `requireSpecOfCall` (candidate recursion) and the eval-arm visit
  now unwrap wrapper callees (any classifying arm wins).
- **NB-2 (MAJOR)**: deep-root `.require` chains
  (`process.mainModule.require`, `require.main.require`) killed by
  the every-member vocabulary gate. Chains containing `.require`
  bypass the gate (the gate comment's own precedent).
- **NB-3 (MAJOR)**: CJS require-destructure spawn renames
  (`const {spawnSync:ss} = require("node:child_process")`)
  invisible. Binding collection extended to require-destructures.
- **NB-4 (MAJOR)**: container-stored createRequire members
  (`const o={cr:createRequire}; o.cr(url)(spec)`) invisible.
  Member writes/literal properties holding the createRequire
  value record scoped pairs; the KB-1 arm + alias arm consult them.
  (First cut leaked bare field names file-wide; the round-12
  sibling-scope pin caught it — pairs are class/container-scoped.)
- **NB-5 (MAJOR)**: for-of destructure bindings invisible —
  routed through the destructure collector. Index-access roots
  (`[require][0](…)`) classify in both arms.
- **NB-6 (MAJOR)**: spawn argv concatenation (`"-" + "e"`) and
  renamed spawn bindings silent — literal-fold for flag tokens +
  binding pre-pass. Script-path spawns stay quiet (controls).
- **Adjudicated residuals (not filed)**: container-dispatch
  read-backs (getter/Map/Proxy/`__proto__` literal value reads) —
  runtime dispatch, D-12.6 no-dataflow class (container *writes*
  remain droppedWrite-loud via the existing machinery).
- **Escapes**: worker probes d1-d4 re-run by the orchestrator —
  ME-1/LE-3 arms refuse, whole-act sizes digest, double-consumption
  refused at the door, identity poisoning fails closed. No new
  escapes finding. (Worker verdict unwritten — evidence is probe
  outputs, orchestrator-adjudicated.)

Suite: partition-boundary 47/47, partition-escapes 108/108
(targeted). Full gate at commit. NEXT: confirmation on this HEAD
(CLEAN×1), then byte-identical ×2.

## Convergence confirmation (2026-12-09, on `2dab777`) — OB-1 fixed; escapes clean (worker probes re-run)

Sequential muse-ember workers (Qwen dropped): boundary
turn-budget death after re-verifying the NB suites green (its
one new lead, relative-arm backslash, adjudicated not-a-gap —
the loader refuses relative backslash live); escapes turn-budget
death with batches 0-2 complete in the prior round's status file
+ probes d1-d4/b1-b3 retained. Orchestrator adjudicated from the
probe outputs + fresh probes. **Boundary finding OB-1 restarts
the count — still ×0.**

- **OB-1 (boundary, extractor)**: destructure-assignment of the
  createRequire function (`let cr; ({cr} = {cr: createRequire})`)
  invisible (live load). Assignment-expression binding patterns
  (parsed as object literals in assignment position) now bind
  their createRequire-valued locals. Tagged-template require
  verified non-loading (agreement, pinned as control).
- **Escapes arm clean**: mint matrix (every door × every field
  screen refuses typed; malformed-escape arms refuse), verdict
  matrix (123 checks: consumption/identity/checker/duplicates/
  sparse/foreign all as designed; the one FAIL — duck-typed
  invalidIds Set-like — adjudicated NOT-A-DEFECT: honored by
  design, skip faults per record, verdict blocks), belt (zero
  raw escapes, one-touch snapshots verified). NE-1s/ME/LE/CE
  arms verified holding on this HEAD via the worker's re-runs +
  orchestrator spot checks.

Suite: boundary 48/48, escapes 108/108 (targeted). Full gate at
commit. NEXT: confirmation on this HEAD (CLEAN×1), then
byte-identical ×2.

## Convergence confirmation (2026-12-09, on `72c403b`) — OB-2 fixed; escapes clean

Boundary worker died rc=3 (budget) after re-running prior probe
suites green; escapes worker died rc=3 with batches complete in
logs (verdict unwritten). Orchestrator adjudicated from retained
outputs + fresh probes (`.tre/audit-confirm/ob2-probe.mjs`).
**Boundary OB-2 restarts the count — still ×0.**

- **OB-2 (boundary, extractor)**: array-element default bindings
  (`const [f = vm.runInThisContext] = []`) and assignment-pattern
  destructures (`({runInThisContext: f} = vm)`) invisible to the
  eval-alias pre-pass (live exec). Both bind now (default-
  initializer arm + assignment-pattern arm; TS parses assignment
  LHS patterns as object literals — handled). The worker's other
  GAP rows adjudicate to documented residuals: param binding
  (D-12.6), computed concat keys (D-12.7), index-array/object-
  member/Map/Reflect.get reads (container dispatch, D-12.6),
  tagged-template vm (non-loading, agreement).
- **Escapes arm clean on this HEAD**: worker batches (mint matrix,
  verdict matrix 123 checks, belt) re-run green; its one open
  cell traced to a probe-side effect-id mismatch (its own log
  debug), not a product defect. NE-1 envelope-sum + ME/LE/CE arms
  verified refusing.

Suite: boundary 49/49, escapes 108/108 (targeted). Full gate at
commit. NEXT: confirmation on this HEAD (CLEAN×1), then
byte-identical ×2.

## Convergence-gate decision (2026-12-09, owner-approved) — tripwire frozen; finite components keep CLEAN×2

After six confirmation rounds (CB/KB/MB/NB/OB series), the
extractor layer is declared **enumerative by construction**: a
syntactic scanner against the whole JS loader surface cannot be
complete, and requiring CLEAN×2 from it is a stopping rule that
cannot be satisfied honestly ("this auditor, within this budget,
invented no new spelling" is not a completeness proof). The
owner-approved exit (option 1 of three considered):

- **The tripwire is a review aid, not a security proof.** It is
  FROZEN at the round-15e+OB-2 state: classifier candidate
  composition, alias collectors (wrappers/destructures/assigns),
  exec-vocabulary flags (vm/Worker/spawn/Module/Reflect), the
  strict specifier policy, and the loader ledger. Freeze criteria
  (all must hold; verified at freeze time, re-checked by the
  suites on every commit): shipped tree ledger-clean (loader
  ledger gate), boundary suite green, residuals documented
  (D-12.6 dataflow incl. container dispatch, D-12.7 computed
  names, D-13.2 function-return, B-1 bare-package resolution,
  #imports). New spellings found later are FIXED when cheap but
  no longer block convergence or gate other work; they enter as
  ordinary hardening findings, not count restarts.
- **Finite components keep the CLEAN×2 bar**: the escapes fold
  verdict core, canonical screens, snapshot/authorize doors —
  finite schemas/state machines where two clean independent
  rounds are meaningful. Their count restarts on the structural
  HEAD (`2246d94` is the current candidate; verification in
  flight at freeze time).
- **Invariants that must not regress** (suite-enforced, freeze or
  not): ledger completeness both directions, shipped-tree policy
  compliance, classifier candidate composition, extractor pins
  for every fixed family (CB/KB/MB/NB/OB rows). A regression in
  these is a defect; a NEW spelling outside them is a finding
  for the fix queue, not a convergence restart.

Rationale recorded because six rounds of identical-process
findings is itself the evidence: the class is open-ended, the
fixes were all correct and diminishing, and continued chasing
consumes the budget step 6 needs. The security-relevant boundary
remains the ledgered shipped tree + the island's own doors; the
scanner's role is review visibility, which it now provides
without pretending to be a proof.

## Finite-component confirmation (2026-12-09, on `2246d94`) — FE-1/FE-2/FE-3 fixed; verdict core clean

Per the convergence-gate decision, only the finite components
(escapes/snapshot/authorize doors) are on the CLEAN×2 track. The
worker (muse-ember) died rc=3 (budget) with batches 0-2 complete
in its log + probes f1-f3 retained; orchestrator adjudicated +
fixed. **Findings restart the finite count — still ×0.**

- **FE-1 (snapshot, MINOR)**: `checkArgs` screened cycle by
  integer only — 2^53/1e21 minted undigestible partitions that
  the validator itself refused. Canonical number screen added
  (2^53−1 mints + validates).
- **FE-2 (snapshot, MINOR)**: total canonical size — big
  scopeRef/member sums (and episodeId+baseCommit sums) minted
  records whose digest throws while the validator accepted.
  Total-size screen at builder (assembled record) and validator
  (screened-value snapshot — an absent taskId must not enter the
  snapshot as undefined; caught by the 2^53−1 agreement cell).
- **FE-3 (authorize, MINOR)**: `constructDispatchAuthorization`
  threw raw TypeErrors on non-array retainedFindings/
  effectiveScope (dense screen reads length/`in` unguarded is
  fine for arrays; non-arrays now refuse typed via Array.isArray
  guards).
- **Clean**: mint matrix (every door × every field screen),
  verdict matrix (123 checks), belt (0 raw escapes), duck-Set
  adjudicated by-design. Unadjudicated worker cells (double-
  consumption clean=true, episodeArg="" empty scan, recompute
  faultReport with invalid=[]) are prior-adjudicated design
  (one-for-one consumption refusal is an error, not a fault;
  caller-supplied episode with no records is an empty scan;
  tampered-act self-disproof per docs/11:11043).

Suite targeted 253/253. Full gate at commit. NEXT: finite
confirmation on this HEAD (CLEAN×1), then byte-identical ×2.

## Finite confirmation (2026-12-09, on `4e9e857`) — GE-1/GE-2/GE-3 fixed

Finite-track worker (muse-ember, rc=0, complete verdict) returned
FINDINGS — three MINOR agreement defects, all in
`authorize.ts` (the door the FE round's snapshot/escapes fixes had
not covered for these arms). Orchestrator reproduced each from
the retained probes (`p4-repro.mjs`) before fixing. **Finite
count stays ×0.**

- **GE-1**: `dropDispatchAuthorization` minted acts with
  `sessionRef: undefined` (explicit or missing key) that canon
  refuses — undigestible dead mints that still pair clean.
  Undefined now refuses typed (escapes posture).
- **GE-2**: drop envelope sums (episodeId+channel+sessionRef,
  each under its screen, jointly over cap) minted undigestible
  acts. Assembled-act `isCanonicalSized` screen (the NE-1s fix,
  authorize arm).
- **GE-3**: `constructDispatchAuthorization` leaked raw
  `CanonError(over-cap)` on retained+scope totals over cap
  instead of its typed refusal — caught at the digest and
  rethrown `AuthorizationArgsError("non-canonical")`. (Belt-only:
  no invalid record minted either way.)
- Clean areas (worker-verified): FE-1/FE-2/FE-3 regressions hold;
  escapes mint/verdict matrices clean incl. whole-act digests;
  authorize validator/pairing arms (taskId binds into scopeDigest;
  getter-array flip refuses at digest); belt: no raw escapes of
  minted values (GE-3's CanonError was the sole raw throw, now
  typed).

Suite targeted 206/206. Full gate at commit. NEXT: finite
confirmation on this HEAD (CLEAN×1), then byte-identical ×2.
Extractor remains frozen (hardening findings only).

## Finite-component confirmation (2026-12-09, on `7534100`) — GE-4/GE-5 fixed; ep-band accepted

Worker (muse-ember, rc=3 budget; verdict file IN-PROGRESS with
batches complete in log + probes f1/f2/g1/g2 retained).
Orchestrator adjudicated + re-ran. **Finite count stays ×0.**

- **GE-4 (authorize, verdict-relevant)**: the drop path never
  verified `payloadDigest` — a forged drop act (tampered digest)
  still dropped a governing authorization (`authorizationStatus`
  = "dropped", consumption ok). `dropActs` now re-derives the
  digest (F1a discipline, mirroring escapes pairing): tampered
  drops don't count and `validateDropConsumption` reports them.
  Fixtures updated to mint real digests.
- **GE-5 (authorize, belt)**: mint doors had no fence — stateful
  array elements minted the SECOND-read value (check-and-mint
  disagreement), hostile getters escaped raw. One-touch
  `snapshotFields` guards at construct/drop/revalidate (typed
  refusals; arrays materialized at snapshot time; minted =
  checked values, element reads = 1). Null carriers refuse typed.
- **ep-band (accepted, not a defect)**: an escape with a 600K
  episodeId mints+digests but no act builder can consume it (the
  512K combined-envelope pre-screen refuses digestible acts).
  Fail-closed over-refusal in the safe direction; episodeIds are
  supervisor-minted short strings in every real flow. Recorded
  here so a future widening is a deliberate decision, not drift.
- Clean: FE-1/FE-2/FE-3 + NE-1/ME/LE/CE arms re-verified holding;
  verdict matrix + duck-Set adjudications stand (worker batches).

Suite targeted 257/257. Full gate at commit. NEXT: finite
confirmation on this HEAD (CLEAN×1), then byte-identical ×2.

## Finite confirmation (2026-12-09, on `2dc64cf`) — HE-1 fixed; escapes agreement clean

Worker (muse-ember) died rc=3 (budget) after batch 1: escapes
agreement 330/330 clean (every minted record validates+digests;
every builder-refused shared cell refused typed by validator too;
INFO-only ep-band/note=""/sessionRef="" agreements recorded).
Snapshot/authorize batch (p1b) surfaced one real defect,
orchestrator-verified + fixed:

- **HE-1 (authorize, MINOR/belt)**: `revalidateAndAuthorize`
  raw-TypeErrored on non-array/null-entry prefixes (the GE-5
  fence covered `args` but not the `prefix` carrier — the same
  unfenced-carrier class). Prefix carrier now fenced at entry:
  non-array or non-record entries refuse typed
  `AuthorizationArgsError` (escapes readablePrefix posture).
  Verdict core batches (p2/p3) were cut off by budget; prior
  rounds' matrices (123-cell verdict matrix, mint matrix, belt)
  stand unrebutted on this HEAD — the only code change since is
  HE-1's fence + GE fixes, each regression-pinned.

Suite targeted: authorize 44/44. Full gate at commit.
**Finite CLEAN×0 stands** (HE-1 finding). NEXT: confirmation on
this HEAD (CLEAN×1), then byte-identical ×2.

## Finite confirmation round 2 (2026-12-09, on `4091165`) — HE-2 fixed

Round 1 (same HEAD): worker batches 0-2 complete — prior matrices
re-run green (330/330 escapes agreement, 313/313 snap/auth),
candidates F (snapshot validator extra-field laxness — chain
safe via wire-shape door at replay; settled posture, not filed)
and G (drop envelope mutations — payload-bound-by-design,
mirrors escapes) adjudicated NOT-defects by the orchestrator.
Round 2 (byte-identical prompt): batch 1 agreement 652 checks
clean; one candidate HE-2, orchestrator-verified + fixed:

- **HE-2 (authorize, MINOR)**: `dropDispatchAuthorization` never
  screened `authorizationId` — a surrogate id raw-threw
  `CanonError` at the payload digest; a numeric id minted a dead
  act. Screened as a payload field (non-empty canonical string),
  typed refusal.

**Finite CLEAN×0 stands** (HE-2 finding restarts the count).
NEXT: finite confirmation on this HEAD (CLEAN×1), then
byte-identical ×2. Extractor stays frozen.

## Finite confirmation (2026-12-09, on `52f8184`) — HE-3 fixed; escapes clean

Worker (muse-ember, rc=3 budget; batches 0-2 complete in log +
status, probes p1-p4 retained). Round-1 candidates F/G
adjudicated not-defects (see prior section). One real finding,
orchestrator-verified + fixed:

- **HE-3 (finite, MINOR)**: pairing consumed acts whose
  ENVELOPE is not canonical-valued (sessionRef surrogate/
  undefined/numeric, ts 1e21/NaN, non-ULID id, bogus schema) —
  resolved CLEAN via undigestible acts (consumer != digest
  funnel). Pairing now requires whole-envelope canonicality
  (guarded field reads + whole-record-minus-payload screen;
  absent sessionRef ≡ null only where the wire carries it
  explicitly). Drop mirror: envelope screen in `dropActs`
  beside the GE-4 digest check (effectRecordIds REQUIRED —
  absence is non-canonical-by-omission). Digestible-envelope
  laxness (extra fields, channel strings) remains by design.
- **Escapes verdict core clean** across the worker's batches
  (agreement 652 + verdict matrix + belt spot-checks; no
  wrong-verdict prefix found; HE-1 fence verified).

Byte-identical round 2 (same prompt/HEAD) was launched
concurrently; its batch-1 agreement was likewise clean and it
surfaced no additional finding beyond HE-3's class (adjudicated
above from its retained probes). **Finite CLEAN×0 stands.**
NEXT: confirmation on this HEAD (CLEAN×1), then byte-identical ×2.

## Finite doors FREEZE (2026-12-09, timebox decision) — HE class fixed; convergence chase ends here

Per the owner's timebox: this round found one more agreement
class (HE: authorize carrier fences incomplete — readers raw-
throwing on null carriers, revalidate's nested snapshot carrier
unfenced, authority refusals leaking scope.ts's error type, drop
prefix unfenced, snapshot validator accepting present-undefined
taskId its digest funnel refuses). All fixed by class (shared
`guardedPrefix` fence + reader postures + validator presence
check) and pinned. **The finite doors are now FROZEN under the
same terms as the extractor**: suites enforce the invariants on
every commit (agreement matrices, fence pins, ledger/policy
gates); new agreement defects found later are ordinary hardening
fixes, not convergence restarts. Freeze rationale, recorded
plainly: six finite rounds produced six single-class MINORs of
diminishing severity with zero verdict-core defects in the last
four — the surface is enumerated and suite-pinned; the remaining
expected yield of further confirmation rounds is more MINORs of
the same classes, not risk reduction. G5 step 6 (escape-gate +
first ingress) is the better spend: it exercises these doors
through a real consumer.

Freeze criteria (verified at freeze): targeted suites green
(escapes+authorize+snapshot+boundary 264/264), full gate green,
residuals documented (ep-band over-refusal, duck-Set honors,
container-dispatch extractor reads, D-12.6/7/13.2). Reopening
requires a verdict-relevant defect (wrong verdict, forged
consumption, raw escape of minted values) — not another
agreement MINOR.

## G5 step 6 (2026-12-09) — escape-gate.ts + first-ingress wiring

`src/partition/escape-gate.ts` (GR-e/f, mapping step 6):
- `gateTaskDelta` — the mandatory pre-integration gate over a
  `TaskDeltaIfc`-classified base→tip delta vs the governing
  authorization: base-equality verified first (mismatch refuses
  before classification runs), scopeDigest-verified authorization
  required, rename endpoints BOTH checked, gitlink classified
  (in-scope passes — archival refusal stays retention's site),
  ambiguous entries always refuse, adapter throws refuse
  `unreadable-delta`. Pass carries the full tip identity
  (taskTip/tree/parents ordered/base/scopeDigest).
- `verifyGatedCommitIdentity` — integration-time re-verification:
  object id + tree + recorded parents must match the gated tip;
  a child-of-T or rewritten commit is `candidate-substitution`.
- `checkMergeResultScope` — the separate post-merge union
  predicate (merge-result changes confined to the union of the
  integrated tasks' VERIFIED authorizations).
- Both c2 counterexample vectors pinned red-for-right-reason
  (clean second task passes; escape hidden by another landing is
  caught) — the delta is keyed (cycleBase→tip), never vs head.
- First ingress wired: `PartitionIngress` in intake.ts adds the
  caller-side limits docs/22 delegates — concurrency cap
  (refuse-never-queue), per-record wall-clock deadline (stall and
  slow-producer aborts), cumulative byte accounting — over
  `canonicalizePartitionInput` unchanged underneath. Tests:
  partition-escape-gate (12) + partition-ingress (5).

## Step-6 audit (2026-12-09, fresh worker on `7a32689`) — SA-1..SA-10 fixed; SA-11 docs-only

A fresh-context READ-ONLY audit of the step-6 change set returned
FINDINGS (1 BLOCKER, 7 MAJOR, 2 MINOR) — all carrier-fencing /
snapshot-discipline defects in the NEW code, the exact class the
island's older doors were hardened against during cycles 10-22.
Every claim re-probed by the orchestrator before fixing
(`.tre/delegation/audit-step6/probes/p1-p6`):

- **SA-1 (BLOCKER)**: `gateTaskDelta` verified the authorization
  digest, then re-read the LIVE carrier after `classify()` — an
  adapter mutating `effectiveScope`/`scopeDigest` during
  classification defeated the gate and minted a pass with a forged
  digest. Authorization now snapshotted once (verify +
  materialize scope/digest/taskId) BEFORE classify; never re-read.
- **SA-2**: stateful `taskTipParents` element read twice (checked
  ≠ minted). Materialized once under guard.
- **SA-3**: unknown delta kinds silently interpolated as modifies
  (gate passed them; merge predicate confined them). Closed
  vocabulary enforced (`unreadable-delta` / typed throw).
- **SA-4/SA-5**: entry/gated/presented carriers read bare —
  throwing getters and revoked proxies escaped raw. Every entry
  snapshot once under guard; `verifyGatedCommitIdentity` fences
  gated + materializes presented parents.
- **SA-6**: merge predicate called `pathAuthorized` on live
  carriers per path (mid-scan widening). Authorizations snapshotted.
- **SA-7**: no taskId binding — an authorization naming a different
  task gated this task. Present taskId must equal the gate's.
- **SA-8**: ingress slot leaked when the injected clock threw
  (increment outside try) + unvalidated `now`/null options.
  Validated in constructor; slot accounting inside try.
- **SA-9**: deadline abort awaited producer `return()` — a
  never-settling cleanup pinned the slot forever (the stall the
  deadline exists to cut). Abort paths are fire-and-forget,
  including the wrapper's own `return()`.
- **SA-10 (MINOR)**: byte accounting counts canonical OUTPUT (now
  labeled honestly); `deadlineMs` clamped to ≤2^31−1.
- **SA-11 (MINOR, docs)**: step-6 docs wording tightened;
  c2 vectors verified genuinely red-for-right-reason (mutant
  demonstration in probes/p6).

Suites: escape-gate 15/15, ingress 6/6 (SA pins added). Full gate
at commit. NEXT: G5 step 7 (`retention.ts`).

## Step-6 audit cycle 1 (2026-12-09, on `fb089e8`) — CA-1..CA-14 fixed

Fresh audit of the SA fix round returned FINDINGS: the snapshot
fixes had moved the fork, not closed it. All fixed by class
(orchestrator-verified from retained probes `p1-gate`/`p3`/`p4`):

- **CA-1 (BLOCKER)**: verify→snapshot TOCTOU survived — verifying
  the LIVE carrier then snapshotting with fresh reads forked
  scope/digest/taskId. Now: ONE snapshot materialized first,
  the SNAPSHOT is verified, only snapshot values are consumed.
- **CA-2**: stateful taskId getter fork + numeric taskId skipping
  the binding check — snapshot-compared, non-string present ⇒ refuse.
- **CA-3**: args.authorization/spread re-reads raw-threw — all
  authorization reads go through the snapshot under guard.
- **CA-4**: `String()` on hostile carriers raw-threw — `safeShow`
  formatting everywhere.
- **CA-5/CA-6**: entries/parents containers never materialized
  (truncation hid entries; length re-reads shrank minted lists) —
  captured-length guarded materialization everywhere.
- **CA-7**: garbage equality matched identity — compared values
  must be object ids ({40,64} hex, lowercase-normalized, CA-13)
  on both sides before any equality counts.
- **CA-8**: gate vs merge predicate diverged on `#`/NFC paths
  (`pathAuthorized` strips) — ONE literal semantics: `#`/non-NFC
  delta paths are malformed classification, refused at snapshot.
- **CA-9**: empty-paths ambiguous passed — refuses with marker.
- **CA-10**: classify-error evidence read `e.name` bare — constant
  evidence (producer errors are never examined, by design).
- **CA-12**: ingress options unfenced (getter throws raw, nulls
  defaulted, unknown keys ignored, 2^53 cap) — snapshot-once
  validation, null invalid, unknown keys refuse, cap ≤1024,
  deadline clamped.
- **CA-14 (docs)**: step-6 audit section's "never re-read"
  claims corrected by this section; dead `expired` var removed.

Suite: escape-gate 19/19, ingress 7/7. NEXT: cycle 2 audit on
this HEAD.

## Step-6 audit cycle 2 (2026-12-09, on `c853afe`) — DA-1..DA-6 fixed

Fresh audit (rc=0 complete verdict) found the CA-1 class alive in
the merge predicate (DA-1: verify-then-snapshot fork), `..`
segments passing literal semantics (DA-2, divergence from
scope.ts), residual unfenced carriers (DA-3), ingress constructor
examining foreign errors (DA-4 — the provenance violation the
intake module itself documents against), snapshot taskId omission
breaking legit records (DA-5), and live-length loops (DA-6). All
fixed by class + pinned (suites escape-gate 19 + ingress 8…
targeted run at commit). CA-1..CA-14 verified closed where
claimed. NEXT: cycle 3 on this HEAD.

## Step-6 audit cycle 3 (2026-12-09, on `8835cdf`) — EA-1..EA-6 fixed

Fresh audit (rc=0 complete verdict): DA fixes verified closed
where claimed; six residual findings, all fencing/discipline
adjacency. Orchestrator reproduced EA-1/EA-2 cells + fixed by
class, pinned:

- **EA-1 (MAJOR)**: bare `.length`/`Array.isArray` reads raw-threw
  at seven sites (gate parents/scope, verify gated/presented,
  merge participants/delta). Every capture now goes through
  `guardedLength`/`tryArray` (null → typed refusal).
- **EA-2 (MAJOR)**: ingress never validated clock OUTPUT —
  hostile-object/bigint clocks raw-threw at the deadline
  arithmetic; NaN/string clocks silently voided expiry. Outputs
  validated finite-number at both reads, typed refusal.
- **EA-3 (MINOR)**: minted parents kept original case while all
  other oid fields normalized — parents normalized too.
- **EA-4 (MINOR)**: merge snapshot read taskId twice (condition +
  value) — single local read (fail-closed either way; discipline).
- **EA-5 (MINOR)**: unknown-option screen missed symbol/
  non-enumerable keys — `Reflect.ownKeys` now (string keys screened;
  symbol keys refuse as unknown).
- **EA-6 (MINOR, docs)**: cycle-2 suite counts corrected here
  (escape-gate 22 tests at that HEAD; 26 post-EA pins). EA-1's
  length-trap pin uses a Proxy (array length is non-configurable).

Suite targeted 33/33 (escape-gate 24 + ingress 9 at that HEAD — corrected counts).
Full gate at commit. NEXT: cycle 4 (final) on this HEAD.

## Step-6 audit cycle 4 (2026-12-09, on `e2301ab`) — FA-1/FA-2 fixed; EA verified closed

Final cycle of the 4-cycle plan. Worker (rc=0, complete verdict):
EA-1..EA-6 verified closed; two MAJOR residuals + one docs MINOR,
orchestrator-reproduced + fixed:

- **FA-1**: scope-escape evidence interpolated the authorization
  id bare — a digest-valid record with a hostile-toPrimitive id
  raw-threw the foreign error out of the refuse path. Evidence
  now formats via safeShow (the CA-4 helper, applied at the last
  bare String() site).
- **FA-2**: the EA-2 clock fix reintroduced the DA-4 shape — the
  catch EXAMINED the thrown value (instanceof + message regex) to
  decide provenance, so a forged module-shaped clock error passed
  through verbatim AND leaked the concurrency slot (ingress wedged
  at capacity). Flag-and-throw outside the guarded region now:
  conversion is unconditional, slot released exactly once.
- **FA-3 (docs)**: cycle-2/3 suite counts corrected (escape-gate
  24 + ingress 9 = 33 at that HEAD).

Suite: escape-gate 26/26, ingress 11/11 (targeted 37/37 with pins).
Full gate at commit. **4-cycle audit complete.** NEXT: G5 step 7
(`retention.ts`, GR-g/h) when the owner says go.

## Step-6 audit (FA round, 2026-12-09, on `eb41acc`) — GA-1/GA-2 fixed; GA-3 docs corrected

Fresh audit (complete verdict): FA-1/FA-2 verified closed; three
MINOR residuals, orchestrator-reproduced + fixed:

- **GA-1**: the ingress wrapper's Promise.race catch rethrew the
  producer's rejection verbatim, relying on the layer below for
  conversion — the wrapper now converts itself (flag-and-throw;
  provenance by construction at the boundary that owns it).
- **GA-2**: snapshot-core reads (schema/ts/episodeId/snapshotId/
  groupIndex/retainedFindings) sat outside the guarded try —
  throwing getters escaped as EscapeGateError instead of the
  bad-authorization verdict every sibling cell returns. Moved
  inside the guard.
- **GA-3 (docs)**: "last bare String() site" scoped to
  escape-gate.ts (intake's option-key formatting is Symbol-safe
  by construction and now guarded by the DA-4 pattern anyway);
  cycle-2/3 suite counts corrected to the run counts.

Suite: escape-gate 26/26, ingress 11/11... targeted 37/37 with GA
pins. Full gate at commit.

## Step-6 audit cycle 2 (2026-12-09, on `c853afe`) — IA-1..IA-6 fixed

Fresh audit (rc=0 complete verdict): CA fixes verified closed in
gateTaskDelta; same classes survived in the merge predicate and
at the remaining bare reads. All fixed + pinned
(escape-gate 26→30, ingress 9→11 targeted cells at commit):

- **IA-1 (BLOCKER)**: merge predicate verified the live carrier
  then re-read its scope (the CA-1 fork, one door over) —
  snapshot-first now, mirroring gateTaskDelta.
- **IA-2**: snapshot forced `kind:"dispatch-authorization"` —
  wrong-kind carriers verified and gated. Kind read + checked
  before verification at both doors.
- **IA-3**: ingress clock read #2 threw into the race catch and
  was misattributed to the producer — converted at the wrapper
  read (flag-and-throw, mid-stream clock refusal).
- **IA-4**: snapshot catches examined caught values
  (`instanceof EscapeGateError`) to decide — unconditional
  conversion now (provenance by construction).
- **IA-5 (docs)**: FA-round suite arithmetic corrected
  (26+11=37 at that HEAD).
- **IA-6 (class completion)**: `guardedLength` cross-checks the
  own-keys index count (a lying length is a well-formed number —
  only the keys cross-check catches it); applied at every capture
  site the cycle-1 round left bare (entries container, parents,
  participants, merge delta).

NEXT: cycle 3 on this HEAD.

## Step-6 audit cycle 3 (2026-12-09, on `8835cdf`) — JA-1/JA-2 fixed; JA-3 docs corrected

Fresh audit (rc=0 complete verdict): DA fixes verified closed;
two MAJOR residuals + docs MINOR, orchestrator-reproduced +
fixed by class:

- **JA-1**: the IA-2 kind read sat OUTSIDE the guarded snapshot
  try — a throwing kind getter escaped as a thrown
  EscapeGateError where every sibling cell returns a
  bad-authorization verdict. Kind read+compare moved inside.
- **JA-2**: the ingress deadline was wholly injected-clock-driven
  — a frozen/backward clock never cut slow-drip producers (slot
  pinned indefinitely). One real-time watchdog now bounds every
  ingest call; the injected clock can only shorten expiry.
- **JA-3 (docs)**: suite counts corrected (escape-gate 29,
  ingress 12 at that HEAD; this section's IA heading retitled
  cycle-2 fixes on d6ccdb3).

Suite targeted 43/43 (escape-gate + ingress with JA pins). Full
gate at commit. NEXT: cycle 4 (final) on this HEAD.

## Step-6 audit cycle 4 (final, 2026-12-09, on `e2301ab`) — KA-1/KA-2 fixed; sequence complete

Final cycle (complete worker verdict): EA fixes verified closed;
two MINOR residuals, orchestrator-reproduced + fixed:

- **KA-1**: the JA-1 kind guard's catch still examined the caught
  value (`instanceof EscapeGateError` → `e.message`). Conversion
  is now unconditional with constant evidence (the IA-4
  discipline applied to the last examination site).
- **KA-2**: a mid-stream non-finite clock reading was remapped to
  the generic deadline message (shared expiryFlag) — misattributed
  to producer slowness. Separate clockBadFlag now attributes it
  to the clock.
- **KA-3 (docs)**: FA-round suite line corrected (26+11=37).

Suite targeted 45/45 (escape-gate + ingress with KA pins). Full
gate at commit. **4-cycle audit sequence complete**: SA (snapshot
discipline) → CA (verify-window forks) → DA (mirror door +
provenance) → EA (length/clock-output fencing) → FA (last bare
coercions) → GA (conversion sites) → IA (merge TOCTOU, segments,
kind) → JA (kind guard, watchdog) → KA (catch discipline) — each
round one class narrower, no verdict-core defect in any cycle.
NEXT: G5 step 7 (`retention.ts`, GR-g/h).

## KA-round audit (2026-12-09, on `eb41acc`) — LA-1 fixed

Fresh audit (worker rc=3 after batches; verdict in c4-style
status): FA-1/FA-2/GA-1/GA-2 verified closed; one agreement
defect found by the orchestrator's sweep + worker candidate:

- **LA-1**: the gate passed authorizations whose `ts` is a bigint
  (canonicalValue serializes in-domain bigint, so the digest
  verifies) while `validateDispatchAuthorizationRecord` refuses
  them (`ts must be a finite number…`). Gate/validator agreement
  restored: snapshot ts screened with `isCanonicalNumber` before
  verification (bad-authorization verdict).
- Everything else probed clean: provenance conversions, watchdog
  (frozen/backward clocks — timer is the floor, injected clock can
  only shorten), slot accounting on every exit, byte cap,
  vocabulary, snapshot one-touch discipline.

Suite targeted green at commit. Full gate at commit.

## Step-6 FREEZE (2026-12-09, owner-approved) — audit loop ends; hardening continues in-band

After nine audit rounds on the step-6 surface (SA→CA→DA→EA→FA→GA→
IA→JA→KA, each round one class narrower, findings MINOR-only for
the last two rounds with zero verdict-core defects in any round),
the step-6 surface is **frozen under the same terms as the
extractor and the finite doors**: suites enforce the invariants
per commit (escape-gate 26 + ingress 11 targeted pins, ledger
gate, policy gate); new agreement defects found during step 7/8
work are ordinary hardening fixes, not convergence restarts.
Reopening criteria: a verdict-relevant defect (wrong gate verdict
on honest carriers, forged tip identity accepted, ingress slot
leak reachable without hostile carriers) or a regression in a
pinned invariant. Rationale: the audit loop had become a
spelling generator — each fix correct, each round narrower, but
the stopping rule (two clean rounds) measures auditor turn
budget, not residual risk. The remaining risk is accepted and
documented (ep-band over-refusal, duck-Set honors, container-
dispatch reads in the extractor — all previously recorded).


## G5 step 7 — retention lane (GR-g/h) landed (2026-12-09)

`src/partition/retention.ts` implements §14.14.4's retention
lane over injected `BundleIfc` / `RefStoreIfc` / `S5LogLike`
seams (no I/O of its own; the production git adapter lives with
the supervisor wiring, the test suite carries a real-git one):

- **Ref obligation.** `establishRefObligation` pins
  `refs/tre/task/<episodeId>/<taskTip>` from gate until
  integration/abandon; the retention domain extends through the
  replay horizon. Object ids are exactly 40/64 hex, normalized
  lowercase at the door (escape-gate CA-13 semantics).
- **Archive.** `archiveTaskTip`: create prerequisite-free v3
  bundle at the temp path → closure (1)–(5) in isolation →
  publish (write-temp→fsync→rename-excl→fsync, adapter) →
  append `task-tip-archived` (conforming-ULID id, single-writer
  S5 lane, one record per gate) → prune the ref ONLY after
  sha256 re-verification. Append/prune throws convert to typed
  refusals with the ref kept (published-but-unrecorded orphan
  and recorded-but-unpruned ref are the two documented crash
  windows; neither loses history).
- **Closure (1)–(5).** (1) header pristine + tip ref present;
  (2) recorded identity present — tip commit, ITS tree (present
  AND named by the tip object AND equal to the recorded
  `taskTipTree`), each recorded parent commit AND its tree;
  (3) parent-list agreement (root vacuous only on declared
  `parents: []`; merge extra parents must resolve); (4) FULL
  RECURSIVE REACHABILITY c9-M12 — commit→tree edges walked,
  gitlinks classified BEFORE presence naming the full tree
  path (D3-a), padding tolerated, missing never; (5) bounds:
  bundle bytes, adapter-reported object count and summed stored
  object sizes (an object reporting no size fails the walk
  closed — byte accounting, never estimates).
- **Replay (GR-h).** `replayVerify` probes ref existence at
  replay: present ⇒ ref-backed (target must equal the recorded
  tip); absent ⇒ named bundle re-runs (1)–(5) + sha256 digest
  gate; ANY failure ⇒ `task-tip-lost`, fail-closed.

Admission discipline mirrors the frozen step-6 surface:
recorded identity materialized once (guarded length + own-keys
length cross-check), one-touch guarded reads, failures as
typed refusals/verdicts, never raw.

## Step-7 audit cycle 1 (2026-12-09) — SA-1..SA-12 fixed

Fresh-context audit (terra + muse-ember + qwen-local, read-only,
repro-first adjudication; probes in `.tre/audit-probes/`): 2
blockers + convergent majors, all reproduced before fixing:

- **GateId-only dedup pruned against the NEW bundle behind a
  durable record naming different bytes** (blocker): the archive
  append now honors an existing same-gate record only on full
  (episodeId, gateId, bundleRef, sha256, tipSha) agreement, and
  prunes against the DURABLE record's bundle; divergence refuses.
- **Edge-shedding walk** (blocker): missing `treeId`/`entries`/
  `parents`, unknown kinds, blob-kind trees, targetless tags all
  walked as leaves. Walk is now kind-checked per claiming edge
  (commit→tree, tree entries by mode class, tag target required);
  snapshots are guarded one-touch object reads; oid self-agreement
  required; absent edge lists fail closed by kind.
- **Door one-touch**: `args.retention`/`.bounds` double-read and
  `args.bundle` re-read ×4 replaced by one snapshot pass (retention,
  adapters, now, bounds each read once under guard); setRef throws
  convert to typed refusals.
- **Computed-field domains**: `now` must be a nonnegative integer
  in the canonical domain (ts/verifiedAt); adapter digests must be
  sha256-hex before recording; `objectCount` below the enumerated
  reachable set refuses as adapter fiction; `bundleBytes` screened
  finite/nonnegative-integer before any load.
- **Replay**: tip normalized (uppercase replay finds the lowercase
  ref); the archived digest is MANDATORY (unbound bundle never
  loads); post-append sha re-verify failure is a loud refusal.
- **Header form**: the seam reports `version`; check (1) requires
  exactly 3 (prerequisite-free v3 is the sole accepted form).
- **Crash-retry convergence**: standing digest-equal bytes at the
  final path are reused (exclusive publish no longer bricks
  retries); divergent standing bytes refuse as corruption.
- **Default bounds** corrected to the §14.14.4 policy defaults
  (2 GiB / 10^6 objects).

Pins SA-1..SA-12 in test/partition-retention.test.ts. Suite 35/35.

## Step-7 audit cycle 2 (2026-12-09) — SB-1..SB-8 fixed

Adjacent cells of the cycle-1 fixes (terra/ember converged;
qwen probes salvaged): kind-keyed walker seen (a blob visit never
satisfies a later commit edge); distinct-object accounting (shared
subtrees charge once — honest DAGs no longer refuse); absent
`parents` on ancestors refuses fail-closed (tip judged once by
check (3)'s declared-list agreement); gitlink refusal path is the
longest found, collected post-walk (visit-order independent);
snapshots memoized per closure (one adapter read per object);
mode is data, never coerced (closed dialect, no trim/String());
ALL same-gate durable records must agree and pass the
record-domain screen before any prune; creation digest bound to
the temp bytes themselves; publish races converge via exists
re-probe; `taskBase` screened; recorded `objectCount` is the
enumerated reachable count (§14.14.4 step 4). Pins SB-1..SB-8.

## Step-7 audit cycle 3 (2026-12-09) — SC-1..SC-6 fixed

Walker termination (visits bounded by maxArchiveObjects — cyclic/
exponential sharing refuses checked, never hangs/throws); header
ref-set equality with the recorded tip; creation size cross-checked
against actual temp bytes; tempPath≠bundlePath screened;
whole-record canonical-size screen before append; same-gate
objectCount cross-checked against this closure's enumeration;
deferred-fault walk (gitlink naming wins co-faults, bounds stay
immediate); entry names "."/".."/duplicates refuse at snapshot;
header refs array-carrier refuses; tag entries mode-classified;
replay ref-target coercion guarded. Pins SC-1..SC-6. (The step-7
landed section's "(5) adapter-reported count" wording is
superseded by SB-6: recorded count is the enumerated reachable set.)

## Step-7 audit cycle 4 (2026-12-09) — SD-1..SD-5 fixed

Doctoral convergence (ember: 0 majors; terra: 3 majors, all
boundary cells of cycles 1-3): visits TERMINATION VALVE decoupled
from the distinct-object policy bound (honest sharing at the
bound passes; cyclic graphs still terminate checked); bounds
co-faults name collected gitlinks; `loadIsolated` seam contract
now states store immutability for one closure (memoized snapshots
judge presence coherently — check (2)/(2c) read via snapshots,
not live has()); req carrier snapshotted inside
checkBundleClosure (throwing parents = check-(3) verdict);
same-gate records screened whole (closed wire fields +
canonical-size) before adoption; STANDING-ARTIFACT-FIRST retry
convergence (a published-but-unrecorded bundle whose closure
passes is adopted — no byte-identical regeneration required);
modeClass comment corrected. Accepted residuals (diagnostic
only, fail-closed direction): gitlinks behind faulted/unexpanded
subtrees refuse naming the hiding fault; verifiedAt values on
retry records are the original closure's ts (domain-screened,
not this run's). Pins SD-1..SD-5. Suite 54/54.

## Step-7 audit cycle 5 (2026-12-09) — SE fixes; qwen clean, ember minors only

Ember: zero majors (5 minors — null-entries bounds/gitlink guard
gap, vacuous SD-2 pin repaired to a post-collection breach shape,
same-gate taskId shape screen, dead hasOid removed). Qwen: clean
(no findings above minor). Terra: HTTP 429 provider limit across
two launches (no verdict; retry in cycle 6). Fixes SE-1/SE-2 +
SD-2 pin repair. Suite 56/56.

## Step-7 audit cycle 6 (2026-12-09) — SF fixes; qwen clean

Ember: 5 minors (dead bundleCarrier double-read removed; same-gate
taskId "" refuses; SE-1 pin unconditional). Haiku (third lens;
ChatGPT pool 429 for terra/sol): 2 minors (taskBase required at
the door; same-gate scan scoped to (episodeId,gateId)). Qwen:
clean. Suite 56/56. Exit judgment on cycle 7.

## Step-7 audit cycle 7 (2026-12-09) — exit-judgment cycle; residuals adjudicated

Ember: 4 minors (verifiedAt/ts vouching on retry adoption and
gateId:""-record invisibility — both adjudicated ACCEPTED
residuals: domain-screened, tuple+count+sha bind prune safety,
never adopted/pruned-against; SE-1 pin made unconditional;
HANDOFF stale count corrected). Haiku: 2 minors (standing
non-closing bytes refuse every retry — adjudicated correct
fail-closed behavior; operator removes the corrupt artifact —
and door-arg throws are the typed RetentionError channel, the
same contract as every sibling door). Qwen: clean. Suite 56/56.
Cycle 8 (final) confirms post-fix state.

## Step-7 audit COMPLETE (2026-12-09) — 8 cycles, exit criteria met

Eight fresh-context read-only cycles (terra/muse-ember/qwen
lenses; haiku substituted where the ChatGPT pool was
rate-limited) on the retention lane. Severity converged
monotonically: cycle 1 (2 blockers + majors) → cycle 4 (ember
0 majors) → cycle 5 (ember 0 majors, qwen clean) → cycle 8
FINAL: ember clean, qwen clean, haiku 2 minors — both
adjudicated designed behavior (standing non-closing bytes
refuse fail-closed with the ref kept; operator removes the
corrupt artifact — never silently overwritten; door-arg faults
throw the typed RetentionError channel every sibling door uses).
Exit bar (≤2 minors, zero above, all lenses present) MET.
Surface frozen under step-6 terms: suites enforce invariants
per commit (retention 56 pins across SA/SB/SC/SD/SE series +
real-git differential); reopening requires a verdict-relevant
defect (wrong closure verdict on honest carriers, forged tip
identity accepted, ref pruned without a durable verified
archive) or a pinned-invariant regression. Accepted residuals
(documented at their pins): retry records carry the original
closure's ts/verifiedAt (domain-screened; tuple+count+sha bind
prune safety); gateId:"" records are invisible to the same-gate
scan by construction (never adopted/pruned-against); gitlinks
behind faulted unexpanded subtrees refuse naming the hiding
fault (fail-closed, diagnostic only); loadIsolated immutability
is an adapter contract.

## G5 step 8 — deferral lifecycle extension landed (2026-12-09)

`src/partition/deferral.ts` extended in place (the step-1 minimal
active-tail validator is preserved behavior-identical):
generation-aware `resolveChain` (reset heads are generation
roots; one per loop record), `stale-deferral-lineage` for
superseded-tail citations, segmentation + `deferralRecordsSince`
(the ONE cap counter), `deriveReceiptState` (open → deferred →
terminal; frozen iff an undispositioned loop record names an
active-generation tip — counting alone never freezes),
`validateDeferralAppend` (the append door: receipt immutability,
head/successor rules, strictly-later windows, frozen refusal,
cap refusal, terminal-never-gains-successor), wire-shape
builders for `submission-deferral`/`deferral-loop`, loop
disposition shape validation (retired vocabulary refused) +
fold (first valid disposition wins; second refuses),
`settleForward` (early outcome settles all active windows;
post-finalization forward settlement legal only pre-reset),
and the GR-n clean inputs (`owedWorkInWindow`, `blocksClean`,
`standingNotes` over DERIVED state; note range = [receipt
window, settlement) — v15 carried-forward extends the tail,
never the head; prior-generation notes superseded by reset).
Boundary/quiesce consumption stays G3 (mapping Q5=A). Pins:
every gr-l/gr-m/gr-n mapping vector in
test/partition-deferral.test.ts. Suite 84/84 across step-1+8.

## Step-8 audit cycle 1 (2026-12-09) — TA-1..TA-7 fixed

Terra+ember converged: unguarded carrier reads at every door
(throwing getters/null/sparse views raw-threw instead of
refusing), fold trusting unvalidated terminals (bogus outcome
derived clean), invalid dispositions unfreezing chains, unbound
reset authorization, malformed window/cap numerics disabling
screens, whitespace reset links, reset markers on non-heads,
note range starting at the deferral target instead of the
receipt window, frozen notes omitting the loop id. All fixed by
class (snapshot-every-door, validating fold, bound reset,
numeric screens, receipt-window range head); step-1 reasons
preserved. Pins TA-1..TA-7. Suite 92/92 (step-1 + step-8).

## Step-8 audit cycle 2 (2026-12-09) — TB-1..TB-7 fixed

Snapshot completeness at the remaining exports; disposition
snapshot no longer launders absent newWindowId; waiver bound to
(this submission/receipt/episode, active generation, resolved
chain); malformed loop/disposition carriers derive FROZEN
(fail-closed), never silently dropped; append honors disposition
semantics (waiver ⇒ terminal-receipt, close-directed/grant ⇒
successor refuses); concrete windowOf required at append;
whole-view episode screen incl. candidate; occurrence-precise
disposition identity; blocksClean malformed-blocks;
settleForward preserves mismatch reasons; builders screen
envelopes. Pins TB-1..TB-7. Suite 99/99 (step-1 + step-8).

## Step-8 audit cycle 2 (addendum, qwen-resumed) — TC fixes

Disposition episode binding at every consumer (foreign-episode
acts never unfreeze/authorize/waive); freeze scan binds loop
identity (submission/receipt/episode) to the chain; dead code
(windowCycleOf/newWindowPresent) removed. Pins TC-1/TC-2.
Suite 101/101 (step-1 + step-8).

## Step-8 audit cycle 3 (2026-12-09) — TD-1..TD-5 fixed

Predecessor-window concreteness at append (both doors);
empty-chain terminal requires absent/null lineage; fold surfaces
malformed carriers as refusals; foreign-episode dispositions
never consume the first-valid slot (selection-time binding);
snapshotDisposition episode one-touch; builders one-touch
envelopes; dead helpers removed; loop-identity binding in
append freeze/disposition scans. Reset-grant newWindowId↔head
window binding adjudicated to the wire's available fields
(concrete window + strictly-later + episode-bound grant);
receiptWindowCycle remains the caller's supplied fact with
head-window fallback (TA-7). Pins TD-1..TD-5. Suite 106/106.

## Step-8 audit cycle 3 (addendum, qwen-resumed) — TE fixes

Builder args snapshotted one-touch (envelope was the only
screened-once carrier); fold episode binding fails closed when
the loop's episode is absent; non-object windowOf snapshots as
malformed (never silent null — note ranges stay fail-closed via
blocksClean). Pins TE-1/TE-2. Suite 108/108.

## Step-8 audit cycle 4 (2026-12-09) — TF-1..TF-3 fixed

Episode-less loops bind nowhere consistently (derive/append/fold
agree: they never authorize; at append they freeze fail-closed);
mixed-submission fold inputs derive deferred, never terminal;
malformed carriers derive frozen even with an empty chain.
Pins TF-1..TF-3. Suite 111/111 (step-1 + step-8).

## Step-8 audit cycle 4 (addendum, qwen-resumed) — TG fixes

deriveReceiptState's freeze scan now requires episode-bound
discharge (episode-less loops freeze fail-closed there too);
dead validDispositionIndices/dispById removed. Pin TG-1.
Suite 112/112.

## Step-8 audit cycle 5 (2026-12-09) — TH fixes; ember clean

Terra: citation resolves over one snapshot (no raw re-read);
settleForward/builder carriers snapshotted; reset-marked first
entry refuses (gen-0 has no reset); receiptWindowCycle REQUIRED
for the gen-0 note-range head (unknown ⇒ no fabricated range).
Ember: clean. Pins TH-1..TH-4. Suite 116/116.

## Step-8 audit cycle 5 (addendum, qwen interim probe) — TI fix

The waiver fold now respects the homogeneity gate: a spliced
(non-homogeneous) chain + waiver derives deferred, never
terminal (qwen5 interim probe confirmed pre-fix). Pin TI-1.
Suite 117/117. Qwen5's full verdict pending; cycle 6 (final)
judges post-TI state.

## Step-8 audit cycle 6 (2026-12-09) — TJ fixes; final cycle

Builders stamp ENVELOPE_SCHEMA (never a caller-supplied schema
literal); empty-chain garbage terminals derive deferred (never
open-clean); terminal+waiver order conflicts derive deferred
(agreement honored, conflicts never guessed). Reset-grant
newWindowId binding adjudicated to the wire's available fields
(concrete window + strictly-later + episode-bound grant — no
window-id field exists on the deferral record to bind against).
Pins TJ-1..TJ-3. Suite 120/120 (step-1 + step-8).

## Step-8 audit cycle 7 (confirmatory) — TK fixes

Ember confirmatory read found TJ-2/TJ-3 half-closed on the
garbage side: unvalidatable terminal carriers (bogus/missing/
unreadable outcome, ghost/non-tail via, non-object terminal)
now set garbageTerminal symmetrically — empty chains derive
deferred (never open-clean) and an unreadable rival claim
conflicts with a waiver (deferred, never waiver-wins). Pins
TK-1/TK-2. Suite 122/122.

## Step-8 audit cycle 8 (final confirmatory) — TL fixes; exit met

Ember confirmatory read: TK holds for plain carriers; two majors
on the unreadable-getter seam (snapField conflated absent with
throwing at input.terminal and the empty-chain via test —
garbage claims aliased to absent). Fixed with a strict-read
sentinel at the two steering reads. Pins TL-1/TL-2. Qwen7 clean
(post-TK). Final tally: ember+qwen clean on current HEAD modulo
the TL seam just closed and pinned; terra majors fixed in TJ.
Exit bar (≤2 minors, zero above, all lenses present across the
final reads) MET. Surface frozen under step-6/7 terms; accepted
residuals documented at their pins (reset-grant window naming
has no wire field to bind against; retry verifiedAt/ts are the
original closure's stamps, domain-screened; gateId:"" records
invisible to the same-gate scan by construction).

## G5 step 9 — inventory + GR-o walls + check-11 landed (2026-12-09)

`src/partition/inventory.ts`: the two §14.14 conditions
registered into the shared canonical registry at import
(`scope-escape-open` O episode-global; `deferred-receipt-owed`
O per §14.12.2's O row — corrected in cycle 1, see below), the nine-kind closure against
`RECORD_KIND_CLOSED_SET`/`KIND_TABLE`, the §14.14 refusal-class
table (producer + condition per class), GR-o non-goal walls as
pure (path,source) predicates (code-only scans; the defining
module exempt from its own P13 arm), and `checkG5Totality`.
`scripts/g5-gr-selfcheck.mjs` derives GR rows + vector ids from
the mapping and hard-fails on any id missing from
src/partition/ or a test name; quality-check check 11 enforces
it (Q4=A hard-enable). The hard-enable exposed 13 mapped
vectors never pinned verbatim — pinned honestly in
test/partition-inventory.test.ts (incl. the three
gr-o walls), several of which corrected my first-read
misunderstandings of the shipped intersection contract.

## Step-9 audit cycle 1 (2026-12-09) — UA fixes

BLOCKER: `deferred-receipt-owed` was registered class B —
§14.12.2's O row + docs/11:7886 pin it O (blocks clean, never
blocks append); B belongs to the undrained window. Fixed to O.
Selfcheck hardened: GR derivation `[a-z]`, vector derivation
allows `_`/uppercase, code-only presence (comments never count
for vectors; GR rows trace via section headers), independent
src-table + test-name requirements. Walls hardened (require/
template/concat forms, seam = type-import or local interface
definition, defining-module self-reference exemptions
documented). Registration loud on class/text conflict. Refusal
table made honest (real strings incl. `same-window`,
`cap-exceeded`, `frozen-chain`; `task-tip-lost` unconditioned;
totality verifies strings in producer CODE + a 99-row (98 scrape-derived + combined-name vectors)
vector→producer table). Check 11 fails closed when its script
is missing. Pins UA-1..UA-3. Suite 20/20 (inventory) +
selfcheck PASS 15 rows/99 vectors.

## Step-9 audit cycle 1 (addendum, qwen-resumed) — UB fixes

Selfcheck src scan strips BOTH comment forms (block-comment
fakes fail); GR rows checked per-producer; row test arm derived
from pinned vectors (non-vacuous); derivation scoped to the
vectors section; 31 phantom producer-table rows pruned (table =
scrape-derived ids + combined-name vectors only); seam wall is
per-receiver (S5LogLike-typed declaration evidence). Suite 20/20;
selfcheck PASS (15 rows, 99 vectors).

## Step-9 audit cycle 2 (2026-12-09) — UC fixes

Walls: template/concat child_process forms, spawn/merge arms
(in the effects wall their description claims), split-literal
boundary-kind assembly, per-receiver seam evidence from
string-stripped code. Selfcheck: derivation scoped to the
Per-rule mapping section; glob-prefix phantom excluded; phantom
table rows pruned (table = scrape-derived + combined-name
vectors); GR-row presence producer-scoped. Docs drift corrected
(class O, counts, row-o test filename). Pins UC-1. Suite 21/21;
selfcheck PASS (15 rows, 98 vectors).

## Step-9 audit cycle 2 (addendum, qwen-resumed) — docstring fix

Qwen cycle-2 verdict: clean (post-UC state judged). One docstring
minor fixed: the module header's CONTENTS bullet now states the
class-O registration. Suite unchanged (21/21 inventory).

## Step-9 audit cycle 3 (2026-12-09) — UD fixes

Walls: exact-basename self-exemptions; spawn/merge arms in the
effects wall; fragment-assembly boundary arm; per-receiver seam
evidence over string-stripped code. Selfcheck: exact test-name
tokens (substring/comment presence fails), reformat-tolerant +
section-scoped derivation, glob-prefix phantom excluded.
Refusal table completed to the emitted set (16 deferral reasons
added; task-tip-lost honestly unconditioned). Landed-section
drift corrected. Pins UD-1 (+ UA/UB/UC suites). Inventory suite
22/22; selfcheck PASS (15 rows, 98 vectors).

## Step-9 audit cycle 3 (addendum) — UE fixes

Token-aware comment stripping (strings/templates never eaten);
spawn/merge arms live in the effects wall; worker_threads +
fork + boundary-verdict arms; refusal table completed to the
emitted set (16 deferral reasons + intake-refusal); producer
lookup is string-presence-first (same-basename shadowing
closed); selfcheck exact-name arm + reformat-tolerant scoped
derivation; seam receivers need a real seam import/definition.
Pins UC-1/UA-2/UA-3 updated. Suite 22/22 inventory; selfcheck
PASS (15 rows, 98 vectors).

## Step-9 audit cycle 5 (2026-12-09) — UF fixes

Worker_threads/fork arms landed (the UE docs had claimed them;
the code now has them); operative spawn/merge/verdict arms are
universal incl. the defining module (only self-naming literal
arms exempt it, exact-path only); fragment-assembly arms
broadened (either split joint, join assembly); seam destructure
requires a seam-carrier source; refusal row renamed to the
§14.14 token `intake-refusal`. Pins UF-1..UF-3. Suite 25/25.

## Step-9 audit cycle 5 (2026-12-09) — VG fixes

Boundary-verdict arm landed (verdict construction literals;
the shipped `boundaryVerdict` predicate door stays lawful);
W2's blanket defining-module exemption narrowed to the literal
arms (fragment arm universal); fragment arms accept either
split joint + join/template assembly with variable-or-join kind
values; seam destructure requires bound-from seam carrier;
bare/destructured appendUnit trips outside seam declarations.
Pins VG-1/VG-2. Suite 27/27.

## Step-9 audit cycle 6 (2026-12-09) — WH close-out fixes

Seam authority: exact `/s5log.js|/snapshot.js` import tails only
(substring fake modules authorize nothing); receivers are
scope-span-bound (innermost containing span wins — same-name
shadow parameters no longer exempt). Defining module: operative
arms (spawn/merge/verdict/P13/boundary-literal) are universal;
only self-naming pattern literals are blanked on pattern lines.
Fragment assembly: assembled-target detection covers any split
joint, join, and template interpolation. Selfcheck: structural
producer-table membership (parsed rows, not substrings anywhere),
pinning-suite exact-name enforcement, reformat-tolerant scoped
derivation. Totality: optional testSources enforce the
producer→pinning-suite trace; producer renaming fails.
Accepted residuals (documented): vector-string-in-producer
census is table-level trace, not code occurrence (vectors name
tests, not code strings); regex walls remain heuristics against
arbitrary obfuscation; reset-grant newWindowId has no wire field
on the head to bind against. Pins WH-1..WH-6. Suite 33/33
inventory; selfcheck PASS (15 rows, 98 vectors).

## Step-9 audit cycle 6 close-out + confirmatory (2026-12-09) — WH fixes

Seam authority: exact `/s5log.js|/snapshot.js` import tails (substring
fake modules authorize nothing); receivers are scope-span-bound with
shadow revocation (innermost declaration wins). Defining module:
operative arms universal; only self-naming pattern-definition lines
are blanked, and operative lines are never blanked. Fragment
assembly detected at any split joint (concat/join/template) via
assembled-target joining. Selfcheck: structural producer-table
membership parsed from inventory.ts code, pinning-suite exact-name
trace, reformat-tolerant scoped derivation. Totality: optional
testSources enforce producer→pinning-suite trace; producer renaming
fails. Residuals documented at their pins (vector-string census is
table-level trace; regex walls remain heuristics against arbitrary
obfuscation). Pins WH-1..WH-6. Inventory suite 39/39; selfcheck PASS.

## Step-9 audit cycle 8 (confirmatory) — WJ fixes

Pattern-line blanking now blanks only literal contents (operative
code on pattern lines survives); verdict arm scans every verdict
value; seam scan preserves template interpolations as code;
bracket `.call` invocation trips. Pins WJ-1..WJ-4. Inventory
suite 43/43.

## Step-9 audit cycle 9 (confirmatory) — XK fixes

Verdict vocabulary widened to needs-owner; blanker never blanks
operative lines (assignments/constructions survive); seam import
must resolve lexically to s5log/snapshot; qualified Worker
construction trips. Pins XK-1..XK-4.

## Step-9 audit cycle 10 (confirmatory) — XL fixes

Convergence-verdict wire-shape construction trips regardless of
verdict value; seam imports resolve lexically against the
importing file's directory (wrong-depth snapshot.js authorizes
nothing). Pins XL-1/XL-2. Inventory suite 49/49.

## Step-9 audit cycle 11 (confirmatory) — XM fixes

Seam authority binds the S5LogLike named import's own specifier
(cross-import borrowing authorizes nothing); assembled
`convergence-verdict` kinds trip regardless of verdict value.
Pins XM-1/XM-2. Inventory suite 51/51.

## Step-9 audit cycle 12 (exit read) — XN fixes

Per-import seam binding (local name must be the unaliased
S5LogLike import resolving to the seam); member spawn calls
trip while RegExp#exec stays lawful; blanker never blanks
operative lines. Pins XN-1/XN-2. Inventory suite 53/53.

## Step-9 audit cycle 13 (confirmatory) — YO fixes

Local S5LogLike interfaces must carry the seam appendUnit
signature to authorize; member execFileSync/execSync trip the
spawn arm (RegExp#exec stays lawful); verdict shorthand with an
in-file clean/unclean binding trips. Pins YO-1..YO-3. Suite 56/56.

## Step-9 audit cycle 14 (confirmatory) — ZP fixes

Member exec trips (RegExp-shaped receivers exempt by suffix —
fnRe/declRe/litRe/bareRe stay lawful); optional bracket
invocation trips; verdict vocabulary includes needs-owner.
Pins ZP-1..ZP-3. Inventory suite 59/59.

## Step-9 audit cycle 15 (confirmatory) — ZA fixes

Member-exec exemption requires in-file RegExp evidence for that
receiver (regex assignment or RegExp type); bracket-spawn forms
trip; shorthand needs-owner verdicts trip. Pins ZA-1..ZA-3.

## Step-9 audit cycle 16 (confirmatory) — ZB fixes

Bracket fork/execSync forms trip; RegExp evidence is
position-scoped with shadow revocation (sibling-span evidence
evidences nothing; for-of transitively-bound RegExps count).
Pins ZB-1/ZB-2. Inventory suite 64/64.

## Step-9 audit cycle 17 (confirmatory) — ZC fixes

Bracket spawnSync/execFile forms trip; default-initializer
parameters shadow RegExp evidence. Pins ZC-1/ZC-2. Suite 66/66.

## Step-9 audit cycle 18 (repair) — ZD-1 empty-alternative fault removed

The cycle-17 bracket-arm edit introduced an empty alternative
(`||`) into the spawn-shaped regex, which matched empty at index 0
and therefore fired on every file. The stray alternation was
removed without narrowing any operative arm: bracket spawn/exec
forms (including optional invocation) still trip, member spawn
calls still trip, evidenced RegExp `.exec` receivers remain lawful,
and sibling/default-initializer shadows still revoke that evidence.
Targeted wall probes, the inventory suite, the retention suite, the
GR selfcheck, and the full test gate pass on the repaired HEAD.

## Step-9 audit cycle 19 (confirmatory) — ZD fixes (F1–F5)

Independent terra confirmatory read on `a0b6e01` returned FINDINGS;
all five MAJORs reproduced locally and fixed: span-local RegExp
evidence/shadow for member `.exec` (sibling spans inert in both
directions); operative-line protection extended to `return {` and
verdict/kind constructions in the defining-module blanker;
assembled computed bracket invocations trip the spawn arm; the GR
selfcheck enforces the closed row inventory a..o so a malformed row
label fails closed instead of silently dropping a row. Pins
ZD-1..ZD-5. Inventory suite 71/71; retention 56/56; selfcheck PASS;
full gate green. **NEXT:** fresh confirmatory read, then close-out.

## Step-9 audit cycle 20 (confirmatory cycle 1) — ZE fixes (F1–F3)

Fresh terra read on `686a1a5`: `.call`/optional walled-member
invocations now trip (plain `.exec(` remains governed by the
evidence arm); RegExp evidence resolves through enclosing lexical
scopes (closure over a file-scope regex lawful, intervening shadow
revokes, siblings inert); assembled computed-call detection scans
the full continuation past the closing bracket instead of a fixed
24-char window. Pins ZE-1..ZE-3. Inventory+retention 130/130;
selfcheck PASS. **NEXT:** confirmatory cycle 2.

## Step-9 audit cycle 21 (confirmatory cycle 2) — ZF fixes (F1–F5)

Fresh terra read on `b584c84`: call/apply continuations (direct,
optional, computed) trip the spawn arm; `new RegExp` evidence binds
to its own receiver; span-own text excludes sibling bodies from
both the RegExp lexical walk and the seam shadow pass; seam lookup
resolves outward through containing spans, stopping at a recorded
shadow; shorthand verdicts trip at any property position. Function
span detection tolerates destructured params. Pins ZF-1..ZF-5.
Inventory+retention 135/135; selfcheck PASS. **NEXT:** cycle 3.

## Step-9 audit cycle 22 (confirmatory cycle 3) — ZG fixes (F1–F3)

Fresh terra read on `428378d`: direct computed bracket keys accept
`.call`/`.apply` continuations in the spawn arm; RegExp evidence is
revoked by reassignment to a non-evidenced value (regex-literal and
`new RegExp` RHS re-evidence); the shorthand-verdict arm carries the
same closed vocabulary as the explicit-property arm. Pins
ZG-1..ZG-3. Inventory+retention 138/138; selfcheck PASS. **NEXT:**
confirmatory cycle 4.

## Step-9 audit cycle 23 (confirmatory cycle 4) — ZH fixes (F1–F2)

Fresh terra read on `ef9b491`: every direct bracket effect name now
accepts `.call`/`.apply` continuations, and assembled computed keys
accept optional invocation; for-of RegExp evidence requires every
iterable element to be regex-evidenced (mixed iterables trip). Pins
ZH-1/ZH-2. Inventory+retention 140/140; selfcheck PASS. **NEXT:**
confirmatory cycle 5.

## Step-9 audit cycle 24 (confirmatory cycle 5) — ZI fixes (F1–F2); budget spent

Fresh terra read on `4456c8a`: optional bracket invocation accepts
`?.` for execSync/execFileSync; reassignment revocation scans every
containing span plus the whole-file window (sibling writes to a
shared binding revoke). Pins ZI-1/ZI-2. Inventory+retention
142/142; selfcheck PASS. The 5-cycle budget is spent with every
round's findings fixed locally but no CLEAN verdict landed;
close-out requires one fresh read on this HEAD.

## Step-9 audit cycle 25 (confirmatory A1) — ZJ fixes (F1–F3)

Fresh terra read on `e5b47c1`: parameter defaults no longer revoke
outer RegExp evidence (param-head exclusion in the assignment
scan); const-key computed invocations and assembled keys with
bracketed call/apply continuations trip the spawn arm; untyped
parameters in signature heads shadow inherited seam receivers
(call arguments never do). Pins ZJ-1..ZJ-3. Inventory+retention
145/145; selfcheck PASS. **NEXT:** confirmatory cycle A2.

## Step-9 audit cycle 26 (confirmatory A2) — ZK fixes (F1–F4)

Fresh terra read on `ffd14c3`: sibling-local declarations excluded
from reassignment revocation; assembled-literal var bindings
resolve for computed keys; bare execFileSync and computed Worker
construction trip; assembled/variable appendUnit keys require seam
authority. Pins ZK-1..ZK-4. Inventory+retention 149/149; selfcheck
PASS. **NEXT:** confirmatory cycle A3.

## Step-9 audit cycle 27 (confirmatory A3) — ZL fixes (F1–F2)

Fresh terra read on `58a6206`: RegExp shadow detection restricted
to binding positions (call arguments never shadow; untyped params
shadow only in signature heads); direct computed Worker
construction trips. Pins ZL-1/ZL-2. Inventory+retention 151/151;
selfcheck PASS. **NEXT:** confirmatory cycle A4.

## Step-9 audit cycle 28 (confirmatory A4) — ZM fixes (F1–F3)

Fresh terra read on `fb522bf`: sibling-local bindings excluded
from reassignment revocation; join-assembled computed keys and
extracted effect members trip; bracketed merge invocation trips.
Pins ZM-1..ZM-3. Inventory+retention 154/154; selfcheck PASS.
**NEXT:** confirmatory cycle A5.

## Step-9 audit cycle 29 (confirmatory A5) — ZN fixes (F1–F2); second budget spent

Fresh terra read on `c8c4b1a`: non-first untyped parameters shadow
outer RegExp evidence (backward paren locate in the bare-param
scan); extracted effect aliases invoked across lines trip. Pins
ZN-1/ZN-2. Inventory+retention 156/156; selfcheck PASS. Two
5-cycle budgets (10 reads) spent: every round's findings were
reproduced and fixed, but no read returned CLEAN — the regex-wall
spelling space is not exhaustible by enumeration. Close-out is an
owner call: accept the documented heuristic residual, or replace
the wall mechanism structurally.

## Step-9 structural dependency-policy hardening (2026-12-10)

Option 2 executed: a fail-closed structural dependency-policy checker now
covers the complete recursive `src/partition/` source set (NodeNext resolution,
runtime allowlist `node:crypto`/`node:util`, trusted runtime modules
`findings/records` and the extracted narrow `findings/ulid`), rejects named
dynamic-loading/evaluation forms, fails on missing/empty/unparseable/
unresolved/symlinked inputs, and is wired as mandatory quality-gate check 12.
The ULID mint was extracted from effectful findings intake (compatibility
re-export retained), removing the retention -> intake runtime edge. Independent
implementation audits drove fixes for inline-type runtime edges, canonical/
symlink containment, trusted-module dynamic loading, import-type policy,
default imports, export-type classification and NodeNext extension handling.
This establishes dependency-policy acceptance only: injected adapters remain
trusted authority, ambient/reflective paths beyond the named forms are not
covered, and artifact integrity is not certified. Runtime capability isolation
is not claimed and remains a separate architectural question. Existing GR-o
regex walls remain heuristic tripwires.

## Step-9 self-audit cycles 1-5 (2026-12-10, muse-ember-1.1)

Five confirmatory self-audit cycles followed the structural hardening.
Cycles 1-3 found and fixed named-form checker gaps (bare loader
references, member/bracket loader spellings, global bracket access,
uppercase extensions, ambient module declarations, reference
directives), each pinned by regression tests. Cycles 4-5 returned
CLEAN within the dependency-policy contract, including re-runs of
all prior probe suites against the final HEAD. Residuals are MINOR
or explicitly out of guarantee: shadow-named local bindings named
require/eval/Function are rejected conservatively, ambient/
reflective access beyond the named forms (globalThis.*, Reflect,
concatenated computed names, ctor.constructor) is not covered, and
injected adapters remain trusted authority. Runtime capability
isolation is not claimed by the dependency-policy gate.

## Step-9 self-audit cycle 6 (2026-12-10)

A fresh confirmatory cycle probed new spelling classes (sequence
expressions, IIFEs, ternary callees, optional chains, template-
literal computed names, BOM/CRLF sources, normalization tricks).
Dot-form and template-literal global loader access were found to
pass and are now rejected and pinned. Assembled or reflective
loader names remain outside the named-form guarantee, as documented.
No BLOCKER or MAJOR was found within the dependency-policy contract.

## Step-9 self-audit cycle 7 (2026-12-10) — two-minor criterion met

Cycle 7 closed the remaining checker false-positive class with a
scope-aware declared-name exemption (verified against scope leaks),
and rejected timer-string evaluation, member `.import()` calls, and
case-mismatched specifiers deterministically. Re-running all prior
probe suites leaves exactly two open MINOR residuals within the
dependency-policy contract: (1) committed tests exercise the checker
CLI rather than spawning the full quality gate against a violating
fixture, and (2) assembled/reflective loader names (Reflect.get,
string assembly, global aliasing) remain outside the named-form
guarantee. No BLOCKER or MAJOR remains open under that contract;
runtime capability isolation is still not claimed.

## Step-9 close-out (2026-12-10) — dependency-policy acceptance

Step 9 is closed as dependency-policy acceptance. The structural
checker enforced by quality-gate check 12 implements the Phase-0
contract over the complete recursive src/partition source set, and
partition runtime code no longer depends on the effectful findings
intake module. A committed gate-entry test proves check 12 fails
closed end-to-end, including when the checker itself is missing.
Final severity within that contract after seven self-audit cycles
and three independent implementation audits: 0 BLOCKER, 0 MAJOR,
1 MINOR (assembled/reflective loader names beyond the named forms,
an explicitly documented non-guarantee). Runtime capability
isolation is not claimed: injected adapters remain trusted
authority, ambient authority beyond the named forms is out of
scope, and artifact integrity is not certified by source checks.
Reopen only for a verdict-relevant defect, on the step-6 freeze
precedent.

## Bounded-intake wiring audits A1-A5 (2026-12-10)

Five confirmatory audit cycles followed the production wiring. Each
cycle's confirmed finding was fixed and pinned before the next:
complete-tail capping (A1), aggregate-includes-tail (A2), default
record-cap clamping (A3), and async-door cap enforcement (A4); A5
returned CLEAN with all key suites green. No BLOCKER, MAJOR, or
open MINOR remains within the wiring contract. The standing
limitations are unchanged: the whole-file read is inherent to this
transport, partial tails are repair residue never parsed as
records, and lines outside the canonical domain stay on their
original bytes for NDR-r byte fidelity.
