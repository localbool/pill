// The Office suite's one menu bar, measured in Chrome on the demo hub with the File Format Showcase seeded: what
// `office-menu-bars.test.mjs` holds to the letter in the three stylesheets, here to the pixel as it is drawn.
//
//   - The three bars measure alike, in Dark and in Light: the row, a word, where the row of tools starts under it,
//     and each state's fill. At rest a word has no plate; a pointer resting on it tints it; its menu open, it is
//     pressed with the strip's ring; Escape hands the keyboard back to it and the arrows move it on, tinted as a
//     pointer tints. Each state is told from the panel under the bar, and pressed from the tint.
//   - File's first word is `Download` (every edit saves itself), and a menu's groups part by a hairline and its room.
//   - The document's table picker (Insert › Table, and its tool in the strip) is a menu of sizes: the sizes picked and
//     the one aimed at are shades of the ink over the menu's own ground, stepping alike in Dark and in Light, and the
//     one aimed at, by a pointer or the keys, has no ring of its own (it once had a 2px one, and the sizes picked
//     could hardly be told from a Light menu). Its arrows move as a grid's: a row up or down, a column left or right.
//   - Enter after the arrows inserts the size the keys are on (not the one the pointer rests on); right to left, the
//     columns run the other way and the size aimed at moves the way the arrow points.
//   - Two files open at once (one Expanded, one in the Deliverable Overlay over it), each with its bar folded into
//     Menus under a finger: each Menus button drills into its own column and hands the keys to that column's lines,
//     never to the other file's (nor to another column of the same editor's still in the page, stood in for ahead of
//     it: a closed column leaves the page, so two are on it at once only while one is on its way out).
//
// Skipped where there is no built hub or no Chrome, as the other suites measured in a page are.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BAR, BARS, MAIN, MENU, PICKER, awayFromFiles, reloaded, still } from "./office-menu-bars-probe.mjs";

const J = JSON.stringify;
const HERE = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(HERE, "../../../target/release/pill-hub");
const ready = existsSync(HUB) && !!process.env.CHROME;
const skip = !ready && "needs target/release/pill-hub and CHROME";

/** How far apart two colours are, by their widest channel (0–255). */
const apart = (a, b) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));

