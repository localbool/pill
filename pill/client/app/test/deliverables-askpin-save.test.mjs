// DL-3B-QA-Fixes `#17465`: an edit saved in an ask's pinned workbook turns the ask's answer into Approve with my edits
// (1), with the cue Includes your edits, at once: the save reads the file's revisions again as soon as it commits,
// never only at the surface's next timed read (every 15s). Measured in a real Chromium on the real demo hub, through
// the pin's own grid: a cell picked, its contents typed into the formula bar and entered. The file saves itself
// (`AUTOSAVE_MS` after the edit, #48240: no Save to press), so the answer turns within `AUTOSAVE_MS` and `AT_ONCE_MS`
// of the Enter, and within `AT_ONCE_MS` of the save starting where the bar says so (`.dlv-save.is-saving`).
// Run on a desktop (1440 by 900), a tablet (834 by 1194, a finger), a phone (390 by 844, a finger) and a short phone
// (375 by 667, a finger), in Dark and in Light, each on a fresh ask (deliverables-seed.mjs), so every run is the
// member's first edit.
//
// And the turn is painted at once: the cue comes in without the file under it being styled again. Put in ahead of the
// file, it set off the sheets' sibling and `:first-child` rules (`>*+*`, `tr+tr>*`), which mark everything beside it: the
// whole file (a sheet's 1,600 cells), styled in the next layout, some 18,500 styles and 0.5 to 0.8s to the next frame
// (about 3s on a CPU a quarter as fast). In a place of its own (`.akp-cue-at`, AskPin.tsx) it is some 430 styles and
// under 0.1s. Counted from Chrome's own trace, between the answer turning and the frame that shows it: a count holds on
// a busy machine where a time does not, so the time is only said.
//
// `DL3B_SHOTS=<folder>` also keeps a picture of each ask just after its save, for the 4-layer UI gate's layer 3:
// ask-pin-saved-<device>-<mode>.jpg.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { seedDeliverables } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const step = (what) => console.log(`step: ${what}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The surface's timed read: a morph that came from it would come this late. */
const REREAD_MS = 15_000;
/** At once: well under the timed read. */
const AT_ONCE_MS = 1_500;
/** How long after the last edit a file saves itself (`adapterContract.ts`), read from the source so the two agree. */
const AUTOSAVE_MS = Number(/export const AUTOSAVE_MS = (\d+);/.exec(readFileSync(new URL("../src/deliverables/adapterContract.ts", import.meta.url), "utf8"))?.[1]);

/** The most styles worked out from the answer turning to its frame: 412 to 440 as measured, 18,300 and more with the file styled again. */
const STYLES_MOST = 3_000;

// The CDP socket browser.mjs opens, heard here too: it does not keep the trace's own events.
const traced = [];
const RealWS = globalThis.WebSocket;
globalThis.WebSocket = class extends RealWS {
  constructor(...a) {
    super(...a);
    this.addEventListener("message", (e) => {
      const said = String(e.data);
      if (!said.includes('"Tracing.')) return;
      const m = JSON.parse(said);
      if (m.method?.startsWith("Tracing.")) traced.push(m);
    });
  }
};

const PRIMARY = ".main.akv .akp-answers .btn.pri";
const CUE = ".akpin .akp-cue";
const PIN = ".akpin section.dlv";
const GRID = `${PIN} .dlv-grid`;
/**
 * The formula bar's Cell contents field. Since PO-1B the sheet's own toolbar draws Find in sheet as a `.dlv-input`
 * too, ahead of it in the page, so the bare class would find that field (always enabled, always empty), not this one.
 */
const INPUT = `${PIN} .dlv-formula input[aria-label="Cell contents"]`;
/** B2: the Gulf line's budget (row 1, column 1 of the grid). */
const CELL = `${GRID} td[data-cell="1:1"]`;
/** The bar's save word: wordless while a save lands (#48240), its state still on it (`is-saving`). */
const SAVING = `${PIN} .dlv-save.is-saving`;

const DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false, mobile: false },
  { name: "tablet", width: 834, height: 1194, touch: true, mobile: false },
  { name: "phone", width: 390, height: 844, touch: true, mobile: true },
  // A short phone (an iPhone SE's height): the pin's floor, where a grid squeezed to nothing would fail `press(CELL)`.
  { name: "phone-short", width: 375, height: 667, touch: true, mobile: true },
];
const MODES = ["dark", "light"];

const shots = process.env.DL3B_SHOTS ? resolve(process.env.DL3B_SHOTS) : null;
if (shots) mkdirSync(shots, { recursive: true });

