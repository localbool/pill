// `[Deliverables Inline Editing]` (waves/active #26809) on the real demo hub, in a real headless Chrome: a "File Format
// Showcase" thread holding "Regional orders.csv", "Launch plan.md" and "pricing.ts", each opened as the app opens it
// (beside the thread from the thread's More, or Expanded), edited with real mouse and keyboard input, saved by the hub
// as the member's held revision (the bytes checked by their sha256), offered back as "Your edits (rev 1 → 2)" and sent
// with "Send updates to thread" (the hub then offers them no more).
//
// `INLINE_EDIT_SHOTS=<folder>` also keeps the app's own pictures for the 4-layer UI gate's layer 3: the thread with the
// CSV beside it after an edit (the tray showing), on a desktop 1440×900 and on an iPad in landscape 1376×1032 under a
// finger, each in Dark and Light.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, hubRead, registerKept, rows } from "./deliverables-seed.mjs";
import { ORDERS, PLAN, PRICING } from "./deliverables-inline-edit-fixtures.mjs";

const J = JSON.stringify;
const SHOTS = process.env.INLINE_EDIT_SHOTS || "";
const step = (what) => console.log(`step: ${what}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (s) => createHash("sha256").update(Buffer.from(s, "utf8")).digest("hex");

/** The showcase thread and its three files, kept by the hub, one revision each. */
function seedShowcase(hub) {
  const project = rows(hub, "project")[0]?.id ?? null;
  const title = `File Format Showcase ${Date.now().toString(36)}`;
  cmd(hub, "thread.create", { ...(project ? { project } : { project: null }), title, harness: "claude-code" });
  const thread = rows(hub, "thread").find((t) => t.title === title)?.id;
  assert.ok(thread, "the thread was made");
  const add = (name, mime, text) => registerKept(hub, { project, thread, name, mime, bytes: Buffer.from(text, "utf8") });
  return { project, thread, csv: add("Regional orders.csv", "text/csv", ORDERS), md: add("Launch plan.md", "text/markdown", PLAN), ts: add("pricing.ts", "text/typescript", PRICING) };
}

/** The hub's head revision of a file: its number and its bytes' sha256. */
const head = (hub, deliverable) => {
  const d = hubRead(hub, "deliverables.get", { deliverable });
  return { seq: d?.head?.seq ?? null, sha256: d?.head?.sha256 ?? null };
};

/** Real input over CDP, at the middle of the first element `sel` matches. */
function input(app) {
  const mid = (sel) =>
    app.until(`(() => { const e = document.querySelector(${J(sel)}); if (!e) return null; e.scrollIntoView({ block: "nearest", inline: "nearest" }); const r = e.getBoundingClientRect(); return r.width > 0 ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; })()`, 20_000);
  return {
    async click(sel, count = 1) {
      const { x, y } = await mid(sel);
      await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
      for (let i = 1; i <= count; i++) {
        await app.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: i });
        await app.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: i });
      }
    },
    async tap(sel) {
      const { x, y } = await mid(sel);
      await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await sleep(80);
    },
    type: (text) => app.send("Input.insertText", { text }),
    async key(k, mods = 0) {
      const codes = { Enter: 13, Tab: 9, Escape: 27 };
      const vk = codes[k] ?? k.toUpperCase().charCodeAt(0);
      await app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: k, code: k.length === 1 ? `Key${k.toUpperCase()}` : k, windowsVirtualKeyCode: vk, modifiers: mods });
      await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, windowsVirtualKeyCode: vk, modifiers: mods });
    },
  };
}

const PANEL = ".th > .dlp section.dlv";
const FULL = ".main section.dlv";
const q = (scope, sel) => `document.querySelector(${J(`${scope} ${sel}`)})`;
const text = (scope, sel) => `((${q(scope, sel)})?.textContent ?? "").replace(/\\s+/g, " ").trim()`;

async function openThread(app, w) {
  await app.run(`__pill.go({ project: ${J(w.project)}, screen: { kind: "thread", id: ${J(w.thread)} } })`);
  await app.until(`!!document.querySelector('.th .thh [aria-label=More]')`, 30_000);
}

/** The thread's More, then the file by name: beside the thread on a desktop or a landscape iPad. */
async function openBeside(app, name) {
  await app.run(`document.querySelector('.th .thh [aria-label=More]').click()`);
  await app.until(`[...document.querySelectorAll('[data-slot=menu-content]:popover-open .dlmi')].some((m) => m.textContent.includes(${J(name)}))`, 15_000);
  await app.run(`[...document.querySelectorAll('[data-slot=menu-content]:popover-open .dlmi')].find((m) => m.textContent.includes(${J(name)})).click()`);
  await app.until(`!!document.querySelector(${J(PANEL)})`, 20_000);
}

test("on the real hub: CSV beside the thread and Expanded, Markdown and code, edited, saved as held revisions, sent back", async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  const io = input(app);
  try {
    await app.listen();
    const w = seedShowcase(app.hub);
    console.log(`seeded ${J(w)}`);

    step("CSV beside the thread: a cell double-clicked, typed, Return; saved by itself as rev 2");
    await openThread(app, w);
    await openBeside(app, "Regional orders.csv");
    await app.until(`!!${q(PANEL, ".dla-grid-row")}`, 30_000);
    await io.click(`${PANEL} .dla-grid-row:nth-child(2) [aria-colindex="6"]`);
    await app.until(`${text(PANEL, ".dla-cellbar-at")} === "E3 Units"`);
    await io.click(`${PANEL} .dla-grid-row:nth-child(2) [aria-colindex="6"]`, 2);
    await app.until(`!!${q(PANEL, "textarea.dla-grid-in")}`);
    await app.run(`(${q(PANEL, "textarea.dla-grid-in")}.select(), true)`);
    await io.type("64");
    await io.key("Enter");
    const csv1 = ORDERS.split("\r\n");
    csv1[2] = csv1[2].split(",").map((v, i) => (i === 4 ? "64" : v)).join(",");
    const want1 = csv1.join("\r\n");
    await app.until(`(${text(PANEL, ".dlv-tray-summary")}).startsWith("Your edits (rev 1 → 2)")`, 30_000);
    assert.deepEqual(head(app.hub, w.csv), { seq: 2, sha256: sha(want1) }, "the hub holds exactly the edited file");
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true });
      await app.shot(join(SHOTS, "app-desktop-thread-csv-beside-tray-dark.png"));
    }

    step("Send updates to thread: one batch, and the tray clears");
    await app.run(`[...document.querySelectorAll(${J(`${PANEL} .dlv-tray-foot button`)})].find((b) => (b.getAttribute("aria-label") ?? b.textContent).includes("Send updates to thread")).click()`);
    await app.until(`!${q(PANEL, ".dlv-tray-foot")}`, 30_000);

    step("CSV Expanded: a typed key on a chosen cell, Tab; Cmd/Ctrl+S; the steer foot offers the edits");
    await app.run(`__pill.go({ project: ${J(w.project)}, screen: { kind: "deliverable", id: ${J(w.csv)} } })`);
    await app.until(`!!${q(FULL, ".dla-grid-row")}`, 30_000);
    await io.click(`${FULL} .dla-grid-row:nth-child(1) [aria-colindex="3"]`);
    await io.key("Q");
    await app.until(`${q(FULL, "textarea.dla-grid-in")}?.value === "Q"`);
    await io.type("atar");
    await io.key("Tab");
    await io.key("s", 2);
    const csv2 = want1.split("\r\n");
    csv2[1] = csv2[1].replace(",Gulf,", ",Qatar,");
    await app.until(`/^Your edits \\(rev \\d → 3\\)/.test(${text(FULL, ".dlv-tray-summary")})`, 30_000);
    assert.deepEqual(head(app.hub, w.csv), { seq: 3, sha256: sha(csv2.join("\r\n")) });

    step("Markdown Expanded: Edit, typed, Preview shows it, saved with its CRLF");
    await app.run(`__pill.go({ project: ${J(w.project)}, screen: { kind: "deliverable", id: ${J(w.md)} } })`);
    await app.until(`!!${q(FULL, ".dla-md-body h1")}`, 30_000);
    await app.run(`[...document.querySelectorAll('.main section.dlv button')].find((b) => (b.getAttribute("aria-label") ?? b.textContent.trim()) === "Edit").click()`);
    await app.until(`!!${q(FULL, ".dla-ed-text")} && ${q(FULL, ".dla-ed-text")}.value.length > 0`);
    await app.run(`(() => { const t = ${q(FULL, ".dla-ed-text")}; const at = t.value.indexOf("## Owners"); t.focus(); t.setSelectionRange(at, at); return true; })()`);
    await io.type("## Budget\n\nHeld at 40,000.\n\n");
    await app.run(`[...document.querySelectorAll('.main section.dlv button')].find((b) => (b.getAttribute("aria-label") ?? b.textContent.trim()) === "Preview").click()`);
    await app.until(`[...document.querySelectorAll(${J(`${FULL} .dla-md-body h2`)})].some((h) => h.textContent.trim() === "Budget")`);
    await io.key("s", 2);
    const md = PLAN.replace("## Owners", "## Budget\r\n\r\nHeld at 40,000.\r\n\r\n## Owners");
    await app.until(`(${text(FULL, ".dlv-tray-summary")}).startsWith("Your edits (rev 1 → 2)")`, 30_000);
    assert.equal(head(app.hub, w.md).sha256, sha(md));

    step("code beside the thread: Edit, a line added, saved");
    await openThread(app, w);
    await openBeside(app, "pricing.ts");
    await app.until(`[...document.querySelectorAll(${J(`${PANEL} button`)})].some((b) => (b.getAttribute("aria-label") ?? b.textContent.trim()) === "Edit")`, 30_000);
    await app.run(`[...document.querySelectorAll(${J(`${PANEL} button`)})].find((b) => (b.getAttribute("aria-label") ?? b.textContent.trim()) === "Edit").click()`);
    await app.until(`!!${q(PANEL, ".dla-ed-gutter pre")}`);
    await app.run(`(() => { const t = ${q(PANEL, ".dla-ed-text")}; const at = t.value.indexOf("];"); t.focus(); t.setSelectionRange(at, at); return true; })()`);
    await io.type('  { name: "Scale", seats: 50, monthly: 399 },\n');
    const ts = PRICING.replace("];", '  { name: "Scale", seats: 50, monthly: 399 },\n];');
    await app.until(`(${text(PANEL, ".dlv-tray-summary")}).startsWith("Your edits (rev 1 → 2)")`, 30_000);
    assert.equal(head(app.hub, w.ts).sha256, sha(ts));
    const errors = app.said.filter((s) => s.level === "error").map((s) => s.text).filter((t) => !/favicon|ERR_ABORTED|Failed to load resource/.test(t));
    assert.deepEqual(errors, [], "the page said no error");
  } finally {
    await app.close();
  }
});

test("app pictures: the thread with the CSV beside it after an edit, desktop and iPad landscape under a finger, Dark and Light", { skip: !SHOTS }, async (t) => {
  mkdirSync(SHOTS, { recursive: true });
  for (const [device, width, height, finger] of [
    ["desktop", 1440, 900, false],
    ["ipad-landscape", 1376, 1032, true],
  ]) {
    for (const theme of ["dark", "light"]) {
      const app = await openApp({ width, height, hover: !finger, signal: t.signal });
      const io = input(app);
      try {
        if (finger) {
          await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
          await app.send("Emulation.setEmulatedMedia", { features: [{ name: "pointer", value: "coarse" }, { name: "any-pointer", value: "coarse" }, { name: "hover", value: "none" }, { name: "any-hover", value: "none" }] });
        }
        await app.run(`(localStorage.setItem("pill.theme", ${J(theme)}), true)`);
        await app.send("Page.reload", {});
        await sleep(500);
        await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
        const w = seedShowcase(app.hub);
        await openThread(app, w);
        await openBeside(app, "Regional orders.csv");
        await app.until(`!!${q(PANEL, ".dla-grid-row")}`, 30_000);
        const cell = `${PANEL} .dla-grid-row:nth-child(3) [aria-colindex="6"]`;
        if (finger) {
          await io.tap(cell);
          await io.tap(cell);
        } else await io.click(cell, 2);
        await app.until(`!!${q(PANEL, "textarea.dla-grid-in")}`);
        await app.run(`(${q(PANEL, "textarea.dla-grid-in")}.select(), true)`);
        await io.type("64");
        await sleep(300);
        await app.shot(join(SHOTS, `app-${device}-thread-csv-editing-${theme}.png`));
        await io.key("Enter");
        await app.until(`(${text(PANEL, ".dlv-tray-summary")}).startsWith("Your edits (rev 1 → 2)")`, 30_000);
        await io.click(`${PANEL} .dla-grid-row:nth-child(4) [aria-colindex="8"]`);
        await sleep(300);
        await app.shot(join(SHOTS, `app-${device}-thread-csv-tray-${theme}.png`));
      } finally {
        await app.close();
      }
    }
  }
});
