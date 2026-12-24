// Pictures and measures of Settings' Models, Naming threads and Pair a device, for the UI quality gate's Layer 3 pack
// (engineering/ui-quality-gate) of itm_01M9VXB5VK9KKNC2EHD39WDHQS: a section's head action inside its head band, a
// model chip's tap box under a finger, and the pairing link inside its column. Desktop (1440x900, a mouse), tablet
// (834x1194, a finger) and phone (390x844, a finger), in Ink and Paper. Each page is taken as it opens; Models is taken
// again scrolled (`-scrolled`) so Add provider and Choose a model, below the fold on a phone, are on screen together
// (clear of the dock). Not a test (`uux-coarse-fit-live.test.mjs` is):
// it says what it could not reach and goes on, and exits 1 only when nothing at all was taken.
//
//   CHROME=… node test/uux-coarse-fit-shots.mjs <folder> [--dist <built app>]

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { FIT, MODELS_LOW, ROUTES, SCROLLED, SHOW, at } from "./uux-coarse-fit.mjs";

const args = process.argv.slice(2);
const di = args.indexOf("--dist");
const dist = di >= 0 ? resolve(args.splice(di, 2)[1]) : "";
const root = resolve(args[0] ?? "coarse-fit-shots");
const out = join(root, "png");
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const missed = [];
const taken = [];
const notes = [];

const VIEWS = [
  ["desktop", 1440, 900, false],
  ["tablet", 834, 1194, true],
  ["phone", 390, 844, true],
].filter(([view]) => !process.env.SHOTS_VIEWS || process.env.SHOTS_VIEWS.split(",").includes(view));

for (const [view, width, height, finger] of VIEWS) {
  const app = await openApp({ width, height, hover: !finger, dist });
  try {
    for (const mode of ["ink", "paper"]) {
      for (const r of ROUTES) {
        const tag = `${r.name}-${view}-${width}x${height}${finger ? "-coarse" : ""}-${mode === "ink" ? "dark" : "light"}`;
        try {
          await at(app, { width, height, finger, mode, hash: r.hash, ready: r.ready });
          await wait(300);
          // The page as it opens, then FIT (which scrolls each chip and head action to its column's middle).
          // As it opens means at the top: nothing in or around the page still scrolled from the page before.
          const scrolled = await app.run(SCROLLED);
          if (scrolled.length) missed.push(`${tag}: opened scrolled: ${scrolled.map((a) => `${a.box} ${a.top}px`).join("; ")}`);
          const file = join(out, `${tag}.png`);
          await app.shot(file);
          taken.push(file);
          const fit = await app.run(FIT);
          notes.push({ shot: tag, scrolled, ...fit });
          if (fit.frame.doc || fit.frame.app) missed.push(`${tag}: measuring scrolled the frame (document ${fit.frame.doc}px, .scr.app ${fit.frame.app}px)`);
          if (r.name === "models") {
            const low = tag.replace(/-(dark|light)$/, "-scrolled-$1");
            const seen = await app.run(SHOW(MODELS_LOW));
            await wait(300);
            const lowFile = join(out, `${low}.png`);
            await app.shot(lowFile);
            taken.push(lowFile);
            notes.push({ shot: low, show: seen });
            if (seen.frame && (seen.frame.doc || seen.frame.app)) missed.push(`${low}: showing scrolled the frame (document ${seen.frame.doc}px, .scr.app ${seen.frame.app}px)`);
            const hidden = (seen.lost ?? []).concat((seen.targets ?? []).filter((t) => !t.inView).map((t) => `"${t.words}" (${t.top}..${t.bottom}) outside ${seen.port.top}..${seen.port.bottom}`));
            if (hidden.length) missed.push(`${low}: not wholly on screen: ${hidden.join("; ")}`);
          }
        } catch (e) {
          missed.push(`${tag}: ${String(e.message ?? e).slice(0, 300)}`);
        }
      }
    }
  } catch (e) {
    missed.push(`${view}: ${String(e.stack ?? e).slice(0, 400)}`);
  } finally {
    await app.close();
  }
}

writeFileSync(join(root, "notes.json"), JSON.stringify({ taken: taken.length, missed, notes }, null, 2));
console.log(`shots: ${taken.length} taken, ${missed.length} missed`);
for (const m of missed) console.log(`missed: ${m}`);
process.exit(taken.length ? 0 : 1);
