// Pictures of a column row's trailing zone under its actions (#40984 -r4), for the UI Quality Gate's contact sheet:
// desktop 1440x900 with a mouse, a thread on screen (Open in split pane is in each row's `···` menu, never on the row):
// a row with a mark beside its time hovered (`[···][✓]`), its `···` menu open with the pointer gone into it, the thread
// on screen's own row hovered (`[···][✓]`, it is unsettled), and with no thread on screen (the project's list) a row
// hovered, `[···][✓]`; a tablet (834x1194) under a finger, at rest, its marks kept; the same tablet landscape
// (1194x834, no hover) with a keyboard's focus on a row's Settle (`[···][✓]`, nothing under it); and a phone (390x844)
// under a finger with its drawer open, rows at rest with their marks and times. Ink (dark) and Paper (light). Each picture full frame and the column alone (`-col`). What each measured (the
// trailing pieces drawn, and under the actions or not) goes to notes.json. Not a test: sidebar-hover-trailing.test.mjs
// is. `DIST` serves another build (the base's, for the before pictures).
//
//   CHROME=… [DIST=dist-before] node test/sidebar-hover-trailing-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "shots/sidebar-hover-trailing");
mkdirSync(out, { recursive: true });
const wait = (ms = 300) => new Promise((r) => setTimeout(r, ms));
const notes = [];
const mouse = (app, type, [x, y]) => app.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: type === "mouseMoved" ? 0 : 1 });

const MEASURE = `(() => {
  const li = document.querySelector('.col li.trw[data-t]');
  if (!li) return null;
  const ra = li.querySelector(':scope>.ra');
  // Drawn: a finger's actions stay in the page for a screen reader, cut to a clipped 1px box (settle-touch.css).
  const box = ra && getComputedStyle(ra).display !== 'none' ? ra.getBoundingClientRect() : null;
  const rb = box && box.width > 2 && box.height > 2 ? box : null;
  const parts = [...li.querySelectorAll(':scope>.tr-at, :scope>.wk, :scope>.row>.mk, :scope>.row>.dft')].map((e) => {
    const b = e.getBoundingClientRect();
    const cs = getComputedStyle(e);
    const shown = cs.visibility !== 'hidden' && cs.display !== 'none' && b.width > 0;
    return { cls: e.className, shown, rect: [Math.round(b.left), Math.round(b.right)], under: !!rb && shown && b.left < rb.right && b.right > rb.left && b.top < rb.bottom && b.bottom > rb.top };
  });
  const stl = li.querySelector(':scope>.ra>.stl');
  return { actions: !!rb, settle: !!rb && !!stl && stl.checkVisibility({ visibilityProperty: true, opacityProperty: true }), split: !!li.querySelector(':scope>.ra .sp-row'), ra: rb && [Math.round(rb.left), Math.round(rb.right)], parts };
})()`;
const MARK_AND_TIME = `[...document.querySelectorAll('.col li.trw[data-row-id]')].some((l) => l.getBoundingClientRect().height > 0 && !location.hash.includes(l.dataset.rowId) && !!l.querySelector(':scope>.row>.mk') && !!l.querySelector(':scope>.tr-at, :scope>.wk'))`;
const pick = (which) => `(() => {
  // (the seed's rows arrive as it syncs: callers wait for MARK_AND_TIME first)
  for (const l of document.querySelectorAll('.col li.trw[data-t]')) delete l.dataset.t;
  const cur = location.hash;
  const rows = [...document.querySelectorAll('.col li.trw[data-row-id]')].filter((l) => l.getBoundingClientRect().height > 0);
  const mine = (l) => cur.includes(l.dataset.rowId);
  const has = (l, s) => !!l.querySelector(s);
  const order = ${which === "current" ? `rows.filter(mine)` : `[
    ...rows.filter((l) => !mine(l) && has(l, ':scope>.row>.mk') && has(l, ':scope>.tr-at, :scope>.wk')),
    ...rows.filter((l) => !mine(l) && has(l, ':scope>.row>.mk')),
    ...rows.filter((l) => !mine(l) && has(l, ':scope>.tr-at, :scope>.wk')),
  ]`};
  const l = order[0];
  if (!l) return null;
  l.dataset.t = '1';
  l.scrollIntoView({ block: 'center' });
  return { id: l.dataset.rowId, title: l.querySelector('.one')?.textContent ?? '', mark: l.querySelector(':scope>.row>.mk')?.className ?? null, time: has(l, ':scope>.tr-at, :scope>.wk') };
})()`;
const centreOf = (sel) => `(() => { const e = document.querySelector(${J(sel)}); if (!e) return null; const b = e.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; })()`;

const app = await openApp({ hover: true, dist: process.env.DIST ? resolve(process.env.DIST) : "" });
const id = app.world.threads[0];
const project = await app.run(`__pill.the().row('thread', ${J(id)})?.project ?? null`);
const openList = async (ready) => {
  await app.run(`(__pill.go({ project: ${J(project)}, screen: { kind: "none" } }), true)`);
  await app.until(ready, 30_000);
  await wait(500);
};
const openThread = async () => {
  await app.run(`(__pill.go({ project: __pill.the().row('thread', ${J(id)})?.project ?? null, screen: { kind: "thread", id: ${J(id)} } }), true)`);
  await app.until(`location.hash.includes(${J(id)}) && !!document.querySelector('.app.r27>.th .thh')`, 30_000);
  await wait(500);
};

