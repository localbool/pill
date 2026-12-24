// Pictures and measures of the rows itm_01MA5ACWNSHNSHREE8HKRKZEK4 aligns, for the UI quality gate's Layer 3 pack
// (engineering/ui-quality-gate): the sidebar (nav rows, discussions one-line and wrapped, a running one, Draft),
// Routines and a routine's runs, the Inbox's notices, an ask's options, the phone's machines and a Settings code line.
// Desktop (1440x900, a mouse), iPad landscape (1376x1032, a finger), iPad portrait (834x1194, a finger) and phone
// (390x844, a finger), in Ink and Paper. The sidebar is taken with its made rows in place (uux-row-alignment.mjs
// SIDEBAR: copies of real rows, wrapped or running), so every kind is in the picture. Not a test
// (`uux-row-alignment-live.test.mjs` is): it says what it could not reach and goes on, writes every measure to
// notes.json, and exits 1 only when nothing at all was taken.
//
//   CHROME=… node test/uux-row-alignment-shots.mjs <folder> [--dist <built app>]

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { CLEAN, OPEN_ASK, OPEN_NOTICES, OPEN_PHONE_NOTICES, OPEN_ROUTINE, OPTIONS, RUNS, SCREENS, TOLERANCE, VIEWS, go } from "./uux-row-alignment.mjs";

const args = process.argv.slice(2);
const di = args.indexOf("--dist");
const dist = di >= 0 ? resolve(args.splice(di, 2)[1]) : "";
const root = resolve(args[0] ?? "row-alignment-shots");
const out = join(root, "png");
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const taken = [];
const missed = [];
const notes = [];
const off = [];

const views = VIEWS.filter((v) => !process.env.SHOTS_VIEWS || process.env.SHOTS_VIEWS.split(",").includes(v.name));
for (const view of views) {
  const app = await openApp({ width: view.width, height: view.height, hover: !view.finger, rich: true, dist });
  try {
    for (const mode of ["ink", "paper"]) {
      const tag = (name) => `${name}-${view.name}-${view.width}x${view.height}${view.finger ? "-coarse" : ""}-${mode === "ink" ? "dark" : "light"}`;
      const take = async (name, probe) => {
        const m = probe ? await app.run(probe) : { out: [] };
        await wait(250);
        const file = join(out, `${tag(name)}.png`);
        await app.shot(file);
        taken.push(file);
        notes.push({ shot: tag(name), ...m });
        for (const r of m.out) if (Math.abs(r.delta) > TOLERANCE) off.push(`${tag(name)} ${r.where} "${r.row}" .${r.end} ${r.delta}px ${JSON.stringify(Object.fromEntries(Object.entries(r).filter(([k]) => !["where", "row", "end", "delta"].includes(k))))}`);
        if (probe && !m.out.length) missed.push(`${tag(name)}: nothing measured${m.note ? ` (${m.note})` : ""}`);
        if (m.made) notes.push({ shot: tag(name), made: m.made, seen: m.note ?? null });
        return m;
      };
      for (const s of SCREENS) {
        if (s.phone && view.width > 600) continue;
        try {
          await go(app, view, mode, s.hash, s.ready);
          if (s.name === "inbox" && (await app.run(OPEN_NOTICES))) await app.until(`!!document.querySelector('ul.al.akrl>li.akno')`, 10_000).catch(() => {});
          await take(s.name, s.probe);
          await app.run(CLEAN);
          if (s.name === "routines" && (await app.run(OPEN_ROUTINE))) {
            await app.until(`!!document.querySelector('.rt-run, .rt-led, .rt-pane')`, 10_000).catch(() => {});
            await take("routine-runs", RUNS);
            await app.run(CLEAN);
          }
          if (s.name === "inbox" && (await app.run(OPEN_ASK))) {
            await app.until(`!!document.querySelector('.aop .aop-o')`, 10_000).catch(() => {});
            await take("ask-options", OPTIONS);
          }
          if (s.name === "inbox" && view.width <= 600 && (await go(app, view, mode, s.hash, s.ready), await app.run(OPEN_PHONE_NOTICES))) {
            await app.until(`!!document.querySelector('.mbi .mbi-r.mbi-no, .mbi .mbi-nil')`, 10_000).catch(() => {});
            await take("inbox-notices", s.probe);
          }
        } catch (e) {
          missed.push(`${tag(s.name)}: ${String(e?.message ?? e).slice(0, 200)}`);
        }
      }
    }
  } finally {
    await app.close();
  }
}

writeFileSync(join(root, "notes.json"), JSON.stringify({ taken: taken.length, missed, off, notes }, null, 1));
const kinds = {};
for (const n of notes) for (const r of n.out ?? []) kinds[r.where] = (kinds[r.where] ?? 0) + 1;
console.log(`kinds ${JSON.stringify(kinds)}`);
console.log(`taken ${taken.length}; missed ${missed.length}; off ${off.length}`);
for (const m of missed) console.log(`missed: ${m}`);
for (const o of off) console.log(`off: ${o}`);
process.exit(taken.length ? 0 : 1);
