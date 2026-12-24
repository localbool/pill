// Wave 5C · Spreadsheets 9.5/10 parity (`itm_01MAAYA6MANR04F45R7FQZBCE5`): the owner's sign-off pictures, taken in the
// running app (its shell, its routes, a real demo hub with the File Format Showcase seeded), never a mock-up, and
// checked as they are taken. The showcase's workbook on a desktop (1440×900, a mouse), a tablet upright (834×1194) and a
// phone (390×844), under a finger on both, Dark and Light:
//
//   - `find`: Find and replace open (Ctrl+Shift+H under a mouse, More › Find in file under a finger), `Gulf` searched:
//     Previous and Next a matched ⌃ ⌄ pair (`i-upc`, `i-down`), as Docs draws them.
//   - `hint-cell-z125`: View › Zoom › 125%, the drawn cell furthest down and right edited, `=SU` typed: the function
//     hint inside the grid's scroller, its offset and room set in its own px (m1: never scaled by the zoom twice).
//   - `hint-bar`: `=SU` typed in the formula bar; on the desktop with the workbook beside its thread (the Side Panel's
//     narrow pane, from Expanded's Show beside the thread), on the tablet and the phone in their own narrow view: the
//     hint inside the file's canvas (m2b).
//   - `hint-keys-scroll` (desktop, a 1440×420 window): `=C` mid-grid, its list scrolling; ↓ to the last option, then the
//     grid scrolled and the window resized: the option still in view, the list's scroll unmoved (Review 1 P2-2).
//
// Measured beside each (`facts.json`); a step that fails still leaves a `…-missing.png` and says why. Exits 1 on any
// fault: a picture missing or unread, a hint outside its area or its room scaled twice, a Find pair that is not the
// chevrons, a Steer bar drawn, the page scrolling sideways.
//
//   CHROME=… node test/sheets-track5c-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { seedShowcase } from "../demo/deliverables-showcase.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = resolve(process.argv[2] ?? "sheets-track5c-shots");
mkdirSync(out, { recursive: true });
const MAIN = "section.dlv:not([data-placement=inline])";
const FIND = `${MAIN} .dlv-ss-find:not(.dlv-mfind-foot)`;
const HINT = `${MAIN} .dlv-ss-hint`;
const DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false, mobile: false },
  { name: "tablet", width: 834, height: 1194, touch: true, mobile: false },
  { name: "phone", width: 390, height: 844, touch: true, mobile: true },
];

/** What every picture says of the page: its pointer, its paper, a Steer bar drawn, a sideways scroll. */
const PAGE = `(() => ({
  coarse: matchMedia("(pointer: coarse)").matches,
  paper: document.documentElement.dataset.theme ?? null,
  placement: document.querySelector(${J(MAIN)})?.dataset.placement ?? null,
  steer: [...document.querySelectorAll(".dlv-steer, [class*=steer-bar], [data-steer]")].filter((e) => e.getClientRects().length > 0).length,
  overflowX: document.documentElement.scrollWidth > innerWidth + 1,
  view: [innerWidth, innerHeight],
}))()`;

/** The Find bar's Previous and Next: the glyph each draws, and the count. */
const FIND_STATE = `(() => {
  const s = document.querySelector(${J(MAIN)});
  const glyph = (label) => {
    const b = [...(s?.querySelectorAll(${J(`[aria-label="Previous match"], [aria-label="Next match"]`)}) ?? [])].find((e) => e.getAttribute("aria-label") === label && e.getClientRects().length > 0);
    const u = b?.querySelector("use");
    return u ? (u.getAttribute("href") ?? u.getAttribute("xlink:href")) : null;
  };
  return {
    bar: [...document.querySelectorAll(${J(FIND)})].filter((e) => e.getClientRects().length > 0).length,
    prev: glyph("Previous match"),
    next: glyph("Next match"),
    count: s?.querySelector(".dlv-ss-find-n, .dlv-mfind-n")?.textContent.trim() ?? null,
  };
})()`;

