// The desktop's and the tablet's Notices (`desktop-notices.test.mjs`) in a real browser against a real hub: a notice is
// one row on the asks' columns, its title on one line, its file one line, Dismiss beside it and never over it; a plain
// notice opens whole in the shared sheet, 720 wide, and gives the keyboard back; a file opens in Notice Focus. With
// DESKTOP_NOTICES_SHOTS=<folder> it also keeps the pictures the UI Quality Gate's Step 3 looks at (desktop 1440x900,
// tablet 834x1194 and phone 390x844 under a finger, Ink and Paper), and with DESKTOP_NOTICES_B64=1 prints each as a
// small JPEG on one `IMG:<name>.jpg:<base64>` line, so the pictures outlive a sandbox.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, rows, seedDeliverables } from "./deliverables-seed.mjs";
import { OPEN_NOTICES } from "./uux-row-alignment.mjs";

const J = JSON.stringify;
const SHOTS = process.env.DESKTOP_NOTICES_SHOTS ? resolve(process.env.DESKTOP_NOTICES_SHOTS) : null;
const B64 = process.env.DESKTOP_NOTICES_B64 === "1";
// A part of the set (a job's kept output holds about 512 KB of pictures): DESKTOP_NOTICES_DEVICES (desktop,tablet,phone)
// and DESKTOP_NOTICES_THEMES (dark,light).
const only = (v) => (v ? new Set(v.split(",").map((x) => x.trim()).filter(Boolean)) : null);
const ONLY_DEVICES = only(process.env.DESKTOP_NOTICES_DEVICES);
const ONLY_THEMES = only(process.env.DESKTOP_NOTICES_THEMES);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const made = (o) => o?.result?.output?.row?.id ?? o?.output?.row?.id ?? o?.result?.row?.id ?? o?.row?.id ?? null;
// The notice toast's Undo: its button carries a key hint (`<kbd>` ⌘Z or Ctrl+Z, hidden on the phone), so its label is
// read without it.
const UNDO = `document.querySelector('.u-toast-item[data-toast="notice-dismiss"]:not([data-leaving]) .u-toast-a[data-undo]')`;
const UNDO_LABEL = `(() => { const b = ${UNDO}; return b ? [...b.childNodes].filter((n) => !(n instanceof Element && n.matches('kbd, .u-toast-a-short'))).map((n) => n.textContent).join('').trim() : null; })()`;
const FINGER = [
  { name: "hover", value: "none" },
  { name: "pointer", value: "coarse" },
  { name: "any-hover", value: "none" },
  { name: "any-pointer", value: "coarse" },
];
// The desktop's two pointers, said rather than left to headless Chrome's own: a mouse, and no hover anywhere with a
// fine pointer, where a finger's 44 floor (asks-focus.css) is drawn while `--u-tap` is still a mouse's 32
// (itm_01MAAK5DSNMP0ED6YXR3X5HRY3).
const MOUSE = [
  { name: "hover", value: "hover" },
  { name: "pointer", value: "fine" },
  { name: "any-hover", value: "hover" },
  { name: "any-pointer", value: "fine" },
];
const NO_HOVER = [
  { name: "hover", value: "none" },
  { name: "pointer", value: "fine" },
  { name: "any-hover", value: "none" },
  { name: "any-pointer", value: "fine" },
];
// The same pointers said to Chrome at launch too (Blink's settings: a pointer type 4 is fine; a hover type 1 none, 2
// hover), as inbox-notice-hover-shots.mjs does, where CDP's emulated media alone may not reach `hover` or `pointer`.
const MOUSE_CHROME = ["--blink-settings=primaryPointerType=4,availablePointerTypes=4,primaryHoverType=2,availableHoverTypes=2"];
const NO_HOVER_CHROME = ["--blink-settings=primaryPointerType=4,availablePointerTypes=4,primaryHoverType=1,availableHoverTypes=1"];
const POINTER_NOW = `({ anyHover: matchMedia('(any-hover: hover)').matches ? 'hover' : 'none', hover: matchMedia('(hover: hover)').matches ? 'hover' : 'none', pointer: matchMedia('(pointer: coarse)').matches ? 'coarse' : 'fine', anyPointer: matchMedia('(any-pointer: coarse)').matches ? 'coarse' : 'fine', tap: getComputedStyle(document.documentElement).getPropertyValue('--u-tap').trim() })`;

const LONG = [
  "## Nightly export moved to cold storage",
  "",
  "Every nightly export now lands in the **second-region** bucket. What changed:",
  "",
  "- `exports/nightly/*` is written to `cold-eu-2` first",
  "- the old bucket stays read-only for ninety days",
  "- restores read from either, newest first",
  "",
  "```sh",
  "pill exports verify --since 7d",
  "```",
  "",
  "Nothing else to do. The [run log](https://example.com/runs/412) has the slow shards.",
].join("\n");

