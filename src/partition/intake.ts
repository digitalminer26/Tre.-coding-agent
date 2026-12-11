/** Bounded byte-stream intake for untrusted partition JSON records.
 *
 * The limit applies to raw bytes, independently of canonical output size.
 * Callers must provide bounded chunks and stop the underlying transport on
 * rejection; this function cannot undo allocation performed by a producer.
 */
import { CANON_MAX_BYTES, CanonError, canonicalize, safeIsInstance } from "./canon.js";

export const PARTITION_MAX_INPUT_BYTES = CANON_MAX_BYTES;

/* cycle-22 terra round-3 F4 → round-10 F1: NO EXAMINATION-BASED
 * ERROR AUTHENTICATION. The round-3 isModuleIntakeRefusal decided,
 * from a caught value, "this is one of THIS module's refusals — pass
 * it through". That is unanswerable from the value: a Proxy with
 * CanonError.prototype in its chain, or a TypeError whose `message`
 * getter answers "partition intake …", passed every probe (and the
 * probes themselves were fenceable) and was then rethrown VERBATIM —
 * handing the caller a live hostile object with armed getters
 * (reproduced against the compiled door: a forged CanonError escaped
 * unchanged and its hostile `message` getter threw in the caller).
 *
 * The fix removes the question, not the answer: provenance BY
 * CONSTRUCTION. Every guarded region below contains ONLY operations
 * whose faults are producer-caused (property reads and calls into
 * producer-chosen objects); this module throws NOTHING inside them,
 * so those catches convert UNCONDITIONALLY with no examination. The
 * module's own refusals are thrown strictly OUTSIDE guarded regions,
 * or are returned as tagged results (screenChunk) and thrown by the
 * unguarded caller. A producer-thrown value is therefore NEVER
 * examined, NEVER classified, and NEVER passed through. */

/** Verify a yielded chunk is a REAL byte view and return its TRUE
 * extent. The guarded body performs only producer-observable work
 * (prototype accessor resolution and [[Get]]/call through the
 * carrier), so ANY throw it makes is foreign: it is folded into the
 * "fault" outcome and never rethrown. All refusals are constructed by
 * the CALLER from the tagged result — outside any catch.
 *
 * Why the accessors (cycle-22 terra round-2 F5): a Proxy over a REAL
 * Uint8Array passes the instance test and FORGES `byteLength` (0 →
 * the chunk was silently SKIPPED and `1X` accepted as `1`).
 * byteLength/byteOffset/buffer are getters on %TypedArray%.prototype,
 * and their [[Get]] runs a MANDATORY internal-slot check on the
 * this-value: a Proxy has NO typed-array internal slots (slots are
 * never forwarded through the proxy — the proxy IS the object for
 * slot purposes), so calling an intrinsic getter with a Proxy as
 * this-value THROWS a TypeError (the exact message is engine-specific
 * — never classify on it). The fence catches that and refuses the
 * chunk — proxies are REJECTED, not answered from the target.
 * Genuine typed arrays (the only carriers with real slots) pass the
 * check and their true extent is unfakeable, because no own property
 * of them is consulted: the copy is built from the verified (buffer,
 * offset, length) the intrinsics reported — exact for legitimate
 * sub-views. */
type ChunkScreen =
  | { ok: true; buffer: ArrayBufferLike; offset: number; length: number }
  | { ok: false; why: "accessors" | "extent" | "store" | "fault" };

