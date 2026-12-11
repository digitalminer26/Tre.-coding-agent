/**
 * G5 step 6 — first-ingress wiring vectors for `PartitionIngress`
 * (docs/22 wiring obligation: concurrency + time limits at the
 * first real ingress point for `canonicalizePartitionInput`).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { PartitionIngress } from "../src/partition/intake.js";
import { CanonError } from "../src/partition/canon.js";

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

async function* streamOf(parts: Uint8Array[]): AsyncIterable<Uint8Array> {
  for (const p of parts) yield p;
}

test("ingress: happy path canonicalizes and accounts bytes", async () => {
  const ing = new PartitionIngress();
  const out = await ing.ingest(streamOf([enc('{"b":1,"a":2}')]));
  assert.equal(out, '{"a":2,"b":1}');
  assert.ok(ing.totalAcceptedBytes > 0);
  assert.equal(ing.inFlight, 0);
});

test("ingress: concurrency limit refuses immediately (never queued)", async () => {
  const ing = new PartitionIngress({ maxConcurrent: 1, deadlineMs: 5000 });
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const slow: AsyncIterable<Uint8Array> = {
    [Symbol.asyncIterator]() {
      let sent = false;
      return {
        async next(): Promise<IteratorResult<Uint8Array>> {
          if (!sent) { sent = true; return { done: false, value: enc('{"a":') }; }
          await gate;
          return { done: true, value: undefined as unknown as Uint8Array };
        },
        async return(): Promise<IteratorResult<Uint8Array>> { return { done: true, value: undefined as unknown as Uint8Array }; },
      };
    },
  };
  const first = ing.ingest(slow);
  await new Promise((r) => setTimeout(r, 20));
  await assert.rejects(
    ing.ingest(streamOf([enc("{}")])),
    (e: unknown) => e instanceof TypeError && /concurrency/.test((e as Error).message),
    "second concurrent ingest refuses immediately",
  );
  release();
  await assert.rejects(first, "the slow producer's truncated stream refuses at canonicalize");
  assert.equal(ing.inFlight, 0, "slot released after refusal");
  const ok = await ing.ingest(streamOf([enc("{}")]));
  assert.equal(ok, "{}");
});

test("ingress: deadline aborts a stalled producer (fail-closed TypeError)", async () => {
  const ing = new PartitionIngress({ deadlineMs: 60 });
  const stalled: AsyncIterable<Uint8Array> = {
    [Symbol.asyncIterator]() {
      return {
        next(): Promise<IteratorResult<Uint8Array>> {
          return new Promise(() => { /* never yields */ });
        },
        async return(): Promise<IteratorResult<Uint8Array>> { return { done: true, value: undefined as unknown as Uint8Array }; },
      };
    },
  };
  await assert.rejects(
    ing.ingest(stalled),
    (e: unknown) => e instanceof TypeError && /deadline/.test((e as Error).message),
  );
  assert.equal(ing.inFlight, 0);
});

test("ingress: injected clock drives expiry without real waiting", async () => {
  let now = 1000;
  const ing = new PartitionIngress({ deadlineMs: 100, now: () => now });
  async function* slow() {
    yield enc('{"a":');
    now += 500; // jump past the deadline between chunks
    yield enc("1}");
  }
  await assert.rejects(
    ing.ingest(slow()),
    (e: unknown) => e instanceof TypeError && /deadline/.test((e as Error).message),
  );
});

test("ingress: per-record byte cap still applies inside the wrapper", async () => {
  const ing = new PartitionIngress();
  const big = new Uint8Array(1024 * 1024 + 16).fill(0x61);
  await assert.rejects(ing.ingest(streamOf([big])));
  assert.equal(ing.totalAcceptedBytes, 0, "refused records do not account");
});

