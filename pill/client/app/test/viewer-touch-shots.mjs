// The file viewer's two faults of itm_01MB04DX8ZT7267ERAEFA6QGJF in the running app, High Contrast off: the chosen tab of
// a Word file's Tracked changes under a finger (its ends round, not an egg's), and the bar of an older revision, where a
// long name, `Review proposal`, `Edit Rev 2`, `Read-only` and Compare meet. Its scenes and its reads are
// viewer-touch-browser.test.mjs's too. Not a test of the suite.
//
//   CHROME=… node test/viewer-touch-shots.mjs <folder> [<an older build's dist>]     the pictures, `-before` with the older build
//   CHROME=… node test/viewer-touch-shots.mjs --read [<a dist>]                      what the bar holds, width by width

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { registerKept, seedDeliverables } from "./deliverables-seed.mjs";
import { DOCX, legalRedline } from "./docs-redline-fixture.mjs";
import { MODES, VIEWS, at, wait } from "./high-contrast-forced-colors-shots.mjs";

const J = JSON.stringify;
export { MODES, VIEWS };
export const MAIN = "section.dlv:not([data-placement=inline])";
export const LONG_NAME = "Regional launch budget and headcount plan, fourth quarter 2026.xlsx";
const seen = (selector) => `[...document.querySelectorAll(${J(selector)})].find((e) => e.getClientRects().length)`;
const HOME = { hash: "", ready: `!!document.querySelector('.col, .main') && __pill.the().status.caughtUp` };

/** The app with the long-named workbook (Rev 1, Rev 2, a proposal) and a contract in redline, in one thread. */
export async function openViewer({ width, height, finger, dist = "", signal = null }) {
  const app = await openApp({ width, height, hover: !finger, dist, signal });
  try {
    const w = seedDeliverables(app.hub, { name: LONG_NAME, plain: true });
    const plain = seedDeliverables(app.hub, { name: `Second ${LONG_NAME}`, plain: true, proposal: false, in: w.thread, askTitle: "Sign off the second plan" });
    app.viewer = { ...w, plain: plain.deliverable, redline: registerKept(app.hub, { project: w.project, thread: w.thread, name: "Services Agreement.docx", mime: DOCX, bytes: Buffer.from(legalRedline()) }) };
    return app;
  } catch (e) {
    await app.close();
    throw e;
  }
}

const click = async (app, expr) => {
  await app.until(`!!(${expr})`, 20_000);
  await app.run(`(${expr}).click(), true`);
  await wait(350);
};
const go = (app, screen) => app.run(`(__pill.go(${J({ project: app.viewer.project, screen })}), true)`);
const drawn = (app) => app.until(`!!document.querySelector(${J(`${MAIN} .dlv-grid td`)})`, 45_000);

/** The page loaded at `v`, in `mode`, forced colors or none. */
export const load = (app, v, mode, forced = false) => at(app, { ...v, mode, forced, ...HOME });
/** The workbook open whole, among its project's files, so the bar has `‹` and `›`; `which`: the one with a proposal, or `plain`. */
export async function openBook(app, which = "deliverable") {
  await go(app, { kind: "deliverable", id: app.viewer[which] });
  await drawn(app);
  await wait(700);
}
/** A revision of it, by Version history's row. */
export async function pick(app, seq) {
  await click(app, seen(`${MAIN} .dlv-bar .dlv-rev-btn`));
  await click(app, `[...document.querySelectorAll('[role=menu][aria-label="Version history"] .dlv-rev-row')].find((x) => (x.querySelector('.dlv-rev-seq')?.textContent ?? '').trim() === 'Rev ${seq}')`);
  await app.until(`new RegExp('Rev ${seq}|rev ${seq}').test(document.querySelector(${J(`${MAIN} .dlv-bar .dlv-rev`)})?.textContent ?? '')`, 15_000);
  await drawn(app);
  await app.run(`(document.activeElement?.blur?.(), true)`);
  await wait(700);
}
/** The contract, with Tracked changes open. */
export async function openRedline(app) {
  await go(app, { kind: "deliverable", id: app.viewer.redline });
  await app.until(`!!document.querySelector(${J(`${MAIN} .dlv-office-doc .dlv-para`)})`, 45_000);
  await wait(700);
  if (!(await app.run(`!!(${seen(`${MAIN} .dlv-redline`)})`))) await click(app, seen(`${MAIN} .dlv-rl-open`));
  await app.until(`!!(${seen(`${MAIN} .dlv-redline .seg.dlv-seg`)})`, 20_000);
  await wait(900);
}