/** What the Inbox needs: a project with asks, notices of every kind (long markdown, short, at Home), and a file. */
async function seed(app) {
  const hub = app.hub;
  const name = "Atlas launch";
  const p = made(cmd(hub, "project.create", { name })) ?? rows(hub, "project").find((x) => x.name === name)?.id;
  assert.ok(p, "project made");
  const thread = (title, project = p) => made(cmd(hub, "thread.create", { ...(project ? { project } : {}), title, harness: "claude-code" })) ?? rows(hub, "thread").find((t) => t.title === title)?.id;
  const t = thread("Launch prep");
  const context = "The launch slipped a day and the release notes are ready; the team waits on the date before they send invites.";
  cmd(hub, "ask.raise", { title: "Pick the launch day for the 4.2 release", context, blocking: true, parts: [{ id: "day", kind: "choice", question: "Which day do we ship?", recommended: "fri", options: [{ id: "fri", label: "Friday", consequence: "Before the weekend." }, { id: "mon", label: "Monday", consequence: "A quieter start." }] }] }, t);
  cmd(hub, "ask.raise", { title: "Restart the staging worker so the new queue settings take effect", context, parts: [{ kind: "approve", action: "Restart the staging worker", does: "One service, briefly.", where: "staging", undo: "Start it again." }] }, t);
  cmd(hub, "ask.raise", { title: "Name the release", context, parts: [{ id: "name", kind: "text", question: "What do we call 4.2?" }] }, t);
  const post = (text, key, project = p, th = t) => {
    cmd(hub, "notice.post", { ...(project ? { project } : {}), thread: th, text, key }, th);
    const n = rows(hub, "notice").find((x) => x.text === text);
    assert.ok(n, `${key} posted`);
    return n.id;
  };
  // The file first, so the everyday notices stand above it, newest first.
  const files = seedDeliverables(hub);
  const long = post(LONG, "dn-long");
  const short = post("Backups finished on all three machines.", "dn-short");
  const link = post("PR ready: [#4821 Faster cold starts](https://example.com/pr/4821)\n\nReview it before noon; the deploy waits on it.", "dn-link");
  const home = thread("Errands", null);
  const homeNotice = post("**Dinner** is booked for Friday at 8, table for four. The confirmation is in your email.", "dn-home", null, home);
  return { project: p, name, long, short, link, homeNotice, filed: files.notice };
}

const go = (app, project, screen = { kind: "needs" }) => app.run(`(window.__pill.go({ project: ${J(project)}, screen: ${J(screen)} }), true)`);
const ROW = (id) => `document.querySelector('.main.akn li.akno[data-notice-id=${J(id)}]')`;
const showAll = (app) => app.run(`(() => { const b = document.querySelector('.main.akn .gp[data-group=notices] .lk.sa'); b?.click(); return true; })()`);
/** The Inbox list's own width: its rows take the asks' wide columns from 900 (`@container um-needs`). */
const LIST_W = `Math.round(document.querySelector('.main.akn .akn-l').getBoundingClientRect().width)`;

/** Dismiss stands on its title's first line, inside the pane, beside the row; a wide one-line row stays compact. */
function onTheLine(m, { tap, wide }) {
  assert.ok(m.pane.sw <= m.pane.cw, `the Inbox's pane runs nothing sideways: ${J(m.pane)}`);
  for (const row of m.rows) {
    const tag = `${row.id}: ${J(row)}`;
    assert.equal(row.wide, wide, `the rows' ${wide ? "wide" : "stacked"} columns: ${tag}`);
    assert.ok(row.x.r <= m.pane.r, `Dismiss inside the pane: ${tag}`);
    assert.ok(row.face.r <= row.x.l + 0.5, `Dismiss beside the row, never over it: ${tag}`);
    assert.ok(row.x.w === tap && row.x.h === tap, `Dismiss's ${tap} target: ${tag}`);
    assert.ok(Math.abs(row.mid.x - row.mid.line) <= 1, `Dismiss's middle on the title's first line: ${(row.mid.x - row.mid.line).toFixed(2)}px off: ${tag}`);
    if (wide && !row.pv && !row.att) assert.ok(row.li <= Math.max(40, tap) + 0.5, `a wide one-line row stays compact (${row.li}, never 48): ${tag}`);
  }
}

/** Every notice row, measured: its face, its parts, Dismiss, and the asks' cells beside them. */
const MEASURE = `(() => {
  const r = (e) => { if (!e) return null; const b = e.getBoundingClientRect(); return { l: Math.round(b.left), r: Math.round(b.right), t: Math.round(b.top), b: Math.round(b.bottom), w: Math.round(b.width), h: Math.round(b.height) }; };
  const ask = document.querySelector('.main.akn .akrl > li[data-ask-id] > .ar');
  return {
    vw: document.documentElement.clientWidth,
    overflow: document.scrollingElement.scrollWidth - innerWidth,
    pane: (() => {
      // The Inbox's own pane scrolls on its own: nothing in it may run past its edge either (a 4px sideways scrollbar,
      // itm_01MAAK5DSNMP0ED6YXR3X5HRY3). Its chain from the first Dismiss up, to say where the overhang came from.
      const p = document.querySelector('.main.akn');
      const x = document.querySelector('.main.akn li.akno > .akno-x');
      const chain = [];
      for (let e = x; e && e !== p.parentElement; e = e.parentElement) {
        const cs = getComputedStyle(e), b = e.getBoundingClientRect();
        chain.push({ el: e.tagName.toLowerCase() + '.' + [...e.classList].join('.'), l: b.left, r: b.right, m: cs.marginLeft + ' ' + cs.marginRight, p: cs.paddingLeft + ' ' + cs.paddingRight, d: cs.display, cols: cs.gridTemplateColumns, gap: cs.columnGap, sw: e.scrollWidth, cw: e.clientWidth });
      }
      return { sw: p.scrollWidth, cw: p.clientWidth, r: Math.round(p.getBoundingClientRect().right), chain };
    })(),
    ask: ask && { pi: r(ask.querySelector('.akr-pi')), who: r(ask.querySelector('.l2')), at: r(ask.querySelector('.akr-at')), top: r(ask).t },
    rows: [...document.querySelectorAll('.main.akn li.akno')].map((li) => {
      const face = li.querySelector(':scope > .akno-face'), x = li.querySelector(':scope > .akno-x');
      const tt = face.querySelector('.akno-t'), xb = x.getBoundingClientRect();
      return {
        id: li.dataset.noticeId,
        // Dismiss's middle and its title's first line's middle, unrounded; the row's own height.
        mid: { x: (xb.top + xb.bottom) / 2, line: tt.getBoundingClientRect().top + parseFloat(getComputedStyle(tt).lineHeight) / 2 },
        li: li.getBoundingClientRect().height,
        wide: getComputedStyle(face).gridTemplateAreas.split('"').filter((a) => a.trim()).length === 1,
        face: r(face), x: r(x),
        pi: r(face.querySelector('.akr-pi')), t: r(face.querySelector('.akno-t')), pv: r(face.querySelector('.akno-pv')), att: r(face.querySelector('.akno-att')),
        who: r(face.querySelector('.l2')), at: r(face.querySelector('.akr-at')),
        whoText: face.querySelector('.akr-who')?.textContent ?? '',
        nested: li.querySelectorAll('button button, .lk, a[href]').length,
        drawn: li.querySelectorAll('.pz-w, .akn-card, .dlc-crop, .dlv, video, img:not(.akp-i, .akp-i img)').length,
        projectIcon: !!face.querySelector('.akr-pi .akp-i'),
      };
    }),
  };
})()`;

