// A web page opened from a View in the running app (Kit 3 W6, `view_open_links`), in a real browser against the demo
// hub: a press in the View asks `Open github.com?` with the whole address, `Open` opens it once and `Always from this
// view` for good, in a window with no opener and no referrer; nothing opens on load, from a timer, from a press on
// Pill's own bars or a second time for one press; what was allowed goes as another thread publishes the View and stays
// as the same one does; the ask goes with its View, a new version and the App lock; and a hub that does not offer it
// opens none. The parts on their own: view-links.test.mjs.
//
//   CHROME=… node --test test/view-links-browser.test.mjs   (needs pill/target/release/pill-hub and a vite build)

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";
import { cmd, rows } from "./deliverables-seed.mjs";
import { LINK, LONG_LINK, linksHtml, openLinks, pressLink } from "./view-links-seed.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const HOST = "github.com";
const SHEET = ".vw-ov-link";

let app;
let project;
let threads;
const stop = new AbortController();
before(async () => {
  const was = process.env.PILL_DEMO_HUB_ENV;
  process.env.PILL_DEMO_HUB_ENV = J({ PILL_HUB_FEATURES: "view_open_links" });
  try {
    app = await openApp({ width: 1440, height: 900, signal: stop.signal });
  } finally {
    if (was === undefined) delete process.env.PILL_DEMO_HUB_ENV;
    else process.env.PILL_DEMO_HUB_ENV = was;
  }
  await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 0, mobile: false });
  await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
  project = rows(app.hub, "project").find((p) => p.name === "Cobalt")?.id ?? rows(app.hub, "project")[0].id;
  threads = ["Builds the links View", "Helps with it"].map((title) => {
    cmd(app.hub, "thread.create", { project, title, harness: "claude-code" });
    return rows(app.hub, "thread").find((t) => t.title === title).id;
  });
  await catchOpens();
});
after(async () => {
  await app?.close();
  stop.abort();
});

