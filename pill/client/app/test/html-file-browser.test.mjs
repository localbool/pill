// A web page an agent wrote as a file (`index.html`, everything on it drawn by its own script), opened in the app in a
// real browser (waves/active #61110, itm_01MAJJ3MWJ), in Files, beside a thread and Expanded, at a desktop's, an iPad
// upright's and a phone's size, Dark and Light:
//
// - Preview draws it and it works (its state, its form, its buttons), never a blank page; and nothing in its frame
//   reaches the app, its storage, its cookies, the network, the window above or a window of its own.
// - Source scrolls to its last line and to the end of its longest, by the wheel, a finger and the keyboard. Only real
//   input is sent: a box under `overflow:hidden` still takes a `scrollTop` a script sets, so setting one proves nothing.
// - Download saves the file as it is, byte for byte, and the browser opens it from disk; the hub's own address for it
//   never draws it.
//
// Needs `target/release/pill-hub` and a Chrome. Pictures go to `HTML_FILE_SHOTS` (default: a scratch folder).

import { test } from "node:test";
import assert from "node:assert/strict";
import { createSocket } from "node:dgram";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { networkInterfaces, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PROTOTYPE, SHOWN } from "./html-file-fixture.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SURFACE = "section.dlv:not([data-placement=inline])";
const TOOL = (name) => `[...document.querySelectorAll('${SURFACE} .dla-page-tools button')].find((b) => (b.textContent.trim() || b.getAttribute('aria-label')) === ${J(name)})`;
const SIZES = [
  ["desktop", 1440, 900, false],
  ["tablet", 834, 1194, true],
  ["phone", 390, 844, true],
];

/** The page's script ran in one of the view's frames (each a process of its own): what `expression` says there. */
async function inPage(app, expression) {
  const { targetInfos } = await app.cdp("Target.getTargets", {});
  for (const t of targetInfos.filter((x) => x.type === "iframe" && x.url.includes("/sandbox/frame"))) {
    try {
      const { sessionId } = await app.cdp("Target.attachToTarget", { targetId: t.targetId, flatten: true });
      const r = await app.cdp("Runtime.evaluate", { expression: `document.getElementById('feed') ? (${expression}) : undefined`, returnByValue: true, awaitPromise: true }, sessionId);
      await app.cdp("Target.detachFromTarget", { sessionId }).catch(() => {});
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      if (r.result?.value !== undefined) return r.result.value;
    } catch (e) {
      if (!/No (target|session)|Session with given id|closed/i.test(e.message)) throw e;
    }
  }
  return undefined;
}
async function inPageUntil(app, expression, why) {
  let last;
  for (let i = 0; i < 80; i++) {
    last = await inPage(app, expression);
    if (last) return last;
    await sleep(250);
  }
  assert.fail(`${why}: ${J(last)}`);
}

async function size(app, w, h, touch) {
  await app.send("Emulation.setTouchEmulationEnabled", touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  await app.send("Emulation.setEmulatedMedia", { features: touch ? [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] : [] });
  await app.send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 0, mobile: w <= 600 });
}
async function open(app, mode, place) {
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}&at=${Math.random()}` });
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col')`, 30_000);
  await app.run(`__pill.go(${J(place)})`);
}

