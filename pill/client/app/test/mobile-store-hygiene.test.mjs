// Wave M-Store-2, in the browser with the iOS app stood in (Capacitor's global and a `PillNative` whose vault is a
// test's): the device token moves out of `localStorage["pill.hub"]` into the vault and the line still opens, a reload
// reading it back (B4); a newer app the hub serves is never "Update ready" nor reloaded into by itself (A9); and
// "Disconnect & sign out this device" on General revokes this device, lets go of its push registration and its vault
// token, and lands on the sign-in page with pill.dev's privacy, terms, support and Discord links (A13, A4). On the web,
// General's About lists the same four links.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";

/** The iOS app as the page sees it: the vault and every call kept in this origin's storage, so a reload keeps them. */
const IOS = `(() => {
  const vault = () => JSON.parse(localStorage.getItem("__test.vault") ?? "{}");
  const note = (c) => localStorage.setItem("__test.calls", JSON.stringify([...JSON.parse(localStorage.getItem("__test.calls") ?? "[]"), c]));
  const plugin = {
    vaultGet: async ({ key }) => (note("vaultGet:" + key), { value: vault()[key] ?? null }),
    vaultSet: async ({ key, value }) => (note("vaultSet:" + key), localStorage.setItem("__test.vault", JSON.stringify({ ...vault(), [key]: value })), {}),
    vaultDelete: async ({ key }) => { note("vaultDelete:" + key); const v = vault(); delete v[key]; localStorage.setItem("__test.vault", JSON.stringify(v)); return {}; },
    pushUnregister: async () => (note("pushUnregister"), {}),
    pushPermission: async () => ({ state: "prompt" }),
    biometricsAvailable: async () => ({ kind: "none" }),
    qrScan: async () => ({ text: null }),
    keyboardInset: async () => ({ height: 0 }),
    appUrlOpen: async () => ({ url: null }),
    quickAnswersTake: async () => ({ answers: [] }),
    getPendingShare: async () => ({ share: null }),
    addListener: () => ({ remove() {} }),
  };
  window.Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios", registerPlugin: () => plugin };
})()`;

const open = `!!window.Capacitor && typeof __pill !== 'undefined' && __pill.the().status?.line === 'open'`;
const kept = `JSON.parse(localStorage.getItem('pill.hub') ?? 'null')`;
const vault = `JSON.parse(localStorage.getItem('__test.vault') ?? '{}')`;
const calls = `JSON.parse(localStorage.getItem('__test.calls') ?? '[]')`;
const settle = (ms = 1_500) => new Promise((r) => setTimeout(r, ms));

/** The app as the iOS app: the stand-in put in before every load, and the page loaded again under it. */
async function asIos(app) {
  await app.until(`typeof __pill !== 'undefined' && __pill.the().status?.line === 'open'`, 30_000);
  await app.send("Page.addScriptToEvaluateOnNewDocument", { source: IOS });
  await app.send("Page.reload", { ignoreCache: false });
  await app.until(open, 30_000);
}

test("on the phone the device token moves into the vault, the line still opens, and a reload reads it back", async (t) => {
  const app = await openApp({ width: 390, height: 844, signal: t.signal });
  try {
    const token = await app.run(`${kept}.token`);
    assert.ok(token, "the web keeps its token in pill.hub");
    await asIos(app);
    await app.until(`!('token' in (${kept} ?? { token: 1 }))`, 10_000);
    assert.equal((await app.run(vault))["hub.token"], token, "the vault holds the token");
    const left = await app.run(kept);
    assert.equal(left.token, undefined);
    assert.ok(left.url, "the rest of the config stays");
    // Started again: the token read back from the vault, the line open.
    await app.send("Page.reload", { ignoreCache: false });
    await app.until(open, 30_000);
    assert.ok((await app.run(calls)).includes("vaultGet:hub.token"));
    assert.equal((await app.run(kept)).token, undefined);
    // Wave M2's writers (the upgrade to version 2, the keys a welcome says) write through the one writer: version 2,
    // the hub's key learned, and still no token in `pill.hub`.
    await app.until(`(() => { const c = ${kept}; return c?.v === 2 && /^hpk_/.test(c.keys?.hub ?? ''); })()`, 20_000);
    await settle(1_000);
    assert.equal("token" in (await app.run(kept)), false, "a v2 write put the token back");
  } finally {
    await app.close();
  }
});

