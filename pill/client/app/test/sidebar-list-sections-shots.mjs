// Pictures and measures of the sidebar's lists in Option A, Quiet Hairline & Rail (waves/active #37062,
// itm_01MA9YZRMMK1MH1064ZDJHKT7W), for the UI Quality Gate's Step 3 audit and the owner's sign-off: Discussions, Home's
// Threads and Outcomes (open and Settled) collapsed (Show N more, "2 unread", "24 left"), part expanded (Show K more
// with Less beside it), fully expanded (Show less, "Showing all M", the head's Less; Outcomes' Show less right above
// Settled, Settled Outcomes' own Show less in its rail), and with every fold open on its rail. Desktop 1440x900 (a
// mouse), an iPad held both ways (1366x1024 and 834x1194, a finger), an iPad with a Magic Keyboard's trackpad
// (1366x1024) and a phone (390x844), each in Ink (dark) and Paper (light), left to right and right to left.
//
// What it holds to, in every state drawn (within 1px; Outcomes' pagination within 0.5px), measured from the column's
// start edge in the words' direction: one start edge E for the project's name, the halves' heads, every row's words
// outside a fold, Show N more's arrow, each fold head's mark and the hairline's start; an open fold's rows' words on its
// head's name, its rail on the mark's middle; Outcomes' Show K more / Show less on Settled's mark, and Settled
// Outcomes' own pager on its rows' words; the gap down to the first fold the same under both halves; Show N more's words
// never bold; the head's Less only while its list is drawn in full; and under a finger or a trackpad, every one of these
// controls 44px tall. What each picture measured is written to notes.json, a contact sheet per view and theme (both
// directions) to sheet-*.png; it exits 1 when a reading is wrong.
//
//   CHROME=… node test/sidebar-list-sections-shots.mjs <folder>

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const made = (out) => out?.result?.output?.row?.id ?? out?.output?.row?.id ?? out?.result?.row?.id ?? out?.row?.id ?? null;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const root = resolve(process.argv[2] ?? "sidebar-list-sections-shots");
mkdirSync(root, { recursive: true });

const VIEWS = [
  { view: "desktop", width: 1440, height: 900, finger: false },
  { view: "ipad-landscape", width: 1366, height: 1024, finger: true },
  { view: "ipad-trackpad", width: 1366, height: 1024, finger: false, trackpad: true },
  { view: "ipad-portrait", width: 834, height: 1194, finger: true },
  { view: "phone", width: 390, height: 844, finger: true },
];

/**
 * Cobalt (the lean seed's first project, with discussions at work) given more: discussions past the first six, two
 * snoozed and three settled; open outcomes past a page and a step (so "N left" shows) and settled ones past a page.
 * Home: threads past the first six, one snoozed and two settled.
 */
function seed(app) {
  const hub = app.hub;
  const cobalt = rows(hub, "project").find((p) => p.name === "Cobalt").id;
  const id = (name, args) => made(cmd(hub, name, args));
  const later = Date.now() + 7 * 86_400_000;
  const talk = (project, title) => id("thread.create", { ...(project ? { project } : {}), title, harness: "claude-code" });
  const discussions = ["Quarterly roadmap review", "Hiring loop for design", "Pricing page copy", "Vendor security review", "Office move logistics", "Onboarding checklist", "Support macros cleanup", "Analytics event audit"].map((t) => talk(cobalt, t));
  for (const t of discussions.slice(0, 2)) cmd(hub, "thread.snooze", { thread: t, until: later });
  for (const t of discussions.slice(2, 5)) cmd(hub, "thread.archive", { thread: t });
  const home = ["Plan the offsite", "Book flights to Tallinn", "Renew the domain", "Tax documents", "Gym schedule", "Read the RFC draft", "Call the accountant", "Garden supplies", "Birthday gift ideas", "Car service"].map((t) => talk(null, t));
  cmd(hub, "thread.snooze", { thread: home[0], until: later });
  for (const t of home.slice(1, 3)) cmd(hub, "thread.archive", { thread: t });
  const open = rows(hub, "outcome").filter((o) => o.project === cobalt && !o.parent && o.state === "open").length;
  for (let i = open + 1; i <= 34; i++) id("outcome.create", { project: cobalt, title: `Outcome ${i}: ship a piece of the plan` });
  // Settled past a page and a step (30 with the seed's): Settled Outcomes' own Show K more, then mid-page with Less.
  const settledNow = rows(hub, "outcome").filter((o) => o.project === cobalt && !o.parent && o.state === "done").length;
  for (let i = 1; i <= 30 - settledNow; i++) cmd(hub, "outcome.close", { outcome: id("outcome.create", { project: cobalt, title: `Settled outcome ${i}` }) });
  return { cobalt };
}

