// The Attach window a deliverable's note opens, the app's own (attach/RefPicker.tsx) and as the app gets it: from a file
// of its own, fetched on the first press of the paperclip (`later`, noteAttachRegistry.tsx), here held back so the press
// comes first. It opens once its file is in, with the keyboard in its search and as large as it opens ever after; Escape
// gives the focus back to the paperclip; what is picked is a chip on the note and goes with it; and a note gone before
// the file came opens nothing and throws nothing. On a desktop and at a phone's width. The page is
// test/fixtures/note-attach-lab, the hub stood in. Everything else a note carries, with a stand-in for this window:
// deliverables-note-attach-browser.test.mjs.
//
//   CHROME=/path/to/chrome node --test test/deliverables-note-attach-window-browser.test.mjs

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { freePort } from "./browser.mjs";
import { labServer } from "./integration-health-lab.mjs";
import { launchBrowser } from "./playwright-launch.mjs";

const TASK = { kind: "item", id: "itm_01ARZ3NDEKTSV4RRFFQ69G5FB1", title: "Reconcile the ledger totals" };
const SIZES = [
  { name: "desktop", viewport: { width: 1440, height: 900 } },
  { name: "phone", viewport: { width: 390, height: 844 } },
];
const CLIP = ".dlv-notes-field .dlv-att-clip";
const WINDOW = ".rfw [role=dialog]";
const SEARCH = `${WINDOW} input[aria-label]:not([type=file])`;

let server;
let browser;
let base;

before(async () => {
  const port = await freePort();
  server = await labServer({ port });
  await server.listen();
  browser = await launchBrowser();
  base = `http://127.0.0.1:${port}/test/fixtures/note-attach-lab/index.html`;
});

after(async () => {
  await browser?.close();
  await server?.close();
});

/**
 * A page of its own (the window's file is fetched once a page), Notes open and the window's file held back: `asked`, once
 * the page has asked for it; `release`, to let it come; `errors`, all the page threw or logged as one.
 */
async function open(t, viewport) {
  const page = await browser.newPage({ viewport });
  t.after(() => page.close());
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  let release;
  let said;
  const held = new Promise((r) => (release = r));
  const asked = new Promise((r) => (said = r));
  await page.route(/\/src\/attach\/RefPicker\.tsx(\?|$)/, async (route) => {
    said();
    await held;
    await route.continue();
  });
  await page.goto(base);
  await page.waitForFunction(() => !!globalThis.__attachLab, null, { timeout: 60_000 });
  await page.evaluate(() => globalThis.__attachLab.mount());
  await page.waitForSelector(CLIP);
  return { page, errors, asked, release };
}

/** The window at rest: its box, once it has stopped moving. */
async function restingBox(page) {
  await page.waitForSelector(WINDOW);
  await page.evaluate(async (sel) => {
    await Promise.all(document.querySelector(sel).getAnimations({ subtree: true }).filter((a) => a.effect?.getComputedTiming().endTime !== Infinity).map((a) => a.finished.catch(() => {})));
  }, WINDOW);
  return page.locator(WINDOW).boundingBox();
}
const searchFocused = (page) => page.waitForFunction((sel) => document.activeElement === document.querySelector(sel), SEARCH);

for (const { name, viewport } of SIZES) {
  test(`${name}: pressed before its file is in, the window opens as it comes, the keyboard in its search; Escape gives the focus back to the paperclip`, async (t) => {
    const { page, errors, asked, release } = await open(t, viewport);
    await page.click(CLIP);
    await asked;
    assert.equal(await page.locator(".rfw").count(), 0, "nothing stands in for it");
    release();
    const first = await restingBox(page);
    await searchFocused(page);
    await page.keyboard.press("Escape");
    await page.waitForSelector(WINDOW, { state: "detached" });
    await page.waitForFunction((sel) => document.activeElement === document.querySelector(sel), CLIP);
    // Its file in, the same press opens the same window.
    await page.click(CLIP);
    assert.deepEqual(await restingBox(page), first, "as large, and in the same place");
    await searchFocused(page);
    assert.deepEqual(errors, []);
  });

  test(`${name}: found by its name and picked with the keyboard, a task is a chip on the note and goes with it`, async (t) => {
    const { page, errors, release } = await open(t, viewport);
    release();
    await page.click(CLIP);
    await searchFocused(page);
    await page.keyboard.type("ledger");
    await page.waitForFunction((sel) => document.querySelectorAll(`${sel} [role=option]`).length === 1, WINDOW);
    await page.keyboard.press("Enter");
    await page.waitForSelector(WINDOW, { state: "detached" });
    const chip = page.locator(`.dlv-notes-field .dlv-att-ref[data-ref="${TASK.id}"]`);
    await chip.waitFor();
    assert.equal(await chip.locator(".dlv-att-nm").innerText(), TASK.title);
    await page.click(".dlv-notes-field button[type=submit]");
    await page.waitForFunction(() => globalThis.__attachLab.sent.length > 0);
    const [note] = await page.evaluate(() => globalThis.__attachLab.sent);
    assert.equal(note.name, "deliverable.note_add");
    assert.deepEqual(note.args.refs.map((r) => [r.kind, r.id]), [[TASK.kind, TASK.id]]);
    assert.deepEqual(errors, []);
  });

  test(`${name}: the note gone before the window's file came: nothing opens, nothing is thrown`, async (t) => {
    const { page, errors, asked, release } = await open(t, viewport);
    await page.click(CLIP);
    await asked;
    await page.evaluate(() => globalThis.__attachLab.unmount());
    assert.equal(await page.locator(CLIP).count(), 0);
    const came = page.waitForResponse(/\/src\/attach\/RefPicker\.tsx/);
    release();
    await (await came).finished();
    // Run, and all it sets off after: the same module, asked for again, is in only once the first has run.
    await page.evaluate(() => import("/src/attach/RefPicker.tsx").then(() => new Promise((r) => setTimeout(r, 300))));
    assert.equal(await page.locator(".rfw, [role=dialog]").count(), 0);
    assert.deepEqual(errors, []);
  });
}