/** Another hub's key, put in place of the one kept: the next start hears the hub say a key it does not keep. */
const OTHER_KEY = "hpk_ffffffffffffffffffff";
const KEY_SWAPPED = `(() => { const c = JSON.parse(localStorage.getItem('pill.hub')); c.keys = { ...c.keys, hub: ${JSON.stringify(OTHER_KEY)} }; localStorage.setItem('pill.hub', JSON.stringify(c)); return true; })()`;
const HUB_KEY_SECTION = `[...document.querySelectorAll('.us-page section')].find((s) => s.classList.contains('dcx-key'))`;
const keyButton = (words) => `[...(${HUB_KEY_SECTION})?.querySelectorAll('button') ?? []].find((b) => b.textContent.trim() === ${JSON.stringify(words)})`;
const ROUTE = { id: "custom:wss://example.invalid/", kind: "custom", url: "wss://example.invalid/", on: false, from: "manual" };

test("a sealed phone config: a Connections edit and a trusted key are kept across a reload, never with the token", async (t) => {
  const app = await openApp({ width: 390, height: 844, signal: t.signal });
  try {
    await asIos(app);
    await app.until(`(() => { const c = ${kept}; return !!c && !('token' in c) && c.v === 2 && /^hpk_/.test(c.keys?.hub ?? ''); })()`, 20_000);
    const edit = (change) => app.run(`(() => { const r = __pill.hub.edit(${change}); return 'why' in r ? r.why : 'ok'; })()`);
    // An edit on the sealed config: kept (never "signed out in another tab"), and written without the token.
    assert.equal(await edit(`(c) => ({ ...c, routes: [...c.routes, ${JSON.stringify(ROUTE)}] })`), "ok");
    let c = await app.run(kept);
    assert.ok(c.routes.some((r) => r.id === ROUTE.id) && !("token" in c), JSON.stringify(Object.keys(c)));
    // Started again: the edit is there, and the next one is kept too.
    await app.send("Page.reload", { ignoreCache: false });
    await app.until(open, 30_000);
    assert.ok((await app.run(`__pill.hub.config().routes`)).some((r) => r.id === ROUTE.id), "the edit is gone after a reload");
    assert.equal(await edit(`(c) => ({ ...c, routes: c.routes.filter((r) => r.id !== ${JSON.stringify(ROUTE.id)}) })`), "ok");
    c = await app.run(kept);
    assert.ok(!c.routes.some((r) => r.id === ROUTE.id) && !("token" in c));

    // The hub's key changed (as kept), trusted from Connections: kept without the token, and asked no more after a reload.
    const real = c.keys.hub;
    await app.run(KEY_SWAPPED);
    await app.send("Page.reload", { ignoreCache: false });
    await app.until(`typeof __pill !== 'undefined' && !!__pill.the().status?.hubKeyChanged`, 30_000);
    await app.run(`(location.hash = '#/settings/devices/connections', true)`);
    await app.until(`!!(${keyButton("Trust this hub")})`, 20_000);
    await app.run(`((${keyButton("Trust this hub")}).click(), true)`);
    await app.until(`${kept}?.keys?.hub === ${JSON.stringify(real)}`, 20_000);
    assert.equal("token" in (await app.run(kept)), false, "trusting the key put the token back");
    await app.send("Page.reload", { ignoreCache: false });
    await app.until(open, 30_000);
    await settle(1_500);
    assert.equal(await app.run(`!!__pill.the().status?.hubKeyChanged`), false, "the trusted key was not kept");
    assert.equal((await app.run(kept)).keys.hub, real);
  } finally {
    await app.close();
  }
});

