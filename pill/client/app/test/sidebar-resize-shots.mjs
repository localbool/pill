// Pictures of the sidebar's edge and a file panel's edge for the UI quality gate's Layer 2 (waves/active #30331):
// desktop (1440x900, a mouse), iPad portrait (834x1194) and landscape (1194x834) under a finger, and a phone (390x844,
// a finger), in Ink and Paper: the column widened, folded with its strip, and on the desktop a thread with a file beside
// it. Folded, the strip's pull-out tab (waves/active #38638) on Home, mid-pull (a finger's armed, a mouse's nudged), on a
// thread; an Expanded file has no strip at all (its own sidebar toggle brings the column back, the pane edge to edge,
// #42252). Each picture's edge and tab are measured against the column (notes.json). Not a test: it says what it could
// not reach and goes on, and exits 1 only when nothing at all was taken.
//
//   CHROME=… node test/sidebar-resize-shots.mjs <folder> [--dist <built app>]

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { seedDeliverables } from "./deliverables-seed.mjs";
import { openDeliverableBeside } from "./sidebar-resize-panel.mjs";
import { go } from "./uux-row-alignment.mjs";

const args = process.argv.slice(2);
const di = args.indexOf("--dist");
const dist = di >= 0 ? resolve(args.splice(di, 2)[1]) : "";
const root = resolve(args[0] ?? "sidebar-resize-shots");
const out = join(root, "png");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const VIEWS = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "ipad-portrait", width: 834, height: 1194, finger: true },
  { name: "ipad-landscape", width: 1194, height: 834, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
];
const SPLIT = `document.querySelector('.app.r27 > .sb-split')`;
const MEASURE = `(() => {
  const app = document.querySelector('.app.r27'), s = ${SPLIT}, p = document.querySelector('.app.r27 > .sb-pull'), c = document.querySelector('.app.r27 > .col'), m = document.querySelector('.app.r27 > :is(.main,.th)');
  const r = (e) => { if (!e) return null; const b = e.getBoundingClientRect(); return { l: Math.round(b.left * 10) / 10, r: Math.round(b.right * 10) / 10, w: Math.round(b.width * 10) / 10 }; };
  const g = p?.querySelector('.sb-grip'), gb = g?.getBoundingClientRect(), gs = g && getComputedStyle(g);
  const focused = !!p && document.activeElement === p;
  const tab = g ? { focused, l: Math.round(gb.left * 10) / 10, t: Math.round(gb.top * 10) / 10, w: Math.round(gb.width * 10) / 10, h: Math.round(gb.height * 10) / 10, bg: gs.backgroundColor, fg: gs.color, shadow: gs.boxShadow, border: gs.borderTopColor, ground: getComputedStyle(document.body).backgroundColor, opacity: gs.opacity, radius: gs.borderRadius, chevron: !!g.querySelector('svg path'), dx: p.style.getPropertyValue('--pull-dx') || null, armed: p.hasAttribute('data-armed') } : null;
  const t = document.querySelector('.dlv-sb-toggle');
  return { off: app.classList.contains('sb-off'), gap: getComputedStyle(app).getPropertyValue('--sb-gap').trim(), col: r(c), split: r(s), pull: r(p), tab, noSwipeBack: { pull: !!p?.closest('[data-no-swipe-back]'), split: !!s?.closest('[data-no-swipe-back]') }, dlvToggle: r(t), main: r(m), shield: document.querySelectorAll('.sb-shield[data-on]').length, edges: document.querySelectorAll('.sb-split, .sb-pull').length, dlp: r(document.querySelector('.dlp')) };
})()`;
const PULL = `document.querySelector('.app.r27 > .sb-pull')`;
/** A pointer pressed on the strip's middle and moved `dx` right and held there, or let go as a cancel. */
const PE = (type, kind, dx) => `(() => { const t = ${PULL}; if (!t) return false; const r = t.getBoundingClientRect(); const x = r.left + r.width / 2 + ${dx}, y = r.top + r.height / 2; t.dispatchEvent(new PointerEvent('${type}', { bubbles: true, cancelable: true, composed: true, button: 0, buttons: ${type === "pointercancel" ? 0 : 1}, pointerId: 31, pointerType: '${kind}', isPrimary: true, clientX: x, clientY: y })); return true; })()`;
const KEY = (key) => `(() => { const s = ${SPLIT}; if (!s) return false; s.focus(); s.dispatchEvent(new KeyboardEvent('keydown', { key: ${J(key)}, bubbles: true, cancelable: true })); s.blur(); return true; })()`;

const taken = [];
const missed = [];
const notes = [];
const RESET = `(localStorage.removeItem('pill.sidebar.width.v1'), localStorage.removeItem('pill.sidebar.collapsed.v1'), localStorage.removeItem('dl.panel'), true)`;

