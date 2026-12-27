// The signed UI update in the running app, on a stand-in for the iOS app's plugin (`window.Capacitor`): the screens say
// they started (the sign-in page too, where no frame is drawn) once they are drawn and never before, however slow the
// sync engine is to open; one already staged is offered each time the app is opened (started, or back from the
// background), and Later puts it off until then; no version and no notes are named; a refused swap can be tried again;
// neither a field being typed in nor what a reload would lose is ever interrupted. Reset asks before it loses anything,
// and is never refused. And in a browser, nothing of it.
//
//   CHROME=… node --test test/mobile-ota-browser.test.mjs      (needs dist/ and the release pill-hub)

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";

/** The app's plugin, as the page meets it: its vault kept across loads, every update call noted with what What's new was told. */
const SHELL = (over = {}) => `(() => {
  const KEY = "ota-test-vault";
  const vault = () => JSON.parse(localStorage.getItem(KEY) ?? "{}");
  const keep = (v) => localStorage.setItem(KEY, JSON.stringify(v));
  const base = { enabled: true, channel: "redpill", nativeVersion: "1.0.2", bundledVersion: "1.0.2-redpill.1", activeVersion: "1.0.2-redpill.2", usingOta: true, checking: false, staged: null, lastCheckedAt: 1, lastError: null, rolledBackFrom: null };
  const w = (window.__ota = { calls: [], state: { ...base, ...${JSON.stringify(over)} }, applied: false, listeners: [], front: [] });
  w.emit = (more) => { w.state = { ...w.state, ...more }; for (const fn of w.listeners) fn(w.state); };
  // The app back in front: put away and brought back (true), or something lay over it a moment (false).
  w.resume = (fromBackground) => { for (const fn of w.front) fn({ fromBackground }); };
  const said = (name, answer) => async () => { w.calls.push([name, sessionStorage.getItem("pill:updated-from"), performance.now()]); if (name === "confirm") sessionStorage.setItem("test-starts-said", "yes"); return answer(); };
  const own = {
    addListener: (event, fn) => { if (event === "otaStateChanged") w.listeners.push(fn); if (event === "resume") w.front.push(fn); return Promise.resolve({ remove() {} }); },
    vaultGet: async ({ key }) => ({ value: vault()[key] ?? null }),
    vaultSet: async ({ key, value }) => (keep({ ...vault(), [key]: value }), {}),
    vaultDelete: async ({ key }) => { const v = vault(); delete v[key]; keep(v); return {}; },
    otaGetState: said("get", () => w.state),
    otaCheckNow: said("check", () => w.state),
    otaConfirmBoot: said("confirm", () => ({ confirmed: true })),
    otaApplyStaged: said("apply", () => ({ applied: w.applied })),
    otaRollbackToBundled: said("rollback", () => ({ rolledBack: true })),
  };
  const plugin = new Proxy(own, { get: (t, k) => t[k] ?? (k === "then" ? undefined : async () => { throw Object.assign(new Error("not implemented"), { code: "UNIMPLEMENTED" }); }) });
  window.Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios", registerPlugin: () => plugin };
})();`;
const STAGED = { version: "1.0.2-redpill.3", commit: "abc", manifestSeq: 7, headline: "Faster everywhere", notes: "## Faster everywhere\n\n- **Inbox opens at once**", publishedAt: 5 };
const UP = `!!document.querySelector('.u-sheet.mota .mota-go')`;
const READY = `typeof __pill !== 'undefined' && !!document.querySelector('.col')`;
const press = (sel) => `(document.querySelector(${JSON.stringify(sel)}).click(), true)`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const calls = (name) => `window.__ota.calls.filter(([n]) => n === ${JSON.stringify(name)})`;

let app;
const stop = new AbortController();
let script = null;
/** The page loaded again as the iOS app's, its plugin saying `over`. `also`: run before the app; `until`: when it is up. */
async function open(over, { also = "", until = READY } = {}) {
  if (script) await app.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: script });
  ({ identifier: script } = await app.send("Page.addScriptToEvaluateOnNewDocument", { source: `${SHELL(over)}\n${also}` }));
  await app.send("Page.reload");
  await app.until(`!!window.__ota && ${until}`, 30_000);
}
/** Something on the page a reload would lose, held as `kind` and let go (`unsaved.ts`). */
const LOSING = (kind) => `(window.__let?.(), window.__let = __pill.update.hold(() => ${JSON.stringify(kind)}), true)`;
const KEPT = `(window.__let?.(), window.__let = null, true)`;

