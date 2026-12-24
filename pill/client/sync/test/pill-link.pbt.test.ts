// Property tests (anomalyco/tear, `@anomaly/tear/pbt` under `node:test`) of the vendored pill.link client
// (`src/pill_link`): its ChaCha20-Poly1305 and the tunnel's pure parts. Each rule holds for every input drawn: a seal
// opens to what was sealed at every length (block edges among them), is byte for byte node:crypto's, and any bit
// altered, or a seal cut or lengthened, does not open; base64url is Buffer's; a close reason stays within 123 UTF-8
// bytes without cutting a character; origins come out canonical; a message sealed in fragments (version 1, and
// version 2 in AES-GCM) comes back whole, and a frame flipped, cut, repeated, swapped, dropped or of an unknown kind
// fails the session at that frame and every frame after; a message past its bound is refused; a point or scalar that
// is not strict Ed25519 is refused. A failure shrinks to a minimal input and prints a `PBT_REPLAY=tpbt2_…` command that
// reruns it alone. No hub, no relay, no browser: `npm run test:pbt`.

import assert from "node:assert/strict";
import { createCipheriv, createDecipheriv } from "node:crypto";
import { test } from "node:test";

import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/node";

import { open, seal } from "../src/pill_link/chacha20poly1305.js";
import {
  DEFAULT_MAX_MESSAGE,
  KIND_CLOSE,
  KIND_FINAL,
  KIND_MORE,
  MAX_FRAGMENT,
  MAX_FRAGMENT_V2,
  MAX_REASON,
  MAGIC_V2,
  MAX_SEALED,
  MessageOpener,
  Opener,
  PillLinkTunnel,
  Sealer,
  TunnelError,
  base64urlDecode,
  base64urlEncode,
  canonicalOrigin,
  concat,
  decodeHubKey,
  hubIdFromKey,
  isCanonicalScalar,
  isOnCurve,
  isUsableHubKey,
  isUsablePoint,
  sanitizeReason,
  sealMessage,
  sealMessageAsync,
  tunnelUrl,
} from "../src/pill_link/tunnel.js";
import type { Opened, TunnelEvent } from "../src/pill_link/tunnel.js";

type Bytes = Uint8Array<ArrayBuffer>;
const encoder = new TextEncoder();
/** A UTF-8 decoder that keeps a leading U+FEFF (the default one drops it as a byte order mark). */
const asIs = new TextDecoder("utf-8", { ignoreBOM: true });

// ------------------------------------------------------------------ helpers

/** `length` bytes from a seed (xorshift32): long inputs without drawing each byte. */
function seeded(seed: number, length: number): Bytes {
  const out = new Uint8Array(length);
  let x = seed | 0 || 0x2545f491;
  for (let i = 0; i < length; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    out[i] = x & 0xff;
  }
  return out;
}

/** `bytes` with bit `bit` of byte `at` flipped, in a copy. */
function flipped(bytes: Uint8Array, at: number, bit: number): Bytes {
  const out = new Uint8Array(bytes);
  out[at] = out[at]! ^ (1 << bit);
  return out;
}

/** Throws a TunnelError (and nothing else). */
function isTunnelError(e: unknown): boolean {
  assert.ok(e instanceof TunnelError, `threw ${String(e)}, not TunnelError`);
  return true;
}