test("in Chrome: the three bars measure alike at rest, under a pointer, on the keyboard and open, in Dark and in Light", { skip, timeout: 420_000 }, async (t) => {
  const { openApp } = await import("./browser.mjs");
  const { seedShowcase } = await import("../demo/deliverables-showcase.mjs");
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    const w = await seedShowcase(app.hub, { log: () => {} });
    const mouse = (type, x, y) => app.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: type === "mouseMoved" ? 0 : 1 });
    const key = (k, vk) => app.send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code: k, windowsVirtualKeyCode: vk }).then(() => app.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code: k, windowsVirtualKeyCode: vk }));
    const menuOpen = `[...document.querySelectorAll("[role=menu]")].some((m) => m.getClientRects().length > 0)`;
    for (const mode of ["dark", "light"]) {
      await app.run(`(localStorage.setItem("pill.theme", ${J(mode)}), true)`);
      await reloaded(app);
      const seen = [];
      for (const b of BARS) {
        const at = (what) => `${b.name}, ${mode}: ${what}`;
        // Each read waits for the bar to stand still in the state it is after (`still`): never a fixed pause.
        const bar = (what, ok = () => true, reads) => still(app, BAR(b), { ok: (v) => !!v && !!v.tools && v.at.length === 2 && ok(v.plates), scope: `${MAIN} ${b.bar}`, what: at(what), reads });
        const lit = (p) => p.fill[3] > 0;
        await awayFromFiles(app);
        await app.run(`__pill.go({ project: ${J(w.project)}, screen: { kind: "deliverable", id: ${J(w.files[b.kind].deliverable)} } })`);
        await app.until(`!!document.querySelector(${J(`${MAIN} ${b.bar} ${b.word}`)})`, 45_000);
        await app.run(`document.fonts.ready.then(() => true)`);
        await mouse("mouseMoved", 1200, 700);
        // The file just opened: its bar and strip laid out and its faces loaded, unmoved over eight frames.
        const rest = await bar("the bar as the file opens", () => true, 8);
        assert.ok(rest, at("the bar is drawn"));
        assert.deepEqual(rest.pointer, { hovers: true, coarse: false }, at("a mouse"));
        assert.equal(rest.paper, mode === "light", at("the mode asked for"));
        const [file, edit] = rest.at;

        // A pointer resting on Edit.
        await mouse("mouseMoved", edit.x, edit.y);
        const over = await bar("a pointer on Edit tints it", ([, e]) => lit(e));

        // File pressed: its menu open, the pointer then taken off the bar.
        await mouse("mouseMoved", file.x, file.y);
        await mouse("mousePressed", file.x, file.y);
        await mouse("mouseReleased", file.x, file.y);
        await app.until(menuOpen, 8_000);
        const menu = await still(app, MENU, { ok: (m) => !!m && m.items >= 1, scope: "[role=menu]", what: at("File's menu open") });
        await mouse("mouseMoved", 1200, 700);
        const open = await bar("File pressed, the pointer off the bar", ([f, e]) => f.open && !lit(e));

        // Escape hands the keyboard back to File; the right arrow takes it to Edit.
        await key("Escape", 27);
        await app.until(`!${menuOpen}`, 8_000);
        const back = await bar("Escape: the keyboard on File", ([f]) => f.keys && !f.open);
        await key("ArrowRight", 39);
        const keys = await bar("the right arrow: the keyboard on Edit", ([f, e]) => e.keys && !f.keys);
        await app.run(`(document.activeElement?.blur?.(), true)`);
        const after = await bar("the keyboard gone", ([f, e]) => !f.keys && !e.keys);

        const blank = { fill: [0, 0, 0, 0], ring: "none", open: false, keys: false };
        assert.deepEqual(rest.plates, [blank, blank], at("at rest a word has no plate"));
        assert.deepEqual(over.plates[0], blank, at("a pointer on Edit leaves File as it was"));
        assert.equal(over.plates[1].ring, "none", at("a tint, no ring, under a pointer"));
        assert.equal(open.plates[0].open, true, at("File's menu is open"));
        assert.equal(open.plates[0].ring, "none", at("pressed is a fill, never ringed"));
        assert.deepEqual(back.plates[0], { fill: over.plates[1].fill, ring: "none", open: false, keys: true }, at("Escape: the keyboard is on File, tinted as a pointer tints"));
        assert.deepEqual(keys.plates, [blank, { fill: over.plates[1].fill, ring: "none", open: false, keys: true }], at("the right arrow: the keyboard is on Edit, and File is at rest"));
        assert.deepEqual(after.plates, [blank, blank], at("the keyboard gone, both at rest"));
        // Each state is told from the panel under the bar, and pressed from the tint.
        const tint = over.plates[1].fill, press = open.plates[0].fill;
        assert.equal(rest.ground[3], 1, at(`the bar stands on a panel (${J(rest.ground)})`));
        assert.ok(tint[3] === 1 && apart(tint, rest.ground) >= 6, at(`the tint shows on the panel (${J(tint)} on ${J(rest.ground)})`));
        assert.ok(press[3] === 1 && apart(press, rest.ground) >= 12, at(`pressed shows on the panel (${J(press)} on ${J(rest.ground)})`));
        assert.ok(apart(press, tint) >= 3, at(`pressed is told from the tint (${J(press)}, ${J(tint)})`));

        assert.match(menu.first, /^Download/, at(`File's first word (${J(menu)})`));
        // A File of one group (Docs' and Slides' Download alone) has no hairline to measure; Sheets' parts its groups.
        if (menu.lines.length > 0) assert.equal(menu.gap, 9, at(`a menu's groups part by a hairline and its room (${J(menu)})`));
        assert.equal(menu.least, "232px", at(`a menu is at least 232px wide (${J(menu)})`));
        if (menu.tick !== null) assert.equal(menu.tick, 12, at(`a tick stands a menu line's 12px in, as Docs' do (${J(menu)})`));

        console.log(`# ${b.name} ${mode}: ${J({ row: rest.row, word: rest.word, tools: rest.tools, ground: rest.ground, tint, press, ring: open.plates[0].ring, menu })}`);
        seen.push({ name: b.name, same: { words: rest.words.slice(0, 2), ground: rest.ground, row: rest.row, word: rest.word, tools: rest.tools, tint, press, ring: open.plates[0].ring } });
      }
      // One bar: what Sheets measures, Docs and Slides measure.
      const [sheets, ...others] = seen;
      for (const o of others) assert.deepEqual(o.same, sheets.same, `${o.name} measures as Sheets does, ${mode}`);
      // And it is the bar that was drawn: the interface's size, the surface's pill, 28px in 30px.
      assert.deepEqual(sheets.same.words, ["File", "Edit"], mode);
      assert.deepEqual(sheets.same.row, { height: 30, gap: "0px", padding: "2px 8px 0px" }, mode);
      const { width, family, color, ...word } = sheets.same.word;
      assert.deepEqual(word, { height: 28, top: 2, ink: 18, next: 0, font: "500 13px/20px", spacing: "normal", radius: "999px", padding: "0px 10px", cursor: "pointer" }, mode);
      assert.deepEqual(sheets.same.tools, { top: 30, padding: "4px" }, mode);
    }
  } finally {
    await app.close();
  }
});

