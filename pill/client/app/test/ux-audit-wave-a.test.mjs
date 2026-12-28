// UI/UX audit wave A (waves/active #32918): the channel wizard's service line and its bare fallback entries (UX-38),
// one Escape closing an empty search (UX-39), thin scrollbars in the mode's ink everywhere (UX-42) and the page's
// `theme-color` following Dark and Light (UX-10). Read with no page; the same in a real Chrome is the wave's shots.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadMany, load } from "./ts.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const source = (rel) => readFileSync(resolve(SRC, rel), "utf8");

const UI = { "../ui": 'const str = (v) => (typeof v === "string" ? v : v == null ? "" : String(v));' };
const [W, M] = await loadMany(["assistant/setup/setupWords", "assistant/setup/setupModel"], UI);
const CATALOG = JSON.parse(readFileSync(new URL("./fixtures/wizard-catalog.json", import.meta.url), "utf8")).catalog;
const entries = M.entriesOf({ plugins: CATALOG });
const E = Object.fromEntries(entries.map((e) => [e.id.replace("dev.pill.", ""), e]));
/** A plugin attached by hand under a service's name, naming no provider and saying nothing: the demo's own iMessage. */
const BARE = M.entryOf({ id: "dev.pill.demo.imessage", name: "iMessage", via: null, summary: null, auth: [], settings: [{ name: "base_url", label: "The provider's address", kind: "url" }], channels: ["iMessage"] });

// ------------------------------------------------------------------ UX-38

test("UX-38 serviceLine: named providers read 'Through ...'; entries naming none fall back to a summary, never a bare 'Through'", () => {
  assert.equal(W.serviceLine([E.linq, E.photon, E.sendblue]), "Through Linq, Photon or Sendblue");
  // A bare entry beside named ones adds no empty name to the list.
  assert.equal(W.serviceLine([E.linq, E.photon, E.sendblue, BARE]), "Through Linq, Photon or Sendblue");
  // Two entries of one service, neither naming a provider (Telegram twice): its summary, not "Through ".
  const twice = [{ ...E.telegram, id: "a" }, { ...E.telegram, id: "b" }];
  assert.equal(W.serviceLine(twice), E.telegram.summary.trim());
  assert.ok(!/^Through\b/.test(W.serviceLine(twice)));
  // The first that says something, when the first says nothing.
  assert.equal(W.serviceLine([{ via: null, summary: "  " }, { via: null, summary: "Chat on WhatsApp." }]), "Chat on WhatsApp.");
  assert.equal(W.serviceLine([E.telegram]), E.telegram.summary.trim());
  assert.equal(W.serviceLine([E.whatsapp]), E.whatsapp.summary.trim());
  assert.equal(W.serviceLine([]), "");
  assert.equal(W.serviceLine([{ via: null, summary: null }, { via: null, summary: null }]), "");
});

test("UX-38 offered: a bare fallback beside named providers drops out; iMessage keeps its three", () => {
  const services = M.servicesOf([...entries, BARE]);
  assert.deepEqual(services.find((s) => s.name === "iMessage").entries.map((e) => e.id), ["dev.pill.linq", "dev.pill.photon", "dev.pill.sendblue", "dev.pill.demo.imessage"], "the hub lists it");
  const shown = W.offered(services);
  assert.deepEqual(shown.map((s) => [s.name, s.entries.map((e) => W.who(e))]), [["iMessage", ["Linq", "Photon", "Sendblue"]], ["Telegram", ["Telegram"]], ["WhatsApp", ["WhatsApp"]]]);
  // Telegram and WhatsApp untouched, the same objects.
  assert.equal(shown[1], services[1]);
  assert.equal(shown[2], services[2]);
});