function aesKey(raw: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", new Uint8Array(raw), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

const seed = gen.int({ min: 0, max: 0x7fffffff });
const key32 = gen.bytes({ minLength: 32, maxLength: 32 });
const nonce12 = gen.bytes({ minLength: 12, maxLength: 12 });

/** A fixed key and nonce for the pinned examples (`.example`), which run on every run before anything drawn. */
const PIN_KEY = new Uint8Array(32).fill(0x42);
const PIN_NONCE = new Uint8Array(12).fill(0x07);
const NO_AAD = new Uint8Array(0);

// ------------------------------------------------------------------ chacha20poly1305.ts

/** Lengths with ChaCha20's 64-byte blocks and Poly1305's 16-byte blocks at their edges, and a wide range. */
const aeadLength = gen.oneOf(
  gen.int({ min: 0, max: 17 }),
  gen.int({ min: 60, max: 68 }),
  gen.int({ min: 124, max: 132 }),
  gen.constantFrom(4095, 4096, 4097),
  gen.int({ min: 0, max: 4200 }),
);

propTest(
  "chacha20poly1305: open(seal(p)) is p at every length (block edges 63/64/65, 4096 +- 1 among them) under any AAD, and a seal is 16 bytes longer",
  property(key32, nonce12, aeadLength, seed, gen.bytes({ maxLength: 80 }), (key, nonce, length, s, aad, cx) => {
    cx.collect(length < 64 ? "under one block" : length <= 4096 ? "to 4 KiB" : "past 4 KiB");
    const plaintext = seeded(s, length);
    const sealed = seal(key, nonce, plaintext, aad);
    assert.equal(sealed.length, length + 16, "ciphertext and a 16-byte tag");
    assert.deepEqual(open(key, nonce, sealed, aad), plaintext, "opens to the plaintext");
    // Sealing is a function of its inputs: again, the same bytes (no state kept between calls).
    assert.deepEqual(seal(key, nonce, plaintext, aad), sealed, "the same seal twice");
  })
    // ChaCha20's 64-byte block edge, on every run: one byte short, exactly one block, one byte into the next.
    .example([PIN_KEY, PIN_NONCE, 63, 1, NO_AAD])
    .example([PIN_KEY, PIN_NONCE, 64, 1, NO_AAD])
    .example([PIN_KEY, PIN_NONCE, 65, 1, NO_AAD]),
);

propTest(
  "chacha20poly1305: seal is byte for byte node:crypto's chacha20-poly1305 (ciphertext, then the 16-byte tag), and node opens it",
  property(key32, nonce12, aeadLength, seed, gen.bytes({ maxLength: 80 }), (key, nonce, length, s, aad) => {
    const plaintext = seeded(s, length);
    const sealed = seal(key, nonce, plaintext, aad);
    const cipher = createCipheriv("chacha20-poly1305", key, nonce, { authTagLength: 16 });
    cipher.setAAD(aad, { plaintextLength: length });
    const want = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
    assert.deepEqual(sealed, new Uint8Array(want), "node's bytes");
    const decipher = createDecipheriv("chacha20-poly1305", key, nonce, { authTagLength: 16 });
    decipher.setAAD(aad, { plaintextLength: length });
    decipher.setAuthTag(sealed.subarray(length));
    assert.deepEqual(new Uint8Array(Buffer.concat([decipher.update(sealed.subarray(0, length)), decipher.final()])), plaintext, "node opens it");
  })
    .example([PIN_KEY, PIN_NONCE, 63, 2, new Uint8Array([1, 2, 3])])
    .example([PIN_KEY, PIN_NONCE, 64, 2, new Uint8Array([1, 2, 3])])
    .example([PIN_KEY, PIN_NONCE, 65, 2, new Uint8Array([1, 2, 3])]),
);

propTest(
  "chacha20poly1305: a bit flipped in the ciphertext, tag, nonce, AAD or key, or the seal cut or lengthened, opens to null",
  property(
    key32,
    nonce12,
    aeadLength,
    seed,
    gen.bytes({ maxLength: 40 }),
    gen.constantFrom("ciphertext", "tag", "nonce", "aad", "key", "cut", "lengthen"),
    gen.int({ min: 0, max: 1 << 20 }),
    gen.int({ min: 0, max: 7 }),
    (key, nonce, length, s, aad, where, at, bit, cx) => {
      cx.collect(where);
      const plaintext = seeded(s, length);
      const sealed = seal(key, nonce, plaintext, aad);
      let result: Uint8Array | null;
      if (where === "ciphertext" && length > 0) result = open(key, nonce, flipped(sealed, at % length, bit), aad);
      else if (where === "tag" || where === "ciphertext") result = open(key, nonce, flipped(sealed, length + (at % 16), bit), aad);
      else if (where === "nonce") result = open(key, flipped(nonce, at % 12, bit), sealed, aad);
      else if (where === "aad") result = open(key, nonce, sealed, aad.length > 0 ? flipped(aad, at % aad.length, bit) : new Uint8Array([at & 0xff]));
      else if (where === "key") result = open(flipped(key, at % 32, bit), nonce, sealed, aad);
      else if (where === "cut") result = open(key, nonce, sealed.subarray(0, at % sealed.length), aad);
      else result = open(key, nonce, concat(sealed, new Uint8Array([at & 0xff])), aad);
      assert.equal(result, null, `${where} altered`);
      // The seal itself still opens: nothing it was given was changed in place.
      assert.deepEqual(open(key, nonce, sealed, aad), plaintext);
    },
  ),
);

const BAD_KEY = /the key must be 32 bytes/;
const BAD_NONCE = /the nonce must be 12 bytes/;

propTest(
  "chacha20poly1305: a key that is not 32 bytes throws the key's error, a good key with a nonce that is not 12 the nonce's, sealing and opening alike",
  property(gen.oneOf(gen.bytes({ maxLength: 48 }), key32), gen.oneOf(gen.bytes({ maxLength: 24 }), nonce12), (key, nonce, cx) => {
    cx.assume(key.length !== 32 || nonce.length !== 12);
    // The key is checked first: a bad key is its error whatever the nonce; only a good key gets to the nonce's.
    const want = key.length !== 32 ? BAD_KEY : BAD_NONCE;
    const not = key.length !== 32 ? BAD_NONCE : BAD_KEY;
    cx.collect(key.length !== 32 ? "bad key" : "good key, bad nonce");
    for (const [what, run] of [
      ["seal", () => seal(key, nonce, new Uint8Array(3), NO_AAD)],
      ["open", () => open(key, nonce, new Uint8Array(19), NO_AAD)],
    ] as const) {
      assert.throws(run, (e: unknown) => {
        const message = (e as Error).message;
        assert.match(message, want, `${what}: key ${key.length}, nonce ${nonce.length}`);
        assert.doesNotMatch(message, not, `${what}: not the other's error`);
        return true;
      });
    }
  })
    // A valid 32-byte key with a nonce one byte short, one byte long and empty: the nonce's error, never the key's.
    .example([PIN_KEY, new Uint8Array(11)])
    .example([PIN_KEY, new Uint8Array(13)])
    .example([PIN_KEY, new Uint8Array(0)])
    // A bad key with a good nonce, and both bad: the key's.
    .example([new Uint8Array(31), PIN_NONCE])
    .example([new Uint8Array(33), new Uint8Array(11)]),
);

test("pill.link constants: literally the Rust side's (close.rs MAX_REASON = 123, crypto/lib.rs DEFAULT_MAX_MESSAGE = 16 MiB)", () => {
  // Literals, not the module's own names: a change on this side alone fails here.
  assert.equal(MAX_REASON, 123, "MAX_REASON (pill/vendor/pill-link/crates/protocol/src/close.rs:34)");
  assert.equal(DEFAULT_MAX_MESSAGE, 16 * 1024 * 1024, "DEFAULT_MAX_MESSAGE (pill/vendor/pill-link/crates/crypto/src/lib.rs:115)");
  assert.equal(DEFAULT_MAX_MESSAGE, 16_777_216, "DEFAULT_MAX_MESSAGE in bytes");
  assert.equal(MAX_FRAGMENT, 16_384, "MAX_FRAGMENT (pill/vendor/pill-link/crates/crypto/src/lib.rs:105)");
  assert.equal(MAX_FRAGMENT_V2, 524_288, "MAX_FRAGMENT_V2 (pill/vendor/pill-link/crates/crypto/src/lib.rs:99)");
});

// ------------------------------------------------------------------ tunnel.ts: encodings

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

propTest(
  "base64urlEncode: Buffer's unpadded base64url, and base64urlDecode gives back the bytes",
  property(gen.oneOf(gen.bytes({ maxLength: 64 }), gen.int({ min: 0, max: 3000 }).map((size) => seeded(size * 7919, size))), (bytes) => {
    const text = base64urlEncode(bytes);
    assert.equal(text, Buffer.from(bytes).toString("base64url"), "Buffer's text");
    assert.match(text, /^[A-Za-z0-9_-]*$/, "no padding, no + or /");
    assert.deepEqual(base64urlDecode(text), new Uint8Array(bytes), "round-trips");
  }),
);

propTest(
  "base64urlDecode: any text of the alphabet decodes as Buffer does unless its length is 1 mod 4; any other character is TunnelError",
  property(
    gen.stringOf(gen.constantFrom(...ALPHABET), { maxLength: 40 }),
    gen.constantFrom("+", "/", "=", " ", ".", "\n", "é", "%"),
    gen.int({ min: 0, max: 64 }),
    (text, bad, at, cx) => {
      if (text.length % 4 === 1) {
        cx.collect("length 1 mod 4");
        assert.throws(() => base64urlDecode(text), isTunnelError, `${JSON.stringify(text)}: length ${text.length}`);
      } else {
        cx.collect("decodes");
        assert.deepEqual(base64urlDecode(text), new Uint8Array(Buffer.from(text, "base64url")), JSON.stringify(text));
      }
      const i = at % (text.length + 1);
      const spoilt = text.slice(0, i) + bad + text.slice(i);
      assert.throws(() => base64urlDecode(spoilt), isTunnelError, JSON.stringify(spoilt));
    },
  ),
);

/** A character a close reason drops: C0 controls, DEL and C1 controls. */
function isControl(c: string): boolean {
  const code = c.codePointAt(0) ?? 0;
  return code <= 0x1f || (code >= 0x7f && code <= 0x9f);
}

/** Reasons of any Unicode scalars, long ones too, with controls and multi-byte characters mixed in. */
const reason = gen.oneOf(
  gen.string({ maxLength: 64 }),
  // A leading U+FEFF, which a default TextDecoder would drop as a byte order mark.
  gen.string({ maxLength: 16 }).map((s) => "\uFEFF" + s),
  gen.tuple(gen.int({ min: 0, max: 130 }), gen.string({ maxLength: 48 })).map(([pad, s]) => "a".repeat(pad) + s),
  gen.stringOf(gen.oneOf(gen.char(), gen.constantFrom("\u0000", "\n", "\u001f", "\u007f", "\u0080", "\u009f", "é", "€", "😀", "a")), {
    minLength: 30,
    maxLength: 140,
  }),
);

propTest(
  "sanitizeReason: the reason without controls, cut to at most 123 UTF-8 bytes at a character's end, as long as fits, and valid UTF-8",
  property(reason, (input, cx) => {
    const out = sanitizeReason(input);
    const kept = [...input].filter((c) => !isControl(c)).join("");
    const size = encoder.encode(out).length;
    cx.collect(out.length < kept.length ? "cut" : "whole");
    assert.ok(size <= MAX_REASON, `${size} bytes`);
    assert.ok(![...out].some(isControl), "no control characters");
    assert.ok(kept.startsWith(out), "a prefix of the reason without its controls");
    assert.equal(asIs.decode(encoder.encode(out)), out, "valid UTF-8: no half of a surrogate pair, nothing replaced by U+FFFD");
    const next = [...kept.slice(out.length)][0];
    if (next !== undefined) assert.ok(size + encoder.encode(next).length > MAX_REASON, `the next character ${JSON.stringify(next)} would have fit`);
  }),
);

propTest(
  "sanitizeReason: even with lone surrogates, at most 123 bytes once encoded, and a prefix of the reason without controls",
  property(gen.oneOf(gen.wtf16String({ maxLength: 64 }), gen.wtf16String({ minLength: 40, maxLength: 160 })), (input) => {
    const out = sanitizeReason(input);
    assert.ok(encoder.encode(out).length <= MAX_REASON, `${encoder.encode(out).length} bytes`);
    assert.ok([...input].filter((c) => !isControl(c)).join("").startsWith(out), "a prefix");
  }),
);

/** A close reason as `close()` sends it, and as `MessageOpener` must read it back (a leading U+FEFF included). */
function closeReason(why: string): string {
  return sanitizeReason(why);
}

// ------------------------------------------------------------------ tunnel.ts: origins

const label = gen.string({ charset: "alphanumeric", minLength: 1, maxLength: 10 });
const host = gen.oneOf(
  gen.array(label, { minLength: 1, maxLength: 4 }).map((labels) => labels.join(".")),
  gen.constantFrom("[::1]", "[2001:DB8::1]", "[fe80::1:2]", "127.0.0.1", "my-host_1.Example"),
);
const scheme = gen.constantFrom("http", "https", "ws", "wss", "HTTP", "Https", "WSS", "wS");
const port = gen.option(gen.oneOf(gen.int({ min: 1, max: 65535 }), gen.constantFrom(80, 443)), { nil: undefined });
const after = gen.constantFrom("", "/", "/a/b", "?q=1", "#frag", "/x?y#z", "\\x");
const space = gen.constantFrom("", " ", "\t ");

/** An origin as written, and what it is once canonical. */
const origin = gen
  .record({ scheme, host, port, zeros: gen.int({ min: 0, max: 2 }), after, before: space, end: space })
  .map(({ scheme, host, port, zeros, after, before, end }) => {
    const secure = /^(https|wss)$/i.test(scheme);
    const portText = port === undefined ? "" : `:${String(port).length + zeros <= 5 ? "0".repeat(zeros) : ""}${port}`;
    const suffix = port === undefined || port === (secure ? 443 : 80) ? "" : `:${port}`;
    return {
      written: `${before}${scheme}://${host}${portText}${after}${end}`,
      canonical: `${secure ? "https" : "http"}://${host.toLowerCase()}${suffix}`,
    };
  });

const hubId = gen.stringOf(gen.constantFrom(..."abcdefghijklmnopqrstuvwxyz234567"), { minLength: 32, maxLength: 32 });

propTest(
  "canonicalOrigin: http or https, the host lower-cased, a default port dropped, nothing after the host; canonical again is itself",
  property(origin, ({ written, canonical }) => {
    assert.equal(canonicalOrigin(written), canonical, JSON.stringify(written));
    assert.equal(canonicalOrigin(canonical), canonical, "idempotent");
  }),
);

propTest(
  "tunnelUrl: a relay (with a base path and any trailing slashes) as ws(s)://…/v1/tunnel/<hub id>",
  property(origin, gen.array(label, { maxLength: 2 }), gen.int({ min: 0, max: 3 }), space, hubId, ({ canonical }, path, slashes, pad, id) => {
    const base = path.map((p) => `/${p}`).join("");
    const ws = canonical.replace(/^https:/, "wss:").replace(/^http:/, "ws:");
    assert.equal(tunnelUrl(`${pad}${canonical}${base}${"/".repeat(slashes)}${pad}`, id), `${ws}${base}/v1/tunnel/${id}`);
  }),
);

propTest(
  "canonicalOrigin: user info, a port outside 1..65535 or past 5 digits, another scheme or none is TunnelError",
  property(
    scheme,
    host,
    label,
    gen.oneOf(gen.constant("0"), gen.int({ min: 65536, max: 99999 }).map(String), gen.constantFrom("000443", "8o", "-1", "")),
    gen.constantFrom("ftp", "file", "httpx", "wss2", "", "h ttp"),
    (sch, h, user, badPort, other) => {
      assert.throws(() => canonicalOrigin(`${sch}://${user}@${h}`), isTunnelError, "user info");
      assert.throws(() => canonicalOrigin(`${sch}://${h}:${badPort}`), isTunnelError, `port ${JSON.stringify(badPort)}`);
      assert.throws(() => canonicalOrigin(`${other}://${h}`), isTunnelError, `scheme ${JSON.stringify(other)}`);
      assert.throws(() => canonicalOrigin(h), isTunnelError, "no scheme");
    },
  ),
);

// ------------------------------------------------------------------ tunnel.ts: messages, version 1

/** Message lengths at 16 KiB fragment edges (one, two fragments) and across three. */
const v1Length = gen.oneOf(
  gen.int({ min: 0, max: 64 }),
  gen.int({ min: MAX_FRAGMENT - 2, max: MAX_FRAGMENT + 2 }),
  gen.int({ min: 2 * MAX_FRAGMENT - 2, max: 2 * MAX_FRAGMENT + 2 }),
  gen.int({ min: 0, max: 3 * MAX_FRAGMENT + 5 }),
);

propTest(
  "sealMessage/MessageOpener (version 1): messages in 16 KiB fragments come back whole, in order, then a close with its reason",
  { maxRuns: 60 },
  property(key32, gen.array(gen.tuple(v1Length, seed), { minLength: 1, maxLength: 3 }), gen.option(reason), (raw, drawn, closeWith, cx) => {
    const sealer = new Sealer(raw);
    const opener = new MessageOpener(new Opener(raw));
    for (const [length, s] of drawn) {
      cx.collect(length <= MAX_FRAGMENT ? "one fragment" : "fragments");
      const message = seeded(s, length);
      const frames = sealMessage(sealer, message);
      assert.equal(frames.length, Math.max(1, Math.ceil(length / MAX_FRAGMENT)), `${length} bytes in fragments`);
      frames.forEach((frame, j) => {
        assert.ok(frame.length <= MAX_SEALED, `frame ${j}: ${frame.length} bytes`);
        const event = opener.push(frame);
        if (j < frames.length - 1) assert.equal(event, null, `frame ${j} of ${frames.length}: not whole yet`);
        else assert.deepEqual(event, { type: "message", data: message }, "whole at its last frame");
      });
    }
    if (closeWith !== null) {
      const said = closeReason(closeWith);
      assert.deepEqual(opener.push(sealer.seal(KIND_CLOSE, encoder.encode(said))), { type: "close", reason: said });
      assert.throws(() => opener.push(sealer.seal(KIND_FINAL, new Uint8Array(1))), isTunnelError, "nothing after a close");
    }
  }),
);

propTest(
  "MessageOpener (version 1): a close in the middle of a message ends it there with its reason; what came before it is dropped",
  property(key32, gen.int({ min: 1, max: 64 }), gen.int({ min: 0, max: 5 }), seed, reason, (raw, fragment, more, s, why) => {
    const sealer = new Sealer(raw, null, fragment);
    const opener = new MessageOpener(new Opener(raw, null, fragment));
    for (let j = 0; j < more; j++) assert.equal(opener.push(sealer.seal(KIND_MORE, seeded(s + j, fragment))), null, `piece ${j}`);
    const said = closeReason(why);
    const close = encoder.encode(said);
    if (close.length > fragment) {
      assert.throws(() => sealer.seal(KIND_CLOSE, close), isTunnelError, "a close reason longer than a fragment does not seal");
      return;
    }
    assert.deepEqual(opener.push(sealer.seal(KIND_CLOSE, close)), { type: "close", reason: said });
    assert.throws(() => opener.push(sealer.seal(KIND_FINAL, new Uint8Array(0))), isTunnelError, "closed");
  }),
);

/** One way a frame on its way can be wrong. */
const fault = gen.constantFrom("flip", "cut", "duplicate", "swap", "drop", "kind");
type Fault = "flip" | "cut" | "duplicate" | "swap" | "drop" | "kind";

/**
 * `frames` with `what` done at frame `at % length`, and the index of the first frame that must fail to open (null:
 * none fails, the message is cut short). `reseal(i, kind)` seals frame `i`'s data again under its own nonce with
 * another kind.
 */
async function spoil(
  frames: Uint8Array[],
  what: Fault,
  at: number,
  bit: number,
  reseal: (i: number, kind: number) => Promise<Uint8Array>,
  kind: number,
): Promise<{ sent: Uint8Array[]; failsAt: number | null }> {
  const last = frames.length - 1;
  const i = at % frames.length;
  const frame = frames[i]!;
  switch (what) {
    case "flip":
      return { sent: frames.map((f, j) => (j === i ? flipped(f, (at >>> 3) % f.length, bit) : f)), failsAt: i };
    case "cut":
      return { sent: frames.map((f, j) => (j === i ? f.subarray(0, (at >>> 3) % f.length) : f)), failsAt: i };
    case "duplicate":
      return { sent: [...frames.slice(0, i + 1), frame, ...frames.slice(i + 1)], failsAt: i + 1 };
    case "swap": {
      const k = at % Math.max(1, last);
      const sent = frames.slice();
      [sent[k], sent[k + 1]] = [frames[k + 1]!, frames[k]!];
      return { sent, failsAt: k };
    }
    case "drop":
      return { sent: frames.filter((_, j) => j !== i), failsAt: i === last ? null : i };
    case "kind": {
      const bad = await reseal(i, kind);
      return { sent: frames.map((f, j) => (j === i ? bad : f)), failsAt: i };
    }
  }
}

/**
 * Feeds `sent` one frame at a time: every frame before `failsAt` opens (nothing whole until the message's last frame,
 * then the message itself), the one at `failsAt` fails with TunnelError, and so does every frame after it. When the
 * last frame was dropped (`failsAt` null), nothing came whole, and `after` (the next frame its sealer seals, under the
 * dropped frame's successor's nonce) is refused where the dropped one was due: a message is never cut short silently,
 * even a one-frame message whose only frame was dropped (nothing else was fed then).
 */
async function feed(
  step: (frame: Uint8Array) => Promise<TunnelEvent | null>,
  sent: Uint8Array[],
  failsAt: number | null,
  message: Uint8Array,
  last: number,
  after: () => Promise<Uint8Array>,
) {
  for (let j = 0; j < sent.length; j++) {
    if (failsAt !== null && j >= failsAt) {
      await assert.rejects(step(sent[j]!), isTunnelError, j === failsAt ? `frame ${j} is refused` : `frame ${j}, after the refused one`);
      continue;
    }
    const event = await step(sent[j]!);
    if (j === last) assert.deepEqual(event, { type: "message", data: message }, `frame ${j}: the message, whole`);
    else assert.equal(event, null, `frame ${j}: nothing whole yet`);
  }
  if (failsAt === null) {
    assert.equal(sent.length, last, "the last frame dropped: one frame fewer");
    const next = await after();
    await assert.rejects(step(next), isTunnelError, `the last frame dropped (${last + 1} frames): the frame after it is refused`);
    await assert.rejects(step(next), isTunnelError, "and the session stays over");
  }
}

propTest(
  "MessageOpener (version 1): a frame flipped, cut, repeated, swapped, dropped or of an unknown kind fails at that frame and every one after; a dropped last frame gives nothing",
  property(
    key32,
    gen.int({ min: 1, max: 64 }),
    gen.int({ min: 0, max: 300 }),
    seed,
    fault,
    gen.int({ min: 0, max: 1 << 20 }),
    gen.int({ min: 0, max: 7 }),
    gen.int({ min: KIND_CLOSE + 1, max: 255 }),
    async (raw, fragment, length, s, what, at, bit, kind, cx) => {
      const message = seeded(s, length);
      const sealer = new Sealer(raw, null, fragment);
      const frames = sealMessage(sealer, message);
      cx.assume(what !== "swap" || frames.length >= 2);
      cx.collect(what === "drop" && frames.length === 1 ? "drop (the only frame)" : what);
      const reseal = async (i: number, k: number) => {
        // Frame i's data, sealed again under its own nonce (the i-th) with kind k.
        const peek = new Opener(raw, null, fragment);
        const again = new Sealer(raw, null, fragment);
        let out: Uint8Array = new Uint8Array(0);
        for (let j = 0; j <= i; j++) {
          const { kind: was, data } = peek.open(frames[j]!);
          out = again.seal(j === i ? k : was, data);
        }
        return out;
      };
      const { sent, failsAt } = await spoil(frames, what, at, bit, reseal, kind);
      const opener = new MessageOpener(new Opener(raw, null, fragment));
      const after = async () => sealer.seal(KIND_FINAL, seeded(s + 1, Math.min(fragment, 3)));
      await feed(async (frame) => opener.push(frame), sent, failsAt, message, frames.length - 1, after);
    },
  )
    // A one-frame message whose only frame is dropped: nothing is fed, so only the frame after it can say so.
    .example([PIN_KEY, 16, 5, 1, "drop", 0, 0, KIND_CLOSE + 1]),
);

propTest(
  "MessageOpener: a message of `maxMessage` bytes or fewer comes back whole; one byte more fails at the fragment that passes it, and the opener is closed",
  property(key32, gen.int({ min: 1, max: 64 }), gen.int({ min: 0, max: 300 }), gen.int({ min: -3, max: 3 }), seed, (raw, fragment, length, d, s, cx) => {
    const most = Math.max(0, length + d);
    cx.collect(length <= most ? "fits" : "too large");
    const message = seeded(s, length);
    const sealer = new Sealer(raw, null, fragment);
    const frames = sealMessage(sealer, message);
    const opener = new MessageOpener(new Opener(raw, null, fragment), most);
    let had = 0;
    let refused = false;
    frames.forEach((frame, j) => {
      had += Math.min(fragment, length - j * fragment);
      if (refused) {
        assert.throws(() => opener.push(frame), isTunnelError, "closed after the refusal");
      } else if (had > most) {
        assert.throws(() => opener.push(frame), /message too large/, `frame ${j} passes ${most} bytes`);
        refused = true;
      } else {
        const event = opener.push(frame);
        assert.deepEqual(event, j === frames.length - 1 ? { type: "message", data: message } : null, `frame ${j}`);
      }
    });
    assert.equal(refused, length > most, "refused exactly when the message is past its bound");
    if (refused) assert.throws(() => opener.push(sealer.seal(KIND_FINAL, new Uint8Array(0))), isTunnelError, "and stays closed");
  }),
);

propTest(
  "MessageOpener: DEFAULT_MAX_MESSAGE (16 MiB) bytes in fragments are taken whole; a byte more is refused",
  { maxRuns: 16 },
  property(gen.int({ min: -3, max: 3 }), gen.constantFrom(1 << 20, MAX_FRAGMENT_V2, 3 * MAX_FRAGMENT_V2 + 7), (d, piece) => {
    const total = DEFAULT_MAX_MESSAGE + d;
    const block = new Uint8Array(piece);
    const opener = new MessageOpener(new Opener(new Uint8Array(32)));
    let had = 0;
    let event: TunnelEvent | null = null;
    let refused = false;
    for (let at = 0; at < total && !refused; at += piece) {
      const data = block.subarray(0, Math.min(piece, total - at));
      had += data.length;
      const opened: Opened = { kind: at + piece >= total ? KIND_FINAL : KIND_MORE, data };
      if (had > DEFAULT_MAX_MESSAGE) {
        assert.throws(() => opener.accept(opened), /message too large/, `at ${had} bytes`);
        refused = true;
      } else event = opener.accept(opened);
    }
    assert.equal(refused, total > DEFAULT_MAX_MESSAGE);
    if (refused) assert.throws(() => opener.accept({ kind: KIND_FINAL, data: new Uint8Array(0) }), isTunnelError, "closed");
    else {
      assert.equal(event?.type, "message");
      assert.equal(event?.type === "message" ? event.data.length : -1, total);
    }
  }),
);

propTest(
  "Sealer/Opener: a fragment past maxFragment is refused without spending a nonce, and a frame past it does not open",
  property(key32, gen.int({ min: 1, max: 64 }), seed, async (raw, fragment, s) => {
    const sealer = new Sealer(raw, null, fragment);
    assert.throws(() => sealer.seal(KIND_FINAL, seeded(s, fragment + 1)), isTunnelError, "too large to seal");
    // No nonce was spent: the next frame is the first, and opens as such.
    const first = sealer.seal(KIND_FINAL, seeded(s, fragment));
    assert.deepEqual(new Opener(raw, null, fragment).open(first), { kind: KIND_FINAL, data: seeded(s, fragment) });
    // A frame sealed for a larger fragment (under nonce 0, so its seal is good) is too large to open.
    const large = new Sealer(raw, null, fragment + 1).seal(KIND_FINAL, seeded(s, fragment + 1));
    const opener = new Opener(raw, null, fragment);
    assert.throws(() => opener.open(large), isTunnelError, "too large to open");
    assert.throws(() => opener.open(first), isTunnelError, "and the session is over");

    const aes = await aesKey(raw);
    await assert.rejects(new Sealer(raw, aes, fragment).sealAsync(KIND_FINAL, seeded(s, fragment + 1)), isTunnelError, "version 2: too large to seal");
    const large2 = await new Sealer(raw, aes, fragment + 1).sealAsync(KIND_FINAL, seeded(s, fragment + 1));
    await assert.rejects(new Opener(raw, aes, fragment).openAsync(large2), isTunnelError, "version 2: too large to open");
  })
    // Version 2's own edge: MAX_FRAGMENT_V2 bytes under a MAX_FRAGMENT_V2 - 1 bound, MAX_FRAGMENT_V2 + 1 under its own.
    .example([PIN_KEY, MAX_FRAGMENT_V2 - 1, 5])
    .example([PIN_KEY, MAX_FRAGMENT_V2, 5]),
);

// ------------------------------------------------------------------ tunnel.ts: messages, version 2

/** Fragment sizes a hub may agree to: 16 KiB to 512 KiB. */
const v2Fragment = gen.constantFrom(MAX_FRAGMENT, MAX_FRAGMENT + 1, 65_536, 262_144, MAX_FRAGMENT_V2 - 1, MAX_FRAGMENT_V2);

propTest(
  "sealMessageAsync/openAsync (version 2): a message at any agreed fragment's edges comes back whole, then a close; v1 calls are refused",
  { maxRuns: 30 },
  property(key32, v2Fragment, gen.int({ min: 0, max: 2 }), gen.int({ min: -2, max: 2 }), seed, reason, async (raw, fragment, whole, d, s, why, cx) => {
    const length = Math.max(0, whole * fragment + d);
    cx.collect(`${fragment === MAX_FRAGMENT_V2 ? "512 KiB" : "other"} fragment, ${Math.max(1, Math.ceil(length / fragment))} frames`);
    const aes = await aesKey(raw);
    const sealer = new Sealer(raw, aes, fragment);
    const opener = new Opener(raw, aes, fragment);
    const message = seeded(s, length);
    const frames = await Promise.all(sealMessageAsync(sealer, message));
    assert.equal(frames.length, Math.max(1, Math.ceil(length / fragment)), `${length} bytes in ${fragment}-byte fragments`);
    for (const frame of frames) assert.ok(frame.length <= 1 + fragment + 16, `${frame.length} bytes`);
    // Opened as the tunnel's inbox does: every frame's opening started at once, in order, each taken in turn.
    const opening = frames.map((frame) => opener.openAsync(frame));
    const messages = new MessageOpener(opener);
    for (let j = 0; j < opening.length; j++) {
      const event = messages.accept(await opening[j]!);
      assert.deepEqual(event, j === frames.length - 1 ? { type: "message", data: message } : null, `frame ${j}`);
    }
    const said = closeReason(why);
    const close = await sealer.sealAsync(KIND_CLOSE, encoder.encode(said));
    assert.deepEqual(messages.accept(await opener.openAsync(close)), { type: "close", reason: said });
    assert.throws(() => sealer.seal(KIND_FINAL, new Uint8Array(1)), isTunnelError, "a version 2 sealer seals with sealAsync");
    assert.throws(() => opener.open(frames[0]!), isTunnelError, "a version 2 opener opens with openAsync");
  })
    // MAX_FRAGMENT_V2 - 1, MAX_FRAGMENT_V2 (one full frame each) and MAX_FRAGMENT_V2 + 1 (a full frame and one byte),
    // in 512 KiB fragments, on every run.
    .example([PIN_KEY, MAX_FRAGMENT_V2, 1, -1, 3, "bye"])
    .example([PIN_KEY, MAX_FRAGMENT_V2, 1, 0, 3, "bye"])
    .example([PIN_KEY, MAX_FRAGMENT_V2, 1, 1, 3, "bye"]),
);

propTest(
  "openAsync (version 2): a frame flipped, cut, repeated, swapped, dropped or of an unknown kind fails at that frame and every one after",
  { maxRuns: 60 },
  property(
    key32,
    gen.int({ min: 1, max: 64 }),
    gen.int({ min: 0, max: 300 }),
    seed,
    fault,
    gen.int({ min: 0, max: 1 << 20 }),
    gen.int({ min: 0, max: 7 }),
    gen.int({ min: KIND_CLOSE + 1, max: 255 }),
    async (raw, fragment, length, s, what, at, bit, kind, cx) => {
      const aes = await aesKey(raw);
      const message = seeded(s, length);
      const sealer = new Sealer(raw, aes, fragment);
      const frames = await Promise.all(sealMessageAsync(sealer, message));
      cx.assume(what !== "swap" || frames.length >= 2);
      cx.collect(what === "drop" && frames.length === 1 ? "drop (the only frame)" : what);
      const reseal = async (i: number, k: number) => {
        const peek = new Opener(raw, aes, fragment);
        const again = new Sealer(raw, aes, fragment);
        let out: Uint8Array = new Uint8Array(0);
        for (let j = 0; j <= i; j++) {
          const { kind: was, data } = await peek.openAsync(frames[j]!);
          out = await again.sealAsync(j === i ? k : was, data);
        }
        return out;
      };
      const { sent, failsAt } = await spoil(frames, what, at, bit, reseal, kind);
      const opener = new Opener(raw, aes, fragment);
      const messages = new MessageOpener(opener);
      const after = () => sealer.sealAsync(KIND_FINAL, seeded(s + 1, Math.min(fragment, 3)));
      await feed(async (frame) => messages.accept(await opener.openAsync(frame)), sent, failsAt, message, frames.length - 1, after);
    },
  )
    .example([PIN_KEY, 16, 5, 1, "drop", 0, 0, KIND_CLOSE + 1]),
);

// ------------------------------------------------------------------ tunnel.ts: recv's in-order latch (version 2)

/** Big-endian u32. */
function u32(n: number): Bytes {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, n >>> 0);
  return out;
}

