/** Bounded byte-stream intake for untrusted partition JSON records.
 *
 * The limit applies to raw bytes, independently of canonical output size.
 * Callers must provide bounded chunks and stop the underlying transport on
 * rejection; this function cannot undo allocation performed by a producer.
 */
import { CANON_MAX_BYTES, CanonError, canonicalize } from "./canon.js";

export const PARTITION_MAX_INPUT_BYTES = CANON_MAX_BYTES;

/** Consume at most one record's raw UTF-8 bytes, then canonicalize it.
 * Malformed UTF-8 is refused rather than replaced. */
export async function canonicalizePartitionInput(
  chunks: AsyncIterable<Uint8Array>,
): Promise<string> {
  const parts: Buffer[] = [];
  let total = 0;
  for await (const chunk of chunks) {
    if (!(chunk instanceof Uint8Array)) throw new TypeError("partition intake requires byte chunks");
    total += chunk.byteLength;
    if (total > PARTITION_MAX_INPUT_BYTES) {
      throw new CanonError("over-cap", "partition input exceeds the raw byte limit");
    }
    // Empty chunks carry no data; do not accumulate an unbounded parts list.
    if (chunk.byteLength === 0) continue;
    // Copy: the producer may reuse or mutate its buffer after yielding.
    parts.push(Buffer.from(chunk));
  }
  let source: string;
  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts, total));
  } catch {
    throw new CanonError("malformed", "partition input is not valid UTF-8");
  }
  return canonicalize(source);
}
