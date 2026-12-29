// A spreadsheet's frozen panes over every kind of merge and border, read off real pictures in Chromium and WebKit
// (itm_01MAQE606A8R6FQHBPFWZ2W6EN, waves/active #73303). The app is not run: `freezeCss` and `measureFreeze` are lifted
// out of SpreadsheetEditor.tsx as they stand, with the app's own stylesheets, over tables drawn here as the app draws them.
// So hundreds of layouts are read in the time the app opens one; sheet-cell-edit-perf.mjs (--mode freeze) reads the app.
//
// Each layout is read at rest and scrolled down, across and both ways. Wherever two cells meet on screen:
//   missing   a file border one of them has there is not drawn         stray   a border neither has is
//   noline    no gridline either                                       thin / thick   a medium border is not its own 2px
//   break     a border that goes on past a row's or a column's line has a gap there
//   apart     the same between cells that only stand beside each other because one has scrolled: told, never failed alone
//   covered   a pane shows a cell that is not of its row or column
//   edge      past the panes' last line, what is scrolled under it shows through while the grid stands between cells
//
//   PLAYWRIGHT_DIR=<folder with node_modules/playwright> node test/webkit-qa/freeze-layouts.mjs
//     [--engines chromium,webkit] [--random 300] [--seed 1] [--only name,..] [--src <another SpreadsheetEditor.tsx>]
//     [--dsf 2] [--zoom 100] [--out report.json] [--shots <folder>] [--strict all|named|none (named)] [--jobs 4]
//     [--real 1] (Chromium alone, at the density as a display has it: emulated, it cuts a border to the page's whole pixels)

import { createRequire } from "node:module";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { pngPixels } from "../docs-paper-selection-probe.mjs";
import { liftFreeze } from "../freeze-css-lib.mjs";

const APP = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const arg = (name, or) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : or;
};
const ENGINES = arg("engines", "chromium,webkit").split(",");
const RANDOM = Number(arg("random", "0"));
const ONLY = arg("only", "").split(",").filter(Boolean);
const DSF = Number(arg("dsf", "2"));
const ZOOM = Number(arg("zoom", "100")) / 100;
const REAL = arg("real", "") === "1";
/** Whether a page px at this zoom and density is whole device pixels. */
const WHOLE = Number.isInteger(ZOOM * DSF);
const STRICT = arg("strict", "named");
const SHOTS = arg("shots", "");
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const [ROWS, COLS] = [26, 9];

// --------------------------------------------------------------------------------------------------------- the layouts