async function sha256Of(...parts: Uint8Array[]): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", concat(...parts)));
}

async function hkdfOf(ikm: Uint8Array, salt: Uint8Array, info: string): Promise<Bytes> {
  const key = await crypto.subtle.importKey("raw", ikm as Bytes, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: salt as Bytes, info: encoder.encode(info) }, key, 256));
}

/**
 * A version 2 hub made up from the spec (as relay-v2.test.ts's, version 2 only), behind a socket of its own: it answers
 * the hello, then `deliver` hands the device frames the test seals with `seal` (the hub's own nonces, in order), all in
 * one go when asked: they are in the tunnel's inbox, every one's opening started, before `recv()` takes the first.
 */
async function v2Wire() {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const pub = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  let socket: { deliver(bytes: Uint8Array): void } | null = null;
  let toDevice: CryptoKey | null = null;
  let sent = 0;
  class Made {
    readyState = 0;
    binaryType = "arraybuffer";
    onopen: ((e: unknown) => void) | null = null;
    onmessage: ((e: unknown) => void) | null = null;
    onclose: ((e: unknown) => void) | null = null;
    onerror: ((e: unknown) => void) | null = null;
    private answered = false;
    constructor(readonly url: string) {
      socket = this;
      setTimeout(() => {
        this.readyState = 1;
        this.onopen?.({ type: "open" });
      }, 0);
    }
    send(data: Uint8Array) {
      if (this.answered) return;
      this.answered = true;
      const hello = new Uint8Array(data);
      void (async () => {
        assert.ok(hello.length === 41 && MAGIC_V2.every((b, i) => hello[i] === b), "a version 2 hello");
        const client = hello.slice(5, 37);
        const eph = (await crypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as CryptoKeyPair;
        const ephPub = new Uint8Array(await crypto.subtle.exportKey("raw", eph.publicKey));
        const fragment = Math.min(new DataView(hello.buffer, hello.byteOffset + 37, 4).getUint32(0), MAX_FRAGMENT);
        const th = await sha256Of(encoder.encode("pill-link/v2/e2e-transcript"), pub, hello, ephPub, u32(fragment));
        const sig = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, concat(encoder.encode("pill-link/v2/e2e-signature"), th)));
        const peer = await crypto.subtle.importKey("raw", client, { name: "X25519" }, false, []);
        const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "X25519", public: peer }, eph.privateKey, 256));
        toDevice = await crypto.subtle.importKey("raw", await hkdfOf(shared, th, "pill-link/v2 h2c"), { name: "AES-GCM" }, false, ["encrypt"]);
        this.deliver(concat(MAGIC_V2, new Uint8Array([2]), ephPub, u32(fragment), sig));
      })();
    }
    close(code = 1000, reason = "") {
      if (this.readyState >= 2) return;
      this.readyState = 3;
      setTimeout(() => this.onclose?.({ type: "close", code, reason }), 0);
    }
    deliver(bytes: Uint8Array) {
      if (this.readyState !== 1) return;
      this.onmessage?.({ type: "message", data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) });
    }
  }
  const nonceOf = (n: number): Bytes => {
    const out = new Uint8Array(12);
    new DataView(out.buffer).setBigUint64(4, BigInt(n));
    return out;
  };
  return {
    hubKey: base64urlEncode(pub),
    WebSocket: Made as unknown as typeof WebSocket,
    /** The hub's next frame: `kind` then `data`, under its next nonce. */
    async seal(kind: number, data: Uint8Array): Promise<Bytes> {
      assert.ok(toDevice, "the hub answered");
      const params = { name: "AES-GCM", iv: nonceOf(sent++), additionalData: MAGIC_V2, tagLength: 128 };
      return new Uint8Array(await crypto.subtle.encrypt(params, toDevice, concat(new Uint8Array([kind]), data)));
    },
    /** Every frame onto the socket in one synchronous go. */
    deliverAll(frames: Uint8Array[]) {
      assert.ok(socket, "dialled");
      for (const frame of frames) socket.deliver(frame);
    },
  };
}

