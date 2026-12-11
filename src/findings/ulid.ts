import { randomBytes } from "node:crypto";

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** Mint ONE fresh conforming ULID (R7): 128 random bits, Crockford
 * base32 — the first character is one of `0`–`7` by construction. */
export function mintUlid(): string {
  const b = randomBytes(16);
  let v = 0n;
  for (const byte of b) v = (v << 8n) | BigInt(byte);
  // 26 chars × 5 bits = 130 bits; the value occupies 128, so the
  // FIRST char carries only 3 bits ⇒ always ≤ `7`.
  let out = "";
  for (let i = 0; i < 26; i++) {
    out = CROCKFORD[Number(v & 31n)] + out;
    v >>= 5n;
  }
  return out;
}
