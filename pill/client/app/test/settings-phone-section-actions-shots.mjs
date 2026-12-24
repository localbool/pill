// Pictures of the Settings sections whose one action adds nothing, and what stands beside them, for looking at by eye (UI Quality Gate, layer 3;
// itm_01MAHKAQ42, waves/active #59744): the running app on the demo's hub, on a phone (390x844, a finger), a tablet
// (834x1194, a finger) and a desktop (1440x900, a mouse), Dark and Light. The phone also shows what must not move: a
// section that adds, and Vault's own foot. Not a test; it exits 1 when a picture is missing.
//
//   CHROME=… node test/settings-phone-section-actions-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { FILES, MODES, SCREENS, frame, leave, openWorld, probe, show } from "./settings-phone-section-actions-world.mjs";

const out = resolve(process.argv[2] ?? "settings-phone-section-actions-shots");
mkdirSync(out, { recursive: true });
const ELSEWHERE = ["skills-top", "skills-files", "skills-add-folder", "memory", "updates-offer"];
const SHOTS = { phone: Object.keys(SCREENS), tablet: ELSEWHERE, desktop: ELSEWHERE };

const app = await openWorld();
const said = {};
const missed = [];
try {
  for (const [view, screens] of Object.entries(SHOTS)) {
    for (const [mode, data] of Object.entries(MODES)) {
      await frame(app, view, data);
      for (const name of screens) {
        const file = `${view}-${mode}-${name}`;
        try {
          const s = await show(app, name);
          said[file] = await app.run(probe(s.section));
          if (name === "skills-files" && view !== "phone") said[file].files = await app.run(FILES);
          await app.shot(join(out, `${file}.png`));
        } catch (e) {
          missed.push(`${file}: ${String(e.message ?? e).slice(0, 700)}`);
        }
        await leave(app, name).catch(() => {});
      }
    }
  }
} finally {
  await app.close();
}
writeFileSync(join(out, "measures.json"), JSON.stringify(said, null, 1));
console.log(`${Object.keys(said).length} pictures in ${out}`);
if (missed.length) {
  console.error(missed.join("\n"));
  process.exitCode = 1;
}
