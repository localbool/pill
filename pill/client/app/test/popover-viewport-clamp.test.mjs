// Every floating popover stays inside the window (itm_01MACY25MTCMYVT7V1BBN0TGTP). An iPad Pro 13" on its side
// (1376×1032, by touch): Settings → Voice → Cleanup → Model opened from the middle of the screen ran the model picker
// off the screen's foot, its effort and harness dock cut off, because the picker was 560px tall whatever room its
// placement left. Now every floating popover reads that room (app.css `--u-pop-room`: ui-sdk's
// `--available-height` on the side it chose, less a status bar's or home indicator's inset past the padding, never past
// the window). Read here in the built app: the model picker where it was reported, on a desktop's 1440×900 and
// 1280×720, a phone's sheet left as it was, a thread's More under a mouse, and each popover's rule as the page computes it.
// Then (itm_01MAEDDTTVR1FPAGQ76T2D3HWK) no popover reads ui-sdk's raw room any more (Health, the @ list, Docs' sizes, a
// phone's menus on its side), an entity's card measures the safe area past its own 12px padding, a submenu beside its
// trigger clears both the status bar and the home indicator, and the model picker in a room too short for its list
// (a laptop's 380px window, an iPad on its side with the keys up) keeps two rows and scrolls whole to its dock.
// Then (itm_01MAFMEE2ZN5R105VJAHY0E3P0) Settings' pick list stops over a phone's Dock from inside the page, where the
// page's own `--u-dock` is 0, and above its field clears the field's name, wherever the field is and however it flips.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { cmd } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "");
const read = (p) => strip(readFileSync(join(SRC, p), "utf8"));

// ------------------------------------------------------------------------------------------------- the source