test("the desktop's Inbox at 1440: notice rows on the asks' columns, a plain notice whole in its sheet, a file in Notice Focus", { timeout: 600_000 }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    await app.send("Emulation.setEmulatedMedia", { features: MOUSE });
    assert.equal(await app.run(`matchMedia('(any-hover: hover) and (pointer: fine)').matches`), true, "a mouse");
    const s = await seed(app);
    await go(app, null);
    await app.until(`!!${ROW(s.long)} && !!document.querySelector('.main.akn .akrl > li[data-ask-id]')`, 20_000);
    // Asks stand under the notices, in sight without scrolling (the notices fold at five).
    const firstAsk = await app.run(`document.querySelector('.main.akn .akrl > li[data-ask-id]').getBoundingClientRect().top`);
    assert.ok(firstAsk < 900, `an ask in sight under the notices: ${firstAsk}`);
    await showAll(app);
    await app.until(`!!document.querySelector('.main.akn li.akno .akno-att')`, 20_000);
    await sleep(300);
    const m = await app.run(MEASURE);
    assert.ok(m.rows.length >= 5 && m.ask, J(m));
    assert.ok(m.overflow <= 0, `nothing runs sideways: ${m.overflow}`);
    assert.ok(m.pane.sw <= m.pane.cw, `the Inbox's pane runs nothing sideways (no scrollbar under it): ${J(m.pane)}`);
    onTheLine(m, { tap: 32, wide: true });
    for (const row of m.rows) {
      const tag = `${row.id}: ${J(row)}`;
      assert.ok(row.x.r <= m.pane.r, `Dismiss inside the pane: ${tag} pane ${J(m.pane)}`);
      assert.equal(row.nested, 0, `no button, link or control inside the row's button: ${tag}`);
      assert.equal(row.drawn, 0, `no words drawn as markdown and no file drawn in the list: ${tag}`);
      assert.ok(row.t.h <= 21, `the title on one line: ${tag}`);
      assert.ok(!row.pv || row.pv.h <= 21, `the rest of its words on one line: ${tag}`);
      assert.ok(row.face.h <= (row.att ? 96 : 64), `a compact row: ${tag}`);
      assert.ok(row.face.r <= row.x.l + 0.5, `Dismiss beside the row, never over it: ${tag}`);
      // The asks' own columns: the mark, who sent it and the time stand where an ask's do; on its first line.
      assert.ok(Math.abs(row.pi.l - m.ask.pi.l) <= 1 && Math.abs(row.who.l - m.ask.who.l) <= 1 && Math.abs(row.at.r - m.ask.at.r) <= 1, `on the asks' columns: ${tag} ask ${J(m.ask)}`);
      assert.ok(Math.abs(row.who.t - row.t.t) <= 2 && Math.abs(row.at.t - row.t.t) <= 2, `who and when on the title's line: ${tag}`);
    }
    const long = m.rows.find((x) => x.id === s.long);
    assert.ok(long.pv, "the long notice's rest of words, one quiet line");
    assert.equal(await app.run(`${ROW(s.long)}.querySelector('.akno-t').firstChild.textContent.trim()`), "Nightly export moved to cold storage", "its heading, plain, as its title");
    const filed = m.rows.find((x) => x.att);
    assert.ok(filed && filed.att.h <= 40 && filed.att.l >= filed.t.l - 1 && filed.att.l <= filed.t.l + 1, `its file as one line on the words' edge: ${J(filed)}`);
    assert.match(await app.run(`document.querySelector('.main.akn li.akno .akno-att-s').textContent`), /delivered$|^Delivered$/i);
    // The hairline between notices stands on the groups' own rule: inset the 8px the rows hang, never past it.
    const rule = await app.run(`(() => { const li = document.querySelector('.main.akn .akrl > li.akno + li.akno'); const gp = document.querySelector('.main.akn .gp[data-group=notices] + .gp, .main.akn .gp + .gp'); const b = li.getBoundingClientRect(), g = gp.getBoundingClientRect(), cs = getComputedStyle(li, '::before'); return { l: Math.round(b.left + parseFloat(cs.left)), r: Math.round(b.right - parseFloat(cs.right)), gl: Math.round(g.left), gr: Math.round(g.right), top: cs.borderTopWidth, radius: getComputedStyle(li).borderTopLeftRadius }; })()`);
    assert.ok(Math.abs(rule.l - rule.gl) <= 1 && Math.abs(rule.r - rule.gr) <= 1 && rule.top === "1px" && rule.radius !== "0px", `the notices' hairline on the groups' rule: ${J(rule)}`);

    // A plain notice opens beside the list (`shell/inboxSplit.ts`), its row marked: its words whole, Comment and Dismiss.
    const OPEN = (id) => `document.querySelector('.main.akv.akn-focus[data-notice=${J(id)}]')`;
    const foot = (id, name) => `[...(${OPEN(id)}?.querySelectorAll('.akn-foot button') ?? [])].find((b) => b.textContent.trim() === ${J(name)})`;
    await app.run(`${ROW(s.long)}.querySelector(':scope > .akno-face').click()`);
    await app.until(`!!${foot(s.long, "Dismiss")}`, 10_000);
    await app.run(`Promise.race([Promise.all(document.getAnimations().map((a) => a.finished.catch(() => null))), new Promise((r) => setTimeout(r, 1500))]).then(() => true)`);
    const beside = await app.run(`(() => { const v = ${OPEN(s.long)}, l = document.querySelector('.main.akn'), a = v.getBoundingClientRect(), b = l.getBoundingClientRect(); return { gap: Math.round(a.left - b.right), end: Math.round(innerWidth - a.right), top: Math.round(a.top - b.top), w: Math.round(a.width), open: ${ROW(s.long)}.classList.contains('akr-op'), title: v.querySelector('h1').textContent.trim(), list: v.querySelectorAll('.akn-words li').length, code: !!v.querySelector('.akn-words pre, .akn-words code'), text: v.textContent, close: v.querySelector('.akv-nav button')?.getAttribute('aria-label') }; })()`);
    assert.ok(Math.abs(beside.gap) <= 1 && Math.abs(beside.end) <= 1 && beside.top === 0 && beside.w >= 500, `beside the list, to the window's edge: ${J({ ...beside, text: "" })}`);
    assert.ok(beside.open && beside.close === "Close", `its row marked, and it closes: ${J({ ...beside, text: "" })}`);
    assert.ok(beside.title.startsWith("Nightly export moved to cold storage") && beside.list === 3 && beside.code, `its title and its words whole: ${J({ ...beside, text: "" })}`);
    assert.ok(beside.text.includes("Atlas launch"), "who sent it, with its project at Home");
    // Its list keeps its markers, its inline code its chip.
    const look = await app.run(`(() => { const v = ${OPEN(s.long)}; const ul = v.querySelector('.akn-words :is(ul, [data-markdown=ul])'); const c = v.querySelector('.akn-words :not(pre) > [data-markdown=code], .akn-words p code'); return { marker: ul && getComputedStyle(ul).listStyleType, chip: c ? getComputedStyle(c).backgroundColor : null, bg: getComputedStyle(v).backgroundColor }; })()`);
    assert.equal(look.marker, "disc", `the notice's list keeps its bullets: ${J(look)}`);
    assert.ok(look.chip && look.chip !== "rgba(0, 0, 0, 0)" && look.chip !== "transparent" && look.chip !== look.bg, `inline code on a chip apart from the page: ${J(look)}`);
    // Escape closes it, and the keyboard is back on the row that opened it.
    await app.run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })), true`);
    await app.until(`!document.querySelector('.main.akv')`, 5_000);
    await app.until(`document.activeElement === ${ROW(s.long)}?.querySelector(':scope > .akno-face')`, 5_000);
    // Dismissed there: the notice leaves the list with Undo, and the keyboard goes on to the next notice's row.
    const next = await app.run(`(() => { const li = ${ROW(s.short)}; const n = li.nextElementSibling ?? li.previousElementSibling; return n?.dataset.noticeId ?? null; })()`);
    await app.run(`${ROW(s.short)}.querySelector(':scope > .akno-face').click()`);
    await app.until(`!!${foot(s.short, "Dismiss")}`, 10_000);
    await app.run(`${foot(s.short, "Dismiss")}.click()`);
    await app.until(`!document.querySelector('.main.akv') && !${ROW(s.short)}`, 5_000);
    await app.until(`${UNDO_LABEL} === 'Undo'`, 5_000);
    await app.until(`document.activeElement === ${ROW(next)}?.querySelector(':scope > .akno-face')`, 5_000);
    // Undo brings it back.
    await app.run(`${UNDO}.click()`);
    await app.until(`!!${ROW(s.short)}`, 5_000);
    // The row's own Dismiss dismisses only: nothing opens beside it.
    await app.run(`${ROW(s.link)}.querySelector(':scope > .akno-x').click()`);
    await app.until(`!${ROW(s.link)}`, 5_000);
    assert.equal(await app.run(`!!document.querySelector('.main.akv, .u-sheet.mbi-sheet')`), false, "nothing opened by Dismiss");
    await app.until(`${UNDO_LABEL} === 'Undo'`, 5_000);
    await app.run(`${UNDO}.click()`);
    await app.until(`!!${ROW(s.link)}`, 5_000);
    // Dismissed elsewhere (another device) while it is open: its row leaves, and the pane says it is gone.
    await app.run(`${ROW(s.link)}.querySelector(':scope > .akno-face').click()`);
    await app.until(`!!${foot(s.link, "Dismiss")}`, 10_000);
    cmd(app.hub, "notice.dismiss", { notice: s.link });
    await app.until(`!${ROW(s.link)}`, 10_000);
    await go(app, null);

    // A notice that delivers a file opens it in Notice Focus.
    await showAll(app);
    await app.until(`!!document.querySelector('.main.akn li.akno .akno-att')`, 10_000);
    await app.run(`document.querySelector('.main.akn li.akno .akno-att').closest('.akno-face').click()`);
    await app.until(`location.hash.includes('/notice/') && !!document.querySelector('.main.akv.akn-focus')`, 10_000);

    // A project's own Inbox: the same rows, its mark, and never its own name again.
    await go(app, s.project);
    await app.until(`!!${ROW(s.long)}`, 10_000);
    const pm = await app.run(MEASURE);
    for (const row of pm.rows) {
      assert.ok(row.projectIcon, `the project's mark: ${J(row)}`);
      assert.ok(!row.whoText.includes(s.name), `its project's name not said again: ${J(row)}`);
    }
    assert.ok(!pm.rows.some((x) => x.id === s.homeNotice), "Home's notice is not in the project's Inbox");

    // The only notice, dismissed beside the list: it closes whole and the keyboard lands on the screen's heading,
    // never on the page (the Notices group goes with its last notice).
    const solo = made(cmd(app.hub, "project.create", { name: "Solo notes" })) ?? rows(app.hub, "project").find((x) => x.name === "Solo notes")?.id;
    const soloThread = made(cmd(app.hub, "thread.create", { project: solo, title: "Solo thread", harness: "claude-code" })) ?? rows(app.hub, "thread").find((t) => t.title === "Solo thread")?.id;
    cmd(app.hub, "notice.post", { project: solo, thread: soloThread, text: "The only notice here.\n\nNothing else waits.", key: "dn-solo" }, soloThread);
    const soloId = rows(app.hub, "notice").find((x) => x.text?.startsWith("The only notice here."))?.id;
    assert.ok(soloId, "the solo notice posted");
    await go(app, solo);
    await app.until(`!!${ROW(soloId)} && document.querySelectorAll('.main.akn li.akno').length === 1`, 10_000);
    await app.run(`${ROW(soloId)}.querySelector(':scope > .akno-face').click()`);
    await app.until(`!!${foot(soloId, "Dismiss")}`, 10_000);
    await app.run(`${foot(soloId, "Dismiss")}.click()`);
    await app.until(`!document.querySelector('.main.akv') && !${ROW(soloId)}`, 5_000);
    await app.until(`document.activeElement === document.querySelector('.main.akn h1')`, 5_000);
  } finally {
    await app.close();
  }
});

