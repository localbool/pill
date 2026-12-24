// Pictures of a swiped row (UI Quality Gate L2/L3, #20369 Option 3): the title anchored at the row's left edge and lit,
// two pills (More and Settle or Restore) at its end, and the sheet More opens. Phone 390x844 and tablet 834x1194 under a
// finger (coarse pointer), desktop 1440x900 with a mouse (a row hovered: its four inline actions, no More); Ink (dark)
// and Paper (light). Not a test: what each picture measured is written to notes.txt beside it.
//
//   CHROME=… DEVICES=phone,tablet,desktop IMG=1 ONLY='<regex>' node test/swipe-sheet-shots.mjs <folder>
//
// ONLY: take just the pictures whose names match (the rest of the walk still runs). Step 4 (#20369) adds a title on two
// lines swiped, a row with a status mark swiped, and on a tablet a Needs you row held part of the way (`move`).
//
// IMG=1 also prints each picture as WebP on a line of its own (`IMG:<name>.webp:<base64>`), so it can be carried off a
// sandbox that is thrown away in its job's output.

import { mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "shots/swipe-sheet");
mkdirSync(out, { recursive: true });
const IMG = process.env.IMG === "1";
const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
const DEVICES = (process.env.DEVICES ?? "phone,tablet,desktop").split(",");
const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, JSON.stringify(args), "--data", hub]).toString());
const cmdAs = (hub, name, args, thread) => JSON.parse(execFileSync(HUB, ["cmd", name, JSON.stringify(args), "--as-thread-id", thread, "--data", hub]).toString());
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const madeId = (o) => o?.result?.output?.row?.id ?? o?.output?.row?.id ?? o?.result?.row?.id ?? o?.row?.id ?? null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const notes = [];

const LIST = ".col section[aria-label=Discussions]";
const ROWS = `${LIST} li.trw`;
const SHORT = "Sync speed";
const TWO = "Weekly sync on the release checklist, the dashboard proxy and the nightly rebuild plan";
const rowOf = (name, where = ROWS) => `[...document.querySelectorAll(${J(where)})].find((l) => l.querySelector('.one')?.textContent === ${J(name)})`;
const reveal = (el) => `((el) => { if (!el) return; let s = el.parentElement; while (s && !/(auto|scroll)/.test(getComputedStyle(s).overflowY)) s = s.parentElement; if (!s) return; const r = el.getBoundingClientRect(), b = s.getBoundingClientRect(); if (r.bottom > b.bottom) s.scrollTop += r.bottom - b.bottom + 8; else if (r.top < b.top) s.scrollTop -= b.top - r.top + 8; })(${el})`;
/** What a picture shows, measured: the title against its tray, the pills, the sheet. */
const measure = (li) => `(() => {
  const l = ${li}; const o = {};
  if (l) {
    const face = l.querySelector(':scope > :is(.row,.ar,.rtr,.htr)'); const one = face?.querySelector('.one') ?? face; const ra = l.querySelector(':scope > .ra');
    const b = (e) => { const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.right), Math.round(r.height)]; };
    o.sw = l.dataset.sw ?? null; o.title = one && [one.textContent.trim().slice(0, 30), ...b(one), one.scrollWidth > one.clientWidth + 1 ? 'cut' : 'whole'];
    o.tray = ra && b(ra); o.pills = ra ? [...ra.querySelectorAll('button')].filter((x) => x.checkVisibility()).map((x) => [x.getAttribute('aria-label')?.split(' ')[0], ...b(x)]) : [];
    o.lit = getComputedStyle(l).backgroundColor;
    o.h = Math.round(l.getBoundingClientRect().height); o.vw = innerWidth;
    if (face) { o.faceH = Math.round(face.getBoundingClientRect().height); o.swh = l.style.getPropertyValue('--swh') || null; o.faceMin = getComputedStyle(face).minHeight; o.faceDisp = getComputedStyle(face).display; }
    o.rightClear = o.pills.length ? innerWidth - Math.max(...o.pills.map((p) => p[2])) : null;
    const mk = face?.querySelector(':scope > .mk'); if (mk) { const m = mk.getBoundingClientRect(); o.mark = [Math.round(m.left), Math.round(m.right), getComputedStyle(mk).visibility]; }
    const tick = l.querySelector(':scope > .apr'); if (tick) { const t = tick.getBoundingClientRect(); const hit = document.elementFromPoint(t.left + t.width / 2, t.top + t.height / 2); o.tickHit = !!hit && tick.contains(hit); }
  }
  const s = document.querySelector('.sw-sheet');
  if (s) { const r = s.getBoundingClientRect(); o.sheet = { box: [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)], rows: [...s.querySelectorAll('.u-menu-i')].map((x) => [x.querySelector('.u-menu-l').textContent, x.querySelector('.u-menu-h')?.textContent ?? '', Math.round(x.getBoundingClientRect().height)]) }; }
  return o;
})()`;

