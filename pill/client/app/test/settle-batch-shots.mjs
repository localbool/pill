// Pictures of settling many threads at once (#20442), for the UI gate's eye (Layer 1): Desktop 1440×900 with a mouse,
// Tablet 834×1194 and Phone 390×844 by touch, Ink and Paper. Each: many settled together (by touch the column
// mid-sweep, rows lit, each with its check, and the count; with a mouse a Shift-click range picked into the bulk bar;
// a mouse's own drag-to-settle from a row's hover Settle is row-settle-split-shots.mjs's), the `Settled N threads` toast at rest and with Details open, a single
// settle's toast and two joined into one (with a mouse from each row's `···` menu), a one-row pick into the bulk bar,
// Home's threads mid-sweep (Tablet), and the 2-pill swipe as it was (touch). Not a test: a step that fails is noted and
// its picture taken as the screen stands.
// CHROME=… node test/settle-batch-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, JSON.stringify(args), "--data", hub]).toString());
const madeId = (out) => out?.result?.output?.row?.id ?? out?.output?.row?.id ?? out?.result?.row?.id ?? out?.row?.id ?? null;
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const out = resolve(process.argv[2] ?? "shots");
mkdirSync(out, { recursive: true });
const notes = [];
const wait = (ms = 400) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const LIST = ".col section[aria-label=Discussions]";
const order = `[...document.querySelectorAll(${J(`${LIST} li.trw[data-thread-id]`)})].map((l) => l.dataset.threadId)`;
const liOf = (id) => `document.querySelector(${J(LIST)} + ' li.trw[data-thread-id="${id}"]')`;
const homeLi = (id) => `document.querySelector('.htl li.swr[data-row-id="${id}"]')`;
const toastSel = `.u-toast-item:not([data-leaving])[data-toast^="settle:many:"]`;
const TITLES = ["Release checklist", "Dashboard proxy", "Nightly rebuild", "Hand-off notes", "Sync speed", "Weekly review"];

const DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false },
  { name: "tablet", width: 834, height: 1194, touch: true },
  { name: "phone", width: 390, height: 844, touch: true },
];

