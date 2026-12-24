// `pill.push.v1`: the zero-knowledge push envelope, as the device opens it. The hub seals each notification to the
// device's X25519 push key; APNs / FCM and the pill.link relay carry only ciphertext. This is the reference the iOS
// (`PushCrypto.swift`), Android (`PushCrypto.kt`) and hub implementations are checked against, byte for byte, through
// `pill/mobile/test-vectors/push-e2e-vectors.json`. WebCrypto (`crypto.subtle`), no dependency; where WebCrypto
// lacks X25519 (`NotSupportedError`: Android System WebView before 133, Safari before 17, Firefox before 130), the
// key agreement comes from the sync package's plain-TypeScript RFC 7748 X25519 instead, byte for byte the same.
//
//   envelope = 0x01 || eph_pk (32) || nonce (12) || AES-256-GCM(key, nonce, aad = info, utf8(json)) (ct || 16-byte tag)
//   shared   = X25519(device_sk, eph_pk)            all-zero refused
//   salt     = SHA-256(eph_pk || device_pk)
//   info     = "pill.push.v1\0" || hub_id || "\0" || device_id
//   key      = HKDF-SHA256(shared, salt, info, 32)
//   key id   = hex(SHA-256("pill.push.keyid.v1\0" || device_pk)[0..8])
//
// Every binary value on the wire is unpadded base64url, read strictly (no padding, no `+` or `/`, canonical bits).

import { isAlgorithmUnsupported, x25519, x25519PublicKey } from "../../../sync/src/pill_link/curve25519.js";
import { SAFE_ID, isNotificationLink } from "./deepLink";
import { MAX_REPLY_LABEL, MAX_REPLY_PLACEHOLDER, replyChannel } from "./quickReply";
import { PUSH_KINDS } from "./types";
import type { PushKind, PushPayloadV1, PushSound, QuickApproveAction, QuickReplyAction } from "./types";

export const PUSH_VERSION = 0x01;
/** The largest envelope a device opens, decoded: the pill.link relay's wire cap. */
export const MAX_ENVELOPE = 3072;
/**
 * The largest envelope a hub seals. APNs and FCM cap a payload at 4 KiB, and the envelope travels as base64url inside
 * the provider's JSON beside the relay's own fields, so a sealer stays well under the wire cap.
 */
export const MAX_SEALED_ENVELOPE = 2800;
const KEY = 32;
const NONCE = 12;
const TAG = 16;
const HEADER = 1 + KEY + NONCE;
/** The smallest envelope: the header and a tag around an empty body. */
export const MIN_ENVELOPE = HEADER + TAG;

/** Why an envelope was refused. */
export type PushCryptoReason = "encoding" | "length" | "version" | "context" | "key" | "zero_shared" | "aead" | "utf8";

export class PushCryptoError extends Error {
  readonly reason: PushCryptoReason;
  constructor(reason: PushCryptoReason, message: string) {
    super(message);
    this.name = "PushCryptoError";
    this.reason = reason;
  }
}

type Bytes = Uint8Array<ArrayBuffer>;

const enc = new TextEncoder();

function subtle(): SubtleCrypto {
  const s = globalThis.crypto?.subtle;
  if (!s) throw new PushCryptoError("key", "WebCrypto is not available here");
  return s;
}

const B64U = /^[A-Za-z0-9_-]*$/;

/** Bytes as unpadded base64url. */
export function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Unpadded base64url as bytes; throws (`encoding`) on padding, other characters, or a non-canonical tail. */
export function fromBase64Url(text: string): Bytes {
  if (typeof text !== "string" || !B64U.test(text) || text.length % 4 === 1) throw new PushCryptoError("encoding", "not unpadded base64url");
  const std = text.replace(/-/g, "+").replace(/_/g, "/");
  let bin: string;
  try {
    bin = atob(std + "=".repeat((4 - (std.length % 4)) % 4));
  } catch {
    throw new PushCryptoError("encoding", "not unpadded base64url");
  }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  if (toBase64Url(out) !== text) throw new PushCryptoError("encoding", "base64url with stray bits");
  return out;
}