test("SA-8/SA-9/SA-10: clock failure releases the slot; never-settling return() cannot pin past deadline; options validated", async () => {
  assert.throws(() => new PartitionIngress({ now: "nope" as never }), (e: unknown) => e instanceof TypeError);
  assert.throws(() => new PartitionIngress(null as never), (e: unknown) => e instanceof TypeError);
  const ing = new PartitionIngress({ deadlineMs: 60, now: () => { throw new Error("clock-hostile"); } });
  await assert.rejects(ing.ingest(streamOf([enc("{}")])), (e: unknown) => e instanceof TypeError && /clock threw/.test((e as Error).message));
  assert.equal(ing.inFlight, 0, "SA-8: slot released after clock failure (no wedge)");

  const ing2 = new PartitionIngress({ deadlineMs: 60 });
  const neverReturn = {
    [Symbol.asyncIterator]() {
      return {
        next: () => new Promise<IteratorResult<Uint8Array>>(() => {}),
        return: () => new Promise<IteratorResult<Uint8Array>>(() => {}),
      };
    },
  };
  const t0 = Date.now();
  await assert.rejects(
    Promise.race([ing2.ingest(neverReturn), new Promise((_, rej) => setTimeout(() => rej(new Error("watchdog")), 2000))]),
    (e: unknown) => e instanceof TypeError && /deadline/.test((e as Error).message),
  );
  assert.ok(Date.now() - t0 < 1500, "SA-9: settles near the deadline, not indefinitely");
  assert.equal(ing2.inFlight, 0, "SA-9: slot released despite stuck cleanup");
});

test("CA-12: ingress options snapshot — throwing getters/nulls/unknown keys/huge caps refuse typed at construction", () => {
  assert.throws(() => new PartitionIngress({ get maxConcurrent() { throw new Error("hostile"); } } as never),
    (e: unknown) => e instanceof TypeError && /unreadable/.test((e as Error).message));
  assert.throws(() => new PartitionIngress({ maxConcurrent: null as never }), (e: unknown) => e instanceof TypeError);
  assert.throws(() => new PartitionIngress({ deadlineMS: 5 } as never), (e: unknown) => e instanceof TypeError && /unknown option/.test((e as Error).message));
  assert.throws(() => new PartitionIngress({ maxConcurrent: 2 ** 53 }), (e: unknown) => e instanceof TypeError);
  const ok = new PartitionIngress({ maxConcurrent: 1024, deadlineMs: 2 ** 31 + 5000 });
  assert.equal(ok.inFlight, 0, "clamped huge deadline constructs fine");
});

test("DA-4: forged unknown-option error from a getter converts typed (provenance by construction)", async () => {
  const hostile = { get maxConcurrent() { throw new TypeError('partition ingress: unknown option "evil"'); } };
  assert.throws(
    () => new PartitionIngress(hostile as never),
    (e: unknown) => e instanceof TypeError && /unreadable/.test((e as Error).message),
    "DA-4: forged module-shaped error dies in the guarded region, converted typed",
  );
  assert.throws(() => new PartitionIngress({ nope: 1 } as never), (e: unknown) => e instanceof TypeError && /unknown option/.test((e as Error).message));
  assert.throws(() => new PartitionIngress({ maxConcurrent: null as never }), (e: unknown) => e instanceof TypeError, "CA-12/DA-4: null maxConcurrent invalid, not defaulted");
});

test("EA-2/EA-5: clock output validated (non-finite refuses typed); symbol options refused", async () => {
  const nan = new PartitionIngress({ now: () => Number.NaN });
  await assert.rejects(nan.ingest(streamOf([enc("{}")])), (e: unknown) => e instanceof TypeError && /non-finite/.test((e as Error).message));
  assert.equal(nan.inFlight, 0, "slot released on clock-output refusal");
  assert.throws(() => new PartitionIngress({ [Symbol("x")]: 1 } as never), (e: unknown) => e instanceof TypeError && /unknown option/.test((e as Error).message));
  const neg = new PartitionIngress({ now: () => "soon" as never });
  await assert.rejects(neg.ingest(streamOf([enc("{}")])), (e: unknown) => e instanceof TypeError && /non-finite/.test((e as Error).message));
});