/**
 * In the page: the bar as it is drawn. Each thing in it, in order, by what is seen of it (a finger's button by its face,
 * without its clear edge; words by their own line), `over`: those that run over one another or out of the bar, `least`:
 * the least room between two, and `name`: the width the file's name is given.
 */
export const BAR = `(() => {
  const s = document.querySelector(${J(MAIN)}), bar = s.querySelector(":scope > .dlv-bar"), px = parseFloat, B = bar.getBoundingClientRect();
  const hid = (e) => { const c = getComputedStyle(e); return !e.getClientRects().length || c.visibility === "hidden" || c.clipPath === "inset(50%)"; };
  const all = [...bar.querySelectorAll(":scope > .dlv-bar-slot > *")].flatMap((e) => (e.matches(".dlv-lead, .dlv-sibs, .dlv-tools") ? [...e.querySelectorAll("button, .dlv-sibs-n")] : [e])).filter((e) => !hid(e) && e.getBoundingClientRect().width > 1 && (e.textContent.trim() || e.querySelector("svg")));
  const items = all.map((e) => {
    const face = e.querySelector(".dlv-pill-plate, .dlv-sig-face") ?? e, b = face.getBoundingClientRect(), c = getComputedStyle(face);
    return { is: [...e.classList].find((n) => /^dlv-(?!btn|icon)/.test(n)) ?? e.className, words: (e.getAttribute("aria-label") ?? e.textContent).trim().slice(0, 40), left: b.left + px(c.borderLeftWidth), right: b.right - px(c.borderRightWidth), top: b.top, bottom: b.bottom };
  });
  const over = [];
  let least = 1e9;
  for (const [i, a] of items.entries()) {
    if (a.left < B.left - 0.5 || a.right > B.right + 0.5) over.push(a.is + " out of the bar");
    for (const b of items.slice(i + 1)) {
      if (Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) < 2) continue;
      const gap = Math.max(b.left - a.right, a.left - b.right);
      least = Math.min(least, gap);
      if (gap < -0.5) over.push(a.is + " over " + b.is + " by " + Math.round(-gap));
    }
  }
  const t = items.find((i) => i.is === "dlv-title");
  return { surface: Math.round(s.getBoundingClientRect().width), placement: s.dataset.placement, steps: !!bar.dataset.steps, over, least: Math.round(least * 10) / 10, name: t ? Math.round(t.right - t.left) : 0, items: items.map((i) => i.is.replace("dlv-", "") + " " + Math.round(i.left - B.left) + "-" + Math.round(i.right - B.left)), said: (bar.querySelector(".dlv-save")?.textContent ?? "").trim() };
})()`;
/** The surface held at a width of its own, whatever the window's is (a Side Panel dragged, a window split), or let go. */
export const hold = async (app, width) => {
  await app.run(`(() => { const s = document.querySelector(${J(MAIN)}); s.style.width = ${J(width ? `${width}px` : "")}; return true; })()`);
  await app.run(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => r(true), 120))))`);
};

/** In the page: each chosen tab of Tracked changes: its face's height, and each corner of the face, across and down. */
export const THUMBS = `[...document.querySelectorAll(${J(`${MAIN} .dlv-redline .seg.dlv-seg > [role=radio][aria-checked=true]`)})].filter((e) => e.getClientRects().length).map((e) => {
  const s = getComputedStyle(e), px = parseFloat, b = e.getBoundingClientRect();
  // Corners too large for the box are all scaled down as one, as Chrome draws them.
  const said = [["Top", "Left"], ["Top", "Right"], ["Bottom", "Right"], ["Bottom", "Left"]].map(([y, x]) => { const [across, down = across] = s["border" + y + x + "Radius"].split(" ").map(px); return [across, down, x, y]; });
  const fit = Math.min(1, b.width / (said[0][0] + said[1][0]), b.width / (said[2][0] + said[3][0]), b.height / (said[0][1] + said[3][1]), b.height / (said[1][1] + said[2][1]));
  return { words: e.textContent.trim(), target: b.height, tall: b.height - px(s.borderTopWidth) - px(s.borderBottomWidth), corners: said.map(([across, down, x, y]) => [across * fit - px(s["border" + x + "Width"]), down * fit - px(s["border" + y + "Width"])]) };
})`;

/** In the page: the bar's words at their longest: two figures in the revision, the way back and the count. */
const LONGEST = `(() => { const bar = document.querySelector(${J(`${MAIN} > .dlv-bar`)}); for (const [sel, words] of [[".dlv-rev-word", "Rev 11 of 14"], [".dlv-head-word", "Edit Rev 14"], [".dlv-sibs-n", "10 of 12"]]) { const e = bar.querySelector(sel); if (e) e.textContent = words; } return true; })()`;
/** In the page: the word a save the hub refused leaves in the bar, beside a revision of two figures. */
const FAILED = `(() => { const e = document.querySelector(${J(`${MAIN} > .dlv-bar .dlv-save`)}); e.classList.add("is-error"); e.textContent = "Save failed"; const rev = document.querySelector(${J(`${MAIN} > .dlv-bar .dlv-rev-word`)}); if (rev) rev.textContent = "Rev 14"; return true; })()`;
/** Every state of the bar this is about, on the page as it is loaded. */
export const STATES = [
  { name: "older", open: async (app) => (await openBook(app), await pick(app, 1)) },
  { name: "older-longest", open: async (app) => (await openBook(app), await pick(app, 1), await app.run(LONGEST)) },
  { name: "older-plain", open: async (app) => (await openBook(app, "plain"), await pick(app, 1)) },
  { name: "head", open: (app) => openBook(app) },
  { name: "head-failed", open: async (app) => (await openBook(app), await app.run(FAILED)) },
];

async function read(dist) {
  for (const v of [VIEWS[1], { ...VIEWS[1], view: "tablet-side", width: 1194, height: 834 }, VIEWS[0], VIEWS[2]]) {
    const app = await openViewer({ ...v, dist });
    try {
      for (const st of STATES) {
        await load(app, v, "ink");
        await st.open(app);
        console.log(`${v.view} ${st.name} as it stands: ${J(await app.run(BAR))}`);
        if (v.view === "phone") continue;
        const max = await app.run(`Math.floor(document.querySelector(${J(MAIN)}).getBoundingClientRect().width)`);
        for (let w = max; w >= 420; w -= 10) {
          await hold(app, w);
          const b = await app.run(BAR);
          console.log(`${v.view} ${st.name} ${b.surface}: least ${b.least} name ${b.name}${b.over.length ? ` OVER ${b.over.join("; ")}` : ""} | ${b.items.join(", ")}`);
        }
        await hold(app, 0);
      }
      await load(app, v, "ink");
      await openRedline(app);
      console.log(`${v.view} tabs: ${J(await app.run(THUMBS))}`);
    } finally {
      await app.close();
    }
  }
}

async function shoot(out, older) {
  mkdirSync(out, { recursive: true });
  const taken = [];
  for (const [mark, dist] of [["", ""], ...(older ? [["-before", resolve(older)]] : [])])
    for (const v of [...VIEWS, { view: "narrow", width: 834, height: 900, finger: false }]) {
      const app = await openViewer({ ...v, dist });
      try {
        for (const mode of MODES)
          for (const forced of [false, true])
            for (const [scene, open, what] of [["tabs", openRedline, THUMBS], ["older", STATES[0].open, BAR], ["older-plain", STATES[2].open, BAR]]) {
              if (forced && (mode === "paper" || scene === "older-plain")) continue;
              const name = `${scene}-${v.view}-${forced ? "hc-" : ""}${mode === "ink" ? "dark" : "light"}${mark}`;
              await load(app, v, mode, forced);
              await open(app);
              await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: v.width / 2, y: v.height - 120, button: "none", buttons: 0 });
              await app.until(`!document.querySelector(".u-toasts .u-toast-item")`, 12_000).catch(() => {});
              await wait(500);
              writeFileSync(join(out, `${name}.png`), Buffer.from((await app.send("Page.captureScreenshot", { format: "png" })).data, "base64"));
              taken.push({ name, read: await app.run(what) });
              console.log(`shot ${name}`);
            }
      } finally {
        await app.close();
      }
    }
  writeFileSync(join(out, "manifest.json"), J(taken, null, 1));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [first, dist] = process.argv.slice(2);
  if (!first) throw new Error("say a folder, or --read");
  await (first === "--read" ? read(dist ? resolve(dist) : "") : shoot(resolve(first), dist));
}
