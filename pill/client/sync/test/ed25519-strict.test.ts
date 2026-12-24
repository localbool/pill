// Strict Ed25519 in the vendored tunnel client, as pill-link's relay (`cf/src/auth.ts`) and the Rust side
// (ed25519-dalek's verify_strict, `HubKey::from_bytes`): a hub key or a signature's R that is of small order, not
// canonical (y >= p) or off the curve is refused, and so is an S at or above the group order L. Each is refused
// before WebCrypto, which does not promise to.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  HubKeyMismatchError,
  Initiator,
  TunnelError,
  base64urlDecode,
  base64urlEncode,
  concat,
  decodeHubKey,
  hubIdFromKey,
  isCanonicalScalar,
  isOnCurve,
  isUsableHubKey,
  isUsablePoint,
} from "../src/pill_link/tunnel.js";
import { PILL } from "./hub.js";

const v = JSON.parse(readFileSync(resolve(PILL, "vendor/pill-link/web/test/vectors.json"), "utf8")) as {
  hub_key: string;
  client_ephemeral_secret: string;
  reply: string;
};
const b = base64urlDecode;
const hex = (h: string) => Uint8Array.from(h.match(/../g)!, (x) => parseInt(x, 16));

const P = (1n << 255n) - 19n;
const L = (1n << 252n) + 27742317777372353535851937790883648493n;
const le = (n: bigint) => {
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++, n >>= 8n) out[i] = Number(n & 0xffn);
  return out;
};
const scalar = (bytes: Uint8Array) => {
  let n = 0n;
  for (let i = bytes.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(bytes[i]!);
  return n;
};

/**
 * The small-order encodings: identity, order 2, both order 4 and the four order 8, then the identity and the order-2
 * point again with the sign bit set (`01 00…80`, `ec ff…ff`): the same y, so refused by the masked-y check too.
 */
const SMALL_ORDER = [
  "0100000000000000000000000000000000000000000000000000000000000000",
  "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
  "0000000000000000000000000000000000000000000000000000000000000000",
  "0000000000000000000000000000000000000000000000000000000000000080",
  "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a",
  "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa",
  "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05",
  "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc85",
  "0100000000000000000000000000000000000000000000000000000000000080",
  "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
].map(hex);

/** y >= p: p itself (y = 0 written long), p + 1 (y = 1 written long) and 2^255 - 1. */
const NON_CANONICAL = [le(P), le(P + 1n), le((1n << 255n) - 1n)];

/** The first y below 64 with no x: off the curve. */
function offCurve(): Uint8Array {
  for (let y = 2; y < 64; y++) {
    const candidate = new Uint8Array(32);
    candidate[0] = y;
    if (!isOnCurve(candidate)) return candidate;
  }
  throw new Error("no off-curve y below 64");
}

/** The vectors' reply (MAGIC, kind, hub ephemeral, R, S) with R or S swapped. */
const REPLY = b(v.reply);
const withR = (r: Uint8Array) => concat(REPLY.subarray(0, 37), r, REPLY.subarray(69));
const withS = (s: Uint8Array) => concat(REPLY.subarray(0, 69), s);

const finish = async (reply: Uint8Array) => (await Initiator.create(v.hub_key, b(v.client_ephemeral_secret))).finish(reply);
const mismatch = (e: unknown) => {
  assert.ok(e instanceof HubKeyMismatchError && e instanceof TunnelError, String(e));
  assert.equal(e.code, 4001);
  return true;
};
const badKey = (e: unknown) => {
  assert.ok(e instanceof TunnelError && !(e instanceof HubKeyMismatchError), String(e));
  return true;
};

test("the vectors' key, R and S pass every strict check, and the reply still makes a session", async () => {
  const key = b(v.hub_key);
  assert.ok(isUsablePoint(key) && isOnCurve(key) && isUsableHubKey(key));
  assert.ok(isUsablePoint(REPLY.subarray(37, 69)) && isOnCurve(REPLY.subarray(37, 69)));
  assert.ok(isCanonicalScalar(REPLY.subarray(69)));
  assert.equal(REPLY.length, 101);
  await finish(REPLY);
});

test("a small-order hub key (all eight, and two with the sign bit) is refused before any handshake", async () => {
  for (const point of SMALL_ORDER) {
    assert.equal(isUsablePoint(point), false);
    assert.equal(isUsableHubKey(point), false);
    const key = base64urlEncode(point);
    assert.throws(() => decodeHubKey(key), badKey);
    await assert.rejects(hubIdFromKey(key), badKey);
    await assert.rejects(Initiator.create(key), badKey);
  }
});

test("a hub key with y >= p is refused", async () => {
  for (const point of NON_CANONICAL) {
    assert.equal(isUsablePoint(point), false);
    assert.equal(isOnCurve(point), false);
    assert.throws(() => decodeHubKey(base64urlEncode(point)), badKey);
    await assert.rejects(Initiator.create(base64urlEncode(point)), badKey);
  }
});

test("an off-curve hub key is refused, as Rust's decompression", async () => {
  const off = offCurve();
  assert.equal(isOnCurve(off), false);
  assert.equal(isUsablePoint(off), true, "canonical and not small order: only the curve check refuses it");
  assert.equal(isUsableHubKey(off), false);
  assert.throws(() => decodeHubKey(base64urlEncode(off)), badKey);
  await assert.rejects(Initiator.create(base64urlEncode(off)), badKey);
});

test("on-curve keys match the Rust side's table (crates/protocol/src/ids.rs)", () => {
  const on = [3, 4, 5, 6, 9, 10, 14, 15, 16, 18, 19, 21, 23, 24, 25, 26, 27, 28, 29, 30, 32, 33, 35, 37, 39];
  for (let y = 2; y < 40; y++) {
    const bytes = new Uint8Array(32);
    bytes[0] = y;
    let ok = true;
    try {
      decodeHubKey(base64urlEncode(bytes));
    } catch {
      ok = false;
    }
    assert.equal(ok, on.includes(y), `y = ${y}`);
  }
});

test("WebCrypto's own keys are all on the curve", async () => {
  for (let i = 0; i < 16; i++) {
    const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign"])) as CryptoKeyPair;
    const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
    assert.ok(isUsableHubKey(raw));
    decodeHubKey(base64urlEncode(raw));
  }
});

test("a reply whose R is of small order, not canonical or off the curve is a key mismatch", async () => {
  for (const r of [...SMALL_ORDER, ...NON_CANONICAL, offCurve()]) {
    await assert.rejects(finish(withR(r)), mismatch);
  }
});

test("a reply whose S is at or above L is a key mismatch, though S + L is the same scalar", async () => {
  const s = scalar(REPLY.subarray(69));
  const bumped = s + L;
  assert.ok(bumped < 1n << 256n);
  for (const big of [le(bumped), le(L), le((1n << 256n) - 1n)]) {
    assert.equal(isCanonicalScalar(big), false);
    await assert.rejects(finish(withS(big)), mismatch);
  }
  assert.ok(isCanonicalScalar(le(L - 1n)));
  assert.equal(isCanonicalScalar(new Uint8Array(31)), false);
});

test("finish refuses every bad R and S before WebCrypto is asked, even a lax one that accepts all", async () => {
  const s = scalar(REPLY.subarray(69));
  const bad: [string, Uint8Array][] = [
    ...SMALL_ORDER.map((r, i): [string, Uint8Array] => [`small-order R #${i}`, withR(r)]),
    ...NON_CANONICAL.map((r, i): [string, Uint8Array] => [`R with y >= p #${i}`, withR(r)]),
    ["off-curve R", withR(offCurve())],
    ["S + L", withS(le(s + L))],
    ["S = L", withS(le(L))],
    ["S = 2^256 - 1", withS(le((1n << 256n) - 1n))],
    // R the identity with S = 0: "verifies" under any key for lax verifiers.
    ["identity R, zero S", concat(REPLY.subarray(0, 37), SMALL_ORDER[0]!, new Uint8Array(32))],
  ];
  // 10 small-order R (two with the sign bit), 3 R with y >= p, an off-curve R, 3 S at or above L, identity R with S = 0.
  assert.equal(bad.length, 18);
  // A lax WebCrypto, as a browser's may be: it accepts every signature. Node's own refuses all of these, so without
  // this the test could not tell the strict check in finish() from WebCrypto's (pill-link 9bf8870).
  const subtle = crypto.subtle as SubtleCrypto & { verify: SubtleCrypto["verify"] };
  let verifyCalls = 0;
  Object.defineProperty(subtle, "verify", {
    configurable: true,
    writable: true,
    value: async () => {
      verifyCalls++;
      return true;
    },
  });
  try {
    // Control: the stub is what finish() asks once a signature passes the strict check.
    await finish(REPLY);
    assert.equal(verifyCalls, 1, "the stubbed verify is reached");
    verifyCalls = 0;
    for (const [name, reply] of bad) {
      await assert.rejects(finish(reply), mismatch, name);
    }
    assert.equal(verifyCalls, 0, "every bad signature is refused before WebCrypto is asked");
  } finally {
    delete (subtle as { verify?: unknown }).verify;
  }
  // Restored: the prototype's real verify again.
  assert.equal(Object.hasOwn(crypto.subtle, "verify"), false);
  await finish(REPLY);
});