/** Where the lines stand: the box they scroll in, and the drawn lines' own sideways scroll (in the diff view's shadow root). */
const LINES = `(() => {
  const h = document.querySelector('${SURFACE} .dla-code-host'), c = h.querySelector('diffs-container')?.shadowRoot?.querySelector('[data-code]') ?? h.querySelector('[data-code]');
  const r = h.getBoundingClientRect(), last = [...c.querySelectorAll('[data-line]')].at(-1).getBoundingClientRect();
  return { top: Math.round(h.scrollTop), end: h.scrollHeight - h.clientHeight, left: Math.round(c.scrollLeft), far: c.scrollWidth - c.clientWidth, overflow: getComputedStyle(h).overflowY, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + Math.min(r.height, innerHeight - r.top) / 2), lastSeen: last.bottom <= r.bottom + 1 && last.top >= r.top };
})()`;
/** Lets a scroll come to rest, then where the lines stand. */
async function rested(app) {
  let was = "";
  for (let i = 0; i < 40; i++) {
    await sleep(100);
    const now = await app.run(LINES);
    if (J(now) === was) return now;
    was = J(now);
  }
  return app.run(LINES);
}
const wheel = async (app, at, deltaX, deltaY) => {
  await app.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: at.x, y: at.y, deltaX, deltaY });
  return rested(app);
};
/** A finger pressed at the middle of the lines, dragged by (dx, dy) and lifted. */
const drag = async (app, at, dx, dy) => {
  const point = (k) => [{ x: Math.round(at.x + dx * (k - 0.5)), y: Math.round(at.y + dy * (k - 0.5)) }];
  await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: point(0) });
  for (let i = 1; i <= 12; i++) {
    await app.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: point(i / 12) });
    await sleep(16);
  }
  await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  return rested(app);
};
const KEYS = { ArrowDown: 40, ArrowRight: 39, End: 35, Home: 36 };
const key = async (app, name) => {
  for (const type of ["rawKeyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: name, code: name, windowsVirtualKeyCode: KEYS[name] });
  return rested(app);
};

/** Source shown, then read to its last line and along its longest, as a person at this size would. */
async function readsSource(app, name, touch, shot) {
  await app.run(`(${TOOL("Source")}.click(), true)`);
  await app.until(`(() => { const h = document.querySelector('${SURFACE} .dla-code-host'); return !!h && !h.querySelector('pre.fvt') && !!(h.querySelector('diffs-container')?.shadowRoot ?? h).querySelector('[data-line]'); })()`, 20_000);
  let at = await rested(app);
  console.log(`${name} source ${J(at)}`);
  assert.ok(at.end > 2_000 && at.far > 200, `${name}: longer and wider than its box: ${J(at)}`);
  assert.equal(at.top, 0);
  const by = touch ? (dx, dy) => drag(app, at, -dx, -dy) : (dx, dy) => wheel(app, at, dx, dy);
  at = await by(0, 300);
  assert.ok(at.top > 100, `${name}: ${touch ? "a finger" : "the wheel"} scrolls down: ${J(at)}`);
  at = await by(200, 0);
  assert.ok(at.left > 60, `${name}: and sideways: ${J(at)}`);
  if (shot) await app.shot(shot);
  for (let i = 0; i < 80 && at.top < at.end - 1; i++) at = await by(0, touch ? 500 : 2_000);
  assert.ok(at.top >= at.end - 1 && at.lastSeen, `${name}: down to its last line, whole: ${J(at)}`);
  if (touch) return;
  await app.run(`(document.querySelector('${SURFACE} .dla-code-host').focus(), true)`);
  at = await key(app, "Home");
  assert.equal(at.top, 0, `${name}: Home: ${J(at)}`);
  at = await key(app, "ArrowDown");
  assert.ok(at.top > 0, `${name}: Down: ${J(at)}`);
  const left = at.left;
  at = await key(app, "ArrowRight");
  assert.ok(at.left > left, `${name}: Right: ${J(at)}`);
  at = await key(app, "End");
  assert.ok(at.top >= at.end - 1, `${name}: End: ${J(at)}`);
}

/** Preview draws the page: its own script's posts, on its own ground, in the view's one frame. */
async function drawsPage(app, name) {
  await app.until(`!!document.querySelector('${SURFACE} .dla-html-live iframe.vfr')`, 30_000);
  const page = await inPageUntil(app, `document.querySelectorAll('#feed article').length >= ${SHOWN} && { posts: document.querySelectorAll('#feed article').length, seen: document.querySelector('#feed article').getBoundingClientRect().height > 40, ground: getComputedStyle(document.documentElement).backgroundColor, ink: getComputedStyle(document.querySelector('#feed article p')).color, over: getComputedStyle(document.body).backgroundColor, rem: getComputedStyle(document.documentElement).fontSize }`, `${name}: its script drew it`);
  assert.deepEqual(page, { posts: SHOWN, seen: true, ground: "rgb(251, 247, 240)", ink: "rgb(0, 0, 0)", over: "rgba(0, 0, 0, 0)", rem: "16px" }, `${name}: as a browser draws it`);
  const frame = await app.run(`(() => { const s = document.querySelector('${SURFACE}'), f = [...s.querySelectorAll('iframe')], r = f[0].getBoundingClientRect(); return { frames: f.length, sandbox: f[0].getAttribute('sandbox'), referrer: f[0].getAttribute('referrerpolicy'), srcdoc: f[0].hasAttribute('srcdoc'), big: r.width > 300 && r.height > 300, words: s.innerText }; })()`);
  assert.deepEqual({ ...frame, words: undefined }, { frames: 1, sandbox: "allow-scripts", referrer: "no-referrer", srcdoc: false, big: true, words: undefined }, name);
  assert.doesNotMatch(frame.words, /tried to open another page|couldn’t be loaded|linked from other files/i, name);
}

const skip = !existsSync(HUB) && "needs target/release/pill-hub";

test("an agent's index.html: Preview works and Source scrolls, in Files, beside a thread and Expanded, at every size", { skip, timeout: 600_000 }, async (t) => {
  const { openApp } = await import("./browser.mjs");
  const { rows, seedTextDeliverable } = await import("./deliverables-seed.mjs");
  const shots = process.env.HTML_FILE_SHOTS || mkdtempSync(join(tmpdir(), "html-file-shots-"));
  mkdirSync(shots, { recursive: true });
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  await app.listen();
  try {
    const node = rows(app.hub, "node").find((n) => /studio/i.test(String(n.name ?? "")));
    const path = join(dirname(app.hub), "files", "Film", "index.html");
    writeFileSync(path, PROTOTYPE);
    const { project, thread, deliverable } = seedTextDeliverable(app.hub, { name: "index.html", mime: "text/html", text: PROTOTYPE });
    for (const [name, w, h, touch] of SIZES) {
      await size(app, w, h, touch);
      for (const [look, mode] of [["dark", "ink"], ["light", "paper"]]) {
        await open(app, mode, { project: null, screen: { kind: "files", node: node.id, path } });
        await drawsPage(app, `${name} ${look} Files`);
        await sleep(400);
        await app.shot(join(shots, `${name}-${look}-files-preview.png`));
        await readsSource(app, `${name} ${look} Files`, touch, join(shots, `${name}-${look}-files-source.png`));
      }
      await open(app, "ink", { project, screen: { kind: "deliverable", id: deliverable } });
      await drawsPage(app, `${name} Expanded`);
      await sleep(400);
      await app.shot(join(shots, `${name}-dark-expanded-preview.png`));
      await readsSource(app, `${name} Expanded`, touch, join(shots, `${name}-dark-expanded-source.png`));
      // A phone has no panel beside its thread: the file there is the screen Expanded is.
      if (name === "phone") continue;
      await open(app, "ink", { project, screen: { kind: "thread", id: thread } });
      const card = `document.querySelector('.dlc[data-deliverable=${J(deliverable)}]')`;
      await app.until(`!!${card}`, 30_000);
      await app.run(`(() => { const c = ${card}; (c.querySelector('.dlc-crop') ?? c.querySelector('.dlc-act') ?? c).click(); return true; })()`);
      await app.until(`!!document.querySelector('section.dlv[data-placement=panel], section.dlv[data-placement=fullpage]')`, 20_000);
      await drawsPage(app, `${name} beside`);
      await sleep(400);
      await app.shot(join(shots, `${name}-dark-panel-preview.png`));
      await readsSource(app, `${name} beside`, touch, join(shots, `${name}-dark-panel-source.png`));
    }
    const errors = app.said.filter((s) => s.level === "error" && !/favicon|ERR_|net::|^\[network\]/i.test(s.text));
    assert.deepEqual(errors, [], "nothing said on the app's console");
  } finally {
    await app.close();
  }
});

test("an agent's index.html works in its frame and reaches nothing outside it; one whose scripts are linked says so", { skip, timeout: 420_000 }, async (t) => {
  const { openApp } = await import("./browser.mjs");
  const { rows, seedTextDeliverable } = await import("./deliverables-seed.mjs");
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    const node = rows(app.hub, "node").find((n) => /studio/i.test(String(n.name ?? "")));
    const dir = join(dirname(app.hub), "files", "Film");
    writeFileSync(join(dir, "index.html"), PROTOTYPE);
    await open(app, "ink", { project: null, screen: { kind: "files", node: node.id, path: join(dir, "index.html") } });
    await drawsPage(app, "Files");

    // It works: a post through its form, a like kept in its own storage, a form left empty refused.
    const used = await inPage(app, `(() => {
      const count = () => document.querySelectorAll('#feed article').length, words = document.getElementById('words'), post = document.getElementById('post'), was = count();
      post.click();
      const empty = count() - was;
      words.value = 'Hello from the preview';
      post.click();
      const first = document.querySelector('#feed article'), like = document.querySelectorAll('#feed article')[1].querySelector('button'), before = like.textContent;
      like.click();
      return { empty, added: count() - was, says: first.querySelector('p').textContent, cleared: words.value, before, after: like.textContent, kept: localStorage.getItem('gather.liked') };
    })()`);
    assert.deepEqual(used, { empty: 0, added: 1, says: "Hello from the preview", cleared: "", before: "Like 0", after: "Like 1", kept: "[1]" });

    // An ordinary link does nothing, one within the page scrolls to it, and a dialog's own form closes it.
    const linked = await inPage(app, `(async () => {
      const add = (html) => { const d = document.createElement('div'); d.innerHTML = html; document.body.append(d); return d; };
      for (const href of ['/profile', 'about.html', 'https://example.com/', '']) { const a = add('<a><b>Go</b></a>').firstChild; a.setAttribute('href', href); a.firstChild.click(); }
      const far = add('<div style="height:3000px"></div><p id="far">Here</p>');
      add('<a href="#far">Down</a>').firstChild.click();
      await new Promise((r) => setTimeout(r, 300));
      const down = scrollY;
      far.remove();
      const box = add('<dialog><form method="dialog"><button value="ok">OK</button></form></dialog>').firstChild;
      box.showModal();
      const opened = box.open;
      box.querySelector('button').click();
      return { down: down > 1000, opened, closed: !box.open, said: box.returnValue };
    })()`);
    assert.deepEqual(linked, { down: true, opened: true, closed: true, said: "ok" });
    // What it saves through the view's own bridge is not kept in the app's storage.
    await inPage(app, `(window.pill.save({ mine: 1 }), true)`);
    await sleep(1_000);
    assert.equal(await app.run(`Object.keys(localStorage).filter((k) => k.startsWith('pill:view:')).length`), 0, "nothing kept");
    assert.equal(await app.run(`document.querySelectorAll('${SURFACE} .dla-html-live .vgo').length`), 0, "never closed by a link");

    // And nothing past its frame: each try is made from inside it, as a hostile page would.
    await app.run(`(localStorage.setItem('zz.secret', 'the app\\'s'), true)`);
    const pages = async () => (await app.cdp("Target.getTargets", {})).targetInfos.filter((t) => t.type === "page").length;
    const [href, tabs] = [await app.run("location.href"), await pages()];
    const tried = await inPage(app, `(async () => {
      const says = async (fn) => { try { const v = await fn(); return v === null || v === undefined ? 'nothing' : 'reached'; } catch (e) { return 'refused'; } };
      const loads = (el) => new Promise((ok, no) => { el.onload = () => ok(1); el.onerror = no; document.body.append(el); setTimeout(no, 3000); });
      const hub = ${J(`http://127.0.0.1:${app.port}`)};
      return {
        origin: self.origin,
        above: await says(() => parent.document),
        its: await says(() => parent.localStorage),
        store: localStorage.getItem('zz.secret'),
        cookie: document.cookie,
        database: await says(() => new Promise((ok, no) => { const r = indexedDB.open('x'); r.onsuccess = ok; r.onerror = no; })),
        fetch: await says(() => fetch(hub + '/pill.json')),
        socket: await says(() => new Promise((ok, no) => { const w = new WebSocket(hub.replace('http', 'ws')); w.onopen = () => ok(1); w.onerror = no; setTimeout(no, 3000); })),
        beacon: await says(() => loads(Object.assign(new Image(), { src: hub + '/favicon.ico' }))),
        script: await says(() => loads(Object.assign(document.createElement('script'), { src: hub + '/sandbox/frame.html' }))),
        popup: await says(() => window.open('about:blank')),
        top: await says(() => { top.location = 'about:blank'; return null; }),
        sent: await says(() => { const f = document.createElement('form'); f.action = hub; f.target = '_top'; document.body.append(f); f.submit(); return null; }),
      };
    })()`);
    console.log(`tried ${J(tried)}`);
    assert.deepEqual({ ...tried, top: undefined, sent: undefined }, { origin: "null", above: "refused", its: "refused", store: null, cookie: "", database: "refused", fetch: "refused", socket: "refused", beacon: "refused", script: "refused", popup: "nothing", top: undefined, sent: undefined });
    await sleep(500);
    assert.equal(await app.run("location.href"), href, "the window above never moved");
    assert.equal(await pages(), tabs, "no window of its own");
    assert.equal(await app.run(`!!document.querySelector('${SURFACE} .dla-html-live iframe.vfr')`), true, "still shown");
    // Leaving for another page closes the view: another page is never drawn where the app's was.
    await inPage(app, `(setTimeout(() => (location.href = 'https://example.com/'), 0), true)`);
    await app.until(`/tried to open another page/.test(document.querySelector('${SURFACE} .dla-html .vgo')?.textContent ?? '') && !document.querySelector('${SURFACE} iframe')`, 10_000);

    // A generated page whose module imports from a CDN. Preview cannot draw it, and says why.
    const LINKED = '<!doctype html><html><head><title>App</title></head><body><div id="root"></div><script type="module">import { mount } from "https://esm.sh/app"; mount(root);</script></body></html>';
    writeFileSync(join(dir, "vite.html"), LINKED);
    await open(app, "ink", { project: null, screen: { kind: "files", node: node.id, path: join(dir, "vite.html") } });
    await app.until(`document.querySelector('${SURFACE} .dla-page-linked')?.textContent.trim() === 'Scripts linked from other files are off'`, 20_000);
    for (const [name, w, h, touch] of SIZES) {
      await size(app, w, h, touch);
      await sleep(400);
      const row = await app.run(`(() => { const t = document.querySelector('${SURFACE} .dla-page-tools'), r = t.getBoundingClientRect(), parts = [...t.children].map((e) => e.getBoundingClientRect()); return { over: t.scrollWidth - t.clientWidth, inside: parts.every((p) => p.left >= r.left - 1 && p.right <= innerWidth), apart: parts.every((p, i) => !i || p.left >= parts[i - 1].right - 1), said: (() => { const s = document.querySelector('${SURFACE} .dla-page-linked'), b = s.getBoundingClientRect(), f = document.querySelector('${SURFACE} .dla-html-live').getBoundingClientRect(); return s.scrollWidth <= s.clientWidth && b.left >= 0 && b.right <= innerWidth && b.height < 48 && f.top >= b.bottom - 1; })() }; })()`);
      console.log(`linked ${name} ${J(row)}`);
      if (process.env.HTML_FILE_SHOTS) await app.shot(join(process.env.HTML_FILE_SHOTS, `${name}-dark-linked-scripts.png`));
      assert.ok(row.over <= 1 && row.inside && row.apart, `${name}: the tools stay on their one line: ${J(row)}`);
      assert.ok(row.said, `${name}: why stands on a line of its own over the page: ${J(row)}`);
    }

    // Its card in a thread says so too, on one line in the crop, in line with the file's name; a page that is whole says nothing.
    const bare = seedTextDeliverable(app.hub, { name: "app.html", mime: "text/html", text: LINKED.replace("https://esm.sh/app", "app") });
    const whole = seedTextDeliverable(app.hub, { name: "index.html", mime: "text/html", text: PROTOTYPE });
    const crop = (id) => `document.querySelector('.dlc[data-deliverable=${J(id)}] .dlc-crop')`;
    for (const [name, w, h, touch] of SIZES) {
      await size(app, w, h, touch);
      for (const [look, mode] of [["dark", "ink"], ["light", "paper"]]) {
        await open(app, mode, { project: bare.project, screen: { kind: "thread", id: bare.thread } });
        await app.until(`!!${crop(bare.deliverable)}?.querySelector('.dla-page-linked') && !!${crop(bare.deliverable)}.querySelector('.dla-html-live iframe.vfr')`, 30_000);
        await sleep(400);
        const card = await app.run(`(() => { const c = ${crop(bare.deliverable)}, s = c.querySelector('.dla-page-linked'), b = s.getBoundingClientRect(), r = c.getBoundingClientRect(), f = c.querySelector('.dla-html-live iframe.vfr').getBoundingClientRect(), p = getComputedStyle(s), n = c.closest('.dlc').querySelector('.dlc-name').getBoundingClientRect(); return { says: s.textContent.trim(), line: b.height < 40 && s.scrollWidth <= s.clientWidth, inside: b.top >= r.top - 1 && b.right <= r.right + 1, even: p.paddingTop === p.paddingBottom, over: Math.abs(f.top - b.bottom) <= 1, fills: f.bottom >= r.bottom - 1, off: Math.round((b.left + parseFloat(getComputedStyle(s).paddingLeft) - n.left) * 10) / 10 }; })()`);
        console.log(`card ${name} ${look} ${J(card)}`);
        if (process.env.HTML_FILE_SHOTS) await app.shot(join(process.env.HTML_FILE_SHOTS, `${name}-${look}-card-linked-scripts.png`));
        assert.ok(Math.abs(card.off) <= 1, `${name} ${look}: in line with the name: ${J(card)}`);
        assert.deepEqual({ ...card, off: 0 }, { says: "Scripts linked from other files are off", line: true, inside: true, even: true, over: true, fills: true, off: 0 }, `${name} ${look}`);
      }
    }
    await open(app, "ink", { project: whole.project, screen: { kind: "thread", id: whole.thread } });
    await app.until(`!!${crop(whole.deliverable)}?.querySelector('.dla-html-live iframe.vfr')`, 30_000);
    assert.equal(await app.run(`${crop(whole.deliverable)}.querySelectorAll('.dla-page-linked').length`), 0, "a page that is whole: no note on its card");

    // A short page's own colour fills its card's crop, to the bottom edge, with no note over it.
    const short = seedTextDeliverable(app.hub, { name: "status.html", mime: "text/html", text: '<!doctype html><html><head><title>Status</title><style>body{margin:0;padding:16px;background:#1f6f5c;color:#fff;font:16px sans-serif}</style></head><body>All checks passed</body></html>' });
    await size(app, 1440, 900, false);
    for (const [look, mode] of [["dark", "ink"], ["light", "paper"]]) {
      await open(app, mode, { project: short.project, screen: { kind: "thread", id: short.thread } });
      await app.until(`!!${crop(short.deliverable)}?.querySelector('.dla-html-live iframe.vfr')`, 30_000);
      await sleep(800);
      const card = await app.run(`(() => { const c = ${crop(short.deliverable)}, f = c.querySelector('.dla-html-live iframe.vfr'), r = c.getBoundingClientRect(), b = f.getBoundingClientRect(); return { own: parseFloat(f.style.height) < r.height, top: Math.abs(b.top - r.top) <= 1, bottom: b.bottom >= r.bottom - 1, sides: Math.abs(b.left - r.left) <= 1 && Math.abs(b.right - r.right) <= 1, notes: c.querySelectorAll('.dla-page-linked').length }; })()`);
      console.log(`card short ${look} ${J(card)}`);
      if (process.env.HTML_FILE_SHOTS) await app.shot(join(process.env.HTML_FILE_SHOTS, `desktop-${look}-card-short-page.png`));
      assert.deepEqual(card, { own: true, top: true, bottom: true, sides: true, notes: 0 }, `${look}: a short page fills its card`);
    }
  } finally {
    await app.close();
  }
});

test("Download saves an agent's index.html as it is, and the browser opens it from disk; the hub's address never draws it", { skip, timeout: 180_000 }, async (t) => {
  const { openApp } = await import("./browser.mjs");
  const { rows } = await import("./deliverables-seed.mjs");
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    const node = rows(app.hub, "node").find((n) => /studio/i.test(String(n.name ?? "")));
    // A name with a space, words past ASCII and no charset of its own: what a wrong address or a re-encoding would break.
    const text = PROTOTYPE.replace('<meta charset="utf-8">', '<meta charset="utf-8"><!-- crème · 你好 -->');
    const path = join(dirname(app.hub), "files", "Film", "my page é.html");
    writeFileSync(path, text);
    const saved = mkdtempSync(join(tmpdir(), "html-file-saved-"));
    await app.cdp("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: saved, eventsEnabled: true });
    await app.send("Network.enable");
    await open(app, "ink", { project: null, screen: { kind: "files", node: node.id, path } });
    await drawsPage(app, "Files");
    await app.run(`(() => { const b = document.querySelector('${SURFACE} .dlv-download-btn'); if (b) { b.click(); return true; } document.querySelector('${SURFACE} .dlv-bar [aria-label^="More"]').click(); return false; })()`);
    if (!app.downloads.length) {
      await app.until(`(() => { const i = [...document.querySelectorAll('[role=menuitem]')].find((x) => x.textContent.trim() === 'Download'); if (!i) return ${J(false)}; i.click(); return true; })()`, 10_000).catch(() => {});
    }
    for (let i = 0; i < 100 && app.downloads[0]?.state !== "completed"; i++) await sleep(100);
    console.log(`download ${J(app.downloads)}`);
    assert.equal(app.downloads.length, 1);
    assert.equal(app.downloads[0].state, "completed");
    assert.equal(app.downloads[0].name, "my page é.html");
    const file = join(saved, readdirSync(saved)[0]);
    assert.ok(readFileSync(file).equals(Buffer.from(text, "utf8")), "byte for byte");

    // Opened from disk, in a tab of its own: the page, working, its words whole.
    const tab = async (url) => {
      const { targetId } = await app.cdp("Target.createTarget", { url });
      const { sessionId } = await app.cdp("Target.attachToTarget", { targetId, flatten: true });
      return { run: async (expression) => (await app.cdp("Runtime.evaluate", { expression, returnByValue: true }, sessionId)).result?.value };
    };
    const disk = await tab(pathToFileURL(file).href);
    let posts = 0;
    for (let i = 0; i < 40 && !posts; i++) posts = (await sleep(100), await disk.run("document.querySelectorAll('#feed article').length"));
    assert.equal(posts, SHOWN);
    assert.equal(await disk.run("document.characterSet"), "UTF-8");

    // The hub's address for it: saved, never drawn and never run on the hub's origin.
    const address = app.downloads[0].url;
    if (/\/files\/stream\//.test(address)) {
      const res = await fetch(address);
      assert.match(res.headers.get("content-disposition") ?? "", /^attachment;/);
      assert.equal(res.headers.get("content-type"), "application/octet-stream");
      assert.equal(res.headers.get("x-content-type-options"), "nosniff");
      assert.match(res.headers.get("content-security-policy") ?? "", /default-src 'none'; sandbox/);
    } else assert.match(address, /^blob:/);
  } finally {
    await app.close();
  }
});

// `connect-src` does not cover WebRTC: the sandbox host page's own header does (`Connection-Allowlist: ()`), in a browser
// that knows it. Told by what reaches a STUN server, not by what the page is told: one page sent `_headers`' rule for the
// host page whole, and the same page without that one header, so a run where no packet could ever arrive never passes.
test("WebRTC from the sandbox host page, or a frame made in it, reaches nothing under its Connection-Allowlist", { skip, timeout: 180_000 }, async (t) => {
  const host = Object.values(networkInterfaces()).flat().find((i) => i && i.family === "IPv4" && !i.internal)?.address;
  if (!host) return t.skip("no network address of this machine's own to reach");
  const rule = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../public/_headers"), "utf8").split("\n/sandbox/frame.html\n")[1].split(/\n(?=\S)/)[0];
  const sent = Object.fromEntries(rule.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("!")).map((l) => [l.slice(0, l.indexOf(":")), l.slice(l.indexOf(":") + 1).trim()]));
  assert.equal(sent["Connection-Allowlist"], "()");
  let packets = 0;
  const stun = createSocket("udp4");
  stun.on("message", () => packets++);
  await new Promise((r) => stun.bind(0, "0.0.0.0", r));
  const call = `const c = new RTCPeerConnection({ iceServers: [{ urls: 'stun:${host}:${stun.address().port}' }] }); c.createDataChannel('x'); c.createOffer().then((o) => c.setLocalDescription(o)).catch(() => {});`;
  const page = `<!doctype html><title>rtc</title><script>try { ${call} } catch {} const f = document.createElement('iframe'); f.srcdoc = ${J(`<script>try { ${call} } catch {}</script>`).replace(/</g, "\\u003c")}; document.documentElement.append(f); window.ran = true;</script>`;
  const server = createServer((req, res) => {
    const { "Connection-Allowlist": wall, ...rest } = sent;
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", ...rest, ...(req.url.startsWith("/walled") ? { "Connection-Allowlist": wall } : {}) }).end(page);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { openApp } = await import("./browser.mjs");
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  try {
    const heard = async (path) => {
      packets = 0;
      const tab = await app.page(`http://127.0.0.1:${server.address().port}${path}`);
      await tab.until("window.ran === true");
      await sleep(4_000);
      await tab.close();
      return packets;
    };
    const [open, walled] = [await heard("/open"), await heard("/walled")];
    console.log(`webrtc ${J({ open, walled })}`);
    if (!open) return t.skip("this browser sent no WebRTC packet even without the header");
    assert.equal(walled, 0, `the header lets none out (${open} without it)`);
  } finally {
    await app.close();
    server.close();
    stun.close();
  }
});
