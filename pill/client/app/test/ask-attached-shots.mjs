// What an ask brings, read in full (#19707): the Attached rows' geometry held in Chromium AND Safari's engine
// (Playwright WebKit), where a subgrid row inside the ledger's baseline grid once grew ~100px of dead space a row on an
// iPhone, and pictures of it for looking at by eye (the 4-layer UI gate's layer 2). On the app as a person meets it
// (demo/run.mjs: a real hub, a stand-in node, the built app), an ask is raised with a Measured table and realistic
// recordings (one with a two-line note), a clip this browser cannot play, a picture, a Deliverable, an untitled PDF, a
// text file and a web link; it is read in full (Inbox), its rows played. Held, in every cell:
//
//   - the Attached label over its rows, never beside them, at most 16px above the first row, a captionless name on
//     its tile's centre line (both read on a second ask whose first row has no caption);
//   - a picture row reached by Tab tinted past its rest, never outlined; a picture the hub cannot give says so in two
//     words (Preview unavailable), and a clip that cannot be played says Playback unavailable; a recording that cannot
//     be played, read again as another type in the same row, lets those words go and plays;
//   - a picture still read keeps its 240x150 shape, never past a narrower (180px) row, its long name running to the
//     row's width (never cut at 240px); one reached by the keyboard that cannot be read hands the focus to its bare row,
//     tinted as a focused row is (never outlined), focusable (tabindex -1) only while it holds it (a window or app
//     switch's blur keeps it; behind something inert it takes none, its tabindex gone at once); read again as the
//     line opens again (`__pill.line.open`), the picture takes the focus back from its row or its name, never from
//     another control; the same while the page is away (`document.hasFocus()` false, no focus or blur said), from its
//     row and from its name alike, each let go on the page's return once the focus has moved on;
//   - a recording's name 6px at most above what it is; rows 6 to 14px apart; an unplayed recording at most 110px
//     tall at a phone's 390;
//   - every press 44px on a phone or with a finger (a name's own row is its tap area); a press on a row's caption, its
//     tile or its start padding reaches its name; a name with no caption on the tile's centre line; nothing past its
//     edge, nothing scrolling sideways;
//   - no subgrid on a row; no name underlined at rest; the code face only on an untitled file's own name;
//   - a sign-off's proofs a line each, mark, proof and version 8px apart at least;
//   - read in full (#24147): a docked answer bar on its pane's very foot (nothing drawn under it), a row it covers
//     reached by Tab scrolled clear of it, and scrolled to the end the last row at least 16px above it.
//
// Cells: chromium|webkit × desktop 1440x900 (mouse), tablet 834x1194 (finger), phone 390x844 (finger), phone-l
// 440x956 (finger) × dark|light. Fail-loud: any failed check, any step that throws, or an uncaught page error makes
// the exit code 1 (2: the harness could not start).
//
//   CHROME=<headless chrome> PLAYWRIGHT_DIR=<folder with node_modules/playwright> \
//     [PILL_SHOT_SHA=<commit>] node test/ask-attached-shots.mjs --out <dir> [--engines chromium,webkit] [--only <cell,...>] [--emit <cell|cell:state,...>|all]
//
// States: attached, proofs, end, safe (tablet only), played, captionless, focus, faults, faultfocus. Writes <dir>/<engine>-<device>-<mode>-<state>.png and manifest.json (every check, every picture's sha256 and the
// measured geometry). `--emit` also prints each named cell's pictures as `IMG:<name>.jpg:<sha12>:<base64>` lines (CSS pixels, the pane only), for
// a sandbox whose folder does not outlive the job. An `--out` that is not empty is wiped only when its manifest.json is
// this script's own (its `tool`). Needs `npm run build` (dist/) and the hub and stand-in node in
// pill/target/release, as test/browser.mjs does.