before(async () => {
  app = await openApp({ width: 390, height: 844, quiet: true, signal: stop.signal });
});
after(async () => {
  stop.abort();
  await app?.close();
});

test("in a browser: no window and no section, whatever the release", async () => {
  await app.run(`(location.hash = '#/settings/updates', true)`);
  await app.until(`!!document.querySelector('.us-page section[data-sec-name="Version"]')`, 15_000);
  assert.equal(await app.run(`!!document.querySelector('[data-mobile-ota], .mota')`), false);
  await app.run(`(location.hash = '#/', true)`);
});

/** A version, a change or a chip of ours: none of it is ever said of this update. */
const OURS = /\d+\.\d+|redpill|faster|inbox opens|signed|\bOTA\b|bundled|\bUI\b/i;

test("staged as the app opens: offered at once, in three words and no version; Later puts it away, and the next start offers it again", async () => {
  await open({ staged: STAGED });
  await app.until(UP, 5_000);
  assert.equal((await app.run(calls("confirm"))).length, 1, "the screens said once that they started");
  const text = await app.run(`document.querySelector('.u-sheet.mota').innerText`);
  assert.deepEqual(text.split("\n").map((l) => l.trim()).filter(Boolean).sort(), ["Later", "Update available", "Update now"]);
  assert.equal(await app.run(`document.activeElement?.classList.contains('mota-no')`), true, "the focus starts on Later");
  await app.run(press(".mota-no"));
  await app.until(`!(${UP})`);
  await app.run(`(window.__ota.emit({ checking: true }), window.__ota.emit({ checking: false }), true)`);
  await wait(1_500);
  assert.equal(await app.run(UP), false, "away while the app stays open");
  assert.equal(await app.run(`Object.keys(localStorage).concat(Object.keys(sessionStorage)).some((k) => /ota/i.test(k) && k !== 'ota-test-vault')`), false, "nothing kept");
  await open({ staged: STAGED });
  await app.until(UP, 5_000);
});

test("Later, then the app put away and brought back: offered again, every time, unless something holds it", async () => {
  await open({ staged: STAGED });
  await app.until(UP, 5_000);
  for (let i = 0; i < 2; i++) {
    await app.run(press(".mota-no"));
    await app.until(`!(${UP})`);
    await app.run(`(window.__ota.resume(false), true)`);
    await wait(1_500);
    assert.equal(await app.run(UP), false, "Control Center over it a moment: the app was never put away");
    await app.run(`(window.__ota.resume(true), true)`);
    await app.until(UP, 5_000);
  }
  // Escape is Later too.
  await app.run(`(document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })), true)`);
  await app.until(`!(${UP})`, 5_000);
  // Brought back mid-upload: after it, never over it.
  await app.run(LOSING("sending"));
  await app.run(`(window.__ota.resume(true), true)`);
  await wait(2_200);
  assert.equal(await app.run(UP), false, "a message is still going out");
  await app.run(KEPT);
  await app.until(UP, 5_000);
});

test("Update now: refused, it says so and can be tried again; What's new is told nothing of it", async () => {
  await open({ staged: STAGED });
  await app.until(UP, 5_000);
  await app.run(`(__pill.whatsNew.running('1.0.2-redpill.2'), true)`);
  await app.run(press(".mota-go"));
  await app.until(`!!document.querySelector('.mota [role=alert]')`, 5_000);
  assert.equal(await app.run(`document.querySelector('.mota [role=alert]').innerText.trim()`), "Couldn't update");
  assert.equal(await app.run(`document.querySelector('.mota-go').innerText.trim()`), "Try again");
  await app.run(`(window.__ota.applied = true)`);
  await app.run(press(".mota-go"));
  await app.until(`document.querySelector('.mota-go')?.getAttribute('aria-busy') === 'true'`);
  const asked = await app.run(calls("apply"));
  assert.equal(asked.length, 2);
  assert.deepEqual(asked.map(([, stamp]) => stamp), [null, null], "the hub's own update says what changed, never this one");
});

