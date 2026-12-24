// Deterministic, incompressible payloads and their SHA-256, and the size words the CLI takes.
//
// A payload is AES-128-CTR keystream (zero plaintext) under a key and IV drawn from SHA-256 of its seed: the same seed
// gives the same bytes on every machine and Node version, and nothing in it compresses.

import { createCipheriv, createHash } from "node:crypto";

export const KiB = 1024;
export const MiB = 1024 * KiB;

/** `n` deterministic pseudo-random bytes for `seed` (a string). */
export function payload(n, seed) {
  const k = createHash("sha256").update(`bench-file-transfer:${seed}`).digest();
  const cipher = createCipheriv("aes-128-ctr", k.subarray(0, 16), k.subarray(16, 32));
  const out = cipher.update(Buffer.alloc(n));
  cipher.final();
  return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
}

export function sha256Hex(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

/** A running SHA-256 over pieces as they come; `size` counts them. */
export class Digest {
  constructor() {
    this.h = createHash("sha256");
    this.size = 0;
  }
  update(bytes) {
    this.h.update(bytes);
    this.size += bytes.length;
    return this;
  }
  hex() {
    return this.h.digest("hex");
  }
}

/**
 * The integrity verdict of one transfer: `pass` only when the bytes arrived whole (`gotSize === wantSize`) and their
 * SHA-256 is the one sent.
 */
export function verify(want, got) {
  const sizeOk = got.size === want.size;
  const shaOk = typeof got.sha256 === "string" && got.sha256 === want.sha256;
  return { pass: sizeOk && shaOk, sizeOk, shaOk, want: want.sha256, got: got.sha256 ?? null };
}

/** `256k`, `2m`, `10m`, `50m`, `1g`, or a plain byte count: bytes. */
export function parseSize(word) {
  const m = /^\s*(\d+(?:\.\d+)?)\s*([kmg]?)(?:i?b)?\s*$/i.exec(String(word));
  if (!m) throw new Error(`not a size: ${word}`);
  const n = Number(m[1]);
  const unit = { "": 1, k: KiB, m: MiB, g: 1024 * MiB }[m[2].toLowerCase()];
  return Math.round(n * unit);
}

/** Bytes as the tables say them: `256 KiB`, `2 MiB`. */
export function sizeLabel(bytes) {
  if (bytes >= MiB && bytes % MiB === 0) return `${bytes / MiB} MiB`;
  if (bytes >= KiB && bytes % KiB === 0) return `${bytes / KiB} KiB`;
  return `${bytes} B`;
}