import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
/** What this script writes in its manifest.json as `tool`: an `--out` holding another's is never wiped. */
const TOOL = "pill/client/app/test/ask-attached-shots.mjs";
const APP = resolve(HERE, "..");
const HUB = resolve(APP, "../../target/release/pill-hub");
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * The Attached rows as drawn, in the ask read in full (`.main.akv`) or `scope`: the label's gap to the
 * first row and its line against the first name's, each recording's name-to-caption gap, the gaps between rows, an
 * unplayed recording's height, presses under the finger's floor (a name's tap area is its row: its ::before), presses
 * whose caption does not reach the name, what runs past an edge, subgrid rows, underlined names, and each name's face.
 */
export const GEOMETRY = (scope = `document.querySelector('.main.akv .lge.akl-at')`) => `(() => {
  const ul = ${scope};
  if (!ul) return null;
  const R = (e) => e.getBoundingClientRect();
  const lis = [...ul.children].filter((li) => li.getClientRects().length);
  // The first row in view, so the label (sticky in its row) stands where it is drawn at rest.
  lis[0]?.scrollIntoView({ block: 'center' });
  const row = ul.closest('.akl-r');
  const dt = row ? row.querySelector(':scope > dt') : null;
  const first = !lis[0] ? null : lis[0].classList.contains('lge-media') ? 'picture' : lis[0].querySelector(':scope > .q') ? 'captioned' : 'bare';
  const out = { rows: lis.length, first, label: !!dt, attachedGap: null, labelAxis: null, titleCaption: [], rowGaps: [], unplayed: [], short: [], missed: [], centred: [], past: [], subgrid: [], underlined: [], faces: [] };
  if (dt && lis[0]) {
    const d = R(dt), f = R(lis[0]);
    out.attachedGap = Math.round(f.top - d.bottom);
    // The first row's own line: a name's, or a picture drawn in place's top.
    const t = lis[0].classList.contains('lge-media') ? lis[0].querySelector('.lge-pic') : lis[0].querySelector('.lge-t');
    if (t && f.left >= d.right) out.labelAxis = Math.round(R(t).top - (d.top + parseFloat(getComputedStyle(dt).paddingTop)));
  }
  for (let i = 1; i < lis.length; i++) out.rowGaps.push(Math.round(R(lis[i]).top - R(lis[i - 1]).bottom));
  for (const li of lis) {
    const cs = getComputedStyle(li);
    if (/subgrid/.test(cs.gridTemplateColumns) || /subgrid/.test(cs.gridTemplateRows)) out.subgrid.push(li.className);
    const lr = R(li);
    for (const c of li.querySelectorAll('*')) { const r = R(c); if (r.width && r.right > lr.right + 0.5) out.past.push((c.className?.baseVal ?? c.className) || c.tagName); }
    const t = li.querySelector('.lge-t'), q = li.querySelector(':scope > .q');
    if (li.classList.contains('lge-play')) {
      if (t && q) out.titleCaption.push(Math.round(R(q).top - R(t).bottom));
      if (!li.querySelector('audio:not([hidden]), video:not([hidden])')) out.unplayed.push(Math.round(lr.height));
    }
    for (const n of li.querySelectorAll('.lge-t')) {
      const s = getComputedStyle(n);
      if (s.textDecorationLine !== 'none') out.underlined.push(n.textContent.trim());
      out.faces.push({ name: n.textContent.trim(), mono: /mono/i.test(s.fontFamily), code: n.classList.contains('lge-code') });
    }
    for (const b of li.querySelectorAll('button, a[href]')) {
      if (!b.getClientRects().length) continue;
      const area = b.classList.contains('lge-open') ? lr : R(b);
      if (Math.min(area.height, area.width) < 44) out.short.push(b.className + ':' + b.textContent.trim() + ':' + Math.round(area.width) + 'x' + Math.round(area.height));
    }
    const ic = li.querySelector(':scope > .lge-ic'), own = li.querySelector(':scope > .lge-t');
    // A name with no caption stands on the tile's centre line.
    if (own && ic && !q && !li.classList.contains('lge-media')) {
      const a = R(own), b = R(ic);
      out.centred.push(Math.round((a.top + a.height / 2) - (b.top + b.height / 2)));
    }
    // The name's ::before is the row: a press on its caption, its tile or its start padding reaches the name.
    const open = li.querySelector(':scope > .lge-open');
    if (open) {
      li.scrollIntoView({ block: 'center' });
      const r = R(li), probes = [];
      if (q) { const c = R(q); probes.push(['caption', c.left + Math.min(8, c.width / 2), c.top + c.height / 2]); }
      if (ic) { const c = R(ic); probes.push(['tile', c.left + c.width / 2, c.top + c.height / 2]); }
      probes.push(['padding', r.left + 4, r.top + r.height / 2]);
      for (const [where, x, y] of probes) {
        const hit = document.elementFromPoint(x, y);
        if (!hit || (hit !== open && !open.contains(hit))) out.missed.push(open.textContent.trim() + ' ' + where + ' <- ' + (hit ? hit.className?.baseVal ?? hit.className ?? hit.tagName : 'nothing'));
      }
    }
  }
  out.scrollX = Math.max(0, document.scrollingElement.scrollWidth - innerWidth, ul.scrollWidth - ul.clientWidth);
  return out;
})()`;

/**
 * A sign-off's proofs as drawn in `container` (the ask read in full): each a line, its mark, what it
 * proves and its version, at least 8px apart, never a bare list item.
 */
export const PROOFS = (container) => `(() => {
  const box = ${container};
  if (!box) return null;
  const R = (e) => e.getBoundingClientRect();
  return [...box.querySelectorAll('ul.lge > li:not(.lge-item)')].filter((li) => li.getClientRects().length).map((li) => {
    const ic = li.querySelector(':scope > .ic'), t = li.querySelector(':scope > .ln'), v = li.querySelector(':scope > .q');
    return { text: t?.textContent.trim() ?? '', display: getComputedStyle(li).display, icText: ic && t ? Math.round(R(t).left - R(ic).right) : null, textVer: t && v ? Math.round(R(v).left - R(t).right) : null };
  });
})()`;

export function judgeProofs(p, want) {
  if (!p) return [["the proofs are drawn", false, "no container"]];
  return [
    [`${want} proofs drawn`, p.length === want, J(p)],
    ["each proof a line, never a bare list item", p.every((x) => x.display === "flex"), J(p.map((x) => x.display))],
    ["mark, proof and version at least 8px apart", p.every((x) => x.icText >= 8 && x.textVer >= 8), J(p)],
  ];
}

/**
 * The ask read in full against its answer bar (#24147): from the top, the docked bar's foot against its pane's (nothing
 * of a row drawn under it); a row the bar covers, reached by Tab from the control before it, clear of the bar; and
 * scrolled to the end, the last Attached row's foot against the bar's top. It presses nothing itself: the Tab is the
 * caller's, between `cover` and `after`. `setup` is null with no bar (an ask with nothing to answer).
 */
export const FOOT = {
  // The pane the bar scrolls in, its box, and the bar's.
  setup: `(() => {
    const bar = document.querySelector('.main.akv .akb');
    if (!bar) return null;
    let sc = bar.parentElement;
    while (sc && !(/auto|scroll/.test(getComputedStyle(sc).overflowY) && sc.scrollHeight > sc.clientHeight + 1)) sc = sc.parentElement;
    window.__foot = { bar, sc: sc ?? document.scrollingElement };
    return true;
  })()`,
  // From the top: the bar's foot on its pane's foot, while rows run on under it.
  top: `(async () => {
    const { bar, sc } = window.__foot;
    sc.scrollTop = 0;
    await new Promise((r) => setTimeout(r, 200));
    const R = (e) => e.getBoundingClientRect();
    const pane = sc === document.scrollingElement ? { bottom: innerHeight } : R(sc);
    const rows = [...document.querySelectorAll('.main.akv .lge.akl-at > li')].filter((li) => li.getClientRects().length);
    const b = R(bar);
    const under = rows.findIndex((li) => R(li).bottom > b.top + 0.5);
    return { position: getComputedStyle(bar).position, overflow: sc.scrollHeight > sc.clientHeight + 1, barTop: Math.round(b.top), barBottom: Math.round(b.bottom), paneBottom: Math.round(pane.bottom), under };
  })()`,
  // A middle row scrolled in under the docked bar (its top 8px below the bar's), and the control before it, above the
  // bar, focused in place: a Tab from there lands on the covered row's own control.
  cover: `(async () => {
    const { bar, sc } = window.__foot;
    const R = (e) => e.getBoundingClientRect();
    const rows = [...document.querySelectorAll('.main.akv .lge.akl-at > li')].filter((li) => li.getClientRects().length);
    const C = (li) => [...li.querySelectorAll('a[href], button')].filter((e) => e.getClientRects().length);
    const at = Math.max(1, Math.floor(rows.length / 2)), target = rows[at], prev = target && rows.slice(0, at).flatMap(C).at(-1);
    if (!target || !prev || !C(target).length) return { at, covered: false, why: 'no row with a control before it' };
    // Twice: once the answers at the top scroll out, the bar says them on a line of chips and stands taller (AN1).
    for (let i = 0; i < 2; i++) {
      sc.scrollTop += R(target).top - (R(bar).top + 8);
      await new Promise((r) => setTimeout(r, 200));
    }
    const t = R(target), b = R(bar), p = R(prev);
    window.__foot.target = target;
    prev.focus({ preventScroll: true });
    return { at, covered: t.top < b.bottom && t.bottom > b.top, prevClear: p.bottom <= b.top, rowTop: Math.round(t.top), barTop: Math.round(b.top) };
  })()`,
  after: `(() => {
    const { bar, target } = window.__foot;
    const a = document.activeElement;
    const R = (e) => e.getBoundingClientRect();
    return { inRow: !!a && target.contains(a), what: (a?.textContent ?? '').trim().slice(0, 40), controlBottom: a ? Math.round(R(a).bottom) : null, rowBottom: Math.round(R(target).bottom), barTop: Math.round(R(bar).top) };
  })()`,
  // Scrolled to the end: the last Attached row clear of the bar, and the bar still on the pane's foot.
  end: `(async () => {
    const { bar, sc } = window.__foot;
    sc.scrollTop = sc.scrollHeight;
    await new Promise((r) => setTimeout(r, 250));
    const R = (e) => e.getBoundingClientRect();
    const pane = sc === document.scrollingElement ? { bottom: innerHeight } : R(sc);
    const last = [...document.querySelectorAll('.main.akv .lge.akl-at > li')].filter((li) => li.getClientRects().length).at(-1);
    const b = R(bar);
    const acts = [...bar.querySelectorAll('.akb-acts > :is(.btn, .lk)')].filter((e) => e.getClientRects().length);
    const actsBottom = acts.length ? Math.round(Math.max(...acts.map((e) => R(e).bottom))) : null;
    return { lastRow: last?.querySelector('.lge-t')?.textContent.trim() ?? null, lastBottom: last ? Math.round(R(last).bottom) : null, barTop: Math.round(b.top), barBottom: Math.round(b.bottom), paneBottom: Math.round(pane.bottom), actsBottom };
  })()`,
};

/** Clear space the last Attached row keeps above the answer bar, scrolled to the end. */
export const FOOT_CLEARANCE = 16;
/** An iPad's home-indicator room (`--u-safe-b`), simulated in the `safe` state: a headless browser reports no safe area. */
export const IPAD_SAFE_B = 20;

/** With an iPad's safe area (#24394 P2-1): the bar's buttons stand clear of its foot by 12px or the safe area, whichever is more. */
export function judgeSafe(end, safe = IPAD_SAFE_B) {
  return [["the bar's buttons stand 12px or the safe area, whichever is more, above its foot (±1px)", !!end && end.actsBottom !== null && Math.abs(end.barBottom - end.actsBottom - Math.max(12, safe)) <= 1, J(end)]];
}

/** What the ask's foot must hold (FOOT's three readings); each a [name, ok, detail]. */
export function judgeFoot({ top, tab, end }) {
  const out = [];
  if (top?.position === "sticky" && top.overflow) out.push(["from the top, the docked bar's foot on the pane's foot (±1px)", Math.abs(top.barBottom - top.paneBottom) <= 1, J(top)]);
  // Measured, never skipped, wherever a docked bar has rows running on under it.
  if (tab || (top?.position === "sticky" && top.overflow)) out.push(["a row under the bar reached by Tab scrolls clear of it", !!tab?.cover?.covered && tab.inRow === true && tab.rowBottom <= tab.barTop, J(tab)]);
  out.push(["at the end, the last Attached row at least 16px above the answer bar", !!end && end.lastBottom !== null && end.lastBottom <= end.barTop - FOOT_CLEARANCE, J(end)]);
  // A docked bar over a pane that scrolls; the phone's ends the ask (static), and a short ask's stands under its rows.
  if (top?.position === "sticky" && top.overflow) out.push(["at the end, the docked bar's foot still on the pane's foot (±1px)", !!end && Math.abs(end.barBottom - end.paneBottom) <= 1, J(end)]);
  return out;
}

/** What a cell's geometry must hold; each a [name, ok, detail]. */
export function judge(g, { finger, phone390 }) {
  if (!g) return [["the Attached rows are drawn", false, "no .lge"]];
  const all = (xs, f) => xs.every(f);
  return [
    ["no row is a subgrid", g.subgrid.length === 0, J(g.subgrid)],
    ...(g.label ? [["the Attached label at most 16px above the first row", g.attachedGap !== null && g.attachedGap <= 16, J(g.attachedGap)]] : []),
    ...(g.labelAxis === null ? [] : [["beside the rows, the label on the first name's line (±2px)", Math.abs(g.labelAxis) <= 2, J(g.labelAxis)]]),
    ["a recording's caption at most 6px under its name", g.titleCaption.length > 0 && all(g.titleCaption, (x) => x >= 0 && x <= 6), J(g.titleCaption)],
    ["rows 6 to 14px apart", all(g.rowGaps, (x) => x >= 6 && x <= 14), J(g.rowGaps)],
    ...(phone390 ? [["an unplayed recording at most 110px tall at 390", all(g.unplayed, (x) => x <= 110), J(g.unplayed)]] : []),
    ...(finger ? [["every press 44px for a finger", g.short.length === 0, J(g.short)]] : []),
    ["a press on a caption, the tile or the row's edge reaches its name", g.missed.length === 0, J(g.missed)],
    ["a name with no caption on the tile's centre line (±2px), one at least measured", (g.centred ?? []).length > 0 && all(g.centred, (x) => Math.abs(x) <= 2), J(g.centred)],
    ["nothing past its row's edge", g.past.length === 0, J(g.past)],
    ["nothing scrolls sideways", g.scrollX <= 1, J(g.scrollX)],
    ["no name underlined at rest", g.underlined.length === 0, J(g.underlined)],
    ["the code face only on an untitled file's own name", all(g.faces, (f) => f.mono === f.code), J(g.faces.filter((f) => f.mono !== f.code))],
  ];
}

// --------------------------------------------------------------------------------------------------------- the seed

/**
 * The hub's `files` read stood in for (as ask-rich-attachments does): real, short recordings (WAV), a picture. A file may
 * be a promise of one: its read is held until that settles (`undefined`: no such file).
 */
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
/**
 * A fourth ask's one recording, its name with no ending, so the type its asker gave is what it is read as: another type
 * for it is read again in the row already drawn (`attachmentKeys` goes by its kind and path; another path is another row).
 */
const RAW = { kind: "file", at: "vo/scene-2-me", title: "Scene 2 — Your Voice (Me)", note: "The raw take", media_type: "audio/mpeg" };
const FAKE_FILES = `(() => {
  const W = (window.__ev = { calls: [], files: {} });
  const p = __pill.the();
  p.files = async (args) => {
    if (args.what === "file") W.calls.push({ thread: args.thread ?? null, path: args.path });
    const f = await W.files[args.path];
    return f === undefined ? { piece: { error: "No such file" } } : { piece: f };
  };
  const bin = (b64) => ({ size: atob(b64).length, base64: b64 });
  const wav = (() => {
    const n = 1600, rate = 8000, b = new Uint8Array(44 + n), v = new DataView(b.buffer);
    const s = (o, t) => [...t].forEach((c, i) => (b[o + i] = c.charCodeAt(0)));
    s(0, "RIFF"); v.setUint32(4, 36 + n, true); s(8, "WAVE"); s(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true); s(36, "data"); v.setUint32(40, n, true); b.fill(128, 44);
    return btoa(String.fromCharCode(...b));
  })();
  for (const f of ["vo/scene-1-me.wav", "vo/scene-5-me.wav", "vo/scene-1-daniel.wav", "vo/scene-3-me.wav"]) W.files[f] = bin(wav);
  // What the raw take is once it is sent again whole (its reread phase); until then, nothing that plays.
  W.take = bin(wav);
  W.files[${J(RAW.at)}] = bin(btoa("not really a recording"));
  W.files["out/launch-cut.webm"] = bin(btoa("not really a clip"));
  W.files["out/storyboard.png"] = bin(${J(PNG)});
  W.files["docs/script-v3.pdf"] = bin(btoa("%PDF-1.4 not really a document %%EOF"));
  W.files["out/notes.md"] = { size: 9, text: "The notes" };
  return true;
})()`;

const attached = (page) => [
  { kind: "file", at: "vo/scene-1-me.wav", title: "Scene 1 — Your Voice (Me)", note: "Warm, unhurried read, 0:42" },
  { kind: "file", at: "vo/scene-5-me.wav", title: "Scene 5 — Your Voice (Me)", note: "Second take, slower on the product name and the close" },
  { kind: "file", at: "vo/scene-1-daniel.wav", title: "Scene 1 — Daniel (British Presenter)", note: "British presenter voice, for comparison" },
  { kind: "file", at: "vo/scene-3-me.wav", title: "Scene 3 — Your Voice (Me)" },
  { kind: "file", at: "out/launch-cut.webm" },
  { kind: "file", at: "out/storyboard.png", title: "Storyboard, frame 12", note: "The new opening" },
  { kind: "page", page },
  { kind: "file", at: "docs/script-v3.pdf" },
  { kind: "file", at: "out/notes.md" },
  { kind: "link", at: "https://example.com/brand/voice", title: "Brand voice guide" },
];

/** Frame 13 as it was kept (the picture, and bytes of its own after its end, so no other is kept by its hash). */
const FRAME_BYTES = Buffer.concat([Buffer.from(PNG, "base64"), Buffer.from("frame 13")]);
/**
 * A third ask: a file that is a picture by a hash the hub no longer keeps (`seed` lets it go once the ask is raised: the
 * hub refuses an ask that names one it does not keep), so it cannot be read (askMedia's own words for
 * it), its name longer than its 240px shape; and a picture where its thread runs that is not there yet (so its name, a
 * button, takes its place). `file`s, not legacy `picture`s: those say only "A picture" whatever went wrong.
 */
const FRAME = { kind: "file", at: `sha256:${createHash("sha256").update(FRAME_BYTES).digest("hex")}`, title: "Frame 13, the opening shot of the first cut before the grade", note: "The frame from the first cut" };
const LATER = { kind: "file", at: "out/frame-14.png", title: "Frame 14", note: "The frame after the cut" };
const faults = () => [FRAME, LATER];

/** A second ask whose first row has no caption (a web link with no note): the Attached label on its name's centre line. */
const bare = () => [
  { kind: "link", at: "https://example.com/brand/voice", title: "Brand voice guide" },
  { kind: "file", at: "out/notes.md" },
];

// ---------------------------------------------------------------------------------------------------- the demo, a hub

function freePort() {
  return new Promise((res, rej) => {
    const s = createServer();
    s.on("error", rej);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => res(port));
    });
  });
}