const rangeOf = (name) => {
  const [a, b = a] = name.split(":").map((k) => [k.charCodeAt(0) - 65, Number(k.slice(1)) - 1]);
  return { r0: a[1], c0: a[0], r1: b[1], c1: b[0] };
};
/** `plain` merges with no border, `lined` ones (and single cells) with all four; `box`: every cell of a range. */
const NAMED = {
  // Confirmed in Review 4 (#73303).
  "below-a-wide-one": { rows: 3, cols: 2, plain: ["A2:A7", "A9:B9"], lined: ["B10"] },
  "shared-rows": { rows: 3, cols: 2, plain: ["B1:F1", "A1:A8"], lined: ["B2:B6"] },
  "over-a-wide-one": { rows: 4, cols: 3, plain: ["A2:A7"], lined: ["B1:E4", "A9:B9"] },
  "title-beside-a-tall-one": { rows: 4, cols: 2, plain: ["A4:A7"], lined: ["B1:E4"] },
  "title-then-two-rows": { rows: 3, cols: 2, plain: ["A1:C1", "A2:A9", "D1:G2"], lined: [] },
  "tall-under-a-title": { rows: 3, cols: 3, plain: ["A3:A7"], lined: ["B2:C6", "C1:G1"] },
  "titles-over-a-wide-one": { rows: 3, cols: 3, plain: ["C5:E8", "A2:E2"], lined: ["B3:B6", "C1:G1"] },
  "lined-tall-under-a-lined-title": { rows: 2, cols: 3, plain: [], lined: ["B1:F1", "B2:B4", "D3", "A7"] },
  "lined-title": { rows: 3, cols: 2, plain: [], lined: ["A1:F1"] },
  "lined-title-over-a-tall-one": { rows: 3, cols: 2, plain: ["A2:A9"], lined: ["A1:F1"] },
  "cell-over-the-last-tall-one": { rows: 3, cols: 2, plain: ["B2:B9"], lined: [] },
  // Headers and row groups as people make them.
  "real-title": { rows: 3, cols: 1, plain: ["A1:F1"], lined: [], box: ["A3:H12"] },
  "real-title-lined": { rows: 2, cols: 1, plain: [], lined: ["A1:H1"], box: ["A2:H14"] },
  "real-groups": { rows: 2, cols: 1, plain: ["B1:D1", "E1:G1"], lined: [], box: ["A2:G12"] },
  "real-groups-lined": { rows: 2, cols: 1, plain: [], lined: ["A1:A2", "B1:D1", "E1:G1"], box: ["A3:G12"] },
  "real-row-groups": { rows: 1, cols: 2, plain: ["A2:A5", "A6:A9", "A10:A13"], lined: [], box: ["B2:H13"] },
  "real-row-groups-lined": { rows: 1, cols: 2, plain: [], lined: ["A2:A5", "A6:A9", "A10:A13"], box: ["A1:H1", "B2:H13"] },
  "real-title-groups": { rows: 3, cols: 2, plain: ["A1:H1"], lined: ["A2:A3", "B2:B3", "C2:E2", "F2:H2"], box: ["C3:H3", "A4:H14"] },
  "real-head-tall": { rows: 2, cols: 2, plain: [], lined: ["A1:A2", "B1:B2", "C1:C2", "D1:F1"], box: ["D2:F2", "A3:F12"] },
  "real-plain-names": { rows: 1, cols: 1, plain: [], lined: [], box: ["B2:G12"] },
  "real-plain-names-title": { rows: 2, cols: 2, plain: ["A1:F1"], lined: [], box: ["C2:G12"] },
  "real-head-lined": { rows: 2, cols: 2, plain: [], lined: [], box: ["C1:H2"] },
  "real-corner": { rows: 2, cols: 2, plain: ["A1:B2", "C1:E1", "F1:H1"], lined: ["A3:A6", "A7:A10"], box: ["B3:H10"] },
  "real-notes": { rows: 1, cols: 1, plain: ["B5:E7"], lined: ["A9:A12"], box: ["A1:F1"] },
  "real-total": { rows: 1, cols: 2, plain: [], lined: ["A12:B12"], box: ["A1:H11", "C12:H12"] },
  "real-plan": { rows: 3, cols: 2, plain: ["A1:A2", "C1:C2", "D1:D3", "B5:B7"], lined: [] },
  // Medium borders, shared with the next cell and not.
  "medium-box": { rows: 2, cols: 2, plain: [], lined: [], box: ["A1:F8"], w: 2 },
  "medium-lone": { rows: 2, cols: 2, plain: [], lined: ["A1", "B2", "D1", "A5", "B7", "E6"], w: 2 },
  "medium-merged": { rows: 3, cols: 2, plain: [], lined: ["A2:A3", "B1:B2", "D2:E3", "A6:B7", "D6:E8"], w: 2 },
  "medium-title": { rows: 2, cols: 2, plain: [], lined: ["A1:F1"], box: ["A2:F9"], w: 2 },
};

