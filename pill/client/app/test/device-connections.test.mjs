// Many ways in, on a real hub (Wave M2): Settings, Devices, Connections lists every way this screen reaches its hub in
// the person's order. A way the hub offers is a click away; one typed in is asked which hub it is first; each is a row
// that ends in its switch and its `⋯`, whose menu moves it, uses it for now, pins it and takes it away (#55215), kept in
// `pill.hub` version 2 (its copy's name never changed) and taken
// again after a reload. A change after this device was signed out (or signed in again as another) elsewhere writes
// nothing and says why. Devices' row "This device" leads there; the health mark says the way in use in plain words;
// Places' Connection lists the local network. Read at 1440 and 390, dark and light, for a mid-dot, a status dot or
// an id, sideways scrolling and targets under 44px.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
/** The workspace's connection, as the hub keeps it. */
const connection = (hub) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind: "workspace" }), "--data", hub]).toString()).result[0]?.row?.connection ?? {};

process.env.PILL_HUB_TAILSCALE_URL = "https://test.tailnet.ts.net";
const J = JSON.stringify;
const step = (what) => console.log(`step: ${what}`);
const PAGE = `document.querySelector('.us-page')`;
const TITLE = `(document.querySelector('.us-page #us-t')?.textContent ?? '')`;
/** The section of the page by its heading's words. */
const sec = (name) => `[...document.querySelectorAll('.us-page section')].find((s) => s.querySelector(':scope > h2')?.textContent === ${J(name)})`;
const WAYS = sec("Ways to reach your hub");
const OFFER = `document.querySelector('.us-page .dcx-o')`;
const ADD = sec("Add another way");
const button = (within, words) => `[...(${within})?.querySelectorAll('button') ?? []].find((b) => b.textContent.trim() === ${J(words)})`;
const click = (within, words) => `(${button(within, words)}).click()`;
const kept = `JSON.parse(localStorage.getItem('pill.hub'))`;
const rowsOf = `[...${WAYS}.querySelectorAll('.dcx-r')]`;
const rowsSaid = `${rowsOf}.map((li) => [li.querySelector('.u-toggle-n').textContent, li.querySelector('.dcx-st')?.textContent.trim() ?? ''])`;
const rowOf = (name) => `${rowsOf}.find((li) => li.querySelector('.u-toggle-n').textContent === ${J(name)})`;
const type = (sel, words) => `(() => { const i = ${sel}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${J(words)}); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`;
const fieldSaid = `(${ADD}.querySelector('.u-field-h')?.textContent ?? '').trim()`;
const leaks = (within, keys = true) =>
  `(() => { const t = ${within}?.innerText ?? ''; const out = []; if (t.includes('\\u00b7')) out.push('a mid-dot'); if (t.includes('\\u2022')) out.push('a bullet'); if (t.includes('\\u25cf')) out.push('a status dot'); if (t.includes('\\u2014')) out.push('an em dash'); const id = t.match(/\\b(prj|thr|dev|enr|nod)_[0-9A-Za-z]{6,}/); if (id) out.push(id[0]); const key = ${keys} && t.match(/\\bhpk_[0-9a-f]{6,}/); if (key) out.push(key[0]); for (const w of ['unverified', 'mismatch', 'select_route', 'rttMs']) if (t.includes(w)) out.push(w); return out; })()`;

/**
 * A control a person can see and reach, by its box: not a kit's hidden native input beside its switch (ui-sdk's 1px,
 * margin -1px, opacity 0, clip-path inset(50%) input), as layout-lint skips the same boxes.
 */