export function toHex(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += b.toString(16).padStart(2, "0");
  return s;
}

function concat(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const copy = (b: Uint8Array): Bytes => new Uint8Array(b);

async function sha256(data: Uint8Array): Promise<Bytes> {
  return new Uint8Array(await subtle().digest("SHA-256", copy(data)));
}

/** A hub or device id as the key derivation takes it: 1-128 printable ASCII characters, no space or NUL. */
const CONTEXT_ID = /^[\x21-\x7e]{1,128}$/;

/** `"pill.push.v1\0" || hub_id || "\0" || device_id`: the HKDF info and the AEAD's associated data. */
export function pushInfo(hubId: string, deviceId: string): Bytes {
  if (!CONTEXT_ID.test(hubId) || !CONTEXT_ID.test(deviceId)) throw new PushCryptoError("context", "a hub or device id that is not printable ASCII");
  return concat(enc.encode("pill.push.v1\0"), enc.encode(hubId), enc.encode("\0"), enc.encode(deviceId));
}

/** The push key's id: the first 8 bytes of `SHA-256("pill.push.keyid.v1\0" || device_pk)`, as 16 lowercase hex. */
export async function computePushKeyId(devicePk: string | Uint8Array): Promise<string> {
  const pk = typeof devicePk === "string" ? fromBase64Url(devicePk) : copy(devicePk);
  if (pk.length !== KEY) throw new PushCryptoError("key", "a push key is 32 bytes");
  return toHex((await sha256(concat(enc.encode("pill.push.keyid.v1\0"), pk))).subarray(0, 8));
}

// A raw X25519 private key wrapped as PKCS#8, which every WebCrypto imports (raw import is for public keys only).
const PKCS8_X25519 = new Uint8Array([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20]);

/** Done with secret bytes of our own (a decoded key, a wrapper, a shared secret): wiped, not left for the GC. */
function wipe(b: Uint8Array): void {
  b.fill(0);
}

/** A private push key: WebCrypto's, or (where WebCrypto lacks X25519) its raw bytes for `curve25519.ts`. */
type PrivateKey = { readonly key: CryptoKey; readonly raw: null } | { readonly key: null; readonly raw: Bytes };

/** Done with a private key: wipes its bytes where it is held as bytes (WebCrypto's own key is not reachable). */
function forget(priv: PrivateKey): void {
  if (priv.raw) wipe(priv.raw);
}

/**
 * A private key from bytes of our own (just decoded or drawn): those bytes are wiped once it is made, either way. The
 * only way in, so no import path can skip the wipe.
 */
async function importOwnPrivate(raw: Bytes): Promise<PrivateKey> {
  try {
    if (raw.length !== KEY) throw new PushCryptoError("key", "a push key is 32 bytes");
    // WebCrypto copies the bytes it imports: the wrapper (the secret inside) is wiped once it has, either way.
    const pkcs8 = concat(PKCS8_X25519, raw);
    try {
      return { key: await subtle().importKey("pkcs8", pkcs8, { name: "X25519" }, true, ["deriveBits"]), raw: null };
    } catch (e) {
      if (!isAlgorithmUnsupported(e)) throw new PushCryptoError("key", "X25519 is not available, or the key is malformed");
    } finally {
      wipe(pkcs8);
    }
    // No X25519 in WebCrypto: the key is kept as bytes (a copy, as `raw` is wiped below), wiped by `forget`.
    return { key: null, raw: copy(raw) };
  } finally {
    wipe(raw);
  }
}

async function importPublic(raw: Uint8Array): Promise<CryptoKey> {
  if (raw.length !== KEY) throw new PushCryptoError("key", "a push key is 32 bytes");
  try {
    return await subtle().importKey("raw", copy(raw), { name: "X25519" }, true, []);
  } catch {
    throw new PushCryptoError("key", "X25519 is not available, or the key is malformed");
  }
}

async function publicOf(priv: PrivateKey): Promise<Bytes> {
  if (priv.raw) return x25519PublicKey(priv.raw);
  const jwk = await subtle().exportKey("jwk", priv.key);
  if (!jwk.x) throw new PushCryptoError("key", "no public half");
  return fromBase64Url(jwk.x);
}

/** The X25519 public key of a raw private key, both unpadded base64url. */
export async function pushPublicKeyOf(deviceSk: string): Promise<string> {
  const priv = await importOwnPrivate(fromBase64Url(deviceSk));
  try {
    return toBase64Url(await publicOf(priv));
  } finally {
    forget(priv);
  }
}

/** A fresh push key pair (raw, unpadded base64url). The mobile app makes its own in the Keychain / Keystore. */
export async function generatePushKeyPair(): Promise<{ sk: string; pk: string }> {
  const raw = crypto.getRandomValues(new Uint8Array(KEY));
  const sk = toBase64Url(raw);
  wipe(raw);
  return { sk, pk: await pushPublicKeyOf(sk) };
}

async function agree(priv: PrivateKey, pubRaw: Uint8Array): Promise<Bytes> {
  let shared: Bytes;
  if (priv.raw) {
    if (pubRaw.length !== KEY) throw new PushCryptoError("key", "a push key is 32 bytes");
    // RFC 7748 as WebCrypto: bit 255 of the peer's key ignored; a low-order point gives all zeros, refused below.
    shared = x25519(priv.raw, pubRaw);
  } else {
    const pub = await importPublic(pubRaw);
    try {
      shared = new Uint8Array(await subtle().deriveBits({ name: "X25519", public: pub }, priv.key, 256));
    } catch {
      // WebCrypto refuses an all-zero result itself (a low-order point): the same refusal as below.
      throw new PushCryptoError("zero_shared", "the key agreement gave no secret");
    }
  }
  if (shared.every((b) => b === 0)) throw new PushCryptoError("zero_shared", "the key agreement gave no secret");
  return shared;
}

/** The AEAD key from the shared secret: `shared`, and the key's own bytes, are wiped once WebCrypto holds it. */
async function aeadKey(shared: Bytes, salt: Bytes, info: Bytes, usage: KeyUsage): Promise<CryptoKey> {
  try {
    const ikm = await subtle().importKey("raw", shared, "HKDF", false, ["deriveBits"]);
    const bits = new Uint8Array(await subtle().deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, ikm, 256));
    try {
      return await subtle().importKey("raw", bits, { name: "AES-GCM" }, false, [usage]);
    } finally {
      wipe(bits);
    }
  } finally {
    wipe(shared);
  }
}

