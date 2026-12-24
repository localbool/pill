// Pictures of Wave N12 for looking at by eye (the 4-Layer UI gate's contact sheet): two threads side by side with the
// focus cue, the split's thread picker, and the floating mini activity pill open on a live computer use screen and
// folded. Desktop 1440x900 with a mouse; an iPad held sideways (1194x834) and upright (834x1194, where the split folds
// to one pane and the pill stays) and a phone (390x844, the pill above the dock) with a finger; each in Dark and Light.
// Not a test: a step that fails is noted (notes.txt), and its picture taken as the screen stands.
//
//   CHROME=… node test/n12-split-mini-pill-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { openApp } from "./browser.mjs";

// The stand-in node says it runs computer use: set before the demo starts, which hands its environment on.
process.env.PILL_STAND_IN_CUA = "1";

const out = resolve(process.argv[2] ?? "n12-shots");
mkdirSync(out, { recursive: true });
const notes = [];
const wait = (ms = 400) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;

/**
 * A 960x600 PNG of a made-up Safari window, for the live screen: its title bar with the three window buttons and the
 * address field, a site's header, a heading and two cards with a Book button. Drawn shape by shape, rounded corners
 * included, so the pill's live preview reads as a real page.
 */
function framePng(w = 960, h = 600) {
  const px = Buffer.alloc(w * h * 3, 255);
  const put = (x, y, c) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const i = (y * w + x) * 3;
    px[i] = c[0];
    px[i + 1] = c[1];
    px[i + 2] = c[2];
  };
  const rect = (x0, y0, x1, y1, c, r = 0) => {
    for (let y = y0; y < y1; y++)
      for (let x = x0; x < x1; x++) {
        const dx = x < x0 + r ? x0 + r - x : x >= x1 - r ? x - (x1 - r - 1) : 0;
        const dy = y < y0 + r ? y0 + r - y : y >= y1 - r ? y - (y1 - r - 1) : 0;
        if (dx * dx + dy * dy <= r * r) put(x, y, c);
      }
  };
  const circle = (cx, cy, r, c) => rect(cx - r, cy - r, cx + r + 1, cy + r + 1, c, r);
  // The window's title bar, its three buttons and the address field.
  rect(0, 0, w, 52, [236, 236, 238]);
  rect(0, 52, w, 53, [214, 214, 218]);
  circle(22, 26, 6, [255, 95, 87]);
  circle(42, 26, 6, [254, 188, 46]);
  circle(62, 26, 6, [40, 200, 64]);
  rect(300, 14, 660, 39, [214, 214, 218], 12);
  rect(301, 15, 659, 38, [252, 252, 253], 11);
  rect(420, 23, 540, 30, [176, 180, 188], 3);
  // The site: its header with a logo and links, a heading and a line under it.
  rect(0, 53, w, 108, [255, 255, 255]);
  rect(0, 108, w, 109, [235, 237, 240]);
  rect(40, 70, 118, 92, [31, 41, 55], 6);
  for (const x of [600, 680, 760]) rect(x, 77, x + 56, 85, [156, 163, 175], 3);
  rect(820, 68, 920, 94, [17, 24, 39], 13);
  rect(40, 140, 520, 166, [17, 24, 39], 5);
  rect(40, 180, 400, 192, [156, 163, 175], 4);
  // Two cards: a picture, two lines and a Book button each.
  for (const x0 of [40, 500]) {
    rect(x0, 222, x0 + 420, 560, [227, 230, 235], 14);
    rect(x0 + 1, 223, x0 + 419, 559, [247, 248, 250], 13);
    rect(x0 + 16, 238, x0 + 404, 418, [214, 222, 233], 10);
    rect(x0 + 16, 438, x0 + 300, 452, [55, 65, 81], 4);
    rect(x0 + 16, 466, x0 + 240, 476, [156, 163, 175], 4);
    rect(x0 + 16, 500, x0 + 136, 536, [17, 24, 39], 18);
  }
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) px.copy(raw, y * (w * 3 + 1) + 1, y * w * 3, (y + 1) * w * 3);
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]).toString("base64");
}

