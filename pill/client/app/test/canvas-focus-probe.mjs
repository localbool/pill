// Iter 1.6 · Canvas first (itm_01MA85H3RK9W9FXC4SFQ5Q1SHJ, waves/active #30840), measured in a page: shared by
// `canvas-focus-parity.test.mjs` (which holds the numbers) and `canvas-focus-shots.mjs` (which writes them beside its
// pictures). The File Format Showcase on the demo hub: the workbook's head (Rev 2) with its proposal waiting, the
// proposal (Rev 3), an older revision (Rev 1), the document with its outline put away and shown, and the PDF.

import { MAIN, openFile } from "./minimal-chrome-probe.mjs";

export { MAIN, openFile };
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The spec's four devices: a desktop, an iPad on its side (1180×820) and upright, a phone; the last three a finger. */
export const DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false, mobile: false },
  { name: "ipad-land", width: 1180, height: 820, touch: true, mobile: false },
  { name: "ipad-port", width: 834, height: 1194, touch: true, mobile: false },
  { name: "phone", width: 390, height: 844, touch: true, mobile: true },
];

/** The kept sidebar fold, as the app keeps it (`shell/sidebarResize.ts`). */
export const COLLAPSED_KEY = "pill.sidebar.collapsed.v1";

/** A revision picked from Version history by its row's own label (`Rev 1`) or its tag (`Proposed`). */
export async function pickRevision(app, match) {
  await app.run(`(document.querySelector(${J(`${MAIN} .dlv-bar .dlv-rev-btn`)}).click(), true)`);
  await app.until(`!!document.querySelector('[role=menu][aria-label="Version history"] .dlv-rev-row')`, 8_000);
  const ok = await app.run(`(() => { const rows = [...document.querySelectorAll('[role=menu][aria-label="Version history"] .dlv-rev-row')]; const r = rows.find((x) => ${match === "Proposed" ? `/Proposed/.test(x.querySelector(".dlv-rev-tag")?.textContent ?? "")` : `(x.querySelector(".dlv-rev-seq")?.textContent ?? "").trim() === ${J(match)}`}); r?.click(); return !!r; })()`);
  if (!ok) throw new Error(`no ${match} in Version history`);
  await sleep(400);
  await app.run(`(document.activeElement?.blur?.(), true)`);
  await app.until(`!!document.querySelector(${J(`${MAIN} .dlv-grid td`)})`, 30_000);
  await sleep(900);
}

/** The workbook's proposal opened by the bar's one pill (the head in view): the One-Click Proposal flow. */
export async function openProposalByPill(app, w) {
  await openFile(app, w, "xlsx");
  await app.until(`!!document.querySelector(${J(`${MAIN} .dlv-bar .dlv-proposal-pill`)})`, 15_000);
  await app.run(`(document.querySelector(${J(`${MAIN} .dlv-bar .dlv-proposal-pill`)}).click(), true)`);
  await app.until(`!!document.querySelector(${J(`${MAIN} .dlv-banner.dlv-proposal`)}) && !!document.querySelector(${J(`${MAIN} .dlv-grid td`)})`, 30_000);
  await sleep(900);
}

/** The document's outline shown, by its strip's Outline tool. */
export async function showOutline(app) {
  await app.until(`!!document.querySelector(${J(`${MAIN} .dlv-office-outline-toggle`)})`, 10_000);
  await app.run(`(document.querySelector(${J(`${MAIN} .dlv-office-outline-toggle`)}).click(), true)`);
  await app.until(`getComputedStyle(document.querySelector(${J(`${MAIN} .dlv-office-outline`)})).display !== "none"`, 8_000);
  await sleep(500);
}