async function startDemo() {
  const port = await freePort();
  const dir = mkdtempSync(join(tmpdir(), "pill-ask-attached-"));
  const demo = spawn(process.execPath, [join(APP, "demo/run.mjs"), "--port", String(port), "--dir", dir, "--threads", "0"], { stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  demo.stderr.on("data", (d) => (log += d));
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error(`the demo did not start in 120s: ${log.slice(-3000)}`)), 120_000);
    demo.stdout.on("data", (d) => {
      log += d;
      if (String(d).includes("app: http")) clearTimeout(t), res();
    });
    demo.on("exit", (c) => (clearTimeout(t), rej(new Error(`the demo stopped (${c}): ${log.slice(-3000)}`))));
  });
  const world = JSON.parse(readFileSync(join(dir, "seeded.json"), "utf8"));
  return { port, dir, hub: join(dir, "hub"), world, demo };
}

const hubJson = (args) => JSON.parse(execFileSync(HUB, args, { maxBuffer: 64 << 20 }).toString());
const rows = (hub, kind) => hubJson(["get", "rows", J({ kind }), "--data", hub]).result.map((r) => r.row);
const cmd = (hub, name, args) => hubJson(["cmd", name, J(args), "--data", hub]);
const madeId = (out) => out?.result?.output?.row?.id ?? out?.output?.row?.id ?? out?.result?.row?.id ?? out?.row?.id ?? null;

/** One ask for every cell (raised by the member, in a Hive discussion), as the rich test raises its own. */
function seed(demo) {
  const project = demo.world.projects[0];
  const hive = new Set(rows(demo.hub, "role").filter((r) => r.project_role === "hive").map((r) => r.id));
  const discussion = rows(demo.hub, "thread").find((t) => t.project === project && hive.has(t.role) && t.state !== "archived" && !(Number(t.snoozed_until ?? 0) > Date.now()) && t.origin?.kind !== "routine" && t.parent?.as !== "helper");
  if (!discussion) throw new Error("the seed has no Hive discussion");
  const page = madeId(cmd(demo.hub, "page.create", { project, title: "Launch film script", kind: "markdown", content: "# Launch film script\n\nScene 1 opens on the city at dawn." }));
  if (!page) throw new Error("no page made");
  const title = "Which voice-over goes in the launch film";
  cmd(demo.hub, "ask.raise", {
    thread: discussion.id,
    title,
    context: "Three voice-over takes are ready for the launch film. Pick the one that ships; the storyboard and the script go with them.",
    blocking: false,
    figures: [
      { label: "Runtime", value: "1:58", note: "under the 2:00 cap" },
      { label: "Loudness", value: "-14 LUFS", note: "the streaming target" },
    ],
    attachments: attached(page),
    parts: [
      { kind: "approve", action: "Ship Scene 1 with my voice", does: "Locks the voice-over for the final mix.", where: "the launch film", undo: "Swap the take before the mix" },
      { kind: "sign_off", what: "The final mix of the launch film", proofs: [{ what: "Mix review passed", version: "v3" }, { what: "Loudness check, -14 LUFS", version: "v3" }] },
    ],
  });
  const ask = rows(demo.hub, "ask").find((a) => a.title === title && a.state === "open");
  if (!ask) throw new Error("the ask was not raised");
  const bareTitle = "Which notes go with the voice-over";
  cmd(demo.hub, "ask.raise", {
    thread: discussion.id,
    title: bareTitle,
    context: "The brand voice guide and the session notes, for the take that ships.",
    blocking: false,
    attachments: bare(),
    parts: [{ kind: "approve", action: "Use these notes", does: "Hands the notes to the mix.", where: "the launch film", undo: "Swap the notes before the mix" }],
  });
  const bareAsk = rows(demo.hub, "ask").find((a) => a.title === bareTitle && a.state === "open");
  if (!bareAsk) throw new Error("the captionless ask was not raised");
  const faultTitle = "Which frame opens the cut";
  const frameAt = cmd(demo.hub, "picture.upload", { data: FRAME_BYTES.toString("base64") })?.result?.output?.at;
  if (frameAt !== FRAME.at) throw new Error(`Frame 13 was not kept by its hash: ${J(frameAt)}`);
  cmd(demo.hub, "ask.raise", {
    thread: discussion.id,
    title: faultTitle,
    context: "The frame the hub no longer keeps, for the opening of the cut.",
    blocking: false,
    attachments: faults(),
    parts: [{ kind: "approve", action: "Open on this frame", does: "Sets the opening frame of the cut.", where: "the launch film", undo: "Pick another frame before the mix" }],
  });
  const faultAsk = rows(demo.hub, "ask").find((a) => a.title === faultTitle && a.state === "open");
  if (!faultAsk) throw new Error("the faults ask was not raised");
  // Gone from the hub now, as its ask says. Not there to remove: this throws, never a picture that could be read.
  rmSync(join(demo.hub, "pictures", FRAME.at.slice("sha256:".length)));
  const rawTitle = "Whether the raw take is good enough";
  cmd(demo.hub, "ask.raise", {
    thread: discussion.id,
    title: rawTitle,
    context: "The raw take of the second scene, for the cut.",
    blocking: false,
    attachments: [RAW],
    parts: [{ kind: "approve", action: "Use the raw take", does: "Puts the raw take in the cut.", where: "the launch film", undo: "Swap the take before the mix" }],
  });
  const rawAsk = rows(demo.hub, "ask").find((a) => a.title === rawTitle && a.state === "open");
  if (!rawAsk) throw new Error("the raw take's ask was not raised");
  return {
    project,
    discussion: discussion.id,
    ask: ask.id,
    title,
    count: attached(page).length,
    bare: { ask: bareAsk.id, title: bareTitle, count: bare().length },
    faults: { ask: faultAsk.id, title: faultTitle, count: faults().length },
    raw: { ask: rawAsk.id, title: rawTitle, count: 1 },
  };
}

