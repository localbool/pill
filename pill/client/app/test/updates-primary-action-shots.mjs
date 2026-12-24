// Pictures of Updates with a release on offer, and with a newer one on offer under a stopped update, for looking at by
// eye (UI Quality Gate, layer 3; itm_01MAJ846TT): the running app on the demo's hub, on a desktop, a tablet and a phone,
// Dark and Light. Not a test; it exits 1 when one is missing.
//
//   CHROME=… node test/updates-primary-action-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { MODES, STOPPED, VIEWS, frame, leave, openWorld, probe, show, showStopped } from "./settings-phone-section-actions-world.mjs";

const out = resolve(process.argv[2] ?? "updates-primary-action-shots");
mkdirSync(out, { recursive: true });
const app = await openWorld();
const said = {};
try {
  for (const view of Object.keys(VIEWS))
    for (const [mode, data] of Object.entries(MODES)) {
      await frame(app, view, data);
      await show(app, "updates-offer");
      said[`${view}-${mode}`] = await app.run(probe(".upv"));
      await app.shot(join(out, `${view}-${mode}.png`));
      await showStopped(app);
      said[`${view}-${mode}-stopped`] = { ...(await app.run(probe(".upv"))), buttons: await app.run(STOPPED) };
      await app.shot(join(out, `${view}-${mode}-stopped.png`));
      await leave(app, "updates-offer");
    }
} finally {
  await app.close();
}
writeFileSync(join(out, "measures.json"), JSON.stringify(said, null, 1));