propTest(
  "PillLinkTunnel.recv (version 2): frames whose openings all run at once are taken in order; from a refused frame on, every recv rejects, though frames after it opened",
  { maxRuns: 25 },
  property(
    gen.array(gen.oneOf(gen.int({ min: 0, max: 40 }), gen.int({ min: MAX_FRAGMENT - 1, max: MAX_FRAGMENT + 1 })), { minLength: 1, maxLength: 4 }),
    gen.option(gen.int({ min: 0, max: 1 << 20 }), { nil: undefined }),
    gen.int({ min: 0, max: 7 }),
    seed,
    async (lengths, flipAt, bit, s, cx) => {
      const wire = await v2Wire();
      let fragments = 0;
      const tunnel = await PillLinkTunnel.connectUrl("ws://hub.test/e2e", wire.hubKey, { WebSocket: wire.WebSocket, onFragment: () => fragments++ });
      try {
        assert.equal(tunnel.version, 2);
        assert.equal(tunnel.fragment, MAX_FRAGMENT);
        // Each message in MAX_FRAGMENT pieces; `ends[m]`: the index of message m's last frame.
        const messages = lengths.map((length, m) => seeded(s + m, length));
        const frames: Uint8Array[] = [];
        const ends: number[] = [];
        for (const message of messages) {
          const pieces = Math.max(1, Math.ceil(message.length / MAX_FRAGMENT));
          for (let k = 0; k < pieces; k++) {
            const data = message.subarray(k * MAX_FRAGMENT, Math.min(message.length, (k + 1) * MAX_FRAGMENT));
            frames.push(await wire.seal(k === pieces - 1 ? KIND_FINAL : KIND_MORE, data));
          }
          ends.push(frames.length - 1);
        }
        const bad = flipAt === undefined ? null : flipAt % frames.length;
        if (bad !== null) frames[bad] = flipped(frames[bad]!, (flipAt! >>> 3) % frames[bad]!.length, bit);
        cx.collect(bad === null ? "all good" : bad === frames.length - 1 ? "the last frame refused" : "a frame refused, frames after it");
        // All in the inbox, each one's opening started (its nonce taken in arrival order), before the first recv.
        wire.deliverAll(frames);
        const whole = bad === null ? messages.length : ends.filter((end) => end < bad).length;
        for (let m = 0; m < whole; m++) assert.deepEqual(await tunnel.recv(), messages[m], `message ${m}, in order`);
        if (bad === null) {
          assert.equal(fragments, frames.length, "every frame taken");
          return;
        }
        const first = await tunnel.recv().then(
          () => assert.fail("a refused frame gave a message"),
          (e: unknown) => e,
        );
        assert.ok(first instanceof TunnelError, `refused with TunnelError, not ${String(first)}`);
        // The frames after the refused one were opened already, and opened well (their nonces were taken before it
        // failed): only the latch keeps them out. None of them was taken.
        assert.equal(fragments, bad, `only the ${bad} frames before the refused one were taken`);
        await assert.rejects(tunnel.recv(), (e: unknown) => e === first, "and every recv after rejects with that same error");
        assert.equal(fragments, bad, "still none after it");
      } finally {
        tunnel.close();
      }
    },
  )
    // The second of three one-frame messages refused (frame 4 % 3 = 1): the third, opened at once and well, is
    // never taken.
    .example([[5, 6, 7], 4, 0, 9])
    // Nothing refused: three messages across fragments, whichever opening ends first.
    .example([[MAX_FRAGMENT + 1, 3, MAX_FRAGMENT], undefined, 0, 9])
    // The latch itself: runs whose refused frame has frames after it, which recv must reject though they opened well.
    // Measured 39.9% (399/1000 nightly runs, job_01MA61W3ADT6ZKH8PRMPSYTRVE). Tear 0.4.0 checks coverage as
    // QuickCheck's checkCoverage does (Wilson bounds, z = 6.1094102, tolerance 0.9): met once the lower bound reaches
    // 4.5%, insufficient once the upper bound is under 5%, else undecided, and an undecided run extends in batches
    // of 100 up to maxRuns * 100, failing only if still undecided there. At 25 PR runs, met needs 8 hits and no
    // count is insufficient (fewer than 8 is undecided, never a failure); at 39.9%, about 15.6% of PR runs extend
    // to 125, where met needs 20 hits and is missed with probability about 1.7e-9.
    .cover("a frame refused, frames after it", 5),
);