/** What no stacking order or one-coloured side can draw, by layout and kind: told, never failed. */
const KNOWN = {
  // A1:A8's side is clear for B2:B6's border: row 1's part of it has no line once the title beside it has scrolled away.
  "shared-rows": ["noline"],
  // A2:A9 is over D1:G2 in row 2, so in row 1 too as it scrolls up through it.
  "title-then-two-rows": ["covered"],
  // A2:A3's side meets a medium border in row 2 and none in row 3: whole inside the cell, 3px where they meet.
  "medium-merged": ["thick", "stray"],
};
/** Merges and borders at random, most of them about the panes' edges; the same for the same seed. */
function* randomly(n, seed) {
  let s = seed * 2654435761;
  const rnd = () => ((s = (Math.imul(s ^ (s >>> 15), 2246822519) + 0x9e3779b9) | 0), ((s ^ (s >>> 13)) >>> 0) / 2 ** 32);
  const int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
  for (let i = 0; i < n; i++) {
    const [rows, cols] = [int(1, 4), int(1, 3)];
    const taken = new Set();
    const [plain, lined] = [[], []];
    for (let k = int(1, 5), tries = 0; k > 0 && tries < 40; tries++) {
      const near = rnd() < 0.8;
      const r0 = near ? int(0, rows + 1) : int(0, 12), c0 = near ? int(0, cols + 1) : int(0, 6);
      const shape = rnd();
      const r1 = shape < 0.4 ? r0 : r0 + int(1, 5), c1 = shape < 0.4 || shape > 0.8 ? c0 + int(1, 4) : c0;
      const cells = [];
      for (let r = r0; r <= r1; r++) for (let c = c0; c <= Math.min(c1, COLS - 2); c++) cells.push(`${r}:${c}`);
      if (cells.length < 2 || cells.some((x) => taken.has(x))) continue;
      cells.forEach((x) => taken.add(x));
      const c1x = Math.min(c1, COLS - 2);
      (rnd() < 0.5 ? plain : lined).push(`${String.fromCharCode(65 + c0)}${r0 + 1}:${String.fromCharCode(65 + c1x)}${r1 + 1}`);
      k--;
    }
    for (let k = int(0, 3); k > 0; k--) {
      const [r, c] = [int(0, 11), int(0, 5)];
      if (!taken.has(`${r}:${c}`)) taken.add(`${r}:${c}`), lined.push(`${String.fromCharCode(65 + c)}${r + 1}`);
    }
    yield [`random-${seed}-${i}`, { rows, cols, plain, lined }];
  }
}

/** A layout as the editor holds it: its merges and each cell's own style. */
function sheetOf({ plain = [], lined = [], box = [], w = 1 }) {
  const merges = [...plain, ...lined].map(rangeOf).filter((m) => m.r0 !== m.r1 || m.c0 !== m.c1);
  const line = `${w}px solid #000000`;
  const all = { "--cb-t": line, "--cb-r": line, "--cb-b": line, "--cb-l": line };
  const styles = [{}, all];
  const at = new Map();
  for (const m of box.map(rangeOf)) for (let r = m.r0; r <= m.r1; r++) for (let c = m.c0; c <= m.c1; c++) at.set(`${r}:${c}`, 1);
  for (const m of lined.map(rangeOf)) at.set(`${m.r0}:${m.c0}`, 1);
  return { merges, styles, at };
}

// ------------------------------------------------------------------------------------------------------------ the page

const css = ["deliverables/deliverables.css", "deliverables/office/css/sheet.css", "deliverables/office/css/sheet-po2b.css", "deliverables/office/sheets-parity.css"].map((f) => readFileSync(join(APP, "src", f), "utf8")).join("\n");
const SIZE = "szprobe";
const PAGE = `<!doctype html><style>*,*::before,*::after{box-sizing:border-box}${css}
html,body{margin:0;background:#fff}.dlv-grid-wrap{width:470px;height:372px;overflow:auto;scrollbar-width:none!important;position:relative}
.dlv-grid-wrap::-webkit-scrollbar{display:none}</style><div class="dlv dlv-office-sheet" style="font:13px/18px sans-serif"><div class="dlv-grid-wrap dlv-paper" data-paper="white"></div></div>`;

