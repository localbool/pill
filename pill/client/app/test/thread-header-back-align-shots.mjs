// Pictures and measures of the heads itm_01MAFH6DS4TW91V7GZ0ZMC9SND aligns (waves/active #52545), for the UI quality
// gate's Layer 3 pack and the owner's sign-off: New discussion (the owner's screen: Back, its title and its place's
// pill), New thread, a thread of one line, a thread wrapped to two, a fork, the second of two panes and a sub-agent's
// run; each whole and its head close up; and, close up and (a one-line thread) whole, with the sync's words up, and a
// title being renamed. Desktop (1440x900, a mouse), iPad landscape (1376x1032, a finger), iPad portrait (834x1194, a finger) and phone
// (390x844, a finger), in Dark and Light, drawn by the real app against a real hub (demo/run.mjs). Not a test
// (`thread-header-back-align.test.mjs` is): it says what it could not reach and goes on, writes every measure to
// notes.json, and exits 1 when something is off or nothing at all was taken.
//
//   CHROME=… node test/thread-header-back-align-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { MODES, VIEWS, headClip, leave, offs, open, probe, reload, renaming, screens, seed, setView, shownIn, syncWords } from "./thread-header-back-align.mjs";

const root = resolve(process.argv[2] ?? "thread-header-back-align-shots");
mkdirSync(join(root, "png"), { recursive: true });
const SHOOT = new Set(["new-discussion", "new-thread", "thread", "thread-wrapped", "thread-forked", "thread-split", "run"]);
const SYNCED = new Set(["new-discussion", "thread", "thread-wrapped", "run"]);
const taken = [];
const missed = [];
const off = [];
const notes = [];

/** The whole screen, and the head close up. */
async function whole(app, tag) {
  const file = join(root, "png", `${tag}.png`);
  await app.shot(file);
  taken.push(file);
}
async function closeUp(app, tag, second) {
  const clip = await app.run(headClip(second));
  if (!clip) return;
  const g = await app.send("Page.captureScreenshot", { format: "png", clip, captureBeyondViewport: false });
  const crop = join(root, "png", `${tag}-head.png`);
  writeFileSync(crop, Buffer.from(g.data, "base64"));
  taken.push(crop);
}

const app = await openApp({ width: 1440, height: 900, hover: true });
try {
  const list = screens(await seed(app)).filter((s) => SHOOT.has(s.name));
  for (const view of VIEWS) {
    await setView(app, view);
    for (const mode of MODES) {
      await reload(app, view, mode);
      for (const s of shownIn(view, list)) {
        const tag = `${s.name}-${view.name}-${view.width}x${view.height}${view.finger ? "-coarse" : ""}-${mode}`;
        const second = !!s.split;
        try {
          await open(app, view, s);
          const m = await app.run(probe(second));
          const bad = offs(m, s);
          notes.push({ shot: tag, ...m, off: bad });
          for (const b of bad) off.push(`${tag}: ${b}`);
          await whole(app, tag);
          await closeUp(app, tag, second);
          console.log(`${bad.length ? "OFF" : "ok "} ${tag} ${JSON.stringify({ bk: m.bk, title: m.title, under: m.under, out: m.out })}`);
          if (SYNCED.has(s.name)) {
            await syncWords(app, true);
            const w = await app.run(probe());
            const badw = offs(w, s, { synced: true });
            notes.push({ shot: `${tag}-syncing`, ...w, off: badw });
            for (const b of badw) off.push(`${tag}-syncing: ${b}`);
            if (s.name === "thread") await whole(app, `${tag}-syncing`);
            await closeUp(app, `${tag}-syncing`, false);
            await syncWords(app, false);
          }
          if (s.name === "thread") {
            const r = await renaming(app);
            await closeUp(app, `${tag}-renaming`, false);
            await r.done();
          }
        } catch (e) {
          missed.push(`${tag}: ${String(e?.message ?? e).slice(0, 240)}`);
        } finally {
          await syncWords(app, false).catch(() => {});
          await leave(app, s).catch(() => {});
        }
      }
    }
  }
} finally {
  await app.close();
}

writeFileSync(join(root, "notes.json"), JSON.stringify({ taken: taken.length, missed, off, notes }, null, 1));
console.log(`taken ${taken.length}; missed ${missed.length}; off ${off.length}`);
for (const m of missed) console.log(`missed: ${m}`);
for (const o of off) console.log(`off: ${o}`);
process.exit(taken.length && !off.length ? 0 : 1);
