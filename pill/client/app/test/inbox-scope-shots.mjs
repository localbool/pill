// The Inbox's scope picker in the real app (waves/active #51172; UI Quality Gate L2/L3): pictures for looking at by
// eye, and what they show checked. A seeded hub (demo/run.mjs) with projects that wait on the member in different
// measure: Atlas Launch (3 asks), a long-named project (2), Beacon (1), Nap Room (its only ask's thread snoozed: no
// count, listed with the others), Quiet Corner (none).
//
//   Desktop 1440x900 (a mouse), tablet 834x1194 (a finger), phone 390x844 (a finger), Ink (dark) and Paper (light):
//     1  the Inbox at All: the title, the scope's pill beside it, on one line; at its end Quick review, on the phone
//        History's clock alone (its Quick review is on the tabs' line under the bar)
//     2  the picker open (a popover; the phone's sheet): All, With asks (most first, counts), Other projects
//     3  Atlas Launch picked: the Inbox narrowed to it, the pill named for it; then All again
//     4  the picker open there: Atlas Launch ticked, its count in the others' column
//     5  a search that leaves All out: the first group right under the field, no rule over it
//     5b a search that finds nothing: "No match" on the marks' own edge
//     15 Home picked (`#/inbox/home`): the pill its house and Home, only what belongs to no project listed; on the phone
//        15b its Notices too
//     16 the picker open there: Home ticked under All, its count in the others' column
//     17 "ho" typed: Home alone
//     18 an ask of Home's open from there (`#/inbox/home/<ask>`): beside the list on the desktop
//     19 Home's History (`#/inbox/home/history`), named for it
//   Phone 375x667 too:
//     6  the long-named project's Inbox: Inbox (a root: no Back), the pill cut, History's clock, on one line, the sync's words too
//   Desktop and tablet, the sidebar put away and a cloud session live:
//     7  Inbox and its pill together at the start, the session's pill and Quick review together at the end
//   Phone as the installed web app (standalone, a notch's 59px over it and a home indicator's 34 under it):
//     7  the sheet open: the bar under the notch, the list to the sheet's foot, its last row clear of the indicator
//   Desktop 640x900, the sidebar open and the sync at work (All, then the long-named project):
//     8  nothing past the pane, Quick review whole
//   Every device, right to left: the pill's insets mirrored
//   Phone, picked with a finger: no ring and no other tone on the new Inbox's pill
//   Every device, the focus as the list opens (every element it was on is kept):
//     14 a finger's tap: on the list's frame, never on the search (no keyboard slides up), no ring; the arrows, Enter and
//        Escape work there; a tap on the search takes it. A mouse's click and Cmd+J (14b on a touch screen): on the search
//   Last, with enough projects that a search still overflows the list (desktop and phone):
//     11 words typed with the list at its foot: the first row lit and back in sight, its group's name over it
//   Last of all, every device in both modes:
//     20 Home with nothing in it: "Nothing here"
//   Every head: History there (a finger's 44px on a tablet and a phone), and on the desktop and the tablet one push to
//   the end: what follows the title block (the session's pill, the sync's words, History, Quick review) stands together
//   at the end, whichever of them are there (each of the 12 combinations checked in place, at 1440 and at 640).
//   Phone 375x667, an empty project's Inbox: the bar as it is with asks waiting.
//   Phone 375x667 with the sync at work, and a desktop pane just over 460 (834 wide): the scope's name still to be read,
//   the sync's words never cut.
//
// CHROME=… node test/inbox-scope-shots.mjs <folder>
//   SHOT_JPEG=1 also keeps a small JPEG of each (SHOT_JPEG_Q its quality, 60). SHOT_DEVICES (phone,tablet,desktop) and
//   SHOT_MODES (dark,light) take a part of the set. Exits 1 when a check fails; what each picture measured, and every
//   check, is kept in `notes.json`.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { HUB, cmd, rows } from "./deliverables-seed.mjs";
import { signInSeeded } from "./integrations-signed-in.mjs";