test("UX-38 offered: the entry a channel is on stays; one that says something stays; alone it is the service", () => {
  const services = M.servicesOf([...entries, BARE]);
  assert.equal(W.offered(services, [BARE.id]).find((s) => s.name === "iMessage").entries.length, 4, "the channel's own plugin in sight");
  const said = { ...BARE, summary: "iMessage from this Mac." };
  assert.equal(W.offered(M.servicesOf([...entries, said])).find((s) => s.name === "iMessage").entries.length, 4, "a summary makes it a choice");
  const tipped = { ...BARE, tips: [{ title: "Limits", text: "One line." }] };
  assert.equal(W.offered(M.servicesOf([...entries, tipped])).find((s) => s.name === "iMessage").entries.length, 4, "limits make it a choice");
  const planned = { ...BARE, settings: [{ name: "plan", label: "Plan", kind: "select", required: false, default: "auto", options: [{ value: "auto", label: "Detect automatically" }, { value: "pro", label: "Pro" }] }] };
  assert.equal(W.offered(M.servicesOf([...entries, planned])).find((s) => s.name === "iMessage").entries.length, 4, "plans make it a choice");
  // With no named provider beside it, a bare entry is the service itself.
  assert.deepEqual(W.offered(M.servicesOf([BARE]))[0].entries.map((e) => e.id), [BARE.id]);
});

test("UX-38 one reading for the view and the wizard: ChooseStep lists offeredServices, start and open_service count it", () => {
  const choose = source("assistant/setup/ChooseStep.tsx");
  assert.match(choose, /const services = \(\) => offeredServices\(props\.entries, props\.state\);/);
  assert.doesNotMatch(choose, /servicesOf\(/, "no unfiltered count in the view");
  const model = source("assistant/setup/setupModel.ts");
  assert.match(model, /export const offeredServices = \(entries: readonly Entry\[\], s\?: Pick<SetupState, "saved" \| "entry"> \| null\): Service\[\] => offered\(servicesOf\(entries\), s \? \[s\.saved, s\.entry\] : \[\]\);/);
  // Every count the wizard makes of a service's providers is the offered one.
  assert.equal((model.match(/servicesOf\(entries\)/g) ?? []).length, 1, "servicesOf only inside offeredServices");
});

test("UX-38 P2-2: one named provider beside a bare entry is one choice: its row picks it, its address opens its keys", () => {
  const linqOnly = [E.linq, BARE, E.telegram];
  assert.deepEqual(M.offeredServices(linqOnly).map((s) => [s.name, s.entries.map((e) => e.id)]), [["iMessage", ["dev.pill.linq"]], ["Telegram", ["dev.pill.telegram"]]]);
  // The address: straight to Linq's keys, never a providers' panel the view would not draw.
  const at = M.start("add-imessage", linqOnly);
  assert.deepEqual([at.open, at.service, at.entry], ["connect", null, "dev.pill.linq"]);
  // The row: one press picks Linq.
  const blank = M.start("add", linqOnly);
  assert.equal(blank.open, "choose");
  const picked = M.next(blank, { t: "open_service", name: "iMessage" }, linqOnly).state;
  assert.deepEqual([picked.open, picked.service, picked.entry], ["connect", null, "dev.pill.linq"]);
  // With all three named, the panel opens as before.
  const three = M.next(M.start("add", [...entries, BARE]), { t: "open_service", name: "iMessage" }, [...entries, BARE]).state;
  assert.deepEqual([three.open, three.service], ["choose", "iMessage"]);
});

test("UX-38 M2: the plugin this setup picked stays offered after Change, as does the one the channel is on", () => {
  const all = [...entries, BARE];
  // Picked (a plugin just attached is picked at once), then Change back to step 1: it is still a choice.
  const onBare = M.next(M.start("add", all), { t: "pick", entry: BARE.id }, all).state;
  assert.equal(onBare.entry, BARE.id);
  assert.ok(M.offeredServices(all, onBare).find((s) => s.name === "iMessage").entries.some((e) => e.id === BARE.id));
  const back = M.next(onBare, { t: "change", step: "choose" }, all).state;
  assert.deepEqual([back.open, back.service], ["choose", "iMessage"], "the providers' panel, its entry in it");
  assert.equal(M.offeredServices(all, back).find((s) => s.name === "iMessage").entries.length, 4);
  // Not picked and not the channel's: a bare fallback beside named ones is no choice.
  assert.equal(M.offeredServices(all, { saved: null, entry: null }).find((s) => s.name === "iMessage").entries.length, 3);
  assert.equal(M.offeredServices(all, { saved: BARE.id, entry: null }).find((s) => s.name === "iMessage").entries.length, 4);
});

// ------------------------------------------------------------------ UX-39

test("UX-39 Search: one Escape in an empty search closes it, heard first; words, the project list and a lifted head keep theirs", () => {
  const search = source("search/Search.tsx");
  const at = search.indexOf("createEffect(open, (shown) => {");
  assert.ok(at > 0, "an effect while the search is open");
  const body = search.slice(at, search.indexOf("\n  });", at));
  assert.match(body, /if \(e\.key !== "Escape" \|\| e\.defaultPrevented \|\| composing\(e\)\) return;/);
  assert.match(body, /if \(query\(\) !== "" \|\| listOpen\(\) \|\| lifted\(\) !== null\) return;/);
  assert.match(body, /e\.target\.closest\("\.srw \.pcm"\)/, "only a press inside the search");
  assert.match(body, /e\.preventDefault\(\);\s*e\.stopPropagation\(\);\s*setOpen\(false\);/);
  assert.match(body, /window\.addEventListener\("keydown", esc, true\);\s*return \(\) => window\.removeEventListener\("keydown", esc, true\);/, "capture phase, taken off on close");
  // The project list still closes first on its own Escape (UNIFIED_SPEC 7.1).
  assert.match(search, /if \(e\.key === "Escape"\) return void \(e\.preventDefault\(\), e\.stopPropagation\(\), close\(\)\)/);
});

// ------------------------------------------------------------------ UX-42

test("UX-42 unified.css: the scrollbar's colour from the mode's ink on the page and every frame, thin on their own bars", () => {
  const css = source("design/unified.css").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.match(css, /\n:root,\s*\.pd\[data-mode\] \{\s*scrollbar-width: thin;\s*scrollbar-color: color-mix\(in srgb, var\(--u-text\) 22%, transparent\) transparent;\s*\}/);
  // Dark and Light's scheme stay app.css's: no second copy here.
  assert.doesNotMatch(css, /color-scheme:/);
  assert.match(source("design/app.css"), /html,body\{[^}]*color-scheme:dark\}/);
});

