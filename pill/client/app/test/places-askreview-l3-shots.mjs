// Pictures and measures of the Places & AskReview Layer 3 polish (waves/active #18565), for the UI Quality Gate's
// look by eye and its geometry floor: Places (its index, Add machine, Move hub, Add cloud sandboxes) and an ask that
// brings a deliverable (as it opens, then noting), at the desktop (1440x900, a mouse), a tablet (834x1194, a finger)
// and a phone (390x844, a finger), each in Ink (Dark) and Paper (Light). Every measure is said (`facts.json` in the
// folder); one that misses its floor is said again at the end and the run exits 1. Not a test of the suite.
// CHROME=… node test/places-askreview-l3-shots.mjs <folder>

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(here, "../../../target/release/pill-hub");
const out = resolve(process.argv[2] ?? "shots");
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, JSON.stringify(args), "--data", hub]).toString());
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const madeId = (o) => o?.result?.output?.row?.id ?? o?.output?.row?.id ?? o?.result?.row?.id ?? o?.row?.id ?? null;

const VIEWS = [
  ["desktop", 1440, 900, false],
  ["tablet", 834, 1194, true],
  ["phone", 390, 844, true],
];
const facts = [];
const misses = [];
const shots = [];
/** One measure against its floor: kept, and said when it misses. */
function hold(at, what, ok, got) {
  facts.push({ at, what, ok: !!ok, got });
  if (!ok) misses.push(`${at}: ${what} ${J(got)}`);
  console.log(`${ok ? "ok  " : "MISS"} ${at}: ${what} ${J(got)}`);
}

// In the page: colours read back (rgb() or color(srgb …), as color-mix computes them), what is under an element
// (its own fill over its ancestors', to the first opaque one), and the contrast of two colours.
const LIB = `(() => {
  if (window.__l3) return true;
  const rgb = (s) => {
    let m = String(s).match(/^rgba?\\(([^)]+)\\)/);
    if (m) { const p = m[1].split(/[\\s,\\/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; }
    m = String(s).match(/^color\\(srgb ([^)]+)\\)/);
    if (m) { const p = m[1].split(/[\\s\\/]+/).filter(Boolean).map(Number); return { r: p[0] * 255, g: p[1] * 255, b: p[2] * 255, a: p.length > 3 ? p[3] : 1 }; }
    return null;
  };
  const over = (top, base) => ({ r: top.r * top.a + base.r * (1 - top.a), g: top.g * top.a + base.g * (1 - top.a), b: top.b * top.a + base.b * (1 - top.a), a: 1 });
  const under = (el, self = true) => {
    const layers = [];
    for (let e = self ? el : el.parentElement; e; e = e.parentElement) {
      const c = rgb(getComputedStyle(e).backgroundColor);
      if (c && c.a > 0) { layers.push(c); if (c.a >= 1) break; }
    }
    let base = { r: 255, g: 255, b: 255, a: 1 };
    for (const c of layers.reverse()) base = over(c, base);
    return base;
  };
  const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return Math.round(((Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)) * 100) / 100; };
  const seen = (e) => { if (!e) return false; const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.display !== 'none' && !e.closest('.sr'); };
  /** Sideways: the document's overflow, and every shown element that leaves the viewport not inside a scroller of its own. */
  const sideways = (root) => {
    const vw = document.documentElement.clientWidth;
    const doc = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - vw;
    const out = [];
    const inScroller = (e) => { for (let p = e.parentElement; p && p !== root.parentElement; p = p.parentElement) { const ox = getComputedStyle(p).overflowX; if (ox !== 'visible' && ox !== 'clip' && p.scrollWidth > p.clientWidth + 1) return true; } return false; };
    for (const e of root.querySelectorAll('*')) {
      if (!seen(e)) continue;
      const r = e.getBoundingClientRect();
      if ((r.right > vw + 0.5 || r.left < -0.5) && !inScroller(e)) out.push((e.className?.baseVal ?? e.className ?? e.tagName) + ' ' + Math.round(r.left) + '..' + Math.round(r.right));
    }
    // An inner scroller that scrolls sideways where it was not made to.
    const inner = [];
    for (const e of root.querySelectorAll('*')) {
      if (!seen(e) || e.closest('[data-scroll-x], pre, code, .pcm, .pgr-vs')) continue;
      const ox = getComputedStyle(e).overflowX;
      if ((ox === 'auto' || ox === 'scroll') && e.scrollWidth > e.clientWidth + 1) inner.push((e.className?.baseVal ?? e.className ?? e.tagName) + ' ' + e.scrollWidth + '>' + e.clientWidth);
    }
    return { doc, out: out.slice(0, 8), inner: inner.slice(0, 8) };
  };
  /** The vertical gaps between an element's shown children, in order (a negative one overlaps). */
  const gaps = (el) => {
    const kids = [...el.children].filter(seen).filter((k) => getComputedStyle(k).position !== 'fixed');
    const g = [];
    for (let i = 1; i < kids.length; i++) g.push({ a: String(kids[i - 1].className || kids[i - 1].tagName).slice(0, 24), b: String(kids[i].className || kids[i].tagName).slice(0, 24), gap: Math.round(kids[i].getBoundingClientRect().top - kids[i - 1].getBoundingClientRect().bottom) });
    return g;
  };
  /** A button's fill against what it stands on, and its words against its fill. */
  const fill = (b) => { const f = under(b); return { edge: ratio(f, under(b, false)), text: ratio(rgb(getComputedStyle(b).color) ?? f, f), opacity: getComputedStyle(b).opacity }; };
  window.__l3 = { rgb, under, ratio, seen, sideways, gaps, fill };
  return true;
})()`;

