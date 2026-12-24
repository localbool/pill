// What `uux-coarse-fit-live.test.mjs` and `uux-coarse-fit-shots.mjs` share (itm_01M9VXB5VK9KKNC2EHD39WDHQS): the
// Settings pages they visit, how a page is reached at a size and pointer, and FIT, the page's measures of the three
// things the tablet's screenshot audit caught: a section's head action hanging under its hairline, a model chip whose
// tap box is under 44 for a finger, and a pairing link that scrolls inside its column.

import { PHONE_MAX } from "./browser.mjs";

const J = JSON.stringify;

export const ROUTES = [
  // Providers' head ends in Add provider; Default model's row ends in a model chip.
  { name: "models", hash: "#/settings/models", ready: `!!document.querySelector('.u-set-models .u-set-head-act .u-btn') && !!document.querySelector('.u-set-models .u-mp-chip')` },
  // The naming model's chip (Auto (…)) and Add fallback's.
  { name: "naming", hash: "#/settings/models/naming", ready: `document.querySelectorAll('.us-page .u-mp-chip').length >= 2` },
  // The pairing link under its code.
  { name: "devices-pair", hash: "#/settings/devices/pair", ready: `!!document.querySelector('.us-page .u-code .u-code-l')?.textContent` },
];

// A touch laptop's pointers, said to Blink as Chrome starts (openApp's `chrome`, in place of `hover`): a mouse that
// hovers first (hover 2, fine 4), a screen that also takes a finger (pointers fine|coarse 6, hovers none|hover 3).
// Chrome 151 takes no `pointer` or `any-pointer` from Emulation.setEmulatedMedia, so the media alone never made one.
export const HYBRID_FLAGS = ["--blink-settings=primaryHoverType=2,availableHoverTypes=3,primaryPointerType=4,availablePointerTypes=6"];

/**
 * Finger, mouse or both (`hybrid`: a touch laptop, whose mouse is the primary pointer and whose screen also takes a
 * finger; open its Chrome with HYBRID_FLAGS), then the page at that size and mode, waited on until `ready` holds.
 */
