// The Office suite's menu bar, measured in a page: shared by `office-menu-bars-browser.test.mjs` (which holds the
// numbers), `office-menu-bars-shots.mjs` (which writes them next to its pictures) and `office-menu-bars.test.mjs` (which
// reads the three stylesheets by the names here). A file of the File Format Showcase (`demo/deliverables-showcase.mjs`)
// open Expanded; then one read of its bar, of the menu that is open, or of Docs' table picker (a menu of sizes, whose
// aimed-at cell the pictures show too).

import { MAIN, awayFromFiles, still } from "./minimal-chrome-probe.mjs";

const J = JSON.stringify;
export { MAIN, awayFromFiles, still };

/**
 * The app drawn again after `Page.reload`: the page before is marked first, so the wait is never answered by the
 * document on its way out.
 */
export async function reloaded(app) {
  await app.run(`(window.__leaving = true, true)`);
  await app.send("Page.reload", {});
  await app.until("typeof __pill !== 'undefined' && !window.__leaving && !!document.querySelector('.col')", 30_000);
}

/** The three bars: each editor's file kind in the showcase, its stylesheet, and what it calls its bar, a word, the row of tools under it, the
 * Menus button the bar folds into, and the hairline between a menu's groups. */
export const BARS = [
  { name: "Sheets", kind: "xlsx", css: "office/sheets-parity.css", bar: ".dlv-sheet-menubar", rule: ".dlv-sheet-menubar", word: ".dlv-mb-t", tools: ".dlv-sheet-tools", menus: ".dlv-mb-compact", sep: ".dlv-mi-group+.dlv-mi-group" },
  { name: "Docs", kind: "docx", css: "office/docs-parity.css", bar: ".dlv-docs-menubar", rule: ".dlv-docs-menubar", word: ".dlv-docs-menu", tools: ".dlv-docs-head .dlv-office-tools", menus: ".dlv-docs-menus", sep: ".dlv-docs-pop .sep" },
  { name: "Slides", kind: "pptx", css: "office/slides-parity.css", bar: ".dlv-sp-menubar", rule: ".dlv-office-deck .dlv-sp-menubar", word: ".dlv-sp-menu-t", tools: ".dlv-sp-toolbar", menus: ".dlv-sp-menus", sep: ".dlv-sp-sep" },
];

/** A CSS colour as Chrome says it (`rgb()`, `rgba()` or, mixed, `color(srgb …)`) in 0–255 and its alpha. */
const RGBA = `(v) => { const a = /^rgba?\\(([^)]+)\\)$/.exec(v); if (a) { const p = a[1].split(/[\\s,\\/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p[3] ?? 1]; } const c = /^color\\(srgb ([^)]+)\\)$/.exec(v); if (c) { const p = c[1].split(/[\\s\\/]+/).filter(Boolean).map(Number); return [Math.round(p[0] * 255), Math.round(p[1] * 255), Math.round(p[2] * 255), p[3] ?? 1]; } return null; }`;
/** The bar as it is drawn: its row, its first two words, what is under it, and each word's plate right now. */
export const BAR = (b) => `(() => {
  const s = document.querySelector(${J(MAIN)});
  const bar = s?.querySelector(${J(b.bar)});
  if (!bar || !bar.getClientRects().length) return null;
  const rgba = ${RGBA};
  const R = (e) => e.getBoundingClientRect();
  const px = (n) => Math.round(n * 100) / 100;
  const words = [...bar.querySelectorAll(${J(b.word)})];
  const [a, n] = words;
  const tools = s.querySelector(${J(b.tools)});
  const ca = getComputedStyle(a), cb = getComputedStyle(bar);
  let under = bar, ground = rgba(cb.backgroundColor);
  while (ground && ground[3] === 0 && under.parentElement) { under = under.parentElement; ground = rgba(getComputedStyle(under).backgroundColor); }
  const plate = (e) => { const c = getComputedStyle(e); return { fill: rgba(c.backgroundColor), ring: c.boxShadow, open: e.getAttribute("aria-expanded") === "true", keys: e === document.activeElement && e.matches(":focus-visible") }; };
  return {
    pointer: { hovers: matchMedia("(hover: hover)").matches, coarse: matchMedia("(pointer: coarse)").matches },
    paper: document.documentElement.dataset.mode === "paper",
    words: words.map((w) => w.textContent.trim()),
    at: [a, n].map((w) => ({ x: px(R(w).left + R(w).width / 2), y: px(R(w).top + R(w).height / 2) })),
    ground,
    row: { height: px(R(bar).height), gap: cb.columnGap, padding: cb.padding },
    word: {
      height: px(R(a).height), width: px(R(a).width), top: px(R(a).top - R(bar).top), ink: px(R(a).left + Number.parseFloat(ca.paddingLeft) - R(bar).left), next: px(R(n).left - R(a).right),
      font: ca.fontWeight + " " + ca.fontSize + "/" + ca.lineHeight, family: ca.fontFamily, spacing: ca.letterSpacing, color: rgba(ca.color), radius: ca.borderRadius, padding: ca.padding, cursor: ca.cursor,
    },
    tools: tools ? { top: px(R(tools).top - R(bar).top), padding: getComputedStyle(tools).paddingTop } : null,
    plates: [plate(a), plate(n)],
  };
})()`;
/**
 * The open menu: its first item's words, the first gap between two items that follow each other (a separator's room), its
 * least width, and how far into its line the first tick column stands (null where its lines keep none).
 */