/**
 * Where the hint stands against what is seen of its area: a cell's the grid's scroller, the formula bar's the file's
 * canvas (each cut to the window); the CSS zoom it is drawn under, and its room as set and as drawn.
 */
const HINT_STATE = `(() => {
  const h = document.querySelector(${J(HINT)});
  if (!h) return null;
  const cell = !!h.closest("td");
  const clip = cell ? h.closest(".dlv-grid-wrap") ?? h.closest("table")?.parentElement : h.closest(".dlv-canvas") ?? h.closest(".dlv");
  // A cell's: what the scroller shows, its scrollbars left out (its client box, as placeHint measures it since #49175).
  const r = clip?.getBoundingClientRect();
  const s = !r ? { left: 0, top: 0, right: innerWidth, bottom: innerHeight } : cell ? { left: r.left + clip.clientLeft, top: r.top + clip.clientTop, right: r.left + clip.clientLeft + clip.clientWidth, bottom: r.top + clip.clientTop + clip.clientHeight } : r;
  const b = { left: Math.max(s.left, 0), top: Math.max(s.top, 0), right: Math.min(s.right, innerWidth), bottom: Math.min(s.bottom, innerHeight) };
  const a = h.getBoundingClientRect();
  const grid = document.querySelector(${J(`${MAIN} table.dlv-grid`)});
  const z = Number(h.currentCSSZoom) || 1;
  const room = parseFloat(h.style.getPropertyValue("--ss-hint-room")) || null;
  const dx = parseFloat(h.style.getPropertyValue("--ss-hint-dx")) || 0;
  return {
    where: cell ? "cell" : "bar",
    up: h.hasAttribute("data-up"),
    inside: a.left >= b.left - 0.5 && a.right <= b.right + 0.5 && a.top >= b.top - 0.5 && a.bottom <= b.bottom + 0.5,
    box: [a.left, a.top, a.right, a.bottom].map(Math.round),
    area: [b.left, b.top, b.right, b.bottom].map(Math.round),
    gridZoom: grid ? getComputedStyle(grid).zoom : null,
    cssZoom: Math.round(z * 1000) / 1000,
    room,
    dx,
    // The room as drawn on screen (set × zoom) is never more than the area leaves: the zoom applied once, not twice.
    roomOnScreen: room === null ? null : Math.round(room * z),
    options: [...h.querySelectorAll("[role=option] .dlv-ss-hint-n")].map((o) => o.textContent),
    // The field it belongs to (the room above or below it is what the hint may take), and the list's own scroll: the
    // option keyed to, and whether it is inside what the list shows (Review 1 P2-2).
    field: (() => { const f = h.offsetParent?.getBoundingClientRect(); return f ? [f.left, f.top, f.right, f.bottom].map(Math.round) : null; })(),
    scrolls: h.scrollHeight > h.clientHeight + 1,
    scrollTop: Math.round(h.scrollTop),
    ...(() => {
      const o = h.querySelector("[role=option][aria-selected=true]");
      const all = [...h.querySelectorAll("[role=option]")];
      if (!o) return { active: null, last: false, activeInside: false };
      const lr = h.getBoundingClientRect();
      const top = lr.top + h.clientTop * z, bottom = top + h.clientHeight * z;
      const r = o.getBoundingClientRect();
      return { active: all.indexOf(o), last: o === all[all.length - 1], activeInside: r.top >= top - 1 && r.bottom <= bottom + 1 };
    })(),
  };
})()`;

