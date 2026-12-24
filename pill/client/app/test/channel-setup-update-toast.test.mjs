// The channel setup wizard under "Update ready" (Layer 3 of the UI quality gate; waves/active #14736): a toast that stays
// drops below the page's bar, over the wizard's first rows, so the page's root says so (`data-u-toast-persistent`, its
// deck's height at rest in `--u-toast-persistent-h`) and the wizard's column starts under it (`setup.css`) wherever its
// pane is narrower than 1528px. On the wide desktop (1920x1080) at the sidebar's own width (a fifth of the window,
// 384px), at 232px and at 480px, and the desktop (1440x900), each with a mouse, then the tablet (834x1194) and the phone (390x844), each with a finger,
// each Dark and Light, the pointer read back on every one:
//
//   - step 1 (`#/assistant/lines/add`) with "Update ready" up: every row clear of the card by 8px or more, and the
//     first and last rows pressable at their centres and, where a row runs under the card's span, at its right end too
//     (the row is hit there, never the toast);
//   - a toast that goes ("Saved") raised in front of it: the deck deepens to the front card plus its 10px peek, the
//     column follows and stays clear; once it goes, the height is Update ready's own again;
//   - iMessage's providers (on the phone a real tap on the iMessage row, with the toast still up; on the desktop and
//     the tablet its address): the lead and every provider clear of the card, the first and last pressable, and
//     "Other channels", which sits under the card's span, pressable too;
//   - the toast dismissed with its ×: the root says nothing and the column is back at its own top (8px / 20px);
//   - a toast that goes, alone: no mark, no height, the column where it was, read in the same breath as the toast up;
//   - in a pane of 1528px or more (1920 with the sidebar at 232px) the column sits clear beside the card: the root is
//     marked but the column keeps its own top; at the sidebar's own width (384px) the same window's pane is 1483px,
//     and at 480px 1387px, and the column starts under the toast again.
//
// The deck is measured as all its cards drawn together, so with "Saved" in front its true width and foot are held.
//
// `--shots <dir>` writes every shot whole as PNG and, per viewport, a 1x sheet (Dark over Light, each route across; the
// wide desktop with the sidebar at 232px step 1 alone: `wide-1x.webp`, `wide-232-1x.webp`, `wide-480-1x.webp`, `desktop-1x.webp`,
// `tablet-1x.webp`, `phone-1x.webp`); `--print` also writes the sheets to stdout as base64 between markers
// (`--print-views wide-480,phone`: only those), for a sandbox that keeps only its output.
//
// Then a toast with an action, alone (waves/active #24074): "Removed" and its Undo stay seven seconds and, on the phone
// (390x844, a finger), drop below the bar (unified.css), so the root says so by a mark of its own
// (`data-u-toast-phone-act`, never `data-u-toast-persistent`, which an open ask reads), the wizard's first row starts
// 8px or more under it and is pressable, and as it leaves the height stays its own (never 52) until mark and height go
// together. On the desktop (1440x900, a mouse) and the tablet (834x1194, a finger) it keeps the corner: no mark, the
// column at 20px. On the desktop a short toast raised in front of a tall one (Update ready) eases the tall one to its cut
// over several frames, never in one step (#32068 N3). `--shots <dir>` writes these as `act-<view>-<dark|light>.png` and
// `deck-desktop-<dark|light>.png`.
//
//   CHROME=/path/to/chrome node test/channel-setup-update-toast.test.mjs [--shots <dir>] [--print] [--print-views a,b] [--quality 80]

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";

const args = process.argv.slice(2);
const shotsAt = args.indexOf("--shots");
const out = shotsAt >= 0 ? resolve(args[shotsAt + 1] ?? "wizard-toast-shots") : null;
const print = args.includes("--print");
/** The sheets' WebP quality (`--quality 60`): lower for a sandbox whose output keeps only its newest 512 KB. */
const qi = args.indexOf("--quality");
const quality = qi >= 0 ? Number(args[qi + 1]) || 80 : 80;
const pvi = args.indexOf("--print-views");
const printViews = pvi >= 0 ? (args[pvi + 1] ?? "").split(",").filter(Boolean) : null;
if (out) mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;

