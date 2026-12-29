// The app's language joined to the member's hub (src/i18n/hub.ts) over a status and a row made up here: it follows the
// member's own choice while they are signed in, and a sign-out made elsewhere takes it away for good, though the status
// that says so still has the hub's features on it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import "./appearance-lib.mjs";

const kept = new Map();
const attrs = new Map([["lang", "en"]]);
const root = { dataset: {}, getAttribute: (k) => attrs.get(k) ?? null, setAttribute: (k, v) => void attrs.set(k, v), removeAttribute: (k) => void attrs.delete(k), toggleAttribute() {}, style: { getPropertyValue: () => "", setProperty() {}, removeProperty() {} } };
Object.defineProperty(globalThis, "navigator", { value: { languages: ["zh-CN"] }, configurable: true });
Object.assign(globalThis, {
  document: { documentElement: root, activeElement: null, body: { offsetHeight: 0 } },
  localStorage: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, String(v)), removeItem: (k) => void kept.delete(k) },
  requestAnimationFrame: (f) => setTimeout(f, 0),
  window: { addEventListener() {} },
});
const js = (code) => ({ url: `data:text/javascript,${encodeURIComponent(code)}`, format: "module", shortCircuit: true });
/** What hub.ts reads, of the hub that start is on (`__hubs`, by the start's name). */
const rest = (id) => ({
  "../design/cjk.css": "",
  "@pill/sync": "export const resolveMemberUiPrefs = (m) => ({ locale: m.locale });",
  "../features": `const hub = __hubs["${id}"]; export const hasFeature = (id) => !!hub.status()?.features?.includes("feat:" + id);`,
  "../shell/hubSwitch": "export const onHubSwitch = () => {};",
  "../sync": `const hub = __hubs["${id}"]; export const status = () => hub.status(); export const useRow = (_, id) => () => (id() ? hub.row() : null); export const the = () => ({ setMemberUiPrefs: (p) => (hub.sent.push(p), { answer: Promise.resolve({ ok: true }) }) });`,
});
registerHooks({
  resolve: (name, at, next) => {
    const id = /\/src\/i18n\/hub\.ts\?start=(\w+)$/.exec(at.parentURL ?? "")?.[1];
    if (!id) return next(name, at);
    if (name === "./store") return next(`./store.ts?start=${id}`, at);
    const stub = rest(id)[name];
    return stub === undefined ? next(name, at) : js(stub);
  },
});
const { createSignal, flush } = await import(import.meta.resolve("solid-js").replace(/server(\.dev)?\.js$/, "solid.js"));
globalThis.__hubs = {};
/** A page loaded with what the device kept: the app's own modules anew, on a status and a row of their own. */
async function start(id, device = {}) {
  kept.clear();
  for (const [k, v] of Object.entries(device)) kept.set(k, v);
  attrs.set("lang", "en");
  const [status, setStatus] = createSignal(null, { ownedWrite: true });
  const [row, setRow] = createSignal(null, { ownedWrite: true });
  const sent = [];
  __hubs[id] = { status, row, sent };
  const at = (file) => import(`${new URL(`../src/i18n/${file}`, import.meta.url).href}?start=${id}`);
  const S = await at("store.ts");
  const { joinLocale } = await at("hub.ts");
  const said = () => [S.localePref(), S.activeLocale(), attrs.get("lang"), Object.fromEntries([...kept].sort())];
  return { S, joinLocale, setStatus, setRow, sent, said };
}
const settle = async () => {
  for (let i = 0; i < 6; i++) {
    flush();
    await new Promise((r) => setTimeout(r, 2));
  }
};
const ENABLED = "pill.locale.enabled";
const SYNCED = "pill.locale.synced";
/** The hub's welcome: its features are said, its rows are still on their way. */
const WELCOME = { features: ["feat:i18n_chinese"], member: "mem_1", first: false };
/** The catch-up's first part is in: the member's row is the hub's own. */
const ON = { ...WELCOME, first: true };
const IN_TAIWAN = ["zh-TW", "zh-TW", "zh-Hant", { [ENABLED]: "1", [SYNCED]: "zh-TW" }];
const GONE = ["auto", "en", "en", {}];

test("signed out from elsewhere, the language stays gone however often the hub's status is said again", async () => {
  const { joinLocale, setStatus, setRow, said } = await start("out");
  joinLocale();
  setStatus({ ...ON });
  setRow({ locale: "zh-TW" });
  await settle();
  assert.deepEqual(said(), IN_TAIWAN);
  setStatus({ ...ON, signedOut: true });
  await settle();
  assert.deepEqual(said(), GONE);
  // The line's own news goes on, each with the features the hub last said, on a device in Chinese.
  for (const more of [{ at: 1 }, { at: 2, caughtUp: true }, { at: 3, member: null }]) {
    setStatus({ ...ON, signedOut: true, ...more });
    await settle();
    assert.deepEqual(said(), GONE, JSON.stringify(more));
  }
  // The next member's own, once they are in.
  setRow({ locale: null });
  setStatus({ ...ON, member: "mem_2" });
  await settle();
  assert.deepEqual(said(), ["auto", "zh-CN", "zh-Hans", { [ENABLED]: "1" }]);
});

