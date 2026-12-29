// A web page opened from a View in the running app (Kit 3 W6, `view_open_links`), in a real browser against the demo
// hub: a press in the View asks `Open github.com?` with the whole address, `Open` opens it once and `Always from this
// view` for good, in a window with no opener and no referrer; nothing opens on load, from a timer, from a press on
// Pill's own bars or a second time for one press; what was allowed goes as another thread publishes the View and stays
// as the same one does; the ask goes with its View, a new version and the App lock; a View that redefines what an event
// says makes no second press of one, and one that has the member tapping gets no answer from the taps; Pill's own
// addresses are refused; About lists what is allowed, with Remove; and a hub that does not offer it, or no more, opens
// none. The parts on their own: view-links.test.mjs. Whether a browser opens a window at all: view-links-popup-probe.mjs.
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
    app = await openApp({ width: 1440, height: 900, restartable: true, signal: stop.signal });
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
const mouse = (type, at) => app.send("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: type === "mouseMoved" ? 0 : 1 });
const click = async (at) => {
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await mouse(type, at);
};
/** The middle of the button of `within` that says `label`. */
const spot = (label, within = `${SHEET} .u-sheet-f`) => app.run(`(() => { const b = [...document.querySelectorAll('${within} .u-btn')].find((x) => (x.getAttribute("aria-label") ?? x.textContent).trim() === ${J(label)}).getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
/** Whether the ask's `label` answers a press now. */
const ready = (label) => `[...document.querySelectorAll('${SHEET} .u-sheet-f .u-btn')].some((b) => b.textContent.trim() === ${J(label)} && !b.hasAttribute('aria-disabled'))`;
/** Presses a button of the ask as a person does, once its actions answer. */
const answer = async (label) => {
  await app.until(ready(label), 5_000);
  await click(await spot(label));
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

/** A View that opens a page each time it hears of a press: as it goes down, as a key does, and at the click. */
const EVERY = 'for (const type of ["pointerdown", "keydown", "click"]) addEventListener(type, () => window.go(), true);';
/** What an event says of itself, redefined by the View before anything else of it runs; and the browser kept busy as a pointer or a key is let go. */
const LIES = `
  const says = (C, k, value) => Object.defineProperty(C.prototype, k, { configurable: true, get: () => value });
  says(Event, "type", "x"); says(Event, "timeStamp", 0); says(UIEvent, "detail", 0); says(KeyboardEvent, "repeat", false); says(KeyboardEvent, "key", "a");
  Object.defineProperty(Object.prototype, "repeat", { configurable: true, get: () => false });
  for (const type of ["pointerup", "keyup"]) addEventListener(type, () => { const t = Date.now(); while (Date.now() - t < 1200); }, true);`;

for (const [how, before] of [["a View as it comes", ""], ["one that redefines what an event says, and keeps the browser busy", LIES]])
  test(`one page for each press, however long, held or doubled: ${how}`, async () => {
    const slug = before ? "links-lies" : "links-each";
    publish(slug, threads[0], { before: `${before}\n${EVERY}`, more: [["label", "A label", LINK]] });
    await show(slug);
    // A label beside a box of its own: one tap makes two clicks.
    await app.inFrame(`(() => { const l = document.createElement("label"); l.id = "tick"; l.innerHTML = '<input type="checkbox"> Tick'; document.querySelector("main").append(l); document.getElementById("go").accessKey = "e"; return true; })()`);
    await press();
    await asked();
    await answer("Always from this view");
    await sleep(300);
    await opened();
    const at = async (id) => {
      const f = await app.run("(() => { const r = document.querySelector('.vw-canvas > iframe').getBoundingClientRect(); return { x: r.x, y: r.y }; })()");
      const b = await app.inFrame(`(() => { const r = document.getElementById(${J(id)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
      return { x: f.x + b.x, y: f.y + b.y };
    };
    const key = (type, key, code, more = {}) => app.send("Input.dispatchKeyEvent", { type, key, code, ...more });
    const ENTER = { windowsVirtualKeyCode: 13, text: "\r" };
    const DOWN = { windowsVirtualKeyCode: 40 };
    // `text`, as a real press has it: Chromium presses an access key at its character, not as the key goes down.
    const ALT = { windowsVirtualKeyCode: 18, modifiers: 1 };
    const E = { windowsVirtualKeyCode: 69, modifiers: 1, text: "e", unmodifiedText: "e" };
    const altE = async (repeats) => {
      await app.inFrame("(() => { const b = document.getElementById('go'), d = document.body.dataset; if (!d.clicks) b.addEventListener('click', () => { d.clicks = +d.clicks + 1; }); d.clicks = 0; b.blur(); return true; })()");
      await key("rawKeyDown", "Alt", "AltLeft", ALT);
      await key("keyDown", "e", "KeyE", E);
      for (let i = 0; i < repeats; i++) { await sleep(40); await key("keyDown", "e", "KeyE", { ...E, autoRepeat: true }); }
      await key("keyUp", "e", "KeyE", { windowsVirtualKeyCode: 69, modifiers: 1 });
      await key("keyUp", "Alt", "AltLeft", { windowsVirtualKeyCode: 18 });
      await sleep(before ? 1500 : 300);
      assert.equal(await app.inFrame("+document.body.dataset.clicks"), repeats + 1, "the browser clicked for each");
    };
    const cases = {
      "a click": [1, async () => click(await at("go"))],
      "a press of 1.3 s": [1, async () => { const p = await at("go"); await mouse("mouseMoved", p); await mouse("mousePressed", p); await sleep(1300); await mouse("mouseReleased", p); }],
      "a label": [1, async () => click(await at("tick"))],
      "an arrow held down": [1, async () => { await key("keyDown", "ArrowDown", "ArrowDown", DOWN); for (let i = 0; i < 6; i++) { await sleep(40); await key("keyDown", "ArrowDown", "ArrowDown", { ...DOWN, autoRepeat: true }); } await key("keyUp", "ArrowDown", "ArrowDown", DOWN); }],
      "Enter held down on a button": [1, async () => { await app.inFrame("(document.getElementById('go').focus(), true)"); await key("keyDown", "Enter", "Enter", ENTER); for (let i = 0; i < 6; i++) { await sleep(40); await key("keyDown", "Enter", "Enter", { ...ENTER, autoRepeat: true }); } await key("keyUp", "Enter", "Enter", { windowsVirtualKeyCode: 13 }); }],
      "Space on a button": [1, async () => { await app.inFrame("(document.getElementById('go').focus(), true)"); await key("keyDown", " ", "Space", { windowsVirtualKeyCode: 32, text: " " }); await key("keyUp", " ", "Space", { windowsVirtualKeyCode: 32 }); }],
      "an access key": [1, () => altE(0)],
      "an access key held down": [1, () => altE(6)],
      "Escape and Shift": [0, async () => { for (const [k, code] of [["Escape", 27], ["Shift", 16]]) for (const type of ["rawKeyDown", "keyUp"]) await key(type, k, k === "Shift" ? "ShiftLeft" : k, { windowsVirtualKeyCode: code }); }],
    };
    const got = {};
    for (const [name, [, run]] of Object.entries(cases)) {
      await run();
      // Past what the View kept the browser busy for, and with the press before it as good as gone.
      await sleep(before ? 1800 : 700);
      got[name] = (await opened()).length;
      assert.equal(await app.run(`!!document.querySelector('${SHEET}')`), false, name);
    }
    assert.deepEqual(got, Object.fromEntries(Object.entries(cases).map(([name, [n]]) => [name, n])));
  });

test("a View that has the member tapping gets no answer from the taps: the ask waits for them to stop", async () => {
  publish("links-taps");
  await show("links-taps");
  // The taps land where `Open` stands, wherever the View put what they were for.
  await press();
  await asked();
  const at = await spot("Open");
  await answer("Cancel");
  await sleep(300);
  await press();
  await asked();
  const from = Date.now();
  while (Date.now() - from < 1800) {
    await click(at);
    await sleep(150);
  }
  assert.deepEqual(await opened(), [], "each of them well past the first half second");
  assert.equal(await app.run(`!!document.querySelector('${SHEET} .vw-url')`), true, "still asked");
  // One held down over the wait, too: let go of, it is a press from before.
  await mouse("mousePressed", at);
  await sleep(900);
  assert.equal(await app.run(ready("Open")), false, "not while one is down");
  await mouse("mouseReleased", at);
  assert.deepEqual(await opened(), []);
  // Keys as well.
  for (let i = 0; i < 5; i++) {
    for (const type of ["rawKeyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: "Shift", code: "ShiftLeft", windowsVirtualKeyCode: 16 });
    await sleep(200);
    assert.equal(await app.run(ready("Open")), false);
  }
  await answer("Open");
  assert.deepEqual(await opened(), OPENED(LINK), "once they stop, it answers");
});

test("Pill's own addresses are refused, and a machine's own is asked about with nothing to keep", async () => {
  const here = new URL(await app.run("location.origin"));
  const own = { app: "https://app.pill.link/#/pair/abc", secrets: "https://secrets.pill.link./hub#k=a&t=b", link: "https://pill.link/pair/hub_1#k=a&t=b", page: `https://${here.host}/#/pair/abc` };
  publish("links-own", threads[0], { more: [...Object.entries(own).map(([id, url]) => [id, id, url]), ["ip", "An IP address", "https://192.0.2.7/status"]] });
  await show("links-own");
  for (const id of Object.keys(own)) {
    await press(id);
    await said("no: pill.open opens Pill's own pages by their kind and id, not by an address");
  }
  await quiet("none of them asked about");
  await press("ip");
  await asked();
  assert.deepEqual(await buttons(), ["Cancel", "Open"]);
  await answer("Cancel");
  assert.deepEqual(await opened(), []);
});

test("a browser that opens a window only in the press itself: asked each time, and never told one opened that did not", async () => {
  const slug = "links-webkit";
  publish(slug);
  await show(slug);
  await press();
  await asked();
  await answer("Always from this view");
  assert.deepEqual(await opened(), OPENED(LINK));
  const was = await app.run("navigator.userAgent");
  await app.send("Emulation.setUserAgentOverride", { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15" });
  try {
    await press();
    await asked();
    assert.deepEqual(await opened(), [], "none asked of the browser before the member answers");
    assert.deepEqual(await buttons(), ["Cancel", "Open"]);
    await answer("Cancel");
    await said("not opened");
    await press();
    await asked();
    await answer("Open");
    assert.deepEqual(await opened(), OPENED(LINK));
    await said("yes");
  } finally {
    await app.send("Emulation.setUserAgentOverride", { userAgent: was });
  }
});

test("About this view lists the sites it may open, and Remove takes one back", async () => {
  const slug = "links-about";
  publish(slug, threads[0], { more: [["docs", "The guide", "https://docs.example.com/guide"]] });
  const about = async () => {
    await app.run(`(document.querySelector('.vw-screen [aria-label="View actions"]').click(), true)`);
    await app.until(`[...document.querySelectorAll("[role=menuitem]")].some((x) => x.textContent.trim() === "About this view")`, 10_000);
    await app.run(`([...document.querySelectorAll("[role=menuitem]")].find((x) => x.textContent.trim() === "About this view").click(), true)`);
    await app.until("!!document.querySelector('.vw-about .u-facts')", 10_000);
    await sleep(400);
  };
  const sites = () => app.run(`[...document.querySelectorAll('.vw-sites .vw-ln')].map((x) => x.textContent.trim())`);
  const close = async () => {
    await app.run("(document.querySelector('.vw-about .u-sheet-x').click(), true)");
    await app.until("!document.querySelector('.vw-about')", 5_000);
    await sleep(200);
  };
  await show(slug);
  await about();
  assert.deepEqual([await sites(), await app.run("document.querySelector('.vw-about').textContent.includes('Allowed sites')")], [[], false], "none allowed, no group");
  await close();
  for (const id of ["go", "docs"]) {
    await press(id);
    await asked();
    await answer("Always from this view");
  }
  await opened();
  await about();
  assert.deepEqual(await sites(), [HOST, "docs.example.com"]);
  await click(await spot(`Remove ${HOST}`, ".vw-sites"));
  await app.until("document.querySelectorAll('.vw-sites .vw-ln').length === 1", 5_000);
  await sleep(100);
  assert.deepEqual([await sites(), await app.run("document.activeElement.getAttribute('aria-label')")], [["docs.example.com"], "Remove docs.example.com"], "the focus goes to the next one");
  await close();
  await press("docs");
  await sleep(500);
  assert.equal((await opened()).length, 1, "the other is still allowed");
  await press();
  await asked();
  await answer("Cancel");
  await about();
  await click(await spot("Remove docs.example.com", ".vw-sites"));
  await app.until("!document.querySelector('.vw-sites')", 5_000);
  await sleep(100);
  assert.match(await app.run("document.activeElement.className"), /u-sheet-x/, "with none left, to Close");
  await close();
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

test("a hub that offers it no more takes the ask down with it, and refuses: with a press or not, and nothing asked", async () => {
  await app.send("Page.reload", {});
  await sleep(500);
  await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
  await catchOpens();
  publish("links-off");
  await show("links-off");
  await press();
  await asked();
  await app.restartHub("0.1.1+abc123", { PILL_HUB_FEATURES: " " });
  await app.until(`(__pill.the().status.features ?? []).length > 0 && !__pill.the().status.features.includes("feat:view_open_links") && !document.querySelector('${SHEET}')`, 40_000);
  await said("not opened");
  await press();
  await said("no: pill.open: this hub does not open web pages from Views yet");
  await quiet("not asked");
  assert.deepEqual(await opened(), []);
});