// The mice first, on the tab openApp gave a mouse: touch is never turned off on it (on Chrome 151 the call alone drops
// the launch flags' mouse; layout-lint.mjs, setViewport). The fingers after.
// `beside`: a pane of 1528px or more, where the column clears the toast's side and keeps its own top. `sidebar`: the
// sidebar's width the member chose (`pill.sidebar.width.v1`, sidebarResize.ts); left out, its default, a fifth of the
// window: 1920 - 53 - 384 = 1483; at 232, 1635; at 480, 1387.
const VIEWS = [
  { name: "wide", width: 1920, height: 1080, finger: false, beside: false },
  { name: "wide-232", width: 1920, height: 1080, finger: false, beside: true, sidebar: 232 },
  { name: "wide-480", width: 1920, height: 1080, finger: false, beside: false, sidebar: 480 },
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
];
/** The pointer the page reads, as layout-lint reads it back (`POINTER_EXPR`). */
const POINTER_EXPR = `['(any-hover: hover)', '(any-hover: none)', '(pointer: fine)', '(pointer: coarse)'].filter((q) => matchMedia(q).matches).join(' ')`;
const POINTER_MEDIA = { finger: "(any-hover: none) (pointer: coarse)", mouse: "(any-hover: hover) (pointer: fine)" };

const CARD = `document.querySelector('.u-toast-card[data-update=ready]')`;
const WIDTH_KEY = "pill.sidebar.width.v1";
const PANE = `document.querySelector('.uw-page > .u-body')`;
const COL = `document.querySelector('.uw-page > .u-body > .u-col')`;
const LIVE = `document.querySelectorAll('.u-toasts .u-toast-item:not([data-leaving])')`;
/** A toast that goes: long enough to read, still one that goes (`duration > 0`). */
const SAVED = `(__pill.toast({ id: "saved", text: "Saved", duration: 6000 }), true)`;
/** Every toast card standing still, and the column's padding done moving. */
const still = `(() => { const els = [...document.querySelectorAll('.u-toasts .u-toast-item')]; const col = ${COL}; return !!col && !col.getAnimations().length && els.every((e) => !e.dataset.entering && !e.getAnimations({ subtree: true }).length); })()`;
/** The root's mark and height, the column's top, the toasts up and the front one's height: all in one breath. */
const rootState = `(() => { const r = document.documentElement; const live = [...${LIVE}]; const front = live.find((e) => e.dataset.index === '0'); return { mark: r.dataset.uToastPersistent ?? null, h: r.style.getPropertyValue('--u-toast-persistent-h').trim(), pad: parseFloat(getComputedStyle(${COL}).paddingTop), liveToasts: live.length, front: front ? front.offsetHeight : 0 }; })()`;

/**
 * Where the update card stands against what the page shows under it: each element's box, whether it is clear of the
 * card by 8px (below it) or beside it, the column's content edge, and what a press reaches at each pressable one's
 * centre and, where it runs under the card's span, at its right end.
 */
const measure = (sels, press) => `(() => {
  const r = (el) => { const b = el.getBoundingClientRect(); return { top: Math.round(b.top * 10) / 10, bottom: Math.round(b.bottom * 10) / 10, left: Math.round(b.left), right: Math.round(b.right) }; };
  if (!${CARD}) return null;
  // At the top, where scrolling cannot help: the case that trapped the first row.
  document.querySelector('.uw-page > .u-body').scrollTop = 0;
  // The deck: every card drawn, front and peeking, as one box (the cards behind are scaled down; the front is not).
  const cards = [...document.querySelectorAll('.u-toasts .u-toast-item:not([data-leaving]):not([data-tucked]) .u-toast-card')].map((e) => e.getBoundingClientRect()).filter((b) => b.width > 0);
  const c = { top: Math.round(Math.min(...cards.map((b) => b.top)) * 10) / 10, bottom: Math.round(Math.max(...cards.map((b) => b.bottom)) * 10) / 10, left: Math.round(Math.min(...cards.map((b) => b.left))), right: Math.round(Math.max(...cards.map((b) => b.right))), cards: cards.length };
  const pane = Math.round(${PANE}.getBoundingClientRect().width * 10) / 10;
  const col = ${COL}; const cb = col.getBoundingClientRect(); const cs = getComputedStyle(col);
  const colRight = Math.round((cb.right - parseFloat(cs.paddingRight)) * 10) / 10;
  const items = [];
  for (const sel of ${J(sels)}) for (const el of document.querySelectorAll(sel)) {
    const b = el.getBoundingClientRect(); if (b.width <= 0 || b.height <= 0) continue;
    const x = r(el);
    const across = x.left < c.right && x.right > c.left;
    const down = x.top < c.bottom && x.bottom > c.top;
    items.push({ sel, text: (el.querySelector('.u-row-n')?.textContent ?? el.textContent).trim().slice(0, 40), ...x, across, overlap: across && down, gap: Math.round((x.top - c.bottom) * 10) / 10 });
  }
  const hits = [];
  const name = (el) => (el.querySelector('.u-row-n')?.textContent ?? el.textContent).trim().slice(0, 40);
  const hit = (el, x, y, where) => { const at = document.elementFromPoint(x, y); hits.push({ text: name(el), where, x: Math.round(x), y: Math.round(y), row: !!at && (at === el || el.contains(at)), toast: !!at?.closest('.u-toasts, .u-toast-stack, .u-toast-card') }); };
  for (const [sel, every] of ${J(press)}) {
    const els = [...document.querySelectorAll(sel)].filter((el) => el.getBoundingClientRect().height > 0);
    for (const el of every ? els : [els[0], els[els.length - 1]].filter(Boolean)) {
      el.scrollIntoView({ block: 'nearest' });
      const b = el.getBoundingClientRect();
      const y = b.top + b.height / 2;
      hit(el, b.left + b.width / 2, y, 'centre');
      // Under the card's span (its right end, where the toast stands above): the press still reaches the row.
      if (b.right > c.left && b.left < c.right) hit(el, Math.max(b.left + 4, Math.min(b.right - 20, c.right - 20)), y, 'under-toast');
    }
  }
  document.querySelector('.uw-page > .u-body').scrollTop = 0;
  return { card: c, pane, colRight, items, hits };
})()`;