// ------------------------------------------------------------------ tunnel.ts: strict Ed25519

const P = (1n << 255n) - 19n;
const L = (1n << 252n) + 27742317777372353535851937790883648493n;
/** The y of the order-8 points (the other is P minus it). */
const Y_ORDER_8 = 0x7a03ac9277fdc74ec6cc392cfa53202a0f67100d760b3cba4fd84d3d706a17c7n;
/** The y of every small-order point: the identity, order 2, order 4 (y = 0) and order 8. */
const SMALL_ORDER_Y = [1n, P - 1n, 0n, Y_ORDER_8, P - Y_ORDER_8];

/** `n` as 32 little-endian bytes, with the sign bit (bit 255) set when `sign`. */
function le(n: bigint, sign = false): Bytes {
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++, n >>= 8n) out[i] = Number(n & 0xffn);
  if (sign) out[31] = out[31]! | 0x80;
  return out;
}

const ED25519_PKCS8_PREFIX = new Uint8Array([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20]);

/** The Ed25519 public key of a 32-byte seed, by WebCrypto. */
async function publicKeyOf(secret: Uint8Array): Promise<Bytes> {
  const key = await crypto.subtle.importKey("pkcs8", concat(ED25519_PKCS8_PREFIX, secret), { name: "Ed25519" }, true, ["sign"]);
  const jwk = await crypto.subtle.exportKey("jwk", key);
  return base64urlDecode(jwk.x ?? "");
}

