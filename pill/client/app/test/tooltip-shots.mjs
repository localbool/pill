// The app's tooltip pictured in the real app (a demo hub on the realistic seed, Chrome) for the UI quality gate, Dark and
// Light (wiki design-system-and-ux/tooltips, section 9): on a desktop with a mouse, on an iPad with its trackpad and then a
// finger, on a phone with a finger, and Light in the two palettes where the tip stands out least, right to left, and in
// forced colours. What each tip said goes to notes.txt, a FAIL line for one that was not there (or, after a finger, was).
//
//   CHROME=… node test/tooltip-shots.mjs <folder> [desktop|tablet|phone|extra]

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, rows } from "./speed-seed.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "shots/tooltip");
const only = process.argv[3] ?? null;
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const notes = [];
const TIP = `(() => { const t = document.querySelector('.u-tip'); return t?.matches(':popover-open') ? [...t.children].map((c) => c.textContent).filter(Boolean).join(' | ') : null; })()`;
/** The first of `sel` that is drawn, whole in the window and what the pointer would meet there. */
const FIND = (sel) => `(() => { for (const el of document.querySelectorAll(${J(sel)})) { const r = el.getBoundingClientRect(); if (r.width < 4 || r.height < 4 || r.top < 0 || r.bottom > innerHeight || r.left < 0 || r.right > innerWidth) continue; const x = r.left + r.width / 2, y = r.top + r.height / 2; const hit = document.elementFromPoint(x, y); if (hit && (el.contains(hit) || hit.contains(el))) return { x, y }; } return null; })()`;
/** A thread's row with its state laid over it, as outcome-ledger-shots.mjs does. */
const LAID_OVER = (over) => `(() => {
  const p = __pill.the();
  const o = ${J(over)};
  const wrap = (kind, k, r) => (kind === 'thread' && r && o[k] ? { ...r, ...o[k] } : r);
  const row = p.row.bind(p); p.row = (kind, k) => wrap(kind, k, row(kind, k));
  const watchRow = p.watchRow.bind(p); p.watchRow = (kind, k, fn) => watchRow(kind, k, (r) => fn(wrap(kind, k, r)));
  return true;
})()`;

// The palettes are chosen through the hub, which offers them only where the feature is on.
process.env.PILL_DEMO_HUB_ENV = J({ PILL_HUB_FEATURES: "appearance_customization" });
const app = await openApp({ width: 1440, height: 900, hover: true, realistic: true });
const T = app.world.realistic?.threads ?? {};
const thread = T["Dunning emails"] ?? Object.values(T)[0];
const project = JSON.parse(await app.run(`JSON.stringify(__pill.the().row('thread', ${J(thread)})?.project ?? null)`).catch(() => "null"));
// One of Home's newest, so its row is drawn and not behind "Show more".
const HOME_ROW = T["Weekend trip ideas"] ?? null;
// A model to fall back to, so Settings has a row with a Remove. And a Mac's keys, as most desktops here have.
const roles = rows(app.hub, "role");
const naming = roles.find((r) => r.built_in === "titles")?.id;
const picks = [{ model: "Haiku 5.5", harness: "studio-runner" }, ...roles.filter((r) => typeof r.model === "string").map((r) => ({ model: r.model, ...(r.harness ? { harness: r.harness } : {}) })), { model: "Haiku 5.5" }];
const refused = [];
if (!picks.some((f) => { const r = cmd(app.hub, "role.update", { role: naming, fallbacks: [f] }); return r.ok !== false || !refused.push(r); })) console.log("no fallback:", J(refused[0]).slice(0, 400));
await app.send("Emulation.setUserAgentOverride", { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36", platform: "MacIntel" });

const media = (over = {}) => {
  const m = { hover: "hover", pointer: "fine", "any-hover": "hover", "any-pointer": "fine", "forced-colors": "none", ...over };
  return app.send("Emulation.setEmulatedMedia", { features: Object.entries(m).map(([name, value]) => ({ name, value })) });
};
const size = (width, height) => app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: width <= 600 });
const move = (x, y) => app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none", pointerType: "mouse" });
const at = (where) => app.run(`(__pill.go(${J(where)}), true)`);
async function load(mode, before = "") {
  await app.send("Page.navigate", { url: "about:blank" });
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
  await app.until(`typeof __pill !== 'undefined' && __pill.whole !== false && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.app.r27')`, 30_000);
  await app.run(`document.fonts.ready.then(() => true)`);
  if (before) await app.run(before);
  await app.run(`(__pill.toasts.dismissAll(), true)`);
  await wait(800);
}
const THREAD = { project, screen: { kind: "thread", id: thread } };
const HOME = { project: null, screen: { kind: "none" } };
const inThread = async () => (await at(THREAD), await app.until(`!!document.querySelector('.th .cmp')`, 20_000), await wait(1200));