const J = JSON.stringify;
// The demo's hub is told to offer Inbox History by name (`features.ts`), so it is there at whatever stage it is.
process.env.PILL_DEMO_HUB_ENV = J({ PILL_HUB_FEATURES: "inbox_history" });
const out = resolve(process.argv[2] ?? "shots/inbox-scope");
mkdirSync(out, { recursive: true });
const JPEG = process.env.SHOT_JPEG === "1";
const JPEG_Q = Number(process.env.SHOT_JPEG_Q ?? 60);
const only = (v) => (v ? new Set(v.split(",").map((x) => x.trim()).filter(Boolean)) : null);
const ONLY_DEVICES = only(process.env.SHOT_DEVICES);
const ONLY_MODES = only(process.env.SHOT_MODES);
const notes = [];
const checks = [];
const measured = {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const made = (o) => o?.result?.output?.row?.id ?? o?.output?.row?.id ?? o?.result?.row?.id ?? o?.row?.id ?? null;
const check = (name, ok, detail) => {
  checks.push({ name, ok: !!ok, ...(ok ? {} : { detail }) });
  if (!ok) console.error(`FAIL ${name}: ${J(detail)}`);
};

const LONG = "Quarterly Infrastructure Migration and Vendor Consolidation";
// `hover`: the desktop's mouse hovers (its controls are a mouse's 32px); the tablet and the phone turn on a finger.
const app = await openApp({ width: 1440, height: 900, hover: true });
// The live sessions' stand-in (`__pill.sessions`, App.tsx) is there for a test harness alone.
await app.send("Page.addScriptToEvaluateOnNewDocument", { source: "globalThis.__PILL_TEST__ = true;" });
const tryStep = async (what, fn) => {
  try {
    return await fn();
  } catch (e) {
    notes.push(`${what}: ${String(e.message ?? e).slice(0, 300)}`);
    check(what, false, String(e.message ?? e).slice(0, 300));
    return null;
  }
};

/** Projects that wait on the member in different measure, one whose only ask is snoozed, and Home: asks, notices, a request. */
async function seed(hub) {
  const project = (name) => made(cmd(hub, "project.create", { name })) ?? rows(hub, "project").find((p) => p.name === name)?.id;
  const thread = (p, title) => made(cmd(hub, "thread.create", { ...(p ? { project: p } : {}), title, harness: "claude-code" })) ?? rows(hub, "thread").find((t) => t.title === title)?.id;
  const context = "The team waits on this before the next step; nothing else is blocked meanwhile.";
  const approve = (t, title) => cmd(hub, "ask.raise", { title, context, parts: [{ kind: "approve", action: title, does: "One change, reversible.", where: "staging", undo: "Revert it." }] }, t);
  const ids = {};
  ids.atlas = project("Atlas Launch");
  const a = thread(ids.atlas, "Launch prep");
  for (const t of ["Restart the staging worker", "Ship the release notes", "Rotate the deploy key"]) approve(a, t);
  ids.long = project(LONG);
  const l = thread(ids.long, "Vendor review");
  for (const t of ["Sign the vendor renewal", "Close the old account"]) approve(l, t);
  ids.beacon = project("Beacon");
  approve(thread(ids.beacon, "Docs"), "Publish the docs");
  ids.nap = project("Nap Room");
  const n = thread(ids.nap, "Later");
  approve(n, "Send the contract back");
  cmd(hub, "thread.snooze", { thread: n, until: Date.now() + 7 * 86_400_000 });
  ids.quiet = project("Quiet Corner");
  thread(ids.quiet, "Nothing to ask");
  const h = thread(null, "Errands");
  for (const t of ["Renew the family car insurance", "Book the dentist for Tuesday"]) approve(h, t);
  cmd(hub, "notice.post", { thread: h, text: "**Dinner** is booked for Friday at 8, table for four.\n\nThe confirmation is in your email.", key: "scope-home-dinner" }, h);
  cmd(hub, "notice.post", { thread: h, text: "Backups finished on all three machines.", key: "scope-home-backups" }, h);
  cmd(hub, "notice.post", { project: ids.atlas, thread: a, text: "The launch checklist is up to date.", key: "scope-atlas-checklist" }, a);
  // A request of Home's, asked by a thread of no project (as inbox-align-shots.mjs asks a project's).
  await tryStep("seed Home's access request", async () => {
    const studio = rows(hub, "node").find((x) => /studio/i.test(String(x.name))) ?? rows(hub, "node")[0];
    cmd(hub, "integration.connect", { integration_id: "github", default_node: studio?.id });
    cmd(hub, "integration.profile_add", { integration_id: "github", name: "Work", account_label: "octo-work", capability_tier: "standard", git: { forge: "github", clone_mode: "ssh", prs_enabled: true } });
    const signed = signInSeeded(HUB, hub);
    if (signed.refused.length) throw new Error(`not signed in: ${signed.refused.join("; ")}`);
    const work = rows(hub, "integration_profile").find((p) => p.integration_id === "github" && p.name === "Work");
    cmd(hub, "integration.set_access", { place: { kind: "home" }, integration_id: "github", all_profiles: false, max_capability_tier: "standard", profiles: [{ profile: work.id, max_capability_tier: "read_only" }] });
    cmd(hub, "thread.send", { thread: thread(null, "Tidy the dotfiles"), text: "show me integrations" });
    for (let i = 0; i < 60 && !rows(hub, "integration_access_request").length; i++) await sleep(500);
    if (!rows(hub, "integration_access_request").length) throw new Error("no access request came");
  });
  return ids;
}

const DEVICES = [
  { name: "desktop", size: { width: 1440, height: 900, deviceScaleFactor: 0, mobile: false }, touch: false },
  { name: "tablet", size: { width: 834, height: 1194, deviceScaleFactor: 0, mobile: false }, touch: true },
  { name: "phone", size: { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }, touch: true },
];

/** What follows the desktop's and the tablet's title block, in order, as drawn: with one push to the end, they stand
    together there, the head's gap apart. The pane's end is inside its scroll bar, where a mouse's takes room. */
const TAIL_FN = `(head) => {
  const vis = (e) => { if (!e) return false; const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
  const kids = [...head.children];
  const who = kids.find((e) => e.matches('.akn-who'));
  const narrow = !!head.closest('.main.akn')?.matches('[data-pw~="le460"]');
  const name = (e) => e.className.toString().split(' ').find((c) => /^(scp|sy-st|mh-hist|rq-go)$/.test(c)) ?? e.className.toString().split(' ')[0];
  const items = kids.slice(kids.indexOf(who) + 1).flatMap((e) => (e.matches('.scp-at') ? [...e.children] : [e])).filter(vis).filter((e) => !(narrow && e.matches('.sy-st, .scp')));
  const b = (e) => e.getBoundingClientRect(), pane = head.closest('.main.akn');
  // The pane's end is where its content ends: a list long enough to scroll has its scrollbar past it.
  return { whoR: Math.round(b(who).right), paneR: Math.round(b(pane).left + pane.clientLeft + pane.clientWidth), items: items.map((e) => ({ k: name(e), l: Math.round(b(e).left), r: Math.round(b(e).right), t: Math.round(b(e).top) })) };
}`;

/** The head on screen: each piece's box, whether any two overlap, whether they stand on one line, the room at the edges. */
const HEAD = `(() => {
  const TAIL = ${TAIL_FN};
  const vis = (e) => { if (!e) return false; const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
  const box = (e) => { const b = e.getBoundingClientRect(); return { l: Math.round(b.left), r: Math.round(b.right), t: Math.round(b.top), b: Math.round(b.bottom) }; };
  const phone = !!document.querySelector('.main.mbi');
  const head = phone ? document.querySelector('.main.mbi .mbi-page > .u-bar') : document.querySelector('.main.akn > .mh');
  if (!head) return { phone, head: false };
  const parts = phone
    ? [head.querySelector(':scope > .u-bar-back'), head.querySelector('.u-bar-t'), head.querySelector('.isp-pill'), ...head.querySelectorAll('.u-bar-tools > *')]
    : [...head.children].flatMap((e) => (e.matches('.akn-who, .scp-at') ? [...e.children] : [e]));
  const named = parts.filter(vis).map((e) => ({ k: (e.className?.baseVal ?? e.className ?? e.tagName).toString().split(' ')[0] || e.tagName, ...box(e), ...(e.matches('.sy-st') ? box(((r) => (r.selectNodeContents(e), r))(document.createRange())) : {}), ...(e.matches('.u-ib') ? { ink: Math.round(e.querySelector('svg').getBoundingClientRect().right) } : {}) }));
  const overlaps = [];
  for (let i = 0; i < named.length; i++) for (let j = i + 1; j < named.length; j++) {
    const a = named[i], b = named[j];
    if (a.l < b.r - 0.5 && b.l < a.r - 0.5 && a.t < b.b - 0.5 && b.t < a.b - 0.5) overlaps.push([a.k, b.k]);
  }
  // On the narrowest pane the sync's words have a line of their own: the rest is one. The phone's bar is always one.
  const ownLine = !phone && !!document.querySelector('.main.akn')?.matches('[data-pw~="le460"]');
  const mids = named.filter((p) => !(p.k === 'sy-st' && ownLine)).map((p) => (p.t + p.b) / 2);
  const pill = head.querySelector('.isp-pill');
  const pn = pill?.querySelector('.ntp-pn');
  return {
    phone,
    head: true,
    parts: named,
    overlaps,
    oneLine: mids.length ? Math.max(...mids) - Math.min(...mids) <= 4 : false,
    pill: pill ? { text: pn?.textContent ?? '', cut: pn ? pn.scrollWidth > pn.clientWidth + 1 : false, nameW: pn ? [pn.clientWidth, pn.scrollWidth] : null, w: Math.round(pill.getBoundingClientRect().width), h: Math.round(pill.getBoundingClientRect().height), painted: pill.clientHeight, clip: getComputedStyle(pill).backgroundClip, fill: getComputedStyle(pill).backgroundColor, radius: getComputedStyle(pill).borderTopLeftRadius, border: getComputedStyle(pill).borderTopColor === 'rgba(0, 0, 0, 0)' ? '0px' : getComputedStyle(pill).borderTopWidth, shadow: getComputedStyle(pill).boxShadow, ...box(pill) } : null,
    edge: named.length ? { left: Math.min(...named.filter((p) => p.k !== 'u-ib').map((p) => p.l)), right: innerWidth - Math.max(...named.map((p) => p.ink ?? p.r)) } : null,
    w: innerWidth,
    pane: (() => { const m = document.querySelector('.main.akn'); const b = m.getBoundingClientRect(); return { r: Math.round(b.right), sideways: m.scrollWidth - m.clientWidth, pw: m.dataset.pw ?? '' }; })(),
    sync: (() => { const e = head.querySelector('.sy-st:not([hidden])'); return vis(e) ? { ...box(e), cut: e.scrollWidth > e.clientWidth + 1 } : null; })(),
    review: (() => { const r = phone ? document.querySelector('.main.mbi .mbi-tabs > .mbi-rq') : head.querySelector('.rq-go'); return r ? { ...box(r), cut: r.scrollWidth > r.clientWidth + 1 } : null; })(),
    hist: (() => { const e = head.querySelector('.mh-hist, .mbi-hist'); if (!vis(e)) return null; const b = e.getBoundingClientRect(); return { ...box(e), w: Math.round(b.width), h: Math.round(b.height), text: e.textContent.trim(), cut: e.scrollWidth > e.clientWidth + 1 }; })(),
    tail: phone ? null : TAIL(head),
    coarse: matchMedia('(pointer: coarse)').matches,
    overflow: document.scrollingElement.scrollWidth - innerWidth,
    hash: location.hash,
  };
})()`;

/**
 * Every combination of what can follow the title block (the session's pill, the sync's words absent, shown or kept
 * hidden for another slot, Quick review; History is always there), laid out in place: a copy of the live head beside it
 * in the same pane, so the same rules reach it, measured and taken away.
 */
const COMBOS = `(() => {
  const TAIL = ${TAIL_FN};
  const live = document.querySelector('.main.akn > .mh');
  const out = [];
  for (const scp of [false, true]) for (const sy of ['none', 'shown', 'hidden']) for (const rq of [false, true]) {
    const h = live.cloneNode(true);
    h.querySelectorAll(':scope > .scp-at, :scope > .sy-st, :scope > .rq-go').forEach((e) => e.remove());
    const who = h.querySelector(':scope > .akn-who');
    const hist = h.querySelector(':scope > .mh-hist');
    if (scp) { const a = document.createElement('span'); a.className = 'scp-at'; a.innerHTML = '<div class="scp" data-at="head"><button type="button" class="scp-b"><span class="scp-n one">iOS session</span></button></div>'; who.after(a); }
    if (sy !== 'none') { const w = document.createElement('span'); w.className = 'sy-st num'; w.textContent = 'Syncing 34%'; w.hidden = sy === 'hidden'; hist.before(w); }
    if (rq) { const q = document.createElement('button'); q.type = 'button'; q.className = 'btn rq-go'; q.innerHTML = 'Quick review <span class="num rq-cnt">6</span>'; hist.after(q); }
    live.after(h);
    out.push({ scp, sy, rq, ...TAIL(h) });
    h.remove();
  }
  return out;
})()`;

/** The picker's list as drawn: All and Home, then each group with its rows, names and counts; where its box stands. */
const LIST = `(() => {
  const root = document.querySelector('.isp.ntp-pop, .u-sheet .isp');
  if (!root) return null;
  const x = (v) => Math.round(v * 10) / 10;
  // Where a row's parts stand: its mark, its name, its count's capsule and the last figure in it, its tick.
  const ends = (o) => {
    const at = (q) => o.querySelector(q)?.getBoundingClientRect();
    const c = o.querySelector('.isp-cnt');
    let digit = null;
    if (c) { const t = document.createTreeWalker(c, NodeFilter.SHOW_TEXT).nextNode(); const r = document.createRange(); r.selectNodeContents(t); digit = x(r.getBoundingClientRect().right); }
    const lead = o.querySelector('.isp-lead');
    // What is seen behind the mark: the letter's own ground over the tile's, when it has one.
    const own = lead?.querySelector('.ltr') ? getComputedStyle(lead.querySelector('.ltr')).backgroundColor : 'rgba(0, 0, 0, 0)';
    const tile = !lead ? '' : own !== 'rgba(0, 0, 0, 0)' ? 'covered' : getComputedStyle(lead).backgroundColor;
    return { lead: lead ? x(at('.isp-lead').left) : null, nameL: x(at('.ntp-n').left), cntR: c ? x(at('.isp-cnt').right) : null, digit, tickR: at('.ntp-c') ? x(at('.ntp-c').right) : null, tile: !!lead?.querySelector('img') || (tile !== 'transparent' && tile !== 'rgba(0, 0, 0, 0)' && tile !== '' && tile !== 'covered'), cntW: c ? x(c.getBoundingClientRect().width) : null };
  };
  const row = (o) => ({ id: o.dataset.scope, name: o.querySelector('.ntp-n')?.textContent ?? '', cnt: o.querySelector('.isp-cnt') ? Number(o.querySelector('.isp-cnt').textContent) : null, cur: o.classList.contains('cur'), check: !!o.querySelector('.ntp-c'), on: o.classList.contains('on'), h: Math.round(o.getBoundingClientRect().height), ...ends(o) });
  const l = root.querySelector('.ntp-l');
  const top = (id) => l.querySelector(':scope > .ntp-o[data-scope="' + id + '"]');
  const all = top(''), home = top('home');
  const groups = [...l.querySelectorAll(':scope > .ntp-g')].map((g) => ({ label: g.getAttribute('aria-label'), rows: [...g.querySelectorAll('.ntp-o')].map(row) }));
  const box = (root.closest('.u-sheet') ?? root).getBoundingClientRect();
  const cnts = [...root.querySelectorAll('.isp-cnt')].map((c) => ({ radius: getComputedStyle(c).borderTopLeftRadius, h: Math.round(c.getBoundingClientRect().height) }));
  const lb = l.getBoundingClientRect();
  const hidden = [...root.querySelectorAll('.isp-cnt')].filter((c) => { const b = c.getBoundingClientRect(); return b.width === 0 || b.left < lb.left - 0.5 || b.right > lb.right + 0.5; }).length;
  const lbl = l.querySelector('.ntp-lbl');
  const pop = getComputedStyle(root.closest('.u-sheet') ?? root);
  const field = getComputedStyle(root.querySelector('.ntp-s'));
  return { frame: { border: pop.borderTopWidth, radius: parseFloat(pop.borderTopLeftRadius), field: parseFloat(field.borderTopLeftRadius), insets: [field.paddingInlineStart, field.paddingInlineEnd] }, first: lbl ? { rule: getComputedStyle(lbl).borderTopWidth, pad: parseFloat(getComputedStyle(lbl).paddingTop), top: x(lbl.getBoundingClientRect().top - l.getBoundingClientRect().top) } : null, sideways: l.scrollWidth - l.clientWidth, cntHidden: hidden, all: all ? row(all) : null, home: home ? row(home) : null, top: [...l.children].map((e) => e.dataset.scope ?? e.getAttribute('aria-label')), groups, inView: box.left >= 0 && box.top >= 0 && box.right <= innerWidth + 0.5 && box.bottom <= innerHeight + 0.5, box: [Math.round(box.left), Math.round(box.top), Math.round(box.right), Math.round(box.bottom)], cnts, sheet: !!root.closest('.u-sheet'), kbd: !!root.querySelector('.ntp-s .u-kbd') && getComputedStyle(root.querySelector('.ntp-s .u-kbd')).display !== 'none' };
})()`;

/** The words a search with no answer leaves: where they start, by the frame, the sheet's title and the field over them. */
const NONE = `(() => {
  const x = (v) => Math.round(v * 10) / 10;
  const root = document.querySelector('.isp.ntp-pop, .u-sheet .isp'), none = root?.querySelector('.ntp-none');
  if (!none) return null;
  const words = (e) => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect(); };
  const sheet = root.closest('.u-sheet'), frame = (sheet ?? root).getBoundingClientRect(), w = words(none), title = sheet?.querySelector('.u-sheet-h > h2');
  return { start: x(w.left - frame.left), title: title ? x(words(title).left - frame.left) : null, under: x(w.top - root.querySelector('.ntp-s').getBoundingClientRect().bottom), foot: x(frame.bottom - w.bottom), shown: w.width > 0 && w.bottom <= innerHeight };
})()`;

/** The count the app says elsewhere for the Inbox: the Dock's on the phone, the sidebar's Inbox row otherwise. */
const ELSEWHERE = `(() => {
  const dock = [...document.querySelectorAll('.u-dock button, .u-dock a')].find((b) => /Inbox/.test(b.textContent))?.querySelector('.u-dock-n')?.textContent;
  if (dock != null) return Number(dock);
  const side = [...document.querySelectorAll('.col button, .col a')].find((b) => /^\\s*Inbox/.test(b.textContent) && b.querySelector('.np'));
  return side ? Number(side.querySelector('.np').firstChild?.textContent ?? side.querySelector('.np').textContent) : null;
})()`;

/** Where the focus is with the list open, every element it was on since `watchFocus`, and what the frame and Close draw round them. */
const FOCUS = `(() => {
  const field = document.querySelector('.isp .ntp-s input'), frame = document.querySelector('.isp.ntp-pop, .isp-sheet'), at = document.activeElement;
  const ring = (e) => { const cs = getComputedStyle(e); return { outline: cs.outlineStyle === 'none' ? '0px' : cs.outlineWidth, border: cs.borderTopWidth, shadow: cs.boxShadow }; };
  const on = document.querySelector('.isp .ntp-o.on'), l = document.querySelector('.isp .ntp-l').getBoundingClientRect(), r = on.getBoundingClientRect();
  return { field: at === field, frame: at === frame, at: at?.className?.toString().slice(0, 60) || at?.tagName, fieldEver: (window.__focused ?? []).includes(field), frameRing: ring(frame), closeRing: frame.querySelector('.u-sheet-x') ? ring(frame.querySelector('.u-sheet-x')) : null, i: Number(on.dataset.i), n: document.querySelectorAll('.isp .ntp-o').length, cur: on.classList.contains('cur'), whole: r.top >= l.top - 0.5 && r.bottom <= l.bottom + 0.5 };
})()`;
const watchFocus = () => app.run(`(window.__watching ??= (document.addEventListener('focusin', (e) => window.__focused.push(e.target), true), true), window.__focused = [], true)`);
const press = async (k, code, vk, modifiers = 0) => {
  for (const type of ["keyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: k, code, windowsVirtualKeyCode: vk, modifiers });
  await sleep(200);
};
/** Pressed as the device presses: a finger's tap, a mouse's click. */
const pressOn = async (sel, touch) => {
  const p = await app.run(`((e) => { const b = e.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })(document.querySelector(${J(sel)}))`);
  if (touch) {
    await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: p.x, y: p.y, id: 1 }] });
    await sleep(50);
    await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  } else for (const type of ["mousePressed", "mouseReleased"]) await app.send("Input.dispatchMouseEvent", { type, x: p.x, y: p.y, button: "left", clickCount: 1 });
};
/** The focus as the list opens: a finger's leaves the search alone (no keyboard slides up), a mouse's and Cmd+J's take it. */
const focusOk = async (tag, touch, picture) => {
  const PILL = ".main.akn .isp-pill", GONE = `!document.querySelector('.isp .ntp-l')`;
  const opened = async (how) => {
    await watchFocus();
    await how();
    await app.until(`!!document.querySelector('.isp .ntp-l .ntp-o')`, 10_000);
    await sleep(500);
    return app.run(FOCUS);
  };
  const byPress = () => opened(() => pressOn(PILL, touch));
  const byKey = () => opened(() => press("j", "KeyJ", 74, 4));
  const shut = async (how) => {
    await how();
    await app.until(GONE, 10_000);
    await sleep(300);
  };
  const escape = () => shut(() => press("Escape", "Escape", 27));
  const flat = (r) => r === null || r.outline === "0px";
  /** One arrow, one row: a key is never taken twice. */
  const walks = async (what) => {
    const from = await app.run(FOCUS);
    await press("ArrowDown", "ArrowDown", 40);
    const down = await app.run(FOCUS);
    await press("ArrowUp", "ArrowUp", 38);
    const up = await app.run(FOCUS);
    check(`${tag}: ${what}: an arrow moves one row, and back`, down.i === (from.i + 1) % from.n && up.i === from.i && down.whole, { from, down, up });
  };

  const first = await byPress();
  await picture(`${tag}-14-opened-by-${touch ? "tap" : "click"}`, { focus: first });
  check(`${tag}: ${touch ? "tapped" : "clicked"} open: the row in force lit and in sight`, first.cur && first.whole, first);
  if (touch) {
    check(`${tag}: tapped open: the search never has the focus, the frame does`, !first.field && !first.fieldEver && first.frame, first);
    check(`${tag}: tapped open: no ring on the frame or Close`, flat(first.frameRing) && flat(first.closeRing), first);
    await walks("from the frame");
    await pressOn(".isp .ntp-s input", true);
    await sleep(300);
    const typed = await app.run(FOCUS);
    check(`${tag}: a tap on the search gives it the focus, the frame drawn as before`, typed.field && J(typed.frameRing) === J(first.frameRing), { first, typed });
    await walks("from the search");
    await app.send("Input.insertText", { text: "atl" });
    await sleep(300);
    const found = await app.run(`[...document.querySelectorAll('.isp .ntp-o')].map((o) => o.querySelector('.ntp-n').textContent)`);
    check(`${tag}: what is typed there filters the list`, J(found) === J(["Atlas Launch"]), found);
    await escape();
    await byPress();
    await escape();
    check(`${tag}: Escape closes it from the frame`, true);
  } else {
    check(`${tag}: clicked open: the search has the focus`, first.field, first);
    await walks("from the search");
    await escape();
  }

  const keyed = await byKey();
  check(`${tag}: Cmd+J opens it with the focus on the search`, keyed.field, keyed);
  if (touch) await picture(`${tag}-14b-opened-by-key`, { focus: keyed });
  await shut(() => press("j", "KeyJ", 74, 4));
  const after = await byPress();
  check(`${tag}: ${touch ? "tapped" : "clicked"} open after Cmd+J: that opening's own rule again`, touch ? !after.fieldEver && after.frame : after.field, after);
  if (touch) await shut(() => press("j", "KeyJ", 74, 4));
  else await escape();
  check(`${tag}: Cmd+J closes it from the frame`, true);

  // The mouse off the pill again, so what is measured next is at rest.
  if (!touch) await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 5, y: 880 });
  // Enter on the frame picks the row the arrows are on.
  if (touch) {
    await byPress();
    await press("ArrowDown", "ArrowDown", 40);
    const to = await app.run(`((o) => ({ id: o.dataset.scope, name: o.querySelector('.ntp-n').textContent }))(document.querySelector('.isp .ntp-o.on'))`);
    await press("Enter", "Enter", 13);
    await app.until(`${GONE} && document.querySelector(${J(PILL + " .ntp-pn")})?.textContent === ${J(to.name)}`, 10_000);
    await app.until(`document.activeElement === document.querySelector(${J(PILL)})`, 5_000);
    check(`${tag}: Enter from the frame picks the lit row, the focus on the new pill`, true);
  }
};