propTest(
  "isCanonicalScalar: below L only: a top byte under 0x10 is, over 0x10 is not, L - k is and L + k is not; any length but 32 is not",
  property(key32, gen.int({ min: -8, max: 8 }), gen.int({ min: 0, max: 31 }), (bytes, d, cut) => {
    const top = bytes[31]!;
    if (top < 0x10) assert.equal(isCanonicalScalar(bytes), true, `top byte ${top}`);
    if (top > 0x10) assert.equal(isCanonicalScalar(bytes), false, `top byte ${top}`);
    assert.equal(isCanonicalScalar(le(L + BigInt(d))), d < 0, `L + ${d}`);
    assert.equal(isCanonicalScalar(bytes.subarray(0, cut)), false, `${cut} bytes`);
    assert.equal(isCanonicalScalar(concat(bytes, new Uint8Array([0]))), false, "33 bytes");
  }),
);

propTest(
  "Ed25519 points: y >= p and the small-order points (either sign) are refused by every check and by decodeHubKey",
  property(gen.oneOf(gen.int({ min: 0, max: 18 }).map((k) => P + BigInt(k)), gen.constantFrom(...SMALL_ORDER_Y)), gen.bool(), async (y, sign, cx) => {
    cx.collect(y >= P ? "y >= p" : "small order");
    const bytes = le(y, sign);
    assert.equal(isUsablePoint(bytes), false, "not usable");
    assert.equal(isUsableHubKey(bytes), false, "not a hub key");
    if (y >= P) assert.equal(isOnCurve(bytes), false, "y >= p is not decoded at all");
    const text = base64urlEncode(bytes);
    assert.throws(() => decodeHubKey(text), isTunnelError);
    await assert.rejects(hubIdFromKey(text), isTunnelError);
  }),
);