async function shoot(app, name) {
  await wait(450);
  const { data } = await app.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  writeFileSync(join(out, `${name}.png`), Buffer.from(data, "base64"));
  shots.push(`${name}.png`);
  console.log(`shot ${name}.png`);
}

async function attempt(name, fn) {
  try {
    await fn();
  } catch (e) {
    misses.push(`${name}: did not draw (${String(e.message).slice(0, 300)})`);
    console.log(`MISS ${name}: did not draw: ${String(e.message).slice(0, 300)}`);
  }
}

const TITLE = `(document.querySelector('.us-page #us-t')?.textContent ?? '')`;
async function openSettings(app, ...path) {
  await app.run(`__pill.go({ project: null, screen: { kind: "settings-page", area: "places"${path.length ? `, path: ${J(path)}` : ""} } })`);
  await app.until(`!!document.querySelector('.us-page #us-t')?.textContent`, 15_000);
  await app.run(LIB);
}
/** No horizontal overflow on the page or in what it holds. */
async function holdSideways(app, at, root) {
  const s = await app.run(`__l3.sideways(${root})`);
  hold(at, "no horizontal overflow (document, elements past the viewport, inner scrollers)", s.doc <= 0 && !s.out.length && !s.inner.length, s);
}

const PAGE_MD = "# Launch plan\n\nWe ship in the spring, with the whole team.\n\nThe budget is set at the start of the quarter, and every team sees it before the plan is final.\n\n## Risks\n\n- The venue may move a week.\n- Two hires start late.";

