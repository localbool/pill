// The client's JavaScript CPU time, split by what it was spent on, from V8's sampling profiler (`node:inspector`).
//
// Each sample's time goes to the category of the nearest frame on its stack that has one, from the sampled frame up
// toward the root: a builtin (`String.fromCharCode`, `btoa`, `JSON.parse`) counts toward the JavaScript that called it.
//
//   crypto   — the vendored ChaCha20-Poly1305 (`pill_link/chacha20poly1305`), the tunnel's Sealer/Opener and WebCrypto
//   base64   — `base64OfBytes` / `bytesOfBase64` / `base64OfBlob` (attach/transfer), btoa/atob, Buffer base64
//   framing  — the tunnel's fragmenting and reassembly (`pill_link/tunnel`, `sealMessage`, `MessageOpener`), the line's
//              frames (`wire`: encode/decode/inflate, JSON in and out of them), the pacer (`pace`)
//   gc       — V8's garbage collector
//   other    — everything else that ran (the engine, the bench, Node itself); `(idle)` and `(program)` are not counted

import { Session } from "node:inspector/promises";

const CRYPTO_URL = /pill_link\/chacha20poly1305\.[cm]?js$/;
const TUNNEL_URL = /pill_link\/tunnel\.[cm]?js$/;
const WIRE_URL = /\/(wire|frames|pace|line)\.[cm]?js$/;
const TRANSFER_URL = /attach\/transfer\.[cm]?js$/;
const CRYPTO_IN_TUNNEL = /^(seal|open|nonce|Sealer|Opener|hkdf|sha256|finish|create)$/;
const BASE64_FNS = /^(base64OfBytes|bytesOfBase64|base64OfBlob|btoa|atob|toBase64|fromBase64|base64Slice|base64Write|base64urlEncode|base64urlDecode)$/;

/** The category a frame says by itself, or null for one that takes its caller's. */
export function classify(frame) {
  const url = frame.url || "";
  const fn = frame.functionName || "";
  if (fn === "(garbage collector)") return "gc";
  if (fn === "(idle)" || fn === "(program)" || fn === "(root)") return "idle";
  if (CRYPTO_URL.test(url)) return "crypto";
  if (TRANSFER_URL.test(url)) return BASE64_FNS.test(fn) ? "base64" : null;
  if (TUNNEL_URL.test(url)) {
    if (CRYPTO_IN_TUNNEL.test(fn)) return "crypto";
    if (/^base64url/.test(fn)) return "base64";
    return "framing";
  }
  if (WIRE_URL.test(url)) return "framing";
  if (!url) {
    if (BASE64_FNS.test(fn)) return "base64";
    if (/^(encrypt|decrypt|digest|deriveBits|sign|verify|importKey)$/.test(fn)) return "crypto";
    return null;
  }
  return null;
}

/**
 * CPU milliseconds per category from a V8 CPU profile (`Profiler.stop`'s `profile`). A sample whose own frame says
 * nothing takes the category of the nearest caller that does; one with none is `other`.
 */
export function categorize(profile) {
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const parent = new Map();
  for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  const memo = new Map();
  const categoryOf = (id) => {
    if (memo.has(id)) return memo.get(id);
    const node = byId.get(id);
    let cat = node ? classify(node.callFrame) : null;
    if (cat === null) {
      const up = parent.get(id);
      cat = up === undefined ? "other" : categoryOf(up);
      // A builtin under nothing that names it is plain work.
      if (cat === "idle" && node && node.callFrame.functionName !== "(idle)" && node.callFrame.functionName !== "(program)") cat = "other";
    }
    memo.set(id, cat);
    return cat;
  };
  const out = { crypto_ms: 0, base64_ms: 0, framing_ms: 0, gc_ms: 0, other_ms: 0, sampled_ms: 0 };
  const samples = profile.samples ?? [];
  const deltas = profile.timeDeltas ?? [];
  for (let i = 0; i < samples.length; i++) {
    // timeDeltas[i] is the time since the sample before; the time of sample i is credited to sample i.
    const us = Math.max(0, deltas[i + 1] ?? deltas[i] ?? 0);
    const cat = categoryOf(samples[i]);
    if (cat === "idle") continue;
    const ms = us / 1000;
    out.sampled_ms += ms;
    out[`${cat}_ms`] = (out[`${cat}_ms`] ?? 0) + ms;
  }
  for (const k of Object.keys(out)) out[k] = Math.round(out[k] * 10) / 10;
  return out;
}

/** The profiler on this thread: `start()`, then `stop()` gives the split and the process's CPU (user + system). */
export class CpuProbe {
  constructor(intervalUs = 500) {
    this.intervalUs = intervalUs;
    this.session = null;
  }
  async start() {
    if (!this.session) {
      this.session = new Session();
      this.session.connect();
      await this.session.post("Profiler.enable");
      await this.session.post("Profiler.setSamplingInterval", { interval: this.intervalUs });
    }
    this.cpu0 = process.cpuUsage();
    await this.session.post("Profiler.start");
  }
  async stop() {
    const { profile } = await this.session.post("Profiler.stop");
    const cpu = process.cpuUsage(this.cpu0);
    return { ...categorize(profile), process_cpu_ms: Math.round((cpu.user + cpu.system) / 100) / 10 };
  }
  async close() {
    if (this.session) {
      await this.session.post("Profiler.disable").catch(() => {});
      this.session.disconnect();
      this.session = null;
    }
  }
}
