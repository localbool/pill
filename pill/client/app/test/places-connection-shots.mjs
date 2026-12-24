// Pictures and measures of Places' Connection (`#/settings/places/connection`) as a page of Places, off the drawer's
// CSS (itm_01M9ZEVZZ0ARYMN42EXRVK7TZ4, Review 1 note #18844): its ways in as cards one step off the ground (on
// the phone, rows of one such panel: settings-surfaces.css), what sits
// on a card one step further, a switch that cannot be turned dimmed as the kit dims, the pairing link (its QR and link) and
// Tailscale's setup line lying flat in the Tailscale card. Two hubs: one whose tailnet serves it (PILL_HUB_TAILSCALE_URL)
// and one whose Tailscale runs and serves nothing yet (a stand-in `tailscale` on PATH, so the setup line is said). At
// the desktop (1440x900, a mouse), a tablet (834x1194, a finger) and a phone (390x844, a finger), each in Ink (Dark)
// and Paper (Light). Every measure is said (`facts.json` in the folder); one that misses its floor is said again at
// the end and the run exits 1. Not a test of the suite.
// CHROME=… [SHOTS_FMT=png|webp|jpeg] [SHOTS_Q=1..100] [SHOTS_DPR=1..3] node test/places-connection-shots.mjs <folder>
// (SHOTS_FMT: the pictures' format, png by default; SHOTS_Q: webp's or jpeg's quality, 80 by default; SHOTS_DPR: their
// device pixel ratio, 2 by default.)

import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";

const out = resolve(process.argv[2] ?? "shots");
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;

const VIEWS = [
  ["desktop", 1440, 900, false],
  ["tablet", 834, 1194, true],
  ["phone", 390, 844, true],
];
const TAILNET = "https://studio.tail1234.ts.net";
// A Tailscale that runs on the hub's machine and serves nothing to the hub: the hub says the line that serves it.
const fake = mkdtempSync(join(tmpdir(), "pill-ts-"));
writeFileSync(join(fake, "tailscale"), `#!/bin/sh\ncase "$1" in\n  status) echo '{"BackendState":"Running","Self":{"DNSName":"studio.tail1234.ts.net."}}' ;;\n  serve) echo '{}' ;;\n  *) exit 1 ;;\nesac\n`);
chmodSync(join(fake, "tailscale"), 0o755);
const HUBS = {
  served: () => {
    process.env.PILL_HUB_TAILSCALE_URL = TAILNET;
    process.env.PATH = process.env.PATH.split(":").filter((p) => p !== fake).join(":");
  },
  setup: () => {
    delete process.env.PILL_HUB_TAILSCALE_URL;
    process.env.PATH = `${fake}:${process.env.PATH}`;
  },
};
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

const FMT = ["webp", "jpeg"].includes(process.env.SHOTS_FMT ?? "") ? process.env.SHOTS_FMT : "png";
const QUALITY = Math.min(100, Math.max(1, Number(process.env.SHOTS_Q) || 80));
const EXT = FMT === "jpeg" ? "jpg" : FMT;
// SHOTS_DPR: the pictures' device pixel ratio, 2 by default (1 for a pack small enough to pass along whole).
const DPR = Math.min(3, Math.max(1, Number(process.env.SHOTS_DPR) || 2));
async function shoot(app, name) {
  await wait(450);
  const { data } = await app.send("Page.captureScreenshot", { format: FMT, ...(FMT === "png" ? {} : { quality: QUALITY }), captureBeyondViewport: false });
  writeFileSync(join(out, `${name}.${EXT}`), Buffer.from(data, "base64"));
  shots.push(`${name}.${EXT}`);
  console.log(`shot ${name}.${EXT}`);
}

async function attempt(name, fn) {
  try {
    await fn();
  } catch (e) {
    misses.push(`${name}: did not draw (${String(e.message).slice(0, 300)})`);
    console.log(`MISS ${name}: did not draw: ${String(e.message).slice(0, 300)}`);
  }
}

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

const CARDS = `[...document.querySelectorAll('.us-page .plc2 .pcn > li')].filter(__l3.seen)`;

/** A switch dimmed by the kit's own `--u-dim`, and dimmed at all. */
const dimmed = (s) => Number(s.dim) > 0 && Number(s.dim) < 1 && Number(s.opacity) === Number(s.dim);