export interface SealInput {
  /** The device's push key, unpadded base64url. */
  devicePk: string;
  hubId: string;
  deviceId: string;
  plaintext: string;
  /** Fixed ephemeral key and nonce, for test vectors only: left out, fresh random ones. */
  ephSk?: string;
  nonce?: string;
}

/** Seals a notification to a device (what the hub does; here as the reference and for tests). */
export async function sealPush(input: SealInput): Promise<string> {
  const devicePk = fromBase64Url(input.devicePk);
  if (devicePk.length !== KEY) throw new PushCryptoError("key", "a push key is 32 bytes");
  const info = pushInfo(input.hubId, input.deviceId);
  const nonce = input.nonce ? fromBase64Url(input.nonce) : crypto.getRandomValues(new Uint8Array(NONCE));
  if (nonce.length !== NONCE) throw new PushCryptoError("length", "a nonce is 12 bytes");
  // The ephemeral secret's own bytes are wiped once imported (`importOwnPrivate`), before anything else can throw.
  const eph = await importOwnPrivate(input.ephSk ? fromBase64Url(input.ephSk) : crypto.getRandomValues(new Uint8Array(KEY)));
  let ephPk: Bytes;
  let salt: Bytes;
  let shared: Bytes;
  try {
    ephPk = await publicOf(eph);
    salt = await sha256(concat(ephPk, devicePk));
    shared = await agree(eph, devicePk);
  } finally {
    forget(eph);
  }
  // Nothing is awaited between the agreement and `aeadKey`, which wipes the shared secret whatever happens.
  const key = await aeadKey(shared, salt, info, "encrypt");
  const body = new Uint8Array(await subtle().encrypt({ name: "AES-GCM", iv: nonce, additionalData: info, tagLength: 128 }, key, enc.encode(input.plaintext)));
  const envelope = concat(new Uint8Array([PUSH_VERSION]), ephPk, nonce, body);
  if (envelope.length > MAX_SEALED_ENVELOPE) throw new PushCryptoError("length", `a sealed envelope is at most ${MAX_SEALED_ENVELOPE} bytes`);
  return toBase64Url(envelope);
}