/** 32 bytes: random, a small y (often off the curve, or of small order), or near p. */
const point = gen.oneOf(
  key32,
  gen.int({ min: 0, max: 255 }).map((y) => le(BigInt(y))),
  gen.int({ min: -20, max: 20 }).map((k) => le(P + BigInt(k))),
);

propTest(
  "isOnCurve/isUsablePoint: the sign bit never matters (both are about y alone), and a point that is not 32 bytes is neither",
  property(point, gen.int({ min: 0, max: 31 }), (bytes, cut) => {
    const other = flipped(bytes, 31, 7);
    assert.equal(isOnCurve(other), isOnCurve(bytes), "isOnCurve");
    assert.equal(isUsablePoint(other), isUsablePoint(bytes), "isUsablePoint");
    assert.equal(isOnCurve(bytes.subarray(0, cut)), false);
    assert.equal(isUsablePoint(bytes.subarray(0, cut)), false);
  }),
);

// An oracle of this test's own for what a hub key may be (RFC 8032 §5.1.3, and the small-order check by multiplying by
// the cofactor), sharing nothing with tunnel.ts: not its d, not its square test, not its list of small-order y's. So a
// regression in isOnCurve (say, one taking any y below p) is caught here, not checked against itself.

const modP = (a: bigint): bigint => ((a % P) + P) % P;
function powP(base: bigint, exponent: bigint): bigint {
  let result = 1n;
  let b = modP(base);
  for (let e = exponent; e > 0n; e >>= 1n) {
    if (e & 1n) result = (result * b) % P;
    b = (b * b) % P;
  }
  return result;
}
const invP = (a: bigint): bigint => powP(a, P - 2n);
/** d = -121665 / 121666 (RFC 8032 §5.1), worked out here. */
const ORACLE_D = modP(-121665n * invP(121666n));
/** sqrt(-1) = 2^((p-1)/4) (RFC 8032 §5.1.3, step 3). */
const SQRT_M1 = powP(2n, (P - 1n) / 4n);

