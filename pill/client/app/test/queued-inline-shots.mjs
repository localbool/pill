#!/usr/bin/env node
// Pictures of what waits for the next turn (waves/active #18098, folded into the foot by #26822 UUX-QNEXT-1), for the UI
// Quality Gate's look by eye (layer 3). The section is the thread's foot, directly above the background group, under one
// hairline with it, and starts folded to "Queued N". Two plays per frame:
//   (A) a thread whose turn runs (demo/seed.mjs `LIVE_ASK`, held open `LIVE_HOLD_MS`), another thread's message queued
//       to it (Queued 1, folded), then a hub template it sent itself (Queued 2, folded), the section opened, the agent's
//       row opened, and, once the turn has ended and the next taken the head of the queue, the hub's line still waiting
//       alone (Queued 1), folded and opened; no background group in this play.
//   (B) a turn that waits on its background group (`backgroundWait`, "Waiting on 2 in the background") with the same
//       two messages queued: Queued and the group folded under one hairline, Queued opened above the folded group (a
//       hairline between them), and the queued agent row opened.
// At the desktop (1440x900, a mouse), a tablet (834x1194, a finger) and a phone (390x844, a finger), each in Dark (ink)
// and Light (paper). Not a test: each shot's layout is read and written beside it (manifest.json), and what the spec
// forbids is said as FAIL lines.
//
//   CHROME=/path/to/chrome node test/queued-inline-shots.mjs --out /tmp/qnext-shots [--stamp "<branch> <sha>"] [--only <frame>-<look>,…] [--dpr N]

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DSF, openAppWithRoom as openApp } from "./browser.mjs";
import { load } from "./ts.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(HERE, "../../../target/release/pill-hub");
const argv = process.argv.slice(2);
const arg = (flag, fallback) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : fallback);
const OUT = arg("--out", "/tmp/qnext-shots");
const STAMP = arg("--stamp", "");
// `--only desktop-dark,phone-light`: those frames alone. `--dpr 1`: the pixel ratio the browser launches at, for every
// frame (else browser.mjs DSF, 2).
const ONLY = arg("--only", "").split(",").filter(Boolean);
const DPR = Number(arg("--dpr", "0"));
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// The beat between turns the waiting rows are held in the foot for (thread/pending.ts), read from the source so the check
// below never drifts from it.
const { TURN_HANDOFF_MS } = await load("thread/pending");
const J = JSON.stringify;
/** A command to the hub, as the member or (`as`) from a thread's seat; a refusal is its answer, never a throw. */
const cmd = (hub, name, args, as = null) => {
  try {
    return JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub, ...(as ? ["--as-thread-id", as] : [])], { stdio: ["ignore", "pipe", "pipe"] }).toString());
  } catch (e) {
    return { ok: false, refused: `${e.stdout ?? ""}${e.stderr ?? ""}`.slice(0, 500) };
  }
};

const FRAMES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
];
const MODES = [
  ["ink", "dark"],
  ["paper", "light"],
];
// demo/seed.mjs: a turn of live work held open for LIVE_HOLD_MS (20s).
const LIVE_ASK = "show me live work";
// demo/seed.mjs `backgroundWait`: a turn held on one sub-agent with another beside it ("Waiting on 2 in the background").
const BG_ASK = "Show me a background wait";
const AGENT_TEXT = "The docs sweep found two stale pages under ops/.\n\nI left both flagged; the runbook one needs your eyes before the release notes go out.";
// A hub template the thread sent itself: drawn as the hub's line (pending.ts `inlineKind`, systemMessage.ts).
const SYS_TEXT = "Your scheduled follow-up in #waves/active fired (#769): check the build";

const app = await openApp({ width: 1440, height: 900, hover: true, scale: DPR || DSF });
const base = `http://127.0.0.1:${app.port}/`;
const manifest = { stamp: STAMP, shots: [], notes: [], fails: [] };

/** A new thread at Home, by the member, never sent anything. */
async function newThread(title) {
  const made = await app.run(`__pill.the().send("thread.create", { project: null, title: ${J(title)}, harness: "claude-code" }).answer`);
  if (!made.ok) throw new Error(J(made));
  const id = made.output.row.id;
  await app.until(`!!__pill.the().row('thread', ${J(id)})`);
  return id;
}

// The other thread whose message is queued (its title is the name its row leads with).
const PEER = await newThread("Docs sweep");