/** The table as the editor draws it. */
function tableOf({ merges, styles, at }) {
  const covered = new Set(), spans = new Map();
  for (const m of merges) {
    spans.set(`${m.r0}:${m.c0}`, m);
    for (let r = m.r0; r <= m.r1; r++) for (let c = m.c0; c <= m.c1; c++) if (r !== m.r0 || c !== m.c0) covered.add(`${r}:${c}`);
  }
  const name = (c) => String.fromCharCode(65 + c);
  const cell = (r, c) => {
    const k = `${r}:${c}`, m = spans.get(k);
    if (covered.has(k)) return "";
    const style = Object.entries(styles[at.get(k) ?? 0]).map(([p, v]) => `${p}:${v}`).join(";");
    return `<td role="gridcell" data-cell="${k}"${m && m.r1 > m.r0 ? ` rowspan="${m.r1 - m.r0 + 1}"` : ""}${m && m.c1 > m.c0 ? ` colspan="${m.c1 - m.c0 + 1}"` : ""}${m ? ' data-merged=""' : ""} aria-selected="false"${style ? ` style="${style}"` : ""}><span class="dlv-cell-v"></span></td>`;
  };
  const span = (n) => Array.from({ length: n }, (_, i) => i);
  return `<style id="freeze"></style><table class="dlv-grid" data-sizes="${SIZE}" style="zoom:${ZOOM}"><thead><tr><th class="dlv-corner"></th>${span(COLS).map((c) => `<th scope="col" data-col="${c}">${name(c)}</th>`).join("")}</tr></thead><tbody>${span(ROWS).map((r) => `<tr data-r="${r}"><th scope="row" data-row="${r}">${r + 1}</th>${span(COLS).map((c) => cell(r, c)).join("")}</tr>`).join("")}</tbody></table>`;
}

const SPOTS = [[0, 0], [37, 0], [95, 0], [205, 0], [0, 31], [0, 89], [0, 168], [0, 203], [60, 50], [205, 89], [230, 203]];
/**
 * Where two cells meet on screen, along the middle of every row and column in sight, and which cells a point in the panes
 * shows. In the page's own px; `a` the cell before the line, `b` the one after it.
 */
const READ = `(z) => {
  const w = document.querySelector('.dlv-grid-wrap'), W = w.getBoundingClientRect(), q = (s) => [...w.querySelectorAll(s)];
  const box = (e) => { const b = e.getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom, e }; };
  const tds = q('td').map(box), byE = new Map(tds.map((b) => [b.e, b]));
  const cols = q('thead th[data-col]').map(box), rows = q('tbody th').map(box), corner = box(w.querySelector('.dlv-corner'));
  const hit = (x, y) => document.elementFromPoint(x, y)?.closest('td,th') ?? null;
  const key = (e) => e?.dataset.cell ?? null;
  const say = (b, edge, side) => ({ k: key(b.e), at: Math.abs(b[side] - edge) < 0.6 });
  const seams = [];
  const seenRows = rows.filter((r) => hit(corner.l + 6, (r.t + r.b) / 2) === r.e && r.b < W.bottom - 2), seenCols = cols.filter((c) => hit((c.l + c.r) / 2, corner.t + 6) === c.e && c.r < W.right - 2);
  const along = (axis, mids, lo, hi, first, last, limit) => {
    for (const [m, n] of mids) {
      const edges = [];
      for (const t of tds) if (t[lo] < m && t[hi] > m) for (const e of [t[first], t[last]]) if (e > limit[0] + 3 && e < limit[1] - 3 && !edges.some((v) => Math.abs(v - e) < 0.6)) edges.push(e);
      for (const e of edges) {
        const p = (d) => (axis === 'x' ? hit(e + d, m) : hit(m, e + d));
        const [a, b] = [byE.get(p(-2 * z)), byE.get(p(1.5 * z))];
        if (!a || !b) continue;
        // rim: how far the edge under a cell is from that cell's own, before and after it.
        seams.push({ axis, e, m, n, same: a === b, rim: [e - a[first], a[last] - e], a: say(a, e, last), b: say(b, e, first) });
      }
    }
  };
  along('x', seenRows.map((r) => [(r.t + r.b) / 2, Number(r.e.dataset.row)]), 't', 'b', 'l', 'r', [corner.r, W.right]);
  along('y', seenCols.map((c) => [(c.l + c.r) / 2, Number(c.e.dataset.col)]), 'l', 'r', 't', 'b', [corner.b, W.bottom]);
  const shown = [];
  for (const r of seenRows) for (const c of seenCols) shown.push([Number(r.e.dataset.row), Number(c.e.dataset.col), document.elementsFromPoint((c.l + c.r) / 2, (r.t + r.b) / 2).map((e) => e.dataset?.cell).filter(Boolean)]);
  return { seams, shown, x: W.left, y: W.top };
}`;