for (const view of VIEWS) {
  const app = await openApp({ width: view.width, height: view.height, hover: !view.finger, dist });
  let seeded = null;
  try {
    for (const mode of ["ink", "paper"]) {
      const tag = (name) => `${name}-${view.name}-${view.width}x${view.height}${view.finger ? "-coarse" : ""}-${mode === "ink" ? "dark" : "light"}`;
      const take = async (name) => {
        await app.run(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);
        await wait(250);
        const m = await app.run(MEASURE);
        const file = join(out, `${tag(name)}.png`);
        await app.shot(file);
        taken.push(file);
        notes.push({ shot: tag(name), ...m });
      };
      const shoot = async (name, f) => {
        try {
          await f();
          await take(name);
        } catch (e) {
          missed.push(`${tag(name)}: ${String(e?.message ?? e).slice(0, 200)}`);
        }
      };
      await go(app, view, mode);
      await app.run(RESET);
      await go(app, view, mode);
      if (view.width <= 600) {
        await shoot("home", async () => {});
        continue;
      }
      await shoot("open-default", async () => {});
      await shoot("open-widened", async () => {
        for (let i = 0; i < 5; i++) await app.run(KEY("ArrowRight"));
      });
      // Folded by the keyboard on the edge, the focus goes to the strip (SidebarResize.tsx `fold`): one picture of
      // that focus ring, then the strip as a finger or a mouse finds it, the focus let go.
      const BLUR = `(document.activeElement?.blur?.(), new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))`;
      await shoot("folded-focused", async () => {
        await app.run(KEY("Home"));
        await app.until(`!!document.querySelector('.app.r27 > .sb-pull')`, 5_000);
        await app.until(`document.activeElement === document.querySelector('.app.r27 > .sb-pull')`, 5_000).catch(() => {});
      });
      await shoot("folded", async () => {
        await app.until(`!!document.querySelector('.app.r27 > .sb-pull')`, 5_000);
        await app.run(BLUR);
      });
      const kind = view.finger ? "touch" : "mouse";
      await shoot("folded-pulling", async () => {
        await app.until(`!!${PULL}`, 5_000);
        await app.run(BLUR);
        await app.run(PE("pointerdown", kind, 0));
        for (const dx of [20, 45, 70]) await app.run(PE("pointermove", kind, dx));
      });
      // The held pull let go as a cancel: folded again, the tab back in its place.
      await app.run(PE("pointercancel", kind, 70)).catch(() => {});
      await shoot("folded-thread", async () => {
        seeded ??= seedDeliverables(app.hub);
        await app.run(`__pill.go({ project: ${J(seeded.project)}, screen: { kind: "thread", id: ${J(seeded.thread)} } })`);
        await app.until(`!!document.querySelector('.app.r27.sb-off > .th') && !!${PULL}`, 20_000);
        await wait(600);
        await app.run(BLUR);
      });
      await shoot("unfolded", async () => {
        await app.run(`(document.querySelector('.app.r27 > .sb-pull').click(), true)`);
        await app.until(`!!${SPLIT}`, 5_000);
      });
      await shoot("deliverable-expanded", async () => {
        seeded ??= seedDeliverables(app.hub);
        await app.run(`__pill.go({ project: ${J(seeded.project)}, screen: { kind: "deliverable", id: ${J(seeded.deliverable)} } })`);
        // Edge to edge (#42252): the file's own toggle brings the column back, so the strip is hidden and the pane
        // starts on the window's edge (no notch's room on a desktop or an iPad).
        const SHOWN = (sel) => `(() => { const e = document.querySelector(${J(sel)}); return !!e && getComputedStyle(e).display !== 'none'; })()`;
        await app.until(`${SHOWN(".dlv-sb-toggle")} && document.querySelector('.app.r27').classList.contains('sb-off')`, 30_000);
        await wait(900);
        const edge = await app.run(`({ toggle: ${SHOWN(".dlv-sb-toggle")}, pull: ${SHOWN(".app.r27 > .sb-pull")}, mainL: Math.round(document.querySelector('.app.r27 > .main.dlv-page').getBoundingClientRect().left * 10) / 10 })`);
        if (!edge.toggle || edge.pull || edge.mainL !== 0) throw new Error(`not edge to edge: ${J(edge)}`);
      });
      if (!view.finger) {
        await shoot("thread-file-beside", async () => {
          seeded ??= seedDeliverables(app.hub);
          await app.run(`__pill.go({ project: ${J(seeded.project)}, screen: { kind: "thread", id: ${J(seeded.thread)} } })`);
          await openDeliverableBeside(app, seeded.deliverable);
          await app.until(`!!document.querySelector('.dlp[data-mode=beside] > .dlp-grip')`, 20_000);
          await wait(800);
          await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: view.width - 2, y: view.height - 2 });
        });
      }
    }
  } finally {
    await app.close();
  }
}

writeFileSync(join(root, "notes.json"), JSON.stringify({ taken: taken.length, missed, notes }, null, 1));
console.log(`taken ${taken.length}, missed ${missed.length}`);
for (const m of missed) console.log(`  missed ${m}`);
process.exit(taken.length ? 0 : 1);