// No hover anywhere and a fine pointer (a desktop under headless Chrome 159, a touch-first laptop's pen): `--u-tap` is
// a mouse's 32 but Dismiss is drawn at the finger's 44 floor. It stays in the pane, on its title's first line (it sat 6
// under it), and a wide one-line row grows to the 44 it draws, never 48 (itm_01MAAK5DSNMP0ED6YXR3X5HRY3).
test("the desktop's Inbox with no hover and a fine pointer: Dismiss's 44 on the first line, at 1440 and in a narrow pane", { timeout: 600_000 }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, chrome: NO_HOVER_CHROME, signal: t.signal });
  try {
    await app.send("Emulation.setEmulatedMedia", { features: NO_HOVER });
    assert.equal(await app.run(`matchMedia('(any-hover: none) and (hover: none) and (pointer: fine) and (any-pointer: fine)').matches && !document.querySelector('.phn')`), true, "no hover, a fine pointer, no phone frame");
    const s = await seed(app);
    await go(app, null);
    await app.until(`!!${ROW(s.long)} && !!document.querySelector('.main.akn .akrl > li[data-ask-id]')`, 20_000);
    await showAll(app);
    await app.until(`!!document.querySelector('.main.akn li.akno .akno-att')`, 20_000);
    await sleep(300);
    assert.equal(await app.run(`getComputedStyle(document.documentElement).getPropertyValue('--u-tap').trim()`), "32px", "a mouse's 32 still the tap measure");
    assert.ok((await app.run(LIST_W)) >= 900, "the wide columns at 1440");
    const wide = await app.run(MEASURE);
    assert.ok(wide.rows.length >= 5 && wide.rows.some((x) => !x.pv && !x.att) && wide.rows.some((x) => x.pv || x.att), J(wide.rows));
    assert.ok(wide.overflow <= 0, `nothing runs sideways: ${wide.overflow}`);
    onTheLine(wide, { tap: 44, wide: true });
    // A narrow desktop pane (under 900 of list): the stacked rows.
    await app.send("Emulation.setDeviceMetricsOverride", { width: 1024, height: 900, deviceScaleFactor: 0, mobile: false });
    await app.until(`${LIST_W} < 900 && !document.querySelector('.phn')`, 10_000);
    await sleep(300);
    const narrow = await app.run(MEASURE);
    assert.ok(narrow.overflow <= 0, `nothing runs sideways: ${narrow.overflow}`);
    onTheLine(narrow, { tap: 44, wide: false });
  } finally {
    await app.close();
  }
});