const app = await openApp({ width: 1440, height: 900, hover: true });
const facts = [];
try {
  const w = await seedShowcase(app.hub, { log: () => {} });
  await sleep(600);
  let d = DEVICES[0];
  const mouse = (type, x, y) => app.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: type === "mouseMoved" ? 0 : 1 });
  const key = (k, code, vk, modifiers = 0) =>
    app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: k, code, windowsVirtualKeyCode: vk, modifiers }).then(() => app.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk, modifiers }));
  const middle = (find) => app.run(`(() => { const e = ${find}; if (!e) return null; e.scrollIntoView({ inline: "nearest", block: "nearest" }); const r = e.getBoundingClientRect(); return r.width > 0 ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null; })()`);
  const press = async (find) => {
    const at = await middle(find);
    if (!at) throw new Error(`not drawn: ${find}`);
    if (d.touch) {
      await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: at.x, y: at.y, id: 1 }] });
      await sleep(50);
      await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    } else {
      await mouse("mouseMoved", at.x, at.y);
      await mouse("mousePressed", at.x, at.y);
      await mouse("mouseReleased", at.x, at.y);
    }
  };
  const q = (sel) => `document.querySelector(${J(sel)})`;
  const menuOpen = `[...document.querySelectorAll("[role=menu]")].some((m) => m.getClientRects().length > 0)`;
  const item = (words) => `[...document.querySelectorAll("[role=menu] [role^=menuitem]")].find((x) => x.getClientRects().length > 0 && ((x.querySelector(".dlv-mi-t") ?? x).textContent.trim() === ${J(words)}))`;
  /** A line of the sheet's menus: from the menu bar where it is drawn, else from the strip's Menus (drilled in place). */
  const menuRun = async (menu, words) => {
    const bar = await app.run(`(() => { const m = ${q(`${MAIN} .dlv-sheet-menubar`)}; return !!m && m.getClientRects().length > 0; })()`);
    if (bar) {
      const t = `[...document.querySelectorAll(${J(`${MAIN} .dlv-sheet-menubar .dlv-mb-t`)})].find((b) => b.textContent.trim() === ${J(menu)})`;
      await press(t);
      await app.until(menuOpen, 5_000).catch(() => app.run(`((${t})?.click(), true)`));
    } else {
      const t = q(`${MAIN} .dlv-mb-compact`);
      await press(t);
      await app.until(menuOpen, 5_000).catch(() => app.run(`(${t}?.click(), true)`));
      await app.until(`!!(${item(menu)})`, 5_000);
      await sleep(200);
      await press(item(menu));
    }
    await app.until(`!!(${item(words)})`, 5_000);
    await sleep(250);
    await press(item(words));
    await app.until(`!(${menuOpen})`, 5_000).catch(async () => {
      await app.run(`((${item(words)})?.click(), true)`);
      await app.until(`!(${menuOpen})`, 5_000);
    });
  };
  const moreFind = async () => {
    const more = q(`${MAIN} [aria-label="More"]`);
    await press(more);
    await app.until(menuOpen, 5_000).catch(() => app.run(`(${more}.click(), true)`));
    await app.until(`!!(${item("Find in file")})`, 5_000);
    await sleep(300);
    await press(item("Find in file"));
    await app.until(`!(${menuOpen})`, 5_000).catch(async () => {
      await app.run(`((${item("Find in file")})?.click(), true)`);
      await app.until(`!(${menuOpen})`, 5_000);
    });
  };
  const settled = () => app.run(`document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))`).catch(() => {});
  const shot = async (file, said, extra) => {
    await settled();
    const g = await app.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(out, file), Buffer.from(g.data, "base64"));
    facts.push({ file, ...said, page: await app.run(PAGE).catch(() => null), state: extra ? await app.run(extra).catch(() => null) : null });
    console.log(`SHOT ${file}${said.missing ? ` (missing: ${said.missing})` : ""}`);
  };
  const td = (r, c) => `${MAIN} td[data-cell="${r}:${c}"]`;
  const pickCell = async (r, c) => {
    await press(q(td(r, c)));
    await app.until(`${q(td(r, c))}?.getAttribute("aria-selected") === "true"`, 8_000);
  };
  const edgeCell = () =>
    app.run(`(() => { let best = null; for (const td of document.querySelectorAll(${J(`${MAIN} td[data-cell]`)})) { const [r, c] = td.dataset.cell.split(":").map(Number); if (!best || r > best.r || (r === best.r && c > best.c)) best = { r, c }; } return best; })()`);
  const hintReady = `!!${q(HINT)} && ${q(HINT)}.style.getPropertyValue("--ss-hint-room") > ""`;
  const leave = async () => {
    for (let i = 0; i < 3 && (await app.run(`${menuOpen} || !!${q(HINT)} || !!${q(`${MAIN} input.dlv-cell-input`)} || !!${q(FIND)}`)); i++) {
      await key("Escape", "Escape", 27);
      await sleep(250);
    }
    await app.run(`(document.activeElement?.blur?.(), true)`);
  };
  const open = async () => {
    await app.run(`__pill.go({ project: null, screen: { kind: "needs" } })`);
    await app.until(`!document.querySelector(${J(MAIN)})`, 15_000).catch(() => {});
    await sleep(650);
    await app.run(`__pill.go({ project: ${J(w.project)}, screen: { kind: "deliverable", id: ${J(w.files.xlsx.deliverable)} } })`);
    await app.until(`!!document.querySelector(${J(`${MAIN} .dlv-grid td`)})`, 45_000);
    await sleep(1400);
  };
  /**
   * The workbook beside its thread (the desktop's Side Panel): Expanded's own Show beside the thread. Never the thread
   * card's button: the showcase's workbook has a proposal waiting, so its card opens Compare (no formula bar there).
   */
  const openBeside = async () => {
    await open();
    const beside = q(`${MAIN} .dlv-beside`);
    await app.until(`!!${beside}`, 15_000);
    await app.run(`(${beside}.click(), true)`);
    await app.until(`!!document.querySelector("section.dlv[data-placement=panel] .dlv-grid td")`, 45_000);
    await sleep(1400);
  };
  /** `=SU` typed in the formula bar, a cell picked first so the bar has one to write. */
  const typeInBar = async () => {
    await pickCell(2, 1);
    const field = q(`${MAIN} .dlv-formula input[aria-label="Cell contents"]`);
    await press(field);
    await app.run(`(() => { const i = ${field}; i.focus(); i.select(); return true; })()`);
    await app.send("Input.insertText", { text: "=SU" });
    await app.until(hintReady, 8_000);
    await sleep(400);
  };

  for (const dev of DEVICES) {
    d = dev;
    await app.send("Emulation.setDeviceMetricsOverride", { width: d.width, height: d.height, deviceScaleFactor: 0, mobile: d.mobile });
    await app.send("Emulation.setTouchEmulationEnabled", d.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    await sleep(300);
    for (const mode of ["dark", "light"]) {
      await app.run(`(localStorage.setItem("pill.theme", ${J(mode)}), true)`);
      await app.send("Page.reload", { ignoreCache: false });
      await sleep(600);
      await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
      await sleep(400);
      const about = (what) => ({ what, device: d.name, mode });

      // 1. Find and replace: the matched chevrons.
      let name = `sheets-5c-find-${d.name}-${mode}.png`;
      try {
        await open();
        if (d.touch) await moreFind();
        else {
          await pickCell(0, 0);
          await key("H", "KeyH", 72, 2 | 8);
        }
        await app.until(`!!${q(FIND)}`, 8_000);
        await sleep(400);
        await app.run(`(() => { const i = ${q(`${MAIN} .dlv-ss-find-q`)} ?? ${q(`${MAIN} .dlv-mfind-top input`)}; i?.focus(); return !!i; })()`);
        await app.send("Input.insertText", { text: "Gulf" });
        await key("Enter", "Enter", 13);
        await app.until(`/\\d/.test(${q(`${MAIN} .dlv-ss-find-n, ${MAIN} .dlv-mfind-n`)}?.textContent ?? "")`, 15_000);
        await sleep(600);
        if (!d.touch) await mouse("mouseMoved", d.width - 40, d.height - 40);
        await shot(name, about("find"), FIND_STATE);
      } catch (e) {
        await shot(name.replace(/\.png$/, "-missing.png"), { ...about("find"), missing: String(e?.message ?? e).slice(0, 240) }, FIND_STATE).catch(() => {});
      }
      await leave();

      // 2. The cell's hint at 125%: the drawn cell furthest down and right, `=SU` typed.
      name = `sheets-5c-hint-cell-z125-${d.name}-${mode}.png`;
      try {
        await open();
        await menuRun("View", "125%");
        await app.until(`getComputedStyle(${q(`${MAIN} table.dlv-grid`)}).zoom === "1.25"`, 8_000);
        await sleep(500);
        const at = await edgeCell();
        if (!at) throw new Error("no cell drawn");
        await pickCell(at.r, at.c);
        await key("Enter", "Enter", 13);
        await app.until(`!!${q(`${MAIN} input.dlv-cell-input`)}`, 8_000);
        await app.send("Input.insertText", { text: "=SU" });
        await app.until(hintReady, 8_000);
        await sleep(500);
        if (!d.touch) await mouse("mouseMoved", d.width - 40, 20);
        await shot(name, { ...about("hint-cell-z125"), cell: at }, HINT_STATE);
      } catch (e) {
        await shot(name.replace(/\.png$/, "-missing.png"), { ...about("hint-cell-z125"), missing: String(e?.message ?? e).slice(0, 240) }, HINT_STATE).catch(() => {});
      }
      await leave();
      await menuRun("View", "100%").catch(() => {});

      // 3. The formula bar's hint in a narrow pane: beside the thread on the desktop, the view itself under a finger.
      name = `sheets-5c-hint-bar-${d.name === "desktop" ? "panel" : "narrow"}-${d.name}-${mode}.png`;
      try {
        if (d.name === "desktop") await openBeside();
        else await open();
        await typeInBar();
        if (!d.touch) await mouse("mouseMoved", 20, d.height - 20);
        await shot(name, about("hint-bar"), HINT_STATE);
      } catch (e) {
        await shot(name.replace(/\.png$/, "-missing.png"), { ...about("hint-bar"), missing: String(e?.message ?? e).slice(0, 240) }, HINT_STATE).catch(() => {});
      }
      await leave();

      // 4. (Review 1 P2-2, a desktop's short window, 1440×420) `=C` (the catalog's longest list, four) in an empty cell mid-grid (column J, past the showcase's data,
      // so Enter edits nothing already there), where the list has less room than its four
      // functions take, so it scrolls: ↓ to the last, then the grid scrolled and the window resized as the m2c
      // listeners hear them: the last option is still in what the list shows, the list never put back at its top.
      if (d.name === "desktop") {
        name = `sheets-5c-hint-keys-scroll-desktop-${mode}.png`;
        try {
          await app.send("Emulation.setDeviceMetricsOverride", { width: d.width, height: 420, deviceScaleFactor: 0, mobile: false });
          await sleep(300);
          await open();
          const mid = await app.run(`(() => {
            const w = ${q(`${MAIN} table.dlv-grid`)}?.parentElement; if (!w) return null;
            const a = w.getBoundingClientRect(); const y = (a.top + a.bottom) / 2; let best = null;
            for (const td of document.querySelectorAll(${J(`${MAIN} td[data-cell]`)})) {
              const [r, c] = td.dataset.cell.split(":").map(Number); if (c !== 9) continue;
              const b = td.getBoundingClientRect(); const dd = Math.abs((b.top + b.bottom) / 2 - y);
              if (!best || dd < best.d) best = { r, c, d: dd };
            }
            return best;
          })()`);
          if (!mid) throw new Error("no cell mid-grid");
          await pickCell(mid.r, mid.c);
          await key("Enter", "Enter", 13);
          await app.until(`!!${q(`${MAIN} input.dlv-cell-input`)}`, 8_000);
          await app.send("Input.insertText", { text: "=C" });
          await app.until(hintReady, 8_000);
          await sleep(300);
          const n = await app.run(`${q(HINT)}.querySelectorAll("[role=option]").length`);
          for (let i = 1; i < n; i++) {
            await key("ArrowDown", "ArrowDown", 40);
            await sleep(60);
          }
          await sleep(200);
          const keyed = await app.run(HINT_STATE);
          await app.run(`(() => { ${q(`${MAIN} table.dlv-grid`)}.parentElement.dispatchEvent(new Event("scroll")); dispatchEvent(new Event("resize")); visualViewport?.dispatchEvent(new Event("resize")); return true; })()`);
          await app.run(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))`);
          await sleep(200);
          await mouse("mouseMoved", d.width - 40, 20);
          await shot(name, { ...about("hint-keys"), cell: mid, keyed }, HINT_STATE);

          // 5. (Wave 5C Review 2 Minor) From that scrolled list, typing sets the option Enter takes back to the first:
          // `O` keeps the same four names (the list is not placed again), `U` narrows it to three (placed again, its
          // old scroll put back); after each the first option is in what the list shows, the list back at its top.
          const narrow = `sheets-5c-hint-narrow-desktop-${mode}.png`;
          try {
            const typed = [];
            for (const ch of ["O", "U"]) {
              await app.send("Input.insertText", { text: ch });
              await app.run(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))`);
              await sleep(200);
              typed.push({ ch, ...(await app.run(HINT_STATE)) });
            }
            await shot(narrow, { ...about("hint-narrow"), cell: mid, from: keyed, typed: typed.map(({ ch, options, active, activeInside, scrollTop, scrolls }) => ({ ch, options, active, activeInside, scrollTop, scrolls })) }, HINT_STATE);
          } catch (e) {
            await shot(narrow.replace(/\.png$/, "-missing.png"), { ...about("hint-narrow"), missing: String(e?.message ?? e).slice(0, 240) }, HINT_STATE).catch(() => {});
          }
        } catch (e) {
          await shot(name.replace(/\.png$/, "-missing.png"), { ...about("hint-keys"), missing: String(e?.message ?? e).slice(0, 240) }, HINT_STATE).catch(() => {});
        }
        await leave();
        await app.send("Emulation.setDeviceMetricsOverride", { width: d.width, height: d.height, deviceScaleFactor: 0, mobile: false });
        await sleep(300);
      }
    }
  }
} finally {
  writeFileSync(join(out, "facts.json"), JSON.stringify(facts, null, 1));
  await app.send("Emulation.setTouchEmulationEnabled", { enabled: false }).catch(() => {});
  await app.close();
}

