// The wheel (a mouse's, a trackpad's) scrolls a screen from anywhere on it: Settings, a project's settings, a page, a
// thread and the setup guide, at a desktop's, a tablet's and a phone's size, in Dark and Light, at a grid of points over
// the whole pane (its bar, its margins, its rows, its composer, the guide's room). Real wheels over Chrome's protocol,
// against a real hub. A finger's drag over a Settings page scrolls it too. The same walk in WebKit:
// scroll-dead-zones-engines.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";
import { FRAMES, GUIDE, GUIDE_HUB, SCREENS, deadPoints } from "./scroll-dead-zones-lib.mjs";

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