test("in Chrome: the document's table picker steps from the menu's ground to the sizes picked to the one aimed at, alike in Dark and in Light, with no ring", { skip, timeout: 300_000 }, async (t) => {
  const { openApp } = await import("./browser.mjs");
  const { seedShowcase } = await import("../demo/deliverables-showcase.mjs");
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    const w = await seedShowcase(app.hub, { log: () => {} });
    const mouse = (type, x, y) => app.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: type === "mouseMoved" ? 0 : 1 });
    const key = (k, vk) => app.send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code: k, windowsVirtualKeyCode: vk }).then(() => app.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code: k, windowsVirtualKeyCode: vk }));
    const middle = (sel) => app.run(`(() => { const e = document.querySelector(${J(sel)}); if (!e) return null; e.scrollIntoView({ inline: "nearest", block: "nearest" }); const r = e.getBoundingClientRect(); return r.width > 0 ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null; })()`);
    const steps = {};
    for (const mode of ["dark", "light"]) {
      const at = (what) => `${mode}: ${what}`;
      await app.run(`(localStorage.setItem("pill.theme", ${J(mode)}), true)`);
      await reloaded(app);
      await awayFromFiles(app);
      await app.run(`__pill.go({ project: ${J(w.project)}, screen: { kind: "deliverable", id: ${J(w.files.docx.deliverable)} } })`);
      const TOOL = `${MAIN} .dlv-office-tools [aria-label="Insert table"]`;
      await app.until(`!!document.querySelector(${J(TOOL)}) && !document.querySelector(${J(TOOL)}).disabled`, 45_000);
      await app.run(`document.fonts.ready.then(() => true)`);
      // Each read waits for the picker to stand still in the state it is after (`still`): never a fixed pause.
      const picker = (what, ok = () => true) => still(app, PICKER, { ok: (p) => !!p && ok(p), scope: ".dlv-docs-tablepick", what: at(what) });
      // The strip laid out where the tool will be pressed: its place unmoved over eight frames.
      const PLACE = `(() => { const e = document.querySelector(${J(TOOL)}); if (!e || e.disabled) return null; const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; })()`;
      await still(app, PLACE, { scope: `${MAIN} .dlv-office-tools`, what: at("the strip as the file opens"), reads: 8 });
      const tool = await middle(TOOL);
      assert.ok(tool, at("the Insert table tool is in the strip"));
      await mouse("mouseMoved", tool.x, tool.y);
      await mouse("mousePressed", tool.x, tool.y);
      await mouse("mouseReleased", tool.x, tool.y);
      await app.until(`!!(${PICKER})`, 8_000);
      await picker("the picker open");

      // A pointer on 3 × 4: the twelve sizes up to it are picked, and it is the one aimed at.
      const cell = await middle('.dlv-docs-tcell[aria-label="Table 3 × 4"]');
      await mouse("mouseMoved", cell.x, cell.y);
      const k = await picker("a pointer on 3 × 4", (p) => p.aimed?.size === "Table 3 × 4" && !!p.upTo && !!p.past);
      assert.equal(k.says, "3 × 4", at(`the picker says the size (${J(k)})`));
      // Every size is a flat square: one past it a step from the menu's ground, the picked ones and the aimed one further.
      const past = apart(k.past.fill, k.ground), picked = apart(k.upTo.fill, k.past.fill), aimed = apart(k.aimed.fill, k.upTo.fill);
      assert.ok(past >= 16, at(`a size past it is told from the menu (${J(k.past.fill)} on ${J(k.ground)})`));
      assert.ok(picked >= 16, at(`the sizes picked are told from the rest (${J(k.upTo.fill)}, ${J(k.past.fill)})`));
      assert.ok(aimed >= 16, at(`the one aimed at is told from the sizes picked (${J(k.aimed.fill)}, ${J(k.upTo.fill)})`));
      assert.ok(apart(k.aimed.fill, k.ground) > apart(k.upTo.fill, k.ground), at("and stands further from the menu than they do"));
      assert.deepEqual([k.past.ring, k.upTo.ring, k.aimed.ring], ["none", "none", "none"], at("no size has a line round it"));

      // The keys move as a grid's do: down a row, right and left a column, up a row (never one size on in reading
      // order, which took the down arrow from 3 × 4 to 3 × 5). Each size they are on is drawn as the pointer's was.
      await key("ArrowDown", 40);
      const byKeys = await picker("the down arrow: a row down", (p) => p.aimed?.size === "Table 4 × 4" && !!p.upTo);
      assert.equal(`Table ${byKeys.says}`, byKeys.aimed.size, at(`the picker says the size the keys are on (${J(byKeys)})`));
      assert.deepEqual(byKeys.aimed.fill, k.aimed.fill, at("the keys' size is shaded as the pointer's was"));
      assert.equal(byKeys.aimed.ring, k.upTo.ring, at("and has no ring of its own"));
      await key("ArrowRight", 39);
      assert.equal((await picker("the right arrow: a column on", (p) => p.aimed?.size === "Table 4 × 5")).says, "4 × 5", at("right: 4 × 5"));
      await key("ArrowLeft", 37);
      assert.equal((await picker("the left arrow: a column back", (p) => p.aimed?.size === "Table 4 × 4")).says, "4 × 4", at("left: 4 × 4"));
      await key("ArrowUp", 38);
      assert.equal((await picker("the up arrow: a row up", (p) => p.aimed?.size === "Table 3 × 4")).says, "3 × 4", at("up: 3 × 4"));

      console.log(`# table picker ${mode}: ${J({ ground: k.ground, picked: k.upTo.fill, aimed: k.aimed.fill, steps: [picked, aimed], line: k.upTo.ring, keys: byKeys.aimed.size })}`);
      steps[mode] = [picked, aimed];
      await key("Escape", 27);
      await app.until(`!(${PICKER})`, 8_000);
    }
    // Alike in both modes: neither step is a strong one in Dark and a faint one in Light.
    for (const i of [0, 1]) assert.ok(Math.abs(steps.dark[i] - steps.light[i]) <= 6, `step ${i + 1} is alike in Dark and in Light (${J(steps)})`);
  } finally {
    await app.close();
  }
});