function screenChunk(chunk: unknown): ChunkScreen {
  try {
    // The typed-array accessors live on %TypedArray%.prototype
    // (Uint8Array.prototype's proto) — resolve them through the
    // chain, never trusting an own property of the carrier.
    const taProto = Object.getPrototypeOf(Uint8Array.prototype) as object;
    const getAcc = (name: string): (() => unknown) | undefined => {
      for (const p of [Uint8Array.prototype, taProto]) {
        const d = Object.getOwnPropertyDescriptor(p, name);
        if (d && typeof d.get === "function") return d.get as () => unknown;
      }
      return undefined;
    };
    const bl = getAcc("byteLength");
    const bo = getAcc("byteOffset");
    const bf = getAcc("buffer");
    if (typeof bl !== "function" || typeof bo !== "function" || typeof bf !== "function") {
      return { ok: false, why: "accessors" };
    }
    const vLen: unknown = bl.call(chunk);
    const vOff: unknown = bo.call(chunk);
    const vBuf: unknown = bf.call(chunk);
    if (
      typeof vLen !== "number" || typeof vOff !== "number" ||
      !Number.isSafeInteger(vLen) || !Number.isSafeInteger(vOff) ||
      vLen < 0 || vOff < 0
    ) {
      return { ok: false, why: "extent" };
    }
    const storeLen: unknown = (vBuf as ArrayBuffer).byteLength;
    if (typeof storeLen !== "number" || vOff + vLen > storeLen) {
      return { ok: false, why: "store" };
    }
    return { ok: true, buffer: vBuf as ArrayBuffer, offset: vOff as number, length: vLen as number };
  } catch {
    // ONLY producer-caused faults can reach here (the guarded body's
    // own branches return, never throw) — the carrier's member reads
    // threw: refuse, do not examine or rethrow `e`.
    return { ok: false, why: "fault" };
  }
}

/** Consume at most one record's raw UTF-8 bytes, then canonicalize it.
 * Malformed UTF-8 is refused rather than replaced. */