export interface OpenInput {
  /** The device's raw push private key, unpadded base64url. */
  deviceSk: string;
  hubId: string;
  deviceId: string;
  /** The envelope as it arrives (`ct`). */
  ct: string;
}

/** Opens an envelope to its plaintext JSON text; throws `PushCryptoError` on anything but an intact, own envelope. */
export async function openPush(input: OpenInput): Promise<string> {
  const envelope = fromBase64Url(input.ct);
  if (envelope.length < MIN_ENVELOPE || envelope.length > MAX_ENVELOPE) throw new PushCryptoError("length", "an envelope of the wrong size");
  if (envelope[0] !== PUSH_VERSION) throw new PushCryptoError("version", `envelope version ${envelope[0]}`);
  const info = pushInfo(input.hubId, input.deviceId);
  const ephPk = envelope.slice(1, 1 + KEY);
  const nonce = envelope.slice(1 + KEY, HEADER);
  const body = envelope.slice(HEADER);
  const device = await importOwnPrivate(fromBase64Url(input.deviceSk));
  let salt: Bytes;
  let shared: Bytes;
  try {
    salt = await sha256(concat(ephPk, await publicOf(device)));
    shared = await agree(device, ephPk);
  } finally {
    forget(device);
  }
  // Nothing is awaited between the agreement and `aeadKey`, which wipes the shared secret whatever happens.
  const key = await aeadKey(shared, salt, info, "decrypt");
  let plain: ArrayBuffer;
  try {
    plain = await subtle().decrypt({ name: "AES-GCM", iv: nonce, additionalData: info, tagLength: 128 }, key, body);
  } catch {
    throw new PushCryptoError("aead", "the envelope is not this device's, or was changed");
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(plain);
  } catch {
    throw new PushCryptoError("utf8", "the payload is not UTF-8");
  }
}

// ---------------------------------------------------------------------------------------------- the payload

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
/**
 * A string with every lone surrogate replaced by U+FFFD. `JSON.parse` keeps lone surrogates (`"\ud800"`), Swift
 * strings cannot hold them, and Kotlin would pass them on: all three keep this, so one payload reads the same everywhere.
 */
export function wellFormed(s: string): string {
  // A loop, not a regex: lookbehind needs Safari 16.4, and the app runs on iOS 16.
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += s[i]! + s[i + 1]!;
        i++;
      } else out += "\uFFFD";
    } else if (c >= 0xdc00 && c <= 0xdfff) out += "\uFFFD";
    else out += s[i]!;
  }
  return out;
}
const strOrNull = (v: unknown): string | null => (typeof v === "string" ? wellFormed(v) : null);

/** The longest lock-screen button label, and the longest answer value, in UTF-16 code units. */
export const MAX_ACTION_LABEL = 64;
export const MAX_ACTION_VALUE = 1024;
/** A label: a non-empty string of at most 64 units, else the default. */
const label = (v: unknown, fallback: string): string => (typeof v === "string" && v.length > 0 && v.length <= MAX_ACTION_LABEL ? wellFormed(v) : fallback);

/** The most a badge says. */
export const MAX_BADGE = 99999;
/** APNs' limit on `apns-collapse-id`. */
export const MAX_COLLAPSE_ID = 64;