test("landing while the member types: it waits until they stop", async () => {
  await open({});
  await wait(300);
  assert.equal(await app.run(UP), false, "nothing staged, nothing shown");
  await app.run(`(() => { const i = document.createElement('input'); i.id = 'ota-typing'; document.body.append(i); i.focus(); return true; })()`);
  await app.run(`(window.__ota.emit({ checking: true }), true)`);
  await app.run(`(window.__ota.emit({ checking: false, staged: ${JSON.stringify(STAGED)} }), true)`);
  await wait(2_200);
  assert.equal(await app.run(UP), false, "not over the words");
  await app.run(`(document.getElementById('ota-typing').remove(), true)`);
  await app.until(UP, 5_000);
});

test("landing while something is still going out: it waits; and Update pressed meanwhile is held, and says so", async () => {
  await open({});
  await app.run(LOSING("sending"));
  await app.run(`(window.__ota.emit({ staged: ${JSON.stringify(STAGED)} }), true)`);
  await wait(2_200);
  assert.equal(await app.run(UP), false, "not over an upload or an edit not saved");
  await app.run(KEPT);
  await app.until(UP, 5_000);
  await app.run(LOSING("sending"));
  await app.run(press(".mota-go"));
  await app.until(`document.querySelector('.mota [role=alert]')?.innerText.trim() === 'Still sending'`, 5_000);
  // It failed meanwhile, or an edit is what is held: said as what it is, never as still sending.
  await app.run(LOSING("unsent"));
  await app.until(`document.querySelector('.mota [role=alert]')?.innerText.trim() === 'Message not sent'`, 5_000);
  await app.run(LOSING("edit"));
  await app.until(`document.querySelector('.mota [role=alert]')?.innerText.trim() === 'Unsaved changes'`, 5_000);
  assert.equal(await app.run(`document.querySelector('.mota-go').getAttribute('aria-disabled')`), "true");
  assert.equal((await app.run(calls("apply"))).length, 0, "the page is not loaded over it");
  await app.run(KEPT);
  await app.until(`!document.querySelector('.mota [role=alert]')`, 5_000);
  await app.run(`(window.__ota.applied = true)`);
  await app.run(press(".mota-go"));
  await app.until(`${calls("apply")}.length === 1`, 5_000);
});

test("Settings → Updates: how it stands and the three actions, and no version", async () => {
  await open({ staged: STAGED });
  await app.until(UP, 5_000);
  await app.run(press(".mota-no"));
  await app.run(`(location.hash = '#/settings/updates', true)`);
  await app.until(`!!document.querySelector('[data-mobile-ota=updated]')`, 15_000);
  const text = await app.run(`document.querySelector('[data-mobile-ota]').innerText`);
  for (const word of ["Status", "Update available", "Release track", "Redpill", "Built-in version", "Reset", "Update now", "Check now"]) assert.ok(text.includes(word), `${word}: ${text}`);
  assert.doesNotMatch(text.replace("Redpill", ""), OURS, "no version, no notes and none of our own words for it");
  const order = await app.run(`[...document.querySelectorAll('.us-page [data-sec-name]')].map((s) => s.dataset.secName)`);
  assert.ok(order.includes("Mobile app") && (!order.includes("Advanced") || order.at(-1) === "Advanced"), `Advanced stays last: ${order}`);

  // A look under way, as one is after every launch, holds up another look alone.
  await app.run(`(window.__ota.emit({ checking: true }), true)`);
  await app.until(`document.querySelector('[data-ota=check]').getAttribute('aria-disabled') === 'true'`);
  assert.deepEqual(await app.run(`['update', 'reset'].map((a) => document.querySelector('[data-ota=' + a + ']').hasAttribute('aria-disabled'))`), [false, false]);
  await app.run(`(window.__ota.emit({ checking: false }), true)`);
  await app.until(`!document.querySelector('[data-ota=check]').hasAttribute('aria-disabled')`);
  // On Stable the track goes without saying; taken back, it says so and no more.
  await app.run(`(window.__ota.emit({ channel: 'stable', staged: null, rolledBackFrom: '1.0.2' }), true)`);
  await app.until(`document.querySelector('[data-mobile-ota] [role=status]').innerText.trim() === 'Rolled back'`, 5_000);
  assert.equal(await app.run(`document.querySelector('[data-mobile-ota]').innerText.includes('Release track')`), false);
  await app.run(`(window.__ota.emit({ channel: 'redpill', staged: ${JSON.stringify(STAGED)}, rolledBackFrom: null }), true)`);
  await app.until(`!!document.querySelector('[data-ota=update]')`, 5_000);
  await app.run(press("[data-ota=check]"));
  await app.until(`${calls("check")}.length === 1`);

  // Update waits for what would be lost, and says so.
  await app.run(LOSING("sending"));
  await app.run(press("[data-ota=update]"));
  await app.until(`document.querySelector('[data-mobile-ota] .mota-wait')?.innerText.trim() === 'Still sending'`, 5_000);
  assert.equal((await app.run(calls("apply"))).length, 0);
  // Reset pressed after it: its row alone says what would be lost, never both.
  await app.run(press("[data-ota=reset]"));
  await app.until(`!!document.querySelector('[data-ota=reset-anyway]') && !document.querySelector('[data-mobile-ota] .mota-wait')`, 5_000);
  await wait(1_300);
  assert.equal(await app.run(`document.querySelectorAll('[data-mobile-ota] [role=alert]').length`), 1);
  // And the other way round.
  await app.run(press("[data-ota=update]"));
  await app.until(`!document.querySelector('[data-ota=reset-anyway]') && !!document.querySelector('[data-mobile-ota] .mota-wait')`, 5_000);
  await app.run(KEPT);
  await app.until(`!document.querySelector('[data-mobile-ota] .mota-wait')`, 5_000);
});