/** What every state holds to: the cards, their words, their quiet buttons and chips, a switch that cannot be turned. */
async function holdCards(app, at, phone) {
  await holdSideways(app, at, `document.querySelector('.us-page')`);
  const host = await app.run(`(() => { const c = document.querySelector('.us-page .pcn'); return c ? { plc2: !!c.closest('.plc2'), pdr: !!c.closest('.pdr'), display: getComputedStyle(c).display, list: getComputedStyle(c).listStyleType, pad: getComputedStyle(c).paddingLeft, edge: __l3.ratio(__l3.under(c), __l3.under(c, false)), radius: parseFloat(getComputedStyle(c).borderTopLeftRadius) } : null; })()`);
  hold(at, "the ways in: a list on the Places page (.plc2), no drawer round it, a grid with no bullets or indent", host && host.plc2 && !host.pdr && host.display === "grid" && host.list === "none" && host.pad === (phone ? "16px" : "0px"), host);
  if (phone) hold(at, "on the phone, one panel round them all: a fill off the ground (>= 1.05), rounded (>= 12px)", host && host.edge >= 1.05 && host.radius >= 12, host);
  const intro = await app.run(`(() => { const u = document.querySelector('.us-page .pcn'); const b = u?.parentElement; const p = b?.querySelector(':scope > p.q'); return u && p ? { body: b.matches('.pdb'), gap: Math.round(u.getBoundingClientRect().top - p.getBoundingClientRect().bottom) } : null; })()`);
  hold(at, "the intro and the ways in: one body (.pdb), 12..18px apart (never touching)", intro && intro.body && intro.gap >= 12 && intro.gap <= 18, intro);
  const cards = await app.run(`${CARDS}.map((li) => { const s = getComputedStyle(li); return { t: (li.querySelector('b')?.textContent ?? '').slice(0, 20), edge: __l3.ratio(__l3.under(li), __l3.under(li, false)), radius: parseFloat(s.borderTopLeftRadius), pad: parseFloat(s.paddingLeft), display: s.display }; })`);
  if (phone) hold(at, "every way in a row of that panel: no fill, corner or side padding of its own, a grid", cards.length >= 3 && cards.every((c) => c.edge === 1 && c.radius === 0 && c.pad === 0 && c.display === "grid"), cards);
  else hold(at, "every way in a card: a fill off the ground (>= 1.05), rounded (>= 8px), padded (>= 12px), a grid", cards.length >= 3 && cards.every((c) => c.edge >= 1.05 && c.radius >= 8 && c.pad >= 12 && c.display === "grid"), cards);
  const g = await app.run(`__l3.gaps(document.querySelector('.us-page .pcn'))`);
  // Rows meet: their own padding, top and bottom, holds their words apart.
  const apart = await app.run(`${CARDS}.map((li) => { const s = getComputedStyle(li); return Math.min(parseFloat(s.paddingTop), parseFloat(s.paddingBottom)); })`);
  if (phone) hold(at, "the rows meet, each padded (>= 8px) top and bottom", g.length >= 2 && g.every((x) => x.gap === 0) && apart.every((v) => v >= 8), { gaps: g.map((x) => x.gap), apart });
  else hold(at, "the cards a gap apart (every gap 6..12px, none touching)", g.length >= 2 && g.every((x) => x.gap >= 6 && x.gap <= 12), g);
  const heads = await app.run(`[...document.querySelectorAll('.us-page .pcn .pcnh')].filter(__l3.seen).map((h) => { const s = getComputedStyle(h); const kids = [...h.children].filter(__l3.seen).map((k) => k.getBoundingClientRect()); const mid = (r) => (r.top + r.bottom) / 2; const b = h.querySelector('b'); const q = h.querySelector('.q'); const bg = __l3.under(h); return { t: b?.textContent.slice(0, 20), display: s.display, cols: s.gridTemplateColumns.split(' ').length, aligned: kids.length >= 3 && Math.max(Math.abs(mid(kids[0]) - mid(kids[1])), Math.abs(mid(kids[2]) - mid(kids[1]))) <= 12, inside: kids.every((k) => k.right <= h.getBoundingClientRect().right + 0.5), weight: Number(getComputedStyle(b).fontWeight), name: __l3.ratio(__l3.rgb(getComputedStyle(b).color), bg), quiet: q ? __l3.ratio(__l3.rgb(getComputedStyle(q).color), bg) : null }; })`);
  hold(at, "each card's head: mark, words, end on one row (3 columns, centred), nothing past the card", heads.length >= 2 && heads.every((h) => h.display === "grid" && h.cols === 3 && h.aligned && h.inside), heads);
  hold(at, "each card's name in the name's weight (>= 600), legible (>= 4.5); its second line legible (>= 4.5)", heads.every((h) => h.weight >= 600 && h.name >= 4.5 && (h.quiet === null || h.quiet >= 4.5)), heads.map(({ t, weight, name, quiet }) => ({ t, weight, name, quiet })));
  // fill() reads a button's own colours, not its opacity: a disabled one (at half strength) is said apart, with the
  // contrast its words keep once that half strength is laid over the card (`seen`).
  const btns = await app.run(`[...document.querySelectorAll('.us-page .pcn .btn.ton')].filter(__l3.seen).map((b) => { const f = __l3.fill(b); const disabled = b.disabled || b.getAttribute('aria-disabled') === 'true'; const op = Number(f.opacity); const card = __l3.under(b, false); const own = __l3.under(b); const mix = (c) => ({ r: c.r * op + card.r * (1 - op), g: c.g * op + card.g * (1 - op), b: c.b * op + card.b * (1 - op), a: 1 }); const words = __l3.rgb(getComputedStyle(b).color) ?? own; return { t: b.textContent.trim().slice(0, 24), disabled, h: Math.round(b.getBoundingClientRect().height), ...f, seen: Math.round(__l3.ratio(mix(words), mix(own)) * 100) / 100 }; })`);
  const on = btns.filter((b) => !b.disabled), off = btns.filter((b) => b.disabled);
  hold(at, "every quiet button on a card that can be pressed: a pill off it (edge >= 1.08), its words legible (>= 4.5), at full strength", on.every((b) => b.edge >= 1.08 && b.text >= 4.5 && Number(b.opacity) === 1), on);
  if (off.length) hold(at, "a quiet button that cannot be pressed yet (Save, nothing typed): a pill off its card (edge >= 1.08) at half strength, its words still read (>= 2.5 as seen)", off.every((b) => b.edge >= 1.08 && Number(b.opacity) === 0.5 && b.seen >= 2.5), off);
  const chips = await app.run(`[...document.querySelectorAll('.us-page .pcn .pcnh > .chip')].filter(__l3.seen).map((c) => { const s = getComputedStyle(c); const f = __l3.rgb(s.backgroundColor); const card = __l3.under(c, false); const fill = f && f.a > 0 ? { r: f.r * f.a + card.r * (1 - f.a), g: f.g * f.a + card.g * (1 - f.a), b: f.b * f.a + card.b * (1 - f.a), a: 1 } : card; return { t: c.textContent.trim(), clip: s.backgroundClip, edge: __l3.ratio(fill, card), text: __l3.ratio(__l3.rgb(s.color), fill) }; })`);
  hold(at, "On: a chip off its card (edge >= 1.08), legible (>= 4.5)", chips.length >= 1 && chips.every((c) => c.edge >= 1.08 && c.text >= 4.5), chips);
  const sw = await app.run(`[...document.querySelectorAll('.us-page .pcn .u-switch')].filter(__l3.seen).map((s) => { const r = s.getBoundingClientRect(); return { label: document.getElementById(s.getAttribute('aria-labelledby'))?.textContent, disabled: s.getAttribute('aria-disabled') === 'true' || s.hasAttribute('data-disabled') || s.disabled === true, opacity: getComputedStyle(s).opacity, dim: getComputedStyle(s).getPropertyValue('--u-dim').trim(), cursor: getComputedStyle(s).cursor, w: Math.round(r.width), h: Math.round(r.height) }; })`);
  hold(at, "every switch drawn (>= 28x16); one that cannot be turned dimmed as the kit dims (`--u-dim`, no pointer)", sw.length >= 2 && sw.every((s) => s.w >= 28 && s.h >= 16) && sw.filter((s) => s.disabled).every((s) => dimmed(s) && s.cursor !== "pointer"), sw);
  return { sw, btns };
}