/** A page loaded again in Traditional Chinese, the device's copy of the member's row still the one before (`stale`). */
async function reloaded(id, stale) {
  const page = await start(id, { [ENABLED]: "1", [SYNCED]: "zh-TW" });
  page.S.startLocale();
  page.setRow({ locale: stale });
  page.joinLocale();
  flush();
  await page.S.localeSettled();
  flush();
  assert.deepEqual(page.said(), IN_TAIWAN, "the app is first drawn in the language kept");
  return page;
}

for (const [name, stale] of [["System", null], ["English", "en"], ["Simplified Chinese", "zh-CN"]]) {
  test(`a reload with an older row on the device (${name}) stays in the language kept until the hub's own row is in`, async () => {
    const { S, setStatus, setRow, sent, said } = await reloaded(`stale_${stale === null ? "system" : stale.slice(-2)}`, stale);
    setStatus({ ...WELCOME });
    flush();
    // Settled by the words, which are in: never by the longest wait.
    const at = performance.now();
    await S.localeSettled();
    assert.ok(performance.now() - at < 1000, "a start does not wait for the catch-up");
    await settle();
    assert.deepEqual(said(), IN_TAIWAN, "the welcome alone");
    setStatus({ ...WELCOME, at: 1 });
    setRow({ locale: stale });
    await settle();
    assert.deepEqual(said(), IN_TAIWAN, "nor the older row said again");
    setRow({ locale: "zh-TW" });
    setStatus({ ...ON });
    await settle();
    assert.deepEqual(said(), IN_TAIWAN, "the hub's own row");
    assert.deepEqual(sent, [], "and nothing was sent for it");
  });
}

test("with no line the language kept stays, whatever the device's row says", async () => {
  const { setStatus, said } = await reloaded("offline", null);
  setStatus({ line: "offline", member: "mem_1", first: false });
  await settle();
  assert.deepEqual(said(), IN_TAIWAN);
});

test("what another device chose meanwhile is taken up as the hub's own row is in: a language, or System", async () => {
  const other = await reloaded("other", "zh-TW");
  other.setStatus({ ...WELCOME });
  other.setRow({ locale: "en" });
  await settle();
  assert.deepEqual(other.said(), IN_TAIWAN, "not before");
  other.setStatus({ ...ON });
  await settle();
  assert.deepEqual(other.said(), ["en", "en", "en", { [ENABLED]: "1", [SYNCED]: "en" }]);

  const system = await reloaded("system", "zh-TW");
  system.setStatus({ ...WELCOME });
  system.setRow({ locale: null });
  await settle();
  assert.deepEqual(system.said(), IN_TAIWAN, "not before");
  system.setStatus({ ...ON });
  await settle();
  assert.deepEqual(system.said(), ["auto", "zh-CN", "zh-Hans", { [ENABLED]: "1" }]);
});

test("a line that drops and opens again keeps the language, then follows the hub's row again", async () => {
  const { setStatus, setRow, said } = await reloaded("again", "zh-TW");
  setStatus({ ...ON });
  await settle();
  setStatus({ ...WELCOME });
  await settle();
  assert.deepEqual(said(), IN_TAIWAN);
  setRow({ locale: "zh-CN" });
  setStatus({ ...ON });
  await settle();
  assert.deepEqual(said(), ["zh-CN", "zh-CN", "zh-Hans", { [ENABLED]: "1", [SYNCED]: "zh-CN" }]);
});

test("a language chosen before the hub's own row is in is sent, and holds", async () => {
  const { S, setStatus, setRow, sent, said } = await reloaded("early", "zh-TW");
  setStatus({ ...WELCOME });
  await settle();
  assert.equal(await S.setLocalePref("zh-CN"), true);
  await settle();
  const chosen = ["zh-CN", "zh-CN", "zh-Hans", { [ENABLED]: "1", [SYNCED]: "zh-CN" }];
  assert.deepEqual(sent, [{ locale: "zh-CN" }]);
  assert.deepEqual(said(), chosen, "though the row on the device still says the one before");
  setRow({ locale: "zh-CN" });
  setStatus({ ...ON });
  await settle();
  assert.deepEqual(said(), chosen);
});

test("a hub that does not offer it is English at its welcome, before any row is in", async () => {
  const { setStatus, said } = await reloaded("older", "zh-TW");
  setStatus({ ...WELCOME, features: [] });
  await settle();
  assert.deepEqual([said()[1], said()[2], kept.has(ENABLED)], ["en", "en", false]);
});

test("a sign-out made elsewhere takes the language away, before the hub's own row is in and after", async () => {
  for (const [id, at] of [["out_before", WELCOME], ["out_after", ON]]) {
    const { setStatus, said } = await reloaded(id, "zh-TW");
    setStatus({ ...at });
    await settle();
    assert.deepEqual(said(), IN_TAIWAN, id);
    setStatus({ ...at, signedOut: true });
    await settle();
    assert.deepEqual(said(), GONE, id);
  }
});