test("the source: one room for every floating popover, phone sheets never reading it", () => {
  const app = read("design/app.css");
  assert.match(app, /:where\(\[data-slot\]\[data-side\]\)\{--u-pop-edge:0px;--u-pop-room:min\(calc\(var\(--available-height,calc\(var\(--app-h,100dvh\) - 16px\)\) - var\(--u-pop-edge\)\),calc\(var\(--app-h,100dvh\) - 16px\)\)\}/, "the room, defined on a placed ui-sdk part");
  assert.match(app, /@property --u-pop-room\{syntax:"\*";inherits:false\}/, "never inherited");
  assert.match(app, /@property --u-pop-edge\{syntax:"\*";inherits:false\}/, "never inherited");
  assert.match(app, /@property --u-pop-pad\{syntax:"\*";inherits:false\}/, "a popover's own padding, never inherited");
  assert.match(app, /:where\(\[data-slot\]\[data-side="bottom"\]\)\{--u-pop-edge:max\(0px,var\(--u-safe-b,0px\) - var\(--u-pop-pad,8px\)\)\}/, "the home indicator past the padding, below");
  assert.match(app, /:where\(\[data-slot\]\[data-side="top"\]\)\{--u-pop-edge:max\(0px,var\(--u-safe-t,0px\) - var\(--u-pop-pad,8px\)\)\}/, "the status bar past the padding, above");
  assert.match(app, /:where\(\[data-slot\]:is\(\[data-side="left"\],\[data-side="right"\]\)\)\{--u-pop-edge:calc\(max\(0px,var\(--u-safe-t,0px\) - var\(--u-pop-pad,8px\)\) \+ max\(0px,var\(--u-safe-b,0px\) - var\(--u-pop-pad,8px\)\)\)\}/, "beside its trigger: both, past the padding");
  // An entity's card is placed 12 from the window's edges (EntityHover.tsx), and measures the safe area past those 12.
  assert.match(readFileSync(join(SRC, "attach/EntityHover.tsx"), "utf8"), /collisionPadding=\{12\}/);
  assert.match(read("design/entity-card.css"), /\.ehc\{--u-pop-pad:12px;/);
  // The kit's sheet restyles nothing shipped (unified-tokens.test.mjs): the room is the app's, never the kit's file.
  assert.doesNotMatch(read("design/unified.css"), /--u-pop-room:|--u-pop-edge:|@property --u-pop/, "the room is defined in app.css only");
  const ROOM = "var\\(--u-pop-room, ?calc\\(var\\(--app-h, ?100dvh\\) - 16px\\)\\)";
  const rules = [
    ["kit/model-picker.css", /\n\.u-mp \{[^}]*height: min\(560px, ROOM, var\(--u-mp-h\)\);/],
    ["design/unified.css", /\n\.u-menu \{[^}]*max-width: min\(320px, calc\(100vw - 16px\)\);[^}]*max-height: min\(420px, ROOM\);/],
    ["design/app.css", /:where\(\.bd \.upop\[role=menu\]:not\(\.pksh, \.u-menu-sheet, \[data-presentation="sheet"\]\)\)\{max-height:ROOM;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin\}/],
    ["design/r5c-polish.css", /\.bd \.pkp\.pkp\.upop:not\(\.pksh\)\{[^}]*max-height:min\(560px,ROOM\);/],
    ["design/app.css", /\.pop\.ik\.upop\{[^}]*max-height:ROOM;[^}]*overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin/],
    ["design/app.css", /\.ab-menu\{[^}]*max-height:ROOM;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin/],
    ["design/app.css", /\.ab-card\{[^}]*max-height:ROOM;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin/],
    ["design/in-app.css", /\.ntp\.ntp-pop \{[^}]*max-height: min\(472px, ROOM\);/],
    ["design/new-project.css", /\.np-ik:not\(\.np-ik-sheet, \[data-presentation="sheet"\]\) \{[^}]*max-height: ROOM;[^}]*overflow-y: auto;[^}]*scrollbar-width: thin;/],
    ["design/first-under-settings.css", /\n\.tipp\{[^}]*max-height:ROOM;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin/],
    ["design/entity-card.css", /\.ehc\{[^}]*max-height:ROOM;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin/],
    ["design/r5a-settings.css", /\.bd \.spk-p\.upop\{[^}]*max-height:min\(320px,ROOM\)/],
    ["shell/session-chrome-pill.css", /\.scp-pop\.pop:not\(\.pksh,\[data-presentation=sheet\]\)\{max-height:ROOM;overflow:hidden\}/],
    ["deliverables/office/css/sheet-po2b.css", /\.pop\.upop\.dlv-filter-pop\{[^}]*max-block-size:min\(420px,ROOM\)/],
    ["deliverables/office/css/sheet-po2b.css", /\.dlv-list-menu\{max-block-size:min\(320px,ROOM\)/],
    ["deliverables/office/css/office.css", /\.upop\.dlv-cap-pop\{[^}]*max-height:ROOM;/],
    ["deliverables/office/sheets-parity.css", /\.dlv-mb-pop\{[^}]*max-block-size:ROOM;/],
    ["deliverables/deliverables.css", /\.dlv-rev-menu\{[^}]*max-height:min\(65vh,ROOM\)/],
    ["shell/health.css", /\.hp\.upop:not\(\.pksh\)\{max-height:ROOM;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin;align-content:start\}/],
    ["design/mentions.css", /\.mnp\{[^}]*max-height:min\(320px,ROOM\);[^}]*overflow:hidden;/],
    ["design/mentions.css", /\.mnp>\.mnli\{[^}]*max-height:var\(--mnp-h\);[^}]*overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin\}/],
    ["deliverables/office/docs-parity.css", /\.dlv-docs-sizes\{min-width:88px;max-height:min\(360px,ROOM\);overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin\}/],
    ["design/sidebar-ux.css", /\.bd \.app\.r27\.phn \.upop\[role=menu\]:not\(\.pksh, \.u-menu-sheet, \[data-presentation="sheet"\]\)\{max-height:ROOM;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin\}/],
  ];
  for (const [file, re] of rules) assert.match(read(file), new RegExp(re.source.replaceAll("ROOM", ROOM)), `${file}: ${re.source.slice(0, 60)}`);
  // Under a finger the menus take app.css's weightless cap too: no heavier rule overrides a list's 320 or the review
  // menu's 65vh there (the touch file keeps only the 44px rows).
  assert.doesNotMatch(read("design/tablet-touch.css"), /\.upop\[role=menu\][^{]*\{[^}]*max-height/, "no touch-only menu cap");
  // No raw `100dvh` cap is left beside `--available-height` on a floating popover (what the keys leave is `--app-h`).
  for (const file of ["design/r5c-polish.css", "deliverables/office/css/office.css", "deliverables/office/sheets-parity.css"])
    assert.doesNotMatch(read(file), /--available-height,\s*(min\(480px,)?calc\((100dvh|var\(--app-h)/, file);
  // Nothing outside app.css reads ui-sdk's raw room: every floating popover reads `--u-pop-room`, which takes the safe
  // area past the padding off it and never passes what the keys leave.
  const raw = [];
  const walk = (dir) => {
    for (const n of readdirSync(join(SRC, dir))) {
      const rel = dir ? `${dir}/${n}` : n;
      if (statSync(join(SRC, rel)).isDirectory()) walk(rel);
      else if (/\.(css|tsx?|jsx?)$/.test(n) && rel !== "design/app.css" && /var\(\s*--available-height/.test(readFileSync(join(SRC, rel), "utf8"))) raw.push(rel);
    }
  };
  walk("");
  assert.deepEqual(raw, [], "no popover reads the raw --available-height outside app.css");
  // The picker's list keeps two rows (its view's own one, or none, at fewer) and the panel scrolls whole below that.
  const mp = read("kit/model-picker.css");
  assert.match(mp, /\n\.u-mp \{\s*display: grid;\s*grid-template-columns: minmax\(0, 1fr\);\s*grid-template-rows: minmax\(0, 1fr\);/);
  assert.match(mp, /\n\.u-mp-in \{[^}]*grid-template-rows: auto auto minmax\(calc\(min\(2, var\(--u-mp-rows, 2\)\) \* var\(--u-row\) \+ var\(--u-mp-foot\)\), 1fr\) auto;[^}]*height: 100%;\s*overflow-x: clip;\s*overflow-y: auto;\s*overscroll-behavior: contain;\s*scrollbar-width: thin;/);
  // Short, the panel's bar is the only one and the list hands its scroll on (ModelPicker.tsx marks it `data-short`).
  assert.match(mp, /\n\.u-mp-in\[data-short\] > \.u-mp-list \{\s*scrollbar-width: none;\s*overscroll-behavior: auto;\s*\}/);
  assert.match(readFileSync(join(SRC, "kit/ModelPicker.tsx"), "utf8"), /new ResizeObserver\(\(\) => \{\s*inn\?\.toggleAttribute\("data-short", inn\.scrollHeight > inn\.clientHeight \+ 1\);\s*reveal\(\);\s*\}\);\s*queueMicrotask\(\(\) => \[inn, wrap, foot\]\.forEach\(\(el\) => el && ro\.observe\(el\)\)\);\s*onCleanup\(\(\) => ro\.disconnect\(\)\);/);
  // The picker never measures at the room an earlier opening left (its box reused while it is still going).
  const tsx = readFileSync(join(SRC, "kit/ModelPicker.tsx"), "utf8");
  assert.match(tsx, /if \(change === "open"\) \{[\s\S]*?box\?\.style\.removeProperty\("--available-height"\);\s*box\?\.style\.removeProperty\("--available-width"\);[\s\S]*?setOpen\(o\);/);
});

// ------------------------------------------------------------------------------------------------- the cascade, computed

// Each popover's box, made under the app's frame as ui-sdk leaves it once placed (its part's `data-slot`, `data-side`,
// the room inline), and its cap read as the page computes it, twice: with no safe area every reader is the room (200),
// or its own smaller cap; with a 20px home indicator every reader below is 188 (above, a 30px status bar: 178; an
// entity's card, 12 padding: 192; beside its trigger, both: 166), so each one reads the room (`--u-pop-room`), never
// ui-sdk's raw `--available-height`. A phone's sheet never takes the room, nor does an element of the app's own
// that only carries `data-side`. Pill Office's own sheets (office.css, sheet-po2b.css, sheets-parity.css) load with the
// Office chunk only, so they are read in the source above; a menu among them still takes app.css's room (read here).
test("the cascade: every floating popover's cap is the room its placement leaves; sheets keep their own", async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    await app.until(`!!document.querySelector('.bd')`, 15_000);
    const got = await app.run(`(() => {
      const bd = document.querySelector('.bd');
      const POP = 'popover-content', MENU = 'menu-content', HOVER = 'hover-card-content';
      // A phone's frame on its side (sidebar-ux.css: \`.bd .app.r27.phn\`), for its menus.
      const phn = document.createElement('div');
      phn.className = 'app r27 phn';
      bd.append(phn);
      const make = (cls, attrs = {}, rows, into = bd) => {
        const e = document.createElement('div');
        e.className = cls;
        for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
        e.style.setProperty('--available-height', '200px');
        if (rows) e.style.setProperty('--u-mp-rows', rows);
        into.append(e);
        // The @ list scrolls in its own list, held to the box's cap (the box clips its corners).
        const list = /(^| )mnp( |$)/.test(cls) ? e.appendChild(Object.assign(document.createElement('div'), { className: 'mnli' })) : null;
        const cs = getComputedStyle(e);
        const out = { max: cs.maxHeight, h: cs.height, oy: cs.overflowY, mw: cs.maxWidth, ...(list ? { list: { max: getComputedStyle(list).maxHeight, oy: getComputedStyle(list).overflowY } } : {}) };
        e.remove();
        return out;
      };
      const B = { 'data-slot': POP, 'data-side': 'bottom' }, M = { 'data-slot': MENU, 'data-side': 'bottom', role: 'menu' };
      const readers = () => ({
        uMenu: make('u-menu u-on-float', M),
        upopMenu: make('pop upop', M),
        upopMenuTop: make('pop upop', { ...M, 'data-side': 'top' }),
        listMenu: make('pop upop dlv-menu dlv-list-menu', M),
        revMenu: make('pop upop dlv-menu dlv-rev-menu', M),
        mbPop: make('pop upop dlv-mb-pop', M),
        ntp: make('ntp ntp-pop upop', B),
        scp: make('scp-pop pop upop', B),
        npIk: make('np-ik u-on-float u-kit', B),
        ik: make('pop ik upop', B),
        abMenu: make('upop ab-menu', B),
        abCard: make('upop ab-card', B),
        tipp: make('tipp upop dict-pop', B),
        ehc: make('ehc', { 'data-slot': HOVER, 'data-side': 'bottom' }),
        spk: make('spk-p upop', B),
        pkp: make('pkp upop', B),
        mp: make('u-mp u-on-float u-kit', B, '20'),
        hp: make('hp upop', { 'data-slot': POP, 'data-side': 'top' }),
        mnp: make('mnp upop', { 'data-slot': 'trigger-menu-content', 'data-side': 'top' }),
        docsSizes: make('pop upop dlv-menu dlv-docs-pop dlv-docs-sizes', M),
        phnMenu: make('pop upop', M, undefined, phn),
        ehcTop: make('ehc', { 'data-slot': HOVER, 'data-side': 'top' }),
        ehcRight: make('ehc', { 'data-slot': HOVER, 'data-side': 'right' }),
        subRight: make('pop upop', { ...M, 'data-side': 'right' }),
        subLeft: make('pop upop', { ...M, 'data-side': 'left' }),
      });
      const o = { plain: readers() };
      o.uMenuSheet = make('u-menu u-menu-sheet', M);
      o.upopMenuPksh = make('pop upop pksh', M);
      o.npIkSheet = make('np-ik np-ik-sheet u-on-panel u-kit', B);
      o.mpSheet = make('u-mp u-mp-sheet u-on-panel u-kit', B, '20');
      o.pkpSheet = make('pkp upop pksh', B);
      o.phnPksh = make('pop upop pksh', M, undefined, phn);
      o.phnSheet = make('pop upop', { ...M, 'data-presentation': 'sheet' }, undefined, phn);
      o.phnHpSheet = make('hp upop pksh', { 'data-slot': POP, 'data-side': 'top' }, undefined, phn);
      o.upopMenuUnplaced = make('pop upop', { 'data-slot': MENU, role: 'menu' });
      // An element of the app's own with a \`data-side\` (a chat bubble's, a compare pane's), no ui-sdk part: no room.
      o.upopMenuNoSlot = make('pop upop', { 'data-side': 'bottom', role: 'menu' });
      // A popover inside another's box, not yet placed: its own full height, never the room its parent was left.
      { const p = document.createElement('div'); p.className = 'pop upop'; p.setAttribute('role', 'menu'); p.setAttribute('data-slot', MENU); p.setAttribute('data-side', 'bottom'); p.style.setProperty('--available-height', '200px'); bd.append(p);
        const c = document.createElement('div'); c.className = 'pop upop'; c.setAttribute('role', 'menu'); c.setAttribute('data-slot', MENU); p.append(c);
        o.nestedUnplaced = getComputedStyle(c).maxHeight; p.remove(); }
      // A home indicator (20px) below, a status bar (30px) above: what passes the 8px padding is taken off the room.
      const root = document.documentElement.style;
      root.setProperty('--u-safe-b', '20px'); root.setProperty('--u-safe-t', '30px');
      o.safe = readers();
      root.removeProperty('--u-safe-b'); root.removeProperty('--u-safe-t');
      phn.remove();
      o.vh = innerHeight;
      return o;
    })()`);
    console.log(`cascade: ${J(got)}`);
    const capOf = (r, k) => (k === "mp" ? r[k].h : r[k].max);
    // Under a 20px home indicator (12 past the padding) below; above, the 30px status bar's 22; an entity's card
    // (12 padding) 8 below and 18 above, both beside; a submenu beside its trigger both, 22 and 12.
    const SAFE = { upopMenuTop: "178px", hp: "178px", mnp: "178px", ehc: "192px", ehcTop: "182px", ehcRight: "174px", subRight: "166px", subLeft: "166px" };
    for (const k of Object.keys(got.plain)) {
      assert.equal(capOf(got.plain, k), "200px", `${k} is held to the room: ${J(got.plain[k])}`);
      assert.equal(capOf(got.safe, k), SAFE[k] ?? "188px", `${k} reads the room, not the raw --available-height: ${J(got.safe[k])}`);
    }
    for (const k of ["upopMenu", "listMenu", "revMenu", "mbPop", "npIk", "ik", "abMenu", "abCard", "tipp", "ehc", "uMenu", "hp", "docsSizes", "phnMenu", "subRight"])
      assert.ok(["auto", "scroll"].includes(got.plain[k].oy), `${k} scrolls inside itself: ${J(got.plain[k])}`);
    assert.deepEqual([got.plain.mnp.oy, got.plain.mnp.list, got.safe.mnp.list.max], ["hidden", { max: "200px", oy: "auto" }, "178px"], `the @ list scrolls inside its box, held to the box's own room: ${J(got.plain.mnp)}`);
    assert.equal(got.plain.uMenu.mw, "320px", "the kit's menu keeps its 320 on a wide window");
    // Unplaced, a menu is held to the window alone, so ui-sdk measures it whole and flips it before the room bites.
    assert.equal(got.upopMenuUnplaced.max, `${got.vh - 16}px`, J(got.upopMenuUnplaced));
    assert.equal(got.upopMenuNoSlot.max, `${got.vh - 16}px`, `only a ui-sdk part takes the room: ${J(got.upopMenuNoSlot)}`);
    assert.equal(got.nestedUnplaced, `${got.vh - 16}px`, "a popover inside a placed one never inherits its room");
    assert.notEqual(got.mpSheet.h, "200px", "the phone's sheet keeps its own height");
    for (const k of ["uMenuSheet", "upopMenuPksh", "npIkSheet", "pkpSheet", "phnPksh", "phnSheet", "phnHpSheet"]) assert.notEqual(got[k].max, "200px", `${k} (a sheet) is not held to the room: ${J(got[k])}`);
  } finally {
    await app.close();
  }
});

// ------------------------------------------------------------------------------------------------- the model picker

const PICKER = `[...document.querySelectorAll('.u-mp')].find((e) => e.getClientRects().length)`;
const CHIP = `document.querySelector('[data-mp-probe]')`;
const LONG = `.u-mp:not(.u-mp-sheet){--u-mp-rows:20 !important}`;

/**
 * Voice's page, Cleanup's model chip marked to be moved and pressed, once every row over it is drawn: "Skip short
 * dictations" and "Short under" come only with the hub's dictation status (Dictation.tsx `shortShown`), read after the
 * page opens. A chip placed before them went two rows down (96px by mouse, 108 by touch) as they came, and the picker
 * was measured somewhere else.
 */
async function cleanupChip(app) {
  await app.run(`__pill.go({ project: null, screen: { kind: "settings-page", area: "voice" } })`);
  const cleanup = `[...document.querySelectorAll('.us-page .u-set-voice section')].find((s) => s.querySelector('h2')?.textContent === 'Cleanup')`;
  await app.until(`(() => { const s = ${cleanup}; return !!s?.querySelector('.u-mp-chip') && !!s.querySelector('[role=switch][aria-label="Skip short dictations"]') && !!s.querySelector('.u-set-short-ctrl input'); })()`, 20_000);
  await app.run(`(() => { document.querySelectorAll('[data-mp-probe]').forEach((e) => e.removeAttribute('data-mp-probe')); (${cleanup}).querySelector('.u-mp-chip').setAttribute('data-mp-probe', ''); return true; })()`);
}

/** The chip's middle moved to `y` (relative, so nothing else moves), kept on its mark for `assertFits`; its box as it then lies. */
async function chipTo(app, y) {
  return app.run(`(() => {
    const c = ${CHIP};
    c.style.position = 'relative'; c.style.top = '0px';
    const r = c.getBoundingClientRect();
    c.style.top = (${y} - (r.top + r.height / 2)) + 'px';
    c.setAttribute('data-mp-probe', '${y}');
    const b = c.getBoundingClientRect();
    return { top: b.top, bottom: b.bottom };
  })()`);
}

const settle = (app) => app.until(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => r(true), 450))))`, 5_000);

async function openPicker(app) {
  await app.run(`${CHIP}.click()`);
  await app.until(`(() => { const m = ${PICKER}; return !!m && !!m.getAttribute('data-side') && !!m.querySelector('.u-mp-find'); })()`, 10_000);
  await settle(app);
}

async function closePicker(app, { wait = true } = {}) {
  await app.run(`(() => { const q = (${PICKER})?.querySelector('.u-mp-q') ?? document.activeElement; q.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); return true; })()`);
  if (wait) await app.until(`!(${PICKER})`, 10_000);
}

/** The picker's box and parts against the window and the chip; the room its side leaves, worked out here. */
const measure = (app) =>
  app.run(`(() => {
    const m = ${PICKER};
    if (!m) return null;
    const b = (e) => { const r = e.getBoundingClientRect(); return { top: Math.round(r.top * 10) / 10, bottom: Math.round(r.bottom * 10) / 10, left: Math.round(r.left * 10) / 10, right: Math.round(r.right * 10) / 10, h: Math.round(r.height * 10) / 10 }; };
    const r = b(m), c = b(${CHIP});
    const inView = (x) => x.top >= 7 && x.bottom <= innerHeight - 7 && x.left >= 7 && x.right <= innerWidth - 7;
    const inBox = (x) => x.top >= r.top - 0.5 && x.bottom <= r.bottom + 0.5;
    const parts = {};
    for (const k of ['find', 'strip', 'list', 'dock']) { const e = m.querySelector('.u-mp-' + k); parts[k] = e && !e.hidden && e.getClientRects().length && e.getBoundingClientRect().height > 0 ? b(e) : null; }
    const out = [];
    for (const [k, v] of Object.entries(parts)) if (v && !(inView(v) && inBox(v))) out.push(k);
    let dockHit = null;
    if (parts.dock) { const d = m.querySelector('.u-mp-dock'); const hit = document.elementFromPoint((parts.dock.left + parts.dock.right) / 2, parts.dock.top + Math.min(20, parts.dock.h / 2)); dockHit = !!hit && d.contains(hit); }
    const list = m.querySelector('.u-mp-list');
    const side = m.getAttribute('data-side');
    const room = side === 'bottom' ? innerHeight - 8 - (c.bottom + 4) : c.top - 4 - 8;
    const probe = document.createElement('div'); probe.style.height = 'var(--u-mp-h)'; probe.style.position = 'absolute'; m.append(probe);
    const natural = Math.min(560, probe.getBoundingClientRect().height); probe.style.height = 'var(--u-row)';
    const row = probe.getBoundingClientRect().height; probe.remove();
    const inn = m.querySelector('.u-mp-in');
    return {
      side, slot: m.getAttribute('data-slot'), box: r, chip: c, placed: parseFloat(${CHIP}.getAttribute('data-mp-probe')), vh: innerHeight, vw: innerWidth, room: Math.round(room * 10) / 10, natural: Math.round(natural * 10) / 10,
      avail: parseFloat(m.style.getPropertyValue('--available-height')), inside: inView(r), partsOut: out, parts, dockHit,
      rows: m.querySelectorAll('.u-mp-row').length, row,
      list: list ? { sh: list.scrollHeight, ch: list.clientHeight, oy: getComputedStyle(list).overflowY, sw: getComputedStyle(list).scrollbarWidth, ob: getComputedStyle(list).overscrollBehaviorY } : null,
      in: inn ? { sh: inn.scrollHeight, ch: inn.clientHeight, top: inn.scrollTop, oy: getComputedStyle(inn).overflowY, ox: getComputedStyle(inn).overflowX, short: inn.hasAttribute('data-short') } : null,
      attached: side === 'bottom' ? Math.abs(r.top - (c.bottom + 4)) <= 1.5 : Math.abs(r.bottom - (c.top - 4)) <= 1.5,
    };
  })()`);

/** The chip still where `chipTo` put it: a page that moved under it fails here, not as a room or a dock gone wrong. */
function assertChipPlaced(got, what) {
  assert.ok(Math.abs((got.chip.top + got.chip.bottom) / 2 - got.placed) <= 1.5, `${what}: the chip where it was placed, the page not moved under it: ${J(got)}`);
}

function assertFits(got, what) {
  assert.ok(got, `${what}: the picker is open`);
  assertChipPlaced(got, what);
  assert.ok(got.slot, `${what}: the picker is a ui-sdk part (data-slot), so it takes the room: ${J(got)}`);
  assert.equal(got.inside, true, `${what}: the picker inside the window: ${J(got)}`);
  assert.deepEqual(got.partsOut, [], `${what}: search, strip, list and dock inside the picker and the window: ${J(got)}`);
  assert.equal(got.attached, true, `${what}: beside its chip, no gap: ${J(got)}`);
  if (got.dockHit !== null) assert.equal(got.dockHit, true, `${what}: the dock takes a press: ${J(got)}`);
  assert.ok(Math.abs(got.box.h - Math.min(got.natural, got.room)) <= 1.5, `${what}: as tall as it is, or the room its side leaves: ${J(got)}`);
  // Wherever the room holds the list's two rows the panel never scrolls whole: the list scrolls on its own, with its
  // own thin bar, and keeps its scroll from the panel.
  assert.ok(got.in && got.in.sh <= got.in.ch + 1, `${what}: the panel itself does not scroll, only its list: ${J(got)}`);
  assert.equal(got.in.short, false, `${what}: the panel is not marked short: ${J(got)}`);
  assert.ok(got.list && got.list.sw === "thin" && got.list.ob === "contain", `${what}: the list keeps its thin bar and its scroll: ${J(got)}`);
}

const typeInto = (sel, value) => `(() => { const el = ${sel}; el.focus(); const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set; set.call(el, ${J(value)}); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`;

async function pickerWalk(app, label) {
  const vh = await app.run(`innerHeight`);
  await cleanupChip(app);

  // The reported case: the chip at the middle of the screen, a list longer than the room on either side.
  await app.run(`(() => { const s = document.createElement('style'); s.id = 'mp-long'; s.textContent = ${J(LONG)}; document.head.append(s); return true; })()`);
  await chipTo(app, Math.round(vh / 2));
  await openPicker(app);
  let got = await measure(app);
  console.log(`${label} long list, middle: ${J(got)}`);
  assertFits(got, `${label} long list, middle`);
  assert.ok(got.natural > got.room, `${label}: the case the room is for, the list taller than either side: ${J(got)}`);
  assert.ok(Math.abs(got.avail - got.room) <= 1, `${label}: the room is ui-sdk's for this side: ${J(got)}`);
  await closePicker(app);
  await app.run(`document.getElementById('mp-long').remove()`);

  // Its own list: whole, then searched ("heliu"), then each view of the strip, then a model chosen (the dock comes).
  await openPicker(app);
  got = await measure(app);
  console.log(`${label} own list, middle: ${J(got)}`);
  assertFits(got, `${label} own list`);
  await app.run(typeInto(`(${PICKER}).querySelector('.u-mp-q')`, "heliu"));
  await settle(app);
  got = await measure(app);
  assertFits(got, `${label} search "heliu"`);
  await app.run(typeInto(`(${PICKER}).querySelector('.u-mp-q')`, ""));
  await settle(app);
  const views = await app.run(`(${PICKER}).querySelectorAll('.u-mp-view').length`);
  for (let i = 0; i < views; i++) {
    await app.run(`(${PICKER}).querySelectorAll('.u-mp-view')[${i}].click()`);
    await settle(app);
    got = await measure(app);
    assertFits(got, `${label} view ${i}`);
    if (got.list && got.list.sh > got.list.ch + 1) assert.ok(["auto", "scroll"].includes(got.list.oy), `${label} view ${i}: the list scrolls inside: ${J(got)}`);
  }
  const chose = await app.run(`(() => { const r = (${PICKER}).querySelector('.u-mp-row:not([aria-disabled=true]) .u-mp-pick, .u-mp-row:not([aria-disabled=true])'); if (!r) return false; r.click(); return true; })()`);
  await settle(app);
  if (!(await app.run(`!!(${PICKER})`))) await openPicker(app);
  got = await measure(app);
  console.log(`${label} a model chosen (${chose}): ${J(got)}`);
  assertFits(got, `${label} a model chosen`);
  await closePicker(app);

  // Low on the screen: above its chip, in the room there, never squeezed into the sliver under it.
  await app.run(`(() => { const s = document.createElement('style'); s.id = 'mp-long'; s.textContent = ${J(LONG)}; document.head.append(s); return true; })()`);
  await chipTo(app, vh - 60);
  await openPicker(app);
  got = await measure(app);
  console.log(`${label} low chip: ${J(got)}`);
  assert.equal(got.side, "top", `${label}: a low chip's picker flips above it: ${J(got)}`);
  assertFits(got, `${label} low chip`);

  // Closed and opened again at once (its box may still be going), lower in the middle: the room is this placement's,
  // never the last one's.
  await closePicker(app, { wait: false });
  await chipTo(app, Math.round(vh / 2) + 40);
  await openPicker(app);
  got = await measure(app);
  console.log(`${label} reopened at once: ${J(got)}`);
  assertFits(got, `${label} reopened at once`);
  assert.ok(Math.abs(got.avail - got.room) <= 1, `${label}: no room left over from the last opening: ${J(got)}`);
  // That opening was held to its room (the middle has less than the list wants). Closed and opened again at once low
  // on the screen, where the room above holds it whole: it grows to its full height, never kept at the last room.
  assert.ok(got.room < got.natural - 8, `${label}: the first opening is held to its room: ${J(got)}`);
  const held = got.box.h;
  await closePicker(app, { wait: false });
  await chipTo(app, vh - 60);
  await openPicker(app);
  got = await measure(app);
  console.log(`${label} reopened at once, low: ${J(got)}`);
  assert.equal(got.side, "top", `${label}: above its low chip: ${J(got)}`);
  assert.ok(got.room > got.natural, `${label}: the room above holds the whole list: ${J(got)}`);
  assertFits(got, `${label} reopened at once, low`);
  assert.ok(Math.abs(got.box.h - got.natural) <= 1.5 && got.box.h > held + 8, `${label}: grown to its full height (${got.natural}), not the last room's ${held}: ${J(got)}`);
  await closePicker(app);
  await app.run(`document.getElementById('mp-long').remove()`);
}

/**
 * Closed and opened again at once over a stale room (Review 1 P2-1): the box going out still carries the small room its
 * last placement wrote (`--available-height`, 160 here). The chip is where that small room fits below it but the
 * whole list does not (160 <= room below < natural <= room above). Measured at the stale room the box would fit below
 * and be squeezed there; the picker clears it as it opens again (ModelPicker.tsx `shut`), so ui-sdk measures it whole
 * and flips it above at its full height. Its exit is held long (a 3s fade: ui-sdk keeps a box mounted until its
 * `data-ending-style` transitions end), so the opening is surely on the box that is still going.
 */
const SLOW_EXIT = `.u-mp:not(.u-mp-sheet){transition:opacity 3s linear !important}.u-mp:not(.u-mp-sheet)[data-ending-style]{opacity:0 !important}`;
async function staleReopen(app, label) {
  const vh = await app.run(`innerHeight`);
  await cleanupChip(app);
  await app.run(`(() => { const s = document.createElement('style'); s.id = 'mp-long'; s.textContent = ${J(LONG)}; document.head.append(s); return true; })()`);
  try {
    await chipTo(app, Math.round(vh / 2));
    await openPicker(app);
    // The chip moved where the case is while the picker is open (so nothing waits between its close and its opening).
    const chip = await chipTo(app, vh - 300);
    await settle(app);
    await app.run(`(() => { const s = document.createElement('style'); s.id = 'mp-slow-exit'; s.textContent = ${J(SLOW_EXIT)}; document.head.append(s); return true; })()`);
    // Escape, and at once the stale room on the box that is going out, marked to know it again; pressed again at once.
    const marked = await app.run(`(() => {
      const m = ${PICKER}, q = m.querySelector('.u-mp-q') ?? document.activeElement;
      q.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      m.style.setProperty('--available-height', '160px');
      m.setAttribute('data-stale-probe', '');
      return true;
    })()`);
    assert.ok(marked, `${label}: the stale room is set on the closing box`);
    await openPicker(app);
    const got = await measure(app);
    const same = await app.run(`(${PICKER})?.hasAttribute('data-stale-probe') ?? false`);
    const below = vh - 8 - (chip.bottom + 4), above = chip.top - 4 - 8;
    console.log(`${label} reopened over a stale room: ${J({ same, below, above, got })}`);
    assert.equal(same, true, `${label}: the same box, opened again while it was still going: ${J(got)}`);
    assert.ok(below >= 160 && below < got.natural && above >= got.natural, `${label}: the case: 160 <= room below (${below}) < natural (${got.natural}) <= room above (${above})`);
    assert.equal(got.side, "top", `${label}: measured whole, flipped above (never squeezed below at the stale room): ${J(got)}`);
    assert.ok(Math.abs(got.box.h - got.natural) <= 1.5, `${label}: at its full height: ${J(got)}`);
    assertFits(got, `${label} reopened over a stale room`);
    await app.run(`(() => { document.getElementById('mp-slow-exit')?.remove(); return true; })()`);
    await closePicker(app);
  } finally {
    await app.run(`(() => { document.getElementById('mp-long')?.remove(); document.getElementById('mp-slow-exit')?.remove(); document.querySelectorAll('[data-stale-probe]').forEach((e) => e.removeAttribute('data-stale-probe')); return true; })()`);
  }
}

test("a desktop 1440×900 with a mouse: reopened at once over a stale room, the picker flips above at its full height", async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    await staleReopen(app, "desktop 1440x900");
  } finally {
    await app.close();
  }
});