test("UX-42 P2-1: diffs' shadow roots take their own bars back (scrollbar-color auto), beside the no-ring rule", () => {
  const pierre = source("md/pierre.ts");
  assert.match(pierre, /export const SHADOW_NATIVE_BARS = "@supports not \(-moz-appearance:none\)\{\[data-code\]\{scrollbar-color:auto\}\}";/);
  assert.match(pierre, /s\.replaceSync\(SHADOW_NO_RING \+ SHADOW_NATIVE_BARS \+ SHADOW_CODE_LTR\);/);
  // Every diffs view adopts that sheet: the thread's code and changes, an ask's diff, a Deliverable's code.
  for (const f of ["md/Code.tsx", "deliverables/adapters/CodeAndDocsAdapter.tsx"]) assert.match(source(f), /noShadowRing\(node\)/, f);
});

// ------------------------------------------------------------------ UX-10

/** A page enough for theme.ts: its root, its head's metas, the address, the device's scheme and storage. */
function page({ search = "", stored = null, metas = ["#000000"], real = false, kept = {} } = {}) {
  const head = { metas: metas.map((c) => ({ name: "theme-color", content: c })), append(m) { this.metas.push(m); } };
  // A real page's: an element that can be taken out, a root and a body with a style.
  const removable = (m) => (real ? Object.assign(m, { remove: () => void head.metas.splice(head.metas.indexOf(m), 1) }) : m);
  head.metas.forEach(removable);
  const doc = {
    documentElement: { dataset: {}, ...(real ? { style: {} } : {}) },
    ...(real ? { body: { style: {} } } : {}),
    head,
    querySelectorAll: (sel) => (sel === 'meta[name="theme-color"]' ? head.metas.filter((m) => m.name === "theme-color") : []),
    createElement: () => removable({ name: "", content: "" }),
  };
  const store = new Map([...(stored ? [["pill.theme", stored]] : []), ...Object.entries(kept)]);
  Object.assign(globalThis, {
    document: doc,
    location: { search },
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
    window: { matchMedia: () => ({ matches: false, addEventListener() {} }) },
  });
  return doc;
}
const PLATFORM = { "./platform": "const getPlatform = () => ({ kind: 'web' }); const isConnectOnly = () => false;" };