export async function canonicalizePartitionInput(
  chunks: AsyncIterable<Uint8Array>,
): Promise<string> {
  const parts: Buffer[] = [];
  let total = 0;
  // cycle-22 terra round-2 F4: the ITERABLE ITSELF is a caller
  // carrier — `for await` reads Symbol.asyncIterator / next / return
  // through traps, and a revoked proxy raw-threw the engine's
  // TypeError out of this documented never-throw-door. Manual
  // iteration: every carrier read is fenced and answered with the
  // SAME documented intake refusal. A step's `value` is re-screened
  // per yielded chunk exactly as the for-await body did.
  let it: AsyncIterator<Uint8Array>;
  let acquired: unknown;
  try {
    const getIt = (chunks as AsyncIterable<Uint8Array>)[Symbol.asyncIterator];
    // round-10 F1: the shape test is folded INTO the guarded region
    // as a result flag (it must read a producer-observable property),
    // and the refusal is thrown OUTSIDE — the catch below converts
    // unconditionally and cannot be spoofed into pass-through.
    if (typeof getIt === "function") {
      acquired = getIt.call(chunks);
    }
  } catch {
    // The producer's acquisition threw: foreign BY CONSTRUCTION
    // (nothing in this guarded region is thrown by this module).
    throw new TypeError("partition intake requires an async iterable of byte chunks (the iterator acquisition threw)");
  }
  if (acquired === undefined) {
    throw new TypeError("partition intake requires an async iterable of byte chunks");
  }
  it = acquired as AsyncIterator<Uint8Array>;
  // cycle-22 terra round-2 F4-support + round-3 F5: `for await`
  // calls `it.return()` ONLY on abrupt completion (throw) and AWITS
  // its promise before propagating — a source with async cleanup
  // must be fully closed before the caller sees the rejection, and
  // natural completion (done) must NOT call return(). Manual
  // iteration reproduces both: `naturalEnd` distinguishes the exits
  // and the finally AWAITs a trap-fenced return().
  let naturalEnd = false;
  const terminate = async (): Promise<void> => {
    try {
      const ret = (it as AsyncIterator<Uint8Array>).return;
      if (typeof ret === "function") {
        await Promise.resolve(ret.call(it) as Promise<unknown>);
      }
    } catch {
      /* a throwing/erroring return() is part of the hostile
         surface: cleanup is best-effort, never escalates */
    }
  };
  // Abrupt exits (any throw) must terminate the source — natural
  // completion (done) makes return() a no-op, so one finally covers
  // both faithfully.
  try {
  for (;;) {
    let step: IteratorResult<Uint8Array>;
    try {
      step = await it.next();
    } catch {
      // A producer-thrown error is NEVER examined and NEVER passed
      // through (round-10 F1): this guarded region throws nothing of
      // this module's own, so the conversion is unconditional and
      // forgery-proof — a producer error forged to look like ours
      // (prototype brands, message prefixes) dies here like any
      // other. Provenance comes from WHERE the throw came from, not
      // from WHAT it looks like.
      throw new TypeError("partition intake: the chunk producer threw mid-stream (refused fail closed)");
    }
    let done: unknown;
    let stepIsObject = false;
    try {
      // cycle-22 terra round-3 F1: an UNREADABLE step (non-object
      // step, throwing done getter) is NOT end-of-stream — treating
      // it as such silently accepted the accumulated bytes and
      // dropped the unknown remainder (fail-open). The fence REFUSES
      // the whole intake; only an explicitly proven done flag ends
      // the stream (a non-object IteratorResult is itself a refusal;
      // for-await agrees on that case). The strict-boolean test on
      // the flag itself (the OWNER DECISION D2 gate, docs/22) runs
      // below, BEFORE the step's value is ever read — an ambiguous
      // completion never has its value consumed.
      if (step !== null && typeof step === "object") {
        stepIsObject = true;
        done = step.done; // producer-observable read — the ONLY thing that may throw here
      }
    } catch {
      throw new TypeError("partition intake: the iterator step is unreadable (refused fail closed)");
    }
    if (!stepIsObject) {
      throw new TypeError("partition intake: the iterator produced a non-object step (refused fail closed)");
    }
    // OWNER DECISION D2 (docs/22, owner-confirmed 2026-12-02, cycle-22
    // round-9 audit fold): STRICT-BOOLEAN done. This door ends the
    // stream ONLY on done === true, and a step whose done flag is not
    // a boolean at all is REFUSED — never consumed, never treated as
    // end-of-stream, never accepted past. Native `for await` ends on
    // BOOLEAN(done) and iterates on falsy-non-false; the JS iteration
    // protocol does NOT require a boolean done (that earlier claim was
    // wrong — corrected in that fold), so strictness here is a
    // hardening CHOICE, not faithfulness. Rationale: a truthy non-true
    // completion ({ done: 1 }) is an ambiguous end signal — trusting
    // it (native: end cleanly; old door: continue and consume the
    // step's value) makes an intake decision on a carrier that spells
    // its completion outside the canonical form. Refusing is the
    // fail-closed answer both ways. Compatibility cost is confined:
    // every producer in this repo, and every generator the stdlib
    // produces, sends literal `true`/`false`.
    if (typeof done !== "boolean") {
      throw new TypeError("partition intake: the iterator step's done flag is not a boolean (strict done===true posture, docs/22 D2)");
    }
    if (done === true) break;
    let chunk: unknown;
    try {
      chunk = step.value; // producer-observable read; module throws nothing here
    } catch {
      throw new TypeError("partition intake: the iterator step is unreadable (refused fail closed)");
    }
    // cycle-22 fence: `instanceof Uint8Array` runs [[GetPrototypeOf]]
    // on the chunk — a caller-thrown revoked Proxy throws a raw
    // TypeError from the test itself; the fence answers FALSE and the
    // SAME documented refusal fires.
    if (!safeIsInstance(chunk, Uint8Array)) throw new TypeError("partition intake requires byte chunks");
    const screened = screenChunk(chunk);
    if (!screened.ok) {
      const why =
        screened.why === "accessors" ? "typed-array accessors unavailable"
        : screened.why === "extent" ? "forged view extent"
        : screened.why === "store" ? "view extent exceeds the backing store"
        : "a chunk member read threw";
      throw new TypeError(`partition intake requires byte chunks (${why})`);
    }
    // cycle-22 terra round-8 F1: the cap is checked against the
    // TRUE extent BEFORE any copy — the old order (copy, then
    // check) let a producer force a second full allocation through
    // the very path it was refused on (a cap+1 chunk copied in
    // full before over-cap fired). The producer's OWN allocation
    // remains the transport's problem per docs/22; intake adds no
    // new one. Round-10 F1: the check now runs OUTSIDE any catch —
    // the CanonError is thrown directly, never routed through a
    // pass-through that a forger could impersonate.
    if (total + screened.length > PARTITION_MAX_INPUT_BYTES) {
      throw new CanonError("over-cap", "partition input exceeds the raw byte limit");
    }
    let real: Buffer;
    try {
      // Copy from a FRESH real view over the true range: the producer
      // may reuse or mutate its buffer after yielding, and the
      // carrier's per-index getters are bypassed entirely. The
      // guarded construction takes only VERIFIED values (screened
      // above); a fault here (e.g. a store detached between the
      // screen and the copy) is refused with the member-read refusal
      // — nothing of ours is thrown inside, so nothing to examine.
      real = Buffer.from(new Uint8Array(screened.buffer as ArrayBuffer, screened.offset, screened.length));
    } catch {
      throw new TypeError("partition intake requires byte chunks (a chunk member read threw)");
    }
    total += real.length;
    // Empty chunks carry no data; do not accumulate an unbounded parts list.
    if (real.length === 0) continue;
    parts.push(real);
  }
  naturalEnd = true;
  } finally {
    // round-3 F5: return() is awaited (the source's async cleanup
    // completes BEFORE the caller sees our rejection) and runs ONLY
    // on an abrupt exit — exactly the for-await contract.
    if (!naturalEnd) await terminate();
  }
  let source: string;
  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts, total));
  } catch {
    throw new CanonError("malformed", "partition input is not valid UTF-8");
  }
  return canonicalize(source);
}

