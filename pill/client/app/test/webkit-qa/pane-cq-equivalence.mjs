// The thread pane and the sidebar's head beside a sidebar no longer query containers (waves/active #30331, option A):
// what their queries drew must be drawn the same from their tokens. Two builds of the app served side by side from one
// folder (their hashed assets together, `index.base.html` and `index.new.html` swapped in as `index.html` before each
// load), the same demo world (rich + realistic seeds, a long thread, a file beside its thread), and for every screen
// and pane width both builds' every element in the frame compared: its box and the styles a query could change.
// Any difference is a failure (exit 1), listed with the element and the values.
//
//   PLAYWRIGHT_DIR=... node test/webkit-qa/pane-cq-equivalence.mjs --serve <folder> --out <file.json>
//     [--engine chromium|webkit] [--max 40] [--widths 440,500,520,560,600,640,700,900]
//
// `--serve` holds both builds: a dist with index.base.html and index.new.html beside its index.html (perf-boat.sh's
// PERF_PREP builds it, see the job in waves/active #30331).

import { copyFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { startRichDemo } from "./pane-cq-census.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const SERVE = resolve(arg("serve", "dist"));
const OUT = resolve(arg("out", "/tmp/pane-cq-equivalence.json"));
const ENGINE = arg("engine", "chromium");
const MAX = Number(arg("max", "40"));
// `--only <text>`: the screens whose name holds it; `--repeat <n>`: each screen read n times (a lone difference: the
// change, or a moment of the page?).
const ONLY = arg("only", "");
const REPEAT = Number(arg("repeat", "1"));
const WIDTHS = arg("widths", "440,500,520,560,600,640,700,900").split(",").map(Number);
const HUB = resolve(import.meta.dirname, "../../../../target/release/pill-hub");
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub], { maxBuffer: 64 << 20 }).toString()).result.map((r) => r.row);

const VIEWS = [
  { id: "desktop", width: 1440, height: 900, coarse: false, dsf: 1 },
  { id: "ipad-land", width: 1376, height: 1032, coarse: true, dsf: 1 },
  { id: "ipad-port", width: 834, height: 1194, coarse: true, dsf: 1 },
  { id: "phone", width: 390, height: 844, coarse: true, dsf: 1 },
  // More phones (itm_01MADGC702TKDTENNP4TVFYRE7): on its side (still `.phn`, a finger on a screen whose short side is a
  // phone's, its pane past the 460/520/640 steps), shortened by the keys (the composer's words against `--th-h`), the
  // largest and the smallest.
  { id: "phone-land", width: 844, height: 390, coarse: true, dsf: 1, phone: true },
  { id: "phone-kb", width: 390, height: 500, coarse: true, dsf: 1, phone: true },
  { id: "phone-max", width: 430, height: 932, coarse: true, dsf: 1, phone: true },
  { id: "phone-se", width: 375, height: 667, coarse: true, dsf: 1, phone: true },
].filter((v) => arg("views", "desktop,ipad-land,ipad-port,phone").split(",").includes(v.id));
// The views where the change is, read by the selfcheck: every thread screen's pane a size container at the base and
// none at HEAD (and on a phone the frame an inline-size container at the base and none at HEAD).
const SELF = arg("self-views", "desktop,ipad-land,ipad-port").split(",");

const PROPS = ["display", "visibility", "position", "margin-left", "margin-right", "padding-left", "padding-right", "padding-top", "padding-bottom", "width", "height", "max-height", "grid-template-columns", "flex-direction", "font-size", "opacity", "gap"];

/** Every element in the frame: its box, its styles, a mark's ::before content and an Inbox row's ::before and ::after,
 *  by its place in the tree. */