test("an editable sheet's pin on a phone or a tablet: taller, its tools one row in the pin only, Expanded and Compare still over it", () => {
  const src = (f) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");
  const ask = src("asks/ask-view.css");
  const tall = ask.indexOf(".akp-file:has(.dlv-office-sheet){height:clamp(");
  const over = ask.indexOf('.akp-file:is([data-placement="compare"],[data-placement="fullpage"])');
  assert.ok(tall > 0, "a sheet's pin has its own height");
  assert.match(ask, /@media \(max-width:600px\),\(pointer:coarse\)\{\.akp-file:has\(\.dlv-office-sheet\)\{/, "on a phone or a finger only");
  assert.ok(over > tall, "the overlay rule (same specificity) comes after it, so Expanded and Compare win");
  const tools = src("deliverables/office/css/sheet.css").match(/\.akp-file\[data-placement="panel"\] \.dlv-sheet-tools\{([^}]*)\}/)?.[1] ?? "";
  assert.match(tools, /flex-wrap:nowrap/, "the pin's sheet tools never wrap");
  assert.match(tools, /overflow-x:auto/, "they scroll sideways instead");
  assert.match(src("deliverables/office/SpreadsheetEditor.tsx"), /class="dlv-office-tools dlv-sheet-tools"[^>]*\bdata-scroll-x\b/, "a sideways strip, as layout-lint knows one");
});

test("an edit saved in an ask's pin turns Approve into Approve with my edits (1) at once, on every device, Dark and Light", { timeout: 900_000 }, async (t) => {
  assert.ok(AUTOSAVE_MS > 0, `AUTOSAVE_MS read from adapterContract.ts (${AUTOSAVE_MS})`);
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  await app.listen();
  /**
   * A press where a person presses: the element scrolled into view and pressed at its centre with the browser's own
   * mouse when nothing lies over it there; else (a control drawn under another, as no person could reach) it fails.
   */
  const press = async (selector) => {
    const at = await app.run(`(() => {
      const el = document.querySelector(${J(selector)});
      if (!el) return null;
      el.scrollIntoView({ block: "center", inline: "nearest" });
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      const hit = document.elementFromPoint(x, y);
      return { x, y, w: r.width, h: r.height, hit: !!hit && (hit === el || el.contains(hit)), over: hit && !(hit === el || el.contains(hit)) ? String(hit.className || hit.tagName).slice(0, 80) : null };
    })()`);
    assert.ok(at, `${selector} is drawn`);
    assert.ok(at.w > 0 && at.h > 0 && at.hit, `${selector} can be pressed where it is drawn (${J(at)})`);
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
      await app.send("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: type === "mouseMoved" ? 0 : 1 });
    }
  };
  try {
    for (const device of DEVICES) {
      for (const mode of MODES) {
        await t.test(`${device.name}, ${mode}`, async (cell) => {
          // The watch below let go with the cell, however it ends: none listens on into the next one.
          cell.after(() => app.run(`(window.__dl3bStop?.(), true)`).catch(() => {}));
          await app.send("Emulation.setDeviceMetricsOverride", { width: device.width, height: device.height, deviceScaleFactor: 2, mobile: device.mobile });
          await app.send("Emulation.setTouchEmulationEnabled", device.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
          // A finger's scrollbars lie over the page. A mouse's 15px one, come in as the cue makes the ask a line longer than its
          // pane, would narrow the whole ask, and every cell with it: at the one height where that line tips it over.
          await app.send("Emulation.setScrollbarsHidden", { hidden: device.touch });
          await app.run(`(localStorage.setItem("pill.theme", ${J(mode)}), true)`);
          await app.send("Page.reload", { ignoreCache: false });
          await sleep(500);
          await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
          // A fresh ask pinning the workbook's head: this save is the member's first edit of it.
          const w = seedDeliverables(app.hub);
          assert.ok(w.ask, "the demo has an ask that pins the workbook");
          await app.run(`__pill.go({ project: ${J(w.project)}, screen: { kind: "needs", ask: ${J(w.ask)} } })`);
          await app.until(`document.querySelector(${J(PRIMARY)})?.textContent.trim() === "Approve"`, 30_000);
          await app.until(`!!document.querySelector(${J(CELL)}) && !!document.querySelector(${J(INPUT)})`, 30_000);
          await sleep(300);
          const before = await app.run(`({ label: document.querySelector(${J(PRIMARY)}).textContent.trim(), cue: document.querySelector(${J(CUE)})?.textContent.trim() ?? "", cell: document.querySelector(${J(CELL)}).textContent.trim() })`);
          step(`${device.name} ${mode}: before ${J(before)}`);
          assert.equal(before.label, "Approve");
          assert.notEqual(before.cue, "Includes your edits");

          // Watched from inside the page, so the times are the page's own: the Enter that commits the edit, the save
          // starting (where the bar says so), the answer turning.
          await app.run(`(() => {
            const w = (window.__dl3bSave = { entered: 0, saving: 0, morphed: 0, painted: 0, cue: "" });
            const entered = (e) => { if (!w.entered && e.key === "Enter" && e.target instanceof Element && e.target.closest(${J(INPUT)})) w.entered = performance.now(); };
            const look = () => {
              if (w.entered && !w.saving && document.querySelector(${J(SAVING)})) w.saving = performance.now();
              const label = document.querySelector(${J(PRIMARY)})?.textContent.trim();
              if (!w.morphed && label === "Approve with my edits (1)") {
                w.morphed = performance.now();
                w.cue = document.querySelector(${J(CUE)})?.textContent.trim() ?? "";
                performance.mark("dl3b-morphed");
                requestAnimationFrame(() => setTimeout(() => { w.painted = performance.now(); performance.mark("dl3b-painted"); }, 0));
              }
            };
            const seen = new MutationObserver(look);
            document.addEventListener("keydown", entered, true);
            seen.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
            window.__dl3bStop = () => { document.removeEventListener("keydown", entered, true); seen.disconnect(); delete window.__dl3bStop; };
            return true;
          })()`);
          app.said.splice(0);

          // B2 picked, its new budget typed into the formula bar and entered: the edit, which saves itself.
          await press(CELL);
          await app.until(`(() => { const i = document.querySelector(${J(INPUT)}); return !!i && !i.disabled && i.value.trim() !== ""; })()`, 10_000);
          await press(INPUT);
          await app.run(`(document.querySelector(${J(INPUT)}).select(), true)`);
          const value = String(43_000 + Math.floor(Math.random() * 900));
          await app.send("Input.insertText", { text: value });
          traced.length = 0;
          await app.send("Tracing.start", { transferMode: "ReportEvents", traceConfig: { recordMode: "recordContinuously", includedCategories: ["blink.user_timing", "disabled-by-default-devtools.timeline.invalidationTracking"] } });
          let trace = [];
          try {
            for (const type of ["keyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
            await app.until(`window.__dl3bSave.painted > 0`, REREAD_MS + 10_000);
          } finally {
            await app.send("Tracing.end");
            for (const end = Date.now() + 30_000; !traced.some((e) => e.method === "Tracing.tracingComplete") && Date.now() < end; ) await sleep(50);
            trace = traced.filter((e) => e.method === "Tracing.dataCollected").flatMap((e) => e.params.value);
          }
          const timed = await app.run(`(() => { const w = window.__dl3bSave; return { ...w, ms: Math.round(w.morphed - w.entered), savingMs: w.saving ? Math.round(w.saving - w.entered) : null, landedMs: w.saving ? Math.round(w.morphed - w.saving) : null, paintMs: Math.round(w.painted - w.morphed) }; })()`);
          step(`${device.name} ${mode}: after the edit ${J(timed)}`);
          assert.ok(timed.entered > 0, "the edit was entered in the page");
          assert.ok(timed.ms < AUTOSAVE_MS + AT_ONCE_MS, `Approve with my edits (1) within ${AUTOSAVE_MS + AT_ONCE_MS}ms of the edit (it saves itself ${AUTOSAVE_MS}ms after it), not at the next timed read (${timed.ms}ms)`);
          assert.ok(timed.saving > 0, "the bar said the save was starting (`.is-saving`)");
          assert.ok(timed.landedMs < AT_ONCE_MS, `and within ${AT_ONCE_MS}ms of the save starting (${timed.landedMs}ms)`);
          assert.equal(timed.cue, "Includes your edits");
          const turned = trace.find((e) => e.name === "dl3b-morphed"), shownAt = trace.find((e) => e.name === "dl3b-painted");
          assert.ok(turned && shownAt, "the trace has the answer turning and its frame");
          const styled = trace.filter((e) => e.name === "StyleResolver::ResolveStyle" && e.pid === turned.pid && e.ts >= turned.ts && e.ts <= shownAt.ts).length;
          step(`${device.name} ${mode}: painted ${timed.paintMs}ms after, ${styled} styles worked out`);
          assert.ok(styled > 0, "the trace counts the styles worked out (the cue's own, at least)");
          assert.ok(styled < STYLES_MOST, `the answer turning styles what changed, not the whole file again (${styled} styles, at most ${STYLES_MOST})`);
          const shown = await app.run(`document.querySelector(${J(CELL)})?.textContent.trim().replace(/[^0-9]/g, "") ?? ""`);
          assert.equal(shown, value, "the grid shows the edit");
          await sleep(400);
          const after = await app.run(`({ label: document.querySelector(${J(PRIMARY)}).textContent.trim(), cue: document.querySelector(${J(CUE)})?.textContent.trim() ?? "", cell: document.querySelector(${J(CELL)})?.textContent.trim().replace(/[^0-9]/g, "") ?? "" })`);
          assert.equal(after.label, "Approve with my edits (1)", "the answer stays turned");
          assert.equal(after.cue, "Includes your edits");
          const errors = app.said.splice(0).filter((s) => s.level === "error").map((s) => s.text.slice(0, 300));
          assert.deepEqual(errors, [], "the page said no error as it saved");

          if (shots) {
            // The cue, the file and the answers in view, as the member sees them just after saving.
            await app.run(`document.querySelector(".akpin")?.scrollIntoView({ block: "start" })`).catch(() => {});
            await sleep(300);
            const g = await app.send("Page.captureScreenshot", { format: "jpeg", quality: 72, captureBeyondViewport: false });
            const file = join(shots, `ask-pin-saved-${device.name}-${mode}.jpg`);
            writeFileSync(file, Buffer.from(g.data, "base64"));
            step(`shot ${file}`);
          }
        });
      }
    }
  } finally {
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: false }).catch(() => {});
    await app.close();
  }
});
