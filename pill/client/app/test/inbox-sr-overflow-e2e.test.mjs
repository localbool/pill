// The Inbox runs nothing sideways when a fresh notice's or an ask's hidden screen-reader words stand at the end of a
// long line it cuts (itm_01MAD6GRTMFQCXKPPY37XC44KN), in a real browser against a real hub. A fresh notice's title
// ends in `<span class="sr">, new</span>`, and so does a fresh ask's. Each is absolutely placed: left at its place in
// the line it stood at the end of the whole uncut title (2589px in a 1122px pane) and the pane scrolled sideways under
// a trackpad or a finger. Measured, never masked: an element's scrollWidth counts what overflows it whether it clips or
// not, and the pane is scrolled sideways by hand (it must stay at 0).
//
// Each width the spec names: the desktop at 1440x900 (a mouse; Ink and Paper, left to right and right to left), an
// iPad in landscape (1376x1032) and in portrait (834x1194) and a phone (390x844) under a finger, Ink and Paper. On the
// phone a row is also held mid-swipe (`[data-sw]`, its title cut to one line). Every fresh row is posted just before
// the Inbox opens, so its `, new` is drawn. With INBOX_SR_SHOTS=<folder> each case's picture is kept there. INBOX_SR_DIST
// serves another build (the control run, origin/main's CSS, which must fail here). Each case's numbers are printed on
// one `INBOX_SR_MATRIX <json>` line.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, rows, seedDeliverables } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const SHOTS = process.env.INBOX_SR_SHOTS ? resolve(process.env.INBOX_SR_SHOTS) : null;
const DIST = process.env.INBOX_SR_DIST ? resolve(process.env.INBOX_SR_DIST) : "";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const made = (o) => o?.result?.output?.row?.id ?? o?.output?.row?.id ?? o?.result?.row?.id ?? o?.row?.id ?? null;

const FINGER = [
  { name: "hover", value: "none" },
  { name: "pointer", value: "coarse" },
  { name: "any-hover", value: "none" },
  { name: "any-pointer", value: "coarse" },
];
const MOUSE = [
  { name: "hover", value: "hover" },
  { name: "pointer", value: "fine" },
  { name: "any-hover", value: "hover" },
  { name: "any-pointer", value: "fine" },
];
const MOUSE_CHROME = ["--blink-settings=primaryPointerType=4,availablePointerTypes=4,primaryHoverType=2,availableHoverTypes=2"];

const DEVICES = [
  { name: "desktop", width: 1440, height: 900, mobile: false, touch: false, media: MOUSE, chrome: MOUSE_CHROME, dirs: ["ltr", "rtl"] },
  { name: "ipad-landscape", width: 1376, height: 1032, mobile: false, touch: true, media: FINGER, chrome: [], dirs: ["ltr"] },
  { name: "ipad-portrait", width: 834, height: 1194, mobile: false, touch: true, media: FINGER, chrome: [], dirs: ["ltr"] },
  { name: "phone", width: 390, height: 844, mobile: true, touch: true, media: FINGER, chrome: [], dirs: ["ltr", "rtl"] },
];
const THEMES = [
  ["ink", "dark"],
  ["paper", "light"],
];

// Over 160 characters each, one line of words with no break in it, as the live notices were.
const longTitle = (tag, n) =>
  `Nightly export ${n} for ${tag}: every shard of the cold-storage migration in the second region finished overnight and the restore drill read back all twelve tables, newest first, with no gaps and no retries at all`;
const PREVIEW =
  "What changed: exports are written to the new bucket first, the old bucket stays read-only for ninety days, and restores read from either, newest first. Nothing else to do; the run log has the slow shards and the timings for each region.";

// An agent's ask says what it is about for someone not in the loop (the hub refuses one without).
const CONTEXT = "The launch page goes live with the 4.2 release. Three hero headlines were drafted; the press kit and the page must use the same one, so the team waits on this pick before the embargo lifts.";

/** Once per app: the file a notice delivers (its attachment pill), and the project the fresh rows go in. */
function seedOnce(app) {
  const hub = app.hub;
  const files = seedDeliverables(hub);
  const harbor = rows(hub, "project").find((p) => p.name === "Harbor launch")?.id;
  assert.ok(harbor, "the lean seed's Harbor launch");
  const title = "Hero copy review";
  const thread = made(cmd(hub, "thread.create", { project: harbor, title, harness: "claude-code" })) ?? rows(hub, "thread").find((t) => t.title === title)?.id;
  assert.ok(thread, "a thread in Harbor launch");
  // One open ask every case's fresh ask looks like: no row says so (the `Similar ask` cue left, owner, 23 Dec 2026).
  cmd(hub, "ask.raise", { thread, title: "Launch page hero headline for the press kit", context: CONTEXT, parts: [{ kind: "text", question: "Which launch page hero headline goes in the press kit?" }] }, thread);
  return { harbor, thread, files };
}