const SEEN = `((el) => { if (!el.offsetParent || el.closest('[aria-hidden="true"], .sr, [inert]')) return false; const cs = getComputedStyle(el); if (parseFloat(cs.opacity) === 0 || cs.visibility === 'hidden' || /^inset\\(50%/.test(cs.clipPath)) return false; const r = el.getBoundingClientRect(); return r.width > 1 && r.height > 1; })`;
const named = (within, label) => `(${within})?.querySelector(${J(`[aria-label="${label}"]`)})`;
/** The word beside the section's name: how the line is held. */
const HELD = `${WAYS}.querySelector(':scope > .u-set-note').textContent`;
/** The one row whose way goes to `url` (its kept id says so), and any row's `⋯`. */
const wayTo = (url) => `${rowsOf}.find((li) => (li.dataset.route ?? '').endsWith(${J(url)}))`;
const more = (row) => `(${row}).querySelector(':scope > .us-more')`;
/** The open menu's lines: [words, "off" when it cannot be pressed now], a rule between groups as "-". */
const LINES = `[...(document.querySelector('.u-menu')?.querySelectorAll('.u-menu-i, .u-menu-r') ?? [])].map((i) => i.matches('.u-menu-r') ? '-' : [i.querySelector('.u-menu-l').textContent.trim(), i.getAttribute('aria-disabled') === 'true' || i.hasAttribute('data-disabled') || i.disabled ? 'off' : ''].filter(Boolean).join(' '))`;
const NO_MENU = `![...document.querySelectorAll('.u-menu')].some((m) => m.getClientRects().length)`;
const key = async (app, k, code = k) => {
  const text = k === "Enter" ? "\r" : undefined;
  const vk = { Enter: 13, Escape: 27, ArrowDown: 40, ArrowUp: 38 }[k];
  await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk, ...(text ? { text } : {}) });
  await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk });
};
/** A row's menu opened from its `⋯`, focused and pressed as the keyboard does; its lines. */
async function openMore(app, row) {
  await app.until(`!!${more(row)}`, 10_000);
  await app.run(`(() => { const b = ${more(row)}; b.focus(); b.click(); return true; })()`);
  await app.until(`${LINES}.length > 0`, 5_000);
  return app.run(LINES);
}
async function closeMore(app) {
  await key(app, "Escape");
  await app.until(NO_MENU, 5_000);
}
/** One of a row's actions, through its menu. */
async function pick(app, row, words) {
  const lines = await openMore(app, row);
  assert.ok(lines.includes(words), `${words} can be pressed: ${J(lines)}`);
  await app.run(`[...document.querySelectorAll('.u-menu .u-menu-i')].find((i) => i.querySelector('.u-menu-l').textContent.trim() === ${J(words)}).click(), true`);
  await app.until(NO_MENU, 5_000);
}
/** Where the keyboard's focus is: a row's `⋯` (its name for a screen reader), the address field, or what else holds it. */
const FOCUS = `(() => { const a = document.activeElement; return a?.matches('.dcx-r > .us-more') ? a.getAttribute('aria-label') : a?.matches('form.dcx-add input') ? 'address' : (a?.tagName ?? ''); })()`;
/** The focus comes to `want` and stays: nothing the menu does as it finishes closing takes it away. */
async function rests(app, want) {
  await app.until(`${NO_MENU} && ${FOCUS} === ${J(want)}`, 5_000);
  await new Promise((r) => setTimeout(r, 700));
  assert.equal(await app.run(FOCUS), want, "and it stays there");
}
/** What a row's switch is described by, in words. */
const SAYS = (row) => `(${row}.querySelector('[role=switch]').getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean).map((i) => document.getElementById(i)?.textContent.trim() ?? 'nothing').join(', ')`;
/** What a row draws to press: its switch and its `⋯`, nothing more. */
const PRESSES = `${rowsOf}.map((li) => [...li.querySelectorAll('button, [role=switch], a')].filter((b) => ${SEEN}(b)).map((b) => b.getAttribute('role') === 'switch' ? 'switch' : b.matches('.us-more') ? 'more' : b.textContent.trim()))`;

async function openSettings(app, area, ...path) {
  await app.run(`__pill.go({ project: null, screen: { kind: "settings-page", area: ${J(area)}${path.length ? `, path: ${J(path)}` : ""} } })`);
  await app.until(`!!document.querySelector('.us-page #us-t')?.textContent`, 15_000);
}

