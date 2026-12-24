// Pictures of a thread row's `···` menu and Don't auto settle (UI Quality Gate L2/L3, owner 2026-12-20): desktop 1440x900
// with a mouse (a row hovered: the `···` and Settle; its menu with auto-settle off, on and unticked, on and ticked, Snooze's
// submenu open; the thread's More; right to left), tablet 834x1194 and phone 390x844 under a finger (a swiped row's
// tray, More's sheet with Don't auto settle unticked and ticked, the thread's More). Ink (dark) and Paper (light). Not a
// test: what each picture measured is written to notes.txt beside it.
//
//   CHROME=… DEVICES=phone,tablet,desktop ONLY='<regex>' node test/row-menu-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "shots/row-menu");
mkdirSync(out, { recursive: true });
const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
const DEVICES = (process.env.DEVICES ?? "phone,tablet,desktop").split(",");
const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, JSON.stringify(args), "--data", hub]).toString());
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const notes = [];

const DONT = "Don\u2019t auto settle";
const YEAR = 365 * 86_400_000;
const LIST = ".col section[aria-label=Discussions]";
const ROWS = `${LIST} li.trw`;
const SHORT = "Launch checklist review";
const rowOf = (name) => `[...document.querySelectorAll(${J(ROWS)})].find((l) => l.querySelector('.one')?.textContent === ${J(name)})`;
const OPEN = "[data-slot=menu-content]:popover-open";
/** What a picture shows, measured: the row's actions, any open menu's items and box, the sheet's rows. */
const measure = (li) => `(() => {
  const l = ${li}; const o = { vw: innerWidth, dir: document.documentElement.dir || 'ltr' };
  const b = (e) => { const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)]; };
  if (l) {
    const ra = l.querySelector(':scope > .ra'); const one = l.querySelector('.row .one');
    o.sw = l.dataset.sw ?? null; o.row = b(l); o.title = one && b(one);
    o.actions = ra ? [...ra.querySelectorAll('button')].filter((x) => x.checkVisibility()).map((x) => [x.getAttribute('aria-label'), ...b(x)]) : [];
  }
  o.menus = [...document.querySelectorAll(${J(OPEN)})].map((m) => ({ box: b(m), items: [...m.querySelectorAll('.mi')].map((i) => [i.querySelector(':scope > span')?.textContent.trim() || i.textContent.trim(), i.getAttribute('aria-checked'), Math.round(i.getBoundingClientRect().height)]) }));
  const s = document.querySelector('.sw-sheet');
  if (s) o.sheet = { box: b(s), rows: [...s.querySelectorAll('.u-menu-i')].map((x) => [x.querySelector('.u-menu-l')?.textContent, x.getAttribute('aria-pressed') ?? x.getAttribute('aria-checked'), Math.round(x.getBoundingClientRect().height)]) };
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

function fingers(app) {
  const touch = (type, x, y) => app.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y, id: 1 }] });
  return {
    async swipe(el) {
      const b = await app.run(`(() => { const r = (${el}).getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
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
      const b = await app.run(`(() => { const r = (${el}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      await touch("touchStart", b.x, b.y);
      await touch("touchEnd");
    },
  };
}

const escape = async (app) => {
  for (let i = 0; i < 3 && (await app.run(`!!document.querySelector(${J(OPEN)}) || !!document.querySelector('.sw-sheet')`)); i++) {
    await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await sleep(200);
  }
};
const mouseTo = async (app, el) => {
  const b = await app.run(`(() => { const r = (${el}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: b.x, y: b.y, button: "none" });
  return b;
};
const clickAt = async (app, el) => {
  const b = await mouseTo(app, el);
  await app.send("Input.dispatchMouseEvent", { type: "mousePressed", x: b.x, y: b.y, button: "left", buttons: 1, clickCount: 1 });
  await app.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: b.x, y: b.y, button: "left", buttons: 0, clickCount: 1 });
};
const item = (label) => `[...document.querySelectorAll(${J(`${OPEN} .mi`)})].find((m) => (m.querySelector(':scope > span')?.textContent.trim() || m.textContent.trim()) === ${J(label)})`;

const VIEWS = {
  phone: { device: "phone", w: 390, h: 844, touch: true },
  tablet: { device: "tablet", w: 834, h: 1194, touch: true },
  desktop: { device: "desktop", w: 1440, h: 900, touch: false },
};

for (const key of DEVICES) {
  const v = VIEWS[key];
  const app = await openApp({ width: v.w, height: v.h, hover: !v.touch });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width: v.w, height: v.h, deviceScaleFactor: 2, mobile: v.device === "phone" });
    if (v.touch) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const f = fingers(app);
    const project = app.world.projects[0];
    await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "none" } })`);
    const names = await app.until(`(() => { const l = [...document.querySelectorAll(${J(`${ROWS} .row .one`)})].map((e) => e.textContent); return l.length >= 3 && l; })()`, 20_000);
    const id = rows(app.hub, "thread").find((t) => t.project === project && t.title === names[0])?.id;
    cmd(app.hub, "thread.rename", { thread: id, title: SHORT });
    const setAuto = (on) => cmd(app.hub, "workspace.set_auto_settle", { after_ms: on ? YEAR : null });
    const setKept = (kept) => cmd(app.hub, "thread.set_auto_settle", { thread: id, auto_settle: !kept });

    for (const mode of ["ink", "paper"]) {
      const base = `${v.device}-${v.w}x${v.h}${v.touch ? "-coarse" : ""}-${mode}`;
      setAuto(true);
      setKept(false);
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col, .main')`, 30_000);
      if (v.touch) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "any-hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-pointer", value: "coarse" }] });
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "none" } })`);
      await app.until(`!!(${rowOf(SHORT)})`, 20_000);
      await sleep(600);
      try {
        if (!v.touch) {
          const face = `(${rowOf(SHORT)}).querySelector('.row')`;
          await mouseTo(app, face);
          await app.until(`!!(${rowOf(SHORT)}).querySelector('.ra .row-more')?.checkVisibility()`, 5000);
          await picture(app, `${base}-row-hover`, rowOf(SHORT));
          // Auto-settle on, unticked.
          await clickAt(app, `(${rowOf(SHORT)}).querySelector('.ra .row-more')`);
          await app.until(`!!${item(DONT)}`, 10_000);
          await picture(app, `${base}-menu-on`, rowOf(SHORT));
          // Snooze's submenu open beside it.
          await mouseTo(app, `document.querySelector(${J(`${OPEN} .rmn-sub`)})`);
          await app.until(`!!document.querySelector('.snz:popover-open .mi')`, 5000).catch(() => clickAt(app, `document.querySelector(${J(`${OPEN} .rmn-sub`)})`));
          await app.until(`!!document.querySelector('.snz:popover-open .mi')`, 5000);
          await picture(app, `${base}-menu-snooze`, rowOf(SHORT));
          await escape(app);
          // Ticked.
          setKept(true);
          await mouseTo(app, face);
          await clickAt(app, `(${rowOf(SHORT)}).querySelector('.ra .row-more')`);
          // Ticked and drawn: the tick's own picture in place, two frames on, before the shot.
          await app.until(`${item(DONT)}?.getAttribute('aria-checked') === 'true' && !!${item(DONT)}?.querySelector('.chk-i svg')?.checkVisibility()`, 10_000);
          await app.run(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);
          await picture(app, `${base}-menu-on-checked`, rowOf(SHORT));
          await escape(app);
          // Auto-settle off: no Don't auto settle.
          setAuto(false);
          await mouseTo(app, face);
          for (const end = Date.now() + 10_000; Date.now() < end; await sleep(300)) {
            await clickAt(app, `(${rowOf(SHORT)}).querySelector('.ra .row-more')`);
            await app.until(`!!${item("Settle")}`, 5000);
            if (!(await app.run(`!!${item(DONT)}`))) break;
            await escape(app);
            await mouseTo(app, face);
          }
          await picture(app, `${base}-menu-off`, rowOf(SHORT));
          await escape(app);
          setAuto(true);
          // Right to left, the menu open at the row's other end (Ink alone).
          if (mode === "ink") {
            await app.run(`(document.documentElement.dir = 'rtl', true)`);
            await sleep(300);
            await mouseTo(app, face);
            await clickAt(app, `(${rowOf(SHORT)}).querySelector('.ra .row-more')`);
            await app.until(`!!${item(DONT)}`, 10_000);
            await picture(app, `${base}-rtl-menu-on-checked`, rowOf(SHORT));
            await escape(app);
            await app.run(`(document.documentElement.dir = 'ltr', true)`);
          }
        } else {
          // A swiped row: More and Settle.
          await f.swipe(rowOf(SHORT));
          await app.until(`${rowOf(SHORT)}?.dataset.sw === 'open'`, 5000);
          await sleep(350);
          await picture(app, `${base}-row-swiped`, rowOf(SHORT));
          // More's sheet: Don't auto settle, unticked.
          await f.tap(`(${rowOf(SHORT)}).querySelector('.ra .sw-more')`);
          await app.until(`!!document.querySelector('.sw-sheet .sws-nas')`, 5000);
          await picture(app, `${base}-sheet`, rowOf(SHORT));
          await escape(app);
          await app.until(`!document.querySelector('.sw-sheet') && !document.querySelector('li[data-sw]')`, 5000);
          // Ticked.
          setKept(true);
          await sleep(300);
          await f.swipe(rowOf(SHORT));
          await app.until(`${rowOf(SHORT)}?.dataset.sw === 'open'`, 5000);
          await sleep(350);
          await f.tap(`(${rowOf(SHORT)}).querySelector('.ra .sw-more')`);
          await app.until(`document.querySelector('.sw-sheet .sws-nas')?.getAttribute('aria-pressed') === 'true'`, 5000);
          await picture(app, `${base}-sheet-checked`, rowOf(SHORT));
          await escape(app);
          await app.until(`!document.querySelector('.sw-sheet') && !document.querySelector('li[data-sw]')`, 5000);
        }
        // The thread's own More, Don't auto settle below Pin (ticked: kept out above).
        setKept(true);
        await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(id)} } })`);
        await app.until(`!!document.querySelector('.th .thh [aria-label=More]')`, 15_000);
        await sleep(500);
        if (v.touch) await f.tap(`document.querySelector('.th .thh [aria-label=More]')`);
        else await clickAt(app, `document.querySelector('.th .thh [aria-label=More]')`);
        await app.until(`!!${item(DONT)}`, 10_000);
        await picture(app, `${base}-thread-more`, null);
        await escape(app);
      } catch (e) {
        notes.push(`${base}: ${String(e.message ?? e).slice(0, 300)}`);
        console.log(`SHOT-FAIL ${base} ${String(e.message ?? e).slice(0, 300)}`);
      }
    }
  } finally {
    await app.close();
  }
}
writeFileSync(join(out, "notes.txt"), notes.join("\n") + "\n");
console.log("SHOTS_DONE");
