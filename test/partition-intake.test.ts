import test from "node:test";
import assert from "node:assert/strict";
import { CanonError } from "../src/partition/canon.js";
import { canonicalizePartitionInput, PARTITION_MAX_INPUT_BYTES } from "../src/partition/intake.js";

async function* chunks(...values: Uint8Array[]): AsyncGenerator<Uint8Array> {
  yield* values;
}

test("bounded partition input handles UTF-8 split across chunks", async () => {
  const b = Buffer.from('{"x":"é"}');
  const i = b.indexOf(0xc3);
  assert.equal(await canonicalizePartitionInput(chunks(b.subarray(0, i + 1), b.subarray(i + 1))), '{"x":"é"}');
});

test("bounded partition input accepts the exact raw limit and rejects the next byte", async () => {
  const payload = Buffer.from('"' + 'x'.repeat(PARTITION_MAX_INPUT_BYTES - 2) + '"');
  assert.equal((await canonicalizePartitionInput(chunks(payload))).length, PARTITION_MAX_INPUT_BYTES);
  await assert.rejects(canonicalizePartitionInput(chunks(payload, Buffer.from(' '))), (e: unknown) => e instanceof CanonError && e.code === "over-cap");
});

test("bounded partition input terminates the source on overflow before requesting another chunk", async () => {
  let closed = false;
  let beyond = false;
  async function* source(): AsyncGenerator<Uint8Array> {
    try {
      yield Buffer.alloc(PARTITION_MAX_INPUT_BYTES);
      yield Buffer.from('x');
      beyond = true;
      yield Buffer.from('x');
    } finally { closed = true; }
  }
  await assert.rejects(canonicalizePartitionInput(source()), (e: unknown) => e instanceof CanonError && e.code === "over-cap");
  assert.equal(closed, true);
  assert.equal(beyond, false);
});

test("bounded partition input rejects malformed UTF-8 and copies reused buffers", async () => {
  await assert.rejects(canonicalizePartitionInput(chunks(Uint8Array.from([0xff]))), (e: unknown) => e instanceof CanonError && e.code === "malformed");
  async function* reuse(): AsyncGenerator<Uint8Array> {
    const buf = Buffer.from('[1');
    yield buf;
    buf.write('2]');
    yield buf;
  }
  assert.equal(await canonicalizePartitionInput(reuse()), '[12]');
});

// ── Owner decision D2 (docs/22, owner-confirmed): strict-boolean done ──
// The door ends ONLY on done === true and REFUSES any step whose done
// flag is not a boolean — consumed values are the audited hole: the
// pre-fold door treated truthy-not-true as NOT-done and ACCEPTED the
// step's byte value ({ done: 1, value: "1" } yielded "1"; the audit
// reproduced it against the compiled intake). The pins below cover
// BOTH completion shapes (with and without a byte value) on the truthy
// side, the falsy non-boolean side (strict-boolean symmetry — the old
// door iterated on `done: 0`; D2=A refuses it), and keep the
// native-accepts/door-refuses probe so a future "faithfulness"
// refactor that loosens either side trips loudly.
function hostileSrc(...steps: Array<{ done: unknown; value?: Uint8Array }>): AsyncIterable<Uint8Array> {
  let n = 0;
  return {
    [Symbol.asyncIterator]() {
      return {
        async next(): Promise<IteratorResult<Uint8Array>> {
          const s = steps[n++];
          if (s === undefined) return { done: true as const, value: undefined as never };
          return { done: s.done, value: s.value } as IteratorResult<Uint8Array>;
        },
      };
    },
  };
}