test("Connections: ways added from the hub and by hand, moved, turned off, pinned and removed, kept across a reload", async (t) => {
  const app = await openApp({ signal: t.signal });
  try {
    step("the kept config is version 2 at once, its url the copy's name, and the hub's key learned from its welcome");
    await app.until(`(() => { const c = ${kept}; return c?.v === 2 && !!c.keys?.hub; })()`, 20_000);
    const first = await app.run(kept);
    assert.equal(first.cacheName, first.url, "the copy keeps the name it had");
    assert.match(first.keys.hub, /^hpk_[0-9a-f]{20}$/);
    const local = connection(app.hub).local;
    assert.match(local, /^http:\/\/127\.0\.0\.1:\d+$/);
    const said = await app.run(`fetch(${J(local + "/pill.json")}).then((r) => r.json())`);
    assert.equal(first.keys.hub, said.hub_key, "the key kept is the one the hub says");
    assert.equal(first.routes.length, 1);
    assert.equal(first.routes[0].paired, true);

    step("Devices: This device, Connections, says the way in use and opens the page");
    await openSettings(app, "devices");
    await app.until(`${TITLE} === 'Devices'`);
    const thisDevice = sec("This device");
    await app.until(`(${thisDevice}?.querySelector('.u-set-v')?.textContent ?? '') === 'This computer'`, 15_000);
    await app.run(`${thisDevice}.querySelector('button.u-row').click()`);
    await app.until(`${TITLE} === 'Connections' && location.hash === '#/settings/devices/connections'`);

    step("one way, the paired one, in use; the hub's ways offered a click away");
    await app.until(`!!${WAYS} && ${rowsOf}.length === 1`);
    assert.equal(await app.run(`${HELD}`), "Automatic");
    await app.until(`${rowsSaid}[0][1].startsWith('In use')`, 15_000);
    assert.equal(await app.run(`${rowsOf}[0].querySelector('.dcx-p')?.textContent`), "Paired", "the paired way has no switch: it is never off");
    assert.equal(await app.run(`${rowsOf}[0].querySelector('[role=switch]')`), null);
    assert.deepEqual(await app.run(PRESSES), [[]], "alone, it has no menu either");
    await app.until(`!!${named(OFFER, "Add Tailscale")}`, 15_000);
    assert.equal(await app.run(`${named(OFFER, "Add Tailscale")}.textContent.trim()`), "Add");
    assert.equal(await app.run(`!!${PAGE}.querySelector('.plc, .pdr')`), false, "no retired drawer or modal wrappers");

    step("Add Tailscale: kept, raced beside the paired way, and the line stays open on the paired way");
    await app.run(`${named(OFFER, "Add Tailscale")}.click()`);
    await app.until(`${rowsOf}.length === 2 && !${named(OFFER, "Add Tailscale")}`);
    let c = await app.run(kept);
    assert.deepEqual(c.routes.map((r) => [r.kind, r.on, r.from]), [["local", true, "hub"], ["tailscale", true, "hub"]]);
    assert.equal(c.cacheName, first.cacheName, "a way added never renames the copy");
    await new Promise((r) => setTimeout(r, 1500));
    assert.ok((await app.run(`${rowsSaid}[0][1]`)).startsWith("In use"));

    assert.deepEqual(await app.run(PRESSES), [["more"], ["switch", "more"]], "a row ends in its switch and its menu, no other button");

    step("moved up, down and up again from the keyboard: focus stays on the moved way's ⋯; no move past an end");
    const [here, tail] = [rowOf("This computer"), rowOf("Tailscale")];
    assert.deepEqual((await openMore(app, tail)).filter((l) => l !== "Use now"), ["Pin", "Move up", "Move down off", "-", "Remove"]);
    assert.equal(await app.run(`${tail}.querySelector('[role=switch]').getAttribute('aria-checked')`), "true", "a press on ⋯ never turns the switch");
    assert.deepEqual(await app.run(leaks(`document.querySelector('.u-menu')`)), []);
    await closeMore(app);
    assert.equal(await app.run(FOCUS), "More for Tailscale", "closed with nothing chosen, back on it");
    assert.equal((await app.run(kept)).routes[1].on, true);
    // The keys alone, end to end: open, down to Move up, press.
    await key(app, "Enter");
    await app.until(`${LINES}.length > 0`, 5_000);
    for (let i = 0; i < 6 && (await app.run(`document.activeElement?.querySelector?.('.u-menu-l')?.textContent.trim()`)) !== "Move up"; i++) await key(app, "ArrowDown");
    assert.equal(await app.run(`document.activeElement?.querySelector?.('.u-menu-l')?.textContent.trim()`), "Move up");
    await key(app, "Enter");
    await app.until(`${kept}.routes[0].kind === 'tailscale'`);
    assert.deepEqual(await app.run(`${rowsSaid}.map((r) => r[0])`), ["Tailscale", "This computer"]);
    await app.until(`${NO_MENU} && ${FOCUS} === 'More for Tailscale'`, 5_000);
    assert.deepEqual((await openMore(app, tail)).filter((l) => l !== "Use now"), ["Pin", "Move up off", "Move down", "-", "Remove"]);
    await closeMore(app);
    await pick(app, tail, "Move down");
    await app.until(`${kept}.routes[1].kind === 'tailscale'`);
    await app.until(`${FOCUS} === 'More for Tailscale'`, 5_000);
    await pick(app, tail, "Move up");
    await app.until(`${kept}.routes[0].kind === 'tailscale'`);
    await rests(app, "More for Tailscale");

    step("turned off, the switch says it alone, with no Use now or Pin; back on");
    await app.run(`${tail}.querySelector('[role=switch]').click()`);
    await app.until(`${kept}.routes[0].on === false && ${tail}.querySelector('[role=switch]').getAttribute('aria-checked') === 'false'`);
    assert.equal(await app.run(`${tail}.querySelector('.dcx-st')`), null, "no word beside the name");
    assert.equal(await app.run(`${tail}.querySelector('[role=switch]').getAttribute('aria-describedby')`), null, "nor one the switch names");
    assert.deepEqual(await openMore(app, tail), ["Move up off", "Move down", "-", "Remove"]);
    await closeMore(app);
    await app.run(`${tail}.querySelector('[role=switch]').click()`);
    await app.until(`${kept}.routes[0].on === true && !!${tail}.querySelector('.dcx-st')`);
    assert.equal(await app.run(`${tail}.querySelector('#' + CSS.escape(${tail}.querySelector('[role=switch]').getAttribute('aria-describedby'))) === ${tail}.querySelector('.dcx-st')`), true, "the switch is described by its state");

    step("pinned: the word, its row's glyph and Unpin; back to automatic");
    const PIN = (row) => `(${row}.querySelector('.dcx-pin')?.textContent ?? null)`;
    assert.equal(await app.run(`!!${button(WAYS, "Use automatic")}`), false, "nothing to go back from");
    await pick(app, here, "Pin");
    await app.until(`${kept}.pinned === ${kept}.routes[1].id && ${HELD} === 'Pinned'`);
    assert.deepEqual([await app.run(PIN(here)), await app.run(PIN(tail))], ["Pinned", null]);
    assert.doesNotMatch(await app.run(SAYS(tail)), /Pinned|Temporary|nothing/, "the way not held says only how it stands");
    // The paired way has no switch to say it: Tailscale pinned instead, its switch says so, then how it stands.
    await pick(app, tail, "Pin");
    await app.until(`${PIN(tail)} === 'Pinned' && ${PIN(here)} === null`);
    assert.match(await app.run(SAYS(tail)), /^Pinned, (?!nothing).+/);
    await pick(app, here, "Pin");
    await app.until(`${PIN(here)} === 'Pinned'`);
    const pinnedLines = await openMore(app, here);
    assert.ok(pinnedLines.includes("Unpin") && !pinnedLines.includes("Pin") && !pinnedLines.includes("Remove"), J(pinnedLines));
    await closeMore(app);
    await pick(app, here, "Unpin");
    await app.until(`${kept}.pinned === null && ${HELD} === 'Automatic'`);
    await pick(app, here, "Pin");
    await app.until(`${HELD} === 'Pinned'`);
    await app.run(click(WAYS, "Use automatic"));
    await app.until(`${kept}.pinned === null && ${HELD} === 'Automatic' && ${PIN(here)} === null`);

    step("typed by hand: this hub by another address kept; one that can't be reached offered anyway; one that isn't an address refused");
    const port = new URL(local).port;
    await app.run(type(`${ADD}.querySelector('input')`, `localhost:${port}`));
    await app.run(`${ADD}.querySelector('button[type=submit]').click()`);
    await app.until(`${kept}.routes.length === 3`, 15_000);
    c = await app.run(kept);
    assert.deepEqual(c.routes.find((r) => r.from === "manual"), { id: `local:ws://localhost:${port}/`, kind: "local", url: `ws://localhost:${port}/`, on: true, from: "manual" });
    assert.equal(await app.run(`${ADD}.querySelector('input').value`), "", "the field is cleared once kept");
    step("two ways of one kind: each control's name says where its way points, so no two are named alike");
    await app.until(`!!${named(WAYS, `More for This computer (http://localhost:${port})`)}`);
    const names = await app.run(`[...${WAYS}.querySelectorAll('.dcx-r :is(button, [role=switch])')].map((b) => b.getAttribute('aria-label') ?? b.textContent.trim())`);
    assert.deepEqual(names.filter((n, i) => names.indexOf(n) !== i), [], J(names));
    assert.equal(names.length, 5, `three menus and two switches: ${J(names)}`);
    assert.ok(names.includes("More for Tailscale"), "a kind alone keeps its plain name");

    step("Use now: this way for as long as the screen is open, said and marked, nothing kept; back to automatic");
    // Two addresses of this one computer answer as fast as each other: either may be the one in use, and the other is tried.
    const inUse = (row) => `/^In use/.test(${row}.querySelector('.dcx-st')?.textContent ?? '')`;
    const both = [wayTo("/feed/"), wayTo(`ws://localhost:${port}/`)];
    await app.until(`${inUse(both[0])} || ${inUse(both[1])}`, 20_000);
    const second = (await app.run(inUse(both[1]))) ? both[0] : both[1];
    const beforeUse = await app.run(`localStorage.getItem('pill.hub')`);
    await pick(app, second, "Use now");
    await app.until(`${HELD} === 'Temporary' && ${PIN(second)} === 'Temporary'`);
    await app.until(inUse(second), 20_000);
    assert.equal(await app.run(`${WAYS}.querySelectorAll('.dcx-pin').length`), 1, "one way holds it");
    assert.equal(await app.run(`localStorage.getItem('pill.hub')`), beforeUse, "kept nowhere");
    assert.ok(!(await openMore(app, second)).includes("Use now"), "nothing to use on the way in use");
    await closeMore(app);
    await app.run(click(WAYS, "Use automatic"));
    await app.until(`${HELD} === 'Automatic' && !${WAYS}.querySelector('.dcx-pin')`);
    assert.equal(await app.run(`localStorage.getItem('pill.hub')`), beforeUse);

    step("one that can't be reached, offered anyway, and taken away: the focus goes to the next way's ⋯");
    await app.run(type(`${ADD}.querySelector('input')`, "127.0.0.1:1"));
    await app.run(`${ADD}.querySelector('button[type=submit]').click()`);
    await app.until(`${fieldSaid} === "Couldn't reach that address."`, 15_000);
    await app.run(click(ADD, "Add anyway"));
    await app.until(`${kept}.routes.length === 4 && !${button(ADD, "Add anyway")}`);
    const order = await app.run(`${rowsOf}.map((li) => li.dataset.route)`);
    const gone = order.indexOf("local:ws://127.0.0.1:1/");
    const next = await app.run(`${more(`${rowsOf}[${gone + 1 < order.length ? gone + 1 : gone - 1}]`)}.getAttribute('aria-label')`);
    await pick(app, wayTo("ws://127.0.0.1:1/"), "Remove");
    await app.until(`${kept}.routes.length === 3`);
    await rests(app, next);
    // The last in the list: the one before it.
    await app.run(type(`${ADD}.querySelector('input')`, "https://hub.invalid"));
    await app.run(`${ADD}.querySelector('button[type=submit]').click()`);
    await app.until(`!!${button(ADD, "Add anyway")}`, 15_000);
    await app.run(click(ADD, "Add anyway"));
    await app.until(`${kept}.routes.length === 4 && ${kept}.routes[3].url === 'wss://hub.invalid/'`);
    const last = await app.run(`${more(`${rowsOf}[2]`)}.getAttribute('aria-label')`);
    await pick(app, `${rowsOf}[3]`, "Remove");
    await app.until(`${kept}.routes.length === 3`);
    await rests(app, last);
    await app.run(type(`${ADD}.querySelector('input')`, "ftp://hub.example.com"));
    await app.run(`${ADD}.querySelector('button[type=submit]').click()`);
    await app.until(`${fieldSaid} === 'Use an http or https address.'`);
    assert.equal((await app.run(kept)).routes.length, 3, "nothing kept");
    assert.deepEqual(await app.run(leaks(PAGE)), []);

    step("Test all: every way tried, each saying how it stands in words");
    await app.run(click(WAYS, "Test all"));
    await app.until(`!!${button(WAYS, "Test all")} && !${button(WAYS, "Test all")}.disabled`, 30_000);
    const states = await app.run(`${rowsSaid}.map((r) => r[1])`);
    for (const s of states) assert.match(s, /^(In use(, \d+ ms)?|Ready(, \d+ ms)?|Connecting|Unreachable|Blocked on https|Another hub|Waiting for hub key|Not tried yet)$/, J(states));

    step("the health mark says the way in use in words, no dot");
    await app.run(`document.querySelector('.sft .hm').click()`);
    await app.until(`!!document.querySelector('.hp .hs[aria-label=Hub]')`);
    await app.until(`[...document.querySelectorAll('.hp .hs[aria-label=Hub] .hl')].some((li) => li.querySelector('.n')?.textContent === 'Connection')`, 15_000);
    const via = await app.run(`[...document.querySelectorAll('.hp .hs[aria-label=Hub] .hl')].find((li) => li.querySelector('.n').textContent === 'Connection').querySelector('.v').textContent`);
    assert.ok(["This computer", "Tailscale"].includes(via), via);
    assert.equal(await app.run(`[...document.querySelectorAll('.hp .hl .n')].some((n) => n.textContent === 'Hub key')`), false, "no key row while the key is the one kept");
    assert.deepEqual(await app.run(leaks(`document.querySelector('.hp')`)), []);
    await app.run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);

    step("a reload takes the ways again, in their order, on the same copy; Connections opens at its own address");
    const before = await app.run(kept);
    await app.send("Page.reload", {});
    await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.sft')`, 30_000);
    const after = await app.run(kept);
    assert.deepEqual(after.routes, before.routes);
    assert.equal(after.cacheName, first.cacheName);
    const dbs = await app.run(`indexedDB.databases().then((d) => d.map((x) => x.name))`);
    assert.ok(dbs.some((n) => n.includes(first.cacheName)), `the copy is still the one named for the first url: ${J(dbs)}`);
    await openSettings(app, "devices", "connections");
    await app.until(`${TITLE} === 'Connections' && ${rowsOf}.length === 3`);

    step("signed in again elsewhere as another device: a change here writes nothing over it, and says why");
    const mine = await app.run(`localStorage.getItem('pill.hub')`);
    const theirs = J({ ...JSON.parse(mine), token: "pd_another_device" });
    await app.run(`localStorage.setItem('pill.hub', ${J(theirs)}), true`);
    await pick(app, wayTo(`ws://localhost:${port}/`), "Remove");
    await app.until(`(${WAYS}.querySelector('.why')?.textContent ?? '') === 'Not saved. Another tab signed in again. Reload the page.'`);
    assert.equal(await app.run(`localStorage.getItem('pill.hub')`), theirs, "the other device's config is left as it was");
    assert.equal(await app.run(`${rowsOf}.length`), 3, "nothing taken away here either");
    step("signed out elsewhere: nothing written back, and said");
    await app.run(`localStorage.removeItem('pill.hub'), true`);
    await pick(app, rowOf("Tailscale"), "Move down");
    await app.until(`/signed out in another tab/.test(${WAYS}.querySelector('.why')?.textContent ?? '')`);
    assert.equal(await app.run(`localStorage.getItem('pill.hub')`), null, "a sign-out stays a sign-out");
    await app.run(`localStorage.setItem('pill.hub', ${J(mine)}), true`);

    step("this device's own page holds its connections too");
    const self = await app.run(`__pill.the().status.device ?? JSON.parse(localStorage.getItem('pill.hub')).device ?? ''`);
    if (self) {
      await openSettings(app, "devices", self);
      await app.until(`!!${sec("Ways to reach your hub")} && !!${sec("Kept on this device")}`, 15_000);
    }

    step("Places, Connection: the local network after Tailscale; the hub on this computer alone folds what opens it");
    await openSettings(app, "places", "connection");
    await app.until(`!!${PAGE}.querySelector('.pcn')`, 15_000);
    const cards = await app.run(`[...${PAGE}.querySelectorAll('.pcn > li :is(.pcnh, .rlyh) b')].map((b) => b.textContent)`);
    assert.deepEqual(cards.slice(0, 4), ["pill.link relay", "Local machine", "Tailscale", "Local network"]);
    const lan = `[...${PAGE}.querySelectorAll('.pcn > li')].find((li) => li.querySelector('b')?.textContent === 'Local network')`;
    assert.equal(await app.run(`${lan}.querySelector('.pcnh .q').textContent`), "This computer only");
    assert.equal(await app.run(`${lan}.querySelector('[role=switch]').disabled`), true, "nothing to turn on until the hub listens on the network");
    assert.equal(await app.run(`${lan}.querySelector('details summary span').textContent`), "Only this computer can reach the hub");
    assert.equal(await app.run(`!!${button(lan, "Pair phone")}`), false);
    assert.deepEqual(await app.run(leaks(PAGE, false)), []);
  } finally {
    await app.close();
  }
});

test("Connections at 390, dark and light: nothing sideways, 44px targets (row switches, `⋯` and its sheet too), no dot, controls on the start edge", async (t) => {
  const app = await openApp({ width: 390, height: 844, signal: t.signal });
  try {
    for (const mode of ["paper", "ink"]) {
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
      await openSettings(app, "devices", "connections");
      await app.until(`!!${WAYS} && !!${named(OFFER, "Add Tailscale")}`, 15_000);
      await app.run(`${named(OFFER, "Add Tailscale")}.click()`);
      await app.until(`${rowsOf}.length === 2`);
      await new Promise((r) => setTimeout(r, 400));
      const o = await app.run(`(() => { const d = document.documentElement; const p = ${PAGE}; return { doc: d.scrollWidth - d.clientWidth, page: p ? p.scrollWidth - p.clientWidth : 0 }; })()`);
      assert.ok(o.doc <= 1 && o.page <= 1, `Connections at 390 (${mode}) scrolls sideways: ${J(o)}`);
      const small = await app.run(`[...${PAGE}.querySelectorAll('.u-set-col button, .u-set-col input.u-input')].filter((b) => ${SEEN}(b) && !b.disabled && b.getAttribute('role') !== 'switch').map((b) => [b.textContent.trim() || b.getAttribute('aria-label') || b.tagName, Math.round(b.getBoundingClientRect().height), Math.round(b.getBoundingClientRect().width)]).filter(([, h, w]) => h < 44 || w < 44)`);
      assert.deepEqual(small, [], `targets under 44px at 390 (${mode})`);
      const thin = await app.run(`[...${WAYS}.querySelectorAll('[role=switch]')].filter((s) => s.offsetParent).filter((s) => { const r = s.getBoundingClientRect(); const x = r.left + r.width / 2, y = r.top + r.height / 2; const on = (px, py) => { const h = document.elementFromPoint(px, py); return !!h && (h === s || s.contains(h)); }; return !(on(x, y - 21) && on(x, y + 21) && on(x - 21, y) && on(x + 21, y)); }).length`);
      assert.equal(thin, 0, `row switches under 44px at 390 (${mode})`);
      assert.deepEqual(await app.run(leaks(PAGE)), [], mode);
      // Every control's outer box starts on or after its section's start edge: never pulled past it.
      const pulled = await app.run(`[...${PAGE}.querySelectorAll('.u-set-col > section')].flatMap((s) => { const left = s.getBoundingClientRect().left; return [...s.querySelectorAll('button, input')].filter((b) => ${SEEN}(b) && b.getBoundingClientRect().left < left - 0.5).map((b) => b.textContent.trim() || b.getAttribute('aria-label')); })`);
      assert.deepEqual(pulled, []);
      // No orange anywhere on the page (the brand's colour is the logo's alone).
      const orange = await app.run(`[...${PAGE}.querySelectorAll('*')].filter((el) => { const cs = getComputedStyle(el); return [cs.color, cs.backgroundColor, cs.borderColor].some((v) => { const m = v.match(/\\d+(\\.\\d+)?/g); if (!m) return false; const [r, g, b] = m.map(Number); return r > 200 && g > 80 && g < 170 && b < 80; }); }).length`);
      assert.equal(orange, 0, `orange on Connections (${mode})`);
      // Its menu is a sheet from the foot: every row a finger's height, in plain words.
      const lines = await openMore(app, rowOf("Tailscale"));
      assert.ok(lines.includes("Move up") && lines.includes("Remove"), J(lines));
      await new Promise((r) => setTimeout(r, 400));
      const sheet = await app.run(`[...document.querySelectorAll('.u-menu .u-menu-i')].map((i) => { const b = i.getBoundingClientRect(); return [i.textContent.trim(), Math.round(b.width), Math.round(b.height)]; }).filter(([, w, h]) => w < 44 || h < 44)`);
      assert.deepEqual(sheet, [], `the menu's rows under 44px at 390 (${mode})`);
      assert.deepEqual(await app.run(leaks(`document.querySelector('.u-menu')`)), [], mode);
      await closeMore(app);
      // What the sheet does, done: moved, the focus back on its ⋯ once the sheet is gone; removed, the last way that could
      // be, on the address field.
      await pick(app, rowOf("Tailscale"), "Move up");
      await app.until(`${rowsSaid}.map((r) => r[0]).join() === 'Tailscale,This computer'`);
      await rests(app, "More for Tailscale");
      await pick(app, rowOf("Tailscale"), "Remove");
      await app.until(`${rowsOf}.length === 1`);
      await rests(app, "address");

      // Places, Connection: its ways in as cards on the panel step (`.plc2 .pcn`, places.css), each head a grid (never the
      // retired drawer's unstyled inline run),
      // nothing sideways, every way's switch drawn at its row's end edge with a 44px tap.
      await openSettings(app, "places", "connection");
      await app.until(`!!${PAGE}.querySelector('.pcn .pcnh')`, 15_000);
      await new Promise((r) => setTimeout(r, 300));
      const pcn = await app.run(`(() => {
        const heads = [...${PAGE}.querySelectorAll('.pcn .pcnh')];
        const notGrid = heads.filter((h) => getComputedStyle(h).display !== 'grid').map((h) => h.querySelector('b')?.textContent);
        // The page scrolls sideways, or a part of a row is drawn past the row's edges. (A row's own scrollWidth also
        // counts its switch's 44px tap area, an empty ::before 4px past the end edge that nothing ever scrolls to.)
        const d = document.documentElement;
        const wide = [d, ${PAGE}].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.className || e.tagName);
        for (const h of [${PAGE}.querySelector('.pcn'), ...heads]) {
          const hr = h.getBoundingClientRect();
          for (const e of h.querySelectorAll('*')) { const r = e.getBoundingClientRect(); if (r.width > 1 && r.height > 1 && ${SEEN}(e) && (r.left < hr.left - 1 || r.right > hr.right + 1)) wide.push(e.tagName.toLowerCase() + '.' + e.className); }
        }
        const switches = [...${PAGE}.querySelectorAll('.pcn .pcnh > [role=switch]')].map((s) => {
          const r = s.getBoundingClientRect(), h = s.closest('.pcnh').getBoundingClientRect(), cs = getComputedStyle(s);
          const x = r.left + r.width / 2, y = r.top + r.height / 2;
          const on = (px, py) => { const e = document.elementFromPoint(px, py); return !!e && (e === s || s.contains(e)); };
          return { name: s.closest('.pcnh').querySelector('b')?.textContent, w: Math.round(r.width), h: Math.round(r.height), drawn: cs.backgroundColor !== 'rgba(0, 0, 0, 0)', end: Math.abs(r.right - h.right) <= 1, tap: on(x, y - 21) && on(x, y + 21) && on(x - 21, y) && on(x + 21, y) };
        });
        return { heads: heads.length, notGrid, wide, switches };
      })()`);
      assert.ok(pcn.heads >= 3, J(pcn));
      assert.deepEqual(pcn.notGrid, [], `Places, Connection rows not laid out at 390 (${mode})`);
      assert.deepEqual(pcn.wide, [], `Places, Connection scrolls sideways at 390 (${mode})`);
      assert.ok(pcn.switches.length >= 2, J(pcn.switches));
      for (const sw of pcn.switches) assert.ok(sw.w >= 32 && sw.h >= 18 && sw.drawn && sw.end && sw.tap, `a switch on Places, Connection at 390 (${mode}): ${J(sw)}`);
      assert.deepEqual(await app.run(leaks(PAGE, false)), [], mode);
    }
  } finally {
    await app.close();
  }
});
