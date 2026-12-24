// Open on against a real hub (waves/active #27865, P1-3): Settings, General, This device. Opening the row's menu draws
// it (never "This page did not open."), choosing Inbox or a project keeps it on the device, and a cold start on no
// address of its own (`/`, `#/`) opens there. Nothing stood in: the demo's hub, its node and the lean seed.
// CHROME=… node --test test/in-app-open-on.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const errors = (app) => app.said.filter((s) => s.level === "error").map((s) => s.text.slice(0, 400));

async function general(app) {
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/#/settings/general` });
  await app.until(`!!document.querySelector('.oo-pill')`, 30_000);
}

/** Opens the Open on menu and picks the choice whose name starts with `name`. */
async function choose(app, name) {
  await app.run(`document.querySelector('.oo-pill').scrollIntoView({ block: 'center' }); document.querySelector('.oo-pill').click(); true`);
  await app.until(`!!document.querySelector('.oo-menu .u-menu-i') || !!document.querySelector('.us-none')`, 10_000);
  const broke = await app.run(`document.querySelector('.us-none')?.textContent ?? null`);
  assert.equal(broke, null, `the page broke as the menu opened: ${J(errors(app))}`);
  const items = await app.run(`[...document.querySelectorAll('.oo-menu .u-menu-i .u-menu-l')].map((e) => e.firstChild?.textContent?.trim())`);
  assert.ok(items.includes("Home") && items.includes("Inbox"), `the menu lists ${J(items)}`);
  const at = items.findIndex((t) => t?.startsWith(name));
  assert.ok(at >= 0, `${name} among ${J(items)}`);
  await app.run(`[...document.querySelectorAll('.oo-menu .u-menu-i')][${at}].click(); true`);
  await app.until(`!document.querySelector('.oo-menu')`, 5_000).catch(() => {});
  await wait(200);
}

/** A cold start on no address of its own: the page loaded again at `/`. */
async function coldStart(app) {
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/` });
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col')`, 30_000);
}

test("Open on: the menu opens on a real hub, a choice is kept on the device, and a cold start opens there", async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, listen: true, signal: t.signal });
  try {
    const project = app.world.projects?.[0];
    await general(app);
    await choose(app, "Inbox");
    assert.deepEqual(JSON.parse(await app.run(`localStorage.getItem('pill.open_on')`)), { kind: "inbox" }, "kept on this device");
    assert.match(await app.run(`document.querySelector('.oo-pill').textContent`), /Inbox/, "the pill names it");
    await coldStart(app);
    await app.until(`location.hash === '#/inbox'`, 15_000).catch(async () => assert.fail(`opened at ${await app.run("location.hash")}, not the Inbox`));

    // A project: waits for the device's projects, then opens it.
    if (project) {
      await general(app);
      await app.run(`document.querySelector('.oo-pill').click(); true`);
      await app.until(`!!document.querySelector('.oo-menu .u-menu-i')`, 10_000);
      const items = await app.run(`[...document.querySelectorAll('.oo-menu .u-menu-i .u-menu-l')].map((e) => e.firstChild?.textContent?.trim())`);
      // The projects come last, after Home, New thread, Inbox (and the assistant, with In-app on).
      const pick = items[items.length - 1];
      await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
      await wait(300);
      await choose(app, pick);
      const kept = JSON.parse(await app.run(`localStorage.getItem('pill.open_on')`));
      assert.equal(kept.kind, "project", J(kept));
      await coldStart(app);
      await app.until(`location.hash.startsWith('#/p/${kept.projectId}')`, 15_000).catch(async () => assert.fail(`opened at ${await app.run("location.hash")}, not ${kept.projectId}`));
    }

    // Home again keeps nothing; and an address of its own always wins over Open on.
    await general(app);
    await choose(app, "Home");
    assert.equal(await app.run(`localStorage.getItem('pill.open_on')`), null);
    await app.run(`localStorage.setItem('pill.open_on', ${J(J({ kind: "inbox" }))}); true`);
    await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/#/settings/general` });
    await app.until(`!!document.querySelector('.oo-pill')`, 30_000);
    await wait(1500);
    assert.equal(await app.run("location.hash"), "#/settings/general", "a start at an address of its own stays there");
    const bad = errors(app).filter((e) => !/favicon|net::ERR/.test(e));
    assert.deepEqual(bad, [], "nothing thrown");
  } finally {
    await app.close();
  }
});