/* ===================== first-ingress wiring (step 6) ===================== */

/**
 * Bounded partition-record ingress (docs/22 wiring obligation,
 * discharged at G5 step 6's first real ingress).
 *
 * `canonicalizePartitionInput` bounds ONE record (1 MiB raw bytes).
 * This wrapper adds the caller-side limits docs/22 delegates here:
 *  - **concurrency**: at most `maxConcurrent` records in flight;
 *    excess calls refuse immediately (fail-closed, never queued —
 *    a queue is unbounded memory by another name);
 *  - **time**: each call carries a wall-clock deadline
 *    (`deadlineMs`, measured with the injected clock); an expired
 *    deadline aborts the read and refuses `over-cap`-class typed
 *    `TypeError` (the intake refusal family);
 *  - **total length**: cumulative accepted bytes across the
 *    ingress's lifetime are accounted (`PARTITION_MAX_INPUT_BYTES`
 *    per record still applies individually).
 *
 * Producers that never yield are cut by the deadline; producers
 * that yield forever are cut by the byte cap. The clock is injected
 * for deterministic tests (`now()` in ms).
 */
export interface PartitionIngressOptions {
  readonly maxConcurrent?: number;
  readonly deadlineMs?: number;
  readonly now?: () => number;
  /** Per-record RAW input cap in bytes (tightens, never widens, the
   *  1 MiB island ceiling). Default PARTITION_MAX_INPUT_BYTES. A
   *  record whose raw bytes exceed this refuses over-cap before
   *  any decoding. Must be a positive safe integer. */
  readonly maxRecordBytes?: number;
}

export class PartitionIngress {
  readonly #maxConcurrent: number;
  readonly #deadlineMs: number;
  readonly #now: () => number;
  readonly #maxRecordBytes: number;
  #inFlight = 0;
  #totalBytes = 0;

