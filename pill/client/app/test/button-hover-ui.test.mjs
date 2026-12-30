// Every control in the running app under the pointer: no word that reads at rest stops reading, in Dark and Light, in
// Pill Default, two other palettes and an accent; a filled button's fill steps; and a finger, which hovers nothing, leaves
// nothing behind. The arithmetic for all twelve palettes is button-hover.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";
import { FRAMES, POINTER, hovered, open, pages } from "./button-hover-browser.mjs";
import { looksOf, seedChips } from "./button-hover-seed.mjs";

for (const [name, frame] of Object.entries(FRAMES)) {
  test(`${name}: under the pointer a control's fill steps and its words read`, { timeout: 600_000 }, async (t) => {
    const app = await openApp({ width: frame.width, height: frame.height, rich: true, signal: t.signal, chrome: [`--blink-settings=${POINTER[frame.pointer]}`] });
    let done = () => {};
    try {
      const ids = await seedChips(app);
      done = ids.chain.done;
      const list = pages(ids).filter((p) => ["home", "inbox", "vm-chip", "count-chip", "project-roles", "settings-general", "settings-places", "settings-notifications"].includes(p.name));
      let words = 0, moved = 0;
      const lost = [], faded = [], lit = new Set();
      for (const mode of ["ink", "paper"]) {
        const looks = await looksOf(["", "github", "nord", "+emerald"]);
        for (const page of list) {
          await open(app, frame, mode, page);
          for (const r of await hovered(app, looks)) {
            words += r.words;
            moved += r.moved;
            r.lit.forEach((cls) => lit.add(`${page.name} ${cls}`));
            lost.push(...r.lost.map((x) => ({ mode, page: page.name, ...x })));
            faded.push(...r.faded.map((cls) => `${mode} ${page.name} ${cls}`));
          }
        }
      }
      assert.ok(words > 200, `${words} words read`);
      assert.deepEqual(lost, []);
      assert.deepEqual(faded.filter((x) => !/wmk|np-tile/.test(x)), []);
      if (frame.pointer === "finger") assert.deepEqual([...lit], [], "a finger's tap lights nothing");
      else assert.ok(moved > 20, `${moved} fills stepped`);
    } finally {
      done();
      await app.close();
    }
  });
}
