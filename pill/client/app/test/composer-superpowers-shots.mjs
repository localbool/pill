// Pictures of the composer superpowers (waves/active #45451) for looking at by eye (the 4-layer UI gate's layer 3), on
// the real app against a real hub: the `/` list open in a project's thread, Smart Paste's chips in the words
// (Log A and Log B) and a paste open in its editor, the snippets' modal (a sheet on a phone), the snippet form, and `/` at Home and on a new
// discussion, on a desktop (1440 by 900), an iPad on its side
// (1194 by 834, a finger) and upright (834 by 1194, a finger) and a phone (390 by 844, a finger), in Dark and in Light.
// Each picture is checked as it is shot: nothing runs past the screen sideways, under a finger every control drawn is a
// 44px target, and an editor's words are 16px under a finger (iOS never zooms into them). A failed check is named in
// manifest.json and the script exits 1 once every picture is taken.
//
//   CHROME=… node test/composer-superpowers-shots.mjs <folder>
//
// Writes <device>-<state>-<mode>.png and manifest.json.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = resolve(process.argv[2] ?? "composer-superpowers-shots");
mkdirSync(out, { recursive: true });

const STATES = ["slash", "paste-inline", "paste-modal", "snippets"];
/** The rest of the inventory (Step 0): the snippet form (the draft saved as one), `/` in a Home thread and on a new discussion. */
const MORE = ["snippet-new", "slash-home", "slash-new"];
const DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false, mobile: false, states: [...STATES, ...MORE] },
  { name: "ipad-landscape", width: 1194, height: 834, touch: true, mobile: false, states: STATES },
  { name: "ipad-portrait", width: 834, height: 1194, touch: true, mobile: false, states: [...STATES, ...MORE] },
  { name: "phone", width: 390, height: 844, touch: true, mobile: true, states: [...STATES, ...MORE, "paste-modal-kb"] },
  // A tall desktop: the paste editor fits the sheet, its actions on screen (Opus 5.6 polish M1).
  { name: "desktop-tall", width: 1440, height: 1200, touch: false, mobile: false, states: ["paste-modal"] },
];
const MODES = ["dark", "light"];

const lines = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join("\n");
const LOG = lines(84, (i) => `2026-12-21T10:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}Z INFO hub::sync: tick ${i} rev=${8291000 + i}`);
const JSON_PASTE = JSON.stringify({ items: Array.from({ length: 18 }, (_, i) => ({ id: `itm_${i}`, state: i % 3 ? "open" : "done" })) }, null, 2);
const pastes = (texts) => texts.map((text, i) => ({ id: `sp_shot${i}`, text, at: 1797878000000 + i }));
/** Two long pastes as chips in the words: Log A and Log B. */
const INLINE_WORDS = "This is Log A: [[pill:paste:sp_shot0]] and this is Log B: [[pill:paste:sp_shot1]]";
const SNIPPETS = [
  { id: "snp_shot_1", title: "Release checklist", slug: "release", body: "Release checklist\n- Version bumped\n- What's New drafted\n- Redpill soak 24h\n- Owner sign-off\n- {{cursor}}", createdAt: 1, updatedAt: 1 },
  { id: "snp_shot_2", title: "Bug report", slug: "bug", body: "Steps:\n1. {{cursor}}\nExpected:\nActual:", createdAt: 2, updatedAt: 2 },
  { id: "snp_shot_3", title: "Review ask", slug: "review", body: "Please review base..head with receipts.", createdAt: 3, updatedAt: 3 },
];