/** Fresh rows for one case, posted after the Inbox was last looked at (so each `, new` is drawn). */
function seedFresh(app, s, tag) {
  const hub = app.hub;
  const post = (text, key, project = s.harbor, thread = s.thread) => {
    cmd(hub, "notice.post", { ...(project ? { project } : {}), thread, text, key }, thread);
    const n = rows(hub, "notice").find((x) => x.key === key) ?? rows(hub, "notice").find((x) => x.text === text);
    assert.ok(n, `${key} posted`);
    return n.id;
  };
  const plain = post(longTitle(tag, 1), `sr-${tag}-plain`);
  const preview = post(`${longTitle(tag, 2)}\n\n${PREVIEW}`, `sr-${tag}-pv`);
  // A notice pins files of its own project alone: posted in the file's project and thread.
  const filed = post(`${longTitle(tag, 3)}\n\n${PREVIEW}`, `sr-${tag}-file`, s.files.project, s.files.thread);
  cmd(hub, "deliverable.pin", { notice: filed, deliverables: [{ deliverable: s.files.deliverable, revision: s.files.head }] });
  // An ask worded like the seed's two hero-headline asks, its title long too.
  const askTitle = `Launch page hero headline (${tag}): pick the hero headline the launch page uses above the fold on the desktop, the tablet and the phone alike, before the press embargo lifts`;
  cmd(hub, "ask.raise", { thread: s.thread, title: askTitle, context: CONTEXT, blocking: true, parts: [{ kind: "text", question: "Which launch page hero headline should we use?" }] }, s.thread);
  return { plain, preview, filed, askTitle };
}

const go = (app) => app.run(`(window.__pill.go({ project: null, screen: { kind: "needs" } }), true)`);

/** Every "Show N more" in the list, pressed until none is left (the phone's `.mbi-more` too). */
const SHOW_ALL = `(async () => { for (let i = 0; i < 12; i++) { const b = document.querySelector('.main.akn .lk.sa, .main.akn .mbi-more'); if (!b) return i; b.click(); await new Promise((r) => setTimeout(r, 250)); } return 12; })()`;

/**
 * The Inbox measured. `boxes`: each element the spec names, its scrollWidth against its clientWidth (an overflow it
 * clips is still counted). `hidden`: every `.sr`/`.u-sr` in the pane, its box against the pane's. `scroll`: the pane
 * scrolled sideways by hand both ways (it must stay at 0). `pad`: the pane's own two side paddings.
 */
const MEASURE = `(() => {
  const pane = document.querySelector('.main.akn');
  if (!pane) return { error: 'no .main.akn' };
  const pr = pane.getBoundingClientRect();
  const cs = getComputedStyle(pane);
  const SEL = ['.akn-l', 'li.akno', 'li.akno > .akno-face', '.akno-w', 'li.akr', '.mbi-r', '.mbi-r > .mbi-face', '.mbi-r > .mbi-m'];
  const boxes = [];
  for (const sel of SEL) for (const e of pane.querySelectorAll(sel)) boxes.push({ sel, sw: e.scrollWidth, cw: e.clientWidth, sw_sel: e.matches('[data-sw]') || !!e.closest('[data-sw]'), notice: !!e.closest('.mbi-no') });
  // Each box's own designed hang, never more (the same on origin/main; the leak there was 725 to 1122px):
  //   .akn-l  8   its rows hang 8px into the pane's 16px padding (board9c.css \`.al{margin:0 -8px}\`), their hover's room;
  //   .mbi-r  6   an ask's tick, a finger's 44, stands 6px past the row's end so its ring meets the words' edge
  //               (mobile-inbox.css \`margin: 0 -6px 0 4px\`);
  //   .mbi-r 14   a notice's Dismiss: its -4px margin and its ::before's 10px finger target (\`inset: -11px -10px\`),
  //               on its row and on the line 1 (.mbi-m) that holds it.
  // Everything else holds to 0, and the pane itself holds to 0 whatever its boxes hang.
  const HANG = (b) => (b.sel === '.akn-l' ? 8 : b.sel === '.mbi-r' ? (b.notice ? 14 : 6) : b.sel === '.mbi-r > .mbi-m' && b.notice ? 14 : 0);
  const over = boxes.filter((b) => b.sw - b.cw > HANG(b));
  const hidden = [...pane.querySelectorAll('.sr, .u-sr')].map((e) => { const r = e.getBoundingClientRect(); return { cls: e.className, parent: e.parentElement.className, l: Math.round(r.left), r: Math.round(r.right), out: r.left < pr.left - 0.5 || r.right > pr.right + 0.5 }; });
  const tryScroll = (x) => { pane.scrollLeft = x; const got = pane.scrollLeft; pane.scrollLeft = 0; return got; };
  const scroll = { right: tryScroll(100000), left: tryScroll(-100000) };
  const sticky = [...pane.querySelectorAll('*')].filter((e) => getComputedStyle(e).position === 'sticky').length;
  return {
    vw: innerWidth, dir: getComputedStyle(document.documentElement).direction, phone: !!document.querySelector('.phn'),
    pane: { sw: pane.scrollWidth, cw: pane.clientWidth, ox: cs.overflowX, oy: cs.overflowY },
    doc: { sw: document.scrollingElement.scrollWidth, vw: innerWidth },
    pad: { l: cs.paddingLeft, r: cs.paddingRight },
    scroll, sticky,
    counts: { boxes: boxes.length, srNew: pane.querySelectorAll(':is(.akno-t, .mbi-t) > .sr').length, sim: pane.querySelectorAll('.hv-sim').length, att: pane.querySelectorAll('.akno-att, .mbi-att').length, swiped: pane.querySelectorAll('[data-sw]').length },
    maxOver: boxes.reduce((m, b) => Math.max(m, b.sw - b.cw), 0),
    over: over.slice(0, 6),
    hiddenOut: hidden.filter((h) => h.out).slice(0, 6),
  };
})()`;

