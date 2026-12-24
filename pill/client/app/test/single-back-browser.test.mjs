// One Back at a time, in the browser (waves/active #53300, folding in #38479 and its Review 1 P2-1 and P2-3): on a desktop
// and an iPad the sidebar header's Back (`.sh-back`) or the pane's own, never both and never neither with a screen behind;
// New discussion with none of its own, the sidebar folded or not; an ask whose nav row is empty and gone keeps clear of a
// toast that stays, and its offline bar in the page's flow. A pop-out window has no sidebar, so its screens show their own
// once gone on from the one it was opened on. On a phone the list's head has no Back left of the lockup, a pushed screen's
// own header keeps its Back, and a root (the Inbox, Settings) has none (#62368). (The Assistant's focus after an approve is assistant.test.mjs's.)
// With SINGLE_BACK_SHOTS=<folder> it keeps a picture of each pop-out, Dark and Light.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { newThread, told } from "./deliverables-inline-seed.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const J = JSON.stringify;
// The demo's hub is a Stable one, which does not offer Inbox History: it is told to by name (`features.ts`).
process.env.PILL_DEMO_HUB_ENV = J({ PILL_HUB_FEATURES: "inbox_history" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const FINGER = [{ name: "hover", value: "none" }, { name: "any-hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-pointer", value: "coarse" }];
/** Nothing said over the browser's own mouse (`openApp({ hover: true })`). */
const MOUSE = [];

/** Every Back drawn now: the sidebar header's, and the pane's own. */
const BACKS = `(() => {
  const seen = (b) => { const r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(b).visibility !== 'hidden'; };
  const side = [...document.querySelectorAll('.app.r27 > .sh > .sh-back')].filter(seen).length;
  const pane = [...document.querySelectorAll('.app.r27 > :is(.main, .th) :is(.bk, .akv-bk, .ccback, .u-bar-back, .wk-back), .app.r27 > :is(.main, .th) .amh > .ib[aria-label^="Back"]')].filter(seen).length;
  return { side, pane };
})()`;

/** The sidebar header's own: every control inside it, none over another. */
const HEAD = `(() => {
  const sh = document.querySelector('.app.r27 > .sh'), box = sh.getBoundingClientRect();
  const kids = [...sh.children].map((c) => c.getBoundingClientRect()).filter((r) => r.width > 0).sort((a, b) => a.left - b.left);
  return { inside: kids.every((r) => r.left >= box.left - 1 && r.right <= box.right + 1), apart: kids.every((r, i) => !i || r.left >= kids[i - 1].right - 1) };
})()`;

async function size(app, width, height, finger) {
  await app.send("Emulation.setDeviceMetricsOverride", { width, height, screenWidth: width, screenHeight: height, deviceScaleFactor: 0, mobile: width <= 600 });
  await app.send("Emulation.setTouchEmulationEnabled", { enabled: finger, ...(finger ? { maxTouchPoints: 5 } : {}) });
  await app.send("Emulation.setEmulatedMedia", { features: finger ? FINGER : MOUSE });
}
let loads = 0;
/** The app loaded afresh at Home, its sidebar `col` wide where given: nothing behind it. */
async function fresh(app, { col = null } = {}) {
  await app.run(`(${col === null ? `localStorage.removeItem('pill.sidebar.width.v1')` : `localStorage.setItem('pill.sidebar.width.v1', ${J(String(col))})`}, localStorage.removeItem('pill.sidebar.collapsed.v1'), true)`);
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?single=${++loads}#/` });
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.app.r27 > .col')`, 40_000);
}
async function go(app, project, screen, ready) {
  await app.run(`__pill.go(${J({ project, screen })})`);
  await app.until(ready, 20_000).catch((e) => assert.fail(`${J(screen)} not drawn: ${e.message}`));
  await sleep(200);
}
async function fold(app, off) {
  if ((await app.run(`document.querySelector('.app.r27').classList.contains('sb-off')`)) === off) return;
  await app.run(`(document.activeElement?.blur?.(), window.dispatchEvent(new KeyboardEvent('keydown', { key: '\\\\', code: 'Backslash', metaKey: true, bubbles: true })), true)`);
  await app.until(`document.querySelector('.app.r27').classList.contains('sb-off') === ${off}`, 5_000);
  await sleep(250);
}
const openAskOf = (hub) => {
  const ask = rows(hub, "ask").find((a) => a.state === "open");
  assert.ok(ask, "an open ask in the demo");
  return ask;
};
const ASK_UP = `!!document.querySelector('.main.akv[data-ask] > .akv-a')`;

test("under a finger the sidebar's Back alone, at every column width: the narrowest too, and as the pointer changes", { timeout: 600_000 }, async (t) => {
  const app = await openApp({ width: 1366, height: 1024, hover: true, signal: t.signal });
  try {
    const ask = openAskOf(app.hub);
    const thread = rows(app.hub, "thread").find((t) => t.project === app.world.projects[0] && t.title && !t.parent && t.state !== "archived");
    assert.ok(thread, "a thread of the project's");
    // 1366 and 700 (Stage Manager): no gap, so the narrowest header (204px). 834: the tablet's gap.
    for (const [w, h, cols] of [[1366, 1024, [180, 219, 220, 240]], [700, 1000, [180, 219, 220]], [834, 1194, [180, 232]]]) {
      await size(app, w, h, true);
      for (const col of cols) {
        const at = `${w}px, a ${col}px column`;
        await fresh(app, { col });
        assert.equal(await app.run(`matchMedia('(pointer: coarse)').matches`), true, "a finger");
        // From Usage, never the Inbox: opened from there in a wide window an ask stands beside its list (`inboxSplit.ts`).
        await go(app, null, { kind: "usage" }, `location.hash.startsWith('#/usage')`);
        for (const [what, project, screen, ready] of [
          ["an ask", null, { kind: "needs", ask: ask.id }, ASK_UP],
          ["a thread", thread.project, { kind: "thread", id: thread.id }, `!!document.querySelector('.app.r27 > .th .thh')`],
          ["Settings' prices", null, { kind: "settings-page", area: "models", path: ["prices"] }, `!!document.querySelector('.us-page .u-bar')`],
        ]) {
          await go(app, project, screen, ready);
          assert.equal(await app.run(`Math.round(document.querySelector('.app.r27 > .col').getBoundingClientRect().width)`), col, `${at}: the column`);
          assert.deepEqual(await app.run(BACKS), { side: 1, pane: 0 }, `${at}, ${what}: one Back`);
          const head = await app.run(HEAD);
          assert.deepEqual(head, { inside: true, apart: true }, `${at}, ${what}: the header holds what it draws`);
        }
      }
    }
    // A trackpad attached, then let go, with no reload: still the header's alone.
    await size(app, 1366, 1024, true);
    await fresh(app, { col: 180 });
    await go(app, null, { kind: "needs", ask: ask.id }, ASK_UP);
    assert.deepEqual(await app.run(BACKS), { side: 1, pane: 0 }, "a finger, the narrowest column");
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: false });
    await app.send("Emulation.setEmulatedMedia", { features: MOUSE });
    await app.until(`!matchMedia('(pointer: coarse)').matches`, 5_000);
    await sleep(200);
    assert.deepEqual(await app.run(BACKS), { side: 1, pane: 0 }, "a trackpad attached");
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await app.send("Emulation.setEmulatedMedia", { features: FINGER });
    await app.until(`matchMedia('(pointer: coarse)').matches`, 5_000);
    await sleep(200);
    assert.deepEqual(await app.run(BACKS), { side: 1, pane: 0 }, "let go again");
  } finally {
    await app.close();
  }
});