async function shot(view, theme, scene, prepare) {
  const file = join(out, `${view.name}-${theme}-${scene}`);
  try {
    await prepare();
    await wait(400);
  } catch (e) {
    notes.push({ view: view.name, theme, scene, error: String(e.message).slice(0, 300) });
  }
  const m = await app.run(MEASURE).catch((e) => ({ error: e.message }));
  notes.push({ view: view.name, theme, scene, measured: m });
  await app.shot(`${file}.png`);
  const col = await app.run(`(() => { const b = document.querySelector('.app.r27>.col')?.getBoundingClientRect(); return b && b.width ? { x: b.left, y: b.top, width: b.width, height: Math.min(b.height, ${view.height}) } : null; })()`);
  if (col) {
    const g = await app.send("Page.captureScreenshot", { format: "png", clip: { ...col, scale: 1 } });
    writeFileSync(`${file}-col.png`, Buffer.from(g.data, "base64"));
  }
  console.log(`shot ${file}.png ${J(m)}`);
}

const VIEWS = [
  { name: "desktop", width: 1440, height: 900, touch: false },
  { name: "tablet", width: 834, height: 1194, touch: true },
  { name: "tablet-landscape", width: 1194, height: 834, touch: true, keyboard: true },
  { name: "phone", width: 390, height: 844, touch: true },
];

for (const view of VIEWS) {
  await app.send("Emulation.setDeviceMetricsOverride", { width: view.width, height: view.height, deviceScaleFactor: 0, mobile: view.width <= 600 });
  await app.send("Emulation.setTouchEmulationEnabled", view.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  const media = view.touch ? [{ name: "hover", value: "none" }, { name: "any-hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-pointer", value: "coarse" }] : [];
  await app.send("Emulation.setEmulatedMedia", { features: media }).catch((e) => notes.push({ view: view.name, error: `media: ${e.message}` }));
  for (const theme of ["dark", "light"]) {
    await app.run(`(localStorage.setItem('pill.theme', ${J(theme)}), location.reload(), true)`);
    await wait(800);
    await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.app.r27>.col, .app.r27')`, 30_000);
    if (view.keyboard) {
      // No hover, a keyboard: Tab once (the page has had a keyboard), then onto a row's Settle.
      await openThread();
      await app.until(`!!document.querySelector('.col li.trw>.ra>.stl')`, 10_000).catch(() => notes.push({ view: view.name, theme, error: "no Settle on any row" }));
      await shot(view, theme, "01-rest", async () => {
        await app.until(MARK_AND_TIME, 20_000).catch(() => notes.push({ view: view.name, theme, error: "no row with a mark beside its time" }));
        notes.push({ view: view.name, theme, picked: await app.run(pick("other")) });
      });
      await shot(view, theme, "02-keyboard-settle", async () => {
        await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
        await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
        const fv = await app.run(`(() => { const b = document.querySelector('.col li.trw[data-t]>.ra>.stl'); if (!b) return null; b.focus({ preventScroll: true }); return b.matches(':focus-visible'); })()`);
        notes.push({ view: view.name, theme, focusVisible: fv });
      });
      await app.run(`(document.activeElement?.blur?.(), true)`);
      continue;
    }
    if (view.touch) {
      await shot(view, theme, view.name === "phone" ? "01-drawer-rest" : "01-rest", async () => {
        if (view.name === "phone") await openList(`!!document.querySelector('.app.r27.phn.side>.col li.trw')`);
        else await openThread();
        await app.until(MARK_AND_TIME, 20_000).catch(() => notes.push({ view: view.name, theme, error: "no row with a mark beside its time" }));
        notes.push({ view: view.name, theme, picked: await app.run(pick("other")) });
      });
      continue;
    }
    await openThread();
    await app.until(`!!document.querySelector('.col li.trw>.ra>.stl')`, 10_000).catch(() => notes.push({ view: view.name, theme, error: "no Settle on any row" }));
    await shot(view, theme, "01-hover-row", async () => {
      await app.until(MARK_AND_TIME, 20_000).catch(() => notes.push({ view: view.name, theme, error: "no row with a mark beside its time" }));
        notes.push({ view: view.name, theme, picked: await app.run(pick("other")) });
      await mouse(app, "mouseMoved", await app.run(centreOf(".col li.trw[data-t]")));
    });
    await shot(view, theme, "02-menu-open", async () => {
      const more = await app.run(centreOf(".col li.trw[data-t]>.ra .row-more"));
      await mouse(app, "mouseMoved", more);
      await mouse(app, "mousePressed", more);
      await mouse(app, "mouseReleased", more);
      await app.until(`!!document.querySelector('.upop.rmn')`, 5_000);
      await mouse(app, "mouseMoved", await app.run(centreOf(".upop.rmn .mi")));
    });
    await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await app.run(`(document.activeElement?.blur?.(), true)`);
    await shot(view, theme, "03-hover-own-row", async () => {
      notes.push({ view: view.name, theme, picked: await app.run(pick("current")) });
      await mouse(app, "mouseMoved", await app.run(centreOf(".col li.trw[data-t]")));
    });
    await shot(view, theme, "04-rest", async () => {
      await app.run(pick("other"));
      await mouse(app, "mouseMoved", [1200, 600]);
    });
    // No thread on screen (the project's list): a hovered row's trailing zone gives way to `[···][✓]` as well.
    await openList(`!location.hash.includes(${J(id)}) && !!document.querySelector('.app.r27>.col li.trw')`);
    await shot(view, theme, "05-hover-row-list", async () => {
      await app.until(MARK_AND_TIME, 20_000).catch(() => notes.push({ view: view.name, theme, error: "no row with a mark beside its time" }));
        notes.push({ view: view.name, theme, picked: await app.run(pick("other")) });
      await mouse(app, "mouseMoved", await app.run(centreOf(".col li.trw[data-t]")));
    });
    await mouse(app, "mouseMoved", [1200, 600]);
  }
}

writeFileSync(join(out, "notes.json"), `${J(notes, null, 2)}\n`);
await app.close();