// ------------------------------------------------------------------------------------------------------------- cells

const DEVICES = [
  { name: "desktop", width: 1440, height: 900, finger: false, dsf: 1 },
  { name: "tablet", width: 834, height: 1194, finger: true, dsf: 1 },
  { name: "phone", width: 390, height: 844, finger: true, dsf: 2 },
  { name: "phone-l", width: 440, height: 956, finger: true, dsf: 2 },
];
const MODES = [
  { name: "dark", param: "ink" },
  { name: "light", param: "paper" },
];
const UA = {
  tablet: "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
  phone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
};

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const list = (s) => (s ?? "").split(",").map((x) => x.trim()).filter(Boolean);

async function runCell(engine, browser, demo, s, cell, report, emit) {
  const { device, mode } = cell;
  const rec = { id: cell.id, engine: engine, checks: [], geometry: {}, shots: [], errors: [] };
  report.cells.push(rec);
  let step = "boot";
  const check = (name, ok, detail = "") => {
    rec.checks.push({ step, name, ok: !!ok, detail: ok ? "" : String(detail).slice(0, 1200) });
    if (!ok) console.log(`  ✖ ${cell.id} [${step}] ${name}: ${String(detail).slice(0, 300)}`);
  };
  const mobileUa = engine === "webkit" ? UA[device.name.startsWith("phone") ? "phone" : device.name] : undefined;
  const ctx = await browser.newContext({
    viewport: { width: device.width, height: device.height },
    deviceScaleFactor: device.dsf,
    hasTouch: device.finger,
    isMobile: device.finger,
    ...(mobileUa ? { userAgent: mobileUa } : {}),
    colorScheme: mode.name,
  });
  await ctx.addInitScript("globalThis.__PILL_TEST__ = true;");
  const page = await ctx.newPage();
  page.on("pageerror", (e) => {
    rec.errors.push(String(e?.message ?? e).slice(0, 400));
    check("no uncaught error in the page", false, String(e?.stack ?? e));
  });
  const run = (expr) => page.evaluate(expr);
  const until = async (expr, ms = 20_000) => {
    const end = Date.now() + ms;
    for (;;) {
      const v = await page.evaluate(expr).catch(() => null);
      if (v) return v;
      if (Date.now() > end) throw new Error(`not in time: ${expr.slice(0, 240)}`);
      await sleep(80);
    }
  };
  const shoot = async (state, within = ".main") => {
    await sleep(350);
    const name = `${cell.id}-${state}`;
    const png = await page.screenshot({ path: join(report.out, `${name}.png`), animations: "disabled" });
    const sha = createHash("sha256").update(png).digest("hex");
    rec.shots.push({ file: `${name}.png`, state, bytes: png.length, sha256: sha });
    if (emit(state)) {
      // A light copy for the job's log: CSS pixels, the pane the state is about (the screen where it cannot be found).
      const clip = await run(`(() => { const e = document.querySelector(${J(within)}); if (!e) return null; const r = e.getBoundingClientRect(), x = Math.max(0, r.left), y = Math.max(0, r.top); const w = Math.min(innerWidth, r.right) - x, h = Math.min(innerHeight, r.bottom) - y; return w > 40 && h > 40 ? { x, y, width: w, height: h } : null; })()`).catch(() => null);
      const jpg = await page.screenshot({ type: "jpeg", quality: 40, scale: "css", animations: "disabled", ...(clip ? { clip } : {}) });
      console.log(`IMG:${name}.jpg:${sha.slice(0, 12)}:${jpg.toString("base64")}`);
    }
  };
  const phase = async (name, fn) => {
    step = name;
    try {
      await fn();
    } catch (e) {
      check("step completes", false, String(e?.stack ?? e));
      await shoot(`FAIL-${name}`).catch(() => {});
    }
  };
  const measure = async (where, scope) => {
    // Never across a re-sync: its cover (InitialSync, the sign-in gate) takes every press while it shows.
    await until(`!document.querySelector('.isgc, .gate')`, 30_000);
    const g = await run(GEOMETRY(scope));
    rec.geometry[where] = g;
    for (const [name, ok, detail] of judge(g, { finger: device.finger, phone390: device.width === 390 })) check(`${where}: ${name}`, ok, detail);
  };
  // An ask read in full (Inbox), every one of its `count` rows drawn.
  const readInFull = async ({ ask, title, count }) => {
    const drawn = `[...document.querySelectorAll('.main.akv')].some((v) => v.textContent.includes(${J(title)}) && v.querySelectorAll('.lge.akl-at > li').length >= ${count})`;
    await run(`(location.hash = ${J(`#/inbox/${encodeURIComponent(ask)}`)}, true)`);
    const landed = await until(drawn, 20_000).catch(() => false);
    if (landed) return;
    // As the rich test reads it: from the project's Needs you.
    await run(`__pill.go({ project: ${J(s.project)}, screen: { kind: "needs" } })`);
    await until(`(() => { for (const b of document.querySelectorAll('.gp h2 .fw[aria-expanded=false]')) b.click(); for (const b of document.querySelectorAll('.gp .sa')) b.click(); return [...document.querySelectorAll('.ar')].some((r) => r.textContent.includes(${J(title)})); })()`);
    await run(`[...document.querySelectorAll('.ar')].find((r) => r.textContent.includes(${J(title)})).click()`);
    await until(drawn);
  };
  // The ask read in full against its answer bar (FOOT): its three readings judged, under `where`.
  const foot = async (where) => {
    if (!(await run(FOOT.setup))) return check(`${where}: the answer bar is drawn`, false, "no .akb");
    const top = await run(FOOT.top);
    let tab = null;
    // Only a docked bar has rows under it: the phone's ends the ask.
    if (top.position === "sticky" && top.overflow) {
      const cover = await run(FOOT.cover);
      if (cover.covered && cover.prevClear) {
        await page.keyboard.press("Tab");
        await sleep(300);
        tab = await run(FOOT.after);
      }
      tab = { cover, ...(tab ?? {}) };
    }
    const end = await run(FOOT.end);
    rec.geometry[`${where}Foot`] = { top, tab, end };
    for (const [name, ok, detail] of judgeFoot({ top, tab, end })) check(`${where}: ${name}`, ok, detail);
    return { top, tab, end };
  };
  const ROW = (text) => `[...document.querySelectorAll('.main.akv .lge li')].find((li) => li.querySelector('.lge-t')?.textContent.trim() === ${J(text)})`;

  try {
    await phase("boot", async () => {
      await page.goto(`http://127.0.0.1:${demo.port}/?mode=${mode.param}`);
      await until(`typeof __pill !== 'undefined' && !!document.querySelector('.col, .u-dock, .main')`, 45_000);
      await until(`document.documentElement.dataset.mode === ${J(mode.param)}`, 10_000);
      await run(FAKE_FILES);
      const env = await run(`({ coarse: matchMedia('(pointer: coarse)').matches, iw: innerWidth, at: document.documentElement.dataset.uAt ?? null })`);
      rec.env = env;
      check(`the viewport is ${device.width} wide`, env.iw === device.width, J(env));
    });

    await phase("read-in-full", async () => {
      await readInFull(s);
      await until(`!!document.querySelector('.main.akv .lge .lge-pic img[src^="blob:"]')`, 15_000);
      check("nothing played is read before Play", !(await run(`__ev.calls.some((c) => /\\.wav|\\.webm/.test(c.path))`)));
      await measure("attached", `document.querySelector('.main.akv .lge.akl-at')`);
      const proofs = await run(PROOFS(`document.querySelector('.main.akv')`));
      rec.geometry.proofs = proofs;
      for (const [name, ok, detail] of judgeProofs(proofs, 2)) check(`read in full: ${name}`, ok, detail);
      // The Measured table, then Attached, from the top of the screen.
      await run(`(() => { const r = document.querySelector('.main.akv .akl-bk'); r?.scrollIntoView({ block: 'start' }); return true; })()`);
      await shoot("attached");
      await run(`(() => { [...document.querySelectorAll('.main.akv h3')].find((h) => h.textContent.trim() === 'Proofs')?.scrollIntoView({ block: 'start' }); return true; })()`);
      await shoot("proofs");
    });

    await phase("end", async () => {
      // The answer bar docked on the pane's foot; scrolled to the end, the last row (Brand voice guide) clear above it.
      const f = await foot("end");
      // Never vacuous on a desktop: there the bar is docked over an ask taller than its pane, with rows under it.
      if (device.name === "desktop") check("end: on a desktop the bar is docked over an ask taller than its pane", f?.top?.position === "sticky" && f.top.overflow, J(f?.top));
      // The picture is the end state at rest: the row reached by Tab above keeps no focus tint into it.
      await run(`(document.activeElement?.blur?.(), true)`);
      await shoot("end");
    });

    // An iPad's home indicator (#24394 P2-1): the wide frame's pane pads it (app.css), and the docked bar reaches past
    // it to the edge with its buttons clear of it. A headless browser has no safe area, so the tablet's 20px is set.
    if (device.name === "tablet")
      await phase("safe", async () => {
        await run(`(() => { const s = document.createElement('style'); s.id = 'shot-safe-b'; s.textContent = 'html:root{--u-safe-b:${IPAD_SAFE_B}px}'; document.head.append(s); return true; })()`);
        try {
          await sleep(200);
          const f = await foot("safe");
          // Never vacuous: the tablet's ask is taller than its pane, so the bar is docked over rows running on under it.
          check("safe: the bar is docked over an ask taller than its pane", f?.top?.position === "sticky" && f.top.overflow, J(f?.top));
          if (f) for (const [name, ok, detail] of judgeSafe(f.end)) check(`safe: ${name}`, ok, detail);
          await run(`(document.activeElement?.blur?.(), true)`);
          await shoot("safe");
        } finally {
          await run(`(document.getElementById('shot-safe-b')?.remove(), true)`);
        }
      });

    await phase("played", async () => {
      await run(`${ROW("Scene 3 — Your Voice (Me)")}.querySelector('button.lge-go').click(), ${ROW("launch-cut.webm")}.querySelector('button.lge-go').click()`);
      await until(`!!${ROW("Scene 3 — Your Voice (Me)")}.querySelector('audio.lge-au:not([hidden])') && ${ROW("launch-cut.webm")}.querySelector('button.lge-go')?.textContent.trim() === 'Open'`, 20_000);
      check("the player takes Play's place", !(await run(`!!${ROW("Scene 3 — Your Voice (Me)")}.querySelector('button.lge-go')`)));
      const clipWhy = await run(`${ROW("launch-cut.webm")}.querySelector(':scope > .q')?.textContent.trim() ?? null`);
      check("a clip that cannot be played says Playback unavailable", clipWhy === "Playback unavailable", J(clipWhy));
      await measure("played", `document.querySelector('.main.akv .lge.akl-at')`);
      await run(`(() => { ${ROW("Scene 3 — Your Voice (Me)")}.scrollIntoView({ block: 'center' }); return true; })()`);
      await shoot("played");
    });

    await phase("reread", async () => {
      // A recording that cannot be played, then read again: its asker's type for it put right, the take sent again whole.
      // No command changes what an open ask brings, so its row is stood in for as the copy tells it (`watchRow`).
      await run(`(() => {
        const c = __pill.the(), watch = c.watchRow.bind(c), id = ${J(s.raw.ask)};
        const k = (window.__raw = { as: null, told: new Map() });
        const typed = (row) => (k.as && row ? { ...row, attachments: (row.attachments ?? []).map((a) => ({ ...a, media_type: k.as })) } : row);
        c.watchRow = (kind, key, fn) => {
          if (kind !== "ask" || key !== id) return watch(kind, key, fn);
          const stop = watch(kind, key, (row, ...more) => (k.told.set(fn, [row, ...more]), fn(typed(row), ...more)));
          return () => (k.told.delete(fn), stop());
        };
        k.say = (type) => { k.as = type; for (const [fn, [row, ...more]] of [...k.told]) fn(typed(row), ...more); return k.told.size; };
        return true;
      })()`);
      await readInFull(s.raw);
      const LI = ROW(RAW.title);
      const STATE = `(() => { const li = ${LI}, q = li?.querySelector(':scope > .q'), au = li?.querySelector('audio.lge-au');
        return { same: !!li && li === window.__rawRow, says: q?.textContent.trim() ?? null, fault: !!q?.classList.contains('lge-f'), go: li?.querySelector('button.lge-go')?.textContent.trim() ?? null,
          player: !!au && !au.hidden, ready: au?.readyState ?? null, error: au?.error?.code ?? null }; })()`;
      await run(`(window.__rawRow = ${LI}, window.__rawRow.querySelector('button.lge-go').click(), true)`);
      await until(`!!${LI}?.querySelector(':scope > .q.lge-f') && !!${LI}?.querySelector('audio.lge-au')?.hidden`, 15_000).catch(() => {});
      const broke = await run(STATE);
      check("reread (precondition): a recording read but not played says Playback unavailable, its player put away", broke.same && broke.fault && broke.says === "Playback unavailable" && !broke.player && broke.error !== null, J(broke));
      // Read again, held: the words go as soon as what they were said of does, in the very row that said them.
      const told = await run(`(() => { window.__ev.files[${J(RAW.at)}] = new Promise((go) => (window.__raw.give = () => go(window.__ev.take))); return window.__raw.say("audio/wav"); })()`);
      check("reread (precondition): the row as it now is reaches the ask", told > 0, J(told));
      await until(`!${LI}?.querySelector(':scope > .q.lge-f')`, 10_000).catch(() => {});
      const held = await run(STATE);
      check("reread: read again as another type, the same row lets Playback unavailable go", held.same && !held.fault && held.says === RAW.note, J(held));
      await run(`(window.__raw.give(), true)`);
      await until(`(() => { const au = ${LI}?.querySelector('audio.lge-au'); return !!au && (au.readyState > 0 || !!au.error); })()`, 15_000).catch(() => {});
      await sleep(100);
      const plays = await run(STATE);
      check("reread: read, its player is back and nothing says it cannot be played", plays.same && plays.player && !plays.fault && plays.ready > 0 && plays.error === null, J(plays));
    });

    await phase("captionless", async () => {
      // The first row with no caption: its name on the tile's centre line (18px in), the label over the rows.
      await readInFull(s.bare);
      await until(`!document.querySelector('.isgc, .gate')`, 30_000);
      const g = await run(GEOMETRY(`document.querySelector('.main.akv .lge.akl-at')`));
      rec.geometry.captionless = g;
      check("captionless: the first row has no caption", g?.first === "bare", J(g?.first));
      check("captionless: its name on the tile's centre line (±2px)", (g?.centred ?? []).length > 0 && g.centred.every((x) => Math.abs(x) <= 2), J(g?.centred));
      // `labelAxis` is read only of a label beside the rows, and a gap under 0 is a label not over them.
      check("captionless: the label over the rows, never beside them", g?.label === true && g.labelAxis === null && g.attachedGap >= 0, J({ label: g?.label, labelAxis: g?.labelAxis, attachedGap: g?.attachedGap }));
      check("captionless: the Attached label at most 16px above the first row", g?.attachedGap !== null && g?.attachedGap <= 16, J(g?.attachedGap));
      // A short ask: its last row (notes.md) at least 16px above the bar under it.
      await foot("captionless");
      await run(`(() => { document.querySelector('.main.akv .lge.akl-at')?.closest('.akl-r')?.scrollIntoView({ block: 'center' }); return true; })()`);
      await shoot("captionless");
    });

    await phase("focus", async () => {
      // Reached by the keyboard: from the control before it, Tab onto the picture, as a person's Tab would.
      await readInFull(s);
      await until(`!!document.querySelector('.main.akv .lge .lge-pic img[src^="blob:"]')`, 15_000);
      const placed = await run(`(() => {
        const all = [...document.querySelectorAll('.main.akv .lge.akl-at :is(button, a[href])')].filter((e) => e.getClientRects().length);
        const pic = document.querySelector('.main.akv .lge.akl-at .lge-media .lge-pic');
        const i = all.indexOf(pic);
        if (i < 1) return false;
        pic.closest('li').scrollIntoView({ block: 'center' });
        all[i - 1].focus();
        return true;
      })()`);
      check("focus: a control stands before the picture", placed, J(placed));
      await page.keyboard.press("Tab");
      await sleep(200);
      const st = await run(`(() => {
        const a = document.activeElement, li = a?.closest('li');
        const rest = li?.parentElement.querySelector(':scope > li.lge-item:not(.lge-media)');
        return { pic: !!a?.classList.contains('lge-pic'), visible: !!a?.matches(':focus-visible'), outline: a ? getComputedStyle(a).outlineStyle : null,
          row: li ? getComputedStyle(li).backgroundColor : null, rest: rest ? getComputedStyle(rest).backgroundColor : null };
      })()`);
      rec.geometry.focus = st;
      check("focus: Tab lands on the picture, focus-visible", st.pic && st.visible, J(st));
      check("focus: the picture row tinted past its rest, never outlined", !!st.row && !!st.rest && st.row !== st.rest && st.outline === "none", J(st));
      await shoot("focus");
    });

    await phase("faults", async () => {
      // A picture the hub cannot give: askMedia's two words, on the row's fault line.
      await readInFull(s.faults);
      const why = await until(`(() => { const q = document.querySelector('.main.akv .lge.akl-at > li .q.lge-f'); return q ? q.textContent.trim() : null; })()`, 20_000).catch(() => null);
      rec.geometry.faults = { why };
      check("faults: a picture the hub cannot give says Preview unavailable", why === "Preview unavailable", J(why));
      await run(`(() => { document.querySelector('.main.akv .lge.akl-at')?.closest('.akl-r')?.scrollIntoView({ block: 'center' }); return true; })()`);
      await shoot("faults");
    });

    await phase("refocus", async () => {
      // The faults ask, on from `faults`: Frame 13 (a hash, a bare row once it cannot be read) above Frame 14 (a file
      // where its thread runs, not there yet: its name a button). The hub's answer for Frame 13 is stood in for, held,
      // refused or given as each step asks; the line opening again is said as the engine says it (sync.ts onLineOpen,
      // `link()` up by one), so what could not be read is read again.
      const F13 = ROW(FRAME.title), F14 = ROW(LATER.title);
      const PIC13 = `${F13}?.querySelector(':scope > button.lge-pic')`, PIC14 = `${F14}?.querySelector(':scope > button.lge-pic')`;
      // Another control, once it is found below (`window.__other`).
      const OTHER = `window.__other`;
      // Away (an app switch): `document.hasFocus()` false, and no focus or blur said for a `.focus()` among the rows or on
      // the other control, as a browser says none. `goAway` leaves from `pic`, focused; `BACK` puts both right again.
      const HUSHED = `['focus', 'blur', 'focusin', 'focusout']`;
      const goAway = (pic) => run(`(() => {
        const b = ${pic};
        if (!b) return null;
        b.focus({ preventScroll: true });
        b.dispatchEvent(new FocusEvent('blur'));
        const list = b.closest('ul');
        window.__hush = (e) => { if (e.target instanceof Node && (list.contains(e.target) || e.target === ${OTHER})) e.stopImmediatePropagation(); };
        for (const t of ${HUSHED}) window.addEventListener(t, window.__hush, true);
        document.hasFocus = () => false;
        return { pic: document.activeElement === b, away: !document.hasFocus() };
      })()`);
      const BACK = `(() => { if (window.__hush) for (const t of ${HUSHED}) window.removeEventListener(t, window.__hush, true); delete window.__hush; delete document.hasFocus; return true; })()`;
      // Whatever happens in `fn`, the page is not left away: what runs after it is told of the focus as ever.
      const whileAway = async (fn) => {
        try {
          await fn();
        } finally {
          await run(BACK).catch(() => {});
        }
      };
      const ready = await run(`(() => {
        const c = __pill.the(), read = c.picture.bind(c), at = ${J(FRAME.at)};
        if (typeof __pill.line?.open !== "function") return false;
        const k = (window.__pk = { mode: "hold", gate: null, asked: 0 });
        c.picture = (a) => {
          if (a !== at) return read(a);
          k.asked++;
          if (k.mode === "pass") return Promise.resolve({ media_type: "image/png", data: ${J(PNG)} });
          if (k.mode === "fail") return Promise.reject(new Error("no picture is kept there"));
          return new Promise((go, no) => (k.gate = { go, no }));
        };
        // How many \`onLineOpen\` were told: none, and nothing on the page can hear the line come back.
        k.bump = () => __pill.line.open();
        return true;
      })()`);
      check("refocus: the line's opening can be said", ready, J(ready));
      if (!ready) return;
      const asked = () => run(`window.__pk.asked`);
      // Both rows at rest: why said, Frame 14's name a button, Frame 13's a bare name.
      const atRest = `(!!${F13}?.querySelector('.q.lge-f') && !!${F14}?.querySelector(':scope > button.lge-open'))`;
      await until(atRest, 15_000);

      // Read again, held: the picture back in its shape, its long name to the row's width.
      let n = await asked();
      const told = await run(`window.__pk.bump()`);
      check("refocus: the line's opening is heard (onLineOpen subscribed)", typeof told === "number" && told > 0, J(told));
      const held = await until(`window.__pk.asked > ${n} && !!${F13}?.querySelector(':scope > button.lge-pic > .lge-sk') && !!${F14}?.querySelector(':scope > button.lge-open')`, 15_000).then(() => true, () => false);
      check("refocus: the line open again, the picture is read again, held in its shape", held, J(await run(`${F13}?.outerHTML.slice(0, 400) ?? null`)));
      const sk = await run(`(() => {
        const li = ${F13}, b = li.querySelector(':scope > button.lge-pic'), sk = b.querySelector('.lge-sk'), cap = b.querySelector('.lge-t');
        li.scrollIntoView({ block: 'center' });
        const cs = () => getComputedStyle(li), room = () => li.clientWidth - parseFloat(cs().paddingLeft) - parseFloat(cs().paddingRight);
        const out = { w: Math.round(sk.getBoundingClientRect().width), h: Math.round(sk.getBoundingClientRect().height), room: Math.round(room()), cap: Math.round(cap.getBoundingClientRect().width), capCut: cap.scrollWidth > cap.clientWidth + 1 };
        const was = li.style.cssText;
        li.style.cssText = was + ';width:180px;box-sizing:border-box';
        const s = sk.getBoundingClientRect(), r = li.getBoundingClientRect();
        out.narrow = { w: Math.round(s.width), h: Math.round(s.height), room: Math.round(room()), inside: s.right <= r.right - parseFloat(cs().paddingRight) + 0.5, over: li.scrollWidth - li.clientWidth };
        li.style.cssText = was;
        return out;
      })()`);
      rec.geometry.refocusShape = sk;
      check("refocus: held, 240 by 150 (or its row's width, narrower)", sk.w === Math.min(240, sk.room) && sk.h === 150, J(sk));
      check("refocus: in a 180px row, as wide as the row lets it be, never past it", sk.narrow.w === sk.narrow.room && sk.narrow.w < 240 && sk.narrow.h === 150 && sk.narrow.inside && sk.narrow.over <= 0, J(sk.narrow));
      check("refocus: its long name runs past 240px to the row's width, never cut at the shape's", (sk.room <= 240 || sk.cap > 240) && (!sk.capCut || sk.cap >= sk.room - 1), J(sk));

      // Reached by the keyboard: Shift+Tab from Frame 14's name onto the picture still read.
      await run(`(${F14}.querySelector(':scope > button.lge-open').focus(), true)`);
      await page.keyboard.press("Shift+Tab");
      await sleep(150);
      const onPic = await run(`(() => { const a = document.activeElement; return { pic: a === ${F13}?.querySelector(':scope > button.lge-pic'), visible: !!a?.matches(':focus-visible') }; })()`);
      check("refocus: Shift+Tab lands on the picture still read, focus-visible", onPic.pic && onPic.visible, J(onPic));

      // It cannot be read: the bare row takes the focus, tinted past its rest (Frame 14's row), never outlined.
      await run(`(window.__pk.gate.no(new Error("no picture is kept there")), true)`);
      const ROW_STATE = `(() => { const li = ${F13}, a = document.activeElement, cs = getComputedStyle(li);
        return { row: a === li, body: a === document.body, pic: a === li.querySelector(':scope > button.lge-pic'), what: a === document.body ? 'body' : (a?.className?.baseVal ?? a?.className ?? a?.tagName ?? null),
          visible: li.matches(':focus-visible'), tabindex: li.getAttribute('tabindex'), outline: cs.outlineStyle, bg: cs.backgroundColor, rest: getComputedStyle(${F14}).backgroundColor,
          why: li.querySelector('.q.lge-f')?.textContent.trim() ?? null, mark: li.querySelector(':scope > .lge-ic use')?.getAttribute('href') ?? null }; })()`;
      await until(`document.activeElement === ${F13} && !!${F13}.querySelector('.q.lge-f')`, 10_000).catch(() => {});
      const failed = await run(ROW_STATE);
      rec.geometry.refocusFailed = failed;
      check("refocus: cannot be read, its bare row takes the focus (tabindex -1), never the page's body", failed.row && failed.tabindex === "-1" && failed.why === "Preview unavailable" && failed.mark === "#i-img", J(failed));
      check("refocus: the bare row reached by the keyboard tinted past its rest, never outlined", failed.visible && failed.bg !== failed.rest && failed.outline === "none", J(failed));
      await run(`(${F13}.scrollIntoView({ block: 'center' }), true)`);
      await shoot("faultfocus");

      // Read again while its row holds the focus: the picture takes it back, the row's tabindex gone.
      n = await asked();
      await run(`window.__pk.bump()`);
      await until(`window.__pk.asked > ${n} && document.activeElement === ${F13}?.querySelector(':scope > button.lge-pic')`, 10_000).catch(() => {});
      const back = await run(ROW_STATE);
      check("refocus: read again, the picture takes the focus back from its row, the row's tabindex gone", back.pic && back.tabindex === null, J(back));

      // And refused again: back to its row, which lets its tabindex go as it is left.
      await run(`(window.__pk.gate.no(new Error("no picture is kept there")), true)`);
      await until(`document.activeElement === ${F13} && !!${F13}.querySelector('.q.lge-f')`, 10_000).catch(() => {});
      const again = await run(ROW_STATE);
      check("refocus: refused again, its row takes the focus again", again.row && again.tabindex === "-1", J(again));
      // A window or app switch (Cmd/Alt+Tab, an iPad's app switcher) blurs the row still the page's focus: its tabindex
      // kept, so it holds the focus on return; the blur that leaves it (next) still lets it go.
      const switched = await run(`(() => { const li = ${F13}; li.dispatchEvent(new FocusEvent('blur')); return { row: document.activeElement === li, tabindex: li.getAttribute('tabindex') }; })()`);
      check("refocus: a window or app switch keeps the row's tabindex, the focus still its own", switched.row && switched.tabindex === "-1", J(switched));
      // Another control, drawn and outside the Attached rows (the answer bar's, or any other the ask shows).
      await run(`(window.__other = [...document.querySelectorAll('.main.akv .akb button:not([disabled]), .main.akv button:not([disabled])')].find((b) => !b.closest('.lge') && b.getClientRects().length && getComputedStyle(b).visibility !== 'hidden' && !b.closest('[inert]')) ?? null, true)`);
      const left = await run(`(() => { const o = ${OTHER}; if (!o) return null; o.focus({ preventScroll: true }); return { other: document.activeElement === o, tabindex: ${F13}.getAttribute('tabindex') }; })()`);
      check("refocus: left for another control, the row lets its tabindex go", !!left && left.other && left.tabindex === null, J(left));

      // Read again, held, its picture focused, then a window or app switch: the picture's blur, still the page's focus,
      // keeps it the picture's, so refused while the member is away its bare row takes the focus, never the page's body.
      await run(`(window.__pk.mode = "hold", true)`);
      n = await asked();
      await run(`window.__pk.bump()`);
      await until(`window.__pk.asked > ${n} && !!${F13}?.querySelector(':scope > button.lge-pic > .lge-sk')`, 10_000).catch(() => {});
      const awayPic = await run(`(() => { const b = ${F13}?.querySelector(':scope > button.lge-pic'); if (!b) return null; b.focus({ preventScroll: true }); b.dispatchEvent(new FocusEvent('blur')); return { pic: document.activeElement === b }; })()`);
      // A precondition only (a synthetic blur never moves the focus): what it holds is told by the refusal next.
      check("refocus (precondition): the picture still read holds the page's focus through a synthetic switch's blur", !!awayPic?.pic, J(awayPic));
      await run(`(window.__pk.gate.no(new Error("no picture is kept there")), true)`);
      await until(`document.activeElement === ${F13} && !!${F13}.querySelector('.q.lge-f')`, 10_000).catch(() => {});
      const awayFault = await run(ROW_STATE);
      check("refocus: refused while away from a picture's focus, its bare row takes it (tabindex -1), never the page's body", awayFault.row && awayFault.tabindex === "-1" && !awayFault.body, J(awayFault));
      // Away again, and the focus moved meanwhile (a sheet's, a `.focus()`): the browser says the row no blur. On the
      // page's return the row lets its tabindex go, never left focusable once left.
      const moved = await run(`(() => {
        const li = ${F13}, o = ${OTHER};
        if (!o) return null;
        li.dispatchEvent(new FocusEvent('blur'));
        const hush = (e) => { if (e.target === li) e.stopImmediatePropagation(); };
        window.addEventListener('blur', hush, true);
        o.focus({ preventScroll: true });
        window.removeEventListener('blur', hush, true);
        const away = { other: document.activeElement === o, tabindex: li.getAttribute('tabindex') };
        window.dispatchEvent(new FocusEvent('focus'));
        return { away, back: { other: document.activeElement === o, tabindex: li.getAttribute('tabindex') } };
      })()`);
      check("refocus: the focus moved while away (no blur said), the row's tabindex still given until the page's return", !!moved && moved.away.other && moved.away.tabindex === "-1", J(moved));
      check("refocus: back from the switch with the focus moved on, the row lets its tabindex go", !!moved && moved.back.other && moved.back.tabindex === null, J(moved));

      // Read again with the focus on another control: never taken from it (refused again, the row as it was).
      await run(`(window.__pk.mode = "fail", true)`);
      n = await asked();
      await run(`window.__pk.bump()`);
      await until(`window.__pk.asked > ${n} && !!${F13}?.querySelector('.q.lge-f')`, 10_000).catch(() => {});
      await sleep(200);
      const kept = await run(`({ other: document.activeElement === ${OTHER}, tabindex: ${F13}.getAttribute('tabindex'), why: !!${F13}.querySelector('.q.lge-f') })`);
      check("refocus: read again with the focus elsewhere, the focus is never taken", kept.other && kept.tabindex === null && kept.why, J(kept));

      // Away, Frame 14 held, refused, read again and refused: its name (a button) stands in for its picture, each taking
      // the focus from the other with no focus event said, so the name's own is known from the page alone. Before its file
      // is there: a picture once drawn is not read again. (Frame 13 is refused at once throughout, its focus elsewhere.)
      const NAME14 = `${F14}?.querySelector(':scope > button.lge-open')`;
      const HELD14 = `!!${F14}?.querySelector(':scope > button.lge-pic > .lge-sk')`;
      const hold14 = () => run(`(window.__ev.files[${J(LATER.at)}] = new Promise((go) => (window.__pk.refuse14 = () => go(undefined))), window.__pk.bump())`);
      const refuse14 = async () => {
        await run(`(window.__pk.refuse14(), true)`);
        await until(`!!${F14}?.querySelector('.q.lge-f')`, 10_000).catch(() => {});
        await sleep(50);
      };
      const AT14 = `(() => { const li = ${F14}, a = document.activeElement; return { name: !!a && a === ${NAME14}, pic: !!a && a === ${PIC14}, other: !!a && a === ${OTHER}, body: a === document.body, held: ${HELD14}, why: li?.querySelector('.q.lge-f')?.textContent.trim() ?? null, tabindex: li?.getAttribute('tabindex') ?? null }; })()`;
      await hold14();
      await until(HELD14, 10_000);
      await whileAway(async () => {
        const gone = await goAway(PIC14);
        check("refocus away, its name (precondition): the picture still read holds the focus, the page away", !!gone?.pic && gone.away, J(gone));
        await refuse14();
        const name1 = await run(AT14);
        check("refocus away, its name: refused, the name that stands in for the picture takes the focus, never its row or the page's body", name1.name && name1.why === "Preview unavailable" && name1.tabindex === null, J(name1));
        await hold14();
        await until(`${HELD14} && document.activeElement === ${PIC14}`, 10_000).catch(() => {});
        const name2 = await run(AT14);
        check("refocus away, its name: read again, the name's focus (taken with no focus event) still known: the picture takes it back", name2.pic && name2.held, J(name2));
        await refuse14();
        const name3 = await run(AT14);
        check("refocus away, its name: refused again, the name takes the focus again", name3.name && name3.why === "Preview unavailable" && name3.tabindex === null, J(name3));
        const name4 = await run(`(() => {
          const o = ${OTHER};
          if (!o) return null;
          const from = document.activeElement === ${NAME14};
          o.focus({ preventScroll: true });
          const away = { from, other: document.activeElement === o, away: !document.hasFocus() };
          ${BACK};
          window.dispatchEvent(new FocusEvent('focus'));
          return { away, back: document.activeElement === o };
        })()`);
        check("refocus away, its name (precondition): the focus moved from it to another control while away, then the page's return", !!name4 && name4.away.from && name4.away.other && name4.away.away && name4.back, J(name4));
      });
      // Its focus was let go on that return: nothing focused since, the picture read again takes none for itself.
      await run(`(document.activeElement?.blur?.(), true)`);
      await hold14();
      await until(HELD14, 10_000).catch(() => {});
      await sleep(100);
      const name5 = await run(AT14);
      check("refocus away, its name: back with the focus moved on, the name's is let go: read again, the picture takes no focus", name5.held && name5.body && !name5.pic, J(name5));
      await refuse14();
      await run(`(delete window.__ev.files[${J(LATER.at)}], true)`);
      const name6 = await run(AT14);
      check("refocus away, its name: refused with the focus elsewhere, it takes none", !name6.held && name6.body && name6.why === "Preview unavailable", J(name6));

      // Frame 14's name, focused, and the file there now: read again, its picture takes the focus from its name.
      await run(`(${F14}.querySelector(':scope > button.lge-open').focus(), window.__ev.files[${J(LATER.at)}] = { size: atob(${J(PNG)}).length, base64: ${J(PNG)} }, true)`);
      await run(`window.__pk.bump()`);
      await until(`!!${PIC14} && document.activeElement === ${PIC14}`, 10_000).catch(() => {});
      const named = await run(`(() => { const a = document.activeElement, b = ${PIC14}; return { pic: !!b && a === b, body: a === document.body, what: a?.className ?? a?.tagName ?? null, open: !!${F14}.querySelector(':scope > button.lge-open') }; })()`);
      check("refocus: read again, the picture takes the focus from the name that stood in for it, never the page's body", named.pic && !named.open, J(named));
      await run(`(document.activeElement?.blur?.(), true)`);

      // Pressed with nothing focused, then behind something inert (a sheet over the ask), and refused: the bare row takes
      // no focus there, so it lets its tabindex go at once and the focus stays where it was.
      await run(`(window.__pk.mode = "hold", true)`);
      n = await asked();
      await run(`window.__pk.bump()`);
      await until(`window.__pk.asked > ${n} && !!${F13}?.querySelector(':scope > button.lge-pic > .lge-sk')`, 10_000).catch(() => {});
      // Drawn on the next flush (Solid batches), never read in the press's own task.
      await run(`(${F13}.querySelector(':scope > button.lge-pic').click(), true)`);
      await until(`${F13}?.querySelector(':scope > button.lge-pic')?.getAttribute('aria-busy') === 'true'`, 5_000).catch(() => {});
      const pressed = await run(`({ body: document.activeElement === document.body, busy: ${F13}?.querySelector(':scope > button.lge-pic')?.getAttribute('aria-busy') ?? null })`);
      check("refocus: a held picture pressed with nothing focused waits to open", pressed.body && pressed.busy === "true", J(pressed));
      // Each change to the row's tabindex, by the value it had: given (-1 over none), then let go at once (none over -1).
      await run(`(() => { const li = ${F13}, ti = (window.__ti = []); window.__tio = new MutationObserver((ms) => { for (const m of ms) ti.push(m.oldValue); }); window.__tio.observe(li, { attributes: true, attributeFilter: ['tabindex'], attributeOldValue: true }); li.parentElement.inert = true; window.__pk.gate.no(new Error("no picture is kept there")); return true; })()`);
      await until(`!!${F13}?.querySelector('.q.lge-f')`, 10_000).catch(() => {});
      await sleep(50);
      const inert = await run(`(() => { const li = ${F13}, out = { why: !!li.querySelector('.q.lge-f'), tabindex: li.getAttribute('tabindex'), body: document.activeElement === document.body, changes: window.__ti }; window.__tio.disconnect(); li.parentElement.inert = false; return out; })()`);
      check("refocus: refused behind something inert, the row's tabindex given and gone at once, the focus never moved", inert.why && inert.tabindex === null && inert.body && J(inert.changes) === J([null, "-1"]), J(inert));

      // Away (an app switch, `document.hasFocus()` false), where the browser says no focus or blur for a `.focus()`: a
      // refusal, a recovery and a refusal again, each moving the focus itself, then the focus moved on before the page's
      // return. Each move is read from the page, never from an event: the third flip still finds the picture's focus,
      // and the row taken while away lets its tabindex go on return, never left focusable.
      await run(`(window.__pk.mode = "hold", true)`);
      n = await asked();
      await run(`window.__pk.bump()`);
      await until(`window.__pk.asked > ${n} && !!${F13}?.querySelector(':scope > button.lge-pic > .lge-sk')`, 10_000).catch(() => {});
      await whileAway(async () => {
        const goneAway = await goAway(PIC13);
        check("refocus away (precondition): the picture holds the focus, the page away", !!goneAway?.pic && goneAway.away, J(goneAway));
        const AWAY = `(() => { const li = ${F13}, a = document.activeElement; return { row: a === li, pic: !!li && a === li.querySelector(':scope > button.lge-pic'), body: a === document.body, tabindex: li?.getAttribute('tabindex') ?? null, why: !!li?.querySelector('.q.lge-f') }; })()`;
        await run(`(window.__pk.gate.no(new Error("no picture is kept there")), true)`);
        await until(`!!${F13}?.querySelector('.q.lge-f')`, 10_000).catch(() => {});
        const away1 = await run(AWAY);
        check("refocus away: refused, its bare row takes the focus (tabindex -1)", away1.row && away1.tabindex === "-1" && away1.why, J(away1));
        n = await asked();
        await run(`window.__pk.bump()`);
        await until(`window.__pk.asked > ${n} && document.activeElement === ${PIC13}`, 10_000).catch(() => {});
        const away2 = await run(AWAY);
        check("refocus away: read again, the picture takes the focus back, the row's tabindex gone", away2.pic && away2.tabindex === null, J(away2));
        await run(`(window.__pk.gate.no(new Error("no picture is kept there")), true)`);
        await until(`!!${F13}?.querySelector('.q.lge-f')`, 10_000).catch(() => {});
        await sleep(50);
        const away3 = await run(AWAY);
        check("refocus away: refused again, the picture's focus (taken with no focus event) still known: its row takes it, never the page's body", away3.row && away3.tabindex === "-1" && !away3.body, J(away3));
        const away4 = await run(`(() => {
          const li = ${F13}, o = ${OTHER};
          if (!o) return null;
          o.focus({ preventScroll: true });
          const away = { other: document.activeElement === o, tabindex: li.getAttribute('tabindex') };
          ${BACK};
          window.dispatchEvent(new FocusEvent('focus'));
          return { away, back: { other: document.activeElement === o, tabindex: li.getAttribute('tabindex') } };
        })()`);
        check("refocus away: the focus moved on while away (no blur said), the row lets its tabindex go on the page's return", !!away4 && away4.away.other && away4.away.tabindex === "-1" && away4.back.other && away4.back.tabindex === null, J(away4));
      });
    });
  } finally {
    await ctx.close().catch(() => {});
  }
  const bad = rec.checks.filter((k) => !k.ok).length;
  console.log(`   ${bad ? "FAIL" : "pass"} ${cell.id}: ${rec.checks.length - bad}/${rec.checks.length} checks, ${rec.shots.length} shots`);
}

async function playwright() {
  const dir = process.env.PLAYWRIGHT_DIR;
  if (dir) return createRequire(join(resolve(dir), "package.json"))("playwright");
  return import("playwright");
}

async function main() {
  const out = resolve(arg("out", join(APP, "qa-out/ask-attached")));
  const engines = list(arg("engines", "chromium,webkit"));
  const only = list(arg("only", ""));
  const emitArg = arg("emit", "");
  // `--emit`: cells (every state) or `<cell>:<state>`, or all.
  const emits = (id) => (state) => emitArg === "all" || list(emitArg).some((e) => e === id || e === `${id}:${state}`);
  // Never wipes a folder that is not this script's output.
  if (existsSync(out) && readdirSync(out).length) {
    let tool = null;
    try {
      tool = JSON.parse(readFileSync(join(out, "manifest.json"), "utf8"))?.tool ?? null;
    } catch {}
    if (tool !== TOOL) {
      console.error(`ask-attached-shots: --out ${out} is not empty and holds no manifest.json of this script's (tool ${J(tool)}): not its output, so it is not wiped`);
      process.exit(2);
    }
  }
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  // The commit the pictures are of (`PILL_SHOT_SHA`), so a job's receipt ties to it; else the checkout's, if it has one.
  let sha = process.env.PILL_SHOT_SHA || null;
  if (!sha) {
    try {
      sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: APP, stdio: ["ignore", "pipe", "ignore"] }).toString().trim() || null;
    } catch {}
  }
  const report = { tool: TOOL, sha, out, started: new Date().toISOString(), browsers: {}, cells: [], ok: false };
  const save = () => writeFileSync(join(out, "manifest.json"), J(report, null, 2));
  let demo = null;
  let code = 1;
  try {
    const pw = await playwright();
    demo = await startDemo();
    const s = seed(demo);
    console.log(`demo on :${demo.port}; ask ${s.ask}; engines ${engines.join(", ")}; out ${out}`);
    for (const engine of engines) {
      const browser = await pw[engine].launch(engine === "chromium" && process.env.CHROME ? { executablePath: process.env.CHROME, args: ["--no-sandbox"] } : {});
      report.browsers[engine] = `${engine} ${browser.version()}`;
      try {
        for (const device of DEVICES)
          for (const mode of MODES) {
            const id = `${engine}-${device.name}-${mode.name}`;
            if (only.length && !only.includes(id)) continue;
            console.log(`== ${id}`);
            await runCell(engine, browser, demo, s, { id, device, mode }, report, emits(id)).catch((e) => {
              report.cells.push({ id, engine, checks: [{ step: "cell", name: "cell runs", ok: false, detail: String(e?.stack ?? e).slice(0, 1200) }], shots: [] });
              console.log(`  ✖ ${id}: ${e?.message ?? e}`);
            });
            save();
          }
      } finally {
        await browser.close().catch(() => {});
      }
    }
    report.ok = report.cells.length > 0 && report.cells.every((c) => c.checks.length > 0 && c.checks.every((k) => k.ok));
    code = report.ok ? 0 : 1;
  } catch (e) {
    report.harness_error = String(e?.stack ?? e).slice(0, 4000);
    console.error(`harness error: ${report.harness_error}`);
    code = 2;
  } finally {
    report.finished = new Date().toISOString();
    save();
    if (demo) {
      demo.demo.kill("SIGTERM");
      await sleep(500);
      rmSync(demo.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }
  const checks = report.cells.flatMap((c) => c.checks);
  const failed = checks.filter((k) => !k.ok).length;
  // The measured geometry, cell by cell, for the handoff (and for a run whose folder does not outlive it).
  for (const c of report.cells) {
    const g = c.geometry?.attached;
    const b = c.geometry?.captionless;
    if (g) console.log(`GEO ${c.id} attachedGap=${g.attachedGap} labelAxis=${g.labelAxis} titleCaption=${J(g.titleCaption)} rowGaps=${J(g.rowGaps)} unplayed=${J(g.unplayed)} centred=${J(g.centred)} scrollX=${g.scrollX}`);
    if (b) console.log(`GEO ${c.id} captionless first=${b.first} attachedGap=${b.attachedGap} labelAxis=${b.labelAxis} centred=${J(b.centred)}`);
  }
  console.log(`ASK_ATTACHED_SHOTS ${report.ok ? "PASS" : "FAIL"} sha=${report.sha ?? "-"} cells=${report.cells.length} checks=${checks.length - failed}/${checks.length} shots=${report.cells.reduce((a, c) => a + c.shots.length, 0)} exit=${code}`);
  process.exit(code);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