test("the tablet's Inbox at 834 under a finger: two-line rows, 44 targets side by side, nothing sideways", { timeout: 600_000 }, async (t) => {
  const app = await openApp({ width: 834, height: 1194, signal: t.signal });
  try {
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await app.send("Emulation.setEmulatedMedia", { features: FINGER });
    assert.equal(await app.run(`matchMedia('(pointer: coarse)').matches && !document.querySelector('.phn')`), true, "a finger, and no phone frame");
    const s = await seed(app);
    await go(app, null);
    await app.until(`!!${ROW(s.long)}`, 20_000);
    await showAll(app);
    await app.until(`!!document.querySelector('.main.akn li.akno .akno-att')`, 20_000);
    await sleep(300);
    const m = await app.run(MEASURE);
    assert.ok(m.overflow <= 0, `nothing runs sideways: ${m.overflow}`);
    assert.ok(m.pane.sw <= m.pane.cw, `the Inbox's pane runs nothing sideways: ${J(m.pane)}`);
    for (const row of m.rows) {
      const tag = `${row.id}: ${J(row)}`;
      assert.ok(row.x.r <= m.pane.r, `Dismiss inside the pane: ${tag}`);
      assert.ok(row.face.h >= 44 && row.x.w >= 44 && row.x.h >= 44, `a finger's 44: ${tag}`);
      assert.ok(row.face.r <= row.x.l + 0.5, `Dismiss beside the row, never over it: ${tag}`);
      assert.equal(row.nested + row.drawn, 0, `one button, nothing drawn: ${tag}`);
      assert.ok(row.t.h <= 41, `the title on two lines at most: ${tag}`);
      assert.ok(row.who.t >= row.t.b - 1, `who sent it under the words: ${tag}`);
    }
    // Each target is what a finger on it touches.
    const hits = await app.run(`[...document.querySelectorAll('.main.akn li.akno')].map((li) => [li.querySelector(':scope > .akno-face'), li.querySelector(':scope > .akno-x')].map((b) => { b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!at && b.contains(at); })).flat()`);
    assert.ok(hits.every(Boolean), J(hits));
    // A plain notice's sheet: the wide window, its buttons a finger's 44.
    await app.run(`${ROW(s.long)}.querySelector(':scope > .akno-face').click()`);
    await app.until(`!!document.querySelector('.u-sheet.mbi-sheet[data-wide] .u-sheet-f button')`, 10_000);
    await app.run(`Promise.race([Promise.all(document.getAnimations().map((a) => a.finished.catch(() => null))), new Promise((r) => setTimeout(r, 1500))]).then(() => true)`);
    const feet = await app.run(`[...document.querySelectorAll('.u-sheet.mbi-sheet .u-sheet-f button')].map((b) => Math.round(b.getBoundingClientRect().height))`);
    assert.ok(feet.length === 3 && feet.every((h) => h >= 44), J(feet));
  } finally {
    await app.close();
  }
});