for (const [view, width, height, finger] of VIEWS) {
  const app = await openApp({ width, height, hover: !finger });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: width <= 600 });
    if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    // An ask that brings a deliverable, raised by a routine's run (a thread that takes no messages), as in Asks v2.
    const project = app.world.projects[0];
    const routines = rows(app.hub, "routine");
    const routine = routines.find((r) => r.scope?.project === project) ?? routines[0];
    const ran = madeId(cmd(app.hub, "thread.create", { project, title: "Weekly launch review", ...(routine ? { origin: { kind: "routine", routine: routine.id } } : {}) }));
    const page = madeId(cmd(app.hub, "page.create", { project, title: "Launch plan", kind: "markdown", content: PAGE_MD }));
    const ASK = "Sign off the launch plan";
    cmd(app.hub, "ask.raise", { thread: ran, title: ASK, context: "The plan for the spring launch, for you to read before it goes to the team.", parts: [{ kind: "page", page }] });
    const ask = rows(app.hub, "ask").find((a) => a.title === ASK && a.state === "open");
    for (const m of ["ink", "paper"]) {
      const tag = (s) => `${s}-${view}-${m === "ink" ? "dark" : "light"}`;
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${m}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(m)} && !!document.querySelector('.col, .main')`, 30_000);
      await wait(400);

      // 1. Places: the flat ledger, Machines in the name's weight, every quiet button a visible pill.
      await attempt(tag("places-index"), async () => {
        await openSettings(app);
        await app.until(`!!document.querySelector('.us-page .us-sec, .us-page .sec')`, 15_000);
        await wait(600);
        await shoot(app, tag("places-index"));
        const at = tag("places-index");
        await holdSideways(app, at, `document.querySelector('.us-page')`);
        const h = await app.run(`(() => { const h = [...document.querySelectorAll('.us-page h2')].find((e) => e.textContent.trim() === 'Machines'); return h ? { weight: Number(getComputedStyle(h).fontWeight), color: getComputedStyle(h).color } : null; })()`);
        hold(at, "the Machines heading in the name's weight (>= 600)", h && h.weight >= 600, h);
        const btns = await app.run(`[...document.querySelectorAll('.us-page .btn.ton')].filter(__l3.seen).map((b) => ({ t: b.textContent.trim().slice(0, 24), ...__l3.fill(b) }))`);
        hold(at, "every quiet button (.btn.ton) a pill off what it stands on (edge >= 1.08) with legible words (>= 4.5)", btns.every((b) => b.edge >= 1.08 && b.text >= 4.5), btns);
      });

      // 2. Add machine: a body whose parts never touch, and two quiet lines (waiting, cloud sandboxes instead).
      await attempt(tag("places-add-machine"), async () => {
        await openSettings(app, "add");
        await app.until(`${TITLE} === 'Add machine' || !!document.querySelector('.us-page .pdb.pan')`, 15_000);
        await app.until(`!!document.querySelector('.us-page .pdb.pan .pcm, .us-page .pdb.pan .why')`, 15_000);
        await wait(500);
        await shoot(app, tag("places-add-machine"));
        const at = tag("places-add-machine");
        await holdSideways(app, at, `document.querySelector('.us-page')`);
        const g = await app.run(`__l3.gaps(document.querySelector('.us-page .pdb.pan'))`);
        hold(at, "the body's parts a gap apart (every gap >= 8px, none touching or overlapping)", g.length >= 3 && g.every((x) => x.gap >= 8), g);
        const flat = await app.run(`(() => { const w = document.querySelector('.us-page .pdb.pan > .pwt'), a = document.querySelector('.us-page .pdb.pan > .pas'); const bg = (e) => e && __l3.rgb(getComputedStyle(e).backgroundColor); return { pwt: bg(w), pas: bg(a), gap: w && a ? Math.round(a.getBoundingClientRect().top - w.getBoundingClientRect().bottom) : null }; })()`);
        const lk = await app.run(`(() => { const b = document.querySelector('.us-page .pdb.pan > .pas .lk'); return b ? Math.round(b.getBoundingClientRect().height) : null; })()`);
        hold(at, finger ? "Use cloud sandboxes instead: a 44px finger target" : "Use cloud sandboxes instead: drawn as a link (>= 20px)", lk !== null && lk >= (finger ? 44 : 20), lk);
        hold(at, "Waiting and Use cloud sandboxes instead: flat lines (no fill), >= 8px apart", (!flat.pwt || flat.pwt.a === 0) && (!flat.pas || flat.pas.a === 0) && (flat.gap === null || flat.gap >= 8), flat);
        const tg = await app.run(`(() => { const r = document.querySelector('.us-page .ptgr'); if (!r) return null; const k = r.querySelector('.kl').getBoundingClientRect(), s = r.querySelector('[role=switch]').getBoundingClientRect(); return { flex: getComputedStyle(r).display, mid: Math.abs((k.top + k.bottom) / 2 - (s.top + s.bottom) / 2), endGap: Math.round(r.getBoundingClientRect().right - s.right) }; })()`);
        hold(at, "Allow multiple machines: its label and switch on one line, the switch at the end", tg && tg.flex === "flex" && tg.mid <= 2 && tg.endGap <= 16, tg);
      });

      // 3. Move hub: the steps on one track, two levels of choice, the footer clear of the body, Continue legible.
      await attempt(tag("places-move-hub"), async () => {
        await openSettings(app, "move");
        await app.until(`!!document.querySelector('.us-page .pwzs') && !!document.querySelector('.us-page .popts.sub')`, 15_000);
        await wait(500);
        await shoot(app, tag("places-move-hub"));
        const at = tag("places-move-hub");
        await holdSideways(app, at, `document.querySelector('.us-page')`);
        const STEPS = `(() => { const ol = document.querySelector('.us-page .pwzs'); const o = ol.getBoundingClientRect(); const lis = [...ol.children]; const tops = new Set(lis.map((l) => Math.round(l.getBoundingClientRect().top))); const l4 = lis[3].getBoundingClientRect(); const lab = lis[1].querySelector('.pwzs-l'); return { lines: tops.size, h: Math.round(o.height), li: Math.round(lis[0].getBoundingClientRect().height), scroll: ol.scrollWidth - ol.clientWidth, outside: lis.map((l, i) => { const r = l.getBoundingClientRect(); return r.left < o.left - 0.5 || r.right > o.right + 0.5 ? i + 1 : 0; }).filter(Boolean), last: lis[3].textContent.trim(), lastWhole: lis[3].scrollWidth <= lis[3].clientWidth + 0.5 && l4.right <= o.right + 0.5, cut: lab ? lab.scrollWidth > lab.clientWidth + 0.5 : null, overflow: getComputedStyle(ol).overflowX, scrollMark: ol.hasAttribute('data-scroll-x') }; })()`;
        const st = await app.run(STEPS);
        hold(at, "the four steps on one line, never scrolled (scroll 0, every step inside the track, Cutover whole, no data-scroll-x)", st.lines === 1 && st.h <= st.li + 2 && st.scroll <= 0 && !st.outside.length && st.lastWhole && st.last === "Cutover" && !st.scrollMark, st);
        // A long host name (35 characters): "Threads on <host>" gives way, cut short; the track still never scrolls.
        await app.run(`(() => { const l = document.querySelector('.us-page .pwzs > li:nth-child(2) .pwzs-l'); window.__l3was = l.textContent; l.textContent = 'Threads on studio-build-server-eu-central-1'; return true; })()`);
        await wait(100);
        const lng = await app.run(STEPS);
        await app.run(`(() => { document.querySelector('.us-page .pwzs > li:nth-child(2) .pwzs-l').textContent = window.__l3was; return true; })()`);
        hold(at, "a 35-character host: still one line, scroll 0, Cutover whole, only step 2 cut short", lng.lines === 1 && lng.scroll <= 0 && !lng.outside.length && lng.lastWhole && (width > 600 || lng.cut === true), lng);
        const lv = await app.run(`(() => { const two = document.querySelector('.us-page .popts.two'), sub = document.querySelector('.us-page .pwz-sub'), list = document.querySelector('.us-page .popts.sub'); if (!two || !sub || !list) return { two: !!two, sub: !!sub, list: !!list }; const r = (e) => e.getBoundingClientRect(); const first = list.querySelector('.popt'); return { label: sub.textContent.trim(), order: r(two).bottom <= r(sub).top && r(sub).bottom <= r(list).top, gapAbove: Math.round(r(sub).top - r(two).bottom), gapBelow: Math.round(r(list).top - r(sub).bottom), subFill: __l3.rgb(getComputedStyle(first).backgroundColor), topFill: __l3.rgb(getComputedStyle(two.querySelector('.popt')).backgroundColor) }; })()`);
        hold(at, "two levels: Existing/New, then a quiet label (>= 16px above it, 6..10px under it), then flat rows (no fill of their own)", lv.order && lv.gapAbove >= 16 && lv.gapBelow >= 6 && lv.gapBelow <= 10 && lv.subFill?.a === 0 && lv.topFill?.a > 0, lv);
        const g = await app.run(`__l3.gaps(document.querySelector('.us-page .pdb.pwz'))`);
        hold(at, "the body's parts never touch (every gap >= 8px)", g.every((x) => x.gap >= 8), g);
        const ft = await app.run(`(() => { const b = document.querySelector('.us-page .pdb.pwz'), f = document.querySelector('.us-page .pdf'); const btns = [...f.querySelectorAll('.btn')].filter(__l3.seen); const c = btns.find((x) => x.textContent.trim() === 'Continue'); return { gap: Math.round(Math.min(...btns.map((x) => x.getBoundingClientRect().top)) - b.getBoundingClientRect().bottom), display: getComputedStyle(f).display, continue: c ? { disabled: c.disabled, ...__l3.fill(c) } : null, cancel: (() => { const x = btns.find((x) => x.textContent.trim() === 'Cancel'); return x ? __l3.fill(x) : null; })() }; })()`);
        hold(at, "the footer: its buttons >= 8px under the body, in a row", ft.gap >= 8 && ft.display === "flex", { gap: ft.gap, display: ft.display });
        hold(at, "Continue, disabled: its words legible on its fill (>= 4.5) and its fill off the ground", ft.continue && ft.continue.disabled && ft.continue.text >= 4.5 && ft.continue.edge >= 1.08 && Number(ft.continue.opacity) === 1, ft.continue);
        hold(at, "Cancel: a visible pill (edge >= 1.08), legible (>= 4.5)", ft.cancel && ft.cancel.edge >= 1.08 && ft.cancel.text >= 4.5, ft.cancel);
      });

      // 4. Add cloud sandboxes: Create a plugin with an agent drawn as its sibling rows, boat.dev said twice at most.
      await attempt(tag("places-cloud-sandboxes"), async () => {
        await openSettings(app, "sandboxes", "add");
        await app.until(`${TITLE} === 'Add cloud sandboxes'`, 15_000);
        await wait(500);
        await shoot(app, tag("places-cloud-sandboxes"));
        const at = tag("places-cloud-sandboxes");
        await holdSideways(app, at, `document.querySelector('.us-page')`);
        const r = await app.run(`(() => {
          const li = (n) => [...document.querySelectorAll('.us-page .us-rows > li')].find((l) => l.querySelector('.us-row-n')?.textContent.trim() === n);
          const a = li('Create a plugin with an agent'), b = li('Attach a plugin');
          if (!a || !b) return { a: !!a, b: !!b };
          const ra = a.querySelector('.us-row'), rb = b.querySelector('.us-row');
          const box = (e) => e.getBoundingClientRect();
          const ca = a.querySelector('.us-row-e > .ic'), cb = b.querySelector('.us-row-e > .ic');
          return {
            markup: ra.matches('button.us-row') && ra.firstElementChild?.matches('.us-row-t') && !!a.querySelector('.us-row-t > .us-row-nb > .us-row-n') && !!a.querySelector('.us-row-t > .us-row-s') && !!a.querySelector('.us-row-e > svg.ic') && !a.querySelector('use[href="#i-compose"]'),
            nameDx: Math.round((box(a.querySelector('.us-row-n')).left - box(b.querySelector('.us-row-n')).left) * 10) / 10,
            chevDx: Math.round((box(ca).right - box(cb).right) * 10) / 10,
            widthDx: Math.round(box(ra).width - box(rb).width),
            font: getComputedStyle(a.querySelector('.us-row-n')).font === getComputedStyle(b.querySelector('.us-row-n')).font && getComputedStyle(a.querySelector('.us-row-s')).font === getComputedStyle(b.querySelector('.us-row-s')).font,
          };
        })()`);
        hold(at, "Create a plugin with an agent: LRow's markup, no leading mark, name and chevron within 1px of Attach a plugin's, same type", r.markup && Math.abs(r.nameDx) <= 1 && Math.abs(r.chevDx) <= 1 && r.widthDx === 0 && r.font, r);
        const said = await app.run(`(document.querySelector('.us-page .us-col').innerText.match(/boat\\.dev/g) ?? []).length`);
        hold(at, "boat.dev said at most twice on the page", said <= 2, said);
        const ol = await app.run(`(() => { const i = document.querySelector('.us-page .olk .ic'); if (!i) return null; const s = getComputedStyle(i); const r = i.getBoundingClientRect(); const chev = [...document.querySelectorAll('.us-page .us-rows > li')].find((l) => l.querySelector('.us-row-n')?.textContent.trim() === 'Attach a plugin')?.querySelector('.us-row-e > .ic'); return { fill: s.fill, stroke: s.stroke, width: s.strokeWidth, chevron: chev ? getComputedStyle(chev).strokeWidth : null, w: r.width, h: r.height }; })()`);
        hold(at, "the dashboard link's mark: a line icon (no fill, a stroke), drawn, its stroke the chevrons' own", ol && ol.fill === "none" && ol.stroke !== "none" && ol.w >= 12 && ol.width === ol.chevron, ol);
      });

      // 5. The ask with a deliverable: as it opens (no ring, its header clear), then noting (Finish notes, secondary).
      await attempt(tag("ask-review"), async () => {
        if (!ask) throw new Error("no ask raised");
        await app.run(`(location.hash = ${J(`#/inbox/${encodeURIComponent(ask.id)}`)}, true)`);
        const V = `document.querySelector(${J(`.main.akv[data-ask="${ask.id}"]`)})`;
        await app.until(`!!${V}?.querySelector('.pgr .pgc [data-markdown=h1], .pgr .pgc h1')`, 20_000);
        await app.run(LIB);
        await wait(700);
        await shoot(app, tag("ask-review"));
        const at = tag("ask-review");
        await holdSideways(app, at, V);
        const right = await app.run(`(() => { const v = ${V}; const r = v.getBoundingClientRect(); const out = []; for (const e of v.querySelectorAll('*')) { if (!__l3.seen(e) || e.closest('.pgr-c, .pgr-vs, pre')) continue; const b = e.getBoundingClientRect(); if (b.right > r.right + 0.5) out.push(String(e.className?.baseVal ?? e.className ?? e.tagName).slice(0, 30) + ' ' + Math.round(b.right) + '>' + Math.round(r.right)); } return out.slice(0, 6); })()`);
        hold(at, "nothing past the ask's own right edge", !right.length, right);
        const ring = await app.run(`(() => { const a = document.activeElement; if (!a || a === document.body) return null; const s = getComputedStyle(a); return { el: a.tagName + '.' + String(a.className).slice(0, 30), outline: s.outlineStyle === 'none' ? 'none' : s.outlineStyle + ' ' + s.outlineWidth, shadow: s.boxShadow }; })()`);
        hold(at, "no focus ring drawn as the ask opens", !ring || ring.outline === "none" || ring.outline.endsWith(" 0px"), ring);
        const head = await app.run(`(() => { const v = ${V}; const h = v.querySelector('h1'); const top = v.getBoundingClientRect().top; const hb = h.getBoundingClientRect(); const next = v.querySelector('.akv-m, .akp, .akv-from'); return { titleTop: Math.round(hb.top), fromPane: Math.round(hb.top - top), belowTitle: next ? Math.round(next.getBoundingClientRect().top - hb.bottom) : null }; })()`);
        hold(at, "the title clear of the top (>= 8px) and of what follows it (>= 4px)", head.titleTop >= 8 && (head.belowTitle === null || head.belowTitle >= 4), head);
        const frame = await app.run(`(() => { const c = ${V}.querySelector('.pgr-c'); const s = getComputedStyle(c); return { width: s.borderTopWidth, style: s.borderTopStyle, color: s.borderTopColor, }; })()`);
        hold(at, "the deliverable's frame: a 1px hairline in both modes", frame.style === "solid" && parseFloat(frame.width) >= 1, frame);
        const bar = await app.run(`(() => { const b = ${V}.querySelector('.akb'); if (!b) return null; const f = b.querySelector('.akf > textarea'); return { tray: __l3.ratio(__l3.under(b), __l3.under(b, false)), field: f ? __l3.ratio(__l3.under(f), __l3.under(b)) : null }; })()`);
        hold(at, "the answer bar: its tray a step off the ground and its field a step off the tray (each >= 1.08)", bar && bar.tray >= 1.08 && (bar.field === null || bar.field >= 1.08), bar);
        const words = await app.run(`${V}.innerText`);
        hold(at, "no 'A page' on the ask", !/\bA page\b/.test(words), /\bA page\b/.test(words));

        // Noting: Add notes pressed.
        const tog = `[...${V}.querySelectorAll('.pgr-a button')].find((b) => /^(Add notes|Finish notes)$/.test(b.textContent.trim()))`;
        await app.run(`(${tog}.scrollIntoView({ block: 'center' }), ${tog}.click(), true)`);
        await app.until(`!!${V}.querySelector('.pgr-c.on')`, 5_000);
        await app.run(`(document.activeElement?.blur?.(), true)`);
        await wait(300);
        await shoot(app, tag("ask-review-noting"));
        const atn = tag("ask-review-noting");
        const b = await app.run(`(() => { const b = ${tog}; const pri = [...${V}.querySelectorAll('.btn.pri')].filter(__l3.seen).map((x) => x.textContent.trim()); return { text: b.textContent.trim(), pri: b.classList.contains('pri'), on: b.classList.contains('is-on'), pressed: b.getAttribute('aria-pressed'), ring: getComputedStyle(b).boxShadow, primaries: pri, fill: __l3.fill(b) }; })()`);
        hold(atn, "noting: the toggle says Finish notes, is secondary (never .pri), pressed (is-on, a ring), Approve the one primary", b.text === "Finish notes" && !b.pri && b.on && b.pressed === "true" && b.ring !== "none" && !b.primaries.includes("Finish notes"), b);
        hold(atn, "noting: the toggle's words legible on its fill (>= 4.5), at full strength", b.fill.text >= 4.5 && Number(b.fill.opacity) === 1, b.fill);
        await holdSideways(app, atn, V);
        // Note on the whole deliverable, brought into view: clear of the docked answer bar, never under it.
        await app.run(`(${V}.querySelector('.pgr-sk button').scrollIntoView({ block: 'end' }), true)`);
        await wait(300);
        await shoot(app, tag("ask-review-noting-end"));
        const sk = await app.run(`(() => { const b = ${V}.querySelector('.pgr-sk button').getBoundingClientRect(); const bar = ${V}.querySelector('.akb')?.getBoundingClientRect(); const pt = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return { bottom: Math.round(b.bottom), bar: bar ? Math.round(bar.top) : null, clear: bar ? Math.round(bar.top - b.bottom) : null, hit: !!pt?.closest('.pgr-sk') }; })()`);
        hold(tag("ask-review-noting-end"), "Note on the whole deliverable: in view, above the answer bar (>= 8px clear), nothing over it", sk.hit && (sk.bar === null || sk.clear >= 8), sk);
        await app.run(`(${tog}.click(), true)`);
      });
    }
  } finally {
    await app.close();
  }
}

writeFileSync(join(out, "facts.json"), J({ shots, facts, misses }, null, 1));
console.log(`\n${shots.length} shots, ${facts.length} measures, ${misses.length} missed`);
for (const m of misses) console.log(`MISS ${m}`);
process.exit(misses.length ? 1 : 0);