/** One picture with a mouse: the pointer rests on `sel`, its tip is up, and says `want`. */
async function rest(name, sel, want, within = 8_000) {
  let p = await app.until(FIND(sel), within).catch(() => null);
  if (!p) return void notes.push(`FAIL ${name}: nothing drawn for ${sel}`);
  await move(p.x + 40, Math.max(2, p.y - 60));
  // Where it is once it stands still: a sidebar's rows move as the demo's turns end.
  for (let same = 0, i = 0; same < 4 && i < 60; i++) {
    await wait(500);
    const now = await app.run(FIND(sel));
    same = now && now.x === p.x && now.y === p.y ? same + 1 : 0;
    p = now ?? p;
  }
  await move(p.x, p.y);
  const said = await app.until(TIP, 2_500).catch(() => null);
  await wait(250);
  await app.shot(join(out, `${name}.png`));
  notes.push(`${said && want.test(said) ? "ok  " : "FAIL"} ${name}: ${J(said)}`);
  await move(5, 895);
  await wait(450);
}
/** One with a finger: tapped, then nothing. */
async function tapped(name, sel) {
  const p = await app.until(FIND(sel), 8_000).catch(() => null);
  if (!p) return void notes.push(`FAIL ${name}: nothing drawn for ${sel}`);
  await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [p] });
  await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await wait(1000);
  const said = await app.run(TIP);
  await app.shot(join(out, `${name}.png`));
  notes.push(`${said === null ? "ok  " : "FAIL"} ${name}: ${J(said)}`);
}