/** Everything the invariants read, from the column as drawn. Positions in CSS px, rounded to the half. */
const MEASURE = `(() => {
  const r2 = (n) => Math.round(n * 2) / 2;
  const col = document.querySelector('.app.r27 > .col');
  if (!col) return null;
  const cb = col.getBoundingClientRect();
  const seen = (el) => !!el && el.checkVisibility() && el.getBoundingClientRect().height > 0;
  const text = (el) => {
    if (!el) return null;
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.textContent.trim() && !(n.parentElement && n.parentElement.closest('.sr')) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT) });
    const n = w.nextNode();
    if (!n) return null;
    const rg = document.createRange();
    rg.selectNodeContents(n);
    const b = rg.getBoundingClientRect();
    return b.width ? b : null;
  };
  // From the column's start edge, and to its end edge, in the words' direction (right to left: from the right).
  const rtl = getComputedStyle(col).direction === 'rtl';
  const x = (b) => (b ? r2(rtl ? cb.right - b.right : b.left - cb.left) : null);
  const xr = (b) => (b ? r2(rtl ? b.left - cb.left : cb.right - b.right) : null);
  const box = (el) => el.getBoundingClientRect();
  const start = [];
  const put = (what, b) => b && start.push({ what, x: x(b) });
  put('project', text(col.querySelector(':scope > .pj .pjn')));
  for (const h of col.querySelectorAll(':scope > section:not(.tfl) > .cl-h .hf > .one')) if (seen(h)) put('head ' + h.textContent.trim(), text(h));
  for (const o of [...col.querySelectorAll(':scope > ul > li > .row > .one')].filter(seen).slice(0, 3)) put('nav ' + o.textContent.trim(), text(o));
  for (const o of [...col.querySelectorAll('section:not(.tfl) li.trw > .row > .one, ol.ord > li.og > .row > .one')].filter((o) => seen(o) && !o.closest('.tfl-body')).slice(0, 4)) put('row ' + o.textContent.trim().slice(0, 18), text(o));
  for (const i of col.querySelectorAll('.sb-more-ic')) if (seen(i) && !i.closest('.tfl-body')) put('more ' + i.closest('.row').querySelector('.one').textContent.trim(), box(i));
  for (const i of col.querySelectorAll('.tfl > .cl > .fh > .fh-ic')) if (seen(i)) put('fold ' + i.closest('.fh').querySelector('.fh-lbl').textContent, box(i));
  const hairlines = [];
  for (const f of col.querySelectorAll('.tfl')) {
    if (!seen(f)) continue;
    const s = getComputedStyle(f, '::before');
    if (s.content === 'none' || s.content === 'normal') continue;
    const fb = box(f);
    const l = fb.left + parseFloat(s.left), w = parseFloat(s.width);
    const hb = { left: l, right: l + w };
    hairlines.push({ fold: f.querySelector('.fh-lbl')?.textContent, x: x(hb), end: xr(hb), h: parseFloat(s.height) });
    start.push({ what: 'hairline ' + f.querySelector('.fh-lbl')?.textContent, x: x(hb) });
  }
  // Each open fold: its rows' words against its name, its rail against its mark's middle.
  const folds = [];
  for (const f of col.querySelectorAll('.tfl')) {
    const head = f.querySelector('.fh');
    if (!seen(f) || !head) continue;
    const lbl = text(head.querySelector('.fh-lbl')), ic = box(head.querySelector('.fh-ic'));
    const body = f.querySelector('.tfl-body');
    const one = body ? [...body.querySelectorAll('li > .row:not(.sb-more) > .one')].filter(seen).map((o) => x(text(o))).filter((v) => v !== null) : [];
    const railX = body ? r2(x(box(body)) + parseFloat(getComputedStyle(body).borderInlineStartWidth) / 2) : null;
    folds.push({ name: head.querySelector('.fh-lbl').textContent, half: f.closest('section[aria-label="Outcomes"]') ? 'outcomes' : 'list', open: head.getAttribute('aria-expanded') === 'true', h: r2(box(head).height), label: x(lbl), mark: x(ic), markMid: r2(x(ic) + ic.width / 2), chev: xr(box(head.querySelector('.chv'))), end: r2(xr(box(head)) + parseFloat(getComputedStyle(head).paddingInlineEnd)), rows: one, rail: railX });
  }
  const mores = [...col.querySelectorAll('.row.sb-more')].filter(seen).map((b) => {
    const one = b.querySelector('.one'), t = [...b.querySelectorAll('.sb-unread, .sb-meta')].find(seen) ?? null;
    return { in: b.closest('.tfl-body') ? (b.closest('section[aria-label="Outcomes"]') ? 'settled-outcomes' : 'fold') : b.closest('ol.ord') ? 'outcomes' : 'list', toggle: b.dataset.moreToggle ?? null, words: one.textContent.trim(), token: t ? t.textContent.trim() : null, weight: getComputedStyle(one).fontWeight, cut: one.scrollWidth > one.clientWidth, meta: !!(t && t.matches('.sb-meta')), h: r2(box(b).height), icon: x(box(b.querySelector('.sb-more-ic'))), text: x(text(one)), tokenEnd: t ? xr(box(t)) : null };
  });
  const less = [...document.querySelectorAll('.app.r27 > .col .hh-less, .app.r27 > .col .og-less')].filter(seen).map((b) => ({ where: b.classList.contains('hh-less') ? b.closest('.cl-h').dataset.half : b.closest('.tfl-body') ? 'settled-pager' : 'outcomes-pager', h: r2(box(b).height), w: r2(box(b).width), textEnd: xr(text(b.querySelector('span'))) }));
  // Nothing in the column runs past its width (a narrow column ellipsizes Show N more's words, never overflows).
  const overflow = [col, ...col.querySelectorAll('.row.sb-more')].filter(seen).map((e) => ({ what: e === col ? 'col' : e.querySelector('.one').textContent.trim(), over: e.scrollWidth - e.clientWidth, past: e === col ? 0 : Math.max(0, ...[...e.children].filter((c) => seen(c) && !c.matches('.sr')).map((c) => box(c).right - box(e).right)) })).filter((o) => o.over > 1 || o.past > 1);
  // The gap from a half's last row down to its first fold's head: the same under both halves.
  const gaps = [];
  const outcomes = col.querySelector(':scope > section[aria-label="Outcomes"]');
  const oFold = outcomes && outcomes.querySelector(':scope > .tfl');
  const oRows = outcomes ? [...outcomes.querySelectorAll(':scope > ol.ord > li')].filter(seen) : [];
  if (oFold && seen(oFold) && oRows.length) gaps.push({ half: 'outcomes', gap: r2(box(oFold.querySelector('.fh')).top - box(oRows[oRows.length - 1]).bottom) });
  const list = col.querySelector(':scope > section:not(.tfl)[aria-label="Discussions"], :scope > section:not(.tfl)[aria-label="Threads"]');
  const lRows = list ? [...list.querySelectorAll('li')].filter(seen) : [];
  const first = list && list.nextElementSibling && list.nextElementSibling.matches('.tfl') ? list.nextElementSibling : null;
  if (first && lRows.length) gaps.push({ half: list.getAttribute('aria-label').toLowerCase(), gap: r2(box(first.querySelector('.fh')).top - box(lRows[lRows.length - 1]).bottom) });
  const times = [...col.querySelectorAll('section:not(.tfl) li.trw > .tr-at')].filter(seen).slice(0, 2).map((t) => xr(box(t)));
  // What stands between Outcomes' pager and its Settled fold (the "Other" row, when the project has tasks in no outcome).
  const pg = col.querySelector('ol.ord > li.og-pg');
  const between = pg ? [...pg.parentElement.children].slice([...pg.parentElement.children].indexOf(pg) + 1).filter(seen).map((li) => li.className) : [];
  // Outcomes' head and its priority info beside it: never over each other (itm_01MAA1F9VQPZRT8VJG8E7BXCSC).
  const hf = col.querySelector('.cl-h[data-half=outcomes] .hf'), pri = col.querySelector('.cl-h[data-half=outcomes] .cl-hl > .pri-i');
  const info = hf && pri && seen(hf) && seen(pri) ? (() => { const a = box(hf), b = box(pri); return { w: r2(b.width), h: r2(b.height), overlap: r2(Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * (Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top) ? 1 : 0)) }; })() : null;
  // The column's own insets by the words' direction, for the two directions to be held to each other.
  const ccs = getComputedStyle(col);
  const pad = { start: parseFloat(ccs.paddingInlineStart), end: parseFloat(ccs.paddingInlineEnd) };
  return { rtl, colW: r2(cb.width), pad, start, hairlines, folds, mores, less, gaps, times, between, info, overflow };
})()`;