/** One read of what Iter 1.6 changed, around the surface in view. */
export const PROBE16 = `(() => {
  const s = document.querySelector(${J(MAIN)});
  if (!s) return null;
  const shown = (e) => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden" && getComputedStyle(e).display !== "none";
  const R = (e) => { if (!e) return null; const r = e.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right), w: Math.round(r.width), h: Math.round(r.height) }; };
  const app = document.querySelector(".app.r27");
  const left = s.querySelector('.dlv-bar [data-slot="left"]');
  const pill = s.querySelector(".dlv-bar .dlv-proposal-pill");
  const plate = pill?.querySelector(".dlv-pill-plate");
  const strip = s.querySelector(".dlv-banner.dlv-proposal");
  const head = s.querySelector(".dlv-head-btn");
  const wrap = s.querySelector(".dlv-grid-wrap");
  const grid = s.querySelector(".dlv-grid");
  const outline = s.querySelector(".dlv-office-outline");
  const doc = s.querySelector(".dlv-office-doc");
  const status = s.querySelector(".dlv-docs-status");
  const foot = s.querySelector(".dlv-sheet-foot");
  const tab = s.querySelector(".dlv-sheet-foot .dlv-tab[aria-selected=true]");
  const toggle = s.querySelector(".dlv-bar .dlv-sb-toggle");
  const face = (e) => { if (!e) return null; const c = getComputedStyle(e); const r = e.getBoundingClientRect(); return { h: Math.round(r.height - parseFloat(c.borderTopWidth) - parseFloat(c.borderBottomWidth)), target: Math.round(r.height) }; };
  return {
    placement: s.dataset.placement, narrow: s.getBoundingClientRect().width < 600, coarse: matchMedia("(pointer: coarse)").matches, vw: innerWidth,
    sidebar: { off: !!app?.classList.contains("sb-off"), phone: !!app?.classList.contains("phn"), kept: localStorage.getItem(${J(COLLAPSED_KEY)}) },
    toggle: toggle ? { shown: shown(toggle), pressed: toggle.getAttribute("aria-pressed"), inLeft: !!toggle.closest('[data-slot="left"]') } : null,
    pill: pill ? { shown: shown(pill), text: pill.innerText.replace(/\\s+/g, " ").trim(), inLeft: !!pill.closest('[data-slot="left"]'), target: Math.round(pill.getBoundingClientRect().height), plate: plate ? Math.round(plate.getBoundingClientRect().height) : null } : null,
    banners: [...s.querySelectorAll(".dlv-banner")].filter(shown).map((b) => ({ cls: b.className, h: Math.round(b.getBoundingClientRect().height), text: b.textContent.replace(/\\s+/g, " ").trim().slice(0, 120) })),
    strip: strip ? { h: Math.round(strip.getBoundingClientRect().height), buttons: [...strip.querySelectorAll("button")].filter(shown).map((b) => b.textContent.trim()) } : null,
    head: head && shown(head) ? { text: (head.getAttribute("aria-label") ?? head.textContent).trim(), inBar: !!head.closest(".dlv-bar"), inStrip: !!head.closest(".dlv-proposal") } : null,
    readonly: !!s.querySelector("[data-readonly-chrome='true']"),
    grid: wrap && grid ? { wrapW: wrap.clientWidth, wrapH: wrap.clientHeight, gridW: Math.round(grid.getBoundingClientRect().width), gridH: Math.round(grid.getBoundingClientRect().height), cols: grid.querySelectorAll("thead th[data-col]").length, rows: grid.querySelectorAll("tbody tr").length, voidRight: Math.max(0, Math.round(wrap.getBoundingClientRect().right - grid.getBoundingClientRect().right) - (wrap.offsetWidth - wrap.clientWidth)) } : null,
    outline: outline ? { shown: shown(outline), w: Math.round(outline.getBoundingClientRect().width), beside: shown(outline) && doc ? outline.getBoundingClientRect().right <= doc.getBoundingClientRect().left + 1 : null, toggle: shown(s.querySelector(".dlv-office-outline-toggle")), pressed: s.querySelector(".dlv-office-outline-toggle")?.getAttribute("aria-expanded") ?? null } : null,
    doc: doc ? { ...R(doc), centered: (() => { const p = doc.parentElement.getBoundingClientRect(); const r = doc.getBoundingClientRect(); return Math.abs((r.left - p.left) - (p.right - r.right)) <= 2; })(), clipped: doc.getBoundingClientRect().right > s.getBoundingClientRect().right + 1 } : null,
    menubar: shown(s.querySelector(".dlv-docs-menubar, .dlv-sheet-menubar")),
    menus: shown(s.querySelector(".dlv-docs-menus, .dlv-mb-compact")),
    status: status && shown(status) ? Math.round(status.getBoundingClientRect().height) : null,
    sheetFoot: foot && shown(foot) ? { h: Math.round(foot.getBoundingClientRect().height), tab: face(tab) } : null,
    // What stands under the canvas (the surface's own children after its body): no Steer foot any more (#38561), the
    // tray only while something waits, a phone's bottom tools; and where the canvas ends against them, or against the
    // surface's own end when nothing is under it.
    end: (() => {
      const body = s.querySelector(":scope > .dlv-body");
      const kids = [...s.children];
      // In the flow and drawn: a screen reader's line (.dlv-vh, 1px and clipped) or a box laid over the surface
      // (absolute, fixed) stands under nothing.
      const inFlow = (e) => { const cs = getComputedStyle(e); return cs.position !== "absolute" && cs.position !== "fixed" && e.getBoundingClientRect().height > 1; };
      const under = body ? kids.slice(kids.indexOf(body) + 1).filter(shown).filter(inFlow) : [];
      const c = getComputedStyle(s);
      const inner = s.getBoundingClientRect().bottom - parseFloat(c.paddingBottom) - parseFloat(c.borderBottomWidth);
      return { steerFoot: !!s.querySelector(".dlv-steer-foot"), foot: shown(s.querySelector(":scope > .dlv-foot")), tray: shown(s.querySelector(".dlv-tray-foot")), under: under.map((e) => e.className), bodyBottom: body ? Math.round(body.getBoundingClientRect().bottom) : null, endAt: Math.round(under.length ? under[0].getBoundingClientRect().top : inner) };
    })(),
    bodyH: Math.round(s.querySelector(".dlv-body")?.getBoundingClientRect().height ?? 0),
    overflowX: Math.max(0, Math.round(document.scrollingElement.scrollWidth - document.scrollingElement.clientWidth)),
  };
})()`;
