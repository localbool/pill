// Rung 4: a file moved by zero-knowledge ephemeral R2 offload instead of the HubRelay tunnel, through the overlay's
// stateless `/v1/blob/<id>/<n>` Worker route (cf-overlay/bench_entry.ts) and workerd's local R2.
//
// The sender seals the file in chunks under a fresh per-file AES-256-GCM key (nonce = 4 zero bytes || u64 chunk
// number; additional data = blob id || u32 chunk number || u32 chunk count, so chunks cannot be reordered, swapped
// between files or cut short) and PUTs each chunk's ciphertext over its own leg. The key, the blob id and each
// chunk's arrival go to the receiver inside the end-to-end tunnel: modelled here as one trip across both relay legs
// (`signalMs`) per chunk. The receiver GETs each chunk over its leg as soon as it hears of it (the Worker deletes it
// as the read ends), opens it, and hashes the file in order. Neither the Worker nor R2 ever sees a key or plaintext.
//
// What workerd's local R2 cannot say: real R2's own latency and per-object throughput. Only the network legs are
// calibrated (the proxy); the R2 numbers are an upper bound on speed and an exact count of billable operations.

import { webcrypto } from "node:crypto";

import { Digest } from "./payload.mjs";

const subtle = webcrypto.subtle;
const MiB = 1024 * 1024;

/** The chunk size for a file of `size`: a quarter of it, from 1 MiB to 16 MiB (pipelined, few billable operations). */
export function chunkBytesFor(size) {
  const quarter = Math.ceil(size / 4 / MiB) * MiB;
  return Math.min(16 * MiB, Math.max(MiB, quarter));
}

function iv(n) {
  const out = new Uint8Array(12);
  new DataView(out.buffer).setBigUint64(4, BigInt(n));
  return out;
}

function aad(id, n, count) {
  const idBytes = new TextEncoder().encode(id);
  const out = new Uint8Array(idBytes.length + 8);
  out.set(idBytes);
  new DataView(out.buffer).setUint32(idBytes.length, n);
  new DataView(out.buffer).setUint32(idBytes.length + 4, count);
  return out;
}

/** A tiny async pool: runs `task(i)` for i in order with at most `most` at once. */
async function pool(count, most, task) {
  let next = 0;
  const workers = Array.from({ length: Math.min(most, count) }, async () => {
    while (next < count) {
      const i = next++;
      await task(i);
    }
  });
  await Promise.all(workers);
}

/**
 * Moves `bytes` from `senderBase` to `receiverBase` (each an `http://host:port` reaching the Worker over that side's
 * proxied leg). `signalMs`: the one-way tunnel trip that tells the receiver of each chunk. Answers timing, integrity
 * and the counts the cost is made from.
 */
export async function r2Transfer(bytes, { senderBase, receiverBase, signalMs, chunkBytes = chunkBytesFor(bytes.length), puts = 3, gets = 3, capMs = 0 }) {
  const t0 = performance.now();
  const rawKey = webcrypto.getRandomValues(new Uint8Array(32));
  const key = await subtle.importKey("raw", rawKey, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
  const id = Buffer.from(webcrypto.getRandomValues(new Uint8Array(16))).toString("hex");
  const count = Math.max(1, Math.ceil(bytes.length / chunkBytes));
  let capped = false;
  const stopped = () => {
    if (capMs > 0 && performance.now() - t0 > capMs) capped = true;
    return capped;
  };

  // Receiver side: chunks heard of (in any order), fetched with at most `gets` at once, hashed in order.
  const opened = new Array(count);
  const digest = new Digest();
  let hashed = 0;
  let firstByte = null;
  const heard = [];
  let wake = null;
  let getsRunning = 0;
  let failure = null;
  let receivedChunks = 0;
  const receiverDone = new Promise((resolve, reject) => {
    const pump = () => {
      if (failure) return reject(failure);
      while (getsRunning < gets && heard.length) {
        const n = heard.shift();
        getsRunning++;
        (async () => {
          const r = await fetch(`${receiverBase}/v1/blob/${id}/${n}`, { cache: "no-store" });
          if (!r.ok) throw new Error(`GET chunk ${n}: ${r.status}`);
          const ct = new Uint8Array(await r.arrayBuffer());
          const pt = new Uint8Array(await subtle.decrypt({ name: "AES-GCM", iv: iv(n), additionalData: aad(id, n, count), tagLength: 128 }, key, ct));
          if (firstByte === null) firstByte = performance.now();
          opened[n] = pt;
          while (hashed < count && opened[hashed]) {
            digest.update(opened[hashed]);
            opened[hashed] = true;
            hashed++;
          }
          receivedChunks++;
        })()
          .catch((e) => {
            failure = e;
          })
          .finally(() => {
            getsRunning--;
            if (hashed === count || (capped && getsRunning === 0 && !heard.length)) resolve();
            else pump();
          });
      }
    };
    wake = pump;
  });

  // Sender side: sealed and PUT with at most `puts` at once; each chunk's arrival told over the tunnel.
  let sentChunks = 0;
  await pool(count, puts, async (n) => {
    if (stopped()) return;
    const plain = bytes.subarray(n * chunkBytes, Math.min(bytes.length, (n + 1) * chunkBytes));
    const ct = new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv: iv(n), additionalData: aad(id, n, count), tagLength: 128 }, key, plain));
    const r = await fetch(`${senderBase}/v1/blob/${id}/${n}`, { method: "PUT", body: ct, headers: { "content-type": "application/octet-stream" } });
    if (r.status !== 201) throw new Error(`PUT chunk ${n}: ${r.status}`);
    await r.arrayBuffer().catch(() => {});
    sentChunks++;
    setTimeout(() => {
      heard.push(n);
      wake?.();
    }, signalMs);
  });
  if (capped && sentChunks === 0) return { wallMs: performance.now() - t0, ttfbMs: null, bytes: 0, capped, sha256: null, size: 0, chunks: count, chunkBytes };
  if (capped) {
    // Stop at what was sent: wait for those reads, report what arrived in order.
    await new Promise((r) => setTimeout(r, signalMs + 1));
  }
  await receiverDone;
  if (failure) throw failure;
  const t1 = performance.now();
  const got = Math.min(bytes.length, hashed * chunkBytes);
  return {
    wallMs: t1 - t0,
    ttfbMs: firstByte === null ? null : firstByte - t0,
    bytes: capped ? got : bytes.length,
    capped,
    sha256: capped ? null : digest.hex(),
    size: capped ? got : digest.size,
    chunks: count,
    chunkBytes,
    sentChunks,
    receivedChunks,
  };
}
