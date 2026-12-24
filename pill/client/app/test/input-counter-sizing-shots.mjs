// Pictures and measures of the counts, searches and fields of Settings (waves/active #26945, itm_01MA59VER0SYFA4QN213KPSX9P)
// for the UI Quality Gate's Layer 2 pack (engineering/ui-quality-gate): the Step 0 inventory (a cloud sandbox
// provider's page, a machine's page, Settings' search, General and a snooze interval with its Label sheet, a long
// choice's sheet, Integrations, a project's Roles and New project) at the desktop (1440x900, a mouse), an iPad held
// both ways (1194x834 and 834x1194, a finger) and a phone (390x844, a finger), each in Ink (dark) and Paper (light).
// Each picture is measured too (input-counter-sizing.mjs `faults`): it exits 1 when any reading is wrong, or when
// nothing at all was taken. What it could not reach is said and the rest goes on.
//
//   CHROME=… node test/input-counter-sizing-shots.mjs <folder> [--views desktop,phone]

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { MEASURE, PROBE, ROUTES, VIEWS, at, faults, opened, seed, wait } from "./input-counter-sizing.mjs";

const args = process.argv.slice(2);
const vi = args.indexOf("--views");
const only = vi >= 0 ? args.splice(vi, 2)[1].split(",") : null;
const root = resolve(args[0] ?? "input-counter-sizing-shots");
const out = join(root, "png");
mkdirSync(out, { recursive: true });

const taken = [];
const missed = [];
const wrong = [];
const notes = [];

for (const v of VIEWS.filter((x) => !only || only.includes(x.view))) {
  let app;
  try {
    app = await openApp({ width: v.width, height: v.height, hover: !v.finger });
    const ids = seed(app);
    for (const mode of ["ink", "paper"]) {
      for (const r of ROUTES(ids)) {
        const tag = `${r.name}-${v.view}-${v.width}x${v.height}${v.finger ? "-coarse" : "-fine"}-${mode === "ink" ? "dark" : "light"}`;
        try {
          await at(app, { ...v, mode, hash: r.hash, ready: r.ready });
          await opened(app, r);
          const m = await app.run(MEASURE());
          const f = faults(m, v);
          const probe = r.name === "provider-jobs" ? await app.run(PROBE) : null;
          if (probe?.clipped) f.push(`10000 clipped in the count's box: ${JSON.stringify(probe)}`);
          for (const x of f) wrong.push(`${tag}: ${x}`);
          const file = join(out, `${tag}.png`);
          await app.shot(file);
          taken.push(file);
          notes.push({ shot: tag, faults: f, probe, ...m });
          console.log(`${f.length ? "FAIL" : "ok"} ${tag} (${m.steps.length} counts, ${m.searches.length} searches, ${m.fields.length} fields, ${m.names.length} names, ${m.feet.length} foot buttons, ${m.pager.length} disabled pager presses)`);
          for (const x of f) console.log(`  ${x}`);
        } catch (e) {
          missed.push(`${tag}: ${String(e.message ?? e).slice(0, 300)}`);
          console.log(`missed ${tag}: ${String(e.message ?? e).slice(0, 300)}`);
        }
        await wait(50);
      }
    }
  } catch (e) {
    missed.push(`${v.view}: ${String(e.stack ?? e).slice(0, 400)}`);
  } finally {
    await app?.close();
  }
}

writeFileSync(join(root, "notes.json"), JSON.stringify({ taken: taken.length, missed, wrong, notes }, null, 2));
console.log(`shots: ${taken.length} taken, ${missed.length} missed, ${wrong.length} wrong`);
for (const m of missed) console.log(`missed: ${m}`);
process.exit(taken.length && !wrong.length ? 0 : 1);