/** Whether a measure holds to the contract; each fault one line. */
function faults(m, v, state) {
  const out = [];
  if (!m) return ["no column"];
  // Right to left as left to right: a row's own room, an Outcome's rank room and the project's name are by the words'
  // direction (#37062 residuals), so every start-edge item is held to E in both.
  const held = m.start;
  const xs = held.map((s) => s.x);
  if (xs.length && Math.max(...xs) - Math.min(...xs) > 1) out.push(`start edge spread ${Math.max(...xs) - Math.min(...xs)}px: ${J(held)}`);
  // A fold's name stands on its rows' words: 28 past its mark, whose rows keep 16px inside their boxes; 20 on the phone (8).
  const past = v.view === "phone" ? 20 : 28;
  for (const f of m.folds) {
    if (Math.abs(f.label - f.mark - past) > 1) out.push(`${f.name}: name ${f.label - f.mark}px past its mark (want ${past})`);
    if (!f.open) continue;
    for (const r of f.rows) if (Math.abs(r - f.label) > 1) out.push(`${f.name}: a row's words at ${r}, its name at ${f.label}`);
    if (f.rail !== null && Math.abs(f.rail - f.markMid) > 1) out.push(`${f.name}: rail at ${f.rail}, its mark's middle at ${f.markMid}`);
  }
  // Outcomes' pager (Show K more mid-page, Show less all drawn) on Settled's mark, its words 20 past it, within half a pixel;
  // Settled Outcomes' own pager, inside its rail, on its rows' words (Settled's name).
  const settled = m.folds.find((f) => f.name === "Settled" && f.half === "outcomes");
  if (settled) {
    for (const p of m.mores.filter((x) => x.in === "outcomes")) {
      if (Math.abs(p.icon - settled.mark) > 0.5) out.push(`Outcomes' "${p.words}" arrow at ${p.icon}, Settled's mark at ${settled.mark}`);
      if (Math.abs(p.text - settled.mark - 20) > 0.5) out.push(`Outcomes' "${p.words}" words at ${p.text}, Settled's mark at ${settled.mark} (want 20 past)`);
    }
    for (const p of m.mores.filter((x) => x.in === "settled-outcomes")) {
      if (Math.abs(p.icon - settled.label) > 0.5) out.push(`Settled Outcomes' "${p.words}" arrow at ${p.icon}, its rows' words at ${settled.label}`);
    }
  }
  if (/outcomes-partial/.test(state) && !m.less.some((l) => l.where === "outcomes-pager")) out.push("no Less beside Show K more mid-page");
  if (state === "expanded") {
    if (!m.mores.some((x) => x.in === "outcomes" && x.toggle === "collapse" && /^Showing all \d+$/.test(x.token ?? ""))) out.push("no Show less / Showing all M under Outcomes");
    if (!m.mores.some((x) => x.in === "settled-outcomes" && x.toggle === "collapse" && /^Showing all \d+$/.test(x.token ?? ""))) out.push("no Show less / Showing all M under Settled Outcomes");
  }
  for (const x of m.mores) {
    if (Number(x.weight) > 500) out.push(`"${x.words}" drawn at weight ${x.weight}`);
    if (x.toggle === "expand" && !/^Show \d+ more$/.test(x.words)) out.push(`expand row says "${x.words}"`);
    if (x.toggle === "collapse" && x.words !== "Show less") out.push(`collapse row says "${x.words}"`);
    // Beside a quiet token ("Showing all M", "24 left") the words are never the ones cut: the token gives way first.
    if (x.cut && (x.toggle === "collapse" || x.meta)) out.push(`"${x.words}" cut beside "${x.token}"`);
  }
  if (m.gaps.length === 2 && Math.abs(m.gaps[0].gap - m.gaps[1].gap) > 1) out.push(`first-fold gaps differ: ${J(m.gaps)}`);
  // One end edge: every more row's token and a pager's Less end where the fold heads' contents do (the head's box less
  // its end padding: its chevron's box turns as the fold opens, so it is no ruler).
  const end = m.folds.length ? m.folds[0].end : null;
  if (end !== null) {
    for (const x of m.mores) if (x.tokenEnd !== null && Math.abs(x.tokenEnd - end) > 1) out.push(`"${x.words}" token "${x.token}" ends ${x.tokenEnd} from the end, the chevrons ${end}`);
    for (const l of m.less) if (l.where !== "outcomes" && l.where !== "discussions" && l.textEnd !== null && Math.abs(l.textEnd - end) > 1) out.push(`${l.where} Less ends ${l.textEnd} from the end, the chevrons ${end}`);
  }
  for (const o of m.overflow ?? []) out.push(`"${o.what}" overflows by ${o.over}px (a child ${o.past}px past it)`);
  const heads = m.less.filter((l) => l.where !== "outcomes-pager");
  if (/collapsed|open-folds/.test(state) && heads.length) out.push(`a head's Less while collapsed: ${J(heads)}`);
  if (/expanded/.test(state) && !heads.length) out.push("no head's Less while expanded");
  if (m.info && m.info.overlap > 0) out.push(`Outcomes' head and its priority info overlap ${m.info.overlap}px`);
  if (v.view === "phone" && m.info && (m.info.w < 44 || m.info.h < 44)) out.push(`priority info ${m.info.w}x${m.info.h} on the phone`);
  if (v.finger || v.trackpad) {
    for (const x of m.mores) if (x.h < 44) out.push(`"${x.words}" ${x.h}px tall under a finger`);
    for (const f of m.folds) if (f.h < 44) out.push(`${f.name}'s head ${f.h}px tall under a finger`);
    for (const l of m.less) if (l.h < 44) out.push(`${l.where} Less ${l.h}px tall under a finger`);
  }
  return out;
}