test("Reset: at once with nothing to lose; else its row says what, and Cancel or Reset anyway answers it", async () => {
  await open({});
  await app.run(`(location.hash = '#/settings/updates', true)`);
  await app.until(`!!document.querySelector('[data-ota=reset]')`, 15_000);
  const ROW = `document.querySelector('[data-ota=reset-anyway]')?.closest('li')`;
  const LINE = `${ROW}?.querySelector('[role=alert]')?.innerText.trim()`;
  const at = `document.activeElement?.dataset.ota ?? null`;

  await app.run(LOSING("unsent"));
  await app.run(press("[data-ota=reset]"));
  await app.until(`${LINE} === 'Unsent messages will be lost'`, 5_000);
  assert.equal((await app.run(calls("rollback"))).length, 0, "asked first");
  await app.until(`${at} === 'reset-cancel'`, 3_000);
  assert.deepEqual(await app.run(`[...${ROW}.querySelectorAll('button')].map((b) => b.innerText.trim())`), ["Cancel", "Reset anyway"]);
  await app.run(press("[data-ota=reset-cancel]"));
  await app.until(`!!document.querySelector('[data-ota=reset]') && !${ROW}`, 3_000);
  await app.until(`${at} === 'reset'`, 3_000);
  assert.equal((await app.run(calls("rollback"))).length, 0, "Cancel loses nothing");

  // What it would lose is gone while it asks: nothing to ask any more.
  await app.run(press("[data-ota=reset]"));
  await app.until(`!!${ROW}`, 3_000);
  await app.run(LOSING("edit"));
  await app.until(`${LINE} === 'Unsaved changes will be lost'`, 5_000);
  await app.run(KEPT);
  await app.until(`!!document.querySelector('[data-ota=reset]') && !${ROW}`, 5_000);

  await app.run(LOSING("sending"));
  await app.run(press("[data-ota=reset]"));
  await app.until(`${LINE} === "What's still sending will be lost"`, 5_000);
  await app.run(press("[data-ota=reset-anyway]"));
  await app.until(`${calls("rollback")}.length === 1`, 5_000);

  await open({});
  await app.run(`(location.hash = '#/settings/updates', true)`);
  await app.until(`!!document.querySelector('[data-ota=reset]')`, 15_000);
  await app.run(press("[data-ota=reset]"));
  await app.until(`${calls("rollback")}.length === 1`, 5_000);
});

test("beside an update the hub offers, the page still has one main action: the hub's", async () => {
  await open({ staged: STAGED });
  await app.until(UP, 5_000);
  await app.run(press(".mota-no"));
  const MAIN = `[...document.querySelectorAll('.us-page .u-btn.pri')].filter((b) => b.getClientRects().length).map((b) => b.closest('[data-mobile-ota]') ? 'app' : 'hub')`;
  await app.run(`(location.hash = '#/settings/updates', true)`);
  await app.until(`!!document.querySelector('[data-ota=update]')`, 15_000);
  assert.deepEqual(await app.run(MAIN), ["app"], "alone, it is the main one");
  try {
    await app.run(`__pill.fleet.fixture({ state: "available", nodes: 3 }).then(() => true)`);
    await app.until(`!!document.querySelector('.us-page .upv .us-sec-a')`, 10_000);
    await app.until(`JSON.stringify(${MAIN}) === '["hub"]'`, 5_000);
  } finally {
    await app.run(`__pill.fleet.clear().then(() => true)`);
  }
});