async function byTouch(app) {
  await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "any-hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-pointer", value: "coarse" }] });
}

test('an iPad Pro 13" on its side by touch: reopened at once over a stale room, the picker flips above at its full height', async (t) => {
  const app = await openApp({ width: 1376, height: 1032, signal: t.signal });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width: 1376, height: 1032, deviceScaleFactor: 0, mobile: false });
    await byTouch(app);
    await staleReopen(app, "iPad 1376x1032");
  } finally {
    await app.close();
  }
});

test('an iPad Pro 13" on its side by touch: Voice → Cleanup → Model stays inside the screen, its dock in reach', async (t) => {
  const app = await openApp({ width: 1376, height: 1032, signal: t.signal });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width: 1376, height: 1032, deviceScaleFactor: 0, mobile: false });
    await byTouch(app);
    assert.equal(await app.run(`document.querySelector('.app.r27')?.classList.contains('phn')`), false, "the sidebar's frame, not a phone's");
    await pickerWalk(app, "iPad 1376x1032");
  } finally {
    await app.close();
  }
});

for (const [w, h] of [
  [1440, 900],
  [1280, 720],
]) {
  test(`a desktop ${w}×${h} with a mouse: the model picker stays inside the window wherever its chip is`, async (t) => {
    const app = await openApp({ width: w, height: h, hover: true, signal: t.signal });
    try {
      await pickerWalk(app, `desktop ${w}x${h}`);
    } finally {
      await app.close();
    }
  });
}