function quickApprove(kind: PushKind, v: unknown): QuickApproveAction | null {
  if (kind !== "inbox_ask_blocking" && kind !== "inbox_ask_nonblocking") return null;
  if (!isObj(v) || typeof v.ask_id !== "string" || !SAFE_ID.test(v.ask_id)) return null;
  // A value is what the answer sends: empty or not a string takes the default, but one too long drops the actions
  // (a value cut short would be a different answer).
  const value = (x: unknown, fallback: string): string | null =>
    typeof x !== "string" || x.length === 0 ? fallback : x.length <= MAX_ACTION_VALUE ? wellFormed(x) : null;
  const approve = value(v.approve_value, "yes");
  const decline = value(v.decline_value, "no");
  if (approve === null || decline === null) return null;
  return {
    ask_id: v.ask_id,
    approve_label: label(v.approve_label, "Approve"),
    decline_label: label(v.decline_label, "Decline"),
    approve_value: approve,
    decline_value: decline,
  };
}

function quickReply(kind: PushKind, v: unknown): QuickReplyAction | null {
  if (kind !== "in_app_assistant" || !isObj(v)) return null;
  const channel = replyChannel(v.channel);
  if (channel === null) return null;
  const placeholder = v.placeholder;
  return {
    channel: wellFormed(channel),
    reply_label: typeof v.reply_label === "string" && v.reply_label.length > 0 && v.reply_label.length <= MAX_REPLY_LABEL ? wellFormed(v.reply_label) : "Reply",
    placeholder: typeof placeholder === "string" && placeholder.length > 0 && placeholder.length <= MAX_REPLY_PLACEHOLDER ? wellFormed(placeholder) : "Message",
  };
}

/** `default`, `subtle` or `none`, exactly; any other sound plays the device's own (`default`). */
const soundOf = (v: unknown): PushSound => (v === "none" || v === "subtle" ? v : "default");

/**
 * A decrypted payload read the one way every device reads it: null when it is not JSON, not version 1, has no safe
 * `id` or names a kind nobody knows. Any optional field that is malformed (a title that is no string, a deep link
 * that is no notification link, a negative badge) is dropped to null rather than refusing the whole notification.
 */
export function parsePushPayload(json: string): PushPayloadV1 | null {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  if (!isObj(raw) || raw.v !== 1) return null;
  if (typeof raw.id !== "string" || !SAFE_ID.test(raw.id)) return null;
  if (typeof raw.kind !== "string" || !(PUSH_KINDS as readonly string[]).includes(raw.kind)) return null;
  const kind = raw.kind as PushKind;
  const project = strOrNull(raw.project_id);
  const collapse = strOrNull(raw.collapse_id);
  const deep = strOrNull(raw.deep_link);
  const badge = raw.badge;
  return {
    v: 1,
    id: raw.id,
    kind,
    title: strOrNull(raw.title),
    body: strOrNull(raw.body),
    project_id: project !== null && SAFE_ID.test(project) ? project : null,
    project_name: strOrNull(raw.project_name),
    deep_link: deep !== null && isNotificationLink(deep) ? deep : null,
    collapse_id: collapse !== null && collapse.length > 0 && collapse.length <= MAX_COLLAPSE_ID ? collapse : null,
    badge: typeof badge === "number" && Number.isInteger(badge) && badge >= 0 && badge <= MAX_BADGE ? badge : null,
    sound: soundOf(raw.sound),
    quick_approve: quickApprove(kind, raw.quick_approve),
    quick_reply: quickReply(kind, raw.quick_reply),
  };
}

/** Opens an envelope and reads its payload; throws `PushCryptoError` when it does not open, null when unreadable. */
export async function decryptPushPayload(input: OpenInput): Promise<PushPayloadV1 | null> {
  return parsePushPayload(await openPush(input));
}

/** What a notification shows when its envelope could not be opened (never the ciphertext, never a guess). */
export const FALLBACK_TITLE = "New Pill notification";