// A mouse's hover lifts the kit's controls a pixel and the press sets them back down (pointer-hover.css); the Inbox's
// Dismiss and tick, whose 32 circle stands against the row's top edge and the hairline above it, never lift, under the
// hover or the press (itm_01MACFQEW07E53W0JFFKCV059B: the exclusion once outweighed the press, so every lifted control
// stayed up while pressed). A real press (`mousePressed`), on the rich seed's Inbox; with DESKTOP_NOTICES_PRESS_SHOTS
// =<folder>, the pressed Dismiss pictured (Ink, 1440) for the owner's sign-off.
test("under a mouse, a kit control lifts on hover and sinks back under the press; the Inbox's Dismiss and tick never lift", { timeout: 600_000 }, async (t) => {
  const PRESS_SHOTS = process.env.DESKTOP_NOTICES_PRESS_SHOTS ? resolve(process.env.DESKTOP_NOTICES_PRESS_SHOTS) : null;
  const app = await openApp({ width: 1440, height: 900, rich: true, chrome: MOUSE_CHROME, signal: t.signal });
  try {
    await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=ink#/inbox` });
    await app.until(`document.documentElement.dataset.mode === "ink" && !!document.querySelector('.bd .app')`, 30_000);
    assert.equal(await app.run(`matchMedia('(hover: hover) and (pointer: fine)').matches && !matchMedia('(prefers-reduced-motion: reduce)').matches`), true, "a mouse, motion allowed");
    await app.until(`!!document.querySelector('ul.al.akrl>li')`, 20_000);
    await app.run(OPEN_NOTICES);
    await app.until(`!!document.querySelector('ul.al.akrl > li.akno + li.akno > .akno-x') && !!document.querySelector('ul.al.akrl > li.akr.tk:not(.akno) > .apr')`, 15_000);
    await sleep(300);
    // While probing, the app hears none of the pointer's presses (a press still makes the control :active).
    await app.run(`(() => { const stop = (e) => { e.stopPropagation(); if (e.type === 'click') e.preventDefault(); }; window.__pressProbe = stop; for (const t of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) addEventListener(t, stop, true); return true; })()`);
    const away = async () => {
      await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1438, y: 898 });
      await sleep(250);
    };
    const STATE = (sel) => `(() => { const el = document.querySelector(${J(sel)}); const li = el.closest('li'); const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return { translate: cs.translate, hover: el.matches(':hover'), active: el.matches(':active'), bg: cs.backgroundColor, top: r.top, clearance: li ? r.top - li.getBoundingClientRect().top : null }; })()`;
    /** Rest, hover, then press `sel` (released away from it, so nothing is clicked): its state at each. */
    const probe = async (sel, shot = "") => {
      const at = await app.run(`(() => { const el = document.querySelector(${J(sel)}); el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      await away();
      const rest = await app.run(STATE(sel));
      await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y });
      await sleep(300);
      const hover = await app.run(STATE(sel));
      await app.send("Input.dispatchMouseEvent", { type: "mousePressed", x: at.x, y: at.y, button: "left", buttons: 1, clickCount: 1 });
      await sleep(300);
      const press = await app.run(STATE(sel));
      if (shot && PRESS_SHOTS) {
        mkdirSync(PRESS_SHOTS, { recursive: true });
        const full = await app.send("Page.captureScreenshot", { format: "png" });
        writeFileSync(join(PRESS_SHOTS, `${shot}.png`), Buffer.from(full.data, "base64"));
        const zoom = await app.send("Page.captureScreenshot", { format: "png", clip: { x: Math.max(0, at.x - 72), y: Math.max(0, at.y - 44), width: 144, height: 88, scale: 3 } });
        writeFileSync(join(PRESS_SHOTS, `${shot}-zoom.png`), Buffer.from(zoom.data, "base64"));
      }
      await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1438, y: 898, buttons: 1 });
      await app.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: 1438, y: 898, button: "left", buttons: 0, clickCount: 1 });
      await sleep(250);
      return { sel, rest, hover, press };
    };
    const DOWN = ["0px", "0px 0px", "none"];
    // A lifted kit control: an icon button or a button of the kit's outside the Inbox's rows, else a rail tile.
    const kit = await app.run(`(() => {
      const seen = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth; };
      for (const sel of ['.bd .u-ib:not(.akno-x, .apr, .akd-more):not(:disabled, [aria-disabled="true"])', '.bd .u-btn:not(:disabled, [aria-disabled="true"])', '.bd .rail > button:not(:disabled)']) {
        const el = [...document.querySelectorAll(sel)].find((e) => seen(e) && !e.closest('.akr .ra'));
        if (el) { el.setAttribute('data-press-probe', ''); return { sel, label: el.getAttribute('aria-label') || el.textContent.trim().slice(0, 40), cls: el.className }; }
      }
      return null;
    })()`);
    assert.ok(kit, "a lifted kit control in sight");
    const k = await probe("[data-press-probe]");
    assert.ok(k.hover.hover, `the mouse over the kit control: ${J({ kit, k })}`);
    assert.equal(k.hover.translate, "0px -1px", `the kit control lifts under the hover: ${J({ kit, k })}`);
    assert.ok(k.press.active, `the kit control pressed: ${J({ kit, k })}`);
    assert.ok(DOWN.includes(k.press.translate), `the press sets it back down (${k.press.translate}): ${J({ kit, k })}`);
    // The Inbox's second notice's Dismiss and an ask's tick: no lift under the hover or the press, their clearance kept.
    for (const [what, sel] of [
      ["Dismiss", "ul.al.akrl > li.akno + li.akno > .akno-x"],
      ["tick", "ul.al.akrl > li.akr.tk:not(.akno) > .apr"],
    ]) {
      const m = await probe(sel, what === "Dismiss" ? "desktop-1440-ink-dismiss-pressed" : "desktop-1440-ink-tick-pressed");
      const tag = `${what}: ${J(m)}`;
      assert.ok(m.hover.hover && m.press.active, `hovered, then pressed: ${tag}`);
      assert.equal(m.hover.translate, "none", `no lift under the hover: ${tag}`);
      // The press rule's own `translate: 0 0` may still reach it (it never lifted): no offset either way.
      assert.ok(DOWN.includes(m.press.translate), `no offset under the press (${m.press.translate}): ${tag}`);
      assert.notEqual(m.hover.bg, m.rest.bg, `its fill answers the hover: ${tag}`);
      assert.ok(Math.abs(m.hover.top - m.rest.top) < 0.01 && Math.abs(m.hover.clearance - m.rest.clearance) < 0.01, `where it stood under the hover: ${tag}`);
      assert.ok(m.press.clearance >= m.rest.clearance - 0.01, `never nearer the row's top under the press: ${tag}`);
    }
    await app.run(`(() => { for (const t of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) removeEventListener(t, window.__pressProbe, true); return true; })()`);
  } finally {
    await app.close();
  }
});