test("FA-2: forged clock errors convert typed and never leak the slot (provenance by construction)", async () => {
  const forged = new TypeError("partition ingress: the injected clock returned a non-finite value — refusing (slot released)");
  const ing = new PartitionIngress({ maxConcurrent: 1, now: () => { throw forged; } });
  await assert.rejects(
    ing.ingest(streamOf([enc("{}")])),
    (e: unknown) => e instanceof TypeError && e !== forged && /clock threw/.test((e as Error).message),
    "FA-2: forged module-shaped clock error is converted, never passed through verbatim",
  );
  assert.equal(ing.inFlight, 0, "FA-2: slot released on the conversion path (no wedge)");
  const msgBoom = Object.create(TypeError.prototype);
  Object.defineProperty(msgBoom, "message", { get() { throw new Error("msg-boom"); } });
  const ing2 = new PartitionIngress({ now: () => { throw msgBoom; } });
  await assert.rejects(ing2.ingest(streamOf([enc("{}")])), (e: unknown) => e instanceof TypeError && /clock threw/.test((e as Error).message));
  assert.equal(ing2.inFlight, 0);
});

test("GA-1: wrapper converts producer rejections itself (forged errors never pass through verbatim)", async () => {
  const forged = new TypeError("partition intake: deadline exceeded — forged");
  const ing = new PartitionIngress({});
  const bad = { [Symbol.asyncIterator]() { return { next: () => Promise.reject(forged) }; } };
  await assert.rejects(
    ing.ingest(bad as AsyncIterable<Uint8Array>),
    (e: unknown) => e instanceof TypeError && e !== forged && /producer threw/.test((e as Error).message),
    "GA-1: forged producer error converted at the wrapper (provenance by construction)",
  );
  assert.equal(ing.inFlight, 0);
});

test("IA-3: mid-stream clock throw converts typed at the wrapper (never attributed to the producer)", async () => {
  let calls = 0;
  const ing = new PartitionIngress({ now: () => { calls++; if (calls === 1) return 1000; throw new Error("clock-boom"); } });
  async function* gen() { yield enc('{"a":'); yield enc("1}"); }
  await assert.rejects(
    ing.ingest(gen()),
    (e: unknown) => e instanceof TypeError && /clock threw mid-stream/.test((e as Error).message),
    "IA-3: second-read clock throw converts to the clock refusal, not producer-threw",
  );
  assert.equal(ing.inFlight, 0);
});

test("JA-2: real-time watchdog cuts slow-drip under a frozen injected clock (slot released)", async () => {
  const ing = new PartitionIngress({ deadlineMs: 80, now: () => 1000 });
  async function* slow() {
    for (let i = 0; i < 40; i++) { yield enc('{"a":'); await new Promise((r) => setTimeout(r, 30)); }
  }
  const t0 = Date.now();
  await assert.rejects(ing.ingest(slow()), (e: unknown) => e instanceof TypeError && /deadline/.test((e as Error).message));
  assert.ok(Date.now() - t0 < 1500, "JA-2: watchdog cuts near the real deadline, not indefinitely");
  assert.equal(ing.inFlight, 0);
});

test("KA-2: mid-stream non-finite clock reading refuses as clock fault (not deadline), slot freed", async () => {
  let calls = 0;
  const ing = new PartitionIngress({ now: () => { calls++; return calls === 1 ? 1000 : Number.NaN; } });
  async function* gen() { yield enc('{"a":'); yield enc("1}"); }
  await assert.rejects(
    ing.ingest(gen()),
    (e: unknown) => e instanceof TypeError && /non-finite/.test((e as Error).message) && !/deadline exceeded/.test((e as Error).message),
    "KA-2: read-#2 non-finite attributed to the clock, not producer slowness",
  );
  assert.equal(ing.inFlight, 0);
});

test("A4-F1: async ingest enforces maxRecordBytes like the sync door (wiring audit A4)", async () => {
  const ing = new PartitionIngress({ maxRecordBytes: 8 });
  async function* one() { yield Buffer.from('{"aaaaaaaa":1}'); }
  await assert.rejects(ing.ingest(one()), (e: unknown) => e instanceof CanonError && e.code === "over-cap");
  async function* multi() { yield Buffer.from('{"aa'); yield Buffer.from('aaaaaaa":1}'); }
  const ing2 = new PartitionIngress({ maxRecordBytes: 8 });
  await assert.rejects(ing2.ingest(multi()), (e: unknown) => e instanceof CanonError && e.code === "over-cap", "cumulative across chunks");
  const ok = new PartitionIngress({ maxRecordBytes: 64 });
  async function* small() { yield Buffer.from('{"a":1}'); }
  assert.equal(await ok.ingest(small()), '{"a":1}');
});
