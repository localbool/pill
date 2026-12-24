// Pictures for the Layer 3 visual audit of board waves/active #31374 (itm_01MA78WJGJ93ME72M9ZTQM1SZM, Unified Back
// navigation) and #35548 (itm_01MA9C86YS29TN1GF51NAFK3S6, the sidebar's one auto-hiding Back), on the demo's stand-in
// hub. Desktop 1440x900 (a mouse), Tablet 1024x768 (a mouse) and 834x1194 (a finger), Phone 390x844 (a finger), each in
// Ink (dark) and Paper (light):
// - every device: a cold load at Home, nowhere back to go: no Back in the sidebar's header, and never a Forward button;
// - wide: the sidebar's one Back beside Search and New thread (a thread opened from the Inbox: "Back to Inbox", with
//   the thread's own contextual Back), Back to the Inbox, then Back step by step to the session's first screen where the
//   sidebar's Back is gone, the sidebar folded away (`.sb-off`) on a wiki doc with its in-pane Back, and a Settings page
//   (Models, Prices) with its Back;
// - phone: a thread's header Back, a project's Routines and a project's Wiki with their new Back; the drawer's header
//   never carries the sidebar's Back.
// #38479 (itm_01MAAG0KZ3N69VV6Z0BZFAT6H0): beside the sidebar's Back a pane never draws one of its own. Wide: the
// thread from the Inbox, an ask from the Inbox, Settings' Prices and a routine have none in the pane; an ask opened
// cold (nothing behind it, no sidebar Back) keeps its own. Phone: an ask's Back, as ever.
// #53300 (itm_01MAFRZTQKAAHYDCZFA013S36B): the phone's lists with no Back left of the lockup, its New discussion, Inbox,
// ask, thread and Settings with theirs; New discussion on a desktop and an iPad with none, the sidebar open and folded;
// an ask, Inbox history, Settings' Prices, a chat, an outcome's task and the Assistant's open one with exactly one Back,
// the sidebar's open and their own folded. `tablet-1366-narrow`: a finger's narrowest column, the sidebar's Back alone there too.
// Each page is read for sideways overflow, the header's buttons staying inside it, and what each Back says; anything
// found goes in notes.json and the script exits 1. Beside each PNG, a compact WebP (`webp/`).
// `SHOTS_DEVICES=desktop,phone` takes only those.
// CHROME=… node test/unified-back-nav-shots.mjs <folder>

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const out = resolve(process.argv[2] ?? "unified-back-nav-shots");
mkdirSync(join(out, "webp"), { recursive: true });
const J = JSON.stringify;
// The demo's hub is a Stable one, which does not offer Inbox History: it is told to by name (`features.ts`).
process.env.PILL_DEMO_HUB_ENV = J({ PILL_HUB_FEATURES: "inbox_history" });
const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));
const notes = [];
const screens = [];

const ONLY = (process.env.SHOTS_DEVICES ?? "").split(",").filter(Boolean);
const DEVICES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet-1024", width: 1024, height: 768, finger: false },
  { name: "tablet-834", width: 834, height: 1194, finger: true },
  { name: "tablet-1366-narrow", width: 1366, height: 1024, finger: true, col: 180 },
  { name: "phone", width: 390, height: 844, finger: true },
].filter((d) => !ONLY.length || ONLY.includes(d.name));

