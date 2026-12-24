// The channel setup wizard reads the hub's catalog (`channels.catalog`) as the line allows (ChannelSetup.tsx `load`).
// The app draws from the device's copy before its line to the hub opens, so the wizard may open with no line: its read
// then fails at once in the engine's words (`offline`), as does one whose line goes before the answer (`the line
// dropped`). Neither is the hub's answer, and neither says "The channels did not load": the wizard waits on its
// skeleton for the next line to open and reads then. Only the hub's own refusal shows the failure, with Try again.
//
// On the real app with the shipped plugins (`demo/run.mjs --plugins`), the line's state and the catalog read are held
// in the page (`__pill.the()`), never the hub:
//
//   - no line as the wizard opens: a skeleton, nothing asked; the line opens: one read, the services drawn;
//   - the line drops under the read: a skeleton; the next line reads it again, and draws;
//   - the line opens again while the read is still out, then the read fails: read on the new line at once;
//   - the hub refuses: "The channels did not load", and Try again reads it again;
//   - and cold loads of the wizard's address, one after another (each a new page, its line opening as it may):
//     the services every time, never the failure, not even for a moment.
//
//   CHROME=/path/to/chrome node test/channel-setup-line.test.mjs [--loads 12]

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";

const args = process.argv.slice(2);
const li = args.indexOf("--loads");
const LOADS = li >= 0 ? Math.max(1, Number(args[li + 1]) || 12) : 12;
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const WZ = "document.querySelector('.uw')";
const FAIL = `!!${WZ}?.querySelector('.u-fail')`;
const SKELETON = `!!${WZ}?.querySelector('.u-sk')`;
const DRAWN = `(${WZ}?.querySelectorAll('.uw-choose .uw-rows .u-row').length ?? 0) >= 2`;

/**
 * The page's own hold on the line and the catalog: `__line.down` says the line is not open (as the engine's status
 * would, and a read is refused `offline` as the engine refuses it); `__line.next` is how the next catalog read ends
 * (`held`: kept until `__line.let()`, then as `__line.then` says; a reason: refused with it; null: as the hub answers).
 * `__line.open()` opens the line again, as the engine tells the page (`onLineOpen`, said through `__pill.line.open`).
 */
const HOLD = `(() => {
  const p = __pill.the();
  if (!window.__line) {
    const L = (window.__line = { down: false, next: null, then: null, asked: 0, held: [] });
    let real = p.status;
    Object.defineProperty(p, 'status', { configurable: true, get: () => (L.down ? { ...real, line: 'offline' } : real), set: (s) => { real = s; } });
    const read = p.read.bind(p);
    const end = (how, n, a) => (how ? Promise.reject(new Error(how)) : read(n, a));
    p.read = (n, a) => {
      if (n !== 'channels.catalog') return read(n, a);
      L.asked++;
      if (L.down) return Promise.reject(new Error('offline'));
      const how = L.next; L.next = null;
      if (how === 'held') return new Promise((r) => L.held.push(r)).then(() => { const t = L.then; L.then = null; return end(t, n, a); });
      return end(how, n, a);
    };
    L.let = () => (L.held.splice(0).forEach((go) => go()), true);
    L.open = () => { L.down = false; return __pill.line.open() > 0; };
  }
  return true;
})()`;