for (const [view, width, height, finger] of VIEWS) {
  for (const hub of ["served", "setup"]) {
    HUBS[hub]();
    const app = await openApp({ width, height, hover: !finger, scale: DPR });
    try {
      await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: DPR, mobile: width <= 600 });
      if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      for (const m of ["ink", "paper"]) {
        const tag = (s) => `${s}-${view}-${m === "ink" ? "dark" : "light"}`;
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${m}` });
        await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(m)} && !!document.querySelector('.col, .main')`, 30_000);
        await wait(400);

        if (hub === "served") {
          // 1. Connection on a hub its tailnet serves: the relay, the local machine, Tailscale on with its link.
          await attempt(tag("connection"), async () => {
            await openSettings(app, "connection");
            await app.until(`!!document.querySelector('.us-page .pcn') && document.querySelector('.us-page .pcn').textContent.includes(${J(TAILNET)})`, 20_000);
            await wait(600);
            await shoot(app, tag("connection"));
            const at = tag("connection");
            await holdCards(app, at, width <= 600);
            const words = await app.run(`[...document.querySelectorAll('.us-page .pcn > li :is(.pcnh, .rlyh) b')].map((b) => b.textContent)`);
            hold(at, "the relay first, then Local machine, then Tailscale", J(words.slice(0, 3)) === J(["pill.link relay", "Local machine", "Tailscale"]), words);
            const body = await app.run(`(() => { const b = document.querySelector('.us-page .pcn .pcnb'); if (!b) return null; const li = b.closest('li'); const h = li.querySelector('.pcnh').getBoundingClientRect(); const r = b.getBoundingClientRect(); const a = b.querySelector('.pcna'); return { display: getComputedStyle(b).display, under: Math.round(r.top - h.bottom), inside: r.right <= li.getBoundingClientRect().right + 0.5, indent: Math.round(r.left - h.left), row: a ? getComputedStyle(a).display : null, wrap: a ? getComputedStyle(a).flexWrap : null }; })()`);
            hold(at, "Tailscale's link and its buttons under the head (>= 8px), inside the card, the buttons a wrapping row", body && body.display === "grid" && body.under >= 8 && body.inside && body.row === "flex" && body.wrap === "wrap", body);
          });

          // 2. Pair phone: the QR and its link lying in the Tailscale card, the QR dark on light in either mode.
          await attempt(tag("connection-pair"), async () => {
            const pair = `[...document.querySelectorAll('.us-page .pcn .pcna button')].find((b) => b.textContent.trim() === 'Pair phone')`;
            await app.run(`(${pair}.click(), true)`);
            await app.until(`!!document.querySelector('.us-page .pcn .pqr svg') && !!document.querySelector('.us-page .pcn .pplk code')`, 15_000);
            await app.run(`(document.querySelector('.us-page .pcn .ppr').scrollIntoView({ block: 'center' }), document.activeElement?.blur?.(), true)`);
            await wait(500);
            await shoot(app, tag("connection-pair"));
            const at = tag("connection-pair");
            await holdSideways(app, at, `document.querySelector('.us-page')`);
            const p = await app.run(`(() => { const ppr = document.querySelector('.us-page .pcn .ppr'); const li = ppr.closest('li'); const q = ppr.querySelector('.pqr').getBoundingClientRect(); const l = ppr.querySelector('.pplk').getBoundingClientRect(); const c = li.getBoundingClientRect(); const s = getComputedStyle(ppr); return { display: s.display, cols: s.gridTemplateColumns, qr: [Math.round(q.width), Math.round(q.height)], side: Math.round(l.left - q.right), below: Math.round(l.top - q.bottom), centre: Math.round((q.left + q.right) / 2 - (ppr.getBoundingClientRect().left + ppr.getBoundingClientRect().right) / 2), inside: q.left >= c.left - 0.5 && l.right <= c.right + 0.5 && q.bottom <= c.bottom + 0.5, own: __l3.rgb(getComputedStyle(ppr).backgroundColor)?.a ?? 0 }; })()`);
            // A phone (max-width 600px, places.css) stacks the QR over the link, centred; wider, the QR stands beside it.
            if (width <= 600) hold(at, "the pairing link on a phone: its 148px QR over the link (>= 8px), centred, both inside the Tailscale card, no fill of its own", p.display === "grid" && p.qr[0] === 148 && p.qr[1] === 148 && p.below >= 8 && Math.abs(p.centre) <= 2 && p.inside && p.own === 0, p);
            else hold(at, "the pairing link: its 148px QR beside the link (>= 12px), both inside the Tailscale card, no fill of its own", p.display === "grid" && p.qr[0] === 148 && p.qr[1] === 148 && p.side >= 12 && p.inside && p.own === 0, p);
            const qr = await app.run(`(() => { const svg = document.querySelector('.us-page .pcn .pqr svg'); const rects = [...svg.querySelectorAll('rect, path')]; const fills = [...new Set(rects.map((r) => getComputedStyle(r).fill))]; return { fills: fills.slice(0, 4) }; })()`);
            const dl = await app.run(`(() => { const svg = document.querySelector('.us-page .pcn .pqr svg'); const cols = [...svg.querySelectorAll('rect, path')].map((r) => __l3.rgb(getComputedStyle(r).fill)).filter(Boolean); if (cols.length < 2) return null; const lum = (c) => c.r + c.g + c.b; cols.sort((a, b) => lum(a) - lum(b)); return __l3.ratio(cols[0], cols[cols.length - 1]); })()`);
            hold(at, "the QR: dark on light, readable (its two colours >= 7)", dl === null || dl >= 7, { contrast: dl, ...qr });
            const link = await app.run(`(() => { const c = document.querySelector('.us-page .pcn .pplk .pcm'); return c ? { edge: __l3.ratio(__l3.under(c), __l3.under(c, false)), text: __l3.ratio(__l3.rgb(getComputedStyle(c.querySelector('code')).color), __l3.under(c)) } : null; })()`);
            hold(at, "the link: its code on a fill off the card (>= 1.05), legible (>= 4.5)", link && link.edge >= 1.05 && link.text >= 4.5, link);
            const ttl = await app.run(`(() => { const t = document.querySelector('.us-page .pcn [data-ttl]'); return t ? __l3.ratio(__l3.rgb(getComputedStyle(t).color), __l3.under(t)) : null; })()`);
            hold(at, "Expires in …: legible on the card (>= 4.5)", ttl === null || ttl >= 4.5, ttl);
          });

          // 2b. A second screen opens that link (as places.test does): it waits, named in the Tailscale card with Deny and
          // Approve, until it is answered here. Denied at the end, so the next mode starts with no one waiting.
          await attempt(tag("connection-waiting"), async () => {
            const link = await app.run(`document.querySelector('.us-page .pcn .pplk code')?.textContent.trim() ?? ''`);
            if (!link.includes("#")) throw new Error(`no pairing link to open: ${J(link)}`);
            const other = await app.page(`http://127.0.0.1:${app.port}/${link.slice(link.indexOf("#"))}`);
            try {
              const row = `document.querySelector('.us-page .pcn .ppas .ppa')`;
              await app.until(`!!${row}`, 20_000);
              await app.run(`(${row}.scrollIntoView({ block: 'center' }), document.activeElement?.blur?.(), true)`);
              await wait(500);
              await shoot(app, tag("connection-waiting"));
              const at = tag("connection-waiting");
              await holdSideways(app, at, `document.querySelector('.us-page')`);
              const w = await app.run(`(() => { const a = ${row}; const li = a.closest('.pcn > li'); const r = a.getBoundingClientRect(), c = li.getBoundingClientRect(); const deny = [...a.querySelectorAll('.ppab .btn.ton')].find((b) => b.textContent.trim() === 'Deny'); return { inCard: !!li && r.left >= c.left - 0.5 && r.right <= c.right + 0.5, edge: __l3.ratio(__l3.under(a), __l3.under(a, false)), name: __l3.ratio(__l3.rgb(getComputedStyle(a.querySelector('b')).color), __l3.under(a)), deny: deny ? { h: Math.round(deny.getBoundingClientRect().height), ...__l3.fill(deny) } : null }; })()`);
              hold(at, "the waiting screen: a row inside the Tailscale card, off it (edge >= 1.08), its name legible (>= 4.5)", w.inCard && w.edge >= 1.08 && w.name >= 4.5, w);
              hold(at, `its Deny: a pill off the row (edge >= 1.08), legible (>= 4.5)${finger ? ", 44px to a finger" : ""}`, w.deny && w.deny.edge >= 1.08 && w.deny.text >= 4.5 && (!finger || w.deny.h >= 44), w.deny);
              await app.run(`([...${row}.querySelectorAll('.ppab .btn.ton')].find((b) => b.textContent.trim() === 'Deny')?.click(), true)`);
              await app.until(`!document.querySelector('.us-page .pcn .ppas .ppa')`, 15_000).catch(() => {});
            } finally {
              await other.close().catch(() => {});
            }
          });
        } else {
          // 3. Tailscale running, serving nothing: the card says so, its switch dimmed, the setup line flat.
          await attempt(tag("connection-setup"), async () => {
            await openSettings(app, "connection");
            await app.until(`!!document.querySelector('.us-page .pcn details.ptsu')`, 20_000);
            await app.run(`(document.querySelector('.us-page .pcn details.ptsu').open = true, true)`);
            // The owner's own relay, open: its address field on the relay's card.
            const own = `document.querySelector('.us-page .pcn .rlyt')`;
            await app.run(`(${own}?.click(), true)`);
            await app.until(`!!document.querySelector('.us-page .pcn .rlyf .fld')`, 5_000).catch(() => {});
            await app.run(`(document.activeElement?.blur?.(), true)`);
            await wait(600);
            await shoot(app, tag("connection-setup"));
            const at = tag("connection-setup");
            const { sw } = await holdCards(app, at, width <= 600);
            const ts = sw.find((s) => s.label === "Tailscale");
            hold(at, "Tailscale's switch: cannot be turned (no address yet), dimmed as the kit dims", ts && ts.disabled && dimmed(ts), ts);
            const off = await app.run(`(() => { const li = [...document.querySelectorAll('.us-page .pcn > li')].find((l) => l.querySelector('.pcnh b')?.textContent === 'Tailscale'); const b = li.querySelector('.pcnh b'); return { off: li.classList.contains('is-off'), color: getComputedStyle(b).color, text2: getComputedStyle(li.querySelector('.pcnh .q')).color, contrast: __l3.ratio(__l3.rgb(getComputedStyle(b).color), __l3.under(li)) }; })()`);
            hold(at, "Tailscale off: its name in the second colour, still legible (>= 4.5)", off.off && off.color === off.text2 && off.contrast >= 4.5, off);
            const su = await app.run(`(() => { const d = document.querySelector('.us-page .pcn details.ptsu'); const li = d.closest('li'); const s = getComputedStyle(d); const sum = d.querySelector('summary').getBoundingClientRect(); return { fill: __l3.rgb(s.backgroundColor)?.a ?? 0, pad: s.paddingLeft, inside: d.getBoundingClientRect().right <= li.getBoundingClientRect().right + 0.5, summary: Math.round(sum.height), cmd: !!d.querySelector('.pcm code'), words: __l3.ratio(__l3.rgb(getComputedStyle(d.querySelector('summary > span')).color), __l3.under(li)) }; })()`);
            hold(at, `Tailscale's setup line: flat on the card (no fill, no padding), inside it, its line shown, its words legible (>= 4.5)${finger ? ", its summary a 44px finger target" : ""}`, su.fill === 0 && su.pad === "0px" && su.inside && su.cmd && su.words >= 4.5 && (!finger || su.summary >= 44), su);
            const fld = await app.run(`(() => { const f = document.querySelector('.us-page .pcn .rlyf .fld'); return f ? { edge: __l3.ratio(__l3.under(f), __l3.under(f, false)), h: Math.round(f.getBoundingClientRect().height) } : null; })()`);
            hold(at, `the owner's relay address field: a fill off the relay's card (>= 1.05)${finger ? ", 44px to a finger, as its Save" : ""}`, fld && fld.edge >= 1.05 && (!finger || fld.h >= 44), fld);
          });
        }
      }
    } finally {
      await app.close();
    }
  }
}

writeFileSync(join(out, "facts.json"), J({ shots, facts, misses }, null, 1));
console.log(`\n${shots.length} shots, ${facts.length} measures, ${misses.length} missed`);
for (const m of misses) console.log(`MISS ${m}`);
process.exit(misses.length ? 1 : 0);
