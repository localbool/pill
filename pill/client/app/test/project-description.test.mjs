// HM-10 in a project's settings (Settings 13, "Project"): its Description row, in a real Chrome on a real hub.
//
//   1. Not set: the row under Name says so at its end; its sheet's one field asks what the project covers and why.
//   2. Saved: a line break typed or pasted is a space, Enter saves, the hub keeps it trimmed, and the row says it
//      under its name.
//   3. Over 300 characters: said under the field, nothing sent, the sheet stays.
//   4. Saved empty: cleared (`project.set_description` without one), and the row says Not set again.
//   Each time the sheet closes the focus is back on the row (one button, set or not).
//   5. Opened and saved unedited, nothing is sent: a description its Hive changed meanwhile is kept.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(HERE, "../../../target/release/pill-hub");
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const hubCli = (hub, args) =>
  new Promise((done) => {
    execFile(HUB, [...args, "--data", hub], { maxBuffer: 64 << 20 }, (err, stdout, stderr) => {
      try {
        done(JSON.parse(String(stdout)));
      } catch {
        done({ ok: false, error: String(stderr || err?.message || "").slice(0, 400) });
      }
    });
  });
const hubRows = async (hub, kind) => {
  const out = await hubCli(hub, ["get", "rows", J({ kind })]);
  return Array.isArray(out?.result) ? out.result.map((r) => r.row) : [];
};
const settle = async (check, ms = 15_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return true;
    await sleep(150);
  }
  return false;
};

const ROW = `[...document.querySelectorAll('.pjp .pjr')].find((r) => r.querySelector('.pjr-n')?.textContent.trim() === 'Description')`;
const SHEET = `[...document.querySelectorAll('.u-sheet')].find((s) => s.querySelector('.u-sheet-h > :first-child')?.textContent.trim() === 'Description')`;
const FIELD = `${SHEET}?.querySelector('textarea.u-input')`;
const SAVE = `[...${SHEET}.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Save')`;
const typeIn = (value) => `(() => { const i = ${FIELD}; i.focus(); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(i, ${J(value)}); i.dispatchEvent(new Event('input', { bubbles: true })); })()`;
const enter = `(() => { const i = ${FIELD}; i.focus(); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); })()`;

let app;
let project;