test("a phone by touch: the model picker is still the sheet from the foot", async (t) => {
  const app = await openApp({ width: 390, height: 844, signal: t.signal });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 0, mobile: true });
    await byTouch(app);
    await cleanupChip(app);
    await app.run(`${CHIP}.click()`);
    await app.until(`!!document.querySelector('.u-mp.u-mp-sheet') && document.querySelector('.u-mp.u-mp-sheet').getClientRects().length > 0`, 10_000);
    await sleep(900);
    const got = await app.run(`(() => {
      const m = document.querySelector('.u-mp.u-mp-sheet'), r = m.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, w: r.width, vw: innerWidth, vh: innerHeight, side: m.getAttribute('data-side'), room: getComputedStyle(m).getPropertyValue('--u-pop-room').trim() };
    })()`);
    console.log(`phone sheet: ${J(got)}`);
    assert.ok(Math.abs(got.w - got.vw) <= 1 && got.left >= -0.5, `the screen's width: ${J(got)}`);
    assert.ok(Math.abs(got.bottom - got.vh) <= 1.5, `on the screen's foot: ${J(got)}`);
    assert.ok(got.top >= 0, `its head in sight: ${J(got)}`);
  } finally {
    await app.close();
  }
});

// ------------------------------------------------------------------------------------------------- the phone's sheet, its foot