function clear(geo, what, wide = false) {
  assert.ok(geo, `${what}: the update card is drawn`);
  assert.ok(geo.items.length > 0, `${what}: the page has content to measure`);
  for (const it of geo.items) {
    assert.equal(it.overlap, false, `${what}: ${it.sel} "${it.text}" overlaps the update card ${J(geo.card)} at ${J(it)}`);
    if (wide) assert.equal(it.across, false, `${what}: ${it.sel} "${it.text}" runs under the card's span ${J(geo.card)} at ${J(it)}`);
    else assert.ok(it.gap >= 8, `${what}: ${it.sel} "${it.text}" starts ${it.gap}px under the card (at least 8)`);
  }
  if (wide) assert.ok(geo.card.left - geo.colRight >= 12, `${what}: the column's content ends ${geo.card.left - geo.colRight}px left of the card (at least 12)`);
  assert.ok(geo.hits.length > 0, `${what}: something pressed`);
  for (const h of geo.hits) assert.ok(h.row && !h.toast, `${what}: a press at "${h.text}" (${h.where}, ${h.x},${h.y}) reaches it, not the toast (${J(h)})`);
}

/** What the page shows, for a wait that ran out. */
const DIAG = `({ href: location.href, mode: document.documentElement.dataset.mode ?? null, uAt: document.documentElement.dataset.uAt ?? null, pill: typeof __pill !== 'undefined', uw: !!document.querySelector('.uw'), rows: document.querySelectorAll('.uw .uw-rows .u-row').length, provs: document.querySelectorAll('.uw .uw-prov').length, title: document.querySelector('.uw .u-bar-who')?.textContent?.trim() ?? null, text: (document.body?.innerText ?? '').replace(/\\s+/g, ' ').slice(0, 300) })`;
/** Waits as `app.until` does; when it runs out, says what the page showed. */
async function ready(app, expression, ms, what) {
  try {
    return await app.until(expression, ms);
  } catch (e) {
    const seen = await app.run(DIAG).catch((x) => `(unread: ${x.message})`);
    throw new Error(`${what}: ${e.message}\nthe page: ${J(seen)}`);
  }
}

const report = [];
const shots = [];

