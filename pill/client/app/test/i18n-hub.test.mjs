// The app's language joined to the member's hub (src/i18n/hub.ts) over a status and a row made up here: it follows the
// member's own choice while they are signed in, and a sign-out made elsewhere takes it away for good, though the status
// that says so still has the hub's features on it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { load } from "./appearance-lib.mjs";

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
const REST = {
  "../design/cjk.css": "",
  "@pill/sync": "export const resolveMemberUiPrefs = (m) => ({ locale: m.locale });",
  "../features": 'export const hasFeature = (id) => !!__hub.status()?.features?.includes("feat:" + id);',
  "../shell/hubSwitch": "export const onHubSwitch = () => {};",
  "../sync": "export const status = () => __hub.status(); export const useRow = (_, id) => () => (id() ? __hub.row() : null); export const the = () => ({ setMemberUiPrefs: () => ({ answer: Promise.resolve({ ok: true }) }) });",
};
registerHooks({ resolve: (name, at, next) => (at.parentURL?.endsWith("/src/i18n/hub.ts") && name in REST ? js(REST[name]) : next(name, at)) });
const { createSignal, flush } = await import(import.meta.resolve("solid-js").replace(/server(\.dev)?\.js$/, "solid.js"));
const [status, setStatus] = createSignal(null, { ownedWrite: true });
const [row, setRow] = createSignal(null, { ownedWrite: true });
globalThis.__hub = { status, row };
const S = await load("i18n/store.ts");
const { joinLocale } = await load("i18n/hub.ts");
const settle = async () => {
  for (let i = 0; i < 6; i++) {
    flush();
    await new Promise((r) => setTimeout(r, 2));
  }
};
const said = () => [S.localePref(), S.activeLocale(), attrs.get("lang"), [...kept.keys()].sort()];
const ON = { features: ["feat:i18n_chinese"], member: "mem_1" };

test("signed out from elsewhere, the language stays gone however often the hub's status is said again", async () => {
  joinLocale();
  setStatus({ ...ON });
  setRow({ locale: "zh-TW" });
  await settle();
  assert.deepEqual(said(), ["zh-TW", "zh-TW", "zh-Hant", [S.ENABLED_KEY, S.SYNCED_KEY]]);
  setStatus({ ...ON, signedOut: true });
  await settle();
  assert.deepEqual(said(), ["auto", "en", "en", []]);
  // The line's own news goes on, each with the features the hub last said, on a device in Chinese.
  for (const more of [{ at: 1 }, { at: 2, caughtUp: true }, { at: 3, member: null }]) {
    setStatus({ ...ON, signedOut: true, ...more });
    await settle();
    assert.deepEqual(said(), ["auto", "en", "en", []], JSON.stringify(more));
  }
  // The next member's own, once they are in.
  setRow({ locale: null });
  setStatus({ ...ON, member: "mem_2" });
  await settle();
  assert.deepEqual(said(), ["auto", "zh-CN", "zh-Hans", [S.ENABLED_KEY]]);
});