const SNAP = `(() => {
  const app = document.querySelector('.app.r27');
  if (!app) return null;
  const props = ${J(PROPS)};
  const r2 = (x) => Math.round(x * 2) / 2;
  const out = [];
  const walk = (el, path) => {
    const r = el.getBoundingClientRect();
    // An avatar is one box: what is drawn in it (its capsule, a pal's picture once decoded, board/RoleBotAvatar.tsx, or
    // a live pal's canvas, board/pillPal/Stage.tsx) comes whenever its render does on each page. Its place and size are
    // compared; what it holds is not.
    if (el.matches('.ab-av, .pps')) {
      out.push([path, 'avatar', [r2(r.left), r2(r.top), r2(r.width), r2(r.height)].join(','), '']);
      return;
    }
    const s = getComputedStyle(el);
    const b = el.classList.contains('wmk') ? getComputedStyle(el, '::before').content : '';
    // Its own words (its text nodes, not its children's): a label whose words differ (a clock's \"4m\" and \"5m\") is the
    // page's content, not the change's layout.
    const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.nodeValue).join('').trim();
    // An Inbox row's ::before and ::after (the hairline between two ask rows under 900px, put away from 900px): their
    // twins beside a sidebar are pseudo-element rules, which the element's own styles never show.
    const pe = el.matches('ul.akrl>li') ? ['::before', '::after'].map((w) => { const q = getComputedStyle(el, w); return w + ':' + [q.display, q.content, q.position, q.top, q.left, q.right, q.borderTopWidth, q.borderTopStyle, q.borderTopColor].join('/'); }).join('|') : '';
    out.push([path, el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\\s+/).slice(0, 4).join('.') : ''), [r2(r.left), r2(r.top), r2(r.width), r2(r.height)].join(','), props.map((p) => p === 'max-height' && el.matches('.th .comp .rte') ? String(Math.round(parseFloat(s.getPropertyValue(p)) * 2) / 2) : s.getPropertyValue(p)).join('|') + (b ? '|before:' + b : '') + (pe ? '|' + pe : ''), own]);
    let i = 0;
    for (const k of el.children) walk(k, path + '/' + i++);
  };
  walk(app, '0');
  return out;
})()`;

const SETTLE = `new Promise((d) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(d, 50))))`;

