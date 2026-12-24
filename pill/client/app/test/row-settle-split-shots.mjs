// Pictures of a thread row's hover Settle, a mouse's drag-to-settle and Open in split pane in the row's `···` menu
// (owner, 2026-12-22: "Sidebar ellipsis menu needs the settle and drag to settle back please. The side pane icon can go
// into the ellipsis menu"), for the 4-Layer UI gate's eye, on the real app:
//   Desktop 1440x900 with a mouse, Ink (dark) and Paper (light): an unsettled row hovered (`···` and Settle), a settled
//   row hovered (`···` alone), a row's `···` menu while another thread is on screen (Open in split pane first), a
//   mouse's sweep mid-drag over three rows (lit, with its count and Esc); the pointer on Settle itself, a long title
//   fading out under the actions, the open thread's own row, and Home's row with the pointer on Settle; right to left
//   (Ink): the row hovered, a long title, and its menu open. A routine's page (Routine Runs shares the row's actions):
//   an unsettled run's row hovered (`[···][✓]`).
//   Tablet 834x1194 with a finger, Ink and Paper: a swiped row's tray and its More sheet; and an iPad's trackpad (a
//   coarse pointer that hovers): the row hovered, its two 44px targets apart, and (Ink) a routine run's row hovered.
//   Phone 390x844 with a finger, Ink and Paper: a swiped row's tray and its More sheet.
// Not a test: what each picture measured is written to notes.txt beside it; a step that fails is noted there.
//
//   CHROME=… DEVICES=desktop,tablet,trackpad,phone ONLY='<regex>' node test/row-settle-split-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "shots/row-settle-split");
mkdirSync(out, { recursive: true });
const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
const DEVICES = (process.env.DEVICES ?? "desktop,tablet,trackpad,phone").split(",");
const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, JSON.stringify(args), "--data", hub]).toString());
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const notes = [];

const LIST = ".col section[aria-label=Discussions]";
const ROWS = `${LIST} li.trw`;
const OPEN = "[data-slot=menu-content]:popover-open";
const rowById = (id) => `document.querySelector('.col li.trw[data-row-id="${id}"]')`;
/** What a picture shows, measured: the row's actions and their hit areas, any open menu's items, the sheet, a sweep. */
const measure = (li) => `(() => {
  const l = ${li}; const o = { vw: innerWidth, dir: document.documentElement.dir || 'ltr', mode: document.documentElement.dataset.mode };
  const b = (e) => { const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)]; };
  const hit = (e) => { const f = e.getBoundingClientRect(); const cs = getComputedStyle(e, '::before'); if (cs.position !== 'absolute') return null; const px = (v) => parseFloat(v) || 0; return [Math.round(Math.min(f.left, f.left + px(cs.left))), Math.round(Math.max(f.right, f.right - px(cs.right)))]; };
  if (l) {
    const ra = l.querySelector(':scope > .ra');
    o.sw = l.dataset.sw ?? null; o.row = b(l);
    o.actions = ra ? [...ra.querySelectorAll('button')].filter((x) => x.checkVisibility()).map((x) => [x.getAttribute('aria-label'), ...b(x), hit(x)]) : [];
    o.split = l.querySelectorAll('.sp-row').length;
  }
  o.menus = [...document.querySelectorAll(${J(OPEN)})].map((m) => ({ box: b(m), items: [...m.querySelectorAll('.mi')].map((i) => i.querySelector(':scope > span')?.textContent.trim() || i.textContent.trim()) }));
  const s = document.querySelector('.sw-sheet');
  if (s) o.sheet = { box: b(s), rows: [...s.querySelectorAll('.u-menu-i')].map((x) => x.querySelector('.u-menu-l')?.textContent) };
  const bar = document.querySelector('.swp-bar');
  o.sweep = { lit: document.querySelectorAll('li.swept').length, pill: bar ? bar.querySelector('.swp-pill')?.textContent.trim() : null };
  return o;
})()`;

async function picture(app, name, li, wait = 400) {
  if (ONLY && !ONLY.test(name)) return;
  await sleep(wait);
  const m = await app.run(measure(li ?? "null"));
  await app.shot(join(out, `${name}.png`));
  notes.push(`${name}: ${J(m)}`);
  console.log(`SHOT ${name} ${J(m)}`);
}
async function tryStep(what, fn) {
  try {
    await fn();
  } catch (e) {
    notes.push(`FAILED ${what}: ${e.message}`);
    console.log(`FAILED ${what}: ${e.message}`);
  }
}