test("Sign in again from Connections' Hub key changed lets go of the vault's token and the push registration", async (t) => {
  const app = await openApp({ width: 390, height: 844, signal: t.signal });
  try {
    await asIos(app);
    await app.until(`(() => { const c = ${kept}; return !!c && !('token' in c) && /^hpk_/.test(c.keys?.hub ?? ''); })()`, 20_000);
    await app.run(KEY_SWAPPED);
    await app.send("Page.reload", { ignoreCache: false });
    await app.until(`typeof __pill !== 'undefined' && !!__pill.the().status?.hubKeyChanged`, 30_000);
    await app.run(`(location.hash = '#/settings/devices/connections', true)`);
    await app.until(`!!(${keyButton("Sign in again")})`, 20_000);
    await app.run(`((${keyButton("Sign in again")}).click(), true)`);
    await app.until(`!!document.querySelector('.gate .gc')`, 20_000);
    const c = await app.run(calls);
    assert.ok(c.includes("pushUnregister") && c.includes("vaultDelete:hub.token"), JSON.stringify(c));
    assert.equal((await app.run(vault))["hub.token"], undefined);
    assert.equal(await app.run(`localStorage.getItem('pill.hub')`), null);
  } finally {
    await app.close();
  }
});

/** The page's own `/healthz`, counted: a probe before a reload by itself. */
const HEALTHZ = `(() => {
  window.__fetch ??= window.fetch;
  window.__probes = 0;
  window.fetch = (u, o) => (String(u).endsWith('/healthz') && window.__probes++, window.__fetch(u, o));
  return true;
})()`;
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
const BACK = `(window.__vis = 'visible', document.dispatchEvent(new Event('visibilitychange')), window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })), true)`;
const READY = `!!document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-card[data-update=ready]')`;
const NEWER = "9.9.9-upgraded";

test("the phone's bundled screens are never reloaded into a newer app, nor offered Update ready", async (t) => {
  const app = await openApp({ width: 390, height: 844, restartable: true, signal: t.signal });
  try {
    await asIos(app);
    await app.run(`(__pill.update.minAway(0), true)`);
    // Put up by hand: nothing.
    await app.run(`__pill.showUpdate("9.9.9")`);
    await settle(800);
    assert.equal(await app.run(READY), false, "Update ready on the phone");
    await app.run(`__pill.showUpdate(null)`);

    await app.run(HEALTHZ);
    await app.run(`(window.__page = 1, true)`);
    await app.run(AWAY);
    await app.restartHub(NEWER);
    await app.until(`__pill.the().status.updateAvailable === ${JSON.stringify(NEWER)} && __pill.the().status.line === 'open'`, 30_000);
    await app.run(BACK);
    await settle(3_000);
    assert.equal(await app.run(`window.__page`), 1, "reloaded into the same bundle");
    assert.equal(await app.run(`window.__probes`), 0, "asked capacitor://localhost/healthz");
    assert.equal(await app.run(READY), false, "Update ready on the phone");
    assert.equal(await app.run(`sessionStorage.getItem('pill.update-reload')`), null);
  } finally {
    await app.close();
  }
});