export async function at(app, { width, height, finger, hybrid, mode, hash, ready }) {
  // Touch emulation is sent only when it changes: a second `enabled: false` in one Chrome (151) leaves it with no
  // pointer at all (`pointer: none`), and setEmulatedMedia cannot bring the mouse back.
  if ((app.touch ?? false) !== !!finger) {
    await app.send("Emulation.setTouchEmulationEnabled", finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    app.touch = !!finger;
  }
  const media = (hover, pointer, anyHover, anyPointer) => [
    { name: "hover", value: hover },
    { name: "pointer", value: pointer },
    { name: "any-hover", value: anyHover },
    { name: "any-pointer", value: anyPointer },
  ];
  // The media each view means, said outright too: Chrome 151 takes hover and pointer from the launch flags (openApp's
  // `hover`, HYBRID_FLAGS) and touch emulation, so FIT reads back which pointers took and the live test checks them.
  await app.send("Emulation.setEmulatedMedia", { features: finger ? media("none", "coarse", "none", "coarse") : hybrid ? media("hover", "fine", "hover", "coarse") : media("hover", "fine", "hover", "fine") });
  await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: width <= PHONE_MAX });
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}${hash}` });
  await app.until(`document.documentElement.dataset.mode === ${J(mode)} && location.hash === ${J(hash)} && !!document.querySelector('.us-page')`, 30_000);
  if (ready) await app.until(ready, 15_000);
  // Fonts and the page's last layout.
  await app.run(`document.fonts.ready.then(() => true)`);
  // Back to the top: a hop within one document keeps what scrolled before it. Models -> Naming stays in the same
  // `models` area and reuses its `.u-body` (the page's scroller on desktop and tablet), and on a phone a hash hop in
  // the same mode reuses `.main`, so a page would otherwise open where FIT or SHOW left the last one. Every box in and
  // around the page, and the document, then one frame for the layout to settle.
  await app.run(`(() => { for (const e of document.querySelectorAll('.us-page, .us-page *')) if (e.scrollTop) e.scrollTop = 0; for (let e = document.querySelector('.us-page'); e; e = e.parentElement) if (e.scrollTop) e.scrollTop = 0; document.scrollingElement.scrollTop = 0; return new Promise((r) => requestAnimationFrame(() => r(true))); })()`);
}

/** How far anything in or around the page is scrolled down, as the page opens: each box with a scrollTop. Empty when
 * every one (the page's own boxes, its ancestors and the document) is at its top. */
export const SCROLLED = `(() => {
  const at = [];
  const page = document.querySelector('.us-page');
  const name = (e) => e.tagName.toLowerCase() + (e.className && typeof e.className === 'string' ? '.' + e.className.trim().split(/ +/).join('.') : '');
  for (const e of document.querySelectorAll('.us-page, .us-page *')) if (e.scrollTop) at.push({ box: name(e), top: e.scrollTop });
  for (let e = page?.parentElement; e; e = e.parentElement) if (e.scrollTop) at.push({ box: name(e), top: e.scrollTop });
  if (document.scrollingElement.scrollTop && !at.some((a) => a.box === name(document.scrollingElement))) at.push({ box: 'document', top: document.scrollingElement.scrollTop });
  return at;
})()`;

// In-page helpers FIT and SHOW share: the box an element scrolls in, the dock's height at the foot (the phone's 74px;
// 0 elsewhere), the part of the window where a press on an element reaches it (its scroller's box, less the dock), and
// scrolling an element's own pane only (as src/shell/scrollWithin.ts's scrollPane: never the page or the app's frame,
// `FRAME`, which scrollIntoView would slide too, `overflow: hidden` or not). `frame` says how far that frame and the
// document have moved: always 0.
const PORT = `
  const FRAME = 'html, body, .scr.app';
  const scroller = (e) => {
    for (let s = e.parentElement; s && !s.matches(FRAME); s = s.parentElement) {
      const o = getComputedStyle(s).overflowY;
      if ((o === 'auto' || o === 'scroll') && s.scrollHeight > s.clientHeight) return s;
    }
    return document.scrollingElement;
  };
  const dock = (() => { const p = document.createElement('div'); p.style.cssText = 'position:fixed;left:0;top:0;width:0;height:var(--u-dock, 0px);visibility:hidden;pointer-events:none'; document.body.appendChild(p); const h = p.getBoundingClientRect().height; p.remove(); return h; })();
  const port = (e) => { const s = scroller(e); const r = s === document.scrollingElement ? { top: 0, bottom: innerHeight } : s.getBoundingClientRect(); return { top: Math.max(0, r.top), bottom: Math.min(r.bottom, innerHeight - dock) }; };
  const clips = (x) => !!x && getComputedStyle(x).overflowY === 'hidden';
  const slide = (e, by) => { const s = scroller(e); if (s === document.scrollingElement && (clips(document.documentElement) || clips(document.body))) return; s.scrollBy({ top: by, behavior: 'instant' }); };
  const centre = (e) => { const b = e.getBoundingClientRect(), pt = port(e); slide(e, (b.top + b.bottom) / 2 - (pt.top + pt.bottom) / 2); };
  const frame = () => ({ doc: document.scrollingElement.scrollTop, app: document.querySelector('.scr.app')?.scrollTop ?? 0 });