test("UX-10 theme.ts: theme-color is the mode's ground on load and on every change, on the web too", async () => {
  const doc = page();
  const T = await load("theme", PLATFORM);
  assert.deepEqual(T.THEME_COLOR, { ink: "#121311", paper: "#f4f4f1" });
  assert.equal(doc.documentElement.dataset.mode, "ink");
  assert.equal(doc.head.metas[0].content, "#121311", "Dark's on load (the default)");
  T.setTheme("light");
  assert.equal(doc.documentElement.dataset.mode, "paper");
  assert.equal(doc.head.metas[0].content, "#f4f4f1", "Light's once Light is chosen");
  T.setTheme("dark");
  assert.equal(doc.head.metas[0].content, "#121311", "Dark's again");
});

test("UX-10 syncThemeColor: every theme-color meta, one made where the page has none", async () => {
  page();
  const T = await load("theme", PLATFORM);
  const two = page({ metas: ["#121311", "#121311"] });
  T.syncThemeColor("paper", two);
  assert.deepEqual(two.head.metas.map((m) => m.content), ["#f4f4f1", "#f4f4f1"]);
  const none = page({ metas: [] });
  T.syncThemeColor("paper", none);
  assert.equal(none.head.metas.length, 1);
  assert.deepEqual([none.head.metas[0].name, none.head.metas[0].content], ["theme-color", "#f4f4f1"]);
});

const DUSK = { ink: "#1E1E2E", paper: "#EFF1F5" };
/** A page's snapshot of a palette's two grounds alone, in the shape `appearance/apply.ts` keeps for `boot-guard.js`. */
const snapshot = (dark, light) => ({ "pill.appearance.boot": JSON.stringify({ v: 1, attrs: {}, vars: {}, look: { dark: { "--u-ground": dark }, light: { "--u-ground": light } } }) });
const [APPLY, PALETTES, DEVICE] = await loadMany(["appearance/apply", "appearance/palettes", "appearance/device"]);
/** The snapshot itself, as the app writes it: `theme.ts` reads it by hand, so a version or a key moved there fails here. */
const written = (palette) => ({ [APPLY.BOOT_KEY]: APPLY.bootOf({ palette, prefs: {}, device: DEVICE.DEVICE_DEFAULTS }) });