  constructor(optionsIn: PartitionIngressOptions = {}) {
    // CA-12 (finite confirmation): snapshot options once via guarded
    // reads (throwing getters refuse typed, never raw); null is
    // INVALID (only undefined defaults); unknown keys refuse (a
    // typo must never silently fall back to defaults).
    if (optionsIn === null || typeof optionsIn !== "object") {
      throw new TypeError("partition ingress: options must be an object");
    }
    let maxConcurrentV: unknown; let deadlineMsV: unknown; let nowV: unknown; let maxRecordBytesV: unknown;
    let unknownKey: string | null = null;
    try {
      maxConcurrentV = (optionsIn as Record<string, unknown>)["maxConcurrent"];
      deadlineMsV = (optionsIn as Record<string, unknown>)["deadlineMs"];
      nowV = (optionsIn as Record<string, unknown>)["now"];
      maxRecordBytesV = (optionsIn as Record<string, unknown>)["maxRecordBytes"];
      for (const k of Reflect.ownKeys(optionsIn)) {
        if (typeof k !== "string") { unknownKey = String(k); break; }
        if (k !== "maxConcurrent" && k !== "deadlineMs" && k !== "now" && k !== "maxRecordBytes") { unknownKey = k; break; }
      }
    } catch {
      // DA-4: provenance by construction — the guarded region throws
      // nothing of ours; convert unconditionally, never examine the
      // caught value (a forged "unknown option" TypeError from a
      // getter must die here like any other foreign throw).
      throw new TypeError("partition ingress: options carrier is unreadable (throwing getter)");
    }
    if (unknownKey !== null) {
      throw new TypeError(`partition ingress: unknown option "${unknownKey}"`);
    }
    const maxConcurrent: unknown = maxConcurrentV === undefined ? 4 : maxConcurrentV;
    const deadlineMs: unknown = deadlineMsV === undefined ? 10_000 : deadlineMsV;
    if (typeof maxConcurrent !== "number" || !Number.isInteger(maxConcurrent) || maxConcurrent < 1 || maxConcurrent > 1024) {
      throw new TypeError("partition ingress: maxConcurrent must be a positive integer (<= 1024)");
    }
    if (typeof deadlineMs !== "number" || !Number.isFinite(deadlineMs) || deadlineMs <= 0) {
      throw new TypeError("partition ingress: deadlineMs must be a positive number");
    }
    const maxRecordBytes: unknown = maxRecordBytesV === undefined ? PARTITION_MAX_INPUT_BYTES : maxRecordBytesV;
    if (typeof maxRecordBytes !== "number" || !Number.isSafeInteger(maxRecordBytes) || maxRecordBytes < 1 || maxRecordBytes > PARTITION_MAX_INPUT_BYTES) {
      throw new TypeError("partition ingress: maxRecordBytes must be a positive safe integer (<= the 1 MiB island ceiling)");
    }
    this.#maxRecordBytes = maxRecordBytes;
    // SA-10: setTimeout overflows above 2^31-1ms (fires ~1ms and
    // warns) — clamp the effective deadline to the safe range.
    this.#deadlineMs = Math.min(deadlineMs, 2_147_483_647);
    if (nowV !== undefined && typeof nowV !== "function") {
      throw new TypeError("partition ingress: now must be a function");
    }
    this.#maxConcurrent = maxConcurrent;
    this.#now = (nowV as (() => number) | undefined) ?? Date.now;
  }

  /** Total CANONICAL-OUTPUT bytes accepted across completed calls
   * (SA-10: raw input bytes are bounded per-record by the 1 MiB cap
   * inside canonicalizePartitionInput; this counter tracks accepted
   * canonical output, not raw consumed input). */
  get totalAcceptedBytes(): number {
    return this.#totalBytes;
  }

  /** Per-record raw cap in force (bytes). */
  get maxRecordBytes(): number {
    return this.#maxRecordBytes;
  }

  /** Records currently in flight (diagnostics/tests). */
  get inFlight(): number {
    return this.#inFlight;
  }

