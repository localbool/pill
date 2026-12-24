// The `pill.link/secret` form's line (VC-3): a link read and checked before anything is dialled; one ask on a line of
// its own, answered and closed; a refusal said as the hub's words; and nothing of the value kept anywhere but the one
// frame sent. The hub is stood in by a socket class that answers as `feed.rs` does.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { SecretIntakeError, SecretLinkError, getSecretSpec, secretLinkOf, secretRelayToConfirm, submitSecret, verifiedSecretLink } from "../src/secretIntake.js";
import { base64urlEncode, hubIdFromKey } from "../src/pill_link/tunnel.js";
import { PILL } from "./hub.js";

const KEY = "A".repeat(42) + "Q";
const HUB = "abcdefghijklmnopqrstuvwxyz234567";
const TOKEN = "sit_" + "0123456789abcdef".repeat(4);

test("a link is read and checked before anything is dialled", () => {
  const link = secretLinkOf({ relay: "https://pill.link", hub: HUB, k: KEY, t: TOKEN });
  assert.deepEqual(link, { mode: "relay", relayUrl: "https://pill.link", hubId: HUB, hubKey: KEY, token: TOKEN });
  assert.equal(secretRelayToConfirm(link), null, "pill.link goes on unasked");
  const other = secretLinkOf({ relay: "https://relay.example.org/", hub: HUB, k: KEY, t: TOKEN });
  assert.deepEqual(secretRelayToConfirm(other), { relay: "https://relay.example.org", hub: HUB }, "any other relay is confirmed first");
  assert.throws(() => secretLinkOf({ relay: "http://relay.example.org", hub: HUB, k: KEY, t: TOKEN }), SecretLinkError);
  assert.throws(() => secretLinkOf({ relay: "https://u:p@pill.link", hub: HUB, k: KEY, t: TOKEN }), SecretLinkError);
  assert.throws(() => secretLinkOf({ relay: "https://pill.link", hub: "UPPER", k: KEY, t: TOKEN }), SecretLinkError);
  assert.throws(() => secretLinkOf({ relay: "https://pill.link", hub: HUB, k: "short", t: TOKEN }), SecretLinkError);
  assert.throws(() => secretLinkOf({ relay: "https://pill.link", hub: HUB, k: KEY, t: "" }), SecretLinkError);
  // Only an intake token as the hub mints it: `sit_` and 64 lowercase hex.
  for (const t of ["pd_0123456789abcdef", "sit_0123456789abcdef", "sit_" + "0123456789ABCDEF".repeat(4), TOKEN + "0"]) assert.throws(() => secretLinkOf({ relay: "https://pill.link", hub: HUB, k: KEY, t }), SecretLinkError, t);
  assert.deepEqual(secretLinkOf({ relay: "http://127.0.0.1:8787", hub: HUB, k: KEY, t: TOKEN }).mode, "relay", "plain http on this machine");
  const direct = secretLinkOf({ k: "hpk_0123456789abcdef0123", t: TOKEN, origin: "https://hub.example.com" });
  assert.deepEqual(direct, { mode: "direct", feedUrl: "wss://hub.example.com/", hubKey: "hpk_0123456789abcdef0123", token: TOKEN });
  assert.throws(() => secretLinkOf({ k: "hpk_0123456789abcdef0123", t: TOKEN, origin: "http://hub.example.com" }), SecretLinkError);
});

/** A socket class standing in for the hub: it records what it was sent and answers with `reply`. */
function standIn(reply: (sent: Record<string, unknown>) => Record<string, unknown> | null) {
  const log = { sent: [] as Record<string, unknown>[], closed: 0, urls: [] as string[] };
  class Hub {
    binaryType = "arraybuffer";
    onopen: (() => void) | null = null;
    onmessage: ((e: { data: ArrayBuffer }) => void) | null = null;
    onerror: (() => void) | null = null;
    onclose: (() => void) | null = null;
    constructor(url: string) {
      log.urls.push(url);
      setTimeout(() => this.onopen?.(), 1);
    }
    send(bytes: Uint8Array) {
      assert.deepEqual([bytes[0], bytes[1]], [1, 0]);
      const frame = JSON.parse(new TextDecoder().decode(bytes.subarray(2))) as Record<string, unknown>;
      log.sent.push(frame);
      const answer = reply(frame);
      if (!answer) return;
      const body = new TextEncoder().encode(JSON.stringify(answer));
      const msg = new Uint8Array(body.length + 2);
      msg.set([1, 0]);
      msg.set(body, 2);
      setTimeout(() => this.onmessage?.({ data: msg.buffer }), 1);
    }
    close() {
      log.closed++;
      setTimeout(() => this.onclose?.(), 1);
    }
  }
  return { Socket: Hub as unknown as typeof WebSocket, log };
}