test("top bar: a ground that changes is a new theme-color element, and the root and the body are painted in it", async () => {
  const doc = page({ real: true, metas: ["#121311"] });
  const T = await load("theme", PLATFORM);
  const [first] = doc.head.metas;
  const painted = () => [doc.head.metas.map((m) => [m.name, m.content]), doc.documentElement.style.backgroundColor, doc.body.style.backgroundColor];
  const all = (c) => [[["theme-color", c]], c, c];
  assert.deepEqual(painted(), all("#121311"));
  assert.equal(doc.head.metas[0], first, "the ground it already has: the element stays");
  T.setGrounds(DUSK);
  assert.deepEqual(painted(), all("#1E1E2E"));
  assert.notEqual(doc.head.metas[0], first, "an earlier Safari misses a content changed in place");
  const dusk = doc.head.metas[0];
  T.setGrounds({ ...DUSK });
  T.setTheme("dark");
  assert.equal(doc.head.metas[0], dusk, "nothing changed: nothing replaced");
  T.setTheme("light");
  assert.deepEqual(painted(), all("#EFF1F5"));
  T.setGrounds(null);
  assert.deepEqual(painted(), all("#f4f4f1"), "Pill Default again");
  // Two of them become one.
  const two = page({ real: true, metas: ["#f4f4f1", "#f4f4f1"] });
  T.syncThemeColor("paper", two);
  assert.deepEqual(two.head.metas.map((m) => m.content), ["#f4f4f1"]);
});

test("top bar: the palette kept is the ground from the first word said, to the phone's app and the desktop's windows", async () => {
  const said = [];
  globalThis.__plat = { appearance: { setMode: async (...a) => void said.push(["native", ...a]) } };
  globalThis.__PILL_DESKTOP__ = { setWindowTheme: async (...a) => void said.push(["desktop", ...a]) };
  const NATIVE = { "./platform": "const getPlatform = () => globalThis.__plat; const isConnectOnly = () => true;" };
  try {
    const doc = page({ real: true, stored: "light", metas: ["#EFF1F5"], kept: written(PALETTES.presetOf("catppuccin")) });
    const T = await load("theme", NATIVE);
    assert.deepEqual(said, [["native", "paper", false, "#EFF1F5", DUSK], ["desktop", "light", "#EFF1F5"]], "never Pill Default's first");
    assert.equal(doc.body.style.backgroundColor, "#EFF1F5");
    T.setGrounds({ ...DUSK });
    assert.equal(said.length, 2, "the choices as they are read then change nothing");
    said.length = 0;
    T.setTheme("dark");
    assert.deepEqual(said, [["native", "ink", false, "#1E1E2E", DUSK], ["desktop", "dark", "#1E1E2E"]], "once each");
    said.length = 0;
    // Pill Default says no ground to the phone's app, which then forgets the palette's.
    T.setGrounds(null);
    assert.deepEqual(said, [["native", "ink", false, undefined, undefined], ["desktop", "dark", "#121311"]]);
    // A hub known not to offer the choices, an accent alone, a snapshot of another shape: Pill Default's.
    for (const kept of [{ ...snapshot(DUSK.ink, DUSK.paper), "pill.appearance.off": "1" }, snapshot(undefined, undefined), snapshot("red", DUSK.paper), { "pill.appearance.boot": "{" }, { "pill.appearance.boot": "null" }]) {
      said.length = 0;
      page({ real: true, kept });
      await load("theme", NATIVE);
      assert.deepEqual(said, [["native", "ink", false, undefined, undefined], ["desktop", "dark", "#121311"]], JSON.stringify(kept));
    }
  } finally {
    delete globalThis.__plat;
    delete globalThis.__PILL_DESKTOP__;
  }
});

test("top bar: the device turning on System turns the title bars' ground too", async () => {
  const said = [];
  const mq = { matches: false, addEventListener: (_k, f) => void (mq.turn = f) };
  globalThis.__PILL_DESKTOP__ = { setWindowTheme: async (...a) => void said.push(a) };
  try {
    page({ real: true, stored: "system", kept: snapshot(DUSK.ink, DUSK.paper) });
    globalThis.window.matchMedia = () => mq;
    await load("theme", PLATFORM);
    mq.matches = true;
    mq.turn();
    assert.deepEqual(said, [[null, "#1E1E2E"], [null, "#EFF1F5"]]);
  } finally {
    delete globalThis.__PILL_DESKTOP__;
  }
});