const app = await openApp({ hover: true });
await app.until(`!!globalThis.__pill?.split`, 10_000);
const [a, b, c] = app.world.threads;
// The thread's row first (each view reloads the app): until it syncs the project reads null.
const projectOf = async (id) => {
  await app.until(`!!__pill.the().row('thread', ${J(id)})`, 30_000);
  return app.run(`__pill.the().row('thread', ${J(id)})?.project ?? null`);
};
// There once the split has this thread as its primary: Home's list is a `.th.pane` with a `.thh` too, still drawn while
// the thread's first window comes (goThread, n12-split-mini-pill.test.mjs).
const go = async (id) => {
  await app.run(`(__pill.go({ project: ${J(await projectOf(id))}, screen: { kind: "thread", id: ${J(id)} } }), true)`);
  await app.until(`location.hash.includes(${J(id)}) && __pill.split.state().primary?.id === ${J(id)} && !!document.querySelector('.app.r27>.th.pane:not(.home-th) .thh')`, 30_000);
};
const goList = async () => {
  await app.run(`(__pill.go({ project: ${J(await projectOf(a))}, screen: { kind: "none" } }), true)`);
  await wait(600);
};
const hold = async (thread) => {
  const r = await fetch(`http://127.0.0.1:${app.port}/__demo/cua-hold`, { method: "POST", body: J(thread ? { thread, png_base64: framePng(), width: 960, height: 600, every_ms: 500 } : {}) });
  const o = await r.json();
  if (!o.ok) notes.push(`cua hold: ${J(o)}`);
};
// The live screen held by the third thread, for the pill's computer use strip.
await hold(c);

const VIEWS = [
  { name: "desktop", width: 1440, height: 900, touch: false },
  { name: "tablet-landscape", width: 1194, height: 834, touch: true },
  { name: "tablet-portrait", width: 834, height: 1194, touch: true },
  { name: "phone", width: 390, height: 844, touch: true },
];

async function shot(view, theme, scene, prepare) {
  const file = join(out, `${view.name}-${theme}-${scene}.png`);
  try {
    await prepare();
    await wait(700);
  } catch (e) {
    notes.push(`${view.name} ${theme} ${scene}: ${String(e.message).slice(0, 300)}`);
  }
  const g = await app
    .run(`(() => { const r = (s) => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)]; }; return { split: document.querySelector('.app.r27')?.classList.contains('sp-on'), panes: [...document.querySelectorAll('.app.r27>.th.pane, .app.r27>.sp-pick-slot')].map((p) => [p.dataset.splitRole ?? 'single', Math.round(p.getBoundingClientRect().width)]), bar: document.querySelector('.sp-bar[data-active]')?.dataset.role ?? null, map: r('.map'), dock: r('.u-dock'), overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, dots: (document.querySelector('.app.r27')?.innerText.match(/·/g) ?? []).length, over: (() => { const m = document.querySelector('.map')?.getBoundingClientRect(); if (!m) return null; return [...document.querySelectorAll('.app.r27>.th>.cmp, .app.r27>.th>.desk, .app.r27>.main>.cmp, .app.r27>.sft, .u-dock')].filter((f) => { const b = f.getBoundingClientRect(); return b.width && b.height && b.left < m.right && b.right > m.left && b.top < m.bottom && b.bottom > m.top; }).map((f) => f.className.split(' ')[0]); })() }; })()`)
    .catch((e) => ({ error: e.message }));
  notes.push(`${view.name} ${theme} ${scene}: ${J(g)}`);
  await app.shot(file);
  console.log(`shot ${file}`);
}

const openSplit = async () => {
  await go(a);
  await app.run(`__pill.split.open(${J(b)}, ${J(await projectOf(b))})`);
  await app.until(`!!document.querySelector('.app.r27>.th.pane[data-split-role=secondary] .thh')`, 20_000);
  // The first pane has the keyboard: its bar carries the cue.
  await app.run(`document.querySelector('.app.r27>.th.pane[data-split-role=primary]')?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))`);
  await app.run(`document.activeElement?.blur?.()`);
};
const miniOn = async (collapsed) => {
  await app.run(`(__pill.split.detach(${J(c)}, ${J(await projectOf(c))}), __pill.split.collapse(${collapsed}), __pill.split.corner('bottom-end'), true)`);
  await app.until(`!!document.querySelector('.map')`, 10_000);
  if (!collapsed) await app.until(`!!document.querySelector('.map .map-pic img')`, 15_000).catch(() => notes.push("no live frame in the pill yet"));
};
const miniOff = () => app.run(`(__pill.split.dismiss(), true)`);