async function readLayout(page, id, o, freeze) {
  const sheet = sheetOf(o);
  await page.evaluate((html) => void (document.querySelector(".dlv-grid-wrap").innerHTML = html), tableOf(sheet));
  const measured = await page.evaluate(freeze.measure, { frozen: { rows: o.rows, cols: o.cols }, zoom: ZOOM * 100 });
  const text = freeze.css({ ...sheet, frozen: { rows: o.rows, cols: o.cols }, measured, sizeId: SIZE, extent: { rows: ROWS, cols: COLS } });
  await page.evaluate((t) => void (document.querySelector("#freeze").textContent = t), text);
  const own = (k) => (k === null ? {} : sheet.styles[sheet.at.get(k) ?? 0]);
  const whole = (r, c) => sheet.merges.find((m) => r >= m.r0 && r <= m.r1 && c >= m.c0 && c <= m.c1) ?? { r0: r, c0: c, r1: r, c1: c };
  /** Whether the cell before a line ends on the panes' last row or column. */
  const paneEnd = (s) => {
    const m = whole(...s.a.k.split(":").map(Number));
    return s.axis === "x" ? m.c1 === o.cols - 1 : m.r1 === o.rows - 1;
  };
  const faults = [];
  for (const [x, y] of SPOTS) {
    await page.evaluate(([l, t]) => new Promise((d) => { const w = document.querySelector(".dlv-grid-wrap"), g = w.querySelector(".dlv-grid"); w.scrollTo(l, t); g.toggleAttribute("data-scrolled-x", w.scrollLeft !== 0); g.toggleAttribute("data-scrolled-y", w.scrollTop !== 0); requestAnimationFrame(() => requestAnimationFrame(d)); }), [x, y]);
    const { seams, shown, x: ox, y: oy } = await page.evaluate(`(${READ})(${ZOOM})`);
    const shot = await page.screenshot({ clip: { x: ox, y: oy, width: 470, height: 372 } });
    if (SHOTS) writeFileSync(join(SHOTS, `${id}-${x}-${y}.png`), shot);
    const img = pngPixels(shot);
    const k = img.w / 470;
    const dark = (c) => Math.max(...c) < 128;
    const note = (kind, what) => faults.push(`${kind} @${x},${y} ${what}`);
    /** Whether two cells that meet on screen stand beside each other in the sheet: else one has scrolled in beside the other. */
    const beside = (s) => {
      const [a, b] = [s.a.k, s.b.k].map((v) => whole(...v.split(":").map(Number)));
      return s.axis === "x" ? a.c1 + 1 === b.c0 && a.r0 <= b.r1 && a.r1 >= b.r0 : a.r1 + 1 === b.r0 && a.c0 <= b.c1 && a.c1 >= b.c0;
    };
    for (const s of seams) {
      const [ba, bb] = s.axis === "x" ? ["--cb-r", "--cb-l"] : ["--cb-b", "--cb-t"];
      const px = (d) => {
        const v = Math.floor((s.e - (s.axis === "x" ? ox : oy) + d) * k);
        const o2 = Math.floor((s.m - (s.axis === "x" ? oy : ox)) * k);
        return s.axis === "x" ? img.rgb(v, o2) : img.rgb(o2, v);
      };
      // The last pixel of the cell before the line, as a browser rounds its box: its middle at half a px, a zoom's fraction off.
      const rim = Math.round((s.e - (s.axis === "x" ? ox : oy)) * k) - 1, mid = Math.floor((s.m - (s.axis === "x" ? oy : ox)) * k);
      const by = (d) => (s.axis === "x" ? img.rgb(rim + d, mid) : img.rgb(mid, rim + d));
      const isSeam = (c) => Math.max(...c) < 0xec && Math.min(...c) > 0xd0;
      // At a zoom of part pixels each box is rounded by itself: the line is the one drawn within a pixel of there.
      const line = WHOLE ? by(0) : ([0, -1, 1].map(by).find(dark) ?? [0, -1, 1].map(by).find(isSeam) ?? by(0));
      const name = `${s.axis === "x" ? "row" : "col"} ${s.n + 1}: ${s.a.k}|${s.b.k}`;
      if (s.same) {
        // So near the cell's own edge that what is read there may be its own border.
        const [from, to] = s.axis === "x" ? ["--cb-l", "--cb-r"] : ["--cb-t", "--cb-b"], wide = ((o.w ?? 1) + 1) * ZOOM;
        if ((own(s.a.k)[from] && s.rim[0] < wide) || (own(s.a.k)[to] && s.rim[1] < wide)) continue;
        if (dark(line) || dark(px(0.5 * ZOOM))) note("stray", `inside ${name}`);
        continue;
      }
      if (!s.a.at && !s.b.at) continue;
      const mine = s.a.at && own(s.a.k)[ba], its = s.b.at && own(s.b.k)[bb];
      const want = !!(mine || its);
      // Scrolled, the line past the panes is their own: a border of what stands beside them then is under it.
      const past = paneEnd(s) && (s.axis === "x" ? x : y) > 0;
      // Where another edge falls beside theirs, that one is what stands past them, borders and all.
      if (past && !s.a.at) continue;
      if (past && !mine) {
        if (dark(line) && (WHOLE || ![0, -1, 1].map(by).some(isSeam))) note("edge", name);
        continue;
      }
      if (!past && !beside(s)) {
        if (want !== dark(line)) note("apart", name);
        continue;
      }
      if (want && !dark(line)) note("missing", name);
      else if (!want && dark(line)) note(s.a.at && !s.b.at ? "edge" : "stray", name);
      else if (!want && Math.min(...line) > 0xec) {
        // Past the panes' last line the ground of what is scrolled there is in sight, by design.
        if (s.b.at || !paneEnd(s)) note("noline", name);
      }
      else if (want && o.w === 2 && s.a.at && s.b.at) {
        let n = 0;
        for (let i = -4 * k; i < 4 * k; i++) if (dark(px((i + 0.5) / k))) n++;
        const full = Math.round((measured.medium ?? 2) * ZOOM * k);
        if (n !== full) note(n < full ? "thin" : "thick", `${name} ${n}/${full}`);
      }
    }
    // Along a border that goes on past a row or a column: no pixel of it missing where their lines meet it.
    const lines = new Map();
    for (const s of seams) if (!s.same && (s.a.at || s.b.at)) {
      const [ba, bb] = s.axis === "x" ? ["--cb-r", "--cb-l"] : ["--cb-b", "--cb-t"];
      if ((s.a.at && own(s.a.k)[ba]) || (s.b.at && own(s.b.k)[bb])) lines.set(`${s.axis}${Math.round(s.e)}`, [...(lines.get(`${s.axis}${Math.round(s.e)}`) ?? []), s]);
    }
    for (const run of lines.values()) {
      run.sort((p, q) => p.n - q.n);
      run.slice(1).forEach((s, i) => {
        const was = run[i];
        // Across the panes' edge their rule crosses it.
        if (s.n !== was.n + 1 || was.n === (s.axis === "x" ? o.rows : o.cols) - 1) return;
        if ([was, s].some((v) => !beside(v) || (paneEnd(v) && (v.axis === "x" ? x : y) > 0))) return;
        let gone = 0;
        for (let m = was.m; m < s.m; m += 1 / k) {
          const v = Math.round((s.e - (s.axis === "x" ? ox : oy)) * k) - 1, o2 = Math.floor((m - (s.axis === "x" ? oy : ox)) * k);
          if (!(WHOLE ? [0] : [0, -1, 1]).some((d) => dark(s.axis === "x" ? img.rgb(v + d, o2) : img.rgb(o2, v + d)))) gone++;
        }
        if (gone && gone < 4 * k) note("break", `${s.axis === "x" ? "rows" : "cols"} ${was.n + 1}-${s.n + 1}: ${s.a.k}|${s.b.k} ${gone}px`);
      });
    }
    for (const [r, c, stack] of shown) {
      const got = stack[0];
      if (!got) continue;
      const [fr, fc] = [r < o.rows, c < o.cols];
      if (!fr && !fc) continue;
      const [gr, gc] = got.split(":").map(Number), g = whole(gr, gc), n = whole(r, c);
      // In both panes: that cell where it is there; where it is a merge that has scrolled away, whatever stands in its row or
      // its column. In one of them: a cell of that row (or column), but where a merge that scrolls has left the place empty.
      const there = stack.includes(`${n.r0}:${n.c0}`);
      const [inRow, inCol] = [g.r0 <= r && g.r1 >= r, g.c0 <= c && g.c1 >= c];
      const ok = fr && fc ? (there ? g.r0 === n.r0 && g.c0 === n.c0 : n.r1 < o.rows ? inRow : inRow || inCol) : fr ? inRow || n.r1 >= o.rows : inCol || n.c1 >= o.cols;
      if (!ok) note("covered", `${r}:${c} shows ${got}`);
    }
  }
  return { faults, bytes: text.length };
}

