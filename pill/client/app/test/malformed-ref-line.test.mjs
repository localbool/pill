// A thread id the hub cannot read (a stale draft's reference, `thr_bad`) once dropped the whole line: the chip's row was
// asked for by id, the hub could not read the frame and closed the line, and on every welcome the same id was asked for
// again, about four times a second, failing every other read and send on the device. Against a real hub: the reference
// is put on Home's composer, and the line stays open, reads go on, and nothing is dialled again.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";

const step = (what) => console.log(`step: ${what}`);

test("a reference to a thread id the hub cannot read on Home's composer never drops the line", async (t) => {
  // Threads of its own, so a good id is always there to read beside the bad one.
  const app = await openApp({ threads: 3, signal: t.signal });
  try {
    await app.until(`typeof __pill !== 'undefined' && __pill.the().status.line === 'open' && __pill.the().status.caughtUp`, 45_000);
    await app.run(`(location.hash = '#/', true)`);
    await app.until(`!!document.querySelector('#msg')`, 15_000);
    // Every state the line is in from here on, as the page hears it.
    await app.run(`(() => {
      window.__lines = [];
      window.__lineStop = __pill.the().onStatus((s) => { if (window.__lines.at(-1) !== s.line) window.__lines.push(s.line); });
      return true;
    })()`);

    step("a bad thread reference on Home's composer");
    await app.run(`__pill.canvas.addRef('new:home', { kind: 'thread', id: 'thr_bad', title: 'x' })`);
    await app.until(`__pill.canvas.refs('new:home').then((r) => r.some((x) => x.id === 'thr_bad'))`, 10_000);
    // Long enough for a dozen of the old reconnect loops (one every ~250-350 ms).
    await new Promise((r) => setTimeout(r, 4_000));
    const lines = await app.run(`window.__lines`);
    assert.ok(lines.every((l) => l === "open"), `the line left open: ${JSON.stringify(lines)}`);
    assert.equal(await app.run(`__pill.the().status.line`), "open");

    step("reads naming the bad id answer on the device; reads of good ids still go to the hub");
    assert.deepEqual(await app.run(`__pill.the().fetchThreads(['thr_bad', 'thr_ZZZZZZZZZZZZZZZZZZZZZZZZZZ'])`), []);
    assert.match(await app.run(`__pill.the().detail('thr_bad', 1).then(() => 'answered', (e) => String(e?.message ?? e))`), /invalid id/);
    // An unrelated read answers, and a good id read beside the bad one comes back alone.
    const page = await app.run(`__pill.the().threadsPage({ limit: 5 }).then((p) => ({ ids: p.rows.filter((r) => r.kind === 'thread').map((r) => r.row.id) }), (e) => ({ failed: String(e?.message ?? e) }))`);
    assert.ok(page.ids, `a page of threads failed: ${page.failed}`);
    assert.ok(page.ids.length > 0, "the hub's threads are paged: a good id to read");
    const got = await app.run(`__pill.the().fetchThreads(['thr_bad', ${JSON.stringify(page.ids[0])}]).then((rows) => rows.map((r) => r.id))`);
    assert.deepEqual(got, [page.ids[0]], "the good id read, the bad one left out");

    const after = await app.run(`window.__lines`);
    assert.ok(after.every((l) => l === "open"), `the line left open: ${JSON.stringify(after)}`);
    await app.run(`(window.__lineStop?.(), true)`);
  } finally {
    await app.close();
  }
});