const LINK = secretLinkOf({ relay: "https://pill.link", hub: HUB, k: KEY, t: TOKEN });

test("the spec: one get_spec on a line of its own, answered and closed", async () => {
  const spec = JSON.parse(readFileSync(resolve(PILL, "client/sync/frames/hub-secret_intake_reply-spec.json"), "utf8"));
  const { Socket, log } = standIn(() => spec);
  const got = await getSecretSpec(LINK, { socketClass: Socket });
  assert.equal(got.secret_kind, "card");
  assert.equal(got.name, "TRAVEL_CARD");
  assert.deepEqual(log.sent, [{ t: "secret_intake", token: TOKEN, hub_key: KEY, op: "get_spec" }]);
  assert.equal(log.closed, 1);
  assert.deepEqual(log.urls, [`https://pill.link/secret/${HUB}`]);
});

test("a submit sends the payload once and gets back where it was kept, never the value", async () => {
  const kept = JSON.parse(readFileSync(resolve(PILL, "client/sync/frames/hub-secret_intake_reply-kept.json"), "utf8"));
  const { Socket, log } = standIn(() => kept);
  const payload = { v: 1 as const, kind: "card" as const, cardholder: "A Member", number: "4242424242424242", exp_month: 12, exp_year: 2028, cvv: "123" };
  const got = await submitSecret(LINK, { label: "Travel card", payload }, { socketClass: Socket });
  assert.deepEqual(got.meta, { brand: "visa", cardholder: "A Member", exp_month: 12, exp_year: 2028, last4: "4242" });
  assert.equal(log.sent.length, 1);
  assert.equal(log.sent[0]!.op, "submit");
  assert.equal(log.sent[0]!.label, "Travel card");
  assert.deepEqual(log.sent[0]!.payload, payload);
  assert.equal(log.closed, 1);
});

test("a refusal is the hub's words, refused; a line that never answers is not reached", async () => {
  const { Socket } = standIn(() => ({ t: "secret_intake_reply", ok: false, error: "the link expired" }));
  await assert.rejects(getSecretSpec(LINK, { socketClass: Socket }), (e: unknown) => e instanceof SecretIntakeError && e.refused && e.message === "the link expired");
  const { Socket: Silent } = standIn(() => null);
  await assert.rejects(getSecretSpec(LINK, { socketClass: Silent, within: 30 }), (e: unknown) => e instanceof SecretIntakeError && !e.refused);
});

test("the intake keeps nothing: no storage, no console, no outbox", () => {
  const text = readFileSync(resolve(PILL, "client/sync/src/secretIntake.ts"), "utf8").replace(/^\s*\/\/.*$/gm, "");
  for (const bad of ["localStorage", "sessionStorage", "indexedDB", "console.", "IdbDisk", "disk.js", "outbox"]) assert.ok(!text.includes(bad), `secretIntake.ts names ${bad}`);
});

test("a link's hub is bound to its key before anything is shown or dialled (Review 1 P2-4)", async () => {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const k = base64urlEncode(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)));
  const hub = await hubIdFromKey(k);
  const ok = await verifiedSecretLink({ relay: "https://relay.example.org", hub, k, t: TOKEN });
  assert.equal(ok.mode === "relay" && ok.hubId, hub);
  // The member's own hub id beside another hub's key: refused, never confirmed or dialled.
  const other = hub === HUB ? "a".repeat(32) : HUB;
  await assert.rejects(verifiedSecretLink({ relay: "https://relay.example.org", hub: other, k, t: TOKEN }), (e: unknown) => e instanceof SecretLinkError && /another hub/.test(e.message));
  // A key that is no usable Ed25519 point: refused as malformed.
  await assert.rejects(verifiedSecretLink({ relay: "https://pill.link", hub, k: "A".repeat(43), t: TOKEN }), SecretLinkError);
});