/** Overflow sideways; under a finger every visible control in the tray, the list and the modal under 44px on a side; an editor's font. */
const CHECK = `(() => {
  const vis = (b) => b.getClientRects().length && getComputedStyle(b).visibility !== 'hidden' && !b.closest('[hidden]');
  const small = [...document.querySelectorAll('.pm-sheet button, .pm-sheet textarea, .slp [role=option], .snp-sheet button, .snp-sheet input, .snp-sheet textarea')]
    .filter(vis)
    .map((b) => { const r = b.getBoundingClientRect(); return { c: (b.getAttribute('aria-label') || b.textContent.trim() || b.className).toString().slice(0, 40), w: Math.round(r.width), h: Math.round(r.height) }; })
    .filter((r) => r.w < 43.5 || r.h < 43.5);
  const chips = [...document.querySelectorAll('.rte .ich[data-type="paste"]')];
  const comp = document.querySelector('.cmp .comp')?.getBoundingClientRect();
  const msgs = document.querySelector('.msgs')?.getBoundingClientRect();
  const pop = document.querySelector('.slp')?.getBoundingClientRect();
  const font = (sel) => (document.querySelector(sel) ? getComputedStyle(document.querySelector(sel)).fontSize : null);
  return {
    overflow: document.documentElement.scrollWidth - innerWidth,
    small,
    coarse: matchMedia('(pointer: coarse)').matches,
    chips: chips.map((c) => c.querySelector('.icht')?.textContent ?? ''),
    chipRadius: chips.map((c) => parseFloat(getComputedStyle(c).borderTopLeftRadius)).filter((r) => r < 10),
    chipBorder: chips.some((c) => parseFloat(getComputedStyle(c).borderTopWidth) > 0),
    chipX44: chips.map((c) => c.querySelector('.icx')).filter(Boolean).map((x) => { const r = x.getBoundingClientRect(); const a = getComputedStyle(x, '::after'); return a.content !== 'none' && a.position === 'absolute' ? Math.max(r.height, 44) : r.height; }).filter((h) => h < 43.5),
    composerW: comp ? Math.round(comp.width) : null,
    transcript: msgs ? Math.round((msgs.height / innerHeight) * 100) / 100 : null,
    popover: pop ? { left: Math.round(pop.left), right: Math.round(pop.right), top: Math.round(pop.top), bottom: Math.round(pop.bottom) } : null,
    pasteFont: font('.pm-sheet .pm-t'),
    pasteFamily: document.querySelector('.pm-sheet .pm-t') ? getComputedStyle(document.querySelector('.pm-sheet .pm-t')).fontFamily : null,
    snippetFont: font('.snp-sheet .snp-b'),
    removeStacked: (() => { const b = document.querySelector('.pm-sheet .pm-rm'); if (!b) return false; const i = b.querySelector('svg, .ic, .u-ic')?.getBoundingClientRect(); const t = b.querySelector('span')?.getBoundingClientRect(); return !!i && !!t && Math.abs((i.top + i.bottom) / 2 - (t.top + t.bottom) / 2) >= 4; })(),
    sliRights: [...document.querySelectorAll('[data-slot=trigger-menu-content][data-open].slp [role=option]:not([hidden]) .sli-e')].map((e) => e.getBoundingClientRect().right),
    pmFit: (() => {
      const sheet = document.querySelector('.pm-sheet');
      if (!sheet) return null;
      const r = sheet.getBoundingClientRect(), save = document.querySelector('.pm-sheet .pm-save')?.getBoundingClientRect();
      const b = sheet.querySelector('.u-sheet-b'), t = sheet.querySelector('.pm-t');
      const lh = t ? parseFloat(getComputedStyle(t).lineHeight) : 0;
      const a = sheet.querySelector('.pm-a')?.getBoundingClientRect();
      return {
        saveInside: !!save && save.top >= r.top - 0.5 && save.bottom <= r.bottom + 0.5 && save.left >= r.left - 0.5 && save.right <= r.right + 0.5,
        bodyOverX: b ? b.scrollWidth - b.clientWidth : 0,
        bodyOverY: b ? b.scrollHeight - b.clientHeight : 0,
        textOverX: t ? t.scrollWidth - t.clientWidth : 0,
        lines: t && lh ? Math.floor(t.clientHeight / lh) : 0,
        actionsBottom: a ? Math.round(a.bottom) : null,
        viewBottom: Math.round(visualViewport?.height ?? innerHeight),
        // The kind and its counts against the sheet's close: their vertical centres (Opus final polish F1).
        headMid: (() => { const n = sheet.querySelector('.pm-n')?.getBoundingClientRect(), x = sheet.querySelector('.u-sheet-x')?.getBoundingClientRect(); return n && x ? [n.top + n.height / 2, x.top + x.height / 2] : null; })(),
      };
    })(),
    slashTitles: [...document.querySelectorAll('[data-slot=trigger-menu-content][data-open].slp [role=option]:not([hidden]) .sli-t')].map((t) => t.textContent),
    ring: [...document.querySelectorAll('.pm-comp, .snp-comp')].some((e) => { const s = getComputedStyle(e); return s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0 || parseFloat(s.borderTopWidth) > 0; }),
    radius: [...document.querySelectorAll('.pm-sheet .u-btn, .snp-sheet .snp-ins')].filter(vis).map((b) => getComputedStyle(b).borderTopLeftRadius).filter((r) => parseFloat(r) < 14).slice(0, 4),
  };
})()`;