/** What every case holds, whatever the width. */
function holds(m, tag) {
  assert.ok(!m.error, `${tag}: ${J(m)}`);
  assert.ok(m.pane.sw <= m.pane.cw, `${tag}: the Inbox's pane runs nothing sideways (scrollWidth ${m.pane.sw} > clientWidth ${m.pane.cw}): ${J(m)}`);
  assert.ok(m.doc.sw <= m.doc.vw, `${tag}: nor does the page: ${J(m.doc)}`);
  assert.deepEqual(m.over, [], `${tag}: no row, face or list runs sideways: ${J(m)}`);
  assert.deepEqual(m.hiddenOut, [], `${tag}: every hidden word stands inside the pane: ${J(m)}`);
  assert.ok(m.scroll.right === 0 && m.scroll.left === 0, `${tag}: the pane scrolled sideways by hand stays at 0: ${J(m.scroll)}`);
  assert.equal(m.pane.ox, "hidden", `${tag}: the pane never scrolls sideways`);
  // It still scrolls down (the phone's list scrolls in the pane's own children, as on origin/main).
  if (!m.phone) assert.equal(m.pane.oy, "auto", `${tag}: it still scrolls down`);
  assert.equal(m.pad.l, m.pad.r, `${tag}: the pane's sides even (${m.dir}): ${J(m.pad)}`);
}