/** Sideways overflow, and the sidebar header's buttons running out of it. */
const OVERFLOW = `(() => { const d = document.documentElement; const bad = []; if (d.scrollWidth > innerWidth + 1) bad.push('page ' + d.scrollWidth + '>' + innerWidth); const sh = document.querySelector('.app.r27:not(.phn) > .sh'); if (sh && getComputedStyle(sh).display !== 'none') { const box = sh.getBoundingClientRect(); for (const b of sh.querySelectorAll('button, a')) { const r = b.getBoundingClientRect(); if (r.width && (r.right > box.right + 1 || r.left < box.left - 1)) bad.push('header control out of the header: ' + (b.getAttribute('aria-label') || b.className)); } const kids = [...sh.children].filter((c) => c.getBoundingClientRect().width > 0); for (let i = 1; i < kids.length; i++) { const a = kids[i - 1].getBoundingClientRect(), b = kids[i].getBoundingClientRect(); if (b.left < a.right - 1 && Math.abs(a.top - b.top) < a.height) bad.push('header overlap: ' + kids[i - 1].className + ' / ' + kids[i].className); } } return bad; })()`;
/** What the Backs on screen say: the sidebar header's buttons that step through history (its one Back; never Forward). */
const BACKS = `(() => ({ nav: [...document.querySelectorAll('.app.r27 > .sh .sh-back, .app.r27 > .sh .sh-nav .ib, .app.r27 > .sh [aria-label^="Forward"]')].map((b) => ({ label: b.getAttribute('aria-label'), cls: b.className, disabled: b.disabled, shown: b.getBoundingClientRect().width > 0 })), backs: [...document.querySelectorAll('.main [aria-label^="Back"], .th [aria-label^="Back"]')].filter((b) => b.getBoundingClientRect().width > 0).map((b) => { const r = b.getBoundingClientRect(); return b.getAttribute('aria-label') + ' @' + Math.round(r.left) + ',' + Math.round(r.top) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height) + ' ' + getComputedStyle(b).visibility + '/' + getComputedStyle(b).opacity + ' ' + b.className; }) }))()`;

/** The pane's own Backs drawn (never the sidebar's): what a scene beside the sidebar's Back must not have. */
const PANE_BACKS = `[...document.querySelectorAll('.app.r27 > :is(.main, .th) :is(.bk, .akv-bk, .ccback, .u-bar-back, .wk-back, .dlv-back), .app.r27 > :is(.main, .th) .amh > .ib[aria-label^="Back"]')].filter((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(b).visibility !== 'hidden' && +getComputedStyle(b).opacity > 0; }).map((b) => (b.getAttribute('aria-label') || '') + ' ' + b.className)`;
/** An ask's nav row: drawn only with something in it (no empty row above the ask). */
const EMPTY_NAV = `[...document.querySelectorAll('.main.akv > .akv-nav')].filter((n) => n.getBoundingClientRect().height > 0 && ![...n.querySelectorAll('*')].some((c) => c.getBoundingClientRect().width > 0)).length`;

/** A list's keys from the device's copy, watched until it holds some (15 s at most). */
const KEYS = (spec) => `new Promise((ok) => { let stop = () => {}; const t = setTimeout(() => (stop(), ok([])), 15000); stop = __pill.the().watchList(${J(spec)}, (v) => { if (v && v.length) { clearTimeout(t); ok(v); queueMicrotask(() => stop()); } }); })`;

async function shoot(app, d, mode, scene) {
  const file = `${d.name}-${mode === "ink" ? "dark" : "light"}-${scene}.png`;
  await wait(900);
  await app.shot(join(out, file));
  const g = await app.send("Page.captureScreenshot", { format: "webp", quality: 55, clip: { x: 0, y: 0, width: d.width, height: d.height, scale: 0.5 } });
  writeFileSync(join(out, "webp", file.replace(/\.png$/, ".webp")), Buffer.from(g.data, "base64"));
  const found = (await app.run(OVERFLOW)).map((x) => `overflow: ${x}`);
  const said = await app.run(BACKS);
  const pane = await app.run(PANE_BACKS);
  const emptyNav = await app.run(EMPTY_NAV);
  const close = await app.run(`!!document.querySelector('.main.akv .akv-nav > .akv-x')`);
  if (emptyNav) found.push(`an empty ask nav row drawn (${emptyNav})`);
  return { file, hash: await app.run("location.hash"), said, pane, close, found };
}