`;

/**
 * The page's measures, in CSS px rounded to a tenth. Each head action and each chip is scrolled to its scroller's
 * centre first, so every one is measured and pressed where a finger can reach it (clear of the phone's dock), not only
 * the ones the page opens on:
 * - `heads`: each Settings section with an action at its head's end: the head's box (its bottom is the hairline), the
 *   action's, the action's centre against the head's words' centre, and whether a press on its centre lands on it.
 * - `chips`: each model chip (the kit's `.u-mp-chip`) on the page: its box (what a finger hits: a border, where it has
 *   one, is part of it), its painted pill (the box less its border), any hit area a ::before or ::after adds, whether the whole box is
 *   in the reachable part of the window, and whether a press one px in from its top and bottom edges lands on it.
 * - `codes`: the pairing link's code body (`.u-set-link`; a Tailscale command's block may scroll, the link must not):
 *   how far it scrolls sideways, and whether its words wrap.
 * - `copies`: each bare code block's Copy (`.u-code[data-copy] > .u-copy`: the pairing link's, a line to run's): its
 *   name, its box against its block's and its column's (none of it past either), and whether a press on its centre,
 *   once scrolled to its column's middle, lands on it.
 * - `qrs`: each code to scan (`.u-set-qr`): its box, its own paper, the ground it sits on (the first painted surface
 *   under it) and the ring around it (its box-shadow), to say it has an edge against that ground.
 * - `overflow`: how far the document scrolls sideways.
 * - `frame`: how far the document and the app's frame (`.scr.app`) scrolled down while measuring: 0 and 0, as only
 *   each element's own pane is scrolled.
 */
export const FIT = `(() => {
  ${PORT}
  const r1 = (n) => Math.round(n * 10) / 10;
  const box = (e) => { const b = e.getBoundingClientRect(); return { top: r1(b.top), bottom: r1(b.bottom), left: r1(b.left), right: r1(b.right), h: r1(b.height), w: r1(b.width) }; };
  const shown = (e) => !!e && e.getClientRects().length > 0;
  const page = document.querySelector('.us-page');
  const heads = [];
  for (const sec of page.querySelectorAll('.u-set-col > .u-set-sec')) {
    const h2 = sec.querySelector(':scope > h2');
    const act = sec.querySelector(':scope > .u-set-head-act');
    if (!shown(h2) || !shown(act)) continue;
    const ctl = [...act.querySelectorAll('.u-btn, .chip, button')].filter(shown);
    const static_ = getComputedStyle(act).position === 'static';
    const cs = getComputedStyle(h2);
    const acts = ctl.map((c) => {
      centre(c);
      const h = box(h2);
      const words = document.createRange();
      words.selectNodeContents(h2);
      const wr = words.getBoundingClientRect();
      const b = box(c);
      const at = document.elementFromPoint((b.left + b.right) / 2, (b.top + b.bottom) / 2);
      return { words: c.textContent.trim().slice(0, 40), ...b, head: h, below: r1(b.bottom - h.bottom), above: r1(h.top - b.top), off: r1((b.top + b.bottom) / 2 - (wr.top + wr.bottom) / 2), hit: !!at && (at === c || c.contains(at)) };
    });
    heads.push({ title: h2.textContent.trim(), head: acts[0]?.head ?? box(h2), tap: cs.getPropertyValue('--u-tap').trim(), minHeight: cs.minHeight, static: static_, acts });
  }
  const chips = [];
  for (const c of page.querySelectorAll('.u-mp-chip')) {
    if (!shown(c)) continue;
    centre(c);
    const b = box(c);
    const pt = port(c);
    const s = getComputedStyle(c);
    const bt = parseFloat(s.borderTopWidth), bb = parseFloat(s.borderBottomWidth);
    const pseudo = (p) => { const ps = getComputedStyle(c, p); if (ps.content === 'none' || ps.content === 'normal' || ps.position !== 'absolute') return 0; return r1(b.h - parseFloat(ps.top || 0) - parseFloat(ps.bottom || 0)); };
    // What a finger at the box's top and bottom edges lands on (one px in): the chip itself, or something else.
    const hitAt = (y) => { const e = document.elementFromPoint((b.left + b.right) / 2, y); return !!e && (e === c || c.contains(e)); };
    chips.push({ words: c.textContent.trim().slice(0, 40), ...b, painted: r1(b.h - bt - bb), border: [bt, bb], inView: b.top >= pt.top && b.bottom <= pt.bottom, port: { top: r1(pt.top), bottom: r1(pt.bottom) }, hitTop: hitAt(b.top + 1), hitBottom: hitAt(b.bottom - 1), before: pseudo('::before'), after: pseudo('::after') });
  }
  const codes = [];
  for (const c of page.querySelectorAll('.u-set-link .u-code-b')) {
    if (!shown(c)) continue;
    const pre = c.querySelector('pre');
    codes.push({ words: c.textContent.trim().slice(0, 48), scroll: c.scrollWidth - c.clientWidth, wraps: getComputedStyle(pre).whiteSpace, ...box(c) });
  }
  const copies = [];
  for (const c of page.querySelectorAll('.u-code[data-copy] > .u-copy')) {
    if (!shown(c)) continue;
    centre(c);
    const fig = c.parentElement;
    const col = fig.parentElement;
    const b = box(c), f = box(fig), k = box(col);
    const at = document.elementFromPoint((b.left + b.right) / 2, (b.top + b.bottom) / 2);
    const first = fig.querySelector('.u-code-l');
    // The first line's own box (an inline line's content area sits on its 20px line's centre: the half-leading is even).
    const fl = first ? first.getClientRects()[0] : null;
    copies.push({ name: c.getAttribute('aria-label'), code: (fig.getAttribute('aria-label') ?? '').slice(0, 48), ...b, fig: f, col: k, past: r1(Math.max(0, b.right - f.right, f.left - b.left, b.bottom - f.bottom, f.top - b.top, b.right - k.right, f.right - k.right)), hit: !!at && (at === c || c.contains(at)), off: fl ? r1((b.top + b.bottom) / 2 - (fl.top + fl.bottom) / 2) : null, wrap: fig.hasAttribute('data-wrap'), scroll: fig.querySelector('.u-code-b').scrollWidth - fig.querySelector('.u-code-b').clientWidth });
  }
  // The first painted surface under an element: no regex here (this template literal would drop its backslashes).
  const paint = (e) => { for (let x = e; x; x = x.parentElement) { const bg = getComputedStyle(x).backgroundColor; if (bg && bg !== 'transparent' && !(bg.startsWith('rgba') && bg.replaceAll(' ', '').endsWith(',0)'))) return bg; } return getComputedStyle(document.documentElement).backgroundColor; };
  const qrs = [];
  for (const q of page.querySelectorAll('.u-set-qr')) {
    if (!shown(q)) continue;
    const s = getComputedStyle(q);
    qrs.push({ ...box(q), paper: s.backgroundColor, ground: paint(q.parentElement), ring: s.boxShadow, border: s.borderTopWidth, line: getComputedStyle(document.documentElement).getPropertyValue('--u-line').trim(), padding: s.paddingTop });
  }
  return { coarse: matchMedia('(pointer: coarse)').matches, fine: matchMedia('(pointer: fine)').matches, anyCoarse: matchMedia('(any-pointer: coarse)').matches, hover: matchMedia('(hover: hover)').matches, at: document.documentElement.dataset.uAt, dock: r1(dock), overflow: document.documentElement.scrollWidth - innerWidth, heads, chips, codes, copies, qrs, frame: frame() };
})()`;

/**
 * Scrolls so every element `sels` names is on screen together (centred as one, in the part of the window a press
 * reaches); when they cannot all fit, the last is centred. Says where each one is, whether it is wholly in view, and
 * (`frame`) how far the document and the app's frame moved: 0 and 0, as only the last one's pane is scrolled.
 */
export const SHOW = (sels) => `(() => {
  ${PORT}
  const r1 = (n) => Math.round(n * 10) / 10;
  const els = ${J(sels)}.map((q) => [q, document.querySelector(q)]);
  const lost = els.filter(([, e]) => !e).map(([q]) => q);
  if (lost.length) return { lost };
  const last = els[els.length - 1][1];
  centre(last);
  const pt = port(last);
  const union = () => { const rs = els.map(([, e]) => e.getBoundingClientRect()); return { top: Math.min(...rs.map((r) => r.top)), bottom: Math.max(...rs.map((r) => r.bottom)) }; };
  let u = union();
  const together = u.bottom - u.top <= pt.bottom - pt.top;
  if (together) {
    slide(last, (u.top + u.bottom) / 2 - (pt.top + pt.bottom) / 2);
    u = union();
  }
  return {
    port: { top: r1(pt.top), bottom: r1(pt.bottom) }, dock: r1(dock), together, frame: frame(),
    targets: els.map(([q, e]) => { const b = e.getBoundingClientRect(); return { sel: q, words: e.textContent.trim().slice(0, 40), top: r1(b.top), bottom: r1(b.bottom), inView: b.top >= pt.top && b.bottom <= pt.bottom }; }),
  };
})()`;

// What the scrolled `models` shot brings on screen: Providers' Add provider and Default model's Choose a model.
export const MODELS_LOW = [".u-set-models .u-set-head-act .u-btn", ".u-set-models .u-mp-chip"];