// ---- Pictures for Step 3 (only with DESKTOP_NOTICES_SHOTS) ----

// Each in its own Chrome, its pointer said at launch and over CDP: a mouse's desktop, the desktop with no hover and a
// fine pointer (the floor's 44 under a mouse's `--u-tap`), and a finger's tablet and phone.
const DEVICES = [
  { name: "desktop", size: { width: 1440, height: 900, deviceScaleFactor: 0, mobile: false }, touch: false, media: MOUSE, chrome: MOUSE_CHROME, want: { anyHover: "hover", hover: "hover", pointer: "fine", anyPointer: "fine", tap: "32px" } },
  { name: "desktop-nohover", size: { width: 1440, height: 900, deviceScaleFactor: 0, mobile: false }, touch: false, media: NO_HOVER, chrome: NO_HOVER_CHROME, want: { anyHover: "none", hover: "none", pointer: "fine", anyPointer: "fine", tap: "32px" } },
  { name: "tablet", size: { width: 834, height: 1194, deviceScaleFactor: 0, mobile: false }, touch: true, media: FINGER, chrome: [], want: { pointer: "coarse", tap: "44px" } },
  { name: "phone", size: { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }, touch: true, media: FINGER, chrome: [], want: { pointer: "coarse", tap: "44px" } },
];

