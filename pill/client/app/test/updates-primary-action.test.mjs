// Updates' "Update" is the page's main action (itm_01MAJ846TT): the primary fill on every frame, Dark and Light, where
// it read quieter than "Check for updates" above it. Every other section's action keeps the plain pill, and so does
// Update while it cannot be pressed.
//
//   npm run build && CHROME=… node --test test/updates-primary-action.test.mjs

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { MODES, STOPPED, VIEWS, frame, leave, openWorld, probe, section, show, showStopped } from "./settings-phone-section-actions-world.mjs";

const J = JSON.stringify;

/** A token's colour as the page draws it. */
const token = (name) => `(() => { const e = document.createElement('i'); e.style.color = 'var(${name})'; document.querySelector('.us-page').append(e); const v = getComputedStyle(e).color; e.remove(); return v; })()`;
const primaries = `[...document.querySelectorAll('.us-page :is(.u-btn, .btn).pri')].filter((b) => b.getClientRects().length).map((b) => b.textContent.trim())`;
const lum = (rgb) => {
  const [r, g, b] = rgb.match(/[\d.]+/g).slice(0, 3).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);

describe("Updates: Update is the page's primary action", { concurrency: false }, () => {
  let app;
  const stop = new AbortController();
  before(async () => {
    app = await openWorld({ signal: stop.signal });
  });
  after(async () => {
    await app?.close();
    stop.abort();
  });

  for (const view of Object.keys(VIEWS))
    for (const [mode, data] of Object.entries(MODES))
      test(`a ${view}, ${mode}: the primary fill, on Update alone`, async () => {
        await frame(app, view, data);
        try {
          await show(app, "updates-offer");
          const p = await app.run(probe(".upv"));
          const said = J(p);
          const [fill, ink, step] = [await app.run(token("--u-button")), await app.run(token("--u-on-button")), await app.run(token("--u-step"))];
          assert.equal(p.head?.words, "Update", said);
          assert.deepEqual([p.head.fill, p.head.ink, p.head.opacity], [fill, ink, "1"], said);
          assert.ok(contrast(p.head.fill, p.head.ink) >= 4.5, said);
          assert.equal(p.head.height, view === "desktop" ? 32 : 44, said);
          assert.match(p.head.radius, view === "desktop" ? /^999px/ : /^18px 22px$/, said);
          assert.ok(Math.abs(p.head.end) <= 0.5 && p.head.pressed && !p.head.cut && !p.wide, said);
          assert.deepEqual(await app.run(primaries), ["Update"]);
          // What looks for an update stays the plain pill over it.
          assert.equal(await app.run(`getComputedStyle(document.querySelector('.us-page [data-check]')).backgroundColor`), step);
          const edge = await app.run(`(() => { const c = getComputedStyle(${section(".upv")}.querySelector('.us-sec-a')); return [c.boxShadow, c.borderInlineStartWidth]; })()`);
          assert.deepEqual(edge, ["none", "0px"]);
        } finally {
          await leave(app, "updates-offer");
        }
      });

  for (const view of Object.keys(VIEWS))
    for (const [mode, data] of Object.entries(MODES))
      test(`a ${view}, ${mode}: under a stopped update, a newer release's Update is the plain grey, no louder than Resume and Cancel`, async () => {
        await frame(app, view, data);
        try {
          await show(app, "updates-offer");
          const rest = (await app.run(probe(".upv"))).head;
          await showStopped(app);
          const p = (await app.run(probe(".upv"))).head;
          const said = J({ rest, p });
          const [step, second] = [await app.run(token("--u-step")), await app.run(token("--u-text-2"))];
          assert.deepEqual([p.words, p.fill, p.ink, p.opacity], ["Update", step, second, "1"], said);
          assert.ok(contrast(p.fill, p.ink) >= 4.5, said);
          assert.deepEqual([p.height, p.width, p.radius], [rest.height, rest.width, rest.radius], said);
          if (view !== "desktop") assert.equal(p.clip, "padding-box", said);
          const look = { seen: true, fill: step, opacity: "1" };
          assert.deepEqual(await app.run(STOPPED), [{ words: "Update", disabled: true, ...look }, { words: "Resume", disabled: false, ...look }, { words: "Cancel", disabled: false, ...look }]);
        } finally {
          await leave(app, "updates-offer");
        }
      });

  test("another section's action keeps the plain pill", async () => {
    await frame(app, "phone", MODES.dark);
    for (const name of ["skills-files", "whats-new-changes"]) {
      const s = await show(app, name);
      const p = await app.run(probe(s.section));
      assert.equal(p.head?.fill, await app.run(token("--u-step")), `${name}: ${J(p)}`);
      assert.deepEqual(await app.run(primaries), [], name);
    }
  });
});