for (const [name, width, height, finger] of [["desktop", 1440, 900, false], ["iPad on its side", 1024, 768, false], ["iPad", 834, 1194, true]]) {
  test(`${name} ${width}x${height}: New discussion has no Back of its own, the sidebar open or folded; Inbox history and an ask have theirs only folded or cold`, { timeout: 300_000 }, async (t) => {
    const app = await openApp({ width, height, hover: !finger, signal: t.signal });
    try {
      const ask = openAskOf(app.hub);
      await size(app, width, height, finger);
      await fresh(app);
      await go(app, null, { kind: "usage" }, `location.hash.startsWith('#/usage')`);
      for (const [project, title] of [[app.world.projects[0], "New discussion"], [null, "New thread"]]) {
        await go(app, project, { kind: "new" }, `document.querySelector('.th.fresh #nt-t')?.textContent === ${J(title)}`);
        assert.deepEqual(await app.run(BACKS), { side: 1, pane: 0 }, `${title}: the sidebar's alone`);
        await fold(app, true);
        assert.deepEqual(await app.run(BACKS), { side: 0, pane: 0 }, `${title}: none, the sidebar folded`);
        assert.equal(await app.run(`document.querySelectorAll('.th.fresh .thh .bk').length`), 0, `${title}: not in the page either`);
        await fold(app, false);
      }
      for (const [what, screen, ready] of [
        ["Inbox history", { kind: "needs", history: true }, `!!document.querySelector('.ih-page .u-bar')`],
        ["an ask", { kind: "needs", ask: ask.id }, ASK_UP],
      ]) {
        await go(app, null, { kind: "usage" }, `location.hash.startsWith('#/usage')`);
        await go(app, null, screen, ready);
        assert.deepEqual(await app.run(BACKS), { side: 1, pane: 0 }, `${what}: the sidebar's alone`);
        await fold(app, true);
        assert.deepEqual(await app.run(BACKS), { side: 0, pane: 1 }, `${what}: its own, the sidebar folded`);
        await fold(app, false);
        // Opened cold: nothing behind it, so no sidebar Back, and its own goes up to the Inbox.
        const hash = await app.run("location.hash");
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?single=${++loads}${hash}` });
        await app.until(`typeof __pill !== 'undefined' && ${ready}`, 40_000);
        await sleep(200);
        // (A wide window puts an ask opened cold beside the Inbox's list: it closes, with no Back to draw.)
        const listed = await app.run(`!!document.querySelector('.main.akn') && !!document.querySelector('.main.akv .akv-nav > .akv-x')`);
        assert.equal(listed, what === "an ask" && width >= 1240, `${what}: opened cold, beside the list`);
        assert.deepEqual(await app.run(BACKS), { side: 0, pane: listed ? 0 : 1 }, `${what}: its own, opened cold`);
      }
      // From the Inbox: in a wide window beside its list, closed there rather than gone back from; narrower, in its place.
      await go(app, null, { kind: "needs" }, `location.hash === '#/inbox' && !!document.querySelector('.main.akn')`);
      await go(app, null, { kind: "needs", ask: ask.id }, ASK_UP);
      const beside = await app.run(`({ list: !!document.querySelector('.main.akn'), close: document.querySelectorAll('.main.akv .akv-nav > .akv-x').length })`);
      assert.deepEqual(beside, width >= 1240 ? { list: true, close: 1 } : { list: false, close: 0 }, `an ask from the Inbox: ${J(beside)}`);
      assert.deepEqual(await app.run(BACKS), { side: 1, pane: 0 }, "an ask from the Inbox: no Back of its own");
    } finally {
      await app.close();
    }
  });
}

/** A toast that stays, as the update's is drawn (shell/Update.tsx). */
const UPDATE_READY = `(__pill.toast({ id: "update-ready", text: "Update ready", subtitle: "Version 9.9.9", icon: "i-dl", duration: 0, silent: true, data: { update: "ready" }, action: { label: "Reload", primary: true, keepOpen: true, run: () => {} } }), true)`;
/** The ask against its pane, the toast's deck, and its nav row and offline bar. */
const ASK_GEO = `(() => {
  const v = document.querySelector('.main.akv[data-ask]'); v.scrollTop = 0;
  const box = (e) => { if (!e) return null; const r = e.getBoundingClientRect(); return { top: Math.round(r.top * 10) / 10, bottom: Math.round(r.bottom * 10) / 10, height: Math.round(r.height * 10) / 10 }; };
  const cards = [...document.querySelectorAll('.u-toast-stack .u-toast-item:not([data-leaving]):not([data-tucked]) .u-toast-card')].map((c) => c.getBoundingClientRect().bottom);
  const off = [...document.querySelectorAll('.sy-off:not([hidden])')].find((e) => e.getBoundingClientRect().height > 0);
  return { pane: box(v), nav: box(v.querySelector(':scope > .akv-nav')), head: box(v.querySelector('.akv-a > .akv-h')), title: box(v.querySelector('.akv-a .akv-t')), deck: cards.length ? Math.round(Math.max(...cards) * 10) / 10 : null, lead: getComputedStyle(v).getPropertyValue('--akv-lead').trim(), off: off ? { ...box(off), fixed: getComputedStyle(off).position === 'fixed', inPane: off.parentElement === v } : null };
})()`;
/** `ASK_GEO` once it holds still. */
async function still(app) {
  let last = null;
  for (let i = 0; i < 40; i++) {
    const g = await app.run(ASK_GEO);
    if (J(g) === J(last)) return g;
    last = g;
    await sleep(150);
  }
  return last;
}

for (const [name, width, height, finger] of [["desktop", 1440, 900, false], ["iPad", 834, 1194, true]]) {
  test(`${name} ${width}x${height}: an ask with an empty nav takes no row, starts clear under a toast that stays, and keeps its offline bar in the page's flow`, { timeout: 300_000 }, async (t) => {
    const app = await openApp({ width, height, hover: !finger, signal: t.signal });
    try {
      const ask = openAskOf(app.hub);
      await size(app, width, height, finger);
      await fresh(app);
      // From a thread's card (no queue to step through): no keys, no stepper, and Back is the sidebar's.
      await app.run(`__pill.go({ project: null, screen: { kind: "needs", ask: ${J(ask.id)} } }, { via: "jump" })`);
      await app.until(ASK_UP, 20_000);
      await app.run(`document.fonts.ready.then(() => true)`);
      const rest = await still(app);
      assert.deepEqual(await app.run(BACKS), { side: 1, pane: 0 });
      assert.equal(rest.nav.height, 0, `no empty row: ${J(rest)}`);
      assert.equal(rest.lead, "12px", J(rest));
      assert.ok(Math.abs(rest.head.top - rest.pane.top - 12) <= 1, `the ask starts on the pane's own 12px: ${J(rest)}`);

      await app.run(UPDATE_READY);
      await app.until(`document.documentElement.dataset.uToastPersistent === '1'`, 5_000);
      await sleep(400);
      const under = await still(app);
      assert.ok(under.deck !== null && under.head.top - under.deck >= 11 && under.head.top - under.deck <= 36, `the ask starts 12px under the deck, never beneath it: ${J(under)}`);
      // The sidebar folded: the ask's own Back row is there again, and the ask as clear of the deck.
      await fold(app, true);
      const folded = await still(app);
      assert.ok(folded.nav.height >= (finger ? 44 : 32), `its Back's row: ${J(folded)}`);
      assert.notEqual(folded.lead, "12px", J(folded));
      assert.ok(folded.head.top - folded.deck >= 11 && folded.head.top - folded.deck <= 36, `under the deck with its row: ${J(folded)}`);
      await fold(app, false);
      await app.run(`(document.querySelector('.u-toast-item[data-toast="update-ready"] .u-toast-x')?.click(), true)`);

      // Offline: the bar in the page's flow over the ask, never fixed over its title.
      await app.run(`__pill.showSync({ phase: "offline", initial: false }).then(() => true)`);
      await app.until(`[...document.querySelectorAll('.sy-off:not([hidden])')].some((e) => e.getBoundingClientRect().height > 0)`, 8_000);
      const off = await still(app);
      assert.deepEqual([off.off.fixed, off.off.inPane], [false, true], `in the page's flow: ${J(off)}`);
      assert.ok(off.head.top >= off.off.bottom, `the ask under the bar, never beneath it: ${J(off)}`);
      await app.run(`__pill.showSync(null).then(() => true)`);
      await app.until(`(() => { const n = document.querySelector('.main.akv > .akv-nav'); return !document.querySelector('.main.akv > .sy-off') && n.getBoundingClientRect().height === 0; })()`, 8_000);
    } finally {
      await app.close();
    }
  });
}

test("a phone, 390x844: no Back left of the lockup on any list, whatever was opened before it; a pushed screen's own header keeps its Back, a root has none", { timeout: 300_000 }, async (t) => {
  const app = await openApp({ width: 390, height: 844, signal: t.signal });
  try {
    const project = app.world.projects[0];
    const ask = openAskOf(app.hub);
    const thread = rows(app.hub, "thread").find((t) => t.project === project && t.title && !t.parent && t.state !== "archived");
    await size(app, 390, 844, true);
    for (const mode of ["ink", "paper"]) {
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?single=${++loads}&mode=${mode}#/` });
      await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.app.r27.phn > .col')`, 40_000);
      const threadUp = `!!document.querySelector('.app.r27.phn:not(.side) > .th')`;
      for (const [what, at, screen, ready, pane] of [
        ["a thread", project, { kind: "thread", id: thread.id }, threadUp, 1],
        ["New discussion", project, { kind: "new" }, `!!document.querySelector('.th.fresh #nt-t')`, 1],
        ["Inbox", null, { kind: "needs" }, `!!document.querySelector('.main.mbi .u-bar')`, 0],
        ["an ask", null, { kind: "needs", ask: ask.id }, ASK_UP, 1],
        ["Settings", null, { kind: "settings-page" }, `!!document.querySelector('.us-root .u-bar')`, 0],
      ]) {
        await go(app, at, screen, ready);
        assert.deepEqual(await app.run(BACKS), { side: 0, pane }, `${mode}: ${what} ${pane ? "keeps its Back" : "is a root: no Back"}`);
        // The list opened from it: a root, nothing behind it.
        for (const list of [project, null]) {
          await go(app, list, { kind: "none" }, `!!document.querySelector('.app.r27.phn.side > .sh > .wmk')`);
          const head = await app.run(`(() => { const sh = document.querySelector('.app.r27 > .sh'); const kids = [...sh.children].filter((c) => c.getClientRects().length > 0); return { can: __pillRoute.canGoBackHistory(), back: document.querySelectorAll('.sh-back').length, first: kids[0]?.className ?? null, left: Math.round(sh.querySelector('.wmk').getBoundingClientRect().left) }; })()`);
          assert.deepEqual([head.can, head.back, head.first], [false, 0, "wmk"], `${mode}: the list after ${what}: ${J(head)}`);
        }
      }
    }
  } finally {
    await app.close();
  }
});

/** A real press and let go at the middle of `expr`'s element, the page's own hit test on it or inside it. */
async function press(app, expr) {
  await app.until(`!!(${expr})`, 20_000);
  await app.run(`((${expr}).scrollIntoView({ block: 'center' }), true)`);
  await sleep(300);
  const at = await app.run(`(() => { const e = ${expr}, r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2, on = document.elementFromPoint(x, y); return { x, y, on: !!on && (on === e || e.contains(on)), hit: on?.className ?? null }; })()`);
  assert.ok(at.on, `${expr} can be pressed: ${J(at)}`);
  await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y });
  for (const type of ["mousePressed", "mouseReleased"]) await app.send("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, button: "left", clickCount: 1 });
}
/** `hash` opened in a window of its own, as "Open in new window" does (`shell/popout.ts`), at the size it opens at. */
async function popOut(app, width, height, hash, ready) {
  await size(app, width, height, false);
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?single=${++loads}&popout=1${hash}` });
  await app.until(`typeof __pill !== 'undefined' && ${ready}`, 40_000);
  await sleep(300);
  assert.deepEqual(await app.run(`({ pop: document.querySelector('.app.r27').classList.contains('popout'), off: document.querySelector('.app.r27').classList.contains('sb-off'), head: !!document.querySelector('.app.r27 > .sh') })`), { pop: true, off: false, head: false }, "a pop-out: no sidebar, and none folded away");
}

const SHOTS = process.env.SINGLE_BACK_SHOTS ? resolve(process.env.SINGLE_BACK_SHOTS) : null;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
/** The pop-out as it stands, Dark then Light, left in Dark. */
async function picture(app, name) {
  if (!SHOTS) return;
  for (const [mode, word] of [["paper", "light"], ["ink", "dark"]]) {
    await app.run(`(document.querySelector('.pd').setAttribute('data-mode', ${J(mode)}), true)`);
    await sleep(300);
    await app.shot(join(SHOTS, `popout-${name}-${word}.png`));
  }
}

test("a pop-out window, which has no sidebar: none on the thread or ask it was opened on, then the screen's own Back, and it returns there", { timeout: 300_000 }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    const project = app.world.projects[0];
    // The demo's turn with a sub-agent's run in it ("Audit the summaries", `run_al1`).
    const id = await newThread(app.hub, project, "Popped out audit");
    await told(app.hub, id, "show me the action language");
    const HIT = `document.querySelector('.app.r27 > .th .mc[data-kind=subagent] > .mc-b > .mc-hit')`;
    await popOut(app, 880, 800, `#/p/${project}/t/${id}`, `!!${HIT}`);
    const home = await app.run("location.hash");
    assert.deepEqual(await app.run(BACKS), { side: 0, pane: 0 }, "the thread it was opened on: none");
    await picture(app, "thread");

    // A sub-agent's card opens its run in place.
    const RUN = `document.querySelector('.th-run #th-run-title')?.textContent === 'Audit the summaries'`;
    await press(app, HIT);
    await app.until(`location.hash.includes('/in/') && ${RUN}`, 15_000);
    await sleep(200);
    assert.deepEqual(await app.run(BACKS), { side: 0, pane: 1 }, "the run: its own");
    await picture(app, "thread-run");
    await press(app, `document.querySelector('.app.r27 > .th > .th-run > .bk')`);
    await app.until(`location.hash === ${J(home)} && !document.querySelector('.th-run')`, 15_000);
    await sleep(200);
    assert.deepEqual(await app.run(BACKS), { side: 0, pane: 0 }, "back on the thread: none");

    // A list, come to from Search: its own Back too.
    await go(app, null, { kind: "views" }, `location.hash.endsWith('/views') && !!document.querySelector('.app.r27 > .main .u-bar')`);
    assert.deepEqual(await app.run(BACKS), { side: 0, pane: 1 }, "a list: its own");
    await picture(app, "thread-views");
    await press(app, `document.querySelector('.app.r27 > .main .u-bar-back')`);
    await app.until(`location.hash === ${J(home)} && !!${HIT}`, 15_000);

    // An ask's own window: Open thread opens it in place, and Back returns to the ask.
    const ask = rows(app.hub, "ask").find((a) => a.state === "open" && a.thread);
    assert.ok(ask, "an open ask of a thread's in the demo");
    await popOut(app, 760, 820, `#/inbox/${ask.id}`, ASK_UP);
    const from = await app.run("location.hash");
    assert.deepEqual(await app.run(BACKS), { side: 0, pane: 0 }, "the ask it was opened on: none");
    await picture(app, "ask");
    await press(app, `[...document.querySelectorAll('.main.akv .ask-src')].find((b) => b.textContent.trim() === 'Open thread')`);
    await app.until(`location.hash.includes(${J(`/t/${ask.thread}`)}) && !!document.querySelector('.app.r27 > .th > .thh')`, 15_000);
    await sleep(200);
    assert.deepEqual(await app.run(BACKS), { side: 0, pane: 1 }, "its thread: its own");
    await picture(app, "ask-thread");
    await press(app, `document.querySelector('.app.r27 > .th > .thh > .bk')`);
    await app.until(`location.hash === ${J(from)} && ${ASK_UP}`, 15_000);
  } finally {
    await app.close();
  }
});
