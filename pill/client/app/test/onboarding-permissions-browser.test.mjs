// The setup guide's Permissions step on a real hub, used as a person uses it: on the Mac Pill runs on, stood in on the
// page (mac-layer.mjs), and never anywhere else. A normal build: nothing of the review's own is in it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";
import { cmd, rows } from "./deliverables-seed.mjs";
import { macRow, nextLoad, reload, setRow, standIn } from "./mac-layer.mjs";
import { load } from "./ts.mjs";

const J = JSON.stringify;
const { MAC_WORDS } = await load("kit/permission");
const FLOW = "none,capsules,onboarding_flow";
const STEP = `${FLOW},onboarding_permissions`;

/** The app on a hub that offers exactly these parts, with nothing added; on that Mac unless `mac` is null. */
async function open(t, { features = STEP, mac = {}, hash = "", ...more } = {}) {
  const had = process.env.PILL_DEMO_HUB_ENV;
  process.env.PILL_DEMO_HUB_ENV = J({ PILL_HUB_FEATURES: features });
  try {
    const app = await openApp({ bare: true, webgl: false, dist: process.env.FLOW_DIST ?? "", ...more, signal: t.signal });
    for (const a of rows(app.hub, "account")) cmd(app.hub, "account.remove", { account: a.name });
    for (const h of rows(app.hub, "harness").filter((x) => x.state !== "available")) cmd(app.hub, "harness.remove", { harness: h.name });
    if (mac) {
      await standIn(app, mac);
      await reload(app, { hash });
    }
    return app;
  } finally {
    if (had === undefined) delete process.env.PILL_DEMO_HUB_ENV;
    else process.env.PILL_DEMO_HUB_ENV = had;
  }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const goTo = (app, step) => app.run(`(__pill.onboarding.open(${J(step)}), true)`);
const at = (app, step) => app.until(`document.querySelector('.ofl-main')?.dataset.step === ${J(step)} && !!document.querySelector('.ofl #onb-h')`, 10_000);
const bar = (app) => app.run(`[...document.querySelectorAll('.ofl-st > span:first-of-type')].map((e) => e.textContent.trim())`);
const button = (name) => `[...document.querySelectorAll('.ofl button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent).trim() === ${J(name)})`;
const press = async (app, name) => {
  await app.until(`!!${button(name)}`, 10_000);
  await app.run(`(${button(name)}.focus(), ${button(name)}.click(), true)`);
};
/** Each row: its state, what is at its end, and what is left to do. */
const list = (app) =>
  app.run(`[...document.querySelectorAll('.ofl-perms > li')].map((li) => ({ id: li.dataset.id, state: li.dataset.state, end: [...li.querySelectorAll('.ok, .ofl-end > span, button')].map((e) => e.textContent.trim()).join(' | '), how: [...li.querySelectorAll('p.ofl-how, .ofl-how li')].map((e) => e.textContent.trim()) }))`);
const row = async (app, id) => (await list(app)).find((r) => r.id === id);
/** Everything a person or a screen reader is given in the guide. */
const said = (app) => app.run(`(() => { const g = document.querySelector('.onb'); return [document.title, g.textContent, ...[...g.querySelectorAll('[aria-label], [title], [placeholder]')].flatMap((e) => ['aria-label', 'title', 'placeholder'].map((a) => e.getAttribute(a) ?? ''))].join(' '); })()`);
/** The keyboard is on this control, by its name; else what it is on. */
const focused = async (app, name) => {
  const on = `(document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent ?? '').trim()`;
  await app.until(`${on} === ${J(name)}`, 5_000).catch(() => {});
  assert.equal(await app.run(`document.activeElement === document.body ? 'the page' : ${on}.slice(0, 80)`), name);
};
const spoken = (app) => app.run(`(window.__said ??= [], window.__saidWatch ??= new MutationObserver(() => document.querySelectorAll('[aria-live]').forEach((e) => { const t = e.textContent.trim(); if (t && window.__said.at(-1) !== t) window.__said.push(t); })).observe(document.body, { subtree: true, childList: true, characterData: true }) ?? true)`);

const NOT_THERE = [
  ["a hub that does not offer it", { features: FLOW }],
  ["no Mac: the hub's own machine is a Linux one, and the page says so", { mac: { platform: "Linux x86_64", row: macRow({ os: "Ubuntu 24.04" }) } }],
  ["an iPad, which says it is a Mac", { mac: { touch: 5 } }],
  ["Pill started from a terminal", { mac: { row: macRow({ bundle: "com.apple.Terminal" }) } }],
  ["computer use off, in a browser: one row is no step", { mac: { row: macRow({ enabled: false }) } }],
];
for (const [name, how] of NOT_THERE)
  test(`${name}: three steps, no word of macOS, and the step's own address goes on to Phone`, async (t) => {
    const app = await open(t, how);
    try {
      for (const step of ["welcome", "assistant", "harnesses", "devices", "agent", "ready"]) {
        await goTo(app, step);
        await at(app, step);
        await wait(300);
        if (step !== "welcome") assert.deepEqual(await bar(app), ["Name", "Connect", "Phone"], step);
        const words = await said(app);
        assert.doesNotMatch(words, MAC_WORDS, step);
        assert.doesNotMatch(words, /this Mac\b|Permissions/, step);
      }
      await goTo(app, "harnesses");
      await at(app, "harnesses");
      await goTo(app, "permissions");
      await at(app, "devices");
      assert.equal(await app.run("location.hash"), "#/onboarding/devices");
      // In place of the address that does not belong: Back is Connect, not that address again.
      await app.run("(history.back(), true)");
      await at(app, "harnesses");
    } finally {
      await app.close();
    }
  });

test("in a browser on that Mac: Connect, then this step, three rows, each asked for, told and ticked", async (t) => {
  const app = await open(t, { listen: true });
  try {
    await goTo(app, "harnesses");
    await at(app, "harnesses");
    await app.until(`document.querySelectorAll('.ofl-st').length === 4`, 10_000);
    assert.deepEqual(await bar(app), ["Name", "Connect", "Permissions", "Phone"]);
    await press(app, "Skip for now");
    await at(app, "permissions");
    assert.equal(await app.run("document.title"), "Let Pill use this Mac - Set up Pill");
    assert.deepEqual((await list(app)).map((r) => [r.id, r.state, r.end]), [["screen_recording", "off", "Allow"], ["accessibility", "off", "Allow"], ["full_disk_access", "off", "Allow"]]);
    await app.until(`document.activeElement?.id === 'onb-h'`, 5_000);
    assert.equal(await app.run(`document.querySelector('.ofl-acts .onb-btn').textContent.trim()`), "Skip for now");
    await spoken(app);

    // Asked: macOS first, never its settings over its question; what is left is said under the row.
    await press(app, "Allow See the screen");
    await app.until(`document.querySelectorAll('.ofl-how').length === 1`, 5_000);
    assert.deepEqual(await app.run("window.__mac.sent"), [["node.cua_permission_request", "screen_recording"]]);
    assert.deepEqual(await row(app, "screen_recording"), { id: "screen_recording", state: "off", end: "Open again", how: ["In System Settings, turn on Pill."] });
    // The machine says it was asked: the next press opens its page.
    await setRow(app, { items: { screen_recording: { state: "denied", asked: true, can_request: true } } });
    await press(app, "Open System Settings again for See the screen");
    await app.until("window.__mac.sent.length === 2", 5_000);
    assert.deepEqual((await app.run("window.__mac.sent")).at(-1), ["node.cua_permission_open", "screen_recording"]);
    // Another one pressed closes the first.
    await press(app, "Allow Open protected files");
    await app.until(`document.querySelector('[data-id=full_disk_access] .ofl-how')`, 5_000);
    assert.deepEqual((await row(app, "screen_recording")).how, []);
    assert.deepEqual((await app.run("window.__mac.sent")).at(-1), ["node.cua_permission_open", "full_disk_access"]);

    // It comes on: said once, ticked, and the keyboard goes on from its button to the next.
    await app.run(`(document.querySelector('[data-id=screen_recording] button').focus(), true)`);
    await setRow(app, { items: { screen_recording: "restart_required" } });
    await app.until(`document.querySelector('[data-id=screen_recording]').dataset.state === 'on'`, 5_000);
    assert.equal((await row(app, "screen_recording")).end, "On", "computer use starts again by itself: nothing left to do");
    await focused(app, "Allow Click and type");
    assert.equal(await app.run(`document.querySelector('.ofl-acts .onb-btn').textContent.trim()`), "Continue");
    assert.equal(await app.run(`!!document.querySelector('.ofl-st[aria-current=step] .onb-ic')`), true, "the step is ticked");
    // The last two together, the focus on the last: on to Continue.
    await app.run(`(document.querySelector('[data-id=full_disk_access] button').focus(), true)`);
    await setRow(app, { items: { screen_recording: "granted", accessibility: "granted", full_disk_access: "granted" } });
    await focused(app, "Continue");
    const heard = (await app.run("window.__said")).filter((x) => /, on$/.test(x));
    assert.deepEqual(heard, ["See the screen, on", "Click and type, on. Open protected files, on"]);

    await press(app, "Continue");
    await at(app, "devices");
    await goTo(app, "ready");
    await at(app, "ready");
    assert.deepEqual(await app.run(`[...document.querySelectorAll('.ofl-kv > div')].map((d) => [...d.children].map((e) => e.textContent.trim()))`), [["Runs on", "Not yet", "Connect"], ["This Mac", "All allowed", "Change"], ["Phone", "Not yet", "Add"]]);
    for (const [items, words, act] of [[{ accessibility: "granted" }, "1 of 3 allowed", "Change"], [{}, "Not yet", "Allow"]]) {
      await setRow(app, { items });
      await app.until(`document.querySelector('.ofl-kv > div:nth-child(2) dd').textContent.trim() === ${J(words)}`, 5_000);
      assert.equal(await app.run(`document.querySelector('.ofl-kv > div:nth-child(2) a').textContent.trim()`), act);
    }
    await app.run(`(document.querySelector('.ofl-kv > div:nth-child(2) a').click(), true)`);
    await at(app, "permissions");
    assert.deepEqual(app.said.filter((x) => x.level === "error" && !/WebGL|favicon|Failed to load resource/.test(x.text)).map((x) => x.text.slice(0, 300)), []);
  } finally {
    await app.close();
  }
});

test("in Pill.app: this app's own notifications are the first row, asked for once, and a no is told how to undo", async (t) => {
  const app = await open(t, { mac: { push: "prompt" }, hash: "#/onboarding/permissions" });
  try {
    await at(app, "permissions");
    assert.deepEqual((await list(app)).map((r) => r.id), ["notifications", "screen_recording", "accessibility", "full_disk_access"]);
    await press(app, "Allow Send notifications");
    await app.until(`!!document.querySelector('[data-id=notifications] .ofl-how')`, 5_000);
    assert.deepEqual((await row(app, "notifications")).how, ["Answer macOS at the top right of your screen."]);
    assert.equal(await app.run("window.__mac.asks"), 1);
    assert.deepEqual(await app.run("window.__mac.sent"), [], "nothing of the machine's");
    await app.run("(window.__mac.answer('denied'), true)");
    await app.until(`document.querySelector('[data-id=notifications]').dataset.state === 'refused'`, 5_000);
    assert.deepEqual(await row(app, "notifications"), { id: "notifications", state: "refused", end: "", how: ["In System Settings, under Notifications, turn on Pill."] });
    // Turned on there: read as the window gets the focus back.
    await app.run("(window.__mac.push = 'granted', window.dispatchEvent(new Event('focus')), true)");
    await app.until(`document.querySelector('[data-id=notifications]').dataset.state === 'on'`, 5_000);
    assert.deepEqual((await row(app, "notifications")).how, []);
  } finally {
    await app.close();
  }
});

test("macOS 27.3: numbered steps, some apps alone is never On, and a press that fails says why", async (t) => {
  const app = await open(t, { mac: { row: macRow({ macos: "27.3" }) }, hash: "#/onboarding/permissions" });
  try {
    await at(app, "permissions");
    await press(app, "Allow Click and type");
    await app.until(`document.querySelectorAll('[data-id=accessibility] ol.ofl-how > li').length === 3`, 5_000);
    assert.equal((await row(app, "accessibility")).how[0], "Click +, then Pill.");
    await press(app, "Allow Open protected files");
    await app.until(`document.querySelectorAll('[data-id=full_disk_access] ol.ofl-how > li').length === 4`, 5_000);
    await setRow(app, { macos: "27.3", some: true });
    await app.until(`document.querySelector('[data-id=accessibility]').dataset.state === 'some'`, 5_000);
    assert.equal((await row(app, "accessibility")).end, "Some apps | Change");
    // Pill is in macOS's list by then: one line, seen and heard, and never the steps that add it.
    await spoken(app);
    await press(app, "Change Click and type");
    await app.until(`!!document.querySelector('[data-id=accessibility] p.ofl-how')`, 5_000);
    assert.deepEqual((await row(app, "accessibility")).how, ["In System Settings, let Pill use all apps."]);
    await app.until(`window.__said.includes('In System Settings, let Pill use all apps.')`, 5_000);
    assert.equal(await app.run(`document.querySelector('.ofl-acts .onb-btn').textContent.trim()`), "Continue");
    await app.run(`window.__mac.set({ refuse: "System Settings did not open" })`);
    await press(app, "Allow See the screen");
    await app.until(`document.querySelector('[data-id=screen_recording] .st2.onb-fault')?.textContent.trim() === 'System Settings did not open'`, 5_000);
    assert.deepEqual(await row(app, "screen_recording"), { id: "screen_recording", state: "off", end: "Allow", how: [] });
  } finally {
    await app.close();
  }
});

test("Pill on this Mac not answering: the rows stay, their buttons are quiet, and the way on is open", async (t) => {
  const app = await open(t, { hash: "#/onboarding/permissions" });
  try {
    await at(app, "permissions");
    await app.run("window.__mac.set({ up: false })");
    await app.until(`document.querySelector('.ofl-wait').textContent.trim() === 'Waiting for Pill on this Mac'`, 5_000);
    assert.equal(await app.run(`[...document.querySelectorAll('.ofl-perms button')].every((b) => b.getAttribute('aria-disabled') === 'true')`), true);
    await press(app, "Allow See the screen");
    await wait(300);
    assert.deepEqual(await app.run("window.__mac.sent"), []);
    await app.run("window.__mac.set({ up: true })");
    await app.until(`document.querySelector('.ofl-wait').textContent.trim() === '' && !document.querySelector('.ofl-perms [aria-disabled]')`, 5_000);
    await app.run("window.__mac.set({ up: false })");
    await press(app, "Skip for now");
    await at(app, "devices");
  } finally {
    await app.close();
  }
});

test("a Mac that says how it stands only after Connect was left: the step does not come in behind the person", async (t) => {
  const app = await open(t, { mac: { row: macRow({ checked: 0 }) } });
  try {
    await goTo(app, "harnesses");
    await at(app, "harnesses");
    await press(app, "Skip for now");
    await at(app, "devices");
    await setRow(app, {});
    await wait(500);
    assert.deepEqual(await bar(app), ["Name", "Connect", "Phone"]);
    // By its address too, for this visit; the next one has it.
    await goTo(app, "permissions");
    await at(app, "devices");
    await app.run(`(__pill.onboarding.close(), true)`);
    await app.until(`!document.querySelector('.onb')`, 5_000);
    await goTo(app, "harnesses");
    await app.until(`document.querySelectorAll('.ofl-st').length === 4`, 5_000);
    // And listed, it stays, whatever the Mac says next.
    await setRow(app, { enabled: false });
    await wait(500);
    assert.equal((await bar(app)).length, 4);
  } finally {
    await app.close();
  }
});

test("its address, opened before the Mac has said: it waits a moment, then goes on to Phone", async (t) => {
  const app = await open(t, { mac: { row: macRow({ checked: 0 }) }, hash: "#/onboarding/permissions" });
  try {
    await app.until(`!!document.querySelector('.ofl-main')`, 10_000);
    assert.equal(await app.run(`document.querySelector('.ofl-main').dataset.step`), "permissions");
    assert.equal(await app.run(`!!document.querySelector('.ofl #onb-h')`), false, "nothing is said of it meanwhile");
    await at(app, "devices");
  } finally {
    await app.close();
  }
});

test("in Pill.app, its machine starting again: the four rows stay, with nothing ticked anew as its look ends", async (t) => {
  const had = { items: { screen_recording: "granted" } };
  const app = await open(t, { mac: { push: "prompt", row: macRow(had) }, hash: "#/onboarding/permissions" });
  try {
    await at(app, "permissions");
    const all = await list(app);
    assert.equal(all.length, 4);
    await spoken(app);
    // every row there was at any moment, not only at the end
    await app.run(`(window.__fewest = 99, new MutationObserver(() => (window.__fewest = Math.min(window.__fewest, document.querySelectorAll('.ofl-perms > li').length))).observe(document.querySelector('.ofl-perms'), { childList: true, subtree: true, attributes: true }), true)`);
    await setRow(app, { starting: true });
    await wait(600);
    assert.deepEqual(await list(app), all);
    assert.equal(await app.run(`document.querySelector('.ofl-acts .onb-btn').textContent.trim()`), "Continue");
    await setRow(app, had);
    await wait(600);
    assert.deepEqual(await list(app), all);
    assert.ok((await app.run("window.__fewest")) >= 4);
    assert.deepEqual((await app.run("window.__said ?? []")).filter((x) => /, on$/.test(x)), [], "nothing came on");
  } finally {
    await app.close();
  }
});

test("macOS quit Pill, and its Mac takes three seconds to say how it stands: the guide waits at this step", async (t) => {
  const app = await open(t, { mac: { push: "prompt" }, hash: "#/onboarding/permissions" });
  try {
    await at(app, "permissions");
    await press(app, "Allow See the screen");
    await app.until("!!JSON.parse(localStorage.getItem('pill.onboarding')).resume", 5_000);
    await nextLoad(app, { starting: true });
    await reload(app);
    await app.until("location.hash === '#/onboarding/permissions'", 10_000);
    await wait(3_000);
    assert.equal(await app.run("location.hash"), "#/onboarding/permissions", "still waited for");
    await setRow(app, { items: { screen_recording: "granted" } });
    await at(app, "permissions");
    assert.equal((await row(app, "screen_recording")).end, "On");
    assert.equal((await list(app)).length, 4);
  } finally {
    await app.close();
  }
});

test("coming back is for what macOS quits Pill for: not in a browser, not for notifications, not for a press refused", async (t) => {
  const resume = (app) => app.run("JSON.parse(localStorage.getItem('pill.onboarding') ?? '{}').resume ?? null");
  const browser = await open(t, { hash: "#/onboarding/permissions" });
  try {
    await at(browser, "permissions");
    await press(browser, "Allow See the screen");
    await browser.until("window.__mac.sent.length === 1", 5_000);
    await wait(300);
    assert.equal(await resume(browser), null, "a browser is never quit");
  } finally {
    await browser.close();
  }
  const app = await open(t, { mac: { push: "prompt" }, hash: "#/onboarding/permissions" });
  try {
    await at(app, "permissions");
    await press(app, "Allow Send notifications");
    await app.run(`window.__mac.set({ refuse: "System Settings did not open" })`);
    await press(app, "Allow See the screen");
    await app.until(`!!document.querySelector('[data-id=screen_recording] .onb-fault')`, 5_000);
    assert.equal(await resume(app), null);
  } finally {
    await app.close();
  }
});

test("a node from before it said whether it asked: every press opens System Settings, never one that shows nothing", async (t) => {
  const older = { state: "denied", can_request: true, asked: undefined };
  const app = await open(t, { mac: { row: macRow({ items: { screen_recording: older, accessibility: older } }) }, hash: "#/onboarding/permissions" });
  try {
    await at(app, "permissions");
    await press(app, "Allow See the screen");
    await press(app, "Open System Settings again for See the screen");
    await app.until("window.__mac.sent.length === 2", 5_000);
    assert.deepEqual(await app.run("window.__mac.sent"), Array(2).fill(["node.cua_permission_open", "screen_recording"]));
  } finally {
    await app.close();
  }
});

test("only notifications left: they are read again, and no look is started on the Mac", async (t) => {
  const on = { items: { screen_recording: "granted", accessibility: "granted", full_disk_access: "granted" } };
  const app = await open(t, { mac: { push: "prompt", row: macRow(on) }, hash: "#/onboarding/permissions" });
  try {
    await at(app, "permissions");
    await wait(1_500);
    const looks = await app.run("window.__mac.looks");
    await app.run("(window.__mac.push = 'granted', window.dispatchEvent(new Event('focus')), true)");
    await app.until(`document.querySelector('[data-id=notifications]').dataset.state === 'on'`, 5_000);
    assert.equal(await app.run("window.__mac.looks"), looks);
    assert.equal(looks, 0);
    // One of the Mac's own taken back: looked at again.
    await app.run("(window.__mac.push = 'prompt', true)");
    await setRow(app, { items: { ...on.items, accessibility: "denied" } });
    await app.until("window.__mac.looks > 0", 8_000);
  } finally {
    await app.close();
  }
});

test("macOS quits Pill to apply one: opened again, the guide is at this step; not after Later", async (t) => {
  const app = await open(t, { mac: { push: "prompt" }, hash: "#/onboarding/harnesses" });
  try {
    await at(app, "harnesses");
    // Closed here once before: the guide was opened again by hand.
    await app.run("(localStorage.setItem('pill.welcome-seen', '1'), true)");
    await app.until(`document.querySelectorAll('.ofl-st').length === 4`, 10_000);
    await press(app, "Skip for now");
    await at(app, "permissions");
    await press(app, "Allow See the screen");
    await app.until("window.__mac.sent.length === 1", 5_000);
    await reload(app);
    await at(app, "permissions");
    assert.equal(await app.run("location.hash"), "#/onboarding/permissions");
    // Left for the next step: no longer.
    await press(app, "Skip for now");
    await at(app, "devices");
    assert.equal(await app.run("JSON.parse(localStorage.getItem('pill.onboarding')).resume ?? null"), null);
    // Pressed again, then closed: no longer either.
    await goTo(app, "permissions");
    await at(app, "permissions");
    await press(app, "Allow See the screen");
    await app.until("!!JSON.parse(localStorage.getItem('pill.onboarding')).resume", 5_000);
    await press(app, "Later");
    await app.until(`!document.querySelector('.onb')`, 5_000);
    await reload(app);
    await wait(2500);
    assert.equal(await app.run(`!!document.querySelector('.onb')`), false);
  } finally {
    await app.close();
  }
});

test("the older guide has no such step: its address is its Devices", async (t) => {
  const app = await open(t, { features: "none,capsules,onboarding_permissions" });
  try {
    await goTo(app, "permissions");
    await app.until(`document.querySelector('.onb .onb-stage')?.dataset.step === 'devices'`, 10_000);
    assert.equal(await app.run(`!!document.querySelector('.ofl')`), false);
  } finally {
    await app.close();
  }
});

for (const [width, height] of [[390, 844], [360, 640], [390, 600], [834, 1194], [1280, 720]])
  test(`a window of ${width} by ${height}: nothing past the side, the bar with every step ticked, and the way on is on screen`, async (t) => {
    const app = await open(t, { width, height, mac: { push: "prompt", row: macRow({ macos: "27.3" }) }, hash: "#/onboarding/permissions" });
    try {
      await at(app, "permissions");
      await press(app, "Allow Open protected files");
      // What a press says is on screen, clear of the bar and of the foot's button, however short the window.
      await app.until(`document.querySelectorAll('[data-id=full_disk_access] .ofl-how li').length === 4`, 5_000);
      await wait(200);
      const hidden = await app.run(`[...document.querySelectorAll('[data-id=full_disk_access] .ofl-how li')].filter((li) => { const r = li.getBoundingClientRect(); return !li.contains(document.elementFromPoint(r.left + 8, r.top + r.height / 2)); }).map((li) => li.textContent)`);
      assert.deepEqual(hidden, [], "the steps can be read");
      for (const step of ["permissions", "harnesses", "devices"]) {
        await goTo(app, step);
        await at(app, step);
        await wait(900);
        const seen = await app.run(`(() => {
          const past = [...document.querySelectorAll('.ofl-pane *, .ofl-bar *')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 1 && !e.closest('.onb-vh, svg') && (r.left < -1 || r.right > innerWidth + 1); }).map((e) => e.className || e.tagName);
          const on = document.querySelector('.ofl-acts .onb-btn').getBoundingClientRect();
          const steps = [...document.querySelectorAll('.ofl-st')];
          for (const e of steps) if (!e.querySelector('.onb-ic')) { const t = document.createElement('span'); t.className = 'x-tick'; t.style.cssText = 'flex:none;width:14px;height:14px'; e.prepend(t); }
          const all = [...document.querySelectorAll('.ofl-bar > button, .ofl-st')].map((e) => e.getBoundingClientRect()).filter((r) => r.width);
          const back = document.querySelector('.ofl-bar > .ofl-ib')?.getBoundingClientRect();
          const nav = document.querySelector('.ofl-steps');
          const out = {
            past: past.slice(0, 5),
            on: on.top >= 0 && on.bottom <= innerHeight + 1,
            whole: !back || Math.abs(back.width - back.height) < .5,
            over: all.some((r, i) => i && r.left < all[i - 1].right - .5),
            out: nav.scrollWidth > nav.clientWidth + 1,
            side: all.at(-1).right <= innerWidth + .5,
            steps: steps.filter((e) => e.getClientRects().length).map((e) => [...e.querySelectorAll('span:not(.x-tick):not(.onb-vh)')].filter((x) => x.getClientRects().length).map((x) => x.textContent.trim()).join(' ')),
          };
          document.querySelectorAll('.x-tick').forEach((e) => e.remove());
          return out;
        })()`);
        const { steps, ...rest } = seen;
        assert.deepEqual(rest, { past: [], on: true, whole: true, over: false, out: false, side: true }, step);
        const names = { permissions: "Permissions 3 of 4", harnesses: "Connect 2 of 4", devices: "Phone 4 of 4" };
        assert.deepEqual(steps, width < 700 ? [names[step]] : ["Name", "Connect", "Permissions", "Phone"], step);
      }
    } finally {
      await app.close();
    }
  });
