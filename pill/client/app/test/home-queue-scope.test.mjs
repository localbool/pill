// Home's Working now lists every project's threads, so its Queue opens on every project's (All projects on), never on
// Home's own alone, which may well read "Nothing running". A project's Working now opens that project's Queue, which has
// no such switch. On a desktop, a tablet and a phone (whose Home overview is a screen of its own, `#/overview`).

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const live = !!process.env.CHROME && existsSync(HUB);
const J = JSON.stringify;
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);

const MORE = `document.querySelector('section[aria-labelledby="gl-now"] .gl-more')`;
const SWITCH = `document.querySelector('.main [aria-labelledby="q-all-l"]')`;
const ON = `(${SWITCH}?.getAttribute('aria-checked') ?? String(${SWITCH}?.checked)) === 'true'`;

for (const [name, width, height] of [["desktop", 1440, 900], ["tablet", 834, 1194], ["phone", 390, 844]]) {
  test(`Home's Working now opens every project's Queue, a project's its own: ${name}`, { skip: !live && "needs CHROME and a built pill-hub" }, async (t) => {
    const app = await openApp({ width, height, signal: t.signal });
    try {
      const busy = rows(app.hub, "thread").find((t) => t.state === "running" && t.project);
      assert.ok(busy, "the demo has a project's thread at work");
      await app.run(`__pill.go({ project: null, screen: { kind: ${J(name === "phone" ? "overview" : "none")} } })`);
      await app.until(`!!${MORE}`, 20_000);
      if (process.env.SPLIT_SHOTS) writeFileSync(`${process.env.SPLIT_SHOTS}/home-working-now-${name}.png`, Buffer.from((await app.send("Page.captureScreenshot", { format: "png" })).data, "base64"));
      await app.run(`${MORE}.click()`);
      await app.until(`/\\/queue$/.test(location.hash) && !location.hash.includes('/p/') && !!${SWITCH}`, 10_000);
      assert.equal(await app.run(ON), true, "All projects is on");
      await app.until(`[...document.querySelectorAll('.main .qrn .qo')].length > 0`, 10_000);
      if (process.env.SPLIT_SHOTS) writeFileSync(`${process.env.SPLIT_SHOTS}/home-queue-${name}.png`, Buffer.from((await app.send("Page.captureScreenshot", { format: "png" })).data, "base64"));
      // A project's own: its Queue, with no switch to be on.
      await app.run(`__pill.go({ project: ${J(busy.project)}, screen: { kind: "overview" } })`);
      await app.until(`!!${MORE}`, 20_000);
      await app.run(`${MORE}.click()`);
      await app.until(`location.hash.includes(${J(busy.project)}) && /\\/queue$/.test(location.hash) && !!document.querySelector('.main .q-sec') && !${SWITCH}`, 10_000);
    } finally {
      await app.close();
    }
  });
}