async function caseFor(d, s, app, mode, theme, dir, matrix, shots) {
  const tag = `${d.name}-${theme}-${dir}`;
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
  await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col, .main') && __pill.the().status.caughtUp`, 30_000);
  await app.send("Emulation.setEmulatedMedia", { features: d.media });
  await app.run(`(document.documentElement.dir = ${J(dir)}, true)`);
  const fresh = seedFresh(app, s, tag);
  await go(app);
  const rec = { tag };
  if (d.name !== "phone") {
    await app.until(`!!document.querySelector('.main.akn li.akno .akno-t > .sr') && !!document.querySelector('.main.akn li.akr')`, 20_000);
    await sleep(400);
    if (SHOTS) await app.shot(join(SHOTS, `${tag}.png`));
    rec.first = await app.run(MEASURE);
    await app.run(SHOW_ALL);
    await app.until(`!!document.querySelector('.main.akn li.akr .l1 > .sr') && !!document.querySelector('.main.akn li.akno .akno-att')`, 15_000);
    await sleep(300);
    rec.all = await app.run(MEASURE);
    // The pane scrolled to its foot and back: still nothing sideways.
    await app.run(`(document.querySelector('.main.akn').scrollTop = 1e6, true)`);
    await sleep(200);
    rec.foot = await app.run(MEASURE);
    await app.run(`(document.querySelector('.main.akn').scrollTop = 0, true)`);
    matrix.push(rec);
    for (const k of ["first", "all", "foot"]) holds(rec[k], `${tag} ${k}`);
    assert.ok(rec.all.counts.srNew >= 3, `${tag}: the fresh notices' ", new" drawn: ${J(rec.all.counts)}`);
    assert.ok(rec.all.counts.att >= 1, `${tag}: a file in the list: ${J(rec.all.counts)}`);
    for (const k of ["first", "all", "foot"]) assert.equal(rec[k].counts.sim, 0, `${tag} ${k}: no Similar ask cue: ${J(rec[k].counts)}`);
    return;
  }
  // The phone: Asks, then Notices, then a row held mid-swipe.
  await app.until(`!!document.querySelector('.main.mbi #mbi-tab-asks')`, 20_000);
  await app.run(`(document.querySelector('.main.mbi #mbi-tab-asks').click(), true)`);
  await app.until(`!!document.querySelector('.main.mbi .mbi-r .mbi-t > .sr')`, 20_000);
  await sleep(400);
  if (SHOTS) await app.shot(join(SHOTS, `${tag}-asks.png`));
  await app.run(SHOW_ALL);
  await sleep(300);
  rec.asks = await app.run(MEASURE);
  // Held mid-swipe: a real finger's drag to the start, never let go while measured.
  const row = `[...document.querySelectorAll('.main.mbi li.mbi-r')].find((li) => li.querySelector('.mbi-t > .sr'))`;
  await app.run(`(${row}.scrollIntoView({ block: 'center' }), true)`);
  await sleep(200);
  const [x, y] = await app.run(`(() => { const r = ${row}.querySelector('.mbi-face').getBoundingClientRect(); return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)]; })()`);
  const at = Date.now() / 1000;
  const away = dir === "rtl" ? 1 : -1;
  await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y, id: 1 }], timestamp: at });
  for (let i = 1; i <= 6; i++) await app.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + away * i * 14, y, id: 1 }], timestamp: at + i * 0.016 });
  await sleep(250);
  rec.swipe = await app.run(MEASURE);
  rec.swipeHow = rec.swipe.counts.swiped > 0 ? "finger" : "none";
  await app.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [], timestamp: at + 0.3 }).catch(() => app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [], timestamp: at + 0.3 }));
  await sleep(500);
  await app.run(`(document.querySelector('.main.mbi #mbi-tab-notices').click(), true)`);
  await app.until(`!!document.querySelector('.main.mbi .mbi-t > .sr')`, 15_000);
  await app.run(SHOW_ALL);
  await app.until(`!!document.querySelector('.main.mbi .mbi-att')`, 15_000).catch(() => {});
  await app.run(`(document.querySelector('.main.akn').scrollTop = 0, true)`);
  await sleep(400);
  if (SHOTS) await app.shot(join(SHOTS, `${tag}-notices.png`));
  rec.notices = await app.run(MEASURE);
  matrix.push(rec);
  for (const k of ["asks", "swipe", "notices"]) holds(rec[k], `${tag} ${k}`);
  assert.ok(rec.asks.counts.srNew >= 1, `${tag}: a fresh ask's ", new": ${J(rec.asks.counts)}`);
  for (const k of ["asks", "swipe", "notices"]) assert.equal(rec[k].counts.sim, 0, `${tag} ${k}: no Similar ask cue: ${J(rec[k].counts)}`);
  assert.ok(rec.notices.counts.srNew >= 3, `${tag}: the fresh notices' ", new": ${J(rec.notices.counts)}`);
  assert.equal(rec.swipeHow, "finger", `${tag}: a row held mid-swipe ([data-sw]): ${J(rec.swipe.counts)}`);
}

for (const d of DEVICES) {
  test(`the Inbox at ${d.name} (${d.width}x${d.height}, ${d.touch ? "a finger" : "a mouse"}): no hidden word runs it sideways, Ink and Paper, ${d.dirs.join(" and ")}`, { timeout: 900_000 }, async (t) => {
    if (SHOTS) mkdirSync(SHOTS, { recursive: true });
    const matrix = [];
    const app = await openApp({ width: d.width, height: d.height, chrome: d.chrome, ...(DIST ? { dist: DIST } : {}), signal: t.signal });
    try {
      await app.send("Emulation.setDeviceMetricsOverride", { width: d.width, height: d.height, deviceScaleFactor: 0, mobile: d.mobile });
      await app.send("Emulation.setTouchEmulationEnabled", d.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
      const s = seedOnce(app);
      for (const dir of d.dirs) for (const [mode, theme] of THEMES) await caseFor(d, s, app, mode, theme, dir, matrix, SHOTS);
    } finally {
      // The numbers, whatever held: the handoff's matrix, and the control run's proof of what it caught.
      const brief = (m) => m && !m.error && { pane: `${m.pane.sw}/${m.pane.cw}`, maxOver: m.maxOver, hiddenOut: m.hiddenOut.length, scroll: m.scroll, pad: `${m.pad.l}|${m.pad.r}`, counts: m.counts, sticky: m.sticky, ...(m.over.length ? { over: m.over } : {}), ...(m.hiddenOut.length ? { firstOut: m.hiddenOut[0] } : {}) };
      const out = matrix.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === "object" ? brief(v) : v])));
      console.log(`INBOX_SR_MATRIX ${J({ device: d.name, dist: DIST || "dist", cases: out })}`);
      if (SHOTS) writeFileSync(join(SHOTS, `${d.name}-matrix.json`), J(out, null, 2));
      await app.close();
    }
  });
}
