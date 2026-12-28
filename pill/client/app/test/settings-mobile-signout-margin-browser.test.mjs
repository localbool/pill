// "Disconnect & sign out this device" on Settings, General stands 32px under About on the phone, and the rule that does
// it (design/settings-next.css, S12) lays out nothing else. In the live app on the realistic seed:
//
//   - on the phone the button stands 32px under About, clear of the dock at the page's end, and still opens its confirm;
//   - General on the desk and on an iPad, and this device's own page on any of them, are laid out alike with the rule
//     and without it, every element of the page.
//
//   CHROME=/path/to/chrome node --test test/settings-mobile-signout-margin-browser.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp, PHONE_MAX } from "./browser.mjs";

const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const MINUTES = 60_000;

const PHONE = { name: "phone", width: 390, height: 844, finger: true, safe: 34 };
const DESK = { name: "desktop", width: 1440, height: 900, finger: false };
const IPAD = { name: "iPad upright", width: 834, height: 1194, finger: true, safe: 20 };
const IPAD_WIDE = { name: "iPad sideways", width: 1194, height: 834, finger: true, safe: 20 };
const GENERAL = "#/settings/general";
const here = (me) => `#/settings/devices/${me}`;

const SIGN_OUT = `document.querySelector('.us-page [data-sign-out-here] button')`;

/** Every style rule of the page that names the button's block, those inside a layer or a media query too. */
const RULES = `(() => {
  const walk = (rules) => [...rules].flatMap((r) => [...(r.selectorText?.includes('data-sign-out-here') ? [r] : []), ...(r.cssRules ? walk(r.cssRules) : [])]);
  return [...document.styleSheets].flatMap((s) => { try { return walk(s.cssRules); } catch { return []; } });
})()`;

/** The page laid out with the rule and, in the same task, without it: what moved, and how much longer it makes the page. */
const COMPARED = `(() => {
  const [rule] = ${RULES};
  const pane = document.querySelector('.main.us-main'), block = pane.querySelector('[data-sign-out-here]');
  const all = [pane, ...pane.querySelectorAll('*')];
  const look = () => ({ boxes: all.map((e) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].join(); }), holds: pane.scrollHeight, top: block.getBoundingClientRect().top });
  const had = rule.style.marginTop;
  const on = look();
  rule.style.marginTop = '';
  const off = look();
  rule.style.marginTop = had;
  const before = all.filter((e) => block.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_PRECEDING && !e.contains(block));
  return {
    parts: all.length, moved: on.boxes.filter((b, i) => b !== off.boxes[i]).length,
    movedBefore: before.filter((e) => on.boxes[all.indexOf(e)] !== off.boxes[all.indexOf(e)]).length,
    by: on.top - off.top, longer: on.holds - off.holds,
  };
})()`;

const MEASURE = `(() => {
  const r1 = (n) => Math.round(n * 10) / 10;
  const pane = document.querySelector('.main.us-main'), block = pane.querySelector('[data-sign-out-here]'), button = block.querySelector('button');
  const b = button.getBoundingClientRect(), dock = document.querySelector('.u-dock')?.getBoundingClientRect();
  return {
    margin: getComputedStyle(block).marginTop, inGeneral: block.parentElement.matches('.us-col'),
    before: block.previousElementSibling.getAttribute('data-sec-name'), over: r1(b.top - block.previousElementSibling.getBoundingClientRect().bottom),
    dock: dock && dock.height ? r1(dock.top - b.bottom) : null,
    hit: button.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)),
  };
})()`;

