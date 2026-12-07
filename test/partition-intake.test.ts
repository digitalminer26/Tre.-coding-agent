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