const SHEET = `[...document.querySelectorAll('.u-mp.u-mp-sheet')].find((e) => e.getClientRects().length)`;
const sheetDock = `(() => { const d = (${SHEET})?.querySelector('.u-mp-dock'); return !!d && !d.hidden && d.getBoundingClientRect().height > 0; })()`;

/** The sheet opened from Cleanup's chip, with a model whose dock shows (chosen by search across every harness). */
async function openSheet(app) {
  await seedDocked(app);
  await cleanupChip(app);
  // Open is a sheet with its panel; one still going out (a choice closed it, its panel gone) is waited out first.
  const live = `!!(${SHEET})?.querySelector('.u-mp-find')`;
  const open = async () => {
    if (await app.run(live)) return;
    await app.until(`!(${SHEET})`, 10_000);
    await app.run(`${CHIP}.click()`);
    await app.until(live, 10_000);
    await sleep(900);
  };
  await open();
  for (let i = 0; i < 6 && !(await app.run(sheetDock)); i++) {
    await open();
    await app.run(typeInto(`(${SHEET}).querySelector('.u-mp-q')`, "gemini"));
    await settle(app);
    await app.run(`(() => { const r = [...(${SHEET}).querySelectorAll('.u-mp-row')].filter((x) => x.getAttribute('aria-disabled') !== 'true')[${i}]; (r?.querySelector('.u-mp-pick') ?? r)?.click(); return true; })()`);
    await settle(app);
    await open();
  }
  if (await app.run(`!!(${SHEET})?.querySelector('.u-mp-q')?.value`)) {
    await app.run(typeInto(`(${SHEET}).querySelector('.u-mp-q')`, ""));
    await settle(app);
  }
  return app.run(sheetDock);
}

/** The sheet, its scrolling panel and its dock against the screen; `end` scrolls the panel to its end first. */
const sheetParts = (app, end = false) =>
  app.run(`(() => {
    const m = ${SHEET}, inn = m.querySelector('.u-mp-in'), d = m.querySelector('.u-mp-dock');
    if (${end}) inn.scrollTop = inn.scrollHeight;
    const r = (e) => { const b = e.getBoundingClientRect(); return { top: Math.round(b.top * 10) / 10, bottom: Math.round(b.bottom * 10) / 10 }; };
    return { vh: innerHeight, sheet: r(m), inn: r(inn), dock: r(d), short: inn.hasAttribute('data-short'), sh: inn.scrollHeight, ch: inn.clientHeight, top: inn.scrollTop,
      pad: getComputedStyle(inn).paddingBottom, sheetPad: getComputedStyle(m).paddingBottom };
  })()`);

// Opus 5.6 polish R2 (#51885): the sheet's foot is inside what scrolls. On its side (844×390) the panel runs to the
// screen's edge, no blank strip under a cut dock; scrolled to its end the dock is whole, 12 clear of the edge. Upright
// (390×844) nothing scrolls and the dock stands 12 clear of the foot, as it did.
test("a phone on its side by touch (844×390): the model sheet runs to the screen's edge and scrolls to a whole dock 12 clear", async (t) => {
  const app = await openApp({ width: 844, height: 390, signal: t.signal });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width: 844, height: 390, deviceScaleFactor: 0, mobile: true });
    await byTouch(app);
    assert.equal(await openSheet(app), true, "a model with a dock is chosen");
    const open = await sheetParts(app);
    console.log(`phone 844x390 sheet, open: ${J(open)}`);
    assert.ok(Math.abs(open.sheet.bottom - open.vh) <= 1, `the sheet on the screen's foot: ${J(open)}`);
    assert.ok(Math.abs(open.inn.bottom - open.sheet.bottom) <= 0.5, `what scrolls runs to the sheet's bottom, no strip under it: ${J(open)}`);
    assert.equal(open.sheetPad, "0px", `the sheet's own box keeps no foot: ${J(open)}`);
    assert.equal(open.pad, "12px", `the foot is inside what scrolls: ${J(open)}`);
    assert.equal(open.short, true, `too short for rows and dock: the panel scrolls whole: ${J(open)}`);
    const end = await sheetParts(app, true);
    console.log(`phone 844x390 sheet, scrolled to its end: ${J(end)}`);
    assert.ok(end.top > 0, `scrolled: ${J(end)}`);
    assert.ok(end.dock.top >= end.sheet.top - 0.5 && end.dock.bottom <= end.sheet.bottom + 0.5, `the dock whole inside the sheet: ${J(end)}`);
    assert.ok(end.sheet.bottom - end.dock.bottom >= 12 - 0.5, `12 clear under the dock: ${J(end)}`);
  } finally {
    await app.close();
  }
});

test("a phone upright by touch (390×844): the model sheet does not scroll whole, its dock 12 clear of the foot", async (t) => {
  const app = await openApp({ width: 390, height: 844, signal: t.signal });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 0, mobile: true });
    await byTouch(app);
    assert.equal(await openSheet(app), true, "a model with a dock is chosen");
    const got = await sheetParts(app);
    console.log(`phone 390x844 sheet: ${J(got)}`);
    assert.equal(got.short, false, `upright the panel does not scroll whole: ${J(got)}`);
    assert.ok(got.sh <= got.ch + 1, J(got));
    assert.ok(Math.abs(got.sheet.bottom - 12 - got.dock.bottom) <= 1, `the dock 12 clear of the sheet's foot, where it stood: ${J(got)}`);
  } finally {
    await app.close();
  }
});

// ------------------------------------------------------------------------------------------------- too short for the list

/**
 * Models with efforts served by the demo's Antigravity sign-in (as Settings → Models adds one): the demo's own Cleanup
 * models have none, so its picker shows no dock until one of these is chosen.
 */
async function seedDocked(app) {
  return app.run(`(async () => {
    const p = __pill.the();
    let ok = 0;
    for (const model of ["Gemini 3.8 Pro", "Gemini 3.5 Flash", "Gemini 3 Flash"]) {
      const id = model.toLowerCase().replaceAll(' ', '-');
      try { const m = p.send('model.add', { name: model, names: { harnesses: [{ harness: 'antigravity', name: id }] }, efforts: ['Low', 'Medium', 'High'] }); await (m.answer ?? m); } catch {}
      try { const a = p.send('account.set_model', { account: 'Antigravity Ultra', model, id, enabled: true }); const r = await (a.answer ?? a); if (!(r && r.ok === false)) ok++; } catch {}
    }
    return ok;
  })()`);
}