async function main() {
  const req = createRequire(join(resolve(process.env.PLAYWRIGHT_DIR || "/tmp/pw-webkit"), "package.json"));
  const pw = req("playwright");
  const demo = await startRichDemo({ dist: SERVE });
  const live = rows(demo.hub, "thread").filter((t) => !t.archived_at);
  const threads = live.slice(0, MAX);
  const project = live.find((t) => t.project)?.project ?? null;
  const browser = await pw[ENGINE].launch();
  // `selfcheck`: the two builds really differ where the change is (the thread pane a size container at the base, none at
  // HEAD beside a sidebar), so a comparison of a build with itself can never pass for one of base and HEAD.
  const report = { engine: ENGINE, compared: 0, states: 0, moving: 0, unsteady: [], diffs: [], selfcheck: [] };
  const open = async (view, which, go, beside, split) => {
    copyFileSync(join(SERVE, `index.${which}.html`), join(SERVE, "index.html"));
    const ctx = await browser.newContext({ viewport: { width: view.width, height: view.height }, deviceScaleFactor: view.dsf, hasTouch: view.coarse, isMobile: view.coarse, colorScheme: "dark", reducedMotion: "reduce" });
    await ctx.addInitScript("globalThis.__PILL_TEST__ = true;");
    const page = await ctx.newPage();
    const run = (e) => page.evaluate(e);
    const until = async (expr, ms = 20_000) => {
      const end = Date.now() + ms;
      for (;;) {
        const v = await page.evaluate(expr).catch(() => null);
        if (v) return v;
        if (Date.now() > end) throw new Error(`not in time: ${expr.slice(0, 120)}`);
        await sleep(80);
      }
    };
    await page.goto(`http://127.0.0.1:${demo.port}/?mode=ink`);
    await until(`typeof __pill !== 'undefined' && !!document.querySelector('.app.r27')`, 60_000);
    await run(`(${go}, true)`);
    await until(`!!document.querySelector('.app.r27 > .th, .app.r27 > .main')`, 15_000);
    if (split) {
      // Two threads side by side (Wave N12, shell/SplitWorkspace.tsx): the second opened beside the first.
      // Once the first pane's head is drawn (the split binds its primary then), asked again until it opens.
      await until(`!!globalThis.__pill?.split && !!document.querySelector('.app.r27 > .th.pane .thh')`, 20_000);
      const two = `document.querySelectorAll('.app.r27.sp-on > .th.pane').length === 2`;
      const end = Date.now() + 30_000;
      while (!(await run(two).catch(() => false))) {
        if (Date.now() > end) throw new Error(`${which}: the split never opened (${J(split)})`);
        await run(`(__pill.split.open(${J(split)}), true)`).catch(() => null);
        await sleep(1000);
      }
    }
    if (beside) {
      const { openDeliverableBeside } = await import("../sidebar-resize-panel.mjs");
      await openDeliverableBeside({ run, until }, demo.file.deliverable);
      await until(`!!document.querySelector('.dlp[data-mode=beside]')`, 20_000);
    }
    await sleep(1200);
    return { ctx, page, run };
  };
  try {
    for (const view of VIEWS) {
      const phone = view.phone ?? view.width <= 600;
      const states = [
        ["home", `__pill.go({ project: null, screen: { kind: "none" } })`],
        ["needs", `__pill.go({ project: null, screen: { kind: "needs" } })`],
        // Inbox with every group open, with a notice read, and one project's (itm_01MABD430GWDPC81YJH8SYYW1D).
        ["needs:open", `(__pill.go({ project: null, screen: { kind: "needs" } }), setTimeout(() => document.querySelectorAll('.app.r27 > .main.akn .fw[aria-expanded=false]').forEach((b) => b.click()), 400))`],
        ["needs:notice", `(__pill.go({ project: null, screen: { kind: "needs" } }), setTimeout(() => document.querySelector('.app.r27 > .main.akn .akno-face')?.click(), 400))`],
        ...(project ? [["needs:project", `__pill.go({ project: ${J(project)}, screen: { kind: "needs" } })`]] : []),
        ...threads.map((t) => [`thread:${t.title}`, `__pill.go({ project: ${J(t.project ?? null)}, screen: { kind: "thread", id: ${J(t.id)} } })`]),
        ...(demo.file && view.id === "desktop" ? [["file-beside", `__pill.go({ project: ${J(demo.file.project)}, screen: { kind: "thread", id: ${J(demo.file.thread)} } })`, true]] : []),
        // A split opens from 960 wide (shell/splitPane.ts SPLIT_MIN_VW): the desktop and the iPad on its side.
        ...(view.width >= 960 && threads.length >= 2 ? [["split", `__pill.go({ project: ${J(threads[0].project ?? null)}, screen: { kind: "thread", id: ${J(threads[0].id)} } })`, false, threads[1].id]] : []),
      ];
      // A phone has no column to widen: its one width; elsewhere the column set so the main pane is each width asked.
      const cols = phone ? [null] : WIDTHS.map((w) => Math.max(180, view.width - 52 - (view.width < 1200 ? 20 : 0) - w));
      for (const [name, go, beside, split] of states.filter(([n]) => n.includes(ONLY)).flatMap((x) => Array(REPEAT).fill(x))) {
        const pages = {};
        try {
          // Two pages of the base build, opened and read before and after the new one: what differs between them (a
          // clock's minutes, a live run's growth, a count) is the page's own motion, not the change, and is left out.
          // Bracketing matters: read after the new page, a label that ticked while it was read differs in both.
          for (const which of ["base", "new", "again"]) pages[which] = await open(view, which === "again" ? "base" : which, go, beside, split);
          if (SELF.includes(view.id) && (name.startsWith("thread:") || name === "file-beside" || name === "split")) {
            const TYPE = `[...document.querySelectorAll('.app.r27 > .th')].map((th) => getComputedStyle(th).containerType).concat([...document.querySelectorAll('.app.r27.phn')].map((f) => 'frame:' + getComputedStyle(f).containerType)).join(' ')`;
            report.selfcheck.push({ where: `${view.id} ${name}`, base: await pages.base.run(TYPE), new: await pages.new.run(TYPE) });
          }
          for (const col of cols) {
            const snaps = {};
            for (const which of ["base", "new", "again"]) {
              const p = pages[which];
              if (col !== null) await p.run(`(document.querySelector('.app.r27').style.setProperty('--col-w', '${col}px'), true)`);
              await p.run(SETTLE);
              snaps[which] = await p.run(SNAP);
            }
            report.states++;
            const a = snaps.base ?? [], a2 = snaps.again ?? [], b = snaps.new ?? [];
            const where = `${view.id} ${name} col=${col}`;
            if (a.length !== b.length) {
              // The base's own two pages differ in count too: a live screen, not comparable element by element.
              if (a.length !== a2.length) report.unsteady.push(where);
              else {
                // Which elements one build has and the other not, by place and name.
                const key = (x) => x[0] + " " + x[1];
                const ka = new Set(a.map(key)), kb = new Set(b.map(key));
                const only = (xs, other) => xs.map(key).filter((k) => !other.has(k)).slice(0, 6);
                report.diffs.push({ where, kind: "count", base: a.length, new: b.length, onlyBase: only(a, kb), onlyNew: only(b, ka) });
              }
              continue;
            }
            let n = 0;
            const steady = a.length === a2.length;
            // Words that differ (a clock's "45s" and "1m", each page ticking on its own timer) move what is laid out
            // around them: their row (their parent's subtree) and up to two of its ancestors, whose grid tracks follow
            // the words. Those are the page's content too.
            const up = (path, k) => path.split("/").slice(0, -k).join("/");
            const worded = [];
            for (let i = 0; i < a.length; i++) if (a[i][4] !== b[i][4]) worded.push(a[i][0]);
            const byWords = (path) => worded.some((w) => path === up(w, 1) || path === up(w, 2) || path === up(w, 3) || path.startsWith(up(w, 1) + "/"));
            for (let i = 0; i < a.length; i++) {
              report.compared++;
              if (a[i][2] === b[i][2] && a[i][3] === b[i][3]) continue;
              if (!steady || a2[i][2] !== a[i][2] || a2[i][3] !== a[i][3] || a[i][4] !== b[i][4] || byWords(a[i][0])) {
                report.moving++;
                continue;
              }
              if (n++ < 8) report.diffs.push({ where, el: a[i][0] + " " + a[i][1], base: { box: a[i][2], style: a[i][3] }, new: { box: b[i][2], style: b[i][3] } });
            }
            if (n > 8) report.diffs.push({ where, more: n - 8 });
          }
        } catch (e) {
          report.diffs.push({ where: `${view.id} ${name}`, error: String(e?.message ?? e).slice(0, 300) });
        } finally {
          for (const p of Object.values(pages)) await p.ctx.close().catch(() => {});
        }
        process.stdout.write(".");
      }
      console.log(`\n${view.id}: ${report.states} states, ${report.compared} elements compared, ${report.diffs.length} differences so far`);
      writeFileSync(OUT, J(report, null, 1));
    }
  } finally {
    await browser.close();
    demo.demo.kill("SIGTERM");
  }
  writeFileSync(OUT, J(report, null, 1));
  const real = report.diffs.filter((d) => !d.error);
  // The builds differ where they must: a thread pane a size container at the base and none at HEAD, read at least once.
  const pane = (v) => v.split(" ").filter((t) => !t.startsWith("frame:"));
  const frame = (v) => v.split(" ").filter((t) => t.startsWith("frame:"));
  const told = report.selfcheck.filter((c) => c.base && c.new && pane(c.base).length && pane(c.base).every((t) => t === "size") && pane(c.new).every((t) => t === "normal") && frame(c.base).every((t) => t === "frame:inline-size") && frame(c.new).every((t) => t === "frame:normal"));
  const splitTold = told.filter((c) => c.where.endsWith(" split") && pane(c.new).length === 2);
  console.log(`SELFCHECK ${ENGINE}: ${told.length} of ${report.selfcheck.length} thread screens read size at the base and normal at HEAD (${splitTold.length} of them split, both panes)`);
  const selfOk = told.length > 0 && told.length === report.selfcheck.length;
  console.log(`EQUIVALENCE ${ENGINE}: ${report.states} states, ${report.compared} elements, ${real.length} differences, ${report.diffs.length - real.length} errors; left out as the page itself moving: ${report.moving} elements, ${report.unsteady.length} screens (${[...new Set(report.unsteady.map((u) => u.split(" col=")[0]))].join("; ").slice(0, 400)})`);
  for (const d of report.diffs.slice(0, 60)) console.log("DIFF", J(d));
  // An error is a screen not compared: as much a failure as a difference.
  process.exit(real.length || report.diffs.length || !report.states || !selfOk ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