test("Settings' search finds the section and its Reset", async () => {
  await open({});
  await app.run(`(location.hash = '#/settings', true)`);
  const FIELD = `document.querySelector(':is(.us-side, .us-root) input[aria-label="Search settings"]')`;
  await app.until(`!!${FIELD}`, 15_000);
  const find = (q) => `(() => { const i = ${FIELD}; i.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(q)}); i.dispatchEvent(new InputEvent('input', { bubbles: true })); return true; })()`;
  const FOUND = `[...document.querySelectorAll('.us-find button, .us-find .us-row')].map((b) => b.innerText.trim())`;
  await app.run(find("reset"));
  await app.until(`${FOUND}.some((t) => t.includes('Built-in version'))`, 5_000);
  await app.run(find("mobile app"));
  await app.until(`${FOUND}.some((t) => t.startsWith('Mobile app'))`, 5_000);
  await app.run(`([...document.querySelectorAll('.us-find button')].find((b) => b.innerText.trim().startsWith('Mobile app')).click(), true)`);
  await app.until(`location.hash.startsWith('#/settings/updates') && !!document.querySelector('[data-mobile-ota]')`, 15_000);
});

/** The page's engine, its first words to it held until `ms` after the page began to load: a slow phone's. */
const SLOW = (ms) => `(() => {
  const Real = window.Worker, held = [];
  let up = false;
  window.Worker = class extends Real { postMessage(...a) { up ? super.postMessage(...a) : held.push(() => super.postMessage(...a)); } };
  setTimeout(() => { up = true; for (const go of held.splice(0)) go(); }, Math.max(0, ${ms} - performance.now()));
})();`;

test("a sync engine that opens after 8 seconds: said once the screens are drawn, and not before", async () => {
  await open({}, { also: SLOW(8_000), until: "true" });
  await app.until(`performance.now() > 6_500`, 10_000);
  assert.equal(await app.run(`!!document.querySelector('.col')`), false, "nothing drawn yet");
  assert.equal((await app.run(calls("confirm"))).length, 0, "so nothing said");
  await app.until(`${READY} && ${calls("confirm")}.length > 0`, 12_000);
  const said = await app.run(calls("confirm"));
  assert.equal(said.length, 1);
  assert.ok(said[0][2] >= 8_000, `drawn, then said: ${said[0][2]}`);
});

test("a sync engine that never answers: never said, through the page's own second try, so the app takes the update back", async () => {
  await app.run(`(sessionStorage.clear(), true)`);
  await open({ staged: STAGED }, { also: "window.Worker = class { addEventListener() {} removeEventListener() {} postMessage() {} terminate() {} };", until: "true" });
  await app.until(`!!document.querySelector('.boot.failed')`, 40_000);
  // Kept over the page's reload: neither try said it.
  assert.equal(await app.run(`sessionStorage.getItem('test-starts-said')`), null);
  assert.equal((await app.run(calls("confirm"))).length, 0);
});

test("an app that cannot start at all never says it did", async () => {
  await app.run(`(sessionStorage.clear(), true)`);
  await open({ staged: STAGED }, { also: "window.Worker = class { constructor() { throw new Error('no worker'); } };", until: "!!document.querySelector('.boot.failed')" });
  await wait(2_000);
  assert.equal(await app.run(`sessionStorage.getItem('test-starts-said')`), null);
});

test("not paired yet: the sign-in page says that the screens started, so a good update is not taken back", async () => {
  const page = await app.page(`http://127.0.0.1:${app.port}/`, { width: 390, height: 844, script: SHELL({ staged: STAGED }) });
  try {
    await page.until(`${calls("confirm")}.length === 1`, 15_000);
    assert.equal(await page.run(`!!document.querySelector('.col')`), false, "no frame is drawn");
  } finally {
    await page.close();
  }
});
