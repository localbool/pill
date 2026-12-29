// The Appearance choices joined to the member's hub (src/appearance/hub.ts) over a status and a row made up here. A page
// loaded again starts from the row this device kept, which may be older than the choice made just before: that row takes
// nothing away. What the hub holds is followed once the catch-up has brought it (`Status.first`), a reset made on another
// device too.

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { load } from "./appearance-lib.mjs";

const SYNCED = "pill.appearance.synced";
const BOOT = "pill.appearance.boot";
const NORD = JSON.stringify({ theme: "nord" });

const kept = new Map([[SYNCED, NORD]]);
/** Every time the kept choices or the next start's snapshot were taken away. */
const lost = [];
const localStorage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, String(v)), removeItem: (k) => void (kept.delete(k) && lost.push(k)) };
const bare = () => ({ dataset: {}, style: { setProperty() {}, removeProperty() {}, getPropertyValue: () => "" }, getAttribute: () => null, setAttribute() {}, removeAttribute() {}, toggleAttribute() {}, remove() {}, append() {} });
Object.assign(globalThis, {
  localStorage,
  location: { search: "" },
  requestAnimationFrame: (f) => setTimeout(f, 0),
  document: { documentElement: bare(), head: bare(), createElement: bare, getElementById: () => null, querySelectorAll: () => [] },
});
globalThis.window = { addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) };
const js = (code) => ({ url: `data:text/javascript,${encodeURIComponent(code)}`, format: "module", shortCircuit: true });
const REST = {
  "@pill/sync": "export const resolveMemberUiPrefs = (m) => ({ appearance: m.appearance });",
  "../features": 'export const hasFeature = (id) => !!__hub.status()?.features?.includes("feat:" + id);',
  "../shell/hubSwitch": "export const onHubSwitch = (f) => { __hub.switched = f; };",
  "../sync": "export const status = () => __hub.status(); export const useRow = (_, id) => () => (id() ? __hub.row() : undefined); export const the = () => ({ setMemberUiPrefs: (p) => ({ answer: __hub.save(p) }) });",
};
registerHooks({ resolve: (name, at, next) => (at.parentURL?.endsWith("/src/appearance/hub.ts") && REST[name] ? js(REST[name]) : next(name, at)) });
const { createSignal, flush } = await import(import.meta.resolve("solid-js").replace(/server(\.dev)?\.js$/, "solid.js"));
const [status, setStatus] = createSignal(null, { ownedWrite: true });
const [row, setRow] = createSignal(undefined, { ownedWrite: true });
const sent = [];
globalThis.__hub = { status, row, save: async (p) => (sent.push(p), { ok: true }) };
const S = await load("appearance/store.ts");
const { activePalette } = await load("appearance/active.ts");
const { joinAppearance } = await load("appearance/hub.ts");
const settle = async () => {
  for (let i = 0; i < 4; i++) {
    flush();
    await new Promise((r) => setTimeout(r, 0));
  }
};
const at = async (s, r) => {
  if (r !== undefined) setRow(r);
  setStatus(s);
  await settle();
};
const now = () => [activePalette().id, kept.get(SYNCED) ?? null, kept.has(BOOT)];

/** The status as the engine says it: the copy read, the hub's welcome with its catch-up going, and the first screen in. */
const HELD = { member: "mem_1", first: false, caughtUp: false };
const WELCOME = { ...HELD, features: ["feat:appearance_customization"] };
const FIRST = { ...WELCOME, first: true };

S.startAppearance();
joinAppearance();
beforeEach(async () => {
  await at(FIRST, { appearance: { theme: "nord" } });
  await at(HELD);
  lost.length = sent.length = 0;
  assert.deepEqual(now(), ["nord", NORD, true]);
});

for (const [what, older, is] of [["no choices", {}, null], ["another theme", { appearance: { theme: "dracula" } }, "dracula"]])
  test(`a row kept from before, with ${what}, takes nothing away until the catch-up has brought the hub's own`, async () => {
    await at(HELD, older);
    assert.deepEqual(now(), ["nord", NORD, true], "read from the device");
    await at(WELCOME);
    assert.deepEqual([S.appearanceOffered(), ...now()], [true, "nord", NORD, true], "the hub has said hello");
    await at(FIRST, { appearance: { theme: "nord" } });
    assert.deepEqual([now(), lost], [["nord", NORD, true], []], "and its own row is in: never lost on the way");
    // The same row, were it the hub's own, is followed.
    await at(FIRST, older);
    assert.deepEqual(now(), [is ?? "pill", is && JSON.stringify({ theme: is }), is !== null]);
  });

test("a choice or a reset made on another device is drawn once the first screen is in", async () => {
  await at(WELCOME);
  await at(FIRST, { appearance: { theme: "dracula" } });
  assert.deepEqual(now(), ["dracula", JSON.stringify({ theme: "dracula" }), true]);
  await at(WELCOME);
  await at(FIRST, {});
  assert.deepEqual(now(), ["pill", null, false]);
});

test("a hub that does not offer the choices is at the defaults from its welcome, not from its first screen", async () => {
  await at({ ...HELD, features: [] });
  assert.deepEqual([S.appearanceOffered(), activePalette().id, kept.has(BOOT)], [false, "pill", false]);
  await at(WELCOME);
  assert.deepEqual(now(), ["nord", NORD, true], "what was kept is drawn again on one that does");
});

test("a change made between the welcome and the first screen is sent, and stands over the older row", async () => {
  await at(WELCOME, {});
  assert.equal(await S.changeAppearance({ accent: "teal" }), true);
  await settle();
  assert.deepEqual([sent, S.synced()], [[{ appearance: { accent: "teal" } }], { theme: "nord", accent: "teal" }]);
  await at(FIRST, { appearance: { theme: "nord", accent: "teal" } });
  assert.deepEqual([S.synced(), lost], [{ theme: "nord", accent: "teal" }, []]);
});

test("a line that drops and comes back keeps what is drawn, and a hub switched to is followed once its own row is in", async () => {
  await at(FIRST);
  await at({ ...WELCOME, line: "dialling" });
  await at(WELCOME);
  assert.deepEqual([now(), lost], [["nord", NORD, true], []]);
  __hub.switched();
  await at({ ...HELD, member: "mem_2" }, {});
  await at({ ...WELCOME, member: "mem_2" });
  assert.deepEqual(now(), ["nord", NORD, true]);
  await at({ ...FIRST, member: "mem_2" }, { appearance: { theme: "gruvbox" } });
  assert.deepEqual(now(), ["gruvbox", JSON.stringify({ theme: "gruvbox" }), true]);
});

test("a sign-out made elsewhere takes the choices away at once, first screen in or not", async () => {
  await at({ ...WELCOME, signedOut: "signed out" });
  assert.deepEqual(now(), ["pill", null, false]);
});