test("Disconnect & sign out this device: revoked, push and vault let go of, and the sign-in page with pill.dev's links", async (t) => {
  const app = await openApp({ width: 390, height: 844, signal: t.signal });
  try {
    await asIos(app);
    await app.until(`!!${vault}['hub.token']`, 10_000);
    await app.run(`(location.hash = '#/settings/general', true)`);
    await app.until(`!!document.querySelector('[data-sign-out-here] button')`, 20_000);
    // About: the four links, each out of the app.
    const about = await app.run(`[...document.querySelectorAll('section[data-sec-name=About] a.us-row')].map((a) => [a.querySelector('.us-row-n')?.textContent.trim(), a.getAttribute('href'), a.getAttribute('target')])`);
    assert.deepEqual(about, [
      ["Privacy Policy", "https://pill.dev/privacy/", "_blank"],
      ["Terms of Service", "https://pill.dev/terms/", "_blank"],
      ["Support", "https://pill.dev/support/", "_blank"],
      ["Discord", "https://pill.dev/discord", "_blank"],
    ]);
    // This hub's copy is on the device, and a draft: both go with the sign-out.
    assert.ok(await app.run(`indexedDB.databases().then((d) => d.some((x) => x.name.startsWith('pill-sync:')))`), "no copy to delete");
    await app.run(`(localStorage.setItem('pill:draft:m-store-2', 'a draft the sign-out takes'), true)`);
    // What the page sends the hub, kept where the reload cannot lose it.
    await app.run(`(() => { const p = __pill.the(); const send = p.send.bind(p); p.send = (n, a, o) => { localStorage.setItem('__test.sent', JSON.stringify([...JSON.parse(localStorage.getItem('__test.sent') ?? '[]'), [n, a]])); return send(n, a, o); }; return true; })()`);
    const device = await app.run(`__pill.the().status.device`);
    assert.equal(await app.run(`document.querySelector('[data-sign-out-here] button').textContent.trim()`), "Disconnect & sign out this device");
    await app.run(`(document.querySelector('[data-sign-out-here] button').click(), true)`);
    await app.until(`!!document.querySelector('.u-confirm')`, 5_000);
    await app.run(`([...document.querySelectorAll('.u-confirm button')].find((b) => b.textContent.trim() === 'Sign out').click(), true)`);
    await app.until(`!!document.querySelector('.gate .gc')`, 20_000);
    assert.deepEqual(await app.run(`JSON.parse(localStorage.getItem('__test.sent') ?? '[]').filter(([n]) => n === 'device.revoke')`), [["device.revoke", { device }]]);
    assert.equal(await app.run(`localStorage.getItem('pill.hub')`), null);
    assert.equal((await app.run(vault))["hub.token"], undefined);
    const c = await app.run(calls);
    assert.ok(c.includes("pushUnregister") && c.includes("vaultDelete:hub.token"), JSON.stringify(c));
    // The copy and its outbox are gone (deleted at once, or at this start before any engine opened it), and the draft.
    await app.until(`indexedDB.databases().then((d) => !d.some((x) => x.name.startsWith('pill-sync:')))`, 10_000);
    assert.equal(await app.run(`localStorage.getItem('pill.wipe')`), null, "the copy is still marked to delete");
    assert.equal(await app.run(`localStorage.getItem('pill:draft:m-store-2')`), null, "the draft outlived the sign-out");
    // The hub applied the revoke: the same device, asked again from a page of its own, is refused as signed out.
    const other = await app.page(`http://127.0.0.1:${app.port}/`, { script: "globalThis.__PILL_TEST__ = true;" });
    try {
      await other.until(`typeof __pill !== 'undefined' && !!__pill.the().status?.signedOut`, 30_000);
    } finally {
      await other.close();
    }
    // The sign-in page: Scan QR code, and pill.dev's four links at its foot.
    assert.ok(await app.run(`[...document.querySelectorAll('.gate button')].some((b) => b.textContent.trim() === 'Scan QR code')`));
    assert.deepEqual(await app.run(`[...document.querySelectorAll('.gate .gft a')].map((a) => [a.textContent.trim(), a.getAttribute('href'), a.getAttribute('rel')])`), [
      ["Privacy", "https://pill.dev/privacy/", "noopener noreferrer"],
      ["Terms", "https://pill.dev/terms/", "noopener noreferrer"],
      ["Support", "https://pill.dev/support/", "noopener noreferrer"],
      ["Discord", "https://pill.dev/discord", "noopener noreferrer"],
    ]);
    // Each a full touch target on a phone, inside the screen.
    const boxes = await app.run(`[...document.querySelectorAll('.gate .gft a')].map((a) => { const r = a.getBoundingClientRect(); return [r.height, r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight + 0.5]; })`);
    for (const [h, inside] of boxes) assert.ok(h >= 32 && inside, JSON.stringify(boxes));
    // A phone held sideways (844x390): the foot sits under Continue, never over it.
    await app.send("Emulation.setDeviceMetricsOverride", { width: 844, height: 390, deviceScaleFactor: 2, mobile: false });
    await settle(500);
    const gap = await app.run(`(() => { const b = [...document.querySelectorAll('.gate .gc button')].at(-1).getBoundingClientRect(); const f = document.querySelector('.gate .gft').getBoundingClientRect(); return f.top - b.bottom; })()`);
    assert.ok(gap >= 0, `the foot overlaps Continue by ${-gap}px at 844x390`);
  } finally {
    await app.close();
  }
});

test("this device's own page under Settings, Devices offers signing it out", async (t) => {
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  try {
    await asIos(app);
    const device = await app.run(`__pill.the().status.device`);
    await app.run(`(location.hash = '#/settings/devices/${device}', true)`);
    await app.until(`!!document.querySelector('[data-sign-out-here] button')`, 20_000);
    assert.equal(await app.run(`document.querySelector('[data-sign-out-here] button').textContent.trim()`), "Disconnect & sign out this device");
  } finally {
    await app.close();
  }
});