let touched = false;
async function open(f, mode, thread) {
  if (!f.finger && touched) {
    await app.renew();
    touched = false;
  }
  await app.send("Emulation.setDeviceMetricsOverride", { width: f.width, height: f.height, deviceScaleFactor: 0, mobile: f.finger });
  // A focused window, as a person's: headless otherwise never says focusout the way a focused page does (review P2-3).
  await app.send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
  if (f.finger) {
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    touched = true;
  }
  await app.send("Page.navigate", { url: `${base}${mode === "paper" ? "?mode=paper" : ""}` });
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(thread)} } })`);
  await app.until(`!!document.querySelector('#th-title')`, 20_000);
  await sleep(500);
}

/** The thread's scroller held at its end, two frames later. */
const toEnd = () =>
  app.run(`new Promise((r) => { const m = document.querySelector('.th .msgs'); if (m) m.scrollTop = m.scrollHeight; requestAnimationFrame(() => requestAnimationFrame(() => r(true))); })`);

/** What a shot shows of the foot, as laid out: read from the page, checked against #18098 and #26822. */
const PROBE = `(() => {
  const r = (e) => { if (!e) return null; const b = e.getBoundingClientRect(); return { top: Math.round(b.top), bottom: Math.round(b.bottom), left: Math.round(b.left), right: Math.round(b.right), h: Math.round(b.height) }; };
  const msgs = document.querySelector('.th .msgs');
  const foot = document.querySelector('.th > .th-foot');
  const sec = document.querySelector('.th .th-qnext');
  const tray = document.querySelector('.th-foot .tray');
  const head = sec?.querySelector('.th-qnext-h') ?? null;
  const trayHead = tray?.querySelector('.tray-h') ?? null;
  const list = sec?.querySelector('.th-qnext-l') ?? null;
  const live = [...(msgs?.children ?? [])].filter((e) => e.matches('.live')).pop() ?? null;
  const rows = sec ? [...sec.querySelectorAll('.th-qnext-l > .sys')] : [];
  const cs = (e) => (e ? getComputedStyle(e) : null);
  const probe = document.createElement('span');
  probe.style.color = 'var(--text-2)';
  // Inside the thread, where the theme's tokens are set (on the body they read as the browser's own colours).
  (document.querySelector('.th') ?? document.body).append(probe);
  const text2 = getComputedStyle(probe).color;
  probe.style.color = 'var(--text)';
  const text = getComputedStyle(probe).color;
  probe.remove();
  const rowsOut = rows.map((e) => ({
    q: e.dataset.q ?? null, k: e.dataset.k ?? null, wait: e.hasAttribute('data-q-wait'), open: e.hasAttribute('data-open'), rect: r(e),
    who: cs(e.querySelector('.sys-who'))?.color ?? null, label: e.querySelector('.sys-btn')?.getAttribute('aria-label') ?? e.querySelector('h3.sr')?.textContent ?? null,
    tap: Math.round(e.querySelector('.sys-btn')?.getBoundingClientRect().height ?? 0), marginTop: cs(e).marginTop,
    tag: cs(e.querySelector('.sys-tag'))?.color ?? null, agent: e.classList.contains('sys-ag'),
    // The row's trailing controls: Remove (×) and the chevron (›), the chevron last in the row's line (#18098 item 4).
    rm: r(e.querySelector(':scope > .sys-h > .sys-go[aria-label="Remove from queue"]')), chv: r(e.querySelector(':scope > .sys-h > .sys-chv')),
    line: r(e.querySelector(':scope > .sys-h')), chvLast: !!e.querySelector(':scope > .sys-h')?.lastElementChild?.matches('.sys-chv'),
    chvInFold: !!e.querySelector('.sys-btn .chv'),
  }));
  const overlaps = rowsOut.slice(1).filter((x, i) => x.rect.top < rowsOut[i].rect.bottom - 0.5).length;
  const delivered = [...(msgs?.querySelectorAll(':scope > .sys[data-k]') ?? [])].map((e) => ({ k: e.dataset.k, wait: e.hasAttribute('data-q-wait'), who: cs(e.querySelector('.sys-who'))?.color ?? null }));
  const line = (e) => (e ? cs(e).borderTopWidth + ' ' + cs(e).borderTopStyle + ' ' + cs(e).borderTopColor : null);
  const chev = (h) => r(h?.querySelector('.chv') ?? null);
  const cmp = document.querySelector('.th .cmp');
  return {
    vw: innerWidth, vh: innerHeight, coarse: matchMedia('(pointer: coarse)').matches, text, text2,
    live: r(live), liveText: live?.textContent?.replace(/\\s+/g, ' ').trim().slice(0, 80) ?? null,
    msgsBottom: r(msgs)?.bottom ?? null, msgsH: r(msgs)?.h ?? null, foot: r(foot),
    section: r(sec), sectionLabel: sec?.getAttribute('aria-label') ?? null, inFoot: !!sec?.closest('.th > .th-foot'), inMsgs: !!sec?.closest('.msgs'),
    open: !!sec?.hasAttribute('data-open'),
    head: r(head), headTag: head?.tagName ?? null, expanded: head?.getAttribute('aria-expanded') ?? null, controls: head?.getAttribute('aria-controls') ?? null,
    header: head?.textContent?.replace(/\\s+/g, ' ').trim() ?? null, headColor: cs(head)?.color ?? null, headIcons: head ? head.querySelectorAll('.ic').length : 0, chev: chev(head),
    border: line(sec), trayBorder: line(tray), tray: r(tray), trayHead: r(trayHead), trayChev: chev(trayHead), trayLine: trayHead?.textContent?.replace(/\\s+/g, ' ').trim() ?? null,
    trayAfter: !!(sec && tray && sec.nextElementSibling === tray),
    list: list ? { ...r(list), scroll: list.scrollHeight - list.clientHeight, maxHeight: cs(list).maxHeight, overflowY: cs(list).overflowY } : null,
    // Live regions in the foot (ui-sdk keeps those live behind a modal); an open row's own content may carry a plain
    // role (a table's region, a code group, an image), which is not one (review M2). The section's own chrome: none.
    footRoles: document.querySelectorAll('.th-foot :is([aria-live],[role=status],[role=alert],[role=log],[role=marquee],[role=timer])').length,
    chromeRoles: [sec, head, list, sec?.querySelector('.th-qnext-t')].filter((e) => e && (e.hasAttribute('role') || e.hasAttribute('aria-live'))).length,
    trayList: (() => { const l = tray?.querySelector('.tray-l'); return l ? { ...r(l), maxHeight: cs(l).maxHeight } : null; })(),
    trayOpen: !!tray?.hasAttribute('data-open'),
    focus: (() => {
      const a = document.activeElement;
      if (!a || !sec?.contains(a) || a === head) return a === head ? { head: true, visible: a.matches(':focus-visible') } : null;
      const b = r(a), l = r(list);
      return { tag: a.tagName, cls: a.className, visible: a.matches(':focus-visible'), offset: cs(a).outlineOffset, outline: cs(a).outlineStyle + ' ' + cs(a).outlineWidth, rect: b, inList: !!list?.contains(a), clipped: !!l && (b.top < l.top || b.bottom > l.bottom || b.left < l.left || b.right > l.right) };
    })(),
    composer: r(cmp),
    dataKInSection: sec ? sec.querySelectorAll('[data-k]').length : 0, rows: rowsOut, overlaps,
    hScroll: msgs ? msgs.scrollWidth - msgs.clientWidth : null, docHScroll: document.documentElement.scrollWidth - innerWidth,
    delivered,
  };
})()`;

async function shoot(name, check) {
  await toEnd();
  await sleep(400);
  const said = await app.run(PROBE);
  const { data } = await app.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  writeFileSync(join(OUT, `${name}.png`), Buffer.from(data, "base64"));
  manifest.shots.push({ name: `${name}.png`, ...said });
  console.log(`shot ${name}.png ${J({ section: said.section, header: said.header, open: said.open, border: said.border, tray: said.trayLine, trayBorder: said.trayBorder, rows: said.rows.map((x) => [x.label, x.wait, x.open, x.rect?.h, x.tap]), overlaps: said.overlaps, hScroll: said.hScroll })}`);
  for (const f of check(said)) {
    manifest.fails.push(`${name}: ${f}`);
    console.log(`FAIL ${name}: ${f}`);
  }
}

const ONE_LINE = /^1px solid /;
const NO_LINE = /^0px /;

/** What #18098 and #26822 ask of a shot with `n` rows waiting for the next turn, folded or `open`, the group (`tray`) below. */
const waitingChecks = (n, f, { open = false, tray: wantTray = false } = {}) => (s) => {
  const out = [];
  // "auto": play A asks for no group, but the live-work turn may leave one running beside it (a valid state, Queued
  // above the group): then the group's hairline rules hold as in play B. `true`: the group must be there.
  const tray = wantTray === "auto" ? !!s.tray : wantTray;
  if (!s.section) return ["no .th-qnext"];
  if (!s.inFoot || s.inMsgs) out.push(`the section is not in the foot (inFoot ${s.inFoot}, inMsgs ${s.inMsgs})`);
  if (s.sectionLabel !== "Queued") out.push(`section label ${s.sectionLabel}`);
  // One disclosure button: the chevron alone, "Queued" and the count, always.
  if (s.headTag !== "BUTTON") out.push(`the line is a ${s.headTag}, not a button`);
  if (s.header !== `Queued ${n}`) out.push(`header ${J(s.header)}, not "Queued ${n}"`);
  if (s.headIcons !== 1) out.push(`${s.headIcons} icons on the line`);
  if (s.headColor !== s.text2 && s.headColor !== s.text) out.push(`line colour ${s.headColor}`);
  if (s.expanded !== String(open) || s.open !== open) out.push(`expanded ${s.expanded} / data-open ${s.open}, wanted ${open}`);
  if (open && !s.controls) out.push("open with no aria-controls");
  const want = f.finger || f.name === "phone" ? 44 : 32;
  if (s.head && s.head.h !== want) out.push(`line ${s.head.h}px, not ${want}`);
  // The hairline: the section's own top line always; the group's none while the section is folded, its own once open.
  if (!ONE_LINE.test(s.border ?? "")) out.push(`section top ${s.border}`);
  if (tray) {
    if (!s.tray) out.push("no background group");
    else {
      if (!s.trayAfter) out.push("the group is not directly after the section");
      if (open && !ONE_LINE.test(s.trayBorder ?? "")) out.push(`open: the group's top ${s.trayBorder}, wanted one hairline`);
      if (!open && !NO_LINE.test(s.trayBorder ?? "")) out.push(`folded: the group's top ${s.trayBorder}, wanted none (one hairline over both)`);
      if (s.trayHead && s.head && s.trayHead.h !== s.head.h) out.push(`line heights ${s.head.h} vs group ${s.trayHead.h}`);
      if (s.chev && s.trayChev && s.chev.left !== s.trayChev.left) out.push(`chevrons ${s.chev.left} vs group ${s.trayChev.left}`);
      if (s.section.bottom > s.tray.top + 1) out.push(`the section overlaps the group (${s.section.bottom} > ${s.tray.top})`);
    }
  } else if (s.tray && wantTray !== "auto") out.push(`a background group: ${s.trayLine}`);
  if (s.msgsBottom !== null && s.section.top < s.msgsBottom - 1) out.push(`the section is over the flow (${s.section.top} < ${s.msgsBottom})`);
  if (s.live && s.live.bottom > s.section.top + 1) out.push(`the live line is not above the section (${s.live.bottom} > ${s.section.top})`);
  if (s.footRoles) out.push(`${s.footRoles} live regions in the foot`);
  if (s.chromeRoles) out.push(`${s.chromeRoles} [role]/[aria-live] on the section's own chrome`);
  if (s.dataKInSection) out.push(`${s.dataKInSection} data-k in the section`);
  if (s.rows.length !== (open ? n : 0)) out.push(`${s.rows.length} rows drawn, not ${open ? n : 0}`);
  if (open && (!s.list || s.list.overflowY !== "auto")) out.push(`the open list does not scroll inside itself: ${J(s.list)}`);
  if (s.overlaps) out.push(`${s.overlaps} rows overlap`);
  // The agent's row (→ × ›) and the hub's (× ›) side by side: their × and › in the same columns, to 1px.
  for (let i = 1; i < s.rows.length; i++) {
    const [a, b] = [s.rows[i - 1], s.rows[i]];
    if (a.agent === b.agent) continue;
    for (const k of ["rm", "chv"])
      if (a[k] && b[k] && (Math.abs(a[k].left - b[k].left) > 1 || Math.abs(a[k].right - b[k].right) > 1))
        out.push(`${k === "rm" ? "×" : "›"} columns ${a.q} ${a[k].left}-${a[k].right} vs ${b.q} ${b[k].left}-${b[k].right}`);
  }
  for (const x of s.rows) {
    if (!x.wait) out.push(`row ${x.q} not data-q-wait`);
    if (x.k) out.push(`row ${x.q} carries data-k`);
    if (!/^Queued /.test(x.label ?? "")) out.push(`row ${x.q} label ${x.label}`);
    if (x.who && !x.open && x.who !== s.text2) out.push(`row ${x.q} name ${x.who}, not --text-2 ${s.text2}`);
    if (x.who && x.open && x.who !== s.text) out.push(`open row ${x.q} name ${x.who}, not --text ${s.text}`);
    // Its tag as its name (M4): --text-2 folded, --text open.
    if (x.tag && !x.open && x.tag !== s.text2) out.push(`row ${x.q} tag ${x.tag}, not --text-2 ${s.text2}`);
    if (x.tag && x.open && x.tag !== s.text) out.push(`open row ${x.q} tag ${x.tag}, not --text ${s.text}`);
    // The chevron ends the row, outside the fold, flush with the line's end (where the time hides too).
    if (x.chvInFold) out.push(`row ${x.q}: a chevron inside the fold`);
    if (x.chv && !x.chvLast) out.push(`row ${x.q}: the chevron is not last in the row`);
    if (x.chv && x.line && Math.abs(x.chv.right - x.line.right) > 1) out.push(`row ${x.q}: the chevron ends at ${x.chv.right}, not the line's end ${x.line.right}`);
    if (f.finger && x.tap < 44) out.push(`row ${x.q} tap ${x.tap}px < 44`);
  }
  if (s.composer && s.composer.bottom > s.vh + 1) out.push(`the composer is pushed off the screen (${s.composer.bottom} > ${s.vh})`);
  if (s.hScroll > 0 || s.docHScroll > 0) out.push(`horizontal overflow ${s.hScroll}/${s.docHScroll}`);
  return out;
};