/** A key pressed and let go; Enter carries its text, as a keyboard's does (the menu acts on it). */
const keyOf = (app) => async (k, vk) => {
  for (const type of ["keyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: k, code: k, windowsVirtualKeyCode: vk, ...(k === "Enter" && type === "keyDown" ? { text: "\r" } : {}) });
};

test("in Chrome: the table picker's Enter inserts the size the keys are on, and right to left its arrows run the other way", { skip, timeout: 300_000 }, async (t) => {
  const { openApp } = await import("./browser.mjs");
  const { seedShowcase } = await import("../demo/deliverables-showcase.mjs");
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    const w = await seedShowcase(app.hub, { log: () => {} });
    const mouse = (type, x, y) => app.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: type === "mouseMoved" ? 0 : 1 });
    const key = keyOf(app);
    const middle = (sel) => app.run(`(() => { const e = document.querySelector(${J(sel)}); if (!e) return null; e.scrollIntoView({ inline: "nearest", block: "nearest" }); const r = e.getBoundingClientRect(); return r.width > 0 ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null; })()`);
    const TOOL = `${MAIN} .dlv-office-tools [aria-label="Insert table"]`;
    const picker = (what, ok) => still(app, PICKER, { ok: (p) => !!p && ok(p), scope: ".dlv-docs-tablepick", what });
    /** Where the size the keys or the pointer are on is drawn, and the size the keys are on. */
    const aimedAt = `(() => { const p = [...document.querySelectorAll(".dlv-docs-tablepick")].find((x) => x.getClientRects().length > 0); const c = p?.querySelector(".dlv-docs-tcell[data-highlighted]"); if (!c) return null; const r = c.getBoundingClientRect(); return { size: c.getAttribute("aria-label"), x: Math.round(r.left + r.width / 2), focused: document.activeElement === c, dir: getComputedStyle(c.parentElement).direction }; })()`;
    /** The document's tables as drawn, rows × columns each, in order. */
    const TABLES = `[...document.querySelector(${J(MAIN)}).querySelectorAll("table.dlv-doc-table")].map((t) => t.rows.length + " × " + (t.rows[0]?.cells.length ?? 0))`;
    const openPicker = async (what) => {
      await still(app, `(() => { const e = document.querySelector(${J(TOOL)}); if (!e || e.disabled) return null; const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width)]; })()`, { scope: `${MAIN} .dlv-office-tools`, what: `${what}: the strip`, reads: 8 });
      const tool = await middle(TOOL);
      assert.ok(tool, `${what}: the Insert table tool is in the strip`);
      await mouse("mouseMoved", tool.x, tool.y);
      await mouse("mousePressed", tool.x, tool.y);
      await mouse("mouseReleased", tool.x, tool.y);
      await app.until(`!!(${PICKER})`, 8_000);
      const cell = await middle('.dlv-docs-tcell[aria-label="Table 3 × 4"]');
      await mouse("mouseMoved", cell.x, cell.y);
      await picker(`${what}: a pointer on 3 × 4`, (p) => p.aimed?.size === "Table 3 × 4");
      // The keys start where the pointer is: the size under it has them.
      await app.run(`(document.querySelector('.dlv-docs-tcell[aria-label="Table 3 × 4"]').focus(), true)`);
      return app.run(aimedAt);
    };
    const step = async (k, vk, size, what) => {
      await key(k, vk);
      await picker(what, (p) => p.aimed?.size === `Table ${size}`);
      const a = await app.run(aimedAt);
      assert.equal(a.focused, true, `${what}: the keys are on ${size}`);
      return a;
    };

    await awayFromFiles(app);
    await app.run(`__pill.go({ project: ${J(w.project)}, screen: { kind: "deliverable", id: ${J(w.files.docx.deliverable)} } })`);
    await app.until(`!!document.querySelector(${J(TOOL)}) && !document.querySelector(${J(TOOL)}).disabled`, 45_000);
    await app.run(`document.fonts.ready.then(() => true)`);

    // Right to left: the grid runs the other way. The left arrow is a column on (3 × 5, drawn left of 3 × 4); the
    // right arrow a column back; up and down are rows as ever.
    await app.run(`(document.documentElement.dir = "rtl", true)`);
    const r0 = await openPicker("right to left");
    assert.equal(r0.dir, "rtl", `the picker is laid out right to left (${J(r0)})`);
    const r1 = await step("ArrowLeft", 37, "3 × 5", "right to left, the left arrow: a column on");
    assert.ok(r1.x < r0.x, `right to left, 3 × 5 is drawn left of 3 × 4: the aim moves the way the arrow points (${J([r0, r1])})`);
    const r2 = await step("ArrowRight", 39, "3 × 4", "right to left, the right arrow: a column back");
    assert.ok(r2.x > r1.x, `and the right arrow moves it right (${J([r1, r2])})`);
    await step("ArrowDown", 40, "4 × 4", "right to left, the down arrow: a row down");
    await key("Escape", 27);
    await app.until(`!(${PICKER})`, 8_000);
    await app.run(`(document.documentElement.removeAttribute("dir"), true)`);

    // Left to right, the keys walk ↓ → ← ↑ and on → to 3 × 5 while the pointer still rests on 3 × 4; Enter inserts the
    // size the keys are on, and the picker closes.
    const before = await app.run(TABLES);
    const l0 = await openPicker("left to right");
    assert.equal(l0.dir, "ltr", `the picker is laid out left to right (${J(l0)})`);
    await step("ArrowDown", 40, "4 × 4", "the down arrow");
    const l1 = await step("ArrowRight", 39, "4 × 5", "the right arrow");
    const l2 = await step("ArrowLeft", 37, "4 × 4", "the left arrow");
    assert.ok(l1.x > l2.x, `left to right, the right arrow's size is drawn right of the left arrow's (${J([l1, l2])})`);
    await step("ArrowUp", 38, "3 × 4", "the up arrow");
    await step("ArrowRight", 39, "3 × 5", "the right arrow again");
    await key("Enter", 13);
    await app.until(`!(${PICKER})`, 8_000);
    await app.until(`${TABLES}.filter((t) => t === "3 × 5").length === ${before.filter((t) => t === "3 × 5").length + 1}`, 20_000).catch(async (e) => {
      throw new Error(`Enter inserted no 3 × 5 table (before ${J(before)}, now ${J(await app.run(TABLES))}): ${e.message}`);
    });
    const after = await app.run(TABLES);
    assert.equal(after.length, before.length + 1, `one table more, the size the keys were on (${J({ before, after })})`);
    console.log(`# table picker keys: ${J({ rtl: [r0, r1, r2].map((a) => [a.size, a.x]), before, after })}`);
  } finally {
    await app.close();
  }
});