// The app outlives `before`, whose own `t.signal` node:test never aborts, not even as the hook times out: the launch takes
// this one, aborted by `after`, which runs even then (browser-launch-cleanup.test.mjs).
const stop = new AbortController();
before(async () => {
  app = await openApp({ width: 1440, height: 900, signal: stop.signal });
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && __pill.the().status.caughtUp`, 60_000);
  project = `prj_${"0123456789ABCDEFGHJKMNPQRSTVWXYZ".repeat(2).slice(3, 29)}`;
  await hubCli(app.hub, ["cmd", "project.create", J({ id: project, name: "Harbor guides" })]);
  assert.ok(await settle(async () => (await hubRows(app.hub, "project")).some((p) => p.id === project)), "the project is made");
  await app.run(`location.hash = ${J(`#/settings/projects/${project}`)}`);
  await app.until(`!!document.querySelector('.pjp #pj-p') && !!${ROW}`, 20_000);
});

after(async () => {
  await app?.close();
  stop.abort();
});

const description = async () => (await hubRows(app.hub, "project")).find((p) => p.id === project)?.description;

test("1: not set, the row under Name says so; its sheet asks what the project covers and why", async () => {
  const row = await app.run(`(() => { const r = ${ROW}; const names = [...document.querySelectorAll('.pjp .pjr-n')].map((n) => n.textContent.trim()); return { value: r.querySelector('.pjv')?.textContent.trim(), label: r.getAttribute('aria-label'), popup: r.getAttribute('aria-haspopup'), after: names[names.indexOf('Description') - 1] }; })()`);
  assert.deepEqual(row, { value: "Not set", label: "Description, Not set", popup: "dialog", after: "Name" });
  await app.run(`${ROW}.click()`);
  const sheet = await app.until(`(() => { const f = ${FIELD}; return f ? { focus: document.activeElement === f, value: f.value, placeholder: f.placeholder, hint: ${SHEET}.querySelector('.u-field-h')?.textContent.trim(), label: ${SHEET}.querySelector('.u-field > label')?.textContent.trim() } : null; })()`, 10_000);
  assert.deepEqual(sheet, { focus: true, value: "", placeholder: "What this project covers", hint: "Other projects read this to know when to work with this one.", label: "Description" });
});

test("2: a line break is a space, Enter saves it trimmed, and the row says it under its name", async () => {
  await app.run(typeIn("  Writes and ships\nthe harbor guides  "));
  assert.equal(await app.run(`${FIELD}.value`), "  Writes and ships the harbor guides  ", "one line as typed");
  await app.run(enter);
  await app.until(`!${SHEET}`, 10_000);
  assert.ok(await settle(async () => (await description()) === "Writes and ships the harbor guides"), `kept: ${J(await description())}`);
  // Not set to set: the same button, and the focus back on it.
  assert.ok(await settle(() => app.run(`!!${ROW}?.querySelector('.pjr-s') && document.activeElement === ${ROW}`), 5_000), `focus: ${await app.run(`document.activeElement?.outerHTML?.slice(0, 160)`)}`);
  const row = await app.until(`(() => { const r = ${ROW}; const s = r?.querySelector('.pjr-s')?.textContent.trim(); return s ? { s, label: r.getAttribute('aria-label'), value: !!r.querySelector('.pjv') } : null; })()`, 10_000);
  assert.deepEqual(row, { s: "Writes and ships the harbor guides", label: "Description, Writes and ships the harbor guides", value: false });
});

test("3: over 300 characters it is said under the field and nothing is sent", async () => {
  await app.run(`${ROW}.click()`);
  await app.until(`${FIELD}?.value === "Writes and ships the harbor guides"`, 10_000);
  await app.run(typeIn("y".repeat(301)));
  await app.run(`${SAVE}.click()`);
  const said = await app.until(`${SHEET}?.querySelector('.u-field[data-state=error] .u-field-h[role=alert]')?.textContent.trim() || null`, 5_000);
  assert.equal(said, "At most 300 characters (301).");
  await sleep(400);
  assert.equal(await app.run(`!!${SHEET}`), true, "the sheet stays");
  assert.equal(await description(), "Writes and ships the harbor guides", "nothing sent");
  await app.run(typeIn("y".repeat(300)));
  assert.equal(await app.run(`!!${SHEET}.querySelector('.u-field[data-state=error]')`), false, "typing again takes the fault away");
});

test("4: saved empty, it is cleared, and the row says Not set again", async () => {
  await app.run(typeIn("   "));
  await app.run(`${SAVE}.click()`);
  await app.until(`!${SHEET}`, 10_000);
  assert.ok(await settle(async () => (await description()) === undefined || (await description()) === null), `cleared: ${J(await description())}`);
  await app.until(`${ROW}?.querySelector('.pjv')?.textContent.trim() === 'Not set'`, 10_000);
  // Set to Not set: the focus back on the row, never on Name.
  assert.ok(await settle(() => app.run(`document.activeElement === ${ROW}`), 5_000), `focus: ${await app.run(`document.activeElement?.outerHTML?.slice(0, 160)`)}`);
});

test("5: opened and saved as it was, nothing is sent: a description changed meanwhile is kept", async () => {
  await hubCli(app.hub, ["cmd", "project.set_description", J({ project, description: "Kept by the member" })]);
  await app.until(`${ROW}?.querySelector('.pjr-s')?.textContent.trim() === 'Kept by the member'`, 10_000);
  await app.run(`${ROW}.click()`);
  await app.until(`${FIELD}?.value === "Kept by the member"`, 10_000);
  // Its Hive changes it while the sheet is open.
  await hubCli(app.hub, ["cmd", "project.set_description", J({ project, description: "Changed by its Hive" })]);
  assert.ok(await settle(async () => (await description()) === "Changed by its Hive"));
  await app.run(`${SAVE}.click()`);
  await app.until(`!${SHEET}`, 10_000);
  await sleep(600);
  assert.equal(await description(), "Changed by its Hive", "an unedited Save puts nothing back");
});