function fingers(app) {
  const touch = (type, x, y) => app.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y, id: 1 }] });
  return {
    async drag(el, dx, { from = "right", steps = 10 } = {}) {
      await app.run(reveal(el));
      await sleep(200);
      const b = await app.run(`(() => { const r = (${el}).getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
      const x = from === "right" ? b.x + b.w - 24 : b.x + 16;
      const y = b.y + b.h / 2;
      await touch("touchStart", x, y);
      for (let i = 1; i <= steps; i++) {
        await touch("touchMove", x + (dx * i) / steps, y);
        await sleep(16);
      }
      await touch("touchEnd");
    },
    /** Held part of the way: put down, moved by dx, and not lifted (`lift` lets it go). */
    async hold(el, dx, { from = "right" } = {}) {
      await app.run(reveal(el));
      await sleep(200);
      const b = await app.run(`(() => { const r = (${el}).getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
      const x = from === "right" ? b.x + b.w - 24 : b.x + 16;
      const y = b.y + b.h / 2;
      await touch("touchStart", x, y);
      for (let i = 1; i <= 8; i++) {
        await touch("touchMove", x + (dx * i) / 8, y);
        await sleep(16);
      }
      return () => touch("touchEnd");
    },
    async tap(el) {
      const b = await app.run(`(() => { const r = (${el}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      await touch("touchStart", b.x, b.y);
      await touch("touchEnd");
    },
  };
}

async function picture(app, name, v, li, wait = 450) {
  if (ONLY && !ONLY.test(name)) return;
  await sleep(wait);
  const m = await app.run(measure(li ?? "null"));
  await app.shot(join(out, `${name}.png`));
  if (IMG) {
    // The phone whole at 1x; the tablet and the desktop at 0.6 (the desktop's column and its row, cropped).
    const clip = v.device === "desktop" ? { x: 0, y: 0, width: 760, height: v.h, scale: 0.8 } : { x: 0, y: 0, width: v.w, height: v.h, scale: v.device === "phone" ? 1 : 0.6 };
    const g = await app.send("Page.captureScreenshot", { format: "webp", quality: Number(process.env.IMGQ ?? 62), clip });
    console.log(`IMG:${name}.webp:${g.data}`);
  }
  notes.push(`${name}: ${J(m)}`);
  console.log(`SHOT ${name} ${J(m)}`);
}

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
    const threads = () => rows(app.hub, "thread");
    // The seed, once: a short title, a settled discussion, a routine's run.
    await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "none" } })`);
    const names = await app.until(`(() => { const l = [...document.querySelectorAll(${J(`${ROWS} .row .one`)})].map((e) => e.textContent); return l.length >= 4 && l; })()`, 20_000);
    const byTitle = (t) => threads().find((x) => x.project === project && x.title === t)?.id;
    cmd(app.hub, "thread.rename", { thread: byTitle(names[0]), title: SHORT });
    cmd(app.hub, "thread.rename", { thread: byTitle(names[1]), title: TWO });
    const SETTLED = names[2];
    cmd(app.hub, "thread.archive", { thread: byTitle(SETTLED) });
    const routines = rows(app.hub, "routine");
    const routine = routines.find((r) => r.scope?.project === project) ?? routines[0];
    const run = routine ? madeId(cmd(app.hub, "thread.create", { project, title: "Nightly sync check", origin: { kind: "routine", routine: routine.id } })) : null;
    const asks = rows(app.hub, "ask").filter((a) => a.state === "open" && !a.for_hive && !a.held && a.thread);
    const ask = asks.find((a) => threads().find((t) => t.id === a.thread)?.project === project) ?? asks[0];
    const askProject = ask ? (threads().find((t) => t.id === ask.thread)?.project ?? null) : null;
    // A plain approval, so a Needs you row has its tick (a tablet's `ul.al > li.tk`).
    const asker = byTitle(names[3]) ?? ask?.thread;
    const approval = asker ? (madeId(cmdAs(app.hub, "ask.raise", { thread: asker, title: "Restart the tablet worker", context: "The worker on dev needs a restart; approving restarts it once.", parts: [{ kind: "approve", action: "Restart the tablet worker", does: "One service, briefly", where: "dev", undo: "Start it again" }] }, asker)) ?? rows(app.hub, "ask").find((a) => a.title === "Restart the tablet worker")?.id) : null;

    for (const mode of ["ink", "paper"]) {
      const base = `${v.device}-${v.w}x${v.h}${v.touch ? "-coarse" : ""}-${mode}`;
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col, .main')`, 30_000);
      if (v.touch) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "any-hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-pointer", value: "coarse" }] });
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "none" } })`);
      await app.until(`!!(${rowOf(SHORT)})`, 20_000);
      await sleep(600);
      try {
        if (!v.touch) {
          const b = await app.run(`(() => { const r = (${rowOf(SHORT)}).querySelector('.row').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
          await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: b.x, y: b.y });
          await picture(app, `${base}-row-hover`, v, rowOf(SHORT));
          continue;
        }
        // A swiped row: the short title whole at the left, lit, and the two pills.
        await app.until(`!!(${rowOf(SHORT)})`, 10_000);
        await f.drag(rowOf(SHORT), -150);
        await app.until(`${rowOf(SHORT)}?.dataset.sw === 'open'`, 5000);
        await picture(app, `${base}-row-swiped`, v, rowOf(SHORT));
        if (v.device === "phone") {
          await f.tap(`document.querySelector('.col h3.cl') ?? document.body`);
          await app.until(`!document.querySelector('li[data-sw]')`, 5000);
          // A title on two lines at rest: one line, cut short, at the same height.
          await app.until(`!!(${rowOf(TWO)})`, 15_000);
          notes.push(`${base} two-line at rest ${J(await app.run(measure(rowOf(TWO))))}`);
          console.log(notes.at(-1));
          await f.drag(rowOf(TWO), -150);
          await app.until(`${rowOf(TWO)}?.dataset.sw === 'open'`, 5000);
          await picture(app, `${base}-twoline-swiped`, v, rowOf(TWO));
          await f.tap(`document.querySelector('.col h3.cl') ?? document.body`);
          await app.until(`!document.querySelector('li[data-sw]')`, 5000);
          // A row with a status mark (its asks waiting, a running turn): the mark clear of the pills.
          // Found by its title at rest (swiped, its mark is no longer drawn).
          const markedTitle = await app.run(`[...document.querySelectorAll(${J(ROWS)})].map((l) => { const m = l.querySelector(':scope > .row > .mk'); return m && getComputedStyle(m).display !== 'none' && m.getBoundingClientRect().width > 0 ? l.querySelector('.one')?.textContent : null; }).find(Boolean) ?? null`);
          if (markedTitle) {
            try {
              const marked = rowOf(markedTitle);
              const restMark = await app.run(`(() => { const m = (${marked}).querySelector(':scope > .row > .mk').getBoundingClientRect(); return [Math.round(m.left), Math.round(m.right)]; })()`);
              notes.push(`${base} mark at rest ${J({ title: markedTitle, restMark })}`);
              await f.drag(marked, -150);
              await app.until(`(${marked})?.dataset.sw === 'open'`, 5000);
              await picture(app, `${base}-mark-swiped`, v, marked);
            } catch (e) {
              notes.push(`${base} mark: ${String(e.message ?? e).slice(0, 200)}`);
            }
            await f.tap(`document.querySelector('.col h3.cl') ?? document.body`);
            await app.until(`!document.querySelector('li[data-sw]')`, 5000);
          } else notes.push(`${base}: no row with a status mark drawn`);
          await app.until(`!!(${rowOf(SHORT)})`, 10_000);
          await f.drag(rowOf(SHORT), -150);
          await app.until(`${rowOf(SHORT)}?.dataset.sw === 'open'`, 5000);
          // More's sheet over it.
          const more = `${rowOf(SHORT)}.querySelector('.ra .sw-more')`;
          notes.push(`${base} More under a finger: ${J(await app.run(`(() => { const b = ${more}; const r = b.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { more: !!hit && b.contains(hit), hit: hit && String(hit.className?.baseVal ?? hit.className ?? hit.nodeName), sw: ${rowOf(SHORT)}.dataset.sw }; })()`))}`);
          console.log(notes.at(-1));
          // A person's pause before the tap, and the same finger the test taps with (down, still, up).
          await sleep(600);
          await f.drag(more, 0);
          await app.until(`!!document.querySelector('.sw-sheet .u-menu-i')`, 5000);
          await sleep(400);
          await picture(app, `${base}-sheet`, v, rowOf(SHORT));
          await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
          await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
          await app.until(`!document.querySelector('.sw-sheet') && !document.querySelector('li[data-sw]')`, 5000);
          // A settled row: More and Restore.
          await app.run(`(() => { const h = document.querySelector('.col .tfl[aria-label=Settled] .fh'); if (h && h.getAttribute('aria-expanded') !== 'true') h.click(); })()`);
          const settledRow = rowOf(SETTLED, ".col .tfl[aria-label=Settled] li.trw");
          await app.until(`!!${settledRow}`, 10_000);
          await f.drag(settledRow, -150);
          await app.until(`${settledRow}?.dataset.sw === 'open'`, 5000);
          await picture(app, `${base}-settled-swiped`, v, settledRow);
          await f.tap(`document.querySelector('.col h3.cl') ?? document.body`);
          await app.until(`!document.querySelector('li[data-sw]')`, 5000);
        } else {
          await f.tap(`document.querySelector('.col h3.cl') ?? document.body`);
          await app.until(`!document.querySelector('li[data-sw]')`, 5000);
        }
        // A tablet's Needs you row with a tick, held part of the way: the tray slides out from behind its own edge and never
        // over the tick.
        if (v.device === "tablet" && approval) {
          await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "needs" } })`);
          const tk = `[...document.querySelectorAll('.main ul.al > li.tk.swr[data-ask-id]')].find((l) => l.dataset.askId === ${J(approval)})`;
          await app.until(`(() => { for (const b of document.querySelectorAll('.gp h2 .fw[aria-expanded=false]')) b.click(); for (const b of document.querySelectorAll('.gp .sa')) b.click(); return !!(${tk}); })()`, 20_000);
          const lift = await f.hold(tk, -60, { from: "left" });
          await app.until(`(${tk})?.dataset.sw === 'move'`, 5000);
          await picture(app, `${base}-needs-tk-move`, v, tk, 150);
          await lift();
          await app.until(`(${tk})?.dataset.sw === 'open'`, 5000);
          await f.tap(`document.querySelector('.main h1') ?? document.body`);
          await app.until(`!document.querySelector('li[data-sw]')`, 5000);
        }
        // Inbox: an open ask's row swiped, Snooze alone.
        if (ask) {
          await app.run(`__pill.go({ project: ${J(askProject)}, screen: { kind: "needs" } })`);
          const askLi = `[...document.querySelectorAll('.main li.swr[data-ask-id]:not(.akd-st)')].find((l) => l.dataset.askId === ${J(ask.id)}) ?? document.querySelector('.main li.swr[data-ask-id]:not(.akd-st)')`;
          await app.until(`(() => { for (const b of document.querySelectorAll('.gp h2 .fw[aria-expanded=false]')) b.click(); return !!(${askLi}); })()`, 15_000);
          await f.drag(askLi, -150, { from: "left" });
          await app.until(`(${askLi})?.dataset.sw === 'open'`, 5000);
          await picture(app, `${base}-inbox-swiped`, v, askLi);
          await f.tap(`document.querySelector('.main h1') ?? document.body`);
          await app.until(`!document.querySelector('li[data-sw]')`, 5000);
        }
        // A routine's run swiped: More and Settle.
        if (v.device === "phone" && run) {
          await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "runs", id: ${J(routine.id)} } })`);
          const runLi = `document.querySelector(${J(`.main .rtr[data-thread-id="${run}"]`)})?.closest('li')`;
          await app.until(`!!${runLi}`, 20_000);
          await f.drag(runLi, -150);
          await app.until(`${runLi}?.dataset.sw === 'open'`, 5000);
          await picture(app, `${base}-runs-swiped`, v, runLi);
          await f.tap(`document.querySelector('.main h1') ?? document.body`);
        }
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