// ----------------------------------------------------------------------------------------------------------------- run

const layouts = [...Object.entries(NAMED), ...randomly(RANDOM, Number(arg("seed", "1")))].filter(([id]) => !ONLY.length || ONLY.some((o) => id === o || (o.endsWith("*") && id.startsWith(o.slice(0, -1)))));
const pw = createRequire(join(resolve(process.env.PLAYWRIGHT_DIR ?? "."), "package.json"))("playwright");
const freeze = await liftFreeze(arg("src", ""));
const report = {};
let failed = 0;
for (const engine of ENGINES) {
  const browser = await pw[engine].launch(REAL ? { args: [`--force-device-scale-factor=${DSF}`, "--window-size=1040,840"] } : {});
  const out = (report[engine] = {});
  const todo = [...layouts];
  await Promise.all(
    Array.from({ length: Number(arg("jobs", "4")) }, async () => {
      const page = await (await browser.newContext(REAL ? { viewport: null } : { viewport: { width: 520, height: 420 }, deviceScaleFactor: DSF })).newPage();
      await page.setContent(PAGE);
      for (let next = todo.shift(); next; next = todo.shift()) out[next[0]] = { layout: next[1], ...(await readLayout(page, `${engine}-${next[0]}`, next[1], freeze)) };
    }),
  );
  await browser.close();
  const kinds = {}, bad = Object.entries(out).filter(([, v]) => v.faults.some((f) => !f.startsWith("apart")));
  const failing = (id, v) => v.faults.filter((f) => !["apart", ...(KNOWN[id] ?? [])].includes(f.split(" ")[0]));
  for (const [, v] of bad) for (const kind of new Set(v.faults.map((f) => `${f.split(" ")[0]}${/@0,0 /.test(f) ? "-at-rest" : ""}`))) kinds[kind] = (kinds[kind] ?? 0) + 1;
  const named = bad.filter(([id]) => !id.startsWith("random-"));
  console.log(`${engine} ${DSF}x ${ZOOM * 100}%: ${bad.length} of ${layouts.length} layouts with a fault; layouts by kind ${JSON.stringify(kinds)}`);
  for (const [id, v] of named) console.log(`  ${id}: ${v.faults.length}\n    ${v.faults.slice(0, Number(arg("lines", "14"))).join("\n    ")}`);
  for (const [id, v] of bad.filter(([i]) => i.startsWith("random-")).slice(0, Number(arg("tell", "12")))) console.log(`  ${id} ${JSON.stringify(v.layout)}: ${v.faults.length}\n    ${v.faults.slice(0, 5).join("\n    ")}`);
  // Told apart, as a build of its own compares them: what shows with nothing scrolled, and the rest.
  console.log(`  at rest: ${bad.filter(([, v]) => v.faults.some((f) => / ?@0,0 /.test(f))).length} layouts; faults in all: ${bad.reduce((n, [, v]) => n + v.faults.length, 0)}; longest stylesheet ${Math.max(...Object.values(out).map((v) => v.bytes))} characters`);
  const wrong = (STRICT === "all" ? bad : STRICT === "named" ? named : []).filter(([id, v]) => failing(id, v).length);
  console.log(`  ${STRICT}: ${wrong.length} failed${wrong.length ? ` (${wrong.map(([id, v]) => `${id}: ${failing(id, v).slice(0, 4).join("; ")}`).join(" | ")})` : ""}`);
  failed += wrong.length;
}
if (arg("out", "")) writeFileSync(arg("out", ""), JSON.stringify(report));
process.exit(failed ? 1 : 0);