/** An iPad held either way and a phone: touch, no hover, a coarse pointer; the desktop: a mouse. */
let loads = 0;
async function at(app, v, mode, dir = "ltr") {
  await app.send("Emulation.setTouchEmulationEnabled", v.finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  const media = (hover, pointer) => ["hover", "any-hover"].map((name) => ({ name, value: hover })).concat(["pointer", "any-pointer"].map((name) => ({ name, value: pointer })));
  // An iPad with a Magic Keyboard takes its pointers from Blink's settings at launch (TRACKPAD), not from emulation.
  if (!v.trackpad) await app.send("Emulation.setEmulatedMedia", { features: v.finger ? media("none", "coarse") : media("hover", "fine") });
  await app.send("Emulation.setDeviceMetricsOverride", { width: v.width, height: v.height, deviceScaleFactor: 2, mobile: v.width <= 600 });
  // A fresh load every time (never the same address, which Chrome may keep as it is): every list folded as at rest.
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}&load=${++loads}#/` });
  await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  if (dir === "rtl") await app.run(`(document.documentElement.dir = 'rtl', true)`);
}
/** An iPad with a Magic Keyboard's trackpad: a finger first (hover 1, coarse 2), a pointer that hovers besides (2, 2|4). */
const TRACKPAD = "--blink-settings=primaryHoverType=1,availableHoverTypes=2,primaryPointerType=2,availablePointerTypes=6";

