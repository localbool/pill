// A thread's verification card holds its account's sign-in (thread/signInHold.ts, settings/accountCapture.ts `holdAccount`)
// only while it shows one under way: never once dismissed, signed in again, turned away or on a pool's account, and not
// again as its pane is gone back to after any of those. Until its start is answered, through them all.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadMany } from "./ts.mjs";

// Node resolves solid-js to its server build, which runs no effects: these tests need the browser's.
const SOLID = import.meta.resolve("solid-js").replace(/server(\.dev)?\.js$/, "solid.js");
const { createRoot, createSignal, flush } = await import(SOLID);
const [H, V, A] = await loadMany(["thread/signInHold", "thread/verification", "settings/accountCapture"], {
  "solid-js": `import { createEffect, createMemo, createSignal } from ${JSON.stringify(SOLID)};`,
  "../features": "const hasFeature = (id) => id === 'oauth_loopback_capture';",
  "../files/download": "const isAppleTouch = () => false;",
  "../platform": "const getPlatform = () => ({ kind: 'desktop' }); const isConnectOnly = () => false;",
  "../sync": "const send = () => ({ answer: Promise.resolve({ ok: true }) });",
  "./blocks": "const safeGoogleVerificationActionHref = (h) => h;",
});

const NAME = "Antigravity";
/** A card as it is drawn, Reconnect pressed: what it holds, and what moves it. */
function card() {
  const [signingIn, setSigningIn] = createSignal(false, { ownedWrite: true });
  const sets = {};
  const reads = {};
  for (const [key, first] of Object.entries({ account: NAME, starting: false, reconnected: false, dismissed: false, pooled: false, ended: false, parked: false })) [reads[key], sets[key]] = createSignal(first);
  const dispose = createRoot((d) => {
    H.holdSignIn({ ...reads, signingIn, stop: () => setSigningIn(false), step: () => V.verifyStep({ href: true, opened: true, signingIn: signingIn(), reconnected: reads.reconnected() }) });
    return d;
  });
  const put = (key, value) => (sets[key](value), flush(), flush());
  const press = () => (setSigningIn(true), flush());
  flush();
  return { put, press, signingIn, dispose: () => (dispose(), flush()), away: () => (put("parked", true), put("parked", false)) };
}
const held = () => A.accountHeld(NAME);

test("the card holds the sign-in from Reconnect on, not out of sight, and again as it is gone back to", () => {
  const c = card();
  assert.equal(held(), false, "nothing pressed");
  c.away();
  assert.equal(held(), false);
  c.press();
  assert.equal(held(), true);
  c.put("parked", true);
  assert.equal(held(), false);
  c.put("parked", false);
  assert.equal(held(), true, "still under way");
  c.dispose();
  assert.equal(held(), false, "gone with the card");
});

test("over, the account is let go of and never held again by going back to the thread: dismissed, or signed in again", () => {
  for (const how of ["dismissed", "reconnected"]) {
    for (const parked of [false, true]) {
      const c = card();
      c.press();
      assert.equal(held(), true, how);
      // Another device may end it while the pane is out of sight.
      if (parked) c.put("parked", true);
      c.put(how, true);
      assert.deepEqual([held(), c.signingIn()], [false, false], how);
      c.away();
      assert.equal(held(), false, `${how}: gone back to`);
      // The next failed turn's card takes this one's place: it asks to verify, and holds nothing by itself.
      c.put(how, false);
      assert.deepEqual([held(), c.signingIn()], [false, false], `${how}: the next one`);
      c.press();
      assert.equal(held(), true);
      c.dispose();
      assert.equal(held(), false);
    }
  }
});

test("until its start is answered it is held whatever becomes of the card: its link, on its way, goes to no Settings", () => {
  for (const how of ["reconnected", "dismissed", "pooled", "parked"]) {
    const c = card();
    c.put("starting", true);
    c.press();
    c.put(how, true);
    assert.equal(held(), true, `${how}: its link has not come`);
    c.put("starting", false);
    assert.equal(held(), false, `${how}: answered`);
    c.dispose();
  }
  const c = card();
  c.put("starting", true);
  c.press();
  c.put("starting", false);
  assert.equal(held(), true, "answered, and still under way");
  c.put("starting", true);
  c.dispose();
  assert.equal(held(), false, "gone with the card");
});

test("not started, turned away or on a pool's account, nothing is held, gone back to or not; tried again, it is", () => {
  const c = card();
  c.press();
  for (const how of ["ended", "pooled"]) {
    c.put(how, true);
    assert.equal(held(), false, how);
    c.away();
    assert.equal(held(), false, `${how}: gone back to`);
    assert.equal(c.signingIn(), true, `${how}: the card still says how it stands`);
    c.put(how, false);
    assert.equal(held(), true, how);
  }
  c.put("account", "");
  assert.equal(held(), false, "no account of the hub's");
  c.dispose();
  // `startSignIn` said why it did not start: the card's own word for it (`setSigningIn(false)`), as `stop` is.
  const src = readFileSync(new URL("../src/thread/VerificationCard.tsx", import.meta.url), "utf8");
  assert.match(src, /if \(!said\) return;\s*setSigningIn\(false\);\s*setWhy\(said\);/);
  assert.match(src, /holdSignIn\(\{ account, signingIn, starting, stop: \(\) => setSigningIn\(false\), step, dismissed: \(\) => !!done\(\)\.dismissed, pooled, ended, parked: useParked\(\) \}\);/);
  assert.doesNotMatch(src, /holdAccount/, "held in the one place");
});