const MORE = ".th > header .ib[aria-label='More'], .th .thh .ib[aria-label='More'], .th .ib[aria-label='More']";
const COMPOSER = ".th .cmp .ib[aria-label='Speak'], .th .cmp .ib";
try {
  for (const mode of ["ink", "paper"]) {
    const theme = mode === "ink" ? "dark" : "light";
    if (!only || only === "desktop") {
      const d = `desktop-1440x900-${theme}`;
      await media();
      await size(1440, 900);
      await load(mode, HOME_ROW ? LAID_OVER({ [HOME_ROW]: { state: "running", turn: "trn_s", quiet: { turn: "trn_s", nudged_at: Date.now() - 480_000, stuck_at: Date.now() - 120_000 }, last_turn: { turn: "trn_r", how: "done", at: Date.now() - 1_200_000 } } }) : "");
      if (HOME_ROW) await inThread();
      await at(HOME);
      await wait(1200);
      await rest(`${d}-01-rail-project`, ".rail button[data-project]:nth-of-type(4)", /\S/);
      await rest(`${d}-02-sidebar-search`, ".sh .ib[aria-label='Search']", /^Search \| ⌘K$/);
      if (HOME_ROW) {
        // While the demo's queued turns run, the sidebar folds the row away under Working: it is waited for until they end.
        await rest(`${d}-03-row-stuck`, ".col li.trw:has(.mk[title='Stuck']) > .row", /^Stuck/, 240_000);
      } else notes.push(`FAIL ${d}-03-row-stuck: no thread of Home's to lay it over`);
      await inThread();
      await rest(`${d}-04-thread-more`, MORE, /^More$/);
      await app.run(`(() => { const f = document.querySelector('.th .cmp [contenteditable="true"], .th .cmp textarea'); f.focus(); document.execCommand('selectAll'); return true; })()`);
      await app.send("Input.insertText", { text: "Shorten the second one" });
      await wait(500);
      await rest(`${d}-05-composer-send`, ".th .cmp .snd", /^(Send|Send into this turn) \| Enter$/);
      const words = await app.run(`(() => { const all = [...document.querySelectorAll('.th .msgs button[aria-label="Copy reply"]')].at(-1); all?.scrollIntoView({ block: 'center' }); const m = all?.closest('.turn, .m, article, li') ?? all?.parentElement; if (!m) return null; const r = m.getBoundingClientRect(); return { x: r.left + 40, y: Math.min(r.bottom - 12, 700) }; })()`);
      if (words) await move(words.x, words.y);
      await wait(500);
      await rest(`${d}-06-message-action`, ".th .msgs button[aria-label='Copy reply']", /^Copy/);
      await app.run(`(document.querySelector('.th .cmp .u-mp-chip')?.click(), true)`);
      await wait(700);
      if (!(await app.run(`!!document.querySelector('.u-mp')`))) {
        await at({ project: null, screen: { kind: "new" } });
        await app.until(`!!document.querySelector('.th .cmp .u-mp-chip')`, 10_000).catch(() => null);
        await app.run(`(document.querySelector('.th .cmp .u-mp-chip')?.click(), true)`);
        await wait(700);
      }
      await rest(`${d}-07-model-picker`, ".u-mp .u-mp-view[data-view]:nth-of-type(2), .u-mp .u-mp-view", /\S/);
      await app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
      await app.run(`(document.querySelector('.rail .npr').click(), true)`);
      await wait(800);
      await rest(`${d}-08-in-a-sheet`, ".u-sheet .u-sheet-x", /^Close \| Esc$/);
      await app.run(`(document.querySelector('.u-sheet .u-sheet-x')?.click(), true)`);
      await wait(500);
      await app.run(`(location.hash = '#/settings/models/naming', true)`);
      await wait(1500);
      await rest(`${d}-09-settings-remove`, ".us-page [data-tip='Remove']", /^Remove$/);
      await load(mode);
      await inThread();
      // The control nearest the window's right edge, given words long enough to have to be held off that edge.
      await app.run(`(() => { const all = [...document.querySelectorAll('.th button')].filter((b) => { const r = b.getBoundingClientRect(); return r.width > 4 && r.top >= 0 && r.top < 80 && r.right <= innerWidth && b.querySelector('svg'); }).sort((a, b) => b.getBoundingClientRect().right - a.getBoundingClientRect().right); all[0]?.setAttribute('data-shot', 'edge'); all[0]?.setAttribute('data-tip', 'Files, notes and settings of this thread'); return !!all[0]; })()`);
      await rest(`${d}-10-right-edge`, "[data-shot='edge']", /^Files, notes and settings/);
      await app.run(`(() => { const el = [...document.querySelectorAll('.th .msgs time[title], .th .msgs [title]')].find((e) => { const r = e.getBoundingClientRect(); return r.width > 10 && r.top > 200 && r.bottom < innerHeight - 200; }) ?? document.querySelector('.th [title]'); el.setAttribute('data-shot', 'long'); el.title = 'Compare the three dunning emails against last quarter\\u2019s, keep the warm tone of the first one, and say plainly in the last what happens to the account when the card fails again on the 28th'; return true; })()`);
      await rest(`${d}-11-long-text`, "[data-shot='long']", /^Compare the three/);
    }
    if (!only || only === "tablet") {
      const d = `ipad-834x1194-${theme}`;
      await size(834, 1194);
      await media({ pointer: "coarse", "any-pointer": "coarse" });
      await load(mode);
      await inThread();
      await rest(`${d}-trackpad-header`, MORE, /^More$/);
      await rest(`${d}-trackpad-composer`, COMPOSER, /\S/);
    }
    if (!only || only === "extra") {
      await media();
      await size(1440, 900);
      if (mode === "paper") {
        const NONE = { theme: null, accent: null, ui_font: null, reading_font: null, code_font: null, code_wrap: null, terminal_sync: null, custom_themes: null };
        for (const p of ["rose-pine", "gruvbox"]) {
          await load(mode);
          await app.until("typeof __pillAppearance !== 'undefined' && __pillAppearance.offered() === true", 20_000);
          await app.run(`__pillAppearance.changeAppearance(${J({ ...NONE, theme: p })}).then(() => true)`);
          await wait(800);
          await at(HOME);
          await wait(800);
          await rest(`extra-${p}-light-rail`, ".rail button[data-project]:nth-of-type(4)", /\S/);
          await inThread();
          await rest(`extra-${p}-light-composer`, COMPOSER, /\S/);
        }
        await app.run(`__pillAppearance.changeAppearance(${J(NONE)}).then(() => true)`);
      }
      await load(mode);
      await app.run(`(document.documentElement.dir = 'rtl', true)`);
      await wait(600);
      await rest(`extra-rtl-${theme}-rail`, ".rail button[data-project]:nth-of-type(4)", /\S/);
      await media({ "forced-colors": "active" });
      await load(mode);
      await rest(`extra-forced-colors-${theme}-rail`, ".rail button[data-project]:nth-of-type(4)", /\S/);
      await media();
    }
  }
  // The fingers last: a page under touch emulation is not given its mouse back.
  await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await media({ hover: "none", "any-hover": "none", pointer: "coarse", "any-pointer": "coarse" });
  for (const mode of ["ink", "paper"]) {
    const theme = mode === "ink" ? "dark" : "light";
    for (const [device, w, h] of [["ipad", 834, 1194], ["phone", 390, 844]]) {
      if (only && only !== (device === "ipad" ? "tablet" : "phone")) continue;
      await size(w, h);
      await load(mode);
      await inThread();
      await tapped(`${device}-${w}x${h}-${theme}-finger-composer`, ".th .cmp .ib, .th .cmp .comp-rest");
      await load(mode);
      await inThread();
      await tapped(`${device}-${w}x${h}-${theme}-finger-header`, MORE);
    }
  }
} finally {
  notes.sort((a, b) => Number(b.startsWith("FAIL")) - Number(a.startsWith("FAIL")));
  writeFileSync(join(out, "notes.txt"), `${notes.join("\n")}\n`);
  console.log(notes.join("\n"));
  await app.close();
}
process.exit(notes.some((n) => n.startsWith("FAIL")) ? 1 : 0);