/** The scenes with one Back at a time (#53300): each opened with a screen behind it, the sidebar open, then folded away. */
function oneBackScenes(app) {
  const project = app.world.projects[0];
  const ask = rows(app.hub, "ask").find((a) => a.state === "open");
  const noor = rows(app.hub, "contact").find((c) => c.name === "Noor");
  const task = rows(app.hub, "item").find((i) => i.outcome && i.project && i.title);
  const contact = rows(app.hub, "contact").find((c) => c.access?.tier && c.access.tier !== "owner") ?? noor;
  return [
    ["new-discussion", { project, screen: { kind: "new" } }, `!!document.querySelector('.th.fresh #nt-t')`, { folded: 0 }],
    ["ask", ask && { project: null, screen: { kind: "needs", ask: ask.id } }, `!!document.querySelector('.main.akv[data-ask] > .akv-a')`],
    ["inbox-history", { project: null, screen: { kind: "needs", history: true } }, `!!document.querySelector('.ih-page')`],
    ["settings-prices", { project: null, screen: { kind: "settings-page", area: "models", path: ["prices"] } }, `!!document.querySelector('.us-page .u-bar')`],
    ["chat", noor && { project: null, screen: { kind: "chat", channel: "iMessage", contact: noor.id } }, `!!document.querySelector('.s10k .ccbar h1')`],
    ["outcome-task", task && { project: task.project, screen: { kind: "outcome", id: task.outcome, item: task.id } }, `!!document.querySelector('.main.tko .mh.omh')`, { wideOwn: true }],
    ["assistant-detail", contact && { project: null, screen: { kind: "assistant", tab: "approved", sel: contact.id } }, `!!document.querySelector('.asx .adp .adh')`, { wideOwn: true }],
  ];
}
const FOLD = `window.dispatchEvent(new KeyboardEvent('keydown', { key: '\\\\', code: 'Backslash', metaKey: true, bubbles: true }))`;
async function fold(app, off) {
  if ((await app.run(`document.querySelector('.app.r27').classList.contains('sb-off')`)) === off) return;
  await app.run(`(document.activeElement?.blur?.(), ${FOLD}, true)`);
  await app.until(`document.querySelector('.app.r27').classList.contains('sb-off') === ${off}`, 5_000);
}