/** A model with a dock (efforts, speeds or a second harness) chosen for Cleanup: each row in turn until the dock shows. */
async function docked(app) {
  const shown = `(() => { const d = (${PICKER})?.querySelector('.u-mp-dock'); return !!d && !d.hidden && d.getBoundingClientRect().height > 0; })()`;
  const open = async () => {
    if (!(await app.run(`!!(${PICKER})`))) await openPicker(app);
  };
  await open();
  if (await app.run(shown)) return "already";
  // Searched across every harness, so the seeded models are rows whatever view the picker opens on.
  for (let i = 0; i < 6; i++) {
    await open();
    await app.run(typeInto(`(${PICKER}).querySelector('.u-mp-q')`, "gemini"));
    await settle(app);
    const name = await app.run(`(() => { const r = [...(${PICKER}).querySelectorAll('.u-mp-row')].filter((x) => x.getAttribute('aria-disabled') !== 'true')[${i}]; if (!r) return null; (r.querySelector('.u-mp-pick') ?? r).click(); return r.textContent.trim(); })()`);
    await settle(app);
    await open();
    if (name && (await app.run(shown))) {
      await app.run(typeInto(`(${PICKER}).querySelector('.u-mp-q')`, ""));
      await settle(app);
      return name;
    }
  }
  return null;
}

/**
 * A room shorter than the picker's search, strip, two rows and dock (`1376×460`: an iPad on its side with the keys up;
 * `1280×380`: a laptop's short window), its chip at the middle with a long list and a model with a dock: the box stays
 * inside the window, the list keeps two rows (never none), and the panel scrolls whole to its dock, which takes a press.
 */
async function shortRoom(app, label) {
  const vh = await app.run(`innerHeight`);
  const seeded = await seedDocked(app);
  await cleanupChip(app);
  await chipTo(app, Math.round(vh / 2));
  const chose = await docked(app);
  console.log(`${label}: seeded ${seeded}, docked ${chose}`);
  assert.ok(chose, `${label}: a model with a dock is chosen`);
  await closePicker(app);
  await app.run(`(() => { const s = document.createElement('style'); s.id = 'mp-long'; s.textContent = ${J(LONG)}; document.head.append(s); return true; })()`);
  try {
    await openPicker(app);
    const got = await measure(app);
    console.log(`${label} short room (${chose}): ${J(got)}`);
    const at = J(got);
    assertChipPlaced(got, label);
    assert.ok(got.slot, `${label}: a ui-sdk part: ${at}`);
    assert.equal(got.inside, true, `${label}: the picker inside the window: ${at}`);
    assert.ok(Math.abs(got.box.h - Math.min(got.natural, got.room)) <= 1.5, `${label}: held to the room its side leaves: ${at}`);
    assert.ok(got.parts.dock, `${label}: the dock shows: ${at}`);
    assert.ok(got.list.ch >= 2 * got.row - 0.5, `${label}: the list keeps two rows (${2 * got.row}px), never none: ${at}`);
    if (got.rows > 2) assert.ok(got.list.sh > got.list.ch && ["auto", "scroll"].includes(got.list.oy), `${label}: the list still scrolls its own rows: ${at}`);
    assert.ok(got.in.sh > got.in.ch + 1 && ["auto", "scroll"].includes(got.in.oy), `${label}: the panel scrolls whole: ${at}`);
    assert.ok(got.parts.find && got.parts.find.top >= got.box.top - 0.5, `${label}: the search in sight as it opens: ${at}`);
    // One bar, the panel's: the panel is marked short, the list gives up its bar and hands the scroll on at its ends.
    assert.equal(got.in.short, true, `${label}: the panel is marked short: ${at}`);
    assert.equal(got.list.sw, "none", `${label}: the list shows no bar of its own: ${at}`);
    assert.equal(got.list.ob, "auto", `${label}: the list hands the scroll on: ${at}`);
    assert.ok(["hidden", "clip"].includes(got.in.ox), `${label}: the panel never scrolls sideways: ${at}`);
    // A wheel over the rows, the list at its end: the panel scrolls on towards the dock, the page stays where it is.
    const before = await app.run(`(() => {
      const m = ${PICKER}, list = m.querySelector('.u-mp-list'), inn = m.querySelector('.u-mp-in');
      inn.scrollTop = 0; list.scrollTop = list.scrollHeight;
      const page = [document.scrollingElement, ...document.querySelectorAll('body *')].filter((e) => e && !m.contains(e) && e.scrollTop > 0).map((e) => e.scrollTop);
      const rows = [...list.querySelectorAll('.u-mp-row')], lr = list.getBoundingClientRect();
      const row = rows.reverse().find((r) => { const b = r.getBoundingClientRect(); return b.top >= lr.top && b.bottom <= lr.bottom; }) ?? rows[0];
      const b = row.getBoundingClientRect();
      return { x: (b.left + b.right) / 2, y: (b.top + b.bottom) / 2, listTop: list.scrollTop, listEnd: list.scrollHeight - list.clientHeight, page };
    })()`);
    await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: before.x, y: before.y });
    await app.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: before.x, y: before.y, deltaX: 0, deltaY: 240 });
    await settle(app);
    const after = await app.run(`(() => {
      const m = ${PICKER}, inn = m.querySelector('.u-mp-in');
      const page = [document.scrollingElement, ...document.querySelectorAll('body *')].filter((e) => e && !m.contains(e) && e.scrollTop > 0).map((e) => e.scrollTop);
      return { inTop: inn.scrollTop, page };
    })()`);
    console.log(`${label} short room, a wheel over the rows at the list's end: ${J({ before, after })}`);
    assert.ok(before.listTop >= before.listEnd - 1, `${label}: the list at its end: ${J(before)}`);
    assert.ok(after.inTop > 0, `${label}: the wheel goes on to the panel: ${J({ before, after })}`);
    assert.deepEqual(after.page, before.page, `${label}: the page behind never scrolls: ${J({ before, after })}`);
    await app.run(`(() => { (${PICKER}).querySelector('.u-mp-in').scrollTop = 0; return true; })()`);
    // Scrolled to its end, the dock is whole inside the box and the window and takes a press.
    const end = await app.run(`(() => {
      const m = ${PICKER}, inn = m.querySelector('.u-mp-in'), d = m.querySelector('.u-mp-dock');
      inn.scrollTop = inn.scrollHeight;
      const r = m.getBoundingClientRect(), b = d.getBoundingClientRect();
      const hit = document.elementFromPoint((b.left + b.right) / 2, b.top + Math.min(20, b.height / 2));
      const ctl = d.querySelector('button, [role=radio], [role=slider], input');
      const cr = ctl?.getBoundingClientRect();
      const ctlHit = cr ? d.contains(document.elementFromPoint((cr.left + cr.right) / 2, (cr.top + cr.bottom) / 2)) : null;
      const out = { top: inn.scrollTop, box: { top: r.top, bottom: r.bottom }, dock: { top: b.top, bottom: b.bottom }, vh: innerHeight,
        whole: b.top >= r.top - 0.5 && b.bottom <= r.bottom + 0.5 && b.bottom <= innerHeight - 7, dockHit: !!hit && d.contains(hit), ctlHit };
      inn.scrollTop = 0;
      return out;
    })()`);
    console.log(`${label} short room, scrolled to the dock: ${J(end)}`);
    assert.ok(end.top > 0, `${label}: the panel scrolled: ${J(end)}`);
    assert.equal(end.whole, true, `${label}: the dock whole inside the picker and the window: ${J(end)}`);
    assert.equal(end.dockHit, true, `${label}: the dock takes a press: ${J(end)}`);
    if (end.ctlHit !== null) assert.equal(end.ctlHit, true, `${label}: the dock's control takes a press: ${J(end)}`);
    await closePicker(app);
  } finally {
    await app.run(`document.getElementById('mp-long')?.remove()`);
  }
}

// The keys up on an iPad on its side leave its 1376×1032 screen a 460px window: the screen is still an iPad's (the desk's
// frame, route.ts reads the screen), the window a short one.
test('an iPad Pro 13" on its side by touch, the keys up (1376×460 of a 1376×1032 screen): the picker keeps two rows and scrolls to its dock', async (t) => {
  const app = await openApp({ width: 1376, height: 460, signal: t.signal });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width: 1376, height: 460, deviceScaleFactor: 0, mobile: false, screenWidth: 1376, screenHeight: 1032 });
    await byTouch(app);
    // Loaded again under that screen: the frame is read from it as the app starts (a screen alone fires no resize).
    await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/` });
    await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col, .main') && __pill.the().status.caughtUp`, 30_000);
    assert.equal(await app.run(`document.querySelector('.app.r27')?.classList.contains('phn')`), false, "the sidebar's frame, not a phone's");
    await shortRoom(app, "iPad 1376x460");
  } finally {
    await app.close();
  }
});

