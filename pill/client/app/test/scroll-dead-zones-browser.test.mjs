// The wheel (a mouse's, a trackpad's) scrolls a screen from anywhere on it: Settings, a project's settings, a page, a
// thread and the setup guide, at a desktop's, a tablet's and a phone's size, in Dark and Light, at a grid of points over
// the whole pane (its bar, its margins, its rows, its composer, the guide's room). Real wheels over Chrome's protocol,
// against a real hub. A finger's drag over a Settings page scrolls it too. The same walk in WebKit:
// scroll-dead-zones-engines.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";
import { rows, seedTextDeliverable } from "./deliverables-seed.mjs";
import { FRAMES, GUIDE, GUIDE_HUB, HELPERS, SCREENS, deadPoints, place } from "./scroll-dead-zones-lib.mjs";

const J = JSON.stringify;
const io = (app) => ({
  run: (e) => app.run(e),
  wheel: async (x, y, deltaX, deltaY) => {
    await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await app.send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX, deltaY });
  },
});
/** One finger put down and moved by `dy`, a step a frame, then lifted. */
const drag = async (app, x, y, dy) => {
  await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  for (let i = 1; i <= 10; i++) {
    await app.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: Math.round(y + (dy * i) / 10) }] });
    await new Promise((r) => setTimeout(r, 16));
  }
  await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
};
const show = async (app, mode) => {
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : "?mode=ink"}#/` });
  await app.until(`document.documentElement.dataset.mode === ${J(mode)} && typeof __pill !== 'undefined' && __pill.the().status.caughtUp && !!document.querySelector('.app.r27')`, 30_000);
};
const held = (name, r) => {
  assert.equal(r.error, undefined, name);
  assert.equal(r.scrollers, 1, `${name}: one scroller, never two nested: ${J(r)}`);
  assert.ok(r.wide <= 0, `${name}: nothing sideways`);
  assert.ok(r.points >= 12, `${name}: the grid is on the pane (${r.points})`);
  assert.deepEqual(r.dead, [], `${name}: every point scrolls it, once: ${J(r.dead)}`);
};