/** Opens or folds the section by its own line, as a press does, and waits for it. */
const setQueued = async (open) => {
  await app.run(`(() => { const h = document.querySelector('.th .th-qnext-h'); if (h && h.getAttribute('aria-expanded') !== ${J(String(open))}) h.click(); return true; })()`);
  await app.until(`document.querySelector('.th .th-qnext-h')?.getAttribute('aria-expanded') === ${J(String(open))}`, 5_000);
};
/** Opens the queued agent row, as a press on its line does. */
const openAgentRow = async () => {
  await app.run(`(() => { const b = document.querySelector('.th .th-qnext .sys-ag .sys-btn'); b?.click(); return !!b; })()`);
  await app.until(`!!document.querySelector('.th .th-qnext .sys-ag[data-open]')`, 5_000);
};
/** A step of a play that may time out on a slow seed: said as a note, never stopping the frames after it (review M5). */
const tryStep = async (tag, what, fn) => {
  try {
    await fn();
    return true;
  } catch (e) {
    manifest.notes.push(`${tag("")}: ${what}: ${String(e?.message ?? e).slice(0, 200)}`);
    return false;
  }
};
/** Tab, as a person presses it (a real key: the ring is :focus-visible's). */
const pressTab = async () => {
  for (const type of ["keyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
};
/** The section's line focused, then Tab: the first row's own button takes the focus, whole inside the list (review P2-1). */
const tabToFirstRow = async () => {
  await app.run(`(() => { document.querySelector('.th .th-qnext-h')?.focus(); return true; })()`);
  await pressTab();
  await app.until(`!!document.activeElement?.closest?.('.th .th-qnext-l')`, 3_000);
};
const focusChecks = (s) => {
  const out = [];
  const x = s.focus;
  if (!x || !x.inList) return [`the focus is not on a row in the list: ${J(x)}`];
  if (!x.visible) out.push("the focused row's button is not :focus-visible");
  if (x.offset !== "-2px") out.push(`its ring's offset ${x.offset}, not -2px (drawn inside, never cut)`);
  // The app draws no focus ring anywhere (owner 2026-12-15, design/no-focus-outline.css, `!important`): the focus is
  // the row's own, whole inside the list, and nothing is outlined.
  if (!/^none /.test(x.outline)) out.push(`a ring is drawn (${x.outline}); the app draws none (no-focus-outline.css)`);
  if (x.clipped) out.push(`the focused button reaches past the list's edge: ${J(x.rect)}`);
  return out;
};
/** Queued and the group both open: the foot shares its room (review P2-2). */
const bothOpenChecks = (f) => (s) => {
  const out = [];
  const cap = f.finger || f.name === "phone" ? 154 : 132;
  if (!s.open || !s.trayOpen) out.push(`not both open (queued ${s.open}, group ${s.trayOpen})`);
  for (const [name, l] of [["queued", s.list], ["group", s.trayList]]) {
    const m = parseFloat(l?.maxHeight ?? "NaN");
    if (!(m <= cap)) out.push(`${name} list max-height ${l?.maxHeight}, wanted <= ${cap}px`);
  }
  if (!(s.msgsH > 0)) out.push(`the transcript is crushed: ${s.msgsH}px`);
  if (!s.composer) out.push("no composer");
  else if (s.composer.bottom > s.vh + 1) out.push(`the composer is off the screen (${s.composer.bottom} > ${s.vh})`);
  return out;
};
/** The section's line focused and the whole queue taken off it: the composer takes the focus, never the page (P2-3). */
async function drainWithFocusOnLine(T, name) {
  await app.run(`(() => { document.querySelector('.th .th-qnext-h')?.focus(); return true; })()`);
  const before = await app.run(`document.activeElement?.className ?? null`);
  const ids = await app.run(`(__pill.the().row('thread', ${J(T)})?.queued ?? []).map((q) => q.id)`);
  for (const id of ids) await app.run(`__pill.the().send("thread.queued_cancel", { thread: ${J(T)}, message: ${J(id)} }).answer`);
  const gone = await app.until(`!document.querySelector('.th .th-qnext')`, 15_000).then(() => true, () => false);
  await sleep(300);
  const at = await app.run(`(() => { const a = document.activeElement; return { tag: a?.tagName ?? null, id: a?.id ?? null, composer: !!a?.closest?.('.cmp'), body: a === document.body }; })()`);
  const fails = [];
  if (!/th-qnext-h/.test(before ?? "")) fails.push(`the line never took the focus (${before})`);
  if (!gone) fails.push(`the section never went after cancelling ${ids.length}`);
  if (!at.composer) fails.push(`the focus went to ${J(at)}, not the composer`);
  manifest.shots.push({ name: `${name} (focus hand-off, no picture)`, cancelled: ids.length, before, after: at });
  console.log(`check ${name} ${J({ cancelled: ids.length, before, after: at })}`);
  for (const m of fails) {
    manifest.fails.push(`${name}: ${m}`);
    console.log(`FAIL ${name}: ${m}`);
  }
}

/** The other thread's message and the thread's own hub template, queued for the next turn of `T`. */
const queueTwo = async (T, tag, shootOne) => {
  const a = cmd(app.hub, "thread.send", { thread: T, text: AGENT_TEXT }, PEER);
  if (a.ok === false) manifest.notes.push(`${tag("")}: the agent's message was refused: ${a.refused}`);
  const one = await app.until(`(document.querySelector('.th .th-qnext-n')?.textContent ?? '') === '1'`, 10_000).then(
    () => true,
    () => false,
  );
  if (!one) manifest.notes.push(`${tag("")}: the first queued row never came`);
  else if (shootOne) await shootOne();
  const s = cmd(app.hub, "thread.send", { thread: T, text: SYS_TEXT }, T);
  if (s.ok === false) manifest.notes.push(`${tag("")}: the self-sent template was refused: ${s.refused}`);
  return app.until(`(document.querySelector('.th .th-qnext-n')?.textContent ?? '') === '2'`, 10_000).then(
    () => true,
    () => false,
  );
};

// Hard fails (M5) for one sighting of the handoff: the row the running turn took is never drawn waiting; and a row still
// waiting never bounces into the flow (only a thread waiting for a slot, `queued`, draws it there) before the beat
// between turns has passed (`TURN_HANDOFF_MS` from the first `warm` sighting), a sighting before the turn ended (`at`
// null) included. A hub slower than the beat to start the next turn lets the rows settle back into the flow by design
// (spec 3b): a sighting past the beat is noted, never failed. `late` (the thread was `warm` before the watch went in):
// `at` reads short, so a bounce is noted, never failed, unless it is past the beat even so.
const pastBeat = (x) => x.at !== null && x.at !== undefined && x.at > TURN_HANDOFF_MS;
const handoffVerdict = (x, late) => {
  const id = (x.q ?? "").slice(3);
  if (x.running && x.taking && id === x.taking && x.wait) return { fail: `the taken row ${x.q} drawn data-q-wait`, note: null };
  const bounced = x.wait && !x.running && x.state !== "queued";
  if (!bounced) return { fail: null, note: null };
  const none = x.at === null || x.at === undefined;
  const when = none ? (late ? "with no warm seen" : "before the turn ended") : `${x.at}ms after ${late ? "the watch went in" : "warm"}`;
  const row = `waiting row ${x.q} in the flow ${when} (state ${x.state})`;
  if (pastBeat(x)) return { fail: null, note: `${row}, past the ${TURN_HANDOFF_MS}ms beat: settled by design` };
  if (late) return { fail: null, note: `${row}: the turn ended before the watch went in, the beat not judged` };
  return { fail: `waiting row ${x.q} bounced into the flow ${when} (state ${x.state})`, note: null };
};

for (const f of FRAMES) {
  for (const [mode, look] of MODES) {
    if (ONLY.length && !ONLY.includes(`${f.name}-${look}`)) continue;
    const tag = (s) => `${f.name}-${look}-${s}`;

    // (A) Queued alone: a turn of live work, no background group.
    const T = await newThread(`Release prep ${f.name} ${look}`);
    await open(f, mode, T);
    const sent = await app.run(`__pill.the().send("thread.send", { thread: ${J(T)}, text: ${J(LIVE_ASK)} }).answer`);
    if (!sent.ok) throw new Error(J(sent));
    // Its turn streams: live work at the end.
    await app.until(`__pill.the().row('thread', ${J(T)})?.state === 'running' && !!document.querySelector('.th .msgs > .live')`, 30_000);
    await sleep(1200);
    const two = await queueTwo(T, tag, () => shoot(tag("a1-queued-1-folded"), waitingChecks(1, f, { tray: "auto" })));
    if (two) {
      await shoot(tag("a2-queued-2-folded"), waitingChecks(2, f, { tray: "auto" }));
      await setQueued(true);
      await shoot(tag("a3-queued-2-open"), waitingChecks(2, f, { open: true, tray: "auto" }));
      await openAgentRow();
      await shoot(tag("a4-queued-2-open-agent"), waitingChecks(2, f, { open: true, tray: "auto" }));
    } else manifest.notes.push(`${tag("")}: the second queued row never came`);
    // The turn ends (LIVE_HOLD_MS) and the next takes the head of the queue (the hub hands a turn only its head): the
    // agent's message leaves the section, drawn above the live end as its copy will be (never marked waiting while a
    // turn holds it), and the hub's line waits on in the foot, alone (Queued 1). Watched as it happens, then shot once
    // it settles, folded (the section folds again whenever it empties) and opened.
    // Each sighting is stamped (`at`, ms since the thread was first seen `warm`, the turn ended with more queued; null
    // before it): the row watch stamps the first warm sighting as it comes, whether or not the flow moved then.
    // `late`: the thread was already `warm` as the watch went in (a slow host, LIVE_HOLD_MS out before it): the row watch
    // calls back at once for a row it holds, so `warmAt` is when the watch went in, not when the turn ended, and every
    // `at` reads short; the beat is not judged then (`handoffVerdict`).
    const late = await app.run(`(() => {
      const seen = (window.__qnextSeen = []);
      const late = __pill.the().row('thread', ${J(T)})?.state === 'warm';
      let warmAt = null;
      const mark = (row) => {
        if (warmAt === null && row?.state === 'warm') warmAt = performance.now();
      };
      const look = () => {
        const row = __pill.the().row('thread', ${J(T)});
        mark(row);
        const at = warmAt === null ? null : Math.round(performance.now() - warmAt);
        for (const e of document.querySelectorAll('.th .msgs > .sys[data-q]')) seen.push({ q: e.dataset.q, wait: e.hasAttribute('data-q-wait'), state: row?.state ?? null, running: row?.state === 'running', taking: row?.turn_message ?? null, at });
      };
      window.__qnextObs?.disconnect();
      window.__qnextStopRow?.();
      window.__qnextStopRow = __pill.the().watchRow('thread', ${J(T)}, mark);
      window.__qnextObs = new MutationObserver(look);
      window.__qnextObs.observe(document.querySelector('.th .msgs'), { childList: true, subtree: true, attributes: true, attributeFilter: ['data-q', 'data-q-wait'] });
      return late;
    })()`);
    if (late) manifest.notes.push(`${tag("handoff")}: the turn had ended (warm) before the watch went in: \`at\` reads from the watch, the beat not judged`);
    await app.until(`(document.querySelector('.th .th-qnext-n')?.textContent ?? '') !== '2'`, 90_000).catch(() => manifest.notes.push(`${tag("")}: Queued never left 2`));
    await sleep(1500);
    const seen = await app.run(`(() => { window.__qnextObs?.disconnect(); window.__qnextStopRow?.(); window.__qnextStopRow = null; return window.__qnextSeen ?? []; })()`);
    // One per row and moment of the play (`at` left out, else every sighting is its own), at its first sighting: `at`
    // only grows, so a row that bounced inside the beat and stayed past it is still read inside it, and one that bounced
    // before warm (`at` null) is read there, never waived by a later sighting past the beat.
    const first = new Map();
    for (const x of seen) {
      const k = J({ ...x, at: undefined });
      if (!first.has(k)) first.set(k, x);
    }
    const uniq = [...first.values()];
    manifest.notes.push(`${tag("")}: handoff rows seen above the live end: ${J(uniq.slice(0, 12))}`);
    for (const x of uniq) {
      const { fail, note } = handoffVerdict(x, late);
      if (note) manifest.notes.push(`${tag("handoff")}: ${note}`);
      if (!fail) continue;
      manifest.fails.push(`${tag("handoff")}: ${fail}`);
      console.log(`FAIL ${tag("handoff")}: ${fail}`);
    }
    const handed = async (name, open) =>
      shoot(tag(name), (x) => {
        const out = [];
        for (const d of x.delivered) {
          if (d.wait) out.push(`delivered ${d.k} still data-q-wait`);
          if (d.who && d.who !== x.text) out.push(`delivered ${d.k} name ${d.who}, not --text`);
        }
        // What is left waiting: the hub's line alone, when a turn still runs (else it is in the flow, no section).
        const n = Number((x.header ?? "").replace(/\D+/g, "")) || 0;
        if (x.section && n !== 1) out.push(`${x.header}: not one left waiting`);
        if (x.section) out.push(...waitingChecks(n, f, { open, tray: "auto" })(x).filter((m) => !/^no live line/.test(m)));
        return out;
      });
    const left = await app.run(`!!document.querySelector('.th .th-qnext')`);
    if (left) {
      await setQueued(false).catch(() => {});
      await handed("a5-next-turn-queued-1-folded", false);
      await setQueued(true).catch(() => manifest.notes.push(`${tag("")}: Queued 1 did not open`));
      await handed("a6-next-turn-queued-1-open", true);
    } else {
      manifest.notes.push(`${tag("")}: the next turn took the hub's line too before the shot: none left waiting`);
      await handed("a5-next-turn-none-left", false);
    }

    // (B) Queued above the background group, under one hairline.
    const B = await newThread(`Background wait ${f.name} ${look}`);
    await open(f, mode, B);
    const bsent = await app.run(`__pill.the().send("thread.send", { thread: ${J(B)}, text: ${J(BG_ASK)} }).answer`);
    if (!bsent.ok) throw new Error(J(bsent));
    await app.until(`(document.querySelector('.th-foot .tray .tray-n')?.textContent.trim() ?? '') === 'Waiting on 2 in the background'`, 30_000).catch(() =>
      manifest.notes.push(`${tag("")}: never 'Waiting on 2 in the background'`),
    );
    const btwo = await queueTwo(B, tag, null);
    if (btwo) {
      await shoot(tag("b1-queued-2-tray-folded"), waitingChecks(2, f, { tray: true }));
      if (await tryStep(tag, "Queued did not open", () => setQueued(true))) {
        await shoot(tag("b2-queued-2-open-tray"), waitingChecks(2, f, { open: true, tray: true }));
        // Tab from the line onto the first row: its ring whole inside the scrolling list.
        if (await tryStep(tag, "Tab never reached a row", tabToFirstRow)) {
          await shoot(tag("b2t-queued-2-open-tray-tab-focus"), (x) => [...waitingChecks(2, f, { open: true, tray: true })(x), ...focusChecks(x)]);
        }
        if (await tryStep(tag, "the agent's row did not open", openAgentRow)) {
          await shoot(tag("b3-queued-2-open-agent-tray"), waitingChecks(2, f, { open: true, tray: true }));
        }
        // The group opened too: both lists share the foot, the transcript and the composer keep their room.
        const groupOpen = await tryStep(tag, "the group did not open", async () => {
          await app.run(`(() => { const h = document.querySelector('.th-foot .tray .tray-h'); if (h?.getAttribute('aria-expanded') !== 'true') h?.click(); return true; })()`);
          await app.until(`document.querySelector('.th-foot .tray')?.hasAttribute('data-open') === true`, 5_000);
        });
        if (groupOpen) {
          await shoot(tag("b5-queued-2-and-tray-both-open"), (x) => [...waitingChecks(2, f, { open: true, tray: true })(x), ...bothOpenChecks(f)(x)]);
          await app.run(`(() => { const h = document.querySelector('.th-foot .tray .tray-h'); if (h?.getAttribute('aria-expanded') === 'true') h.click(); return true; })()`);
        }
        if (await tryStep(tag, "Queued did not fold", () => setQueued(false))) {
          await shoot(tag("b4-queued-2-folded-again-tray"), waitingChecks(2, f, { tray: true }));
        }
      }
      // Last: the line focused while the whole queue is taken off it (the section goes with the focus in it).
      await drainWithFocusOnLine(B, tag("b6-focus-handoff-on-drain"));
    } else manifest.notes.push(`${tag("")}: two rows never queued beside the background group`);
  }
}

writeFileSync(join(OUT, "manifest.json"), J(manifest, null, 2));
console.log(`shots ${manifest.shots.length}, fails ${manifest.fails.length}, notes ${J(manifest.notes)}`);
await app.close?.();
process.exit(manifest.fails.length ? 1 : 0);