const boxOf = (app, el) => app.run(`(() => { const r = (${el}).getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
const mouse = (app, type, x, y, buttons = 0) => app.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" && !buttons ? "none" : "left", buttons, clickCount: type === "mouseMoved" ? 0 : 1 });
const hoverRow = async (app, li) => {
  const b = await boxOf(app, li);
  await mouse(app, "mouseMoved", b.x + Math.min(80, b.w / 3), b.y + Math.min(b.h, 32) / 2);
  await app.until(`!!(${li})?.querySelector(':scope > .ra > .row-more')?.checkVisibility()`, 5000);
};
/** The pointer on a row's Settle itself, as a click on it is aimed. */
const pointSettle = async (app, li) => {
  await hoverRow(app, li);
  const t = await boxOf(app, `(${li}).querySelector(':scope > .ra > .stl')`);
  await mouse(app, "mouseMoved", t.x + t.w / 2, t.y + t.h / 2);
  await app.until(`(${li}).querySelector(':scope > .ra > .stl').matches(':hover')`, 3000);
};
const LONG = "Reconcile the release checklist with the signing runbook";
const clickAt = async (app, el) => {
  const b = await boxOf(app, el);
  const [x, y] = [b.x + b.w / 2, b.y + b.h / 2];
  await mouse(app, "mouseMoved", x, y);
  await mouse(app, "mousePressed", x, y, 1);
  await mouse(app, "mouseReleased", x, y, 0);
};
const escape = async (app) => {
  for (let i = 0; i < 3 && (await app.run(`!!document.querySelector(${J(OPEN)}) || !!document.querySelector('.sw-sheet')`)); i++) {
    await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await sleep(200);
  }
  // The menu gives its focus back to the row's `···`, a keyboard's now (Escape): let go, so the next picture has one row lit.
  await app.run(`(document.activeElement?.blur?.(), true)`);
};
function fingers(app) {
  const touch = (type, x, y) => app.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y, id: 1 }] });
  return {
    async swipe(el) {
      const b = await boxOf(app, el);
      const x = b.x + b.w - 24;
      const y = b.y + b.h / 2;
      await touch("touchStart", x, y);
      for (let i = 1; i <= 10; i++) {
        await touch("touchMove", x - 15 * i, y);
        await sleep(16);
      }
      await touch("touchEnd");
    },
    async tap(el) {
      const b = await boxOf(app, el);
      await touch("touchStart", b.x + b.w / 2, b.y + b.h / 2);
      await touch("touchEnd");
    },
  };
}

const COARSE_HOVER = "--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=2,availablePointerTypes=2";
const VIEWS = {
  desktop: { w: 1440, h: 900, touch: false, hover: true, label: "desktop-1440x900" },
  tablet: { w: 834, h: 1194, touch: true, hover: false, label: "tablet-834x1194-coarse" },
  trackpad: { w: 834, h: 1194, touch: false, hover: true, chrome: [COARSE_HOVER], label: "tablet-834x1194-coarse-trackpad" },
  phone: { w: 390, h: 844, touch: true, hover: false, label: "phone-390x844-coarse" },
};

for (const key of DEVICES) {
  const v = VIEWS[key];
  const app = await openApp({ width: v.w, height: v.h, hover: v.hover, chrome: v.chrome ?? [] });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width: v.w, height: v.h, deviceScaleFactor: 2, mobile: key === "phone" });
    if (v.touch) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const f = fingers(app);
    const project = app.world.projects[0];
    await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "none" } })`);
    await app.until(`[...document.querySelectorAll(${J(`${ROWS}[data-thread-id]`)})].length >= 4`, 20_000);
    const listed = await app.run(`[...document.querySelectorAll(${J(`${ROWS}[data-thread-id]`)})].map((l) => l.dataset.threadId)`);
    // One settled, for a settled row hovered: the list's last, out of the way of the rows pictured.
    const settledId = listed.at(-1);
    cmd(app.hub, "thread.archive", { thread: settledId });
    const [first, second] = listed;
    const long = listed[3];
    cmd(app.hub, "thread.rename", { thread: long, title: LONG });
    // Home's list: two of no project, pinned so Home shows them.
    const homes = key === "desktop" ? ["Quarterly numbers", "Travel notes"].map((title) => cmd(app.hub, "thread.create", { title, harness: "claude-code" }).result.output.row.id) : [];
    for (const h of homes) cmd(app.hub, "thread.pin", { thread: h, on: true });
    // A routine of the project's, run once: its run is a thread of its own, unsettled, on the routine's page.
    const madeId = (o) => o?.result?.output?.row?.id ?? null;
    const routine = v.touch ? null : madeId(cmd(app.hub, "routine.create", { scope: { kind: "project", project }, name: "Nightly sync check", when: { kind: "manual" }, does: { kind: "turn", text: "Go.", to: { kind: "new_thread" } } }));
    const run = routine ? madeId(cmd(app.hub, "thread.create", { project, title: "Nightly sync check", origin: { kind: "routine", routine } })) : null;
    if (!v.touch && !run) notes.push(`${key}: no routine run seeded (routine ${J(routine)}; hub answers \`result.output.row.id\`)`);

    for (const mode of ["ink", "paper"]) {
      const base = `${v.label}-${mode === "ink" ? "dark" : "light"}`;
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col, .main')`, 30_000);
      if (v.touch) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "any-hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-pointer", value: "coarse" }] });
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "none" } })`);
      await app.until(`!!(${rowById(first)}) && !!(${rowById(second)})`, 20_000);
      await sleep(600);

      if (!v.touch) {
        await tryStep(`${base} row hover`, async () => {
          await hoverRow(app, rowById(first));
          await app.until(`!!(${rowById(first)}).querySelector(':scope > .ra > .stl')?.checkVisibility({ visibilityProperty: true, opacityProperty: true })`, 5000);
          await picture(app, `${base}-01-row-hover`, rowById(first));
        });
        await tryStep(`${base} settle pointed at`, async () => {
          await pointSettle(app, rowById(second));
          await picture(app, `${base}-01b-settle-pointed`, rowById(second));
        });
        await tryStep(`${base} long title`, async () => {
          await hoverRow(app, rowById(long));
          await picture(app, `${base}-01c-long-title`, rowById(long));
        });
        // Routine Runs: a run's row shares ThreadActions, so an unsettled run hovered shows `[···][✓]` too (Review 1 P2-1).
        if (run && (key === "desktop" || mode === "ink")) {
          await tryStep(`${base} routine run hover`, async () => {
            const li = `document.querySelector(${J(`.main .rtr[data-thread-id="${run}"]`)})?.closest('li')`;
            await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "runs", id: ${J(routine)} } })`);
            await app.until(`!!${li}`, 20_000);
            await app.run(`((${li}).scrollIntoView({ block: 'center' }), true)`);
            await sleep(400);
            await hoverRow(app, li);
            await app.until(`!!(${li}).querySelector(':scope > .ra > .stl')?.checkVisibility({ visibilityProperty: true, opacityProperty: true })`, 5000);
            await picture(app, `${base}-07-routine-run-hover`, li);
            await mouse(app, "mouseMoved", v.w / 2, v.h - 20);
            await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "none" } })`);
            await app.until(`!!(${rowById(first)}) && !!(${rowById(second)})`, 20_000);
            await sleep(400);
          });
        }
        if (key === "trackpad") continue;
        await tryStep(`${base} settled row hover`, async () => {
          const li = `document.querySelector('.col .tfl[aria-label=Settled] li.trw[data-row-id="${settledId}"]')`;
          await app.until(`(() => { const f = document.querySelector('.col .tfl[aria-label=Settled] .fh'); if (f && f.getAttribute('aria-expanded') !== 'true') f.click(); return !!${li}; })()`, 20_000);
          await app.run(`((${li}).scrollIntoView({ block: 'center' }), true)`);
          await sleep(300);
          await hoverRow(app, li);
          await picture(app, `${base}-02-settled-row-hover`, li);
          await app.run(`(() => { const f = document.querySelector('.col .tfl[aria-label=Settled] .fh'); if (f && f.getAttribute('aria-expanded') === 'true') f.click(); document.querySelector('.app > .col')?.scrollTo(0, 0); return true; })()`);
          await sleep(300);
        });
        await tryStep(`${base} sweep`, async () => {
          await hoverRow(app, rowById(first));
          const t = await boxOf(app, `(${rowById(first)}).querySelector(':scope > .ra > .stl')`);
          const from = [t.x + t.w / 2, t.y + t.h / 2];
          const third = listed[2];
          const e = await boxOf(app, `(${rowById(third)}).querySelector(':scope > .row')`);
          const to = [e.x + 80, e.y + e.h / 2];
          await mouse(app, "mouseMoved", ...from);
          await mouse(app, "mousePressed", ...from, 1);
          for (let i = 1; i <= 12; i++) {
            await mouse(app, "mouseMoved", from[0] + ((to[0] - from[0]) * i) / 12, from[1] + ((to[1] - from[1]) * i) / 12, 1);
            await sleep(16);
          }
          await app.until(`document.querySelectorAll('li.swept').length === 3 && !!document.querySelector('.swp-bar .swp-k')`, 3000);
          await picture(app, `${base}-03-mouse-sweep`, rowById(third), 250);
          // Let go with Escape: nothing settled under the pictures.
          await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
          await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
          await mouse(app, "mouseReleased", ...to, 0);
          await sleep(400);
          const settled = listed.slice(0, 3).filter((id) => rows(app.hub, "thread").find((x) => x.id === id)?.state === "archived");
          if (settled.length) notes.push(`${base}: the sweep picture settled ${J(settled)}`);
        });
        await tryStep(`${base} menu with split`, async () => {
          await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(first)} } })`);
          await app.until(`location.hash.includes(${J(first)}) && !!document.querySelector('.app.r27>.th.pane .thh')`, 20_000);
          await sleep(500);
          await hoverRow(app, rowById(second));
          await clickAt(app, `(${rowById(second)}).querySelector(':scope > .ra > .row-more')`);
          await app.until(`[...document.querySelectorAll(${J(`${OPEN} .mi`)})][0]?.textContent.trim() === 'Open in split pane'`, 5000);
          await picture(app, `${base}-04-menu-split-first`, rowById(second));
          await escape(app);
        });
        await tryStep(`${base} open row`, async () => {
          await pointSettle(app, rowById(first));
          await picture(app, `${base}-05-open-row-settle-pointed`, rowById(first));
        });
        if (mode === "ink") {
          await tryStep(`${base} rtl`, async () => {
            await app.run(`(document.documentElement.dir = 'rtl', true)`);
            await mouse(app, "mouseMoved", v.w / 2, v.h - 20);
            await sleep(300);
            await hoverRow(app, rowById(second));
            await picture(app, `${base}-rtl-01-row-hover`, rowById(second));
            await hoverRow(app, rowById(long));
            await picture(app, `${base}-rtl-01c-long-title`, rowById(long));
            await hoverRow(app, rowById(second));
            await clickAt(app, `(${rowById(second)}).querySelector(':scope > .ra > .row-more')`);
            await app.until(`!!document.querySelector(${J(`${OPEN} .mi`)})`, 5000);
            await picture(app, `${base}-rtl-02-menu-split-first`, rowById(second));
            await escape(app);
            await app.run(`(document.documentElement.dir = 'ltr', true)`);
          });
        }
        await tryStep(`${base} home`, async () => {
          const li = `document.querySelector('.htl li.swr[data-row-id="${homes[0]}"]')`;
          await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
          await app.until(`!!${li}`, 20_000);
          await sleep(400);
          await pointSettle(app, li);
          await picture(app, `${base}-06-home-settle-pointed`, li);
        });
      } else {
        await tryStep(`${base} swipe tray`, async () => {
          await f.swipe(rowById(first));
          await app.until(`${rowById(first)}?.dataset.sw === 'open'`, 5000);
          await sleep(350);
          await picture(app, `${base}-01-row-swiped`, rowById(first));
        });
        await tryStep(`${base} sheet`, async () => {
          await f.tap(`(${rowById(first)}).querySelector('.ra .sw-more')`);
          await app.until(`!!document.querySelector('.sw-sheet .u-menu-i')`, 5000);
          await picture(app, `${base}-02-thread-sheet`, rowById(first));
          await escape(app);
          await app.until(`!document.querySelector('.sw-sheet') && !document.querySelector('li[data-sw]')`, 5000);
        });
      }
    }
  } catch (e) {
    notes.push(`FAILED ${key}: ${e.stack ?? e.message}`);
    console.log(`FAILED ${key}: ${e.stack ?? e.message}`);
  } finally {
    await app.close();
  }
}

writeFileSync(join(out, "notes.txt"), notes.join("\n") + "\n");
console.log(`wrote ${notes.length} notes to ${join(out, "notes.txt")}`);
