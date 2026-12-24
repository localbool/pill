// An ask's answer bar on its pane's foot, for the UI gate's visual pass (#32639): Desktop (1440x900, a mouse), Tablet
// (834x1194, a finger) and Phone (390x844, a finger), in Ink and Paper, each with the tall multi-part ask ("Tighten how
// changes are reviewed") at the top and at the end of its scroll, and a short one ("Is a nightly rebuild enough?").
// Not a test (layout-lint.mjs and layout-lint-uux.test.mjs are):
//
//   CHROME=… node test/multi-ask-akb-shots.mjs <folder> [--dist <built app>]
//
// Writes <folder>/png/*.png and <folder>/notes.json: for each shot, where the bar stands (its gap to the window's foot
// and to its pane's, its foot corners, sticky or not) and every uux-edge-clearance finding the lint's own measure says
// there (any said of the docked bar itself, on the desktop and the tablet, is in `missed`).

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PHONE_MAX, openApp } from "./browser.mjs";
import { UUX_EXPR } from "./layout-lint.mjs";

const args = process.argv.slice(2);
const distAt = args.indexOf("--dist");
const dist = distAt >= 0 ? resolve(args[distAt + 1]) : "";
const root = resolve(args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--dist") ?? "multi-ask-akb-shots");
const out = join(root, "png");
mkdirSync(out, { recursive: true });

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const J = JSON.stringify;
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const VIEWS = [
  ["desktop", 1440, 900, false],
  ["tablet", 834, 1194, true],
  ["phone", 390, 844, true],
];
const ASKS = [
  ["multi", "Tighten how changes are reviewed"],
  ["short", "Is a nightly rebuild enough?"],
];
// The bar's nearest scroller up and down (as the lint's scrollerOf), marked so the shot can step it.
const SCROLLER = `(() => { const b = document.querySelector('.main.akv .akb'); if (!b) return null; for (let e = b.parentElement; e && e !== document.documentElement; e = e.parentElement) { const s = getComputedStyle(e); if (/(auto|scroll)/.test(s.overflowY) && e.scrollHeight > e.clientHeight + 1) { e.setAttribute('data-shot-scroll', ''); return true; } if (s.position === 'fixed') return false; } const d = document.scrollingElement; if (d && d.scrollHeight > d.clientHeight + 1) { d.setAttribute('data-shot-scroll', ''); return true; } return false; })()`;
const SCROLL_TO = (end) => `(() => { const e = document.querySelector('[data-shot-scroll]'); if (!e) return false; e.scrollTop = ${end ? "e.scrollHeight" : "0"}; return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))); })()`;
const MEASURE = `(() => {
  const b = document.querySelector('.main.akv .akb');
  if (!b) return null;
  const r = b.getBoundingClientRect();
  const pane = b.closest('.main.akv').getBoundingClientRect();
  const s = getComputedStyle(b);
  const sc = document.querySelector('[data-shot-scroll]');
  return {
    pointer: ['(any-hover: hover)', '(any-hover: none)', '(pointer: fine)', '(pointer: coarse)'].filter((q) => matchMedia(q).matches).join(' '),
    scrolls: !!sc,
    atEnd: !sc || sc.scrollTop >= sc.scrollHeight - sc.clientHeight - 0.5,
    position: s.position,
    footCorners: [s.borderBottomLeftRadius, s.borderBottomRightRadius],
    box: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
    toWindowFoot: Math.round((innerHeight - r.bottom) * 10) / 10,
    toPaneFoot: Math.round((pane.bottom - r.bottom) * 10) / 10,
    sides: [Math.round(r.left * 10) / 10, Math.round((innerWidth - r.right) * 10) / 10],
  };
})()`;

const taken = [];
const missed = [];
const notes = [];

for (const [view, width, height, finger] of VIEWS) {
  const app = await openApp({ width, height, hover: !finger, dist });
  try {
    if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const media = finger ? ["none", "coarse"] : ["hover", "fine"];
    await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: media[0] }, { name: "pointer", value: media[1] }, { name: "any-hover", value: media[0] }, { name: "any-pointer", value: media[1] }] });
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: width <= PHONE_MAX });
    const asks = rows(app.hub, "ask");
    for (const mode of ["ink", "paper"]) {
      for (const [name, title] of ASKS) {
        const ask = asks.find((a) => a.title === title)?.id;
        if (!ask) {
          missed.push(`${view} ${mode} ${name}: no ask titled ${J(title)}`);
          continue;
        }
        try {
          await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}#/inbox/${ask}` });
          await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
          await app.until(`!!document.querySelector(${J(`.main.akv[data-ask="${ask}"] .akb`)})`, 20_000);
          await app.run(`document.fonts.ready.then(() => true)`);
          await wait(500);
          const scrolls = await app.run(SCROLLER);
          for (const end of scrolls ? [false, true] : [false]) {
            const tag = `multi-ask-akb-${name}${scrolls ? (end ? "-end" : "-top") : ""}-${view}-${width}x${height}${finger ? "-coarse" : ""}-${mode === "ink" ? "dark" : "light"}`;
            await app.run(SCROLL_TO(end));
            await wait(250);
            const file = join(out, `${tag}.png`);
            await app.shot(file);
            taken.push(file);
            const m = await app.run(MEASURE);
            const edge = (await app.run(UUX_EXPR)).filter((f) => f.rule === "uux-edge-clearance");
            notes.push({ shot: tag, ...m, edge });
            // The docked bar's own edges are this script's to hold, on the desktop and the tablet (#24147); the rest of
            // the view is the lint's (and its debt's). The phone's bar is not docked: it ends the ask in its flow and
            // runs edge to edge as the page's own bar does (asks-focus.css `.phn .akb`), and the lint walks no ask at
            // 390, so what is said of it there is kept in the notes alone.
            if (width > PHONE_MAX) for (const f of edge) if (f.key.startsWith("div.akb@")) missed.push(`${tag}: ${f.key}: ${f.detail}`);
            // Docked on the desktop and tablet: at the end of a scroll (or with none) the bar's foot is the pane's.
            if (width > PHONE_MAX && m.position === "sticky" && m.atEnd && Math.abs(m.toPaneFoot) > 1 && m.toPaneFoot < 7.5) missed.push(`${tag}: the bar stands ${m.toPaneFoot}px up off its pane's foot`);
          }
        } catch (e) {
          missed.push(`${view} ${mode} ${name}: ${String(e.message ?? e).slice(0, 300)}`);
        }
      }
    }
  } catch (e) {
    missed.push(`${view}: ${String(e.stack ?? e).slice(0, 400)}`);
  } finally {
    await app.close();
  }
}

writeFileSync(join(root, "notes.json"), J({ taken: taken.length, missed, notes }, null, 2));
console.log(`shots: ${taken.length} taken, ${missed.length} missed`);
for (const m of missed) console.log(`missed: ${m}`);
process.exit(taken.length && !missed.length ? 0 : 1);