  /**
   * Synchronous bounded ingest for callers that already hold the
   * record's raw bytes in memory (the S5 ledger read path). The
   * raw cap is enforced BEFORE decoding; deadline/concurrency
   * accounting does not apply (bytes are already resident — the
   * async door remains the boundary for streamed producers).
   * Throws CanonError("over-cap") past the cap, CanonError
   * ("malformed") on invalid UTF-8, and otherwise returns the
   * canonical form via the same canonicalize door.
   */
  ingestSyncChunks(chunks: readonly Uint8Array[]): string {
    let total = 0;
    const parts: Buffer[] = [];
    for (const chunk of chunks) {
      const screened = screenChunk(chunk);
      if (!screened.ok) {
        throw new CanonError("malformed", "partition ingress: chunk is not a real byte view");
      }
      total += screened.length;
      if (total > this.#maxRecordBytes) {
        throw new CanonError("over-cap", "partition ingress: record exceeds the raw byte limit");
      }
      parts.push(Buffer.from(screened.buffer, screened.offset, screened.length));
    }
    let source: string;
    try {
      source = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts, total));
    } catch {
      throw new CanonError("malformed", "partition ingress: record is not valid UTF-8");
    }
    const out = canonicalize(source);
    this.#totalBytes += Buffer.byteLength(out, "utf8");
    return out;
  }

  async ingest(chunks: AsyncIterable<Uint8Array>): Promise<string> {
    if (this.#inFlight >= this.#maxConcurrent) {
      throw new TypeError("partition ingress: concurrency limit reached — refusing (never queued)");
    }
    this.#inFlight++;
    let started: number;
    let clockBad = false;
    let rawStart: unknown;
    try {
      rawStart = this.#now();
    } catch {
      // FA-2: convert UNCONDITIONALLY — never examine the caught
      // value (a forged module-shaped error dies here like any
      // other; provenance by construction, round-10 F1 doctrine).
      this.#inFlight--;
      throw new TypeError("partition ingress: the injected clock threw — refusing (slot released)");
    }
    // EA-2 validation OUTSIDE the guarded region (flag-and-throw):
    // a non-finite/non-number reading refuses typed here, slot
    // released exactly once by this path.
    if (typeof rawStart !== "number" || !Number.isFinite(rawStart)) clockBad = true;
    if (clockBad) {
      this.#inFlight--;
      throw new TypeError("partition ingress: the injected clock returned a non-finite value — refusing (slot released)");
    }
    started = rawStart as number;
    try {
      // Deadline-enforcing producer view: each next() races the
      // remaining budget; expiry aborts via return() (the inner
      // intake's finally terminates the source).
      const deadline = started + this.#deadlineMs;
      let expiryFlag = false;
      let clockFlag = false;
      let clockBadFlag = false;
      let capFlag = false;
      let rawSeen = 0;
      const self = this;
      const bounded: AsyncIterable<Uint8Array> = {
        [Symbol.asyncIterator]() {
          const inner = chunks[Symbol.asyncIterator]();
          let finished = false;
          return {
            async next(): Promise<IteratorResult<Uint8Array>> {
              if (finished) return { done: true, value: undefined as unknown as Uint8Array };
              let now2: unknown;
              let clockThrew = false;
              try { now2 = self.#now(); } catch { clockThrew = true; }
              if (clockThrew) {
                finished = true;
                try { void Promise.resolve(inner.return?.()).catch(() => {}); } catch { /* best-effort */ }
                clockFlag = true;
                throw new TypeError("partition intake: the injected clock threw mid-stream — refused fail-closed");
              }
              if (typeof now2 !== "number" || !Number.isFinite(now2)) {
                finished = true;
                try { void Promise.resolve(inner.return?.()).catch(() => {}); } catch { /* best-effort */ }
                clockBadFlag = true;
                throw new TypeError("partition intake: the injected clock returned a non-finite value — refused fail-closed");
              }
              const remaining = deadline - now2;
              if (remaining <= 0) {
                finished = true;
                // SA-9: never await producer cleanup on the abort
                // path — a return() that never settles would pin the
                // slot forever (the stall the deadline exists to cut).
                try { void Promise.resolve(inner.return?.()).catch(() => {}); } catch { /* best-effort */ }
                expiryFlag = true;
                throw new TypeError("partition intake: deadline exceeded (producer too slow) — refused fail-closed");
              }
              let timer: ReturnType<typeof setTimeout> | undefined;
              const timeout = new Promise<never>((_resolve, reject) => {
                timer = setTimeout(() => { expiryFlag = true; reject(new TypeError("partition intake: deadline exceeded (producer stalled) — refused fail-closed")); }, Math.max(1, remaining));
              });
              try {
                const step = await Promise.race([inner.next(), timeout]);
                if (timer !== undefined) clearTimeout(timer);
                if (step.done) finished = true;
                // Per-record raw cap (A4-F1): count the SCREENED true
                // extent of each yielded chunk (same intrinsic screen
                // the inner intake applies) and refuse past this
                // instance's cap — the async door tightens exactly
                // like the sync door. Unscreenable chunks pass
                // through to the inner intake, which refuses them
                // malformed; they contribute no counted extent.
                if (!step.done) {
                  const screened = screenChunk(step.value);
                  if (screened.ok) {
                    rawSeen += screened.length;
                    if (rawSeen > self.#maxRecordBytes) {
                      finished = true;
                      try { void Promise.resolve(inner.return?.()).catch(() => {}); } catch { /* best-effort */ }
                      capFlag = true;
                      throw new CanonError("over-cap", "partition ingress: record exceeds the raw byte limit");
                    }
                  }
                }
                return step;
              } catch (e) {
                if (e instanceof CanonError && e.code === "over-cap") throw e;
                if (timer !== undefined) clearTimeout(timer);
                finished = true;
                // SA-9: fire-and-forget cleanup on abort paths.
                try { void Promise.resolve(inner.return?.()).catch(() => {}); } catch { /* best-effort */ }
                // GA-1 (audit-fa): convert the producer rejection HERE
                // (flag-and-throw outside the catch) — the wrapper is
                // the provenance boundary; never rethrow `e` verbatim
                // and rely on the layer below to convert.
                throw new TypeError("partition intake: the chunk producer threw mid-stream (refused fail closed)");
              }
            },
            async return(value?: unknown): Promise<IteratorResult<Uint8Array>> {
              finished = true;
              // SA-9 completion: the wrapper's OWN return() must also
              // never await producer cleanup (the inner intake's
              // finally awaits THIS return() — awaiting a stuck
              // producer here would pin the slot indefinitely).
              try { void Promise.resolve(inner.return?.(value)).catch(() => {}); } catch { /* best-effort */ }
              return { done: true, value: value as Uint8Array };
            },
          };
        },
      };
      // JA-2: ONE real-time watchdog for the whole call — the
      // injected clock can shorten expiry (per-chunk checks above)
      // but never extend past this real budget: frozen/backward
      // clocks and slow-drip producers both cut here.
      let watchdog: ReturnType<typeof setTimeout> | undefined;
      const watchdogPromise = new Promise<never>((_resolve, reject) => {
        watchdog = setTimeout(() => {
          expiryFlag = true;
          reject(new TypeError("partition intake: deadline exceeded (real-time backstop) — refused fail-closed"));
        }, this.#deadlineMs);
      });
      try {
        const out = await Promise.race([canonicalizePartitionInput(bounded), watchdogPromise]);
        if (watchdog !== undefined) clearTimeout(watchdog);
        this.#totalBytes += Buffer.byteLength(out, "utf8");
        return out;
      } catch (e) {
        if (watchdog !== undefined) clearTimeout(watchdog);
        // The inner intake converts producer throws unconditionally
        // (provenance by construction — a producer error is never
        // identified by shape). OUR deadline abort is distinguishable
        // by provenance: `expired` was set by this wrapper before
        // throwing, so the substitution is safe (we know WE threw).
        if (clockBadFlag) {
          throw new TypeError("partition intake: the injected clock returned a non-finite value — refused fail-closed");
        }
        if (clockFlag) {
          throw new TypeError("partition intake: the injected clock threw mid-stream — refused fail-closed");
        }
        if (expiryFlag) {
          throw new TypeError("partition intake: deadline exceeded — refused fail-closed");
        }
        if (capFlag) {
          // Provenance by construction: WE threw the over-cap in the
          // wrapper (capFlag is set only on that path). Construct a
          // fresh CanonError here — the caught value is the inner
          // intake's producer-throw conversion, never ours to rethrow.
          throw new CanonError("over-cap", "partition ingress: record exceeds the raw byte limit");
        }
        throw e;
      }
    } finally {
      this.#inFlight--;
    }
  }
}