const faults = [];
const fault = (f, why) => faults.push(`${f.file}: ${why}`);
for (const f of facts) {
  if (f.missing) fault(f, `missing (${f.missing})`);
  if (!f.page || (!f.missing && !f.state)) fault(f, "its facts could not be read");
  if (f.page?.steer) fault(f, "a Steer bar is drawn");
  if (f.page?.overflowX) fault(f, "the page scrolls sideways");
  if (f.page && f.page.coarse !== (f.device !== "desktop")) fault(f, `pointer coarse=${f.page.coarse}`);
  if (f.missing || !f.state) continue;
  if (f.what === "find") {
    if (f.state.bar < 1) fault(f, "no Find and replace bar");
    if (!/#i-upc$/.test(f.state.prev ?? "") || !/#i-down$/.test(f.state.next ?? "")) fault(f, `Previous/Next are not the ⌃ ⌄ pair (${f.state.prev}, ${f.state.next})`);
  } else if (f.what === "hint-keys") {
    const s = f.state;
    if (!s.inside) fault(f, `the hint leaves its area (${J(s.box)} in ${J(s.area)})`);
    if (!f.keyed?.scrolls) fault(f, `the list does not scroll here, so nothing is proved (${J(f.keyed)})`);
    if (!f.keyed?.last || !f.keyed?.activeInside || !(f.keyed?.scrollTop > 0)) fault(f, `↓ to the last option did not bring it into view (${J(f.keyed)})`);
    if (!s.last || !s.activeInside) fault(f, `after a grid scroll and a resize the option keyed to is out of view (scrollTop ${s.scrollTop}, was ${f.keyed?.scrollTop})`);
    if (s.scrollTop !== f.keyed?.scrollTop) fault(f, `the list's scroll moved: ${f.keyed?.scrollTop} → ${s.scrollTop}`);
  } else if (f.what === "hint-narrow") {
    const s = f.state;
    if (!s.inside) fault(f, `the hint leaves its area (${J(s.box)} in ${J(s.area)})`);
    if (!(f.from?.scrollTop > 0)) fault(f, `the list was not scrolled before typing, so nothing is proved (${J(f.from)})`);
    const [o, u] = f.typed ?? [];
    if (J(o?.options) !== J(f.from?.options)) fault(f, `typing O changed the names, so the unplaced case is not proved (${J(o?.options)})`);
    if ((u?.options?.length ?? 0) >= (f.from?.options?.length ?? 0)) fault(f, `typing U did not narrow the list (${J(u?.options)})`);
    for (const t of f.typed ?? []) {
      if (t.active !== 0 || !t.activeInside) fault(f, `after ${t.ch} the first option (what Enter takes) is out of view (active ${t.active}, scrollTop ${t.scrollTop})`);
      if (t.scrollTop !== 0) fault(f, `after ${t.ch} the list is not back at its top (scrollTop ${t.scrollTop})`);
    }
  } else {
    const s = f.state;
    if (!s.inside) fault(f, `the hint leaves its area (${J(s.box)} in ${J(s.area)})`);
    if (!s.options.includes("SUM")) fault(f, `the hint does not offer SUM (${J(s.options)})`);
    // Single scaling, not double (Review 1 M1): a hint moved in from a side ends 8px inside the area's side (±2), and
    // its room as drawn is the room the area leaves above or below its field (the 4px gap and 8px edge off), within
    // one zoomed px of flooring; scaled twice it would be off by the zoom's own share of it.
    const z = s.cssZoom || 1;
    if (s.dx < 0 && Math.abs(s.box[2] - (s.area[2] - 8)) > 2) fault(f, `moved in to ${s.box[2]}, not 8px inside the area's right (${s.area[2]}): dx ${s.dx} at ${z}`);
    if (s.dx > 0 && Math.abs(s.box[0] - (s.area[0] + 8)) > 2) fault(f, `moved in to ${s.box[0]}, not 8px inside the area's left (${s.area[0]}): dx ${s.dx} at ${z}`);
    if (s.field && s.room !== null) {
      const want = s.up ? s.field[1] - s.area[1] - 12 : s.area[3] - s.field[3] - 12;
      if (s.roomOnScreen > want + 1 || s.roomOnScreen < want - z - 1) fault(f, `room drawn ${s.roomOnScreen}px, the area leaves ${want}px ${s.up ? "above" : "below"} at zoom ${z} (scaled twice?)`);
    }
    if (f.what === "hint-cell-z125") {
      if (s.where !== "cell" || s.gridZoom !== "1.25") fault(f, `not a cell's hint at 125% (${s.where}, zoom ${s.gridZoom})`);
      if (s.dx === 0) fault(f, "the edge cell's hint was not moved in, so its offset's scaling is unproved");
    } else if (s.where !== "bar") fault(f, `not the formula bar's hint (${s.where})`);
    if (f.what === "hint-bar" && f.device === "desktop" && f.page?.placement !== "panel") fault(f, `not beside the thread (${f.page?.placement})`);
  }
}
for (const f of facts) console.log(`FACT ${f.file} ${J({ page: f.page && { placement: f.page.placement, coarse: f.page.coarse }, ...(f.keyed ? { keyed: { scrollTop: f.keyed.scrollTop, active: f.keyed.active, inside: f.keyed.activeInside } } : {}), ...(f.from ? { from: { scrollTop: f.from.scrollTop, active: f.from.active, options: f.from.options } } : {}), ...(f.typed ? { typed: f.typed } : {}), state: f.state && { up: f.state.up, inside: f.state.inside, box: f.state.box, area: f.state.area, field: f.state.field, dx: f.state.dx, room: f.state.room, roomOnScreen: f.state.roomOnScreen, cssZoom: f.state.cssZoom, scrollTop: f.state.scrollTop, active: f.state.active, activeInside: f.state.activeInside, prev: f.state.prev, next: f.state.next } })}`);
console.log(`FACTS ${facts.length} pictures, ${faults.length} faults`);
for (const x of faults) console.log(`FAULT ${x}`);
// Three pictures a device and mode, the desktop's two of the list kept scrolled and its two of the list narrowed (Dark, Light).
if (faults.length || facts.length !== DEVICES.length * 2 * 3 + 4) process.exitCode = 1;