test("a short desktop window with a mouse (1280×380): the picker keeps two rows and scrolls to its dock", async (t) => {
  const app = await openApp({ width: 1280, height: 380, hover: true, signal: t.signal });
  try {
    await shortRoom(app, "desktop 1280x380");
  } finally {
    await app.close();
  }
});

// ------------------------------------------------------------------------------------------------- a thread's More, by mouse

const MORE = `document.querySelector('.app.r27>.th>.thh [aria-label=More]')`;
const MENU = `document.querySelector('[data-slot=menu-content]:popover-open')`;

async function threadMore(app, y) {
  const id = app.world.threads[0];
  await app.run(`(__pill.go({ project: __pill.the().row('thread', ${J(id)})?.project ?? null, screen: { kind: "thread", id: ${J(id)} } }), true)`);
  await app.until(`!!document.querySelector('#th-title') && !!${MORE}`, 15_000);
  if (y !== null) await app.run(`(() => { const b = ${MORE}; b.style.position = 'relative'; b.style.top = '0px'; const r = b.getBoundingClientRect(); b.style.top = (${y} - (r.top + r.height / 2)) + 'px'; return true; })()`);
  await app.run(`${MORE}.click()`);
  await app.until(`(${MENU})?.querySelectorAll('.mi').length >= 9`, 10_000);
  await settle(app);
  return app.run(`(() => {
    const m = ${MENU}, t = ${MORE};
    const box = (e) => e.getBoundingClientRect();
    const r = box(m), tr = box(t), cs = getComputedStyle(m);
    const rows = [...m.querySelectorAll('.mi')];
    const out = { side: m.getAttribute('data-side'), slot: m.getAttribute('data-slot'), upop: m.classList.contains('upop'), n: rows.length, box: { top: r.top, bottom: r.bottom, h: r.height }, trigger: { top: tr.top, bottom: tr.bottom },
      vh: innerHeight, oy: cs.overflowY, scrollH: m.scrollHeight, clientH: m.clientHeight, unreached: [] };
    out.inside = r.left >= 7 && r.top >= 7 && r.right <= innerWidth - 7 && r.bottom <= innerHeight - 7;
    const pad = r.top + m.clientTop;
    for (const x of rows) {
      m.scrollTop = 0;
      m.scrollTop = Math.max(0, box(x).bottom - pad - m.clientHeight);
      const b = box(x), mb = box(m);
      if (!(b.top >= mb.top - 0.5 && b.bottom <= mb.bottom + 0.5)) out.unreached.push(x.textContent.trim());
    }
    m.scrollTop = 0;
    return out;
  })()`);
}

test("a short desktop window with a mouse: a thread's More from the middle is held to the room and scrolls to every row", async (t) => {
  const app = await openApp({ width: 1280, height: 520, hover: true, signal: t.signal });
  try {
    const got = await threadMore(app, 260);
    console.log(`desktop More, middle of 1280x520: ${J(got)}`);
    assert.equal(got.upop, true, J(got));
    assert.equal(got.slot, "menu-content", J(got));
    assert.equal(got.inside, true, J(got));
    assert.ok(got.scrollH > got.clientH, `the rows taller than the room: ${J(got)}`);
    assert.ok(["auto", "scroll"].includes(got.oy), J(got));
    assert.deepEqual(got.unreached, [], J(got));
  } finally {
    await app.close();
  }
});

test("a desktop 1280×720 with a mouse: a thread's More from a low button flips above it, inside the window", async (t) => {
  const app = await openApp({ width: 1280, height: 720, hover: true, signal: t.signal });
  try {
    const got = await threadMore(app, 720 - 40);
    console.log(`desktop More, low: ${J(got)}`);
    assert.equal(got.side, "top", J(got));
    assert.ok(got.box.bottom <= got.trigger.top + 0.5, J(got));
    assert.equal(got.inside, true, J(got));
    assert.deepEqual(got.unreached, [], J(got));
  } finally {
    await app.close();
  }
});

// ------------------------------------------------------------------------------------------------- the kit's menu

// The kit's own menu (`.u-menu`, kit/Menu.tsx): a page of the wiki with forty headings, its "On this doc" (a kit menu in
// the bar at 1440) opened in a short window. Its forty rows are taller than the room under the bar: the menu is held
// to that room (under its own 420), inside the window, and scrolls to its last row.
test("a short desktop window with a mouse: the kit's menu is held to the room under its trigger and scrolls to its last row", async (t) => {
  const app = await openApp({ width: 1440, height: 400, hover: true, signal: t.signal });
  try {
    const project = app.world.projects[0];
    const body = Array.from({ length: 40 }, (_, i) => `## Heading ${i + 1}\n\nWords under heading ${i + 1}.\n`).join("\n");
    const w = await app.run(`__pill.the().send("wiki.write", ${J({ project, slug: "clamp-headings", title: "Clamp headings", summary: "Forty headings", body, expected_version: 0, change_summary: "New page" })}).answer`);
    assert.ok(w && w.ok !== false, `the page is written: ${J(w)}`);
    await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "wiki", slug: "clamp-headings" } })`);
    await app.until(`document.querySelector('.wk .wk-doc h2')?.textContent === 'Clamp headings' && !!document.querySelector('.wk .wk-bar .wk-toc-m')`, 20_000);
    await app.run(`document.querySelector('.wk .wk-bar .wk-toc-m').click()`);
    const MENU = `[...document.querySelectorAll('.u-menu')].find((e) => e.getClientRects().length)`;
    await app.until(`(${MENU})?.querySelectorAll('.u-menu-i').length >= 40`, 10_000);
    await settle(app);
    const got = await app.run(`(() => {
      const m = ${MENU}, r = m.getBoundingClientRect(), t = document.querySelector('.wk .wk-bar .wk-toc-m').getBoundingClientRect(), cs = getComputedStyle(m);
      const rows = [...m.querySelectorAll('.u-menu-i')], last = rows.at(-1);
      m.scrollTop = m.scrollHeight;
      const lr = last.getBoundingClientRect(), mr = m.getBoundingClientRect();
      const reached = lr.top >= mr.top - 0.5 && lr.bottom <= mr.bottom + 0.5;
      m.scrollTop = 0;
      const side = m.getAttribute('data-side');
      return { side, slot: m.getAttribute('data-slot'), n: rows.length, box: { top: r.top, bottom: r.bottom, h: r.height }, trigger: { top: t.top, bottom: t.bottom }, vh: innerHeight,
        room: side === 'bottom' ? innerHeight - 8 - (t.bottom + 4) : t.top - 4 - 8, max: cs.maxHeight, oy: cs.overflowY, scrollH: m.scrollHeight, clientH: m.clientHeight, reached,
        inside: r.top >= 7 && r.bottom <= innerHeight - 7 && r.left >= 7 && r.right <= innerWidth - 7 };
    })()`);
    console.log(`kit menu, 1440x400: ${J(got)}`);
    assert.ok(got.slot, J(got));
    assert.equal(got.inside, true, J(got));
    assert.ok(got.room < 420, `the case the room is for: less room than the menu's own 420: ${J(got)}`);
    assert.ok(Math.abs(got.box.h - got.room) <= 1.5, `held to the room its side leaves: ${J(got)}`);
    assert.ok(got.scrollH > got.clientH && ["auto", "scroll"].includes(got.oy), J(got));
    assert.equal(got.reached, true, `its last row scrolled to: ${J(got)}`);
  } finally {
    await app.close();
  }
});

// ------------------------------------------------------------------------------------------------- Settings' pick list, over a phone's Dock

/** A phone's page by touch, loaded under its own size. */
async function phone(t, width, height) {
  const app = await openApp({ width, height, signal: t.signal });
  await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: true });
  await byTouch(app);
  await app.until(`document.documentElement.dataset.uAt === 'phone' && !!document.querySelector('.bd')`, 20_000);
  return app;
}