/** Keeps each window the app opens rather than opening it: the press is not spent as a real one would spend it. */
const catchOpens = () => app.run(`(() => { window.__opened = []; window.open = (...a) => { window.__opened.push(a); return null; }; return true; })()`);
const opened = () => app.run("window.__opened.splice(0)");
const publish = (slug, thread = threads[0], extra = {}) => cmd(app.hub, "sidebar_page.upsert", { ...(thread ? {} : { project }), slug, title: "Links", icon: "git-pull-request", layout: "full", html: linksHtml(extra) }, thread ?? undefined);
const view = (slug) => rows(app.hub, "sidebar_page").find((r) => r.slug === slug && r.project === project);
const go = (screen) => app.run(`(__pill.go({ project: ${J(project)}, screen: ${J(screen)} }), true)`);
const show = (slug, word = null) => openLinks(app, project, slug, word);
const press = (id = "go", how) => pressLink(app, id, how);
const asked = () => app.until(`!!document.querySelector('${SHEET} .vw-url')`, 5_000);
const quiet = async (why) => {
  await sleep(500);
  assert.equal(await app.run(`!!document.querySelector('${SHEET}')`), false, why);
};
/** Presses a button of the ask as a person does, once its actions answer. */
const answer = async (label) => {
  await app.until(`[...document.querySelectorAll('${SHEET} .u-sheet-f .u-btn')].some((b) => b.textContent.trim() === ${J(label)} && !b.hasAttribute('aria-disabled'))`, 5_000);
  const r = await app.run(`(() => { const b = [...document.querySelectorAll('${SHEET} .u-sheet-f .u-btn')].find((x) => x.textContent.trim() === ${J(label)}).getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await app.send("Input.dispatchMouseEvent", { type, x: r.x, y: r.y, button: "left", clickCount: type === "mouseMoved" ? 0 : 1 });
  await app.until(`!document.querySelector('${SHEET} .vw-url')`, 5_000);
};
const buttons = () => app.run(`[...document.querySelectorAll('${SHEET} .u-sheet-f .u-btn')].map((b) => b.textContent.trim())`);
const said = async (want) => {
  for (let i = 0; i < 40; i++) {
    const v = await app.inFrame("document.body.dataset.said ?? ''");
    if (v !== "") return want === undefined ? v : assert.equal(v, want);
    await sleep(100);
  }
  assert.fail(`the View was told nothing (wanted ${want})`);
};
const OPENED = (url) => [[url, "_blank", "noopener,noreferrer"]];

test("a press in a View asks about the site, with its whole address, and Open opens it for once", async () => {
  publish("links-once");
  await show("links-once");
  await quiet("nothing on load");
  await said("no: pill.open: expected a tap or a key press in the View behind each web page it opens");
  await press();
  await asked();
  const s = await app.run(`(() => { const e = document.querySelector('${SHEET}'); return { title: e.querySelector('h2').textContent, url: e.querySelector('.vw-url').textContent, strong: e.querySelector('.vw-url b').textContent, focus: document.activeElement.className }; })()`);
  assert.deepEqual([s.title, s.url, s.strong], [`Open ${HOST}?`, LINK, HOST]);
  assert.match(s.focus, /u-sheet-x/, "the focus starts on Close, never on an answer");
  assert.deepEqual(await buttons(), ["Cancel", "Always from this view", "Open"]);
  // A press meant for what was there before (a double click) answers nothing.
  await app.run(`([...document.querySelectorAll('${SHEET} .u-sheet-f .u-btn')].at(-1).click(), true)`);
  assert.deepEqual(await opened(), []);
  await answer("Open");
  assert.deepEqual(await opened(), OPENED(LINK));
  await said("yes");
  // For once: asked again. Cancel, Escape and Close open nothing.
  for (const end of [() => answer("Cancel"), async () => { for (const type of ["keyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }); }, () => app.run(`(document.querySelector('${SHEET} .u-sheet-x').click(), true)`)]) {
    await press();
    await asked();
    await end();
    await said("not opened");
    assert.deepEqual(await opened(), []);
    await sleep(300);
  }
});

test("a View opens nothing by itself: from a timer, behind a press on Pill's own bars, or twice for one press", async () => {
  publish("links-alone");
  await show("links-alone");
  await press();
  await asked();
  await answer("Always from this view");
  assert.deepEqual(await opened(), OPENED(LINK));
  const NO = "no: pill.open: expected a tap or a key press in the View behind each web page it opens";
  // The press that answered counts as under way for the browser, and so does one on the app's bar: neither is the View's.
  await app.inFrame("(delete document.body.dataset.said, window.go(), true)");
  await said(NO);
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await app.send("Input.dispatchMouseEvent", { type, x: 700, y: 22, button: "left", clickCount: type === "mouseMoved" ? 0 : 1 });
  assert.equal(await app.run("navigator.userActivation.isActive"), true);
  await app.inFrame("(delete document.body.dataset.said, window.go(), true)");
  await said(NO);
  // A script's own click, and three opens for one press.
  await app.inFrame("(delete document.body.dataset.said, document.getElementById('go').click(), true)");
  await said(NO);
  assert.deepEqual(await opened(), []);
  await press("three");
  await sleep(500);
  assert.deepEqual(await opened(), OPENED(LINK), "one page for one press");
  // From the keyboard, a press as any other.
  await app.inFrame("(document.getElementById('go').focus(), true)");
  await press("go", "key");
  await sleep(500);
  assert.deepEqual(await opened(), OPENED(LINK));
  // Addresses it may not name, each with a press behind it.
  for (const id of ["http", "script", "creds"]) {
    await press(id);
    const why = await said();
    assert.match(why, /^no: pill\.open: expected `id` as an https:\/\/ address/, id);
  }
  await quiet("none of them asked about");
  assert.deepEqual(await opened(), []);
});

test("Always from this view holds while the same author publishes it, and goes with anyone else's version", async () => {
  const slug = "links-author";
  publish(slug);
  const since = () => view(slug).author.since;
  assert.equal(since(), 1);
  await show(slug);
  await press();
  await asked();
  await answer("Always from this view");
  assert.deepEqual(await opened(), OPENED(LINK));
  // The same thread's next version: opened with no question.
  publish(slug, threads[0], { word: "Second" });
  assert.deepEqual([view(slug).version, since()], [2, 1]);
  await show(slug, "Second");
  await press();
  await sleep(500);
  assert.deepEqual(await opened(), OPENED(LINK), "kept");
  await quiet("not asked");
  // Another thread's: asked again.
  publish(slug, threads[1], { word: "Third" });
  assert.deepEqual([view(slug).version, since()], [3, 3]);
  await show(slug, "Third");
  await press();
  await asked();
  assert.deepEqual(await opened(), []);
  await answer("Cancel");
  // And as the first one publishes again, or the member brings its version back: what was allowed stays gone.
  publish(slug, threads[0], { word: "Fourth" });
  await show(slug, "Fourth");
  await press();
  await asked();
  await answer("Cancel");
  cmd(app.hub, "sidebar_page.revert", { page: view(slug).id, version: 2 });
  await show(slug, "Second");
  await press();
  await asked();
  await answer("Cancel");
  assert.deepEqual(await opened(), []);
  // One nobody is known to publish: asked each time, with nothing to keep.
  await app.run(`(() => { const p = __pill.the(); const bare = (r) => (r ? { ...r, author: undefined } : r); window.__wr = p.watchRow; window.__r = p.row; p.watchRow = (k, key, fn) => window.__wr.call(p, k, key, k === "sidebar_page" ? (r, ...m) => fn(bare(r), ...m) : fn); p.row = (k, key) => (k === "sidebar_page" ? bare(window.__r.call(p, k, key)) : window.__r.call(p, k, key)); return true; })()`);
  try {
    await show(slug, "Second");
    await press();
    await asked();
    assert.deepEqual(await buttons(), ["Cancel", "Open"]);
    await answer("Open");
    assert.deepEqual(await opened(), OPENED(LINK));
  } finally {
    await app.run("(() => { const p = __pill.the(); p.watchRow = window.__wr; p.row = window.__r; return true; })()");
  }
});

test("the ask goes with its View: a route change, another screen and a new version", async () => {
  const slug = "links-moves";
  publish(slug);
  const gone = () => app.until(`!document.querySelector('${SHEET}')`, 10_000);
  await show(slug);
  await press();
  await asked();
  await app.inFrame(`(pill.route.set({ tab: "files" }), true)`);
  await gone();
  await said("not opened");
  await press();
  await asked();
  await go({ kind: "views" });
  await gone();
  await show(slug);
  await press();
  await asked();
  publish(slug, threads[0], { word: "Next" });
  await app.until(`(() => { const f = document.querySelector('.vw-stage[data-state=ready] .vw-canvas > iframe'); return !!f && __pillFrameDoc(f).includes('<p>Next</p>'); })()`, 20_000);
  await gone();
  assert.deepEqual(await opened(), []);
});

test("a long address is shown whole at every size: wrapped, scrolled, never past the sheet's side", async () => {
  publish("links-long");
  try {
    for (const [name, width, height] of [["desktop", 1440, 900], ["tablet", 834, 1194], ["phone", 390, 844]]) {
      await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: name === "phone" });
      await app.send("Page.reload", {});
      await sleep(500);
      await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
      await catchOpens();
      await show("links-long");
      await press("long");
      await asked();
      await sleep(400);
      const m = await app.run(`(() => {
        const e = document.querySelector('${SHEET}'), u = e.querySelector('.vw-url'), h = e.querySelector('h2');
        const box = (x) => x.getBoundingClientRect();
        return { url: u.textContent, over: u.scrollWidth - u.clientWidth, scrolls: u.scrollHeight > u.clientHeight, title: h.textContent, cut: h.scrollWidth - h.clientWidth, tall: h.scrollHeight - h.clientHeight,
          foot: [...e.querySelectorAll('.u-sheet-f .u-btn')].every((b) => box(b).left >= box(e).left && box(b).right <= box(e).right && box(b).bottom <= innerHeight), clip: getComputedStyle(h).textOverflow, joined: getComputedStyle(u).fontVariantLigatures, inside: box(e).left >= 0 && box(e).right <= innerWidth && box(e).top >= 0 };
      })()`);
      assert.equal(m.url, LONG_LINK, name);
      assert.equal(m.title, `Open ${new URL(LONG_LINK).host}?`, name);
      assert.ok(m.over <= 0 && m.cut <= 0 && m.tall <= 1 && m.scrolls && m.foot && m.inside && m.clip === "clip" && m.joined === "none", `${name}: ${J({ ...m, url: undefined })}`);
      await answer("Cancel");
    }
  } finally {
    await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 0, mobile: false });
  }
});

test("the browser itself: a page opens in a window of its own, from Open and with no question after", async () => {
  publish("links-real");
  await app.send("Page.reload", {});
  await sleep(500);
  await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
  const pages = async () => (await app.cdp("Target.getTargets", {})).targetInfos.filter((t) => t.type === "page");
  const was = (await pages()).length;
  const next = async (n) => {
    for (let i = 0; i < 50 && (await pages()).length < was + n; i++) await sleep(100);
    const now = await pages();
    assert.equal(now.length, was + n, J(now.map((t) => t.url)));
    assert.ok(now.every((t) => t.canAccessOpener === false), J(now));
    await app.send("Page.bringToFront", {});
  };
  // What the check below tells apart (`openerId` alone names whatever opened a window, `noopener` or not): a window opened
  // plainly can reach the app.
  await app.send("Runtime.evaluate", { expression: "!!window.open('about:blank')", userGesture: true });
  let plain;
  for (let i = 0; i < 50 && !(plain = (await pages()).find((t) => t.canAccessOpener)); i++) await sleep(100);
  assert.ok(plain, "a plain window can reach its opener");
  await app.cdp("Target.closeTarget", { targetId: plain.targetId });
  for (let i = 0; i < 50 && (await pages()).length > was; i++) await sleep(100);
  await show("links-real");
  await press();
  await asked();
  await answer("Always from this view");
  await next(1);
  await show("links-real");
  await press();
  await next(2);
});

test("a hub that does not offer it: refused, with a press or not, and nothing asked", async () => {
  await app.close();
  app = await openApp({ width: 1440, height: 900, signal: stop.signal });
  await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 0, mobile: false });
  await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
  project = rows(app.hub, "project")[0].id;
  await catchOpens();
  publish("links-off", null);
  await show("links-off");
  await press();
  await said("no: pill.open: this hub does not open web pages from Views yet");
  await quiet("not asked");
  assert.deepEqual(await opened(), []);
});
