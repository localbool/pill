// Where the focus goes in the integrations' setup sheets as the hub's answer takes away the control that has it, in a
// real browser: on to the button that comes next, never left on the sheet's own box. ui-sdk 0.1.0-beta.26 puts the focus
// on an open window's box from a timer once the focused control goes, so a check made a frame later may find that box as
// easily as the page: whichever of the two comes first is Chrome's to say, so each is run many times, with the page at
// rest and with something on it moving. The sheets are the app's own (test/fixtures/setup-focus-lab), the hub stood in.
//
//   CHROME=/path/to/chrome node --test test/integrations-setup-focus-browser.test.mjs   (FOCUS_RUNS: how many, 16)

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { freePort } from "./browser.mjs";
import { labServer } from "./integration-health-lab.mjs";
import { launchBrowser } from "./playwright-launch.mjs";

const RUNS = Number(process.env.FOCUS_RUNS) || 16;
const CHANGES = [
  { what: "fails", says: "a sign-in fails", to: "primary" },
  { what: "goes", says: "the machine that keeps it goes", to: "primary" },
  { what: "row", says: "a pairing row turns over", to: "copy link" },
];

let server;
let browser;
let page;
const errors = [];

before(async () => {
  const port = await freePort();
  server = await labServer({ port });
  await server.listen();
  browser = await launchBrowser();
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${port}/test/fixtures/setup-focus-lab/index.html`);
  await page.waitForFunction(() => !!globalThis.__focusLab, null, { timeout: 60_000 });
});

after(async () => {
  await browser?.close();
  await server?.close();
});

/** Where the focus ended, by how often, over `n` runs: every other one with something moving on the page. */
async function tally(what, on, n) {
  const got = {};
  for (let i = 0; i < n; i++) {
    const at = await page.evaluate(([w, o, busy]) => globalThis.__focusLab.run(w, o, busy), [what, on, i % 2 === 1]);
    got[at] = (got[at] ?? 0) + 1;
  }
  console.log(`${what}, focus on ${on}: ${JSON.stringify(got)}`);
  return got;
}

for (const { what, says, to } of CHANGES) {
  test(`${says}, taking the focused control with it: the focus is on the next button, never the sheet's box`, async () => {
    assert.deepEqual(await tally(what, "goes", RUNS), { [to]: RUNS });
  });
  test(`${says} with the focus on the sheet's box: handed on just the same`, async () => {
    assert.deepEqual(await tally(what, "box", 2), { [to]: 2 });
  });
  test(`${says} with the focus on a control that stays: left where the member put it`, async () => {
    assert.deepEqual(await tally(what, "close", 2), { close: 2 });
  });
}

// Safari focuses no button a mouse presses: "Copy link" pressed there leaves the focus on the sheet's box.
test("the link comes with the store's button still there: \"Copy link\" has the next press, never the store", async () => {
  assert.deepEqual(await tally("link", "box", RUNS), { "copy link": RUNS });
  assert.deepEqual(await tally("link", "stays", 2), { "copy link": 2 });
  assert.deepEqual(await tally("link", "close", 2), { close: 2 });
});

test("nothing thrown on the way", () => assert.deepEqual(errors, []));
