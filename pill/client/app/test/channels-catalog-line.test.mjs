// The Assistant's Channels view reads the hub's catalog once for the whole view (`useCatalog`,
// settings/Channels.tsx, through `LinesCatalog`). The app draws from the device's copy before its line to the hub
// opens, so the view may open with no line: its read then fails at once in the engine's words (`offline`), as does one
// whose line goes before the answer (`the line dropped`). The plugin and channel rows, already in the copy, do not
// change, so only the copy caught up on a new line (`caughtUps`) asks again: without it the view stays on no catalog
// (a plugin's summary, its setup link and note from its manifest, whether its channel reaches only you) until a row
// moves. Not the line's opening (`link`): the socket opens before the welcome, while the copy still says caught up from
// the line before, so a read keyed on it went out twice per line (once as the socket opened, once caught up).
//
// On the real app with the shipped plugins (`demo/run.mjs --plugins --restartable`), the catalog read is held in the
// page (`__pill.the()`), never the hub. Each catalog answer drawn carries a summary of the test's own on every plugin,
// so the plugin's page shows the catalog only once one was read:
//
//   - no line as the view opens: the plugin's page from its row, no catalog; the line opens: no read until the copy
//     has caught up on it, then one read, the catalog drawn;
//   - the line drops under the read: no catalog; the next line reads it again, and draws it;
//   - a catalog in hand and a read that fails: the one in hand stays;
//   - the hub goes and comes back (a real welcome, then caught_up): exactly one read on the new line.
//
//   CHROME=/path/to/chrome node test/channels-catalog-line.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const MARK = "Read from the hub's catalog";

/** The Channels tab's list: drawn while its view (and its one catalog read) is up, gone with it. */
const VIEW = `!!document.querySelector('.asx .alp[aria-label="Channels and routines"]')`;
const PAGE = "document.querySelector('.asx .alp[aria-label=\"Channels and routines\"] ~ .adp')";
const CATALOG_DRAWN = `(${PAGE}?.textContent ?? '').includes(${J(MARK)})`;

/**
 * The page's own hold on the catalog read: `__cat.down` refuses it `offline`, as the engine refuses a read with no
 * line (the engine's own status is left as it is: a page reading the status through a stand-in would tell its own
 * line-open edges); `__cat.next` is how the next catalog read ends (a reason: refused with it; null: as the hub
 * answers, each plugin's summary the test's). `__cat.open()` opens the line again as the engine tells the page: the line
 * open (`onLineOpen`, said through `__pill.line.open`), then the copy caught up on it (`onCaughtUp`, said through
 * `__pill.line.caughtUp`); `__cat.opened()` tells the first alone.
 * `__cat.caught` counts every catch-up the page hears, the engine's own and `open()`'s alike: a step waiting on the
 * engine's takes its baseline just before the hub goes.
 */
const HOLD = `(() => {
  const p = __pill.the();
  if (!window.__cat) {
    const L = (window.__cat = { down: false, next: null, asked: 0, caught: 0 });
    p.onCaughtUp(() => L.caught++);
    const read = p.read.bind(p);
    p.read = (n, a) => {
      if (n !== 'channels.catalog') return read(n, a);
      L.asked++;
      if (L.down) return Promise.reject(new Error('offline'));
      const how = L.next; L.next = null;
      if (how) return Promise.reject(new Error(how));
      return read(n, a).then((c) => ({ ...c, plugins: (c.plugins ?? []).map((x) => ({ ...x, summary: ${J(MARK)} })) }));
    };
    L.opened = () => { L.down = false; return __pill.line.open() > 0; };
    L.open = () => { L.opened(); return __pill.line.caughtUp() > 0; };
  }
  return true;
})()`;

test("the Channels view reads the hub's catalog once on each line, after it caught up, and keeps the one in hand on a failed read", { timeout: 300_000 }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, plugins: true, restartable: true, scale: 1, signal: t.signal });
  try {
    // Caught up on the first line too: its catalog read follows that edge, so no later hold sees it land.
    await app.until(`typeof __pill !== 'undefined' && __pill.the().status.line === 'open' && __pill.the().status.caughtUp`, 45_000);
    // A plugin the hub lists, its page the one watched below.
    const plugin = await app.run(`__pill.the().read('channels.catalog').then((c) => String((c.plugins ?? []).find((p) => p.id)?.id ?? ''))`);
    assert.ok(plugin, "the hub lists a plugin");
    const at = `#/assistant/lines/plugins/${encodeURIComponent(plugin)}`;
    const asked = () => app.run(`window.__cat.asked`);

    /** The view closed, the page's hold set as `setup` says, then the plugin's page opened (the same page: no new line). */
    const open = async (setup) => {
      await app.run(`(location.hash = '#/assistant/approved', true)`);
      await app.until(`!${VIEW}`, 15_000);
      await app.run(HOLD);
      await app.run(`(Object.assign(window.__cat, { down: false, next: null, asked: 0 }, ${J(setup)}), true)`);
      await app.run(`(location.hash = ${J(at)}, true)`);
      await app.until(`!!${PAGE}`, 15_000);
    };
    /** Stays true for a while: the view does not move on its own. */
    const holds = async (expression, ms = 1500) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        assert.ok(await app.run(expression), `held: ${expression}`);
        await wait(100);
      }
    };

    // No line as the view opens: its read refused `offline`, the plugin's page from its row alone.
    await open({ down: true });
    await holds(`!${CATALOG_DRAWN}`);
    assert.ok((await asked()) <= 1, "at most the one read the engine refused");
    // The line opens, its welcome not yet caught up: no read on the opening alone.
    const before = await asked();
    await app.run(`window.__cat.opened()`);
    await holds(`!${CATALOG_DRAWN} && window.__cat.asked === ${before}`, 1000);
    // Caught up on it: read, the catalog drawn.
    await app.run(`window.__cat.open()`);
    await app.until(CATALOG_DRAWN, 15_000);
    assert.ok((await asked()) > before, "read again once the line opened");

    // The line drops under the read: no catalog, until the next line reads it again.
    await open({ next: "the line dropped" });
    await holds(`!${CATALOG_DRAWN}`);
    const dropped = await asked();
    assert.ok(dropped >= 1, "the read went out");
    await app.run(`window.__cat.open()`);
    await app.until(CATALOG_DRAWN, 15_000);
    assert.ok((await asked()) > dropped, "read again on the next line");

    // A catalog in hand, then a line whose read fails: the one in hand stays drawn.
    const had = await asked();
    await app.run(`(window.__cat.next = 'the line dropped', true)`);
    await app.run(`window.__cat.open()`);
    await app.until(`window.__cat.asked > ${had}`, 10_000);
    await holds(CATALOG_DRAWN, 1000);

    // The hub goes and comes back: the engine's own line, its welcome (the copy no longer caught up), then caught_up.
    // One read on the new line, after its catch-up; none as its socket opens before the welcome.
    await app.run(`(Object.assign(window.__cat, { down: false, next: null, asked: 0 }), true)`);
    const caught = await app.run(`window.__cat.caught`);
    await app.restartHub();
    await app.until(`window.__cat.caught > ${caught} && __pill.the().status.line === 'open' && __pill.the().status.caughtUp`, 30_000);
    await app.until(`window.__cat.asked >= 1`, 10_000);
    await holds(`${CATALOG_DRAWN} && window.__cat.asked === 1`);
    assert.equal(await asked(), 1, "one catalog read on the new line");
  } finally {
    await app.close();
  }
});
