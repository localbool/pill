// The one-time address of an account Google wants verified, as this device holds it (thread/verification.ts): in memory
// alone, until it lapses, its thread's is over or the hub is another; and the card's steps (`verifyStep`).

import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { SYNC_FRAMES, loadMany } from "./ts.mjs";

const SOLID = import.meta.resolve("solid-js").replace(/server(\.dev)?\.js$/, "solid.js");
const { flush } = await import(SOLID);
// One copy of `hubSwitch`, which the store registers with.
const [V, { hubSwitched }] = await loadMany(["thread/verification", "shell/hubSwitch"], { ...SYNC_FRAMES, "solid-js": `const { createSignal } = await import("${SOLID}");` });

const NOW = 1_900_000_000_000;
const MIN = 60_000;
const said = (thread, more = {}) => ({ thread, harness: "antigravity", reason: "why", verification_url: `https://accounts.google.com/v3/signin/continue?plt=${thread}`, expires_at: NOW + 15 * MIN, ...more });
const held = (thread) => (flush(), V.heldVerification(thread));

test("an address is held for its thread until it lapses, and the newest stands", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    V.heardVerification(said("a", { credentials_cleared: true }), NOW);
    V.heardVerification(said("b", { expires_at: NOW + MIN }), NOW);
    assert.deepEqual(held("a"), { href: "https://accounts.google.com/v3/signin/continue?plt=a", credentialsCleared: true });
    assert.equal(held("c"), undefined);
    mock.timers.tick(MIN);
    assert.equal(held("b"), undefined, "lapsed");
    assert.ok(held("a"));
    // Said again (the thread opened again): its own time from there, never the first one's.
    V.heardVerification(said("a", { verification_url: "https://accounts.google.com/v3/signin/continue?plt=y", expires_at: NOW + 20 * MIN }), NOW + MIN);
    mock.timers.tick(14 * MIN);
    assert.equal(held("a").href, "https://accounts.google.com/v3/signin/continue?plt=y");
    // A hub's clock far ahead of this device's holds it no longer than the hub does.
    mock.timers.tick(MIN);
    assert.equal(held("a"), undefined);
  } finally {
    mock.timers.reset();
  }
});

test("one lapsed, of another harness or at an address that is none to offer is not held, and takes the place of the last", () => {
  for (const bad of [{ expires_at: NOW }, { expires_at: undefined }, { harness: "codex" }, { verification_url: "https://evilgoogle.com/x" }, { verification_url: "https://sites.google.com/view/phish?next=https://accounts.google.com/" }, { verification_url: "javascript:alert(1)" }, { verification_url: "https://accounts.google.com/o/oauth2/v2/auth?plt=a" }, { verification_url: "https://accounts.google.com/v3/signin/continue" }, { verification_url: "https://accounts.google.com/v3/signin/continue?plt=a&continue=https://sites.google.com/view/phish" }]) {
    V.heardVerification(said("a"), NOW);
    assert.ok(held("a"));
    V.heardVerification(said("a", bad), NOW);
    assert.equal(held("a"), undefined, JSON.stringify(bad));
  }
});

test("a thread's over is let go of, and another hub's are all forgotten", () => {
  V.heardVerification(said("a"), NOW);
  V.heardVerification(said("b"), NOW);
  V.heardVerificationOver("a", NOW + 5);
  assert.equal(held("a"), undefined);
  assert.ok(held("b"));
  assert.equal(V.verificationOverAt("a"), NOW + 5);
  V.markCard("b:1", { opened: true });
  V.markCard("b:1", { reconnectAt: 7 });
  flush();
  assert.deepEqual(V.cardDone("b:1"), { opened: true, reconnectAt: 7 });
  hubSwitched();
  assert.equal(held("b"), undefined);
  assert.equal(V.verificationOverAt("a"), 0);
  assert.deepEqual(V.cardDone("b:1"), {});
});

test("each engine is listened to once", () => {
  const engine = () => {
    const fns = [];
    return { fns, onVerificationRequired: (fn) => (fns.push(fn), () => {}), onVerificationCleared: (fn) => (fns.push(fn), () => {}) };
  };
  const [one, two] = [engine(), engine()];
  V.listenForVerifications(one);
  V.listenForVerifications(one);
  V.listenForVerifications(two);
  assert.deepEqual([one.fns.length, two.fns.length], [2, 2]);
});

test("the card goes from verifying to reconnecting to sending again", () => {
  const f = { href: true, opened: false, signingIn: false, reconnected: false };
  assert.equal(V.verifyStep(f), "verify");
  assert.equal(V.verifyStep({ ...f, href: false }), "lapsed");
  assert.equal(V.verifyStep({ ...f, opened: true }), "return");
  assert.equal(V.verifyStep({ ...f, opened: true, href: false }), "return", "its address ran out while the member was away");
  assert.equal(V.verifyStep({ ...f, opened: true, signingIn: true }), "signin");
  assert.equal(V.verifyStep({ ...f, signingIn: true, reconnected: true }), "retry");
});

test("only a sign-in of the account that began after the turn failed and ended done is a reconnect", () => {
  const row = (more) => [{ account: "Antigravity", state: "done", started: { at: 200 }, ...more }];
  assert.ok(V.reconnectedSince(100, "Antigravity", row()));
  for (const not of [{ state: "waiting" }, { state: "failed" }, { started: { at: 100 } }, { started: undefined }, { account: "Claude" }]) assert.ok(!V.reconnectedSince(100, "Antigravity", row(not)), JSON.stringify(not));
  // The hub's word that it is over counts once Reconnect was pressed here, not before.
  assert.ok(V.reconnectedSince(100, "Antigravity", [], 150, 160));
  assert.ok(!V.reconnectedSince(100, "Antigravity", [], 0, 160));
  assert.ok(!V.reconnectedSince(100, "Antigravity", [], 170, 160));
});