export const MENU = `(() => {
  const m = [...document.querySelectorAll("[role=menu]")].find((x) => x.getClientRects().length > 0);
  if (!m) return null;
  const items = [...m.querySelectorAll("[role^=menuitem]")].filter((x) => x.getClientRects().length > 0);
  let gap = 0;
  for (let i = 1; i < items.length && !gap; i++) gap = Math.round(items[i].getBoundingClientRect().top - items[i - 1].getBoundingClientRect().bottom);
  const lines = [...m.querySelectorAll("[role=separator]")].filter((x) => x.getClientRects().length > 0).map((x) => Math.round(x.getBoundingClientRect().height * 100) / 100);
  const tick = m.querySelector(".dlv-mi-ck, .dlv-docs-check");
  const line = tick?.closest("[role^=menuitem]");
  const inset = line && tick.getClientRects().length ? Math.round(tick.getBoundingClientRect().left - line.getBoundingClientRect().left) : null;
  return { first: items[0]?.textContent.trim() ?? "", items: items.length, gap, lines, least: getComputedStyle(m).minWidth, tick: inset };
})()`;
/**
 * Docs' Insert › Table picker while it is open: where it is, the menu's own ground, and the face of three of its cells
 * (the one aimed at, one of those up to it, one past it): its fill as it is seen over that ground, and its ring. With
 * the size the picker says.
 */
export const PICKER = `(() => {
  const p = [...document.querySelectorAll(".dlv-docs-tablepick")].find((x) => x.getClientRects().length > 0);
  if (!p) return null;
  const rgba = ${RGBA};
  const r = p.getBoundingClientRect();
  let under = p, ground = rgba(getComputedStyle(p).backgroundColor);
  while (ground && ground[3] < 1 && under.parentElement) { under = under.parentElement; ground = rgba(getComputedStyle(under).backgroundColor); }
  const over = (c) => (c && ground ? [0, 1, 2].map((k) => Math.round(c[k] * c[3] + ground[k] * (1 - c[3]))) : null);
  const face = (e) => { if (!e) return null; const c = getComputedStyle(e, "::before"); return { size: e.getAttribute("aria-label"), fill: over(rgba(c.backgroundColor)), ring: c.boxShadow }; };
  const cells = [...p.querySelectorAll(".dlv-docs-tcell")];
  return {
    box: { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) },
    ground: ground ? ground.slice(0, 3) : null,
    aimed: face(cells.find((c) => c.hasAttribute("data-highlighted"))),
    upTo: face(cells.find((c) => c.hasAttribute("data-on") && !c.hasAttribute("data-highlighted"))),
    past: face(cells.find((c) => !c.hasAttribute("data-on"))),
    says: p.querySelector(".dlv-docs-tablesize")?.textContent ?? null,
  };
})()`;