let ids = {};
try {
  ids = await seed(app.hub);
  const shot = async (name, extra = {}) => {
    await sleep(450);
    measured[name] = { head: await app.run(HEAD).catch((e) => ({ error: String(e) })), ...extra };
    await app.shot(join(out, `${name}.png`));
    if (JPEG) {
      const v = await app.run(`({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio })`);
      const scale = (v.w <= 600 ? 1.5 : 1) / v.dpr;
      const g = await app.send("Page.captureScreenshot", { format: "jpeg", quality: JPEG_Q, clip: { x: 0, y: 0, width: v.w, height: v.h, scale } });
      writeFileSync(join(out, `${name}.jpg`), Buffer.from(g.data, "base64"));
    }
    return measured[name].head;
  };
  const go = async (project) => {
    await app.run(`(window.__pill.go({ project: ${J(project)}, screen: { kind: "needs" } }), true)`);
    await sleep(700);
  };
  const headOk = (tag, h, { cutOk = false } = {}) => {
    check(`${tag}: head drawn`, h?.head, h);
    if (!h?.head) return;
    check(`${tag}: nothing in the head overlaps`, h.overlaps.length === 0, h.overlaps);
    check(`${tag}: the head is one line`, h.oneLine, h.parts);
    check(`${tag}: no sideways scroll`, h.overflow <= 0, h.overflow);
    check(`${tag}: the pill is a capsule, no outline, no shadow`, h.pill && parseFloat(h.pill.radius) >= h.pill.painted / 2 - 0.5 && h.pill.border === "0px" && h.pill.shadow === "none", h.pill);
    check(`${tag}: 8px or more from each edge`, h.edge && h.edge.left >= 8 && h.edge.right >= 8, h.edge);
    if (!cutOk) check(`${tag}: the pill's name whole`, h.pill && !h.pill.cut, h.pill);
    check(`${tag}: History in the head, whole`, h.hist && !h.hist.cut, h.hist);
    check(`${tag}: a scope's name still to be read (the pill 84px or more)`, h.pill && (!h.pill.cut || h.pill.w >= 84), h.pill);
    check(`${tag}: the sync's words never cut`, !h.sync?.cut, h.sync);
    if (h.phone || h.coarse) check(`${tag}: History a finger's (44px+)`, h.hist && h.hist.h >= 44 && h.hist.w >= 44, h.hist);
    if (!h.phone) tailOk(tag, h.tail);
  };
  /** One push to the end: the items after the title block side by side, the last at the pane's end, none on the title. */
  const tailOk = (tag, t) => {
    const it = t?.items ?? [];
    check(`${tag}: History among the head's end`, it.some((x) => x.k === "mh-hist"), it);
    const gaps = it.slice(1).map((x, i) => x.l - it[i].r);
    check(`${tag}: one push to the end (the end's items together, the last at the pane's end)`, it.length > 0 && gaps.every((g) => g >= 0 && g <= 12) && t.paneR - it.at(-1).r <= 24 && it[0].l >= t.whoR, { gaps, ...t });
    const order = it.map((x) => x.k);
    check(`${tag}: History just before Quick review`, !order.includes("rq-go") || order.indexOf("rq-go") === order.indexOf("mh-hist") + 1, order);
  };
  const combosOk = async (tag) => {
    const all = await app.run(COMBOS).catch((e) => ({ error: String(e) }));
    measured[`${tag}-combos`] = all;
    if (!Array.isArray(all)) return check(`${tag} combos: measured`, false, all);
    for (const c of all) tailOk(`${tag} combo scp=${c.scp} sync=${c.sy} review=${c.rq}`, c);
  };
  const openPicker = async () => {
    await app.run(`(document.querySelector('.isp-pill').click(), true)`);
    await app.until(`!!document.querySelector('.isp .ntp-l .ntp-o')`, 10_000);
    await sleep(350);
  };
  const closePicker = async () => {
    await app.run(`(document.querySelector('.isp .ntp-s input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })), true)`);
    await app.until(`!document.querySelector('.isp .ntp-l')`, 10_000);
    await sleep(200);
  };
  /** Words typed into the list's search, as an input event. */
  const typeSearch = async (words) => {
    await app.run(`((i) => { i.value = ${J(words)}; i.dispatchEvent(new InputEvent('input', { bubbles: true })); return true; })(document.querySelector('.isp .ntp-s input'))`);
    await sleep(250);
  };
  /** One column: every mark, every name, every count's capsule and last figure on the same edge, whichever row is ticked. */
  const columnsOk = (tag, list) => {
    const all = [...(list?.all ? [list.all] : []), ...(list?.home ? [list.home] : []), ...(list?.groups ?? []).flatMap((g) => g.rows)];
    const one = (k) => { const v = all.map((r) => r[k]).filter((n) => n != null); return v.length > 0 && Math.max(...v) - Math.min(...v) <= 0.6; };
    for (const [k, what] of [["lead", "marks"], ["nameL", "names"], ["cntR", "counts"]]) check(`${tag}: the ${what} in one column`, one(k), all.map((r) => r[k]));
    // A "1" is a narrower figure than the rest: its capsule is theirs, and it stands on the middle of it.
    const digits = all.filter((r) => r.digit != null).map((r) => r.digit);
    check(`${tag}: the counts' last figures in line`, Math.max(...digits) - Math.min(...digits) <= 1.6, digits);
    const single = all.filter((r) => r.cnt > 0 && r.cnt < 10).map((r) => r.cntW);
    check(`${tag}: the one-figure counts one width`, Math.max(...single) - Math.min(...single) <= 1.2, single);
    check(`${tag}: every mark on its tile`, all.every((r) => r.tile), all.filter((r) => !r.tile).map((r) => r.name));
    check(`${tag}: the tick before the count`, all.filter((r) => r.check && r.cnt != null).every((r) => r.tickR < r.cntR - 20), all.filter((r) => r.check));
  };
  /** The focus on the pill of the Inbox now on screen, wherever the pick was made from. */
  const focusOnPill = (tag) => tryStep(`${tag}: the focus on the new Inbox's pill`, () => app.until(`document.activeElement === document.querySelector('.main.akn .isp-pill')`, 5_000));
  /** The sidebar folded away, or back (Cmd or Ctrl with a backslash). */
  const fold = async (off) => {
    for (const mod of [{ metaKey: true }, { ctrlKey: true }]) {
      if ((await app.run(`document.querySelector('.scr.app').classList.contains('sb-off')`)) === off) return;
      await app.run(`(document.activeElement?.blur?.(), window.dispatchEvent(new KeyboardEvent('keydown', { key: '\\\\', code: 'Backslash', bubbles: true, ...${J(mod)} })), window.dispatchEvent(new KeyboardEvent('keyup', { key: '\\\\', code: 'Backslash', bubbles: true })), true)`);
      await sleep(450);
    }
    if ((await app.run(`document.querySelector('.scr.app').classList.contains('sb-off')`)) !== off) throw new Error(`the sidebar did not ${off ? "fold" : "come back"}`);
  };
  const pickScope = async (id) => {
    await app.run(`(document.querySelector('.isp .ntp-o[data-scope="${id ?? ""}"]').click(), true)`);
    await sleep(800);
  };
  const asksHere = (phone) => app.run(phone ? `Number(document.querySelector('#mbi-tab-asks .mbi-tab-n')?.textContent ?? -1)` : `Number(document.querySelector('.main.akn .rq-cnt')?.textContent ?? 0)`);

  for (const d of DEVICES) {
    if (ONLY_DEVICES && !ONLY_DEVICES.has(d.name)) continue;
    await app.send("Emulation.setDeviceMetricsOverride", d.size);
    await app.send("Emulation.setTouchEmulationEnabled", d.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    // A tablet's and a phone's scroll bars lie over the page and are gone at rest.
    await app.send("Emulation.setScrollbarsHidden", { hidden: d.touch });
    for (const [mode, theme] of [
      ["ink", "dark"],
      ["paper", "light"],
    ]) {
      if (ONLY_MODES && !ONLY_MODES.has(theme)) continue;
      const phone = d.name === "phone";
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col, .main') && __pill.the().status.caughtUp`, 30_000);
      await app.send("Emulation.setEmulatedMedia", { features: d.touch ? [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] : [] });
      const tag = `${d.name}-${theme}`;
      await go(null);
      await tryStep(`${tag}: the Inbox and its pill`, () => app.until(`!!document.querySelector('.main.akn .isp-pill') && !!document.querySelector(${J(phone ? ".main.mbi .mbi-r[data-ask-id]" : ".main.akn li[data-ask-id]")})`, 20_000));
      const h1 = await shot(`${tag}-1-inbox-all`);
      headOk(`${tag} All`, h1);
      check(`${tag}: the pill says All`, h1?.pill?.text === "All", h1?.pill);
      if (phone) check(`${tag}: the pill 44px to the finger, 36 painted, its fill stopped there (background-clip: padding-box)`, h1?.pill?.h === 44 && h1.pill.painted === 36 && h1.pill.clip === "padding-box", h1?.pill);
      if (!phone) await combosOk(`${tag} ${d.size.width}`);

      // 2: the list.
      await tryStep(`${tag}: open the picker`, openPicker);
      const lit = await app.run(HEAD).catch(() => null);
      const ground = await app.run(`getComputedStyle(document.querySelector('.scr.app')).backgroundColor`).catch(() => "");
      check(`${tag}: the open pill keeps its capsule, a tone on from rest`, lit?.pill && lit.pill.fill !== h1?.pill?.fill && lit.pill.fill !== ground, { open: lit?.pill?.fill, rest: h1?.pill?.fill, ground });
      const list = await app.run(LIST).catch(() => null);
      await shot(`${tag}-2-picker-open`, { list });
      const elsewhere = await app.run(ELSEWHERE).catch(() => null);
      if (list) {
        const withAsks = list.groups.find((g) => g.label === "With asks")?.rows ?? [];
        const other = list.groups.find((g) => g.label === "Other projects")?.rows ?? [];
        const at = (id) => withAsks.findIndex((r) => r.id === id);
        check(`${tag}: All first, current, ticked`, list.all?.name === "All" && list.all.cur && list.all.check, list.all);
        check(`${tag}: All's count is the app's own (${d.name === "phone" ? "Dock" : "sidebar"})`, elsewhere == null || Number.isNaN(elsewhere) || list.all?.cnt === elsewhere, { all: list.all?.cnt, elsewhere });
        check(`${tag}: Home right under All, over the projects, its count there, not ticked`, J(list.top) === J(["", "home", "With asks", "Other projects"]) && list.home?.name === "Home" && list.home.cnt >= 3 && !list.home.check, { top: list.top, home: list.home });
        check(`${tag}: groups With asks then Other projects`, J(list.groups.map((g) => g.label)) === J(["With asks", "Other projects"]), list.groups.map((g) => g.label));
        check(`${tag}: With asks, most first`, withAsks.every((r, i) => r.cnt > 0 && (i === 0 || withAsks[i - 1].cnt >= r.cnt)), withAsks);
        check(`${tag}: Atlas 3, the long one 2, Beacon 1, in that order`, withAsks[at(ids.atlas)]?.cnt === 3 && withAsks[at(ids.long)]?.cnt === 2 && withAsks[at(ids.beacon)]?.cnt === 1 && at(ids.atlas) < at(ids.long) && at(ids.long) < at(ids.beacon), withAsks);
        check(`${tag}: a snoozed ask counts nowhere (Nap Room with the others, no count)`, other.some((r) => r.id === ids.nap && r.cnt === null) && at(ids.nap) < 0, other);
        check(`${tag}: a project with none, no count`, other.some((r) => r.id === ids.quiet && r.cnt === null), other);
        check(`${tag}: counts are capsules`, list.cnts.every((c) => parseFloat(c.radius) >= c.h / 2 - 0.5), list.cnts);
        check(`${tag}: the list in view`, list.inView, list.box);
        check(`${tag}: the list never scrolls sideways`, list.sideways <= 0, list.sideways);
        check(`${tag}: every count in sight`, list.cntHidden === 0, list.cntHidden);
        check(`${tag}: ${phone ? "a sheet" : "a popover"}`, list.sheet === phone, list.sheet);
        columnsOk(`${tag} All ticked`, list);
        check(`${tag}: no outline, soft corners, the search a pill`, list.frame.border === "0px" && list.frame.radius >= 12 && list.frame.field >= 17, list.frame);
        check(`${tag}: the search's insets ${d.touch ? "16px at both ends (a finger)" : "12px, then 8px (a mouse)"}`, J(list.frame.insets) === J(d.touch ? ["16px", "16px"] : ["12px", "8px"]), list.frame.insets);
        check(`${tag}: the shortcut said only under a mouse`, list.kbd === (!d.touch && !phone), list.kbd);
        if (d.touch) check(`${tag}: the pill a finger's (44px+)`, h1?.pill?.h >= 44, h1?.pill);
        if (d.touch) check(`${tag}: rows a finger's (44px+)`, [list.all, list.home, ...withAsks, ...other].every((r) => r.h >= 44), [list.all, list.home, ...withAsks, ...other].map((r) => r.h));
      }

      // 3: one project picked, then All again.
      await tryStep(`${tag}: pick Atlas Launch`, async () => {
        await pickScope(ids.atlas);
        await app.until(`location.hash.includes(${J(ids.atlas)}) && document.querySelector('.isp-pill .ntp-pn')?.textContent === 'Atlas Launch'`, 10_000);
        if (phone) await app.until(`!!document.querySelector('.main.mbi .mbi-r[data-ask-id]')`, 10_000);
      });
      const n = await asksHere(phone).catch(() => null);
      check(`${tag}: Atlas Launch's Inbox lists its 3 asks`, n === 3, n);
      const h3 = await shot(`${tag}-3-filtered-atlas`);
      headOk(`${tag} Atlas`, h3);
      await focusOnPill(`${tag} picked from the list`);

      // 4: the list there, Atlas Launch ticked; 5: searched past All; then opened again on Atlas Launch, not on All.
      await tryStep(`${tag}: the picker on Atlas Launch`, async () => {
        await openPicker();
        const l4 = await app.run(LIST);
        await shot(`${tag}-4-picker-open-filtered`, { list: l4 });
        columnsOk(`${tag} Atlas ticked`, l4);
        const on = l4.groups.flatMap((g) => g.rows).filter((r) => r.on || r.check).map((r) => r.id);
        check(`${tag}: Atlas Launch ticked and under the keyboard`, J(on) === J([ids.atlas]) && !l4.all.on && !l4.all.check, on);
        await typeSearch("har");
        const l5 = await app.run(LIST);
        await shot(`${tag}-5-search-no-all`, { list: l5 });
        check(`${tag}: a search without All: no rule and little room over the first group`, l5.all === null && l5.first && l5.first.rule === "0px" && l5.first.pad <= 6 && l5.first.top <= 10, { all: l5.all, first: l5.first });
        // Words no project has: what is left stands where the marks stood, on the phone under the sheet's title.
        await typeSearch("zzz");
        const none = await app.run(NONE);
        await shot(`${tag}-5b-no-match`, { none });
        const mark = l4.all.lead - l4.box[0];
        check(`${tag}: "No match" where the marks stood, clear of the field and the frame`, none?.shown && Math.abs(none.start - mark) <= 0.6 && none.start >= 8 && none.under >= 8 && none.under <= 24 && none.foot >= 8, { none, mark });
        if (phone) check(`${tag}: "No match" under the sheet's title, 16px in`, Math.abs(none.start - none.title) <= 0.6 && Math.abs(none.start - 16) <= 0.6, none);
        await closePicker();
        await openPicker();
        const again = await app.run(`({ on: document.querySelector('.isp .ntp-o.on')?.dataset.scope ?? null, words: document.querySelector('.isp .ntp-s input').value })`);
        check(`${tag}: opened again after a search: on the scope in force, the search empty`, again.on === ids.atlas && again.words === "", again);
        await closePicker();
      });
      await tryStep(`${tag}: All again`, async () => {
        await openPicker();
        const cur = await app.run(`document.querySelector('.isp .ntp-o.cur')?.dataset.scope ?? null`);
        if (cur !== ids.atlas) throw new Error(`the scope in force ticked: ${cur}`);
        await pickScope(null);
        await app.until(`!location.hash.includes('/p/') && document.querySelector('.isp-pill .ntp-pn')?.textContent === 'All'`, 10_000);
      });

      // 15 to 18: Home's own Inbox, from the picker.
      await tryStep(`${tag}: Home`, async () => {
        const ROWS = `[...document.querySelectorAll('.main.akn li:is([data-ask-id], [data-request-id], [data-notice-id])')].filter((e) => e.getClientRects().length > 0)`;
        const listed = () => app.run(`${ROWS}.map((e) => ({ ask: e.dataset.askId ?? null, request: e.dataset.requestId ?? null, notice: e.dataset.noticeId ?? null }))`);
        await openPicker();
        await pickScope("home");
        await app.until(`location.hash === '#/inbox/home' && document.querySelector('.isp-pill .ntp-pn')?.textContent === 'Home'`, 10_000);
        await app.until(`${ROWS}.some((e) => e.dataset.askId)`, 10_000);
        await focusOnPill(`${tag} Home picked`);
        const h15 = await shot(`${tag}-15-home`);
        headOk(`${tag} Home`, h15);
        const threads = new Map(rows(app.hub, "thread").map((t) => [t.id, t.project ?? null]));
        const projectOf = (kind, id) => { const r = rows(app.hub, kind).find((x) => x.id === id); return r?.project || threads.get(r?.thread) || null; };
        const drawn = await listed();
        check(`${tag} Home: every ask listed is of no project`, drawn.some((r) => r.ask) && drawn.filter((r) => r.ask).every((r) => projectOf("ask", r.ask) === null), drawn);
        check(`${tag} Home: its access request with them`, drawn.some((r) => r.request), drawn);
        if (phone) {
          await app.run(`(document.querySelector('#mbi-tab-notices').click(), true)`);
          await sleep(300);
          await shot(`${tag}-15b-home-notices`);
        }
        const told = (await listed()).filter((r) => r.notice);
        check(`${tag} Home: its notices, none of a project's`, told.length >= 2 && told.every((r) => projectOf("notice", r.notice) === null), told);
        if (phone) await app.run(`(document.querySelector('#mbi-tab-asks').click(), true)`);
        await openPicker();
        const l16 = await app.run(LIST);
        await shot(`${tag}-16-home-picker-open`, { list: l16 });
        columnsOk(`${tag} Home ticked`, l16);
        check(`${tag}: Home ticked and under the keyboard, All not`, l16.home.check && l16.home.on && l16.home.cur && !l16.all.check && !l16.all.on, { home: l16.home, all: l16.all });
        const n = (await asksHere(phone)) + (phone ? 0 : await app.run(`document.querySelectorAll('.main.akn li[data-request-id]').length`));
        check(`${tag}: Home's count is what its Inbox lists`, l16.home.cnt === n, { cnt: l16.home.cnt, n });
        await typeSearch("ho");
        const l17 = await app.run(LIST);
        await shot(`${tag}-17-search-ho`, { list: l17 });
        check(`${tag}: "ho" finds Home alone, lit`, J(l17.top) === J(["home"]) && l17.home.on, l17.top);
        await closePicker();
        await app.run(`(document.querySelector('.main.akn li[data-ask-id] button.ar').click(), true)`);
        await app.until(`/^#\\/inbox\\/home\\/ask_/.test(location.hash) && !!document.querySelector('.main.akv')`, 10_000);
        await shot(`${tag}-18-home-ask-open`);
        await app.run(`(window.__pill.go({ project: null, screen: { kind: "needs", home: true, history: true } }), true)`);
        await app.until(`location.hash === '#/inbox/home/history' && !!document.querySelector('.main.ih .ih-row')`, 15_000);
        await shot(`${tag}-19-home-history`);
        const past = await app.run(`({ title: document.querySelector('.main.ih h1')?.textContent.trim() ?? '', who: [...document.querySelectorAll('.main.ih .ih-row .ih-who')].map((e) => e.textContent) })`);
        check(`${tag}: Home's History is named for it, its rows without its name`, past.title === "Home Inbox history" && past.who.every((w) => !/^Home\b/.test(w)), past);
        await app.run(`(window.__pill.go({ project: null, screen: { kind: "needs" } }), true)`);
        await app.until(`location.hash === '#/inbox' && document.querySelector('.isp-pill .ntp-pn')?.textContent === 'All'`, 10_000);
        await sleep(300);
      });

      // The keyboard: Cmd+J opens it, the arrows walk it, Enter picks (desktop: a mouse and a keyboard).
      if (d.name === "desktop") {
        await tryStep(`${tag}: Cmd+J, Down, Enter`, async () => {
          await app.run(`(document.activeElement?.blur?.(), true)`);
          const key = (type, k, code, vk, modifiers = 0) => app.send("Input.dispatchKeyEvent", { type, key: k, code, windowsVirtualKeyCode: vk, modifiers });
          await key("keyDown", "j", "KeyJ", 74, 4);
          await key("keyUp", "j", "KeyJ", 74, 4);
          await app.until(`!!document.querySelector('.isp.ntp-pop .ntp-o') && document.activeElement?.closest?.('.isp') != null`, 5_000);
          await key("keyDown", "ArrowDown", "ArrowDown", 40);
          await key("keyUp", "ArrowDown", "ArrowDown", 40);
          await sleep(100);
          const on = await app.run(`document.querySelector('.isp .ntp-o.on')?.dataset.scope ?? null`);
          await key("keyDown", "Enter", "Enter", 13);
          await key("keyUp", "Enter", "Enter", 13);
          await app.until(`location.hash.includes(${J(on)})`, 5_000);
          check(`${tag}: the keyboard picked Home, the first under All`, on === "home", on);
          await focusOnPill(`${tag} picked with Enter`);
          await go(null);
        });
      }

      // 7: the sidebar put away, a cloud session live: its pill in the head, never between Inbox and its scope.
      if (!phone) {
        await tryStep(`${tag}: the sidebar away, a session live`, async () => {
          await app.until(`!!window.__pill?.sessions`, 10_000);
          await fold(true);
          await app.run(`__pill.sessions.fixture("ios", {}).then(() => true)`);
          await app.until(`!!document.querySelector('.main.akn > .mh .scp')`, 10_000);
          const h7 = await shot(`${tag}-7-sidebar-off-session`);
          headOk(`${tag} session`, h7);
          const at = (k) => h7.parts.find((x) => x.k === k);
          const [t, p, s, r] = [at("tt"), at("ntp-pill"), at("scp"), h7.review];
          check(`${tag}: Inbox and its pill together, the session's pill after them`, t && p && s && p.l - t.r <= 12 && p.l >= t.r && s.l > p.r, h7.parts);
          const hs = h7.hist;
          check(`${tag}: the session's pill, History, Quick review together at the end`, s && hs && r && hs.l - s.r <= 12 && r.l - hs.r <= 12 && h7.pane.r - r.r <= 24, { s, hs, r, pane: h7.pane });
          // The sync at work too: its words join the end, the session's pill stays beside them.
          await app.run(`window.__pill.showSync({ phase: "history", initial: false, rows: 3460, totalRows: 10175 }).then(() => true)`);
          await app.until(`((e) => !!e && !e.hidden && e.getClientRects().length > 0)(document.querySelector('.main.akn > .mh > .sy-st'))`, 10_000);
          headOk(`${tag} session and sync`, await shot(`${tag}-7b-sidebar-off-session-sync`));
          await app.run(`window.__pill.showSync(null).then(() => true)`);
        });
        await app.run(`window.__pill?.sessions?.clear?.().then(() => true) ?? true`).catch(() => null);
        await tryStep(`${tag}: the sidebar back`, () => fold(false));
      }

      // 8: the narrowest desktop pane with the sync's words in its head.
      if (d.name === "desktop") {
        await app.send("Emulation.setDeviceMetricsOverride", { ...d.size, width: 640 });
        for (const [name, project] of [["8-narrow-640-sync", null], ["9-narrow-640-sync-long", ids.long]]) {
          await go(project);
          await app.run(`window.__pill.showSync({ phase: "history", initial: false, rows: 3460, totalRows: 10175 }).then(() => true)`);
          await tryStep(`${tag} ${name}: the sync's words`, () => app.until(`((e) => !!e && !e.hidden && e.getClientRects().length > 0)(document.querySelector('.main.akn > .mh > .sy-st'))`, 10_000));
          const h8 = await shot(`${tag}-${name}`);
          headOk(`${tag} ${name}`, h8, { cutOk: true });
          check(`${tag} ${name}: the pane never scrolls sideways`, h8.pane.sideways <= 0, h8.pane);
          check(`${tag} ${name}: Quick review whole, inside the pane`, h8.review && !h8.review.cut && h8.review.r <= h8.pane.r, h8.review);
          await app.run(`window.__pill.showSync(null).then(() => true)`);
          if (project === null) await combosOk(`${tag} 640`);
        }
        // Just over that pane's step (460): one line again, History in words, the sync's words beside it.
        await app.send("Emulation.setDeviceMetricsOverride", { ...d.size, width: 834 });
        await go(ids.long);
        await app.run(`window.__pill.showSync({ phase: "history", initial: false, rows: 3460, totalRows: 10175 }).then(() => true)`);
        await sleep(300);
        const h9 = await shot(`${tag}-10-pane-over-460-sync-long`);
        headOk(`${tag} 834`, h9, { cutOk: true });
        check(`${tag} 834: over the step, the words there`, !h9.pane.pw.split(" ").includes("le460") && h9.sync && h9.pane.sideways <= 0, h9);
        await app.run(`window.__pill.showSync(null).then(() => true)`);
        await app.send("Emulation.setDeviceMetricsOverride", d.size);
        await go(null);
      }

      // Right to left: the pill's uneven insets mirrored (said by the line's direction, never by a side).
      await tryStep(`${tag}: right to left`, async () => {
        const INSETS = `((cs) => ({ dir: cs.direction, l: cs.paddingLeft, r: cs.paddingRight }))(getComputedStyle(document.querySelector('.main.akn .isp-pill')))`;
        const ltr = await app.run(INSETS);
        await app.run(`(document.documentElement.dir = 'rtl', true)`);
        await sleep(200);
        const rtl = await app.run(INSETS);
        await shot(`${tag}-12-rtl`);
        await app.run(`(document.documentElement.removeAttribute('dir'), true)`);
        check(`${tag}: right to left the pill's insets are mirrored`, rtl.dir === "rtl" && ltr.l !== ltr.r && rtl.l === ltr.r && rtl.r === ltr.l, { ltr, rtl });
      });

      // Where the focus goes as the list opens: by a finger, a mouse, Cmd+J.
      await tryStep(`${tag}: the focus as the list opens`, async () => {
        await go(ids.atlas);
        await focusOk(tag, d.touch, shot);
        await go(null);
      });

      // Picked with a finger, taps as the screen sends them: the focus goes to the new pill with no ring drawn on it.
      if (phone) {
        await tryStep(`${tag}: a finger's pick`, async () => {
          const tap = async (sel) => {
            const p = await app.run(`((e) => { e.scrollIntoView({ block: 'nearest' }); const b = e.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })(document.querySelector(${J(sel)}))`);
            await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: p.x, y: p.y, id: 1 }] });
            await sleep(50);
            await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
          };
          await tap(".isp-pill");
          await app.until(`!!document.querySelector('.isp .ntp-l .ntp-o')`, 10_000);
          await sleep(450);
          await tap(`.isp .ntp-o[data-scope="${ids.atlas}"]`);
          await app.until(`location.hash.includes(${J(ids.atlas)}) && !document.querySelector('.isp .ntp-l')`, 10_000);
          await focusOnPill(`${tag} picked with a finger`);
          await sleep(300);
          const ring = await app.run(`((p) => { const cs = getComputedStyle(p); return { visible: p.matches(':focus-visible'), outline: cs.outlineStyle, w: cs.outlineWidth, shadow: cs.boxShadow, fill: cs.backgroundColor }; })(document.querySelector('.main.akn .isp-pill'))`);
          await shot(`${tag}-13-picked-by-finger`, { ring });
          check(`${tag} picked with a finger: no ring on the pill`, (ring.outline === "none" || ring.w === "0px") && ring.shadow === "none", ring);
          check(`${tag} picked with a finger: the pill at rest`, ring.fill === h1?.pill?.fill, { rest: h1?.pill?.fill, now: ring.fill });
          await go(null);
        });
      }

      // 6: the phone at 375 wide, a long name; a root the dock opens, so no Back (`rootBack`, #62368).
      if (phone) {
        await app.send("Emulation.setDeviceMetricsOverride", { width: 375, height: 667, deviceScaleFactor: 2, mobile: true });
        await go(ids.long);
        await tryStep(`${tag}: the long-named project's Inbox`, () => app.until(`!document.querySelector('.main.mbi .u-bar-back') && !!document.querySelector('.main.mbi .mbi-rq') && !!document.querySelector('.main.mbi .isp-pill')`, 10_000));
        const h4 = await shot(`${tag}-6-narrow-long-back`);
        headOk(`${tag} 375 long`, h4, { cutOk: true });
        check(`${tag} 375: the long name is cut, not wrapped`, h4?.pill?.cut === true, h4?.pill);
        check(`${tag} 375: History its clock alone, Quick review whole on the tabs' line`, h4?.hist && h4.hist.text === "" && h4.review && !h4.review.cut && h4.review.t >= h4.hist.b, { hist: h4?.hist, review: h4?.review });
        // The sync at work there: its words on the bar's own line, whole, the scope's name still to be read.
        await app.run(`window.__pill.showSync({ phase: "history", initial: false, rows: 3460, totalRows: 10175 }).then(() => true)`);
        await sleep(300);
        const hs = await shot(`${tag}-6c-narrow-long-sync`);
        headOk(`${tag} 375 long sync`, hs, { cutOk: true });
        check(`${tag} 375 long sync: the words whole on the bar's line, the name still to be read`, hs?.sync && !hs.sync.cut && hs.oneLine && hs.pill.nameW[0] >= 48, { sync: hs?.sync, with: hs?.pill, without: h4?.pill });
        await app.run(`window.__pill.showSync(null).then(() => true)`);
        // An empty project's Inbox: no tab action, the bar the same.
        await go(ids.quiet);
        await tryStep(`${tag}: the empty project's Inbox`, () => app.until(`!!document.querySelector('.main.mbi .mbi-hist') && !document.querySelector('.main.mbi .mbi-rq')`, 10_000));
        const he = await shot(`${tag}-6b-narrow-empty-history`);
        headOk(`${tag} 375 empty`, he, { cutOk: true });
        check(`${tag} 375 empty: History its clock alone`, he?.hist?.text === "" && he.hist.w >= 44, he?.hist);
        await app.send("Emulation.setDeviceMetricsOverride", d.size);

        // 7: the installed web app, a notch over it and a home indicator under it.
        await go(ids.atlas);
        await app.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 59, topMax: 59, bottom: 34, bottomMax: 34 } });
        await app.send("Emulation.setEmulatedMedia", { features: [{ name: "display-mode", value: "standalone" }, { name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] });
        await tryStep(`${tag} installed: the sheet under a notch`, async () => {
          await sleep(300);
          headOk(`${tag} installed`, await app.run(HEAD));
          await openPicker();
          const h7 = await shot(`${tag}-7-pwa-picker-open`, { list: await app.run(LIST) });
          check(`${tag} installed: the bar's parts under the notch`, h7.parts.every((x) => x.t >= 59), h7.parts);
          const foot = await app.run(`((l) => { l.scrollTop = l.scrollHeight; const last = [...l.querySelectorAll('.ntp-o')].at(-1).getBoundingClientRect(); return { listB: Math.round(l.getBoundingClientRect().bottom), lastB: Math.round(last.bottom), h: innerHeight }; })(document.querySelector('.isp .ntp-l'))`);
          check(`${tag} installed: the list runs to the foot, its last row clear of the home indicator`, foot.listB === foot.h && foot.h - foot.lastB >= 34, foot);
          // The keys up (an Android window resized by them): the search stays, the list alone gives way.
          await app.send("Emulation.setDeviceMetricsOverride", { ...d.size, height: 440 });
          await sleep(400);
          const short = await app.run(`((s, f, l) => { const b = (e) => e.getBoundingClientRect(); return { top: Math.round(b(s).top), field: [Math.round(b(f).top), Math.round(b(f).bottom)], list: Math.round(b(l).height), foot: Math.round(b(l).bottom), h: innerHeight, body: (() => { const x = s.querySelector('.u-sheet-b'); return x.scrollHeight - x.clientHeight; })() }; })(document.querySelector('.isp-sheet'), document.querySelector('.isp .ntp-s'), document.querySelector('.isp .ntp-l'))`);
          check(`${tag} installed, a short window: the search in sight, two rows or more under it, one scroller`, short.top >= 0 && short.field[0] > short.top && short.list >= 96 && short.foot <= short.h && short.body <= 1, short);
          await app.send("Emulation.setDeviceMetricsOverride", d.size);
          await sleep(200);
          await closePicker();
        });
        await app.send("Emulation.setSafeAreaInsetsOverride", { insets: {} });
      }
    }
  }

  // 11: more projects, so that a search still overflows the list: typed at its foot, it starts at the top, in sight.
  for (let i = 1; i <= 18; i++) cmd(app.hub, "project.create", { name: `Field Survey ${i}` });
  for (const d of DEVICES.filter((x) => x.name !== "tablet")) {
    if (ONLY_DEVICES && !ONLY_DEVICES.has(d.name)) continue;
    const tag = `${d.name}-dark`;
    await app.send("Emulation.setDeviceMetricsOverride", d.size);
    await app.send("Emulation.setTouchEmulationEnabled", d.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=ink` });
    await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === 'ink' && !!document.querySelector('.col, .main') && __pill.the().status.caughtUp`, 30_000);
    await go(null);
    await tryStep(`${tag}: a search from the foot of the list`, async () => {
      await app.until(`!!document.querySelector('.main.akn .isp-pill')`, 20_000);
      for (const [words, all] of [["field", false], ["l", true]]) {
        await openPicker();
        const from = await app.run(`((l) => (l.scrollTop = l.scrollHeight, l.scrollTop))(document.querySelector('.isp .ntp-l'))`);
        await typeSearch(words);
        const got = await app.run(`((l) => { const o = l.querySelector('.ntp-o.on'), b = l.getBoundingClientRect(), r = o.getBoundingClientRect(), g = l.querySelector('.ntp-g:first-child > .ntp-lbl')?.getBoundingClientRect(); return { i: o.dataset.i, all: o.dataset.scope === '', top: l.scrollTop, whole: r.top >= b.top - 0.5 && r.bottom <= b.bottom + 0.5, label: g ? g.top >= b.top - 0.5 : null, scrolls: l.scrollHeight > l.clientHeight + 1 }; })(document.querySelector('.isp .ntp-l'))`);
        if (!all) await shot(`${tag}-11-search-from-foot`, { got });
        check(`${tag}: "${words}" typed at the list's foot: the first row lit and in sight, its group's name with it`, from > 0 && got.scrolls && got.i === "0" && got.whole && got.all === all && (all || got.label), { from, ...got });
        await closePicker();
      }
    });
  }

  // 20: nothing of Home's left (its asks withdrawn, its notices dismissed, its request turned down).
  await tryStep("Home emptied", async () => {
    const threads = new Map(rows(app.hub, "thread").map((t) => [t.id, t.project ?? null]));
    const homes = (r) => !(r.project || threads.get(r.thread ?? r.from?.thread));
    const refused = [];
    const take = (name, args) => {
      try {
        cmd(app.hub, name, args);
      } catch (e) {
        refused.push(String(e.message ?? e).slice(0, 200));
      }
    };
    for (const a of rows(app.hub, "ask").filter((x) => homes(x) && !/withdrawn|answered|dismissed|closed/.test(String(x.state)))) take("ask.withdraw", { ask: a.id, note: "Sorted already." });
    for (const n of rows(app.hub, "notice").filter((x) => homes(x) && String(x.state) !== "dismissed")) take("notice.dismiss", { notice: n.id });
    for (const r of rows(app.hub, "integration_access_request").filter((x) => x.place?.kind !== "project")) take("integration.resolve_access_request", { request: r.id, decision: "deny" });
    if (refused.length) notes.push(`emptying Home: ${refused.join("; ")}`);
  });
  for (const d of DEVICES) {
    if (ONLY_DEVICES && !ONLY_DEVICES.has(d.name)) continue;
    await app.send("Emulation.setDeviceMetricsOverride", d.size);
    await app.send("Emulation.setTouchEmulationEnabled", d.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    for (const [mode, name] of [["ink", "dark"], ["paper", "light"]]) {
      if (ONLY_MODES && !ONLY_MODES.has(name)) continue;
      const tag = `${d.name}-${name}`;
      await tryStep(`${tag}: Home with nothing in it`, async () => {
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}#/inbox/home` });
        await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && [...document.querySelectorAll('.main.akn :is(.nil, .mbi-nil)')].some((e) => e.getClientRects().length > 0 && e.textContent === 'Nothing here')`, 30_000);
        await shot(`${tag}-20-home-empty`);
        check(`${tag}: an empty Home says so of itself`, true);
      });
    }
  }
} finally {
  await app.close();
}
const failed = checks.filter((c) => !c.ok);
writeFileSync(join(out, "notes.json"), J({ ids, notes, checks, measured }, null, 2));
console.log(J({ notes, failed, passed: checks.length - failed.length }, null, 2));
process.exit(failed.length ? 1 : 0);