test("pictures: the Inbox's notices on the desktop, the tablet and the phone, Ink and Paper", { skip: !SHOTS && "DESKTOP_NOTICES_SHOTS is not set", timeout: 900_000 }, async (t) => {
  mkdirSync(SHOTS, { recursive: true });
  let app = null;
  const notes = [];
  const pointers = {};
  const measured = {};
  const shot = async (name) => {
    await sleep(500);
    measured[name] = await app.run(`({ hash: location.hash, overflow: document.scrollingElement.scrollWidth - innerWidth, paneOverflow: (() => { const p = document.querySelector('.main.akn'); return p ? p.scrollWidth - p.clientWidth : null; })(), rows: document.querySelectorAll('.main li.akno, .main li.mbi-no').length, drawn: document.querySelectorAll('.main :is(.akn-card, .dlc-crop) ').length, sheet: document.querySelector('.u-sheet.mbi-sheet') ? Math.round(document.querySelector('.u-sheet.mbi-sheet').getBoundingClientRect().width) : null })`).catch((e) => ({ error: String(e) }));
    await app.shot(join(SHOTS, `${name}.png`));
    if (B64) {
      const v = await app.run(`({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio })`);
      const g = await app.send("Page.captureScreenshot", { format: "jpeg", quality: Number(process.env.DESKTOP_NOTICES_Q ?? 45), clip: { x: 0, y: 0, width: v.w, height: v.h, scale: 1 / v.dpr } });
      console.log(`IMG:${name}.jpg:${g.data}`);
    }
  };
  const tryStep = async (what, f) => {
    try {
      return await f();
    } catch (e) {
      notes.push(`${what}: ${String(e.message ?? e).slice(0, 300)}`);
      return null;
    }
  };
  const closeSheet = async () => {
    await app.run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })), true`);
    await sleep(400);
  };
  try {
    for (const d of DEVICES) {
      if (ONLY_DEVICES && !ONLY_DEVICES.has(d.name)) continue;
      if (app) await app.close();
      app = await openApp({ width: d.size.width, height: d.size.height, chrome: d.chrome, signal: t.signal });
      const s = await seed(app);
      await app.send("Emulation.setDeviceMetricsOverride", d.size);
      await app.send("Emulation.setTouchEmulationEnabled", d.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
      for (const [mode, theme] of [
        ["ink", "dark"],
        ["paper", "light"],
      ]) {
        if (ONLY_THEMES && !ONLY_THEMES.has(theme)) continue;
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
        await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col, .main') && __pill.the().status.caughtUp`, 30_000);
        await app.send("Emulation.setEmulatedMedia", { features: d.media });
        const tag = `${d.name}-${theme}`;
        pointers[tag] = { want: d.want, got: await app.run(POINTER_NOW) };
        await go(app, null);
        if (d.name === "phone") {
          await tryStep(`${tag} notices`, async () => {
            await app.until(`!!document.querySelector('.main.mbi #mbi-tab-notices')`, 20_000);
            await app.run(`(document.querySelector('.main.mbi #mbi-tab-notices').click(), true)`);
            await app.until(`(document.querySelector('.main.mbi .mbi-more')?.click(), !!document.querySelector('.main.mbi li.mbi-no > .mbi-att'))`, 15_000);
          });
          await shot(`${tag}-1-notices`);
          await tryStep(`${tag} sheet`, async () => {
            await app.run(`document.querySelector('.main.mbi li.mbi-no[data-notice-id=${J(s.long)}] > .mbi-face').click()`);
            await app.until(`!!document.querySelector('.u-sheet.mbi-sheet .mbi-words')`, 10_000);
            await sleep(400);
          });
          await shot(`${tag}-2-notice-sheet`);
          await closeSheet();
          await app.run(`(document.querySelector('.main.mbi #mbi-tab-asks')?.click(), true)`);
          continue;
        }
        await tryStep(`${tag} inbox`, () => app.until(`!!${ROW(s.long)} && !!document.querySelector('.main.akn .akrl > li[data-ask-id]')`, 20_000));
        await shot(`${tag}-1-inbox`);
        await tryStep(`${tag} all notices`, async () => {
          await showAll(app);
          await app.until(`!!document.querySelector('.main.akn li.akno .akno-att')`, 15_000);
        });
        await shot(`${tag}-2-inbox-all-notices`);
        await tryStep(`${tag} sheet`, async () => {
          await app.run(`${ROW(s.long)}.querySelector(':scope > .akno-face').click()`);
          await app.until(`!!document.querySelector('.u-sheet.mbi-sheet .mbi-words')`, 10_000);
          await sleep(400);
        });
        await shot(`${tag}-3-notice-sheet`);
        await closeSheet();
        await tryStep(`${tag} link sheet`, async () => {
          await app.run(`${ROW(s.link)}.querySelector(':scope > .akno-face').click()`);
          await app.until(`!!document.querySelector('.u-sheet.mbi-sheet .u-sheet-h a')`, 10_000);
          await sleep(400);
        });
        await shot(`${tag}-4-notice-sheet-link`);
        await closeSheet();
        await go(app, s.project);
        await tryStep(`${tag} project`, () => app.until(`!!${ROW(s.long)}`, 10_000));
        await shot(`${tag}-5-project-inbox`);
      }
    }
  } finally {
    await app?.close();
    writeFileSync(join(SHOTS, "notes.json"), J({ notes, measured, pointers }, null, 2));
    console.log(`SHOTS_NOTES ${J({ notes, measured, pointers })}`);
  }
  // Each picture was taken under the pointer it says.
  const wrong = Object.entries(pointers).filter(([, p]) => Object.entries(p.want).some(([k, v]) => p.got[k] !== v));
  assert.deepEqual(wrong, [], "every picture under its own pointer");
  // Every picture was measured, and its page and the Inbox's own pane ran nothing sideways (no scrollbar under the list).
  const sideways = Object.entries(measured).filter(([, v]) => !v || v.error || v.overflow > 0 || v.paneOverflow > 0);
  assert.deepEqual(sideways, [], "every picture measured, nothing sideways in any");
});