for (const f of FRAMES) {
  test(`${f.name}: the wheel scrolls a screen from anywhere on it, in Dark and Light`, async (t) => {
    const app = await openApp({ width: f.width, height: f.height, hover: !f.finger, quiet: true, signal: t.signal });
    try {
      if (f.finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      const at = await app.run(`(() => { const the = __pill.the(); const id = (the.list({ kind: 'thread' }) ?? []).find((k) => the.row('thread', k)?.project); return { thread: id, project: the.row('thread', id)?.project }; })()`).catch(() => null);
      const where = at?.thread ? at : { project: app.world.projects[0], thread: Object.values(app.world.threads ?? {}).flat().map((x) => x?.id ?? x)[0] };
      for (const mode of ["ink", "paper"]) {
        await show(app, mode);
        for (const s of SCREENS(where)) {
          await app.run(`(__pill.go(${J(s.at)}), true)`);
          await app.until(`!!document.querySelector(${J(s.pane)})?.querySelector(${J(s.column)})`, 20_000);
          await new Promise((r) => setTimeout(r, 500));
          held(`${f.name} ${mode} ${s.name}`, await deadPoints(io(app), s.pane, s.column, mode === "ink" ? {} : { cols: 3, rows: 4 }));
          // A finger on the page itself: the phone's body kept a drag from its pane in a project's settings.
          if (f.finger && mode === "ink" && s.pane === ".main.us-main") {
            const before = await app.run("__dz.middle()");
            await drag(app, Math.round(f.width * 0.7), Math.round(f.height * 0.6), -160);
            const after = await app.run(`__dz.moved(${J(before)})`);
            assert.ok(after[0] - before[0] > 80, `${f.name} ${s.name}: a finger drags it (${before} to ${after})`);
          }
        }
      }
    } finally {
      await app.close();
    }
  });

  test(`${f.name}: the wheel scrolls the setup guide from its room too`, async (t) => {
    const had = process.env.PILL_DEMO_HUB_ENV;
    process.env.PILL_DEMO_HUB_ENV = GUIDE_HUB;
    let app;
    try {
      app = await openApp({ width: f.width, height: f.height, hover: !f.finger, bare: true, signal: t.signal });
    } finally {
      if (had === undefined) delete process.env.PILL_DEMO_HUB_ENV;
      else process.env.PILL_DEMO_HUB_ENV = had;
    }
    try {
      await app.run(`(__pill.onboarding.open(${J(GUIDE.step)}), true)`);
      await app.until(`document.querySelector('.ofl-main')?.dataset.step === ${J(GUIDE.step)}`, 20_000);
      await new Promise((r) => setTimeout(r, 900));
      held(`${f.name} ${GUIDE.name}`, await deadPoints(io(app), GUIDE.pane, GUIDE.column));
    } finally {
      await app.close();
    }
  });
}

test("what keeps its own wheel still does: a menu over the page, a tree that scrolls, the sidebar", async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, quiet: true, signal: t.signal });
  try {
    await app.run(`(__pill.go({ project: null, screen: { kind: "settings-page", area: "general" } }), true)`);
    await app.until(`!!document.querySelector('.us-main .us-page > .u-body > .u-col')`, 20_000);
    const r = await deadPoints(io(app), ".main.us-main", ".u-body > .u-col", { cols: 2, rows: 2 });
    assert.deepEqual(r.dead, []);
    const box = (css, attrs = {}) => app.run(`(() => { document.querySelector('.dz-x')?.remove(); const b = document.createElement('div'); b.className = 'dz-x'; for (const [k, v] of Object.entries(${J(attrs)})) b.setAttribute(k, v); b.style.cssText = 'position:fixed;left:700px;top:300px;width:300px;height:200px;z-index:99;' + ${J(css)}; b.innerHTML = '<div style="height:120px">x</div>'; document.querySelector('.us-main').append(b); return true; })()`);
    const over = async () => {
      const before = await app.run("__dz.middle()");
      await new Promise((r) => setTimeout(r, 380));
      await io(app).wheel(800, 380, 0, 100);
      return (await app.run(`__dz.moved(${J(before)})`))[0] - before[0];
    };
    await box("overflow:auto;overscroll-behavior:contain", { role: "menu" });
    assert.equal(await over(), 0, "a menu with nothing to scroll holds the page still");
    await box("overflow:auto;overscroll-behavior:contain");
    assert.ok((await over()) > 40, "the same box, no menu: the page scrolls");
    await app.run(`document.querySelector('.dz-x')?.remove()`);
    const before = await app.run("__dz.middle()");
    const side = await app.run(`(() => { const c = document.querySelector('.app.r27 > .col').getBoundingClientRect(); return { x: Math.round(c.left + c.width / 2), y: Math.round(c.top + c.height / 2) }; })()`);
    await io(app).wheel(side.x, side.y, 0, 100);
    assert.deepEqual(await app.run(`__dz.moved(${J(before)})`), before, "the sidebar never scrolls the page");
  } finally {
    await app.close();
  }
});

// ------------------------------------------------------------ a panel of content beside a pane, or over it, is no part of it

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const size = async (app, width, height = 900) => {
  await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: false });
  await sleep(500);
};
/** The pane's one scroller made long and put in its middle, let go of its end by the reader's own wheel over `free`. */
const readied = async (app, pane, column, free) => {
  await app.run(HELPERS);
  const r = await app.run(`__dz.ready(${J(pane)}, ${J(column)})`);
  assert.equal(r?.scrollers, 1, `${pane}: ${J(r)}`);
  const at = await app.run(`__dz.at(${J(free)})`);
  assert.ok(at, `${free} is on screen`);
  assert.ok(await place(io(app), at), `${pane} stays where it is put`);
};
/** How far a wheel over `q` moves the pane, down and up. */
const over = async (app, q, edge = false) => {
  const out = [];
  for (const dy of [100, -100]) {
    const before = await app.run("__dz.middle()");
    await sleep(380);
    const at = await app.run(`__dz.at(${J(q)}, ${edge})`);
    assert.ok(at, `${q} is on top where the wheel goes`);
    await io(app).wheel(at.x, at.y, 0, dy);
    out.push((await app.run(`__dz.moved(${J(before)})`))[0] - before[0]);
  }
  return out;
};
const TH = ".app.r27 > .th";