for (const d of DEVICES) {
  const app = await openApp({ width: d.width, height: d.height, hover: !d.touch });
  const box = (el) => app.run(`(() => { const r = (${el}).getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
  const mouse = (type, x, y, buttons = 0) => app.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" && !buttons ? "none" : "left", buttons, clickCount: type === "mouseMoved" ? 0 : 1 });
  const touch = (type, pts) => app.send("Input.dispatchTouchEvent", { type, touchPoints: pts });
  const tryStep = async (what, fn) => {
    try {
      await fn();
    } catch (e) {
      notes.push(`${d.name}: ${what}: ${String(e.message ?? e).slice(0, 240)}`);
    }
  };
  const shot = async (name, mode) => {
    await wait(350);
    await app.shot(join(out, `${d.name}-${name}-${mode}.png`));
  };
  /** A row swiped open by a finger: its two pills shown. */
  const swipeOpen = async (li) => {
    const b = await box(li);
    const y = b.y + b.h / 2;
    const x = b.x + b.w - 24;
    await touch("touchStart", [{ x, y, id: 1 }]);
    for (let i = 1; i <= 10; i++) {
      await touch("touchMove", [{ x: x - 15 * i, y, id: 1 }]);
      await wait(16);
    }
    await touch("touchEnd", []);
    await app.until(`(${li})?.dataset.sw === 'open'`, 3000);
    await wait(350);
  };
  /** A mouse click, real input, at an element's centre (`modifiers`: CDP's, 8 for Shift, 4 for ⌘). */
  const clickAt = async (el, modifiers = 0) => {
    const b = await box(el);
    const [x, y] = [b.x + b.w / 2, b.y + b.h / 2];
    await mouse("mouseMoved", x, y);
    await app.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1, modifiers });
    await app.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1, modifiers });
  };
  /**
   * A finger's sweep from row `a` to row `b` (lists' `li` expressions), left held: from a's Settle pill once swiped open
   * (the owner's `reorder_on_hold`: a held row lifts to rearrange). A mouse's sweep is row-settle-split-shots.mjs's.
   */
  const sweepHeld = async (a, b) => {
    const e = await box(b);
    await swipeOpen(a);
    const t = await box(`(${a}).querySelector('.ra .stl')`);
    const [x, y] = [t.x + t.w / 2, t.y + t.h / 2];
    await touch("touchStart", [{ x, y, id: 1 }]);
    await wait(400);
    for (let i = 1; i <= 10; i++) {
      await touch("touchMove", [{ x, y: y + (e.y + e.h / 2 - y) * (i / 10), id: 1 }]);
      await wait(20);
    }
    return async () => touch("touchEnd", []);
  };
  /**
   * With a mouse, rows `a` to `b` picked into the bulk bar by real input (⌘-click, then Shift-click), its Settle left to
   * the returned step.
   */
  const pickRange = async (a, b, n) => {
    await clickAt(`(${a}).querySelector('.row')`, 4);
    await clickAt(`(${b}).querySelector('.row')`, 8);
    await app.until(`document.querySelector('.bulk-bar .bulk-n')?.textContent === '${n} selected'`, 3000);
    return async () => clickAt(`document.querySelector('.bulk-bar [aria-label="Settle ${n} selected"]')`);
  };
  /** With a mouse, Settle from a row's `···` menu by real input: the row hovered, its `···`, then Settle. */
  const settleByMenu = async (li) => {
    const b = await box(li);
    await mouse("mouseMoved", b.x + 20, b.y + Math.min(b.h, 32) / 2);
    await app.until(`!!(${li})?.querySelector(':scope > .ra .row-more')?.checkVisibility()`, 3000);
    await clickAt(`(${li}).querySelector('.ra .row-more')`);
    const item = `[...document.querySelectorAll('.rmn:popover-open .mi')].find((m) => m.textContent.trim() === 'Settle')`;
    await app.until(`!!${item}`, 3000);
    await clickAt(item);
  };
  /** A row settled alone: a finger's tap on a swiped row's Settle pill; a mouse's Settle in the row's `···` menu. */
  const settleOne = async (li) => {
    if (!d.touch) return settleByMenu(li);
    await swipeOpen(li);
    await app.run(`(${li}).querySelector('.ra .stl').click()`);
  };
  const toastButton = (label) => app.run(`(() => { const el = document.querySelector(${J(toastSel)}); const b = el && [...el.querySelectorAll('.u-toast-right > .u-toast-a, .u-toast-foot > button')].find((x) => x.textContent.trim().startsWith(${J(label)})); b?.click(); return !!b; })()`);
  try {
    if (d.touch) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const mode of ["ink", "paper"]) {
      // A project of its own per picture set: names a person would write, threads that never run a turn (still rows).
      const project = madeId(cmd(app.hub, "project.create", { name: `Launch ${mode === "ink" ? "Ink" : "Paper"} ${d.name}` }));
      const ids = TITLES.map((title) => madeId(cmd(app.hub, "thread.create", { project, title, harness: "claude-code" })));
      const restoreAll = () => ids.forEach((id) => rows(app.hub, "thread").find((t) => t.id === id)?.state === "archived" && cmd(app.hub, "thread.unarchive", { thread: id }));
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col, .main')`, 30_000);
      if (d.touch) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] });
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "none" } })`);
      await app.until(`(${order}).length === ${TITLES.length}`, 20_000);
      await wait(600);

      // 1. Four at once: by touch mid-sweep, four rows lit with their checks, and the count; with a mouse, a Shift-click
      // range of four in the bulk bar.
      let drawn = await app.run(order);
      let release = null;
      await tryStep(d.touch ? "mid-sweep" : "range picked", async () => {
        if (!d.touch) return void (release = await pickRange(liOf(drawn[0]), liOf(drawn[3]), 4));
        release = await sweepHeld(liOf(drawn[0]), liOf(drawn[3]));
        await app.until(`document.querySelectorAll('.col li.trw.swept').length === 4`, 3000);
      });
      await shot("1-sweep", mode);
      // 2. Let go: the toast at rest, then with Details open.
      await tryStep("toast", async () => {
        await release?.();
        await app.until(`document.querySelector(${J(toastSel)})?.querySelector('.u-toast-t')?.textContent === 'Settled 4 threads'`, 5000);
        if (!d.touch) await mouse("mouseMoved", 4, d.height - 4);
      });
      await shot("2-toast", mode);
      await tryStep("details", async () => {
        await toastButton("Details");
        await app.until(`document.querySelector(${J(toastSel)})?.dataset.open === '1'`, 3000);
        // Measured once the drawer has finished opening (a 240ms grid-rows ease): mid-way, its last rows still sit under
        // the footer, clipped from view, and would read as overlaps that are never seen.
        await app.until(`(() => { const c = document.querySelector(${J(toastSel)})?.querySelector('.u-toast-details-clip'); if (!c) return false; const h = Math.round(c.getBoundingClientRect().height); const same = window.__detH === h; window.__detH = h; return same && h > 0 && c.scrollHeight - c.clientHeight <= 1; })()`, 3000);
        // On the phone, nothing in the open card overlaps: its rows, their links and the footer each stand clear.
        // Which drawn parts of the open Details overlap, by name (class and first words), so a clash says where it is.
        const clash = await app.run(`(() => { const el = document.querySelector(${J(toastSel)}); const els = [...el.querySelectorAll('.u-toast-det-row-l, .u-toast-det-link, .u-toast-foot > button')]; const clip = el.querySelector('.u-toast-details-clip')?.getBoundingClientRect(); const seen = (e) => { const r = e.getBoundingClientRect(); if (!clip || !e.closest('.u-toast-details-clip')) return r; return { left: Math.max(r.left, clip.left), right: Math.min(r.right, clip.right), top: Math.max(r.top, clip.top), bottom: Math.min(r.bottom, clip.bottom) }; }; const name = (e) => e.className + ':' + e.textContent.trim().slice(0, 16); const pairs = []; for (let i = 0; i < els.length; i++) for (let j = i + 1; j < els.length; j++) { if (els[i].contains(els[j]) || els[j].contains(els[i])) continue; const a = seen(els[i]), b = seen(els[j]); if (a.right <= a.left || a.bottom <= a.top || b.right <= b.left || b.bottom <= b.top) continue; if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) pairs.push(name(els[i]) + ' x ' + name(els[j])); } const r = el.getBoundingClientRect(); return { pairs, offscreen: r.left < -0.5 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5 }; })()`);
        notes.push(`${d.name} ${mode}: Details overlaps ${clash.pairs.length}${clash.pairs.length ? ` (${clash.pairs.join("; ")})` : ""}, off screen ${clash.offscreen}`);
      });
      await shot("3-toast-details", mode);
      await tryStep("undo", async () => {
        await toastButton("Undo all");
        await app.until(`!document.querySelector(${J(toastSel)})`, 3000);
      });
      restoreAll();
      await app.until(`(${order}).length === ${TITLES.length}`, 10_000).catch(() => {});
      await wait(500);

      // 3. A single settle's toast, then a second joined into it.
      drawn = await app.run(order);
      await tryStep("single", async () => {
        await settleOne(liOf(drawn[0]));
        await app.until(`/^Settled “/.test(document.querySelector(${J(toastSel)})?.querySelector('.u-toast-t')?.textContent ?? '')`, 5000);
      });
      await shot("4-single", mode);
      await tryStep("coalesced", async () => {
        await settleOne(liOf(drawn[1]));
        await app.until(`document.querySelector(${J(toastSel)})?.querySelector('.u-toast-t')?.textContent === 'Settled 2 threads'`, 5000);
      });
      await shot("5-coalesced", mode);
      await tryStep("undo 2", async () => {
        await toastButton("Undo all");
        await app.until(`!document.querySelector(${J(toastSel)})`, 3000);
      });
      restoreAll();
      await app.until(`(${order}).length === ${TITLES.length}`, 10_000).catch(() => {});
      await wait(500);

      // 4. Picked into the bulk bar: Select in a swiped row's sheet by a finger (or ⌘-click with a mouse), nothing settled.
      drawn = await app.run(order);
      await tryStep("pick", async () => {
        if (d.touch) {
          await swipeOpen(liOf(drawn[2]));
          await app.run(`${liOf(drawn[2])}.querySelector('.ra .sw-more').click()`);
          await app.until(`!!document.querySelector('.sw-sheet .sws-sel')`, 3000);
          await shot("6a-sheet-select", mode);
          await app.run(`document.querySelector('.sw-sheet .sws-sel').click()`);
        } else {
          await app.run(`${liOf(drawn[2])}.querySelector('.row').dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true }))`);
        }
        await app.until(`document.querySelector('.bulk-bar .bulk-n')?.textContent === '1 selected'`, 3000);
      });
      await shot("6-bulk-one", mode);
      // Which rows are drawn filled while one is picked, and why (hover, focus, pressed, selected, open): Step 3 asked.
      const filled = await app.run(`[...document.querySelectorAll(${J(`${LIST} li.trw`)})].filter((l) => getComputedStyle(l.querySelector(':scope > .row')).backgroundColor !== 'rgba(0, 0, 0, 0)').map((l) => [l.querySelector('.one')?.textContent, l.matches(':hover') ? 'hover' : '', l.matches(':focus-within') ? 'focus' : '', l.querySelector(':scope > .row').matches(':active') ? 'active' : '', l.dataset.selected ? 'selected' : '', l.querySelector(':scope > .row')?.getAttribute('aria-current') ?? ''].filter(Boolean).join(' '))`).catch((e) => [String(e)]);
      notes.push(`${d.name} ${mode}: filled rows while one is picked: ${filled.join(' | ') || 'none'}`);
      await app.run(`document.querySelector('.bulk-bar [aria-label="Clear selection"]')?.click()`);
      await wait(300);

      // 5. Home's threads mid-sweep by a finger (no Home pane on the phone; a mouse's sweep is row-settle-split-shots.mjs's).
      if (d.name === "tablet") {
        await tryStep("home sweep", async () => {
          const home = ["Errands for Friday", "Quarterly taxes", "Trip to Lisbon"].map((title) => madeId(cmd(app.hub, "thread.create", { title, harness: "claude-code" })));
          for (const t of home) cmd(app.hub, "thread.pin", { thread: t, on: true });
          await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
          await app.until(`${J(home)}.every((id) => !!document.querySelector('.htl li.swr[data-row-id="' + id + '"]'))`, 20_000);
          await wait(500);
          const hl = await app.run(`[...document.querySelectorAll('.htl li.swr[data-row-id]')].map((l) => l.dataset.rowId).filter((id) => ${J(home)}.includes(id))`);
          await sweepHeld(homeLi(hl[0]), homeLi(hl.at(-1)));
          await app.until(`document.querySelectorAll('.htl li.swr.swept').length >= 3`, 3000);
          await shot("7-home-sweep", mode);
          // A second finger lets a finger's sweep go, so nothing is settled.
          const e = await box(homeLi(hl.at(-1)));
          await touch("touchStart", [{ x: e.x + 24, y: e.y + e.h / 2, id: 1 }, { x: e.x + 90, y: e.y + e.h / 2, id: 2 }]);
          await touch("touchEnd", []);
          for (const t of home) cmd(app.hub, "thread.pin", { thread: t, on: false });
        });
        await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "none" } })`);
        await app.until(`(${order}).length === ${TITLES.length}`, 20_000).catch(() => {});
        await wait(500);
      }

      // 6. The 2-pill swipe as it was (touch): a row swiped open, More and Settle; no hold, nothing lit.
      if (d.touch) {
        drawn = await app.run(order);
        await tryStep("swipe", async () => {
          const b = await box(liOf(drawn[1]));
          const y = b.y + b.h / 2;
          const x = b.x + b.w - 24;
          await touch("touchStart", [{ x, y, id: 1 }]);
          for (let i = 1; i <= 10; i++) {
            await touch("touchMove", [{ x: x - 15 * i, y, id: 1 }]);
            await wait(16);
          }
          await touch("touchEnd", []);
          await app.until(`${liOf(drawn[1])}?.dataset.sw === 'open'`, 3000);
          const lit = await app.run(`document.querySelectorAll('.col li.trw.swept').length`);
          notes.push(`${d.name} ${mode}: swipe open, rows lit ${lit}`);
        });
        await shot("8-swipe", mode);
        // Shut by a tap on its own face.
        await tryStep("swipe shut", async () => {
          const b = await box(liOf(drawn[1]));
          await touch("touchStart", [{ x: b.x + 24, y: b.y + b.h / 2, id: 1 }]);
          await touch("touchEnd", []);
          await app.until(`!document.querySelector('li[data-sw]')`, 3000);
        });
        await wait(400);
      }

      // 7. A second sweep while the first one's toast is up (they coalesce): the count stands clear of the toast (touch:
      // a mouse's sweep is row-settle-split-shots.mjs's).
      if (d.touch) {
        drawn = await app.run(order);
        await tryStep("second sweep", async () => {
          const first = await sweepHeld(liOf(drawn[0]), liOf(drawn[1]));
          await app.until(`document.querySelectorAll('.col li.trw.swept').length === 2`, 3000);
          await first();
          await app.until(`document.querySelector(${J(toastSel)})?.querySelector('.u-toast-t')?.textContent === 'Settled 2 threads'`, 5000);
          await wait(500);
          const now = await app.run(order);
          release = await sweepHeld(liOf(now[0]), liOf(now[1]));
          await app.until(`document.querySelectorAll('.col li.trw.swept').length === 2`, 3000);
          const clash = await app.run(`(() => { const p = document.querySelector('.swp-bar .swp-pill')?.getBoundingClientRect(); if (!p) return 'no count'; const hits = [...document.querySelectorAll('.u-toast-item:not([data-leaving])'), document.querySelector('.pj, .col h1, .col .pjt')].filter(Boolean).filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && p.left < r.right && r.left < p.right && p.top < r.bottom && r.top < p.bottom; }).map((e) => String(e.className).split(' ')[0]); return hits.length ? 'overlaps ' + hits.join(',') : 'clear'; })()`);
          notes.push(`${d.name} ${mode}: second sweep with the toast up: count ${clash}`);
        });
        await shot("10-second-sweep", mode);
        await tryStep("second sweep let go", async () => {
          await touch("touchStart", [{ x: 40, y: 400, id: 1 }, { x: 120, y: 404, id: 2 }]);
          await touch("touchEnd", []);
          await toastButton("Undo all");
        });
        restoreAll();
        await app.until(`(${order}).length === ${TITLES.length}`, 10_000).catch(() => {});
        await wait(500);
      }

      // 8. Picked by a finger deep in a long, scrolled column: the bar stays in sight at the column's top.
      if (d.touch) {
        await tryStep("bulk scrolled", async () => {
          const more = Array.from({ length: 18 }, (_, i) => madeId(cmd(app.hub, "thread.create", { project, title: `Follow-up ${i + 1}`, harness: "claude-code" })));
          ids.push(...more);
          const total = TITLES.length + more.length;
          await app.until(`(() => { const b = document.querySelector('.col section[aria-label=Discussions] [data-more-toggle=expand]'); if (b) b.click(); return (${order}).length === ${total}; })()`, 20_000);
          const all = await app.run(order);
          const deep = all[Math.floor(total * 0.7)];
          await app.run(`(${liOf(deep)}).scrollIntoView({ block: 'center' })`);
          await wait(500);
          await swipeOpen(liOf(deep));
          await app.run(`${liOf(deep)}.querySelector('.ra .sw-more').click()`);
          await app.until(`!!document.querySelector('.sw-sheet .sws-sel')`, 3000);
          await app.run(`document.querySelector('.sw-sheet .sws-sel').click()`);
          await app.until(`document.querySelector('.bulk-bar .bulk-n')?.textContent === '1 selected'`, 3000);
          await wait(400);
          const bar = await app.run(`(() => { const c = document.querySelector('.app > .col').getBoundingClientRect(); const r = document.querySelector('.app > .col .bulk-bar')?.getBoundingClientRect(); return r ? Math.round(r.top - c.top) + 'px below the column top, ' + (r.bottom <= c.bottom ? 'in sight' : 'OUT OF SIGHT') : 'no bar'; })()`);
          notes.push(`${d.name} ${mode}: picked deep in a scrolled column: bar ${bar}`);
        });
        await shot("9-bulk-scrolled", mode);
        await app.run(`document.querySelector('.bulk-bar [aria-label="Clear selection"]')?.click()`);
      }

      // 9. The column at its narrowest (180px) under a finger: the bar keeps Clear and its 44px actions (tablet).
      if (d.name === "tablet") {
        await tryStep("bulk narrow", async () => {
          await app.run(`(localStorage.setItem('pill.sidebar.width.v1', '180'), true)`);
          await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
          await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.app.r27 > .col')`, 30_000);
          await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] });
          await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "none" } })`);
          await app.until(`Math.round(document.querySelector('.app.r27 > .col').getBoundingClientRect().width) === 180`, 10_000);
          await app.run(`document.querySelector('.app > .col').scrollTop = 0`);
          const narrow = await app.until(`(() => { const o = ${order}; return o.length > 1 && o; })()`, 20_000);
          await swipeOpen(liOf(narrow[1]));
          await app.run(`${liOf(narrow[1])}.querySelector('.ra .sw-more').click()`);
          await app.until(`!!document.querySelector('.sw-sheet .sws-sel')`, 3000);
          await app.run(`document.querySelector('.sw-sheet .sws-sel').click()`);
          await app.until(`!!document.querySelector('.col .bulk-bar')`, 3000);
          await wait(400);
          const fit = await app.run(`(() => { const col = document.querySelector('.app.r27 > .col').getBoundingClientRect(); const bar = document.querySelector('.col .bulk-bar').getBoundingClientRect(); const clr = document.querySelector('.col .bulk-bar [aria-label="Clear selection"]').getBoundingClientRect(); return (clr.right <= bar.right + 0.5 && bar.right <= col.right + 0.5 ? 'Clear inside' : 'CLEAR CLIPPED') + ', bar ' + Math.round(bar.width) + 'px in a ' + Math.round(col.width) + 'px column'; })()`);
          notes.push(`${d.name} ${mode}: 180px column, a row selected: ${fit}`);
        });
        await shot("11-bulk-narrow", mode);
        await app.run(`document.querySelector('.bulk-bar [aria-label="Clear selection"]')?.click()`);
        await app.run(`(localStorage.removeItem('pill.sidebar.width.v1'), true)`);
      }
      restoreAll();
    }
  } catch (e) {
    notes.push(`${d.name}: ${String(e.message ?? e).slice(0, 300)}`);
  } finally {
    await app.close();
  }
}

writeFileSync(join(out, "notes.txt"), notes.join("\n") + "\n");
console.log(notes.join("\n"));