test("D2: truthy non-boolean done is REFUSED — with a byte value and without (the audit hole, pinned)", async () => {
  // THE audit reproduction: { done: 1, value: byte } followed by a
  // clean completion. Pre-fold this accepted "1"; post-fold the whole
  // intake refuses and the accumulated prefix is never handed back.
  await assert.rejects(
    canonicalizePartitionInput(hostileSrc({ done: 1, value: Buffer.from("1") }, { done: true })),
    (e: unknown) => e instanceof TypeError && e.message.startsWith("partition intake"),
    "done:1 with a byte value must refuse, not accept the accumulated prefix",
  );
  // The no-value completion shape (the original round-9 pin): refused.
  await assert.rejects(
    canonicalizePartitionInput(hostileSrc({ done: 1 })),
    (e: unknown) => e instanceof TypeError && e.message.startsWith("partition intake"),
  );
  // The divergence, precisely: native for-await TESTS done and
  // STOPS on done:1 WITHOUT yielding its value ({} yields nothing);
  // the old door treated done:1 as NOT-done and YIELDED-into-its-own
  // accumulation the value "1" — the audit hole was the door
  // accepting past an ambiguous completion, native merely skipping
  // that step's value. The probe pins which side does what:
  let native = "";
  for await (const c of hostileSrc({ done: 1, value: Buffer.from("1") })) native += Buffer.from(c).toString();
  assert.equal(native, "", "native ends on done:1 (value not yielded) — the door must refuse, not continue past it");
  let native2 = "";
  for await (const c of hostileSrc({ done: false, value: Buffer.from("1") }, { done: 1, value: Buffer.from("x") })) native2 += Buffer.from(c).toString();
  assert.equal(native2, "1", "native yields the pre-ambiguous bytes then ends on done:1 — the door refuses the whole intake instead");
  await assert.rejects(
    canonicalizePartitionInput(hostileSrc({ done: false, value: Buffer.from("1") }, { done: 1, value: Buffer.from("x") })),
    (e: unknown) => e instanceof TypeError && e.message.startsWith("partition intake"),
    "done:1 after bytes must refuse — neither the prefix nor the ambiguous step is accepted",
  );
});

test("D2: falsy non-boolean done is REFUSED too (strict-boolean symmetry — no mirror-case asymmetry survives)", async () => {
  // Native iterates on falsy-non-false ({ done: 0, value } yields the
  // value); the old door agreed. D2=A refuses ANY non-boolean flag —
  // one rule, no 'one malformed spelling refused, its mirror
  // accepted' residue for the next audit round to bounce on.
  const src = hostileSrc({ done: 0, value: Buffer.from("1") }, { done: true });
  let native = "";
  for await (const c of src) native += Buffer.from(c).toString();
  assert.equal(native, "1", "the probe's premise: native iteration continues on falsy non-boolean done");
  await assert.rejects(
    canonicalizePartitionInput(hostileSrc({ done: 0, value: Buffer.from("1") }, { done: true })),
    (e: unknown) => e instanceof TypeError && e.message.startsWith("partition intake"),
  );
  // null/undefined flags refuse the same way.
  await assert.rejects(canonicalizePartitionInput(hostileSrc({ done: null })), (e: unknown) => e instanceof TypeError);
  await assert.rejects(canonicalizePartitionInput(hostileSrc({ done: undefined })), (e: unknown) => e instanceof TypeError);
});

test("D2: conforming booleans unaffected — false iterates, true ends without reading value", async () => {
  // The decision's compatibility half, pinned beside the refusal
  // half: done:false steps flow, done:true ends cleanly — including a
  // completion step whose value getter THROWS (round-4 F3: value is
  // read only for non-done steps; the strict gate must not disturb
  // that — it runs before the value read).
  const src = {
    [Symbol.asyncIterator]() {
      let n = 0;
      return {
        async next(): Promise<IteratorResult<Uint8Array>> {
          n++;
          if (n === 1) return { done: false, value: Buffer.from(JSON.stringify("a")) };
          return { done: true, get value(): never { throw new Error("completion value must never be read"); } } as never;
        },
      };
    },
  };
  assert.equal(await canonicalizePartitionInput(src as AsyncIterable<Uint8Array>), '"a"');
});