test("top bar: the clock, the battery and a window's title read on the page's ground, whatever a member's theme says it is", async () => {
  const said = [];
  globalThis.__plat = { appearance: { setMode: async (...a) => void said.push(["native", ...a]) } };
  globalThis.__PILL_DESKTOP__ = { setWindowTheme: async (...a) => void said.push(["desktop", ...a]) };
  try {
    const mq = { matches: false, addEventListener() {} };
    const open = async (stored, grounds, light = false) => {
      page({ real: true, stored, kept: snapshot(grounds.ink, grounds.paper) });
      globalThis.window.matchMedia = () => ({ ...mq, matches: light });
      said.length = 0;
      const T = await load("theme", { "./platform": "const getPlatform = () => globalThis.__plat; const isConnectOnly = () => true;" });
      return [T.mode(), ...said];
    };
    // Every palette Pill has: the words are the mode's own.
    for (const p of PALETTES.PALETTES.slice(1)) {
      const grounds = { ink: p.dark.ground, paper: p.light.ground };
      assert.deepEqual(await open("dark", grounds), ["ink", ["native", "ink", false, grounds.ink, grounds], ["desktop", "dark", grounds.ink]], p.id);
      assert.deepEqual(await open("light", grounds), ["paper", ["native", "paper", false, grounds.paper, grounds], ["desktop", "light", grounds.paper]], p.id);
    }
    // A theme of the member's own, one page for both halves: white words on the dark one, black on the light, on that same ground.
    const night = { ink: "#101418", paper: "#101418" };
    assert.deepEqual(await open("light", night), ["paper", ["native", "ink", false, "#101418", night], ["desktop", "dark", "#101418"]]);
    const day = { ink: "#FAFAF5", paper: "#FAFAF5" };
    assert.deepEqual(await open("dark", day), ["ink", ["native", "paper", false, "#FAFAF5", day], ["desktop", "light", "#FAFAF5"]]);
    // On System nothing is pinned: a style said there would hide the device's own scheme from the page.
    assert.deepEqual(await open("system", night, true), ["paper", ["native", "paper", true, "#101418", night], ["desktop", null, "#101418"]]);
  } finally {
    delete globalThis.__plat;
    delete globalThis.__PILL_DESKTOP__;
  }
});

test("top bar: the page's own background is the palette's ground in both sheets, and no black-translucent bar", () => {
  const html = readFileSync(resolve(SRC, "../index.html"), "utf8");
  assert.match(html, /\n\s*html\{background:var\(--u-ground,#121311\)\}/);
  assert.doesNotMatch(html, /apple-mobile-web-app-status-bar-style/);
  const app = source("design/app.css");
  assert.match(app, /\nhtml,body\{[^}]*background:var\(--u-ground,#121311\);/);
  assert.match(app, /\nhtml\[data-mode=paper\],html\[data-mode=paper\] body\{background:var\(--u-ground,#F4F4F1\);/);
});

test("top bar: the sign-in and pairing screens follow the theme as it turns, as the bars around them do", () => {
  const main = source("main.tsx");
  for (const screen of ["SignIn", "Pairing"]) {
    const at = main.indexOf(`<${screen}\n`);
    assert.ok(at > 0, screen);
    // Read in the draw, never the mode this page started in.
    assert.match(main.slice(at, main.indexOf("onSignedIn", at)), /\n\s*mode=\{themeMode\(\)\}\n/, screen);
  }
});

test("UX-10 index.html and the manifest ship Dark's ground, the mode until one is chosen", () => {
  const html = readFileSync(resolve(SRC, "../index.html"), "utf8");
  assert.match(html, /<meta name="theme-color" content="#121311" \/>/);
  const manifest = JSON.parse(readFileSync(resolve(SRC, "../public/site.webmanifest"), "utf8"));
  assert.equal(manifest.theme_color, "#121311");
  assert.equal(manifest.background_color, "#121311");
});