test("the cascade on a phone: Settings' pick list reads the Dock's room inside the page, whose own --u-dock is 0", async (t) => {
  const app = await phone(t, 390, 844);
  try {
    const got = await app.run(`(() => {
      const root = document.documentElement, was = root.getAttribute('data-u-dock');
      const phn = document.createElement('div'), page = document.createElement('div');
      phn.className = 'app r27 phn dock'; page.className = 'u-page';
      phn.append(page); document.querySelector('.bd').append(phn);
      const cap = (into, side = 'bottom', lift = '') => {
        const e = document.createElement('div');
        e.className = 'spk-p upop';
        e.setAttribute('data-slot', 'combobox-content'); e.setAttribute('data-side', side);
        e.style.setProperty('--available-height', '300px');
        if (lift) e.style.setProperty('--spk-lift', lift);
        into.append(e);
        const cs = getComputedStyle(e), out = { max: cs.maxHeight, move: cs.translate };
        e.remove();
        return out;
      };
      const o = {};
      root.removeAttribute('data-u-dock');
      o.pageDock = getComputedStyle(page).getPropertyValue('--u-dock').trim();
      o.inPage = cap(page); o.outside = cap(phn);
      o.below = cap(page, 'bottom', '30px'); o.above = cap(page, 'top', '30px');
      root.setAttribute('data-u-dock', 'off'); o.noDock = cap(page); root.removeAttribute('data-u-dock');
      root.setAttribute('data-u-kb', ''); o.keysUp = cap(page); root.removeAttribute('data-u-kb');
      if (was !== null) root.setAttribute('data-u-dock', was);
      phn.remove();
      return o;
    })()`);
    console.log(`pick list on a phone: ${J(got)}`);
    assert.equal(got.pageDock, "0px", "the page still zeroes its own --u-dock: the case the root's room is for");
    // 300 less the Dock's 74 (64 and its 10 over the foot) past the 8 of padding.
    assert.equal(got.inPage.max, "234px", `inside the page the list stops over the Dock: ${J(got)}`);
    assert.equal(got.outside.max, "234px", J(got));
    assert.equal(got.noDock.max, "300px", `a screen with no Dock keeps no room for one: ${J(got)}`);
    assert.equal(got.keysUp.max, "300px", `nor with the keys up: ${J(got)}`);
    assert.deepEqual([got.below.max, got.below.move], ["234px", "none"], `below its field the name's lift is never taken: ${J(got)}`);
    assert.deepEqual([got.above.max, got.above.move], ["270px", "0px -30px"], `above, it is lifted past the name and gives that up from its room: ${J(got)}`);
  } finally {
    await app.close();
  }
});

const FORM = `document.querySelector('form.stf.rch[aria-label="Who uses GPU box"]')`;
const EXCEPT = `${FORM}?.querySelector('.stfr:has(.spk)')`;
const LIST = `[...document.querySelectorAll('.spk-p.upop')].find((e) => e.getClientRects().length)`;

/** General's GPU box, its Who uses it sheet open, in a workspace of at least nine projects. */
async function exceptField(app) {
  assert.equal(cmd(app.hub, "resource.add", { name: "GPU box", at_once: 2 }).ok, true);
  for (const name of ["Harbour", "Lantern", "Meadow", "Quarry", "Saffron", "Tundra"]) cmd(app.hub, "project.create", { name });
  await app.run(`(location.hash = '#/settings/general', true)`);
  const gpu = `[...document.querySelectorAll('.us-page .us-rows > li')].find((li) => li.querySelector('.us-row-n')?.textContent.trim() === 'GPU box')?.querySelector('button.us-row')`;
  await app.until(`(() => { const b = ${gpu}; if (!b) return false; b.click(); return true; })()`, 20_000);
  await app.until(`!!${EXCEPT}?.querySelector('.spk-t')`, 15_000);
  await settle(app);
}
/** The whole row (its name and its field) moved so the field starts at `y`, nothing else with it. */
const fieldTo = (app, y) => app.run(`(() => { const r = ${EXCEPT}, f = r.querySelector('.spk'); r.style.position = 'relative'; r.style.top = '0px'; r.style.top = (${y} - f.getBoundingClientRect().top) + 'px'; return f.getBoundingClientRect().height; })()`);
const openList = async (app) => {
  await app.run(`${EXCEPT}.querySelector('.spk-t').click()`);
  await app.until(`!!(${LIST})?.getAttribute('data-side') && (${LIST}).querySelectorAll('.spk-o').length >= 9`, 10_000);
  await settle(app);
};
const shutList = async (app) => {
  await app.run(`(document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })), true)`);
  await app.until(`!(${LIST})`, 10_000);
};
const listAt = (app) =>
  app.run(`(() => {
    const m = ${LIST}, row = ${EXCEPT};
    const b = (e) => { const r = e.getBoundingClientRect(); return { top: Math.round(r.top * 10) / 10, bottom: Math.round(r.bottom * 10) / 10, left: Math.round(r.left * 10) / 10, right: Math.round(r.right * 10) / 10 }; };
    const d = [...document.querySelectorAll('.u-dock')].find((e) => e.getClientRects().length);
    return { side: m.getAttribute('data-side'), list: b(m), field: b(row.querySelector('.spk')), name: b(row.querySelector('.kl')), dock: d ? b(d) : null, vh: innerHeight, options: m.querySelectorAll('.spk-o').length, sh: m.scrollHeight, ch: m.clientHeight, oy: getComputedStyle(m).overflowY };
  })()`);
function assertPlaced(got, what) {
  const at = `${what}: ${J(got)}`;
  if (got.side === "bottom") assert.ok(Math.abs(got.list.top - got.field.bottom - 8) <= 1, `8 under its field, never the name's gap; ${at}`);
  else {
    const over = got.name.bottom <= got.field.top + 0.5 ? got.name.top : got.field.top;
    assert.ok(Math.abs(over - got.list.bottom - 8) <= 1.5, `8 over the field's name (or the field, its name beside it); ${at}`);
  }
  assert.ok(got.list.top >= 7 && got.list.bottom <= got.vh - 7, `inside the window; ${at}`);
  if (got.dock) assert.ok(got.list.bottom <= got.dock.top + 0.5 || got.list.top >= got.dock.bottom, `0px over the Dock; ${at}`);
  assert.ok(got.list.bottom - got.list.top >= 88, `two rows at least; ${at}`);
  assert.ok(got.sh <= got.ch + 1 || ["auto", "scroll"].includes(got.oy), `what does not fit scrolls; ${at}`);
}

for (const [w, h] of [
  [375, 667],
  [390, 844],
]) {
  test(`a phone ${w}×${h} by touch, nine projects and more: Except's list is never over the Dock nor its own name, wherever its field is and if it flips while open`, async (t) => {
    const app = await phone(t, w, h);
    try {
      await exceptField(app);
      const sides = new Set();
      const walk = async (label) => {
        const tall = await fieldTo(app, 200);
        const dock = await app.run(`document.querySelector('.u-dock').getBoundingClientRect().top`);
        assert.ok(dock > 0 && dock < h, `the Dock shows: ${dock}`);
        const last = dock - tall - 8;
        for (let i = 0; i <= 8; i++) {
          const y = Math.round(110 + ((last - 110) * i) / 8);
          await fieldTo(app, y);
          await openList(app);
          const got = await listAt(app);
          console.log(`${w}x${h} ${label}, field at ${y}: ${got.side} ${got.list.top}-${got.list.bottom}, Dock ${got.dock?.top}`);
          assert.ok(got.options >= 9, `nine projects or more: ${got.options}`);
          assertPlaced(got, `${w}x${h} ${label}, field at ${y}`);
          sides.add(got.side);
          await shutList(app);
        }
      };
      await walk("one line");
      assert.deepEqual([...sides].sort(), ["bottom", "top"], "both sides were read");
      // Opened on one side, the row then moved to the other end of the screen: ui-sdk turns the list, its offset the same.
      const low = await app.run(`document.querySelector('.u-dock').getBoundingClientRect().top - 60`);
      const flips = [];
      for (const [from, to] of [[low, 90], [110, low]]) {
        await fieldTo(app, from);
        await openList(app);
        const was = await listAt(app);
        await fieldTo(app, to);
        await sleep(700);
        await settle(app);
        const got = await listAt(app);
        console.log(`${w}x${h} flipped while open, ${Math.round(from)} to ${Math.round(to)}: ${was.side} then ${got.side} ${J(got)}`);
        flips.push(`${was.side}>${got.side}`);
        assertPlaced(got, `${w}x${h} moved while open`);
        await shutList(app);
      }
      assert.deepEqual(flips, ["top>bottom", "bottom>top"], "it flipped each way");
      // Three picked: their chips wrap the field to several lines.
      await fieldTo(app, 200);
      await openList(app);
      for (let i = 0; i < 3; i++) {
        await app.run(`(${LIST}).querySelectorAll('.spk-o')[${i}].click()`);
        await settle(app);
      }
      await app.until(`${EXCEPT}.querySelectorAll('.spk-c').length === 3`, 5_000);
      if (await app.run(`!!(${LIST})`)) await shutList(app);
      await walk("three chips");
    } finally {
      await app.close();
    }
  });
}

test("a desktop 1280×720 with a mouse: Except's name stands beside its field, so above it the list keeps the plain 8", async (t) => {
  const app = await openApp({ width: 1280, height: 720, hover: true, signal: t.signal });
  try {
    await exceptField(app);
    for (const [y, side] of [[200, "bottom"], [600, "top"]]) {
      await fieldTo(app, y);
      await openList(app);
      const got = await listAt(app);
      console.log(`desktop 1280x720, field at ${y}: ${J(got)}`);
      assert.ok(got.name.bottom > got.field.top, `the name beside the field: ${J(got)}`);
      assert.equal(got.side, side, J(got));
      assertPlaced(got, `desktop, field at ${y}`);
      await shutList(app);
    }
  } finally {
    await app.close();
  }
});