test("a thread's side panels and their scrims keep their wheel, beside the thread and over it", async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, quiet: true, signal: t.signal });
  try {
    const w = seedTextDeliverable(app.hub, { name: "short.txt", mime: "text/plain", text: "Three\nshort\nlines\n" });
    // 1440: beside the pane. 1024: the thread is under 900px wide, so over it, on a scrim.
    for (const [width, mode] of [[1440, "beside"], [1024, "over"]]) {
      const still = async (what, q, edge) => assert.deepEqual(await over(app, q, edge), [0, 0], `${mode}: ${what}`);
      await size(app, width);
      await app.run(`(__pill.go({ project: ${J(w.project)}, screen: { kind: "none" } }), true)`);
      await app.run(`(__pill.go({ project: ${J(w.project)}, screen: { kind: "thread", id: ${J(w.thread)} } }), true)`);
      await app.until(`!!document.querySelector('${TH} .msgs') && !!document.querySelector('${TH} .te-ab')`, 20_000);
      await sleep(600);
      await readied(app, TH, ".msgs", `${TH} > .msgs`);
      // Deliverables and files, then a file from it.
      await app.run(`(document.querySelector('${TH} .te-ab').click(), true)`);
      await app.until(`document.querySelector('${TH} > .te-assets')?.dataset.mode === ${J(mode)}`, 10_000);
      await sleep(400);
      await still("Deliverables and files, its header", ".te-assets .lnp-hd");
      await still("its list", ".te-assets .lnp-bd");
      if (mode === "over") await still("its scrim", ".te-scrim", true);
      // Where there is no room beside, a file opens Expanded: one over the thread was beside it as the window narrowed.
      if (mode === "over") await size(app, 1440);
      await app.run(`(document.querySelector('.te-assets .te-rb').click(), true)`);
      await app.until(`document.querySelector('${TH} > .dlp')?.dataset.mode === "beside"`, 20_000);
      await size(app, width);
      await app.until(`document.querySelector('${TH} > .dlp')?.dataset.mode === ${J(mode)} && /short/.test(document.querySelector('${TH} > .dlp').innerText)`, 20_000);
      await sleep(600);
      await still("a file, its bar", ".dlp", true);
      await still("a short file's page", ".dlp");
      if (mode === "over") await still("a file's scrim", ".dlp-scrim", true);
      else assert.ok((await over(app, `${TH} > .msgs`))[0] > 40, "the thread beside it scrolls as ever");
      // The Lineage control takes the file away first.
      await app.run(`(document.querySelector('${TH} .lnc').click(), true)`);
      await app.until(`document.querySelector('${TH} > .lnp:not(.te-assets)')?.dataset.mode === ${J(mode)} && !document.querySelector('${TH} > .dlp')`, 10_000);
      await sleep(600);
      if (mode === "over") assert.equal(await app.run(`document.querySelector('${TH} > .msgs').closest('[inert]') !== null`), true, "Lineage over the pane makes it inert");
      await still("Lineage, its header", ".lnp .lnp-hd");
      await still("Lineage, its list", ".lnp .lnp-bd");
      if (mode === "over") await still("its scrim", ".lnp-scrim", true);
    }
  } finally {
    await app.close();
  }
});

test("Board: a docked channel's row scrolls the stream; the inspector and the channel drawer keep their wheel", async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, quiet: true, signal: t.signal });
  try {
    await app.run(`(__pill.go({ project: ${J(app.world.projects[0])}, screen: { kind: "board" } }), true)`);
    await app.until(`document.querySelectorAll('.s10m .ab-log .ab-row').length > 5 && document.querySelectorAll('.s10m .ab-li').length > 5`, 20_000);
    await sleep(500);
    const B = ".app.r27 > .main.s10m";
    await readied(app, B, ".ab-logw", ".s10m .ab-logw");
    assert.equal(await app.run(`(() => { const t = document.querySelector('.s10m .ab-tree'); return t.scrollHeight > t.clientHeight + 1; })()`), false, "the tree is short: nothing in it to scroll");
    const row = await over(app, ".s10m .ab-tree .ab-li");
    assert.ok(row[0] > 40 && row[1] < -40, `over a channel's row: ${row}`);
    assert.ok((await over(app, ".s10m .ab-bar", true))[0] > 40, "over the bar");
    const layout = (name) => app.run(`([...document.querySelectorAll('.s10m .ab-seg [data-slot=segmented-control-item]')].find((e) => e.textContent === ${J(name)}).click(), true)`);
    await layout("Inspect");
    await app.until(`!!document.querySelector('.s10m.ab-b .ab-insp')`);
    await sleep(400);
    const at = () => app.run(`getComputedStyle(document.querySelector('.s10m .ab-insp')).position`);
    assert.notEqual(await at(), "absolute", "docked");
    assert.deepEqual([await over(app, ".s10m .ab-insp", true), await over(app, ".s10m .ab-insp")], [[0, 0], [0, 0]], "the docked inspector");
    // The board under 960px wide: the inspector floats over the stream, opened from the bar.
    const main = await app.run(`document.querySelector('.s10m').getBoundingClientRect().width`);
    await size(app, Math.round(1440 - main + 910));
    await app.until(`!!document.querySelector('.s10m .ab-ib[aria-controls=ab-insp]')`, 10_000);
    await app.run(`(document.querySelector('.s10m .ab-ib[aria-controls=ab-insp]').click(), true)`);
    await app.until(`!!document.querySelector('.s10m .ab-insp.open')`);
    await sleep(500);
    assert.equal(await at(), "absolute", "floating");
    assert.deepEqual([await over(app, ".s10m .ab-insp", true), await over(app, ".s10m .ab-insp")], [[0, 0], [0, 0]], "the floating inspector");
    // Under 860: the channels are a drawer over the stream.
    await size(app, Math.round(1440 - main + 760));
    await app.until(`!!document.querySelector('.s10m.compact .ab-ib[aria-controls=ab-tree]')`, 10_000);
    await app.run(`(document.querySelector('.s10m .ab-ib[aria-controls=ab-tree]').click(), true)`);
    await app.until(`getComputedStyle(document.querySelector('.s10m .ab-tree')).visibility === 'visible'`);
    await sleep(500);
    assert.deepEqual(await over(app, ".s10m .ab-tree .ab-li"), [0, 0], "a channel's row in the drawer");
  } finally {
    await app.close();
  }
});