// cycle-22 terra round-8 audit F1: the over-cap check must run BEFORE
// any copy — the old order copied a cap+1 chunk in full (a second full
// allocation forced through the very path it was refused on).
// Round-9 audit F2 note: counting copies BY LENGTH is sound only when
// the refused size is unique (test 1: cap+1). The accumulated case
// (test 2) refuses on a SMALL chunk, where a length filter proves
// nothing — the instrument below classifies copies by IDENTITY of the
// source buffer, so the two-byte offender is provably never copied.
test("over-cap refuses WITHOUT copying the offending chunk (round-8 F1)", async () => {
  // A real view of cap+1 bytes: under the pre-fix order the copy
  // happens first, so counting constructed Buffers proves the order.
  let copies = 0;
  const origFrom = Buffer.from;
  (Buffer as unknown as { from: unknown }).from = function (...args: unknown[]) {
    const r = (origFrom as (...a: unknown[]) => Buffer)(...args);
    if (r.length === PARTITION_MAX_INPUT_BYTES + 1) copies++;
    return r;
  };
  try {
    const big = Buffer.alloc(PARTITION_MAX_INPUT_BYTES + 1, 0x20);
    await assert.rejects(
      canonicalizePartitionInput(chunks(big)),
      (e: unknown) => e instanceof CanonError && e.code === "over-cap",
    );
    assert.equal(copies, 0, "the cap+1 chunk must be refused before Buffer.from copies it (round-8 F1)");
  } finally {
    (Buffer as unknown as { from: unknown }).from = origFrom;
  }
});

test("over-cap accounts accumulated chunks: the OFFENDER chunk is never copied (round-9 F2)", async () => {
  // first chunk = cap-1 (legitimately copied), second = 2 bytes making
  // the accumulated extent cap+1 — the SECOND chunk is the offender.
  // Identity-based classification: every Buffer the intake constructs
  // is attributed to the buffer its SOURCE view pointed into. The
  // offender (buf2) must appear in ZERO copies; buf1 in exactly one.
  const buf1 = Buffer.alloc(PARTITION_MAX_INPUT_BYTES - 1, 0x20);
  const buf2 = Buffer.from("xy");
  const copiedFrom = new Map<object, number>();
  const origFrom = Buffer.from;
  (Buffer as unknown as { from: unknown }).from = function (data: unknown, ...rest: unknown[]) {
    const src = data instanceof Uint8Array ? data.buffer : data;
    copiedFrom.set(src as object, (copiedFrom.get(src as object) ?? 0) + 1);
    return (origFrom as (...a: unknown[]) => Buffer)(data as never, ...(rest as never[]));
  } as unknown as typeof Buffer.from;
  try {
    await assert.rejects(
      canonicalizePartitionInput(chunks(buf1, buf2)),
      (e: unknown) => e instanceof CanonError && e.code === "over-cap",
    );
    // The intake's own copy of buf1: exactly one (the view into buf1).
    assert.equal(copiedFrom.get(buf1.buffer) ?? 0, 1, "the accepted chunk is copied exactly once");
    // THE assertion round-8's length filter could not make: the 2-byte
    // offender — the chunk whose extent crossed the cap — is NEVER
    // copied. A regression that copies-then-checks trips here.
    assert.equal(copiedFrom.get(buf2.buffer), undefined, "the cap-crossing chunk must be refused before any copy (round-9 F2)");
  } finally {
    (Buffer as unknown as { from: unknown }).from = origFrom;
  }
});