/** A paste chip's words against the line's baseline (a zero-size mark on each), and its fill selected and at rest. */
const CHIP_LINE = `(() => {
  const chip = document.querySelector('.rte .ich[data-type="paste"]');
  const label = chip?.querySelector('.icht');
  if (!chip || !label) return null;
  const mark = () => { const m = document.createElement('span'); m.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline'; return m; };
  const a = mark();
  label.appendChild(a);
  // The words' baseline on the chip's own line: a mark just before the chip, else just after it (a chip wrapped to a
  // new line leaves the one before it on the line above).
  const box = chip.getBoundingClientRect();
  const onLine = (m) => { const t = m.getBoundingClientRect().top; return t >= box.top - 1 && t <= box.bottom + 1; };
  let baseline = null;
  for (const before of [true, false]) {
    const b = mark();
    chip.parentNode.insertBefore(b, before ? chip : chip.nextSibling);
    if (onLine(b)) baseline = Math.abs(a.getBoundingClientRect().top - b.getBoundingClientRect().top);
    b.remove();
    if (baseline !== null) break;
  }
  a.remove();
  if (baseline === null) baseline = -1;
  const rest = getComputedStyle(chip).backgroundColor;
  chip.setAttribute('data-selected', '');
  const sel = getComputedStyle(chip).backgroundColor;
  chip.removeAttribute('data-selected');
  return { baseline: Math.round(baseline * 10) / 10, rest, sel };
})()`;
/** The highlighted / row whole inside the list's own scroller. */
const LAST_ROW = `(() => {
  const hl = document.querySelector('[data-slot=trigger-menu-content][data-open].slp [role=option][data-highlighted]');
  const list = document.querySelector('[data-slot=trigger-menu-content][data-open].slp .mnli');
  if (!hl || !list) return { hl: !!hl, list: !!list };
  const r = hl.getBoundingClientRect(), l = list.getBoundingClientRect();
  return r.top >= l.top - 0.5 && r.bottom <= l.bottom + 0.5 ? true : { row: [Math.round(r.top), Math.round(r.bottom)], list: [Math.round(l.top), Math.round(l.bottom)] };
})()`;
/** The keys up as iOS has them (as composer-notes-ux-shots.mjs): the visual viewport shortened, said with its resize. */
const keyboardUp = (h) => `(() => {
  Object.defineProperty(visualViewport, 'height', { configurable: true, get: () => ${h} });
  visualViewport.dispatchEvent(new Event('resize'));
  return true;
})()`;
const keyboardDown = `(() => { delete visualViewport.height; visualViewport.dispatchEvent(new Event('resize')); return true; })()`;

