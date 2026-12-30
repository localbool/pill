// A newer app served by the hub: offered at the top, never forced. With no
// update there is nothing; an update shows "Update ready" with Reload and
// Dismiss, said once by the app's announcer (the banner itself holds no live
// region, so behind a modal its buttons go inert); Dismiss hides it and
// leaves the composer's draft as it was; the same update stays dismissed, a
// newer one is offered again. Reload brings the draft back. A hub that
// restarts serving another app version (a real welcome) puts the offer up;
// met as the page comes back to the front (shown again, or restored from the
// back-forward cache) with nothing to lose, the page takes it by itself, once
// per version a minute (`shell/freshReload.ts`). A chunk that will not load reloads
// the page only while its own address answers: with its hub stopped it stays, offers
// the reload, and connects again as the hub comes back, the offer gone with it unless
// words would be lost. Reload itself, pressed while nothing answers, leaves the page.
// (When the line sets `updateAvailable` is @pill/sync's test: version.test.ts.)

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, renameSync } from "node:fs";
import { connect, createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { APP_UP, openApp } from "./browser.mjs";

const DIST = resolve(dirname(fileURLToPath(import.meta.url)), "../dist");

const DRAFT = "A draft the update must not lose";

const type = (text) =>
  `(() => { const t = document.querySelector('#msg'); t.value = ${JSON.stringify(text)}; t.dispatchEvent(new InputEvent('input', { bubbles: true })); return true; })()`;

test("an update is offered, dismissed without losing the draft, and offered again only when newer", async (t) => {
  const app = await openApp({ signal: t.signal });
  try {
    await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
    await app.until(`!!document.querySelector('#msg')`, 20_000);
    // The same app as the session's: no offer, and the app's announcer already there. The update's toast holds no live
    // region (`silent`); the offer is said by the announcer.
    assert.equal(await app.run(`!!document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-card[data-update]')`), false, "an offer with no update");
    const region = await app.run(`(() => { const r = document.querySelector('.u-toast-stack'); const a = document.querySelector('[data-announcer=polite]'); return { live: r?.getAttribute('aria-live') ?? null, announcer: a && { role: a.getAttribute('role'), live: a.getAttribute('aria-live') } }; })()`);
    assert.deepEqual(region, { live: null, announcer: { role: "status", live: "polite" } }, "the announcer is there before the offer, the toasts' stack is no live region");

    await app.run(type(DRAFT));
    await app.run(`__pill.showUpdate("9.9.9")`);
    await app.until(`!!document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-card[data-update]')`);
    const shown = await app.run(`(() => { const u = document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-card[data-update]'); return {
      inRegion: !!u.closest('[aria-live]:not([aria-live=off]), [role=status], [role=alert], [role=log], output'),
      text: u.querySelector('.u-toast-t').textContent,
      buttons: [...u.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') ?? b.textContent.trim()),
    }; })()`);
    assert.deepEqual(shown, { inRegion: false, text: "Update ready", buttons: ["Dismiss", "Reload"] });
    assert.equal(await app.run(`document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-card[data-update] .u-toast-s').textContent`), "Version 9.9.9");
    await app.until(`document.querySelector('[data-announcer=polite]')?.textContent === 'Update ready'`, 5_000);

    // Dismissed: gone, and the draft is as it was (nothing reloaded).
    await app.run(`document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-card[data-update] button[aria-label=Dismiss]').click()`);
    await app.until(`!document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-card[data-update]')`);
    assert.equal(await app.run(`document.querySelector('#msg').value`), DRAFT);

    // The same update stays dismissed; a newer one is offered.
    await app.run(`__pill.showUpdate(null); __pill.showUpdate("9.9.9")`);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(await app.run(`!!document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-card[data-update]')`), false, "a dismissed update came back");
    await app.run(`__pill.showUpdate("9.9.10")`);
    await app.until(`!!document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-card[data-update]')`);
    assert.equal(await app.run(`document.querySelector('#msg').value`), DRAFT);
  } finally {
    await app.close();
  }
});

test("Reload gives the composer's draft back", async (t) => {
  const app = await openApp({ signal: t.signal });
  try {
    await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
    await app.until(`!!document.querySelector('#msg')`, 20_000);
    await app.run(type(DRAFT));
    await app.run(`__pill.showUpdate("9.9.9")`);
    await app.until(`!!document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-card[data-update]')`);
    // The page that reloads is marked, so the one that comes back is told apart.
    await app.run(`window.__before = true; document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-card[data-update] .u-toast-a').click(); true`);
    await app.until(`!window.__before && typeof __pill !== 'undefined' && !!document.querySelector('.col')`, 30_000);
    await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
    await app.until(`document.querySelector('#msg')?.value === ${JSON.stringify(DRAFT)}`, 10_000);
    // Kept until it is sent.
    assert.equal(await app.run(`localStorage.getItem('pill:draft:new:home')`), DRAFT);
  } finally {
    await app.close();
  }
});

test("a hub that restarts serving another app version offers the update", async (t) => {
  const app = await openApp({ restartable: true, signal: t.signal });
  try {
    await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
    await app.until(`!!document.querySelector('#msg')`, 20_000);
    assert.equal(await app.run(`!!document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-card[data-update]')`), false, "an offer before any upgrade");
    await app.run(type(DRAFT));
    // An upgrade: the hub is back with another app, and says so in its welcome.
    await app.restartHub("9.9.9-upgraded");
    await app.until(`!!document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-card[data-update]')`, 30_000);
    assert.equal(await app.run(`document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-card[data-update] .u-toast-t').textContent`), "Update ready");
    assert.equal(await app.run(`document.querySelector('#msg').value`), DRAFT, "the draft was touched by the offer");
  } finally {
    await app.close();
  }
});

/** The Assistant's stand-in, a chunk of its own the page has not loaded yet: its path in `dist/`. */
const lateChunk = () => {
  const chunk = readdirSync(join(DIST, "assets")).find((f) => f.endsWith(".js") && readFileSync(join(DIST, "assets", f), "utf8").includes("01JDAS"));
  assert.ok(chunk, "the stand-in's chunk");
  return join(DIST, "assets", chunk);
};

test("a chunk-reload offer waved away never hides the hub's own update", async (t) => {
  const app = await openApp({ restartable: true, signal: t.signal });
  const at = lateChunk();
  try {
    await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
    await app.until(`!!document.querySelector('#msg')`, 20_000);
    // Words typed and not kept: a chunk that is gone is offered, never reloaded into.
    await app.run(`(() => { const i = document.createElement('input'); i.type = 'text'; i.id = 'typed-here'; document.body.append(i); i.focus(); i.value = 'half a thought'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    renameSync(at, `${at}.gone`);
    try {
      assert.match(await app.run(`(window.__page = 1, __pill.assistant.clear().then(() => 'loaded', (e) => 'failed: ' + e))`), /^failed: /);
    } finally {
      renameSync(`${at}.gone`, at);
    }
    await app.until(`!!document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-card[data-update=ready]')`, 10_000);
    assert.equal(await app.run(`__pill.the().status.updateAvailable`), null, "the offer is the chunk's, not the hub's");
    await app.run(`(document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-card[data-update=ready] button[aria-label=Dismiss]').click(), true)`);
    await app.until(`!document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-card[data-update=ready]')`, 5_000);

    // The hub is back serving another app: its offer comes, though the chunk's was waved away.
    await app.restartHub("9.9.9-upgraded");
    await app.until(`!!document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-card[data-update=ready]')`, 30_000);
    assert.equal(await app.run(`__pill.the().status.updateAvailable`), "9.9.9-upgraded");
    assert.equal(await app.run(`document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-card[data-update] .u-toast-t').textContent`), "Update ready");
    assert.equal(await app.run(`window.__page`), 1, "no reload: the words typed are still there");
    assert.equal(await app.run(`document.getElementById('typed-here').value`), "half a thought");
  } finally {
    await app.close();
  }
});

// A page brought back to the front (a tab shown again, an iOS home-screen app restored from the back-forward cache)
// that missed its hub's update while away takes it by itself, when nothing would be lost; else "Update ready" waits.
// Headless Chrome is never hidden, so the page's visibility is stood in for and its events sent by hand.
const AWAY = `(() => {
  if (!window.__vis) {
    window.__vis = 'visible';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => window.__vis });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => window.__vis === 'hidden' });
  }
  window.__vis = 'hidden';
  document.dispatchEvent(new Event('visibilitychange'));
  return true;
})()`;
const BACK = `(window.__vis = 'visible', document.dispatchEvent(new Event('visibilitychange')), true)`;
/** What's New's handoff (`stampReload`), copied where it outlives the reload: the page that comes back reads it at once. */
const WATCH_STAMP = `(() => {
  const set = Storage.prototype.setItem;
  Storage.prototype.setItem = function (k, v) {
    if (this === sessionStorage && k === 'pill:updated-from') localStorage.setItem('__test.stamped', v);
    return set.call(this, k, v);
  };
  localStorage.removeItem('__test.stamped');
  return true;
})()`;
const NEWER = "9.9.9-upgraded";
const offered = `__pill.the().status.updateAvailable === ${JSON.stringify(NEWER)} && __pill.the().status.line === 'open' && !!document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-card[data-update=ready]')`;
const reloaded = `!window.__page && typeof __pill !== 'undefined' && !!document.querySelector('.col')`;
const typedAside = `(() => { const i = document.createElement('input'); i.type = 'text'; i.id = 'typed-here'; document.body.append(i); i.focus(); i.value = 'half a thought'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`;
const settle = (ms = 1_500) => new Promise((r) => setTimeout(r, ms));

async function home(app, { minAway = 0 } = {}) {
  await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
  await app.until(`!!document.querySelector('#msg')`, 20_000);
  // A minute away is what counts as coming back idle; the tests go away for less, unless the test is of that.
  if (minAway !== null) await app.run(`(__pill.update.minAway(${minAway}), true)`);
}
/** The page's own `/healthz`, as the page fetches it before a reload by itself: counted, and answered by `how`. */
const HEALTHZ = (how) => `(() => {
  window.__fetch ??= window.fetch;
  window.__probes = 0;
  window.fetch = (u, o) => {
    if (!String(u).endsWith('/healthz')) return window.__fetch(u, o);
    window.__probes++;
    ${how}
  };
  return true;
})()`;

test("a page brought back to the front takes the update it missed: What's New's handoff said, the draft kept", async (t) => {
  const app = await openApp({ restartable: true, signal: t.signal });
  try {
    await home(app);
    await app.run(type(DRAFT));
    // The draft written, the member's hand left the words (a click elsewhere): words typed in a field that still has
    // the focus hold a reload by itself ("then pressed or typed in" below), and this is of the draft kept, not the focus.
    await app.run(`(document.activeElement?.blur(), true)`);
    await app.run(WATCH_STAMP);
    // The demo hub never looked for a release, so the page knows not what it runs: said here, for the handoff.
    await app.run(`(__pill.whatsNew.running('9.9.7'), true)`);
    await app.run(`(window.__page = 1, true)`);
    await app.run(AWAY);
    // Updated while the page was away: offered, not taken, while it is not in front.
    await app.restartHub(NEWER);
    await app.until(offered, 30_000);
    await settle();
    assert.equal(await app.run(`window.__page`), 1, "reloaded while hidden");
    // Back to the front: taken.
    await app.run(BACK);
    await app.until(reloaded, 30_000);
    assert.equal(await app.run(`__pill.the().status.updateAvailable`), null, "the page runs the hub's app now");
    assert.equal(await app.run(`localStorage.getItem('__test.stamped')`), "9.9.7", "stampReload() before the reload");
    assert.equal(await app.run(`JSON.parse(sessionStorage.getItem('pill.update-reload')).target`), NEWER, "the loop guard kept");
    await home(app);
    await app.until(`document.querySelector('#msg')?.value === ${JSON.stringify(DRAFT)}`, 10_000);
    assert.equal(await app.run(`!!document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-card[data-update=ready]')`), false);
  } finally {
    await app.close();
  }
});

test("back to the front while the line is still down: the welcome that names a newer app takes it", async (t) => {
  const app = await openApp({ restartable: true, signal: t.signal });
  try {
    await home(app);
    await app.run(`(window.__page = 1, true)`);
    await app.run(AWAY);
    await app.run(BACK);
    // The line comes back (the hub away, then back serving another app) just after the page came back.
    await app.restartHub(NEWER);
    await app.until(reloaded, 30_000);
    assert.equal(await app.run(`JSON.parse(sessionStorage.getItem('pill.update-reload')).target`), NEWER);
  } finally {
    await app.close();
  }
});

test("words not kept, or a reload by itself just made for this version: Update ready waits instead", async (t) => {
  const app = await openApp({ restartable: true, signal: t.signal });
  try {
    await home(app);
    await app.run(`(window.__page = 1, true)`);
    await app.run(typedAside);
    await app.run(AWAY);
    await app.restartHub(NEWER);
    await app.until(offered, 30_000);
    // Words typed and not kept: never reloaded by itself, whatever brings it back.
    await app.run(BACK);
    await app.run(`(window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })), true)`);
    await settle();
    assert.equal(await app.run(`window.__page`), 1, "reloaded over words typed");
    assert.equal(await app.run(`document.getElementById('typed-here').value`), "half a thought");
    assert.equal(await app.run(`document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-card[data-update=ready] .u-toast-t').textContent`), "Update ready");
    assert.equal(await app.run(`sessionStorage.getItem('pill.update-reload')`), null, "no guard written for a reload not made");

    // The words gone, but this tab reloaded by itself into this version moments ago: a loop, so the banner waits.
    await app.run(`(document.getElementById('typed-here').remove(), sessionStorage.setItem('pill.update-reload', JSON.stringify({ target: ${JSON.stringify(NEWER)}, at: Date.now() })), true)`);
    await app.run(AWAY);
    await app.run(BACK);
    await settle();
    assert.equal(await app.run(`window.__page`), 1, "reloaded in a loop");
    assert.ok(await app.run(`!!document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-card[data-update=ready]')`), "Update ready offered instead");

    // Another version's guard is no loop of this one's: taken.
    await app.run(`(sessionStorage.setItem('pill.update-reload', JSON.stringify({ target: '9.9.8', at: Date.now() })), true)`);
    await app.run(AWAY);
    await app.run(BACK);
    await app.until(reloaded, 30_000);
  } finally {
    await app.close();
  }
});

test("a page restored from the back-forward cache takes the update; a page shown fresh does not", async (t) => {
  const app = await openApp({ restartable: true, signal: t.signal });
  try {
    await home(app);
    await app.run(`(window.__page = 1, true)`);
    // Met with the page in front all along: offered only (as "a hub that restarts…" above).
    await app.restartHub(NEWER);
    await app.until(offered, 30_000);
    await app.run(`(window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: false })), true)`);
    await settle();
    assert.equal(await app.run(`window.__page`), 1, "a pageshow not from the cache reloaded");
    await app.run(`(window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })), true)`);
    await app.until(reloaded, 30_000);
    assert.equal(await app.run(`__pill.the().status.updateAvailable`), null);
  } finally {
    await app.close();
  }
});

test("a quick return is the person mid-task: no reload; a page restored from the back-forward cache always counts", async (t) => {
  const app = await openApp({ restartable: true, signal: t.signal });
  try {
    // The real least time away: a minute.
    await home(app, { minAway: null });
    await app.run(`(window.__page = 1, true)`);
    await app.run(AWAY);
    await app.restartHub(NEWER);
    await app.until(offered, 30_000);
    // Back within the minute (a picker, a code copied from another app): the banner, never a reload.
    await app.run(BACK);
    await settle();
    assert.equal(await app.run(`window.__page`), 1, "reloaded on a quick return");
    assert.ok(await app.run(`!!document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-card[data-update=ready]')`));
    await app.run(`(window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })), true)`);
    await app.until(reloaded, 30_000);
  } finally {
    await app.close();
  }
});

/** Home's composer took the focus on its own as it was drawn (thread/Composer.tsx), the member's hand not on it yet. */
const AUTOFOCUSED = `(() => { const f = document.querySelector('form.comp'); return !!f && f.hasAttribute('data-autofocused') && f.contains(document.activeElement); })()`;

test("Home's composer focused on its own and left untouched: a page back at the front takes the update", async (t) => {
  const app = await openApp({ restartable: true, signal: t.signal });
  try {
    await home(app);
    await app.until(AUTOFOCUSED, 10_000);
    await app.run(`(window.__page = 1, true)`);
    await app.run(AWAY);
    await app.restartHub(NEWER);
    await app.until(offered, 30_000);
    // The window losing the focus while away leaves the words focused, and still no one's typing.
    await app.run(`(document.activeElement.dispatchEvent(new FocusEvent('focusout', { bubbles: true })), true)`);
    await settle(300);
    assert.equal(await app.run(AUTOFOCUSED), true, "still focused on its own after the window's blur");
    await app.run(BACK);
    await app.until(reloaded, 30_000);
  } finally {
    await app.close();
  }
});

test("Home's composer focused on its own, then pressed or typed in: a field with the focus, no reload", async (t) => {
  const app = await openApp({ restartable: true, signal: t.signal });
  try {
    await home(app);
    await app.until(AUTOFOCUSED, 10_000);
    // A press in the words (an empty field clicked on purpose): the member's now.
    await app.run(`(document.activeElement.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })), true)`);
    assert.equal(await app.run(`document.querySelector('form.comp').hasAttribute('data-autofocused')`), false, "a press makes it the member's");
    await app.run(`(window.__page = 1, true)`);
    await app.run(AWAY);
    await app.restartHub(NEWER);
    await app.until(offered, 30_000);
    await app.run(BACK);
    await settle();
    assert.equal(await app.run(`window.__page`), 1, "reloaded over the composer the member pressed in");
    assert.ok(await app.run(`!!document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-card[data-update=ready]')`), "Update ready offered instead");
  } finally {
    await app.close();
  }
});

test("Home's composer focused on its own, then a key: a field with the focus, no reload", async (t) => {
  const app = await openApp({ restartable: true, signal: t.signal });
  try {
    await home(app);
    await app.until(AUTOFOCUSED, 10_000);
    await app.run(`(document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', bubbles: true })), true)`);
    assert.equal(await app.run(`document.querySelector('form.comp').hasAttribute('data-autofocused')`), false, "a key makes it the member's");
    await app.run(`(window.__page = 1, true)`);
    await app.run(AWAY);
    await app.restartHub(NEWER);
    await app.until(offered, 30_000);
    await app.run(BACK);
    await settle();
    assert.equal(await app.run(`window.__page`), 1, "reloaded over the composer the member typed in");
  } finally {
    await app.close();
  }
});

/** What's New's feed as the hub gives it, at `current` (Review 2 probe, N1). */
const wnItem = (id, title, description) => ({ id, title, description });
const wnRelease = (version, over = {}) => ({ version, released_at: "2026-12-09", title: `Release ${version}`, summary: `What ${version} brings.`, highlights: [], sections: [], ...over });
const WN_RELEASES = [
  wnRelease("1.6.0", { title: "Calmer threads", highlights: [wnItem("fast-switch", "Faster switching", "Threads open at once.")] }),
  wnRelease("1.1.0", { highlights: [wnItem("old", "Old", "Already seen.")] }),
];
const feedAt = (current) => ({ schema: 1, channel: "stable", current_version: current, releases: WN_RELEASES.filter((r) => r.version <= current) });
const WN_SHEET = ".u-sheet.wnx-sheet";

test("What's New by itself over Home's self-focused composer, closed with Escape: the focus back in the words is still no one's typing, and the page takes the update", async (t) => {
  const app = await openApp({ restartable: true, signal: t.signal });
  try {
    await home(app);
    await app.until(AUTOFOCUSED, 10_000);
    assert.equal(await app.run(`__pill.whatsNew.auto(${JSON.stringify(feedAt("1.1.0"))}, { updatedFrom: null })`), "seed_silent");
    await app.until(`__pill.whatsNew.seen().local === "1.1.0"`, 10_000);
    await settle(1_200);
    assert.equal(await app.run(`__pill.whatsNew.auto(${JSON.stringify(feedAt("1.6.0"))}, { updatedFrom: null })`), "show");
    await app.until(`!!document.querySelector(${JSON.stringify(WN_SHEET)})`, 10_000);
    await settle(600);
    // The sheet has the focus; the words keep their mark for when it comes back.
    assert.equal(await app.run(`document.querySelector('form.comp').contains(document.activeElement)`), false, "the sheet took the focus");
    assert.equal(await app.run(`document.querySelector('form.comp').hasAttribute('data-autofocused')`), true, "the mark kept while a sheet has the focus");
    await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await app.until(`!document.querySelector(${JSON.stringify(WN_SHEET)})`, 10_000);
    await app.until(AUTOFOCUSED, 10_000);
    await app.run(`(window.__page = 1, true)`);
    await app.run(AWAY);
    await app.restartHub(NEWER);
    await app.until(offered, 30_000);
    await app.run(BACK);
    await app.until(reloaded, 30_000);
  } finally {
    await app.close();
  }
});

test("a new discussion carrying a brief, its composer self-focused and untouched: no reload by itself, and the brief is kept", async (t) => {
  const app = await openApp({ restartable: true, signal: t.signal });
  try {
    await app.run(`__pill.go({ project: null, screen: { kind: "new" } })`);
    await app.until(`!!document.querySelector('.th.fresh form.comp')`, 20_000);
    await app.run(`(__pill.briefs.set({ project: null, kind: "New role", title: "Add a role", facts: [["Role", "Reviewer"]], instruction: "Write the role." }), true)`);
    await app.until(`!!document.querySelector('.th.fresh .brc')`, 10_000);
    await app.run(`(__pill.update.minAway(0), true)`);
    await app.until(`(() => { const f = document.querySelector('.th.fresh form.comp'); return !!f && f.hasAttribute('data-autofocused') && f.contains(document.activeElement); })()`, 10_000);
    await app.run(`(window.__page = 1, true)`);
    await app.run(AWAY);
    await app.restartHub(NEWER);
    await app.until(offered, 30_000);
    await app.run(BACK);
    await settle();
    assert.equal(await app.run(`window.__page`), 1, "reloaded by itself over a brief held in memory");
    assert.equal(await app.run(`__pill.briefs.get()?.title ?? null`), "Add a role", "the brief kept");
    assert.ok(await app.run(`!!document.querySelector('.th.fresh .brc')`), "its card still shown");
    assert.ok(await app.run(`!!document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-card[data-update=ready]')`), "Update ready offered instead");
  } finally {
    await app.close();
  }
});

test("a window open, a field with the focus, or a page address that does not answer with the app: no reload", async (t) => {
  const app = await openApp({ restartable: true, signal: t.signal });
  try {
    await home(app);
    await app.run(`(window.__page = 1, true)`);
    await app.run(AWAY);
    await app.restartHub(NEWER);
    await app.until(offered, 30_000);
    await app.run(HEALTHZ(`return window.__fetch(u, o);`));

    // A dialog over the page (a sheet, a wizard, a confirmation): held, and the page's address not even asked.
    await app.run(`(() => { const d = document.createElement('div'); d.id = 'over'; d.setAttribute('role', 'dialog'); d.setAttribute('aria-modal', 'true'); d.textContent = 'Paste the code'; document.body.append(d); return true; })()`);
    await app.run(BACK);
    await settle();
    assert.equal(await app.run(`window.__page`), 1, "reloaded under an open dialog");
    assert.equal(await app.run(`window.__probes`), 0);
    await app.run(`(document.getElementById('over').remove(), true)`);

    // A field with the focus, nothing typed yet (an input method may hold words): held.
    await app.run(`(() => { const i = document.createElement('input'); i.type = 'text'; i.id = 'focused-here'; document.body.append(i); i.focus(); return true; })()`);
    await app.run(AWAY);
    await app.run(BACK);
    await settle();
    assert.equal(await app.run(`window.__page`), 1, "reloaded over a focused field");
    await app.run(`(document.getElementById('focused-here').remove(), true)`);

    // The page's own address does not answer (a network moving, a tailnet still dialing): a reload would land on an
    // error page, so none.
    await app.run(HEALTHZ(`return Promise.reject(new TypeError('Failed to fetch'));`));
    await app.run(AWAY);
    await app.run(BACK);
    await app.until(`window.__probes >= 1`, 5_000);
    await settle();
    assert.equal(await app.run(`window.__page`), 1, "reloaded with no answer from its address");
    assert.equal(await app.run(`sessionStorage.getItem('pill.update-reload')`), null, "no guard written for a reload not made");

    // It answers, but serving another app than the one offered (a stale app on disk): no reload, and none again from
    // this page, though it answers well later.
    await app.run(HEALTHZ(`return Promise.resolve(new Response(JSON.stringify({ ok: true, phase: 'healthy', app_version: '0.0.1' }), { status: 200, headers: { 'content-type': 'application/json' } }));`));
    await app.run(AWAY);
    await app.run(BACK);
    await app.until(`window.__probes >= 1`, 5_000);
    await settle();
    assert.equal(await app.run(`window.__page`), 1, "reloaded into another app than the one offered");
    await app.run(HEALTHZ(`return window.__fetch(u, o);`));
    await app.run(AWAY);
    await app.run(BACK);
    await settle();
    assert.equal(await app.run(`window.__page`), 1, "tried again into a version its address said it does not serve");
    assert.equal(await app.run(`window.__probes`), 0, "not asked again");
    assert.ok(await app.run(`!!document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-card[data-update=ready]')`), "Update ready offered throughout");
  } finally {
    await app.close();
  }
});

test("an upload in pieces holds a reload by itself until it settles, the line idle between pieces", async (t) => {
  const app = await openApp({ restartable: true, signal: t.signal });
  try {
    await home(app);
    await app.run(`(window.__page = 1, true)`);
    await app.run(AWAY);
    await app.restartHub(NEWER);
    await app.until(offered, 30_000);
    // The hub's answers to pieces, made here: each piece answered at once, the last held until let go. Nothing is on
    // the line meanwhile (\`waiting\` stays 0), as between real pieces.
    await app.run(`(() => {
      const p = __pill.the(); const o = p.send; p.__beforeFake = o; window.__pieces = 0;
      window.__letGo = null; const last = new Promise((r) => (window.__letGo = r));
      p.send = (n, a, x) => {
        if (n !== 'attachment.upload' || !a.upload_id) return o(n, a, x);
        window.__pieces++;
        const out = a.done ? last.then(() => ({ ok: true, output: { id: 'att_fake', name: 'film.mov', mime: 'video/quicktime' } })) : new Promise((r) => setTimeout(() => r({ ok: true, output: { kind: 'done' } }), 50));
        return { answer: out };
      };
      return true;
    })()`);
    await app.run(`(() => { const t = document.querySelector('#msg'); const d = new DataTransfer(); d.items.add(new File([new Uint8Array(12 * 1024 * 1024)], 'film.mov', { type: 'video/quicktime' })); t.dispatchEvent(new DragEvent('dragover', { dataTransfer: d, bubbles: true, cancelable: true })); t.dispatchEvent(new DragEvent('drop', { dataTransfer: d, bubbles: true, cancelable: true })); return true; })()`);
    await app.until(`window.__pieces >= 2 && !!document.querySelector('#msg .ich[data-pending]')`, 15_000);
    assert.equal(await app.run(`__pill.the().status.waiting`), 0, "the line idle mid-upload");
    await app.run(`(document.activeElement?.blur?.(), true)`);
    await app.run(AWAY);
    await app.run(BACK);
    await settle(2_000);
    assert.equal(await app.run(`window.__page`), 1, "reloaded mid-upload: the attachment would be lost");
    assert.ok(await app.run(`!!document.querySelector('#msg .ich[data-pending]')`), "the chip still loading");

    // Settled: the hold goes with it, and the next return takes the update.
    await app.run(`(window.__letGo(), true)`);
    await app.until(`!document.querySelector('#msg .ich[data-pending]')`, 10_000);
    await app.run(`(document.activeElement?.blur?.(), true)`);
    await app.run(AWAY);
    await app.run(BACK);
    await app.until(reloaded, 30_000);
  } finally {
    await app.close();
  }
});

// The wiki's page editor (`wiki/Wiki.tsx`): a picture still going up, or its Markdown put in and not saved, holds a
// reload by itself as the composer's upload does. The picture goes in while the body isn't focused (Preview), so no
// `input` is ever sent: only the editor's own `data-unsaved` says the draft is there.
const PNG_1PX = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const dropPicture = (file) => `(() => {
  const t = document.querySelector('.wk .wk-ed .wk-mdf'); if (!t) return false;
  const d = new DataTransfer(); d.items.add(${file});
  t.dispatchEvent(new DragEvent('dragover', { dataTransfer: d, bubbles: true, cancelable: true }));
  t.dispatchEvent(new DragEvent('drop', { dataTransfer: d, bubbles: true, cancelable: true }));
  return true;
})()`;
const held = `!!document.querySelector('.wk .wk-ed[data-unsaved]')`;

async function editPage(app, mode = "preview") {
  const project = app.world.projects[0];
  await app.run(`__pill.go({ project: ${JSON.stringify(project)}, screen: { kind: "wiki", slug: "architecture" } })`);
  await app.until(`document.querySelector('.wk .wk-doc h2')?.textContent === 'Architecture' && !!document.querySelector('.wk .wk-edit')`, 20_000);
  await app.run(`(document.querySelector('.wk .wk-edit').click(), true)`);
  await app.until(`!!document.querySelector('.wk .wk-ed .wk-mdf')`, 10_000);
  // Preview: no typing field on the page, so a picture's Markdown goes in with no `input`.
  await app.run(`(document.querySelector('.wk .wk-ed .wk-sg[data-mode=${mode}]').click(), true)`);
  await app.until(mode === "preview" ? `!document.querySelector('.wk .wk-ed textarea[name=body]')` : `!!document.querySelector('.wk .wk-ed textarea[name=body]')`, 5_000);
  assert.equal(await app.run(held), false, "an editor just opened holds nothing");
}
/** The hub's answers to a picture's pieces, as for the composer's: the last held until `__letGo()`, the line idle between. */
const PIECES = `(() => {
  const p = __pill.the(); const o = p.send; window.__pieces = 0;
  window.__letGo = null; const last = new Promise((r) => (window.__letGo = r));
  p.send = (n, a, x) => {
    if (n === 'wiki.asset_upload') return { answer: Promise.resolve({ ok: true, output: { id: 'was_${"0".repeat(25)}1', uri: 'pill-wiki-asset://was_${"0".repeat(25)}1' } }) };
    if (n !== 'attachment.upload' || !a.upload_id) return o(n, a, x);
    window.__pieces++;
    const out = a.done ? last.then(() => ({ ok: true, output: { id: 'att_fake', name: 'shot.png', mime: 'image/png' } })) : new Promise((r) => setTimeout(() => r({ ok: true, output: { kind: 'done' } }), 50));
    return { answer: out };
  };
  return true;
})()`;

test("a wiki picture going up in pieces, then its Markdown not saved, holds a reload by itself; Cancel lets it go", async (t) => {
  const app = await openApp({ restartable: true, signal: t.signal });
  try {
    await home(app);
    await editPage(app);
    await app.run(`(window.__page = 1, true)`);
    await app.run(AWAY);
    await app.restartHub(NEWER);
    await app.until(offered, 30_000);
    // The hub's answers to the picture's pieces, then the wiki's own answer for it.
    await app.run(PIECES);
    await app.run(dropPicture(`new File([new Uint8Array(6 * 1024 * 1024)], 'shot.png', { type: 'image/png' })`));
    await app.until(`window.__pieces >= 2 && !!document.querySelector('.wk .wk-ed .wk-up:not([data-failed])')`, 15_000);
    assert.equal(await app.run(`__pill.the().status.waiting`), 0, "the line idle mid-upload");
    assert.ok(await app.run(held), "the editor holds while the picture goes up");
    await app.run(`(document.activeElement?.blur?.(), true)`);
    await app.run(AWAY);
    await app.run(BACK);
    await settle(2_000);
    assert.equal(await app.run(`window.__page`), 1, "reloaded mid-upload: the picture would be lost");

    // In: its Markdown in the body, not saved. Still held.
    await app.run(`(window.__letGo(), true)`);
    await app.until(`!document.querySelector('.wk .wk-ed .wk-up')`, 10_000);
    assert.ok(await app.run(held), "the picture's Markdown is a change not saved");
    await app.run(`(document.activeElement?.blur?.(), true)`);
    await app.run(AWAY);
    await app.run(BACK);
    await settle(2_000);
    assert.equal(await app.run(`window.__page`), 1, "reloaded over a picture not saved");
    assert.ok(await app.run(`!!document.querySelector('.wk .wk-ed')`), "the editor still open");

    // Thrown away: nothing left to lose, and the next return takes the update.
    await app.run(`([...document.querySelectorAll('.wk .wk-ed button')].find((b) => b.textContent.trim() === 'Cancel').click(), true)`);
    await app.until(`!document.querySelector('.wk .wk-ed')`, 5_000);
    await app.run(`(document.activeElement?.blur?.(), true)`);
    await app.run(AWAY);
    await app.run(BACK);
    await app.until(reloaded, 30_000);
  } finally {
    await app.close();
  }
});

test("a wiki picture going up holds a reload by itself even with the body back as it opened", async (t) => {
  const app = await openApp({ restartable: true, signal: t.signal });
  try {
    await home(app);
    await editPage(app, "write");
    await app.run(`(window.__page = 1, true)`);
    await app.run(AWAY);
    await app.restartHub(NEWER);
    await app.until(offered, 30_000);
    await app.run(PIECES);
    // The body focused first, so the words it took focus with are the ones the editor opened with.
    await app.run(`(window.__opened = document.querySelector('.wk .wk-ed textarea[name=body]').value, document.querySelector('.wk .wk-ed textarea[name=body]').focus(), true)`);
    await app.run(dropPicture(`new File([new Uint8Array(6 * 1024 * 1024)], 'shot.png', { type: 'image/png' })`));
    await app.until(`window.__pieces >= 2 && !!document.querySelector('.wk .wk-ed .wk-up:not([data-failed])')`, 15_000);
    // Its uploading line taken out by hand: the draft is the page as it opened, and the typed field as it took focus.
    // Only the picture still going up is left to lose.
    await app.run(`(() => { const t = document.querySelector('.wk .wk-ed textarea[name=body]'); t.value = window.__opened; t.dispatchEvent(new InputEvent('input', { bubbles: true })); return true; })()`);
    await app.until(`document.querySelector('.wk .wk-ed textarea[name=body]').value === window.__opened`, 5_000);
    assert.ok(await app.run(`!!document.querySelector('.wk .wk-ed .wk-up:not([data-failed])')`), "the picture still going up");
    assert.ok(await app.run(held), "the editor holds while the picture goes up, the body as it opened");
    await app.run(`(document.activeElement?.blur?.(), true)`);
    await app.run(AWAY);
    await app.run(BACK);
    await settle(2_000);
    assert.equal(await app.run(`window.__page`), 1, "reloaded mid-upload: the picture would be lost");
    assert.ok(await app.run(held), "still held");
    await app.run(`(window.__letGo(), true)`);
  } finally {
    await app.close();
  }
});

test("a wiki picture put in and saved: the editor's hold goes with it, and the update is taken", async (t) => {
  const app = await openApp({ restartable: true, signal: t.signal });
  try {
    await home(app);
    await editPage(app);
    await app.run(dropPicture(`new File([Uint8Array.from(atob(${JSON.stringify(PNG_1PX)}), (c) => c.charCodeAt(0))], 'dot.png', { type: 'image/png' })`));
    await app.until(`!document.querySelector('.wk .wk-ed .wk-up')`, 15_000);
    assert.ok(await app.run(held), "the picture's Markdown is a change not saved");
    // Back to Write to check it is in the body as the hub keeps it.
    await app.run(`(document.querySelector('.wk .wk-ed .wk-sg[data-mode=write]').click(), true)`);
    await app.until(`/pill-wiki-asset:\\/\\/was_/.test(document.querySelector('.wk .wk-ed textarea[name=body]')?.value ?? '')`, 5_000);
    await app.run(`(() => { const e = document.querySelector('.wk .wk-ed input[name=change]'); e.focus(); e.value = 'A picture'; e.dispatchEvent(new InputEvent('input', { bubbles: true })); return true; })()`);
    await app.run(`(document.querySelector('.wk .wk-ed .wk-save').click(), true)`);
    await app.until(`!document.querySelector('.wk .wk-ed') && !!document.querySelector('.wk .wk-doc')`, 10_000);

    await app.run(`(document.activeElement?.blur?.(), window.__page = 1, true)`);
    await app.run(AWAY);
    await app.restartHub(NEWER);
    await app.until(offered, 30_000);
    await app.run(BACK);
    await app.until(reloaded, 30_000);
  } finally {
    await app.close();
  }
});

/** The late chunk asked for (`lateChunk`): "loaded", or how it failed. */
const askChunk = `__pill.assistant.clear().then(() => 'loaded', (e) => 'failed: ' + e)`;
const READY = `!!document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-card[data-update=ready]')`;
/** Several more chunks failing at once, as the screens fetched ahead do with the hub down: whether any event was taken. */
const BURST = `[1, 2, 3, 4, 5].map((n) => {
  const e = new Event('vite:preloadError', { cancelable: true });
  e.payload = new TypeError('Failed to fetch dynamically imported module: ' + location.origin + '/assets/later-' + n + '.js');
  window.dispatchEvent(e);
  return e.defaultPrevented;
}).some(Boolean)`;
/** How often "Update ready" is put in the announcer from here on (`window.__said`). */
const HEAR = `(() => {
  window.__said = 0;
  const at = document.querySelector('[data-announcer=polite]');
  new MutationObserver((all) => { for (const m of all) for (const n of m.addedNodes) if (n.textContent === 'Update ready') window.__said++; }).observe(at, { childList: true, subtree: true });
  return !!at;
})()`;

test("a chunk that will not load while the page's address does not answer: no reload, one offer; once it answers, the page loads again", async (t) => {
  const app = await openApp({ signal: t.signal });
  const at = lateChunk();
  try {
    await home(app);
    renameSync(at, `${at}.gone`);
    try {
      assert.equal(await app.run(`navigator.onLine`), true);
      await app.until(`__pill.the().status.waiting === 0`);
      assert.ok(await app.run(HEAR), "the announcer is there");
      await app.run(`(window.__page = 1, true)`);
      const SWAPPING = `return Promise.resolve(new Response(JSON.stringify({ ok: false, phase: 'swapping' }), { status: 503, headers: { 'content-type': 'application/json' } }));`;
      const REFUSED = `return Promise.reject(new TypeError('Failed to fetch'));`;
      for (const [why, how] of [["swapping", SWAPPING], ["refused", REFUSED]]) {
        await app.run(HEALTHZ(how));
        assert.match(await app.run(askChunk), /^failed: /, why);
        await app.until(`window.__probes >= 1`, 5_000);
        await app.until(READY, 5_000);
        assert.equal(await app.run(BURST), false, `${why}: the failures are left to who asked`);
        await settle();
        assert.equal(await app.run(`window.__page`), 1, `${why}: no reload`);
        assert.equal(await app.run(`sessionStorage.getItem('pill.chunk-reload')`), null, `${why}: no guard for a reload not made`);
        assert.equal(await app.run(`window.__probes`), 2, `${why}: asked once for the chunk, once for all that failed together`);
        assert.equal(await app.run(`window.__said`), 1, `${why}: offered once, however many fail`);
        assert.equal(await app.run(`document.querySelectorAll('.u-toast-item:not([data-leaving]) .u-toast-card[data-update=ready]').length`), 1, why);
      }

      // Waved away, the next failure offers it again.
      await app.run(`(document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-card[data-update=ready] button[aria-label=Dismiss]').click(), true)`);
      await app.until(`!${READY}`, 5_000);
      await app.run(BURST);
      await app.until(READY, 5_000);
      assert.equal(await app.run(`window.__page`), 1);

      // The hub answers again: a chunk that still will not load is a page older than its app.
      await app.run(HEALTHZ(`return window.__fetch(u, o);`));
      await app.run(`(${askChunk}, true)`);
      await app.until(`${reloaded} && !!sessionStorage.getItem('pill.chunk-reload')`, 30_000);
    } finally {
      renameSync(`${at}.gone`, at);
    }
  } finally {
    await app.close();
  }
});

const press = `(document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-card[data-update=ready] .u-toast-a').click(), true)`;

test("Reload pressed while the page's address does not answer leaves the page and the offer; once it answers, the page loads again", async (t) => {
  const app = await openApp({ signal: t.signal });
  try {
    await home(app);
    await app.run(WATCH_STAMP);
    await app.run(`(window.__page = 1, __pill.showUpdate("9.9.9"), true)`);
    await app.until(READY, 5_000);
    const swapping = `new Response(JSON.stringify({ ok: false, phase: 'swapping' }), { status: 503, headers: { 'content-type': 'application/json' } })`;
    await app.run(HEALTHZ(`return new Promise((done) => (window.__answer = () => done(${swapping})));`));
    for (let i = 0; i < 3; i++) await app.run(press);
    assert.equal(await app.run(`window.__probes`), 1, "pressed again while it is asked: asked once");
    await app.run(`(window.__answer(), true)`);
    await settle(2_500);
    assert.equal(await app.run(`window.__page`), 1, "no reload into a hub that is swapping");
    assert.ok(await app.run(READY), "the offer stays");
    assert.equal(await app.run(`localStorage.getItem('__test.stamped')`), null, "no handoff to What's New for a reload not made");

    // Refused, it is asked again at the next press.
    await app.run(HEALTHZ(`return Promise.reject(new TypeError('Failed to fetch'));`));
    await app.run(press);
    await app.until(`window.__probes === 1`, 5_000);
    await settle(2_500);
    assert.equal(await app.run(`window.__page`), 1, "no reload with nothing there");
    assert.ok(await app.run(READY));

    await app.run(HEALTHZ(`return window.__fetch(u, o);`));
    await app.run(press);
    await app.until(reloaded, 30_000);
  } finally {
    await app.close();
  }
});

test("an app that cannot start stays on its own page while its address does not answer, Reload pressed or not", async (t) => {
  const app = await openApp({ signal: t.signal });
  try {
    await home(app);
    // From the next load on: the engine's worker does not start, and the page's address answers as the test says.
    await app.send("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
      const says = localStorage.getItem('__test.start');
      if (!says) return;
      sessionStorage.setItem('__test.loads', String(Number(sessionStorage.getItem('__test.loads') ?? 0) + 1));
      window.Worker = class { constructor() { throw new Error('no worker (test)'); } };
      const real = window.fetch;
      window.__probes = 0;
      window.__down = says === 'down';
      window.fetch = (u, o) => {
        if (!String(u).endsWith('/healthz')) return real(u, o);
        window.__probes++;
        return window.__down ? new Promise((_, no) => setTimeout(() => no(new TypeError('Failed to fetch')), 300)) : real(u, o);
      };
    })()` });
    const loads = `Number(sessionStorage.getItem('__test.loads'))`;
    const failed = `document.querySelector('.boot.now.failed[role=alert] button')`;
    await app.run(`(localStorage.setItem('__test.start', 'down'), location.reload(), true)`);
    await app.until(`!!${failed}`, 30_000);
    assert.deepEqual(await app.run(`[${loads}, window.__probes, sessionStorage.getItem('pill.boot-reload')]`), [1, 1, null], "asked, and not loaded again");

    // Reload pressed with nothing there: asked once however often it is pressed, and the page stays as it was.
    await app.run(`(window.__page = 1, ${failed}.click(), ${failed}.click(), ${failed}.click(), true)`);
    await settle(2_500);
    assert.deepEqual(await app.run(`[window.__page, window.__probes, !!${failed}]`), [1, 2, true]);

    // Its address answers again: the page loads, and, still failing, once more by itself, then says so.
    await app.run(`(localStorage.setItem('__test.start', 'up'), window.__down = false, ${failed}.click(), true)`);
    await app.until(`!window.__page && ${loads} === 3 && !!${failed}`, 30_000);
    await settle(2_500);
    assert.equal(await app.run(loads), 3, "never in a loop");

    // And with its worker back, Reload starts it.
    await app.run(`(localStorage.removeItem('__test.start'), window.__page = 1, ${failed}.click(), true)`);
    await app.until(reloaded, 30_000);
  } finally {
    await app.close();
  }
});

/**
 * The app's address as a hub's own is: with the hub stopped, nothing listens there. (The demo's server stays up while
 * its hub is away.) Connections pass through to `to`; `down()` closes the port and cuts every one, `up()` opens it again.
 */
async function front(to) {
  const open = new Set();
  const server = createServer((from) => {
    const on = connect(to, "127.0.0.1");
    for (const [a, b] of [[from, on], [on, from]]) {
      open.add(a);
      a.on("error", () => {});
      a.on("close", () => (open.delete(a), b.destroy()));
      a.pipe(b);
    }
  });
  const listen = (port) => new Promise((done, fail) => server.once("error", fail).listen(port, "127.0.0.1", () => (server.off("error", fail), done())));
  await listen(0);
  const { port } = server.address();
  const down = () => new Promise((done) => {
    server.close(() => done());
    for (const s of open) s.destroy();
  });
  return { url: `http://127.0.0.1:${port}/`, down, up: () => listen(port) };
}

test("the hub stopped as a chunk is fetched: the page stays, Reload pressed or not, and connects again as the hub starts, the offer gone unless words would be lost", async (t) => {
  const app = await openApp({ restartable: true, signal: t.signal });
  const hub = await front(app.port);
  let up = true;
  try {
    await app.send("Page.navigate", { url: hub.url });
    await app.until(`location.href.startsWith(${JSON.stringify(hub.url)}) && ${APP_UP} && __pill.the().status.line === 'open'`, 30_000);
    await home(app);
    await app.until(`__pill.the().status.waiting === 0`);
    await app.run(`(window.__page = 1, true)`);

    await hub.down();
    up = false;
    await app.until(`__pill.the().status.line !== 'open'`, 15_000);
    assert.equal(await app.run(`navigator.onLine`), true, "the browser has a network: only the hub is gone");
    assert.equal(await app.run(`fetch('/healthz').then(() => 'answered', () => 'refused')`), "refused");
    assert.match(await app.run(askChunk), /^failed: /);
    assert.equal(await app.run(BURST), false);
    await app.until(READY, 10_000);
    // Past the longest an ask of the address and letting go of a worker take, so a reload on its way would be seen.
    await settle(5_000);
    assert.ok((await app.run(`location.href`)).startsWith(hub.url), "still the app's own page");
    assert.equal(await app.run(`window.__page`), 1, "no reload");
    assert.equal(await app.run(`sessionStorage.getItem('pill.chunk-reload')`), null);

    // Reload pressed with nothing there: the page and the offer stay.
    await app.run(press);
    await settle(3_000);
    assert.ok((await app.run(`location.href`)).startsWith(hub.url), "Reload never leaves for the browser's error page");
    assert.equal(await app.run(`window.__page`), 1);
    assert.ok(await app.run(READY), "still offered");

    // The hub's own process stopped and started, then its address back.
    await app.restartHub();
    await hub.up();
    up = true;
    await app.until(`__pill.the().status.line === 'open'`, 60_000);
    await app.until(`!${READY}`, 10_000);
    assert.equal(await app.run(`__pill.the().status.updateAvailable`), null, "the same app: nothing to reload into");
    assert.equal(await app.run(`window.__page`), 1, "connected again with no reload");

    const again = async () => {
      await hub.down();
      up = false;
      await app.until(`__pill.the().status.line !== 'open'`, 15_000);
    };
    const back = async () => {
      await hub.up();
      up = true;
      await app.until(`__pill.the().status.line === 'open'`, 60_000);
      await settle();
    };
    // Offered as nothing answers, then words typed and another chunk failing: they keep the offer up past the line.
    await again();
    assert.equal(await app.run(BURST), false);
    await app.until(READY, 10_000);
    await app.run(typedAside);
    assert.equal(await app.run(BURST), false);
    await back();
    assert.ok(await app.run(READY), "words typed while the hub was away: still offered");

    // Offered for the words alone, the line open: it stays, and past a line closed and open again too.
    await app.run(`(document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-card[data-update=ready] button[aria-label=Dismiss]').click(), true)`);
    await app.until(`!${READY}`, 5_000);
    assert.equal(await app.run(BURST), false);
    await app.until(READY, 5_000);
    await settle();
    assert.ok(await app.run(READY), "the line open: still offered");
    await again();
    await back();
    assert.ok(await app.run(READY), "the line open again: still offered");
    assert.equal(await app.run(`window.__page`), 1);
    assert.equal(await app.run(`document.getElementById('typed-here').value`), "half a thought");
  } finally {
    if (up) await hub.down();
    await app.close();
  }
});
