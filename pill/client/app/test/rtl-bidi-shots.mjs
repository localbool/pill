// Pictures of the real app right to left (`dir="rtl"`) and, beside each, left to right, for looking at by eye: the UI
// quality gate's screenshot pack (engineering/ui-quality-gate, Layer 2) for itm_01MADYCBPSW7G1PF692D8NJ60M (waves/active
// #48844): Places, the Inbox, the Assistant's people, Settings' General and a wiki page with code, at desktop
// (1440x900, a mouse), tablet (834x1194, a finger) and phone (390x844, a finger), in Ink and Paper. The demo hub's
// realistic seed (rtl-bidi-probe.mjs). Not a test: it says what it could not reach and goes on, and exits 1 only when
// nothing at all was taken. `manifest.json` lists every picture.
//
//   CHROME=… node test/rtl-bidi-shots.mjs <folder> [surface,surface]   (<surface>-<view>-<dark|light>-<rtl|ltr>.png)
//   With surfaces named (rtl-bidi-probe.mjs's, the probe-only ones too), those alone. RTL_TELEGRAM=1 takes Telegram's
//   sheet instead (`TELEGRAM`), which needs a release pill-node and stand-in node.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { MODES, SURFACES, TELEGRAM, VIEWS, at, openSeeded, setDir, wait } from "./rtl-bidi-probe.mjs";

const J = JSON.stringify;
const root = resolve(process.argv[2] ?? "rtl-bidi-shots");
const only = process.argv[3]?.split(",") ?? null;
mkdirSync(root, { recursive: true });
const telegram = process.env.RTL_TELEGRAM === "1";
const { app, project, thread, task, post, node } = await openSeeded({ telegram });
const surfaces = telegram ? TELEGRAM(node) : SURFACES(project, thread, task, post);
const taken = [];
const missed = [];
try {
  for (const view of VIEWS)
    for (const [theme, mode] of MODES)
      for (const s of surfaces.filter((x) => (only ? only.includes(x.name) : !x.probeOnly))) {
        try {
          await at(app, view, mode, s.hash);
          await app.until(`!!document.querySelector(${J(s.ready)})`, 20_000).catch(() => missed.push(`${s.name}-${view.name}-${theme}: ${s.ready} not seen`));
          if (s.open) await s.open(app);
          for (const dir of ["rtl", "ltr"]) {
            await setDir(app, dir === "rtl");
            await wait(400);
            const file = `${s.name}-${view.name}-${theme}-${dir}.png`;
            await app.shot(join(root, file));
            taken.push({ surface: s.name, view: `${view.name} ${view.width}x${view.height} ${view.finger ? "coarse" : "fine"}`, theme, dir, file });
            console.log(`ok   ${file}`);
          }
        } catch (e) {
          missed.push(`${s.name}-${view.name}-${theme}: ${String(e.message ?? e).slice(0, 200)}`);
          console.log(`MISS ${s.name}-${view.name}-${theme}: ${String(e.message ?? e).slice(0, 200)}`);
        } finally {
          await setDir(app, false).catch(() => {});
          await s.close?.(app).catch(() => {});
        }
      }
} finally {
  await node?.stop?.();
  await app.close?.();
}
writeFileSync(join(root, "manifest.json"), J({ taken: taken.length, missed, pictures: taken }, null, 2));
console.log(`taken ${taken.length}, missed ${missed.length}`);
process.exit(taken.length ? 0 : 1);