test("a chat's About column keeps its wheel; the bar over the chat scrolls it", async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    const noor = rows(app.hub, "contact").find((c) => c.name === "Noor");
    await app.run(`(__pill.go({ project: null, screen: { kind: "chat", channel: "iMessage", contact: ${J(noor.id)} } }), true)`);
    await app.until(`!!document.querySelector('.s10k .ccx') && !!document.querySelector('.s10k .trx')`, 20_000);
    await sleep(800);
    await readied(app, ".main.s10k", ".trx", ".s10k .trx");
    assert.deepEqual([await over(app, ".s10k .ccx", true), await over(app, ".s10k .ccx")], [[0, 0], [0, 0]], "About");
    assert.ok((await over(app, ".s10k .ccbar"))[0] > 40, "the bar");
  } finally {
    await app.close();
  }
});

test("a mouse's notch handed on is eased as over the page, a trackpad's steps are not, and less motion asks for neither", async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, quiet: true, signal: t.signal });
  try {
    const motion = (value) => app.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value }] });
    await motion("no-preference");
    const at = { project: app.world.projects[0], thread: rows(app.hub, "thread").find((x) => x.project === app.world.projects[0]).id };
    await app.run(`(__pill.go({ project: ${J(at.project)}, screen: { kind: "thread", id: ${J(at.thread)} } }), true)`);
    await app.until(`!!document.querySelector('${TH} .msgs')`, 20_000);
    await sleep(800);
    await readied(app, TH, ".msgs", `${TH} > .msgs`);
    const bar = await app.run(`(() => { const r = document.querySelector('${TH} > .msgs').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top - 14) }; })()`);
    const film = async (dys, every) => {
      await app.run("__dz.middle()");
      await sleep(400);
      await app.run("__dz.film()");
      for (const dy of dys) {
        await io(app).wheel(bar.x, bar.y, 0, dy);
        await sleep(every);
      }
      const ys = await app.run("__dz.filmed");
      const steps = ys.slice(1).map((y, i) => y - ys[i]).filter((s) => s);
      return { moved: ys.at(-1) - ys[0], frames: steps.length, most: Math.max(...steps) };
    };
    const one = await film([120], 0);
    assert.ok(Math.abs(one.moved - 120) <= 1 && one.frames >= 5 && one.most < 60, `a notch: ${J(one)}`);
    const three = await film([120, 120, 120], 60);
    assert.ok(Math.abs(three.moved - 360) <= 1 && three.frames >= 9 && three.most < 90, `three: ${J(three)}`);
    const steps = await film([8, 8, 8], 60);
    assert.deepEqual([Math.round(steps.moved), steps.frames], [24, 3], `a trackpad's: ${J(steps)}`);
    await motion("reduce");
    const less = await film([120], 0);
    assert.deepEqual([Math.round(less.moved), less.frames], [120, 1], `less motion: ${J(less)}`);
  } finally {
    await app.close();
  }
});