let loads = 0;
/** The page at `hash`, by `localhost`: at 127.0.0.1 it is the desktop app's own window, which offers no signing out. */
async function open(app, v, hash) {
  const phone = v.width <= PHONE_MAX;
  await app.send("Emulation.setDeviceMetricsOverride", { width: v.width, height: v.height, deviceScaleFactor: 0, mobile: phone });
  await app.send("Emulation.setTouchEmulationEnabled", v.finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  await app.send("Page.navigate", { url: `http://localhost:${app.port}/?margin=${++loads}${hash}` });
  await app.until(`location.search.includes('margin=${loads}') && typeof __pill !== 'undefined' && __pill.the().status?.caughtUp === true && document.documentElement.dataset.uAt === ${J(phone ? "phone" : "desk")} && !!${SIGN_OUT}`, 45_000);
  assert.equal(await app.run(`matchMedia('(pointer: coarse)').matches`), v.finger, `${v.name}: the pointer it was given`);
  // The home indicator's room, as the device's `env(safe-area-inset-bottom)` gives it.
  if (v.safe) await app.run(`(document.documentElement.style.setProperty('--u-safe-b', '${v.safe}px'), true)`);
  await still(app);
}
/** Until two looks, 150 ms apart, find the button in the same place. */
async function still(app) {
  let last;
  for (let i = 0; i < 60; i++) {
    const now = await app.run(`(() => { const p = document.querySelector('.main.us-main'); return [${SIGN_OUT}.getBoundingClientRect().top, p.scrollHeight, p.clientHeight].join(); })()`);
    if (now === last) return;
    last = now;
    await wait(150);
  }
  throw new Error("the page never came to rest");
}

test("on the phone, General's sign-out button stands 32px under About and opens its confirm", { timeout: 4 * MINUTES }, async (t) => {
  const app = await openApp({ realistic: true, signal: t.signal });
  try {
    await app.until(`__pill.the().status?.device`, 30_000);
    await open(app, PHONE, GENERAL);
    const m = await app.run(MEASURE);
    assert.ok(m.inGeneral && m.before === "About", `the column's last part, after About: ${J(m)}`);
    assert.equal(m.margin, "32px");
    assert.ok(Math.abs(m.over - 32) <= 0.5, `32 between About and the button: ${J(m)}`);
    // The rule moves the button alone: nothing over it, and the page is longer by as much.
    const c = await app.run(COMPARED);
    assert.deepEqual([c.by, c.longer, c.movedBefore], [32, 32, 0], J(c));

    // At the page's end it is whole, clear of the dock and under the finger.
    await app.run(`(() => { const p = document.querySelector('.main.us-main'); p.scrollTop = p.scrollHeight; return true; })()`);
    await still(app);
    const end = await app.run(MEASURE);
    assert.ok(end.dock !== null && end.dock >= 24 && end.hit, `clear of the dock: ${J(end)}`);
    await app.run(`(${SIGN_OUT}.click(), true)`);
    await app.until(`!!document.querySelector('.u-confirm')`, 5_000);
    assert.match(await app.run(`document.querySelector('.u-confirm').textContent`), /Sign out this device\?/);
    await app.run(`([...document.querySelectorAll('.u-confirm button')].find((b) => b.textContent.trim() === 'Cancel').click(), true)`);
    await app.until(`!document.querySelector('.u-confirm')`, 5_000);
  } finally {
    await app.close();
  }
});

test("the rule lays out nothing on the desk, on an iPad or on this device's own page", { timeout: 6 * MINUTES }, async (t) => {
  const app = await openApp({ realistic: true, signal: t.signal });
  try {
    const me = await app.until(`__pill.the().status?.device`, 30_000);
    for (const [v, hash] of [
      [DESK, GENERAL],
      [IPAD, GENERAL],
      [IPAD_WIDE, GENERAL],
      [PHONE, here(me)],
      [DESK, here(me)],
      [IPAD, here(me)],
    ]) {
      const what = `${v.name}, ${hash === GENERAL ? "General" : "This device"}`;
      await open(app, v, hash);
      const rules = await app.run(`${RULES}.map((r) => [r.selectorText, r.style.cssText])`);
      assert.deepEqual(rules, [['html[data-u-at="phone"] .us-page .us-col > [data-sign-out-here]', "margin-top: 32px;"]], `${what}: the one rule that names it`);
      const c = await app.run(COMPARED);
      assert.ok(c.parts > 20, `${what}: a page to compare: ${J(c)}`);
      assert.deepEqual([c.moved, c.by, c.longer], [0, 0, 0], `${what}: ${J(c)}`);
      // This device's page on the phone keeps the room it had, from settings-surfaces.css.
      if (v === PHONE) assert.equal((await app.run(MEASURE)).margin, "32px", what);
    }
  } finally {
    await app.close();
  }
});