const manifest = [];
let failed = 0;
// On a hub told to offer it (`src/features.ts`): by default the part is unfinished there, and not said.
process.env.PILL_DEMO_HUB_ENV = J({ PILL_HUB_FEATURES: "composer_superpowers" });
const app = await openApp({ width: 1440, height: 900, threads: 1, hover: true });
try {
  const project = app.world.projects[0];
  const thread = app.world.threads[0];
  /** The screen a state is shot on: the project's thread, a new thread at Home, or the project's new discussion. */
  const open = async (state) => {
    await app.send("Page.reload", { ignoreCache: false });
    await sleep(500);
    await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
    const to = state === "slash-home" ? { project: null, screen: { kind: "new" } } : state === "slash-new" ? { project, screen: { kind: "new" } } : { project, screen: { kind: "thread", id: thread } };
    await app.run(`__pill.go(${J(to)})`);
    await app.until(`!!document.querySelector('#msg')`, 30_000);
    await app.until(`(__pill.the().status.features ?? []).includes("feat:composer_superpowers")`, 30_000);
    if (to.screen.kind === "thread") await app.until(`[...document.querySelectorAll('.msgs .ag p')].length > 0`, 30_000).catch(() => {});
    await sleep(400);
  };
  const seed = (state) =>
    app.run(`(() => {
      localStorage.setItem(${J(`pill:snippets:${project}`)}, ${J(J(SNIPPETS))});
      // No draft left over from a state shot before (a / typed on a new discussion).
      for (const k of [${J(`pill:draft:new:${project}`)}, "pill:draft:new:home"]) localStorage.removeItem(k);
      const k = ${J(`pill:pastes:${thread}`)};
      const inline = ${J(state)}.startsWith('paste');
      if (inline) {
        localStorage.setItem(k, ${J(J(pastes([LOG, JSON_PASTE])))});
        localStorage.setItem(${J(`pill:draft:${thread}`)}, ${J(INLINE_WORDS)});
      } else {
        localStorage.removeItem(k);
        localStorage.removeItem(${J(`pill:draft:${thread}`)});
      }
      return true;
    })()`);
  const type = async (words) => {
    await app.run(`(() => { const t = document.querySelector('#msg'); t.focus(); t.value = ''; t.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' })); return true; })()`);
    await app.send("Input.insertText", { text: words });
  };
  const press = async (key, code) => {
    await app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code: key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code });
    await app.send("Input.dispatchKeyEvent", { type: "keyUp", key, code: key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code });
  };
  const escape = () => press("Escape", 27);
  const enter = async () => {
    await app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
    await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
  };
  const shoot = async (file, device, state, more = []) => {
    await sleep(450);
    await app.shot(join(out, file));
    const c = await app.run(CHECK);
    const problems = [];
    if (c.overflow > 0) problems.push(`runs ${c.overflow}px past the screen`);
    if (device.touch && !c.coarse) problems.push("not a coarse pointer");
    if (device.touch && c.small.length) problems.push(`under 44px: ${J(c.small)}`);
    if (state.startsWith("paste") && c.chips.length !== 2) problems.push(`chips in the words: ${J(c.chips)}`);
    if (c.chipRadius.length) problems.push(`a paste chip not a pill: ${J(c.chipRadius)}`);
    if (c.chipBorder) problems.push("a paste chip drawn with a border");
    if (device.touch && c.chipX44.length) problems.push(`a paste chip's x under 44px to a finger: ${J(c.chipX44)}`);
    if (state === "paste-modal" && !c.pasteFont) problems.push("no paste editor");
    if (c.pasteFamily && !/mono/i.test(c.pasteFamily)) problems.push(`the paste editor not in the code face: ${c.pasteFamily}`);
    if (device.touch && c.pasteFont && c.pasteFont !== "16px") problems.push(`paste editor font ${c.pasteFont}`);
    if (device.touch && c.snippetFont && c.snippetFont !== "16px") problems.push(`snippet editor font ${c.snippetFont}`);
    if (state.startsWith("slash") && !c.popover) problems.push("no / list");
    if (state === "slash-home" && !c.slashTitles.includes("Switch model & effort")) problems.push(`Home's / list has no Switch model & effort: ${J(c.slashTitles)}`);
    if (state === "slash-new" && (!c.slashTitles.includes("Settle idle threads") || c.slashTitles.includes("Pin thread"))) problems.push(`a new discussion's / list: ${J(c.slashTitles)}`);
    if (state === "snippet-new" && !c.snippetFont) problems.push("no snippet form");
    if (c.popover && (c.popover.left < 0 || c.popover.right > device.width || c.popover.top < 0)) problems.push(`the / list off the screen ${J(c.popover)}`);
    if (c.radius.length) problems.push(`square controls: ${J(c.radius)}`);
    if (c.removeStacked) problems.push("Remove's icon and word are not on one line");
    if (c.ring) problems.push("an editor drawn with a ring or a border");
    if (c.sliRights.length > 1 && Math.max(...c.sliRights) - Math.min(...c.sliRights) > 1) problems.push(`the / list's tokens not on one edge: ${J(c.sliRights.map(Math.round))}`);
    if (state.startsWith("paste-modal") && c.pmFit) {
      const f = c.pmFit;
      if (!f.saveInside) problems.push("Save outside the paste editor's sheet");
      if (f.bodyOverX > 1 || f.textOverX > 1) problems.push(`the paste editor scrolls sideways: ${J(f)}`);
      if (f.bodyOverY > 1) problems.push(`the paste editor's sheet scrolls: ${J(f)}`);
      if (f.lines < 3) problems.push(`the paste editor shows ${f.lines} lines`);
      if (f.actionsBottom !== null && f.actionsBottom > f.viewBottom + 0.5) problems.push(`the paste editor's actions under the keyboard: ${J(f)}`);
      if (!f.headMid) problems.push("no paste title or close");
      else if (Math.abs(f.headMid[0] - f.headMid[1]) > 1) problems.push(`the paste title off the close's centre: ${J(f.headMid.map((v) => Math.round(v * 10) / 10))}`);
    }
    problems.push(...more);
    if (problems.length) failed++;
    manifest.push({ file, device: device.name, state, ...c, problems });
    console.log(`${file}: ${problems.length ? `FAIL ${problems.join("; ")}` : "ok"} ${J({ chips: c.chips, transcript: c.transcript, popover: c.popover })}`);
  };

  for (const device of DEVICES) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: device.width, height: device.height, deviceScaleFactor: 2, mobile: device.mobile });
    await app.send("Emulation.setTouchEmulationEnabled", device.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    for (const mode of MODES) {
      await app.run(`(localStorage.setItem("pill.theme", ${J(mode)}), true)`);
      for (const state of device.states) {
        await seed(state);
        await open(state);
        if (state.startsWith("slash")) {
          await type("/");
          await app.until(`!!document.querySelector('[data-slot=trigger-menu-content][data-open].slp')`, 8_000).catch(() => console.log(`${device.name}-${state}-${mode}: no / list`));
        } else if (state === "paste-inline") {
          await app.until(`document.querySelectorAll('.rte .ich[data-type="paste"]').length === 2`, 10_000).catch(() => console.log(`${device.name}-${state}-${mode}: no chips`));
          // The chip's words on the line's baseline, and its selected fill its own (measured, then taken back).
          await sleep(300);
          const m = await app.run(CHIP_LINE);
          const more = [];
          if (!m) more.push("no chip to measure");
          else {
            if (m.baseline < 0) more.push("no words on a paste chip's line to measure its baseline against");
            else if (m.baseline > 0.5) more.push(`a paste chip ${m.baseline}px off the words' baseline`);
            if (m.rest === m.sel) more.push("a selected paste chip has no fill of its own");
          }
          await shoot(`${device.name}-${state}-${mode}.png`, device, state, more);
          await escape();
          continue;
        } else if (state === "paste-modal-kb") {
          await app.until(`!!document.querySelector('.rte .ich[data-type="paste"]')`, 10_000);
          await app.run(`document.querySelector('.rte .ich[data-type="paste"]').click()`);
          await app.until(`!!document.querySelector('.pm-sheet .pm-t')`, 5_000).catch(() => console.log(`${device.name}-${state}-${mode}: no paste editor`));
          await app.run(`(document.querySelector('.pm-sheet .pm-t').focus(), true)`);
          await app.run(keyboardUp(500));
          await sleep(400);
          await shoot(`${device.name}-${state}-${mode}.png`, device, state);
          await app.run(keyboardDown);
          await escape();
          continue;
        } else if (state === "paste-modal") {
          await app.until(`!!document.querySelector('.rte .ich[data-type="paste"]')`, 10_000);
          await app.run(`document.querySelector('.rte .ich[data-type="paste"]').click()`);
          await app.until(`!!document.querySelector('.pm-sheet .pm-t')`, 5_000).catch(() => console.log(`${device.name}-${state}-${mode}: no paste editor`));
        } else if (state === "snippet-new") {
          await type("Release notes for the hub /snip");
          await app.until(`!!document.querySelector('[data-slot=trigger-menu-content][data-open].slp [role=option]:not([hidden])')`, 8_000).catch(() => {});
          await enter();
          await app.until(`!!document.querySelector('.snp-sheet .snp-b')`, 8_000).catch(() => console.log(`${device.name}-${state}-${mode}: no snippet form`));
        } else if (state === "snippets") {
          await type("/manage");
          await app.until(`!!document.querySelector('[data-slot=trigger-menu-content][data-open].slp [role=option]:not([hidden])')`, 8_000).catch(() => {});
          await enter();
          await app.until(`!!document.querySelector('.snp-sheet .snp-row')`, 8_000).catch(() => console.log(`${device.name}-${state}-${mode}: no snippets modal`));
        }
        await shoot(`${device.name}-${state}-${mode}.png`, device, state);
        // The / list: the last row reached by the keys is whole in the list (its scroller moved to the list itself).
        if (state.startsWith("slash")) {
          const n = await app.run(`document.querySelectorAll('[data-slot=trigger-menu-content][data-open].slp [role=option]:not([hidden])').length`);
          for (let i = 1; i < n; i++) await press("ArrowDown", 40);
          await sleep(250);
          const seen = await app.run(LAST_ROW);
          if (seen !== true) {
            failed++;
            manifest[manifest.length - 1].problems.push(`the last / row not whole after ArrowDown: ${J(seen)}`);
            console.log(`${device.name}-${state}-${mode}: FAIL last row ${J(seen)}`);
          }
        }
        // Whatever is open is let go before the next state: the list, the modal.
        await escape();
      }
    }
  }
} finally {
  writeFileSync(join(out, "manifest.json"), JSON.stringify({ failed, shots: manifest }, null, 2));
  await app.close();
}
console.log(`${manifest.length} pictures, ${failed} with problems: ${out}`);
if (failed) process.exit(1);