for (const view of VIEWS) {
  await app.send("Emulation.setDeviceMetricsOverride", { width: view.width, height: view.height, deviceScaleFactor: 2, mobile: view.width <= 600 });
  await app.send("Emulation.setTouchEmulationEnabled", view.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  const media = view.touch ? [{ name: "hover", value: "none" }, { name: "any-hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-pointer", value: "coarse" }] : [];
  await app.send("Emulation.setEmulatedMedia", { features: media }).catch((e) => notes.push(`${view.name}: media not emulated: ${e.message}`));
  for (const theme of ["dark", "light"]) {
    await app.run(`(localStorage.setItem('pill.theme', ${J(theme)}), location.reload(), true)`);
    await wait(800);
    await app.until(`typeof __pill !== 'undefined' && !!__pill.split && !!document.querySelector('.col, .app.r27')`, 30_000);
    await miniOff();

    if (view.name === "desktop") {
      // How to open one: a listed thread's row hovered (`···` and Settle) with its `···` menu open, Open in split pane
      // first; then the thread's own More (Open split pane, its shortcut, and Detach to mini pill); then the second
      // pane's picker that Open split pane shows.
      await app.run(`(__pill.split.close(), true)`);
      await shot(view, theme, "00-how-to-open", async () => {
        await go(a);
        const li = `[...document.querySelectorAll('.col li.trw')].find((l) => l.querySelector('.ra .row-more') && !l.querySelector('.row[aria-current]') && l.dataset.rowId && l.dataset.rowId !== ${J(a)})`;
        const row = await app.run(`(() => { const l = ${li}; if (!l) return null; const r = l.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + Math.min(r.height, 32) / 2 }; })()`);
        if (!row) notes.push(`${theme}: no other listed row to open beside`);
        else {
          await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: row.x, y: row.y });
          await wait(250);
          await app.run(`(${li}).querySelector('.ra .row-more').click()`);
          await app.until(`[...document.querySelectorAll('.rmn:popover-open .mi')][0]?.textContent.trim() === 'Open in split pane'`, 5_000);
        }
      });
      await shot(view, theme, "00a-thread-more", async () => {
        await app.run(`document.querySelector('.rmn:popover-open')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
        await wait(200);
        await app.run(`document.querySelector('.app.r27>.th.pane .thh [aria-label=More]').click()`);
        await app.until(`[...document.querySelectorAll('[role=menuitem]')].some((m) => m.textContent.includes('Open split pane'))`, 5_000);
      });
      await shot(view, theme, "00b-split-empty-slot", async () => {
        await app.run(`[...document.querySelectorAll('[role=menuitem]')].find((m) => m.textContent.includes('Open split pane')).click()`);
        await app.until(`!!document.querySelector('.app.r27>.sp-pick-slot .sp-opt')`, 10_000);
        await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: view.width - 40, y: view.height - 40 });
      });
      await shot(view, theme, "01-split-two-threads", openSplit);
      await shot(view, theme, "02-split-picker", async () => {
        await app.run(`document.querySelector('.app.r27>.th.pane[data-split-role=secondary] .sp-sw')?.click()`);
        await app.until(`!!document.querySelector('.sp-pop .sp-opt')`, 10_000);
      });
      await app.run(`(__pill.split.close(), true)`);
      await shot(view, theme, "03-mini-expanded-cua", async () => {
        await goList();
        await miniOn(false);
      });
      await shot(view, theme, "04-mini-collapsed", async () => {
        await app.run(`(__pill.split.collapse(true), true)`);
        await app.until(`document.querySelector('.map')?.hasAttribute('data-collapsed')`, 5_000);
      });
    } else if (view.name === "tablet-landscape") {
      await shot(view, theme, "01-split-mini", async () => {
        await openSplit();
        await miniOn(false);
      });
    } else if (view.name === "tablet-portrait") {
      // The split still asked for (opened sideways): upright it folds to the one pane, the second remembered.
      await shot(view, theme, "01-single-pane-mini", async () => {
        await go(a);
        const s = await app.run(`__pill.split.state()`);
        if (!s.open || !s.secondary) notes.push(`${theme}: the split was not left open from the landscape pictures: ${J(s)}`);
        await miniOn(false);
      });
    } else {
      await app.run(`(__pill.split.close(), true)`);
      await shot(view, theme, "01-mini-collapsed", async () => {
        await goList();
        await miniOn(true);
        await app.until(`!!document.querySelector('.u-dock')`, 10_000);
      });
      await shot(view, theme, "02-mini-expanded", async () => {
        await app.run(`(__pill.split.collapse(false), true)`);
        await app.until(`!!document.querySelector('.map:not([data-collapsed]) .map-body')`, 5_000);
      });
    }
  }
}
await hold(null);
writeFileSync(join(out, "notes.txt"), notes.join("\n") + "\n");
console.log(notes.join("\n"));
await app.close();
process.exit(0);