/**
 * RFC 8032 §5.1.3's decoding of 32 bytes to (x, y), or null when it fails: y below p; x recovered as the square root
 * of u/v by the candidate (u v^3 (u v^7)^((p-5)/8)), times sqrt(-1) when v x^2 = -u, and none when neither holds; the
 * sign bit picks x (with x = 0 and the sign bit set failing, unless `anySign`). The point found is checked against
 * the curve's equation outright: -x^2 + y^2 = 1 + d x^2 y^2.
 */
function rfc8032Decode(bytes: Uint8Array, anySign = false): { x: bigint; y: bigint } | null {
  if (bytes.length !== 32) return null;
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(i === 31 ? bytes[i]! & 0x7f : bytes[i]!);
  const sign = bytes[31]! >> 7;
  if (y >= P) return null;
  const u = modP(y * y - 1n);
  const v = modP(ORACLE_D * y * y + 1n);
  let x = modP(u * powP(v, 3n) * powP(u * powP(v, 7n), (P - 5n) / 8n));
  const vx2 = modP(v * x * x);
  if (vx2 === u) {
    /* x is the root */
  } else if (vx2 === modP(-u)) x = modP(x * SQRT_M1);
  else return null;
  if (x === 0n && sign === 1 && !anySign) return null;
  if (Number(x & 1n) !== sign) x = modP(-x);
  assert.equal(modP(-x * x + y * y), modP(1n + ORACLE_D * x * x * y * y), "the oracle's point is on the curve");
  return { x, y };
}

/** Twisted Edwards addition (a = -1), complete on Ed25519. */
function addPoints(p: { x: bigint; y: bigint }, q: { x: bigint; y: bigint }): { x: bigint; y: bigint } {
  const t = modP(ORACLE_D * p.x * q.x * p.y * q.y);
  return { x: modP((p.x * q.y + p.y * q.x) * invP(1n + t)), y: modP((p.y * q.y + p.x * q.x) * invP(1n - t)) };
}

/** Whether a point is of small order: eight times it (the cofactor) is the identity (0, 1). */
function isSmallOrder(point: { x: bigint; y: bigint }): boolean {
  let q = point;
  for (let i = 0; i < 3; i++) q = addPoints(q, q);
  return q.x === 0n && q.y === 1n;
}

/** The oracle: 32 bytes a hub key may be (strict RFC 8032 decoding, and not of small order). */
function oracleHubKey(bytes: Uint8Array): boolean {
  const point = rfc8032Decode(bytes);
  return point !== null && !isSmallOrder(point);
}

/** y's below p that are on no Ed25519 point (u/v not a square): pinned, so they are tried on every run. */
const OFF_CURVE_Y = [2n, 7n, 8n, 11n, 31n, P - 20n, P - 22n];

test("the Ed25519 oracle: its pinned off-curve y's (below p) decode to nothing; the base point, the identity and an order-8 point decode", () => {
  for (const y of OFF_CURVE_Y) {
    assert.ok(y < P);
    assert.equal(rfc8032Decode(le(y), true), null, `y = ${y}: off the curve`);
  }
  // The base point B (RFC 8032 §5.1): y = 4/5, x even. On the curve, not of small order.
  const base = rfc8032Decode(le(modP(4n * invP(5n))));
  assert.ok(base && base.x === 15112221349535400772501151409588531511454012693041857206046113283949847762202n, "B's x");
  assert.equal(isSmallOrder(base!), false, "B is of order L");
  for (const y of SMALL_ORDER_Y) {
    const point = rfc8032Decode(le(y), true);
    assert.ok(point, `small-order y = ${y} decodes`);
    assert.equal(isSmallOrder(point), true, `y = ${y} is of small order`);
  }
});

propTest(
  "decodeHubKey: 32 bytes as base64url give back those bytes exactly when an independent RFC 8032 oracle takes them (on the curve, not small order), else TunnelError; other text is TunnelError",
  property(point, gen.int({ min: 1, max: 3 }), (bytes, low, cx) => {
    const text = base64urlEncode(bytes);
    assert.equal(text.length, 43);
    const usable = oracleHubKey(bytes);
    const onCurve = rfc8032Decode(bytes, true) !== null;
    // isOnCurve and isUsableHubKey against the oracle, not against each other.
    assert.equal(isOnCurve(bytes), onCurve, "isOnCurve is the oracle's decoding (either sign)");
    assert.equal(isUsableHubKey(bytes), usable, "isUsableHubKey is the oracle's");
    if (usable) {
      cx.collect("usable");
      assert.deepEqual(decodeHubKey(text), new Uint8Array(bytes));
    } else {
      cx.collect(onCurve ? "refused: small order" : "refused: off the curve or y >= p");
      assert.throws(() => decodeHubKey(text), isTunnelError);
    }
    // The last character carries 4 bits and 2 that must be 0: set one and it is not the key's canonical text.
    const last = ALPHABET.indexOf(text[42]!);
    const spoilt = text.slice(0, 42) + ALPHABET[last | low]!;
    assert.throws(() => decodeHubKey(spoilt), isTunnelError, "non-canonical base64url");
    assert.throws(() => decodeHubKey(text.slice(0, 42)), isTunnelError, "42 characters");
    assert.throws(() => decodeHubKey(`${text}A`), isTunnelError, "44 characters");
  })
    // Off the curve with y below p (either sign): an isOnCurve taking any y < p fails on these, every run.
    .example([le(2n), 1])
    .example([le(7n, true), 2])
    .example([le(31n), 3])
    .example([le(P - 20n), 1])
    .example([le(P - 22n, true), 1])
    // The base point: on the curve, usable.
    .example([le(modP(4n * invP(5n))), 1])
    .cover("usable", 10)
    .cover("refused: off the curve or y >= p", 10),
);

propTest(
  "Ed25519 keys WebCrypto makes from any seed are usable hub keys, decode as themselves and name a 32-letter base32 hub id",
  { maxRuns: 50 },
  property(key32, async (secret) => {
    const key = await publicKeyOf(secret);
    assert.equal(key.length, 32);
    assert.ok(isUsablePoint(key) && isOnCurve(key) && isUsableHubKey(key), "usable");
    const text = base64urlEncode(key);
    assert.deepEqual(decodeHubKey(text), key);
    assert.match(await hubIdFromKey(text), /^[a-z2-7]{32}$/);
  }),
);
