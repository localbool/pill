// The sidebar at every text size (Settings > Appearance > Text size): what stands on a row's first line stands on that
// line's middle, and a letter stays inside its tile.
//
// Seen at 150% on an iPad on its side: a nav row's icon 5px over its name, a discussion's time 5px over its title, a
// project's letter 5px low and out of the foot of its 20px tile. The words' line grew with the text; what stands beside
// it was placed for a 20px line.
//
// Home's In-app card is measured too, with a message not read yet: its count's pill is a rule of its own (in-app.css).
//
// Measured in the running app on a real hub: a desktop under a mouse, an iPad on its side and upright and a phone under
// a finger, left to right and right to left, at 85, 100, 125 and 150% (sidebar-text-scale.mjs says how each is set).
// Chrome always; WebKit too with PLAYWRIGHT_DIR (a folder with `playwright` and its WebKit installed). PILL_DIST: another
// build of the app to measure (the commit before's), the usual dist/ otherwise.

import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { openAppWithRoom } from "./browser.mjs";
import { chromeExecutable } from "./playwright-launch.mjs";
import { HOVERS, ROWS, SIZES, TILES, VIEWS, hovered, offerAppearance, open, seed, textSize, webkit } from "./sidebar-text-scale.mjs";

/** Off the line's middle by no more than this, px: half a device pixel a side, and the engines' rounding of a line. */
const NEAR = 1;
/** What a sidebar must be seen to hold on some row, or the run proved nothing. */
const HOLDS = ["nvi", "mk", "np", "dft", "tr-at", "wk", "og-n", "og-tag"];
const holdsOf = (v) => (v.phone ? HOLDS.filter((h) => h !== "np") : HOLDS);

const stop = new AbortController();
let app, s;
before(async () => {
  offerAppearance();
  app = await openAppWithRoom({ ...(process.env.PILL_DIST ? { dist: process.env.PILL_DIST } : {}), signal: stop.signal });
  s = await seed(app);
}, { timeout: 240_000 });
after(async () => {
  try {
    s?.stop();
  } catch {}
  await app?.close();
  stop.abort();
});

const ENGINES = [
  ["Chrome", async () => (await import("playwright-core")).chromium.launch({ executablePath: chromeExecutable(), args: ["--no-sandbox"] }), false],
  ["WebKit", () => webkit().launch(), process.env.PLAYWRIGHT_DIR ? false : "PLAYWRIGHT_DIR is not set"],
];

for (const [engine, launch, skip] of ENGINES) {
  describe(engine, { skip }, () => {
    let browser;
    before(async () => void (browser = await launch()));
    after(() => browser?.close());
    for (const v of VIEWS) {
      for (const rtl of [false, true]) {
        test(`${v.view}${rtl ? ", right to left" : ""}: on the line's middle, and inside the tile, at ${SIZES.join(", ")}%`, { timeout: 170_000 }, async () => {
          const at = await open(browser, app.port, s, v, { rtl, theme: rtl ? "light" : "dark" });
          try {
            assert.equal(at.coarse, !!v.finger, "the pointer this frame is for");
            const wrong = [];
            for (const size of SIZES) {
              await textSize(at, size);
              const rows = await at.page.evaluate(ROWS), tiles = await at.page.evaluate(TILES);
              const held = new Set(rows.flatMap((r) => r.on.map((o) => o.what.split(".")[0])));
              assert.deepEqual(holdsOf(v).filter((h) => !held.has(h)), [], `${size}%: the sidebar holds one of each`);
              assert.ok(rows.some((r) => r.kind === "discussion" && r.lines === 1) && rows.some((r) => r.kind === "discussion" && r.lines > 1), `${size}%: a title of one line and one of two`);
              assert.ok(["project tile", ...(v.phone ? [] : ["member tile", "count pill"])].every((w) => tiles.some((x) => x.what === w)), `${size}%: a letter in each tile, and a count: ${JSON.stringify(tiles)}`);
              await at.home();
              const home = await at.page.evaluate(TILES), card = home.filter((x) => x.what === "card count");
              assert.equal(card.length, 1, `${size}%: Home's In-app card holds a count: ${JSON.stringify(home)}`);
              tiles.push(...home);
              if (size === 100 && (card[0].w !== 24 || card[0].h !== 20)) wrong.push(`100% card count: ${card[0].w}x${card[0].h}, drawn as 24x20`);
              await at.list();
              if (!v.finger) {
                for (const [what, sel, shows] of HOVERS) {
                  const got = await hovered(at, sel);
                  assert.ok(got.some((r) => r.on.some((o) => o.what.startsWith("ib"))), `${size}%: ${what} shows ${shows} under a pointer: ${JSON.stringify(got)}`);
                  rows.push(...got);
                }
              }
              for (const r of rows) for (const o of r.on) if (Math.abs(o.off) > NEAR) wrong.push(`${size}% ${r.kind} "${r.row}" (${r.lines} lines): ${o.what} ${o.off}px off its first line`);
              for (const x of tiles) if (Math.abs(x.off) > NEAR || x.out > 0.5) wrong.push(`${size}% ${x.what} "${x.text}" (${x.w}x${x.h}): ${x.off}px off its middle, ${x.out}px out of it`);
              for (const x of tiles) if (["count pill", "card count"].includes(x.what) && x.w < x.h) wrong.push(`${size}% ${x.what}: taller than wide, ${x.w}x${x.h}`);
              // At 100% a row is as it was drawn: 32 (a finger's 44), its first line's middle at 16 (22).
              if (size === 100) for (const r of rows) if (r.lines === 1 && r.kind !== "more" && (r.h !== (v.finger ? 44 : 32) || Math.abs(r.top - r.h / 2) > NEAR)) wrong.push(`100% ${r.kind} "${r.row}": ${r.h} tall, its line at ${r.top}`);
            }
            assert.deepEqual([...new Set(wrong)], []);
          } finally {
            await at.close();
          }
        });
      }
    }
  });
}