for (const d of DEVICES) {
  const app = await openApp({ width: d.width, height: d.height, hover: !d.finger, rich: true });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width: d.width, height: d.height, deviceScaleFactor: 2, mobile: d.width <= 600 });
    if (d.finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const mode of ["ink", "paper"]) {
      const record = (s, want) => {
        const bad = [...s.found, ...(want ? want(s) : [])];
        screens.push({ ...s, bad });
        if (bad.length) notes.push(`${s.file}: ${bad.join("; ")}`);
      };
      try {
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}#/` });
        await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.app.r27')`, 40_000);
        if (d.col && !(await app.run(`localStorage.getItem('pill.sidebar.width.v1')`))) {
          await app.run(`localStorage.setItem('pill.sidebar.width.v1', ${J(String(d.col))})`);
          await app.send("Page.reload");
          await wait(500);
          await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.app.r27 > .col')`, 40_000);
        }
        if (d.finger) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }] });
        // 0. A cold load at Home: nowhere back to go, so the sidebar's header has no Back (and no Forward, ever).
        await app.until(`!!document.querySelector('.app.r27 > .sh')`, 20_000).catch(() => {});
        record(await shoot(app, d, mode, "cold-root"), (s) => (s.said.nav.length ? [`sidebar history buttons at a cold Home: ${J(s.said.nav)}`] : []));
        if (d.name !== "phone") {
          const back = (s) => s.said.nav.filter((b) => b.shown).length;
          for (const [scene, to, ready, { folded = 1, wideOwn = false } = {}] of oneBackScenes(app)) {
            if (!to) {
              notes.push(`${d.name}/${mode}: nothing in the demo for ${scene}`);
              continue;
            }
            // From Usage: from the Inbox a wide window puts an ask beside its list (`ask-from-inbox` below).
            await app.run(`__pill.go({ project: null, screen: { kind: "usage" } })`);
            await app.until(`location.hash.startsWith('#/usage')`, 10_000);
            await app.run(`__pill.go(${J(to)}, { via: "jump" })`);
            await app.until(ready, 20_000);
            // Open: the sidebar's alone, a finger's narrowest column too (#54212).
            // (A task and what the Assistant has open draw theirs only one at a time: side by side their list is there.)
            const fits = (n, want) => n === want || (wideOwn && n === 0);
            record(await shoot(app, d, mode, `${scene}-open`), (s) => (back(s) === 1 && !s.pane.length ? [] : [`open: ${back(s)} in the sidebar's header, in the pane ${J(s.pane)}`]));
            await fold(app, true);
            record(await shoot(app, d, mode, `${scene}-folded`), (s) => (fits(s.pane.length, folded) ? [] : [`folded: ${J(s.pane)}, not ${folded}`]));
            await fold(app, false);
          }
          if (d.col) continue;
        }
        // A project and one of its threads, read from the device's copy (never by clicking rows: the phone draws no
        // rail, and a row's tap could land on a chat, an outcome or a lineage instead of a thread).
        let project = null;
        let thread = null;
        for (const p of await app.run(KEYS({ kind: "project" }))) {
          const t = (await app.run(KEYS({ kind: "thread", where: { project: p } })))[0];
          if (t) {
            project = p;
            thread = t;
            break;
          }
        }
        if (!project) throw new Error("no project with a thread in the demo");
        // Opened straight from the project's list, so its Back is the list's.
        await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "none" } })`);
        await wait(400);
        await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(decodeURIComponent(thread))} } })`);
        if (d.name !== "phone") {
          // 1. A thread opened from the Inbox: the sidebar's Back says Inbox, and the thread no Back of its own (#38479).
          await app.run(`__pill.go({ project: null, screen: { kind: "needs" } })`);
          await app.until(`location.hash === '#/inbox'`, 10_000);
          await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(decodeURIComponent(thread))} } })`);
          await app.until(`/\\/t\\//.test(location.hash) && !!document.querySelector('.th')`, 20_000);
          // One sidebar Back (a 44 under a finger), saying where it goes, and no Forward button.
          const one = (s, label) => {
            const bad = [];
            if (s.said.nav.length !== 1 || !/\bsh-back\b/.test(s.said.nav[0].cls)) bad.push(`sidebar history buttons: ${J(s.said.nav)}`);
            else if (!s.said.nav[0].shown || s.said.nav[0].disabled) bad.push(`sidebar Back not live: ${J(s.said.nav[0])}`);
            if (label && s.said.nav[0]?.label !== label) bad.push(`sidebar Back says ${J(s.said.nav[0]?.label)}, not ${J(label)}`);
            return bad;
          };
          /** Beside the sidebar's Back, the pane draws none of its own (#38479). */
          const none = (s) => (s.pane.length ? [`a pane Back beside the sidebar's: ${J(s.pane)}`] : []);
          record(await shoot(app, d, mode, "thread-from-inbox"), (s) => [...one(s, "Back to Inbox"), ...none(s)]);
          // 1b. An ask opened from the Inbox: the sidebar's Back, none in the ask's nav, and no empty row left above it.
          const ask = (await app.run(KEYS({ kind: "ask" })))[0] ?? null;
          if (ask) {
            await app.run(`__pill.go({ project: null, screen: { kind: "needs" } })`);
            await app.until(`location.hash === '#/inbox'`, 10_000);
            await app.run(`__pill.go({ project: null, screen: { kind: "needs", ask: ${J(decodeURIComponent(ask))} } })`);
            await app.until(`!!document.querySelector('.main.akv')`, 20_000);
            record(await shoot(app, d, mode, "ask-from-inbox"), (s) => [...one(s, "Back to Inbox"), ...none(s)]);
          } else notes.push(`${d.name}/${mode}: no ask in the demo`);
          // 2. The sidebar's Back: the Inbox, with the thread now behind it (Forward is the keyboard's and the browser's).
          await app.run(`document.querySelector('.app.r27 > .sh > .sh-back').click()`);
          await app.until(`location.hash === '#/inbox'`, 10_000);
          record(await shoot(app, d, mode, "inbox-after-back"), (s) => one(s, null));
          // 3. Back step by step to the session's first screen: there the sidebar's Back is gone.
          for (let i = 0; i < 40 && (await app.run(`!!document.querySelector('.app.r27 > .sh > .sh-back')`)); i++) {
            const was = await app.run("location.hash");
            await app.run(`document.querySelector('.app.r27 > .sh > .sh-back').click()`);
            await app.until(`location.hash !== ${J(was)}`, 10_000).catch(() => {});
            await wait(300);
          }
          record(await shoot(app, d, mode, "root-after-back"), (s) => (s.said.nav.length ? [`sidebar history buttons at the session's first screen: ${J(s.said.nav)}`] : s.hash === "#/" ? [] : [`stepped back to ${s.hash}, not Home`]));
          // 4. The sidebar folded away on a wiki doc: the doc's own Back stands in the pane.
          await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "wiki" } })`);
          await app.until(`/\\/wiki/.test(location.hash) && !!document.querySelector('.main')`, 20_000);
          await wait(800);
          const DOC = `(() => { for (const a of document.querySelectorAll('a[href*="/wiki/"]')) { const s = decodeURIComponent(a.getAttribute('href').split('/wiki/')[1] || ''); if (s && !s.endsWith('/')) return s; } return null; })()`;
          let doc = await app.run(DOC);
          if (!doc && (await app.run(`!!document.querySelector('.wk-pages')`))) {
            await app.run(`document.querySelector('.wk-pages').click()`);
            await wait(800);
            doc = await app.run(DOC);
            await app.run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
            await wait(400);
          }
          if (!doc) notes.push(`${d.name}/${mode}: no wiki doc in the demo`);
          if (doc) await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "wiki", slug: ${J(doc)} } })`);
          await app.run(`window.dispatchEvent(new KeyboardEvent('keydown', { key: '\\\\', code: 'Backslash', metaKey: true, bubbles: true }))`);
          await app.until(`!!document.querySelector('.app.sb-off')`, 5_000).catch(() => notes.push(`${d.name}/${mode}: the sidebar did not fold`));
          await app.until(`[...document.querySelectorAll('.wk-back')].some((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && r.left >= 0; })`, 5_000).catch(() => {});
          record(await shoot(app, d, mode, "sboff-wiki"), (s) => (s.said.backs.some((b) => / @\d+,\d+ [1-9]/.test(b)) ? [] : ["no in-pane Back with the sidebar folded"]));
          await app.run(`window.dispatchEvent(new KeyboardEvent('keydown', { key: '\\\\', code: 'Backslash', metaKey: true, bubbles: true }))`);
          await app.until(`!document.querySelector('.app.sb-off')`, 5_000).catch(() => {});
          // 5. A Settings page under an area: its Back.
          await app.run(`__pill.go({ project: null, screen: { kind: "settings-page", area: "models", path: ["prices"] } })`);
          await app.until(`/settings\\/models\\/prices/.test(location.hash)`, 10_000);
          record(await shoot(app, d, mode, "settings-prices"), (s) => [...one(s, null), ...none(s)]);
          // 6. A routine from the list: the sidebar's Back, none of the routine's own.
          const routine = (await app.run(KEYS({ kind: "routine" })))[0] ?? null;
          if (routine) {
            await app.run(`__pill.go({ project: null, screen: { kind: "runs" } })`);
            await wait(600);
            await app.run(`__pill.go({ project: null, screen: { kind: "runs", id: ${J(decodeURIComponent(routine))} } })`);
            await app.until(`!!document.querySelector('.rt-pane')`, 20_000).catch(() => {});
            record(await shoot(app, d, mode, "routine"), (s) => [...one(s, null), ...none(s)]);
          }
          // 7. An ask opened cold (a reload at its address: nothing behind, no sidebar Back): its own Back to the Inbox.
          if (ask) {
            await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}#/inbox/${ask}` });
            await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.main.akv')`, 40_000);
            if (d.finger) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }] });
            record(await shoot(app, d, mode, "ask-cold"), (s) => [...(s.said.nav.length ? [`sidebar history buttons on a cold ask: ${J(s.said.nav)}`] : []), ...(d.width >= 1240 ? (s.close ? [] : ["no Close on a cold ask beside the Inbox's list"]) : s.pane.some((b) => /\bakv-bk\b/.test(b)) ? [] : [`no ask Back when opened cold: ${J(s.pane)}`])]);
          }
        } else {
          // 1. A thread's header Back, opened from the project's list.
          await app.until(`/\\/t\\//.test(location.hash) && !!document.querySelector('.th')`, 20_000);
          record(await shoot(app, d, mode, "thread"), (s) => [...(s.said.backs.some((b) => b.startsWith("Back to")) ? [] : [`thread Back says ${J(s.said.backs)}`]), ...(s.said.nav.length ? [`the sidebar's history buttons on a phone: ${J(s.said.nav)}`] : [])]);
          // Back: the project's list, its own address.
          await app.run(`document.querySelector('.th .thh .bk').click()`);
          await app.until(`/^#\\/p\\/[^/]+\\/$/.test(location.hash)`, 10_000).catch(async () => notes.push(`${d.name}/${mode}: thread Back went to ${await app.run("location.hash")}`));
          // The list, a screen behind it: the lockup leads its head, no Back left of it (#53300).
          const plain = (s) => (s.said.nav.length ? [`a Back in the list's head: ${J(s.said.nav)}`] : []);
          await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(decodeURIComponent(thread))} } })`);
          await app.until(`!!document.querySelector('.app.phn:not(.side) > .th')`, 10_000);
          for (const [scene, to] of [["project-list-after-thread", project], ["home-list-after-thread", null]]) {
            await app.run(`__pill.go({ project: ${J(to)}, screen: { kind: "none" } })`);
            await app.until(`!!document.querySelector('.app.phn.side')`, 10_000);
            record(await shoot(app, d, mode, scene), plain);
          }
          // Every screen's own header keeps its Back.
          for (const [scene, to, ready] of [
            ["new-discussion", { project, screen: { kind: "new" } }, `!!document.querySelector('.th.fresh #nt-t')`],
            ["inbox", { project: null, screen: { kind: "needs" } }, `!!document.querySelector('.main.mbi .u-bar')`],
            ["settings", { project: null, screen: { kind: "settings-page" } }, `!!document.querySelector('.us-root .u-bar')`],
          ]) {
            await app.run(`__pill.go(${J(to)})`);
            await app.until(ready, 15_000);
            record(await shoot(app, d, mode, scene), (s) => (s.pane.length === 1 ? [] : [`its own Back: ${J(s.pane)}`]));
          }
          // An ask: its own Back on the phone, as ever.
          const ask = (await app.run(KEYS({ kind: "ask" })))[0] ?? null;
          if (ask) {
            await app.run(`__pill.go({ project: null, screen: { kind: "needs", ask: ${J(decodeURIComponent(ask))} } })`);
            await app.until(`!!document.querySelector('.main.akv')`, 20_000);
            record(await shoot(app, d, mode, "ask"), (s) => (s.pane.some((b) => /\bakv-bk\b/.test(b)) ? [] : [`no ask Back on the phone: ${J(s.pane)}`]));
          }
          // 2. The project's Routines, and 3. its Wiki: a Back on each.
          for (const [scene, screen] of [["project-routines", { kind: "runs" }], ["project-wiki", { kind: "wiki" }]]) {
            await app.run(`__pill.go({ project: ${J(project)}, screen: ${J(screen)} })`);
            await wait(1200);
            record(await shoot(app, d, mode, scene), (s) => (s.said.backs.length ? [] : ["no Back"]));
          }
        }
      } catch (e) {
        notes.push(`${d.name}/${mode}: ${String(e?.message ?? e).slice(0, 240)}`);
        await app.shot(join(out, `${d.name}-${mode}-error.png`)).catch(() => {});
      }
    }
  } finally {
    await app.close();
  }
}

writeFileSync(join(out, "notes.json"), JSON.stringify({ notes, screens }, null, 2));
console.log(JSON.stringify({ notes, screens: screens.map((s) => ({ file: s.file, hash: s.hash, said: s.said, bad: s.bad })) }, null, 2));
process.exit(notes.length ? 1 : 0);