test("the channel setup wizard waits for the hub's line to read its catalog, and fails only on the hub's refusal", { timeout: 600_000 }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, plugins: true, scale: 1, signal: t.signal });
  try {
    /** The wizard closed, the page's hold set as `setup` says, then the wizard opened (the same page: no new line). */
    const open = async (setup) => {
      await app.run(`(location.hash = '#/assistant/lines', true)`);
      await app.until(`!${WZ}`, 15_000);
      await app.run(HOLD);
      await app.run(`(Object.assign(window.__line, { down: false, next: null, then: null, asked: 0 }, ${J(setup)}), true)`);
      await app.run(`(location.hash = '#/assistant/lines/add', true)`);
      await app.until(`!!${WZ}`, 15_000);
    };
    const asked = () => app.run(`window.__line.asked`);
    /** Stays true for a while: the wizard does not move on its own. */
    const holds = async (expression, ms = 1500) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        assert.ok(await app.run(expression), `held: ${expression}`);
        assert.equal(await app.run(FAIL), false, "no failure shown");
        await wait(100);
      }
    };

    // The hub's line up and the first services in, so every case below starts from a page that has drawn them.
    await app.until(`typeof __pill !== 'undefined' && __pill.the().status.line === 'open'`, 45_000);
    await app.run(`(location.hash = '#/assistant/lines/add', true)`);
    await app.until(DRAWN, 45_000);

    // No line as the wizard opens: a skeleton, nothing asked; the line opens: one read, the services drawn.
    await open({ down: true });
    await holds(SKELETON);
    assert.equal(await asked(), 0, "nothing asked of a line that is not open");
    await app.run(`window.__line.open()`);
    await app.until(DRAWN, 15_000);
    assert.equal(await asked(), 1, "one read once the line opened");
    assert.equal(await app.run(FAIL), false);

    // The line drops under the read: a skeleton, until the next line reads it again.
    await open({ next: "the line dropped" });
    await holds(SKELETON);
    assert.equal(await asked(), 1);
    await app.run(`window.__line.open()`);
    await app.until(DRAWN, 15_000);
    assert.equal(await asked(), 2, "read again on the next line");

    // The line opens again while the read is still out, then the read fails: read on the new line at once.
    await open({ next: "held", then: "the line dropped" });
    await app.until(`window.__line.held.length === 1`, 10_000);
    await app.run(`window.__line.open()`);
    assert.equal(await asked(), 1, "the line's opening asks nothing while the read is out");
    await app.run(`window.__line.let()`);
    await app.until(DRAWN, 15_000);
    assert.equal(await asked(), 2, "read again on the line that opened meanwhile");
    assert.equal(await app.run(FAIL), false);

    // The engine's own `offline` while its status still said open (the status not yet in): the next line reads it.
    await open({ next: "offline" });
    await holds(SKELETON);
    await app.run(`window.__line.open()`);
    await app.until(DRAWN, 15_000);

    // The hub refuses: "The channels did not load", and Try again reads it again.
    await open({ next: "the catalog is not readable here" });
    await app.until(FAIL, 10_000);
    assert.equal(await app.run(`${WZ}.querySelector('.u-fail p').textContent`), "The channels did not load.");
    // A line opening again does not take the refusal back: it is the owner's to try again.
    await app.run(`window.__line.open()`);
    await wait(500);
    assert.equal(await app.run(FAIL), true, "the refusal stays until Try again");
    assert.equal(await asked(), 1);
    await app.run(`${WZ}.querySelector('.u-fail button').click()`);
    await app.until(DRAWN, 15_000);
    assert.equal(await asked(), 2);

    // Cold loads: each a new page whose line opens as it may. Watched from the page's start: the failure never
    // shows, even for a moment, and the services are drawn every time.
    await app.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `window.__uwSeen = { failed: false, line: null }; new MutationObserver(() => { const uw = document.querySelector('.uw'); if (!uw) return; if (window.__uwSeen.line === null) { try { window.__uwSeen.line = __pill.the().status.line; } catch { window.__uwSeen.line = 'none'; } } if (uw.querySelector('.u-fail')) window.__uwSeen.failed = true; }).observe(document, { subtree: true, childList: true });`,
    });
    const lines = {};
    for (let i = 0; i < LOADS; i++) {
      const mode = i % 2 ? "?mode=paper" : "";
      const route = i % 3 === 2 ? "#/assistant/lines/add-imessage" : "#/assistant/lines/add";
      await app.send("Page.navigate", { url: "about:blank" });
      await wait(150);
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode}${route}` });
      const drawn = route.endsWith("imessage") ? `(${WZ}?.querySelectorAll('.uw-pic-mask').length ?? 0) >= 3` : DRAWN;
      await app.until(`${drawn} || ${FAIL}`, 45_000).catch(async (e) => {
        throw new Error(`load ${i + 1} (${route}): ${e.message}\n${await app.run(`(document.body?.innerText ?? '').replace(/\\s+/g, ' ').slice(0, 300)`).catch(() => "")}`);
      });
      const seen = await app.run(`window.__uwSeen`);
      lines[seen.line] = (lines[seen.line] ?? 0) + 1;
      assert.equal(seen.failed, false, `load ${i + 1} (${route}): the wizard showed "The channels did not load" (its line was ${seen.line} as it opened)`);
    }
    console.log(`cold loads: ${LOADS}; the line as the wizard opened: ${J(lines)}`);
  } finally {
    await app.close();
  }
});