// ── round-10 F1: NO EXAMINATION-BASED PASS-THROUGH — adversarial pins ──
// The round-3 door decided, from a CAUGHT producer value, "this is one
// of ours — rethrow it verbatim". A Proxy with CanonError.prototype in
// its chain, or a TypeError whose `message` getter answers a genuine
// "partition intake …" prefix, passed every probe and escaped as a
// LIVE hostile object with armed getters. The fix is structural
// (provenance by construction — see intake.ts); these tests pin the
// exploit's three entry points SO A PASS-THROUGH THAT CREAPS BACK IN
// A REFACTOR FAILS HERE, NOT IN THE NEXT AUDIT. Each pin asserts the
// full hostile contract: (a) the rejection is NOT the forged object,
// (b) it is the documented intake refusal, (c) the forgery's armed
// getters were NEVER READ (an examination would read them), and (d)
// genuine module refusals (over-cap) still escape INTACT — the door
// converts foreign faults, it does not launder its own.
function armedForged(prefix: string): { err: Error; reads: () => number } {
  // Real CanonError prototype chain (the exact round-3 forgery class)
  // + an armed `message` getter: ANY code that reads `.message` to
  // classify the value — the old isModuleIntakeRefusal's probe —
  // registers itself here.
  const err = new TypeError("hostile");
  Object.setPrototypeOf(err, CanonError.prototype);
  let reads = 0;
  Object.defineProperty(err, "message", {
    get() {
      reads++;
      return prefix;
    },
    configurable: true,
  });
  return { err, reads: () => reads };
}

test("F1: a forged CanonError thrown from next() is converted, never passed through (armed getters unread)", async () => {
  const { err, reads } = armedForged("partition intake: the chunk producer threw mid-stream (refused fail closed)");
  const src = {
    [Symbol.asyncIterator]() {
      return { async next(): Promise<IteratorResult<Uint8Array>> { throw err; } };
    },
  };
  await assert.rejects(
    canonicalizePartitionInput(src as AsyncIterable<Uint8Array>),
    (e: unknown) => e instanceof TypeError && e !== err && e.message.startsWith("partition intake"),
  );
  assert.equal(reads(), 0, "the door must NOT read the caught value's message (examination = the round-3 defect class)");
});

test("F1: a hostile error thrown from a step-property getter is converted, never passed through", async () => {
  // The round-3 probe class that answered from the `done` read site:
  // the message getter returns the ACQUISITION refusal — a door that
  // string-matched refused messages anywhere could not tell it apart.
  const { err, reads } = armedForged("partition intake requires an async iterable of byte chunks");
  const src = {
    [Symbol.asyncIterator]() {
      return {
        async next(): Promise<IteratorResult<Uint8Array>> {
          return { get done(): never { throw err; }, value: undefined } as never;
        },
      };
    },
  };
  await assert.rejects(
    canonicalizePartitionInput(src as AsyncIterable<Uint8Array>),
    (e: unknown) => e instanceof TypeError && e !== err && e.message.startsWith("partition intake"),
  );
  assert.equal(reads(), 0, "armed message getter must never be consulted");
});

test("F1: a forgery at iterator acquisition is converted too (the entry the oldest door guarded least)", async () => {
  const { err, reads } = armedForged("partition intake requires an async iterable of byte chunks");
  const src = {
    [Symbol.asyncIterator](): never {
      throw err;
    },
  };
  await assert.rejects(
    canonicalizePartitionInput(src as AsyncIterable<Uint8Array>),
    (e: unknown) => e instanceof TypeError && e !== err && e.message.startsWith("partition intake"),
  );
  assert.equal(reads(), 0, "armed message getter must never be consulted");
});

test("F1: genuine module refusals still escape INTACT (the door converts foreign faults, not its own)", async () => {
  // The other half of the contract: with no pass-through mechanism
  // left, the door's OWN refusals must survive untouched — over-cap
  // stays a CanonError with code "over-cap" (never laundered into a
  // TypeError). Thrown outside every catch by construction, it is the
  // one error this door lets escape, and it must escape whole.
  const big = Buffer.alloc(PARTITION_MAX_INPUT_BYTES + 1, 0x20);
  await assert.rejects(
    canonicalizePartitionInput(chunks(Buffer.from("["), big)),
    (e: unknown) => e instanceof CanonError && e.code === "over-cap",
  );
});