/** The list of a place (a project, or Home with `null`), on a phone in its drawer; the column scrolled to its top. */
async function list(app, project, phone) {
  await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "none" } })`);
  if (phone) {
    const BACK = `document.querySelector('.main .pgh button[aria-label="Back"], .main .u-bar button[aria-label="Back"]')`;
    await app.until(`!!document.querySelector('.app.side .col li.trw') || !!${BACK}`, 20_000);
    await app.run(`(document.querySelector('.app.side') || ${BACK}?.click(), true)`);
  }
  await app.until(`document.querySelectorAll('.app.r27 > .col section:not(.tfl) li.trw').length >= 3`, 20_000);
  await wait(600);
}
/** Scrolls only the column so `sel` stands `pad` px under its top (or the column's top, with no `sel`). */
const scrollTo = (app, sel, pad = 8) =>
  app.run(`(() => { const c = document.querySelector('.app.r27 > .col'); const el = ${sel ? `document.querySelector(${J(sel)})` : "null"}; if (!el) { c.scrollTop = 0; return !${J(!!sel)}; } c.scrollTop += el.getBoundingClientRect().top - c.getBoundingClientRect().top - ${pad}; return true; })()`);
const click = (app, sel) => app.run(`(() => { const b = document.querySelector(${J(sel)}); b?.click(); return !!b; })()`);
const openFolds = (app) => app.run(`(() => { for (const b of document.querySelectorAll('.app.r27 > .col .tfl > .cl > .fh[aria-expanded=false]')) b.click(); return true; })()`);
const O_MORE = ".app.r27 > .col ol.ord > li.og-pg > .row[data-more-toggle=expand]";
const O_LESS = ".app.r27 > .col ol.ord > li.og-pg > .row[data-more-toggle=collapse]";
const D_MORE = ".app.r27 > .col > section:not(.tfl) [data-more-toggle=expand]";
const D_LESS = ".app.r27 > .col > section:not(.tfl) .row[data-more-toggle=collapse]";

const tagOf = (v) => `${v.width}x${v.height}${v.trackpad ? "-coarse-trackpad" : v.finger ? "-coarse" : "-fine"}`;
const S_MORE = ".app.r27 > .col section[aria-label='Outcomes'] .tfl-body li.og-pg > .row[data-more-toggle=expand]";
const S_LESS = ".app.r27 > .col section[aria-label='Outcomes'] .tfl-body li.og-pg > .row[data-more-toggle=collapse]";
const taken = [];
const wrong = [];
const notes = [];
const sheets = [];

async function shot(app, name) {
  await app.run(`document.fonts.ready.then(() => new Promise((r) => setTimeout(r, 350))).then(() => true)`);
  const { data } = await app.send("Page.captureScreenshot", { format: "png" });
  const file = join(root, `${name}.png`);
  writeFileSync(file, Buffer.from(data, "base64"));
  taken.push(file);
  return file;
}

for (const v of VIEWS) {
  const app = await openApp(v.trackpad ? { width: v.width, height: v.height, chrome: [TRACKPAD] } : { width: v.width, height: v.height, hover: !v.finger });
  const phone = v.view === "phone";
  try {
    if (v.trackpad && !(await app.run(`matchMedia('(pointer: coarse) and (any-hover: hover)').matches`))) wrong.push(`${v.view}: not an iPad with a trackpad`);
    const s = seed(app);
    for (const mode of ["ink", "paper"]) {
      const theme = mode === "ink" ? "dark" : "light";
      const pics = [];
      for (const dir of ["ltr", "rtl"]) {
      const tag = (what) => `${v.view}-${tagOf(v)}-${theme}-${dir}-${what}`;
      const step = async (state, fn) => {
        try {
          const shots = await fn();
          const m = await app.run(MEASURE);
          const f = faults(m, v, state);
          notes.push({ shot: tag(state), faults: f, reading: m });
          for (const x of f) wrong.push(`${tag(state)}: ${x}`);
          console.log(`${f.length ? "FAIL" : "ok"} ${tag(state)}${f.length ? `: ${f.join("; ")}` : ""}`);
          for (const [what, sel, pad] of shots) {
            await scrollTo(app, sel, pad);
            pics.push({ label: `${dir.toUpperCase()} · ${state} · ${what}`, file: await shot(app, tag(`${state}-${what}`)) });
          }
        } catch (e) {
          wrong.push(`${tag(state)}: ${String(e.stack ?? e).slice(0, 400)}`);
          console.log(`missed ${tag(state)}: ${String(e.message ?? e).slice(0, 300)}`);
        }
      };
      await at(app, v, mode, dir);
      await list(app, s.cobalt, phone);
      // 1. Collapsed: Show N more with its unread count, Outcomes' Show 20 more and how many are left, folds shut.
      await step("collapsed", async () => [
        ["top", null],
        ["discussions", ".app.r27 > .col > section:not(.tfl)[aria-label=Discussions]", 8],
      ]);
      // 1b. The column at its narrowest (MIN_COL_W, 180; a phone's is the screen's): Show N more and its count ellipsize
      // inside it, nothing past its edge.
      if (!phone) {
        await step("collapsed-narrow", async () => {
          await app.run(`(document.querySelector('.app.r27').style.setProperty('--col-w', '180px'), true)`);
          await wait(300);
          return [["discussions", ".app.r27 > .col > section:not(.tfl)[aria-label=Discussions] li:has(> .sb-more)", 220]];
        });
        await app.run(`(document.querySelector('.app.r27').style.removeProperty('--col-w'), true)`);
        await wait(300);
      }
      // 2. Every fold open on its rail: Working, Snoozed and Settled under Discussions, Settled under Outcomes.
      await step("open-folds", async () => {
        await openFolds(app);
        await app.until(`[...document.querySelectorAll('.app.r27 > .col .tfl-body li > .row')].length >= 3`, 15_000);
        return [
          ["outcomes", ".app.r27 > .col ol.ord > li.og-pg", 220],
          ["discussions", ".app.r27 > .col > section:not(.tfl)[aria-label=Discussions] li:has(> .sb-more)", 200],
        ];
      });
      // 3. Outcomes a step further: Show K more with the compact Less beside it, and Less in the half's head.
      await step("outcomes-partial-expanded", async () => {
        await click(app, O_MORE);
        await click(app, S_MORE);
        await app.until(`!!document.querySelector('.app.r27 > .col ol.ord > li.og-pg > .og-less') && !!document.querySelector('.app.r27 > .col .tfl-body li.og-pg > .og-less')`, 10_000);
        return [["pager", ".app.r27 > .col ol.ord > li.og-pg", 260], ["settled-pager", ".app.r27 > .col .tfl-body li.og-pg", 300], ["head", null]];
      });
      // 4. All drawn: Show less and Showing all M at both lists' ends and under Settled Outcomes, Less in both heads.
      await step("expanded", async () => {
        for (let i = 0; i < 6 && (await app.run(`!!document.querySelector(${J(O_MORE)})`)); i++) await click(app, O_MORE);
        for (let i = 0; i < 6 && (await app.run(`!!document.querySelector(${J(S_MORE)})`)); i++) await click(app, S_MORE);
        await click(app, D_MORE);
        await app.until(`!!document.querySelector(${J(O_LESS)}) && !!document.querySelector(${J(D_LESS)}) && !!document.querySelector(${J(S_LESS)})`, 10_000);
        return [
          ["top", null],
          ["outcomes-end", ".app.r27 > .col ol.ord > li.og-pg", 260],
          ["settled-outcomes-end", S_LESS, 360],
          ["discussions-head", ".app.r27 > .col > section:not(.tfl)[aria-label=Discussions]", 8],
          ["discussions-end", D_LESS, 240],
        ];
      });
      // 4b. All drawn in a column of 192, 198 and 204px (the band just over the 160px cut where "Showing all M" still
      // shows): Show less keeps every letter, the token gives way.
      if (!phone) {
        for (const w of [192, 198, 204]) {
          await step(`expanded-narrow-${w}`, async () => {
            await app.run(`(document.querySelector('.app.r27').style.setProperty('--col-w', '${w}px'), true)`);
            await wait(300);
            return w === 198 ? [["discussions-end", D_LESS, 240], ["outcomes-end", ".app.r27 > .col ol.ord > li.og-pg", 260]] : [];
          });
        }
        await app.run(`(document.querySelector('.app.r27').style.removeProperty('--col-w'), true)`);
        await wait(300);
      }
      // 5. Home's Threads: collapsed, then all drawn with Settled open.
      await at(app, v, mode, dir);
      await list(app, null, phone);
      await step("home-collapsed", async () => [["top", null]]);
      await step("home-expanded", async () => {
        await click(app, D_MORE);
        await openFolds(app);
        await app.until(`!!document.querySelector(${J(D_LESS)})`, 10_000);
        return [["head", null], ["end", D_LESS, 200]];
      });
      }
      sheets.push({ name: `sheet-${v.view}-${theme}`, v, pics });
    }
  } catch (e) {
    wrong.push(`${v.view}: ${String(e.stack ?? e).slice(0, 400)}`);
    console.log(`missed ${v.view}: ${String(e.message ?? e).slice(0, 300)}`);
  } finally {
    await app.close();
  }
}

// A contact sheet per view and theme: each picture under its state's name, for the audit and the owner at a glance.
if (sheets.some((s) => s.pics.length)) {
  const app = await openApp({ width: 1600, height: 1000, bare: true });
  try {
    for (const s of sheets) {
      if (!s.pics.length) continue;
      const per = s.v.width <= 600 ? 5 : s.v.width < 1000 ? 4 : 3;
      const w = Math.round(1560 / per) - 16;
      const html = `<!doctype html><body style="margin:0;padding:20px;background:#888;font:600 15px system-ui;color:#111"><h1 style="margin:0 0 12px;font-size:20px">${s.name} · ${s.v.width}×${s.v.height}${s.v.finger ? " coarse" : " fine"}</h1><div style="display:grid;grid-template-columns:repeat(${per},${w}px);gap:16px">${s.pics.map((p) => `<figure style="margin:0"><figcaption style="margin:0 0 6px">${p.label}</figcaption><img style="display:block;width:100%" src="data:image/png;base64,${readFileSync(p.file).toString("base64")}"></figure>`).join("")}</div></body>`;
      await app.send("Emulation.setDeviceMetricsOverride", { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
      await app.send("Page.navigate", { url: "about:blank" });
      await wait(300);
      const { frameTree } = await app.send("Page.getFrameTree", {});
      await app.send("Page.setDocumentContent", { frameId: frameTree.frame.id, html });
      await app.run(`Promise.all([...document.images].map((i) => i.decode())).then(() => true)`);
      const h = await app.run(`Math.ceil(document.documentElement.scrollHeight)`);
      const { data } = await app.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, width: 1600, height: h, scale: 1 } });
      writeFileSync(join(root, `${s.name}.png`), Buffer.from(data, "base64"));
    }
  } catch (e) {
    notes.push({ sheet: String(e.message ?? e).slice(0, 300) });
  } finally {
    await app.close();
  }
}

// The geometry table, one line a view and theme from its collapsed and open-folds readings.
const table = notes
  .filter((n) => /-(collapsed|open-folds|outcomes-partial-expanded|expanded)$/.test(n.shot) && n.reading)
  .map((n) => {
    const r = n.reading;
    const xs = r.start.map((s) => s.x);
    const settled = r.folds.find((f) => f.name === "Settled" && f.half === "outcomes") ?? r.folds.find((f) => f.name === "Settled");
    const oPager = r.mores.find((x) => x.in === "outcomes");
    const sPager = r.mores.find((x) => x.in === "settled-outcomes");
    return { shot: n.shot, colW: r.colW, padS: r.pad?.start ?? null, padE: r.pad?.end ?? null, E: xs.length ? Math.min(...xs) : null, spread: xs.length ? Math.max(...xs) - Math.min(...xs) : null, settledMark: settled?.mark ?? null, oPagerIcon: oPager?.icon ?? null, foldName: settled?.label ?? null, foldRows: settled?.rows?.[0] ?? null, sPagerIcon: sPager?.icon ?? null, rail: settled?.rail ?? null, between: r.between.join(" "), gaps: r.gaps.map((g) => `${g.half} ${g.gap}`).join(", "), hairline: r.hairlines.map((h) => `${h.x}..${h.end}`).join(" "), faults: n.faults.length };
  });
// Right to left as left to right (itm_01MABWK50YHF71B67JRMC12ECK): the column's start and end insets, E and the end
// edge stand as far in from the column's start and end, in every view, theme and state.
const Eof = (r) => (r.start.length ? Math.min(...r.start.map((s) => s.x)) : null);
for (const n of notes) {
  if (!n.reading || !n.shot?.includes("-rtl-")) continue;
  const l = notes.find((o) => o.reading && o.shot === n.shot.replace("-rtl-", "-ltr-"));
  if (!l) continue;
  const [a, b] = [l.reading, n.reading];
  for (const [what, x, y] of [["E", Eof(a), Eof(b)], ["start inset", a.pad?.start, b.pad?.start], ["end inset", a.pad?.end, b.pad?.end], ["end edge", a.folds[0]?.end ?? null, b.folds[0]?.end ?? null]])
    if (x != null && y != null && Math.abs(x - y) > 1) wrong.push(`${n.shot}: ${what} ${y} right to left, ${x} left to right`);
}
writeFileSync(join(root, "notes.json"), J({ taken: taken.length, wrong, table, notes }, null, 2));
console.table(table);
console.log(`shots: ${taken.length} taken, ${wrong.length} wrong`);
process.exit(taken.length && !wrong.length ? 0 : 1);