test("in Chrome: two files open at once, each Menus button drills into its own column and hands the keys to its own lines", { skip, timeout: 420_000 }, async (t) => {
  const { openApp } = await import("./browser.mjs");
  const { seedShowcase, showcaseFiles } = await import("../demo/deliverables-showcase.mjs");
  const { registerKept } = await import("./deliverables-seed.mjs");
  const { device, DEVICES } = await import("./minimal-chrome-probe.mjs");
  const app = await openApp({ width: 834, height: 1194, signal: t.signal });
  try {
    const w = await seedShowcase(app.hub, { log: () => {} });
    // A second file of each kind, its own deliverable, to open in the overlay over the first.
    const files = await showcaseFiles();
    const second = {};
    for (const b of BARS) {
      const f = files.find((x) => x.key === b.kind);
      second[b.kind] = registerKept(app.hub, { project: w.project, thread: w.thread, name: `Second ${f.name}`, mime: f.mime, bytes: f.revisions[0].bytes });
    }
    // An iPad upright under a finger: every bar is folded into Menus.
    await device(app, DEVICES.find((d) => d.name === "ipad-port"));
    const key = keyOf(app);
    const LINES = { xlsx: { col: "dlv-mb-drill", row: "dlv-mi-sub", back: "dlv-mi-back" }, docx: { col: "dlv-docs-drill", row: "dlv-docs-sub", back: "dlv-docs-back" }, pptx: { col: "dlv-sp-drill", row: "dlv-sp-sub", back: "dlv-sp-back" } };
    // A closed menu's column leaves the page, so two of them are on it at once only while one is on its way out. That
    // other column is stood in for, ahead of every other in the page, by a copy of this button's own column (its role,
    // its every class, its lines and their roles; no ids), listed or drilled in as the real one is when the keys are
    // handed out, and shown as it is: an open popover, drawn, its lines able to take the keys. A button that looked its
    // column up page-wide (by [role=menu], by its classes, any [data-drill], the one drawn or the one open) would hand
    // the keys to it, and the column they land in would be "other".
    const OTHER = "#other-column";
    const SHOWN = `[...document.querySelectorAll("[role=menu][data-drill]:not(${OTHER})")].find((x) => x.getClientRects().length > 0)`;
    /** The open column as it is drawn, kept as `slot` ("list" or "drill") to stand in for the other. */
    const copyColumn = (slot) => `(() => { const m = ${SHOWN}; if (!m) return null; (window.__otherColumns ??= {})[${J(slot)}] = m.outerHTML; return { role: m.getAttribute("role"), cls: m.className, lines: m.querySelectorAll(".mi[role^=menuitem]").length }; })()`;
    const standIn = (slot) => `(() => { document.querySelector(${J(OTHER)})?.remove(); const t = document.createElement("template"); t.innerHTML = window.__otherColumns?.[${J(slot)}] ?? ""; const c = t.content.firstElementChild; if (!c) return null; for (const e of [c, ...c.querySelectorAll("[id]")]) e.removeAttribute("id"); for (const e of c.querySelectorAll(".mi[role^=menuitem]:not([tabindex])")) e.setAttribute("tabindex", "-1"); c.id = ${J(OTHER.slice(1))}; c.setAttribute("data-drill", "other"); c.style.cssText = "position:fixed;inset:0 auto auto 0;margin:0;width:40px;max-height:40px;overflow:hidden;opacity:0.01;z-index:0;animation:none;transition:none;pointer-events:none"; document.body.prepend(c); c.setAttribute("popover", "manual"); c.showPopover(); const f = c.querySelector(".mi:not([data-disabled],[aria-disabled=true])"); return { role: c.getAttribute("role"), cls: c.className, lines: c.querySelectorAll(".mi[role^=menuitem]").length, first: f?.className ?? null, open: c.matches(":popover-open"), drawn: c.getClientRects().length > 0, firstDrawn: !!f && f.getClientRects().length > 0 }; })()`;
    const menuOpen = `[...document.querySelectorAll("[role=menu]")].some((m) => !m.closest(${J(OTHER)}) && m.getClientRects().length > 0)`;
    // The two surfaces: the one Expanded on the screen, and the one in the overlay over it.
    const HOSTS = {
      screen: `[...document.querySelectorAll(${J(MAIN)})].find((s) => !s.closest(".dlo"))`,
      overlay: `document.querySelector(".dlo section.dlv")`,
    };
    /** Where the keys are: the line's class and words, the column it is in (its button's mark), and whether it is drawn. */
    const FOCUSED = `(() => { const a = document.activeElement; const col = a?.closest("[data-drill]"); return a ? { cls: a.className, text: a.textContent.trim(), drill: col?.getAttribute("data-drill") ?? null, shown: a.getClientRects().length > 0 } : null; })()`;
    const OPEN_COLUMN = `(() => { const m = ${SHOWN}; return m ? m.getAttribute("data-drill") : null; })()`;

    /** Menus on one surface by the keys: Enter opens its list, Enter on File drills in (the keys on its way back),
     * Enter there drills out (the keys on File in the list). Gives back the column's mark. */
    const drill = async (b, host, at) => {
      const trigger = `(${HOSTS[host]})?.querySelector(${J(b.menus)})`;
      await app.until(`!!${trigger} && ${trigger}.getClientRects().length > 0`, 45_000);
      assert.equal(await app.run(`!!${trigger}.closest(".dlo")`), host === "overlay", at("the button is the surface's own"));
      const row = LINES[b.kind].row;
      const backLine = LINES[b.kind].back;
      const onFile = (mark) => `([...document.querySelectorAll(${J(`[role=menu][data-drill="${mark}"] .${row}`)})].find((x) => x.textContent.trim() === "File")?.focus(), true)`;
      // First the column as this button draws it, listed and drilled into File, copied for the other to stand in as.
      await app.run(`(document.querySelector(${J(OTHER)})?.remove(), true)`);
      await app.run(`(${trigger}.focus(), true)`);
      await key("Enter", 13);
      await app.until(menuOpen, 8_000);
      const copied = await still(app, OPEN_COLUMN, { ok: (v) => !!v, scope: "[role=menu]", what: at("Menus open, to copy its column") });
      const copies = { list: await app.run(copyColumn("list")) };
      await app.run(onFile(copied));
      await key("Enter", 13);
      await still(app, FOCUSED, { ok: (f) => !!f && f.cls.includes(backLine), scope: "[role=menu]", what: at("Enter on File, to copy its column") });
      copies.drill = await app.run(copyColumn("drill"));
      await key("Enter", 13);
      await still(app, FOCUSED, { ok: (f) => !!f && f.cls.includes(row), scope: "[role=menu]", what: at("back out, the column copied") });
      await key("Escape", 27);
      await app.until(`!${menuOpen}`, 8_000);
      for (const slot of ["list", "drill"]) {
        const c = copies[slot];
        assert.ok(c && c.role === "menu" && c.cls.includes(LINES[b.kind].col) && c.lines > 0, at(`the column copied, ${slot} (${J(c)})`));
      }
      /** The other column, ahead in the page, as this one is drawn `slot`: the same role, classes and lines. */
      const stand = async (slot) => {
        const s = await app.run(standIn(slot));
        assert.deepEqual(s && { role: s.role, cls: s.cls, lines: s.lines }, copies[slot], at(`the other column stands in as this one, ${slot} (${J(s)})`));
        assert.deepEqual({ open: s.open, drawn: s.drawn, firstDrawn: s.firstDrawn }, { open: true, drawn: true, firstDrawn: true }, at(`the other column is open and drawn, as a shown column is, ${slot} (${J(s)})`));
        assert.ok(s.first?.includes(slot === "drill" ? backLine : row), at(`the other column's first line is one the keys could take, ${slot} (${J(s)})`));
      };

      // Then the walk itself, the other column ahead of this one each time the keys are handed out.
      await stand("list");
      await app.run(`(${trigger}.focus(), true)`);
      await key("Enter", 13);
      await app.until(menuOpen, 8_000);
      const mark = await still(app, OPEN_COLUMN, { ok: (v) => !!v, scope: "[role=menu]", what: at("Menus open") });
      // The column the button says it controls (where it says one) is the one open.
      const controls = await app.run(`(() => { const id = ${trigger}.getAttribute("aria-controls"); const e = id ? document.getElementById(id) : null; const c = e && (e.matches("[data-drill]") ? e : e.querySelector("[data-drill]") ?? e.closest("[data-drill]")); return c ? c.getAttribute("data-drill") : null; })()`);
      if (controls !== null) assert.equal(controls, mark, at("the open column is the one this button controls"));
      assert.equal(await app.run(`${trigger}.getAttribute("aria-expanded")`), "true", at("this button is the one open"));
      await app.run(onFile(mark));
      await stand("drill");
      await key("Enter", 13);
      const inside = await still(app, FOCUSED, { ok: (f) => !!f && f.cls.includes(backLine), scope: "[role=menu]", what: at("Enter on File") });
      assert.deepEqual({ text: inside.text, drill: inside.drill, shown: inside.shown }, { text: "File", drill: mark, shown: true }, at(`Enter on File: the keys on the way back in this button's own column (${J(inside)})`));
      await stand("list");
      await key("Enter", 13);
      const back = await still(app, FOCUSED, { ok: (f) => !!f && f.cls.includes(row), scope: "[role=menu]", what: at("back out") });
      assert.deepEqual({ text: back.text, drill: back.drill, shown: back.shown }, { text: "File", drill: mark, shown: true }, at(`back out: the keys on File in this button's own list (${J(back)})`));
      await key("Escape", 27);
      await app.until(`!${menuOpen}`, 8_000);
      assert.equal(await app.run(`document.activeElement?.closest(${J(OTHER)}) ? "other" : "own"`), "own", at("the keys never went to the other column"));
      await app.run(`(document.querySelector(${J(OTHER)})?.remove(), true)`);
      return mark;
    };

    for (const b of BARS) {
      const at = (what) => `${b.name}: ${what}`;
      await awayFromFiles(app);
      await app.run(`__pill.go({ project: ${J(w.project)}, screen: { kind: "deliverable", id: ${J(w.files[b.kind].deliverable)} } })`);
      const screenMark = await drill(b, "screen", (what) => at(`the screen's file, alone: ${what}`));

      // The second file over it: two of this editor's Menus buttons on the page, each with its own column.
      await app.run(`__pill.canvas.overlay({ target: { kind: "deliverable", id: ${J(second[b.kind])} } })`);
      await app.until(`!!document.querySelector(${J(`.dlo section.dlv ${b.menus}`)})`, 45_000);
      const buttons = await app.run(`document.querySelectorAll(${J(b.menus)}).length`);
      assert.equal(buttons, 2, at("two Menus buttons on the page"));
      const overMark = await drill(b, "overlay", (what) => at(`the overlay's file, over the other: ${what}`));
      assert.notEqual(overMark, screenMark, at("each button has its own mark"));
      const columns = await app.run(`[...document.querySelectorAll("[data-drill]")].map((e) => e.getAttribute("data-drill"))`);
      console.log(`# ${b.name} two files: ${J({ screen: screenMark, overlay: overMark, columns })}`);

      // The overlay closed, the screen's file keeps its own column.
      await app.run(`(document.activeElement?.blur?.(), document.querySelector(".dlo")?.focus(), true)`);
      await key("Escape", 27);
      await app.until(`!document.querySelector(".dlo")`, 15_000);
      assert.equal(await drill(b, "screen", (what) => at(`the screen's file, the overlay gone: ${what}`)), screenMark, at("the screen's button keeps its mark"));
    }
  } finally {
    await app.close();
  }
});