test("the wizard under Update ready: clear, pressable, and back in place once it goes; a toast that goes alone moves nothing", { timeout: 900_000 }, async (t) => {
  const app = await openApp({ width: 1920, height: 1080, hover: true, plugins: true, scale: 1, signal: t.signal });
  const shoot = async (v, mode, route) => {
    if (!out) return;
    await app.until(still, 10_000).catch(() => {});
    await wait(150);
    const file = `${v.name}-${mode === "ink" ? "dark" : "light"}-${route}`;
    const full = await app.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(out, `${file}.png`), Buffer.from(full.data, "base64"));
    shots.push({ view: v.name, label: `${v.name} ${v.width}x${v.height} · ${mode === "ink" ? "Dark" : "Light"} · ${route} + Update ready`, png: full.data });
    console.log(`shot ${file}.png`);
  };
  try {
    for (const v of VIEWS) {
      await app.send("Emulation.setDeviceMetricsOverride", { width: v.width, height: v.height, deviceScaleFactor: 1, mobile: v.finger });
      if (v.finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      const pointer = v.finger ? POINTER_MEDIA.finger : POINTER_MEDIA.mouse;
      const phone = v.width <= 600;
      const basePad = phone ? 8 : 20;
      /** The column's top with a deck of height `h` up: the deck plus 12px under it, or its own in a pane of 1528px or more. */
      const padFor = (h) => (v.beside ? basePad : phone ? 32 + h : 40 + h);
      // The sidebar as wide as the member left it: written on the app's own page (same origin) before this view loads.
      if (v.sidebar) await app.run(`(localStorage.setItem(${J(WIDTH_KEY)}, ${J(String(v.sidebar))}), true)`);
      for (const mode of ["ink", "paper"]) {
        const what = `${v.name} ${mode}`;
        // Each mode from a page of its own: nothing the last one held in memory comes with it.
        await app.send("Page.navigate", { url: "about:blank" });
        await wait(300);
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/assistant/lines/add` });
        await ready(app, `typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && document.documentElement.dataset.uAt === ${J(phone ? "phone" : "desk")} && document.querySelectorAll('.uw .uw-rows .u-row').length >= 3`, 45_000, `${what}: step 1 drawn`);
        assert.equal(await app.run(POINTER_EXPR), pointer, `${what}: the page reads the pointer it was given`);
        const paneW = await app.run(`${PANE}.getBoundingClientRect().width`);
        if (v.width > 600) assert.equal(paneW >= 1528, !!v.beside, `${what}: the pane is ${paneW}px (${v.beside ? "1528 or more" : "under 1528"})`);
        await ready(app, `${LIVE}.length === 0`, 15_000, `${what}: no toast up as the page opens`);
        await app.until(still, 10_000);

        // At rest: no mark, the column at its own top.
        let s = await app.run(rootState);
        assert.deepEqual(s, { mark: null, h: "", pad: basePad, liveToasts: 0, front: 0 }, `${what}: nothing up, the column at its own top`);

        // A toast that goes, alone, keeps the corner and moves nothing: read in the same breath as the toast up.
        await app.run(SAVED);
        await app.until(`${LIVE}.length === 1`, 5_000);
        await app.until(still, 5_000);
        s = await app.run(rootState);
        assert.ok(s.liveToasts >= 1 && s.mark === null && s.h === "" && s.pad === basePad, `${what}: "Saved" up alone sets no mark, no height and moves nothing (${J(s)})`);
        await app.run(`(document.querySelector('.u-toast-item[data-toast="saved"] .u-toast-x').click(), true)`);
        await app.until(`!document.querySelector('.u-toasts .u-toast-item')`, 10_000);

        // Update ready, which stays: the mark, its height, and the column under it (in a pane of 1528px or more, beside it).
        await app.run(`(__pill.showUpdate("9.9.9"), true)`);
        await ready(app, `${CARD} && document.documentElement.dataset.uToastPersistent === '1'`, 10_000, `${what}: Update ready up`);
        await app.until(still, 10_000);
        s = await app.run(rootState);
        const h = parseFloat(s.h);
        assert.ok(h > 0, `${what}: --u-toast-persistent-h is a height (${s.h})`);
        const cardH = await app.run(`Math.ceil(${CARD}.closest('.u-toast-item').offsetHeight)`);
        assert.equal(h, cardH, `${what}: one card up, the height is its own`);
        assert.equal(s.pad, padFor(h), `${what}: the column's top with Update ready up`);
        const press = [[".uw .uw-rows .u-row", false]];
        const add = await app.run(measure([".uw .uw-step", ".uw .uw-choose", ".uw .uw-rows .u-row"], press));
        clear(add, `${what} step 1`, v.beside);
        if (!v.beside) assert.ok(add.hits.some((x) => x.where === "under-toast"), `${what}: a row's right end under the card's span was pressed (${J(add.hits)})`);
        await shoot(v, mode, "add");

        // A toast that goes, raised in front of Update ready: the deck deepens to the front card and its 10px peek, never
        // under Update ready's own height (a shorter one cuts it to the deck, and the column holds still rather than rising
        // and falling again: kit/Toast.tsx); the column follows and stays clear; once it goes, Update ready's own again.
        await app.run(SAVED);
        await app.until(`${LIVE}.length === 2`, 5_000);
        await app.until(still, 10_000);
        const both = await app.run(`({ s: ${rootState}, geo: ${measure([".uw .uw-step", ".uw .uw-choose", ".uw .uw-rows .u-row"], press)} })`);
        assert.equal(both.s.liveToasts, 2, `${what}: Update ready and "Saved" both up (${J(both.s)})`);
        assert.equal(both.s.mark, "1", `${what}: still marked with "Saved" in front`);
        assert.equal(parseFloat(both.s.h), Math.max(Math.ceil(both.s.front + 10), cardH), `${what}: the deck at rest is the front card plus its 10px peek, never under Update ready's own (${cardH}) (${J(both.s)})`);
        assert.equal(both.s.pad, padFor(parseFloat(both.s.h)), `${what}: the column follows the deeper deck`);
        clear(both.geo, `${what} step 1 with "Saved" in front`, v.beside);
        await ready(app, `${LIVE}.length === 1 && !!${CARD}`, 12_000, `${what}: "Saved" gone by itself`);
        await app.until(still, 10_000);
        const after = await app.run(rootState);
        assert.deepEqual([after.mark, parseFloat(after.h), after.pad], ["1", cardH, padFor(cardH)], `${what}: "Saved" gone, Update ready's own height again (${J(after)})`);

        // iMessage's providers, the toast still up.
        if (phone) {
          const at = await app.run(`(() => { const row = [...document.querySelectorAll('.uw .uw-rows .u-row')].find((r) => r.querySelector('.u-row-n')?.textContent.trim() === 'iMessage'); row.scrollIntoView({ block: 'nearest' }); const b = row.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
          await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: at.x, y: at.y, id: 1 }] });
          await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        } else {
          await app.run(`(location.hash = '#/assistant/lines/add-imessage', true)`);
        }
        await ready(app, `/Choose how iMessage connects/.test(document.querySelector(${J(phone ? ".uw .uw-lead" : ".uw .uw-h3")})?.textContent ?? '')`, 10_000, `${what}: iMessage's providers`);
        assert.ok(await app.run(`!!${CARD}`), `${what}: Update ready is still up on the providers`);
        await app.until(still, 10_000);
        const provs = phone
          ? await app.run(measure([".uw .uw-lead", ".uw .uw-rows .u-row"], [[".uw .uw-rows .u-row", false]]))
          : await app.run(
              measure(
                [".uw .uw-step", ".uw .uw-prov-top", ".uw .uw-provs", ".uw .uw-prov"],
                [
                  [".uw .uw-prov .uw-prov-go button", false],
                  [".uw .uw-prov-top button", true],
                ],
              ),
            );
        clear(provs, `${what} iMessage providers`, v.beside);
        if (phone) {
          const names = provs.items.filter((i) => i.sel.endsWith(".u-row")).map((i) => i.text);
          for (const n of ["Sendblue", "Linq", "Photon"]) assert.ok(names.some((t) => t.startsWith(n)), `${what}: ${n} is a provider row (${J(names)})`);
        } else {
          assert.ok(provs.hits.some((x) => x.text === "Other channels"), `${what}: "Other channels" was pressed (${J(provs.hits)})`);
          if (!v.beside) assert.ok(provs.hits.some((x) => x.text === "Other channels" && x.where === "under-toast"), `${what}: "Other channels" sits under the card's span and was pressed there (${J(provs.hits)})`);
        }
        if (!v.beside) await shoot(v, mode, "add-imessage");

        report.push({
          view: `${v.name} ${v.width}x${v.height}${v.sidebar ? ` sidebar ${v.sidebar}` : ""}`,
          pane: add.pane,
          mode: mode === "ink" ? "Dark" : "Light",
          pointer: await app.run(POINTER_EXPR),
          toast: add.card,
          persistentH: h,
          colPaddingTop: s.pad,
          colRight: add.colRight,
          sideGap: Math.round((add.card.left - add.colRight) * 10) / 10,
          addFirstTop: Math.min(...add.items.map((i) => i.top)),
          addGap: Math.min(...add.items.map((i) => i.gap)),
          combinedH: parseFloat(both.s.h),
          combinedFront: both.s.front,
          combinedDeck: both.geo.card,
          combinedPad: both.s.pad,
          combinedGap: Math.min(...both.geo.items.map((i) => i.gap)),
          provFirstTop: Math.min(...provs.items.map((i) => i.top)),
          provGap: Math.min(...provs.items.map((i) => i.gap)),
          hits: [...add.hits, ...provs.hits].map((x) => `${x.text}@${x.where}:${x.row && !x.toast ? "row" : "BLOCKED"}`),
        });

        // Dismissed with its ×: the mark and the height go, and the column goes back to its own top.
        await app.run(`(${CARD}.querySelector('.u-toast-x').click(), true)`);
        await ready(app, `!document.querySelector('.u-toasts .u-toast-item') && !document.documentElement.dataset.uToastPersistent`, 10_000, `${what}: dismissed`);
        await app.until(still, 10_000);
        s = await app.run(rootState);
        assert.deepEqual(s, { mark: null, h: "", pad: basePad, liveToasts: 0, front: 0 }, `${what}: dismissed, the column is back at its own top`);
      }
      // The sidebar back to its own width, so no later view is measured beside the widest.
      if (v.sidebar) await app.run(`(localStorage.removeItem(${J(WIDTH_KEY)}), true)`);
    }

    console.log("geometry " + J(report));
    for (const r of report)
      console.log(
        `geometry ${r.view} ${r.mode} [${r.pointer}]: pane=${r.pane} toast=${r.toast.top}..${r.toast.bottom} x${r.toast.left}..${r.toast.right} colRight=${r.colRight} sideGap=${r.sideGap} h=${r.persistentH} pad=${r.colPaddingTop} addFirstTop=${r.addFirstTop} (gap ${r.addGap}) | +Saved: deck=${r.combinedDeck.top}..${r.combinedDeck.bottom} x${r.combinedDeck.left}..${r.combinedDeck.right} (${r.combinedDeck.cards} cards) front=${r.combinedFront} h=${r.combinedH} pad=${r.combinedPad} gap=${r.combinedGap} | provFirstTop=${r.provFirstTop} (gap ${r.provGap}) | hits=${r.hits.join(",")}`,
      );

    if (out && shots.length) {
      // One sheet per viewport at 1x, Dark over Light, the two routes across: sharp enough to check a 1px edge.
      await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
      const sheets = [];
      for (const v of VIEWS) {
        const tiles = shots.filter((t) => t.view === v.name);
        const figs = tiles.map((t) => `<figure><img src="data:image/png;base64,${t.png}"><figcaption>${t.label}</figcaption></figure>`).join("");
        await app.run(`(() => { document.open(); document.write(${J(`<!doctype html><style>body{margin:0;padding:16px;background:#888;font:12px/16px system-ui;display:grid;grid-template-columns:repeat(2,auto);gap:12px;align-items:start;width:max-content}figure{margin:0}img{display:block;border:1px solid #444}figcaption{padding-top:4px;color:#111}</style>${figs}`)}); document.close(); return true; })()`);
        await wait(800);
        const size = await app.run(`({ w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight })`);
        const shot = await app.send("Page.captureScreenshot", { format: "webp", quality, captureBeyondViewport: true, clip: { x: 0, y: 0, width: size.w, height: size.h, scale: 1 } });
        const name = `${v.name}-1x.webp`;
        writeFileSync(join(out, name), Buffer.from(shot.data, "base64"));
        console.log(`sheet ${join(out, name)} ${size.w}x${size.h}: ${Math.round((shot.data.length * 0.75) / 1024)} KB`);
        sheets.push(name);
      }
      if (print) {
        for (const name of sheets.filter((n) => !printViews || printViews.includes(n.replace(/-1x\.webp$/, "")))) {
          console.log(`=====BEGIN ${name} BASE64=====`);
          const b64 = readFileSync(join(out, name)).toString("base64");
          for (let i = 0; i < b64.length; i += 4000) console.log(b64.slice(i, i + 4000));
          console.log(`=====END ${name} BASE64=====`);
        }
      }
    }
  } finally {
    await app.close();
  }
});

/** A toast with an action, alone: seven seconds, an Undo (#24074). */
const REMOVED = `(__pill.toast({ id: "removed", text: "Removed", action: { label: "Undo", run() {} } }), true)`;
/** The root's two marks and height, the column's top, and the toast's own card: in one breath. */
const actState = `(() => { const r = document.documentElement; const el = document.querySelector('.u-toast-item[data-toast="removed"]'); return { persistent: r.dataset.uToastPersistent ?? null, act: r.dataset.uToastPhoneAct ?? null, h: r.style.getPropertyValue('--u-toast-persistent-h').trim(), pad: parseFloat(getComputedStyle(${COL}).paddingTop), card: el ? Math.ceil(el.offsetHeight) : 0, leaving: el?.dataset.leaving === '1', stackAct: document.querySelector('.u-toast-stack')?.dataset.act ?? null }; })()`;
/** The action toast's card against step 1's first rows: their gap under it, and what a press at the first row's centre reaches. */
const actGeo = `(() => {
  document.querySelector('.uw-page > .u-body').scrollTop = 0;
  const card = document.querySelector('.u-toast-item[data-toast="removed"]:not([data-leaving]) .u-toast-card');
  if (!card) return null;
  const c = card.getBoundingClientRect();
  const items = [...document.querySelectorAll('.uw .uw-step, .uw .uw-choose, .uw .uw-rows .u-row')].map((el) => { const b = el.getBoundingClientRect(); return { top: Math.round(b.top * 10) / 10, gap: Math.round((b.top - c.bottom) * 10) / 10, across: b.left < c.right && b.right > c.left, overlap: b.left < c.right && b.right > c.left && b.top < c.bottom && b.bottom > c.top }; }).filter((i) => i.across);
  const row = document.querySelector('.uw .uw-rows .u-row'); const rb = row.getBoundingClientRect();
  const at = document.elementFromPoint(rb.left + rb.width / 2, rb.top + rb.height / 2);
  return { card: [Math.round(c.top), Math.round(c.bottom), Math.round(c.left), Math.round(c.right)], items, firstGap: items.length ? Math.min(...items.map((i) => i.gap)) : null, overlap: items.some((i) => i.overlap), rowHit: !!at && (at === row || row.contains(at)), toastHit: !!at?.closest('.u-toasts, .u-toast-stack, .u-toast-card') };
})()`;
/**
 * "Saved" raised in front of Update ready, and Update ready's card drawn height read every frame for 600ms: the cut
 * eases over several frames from its whole height (#32068 N3).
 */
const deckEase = `new Promise((done) => {
  const back = ${CARD};
  const start = back.getBoundingClientRect().height;
  ${SAVED};
  const seen = [];
  const t0 = performance.now();
  const step = () => { seen.push(Math.round(back.getBoundingClientRect().height * 10) / 10); if (performance.now() - t0 < 600) requestAnimationFrame(step); else done({ start: Math.round(start * 10) / 10, seen, capped: back.closest('.u-toast-item').dataset.capped ?? null, reduce: matchMedia('(prefers-reduced-motion: reduce)').matches }); };
  requestAnimationFrame(step);
})`;

test("the wizard under a toast with an action: cleared below it on the phone by its own mark, the corner kept elsewhere (#24074)", { timeout: 600_000 }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, plugins: true, scale: 1, signal: t.signal });
  const shot = async (file) => {
    if (!out) return;
    await app.until(still, 10_000).catch(() => {});
    await wait(150);
    const full = await app.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(out, `${file}.png`), Buffer.from(full.data, "base64"));
    console.log(`shot ${file}.png`);
  };
  try {
    // The mouse first: touch is never turned off on the tab openApp gave a mouse (see VIEWS above).
    for (const v of [
      { name: "desktop", width: 1440, height: 900, finger: false },
      { name: "tablet", width: 834, height: 1194, finger: true },
      { name: "phone", width: 390, height: 844, finger: true },
    ]) {
      await app.send("Emulation.setDeviceMetricsOverride", { width: v.width, height: v.height, deviceScaleFactor: 1, mobile: v.finger });
      if (v.finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      const phone = v.width <= 600;
      const basePad = phone ? 8 : 20;
      for (const mode of ["ink", "paper"]) {
        const what = `${v.name} ${mode}`;
        await app.send("Page.navigate", { url: "about:blank" });
        await wait(300);
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/assistant/lines/add` });
        await ready(app, `typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && document.documentElement.dataset.uAt === ${J(phone ? "phone" : "desk")} && document.querySelectorAll('.uw .uw-rows .u-row').length >= 3`, 45_000, `${what}: step 1 drawn`);
        assert.equal(await app.run(POINTER_EXPR), v.finger ? POINTER_MEDIA.finger : POINTER_MEDIA.mouse, `${what}: the page reads the pointer it was given`);
        await ready(app, `${LIVE}.length === 0`, 15_000, `${what}: no toast up as the page opens`);
        await app.until(still, 10_000);
        let s = await app.run(actState);
        assert.deepEqual([s.persistent, s.act, s.h, s.pad], [null, null, "", basePad], `${what}: nothing up, the column at its own top (${J(s)})`);

        await app.run(REMOVED);
        await app.until(`${LIVE}.length === 1`, 5_000);
        await app.until(still, 10_000);
        const up = await app.run(`({ s: ${actState}, geo: ${actGeo} })`);
        console.log(`act-toast ${what}: ${J(up)}`);
        assert.equal(up.s.stackAct, "1", `${what}: the stack says a toast with an action is up`);
        assert.equal(up.s.persistent, null, `${what}: never marked as a toast that stays (${J(up.s)})`);
        if (phone) {
          assert.equal(up.s.act, "1", `${what}: the root says an action's toast stands below the bar (${J(up.s)})`);
          assert.equal(parseFloat(up.s.h), up.s.card, `${what}: the height is the one card's own (${J(up.s)})`);
          assert.equal(up.s.pad, 32 + up.s.card, `${what}: the column starts under the card plus 12px (${J(up.s)})`);
          assert.ok(up.geo && up.geo.items.length > 0, `${what}: the first rows run under the card's span (${J(up.geo)})`);
          assert.ok(!up.geo.overlap && up.geo.firstGap >= 8, `${what}: the first row starts ${up.geo.firstGap}px under "Removed" (at least 8) (${J(up.geo)})`);
          assert.ok(up.geo.rowHit && !up.geo.toastHit, `${what}: a press at the first row's centre reaches it, not the toast (${J(up.geo)})`);
        } else {
          assert.deepEqual([up.s.act, up.s.h, up.s.pad], [null, "", basePad], `${what}: "Removed" keeps the corner, no mark, the column at 20px (${J(up.s)})`);
        }
        await shot(`act-${v.name}-${mode === "ink" ? "dark" : "light"}`);

        // Gone with its ×: while it leaves (its action still counted) the height stays its own, never 52 (#24074 M1);
        // then mark and height go together and the column is back at its own top.
        const leave = await app.run(`new Promise((done) => {
          const card = ${up.s.card};
          document.querySelector('.u-toast-item[data-toast="removed"] .u-toast-x').click();
          const seen = [];
          const t0 = performance.now();
          const step = () => { const x = ${actState}; seen.push([x.act, x.h, x.leaving]); if (document.querySelector('.u-toast-item[data-toast="removed"]') && performance.now() - t0 < 2000) requestAnimationFrame(step); else done({ card, seen }); };
          requestAnimationFrame(step);
        })`);
        for (const [act, h] of leave.seen) {
          if (phone && act === "1") assert.equal(parseFloat(h), leave.card, `${what}: leaving, the height stays its own (${J(leave)})`);
          else assert.deepEqual([act, h], [null, ""], `${what}: leaving, no mark and no height off the phone, or both gone together (${J(leave)})`);
        }
        if (phone) assert.ok(leave.seen.some(([act, , leaving]) => act === "1" && leaving), `${what}: the mark held while it left (${J(leave)})`);
        await ready(app, `!document.querySelector('.u-toasts .u-toast-item') && !document.documentElement.dataset.uToastPhoneAct`, 10_000, `${what}: "Removed" dismissed`);
        await app.until(still, 10_000);
        s = await app.run(actState);
        assert.deepEqual([s.persistent, s.act, s.h, s.pad], [null, null, "", basePad], `${what}: dismissed, the column is back at its own top (${J(s)})`);

        if (v.name === "desktop") {
          // A short toast raised in front of a tall one: the tall one eases to its cut, never in one step (#32068 N3).
          await app.run(`(__pill.showUpdate("9.9.9"), true)`);
          await ready(app, `${CARD} && document.documentElement.dataset.uToastPersistent === '1'`, 10_000, `${what}: Update ready up`);
          await app.until(still, 10_000);
          const ease = await app.run(deckEase);
          console.log(`deck-ease ${what}: ${J(ease)}`);
          const end = ease.seen[ease.seen.length - 1];
          // Update ready stands taller than "Saved" and its peek: behind it, it is cut, so the ease is always measured.
          if (!ease.reduce) assert.equal(ease.capped, "1", `${what}: Update ready, behind "Saved", is cut to the deck (${J(ease)})`);
          if (ease.capped === "1" && !ease.reduce) {
            const between = ease.seen.filter((x) => x < ease.start - 1 && x > end + 1);
            assert.ok(between.length >= 2, `${what}: the cut eases over frames from ${ease.start} to ${end} (${J(ease.seen)})`);
            const drops = ease.seen.map((x, i) => (i ? ease.seen[i - 1] - x : ease.start - x));
            assert.ok(Math.max(...drops) < ease.start - end, `${what}: never the whole cut in one frame (${J(ease.seen)})`);
          } else console.log(`deck-ease ${what}: no cut to ease (${ease.capped}, reduce ${ease.reduce})`);
          await ready(app, `${LIVE}.length === 2`, 5_000, `${what}: both up`);
          await shot(`deck-desktop-${mode === "ink" ? "dark" : "light"}`);
          await app.run(`(document.querySelectorAll('.u-toasts .u-toast-item:not([data-leaving]) .u-toast-x').forEach((x) => x.click()), true)`);
          await ready(app, `!document.querySelector('.u-toasts .u-toast-item')`, 15_000, `${what}: all down`);
        }
      }
    }
  } finally {
    await app.close();
  }
});
